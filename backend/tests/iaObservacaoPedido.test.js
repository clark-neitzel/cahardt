// Observações no pedido até a entrega: regra única (pedidoObservacaoService), API da Ana
// POST /cliente/pedido/observacao (v1.10.0), leitura só-ANA no objeto de pedido e evento no histórico.
// Prisma simulado em memória (nunca toca o banco). As travas reais (FOR UPDATE) foram provadas por curl no banco local.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET = 'segredo-teste-jwt-0123456789abcdef';
process.env.IA_WHATSAPP_API_KEY = 'chave-teste-ia-whatsapp';

const prisma = require('../config/database');
const iaCliente = require('../services/iaClienteService');
const svc = require('../services/pedidoObservacaoService');
const iaObs = require('../services/iaObservacaoPedidoService');
const historico = require('../services/pedidoHistoricoService');
const iaPedido = require('../services/iaPedidoService');

const codigo = async (p) => { try { await p; return null; } catch (e) { return `${e.status}:${e.codigo}`; } };

const pedidoBase = (o = {}) => ({
    id: 'ped-1', numero: 10, especial: false, bonificacao: false, dataVenda: new Date('2026-12-05T12:00:00Z'),
    cancelado: false, statusEnvio: 'RECEBIDO', situacaoCA: 'FATURADO', statusEntrega: 'PENDENTE', devolucaoFinalizada: false, ...o,
});

// Banco em memória com o pouco que o service usa. `travas` registra a ordem dos FOR UPDATE.
function banco({ pedidos = [pedidoBase()], quadro = {}, congelados = [], kits = [], observacoes = [] } = {}) {
    const estado = { observacoes: [...observacoes], travas: [], seq: 0, opcoes: null };
    const pedidoDe = (o) => o.pedidoId
        || congelados.find((f) => f.id === o.congeladosPedidoId)?.pedidoId
        || kits.find((f) => f.id === o.kitFestaPedidoId)?.pedidoId || null;
    const casa = (o, c) => {
        if (c.pedidoId) return typeof c.pedidoId === 'string' ? o.pedidoId === c.pedidoId : c.pedidoId.in.includes(o.pedidoId);
        if (c.congeladosPedido) {
            const f = congelados.find((x) => x.id === o.congeladosPedidoId);
            return !!f && c.congeladosPedido.is.pedidoId.in.includes(f.pedidoId);
        }
        if (c.kitFestaPedido) {
            const f = kits.find((x) => x.id === o.kitFestaPedidoId);
            return !!f && c.kitFestaPedido.is.pedidoId.in.includes(f.pedidoId);
        }
        for (const k of ['congeladosPedidoId', 'kitFestaPedidoId']) if (c[k]) return typeof c[k] === 'string' ? o[k] === c[k] : c[k].in.includes(o[k]);
        return false;
    };
    const comRelacao = (o) => ({ ...o, congeladosPedido: o.congeladosPedidoId ? { pedidoId: pedidoDe(o) } : null, kitFestaPedido: o.kitFestaPedidoId ? { pedidoId: pedidoDe(o) } : null });
    const fila = (lista) => ({ findUnique: async ({ where }) => lista.find((f) => (where.id ? f.id === where.id : f.numero === where.numero)) || null });
    const db = {
        estado,
        $queryRaw: async (partes, id) => {
            const sql = partes.join('?');
            assert.match(sql, /FOR UPDATE/);
            const tabela = /FROM (\w+)/.exec(sql)[1];
            estado.travas.push(tabela);
            if (tabela === 'pedidos') return pedidos.some((p) => p.id === id) ? [{ id }] : [];
            if (tabela === 'delivery_status') return quadro[id] ? [{ etapa: quadro[id] }] : [];
            const lista = tabela === 'congelados_pedidos' ? congelados : kits;
            const f = lista.find((x) => x.id === id);
            return f ? [{ status: f.status, pedidoId: f.pedidoId || null }] : [];
        },
        pedido: {
            findUnique: async ({ where }) => pedidos.find((p) => p.id === where.id) || null,
            findMany: async ({ where }) => {
                db.estado.wherePedido = where;
                return pedidos.filter((p) => p.clienteId === where.clienteId && (where.id ? p.id === where.id : p.numero === where.numero)
                    && (where.especial === undefined || p.especial === where.especial) && (where.bonificacao === undefined || p.bonificacao === where.bonificacao));
            },
        },
        deliveryStatus: { findMany: async ({ where }) => where.pedidoId.in.filter((i) => quadro[i]).map((i) => ({ pedidoId: i, etapa: quadro[i] })) },
        congeladosPedido: fila(congelados),
        kitFestaPedido: fila(kits),
        pedidoObservacao: {
            findMany: async ({ where }) => estado.observacoes
                .filter((o) => (!where.origem || o.origem === where.origem) && where.OR.some((c) => casa(o, c)))
                .map(comRelacao),
            create: async ({ data }) => {
                const nova = { id: `obs-${++estado.seq}`, pedidoId: null, congeladosPedidoId: null, kitFestaPedidoId: null, createdAt: new Date(Date.now() + estado.seq), ...data };
                estado.observacoes.push(nova);
                return nova;
            },
        },
    };
    db.$transaction = async (fn, opcoes) => { estado.opcoes = opcoes; return fn(db); };
    return db;
}

