// Luke PEDE acerto/baixa/inventário de estoque (sempre pela fila de Solicitações) + as peças que essa escrita usa quando o dono autoriza:
//   POST /api/pcp/estoque/inventario (novo), POST /api/estoque/inventario (recalcularCusto, invalidos), prévias (não gravam),
//   trava de SAIDA > saldo no ajuste PCP, observação obrigatória do agente, descrição legível do cartão, classificação.
// Prisma é mock em memória; nada toca banco.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const express = require('express');

const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const { startTestServer } = require('./helpers/httpServer');

const RAIZ = path.join(__dirname, '..');
const DATABASE_MODULE = path.join(RAIZ, 'config/database.js');
const CACHE = ['routes/pcpEstoqueRoutes.js', 'routes/estoqueRoutes.js', 'services/pcpEstoqueService.js', 'services/estoqueService.js',
    'services/inventarioEstoqueService.js', 'services/custoCompraCalculo.js', 'services/custoSnapshotService.js', 'middlewares/permissaoProdutos.js'];

const INV = 'inv-2026-12-06-teste'; // >= 8 caracteres

// ───────────────────────── cenário em memória ─────────────────────────
function criarBanco() {
    const db = {
        itensPcp: new Map([
            ['mp1', { id: 'mp1', codigo: 'MP-1', nome: 'Farinha', unidade: 'KG', ativo: true, origem: 'CADASTRO', estoqueAtual: '30', custoUnitario: '5', produtoId: null }],
            ['mp2', { id: 'mp2', codigo: 'MP-2', nome: 'Ovo', unidade: 'UN', ativo: true, origem: 'CADASTRO', estoqueAtual: '100', custoUnitario: '0.8', produtoId: null }],
            ['mp3', { id: 'mp3', codigo: 'MP-3', nome: 'Item velho', unidade: 'KG', ativo: false, origem: 'CADASTRO', estoqueAtual: '5', custoUnitario: null, produtoId: null }],
            ['mp4', { id: 'mp4', codigo: 'MP-4', nome: 'Digitado na cozinha', unidade: 'KG', ativo: true, origem: 'COZINHA', estoqueAtual: '0', custoUnitario: null, produtoId: null }],
        ]),
        produtos: new Map([
            ['p1', { id: 'p1', nome: 'Embalagem', unidade: 'UN', categoria: 'Embalagens', estoqueTotal: '40', estoqueDisponivel: '40', estoqueReservado: '0', controlaEstoque: true, custoManual: '2' }],
            ['p2', { id: 'p2', nome: 'Caixa', unidade: 'UN', categoria: 'Embalagens', estoqueTotal: '10', estoqueDisponivel: '10', estoqueReservado: '0', controlaEstoque: true, custoManual: null }],
            ['p3', { id: 'p3', nome: 'Congelado', unidade: 'UN', categoria: 'Produto Acabado', estoqueTotal: '5', estoqueDisponivel: '5', estoqueReservado: '0', controlaEstoque: true, custoManual: null }],
        ]),
        movsPcp: [], movsProduto: [], compras: [],
        permissoes: { pcp: { estoque: true }, estoque: [{ categoria: '', pode: ['adicionar', 'diminuir'] }] },
        dentroDeTransacao: 0, eventos: [], transacoes: 0, falhaNoItem: null, consultasCategoria: 0,
    };
    const dec = (v) => (v == null ? null : String(v));
    const tx = {
        itemPcp: {
            findMany: async ({ where }) => [...db.itensPcp.values()].filter((i) => where.id.in.includes(i.id)),
            findUnique: async ({ where, select }) => { const i = db.itensPcp.get(where.id); if (!i) return null; return select ? Object.fromEntries(Object.keys(select).map((k) => [k, i[k]])) : { ...i }; },
            update: async ({ where, data }) => {
                if (db.falhaNoItem === where.id) throw new Error('falha simulada');
                db.eventos.push(`itemPcp.update${db.dentroDeTransacao ? '(tx)' : ''}`);
                Object.assign(db.itensPcp.get(where.id), { estoqueAtual: dec(data.estoqueAtual) }); return {};
            },
        },
        movimentacaoPcp: {
            findMany: async ({ where }) => db.movsPcp.filter((m) => m.motivo === where.motivo && String(m.observacao || '').includes(where.observacao.contains)).map((m) => ({ itemPcpId: m.itemPcpId, observacao: m.observacao })),
            create: async ({ data }) => { db.eventos.push('movPcp.create'); const m = { id: `m${db.movsPcp.length + 1}`, ...data }; db.movsPcp.push(m); return m; },
        },
        produto: {
            findMany: async ({ where }) => [...db.produtos.values()].filter((p) => where.id.in.includes(p.id)),
            findUnique: async ({ where, select }) => { const p = db.produtos.get(where.id); if (!p) return null; return select ? Object.fromEntries(Object.keys(select).map((k) => [k, p[k]])) : { ...p }; },
            update: async ({ where, data }) => { db.eventos.push(`produto.update${db.dentroDeTransacao ? '(tx)' : ''}`); const p = db.produtos.get(where.id); for (const [k, v] of Object.entries(data)) p[k] = dec(v); return p; },
        },
        movimentacaoEstoque: {
            findMany: async ({ where }) => db.movsProduto.filter((m) => m.motivo === where.motivo && String(m.observacao || '').includes(where.observacao.contains)).map((m) => ({ produtoId: m.produtoId, observacao: m.observacao })),
            create: async ({ data }) => { db.movsProduto.push(data); return data; },
        },
        pedidoItem: { aggregate: async () => ({ _sum: { quantidade: null } }) },
        categoriaEstoque: { findUnique: async () => { db.consultasCategoria += 1; return { controlaEstoque: true }; } },
        compraItem: {
            findMany: async ({ where }) => db.compras.filter((c) => !c.estornado && ((where.itemPcpId && where.itemPcpId.in && where.itemPcpId.in.includes(c.itemPcpId)) || (where.produtoId && where.produtoId.in && where.produtoId.in.includes(c.produtoId)))),
        },
        vendedor: { findUnique: async () => ({ permissoes: db.permissoes }) },
        $transaction: async (cb, opts) => {
            db.transacoes += 1;
            db.ultimaOpcao = opts;
            db.dentroDeTransacao += 1;
            try { return await cb(tx); } finally { db.dentroDeTransacao -= 1; }
        },
    };
    db.prisma = makeMockPrisma(tx);
    return db;
}

async function montar(db, { agente = false } = {}) {
    const restaurar = stubModule(DATABASE_MODULE, db.prisma);
    limparCacheContendo(...CACHE);
    const pcpRoutes = require('../routes/pcpEstoqueRoutes');
    const estoqueRoutes = require('../routes/estoqueRoutes');
    const custoCompra = require('../services/custoCompraCalculo');
    restaurar();
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: 'u1', agente }; next(); });
    app.use('/api/pcp/estoque', pcpRoutes);
    app.use('/api/estoque', estoqueRoutes);
    return { srv: await startTestServer(app), custoCompra };
}

