// Aviso interno de preço (acima/abaixo da tabela do cliente + promoção).
// Parte PURA (classificarItem/resumir), anexação em lote contra Prisma falso, config da tolerância
// e a rota GET/PUT /api/config/pedidos. Nunca toca banco real.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const express = require('express');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-jwt-0123456789abcdef';

const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const { startTestServer } = require('./helpers/httpServer');

const DATABASE_MODULE = path.join(__dirname, '../config/database.js');
const R = (rel) => path.join(__dirname, '..', rel);

// Carrega o service com um prisma falso (e devolve também o módulo de config, que usa o mesmo prisma).
function carregar(overrides = {}) {
    const restaurar = stubModule(DATABASE_MODULE, makeMockPrisma(overrides));
    limparCacheContendo(R('services/avisoPrecoService.js'), R('config/pedidosConfig.js'), R('services/congeladosService.js'));
    const svc = require(R('services/avisoPrecoService'));
    const cfg = require(R('config/pedidosConfig'));
    restaurar();
    return { svc, cfg };
}
const sem = { appConfig: { findUnique: async () => null } };

// ───────────────────────── PURA: classificarItem ─────────────────────────
test('classificarItem: acima da tabela (além da tolerância)', () => {
    const { svc } = carregar(sem);
    const r = svc.classificarItem({ precoPedido: 110, precoTabela: 100 }, 1);
    assert.deepEqual(r, { precoTabela: 100, precoPedido: 110, diferenca: 10, diferencaPct: 10, situacao: 'ACIMA', emPromocao: false, nomePromocao: null });
});

test('classificarItem: abaixo da tabela', () => {
    const { svc } = carregar(sem);
    const r = svc.classificarItem({ precoPedido: 90, precoTabela: 100 }, 1);
    assert.equal(r.situacao, 'ABAIXO');
    assert.equal(r.diferenca, -10);
    assert.equal(r.diferencaPct, -10);
});

test('classificarItem: dentro da tolerância = NA_TABELA (inclusive exatamente no limite)', () => {
    const { svc } = carregar(sem);
    assert.equal(svc.classificarItem({ precoPedido: 100.5, precoTabela: 100 }, 1).situacao, 'NA_TABELA');
    assert.equal(svc.classificarItem({ precoPedido: 99.5, precoTabela: 100 }, 1).situacao, 'NA_TABELA');
    assert.equal(svc.classificarItem({ precoPedido: 101, precoTabela: 100 }, 1).situacao, 'NA_TABELA'); // exatamente 1%
    assert.equal(svc.classificarItem({ precoPedido: 101.01, precoTabela: 100 }, 1).situacao, 'ACIMA');
    assert.equal(svc.classificarItem({ precoPedido: 100, precoTabela: 100 }, 1).situacao, 'NA_TABELA');
});

test('classificarItem: tolerância 0 acusa qualquer diferença de 1 centavo', () => {
    const { svc } = carregar(sem);
    assert.equal(svc.classificarItem({ precoPedido: 500.01, precoTabela: 500 }, 0).situacao, 'ACIMA');
    assert.equal(svc.classificarItem({ precoPedido: 499.99, precoTabela: 500 }, 0).situacao, 'ABAIXO');
    assert.equal(svc.classificarItem({ precoPedido: 500, precoTabela: 500 }, 0).situacao, 'NA_TABELA');
});

test('classificarItem: tolerância maior muda a classificação', () => {
    const { svc } = carregar(sem);
    assert.equal(svc.classificarItem({ precoPedido: 105, precoTabela: 100 }, 1).situacao, 'ACIMA');
    assert.equal(svc.classificarItem({ precoPedido: 105, precoTabela: 100 }, 5).situacao, 'NA_TABELA');
    assert.equal(svc.classificarItem({ precoPedido: 105, precoTabela: 100 }, 10).situacao, 'NA_TABELA');
});

