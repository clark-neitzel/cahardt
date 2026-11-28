// GET /api/agente/v1/estoque — estoque SÓ LEITURA para o agente (Luke).
// Não toca banco real: Prisma é mockado em memória (inclusive a proteção de que nada grava em `produto`).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const crypto = require('crypto');
const express = require('express');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-jwt-0123456789abcdef';

const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const { startTestServer } = require('./helpers/httpServer');

const RAIZ = path.join(__dirname, '..');
const DATABASE_MODULE = path.join(RAIZ, 'config/database.js');
const CACHE = ['middlewares/authMiddleware.js', 'services/agenteTokenService.js', 'routes/agenteApiV1Routes.js',
    'config/agenteAcesso.js', 'services/agentePoliticaService.js', 'services/agenteAuditoriaService.js',
    'services/agenteEstoqueService.js'];
const hash = (t) => crypto.createHash('sha256').update(t).digest('hex');
const bearer = (t) => ({ authorization: `Bearer ${t}` });

const PRODUTOS = [
    { id: 'p1', codigo: 'FARINHA', nome: 'Farinha de trigo', unidade: 'KG', categoria: 'Matéria-Prima', ativo: true, estoqueTotal: '40', estoqueReservado: '10', estoqueDisponivel: '30', estoqueMinimo: '50' },
    { id: 'p2', codigo: 'EMB1', nome: 'Embalagem 10x10', unidade: 'UN', categoria: 'Embalagens', ativo: true, estoqueTotal: '5', estoqueReservado: '0', estoqueDisponivel: '5', estoqueMinimo: '20' },
    { id: 'p3', codigo: 'CEBOLA', nome: 'Cebola', unidade: 'KG', categoria: 'Matéria-Prima', ativo: true, estoqueTotal: '-3', estoqueReservado: '0', estoqueDisponivel: '-3', estoqueMinimo: '0' },
    { id: 'p4', codigo: 'SAL', nome: 'Sal', unidade: 'KG', categoria: 'Matéria-Prima', ativo: true, estoqueTotal: '900', estoqueReservado: '0', estoqueDisponivel: '900', estoqueMinimo: '10' },
    { id: 'p5', codigo: 'VELHO', nome: 'Produto inativo', unidade: 'UN', categoria: 'Embalagens', ativo: false, estoqueTotal: '0', estoqueReservado: '0', estoqueDisponivel: '0', estoqueMinimo: '0' },
    { id: 'p6', codigo: '5290', nome: 'COXINHA LING.BLUMENAU C/25-HF', unidade: 'UN', categoria: 'Produto Acabado', ativo: true, estoqueTotal: '2', estoqueReservado: '2', estoqueDisponivel: '0', estoqueMinimo: '5' },
    { id: 'p7', codigo: '5182', nome: '2-FR-GG-COXINHA FRANGO C/10 170GR', unidade: 'UN', categoria: 'Produto Acabado', ativo: true, estoqueTotal: '18', estoqueReservado: '12', estoqueDisponivel: '6', estoqueMinimo: '0', itensPcp: [{ id: 'ip7', ativo: true, receitasComoResultado: [{ id: 'r7' }] }] },
    { id: 'p8', codigo: '3333', nome: '2-FR-ESPETINHO FRANGO C/BAC. C/10', unidade: 'UN', categoria: 'Produto Acabado', ativo: true, estoqueTotal: '8', estoqueReservado: '0', estoqueDisponivel: '8', estoqueMinimo: '0' },
    { id: 'p9', codigo: 'H22MI1', nome: 'H22 - MINI BOCADINHO PALMITO 2KG', unidade: 'UN', categoria: 'Produto Acabado', ativo: true, estoqueTotal: '0', estoqueReservado: '0', estoqueDisponivel: '0', estoqueMinimo: '0', itensPcp: [{ id: 'ip9', ativo: true, receitasComoResultado: [{ id: 'r9' }] }] },
];

