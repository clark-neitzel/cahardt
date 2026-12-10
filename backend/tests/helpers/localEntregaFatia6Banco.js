// Banco simulado + cenário da Fatia 6 do Local de entrega (cidades do resto do sistema + agenda).
// Usado por tests/localEntregaFatia6.test.js e por tests/helpers/gerarGoldenFatia6.js.
//
// O `select`/`include` das consultas é APLICADO de verdade (projeção): campo que a rota não pediu não chega ao código — igual
// ao Prisma real. Assim, esquecer um campo no `select` quebra o teste em vez de passar "por sorte".
//
// IMPORTANTE: este arquivo NÃO usa nada que seja novo da Fatia 6 (precisa rodar também contra o HEAD da Fatia 5, que é como o
// golden foi gerado). Só mocka o prisma e chama as rotas/serviços que já existiam.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-de-teste-local-entrega';
const express = require('express');
const jwt = require('jsonwebtoken');
const prisma = require('../../config/database');
const svc = require('../../services/localEntregaService');

const entregasRouter = require('../../routes/entregas');
const dashboardsRouter = require('../../routes/dashboards');
const separacaoRouter = require('../../routes/separacaoCarga');
const conferenciaMotoristaRouter = require('../../routes/conferenciaMotorista');
const verificarAuth = require('../../middlewares/authMiddleware');
const conferenciaCarga = require('../../services/conferenciaCargaService');
const gcal = require('../../services/googleCalendarService');

const LIGADO = { editor: true, exibir: true, operacao: true, mapa: true, ligadoEm: '2026-12-08T12:00:00.000Z' };
const DESLIGADO = { editor: false, exibir: false, operacao: false, mapa: false };
const PONTO_A = '-26.40,-48.70';
const PONTO_B = '-26.37,-48.72';
const PONTO_LOJA_B = '-26.3,-48.85';

// ── dados do cenário ─────────────────────────────────────────────────────────
const clienteBase = (id, extra = {}) => ({
    UUID: id, Nome: `Nome ${id}`, NomeFantasia: `Fantasia ${id}`, Documento: '12345678000199', Telefone: '4733330000', Telefone_Celular: '47999990000', Telefone_Comercial: null,
    End_Logradouro: 'Rua A', End_Numero: '1', End_Complemento: null, End_Bairro: 'Centro', End_Cidade: 'Araquari', End_Estado: 'SC', End_CEP: '89245-000',
    Ponto_GPS: PONTO_A, ...extra,
});
const CLIENTES = () => ({
    cA: clienteBase('cA'),                                                  // sem outra loja
    cB: clienteBase('cB', { Ponto_GPS: PONTO_B, End_Logradouro: 'Rua B' }), // cadastro Araquari + loja Joinville
});
const lojaDe = (clienteUuid, extra = {}) => ({
    clienteUuid, ativo: true, logradouro: 'Rua L', numero: '10', complemento: null, bairro: 'Bairro L', cidade: 'Joinville', estado: 'SC', cep: '89200-000',
    referencia: null, pontoGps: PONTO_LOJA_B, enderecoTexto: null, ativadoEm: new Date('2026-12-05T00:00:00Z'), createdAt: new Date('2026-12-05T00:00:00Z'), updatedAt: new Date('2026-12-05T00:00:00Z'), ...extra,
});
const LOJAS = () => [lojaDe('cB')];

const CARGAS = () => [
    { id: 'E1', numero: 1, dataSaida: new Date('2026-12-10T15:00:00Z'), versao: 1, ultimaImpressaoVersao: null, responsavelId: 'M1', responsavel: { id: 'M1', nome: 'Motorista Um' } },
];

const produto = (id, nome) => ({ id, nome, unidade: 'UN', quantidadePorCaixa: 10 });
const PROD = [produto('pr1', 'Coxinha'), produto('pr2', 'Esfiha')];

