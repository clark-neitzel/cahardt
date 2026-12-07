// Preço proporcional no reajuste de tabela (services/precoReajusteService.js). Sem banco.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const DB = path.join(__dirname, '../config/database.js');

// Carrega os services com um prisma fake (qualquer chamada não stubada explode).
function carregar(overrides = {}) {
    const restaurar = stubModule(DB, makeMockPrisma(overrides));
    limparCacheContendo('precoReajusteService', 'pedidoService', 'pedidoRepetirService', 'congeladosService');
    return {
        svc: require('../services/precoReajusteService'),
        fim: () => { restaurar(); limparCacheContendo('precoReajusteService', 'pedidoService', 'pedidoRepetirService', 'congeladosService'); },
    };
}

const { svc } = carregar();
const dia = (n) => new Date(Date.UTC(2026, 0, n, 12));
const log = (n, de, para) => ({ createdAt: dia(n), de, para });
const compra = (n, valor) => ({ data: dia(n), valor });

// Preço de partida a partir do histórico (compras da mais recente para a mais antiga).
function partida(compras, logs, tabelaHoje, ligadoEm) {
    const ref = svc.referenciaDoHistorico(compras, logs, tabelaHoje, ligadoEm);
    return svc.calcularPrecoReajustado({ ...ref, tabelaHoje });
}

test('tabela 10→11, pagou 9 → 9,90', () => {
    assert.equal(partida([compra(1, 9)], [log(5, 10, 11)], 11), 9.9);
});

test('tabela cai 11→10, pagava 9,90 → 9,90', () => {
    assert.equal(partida([compra(1, 9.9)], [log(5, 11, 10)], 10), 9.9);
});

// 10→11 (dia 5), compra a 9,90 (dia 8), 11→10 (dia 10), compra na baixa (dia 12), 10→11 (dia 15)
const logsVaiVolta = [log(5, 10, 11), log(10, 11, 10), log(15, 10, 11)];
const comprasVaiVolta = [compra(12, 9.9), compra(8, 9.9), compra(1, 9)];

test('cai e volta 11→10→11 com pedido na baixa a 9,90 → 9,90 (não 10,89)', () => {
    assert.equal(partida(comprasVaiVolta, logsVaiVolta, 11), 9.9);
});

test('depois sobe para 12 → 10,80', () => {
    assert.equal(partida(comprasVaiVolta, [...logsVaiVolta, log(20, 11, 12)], 12), 10.8);
});

test('vendedor ajusta para 8,50 com tabela 10; tabela 11 → 9,35', () => {
    assert.equal(partida([compra(3, 8.5), compra(1, 9)], [log(5, 10, 11)], 11), 9.35);
});

test('sem desconto: pagou 11, tabela cai para 10 → 11', () => {
    assert.equal(partida([compra(1, 11)], [log(5, 11, 10)], 10), 11);
});

test('subiu e baixou sem pedido no meio (10→11→10), pagou 9 → 9', () => {
    assert.equal(partida([compra(1, 9)], [log(5, 10, 11), log(8, 11, 10)], 10), 9);
});

test('sem log de preço → mantém o último preço', () => {
    assert.equal(partida([compra(3, 9), compra(1, 8)], [], 11), 9);
});

test('tabela de referência zero → mantém o último preço; sem compras → null', () => {
    assert.equal(svc.calcularPrecoReajustado({ ultimoPreco: 9, tabelaRef: 0, tabelaHoje: 11 }), 9);
    assert.equal(svc.referenciaDoHistorico([], [], 10), null);
});

test('tabelaEm: `de` da primeira mudança depois da data; senão o preço de hoje', () => {
    const logs = [log(5, 10, 11), log(10, 11, 12)];
    assert.equal(svc.tabelaEm(logs, 12, dia(1)), 10);
    assert.equal(svc.tabelaEm(logs, 12, dia(7)), 11);
    assert.equal(svc.tabelaEm(logs, 12, dia(11)), 12);
});

test('lerLogPreco: milhar e nome com aspas e R$', () => {
    assert.deepEqual(
        svc.lerLogPreco('Preço de venda de "Kit "Festa" R$ 5,00" alterado de R$ 1.234,56 para R$ 1.300,00 por Fulano.'),
        { de: 1234.56, para: 1300 }
    );
    assert.equal(svc.lerLogPreco('Nome do produto alterado de "A" para "B" por Fulano.'), null);
    assert.equal(svc.lerLogPreco(null), null);
});

