const prisma = require('../config/database');
const estoqueService = require('./estoqueService');
const { statusParcelaPos, recalcularStatusConta, round2 } = require('./recebimentoEntregaService');
const { travarParcelas } = require('./tituloCobravelService');
const elegibilidade = require('./devolucaoElegibilidadeService');
const { reais, dinheiroRecebido, abatidoPorDevolucao, aguardandoConciliacaoDe } = elegibilidade;

/** Quanto desta parcela JÁ foi liquidado (dinheiro recebido + desconto concedido). */
const jaLiquidado = (p) => round2(Number(p.valorPago || 0) + Number(p.valorDescontoTotal || 0));

// Trecho gravado na observação quando a devolução cancela a reserva do Kit Festa.
// É também o que a reversão procura para saber que foi ELA que cancelou a reserva.
const MARCA_KIT_CANCELADO = 'reserva cancelada por esta devolução';

const erroHttp = (mensagem, statusCode = 400) => Object.assign(new Error(mensagem), { statusCode });

// Meio milésimo: abaixo da menor fração que o banco guarda (3 casas)
const FOLGA_QTD = 0.0005;
// Tira o resto de ponto flutuante das SOMAS/SUBTRAÇÕES (0,1 + 0,2)
const semResto = (v) => Math.round(v * 1e9) / 1e9;

/**
 * Casa o que foi enviado com as LINHAS do pedido (o mesmo produto pode ocupar mais de uma):
 *  • com `itemId`: preço e limite são os DAQUELA linha;
 *  • sem `itemId`: a quantidade é distribuída pelas linhas do produto, na ordem do pedido,
 *    e recusada acima da soma delas.
 * Devolve uma linha de devolução por linha do pedido; `total` = TODAS as linhas devolvidas
 * exatamente por inteiro.
 */
function montarItensDevolvidos(itensPedido, enviados) {
    const linhas = itensPedido.map(item => ({ item, pedida: Number(item.quantidade), devolvida: 0 }));
    const resta = (l) => semResto(l.pedida - l.devolvida);
    const nomeDe = (l) => l.item.produto?.nome || l.item.produtoId;
    const excede = (q, limite, nome) => erroHttp(
        `Quantidade devolvida (${q}) excede a quantidade original (${limite}) do produto ${nome}.`);

    const lidos = (enviados || []).map(e => {
        const quantidade = Number(e?.quantidade);
        if (!Number.isFinite(quantidade) || quantidade < 0) throw erroHttp('Quantidade devolvida inválida.');
        return { itemId: e.itemId || null, produtoId: e.produtoId || null, quantidade };
    });

    // Primeiro quem aponta a linha; o resto se acomoda no que sobrou
    for (const e of lidos.filter(x => x.itemId)) {
        const l = linhas.find(x => x.item.id === e.itemId);
        if (!l || (e.produtoId && e.produtoId !== l.item.produtoId)) {
            throw erroHttp('Item não encontrado no pedido original. Atualize a tela e tente de novo.');
        }
        if (e.quantidade > resta(l) + FOLGA_QTD) throw excede(semResto(l.devolvida + e.quantidade), l.pedida, nomeDe(l));
        l.devolvida = semResto(l.devolvida + Math.min(e.quantidade, resta(l)));
    }
    for (const e of lidos.filter(x => !x.itemId)) {
        const doProduto = linhas.filter(x => x.item.produtoId === e.produtoId);
        if (doProduto.length === 0) throw erroHttp(`Produto ${e.produtoId} não encontrado no pedido original.`);
        let falta = e.quantidade;
        for (const l of doProduto) {
            const usa = Math.min(falta, resta(l));
            if (usa <= 0) continue;
            l.devolvida = semResto(l.devolvida + usa);
            falta = semResto(falta - usa);
        }
        if (falta > FOLGA_QTD) {
            const pedida = semResto(doProduto.reduce((s, l) => s + l.pedida, 0));
            const enviada = semResto(lidos.filter(x => x.produtoId === e.produtoId).reduce((s, x) => s + x.quantidade, 0));
            throw excede(enviada, pedida, nomeDe(doProduto[0]));
        }
    }

    // Sobra de arredondamento menor que a folga = linha inteira
    for (const l of linhas) if (l.devolvida > 0 && resta(l) < FOLGA_QTD) l.devolvida = l.pedida;

    const itens = linhas.filter(l => l.devolvida > 0).map(l => {
        const valorUnitario = parseFloat(l.item.valor);
        return {
            produtoId: l.item.produtoId, quantidade: l.devolvida, valorUnitario,
            valorTotal: round2(l.devolvida * valorUnitario)
        };
    });
    const total = itens.length > 0 && linhas.every(l => l.devolvida === l.pedida || l.pedida <= 0);
    return { itens, total };
}

// Cancela no Asaas os boletos/PIX ainda pagáveis das parcelas informadas.
// Melhor esforço e fora de qualquer transação (é chamada de rede).
// `usuario` ({ id, nome } de quem registrou a devolução) só serve para o histórico do pedido saber quem acionou.
async function cancelarCobrancasDasParcelas(parcelaIds, motivo, usuario) {
    const resultado = { canceladas: 0, erros: [] };
    for (const parcelaId of parcelaIds || []) {
        try {
            const r = await require('./asaasService').cancelarCobrancasDaParcela(parcelaId, motivo, { usuario });
            resultado.canceladas += r.canceladas;
            resultado.erros.push(...r.erros);
        } catch (err) {
            console.error('[Devolucao] Falha ao cancelar cobranças no Asaas:', err.message);
            resultado.erros.push({ erro: err.message });
        }
    }
    return resultado;
}