let _seq = 0;
const pedido = (id, clienteId, extra = {}) => {
    const n = Number(String(id).replace(/\D/g, '')) || ++_seq;
    return {
        id, numero: 2000 + n, clienteId, embarqueId: 'E1', situacaoCA: 'FATURADO', statusEnvio: 'RECEBIDO', especial: false, bonificacao: false,
        cancelado: false, devolucaoFinalizada: false, statusEntrega: 'PENDENTE', prioridadeEntrega: null, canalOrigem: null,
        nfeChave: null, nfeNumero: null, cargaConferidaEm: null, cargaConferidaPorId: null, cargaConferidaPorNome: null, cargaConferidaOrigem: null,
        nomeCondicaoPagamento: 'Pix', tipoPagamento: 'PIX', opcaoCondicaoPagamento: null, observacoes: null, gpsEntrega: null, divergenciaPagamento: false,
        createdAt: new Date('2026-12-09T10:00:00Z'), dataVenda: new Date('2026-12-10T00:00:00Z'), horaEntrega: '10:00', dataEntrega: null,
        itens: [
            { quantidade: n % 3 + 1, valor: 10, descricao: null, produto: PROD[0] },
            { quantidade: 2, valor: 5, descricao: null, produto: PROD[1] },
        ],
        ...extra,
    };
};
// q1..q6 pendentes na carga E1; q7/q8 já entregues (aparecem no gerencial)
const PEDIDOS = () => [
    pedido('q1', 'cB'),                                                                           // B → cadastro escolhido
    pedido('q2', 'cB', { nfeChave: CHAVE_Q2 }),                                                    // B → outra loja (Joinville) — bipe por chave da NF-e
    pedido('q3', 'cB', { especial: true }),                                                       // B → outro endereço (Joinville) — especial (bipe por ZZ)
    pedido('q4', 'cB'),                                                                           // B → SEM escolha (criado depois da ligação) = "falta escolher"
    pedido('q5', 'cB', { createdAt: new Date('2026-12-03T10:00:00Z') }),                          // B → anterior à loja = cadastro
    pedido('q6', 'cA'),                                                                           // A comum
    pedido('q7', 'cB', { statusEntrega: 'ENTREGUE', dataEntrega: new Date('2026-12-09T13:00:00Z'), gpsEntrega: PONTO_LOJA_B }), // B entregue na loja
    pedido('q8', 'cA', { statusEntrega: 'ENTREGUE', dataEntrega: new Date('2026-12-09T14:00:00Z') }),                          // A entregue
];
const ROW_VAZIA = { modo: null, logradouro: null, numero: null, complemento: null, bairro: null, cidade: null, estado: null, cep: null, referencia: null, pontoGps: null, enderecoTexto: null, linkLocalizacao: null, destinoConcluido: null, concluidoEm: null };
const PED_LOCAIS = () => [
    { pedidoId: 'q1', modo: 'CADASTRO' },
    { pedidoId: 'q2', modo: 'LOJA' },
    { pedidoId: 'q3', modo: 'AVULSO', cidade: 'Joinville', enderecoTexto: 'Rua X, 450, Bairro Y' },
    { pedidoId: 'q7', modo: 'LOJA', destinoConcluido: 'LOCAL_CLIENTE', concluidoEm: new Date('2026-12-09T13:00:00Z'), logradouro: 'Rua L', numero: '10', bairro: 'Bairro L', cidade: 'Joinville', estado: 'SC', cep: '89200-000', pontoGps: PONTO_LOJA_B },
];

// chave de NF-e de 44 dígitos com DV válido (bipe por chave do pedido q2)
const CHAVE_Q2 = '42121234567890000199550010000200201000000003';

// ── projeção de select/include (como o Prisma) ───────────────────────────────
const copia = (v) => (v === undefined ? undefined : structuredClone(v));
function projetar(obj, sel) {
    if (obj == null) return obj;
    if (Array.isArray(obj)) return obj.map((o) => projetar(o, sel));
    if (!sel || sel === true) return copia(obj);
    const out = {};
    for (const [k, v] of Object.entries(sel)) {
        if (!v) continue;
        if (k === '_count') continue;
        if (!(k in obj)) continue;
        if (v === true) out[k] = copia(obj[k]);
        else if (v.select) out[k] = projetar(obj[k], v.select);
        else out[k] = copia(obj[k]);
    }
    return out;
}
function incluir(obj, inc) {
    const out = copia(obj);
    for (const [k, v] of Object.entries(inc || {})) {
        if (!(k in obj)) continue;
        out[k] = v && v.select ? projetar(obj[k], v.select) : copia(obj[k]);
    }
    return out;
}
const aplicarConsulta = (obj, { select, include } = {}) => (select ? projetar(obj, select) : include ? incluir(obj, include) : copia(obj));

