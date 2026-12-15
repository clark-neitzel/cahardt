/**
 * Relatório da CONTA DO SÓCIO ("Banco Clarkson") para a contabilidade — SOMENTE LEITURA.
 *
 * Mostra, no período (regime de caixa, mesmo recorte de Saldos por Conta):
 *   - transferências que ENTRARAM e SAÍRAM da conta (dinheiro da Hardt indo/voltando do sócio);
 *   - despesas da empresa pagas por essa conta (baixas de Contas a Pagar com a conta escolhida),
 *     com a situação da nota (anexada ou PENDENTE);
 *   - ajustes manuais de saldo da conta;
 *   - o SALDO do período: recebidas − enviadas − despesas + ajustes.
 *
 * As fontes e as contas são as MESMAS de `saldosPorConta`/`extratoPorConta`
 * (financeiroGerencialService) — por isso `saldo.valor` bate, centavo a centavo, com o
 * `resultado` da conta em Saldos por Conta.
 *
 * Desvio consciente do contrato: se a conta tiver RECEBIMENTO de cliente (parcela a receber paga
 * nela — não é o uso previsto), o valor entra em `totais.recebimentos` e no saldo, senão o
 * relatório deixaria de bater com Saldos por Conta. No uso normal é sempre 0.
 */
const prisma = require('../config/database');
const anexoService = require('./anexoService');
const { ymdSP, inicioDiaSP, fimDiaSP, round2 } = require('./financeiroGerencialService');
const { normalizarNome, CONTA_SOCIO_TIPO } = require('./contaFinanceiraCadastroService');

const TZ = 'America/Sao_Paulo';
const num = (v) => Number(v || 0);
const txt = (v) => (v == null ? '' : String(v));

function erro(status, message) {
    const e = new Error(message);
    e.status = status;
    return e;
}

async function resolverConta(contaId) {
    if (contaId) {
        const c = await prisma.contaFinanceira.findUnique({ where: { id: String(contaId) }, select: { id: true, nomeBanco: true } });
        if (!c) throw erro(404, 'Conta não encontrada.');
        return c;
    }
    const c = await prisma.contaFinanceira.findFirst({
        where: { tipoUso: CONTA_SOCIO_TIPO, ativo: true },
        orderBy: { createdAt: 'asc' },
        select: { id: true, nomeBanco: true }
    });
    if (!c) throw erro(404, 'Conta do sócio não cadastrada.');
    return c;
}

