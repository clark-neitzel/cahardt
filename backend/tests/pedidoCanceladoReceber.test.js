// Pedido CANCELADO (flag `pedidos.cancelado`) com título em aberto — não é dívida em lugar nenhum.
//
// Caso real (12/2026): pedido cancelado como duplicado; uma edição no dia seguinte recriou a conta a
// receber (ABERTO) e o cliente apareceu devendo no Contas a Receber, no selo vermelho, na API da IA e
// na régua de cobrança. Postgres REAL, serviços e rotas REAIS; só o login é stub.
//
// SÓ roda com E6_TEST_DATABASE_URL apontando para um banco descartável terminado em `_teste`:
//   createdb hardt_cancelado_teste
//   DATABASE_URL=postgresql://SEU_USUARIO@localhost:5432/hardt_cancelado_teste npx prisma db push --skip-generate
//   E6_TEST_DATABASE_URL=postgresql://SEU_USUARIO@localhost:5432/hardt_cancelado_teste node --test tests/pedidoCanceladoReceber.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const http = require('http');
const h = require('./helpers/e6Banco');

const skip = h.MOTIVO_SKIP;
const RUN = `${Date.now()}`;
const FONE = `4799${RUN.slice(-7)}`;
const SEGREDO = 'segredo-admin-teste-cancelado';
const DIA = 24 * 60 * 60 * 1000;
const dia = (offset) => new Date(`${new Date(Date.now() + offset * DIA).toISOString().slice(0, 10)}T15:00:00Z`);

let prisma; let servidor; let base;
let cliente; let antes;
const t = {}; // títulos do cenário