// ───────────────────────── funções puras ─────────────────────────
test('normalizarItens: devolve invalidos com motivo (sem id, contado ruim, negativo, repetido) em vez de pular em silêncio', () => {
    const inv = require('../services/inventarioEstoqueService');
    const r = inv.normalizarItens([
        { itemPcpId: 'a', contado: 10 }, { itemPcpId: 'b', contado: '12,5' }, { itemPcpId: 'c' }, { itemPcpId: 'd', contado: -1 },
        { itemPcpId: 'a', contado: 99 }, { contado: 3 }, null, { itemPcpId: 'e', contado: 'abc' }, { itemPcpId: 'f', contado: 0 }, { itemPcpId: 'g', contado: 1e12 },
    ], 'itemPcpId');
    assert.deepEqual(r.validos, [{ id: 'a', contado: 10 }, { id: 'b', contado: 12.5 }, { id: 'f', contado: 0 }]);
    assert.deepEqual(r.invalidos.map((x) => x.id), ['c', 'd', 'a', null, null, 'e', 'g']);
    assert.ok(r.invalidos.every((x) => typeof x.motivo === 'string' && x.motivo.length > 3));
});

test('validarEnvelope: agente exige observação (mín. 3); humano não; limites de itens e inventarioId', () => {
    const inv = require('../services/inventarioEstoqueService');
    const itens = [{ itemPcpId: 'a', contado: 1 }];
    assert.equal(inv.validarEnvelope({ inventarioId: INV, itens, agente: false }), null);
    assert.equal(inv.validarEnvelope({ inventarioId: INV, itens, observacao: 'ab', agente: true }).status, 400);
    assert.equal(inv.validarEnvelope({ inventarioId: INV, itens, observacao: '   ', agente: true }).status, 400);
    assert.equal(inv.validarEnvelope({ inventarioId: INV, itens, observacao: 'contagem da câmara', agente: true }), null);
    assert.equal(inv.validarEnvelope({ inventarioId: 'curto', itens }).status, 400);
    assert.equal(inv.validarEnvelope({ inventarioId: INV, itens: [] }).status, 400);
    assert.equal(inv.validarEnvelope({ inventarioId: INV, itens: new Array(501).fill({}) }).status, 400);
    assert.equal(inv.validarEnvelope({ inventarioId: INV, itens: new Array(500).fill({}) }), null, '500 itens é o limite aceito');
});

test('montarPrevia: antes/contado/delta, sentido, contadores e alertas (10x o saldo, zera, saldo negativo)', () => {
    const inv = require('../services/inventarioEstoqueService');
    const p = inv.montarPrevia([
        { id: 'a', nome: 'A', unidade: 'KG', antes: 10, contado: 12 },
        { id: 'b', nome: 'B', unidade: 'KG', antes: 10, contado: 101 },   // > 10x
        { id: 'c', nome: 'C', unidade: 'KG', antes: 8, contado: 0 },      // zera
        { id: 'd', nome: 'D', unidade: 'KG', antes: -3, contado: 4 },     // saldo negativo
        { id: 'e', nome: 'E', unidade: 'KG', antes: 5, contado: 5 },      // sem diferença
    ]);
    assert.deepEqual(p.resumo, { total: 5, sobem: 3, descem: 1, semDiferenca: 1 });
    assert.deepEqual(p.itens.map((i) => [i.id, i.delta, i.sentido]), [['a', 2, 'ENTRADA'], ['b', 91, 'ENTRADA'], ['c', -8, 'SAIDA'], ['d', 7, 'ENTRADA'], ['e', 0, null]]);
    assert.deepEqual(p.alertas.map((a) => [a.id, a.tipo]), [['b', 'MUITO_ACIMA_DO_SALDO'], ['c', 'ZERA_O_SALDO'], ['d', 'SALDO_ATUAL_NEGATIVO']]);
    assert.equal(inv.alertasDaLinha({ antes: 10, contado: 100 }).length, 0, 'exatamente 10x não alerta');
});

test('recalcularCustos: um falhando não derruba os outros; passou do prazo = nao-recalculado-tempo', async () => {
    const inv = require('../services/inventarioEstoqueService');
    const chamados = [];
    const r = await inv.recalcularCustos([{ produtoId: 'a' }, { produtoId: 'b' }, { produtoId: 'c' }], {
        recalcular: async (alvo) => { chamados.push(alvo.produtoId); if (alvo.produtoId === 'b') throw new Error('boom'); return { custo: 7, custoAtual: 5, motivo: 'ok' }; },
    });
    assert.deepEqual(chamados, ['a', 'b', 'c']);
    assert.deepEqual(r, [{ id: 'a', antes: 5, depois: 7, motivo: 'ok' }, { id: 'b', antes: null, depois: null, motivo: 'erro' }, { id: 'c', antes: 5, depois: 7, motivo: 'ok' }]);
    let t = 0;
    const r2 = await inv.recalcularCustos([{ itemPcpId: 'x' }, { itemPcpId: 'y' }], { prazoMs: 10, inicio: 0, agora: () => (t += 8), recalcular: async () => ({ custo: 1, custoAtual: 1, motivo: 'ok' }) });
    assert.deepEqual(r2.map((x) => x.motivo), ['ok', 'nao-recalculado-tempo']);
});

