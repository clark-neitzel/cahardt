// Fatia 4 do Local de entrega (motorista + proteção do GPS) — tudo com o prisma simulado (sem banco).
//   • flag desligada: respostas idênticas e NENHUMA consulta às tabelas do local de entrega
//   • concluir fora do cadastro (LOJA / AVULSO / Kit): sem sinal, sem pergunta "na porta", sem reavaliar; carimbo + foto da loja
//   • carimbo falhando / destino indeterminado: a entrega nunca é bloqueada
//   • na-porta recusa entrega fora do cadastro (e apaga a foto que o multer já gravou)
//   • coletarSinais: carimbada não vota, sem linha lateral vota, detecção de lote continua vendo todas
//   • estorno limpa carimbo e foto; prioridade e selo do Caixa usam o ponto da ENTREGA; dashboard do entregador
process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-de-teste-local-entrega';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const prisma = require('../config/database');
const svc = require('../services/localEntregaService');
const gps = require('../services/gpsClientesService');
const { entregaForaDoCadastro } = require('../utils/enderecoEntrega');
const verificarAuth = require('../middlewares/authMiddleware');
const entregasRouter = require('../routes/entregas');
const dashboardsRouter = require('../routes/dashboards');
const gpsRouter = require('../routes/gpsClientesRoutes');

// Reforço do carimbo: nos testes, sem espera e sem segundo plano por padrão (cada teste liga o que quer provar).
const REFORCO_TESTE = { imediatoMs: 0, fundoMs: [], unref: false };
svc._configurarReforco(REFORCO_TESTE);
const esperar = async (cond, ms = 2000) => { const fim = Date.now() + ms; while (Date.now() < fim) { if (cond()) return true; await new Promise((r) => setTimeout(r, 10)); } return cond(); };

// ── dados ────────────────────────────────────────────────────────────────────
const LIGADO = { editor: true, exibir: true, operacao: true, mapa: true, ligadoEm: '2026-12-08T12:00:00.000Z' };
const DESLIGADO = { editor: false, exibir: false, operacao: false, mapa: false };
const PONTO_ARAQUARI = '-26.3,-48.7';
const PONTO_LOJA = '-26.3,-48.8';
const GPS_LONGE = '-26.9,-48.9';

const cliente = (id, extra = {}) => ({ UUID: id, Nome: `Nome ${id}`, NomeFantasia: `Fantasia ${id}`, End_Logradouro: 'Rua A', End_Numero: '1', End_Complemento: null, End_Bairro: 'Centro', End_Cidade: 'Araquari', End_Estado: 'SC', End_CEP: '89245-000', Ponto_GPS: PONTO_ARAQUARI, ...extra });
const CLIENTES = {
    f4A: cliente('f4A'),                                // sem outra loja
    f4B: cliente('f4B'),                                // loja em Joinville COM ponto
    f4C: cliente('f4C', { Ponto_GPS: null }),           // cadastro SEM ponto + loja com ponto
    f4D: cliente('f4D'),                                // loja SEM ponto
    f4E: cliente('f4E', { Ponto_GPS: null }),           // sem loja e sem ponto
};
const loja = (clienteUuid, extra = {}) => ({ clienteUuid, ativo: true, logradouro: 'Rua L', numero: '10', complemento: null, bairro: 'Bairro L', cidade: 'Joinville', estado: 'SC', cep: '89200-000', referencia: null, pontoGps: PONTO_LOJA, enderecoTexto: null, ativadoEm: new Date('2026-12-05T00:00:00Z'), createdAt: new Date('2026-12-05T00:00:00Z'), ...extra });
const LOJAS = () => [loja('f4B'), loja('f4C'), loja('f4D', { pontoGps: null })];

const pedido = (id, clienteId, extra = {}) => ({
    id, numero: Number(String(id).replace(/\D/g, '')) || 1, clienteId, embarqueId: 'E1',
    embarque: { id: 'E1', numero: 7, responsavelId: 'admin', responsavel: { id: 'admin', nome: 'Admin' } },
    especial: false, cancelado: false, statusEnvio: 'RECEBIDO', statusEntrega: 'PENDENTE', gpsEntrega: null, prioridadeEntrega: null,
    createdAt: new Date('2026-12-09T10:00:00Z'), dataEntrega: null,
    opcaoCondicaoPagamento: null, tipoPagamento: null, nomeCondicaoPagamento: null,
    itens: [{ valor: 0, quantidade: 2, produto: { id: 'pr', nome: 'Prod', unidade: 'UN' } }],
    pagamentosReais: [], itensDevolvidos: [],
    ...extra,
});
const PEDIDOS = () => [
    pedido('pLoja', 'f4B'),                              // escolheu a outra loja
    pedido('pAvulso', 'f4B'),                            // outro endereço (Joinville)
    pedido('pKit', 'f4B', { kitFestaPedido: undefined }), // Kit com endereço em texto de outra cidade
    pedido('pCad', 'f4B'),                               // escolheu Cadastro
    pedido('pA', 'f4A'),                                 // cliente comum
    pedido('pLojaC', 'f4C'),                             // cadastro sem ponto, loja com ponto
    pedido('pLojaD', 'f4D'),                             // loja sem ponto
    pedido('pSemPontoE', 'f4E'),                         // cadastro sem ponto, sem loja
    pedido('pEntregue', 'f4B', { statusEntrega: 'ENTREGUE', dataEntrega: new Date('2026-12-09T13:00:00Z'), gpsEntrega: PONTO_LOJA }), // já entregue na loja
];
const LOCAIS = () => [
    { pedidoId: 'pLoja', modo: 'LOJA' },
    { pedidoId: 'pAvulso', modo: 'AVULSO', cidade: 'Joinville', enderecoTexto: 'Rua X, 450, Bairro Y' },
    { pedidoId: 'pCad', modo: 'CADASTRO' },
    { pedidoId: 'pLojaC', modo: 'LOJA' },
    { pedidoId: 'pLojaD', modo: 'LOJA' },
    { pedidoId: 'pEntregue', modo: 'LOJA', destinoConcluido: 'LOCAL_CLIENTE', concluidoEm: new Date('2026-12-09T13:00:00Z'),
        logradouro: 'Rua L', numero: '10', bairro: 'Bairro L', cidade: 'Joinville', estado: 'SC', cep: '89200-000', pontoGps: PONTO_LOJA },
];
const KITS = () => [{ pedidoId: 'pKit', modo: 'entrega', enderecoEntrega: 'Av. Distante 999, Centro, Curitiba', linkLocalizacao: null }];

const ROW_VAZIA = { modo: null, logradouro: null, numero: null, complemento: null, bairro: null, cidade: null, estado: null, cep: null, referencia: null, pontoGps: null, enderecoTexto: null, linkLocalizacao: null, destinoConcluido: null, concluidoEm: null };

// ── banco simulado ───────────────────────────────────────────────────────────
function casa(linha, where = {}) {
    return Object.entries(where).every(([k, v]) => {
        if (v && typeof v === 'object' && !(v instanceof Date)) {
            if ('in' in v) return v.in.includes(linha[k]);
            if ('not' in v) return v.not === null ? linha[k] != null : linha[k] !== v.not;
        }
        if (v instanceof Date) return linha[k] instanceof Date && linha[k].getTime() === v.getTime();
        return linha[k] === v;
    });
}

