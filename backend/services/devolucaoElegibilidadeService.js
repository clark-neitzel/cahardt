/**
 * "Este pedido pode ser devolvido, e como?" — PONTO ÚNICO da devolução feita pela tela
 * de Pedidos (botão Devolver, 11/2026). Usado pelo GET /devolucoes/elegibilidade/:id
 * (o que a tela mostra) E por devolucaoService._criar (o que o servidor aceita).
 *
 * Dois caminhos, decididos SEMPRE pelo estado do pedido (nunca por flag do cliente):
 *  • FLUXO DO CAIXA — statusEntrega ENTREGUE_PARCIAL ou DEVOLVIDO: como sempre foi
 *    (permissão Pode_Fazer_Devolucao; só barra devolução já finalizada).
 *  • CAMINHO NOVO — qualquer outro statusEntrega (PENDENTE / ENTREGUE): exige também
 *    Pode_Devolver_Pelo_Pedido, respeita o escopo de vendedor, bloqueia o que está na
 *    rua e dinheiro de entrega que ainda não passou pelo Caixa.
 *
 * Nos DOIS caminhos: cobrança de rota já COBRADA na rua e sem baixa no Caixa trava, e
 * boleto/PIX Asaas de parcela já pago e ainda sem a baixa automática também.
 *
 * Só LÊ o banco. Nenhuma chamada de rede e nenhuma escrita aqui.
 */
const prisma = require('../config/database');
const {
    round2, ehRecebimentoProprio, formaExigeBaixaNoCaixa
} = require('./recebimentoEntregaService');
const { normalizarChaveNFeTolerante } = require('../utils/documento');
const { INCLUDE_ENTREGA_DIRETA, entregaDiretaDe } = require('../utils/entregasDoCaixa');

const STATUS_FLUXO_CAIXA = ['ENTREGUE_PARCIAL', 'DEVOLVIDO'];
const STATUS_ENTREGUE = ['ENTREGUE', 'ENTREGUE_PARCIAL'];

const ehCaminhoNovo = (pedido) => !STATUS_FLUXO_CAIXA.includes(pedido?.statusEntrega);

/** Quem usa o caminho novo: admin, ou as DUAS chaves (nenhuma delas é objeto). */
const podeDevolverPeloPedido = (permissoes = {}) =>
    !!(permissoes.admin || (permissoes.Pode_Devolver_Pelo_Pedido && permissoes.Pode_Fazer_Devolucao));

/** Sem `pedidos.clientes === 'todos'`, o usuário só alcança os próprios pedidos. */
const alcancaPedido = (usuario, pedido) => {
    const p = usuario?.permissoes || {};
    if (p.admin || p.pedidos?.clientes === 'todos') return true;
    return !!usuario?.id && pedido?.vendedorId === usuario.id;
};