// ───────── Com prisma fake ─────────

const textoLog = (de, para) => `Preço de venda de "Coxinha" alterado de R$ ${de} para R$ ${para} por QA.`;
const item = (pedidoId, n, valor, extra = {}) => ({
    produtoId: 'p1', pedidoId, valor, emPromocao: false, pedido: { createdAt: dia(n), clienteId: 'c1' }, ...extra,
});

// Cliente comprou a 9 (tabela 10) e depois a 7 numa promoção do site (que não conta).
const itensBanco = [item('promo-site', 3, 7), item('normal', 1, 9)];
const bancoFake = (config) => ({
    appConfig: { findUnique: async () => config },
    pedidoItem: {
        findMany: async () => itensBanco,
        findFirst: async () => ({ valor: 7, pedido: { dataVenda: dia(3) } }),
    },
    auditLog: { findMany: async () => [{ entidadeId: 'p1', detalhes: textoLog('10,00', '11,00'), createdAt: dia(5) }] },
    produto: { findMany: async () => [{ id: 'p1', nome: 'Coxinha', valorVenda: 11 }] },
    congeladosPedidoItem: {
        findMany: async () => [{ congeladosPedido: { pedidoId: 'promo-site' }, congeladosProduto: { produtoId: 'p1' } }],
    },
});
const LIGADA = { value: { ativo: true } };

test('ativo(): ausente, valor torto ou erro de banco = desligada', async () => {
    for (const row of [null, { value: {} }, { value: { ativo: 'true' } }, { value: { ativo: false } }]) {
        const c = carregar({ appConfig: { findUnique: async () => row } });
        assert.equal(await c.svc.ativo(), false);
        c.fim();
    }
    const erro = carregar({ appConfig: { findUnique: async () => { throw new Error('banco fora'); } } });
    assert.equal(await erro.svc.ativo(), false);
    erro.fim();
    const ligada = carregar({ appConfig: { findUnique: async () => LIGADA } });
    assert.equal(await ligada.svc.ativo(), true);
    ligada.fim();
});

test('precosDePartida ignora a promoção do site/Ana', async () => {
    const c = carregar(bancoFake(LIGADA));
    assert.deepEqual(await c.svc.precosDePartida('c1', ['p1']), { p1: 9.9 });
    assert.deepEqual(await c.svc.precosDePartida(null, ['p1']), {});
    c.fim();
});

test('pedidoService: desligada não acrescenta precoSugerido; ligada acrescenta sem mudar os valores reais', async () => {
    const off = carregar(bancoFake(null));
    const pedidosOff = require('../services/pedidoService');
    const [hOff] = await pedidosOff.historicoComprasCliente('c1');
    assert.equal('precoSugerido' in hOff, false);
    assert.equal('precoSugerido' in await pedidosOff.obterUltimoPreco('c1', 'p1'), false);
    off.fim();

    const on = carregar(bancoFake(LIGADA));
    const pedidosOn = require('../services/pedidoService');
    const [hOn] = await pedidosOn.historicoComprasCliente('c1');
    assert.equal(hOn.precoSugerido, 9.9);
    assert.equal(hOn.ultimoPreco, 7);
    const ultimo = await pedidosOn.obterUltimoPreco('c1', 'p1');
    assert.equal(ultimo.precoSugerido, 9.9);
    assert.equal(ultimo.valor, 7);
    on.fim();
});

