/**
 * AVISO INTERNO DE HÁBITO DE COMPRA — "este produto é NOVO para o cliente? Ele VOLTOU a comprar depois de um tempo?"
 *
 * Motivo (dono, 12/2026): a Ana (bot de WhatsApp que lança pedidos) às vezes põe produto errado no pedido.
 * Quem aprova precisa bater o olho e ver "produto novo aqui" / "produto que ele não comprava mais" e ir conferir
 * a conversa. Irmão do aviso de PREÇO (avisoPrecoService): mesmos pontos de anexação, mesmo espírito.
 *
 * ⚠️ SÓ INTERNO. `avisoCompra` só pode sair nas rotas administrativas autenticadas (lista/detalhe de Pedidos e fila
 * do Site/Ana). NUNCA em WhatsApp, site público, /api/ia-consulta, NF-e, recibo ou impressão. Por isso a anexação
 * é feita no CONTROLLER/ROTA admin (não nos serializadores compartilhados).
 *
 * Contrato por item  (`item.avisoCompra`, ou null quando o item é habitual / não há como avaliar):
 *   { situacao: 'NOVO'|'VOLTOU', ultimaCompraEm: 'YYYY-MM-DD'|null, pedidosSemComprar: number|null }
 * Contrato por pedido (`pedido.avisoCompra`, ou null quando não foi avaliado — sem cliente, sem itens, fora do alvo):
 *   { primeiroPedido, qtdNovo, qtdVoltou, janelaPedidos: 3 }
 *   • primeiroPedido: o cliente não tem NENHUM pedido anterior válido → todos os item.avisoCompra ficam null
 *     (marcar item por item seria ruído: tudo é "novo"); só a flag.
 *
 * REGRAS (decididas aqui, documentadas para o QA/revisor):
 *  • Histórico = pedidos do MESMO cliente, ANTERIORES a este (dataVenda; empate → createdAt; o próprio pedido nunca
 *    conta), que sejam venda real:
 *      – statusEnvio ABERTO | ENVIAR | SINCRONIZANDO | RECEBIDO | ERRO  (EXCLUIDO nunca conta). ABERTO CONTA
 *        (decisão do gerente, 12/2026): um Pedido só chega a ABERTO depois que um humano lançou ou aprovou — na
 *        aprovação ele já viu o aviso. Deixar ABERTO de fora gerava falso "produto novo"/"1º pedido" quando o pedido
 *        é revertido para ABERTO ou está aprovado e ainda não enviado. O próprio pedido avaliado nunca conta;
 *      – cancelado = false;
 *      – bonificacao = false (brinde não é hábito de compra);
 *      – canalOrigem ≠ KIT_FESTA (outra linha de produto, preço fixo, sem relação com a recompra do dia a dia).
 *    Pedido ESPECIAL (sem nota) CONTA: é venda real e muito cliente compra só assim. Amostra não é Pedido (model próprio).
 *  • VOLTOU = o produto está em algum pedido anterior, mas em NENHUM dos 3 pedidos anteriores mais recentes
 *    (JANELA_PEDIDOS). Cliente com menos de 3 anteriores e produto presente em algum deles → habitual (null).
 *  • NOVO = o produto não está em nenhum pedido anterior e o cliente tem ≥ 1 pedido anterior.
 *  • "Anterior" compara o DIA da dataVenda (YYYY-MM-DD em UTC) e, no mesmo dia, desempata por createdAt — a hora
 *    de dataVenda é artificial (00:00Z do vendedor × 12:00Z da fila) e não pode decidir a ordem.
 *  • Identidade do produto = Produto.id (PedidoItem.produtoId; na fila, CongeladosProduto.produtoId).
 *  • Profundidade do histórico = HISTORICO_MESES (18) pela dataVenda — limita o custo no banco compartilhado/lento.
 *    Consequência aceita: compra mais antiga que isso não é vista (produto sairia como NOVO; cliente sem nada nesse
 *    período sai como "primeiro pedido", sem marca item a item).
 *  • Quando avaliar: Pedido só enquanto a entrega ainda não ocorreu (mesma `filaAindaAvaliavel` do aviso de preço) —
 *    é para a hora de aprovar/conferir, e evita consulta e ruído em pedido antigo/entregue. Bonificação e Kit Festa
 *    nunca têm aviso (`semAvisoSempre`). Fila do Site/Ana: só os pendentes (o chamador passa `ehAlvo`) e só com cliente
 *    vinculado (`congeladosCliente.clienteUuid`); visitante sem cadastro = sem histórico = null.
 *  • Fila: o pedido pendente ainda não é um `Pedido`, então "anteriores" = todos os pedidos válidos do cliente
 *    (sem corte de data). Se a fila já tem `pedidoId`, esse Pedido é excluído do histórico.
 *  • Lote: 2 consultas por chamada (pedidos + itens) para todos os clientes da página, `select` mínimo. Nunca N+1.
 *    A consulta de itens só traz os produtos presentes nos pedidos-alvo da página (`produtoId in ...`); a de pedidos
 *    (leve) continua definindo ordem, "1º pedido" e a janela dos 3 últimos.
 *  • Prazo de segurança (PRAZO_HISTORICO_MS = 4s): se o histórico não carregar a tempo, devolve SEM aviso
 *    (avisoCompra null) e loga `[AvisoCompra] prazo estourado` — a lista de pedidos nunca espera pelo aviso.
 */
