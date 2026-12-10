// Banco simulado + cenário da Fatia 5 do Local de entrega (mapa, divisão de cargas e rota).
// Usado por tests/localEntregaFatia5.test.js e por tests/helpers/gerarGoldenFatia5.js.
//
// IMPORTANTE: este arquivo troca `geocodeEndereco` ANTES de carregar as rotas (o embarquesMapa.js desestrutura a função no
// `require`). Quem usa este helper tem que carregá-lo ANTES de `require('../routes/embarquesMapa')`.
//
// O `select`/`include` das consultas é APLICADO de verdade (projeção): campo que a rota não pediu não chega ao código — igual
// ao Prisma real. Assim, esquecer um campo no `select` quebra o teste em vez de passar "por sorte".
process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-de-teste-local-entrega';
const express = require('express');
const jwt = require('jsonwebtoken');
const prisma = require('../../config/database');
const gpsSvc = require('../../services/gpsClientesService');
const osrm = require('../../services/osrmService');
const svc = require('../../services/localEntregaService');
const cargaSeparadaGuard = require('../../services/cargaSeparadaGuard');

// ── "hoje" congelado (instalado antes das rotas) ─────────────────────────────
// A urgência da amostra (ámbar/vermelho) depende do dia de hoje (`getDataReferencia()` sem argumento). Sem congelar, o golden
// gravado num dia deixa de bater no dia seguinte. As rotas desestruturam a função no `require`, então a troca vem ANTES delas.
// Chamada COM argumento continua real. O mesmo vale para o gerador do golden (carrega este helper).
const dataRef = require('../../utils/dataReferenciaBrasilia');
const HOJE_CONGELADO = '2026-12-09';
const getDataReferenciaReal = dataRef.getDataReferencia;
dataRef.getDataReferencia = (data) => (data ? getDataReferenciaReal(data) : HOJE_CONGELADO);

// ── geocodificação falsa (instalada antes das rotas) ─────────────────────────
const ctxGeo = { chamadas: [], fn: null };
gpsSvc.geocodeEndereco = async (args) => { ctxGeo.chamadas.push(args); return ctxGeo.fn ? ctxGeo.fn(args) : { geo: null }; };
// padrão determinístico: acha tudo "perto" de um ponto que depende do logradouro/cidade
const geoPadrao = (a) => {
    const base = String(a.cidade || '').toLowerCase().includes('joinville') ? [-26.30, -48.85] : [-26.38, -48.72];
    const h = (String(a.logradouro || '').length % 7) / 100;
    return { geo: { lat: +(base[0] + h).toFixed(4), lng: +(base[1] - h).toFixed(4) } };
};

const embarquesMapaRouter = require('../../routes/embarquesMapa');
const roteirizacaoRouter = require('../../routes/roteirizacao');

// ── dados do cenário ─────────────────────────────────────────────────────────
const LIGADO = { editor: true, exibir: true, operacao: true, mapa: true, ligadoEm: '2026-12-08T12:00:00.000Z' };
const DESLIGADO = { editor: false, exibir: false, operacao: false, mapa: false };
const PONTO_B = '-26.37,-48.72';        // cadastro de B (Araquari)
const PONTO_A = '-26.40,-48.70';        // cadastro de A (Araquari)
const PONTO_LOJA_B = '-26.3,-48.85';   // loja de B (Joinville)