test('classificarItem: promoção é comparada normalmente, com nome', () => {
    const { svc } = carregar(sem);
    const r = svc.classificarItem({ precoPedido: 80, precoTabela: 100, emPromocao: true, nomePromocao: 'Semana do Salgado' }, 1);
    assert.equal(r.situacao, 'ABAIXO');
    assert.equal(r.diferenca, -20);
    assert.equal(r.emPromocao, true);
    assert.equal(r.nomePromocao, 'Semana do Salgado');
    // sem promoção o nome nunca vaza
    assert.equal(svc.classificarItem({ precoPedido: 80, precoTabela: 100, emPromocao: false, nomePromocao: 'x' }, 1).nomePromocao, null);
});

test('classificarItem: preço de tabela zero/ausente/inválido → null (não dá para comparar)', () => {
    const { svc } = carregar(sem);
    assert.equal(svc.classificarItem({ precoPedido: 50, precoTabela: 0 }, 1), null);
    assert.equal(svc.classificarItem({ precoPedido: 50, precoTabela: null }, 1), null);
    assert.equal(svc.classificarItem({ precoPedido: 50, precoTabela: undefined }, 1), null);
    assert.equal(svc.classificarItem({ precoPedido: 50, precoTabela: -3 }, 1), null);
    assert.equal(svc.classificarItem({ precoPedido: null, precoTabela: 10 }, 1), null);
    assert.equal(svc.classificarItem({ precoPedido: 'abc', precoTabela: 10 }, 1), null);
});

test('classificarItem: aceita Decimal/string do Prisma e arredonda a 2 casas', () => {
    const { svc } = carregar(sem);
    const r = svc.classificarItem({ precoPedido: '33.50', precoTabela: { toString: () => '30.00', valueOf: () => 30 } }, 1);
    assert.equal(r.diferenca, 3.5);
    assert.equal(r.diferencaPct, 11.67);
    assert.equal(r.situacao, 'ACIMA');
});

// ───────────────────────── PURA: resumir ─────────────────────────
test('resumir: acima e abaixo juntos; promoção abaixo NÃO conta no selo abaixo', () => {
    const { svc } = carregar(sem);
    const A = (sit, promo = false) => ({ situacao: sit, emPromocao: promo });
    const r = svc.resumir([A('ACIMA'), A('ABAIXO'), A('ABAIXO', true), A('NA_TABELA'), null], 2);
    assert.deepEqual(r, { temAcima: true, qtdAcima: 1, temAbaixo: true, qtdAbaixo: 1, temPromocao: true, qtdPromocao: 1, toleranciaPct: 2 });
});

test('resumir: só promoção abaixo = sem selo abaixo, com selo promoção', () => {
    const { svc } = carregar(sem);
    const r = svc.resumir([{ situacao: 'ABAIXO', emPromocao: true }], 1);
    assert.equal(r.temAbaixo, false);
    assert.equal(r.qtdAbaixo, 0);
    assert.equal(r.temPromocao, true);
    assert.equal(r.qtdPromocao, 1);
});

test('resumir: sem itens comparáveis → null', () => {
    const { svc } = carregar(sem);
    assert.equal(svc.resumir([], 1), null);
    assert.equal(svc.resumir([null, null], 1), null);
    assert.equal(svc.resumir(undefined, 1), null);
});

// ───────────────────────── config da tolerância ─────────────────────────
test('config: padrão 1; lê valor salvo; valida 0–100', async () => {
    const { cfg } = carregar({ appConfig: { findUnique: async () => ({ value: { avisoPrecoToleranciaPct: 2.5 } }) } });
    assert.equal((await cfg.get({ fresh: true })).avisoPrecoToleranciaPct, 2.5);
    const { cfg: cfg2 } = carregar(sem);
    assert.equal((await cfg2.get({ fresh: true })).avisoPrecoToleranciaPct, 1);
    for (const ruim of [-1, 100.01, 'abc', null, NaN, '']) assert.equal(cfg2.validarTolerancia(ruim).ok, false, String(ruim));
    for (const bom of [0, 1, 100, '1,5', '2.25']) assert.equal(cfg2.validarTolerancia(bom).ok, true, String(bom));
    assert.equal(cfg2.validarTolerancia('1,5').valor, 1.5);
});