// troca as peças do prisma real (singleton) pelas do banco em memória
function usar(db, { cliente = { UUID: 'cli-1' } } = {}) {
    const chaves = ['$transaction', '$queryRaw', 'pedido', 'deliveryStatus', 'congeladosPedido', 'kitFestaPedido', 'pedidoObservacao'];
    const orig = Object.fromEntries(chaves.map((k) => [k, Object.getOwnPropertyDescriptor(prisma, k)]));
    for (const k of chaves) Object.defineProperty(prisma, k, { value: db[k], configurable: true, writable: true });
    const cpt = iaCliente.clientePorTelefone;
    iaCliente.clientePorTelefone = async () => cliente;
    return () => {
        iaCliente.clientePorTelefone = cpt;
        for (const k of chaves) { if (orig[k]) Object.defineProperty(prisma, k, orig[k]); else delete prisma[k]; }
    };
}

const adicionar = (db, o = {}) => svc.adicionar({ alvo: { pedidoId: 'ped-1' }, texto: 'Deixar na portaria', origem: 'APP', autor: { id: 'u1', nome: 'Paula' }, ...o }, { db });

test('avaliarBloqueio: tabela de situações', () => {
    const cod = (o) => svc.avaliarBloqueio(o)?.code || null;
    assert.equal(cod({ pedido: pedidoBase() }), null);
    assert.equal(cod({ pedido: pedidoBase({ statusEnvio: 'ABERTO', situacaoCA: null }) }), null);
    assert.equal(cod({ pedido: pedidoBase(), etapaDelivery: 'SAINDO' }), null);
    assert.equal(cod({ pedido: pedidoBase({ statusEntrega: 'ENTREGUE' }) }), 'PEDIDO_ENTREGUE');
    assert.equal(cod({ pedido: pedidoBase({ statusEntrega: 'ENTREGUE_PARCIAL', devolucaoFinalizada: true }) }), 'PEDIDO_ENTREGUE');
    assert.equal(cod({ pedido: pedidoBase(), etapaDelivery: 'ENTREGUE' }), 'PEDIDO_ENTREGUE');
    assert.equal(cod({ pedido: pedidoBase({ statusEntrega: 'DEVOLVIDO' }) }), 'PEDIDO_DEVOLVIDO');
    assert.equal(cod({ pedido: pedidoBase({ devolucaoFinalizada: true }) }), 'PEDIDO_DEVOLVIDO');
    assert.equal(cod({ pedido: pedidoBase({ cancelado: true }) }), 'PEDIDO_CANCELADO');
    assert.equal(cod({ pedido: pedidoBase({ statusEnvio: 'EXCLUIDO' }) }), 'PEDIDO_CANCELADO');
    assert.equal(cod({ pedido: pedidoBase({ situacaoCA: 'CANCELADO' }) }), 'PEDIDO_CANCELADO');
    for (const status of ['AGUARDANDO', 'PENDENTE_CADASTRO', 'APROVADO']) assert.equal(cod({ fila: { status } }), null);
    for (const status of ['RECUSADO', 'CANCELADO', 'CONVERTIDO']) assert.equal(cod({ fila: { status } }), 'PEDIDO_ENCERRADO');
    assert.equal(cod({ fila: { status: 'CONVERTIDO' }, pedido: pedidoBase() }), null);
    assert.equal(cod({ fila: { status: 'CONVERTIDO' }, pedido: pedidoBase({ statusEntrega: 'ENTREGUE' }) }), 'PEDIDO_ENTREGUE');
});

test('podeAdicionar: pedidos.edit === true (objeto, nunca !!pedidos); sem clientes:todos só no próprio', () => {
    const meu = { vendedorId: 'u1', usuarioLancamentoId: null };
    const lancado = { vendedorId: 'outro', usuarioLancamentoId: 'u1' };
    const alheio = { vendedorId: 'outro', usuarioLancamentoId: 'outro' };
    assert.equal(svc.podeAdicionar({ admin: true }, 'u9', alheio), true);
    assert.equal(svc.podeAdicionar({ pedidos: { view: true, edit: false } }, 'u1', meu), false);
    assert.equal(svc.podeAdicionar({ pedidos: { view: true } }, 'u1', meu), false);
    assert.equal(svc.podeAdicionar({}, 'u1', meu), false);
    assert.equal(svc.podeAdicionar(undefined, 'u1', meu), false);
    assert.equal(svc.podeAdicionar({ pedidos: { edit: true, clientes: 'vinculados' } }, 'u1', meu), true);
    assert.equal(svc.podeAdicionar({ pedidos: { edit: true } }, 'u1', lancado), true);
    assert.equal(svc.podeAdicionar({ pedidos: { edit: true, clientes: 'vinculados' } }, 'u1', alheio), false);
    assert.equal(svc.podeAdicionar({ pedidos: { edit: true, clientes: 'todos' } }, 'u1', alheio), true);
    assert.equal(svc.podeAdicionar({ pedidos: { edit: true } }, undefined, { vendedorId: null }), false);
});

