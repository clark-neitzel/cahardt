// Rede de segurança de 10 min da agenda Google "Produção" (reconciliarQuadroDelivery):
// o pedido de delivery lançado direto (faturado, com item de categoria delivery) NÃO tem ficha (DeliveryStatus) até
// alguém abrir a aba Delivery. A conferência agora cria a ficha sozinha e, em seguida, o evento — uma vez só.
//
// ATENÇÃO: este teste usa o BANCO LOCAL de verdade (cria e apaga os próprios dados). Pula sozinho se o banco não for
// local (hardt_*@localhost) ou não responder — nunca roda contra produção. O Google é simulado (nada sai pela rede).
const test = require('node:test');
const assert = require('node:assert/strict');
const { google } = require('googleapis');
const prisma = require('../config/database');
const gdrive = require('../services/googleDriveService');
const gcal = require('../services/googleCalendarService');
const ds = require('../services/deliveryService');

const URL_BANCO = process.env.DATABASE_URL || '';
const ehLocal = /@(localhost|127\.0\.0\.1)[:/].*\/hardt_[\w]+/.test(URL_BANCO);
const CATEGORIA = 'ZZ-TESTE-FICHA-AUTOMATICA';
const SUF = `${Date.now()}`;

async function bancoResponde() { try { await prisma.$queryRaw`select 1`; return true; } catch { return false; } }

