/**
 * Título de pedido CANCELADO (flag `pedidos.cancelado`) não é dinheiro a receber: não soma, não
 * cobra, não bloqueia venda. Para consultas que não filtram o pedido por conta própria (quem já
 * tem o bloco `pedido: {...}` só acrescenta `cancelado: false` nele).
 *
 * Conta SEM pedido (importada, receita avulsa) continua valendo — daí o OR explícito.
 * O cancelamento só esconde SALDO EM ABERTO: dinheiro recebido (parcela PAGA ou PARCIAL) é histórico
 * e nunca é escondido. Em somas, o PARCIAL de cancelado vale só o que entrou (`valorVigente`).
 *
 * Usar sempre dentro de `AND: [...]`, para não sobrescrever o `OR` que a consulta já tenha.
 */

// `where` de ContaReceber
const CONTA_SEM_PEDIDO_CANCELADO = { OR: [{ pedidoId: null }, { pedido: { cancelado: false } }] };

// `where` de Parcela, quando a consulta mistura em aberto com paga/cancelada
const PARCELA_SEM_PEDIDO_CANCELADO = {
    OR: [{ status: { in: ['PAGO', 'PARCIAL', 'CANCELADO'] } }, { contaReceber: CONTA_SEM_PEDIDO_CANCELADO }]
};

// `where` de ContaReceber para TELAS que listam títulos: a conta de pedido cancelado que tem
// pagamento (inclusive Pix/cartão informado, aguardando o banco) continua à vista, para estornar.
const CONTA_LISTAVEL = {
    OR: [
        ...CONTA_SEM_PEDIDO_CANCELADO.OR,
        { status: { in: ['QUITADO', 'PARCIAL'] } },
        { parcelas: { some: { OR: [{ status: { in: ['PAGO', 'PARCIAL'] } }, { pagamentos: { some: { estornado: false } } }] } } }
    ]
};

// Valor do título que ainda faz sentido somar: no PARCIAL de pedido cancelado o resto deixou de existir.
const valorVigente = (parcela, cancelado) => (cancelado && parcela.status === 'PARCIAL'
    ? Number(parcela.valorPago || 0) + Number(parcela.valorDescontoTotal || 0)
    : Number(parcela.valor));

module.exports = { CONTA_SEM_PEDIDO_CANCELADO, PARCELA_SEM_PEDIDO_CANCELADO, CONTA_LISTAVEL, valorVigente };