// ───────────────────────── inventário PCP ─────────────────────────
test('PCP inventário: grava saldo absoluto, movimentação INVENTARIO com autor, transação curta POR item com timeout; devolve invalidos', async () => {
    const db = criarBanco();
    const { srv } = await montar(db);
    try {
        const r = await srv.request('POST', '/api/pcp/estoque/inventario', { body: { inventarioId: INV, observacao: 'contagem do almoxarifado', itens: [
            { itemPcpId: 'mp1', contado: 42.5 }, { itemPcpId: 'mp2', contado: 100 }, { itemPcpId: 'mp3', contado: 1 }, { itemPcpId: 'mp4', contado: 1 }, { itemPcpId: 'nao-existe', contado: 1 }, { itemPcpId: 'mp1', contado: 7 },
        ] } });
        assert.equal(r.status, 200, r.texto);
        assert.equal(r.body.ok, true);
        assert.equal(db.itensPcp.get('mp1').estoqueAtual, '42.5');
        assert.equal(db.itensPcp.get('mp2').estoqueAtual, '100', 'sem diferença: não mexe');
        assert.equal(r.body.semDiferenca, 1);
        assert.deepEqual(r.body.ajustados.map((a) => [a.itemPcpId, a.antes, a.depois, a.delta]), [['mp1', 30, 42.5, 12.5]]);
        // movimentação: só a do que mudou, ENTRADA de 12.5, motivo INVENTARIO, autor, observação com o inventarioId
        assert.equal(db.movsPcp.length, 1);
        assert.deepEqual([db.movsPcp[0].tipo, db.movsPcp[0].quantidade, db.movsPcp[0].motivo, db.movsPcp[0].criadoPorId, db.movsPcp[0].estoqueAntes, db.movsPcp[0].estoqueDepois], ['ENTRADA', 12.5, 'INVENTARIO', 'u1', 30, 42.5]);
        assert.match(db.movsPcp[0].observacao, new RegExp(`Inventário ${INV} — contado 42.5 · contagem do almoxarifado`));
        // inativo, da cozinha, inexistente e repetido: reportados, nunca em silêncio
        const por = Object.fromEntries(r.body.invalidos.map((x) => [x.id, x.motivo]));
        assert.match(por.mp3, /inativo/); assert.match(por.mp4, /cozinha/); assert.match(por['nao-existe'], /não encontrado/); assert.match(por.mp1, /repetido/);
        assert.equal(db.itensPcp.get('mp3').estoqueAtual, '5');
        assert.equal(r.body.pulados, 4);
        // uma transação por item que mudou (os que não passaram na validação nem abrem transação) e com timeout generoso
        assert.equal(db.transacoes, 2); // mp1 e mp2
        assert.deepEqual(db.ultimaOpcao, { timeout: 20000, maxWait: 10000 });
        assert.equal(r.body.custos, undefined, 'sem recalcularCusto a resposta não traz custos');
    } finally { await srv.close(); }
});

test('PCP inventário: IDEMPOTENTE por inventarioId — reenviar o mesmo lote não duplica nem move saldo', async () => {
    const db = criarBanco();
    const { srv } = await montar(db);
    try {
        const corpo = { inventarioId: INV, itens: [{ itemPcpId: 'mp1', contado: 42.5 }] };
        const a = await srv.request('POST', '/api/pcp/estoque/inventario', { body: corpo });
        assert.equal(a.body.ajustados.length, 1);
        const b = await srv.request('POST', '/api/pcp/estoque/inventario', { body: corpo });
        assert.equal(b.status, 200);
        assert.equal(b.body.ajustados.length, 0);
        assert.match(b.body.invalidos[0].motivo, /reenvio/);
        assert.equal(db.movsPcp.length, 1, 'uma movimentação só');
        assert.equal(db.itensPcp.get('mp1').estoqueAtual, '42.5');
        // outro inventarioId é outra contagem
        const c = await srv.request('POST', '/api/pcp/estoque/inventario', { body: { inventarioId: `${INV}-b`, itens: [{ itemPcpId: 'mp1', contado: 10 }] } });
        assert.equal(c.body.ajustados.length, 1);
        assert.equal(db.itensPcp.get('mp1').estoqueAtual, '10');
    } finally { await srv.close(); }
});

test('PCP inventário: 403 sem pcp.estoque; 400 para inventarioId/itens ruins; agente SEM observação = 400, COM observação passa', async () => {
    const db = criarBanco();
    const humano = await montar(db);
    try {
        db.permissoes = { pcp: { receitas: true } };
        assert.equal((await humano.srv.request('POST', '/api/pcp/estoque/inventario', { body: { inventarioId: INV, itens: [{ itemPcpId: 'mp1', contado: 1 }] } })).status, 403);
        assert.equal((await humano.srv.request('POST', '/api/pcp/estoque/inventario/previa', { body: { itens: [{ itemPcpId: 'mp1', contado: 1 }] } })).status, 403);
        db.permissoes = { pcp: { estoque: true } };
        assert.equal((await humano.srv.request('POST', '/api/pcp/estoque/inventario', { body: { inventarioId: 'x', itens: [{ itemPcpId: 'mp1', contado: 1 }] } })).status, 400);
        assert.equal((await humano.srv.request('POST', '/api/pcp/estoque/inventario', { body: { inventarioId: INV, itens: [] } })).status, 400);
        assert.equal((await humano.srv.request('POST', '/api/pcp/estoque/inventario', { body: { inventarioId: INV, itens: [{ itemPcpId: 'mp1', contado: 1 }] } })).status, 200, 'humano: observação opcional');
    } finally { await humano.srv.close(); }
    const db2 = criarBanco();
    const agente = await montar(db2, { agente: true });
    try {
        const sem = await agente.srv.request('POST', '/api/pcp/estoque/inventario', { body: { inventarioId: INV, itens: [{ itemPcpId: 'mp1', contado: 1 }] } });
        assert.equal(sem.status, 400);
        assert.match(sem.body.error, /observação/);
        assert.equal(db2.movsPcp.length, 0);
        const com = await agente.srv.request('POST', '/api/pcp/estoque/inventario', { body: { inventarioId: INV, observacao: 'contagem física', itens: [{ itemPcpId: 'mp1', contado: 1 }] } });
        assert.equal(com.status, 200);
    } finally { await agente.srv.close(); }
});

test('PCP inventário: recalcularCusto só roda se pedido, DEPOIS e FORA da transação; falha de custo não desfaz o saldo', async () => {
    const db = criarBanco();
    const { srv, custoCompra } = await montar(db);
    const original = custoCompra.recalcularCustoAlvo;
    const chamadas = [];
    custoCompra.recalcularCustoAlvo = async (alvo) => {
        chamadas.push({ alvo, dentroDeTransacao: db.dentroDeTransacao });
        if (alvo.itemPcpId === 'mp2') throw new Error('custo quebrou');
        return { custo: 6.25, custoAtual: 5, motivo: 'ok', nome: 'Farinha' };
    };
    try {
        // padrão: NÃO recalcula
        await srv.request('POST', '/api/pcp/estoque/inventario', { body: { inventarioId: `${INV}-sem`, itens: [{ itemPcpId: 'mp1', contado: 40 }] } });
        assert.deepEqual(chamadas, []);
        // pedido: recalcula só quem mudou, fora da transação
        const r = await srv.request('POST', '/api/pcp/estoque/inventario', { body: { inventarioId: `${INV}-com`, recalcularCusto: true, itens: [{ itemPcpId: 'mp1', contado: 50 }, { itemPcpId: 'mp2', contado: 90 }, { itemPcpId: 'mp3', contado: 1 }] } });
        assert.equal(r.status, 200, r.texto);
        assert.deepEqual(chamadas.map((c) => [c.alvo.itemPcpId, c.dentroDeTransacao]), [['mp1', 0], ['mp2', 0]]);
        assert.deepEqual(r.body.custos, [
            { id: 'mp1', antes: 5, depois: 6.25, motivo: 'ok', nome: 'Farinha' },
            { id: 'mp2', antes: null, depois: null, motivo: 'erro', nome: 'Ovo' },
        ]);
        assert.equal(db.itensPcp.get('mp2').estoqueAtual, '90', 'o saldo ficou gravado mesmo com o custo falhando');
        assert.equal(r.body.ok, true);
    } finally { custoCompra.recalcularCustoAlvo = original; await srv.close(); }
});

