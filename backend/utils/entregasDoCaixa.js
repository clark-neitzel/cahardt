/**
 * Quais entregas pertencem ao CAIXA de uma pessoa — PONTO ÚNICO (12/2026).
 *  • entrega de carga: o responsável pela carga (como sempre foi);
 *  • entrega SEM carga (Delivery/balcão): quem está no registro ATIVO de PedidoEntregaDireta.
 *
 * Usado por: valor a prestar, resumo, fechar, reabrir pendentes, relatório, pílulas do dia
 * e baixa (quitar-ca). NÃO usar em conferência de devoluções, entregas pendentes,
 * roteirização nem painel do entregador: lá só existe carga.
 *
 * Módulo sem dependências de propósito (evita ciclo entre os serviços do Caixa).
 */

const ROTULO_ENTREGA_SEM_CARGA = 'DELIVERY / BALCÃO';

/** Filtro Prisma de Pedido. Combine com `dataEntrega`/`statusEntrega` (nunca com outro `OR`). */
const whereEntregasDoCaixa = (usuarioId) => {
    // `responsavelId: undefined` casaria com TODAS as cargas — falha alto em vez de somar tudo
    if (!usuarioId) throw new Error('whereEntregasDoCaixa: usuário não informado.');
    return {
        OR: [
            { embarque: { responsavelId: usuarioId } },
            { embarqueId: null, entregasDiretas: { some: { usuarioId, desfeitaEm: null } } }
        ]
    };
};

/** `include`/`select` do registro ativo — o pedido precisa vir com `embarqueId`. */
const INCLUDE_ENTREGA_DIRETA = {
    where: { desfeitaEm: null },
    orderBy: { createdAt: 'desc' },
    select: {
        id: true, origem: true, usuarioId: true, usuarioNome: true, entregueEm: true, valorJaPago: true,
        lancadoPorId: true, lancadoPorNome: true, createdAt: true
    }
};

/** Registro ativo da entrega SEM carga (null para entrega de carga). */
const entregaDiretaDe = (pedido) => (pedido && !pedido.embarqueId ? (pedido.entregasDiretas?.[0] || null) : null);

/**
 * Esta entrega conta como MOVIMENTO do dia (pílula, conferência do dinheiro, virada, caixas do dia)?
 * Entrega de carga: sempre. Entrega sem carga só quando há linha de pagamento — a já paga fica
 * apenas como informação no caixa de quem teve outro movimento. `pedido` precisa vir com
 * `embarqueId` e `pagamentosReais` (valor > 0).
 */
const entregaContaComoMovimento = (pedido) => !!pedido?.embarqueId || (pedido?.pagamentosReais?.length || 0) > 0;

/** Quem MARCOU a entrega (no acerto, quem usou o botão — não quem ficou com o dinheiro). */
const quemMarcou = (registro) => (registro.origem === 'ACERTO' ? registro.lancadoPorId : registro.usuarioId);

/** Formato que as telas recebem (Caixa, relatório, auditoria, Delivery, Pedidos). */
const formatarEntregaDireta = (registro) => (registro ? {
    id: registro.id,
    origem: registro.origem, // DELIVERY | ACERTO
    usuarioId: registro.usuarioId,
    usuarioNome: registro.usuarioNome,
    marcadaEm: registro.createdAt,
    entregueEm: registro.entregueEm,
    lancadoPorId: registro.lancadoPorId || null,
    lancadoPorNome: registro.lancadoPorNome || null,
    valorJaPago: Number(registro.valorJaPago || 0)
} : null);

/** Campos do selo, iguais em toda resposta que lista entregas. */
const camposDoSelo = (pedido) => {
    const registro = entregaDiretaDe(pedido);
    return {
        origemEntrega: registro ? registro.origem : 'CARGA',
        seloEntrega: registro ? ROTULO_ENTREGA_SEM_CARGA : null,
        entregaDireta: formatarEntregaDireta(registro)
    };
};

module.exports = {
    ROTULO_ENTREGA_SEM_CARGA,
    whereEntregasDoCaixa,
    INCLUDE_ENTREGA_DIRETA,
    entregaDiretaDe,
    entregaContaComoMovimento,
    quemMarcou,
    formatarEntregaDireta,
    camposDoSelo
};