const prisma = require('../config/database');
const { filaAindaAvaliavel, semAvisoSempre } = require('./avisoPrecoService');

const JANELA_PEDIDOS = 3;
const HISTORICO_MESES = 18;
const PRAZO_HISTORICO_MS = 4000;
// Lista positiva (não `not`): o Prisma `not`/`notIn` excluiria linhas null; aqui a coluna é NOT NULL, mas a lista deixa
// explícito o que é venda real. Só EXCLUIDO fica de fora de propósito (ABERTO conta — ver REGRAS acima).
const STATUS_HISTORICO = ['ABERTO', 'ENVIAR', 'SINCRONIZANDO', 'RECEBIDO', 'ERRO'];

// ───────────────────────── funções PURAS (testadas em tests/avisoCompra.test.js) ─────────────────────────

const ms = (d) => (d instanceof Date ? d.getTime() : new Date(d).getTime());
const dia = (d) => new Date(d).toISOString().slice(0, 10);
const diaOuNull = (d) => { const t = ms(d); return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null; };

/** Ordem cronológica (negativo = x antes de y): DIA da dataVenda (UTC) e, no mesmo dia, createdAt. */
function compararCronologico(x, y) {
    const dx = diaOuNull(x.dataVenda), dy = diaOuNull(y.dataVenda);
    if (dx && dy && dx !== dy) return dx < dy ? -1 : 1;
    return ms(x.createdAt) - ms(y.createdAt);
}

/** O pedido `h` é anterior ao pedido de referência `ref` ({ id, dataVenda, createdAt })? Sem `ref` = todos. */
function ehAnterior(h, ref) {
    if (!ref) return true;
    if (ref.id && h.id === ref.id) return false;
    return compararCronologico(h, ref) < 0;
}

/**
 * Classifica UM produto. `historico` = pedidos anteriores do cliente, do MAIS RECENTE para o mais antigo:
 * [{ dataVenda, produtos: Set<produtoId> }]. Devolve o aviso do item ou null (habitual / sem como avaliar).
 */
function classificarItem(produtoId, historico, janela = JANELA_PEDIDOS) {
    if (!produtoId || !Array.isArray(historico) || !historico.length) return null;
    const idx = historico.findIndex(h => h.produtos && h.produtos.has(produtoId));
    if (idx === -1) return { situacao: 'NOVO', ultimaCompraEm: null, pedidosSemComprar: null };
    if (idx >= janela) return { situacao: 'VOLTOU', ultimaCompraEm: dia(historico[idx].dataVenda), pedidosSemComprar: idx };
    return null; // comprou em um dos últimos `janela` pedidos: habitual
}

