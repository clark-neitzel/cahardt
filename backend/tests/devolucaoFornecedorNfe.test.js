// NF-e de DEVOLUÇÃO A FORNECEDOR — leitura do XML de origem, cálculo, payload, saldo, idempotência,
// cancelamento, permissões, DANFE/XML e ZIP. Fixture: nota real da Seara 1558113.
// Nunca toca banco real nem Focus real: Prisma falso em memória + Focus falsa (helpers/focusFalso.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const jwt = require('jsonwebtoken');
const AdmZip = require('adm-zip');

process.env.FOCUS_NFE_AMBIENTE = 'homologacao';
process.env.FOCUS_NFE_TOKEN_HOMOLOGACAO = 'token-falso';
process.env.FOCUS_FALSO_EMITIR = '1';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-jwt-0123456789abcdef';
process.env.FOCUS_FALSO_LOG = path.join(os.tmpdir(), `focus-falso-devforn-${process.pid}.jsonl`);

const R = (rel) => path.join(__dirname, '..', rel);
const FIXTURE = path.join(__dirname, 'fixtures/nfe-seara-1558113.xml');
const CHAVE = '42261202914460043801550010015581131262243733';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'devforn-'));

const focusFalso = require('./helpers/focusFalso');
const { makeMockPrisma, stubModule } = require('./helpers/mockPrisma');
const { startTestServer } = require('./helpers/httpServer');

// ── banco falso (em memória) ─────────────────────────────────────────────────
const db = { entradas: new Map(), fiscais: [], vendedores: new Map(), config: {}, seq: 0 };
const copia = (o) => (o ? structuredClone(o) : o);
const casa = (reg, where = {}) => Object.entries(where).every(([k, v]) => (v && typeof v === 'object' ? true : reg[k] === v));
const modelos = {
    notaEntrada: { findUnique: async ({ where }) => copia(db.entradas.get(where.id)) || null },
    notaFiscalApp: {
        findMany: async ({ where }) => db.fiscais.filter((r) => casa(r, where)).sort((a, b) => b.criadoEm - a.criadoEm).map(copia),
        findUnique: async ({ where }) => copia(db.fiscais.find((r) => casa(r, where))) || null,
        create: async ({ data }) => {
            if (db.fiscais.some((r) => r.ref === data.ref)) throw Object.assign(new Error('unique'), { code: 'P2002' });
            const reg = { id: `nf${++db.seq}`, numero: null, serie: null, chave: null, mensagemSefaz: null, caminhoXml: null, pedidoId: null, criadoEm: new Date(Date.now() + db.seq), atualizadoEm: new Date(), ...copia(data) };
            db.fiscais.push(reg);
            return copia(reg);
        },
        update: async ({ where, data }) => {
            const reg = db.fiscais.find((r) => r.id === where.id);
            for (const [k, v] of Object.entries(data)) if (v !== undefined) reg[k] = v;
            reg.atualizadoEm = new Date();
            return copia(reg);
        },
        updateMany: async ({ where, data }) => {
            const regs = db.fiscais.filter((r) => casa(r, where));
            const definidos = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)); // como o Prisma
            regs.forEach((r) => Object.assign(r, copia(definidos), { atualizadoEm: new Date() }));
            return { count: regs.length };
        },
    },
    vendedor: {
        findUnique: async ({ where }) => copia(db.vendedores.get(where.id)) || null,
        findMany: async () => [...db.vendedores.values()].map((v) => ({ id: v.id, nome: v.nome })),
    },
    appConfig: { findUnique: async ({ where }) => (db.config[where.key] !== undefined ? { key: where.key, value: db.config[where.key] } : null) },
    pedido: { findMany: async () => [] },
    canhotoNota: {},
};
const mock = makeMockPrisma(modelos);
stubModule(R('config/database.js'), mock);

const svc = require(R('services/devolucaoFornecedorNfeService'));
const { parseNfeOrigem } = require(R('services/nfeOrigemParser'));
const { rodarComoAgente } = require(R('utils/agenteContexto'));
const emissaoSvc = require(R('services/focusNfeEmissaoService'));

// ── relógio de teste ─────────────────────────────────────────────────────────
// O regime (Simples até 31/12/2026, normal a partir de 01/01/2027) é decidido pela data de emissão = "agora".
// Para o arquivo continuar válido depois da virada, o "agora" da nota fica CONGELADO em 15/12/2026 12:00 (Brasília)
// e cada teste de regime o move com `noRelogio`. Só `agoraBrasilia` é trocada: o resto (criadoEm, prazos) usa o relógio real.
const RELOGIO_PADRAO = Date.parse('2026-12-15T15:00:00Z');
let relogioUtc = RELOGIO_PADRAO;
const agoraBrasiliaReal = emissaoSvc.agoraBrasilia;
emissaoSvc.agoraBrasilia = () => {
    const real = Date.now;
    Date.now = () => relogioUtc;
    try { return agoraBrasiliaReal(); } finally { Date.now = real; }
};
const noRelogio = async (isoUtc, fn) => {
    relogioUtc = Date.parse(isoUtc);
    try { return await fn(); } finally { relogioUtc = RELOGIO_PADRAO; }
};

const XML = fs.readFileSync(FIXTURE, 'utf8');
const USUARIO = { id: 'u1', nome: 'Maria Teste' };
db.vendedores.set('u1', { id: 'u1', nome: 'Maria Teste', ativo: true, agente: false, permissoes: { admin: true } });

let seqNota = 0;
/** Nota de entrada de teste; `xml` troca o conteúdo (arquivo temporário). */
function novaEntrada({ xml, ...campos } = {}) {
    seqNota += 1;
    let xmlPath = FIXTURE;
    if (xml) {
        xmlPath = path.join(TMP, `n${seqNota}.xml`);
        fs.writeFileSync(xmlPath, xml);
    }
    const nota = {
        id: `entrada${seqNota}`, tipo: 'NFE', chave: CHAVE, numero: '1558113', serie: '1', status: 'NOVA', xmlPath,
        fornecedorCnpj: '02914460043801', fornecedorNome: 'SEARA ALIMENTOS LTDA', emissao: new Date('2026-12-16T07:36:02Z'), ...campos,
    };
    db.entradas.set(nota.id, nota);
    return nota;
}
const um = (quantidade, extra = {}) => ({ itens: [{ numeroItem: 1, quantidade }], ...extra });
const paraEmitir = (quantidade, extra = {}) => um(quantidade, { motivo: 'mercadoria faltante na entrega', ambienteEsperado: 'homologacao', ...extra });
const rejeita = (promessa, status, re) => assert.rejects(promessa, (e) => {
    assert.equal(e.status, status, e.message);
    if (re) assert.match(e.message, re);
    return true;
});
const posts = () => focusFalso.chamadas.filter((c) => c.metodo === 'POST' && c.caminho.startsWith('/v2/nfe?ref='));