test('texto: normaliza (CRLF, espaços, controle), recusa vazio e acima de 500 (nunca corta)', () => {
    assert.equal(svc.normalizarTexto('  a\r\n\r\n\r\n\r\nb \t  c\u0000 '), 'a\n\nb c');
    assert.equal(svc.validarTexto('x'.repeat(500)).length, 500);
    assert.throws(() => svc.validarTexto('x'.repeat(501)), (e) => e.status === 400 && e.codigo === 'TEXTO_LONGO');
    for (const v of [undefined, null, '', '   \n ', 123, {}]) assert.throws(() => svc.validarTexto(v), (e) => e.codigo === 'TEXTO_OBRIGATORIO');
    assert.equal(svc.normalizarChave('a'.repeat(100)), 'a'.repeat(100));
    const longa = svc.normalizarChave('a'.repeat(101));
    assert.ok(longa.length <= 100 && longa !== svc.normalizarChave('a'.repeat(102)));
});

test('adicionar: trava pedido ANTES do quadro, transação com timeout, grava um vínculo só; serialização sem dado interno', async () => {
    const db = banco({ quadro: { 'ped-1': 'SAINDO' } });
    const r = await adicionar(db, { idempotencyKey: 'k1' });
    assert.deepEqual(db.estado.travas, ['pedidos', 'delivery_status']);
    assert.deepEqual(db.estado.opcoes, { timeout: 20000, maxWait: 10000 });
    assert.equal(r.gravado, true);
    assert.equal(r.pedidoId, 'ped-1');
    assert.equal(r.observacao.pedidoId, 'ped-1');
    assert.equal(r.observacao.congeladosPedidoId, null);
    assert.deepEqual(Object.keys(svc.serializar({ ...r.observacao, telefoneFinal: '***1' })), ['id', 'texto', 'origem', 'autorNome', 'criadoEm']);
});

test('adicionar: repetição devolve a mesma (mesmo DEPOIS da entrega); novo texto depois da entrega = 409', async () => {
    const pedidos = [pedidoBase()];
    const db = banco({ pedidos });
    const a = await adicionar(db, { idempotencyKey: 'k1' });
    pedidos[0].statusEntrega = 'ENTREGUE';
    const b = await adicionar(db, { idempotencyKey: 'k1' });
    assert.equal(b.gravado, false);
    assert.equal(b.observacao.id, a.observacao.id);
    assert.equal(await codigo(adicionar(db, { idempotencyKey: 'k2' })), '409:PEDIDO_ENTREGUE');
    assert.equal(db.estado.observacoes.length, 1);
    // estorno volta a aceitar
    pedidos[0].statusEntrega = 'PENDENTE';
    assert.equal((await adicionar(db, { idempotencyKey: 'k2' })).gravado, true);
});

test('adicionar: APP aceita texto igual (chaves diferentes); ANA não repete o mesmo texto; origens não se misturam', async () => {
    const db = banco();
    await adicionar(db, { idempotencyKey: 'k1' });
    assert.equal((await adicionar(db, { idempotencyKey: 'k2' })).gravado, true);
    const ana = await adicionar(db, { origem: 'ANA', idempotencyKey: 'k1', telefoneFinal: '***8888' });
    assert.equal(ana.gravado, true); // mesma chave de uma observação do APP não faz a Ana "ler" a interna
    assert.equal(ana.observacao.autorNome, 'Ana (WhatsApp)');
    assert.equal(ana.observacao.autorId, null);
    assert.equal((await adicionar(db, { origem: 'ANA', texto: '  Deixar na   portaria ' })).gravado, false);
});

test('adicionar: com chave, texto repetido por chave NOVA grava ("tarde" > "manhã" > "tarde"), APP e ANA', async () => {
    for (const origem of ['APP', 'ANA']) {
        const db = banco();
        for (const [texto, idempotencyKey] of [['tarde', 'a'], ['manhã', 'b'], ['tarde', 'c']]) {
            assert.equal((await adicionar(db, { origem, texto, idempotencyKey })).gravado, true);
        }
        assert.deepEqual(db.estado.observacoes.map((o) => o.texto), ['tarde', 'manhã', 'tarde']);
    }
});

