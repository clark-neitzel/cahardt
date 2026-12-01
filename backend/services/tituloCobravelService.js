/**
 * TÍTULO COBRÁVEL — regra ÚNICA da Cobrança em Rota ("este título pode ser cobrado na rua?").
 *
 * POR QUE EXISTE: até 11/2026 a busca, o "inserir na carga", a cobrança avulsa e o
 * "cobrar" tinham cada um a sua conta (quase sempre só o saldo). Pedido cancelado com a
 * conta aberta aparecia para cobrar, Pix já informado no Caixa podia ser cobrado de novo
 * e a API aceitava título pago. Agora todos perguntam aqui.
 *
 * Resultado de `avaliarTitulo`:
 *   LIVRE    pode inserir/cobrar (pode vir com `avisos`)
 *   TRAVADO  aparece na tela, mas não pode (motivo explica)
 *   OCULTO   não é para aparecer na busca (fechado, cancelado, sem saldo, em conferência...)
 *
 * Precedência (a primeira que casar) — ver docs/cobranca-rota/PLANO-ENTREGA-1.md.
 * A regra 11 (ENTREGA_DA_MINHA_CARGA / ENTREGA_EM_CARGA: pedido em carga com entrega pendente trava para todos) veio com a Entrega 2.
 * Tudo aqui é LEITURA. Para escrever com segurança: `travarParcelas(tx)` →
 * `carregarTitulos(tx)` → `avaliarTitulo` → gravar, tudo na mesma transação.
 */
const { Prisma } = require('@prisma/client');
const cfgInad = require('../config/inadimplenciaConfig');
const inadimplencia = require('./inadimplenciaService');

const { TOLERANCIA, classificarConta, fmtBRL } = inadimplencia;

const STATUS_PARCELA_ABERTA = ['PENDENTE', 'PARCIAL', 'VENCIDO'];
const STATUS_CONTA_ABERTA = ['ABERTO', 'PARCIAL'];
const STATUS_COBRANCA_ATIVA = ['PENDENTE', 'COBRADA'];
const STATUS_BOLETO_VIVO = ['PENDENTE', 'EXPIRADO']; // EXPIRADO continua pagável no banco
const SITUACOES_CA_MORTAS = ['CANCELADO', 'EXCLUIDO'];

const round2 = (v) => Math.round(Number(v || 0) * 100) / 100;

/**
 * Pré-filtro de query: descarta conta de pedido cancelado/excluído/bonificação.
 * `situacaoCA` é nulo em pedido faturado no app — o OR explícito é obrigatório
 * (`not`/`notIn` do Prisma excluem as linhas nulas).
 */
const FILTRO_PEDIDO_COBRAVEL = {
    OR: [
        { pedidoId: null },
        {
            pedido: {
                cancelado: false,
                bonificacao: false,
                statusEnvio: { not: 'EXCLUIDO' },
                OR: [{ situacaoCA: null }, { situacaoCA: { notIn: SITUACOES_CA_MORTAS } }],
            },
        },
    ],
};

// ── Avaliação (PURA — sem banco) ────────────────────────────────────────────────────
/**
 * @param dados {
 *   parcela: { id, status, valor, valorPago, valorDescontoTotal,
 *              pagamentos: [{ valorRecebido, formaPagamento, confirmado, estornado }],
 *              cobrancasRota: [{ id, status, embarque: { numero, responsavelId } | null }],
 *              cobrancasAsaas: [{ tipo, status, baixaAppOk }] },
 *   conta:   { status, parcelas: [...], pedido: { cancelado, statusEnvio, situacaoCA, bonificacao,
 *              especial, statusEntrega, dataEntrega, nomeCondicaoPagamento, pagamentosReais,
 *              embarque (carga do pedido, regra 11): { numero, responsavelId, responsavel: { nome } } | null,
 *              cobrancasAsaas /* só as do pedido SEM parcela *\/ } | null },
 *   contexto: 'INSERIR' (padrão, o mais restritivo) | 'COBRAR',
 *   usuarioId, admin,            // quem vai cobrar (só importa no contexto COBRAR)
 *   ignorarCobrancaId,           // a própria cobrança, quando se avalia uma já existente
 *   cfg, hojeSP                  // regras de inadimplência e data de hoje (SP)
 * }
 * @returns { situacao, codigo, motivo, avisos[], saldoAberto, valorInformado, saldoCobravel, cobrancaAtiva }
 *          cobrancaAtiva = { id, status, embarqueNumero, responsavelId } | null
 */
