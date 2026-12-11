// GET/POST /api/admin-exec/local-entrega-config — liga/desliga o "local de entrega" em produção só com x-admin-secret.
// Prisma mockado em memória (nada toca banco). Usa o localEntregaService REAL (carimbo único de ligadoEm, cache, log).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const express = require('express');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-jwt-0123456789abcdef';
const SEGREDO = 'segredo-admin-de-teste-local';
process.env.ADMIN_SECRET = SEGREDO;

const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const { startTestServer } = require('./helpers/httpServer');

const RAIZ = path.join(__dirname, '..');
const DATABASE_MODULE = path.join(RAIZ, 'config/database.js');
const CACHE = ['services/localEntregaService.js', 'services/rotaSalvaService.js', 'routes/adminExec.js'];

function memoria() {
    const db = { config: null, upserts: 0 };
    const prisma = makeMockPrisma({
        appConfig: {
            findUnique: async ({ where }) => (where.key === 'local_entrega_config' && db.config ? { key: where.key, value: db.config } : null),
            upsert: async ({ update, create }) => { db.config = JSON.parse(JSON.stringify(db.config ? update.value : create.value)); db.upserts++; return {}; },
        },
        clienteLocalEntrega: { findMany: async () => [] },
    });
    return { db, prisma };
}

async function subir() {
    const { db, prisma } = memoria();
    const restaurar = stubModule(DATABASE_MODULE, prisma);
    limparCacheContendo(...CACHE);
    require('../services/localEntregaService'); // carregado com o banco falso (a rota faz require preguiçoso)
    const adminExec = require('../routes/adminExec');
    restaurar();
    const app = express();
    app.use(express.json());
    app.use('/api/admin-exec', adminExec);
    const srv = await startTestServer(app);
    return { db, srv };
}

const H = { 'x-admin-secret': SEGREDO };
const URL = '/api/admin-exec/local-entrega-config';
const ler = (srv, headers = H) => srv.request('GET', URL, { headers });
const gravar = (srv, corpo, headers = H) => srv.request('POST', URL, { headers, body: corpo });
const TRIO = { exibir: true, operacao: true, mapa: true };

test('sem segredo ou com segredo errado: 401 e nada gravado (GET e POST)', async () => {
    const { db, srv } = await subir();
    try {
        assert.equal((await ler(srv, {})).status, 401);
        assert.equal((await ler(srv, { 'x-admin-secret': 'errado' })).status, 401);
        assert.equal((await gravar(srv, { editor: true }, {})).status, 401);
        assert.equal((await gravar(srv, { editor: true }, { 'x-admin-secret': 'errado' })).status, 401);
        assert.equal(db.upserts, 0);
        assert.equal(db.config, null);
    } finally { await srv.close(); }
});

test('GET: tudo desligado por padrão, sem ligadoEm e sem segredo na resposta', async () => {
    const { srv } = await subir();
    try {
        const r = await ler(srv);
        assert.equal(r.status, 200);
        assert.deepEqual(r.body.config, { editor: false, exibir: false, operacao: false, mapa: false });
        assert.deepEqual(r.body.interna, { editor: false, exibir: false, operacao: false, mapa: false });
        assert.equal(r.body.recursoLigado, false);
        assert.ok(!JSON.stringify(r.body).includes(SEGREDO));
    } finally { await srv.close(); }
});

test('POST liga editor + as 3 juntas: carimba ligadoEm uma vez; GET mostra pública e interna', async () => {
    const { db, srv } = await subir();
    try {
        const r = await gravar(srv, { editor: true, ...TRIO });
        assert.equal(r.status, 200);
        assert.deepEqual({ e: r.body.config.editor, x: r.body.config.exibir, o: r.body.config.operacao, m: r.body.config.mapa }, { e: true, x: true, o: true, m: true });
        assert.equal(r.body.recursoLigado, true);
        assert.ok(!Number.isNaN(Date.parse(r.body.config.ligadoEm)));
        assert.equal(r.body.interna.ligadoEm, r.body.config.ligadoEm);
        assert.equal(db.config.ligadoEm, r.body.config.ligadoEm);
        const g = await ler(srv);
        assert.equal(g.body.recursoLigado, true);
        assert.equal(g.body.config.ligadoEm, db.config.ligadoEm);
    } finally { await srv.close(); }
});

test('desligar tudo e religar NÃO sobrescreve ligadoEm (o banco guarda a 1ª data; a resposta pública omite quando desligado)', async () => {
    const { db, srv } = await subir();
    try {
        const primeira = (await gravar(srv, { editor: true, ...TRIO })).body.config.ligadoEm;
        const off = await gravar(srv, { editor: false, exibir: false, operacao: false, mapa: false });
        assert.equal(off.status, 200);
        assert.equal(off.body.recursoLigado, false);
        assert.equal('ligadoEm' in off.body.config, false);   // pública: sem a chave com o recurso desligado
        assert.equal(off.body.interna.ligadoEm, primeira);    // interna: guarda
        assert.equal(db.config.ligadoEm, primeira);
        await new Promise((r) => setTimeout(r, 15));
        const on = await gravar(srv, TRIO);
        assert.equal(on.body.config.ligadoEm, primeira);
        assert.equal(db.config.ligadoEm, primeira);
    } finally { await srv.close(); }
});

test('editor sozinho liga/desliga sem mexer no trio nem carimbar ligadoEm', async () => {
    const { db, srv } = await subir();
    try {
        const r = await gravar(srv, { editor: true });
        assert.equal(r.status, 200);
        assert.equal(r.body.config.editor, true);
        assert.equal(r.body.recursoLigado, false);
        assert.equal('ligadoEm' in db.config, false);
        assert.equal((await gravar(srv, { editor: false })).body.config.editor, false);
    } finally { await srv.close(); }
});

test('ligar só uma/duas do trio, ou o trio com valores diferentes: 400 e nada gravado', async () => {
    const { db, srv } = await subir();
    try {
        for (const corpo of [{ mapa: true }, { exibir: true, operacao: true }, { exibir: true, operacao: true, mapa: false }, { mapa: false }]) {
            const r = await gravar(srv, corpo);
            assert.equal(r.status, 400, JSON.stringify(corpo));
        }
        assert.equal(db.upserts, 0);
    } finally { await srv.close(); }
});

test('chave desconhecida, tipo não booleano, corpo vazio ou não objeto: 400 e nada gravado', async () => {
    const { db, srv } = await subir();
    try {
        for (const corpo of [{ foo: true }, { editor: true, admin: true }, { editor: 'sim' }, { editor: 1 }, { editor: null }, { exibir: 'true', operacao: true, mapa: true }, {}, [], [true]]) {
            const r = await gravar(srv, corpo);
            assert.equal(r.status, 400, JSON.stringify(corpo));
        }
        const r = await srv.request('POST', URL, { headers: H }); // sem corpo
        assert.equal(r.status, 400);
        assert.equal(db.upserts, 0);
    } finally { await srv.close(); }
});