function montar({ config = LIGADO, pedidos = PEDIDOS(), locais = LOCAIS(), lojas = LOJAS(), kits = KITS() } = {}) {
    const orig = [];
    const trocar = (obj, nome, fn) => { orig.push([obj, nome, obj[nome]]); obj[nome] = fn; };
    const c = { pedidoLocal: 0, clienteLocal: 0, kit: 0 };
    const chamadas = { sinalCreate: 0, clienteUpdate: 0, gpsUpsert: 0, reavaliar: 0, registrarMudanca: [], unlink: [], logs: [] };
    const estado = { pedidos, locais: locais.map((l) => ({ ...ROW_VAZIA, ...l })), config, txOpts: [], pedidoUpdates: [], falhaEscrita: false, falhasRestantes: 0 };
    const comCliente = (p) => ({ ...p, cliente: { ...CLIENTES[p.clienteId], gps: { balcao: false } } });
    const linhaDe = (id) => estado.locais.find((l) => l.pedidoId === id);

    svc._limparCacheConfig();
    trocar(prisma.appConfig, 'findUnique', async () => { if (estado.config instanceof Error) throw estado.config; return estado.config ? { value: estado.config } : null; });
    trocar(prisma.appConfig, 'upsert', async () => ({}));
    trocar(prisma.vendedor, 'findUnique', async ({ where }) => ({ id: where.id, nome: where.id, ativo: true, acessoExterno: false, permissoes: { admin: true }, email: 'x@y.z', login: 'x' }));
    trocar(prisma.cliente, 'findMany', async ({ where }) => (where.UUID.in || []).map((id) => ({ ...CLIENTES[id] })));
    trocar(prisma.cliente, 'findUnique', async ({ where }) => (CLIENTES[where.UUID] ? { ...CLIENTES[where.UUID] } : null));
    trocar(prisma.cliente, 'update', async () => { chamadas.clienteUpdate++; return {}; });
    trocar(prisma.clienteLocalEntrega, 'findMany', async ({ where }) => { c.clienteLocal++; return estado.lojas.filter((l) => (where.clienteUuid.in || []).includes(l.clienteUuid)).map((l) => ({ ...l })); });
    estado.lojas = lojas;
    trocar(prisma.kitFestaPedido, 'findMany', async ({ where }) => { c.kit++; return kits.filter((k) => where.pedidoId.in.includes(k.pedidoId)).map((k) => ({ ...k })); });
    trocar(prisma.pedidoLocalEntrega, 'findMany', async ({ where } = {}) => {
        c.pedidoLocal++;
        const w = { ...(where || {}) };
        if (w.pedidoId && w.pedidoId.in) { const ids = w.pedidoId.in; delete w.pedidoId; return estado.locais.filter((l) => ids.includes(l.pedidoId) && casa(l, w)).map((l) => ({ ...l })); }
        return estado.locais.filter((l) => casa(l, w)).map((l) => ({ ...l }));
    });
    trocar(prisma.pedidoLocalEntrega, 'findUnique', async ({ where }) => { const l = linhaDe(where.pedidoId); return l ? { ...l } : null; });
    trocar(prisma.pedidoLocalEntrega, 'create', async ({ data }) => { if (estado.falhaEscrita || (estado.falhasRestantes > 0 && estado.falhasRestantes--)) throw new Error('banco lento (simulado)'); const l = { ...ROW_VAZIA, ...data }; estado.locais.push(l); return { ...l }; });
    trocar(prisma.pedidoLocalEntrega, 'update', async ({ where, data }) => { if (estado.falhaEscrita || (estado.falhasRestantes > 0 && estado.falhasRestantes--)) throw new Error('banco lento (simulado)'); Object.assign(linhaDe(where.pedidoId), data); return { ...linhaDe(where.pedidoId) }; });
    trocar(prisma.pedidoLocalEntrega, 'updateMany', async ({ where, data }) => {
        if (estado.falhaEscrita || (estado.falhasRestantes > 0 && estado.falhasRestantes--)) throw new Error('banco lento (simulado)');
        const { pedido: relPedido, ...plano } = where; // filtro na relação (`pedido: { dataEntrega }`): confere contra o pedido simulado
        const alvo = estado.locais.filter((l) => casa(l, plano) && (!relPedido || casa(estado.pedidos.find((p) => p.id === l.pedidoId) || {}, relPedido)));
        alvo.forEach((l) => Object.assign(l, data)); return { count: alvo.length };
    });
    trocar(prisma.pedidoLocalEntrega, 'deleteMany', async ({ where }) => { const fora = estado.locais.filter((l) => casa(l, where)); estado.locais = estado.locais.filter((l) => !fora.includes(l)); return { count: fora.length }; });
    trocar(prisma.pedido, 'findMany', async ({ where } = {}) => {
        if (where && where.id && where.id.in) return estado.pedidos.filter((p) => where.id.in.includes(p.id)).map(comCliente);
        if (where && where.statusEntrega === 'PENDENTE') {
            if (where.prioridadeEntrega) return [];
            return estado.pedidos.filter((p) => p.statusEntrega === 'PENDENTE').map(comCliente);
        }
        if (where && where.statusEntrega && where.statusEntrega.in) return estado.pedidos.filter((p) => where.statusEntrega.in.includes(p.statusEntrega)).map(comCliente);
        return [];
    });
    trocar(prisma.pedido, 'findUnique', async ({ where }) => { const p = estado.pedidos.find((x) => x.id === where.id); return p ? comCliente(p) : null; });
    trocar(prisma.pedido, 'updateMany', async ({ where, data }) => {
        const p = estado.pedidos.find((x) => x.id === where.id && (!where.statusEntrega || x.statusEntrega === where.statusEntrega));
        if (!p) return { count: 0 };
        Object.assign(p, data); estado.pedidoUpdates.push({ id: p.id, data }); return { count: 1 };
    });
    trocar(prisma.pedido, 'update', async ({ where, data }) => { const p = estado.pedidos.find((x) => x.id === where.id); Object.assign(p, data); return { ...p }; });
    trocar(prisma.pedido, 'groupBy', async () => []);
    trocar(prisma.pedido, 'count', async () => 0);
    trocar(prisma.amostra, 'findMany', async () => []);
    trocar(prisma.amostra, 'count', async () => 0);
    trocar(prisma.devolucao, 'count', async () => 0);
    trocar(prisma.contaReceber, 'findFirst', async () => null);
    trocar(prisma.pedidoEntregaDireta, 'findFirst', async () => null);
    trocar(prisma.entregaItemDevolvido, 'deleteMany', async () => ({ count: 0 }));
    trocar(prisma.pedidoPagamentoReal, 'deleteMany', async () => ({ count: 0 }));
    trocar(prisma.clienteGpsSinal, 'create', async () => { chamadas.sinalCreate++; return {}; });
    trocar(prisma.clienteGps, 'upsert', async () => { chamadas.gpsUpsert++; return {}; });
    trocar(prisma, '$transaction', async (cb, opts) => { estado.txOpts.push(opts); return cb(prisma); });
    trocar(gps, 'reavaliarCliente', async () => { chamadas.reavaliar++; });
    trocar(gps, 'registrarMudanca', async (a) => { chamadas.registrarMudanca.push(a); return { aplicado: true }; });
    const conf = require('../services/conferenciaMotoristaService');
    trocar(conf, 'resumoPorPedidos', async () => new Map());
    const obs = require('../services/pedidoObservacaoService');
    trocar(obs, 'anexarEmPedidos', async () => {});
    trocar(fs, 'unlinkSync', (p) => { chamadas.unlink.push(p); return orig.find(([o, n]) => o === fs && n === 'unlinkSync')[2](p); });
    trocar(console, 'error', (...a) => { chamadas.logs.push(a.join(' ')); });

    const restaurar = () => { for (const [obj, nome, fn] of orig.reverse()) obj[nome] = fn; svc._limparCacheConfig(); };
    return { c, chamadas, estado, trocar, restaurar, linhaDe };
}