const reais = (v) => `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const soma = (lista, fn) => round2((lista || []).reduce((s, x) => s + Number(fn(x) || 0), 0));

const valorDosItens = (itens) => soma(itens, (i) => round2(Number(i.valor) * Number(i.quantidade)));

// As três leituras abaixo esperam parcelas com `pagamentos` vivos (estornado:false)
const parcelasVivas = (parcelas) => (parcelas || []).filter(p => p.status !== 'CANCELADO');
const lancamentos = (parcelas) => parcelasVivas(parcelas).flatMap(p => p.pagamentos || []).filter(l => !l.estornado);

/** DINHEIRO confirmado no título. Desconto não entra: não é dinheiro do cliente. */
const dinheiroRecebido = (parcelas) => soma(parcelasVivas(parcelas), p => p.valorPago);

// Baixas de 23/07 a 04/08/2026 gravaram o desconto da devolução ainda sem `origem`:
// só os textos que o próprio sistema escreve valem (desconto digitado à mão não entra)
const MOTIVO_DESCONTO_DE_DEVOLUCAO = /^Devolução (de mercadoria \(conferência do caixa\)|(TOTAL|PARCIAL) #)/;
const ehDescontoDeDevolucao = (l) => l.origem === 'DEVOLUCAO'
    || (!l.origem && MOTIVO_DESCONTO_DE_DEVOLUCAO.test(l.motivoDesconto || ''));

/** O que o título já abateu como devolução (ex.: desconto lançado na baixa do Caixa). */
const abatidoPorDevolucao = (parcelas) =>
    soma(lancamentos(parcelas).filter(ehDescontoDeDevolucao), l => l.valorDesconto);

/** Pix comum/cartão informado e ainda não confirmado pela Conciliação (inclui parcela cancelada). */
const aguardandoConciliacaoDe = (parcelas) => soma(
    (parcelas || []).flatMap(p => p.pagamentos || []).filter(l => !l.estornado && l.confirmado === false),
    l => l.valorRecebido);

/**
 * Devolvido por inteiro SEM ter sido entregue: não há venda para faturar.
 * "Entregue" é o MESMO critério da elegibilidade (`foiEntregue`): confirmado na entrega OU
 * marcado Entregue no Delivery (pedido antigo do quadro, ainda com statusEntrega PENDENTE).
 * Usado pela trava de `focusNfeEmissaoService.emitirVenda`, pela fila de emissão e pelos
 * contadores de nota das Pendências.
 * O quadro Delivery não tem relação no banco com o pedido, por isso a consulta em dois passos.
 */
const whereDevolvidoAntesDaEntrega = async (db = prisma) => {
    const base = {
        devolucaoFinalizada: true,
        statusEntrega: 'PENDENTE',
        devolucoes: { some: { status: 'ATIVA', escopo: 'TOTAL' } }
    };
    const candidatos = await db.pedido.findMany({ where: base, select: { id: true } });
    if (!candidatos.length) return base;
    const entregues = await db.deliveryStatus.findMany({
        where: { etapa: 'ENTREGUE', pedidoId: { in: candidatos.map(c => c.id) } },
        select: { pedidoId: true }
    });
    if (!entregues.length) return base;
    return { ...base, id: { notIn: entregues.map(e => e.pedidoId) } };
};

/** Este pedido (já carregado) foi devolvido por inteiro sem ter sido entregue? */
const devolvidoSemTerSidoEntregue = async (pedido, db = prisma) => {
    if (!pedido?.devolucaoFinalizada || foiEntregue(pedido, await etapaDelivery(pedido.id))) return false;
    if (pedido.statusEntrega !== 'PENDENTE') return false;
    return (await db.devolucao.count({ where: { pedidoOriginalId: pedido.id, status: 'ATIVA', escopo: 'TOTAL' } })) > 0;
};

/** A NF-e de venda (ou da bonificação) está na SEFAZ esperando retorno? */
async function notaDeVendaProcessando(pedidoId) {
    const ambiente = require('./focusNfeService').ambiente();
    const nota = await prisma.notaFiscalApp.findUnique({
        where: { ref: `nf-${ambiente === 'producao' ? 'p' : 'h'}-${pedidoId}` },
        select: { status: true }
    });
    return nota?.status === 'PROCESSANDO';
}

/**
 * Dinheiro do QR PIX da entrega (cobrança Asaas SEM parcela) que o banco já recebeu mas
 * que AINDA NÃO está lançado no título. O que já foi lançado pelo Caixa/Conciliação entra
 * no `valorPago` das parcelas e não pode ser contado duas vezes.
 *
 * @param cobrancas cobranças do pedido (só entram as RECEBIDO sem parcela)
 * @param parcelas  parcelas com `pagamentos` vivos (estornado:false)
 */
function pixRecebidoSemLancamento(cobrancas, parcelas, contaAsaasCaId = null) {
    const recebido = soma(
        (cobrancas || []).filter(c => c.status === 'RECEBIDO' && !c.parcelaId),
        c => c.valorRecebido ?? c.valor
    );
    if (recebido <= 0) return 0;
    const lancado = soma(
        (parcelas || []).flatMap(p => p.pagamentos || []).filter(l =>
            !l.estornado && l.origem !== 'ASAAS' && (
                String(l.formaPagamento || '').toLowerCase().includes('asaas')
                || (contaAsaasCaId && l.contaFinanceiraCaId === contaAsaasCaId)
            )),
        l => l.valorRecebido
    );
    return Math.max(0, round2(recebido - lancado));
}

/**
 * Há dinheiro recebido na entrega que ainda não passou pela baixa do Caixa? Devolver
 * nesse estado cancelaria o título por baixo de um dinheiro que não está em lugar
 * nenhum do financeiro.
 * Devolve o valor pendente (0 = nada pendente).
 */
function recebimentoSemBaixa(pedido) {
    const linhas = (pedido.pagamentosReais || []).filter(p =>
        Number(p.valor) > 0 && ehRecebimentoProprio(p) && formaExigeBaixaNoCaixa(p));
    if (linhas.length === 0) return 0;
    if (pedido.baixaCaRealizada) return 0;
    if (pedido.contaReceber?.status === 'QUITADO') return 0;
    const recebido = soma(linhas, l => l.valor);
    // Entrega sem carga: o que foi baixado ANTES de ela ser gravada pagou outra coisa e não
    // prova que o dinheiro desta entrega entrou no título
    const direta = entregaDiretaDe(pedido);
    const noTitulo = soma(
        (pedido.contaReceber?.parcelas || []).flatMap(p => p.pagamentos || []).filter(l =>
            !l.estornado && ['CAIXA_BAIXA_CA', 'CAIXA_ROTA'].includes(l.origem)
            && (!direta || l.createdAt >= direta.createdAt)),
        l => l.valorRecebido
    );
    const falta = round2(recebido - noTitulo);
    return falta > 0.01 ? falta : 0;
}

/**
 * Cobrança de rota COBRADA = o dinheiro está com quem cobrou e ainda fora do título. Devolver
 * agora cancelaria ou reduziria a parcela por baixo dele. PENDENTE não conta: ninguém recebeu.
 * Devolve a mensagem para a tela, ou null. Dentro de transação, passar o `tx` com as
 * parcelas já travadas.
 */
async function motivoCobrancaDeRotaSemBaixa(pedidoId, db = prisma) {
    const cobradas = await db.cobrancaRota.findMany({
        where: { status: 'COBRADA', parcela: { contaReceber: { pedidoId } } },
        select: { valorCobrado: true, dataReferencia: true, cobradoPor: { select: { nome: true } } },
        orderBy: { cobradoEm: 'asc' }
    });
    if (cobradas.length === 0) return null;
    const detalhes = cobradas.map(c => {
        const [, mes, dia] = String(c.dataReferencia || '').split('-');
        return `${reais(c.valorCobrado)}${c.cobradoPor?.nome ? ` recebidos por ${c.cobradoPor.nome}` : ''}`
            + (dia ? ` em ${dia}/${mes}` : '');
    }).join('; ');
    return `Há cobrança de rota deste pedido ainda sem baixa (${detalhes}). `
        + 'Dê a baixa da cobrança no Caixa antes de devolver.';
}

/**
 * Boleto/PIX Asaas DE PARCELA já pago, com a baixa automática ainda por entrar. Devolver agora
 * cancelaria a parcela e a baixa passaria a falhar para sempre, sem crédito nem aviso.
 * Só trava parcela que ainda pode receber a baixa: PAGO (quitada por outro caminho) e CANCELADO
 * (a baixa nunca entra) não prendem o pedido. O PIX da entrega não tem parcela e fica de fora.
 * Devolve a mensagem para a tela, ou null. Dentro de transação, passar o `tx` com as
 * parcelas já travadas.
 */
async function motivoPagamentoAsaasSemBaixa(pedidoId, db = prisma) {
    const { AMBIENTE } = require('./asaasService');
    const pagas = await db.cobrancaAsaas.findMany({
        where: {
            ambiente: AMBIENTE,
            status: 'RECEBIDO',
            baixaAppOk: false,
            parcela: { contaReceber: { pedidoId }, status: { notIn: ['PAGO', 'CANCELADO'] } }
        },
        select: { valor: true, valorRecebido: true }
    });
    if (pagas.length === 0) return null;
    const total = soma(pagas, c => c.valorRecebido ?? c.valor);
    return `O boleto/PIX deste pedido foi pago (${reais(total)}) e a baixa ainda não entrou. `
        + 'Aguarde alguns minutos ou avise o administrador.';
}

async function contaAsaas(db = prisma) {
    try {
        const cfg = await db.appConfig.findUnique({ where: { key: 'asaas_conta_financeira_ca_id' } });
        return cfg?.value || null;
    } catch (_) {
        return null;
    }
}

/** Pedido com tudo que a avaliação (e o registro da devolução) precisa. null = não existe. */
async function carregarPedido(pedidoId, db = prisma) {
    return db.pedido.findUnique({
        where: { id: pedidoId },
        include: {
            itens: { include: { produto: { select: { id: true, nome: true } } } },
            cliente: { select: { Nome: true, NomeFantasia: true } },
            embarque: { select: { numero: true, responsavelId: true } },
            pagamentosReais: true,
            kitFestaPedido: { select: { id: true, numero: true, status: true } },
            entregasDiretas: INCLUDE_ENTREGA_DIRETA,
            contaReceber: {
                include: {
                    parcelas: {
                        orderBy: { numeroParcela: 'asc' },
                        include: { pagamentos: { where: { estornado: false } } }
                    }
                }
            }
        }
    });
}

/** Etapa do quadro Delivery (null = pedido fora do quadro). */
async function etapaDelivery(pedidoId) {
    const ds = await prisma.deliveryStatus.findUnique({ where: { pedidoId }, select: { etapa: true } });
    return ds?.etapa || null;
}

/** "Entregue" = confirmado na entrega (motorista/balcão) OU marcado Entregue no Delivery. */
const foiEntregue = (pedido, etapa) =>
    STATUS_ENTREGUE.includes(pedido.statusEntrega)
    || (pedido.statusEntrega !== 'DEVOLVIDO' && etapa === 'ENTREGUE');

/** A nota de devolução sai? Só com NF de origem (venda ou bonificação) utilizável. */
async function avaliarNota(pedido) {
    if (pedido.especial) {
        return { geraNota: false, texto: 'Pedido especial não gera nota fiscal.' };
    }
    const emissao = require('./focusNfeEmissaoService');
    if (pedido.bonificacao) {
        const nota = await emissao.notaBonificacaoAutorizada(pedido.id);
        return nota
            ? { geraNota: true, texto: 'A nota fiscal de devolução da bonificação será emitida automaticamente ao registrar.' }
            : { geraNota: false, texto: 'Esta bonificação não tem NF-e autorizada: a devolução fica só no estoque, sem nota fiscal.' };
    }
    const notaVenda = await emissao.notaAutorizadaDoPedido(pedido.id);
    if (normalizarChaveNFeTolerante(notaVenda?.chave || pedido.nfeChave || '')) {
        return { geraNota: true, texto: 'A nota fiscal de devolução será emitida automaticamente ao registrar.' };
    }
    return {
        geraNota: false,
        texto: 'Este pedido não tem NF-e de venda autorizada: a devolução será registrada sem nota fiscal.'
    };
}

/**
 * @param pedido  objeto de `carregarPedido`
 * @param usuario req.user ({ id, permissoes })
 * @returns {{ pode, motivo, httpStatus, codigo, somenteTotal, entregue, geraNota, avisos, pedido, caminhoNovo, etapaDelivery }}
 */
async function avaliarElegibilidade(pedido, usuario) {
    const permissoes = usuario?.permissoes || {};
    const caminhoNovo = ehCaminhoNovo(pedido);
    const etapa = await etapaDelivery(pedido.id);
    const entregue = foiEntregue(pedido, etapa);
    const somenteTotal = caminhoNovo ? !entregue : pedido.statusEntrega === 'DEVOLVIDO';

    const base = {
        pode: false,
        motivo: null,
        httpStatus: null,
        codigo: null,
        somenteTotal,
        entregue,
        geraNota: false,
        avisos: [],
        pedido: {
            id: pedido.id,
            numero: pedido.numero,
            especial: !!pedido.especial,
            bonificacao: !!pedido.bonificacao,
            clienteNome: pedido.cliente?.NomeFantasia || pedido.cliente?.Nome || null,
            statusEntrega: pedido.statusEntrega,
            valorTotal: valorDosItens(pedido.itens),
            valorFrete: Number(pedido.valorFrete || 0)
        },
        caminhoNovo,
        etapaDelivery: etapa
    };
    const negar = (motivo, codigo, httpStatus = 400) => ({ ...base, motivo, codigo, httpStatus });

    if (caminhoNovo) {
        if (!podeDevolverPeloPedido(permissoes)) {
            return negar('Você não tem permissão para devolver pela tela de Pedidos. Peça ao administrador a permissão "Devolver pela Tela de Pedidos".', 'SEM_PERMISSAO', 403);
        }
        if (!alcancaPedido(usuario, pedido)) {
            return negar('Este pedido é de outro vendedor. Você só pode devolver os seus pedidos.', 'OUTRO_VENDEDOR', 403);
        }
        if (pedido.cancelado) return negar('Pedido cancelado não pode ser devolvido.', 'CANCELADO');
        if (pedido.statusEnvio === 'EXCLUIDO') return negar('Pedido excluído não pode ser devolvido.', 'EXCLUIDO');
        if (pedido.situacaoCA !== 'FATURADO') {
            return negar('Só dá para devolver pedido faturado. Se a venda não vai acontecer, use Cancelar.', 'NAO_FATURADO');
        }
    }

    if (pedido.devolucaoFinalizada) {
        return negar('Este pedido já possui uma devolução finalizada.', 'JA_DEVOLVIDO');
    }

    const cobradaNaRua = await motivoCobrancaDeRotaSemBaixa(pedido.id);
    if (cobradaNaRua) return negar(cobradaNaRua, 'COBRANCA_ROTA_SEM_BAIXA');

    const asaasSemBaixa = await motivoPagamentoAsaasSemBaixa(pedido.id);
    if (asaasSemBaixa) return negar(asaasSemBaixa, 'ASAAS_PAGO_SEM_BAIXA');

    if (caminhoNovo) {
        if (pedido.embarqueId && (pedido.statusEntrega || 'PENDENTE') === 'PENDENTE') {
            const carga = pedido.embarque?.numero ? ` #${pedido.embarque.numero}` : '';
            return negar(`Este pedido está na carga${carga} e a entrega ainda não foi registrada. Aguarde a entrega ou tire o pedido da carga.`, 'EM_CARGA');
        }
        if (await notaDeVendaProcessando(pedido.id)) {
            return negar('A nota fiscal deste pedido ainda está em processamento — aguarde o retorno da SEFAZ para devolver.', 'NF_PROCESSANDO');
        }
        const semBaixa = recebimentoSemBaixa(pedido);
        if (semBaixa > 0) {
            return negar(`O pagamento recebido na entrega (${reais(semBaixa)}) ainda não teve baixa no Caixa. Faça a baixa no Caixa antes de devolver.`, 'SEM_BAIXA_CAIXA');
        }
        if (pedido.contaReceber?.aguardandoConciliacao === true) {
            return negar('Há pagamento em Pix/cartão deste pedido aguardando a Conciliação Bancária. Concilie antes de devolver.', 'AGUARDANDO_CONCILIACAO');
        }
    }

    // ── Pode devolver: monta nota e avisos ──
    const avisos = [];
    const aviso = (tipo, texto) => avisos.push({ tipo, texto });

    if (caminhoNovo && !entregue) {
        aviso('INFO', 'Pedido ainda não entregue: só dá para devolver o pedido inteiro.');
    }
    if (caminhoNovo && !entregue && etapa === 'SAINDO') {
        aviso('INFO', 'O Delivery marca este pedido como "Saiu para entrega". Registre a devolução só se a mercadoria já voltou.');
    }
    const kit = pedido.kitFestaPedido;
    if (caminhoNovo && !entregue && kit && ['CONVERTIDO', 'APROVADO'].includes(kit.status)) {
        aviso('INFO', `A reserva do Kit Festa #${kit.numero} será cancelada e o horário liberado.`);
    }
    if (Number(pedido.valorFrete || 0) > 0) {
        aviso('INFO', `A taxa de entrega de ${reais(pedido.valorFrete)} não faz parte da devolução (fica fora do título e da nota).`);
    }

    const nota = await avaliarNota(pedido);
    aviso('NOTA', nota.texto);

    const parcelas = pedido.contaReceber?.parcelas || [];
    const parcelaIds = parcelas.map(p => p.id);
    const { AMBIENTE } = require('./asaasService');
    const cobrancas = await prisma.cobrancaAsaas.findMany({
        where: {
            ambiente: AMBIENTE,
            status: { in: ['PENDENTE', 'EXPIRADO', 'RECEBIDO'] },
            OR: [{ pedidoId: pedido.id }, ...(parcelaIds.length ? [{ parcelaId: { in: parcelaIds } }] : [])]
        },
        select: { id: true, status: true, valor: true, valorRecebido: true, parcelaId: true }
    });

    const jaPago = round2(dinheiroRecebido(parcelas)
        + pixRecebidoSemLancamento(cobrancas, parcelas, await contaAsaas()));
    if (jaPago > 0.01) {
        aviso('CREDITO', somenteTotal
            ? `O cliente já pagou ${reais(jaPago)}. Esse valor vira crédito a devolver ao cliente — o acerto é manual.`
            : `O cliente já pagou ${reais(jaPago)}. Se a devolução passar do que ainda falta pagar, a diferença vira crédito a devolver ao cliente — o acerto é manual.`);
    }
    const jaAbatido = abatidoPorDevolucao(parcelas);
    if (jaAbatido > 0.01) {
        aviso('INFO', `${reais(jaAbatido)} já foram abatidos como devolução na baixa do Caixa: até esse valor, o título não é reduzido de novo nem gera crédito.`);
    }

    const abertas = cobrancas.filter(c => ['PENDENTE', 'EXPIRADO'].includes(c.status));
    if (abertas.length > 0) {
        aviso('COBRANCA', 'O boleto/PIX em aberto deste pedido será cancelado no Asaas. Reverter a devolução depois não recria o boleto/PIX.');
    }

    return { ...base, pode: true, geraNota: nota.geraNota, avisos };
}

module.exports = {
    STATUS_FLUXO_CAIXA,
    ehCaminhoNovo,
    podeDevolverPeloPedido,
    alcancaPedido,
    carregarPedido,
    etapaDelivery,
    foiEntregue,
    contaAsaas,
    pixRecebidoSemLancamento,
    recebimentoSemBaixa,
    motivoCobrancaDeRotaSemBaixa,
    motivoPagamentoAsaasSemBaixa,
    valorDosItens,
    reais,
    dinheiroRecebido,
    abatidoPorDevolucao,
    aguardandoConciliacaoDe,
    whereDevolvidoAntesDaEntrega,
    devolvidoSemTerSidoEntregue,
    avaliarElegibilidade
};
