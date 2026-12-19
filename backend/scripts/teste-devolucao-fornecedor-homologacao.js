/**
 * TESTE PONTA A PONTA, REPETÍVEL, da NF-e de DEVOLUÇÃO A FORNECEDOR contra a HOMOLOGAÇÃO REAL da Focus.
 * (Sem valor fiscal: nada disto vai à SEFAZ de produção.)
 *
 * Uso:   cd backend && node scripts/teste-devolucao-fornecedor-homologacao.js [--salvar]
 *   --salvar  grava XML/DANFE das notas em docs/devolucao-fornecedor/homologacao/
 *
 * O que faz (cada rodada usa chaves novas; pode rodar quantas vezes quiser):
 *   1. Emite DUAS notas de apoio Hardt -> Seara (venda de 10 CX de banha, R$ 2.075,40) na homologação.
 *      A SEFAZ de homologação só aceita a devolução se a nota referenciada existir lá; a nota real
 *      da Seara (produção) não existe. A nota de apoio faz esse papel.
 *   2. Registra cada apoio como NotaEntrada no banco de teste, com o XML da Seara (tests/fixtures)
 *      trocando só a chave/nº pelos da nota de apoio autorizada — porque a nota de apoio sai da
 *      Hardt (emitente = Hardt) e a devolução precisa ler o fornecedor como EMITENTE do XML.
 *   3. Pelo serviço de verdade (devolucaoFornecedorNfeService): devolução PARCIAL (1 CX) e TOTAL (10 CX),
 *      consulta até o status final, baixa o XML autorizado e confere: tpNF 1, finNFe 4, CFOP 5201,
 *      CSOSN 900, vBC/pICMS/vICMS, NFref no cabeçalho, sem DFeReferenciado, sem IBS/CBS, sem IPI.
 *   4. Confere que o saldo é respeitado (depois de 1 CX, pedir 10 CX é recusado).
 *   5. SEMPRE (mesmo em falha) cancela todas as devoluções e as notas de apoio, e apaga as linhas de teste.
 *
 * TRAVAS (recusa rodar fora disto):
 *   - FOCUS_NFE_AMBIENTE tem que ser exatamente "homologacao" e o host da Focus homologacao.focusnfe.com.br;
 *   - DATABASE_URL tem que ser LOCAL e do banco hardt_devfornec (nunca hardt_local nem produção);
 *   - precisa de FOCUS_NFE_TOKEN_HOMOLOGACAO.
 */
require('dotenv').config();

// ── travas (ANTES de carregar qualquer serviço) ──────────────────────────────
function abortar(msg) {
    console.error('⛔ ABORTADO: ' + msg);
    process.exit(2);
}
if (process.env.FOCUS_NFE_AMBIENTE !== 'homologacao') {
    abortar('FOCUS_NFE_AMBIENTE precisa ser exatamente "homologacao" (este teste emite notas de verdade na Focus).');
}
if (!process.env.FOCUS_NFE_TOKEN_HOMOLOGACAO) abortar('FOCUS_NFE_TOKEN_HOMOLOGACAO não configurado.');
if (process.env.NODE_ENV === 'production') abortar('NODE_ENV=production.');
let bancoUrl;
try { bancoUrl = new URL(process.env.DATABASE_URL || ''); } catch { abortar('DATABASE_URL ausente ou ilegível.'); }
const banco = decodeURIComponent(bancoUrl.pathname || '').replace(/^\//, '');
if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(bancoUrl.hostname) || banco !== 'hardt_devfornec') {
    abortar(`só roda no banco local "hardt_devfornec" (host=${bancoUrl.hostname}, banco=${banco}).`);
}

const fs = require('fs');
const os = require('os');
const path = require('path');
const prisma = require('../config/database');
const focusNfe = require('../services/focusNfeService');
const svc = require('../services/devolucaoFornecedorNfeService');

if (new URL(focusNfe.urlBase()).hostname !== 'homologacao.focusnfe.com.br' || focusNfe.ambiente() !== 'homologacao') {
    abortar(`host da Focus inesperado (${focusNfe.urlBase()}). Só homologacao.focusnfe.com.br.`);
}