test('config: valor corrompido no banco volta ao padrão', async () => {
    const { cfg } = carregar({ appConfig: { findUnique: async () => ({ value: { avisoPrecoToleranciaPct: 999 } }) } });
    assert.equal((await cfg.get({ fresh: true })).avisoPrecoToleranciaPct, 1);
});

test('config: salvar grava só quando muda, registra auditoria e recusa chave desconhecida', async () => {
    const upserts = []; const audits = []; let guardado = null;
    const { cfg } = carregar({
        appConfig: { findUnique: async () => guardado, upsert: async (a) => { upserts.push(a); guardado = { value: a.update.value }; return {}; } },
        auditLog: { create: async (a) => { audits.push(a.data); return {}; } },
    });
    const r1 = await cfg.salvar({ avisoPrecoToleranciaPct: 3 }, { id: 'u1', nome: 'Ana' });
    assert.deepEqual(r1.erros, []);
    assert.equal(r1.cfg.avisoPrecoToleranciaPct, 3);
    assert.equal(upserts.length, 1);
    assert.equal(audits.length, 1);
    assert.equal(audits[0].acao, 'CONFIG_PEDIDOS');
    assert.equal(audits[0].usuarioNome, 'Ana');
    // mesmo valor de novo: nada gravado
    const r2 = await cfg.salvar({ avisoPrecoToleranciaPct: 3 }, { id: 'u1', nome: 'Ana' });
    assert.equal(upserts.length, 1);
    assert.deepEqual(r2.alteradas, []);
    // inválido / desconhecida
    assert.equal((await cfg.salvar({ avisoPrecoToleranciaPct: 150 }, {})).erros.length, 1);
    assert.equal((await cfg.salvar({ outra: 1 }, {})).erros.length, 1);
    assert.equal(upserts.length, 1);
});

// ───────────────────────── fila do Site/Ana ─────────────────────────
test('anexarNaFila: acima/abaixo/promoção por item, resumo no pedido, tabela com acréscimo', async () => {
    const { svc } = carregar({
        appConfig: { findUnique: async () => null },
        congeladosProduto: {
            findMany: async () => [
                { id: 'cp1', precoCongelados: null, produto: { valorVenda: 100 } },     // tabela 100 × 1,10 = 110
                { id: 'cp2', precoCongelados: 50, produto: { valorVenda: 999 } },        // override 50 × 1,10 = 55
                { id: 'cp3', precoCongelados: null, produto: { valorVenda: 40 } },       // 44
                { id: 'cp4', precoCongelados: null, produto: { valorVenda: 0 } },        // tabela 0 → sem comparação
            ],
        },
        tabelaPreco: { findMany: async () => [{ id: 'T10', acrescimoPreco: 10 }] },
    });
    const pedido = {
        status: 'AGUARDANDO', tabelaPrecoId: 'T10',
        itens: [
            { congeladosProdutoId: 'cp1', precoUnitario: 121 },                                   // +10% ACIMA
            { congeladosProdutoId: 'cp2', precoUnitario: 55 },                                    // NA_TABELA
            { congeladosProdutoId: 'cp3', precoUnitario: 33, promocaoId: 'pr1', nomePromocao: 'Promo X' }, // -25% promo
            { congeladosProdutoId: 'cp4', precoUnitario: 10 },                                    // null
            { congeladosProdutoId: null, precoUnitario: 10 },                                     // null
        ],
    };
    const aprovado = { status: 'CONVERTIDO', tabelaPrecoId: 'T10', itens: [{ congeladosProdutoId: 'cp1', precoUnitario: 1 }] };
    await svc.anexarNaFila([pedido, aprovado], p => p.status === 'AGUARDANDO');
    assert.equal(pedido.itens[0].avisoPreco.situacao, 'ACIMA');
    assert.equal(pedido.itens[0].avisoPreco.precoTabela, 110);
    assert.equal(pedido.itens[1].avisoPreco.situacao, 'NA_TABELA');
    assert.equal(pedido.itens[1].avisoPreco.precoTabela, 55);
    assert.equal(pedido.itens[2].avisoPreco.situacao, 'ABAIXO');
    assert.equal(pedido.itens[2].avisoPreco.emPromocao, true);
    assert.equal(pedido.itens[2].avisoPreco.nomePromocao, 'Promo X');
    assert.equal(pedido.itens[3].avisoPreco, null);
    assert.equal(pedido.itens[4].avisoPreco, null);
    assert.deepEqual(pedido.avisoPreco, { temAcima: true, qtdAcima: 1, temAbaixo: false, qtdAbaixo: 0, temPromocao: true, qtdPromocao: 1, toleranciaPct: 1 });
    assert.equal(aprovado.avisoPreco, null); // fora do alvo
    assert.equal(aprovado.itens[0].avisoPreco, undefined);
});