// where simples (igualdade, in, not) — o bastante para as consultas destas rotas
function casa(obj, where = {}) {
    return Object.entries(where).every(([k, v]) => {
        if (k === 'OR' || k === 'AND' || k === 'embarque' || k === 'cliente') return true; // filtros de relação: tratados por quem chama
        if (v && typeof v === 'object' && !(v instanceof Date)) {
            if ('in' in v) return v.in.includes(obj[k]);
            if ('not' in v) return v.not === null ? obj[k] != null : obj[k] !== v.not;
            return true;
        }
        return obj[k] === v;
    });
}

// ── o banco simulado ─────────────────────────────────────────────────────────
function montar({ config = DESLIGADO, pedLocais = PED_LOCAIS(), lojas = LOJAS(), kits = [], pedidos = PEDIDOS(), clientes = CLIENTES(), cargas = CARGAS() } = {}) {
    const orig = [];
    const trocar = (obj, nome, fn) => { orig.push([obj, nome, obj[nome]]); obj[nome] = fn; };
    const c = { pedidoLocal: 0, clienteLocal: 0, kit: 0, appConfig: 0 };
    const e = {
        config, clientes, cargas, lojas, kits, pedidos, pedLocais: pedLocais.map((l) => ({ ...ROW_VAZIA, ...l })),
        logs: [], pedidoUpdates: [], embarqueUpdates: [], versaoLogs: [], falhaLocal: null, falhaConfig: null, gcalConfig: null,
        deliveryNoQuadro: [], eventos: [], rotaMarcas: [],
    };
    const emb = (id) => e.cargas.find((x) => x.id === id) || null;
    const kitDe = (id) => e.kits.find((k) => k.pedidoId === id) || null;
    // pedido completo (relações aninhadas), cópia nova a cada leitura
    const completo = (p) => {
        const em = p.embarqueId ? emb(p.embarqueId) : null;
        return {
            ...copia(p), cliente: copia(e.clientes[p.clienteId]),
            embarque: em ? { id: em.id, numero: em.numero, responsavelId: em.responsavelId, responsavel: copia(em.responsavel) } : null,
            vendedor: { id: 'v1', nome: 'Vendedor Um' }, pagamentosReais: [], itensDevolvidos: [], entregasDiretas: [],
            kitFestaPedido: kitDe(p.id) ? copia(kitDe(p.id)) : null,
        };
    };

    svc._limparCacheConfig();

    trocar(prisma.appConfig, 'findUnique', async ({ where }) => {
        if (where.key === 'gcal_config') return e.gcalConfig ? { value: copia(e.gcalConfig) } : null;
        c.appConfig++;
        if (e.falhaConfig) throw new Error('banco lento (config simulado)');
        return e.config ? { value: copia(e.config) } : null;
    });
    trocar(prisma.appConfig, 'upsert', async ({ update }) => { e.config = update.value; return {}; });
    trocar(prisma.vendedor, 'findUnique', async ({ where }) => ({ id: where.id, nome: where.id === 'M1' ? 'Motorista Um' : where.id, ativo: true, acessoExterno: false, permissoes: { admin: true }, email: 'x@y.z', login: 'x' }));
    trocar(prisma.cliente, 'findMany', async ({ where, select }) => (where.UUID.in || []).map((id) => aplicarConsulta(e.clientes[id], { select })));
    trocar(prisma.cliente, 'findUnique', async ({ where, select }) => (e.clientes[where.UUID] ? aplicarConsulta(e.clientes[where.UUID], { select }) : null));

    // tabelas do local de entrega (contadas: com a flag desligada NINGUÉM pode consultar)
    trocar(prisma.pedidoLocalEntrega, 'findMany', async ({ where } = {}) => {
        c.pedidoLocal++;
        if (e.falhaLocal) throw new Error('banco lento (local simulado)');
        const ids = (where && where.pedidoId && where.pedidoId.in) || null;
        return e.pedLocais.filter((l) => !ids || ids.includes(l.pedidoId)).map(copia);
    });
    trocar(prisma.pedidoLocalEntrega, 'findUnique', async ({ where }) => { const l = e.pedLocais.find((x) => x.pedidoId === where.pedidoId); return l ? copia(l) : null; });
    // gravação do local do pedido (o gancho da Fatia 6 reage a ela)
    const mesmo = (a, b) => ((a instanceof Date && b instanceof Date) ? a.getTime() === b.getTime() : a === b);
    const bump = (l) => { l.updatedAt = new Date((l.updatedAt ? l.updatedAt.getTime() : 0) + 1000); };
    trocar(prisma.pedidoLocalEntrega, 'create', async ({ data }) => { const l = { ...ROW_VAZIA, ...data, updatedAt: new Date('2026-12-09T09:00:00Z') }; e.pedLocais.push(l); return copia(l); });
    trocar(prisma.pedidoLocalEntrega, 'updateMany', async ({ where, data }) => {
        const alvo = e.pedLocais.filter((l) => l.pedidoId === where.pedidoId && (where.updatedAt === undefined || mesmo(l.updatedAt, where.updatedAt)));
        alvo.forEach((l) => { Object.assign(l, data); bump(l); });
        return { count: alvo.length };
    });
    trocar(prisma.pedidoLocalEntrega, 'deleteMany', async ({ where }) => {
        const fora = e.pedLocais.filter((l) => l.pedidoId === where.pedidoId && (where.updatedAt === undefined || mesmo(l.updatedAt, where.updatedAt)));
        e.pedLocais = e.pedLocais.filter((l) => !fora.includes(l));
        return { count: fora.length };
    });
    trocar(prisma.clienteLocalEntrega, 'findUnique', async ({ where }) => { const l = e.lojas.find((x) => x.clienteUuid === where.clienteUuid); return l ? copia(l) : null; });
    trocar(prisma.clienteLocalEntrega, 'findMany', async ({ where }) => {
        c.clienteLocal++;
        if (e.falhaLocal) throw new Error('banco lento (lojas simulado)');
        return e.lojas.filter((l) => (!where.clienteUuid || (where.clienteUuid.in || []).includes(l.clienteUuid)) && (where.ativo === undefined || l.ativo === where.ativo)).map(copia);
    });
    trocar(prisma.kitFestaPedido, 'findMany', async ({ where }) => { c.kit++; return e.kits.filter((k) => where.pedidoId.in.includes(k.pedidoId)).map(copia); });

    // pedidos
    const ordemNome = (a, b) => String((a.cliente || {}).NomeFantasia || '').localeCompare(String((b.cliente || {}).NomeFantasia || ''));
    trocar(prisma.pedido, 'findMany', async (args = {}) => {
        const { where = {} } = args;
        let lista;
        if (where.id && where.id.in) {
            const extra = {};
            for (const k of ['statusEntrega', 'cancelado', 'embarqueId']) if (where[k] !== undefined) extra[k] = where[k];
            lista = e.pedidos.filter((p) => where.id.in.includes(p.id) && casa(p, extra));
        } else if (typeof where.embarqueId === 'string') { // conferência da carga (itens e candidatos por número)
            lista = e.pedidos.filter((p) => p.embarqueId === where.embarqueId && (where.numero === undefined || p.numero === where.numero));
        } else if (where.statusEntrega && where.statusEntrega.not) { // gerencial
            lista = e.pedidos.filter((p) => p.statusEntrega !== where.statusEntrega.not);
        } else if (where.statusEntrega === 'PENDENTE' && where.embarque && where.embarque.responsavelId) { // dashboard (pendentes) ou prioridades do motorista
            lista = where.prioridadeEntrega ? [] : e.pedidos.filter((p) => p.statusEntrega === 'PENDENTE' && p.embarqueId && emb(p.embarqueId).responsavelId === where.embarque.responsavelId);
        } else if (where.statusEntrega && where.statusEntrega.in) { // dashboard (concluídas de hoje)
            lista = e.pedidos.filter((p) => where.statusEntrega.in.includes(p.statusEntrega) && p.embarqueId && emb(p.embarqueId).responsavelId === where.embarque.responsavelId);
        } else lista = [];
        const cheios = lista.map(completo);
        if (Array.isArray(args.orderBy) ? args.orderBy.some((o) => o.cliente) : false) cheios.sort(ordemNome);
        if (args.orderBy && args.orderBy.numero === 'asc') cheios.sort((a, b) => a.numero - b.numero);
        return cheios.map((p) => aplicarConsulta(p, args));
    });
    trocar(prisma.pedido, 'findUnique', async ({ where, select, include }) => { const p = e.pedidos.find((x) => x.id === where.id); return p ? aplicarConsulta(completo(p), { select, include }) : null; });
    trocar(prisma.pedido, 'findFirst', async ({ where, select }) => {
        const p = e.pedidos.find((x) => (where.nfeChave === undefined || x.nfeChave === where.nfeChave)
            && (where.numero === undefined || x.numero === where.numero)
            && (where.especial === undefined || x.especial === where.especial)
            && (where.bonificacao === undefined || x.bonificacao === where.bonificacao));
        return p ? aplicarConsulta(completo(p), { select }) : null;
    });
    trocar(prisma.pedido, 'count', async ({ where = {} } = {}) => {
        if (where.statusEntrega && where.statusEntrega.not) return e.pedidos.filter((p) => p.statusEntrega !== where.statusEntrega.not).length; // gerencial
        if (typeof where.embarqueId === 'string') return e.pedidos.filter((p) => p.embarqueId === where.embarqueId && casa(p, { cargaConferidaEm: where.cargaConferidaEm })).length;
        return 0;
    });
    trocar(prisma.pedido, 'groupBy', async () => []);
    trocar(prisma.pedido, 'update', async ({ where, data }) => { const p = e.pedidos.find((x) => x.id === where.id); Object.assign(p, data); e.pedidoUpdates.push({ id: where.id, data: copia(data) }); return copia(p); });
    trocar(prisma.pedido, 'updateMany', async ({ where, data }) => {
        const p = e.pedidos.find((x) => x.id === where.id && (where.embarqueId === undefined || (x.embarqueId || null) === where.embarqueId) && (where.cargaConferidaEm === undefined || x.cargaConferidaEm === where.cargaConferidaEm));
        if (!p) return { count: 0 };
        Object.assign(p, data); e.pedidoUpdates.push({ id: p.id, data }); return { count: 1 };
    });
    trocar(prisma.amostra, 'findMany', async () => []);
    trocar(prisma.amostra, 'count', async () => 0);
    trocar(prisma.notaFiscalApp, 'findFirst', async ({ where }) => { const p = e.pedidos.find((x) => x.nfeChave && x.nfeChave === where.chave); return p ? { pedidoId: p.id } : null; });
    trocar(prisma.separacaoCarga, 'findUnique', async () => null);
    trocar(prisma.conferenciaMotoristaCarga, 'findUnique', async () => null);

    trocar(prisma.embarque, 'findUnique', async ({ where, select }) => {
        const x = emb(where.id);
        if (!x) return null;
        const pend = e.pedidos.filter((p) => p.embarqueId === x.id && !p.cancelado && !p.devolucaoFinalizada && p.statusEntrega === 'PENDENTE').map(completo).sort(ordemNome);
        const cheio = { ...copia(x), amostras: [], pedidos: pend };
        return select ? projetar(cheio, select) : cheio;
    });
    trocar(prisma.embarque, 'update', async ({ where, data }) => {
        const x = emb(where.id);
        if (data && data.versao && data.versao.increment) x.versao += data.versao.increment;
        e.embarqueUpdates.push({ id: where.id, data: copia(data) });
        return { versao: x.versao };
    });
    trocar(prisma.embarqueVersaoLog, 'create', async ({ data }) => { e.versaoLogs.push(copia(data)); return {}; });
    trocar(prisma.auditLog, 'create', async () => ({}));

    // Delivery / agenda
    trocar(prisma.deliveryStatus, 'findMany', async () => e.deliveryNoQuadro.map((id) => ({ pedidoId: id })));
    trocar(prisma.deliveryStatus, 'findUnique', async ({ where }) => (e.deliveryNoQuadro.includes(where.pedidoId) ? { etapa: 'PEDIDO' } : null));

    // rotas salvas (a marca da Fatia 5 roda junto)
    trocar(prisma.roteirizacao, 'findMany', async () => []);
    trocar(prisma, '$queryRaw', async () => []);
    trocar(prisma, '$transaction', async (cb) => cb(prisma));
    trocar(console, 'error', (...a) => { e.logs.push(a.join(' ')); });
    trocar(console, 'log', () => {});

    const restaurar = () => { for (const [obj, nome, fn] of orig.reverse()) obj[nome] = fn; svc._limparCacheConfig(); };
    return { c, e, restaurar, trocar };
}