const clienteBase = (id, extra = {}) => ({
    UUID: id, Nome: `Nome ${id}`, NomeFantasia: `Fantasia ${id}`,
    End_Logradouro: 'Rua A', End_Numero: '1', End_Complemento: null, End_Bairro: 'Centro', End_Cidade: 'Araquari', End_Estado: 'SC', End_CEP: '89245-000',
    Ponto_GPS: PONTO_A, ...extra,
});
const CLIENTES = () => ({
    cA: clienteBase('cA'),                                                    // sem outra loja
    cB: clienteBase('cB', { Ponto_GPS: PONTO_B, End_Logradouro: 'Rua B' }),   // cadastro Araquari com ponto + loja Joinville com ponto
    cC: clienteBase('cC', { Ponto_GPS: null, End_Logradouro: 'Rua C' }),      // cadastro SEM ponto + loja Joinville SEM ponto
    cD: clienteBase('cD', { Ponto_GPS: null, End_Logradouro: 'Rua Dd' }),     // sem ponto, sem loja
});
const lojaDe = (clienteUuid, extra = {}) => ({
    clienteUuid, ativo: true, logradouro: 'Rua L', numero: '10', complemento: null, bairro: 'Bairro L', cidade: 'Joinville', estado: 'SC', cep: '89200-000',
    referencia: null, pontoGps: PONTO_LOJA_B, ativadoEm: new Date('2026-12-05T00:00:00Z'), createdAt: new Date('2026-12-05T00:00:00Z'), updatedAt: new Date('2026-12-05T00:00:00Z'), ...extra,
});
const LOJAS = () => [lojaDe('cB'), lojaDe('cC', { pontoGps: null })];

const CARGAS = () => [
    { id: 'E1', numero: 1, dataSaida: new Date('2026-12-10T15:00:00Z'), versao: 1, ultimaImpressaoVersao: null, responsavelId: 'M1', responsavel: { id: 'M1', nome: 'Motorista Um' } },
    { id: 'E2', numero: 2, dataSaida: new Date('2026-12-10T15:00:00Z'), versao: 1, ultimaImpressaoVersao: null, responsavelId: 'M2', responsavel: { id: 'M2', nome: 'Motorista Dois' } },
];

let _seq = 0;
const pedido = (id, clienteId, extra = {}) => {
    const n = Number(String(id).replace(/\D/g, '')) || ++_seq;
    return {
        id, numero: 1000 + n, clienteId, embarqueId: null, situacaoCA: 'FATURADO', statusEnvio: 'RECEBIDO', especial: false, bonificacao: false,
        cancelado: false, devolucaoFinalizada: false, statusEntrega: 'PENDENTE', prioridadeEntrega: null,
        createdAt: new Date('2026-12-09T10:00:00Z'), dataVenda: new Date(`2026-12-10T12:0${n % 10}:00Z`),
        itens: [{ valor: 10, quantidade: n % 5 + 1 }],
        ...extra,
    };
};
// pedidos "soltos" (sem cliente/embarque aninhados — montados em `montar`)
const PEDIDOS = () => [
    pedido('p1', 'cB'),                                          // B → cadastro (sem linha) — livre
    pedido('p2', 'cB'),                                          // B → outra loja — livre
    pedido('p3', 'cB'),                                          // B → SEM escolha (criado depois da ligação) — livre
    pedido('p4', 'cC'),                                          // C → outra loja SEM ponto — livre
    pedido('p5', 'cB'),                                          // B → outro endereço (Joinville) — livre
    pedido('p6', 'cA'),                                          // A comum — livre
    pedido('p9', 'cD'),                                          // D sem ponto — livre
    pedido('p7', 'cB', { embarqueId: 'E1' }),                    // B → outra loja — na carga E1 (M1)
    pedido('p10', 'cB', { embarqueId: 'E1' }),                   // B cadastro — E1
    pedido('p11', 'cC', { embarqueId: 'E1' }),                   // C cadastro sem ponto — E1
    pedido('p12', 'cA', { embarqueId: 'E1', prioridadeEntrega: 1 }), // A comum com prioridade — E1
    pedido('p8', 'cA', { embarqueId: 'E2', statusEntrega: 'ENTREGUE' }), // A entregue — E2 (travado)
];
const PED_LOCAIS = () => [
    { pedidoId: 'p2', modo: 'LOJA' },
    { pedidoId: 'p4', modo: 'LOJA' },
    { pedidoId: 'p5', modo: 'AVULSO', cidade: 'Joinville', enderecoTexto: 'Rua X, 450, Bairro Y' },
    { pedidoId: 'p7', modo: 'LOJA' },
    { pedidoId: 'p10', modo: 'CADASTRO' },
];
const ROW_VAZIA = { modo: null, logradouro: null, numero: null, complemento: null, bairro: null, cidade: null, estado: null, cep: null, referencia: null, pontoGps: null, enderecoTexto: null, linkLocalizacao: null, destinoConcluido: null, concluidoEm: null };