test('anexarNaFila: pedido sem tabelaPrecoId ou com tabela inexistente → avisoPreco null (sem alarme falso)', async () => {
    const { svc } = carregar({
        appConfig: { findUnique: async () => null },
        congeladosProduto: { findMany: async () => [{ id: 'cp1', precoCongelados: null, produto: { valorVenda: 100 } }] },
        tabelaPreco: { findMany: async () => [] },
    });
    const a = { status: 'AGUARDANDO', tabelaPrecoId: null, itens: [{ congeladosProdutoId: 'cp1', precoUnitario: 200 }] };
    const b = { status: 'AGUARDANDO', tabelaPrecoId: 'SUMIU', itens: [{ congeladosProdutoId: 'cp1', precoUnitario: 200 }] };
    await svc.anexarNaFila([a, b]);
    assert.equal(a.avisoPreco, null);
    assert.equal(b.avisoPreco, null);
    assert.equal(b.itens[0].avisoPreco, null);
});

test('anexarNaFila: respeita a tolerância configurada', async () => {
    const { svc } = carregar({
        appConfig: { findUnique: async () => ({ value: { avisoPrecoToleranciaPct: 20 } }) },
        congeladosProduto: { findMany: async () => [{ id: 'cp1', precoCongelados: null, produto: { valorVenda: 100 } }] },
        tabelaPreco: { findMany: async () => [{ id: 'T0', acrescimoPreco: 0 }] },
    });
    const p = { status: 'AGUARDANDO', tabelaPrecoId: 'T0', itens: [{ congeladosProdutoId: 'cp1', precoUnitario: 115 }] };
    await svc.anexarNaFila([p]);
    assert.equal(p.itens[0].avisoPreco.situacao, 'NA_TABELA');
    assert.equal(p.avisoPreco.toleranciaPct, 20);
    assert.equal(p.avisoPreco.temAcima, false);
});