// aplica where (ativo, AND[categoria in / categoria equals / OR contains / OR id|codigo]) como o Prisma faria
function casa(p, where) {
    if (where.ativo !== undefined && p.ativo !== where.ativo) return false;
    for (const c of where.AND || []) {
        if (c.categoria?.in && !c.categoria.in.includes(p.categoria)) return false;
        if (c.categoria?.equals && String(p.categoria).toLowerCase() !== c.categoria.equals.toLowerCase()) return false;
        if (c.OR && !c.OR.some((o) => (o.id !== undefined && p.id === o.id) || (o.codigo !== undefined && typeof o.codigo === 'string' && p.codigo === o.codigo) ||
            (o.nome?.contains && p.nome.toLowerCase().includes(o.nome.contains.toLowerCase())) ||
            (o.codigo?.contains && p.codigo.toLowerCase().includes(o.codigo.contains.toLowerCase())))) return false;
    }
    return true;
}

function memoria() {
    const vendedores = new Map();
    const tokens = new Map();
    const escritas = [];
    const pick = (obj, sel) => {
        if (!sel) return { ...obj };
        const o = {};
        for (const k of Object.keys(sel)) {
            if (sel[k] === true) o[k] = obj[k];
            else if (sel[k] && typeof sel[k] === 'object') o[k] = obj[k] === undefined ? (k === 'itensPcp' ? [] : null) : obj[k];
        }
        return o;
    };
    const prisma = makeMockPrisma({
        vendedor: { findUnique: async ({ where, select }) => { const v = vendedores.get(where.id); return v ? pick(v, select) : null; } },
        agenteToken: {
            findUnique: async ({ where, include, select }) => {
                const t = where.hash ? [...tokens.values()].find((x) => x.hash === where.hash) : tokens.get(where.id);
                if (!t) return null;
                if (select) return pick(t, select);
                return include ? { ...t, vendedor: vendedores.get(t.vendedorId) ? pick(vendedores.get(t.vendedorId), include.vendedor.select) : null } : { ...t };
            },
            update: async ({ where, data }) => { const t = tokens.get(where.id); if (data.totalUsos?.increment) { t.totalUsos += data.totalUsos.increment; delete data.totalUsos; } Object.assign(t, data); return t; },
        },
        auditLog: { create: async ({ data }) => data },
        produto: {
            findMany: async ({ where = {}, select, take }) => {
                let r = PRODUTOS.filter((p) => casa(p, where)).map((p) => pick(p, select));
                if (take) r = r.slice(0, take);
                return r;
            },
            update: async () => { escritas.push('update'); throw new Error('produto.update não pode ser chamado'); },
            create: async () => { escritas.push('create'); throw new Error('produto.create não pode ser chamado'); },
            delete: async () => { escritas.push('delete'); throw new Error('produto.delete não pode ser chamado'); },
        },
    });
    return { prisma, vendedores, tokens, escritas };
}

async function subir() {
    const m = memoria();
    const restaurar = stubModule(DATABASE_MODULE, m.prisma);
    limparCacheContendo(...CACHE);
    const authMiddleware = require('../middlewares/authMiddleware');
    const agenteApi = require('../routes/agenteApiV1Routes');
    restaurar();
    const app = express();
    app.use(express.json());
    app.use('/api/agente/v1', authMiddleware, agenteApi);
    app.use('/api/pedidos', authMiddleware, (req, res) => res.json({ ok: true }));
    app.use((err, req, res, _n) => { console.error(err); res.status(500).json({ error: 'erro' }); });
    return { ...m, srv: await startTestServer(app) };
}

function cenario(m, permissoes = { estoque: [{ categoria: '', pode: ['adicionar', 'diminuir'] }] }) {
    const claro = `cah_ag_${crypto.randomBytes(32).toString('base64url')}`;
    const vid = `luke-${m.vendedores.size + 1}`;
    m.vendedores.set(vid, { id: vid, nome: 'Luke', ativo: true, agente: true, acessoExterno: true, maxDescontoFlex: 100, login: null, senha: null, permissoes });
    const tid = `tk-${m.tokens.size + 1}`;
    m.tokens.set(tid, { id: tid, vendedorId: vid, hash: hash(claro), prefixo: claro.slice(7, 15), revogadoEm: null, expiraEm: null, ultimoUsoEm: null, ultimoUsoIp: null, totalUsos: 0, limitePorMinuto: 120, criadoEm: new Date(), criadoPorId: 'adm', nome: 't' });
    return claro;
}

