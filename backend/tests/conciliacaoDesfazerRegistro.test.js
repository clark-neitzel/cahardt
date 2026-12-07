// E6 — todo "Desfazer" da Conciliação Bancária deixa registro (quem, quando, o que era, o que mexeu).
// Prisma fake em memória (sem rede, sem banco). Cobre os ramos que ANTES não gravavam nada:
// recebimento, ignorada, transferência, grupo (com tarifa) e PARCIAL sem grupo.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-e6-0123456789abcdef';
const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');

const DB_MODULE = path.join(__dirname, '../config/database.js');
const SYNC_MODULE = path.join(__dirname, '../services/contasPagarCaSyncService.js');
const SERVICE = path.join(__dirname, '../services/conciliacaoBancariaService.js');
const U = { id: 'u9', nome: 'Beto' };

function montar({ linhas, grupoItem = null, irmaos = [], tarifa = null, transferencias = 0, auditFalha = false }) {
    const db = { linhas, audit: [], tx: [], grupoApagado: null, opcoes: [] };
    const aplica = (l, data) => Object.assign(l, data);
    const prisma = makeMockPrisma({
        conciliacaoGrupo: { findMany: async () => [], delete: async ({ where }) => { db.grupoApagado = where.id; } },
        conciliacaoGrupoItem: {
            findUnique: async () => grupoItem,
            findMany: async () => irmaos.map((id) => ({ extratoLancamentoId: id }))
        },
        extratoLancamento: {
            findUnique: async ({ where }) => { const l = db.linhas.find((x) => x.id === where.id); return l ? { ...l } : null; },
            findMany: async ({ where }) => db.linhas.filter((l) => where.id.in.includes(l.id)).map((l) => ({ id: l.id, conciliadoPorId: l.conciliadoPorId })),
            updateMany: async ({ where, data }) => {
                const ls = db.linhas.filter((l) => (where.id?.in ? where.id.in.includes(l.id) : l.id === where.id)
                    && (!where.status || (where.status.in ? where.status.in.includes(l.status) : l.status === where.status)));
                ls.forEach((l) => aplica(l, data));
                return { count: ls.length };
            }
        },
        contaPagar: { findFirst: async () => tarifa, update: async ({ data }) => { db.tx.push(['contaPagar', data]); } },
        pagamentoParcelaPagar: { findMany: async () => [], updateMany: async ({ data }) => { db.tx.push(['pag', data]); return { count: 1 }; } },
        parcelaPagar: { updateMany: async ({ data }) => { db.tx.push(['parc', data]); return { count: 1 }; } },
        pagamentoParcela: { findUnique: async () => null }, // recebimento de venda: não é receita avulsa
        transferenciaConta: { deleteMany: async () => ({ count: transferencias }) },
        auditLog: {
            create: async ({ data }) => {
                if (auditFalha) throw new Error('banco lento');
                db.audit.push(data); return data;
            }
        },
        $transaction: async (fn, opts) => { db.opcoes.push(opts); return fn(prisma); }
    });
    const restDb = stubModule(DB_MODULE, prisma);
    const restSync = stubModule(SYNC_MODULE, { METODOS_PAGAMENTO_BAIXA: [], METODOS_BAIXA_VALIDOS: new Set(), recalcularParcelaEConta: async () => null });
    limparCacheContendo('conciliacaoBancariaService', 'categoriaDespesaService');
    const svc = require(SERVICE);
    return { db, svc, restaurar: () => { restDb(); restSync(); limparCacheContendo('conciliacaoBancariaService', 'categoriaDespesaService'); } };
}
const L = (over = {}) => ({
    id: 'l1', tipo: 'CREDITO', status: 'CONCILIADO', valor: 250.75, data: new Date('2026-11-20T12:00:00Z'),
    pagamentoParcelaId: 'pr1', pagamentoParcelaPagarId: null, conciliadoPorId: 'u3', conciliadoEm: new Date(), obs: null, ...over
});
const reg = (db) => {
    const a = db.audit.filter((x) => x.acao === 'CONCILIACAO_DESFEITA');
    assert.equal(a.length, 1, 'deve gravar exatamente 1 registro');
    return { a: a[0], d: JSON.parse(a[0].detalhes) };
};

test('desfazer recebimento: grava quem desfez, a linha, o que era e quem tinha conciliado', async () => {
    const { db, svc, restaurar } = montar({ linhas: [L()] });
    try {
        await svc.desfazer({ lancamentoId: 'l1', user: U });
        assert.equal(db.linhas[0].status, 'PENDENTE');
        const { a, d } = reg(db);
        assert.equal(a.usuarioId, 'u9'); assert.equal(a.usuarioNome, 'Beto'); assert.equal(a.entidadeId, 'l1');
        assert.equal(d.oQueEra, 'recebimento'); assert.equal(d.conciliadoPorId, 'u3');
        assert.equal(d.linha.valor, 250.75); assert.equal(d.linha.tipo, 'CREDITO'); assert.ok(d.linha.data);
        assert.equal(d.pagamentoParcelaId, 'pr1'); assert.equal(d.statusAntes, 'CONCILIADO');
    } finally { restaurar(); }
});

