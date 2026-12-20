// Revisão de clientes CNPJ sem inscrição estadual (`revisaoIeClientesService`): consulta que só sugere, gravação
// CONDICIONAL (corrida entre dois administradores), UF nula e IE diferente/não habilitada.
// Prisma e SEFAZ SIMULADOS (banco em memória) — nada toca o banco nem a rede.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const R = (rel) => path.join(__dirname, '..', rel);
const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');

// ── banco em memória ──
const db = { clientes: new Map(), fiscal: new Map(), audit: [], indicador: [], hookAntesDeGravar: null };
function cliente(uuid, extra = {}) {
    const c = { UUID: uuid, Nome: `Cliente ${uuid}`, Documento: '11222333000181', End_Estado: 'SC', Ativo: true, Indicador_Inscricao_Estadual: null, ...extra };
    db.clientes.set(uuid, c);
    return c;
}
const fakePrisma = makeMockPrisma({
    cliente: {
        findUnique: async ({ where }) => {
            const c = db.clientes.get(where.UUID);
            if (!c) return null;
            const f = db.fiscal.get(c.UUID);
            return { ...c, fiscal: f ? { inscricaoEstadual: f.inscricaoEstadual } : null };
        },
        update: async ({ where, data }) => { db.indicador.push([where.UUID, data.Indicador_Inscricao_Estadual]); Object.assign(db.clientes.get(where.UUID), data); return {}; },
    },
    clienteFiscal: {
        findUnique: async ({ where }) => db.fiscal.get(where.clienteUuid) || null,
        // compare-and-swap: só atualiza se o valor atual bate EXATAMENTE com o do filtro (null ou texto)
        updateMany: async ({ where, data }) => {
            if (db.hookAntesDeGravar) { const h = db.hookAntesDeGravar; db.hookAntesDeGravar = null; h(); }
            const f = db.fiscal.get(where.clienteUuid);
            if (!f || f.inscricaoEstadual !== where.inscricaoEstadual) return { count: 0 };
            f.inscricaoEstadual = data.inscricaoEstadual;
            return { count: 1 };
        },
        create: async ({ data }) => {
            if (db.hookAntesDeGravar) { const h = db.hookAntesDeGravar; db.hookAntesDeGravar = null; h(); }
            if (db.fiscal.has(data.clienteUuid)) { const e = new Error('Unique constraint'); e.code = 'P2002'; throw e; }
            db.fiscal.set(data.clienteUuid, { inscricaoEstadual: data.inscricaoEstadual });
            return data;
        },
    },
    auditLog: { create: async ({ data }) => { db.audit.push(data); return data; } },
});
const restaurar = stubModule(R('config/database.js'), fakePrisma);
limparCacheContendo(R('services/revisaoIeClientesService.js'));
const svc = require(R('services/revisaoIeClientesService'));
test.after(() => { restaurar(); limparCacheContendo(R('services/revisaoIeClientesService.js')); });

let chamadasSefaz = [];
const sefaz = (resposta) => svc._injetarConsultor(async (cnpj, uf) => { chamadasSefaz.push([cnpj, uf]); return typeof resposta === 'function' ? resposta(cnpj, uf) : resposta; });
const HABILITADA = { ok: true, ie: '255372744', situacaoIe: 'HABILITADO', razaoSocial: 'EMPRESA TESTE' };
function zerar() { db.clientes.clear(); db.fiscal.clear(); db.audit.length = 0; db.indicador.length = 0; db.hookAntesDeGravar = null; chamadasSefaz = []; }
const U = { id: 'u1', nome: 'Admin Teste' };
const erroDe = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };

// ── consultar ──
test('consultar: SUGERE a IE habilitada e NÃO grava nada', async () => {
    zerar(); cliente('c1'); db.fiscal.set('c1', { inscricaoEstadual: null }); sefaz(HABILITADA);
    const r = await svc.consultar('c1');
    assert.equal(r.consultaOk, true);
    assert.equal(r.sugestao.ie, '255372744');
    assert.equal(r.podeGravar, true);
    assert.equal(r.gravou, false);
    assert.deepEqual(chamadasSefaz, [['11222333000181', 'SC']]);
    assert.equal(db.fiscal.get('c1').inscricaoEstadual, null, 'a consulta nunca grava');
});