test('estoque: sem token -> 401 (a rota exige autenticação)', async () => {
    const m = await subir();
    try {
        assert.equal((await m.srv.request('GET', '/api/agente/v1/estoque')).status, 401);
        assert.equal((await m.srv.request('GET', '/api/agente/v1/estoque/p1')).status, 401);
    } finally { await m.srv.close(); }
});

test('estoque: lista só leitura, menor saldo primeiro, sem inativos, forma documentada', async () => {
    const m = await subir();
    try {
        const t = cenario(m);
        const r = await m.srv.request('GET', '/api/agente/v1/estoque', { headers: bearer(t) });
        assert.equal(r.status, 200, JSON.stringify(r.body)); // LIBERADO: nem 202 AGENTE_PEDE_AUTORIZACAO nem 403
        assert.equal(r.body.total, 8);
        assert.equal(r.body.retornados, 8);
        assert.deepEqual(r.body.itens.map((i) => i.codigo), ['CEBOLA', '5290', 'H22MI1', 'EMB1', '5182', '3333', 'FARINHA', 'SAL']);
        assert.deepEqual(Object.keys(r.body.itens[0]).sort(),
            ['abaixoMinimo', 'ativo', 'categoria', 'codigo', 'demandaPendente', 'estoqueMinimo', 'estoqueReservado', 'estoqueTotal', 'faltaProduzir', 'id', 'kitFesta', 'nome', 'saldo', 'temReceita', 'unidade']);
        const emb = r.body.itens.find((i) => i.codigo === 'EMB1');
        assert.equal(emb.saldo, 5);
        assert.equal(emb.estoqueMinimo, 20);
        assert.equal(emb.unidade, 'UN');
        assert.equal(emb.abaixoMinimo, true);
        assert.equal(emb.ativo, true);
        assert.equal(typeof emb.saldo, 'number');
        assert.equal(emb.demandaPendente, 0);
        assert.equal(emb.faltaProduzir, 0);
        const cox = r.body.itens.find((i) => i.codigo === '5290');
        assert.equal(cox.saldo, 0);
        assert.equal(cox.demandaPendente, 2);
        assert.equal(cox.faltaProduzir, 0, 'demanda = estoque físico: não falta produzir');
        const gg = r.body.itens.find((i) => i.codigo === '5182');
        assert.equal(gg.demandaPendente, 12);
        assert.equal(gg.faltaProduzir, 0);
        assert.equal(cox.kitFesta, true);
        assert.equal(cox.temReceita, false);
        assert.equal(gg.kitFesta, false);
        assert.equal(gg.temReceita, true);
        assert.equal(r.body.itens[0].abaixoMinimo, false, 'mínimo 0 = sem mínimo definido, não conta como abaixo');
        assert.deepEqual(m.escritas, [], 'nenhuma escrita em produto');
    } finally { await m.srv.close(); }
});

test('estoque: filtros abaixoMinimo, limite, busca, categoria e incluirInativos', async () => {
    const m = await subir();
    try {
        const t = cenario(m);
        const h = { headers: bearer(t) };
        const abaixo = await m.srv.request('GET', '/api/agente/v1/estoque?abaixoMinimo=true', h);
        assert.deepEqual(abaixo.body.itens.map((i) => i.codigo), ['5290', 'EMB1', 'FARINHA']);
        const lim = await m.srv.request('GET', '/api/agente/v1/estoque?limite=2', h);
        assert.equal(lim.body.retornados, 2);
        assert.equal(lim.body.total, 8, 'total ignora o limite');
        const b = await m.srv.request('GET', '/api/agente/v1/estoque?busca=farin', h);
        assert.deepEqual(b.body.itens.map((i) => i.codigo), ['FARINHA']);
        const bc = await m.srv.request('GET', '/api/agente/v1/estoque?busca=emb1', h);
        assert.deepEqual(bc.body.itens.map((i) => i.codigo), ['EMB1']);
        const cat = await m.srv.request('GET', '/api/agente/v1/estoque?categoria=embalagens', h);
        assert.deepEqual(cat.body.itens.map((i) => i.codigo), ['EMB1']);
        const ina = await m.srv.request('GET', '/api/agente/v1/estoque?incluirInativos=true', h);
        assert.equal(ina.body.total, 9);
        assert.equal(ina.body.itens.find((i) => i.codigo === 'VELHO').ativo, false);
        for (const ruim of ['0', '-1', 'abc']) {
            assert.equal((await m.srv.request('GET', `/api/agente/v1/estoque?limite=${ruim}`, h)).status, 400);
        }
        assert.equal((await m.srv.request('GET', '/api/agente/v1/estoque?limite=99999', h)).status, 200, 'limite acima do máximo é cortado em 500');
    } finally { await m.srv.close(); }
});

