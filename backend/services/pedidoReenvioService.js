/**
 * Reenvio de pedido (11/2026) — o mesmo pedido enviado duas vezes não é gravado em dobro.
 *
 * Caso real: o servidor grava, a resposta se perde no caminho (sinal ruim em campo) e o
 * vendedor toca "enviar" de novo (#4367 e #4368, 13 segundos um do outro).
 *
 * Regra: na CRIAÇÃO, se já existe um pedido recém-criado igual em tudo o que importa,
 * devolve o existente em vez de gravar outro. Qualquer diferença grava normalmente —
 * na dúvida, não bloquear venda. Quem confirmou o aviso "Pedido duplicado" na tela manda
 * os ids que viu em `duplicatasVistas`, e esses pedidos deixam de contar como repetição.
 *
 * Só o pedidoController usa (Kit Festa e Congelados chamam o pedidoService sem isto).
 * Sem mudança de schema.
 */
const { Prisma } = require('@prisma/client');
const prisma = require('../config/database');
const { tirarLinhasInternasDoFim } = require('../utils/obsInterna');

const JANELA_MINUTOS = 10;

// Status do pedido NOVO -> status do pedido EXISTENTE que contam como "o mesmo envio".
// Pedido enviado pode já ter andado (faturado) entre a 1ª e a 2ª tentativa.
const GRUPOS_STATUS = {
    ENVIAR: ['ENVIAR', 'SINCRONIZANDO', 'RECEBIDO'],
    ABERTO: ['ABERTO'],
};

// Linhas que o SERVIDOR acrescenta no fim da observação (inadimplenciaService.exigirResponsavel).
// O corpo reenviado não as tem, e o valor em atraso pode mudar — saem da comparação.
// `^` cobre a aprovação do especial, que grava a linha sem quebra quando a observação era vazia.
// O reconhecimento da linha vem de utils/obsInterna (fonte única, a mesma que tira a linha do que vai ao cliente).

function observacaoComparavel(texto) {
    return tirarLinhasInternasDoFim(String(texto || '').replace(/\r\n/g, '\n').trimEnd()).trim();
}

// Número na precisão da coluna do banco (mesmo arredondamento do Postgres: meio para cima).
function naPrecisao(valor, casas) {
    const n = parseFloat(valor);
    if (!Number.isFinite(n)) return `invalido:${valor}`;
    return new Prisma.Decimal(String(n)).toFixed(casas, Prisma.Decimal.ROUND_HALF_UP);
}

function diaDe(data) {
    if (!data) return null;
    const d = new Date(data);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/**
 * Texto que identifica o conteúdo de um pedido. Serve para o CORPO recebido e para a LINHA
 * do banco: aplica os mesmos valores padrão que o pedidoService.criar grava.
 */
function assinatura(p) {
    const especial = !!p.especial;
    const bonificacao = !!p.bonificacao;
    const itens = (p.itens || [])
        .map(i => `${i.produtoId}|${naPrecisao(i.quantidade, 3)}|${naPrecisao(i.valor, 2)}`)
        .sort();

    return JSON.stringify({
        vendedorId: p.vendedorId || null,
        diaEntrega: diaDe(p.dataVenda),
        horaEntrega: String(p.horaEntrega || '').trim() || null,
        especial,
        bonificacao,
        comNota: bonificacao && p.nfBonificacao === true,
        condicao: [
            p.nomeCondicaoPagamento || (especial ? 'Especial' : (bonificacao ? 'Bonificação' : null)),
            p.opcaoCondicaoPagamento || null,
            p.tipoPagamento || (especial || bonificacao ? 'DINHEIRO' : null),
            p.qtdParcelas ? parseInt(p.qtdParcelas, 10) : 1,
            p.intervaloDias ? parseInt(p.intervaloDias, 10) : 0,
            diaDe(p.primeiroVencimento),
        ],
        frete: naPrecisao(p.valorFrete || 0, 2),
        canalOrigem: p.canalOrigem || null,
        itens,
        observacao: observacaoComparavel(p.observacoes),
    });
}

function mesmoConteudo(corpo, pedidoGravado) {
    return assinatura(corpo) === assinatura(pedidoGravado);
}

/**
 * Procura o pedido que este envio estaria repetindo.
 * @param {object} dados  corpo do POST /api/pedidos
 * @param {{usuarioId: string, duplicatasVistas?: string[]}} contexto  usuarioId vem SEMPRE de req.user
 * @param {object} [db]   prisma ou o `tx` da transação
 * @returns pedido existente (com itens) ou null
 */
async function buscarPedidoRepetido(dados, contexto, db = prisma) {
    const { usuarioId, duplicatasVistas } = contexto || {};
    const statusAceitos = GRUPOS_STATUS[dados?.statusEnvio || 'ABERTO'];
    if (!usuarioId || !dados?.clienteId || !statusAceitos) return null;
    if (!Array.isArray(dados.itens) || dados.itens.length === 0) return null;

    const vistas = Array.isArray(duplicatasVistas)
        ? duplicatasVistas.filter(id => typeof id === 'string' && id)
        : [];

    const candidatos = await db.pedido.findMany({
        where: {
            usuarioLancamentoId: usuarioId,
            clienteId: dados.clienteId,
            createdAt: { gte: new Date(Date.now() - JANELA_MINUTOS * 60 * 1000) },
            statusEnvio: { in: statusAceitos },
            cancelado: false,
            // `not` sozinho excluiria as linhas com situacaoCA null (a maioria dos pedidos novos)
            OR: [{ situacaoCA: null }, { situacaoCA: { not: 'CANCELADO' } }],
            ...(vistas.length ? { id: { notIn: vistas } } : {}),
        },
        include: { itens: true },
        orderBy: { createdAt: 'desc' },
    });
    if (candidatos.length === 0) return null;

    return candidatos.find(c => mesmoConteudo(dados, c)) || null;
}

/**
 * Versão para DENTRO da transação de criação (dois envios ainda em andamento): trava por
 * cliente até o fim da transação e procura de novo. Chamar antes de qualquer escrita.
 */
async function travarEProcurar(tx, dados, contexto) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'pedido-reenvio:' + dados.clienteId}))`;
    return buscarPedidoRepetido(dados, contexto, tx);
}

module.exports = {
    JANELA_MINUTOS,
    assinatura,
    mesmoConteudo,
    observacaoComparavel,
    buscarPedidoRepetido,
    travarEProcurar,
};