const brl = (v) => Math.abs(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function descreverSaldo(valor) {
    if (Math.abs(valor) < 0.01) return { situacao: 'ZERADO', descricao: 'Contas acertadas no período: ninguém deve nada a ninguém.' };
    if (valor < 0) {
        return {
            situacao: 'A_FAVOR_DO_SOCIO',
            descricao: `A empresa deve R$ ${brl(valor)} ao sócio: as despesas da empresa que ele pagou superam o dinheiro que a empresa lhe transferiu no período.`
        };
    }
    return {
        situacao: 'A_FAVOR_DA_EMPRESA',
        descricao: `O sócio está com R$ ${brl(valor)} da empresa: recebeu mais transferências do que gastou pela empresa no período.`
    };
}

/**
 * @param {{de: string, ate: string, contaId?: string|null}} p  datas 'YYYY-MM-DD'
 */
async function montar({ de, ate, contaId = null }) {
    const conta = await resolverConta(contaId);
    const ini = inicioDiaSP(de), fim = fimDiaSP(ate);

    const [transfs, pagamentos, ajustes, recebimentos, nomesContas] = await Promise.all([
        prisma.transferenciaConta.findMany({
            where: { data: { gte: ini, lte: fim }, OR: [{ contaOrigemId: conta.id }, { contaDestinoId: conta.id }] },
            select: { id: true, data: true, valor: true, descricao: true, contaOrigemId: true, contaDestinoId: true }
        }),
        prisma.pagamentoParcelaPagar.findMany({
            where: { estornado: false, contaFinanceiraCaId: conta.id, dataPagamento: { gte: ini, lte: fim } },
            select: {
                id: true, valorPago: true, juros: true, multa: true, dataPagamento: true, formaPagamento: true,
                parcelaPagar: {
                    select: {
                        contaPagarId: true,
                        contaPagar: {
                            select: {
                                id: true, descricao: true, pdfPath: true, numeroNota: true, categoria: true,
                                categoriaDespesa: { select: { nome: true } },
                                rateios: { select: { id: true } },
                                fornecedor: { select: { razaoSocial: true } }
                            }
                        }
                    }
                }
            }
        }),
        prisma.ajusteSaldoConta.findMany({
            where: { contaFinanceiraCaId: conta.id, data: { gte: ini, lte: fim } },
            select: { id: true, data: true, valor: true, descricao: true }
        }),
        // mesma regra de saldosPorConta: parcela a receber PAGA nesta conta no período
        prisma.parcela.aggregate({
            where: { status: 'PAGO', contaFinanceiraCaId: conta.id, dataPagamento: { gte: ini, lte: fim } },
            _sum: { valorPago: true }
        }),
        prisma.contaFinanceira.findMany({ select: { id: true, nomeBanco: true } })
    ]);

    const nomeDe = (id) => (id ? (nomesContas.find((c) => c.id === id)?.nomeBanco || 'Conta antiga') : 'Conta fora do sistema');

    const idsContas = [...new Set(pagamentos.map((p) => p.parcelaPagar?.contaPagarId).filter(Boolean))];
    const comAnexo = await anexoService.idsContasComAnexo(idsContas); // mesma regra de contabilidadeRoutes

    const transferencias = transfs.map((t) => {
        const entrou = t.contaDestinoId === conta.id;
        return {
            id: t.id,
            data: new Date(t.data).toISOString(),
            sentido: entrou ? 'ENTROU' : 'SAIU',
            origemId: t.contaOrigemId || null,
            origemNome: nomeDe(t.contaOrigemId),
            destinoId: t.contaDestinoId || null,
            destinoNome: nomeDe(t.contaDestinoId),
            valor: round2(num(t.valor)),
            descricao: txt(t.descricao)
        };
    }).sort((a, b) => a.data.localeCompare(b.data));

    const despesas = pagamentos.map((p) => {
        const cp = p.parcelaPagar?.contaPagar || null;
        const rateada = (cp?.rateios?.length || 0) > 1;
        const categoriaReal = txt(cp?.categoriaDespesa?.nome || cp?.categoria);
        const valor = round2(num(p.valorPago) + num(p.juros) + num(p.multa));
        const anexada = !!cp?.pdfPath || (cp ? comAnexo.has(cp.id) : false);
        return {
            pagamentoId: p.id,
            contaPagarId: cp?.id || p.parcelaPagar?.contaPagarId || '',
            data: new Date(p.dataPagamento).toISOString(),
            fornecedor: txt(cp?.fornecedor?.razaoSocial),
            descricao: txt(cp?.descricao),
            categoria: rateada ? 'RATEADA' : categoriaReal,
            valor,
            iof: !rateada && normalizarNome(categoriaReal) === 'iof' ? valor : 0,
            formaPagamento: txt(p.formaPagamento),
            notaAnexada: anexada,
            notaStatus: anexada ? 'ANEXADA' : 'PENDENTE',
            numeroNota: txt(cp?.numeroNota)
        };
    }).sort((a, b) => a.data.localeCompare(b.data));

    const listaAjustes = ajustes.map((a) => ({
        id: a.id, data: new Date(a.data).toISOString(), valor: round2(num(a.valor)), descricao: txt(a.descricao)
    })).sort((a, b) => a.data.localeCompare(b.data));

    const soma = (arr, f) => round2(arr.reduce((s, x) => s + f(x), 0));
    const pendentes = despesas.filter((d) => !d.notaAnexada);
    const totais = {
        transferenciasRecebidas: soma(transferencias.filter((t) => t.sentido === 'ENTROU'), (t) => t.valor),
        transferenciasEnviadas: soma(transferencias.filter((t) => t.sentido === 'SAIU'), (t) => t.valor),
        despesas: soma(despesas, (d) => d.valor),
        iof: soma(despesas, (d) => d.iof),
        ajustes: soma(listaAjustes, (a) => a.valor),
        recebimentos: round2(num(recebimentos._sum?.valorPago)),
        qtdNotaPendente: pendentes.length,
        valorNotaPendente: soma(pendentes, (d) => d.valor)
    };
    const valorSaldo = round2(totais.transferenciasRecebidas - totais.transferenciasEnviadas - totais.despesas + totais.ajustes + totais.recebimentos);
    const { situacao, descricao } = descreverSaldo(valorSaldo);

    return {
        conta: { id: conta.id, nome: conta.nomeBanco },
        de, ate,
        transferencias, despesas, ajustes: listaAjustes,
        totais,
        saldo: { valor: valorSaldo, situacao, descricao }
    };
}

// ── CSV ─────────────────────────────────────────────────────────────────────

/** Texto de célula: aspas dobradas, sem quebra de linha e com a fórmula de planilha neutralizada. */
function celulaTexto(v) {
    let t = txt(v).replace(/[\r\n]+/g, ' ');
    if (/^[=+\-@\t]/.test(t)) t = `'${t}`;
    return `"${t.replace(/"/g, '""')}"`;
}
const celulaNum = (v) => (v == null || v === '' ? '' : Number(v).toFixed(2).replace('.', ','));
const celulaData = (iso) => (iso ? new Date(iso).toLocaleDateString('pt-BR', { timeZone: TZ }) : '');

const SITUACAO_EXTENSO = {
    A_FAVOR_DO_SOCIO: 'A FAVOR DO SÓCIO (a empresa deve ao sócio)',
    A_FAVOR_DA_EMPRESA: 'A FAVOR DA EMPRESA (o sócio está com dinheiro da empresa)',
    ZERADO: 'ZERADO (contas acertadas)'
};

function montarCsv(rel) {
    const cab = ['Data', 'Tipo', 'Origem / Destino / Fornecedor', 'Descrição', 'Categoria', 'Valor', 'IOF', 'Nota'];
    const linhas = [];
    const itens = [
        ...rel.transferencias.map((t) => ({
            iso: t.data, ordem: 0,
            cols: [
                celulaData(t.data), t.sentido === 'ENTROU' ? 'TRANSFERENCIA_RECEBIDA' : 'TRANSFERENCIA_ENVIADA',
                celulaTexto(t.sentido === 'ENTROU' ? t.origemNome : t.destinoNome),
                celulaTexto(t.descricao), celulaTexto(''), celulaNum(t.valor), '', ''
            ]
        })),
        ...rel.despesas.map((d) => ({
            iso: d.data, ordem: 1,
            cols: [
                celulaData(d.data), 'DESPESA', celulaTexto(d.fornecedor), celulaTexto(d.descricao), celulaTexto(d.categoria),
                celulaNum(d.valor), celulaNum(d.iof), celulaTexto(d.notaAnexada ? 'ANEXADA' : 'NOTA PENDENTE')
            ]
        })),
        ...rel.ajustes.map((a) => ({
            iso: a.data, ordem: 2,
            cols: [celulaData(a.data), 'AJUSTE', celulaTexto('Ajuste manual'), celulaTexto(a.descricao), celulaTexto(''), celulaNum(a.valor), '', '']
        }))
    ].sort((a, b) => a.iso.localeCompare(b.iso) || a.ordem - b.ordem);
    itens.forEach((i) => linhas.push(i.cols.join(';')));

    const resumo = (rotulo, valor) => ['', 'RESUMO', '', celulaTexto(rotulo), '', celulaNum(valor), '', ''].join(';');
    const t = rel.totais;
    linhas.push(['', '', '', '', '', '', '', ''].join(';'));
    linhas.push(resumo('Transferências recebidas', t.transferenciasRecebidas));
    linhas.push(resumo('Transferências enviadas', t.transferenciasEnviadas));
    linhas.push(resumo('Despesas pagas pela conta', t.despesas));
    linhas.push(resumo('IOF (já incluído nas despesas)', t.iof));
    linhas.push(resumo('Ajustes', t.ajustes));
    if (t.recebimentos) linhas.push(resumo('Recebimentos de clientes na conta', t.recebimentos));
    linhas.push(resumo(`Despesas com nota pendente (${t.qtdNotaPendente})`, t.valorNotaPendente));
    linhas.push(resumo('SALDO DO PERÍODO', rel.saldo.valor));
    linhas.push(['', 'RESUMO', '', celulaTexto(`${SITUACAO_EXTENSO[rel.saldo.situacao]}. ${rel.saldo.descricao}`), '', '', '', ''].join(';'));

    return '﻿' + cab.join(';') + '\n' + linhas.join('\n') + '\n';
}

module.exports = { montar, montarCsv, descreverSaldo };