test('adicionar: mesma chave com OUTRO texto = 409 CHAVE_REUTILIZADA (antes e depois da entrega); mesmo texto = repetição', async () => {
    for (const origem of ['APP', 'ANA']) {
        const pedidos = [pedidoBase()];
        const db = banco({ pedidos });
        await adicionar(db, { origem, texto: 'chegar de tarde', idempotencyKey: 'k' });
        const outro = () => codigo(adicionar(db, { origem, texto: 'chegar de manhã', idempotencyKey: 'k' }));
        assert.equal(await outro(), '409:CHAVE_REUTILIZADA');
        // a comparação é sobre o texto já normalizado
        assert.equal((await adicionar(db, { origem, texto: '  chegar   de tarde \r\n', idempotencyKey: 'k' })).gravado, false);
        pedidos[0].statusEntrega = 'ENTREGUE';
        assert.equal((await adicionar(db, { origem, texto: 'chegar de tarde', idempotencyKey: 'k' })).gravado, false);
        assert.equal(await outro(), '409:CHAVE_REUTILIZADA');
        assert.equal(db.estado.observacoes.length, 1);
    }
});

test('excluir registro de fila: convertido repassa as informações ao pedido (transação com timeout); sem pedido, não repassa', async () => {
    for (const [campo, tabela] of [['congeladosPedidoId', 'congelados_pedidos'], ['kitFestaPedidoId', 'kitfesta_pedidos']]) {
        const filas = [{ id: 'fila-1', numero: 5, status: 'CONVERTIDO', pedidoId: 'ped-1' }, { id: 'fila-2', numero: 6, status: 'AGUARDANDO', pedidoId: null }];
        const db = banco(campo === 'congeladosPedidoId' ? { congelados: filas } : { kits: filas });
        const modelo = campo === 'congeladosPedidoId' ? db.congeladosPedido : db.kitFestaPedido;
        const apagadas = [];
        modelo.delete = async ({ where }) => { apagadas.push(where.id); };
        const updates = [];
        db.pedidoObservacao.updateMany = async ({ where, data }) => {
            const alvos = db.estado.observacoes.filter((o) => o[campo] === where[campo]);
            alvos.forEach((o) => Object.assign(o, data));
            updates.push(data);
            return { count: alvos.length };
        };
        db.estado.observacoes.push({ id: 'o1', pedidoId: null, congeladosPedidoId: null, kitFestaPedidoId: null, [campo]: 'fila-1', texto: 'x', origem: 'ANA', createdAt: new Date() });
        assert.deepEqual(await svc.excluirRegistroDaFila(campo, 'fila-1', { db }), { repassadas: 1 });
        assert.deepEqual(db.estado.travas, ['pedidos', 'delivery_status', tabela]);
        assert.deepEqual(db.estado.opcoes, { timeout: 20000, maxWait: 10000 });
        assert.equal(db.estado.observacoes[0].pedidoId, 'ped-1');
        assert.equal(db.estado.observacoes[0][campo], null);
        assert.deepEqual(await svc.excluirRegistroDaFila(campo, 'fila-2', { db }), { repassadas: 0 });
        assert.equal(updates.length, 1);
        assert.deepEqual(apagadas, ['fila-1', 'fila-2']);
        await assert.rejects(svc.excluirRegistroDaFila(campo, 'nada', { db }), /não encontrado/);
    }
});

test('adicionar: limite de 30 por pedido e pedido inexistente', async () => {
    const db = banco();
    for (let i = 0; i < svc.MAX; i++) await adicionar(db, { texto: `info ${i}` });
    assert.equal(await codigo(adicionar(db, { texto: 'mais uma' })), '409:LIMITE_OBSERVACOES');
    assert.equal(svc.avaliarLimite(svc.MAX - 1), null);
    assert.deepEqual(svc.avaliarLimite(svc.MAX), { code: 'LIMITE_OBSERVACOES', mensagem: 'Este pedido já tem 30 informações acrescentadas (limite).' });
    assert.equal(await codigo(adicionar(banco({ pedidos: [] }))), '404:PEDIDO_NAO_ENCONTRADO');
});