// ───────────────────────── pedidos já criados ─────────────────────────
test('anexarEmPedidos: pedido normal compara valor × valorBase; bonificação e sem itens = null; sem consulta extra', async () => {
    let consultasFila = 0;
    const { svc } = carregar({
        appConfig: { findUnique: async () => null },
        congeladosPedido: { findMany: async () => { consultasFila++; return []; } },
    });
    const normal = {
        id: 'p1', canalOrigem: 'APP', bonificacao: false,
        itens: [
            { produtoId: 'a', valor: 12, valorBase: 10, emPromocao: false },                    // +20% ACIMA
            { produtoId: 'b', valor: 8, valorBase: 10, emPromocao: false },                     // -20% ABAIXO
            { produtoId: 'c', valor: 7, valorBase: 10, emPromocao: true, nomePromocao: 'Promo' }, // promo
            { produtoId: 'd', valor: 5, valorBase: 0, emPromocao: false },                      // sem referência
        ],
    };
    const boni = { id: 'p2', canalOrigem: 'APP', bonificacao: true, itens: [{ produtoId: 'a', valor: 0, valorBase: 10 }] };
    const vazio = { id: 'p3', canalOrigem: 'APP', bonificacao: false, itens: [] };
    await svc.anexarEmPedidos([normal, boni, vazio]);
    assert.deepEqual(normal.avisoPreco, { temAcima: true, qtdAcima: 1, temAbaixo: true, qtdAbaixo: 1, temPromocao: true, qtdPromocao: 1, toleranciaPct: 1 });
    assert.equal(normal.itens[3].avisoPreco, null);
    assert.equal(normal.itens[2].avisoPreco.nomePromocao, 'Promo');
    assert.equal(boni.avisoPreco, null);
    assert.equal(vazio.avisoPreco, null);
    assert.equal(consultasFila, 0, 'sem pedido da fila não deve consultar a fila');
});

test('anexarEmPedidos: pedido que nasceu da fila usa a tabela ATUAL e herda a promoção da fila', async () => {
    const { svc } = carregar({
        appConfig: { findUnique: async () => null },
        congeladosPedido: {
            findMany: async () => [{
                pedidoId: 'pf', tabelaPrecoId: 'T10',
                itens: [
                    { precoUnitario: 100, promocaoId: null, nomePromocao: null, congeladosProduto: { produtoId: 'a', precoCongelados: null, produto: { valorVenda: 100 } } }, // tabela 110
                    { precoUnitario: 70, promocaoId: 'pr', nomePromocao: 'Promo A', congeladosProduto: { produtoId: 'a', precoCongelados: null, produto: { valorVenda: 100 } } }, // mesma linha promo
                    { precoUnitario: 55, promocaoId: null, nomePromocao: null, congeladosProduto: { produtoId: 'b', precoCongelados: null, produto: { valorVenda: 50 } } }, // tabela 55
                ],
            }],
        },
        tabelaPreco: { findMany: async () => [{ id: 'T10', acrescimoPreco: 10 }] },
    });
    // valorBase = valor (como a aprovação grava) — se fosse comparado com ele, tudo daria NA_TABELA
    const pf = {
        id: 'pf', canalOrigem: 'SITE_CONGELADOS', bonificacao: false,
        itens: [
            { produtoId: 'a', valor: 100, valorBase: 100, emPromocao: false },
            { produtoId: 'a', valor: 70, valorBase: 70, emPromocao: false },
            { produtoId: 'b', valor: 55, valorBase: 55, emPromocao: false },
        ],
    };
    await svc.anexarEmPedidos([pf]);
    assert.equal(pf.itens[0].avisoPreco.precoTabela, 110);
    assert.equal(pf.itens[0].avisoPreco.situacao, 'ABAIXO');      // 100 vs 110 = -9,09%
    assert.equal(pf.itens[0].avisoPreco.emPromocao, false);
    assert.equal(pf.itens[1].avisoPreco.emPromocao, true);         // casou pela linha de promoção (preço 70)
    assert.equal(pf.itens[1].avisoPreco.nomePromocao, 'Promo A');
    assert.equal(pf.itens[2].avisoPreco.situacao, 'NA_TABELA');
    assert.equal(pf.avisoPreco.qtdAbaixo, 1);                      // a promo não conta
    assert.equal(pf.avisoPreco.qtdPromocao, 1);
});

test('classificarItem: preço do pedido 0 (brinde digitado) não é comparável → null', () => {
    const { svc } = carregar(sem);
    assert.equal(svc.classificarItem({ precoPedido: 0, precoTabela: 100 }, 1), null);
    assert.equal(svc.classificarItem({ precoPedido: '0.00', precoTabela: 100 }, 1), null);
});