test('simular: funciona desligada e lista só as linhas em que o preço muda', async () => {
    const banco = bancoFake(null);
    banco.pedidoItem.findMany = async () => [item('normal', 1, 9)];
    banco.congeladosPedidoItem.findMany = async () => [];
    banco.cliente = { findMany: async () => [{ UUID: 'c1', Nome: 'Padaria', NomeFantasia: null, Condicao_de_pagamento: null, idVendedor: null, vendedor: null }] };
    banco.tabelaPreco = { findFirst: async () => null };
    banco.congeladosProduto = { findMany: async () => [] };
    const c = carregar(banco);
    const r = await c.svc.simular({ meses: 6 });
    c.fim();
    assert.equal(r.ativo, false);
    assert.deepEqual(r.totais, { clientes: 1, produtos: 1, linhas: 1 });
    assert.deepEqual(r.linhas[0], {
        clienteUuid: 'c1', cliente: 'Padaria', vendedor: null, produto: 'Coxinha',
        tabelaRef: 10, tabelaHoje: 11, ultimoPreco: 9, precoHoje: 9, precoNovo: 9.9, diferenca: 0.9,
        jaComprouDepoisDoAumento: false,
        ultimaCompra: { valor: 9, data: dia(1), tipo: 'normal' },
    });
    assert.equal(r.mudancasDeTabela.length, 1);
});

// ───────── Bonificação e pedido cancelado não são referência ─────────

const pedidoDe = (n, extra) => ({ pedido: { createdAt: dia(n), clienteId: 'c1', ...extra } });
const itensComBonificacao = [
    item('bonif', 4, 3, pedidoDe(4, { bonificacao: true })),
    item('cancelado', 3, 5, pedidoDe(3, { cancelado: true })),
    item('normal', 1, 9),
];

test('precosDePartida ignora bonificação e pedido cancelado (e pede os campos)', async () => {
    const banco = bancoFake(LIGADA);
    let args;
    banco.pedidoItem.findMany = async (a) => { args = a; return itensComBonificacao; };
    const c = carregar(banco);
    assert.deepEqual(await c.svc.precosDePartida('c1', ['p1']), { p1: 9.9 });
    c.fim();
    assert.equal(args.select.pedido.select.bonificacao, true);
    assert.equal(args.select.pedido.select.cancelado, true);
});

test('simular: precoHoje continua sem filtro; precoNovo ignora bonificação e cancelado', async () => {
    const banco = bancoFake(null);
    let selectHistorico;
    banco.pedidoItem.findMany = async (a) => { if (a.orderBy) selectHistorico = a.select; return itensComBonificacao; };
    banco.congeladosPedidoItem.findMany = async () => [];
    banco.cliente = { findMany: async () => [{ UUID: 'c1', Nome: 'Padaria', Condicao_de_pagamento: null, idVendedor: null }] };
    banco.tabelaPreco = { findFirst: async () => null };
    banco.congeladosProduto = { findMany: async () => [] };
    const c = carregar(banco);
    const r = await c.svc.simular();
    c.fim();
    assert.equal(r.linhas[0].precoHoje, 3);
    assert.equal(r.linhas[0].precoNovo, 9.9);
    assert.equal(r.linhas[0].ultimoPreco, 9);
    assert.deepEqual(r.linhas[0].ultimaCompra, { valor: 3, data: dia(4), tipo: 'bonificacao' });
    assert.equal(selectHistorico.pedido.select.bonificacao, true);
    assert.equal(selectHistorico.pedido.select.cancelado, true);
});

// ───────── Só promoção/bonificação: sem referência ─────────

test('só comprou em promoção/bonificação: semReferencia com a regra ligada; nada desligada', async () => {
    for (const [config, esperado] of [[LIGADA, true], [null, false]]) {
        const banco = bancoFake(config);
        banco.pedidoItem.findMany = async () => [item('promo-site', 3, 7), item('bonif', 2, 3, pedidoDe(2, { bonificacao: true }))];
        const c = carregar(banco);
        const pedidos = require('../services/pedidoService');
        const [h] = await pedidos.historicoComprasCliente('c1');
        const u = await pedidos.obterUltimoPreco('c1', 'p1');
        c.fim();
        for (const r of [h, u]) {
            assert.equal('semReferencia' in r, esperado);
            assert.equal('precoSugerido' in r, false);
        }
        assert.equal(h.ultimoPreco, 7); // valores reais intactos
        assert.equal(u.valor, 7);
    }
});

// ───────── Repetir último pedido ─────────

function bancoRepetir(config) {
    const chamadas = [];
    const banco = bancoFake(config);
    const linha = (produtoId, valor, emPromocao) => ({ produtoId, quantidade: 1, valor, valorBase: valor, emPromocao, promocaoId: null, produto: { nome: produtoId } });
    banco.pedido = { findFirst: async () => ({ id: 'u', numero: 1, valorFrete: null, itens: [linha('p1', 9, false), linha('p2', 4, true)] }) };
    banco.pedidoItem.findMany = async (a) => { chamadas.push(a.where.produtoId.in); return [item('normal', 1, 9)]; };
    return { banco, chamadas };
}

