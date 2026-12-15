// Caixa: finalização em lote de "clientes da rota sem atendimento" (CaixaAtendimentoFinalizado).
// Cobre o serviço (regra) e as rotas (permissão + validação). Prisma em memória — nunca toca banco real.
//   - idempotência (repetir não duplica)
//   - cliente que JÁ tem atendimento/pedido/entrega é ignorado
//   - cliente fora da rota é ignorado
//   - data futura / formato inválido recusados
//   - motivo OUTRO sem observação recusado
//   - finalizado sai de clientesNaoAtendidos e entra no campo novo; desfazer devolve à lista
//   - rota exige Pode_Editar_Caixa (admin ou editor)
const test = require('node:test');
const { mock } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-jwt-0123456789abcdef';

const { stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const { startTestServer } = require('./helpers/httpServer');

const DATABASE = path.join(__dirname, '../config/database.js');
const ROTA_HIST = path.join(__dirname, '../services/rotaHistoricaService.js');
const R = (rel) => path.join(__dirname, '..', rel);
const CACHE = [
    'routes/caixa.js', 'services/caixaAtendimentoService.js', 'services/atendimentoService.js', 'services/clienteInsightService.js', 'services/caixaConferenciaService.js',
    'services/caixaConferenciaWorker.js', 'services/vendedorCaixa.js', 'config/caixaConferenciaConfig.js',
    'middlewares/authMiddleware.js',
];

const DATA = '2026-11-18'; // quarta-feira, passada (caminho "retroativo")
const VEND = 'ven-rota';
const ROTA = [
    { clienteId: 'c1', clienteNome: 'Mercado Um', diaVenda: 'QUA' },
    { clienteId: 'c2', clienteNome: 'Padaria Dois', diaVenda: 'QUA' },
    { clienteId: 'c3', clienteNome: 'Bar Tres', diaVenda: 'QUA' },
    { clienteId: 'c4', clienteNome: 'Lanchonete Quatro', diaVenda: 'QUA' },
];

const ADMIN = { id: 'admin1', nome: 'Dono', ativo: true, acessoExterno: false, permissoes: { admin: true } };
const EDITOR = { id: 'edit1', nome: 'Josi', ativo: true, acessoExterno: false, permissoes: { Pode_Editar_Caixa: true } };
const SO_ACESSA = { id: 'acessa1', nome: 'Jociel', ativo: true, acessoExterno: false, permissoes: { Pode_Acessar_Caixa: true } };
const ELENCO = [ADMIN, EDITOR, SO_ACESSA];

/** Prisma em memória: guarda as finalizações; o resto vem do cenário. */
function criarPrisma({ atendidosNoDia = [], pedidosNoDia = [], entregueNoDia = [], clientesCadastro = [],
    atendidosPorOutroUsuario = [], pausados = [] } = {}) {
    const linhas = [];
    const audits = [];
    const consultasAtendimento = [];
    const consultasCliente = [];
    let seq = 0;
    const vazio = { findMany: async () => [], findUnique: async () => null, findFirst: async () => null, count: async () => 0 };
    const modelos = {
        vendedor: {
            findUnique: async ({ where, select }) => {
                const v = ELENCO.find(x => x.id === where.id);
                if (!v) return null;
                if (!select) return { ...v };
                const o = {};
                for (const k of Object.keys(select)) if (select[k] === true) o[k] = v[k];
                return o;
            },
        },
        appConfig: { findUnique: async () => null, upsert: async () => ({}) },
        atendimento: {
            // consulta da ROTA (clienteId in [...]) = atendimento de QUALQUER usuário (+compensação);
            // consulta do contexto (OR vendedor/entregue) = só o que o vendedor/caixa já enxergava.
            findMany: async ({ where }) => {
                consultasAtendimento.push(where);
                if (where.clienteId?.in) {
                    if (where.criadoEm?.gte && where.criadoEm?.lte) {
                        return atendidosPorOutroUsuario.filter(id => where.clienteId.in.includes(id)).map(clienteId => ({ clienteId }));
                    }
                    return [];
                }
                return atendidosNoDia.map(clienteId => ({ clienteId }));
            },
            count: async () => 0, // clienteEstaPendenteRota
        },
        pedido: {
            count: async () => 0, // clienteEstaPendenteRota
            findMany: async ({ where }) => {
                if (where.vendedorId) return pedidosNoDia.map(clienteId => ({ clienteId }));   // pedidos do vendedor no dia
                return entregueNoDia.map(clienteId => ({ clienteId }));                         // entregas do caixa
            },
        },
        cliente: {
            // clienteEstaPendenteRota: o cliente existe, é do vendedor, está na rota (SEG) e não pausado
            findFirst: async ({ where }) => (pausados.includes(where.UUID) ? null
                : { Dia_de_venda: 'SEG' }),
            findMany: async ({ where }) => {
                consultasCliente.push(where);
                // FILTRO_NAO_PAUSADO (OR) → só os que NÃO estão pausados; senão busca de nomes
                if (where.Dia_de_venda) { // trava de rota: clientes do vendedor com dia de venda
                    return ROTA.filter(c => !pausados.includes(c.clienteId))
                        .map(c => ({ UUID: c.clienteId, Nome: c.clienteNome, NomeFantasia: c.clienteNome, Dia_de_venda: 'SEG' }));
                }
                if (where.OR) return where.UUID.in.filter(id => !pausados.includes(id)).map(UUID => ({ UUID }));
                return clientesCadastro.filter(c => where.UUID.in.includes(c.UUID));
            },
        },
        caixaDiario: { ...vazio },
        auditLog: { create: async ({ data }) => { audits.push(data); return data; } },
        caixaAtendimentoFinalizado: {
            findMany: async ({ where }) => linhas.filter(l => l.vendedorId === where.vendedorId && l.dataReferencia === where.dataReferencia
                && (!where.clienteId?.in || where.clienteId.in.includes(l.clienteId))),
            findUnique: async ({ where }) => {
                const k = where.vendedorId_clienteId_dataReferencia;
                return linhas.find(l => l.vendedorId === k.vendedorId && l.clienteId === k.clienteId && l.dataReferencia === k.dataReferencia) || null;
            },
            createMany: async ({ data, skipDuplicates }) => {
                let count = 0;
                for (const d of data) {
                    const ja = linhas.find(l => l.vendedorId === d.vendedorId && l.clienteId === d.clienteId && l.dataReferencia === d.dataReferencia);
                    if (ja) { if (!skipDuplicates) throw new Error('unique'); continue; }
                    linhas.push({ id: `f${++seq}`, createdAt: new Date(), ...d });
                    count++;
                }
                return { count };
            },
            deleteMany: async ({ where }) => {
                const antes = linhas.length;
                for (let i = linhas.length - 1; i >= 0; i--) if (linhas[i].id === where.id) linhas.splice(i, 1);
                return { count: antes - linhas.length };
            },
        },
    };
    const prisma = new Proxy(modelos, {
        get(alvo, nome) {
            if (nome === 'then') return undefined;
            if (nome in alvo) return alvo[nome];
            return vazio;
        },
    });
    return { prisma, linhas, audits, consultasAtendimento, consultasCliente };
}

function carregar(prisma, rota = ROTA) {
    const restaurar = stubModule(DATABASE, prisma);
    const restaurarRota = stubModule(ROTA_HIST, { clientesDaRotaNoDia: async () => rota });
    limparCacheContendo(...CACHE.map(R));
    const servico = require(R('services/caixaAtendimentoService.js'));
    restaurar();
    restaurarRota();
    return servico;
}

const USUARIO = { id: 'edit1', nome: 'Josi' };
const finalizar = (svc, extra = {}) => svc.finalizar({
    vendedorId: VEND, data: DATA, clienteIds: ['c1'], motivo: 'NAO_ATENDEU', usuario: USUARIO, ...extra,
});

test('finalizar grava, é idempotente e some da lista de pendentes', async () => {
    const { prisma, linhas, audits } = criarPrisma();
    const svc = carregar(prisma);

    const r1 = await finalizar(svc, { clienteIds: ['c1', 'c2'], observacao: '  não passou lá ' });
    assert.deepEqual({ ok: r1.ok, finalizados: r1.finalizados, jaFinalizados: r1.jaFinalizados, ignorados: r1.ignorados },
        { ok: true, finalizados: 2, jaFinalizados: 0, ignorados: [] });
    assert.equal(linhas.length, 2);
    assert.equal(linhas[0].observacao, 'não passou lá', 'observação sai aparada');
    assert.equal(audits.length, 1);
    assert.equal(audits[0].acao, 'CAIXA_ATENDIMENTO_FINALIZADO');

    // mesma chamada de novo: nada novo, nada duplicado
    const r2 = await finalizar(svc, { clienteIds: ['c1', 'c2'] });
    assert.equal(r2.finalizados, 0);
    assert.equal(r2.jaFinalizados, 2);
    assert.equal(linhas.length, 2, 'não duplicou');
    assert.equal(audits.length, 1, 'sem nada novo, sem auditoria nova');

    // lista de pendentes: c1/c2 saíram; campo novo traz os dois com rótulo
    const calc = await svc.calcularClientesNaoAtendidos({ vendedorId: VEND, data: DATA });
    assert.deepEqual(calc.clientesNaoAtendidos.map(c => c.clienteId), ['c3', 'c4']);
    assert.deepEqual(calc.finalizadosSemAtendimento.map(f => f.clienteId).sort(), ['c1', 'c2']);
    const f1 = calc.finalizadosSemAtendimento.find(f => f.clienteId === 'c1');
    assert.equal(f1.motivoLabel, 'Vendedor não atendeu');
    assert.equal(f1.clienteNome, 'Mercado Um');
    assert.equal(f1.finalizadoPorNome, 'Josi');
    assert.deepEqual(Object.keys(f1).sort(),
        ['clienteId', 'clienteNome', 'criadoEm', 'finalizadoPorNome', 'id', 'motivo', 'motivoLabel', 'observacao']);
});

test('cliente que já tem atendimento, pedido ou entrega no dia é IGNORADO', async () => {
    const { prisma, linhas } = criarPrisma({ atendidosNoDia: ['c1'], pedidosNoDia: ['c2'], entregueNoDia: ['c3'] });
    const svc = carregar(prisma);
    const r = await finalizar(svc, { clienteIds: ['c1', 'c2', 'c3', 'c4'] });
    assert.equal(r.finalizados, 1, 'só o c4 estava pendente');
    assert.deepEqual(r.ignorados.map(i => i.clienteId).sort(), ['c1', 'c2', 'c3']);
    assert.ok(r.ignorados.every(i => i.codigo === 'JA_ATENDIDO' && i.razao && i.clienteNome));
    assert.deepEqual(linhas.map(l => l.clienteId), ['c4']);
});

test('cliente FORA da rota do vendedor naquele dia é IGNORADO (não grava)', async () => {
    const { prisma, linhas } = criarPrisma({ clientesCadastro: [{ UUID: 'x9', NomeFantasia: 'Fora da Rota', Nome: 'X' }] });
    const svc = carregar(prisma);
    const r = await finalizar(svc, { clienteIds: ['x9', 'inexistente', 'c1'] });
    assert.equal(r.finalizados, 1);
    const porId = Object.fromEntries(r.ignorados.map(i => [i.clienteId, i]));
    assert.equal(porId.x9.codigo, 'FORA_DA_ROTA');
    assert.equal(porId.x9.clienteNome, 'Fora da Rota');
    assert.equal(porId.inexistente.codigo, 'FORA_DA_ROTA');
    assert.deepEqual(linhas.map(l => l.clienteId), ['c1']);
});

test('data futura, data inexistente/mal formada e motivo inválido são recusados (400)', async () => {
    const { prisma, linhas } = criarPrisma();
    const svc = carregar(prisma);
    const futuro = new Date(); futuro.setDate(futuro.getDate() + 3);
    const dataFutura = `${futuro.getFullYear()}-${String(futuro.getMonth() + 1).padStart(2, '0')}-${String(futuro.getDate()).padStart(2, '0')}`;
    for (const data of [dataFutura, '2026-02-31', '18/11/2026', '', undefined, 20261118]) {
        await assert.rejects(finalizar(svc, { data }), (e) => e.status === 400, `data ${String(data)}`);
    }
    await assert.rejects(finalizar(svc, { motivo: 'QUALQUER' }), (e) => e.status === 400);
    await assert.rejects(finalizar(svc, { motivo: undefined }), (e) => e.status === 400);
    await assert.rejects(finalizar(svc, { motivo: 'toString' }), (e) => e.status === 400, 'chave herdada do Object não vale');
    assert.equal(linhas.length, 0);
});

test('motivo OUTRO exige observação; os demais não', async () => {
    const { prisma, linhas } = criarPrisma();
    const svc = carregar(prisma);
    await assert.rejects(finalizar(svc, { motivo: 'OUTRO' }), (e) => e.status === 400 && /observa/i.test(e.message));
    await assert.rejects(finalizar(svc, { motivo: 'OUTRO', observacao: '   ' }), (e) => e.status === 400);
    assert.equal(linhas.length, 0);
    const ok = await finalizar(svc, { motivo: 'OUTRO', observacao: 'cliente mudou de endereço' });
    assert.equal(ok.finalizados, 1);
    const ok2 = await finalizar(svc, { clienteIds: ['c2'], motivo: 'ROTA_NAO_RODOU' });
    assert.equal(ok2.finalizados, 1);
});

test('lista de clientes: vazia, inválida ou com mais de 200 é recusada', async () => {
    const { prisma } = criarPrisma();
    const svc = carregar(prisma);
    await assert.rejects(finalizar(svc, { clienteIds: [] }), (e) => e.status === 400);
    await assert.rejects(finalizar(svc, { clienteIds: 'c1' }), (e) => e.status === 400);
    await assert.rejects(finalizar(svc, { clienteIds: [123] }), (e) => e.status === 400);
    await assert.rejects(finalizar(svc, { clienteIds: Array.from({ length: 201 }, (_, i) => `id${i}`) }), (e) => e.status === 400);
});

test('desfazer: devolve o cliente à lista de pendentes; sem registro dá 404; audita', async () => {
    const { prisma, linhas, audits } = criarPrisma();
    const svc = carregar(prisma);
    await finalizar(svc, { clienteIds: ['c1'] });
    assert.deepEqual(await svc.desfazer({ vendedorId: VEND, data: DATA, clienteId: 'c1', usuario: USUARIO }), { ok: true });
    assert.equal(linhas.length, 0);
    assert.deepEqual(audits.map(a => a.acao), ['CAIXA_ATENDIMENTO_FINALIZADO', 'CAIXA_ATENDIMENTO_FINALIZACAO_DESFEITA']);
    const calc = await svc.calcularClientesNaoAtendidos({ vendedorId: VEND, data: DATA });
    assert.equal(calc.clientesNaoAtendidos.length, 4);
    await assert.rejects(svc.desfazer({ vendedorId: VEND, data: DATA, clienteId: 'c1', usuario: USUARIO }), (e) => e.status === 404);
});

test('finalização de OUTRO dia ou OUTRO vendedor não vaza', async () => {
    const { prisma } = criarPrisma();
    const svc = carregar(prisma);
    await finalizar(svc, { clienteIds: ['c1'] });
    const outroDia = await svc.calcularClientesNaoAtendidos({ vendedorId: VEND, data: '2026-11-17' });
    assert.equal(outroDia.clientesNaoAtendidos.length, 4);
    const outroVend = await svc.calcularClientesNaoAtendidos({ vendedorId: 'outro', data: DATA });
    assert.equal(outroVend.clientesNaoAtendidos.length, 4);
});

// ── Rotas HTTP: permissão + validação ────────────────────────────────────
test('rotas: só Pode_Editar_Caixa/admin finalizam e desfazem; quem só acessa leva 403', async () => {
    const { prisma, linhas } = criarPrisma();
    const restaurar = stubModule(DATABASE, prisma);
    const restaurarRota = stubModule(ROTA_HIST, { clientesDaRotaNoDia: async () => ROTA });
    limparCacheContendo(...CACHE.map(R));
    const router = require(R('routes/caixa.js'));
    restaurar();
    restaurarRota();

    const app = express();
    app.use(express.json());
    app.use('/api/caixa', router);
    app.use((err, _q, res, _n) => { console.error(err); res.status(500).json({ error: 'erro de teste' }); });
    const srv = await startTestServer(app);
    const H = (u) => ({ Authorization: `Bearer ${jwt.sign({ id: u.id }, process.env.JWT_SECRET)}` });
    const corpo = { vendedorId: VEND, data: DATA, clienteIds: ['c1', 'c2'], motivo: 'NAO_FOI_ATRAS' };
    try {
        const sem = await srv.request('POST', '/api/caixa/atendimentos-finalizar', { headers: H(SO_ACESSA), body: corpo });
        assert.equal(sem.status, 403);
        const semDesfazer = await srv.request('POST', '/api/caixa/atendimentos-finalizar/desfazer', { headers: H(SO_ACESSA), body: { vendedorId: VEND, data: DATA, clienteId: 'c1' } });
        assert.equal(semDesfazer.status, 403);
        assert.equal(linhas.length, 0, '403 não grava nada');

        const ok = await srv.request('POST', '/api/caixa/atendimentos-finalizar', { headers: H(EDITOR), body: corpo });
        assert.equal(ok.status, 200);
        assert.deepEqual(ok.body, { ok: true, finalizados: 2, jaFinalizados: 0, ignorados: [] });

        const repete = await srv.request('POST', '/api/caixa/atendimentos-finalizar', { headers: H(ADMIN), body: corpo });
        assert.equal(repete.status, 200);
        assert.deepEqual(repete.body, { ok: true, finalizados: 0, jaFinalizados: 2, ignorados: [] });
        assert.equal(linhas.length, 2);

        const outroSemObs = await srv.request('POST', '/api/caixa/atendimentos-finalizar', { headers: H(ADMIN), body: { ...corpo, motivo: 'OUTRO' } });
        assert.equal(outroSemObs.status, 400);
        const futura = await srv.request('POST', '/api/caixa/atendimentos-finalizar', { headers: H(ADMIN), body: { ...corpo, data: '2099-01-01' } });
        assert.equal(futura.status, 400);

        const des = await srv.request('POST', '/api/caixa/atendimentos-finalizar/desfazer', { headers: H(EDITOR), body: { vendedorId: VEND, data: DATA, clienteId: 'c1' } });
        assert.equal(des.status, 200);
        assert.deepEqual(des.body, { ok: true });
        const des404 = await srv.request('POST', '/api/caixa/atendimentos-finalizar/desfazer', { headers: H(EDITOR), body: { vendedorId: VEND, data: DATA, clienteId: 'c1' } });
        assert.equal(des404.status, 404);
        assert.ok(des404.body.error);
    } finally {
        await srv.close();
    }
});


// ── Rodada 2 — A: a finalização do caixa LIBERA a trava de Pendências de Rota ─────────────────
// "Hoje" fixado em terça 15/12/2026 12:00 (Brasília) → a trava cobra a segunda 14/12 (SEG).
const AGORA_TRAVA = new Date('2026-12-15T15:00:00.000Z');
const DIA_TRAVA = '2026-12-14';
function comRelogio(fn) {
    return async () => {
        mock.timers.enable({ apis: ['Date'], now: AGORA_TRAVA });
        try { await fn(); } finally { mock.timers.reset(); }
    };
}
function carregarComTrava(prisma) {
        const restaurar = stubModule(DATABASE, prisma);
    const restaurarRota = stubModule(ROTA_HIST, { clientesDaRotaNoDia: async () => ROTA });
    limparCacheContendo(...CACHE.map(R));
    const caixa = require(R('services/caixaAtendimentoService.js'));
    const trava = require(R('services/atendimentoService.js'));
    restaurar();
    restaurarRota();
    return { caixa, trava };
}
const idsDaTrava = (r) => (r.diaPendente?.clientes || []).map(c => c.UUID).sort();

test('A: cliente finalizado pelo caixa SAI da pendência de rota; desfazer devolve', comRelogio(async () => {
    const { prisma } = criarPrisma();
    const { caixa, trava } = carregarComTrava(prisma);
    const fin = (clienteIds) => caixa.finalizar({ vendedorId: VEND, data: DIA_TRAVA, clienteIds, motivo: 'NAO_ATENDEU', usuario: USUARIO });

    const antes = await trava.buscarPendenciasRota(VEND);
    assert.equal(antes.pendente, true);
    assert.equal(antes.diaPendente.data, DIA_TRAVA);
    assert.deepEqual(idsDaTrava(antes), ['c1', 'c2', 'c3', 'c4']);

    assert.equal((await fin(['c1', 'c2'])).finalizados, 2);
    const meio = await trava.buscarPendenciasRota(VEND);
    assert.deepEqual(idsDaTrava(meio), ['c3', 'c4']);
    assert.equal(meio.diaPendente.pendentes, 2);
    assert.equal(meio.diaPendente.totalClientes, 4, 'a rota do dia continua com 4 clientes');
    assert.equal(await trava.clienteEstaPendenteRota(VEND, 'c1'), false, 'justificativa deixa de ser exigida para o finalizado');
    assert.equal(await trava.clienteEstaPendenteRota(VEND, 'c3'), true);

    assert.equal((await fin(['c3', 'c4'])).finalizados, 2);
    assert.deepEqual(await trava.buscarPendenciasRota(VEND), { pendente: false }, 'todos finalizados: trava totalmente liberada');

    await caixa.desfazer({ vendedorId: VEND, data: DIA_TRAVA, clienteId: 'c1', usuario: USUARIO });
    const volta = await trava.buscarPendenciasRota(VEND);
    assert.equal(volta.pendente, true);
    assert.deepEqual(idsDaTrava(volta), ['c1'], 'desfeito volta a ser pendência');
    assert.equal(await trava.clienteEstaPendenteRota(VEND, 'c1'), true);
}));

test('A: finalização de OUTRO dia ou de OUTRO vendedor não libera a trava', comRelogio(async () => {
    const { prisma } = criarPrisma();
    const { caixa, trava } = carregarComTrava(prisma);
    await caixa.finalizar({ vendedorId: VEND, data: '2026-12-11', clienteIds: ['c1'], motivo: 'NAO_ATENDEU', usuario: USUARIO });
    await caixa.finalizar({ vendedorId: 'outro-vend', data: DIA_TRAVA, clienteIds: ['c2'], motivo: 'NAO_ATENDEU', usuario: USUARIO });
    assert.deepEqual(idsDaTrava(await trava.buscarPendenciasRota(VEND)), ['c1', 'c2', 'c3', 'c4']);
}));

// ── Rodada 2 — B: contagem do Caixa alinhada à da trava ───────────────────────────────────────
test('B1: atendimento de QUALQUER usuário no dia conta como atendido (FINANCEIRO continua de fora)', async () => {
    const { prisma, consultasAtendimento } = criarPrisma({ atendidosPorOutroUsuario: ['c1', 'c3'] });
    const svc = carregar(prisma);
    const calc = await svc.calcularClientesNaoAtendidos({ vendedorId: VEND, data: DATA });
    assert.deepEqual(calc.clientesNaoAtendidos.map(c => c.clienteId), ['c2', 'c4']);
    const consulta = consultasAtendimento.find(w => w.clienteId?.in);
    assert.ok(consulta, 'consulta por cliente da rota (sem filtrar vendedor)');
    assert.equal(consulta.idVendedor, undefined, 'não filtra por vendedor');
    assert.equal(consulta.OR, undefined);
    assert.deepEqual(consulta.tipo, { not: 'FINANCEIRO' });
    assert.ok(consulta.criadoEm.gte && consulta.criadoEm.lte, 'janela do dia até o fim da compensação');
});

test('B1: finalizar não grava cliente já atendido por outro usuário (JA_ATENDIDO)', async () => {
    const { prisma, linhas } = criarPrisma({ atendidosPorOutroUsuario: ['c1'] });
    const svc = carregar(prisma);
    const r = await finalizar(svc, { clienteIds: ['c1', 'c2'] });
    assert.equal(r.finalizados, 1);
    assert.deepEqual(r.ignorados.map(i => [i.clienteId, i.codigo]), [['c1', 'JA_ATENDIDO']]);
    assert.deepEqual(linhas.map(l => l.clienteId), ['c2']);
});

test('B2: cliente com visitas pausadas NÃO é cobrado (mesmo critério FILTRO_NAO_PAUSADO da trava)', async () => {
    const { prisma, consultasCliente, linhas } = criarPrisma({ pausados: ['c2'] });
    const svc = carregar(prisma);
    const calc = await svc.calcularClientesNaoAtendidos({ vendedorId: VEND, data: DATA });
    assert.deepEqual(calc.clientesNaoAtendidos.map(c => c.clienteId), ['c1', 'c3', 'c4']);
    assert.deepEqual(calc.clientesDoDia.map(c => c.clienteId), ['c1', 'c3', 'c4']);
    const q = consultasCliente.find(w => w.OR);
    assert.deepEqual(q.OR[0], { pausa: { is: null } }, 'usa o FILTRO_NAO_PAUSADO do atendimentoService');
    assert.deepEqual(q.OR[1].pausa.is.pausadoAte.lte instanceof Date, true, 'pausa já vencida volta a ser cobrada');
    // pausado não é "finalizável": recusa em vez de gravar
    const r = await finalizar(svc, { clienteIds: ['c2', 'c1'] });
    assert.equal(r.finalizados, 1);
    assert.equal(r.ignorados[0].clienteId, 'c2');
    assert.deepEqual(linhas.map(l => l.clienteId), ['c1']);
});

test('B: o que já contava continua contando (vendedor, pedido, entrega) e finalizado continua fora', async () => {
    const { prisma } = criarPrisma({ atendidosNoDia: ['c1'], pedidosNoDia: ['c2'], entregueNoDia: ['c3'] });
    const svc = carregar(prisma);
    const calc = await svc.calcularClientesNaoAtendidos({ vendedorId: VEND, data: DATA });
    assert.deepEqual(calc.clientesNaoAtendidos.map(c => c.clienteId), ['c4']);
});