async function api(metodo, caminho, corpo, headers = {}) {
    const resp = await fetch(base + caminho, {
        method: metodo,
        headers: { ...(corpo !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: corpo !== undefined ? JSON.stringify(corpo) : undefined
    });
    const tipo = resp.headers.get('content-type') || '';
    return { status: resp.status, json: tipo.includes('json') ? await resp.json() : null };
}

/** Pedido + conta + 1 parcela. `semPedido` = conta importada/avulsa. */
async function criarTitulo({ valor, venc = -10, pedido = {}, semPedido = false, origem = 'FATURADO_CA', parcela = {}, conta = {} }) {
    const ped = semPedido ? null : await prisma.pedido.create({
        data: {
            clienteId: cliente.UUID, statusEnvio: 'RECEBIDO', dataVenda: dia(-15),
            numero: Math.floor(Math.random() * 900000000) + 1000, ...pedido
        }
    });
    const c = await prisma.contaReceber.create({
        data: {
            pedidoId: ped?.id || null, clienteId: cliente.UUID, origem, valorTotal: valor, ...conta,
            parcelas: { create: [{ numeroParcela: 1, valor, dataVencimento: dia(venc), ...parcela }] }
        },
        include: { parcelas: true }
    });
    return { pedidoId: ped?.id || null, numero: ped?.numero || null, contaId: c.id, parcelaId: c.parcelas[0].id };
}

/** Totais GLOBAIS (o banco pode ter dados de outros testes: comparamos o antes e o depois). */
async function totaisGlobais() {
    require('../services/inadimplenciaService').limparCache();
    const fin = require('../services/financeiroGerencialService');
    const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const de = dia(-30).toISOString().slice(0, 10);
    const [aging, fluxo, admin] = await Promise.all([
        fin.agingRecebiveis(),
        fin.fluxoCaixa(de, hoje, 'dia'),
        api('GET', '/api/admin-dashboard')
    ]);
    assert.equal(admin.status, 200, JSON.stringify(admin.json));
    return {
        agingVencido: aging.totalVencido,
        aberto: fluxo.kpis.aReceberAberto,
        vencido: fluxo.kpis.aReceberVencido,
        previsto: fluxo.totais.entradasPrevistas,
        adminInad: admin.json.inadimplencia.total
    };
}
const delta = (a, b) => Math.round((b - a) * 100) / 100;

test.before(async () => {
    if (skip) return;
    process.env.ADMIN_SECRET = SEGREDO;
    await h.iniciar();
    prisma = h.getPrisma();
    const app = express();
    app.use(express.json());
    app.use('/api/contas-receber', require('../routes/contasReceber'));
    app.use('/api/contabilidade', require('../routes/contabilidadeRoutes'));
    app.use('/api/admin-dashboard', require('../routes/adminDashboard'));
    app.use('/api/admin-exec', require('../routes/adminExec'));
    servidor = http.createServer(app);
    await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${servidor.address().port}`;

    antes = await totaisGlobais();
    cliente = await prisma.cliente.create({ data: { Nome: `Posto QA ${RUN}`, Telefone_Celular: FONE } });

    t.cancelado = await criarTitulo({ valor: 349.7, pedido: { cancelado: true, motivoCancelamento: 'duplicado' } });
    t.normal = await criarTitulo({ valor: 100 });
    t.semPedido = await criarTitulo({ valor: 50, semPedido: true });
    // Receita avulsa nasce recebida (sem pedido): tem que continuar na lista
    t.avulsa = await criarTitulo({
        valor: 77, semPedido: true, origem: 'RECEITA_AVULSA', conta: { status: 'QUITADO', descricao: `Avulsa ${RUN}` },
        parcela: { status: 'PAGO', valorPago: 77, dataPagamento: dia(-1) }
    });
});

test.after(async () => {
    if (servidor) { servidor.closeAllConnections?.(); await new Promise((r) => servidor.close(r)); }
    await h.encerrar();
});

test('inadimplência (selo, bloqueio, filtro "em atraso", ficha) ignora o pedido cancelado', { skip }, async () => {
    const inad = require('../services/inadimplenciaService');
    const sit = (await inad.situacaoPorClientes([cliente.UUID], { fresh: true })).get(cliente.UUID);
    assert.equal(sit.totalVencido, 150);
    assert.equal(sit.parcelasVencidas, 2);
    const det = await inad.detalheCliente(cliente.UUID, { fresh: true });
    assert.deepEqual(det.classificadas.map((c) => c.conta.id).sort(), [t.normal.contaId, t.semPedido.contaId].sort());
    assert.equal((await inad.saldoVencidoPorPedidos([t.cancelado.pedidoId])).get(t.cancelado.pedidoId), 0);
    assert.equal((await inad.saldoVencidoPorPedidos([t.normal.pedidoId])).get(t.normal.pedidoId), 100);

    const ctrl = require('../controllers/clienteController');
    let ficha;
    await ctrl.obterInadimplencia({ params: { uuid: cliente.UUID }, user: { id: h.ADMIN_ID } },
        { json: (j) => { ficha = j; }, status() { return this; } });
    const idsFicha = ficha.contas.map((c) => c.id);
    assert.ok(!idsFicha.includes(t.cancelado.contaId), 'ficha não mostra o título do cancelado');
    assert.ok(idsFicha.includes(t.normal.contaId) && idsFicha.includes(t.semPedido.contaId));
});

test('API da IA (/cliente/situacao): só o título normal e o sem pedido', { skip }, async () => {
    require('../services/inadimplenciaService').limparCache();
    const r = await require('../services/iaClienteService').situacaoFinanceira(FONE);
    assert.equal(r.reconhecido, true);
    assert.equal(r.titulosVencidos, 2);
    assert.equal(r.valorVencido, 150);
    assert.equal(r.valorAberto, 0);
});

test('régua de cobrança (automática e manual) não enxerga o pedido cancelado', { skip }, async () => {
    const { montarGrupos } = require('../services/cobrancaService');
    for (const incluirEspecial of [false, true]) {
        const { grupos } = await montarGrupos({ incluirEspecial });
        const ids = grupos.filter((g) => g.cliente.UUID === cliente.UUID)
            .flatMap((g) => g.parcelasVencidas.map((p) => p.parcelaId));
        assert.deepEqual(ids.sort(), [t.normal.parcelaId, t.semPedido.parcelaId].sort(), `incluirEspecial=${incluirEspecial}`);
    }
});

test('Contas a Receber: lista não mostra o cancelado; normal, sem pedido e receita avulsa continuam', { skip }, async () => {
    const abertas = await api('GET', `/api/contas-receber?clienteId=${cliente.UUID}`);
    assert.equal(abertas.status, 200, JSON.stringify(abertas.json));
    const texto = JSON.stringify(abertas.json);
    assert.ok(!texto.includes(t.cancelado.contaId), 'título do cancelado fora da lista');
    assert.ok(texto.includes(t.normal.contaId) && texto.includes(t.semPedido.contaId));

    const avulsas = await api('GET', `/api/contas-receber?clienteId=${cliente.UUID}&origem=RECEITA_AVULSA`);
    assert.ok(JSON.stringify(avulsas.json).includes(t.avulsa.contaId), 'receita avulsa continua aparecendo');
});

test('totais gerenciais (aging, fluxo, painel do admin) somam só os 150', { skip }, async () => {
    const depois = await totaisGlobais();
    assert.equal(delta(antes.agingVencido, depois.agingVencido), 150);
    assert.equal(delta(antes.adminInad, depois.adminInad), 150);
    assert.equal(delta(antes.previsto, depois.previsto), 150 + 77, 'previsto do período: normal + sem pedido + avulsa');
    assert.equal(delta(antes.aberto, depois.aberto), 150);
    assert.equal(delta(antes.vencido, depois.vencido), 150);
});

test('analytics, contabilidade (títulos) e conciliação não oferecem o título do cancelado', { skip }, async () => {
    const { receber } = require('../services/analyticsConsultaService');
    const an = await receber({ clienteId: cliente.UUID, status: 'TODAS' });
    const idsAn = an.data.map((p) => p.id).sort();
    assert.deepEqual(idsAn, [t.normal.parcelaId, t.semPedido.parcelaId, t.avulsa.parcelaId].sort());
    assert.equal(an.meta?.total ?? an.total, 3);

    const concil = require('../services/conciliacaoBancariaService');
    const lista = await concil.parcelasReceberEmAberto({ valor: 349.7, busca: `Posto QA ${RUN}` });
    assert.deepEqual(lista.map((p) => p.id).sort(), [t.normal.parcelaId, t.semPedido.parcelaId].sort());

    const rel = await api('GET', `/api/contabilidade/relatorio-receber?cliente=${encodeURIComponent(`Posto QA ${RUN}`)}`);
    assert.equal(rel.status, 200, JSON.stringify(rel.json));
    const valores = JSON.stringify(rel.json.linhas);
    assert.deepEqual(rel.json.linhas.map((l) => Number(l.valor)).sort((x, y) => x - y), [50, 77, 100], valores);

    const pacote = await fetch(`${base}/api/contabilidade/pacote-mes?mes=${new Date().toISOString().slice(0, 7)}`);
    assert.equal(pacote.status, 200);
    const AdmZip = require('adm-zip');
    const csv = new AdmZip(Buffer.from(await pacote.arrayBuffer())).readAsText('01-receber-titulos-criados.csv');
    const meus = csv.split('\n').filter((l) => l.includes(`Posto QA ${RUN}`));
    assert.equal(meus.length, 3, csv);
    assert.ok(!meus.some((l) => l.includes('349,7')), 'pacote do mês sem o título do cancelado');
});

test('histórico preservado: parcela PAGA de pedido cancelado continua no analytics', { skip }, async () => {
    t.pagoCancelado = await criarTitulo({
        valor: 33, pedido: { cancelado: true }, conta: { status: 'QUITADO' },
        parcela: { status: 'PAGO', valorPago: 33, dataPagamento: dia(-1) }
    });
    const { receber } = require('../services/analyticsConsultaService');
    const an = await receber({ clienteId: cliente.UUID, status: 'PAGO' });
    assert.ok(an.data.some((p) => p.id === t.pagoCancelado.parcelaId));
});

test('não recria título: editar e aprovar pedido cancelado são recusados; sincronizar não cria conta', { skip }, async () => {
    const pedidoService = require('../services/pedidoService');
    const ped = await prisma.pedido.create({
        data: { clienteId: cliente.UUID, especial: true, statusEnvio: 'ENVIAR', cancelado: true, dataVenda: dia(-1), numero: Math.floor(Math.random() * 900000000) + 1000 }
    });
    await assert.rejects(
        pedidoService.editar(ped.id, { clienteId: cliente.UUID, statusEnvio: 'ENVIAR', itens: [], observacoes: 'x' }),
        /cancelado/
    );
    assert.equal(await prisma.contaReceber.count({ where: { pedidoId: ped.id } }), 0);

    let resposta; let codigo = 200;
    await require('../controllers/pedidoController').aprovarEspecial(
        { params: { id: ped.id }, body: {}, user: { id: h.ADMIN_ID, permissoes: { admin: true } } },
        { status(c) { codigo = c; return this; }, json(j) { resposta = j; return this; } });
    assert.equal(codigo, 400, JSON.stringify(resposta));
    assert.match(resposta.error, /cancelado/);

    const sinc = await api('POST', '/api/contas-receber/admin/sincronizar', {});
    assert.equal(sinc.status, 200, JSON.stringify(sinc.json));
    assert.equal(await prisma.contaReceber.count({ where: { pedidoId: ped.id } }), 0);
});

const statusDaConta = (id) => prisma.contaReceber.findUnique({ where: { id }, select: { status: true, parcelas: { select: { status: true }, orderBy: { numeroParcela: 'asc' } } } });
const pago = { status: 'PAGO', dataPagamento: dia(-1) };
const baixa = (parcelaId, valor, extra = {}) => prisma.pagamentoParcela.create({
    data: { parcelaId, valorRecebido: valor, formaPagamento: 'Pix', dataPagamento: dia(-1), origem: 'CAIXA_ROTA', registradoPorId: h.ADMIN_ID, ...extra }
});
const asaas = (extra) => prisma.cobrancaAsaas.create({
    data: { asaasPaymentId: `pay_${RUN}_${Math.random().toString(36).slice(2, 9)}`, valor: 10, clienteId: cliente.UUID, ...extra }
});

test('Contas a Receber: cancelado esconde só o saldo em aberto; conta com pagamento continua (lista e relatório de itens)', { skip }, async () => {
    t.quitadaCancelado = await criarTitulo({ valor: 41, pedido: { cancelado: true }, conta: { status: 'QUITADO' }, parcela: { ...pago, valorPago: 41 } });
    t.pgQuitada = await baixa(t.quitadaCancelado.parcelaId, 41);
    t.parcialVisivel = await criarTitulo({ valor: 80, pedido: { cancelado: true }, conta: { status: 'PARCIAL' }, parcela: { status: 'PARCIAL', valorPago: 30 } });
    await baixa(t.parcialVisivel.parcelaId, 30);
    // 1ª parcela paga, 2ª em aberto: a aberta some, a paga fica
    t.mista = await criarTitulo({ valor: 50, pedido: { cancelado: true }, conta: { status: 'PARCIAL', valorTotal: 120 }, parcela: { ...pago, valorPago: 50 } });
    t.mistaAberta = await prisma.parcela.create({ data: { contaReceberId: t.mista.contaId, numeroParcela: 2, valor: 70, dataVencimento: dia(-5) } });

    const q = `/api/contas-receber?clienteId=${cliente.UUID}`;
    const achar = (r, tit) => r.json.contas.find((c) => c.id === tit.contaId);

    const padrao = await api('GET', q);
    assert.equal(padrao.status, 200, JSON.stringify(padrao.json));
    assert.ok(achar(padrao, t.parcialVisivel), 'parcial do cancelado continua na visão padrão');
    assert.ok(!achar(padrao, t.cancelado), 'só saldo em aberto continua escondido');
    assert.equal(padrao.json.indicadores.totalEmAberto, 150, 'saldo de cancelado não soma');
    assert.equal(padrao.json.indicadores.totalVencidas, 150);

    const quitadas = await api('GET', `${q}&status=QUITADO`);
    assert.ok(achar(quitadas, t.quitadaCancelado), 'conta quitada de pedido cancelado visível');
    const parciais = await api('GET', `${q}&status=PARCIAL`);
    const mista = achar(parciais, t.mista);
    assert.deepEqual(mista.parcelas.map((p) => p.id), [t.mista.parcelaId], 'a parcela em aberto da conta mista não aparece');
    assert.equal(mista.parcelasTotal, 2);
    assert.equal(parciais.json.indicadores.totalEmAberto, 0);

    const itens = await api('GET', `/api/contas-receber/relatorio-itens?clienteId=${cliente.UUID}`);
    assert.equal(itens.status, 200, JSON.stringify(itens.json));
    const texto = JSON.stringify(itens.json);
    for (const tit of [t.quitadaCancelado, t.parcialVisivel, t.mista]) assert.ok(texto.includes(tit.pedidoId), 'com dinheiro entra no relatório');
    assert.ok(!texto.includes(t.cancelado.pedidoId), 'sem dinheiro fica fora do relatório');
});

test('estornar a conta quitada de pedido cancelado funciona; sem dinheiro ela volta a sumir', { skip }, async () => {
    const alvo = await criarTitulo({ valor: 22, pedido: { cancelado: true }, conta: { status: 'QUITADO' }, parcela: { ...pago, valorPago: 22 } });
    const pg = await baixa(alvo.parcelaId, 22);
    const r = await api('DELETE', `/api/contas-receber/${alvo.parcelaId}/pagamentos/${pg.id}`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const lista = await api('GET', `/api/contas-receber?clienteId=${cliente.UUID}`);
    assert.ok(!lista.json.contas.some((c) => c.id === alvo.contaId));
    await prisma.contaReceber.delete({ where: { id: alvo.contaId } });
});

test('PARCIAL de cancelado preserva o recebido sem contar o resto (analytics, fluxo, contabilidade)', { skip }, async () => {
    const { receber } = require('../services/analyticsConsultaService');
    for (const status of ['PARCIAL', 'TODAS']) {
        const an = await receber({ clienteId: cliente.UUID, status });
        const linha = an.data.find((p) => p.id === t.parcialVisivel.parcelaId);
        assert.ok(linha, `status=${status} mostra o parcial`);
        assert.equal(linha.valorPago, 30);
        assert.equal(linha.saldo, 0);
        assert.equal(linha.diasAtraso, null);
    }
    const abertas = await receber({ clienteId: cliente.UUID });
    assert.deepEqual(abertas.data.map((p) => p.id).sort(), [t.normal.parcelaId, t.semPedido.parcelaId].sort());

    const nome = encodeURIComponent(`Posto QA ${RUN}`);
    const rel = await api('GET', `/api/contabilidade/relatorio-receber?cliente=${nome}&status=PARCIAL`);
    assert.equal(rel.status, 200, JSON.stringify(rel.json));
    assert.deepEqual(rel.json.linhas.map((l) => [l.valor, l.valorRecebido]), [[30, 30]]);

    const antesFluxo = (await totaisGlobais()).previsto;
    const extra = await criarTitulo({ valor: 500, pedido: { cancelado: true }, conta: { status: 'PARCIAL' }, parcela: { status: 'PARCIAL', valorPago: 5 } });
    assert.equal(delta(antesFluxo, (await totaisGlobais()).previsto), 5, 'previsto conta só o que entrou');
    await prisma.contaReceber.delete({ where: { id: extra.contaId } });
});

test('conversão manual recusa pedido especial cancelado', { skip }, async () => {
    const ped = await prisma.pedido.create({
        data: { clienteId: cliente.UUID, especial: true, statusEnvio: 'RECEBIDO', cancelado: true, dataVenda: dia(-1), numero: Math.floor(Math.random() * 900000000) + 1000 }
    });
    await assert.rejects(require('../services/pedidoConversaoService').converterManual(ped.id, h.ADMIN_ID), /cancelado/);
    const depois = await prisma.pedido.findUnique({ where: { id: ped.id }, select: { especial: true, numero: true, statusEnvio: true } });
    assert.deepEqual(depois, { especial: true, numero: ped.numero, statusEnvio: 'RECEBIDO' });
    assert.equal(await prisma.contaReceber.count({ where: { pedidoId: ped.id } }), 0);
});

async function criarBonificacao(produtoId, extra = {}) {
    return prisma.pedido.create({
        data: {
            clienteId: cliente.UUID, bonificacao: true, statusEnvio: 'ENVIAR', dataVenda: dia(-1),
            numero: Math.floor(Math.random() * 900000000) + 1000,
            itens: { create: [{ produtoId, quantidade: 2, valor: 5, valorBase: 5 }] }, ...extra
        }
    });
}

async function aprovarBonificacao(id) {
    let corpo; let codigo = 200;
    await require('../controllers/pedidoController').aprovarBonificacao(
        { params: { id }, body: {}, user: { id: h.ADMIN_ID, permissoes: { admin: true } } },
        { status(c) { codigo = c; return this; }, json(j) { corpo = j; return this; } });
    return { codigo, corpo };
}

test('bonificação cancelada não é aprovada nem baixa estoque; a viva continua aprovando', { skip }, async () => {
    const produto = await prisma.produto.create({
        data: { contaAzulId: `qa-bn-${RUN}`, codigo: `BN${RUN.slice(-6)}`, nome: `Produto BN ${RUN}`, valorVenda: 5, unidade: 'UN', estoqueTotal: 10, controlaEstoque: true }
    });
    const foto = async (pedidoId) => ({
        estoque: Number((await prisma.produto.findUnique({ where: { id: produto.id }, select: { estoqueTotal: true } })).estoqueTotal),
        movimentos: await prisma.movimentacaoEstoque.count({ where: { pedidoId } })
    });

    const cancelada = await criarBonificacao(produto.id, { cancelado: true });
    const r = await aprovarBonificacao(cancelada.id);
    assert.equal(r.codigo, 400, JSON.stringify(r.corpo));
    assert.match(r.corpo.error, /cancelado/);
    assert.equal((await prisma.pedido.findUnique({ where: { id: cancelada.id }, select: { statusEnvio: true } })).statusEnvio, 'ENVIAR');
    assert.deepEqual(await foto(cancelada.id), { estoque: 10, movimentos: 0 });

    // Trava na origem: nenhum outro caminho (consulta do faturamento antigo etc.) baixa estoque de cancelado
    assert.deepEqual(await require('../services/estoqueService').faturarPedido(cancelada.id), []);
    assert.deepEqual(await foto(cancelada.id), { estoque: 10, movimentos: 0 });

    const viva = await criarBonificacao(produto.id);
    const ok = await aprovarBonificacao(viva.id);
    assert.equal(ok.codigo, 200, JSON.stringify(ok.corpo));
    assert.deepEqual(await foto(viva.id), { estoque: 8, movimentos: 1 });
});

test('PIX e boleto Asaas recusam pedido cancelado, sem chamar o Asaas', { skip }, async () => {
    const axios = require('axios');
    const caminho = require.resolve('../services/asaasService');
    const guardado = { cache: require.cache[caminho], adapter: axios.defaults.adapter, key: process.env.ASAAS_API_KEY };
    let chamadas = 0;
    delete require.cache[caminho];
    process.env.ASAAS_API_KEY = 'aact_hmlg_teste';
    axios.defaults.adapter = async () => { chamadas++; throw new Error('rede proibida no teste'); };
    try {
        const asaasService = require(caminho);
        // conta ABERTA de pedido cancelado (o caso real) e pedido faturado com nota
        const tit = await criarTitulo({ valor: 12, pedido: { cancelado: true, situacaoCA: 'FATURADO', nfeChave: `chave-${RUN}` } });
        await assert.rejects(asaasService.criarPixPedido({ pedidoId: tit.pedidoId, valor: 12 }), /cancelado/);
        await assert.rejects(asaasService.criarBoletoParcela({ parcelaId: tit.parcelaId }), /cancelado/);
        assert.equal(chamadas, 0);
        assert.equal(await prisma.cobrancaAsaas.count({ where: { pedidoId: tit.pedidoId } }), 0);
        await prisma.contaReceber.delete({ where: { id: tit.contaId } });
    } finally {
        axios.defaults.adapter = guardado.adapter;
        if (guardado.cache) require.cache[caminho] = guardado.cache; else delete require.cache[caminho];
        if (guardado.key === undefined) delete process.env.ASAAS_API_KEY; else process.env.ASAAS_API_KEY = guardado.key;
    }
});

test('admin-exec cancelar-contas-pedido-excluido: padrão só lista; executar poupa o que tem dinheiro', { skip }, async () => {
    const cancelado = (valor, extra = {}) => criarTitulo({ valor, pedido: { cancelado: true }, ...extra });
    // Cada um destes tem um sinal de dinheiro diferente: nenhum pode ser tocado
    t.informado = await cancelado(60);
    await baixa(t.informado.parcelaId, 60, { confirmado: false });
    t.pixSoNoPedido = await cancelado(61);
    await asaas({ pedidoId: t.pixSoNoPedido.pedidoId, parcelaId: null, status: 'RECEBIDO', valorRecebido: 61 });
    t.rotaCobrada = await cancelado(62);
    await prisma.cobrancaRota.create({ data: { parcelaId: t.rotaCobrada.parcelaId, status: 'COBRADA', valorCobrado: 62, formaPagamentoNome: 'Dinheiro' } });
    t.rotaBaixada = await cancelado(63);
    await prisma.cobrancaRota.create({ data: { parcelaId: t.rotaBaixada.parcelaId, status: 'BAIXADA', valorCobrado: 63, formaPagamentoNome: 'Pix', aguardandoConciliacao: true } });
    t.entrega = await cancelado(64);
    await prisma.pedidoPagamentoReal.create({ data: { pedidoId: t.entrega.pedidoId, formaPagamentoNome: 'Dinheiro', valor: 64 } });
    // Sem dinheiro: boleto apontado na entrega, cobrança de rota não feita e QR ainda aberto só no pedido
    t.semDinheiro = await cancelado(65);
    await prisma.pedidoPagamentoReal.create({ data: { pedidoId: t.semDinheiro.pedidoId, formaPagamentoNome: 'Boleto', valor: 65 } });
    await prisma.cobrancaRota.create({ data: { parcelaId: t.semDinheiro.parcelaId, status: 'NAO_COBRADA' } });
    await asaas({ pedidoId: t.semDinheiro.pedidoId, parcelaId: null, status: 'PENDENTE' });

    const comDinheiro = [t.parcialVisivel, t.mista, t.informado, t.pixSoNoPedido, t.rotaCobrada, t.rotaBaixada, t.entrega];
    const foto = async () => prisma.contaReceber.findMany({
        where: { clienteId: cliente.UUID }, orderBy: { id: 'asc' },
        select: { id: true, status: true, parcelas: { select: { status: true }, orderBy: { numeroParcela: 'asc' } } }
    });
    const rota = '/api/admin-exec/cancelar-contas-pedido-excluido';
    const post = (q) => api('POST', `${rota}${q}`, undefined, { 'x-admin-secret': SEGREDO });
    assert.equal((await api('POST', `${rota}?executar=1`)).status, 401, 'sem segredo não entra');

    const fotoAntes = await foto();
    for (const q of ['', '?simular=1', '?executar=0', '?executar=true', '?executar=1&simular=1', `?contaId=${t.cancelado.contaId}`]) {
        const sim = await post(q);
        assert.equal(sim.status, 200, JSON.stringify(sim.json));
        assert.equal(sim.json.simulacao, true, q);
        assert.equal(sim.json.canceladas, 0, q);
        assert.deepEqual(await foto(), fotoAntes, `"${q}" não grava nada`);
    }
    const lista = (await post('')).json;
    const alvo = lista.detalhes.map((d) => d.contaId);
    const ignoradas = lista.ignoradas.map((d) => d.contaId);
    for (const tit of comDinheiro) {
        assert.ok(ignoradas.includes(tit.contaId) && !alvo.includes(tit.contaId), `com dinheiro fica em ignoradas: ${tit.numero}`);
    }
    assert.ok(lista.ignoradas.every((d) => d.motivos.length > 0), 'cada ignorada diz o porquê');
    assert.ok(alvo.includes(t.cancelado.contaId) && alvo.includes(t.semDinheiro.contaId));
    assert.equal(lista.detalhes.find((d) => d.contaId === t.semDinheiro.contaId).cobrancaAsaasAberta, true, 'QR aberto só no pedido é avisado');

    // parâmetro errado não pode virar "cancelar todas"
    for (const q of ['?executar=1&contaid=x', '?executar=1&contaId=', '?executar=1&contaId=a&contaId=b']) {
        assert.equal((await post(q)).status, 400, q);
    }
    assert.equal((await post('?executar=1&contaId=nao-existe')).status, 404);
    assert.equal((await post(`?executar=1&contaId=${t.normal.contaId}`)).status, 404, 'conta de pedido ativo não é candidata');
    assert.deepEqual(await foto(), fotoAntes);

    // contaId de conta com dinheiro: não cancela
    const recusada = await post(`?executar=1&contaId=${t.pixSoNoPedido.contaId}`);
    assert.equal(recusada.json.canceladas, 0);
    assert.deepEqual(recusada.json.ignoradas.map((d) => d.contaId), [t.pixSoNoPedido.contaId]);
    assert.deepEqual(await foto(), fotoAntes);

    // UMA conta só
    const uma = await post(`?executar=1&contaId=${t.cancelado.contaId}`);
    assert.equal(uma.status, 200, JSON.stringify(uma.json));
    assert.equal(uma.json.simulacao, false);
    assert.equal(uma.json.canceladas, 1);
    assert.deepEqual(await statusDaConta(t.cancelado.contaId), { status: 'CANCELADO', parcelas: [{ status: 'CANCELADO' }] });
    assert.deepEqual(await statusDaConta(t.semDinheiro.contaId), { status: 'ABERTO', parcelas: [{ status: 'PENDENTE' }] }, 'as outras ficam');

    const exec = await post('?executar=1');
    assert.equal(exec.status, 200, JSON.stringify(exec.json));
    assert.deepEqual(await statusDaConta(t.semDinheiro.contaId), { status: 'CANCELADO', parcelas: [{ status: 'CANCELADO' }] });
    for (const tit of [...comDinheiro, t.quitadaCancelado, t.pagoCancelado, t.normal, t.semPedido]) {
        const antesDela = fotoAntes.find((c) => c.id === tit.contaId);
        assert.deepEqual(await statusDaConta(tit.contaId), { status: antesDela.status, parcelas: antesDela.parcelas }, `intocada: ${tit.contaId}`);
    }
});