async function comServidor(fn) {
    const app = express();
    app.use(express.json());
    app.use('/api/entregas', entregasRouter);
    app.use('/api/dashboards', dashboardsRouter);
    app.use('/api/gps-clientes', verificarAuth, gpsRouter);
    const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const auth = { Authorization: `Bearer ${jwt.sign({ id: 'admin' }, process.env.JWT_SECRET)}` };
    const chamar = async (metodo, caminho, body, formData) => {
        const r = await fetch(`http://127.0.0.1:${srv.address().port}/api${caminho}`, {
            method: metodo,
            headers: formData ? auth : { ...auth, 'Content-Type': 'application/json' },
            body: formData || (body ? JSON.stringify(body) : undefined),
        });
        const texto = await r.text();
        let json = null; try { json = JSON.parse(texto); } catch (_) { /* sem corpo */ }
        return { status: r.status, texto, json };
    };
    try { await fn(chamar); } finally { srv.close(); }
}

const concluir = (chamar, id, extra = {}) => chamar('POST', `/entregas/${id}/concluir`, { statusEntrega: 'ENTREGUE', gpsEntrega: GPS_LONGE, ...extra });

// ── 13. helper ───────────────────────────────────────────────────────────────
test('13) entregaForaDoCadastro: CADASTRO, RETIRADA e "falta escolher" = false; LOCAL_CLIENTE e PEDIDO = true', () => {
    assert.equal(entregaForaDoCadastro(null), false);
    assert.equal(entregaForaDoCadastro(undefined), false);
    assert.equal(entregaForaDoCadastro({ origem: 'CADASTRO' }), false);
    assert.equal(entregaForaDoCadastro({ origem: 'RETIRADA' }), false);
    assert.equal(entregaForaDoCadastro({ origem: 'CADASTRO', faltaEscolher: true }), false);
    assert.equal(entregaForaDoCadastro({ origem: 'LOCAL_CLIENTE', faltaEscolher: true }), false);
    assert.equal(entregaForaDoCadastro({ origem: 'LOCAL_CLIENTE' }), true);
    assert.equal(entregaForaDoCadastro({ origem: 'PEDIDO' }), true);
});

// ── 1. flag desligada ────────────────────────────────────────────────────────
test('1) flag DESLIGADA: pendentes, concluidas e dashboard sem localEntrega, iguais ao banco SEM linhas, e nenhuma consulta às tabelas do local', async () => {
    const h = montar({ config: DESLIGADO });
    const h0 = null; // eslint-disable-line no-unused-vars
    try {
        let pend, conc, dash;
        await comServidor(async (chamar) => {
            pend = await chamar('GET', '/entregas/pendentes');
            conc = await chamar('GET', '/entregas/concluidas');
            dash = await chamar('GET', '/dashboards/entregador');
        });
        assert.equal(pend.status, 200); assert.equal(conc.status, 200); assert.equal(dash.status, 200);
        for (const r of [pend, conc, dash]) { assert.doesNotMatch(r.texto, /localEntrega/); assert.doesNotMatch(r.texto, /cidadeCadastro/); }
        assert.deepEqual([h.c.pedidoLocal, h.c.clienteLocal, h.c.kit], [0, 0, 0], 'nenhuma consulta às tabelas do local de entrega');
        assert.ok(pend.json.length >= 7 && conc.json.length >= 1);
        // dashboard: parada com as MESMAS chaves de hoje e endereço/ponto do cadastro (inclusive para o cliente com loja)
        const paradas = dash.json.rotaHoje.proximas;
        assert.ok(paradas.length > 0);
        for (const p of paradas) assert.deepEqual(Object.keys(p), ['pedidoId', 'ordem', 'nome', 'endereco', 'gps', 'recebeNaEntrega', 'valor']);
        const pLoja = paradas.find((p) => p.pedidoId === 'pLoja') || paradas[0];
        assert.equal(pLoja.gps, PONTO_ARAQUARI);
        assert.match(pLoja.endereco, /Rua A, 1 — Centro — Araquari/);
        h.restaurar();

        // mesmo resultado com o banco SEM nenhuma linha/loja (prova que desligado não lê nem usa nada do local)
        const h2 = montar({ config: DESLIGADO, locais: [], lojas: [], kits: [] });
        let pend2, conc2, dash2;
        await comServidor(async (chamar) => {
            pend2 = await chamar('GET', '/entregas/pendentes');
            conc2 = await chamar('GET', '/entregas/concluidas');
            dash2 = await chamar('GET', '/dashboards/entregador');
        });
        assert.equal(pend2.texto, pend.texto);
        assert.equal(conc2.texto, conc.texto);
        assert.equal(JSON.stringify(dash2.json.rotaHoje), JSON.stringify(dash.json.rotaHoje));
        h2.restaurar();
    } finally { h.restaurar(); }
});

test('1b) flag LIGADA: pendentes e concluidas trazem localEntrega só de quem vai fora do cadastro (decisão 2: finalizadas incluídas)', async () => {
    const h = montar();
    try {
        await comServidor(async (chamar) => {
            const pend = (await chamar('GET', '/entregas/pendentes')).json;
            const por = Object.fromEntries(pend.map((p) => [p.id, p]));
            assert.equal(por.pLoja.localEntrega.origem, 'LOCAL_CLIENTE');
            assert.equal(por.pLoja.localEntrega.cidade, 'Joinville');
            assert.equal(por.pLoja.localEntrega.ponto, PONTO_LOJA);
            assert.equal(por.pAvulso.localEntrega.origem, 'PEDIDO');
            assert.equal(por.pKit.localEntrega.origem, 'PEDIDO');
            assert.equal(por.pCad.localEntrega, undefined);
            assert.equal(por.pA.localEntrega, undefined);
            const conc = (await chamar('GET', '/entregas/concluidas')).json;
            const e = conc.find((p) => p.id === 'pEntregue');
            assert.equal(e.localEntrega.origem, 'LOCAL_CLIENTE');
            assert.equal(e.localEntrega.cidade, 'Joinville');
        });
    } finally { h.restaurar(); }
});

// ── 2. concluir LOJA ─────────────────────────────────────────────────────────
test('2) concluir LOJA (flag ligada): gps null, nada de sinal/reavaliar/cadastro, carimbo + FOTO da loja, transação com timeout', async () => {
    for (const id of ['pLoja', 'pLojaC']) { // pLojaC = cadastro SEM ponto (antes cairia em SEM_PONTO e perguntaria)
        const h = montar();
        try {
            await comServidor(async (chamar) => {
                const r = await concluir(chamar, id);
                assert.equal(r.status, 200, r.texto);
                assert.equal(r.json.message, 'Entrega Finalizada e Registrada com Sucesso!');
                assert.equal(r.json.gps, null);
            });
            assert.equal(h.chamadas.reavaliar, 0);
            assert.equal(h.chamadas.sinalCreate, 0);
            assert.equal(h.chamadas.clienteUpdate, 0);
            assert.equal(h.chamadas.gpsUpsert, 0);
            assert.deepEqual(h.estado.txOpts, [{ timeout: 20000, maxWait: 10000 }]);
            const l = h.linhaDe(id);
            assert.equal(l.modo, 'LOJA');
            assert.equal(l.destinoConcluido, 'LOCAL_CLIENTE');
            assert.ok(l.concluidoEm instanceof Date);
            assert.deepEqual([l.logradouro, l.numero, l.bairro, l.cidade, l.estado, l.cep, l.pontoGps], ['Rua L', '10', 'Bairro L', 'Joinville', 'SC', '89200-000', PONTO_LOJA]);
            assert.equal(h.estado.pedidos.find((p) => p.id === id).statusEntrega, 'ENTREGUE');
        } finally { h.restaurar(); }
    }
});