test('PCP inventário: falha num item (banco) não derruba o lote — vira `falhas` e os outros seguem', async () => {
    const db = criarBanco();
    db.falhaNoItem = 'mp1';
    const { srv } = await montar(db);
    try {
        const r = await srv.request('POST', '/api/pcp/estoque/inventario', { body: { inventarioId: INV, itens: [{ itemPcpId: 'mp1', contado: 1 }, { itemPcpId: 'mp2', contado: 90 }] } });
        assert.equal(r.status, 200);
        assert.equal(r.body.ok, false);
        assert.deepEqual(r.body.falhas, [{ itemPcpId: 'mp1', nome: 'Farinha' }]);
        assert.equal(db.itensPcp.get('mp2').estoqueAtual, '90');
    } finally { await srv.close(); }
});

// ───────────────────────── prévias: NÃO gravam ─────────────────────────
test('PRÉVIA PCP: antes/contado/delta + alertas + custoPrevisto (pela regra das compras recentes); não grava NADA', async () => {
    const db = criarBanco();
    // 2 compras de farinha: a mais recente (20 KG a R$ 8) cobre o estoque contado (15) sozinha
    db.compras = [
        { id: 'c1', itemPcpId: 'mp1', quantidade: '20', custoUnitario: '8', dataCompra: new Date('2026-11-20'), criadoEm: new Date('2026-11-20'), estornado: false },
        { id: 'c2', itemPcpId: 'mp1', quantidade: '50', custoUnitario: '4', dataCompra: new Date('2026-10-01'), criadoEm: new Date('2026-10-01'), estornado: false },
    ];
    const { srv } = await montar(db);
    try {
        const r = await srv.request('POST', '/api/pcp/estoque/inventario/previa', { body: { itens: [{ itemPcpId: 'mp1', contado: 15 }, { itemPcpId: 'mp2', contado: 1500 }, { itemPcpId: 'mp3', contado: 1 }] } });
        assert.equal(r.status, 200, r.texto);
        const mp1 = r.body.itens.find((i) => i.id === 'mp1');
        assert.deepEqual([mp1.antes, mp1.contado, mp1.delta, mp1.sentido, mp1.custoAtual, mp1.custoPrevisto], [30, 15, -15, 'SAIDA', 5, 8]);
        const mp2 = r.body.itens.find((i) => i.id === 'mp2');
        assert.equal(mp2.custoPrevisto, null, 'sem compras: custo não muda');
        assert.deepEqual(r.body.alertas.map((a) => [a.id, a.tipo]), [['mp2', 'MUITO_ACIMA_DO_SALDO']]);
        assert.deepEqual(r.body.resumo, { total: 2, sobem: 1, descem: 1, semDiferenca: 0 });
        assert.match(r.body.invalidos[0].motivo, /inativo/);
        // nada gravado, nenhuma transação
        assert.equal(db.movsPcp.length, 0);
        assert.equal(db.transacoes, 0);
        assert.ok(!db.eventos.some((e) => e.startsWith('itemPcp.update') || e === 'movPcp.create'));
        assert.equal(db.itensPcp.get('mp1').estoqueAtual, '30');
    } finally { await srv.close(); }
});

test('PRÉVIA produtos: respeita as categorias de estoque do usuário, calcula delta/custo e não grava', async () => {
    const db = criarBanco();
    db.permissoes = { estoque: [{ categoria: 'Embalagens', pode: ['adicionar', 'diminuir'] }] };
    db.compras = [{ id: 'c1', produtoId: 'p1', quantidade: '100', custoUnitario: '3', dataCompra: new Date('2026-11-20'), criadoEm: new Date('2026-11-20'), estornado: false }];
    const { srv } = await montar(db);
    try {
        const r = await srv.request('POST', '/api/estoque/inventario/previa', { body: { itens: [{ produtoId: 'p1', contado: 60 }, { produtoId: 'p3', contado: 1 }, { produtoId: 'zz', contado: 1 }] } });
        assert.equal(r.status, 200, r.texto);
        assert.deepEqual(r.body.itens.map((i) => [i.id, i.antes, i.contado, i.delta, i.custoAtual, i.custoPrevisto]), [['p1', 40, 60, 20, 2, 3]]);
        const por = Object.fromEntries(r.body.invalidos.map((x) => [x.id, x.motivo]));
        assert.match(por.p3, /sem permissão/); assert.match(por.zz, /não encontrado/);
        assert.equal(db.movsProduto.length, 0);
        assert.equal(db.transacoes, 0);
        assert.equal(db.produtos.get('p1').estoqueTotal, '40');
    } finally { await srv.close(); }
});

// ───────────────────────── inventário de produtos (existente) ─────────────────────────
test('produtos inventário: comportamento humano NÃO muda (sem recalcularCusto não toca custo); agora devolve invalidos', async () => {
    const db = criarBanco();
    const { srv, custoCompra } = await montar(db);
    const original = custoCompra.recalcularCustoAlvo;
    let chamou = 0;
    custoCompra.recalcularCustoAlvo = async () => { chamou += 1; return { custo: 1, custoAtual: 1, motivo: 'ok' }; };
    try {
        const r = await srv.request('POST', '/api/estoque/inventario', { body: { inventarioId: INV, itens: [{ produtoId: 'p1', contado: 55 }, { produtoId: 'p2', contado: 10 }, { produtoId: 'nada', contado: 1 }, { produtoId: 'p1', contado: 3 }] } });
        assert.equal(r.status, 200, r.texto);
        assert.equal(chamou, 0);
        assert.equal(r.body.custos, undefined);
        assert.deepEqual(r.body.ajustados.map((a) => [a.produtoId, a.antes, a.depois, a.delta]), [['p1', 40, 55, 15]]);
        assert.equal(r.body.semDiferenca, 1);
        assert.equal(r.body.pulados, 2);
        assert.deepEqual(r.body.invalidos.map((x) => x.id).sort(), ['nada', 'p1']);
        assert.equal(db.movsProduto[0].motivo, 'INVENTARIO');
        assert.deepEqual(db.ultimaOpcao, { timeout: 20000, maxWait: 10000 });
        // reenvio: idempotente, e agora diz por que pulou
        const again = await srv.request('POST', '/api/estoque/inventario', { body: { inventarioId: INV, itens: [{ produtoId: 'p1', contado: 55 }] } });
        assert.equal(again.body.ajustados.length, 0);
        assert.match(again.body.invalidos[0].motivo, /reenvio/);
        assert.equal(db.movsProduto.length, 1);
    } finally { custoCompra.recalcularCustoAlvo = original; await srv.close(); }
});

