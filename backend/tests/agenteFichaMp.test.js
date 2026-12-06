// Luke LÊ ficha técnica e necessidade de matéria-prima:
//   GET /api/agente/v1/ficha-tecnica/:chave   e   GET /api/agente/v1/estoque/necessidade-mp
// Prisma é mock em memória (nunca toca banco). Só leitura: qualquer create/update/delete explode o teste.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const express = require('express');

const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const { startTestServer } = require('./helpers/httpServer');

const RAIZ = path.join(__dirname, '..');
const DATABASE_MODULE = path.join(RAIZ, 'config/database.js');
const CACHE = ['services/agenteFichaService.js', 'services/indicadoresCustoService.js', 'routes/agenteApiV1Routes.js',
    'services/agenteEstoqueService.js', 'services/agentePoliticaService.js', 'services/agenteSolicitacaoService.js', 'services/agenteKitService.js'];

// ── cenário ──────────────────────────────────────────────────────────────
// COXINHA (produto P1, ficha própria, rende 10 UN, perda 0): 2 KG farinha + 5 KG massa (SUB com ficha: rende 4 KG, 2 UN ovo) + 1 SUB-SEM-FICHA
const ip = (id, nome, tipo, unidade, extra = {}) => ({ id, codigo: `${tipo}-${id}`, nome, tipo, unidade, ativo: true, estoqueAtual: '0', custoUnitario: null, produtoId: null, produto: null, ...extra });
const FARINHA = ip('mp1', 'Farinha', 'MP', 'KG', { estoqueAtual: '30', custoUnitario: '5', produtoId: 'prodFarinha', produto: { custoManual: null } });
const OVO = ip('mp2', 'Ovo', 'MP', 'UN', { estoqueAtual: '100', custoUnitario: '0.8' });
const MASSA = ip('sub1', 'Massa base', 'SUB', 'KG');
const SUBX = ip('sub2', 'Recheio sem ficha', 'SUB', 'KG');
const PA1 = ip('pa1', 'Coxinha (item PCP)', 'PA', 'UN', { produtoId: 'P1' });
const PA2 = ip('pa2', 'Pastel', 'PA', 'KG', { produtoId: 'P2' });

const RECEITAS = [
    { id: 'r1', itemPcpId: 'pa1', versao: 2, rendimentoBase: '10', perdaPercentual: '0', itemPcp: PA1,
        itens: [{ quantidade: '2', itemPcp: FARINHA }, { quantidade: '5', itemPcp: MASSA }, { quantidade: '1', itemPcp: SUBX }] },
    { id: 'rs1', itemPcpId: 'sub1', versao: 1, rendimentoBase: '4', perdaPercentual: '0', itemPcp: MASSA, itens: [{ quantidade: '2', itemPcp: OVO }] },
    // pastel: rende 5 KG com 20% de perda => líquido 4; usa 8 KG de farinha
    { id: 'r2', itemPcpId: 'pa2', versao: 1, rendimentoBase: '5', perdaPercentual: '20', itemPcp: PA2, itens: [{ quantidade: '8', itemPcp: FARINHA }] },
];
const PRODUTOS = [
    { id: 'P1', codigo: 'COX', nome: 'Coxinha 10un', unidade: 'UN', categoria: 'Produto Acabado', ativo: true, quantidadePorCaixa: null, estoqueTotal: '100', estoqueDisponivel: '60', produtoCustoReferenciaId: null, fatorCustoReferencia: '1' },
    { id: 'P2', codigo: 'PAS', nome: 'Pastel', unidade: 'CX', categoria: 'Produto Acabado', ativo: true, quantidadePorCaixa: 12, estoqueTotal: '10', estoqueDisponivel: '10', produtoCustoReferenciaId: null, fatorCustoReferencia: '1' },
    // ficha só de referência: usa a da coxinha x 2
    { id: 'P3', codigo: 'COX2', nome: 'Coxinha dupla', unidade: 'UN', categoria: 'Produto Acabado', ativo: true, quantidadePorCaixa: null, estoqueTotal: '10', estoqueDisponivel: '10', produtoCustoReferenciaId: 'P1', fatorCustoReferencia: '2' },
    { id: 'P4', codigo: 'SEMF', nome: 'Acabado sem ficha', unidade: 'UN', categoria: 'Produto Acabado', ativo: true, quantidadePorCaixa: null, estoqueTotal: '7', estoqueDisponivel: '7', produtoCustoReferenciaId: null, fatorCustoReferencia: '1' },
    { id: 'P5', codigo: 'ZERO', nome: 'Acabado zerado', unidade: 'UN', categoria: 'Produto Acabado', ativo: true, quantidadePorCaixa: null, estoqueTotal: '0', estoqueDisponivel: '0', produtoCustoReferenciaId: null, fatorCustoReferencia: '1' },
    { id: 'P6', codigo: 'INAT', nome: 'Acabado inativo', unidade: 'UN', categoria: 'Produto Acabado', ativo: false, quantidadePorCaixa: null, estoqueTotal: '50', estoqueDisponivel: '50', produtoCustoReferenciaId: null, fatorCustoReferencia: '1' },
    { id: 'P7', codigo: 'MP', nome: 'Não é acabado', unidade: 'KG', categoria: 'Matéria-Prima', ativo: true, quantidadePorCaixa: null, estoqueTotal: '99', estoqueDisponivel: '99', produtoCustoReferenciaId: null, fatorCustoReferencia: '1' },
];
const ITENS_PCP = [FARINHA, OVO, MASSA, SUBX, PA1, PA2];
// compras: farinha tem compra pelo produto vinculado (não pelo itemPcp); ovo pelo itemPcp
const COMPRAS = [{ itemPcpId: null, produtoId: 'prodFarinha' }, { itemPcpId: 'mp2', produtoId: null }];