test('repetir último pedido: todo item sai com precoSugerido ou semReferencia, numa consulta só', async () => {
    const { banco, chamadas } = bancoRepetir(LIGADA);
    const c = carregar(banco);
    const r = await require('../services/pedidoRepetirService').ultimoPedido('c1');
    c.fim();
    const porId = Object.fromEntries(r.itens.map(i => [i.produtoId, i]));
    assert.equal(porId.p1.precoSugerido, 9.9);
    assert.equal(porId.p1.valor, 9);
    assert.equal('semReferencia' in porId.p1, false);
    assert.equal(porId.p2.semReferencia, true); // item de promoção, sem venda normal
    assert.equal('precoSugerido' in porId.p2, false);
    assert.deepEqual(chamadas, [['p1', 'p2']]);
});

test('repetir último pedido: desligada não acrescenta nada nem consulta o histórico', async () => {
    const { banco, chamadas } = bancoRepetir(null);
    const c = carregar(banco);
    const r = await require('../services/pedidoRepetirService').ultimoPedido('c1');
    c.fim();
    assert.equal(r.itens.some(i => 'precoSugerido' in i || 'semReferencia' in i), false);
    assert.equal(chamadas.length, 0);
});

// ───────── tabelaRef: aumento antigo x compra depois de ligada ─────────

const logsAumento = [log(5, 10, 11)];
const duasANove = [compra(8, 9), compra(1, 9)]; // tabela 10 pagou 9; depois tabela 11 pagou 9

test('aumento antigo não repassado (antes de ligar) → 9,90', () => {
    assert.equal(partida(duasANove, logsAumento, 11, dia(20)), 9.9);
    assert.equal(partida(duasANove, logsAumento, 11, null), 9.9); // nunca ligada = agora
    assert.equal(svc.referenciaDoHistorico(duasANove, logsAumento, 11, dia(20)).jaComprouDepoisDoAumento, true);
    assert.equal(svc.referenciaDoHistorico([compra(1, 9)], logsAumento, 11, null).jaComprouDepoisDoAumento, false);
});

test('mesma sequência com a 2ª compra depois de ligada → 9,00', () => {
    assert.equal(partida(duasANove, logsAumento, 11, dia(6)), 9);
});

test('cai e volta 11→10→11 com a regra já ligada → 9,90; depois 12 → 10,80', () => {
    for (const ligadoEm of [dia(6), dia(11), null]) {
        assert.equal(partida(comprasVaiVolta, logsVaiVolta, 11, ligadoEm), 9.9);
        assert.equal(partida(comprasVaiVolta, [...logsVaiVolta, log(20, 11, 12)], 12, ligadoEm), 10.8);
    }
});

test('arredondamento do exemplo: tabela 5,46→6,01, pagou 4,91 → 5,40', () => {
    assert.equal(svc.calcularPrecoReajustado({ ultimoPreco: 4.91, tabelaRef: 5.46, tabelaHoje: 6.01 }), 5.4);
});

test('precosDePartida lê ligadoEm: compra depois de ligada mantém o valor do vendedor', async () => {
    const banco = bancoFake({ value: { ativo: true, ligadoEm: dia(6).toISOString() } });
    banco.pedidoItem.findMany = async () => [item('b', 8, 9), item('a', 1, 9)];
    banco.congeladosPedidoItem.findMany = async () => [];
    const c = carregar(banco);
    assert.deepEqual(await c.svc.precosDePartida('c1', ['p1']), { p1: 9 });
    c.fim();
});

test('pedido do site/Ana: vale a data em que o cliente pediu, não a da aprovação', async () => {
    // Pediu no dia 4 (tabela 10), aprovado no dia 8 (tabela já 11).
    const banco = bancoFake({ value: { ativo: true, ligadoEm: dia(2).toISOString() } });
    banco.pedidoItem.findMany = async () => [item('site', 8, 9, pedidoDe(8, { congeladosPedido: { createdAt: dia(4) } }))];
    banco.congeladosPedidoItem.findMany = async () => [];
    const c = carregar(banco);
    assert.deepEqual(await c.svc.precosDePartida('c1', ['p1']), { p1: 9.9 });
    c.fim();
});

