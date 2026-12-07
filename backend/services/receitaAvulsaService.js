/**
 * RECEITA AVULSA (conta a receber sem pedido, nascida já recebida pela Conciliação Bancária).
 *
 * Trava que manda no desenho: ela NUNCA volta a ficar "em aberto". Inadimplência, régua de cobrança
 * por WhatsApp, API da IA e ficha do cliente pegam conta com `pedidoId: null` — uma avulsa reaberta
 * viraria dívida cobrada de quem não deve. Por isso, em TODO caminho de estorno: estornar = CANCELAR.
 */
const ORIGEM_RECEITA_AVULSA = 'RECEITA_AVULSA';

const ehReceitaAvulsa = (conta) => conta?.origem === ORIGEM_RECEITA_AVULSA;

/**
 * Estorna o ledger e CANCELA parcela e conta. Só dentro de transação (quem chama passa o `tx`).
 * NÃO chamar recalcularParcelaReceber depois: ele reabriria a conta (ou a daria como QUITADA).
 * @returns {string[]} ids das baixas estornadas AGORA (para soltar a conciliação bancária delas)
 */
async function cancelarReceitaAvulsaTx(tx, contaReceberId, userId = null) {
    const vivas = await tx.pagamentoParcela.findMany({
        where: { estornado: false, parcela: { contaReceberId } },
        select: { id: true }
    });
    const ids = vivas.map((p) => p.id);
    if (ids.length > 0) {
        await tx.pagamentoParcela.updateMany({
            where: { id: { in: ids } },
            data: { estornado: true, estornadoEm: new Date(), estornadoPorId: userId }
        });
    }
    await tx.parcela.updateMany({
        where: { contaReceberId },
        data: { status: 'CANCELADO', valorPago: null, valorDescontoTotal: 0, formaPagamento: null, dataPagamento: null, baixadoPorId: null }
    });
    await tx.contaReceber.update({
        where: { id: contaReceberId },
        data: { status: 'CANCELADO', aguardandoConciliacao: false }
    });
    return ids;
}

module.exports = { ORIGEM_RECEITA_AVULSA, ehReceitaAvulsa, cancelarReceitaAvulsaTx };
