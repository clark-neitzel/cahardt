// Observações acrescentadas ao pedido ATÉ A ENTREGA (12/2026) — fonte ÚNICA de regra, gravação e leitura.
// Plano: docs/observacoes-pedido/PLANO.md. Usado pela tela (pedidoController), pelas listas internas
// (Pedidos, motorista, Delivery, Embarque, fila do site) e pela API da Ana (iaObservacaoPedidoService).
//
// Regras:
//   • cada observação é um registro novo e imutável; `Pedido.observacoes` (NF-e, recibo, WhatsApp) NUNCA é tocado;
//   • uso interno: não levar para nota, impressão, etiqueta, WhatsApp, agenda nem site público;
//   • "entregue"/"encerrado" é decidido num lugar só: `avaliarBloqueio` (função pura);
//   • corrida entrega × inclusão: a gravação trava a linha do pedido (e a do quadro Delivery) com FOR UPDATE,
//     na mesma ordem de entregaDiretaService.registrar (pedido → delivery_status). Não usar updateMany no pedido
//     para travar: mexeria em `updatedAt`;
//   • pedido que nasceu na fila do site: nada é copiado ao aprovar — a leitura é a união dos 3 vínculos;
//     só quando o registro da fila é EXCLUÍDO as linhas dele passam para o pedido (`excluirRegistroDaFila`).
const crypto = require('crypto');
const prisma = require('../config/database');

const LIMITE = 500;          // caracteres por observação
const MAX = 30;              // observações por pedido
const LIMITE_CHAVE = 100;    // idempotencyKey
const ORIGENS = ['APP', 'ANA'];
const NOME_ANA = 'Ana (WhatsApp)';
const VINCULOS = ['pedidoId', 'congeladosPedidoId', 'kitFestaPedidoId'];
const MODELO_FILA = { congeladosPedidoId: 'congeladosPedido', kitFestaPedidoId: 'kitFestaPedido' };
const MSG_CHAVE_REUTILIZADA = 'Essa chave de envio (idempotencyKey) já gravou outro texto neste pedido. '
    + 'Nada foi gravado agora: envie a informação nova com uma chave nova.';

const MENSAGENS_BLOQUEIO = {
    PEDIDO_ENTREGUE: 'Pedido entregue: não aceita mais informações.',
    PEDIDO_DEVOLVIDO: 'Pedido devolvido: não aceita mais informações.',
    PEDIDO_CANCELADO: 'Pedido cancelado: não aceita mais informações.',
    PEDIDO_ENCERRADO: 'Este pedido foi encerrado: não aceita mais informações.',
    LIMITE_OBSERVACOES: `Este pedido já tem ${MAX} informações acrescentadas (limite).`,
};

const erro = (status, mensagem, codigo) => Object.assign(new Error(mensagem), { status, codigo });
const bloqueio = (code) => ({ code, mensagem: MENSAGENS_BLOQUEIO[code] });

/** PURA. `total` = quantas o pedido já tem (todas as origens). null ou { code, mensagem }. */
const avaliarLimite = (total) => (total >= MAX ? bloqueio('LIMITE_OBSERVACOES') : null);

/**
 * PURA. Devolve null (aceita) ou { code, mensagem }.
 *   pedido        → { cancelado, statusEnvio, situacaoCA, statusEntrega, devolucaoFinalizada } | null
 *   etapaDelivery → delivery_status.etapa do pedido | null
 *   fila          → { status } do registro da fila (site congelados / Kit Festa), quando o alvo é a fila
 * Pedido que ninguém marca como entregue (balcão fora do Delivery, antigos do CA) continua aceitando.
 */