const SALVAR = process.argv.includes('--salvar');
const DESTINO = path.join(__dirname, '../../docs/devolucao-fornecedor/homologacao');
const FIXTURE = path.join(__dirname, '../tests/fixtures/nfe-seara-1558113.xml');
const CHAVE_FIXTURE = '42261202914460043801550010015581131262243733';
const NUMERO_FIXTURE = '1558113';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'devforn-homolog-'));
const RODADA = Date.now().toString(36);
// Depois de 01/01/2027 o app recusa esta devolução no regime normal; este roteiro valida o Simples (CSOSN 900), então força o regime (só vale em homologação).
const REGIME = { regimeForcado: 'simples' };
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const info = (m) => console.log('  · ' + m);
let falhas = 0;
function checar(cond, msg) {
    if (cond) console.log('  ✓ ' + msg);
    else { falhas += 1; console.error('  ✗ FALHOU: ' + msg); }
}

// Tudo que precisa ser desfeito no final
const apoios = [];       // { ref, chave, numero, xml }
const entradas = [];     // ids de NotaEntrada de teste
const devolucoes = [];   // { entradaId, id (NotaFiscalApp), rotulo }

// ── Focus: nota de apoio ─────────────────────────────────────────────────────
async function aguardarFocus(ref, tentativas = 40) {
    for (let i = 0; i < tentativas; i += 1) {
        const { httpStatus, data } = await focusNfe.consultar(ref);
        if (httpStatus === 200 && data.status && data.status !== 'processando_autorizacao') return data;
        await dormir(3000);
    }
    throw new Error(`Focus não concluiu a nota ${ref} em ${tentativas * 3}s`);
}

async function emitirApoio(rotulo) {
    const ref = `apoio-devforn-h-${RODADA}-${rotulo}`;
    const agora = new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 19) + '-03:00';
    const total = 2075.4;
    const payload = {
        natureza_operacao: 'Venda de Mercadorias / Produtos',
        data_emissao: agora,
        data_entrada_saida: agora,
        tipo_documento: 1,
        finalidade_emissao: 1,
        local_destino: 1,
        consumidor_final: 0,
        presenca_comprador: 1,
        cnpj_emitente: '08766459000102',
        nome_emitente: 'HARDT DOCES E SALGADOS LTDA',
        nome_fantasia_emitente: 'HARDT DOCES E SALGADOS LTDA',
        logradouro_emitente: 'R 15 DE OUTUBRO',
        numero_emitente: '170',
        bairro_emitente: 'RIO BONITO',
        municipio_emitente: 'Joinville',
        uf_emitente: 'SC',
        cep_emitente: '89239700',
        inscricao_estadual_emitente: '255372744',
        regime_tributario_emitente: 1,
        cnpj_destinatario: '02914460043801',
        nome_destinatario: 'SEARA ALIMENTOS LTDA',
        indicador_inscricao_estadual_destinatario: 1,
        inscricao_estadual_destinatario: '260326259',
        logradouro_destinatario: 'ROD ANTONIO HEIL',
        numero_destinatario: '4155',
        bairro_destinatario: 'ITAIPAVA',
        municipio_destinatario: 'ITAJAI',
        uf_destinatario: 'SC',
        cep_destinatario: '88316003',
        pais_destinatario: 'Brasil',
        modalidade_frete: 9,
        valor_frete: 0,
        valor_seguro: 0,
        valor_desconto: 0,
        valor_outras_despesas: 0,
        valor_produtos: total,
        valor_total: total,
        formas_pagamento: [{ forma_pagamento: '01', valor_pagamento: total }],
        informacoes_adicionais_contribuinte: 'NOTA DE APOIO DO TESTE DE HOMOLOGACAO DA DEVOLUCAO A FORNECEDOR',
        items: [{
            numero_item: 1,
            codigo_produto: '205388',
            descricao: 'BANHA SUINA 18KG',
            cfop: '5102',
            codigo_ncm: '15011000',
            cest: '1708701',
            unidade_comercial: 'CX',
            unidade_tributavel: 'CX',
            quantidade_comercial: 10,
            quantidade_tributavel: 10,
            valor_unitario_comercial: 207.54,
            valor_unitario_tributavel: 207.54,
            valor_bruto: total,
            inclui_no_total: 1,
            icms_origem: 0,
            icms_situacao_tributaria: '102',
            pis_situacao_tributaria: '49',
            cofins_situacao_tributaria: '49',
        }],
    };
    const resp = await focusNfe.emitir(ref, payload);
    if (resp.httpStatus >= 400) throw new Error(`Focus recusou a nota de apoio ${rotulo}: ${JSON.stringify(resp.data).slice(0, 400)}`);
    const apoio = { ref, rotulo, chave: null, numero: null, xml: null };
    apoios.push(apoio); // já entra na lista de cancelamento
    const dados = await aguardarFocus(ref);
    if (dados.status !== 'autorizado') throw new Error(`Nota de apoio ${rotulo} não autorizou: ${dados.status} ${dados.mensagem_sefaz || ''}`);
    apoio.chave = String(dados.chave_nfe).replace(/\D/g, ''); // a Focus devolve "NFe" + 44 dígitos
    apoio.numero = String(dados.numero);
    apoio.xml = (await focusNfe.baixarArquivo(dados.caminho_xml_nota_fiscal)).toString('utf8');
    info(`apoio ${rotulo}: NF ${apoio.numero} chave ${apoio.chave}`);
    return apoio;
}