// ── leitura do XML ───────────────────────────────────────────────────────────
test('parser: Seara 1558113 — item com impostos, unidade tributável e emitente completo', () => {
    const o = parseNfeOrigem(XML);
    assert.equal(o.chave, CHAVE);
    assert.equal(o.finNFe, '1');
    assert.equal(o.destinatario.documento, '08766459000102');
    assert.deepEqual(
        { ...o.emitente },
        { cnpj: '02914460043801', cpf: null, nome: 'SEARA ALIMENTOS LTDA', ie: '260326259', crt: '3', logradouro: 'ROD ANTONIO HEIL', numero: '4155', complemento: 'CAMARA 5 A H', bairro: 'ITAIPAVA', municipio: 'ITAJAI', uf: 'SC', cep: '88316003' },
    );
    const [it] = o.itens;
    assert.deepEqual([it.cProd, it.ncm, it.cest, it.cfop, it.uCom, it.qCom, it.vUnCom, it.uTrib, it.qTrib, it.vUnTrib], ['205388', '15011000', '1708701', '5102', 'CX', 10, 207.54, 'KG', 180, 11.53]);
    assert.deepEqual([it.icms.cst, it.icms.orig, it.icms.modBC, it.icms.vBC, it.icms.pICMS, it.icms.vICMS], ['00', '0', '3', 2075.4, 12, 249.05]);
    assert.deepEqual([it.ipi.cst, it.ipi.vIPI], ['51', 0]);
});

// ── cálculo e payload ────────────────────────────────────────────────────────
test('prévia 1 CX: 207,54 / base 207,54 / 12% / ICMS 24,90 / 18 KG', async () => {
    const p = await svc.montarPrevia(novaEntrada().id, um(1, { motivo: 'faltou' }));
    assert.equal(p.ambiente, 'homologacao');
    assert.equal(p.cfop, '5201');
    const [i] = p.itens;
    assert.deepEqual([i.valorProdutos, i.baseIcms, i.aliquotaIcms, i.valorIcms, i.quantidadeTributavel, i.unidadeTributavel, i.csosn], [207.54, 207.54, 12, 24.9, 18, 'KG', '900']);
    assert.deepEqual(p.totais, { valorProdutos: 207.54, baseIcms: 207.54, valorIcms: 24.9, baseIcmsSt: 0, valorIcmsSt: 0, valorIpiDevolvido: 0, valorNota: 207.54 });
    assert.equal(db.fiscais.length, 0, 'prévia não grava');
    assert.equal(focusFalso.chamadas.length, 0, 'prévia não chama a Focus');
});

test('prévia total 10 CX: 2.075,40 / base 2.075,40 / ICMS 249,05 / 180 KG', async () => {
    const p = await svc.montarPrevia(novaEntrada().id, um(10));
    assert.deepEqual(p.totais, { valorProdutos: 2075.4, baseIcms: 2075.4, valorIcms: 249.05, baseIcmsSt: 0, valorIcmsSt: 0, valorIpiDevolvido: 0, valorNota: 2075.4 });
    assert.equal(p.itens[0].quantidadeTributavel, 180);
});

