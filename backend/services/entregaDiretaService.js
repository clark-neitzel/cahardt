/**
 * ENTREGA SEM CARGA (Delivery/balcão) NO CAIXA — PONTO ÚNICO (12/2026).
 *
 * Pedido do dono: o que é entregue pelo Delivery entra no caixa de QUEM MARCOU "Entregue",
 * com a cobrança (dinheiro, Pix, boleto) registrada como na entrega do motorista.
 *
 * Três portas, todas aqui:
 *   • registrar (origem DELIVERY) — PATCH /delivery/pedidos/:id/etapa;
 *   • registrar (origem ACERTO)   — POST /delivery/pedidos/:id/lancar-no-caixa (entregas antigas);
 *   • desfazer                    — POST /delivery/pedidos/:id/desfazer-entrega e o estorno da Auditoria.
 *
 * O que NÃO muda: nenhum título é baixado ao marcar entregue (a baixa continua na conferência
 * do Caixa), nada de carga fictícia, motorista e carga seguem como sempre.
 *
 * Nenhuma chamada de rede aqui dentro das transações.
 */
const prisma = require('../config/database');
const cfgConferencia = require('../config/caixaConferenciaConfig');
const { dataCaixaDe } = require('../utils/diasUteisCaixa');
const { round2, baixaDeEntregaViva } = require('./recebimentoEntregaService');
const { travarParcelas } = require('./tituloCobravelService');
const elegibilidade = require('./devolucaoElegibilidadeService');
const { acharRegrasCondicao } = require('./condicaoRecebimentoService');
const { validarPagamentosDaEntrega } = require('./pagamentoEntregaService');
const { vendedorOperaCaixa, idsQueOperamCaixa, lerPermissoes, SELECT_OPERA_CAIXA } = require('./vendedorCaixa');
const {
    INCLUDE_ENTREGA_DIRETA, entregaDiretaDe, quemMarcou, formatarEntregaDireta
} = require('../utils/entregasDoCaixa');
const { podeCobrarPix } = require('../utils/permissoesPix');

const { reais } = elegibilidade;
const TOLERANCIA = 0.01;
const TZ = 'America/Sao_Paulo';
const ROTULO_ETAPA = { PEDIDO: 'Pedido', PRODUCAO: 'Em Produção', SAINDO: 'Saindo Entrega', ENTREGUE: 'Entregue' };

const erro = (statusHttp, codigo, mensagem) => Object.assign(new Error(mensagem), { statusHttp, codigo });
// "PIX Asaas" digitado vale como dinheiro confirmado pelo banco: só o servidor monta essa linha
const ehNomePixAsaas = (nome) => /pix/i.test(String(nome || '')) && /asaas/i.test(String(nome || ''));

const hojeSP = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });
const diaMes = (dataISO) => String(dataISO).split('-').reverse().slice(0, 2).join('/');

/**
 * `dataEntrega` da entrega sem carga: agora, mas nunca depois de 23:59:59 (UTC) do dia de
 * hoje em Brasília — o Caixa filtra pelo dia UTC e, depois das 21h, cairia no dia seguinte.
 */
const dataEntregaAgora = (agora = new Date()) => {
    const hoje = agora.toLocaleDateString('en-CA', { timeZone: TZ });
    return new Date(Math.min(agora.getTime(), Date.parse(`${hoje}T23:59:59.000Z`)));
};

/** Em qual caixa esta data de entrega é prestada (sáb/dom → segunda, com a regra ligada). */
const dataDoCaixa = async (diaISO) => {
    const cfg = await cfgConferencia.get();
    return cfg.soDiasUteis ? dataCaixaDe(diaISO) : diaISO;
};
const caixaDeHoje = () => dataDoCaixa(hojeSP());
const caixaDaEntrega = (dataEntrega) => dataDoCaixa(new Date(dataEntrega).toISOString().slice(0, 10));

const statusDoCaixa = async (vendedorId, data, db = prisma) => {
    const c = await db.caixaDiario.findUnique({
        where: { vendedorId_dataReferencia: { vendedorId, dataReferencia: data } },
        select: { status: true }
    });
    return c?.status || 'ABERTO';
};

/**
 * Trava a linha do caixa (criando se não existir) até o fim da transação: o "Fechar Caixa"
 * passa antes ou depois, nunca no meio. Devolve o status.
 */
const travarCaixa = async (tx, vendedorId, data) => {
    await tx.caixaDiario.createMany({ data: [{ vendedorId, dataReferencia: data }], skipDuplicates: true });
    const linhas = await tx.$queryRaw`SELECT status FROM caixa_diario WHERE vendedor_id = ${vendedorId} AND data_referencia = ${data} FOR UPDATE`;
    return linhas[0]?.status || 'ABERTO';
};

// ── Permissões ──────────────────────────────────────────────────────────────────────
/** Pode ter dinheiro no caixa: opera caixa E tem acesso a ele (mesma regra das rotas do Caixa). */
const temAcessoAoCaixa = (vendedor) => {
    if (!vendedorOperaCaixa(vendedor)) return false;
    const p = lerPermissoes(vendedor);
    return !!(p.admin || p.Pode_Acessar_Caixa || p.Pode_Editar_Caixa);
};
/** "Lançar no caixa" (acerto das antigas) e desfazer de terceiros. */
const podeAcertarCaixa = (permissoes = {}) => !!(permissoes.admin || permissoes.Pode_Editar_Caixa);
const podeDesfazer = (usuario, registro) =>
    !!registro && (podeAcertarCaixa(usuario?.permissoes) || quemMarcou(registro) === usuario?.id);
/** Estorno pela Auditoria (DELETE /api/entregas/:id/estorno). */
const podeEstornarPelaAuditoria = (permissoes) => !!(permissoes?.admin || permissoes?.Pode_Ajustar_Entregas);

const carregarPessoa = (id) => prisma.vendedor.findUnique({
    where: { id },
    select: { id: true, nome: true, ativo: true, ...SELECT_OPERA_CAIXA }
});

/** Registro ativo da entrega sem carga (null para pedido em carga). */
const registroAtivo = async (pedidoId, embarqueId = null, db = prisma) => {
    if (embarqueId) return null;
    return db.pedidoEntregaDireta.findFirst({ where: { pedidoId, desfeitaEm: null }, orderBy: { createdAt: 'desc' } });
};