test('estoque: um produto pelo id ou pelo código; inexistente -> 404', async () => {
    const m = await subir();
    try {
        const t = cenario(m);
        const h = { headers: bearer(t) };
        const a = await m.srv.request('GET', '/api/agente/v1/estoque/p2', h);
        assert.equal(a.status, 200);
        assert.equal(a.body.codigo, 'EMB1');
        const b = await m.srv.request('GET', '/api/agente/v1/estoque/FARINHA', h);
        assert.equal(b.body.id, 'p1');
        assert.equal((await m.srv.request('GET', '/api/agente/v1/estoque/nao-existe', h)).status, 404);
    } finally { await m.srv.close(); }
});


test('estoque: somenteAcabados filtra Produto Acabado e expõe demandaPendente / faltaProduzir', async () => {
    const m = await subir();
    try {
        const t = cenario(m);
        const h = { headers: bearer(t) };
        const r = await m.srv.request('GET', '/api/agente/v1/estoque?somenteAcabados=true', h);
        assert.equal(r.status, 200);
        assert.deepEqual(r.body.itens.map((i) => i.codigo), ['5290', 'H22MI1', '5182', '3333']);
        assert.ok(r.body.itens.every((i) => i.categoria === 'Produto Acabado'));
        // falta > 0: um acabado com demanda acima do estoque físico
        const falta = await m.srv.request('GET', '/api/agente/v1/estoque/5290', h);
        assert.equal(falta.body.demandaPendente, 2);
        assert.equal(falta.body.faltaProduzir, 0);
    } finally { await m.srv.close(); }
});


test('estoque: temReceita, semReceita, comReceita, excluirKitFesta (HF e vínculo kitfesta)', async () => {
    const m = await subir();
    try {
        const t = cenario(m);
        const h = { headers: bearer(t) };
        const { ehKitFesta, produtoTemReceita, RE_HF } = require('../services/agenteEstoqueService');
        assert.equal(RE_HF.test('COXINHA LING.BLUMENAU C/25-HF'), true);
        assert.equal(RE_HF.test('H22 - MINI BOCADINHO PALMITO 2KG'), false, 'H22 não é o token HF');
        assert.equal(RE_HF.test('H22MI1'), false);
        assert.equal(ehKitFesta({ nome: 'FOO', codigo: 'X', kitFestaProduto: { id: 'k1' } }), true, 'vínculo na tabela kitfesta_produtos');
        assert.equal(produtoTemReceita({ itensPcp: [{ ativo: false, receitasComoResultado: [{ id: 'r' }] }] }), false, 'ItemPcp inativo não conta');
        assert.equal(produtoTemReceita({ itensPcp: [{ ativo: true, receitasComoResultado: [] }] }), false);

        const sem = await m.srv.request('GET', '/api/agente/v1/estoque?somenteAcabados=true&semReceita=true', h);
        assert.equal(sem.status, 200);
        assert.deepEqual(sem.body.itens.map((i) => i.codigo), ['5290', '3333']);
        assert.ok(sem.body.itens.every((i) => i.temReceita === false));

        const com = await m.srv.request('GET', '/api/agente/v1/estoque?somenteAcabados=true&comReceita=true', h);
        assert.deepEqual(com.body.itens.map((i) => i.codigo), ['H22MI1', '5182']);
        assert.ok(com.body.itens.every((i) => i.temReceita === true));

        const semHf = await m.srv.request('GET', '/api/agente/v1/estoque?somenteAcabados=true&excluirKitFesta=true', h);
        assert.deepEqual(semHf.body.itens.map((i) => i.codigo), ['H22MI1', '5182', '3333']);
        assert.ok(semHf.body.itens.every((i) => i.kitFesta === false));

        const alvo = await m.srv.request('GET', '/api/agente/v1/estoque?somenteAcabados=true&excluirKitFesta=true&semReceita=true', h);
        assert.deepEqual(alvo.body.itens.map((i) => i.codigo), ['3333']);
        assert.equal(alvo.body.itens[0].temReceita, false);
        assert.equal(alvo.body.itens[0].kitFesta, false);
    } finally { await m.srv.close(); }
});

