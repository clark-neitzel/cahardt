// Log de Auditoria (GET /api/caixa/audit-logs): `detalhes` pode ser JSON (REVERTER_CONFERENCIA) ou TEXTO PURO
// (ALTERAR_CADASTRO_IE_CONFIG, REVISAO_IE_CLIENTE...). Antes um JSON.parse cru derrubava a rota inteira (500).
// Prisma simulado; nada toca o banco.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const http = require('http');

const R = (rel) => path.join(__dirname, '..', rel);
const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const { lerDetalhesAudit } = require('../utils/detalhesAudit');

const LOGS = [
    { id: 1, acao: 'REVERTER_CONFERENCIA', detalhes: JSON.stringify({ vendedor: 'Ana', data: '2026-12-01' }), usuarioNome: 'Admin', createdAt: new Date() },
    { id: 2, acao: 'ALTERAR_CADASTRO_IE_CONFIG', detalhes: 'CNPJ sem inscrição estadual não emite nota: LIGADO → desligado', usuarioNome: 'Admin', createdAt: new Date() },
    { id: 3, acao: 'REVISAO_IE_CLIENTE', detalhes: 'IE gravada pela revisão: 255372744', usuarioNome: 'Admin', createdAt: new Date() },
    { id: 4, acao: 'REABRIR_CAIXA', detalhes: null, usuarioNome: 'Admin', createdAt: new Date() },
    { id: 5, acao: 'X', detalhes: '', usuarioNome: 'Admin', createdAt: new Date() },
    { id: 6, acao: 'Y', detalhes: '{quebrado', usuarioNome: 'Admin', createdAt: new Date() },
];

test('lerDetalhesAudit: JSON vira objeto, texto puro continua texto, vazio vira null', () => {
    assert.deepEqual(lerDetalhesAudit('{"a":1}'), { a: 1 });
    assert.equal(lerDetalhesAudit('texto simples'), 'texto simples');
    assert.equal(lerDetalhesAudit('{quebrado'), '{quebrado');
    assert.equal(lerDetalhesAudit(''), null);
    assert.equal(lerDetalhesAudit(null), null);
    assert.equal(lerDetalhesAudit(undefined), null);
    assert.deepEqual(lerDetalhesAudit({ ja: 'objeto' }), { ja: 'objeto' });
    assert.equal(lerDetalhesAudit('123'), '123'); // só { ou [ é JSON; número/booleano em texto continuam texto
    assert.equal(lerDetalhesAudit('true'), 'true');
    assert.deepEqual(lerDetalhesAudit('  [1,2] '), [1, 2]);
});

test('rota /audit-logs: 200 com logs em JSON e em texto puro misturados (antes: 500)', async () => {
    const fakePrisma = makeMockPrisma({ auditLog: { findMany: async () => LOGS }, vendedor: { findUnique: async () => ({ permissoes: { admin: true } }) } });
    const restauraDb = stubModule(R('config/database.js'), fakePrisma);
    const restauraAuth = stubModule(R('middlewares/authMiddleware.js'), (req, _res, next) => { req.user = { id: 'u1' }; req._perms = { admin: true }; next(); });
    limparCacheContendo(path.join('routes', 'caixa.js'));
    const express = require('express');
    const router = require(R('routes/caixa'));
    const app = express();
    app.use('/api/caixa', router);
    const srv = http.createServer(app);
    await new Promise((r) => srv.listen(0, r));
    try {
        const resp = await fetch(`http://127.0.0.1:${srv.address().port}/api/caixa/audit-logs`);
        assert.equal(resp.status, 200);
        const j = await resp.json();
        assert.equal(j.length, 6);
        assert.deepEqual(j[0].detalhes, { vendedor: 'Ana', data: '2026-12-01' }, 'JSON continua objeto (a tela lê detalhes.vendedor)');
        assert.equal(j[1].detalhes, 'CNPJ sem inscrição estadual não emite nota: LIGADO → desligado');
        assert.equal(j[2].detalhes, 'IE gravada pela revisão: 255372744');
        assert.equal(j[3].detalhes, null);
        assert.equal(j[4].detalhes, null);
        assert.equal(j[5].detalhes, '{quebrado');
    } finally {
        await new Promise((r) => srv.close(r));
        restauraDb(); restauraAuth();
        limparCacheContendo(path.join('routes', 'caixa.js'));
    }
});