function avaliarBloqueio({ pedido = null, etapaDelivery = null, fila = null } = {}) {
    if (fila) {
        if (fila.status === 'RECUSADO' || fila.status === 'CANCELADO') return bloqueio('PEDIDO_ENCERRADO');
        if (fila.status === 'CONVERTIDO' && !pedido) return bloqueio('PEDIDO_ENCERRADO');
    }
    if (!pedido) return null;
    if (pedido.statusEntrega === 'ENTREGUE' || pedido.statusEntrega === 'ENTREGUE_PARCIAL') return bloqueio('PEDIDO_ENTREGUE');
    if (pedido.statusEntrega === 'DEVOLVIDO' || pedido.devolucaoFinalizada) return bloqueio('PEDIDO_DEVOLVIDO');
    if (pedido.cancelado || pedido.statusEnvio === 'EXCLUIDO' || pedido.situacaoCA === 'CANCELADO') return bloqueio('PEDIDO_CANCELADO');
    // Cartão em "Entregue" no quadro com o pedido ainda PENDENTE (movido em carga / cartão antigo fora do caixa)
    if (etapaDelivery === 'ENTREGUE') return bloqueio('PEDIDO_ENTREGUE');
    return null;
}

/**
 * Quem pode ACRESCENTAR pela tela: admin, ou "Criar/Editar Pedidos" (`pedidos.edit === true`; permissão é
 * objeto, nunca `!!perms.pedidos`). Sem `clientes: 'todos'`, só no pedido em que é o vendedor ou quem lançou.
 */
function podeAdicionar(perms, userId, pedido) {
    const p = perms || {};
    if (p.admin) return true;
    if (p.pedidos?.edit !== true) return false;
    if (p.pedidos?.clientes === 'todos') return true;
    return !!userId && !!pedido && (pedido.vendedorId === userId || pedido.usuarioLancamentoId === userId);
}