test('produtos inventário: recalcularCusto=true recalcula os ajustados FORA da transação; agente sem observação = 400', async () => {
    const db = criarBanco();
    const { srv, custoCompra } = await montar(db);
    const original = custoCompra.recalcularCustoAlvo;
    const chamadas = [];
    custoCompra.recalcularCustoAlvo = async (alvo) => { chamadas.push([alvo.produtoId, db.dentroDeTransacao]); return { custo: 3, custoAtual: 2, motivo: 'ok' }; };
    try {
        const r = await srv.request('POST', '/api/estoque/inventario', { body: { inventarioId: INV, recalcularCusto: true, itens: [{ produtoId: 'p1', contado: 55 }, { produtoId: 'p2', contado: 10 }] } });
        assert.equal(r.status, 200, r.texto);
        assert.deepEqual(chamadas, [['p1', 0]], 'só o produto que mudou; nunca dentro da transação');
        assert.deepEqual(r.body.custos, [{ id: 'p1', antes: 2, depois: 3, motivo: 'ok', nome: 'Embalagem' }]);
    } finally { custoCompra.recalcularCustoAlvo = original; await srv.close(); }
    const db2 = criarBanco();
    const ag = await montar(db2, { agente: true });
    try {
        const sem = await ag.srv.request('POST', '/api/estoque/inventario', { body: { inventarioId: INV, itens: [{ produtoId: 'p1', contado: 55 }] } });
        assert.equal(sem.status, 400);
        assert.match(sem.body.error, /observação/);
        assert.equal(db2.movsProduto.length, 0);
        assert.equal((await ag.srv.request('POST', '/api/estoque/inventario', { body: { inventarioId: INV, observacao: 'contagem física', itens: [{ produtoId: 'p1', contado: 55 }] } })).status, 200);
    } finally { await ag.srv.close(); }
});

// ───────────────────────── ajuste PCP: SAIDA > saldo ─────────────────────────
test('ajuste PCP manual: SAIDA maior que o saldo = 400 claro com o saldo atual, NADA gravado; dentro do saldo e ENTRADA seguem', async () => {
    const db = criarBanco();
    const { srv } = await montar(db);
    try {
        const ruim = await srv.request('POST', '/api/pcp/estoque/ajuste', { body: { itemPcpId: 'mp1', tipo: 'SAIDA', quantidade: 50, observacao: 'consumo' } });
        assert.equal(ruim.status, 400);
        assert.match(ruim.body.error, /maior que o saldo atual de "Farinha" \(30 KG\)/);
        assert.equal(db.itensPcp.get('mp1').estoqueAtual, '30');
        assert.equal(db.movsPcp.length, 0);
        const ok = await srv.request('POST', '/api/pcp/estoque/ajuste', { body: { itemPcpId: 'mp1', tipo: 'SAIDA', quantidade: 30, observacao: 'consumo' } });
        assert.equal(ok.status, 200);
        assert.deepEqual([ok.body.estoqueAntes, ok.body.estoqueDepois], [30, 0]);
        assert.equal((await srv.request('POST', '/api/pcp/estoque/ajuste', { body: { itemPcpId: 'mp1', tipo: 'ENTRADA', quantidade: 5 } })).status, 200);
        assert.equal((await srv.request('POST', '/api/pcp/estoque/ajuste', { body: { itemPcpId: 'nao-existe', tipo: 'ENTRADA', quantidade: 5 } })).status, 404);
        assert.equal((await srv.request('POST', '/api/pcp/estoque/ajuste', { body: { itemPcpId: 'mp1', tipo: 'ENTRADA', quantidade: 'abc' } })).status, 400);
        assert.deepEqual(db.ultimaOpcao, { timeout: 20000, maxWait: 10000 });
    } finally { await srv.close(); }
});

test('ajuste PCP manual: agente precisa de observação (mín. 3) na SAIDA; na ENTRADA não', async () => {
    const db = criarBanco();
    const { srv } = await montar(db, { agente: true });
    try {
        const sem = await srv.request('POST', '/api/pcp/estoque/ajuste', { body: { itemPcpId: 'mp1', tipo: 'SAIDA', quantidade: 1 } });
        assert.equal(sem.status, 400);
        assert.match(sem.body.error, /motivo da saída/);
        assert.equal((await srv.request('POST', '/api/pcp/estoque/ajuste', { body: { itemPcpId: 'mp1', tipo: 'SAIDA', quantidade: 1, observacao: 'ab' } })).status, 400);
        assert.equal((await srv.request('POST', '/api/pcp/estoque/ajuste', { body: { itemPcpId: 'mp1', tipo: 'SAIDA', quantidade: 1, observacao: 'quebra no transporte' } })).status, 200);
        assert.equal((await srv.request('POST', '/api/pcp/estoque/ajuste', { body: { itemPcpId: 'mp1', tipo: 'ENTRADA', quantidade: 1 } })).status, 200);
    } finally { await srv.close(); }
});

test('pcpEstoqueService.ajustar: SEM `estrito` o clamp em 0 continua (finalizar OP e estorno de compra dependem dele)', async () => {
    const db = criarBanco();
    const restaurar = stubModule(DATABASE_MODULE, db.prisma);
    limparCacheContendo(...CACHE);
    const svc = require('../services/pcpEstoqueService');
    restaurar();
    const r = await svc.ajustar({ itemPcpId: 'mp1', tipo: 'SAIDA', quantidade: 50, motivo: 'PRODUCAO_CONSUMO' }, db.prisma);
    assert.deepEqual([r.estoqueAntes, r.estoqueDepois], [30, 0]);
    await assert.rejects(() => svc.ajustar({ itemPcpId: 'mp2', tipo: 'SAIDA', quantidade: 101, estrito: true }, db.prisma), (e) => e.status === 400);
});

test('estoqueService.MOTIVOS_AJUSTE tem CONSUMO_PRODUCAO', () => {
    const restaurar = stubModule(DATABASE_MODULE, criarBanco().prisma);
    limparCacheContendo(...CACHE);
    const svc = require('../services/estoqueService');
    restaurar();
    assert.equal(svc.MOTIVOS_AJUSTE.CONSUMO_PRODUCAO, 'Consumo na produção');
});

