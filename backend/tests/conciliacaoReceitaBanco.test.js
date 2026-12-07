// "Cadastrar receita" contra o Postgres REAL: rotas de verdade (conciliação, contas a receber,
// contabilidade, dashboards), DRE e os leitores que não podem tratar a receita avulsa como venda/dívida.
//
// SÓ roda com E6_TEST_DATABASE_URL apontando para um banco descartável terminado em `_teste`:
//   createdb hardt_receita_teste
//   DATABASE_URL=postgresql://SEU_USUARIO@localhost:5432/hardt_receita_teste npx prisma db push
//   E6_TEST_DATABASE_URL=postgresql://SEU_USUARIO@localhost:5432/hardt_receita_teste node --test tests/conciliacaoReceitaBanco.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const http = require('http');
const h = require('./helpers/e6Banco');

const skip = h.MOTIVO_SKIP;
const RUN = `${Date.now()}`;
const MES = '2026-09';
const DATA = new Date('2026-09-17T15:00:00Z');

let prisma; let extra; let base; let ids;

async function api(metodo, caminho, corpo) {
    const resp = await fetch(base + caminho, {
        method: metodo,
        headers: corpo !== undefined ? { 'Content-Type': 'application/json' } : {},
        body: corpo !== undefined ? JSON.stringify(corpo) : undefined
    });
    const tipo = resp.headers.get('content-type') || '';
    return { status: resp.status, tipo, json: tipo.includes('json') ? await resp.json() : null };
}