// ── servidor HTTP de teste ───────────────────────────────────────────────────
async function comServidor(fn) {
    const app = express();
    app.use(express.json());
    app.use('/api/entregas', entregasRouter);
    app.use('/api/dashboards', dashboardsRouter);
    app.use('/api/separacao-carga', verificarAuth, separacaoRouter);
    app.use('/api/conferencia-motorista', verificarAuth, conferenciaMotoristaRouter);
    const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const auth = { Authorization: `Bearer ${jwt.sign({ id: 'M1' }, process.env.JWT_SECRET)}`, 'Content-Type': 'application/json' };
    const chamar = async (metodo, caminho, body) => {
        const r = await fetch(`http://127.0.0.1:${srv.address().port}/api${caminho}`, { method: metodo, headers: auth, body: body ? JSON.stringify(body) : undefined });
        const texto = await r.text();
        let json = null; try { json = JSON.parse(texto); } catch (_) { /* sem corpo */ }
        return { status: r.status, texto, json };
    };
    try { return await fn(chamar); } finally { srv.close(); }
}

// ── as requisições do "golden" (as MESMAS no HEAD e depois das mudanças) ─────
const REQS = {
    separacao: ['GET', '/separacao-carga/cargas/E1/baixar'],
    confMotorista: ['GET', '/conferencia-motorista/cargas/E1/baixar'],
    gerencial: ['GET', '/entregas/gerencial'],
    detalheQ2: ['GET', '/entregas/q7'],   // entrega concluída na loja (a foto fica gravada)
    detalheQ8: ['GET', '/entregas/q8'],
    dashboard: ['GET', '/dashboards/entregador?responsavelId=M1'],
    prioridadeQ2: ['PATCH', '/entregas/q2/prioridade', { prioridade: 1 }],
    prioridadeQ6: ['PATCH', '/entregas/q6/prioridade', { prioridade: 1 }],
    prioridadeQ1: ['PATCH', '/entregas/q1/prioridade', { prioridade: 1 }],
};
const chamarReq = (chamar, nome) => { const [m, u, b] = REQS[nome]; return chamar(m, u, b); };