// ── 3. AVULSO e Kit ──────────────────────────────────────────────────────────
test('3) concluir AVULSO (com cidade) e Kit com texto de cliente com loja: carimbo PEDIDO, sem foto e sem modo inventado', async () => {
    const h = montar();
    try {
        await comServidor(async (chamar) => {
            let r = await concluir(chamar, 'pAvulso');
            assert.equal(r.status, 200, r.texto); assert.equal(r.json.gps, null);
            r = await concluir(chamar, 'pKit');
            assert.equal(r.status, 200, r.texto); assert.equal(r.json.gps, null);
        });
        assert.equal(h.chamadas.reavaliar, 0);
        assert.equal(h.chamadas.sinalCreate, 0);
        const av = h.linhaDe('pAvulso');
        assert.equal(av.modo, 'AVULSO'); assert.equal(av.destinoConcluido, 'PEDIDO'); assert.ok(av.concluidoEm);
        assert.equal(av.logradouro, null); assert.equal(av.pontoGps, null); // sem foto: o endereço digitado já é o dado
        assert.equal(av.enderecoTexto, 'Rua X, 450, Bairro Y'); assert.equal(av.cidade, 'Joinville');
        const kit = h.linhaDe('pKit');
        assert.ok(kit, 'linha criada só para o carimbo');
        assert.equal(kit.modo, null); assert.equal(kit.destinoConcluido, 'PEDIDO'); assert.equal(kit.logradouro, null);
    } finally { h.restaurar(); }
});

// ── 4. cadastro ──────────────────────────────────────────────────────────────
test('4) concluir no CADASTRO com a flag ligada (escolheu Cadastro / cliente comum): comportamento de hoje, nenhum carimbo', async () => {
    const h = montar();
    try {
        const antes = h.estado.locais.length;
        await comServidor(async (chamar) => {
            for (const [id, status] of [['pCad', 'FORA'], ['pA', 'FORA'], ['pSemPontoE', 'SEM_PONTO']]) {
                const r = await concluir(chamar, id);
                assert.equal(r.status, 200, r.texto);
                assert.equal(r.json.gps.status, status);
                assert.equal(r.json.gps.perguntarNaPorta, true);
            }
        });
        assert.equal(h.chamadas.reavaliar, 3);
        assert.equal(h.estado.locais.length, antes, 'nenhuma linha criada');
        assert.equal(h.linhaDe('pCad').destinoConcluido, null);
    } finally { h.restaurar(); }
});

test('4b) concluir com a flag DESLIGADA, mesmo pedido que tem linha LOJA: tudo como hoje (pergunta na porta, sem carimbo)', async () => {
    const h = montar({ config: DESLIGADO });
    try {
        await comServidor(async (chamar) => {
            const r = await concluir(chamar, 'pLoja');
            assert.equal(r.status, 200, r.texto);
            assert.equal(r.json.gps.perguntarNaPorta, true);
        });
        assert.equal(h.chamadas.reavaliar, 1);
        assert.equal(h.linhaDe('pLoja').destinoConcluido, null);
        assert.equal(h.c.pedidoLocal, 0);
    } finally { h.restaurar(); }
});

// ── 5. carimbo falhando / 6. destino indeterminado ───────────────────────────
test('5) carimbo falhando: a entrega responde 200, gps null, erro só no log, nada desfeito', async () => {
    const h = montar();
    try {
        h.estado.falhaEscrita = true;
        await comServidor(async (chamar) => {
            const r = await concluir(chamar, 'pLoja');
            assert.equal(r.status, 200, r.texto);
            assert.equal(r.json.gps, null);
        });
        assert.equal(h.estado.pedidos.find((p) => p.id === 'pLoja').statusEntrega, 'ENTREGUE', 'a entrega ficou registrada');
        assert.equal(h.chamadas.reavaliar, 0);
        assert.ok(h.chamadas.logs.some((l) => /\[LocalEntrega\] carimbo da entrega/.test(l)), 'registrou o erro no log');
        assert.equal(h.linhaDe('pLoja').destinoConcluido, null);
    } finally { h.restaurar(); }
});

test('6) destino indeterminado (leitura da config estoura): entrega 200, gps null, sem pergunta e sem reavaliar', async () => {
    const h = montar({ config: new Error('banco fora do ar (simulado)') });
    try {
        await comServidor(async (chamar) => {
            const r = await concluir(chamar, 'pA'); // até cliente comum: sem saber o destino, não mexe no ponto
            assert.equal(r.status, 200, r.texto);
            assert.equal(r.json.gps, null);
        });
        assert.equal(h.estado.pedidos.find((p) => p.id === 'pA').statusEntrega, 'ENTREGUE');
        assert.equal(h.chamadas.reavaliar, 0);
        assert.equal(h.chamadas.sinalCreate, 0);
        assert.ok(h.chamadas.logs.some((l) => /destino da entrega indeterminado/.test(l)));
    } finally { h.restaurar(); }
});

// ── 5b-5e. reforço do carimbo (brecha: entrega ENTREGUE em outro local, sem carimbo, voto entrando no ponto do cadastro) ──
test('5b) carimbo falha 1x (banco lento) e passa na nova tentativa imediata: carimbado, entrega 200', async () => {
    const h = montar();
    try {
        h.estado.falhasRestantes = 1;
        await comServidor(async (chamar) => { assert.equal((await concluir(chamar, 'pLoja')).status, 200); });
        assert.equal(h.linhaDe('pLoja').destinoConcluido, 'LOCAL_CLIENTE', 'a 2ª tentativa gravou o carimbo');
        assert.ok(h.chamadas.logs.some((l) => /\[LocalEntrega\] carimbo da entrega/.test(l)), 'a 1ª falha ficou no log');
    } finally { h.restaurar(); }
});

test('5c) carimbo falha nas 2 tentativas imediatas e passa em SEGUNDO PLANO, sem bloquear a resposta', async () => {
    svc._configurarReforco({ ...REFORCO_TESTE, fundoMs: [800, 800] }); // margem larga: a checagem "ainda sem carimbo" não pode correr contra o timer
    const h = montar();
    try {
        h.estado.falhasRestantes = 2; // as duas imediatas falham; a 1ª de segundo plano passa
        let fimResposta = 0; const ini = Date.now();
        await comServidor(async (chamar) => { assert.equal((await concluir(chamar, 'pLoja')).status, 200); fimResposta = Date.now() - ini; });
        assert.equal(h.linhaDe('pLoja').destinoConcluido, null, 'na hora da resposta ainda sem carimbo (segundo plano não bloqueia)');
        assert.ok(await esperar(() => h.linhaDe('pLoja').destinoConcluido === 'LOCAL_CLIENTE', 4000), 'o segundo plano gravou o carimbo');
        assert.ok(!h.chamadas.logs.some((l) => /CARIMBO NÃO GRAVADO/.test(l)));
        assert.ok(fimResposta < 800, `a resposta não esperou o segundo plano (${fimResposta}ms)`);
    } finally { h.restaurar(); svc._configurarReforco(REFORCO_TESTE); }
});

test('5d) carimbo nunca grava: log CARIMBO NÃO GRAVADO com o pedidoId; e entrega estornada no meio NÃO é carimbada depois', async () => {
    svc._configurarReforco({ ...REFORCO_TESTE, fundoMs: [20, 20] });
    const h = montar();
    try {
        h.estado.falhaEscrita = true;
        await comServidor(async (chamar) => { assert.equal((await concluir(chamar, 'pLoja')).status, 200); });
        assert.ok(await esperar(() => h.chamadas.logs.some((l) => /CARIMBO NÃO GRAVADO pedidoId=pLoja/.test(l))), 'log para reconciliar, com o pedidoId');
        assert.equal(h.estado.pedidos.find((p) => p.id === 'pLoja').statusEntrega, 'ENTREGUE', 'a entrega continua registrada');
        h.restaurar();

        // estorno antes do reforço: nada é carimbado (senão carimbo de entrega desfeita ficaria preso)
        svc._configurarReforco({ ...REFORCO_TESTE, fundoMs: [150] });
        const h2 = montar();
        try {
            h2.estado.falhasRestantes = 2;
            await comServidor(async (chamar) => { assert.equal((await concluir(chamar, 'pLoja')).status, 200); });
            h2.estado.pedidos.find((p) => p.id === 'pLoja').statusEntrega = 'PENDENTE'; // estornada
            await new Promise((r) => setTimeout(r, 400));
            assert.equal(h2.linhaDe('pLoja').destinoConcluido, null);
            assert.ok(!h2.chamadas.logs.some((l) => /CARIMBO NÃO GRAVADO/.test(l)));
        } finally { h2.restaurar(); }
    } finally { h.restaurar(); svc._configurarReforco(REFORCO_TESTE); }
});