test('fila: aceita antes de aprovar; convertida segue o pedido; leitura é a união sem copiar', async () => {
    const pedidos = [pedidoBase()];
    const congelados = [{ id: 'fila-1', numero: 5, status: 'AGUARDANDO', pedidoId: null }];
    const db = banco({ pedidos, congelados });
    const antes = await adicionar(db, { alvo: { congeladosPedidoId: 'fila-1' }, origem: 'ANA', texto: 'antes de aprovar' });
    assert.equal(antes.pedidoId, null);
    assert.deepEqual(db.estado.travas, ['congelados_pedidos']);
    // aprovação
    Object.assign(congelados[0], { status: 'CONVERTIDO', pedidoId: 'ped-1' });
    db.estado.travas.length = 0;
    const depois = await adicionar(db, { alvo: { congeladosPedidoId: 'fila-1' }, origem: 'ANA', texto: 'depois de aprovar' });
    assert.deepEqual(db.estado.travas, ['pedidos', 'delivery_status', 'congelados_pedidos']);
    assert.equal(depois.pedidoId, 'ped-1');
    // repetir pela via do pedido não duplica o que foi dito na fila
    assert.equal((await adicionar(db, { origem: 'ANA', texto: 'antes de aprovar' })).gravado, false);
    const lista = (await svc.listarPorPedidos(['ped-1'], { db })).get('ped-1');
    assert.deepEqual(lista.map((o) => o.texto), ['antes de aprovar', 'depois de aprovar']);
    const cards = [{ id: 'fila-1', pedidoId: 'ped-1' }];
    await svc.anexarEmFilas(cards, 'congeladosPedidoId', { db });
    assert.equal(cards[0].observacoesAdicionais.length, 2);
    pedidos[0].statusEntrega = 'ENTREGUE';
    assert.equal(await codigo(adicionar(db, { alvo: { congeladosPedidoId: 'fila-1' }, origem: 'ANA', texto: 'tarde' })), '409:PEDIDO_ENTREGUE');
});

test('anexar: falha na leitura nunca derruba a tela (campo vem [])', async () => {
    const itens = [{ id: 'ped-1' }];
    const db = { pedidoObservacao: { findMany: async () => { throw new Error('banco fora'); } } };
    const original = console.error; console.error = () => {};
    try {
        await svc.anexarEmPedidos(itens, { db });
        assert.deepEqual(itens[0].observacoesAdicionais, []);
        const filas = [{ id: 'f', pedidoId: null }];
        await svc.anexarEmFilas(filas, 'kitFestaPedidoId', { db });
        assert.deepEqual(filas[0].observacoesAdicionais, []);
    } finally { console.error = original; }
});

// ── API da Ana ──
const corpo = (o = {}) => ({ telefone: '5547999998888', fonte: 'PEDIDO', numero: 10, texto: 'Portão azul', ...o });

test('Ana: entradas inválidas com códigos fechados', async () => {
    const c = (o) => codigo(iaObs.acrescentarObservacao(corpo(o)));
    assert.equal(await c({ telefone: '' }), '400:TELEFONE_OBRIGATORIO');
    for (const numero of [undefined, 0, -1, 'abc', 2147483648, '99999999999', 1.5]) assert.equal(await c({ numero }), '400:NUMERO_INVALIDO');
    assert.equal(await c({ fonte: 'AMOSTRA' }), '400:FONTE_INVALIDA');
    assert.equal(await c({ tipo: 'XPTO' }), '400:TIPO_INVALIDO');
    assert.equal(await c({ texto: ' ' }), '400:TEXTO_OBRIGATORIO');
    assert.equal(await c({ texto: 'x'.repeat(501) }), '400:TEXTO_LONGO');
    assert.equal(await codigo(iaObs.acrescentarObservacao(null)), '400:TELEFONE_OBRIGATORIO');
});

test('Ana: telefone que não bate / pedido de outro / inexistente -> { encontrado:false } e nada gravado; CPF ignorado', async () => {
    const db = banco({ pedidos: [pedidoBase({ clienteId: 'cli-2' })] });
    let desfaz = usar(db, { cliente: null });
    try { assert.deepEqual(await iaObs.acrescentarObservacao(corpo({ documento: '12345678909' })), { encontrado: false }); } finally { desfaz(); }
    desfaz = usar(db);
    try {
        assert.deepEqual(await iaObs.acrescentarObservacao(corpo()), { encontrado: false });
        assert.deepEqual(await iaObs.acrescentarObservacao(corpo({ pedidoId: 'ped-1' })), { encontrado: false });
        assert.equal(db.estado.wherePedido.clienteId, 'cli-1');
        assert.equal(db.estado.observacoes.length, 0);
    } finally { desfaz(); }
});

test('Ana: grava, repete (jaGravado), total só conta as dela', async () => {
    const db = banco({ pedidos: [pedidoBase({ clienteId: 'cli-1' })] });
    const desfaz = usar(db);
    try {
        await adicionar(db, { texto: 'interna da equipe' });
        const r = await iaObs.acrescentarObservacao(corpo());
        assert.equal(r.gravado, true);
        assert.equal(r.total, 1);
        assert.equal(r.pedidoId, 'ped-1');
        assert.deepEqual(Object.keys(r.observacao), ['id', 'texto', 'origem', 'autorNome', 'criadoEm']);
        assert.equal(db.estado.observacoes[1].telefoneFinal, '***8888');
        const de = await iaObs.acrescentarObservacao(corpo());
        assert.equal(de.gravado, false);
        assert.equal(de.jaGravado, true);
        assert.equal(JSON.stringify(de).includes('interna da equipe'), false);
    } finally { desfaz(); }
});