// ── Situação do recebimento (quanto falta, o que já foi pago) ───────────────────────
const carregarDados = async (pedidoId, db = prisma) => {
    const pedido = await db.pedido.findUnique({
        where: { id: pedidoId },
        include: {
            itens: true,
            cliente: { select: { UUID: true, Nome: true, NomeFantasia: true } },
            embarque: { select: { numero: true } },
            pagamentosReais: true,
            devolucoes: { where: { status: 'ATIVA' }, select: { id: true, numero: true, escopo: true, valorTotal: true, dataDevolucao: true } },
            contaReceber: {
                include: {
                    parcelas: {
                        orderBy: { numeroParcela: 'asc' },
                        include: { pagamentos: { where: { estornado: false } } }
                    }
                }
            },
            entregasDiretas: INCLUDE_ENTREGA_DIRETA
        }
    });
    if (!pedido) return null;

    const { AMBIENTE } = require('./asaasService');
    const parcelaIds = (pedido.contaReceber?.parcelas || []).map(p => p.id);
    const [status, cobrancas, rotas, contaAsaasCaId] = await Promise.all([
        db.deliveryStatus.findUnique({ where: { pedidoId } }),
        db.cobrancaAsaas.findMany({
            where: { ambiente: AMBIENTE, OR: [{ pedidoId }, ...(parcelaIds.length ? [{ parcelaId: { in: parcelaIds } }] : [])] },
            select: { id: true, tipo: true, status: true, valor: true, valorRecebido: true, parcelaId: true, baixaAppOk: true },
            orderBy: { createdAt: 'asc' }
        }),
        parcelaIds.length
            ? db.cobrancaRota.findMany({
                where: { parcelaId: { in: parcelaIds }, status: { in: ['PENDENTE', 'COBRADA'] } },
                select: { status: true, parcelaId: true, valorCobrado: true, cobradoPor: { select: { nome: true } } }
            })
            : [],
        elegibilidade.contaAsaas(db)
    ]);
    const idsRecebidasSoltas = cobrancas.filter(c => c.status === 'RECEBIDO' && !c.parcelaId).map(c => c.id);
    const usadas = idsRecebidasSoltas.length
        ? await db.pedidoPagamentoReal.findMany({
            where: { cobrancaAsaasId: { in: idsRecebidasSoltas } },
            select: { cobrancaAsaasId: true }
        })
        : [];
    return { pedido, status, cobrancas, rotas, contaAsaasCaId, idsUsadas: new Set(usadas.map(u => u.cobrancaAsaasId)) };
};

const somar = (lista, fn) => round2((lista || []).reduce((s, x) => s + Number(fn(x) || 0), 0));

/**
 * PURA. "Quanto ainda falta o cliente pagar" e de onde veio o que já foi pago.
 * Já pago nunca é cobrado de novo: baixa no título, Pix/cartão aguardando a Conciliação,
 * Asaas pago sem baixa e cobrança de rota já recebida saem do saldo. O PIX do QR do
 * pedido (cobrança sem parcela) já confirmado vira LINHA TRAVADA do recebimento.
 */
const calcularSituacao = ({ pedido, cobrancas, rotas, contaAsaasCaId, idsUsadas }) => {
    const valorPedido = somar(pedido.itens, i => round2(Number(i.valor) * Number(i.quantidade)));
    const valorDevolvido = somar(pedido.devolucoes, d => d.valorTotal);
    const conta = pedido.contaReceber;
    const parcelas = conta?.parcelas || [];

    const pagoAntes = [];
    const anotar = (forma, valor, texto, confirmadoPeloBanco = false) => {
        if (!(valor > TOLERANCIA)) return;
        const igual = pagoAntes.find(p => p.forma === forma && p.texto === texto);
        if (igual) igual.valor = round2(igual.valor + valor);
        else pagoAntes.push({ forma, valor: round2(valor), texto, confirmadoPeloBanco });
    };

    let saldo = 0;
    if (pedido.bonificacao) {
        saldo = 0;
    } else if (!conta) {
        saldo = Math.max(0, round2(valorPedido - valorDevolvido));
    } else if (!['CANCELADO', 'DEVOLVIDO'].includes(conta.status)) {
        for (const parcela of parcelas.filter(p => p.status !== 'CANCELADO')) {
            for (const l of parcela.pagamentos.filter(x => x.confirmado !== false && !x.estornado)) {
                const asaas = l.origem === 'ASAAS';
                anotar(l.formaPagamento || 'Recebimento', Number(l.valorRecebido),
                    asaas ? 'Confirmado pelo banco' : 'Já baixado no financeiro', asaas);
            }
            let aberto = parcela.status === 'PAGO' ? 0
                : Math.max(0, round2(Number(parcela.valor) - Number(parcela.valorPago || 0) - Number(parcela.valorDescontoTotal || 0)));
            const abater = (valor, forma, texto, banco) => {
                const usa = Math.max(0, round2(Math.min(aberto, valor)));
                aberto = round2(aberto - usa);
                anotar(forma, usa, texto, banco);
            };
            for (const l of parcela.pagamentos.filter(x => x.confirmado === false && !x.estornado)) {
                abater(Number(l.valorRecebido), l.formaPagamento || 'Pix/cartão', 'Aguardando a Conciliação com o banco');
            }
            for (const c of cobrancas.filter(x => x.parcelaId === parcela.id && x.status === 'RECEBIDO' && !x.baixaAppOk)) {
                abater(Number(c.valorRecebido ?? c.valor), c.tipo === 'BOLETO' ? 'Boleto Asaas' : 'PIX Asaas',
                    'Pago no banco, aguardando a baixa automática', true);
            }
            for (const r of rotas.filter(x => x.parcelaId === parcela.id && x.status === 'COBRADA')) {
                abater(Number(r.valorCobrado || 0), 'Cobrança em rota',
                    `Recebido${r.cobradoPor?.nome ? ` por ${r.cobradoPor.nome}` : ''}, aguardando a baixa no Caixa`);
            }
            saldo = round2(saldo + aberto);
        }
    }
    if (saldo <= TOLERANCIA) saldo = 0;

    // PIX do QR do pedido já pago e ainda fora do título e de qualquer entrega
    const soltas = pedido.bonificacao ? [] : cobrancas.filter(c => c.status === 'RECEBIDO' && !c.parcelaId && !idsUsadas.has(c.id));
    const foraDoTitulo = elegibilidade.pixRecebidoSemLancamento(soltas, parcelas, contaAsaasCaId);
    const linhasTravadas = [];
    const avisos = [];
    if (foraDoTitulo > TOLERANCIA && saldo > 0) {
        let somado = 0;
        for (const c of soltas) {
            if (somado >= foraDoTitulo - TOLERANCIA) break;
            const valor = round2(c.valorRecebido ?? c.valor);
            somado = round2(somado + valor);
            linhasTravadas.push({ cobrancaAsaasId: c.id, formaPagamentoNome: 'PIX Asaas', valor, texto: 'Confirmado pelo banco' });
        }
    } else if (foraDoTitulo > TOLERANCIA) {
        avisos.push({ tipo: 'CREDITO', texto: `Há ${reais(foraDoTitulo)} recebidos pelo QR PIX além do valor do título. Confira no Asaas.` });
    }
    const travado = somar(linhasTravadas, l => l.valor);
    let falta = Math.max(0, round2(saldo - travado));
    if (falta <= TOLERANCIA) falta = 0;
    if (saldo > 0 && travado - saldo > 0.05) {
        avisos.push({ tipo: 'CREDITO', texto: `O PIX recebido (${reais(travado)}) é maior que o saldo (${reais(saldo)}). A diferença é crédito do cliente.` });
    }

    if (!pedido.bonificacao && ['CANCELADO', 'DEVOLVIDO'].includes(conta?.status)) {
        avisos.push({ tipo: 'COBRANCA', texto: `O título deste pedido está ${conta.status === 'CANCELADO' ? 'cancelado' : 'como devolvido'} no financeiro: não há valor a receber por aqui. Confira com o escritório.` });
    }
    if (valorDevolvido > TOLERANCIA) {
        avisos.push({ tipo: 'INFO', texto: `Devolução de ${reais(valorDevolvido)} já registrada: o valor vem descontado.` });
    }
    if (falta > 0) {
        const parcelaIds = new Set(parcelas.filter(p => !['PAGO', 'CANCELADO'].includes(p.status)).map(p => p.id));
        if (rotas.some(r => r.status === 'PENDENTE' && parcelaIds.has(r.parcelaId))) {
            avisos.push({ tipo: 'COBRANCA', texto: 'Este título está na lista de cobrança de rota. Se receber agora, peça para retirar da lista.' });
        }
        if (cobrancas.some(c => ['PENDENTE', 'EXPIRADO'].includes(c.status))) {
            avisos.push({ tipo: 'COBRANCA', texto: 'Há boleto ou PIX deste pedido em aberto no Asaas. Se o cliente pagar de outra forma, a Baixa no Caixa cancela a cobrança.' });
        }
    }

    return {
        valorPedido,
        valorFrete: Number(pedido.valorFrete || 0),
        valorDevolvido,
        jaPago: somar(pagoAntes, p => p.valor),
        saldoAReceber: saldo, // inclui o PIX travado: é o que entra no caixa
        falta,                // o que a pessoa precisa registrar
        pagoAntes,
        linhasTravadas,
        avisos
    };
};