function avaliarTitulo({
    parcela, conta, contexto = 'INSERIR', usuarioId = null, admin = false,
    ignorarCobrancaId = null, cfg = cfgInad.PADRAO, hojeSP = inadimplencia.hojeSPStr(),
}) {
    const pedido = conta?.pedido || null;
    const saldo = round2(Number(parcela.valor) - Number(parcela.valorPago || 0) - Number(parcela.valorDescontoTotal || 0));
    const saldoAberto = Math.max(0, saldo);

    // Informado e ainda não confirmado pelo banco (Pix comum/cartão processado no Caixa)
    const linhasInformadas = (parcela.pagamentos || []).filter((p) => p.confirmado === false && !p.estornado);
    const valorInformado = round2(linhasInformadas.reduce((s, p) => s + Number(p.valorRecebido || 0), 0));
    const saldoCobravel = Math.max(0, round2(saldoAberto - valorInformado));

    const ativas = (parcela.cobrancasRota || [])
        .filter((c) => STATUS_COBRANCA_ATIVA.includes(c.status) && c.id !== ignorarCobrancaId);
    const cobrada = ativas.find((c) => c.status === 'COBRADA');
    const pendentes = ativas.filter((c) => c.status === 'PENDENTE');
    // PENDENTE que impede ESTE pedido de inserir/cobrar
    const pendenteQueTrava = pendentes.find((c) => contexto !== 'COBRAR'
        || (!admin && c.embarque && c.embarque.responsavelId !== usuarioId));
    const pendenteMinha = pendentes.find((c) => c.embarque?.responsavelId === usuarioId) || pendentes[0];
    const ativa = cobrada || pendenteQueTrava || pendenteMinha || null;
    const cobrancaAtiva = ativa ? {
        id: ativa.id,
        status: ativa.status,
        embarqueNumero: ativa.embarque?.numero ?? null,
        responsavelId: ativa.embarque?.responsavelId ?? null,
    } : null;

    const base = { avisos: [], saldoAberto, valorInformado, saldoCobravel, cobrancaAtiva };
    const oculto = (codigo, motivo) => ({ situacao: 'OCULTO', codigo, motivo, ...base });
    const travado = (codigo, motivo) => ({ situacao: 'TRAVADO', codigo, motivo, ...base });

    // 1. Parcela/conta fechada
    const parcelaAberta = STATUS_PARCELA_ABERTA.includes(parcela.status);
    if (!parcelaAberta || !STATUS_CONTA_ABERTA.includes(conta?.status)) {
        const status = parcelaAberta ? conta?.status : parcela.status;
        if (status === 'PAGO' || status === 'QUITADO') return oculto('TITULO_PAGO', 'Este título já foi pago.');
        if (status === 'CANCELADO') return oculto('TITULO_CANCELADO', 'Este título foi cancelado.');
        return oculto('TITULO_FECHADO', 'Este título não está mais em aberto.');
    }

    // 2. Pedido que não existe mais para cobrança
    if (pedido) {
        if (pedido.cancelado || pedido.situacaoCA === 'CANCELADO') return oculto('PEDIDO_CANCELADO', 'Pedido cancelado.');
        if (pedido.statusEnvio === 'EXCLUIDO' || pedido.situacaoCA === 'EXCLUIDO') return oculto('PEDIDO_EXCLUIDO', 'Pedido excluído.');
        if (pedido.bonificacao) return oculto('BONIFICACAO', 'Pedido de bonificação — não tem cobrança.');
    }

    // 3. Troco de centavos não se cobra
    if (saldo <= TOLERANCIA) return oculto('SEM_SALDO', 'Não há saldo a cobrar neste título.');

    // 4/6. Regras de inadimplência (fonte única)
    const classe = classificarConta(conta, cfg, hojeSP);
    if (classe.destino === 'FORA') {
        return classe.motivo === 'FUNCIONARIO'
            ? oculto('FUNCIONARIO', 'Compra de funcionário — não é cobrada na rua.')
            : oculto('ESPECIAL_NAO_ENTREGUE', 'Pedido especial ainda não entregue.');
    }

    // 5. Já informado e esperando o banco — ANTES da espera, para aparecer travado
    if (valorInformado >= round2(saldo - TOLERANCIA)) {
        const formas = [...new Set(linhasInformadas.map((p) => p.formaPagamento).filter(Boolean))].join(', ');
        return travado('AGUARDANDO_BANCO', `Pagamento já informado no Caixa${formas ? ` (${formas})` : ''}, aguardando o banco.`);
    }

    // 6. Apontado na entrega, ainda sem conferência
    if (classe.destino === 'EM_ESPERA' || classe.destino === 'A_CONFIRMAR') {
        return oculto('AGUARDANDO_CAIXA', 'Pagamento apontado na entrega, aguardando a conferência do Caixa.');
    }

    // 7. Pago no Asaas e a baixa no app ainda não aconteceu
    if ((parcela.cobrancasAsaas || []).some((c) => c.status === 'RECEBIDO' && c.baixaAppOk === false)) {
        return travado('PAGO_ASAAS', 'Pago pelo Asaas (boleto/Pix), aguardando a baixa no app.');
    }

    // 9. Já cobrado na rua
    if (cobrada) return travado('JA_COBRADA', 'Já foi cobrado na rua e aguarda o Caixa.');

    // 10. Pendurado numa carga
    if (pendenteQueTrava) {
        const numero = pendenteQueTrava.embarque?.numero;
        if (!pendenteQueTrava.embarque) return travado('EM_CARGA', 'Este título já tem uma cobrança de rota em aberto.');
        return travado('EM_CARGA', contexto === 'COBRAR'
            ? `Este título está na carga${numero ? ` #${numero}` : ''} de outro motorista.`
            : `Este título já está na carga${numero ? ` #${numero}` : ''}.`);
    }

    // 11. Pedido numa carga com a entrega AINDA NÃO finalizada: o pagamento entra no fechamento da
    //     entrega — receber aqui contaria o dinheiro duas vezes (ou dois motoristas receberiam o
    //     mesmo). Vale nos dois contextos e para admin. A nota libera quando a entrega é finalizada
    //     (ENTREGUE/ENTREGUE_PARCIAL) ou quando o pedido sai da carga (embarqueId vazio).
    if (pedido?.statusEntrega === 'PENDENTE' && pedido.embarque) {
        const emb = pedido.embarque;
        if (contexto === 'COBRAR' && usuarioId && emb.responsavelId === usuarioId) {
            return travado('ENTREGA_DA_MINHA_CARGA',
                'Este pedido ainda vai ser entregue por você: o pagamento entra no fechamento da entrega, não aqui.');
        }
        const nomeMotorista = emb.responsavel?.nome;
        return travado('ENTREGA_EM_CARGA',
            `Este pedido está na carga${emb.numero ? ` #${emb.numero}` : ''}${nomeMotorista ? ` de ${nomeMotorista}` : ''} `
            + 'e ainda não foi entregue. O pagamento entra na entrega; a nota libera quando a entrega for finalizada '
            + 'ou o pedido sair da carga.');
    }

    // LIVRE — com os avisos que quem cobra precisa saber
    const avisos = [];
    if (pedido?.statusEntrega === 'PENDENTE') avisos.push({ codigo: 'NAO_ENTREGUE', texto: 'Ainda não entregue' });
    if (pedido?.statusEntrega === 'DEVOLVIDO') {
        avisos.push({ codigo: 'DEVOLVIDO_NA_ENTREGA', texto: 'Entrega marcada como devolvida — confira antes de cobrar' });
    }
    if (valorInformado > 0) {
        avisos.push({
            codigo: 'PARCIALMENTE_INFORMADO',
            texto: `R$ ${fmtBRL(valorInformado)} já informado, aguardando o banco — cobrar só R$ ${fmtBRL(saldoCobravel)}`,
        });
    }
    const boletoVivo = [...(parcela.cobrancasAsaas || []), ...(pedido?.cobrancasAsaas || [])]
        .some((c) => c.tipo === 'BOLETO' && STATUS_BOLETO_VIVO.includes(c.status));
    if (boletoVivo) {
        avisos.push({ codigo: 'BOLETO_ATIVO', texto: 'Há boleto ativo — confirme que o cliente não pagou por ele' });
    }
    return { situacao: 'LIVRE', codigo: null, motivo: null, ...base, avisos };
}

// ── Carga de dados ──────────────────────────────────────────────────────────────────
const SELECT_CONTA = {
    id: true,
    clienteId: true,
    pedidoId: true,
    status: true,
    cliente: { select: { UUID: true, Nome: true, NomeFantasia: true } },
    parcelas: {
        select: {
            id: true, numeroParcela: true, valor: true, valorPago: true, valorDescontoTotal: true,
            status: true, dataVencimento: true,
            pagamentos: {
                where: { confirmado: false, estornado: false },
                select: { valorRecebido: true, formaPagamento: true, confirmado: true, estornado: true },
            },
            cobrancasRota: {
                where: { status: { in: STATUS_COBRANCA_ATIVA } },
                select: { id: true, status: true, embarque: { select: { numero: true, responsavelId: true } } },
                orderBy: { createdAt: 'asc' },
            },
            cobrancasAsaas: { select: { tipo: true, status: true, baixaAppOk: true } },
        },
        orderBy: { numeroParcela: 'asc' },
    },
    pedido: {
        select: {
            numero: true, especial: true, bonificacao: true, cancelado: true, statusEnvio: true,
            situacaoCA: true, statusEntrega: true, dataEntrega: true, dataVenda: true,
            embarque: { select: { numero: true, responsavelId: true, responsavel: { select: { nome: true } } } },
            nomeCondicaoPagamento: true,
            pagamentosReais: {
                select: {
                    valor: true, formaPagamentoNome: true, cobrancaAsaasId: true, createdAt: true,
                    responsavelPapel: true, escritorioResponsavel: true, vendedorResponsavelId: true,
                },
            },
            // Boleto do pedido SEM parcela (o que tem parcela já vem junto da própria parcela)
            cobrancasAsaas: {
                where: { parcelaId: null, tipo: 'BOLETO', status: { in: STATUS_BOLETO_VIVO } },
                select: { tipo: true, status: true },
            },
        },
    },
};

/**
 * @param db client do Prisma ou `tx` de uma transação
 * @param filtro { parcelaIds }  => os títulos pedidos, em QUALQUER status (para explicar a recusa)
 *               { clienteIds }  => as parcelas em aberto desses clientes (já sem pedido cancelado)
 * @returns [{ parcela, conta }] — o formato que `avaliarTitulo` recebe
 */
async function carregarTitulos(db, { parcelaIds = null, clienteIds = null } = {}) {
    if (!parcelaIds?.length && !clienteIds?.length) return [];
    const where = parcelaIds
        ? { parcelas: { some: { id: { in: parcelaIds } } } }
        : {
            clienteId: { in: clienteIds },
            status: { in: STATUS_CONTA_ABERTA },
            parcelas: { some: { status: { in: STATUS_PARCELA_ABERTA } } },
            ...FILTRO_PEDIDO_COBRAVEL,
        };
    const contas = await db.contaReceber.findMany({ where, select: SELECT_CONTA });

    // Pix Asaas apontado na entrega só vale se a cobrança foi mesmo RECEBIDA
    const idsAsaas = [...new Set(contas.flatMap((c) => (c.pedido?.pagamentosReais || [])
        .map((pg) => pg.cobrancaAsaasId).filter(Boolean)))];
    const recebidas = new Set();
    if (idsAsaas.length) {
        const cobs = await db.cobrancaAsaas.findMany({ where: { id: { in: idsAsaas } }, select: { id: true, status: true } });
        for (const cb of cobs) if (cb.status === 'RECEBIDO') recebidas.add(cb.id);
    }

    const pedidas = parcelaIds ? new Set(parcelaIds) : null;
    const titulos = [];
    for (const conta of contas) {
        for (const pg of conta.pedido?.pagamentosReais || []) pg.asaasRecebido = recebidas.has(pg.cobrancaAsaasId);
        for (const parcela of conta.parcelas) {
            if (pedidas ? !pedidas.has(parcela.id) : !STATUS_PARCELA_ABERTA.includes(parcela.status)) continue;
            titulos.push({ parcela, conta });
        }
    }
    return titulos;
}

/**
 * Trava as linhas das parcelas até o fim da transação: duas chamadas simultâneas passam
 * uma de cada vez e a segunda enxerga o que a primeira gravou. Ordem fixa por id evita
 * que duas transações se travem mutuamente.
 */
async function travarParcelas(tx, parcelaIds) {
    const ids = [...new Set(parcelaIds)].sort();
    if (!ids.length) return;
    await tx.$queryRaw(Prisma.sql`SELECT id FROM parcelas WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`);
}

// ── Alocação de um valor recebido entre várias notas (PURA, em centavos inteiros) ──────────
const centavos = (v) => Math.round(Number(v || 0) * 100);
const instante = (d) => (d ? new Date(d).getTime() : 0);

/** Nota mais antiga primeiro: vencimento, data da compra, número da parcela, id. Devolve uma cópia. */
function ordenarMaisAntigoPrimeiro(titulos) {
    return [...titulos].sort((a, b) =>
        (instante(a.parcela.dataVencimento) - instante(b.parcela.dataVencimento))
        || (instante(a.conta.pedido?.dataVenda) - instante(b.conta.pedido?.dataVenda))
        || (a.parcela.numeroParcela - b.parcela.numeroParcela)
        || (a.parcela.id < b.parcela.id ? -1 : a.parcela.id > b.parcela.id ? 1 : 0));
}

/**
 * Distribui `valorCent` (centavos inteiros) pelos saldos, NA ORDEM recebida: cada nota recebe
 * no máximo o seu saldo; a próxima só recebe o que sobrou. Nunca passa do total.
 * @param saldosCent  [inteiro] saldo cobrável de cada nota, já ordenadas
 * @returns { aplicados: [inteiro], sobra: inteiro }  `sobra` > 0 = valor maior que a soma dos saldos
 */
function alocarEmCentavos(valorCent, saldosCent) {
    let restante = valorCent;
    const aplicados = saldosCent.map((saldo) => {
        const aplicado = Math.max(0, Math.min(restante, saldo));
        restante -= aplicado;
        return aplicado;
    });
    return { aplicados, sobra: restante };
}

module.exports = {
    centavos,
    ordenarMaisAntigoPrimeiro,
    alocarEmCentavos,
    STATUS_PARCELA_ABERTA,
    STATUS_CONTA_ABERTA,
    STATUS_COBRANCA_ATIVA,
    FILTRO_PEDIDO_COBRAVEL,
    avaliarTitulo,
    carregarTitulos,
    travarParcelas,
};