test('Ana: número repetido -> ambíguo com candidatos; pedidoId/tipo resolvem; um só aberto é aceito; retry não pula para outro', async () => {
    const pedidos = [pedidoBase({ id: 'ped-1', clienteId: 'cli-1' }), pedidoBase({ id: 'ped-2', clienteId: 'cli-1', especial: true })];
    const db = banco({ pedidos });
    const desfaz = usar(db);
    try {
        await assert.rejects(iaObs.acrescentarObservacao(corpo()), (e) => e.status === 409 && e.codigo === 'PEDIDO_AMBIGUO'
            && e.candidatos.length === 2 && e.candidatos[1].tipo === 'ESPECIAL' && e.candidatos[1].pedidoId === 'ped-2');
        assert.equal(db.estado.observacoes.length, 0);
        assert.equal((await iaObs.acrescentarObservacao(corpo({ tipo: 'ESPECIAL', texto: 'para o especial' }))).pedidoId, 'ped-2');
        assert.equal((await iaObs.acrescentarObservacao(corpo({ pedidoId: 'ped-1', numero: undefined, idempotencyKey: 'r1' }))).pedidoId, 'ped-1');
        pedidos[0].statusEntrega = 'ENTREGUE';
        const retry = await iaObs.acrescentarObservacao(corpo({ idempotencyKey: 'r1' }));
        assert.equal(retry.jaGravado, true);
        assert.equal(retry.pedidoId, 'ped-1'); // não grava no especial, que é o único aberto
        const novo = await iaObs.acrescentarObservacao(corpo({ texto: 'informação nova', idempotencyKey: 'r2' }));
        assert.equal(novo.pedidoId, 'ped-2');
        pedidos[1].statusEntrega = 'ENTREGUE';
        assert.equal(await codigo(iaObs.acrescentarObservacao(corpo({ texto: 'atrasada' }))), '409:PEDIDO_ENTREGUE');
    } finally { desfaz(); }
});

test('Ana: chave nova com texto repetido grava; mesma chave com outro texto = CHAVE_REUTILIZADA; sem chave, texto igual não repete', async () => {
    const db = banco({ pedidos: [pedidoBase({ clienteId: 'cli-1' })] });
    const desfaz = usar(db);
    const ana = (texto, idempotencyKey) => iaObs.acrescentarObservacao(corpo({ texto, idempotencyKey }));
    try {
        for (const [texto, k] of [['tarde', 'a'], ['manhã', 'b'], ['tarde', 'c']]) assert.equal((await ana(texto, k)).gravado, true);
        assert.equal(await codigo(ana('noite', 'c')), '409:CHAVE_REUTILIZADA');
        assert.equal((await ana('tarde', 'c')).jaGravado, true);
        assert.equal((await ana('tarde')).jaGravado, true);
        assert.equal(db.estado.observacoes.length, 3);
    } finally { desfaz(); }
});

test('Ana: número repetido — chave com OUTRO texto não puxa o pedido antigo; no mesmo pedido é CHAVE_REUTILIZADA', async () => {
    const pedidos = [pedidoBase({ id: 'ped-1', clienteId: 'cli-1' }), pedidoBase({ id: 'ped-2', clienteId: 'cli-1', especial: true, statusEntrega: 'ENTREGUE' })];
    const db = banco({ pedidos });
    const desfaz = usar(db);
    const ana = (texto, idempotencyKey) => iaObs.acrescentarObservacao(corpo({ texto, idempotencyKey }));
    try {
        assert.equal((await ana('antiga', 'r1')).pedidoId, 'ped-1');
        assert.equal(await codigo(ana('diferente', 'r1')), '409:CHAVE_REUTILIZADA'); // ped-1 é o único aberto
        pedidos[0].statusEntrega = 'ENTREGUE';
        pedidos[1].statusEntrega = 'PENDENTE';
        const nova = await ana('diferente', 'r1'); // outro pedido: não devolve o ped-1 como "já gravado"
        assert.equal(nova.gravado, true);
        assert.equal(nova.pedidoId, 'ped-2');
        const retry = await ana('antiga', 'r1'); // mesma chave e mesmo texto: continua achando o original
        assert.equal(retry.jaGravado, true);
        assert.equal(retry.pedidoId, 'ped-1');
        pedidos[1].statusEntrega = 'ENTREGUE';
        assert.equal(await codigo(ana('antiga', 'r9')), '409:PEDIDO_ENTREGUE'); // chave nova = informação nova
        assert.equal((await ana('antiga')).jaGravado, true);                    // sem chave, o texto vale
        assert.equal(db.estado.observacoes.length, 2);
    } finally { desfaz(); }
});