test('anexarEmPedidos: item com valor 0 em pedido comum = item null e fora do resumo', async () => {
    const { svc } = carregar({ appConfig: { findUnique: async () => null } });
    const p = { id: 'p1', canalOrigem: 'APP', bonificacao: false, statusEntrega: 'PENDENTE', itens: [
        { produtoId: 'a', valor: 0, valorBase: 10 }, { produtoId: 'b', valor: 10, valorBase: 10 } ] };
    await svc.anexarEmPedidos([p]);
    assert.equal(p.itens[0].avisoPreco, null);
    assert.equal(p.avisoPreco.qtdAbaixo, 0);
    assert.equal(p.avisoPreco.temAbaixo, false);
});

test('anexarEmPedidos: pedido da fila só é avaliado com entrega PENDENTE; entregue/cancelado/excluído/devolvido = null (e nem consulta a fila)', async () => {
    let consultas = 0;
    const filaDb = [{ pedidoId: 'x', tabelaPrecoId: 'T0', itens: [{ precoUnitario: 50, promocaoId: null, nomePromocao: null, congeladosProduto: { produtoId: 'a', precoCongelados: null, produto: { valorVenda: 100 } } }] }];
    const { svc } = carregar({
        appConfig: { findUnique: async () => null },
        congeladosPedido: { findMany: async ({ where }) => { consultas++; return filaDb.filter(f => where.pedidoId.in.includes(f.pedidoId)); } },
        tabelaPreco: { findMany: async () => [{ id: 'T0', acrescimoPreco: 0 }] },
    });
    const base = (o) => ({ id: 'x', canalOrigem: 'SITE_CONGELADOS', bonificacao: false, cancelado: false, statusEnvio: 'RECEBIDO', statusEntrega: 'PENDENTE', itens: [{ produtoId: 'a', valor: 50, valorBase: 50 }], ...o });
    const pendente = base({});
    await svc.anexarEmPedidos([pendente]);
    assert.equal(pendente.itens[0].avisoPreco.situacao, 'ABAIXO'); // 50 vs tabela de hoje 100
    assert.equal(consultas, 1);
    for (const o of [{ statusEntrega: 'ENTREGUE' }, { statusEntrega: 'ENTREGUE_PARCIAL' }, { statusEntrega: 'DEVOLVIDO' }, { cancelado: true }, { statusEnvio: 'EXCLUIDO' }]) {
        const p = base(o);
        await svc.anexarEmPedidos([p]);
        assert.equal(p.avisoPreco, null, JSON.stringify(o));
        assert.equal(p.itens[0].avisoPreco, null, JSON.stringify(o));
    }
    assert.equal(consultas, 1, 'pedido fora da janela não consulta a fila');
});

test('anexarEmPedidos: pedido normal já entregue continua avaliado (valorBase é fato histórico); Kit Festa nunca tem aviso', async () => {
    const { svc } = carregar({ appConfig: { findUnique: async () => null } });
    const entregue = { id: 'n', canalOrigem: 'APP', bonificacao: false, statusEntrega: 'ENTREGUE', itens: [{ produtoId: 'a', valor: 8, valorBase: 10 }] };
    const kit = { id: 'k', canalOrigem: 'KIT_FESTA', bonificacao: false, statusEntrega: 'PENDENTE', itens: [{ produtoId: 'a', valor: 8, valorBase: 10 }] };
    await svc.anexarEmPedidos([entregue, kit]);
    assert.equal(entregue.itens[0].avisoPreco.situacao, 'ABAIXO');
    assert.equal(kit.avisoPreco, null);
    assert.equal(kit.itens[0].avisoPreco, null);
});