test('consultar: cliente SEM UF → consultaOk false, motivo "cliente sem UF no cadastro", SEFAZ nem é chamada (não assume SC)', async () => {
    for (const uf of [null, '', '  ', 'S', 'SCC']) {
        zerar(); cliente('c1', { End_Estado: uf }); sefaz(HABILITADA);
        const r = await svc.consultar('c1');
        assert.equal(r.consultaOk, false, `UF ${JSON.stringify(uf)}`);
        assert.equal(r.sugestao.motivo, 'cliente sem UF no cadastro');
        assert.equal(r.sugestao.ie, null);
        assert.equal(r.podeGravar, false);
        assert.equal(r.uf, null);
        assert.equal(chamadasSefaz.length, 0, 'não consultou SEFAZ nenhuma');
    }
});

test('consultar: UF em minúsculo/com espaço é normalizada (" sc " → SC)', async () => {
    zerar(); cliente('c1', { End_Estado: ' sc ' }); sefaz(HABILITADA);
    const r = await svc.consultar('c1');
    assert.equal(r.consultaOk, true);
    assert.equal(r.uf, 'SC');
    assert.deepEqual(chamadasSefaz[0], ['11222333000181', 'SC']);
});

test('consultar: IE existe mas NÃO habilitada → podeGravar false', async () => {
    zerar(); cliente('c1'); sefaz({ ok: true, ie: '255372744', situacaoIe: 'NAO_HABILITADO' });
    const r = await svc.consultar('c1');
    assert.equal(r.podeGravar, false);
    assert.equal(r.sugestao.situacao, 'NAO_HABILITADO');
});

// ── gravar ──
test('gravar SEFAZ: IE habilitada e igual → grava (sem linha fiscal prévia: cria), indicador vira CONTRIBUINTE, AuditLog', async () => {
    zerar(); cliente('c1'); sefaz(HABILITADA);
    const r = await svc.gravar('c1', { ie: '255.372.744' }, U);
    assert.equal(r.ok, true);
    assert.equal(r.inscricaoEstadual, '255372744');
    assert.equal(db.fiscal.get('c1').inscricaoEstadual, '255372744');
    assert.deepEqual(db.indicador, [['c1', 'CONTRIBUINTE']]);
    assert.equal(db.audit.length, 1);
    assert.equal(db.audit[0].acao, 'REVISAO_IE_CLIENTE');
});

test('gravar SEFAZ: grava em linha fiscal existente com IE null OU vazia ("")', async () => {
    for (const vazio of [null, '']) {
        zerar(); cliente('c1'); db.fiscal.set('c1', { inscricaoEstadual: vazio }); sefaz(HABILITADA);
        const r = await svc.gravar('c1', { ie: '255372744' }, U);
        assert.equal(r.ok, true, `vazio=${JSON.stringify(vazio)}`);
        assert.equal(db.fiscal.get('c1').inscricaoEstadual, '255372744');
    }
});

test('gravar: CORRIDA — outro admin grava durante a consulta à SEFAZ → 409 com mensagem clara e a IE dele fica intacta', async () => {
    zerar(); cliente('c1'); db.fiscal.set('c1', { inscricaoEstadual: null }); sefaz(HABILITADA);
    db.hookAntesDeGravar = () => { db.fiscal.get('c1').inscricaoEstadual = '999888777'; }; // o outro admin chegou antes
    const e = await erroDe(() => svc.gravar('c1', { ie: '255372744' }, U));
    assert.ok(e instanceof svc.ErroRevisaoIe);
    assert.equal(e.status, 409);
    assert.match(e.message, /Outra pessoa acabou de gravar a inscrição estadual deste cliente \(999888777\)/);
    assert.match(e.message, /Nada foi alterado/);
    assert.equal(db.fiscal.get('c1').inscricaoEstadual, '999888777', 'não sobrescreveu');
    assert.equal(db.audit.length, 0);
    assert.equal(db.indicador.length, 0);
});

test('gravar: CORRIDA na criação da linha fiscal (P2002) → 409, não 500', async () => {
    zerar(); cliente('c1'); sefaz(HABILITADA); // cliente sem linha fiscal
    db.hookAntesDeGravar = () => { db.fiscal.set('c1', { inscricaoEstadual: '123456789' }); };
    const e = await erroDe(() => svc.gravar('c1', { ie: '255372744' }, U));
    assert.equal(e.status, 409);
    assert.match(e.message, /Outra pessoa acabou de gravar.*123456789/);
    assert.equal(db.fiscal.get('c1').inscricaoEstadual, '123456789');
});