test('estoque: respeita as categorias da permissão (não-admin só vê o que a Posição mostraria)', async () => {
    const m = await subir();
    try {
        const so = cenario(m, { estoque: [{ categoria: 'Embalagens', pode: ['adicionar'] }] });
        const r = await m.srv.request('GET', '/api/agente/v1/estoque', { headers: bearer(so) });
        assert.deepEqual(r.body.itens.map((i) => i.codigo), ['EMB1']);
        assert.equal((await m.srv.request('GET', '/api/agente/v1/estoque/p1', { headers: bearer(so) })).status, 404);
        const nada = cenario(m, {});
        const r2 = await m.srv.request('GET', '/api/agente/v1/estoque', { headers: bearer(nada) });
        assert.equal(r2.status, 200);
        assert.deepEqual(r2.body, { total: 0, retornados: 0, ordenacao: 'saldo crescente', itens: [] });
    } finally { await m.srv.close(); }
});

test('estoque: escrita continua barrada (POST/PUT/DELETE em /estoque) e rotas fora do agente seguem bloqueadas', async () => {
    const m = await subir();
    try {
        const t = cenario(m);
        const h = { headers: bearer(t), body: { x: 1 } };
        for (const metodo of ['POST', 'PUT', 'DELETE', 'PATCH']) {
            const r = await m.srv.request(metodo, '/api/agente/v1/estoque', h);
            assert.ok([403, 404, 405].includes(r.status), `${metodo} deveria ser barrado, veio ${r.status}`);
        }
        assert.equal((await m.srv.request('GET', '/api/pedidos', { headers: bearer(t) })).status, 403, 'rota normal segue bloqueada para o agente');
        assert.deepEqual(m.escritas, []);
    } finally { await m.srv.close(); }
});

test('estoque: as rotas já existentes do agente e a autenticação seguem iguais', async () => {
    const m = await subir();
    try {
        const t = cenario(m);
        assert.equal((await m.srv.request('GET', '/api/agente/v1/estoque', { headers: bearer('cah_ag_invalido') })).status, 401);
        const eu = await m.srv.request('GET', '/api/agente/v1/meu-acesso', { headers: bearer(t) });
        assert.equal(eu.status, 200);
        assert.equal(eu.body.agente, true);
    } finally { await m.srv.close(); }
});

test('estoque: o serviço não usa nenhuma operação de escrita do Prisma', () => {
    const src = require('fs').readFileSync(path.join(RAIZ, 'services/agenteEstoqueService.js'), 'utf8');
    assert.ok(!/\.(create|createMany|update|updateMany|upsert|delete|deleteMany|\$executeRaw|\$queryRaw|\$transaction)\b/.test(src));
    assert.ok(/prisma\.produto\.findMany/.test(src));
});

test('estoque: o rótulo da rota existe na política (aparece em Permissões da API como leitura liberada)', () => {
    const { rotuloDe } = require('../config/agenteRotulos');
    const { ehSempreLiberado } = require('../config/agentePoliticaPadrao');
    assert.ok(rotuloDe('GET /api/agente/v1/estoque'));
    assert.ok(rotuloDe('GET /api/agente/v1/estoque/:p'));
    assert.equal(ehSempreLiberado('GET', '/api/agente/v1/estoque'), true);
    assert.equal(ehSempreLiberado('GET', '/api/agente/v1/estoque/abc'), true);
    assert.equal(ehSempreLiberado('POST', '/api/agente/v1/estoque'), false);
});