test('anexarEmPedidos: pedido da fila SEM condição de preço (sem registro/tabela) nunca mostra tarja', async () => {
    const { svc } = carregar({
        appConfig: { findUnique: async () => null },
        congeladosPedido: { findMany: async () => [{ pedidoId: 'x', tabelaPrecoId: null, itens: [] }] },
        tabelaPreco: { findMany: async () => [] },
    });
    const p = { id: 'x', canalOrigem: 'SITE_CONGELADOS', bonificacao: false, statusEntrega: 'PENDENTE', itens: [{ produtoId: 'a', valor: 5, valorBase: 5 }] };
    await svc.anexarEmPedidos([p]);
    assert.equal(p.avisoPreco, null);
    assert.equal(p.itens[0].avisoPreco, null);
});

// ───────────────────────── rota /api/config/pedidos ─────────────────────────
function montarRota(gravacoes) {
    const restaurar = stubModule(DATABASE_MODULE, makeMockPrisma({
        appConfig: {
            findUnique: async () => null, findMany: async () => [],
            upsert: async ({ where, update }) => { gravacoes.push({ key: where.key, value: update.value }); return {}; },
        },
        auditLog: { create: async () => ({}) },
    }));
    limparCacheContendo(R('routes/configRoutes.js'), R('controllers/configController.js'), R('config/pedidosConfig.js'), R('config/configChavesSensiveis.js'));
    require(R('config/pedidosConfig.js')); // carregado AGORA, com o prisma falso (a rota o requer tarde, dentro do handler)
    const router = require(R('routes/configRoutes.js'));
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: 'u1', nome: 'Teste', permissoes: JSON.parse(req.headers['x-perfil'] || '{}') }; next(); });
    app.use('/api/config', router);
    restaurar();
    return app;
}
const perfil = (p) => ({ 'x-perfil': JSON.stringify(p) });

test('rota /api/config/pedidos: GET/PUT com a permissão de Configurações, valida 0–100', async () => {
    const gravacoes = [];
    const srv = await startTestServer(montarRota(gravacoes));
    try {
        const ADMIN = perfil({ admin: true });
        const EDITOR = perfil({ configuracoes: { edit: true } });
        const LEGADO = perfil({ configuracoes: true });
        const SO_VER = perfil({ configuracoes: { view: true, edit: false } });
        const COMUM = perfil({ pedidos: { view: true } });

        const g = await srv.request('GET', '/api/config/pedidos', { headers: ADMIN });
        assert.equal(g.status, 200);
        assert.deepEqual(g.body, { avisoPrecoToleranciaPct: 1 });
        assert.equal((await srv.request('GET', '/api/config/pedidos', { headers: SO_VER })).status, 200);
        assert.equal((await srv.request('GET', '/api/config/pedidos', { headers: COMUM })).status, 403);

        assert.equal((await srv.request('PUT', '/api/config/pedidos', { headers: COMUM, body: { avisoPrecoToleranciaPct: 2 } })).status, 403);
        assert.equal((await srv.request('PUT', '/api/config/pedidos', { headers: SO_VER, body: { avisoPrecoToleranciaPct: 2 } })).status, 403);
        assert.equal(gravacoes.length, 0);

        const ok = await srv.request('PUT', '/api/config/pedidos', { headers: EDITOR, body: { avisoPrecoToleranciaPct: 2.5 } });
        assert.equal(ok.status, 200);
        assert.equal(ok.body.avisoPrecoToleranciaPct, 2.5);
        assert.equal(gravacoes.length, 1);
        assert.equal((await srv.request('PUT', '/api/config/pedidos', { headers: LEGADO, body: { avisoPrecoToleranciaPct: 4 } })).status, 200);

        for (const ruim of [-1, 101, 'abc']) {
            const r = await srv.request('PUT', '/api/config/pedidos', { headers: ADMIN, body: { avisoPrecoToleranciaPct: ruim } });
            assert.equal(r.status, 400, String(ruim));
        }
        assert.equal(gravacoes.length, 2);
    } finally { await srv.close(); }
});