function criarPrisma(escritas) {
    const bloq = (nome) => async () => { escritas.push(nome); throw new Error(`${nome} não pode ser chamado (só leitura)`); };
    return makeMockPrisma({
        receita: { findMany: async () => RECEITAS },
        produto: {
            findMany: async ({ where = {}, select }) => {
                if (where.produtoCustoReferenciaId) return PRODUTOS.filter((p) => p.produtoCustoReferenciaId).map((p) => ({ id: p.id, produtoCustoReferenciaId: p.produtoCustoReferenciaId, fatorCustoReferencia: p.fatorCustoReferencia }));
                if (where.OR) { const k = where.OR[0].id; return PRODUTOS.filter((p) => p.id === k || p.codigo === k); }
                if (where.categoria) return PRODUTOS.filter((p) => p.ativo && String(p.categoria).toLowerCase() === where.categoria.equals.toLowerCase());
                return [];
            },
            findUnique: async ({ where }) => PRODUTOS.find((p) => p.id === where.id) || null,
            update: bloq('produto.update'), create: bloq('produto.create'), delete: bloq('produto.delete'),
        },
        itemPcp: {
            findMany: async ({ where }) => ITENS_PCP.filter((i) => where.id.in.includes(i.id)),
            update: bloq('itemPcp.update'), create: bloq('itemPcp.create'),
        },
        compraItem: {
            findMany: async ({ where }) => {
                if (where.itemPcpId) return COMPRAS.filter((c) => c.itemPcpId && where.itemPcpId.in.includes(c.itemPcpId)).map((c) => ({ itemPcpId: c.itemPcpId }));
                if (where.produtoId) return COMPRAS.filter((c) => c.produtoId && where.produtoId.in.includes(c.produtoId)).map((c) => ({ produtoId: c.produtoId }));
                return [];
            },
        },
    });
}

function carregar() {
    const escritas = [];
    const restaurar = stubModule(DATABASE_MODULE, criarPrisma(escritas));
    limparCacheContendo(...CACHE);
    const svc = require('../services/agenteFichaService');
    const router = require('../routes/agenteApiV1Routes');
    restaurar();
    return { svc, router, escritas };
}

const PERM_TUDO = { pcp: { receitas: true, estoque: true } };

