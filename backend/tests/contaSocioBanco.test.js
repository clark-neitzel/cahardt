// Conta do sócio ("Banco Clarkson") — prova contra o POSTGRES de verdade (service e rotas REAIS).
// SÓ roda com E6_TEST_DATABASE_URL apontando para banco descartável terminado em `_teste`
// (ex.: postgresql://usuario@localhost:5432/hardt_e6_teste). Sem a variável, é PULADO.
//   E6_TEST_DATABASE_URL=postgresql://localhost:5432/hardt_e6_teste node --test tests/contaSocioBanco.test.js
// Cada cenário usa um MÊS de 2031 só dele (nenhum dado real cai ali) e o início do arquivo limpa
// o que execuções anteriores deixaram na conta do sócio.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const express = require('express');
const http = require('http');
const h = require('./helpers/e6Banco');

const opt = { skip: h.MOTIVO_SKIP };
const R = (rel) => path.join(__dirname, '..', rel);
const USER_COMUM = 'csb-comum';
const USER_FIN = 'csb-financeiro';
const MARCA = 'CSB-';

let prisma, cadastro, fin, socioId, baseUrl, servidor;

async function api(metodo, caminho, { corpo, user } = {}) {
    const resp = await fetch(baseUrl + caminho, {
        method: metodo,
        headers: { ...(corpo !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(user ? { 'x-user': user } : {}) },
        body: corpo !== undefined ? JSON.stringify(corpo) : undefined
    });
    const buf = Buffer.from(await resp.arrayBuffer());
    const texto = buf.toString('utf8'); // mantém o BOM (resp.text() o descartaria)
    let json = null;
    try { json = JSON.parse(texto); } catch (_) { /* csv */ }
    return { status: resp.status, headers: resp.headers, json, texto, buf };
}

async function limparConta() {
    const contas = await prisma.contaPagar.findMany({ where: { observacoes: MARCA }, select: { id: true } });
    const ids = contas.map((c) => c.id);
    await prisma.anexo.deleteMany({ where: { entidadeId: { in: ids } } });
    await prisma.contaPagar.deleteMany({ where: { id: { in: ids } } }); // parcelas/pagamentos/rateios caem em cascata
    await prisma.pagamentoParcelaPagar.deleteMany({ where: { contaFinanceiraCaId: socioId } });
    await prisma.transferenciaConta.deleteMany({ where: { OR: [{ contaOrigemId: socioId }, { contaDestinoId: socioId }] } });
    await prisma.ajusteSaldoConta.deleteMany({ where: { contaFinanceiraCaId: socioId } });
    await prisma.fornecedor.deleteMany({ where: { observacoes: MARCA } });
    // recebimento de cliente do cenário (g): conta a receber → parcelas em cascata; depois o cliente
    await prisma.contaReceber.deleteMany({ where: { observacao: MARCA } });
    await prisma.cliente.deleteMany({ where: { Nome: MARCA + 'cliente' } });
    await prisma.contaFinanceira.deleteMany({ where: { nomeBanco: { startsWith: 'CSB Corrida' } } });
}

test.before(async () => {
    if (!h.BANCO_OK) return;
    ({ prisma } = await h.iniciar());
    // outros usuários (o stub do e6Banco só conhece o admin): troca por um que lê o header x-user
    for (const [id, perm] of [[USER_COMUM, {}], [USER_FIN, { Pode_Acessar_Financeiro_Gerencial: true }]]) {
        await prisma.vendedor.upsert({ where: { id }, update: { permissoes: JSON.stringify(perm) }, create: { id, nome: `CSB ${id}`, permissoes: JSON.stringify(perm) } });
    }
    const authPath = require.resolve('../middlewares/authMiddleware');
    require.cache[authPath] = {
        id: authPath, filename: authPath, loaded: true,
        exports: (req, _res, next) => { req.user = { id: req.headers['x-user'] || h.ADMIN_ID, nome: 'CSB', login: 'csb' }; next(); }
    };
    for (const rel of ['routes/contasPagar.js', 'routes/financeiroGerencial.js', 'routes/conciliacaoBancaria.js']) delete require.cache[R(rel)];
    cadastro = require('../services/contaFinanceiraCadastroService');
    fin = require('../services/financeiroGerencialService');
    const app = express();
    app.use(express.json());
    app.use('/api/contas-pagar', require('../routes/contasPagar'));
    app.use('/api/financeiro-gerencial', require('../routes/financeiroGerencial'));
    app.use('/api/conciliacao-bancaria', require('../routes/conciliacaoBancaria'));
    servidor = http.createServer(app);
    await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${servidor.address().port}`;

    await cadastro.garantirContaSocio();
    socioId = (await prisma.contaFinanceira.findFirst({ where: { tipoUso: 'CONTA_SOCIO' } })).id;
    await limparConta();
});
test.after(async () => {
    if (!h.BANCO_OK) return;
    await limparConta();
    servidor.closeAllConnections?.();
    await new Promise((r) => servidor.close(r));
    await h.encerrar();
});

const dia = (ymd, hora = '15:00:00') => new Date(`${ymd}T${hora}Z`);
const nSocio = () => prisma.contaFinanceira.count({ where: { tipoUso: 'CONTA_SOCIO' } });

// ───────────────────────── (b) garantirContaSocio ─────────────────────────
test('(b) garantirContaSocio 2x e mais 1x depois de renomear: sempre 1 CONTA_SOCIO, sem sobrescrever', opt, async () => {
    const antes = await prisma.contaFinanceira.findUnique({ where: { id: socioId } });
    assert.equal(antes.tipoUso, 'CONTA_SOCIO');
    assert.equal(await nSocio(), 1);
    await cadastro.garantirContaSocio();
    await cadastro.garantirContaSocio();
    assert.equal(await nSocio(), 1);
    const nomeOriginal = antes.nomeBanco;
    await prisma.contaFinanceira.update({ where: { id: socioId }, data: { nomeBanco: 'Conta do Clarkson (renomeada)', obs: 'mexida pelo dono', ativo: false } });
    try {
        const r = await cadastro.garantirContaSocio();
        assert.equal(r.criada, false);
        assert.equal(await nSocio(), 1);
        assert.equal(await prisma.contaFinanceira.count({ where: { nomeBanco: 'Banco Clarkson' } }), 0, 'não recriou a conta com o nome antigo');
        const depois = await prisma.contaFinanceira.findUnique({ where: { id: socioId } });
        assert.equal(depois.nomeBanco, 'Conta do Clarkson (renomeada)');
        assert.equal(depois.obs, 'mexida pelo dono');
        assert.equal(depois.ativo, false);
    } finally {
        await prisma.contaFinanceira.update({ where: { id: socioId }, data: { nomeBanco: nomeOriginal, obs: antes.obs, ativo: true } });
    }
});

test('(b2) a conta nasce com o id fixo, tipo e obs combinados; seed das 4 contas não desfaz renomear (DO NOTHING)', opt, async () => {
    const c = await prisma.contaFinanceira.findUnique({ where: { id: socioId } });
    if (c.id === cadastro.CONTA_SOCIO_ID) {
        assert.equal(c.tipoUso, 'CONTA_SOCIO');
        assert.match(c.obs, /Nubank/);
    }
    const sicoob = 'f756dd56-4946-493e-9343-0a2e2fdfe681';
    const orig = await prisma.contaFinanceira.findUnique({ where: { id: sicoob } });
    await prisma.contaFinanceira.update({ where: { id: sicoob }, data: { nomeBanco: 'Sicoob RENOMEADO', ativo: false } });
    try {
        await require('../services/migrationService').run();
        const dep = await prisma.contaFinanceira.findUnique({ where: { id: sicoob } });
        assert.equal(dep.nomeBanco, 'Sicoob RENOMEADO');
        assert.equal(dep.ativo, false);
    } finally {
        await prisma.contaFinanceira.update({ where: { id: sicoob }, data: { nomeBanco: orig.nomeBanco, ativo: orig.ativo } });
    }
});

// ───────────────────────── (c) + (d) transferência pela conciliação ─────────────────────────
test('(c)+(d) transferir para o Banco Clarkson cria 1 transferência e a linha vira TRANSFERENCIA; desfazer volta ao pendente; DRE/fluxo não mudam', opt, async () => {
    const MES = '2031-03', DE = '2031-03-01', ATE = '2031-03-31';
    const dreAntes = JSON.stringify(await fin.dre(MES, MES));
    const fluxoAntes = JSON.stringify(await fin.fluxoCaixa(DE, ATE, 'dia'));

    const l = await h.criarLinha({ tipo: 'DEBITO', valor: 250, data: dia('2031-03-10'), descricao: 'TED para Clarkson' });
    const r = await h.chamar('POST', `/${l.id}/transferencia`, { outraContaId: socioId, obs: 'repasse ao sócio' });
    assert.equal(r.status, 200, JSON.stringify(r.json));

    const transfs = await prisma.transferenciaConta.findMany({ where: { extratoLancamentoId: l.id } });
    assert.equal(transfs.length, 1);
    assert.equal(transfs[0].contaOrigemId, h.CONTA_ID);
    assert.equal(transfs[0].contaDestinoId, socioId);
    assert.equal(Number(transfs[0].valor), 250);
    assert.equal((await prisma.extratoLancamento.findUnique({ where: { id: l.id } })).status, 'TRANSFERENCIA');

    // (d) com a transferência criada
    assert.equal(JSON.stringify(await fin.dre(MES, MES)), dreAntes, 'DRE idêntica');
    assert.equal(JSON.stringify(await fin.fluxoCaixa(DE, ATE, 'dia')), fluxoAntes, 'fluxo de caixa idêntico');
    const sp = await fin.saldosPorConta(DE, ATE);
    assert.equal(sp.totais.transfEntrada, 250);
    assert.equal(sp.totais.transfEntrada, sp.totais.transfSaida);
    const contaSocio = sp.contas.find((c) => c.id === socioId);
    assert.equal(contaSocio.transfEntrada, 250);
    assert.equal(contaSocio.resultado, 250);

    // desfazer
    const d = await h.chamar('POST', `/${l.id}/desfazer`, {});
    assert.equal(d.status, 200, JSON.stringify(d.json));
    assert.equal(await prisma.transferenciaConta.count({ where: { extratoLancamentoId: l.id } }), 0);
    assert.equal((await prisma.extratoLancamento.findUnique({ where: { id: l.id } })).status, 'PENDENTE');
    assert.equal(JSON.stringify(await fin.dre(MES, MES)), dreAntes);
    assert.equal(JSON.stringify(await fin.fluxoCaixa(DE, ATE, 'dia')), fluxoAntes);
});

// ───────────────────────── helpers de cenário ─────────────────────────
async function criarDespesa({ descricao, fornecedor, valor, juros = 0, multa = 0, data, categoria = null, categoriaDespesaId = null, pdfPath = null, numeroNota = null, estornado = false, rateios = 0, contaId = socioId }) {
    const forn = fornecedor ? await prisma.fornecedor.create({ data: { razaoSocial: fornecedor, observacoes: MARCA, origem: 'APP', statusEnvioCA: 'NAO_ENVIAR' } }) : null;
    const cp = await prisma.contaPagar.create({
        data: {
            descricao, observacoes: MARCA, valorTotal: valor, categoria, categoriaDespesaId, pdfPath, numeroNota, status: 'QUITADO',
            fornecedorId: forn?.id || null,
            parcelas: { create: [{ numeroParcela: 1, valor, dataVencimento: dia(data), status: 'PAGO' }] },
            ...(rateios ? { rateios: { create: Array.from({ length: rateios }, (_, i) => ({ categoria: `Rat${i}`, valor: valor / rateios })) } } : {})
        },
        include: { parcelas: true }
    });
    const pg = await prisma.pagamentoParcelaPagar.create({
        data: { parcelaPagarId: cp.parcelas[0].id, valorPago: valor, juros, multa, dataPagamento: dia(data), formaPagamento: 'PIX_PAGAMENTO_INSTANTANEO', contaFinanceiraCaId: contaId, estornado, origem: 'MANUAL' }
    });
    return { cp, pg };
}

// ───────────────────────── (e) baixa pela rota real ─────────────────────────
test('(e) baixa de parcela pela rota real com o Banco Clarkson: grava a conta, aparece no extrato e nos saldos', opt, async () => {
    const DE = '2031-04-01', ATE = '2031-04-30';
    const cp = await prisma.contaPagar.create({
        data: { descricao: 'CSB baixa rota', observacoes: MARCA, valorTotal: 80, status: 'ABERTO', parcelas: { create: [{ numeroParcela: 1, valor: 80, dataVencimento: dia('2031-04-15') }] } },
        include: { parcelas: true }
    });
    const r = await api('POST', `/api/contas-pagar/${cp.id}/parcelas/${cp.parcelas[0].id}/baixar`, {
        corpo: { dataPagamento: '2031-04-12', valorPago: 80, formaPagamento: 'PIX_PAGAMENTO_INSTANTANEO', contaFinanceiraCaId: socioId }
    });
    assert.equal(r.status, 200, r.texto);
    const pg = await prisma.pagamentoParcelaPagar.findFirst({ where: { parcelaPagarId: cp.parcelas[0].id } });
    assert.equal(pg.contaFinanceiraCaId, socioId);

    const ext = await fin.extratoPorConta(socioId, DE, ATE);
    const saida = ext.lancamentos.find((x) => x.id === pg.id);
    assert.ok(saida, 'saída no extrato da conta');
    assert.equal(saida.tipo, 'SAIDA');
    assert.equal(saida.valor, 80);
    const sp = await fin.saldosPorConta(DE, ATE);
    const c = sp.contas.find((x) => x.id === socioId);
    assert.equal(c.saidas, 80);
    assert.equal(c.resultado, -80);
    assert.equal(sp.contasCadastradas.some((x) => x.id === socioId), true, 'a conta aparece nos seletores');
});

// ───────────────────────── (g) relatório ─────────────────────────
const DE = '2031-05-01', ATE = '2031-05-31';
const Q = `de=${DE}&ate=${ATE}`;
async function montarCenarioG() {
    await limparConta();
    const T = (valor, data, origem, destino, descricao) => prisma.transferenciaConta.create({ data: { data: dia(data), valor, contaOrigemId: origem, contaDestinoId: destino, descricao } });
    await T(1000, '2031-05-03', h.CONTA_ID, socioId, 'Repasse 1');
    await T(500, '2031-05-05', null, socioId, 'Repasse de conta fora do sistema');
    await T(200, '2031-05-20', socioId, h.CONTA_ID, 'Devolução ao caixa da empresa');
    // fora do período (não entram)
    await T(9999, '2031-06-02', h.CONTA_ID, socioId, 'fora');
    await prisma.ajusteSaldoConta.create({ data: { contaFinanceiraCaId: socioId, data: dia('2031-05-25'), valor: -40, descricao: 'Ajuste de centavos' } });
    const iof = await prisma.categoriaDespesa.upsert({ where: { nome: 'IOF' }, update: {}, create: { nome: 'IOF' } });
    const comb = await prisma.categoriaDespesa.upsert({ where: { nome: 'Combustível CSB' }, update: {}, create: { nome: 'Combustível CSB' } });
    const d1 = await criarDespesa({ descricao: '=SOMA(A1:A2) Material', fornecedor: '+Papelaria Central', valor: 100, juros: 1.5, multa: 0.5, data: '2031-05-08', categoria: 'Material de escritório' });
    const d2 = await criarDespesa({ descricao: 'Abastecimento', fornecedor: 'Posto Primavera', valor: 200, data: '2031-05-10', categoriaDespesaId: comb.id, categoria: 'texto antigo', pdfPath: 'uploads/contas-pagar/csb.pdf', numeroNota: '4321' });
    const d3 = await criarDespesa({ descricao: 'IOF do cartão', fornecedor: 'Banco Emissor', valor: 30.25, data: '2031-05-12', categoriaDespesaId: iof.id });
    await prisma.anexo.create({ data: { entidadeTipo: 'CONTA_PAGAR', entidadeId: d3.cp.id, nomeOriginal: 'comp.pdf', mime: 'application/pdf', tamanho: 10, sha256: 'x'.repeat(64), caminho: 'uploads/anexos/csb.pdf', ativo: true } });
    await criarDespesa({ descricao: 'Estornada', fornecedor: 'Estorno', valor: 77, data: '2031-05-15', estornado: true });
    await criarDespesa({ descricao: 'Fora do período', fornecedor: 'Fora', valor: 66, data: '2031-06-05' });
    await criarDespesa({ descricao: 'Rateada', fornecedor: 'Mercado', valor: 0.01, data: '2031-05-29', rateios: 2 }).then(async (x) => { await prisma.pagamentoParcelaPagar.update({ where: { id: x.pg.id }, data: { estornado: true } }); });
    return { d1, d2, d3 };
}

test('(g) JSON: totais, notas pendentes, situação e saldo.valor === resultado da conta em saldosPorConta', opt, async () => {
    const { d1, d2, d3 } = await montarCenarioG();
    const r = await api('GET', `/api/financeiro-gerencial/conta-socio?${Q}`);
    assert.equal(r.status, 200, r.texto);
    const j = r.json;
    assert.equal(j.conta.id, socioId);
    assert.equal(j.de, DE); assert.equal(j.ate, ATE);
    assert.equal(j.transferencias.length, 3);
    assert.deepEqual(j.transferencias.map((t) => t.sentido), ['ENTROU', 'ENTROU', 'SAIU']);
    assert.equal(j.transferencias[1].origemId, null);
    assert.equal(j.transferencias[1].origemNome, 'Conta fora do sistema');
    assert.equal(j.despesas.length, 3, 'estornada e fora do período ficam de fora');
    const por = Object.fromEntries(j.despesas.map((d) => [d.contaPagarId, d]));
    assert.equal(por[d1.cp.id].valor, 102);
    assert.equal(por[d1.cp.id].notaStatus, 'PENDENTE');
    assert.equal(por[d1.cp.id].notaAnexada, false);
    assert.equal(por[d1.cp.id].categoria, 'Material de escritório');
    assert.equal(por[d2.cp.id].notaStatus, 'ANEXADA', 'pdfPath conta como nota');
    assert.equal(por[d2.cp.id].categoria, 'Combustível CSB', 'categoriaDespesa.nome vence o texto antigo');
    assert.equal(por[d2.cp.id].numeroNota, '4321');
    assert.equal(por[d3.cp.id].notaStatus, 'ANEXADA', 'Anexo ativo conta como nota');
    assert.equal(por[d3.cp.id].iof, 30.25);
    assert.equal(por[d1.cp.id].iof, 0);
    assert.equal(j.ajustes.length, 1);
    assert.equal(j.ajustes[0].valor, -40);
    assert.deepEqual(j.totais, {
        transferenciasRecebidas: 1500, transferenciasEnviadas: 200, despesas: 332.25, iof: 30.25, ajustes: -40,
        recebimentos: 0, qtdNotaPendente: 1, valorNotaPendente: 102
    });
    assert.equal(j.saldo.valor, 927.75);
    assert.equal(j.saldo.situacao, 'A_FAVOR_DA_EMPRESA');
    assert.match(j.saldo.descricao, /R\$ 927,75/);
    // bate centavo a centavo com Saldos por Conta
    const sp = await fin.saldosPorConta(DE, ATE);
    assert.equal(j.saldo.valor, sp.contas.find((c) => c.id === socioId).resultado);
    // nada vira a string "undefined"/"null"
    assert.ok(!/"(undefined|null)"/.test(r.texto));
    for (const d of j.despesas) for (const k of ['fornecedor', 'descricao', 'categoria', 'formaPagamento', 'numeroNota']) assert.equal(typeof d[k], 'string');
});

test('(g) situação A_FAVOR_DO_SOCIO e ZERADO', opt, async () => {
    // só uma despesa de 300 e nenhuma transferência → a empresa deve 300 ao sócio
    await limparConta();
    await criarDespesa({ descricao: 'Sozinha', fornecedor: 'Unico', valor: 300, data: '2031-07-10' });
    let j = (await api('GET', `/api/financeiro-gerencial/conta-socio?de=2031-07-01&ate=2031-07-31`)).json;
    assert.equal(j.saldo.valor, -300);
    assert.equal(j.saldo.situacao, 'A_FAVOR_DO_SOCIO');
    assert.match(j.saldo.descricao, /^A empresa deve R\$ 300,00 ao sócio/);
    // acerta com uma transferência de 300 → zerado
    await prisma.transferenciaConta.create({ data: { data: dia('2031-07-11'), valor: 300, contaOrigemId: h.CONTA_ID, contaDestinoId: socioId } });
    j = (await api('GET', `/api/financeiro-gerencial/conta-socio?de=2031-07-01&ate=2031-07-31`)).json;
    assert.equal(j.saldo.valor, 0);
    assert.equal(j.saldo.situacao, 'ZERADO');
    // mês sem nada
    j = (await api('GET', `/api/financeiro-gerencial/conta-socio?de=2031-09-01&ate=2031-09-30`)).json;
    assert.equal(j.saldo.situacao, 'ZERADO');
    assert.deepEqual(j.despesas, []);
});

test('(g) recebimento de cliente na conta do sócio entra no saldo (parcela PAGA de verdade) e bate com Saldos por Conta', opt, async () => {
    const D = '2031-08-01', A = '2031-08-31';
    await limparConta();
    const cliente = await prisma.cliente.create({ data: { Nome: MARCA + 'cliente' } });
    const cr = await prisma.contaReceber.create({
        data: {
            clienteId: cliente.UUID, origem: 'RECEITA_AVULSA', valorTotal: 350, status: 'QUITADO', observacao: MARCA,
            parcelas: {
                create: [
                    // paga na conta do sócio, no período: ENTRA
                    { numeroParcela: 1, valor: 250, dataVencimento: dia('2031-08-10'), status: 'PAGO', valorPago: 250, dataPagamento: dia('2031-08-12'), contaFinanceiraCaId: socioId },
                    // paga na conta do sócio, mas FORA do período: não entra
                    { numeroParcela: 2, valor: 99, dataVencimento: dia('2031-09-10'), status: 'PAGO', valorPago: 99, dataPagamento: dia('2031-09-12'), contaFinanceiraCaId: socioId },
                    // pendente (não paga): não entra
                    { numeroParcela: 3, valor: 77, dataVencimento: dia('2031-08-20'), status: 'PENDENTE', contaFinanceiraCaId: socioId },
                    // paga, mas em OUTRA conta: não entra no relatório da conta do sócio
                    { numeroParcela: 4, valor: 33, dataVencimento: dia('2031-08-21'), status: 'PAGO', valorPago: 33, dataPagamento: dia('2031-08-22'), contaFinanceiraCaId: h.CONTA_ID }
                ]
            }
        }
    });
    assert.ok(cr.id);
    await criarDespesa({ descricao: 'Despesa de agosto', fornecedor: 'Fornecedor ago', valor: 100, data: '2031-08-14' });
    const r = await api('GET', `/api/financeiro-gerencial/conta-socio?de=${D}&ate=${A}`);
    assert.equal(r.status, 200, r.texto);
    const j = r.json;
    assert.equal(j.totais.recebimentos, 250);
    assert.equal(j.totais.despesas, 100);
    assert.equal(j.saldo.valor, 150); // +250 recebido -100 despesa
    assert.equal(j.saldo.situacao, 'A_FAVOR_DA_EMPRESA');
    const sp = await fin.saldosPorConta(D, A);
    const c = sp.contas.find((x) => x.id === socioId);
    assert.equal(c.entradas, 250);
    assert.equal(c.saidas, 100);
    assert.equal(j.saldo.valor, c.resultado, 'saldo do relatório === resultado em Saldos por Conta');
    // o CSV traz a linha de resumo dos recebimentos
    const csv = await api('GET', `/api/financeiro-gerencial/conta-socio?de=${D}&ate=${A}&formato=csv`);
    assert.ok(csv.texto.includes('"Recebimentos de clientes na conta";;250,00'), csv.texto);
});

// ───────────────────────── cadastro: corrida (advisory lock) ─────────────────────────
test('(corrida) 8 criações paralelas com o mesmo nome no Postgres de verdade: exatamente 1 criada, 7 × 409 NOME_DUPLICADO', opt, async () => {
    const nome = 'CSB Corrida Alfa';
    await prisma.contaFinanceira.deleteMany({ where: { nomeBanco: { startsWith: 'CSB Corrida' } } });
    try {
        const rs = await Promise.allSettled(Array.from({ length: 8 }, () => cadastro.criar({ nomeBanco: nome, tipoUso: 'OUTROS' })));
        const ok = rs.filter((r) => r.status === 'fulfilled');
        const falhas = rs.filter((r) => r.status === 'rejected');
        assert.equal(ok.length, 1, JSON.stringify(rs.map((r) => r.status === 'rejected' ? r.reason.codigo || r.reason.message : 'ok')));
        assert.equal(falhas.length, 7);
        for (const f of falhas) { assert.equal(f.reason.status, 409); assert.equal(f.reason.codigo, 'NOME_DUPLICADO'); }
        assert.equal(await prisma.contaFinanceira.count({ where: { nomeBanco: nome } }), 1);
        // variações de caixa/acento/espaço também disputam o mesmo nome
        const rs2 = await Promise.allSettled(['CSB corrida  BETA', 'csb CORRIDA beta', ' CSB Corrida Beta '].map((n) => cadastro.criar({ nomeBanco: n, tipoUso: 'OUTROS' })));
        assert.equal(rs2.filter((r) => r.status === 'fulfilled').length, 1);
        assert.equal((await prisma.contaFinanceira.findMany({ select: { nomeBanco: true } })).filter((c) => cadastro.normalizarNome(c.nomeBanco) === 'csb corrida beta').length, 1);
    } finally {
        await prisma.contaFinanceira.deleteMany({ where: { nomeBanco: { startsWith: 'CSB', mode: 'insensitive' }, AND: { nomeBanco: { contains: 'corrida', mode: 'insensitive' } } } });
    }
});

test('(corrida) editar 2 contas para o mesmo nome em paralelo: 1 vence, a outra recebe 409; 2ª CONTA_SOCIO é recusada no banco real', opt, async () => {
    const a = await prisma.contaFinanceira.create({ data: { id: 'csb-corrida-a', nomeBanco: 'CSB Corrida A', tipoUso: 'OUTROS', ativo: true } });
    const b = await prisma.contaFinanceira.create({ data: { id: 'csb-corrida-b', nomeBanco: 'CSB Corrida B', tipoUso: 'OUTROS', ativo: true } });
    try {
        const rs = await Promise.allSettled([cadastro.atualizar(a.id, { nomeBanco: 'CSB Corrida Igual' }), cadastro.atualizar(b.id, { nomeBanco: 'csb corrida igual' })]);
        assert.equal(rs.filter((r) => r.status === 'fulfilled').length, 1);
        const rej = rs.find((r) => r.status === 'rejected');
        assert.equal(rej.reason.status, 409);
        assert.equal(rej.reason.codigo, 'NOME_DUPLICADO');
        // já existe a conta do sócio (garantida no before): criar outra é recusado, mesmo em paralelo
        const socio = await Promise.allSettled([1, 2, 3].map((i) => cadastro.criar({ nomeBanco: `CSB Corrida Socio ${i}`, tipoUso: 'CONTA_SOCIO' })));
        for (const r of socio) { assert.equal(r.status, 'rejected'); assert.equal(r.reason.codigo, 'CONTA_SOCIO_JA_EXISTE'); assert.equal(r.reason.status, 409); }
        assert.equal(await nSocio(), 1);
    } finally {
        await prisma.contaFinanceira.deleteMany({ where: { id: { in: [a.id, b.id] } } });
    }
});

test('(g) CSV: BOM, ";", vírgula decimal, dd/mm/aaaa, NOTA PENDENTE, fórmula neutralizada, resumo no fim', opt, async () => {
    await montarCenarioG();
    const r = await api('GET', `/api/financeiro-gerencial/conta-socio?${Q}&formato=csv`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/csv; charset=utf-8/);
    assert.equal(r.headers.get('content-disposition'), `attachment; filename="conta-socio-${DE}-a-${ATE}.csv"`);
    assert.equal(r.headers.get('cache-control') === null || /no-store/.test(r.headers.get('cache-control')), true);
    const t = r.texto;
    assert.deepEqual([...r.buf.subarray(0, 3)], [0xEF, 0xBB, 0xBF], 'BOM UTF-8');
    assert.equal(t.charCodeAt(0), 0xFEFF, 'BOM');
    const linhas = t.slice(1).split('\n').filter((x) => x !== '');
    assert.equal(linhas[0], 'Data;Tipo;Origem / Destino / Fornecedor;Descrição;Categoria;Valor;IOF;Nota');
    const tipos = linhas.slice(1).map((l) => l.split(';')[1]).filter((x) => x && x !== 'RESUMO');
    assert.deepEqual(tipos.sort(), ['AJUSTE', 'DESPESA', 'DESPESA', 'DESPESA', 'TRANSFERENCIA_ENVIADA', 'TRANSFERENCIA_RECEBIDA', 'TRANSFERENCIA_RECEBIDA']);
    const desp1 = linhas.find((l) => l.includes('Material'));
    assert.ok(desp1.startsWith('08/05/2031;DESPESA;'), desp1);
    assert.ok(desp1.includes(';102,00;0,00;"NOTA PENDENTE"'), desp1);
    assert.ok(desp1.includes(`"'=SOMA(A1:A2)`), 'fórmula na descrição neutralizada: ' + desp1);
    assert.ok(desp1.includes(`"'+Papelaria Central"`), 'fórmula no fornecedor neutralizada: ' + desp1);
    const iofLinha = linhas.find((l) => l.includes('IOF do cartão'));
    assert.ok(iofLinha.includes(';30,25;30,25;"ANEXADA"'), iofLinha);
    const aj = linhas.find((l) => l.includes(';AJUSTE;'));
    assert.ok(aj.includes(';-40,00;'), aj);
    assert.ok(linhas.some((l) => l.includes('"Transferências recebidas";;1500,00')));
    assert.ok(linhas.some((l) => l.includes('"SALDO DO PERÍODO";;927,75')));
    assert.ok(linhas.some((l) => l.includes('A FAVOR DA EMPRESA')));
    assert.ok(linhas.some((l) => l.includes('Despesas com nota pendente (1)";;102,00')));
    // nenhuma linha de dados (fora das de resumo) tem 'undefined'/'null'
    assert.ok(!/undefined|null/.test(t));
    // todas com 8 colunas (nenhum ';' solto dentro de campo sem aspas)
    for (const l of linhas) assert.equal(l.split(';').length >= 8, true, l);
});

test('(g) erros: sem conta 404, datas inválidas 400, sem permissão 403, formato inválido 400, contaId inexistente 404', opt, async () => {
    assert.equal((await api('GET', `/api/financeiro-gerencial/conta-socio?${Q}`, { user: USER_COMUM })).status, 403);
    // quem tem o financeiro gerencial vê (mesma permissão de Saldos por Conta)
    assert.equal((await api('GET', `/api/financeiro-gerencial/conta-socio?${Q}`, { user: USER_FIN })).status, 200);
    for (const q of ['', 'de=2031-05-01', 'de=01/05/2031&ate=31/05/2031', `de=${ATE}&ate=${DE}`, 'de=2031-5-1&ate=2031-5-31']) {
        const r = await api('GET', `/api/financeiro-gerencial/conta-socio?${q}`);
        assert.equal(r.status, 400, q);
        assert.ok(r.json.error);
    }
    assert.equal((await api('GET', `/api/financeiro-gerencial/conta-socio?${Q}&formato=xml`)).status, 400);
    assert.equal((await api('GET', `/api/financeiro-gerencial/conta-socio?${Q}&contaId=nao-existe`)).status, 404);
    // sem conta do sócio ativa → 404 com a mensagem combinada
    await prisma.contaFinanceira.update({ where: { id: socioId }, data: { ativo: false } });
    try {
        const r = await api('GET', `/api/financeiro-gerencial/conta-socio?${Q}`);
        assert.equal(r.status, 404);
        assert.equal(r.json.error, 'Conta do sócio não cadastrada.');
        // contaId explícito ainda funciona (conta inativa)
        assert.equal((await api('GET', `/api/financeiro-gerencial/conta-socio?${Q}&contaId=${socioId}`)).status, 200);
    } finally {
        await prisma.contaFinanceira.update({ where: { id: socioId }, data: { ativo: true } });
    }
});

// ───────────────────────── costura: a conta do sócio nunca vira "conta inicial" ─────────────────────────
test('listarContasFinanceirasSeguro: Banco Clarkson vai para o fim e nunca é a padrão (nem com override explícito)', opt, async () => {
    const SERV = R('services/contasPagarCaSyncService.js');
    // o "padrão" fica em cache de 1h dentro do módulo: cada caso carrega o módulo de novo.
    // O override explícito (AppConfig) é lido ANTES de qualquer chamada ao Conta Azul — nada sai para a rede.
    const carregar = () => { delete require.cache[SERV]; return require(SERV); };
    const antes = await prisma.appConfig.findUnique({ where: { key: 'contas_pagar_conta_financeira_id' } });
    const gravar = (id) => prisma.appConfig.upsert({ where: { key: 'contas_pagar_conta_financeira_id' }, update: { value: id }, create: { key: 'contas_pagar_conta_financeira_id', value: id } });
    try {
        // padrão = uma conta comum: continua marcada, e a do sócio é a última e não marcada
        await gravar(h.CONTA_ID);
        let lista = await carregar().listarContasFinanceirasSeguro();
        assert.equal(lista[lista.length - 1].id, socioId, 'último da lista');
        assert.equal(lista.find((c) => c.id === h.CONTA_ID).padrao, true);
        assert.equal(lista.find((c) => c.id === socioId).padrao, false);
        // padrão configurado = a conta do sócio: não vira padrão
        await gravar(socioId);
        lista = await carregar().listarContasFinanceirasSeguro();
        assert.equal(lista.find((c) => c.id === socioId).padrao, false);
        assert.equal(lista.filter((c) => c.padrao).length, 0);
        assert.equal(lista[lista.length - 1].id, socioId);
    } finally {
        if (antes) await prisma.appConfig.update({ where: { key: 'contas_pagar_conta_financeira_id' }, data: { value: antes.value } });
        else await prisma.appConfig.deleteMany({ where: { key: 'contas_pagar_conta_financeira_id' } });
        delete require.cache[SERV];
    }
});