/**
 * Avalia os itens de um pedido contra o histórico (já filtrado para os anteriores, mais recente primeiro).
 * Devolve { avisos: [aviso|null por item], resumo }. Primeiro pedido → avisos todos null + flag.
 */
function avaliar(produtoIds, historico, janela = JANELA_PEDIDOS) {
    const primeiroPedido = !historico || historico.length === 0;
    const ids = produtoIds || [];
    const avisos = ids.map(pid => (primeiroPedido ? null : classificarItem(pid, historico, janela)));
    // contagem por PRODUTO distinto (mesmo produto em 2 linhas = 1); cada linha mantém seu aviso
    const conta = (sit) => new Set(ids.filter((pid, k) => avisos[k] && avisos[k].situacao === sit)).size;
    return {
        avisos,
        resumo: {
            primeiroPedido,
            qtdNovo: conta('NOVO'),
            qtdVoltou: conta('VOLTOU'),
            janelaPedidos: janela,
        },
    };
}

/** Filtra o histórico bruto do cliente ([{id,dataVenda,createdAt,produtos}]) para os anteriores a `ref`, mais recente primeiro. */
function historicoAnterior(brutoCliente, ref) {
    return (brutoCliente || [])
        .filter(h => ehAnterior(h, ref))
        .sort((x, y) => compararCronologico(y, x));
}

// ───────────────────────── carregamento em LOTE (sem N+1) ─────────────────────────

/**
 * Map(clienteId -> [{ id, dataVenda, createdAt, produtos:Set }]) — 2 consultas para todos os clientes.
 * `produtoIds` restringe a consulta de itens aos produtos que importam (os dos pedidos-alvo da página).
 */
async function carregarHistorico(clienteIds, produtoIds) {
    const ids = [...new Set((clienteIds || []).filter(Boolean))];
    const prods = [...new Set((produtoIds || []).filter(Boolean))];
    const porCliente = new Map();
    if (!ids.length) return porCliente;

    const corte = new Date();
    corte.setMonth(corte.getMonth() - HISTORICO_MESES);
    const where = {
        clienteId: { in: ids },
        dataVenda: { gte: corte },
        statusEnvio: { in: STATUS_HISTORICO },
        cancelado: false,
        bonificacao: false,
        OR: [{ canalOrigem: null }, { canalOrigem: { not: 'KIT_FESTA' } }], // `not` sozinho excluiria canalOrigem null
    };
    const [pedidos, itens] = await Promise.all([
        prisma.pedido.findMany({ where, select: { id: true, clienteId: true, dataVenda: true, createdAt: true } }),
        prods.length
            ? prisma.pedidoItem.findMany({ where: { pedido: where, produtoId: { in: prods } }, select: { pedidoId: true, produtoId: true } })
            : Promise.resolve([]),
    ]);

    const prodPorPedido = new Map();
    for (const it of itens) {
        if (!it.produtoId) continue;
        if (!prodPorPedido.has(it.pedidoId)) prodPorPedido.set(it.pedidoId, new Set());
        prodPorPedido.get(it.pedidoId).add(it.produtoId);
    }
    for (const p of pedidos) {
        if (!porCliente.has(p.clienteId)) porCliente.set(p.clienteId, []);
        porCliente.get(p.clienteId).push({ id: p.id, dataVenda: p.dataVenda, createdAt: p.createdAt, produtos: prodPorPedido.get(p.id) || new Set() });
    }
    return porCliente;
}

/**
 * carregarHistorico com prazo de segurança. Estourou (ou falhou) → null e o chamador devolve sem aviso.
 * A promise perdedora recebe um catch próprio (sem unhandled rejection) e o timer é sempre limpo.
 */