// ───────────────────────── classificação e matriz ─────────────────────────
test('classificação: escritas de estoque sempre pedem; prévias são `ver` e LIBERADAS (POST_LEITURA); rotas existem no catálogo real', () => {
    const { catalogoReal } = require('./helpers/agenteMatrizApp');
    const cls = require('../config/agenteClassificacao');
    const padrao = require('../config/agentePoliticaPadrao');
    const chaves = new Set(catalogoReal().map((e) => e.chave));
    for (const k of ['POST /api/estoque/ajuste', 'POST /api/estoque/inventario', 'POST /api/pcp/estoque/ajuste', 'POST /api/pcp/estoque/inventario']) {
        assert.ok(chaves.has(k), `${k} não existe no catálogo`);
        assert.equal(cls.CLASSIFICACAO[k].acao, 'editar', k);
        assert.ok(cls.CLASSIFICACAO[k].semprePede, `${k} deveria sempre pedir autorização`);
    }
    for (const k of ['POST /api/estoque/inventario/previa', 'POST /api/pcp/estoque/inventario/previa']) {
        assert.ok(chaves.has(k), `${k} não existe no catálogo`);
        assert.equal(cls.CLASSIFICACAO[k].acao, 'ver', k);
        assert.ok(padrao.POST_LEITURA.has(k), `${k} deveria estar em POST_LEITURA`);
    }
    for (const k of ['GET /api/agente/v1/ficha-tecnica/:p', 'GET /api/agente/v1/estoque/necessidade-mp']) assert.ok(chaves.has(k), `${k} não existe no catálogo`);
    const rot = require('../config/agenteRotulos');
    for (const k of ['POST /api/estoque/inventario/previa', 'POST /api/pcp/estoque/inventario', 'POST /api/pcp/estoque/inventario/previa', 'GET /api/agente/v1/ficha-tecnica/:p', 'GET /api/agente/v1/estoque/necessidade-mp']) assert.ok(rot.ROTULOS[k], `${k} sem rótulo`);
});

test('com a matriz ativa e `editar` de Estoque em SIM, inventário e ajuste CONTINUAM indo para a fila (202); a prévia passa direto', async () => {
    const { subir, cenario } = require('./helpers/agenteMatrizApp');
    const { db, srv } = await subir();
    try {
        const c = cenario(db);
        assert.equal((await srv.request('POST', '/api/admin-exec/agente-matriz-seed?confirmar=1')).status, 200);
        const set = await srv.request('PUT', '/api/agentes/luke/matriz', { headers: c.admin, body: { celulas: [{ modulo: 'estoque', acao: 'editar', nivel: 'SIM' }, { modulo: 'estoque', acao: 'ver', nivel: 'SIM' }] } });
        assert.equal(set.status, 200, JSON.stringify(set.body));
        const corpos = {
            '/api/estoque/ajuste': { produtoId: 'p1', tipo: 'SAIDA', quantidade: 2, observacao: 'perda na câmara' },
            '/api/estoque/inventario': { inventarioId: 'inv-matriz-001', itens: [{ produtoId: 'p1', contado: 3 }], observacao: 'contagem da câmara' },
            '/api/pcp/estoque/ajuste': { itemPcpId: 'mp1', tipo: 'SAIDA', quantidade: 2, observacao: 'perda na produção' },
            '/api/pcp/estoque/inventario': { inventarioId: 'inv-matriz-002', itens: [{ itemPcpId: 'mp1', contado: 3 }], observacao: 'contagem dos insumos' },
        };
        for (const u of Object.keys(corpos)) {
            const r = await srv.request('POST', u, { headers: c.luke, body: corpos[u] });
            assert.equal(r.status, 202, `${u}: ${JSON.stringify(r.body)}`);
            assert.equal(r.body.codigo, 'AGENTE_PEDE_AUTORIZACAO');
            assert.match(r.body.motivoPede, /sempre pede autorização/);
        }
        for (const u of ['/api/estoque/inventario/previa', '/api/pcp/estoque/inventario/previa']) {
            assert.equal((await srv.request('POST', u, { headers: c.luke, body: { itens: [] } })).status, 201, `${u}: prévia é leitura`);
        }
    } finally { await srv.close(); }
});

// ───────────────────────── cartão de solicitação: descrição legível ─────────────────────────
test('descrição: UM cartão por lote com resumo legível ("N itens, X sobem, Y descem; maiores mudanças")', async () => {
    const desc = require('../services/agenteDescricaoService');
    const produtos = [
        { id: 'a', nome: 'Coxinha 10un', unidade: 'UN', estoqueTotal: '100' }, { id: 'b', nome: 'Pastel', unidade: 'UN', estoqueTotal: '50' },
        { id: 'c', nome: 'Pão de queijo', unidade: 'UN', estoqueTotal: '10' }, { id: 'd', nome: 'Kibe', unidade: 'UN', estoqueTotal: '8' }, { id: 'e', nome: 'Risole', unidade: 'UN', estoqueTotal: '5' },
    ];
    const db = { produto: { findMany: async ({ where }) => produtos.filter((p) => where.id.in.includes(p.id)) } };
    const d = await desc.montar({ chave: 'POST /api/estoque/inventario', caminho: '/api/estoque/inventario', db, body: {
        inventarioId: INV, observacao: 'Contagem da câmara fria', recalcularCusto: true,
        itens: [{ produtoId: 'a', contado: 130 }, { produtoId: 'b', contado: 20 }, { produtoId: 'c', contado: 12 }, { produtoId: 'd', contado: 8 }, { produtoId: 'e', contado: 0 }],
    } });
    assert.equal(d.origem, 'especifica');
    assert.equal(d.titulo, 'Inventário de estoque');
    assert.equal(d.resumoCurto, '5 itens, 2 sobem, 2 descem; maiores mudanças: Coxinha 10un (+30), Pastel (-30), Risole (-5)');
    const por = Object.fromEntries(d.linhas.map((x) => [x.rotulo, x.valor]));
    assert.equal(por['Itens contados'], '5'); assert.equal(por['Vão subir'], '2'); assert.equal(por['Vão descer'], '2'); assert.equal(por['Sem diferença'], '1');
    assert.equal(por['Motivo da contagem'], 'Contagem da câmara fria');
    assert.match(por.Custo, /recalculado/);
    assert.equal(d.itens[0].texto, 'Coxinha 10un: 100 UN → 130 UN (+30)');
    assert.match(d.alerta, /zera/);
    // PCP
    const dbp = { itemPcp: { findMany: async () => [{ id: 'mp1', nome: 'Farinha', unidade: 'KG', estoqueAtual: '30' }] } };
    const p = await desc.montar({ chave: 'POST /api/pcp/estoque/inventario', caminho: '/api/pcp/estoque/inventario', db: dbp, body: { inventarioId: INV, itens: [{ itemPcpId: 'mp1', contado: 42.5 }] } });
    assert.equal(p.titulo, 'Inventário de insumos do PCP');
    assert.equal(p.resumoCurto, '1 item, 1 sobe, 0 descem; maiores mudanças: Farinha (+12,5)');
    // sem leitura do banco: só a contagem, sem inventar diferença
    const sem = await desc.montar({ chave: 'POST /api/estoque/inventario', caminho: '/api/estoque/inventario', db: null, body: { inventarioId: INV, itens: [{ produtoId: 'a', contado: 1 }, { produtoId: 'b', contado: 2 }] } });
    assert.equal(sem.resumoCurto, '2 itens');
});