test('gravar: cliente que JÁ tem IE antes de começar → 409 sem nem consultar a SEFAZ', async () => {
    zerar(); cliente('c1'); db.fiscal.set('c1', { inscricaoEstadual: '111222333' }); sefaz(HABILITADA);
    const e = await erroDe(() => svc.gravar('c1', { ie: '255372744' }, U));
    assert.equal(e.status, 409);
    assert.match(e.message, /já tem inscrição estadual gravada \(111222333\)/);
    assert.equal(chamadasSefaz.length, 0);
});

test('gravar SEFAZ: IE DIFERENTE da que a SEFAZ devolve → 409 e nada gravado', async () => {
    zerar(); cliente('c1'); sefaz(HABILITADA);
    const e = await erroDe(() => svc.gravar('c1', { ie: '111111111' }, U));
    assert.equal(e.status, 409);
    assert.match(e.message, /SEFAZ não confirma esta IE.*255372744/);
    assert.equal(db.fiscal.has('c1'), false);
});

test('gravar SEFAZ: IE existe mas NÃO habilitada → 409 e nada gravado', async () => {
    zerar(); cliente('c1'); sefaz({ ok: true, ie: '255372744', situacaoIe: 'NAO_HABILITADO' });
    const e = await erroDe(() => svc.gravar('c1', { ie: '255372744' }, U));
    assert.equal(e.status, 409);
    assert.match(e.message, /NÃO está habilitada/);
    assert.equal(db.fiscal.has('c1'), false);
});

test('gravar SEFAZ: SEFAZ indisponível → 502 e nada gravado', async () => {
    zerar(); cliente('c1'); sefaz({ ok: false, motivo: 'certificado ausente' });
    const e = await erroDe(() => svc.gravar('c1', { ie: '255372744' }, U));
    assert.equal(e.status, 502);
    assert.equal(db.fiscal.has('c1'), false);
});

test('gravar SEFAZ: cliente SEM UF → 400 "cliente sem UF no cadastro", SEFAZ não é chamada', async () => {
    zerar(); cliente('c1', { End_Estado: null }); sefaz(HABILITADA);
    const e = await erroDe(() => svc.gravar('c1', { ie: '255372744' }, U));
    assert.equal(e.status, 400);
    assert.match(e.message, /cliente sem UF no cadastro/);
    assert.equal(chamadasSefaz.length, 0);
    assert.equal(db.fiscal.has('c1'), false);
});

test('gravar MANUAL com cliente sem UF: continua permitido (só formato, sem SEFAZ)', async () => {
    zerar(); cliente('c1', { End_Estado: null }); sefaz(HABILITADA);
    const r = await svc.gravar('c1', { ie: '123456789', origem: 'MANUAL' }, U);
    assert.equal(r.ok, true);
    assert.equal(r.origem, 'MANUAL');
    assert.equal(db.fiscal.get('c1').inscricaoEstadual, '123456789');
    assert.equal(chamadasSefaz.length, 0);
});

test('gravar: formato inválido (400) e CPF (400); cliente inexistente (404)', async () => {
    zerar(); cliente('c1'); cliente('cpf', { Documento: '12345678909' }); sefaz(HABILITADA);
    assert.equal((await erroDe(() => svc.gravar('c1', { ie: '12' }, U))).status, 400);
    assert.equal((await erroDe(() => svc.gravar('cpf', { ie: '255372744' }, U))).status, 400);
    assert.equal((await erroDe(() => svc.gravar('nao-existe', { ie: '255372744' }, U))).status, 404);
});

test('gravar: falha no AuditLog / no indicador NÃO desfaz a IE já gravada', async () => {
    zerar(); cliente('c1'); sefaz(HABILITADA);
    const log = fakePrisma.auditLog.create;
    // força o log a falhar trocando o método no modelo em memória
    const original = db.audit.push;
    db.audit.push = () => { throw new Error('log fora do ar'); };
    try {
        const r = await svc.gravar('c1', { ie: '255372744' }, U);
        assert.equal(r.ok, true);
        assert.equal(db.fiscal.get('c1').inscricaoEstadual, '255372744');
    } finally { db.audit.push = original; void log; }
});
