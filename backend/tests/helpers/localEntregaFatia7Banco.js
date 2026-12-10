// Banco simulado + cenário da Fatia 7 (API da Ana /api/ia-consulta/v1 — Local de entrega).
// Usado por tests/localEntregaFatia7.test.js e por tests/helpers/gerarGoldenFatia7.js.
//
// O prisma é um Proxy EM MEMÓRIA colocado no lugar de config/database ANTES dos serviços serem carregados: nada toca banco
// de verdade (nem o hardt_local). `select` das consultas é APLICADO (projeção) como no Prisma real, então esquecer um campo
// no select quebra o teste. Chamada a um método sem handler devolve o vazio do método (findMany → [], findFirst/findUnique →
// null, count → 0) e fica registrada em `e.naoTratadas`.
//
// IMPORTANTE: a parte "cenário + requisições do golden" NÃO usa nada novo da Fatia 7 (precisa rodar também contra o HEAD da
// Fatia 6, que é como o golden foi gerado). Os handlers de ESCRITA (congeladosPedido.updateMany, clienteLocalEntrega.create…)
// existem para os testes novos e simplesmente não são chamados pelos fluxos do golden.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-de-teste-local-entrega-f7';
process.env.IA_WHATSAPP_API_KEY = 'chave-teste-ia-fatia7';
const path = require('path');
const { mock } = require('node:test');
const { stubModule, limparCacheContendo } = require('./mockPrisma');
const express = require('express');
const { startTestServer } = require('./httpServer');

const RAIZ = path.join(__dirname, '../..');
const DATABASE_MODULE = path.join(RAIZ, 'config/database.js');
const ROUTER = path.join(RAIZ, 'routes/iaConsultaRoutes.js');
const AGORA = '2026-12-10T15:00:00.000Z'; // quinta-feira

const LIGADO = { editor: true, exibir: true, operacao: true, mapa: true, ligadoEm: '2026-12-08T12:00:00.000Z' };
const LIGADO_SEM_EDITOR = { editor: false, exibir: true, operacao: true, mapa: true, ligadoEm: '2026-12-08T12:00:00.000Z' };
const DESLIGADO = { editor: false, exibir: false, operacao: false, mapa: false };

const T = { A: '47999990001', B: '47999990002', C: '47999990003', D: '47999990004', NOVO: '47988887777' };
const CPF_VALIDO = '52998224725';

// ── dados do cenário ─────────────────────────────────────────────────────────
const clienteBase = (id, extra = {}) => ({
    UUID: id, Ativo: true, Nome: `Razao ${id} Ltda`, NomeFantasia: `Fantasia ${id}`, Documento: '12345678000199',
    Telefone: null, Telefone_Celular: null, Telefone_Comercial: null, whatsapp: null,
    End_Logradouro: 'Rua das Palmeiras', End_Numero: '120', End_Complemento: null, End_Bairro: 'Centro', End_Cidade: 'Araquari', End_Estado: 'SC', End_CEP: '89245-000',
    Ponto_GPS: '-26.40,-48.70', Condicao_de_pagamento: 'T1', Dia_de_entrega: 'QUI,SEX', Dia_de_venda: 'TER', idVendedor: 'v1',
    vendedor: { nome: 'Vendedor Um', ativo: true, nomeVendedorBotHardt: null }, categoriaCliente: null, ...extra,
});
const CLIENTES = () => ({
    cA: clienteBase('cA', { Documento: '11111111000191', Telefone_Celular: T.A }),                                       // sem outra loja
    cB: clienteBase('cB', { Documento: '22222222000192', Telefone_Celular: T.B, End_Logradouro: 'Rua B', End_Numero: '5' }), // cadastro Araquari + loja Joinville
    cC: clienteBase('cC', { Documento: '33333333000193', Telefone_Celular: T.C }),                                       // mesmo telefone de cD (ambíguo)
    cD: clienteBase('cD', { Documento: '44444444000194', Telefone_Celular: T.C }),
    cE: clienteBase('cE', { Documento: '55555555000195', Telefone_Celular: T.D, End_Logradouro: null, End_Numero: null, End_Bairro: null, End_Cidade: null, End_Estado: null, End_CEP: null }), // cadastro sem endereço
});
const lojaDe = (clienteUuid, extra = {}) => ({
    clienteUuid, ativo: true, logradouro: 'Rua dos Ipês', numero: '450', complemento: null, bairro: 'América', cidade: 'Joinville', estado: 'SC', cep: '89201-000',
    referencia: 'ao lado do posto', pontoGps: '-26.30,-48.85', selo: null, sugestao: null, seloEm: null,
    ativadoEm: new Date('2026-12-01T00:00:00Z'), createdAt: new Date('2026-12-01T00:00:00Z'), updatedAt: new Date('2026-12-01T00:00:00Z'), ...extra,
});
const LOJAS = () => [lojaDe('cB')];