test('descrição do ajuste: tipo, produto, quantidade com unidade e motivo; saída maior que o saldo PCP avisa que será recusada', async () => {
    const desc = require('../services/agenteDescricaoService');
    const prod = await desc.montar({ chave: 'POST /api/estoque/ajuste', caminho: '/api/estoque/ajuste', db: { produto: { findUnique: async () => ({ nome: 'Pão de queijo 1kg', unidade: 'UN', estoqueTotal: '9' }) } },
        body: { produtoId: 'p1', tipo: 'SAIDA', quantidade: 4, motivoCodigo: 'PERDA_QUEBRA', observacao: 'caixa caiu' } });
    const por = Object.fromEntries(prod.linhas.map((x) => [x.rotulo, x.valor]));
    assert.deepEqual([por.Produto, por.Tipo, por.Quantidade, por.Motivo], ['Pão de queijo 1kg', 'Saída', '4 UN', 'Perda/quebra: caixa caiu']);
    const pcp = await desc.montar({ chave: 'POST /api/pcp/estoque/ajuste', caminho: '/api/pcp/estoque/ajuste', db: { itemPcp: { findUnique: async () => ({ nome: 'Farinha', unidade: 'KG', estoqueAtual: '30' }) } },
        body: { itemPcpId: 'mp1', tipo: 'SAIDA', quantidade: 50, observacao: 'consumo' } });
    assert.match(pcp.alerta, /maior que o saldo/);
    assert.equal(Object.fromEntries(pcp.linhas.map((x) => [x.rotulo, x.valor]))['Saldo atual'], '30 KG');
});

// ───────────────────────── rodada de correção (06/12/2026): validação antes da fila, semprePede absoluto, marcador exato ─────────────────────────
test('PRÉ-VALIDAÇÃO: pedido sem observação / lista vazia / contado inválido volta 400 e NADA entra na fila; pedido válido vira 1 solicitação', async () => {
    const { subir, cenario } = require('./helpers/agenteMatrizApp');
    const { db, srv } = await subir();
    try {
        const c = cenario(db);
        const post = (u, body) => srv.request('POST', u, { headers: c.luke, body });
        const ruins = [
            ['/api/estoque/inventario', { inventarioId: 'inv-pre-0001', itens: [{ produtoId: 'p1', contado: 3 }] }, /observação/],                       // sem observação
            ['/api/estoque/inventario', { inventarioId: 'inv-pre-0001', itens: [{ produtoId: 'p1', contado: 3 }], observacao: 'ab' }, /observação/],     // curta
            ['/api/estoque/inventario', { inventarioId: 'inv-pre-0001', itens: [], observacao: 'contagem' }, /ao menos um item/],                          // vazio
            ['/api/estoque/inventario', { itens: [{ produtoId: 'p1', contado: 3 }], observacao: 'contagem' }, /inventarioId/],
            ['/api/pcp/estoque/inventario', { inventarioId: 'inv-pre-0002', itens: [{ itemPcpId: 'mp1', contado: 'abc' }], observacao: 'contagem' }, /inválidos/],
            ['/api/pcp/estoque/inventario', { inventarioId: 'inv-pre-0002', itens: [{ itemPcpId: 'mp1', contado: -2 }], observacao: 'contagem' }, /inválidos/],
            ['/api/pcp/estoque/inventario', { inventarioId: 'inv-pre-0002', itens: [{ itemPcpId: 'mp1', contado: 1 }, { itemPcpId: 'mp1', contado: 2 }], observacao: 'contagem' }, /inválidos/],
            ['/api/pcp/estoque/ajuste', { itemPcpId: 'mp1', tipo: 'SAIDA', quantidade: 5 }, /motivo da saída/],                                           // SAIDA sem observação
            ['/api/pcp/estoque/ajuste', { itemPcpId: 'mp1', tipo: 'SAIDA', quantidade: 5, observacao: 'x' }, /motivo da saída/],
            ['/api/pcp/estoque/ajuste', { itemPcpId: 'mp1', tipo: 'SAIDA', quantidade: 'abc', observacao: 'perda' }, /quantidade/],
            ['/api/estoque/ajuste', { produtoId: 'p1', tipo: 'SAIDA', quantidade: 1 }, /motivo da saída/],
            ['/api/estoque/ajuste', { produtoId: 'p1', tipo: 'SAIDA', quantidade: 1, observacao: 'perda', motivoCodigo: 'INEXISTENTE' }, /motivoCodigo/],
        ];
        for (const [u, body, re] of ruins) {
            const r = await post(u, body);
            assert.equal(r.status, 400, `${u} ${JSON.stringify(body).slice(0, 80)} → ${r.status} ${r.texto}`);
            assert.equal(r.body.codigo, 'AGENTE_PEDIDO_INVALIDO');
            assert.match(r.body.error, re, u);
            assert.match(r.body.orientacao, /nada foi guardado nem executado/i);
        }
        // mais de 500 itens: a própria fila já recusa (422, limite de itens por lista) — também sem criar solicitação
        const grande = await post('/api/estoque/inventario', { inventarioId: 'inv-pre-0001', itens: new Array(501).fill({ produtoId: 'p1', contado: 1 }), observacao: 'contagem' });
        assert.equal(grande.status, 422);
        // o detalhe dos itens ruins vem junto, para o agente corrigir
        const det = await post('/api/pcp/estoque/inventario', { inventarioId: 'inv-pre-0002', itens: [{ itemPcpId: 'mp1', contado: 'abc' }, { itemPcpId: 'mp2', contado: 5 }], observacao: 'contagem' });
        assert.deepEqual(det.body.invalidos.map((x) => x.id), ['mp1']);
        assert.equal((db.solicitacoes || []).length, 0, 'nenhum pedido recusado pode virar solicitação');

        // válidos: entram na fila (202), um cartão cada; ENTRADA sem observação é permitida (a rota também permite)
        const bons = [
            ['/api/estoque/inventario', { inventarioId: 'inv-pre-0001', itens: [{ produtoId: 'p1', contado: 3 }], observacao: 'contagem da câmara' }],
            ['/api/pcp/estoque/inventario', { inventarioId: 'inv-pre-0002', itens: [{ itemPcpId: 'mp1', contado: 3 }], observacao: 'contagem dos insumos' }],
            ['/api/pcp/estoque/ajuste', { itemPcpId: 'mp1', tipo: 'SAIDA', quantidade: 5, observacao: 'perda na produção' }],
            ['/api/pcp/estoque/ajuste', { itemPcpId: 'mp1', tipo: 'ENTRADA', quantidade: 5 }],
        ];
        for (const [u, body] of bons) assert.equal((await post(u, body)).status, 202, u);
        assert.equal(db.solicitacoes.length, 4);
    } finally { await srv.close(); }
});