test('6b) destino incerto que se resolve depois: o segundo plano descobre o destino e carimba (fora) ou não faz nada (cadastro)', async () => {
    svc._configurarReforco({ ...REFORCO_TESTE, fundoMs: [60, 60] });
    const h = montar({ config: new Error('banco fora do ar (simulado)') });
    try {
        await comServidor(async (chamar) => {
            assert.equal((await concluir(chamar, 'pLoja')).status, 200);
            assert.equal((await concluir(chamar, 'pA')).status, 200);
        });
        assert.equal(h.linhaDe('pLoja').destinoConcluido, null);
        h.estado.config = LIGADO; svc._limparCacheConfig(); // o banco voltou
        assert.ok(await esperar(() => h.linhaDe('pLoja').destinoConcluido === 'LOCAL_CLIENTE'), 'pLoja resolveu fora do cadastro e foi carimbada');
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(h.linhaDe('pA'), undefined, 'pA resolveu cadastro: sem carimbo e sem linha');
        assert.ok(!h.chamadas.logs.some((l) => /CARIMBO NÃO GRAVADO/.test(l)));
    } finally { h.restaurar(); svc._configurarReforco(REFORCO_TESTE); }
});

// ── 5e. o carimbo de segundo plano é do CICLO de conclusão em que foi pedido ─────────────────────────────────────────────
test('5e) estorno + RECONCLUSÃO com outro destino (cadastro) dentro da janela: o timer do ciclo velho NÃO carimba por cima', async () => {
    svc._configurarReforco({ ...REFORCO_TESTE, fundoMs: [300] });
    const h = montar();
    try {
        h.estado.falhasRestantes = 2; // as duas imediatas do 1º ciclo falham: o carimbo fica para o segundo plano
        await comServidor(async (chamar) => { assert.equal((await concluir(chamar, 'pLoja')).status, 200); });
        const p = h.estado.pedidos.find((x) => x.id === 'pLoja');
        assert.equal(h.linhaDe('pLoja').destinoConcluido, null);
        // estorno e reconclusão com OUTRO destino (agora o escritório escolheu Cadastro), tudo antes do timer
        p.statusEntrega = 'PENDENTE'; p.dataEntrega = null;
        h.linhaDe('pLoja').modo = 'CADASTRO';
        p.statusEntrega = 'ENTREGUE'; p.dataEntrega = new Date(Date.now() + 60000);
        await new Promise((r) => setTimeout(r, 900));
        assert.equal(h.linhaDe('pLoja').destinoConcluido, null, 'o destino velho (loja) não foi carimbado por cima do ciclo novo');
        assert.ok(!h.chamadas.logs.some((l) => /CARIMBO NÃO GRAVADO/.test(l)), 'não é falha: o ciclo mudou, nada a reconciliar');
    } finally { h.restaurar(); svc._configurarReforco(REFORCO_TESTE); }
});

test('5f) a escrita de segundo plano é atômica no ciclo e nunca sobrescreve carimbo existente', async () => {
    const h = montar();
    try {
        const ciclo = new Date('2026-12-09T14:00:00Z');
        const p = h.estado.pedidos.find((x) => x.id === 'pLoja');
        p.statusEntrega = 'ENTREGUE'; p.dataEntrega = ciclo;
        const local = { origem: 'LOCAL_CLIENTE', endereco: {}, ponto: PONTO_LOJA };

        // (a) mesmo ciclo: grava
        let r = await svc.carimbarConclusaoDoCiclo({ pedidoId: 'pLoja', local, ciclo });
        assert.equal(r.carimbou, true); assert.equal(h.linhaDe('pLoja').destinoConcluido, 'LOCAL_CLIENTE');

        // (b) já carimbado (p.ex. pelo ciclo novo): intocado
        h.linhaDe('pLoja').destinoConcluido = 'PEDIDO';
        r = await svc.carimbarConclusaoDoCiclo({ pedidoId: 'pLoja', local, ciclo });
        assert.equal(r.carimbou, false); assert.equal(h.linhaDe('pLoja').destinoConcluido, 'PEDIDO', 'carimbo existente não é sobrescrito');

        // (c) a conclusão muda ENTRE a leitura da linha e a escrita (o instante do findUnique da linha): a guarda da escrita recusa
        h.linhaDe('pLoja').destinoConcluido = null;
        const origFind = prisma.pedidoLocalEntrega.findUnique;
        prisma.pedidoLocalEntrega.findUnique = async (a) => { const x = await origFind(a); p.dataEntrega = new Date(+ciclo + 60000); return x; };
        r = await svc.carimbarConclusaoDoCiclo({ pedidoId: 'pLoja', local, ciclo });
        prisma.pedidoLocalEntrega.findUnique = origFind;
        assert.equal(r.carimbou, false); assert.equal(r.motivo, 'outro-ciclo');
        assert.equal(h.linhaDe('pLoja').destinoConcluido, null, 'ciclo mudou antes da escrita: nada gravado');
    } finally { h.restaurar(); }
});

test('5g) linha ainda inexistente: ciclo que muda DURANTE a criação desfaz o carimbo recém-criado (e só o dele)', async () => {
    const h = montar();
    try {
        const ciclo = new Date('2026-12-09T14:00:00Z');
        const p = h.estado.pedidos.find((x) => x.id === 'pAvulso');
        p.statusEntrega = 'ENTREGUE'; p.dataEntrega = ciclo;
        h.estado.locais = h.estado.locais.filter((l) => l.pedidoId !== 'pAvulso'); // sem linha lateral
        const local = { origem: 'PEDIDO', endereco: {}, ponto: null };
        const origCreate = prisma.pedidoLocalEntrega.create;
        prisma.pedidoLocalEntrega.create = async (a) => { const x = await origCreate(a); p.dataEntrega = new Date(+ciclo + 60000); return x; };
        const r = await svc.carimbarConclusaoDoCiclo({ pedidoId: 'pAvulso', local, ciclo });
        prisma.pedidoLocalEntrega.create = origCreate;
        assert.equal(r.carimbou, false); assert.equal(r.motivo, 'outro-ciclo');
        assert.equal(h.linhaDe('pAvulso'), undefined, 'carimbo criado para o ciclo velho foi desfeito');
        // sem corrida: cria normalmente
        p.dataEntrega = ciclo;
        r.carimbou = (await svc.carimbarConclusaoDoCiclo({ pedidoId: 'pAvulso', local, ciclo })).carimbou;
        assert.equal(r.carimbou, true); assert.equal(h.linhaDe('pAvulso').destinoConcluido, 'PEDIDO');
    } finally { h.restaurar(); }
});

// ── 7. na-porta ──────────────────────────────────────────────────────────────
const DIR_FOTOS = path.join(__dirname, '../uploads/gps-fachada');
const limparFotos = () => { for (const u of Object.keys(CLIENTES)) fs.rmSync(path.join(DIR_FOTOS, u), { recursive: true, force: true }); };
const naPorta = (chamar, uuid, pedidoId) => {
    const fd = new FormData();
    fd.append('ponto', PONTO_ARAQUARI);
    if (pedidoId !== undefined) fd.append('pedidoId', pedidoId);
    fd.append('foto', new Blob([Buffer.from('foto-falsa')], { type: 'image/jpeg' }), 'porta.jpg');
    return chamar('POST', `/gps-clientes/cliente/${uuid}/na-porta`, null, fd);
};