// Remove o que muda a cada execução (relógio) para a comparação ser exata
function normalizar(valor) {
    if (Array.isArray(valor)) return valor.map(normalizar);
    if (valor && typeof valor === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(valor)) {
            if (k === 'agora' || k === 'hojeISO') { out[k] = 'RELOGIO'; continue; }
            if (k === 'conferidaEm' && v) { out[k] = 'RELOGIO'; continue; }
            out[k] = normalizar(v);
        }
        return out;
    }
    return valor;
}

// Conferência da carga (bipe) — a MESMA sequência no HEAD e depois. Devolve { itens, bipes[] }.
const BIPES = ['2001', CHAVE_Q2, 'ZZ2003', '2004', '2005', '2006', '2001', '2007'];
async function rodarConferenciaCarga() {
    const saida = { itens: normalizar(await conferenciaCarga.itensDaCarga('E1')), bipes: [] };
    for (const texto of BIPES) {
        const r = await conferenciaCarga.biparNaCarga({ embarqueId: 'E1', texto, usuario: { id: 'M1', nome: 'Motorista Um' }, origem: 'DIGITADO' });
        saida.bipes.push({ texto, r: normalizar(r) });
    }
    saida.faltantes = normalizar(await conferenciaCarga.faltantesDaCarga('E1'));
    return saida;
}

// Strings do evento da agenda — a MESMA função, os MESMOS pedidos, no HEAD e depois
function eventosDaAgenda(banco) {
    const out = {};
    for (const id of ['q1', 'q2', 'q3', 'q4', 'q6']) {
        const p = banco.e.pedidos.find((x) => x.id === id);
        const cheio = { ...structuredClone(p), cliente: structuredClone(banco.e.clientes[p.clienteId]), vendedor: { nome: 'Vendedor Um' } };
        out[id] = gcal._montarPedidoDelivery(cheio, 'PEDIDO');
    }
    return out;
}

module.exports = {
    montar, comServidor, REQS, chamarReq, normalizar, rodarConferenciaCarga, eventosDaAgenda, aplicarConsulta,
    LIGADO, DESLIGADO, PONTO_A, PONTO_B, PONTO_LOJA_B, lojaDe, pedido, clienteBase, ROW_VAZIA, CHAVE_Q2,
    CLIENTES, LOJAS, PEDIDOS, PED_LOCAIS, CARGAS, BIPES,
};