const AMOSTRAS = () => [{
    id: 'am1', numero: 7, status: 'LIBERADO', embarqueId: null, dataEntrega: new Date('2026-12-10T12:00:00Z'), clienteId: 'cB', leadId: null, createdAt: new Date('2026-12-09T09:00:00Z'), lead: null,
}, { // amostra de LEAD sem ponto GPS (sem cliente → sem endereço): motivo de sempre "sem ponto GPS e sem endereço utilizável no cadastro"
    id: 'am2', numero: 8, status: 'LIBERADO', embarqueId: null, dataEntrega: new Date('2026-12-10T12:00:00Z'), clienteId: null, leadId: 'L1', createdAt: new Date('2026-12-09T09:30:00Z'),
    lead: { nomeEstabelecimento: 'Lead sem ponto', pontoGps: null, cidade: 'Joinville' },
}];
const COBRANCAS = () => [{
    id: 'cb1', status: 'PENDENTE', embarqueId: 'E1', createdAt: new Date('2026-12-09T09:00:00Z'),
    parcela: { numeroParcela: 1, valor: 100, valorPago: 0, valorDescontoTotal: 0, contaReceber: { clienteId: 'cA', pedido: { numero: 1006 }, clienteKey: 'cA' } },
}, { // cobrança SEM cliente (conta sem cliente ligado): mesmo motivo de sempre
    id: 'cb2', status: 'PENDENTE', embarqueId: 'E1', createdAt: new Date('2026-12-09T09:10:00Z'),
    parcela: { numeroParcela: 1, valor: 50, valorPago: 0, valorDescontoTotal: 0, contaReceber: { clienteId: null, pedido: { numero: 1099 }, clienteKey: null } },
}];

// rota salva de M1 (para o GET /roteirizar): p7 e p10 com o gps antigo
const ROTA_SALVA = () => ({
    id: 'rot1', vendedorId: 'M1', createdAt: new Date('2026-12-09T08:00:00Z'), updatedAt: new Date('2026-12-09T08:30:00Z'),
    dadosConfig: { horaSaida: '07:00', tempoParadaMin: 10, lat: -26.2, lng: -48.9 },
    sequencia: [
        { sequencia: 0, pedidoId: 'p7', numero: 1007, clienteId: 'cB', clienteNome: 'Fantasia cB', endereco: 'Rua B, 1, Araquari', gps: { lat: -26.37, lng: -48.72 }, prioridadeEntrega: null, duracaoTrajetoSeg: 700, distanciaMetros: 5500, duracaoTrajetoMin: 12, distanciaKm: '5.5', previsaoChegada: '07:05', previsaoSaida: '07:15' },
        { sequencia: 1, pedidoId: 'p10', numero: 1010, clienteId: 'cB', clienteNome: 'Fantasia cB', endereco: 'Rua B, 1, Araquari', gps: { lat: -26.37, lng: -48.72 }, prioridadeEntrega: null, duracaoTrajetoSeg: 600, distanciaMetros: 5000, duracaoTrajetoMin: 10, distanciaKm: '5.0', previsaoChegada: '07:10', previsaoSaida: '07:20' },
        { sequencia: 2, pedidoId: 'p12', numero: 1012, clienteId: 'cA', clienteNome: 'Fantasia cA', endereco: 'Rua A, 1, Araquari', gps: { lat: -26.4, lng: -48.7 }, prioridadeEntrega: 1, duracaoTrajetoSeg: 300, distanciaMetros: 2000, duracaoTrajetoMin: 5, distanciaKm: '2.0', previsaoChegada: '07:25', previsaoSaida: '07:35' },
    ],
    semGPS: [{ pedidoId: 'p11', numero: 1011, clienteNome: 'Fantasia cC', motivo: 'Sem GPS no cadastro' }],
    resumo: { totalParadas: 2, totalSemGPS: 1, duracaoTotalMin: 60, distanciaTotalKm: '20.0', motorista: 'Motorista Um', recalcularNecessario: false },
});