test('Ana: FILA e KITFESTA — dono pelo telefone do registro, da conta ou do cliente vinculado (visitante incluso)', async () => {
    const congelados = [{ id: 'fila-1', numero: 5, status: 'AGUARDANDO', pedidoId: null, telefoneCliente: '(47) 99999-8888', congeladosCliente: { telefone: null, clienteUuid: null } }];
    const kits = [{ id: 'kit-1', numero: 7, status: 'RECUSADO', pedidoId: null, telefoneCliente: null, kitFestaCliente: { telefone: null, clienteUuid: 'cli-1' } }];
    const db = banco({ pedidos: [], congelados, kits });
    let desfaz = usar(db, { cliente: null });
    try {
        const r = await iaObs.acrescentarObservacao(corpo({ fonte: 'fila', numero: '5' }));
        assert.equal(r.gravado, true);
        assert.equal(r.fonte, 'FILA');
        assert.equal(r.pedidoId, null);
        assert.deepEqual(await iaObs.acrescentarObservacao(corpo({ fonte: 'FILA', numero: 5, telefone: '47911112222' })), { encontrado: false });
        assert.deepEqual(await iaObs.acrescentarObservacao(corpo({ fonte: 'KITFESTA', numero: 7 })), { encontrado: false });
        assert.deepEqual(await iaObs.acrescentarObservacao(corpo({ fonte: 'FILA', numero: 999 })), { encontrado: false });
    } finally { desfaz(); }
    desfaz = usar(db);
    try { assert.equal(await codigo(iaObs.acrescentarObservacao(corpo({ fonte: 'KITFESTA', numero: 7 }))), '409:PEDIDO_ENCERRADO'); } finally { desfaz(); }
});

test('objeto de pedido da Ana: observacoesAdicionais só com origem ANA, unindo pedido e fila, nas duas fontes', async () => {
    const o = (id, origem, min) => ({ id, texto: id, origem, autorNome: 'x', createdAt: new Date(Date.UTC(2026, 11, 3, 10, min)) });
    const reg = {
        id: 'ped-1', numero: 10, dataVenda: new Date(), statusEntrega: 'PENDENTE', itens: [],
        observacoesAdicionais: [o('do-pedido', 'ANA', 2), o('interna', 'APP', 3)],
        congeladosPedido: { numero: 5, observacoesAdicionais: [o('da-fila', 'ANA', 1)] },
        kitFestaPedido: null,
    };
    const [fila, pedido] = await iaPedido.pedidosEmAberto({ UUID: 'cli-1' }, {
        regsAberto: { fila: [{ id: 'fila-1', numero: 5, total: 0, itens: [], observacoesAdicionais: [o('na-fila', 'ANA', 1)] }], pedidos: [reg] },
        extras: { etiquetas: new Map(), promos: new Map(), nomes: new Map() }, preparos: {}, acrescimoPct: 0,
    });
    assert.deepEqual(pedido.observacoesAdicionais.map((x) => x.id), ['da-fila', 'do-pedido']);
    assert.deepEqual(fila.observacoesAdicionais.map((x) => x.id), ['na-fila']);
});

test('GET pedido por número, fonte FILA já convertida: une o que foi gravado no pedido (só ANA)', async () => {
    const o = (id, origem, min) => ({ id, texto: id, origem, autorNome: 'x', createdAt: new Date(Date.UTC(2026, 11, 3, 10, min)) });
    const reg = {
        id: 'fila-1', numero: 5, status: 'CONVERTIDO', total: 0, itens: [], pedidoId: 'ped-1',
        observacoesAdicionais: [o('na-fila', 'ANA', 1)],
        pedido: { observacoesAdicionais: [o('no-pedido', 'ANA', 2), o('interna', 'APP', 3)] },
    };
    const original = Object.getOwnPropertyDescriptor(prisma, 'congeladosPedido');
    let include = null;
    Object.defineProperty(prisma, 'congeladosPedido', { value: { findFirst: async (a) => { include = a.include; return reg; } }, configurable: true, writable: true });
    try {
        const r = await iaPedido.pedidoPorNumero({ cliente: { UUID: 'cli-1' }, numero: 5, fonte: 'FILA' },
            { extras: { etiquetas: new Map(), promos: new Map(), nomes: new Map() }, preparos: {}, acrescimoPct: 0 });
        assert.deepEqual(include.pedido.select.observacoesAdicionais.where, { origem: 'ANA' });
        assert.deepEqual(r.pedido.observacoesAdicionais.map((x) => x.id), ['na-fila', 'no-pedido']);
        assert.equal(r.pedido.pedido, undefined);
    } finally { if (original) Object.defineProperty(prisma, 'congeladosPedido', original); else delete prisma.congeladosPedido; }
});