async function carregarComPrazo(clienteIds, produtoIds, prazoMs = PRAZO_HISTORICO_MS) {
    let timer;
    const carga = carregarHistorico(clienteIds, produtoIds);
    carga.catch(() => {}); // se perder a corrida e falhar depois, não vira unhandled rejection
    const prazo = new Promise((resolve) => { timer = setTimeout(() => resolve(null), prazoMs); });
    try {
        const hist = await Promise.race([carga, prazo]);
        if (hist === null) console.warn(`[AvisoCompra] prazo estourado (${prazoMs}ms) — pedidos seguem sem aviso`);
        return hist;
    } finally {
        clearTimeout(timer);
    }
}

function limpar(p) {
    p.avisoCompra = null;
    if (Array.isArray(p.itens)) p.itens.forEach(i => { i.avisoCompra = null; });
}

/**
 * PEDIDOS já criados (listagem paginada e detalhe): anexa `p.avisoCompra` e `it.avisoCompra`.
 * Exige `p.clienteId`, `p.dataVenda`, `p.createdAt`, `p.itens[].produtoId`. Aditivo; quem chama põe em try/catch.
 */
async function anexarEmPedidos(pedidos, { prazoMs } = {}) {
    const lista = (pedidos || []).filter(Boolean);
    if (!lista.length) return;
    const alvo = [];
    for (const p of lista) {
        if (!p.clienteId || !Array.isArray(p.itens) || !p.itens.length || semAvisoSempre(p) || !filaAindaAvaliavel(p)) limpar(p);
        else alvo.push(p);
    }
    if (!alvo.length) return;

    const hist = await carregarComPrazo(alvo.map(p => p.clienteId), alvo.flatMap(p => p.itens.map(i => i.produtoId)), prazoMs);
    if (!hist) { alvo.forEach(limpar); return; }
    for (const p of alvo) {
        const anteriores = historicoAnterior(hist.get(p.clienteId), { id: p.id, dataVenda: p.dataVenda, createdAt: p.createdAt });
        const { avisos, resumo } = avaliar(p.itens.map(i => i.produtoId), anteriores);
        p.itens.forEach((it, k) => { it.avisoCompra = avisos[k]; });
        p.avisoCompra = resumo;
    }
}

/**
 * FILA do Site/Ana (congeladosService.adminListarPedidos): anexa `p.avisoCompra` e `it.avisoCompra`.
 * `ehAlvo(p)` escolhe os pedidos (a fila só avalia os pendentes). Cliente = `p.congeladosCliente.clienteUuid`;
 * produto = `it.congeladosProduto.produtoId`. Aditivo; quem chama põe em try/catch.
 */
async function anexarNaFila(pedidos, ehAlvo = () => true, { prazoMs } = {}) {
    const alvo = [];
    for (const p of pedidos || []) {
        if (ehAlvo(p) && p.congeladosCliente?.clienteUuid && Array.isArray(p.itens) && p.itens.length) alvo.push(p);
        else limpar(p);
    }
    if (!alvo.length) return;

    const hist = await carregarComPrazo(
        alvo.map(p => p.congeladosCliente.clienteUuid),
        alvo.flatMap(p => p.itens.map(i => i.congeladosProduto?.produtoId)),
        prazoMs,
    );
    if (!hist) { alvo.forEach(limpar); return; }
    for (const p of alvo) {
        // pedido da fila pendente ainda não é um Pedido: todos os válidos do cliente são "anteriores"
        // (sem corte de data; só tira o Pedido já gerado a partir desta fila, se houver)
        const anteriores = historicoAnterior(hist.get(p.congeladosCliente.clienteUuid), null).filter(h => !p.pedidoId || h.id !== p.pedidoId);
        const { avisos, resumo } = avaliar(p.itens.map(i => i.congeladosProduto?.produtoId || null), anteriores);
        p.itens.forEach((it, k) => { it.avisoCompra = avisos[k]; });
        p.avisoCompra = resumo;
    }
}

module.exports = {
    JANELA_PEDIDOS, HISTORICO_MESES, STATUS_HISTORICO, PRAZO_HISTORICO_MS,
    ehAnterior, classificarItem, avaliar, historicoAnterior, carregarHistorico, anexarEmPedidos, anexarNaFila,
};