/** Texto como é gravado: sem caracteres de controle (o Postgres recusa \u0000), CRLF→LF, espaços enxugados. */
function normalizarTexto(v) {
    if (typeof v !== 'string') return '';
    return v
        .replace(/\r\n?/g, '\n')
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
        .replace(/[^\S\n]+/g, ' ')   // espaços/tabs (e espaços "estranhos") viram um espaço
        .replace(/ ?\n ?/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/** Texto normalizado e validado. Recusa (nunca corta). */
function validarTexto(v) {
    const texto = normalizarTexto(v);
    if (!texto) throw erro(400, 'Escreva a informação.', 'TEXTO_OBRIGATORIO');
    if (texto.length > LIMITE) throw erro(400, `A informação tem ${texto.length} caracteres; o máximo é ${LIMITE}.`, 'TEXTO_LONGO');
    return texto;
}

// Chave de repetição: até 100 caracteres como veio; maior que isso é reduzida (continua única), nunca cortada.
function normalizarChave(v) {
    if (typeof v !== 'string' && typeof v !== 'number') return null;
    const k = String(v).replace(/[\u0000-\u001F\u007F]/g, '').trim();
    if (!k) return null;
    return k.length <= LIMITE_CHAVE ? k : `sha256:${crypto.createHash('sha256').update(k).digest('hex')}`;
}

// Select das linhas (validado contra o schema). `telefoneFinal` fica de fora de propósito.
const SELECT = {
    id: true, pedidoId: true, congeladosPedidoId: true, kitFestaPedidoId: true,
    texto: true, origem: true, autorId: true, autorNome: true, idempotencyKey: true, createdAt: true,
};
const SELECT_COM_PEDIDO = {
    ...SELECT,
    congeladosPedido: { select: { pedidoId: true } },
    kitFestaPedido: { select: { pedidoId: true } },
};
const ORDEM = [{ createdAt: 'asc' }, { id: 'asc' }];

/** Formato do contrato (app e Ana). Nunca devolve telefoneFinal / idempotencyKey / ids internos de autor. */
const serializar = (o) => ({
    id: o.id,
    texto: o.texto,
    origem: o.origem,
    autorNome: o.autorNome,
    criadoEm: new Date(o.createdAt).toISOString(),
});

/** Junta listas (pedido + filas), sem repetir id, em ordem cronológica. */
function unir(...listas) {
    const porId = new Map();
    for (const l of listas) for (const o of l || []) porId.set(o.id, o);
    return [...porId.values()].sort((a, b) =>
        (new Date(a.createdAt) - new Date(b.createdAt)) || String(a.id).localeCompare(String(b.id)));
}

// Observações de um lote de PEDIDOS: as do próprio pedido + as feitas na fila que virou o pedido.
const filtroPorPedidos = (ids) => [
    { pedidoId: { in: ids } },
    { congeladosPedido: { is: { pedidoId: { in: ids } } } },
    { kitFestaPedido: { is: { pedidoId: { in: ids } } } },
];
const pedidoDaLinha = (o) => o.pedidoId || o.congeladosPedido?.pedidoId || o.kitFestaPedido?.pedidoId || null;

/** Map pedidoId → linhas cruas (ordem crescente). Uma consulta para o lote. */
async function buscarPorPedidos(ids, { db = prisma, origem = null } = {}) {
    const lista = [...new Set((ids || []).filter(Boolean))];
    const mapa = new Map();
    if (!lista.length) return mapa;
    const linhas = await db.pedidoObservacao.findMany({
        where: { ...(origem ? { origem } : {}), OR: filtroPorPedidos(lista) },
        orderBy: ORDEM,
        select: SELECT_COM_PEDIDO,
    });
    for (const o of linhas) {
        const pid = pedidoDaLinha(o);
        if (!pid) continue;
        if (!mapa.has(pid)) mapa.set(pid, []);
        mapa.get(pid).push(o);
    }
    return mapa;
}

/** Map pedidoId → Observacao[] (formato do contrato). */
async function listarPorPedidos(ids, opcoes = {}) {
    const mapa = await buscarPorPedidos(ids, opcoes);
    return new Map([...mapa].map(([id, linhas]) => [id, linhas.map(serializar)]));
}

/** Põe `observacoesAdicionais` em cada item (item.id = Pedido.id). Falha NUNCA derruba a tela. */
async function anexarEmPedidos(itens, { db = prisma, contexto = 'lista' } = {}) {
    const lista = (itens || []).filter(Boolean);
    let mapa = new Map();
    try {
        mapa = await listarPorPedidos(lista.map((p) => p.id), { db });
    } catch (e) {
        console.error(`[ObservacoesPedido] falha ao anexar (${contexto}, segue sem):`, e.message);
    }
    lista.forEach((p) => { p.observacoesAdicionais = mapa.get(p.id) || []; });
    return itens;
}

/**
 * Idem para os cards da FILA do site. `campo` = 'congeladosPedidoId' | 'kitFestaPedidoId'; cada item = { id, pedidoId }.
 * Fila já convertida também mostra o que foi acrescentado no pedido gerado.
 */
async function anexarEmFilas(itens, campo, { db = prisma } = {}) {
    if (!['congeladosPedidoId', 'kitFestaPedidoId'].includes(campo)) throw new Error(`campo de fila inválido: ${campo}`);
    const lista = (itens || []).filter(Boolean);
    let linhas = [];
    try {
        if (lista.length) {
            const pedidoIds = [...new Set(lista.map((f) => f.pedidoId).filter(Boolean))];
            linhas = await db.pedidoObservacao.findMany({
                where: { OR: [{ [campo]: { in: lista.map((f) => f.id) } }, ...(pedidoIds.length ? filtroPorPedidos(pedidoIds) : [])] },
                orderBy: ORDEM,
                select: SELECT_COM_PEDIDO,
            });
        }
    } catch (e) {
        console.error('[ObservacoesPedido] falha ao anexar na fila (segue sem):', e.message);
    }
    const daFila = new Map();
    const doPedido = new Map();
    const por = (mapa, k, o) => { if (!k) return; if (!mapa.has(k)) mapa.set(k, []); mapa.get(k).push(o); };
    for (const o of linhas) { por(daFila, o[campo], o); por(doPedido, pedidoDaLinha(o), o); }
    lista.forEach((f) => {
        f.observacoesAdicionais = unir(daFila.get(f.id), f.pedidoId ? doPedido.get(f.pedidoId) : []).map(serializar);
    });
    return itens;
}

const SELECT_PEDIDO_BLOQUEIO = {
    id: true, cancelado: true, statusEnvio: true, situacaoCA: true, statusEntrega: true, devolucaoFinalizada: true,
};

// Trava a linha do pedido e a do quadro Delivery (mesma ordem de entregaDiretaService.registrar) e relê já travado.
async function travarPedido(tx, pedidoId) {
    const linha = await tx.$queryRaw`SELECT id FROM pedidos WHERE id = ${pedidoId} FOR UPDATE`;
    if (!linha.length) return { pedido: null, etapaDelivery: null };
    const quadro = await tx.$queryRaw`SELECT etapa FROM delivery_status WHERE pedido_id = ${pedidoId} FOR UPDATE`;
    const pedido = await tx.pedido.findUnique({ where: { id: pedidoId }, select: SELECT_PEDIDO_BLOQUEIO });
    return { pedido, etapaDelivery: quadro[0]?.etapa || null };
}

const travarFila = async (tx, campo, id) => {
    const linhas = campo === 'congeladosPedidoId'
        ? await tx.$queryRaw`SELECT status, pedido_id AS "pedidoId" FROM congelados_pedidos WHERE id = ${id} FOR UPDATE`
        : await tx.$queryRaw`SELECT status, pedido_id AS "pedidoId" FROM kitfesta_pedidos WHERE id = ${id} FOR UPDATE`;
    return linhas[0] || null;
};

const naoAchou = () => erro(404, 'Pedido não encontrado.', 'PEDIDO_NAO_ENCONTRADO');

/**
 * Acrescenta UMA observação.
 *   alvo   → exatamente um de { pedidoId } | { congeladosPedidoId } | { kitFestaPedidoId }
 *   origem → 'APP' (autor = { id, nome }) | 'ANA' (autor ignorado; telefoneFinal = '***1234')
 * Repetição devolve a que já existe com gravado:false — mesmo depois da entrega (retry nunca vira erro):
 *   • com idempotencyKey: mesma chave + mesmo texto (normalizado) no mesmo pedido e origem;
 *   • sem idempotencyKey: só a ANA deduplica pelo texto (bot que repete sem chave).
 * Chave nova com texto repetido GRAVA ("tarde" → "manhã" → "tarde"). Mesma chave com texto DIFERENTE é
 * 409 CHAVE_REUTILIZADA: responder "já gravado" esconderia que o texto novo se perdeu.
 * Devolve { gravado, observacao, observacoes (linhas cruas do pedido, todas as origens), pedidoId }.
 */
async function adicionar({ alvo, texto, origem, autor = null, idempotencyKey = null, telefoneFinal = null }, { db = prisma } = {}) {
    const presentes = VINCULOS.filter((k) => alvo && alvo[k]);
    if (presentes.length !== 1) throw new Error('Informe exatamente um vínculo para a observação.');
    if (!ORIGENS.includes(origem)) throw new Error(`Origem inválida: ${origem}`);
    const campo = presentes[0];
    const alvoId = alvo[campo];
    const textoFinal = validarTexto(texto);
    const chave = normalizarChave(idempotencyKey);
    const autorNome = origem === 'ANA' ? NOME_ANA : (String(autor?.nome || '').trim() || 'Usuário');
    const autorId = origem === 'ANA' ? null : (autor?.id || null);

    return db.$transaction(async (tx) => {
        // 1. travas
        let pedidoId = campo === 'pedidoId' ? alvoId : null;
        let fila = null;
        let travado = { pedido: null, etapaDelivery: null };
        if (campo === 'pedidoId') {
            travado = await travarPedido(tx, pedidoId);
            if (!travado.pedido) throw naoAchou();
        } else {
            const modelo = campo === 'congeladosPedidoId' ? tx.congeladosPedido : tx.kitFestaPedido;
            const antes = await modelo.findUnique({ where: { id: alvoId }, select: { pedidoId: true } });
            if (!antes) throw naoAchou();
            if (antes.pedidoId) travado = await travarPedido(tx, antes.pedidoId); // pedido ANTES da fila (evita impasse)
            fila = await travarFila(tx, campo, alvoId);
            if (!fila) throw naoAchou();
            pedidoId = fila.pedidoId || null;
            // a aprovação terminou enquanto esperávamos a fila: trava o pedido que acabou de nascer
            if (pedidoId && pedidoId !== antes.pedidoId) travado = await travarPedido(tx, pedidoId);
        }

        // 2. o que já existe neste pedido (dedupe, limite e retorno)
        const onde = [];
        if (pedidoId) onde.push(...filtroPorPedidos([pedidoId]));
        if (campo !== 'pedidoId') onde.push({ [campo]: alvoId });
        const existentes = await tx.pedidoObservacao.findMany({ where: { OR: onde }, orderBy: ORDEM, select: SELECT });

        const daOrigem = existentes.filter((o) => o.origem === origem);
        let repetida = null;
        if (chave) {
            const daChave = daOrigem.filter((o) => o.idempotencyKey === chave);
            repetida = daChave.find((o) => o.texto === textoFinal) || null;
            if (!repetida && daChave.length) throw erro(409, MSG_CHAVE_REUTILIZADA, 'CHAVE_REUTILIZADA');
        } else if (origem === 'ANA') {
            repetida = daOrigem.find((o) => o.texto === textoFinal) || null;
        }
        if (repetida) return { gravado: false, observacao: repetida, observacoes: existentes, pedidoId };

        // 3. entregue/encerrado?
        const motivo = avaliarBloqueio({ pedido: pedidoId ? travado.pedido : null, etapaDelivery: travado.etapaDelivery, fila });
        if (motivo) throw erro(409, motivo.mensagem, motivo.code);

        // 4. limite
        const cheio = avaliarLimite(existentes.length);
        if (cheio) throw erro(409, cheio.mensagem, cheio.code);

        // 5. grava
        const nova = await tx.pedidoObservacao.create({
            data: { [campo]: alvoId, texto: textoFinal, origem, autorId, autorNome, telefoneFinal: telefoneFinal || null, idempotencyKey: chave },
            select: SELECT,
        });
        return { gravado: true, observacao: nova, observacoes: unir(existentes, [nova]), pedidoId };
    }, { timeout: 20000, maxWait: 10000 });
}

/**
 * Exclui o registro da FILA do site (`campo` = 'congeladosPedidoId' | 'kitFestaPedidoId'). Se a fila já virou
 * pedido, o que foi acrescentado nela passa para o pedido ANTES do delete — senão o Cascade apagaria informação
 * que o pedido vivo mostra. Fila sem pedido: as linhas dela caem junto. Travas na ordem de `adicionar`.
 */
async function excluirRegistroDaFila(campo, id, { db = prisma } = {}) {
    if (!MODELO_FILA[campo]) throw new Error(`campo de fila inválido: ${campo}`);
    return db.$transaction(async (tx) => {
        const modelo = tx[MODELO_FILA[campo]];
        const antes = await modelo.findUnique({ where: { id }, select: { pedidoId: true } });
        if (!antes) throw new Error('Pedido não encontrado.');
        if (antes.pedidoId) await travarPedido(tx, antes.pedidoId); // pedido ANTES da fila (evita impasse)
        const fila = await travarFila(tx, campo, id);
        if (!fila) throw new Error('Pedido não encontrado.');
        let repassadas = 0;
        if (fila.pedidoId) {
            ({ count: repassadas } = await tx.pedidoObservacao.updateMany({
                where: { [campo]: id },
                data: { pedidoId: fila.pedidoId, [campo]: null },
            }));
        }
        await modelo.delete({ where: { id } });
        return { repassadas };
    }, { timeout: 20000, maxWait: 10000 });
}

module.exports = {
    LIMITE, MAX, NOME_ANA, SELECT, SELECT_PEDIDO_BLOQUEIO, MENSAGENS_BLOQUEIO,
    avaliarBloqueio, avaliarLimite, podeAdicionar, normalizarTexto, validarTexto, normalizarChave, serializar, unir,
    buscarPorPedidos, listarPorPedidos, anexarEmPedidos, anexarEmFilas, adicionar, excluirRegistroDaFila,
};