// ── tela: GET/POST /api/pedidos/:id/observacoes (handlers reais, banco em memória) ──
const pedidoController = require('../controllers/pedidoController');
const resposta = () => { const r = { status(s) { r.codigo = s; return r; }, json(b) { r.corpo = b; return r; }, codigo: 200 }; return r; };
const req = (o = {}) => ({ params: { id: 'ped-1' }, body: {}, user: { id: 'u1', nome: 'Paula', permissoes: { pedidos: { view: true, edit: true } } }, ...o });

test('tela: GET devolve podeAdicionar/bloqueio (entregue, limite, sem permissão); POST 201, 200, 403 e 404', async () => {
    const pedidos = [pedidoBase({ vendedorId: 'u1' })];
    const db = banco({ pedidos });
    db.deliveryStatus.findUnique = async () => null;
    const desfaz = usar(db);
    const get = async (o) => { const r = resposta(); await pedidoController.listarObservacoes(req(o), r); return r; };
    const post = async (o) => { const r = resposta(); await pedidoController.adicionarObservacao(req(o), r); return r; };
    try {
        let g = await get();
        assert.deepEqual(g.corpo, { observacoesAdicionais: [], podeAdicionar: true, bloqueio: null, limiteCaracteres: 500 });
        const criado = await post({ body: { texto: 'um', idempotencyKey: 'k' } });
        assert.equal(criado.codigo, 201);
        assert.equal(criado.corpo.observacoesAdicionais.length, 1);
        const de = await post({ body: { texto: 'um', idempotencyKey: 'k' } });
        assert.equal(de.codigo, 200);
        assert.equal(de.corpo.gravado, true); // contrato: repetição não é falha para a tela
        assert.equal(de.corpo.observacao.id, criado.corpo.observacao.id);
        const reuso = await post({ body: { texto: 'outro texto', idempotencyKey: 'k' } });
        assert.equal(reuso.codigo, 409);
        assert.equal(reuso.corpo.code, 'CHAVE_REUTILIZADA');
        const alheio = { user: { id: 'u2', nome: 'Outro', permissoes: { pedidos: { view: true, edit: true } } }, body: { texto: 'x' } };
        const neg = await post(alheio);
        assert.equal(neg.codigo, 403);
        assert.equal(neg.corpo.code, 'SEM_PERMISSAO');
        assert.equal((await get(alheio)).corpo.podeAdicionar, false);
        assert.equal((await post({ params: { id: 'nada' } })).codigo, 404);
        for (let i = 1; i < svc.MAX; i++) await adicionar(db, { texto: `info ${i}` });
        g = await get();
        assert.equal(g.corpo.podeAdicionar, false);
        assert.equal(g.corpo.bloqueio.code, 'LIMITE_OBSERVACOES');
        const cheio = await post({ body: { texto: 'a 31ª' } });
        assert.equal(cheio.codigo, 409);
        assert.equal(cheio.corpo.code, 'LIMITE_OBSERVACOES');
        pedidos[0].statusEntrega = 'ENTREGUE';
        assert.equal((await get()).corpo.bloqueio.code, 'PEDIDO_ENTREGUE');
    } finally { desfaz(); }
});

test('histórico: evento PEDIDO com quem/onde/texto; sem a lista (dados antigos) continua funcionando', () => {
    const dados = {
        pedido: { id: 'ped-1', numero: 10, contaReceber: null }, parcelas: [], cobrancasAsaas: [], lancamentos: [], nomes: {},
        observacoes: [
            { id: 'o1', texto: 'Portão azul', origem: 'APP', autorId: 'u1', autorNome: 'Paula', createdAt: new Date('2026-12-03T12:00:00Z') },
            { id: 'o2', texto: 'Chegar depois das 14h', origem: 'ANA', autorId: null, autorNome: 'Ana (WhatsApp)', createdAt: new Date('2026-12-03T13:00:00Z') },
        ],
    };
    const h = historico.construir(dados, { admin: true });
    assert.deepEqual(h.eventos.map((e) => e.id), ['pedidoObservacao:o1', 'pedidoObservacao:o2']);
    const [a, b] = h.eventos;
    assert.equal(a.codigo, 'PEDIDO_OBSERVACAO_ADICIONADA');
    assert.equal(a.categoria, 'PEDIDO');
    assert.equal(a.titulo, 'Paula acrescentou uma informação ao pedido');
    assert.equal(a.detalhe, 'Portão azul');
    assert.equal(a.quem.tipo, 'USUARIO');
    assert.equal(a.onde.codigo, 'PEDIDOS');
    assert.equal(a.origemDado, 'REGISTRADO');
    assert.equal(b.quem.tipo, 'SISTEMA');
    assert.equal(b.quem.nome, 'Ana (WhatsApp)');
    assert.equal(b.onde.codigo, 'WHATSAPP_ANA');
    delete dados.observacoes;
    assert.equal(historico.construir(dados, {}).eventos.length, 0);
});