test('7) na-porta RECUSA entrega fora do cadastro (carimbada ou que resolve fora agora): 409, foto apagada, nada gravado — mesmo com cliente sem ponto', async () => {
    limparFotos();
    const h = montar({ locais: [...LOCAIS(), { pedidoId: 'pCarimboLoja', modo: 'LOJA', destinoConcluido: 'LOCAL_CLIENTE' }, { pedidoId: 'pCarimboPed', modo: 'AVULSO', destinoConcluido: 'PEDIDO' }], pedidos: [...PEDIDOS(), pedido('pCarimboLoja', 'f4C', { statusEntrega: 'ENTREGUE' }), pedido('pCarimboPed', 'f4B', { statusEntrega: 'ENTREGUE' })] });
    try {
        await comServidor(async (chamar) => {
            const casos = [['f4C', 'pCarimboLoja'], ['f4B', 'pCarimboPed'], ['f4B', 'pLoja'], ['f4C', 'pLojaC'], ['f4B', 'pAvulso']];
            for (const [uuid, ped] of casos) {
                const r = await naPorta(chamar, uuid, ped);
                assert.equal(r.status, 409, `${uuid}/${ped}: ${r.texto}`);
                assert.equal(r.json.codigo, 'ENTREGA_FORA_DO_CADASTRO');
            }
        });
        assert.equal(h.chamadas.sinalCreate, 0);
        assert.equal(h.chamadas.gpsUpsert, 0);
        assert.equal(h.chamadas.registrarMudanca.length, 0, 'cliente sem ponto NÃO ganha 1º ponto pela entrega de outro local');
        assert.equal(h.chamadas.reavaliar, 0);
        assert.equal(h.chamadas.unlink.length, 5, 'apagou a foto que o multer gravou, nas 5 recusas');
        for (const f of h.chamadas.unlink) assert.equal(fs.existsSync(f), false);
    } finally { h.restaurar(); limparFotos(); }
});

test('7b) na-porta segue o caminho de hoje: pedido do cadastro, sem pedidoId, pedido de outro cliente, pedido desconhecido, flag desligada', async () => {
    limparFotos();
    const h = montar();
    try {
        await comServidor(async (chamar) => {
            for (const [uuid, ped] of [['f4B', 'pCad'], ['f4A', 'pA'], ['f4A', undefined], ['f4A', 'pLoja' /* é do f4B */], ['f4A', 'nao-existe']]) {
                const r = await naPorta(chamar, uuid, ped);
                assert.equal(r.status, 200, `${uuid}/${ped}: ${r.texto}`);
                assert.equal(r.json.ok, true);
            }
            // cliente sem ponto + pedido do cadastro: o "estou na porta" vira o 1º ponto, como hoje
            const r = await naPorta(chamar, 'f4E', 'pSemPontoE');
            assert.equal(r.status, 200, r.texto);
        });
        assert.equal(h.chamadas.sinalCreate, 6);
        assert.equal(h.chamadas.registrarMudanca.length, 1);
        assert.equal(h.chamadas.registrarMudanca[0].clienteUuid, 'f4E');
        assert.equal(h.chamadas.unlink.length, 0);
    } finally { h.restaurar(); }

    const h2 = montar({ config: DESLIGADO }); // flag desligada: mesmo pedido LOJA (sem carimbo) segue como hoje
    try {
        await comServidor(async (chamar) => {
            const r = await naPorta(chamar, 'f4B', 'pLoja');
            assert.equal(r.status, 200, r.texto);
        });
        assert.equal(h2.chamadas.sinalCreate, 1);
        assert.equal(h2.c.pedidoLocal, 0, 'só olhou o carimbo por findUnique; nenhuma lista do local');
    } finally { h2.restaurar(); limparFotos(); }
});

// ── 8. coletarSinais ─────────────────────────────────────────────────────────
function entregaGps(id, clienteId, diasAtras, ponto, extraMin = 0) {
    const d = new Date(Date.now() - diasAtras * 86400000);
    d.setUTCHours(15, extraMin, 0, 0);
    return { id, clienteId, gpsEntrega: ponto, dataEntrega: d };
}
function montarSinais({ entregas, locais }) {
    const orig = [];
    const trocar = (obj, nome, fn) => { orig.push([obj, nome, obj[nome]]); obj[nome] = fn; };
    const estado = { locais };
    trocar(prisma.appConfig, 'findUnique', async () => null); // sem cerca da empresa
    trocar(prisma.pedido, 'findMany', async ({ where }) => {
        const lista = entregas.map((e) => ({ ...e })).sort((a, b) => a.dataEntrega - b.dataEntrega);
        if (where.OR) return lista; // consulta de detecção de lote: todos os dias envolvidos
        const ids = where.clienteId && where.clienteId.in;
        return lista.filter((e) => !ids || ids.includes(e.clienteId));
    });
    trocar(prisma.pedidoLocalEntrega, 'findMany', async ({ where }) => estado.locais.filter((l) => casa(l, where)).map((l) => ({ pedidoId: l.pedidoId })));
    trocar(prisma.atendimento, 'findMany', async () => []);
    trocar(prisma.clienteGpsSinal, 'findMany', async () => []);
    return () => { for (const [obj, nome, fn] of orig.reverse()) obj[nome] = fn; };
}
const votos = (mapa, uuid) => (mapa.get(uuid) || []).length;

test('8) coletarSinais: carimbada fora do cadastro NÃO vota; pedido SEM linha lateral continua votando (a, b, e)', async () => {
    const entregas = [entregaGps('v1', 'f4B', 1, PONTO_ARAQUARI), entregaGps('v2', 'f4B', 2, PONTO_ARAQUARI), entregaGps('v3', 'f4B', 3, PONTO_ARAQUARI)];
    let restaurar = montarSinais({ entregas, locais: [] });
    try { assert.equal(votos(await gps.coletarSinais(['f4B']), 'f4B'), 3, '(e) sem nenhum carimbo = resultado de hoje'); } finally { restaurar(); }

    restaurar = montarSinais({ entregas, locais: [{ pedidoId: 'v3', modo: 'LOJA', destinoConcluido: 'LOCAL_CLIENTE' }] });
    try { assert.equal(votos(await gps.coletarSinais(['f4B']), 'f4B'), 2, 'v3 carimbada saiu; v1 e v2 (sem linha lateral) votam'); } finally { restaurar(); }

    // linha lateral SEM carimbo (escolha de Cadastro) também continua votando
    restaurar = montarSinais({ entregas, locais: [{ pedidoId: 'v1', modo: 'CADASTRO', destinoConcluido: null }, { pedidoId: 'v3', modo: 'AVULSO', destinoConcluido: 'PEDIDO' }] });
    try { assert.equal(votos(await gps.coletarSinais(['f4B']), 'f4B'), 2); } finally { restaurar(); }
});

test('8c) coletarSinais: a carimbada AINDA participa da detecção de baixa em lote (o outro cliente continua descartado)', async () => {
    // X (carimbada) e Y concluídas no mesmo ponto com 5 min de diferença: as DUAS são "lote". Se a carimbada sumisse antes da
    // detecção, Y passaria a contar como voto legítimo — é exatamente o que este teste impede.
    const entregas = [entregaGps('lx', 'f4B', 1, '-26.3000,-48.7000', 0), entregaGps('ly', 'f4A', 1, '-26.3000,-48.7000', 5)];
    let restaurar = montarSinais({ entregas, locais: [] });
    try {
        const m = await gps.coletarSinais(['f4A', 'f4B']);
        assert.equal(votos(m, 'f4A'), 0); assert.equal(votos(m, 'f4B'), 0); // sem carimbo: lote descarta os dois
    } finally { restaurar(); }
    restaurar = montarSinais({ entregas, locais: [{ pedidoId: 'lx', modo: 'LOJA', destinoConcluido: 'LOCAL_CLIENTE' }] });
    try {
        const m = await gps.coletarSinais(['f4A']); // consulta SÓ do Y: o X só aparece pela 2ª consulta (detecção de lote)
        assert.equal(votos(m, 'f4A'), 0, 'Y continua descartado como lote, mesmo com X carimbado');
    } finally { restaurar(); }
});