const PRODUTOS = {
    pr1: { id: 'pr1', nome: 'Coxinha de Frango 1kg', codigo: 'C1', unidade: 'CX', valorVenda: 24, ativo: true, estoqueDisponivel: 100, imagens: [], categoriaProduto: null, quantidadePorCaixa: 10, ean: null, descricao: '' },
};
const CP = () => [{
    id: 'cp1', produtoId: 'pr1', ativo: true, ordem: 1, destaque: false, nomeSite: null, descricaoSite: null, precoCongelados: 24, unidadesPorCaixa: 10, embalagem: 'caixa',
    produto: { ...PRODUTOS.pr1, congeladosProduto: undefined },
}];
const itemPedido = (qtd) => ({ produtoId: 'pr1', valor: 24, quantidade: qtd, promocaoId: null, produto: { ...PRODUTOS.pr1, congeladosProduto: CP()[0] } });

let _seq = 0;
const pedidoBase = (id, numero, clienteId, extra = {}) => ({
    id, numero, clienteId, dataVenda: new Date('2026-12-17T00:00:00Z'), dataEntrega: null, statusEntrega: 'PENDENTE', especial: false, bonificacao: false, cancelado: false,
    canalOrigem: 'SITE_CONGELADOS', nfeNumero: null, createdAt: new Date(`2026-12-0${(++_seq % 8) + 1}T10:00:00Z`), observacoes: null, devolucaoFinalizada: false,
    statusEnvio: 'RECEBIDO', embarqueId: null, situacaoCA: 'FATURADO',
    congeladosPedido: null, kitFestaPedido: null, observacoesAdicionais: [], embarque: null, itens: [itemPedido(5)], ...extra,
});
const PEDIDOS = () => {
    _seq = 0;
    return [
        pedidoBase('p1', 1001, 'cB', { congeladosPedido: { numero: 7, origem: 'WHATSAPP_IA', observacaoInterna: null, observacoesAdicionais: [] } }),   // B → outra loja (linha LOJA)
        pedidoBase('p2', 1002, 'cB', { dataVenda: new Date('2026-12-03T00:00:00Z'), statusEntrega: 'ENTREGUE', dataEntrega: new Date('2026-12-03T14:00:00Z'), canalOrigem: null }),
        pedidoBase('p3', 1003, 'cB', { canalOrigem: 'KIT_FESTA', dataVenda: new Date('2026-12-18T00:00:00Z'), kitFestaPedido: { observacoesAdicionais: [] } }), // B → Kit Festa
        pedidoBase('p4', 1004, 'cA', { canalOrigem: null }),                                                                                           // A comum
        pedidoBase('p5', 1005, 'cB', { canalOrigem: null, embarqueId: 'E1', embarque: { responsavel: { nome: 'Motorista' } } }),                         // B em carga
        pedidoBase('p6', 1005, 'cB', { canalOrigem: null, especial: true }),                                                                            // mesmo número do p5 (ZZ#), aberto
        pedidoBase('p7', 1010, 'cB', { canalOrigem: null, dataVenda: new Date('2026-12-19T00:00:00Z') }),                                                // B sem escolha, criado depois da ligação
        pedidoBase('p8', 1011, 'cB', { canalOrigem: null, dataVenda: new Date('2026-12-19T00:00:00Z'), createdAt: new Date('2026-11-20T10:00:00Z') }), // B anterior à loja
        pedidoBase('p9', 1012, 'cB', { canalOrigem: null, dataVenda: new Date('2026-12-19T00:00:00Z'), statusEntrega: 'PENDENTE', cancelado: true }),
        pedidoBase('p10', 1013, 'cA', { canalOrigem: null, dataVenda: new Date('2026-12-19T00:00:00Z') }),
    ];
};
const ROW_VAZIA = { modo: null, logradouro: null, numero: null, complemento: null, bairro: null, cidade: null, estado: null, cep: null, referencia: null, pontoGps: null, enderecoTexto: null, linkLocalizacao: null, destinoConcluido: null, concluidoEm: null, atualizadoPorId: null, atualizadoPorNome: null, updatedAt: new Date('2026-12-02T09:00:00Z') };
const PED_LOCAIS = () => [
    { pedidoId: 'p1', modo: 'LOJA' },
    { pedidoId: 'p3', modo: 'AVULSO', cidade: 'Joinville', enderecoTexto: 'Rua X, 80, Centro' },
    { pedidoId: 'p5', modo: 'CADASTRO' },
    { pedidoId: 'p6', modo: 'AVULSO', cidade: 'Joinville', enderecoTexto: 'Rua Velha, 9, Centro' },
];
const itemFila = (qtd, n) => ({ id: `fi${n}`, congeladosProdutoId: 'cp1', nomeProduto: 'Coxinha de Frango 1kg', quantidade: qtd, unidadesPorCaixa: 10, precoUnitario: 24, promocaoId: null, nomePromocao: null, congeladosProduto: { ...CP()[0], produto: { ...PRODUTOS.pr1, congeladosProduto: CP()[0] } } });
const filaBase = (id, numero, doc, extra = {}) => ({
    id, numero, congeladosClienteId: `cc-${doc}`, nomeCliente: 'x', documentoCliente: doc, telefoneCliente: null, status: 'AGUARDANDO', modo: 'entrega', total: 120, subtotal: 120,
    totalCaixas: 5, dataEntrega: new Date('2026-12-17T00:00:00Z'), createdAt: new Date('2026-12-09T10:00:00Z'), observacoes: null, observacaoInterna: null, origem: 'WHATSAPP_IA',
    tabelaPrecoId: 'T1', idempotencyKey: null, pedidoId: null, localEntrega: null, observacoesAdicionais: [], pedido: null, itens: [itemFila(5, id)], ...extra,
});
const FILA = () => [
    filaBase('f1', 8, '22222222000192', { localEntrega: { modo: 'LOJA' } }),                                   // B aberta, escolheu a loja
    filaBase('f2', 6, '22222222000192', { status: 'CONVERTIDO', pedidoId: 'p1', pedido: { observacoesAdicionais: [] } }),
    filaBase('f3', 9, '11111111000191'),                                                                       // A aberta, sem escolha
    filaBase('f4', 10, '22222222000192', { localEntrega: { modo: 'AVULSO', endereco: { texto: 'Rua XV, 80, Centro', cidade: 'Joinville', linkLocalizacao: null } } }),
    filaBase('f5', 11, '22222222000192', { status: 'RECUSADO' }),
    filaBase('f6', 12, '22222222000192', { modo: 'retirada' }),
];

