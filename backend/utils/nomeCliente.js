/**
 * Nome do cliente nas telas de SAÍDA (separação de carga, conferência, entrega) — ponto ÚNICO.
 *
 * Regra do dono (12/2026): do faturamento em diante o nome PRINCIPAL é a razão social (`Nome`,
 * igual ao que a NF-e imprime — ver `focusNfeEmissaoService.montarDestinatario`) e o SECUNDÁRIO
 * é o nome fantasia, só quando existe e é diferente da razão (comparação sem acento, caixa e
 * espaços duplos). Mesmo comportamento do quadro do recibo (`reciboEspecialPdf.dadosQuadroCliente`).
 *
 * Função PURA (sem banco). Nunca lança: cliente nulo/campos ausentes viram `null`.
 */

const limpar = (t) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim();

const normNome = (t) => limpar(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/**
 * @param {{Nome?: string|null, NomeFantasia?: string|null}|null|undefined} cliente
 * @param {string|null} [fallback] usado como razão quando o cliente não tem `Nome` (ex.: lead da amostra)
 * @returns {{ razao: string|null, fantasia: string|null }}
 */
function nomeClienteSaida(cliente, fallback) {
    const c = cliente || {};
    const razao = limpar(c.Nome) || limpar(fallback) || null;
    const fant = limpar(c.NomeFantasia);
    const fantasia = fant && normNome(fant) !== normNome(razao) ? fant : null;
    return { razao, fantasia };
}

/**
 * Atalho para espalhar nos payloads (SOMENTE ADITIVO — nunca substitui o campo de nome antigo):
 * `{ clienteNome: ..., ...camposNomeSaida(cliente) }` → acrescenta `clienteRazao` e `clienteFantasia`.
 * @returns {{ clienteRazao: string|null, clienteFantasia: string|null }}
 */
function camposNomeSaida(cliente, fallback) {
    const { razao, fantasia } = nomeClienteSaida(cliente, fallback);
    return { clienteRazao: razao, clienteFantasia: fantasia };
}

/**
 * Fragmento de `select` do Prisma para trazer a NF-e do pedido (espalhar no select do pedido:
 * `...SELECT_NOTA_SAIDA`). Campos conferidos no schema: Pedido.nfeNumero (cache da NF antiga do
 * Conta Azul) e NotaFiscalApp (tipo/status/ambiente/numero/criadoEm) via Pedido.notasFiscaisApp.
 * Só nota AUTORIZADA em PRODUÇÃO (homologação não vale papel) de venda ou bonificação.
 */
const SELECT_NOTA_SAIDA = {
    nfeNumero: true,
    notasFiscaisApp: {
        where: { status: 'AUTORIZADO', ambiente: 'producao', tipo: { in: ['VENDA', 'BONIFICACAO'] } },
        select: { numero: true },
        orderBy: { criadoEm: 'desc' },
        take: 1,
    },
};

/**
 * Número da NF-e que sai impressa na DANFE do pedido, ou null (pedido especial sem NF-e autorizada — especial não emite —,
 * ainda não faturado, nota rejeitada/cancelada). Prefere a nota emitida pelo app (Focus NFe);
 * cai no número em cache da nota antiga do Conta Azul (pedidos de antes de 07/2026).
 * @param {{especial?: boolean, nfeNumero?: number|null, notasFiscaisApp?: Array<{numero?: number|null}>}|null} pedido
 * @returns {number|null}
 */
function nfNumeroDoPedido(pedido) {
    if (!pedido) return null;
    const doApp = pedido.notasFiscaisApp?.[0]?.numero;
    if (doApp) return Number(doApp);
    if (pedido.especial) return null; // especial não tem nota antiga do CA; só vale NF-e autorizada de verdade
    return pedido.nfeNumero ? Number(pedido.nfeNumero) : null;
}

module.exports = { nomeClienteSaida, camposNomeSaida, normNome, SELECT_NOTA_SAIDA, nfNumeroDoPedido };