test.before(async () => {
    if (skip) return;
    await h.iniciar();
    prisma = h.getPrisma();
    const app = express();
    app.use(express.json());
    app.use('/api/contas-receber', require('../routes/contasReceber'));
    app.use('/api/contabilidade', require('../routes/contabilidadeRoutes'));
    app.use('/api/dashboards', require('../routes/dashboards'));
    extra = http.createServer(app);
    await new Promise((r) => extra.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${extra.address().port}`;

    const cliente = await prisma.cliente.create({ data: { Nome: `Seguradora QA ${RUN}` } });
    const inativo = await prisma.cliente.create({ data: { Nome: `Inativo QA ${RUN}`, Ativo: false } });
    ids = { cliente: cliente.UUID, inativo: inativo.UUID };
});

test.after(async () => {
    if (extra) { extra.closeAllConnections?.(); await new Promise((r) => extra.close(r)); }
    await h.encerrar();
});

const categorias = async () => {
    const { json } = await h.chamar('GET', '/opcoes-receita');
    return {
        res: json.categorias.find((c) => c.nome === 'Ressarcimentos e Indenizações'),
        saldo: json.categorias.find((c) => c.nome === 'Recebimento de Saldo Anterior (sistema antigo)')
    };
};
const linhaCredito = (over = {}) => h.criarLinha({ tipo: 'CREDITO', valor: 812.4, data: DATA, descricao: `Pix recebido ${RUN}`, ...over });
const corpo = async (over = {}) => ({
    clienteId: ids.cliente, descricao: `Ressarcimento ${RUN}`, categoriaReceitaId: (await categorias()).res.id,
    competencia: MES, metodoPagamento: 'Pix', ...over
});
const criar = async (linhaId, over) => h.chamar('POST', `/${linhaId}/criar-receita`, await corpo(over));
const criarOk = async (over, linhaOver) => {
    const l = await linhaCredito(linhaOver);
    const r = await criar(l.id, over);
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return { l, ...r.json };
};
const conta = (id) => prisma.contaReceber.findUnique({ where: { id }, include: { parcelas: { include: { pagamentos: true } } } });
const linhaDb = (id) => prisma.extratoLancamento.findUnique({ where: { id } });

test('opcoes-receita: as 2 categorias (sem duplicar), clientes inclusive inativos e formas de pagamento', { skip }, async () => {
    await h.chamar('GET', '/opcoes-receita');
    const { status, json } = await h.chamar('GET', '/opcoes-receita');
    assert.equal(status, 200);
    assert.equal(await prisma.categoriaReceita.count(), 2);
    const c = await categorias();
    assert.equal(c.res.entraNoResultado, true);
    assert.equal(c.saldo.entraNoResultado, false);
    const inativo = json.clientes.find((x) => x.id === ids.inativo);
    assert.deepEqual(Object.keys(inativo).sort(), ['ativo', 'documento', 'id', 'nome', 'nomeFantasia']);
    assert.equal(inativo.ativo, false);
    assert.ok(json.metodosPagamento.some((m) => m.value === 'PIX_PAGAMENTO_INSTANTANEO' && m.label === 'Pix'));
});

test('crédito vira conta a receber QUITADA e conciliada, sem pedido; "Boleto" vira código', { skip }, async () => {
    const pedidos = await prisma.pedido.count();
    const r = await criarOk();
    const c = await conta(r.contaReceberId);
    assert.equal(c.status, 'QUITADO');
    assert.equal(c.origem, 'RECEITA_AVULSA');
    assert.equal(c.pedidoId, null);
    assert.equal(Number(c.valorTotal), 812.4);
    const [p] = c.parcelas; const [g] = p.pagamentos;
    assert.equal(p.status, 'PAGO');
    assert.equal(Number(p.valorPago), 812.4);
    assert.equal(p.dataPagamento.getTime(), DATA.getTime());
    assert.equal(p.contaFinanceiraCaId, h.CONTA_ID);
    assert.equal(p.formaPagamento, 'PIX_PAGAMENTO_INSTANTANEO');
    assert.equal(p.baixadoPorId, h.ADMIN_ID);
    assert.equal(g.origem, 'CONCILIACAO');
    assert.equal(g.confirmado, true);
    assert.equal(g.caixaDiarioId, null);
    const l = await linhaDb(r.l.id);
    assert.equal(l.status, 'CONCILIADO');
    assert.equal(l.pagamentoParcelaId, g.id);
    assert.equal(await prisma.pedido.count(), pedidos, 'nenhum pedido criado');
    assert.equal(await prisma.auditLog.count({ where: { acao: 'CADASTRAR_RECEITA_E_CONCILIAR', entidadeId: r.l.id } }), 1);

    const b = await criarOk({ metodoPagamento: 'Boleto' });
    assert.equal((await conta(b.contaReceberId)).parcelas[0].formaPagamento, 'BOLETO_BANCARIO');
});

test('débito 400, inexistente 404, repetida 409, campos inválidos 400; 5 simultâneas criam 1', { skip }, async () => {
    const antes = await prisma.contaReceber.count();
    const debito = await h.criarLinha({ tipo: 'DEBITO' });
    const d = await criar(debito.id);
    assert.equal(d.status, 400);
    assert.equal(d.json.codigo, 'LINHA_NAO_E_CREDITO');
    assert.equal((await linhaDb(debito.id)).status, 'PENDENTE');
    assert.equal((await criar('nao-existe')).status, 404);
    const l = await linhaCredito();
    for (const over of [{ clienteId: 'x' }, { categoriaReceitaId: 'x' }, { descricao: '' }, { competencia: 'ontem' }, { metodoPagamento: 'fiado' }]) {
        assert.equal((await criar(l.id, over)).status, 400, JSON.stringify(over));
    }
    assert.equal(await prisma.contaReceber.count(), antes);

    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => criar(l.id)));
    assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409, 409, 409, 409], JSON.stringify(rs.map((r) => r.json)));
    assert.ok(rs.filter((r) => r.status === 409).every((r) => r.json.codigo === 'LINHA_JA_TRATADA'));
    assert.equal(await prisma.contaReceber.count(), antes + 1);
});

test('desfazer: sem ação e MANTER só soltam (e dá para conciliar de novo); ESTORNAR cancela', { skip }, async () => {
    const r = await criarOk({ descricao: `Indenização frete ${RUN}` });
    const info = (await h.chamar('GET', `/${r.l.id}/desfazer-info`)).json;
    assert.equal(info.regra, 'ESCOLHER');
    assert.equal(info.tipoBaixa, 'RECEITA_AVULSA');
    assert.equal(info.baixas[0].categoria, 'Ressarcimentos e Indenizações');
    assert.equal(info.baixas[0].descricao, `Indenização frete ${RUN}`);

    for (const dados of [{}, { acao: 'MANTER_BAIXA', motivo: 'linha errada' }]) {
        const d = await h.chamar('POST', `/${r.l.id}/desfazer`, dados);
        assert.equal(d.status, 200, JSON.stringify(d.json));
        assert.equal(d.json.estornadas, 0);
        assert.equal((await linhaDb(r.l.id)).status, 'PENDENTE');
        assert.equal((await conta(r.contaReceberId)).status, 'QUITADO');
        // a baixa fica livre para a linha de novo, identificada pelo histórico
        const livres = (await h.chamar('GET', `/baixas-disponiveis?contaId=${h.CONTA_ID}&de=${MES}-17&ate=${MES}-17&tipo=CREDITO`)).json;
        assert.equal(livres.find((x) => x.id === r.pagamentoParcelaId).detalhe.descricao, `Indenização frete ${RUN}`);
        const c = await h.chamar('POST', `/${r.l.id}/conciliar`, { pagamentoParcelaId: r.pagamentoParcelaId });
        assert.equal(c.status, 200, JSON.stringify(c.json));
    }

    assert.equal((await h.chamar('POST', `/${r.l.id}/desfazer`, { acao: 'ESTORNAR_BAIXA' })).status, 400);
    const e = await h.chamar('POST', `/${r.l.id}/desfazer`, { acao: 'ESTORNAR_BAIXA', motivo: 'era venda' });
    assert.equal(e.status, 200, JSON.stringify(e.json));
    assert.equal(e.json.estornadas, 1);
    const c = await conta(r.contaReceberId);
    assert.equal(c.status, 'CANCELADO');
    assert.equal(c.parcelas[0].status, 'CANCELADO');
    assert.equal(c.parcelas[0].pagamentos[0].estornado, true);
    assert.equal((await linhaDb(r.l.id)).status, 'PENDENTE');
});

/** Conta "de venda" (não avulsa) em aberto, para provar que o comportamento antigo não mudou. */
async function contaDeVenda(valor = 812.4) {
    const c = await prisma.contaReceber.create({
        data: { clienteId: ids.cliente, origem: 'ESPECIAL', valorTotal: valor, parcelas: { create: [{ numeroParcela: 1, valor, dataVencimento: DATA }] } },
        include: { parcelas: true }
    });
    return { id: c.id, parcelaId: c.parcelas[0].id };
}

test('crédito de VENDA continua como antes: desfazer é SIMPLES e só solta a linha', { skip }, async () => {
    const v = await contaDeVenda();
    const l = await linhaCredito();
    const c = await h.chamar('POST', '/conciliar-unificado', { lancamentoIds: [l.id], parcelaReceberIds: [v.parcelaId], metodoPagamento: 'PIX_PAGAMENTO_INSTANTANEO' });
    assert.equal(c.status, 200, JSON.stringify(c.json));
    const info = (await h.chamar('GET', `/${l.id}/desfazer-info`)).json;
    assert.equal(info.regra, 'SIMPLES');
    assert.equal(info.tipoBaixa, undefined);
    const d = await h.chamar('POST', `/${l.id}/desfazer`, { acao: 'ESTORNAR_BAIXA' });
    assert.deepEqual(d.json, { message: 'Lançamento voltou para pendente.' });
    assert.equal((await conta(v.id)).status, 'QUITADO', 'a baixa da venda não é estornada');
});

test('contas a receber: todo estorno de avulsa CANCELA e solta o extrato; venda continua reabrindo', { skip }, async () => {
    const caminhos = [
        ['DELETE', (r) => `/api/contas-receber/${r.parcelaId}/pagamentos/${r.pagamentoParcelaId}`],
        ['DELETE', (r) => `/api/contas-receber/${r.parcelaId}/baixa`],
        ['PUT', (r) => `/api/contas-receber/${r.contaReceberId}/reverter-quitacao`]
    ];
    let ultima;
    for (const [metodo, caminho] of caminhos) {
        const r = await criarOk();
        const resp = await api(metodo, caminho(r));
        assert.equal(resp.status, 200, JSON.stringify(resp.json));
        assert.match(resp.json.message, /cancelada/);
        const c = await conta(r.contaReceberId);
        assert.equal(c.status, 'CANCELADO', caminho(r));
        assert.equal(c.parcelas[0].status, 'CANCELADO');
        assert.equal(c.parcelas[0].pagamentos[0].estornado, true);
        assert.equal((await linhaDb(r.l.id)).status, 'PENDENTE');
        ultima = r;
    }
    const reabrir = await api('PATCH', `/api/contas-receber/${ultima.contaReceberId}/reverter-cancelamento`);
    assert.equal(reabrir.status, 400);
    assert.equal((await conta(ultima.contaReceberId)).status, 'CANCELADO');

    const v = await contaDeVenda(30);
    const l = await linhaCredito({ valor: 30 });
    await h.chamar('POST', '/conciliar-unificado', { lancamentoIds: [l.id], parcelaReceberIds: [v.parcelaId], metodoPagamento: 'PIX_PAGAMENTO_INSTANTANEO' });
    assert.equal((await api('DELETE', `/api/contas-receber/${v.parcelaId}/baixa`)).status, 200);
    const c = await conta(v.id);
    assert.equal(c.status, 'ABERTO');
    assert.equal(c.parcelas[0].status, 'PENDENTE');
});

test('a receita não altera faturamento nem estatísticas de venda; aparece em "outras receitas"', { skip }, async () => {
    const fin = require('../services/financeiroGerencialService');
    const classificacao = require('../services/clienteClassificacaoService');
    const inadimplencia = require('../services/inadimplenciaService');
    const cobranca = require('../services/cobrancaService');

    // venda real no mês, para o "antes" ter faturamento
    const produto = await prisma.produto.create({ data: { contaAzulId: `qa-${RUN}`, codigo: 'QA', nome: `Coxinha QA ${RUN}`, valorVenda: 10, unidade: 'UN' } });
    const comprador = await prisma.cliente.create({ data: { Nome: `Comprador QA ${RUN}` } });
    await prisma.pedido.create({
        data: {
            clienteId: comprador.UUID, vendedorId: h.ADMIN_ID, dataVenda: DATA, especial: true,
            itens: { create: [{ produtoId: produto.id, quantidade: 10, valor: 10, valorBase: 10 }] }
        }
    });
    const soCliente = await prisma.cliente.create({ data: { Nome: `Só avulsa QA ${RUN}` } });

    const foto = async () => {
        const [dre, margem, saldos, dash] = await Promise.all([
            fin.dre(MES, MES),
            fin.margemProdutos(`${MES}-01`, `${MES}-30`),
            fin.saldosPorConta(`${MES}-01`, `${MES}-30`),
            api('GET', `/api/dashboards/geral/resultado?mes=${MES}`)
        ]);
        assert.equal(dash.status, 200, JSON.stringify(dash.json));
        return { dre, margem, entradas: saldos.totais.entradas, dash: dash.json.dre, pedidos: await prisma.pedido.count() };
    };
    const antes = await foto();
    assert.ok(antes.dre.receita.especial.total >= 100);

    const { res, saldo } = await categorias();
    const a = await criarOk({ clienteId: soCliente.UUID, categoriaReceitaId: res.id }, { valor: 300 });
    const b = await criarOk({ clienteId: soCliente.UUID, categoriaReceitaId: saldo.id, descricao: `Saldo antigo ${RUN}` }, { valor: 900 });
    const depois = await foto();

    assert.deepEqual(depois.dre.receita, antes.dre.receita);
    assert.deepEqual(depois.dre.fixoVariavel, antes.dre.fixoVariavel);
    assert.deepEqual(depois.dre.despesas, antes.dre.despesas);
    assert.deepEqual(depois.margem, antes.margem);
    assert.equal(depois.pedidos, antes.pedidos);
    const dif = (f) => Math.round((f(depois) - f(antes)) * 100) / 100;
    assert.equal(dif((x) => x.dre.outrasReceitas.total.total), 1200);
    assert.equal(dif((x) => x.dre.outrasReceitas.totalNoResultado.total), 300);
    assert.equal(dif((x) => x.dre.resultado.total), 300, 'saldo anterior é informativo');
    assert.equal(dif((x) => x.dash.outrasReceitas), 300);
    assert.equal(dif((x) => x.dash.resultado), 300);
    assert.equal(depois.dash.receitaLiquida, antes.dash.receitaLiquida);
    assert.equal(depois.dash.receitaBruta, antes.dash.receitaBruta);
    assert.equal(dif((x) => x.entradas), 1200, 'o dinheiro entrou no banco');

    // não é venda nem dívida
    const mapa = await classificacao.classificacaoDeClientes([{ UUID: soCliente.UUID, Documento: null, Perfis: null }]);
    assert.equal(JSON.stringify(mapa.get(soCliente.UUID)).includes('"temContasReceber":true'), false, JSON.stringify(mapa.get(soCliente.UUID)));
    assert.equal((await inadimplencia.carregarContas({ clienteIds: [soCliente.UUID], soComAtrasoOuEntregue: false })).length, 0);
    const { grupos } = await cobranca.montarGrupos({ incluirEspecial: true });
    assert.equal(grupos.some((g) => g.cliente.UUID === soCliente.UUID), false);

    const extrato = await fin.extratoPorConta(h.CONTA_ID, `${MES}-17`, `${MES}-17`);
    assert.ok(extrato.lancamentos.some((x) => x.descricao === `Receita avulsa · Saldo antigo ${RUN} · Recebimento de Saldo Anterior (sistema antigo)`));

    // listagem e contabilidade (provam que os `select` novos existem no banco)
    const lista = await api('GET', `/api/contas-receber?clienteId=${soCliente.UUID}&status=QUITADO`);
    assert.equal(lista.status, 200, JSON.stringify(lista.json));
    const item = lista.json.contas.find((x) => x.id === b.contaReceberId);
    assert.equal(item.origem, 'RECEITA_AVULSA');
    assert.equal(item.descricao, `Saldo antigo ${RUN}`);
    assert.equal(item.categoriaReceita, 'Recebimento de Saldo Anterior (sistema antigo)');
    for (const visao of ['titulos', 'recebimentos']) {
        const rel = await api('GET', `/api/contabilidade/relatorio-receber?visao=${visao}&documento=RECEITA_AVULSA&cliente=${encodeURIComponent(`Só avulsa QA ${RUN}`)}`);
        assert.equal(rel.status, 200, JSON.stringify(rel.json));
        assert.equal(rel.json.linhas.length, 2, visao);
        assert.ok(rel.json.linhas.every((x) => x.documento.tipo === 'RECEITA_AVULSA'));
    }
    const ext = await api('GET', `/api/contabilidade/extrato-conciliado?banco=${h.CONTA_ID}&de=${MES}-17&ate=${MES}-17`);
    assert.equal(ext.status, 200, JSON.stringify(ext.json));
    // o extrato do contador acrescenta "· baixado por Fulano" (comportamento que já existia)
    const identificacao = ext.json.linhas.find((x) => x.id === a.l.id).identificacao;
    assert.ok(identificacao.startsWith(`Receita avulsa — Ressarcimentos e Indenizações — Só avulsa QA ${RUN}`), identificacao);
    assert.equal((await api('GET', '/api/contabilidade/pacote-mes?mes=2026-09')).status, 200);

    // estornada sai da DRE
    await h.chamar('POST', `/${a.l.id}/desfazer`, { acao: 'ESTORNAR_BAIXA', motivo: 'teste' });
    const fim = await fin.dre(MES, MES);
    assert.equal(Math.round((fim.outrasReceitas.totalNoResultado.total - antes.dre.outrasReceitas.totalNoResultado.total) * 100) / 100, 0);
});

test('filtro Origem = Avulsa lista as recebidas (canceladas não); sem Avulsa a listagem não muda', { skip }, async () => {
    const cliente = await prisma.cliente.create({ data: { Nome: `Filtro origem QA ${RUN}` } });
    const novaConta = (origem, status, statusParcela) => prisma.contaReceber.create({
        data: {
            clienteId: cliente.UUID, origem, status, valorTotal: 10,
            parcelas: { create: [{ numeroParcela: 1, valor: 10, dataVencimento: DATA, status: statusParcela }] }
        }
    });
    const aberta = await novaConta('ESPECIAL', 'ABERTO', 'PENDENTE');
    await novaConta('ESPECIAL', 'QUITADO', 'PAGO');
    const recebida = await criarOk({ clienteId: cliente.UUID });
    const estornada = await criarOk({ clienteId: cliente.UUID });
    await h.chamar('POST', `/${estornada.l.id}/desfazer`, { acao: 'ESTORNAR_BAIXA', motivo: 'teste' });

    const listar = async (query) => {
        const r = await api('GET', `/api/contas-receber?clienteId=${cliente.UUID}${query}`);
        assert.equal(r.status, 200, JSON.stringify(r.json));
        return r.json;
    };
    const idsDe = (j) => j.contas.map((c) => c.id).sort();

    const soAvulsa = await listar('&origem=RECEITA_AVULSA');
    assert.deepEqual(idsDe(soAvulsa), [recebida.contaReceberId]);
    assert.equal(soAvulsa.indicadores.totalEmAberto, 0, 'avulsa não vira valor em aberto');
    assert.equal(soAvulsa.indicadores.totalVencidas, 0);
    assert.deepEqual(idsDe(await listar('&origem=ESPECIAL,RECEITA_AVULSA')), [aberta.id, recebida.contaReceberId].sort());
    // comportamento de antes: sem Avulsa escolhida, só o que falta receber
    assert.deepEqual(idsDe(await listar('')), [aberta.id]);
    assert.deepEqual(idsDe(await listar('&origem=ESPECIAL')), [aberta.id]);
    // cancelada aparece como nas outras origens: só pedindo a situação
    assert.deepEqual(idsDe(await listar('&origem=RECEITA_AVULSA&status=CANCELADO')), [estornada.contaReceberId]);
    assert.deepEqual(idsDe(await listar('&origem=RECEITA_AVULSA&status=ABERTO,PARCIAL')), []);

    const rel = await api('GET', `/api/contas-receber/relatorio-itens?clienteId=${cliente.UUID}&origem=RECEITA_AVULSA`);
    assert.equal(rel.status, 200, JSON.stringify(rel.json));
    assert.equal(rel.json.total, 0, 'relatório de itens é por pedido: avulsa não tem item');
});

test('"Corrigir para esta conta": na avulsa move também a parcela; no recebimento de venda, só a baixa', { skip }, async () => {
    const r = await criarOk();
    await h.chamar('POST', `/${r.l.id}/desfazer`, { acao: 'MANTER_BAIXA', motivo: 'conta errada' });
    const m = await h.chamar('POST', '/corrigir-conta-baixa', { tipo: 'RECEBER', pagamentoId: r.pagamentoParcelaId, contaId: h.OUTRA_CONTA_ID });
    assert.equal(m.status, 200, JSON.stringify(m.json));
    const c = await conta(r.contaReceberId);
    assert.equal(c.parcelas[0].contaFinanceiraCaId, h.OUTRA_CONTA_ID);
    assert.equal(c.parcelas[0].pagamentos[0].contaFinanceiraCaId, h.OUTRA_CONTA_ID);
    assert.equal(c.status, 'QUITADO');

    const v = await contaDeVenda(45);
    await prisma.parcela.update({ where: { id: v.parcelaId }, data: { contaFinanceiraCaId: h.CONTA_ID, status: 'PAGO', valorPago: 45 } });
    const pg = await prisma.pagamentoParcela.create({ data: { parcelaId: v.parcelaId, valorRecebido: 45, contaFinanceiraCaId: h.CONTA_ID, dataPagamento: DATA, origem: 'MANUAL', registradoPorId: h.ADMIN_ID } });
    const mv = await h.chamar('POST', '/corrigir-conta-baixa', { tipo: 'RECEBER', pagamentoId: pg.id, contaId: h.OUTRA_CONTA_ID });
    assert.equal(mv.status, 200, JSON.stringify(mv.json));
    const cv = await conta(v.id);
    assert.equal(cv.parcelas[0].pagamentos[0].contaFinanceiraCaId, h.OUTRA_CONTA_ID);
    assert.equal(cv.parcelas[0].contaFinanceiraCaId, h.CONTA_ID, 'venda: a parcela continua como antes');
});