test('ficha: explode a sub-receita, aplica rendimento, e AVISA sub sem ficha e unidade diferente (sem converter)', async () => {
    const { svc, escritas } = carregar();
    const f = await svc.fichaTecnica(PERM_TUDO, 'COX'); // por código
    assert.equal(f.produto.id, 'P1');
    assert.equal(f.fonte.tipo, 'propria');
    assert.equal(f.receita.versao, 2);
    assert.equal(f.receita.rendimentoBase, 10);
    assert.equal(f.receita.unidade, 'UN');
    // 1º nível: 3 linhas, qtdPorUnidade = quantidade / rendimento líquido
    assert.deepEqual(f.itens.map((i) => [i.itemPcpId, i.qtdPorUnidade]), [['mp1', 0.2], ['sub1', 0.5], ['sub2', 0.1]]);
    assert.equal(f.itens.find((i) => i.itemPcpId === 'sub1').temFichaPropria, true);
    assert.equal(f.itens.find((i) => i.itemPcpId === 'sub2').temFichaPropria, false);
    // explodida: farinha 0.2 + ovo 0.5 * (2/4) = 0.25; a sub sem ficha NÃO aparece (consumo ignorado)
    const exp = Object.fromEntries(f.explodida.map((i) => [i.itemPcpId, i]));
    assert.deepEqual(Object.keys(exp).sort(), ['mp1', 'mp2']);
    assert.equal(exp.mp1.qtdPorUnidade, 0.2);
    assert.equal(exp.mp2.qtdPorUnidade, 0.25);
    assert.equal(exp.mp1.estoqueAtual, 30);
    assert.equal(exp.mp1.custoUnitario, 5);
    assert.equal(exp.mp1.produtoId, 'prodFarinha');
    assert.equal(exp.mp1.comprasEm, 'produto', 'compras da farinha estão no Produto vinculado');
    assert.equal(exp.mp2.comprasEm, 'itemPcp', 'compras do ovo estão no ItemPcp');
    assert.deepEqual(f.avisos.subSemFicha.map((s) => s.itemPcpId), ['sub2']);
    assert.equal(f.avisos.subSemFicha[0].nome, 'Recheio sem ficha');
    assert.deepEqual(f.avisos.unidade, [], 'UN = UN: sem aviso');
    assert.equal(f.temCustoFaltando, true, 'a sub sem ficha/sem custo deixa o custo incompleto');
    assert.deepEqual(escritas, []);
});

test('ficha: unidade da ficha diferente da do produto (e quantidade por caixa) vira AVISO, nunca conversão', async () => {
    const { svc } = carregar();
    const f = await svc.fichaTecnica(PERM_TUDO, 'P2'); // pastel: ficha em KG, produto em CX, 12 por caixa
    assert.equal(f.receita.rendimentoLiquido, 4); // 5 x (1 - 20%)
    assert.equal(f.explodida[0].qtdPorUnidade, 2); // 8 / 4
    assert.equal(f.avisos.unidade.length, 1);
    assert.equal(f.avisos.unidade[0].unidadeProduto, 'CX');
    assert.equal(f.avisos.unidade[0].unidadeFicha, 'KG');
    assert.equal(f.avisos.unidade[0].mensagens.length, 2);
    assert.match(f.avisos.unidade[0].mensagens[0], /Nenhuma conversão/);
    assert.deepEqual(f.avisos.subSemFicha, []);
});

test('ficha: produto com ficha só de REFERÊNCIA aplica o fator e diz de onde veio', async () => {
    const { svc } = carregar();
    const f = await svc.fichaTecnica(PERM_TUDO, 'P3');
    assert.equal(f.fonte.tipo, 'referencia');
    assert.equal(f.fonte.fator, 2);
    assert.equal(f.fonte.produtoReferencia.id, 'P1');
    assert.equal(f.explodida.find((i) => i.itemPcpId === 'mp1').qtdPorUnidade, 0.4);
});

test('ficha: 404 claro sem ficha / produto inexistente; 403 claro sem pcp.receitas (admin passa)', async () => {
    const { svc } = carregar();
    await assert.rejects(() => svc.fichaTecnica(PERM_TUDO, 'SEMF'), (e) => e.status === 404 && /não tem ficha técnica/.test(e.message));
    await assert.rejects(() => svc.fichaTecnica(PERM_TUDO, 'NAO-EXISTE'), (e) => e.status === 404 && /não encontrado/.test(e.message));
    for (const p of [{}, { pcp: { estoque: true } }, { pcp: { receitas: false } }, null]) {
        await assert.rejects(() => svc.fichaTecnica(p, 'COX'), (e) => e.status === 403 && /PCP/.test(e.message));
    }
    assert.equal((await svc.fichaTecnica({ admin: true }, 'COX')).produto.id, 'P1');
});