// Mesma ideia, varrendo pelo PEDIDO (pega o QR PIX da entrega, que não tem parcela).
async function cancelarCobrancasDoPedido(pedidoId, motivo, usuario) {
    try {
        return await require('./asaasService').cancelarCobrancasDoPedido(pedidoId, motivo, { usuario });
    } catch (err) {
        console.error('[Devolucao] Falha ao cancelar cobranças do pedido no Asaas:', err.message);
        return { canceladas: 0, erros: [{ erro: err.message }] };
    }
}

// Quem registrou a devolução, no formato que o cancelamento do Asaas grava ({ id, nome }).
// Só para o HISTÓRICO do pedido: roda fora de transação, NUNCA lança e NUNCA afeta a devolução nem a
// NF de devolução — qualquer falha aqui só deixa o cancelamento sem autor/nome.
async function autorDaDevolucao(registradoPorId, usuario) {
    const id = registradoPorId || usuario?.id || null;
    if (!id) return undefined;
    let nome = (usuario && usuario.id === id ? (usuario.nome || usuario.login) : null) || null;
    if (!nome) {
        try {
            const v = await prisma.vendedor.findUnique({ where: { id }, select: { nome: true } });
            nome = v?.nome || null;
        } catch (err) {
            console.error('[Devolucao] Não achou o nome de quem registrou (só afeta o histórico):', err.message);
        }
    }
    return { id, nome };
}

/**
 * Cobrança que CONTINUA aberta depois da tentativa de cancelamento vira aviso para quem
 * registrou. Conferido no banco (e não só pela lista de erros) porque o Asaas desligado
 * ou uma exceção no meio também deixam o boleto/PIX pagável.
 * `abertas` = essas cobranças; null quando não deu para conferir.
 */
async function conferirCobrancasAbertas(pedidoId, parcelaIds, erros) {
    const manual = 'cancele manualmente no Asaas.';
    try {
        const { AMBIENTE } = require('./asaasService');
        const abertas = await prisma.cobrancaAsaas.findMany({
            where: {
                ambiente: AMBIENTE,
                status: { in: ['PENDENTE', 'EXPIRADO'] },
                OR: [{ pedidoId }, ...(parcelaIds.length ? [{ parcelaId: { in: parcelaIds } }] : [])]
            },
            select: { asaasPaymentId: true, tipo: true, valor: true, parcelaId: true }
        });
        const alertas = abertas.map(c => {
            const erro = erros.find(e => e.paymentId === c.asaasPaymentId)?.erro;
            return `Não foi possível cancelar no Asaas o ${c.tipo === 'BOLETO' ? 'boleto' : 'PIX'} de ${reais(c.valor)} `
                + `(${c.asaasPaymentId})${erro ? `: ${erro}` : ''} — ${manual}`;
        });
        return { alertas, abertas };
    } catch (err) {
        console.error('[Devolucao] Falha ao conferir cobranças que ficaram abertas:', err.message);
        return {
            alertas: [`Não foi possível conferir se o boleto/PIX deste pedido foi cancelado — confira e ${manual}`],
            abertas: null
        };
    }
}

/**
 * "Sobram R$ X a cobrar": do que o pedido ainda tem a cobrar, o que ficou SEM cobrança
 * ativa — vale também a parcela que nunca teve boleto. Fica de fora o que segue coberto:
 * a parcela com boleto/PIX ainda aberto (ex.: o cancelamento falhou) e o valor do PIX do
 * pedido (sem parcela) ainda aberto.
 */
function saldoSemCobrancaAtiva(aCobrarNoPedido, aCobrarPorParcela, abertas) {
    const parcelasCobertas = new Set(abertas.map(c => c.parcelaId).filter(Boolean));
    const nasParcelas = [...parcelasCobertas].reduce((s, id) => s + (aCobrarPorParcela.get(id) || 0), 0);
    const semParcela = abertas.filter(c => !c.parcelaId).reduce((s, c) => s + Number(c.valor), 0);
    return Math.max(0, round2(aCobrarNoPedido - nasParcelas - semParcela));
}