// outras rotas: M2 (cita só o entregue p8) e M3 (cita só p7 — fica vazia quando p7 é movido)
const rotaSimples = (id, vendedorId, pedidoIds) => ({
    id, vendedorId, createdAt: new Date('2026-12-09T08:00:00Z'), updatedAt: new Date('2026-12-09T08:30:00Z'),
    dadosConfig: { horaSaida: '07:00', tempoParadaMin: 10, lat: -26.2, lng: -48.9 },
    sequencia: pedidoIds.map((pid, i) => ({ sequencia: i + 1, pedidoId: pid, numero: 1, clienteId: 'cA', clienteNome: 'x', endereco: 'y', gps: { lat: -26.4, lng: -48.7 }, prioridadeEntrega: null, duracaoTrajetoSeg: 60, distanciaMetros: 1000, duracaoTrajetoMin: 1, distanciaKm: '1.0', previsaoChegada: '07:01', previsaoSaida: '07:11' })),
    semGPS: [], resumo: { totalParadas: pedidoIds.length, totalSemGPS: 0, duracaoTotalMin: 30, distanciaTotalKm: '10.0', motorista: 'x', recalcularNecessario: false },
});
const ROTAS = () => [ROTA_SALVA(), rotaSimples('rot2', 'M2', ['p8']), rotaSimples('rot3', 'M3', ['p7'])];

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