test('agenda Produção: a conferência de 10 min cria a ficha do pedido de delivery sozinha e o evento sai UMA vez', async (t) => {
    if (!ehLocal || !(await bancoResponde())) { t.skip('banco local indisponível (ou não é local) — teste pulado'); return; }

    // ── Google simulado ───────────────────────────────────────────────────────
    const ev = { insert: [], update: [], delete: [] };
    let n = 0;
    const falso = { events: {
        insert: async (a) => { ev.insert.push(a.requestBody); await new Promise(r => setTimeout(r, 30)); return { data: { id: `evt-${SUF}-${++n}` } }; },
        update: async (a) => { ev.update.push(a.eventId); return { data: { id: a.eventId } }; },
        delete: async (a) => { ev.delete.push(a.eventId); return {}; },
    } };
    const orig = {
        cal: google.calendar, gd: gdrive.carregarConfig, fil: ds._produtoWhereFiltros, appFind: prisma.appConfig.findUnique,
    };
    google.calendar = () => falso;
    gdrive.carregarConfig = async () => ({ ativo: true, clientId: 'a', clientSecret: 'b', refreshToken: 'c' });
    ds._produtoWhereFiltros = async () => [{ categoria: CATEGORIA }];   // só os produtos deste teste entram no quadro
    prisma.appConfig.findUnique = async (args) => (args?.where?.key === 'gcal_config'
        ? { value: { calendarId: 'cal-teste' } } : orig.appFind.call(prisma.appConfig, args));
    gcal.limparCacheConfig();

    // pedidos que já existiam no banco local com evento: a conferência "limpa" a agenda deles (no simulado) — guardo e restauro
    const preExistentes = await prisma.pedido.findMany({ where: { gcalEventId: { not: null } }, select: { id: true, gcalEventId: true } });

    const criados = { pedidos: [], produtos: [], clientes: [] };
    try {
        const cliente = await prisma.cliente.create({ data: { Nome: `Cliente Teste Ficha ${SUF}` } });
        criados.clientes.push(cliente.UUID);
        const mkProduto = async (sufixo, categoria) => {
            const p = await prisma.produto.create({ data: { contaAzulId: `teste-ficha-${SUF}-${sufixo}`, codigo: `TF${sufixo}`, nome: `Produto teste ${sufixo}`, valorVenda: 10, unidade: 'UN', categoria } });
            criados.produtos.push(p.id); return p;
        };
        const prodDelivery = await mkProduto('D', CATEGORIA);
        const prodComum = await mkProduto('C', 'ZZ-OUTRA-CATEGORIA');
        const mkPedido = async (produto, extra = {}) => {
            const p = await prisma.pedido.create({ data: {
                clienteId: cliente.UUID, dataVenda: new Date(), situacaoCA: 'FATURADO', statusEnvio: 'RECEBIDO', canalOrigem: 'WHATSAPP', ...extra,
                itens: { create: [{ produtoId: produto.id, quantidade: 3, valor: 10, valorBase: 10 }] },
            } });
            criados.pedidos.push(p.id); return p;
        };
        const fichaDe = (id) => prisma.deliveryStatus.findUnique({ where: { pedidoId: id } });

        const elegivel = await mkPedido(prodDelivery);
        const semItemDelivery = await mkPedido(prodComum);
        const naoFaturado = await mkPedido(prodDelivery, { situacaoCA: 'EM_ABERTO' });
        assert.equal(await fichaDe(elegivel.id), null, 'pré-condição: pedido sem ficha');

        // ── 1) a conferência cria a ficha e o evento, uma vez ────────────────────
        const r1 = await gcal.reconciliarQuadroDelivery();
        console.log('  reconciliar #1 →', JSON.stringify(r1), '| eventos criados no Google simulado:', ev.insert.length);
        assert.equal((await fichaDe(elegivel.id))?.etapa, 'PEDIDO', 'ficha criada na etapa PEDIDO');
        assert.equal(await fichaDe(semItemDelivery.id), null, 'sem item de delivery: não ganha ficha');
        assert.equal(await fichaDe(naoFaturado.id), null, 'não faturado: não ganha ficha');
        const eventosDoPedido = ev.insert.filter(e => String(e.summary).includes(`${cliente.Nome}`));
        assert.equal(eventosDoPedido.length, 1, 'exatamente um evento criado para o pedido');
        const ped = await prisma.pedido.findUnique({ where: { id: elegivel.id }, select: { gcalEventId: true } });
        assert.ok(ped.gcalEventId, 'gcalEventId gravado no pedido');

        // ── 2) rodar de novo não duplica nem recria ──────────────────────────────
        const antes = ev.insert.length;
        await gcal.reconciliarQuadroDelivery();
        assert.equal(ev.insert.length, antes, '2ª conferência não cria evento novo');

        // ── 3) corrida: quem abre o quadro (backfill com agenda) e a conferência ao mesmo tempo → ainda 1 evento ──
        const corrida = await mkPedido(prodDelivery);
        const insAntes = ev.insert.length;
        await Promise.all([ds.backfillStatus(), gcal.reconciliarQuadroDelivery()]);
        await new Promise(r => setTimeout(r, 1500)); // a fila em segundo plano do backfill termina
        assert.equal(ev.insert.length - insAntes, 1, 'corrida backfill+conferência: um único evento');
        assert.ok((await prisma.pedido.findUnique({ where: { id: corrida.id }, select: { gcalEventId: true } })).gcalEventId);

        // ── 4) falha ao criar fichas não derruba a conferência ───────────────────
        const origBackfill = ds.backfillStatus;
        ds.backfillStatus = async () => { throw new Error('banco lento (simulado)'); };
        try {
            const r4 = await gcal.reconciliarQuadroDelivery();
            assert.equal(r4.erros >= 1, true);
            assert.equal(r4.ocupado, undefined);
        } finally { ds.backfillStatus = origBackfill; }
        assert.equal(await gcal.reconciliarQuadroDelivery().then(r => r.ocupado), undefined, 'trava de execução liberada');
    } finally {
        google.calendar = orig.cal; gdrive.carregarConfig = orig.gd; ds._produtoWhereFiltros = orig.fil; prisma.appConfig.findUnique = orig.appFind;
        gcal.limparCacheConfig();
        await prisma.pedido.deleteMany({ where: { id: { in: criados.pedidos } } }).catch(e => console.error('limpeza pedidos:', e.message)); // ficha e itens saem em cascata/abaixo
        await prisma.deliveryStatus.deleteMany({ where: { pedidoId: { in: criados.pedidos } } }).catch(() => {});
        await prisma.produto.deleteMany({ where: { id: { in: criados.produtos } } }).catch(e => console.error('limpeza produtos:', e.message));
        await prisma.cliente.deleteMany({ where: { UUID: { in: criados.clientes } } }).catch(e => console.error('limpeza clientes:', e.message));
        for (const p of preExistentes) await prisma.pedido.update({ where: { id: p.id }, data: { gcalEventId: p.gcalEventId } }).catch(() => {});
    }
});

test.after(async () => { await prisma.$disconnect().catch(() => {}); });