// ── projeção de select/include (como o Prisma) ───────────────────────────────
const copia = (v) => (v === undefined ? undefined : structuredClone(v));
function projetar(obj, sel) {
    if (obj == null) return obj;
    if (Array.isArray(obj)) return obj.map((o) => projetar(o, sel));
    if (!sel || sel === true) return copia(obj);
    const out = {};
    for (const [k, v] of Object.entries(sel)) {
        if (!v) continue;
        if (!(k in obj)) continue;
        if (v === true) out[k] = copia(obj[k]);
        else if (v.select) out[k] = projetar(obj[k], v.select);
        else if (v.where && Array.isArray(obj[k])) out[k] = obj[k].filter((o) => !v.where.origem || o.origem === v.where.origem).map((o) => projetar(o, v.select));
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
const aplicar = (obj, { select, include } = {}) => (select ? projetar(obj, select) : include ? incluir(obj, include) : copia(obj));

// where simples: igualdade, in, not, gte, lt
function casa(obj, where = {}) {
    return Object.entries(where).every(([k, v]) => {
        if (k === 'OR' || k === 'AND' || v === undefined) return true;
        if (v && typeof v === 'object' && !(v instanceof Date)) {
            if ('in' in v) return v.in.includes(obj[k]);
            if ('not' in v) return v.not === null ? obj[k] != null : obj[k] !== v.not;
            if ('gte' in v) return new Date(obj[k]).getTime() >= new Date(v.gte).getTime();
            return true;
        }
        return obj[k] === v;
    });
}

// ── o banco simulado ─────────────────────────────────────────────────────────
function montar({ config = DESLIGADO, clientes = CLIENTES(), lojas = LOJAS(), pedidos = PEDIDOS(), pedLocais = PED_LOCAIS(), fila = FILA(), contas = null } = {}) {
    mock.timers.enable({ apis: ['Date'], now: new Date(AGORA) });
    const c = { pedidoLocal: 0, clienteLocal: 0, kit: 0, appConfigLocal: 0, filaCreate: 0, pedLocalWrite: 0, clienteLocalWrite: 0, filaUpdate: 0, auditLog: 0, fuClienteLocal: 0, fuPedidoLocal: 0, fuCliente: 0, fuCongCliente: 0 };
    const e = {
        config, clientes, lojas, pedidos, pedLocais: pedLocais.map((l) => ({ ...ROW_VAZIA, ...l })), fila,
        contas: contas || [
            { id: 'cc-22222222000192', clienteUuid: 'cB', documento: '22222222000192', nome: 'Fantasia cB', telefone: T.B },
            { id: 'cc-11111111000191', clienteUuid: 'cA', documento: '11111111000191', nome: 'Fantasia cA', telefone: T.A },
        ],
        logs: [], audits: [], lojaLogs: [], naoTratadas: [], falhaConfig: false, falhaLocal: false, cpSeq: 100, uuidSeq: 0, corridaLoja: null, corridaFila: null, etapas: {},
        carga: { E1: { id: 'E1' } },
    };
    const orig = [];
    const trocar = (obj, nome, fn) => { orig.push([obj, nome, obj[nome]]); obj[nome] = fn; };
    const filaDoc = (f) => f.documentoCliente;
    const donoDaFila = (f, where) => {
        const ors = where && where.OR;
        if (!ors) return true;
        return ors.some((o) => (o.documentoCliente ? f.documentoCliente === o.documentoCliente
            : o.congeladosCliente ? e.contas.some((cc) => cc.id === f.congeladosClienteId && cc.clienteUuid === o.congeladosCliente.clienteUuid) : false));
    };
    const filaCompleta = (f) => ({ ...copia(f), congeladosCliente: e.contas.find((cc) => cc.id === f.congeladosClienteId) || null });

    const modelos = {
        appConfig: {
            findUnique: async ({ where }) => {
                if (where.key === 'local_entrega_config') {
                    c.appConfigLocal++;
                    if (e.falhaConfig) throw new Error('banco lento (config simulado)');
                    return e.config ? { value: copia(e.config) } : null;
                }
                return null;
            },
            upsert: async ({ update }) => { e.config = update.value; return {}; },
        },
        cliente: {
            findMany: async () => Object.values(e.clientes).filter((x) => x.Ativo !== false).map(copia),
            findUnique: async ({ where, select, include }) => (c.fuCliente++, e.clientes[where.UUID] ? aplicar(e.clientes[where.UUID], { select, include }) : null),
        },
        tabelaPreco: {
            findUnique: async ({ where }) => (where.id === 'T1' ? { id: 'T1', nomeCondicao: '7 dias', acrescimoPreco: 0, valorMinimo: 50, permiteEspecial: false, permitePedido: true, qtdParcelas: 1, parcelasDias: '7', tipoPagamento: 'BOLETO' } : null),
        },
        vendedor: { findUnique: async () => ({ maxDescontoFlex: 10, nome: 'Vendedor Um', ativo: true, nomeVendedorBotHardt: null }) },
        congeladosProduto: { findMany: async ({ where } = {}) => CP().filter((cp) => (!where || !where.id || where.id.in.includes(cp.id)) && cp.ativo).map(copia) },
        pedido: {
            findFirst: async ({ where = {}, select, orderBy }) => {
                let lista = e.pedidos.filter((p) => casa(p, { clienteId: where.clienteId, bonificacao: where.bonificacao, cancelado: where.cancelado, numero: where.numero, statusEnvio: where.statusEnvio }));
                lista = lista.sort((a, b) => b.createdAt - a.createdAt);
                return lista[0] ? aplicar(lista[0], { select }) : null;
            },
            findMany: async ({ where = {}, select, take, orderBy }) => {
                let lista = e.pedidos.filter((p) => casa(p, where));
                if (orderBy && orderBy.dataVenda) lista = lista.sort((a, b) => (orderBy.dataVenda === 'asc' ? a.dataVenda - b.dataVenda : b.dataVenda - a.dataVenda));
                else if (orderBy && orderBy.createdAt) lista = lista.sort((a, b) => b.createdAt - a.createdAt);
                if (take) lista = lista.slice(0, take);
                return lista.map((p) => aplicar(p, { select }));
            },
            findUnique: async ({ where, select }) => { const p = e.pedidos.find((x) => x.id === where.id); return p ? aplicar(p, { select }) : null; },
        },
        congeladosCliente: {
            findUnique: async ({ where }) => { c.fuCongCliente++; const cc = e.contas.find((x) => (where.clienteUuid ? x.clienteUuid === where.clienteUuid : where.documento ? x.documento === where.documento : x.id === where.id)); return cc ? copia(cc) : null; },
            create: async ({ data }) => { const cc = { id: `cc-${data.documento}`, clienteUuid: null, ...data }; e.contas.push(cc); return copia(cc); },
            update: async ({ where, data }) => { const cc = e.contas.find((x) => x.id === where.id); Object.assign(cc, data); return copia(cc); },
        },
        congeladosPedido: {
            findFirst: async ({ where = {}, include, select }) => {
                const lista = e.fila.filter((f) => (where.idempotencyKey === undefined || f.idempotencyKey === where.idempotencyKey)
                    && (where.numero === undefined || f.numero === where.numero)
                    && (!where.status || !where.status.in || where.status.in.includes(f.status))
                    && (where.idempotencyKey !== undefined || donoDaFila(f, where)));
                return lista[0] ? aplicar(filaCompleta(lista[0]), { include, select }) : null;
            },
            findMany: async ({ where = {}, include }) => e.fila.filter((f) => (!where.status || !where.status.in || where.status.in.includes(f.status)) && donoDaFila(f, where))
                .sort((a, b) => b.createdAt - a.createdAt).map((f) => aplicar(filaCompleta(f), { include })),
            findUnique: async ({ where, select, include, omit }) => {
                const f = e.fila.find((x) => (where.id ? x.id === where.id : x.numero === where.numero));
                if (!f) return null;
                const cheio = filaCompleta(f);
                if (select) return projetar(cheio, select);
                const out = include ? incluir(cheio, include) : cheio;
                if (omit && omit.localEntrega) delete out.localEntrega;
                return out;
            },
            create: async ({ data, include }) => {
                c.filaCreate++;
                const { itens, ...resto } = data;
                const f = {
                    id: `novo-${++e.cpSeq}`, numero: e.cpSeq, createdAt: new Date(), localEntrega: null, pedidoId: null, observacoesAdicionais: [], pedido: null, ...resto,
                    itens: (itens.create || []).map((i, n) => ({ id: `ni${e.cpSeq}-${n}`, ...i, congeladosProduto: { ...CP()[0], produto: { ...PRODUTOS.pr1, congeladosProduto: CP()[0] } } })),
                };
                e.fila.push(f);
                return aplicar(f, { include });
            },
            updateMany: async ({ where, data }) => {
                if (e.corridaFila) { const fn = e.corridaFila; e.corridaFila = null; fn(e); } // simula outra requisição no meio (aprovação)
                const alvo = e.fila.filter((f) => f.id === where.id && (!where.status || !where.status.in || where.status.in.includes(f.status)));
                alvo.forEach((f) => Object.assign(f, data));
                c.filaUpdate += alvo.length;
                return { count: alvo.length };
            },
        },
        kitFestaPedido: { findMany: async () => { c.kit++; return []; }, findUnique: async () => null },
        pedidoLocalEntrega: {
            findMany: async ({ where } = {}) => {
                c.pedidoLocal++;
                if (e.falhaLocal) throw new Error('banco lento (local simulado)');
                const ids = (where && where.pedidoId && where.pedidoId.in) || null;
                return e.pedLocais.filter((l) => !ids || ids.includes(l.pedidoId)).map(copia);
            },
            findUnique: async ({ where }) => { c.fuPedidoLocal++; const l = e.pedLocais.find((x) => x.pedidoId === where.pedidoId); return l ? copia(l) : null; },
            create: async ({ data }) => { c.pedLocalWrite++; const l = { ...ROW_VAZIA, ...data, updatedAt: new Date() }; e.pedLocais.push(l); return copia(l); },
            updateMany: async ({ where, data }) => {
                const alvo = e.pedLocais.filter((l) => l.pedidoId === where.pedidoId && (where.updatedAt === undefined || new Date(l.updatedAt).getTime() === new Date(where.updatedAt).getTime()));
                alvo.forEach((l) => { Object.assign(l, data); l.updatedAt = new Date(new Date(l.updatedAt).getTime() + 1000); });
                c.pedLocalWrite += alvo.length;
                return { count: alvo.length };
            },
            deleteMany: async () => ({ count: 0 }),
        },
        clienteLocalEntrega: {
            findUnique: async ({ where }) => { c.fuClienteLocal++; const l = e.lojas.find((x) => x.clienteUuid === where.clienteUuid); return l ? copia(l) : null; },
            findMany: async ({ where }) => {
                c.clienteLocal++;
                if (e.falhaLocal) throw new Error('banco lento (lojas simulado)');
                return e.lojas.filter((l) => (!where || !where.clienteUuid || (where.clienteUuid.in || []).includes(l.clienteUuid)) && (!where || where.ativo === undefined || l.ativo === where.ativo)).map(copia);
            },
            create: async ({ data }) => {
                c.clienteLocalWrite++;
                if (e.corridaLoja) { const f = e.corridaLoja; e.corridaLoja = null; f(e); }
                if (e.lojas.some((l) => l.clienteUuid === data.clienteUuid)) throw Object.assign(new Error('unique'), { code: 'P2002' });
                const l = { selo: null, sugestao: null, seloEm: null, createdAt: new Date(), updatedAt: new Date(), ...data }; e.lojas.push(l); return copia(l);
            },
            updateMany: async ({ where, data }) => {
                const alvo = e.lojas.filter((l) => l.clienteUuid === where.clienteUuid && (where.ativo === undefined || l.ativo === where.ativo)
                    && (where.updatedAt === undefined || new Date(l.updatedAt).getTime() === new Date(where.updatedAt).getTime()));
                alvo.forEach((l) => { Object.assign(l, data); l.updatedAt = new Date(new Date(l.updatedAt).getTime() + 1000); });
                c.clienteLocalWrite += alvo.length;
                return { count: alvo.length };
            },
        },
        clienteLocalEntregaLog: { create: async ({ data }) => { e.lojaLogs.push(copia(data)); return {}; } },
        auditLog: { create: async ({ data }) => { c.auditLog++; e.audits.push(copia(data)); return {}; } },
        roteirizacao: { findMany: async () => [], updateMany: async () => ({ count: 0 }) },
        deliveryStatus: { findMany: async ({ where } = {}) => Object.entries(e.etapas).filter(([id]) => !where || !where.pedidoId || !where.pedidoId.in || where.pedidoId.in.includes(id)).map(([pedidoId, etapa]) => ({ pedidoId, etapa })) },
        embarque: { findUnique: async () => null },
    };
    const vazio = { findMany: [], findFirst: null, findUnique: null, count: 0, updateMany: { count: 0 }, deleteMany: { count: 0 }, groupBy: [], aggregate: {} };
    const prisma = new Proxy({}, {
        get(_t, model) {
            if (model === 'then') return undefined;
            if (model === '$transaction') return async (cb) => cb(prisma);
            if (model === '$queryRaw' || model === '$executeRaw') return async () => [];
            const h = modelos[model] || {};
            return new Proxy({}, {
                get(_m, metodo) {
                    if (metodo === 'then') return undefined;
                    if (typeof h[metodo] === 'function') return h[metodo];
                    return async () => { e.naoTratadas.push(`${String(model)}.${String(metodo)}`); return metodo in vazio ? copia(vazio[metodo]) : null; };
                },
            });
        },
    });

    const restModulo = stubModule(DATABASE_MODULE, prisma);
    limparCacheContendo('/backend/services/', '/backend/controllers/', '/backend/routes/iaConsultaRoutes', '/backend/middlewares/iaConsultaMiddleware', '/backend/config/iaConsultaConfig', '/backend/utils/');
    const origErr = console.error; const origLog = console.log; const origWarn = console.warn;
    console.error = (...a) => { e.logs.push(a.map((x) => (x && x.stack) || String(x)).join(' ')); };
    console.log = (...a) => { e.logs.push(a.join(' ')); };
    console.warn = (...a) => { e.logs.push(a.join(' ')); };
    const restaurar = () => {
        console.error = origErr; console.log = origLog; console.warn = origWarn;
        restModulo();
        limparCacheContendo('/backend/services/', '/backend/controllers/', '/backend/routes/iaConsultaRoutes', '/backend/middlewares/iaConsultaMiddleware', '/backend/config/iaConsultaConfig', '/backend/utils/');
        mock.timers.reset();
    };
    return { c, e, restaurar, prisma, req: (m) => require(path.join(RAIZ, m)) };
}

// ── servidor HTTP de teste (router real da API da IA) ────────────────────────
async function comServidor(fn) {
    const router = require(ROUTER);
    const app = express();
    app.use(express.json());
    app.use('/api/ia-consulta', router);
    app.use((err, req, res, _next) => { console.error('[teste] erro não tratado:', err && err.stack); res.status(500).json({ error: 'Erro interno (teste).' }); });
    const { close, request } = await startTestServer(app);
    const chamar = async (metodo, caminho, body, headers = {}) => {
        const r = await request(metodo, `/api/ia-consulta/v1${caminho}`, { headers: { 'x-ia-api-key': process.env.IA_WHATSAPP_API_KEY, ...headers }, body });
        return r;
    };
    try { return await fn(chamar); } finally { await close(); }
}

// ── as requisições do "golden" (as MESMAS no HEAD e depois das mudanças) ─────
// Ordem importa nas de criação de pedido (estado em memória): rodam em sequência.
const REQS = [
    ['recCliA', 'POST', '/cliente/reconhecer-telefone', { telefone: T.A }],
    ['recCliB', 'POST', '/cliente/reconhecer-telefone', { telefone: T.B }],
    ['recCliE', 'POST', '/cliente/reconhecer-telefone', { telefone: T.D }],
    ['recCliNao', 'POST', '/cliente/reconhecer-telefone', { telefone: T.NOVO }],
    ['recCongA', 'POST', '/congelados/reconhecer-telefone', { telefone: T.A }],
    ['recCongB', 'POST', '/congelados/reconhecer-telefone', { telefone: T.B }],
    ['recCongNao', 'POST', '/congelados/reconhecer-telefone', { telefone: T.NOVO }],
    ['histA', 'POST', '/cliente/historico-pedidos', { telefone: T.A, comItens: true }],
    ['histB', 'POST', '/cliente/historico-pedidos', { telefone: T.B, comItens: true, limite: 20 }],
    ['histBSemItens', 'POST', '/cliente/historico-pedidos', { telefone: T.B }],
    ['pedidoB', 'GET', `/cliente/pedido/1001?telefone=${T.B}`],
    ['pedidoKitB', 'GET', `/cliente/pedido/1003?telefone=${T.B}`],
    ['pedidoSemEscolhaB', 'GET', `/cliente/pedido/1010?telefone=${T.B}`],
    ['filaAbertaB', 'GET', `/cliente/pedido/8?telefone=${T.B}&fonte=FILA`],
    ['filaConvertidaB', 'GET', `/cliente/pedido/6?telefone=${T.B}&fonte=FILA`],
    ['pedidoDeOutro', 'GET', `/cliente/pedido/1001?telefone=${T.A}`],
    ['criarA', 'POST', '/congelados/pedido', { telefone: T.A, itens: [{ id: 'cp1', quantidade: 5 }], data: '2026-12-17', modo: 'entrega', observacoes: 'portao azul', idempotencyKey: 'k-a-1' }],
    ['criarARepete', 'POST', '/congelados/pedido', { telefone: T.A, itens: [{ id: 'cp1', quantidade: 5 }], data: '2026-12-17', modo: 'entrega', observacoes: 'portao azul', idempotencyKey: 'k-a-1' }],
    ['criarB', 'POST', '/congelados/pedido', { telefone: T.B, itens: [{ id: 'cp1', quantidade: 5 }], data: '2026-12-17', modo: 'entrega', idempotencyKey: 'k-b-1' }],
    ['criarBRetirada', 'POST', '/congelados/pedido', { telefone: T.B, itens: [{ id: 'cp1', quantidade: 5 }], data: '2026-12-17', modo: 'retirada', idempotencyKey: 'k-b-2' }],
    ['criarBSemChave', 'POST', '/congelados/pedido', { telefone: T.B, itens: [{ id: 'cp1', quantidade: 5 }], data: '2026-12-17' }],
    ['criarVisitante', 'POST', '/congelados/pedido', { telefone: T.NOVO, itens: [{ id: 'cp1', quantidade: 5 }], data: '2026-12-17', visitante: { nome: 'Novo Cliente', cpf: CPF_VALIDO }, idempotencyKey: 'k-v-1' }],
    ['criarVisitanteSemCpf', 'POST', '/congelados/pedido', { telefone: T.NOVO, itens: [{ id: 'cp1', quantidade: 5 }], idempotencyKey: 'k-v-2' }],
    ['criarSemItens', 'POST', '/congelados/pedido', { telefone: T.B, itens: [] }],
    ['criarProdutoInvalido', 'POST', '/congelados/pedido', { telefone: T.B, itens: [{ id: 'nao-existe', quantidade: 1 }], data: '2026-12-17' }],
];

// Texto do `dados` (ou do corpo de erro) exatamente como saiu — a comparação do golden é por TEXTO.
function textoDoDados(r) {
    if (r.status >= 400) return r.texto;
    const j = JSON.parse(r.texto);
    return JSON.stringify(j.dados);
}

async function rodarGolden(config) {
    const h = montar({ config });
    const saida = { rotas: {} };
    try {
        await comServidor(async (chamar) => {
            for (const [nome, metodo, url, body] of REQS) {
                const r = await chamar(metodo, url, body);
                saida.rotas[nome] = { status: r.status, dados: textoDoDados(r) };
            }
        });
        saida.consultasAoLocal = { pedidoLocal: h.c.pedidoLocal, clienteLocal: h.c.clienteLocal, kit: h.c.kit };
        saida.filaCriada = h.c.filaCreate;
        saida.consultasUnique = { clienteLocal: h.c.fuClienteLocal, pedidoLocal: h.c.fuPedidoLocal, cliente: h.c.fuCliente, congeladosCliente: h.c.fuCongCliente };
    } finally { h.restaurar(); }
    return saida;
}

module.exports = {
    montar, comServidor, rodarGolden, REQS, textoDoDados, T, CPF_VALIDO, LIGADO, LIGADO_SEM_EDITOR, DESLIGADO, AGORA,
    lojaDe, filaBase, clienteBase, pedidoBase, CLIENTES, PEDIDOS, PED_LOCAIS, FILA, LOJAS, ROW_VAZIA, copia,
};