test('payload: saída, devolução, CSOSN 900, destinatário Seara, sem IBS/CBS/IPI e referência só no cabeçalho', async () => {
    const p = (await svc.montarPrevia(novaEntrada().id, um(1, { motivo: 'faltou #1\nna entrega' }))).payload;
    const [item] = p.items;
    assert.deepEqual(
        [p.natureza_operacao, p.tipo_documento, p.finalidade_emissao, p.local_destino, p.consumidor_final, p.presenca_comprador, p.indicador_intermediario, p.modalidade_frete],
        ['Devolucao de compra', 1, 4, 1, 0, 9, 0, 9],
    );
    assert.deepEqual(
        [item.cfop, item.icms_situacao_tributaria, item.icms_origem, item.icms_modalidade_base_calculo, item.icms_base_calculo, item.icms_aliquota, item.icms_valor, item.pis_situacao_tributaria, item.cofins_situacao_tributaria, item.cest],
        ['5201', '900', 0, 3, 207.54, 12, 24.9, '99', '99', '1708701'],
    );
    assert.deepEqual(
        [item.codigo_produto, item.descricao, item.unidade_comercial, item.unidade_tributavel, item.quantidade_comercial, item.quantidade_tributavel, item.valor_unitario_comercial, item.valor_unitario_tributavel, item.valor_bruto],
        ['205388', 'BANHA SUINA 18KG', 'CX', 'KG', 1, 18, 207.54, 11.53, 207.54],
    );
    // Homologação (321): por item a SEFAZ recusa a devolução a fornecedor; só o cabeçalho autoriza.
    assert.deepEqual(p.notas_referenciadas, [{ chave_nfe: CHAVE }]);
    assert.equal(item.chave_acesso_dfe_referenciado, undefined);
    assert.equal(item.numero_item_dfe_referenciado, undefined);
    assert.deepEqual(
        [p.cnpj_destinatario, p.nome_destinatario, p.inscricao_estadual_destinatario, p.indicador_inscricao_estadual_destinatario, p.logradouro_destinatario, p.numero_destinatario, p.complemento_destinatario, p.bairro_destinatario, p.municipio_destinatario, p.uf_destinatario, p.cep_destinatario, p.pais_destinatario],
        ['02914460043801', 'SEARA ALIMENTOS LTDA', '260326259', 1, 'ROD ANTONIO HEIL', '4155', 'CAMARA 5 A H', 'ITAIPAVA', 'ITAJAI', 'SC', '88316003', 'Brasil'],
    );
    assert.equal(p.cnpj_emitente, '08766459000102');
    assert.deepEqual(p.formas_pagamento, [{ forma_pagamento: '90', valor_pagamento: 0 }]);
    assert.deepEqual([p.valor_produtos, p.valor_total], [207.54, 207.54]);
    const chaves = [...Object.keys(p), ...Object.keys(item)];
    assert.deepEqual(chaves.filter((k) => /(^|_)(ibs|cbs|ipi|email)(_|$)|percentual_devolvido/i.test(k)), []);
    assert.equal(p.informacoes_adicionais_contribuinte, [
        `DEVOLUCAO DE COMPRA REFERENTE A NF-e N 1-1558113 DE 16/12/2026 CHAVE ${CHAVE}`,
        'MOTIVO: faltou 1 na entrega',
        'ICMS DESTACADO CONFORME NF-e DE ORIGEM',
        '', // linha em branco: textos legais separados embaixo
        'DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL.',
        'NAO GERA DIREITO A CREDITO FISCAL DE IPI.',
    ].join('\n'));
    assert.doesNotMatch(p.informacoes_adicionais_contribuinte, /#/, 'sem "#" como separador (o DANFE da Focus imprimiria o # literal)');
    assert.doesNotMatch(p.informacoes_adicionais_contribuinte, /3,82|APROVEITAMENTO/);
});

test('config global nfe_devolucao_ref_item NÃO muda esta devolução: cabeçalho em qualquer modo', async () => {
    for (const modo of ['nunca', 'sempre', 'auto']) {
        db.config.nfe_devolucao_ref_item = modo;
        try {
            const p = (await svc.montarPrevia(novaEntrada().id, um(1))).payload;
            assert.deepEqual(p.notas_referenciadas, [{ chave_nfe: CHAVE }], modo);
            assert.equal(p.items[0].chave_acesso_dfe_referenciado, undefined, modo);
            assert.equal(p.items[0].numero_item_dfe_referenciado, undefined, modo);
        } finally { delete db.config.nfe_devolucao_ref_item; }
    }
});

test('CFOP: 5202 aceito em SC, 6201 recusado; fornecedor de outra UF usa 6201 e local_destino 2', async () => {
    const sc = novaEntrada();
    assert.equal((await svc.montarPrevia(sc.id, um(1, { cfop: '5202' }))).payload.items[0].cfop, '5202');
    await rejeita(svc.montarPrevia(sc.id, um(1, { cfop: '6201' })), 400, /5201 ou 5202/);
    const fora = novaEntrada({ xml: XML.replace('<UF>SC</UF><CEP>88316003</CEP>', '<UF>PR</UF><CEP>88316003</CEP>') });
    const p = await svc.montarPrevia(fora.id, um(1));
    assert.deepEqual([p.cfop, p.payload.local_destino], ['6201', 2]);
});

test('ST + IPI na origem: proporcionais, somados no total da nota, com aviso de 5411/6411', async () => {
    const xml = XML
        .replace(/<ICMS>.*?<\/ICMS>/, '<ICMS><ICMS10><orig>0</orig><CST>10</CST><modBC>3</modBC><vBC>2075.40</vBC><pICMS>12.00</pICMS><vICMS>249.05</vICMS><modBCST>4</modBCST><pMVAST>40.00</pMVAST><vBCST>2905.56</vBCST><pICMSST>17.00</pICMSST><vICMSST>244.90</vICMSST></ICMS10></ICMS>')
        .replace(/<IPI>.*?<\/IPI>/, '<IPI><cEnq>999</cEnq><IPITrib><CST>50</CST><vBC>2075.40</vBC><pIPI>5.00</pIPI><vIPI>103.77</vIPI></IPITrib></IPI>');
    const p = await svc.montarPrevia(novaEntrada({ xml }).id, um(1));
    const item = p.payload.items[0];
    assert.deepEqual([item.icms_modalidade_base_calculo_st, item.icms_margem_valor_adicionado_st, item.icms_base_calculo_st, item.icms_aliquota_st, item.icms_valor_st], [4, 40, 290.56, 17, 24.49]);
    assert.deepEqual([item.percentual_devolvido, item.valor_ipi_devolvido, p.payload.valor_ipi_devolvido], [10, 10.38, 10.38]);
    assert.deepEqual([p.totais.valorNota, p.payload.valor_total, p.payload.valor_produtos], [242.41, 242.41, 207.54]);
    assert.ok(p.avisos.some((a) => /5411\/6411/.test(a)));
    assert.equal(p.cfop, '5201', 'o app não troca o CFOP sozinho');
});

test('origem sem ICMS destacado (Simples, CSOSN 102): não inventa base nem alíquota e avisa', async () => {
    const xml = XML.replace(/<ICMS>.*?<\/ICMS>/, '<ICMS><ICMSSN102><orig>0</orig><CSOSN>102</CSOSN></ICMSSN102></ICMS>');
    const p = await svc.montarPrevia(novaEntrada({ xml }).id, um(1));
    const item = p.payload.items[0];
    assert.equal(item.icms_situacao_tributaria, '900');
    for (const k of ['icms_base_calculo', 'icms_aliquota', 'icms_valor', 'icms_modalidade_base_calculo']) assert.equal(item[k], undefined, k);
    assert.ok(p.avisos.some((a) => /não tem ICMS destacado/.test(a)));
    assert.doesNotMatch(p.payload.informacoes_adicionais_contribuinte, /ICMS DESTACADO/);
});

test('quantidade: acima do saldo, zero, item repetido, item inexistente e 5 casas são recusados', async () => {
    const id = novaEntrada().id;
    await rejeita(svc.montarPrevia(id, um(10.5)), 400, /no máximo 10 CX/);
    await rejeita(svc.montarPrevia(id, um(0)), 400, /maior que zero/);
    await rejeita(svc.montarPrevia(id, um(0.00001)), 400, /4 casas/);
    await rejeita(svc.montarPrevia(id, { itens: [] }), 400);
    await rejeita(svc.montarPrevia(id, { itens: [{ numeroItem: 9, quantidade: 1 }] }), 400, /não existe/);
    await rejeita(svc.montarPrevia(id, { itens: [{ numeroItem: 1, quantidade: 1 }, { numeroItem: 1, quantidade: 1 }] }), 400, /mais de uma vez/);
});

test('bloqueios: sem XML, NFS-e, cancelada, recusada, ignorada, manual, destinatário alheio e nota que já é devolução', async () => {
    const casos = [
        [{ xmlPath: path.join(TMP, 'nao-existe.xml') }, /XML desta nota não está/],
        [{ tipo: 'NFSE' }, /serviço/],
        [{ status: 'CANCELADA_EMITENTE' }, /cancelada/],
        [{ status: 'RECUSADA' }, /recusada/],
        [{ status: 'IGNORADA' }, /ignorada/],
        [{ chave: 'MANUAL-abc' }, /chave de acesso/],
        [{ xml: XML.replace('<CNPJ>08766459000102</CNPJ>', '<CNPJ>11222333000181</CNPJ>') }, /destinatária/],
        [{ xml: XML.replace('<finNFe>1</finNFe>', '<finNFe>4</finNFe>') }, /já é uma nota de devolução/],
    ];
    for (const [campos, re] of casos) {
        const nota = novaEntrada(campos);
        await rejeita(svc.montarPrevia(nota.id, um(1)), 400, re);
        await rejeita(svc.emitir(nota.id, paraEmitir(1), USUARIO), 400, re);
        const g = await svc.consultar(nota.id);
        assert.equal(g.elegivel, false);
        assert.match(g.motivoBloqueio, re);
    }
    await rejeita(svc.consultar('nao-existe'), 404);
});

test('GET: itens com saldo, impostos, CFOPs e fornecedor no formato do contrato', async () => {
    const g = await svc.consultar(novaEntrada().id);
    assert.deepEqual([g.ambiente, g.elegivel, g.motivoBloqueio, g.emAndamento], ['homologacao', true, null, false]);
    assert.deepEqual(g.nota.fornecedor, { nome: 'SEARA ALIMENTOS LTDA', documento: '02914460043801', ie: '260326259', municipio: 'ITAJAI', uf: 'SC' });
    assert.equal(g.cfop.padrao, '5201');
    assert.deepEqual(g.itens, [{
        numeroItem: 1, codigo: '205388', descricao: 'BANHA SUINA 18KG', unidade: 'CX', quantidade: 10, quantidadeDevolvida: 0, saldo: 10,
        valorUnitario: 207.54, valorTotal: 2075.4, cfopOrigem: '5102',
        icms: { origem: '0', cst: '00', csosn: null, base: 2075.4, aliquota: 12, valor: 249.05 }, temSt: false, temIpi: false,
    }]);
    assert.deepEqual([g.avisos, g.devolucoes], [[], []]);
});

// ── emissão, saldo e idempotência ────────────────────────────────────────────
test('emitir -> consultar -> saldo -> cancelar devolve o saldo; ref cancelada não é reusada', async () => {
    const id = novaEntrada().id;
    const e = await svc.emitir(id, paraEmitir(1), USUARIO);
    assert.deepEqual([e.status, e.ambiente, e.cfop, e.valorTotal, e.motivo, e.criadoPorNome], ['PROCESSANDO', 'homologacao', '5201', 207.54, 'mercadoria faltante na entrega', 'Maria Teste']);
    assert.deepEqual(e.itens, [{ numeroItem: 1, quantidade: 1 }]);
    const reg = db.fiscais.find((r) => r.id === e.id);
    assert.deepEqual([reg.ref, reg.tipo, reg.pedidoId, reg.notaEntradaId, reg.criadoPorId], [`nfdf-h-${id}-1`, 'DEVOLUCAO_FORNECEDOR', null, id, 'u1']);

    // em andamento: não emite outra, e o que está processando já consome saldo
    await rejeita(svc.emitir(id, paraEmitir(1), USUARIO), 409, /em processamento/);
    await rejeita(svc.montarPrevia(id, um(10)), 400, /no máximo 9 CX/);

    const c = await svc.consultarNota(id, e.id);
    assert.equal(c.status, 'AUTORIZADO');
    assert.ok(c.numero > 0 && c.chave.length === 44);
    const g = await svc.consultar(id);
    assert.deepEqual([g.itens[0].quantidadeDevolvida, g.itens[0].saldo, g.emAndamento], [1, 9, false]);

    await rejeita(svc.emitir(id, paraEmitir(10), USUARIO), 400, /no máximo 9/);
    await rejeita(svc.cancelar(id, e.id, 'curta'), 400, /15 a 255/);
    await rejeita(svc.cancelar(id, 'outra', 'justificativa bem comprida'), 404);
    await rejeita(svc.consultarNota('outra-nota', e.id), 404);
    const x = await svc.cancelar(id, e.id, 'Emitida por engano no teste');
    assert.equal(x.status, 'CANCELADO');
    await rejeita(svc.cancelar(id, e.id, 'Emitida por engano no teste'), 409);
    assert.equal((await svc.consultar(id)).itens[0].saldo, 10);

    const nova = await svc.emitir(id, paraEmitir(10), USUARIO);
    assert.equal(db.fiscais.find((r) => r.id === nova.id).ref, `nfdf-h-${id}-2`);
    await svc.consultarNota(id, nova.id);
    const fim = await svc.consultar(id);
    assert.deepEqual([fim.itens[0].saldo, fim.elegivel, fim.devolucoes.length], [0, false, 2]);
    assert.match(fim.motivoBloqueio, /já foram devolvidos/);
});

test('clique duplo simultâneo: um registro e uma chamada à Focus; o outro leva 409', async () => {
    const id = novaEntrada().id;
    const antes = posts().length;
    const r = await Promise.allSettled([svc.emitir(id, paraEmitir(1), USUARIO), svc.emitir(id, paraEmitir(1), USUARIO)]);
    assert.deepEqual(r.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(r.find((x) => x.status === 'rejected').reason.status, 409);
    assert.equal(db.fiscais.filter((f) => f.notaEntradaId === id).length, 1);
    assert.equal(posts().length - antes, 1);
});

test('recusa da Focus deixa ERRO com o motivo; reemitir reaproveita a mesma ref (também no clique duplo)', async () => {
    const id = novaEntrada().id;
    await rejeita(svc.emitir(id, paraEmitir(1, { motivo: 'RECUSAR este envio' }), USUARIO), 400, /recusada na validação/);
    const [reg] = db.fiscais.filter((f) => f.notaEntradaId === id);
    assert.equal(reg.status, 'ERRO');
    assert.match(reg.mensagemSefaz, /Validação Focus/);
    assert.equal((await svc.consultar(id)).itens[0].saldo, 10, 'erro não consome saldo');

    const antes = posts().length;
    const r = await Promise.allSettled([svc.emitir(id, paraEmitir(2), USUARIO), svc.emitir(id, paraEmitir(2), USUARIO)]);
    assert.deepEqual(r.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(posts().length - antes, 1);
    const depois = db.fiscais.filter((f) => f.notaEntradaId === id);
    assert.equal(depois.length, 1);
    assert.deepEqual([depois[0].ref, depois[0].status, depois[0].mensagemSefaz], [`nfdf-h-${id}-1`, 'PROCESSANDO', null]);
    assert.deepEqual(depois[0].devolucaoItens, [{ numeroItem: 1, quantidade: 2 }]);
});

test('rejeição da SEFAZ na consulta vira ERRO com a mensagem', async () => {
    const id = novaEntrada().id;
    const e = await svc.emitir(id, paraEmitir(1, { motivo: 'REJEITAR na sefaz' }), USUARIO);
    const c = await svc.consultarNota(id, e.id);
    assert.equal(c.status, 'ERRO');
    assert.match(c.mensagemSefaz, /Rejeicao simulada/);
});

test('sem resposta no envio: fica PROCESSANDO, não deixa reenviar; 404 depois de 5 min libera', async () => {
    const id = novaEntrada().id;
    const e = await svc.emitir(id, paraEmitir(1, { motivo: 'TIMEOUT no envio' }), USUARIO);
    assert.equal(e.status, 'PROCESSANDO');
    assert.match(e.mensagemSefaz, /Consultar/);
    await rejeita(svc.emitir(id, paraEmitir(1), USUARIO), 409);
    assert.equal((await svc.consultarNota(id, e.id)).status, 'PROCESSANDO', 'ainda recente: não desiste');
    db.fiscais.find((r) => r.id === e.id).atualizadoEm = new Date(Date.now() - 6 * 60 * 1000);
    const c = await svc.consultarNota(id, e.id);
    assert.equal(c.status, 'ERRO');
    assert.match(c.mensagemSefaz, /não recebeu/);
    assert.equal((await svc.emitir(id, paraEmitir(1), USUARIO)).status, 'PROCESSANDO');
});

test('motivo obrigatório, ambiente conferido e agente de IA nunca emite nem cancela', async () => {
    const id = novaEntrada().id;
    const antes = focusFalso.chamadas.length;
    await rejeita(svc.emitir(id, paraEmitir(1, { motivo: ' # ' }), USUARIO), 400, /motivo/);
    await rejeita(svc.emitir(id, paraEmitir(1, { motivo: 'x'.repeat(201) }), USUARIO), 400, /motivo/);
    await rejeita(svc.emitir(id, paraEmitir(1, { ambienteEsperado: 'producao' }), USUARIO), 409, /ambiente/);
    await rejeita(svc.emitir(id, paraEmitir(1, { ambienteEsperado: undefined }), USUARIO), 409);
    await assert.rejects(rodarComoAgente({ vendedorId: 'ag' }, () => svc.emitir(id, paraEmitir(1), USUARIO)), { codigo: 'AGENTE_ACAO_PROIBIDA' });
    await assert.rejects(rodarComoAgente({ vendedorId: 'ag' }, () => svc.cancelar(id, 'x', 'justificativa bem comprida')), { codigo: 'AGENTE_ACAO_PROIBIDA' });
    assert.equal(focusFalso.chamadas.length, antes);
    assert.equal(db.fiscais.filter((f) => f.notaEntradaId === id).length, 0);
});

test('canhoto: nota sem pedido não consulta pedido nem cria canhoto', async () => {
    const canhoto = require(R('services/canhotoService'));
    // o mock explode se `pedido.findUnique` ou `canhotoNota.*` forem chamados
    assert.equal(await canhoto.registrarDeNotaApp({ id: 'x', status: 'AUTORIZADO', ambiente: 'producao', chave: CHAVE, pedidoId: null }), null);
});

test('canhoto: "colocar o mês em dia" ignora a devolução a fornecedor (sem pedido) e não quebra', async () => {
    const canhoto = require(R('services/canhotoService'));
    const antes = { nf: modelos.notaFiscalApp.findMany, pedido: modelos.pedido, canhoto: modelos.canhotoNota };
    const criadoEm = new Date('2026-12-17T12:00:00Z');
    const base = { status: 'AUTORIZADO', ambiente: 'producao', criadoEm, numero: 1, serie: 1 };
    const notas = [
        { ...base, id: 'forn', tipo: 'DEVOLUCAO_FORNECEDOR', pedidoId: null, chave: '1'.repeat(44) },
        { ...base, id: 'venda', tipo: 'VENDA', pedidoId: 'p1', chave: '2'.repeat(44) },
    ];
    let gravadas = [];
    modelos.notaFiscalApp.findMany = async ({ where }) => notas.filter((n) => !(where.pedidoId?.not === null && n.pedidoId === null));
    modelos.pedido = {
        // como o Prisma real: null dentro de `in` é erro de validação
        findMany: async ({ where }) => {
            if (!where.id) return []; // candidatas do Conta Azul
            if (where.id.in.includes(null)) throw new Error('Argument `in`: Invalid value provided. Expected ListStringFieldRefInput, provided (Null).');
            return [{ id: 'p1', especial: false, cancelado: false, bonificacao: false, cliente: { Nome: 'Cliente' }, itens: [] }].filter((p) => where.id.in.includes(p.id));
        },
    };
    modelos.canhotoNota = {
        findMany: async () => [],
        createMany: async ({ data }) => { gravadas = data; return { count: data.length }; },
    };
    try {
        const r = await canhoto.backfill({ de: '2026-12-01', ate: '2026-12-31' });
        assert.deepEqual([r.criados, r.candidatos], [1, 1]);
        assert.deepEqual(gravadas.map((l) => l.notaAppId), ['venda']);
    } finally {
        modelos.notaFiscalApp.findMany = antes.nf;
        modelos.pedido = antes.pedido;
        modelos.canhotoNota = antes.canhoto;
    }
});

// ── conexão que cai e reenvio de ref reaproveitada ───────────────────────────
const registrosDe = (id) => db.fiscais.filter((f) => f.notaEntradaId === id);
/** Emite 1 CX (a Focus fica com a nota) e força o registro para ERRO, como se a resposta tivesse se perdido. */
async function erroComNotaNaFocus(motivo = 'envio original') {
    const id = novaEntrada().id;
    const e = await svc.emitir(id, paraEmitir(1, { motivo }), USUARIO);
    Object.assign(db.fiscais.find((r) => r.id === e.id), { status: 'ERRO', mensagemSefaz: 'erro antigo' });
    return { id, notaId: e.id };
}

test('conexão cai depois de a Focus receber ("terminated"): fica PROCESSANDO e Consultar acha a nota', async () => {
    const id = novaEntrada().id;
    const e = await svc.emitir(id, paraEmitir(1, { motivo: 'QUEDA na resposta' }), USUARIO);
    assert.equal(e.status, 'PROCESSANDO');
    assert.match(e.mensagemSefaz, /Consultar/);
    await rejeita(svc.emitir(id, paraEmitir(2), USUARIO), 409);
    const c = await svc.consultarNota(id, e.id);
    assert.equal(c.status, 'AUTORIZADO');
    assert.deepEqual(c.itens, [{ numeroItem: 1, quantidade: 1 }]);
});

test('token da Focus ausente: recusa antes de gravar qualquer registro', async () => {
    const id = novaEntrada().id;
    const token = process.env.FOCUS_NFE_TOKEN_HOMOLOGACAO;
    delete process.env.FOCUS_NFE_TOKEN_HOMOLOGACAO;
    try {
        await rejeita(svc.emitir(id, paraEmitir(1), USUARIO), 400, /Token Focus/);
        assert.equal(registrosDe(id).length, 0);
    } finally { process.env.FOCUS_NFE_TOKEN_HOMOLOGACAO = token; }
});

/** Troca uma função do cliente Focus só durante `fn`. */
async function comFocus(metodo, falsa, fn) {
    const focus = require(R('services/focusNfeService'));
    const original = focus[metodo];
    focus[metodo] = falsa;
    try { return await fn(); } finally { focus[metodo] = original; }
}

test('reenvio e a Focus já tem a nota: não envia nada, vale a nota dela com os dados e a data originais', async () => {
    const { id, notaId } = await erroComNotaNaFocus();
    const antes = copia(registrosDe(id)[0]);
    const enviados = posts().length;
    await rejeita(svc.emitir(id, paraEmitir(2, { motivo: 'reenvio com outra quantidade' }), USUARIO), 409, /Nada novo foi emitido/);
    assert.equal(posts().length, enviados, 'não pode haver POST');
    const [reg] = registrosDe(id);
    assert.equal(registrosDe(id).length, 1);
    assert.deepEqual([reg.id, reg.status, reg.motivo], [notaId, 'AUTORIZADO', 'envio original']);
    assert.deepEqual(reg.devolucaoItens, [{ numeroItem: 1, quantidade: 1 }]);
    assert.equal(reg.payloadEnviado.items[0].quantidade_comercial, 1);
    assert.equal(reg.criadoEm.getTime(), antes.criadoEm.getTime());
    assert.ok(reg.numero > 0 && reg.chave.length === 44);
    assert.equal((await svc.consultar(id)).itens[0].saldo, 9);
});

test('reenvio que ficaria sem resposta não troca a quantidade da nota que a Focus já tem', async () => {
    const { id } = await erroComNotaNaFocus();
    await rejeita(svc.emitir(id, paraEmitir(2, { motivo: 'TIMEOUT no reenvio' }), USUARIO), 409, /Nada novo foi emitido/);
    const [reg] = registrosDe(id);
    assert.deepEqual([reg.status, reg.devolucaoItens], ['AUTORIZADO', [{ numeroItem: 1, quantidade: 1 }]]);
});

test('reenvio e a nota ainda está processando na Focus: fica PROCESSANDO com os dados antigos', async () => {
    const { id } = await erroComNotaNaFocus('DEMORAR envio original');
    const antes = copia(registrosDe(id)[0]);
    const enviados = posts().length;
    await rejeita(svc.emitir(id, paraEmitir(2), USUARIO), 409, /Nada novo foi emitido/);
    assert.equal(posts().length, enviados);
    const [reg] = registrosDe(id);
    assert.deepEqual([reg.status, reg.motivo, reg.mensagemSefaz], ['PROCESSANDO', 'DEMORAR envio original', null]);
    assert.deepEqual(reg.devolucaoItens, [{ numeroItem: 1, quantidade: 1 }]);
    assert.equal(reg.criadoEm.getTime(), antes.criadoEm.getTime());
});

test('reenvio e a consulta da ref falha: 409, sem enviar e sem gravar nada', async () => {
    const { id } = await erroComNotaNaFocus();
    const antes = copia(registrosDe(id)[0]);
    const enviados = posts().length;
    const falhas = [
        async () => { throw new TypeError('terminated'); },
        async () => ({ httpStatus: 500, data: { mensagem: 'erro interno' } }),
        async () => ({ httpStatus: 401, data: { erro_html: 'Access denied' } }),
        async () => ({ httpStatus: 200, data: { status: 'status_desconhecido' } }),
    ];
    for (const falha of falhas) {
        await comFocus('consultar', falha, () => rejeita(svc.emitir(id, paraEmitir(2), USUARIO), 409, /Nada foi emitido/));
    }
    assert.equal(posts().length, enviados);
    assert.deepEqual(registrosDe(id), [antes]);
});

test('reenvio e a Focus tem a nota cancelada: grava CANCELADO; a próxima emissão abre outra ref', async () => {
    const { id } = await erroComNotaNaFocus();
    focusFalso.emitidas.get(`nfdf-h-${id}-1`).cancelada = true;
    await rejeita(svc.emitir(id, paraEmitir(2), USUARIO), 409, /Nada novo foi emitido/);
    assert.deepEqual([registrosDe(id)[0].status, registrosDe(id)[0].devolucaoItens], ['CANCELADO', [{ numeroItem: 1, quantidade: 1 }]]);
    const nova = await svc.emitir(id, paraEmitir(2), USUARIO);
    assert.equal(db.fiscais.find((r) => r.id === nova.id).ref, `nfdf-h-${id}-2`);
});

test('reenvio depois de rejeição da SEFAZ (erro_autorizacao) segue e envia os dados novos', async () => {
    const id = novaEntrada().id;
    const e = await svc.emitir(id, paraEmitir(1, { motivo: 'REJEITAR na sefaz' }), USUARIO);
    await svc.consultarNota(id, e.id);
    const enviados = posts().length;
    const r = await svc.emitir(id, paraEmitir(2), USUARIO);
    assert.equal(posts().length - enviados, 1);
    assert.deepEqual([r.id, r.status, r.itens[0].quantidade], [e.id, 'PROCESSANDO', 2]);
});

test('reenvio: a Focus não tem nota dessa ref e recusa de novo: ERRO com o motivo da recusa', async () => {
    const id = novaEntrada().id;
    await rejeita(svc.emitir(id, paraEmitir(1, { motivo: 'RECUSAR primeiro' }), USUARIO), 400);
    const consultas = () => focusFalso.chamadas.filter((c) => c.metodo === 'GET' && c.caminho === `/v2/nfe/nfdf-h-${id}-1`).length;
    assert.equal(consultas(), 0, 'ref nova não precisa consultar');
    await rejeita(svc.emitir(id, paraEmitir(2, { motivo: 'RECUSAR de novo' }), USUARIO), 400, /recusada na validação/);
    assert.equal(consultas(), 1);
    const [reg] = registrosDe(id);
    assert.equal(reg.status, 'ERRO');
    assert.match(reg.mensagemSefaz, /Validação Focus/);
});

test('falha no envio grava PROCESSANDO mesmo que um Consultar concorrente tenha marcado ERRO no meio', async () => {
    const falhas = [
        async () => { throw new TypeError('terminated'); },
        async () => ({ httpStatus: 502, data: { mensagem: 'bad gateway' } }),
    ];
    for (const falha of falhas) {
        const id = novaEntrada().id;
        const r = await comFocus('emitir', async () => {
            Object.assign(registrosDe(id)[0], { status: 'ERRO' });
            return falha();
        }, () => svc.emitir(id, paraEmitir(1), USUARIO));
        assert.equal(r.status, 'PROCESSANDO');
        assert.match(r.mensagemSefaz, /Consultar/);
        assert.equal(registrosDe(id)[0].status, 'PROCESSANDO');
    }
});

// ── rotas: permissões, DANFE/XML e ZIP ───────────────────────────────────────
test('rotas: permissões, DANFE/XML da devolução com Notas Recebidas e rótulo no ZIP', async () => {
    stubModule(R('services/xmlNfeService.js'), { obterXmlNotaApp: async () => XML, obterXmlNotaCA: async () => XML });
    const authMiddleware = require(R('middlewares/authMiddleware'));
    const app = express();
    app.use(express.json());
    app.use('/api/notas-entrada', require(R('routes/notasEntrada')));
    app.use('/api/notas-fiscais', authMiddleware, require(R('routes/notasFiscaisRoutes')));
    const srv = await startTestServer(app);
    const usuario = (id, permissoes) => {
        db.vendedores.set(id, { id, nome: id, ativo: true, agente: false, permissoes });
        return { Authorization: `Bearer ${jwt.sign({ id }, process.env.JWT_SECRET)}` };
    };
    const admin = usuario('adm', { admin: true });
    const recebidas = usuario('rec', { Pode_Acessar_Notas_Recebidas: true });
    const fiscais = usuario('fis', { Pode_Acessar_Notas_Fiscais: true });
    const emissor = usuario('emi', { Pode_Emitir_NF: true, Pode_Acessar_Notas_Recebidas: true });
    const nada = usuario('nad', { Pode_Baixar_Contas_Pagar: true });
    try {
        const id = novaEntrada().id;
        const base = `/api/notas-entrada/${id}/devolucao-fornecedor`;
        assert.equal((await srv.request('GET', base, { headers: recebidas })).status, 200);
        assert.equal((await srv.request('GET', base, { headers: fiscais })).status, 200);
        assert.equal((await srv.request('GET', base, { headers: nada })).status, 403);
        for (const rota of [`${base}/previa`, `${base}/emitir`, `${base}/x/consultar`, `${base}/x/cancelar`]) {
            const r = await srv.request('POST', rota, { headers: recebidas, body: paraEmitir(1) });
            assert.equal(r.status, 403, rota);
            assert.match(r.body.error, /emitir notas/);
        }
        const previa = await srv.request('POST', `${base}/previa`, { headers: emissor, body: um(1) });
        assert.deepEqual([previa.status, previa.body.totais.valorIcms], [200, 24.9]);
        const erro = await srv.request('POST', `${base}/previa`, { headers: emissor, body: um(99) });
        assert.equal(erro.status, 400);
        assert.match(erro.body.error, /no máximo/);
        const emitida = await srv.request('POST', `${base}/emitir`, { headers: emissor, body: paraEmitir(1) });
        assert.deepEqual([emitida.status, emitida.body.ok, emitida.body.devolucao.status], [200, true, 'PROCESSANDO']);
        const notaId = emitida.body.devolucao.id;
        const consultada = await srv.request('POST', `${base}/${notaId}/consultar`, { headers: emissor, body: {} });
        assert.equal(consultada.body.devolucao.status, 'AUTORIZADO');

        const danfe = await srv.request('GET', `/api/notas-fiscais/${notaId}/danfe`, { headers: recebidas });
        assert.equal(danfe.status, 200);
        assert.match(danfe.headers.get('content-type'), /pdf/);
        assert.equal((await srv.request('GET', `/api/notas-fiscais/${notaId}/xml`, { headers: recebidas })).status, 200);
        assert.equal((await srv.request('GET', `/api/notas-fiscais/${notaId}/xml`, { headers: admin })).status, 200);
        assert.equal((await srv.request('GET', `/api/notas-fiscais/${notaId}/danfe`, { headers: nada })).status, 403);
        db.fiscais.push({ id: 'venda1', tipo: 'VENDA', ref: 'nf-h-1', status: 'AUTORIZADO', criadoEm: new Date() });
        assert.equal((await srv.request('GET', '/api/notas-fiscais/venda1/danfe', { headers: recebidas })).status, 403);
        assert.equal((await srv.request('GET', '/api/notas-fiscais/venda1/xml', { headers: recebidas })).status, 403);

        // ZIP da contabilidade (só produção): rótulo próprio, sem "pedido"
        const lista = db.fiscais;
        db.fiscais = [{ id: 'p1', tipo: 'DEVOLUCAO_FORNECEDOR', ref: 'nfdf-p-a-1', numero: 77, status: 'AUTORIZADO', ambiente: 'producao', criadoEm: new Date(), pedido: null, notaEntrada: { numero: '1558113' } }];
        const zip = await fetch(`${srv.baseUrl}/api/notas-fiscais/xmls-zip?de=2026-01-01&ate=2027-12-31`, { headers: admin });
        assert.equal(zip.status, 200);
        const nomes = new AdmZip(Buffer.from(await zip.arrayBuffer())).getEntries().map((x) => x.entryName);
        assert.deepEqual(nomes, ['nfe-77-devolucao-fornecedor-entrada-1558113.xml']);
        db.fiscais = lista;
    } finally {
        await srv.close();
    }
});

// ── virada de regime (Simples -> normal em 01/01/2027) ───────────────────────
// A regra desta devolução (CRT 1 + CSOSN 900) foi aprovada pela contabilidade SÓ para o Simples.
// No regime normal o app recusa (4xx) ANTES de gravar e de falar com a Focus.
const MSG_NORMAL = /regime normal \(a partir de 01\/01\/2027\): aguardando a regra da contabilidade\. A nota não foi emitida\./;

test('regime: antes da virada (31/12/2026 12:00) a prévia e a emissão saem como sempre (CSOSN 900, data_emissao do dia)', async () => {
    await noRelogio('2026-12-31T15:00:00Z', async () => {
        const id = novaEntrada().id;
        const p = await svc.montarPrevia(id, um(1, { motivo: 'faltou' }));
        assert.equal(p.payload.data_emissao, '2026-12-31T12:00:00-03:00');
        assert.equal(p.payload.items[0].icms_situacao_tributaria, '900');
        assert.equal(p.payload.regime_tributario_emitente, 1);
        const enviosAntes = posts().length;
        const e = await svc.emitir(id, paraEmitir(1), USUARIO);
        assert.equal(e.status, 'PROCESSANDO');
        assert.equal(posts().length, enviosAntes + 1);
        const enviado = posts().at(-1).corpo;
        assert.equal(enviado.data_emissao, '2026-12-31T12:00:00-03:00');
        assert.equal(enviado.regime_tributario_emitente, 1);
    });
});

test('regime: a partir de 01/01/2027 a prévia e a emissão são recusadas (422) e a Focus NÃO é chamada nem se grava nada', async () => {
    await noRelogio('2027-01-01T15:00:00Z', async () => {
        const id = novaEntrada().id;
        const antes = db.fiscais.length;
        const chamadasAntes = focusFalso.chamadas.length;
        await rejeita(svc.montarPrevia(id, um(1, { motivo: 'faltou' })), 422, MSG_NORMAL);
        await rejeita(svc.emitir(id, paraEmitir(1), USUARIO), 422, MSG_NORMAL);
        assert.equal(db.fiscais.length, antes, 'nada gravado');
        assert.equal(focusFalso.chamadas.length, chamadasAntes, 'Focus não foi chamada');
    });
});

test('regime: fronteira — 31/12/2026 23:59:59 (Brasília) ainda é Simples; 01/01/2027 00:00:00 já é regime normal', async () => {
    await noRelogio('2027-01-01T02:59:59Z', async () => {
        const p = await svc.montarPrevia(novaEntrada().id, um(1, { motivo: 'faltou' }));
        assert.equal(p.payload.data_emissao, '2026-12-31T23:59:59-03:00');
        assert.equal(p.payload.items[0].icms_situacao_tributaria, '900');
    });
    await noRelogio('2027-01-01T03:00:00Z', async () => {
        const id = novaEntrada().id;
        const chamadasAntes = focusFalso.chamadas.length;
        await rejeita(svc.montarPrevia(id, um(1, { motivo: 'faltou' })), 422, MSG_NORMAL);
        await rejeita(svc.emitir(id, paraEmitir(1), USUARIO), 422, MSG_NORMAL);
        assert.equal(focusFalso.chamadas.length, chamadasAntes);
    });
});

test('regime: em homologação forçar "normal" aciona a trava mesmo antes da virada; forçar "simples" libera depois dela', async () => {
    const id = novaEntrada().id;
    // relógio padrão = 15/12/2026 (Simples)
    await rejeita(svc.montarPrevia(id, um(1, { motivo: 'faltou' }), { regimeForcado: 'normal' }), 422, MSG_NORMAL);
    await rejeita(svc.emitir(id, paraEmitir(1), USUARIO, { regimeForcado: 'normal' }), 422, MSG_NORMAL);
    assert.equal(db.fiscais.filter((r) => r.notaEntradaId === id).length, 0);
    await noRelogio('2027-03-10T15:00:00Z', async () => {
        const p = await svc.montarPrevia(id, um(1, { motivo: 'faltou' }), { regimeForcado: 'simples' });
        assert.equal(p.payload.items[0].icms_situacao_tributaria, '900');
    });
});

test('regime: depois da virada, consultar e cancelar uma nota JÁ emitida continuam livres', async () => {
    const id = novaEntrada().id;
    const e = await svc.emitir(id, paraEmitir(1), USUARIO); // 15/12/2026
    await noRelogio('2027-01-05T15:00:00Z', async () => {
        const c = await svc.consultarNota(id, e.id);
        assert.equal(c.status, 'AUTORIZADO');
        const x = await svc.cancelar(id, e.id, 'cancelamento depois da virada de regime');
        assert.equal(x.status, 'CANCELADO');
    });
});

test.after(() => {
    focusFalso.restaurar();
    fs.rmSync(TMP, { recursive: true, force: true });
});
