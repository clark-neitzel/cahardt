// Botão "Devolver" dentro de Pedidos: quando ele aparece.
// Espelha o servidor (rotas de devolução) — mudou lá, muda aqui. Contrato em
// docs/devolucao-delivery-caixa/CONTRATO-F1.md.

// Quem pode usar o botão: admin, ou as DUAS permissões juntas.
export const podeDevolverPeloPedido = (perms) =>
    !!(perms?.admin || (perms?.Pode_Devolver_Pelo_Pedido && perms?.Pode_Fazer_Devolucao));

// Quem não enxerga os pedidos de todos só devolve os próprios.
export const pedidoNoAlcance = (user, pedido) =>
    !!(user?.permissoes?.admin
        || user?.permissoes?.pedidos?.clientes === 'todos'
        || (user?.id && pedido?.vendedorId === user.id));

// Situação do pedido que mostra o botão no cartão. Pedido numa carga com a entrega
// ainda pendente fica de fora: quem resolve é a entrega do motorista.
export const pedidoAceitaDevolucao = (p) =>
    !!p
    && !p.cancelado
    && !p.devolucaoFinalizada
    && p.statusEnvio !== 'EXCLUIDO'
    && p.situacaoCA === 'FATURADO'
    && !(p.embarqueId && (p.statusEntrega || 'PENDENTE') === 'PENDENTE');

const casas4 = (v) => Math.round(Number(v || 0) * 10000) / 10000;
export const arredondar2 = (v) => Math.round(Number(v || 0) * 100) / 100;

// O que o motorista marcou como devolvido vem por PRODUTO; a janela trabalha por LINHA
// do pedido (o mesmo produto pode estar em duas linhas). Reparte cada marcação entre as
// linhas daquele produto — primeiro as de mesmo preço — sem passar da quantidade da linha.
export const distribuirDevolvidosNasLinhas = (linhas = [], devolvidos = []) => {
    const porLinha = {}; // id da linha → quantidade
    devolvidos.forEach(dev => {
        let falta = casas4(dev.quantidade);
        const doProduto = linhas.filter(l => l.produtoId === dev.produtoId);
        const mesmoPreco = (l) => dev.valorBaseItem != null
            && Math.abs(Number(l.valor) - Number(dev.valorBaseItem)) < 0.005;
        [...doProduto.filter(mesmoPreco), ...doProduto.filter(l => !mesmoPreco(l))].forEach(linha => {
            const folga = casas4(Number(linha.quantidade) - (porLinha[linha.id] || 0));
            if (falta <= 0 || folga <= 0) return;
            const usa = Math.min(falta, folga);
            porLinha[linha.id] = casas4((porLinha[linha.id] || 0) + usa);
            falta = casas4(falta - usa);
        });
    });
    return porLinha;
};

// Devolução de uma parte: quanto o cliente ainda deve depois dela (é o que fica sem
// boleto/PIX, porque o antigo é cancelado). Espelha a conta do servidor.
// Devolve 0 quando a tela não tem como saber (vale então o aviso do servidor ao salvar).
export const saldoACobrarAposDevolucao = (pedido, valorDevolvido) => {
    const soma = (lista, fn) => arredondar2((lista || []).reduce((s, x) => s + Number(fn(x) || 0), 0));
    const conta = pedido?.contaReceber;
    const parcelas = (conta?.parcelas || []).filter(p => p.status !== 'CANCELADO');
    // Entrega parcial/devolvida com desconto no título: o desconto pode ser a própria
    // devolução, já abatida na baixa do Caixa — descontar de novo mostraria valor errado.
    if (['ENTREGUE_PARCIAL', 'DEVOLVIDO'].includes(pedido?.statusEntrega)
        && parcelas.some(p => Number(p.valorDescontoTotal) > 0)) return 0;
    const aberto = conta
        ? soma(parcelas, p => (p.status === 'PAGO'
            ? 0
            : Math.max(0, Number(p.valor) - Number(p.valorPago || 0) - Number(p.valorDescontoTotal || 0))))
        : soma(pedido?.itens, i => arredondar2(Number(i.valor) * Number(i.quantidade)));
    // PIX do QR já recebido que ainda não foi lançado no título também abate o que falta
    const pixDoQr = soma(
        (pedido?.cobrancasAsaas || []).filter(c => c.status === 'RECEBIDO' && !c.parcelaId),
        c => c.valorRecebido ?? c.valor
    );
    const pixForaDoTitulo = Math.max(0, pixDoQr - soma(parcelas, p => p.valorPago));
    return Math.max(0, arredondar2(aberto - Number(valorDevolvido || 0) - pixForaDoTitulo));
};