test('Kit Festa a preço fixo não é referência (carimbo, canal ou vínculo com o pedido do kit)', async () => {
    const marcas = [
        { descricao: 'KIT_FESTA_PRECO_FIXO' },
        pedidoDe(3, { canalOrigem: 'KIT_FESTA' }),
        pedidoDe(3, { kitFestaPedido: { id: 'k1' } }),
    ];
    for (const marca of marcas) {
        const banco = bancoFake(LIGADA);
        let args;
        banco.pedidoItem.findMany = async (a) => { args = a; return [item('kit', 3, 5, marca), item('normal', 1, 9)]; };
        banco.congeladosPedidoItem.findMany = async () => [];
        const c = carregar(banco);
        assert.deepEqual(await c.svc.precosDePartida('c1', ['p1']), { p1: 9.9 });
        c.fim();
        assert.equal(args.select.descricao, true);
        for (const campo of ['canalOrigem', 'kitFestaPedido', 'congeladosPedido']) assert.ok(args.select.pedido.select[campo], campo);
    }
});

test('definirAtivo: grava ligadoEm só na primeira vez e registra na auditoria', async () => {
    let value = null;
    const auditoria = [];
    const c = carregar({
        appConfig: {
            findUnique: async () => (value ? { value } : null),
            upsert: async (a) => { value = a.update.value; },
        },
        auditLog: { create: async ({ data }) => { auditoria.push(data); } },
    });
    assert.equal(await c.svc.definirAtivo(false), false);
    assert.equal('ligadoEm' in value, false);
    assert.equal(await c.svc.definirAtivo(true), true);
    const primeira = value.ligadoEm;
    assert.ok(primeira);
    await c.svc.definirAtivo(false);
    assert.equal(value.ligadoEm, primeira);
    await new Promise(r => setTimeout(r, 5));
    await c.svc.definirAtivo(true);
    assert.equal(value.ligadoEm, primeira);
    c.fim();
    assert.deepEqual(auditoria.map(a => a.acao), Array(4).fill('PRECO_REAJUSTE_REGRA'));
    assert.match(auditoria[0].detalhes, /desligada/);
    assert.match(auditoria[1].detalhes, /regra ligada/);
});

test('repetir último pedido: promoção comprada pelo site/Ana sai com promoSite, sem mexer em emPromocao', async () => {
    for (const [config, ligada] of [[LIGADA, true], [null, false]]) {
        const { banco } = bancoRepetir(config);
        const linha = (produtoId) => ({ produtoId, quantidade: 1, valor: 7, valorBase: 7, emPromocao: false, promocaoId: null, produto: { nome: produtoId } });
        banco.pedido = { findFirst: async () => ({ id: 'u', numero: 1, valorFrete: null, itens: [linha('p1'), linha('p2')] }) };
        banco.congeladosPedidoItem.findMany = async () => [{ congeladosPedido: { pedidoId: 'u' }, congeladosProduto: { produtoId: 'p2' } }];
        const c = carregar(banco);
        const r = await require('../services/pedidoRepetirService').ultimoPedido('c1');
        c.fim();
        const porId = Object.fromEntries(r.itens.map(i => [i.produtoId, i]));
        assert.equal(porId.p2.promoSite, ligada ? true : undefined);
        assert.equal('promoSite' in porId.p1, false);
        assert.equal(porId.p2.emPromocao, false);
    }
});

// ───────── Tabela baixou: a compra mais recente mais barata segura o preço ─────────