// Registra o apoio como nota RECEBIDA: XML da Seara com a chave/nº do apoio autorizado.
async function registrarComoRecebida(apoio) {
    const xml = fs.readFileSync(FIXTURE, 'utf8')
        .split(CHAVE_FIXTURE).join(apoio.chave)
        .replace(`<nNF>${NUMERO_FIXTURE}</nNF>`, `<nNF>${apoio.numero}</nNF>`);
    const arquivo = path.join(TMP, `${apoio.chave}.xml`);
    fs.writeFileSync(arquivo, xml);
    const nota = await prisma.notaEntrada.create({
        data: {
            tipo: 'NFE', chave: apoio.chave, numero: apoio.numero, serie: '1', status: 'NOVA', xmlPath: arquivo,
            fornecedorCnpj: '02914460043801', fornecedorNome: 'SEARA ALIMENTOS LTDA', emissao: new Date(),
        },
    });
    entradas.push(nota.id);
    return nota;
}

// ── conferências no XML autorizado ───────────────────────────────────────────
const tag = (xml, nome) => (xml.match(new RegExp(`<${nome}>([^<]*)</${nome}>`)) || [])[1];
function conferirXml(rotulo, xml, { chaveOrigem, base, icms }) {
    const bloco = (xml.match(/<ICMSSN900>[\s\S]*?<\/ICMSSN900>/) || [''])[0];
    checar(tag(xml, 'tpNF') === '1', `${rotulo}: tpNF = 1 (saída)`);
    checar(tag(xml, 'finNFe') === '4', `${rotulo}: finNFe = 4 (devolução)`);
    checar(tag(xml, 'CFOP') === '5201', `${rotulo}: CFOP 5201`);
    checar(tag(bloco, 'CSOSN') === '900', `${rotulo}: CSOSN 900`);
    checar(Number(tag(bloco, 'vBC')) === base, `${rotulo}: vBC = ${base} (veio ${tag(bloco, 'vBC')})`);
    checar(Number(tag(bloco, 'pICMS')) === 12, `${rotulo}: pICMS = 12 (veio ${tag(bloco, 'pICMS')})`);
    checar(Number(tag(bloco, 'vICMS')) === icms, `${rotulo}: vICMS = ${icms} (veio ${tag(bloco, 'vICMS')})`);
    checar(new RegExp(`<NFref><refNFe>${chaveOrigem}</refNFe></NFref>`).test(xml), `${rotulo}: NFref no cabeçalho aponta para a nota de origem`);
    checar(!/DFeReferenciado/.test(xml), `${rotulo}: sem DFeReferenciado (referência por item)`);
    checar(!/IBSCBS|<gIBS|<gCBS|vIBS|vCBS/.test(xml), `${rotulo}: sem IBS/CBS`);
    checar(!/<IPI>|<IPITrib|<IPINT/.test(xml), `${rotulo}: sem IPI`);
    checar(tag(xml, 'vNF') === (rotulo.startsWith('total') ? '2075.40' : '207.54'), `${rotulo}: vNF = valor devolvido (veio ${tag(xml, 'vNF')})`);
}