// ── o banco simulado ─────────────────────────────────────────────────────────
function montar({ config = DESLIGADO, pedLocais = PED_LOCAIS(), lojas = LOJAS(), kits = [], pedidos, clientes = CLIENTES(), cargas = CARGAS(), amostras = AMOSTRAS(), cobrancas = COBRANCAS(), rotas = ROTAS(), geocode = geoPadrao, osrmFalha = false } = {}) {
    const orig = [];
    const trocar = (obj, nome, fn) => { orig.push([obj, nome, obj[nome]]); obj[nome] = fn; };
    const c = { pedidoLocal: 0, clienteLocal: 0, kit: 0, pedidoFindMany: 0, appConfig: 0, queryRaw: 0 };
    const e = {
        config, clientes, cargas, amostras, cobrancas, rotas, lojas, kits, pedLocais: pedLocais.map((l) => ({ ...ROW_VAZIA, ...l })),
        pedidos: (pedidos || PEDIDOS()),
        rotaUpdates: [], rotaDeletes: [], rotaUpserts: [], pedidoUpdates: [], logs: [], txOpts: [], falhaLocal: null, falhaConfig: null, osrmChamadas: [],
        falhaRotaWrite: false,
    };
    const embarquePorId = () => new Map(e.cargas.map((x) => [x.id, x]));
    // pedido completo (cliente e embarque aninhados), cópia nova a cada leitura
    const completo = (p) => {
        const emb = p.embarqueId ? embarquePorId().get(p.embarqueId) : null;
        return { ...copia(p), cliente: copia(e.clientes[p.clienteId]), embarque: emb ? { numero: emb.numero, responsavelId: emb.responsavelId } : null };
    };

    svc._limparCacheConfig();
    ctxGeo.chamadas.length = 0;
    ctxGeo.fn = geocode;

    trocar(prisma.appConfig, 'findUnique', async () => { c.appConfig++; if (e.falhaConfig) throw new Error('banco lento (config simulado)'); return e.config ? { value: copia(e.config) } : null; });
    trocar(prisma.appConfig, 'upsert', async ({ update }) => { e.config = update.value; return {}; });
    trocar(prisma.vendedor, 'findUnique', async ({ where }) => ({ id: where.id, nome: where.id === 'M1' ? 'Motorista Um' : where.id, ativo: true, acessoExterno: false, permissoes: { admin: true }, email: 'x@y.z', login: 'x' }));
    trocar(prisma.deliveryStatus, 'findMany', async () => []);
    trocar(prisma.embarque, 'findMany', async ({ where, select } = {}) => {
        let lista = e.cargas;
        if (where && where.id && where.id.in) lista = lista.filter((x) => where.id.in.includes(x.id));
        return lista.map((x) => {
            const base = copia(x);
            base._count = {
                pedidos: e.pedidos.filter((p) => p.embarqueId === x.id && !p.cancelado).length,
                amostras: e.amostras.filter((a) => a.embarqueId === x.id).length,
                cobrancasRota: e.cobrancas.filter((cb) => cb.embarqueId === x.id).length,
            };
            return select ? projetar(base, select) : base;
        });
    });
    trocar(prisma.embarque, 'count', async ({ where }) => e.cargas.filter((x) => where.id.in.includes(x.id)).length);
    trocar(prisma.embarque, 'update', async ({ where }) => ({ ...copia(e.cargas.find((x) => x.id === where.id)), versao: 2 }));
    trocar(prisma.embarque, 'findUnique', async ({ where }) => copia(e.cargas.find((x) => x.id === where.id)));
    trocar(prisma.embarqueVersaoLog, 'create', async () => ({}));
    trocar(cargaSeparadaGuard, 'cargasJaSeparadas', async () => new Map());

    trocar(prisma.pedido, 'findMany', async (args = {}) => {
        c.pedidoFindMany++;
        const { where = {} } = args;
        let lista;
        if (where.id && where.id.in) lista = e.pedidos.filter((p) => where.id.in.includes(p.id));
        else if (where.embarque && where.embarque.responsavelId) {
            lista = e.pedidos.filter((p) => p.embarqueId && embarquePorId().get(p.embarqueId)?.responsavelId === where.embarque.responsavelId && p.statusEntrega === where.statusEntrega);
        } else if (where.embarqueId === null) lista = e.pedidos.filter((p) => !p.embarqueId && !p.cancelado && p.statusEntrega === 'PENDENTE');
        else if (where.embarqueId && where.embarqueId.in) lista = e.pedidos.filter((p) => where.embarqueId.in.includes(p.embarqueId) && !p.cancelado);
        else if (typeof where.clienteId === 'string') { // pedidosAfetadosPelaLoja
            lista = e.pedidos.filter((p) => p.clienteId === where.clienteId && p.statusEntrega === where.statusEntrega && !p.cancelado);
        } else if (where.clienteId && where.clienteId.in) {
            lista = e.pedidos.filter((p) => where.clienteId.in.includes(p.clienteId) && (!where.statusEntrega || p.statusEntrega === where.statusEntrega) && (!where.embarqueId || p.embarqueId));
        } else lista = [];
        return lista.map((p) => {
            const out = aplicarConsulta(completo(p), args);
            // relações pedidas por `select` que o simulado guarda em outras tabelas
            if (args.select && args.select.localEntrega) { const l = e.pedLocais.find((x) => x.pedidoId === p.id); out.localEntrega = l ? copia(l) : null; }
            if (args.select && args.select.kitFestaPedido) { const k = e.kits.find((x) => x.pedidoId === p.id); out.kitFestaPedido = k ? copia(k) : null; }
            return out;
        });
    });
    trocar(prisma.pedido, 'findUnique', async ({ where, select }) => { const p = e.pedidos.find((x) => x.id === where.id); return p ? aplicarConsulta(completo(p), { select }) : null; });
    trocar(prisma.pedido, 'update', async ({ where, data }) => { const p = e.pedidos.find((x) => x.id === where.id); Object.assign(p, data); e.pedidoUpdates.push({ id: where.id, data }); return copia(p); });
    trocar(prisma.pedido, 'updateMany', async ({ where, data }) => {
        const p = e.pedidos.find((x) => x.id === where.id && (where.embarqueId === undefined || (x.embarqueId || null) === where.embarqueId));
        if (!p) return { count: 0 };
        Object.assign(p, data); e.pedidoUpdates.push({ id: p.id, data }); return { count: 1 };
    });
    trocar(prisma.amostra, 'findMany', async (args = {}) => e.amostras.map((a) => aplicarConsulta({ ...copia(a), cliente: a.clienteId ? copia(e.clientes[a.clienteId]) : null }, args)));
    trocar(prisma.cobrancaRota, 'findMany', async (args = {}) => e.cobrancas.map((cb) => {
        const full = copia(cb);
        const chaveCli = cb.parcela.contaReceber.clienteKey || cb.parcela.contaReceber.clienteId;
        full.parcela.contaReceber.cliente = chaveCli ? copia(e.clientes[chaveCli]) : null;
        return aplicarConsulta(full, args);
    }));
    trocar(prisma.cliente, 'findMany', async ({ where, select }) => (where.UUID.in || []).map((id) => aplicarConsulta(e.clientes[id], { select })));
    trocar(prisma.cliente, 'findUnique', async ({ where, select }) => (e.clientes[where.UUID] ? aplicarConsulta(e.clientes[where.UUID], { select }) : null));

    // tabelas do local de entrega (contadas: com a flag desligada NINGUÉM pode consultar)
    const mesmo = (a, b) => ((a instanceof Date && b instanceof Date) ? a.getTime() === b.getTime() : a === b);
    const bump = (l) => { l.updatedAt = new Date((l.updatedAt ? l.updatedAt.getTime() : 0) + 1000); };
    trocar(prisma.pedidoLocalEntrega, 'findMany', async ({ where } = {}) => {
        c.pedidoLocal++;
        if (e.falhaLocal) throw new Error('banco lento (local simulado)');
        const w = where || {};
        const ids = (w.pedidoId && w.pedidoId.in) || null;
        const rel = w.pedido && w.pedido.is;
        return e.pedLocais
            .filter((l) => !ids || ids.includes(l.pedidoId))
            .filter((l) => !w.modo || l.modo === w.modo)
            .filter((l) => !rel || (() => { const p = e.pedidos.find((x) => x.id === l.pedidoId); return p && p.clienteId === rel.clienteId && p.statusEntrega === rel.statusEntrega; })())
            .map(copia);
    });
    trocar(prisma.pedidoLocalEntrega, 'findUnique', async ({ where }) => { const l = e.pedLocais.find((x) => x.pedidoId === where.pedidoId); return l ? copia(l) : null; });
    trocar(prisma.pedidoLocalEntrega, 'create', async ({ data }) => { const l = { ...ROW_VAZIA, ...data, updatedAt: new Date('2026-12-09T09:00:00Z') }; e.pedLocais.push(l); return copia(l); });
    trocar(prisma.pedidoLocalEntrega, 'update', async ({ where, data }) => { const l = e.pedLocais.find((x) => x.pedidoId === where.pedidoId); Object.assign(l, data); bump(l); return copia(l); });
    trocar(prisma.pedidoLocalEntrega, 'updateMany', async ({ where, data }) => {
        const alvo = e.pedLocais.filter((l) => (where.pedidoId === undefined || (where.pedidoId.in ? where.pedidoId.in.includes(l.pedidoId) : l.pedidoId === where.pedidoId))
            && (where.updatedAt === undefined || mesmo(l.updatedAt, where.updatedAt)) && (where.modo === undefined || l.modo === where.modo));
        alvo.forEach((l) => { Object.assign(l, data); bump(l); });
        return { count: alvo.length };
    });
    trocar(prisma.pedidoLocalEntrega, 'deleteMany', async ({ where }) => {
        const fora = e.pedLocais.filter((l) => l.pedidoId === where.pedidoId && (where.updatedAt === undefined || mesmo(l.updatedAt, where.updatedAt)));
        e.pedLocais = e.pedLocais.filter((l) => !fora.includes(l));
        return { count: fora.length };
    });
    trocar(prisma.auditLog, 'create', async () => ({}));
    trocar(prisma.clienteLocalEntregaLog, 'create', async () => ({}));
    trocar(prisma.clienteLocalEntrega, 'findUnique', async ({ where }) => { const l = e.lojas.find((x) => x.clienteUuid === where.clienteUuid); return l ? copia(l) : null; });
    trocar(prisma.clienteLocalEntrega, 'create', async ({ data }) => { const l = { updatedAt: new Date('2026-12-09T09:00:00Z'), ...data }; e.lojas.push(l); return copia(l); });
    trocar(prisma.clienteLocalEntrega, 'updateMany', async ({ where, data }) => {
        const alvo = e.lojas.filter((l) => l.clienteUuid === where.clienteUuid && (where.updatedAt === undefined || mesmo(l.updatedAt, where.updatedAt)) && (where.ativo === undefined || l.ativo === where.ativo));
        alvo.forEach((l) => { Object.assign(l, data); bump(l); });
        return { count: alvo.length };
    });
    trocar(prisma.clienteLocalEntrega, 'findMany', async ({ where }) => {
        c.clienteLocal++;
        if (e.falhaLocal) throw new Error('banco lento (lojas simulado)');
        return e.lojas.filter((l) => (!where.clienteUuid || (where.clienteUuid.in || []).includes(l.clienteUuid)) && (where.ativo === undefined || l.ativo === where.ativo)).map(copia);
    });
    trocar(prisma.kitFestaPedido, 'findMany', async ({ where }) => { c.kit++; return e.kits.filter((k) => where.pedidoId.in.includes(k.pedidoId)).map(copia); });

    // roteirizações salvas
    const rotaPorId = (id) => e.rotas.find((r) => r.id === id);
    trocar(prisma.roteirizacao, 'findUnique', async ({ where }) => { const r = e.rotas.find((x) => x.vendedorId === where.vendedorId); return r ? copia(r) : null; });
    trocar(prisma.roteirizacao, 'findMany', async ({ where } = {}) => {
        const w = where || {};
        const casa = (r, f) => (f.vendedorId && f.vendedorId.in ? f.vendedorId.in.includes(r.vendedorId) : true) && (f.id && f.id.in ? f.id.in.includes(r.id) : true);
        const lista = e.rotas.filter((r) => (w.OR ? w.OR.some((f) => casa(r, f)) : casa(r, w)));
        return lista.map(copia);
    });
    trocar(prisma.roteirizacao, 'update', async ({ where, data }) => {
        if (e.falhaRotaWrite) throw new Error('banco lento (rota simulado)');
        const r = rotaPorId(where.id); e.rotaUpdates.push({ id: where.id, data: copia(data) }); Object.assign(r, copia(data)); return copia(r);
    });
    trocar(prisma.roteirizacao, 'updateMany', async ({ where, data }) => {
        if (e.falhaRotaWrite) throw new Error('banco lento (rota simulado)');
        const r = rotaPorId(where.id);
        if (!r || (where.updatedAt !== undefined && !mesmo(r.updatedAt, where.updatedAt))) return { count: 0 };
        e.rotaUpdates.push({ id: where.id, data: copia(data) }); Object.assign(r, copia(data)); bump(r);
        return { count: 1 };
    });
    trocar(prisma.roteirizacao, 'delete', async ({ where }) => { e.rotaDeletes.push(where.id); e.rotas = e.rotas.filter((r) => r.id !== where.id); return {}; });
    trocar(prisma.roteirizacao, 'upsert', async ({ where, update, create }) => {
        e.rotaUpserts.push({ where, update: copia(update), create: copia(create) });
        const r = e.rotas.find((x) => x.vendedorId === where.vendedorId);
        if (r) Object.assign(r, copia(update)); else e.rotas.push({ id: `rot-${e.rotas.length + 1}`, ...copia(create) });
        return {};
    });
    trocar(prisma, '$queryRaw', async (strings, ...vals) => {
        c.queryRaw++;
        const ids = vals[0] || [];
        const cita = (arr) => Array.isArray(arr) && arr.some((i) => i && ids.includes(i.pedidoId));
        return e.rotas.filter((r) => cita(r.sequencia) || cita(r.semGPS)).map((r) => ({ id: r.id }));
    });
    trocar(prisma, '$transaction', async (cb, opts) => { e.txOpts.push(opts); return cb(prisma); });
    trocar(prisma.deliveryStatus, 'findMany', async () => []);

    // OSRM simulado: distância/tempo em linha reta (determinístico); ordem da viagem = ordem recebida
    const parse = (s) => String(s).split(';').map((x) => { const [lng, lat] = x.split(',').map(Number); return { lat, lng }; });
    const km = (a, b) => osrm.haversineKm(a, b);
    trocar(osrm, 'table', async (coords) => {
        e.osrmChamadas.push(['table', coords]);
        if (osrmFalha) throw new Error('osrm fora (simulado)');
        const p = parse(coords);
        return { code: 'Ok', durations: p.map((a) => p.map((b) => (a === b ? 0 : Math.round(km(a, b) * 90)))) };
    });
    trocar(osrm, 'trip', async (coords) => {
        e.osrmChamadas.push(['trip', coords]);
        if (osrmFalha) throw new Error('osrm fora (simulado)');
        const p = parse(coords);
        let dist = 0; for (let i = 0; i < p.length - 1; i++) dist += km(p[i], p[i + 1]) * 1000;
        return { code: 'Ok', waypoints: p.map((_, i) => ({ waypoint_index: i })), trips: [{ distance: dist, duration: dist / 11, geometry: { coordinates: p.map((x) => [x.lng, x.lat]) } }] };
    });
    trocar(osrm, 'route', async (coords) => {
        e.osrmChamadas.push(['route', coords]);
        if (osrmFalha) throw new Error('osrm fora (simulado)');
        const p = parse(coords);
        const legs = []; for (let i = 0; i < p.length - 1; i++) { const m = km(p[i], p[i + 1]) * 1000; legs.push({ distance: m, duration: m / 11 }); }
        const distancia = legs.reduce((s, l) => s + l.distance, 0);
        return { code: 'Ok', routes: [{ distance: distancia, duration: distancia / 11, legs }] };
    });
    trocar(console, 'error', (...a) => { e.logs.push(a.join(' ')); });
    trocar(console, 'log', () => {});

    const restaurar = () => { for (const [obj, nome, fn] of orig.reverse()) obj[nome] = fn; svc._limparCacheConfig(); };
    return { c, e, restaurar, trocar, geoChamadas: ctxGeo.chamadas };
}