test('semprePede é ABSOLUTO: exceção por FUNÇÃO = LIBERADO é recusada no PUT /politicas e, mesmo gravada, não vence na resolução', async () => {
    const { subir, cenario } = require('./helpers/agenteMatrizApp');
    const { db, srv } = await subir();
    try {
        const c = cenario(db);
        assert.equal((await srv.request('POST', '/api/admin-exec/agente-matriz-seed?confirmar=1')).status, 200);
        const set = await srv.request('PUT', '/api/agentes/luke/matriz', { headers: c.admin, body: { celulas: [{ modulo: 'estoque', acao: 'editar', nivel: 'SIM' }] } });
        assert.equal(set.status, 200, JSON.stringify(set.body));
        for (const chave of ['POST /api/estoque/inventario', 'POST /api/pcp/estoque/ajuste']) {
            const put = await srv.request('PUT', '/api/agentes/luke/politicas', { headers: c.admin, body: { escopo: 'FUNCAO', chave, nivel: 'LIBERADO' } });
            assert.equal(put.status, 422, `${chave}: ${JSON.stringify(put.body)}`);
            assert.match(put.body.error, /sempre pede autorização/);
        }
        // linha já gravada no banco (de antes da regra): a resolução ignora o LIBERADO e continua pedindo
        db.addPolitica({ vendedorId: 'luke', escopo: 'FUNCAO', chave: 'POST /api/estoque/inventario', nivel: 'LIBERADO' });
        const r = await srv.request('POST', '/api/estoque/inventario', { headers: c.luke, body: { inventarioId: 'inv-abs-0001', itens: [{ produtoId: 'p1', contado: 3 }], observacao: 'contagem' } });
        assert.equal(r.status, 202, JSON.stringify(r.body));
        assert.equal(r.body.codigo, 'AGENTE_PEDE_AUTORIZACAO');
        // BLOQUEADO e PEDE por exceção continuam permitidos
        assert.equal((await srv.request('PUT', '/api/agentes/luke/politicas', { headers: c.admin, body: { escopo: 'FUNCAO', chave: 'POST /api/pcp/estoque/ajuste', nivel: 'BLOQUEADO' } })).status, 200);
    } finally { await srv.close(); }
});

test('marcador EXATO [inv:<id>]: "inv-X" não colide com "inv-X-camara" (produtos e PCP); inventário antigo de produto (sem marcador) continua reconhecido', async () => {
    const inv = require('../services/inventarioEstoqueService');
    const base = 'inv-2026-12-06';
    assert.equal(inv.pertenceAoInventario(inv.observacaoInventario(`${base}-camara`, 5, 'x'), base), false);
    assert.equal(inv.pertenceAoInventario(inv.observacaoInventario(base, 5, 'x'), base), true);
    assert.equal(inv.pertenceAoInventario(`Inventário ${base} — contado 5`, base), true, 'formato antigo, mesmo id');
    assert.equal(inv.pertenceAoInventario(`Inventário ${base}-camara — contado 5`, base), false, 'formato antigo de outro id com o mesmo prefixo');

    const db = criarBanco();
    const { srv } = await montar(db);
    try {
        // PCP: lança o "-camara" primeiro; o inventário "base" (prefixo) NÃO pode ser lido como já lançado
        const c1 = await srv.request('POST', '/api/pcp/estoque/inventario', { body: { inventarioId: `${base}-camara`, itens: [{ itemPcpId: 'mp1', contado: 11 }] } });
        assert.equal(c1.body.ajustados.length, 1);
        const c2 = await srv.request('POST', '/api/pcp/estoque/inventario', { body: { inventarioId: base, itens: [{ itemPcpId: 'mp1', contado: 12 }] } });
        assert.equal(c2.body.ajustados.length, 1, JSON.stringify(c2.body));
        assert.equal(db.movsPcp.length, 2);
        assert.match(db.movsPcp[0].observacao, /^\[inv:inv-2026-12-06-camara\] /);
        assert.match(db.movsPcp[1].observacao, /^\[inv:inv-2026-12-06\] /);
        // reenvio do mesmo id continua idempotente
        const c3 = await srv.request('POST', '/api/pcp/estoque/inventario', { body: { inventarioId: base, itens: [{ itemPcpId: 'mp1', contado: 12 }] } });
        assert.equal(c3.body.ajustados.length, 0);
        assert.match(c3.body.invalidos[0].motivo, /reenvio/);

        // Produtos: mesma colisão, e um lançamento ANTIGO (sem marcador) do próprio id segue bloqueando o reenvio
        const p1 = await srv.request('POST', '/api/estoque/inventario', { body: { inventarioId: `${base}-camara`, itens: [{ produtoId: 'p1', contado: 41 }] } });
        assert.equal(p1.body.ajustados.length, 1);
        const p2 = await srv.request('POST', '/api/estoque/inventario', { body: { inventarioId: base, itens: [{ produtoId: 'p1', contado: 42 }] } });
        assert.equal(p2.body.ajustados.length, 1, JSON.stringify(p2.body));
        db.movsProduto.push({ produtoId: 'p2', motivo: 'INVENTARIO', observacao: `Inventário ${base}-antigo — contado 9` });
        db.movsProduto.push({ produtoId: 'p3', motivo: 'INVENTARIO', observacao: `Inventário ${base} — contado 9` });
        const p3 = await srv.request('POST', '/api/estoque/inventario', { body: { inventarioId: base, itens: [{ produtoId: 'p2', contado: 20 }, { produtoId: 'p3', contado: 20 }] } });
        assert.deepEqual(p3.body.ajustados.map((a) => a.produtoId), ['p2'], 'p2 só tem o antigo de OUTRO id; p3 tem o antigo deste id');
        assert.match(p3.body.invalidos.find((x) => x.id === 'p3').motivo, /reenvio/);
    } finally { await srv.close(); }
});

test('prévia: o alerta morto SAIDA_MAIOR_QUE_SALDO não existe mais; a prévia de produtos resolve a categoria UMA vez (não 1 consulta por item)', async () => {
    const inv = require('../services/inventarioEstoqueService');
    assert.equal(inv.alertasDaLinha({ antes: 10, contado: 0 }).some((a) => a.tipo === 'SAIDA_MAIOR_QUE_SALDO'), false);
    assert.deepEqual(inv.alertasDaLinha({ antes: 10, contado: 0 }).map((a) => a.tipo), ['ZERA_O_SALDO']);

    const db = criarBanco();
    for (const id of ['p4', 'p5', 'p6']) db.produtos.set(id, { id, nome: id, unidade: 'UN', categoria: 'Embalagens', estoqueTotal: '5', estoqueDisponivel: '5', estoqueReservado: '0', controlaEstoque: null, custoManual: null });
    const { srv } = await montar(db);
    try {
        const r = await srv.request('POST', '/api/estoque/inventario/previa', { body: { itens: ['p4', 'p5', 'p6'].map((produtoId) => ({ produtoId, contado: 7 })) } });
        assert.equal(r.status, 200, r.texto);
        assert.equal(r.body.itens.length, 3);
        assert.equal(db.consultasCategoria, 1, 'um produto por categoria basta');
    } finally { await srv.close(); }
});