test('necessidade-mp: agrega saldo x ficha por insumo (base total), lista fontes, sem ficha, sub sem ficha e avisos de unidade', async () => {
    const { svc, escritas } = carregar();
    const r = await svc.necessidadeMp(PERM_TUDO, {});
    assert.equal(r.base, 'total');
    // acabados ativos com saldo > 0: P1 (100), P2 (10), P3 (10), P4 (7). P5 zerado, P6 inativo e P7 (não é acabado) ficam fora.
    assert.equal(r.totalAcabadosComSaldo, 4);
    assert.equal(r.comFicha, 3);
    const n = Object.fromEntries(r.necessidades.map((x) => [x.itemPcpId, x]));
    // farinha: P1 100 x 0.2 = 20  + P2 10 x 2 = 20  + P3 10 x 0.4 = 4  => 44
    assert.equal(n.mp1.necessario, 44);
    assert.equal(n.mp1.estoqueAtual, 30);
    assert.equal(n.mp1.diferenca, -14);
    assert.equal(n.mp1.comprasEm, 'produto');
    assert.equal(n.mp1.produtoId, 'prodFarinha');
    assert.deepEqual(n.mp1.principaisFontes.map((f) => [f.codigo, f.quantidade]), [['COX', 20], ['PAS', 20], ['COX2', 4]]);
    // ovo: P1 100 x 0.25 = 25 ; P3 10 x 0.5 = 5 => 30 (sobra 70)
    assert.equal(n.mp2.necessario, 30);
    assert.equal(n.mp2.diferenca, 70);
    // ordenado do que mais falta para o que mais sobra
    assert.deepEqual(r.necessidades.map((x) => x.itemPcpId), ['mp1', 'mp2']);
    assert.deepEqual(r.produtosSemFicha.map((p) => p.codigo), ['SEMF']);
    assert.equal(r.produtosSemFicha[0].saldo, 7);
    assert.deepEqual(r.subSemFicha.map((s) => s.itemPcpId), ['sub2']);
    assert.deepEqual(r.subSemFicha[0].usadoEm.sort(), ['COX', 'COX2']);
    assert.deepEqual(r.avisosUnidade.map((a) => a.codigo), ['PAS']);
    assert.deepEqual(escritas, []);
});

test('necessidade-mp: base=disponivel usa o saldo disponível; base inválida = 400; sem pcp.estoque = 403', async () => {
    const { svc } = carregar();
    const r = await svc.necessidadeMp(PERM_TUDO, { base: 'disponivel' });
    assert.equal(r.base, 'disponivel');
    // P1 disponível = 60 => farinha 60 x 0.2 = 12 ; ovo 15
    const n = Object.fromEntries(r.necessidades.map((x) => [x.itemPcpId, x]));
    assert.equal(n.mp1.necessario, 12 + 20 + 4);
    assert.equal(n.mp2.necessario, 15 + 5);
    await assert.rejects(() => svc.necessidadeMp(PERM_TUDO, { base: 'xyz' }), (e) => e.status === 400);
    for (const p of [{}, { pcp: { receitas: true } }, null]) {
        await assert.rejects(() => svc.necessidadeMp(p, {}), (e) => e.status === 403 && /PCP/.test(e.message));
    }
});

test('rotas HTTP: /estoque/necessidade-mp NÃO cai em /estoque/:chave; 403 sem permissão; 404 sem ficha; nada grava', async () => {
    const { router, escritas } = carregar();
    let permissoes = PERM_TUDO;
    const app = express();
    app.use((req, _res, next) => { req.user = { id: 'luke', agente: true, permissoes }; next(); });
    app.use('/api/agente/v1', router);
    const srv = await startTestServer(app);
    try {
        const nec = await srv.request('GET', '/api/agente/v1/estoque/necessidade-mp?base=total');
        assert.equal(nec.status, 200, nec.texto);
        assert.ok(Array.isArray(nec.body.necessidades), 'é a necessidade, não um produto de código "necessidade-mp"');
        const ficha = await srv.request('GET', '/api/agente/v1/ficha-tecnica/COX');
        assert.equal(ficha.status, 200, ficha.texto);
        assert.equal(ficha.body.produto.codigo, 'COX');
        assert.equal((await srv.request('GET', '/api/agente/v1/ficha-tecnica/SEMF')).status, 404);
        assert.equal((await srv.request('GET', '/api/agente/v1/estoque/necessidade-mp?base=zzz')).status, 400);
        permissoes = { pcp: { itens: true } };
        const sem1 = await srv.request('GET', '/api/agente/v1/ficha-tecnica/COX');
        assert.equal(sem1.status, 403);
        assert.match(sem1.body.error, /PCP/);
        assert.equal((await srv.request('GET', '/api/agente/v1/estoque/necessidade-mp')).status, 403);
        assert.deepEqual(escritas, []);
    } finally { await srv.close(); }
});