async function devolver(rotulo, entrada, apoio, quantidade, esperado) {
    const dados = { itens: [{ numeroItem: 1, quantidade }], cfop: '5201', motivo: `teste de homologacao ${RODADA} ${rotulo}`, ambienteEsperado: 'homologacao' };
    const previa = await svc.montarPrevia(entrada.id, dados, REGIME);
    checar(previa.totais.valorIcms === esperado.icms && previa.totais.baseIcms === esperado.base, `${rotulo}: prévia base ${previa.totais.baseIcms} / ICMS ${previa.totais.valorIcms}`);
    checar(Array.isArray(previa.payload.notas_referenciadas) && previa.payload.items[0].chave_acesso_dfe_referenciado === undefined,
        `${rotulo}: payload leva a referência só no cabeçalho`);

    let dev = await svc.emitir(entrada.id, dados, { id: null, nome: 'teste-homologacao' }, REGIME);
    devolucoes.push({ entradaId: entrada.id, id: dev.id, rotulo });
    for (let i = 0; i < 40 && dev.status === 'PROCESSANDO'; i += 1) {
        await dormir(3000);
        dev = await svc.consultarNota(entrada.id, dev.id);
    }
    checar(dev.status === 'AUTORIZADO', `${rotulo}: AUTORIZADO pela SEFAZ de homologação (status ${dev.status}${dev.mensagemSefaz ? ' - ' + dev.mensagemSefaz : ''})`);
    if (dev.status !== 'AUTORIZADO') return null;
    info(`${rotulo}: NF ${dev.numero} série ${dev.serie} chave ${dev.chave}`);

    const reg = await prisma.notaFiscalApp.findUnique({ where: { id: dev.id } });
    const xml = (await focusNfe.baixarArquivo(reg.caminhoXml)).toString('utf8');
    const danfe = await focusNfe.baixarArquivo(reg.caminhoDanfe);
    checar(danfe.slice(0, 4).toString() === '%PDF', `${rotulo}: DANFE é um PDF (${danfe.length} bytes)`);
    conferirXml(rotulo, xml, { chaveOrigem: apoio.chave, ...esperado });
    if (SALVAR) {
        const nome = `${rotulo}-nf${dev.numero}`;
        fs.mkdirSync(DESTINO, { recursive: true });
        fs.writeFileSync(path.join(DESTINO, `${nome}.xml`), xml);
        fs.writeFileSync(path.join(DESTINO, `${nome}-danfe.pdf`), danfe);
        fs.writeFileSync(path.join(DESTINO, `apoio-${rotulo}-nf${apoio.numero}.xml`), apoio.xml);
        info(`salvo em docs/devolucao-fornecedor/homologacao/${nome}.xml (+ DANFE e XML do apoio)`);
    }
    return dev;
}

// ── limpeza: cancela tudo, sempre ────────────────────────────────────────────
async function cancelarComRetentativa(fn, rotulo) {
    for (let i = 1; i <= 5; i += 1) {
        try {
            const r = await fn();
            return r;
        } catch (e) {
            if (i === 5) { falhas += 1; console.error(`  ✗ NÃO consegui cancelar ${rotulo}: ${e.message}`); return null; }
            await dormir(4000);
        }
    }
    return null;
}