const devolucaoService = {

    listar: async (filtros = {}) => {
        const { clienteId, pedidoId, tipo, status, dataInicio, dataFim, pagina = 1, tamanhoPagina = 50 } = filtros;
        const where = {};

        if (clienteId) where.clienteId = clienteId;
        if (pedidoId) where.pedidoOriginalId = pedidoId;
        if (tipo) where.tipo = tipo;
        if (status) where.status = status;
        if (dataInicio || dataFim) {
            where.dataDevolucao = {};
            if (dataInicio) where.dataDevolucao.gte = new Date(dataInicio + 'T00:00:00.000Z');
            if (dataFim) where.dataDevolucao.lte = new Date(dataFim + 'T23:59:59.999Z');
        }

        const skip = (pagina - 1) * tamanhoPagina;
        const [items, total] = await Promise.all([
            prisma.devolucao.findMany({
                where,
                include: {
                    pedidoOriginal: { select: { id: true, numero: true, especial: true, bonificacao: true, statusEntrega: true, nomeCondicaoPagamento: true } },
                    cliente: { select: { UUID: true, Nome: true, NomeFantasia: true } },
                    registradoPor: { select: { id: true, nome: true } },
                    revertidoPor: { select: { id: true, nome: true } },
                    motorista: { select: { id: true, nome: true } },
                    itens: { include: { produto: { select: { id: true, nome: true, codigo: true } } } }
                },
                orderBy: { dataDevolucao: 'desc' },
                skip,
                take: tamanhoPagina
            }),
            prisma.devolucao.count({ where })
        ]);

        // Anexa a NF-e de devolução emitida pelo app (Focus), se houver, no ambiente atual
        try {
            const focusNfe = require('./focusNfeService');
            const prefixo = `nfd-${focusNfe.ambiente() === 'producao' ? 'p' : 'h'}-`;
            const refs = items.map(d => `${prefixo}${d.id}`);
            const notas = refs.length
                ? await prisma.notaFiscalApp.findMany({ where: { ref: { in: refs } } })
                : [];
            const porRef = new Map(notas.map(n => [n.ref, n]));
            for (const d of items) d.notaFiscalDevolucao = porRef.get(`${prefixo}${d.id}`) || null;
        } catch (e) {
            console.error('[Devolucao] Falha ao anexar NF de devolução:', e.message);
        }

        // Bonificação COM NOTA (09/2026): `pedidoOriginal.nfBonificacaoAutorizada` = resumo
        // da NF-e de bonificação AUTORIZADA da BN# (null nos demais — venda, especial, BN#
        // sem nota ou com nota PROCESSANDO/ERRO). É o que a aba Devoluções usa para mostrar
        // o selo/DANFE da BN#. Contrato do front: null | { id, numero, serie, chave }.
        // try/catch próprio: falha aqui NUNCA derruba a lista.
        try {
            const idsBn = [...new Set(items.filter(d => d.pedidoOriginal?.bonificacao).map(d => d.pedidoOriginal.id))];
            const emissao = require('./focusNfeEmissaoService');
            const mapaBn = idsBn.length ? await emissao.mapaNotasBonificacaoAutorizadas(idsBn) : new Map();
            for (const d of items) {
                if (!d.pedidoOriginal) continue;
                d.pedidoOriginal.nfBonificacaoAutorizada = d.pedidoOriginal.bonificacao
                    ? emissao.resumoNotaParaFront(mapaBn.get(d.pedidoOriginal.id) || null)
                    : null;
            }
        } catch (e) {
            console.error('[Devolucao] Falha ao anexar NF-e da bonificação:', e.message);
        }

        return { items, total, pagina, tamanhoPagina };
    },

    detalhar: async (id) => {
        return prisma.devolucao.findUnique({
            where: { id },
            include: {
                pedidoOriginal: {
                    select: {
                        id: true, numero: true, especial: true, bonificacao: true,
                        statusEntrega: true, motivoDevolucao: true, dataEntrega: true,
                        nomeCondicaoPagamento: true, clienteId: true,
                        itens: { include: { produto: { select: { id: true, nome: true, codigo: true } } } },
                        itensDevolvidos: true
                    }
                },
                cliente: { select: { UUID: true, Nome: true, NomeFantasia: true } },
                registradoPor: { select: { id: true, nome: true } },
                revertidoPor: { select: { id: true, nome: true } },
                motorista: { select: { id: true, nome: true } },
                itens: { include: { produto: { select: { id: true, nome: true, codigo: true } } } }
            }
        });
    },

    /**
     * Cria devolução para pedido especial (sem nota CA).
     * @param {Object} params
     * @param {string} params.pedidoId - ID do pedido original
     * @param {Array} params.itens - [{ produtoId, quantidade }]
     * @param {string} params.motivo - Motivo da devolução
     * @param {string} [params.observacao]
     * @param {string} params.registradoPorId - ID do usuário que registrou
     * @param {Object} [params.usuario] - req.user; obrigatório quando o pedido não está
     *        PARCIAL/DEVOLVIDO (devolução pela tela de Pedidos confere a permissão)
     */
    criarEspecial: async ({ pedidoId, itens, motivo, observacao, registradoPorId, usuario }) => {
        return devolucaoService._criar({
            pedidoId, itens, motivo, observacao, registradoPorId, usuario,
            tipo: 'ESPECIAL'
        });
    },

    /**
     * Cria devolução para pedido que foi pro Conta Azul (com nota).
     */
    criarContaAzul: async ({ pedidoId, itens, motivo, observacao, notaDevolucaoCA, pdfDevolucaoUrl, registradoPorId, usuario }) => {
        return devolucaoService._criar({
            pedidoId, itens, motivo, observacao, registradoPorId, usuario,
            tipo: 'CONTA_AZUL', notaDevolucaoCA, pdfDevolucaoUrl
        });
    },

    /**
     * Lógica interna de criação de devolução (compartilhada entre especial e CA).
     */
    _criar: async ({ pedidoId, itens, motivo, observacao, registradoPorId, tipo, notaDevolucaoCA, pdfDevolucaoUrl, usuario }) => {
        // 1. Buscar pedido original com tudo necessário
        const pedido = await elegibilidade.carregarPedido(pedidoId);
        if (!pedido) throw new Error('Pedido não encontrado.');
        if (!Array.isArray(itens)) throw new Error('Formato inválido para itens.');
        const motivoLimpo = String(motivo || '').trim();
        if (!motivoLimpo) throw erroHttp('Informe o motivo da devolução.');

        // Dois caminhos, decididos pelo estado do pedido (nunca por flag do cliente):
        // PARCIAL/DEVOLVIDO = conferência do Caixa, como sempre; qualquer outro estado =
        // devolução pela tela de Pedidos (permissão própria e bloqueios do serviço).
        const caminhoNovo = elegibilidade.ehCaminhoNovo(pedido);
        let avaliacao = null;
        if (caminhoNovo) {
            avaliacao = await elegibilidade.avaliarElegibilidade(pedido, usuario);
            if (!avaliacao.pode) throw erroHttp(avaliacao.motivo, avaliacao.httpStatus || 400);
            // Pedido normal pela rota de especial nasceria como ESPECIAL e nunca emitiria a NF.
            const semNota = !!(pedido.especial || pedido.bonificacao);
            if (semNota !== (tipo === 'ESPECIAL')) {
                throw erroHttp(semNota
                    ? 'Pedido especial ou bonificação não é devolvido pela rota de pedido com nota.'
                    : 'Pedido com nota não pode ser devolvido como especial.');
            }
        } else if (pedido.devolucaoFinalizada) {
            throw new Error('Este pedido já possui uma devolução finalizada.');
        }

        // 2. Validar itens contra as linhas do pedido original
        const somenteTotal = caminhoNovo && avaliacao.somenteTotal;
        const { itens: itensValidados, total: envioTotal } = montarItensDevolvidos(pedido.itens, itens);
        if (somenteTotal && !envioTotal) {
            throw erroHttp('Este pedido ainda não foi entregue: só dá para devolver o pedido inteiro.');
        }

        if (itensValidados.length === 0) throw new Error('Nenhum item válido para devolução.');
        const valorTotalDevolucao = round2(itensValidados.reduce((s, i) => s + i.valorTotal, 0));

        // 3. Determinar escopo
        const escopo = envioTotal ? 'TOTAL' : 'PARCIAL';

        // 4. Contexto da entrega
        const motoristaId = pedido.embarque?.responsavelId || null;
        const dataEntregaOriginal = pedido.dataEntrega || null;
        const caixaDataReferencia = pedido.dataEntrega
            ? pedido.dataEntrega.toISOString().slice(0, 10)
            : null;

        // Pedido que volta ANTES de ser entregue (só existe pelo caminho novo, sempre total)
        const antesDaEntrega = caminhoNovo && !avaliacao.entregue;

        // Lidos fora da transação (configuração, não muda no meio)
        const contaAsaasCaId = await elegibilidade.contaAsaas();
        const { AMBIENTE } = require('./asaasService');

        // Dinheiro já liquidado que a devolução torna indevido → crédito do cliente.
        // Acumulado DENTRO da transação e relatado depois.
        let creditoAoCliente = 0;
        let valorMantidoNaConta = 0;
        let kitsCancelados = [];
        let parcelasAfetadas = []; // para cancelar o boleto/PIX depois (rede, fora da transação)
        let aCobrarPorParcela = new Map(); // quanto cada parcela ainda tem a cobrar depois do ajuste
        let semCobrancaNoTitulo = 0;      // saldo do pedido ainda sem dinheiro informado nem recebido
        let alertaAguardando = null;      // Pix/cartão a conciliar acima do que o cliente ainda deve

        // 6. Executar tudo em transação
        const devolucao = await prisma.$transaction(async (tx) => {
            creditoAoCliente = 0; valorMantidoNaConta = 0; kitsCancelados = []; parcelasAfetadas = []; // zera se a transação for reexecutada
            aCobrarPorParcela = new Map(); semCobrancaNoTitulo = 0; alertaAguardando = null;

            // 6a. TRAVA primeiro: só uma devolução por pedido, mesmo com dois cliques
            // simultâneos (o 2º espera a linha e encontra a flag ligada). A entrega não
            // pode ter mudado desde a leitura (ex.: estorno no meio); no caminho novo, nem
            // a carga nem o cancelamento.
            const trava = await tx.pedido.updateMany({
                where: {
                    id: pedidoId,
                    devolucaoFinalizada: false,
                    statusEntrega: pedido.statusEntrega,
                    ...(caminhoNovo ? { cancelado: false, embarqueId: pedido.embarqueId } : {})
                },
                data: { devolucaoFinalizada: true }
            });
            if (trava.count !== 1) {
                throw erroHttp('Este pedido já possui uma devolução finalizada (ou mudou enquanto você registrava). Atualize a tela e confira.');
            }

            // Mesma trava de linha do registro na rua e da baixa de rota no Caixa: quem chegou
            // antes termina primeiro, e nada grava nestas parcelas até a devolução acabar.
            const aTravar = await tx.parcela.findMany({
                where: { contaReceber: { pedidoId } },
                select: { id: true }
            });
            await travarParcelas(tx, aTravar.map(p => p.id));
            // Vale para os dois caminhos (o do Caixa só confere aqui)
            const cobradaNaRua = await elegibilidade.motivoCobrancaDeRotaSemBaixa(pedidoId, tx);
            if (cobradaNaRua) throw erroHttp(cobradaNaRua);
            const asaasSemBaixa = await elegibilidade.motivoPagamentoAsaasSemBaixa(pedidoId, tx);
            if (asaasSemBaixa) throw erroHttp(asaasSemBaixa);

            // Título relido DEPOIS das travas: uma baixa feita no meio do caminho entra na conta
            const conta = await tx.contaReceber.findUnique({
                where: { pedidoId },
                include: {
                    parcelas: {
                        orderBy: { numeroParcela: 'asc' },
                        include: { pagamentos: { where: { estornado: false } } }
                    }
                }
            });
            parcelasAfetadas = (conta?.parcelas || []).filter(p => p.status !== 'PAGO').map(p => p.id);

            // Snapshot das parcelas antes do ajuste
            const snapshotParcelas = conta?.parcelas?.map(p => ({
                id: p.id,
                numeroParcela: p.numeroParcela,
                valor: parseFloat(p.valor),
                status: p.status
            })) || null;

            // 6b. Criar devolução
            const dev = await tx.devolucao.create({
                data: {
                    pedidoOriginalId: pedidoId,
                    clienteId: pedido.clienteId,
                    tipo,
                    escopo,
                    motivo: motivoLimpo,
                    observacao: observacao || null,
                    notaDevolucaoCA: notaDevolucaoCA || null,
                    pdfDevolucaoUrl: pdfDevolucaoUrl || null,
                    motoristaId,
                    dataEntregaOriginal,
                    caixaDataReferencia,
                    registradoPorId,
                    valorTotal: Math.round(valorTotalDevolucao * 100) / 100,
                    snapshotParcelas,
                    itens: {
                        create: itensValidados.map(iv => ({
                            produtoId: iv.produtoId,
                            quantidade: iv.quantidade,
                            valorUnitario: iv.valorUnitario,
                            valorTotal: iv.valorTotal
                        }))
                    }
                },
                include: {
                    itens: { include: { produto: { select: { id: true, nome: true } } } }
                }
            });

            // O desconto que a baixa do Caixa já lançou como "devolução" (feita ANTES de a
            // devolução ser registrada) não pode ser abatido nem creditado de novo
            const jaAbatido = abatidoPorDevolucao(conta?.parcelas);
            const aAbater = Math.max(0, round2(valorTotalDevolucao - jaAbatido));

            // 6c. Ajustar conta a receber
            if (conta) {
                const valorOriginalPedido = parseFloat(conta.valorTotal);

                if (escopo === 'TOTAL') {
                    // Parcela que JÁ TEM DINHEIRO (ou desconto) liquidado NÃO pode ser
                    // simplesmente cancelada: o ledger de `pagamentos_parcela` continua vivo
                    // (o dinheiro segue em Saldos por Conta e no realizado) e o título sumiria
                    // do Contas a Receber sem estorno nem crédito. Desde que a baixa parcial
                    // virou rotina (especial baixado na conferência do Caixa) isso é cenário
                    // comum, não exceção.
                    //   • parcela sem nada liquidado  → CANCELADO (comportamento de sempre);
                    //   • parcela com valor liquidado → valor cai para o que já foi liquidado
                    //     e o status é recalculado (fica PAGO) — o ledger continua batendo com
                    //     a parcela, e o DINHEIRO que o cliente pagou por mercadoria devolvida
                    //     vira CRÉDITO A DEVOLVER (desconto não é dinheiro: não gera crédito).
                    for (const p of conta.parcelas) {
                        if (p.status === 'CANCELADO') continue;
                        const liquidado = jaLiquidado(p);
                        if (liquidado <= 0.01) {
                            await tx.parcela.update({ where: { id: p.id }, data: { status: 'CANCELADO' } });
                            continue;
                        }
                        creditoAoCliente = round2(creditoAoCliente + Number(p.valorPago || 0));
                        valorMantidoNaConta = round2(valorMantidoNaConta + liquidado);
                        await tx.parcela.update({
                            where: { id: p.id },
                            data: {
                                valor: liquidado,
                                status: statusParcelaPos(liquidado, p.valorPago, p.valorDescontoTotal)
                            }
                        });
                    }
                    await tx.contaReceber.update({
                        where: { id: conta.id },
                        // DEVOLVIDO continua sendo o status do título devolvido por inteiro
                        // (sai da cobrança). O valorTotal só é mexido quando SOBROU parcela
                        // viva (dinheiro já liquidado) — devolução total "limpa" continua
                        // guardando o valor original, como sempre foi.
                        data: {
                            status: 'DEVOLVIDO',
                            ...(valorMantidoNaConta > 0 ? { valorTotal: valorMantidoNaConta } : {})
                        }
                    });
                } else {
                    // Reduzir proporcionalmente as parcelas pendentes.
                    // Parcela PARCIAL entra aqui (tem saldo), mas o valor NUNCA pode cair
                    // abaixo do que já foi recebido/descontado — senão sobraria parcela com
                    // valorPago maior que o valor, que nenhuma tela sabe representar.
                    const ratio = aAbater / valorOriginalPedido;
                    const parcelasPendentes = conta.parcelas.filter(p => p.status !== 'PAGO' && p.status !== 'CANCELADO');
                    const totalPendentesOriginal = parcelasPendentes.reduce((s, pp) => s + parseFloat(pp.valor), 0);

                    let somaAjustada = 0;
                    const valoresFinais = parcelasPendentes.map((p, i) => {
                        let novoValor;
                        if (i === parcelasPendentes.length - 1) {
                            // Última parcela: ajustar para compensar arredondamento
                            const totalReduzido = totalPendentesOriginal - aAbater;
                            novoValor = Math.max(0, Math.round((totalReduzido - somaAjustada) * 100) / 100);
                        } else {
                            novoValor = Math.max(0, Math.round(parseFloat(p.valor) * (1 - ratio) * 100) / 100);
                            somaAjustada += novoValor;
                        }
                        return Math.max(novoValor, jaLiquidado(p));
                    });

                    // Quanto da devolução AINDA não foi abatido (há parcela já paga, ou o
                    // piso do que foi recebido segurou o valor): primeiro vai para o saldo em
                    // aberto das outras parcelas; o que mesmo assim sobrar é dinheiro que o
                    // cliente pagou por mercadoria devolvida → CRÉDITO (nunca some calado),
                    // limitado ao DINHEIRO realmente recebido.
                    let naoAbatido = round2(aAbater
                        - (totalPendentesOriginal - valoresFinais.reduce((s, v) => s + v, 0)));
                    for (let i = 0; i < parcelasPendentes.length && naoAbatido > 0.009; i++) {
                        const folga = round2(valoresFinais[i] - jaLiquidado(parcelasPendentes[i]));
                        if (folga <= 0) continue;
                        const usa = round2(Math.min(folga, naoAbatido));
                        valoresFinais[i] = round2(valoresFinais[i] - usa);
                        naoAbatido = round2(naoAbatido - usa);
                    }
                    if (naoAbatido > 0.01) {
                        creditoAoCliente = round2(creditoAoCliente
                            + Math.min(naoAbatido, dinheiroRecebido(conta.parcelas)));
                    }

                    for (let i = 0; i < parcelasPendentes.length; i++) {
                        const p = parcelasPendentes[i];
                        await tx.parcela.update({
                            where: { id: p.id },
                            data: {
                                valor: valoresFinais[i],
                                // recebido já cobre o novo valor → a parcela está quitada
                                status: statusParcelaPos(valoresFinais[i], p.valorPago, p.valorDescontoTotal)
                            }
                        });
                    }

                    // Atualizar valor total da conta — SEMPRE relido das parcelas já ajustadas,
                    // nunca por um segundo cálculo proporcional.
                    // Por quê: a parcela tem PISO no que já foi liquidado (acima), e o cálculo
                    // proporcional não tem. Título de R$ 108 com R$ 50 recebidos e devolução de
                    // R$ 63 deixava a parcela em R$ 50 (certo) e a conta em R$ 45 (errado) —
                    // conta valendo MENOS que a soma das próprias parcelas, e nenhuma tela do
                    // Contas a Receber fecha com isso. Lendo do banco depois do ajuste, os dois
                    // números nascem da mesma fonte e não têm como divergir de novo.
                    // CANCELADO fica de fora: parcela cancelada não é dívida (é o mesmo critério
                    // do ramo TOTAL, que soma só o que sobrou vivo).
                    const parcelasFinais = await tx.parcela.findMany({
                        where: { contaReceberId: conta.id, status: { not: 'CANCELADO' } },
                        select: { valor: true }
                    });
                    const novoTotal = Math.max(0, round2(
                        parcelasFinais.reduce((s, p) => s + parseFloat(p.valor), 0)
                    ));
                    await tx.contaReceber.update({
                        where: { id: conta.id },
                        data: { valorTotal: novoTotal }
                    });
                    // Parcela quitada pelo ajuste (recebido cobre o novo valor) precisa refletir
                    // no título: sem isto o Contas a Receber continuava listando como ABERTO.
                    await recalcularStatusConta(tx, conta.id);
                }
            }

            // Quanto o título ainda deve depois do ajuste, e o Pix/cartão que está a caminho
            let saldoAberto = 0;
            const aguardando = aguardandoConciliacaoDe(conta?.parcelas);
            if (conta) {
                const vivas = await tx.parcela.findMany({
                    where: { contaReceberId: conta.id, status: { not: 'CANCELADO' } },
                    select: { id: true, valor: true, valorPago: true, valorDescontoTotal: true }
                });
                for (const p of vivas) {
                    const saldo = Math.max(0, round2(Number(p.valor) - jaLiquidado(p)));
                    // Pix/cartão aguardando a Conciliação nesta parcela não precisa de cobrança nova
                    const aguardandoDaParcela = aguardandoConciliacaoDe(conta.parcelas.filter(x => x.id === p.id));
                    aCobrarPorParcela.set(p.id, Math.max(0, round2(saldo - aguardandoDaParcela)));
                    saldoAberto = round2(saldoAberto + saldo);
                }
                if (aguardando - saldoAberto > 0.01) {
                    alertaAguardando = `Há ${reais(round2(aguardando - saldoAberto))} em Pix/cartão aguardando a `
                        + 'Conciliação Bancária acima do que o cliente ainda deve — quando o banco confirmar, '
                        + 'esse valor será crédito a devolver ao cliente. Confira.';
                }
            }

            // O que o cliente ainda deve deste pedido (com ou sem título)
            const saldoDoPedido = escopo === 'TOTAL' ? 0
                : conta ? saldoAberto
                    : Math.max(0, round2(elegibilidade.valorDosItens(pedido.itens) - valorTotalDevolucao));

            // 6d. PIX do QR da entrega (cobrança sem parcela) já pago e ainda fora do título:
            // o que passar do que o cliente continua devendo também é crédito dele.
            const cobrancasQr = await tx.cobrancaAsaas.findMany({
                where: { pedidoId, parcelaId: null, status: 'RECEBIDO', ambiente: AMBIENTE },
                select: { status: true, parcelaId: true, valor: true, valorRecebido: true }
            });
            const pixSemLancamento = elegibilidade.pixRecebidoSemLancamento(cobrancasQr, conta?.parcelas || [], contaAsaasCaId);
            let creditoPix = 0;
            if (pixSemLancamento > 0.01) {
                creditoPix = Math.max(0, round2(pixSemLancamento - saldoDoPedido));
                creditoAoCliente = round2(creditoAoCliente + creditoPix);
            }

            semCobrancaNoTitulo = Math.max(0, round2(saldoDoPedido - aguardando - pixSemLancamento));

            // 6e. Kit Festa devolvido antes da entrega: a reserva cai e o horário é liberado
            if (antesDaEntrega) {
                const kits = await tx.kitFestaPedido.findMany({
                    where: { pedidoId, status: { in: ['CONVERTIDO', 'APROVADO'] } },
                    select: { id: true, numero: true }
                });
                if (kits.length) {
                    await tx.kitFestaPedido.updateMany({
                        where: { id: { in: kits.map(k => k.id) } },
                        data: { status: 'CANCELADO' }
                    });
                    kitsCancelados = kits;
                }
            }

            // Crédito do cliente (pagou mercadoria que devolveu) ainda não tem função própria
            // no sistema — a decisão do dono é que por ora ele fique VISÍVEL, nunca silencioso.
            const avisos = [];
            if (creditoAoCliente > 0.01) {
                avisos.push(`⚠️ CRÉDITO A DEVOLVER AO CLIENTE: R$ ${creditoAoCliente.toFixed(2)} — `
                    + 'o cliente já havia pago por mercadoria que devolveu. '
                    + 'O recebimento continua lançado no financeiro (não foi estornado). '
                    + 'Acerte manualmente com o cliente: abatimento no próximo pedido ou devolução do valor.');
            }
            if (pixSemLancamento > 0.01) {
                avisos.push(`⚠️ R$ ${pixSemLancamento.toFixed(2)} recebidos por PIX (QR do Asaas) neste pedido `
                    + 'ainda NÃO estão lançados no título — confira no Asaas antes de cobrar ou devolver dinheiro.');
            }
            if (jaAbatido > 0.01) {
                avisos.push(`${reais(Math.min(jaAbatido, valorTotalDevolucao))} desta devolução já tinham sido abatidos `
                    + 'como desconto na baixa do Caixa — não foram abatidos de novo.');
            }
            if (alertaAguardando) avisos.push(`⚠️ ${alertaAguardando}`);
            for (const k of kitsCancelados) {
                avisos.push(`Kit Festa #${k.numero}: ${MARCA_KIT_CANCELADO} (horário liberado).`);
            }
            if (avisos.length) {
                const texto = [dev.observacao, ...avisos].filter(Boolean).join('\n');
                await tx.devolucao.update({ where: { id: dev.id }, data: { observacao: texto } });
                dev.observacao = texto;
            }

            dev.creditoAoCliente = creditoAoCliente;
            return dev;
        }, { timeout: 20000, maxWait: 10000 });

        // 6c-bis. Matar a cobrança que sobrou: no TOTAL as parcelas foram canceladas e no
        // PARCIAL tiveram o valor reduzido — em qualquer dos casos o boleto/PIX emitido
        // antes cobra um valor que o cliente não deve mais (e boleto vencido segue pagável).
        const motivoCancelamento = `devolução ${escopo === 'TOTAL' ? 'total' : 'parcial'} do pedido`;
        const autorCancelamento = await autorDaDevolucao(registradoPorId, usuario);
        const cobrancasCanceladas = await cancelarCobrancasDasParcelas(parcelasAfetadas, motivoCancelamento, autorCancelamento);
        // O QR PIX da entrega não tem parcela: só a varredura por PEDIDO o enxerga.
        const doPedido = await cancelarCobrancasDoPedido(pedidoId, motivoCancelamento, autorCancelamento);
        devolucao.cobrancasCanceladas = cobrancasCanceladas.canceladas + doPedido.canceladas;

        // Avisos que a tela mostra para quem registrou (a devolução já está efetivada)
        const { alertas, abertas } = await conferirCobrancasAbertas(
            pedidoId, parcelasAfetadas, [...cobrancasCanceladas.erros, ...doPedido.erros]);
        // Sem conseguir conferir o que ficou aberto, não dá para afirmar quanto sobrou
        if (devolucao.cobrancasCanceladas > 0 && abertas) {
            const semCobranca = saldoSemCobrancaAtiva(semCobrancaNoTitulo, aCobrarPorParcela, abertas);
            if (semCobranca > 0.01) {
                alertas.push(`Sobram ${reais(semCobranca)} a cobrar: gere um novo boleto/PIX.`);
            }
        }
        if (alertaAguardando) alertas.push(alertaAguardando);
        devolucao.alertas = alertas;

        // Agenda Google Produção: pedido com devolução finalizada sai do quadro Delivery (best-effort)
        try {
            const gcal = require('./googleCalendarService');
            gcal.disparar(gcal.sincronizarPedidoDelivery, pedidoId);
            kitsCancelados.forEach(k => gcal.disparar(gcal.sincronizarKitFesta, k.id));
        } catch (gErr) { console.error('[Devolucao] agenda Produção:', gErr.message); }

        // 6f. Creditar estoque (fora da transação principal pois estoqueService tem sua própria)
        try {
            await estoqueService.creditarDevolucao(
                pedidoId,
                itensValidados.map(iv => ({ produtoId: iv.produtoId, quantidade: iv.quantidade })),
                registradoPorId
            );
        } catch (err) {
            console.error(`[Devolucao] Erro ao creditar estoque para devolução ${devolucao.id}:`, err.message);
        }

        return devolucao;
    },

    /**
     * Reverte uma devolução ativa.
     */
    reverter: async ({ devolucaoId, motivoReversao, revertidoPorId }) => {
        const informouMotivo = motivoReversao !== undefined && motivoReversao !== null;
        const motivoReversaoLimpo = informouMotivo ? String(motivoReversao).trim() : null;
        if (motivoReversaoLimpo === '') throw erroHttp('Informe o motivo da reversão.');

        const devolucao = await prisma.devolucao.findUnique({
            where: { id: devolucaoId },
            include: {
                itens: true,
                pedidoOriginal: {
                    include: {
                        contaReceber: { include: { parcelas: true } }
                    }
                }
            }
        });

        if (!devolucao) throw new Error('Devolução não encontrada.');
        if (devolucao.status !== 'ATIVA') throw new Error('Só é possível reverter devoluções com status ATIVA.');

        let kitsReativados = [];
        await prisma.$transaction(async (tx) => {
            kitsReativados = [];
            // 1. Marcar devolução como revertida (condicional: dois cliques não revertem
            // duas vezes nem debitam o estoque em dobro)
            const trava = await tx.devolucao.updateMany({
                where: { id: devolucaoId, status: 'ATIVA' },
                data: {
                    status: 'REVERTIDA',
                    revertidoPorId,
                    revertidoEm: new Date(),
                    motivoReversao: motivoReversaoLimpo
                }
            });
            if (trava.count !== 1) throw new Error('Só é possível reverter devoluções com status ATIVA.');

            // 2. Limpar flag no pedido
            await tx.pedido.update({
                where: { id: devolucao.pedidoOriginalId },
                data: { devolucaoFinalizada: false }
            });

            // 3. Restaurar parcelas do snapshot
            if (devolucao.snapshotParcelas && devolucao.pedidoOriginal.contaReceber) {
                const conta = devolucao.pedidoOriginal.contaReceber;
                const snapshot = devolucao.snapshotParcelas;

                for (const snap of snapshot) {
                    await tx.parcela.update({
                        where: { id: snap.id },
                        data: {
                            valor: snap.valor,
                            status: snap.status
                        }
                    });
                }

                // Restaurar valor total (parcela cancelada não é dívida) e recalcular o
                // status da conta PELAS PARCELAS: tudo pago volta como QUITADO, não PARCIAL.
                const valorOriginal = snapshot
                    .filter(p => p.status !== 'CANCELADO')
                    .reduce((s, p) => s + p.valor, 0);
                await tx.contaReceber.update({
                    where: { id: conta.id },
                    data: { valorTotal: Math.round(valorOriginal * 100) / 100 }
                });
                await recalcularStatusConta(tx, conta.id);
            }

            // 4. Reserva do Kit Festa cancelada POR ESTA devolução volta a valer
            if ((devolucao.observacao || '').includes(MARCA_KIT_CANCELADO)) {
                const kits = await tx.kitFestaPedido.findMany({
                    where: { pedidoId: devolucao.pedidoOriginalId, status: 'CANCELADO' },
                    select: { id: true }
                });
                if (kits.length) {
                    await tx.kitFestaPedido.updateMany({
                        where: { id: { in: kits.map(k => k.id) } },
                        data: { status: 'CONVERTIDO' }
                    });
                    kitsReativados = kits;
                }
            }
        }, { timeout: 20000, maxWait: 10000 });

        // 4. Debitar estoque de volta
        try {
            await estoqueService.debitarReversaoDevolucao(
                devolucao.pedidoOriginalId,
                devolucao.itens.map(i => ({ produtoId: i.produtoId, quantidade: parseFloat(i.quantidade) })),
                revertidoPorId
            );
        } catch (err) {
            console.error(`[Devolucao] Erro ao debitar estoque na reversão ${devolucaoId}:`, err.message);
        }

        // Agenda Google Produção: devolução revertida → o pedido VOLTA ao quadro Delivery; recria o evento (best-effort)
        try {
            const gcal = require('./googleCalendarService');
            gcal.disparar(gcal.sincronizarPedidoDelivery, devolucao.pedidoOriginalId);
            kitsReativados.forEach(k => gcal.disparar(gcal.sincronizarKitFesta, k.id));
        } catch (gErr) { console.error('[Devolucao] agenda Produção:', gErr.message); }

        return {
            success: true,
            aviso: 'Boleto ou PIX cancelado pela devolução não é recriado: gere de novo se ainda precisar cobrar.'
        };
    }
};

// Só para teste (histórico do pedido): helpers do cancelamento de cobrança pós-devolução.
devolucaoService._interno = { autorDaDevolucao, cancelarCobrancasDasParcelas, cancelarCobrancasDoPedido };

module.exports = devolucaoService;