test('8d) coletarSinais no modo "saúde geral" (clienteUuids = null): mesmo resultado', async () => {
    const entregas = [entregaGps('v1', 'f4B', 1, PONTO_ARAQUARI), entregaGps('v2', 'f4B', 2, PONTO_ARAQUARI), entregaGps('v3', 'f4B', 3, PONTO_ARAQUARI), entregaGps('w1', 'f4A', 1, '-26.4,-48.6')];
    const restaurar = montarSinais({ entregas, locais: [{ pedidoId: 'v3', modo: 'LOJA', destinoConcluido: 'LOCAL_CLIENTE' }] });
    try {
        const m = await gps.coletarSinais(null);
        assert.equal(votos(m, 'f4B'), 2);
        assert.equal(votos(m, 'f4A'), 1);
    } finally { restaurar(); }
});

test('8e) leitura dos carimbos falhando: Saúde GPS (só leitura) segue fail-OPEN; reavaliação (que GRAVA) é fail-CLOSED — flag ligada ou desligada', async () => {
    const entregas = [entregaGps('v1', 'f4B', 1, PONTO_ARAQUARI), entregaGps('v2', 'f4B', 2, PONTO_ARAQUARI), entregaGps('v3', 'f4B', 3, PONTO_ARAQUARI)];
    for (const config of [DESLIGADO, LIGADO]) {
        const restaurar = montarSinais({ entregas, locais: [{ pedidoId: 'v3', modo: 'LOJA', destinoConcluido: 'LOCAL_CLIENTE' }] });
        const orig = [prisma.pedidoLocalEntrega.findMany, console.error, prisma.cliente.findUnique, prisma.clienteGps.upsert];
        let logs = []; let gravou = 0;
        prisma.appConfig.findUnique = async () => ({ value: config });
        prisma.pedidoLocalEntrega.findMany = async () => { throw new Error('banco lento (simulado)'); };
        prisma.cliente.findUnique = async () => ({ UUID: 'f4B', Ponto_GPS: PONTO_ARAQUARI });
        prisma.clienteGps.upsert = async () => { gravou++; return {}; };
        console.error = (...a) => { logs.push(a.join(' ')); };
        try {
            // (1) chamador só-leitura (Saúde GPS): conjunto vazio, todos votam, log
            const m = await gps.coletarSinais(['f4B']);
            assert.equal(votos(m, 'f4B'), 3, 'sem o conjunto, todos votam (comportamento de antes)');
            assert.ok(logs.some((l) => /leitura dos carimbos de entrega falhou \(votos seguem/.test(l)));

            // (2) chamador que grava (reavaliação): erro propaga, nada é gravado, log explica
            logs = [];
            await assert.rejects(() => gps.coletarSinais(['f4B'], { exigirCarimbos: true }), /banco lento/);
            await assert.rejects(() => gps.reavaliarCliente('f4B'), /banco lento/);
            assert.equal(gravou, 0, 'reavaliação NÃO gravou selo/sugestão sem saber quais entregas foram fora do cadastro');
            assert.ok(logs.some((l) => /reavaliação NÃO feita neste ciclo/.test(l)));
        } finally { console.error = orig[1]; prisma.pedidoLocalEntrega.findMany = orig[0]; prisma.cliente.findUnique = orig[2]; prisma.clienteGps.upsert = orig[3]; restaurar(); }
    }
});

test('8f) com a leitura dos carimbos funcionando, reavaliarCliente grava normalmente e a carimbada não vota', async () => {
    const entregas = [entregaGps('v1', 'f4B', 1, PONTO_ARAQUARI), entregaGps('v2', 'f4B', 2, PONTO_ARAQUARI), entregaGps('v3', 'f4B', 3, PONTO_ARAQUARI)];
    const restaurar = montarSinais({ entregas, locais: [{ pedidoId: 'v3', modo: 'LOJA', destinoConcluido: 'LOCAL_CLIENTE' }] });
    const orig = [prisma.cliente.findUnique, prisma.clienteGps.upsert];
    let gravou = 0;
    prisma.cliente.findUnique = async () => ({ UUID: 'f4B', Ponto_GPS: PONTO_ARAQUARI });
    prisma.clienteGps.upsert = async () => { gravou++; return {}; };
    try {
        await gps.reavaliarCliente('f4B');
        assert.equal(gravou, 1);
    } finally { prisma.cliente.findUnique = orig[0]; prisma.clienteGps.upsert = orig[1]; restaurar(); }
});

// ── 9. estorno ───────────────────────────────────────────────────────────────
test('9) estorno: depois do concluir LOJA zera carimbo e foto (mantém o modo); AVULSO mantém texto/cidade; sem linha lateral funciona', async () => {
    const h = montar();
    try {
        await comServidor(async (chamar) => {
            for (const id of ['pLoja', 'pAvulso', 'pA']) assert.equal((await concluir(chamar, id)).status, 200);
            assert.equal(h.linhaDe('pLoja').destinoConcluido, 'LOCAL_CLIENTE');
            assert.equal(h.linhaDe('pLoja').logradouro, 'Rua L');
            for (const id of ['pLoja', 'pAvulso', 'pA']) {
                const r = await chamar('DELETE', `/entregas/${id}/estorno`);
                assert.equal(r.status, 204, `${id}: ${r.texto}`);
                assert.equal(h.estado.pedidos.find((p) => p.id === id).statusEntrega, 'PENDENTE');
            }
            const l = h.linhaDe('pLoja');
            assert.equal(l.modo, 'LOJA');
            assert.deepEqual([l.destinoConcluido, l.concluidoEm, l.logradouro, l.numero, l.cidade, l.pontoGps], [null, null, null, null, null, null]);
            const a = h.linhaDe('pAvulso');
            assert.deepEqual([a.modo, a.destinoConcluido, a.concluidoEm, a.enderecoTexto, a.cidade], ['AVULSO', null, null, 'Rua X, 450, Bairro Y', 'Joinville']);
            assert.equal(h.linhaDe('pA'), undefined);
            // concluir de novo grava o carimbo/foto outra vez
            assert.equal((await concluir(chamar, 'pLoja')).status, 200);
            assert.equal(h.linhaDe('pLoja').destinoConcluido, 'LOCAL_CLIENTE');
        });
        assert.ok(h.estado.txOpts.every((o) => o.timeout === 20000 && o.maxWait === 10000));
    } finally { h.restaurar(); }
});

// ── 10. prioridade ───────────────────────────────────────────────────────────
test('10) prioridade: fora COM ponto da entrega = 200 mesmo com cliente sem ponto; fora SEM ponto = 400 novo; cadastro = trava de hoje; flag desligada = hoje', async () => {
    const h = montar();
    try {
        await comServidor(async (chamar) => {
            const pri = (id) => chamar('PATCH', `/entregas/${id}/prioridade`, { prioridade: 1 });
            assert.equal((await pri('pLojaC')).status, 200, 'cadastro sem ponto, mas a ENTREGA tem ponto (loja)');
            assert.equal((await pri('pLoja')).status, 200);
            const semPonto = await pri('pLojaD');
            assert.equal(semPonto.status, 400);
            assert.equal(semPonto.json.error, 'A entrega deste pedido (Joinville) não tem localização no mapa. Peça ao escritório para marcar o ponto.');
            assert.equal((await pri('pCad')).status, 200, 'cadastro com ponto');
            const cadSemPonto = await pri('pSemPontoE');
            assert.equal(cadSemPonto.status, 400);
            assert.match(cadSemPonto.json.error, /não possui localização GPS cadastrada/);
            // remover a prioridade não passa pela trava
            assert.equal((await chamar('PATCH', '/entregas/pLojaD/prioridade', { prioridade: null })).status, 200);
        });
    } finally { h.restaurar(); }

    const h2 = montar({ config: DESLIGADO });
    try {
        await comServidor(async (chamar) => {
            const pri = (id) => chamar('PATCH', `/entregas/${id}/prioridade`, { prioridade: 1 });
            assert.equal((await pri('pLojaD')).status, 200, 'desligado: vale o ponto do cadastro (como hoje)');
            const r = await pri('pLojaC');
            assert.equal(r.status, 400);
            assert.match(r.json.error, /não possui localização GPS cadastrada/);
        });
        assert.equal(h2.c.pedidoLocal, 0);
    } finally { h2.restaurar(); }
});

// ── 11. selo do Caixa ────────────────────────────────────────────────────────
test('11) selo do Caixa: fora com ponto = calculado contra o ponto da ENTREGA com alvo LOCAL; fora sem ponto = null; cadastro/balcão como hoje', async () => {
    // selo calculado contra o ponto da loja (não contra o do cadastro)
    const fora = { gpsEntrega: PONTO_LOJA, cliente: { Ponto_GPS: PONTO_ARAQUARI, gps: { balcao: false } }, localEntrega: { origem: 'LOCAL_CLIENTE', ponto: PONTO_LOJA } };
    const s = gps.seloDaEntregaNoCaixa(fora);
    assert.equal(s.alvo, 'LOCAL'); assert.equal(s.status, 'NO_PONTO'); assert.equal(s.distanciaM, 0);
    // a mesma entrega conferida contra o cadastro daria FORA — prova que não usa o cadastro
    assert.equal(gps.seloEntrega(PONTO_LOJA, PONTO_ARAQUARI).status, 'FORA');
    // fora sem ponto da entrega = sem selo (nunca cai no cadastro)
    assert.equal(gps.seloDaEntregaNoCaixa({ ...fora, localEntrega: { origem: 'PEDIDO', ponto: null } }), null);
    // cadastro (ou sem localEntrega = flag desligada): exatamente o selo de hoje, sem `alvo`
    const cad = { gpsEntrega: GPS_LONGE, cliente: { Ponto_GPS: PONTO_ARAQUARI, gps: { balcao: false } } };
    assert.deepEqual(gps.seloDaEntregaNoCaixa(cad), gps.seloEntrega(GPS_LONGE, PONTO_ARAQUARI));
    assert.equal('alvo' in gps.seloDaEntregaNoCaixa(cad), false);
    assert.deepEqual(gps.seloDaEntregaNoCaixa({ ...cad, localEntrega: { origem: 'CADASTRO', faltaEscolher: true } }), gps.seloEntrega(GPS_LONGE, PONTO_ARAQUARI));
    // balcão não mostra selo
    assert.equal(gps.seloDaEntregaNoCaixa({ ...fora, cliente: { Ponto_GPS: PONTO_ARAQUARI, gps: { balcao: true } } }), null);

    // fio completo: o carregador (flag ligada) anexa o local e o selo sai contra o ponto da loja; desligado não anexa nada
    const h = montar();
    try {
        const lista = [{ ...pedido('pEntregue', 'f4B'), gpsEntrega: PONTO_LOJA, cliente: { ...CLIENTES.f4B, gps: { balcao: false } } }];
        await svc.anexarSeLigado(lista);
        assert.equal(gps.seloDaEntregaNoCaixa(lista[0]).alvo, 'LOCAL');
        assert.equal(gps.seloDaEntregaNoCaixa(lista[0]).status, 'NO_PONTO');
    } finally { h.restaurar(); }
    const h2 = montar({ config: DESLIGADO });
    try {
        const lista = [{ ...pedido('pEntregue', 'f4B'), gpsEntrega: PONTO_LOJA, cliente: { ...CLIENTES.f4B, gps: { balcao: false } } }];
        await svc.anexarSeLigado(lista);
        assert.equal(lista[0].localEntrega, undefined);
        assert.deepEqual(gps.seloDaEntregaNoCaixa(lista[0]), gps.seloEntrega(PONTO_LOJA, PONTO_ARAQUARI));
    } finally { h2.restaurar(); }
});

// ── 12. dashboard do entregador ──────────────────────────────────────────────
test('12) dashboard do entregador: fora do cadastro = endereço/ponto do local (nunca do cadastro) + localEntrega; cadastro = objeto idêntico', async () => {
    const h = montar({ pedidos: PEDIDOS().filter((p) => ['pLoja', 'pLojaD', 'pCad', 'pA'].includes(p.id)) }); // a rota mostra só as 4 primeiras paradas
    try {
        await comServidor(async (chamar) => {
            const r = await chamar('GET', '/dashboards/entregador');
            assert.equal(r.status, 200, r.texto);
            const paradas = Object.fromEntries(r.json.rotaHoje.proximas.map((p) => [p.pedidoId, p]));
            const fora = paradas.pLoja;
            assert.equal(fora.gps, PONTO_LOJA);
            assert.match(fora.endereco, /Rua L, 10/);
            assert.doesNotMatch(fora.endereco, /Rua A/);
            assert.equal(fora.localEntrega.origem, 'LOCAL_CLIENTE');
            assert.equal(fora.cidadeCadastro, 'Araquari');
            // fora SEM ponto: gps nulo (não cai no cadastro)
            assert.equal(paradas.pLojaD.gps, null);
            // cadastro: mesmas 7 chaves de sempre e valores do cadastro
            const cad = paradas.pCad || paradas.pA;
            assert.deepEqual(Object.keys(cad), ['pedidoId', 'ordem', 'nome', 'endereco', 'gps', 'recebeNaEntrega', 'valor']);
            assert.equal(cad.gps, PONTO_ARAQUARI);
        });
    } finally { h.restaurar(); }
});

// ── serviço: carimbo ─────────────────────────────────────────────────────────
test('carimbarConclusao: corrida na criação da linha (P2002) relê e atualiza; origem CADASTRO não carimba', async () => {
    const h = montar({ locais: [] });
    try {
        const local = { origem: 'PEDIDO', texto: 'x', endereco: {}, ponto: null, cidade: 'Joinville' };
        let criou = 0;
        h.trocar(prisma.pedidoLocalEntrega, 'create', async ({ data }) => {
            criou++;
            h.estado.locais.push({ ...ROW_VAZIA, pedidoId: data.pedidoId, modo: 'AVULSO' }); // "outra requisição" criou primeiro
            throw Object.assign(new Error('unique'), { code: 'P2002' });
        });
        const r = await svc.carimbarConclusao({ pedidoId: 'pX', local });
        assert.equal(criou, 1); assert.equal(r.carimbou, true);
        assert.equal(h.linhaDe('pX').destinoConcluido, 'PEDIDO');
        assert.deepEqual(await svc.carimbarConclusao({ pedidoId: 'pY', local: { origem: 'CADASTRO' } }), { carimbou: false });
        assert.equal(h.linhaDe('pY'), undefined);
    } finally { h.restaurar(); }
});

test('uploads: o destino da foto do na-porta continua em backend/uploads (volume persistente)', () => {
    const src = fs.readFileSync(path.join(__dirname, '../middlewares/uploadGpsFachadaMiddleware.js'), 'utf8');
    assert.match(src, /path\.join\(__dirname, '\.\.\/uploads\/gps-fachada'/);
});