async function limpar() {
    console.log('\n[limpeza] cancelando as notas de homologação e apagando as linhas de teste');
    for (const d of devolucoes) {
        const reg = await prisma.notaFiscalApp.findUnique({ where: { id: d.id } }).catch(() => null);
        if (!reg) continue;
        let atual = reg;
        // envio que ficou em andamento: espera concluir para poder cancelar
        for (let i = 0; i < 20 && atual.status === 'PROCESSANDO'; i += 1) {
            await dormir(3000);
            try { await svc.consultarNota(d.entradaId, d.id); } catch { /* tenta de novo */ }
            atual = await prisma.notaFiscalApp.findUnique({ where: { id: d.id } });
        }
        if (atual.status === 'AUTORIZADO') {
            const r = await cancelarComRetentativa(
                () => svc.cancelar(d.entradaId, d.id, `Cancelamento do teste de homologacao ${RODADA}`), `devolucao ${d.rotulo}`,
            );
            if (r) checar(r.status === 'CANCELADO', `devolução ${d.rotulo} (NF ${atual.numero}) cancelada`);
        }
    }
    for (const a of apoios) {
        let dados = null;
        try { dados = (await focusNfe.consultar(a.ref)).data; } catch { /* segue */ }
        if (dados?.status === 'processando_autorizacao') { try { dados = await aguardarFocus(a.ref, 20); } catch { /* segue */ } }
        if (dados?.status !== 'autorizado') continue;
        const r = await cancelarComRetentativa(async () => {
            const { data } = await focusNfe.cancelar(a.ref, `Cancelamento da nota de apoio do teste ${RODADA}`);
            if (data?.status !== 'cancelado') throw new Error(data?.mensagem_sefaz || data?.mensagem || 'cancelamento não aceito');
            return data;
        }, `apoio ${a.rotulo}`);
        if (r) checar(true, `nota de apoio ${a.rotulo} (NF ${a.numero}) cancelada`);
    }
    try {
        await prisma.notaFiscalApp.deleteMany({ where: { notaEntradaId: { in: entradas } } });
        await prisma.notaEntrada.deleteMany({ where: { id: { in: entradas } } });
    } catch (e) {
        console.error('  (aviso) não consegui apagar as linhas de teste do banco:', e.message);
    }
    fs.rmSync(TMP, { recursive: true, force: true });
}

// ── execução ─────────────────────────────────────────────────────────────────
(async () => {
    console.log(`Teste ponta a ponta da devolução a fornecedor — Focus ${focusNfe.urlBase()} / banco ${banco} / rodada ${RODADA}`);
    try {
        console.log('\n[1] notas de apoio (Hardt -> Seara) na homologação');
        const apoioParcial = await emitirApoio('parcial');
        const apoioTotal = await emitirApoio('total');
        const entradaParcial = await registrarComoRecebida(apoioParcial);
        const entradaTotal = await registrarComoRecebida(apoioTotal);

        console.log('\n[2] devolução PARCIAL (1 CX)');
        const parcial = await devolver('parcial-1cx', entradaParcial, apoioParcial, 1, { base: 207.54, icms: 24.9 });

        console.log('\n[3] saldo respeitado');
        try {
            await svc.montarPrevia(entradaParcial.id, { itens: [{ numeroItem: 1, quantidade: 10 }] }, REGIME);
            checar(false, 'pedir 10 CX depois de devolver 1 CX deveria ser recusado');
        } catch (e) {
            checar(e.status === 400 && /no máximo 9/.test(e.message), `pedir 10 CX depois de 1 CX é recusado (${e.message})`);
        }
        if (parcial) {
            const lista = await svc.consultar(entradaParcial.id);
            checar(lista.itens[0].saldo === 9 && lista.itens[0].quantidadeDevolvida === 1, 'saldo do item = 9 CX');
        }

        console.log('\n[4] devolução TOTAL (10 CX)');
        await devolver('total-10cx', entradaTotal, apoioTotal, 10, { base: 2075.4, icms: 249.05 });
    } catch (e) {
        falhas += 1;
        console.error('  ✗ ERRO NO TESTE:', e.message);
    } finally {
        try { await limpar(); } catch (e) { falhas += 1; console.error('  ✗ ERRO NA LIMPEZA:', e.message); }
        await prisma.$disconnect().catch(() => {});
    }
    console.log(falhas ? `\nRESULTADO: ${falhas} FALHA(S)` : '\nRESULTADO: TUDO OK');
    process.exit(falhas ? 1 : 0);
})();