// ── servidor HTTP de teste ───────────────────────────────────────────────────
async function comServidor(fn) {
    const app = express();
    app.use(express.json());
    app.use('/api/embarques', embarquesMapaRouter);
    app.use('/api/roteirizar', roteirizacaoRouter);
    const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const auth = { Authorization: `Bearer ${jwt.sign({ id: 'admin' }, process.env.JWT_SECRET)}`, 'Content-Type': 'application/json' };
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
    mapa: ['GET', '/embarques/mapa?data=2026-12-10'],
    sugerir: ['POST', '/embarques/sugerir-divisao', { data: '2026-12-10', embarqueIds: ['E1', 'E2'], horaSaida: '07:00', tempoParadaMin: 10 }],
    estimar: ['POST', '/embarques/estimar-rotas', {
        grupos: [
            { embarqueId: 'E1', itens: [{ tipo: 'pedido', id: 'p1' }, { tipo: 'pedido', id: 'p2' }, { tipo: 'pedido', id: 'p5' }, { tipo: 'amostra', id: 'am1' }, { tipo: 'amostra', id: 'am2' }, { tipo: 'cobranca', id: 'cb2' }] },
            { embarqueId: 'E2', pedidoIds: ['p4', 'p6', 'p9', 'p3'] },
        ], horaSaida: '07:00', tempoParadaMin: 10,
    }],
    roteirizar: ['POST', '/roteirizar', { lat: -26.2, lng: -48.9, horaSaida: '07:00', tempoParadaMin: 10, vendedorId: 'M1' }],
    roteirizarGet: ['GET', '/roteirizar?vendedorId=M1'],
    aplicar: ['POST', '/embarques/aplicar-divisao', {
        atribuicoes: [{ tipo: 'pedido', id: 'p7', embarqueId: 'E2' }],
        esperado: [{ tipo: 'pedido', id: 'p7', embarqueIdAtual: 'E1' }],
    }],
};
const chamarReq = (chamar, nome) => { const [m, u, b] = REQS[nome]; return chamar(m, u, b); };

module.exports = {
    montar, comServidor, REQS, chamarReq, LIGADO, DESLIGADO, PONTO_B, PONTO_A, PONTO_LOJA_B, geoPadrao, lojaDe, pedido, clienteBase, ROTA_SALVA, ROTAS, rotaSimples, ROW_VAZIA,
    CLIENTES, LOJAS, PEDIDOS, PED_LOCAIS, CARGAS, AMOSTRAS, COBRANCAS,
};