// Tabela 39,90 → 30,00; referência 39,90 (dia 1) e uma compra recente (dia 8) que não é referência.
const TIPOS_FORA = [
    ['promocao', { emPromocao: true }],
    ['promocao', { pedidoId: 'promo-site' }],
    ['bonificacao', pedidoDe(8, { bonificacao: true })],
    ['cancelado', pedidoDe(8, { cancelado: true })],
    ['kit_festa', { descricao: 'KIT_FESTA_PRECO_FIXO' }],
];
function bancoBaixa(recente, extra, { de = '39,90', para = '30,00', tabelaHoje = 30, referencia = 39.9 } = {}) {
    const banco = bancoFake(LIGADA);
    banco.pedidoItem.findMany = async () => [item('recente', 8, recente, extra), item('normal', 1, referencia)];
    banco.auditLog.findMany = async () => [{ entidadeId: 'p1', detalhes: textoLog(de, para), createdAt: dia(5) }];
    banco.produto.findMany = async () => [{ id: 'p1', nome: 'Coxinha', valorVenda: tabelaHoje }];
    return banco;
}
async function precoDe(banco) {
    const c = carregar(banco);
    const r = await c.svc.precosDePartida('c1', ['p1']);
    c.fim();
    return r.p1;
}

test('tabela 39,9→30, referência 39,9, compra recente fora da referência a 30,9 → 30,9', async () => {
    for (const [, extra] of TIPOS_FORA) assert.equal(await precoDe(bancoBaixa(30.9, extra)), 30.9);
});

test('tabela baixou: compra recente mais cara que o calculado não muda o preço', async () => {
    assert.equal(await precoDe(bancoBaixa(45, { emPromocao: true })), 39.9);
});

test('tabela baixou: compra muito barata só desce até a tabela nova', async () => {
    for (const [, extra] of TIPOS_FORA) assert.equal(await precoDe(bancoBaixa(3.99, extra)), 30);
    assert.equal(await precoDe(bancoBaixa(25, { emPromocao: true })), 30);
});

test('tabela baixou: brinde a 0,00 é pulado, vale a compra anterior com valor', async () => {
    const banco = bancoBaixa(30.9, { emPromocao: true });
    const itens = await banco.pedidoItem.findMany();
    banco.pedidoItem.findMany = async () => [item('brinde', 9, 0, pedidoDe(9, { bonificacao: true })), ...itens];
    assert.equal(await precoDe(banco), 30.9);
});

test('tabela baixou: só brinde a 0,00 depois da referência não muda o preço', async () => {
    assert.equal(await precoDe(bancoBaixa(0, { emPromocao: true })), 39.9);
});

test('tabela baixou: quem pagava menos que a tabela nova continua no preço dele', async () => {
    assert.equal(await precoDe(bancoBaixa(3.99, { emPromocao: true }, { referencia: 25 })), 25);
});

test('tabela igual ou maior com promoção recente: continua ignorando a promoção', async () => {
    const maior = { de: '10,00', para: '11,00', tabelaHoje: 11, referencia: 9 };
    const igual = { de: '10,00', para: '10,00', tabelaHoje: 10, referencia: 9 };
    for (const [, extra] of TIPOS_FORA) {
        assert.equal(await precoDe(bancoBaixa(7, extra, maior)), 9.9);
        assert.equal(await precoDe(bancoBaixa(7, extra, igual)), 9);
    }
});

test('simular: usa a mesma exceção (linha some) e informa o tipo da última compra', async () => {
    const simular = async (banco) => {
        banco.cliente = { findMany: async () => [{ UUID: 'c1', Nome: 'Padaria', Condicao_de_pagamento: null, idVendedor: null }] };
        banco.tabelaPreco = { findFirst: async () => null };
        banco.congeladosProduto = { findMany: async () => [] };
        const c = carregar(banco);
        const r = await c.svc.simular();
        c.fim();
        return r;
    };
    // Tabela baixou e a última compra foi 30,90: preço novo = preço de hoje, não lista.
    assert.equal((await simular(bancoBaixa(30.9, { emPromocao: true }))).linhas.length, 0);
    // Tabela subiu: a linha aparece, com o tipo de cada compra recente.
    for (const [tipo, extra] of TIPOS_FORA) {
        const banco = bancoBaixa(7, extra, { de: '10,00', para: '11,00', tabelaHoje: 11, referencia: 9 });
        if (extra.pedidoId !== 'promo-site') banco.congeladosPedidoItem.findMany = async () => [];
        const [l] = (await simular(banco)).linhas;
        assert.equal(l.ultimaCompra.tipo, tipo);
        assert.equal(l.ultimaCompra.valor, 7);
        assert.equal(l.precoNovo, 9.9);
    }
});