const devolvidoPorInteiro = (pedido) => (pedido.devolucoes || []).some(d => d.escopo === 'TOTAL');

/** Motivos que impedem marcar/lançar a entrega, independentes de quem recebe. */
const bloqueiosDoPedido = ({ pedido, status }, modo) => {
    const b = [];
    const add = (codigo, texto) => b.push({ codigo, texto });
    if (pedido.cancelado) add('PEDIDO_CANCELADO', 'Pedido cancelado não pode ser entregue.');
    else if (pedido.statusEnvio === 'EXCLUIDO') add('PEDIDO_EXCLUIDO', 'Pedido excluído não pode ser entregue.');
    else if (pedido.situacaoCA !== 'FATURADO') add('NAO_FATURADO', 'Pedido ainda não foi faturado. Fature primeiro.');
    if (pedido.embarqueId) {
        add('EM_CARGA', `Este pedido está na carga${pedido.embarque?.numero ? ` #${pedido.embarque.numero}` : ''}: o recebimento é feito pelo motorista.`);
    } else if (pedido.statusEntrega !== 'PENDENTE') {
        add('ENTREGA_JA_REGISTRADA', 'A entrega deste pedido já foi registrada. Atualize a tela.');
    }
    if (devolvidoPorInteiro(pedido)) add('DEVOLVIDO', 'Pedido devolvido por inteiro: não há o que entregar nem receber.');
    else if (modo === 'DELIVERY' && pedido.devolucaoFinalizada) add('DEVOLUCAO_FINALIZADA', 'Pedido com devolução finalizada não pode ser movimentado no Delivery.');
    if (!b.length && pedido.pagamentosReais.length > 0) {
        add('RECEBIMENTO_JA_LANCADO', 'Este pedido já tem recebimento lançado de uma entrega anterior. Avise o administrador.');
    }
    if (!status) add('FORA_DO_DELIVERY', 'Pedido não está no fluxo de Delivery.');
    else if (modo === 'ACERTO' && status.etapa !== 'ENTREGUE') {
        add('FORA_DA_ETAPA', 'Só dá para lançar no caixa o que está em "Entregue" no quadro Delivery.');
    }
    return b;
};

/** Motivos ligados a QUEM recebe — só valem quando há valor a receber. */
const bloqueiosDoRecebedor = async ({ recebedor, modo, saldoAReceber, etapa, data }) => {
    if (!recebedor || recebedor.ativo === false) {
        return [{ codigo: 'RECEBEDOR_INVALIDO', texto: 'Escolha quem recebeu (usuário ativo).' }];
    }
    if (!(saldoAReceber > 0)) return [];
    if (!temAcessoAoCaixa(recebedor)) {
        return [{
            codigo: 'SEM_ACESSO_CAIXA',
            texto: modo === 'ACERTO'
                ? `${recebedor.nome} não tem acesso ao Caixa. Quem recebe o valor precisa ter caixa: libere a permissão ou confira quem recebeu.`
                : 'Você não tem acesso ao Caixa. Quem recebe o valor precisa ter caixa: peça a liberação.'
        }];
    }
    if (await statusDoCaixa(recebedor.id, data) !== 'ABERTO') {
        return [{
            codigo: 'CAIXA_FECHADO',
            texto: modo === 'ACERTO'
                ? `O caixa de hoje (${diaMes(data)}) de ${recebedor.nome} está fechado. Reabra o caixa ou confira quem recebeu.`
                : `Seu caixa de hoje (${diaMes(data)}) já está fechado. Não dá para lançar dinheiro nele. Peça para reabrir o caixa e confirme de novo. O pedido continua em ${ROTULO_ETAPA[etapa] || etapa}.`
        }];
    }
    return [];
};

/** Formas de pagamento oferecidas — mesmo filtro da tela do motorista (CheckoutEntregaModal). */
const formasDoPedido = async (pedido) => {
    const [formas, condicoes] = await Promise.all([
        prisma.formaPagamentoEntrega.findMany({ where: { ativo: true }, orderBy: { nome: 'asc' } }),
        prisma.tabelaPreco.findMany({ where: { ativo: true }, orderBy: { nomeCondicao: 'asc' } })
    ]);
    const proprias = formas.map(f => ({
        selectId: f.id, nome: f.nome, formaPagamentoEntregaId: f.id, grupo: 'Formas de Entrega',
        permiteVendedorResponsavel: f.permiteVendedorResponsavel,
        permiteEscritorioResponsavel: f.permiteEscritorioResponsavel,
        // Linha de "quem vai cobrar": não entra dinheiro agora e o papel é obrigatório
        exigeResponsavel: !!(f.permiteVendedorResponsavel || f.permiteEscritorioResponsavel)
    }));
    const nomesProprios = new Set(proprias.map(f => f.nome.toLowerCase().trim()));
    const regras = acharRegrasCondicao(pedido, condicoes);
    const permitidas = Array.isArray(regras?.formasRecebimentoPermitidas) ? regras.formasRecebimentoPermitidas : [];
    const ehBoleto = `${pedido.nomeCondicaoPagamento || pedido.opcaoCondicaoPagamento || ''} ${pedido.tipoPagamento || ''}`
        .toLowerCase().includes('boleto');
    const dasCondicoes = condicoes
        .filter(t => !nomesProprios.has(t.nomeCondicao.toLowerCase().trim()))
        .map(t => ({
            selectId: `tabela_${t.idCondicao}`, nome: t.nomeCondicao, formaPagamentoEntregaId: null,
            grupo: 'Condições de Pagamento', permiteVendedorResponsavel: false, permiteEscritorioResponsavel: false,
            exigeResponsavel: false, _t: t
        }));
    let lista = [...dasCondicoes, ...proprias];
    if (permitidas.length) lista = lista.filter(f => permitidas.includes(f.selectId));
    lista = lista.filter(f => !ehNomePixAsaas(f.nome)); // entra sozinho, como linha travada, quando o banco confirma
    const idDoPedido = regras ? `tabela_${regras.idCondicao}` : null;
    lista = lista.filter(f => {
        if (!f._t || f.selectId === idDoPedido) return true;
        if (pedido.especial && !f._t.permiteEspecial) return false;
        if (pedido.bonificacao && !f._t.permiteBonificacao) return false;
        const boleto = f.nome.toLowerCase().includes('boleto');
        return ehBoleto ? boleto : !boleto;
    });
    const prevista = lista.find(f => f.selectId === idDoPedido) || lista[0] || null;
    return { formas: lista.map(({ _t, ...f }) => f), formaPrevistaId: prevista?.selectId || null };
};

const resumoDoPedido = ({ pedido, status }) => ({
    id: pedido.id,
    numero: pedido.numero,
    especial: !!pedido.especial,
    bonificacao: !!pedido.bonificacao,
    clienteNome: pedido.cliente?.NomeFantasia || pedido.cliente?.Nome || null,
    condicao: pedido.nomeCondicaoPagamento || pedido.opcaoCondicaoPagamento || null,
    etapa: status?.etapa || null,
    etapaEm: status?.etapaAt || null,
    statusEntrega: pedido.statusEntrega,
    emCarga: !!pedido.embarqueId
});

/** Quem pode receber no acerto: usuários ativos que operam caixa, com a situação do caixa de hoje. */
const listarRecebedores = async (data) => {
    const [pessoas, caixas] = await Promise.all([
        prisma.vendedor.findMany({
            where: { ativo: true, acessoExterno: false },
            select: { id: true, nome: true, ativo: true, ...SELECT_OPERA_CAIXA },
            orderBy: { nome: 'asc' }
        }),
        prisma.caixaDiario.findMany({ where: { dataReferencia: data }, select: { vendedorId: true, status: true } })
    ]);
    const status = new Map(caixas.map(c => [c.vendedorId, c.status]));
    return pessoas.filter(vendedorOperaCaixa).map(p => ({
        id: p.id, nome: p.nome, temAcessoCaixa: temAcessoAoCaixa(p), statusCaixa: status.get(p.id) || 'ABERTO'
    }));
};

/**
 * Tudo o que a janela "Como o cliente pagou?" (DELIVERY) ou "Lançar no caixa" (ACERTO) precisa.
 * Só leitura. A permissão de quem chama é conferida antes (controller).
 */
const recebimentoParaTela = async ({ pedidoId, modo, usuario, recebedorId }) => {
    const dados = await carregarDados(pedidoId);
    if (!dados) throw erro(404, 'PEDIDO_NAO_ENCONTRADO', 'Pedido não encontrado.');
    const situacao = calcularSituacao(dados);
    const data = await caixaDeHoje();
    const alvo = modo === 'ACERTO' ? (recebedorId || null) : usuario.id;
    const recebedor = alvo ? await carregarPessoa(alvo) : null;

    const bloqueios = bloqueiosDoPedido(dados, modo);
    if (!bloqueios.length && (modo === 'DELIVERY' || alvo)) {
        bloqueios.push(...await bloqueiosDoRecebedor({
            recebedor, modo, saldoAReceber: situacao.saldoAReceber, etapa: dados.status?.etapa, data
        }));
    }

    const { formas, formaPrevistaId } = await formasDoPedido(dados.pedido);
    // Lista final de quem pode ficar responsável: sem usuário externo nem agente
    const vendedores = formas.some(f => f.permiteVendedorResponsavel)
        ? (await prisma.vendedor.findMany({
            where: { ativo: true, acessoExterno: false, agente: false },
            select: { id: true, nome: true, ...SELECT_OPERA_CAIXA }, orderBy: { nome: 'asc' }
        })).filter(vendedorOperaCaixa).map(({ id, nome }) => ({ id, nome }))
        : [];
    const asaas = require('./asaasService');
    const configurado = asaas.configurado();

    return {
        modo,
        exigeRecebimento: !dados.pedido.embarqueId && dados.pedido.statusEntrega === 'PENDENTE',
        podeConfirmar: bloqueios.length === 0 && (modo === 'DELIVERY' || !!alvo),
        bloqueios,
        pedido: resumoDoPedido(dados),
        ...situacao,
        caixa: {
            data,
            usuarioId: recebedor?.id || null,
            usuarioNome: recebedor?.nome || null,
            status: recebedor ? await statusDoCaixa(recebedor.id, data) : null,
            temAcesso: recebedor ? temAcessoAoCaixa(recebedor) : null
        },
        formas,
        formaPrevistaId,
        vendedores,
        permiteEscolherVendedor: vendedores.length > 0,
        pix: {
            configurado,
            podeGerar: configurado && situacao.falta > 0 && !dados.pedido.bonificacao && podeCobrarPix(usuario.permissoes),
            valorSugerido: situacao.falta,
            avisoEspecial: dados.pedido.especial
                ? 'Este pedido vai virar NOTA FISCAL. Especial pago com PIX vira pedido normal, com número novo. Se o cliente não quiser nota, receba em dinheiro.'
                : null
        },
        ...(modo === 'ACERTO' ? { recebedores: await listarRecebedores(data) } : {})
    };
};

const auditar = async (acao, pedidoId, usuario, detalhes) => {
    try {
        await prisma.auditLog.create({
            data: {
                acao, entidade: 'Pedido', entidadeId: pedidoId, detalhes: JSON.stringify(detalhes),
                usuarioId: usuario.id, usuarioNome: usuario.nome || usuario.login || '-'
            }
        });
    } catch (e) {
        console.error(`[EntregaDireta] Falha no log ${acao} (operação já efetivada):`, e.message);
    }
};

const sincronizarAgenda = async (pedidoId) => {
    try {
        const gcal = require('./googleCalendarService');
        const kf = await prisma.kitFestaPedido.findFirst({ where: { pedidoId }, select: { id: true } });
        if (kf) gcal.disparar(gcal.sincronizarKitFesta, kf.id);
        gcal.disparar(gcal.sincronizarPedidoDelivery, pedidoId);
    } catch (e) { console.error('[EntregaDireta] agenda Produção:', e.message); }
};

const assinatura = (s) => `${s.saldoAReceber.toFixed(2)}|${s.linhasTravadas.map(l => `${l.cobrancaAsaasId}:${l.valor.toFixed(2)}`).join(',')}`;

/**
 * Grava a entrega SEM carga e o recebimento juntos.
 * @param modo      DELIVERY (quem marcou recebe) | ACERTO (recebedor escolhido)
 * @param ator      req.user
 * @param etapaAtual etapa do quadro vista por quem chamou (DELIVERY)
 */
const registrar = async ({ pedidoId, modo, ator, recebedorId, pagamentos = [], etapaAtual = null }) => {
    const dados = await carregarDados(pedidoId);
    if (!dados) throw erro(404, 'PEDIDO_NAO_ENCONTRADO', 'Pedido não encontrado.');
    const bloqueio = bloqueiosDoPedido(dados, modo)[0];
    if (bloqueio) throw erro(409, bloqueio.codigo, bloqueio.texto);

    const situacao = calcularSituacao(dados);
    const data = await caixaDeHoje();
    const recebedor = await carregarPessoa(modo === 'ACERTO' ? recebedorId : ator.id);
    const bloqueioPessoa = (await bloqueiosDoRecebedor({
        recebedor, modo, saldoAReceber: situacao.saldoAReceber, etapa: dados.status?.etapa, data
    }))[0];
    if (bloqueioPessoa) {
        throw erro(bloqueioPessoa.codigo === 'RECEBEDOR_INVALIDO' ? 400 : 409, bloqueioPessoa.codigo, bloqueioPessoa.texto);
    }

    // ── Linhas de pagamento ──
    if (!Array.isArray(pagamentos) || pagamentos.some(p => !p || typeof p !== 'object')) {
        throw erro(400, 'PAGAMENTO_INVALIDO', 'Lista de pagamentos inválida.');
    }
    const travadas = new Set(situacao.linhasTravadas.map(l => l.cobrancaAsaasId));
    if (pagamentos.some(p => p.cobrancaAsaasId && !travadas.has(p.cobrancaAsaasId))) {
        throw erro(409, 'VALOR_MUDOU', 'Um PIX informado já está lançado ou não vale para este recebimento. Atualize a janela.');
    }
    // As linhas travadas quem monta é o servidor (se a tela mandar junto, são ignoradas)
    const daTela = pagamentos.filter(p => !p.cobrancaAsaasId);
    if (!(situacao.saldoAReceber > 0) && daTela.length) {
        throw erro(400, 'JA_PAGO', 'Este pedido já está pago: não registre novo pagamento.');
    }
    let operacoes = [];
    if (situacao.saldoAReceber > 0) {
        if (daTela.some(p => !String(p.formaPagamentoNome || '').trim())) {
            throw erro(400, 'PAGAMENTO_INVALIDO', 'Escolha como o cliente pagou em todas as linhas.');
        }
        const idsFormas = [...new Set(daTela.map(p => p.formaPagamentoEntregaId).filter(Boolean))];
        const formas = idsFormas.length
            ? await prisma.formaPagamentoEntrega.findMany({ where: { id: { in: idsFormas } } })
            : [];
        if (formas.length !== idsFormas.length) {
            throw erro(400, 'PAGAMENTO_INVALIDO', 'Forma de pagamento não encontrada. Atualize a janela.');
        }
        // Linha com cobrança confirmada já saiu de `daTela`: o que sobrou como "PIX Asaas" não tem lastro
        if (daTela.some(p => ehNomePixAsaas(p.formaPagamentoNome))
            || formas.some(f => ehNomePixAsaas(f.nome))) {
            throw erro(400, 'PAGAMENTO_INVALIDO', '"PIX Asaas" só vale quando o banco confirma o pagamento do QR deste pedido. '
                + 'Gere o PIX e aguarde a confirmação, ou escolha outra forma.');
        }
        // Forma de "quem vai cobrar" sem o responsável marcado contaria como dinheiro recebido
        const deResponsavel = new Set(formas
            .filter(f => f.permiteVendedorResponsavel || f.permiteEscritorioResponsavel).map(f => f.id));
        // (papel inválido segue adiante: quem recusa é a validação compartilhada)
        if (daTela.some(p => deResponsavel.has(p.formaPagamentoEntregaId)
            && !p.responsavelPapel && !p.vendedorResponsavelId && !p.escritorioResponsavel)) {
            throw erro(400, 'PAGAMENTO_INVALIDO', 'Informe quem vai cobrar este valor: você, o escritório ou um vendedor.');
        }
        const condicoes = await prisma.tabelaPreco.findMany({ where: { ativo: true } });
        const validacao = await validarPagamentosDaEntrega({
            pedidoId,
            pagamentos: [
                ...daTela.map(p => ({
                    formaPagamentoEntregaId: p.formaPagamentoEntregaId || null,
                    formaPagamentoNome: String(p.formaPagamentoNome).trim(),
                    valor: p.valor,
                    responsavelPapel: p.responsavelPapel,
                    vendedorResponsavelId: p.vendedorResponsavelId,
                    escritorioResponsavel: p.escritorioResponsavel
                })),
                ...situacao.linhasTravadas.map(l => ({
                    formaPagamentoEntregaId: null, formaPagamentoNome: l.formaPagamentoNome,
                    valor: l.valor, cobrancaAsaasId: l.cobrancaAsaasId
                }))
            ],
            // PIX confirmado maior que o saldo: o dinheiro entra pelo valor real
            valorSaldoDevedor: Math.max(situacao.saldoAReceber, somar(situacao.linhasTravadas, l => l.valor)),
            usuarioLogadoId: recebedor.id, // "eu mesmo" = quem recebe (no acerto, o escolhido)
            regrasCondicao: acharRegrasCondicao(dados.pedido, condicoes)
        });
        if (validacao.erro) throw erro(400, 'PAGAMENTO_INVALIDO', validacao.erro);
        operacoes = validacao.operacoesPgto;
        const apontados = operacoes.filter(o => o.responsavelPapel === 'VENDEDOR').map(o => o.vendedorResponsavelId);
        const podemResponder = await idsQueOperamCaixa(apontados);
        if (apontados.some(id => !podemResponder.has(id))) {
            throw erro(400, 'PAGAMENTO_INVALIDO', 'Este usuário não pode ficar como responsável pela cobrança. Escolha outro vendedor.');
        }
    }

    const parcelaIds = (dados.pedido.contaReceber?.parcelas || []).map(p => p.id);
    const quando = dataEntregaAgora();
    const entregueEm = modo === 'ACERTO' ? (dados.status.etapaAt || quando) : quando;
    const MUDOU = () => erro(409, 'VALOR_MUDOU', 'O pedido ou o pagamento mudou enquanto você confirmava. Atualize a tela e confira.');

    const registro = await prisma.$transaction(async (tx) => {
        // 1. Trava o pedido: dois cliques (ou carga/devolução/cancelamento no meio) não passam
        const trava = await tx.pedido.updateMany({
            where: {
                id: pedidoId, embarqueId: null, statusEntrega: 'PENDENTE', cancelado: false,
                devolucaoFinalizada: dados.pedido.devolucaoFinalizada,
                statusEnvio: { not: 'EXCLUIDO' }, situacaoCA: 'FATURADO'
            },
            data: {
                statusEntrega: 'ENTREGUE', dataEntrega: quando, gpsEntrega: null, divergenciaPagamento: false,
                baixaCaRealizada: false, baixaCaValor: null, baixaCaEm: null
            }
        });
        if (trava.count !== 1) {
            throw erro(409, 'ENTREGA_JA_REGISTRADA', 'A entrega deste pedido já foi registrada (ou o pedido mudou). Atualize a tela.');
        }
        // 2. Quadro Delivery: só anda se continua onde quem chamou viu
        const etapaDe = modo === 'ACERTO' ? 'ENTREGUE' : (etapaAtual || dados.status.etapa);
        const quadro = await tx.deliveryStatus.updateMany({
            where: { pedidoId, etapa: etapaDe },
            data: modo === 'ACERTO' ? { etapa: 'ENTREGUE' } : { etapa: 'ENTREGUE', etapaAt: new Date() }
        });
        if (quadro.count !== 1) throw erro(409, 'ETAPA_MUDOU', 'Outra pessoa moveu este pedido no quadro. Atualize a tela.');
        // 3. Reconfere o saldo com as parcelas travadas
        await travarParcelas(tx, parcelaIds);
        const agora = await carregarDados(pedidoId, tx);
        if (assinatura(calcularSituacao(agora)) !== assinatura(situacao) || agora.pedido.pagamentosReais.length > 0) throw MUDOU();
        // 4. Caixa aberto (travado) quando há dinheiro a lançar
        if (situacao.saldoAReceber > 0 && await travarCaixa(tx, recebedor.id, data) !== 'ABERTO') {
            throw erro(409, 'CAIXA_FECHADO', `O caixa de ${diaMes(data)} foi fechado agora. Peça a reabertura e confirme de novo.`);
        }
        if (operacoes.length) {
            await tx.pedidoPagamentoReal.createMany({ data: operacoes.map(op => ({ ...op, pedidoId })) });
        }
        return tx.pedidoEntregaDireta.create({
            data: {
                pedidoId, usuarioId: recebedor.id, usuarioNome: recebedor.nome, origem: modo, entregueEm,
                valorJaPago: situacao.jaPago,
                lancadoPorId: modo === 'ACERTO' ? ator.id : null,
                lancadoPorNome: modo === 'ACERTO' ? (ator.nome || ator.login || null) : null
            }
        });
    }, { timeout: 20000, maxWait: 10000 });

    // ── Tudo abaixo é secundário: a entrega já está gravada ──
    // Especial pago em Pix vira pedido normal (mesma regra da entrega do motorista; a NF-e não sai sozinha)
    let convertido = null;
    try {
        if (dados.pedido.especial) {
            const r = await require('./pedidoConversaoService').converterSePixNaEntrega(pedidoId, {
                criadoPorId: ator.id,
                criadoPorNome: ator.nome || ator.login || null,
                comoConverteu: modo === 'ACERTO' ? 'Pix na entrega (lançada no caixa)' : 'Pix na entrega (Delivery)'
            });
            if (r.convertido) convertido = { numeroNovo: r.numeroNovo, numeroAntigo: r.numeroAntigo };
        }
    } catch (e) { console.error('[EntregaDireta] conversão do especial (entrega já registrada):', e.message); }

    await auditar(modo === 'ACERTO' ? 'LANCAR_ENTREGA_NO_CAIXA' : 'ENTREGA_SEM_CARGA', pedidoId, ator, {
        numero: dados.pedido.numero, caixaDe: recebedor.nome, data,
        pagamentos: operacoes.map(o => ({ forma: o.formaPagamentoNome, valor: o.valor })),
        valorJaPago: situacao.jaPago
    });
    if (modo === 'ACERTO') await sincronizarAgenda(pedidoId); // no DELIVERY quem chama é o moverEtapa

    return {
        registrada: true,
        entregaDireta: formatarEntregaDireta(registro),
        caixa: { data, usuarioId: recebedor.id, usuarioNome: recebedor.nome },
        valorLancado: somar(operacoes, o => o.valor),
        convertido
    };
};

// ── Desfazer ────────────────────────────────────────────────────────────────────────
const devolucaoDepoisDaEntrega = (db, pedidoId, registro) => db.devolucao.count({
    where: { pedidoOriginalId: pedidoId, status: 'ATIVA', dataDevolucao: { gte: registro.createdAt } }
});

const MSG_BAIXA_VIVA = 'O recebimento já teve Baixa no Caixa. Estorne a baixa (Financeiro → Contas a Receber) e tente de novo.';
const MSG_DEVOLUCAO = 'Este pedido tem uma devolução registrada depois da entrega. Reverta a devolução (Pedidos → Devoluções) antes de desfazer.';
const msgCaixaFechado = (data, nome) => `O caixa de ${diaMes(data)} já está fechado. Peça para reabrir o caixa de ${nome}.`;

const bloqueiosDoDesfazer = async (pedidoId, registro, dataEntrega) => {
    const b = [];
    const data = await caixaDaEntrega(dataEntrega || registro.createdAt);
    if (await statusDoCaixa(registro.usuarioId, data) !== 'ABERTO') {
        b.push({ codigo: 'CAIXA_FECHADO', titulo: `O caixa de ${diaMes(data)} já está fechado`, texto: msgCaixaFechado(data, registro.usuarioNome) });
    }
    if ((await baixaDeEntregaViva(pedidoId)).temBaixa) {
        b.push({ codigo: 'BAIXA_VIVA', titulo: 'O recebimento já teve Baixa no Caixa', texto: MSG_BAIXA_VIVA });
    }
    if (await devolucaoDepoisDaEntrega(prisma, pedidoId, registro) > 0) {
        b.push({ codigo: 'DEVOLUCAO_ATIVA', titulo: 'Há devolução registrada', texto: MSG_DEVOLUCAO });
    }
    return { data, bloqueios: b };
};

const etapaAposDesfazer = (registro) => (registro.origem === 'ACERTO' ? 'ENTREGUE' : 'SAINDO');

/**
 * O que a janela "Desfazer a entrega?" mostra (Delivery e estorno da Auditoria). Só LEITURA:
 * além de quem pode desfazer, quem estorna pela Auditoria também lê, para ver os bloqueios
 * antes de clicar. Gravar continua com a regra de cada porta.
 */
const desfazerParaTela = async ({ pedidoId, usuario }) => {
    const dados = await carregarDados(pedidoId);
    if (!dados) throw erro(404, 'PEDIDO_NAO_ENCONTRADO', 'Pedido não encontrado.');
    const registro = entregaDiretaDe(dados.pedido);
    if (!registro) throw erro(404, 'SEM_ENTREGA', 'Este pedido não tem entrega do Delivery/balcão para desfazer.');
    if (!podeDesfazer(usuario, registro) && !podeEstornarPelaAuditoria(usuario?.permissoes)) {
        throw erro(403, 'SEM_PERMISSAO', 'Só quem marcou a entrega ou quem pode editar o Caixa pode desfazer.');
    }
    const { data, bloqueios } = await bloqueiosDoDesfazer(pedidoId, registro, dados.pedido.dataEntrega);
    const avisos = [];
    if (dados.pedido.pagamentosReais.some(p => p.cobrancaAsaasId)) avisos.push('PIX já recebido pelo banco continua pago.');
    const conversao = await prisma.pedidoConvertidoAviso.findFirst({
        where: { pedidoId, createdAt: { gte: registro.createdAt } }, select: { numeroNovo: true }
    });
    if (conversao) {
        avisos.push(`Este pedido virou pedido com nota fiscal (#${conversao.numeroNovo}) por causa do Pix. Desfazer a entrega não volta para especial.`);
    }
    const etapaDepois = etapaAposDesfazer(registro);
    return {
        podeDesfazer: bloqueios.length === 0,
        bloqueios,
        avisos,
        pedido: resumoDoPedido(dados),
        entregaDireta: formatarEntregaDireta(registro),
        caixa: { data, usuarioId: registro.usuarioId, usuarioNome: registro.usuarioNome },
        pagamentos: dados.pedido.pagamentosReais.map(p => ({ forma: p.formaPagamentoNome, valor: Number(p.valor) })),
        etapaDepois,
        etapaDepoisRotulo: ROTULO_ETAPA[etapaDepois]
    };
};

/**
 * Desfaz a entrega sem carga: pedido volta a PENDENTE, pagamentos e marcação de conferido
 * somem do caixa, o registro fica marcado como desfeito (com o motivo).
 * @param autorizadoPelaAuditoria estorno da Auditoria de Entregas (permissão já conferida lá)
 */
const desfazer = async ({ pedidoId, usuario, motivo, autorizadoPelaAuditoria = false }) => {
    const pedido = await prisma.pedido.findUnique({
        where: { id: pedidoId },
        select: { id: true, numero: true, embarqueId: true, dataEntrega: true }
    });
    if (!pedido) throw erro(404, 'PEDIDO_NAO_ENCONTRADO', 'Pedido não encontrado.');
    const registro = await registroAtivo(pedidoId, pedido.embarqueId);
    if (!registro) throw erro(404, 'SEM_ENTREGA', 'Este pedido não tem entrega do Delivery/balcão para desfazer.');
    if (!autorizadoPelaAuditoria && !podeDesfazer(usuario, registro)) {
        throw erro(403, 'SEM_PERMISSAO', 'Só quem marcou a entrega ou quem pode editar o Caixa pode desfazer.');
    }
    const motivoLimpo = String(motivo || '').trim();
    if (!motivoLimpo) throw erro(400, 'MOTIVO_OBRIGATORIO', 'Diga por que está desfazendo a entrega.');
    const { data, bloqueios } = await bloqueiosDoDesfazer(pedidoId, registro, pedido.dataEntrega);
    if (bloqueios.length) throw erro(409, bloqueios[0].codigo, bloqueios[0].texto);

    const parcelas = await prisma.parcela.findMany({ where: { contaReceber: { pedidoId } }, select: { id: true } });
    const etapaDepois = etapaAposDesfazer(registro);

    const apagados = await prisma.$transaction(async (tx) => {
        // Trava o pedido primeiro: a baixa do Caixa e outro "desfazer" esperam a vez
        const trava = await tx.pedido.updateMany({
            where: { id: pedidoId, embarqueId: null, statusEntrega: 'ENTREGUE' },
            data: {
                statusEntrega: 'PENDENTE', dataEntrega: null, gpsEntrega: null, divergenciaPagamento: false,
                baixaCaRealizada: false, baixaCaValor: null, baixaCaEm: null
            }
        });
        if (trava.count !== 1) throw erro(409, 'ENTREGA_MUDOU', 'A entrega mudou enquanto você desfazia. Atualize a tela.');
        const marcado = await tx.pedidoEntregaDireta.updateMany({
            where: { id: registro.id, desfeitaEm: null },
            data: {
                desfeitaEm: new Date(), desfeitaPorId: usuario.id,
                desfeitaPorNome: usuario.nome || usuario.login || null, motivoDesfazer: motivoLimpo
            }
        });
        if (marcado.count !== 1) throw erro(409, 'ENTREGA_MUDOU', 'Esta entrega já foi desfeita. Atualize a tela.');
        await travarParcelas(tx, parcelas.map(p => p.id));
        if ((await baixaDeEntregaViva(pedidoId, tx)).temBaixa) throw erro(409, 'BAIXA_VIVA', MSG_BAIXA_VIVA);
        if (await devolucaoDepoisDaEntrega(tx, pedidoId, registro) > 0) throw erro(409, 'DEVOLUCAO_ATIVA', MSG_DEVOLUCAO);
        if (await travarCaixa(tx, registro.usuarioId, data) !== 'ABERTO') {
            throw erro(409, 'CAIXA_FECHADO', msgCaixaFechado(data, registro.usuarioNome));
        }
        const linhas = await tx.pedidoPagamentoReal.findMany({
            where: { pedidoId },
            select: { formaPagamentoNome: true, valor: true, cobrancaAsaasId: true, responsavelPapel: true, vendedorResponsavelId: true }
        });
        await tx.pedidoPagamentoReal.deleteMany({ where: { pedidoId } });
        await tx.caixaEntregaConferida.deleteMany({ where: { pedidoId } });
        if (etapaDepois !== 'ENTREGUE') {
            await tx.deliveryStatus.updateMany({
                where: { pedidoId, etapa: 'ENTREGUE' },
                data: { etapa: etapaDepois, etapaAt: new Date() }
            });
        }
        return linhas;
    }, { timeout: 20000, maxWait: 10000 });

    // O que foi apagado fica no histórico (fora da transação)
    await auditar('DESFAZER_ENTREGA_SEM_CARGA', pedidoId, usuario, {
        numero: pedido.numero, caixaDe: registro.usuarioNome, data, motivo: motivoLimpo,
        pagamentosApagados: apagados.map(a => ({ ...a, valor: Number(a.valor) }))
    });
    await sincronizarAgenda(pedidoId);

    return { success: true, etapa: etapaDepois, etapaRotulo: ROTULO_ETAPA[etapaDepois] };
};

// ── Apoio a outras rotas ────────────────────────────────────────────────────────────
/** Mensagem quando o caixa desta entrega sem carga está fechado (ou null). */
const motivoCaixaDaEntregaFechado = async (registro, dataEntrega, db = prisma) => {
    const data = await caixaDaEntrega(dataEntrega || registro.createdAt);
    return await statusDoCaixa(registro.usuarioId, data, db) === 'ABERTO' ? null : msgCaixaFechado(data, registro.usuarioNome);
};

/**
 * Dentro de uma transação que vai mexer numa entrega sem carga (baixa do Caixa, correção da
 * Auditoria): trava o pedido e confere que a entrega não foi desfeita no meio.
 */
const exigirRegistroVivo = async (tx, pedidoId, registroId, {
    caixaAberto = false, dataEntrega = null, registro = null, semBaixa = false
} = {}) => {
    const DESFEITA = 'A entrega foi desfeita enquanto você trabalhava nela. Atualize a tela.';
    const trava = await tx.pedido.updateMany({
        where: { id: pedidoId, embarqueId: null, statusEntrega: 'ENTREGUE', ...(semBaixa ? { baixaCaRealizada: false } : {}) },
        data: { statusEntrega: 'ENTREGUE' }
    });
    if (trava.count !== 1) {
        throw erro(409, 'ENTREGA_MUDOU', semBaixa
            ? 'A baixa desta entrega já foi feita, ou a entrega foi desfeita. Atualize o caixa.'
            : DESFEITA);
    }
    if (await tx.pedidoEntregaDireta.count({ where: { id: registroId, desfeitaEm: null } }) !== 1) {
        throw erro(409, 'ENTREGA_MUDOU', DESFEITA);
    }
    if (caixaAberto && registro) {
        const data = await caixaDaEntrega(dataEntrega || registro.createdAt);
        if (await travarCaixa(tx, registro.usuarioId, data) !== 'ABERTO') {
            throw erro(409, 'CAIXA_FECHADO', msgCaixaFechado(data, registro.usuarioNome));
        }
    }
};

/** Cartão antigo: em "Entregue" no quadro, sem carga e sem entrega gravada (fora de qualquer caixa). */
const cartaoForaDoCaixa = (pedido, etapa) =>
    etapa === 'ENTREGUE' && !!pedido && !pedido.embarqueId && pedido.statusEntrega === 'PENDENTE';

/**
 * Campos que o quadro Delivery e o detalhe do pedido usam para decidir botões e textos.
 * `pedido` precisa de: embarqueId, statusEntrega, situacaoCA, cancelado, statusEnvio.
 */
const estadoNaTela = ({ pedido, etapa, registro, usuario, totalDevolvido }) => {
    const semCargaPendente = !pedido.embarqueId && pedido.statusEntrega === 'PENDENTE';
    const vivo = !pedido.cancelado && pedido.statusEnvio !== 'EXCLUIDO' && pedido.situacaoCA === 'FATURADO';
    const foraDoCaixa = etapa === 'ENTREGUE' && semCargaPendente && vivo && !totalDevolvido;
    const direta = pedido.embarqueId ? null : (registro || null);
    return {
        etapa: etapa || null,
        emCarga: !!pedido.embarqueId,
        statusEntrega: pedido.statusEntrega,
        // Mover para "Entregue" abre a janela de recebimento
        exigeRecebimento: semCargaPendente && vivo && !!etapa && etapa !== 'ENTREGUE',
        entregaDireta: formatarEntregaDireta(direta),
        foraDoCaixa,
        podeLancarNoCaixa: foraDoCaixa && podeAcertarCaixa(usuario?.permissoes),
        podeDesfazer: podeDesfazer(usuario, direta),
        // false só no cartão antigo "fora do caixa" para quem não acerta o caixa (o servidor recusa com 403)
        podeVoltar: !cartaoForaDoCaixa(pedido, etapa) || podeAcertarCaixa(usuario?.permissoes)
    };
};

/** Mesmo `estadoNaTela`, carregando o que falta (detalhe do pedido). null = fora do Delivery e sem entrega. */
const estadoDoPedido = async (pedidoId, usuario) => {
    const pedido = await prisma.pedido.findUnique({
        where: { id: pedidoId },
        select: {
            embarqueId: true, statusEntrega: true, situacaoCA: true, cancelado: true, statusEnvio: true,
            entregasDiretas: INCLUDE_ENTREGA_DIRETA,
            devolucoes: { where: { status: 'ATIVA', escopo: 'TOTAL' }, select: { id: true } }
        }
    });
    if (!pedido) return null;
    const status = await prisma.deliveryStatus.findUnique({ where: { pedidoId }, select: { etapa: true } });
    const registro = entregaDiretaDe(pedido);
    if (!status && !registro) return null;
    return estadoNaTela({ pedido, etapa: status?.etapa, registro, usuario, totalDevolvido: pedido.devolucoes.length > 0 });
};

module.exports = {
    travarCaixa,
    dataEntregaAgora,
    caixaDeHoje,
    caixaDaEntrega,
    temAcessoAoCaixa,
    podeAcertarCaixa,
    podeDesfazer,
    podeEstornarPelaAuditoria,
    cartaoForaDoCaixa,
    registroAtivo,
    calcularSituacao,
    recebimentoParaTela,
    registrar,
    desfazerParaTela,
    desfazer,
    motivoCaixaDaEntregaFechado,
    exigirRegistroVivo,
    estadoNaTela,
    estadoDoPedido
};