test('desfazer ignorada: grava oQueEra=ignorada', async () => {
    const { db, svc, restaurar } = montar({ linhas: [L({ status: 'IGNORADO', pagamentoParcelaId: null, obs: 'tarifa' })] });
    try {
        await svc.desfazer({ lancamentoId: 'l1', user: U });
        assert.equal(reg(db).d.oQueEra, 'ignorada');
    } finally { restaurar(); }
});

test('desfazer transferência: grava oQueEra=transferencia e que a transferência foi apagada', async () => {
    const { db, svc, restaurar } = montar({ linhas: [L({ status: 'TRANSFERENCIA', pagamentoParcelaId: null })], transferencias: 1 });
    try {
        await svc.desfazer({ lancamentoId: 'l1', user: U });
        const { d } = reg(db);
        assert.equal(d.oQueEra, 'transferencia'); assert.equal(d.transferenciaApagada, true);
    } finally { restaurar(); }
});

test('desfazer grupo com tarifa: grava grupo, linhas, despesa da tarifa cancelada e quem conciliou cada linha', async () => {
    const { db, svc, restaurar } = montar({
        linhas: [L({ id: 'l1', conciliadoPorId: 'u3' }), L({ id: 'l2', conciliadoPorId: 'u4' })],
        grupoItem: { grupoId: 'g1' }, irmaos: ['l1', 'l2'],
        tarifa: { id: 'cp9', parcelas: [{ id: 'pp9' }] }
    });
    try {
        const r = await svc.desfazer({ lancamentoId: 'l1', user: U });
        assert.match(r.message, /despesa da tarifa/);
        assert.equal(db.grupoApagado, 'g1');
        assert.ok(db.tx.some(([k, v]) => k === 'contaPagar' && v.status === 'CANCELADO'));
        const { d } = reg(db);
        assert.equal(d.oQueEra, 'grupo'); assert.equal(d.grupoId, 'g1');
        assert.deepEqual(d.linhasDoGrupo, ['l1', 'l2']);
        assert.equal(d.despesaTarifaCancelada, 'cp9'); assert.deepEqual(d.parcelasTarifaCanceladas, ['pp9']);
        assert.deepEqual(d.conciliadoPorLinhas, [{ id: 'l1', conciliadoPorId: 'u3' }, { id: 'l2', conciliadoPorId: 'u4' }]);
        assert.equal(d.conciliadoPorId, 'u3');
        db.opcoes.forEach((o) => { assert.equal(o.timeout, 20000); assert.equal(o.maxWait, 10000); });
    } finally { restaurar(); }
});

test('desfazer PARCIAL sem grupo: grava oQueEra=parcial', async () => {
    const { db, svc, restaurar } = montar({ linhas: [L({ tipo: 'DEBITO', status: 'PARCIAL', pagamentoParcelaId: null })] });
    try {
        await svc.desfazer({ lancamentoId: 'l1', user: U });
        assert.equal(db.linhas[0].status, 'PENDENTE');
        const { d } = reg(db);
        assert.equal(d.oQueEra, 'parcial'); assert.equal(d.linha.tipo, 'DEBITO');
    } finally { restaurar(); }
});

test('motivo informado vai para o registro', async () => {
    const { db, svc, restaurar } = montar({ linhas: [L()] });
    try {
        await svc.desfazer({ lancamentoId: 'l1', user: U, motivo: 'linha errada' });
        assert.equal(reg(db).d.motivo, 'linha errada');
    } finally { restaurar(); }
});

test('falha ao gravar o registro NÃO desfaz nem derruba o desfazer (todos os ramos)', async () => {
    const casos = [
        { linhas: [L()] },
        { linhas: [L({ status: 'IGNORADO' })] },
        { linhas: [L({ tipo: 'DEBITO', status: 'PARCIAL' })] },
        { linhas: [L()], grupoItem: { grupoId: 'g1' }, irmaos: ['l1'], tarifa: { id: 'cp9', parcelas: [{ id: 'pp9' }] } }
    ];
    for (const c of casos) {
        const { db, svc, restaurar } = montar({ ...c, auditFalha: true });
        const silenciar = console.error; console.error = () => {};
        try {
            const r = await svc.desfazer({ lancamentoId: 'l1', user: U });
            assert.ok(r.message);
            assert.equal(db.linhas[0].status, 'PENDENTE');
            assert.equal(db.audit.length, 0);
        } finally { console.error = silenciar; restaurar(); }
    }
});

test('nada para desfazer (recusa) não grava registro', async () => {
    const { db, svc, restaurar } = montar({ linhas: [L({ status: 'PENDENTE', pagamentoParcelaId: null })] });
    try {
        await assert.rejects(svc.desfazer({ lancamentoId: 'l1', user: U }), /Nada para desfazer/);
        assert.equal(db.audit.length, 0);
    } finally { restaurar(); }
});

test('desfazerInfo: baixa não encontrada traz motivo próprio (não diz que veio do Conta Azul)', async () => {
    const { svc, restaurar } = montar({ linhas: [L({ tipo: 'DEBITO', pagamentoParcelaId: null, pagamentoParcelaPagarId: 'pgX' })] });
    try {
        const i = await svc.desfazerInfo('l1');
        assert.equal(i.regra, 'ESCOLHER');
        assert.deepEqual(i.baixas, []);
        assert.match(i.motivoBloqueio, /não foi encontrada/);
        assert.doesNotMatch(i.motivoBloqueio + i.efeito, /Conta Azul/);
    } finally { restaurar(); }
});
