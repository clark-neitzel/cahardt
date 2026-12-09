// =====================================================================
// HISTÓRICO DO PEDIDO — Fase 1: cadeia FINANCEIRA + eventos FISCAIS da NF-e (boleto/Pix Asaas, Cobrança em Rota,
// baixas, desconto, estorno, quitação). Contrato: docs/historico-pedido/PLANO-FASE-1.md;
// formato e códigos: backend/docs/historico-eventos.md e config/historicoCatalogo.js.
//
// Só LÊ o banco — nada aqui grava. `GET /api/pedidos/:id` não passa por aqui.
//
// Duas partes, de propósito:
//   carregarDados(db, pedidoId)   → I/O (Prisma). Nunca traz pixPayload/QR em base64.
//   construir(dados, perms)       → PURA (sem banco): vira o JSON do contrato. É a que os
//                                   testes exercitam com todos os cenários.
//
// REGRAS DE RÓTULO (do arquiteto, obrigatórias):
//  - O autor da baixa sai da ORIGEM da baixa, nunca do "registrado por" cego: ASAAS e SYNC_CA são
//    AUTOMÁTICOS (o registradoPor de uma baixa Asaas é só quem gerou o QR).
//  - "Caixa" só para CAIXA_ROTA / CAIXA_BAIXA_CA.
//  - Cancelamento antigo (sem autor gravado) só é atribuído a uma baixa se houver exatamente UM
//    ato de baixa (mesma origem e mesmo autor) nos ~10 min anteriores — marcado DEDUZIDO. Senão:
//    "o sistema não guardou quem acionou".
//  - Nunca inventar autor: sem prova, `quem.tipo = DESCONHECIDO`.
// =====================================================================
const prisma = require('../config/database');
const cat = require('../config/historicoCatalogo');
const { criarEvento, ordenarEventos, QUEM } = require('../utils/historicoEvento');
const pp = require('../utils/permissoesPix');
const { classificarOrigemPagamento, ehDinheiroPagamento } = require('./pagamentoOrigemService');
const { classificarBaixaPorForma } = require('./recebimentoEntregaService');
const observacaoSvc = require('./pedidoObservacaoService');
const notaEmailSvc = require('./notaEmailService');

const JANELA_DEDUCAO_MS = 10 * 60 * 1000;   // cancelamento antigo: baixa até 10 min antes
const TOLERANCIA_DEDUCAO_MS = 2000;         // (a baixa nunca vem depois; folga de relógio)
const ATO_MS = 1000;                        // linhas de uma MESMA baixa são gravadas em sequência (ms); duas baixas de pessoas levam bem mais que 1 s
const CONFIRMA_DEPOIS_MS = 2 * 60 * 1000;   // conciliação "depois" = >2 min depois da baixa informada

// Regra do dono (09/2026): Pix comum/cartão informado no Caixa NASCE "aguardando o banco"
// (confirmado=false) e só quita quando a Conciliação casa com o extrato. Veio no commit d7ffabc2
// (07/09/2026 18:28 UTC), e a entrega completa (backend+frontend+anúncio) fechou às 19:03 UTC do mesmo dia
// (commit 0586a2d9). Antes disso TODA baixa não-dinheiro nascia confirmada e quitava na hora; a conciliação
// só ligava o extrato depois. Por isso "aguardando o banco" só pode ser DEDUZIDO para baixa criada a partir
// daqui. Margem de ~horas só nesse dia (não dá para saber a hora exata do deploy).
const REGRA_AGUARDANDO_BANCO_DESDE_MS = Date.parse('2026-09-07T19:03:00Z');

const MIN_NOTA_PROCESSANDO_PARADA = 15;     // nota sem resposta da SEFAZ há mais disso = aviso

const COBRANCA_PAGAVEL = ['PENDENTE', 'EXPIRADO']; // EXPIRADO = boleto vencido, ainda pagável no Asaas

// ── utilidades de data/valor ────────────────────────────────────────────────
const t = (d) => (d ? new Date(d).getTime() : null);
const r2 = (v) => Math.round(Number(v || 0) * 100) / 100;
const ymdSP = (d) => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit'
}).format(new Date(d));
const ymdUTC = (d) => new Date(d).toISOString().slice(0, 10);
// Valor gravado como "só data" (meia-noite UTC ou 12:00 de Brasília = 15:00 UTC)?
const ehSoData = (d) => {
    const ms = new Date(d).getTime() % 86400000;
    return ms === 0 || ms === 15 * 3600000 || ms === 12 * 3600000;
};

function numeroExibicao(p) {
    const n = p.numero != null ? p.numero : 's/n';
    return p.bonificacao ? `BN#${n}` : (p.especial ? `ZZ#${n}` : `#${n}`);
}

// ── carregar (I/O) ──────────────────────────────────────────────────────────
async function carregarDados(db, pedidoId) {
    const pedido = await db.pedido.findUnique({
        where: { id: pedidoId },
        select: {
            id: true, numero: true, especial: true, bonificacao: true,
            situacaoCA: true, nfeChave: true, nfeNumero: true, nfBonificacao: true,
            // Para decidir "nota recusada em pedido cancelado/devolvido por inteiro" (situacaoFiscal neutra)
            cancelado: true, statusEnvio: true, devolucaoFinalizada: true, statusEntrega: true,
            devolucoes: { where: { status: 'ATIVA', escopo: 'TOTAL' }, select: { id: true, status: true, escopo: true } },
            // Notas do app (Focus). NUNCA payloadEnviado (JSON gigante e sem uso no histórico).
            notasFiscaisApp: {
                orderBy: { criadoEm: 'asc' },
                select: {
                    id: true, ref: true, ambiente: true, tipo: true, status: true, numero: true, serie: true,
                    chave: true, mensagemSefaz: true, caminhoXml: true, criadoEm: true, atualizadoEm: true
                }
            },
            contaReceber: {
                select: {
                    id: true, status: true, valorTotal: true, aguardandoConciliacao: true,
                    parcelas: {
                        orderBy: { numeroParcela: 'asc' },
                        select: {
                            id: true, numeroParcela: true, valor: true, dataVencimento: true, status: true,
                            valorPago: true, valorDescontoTotal: true, dataPagamento: true, formaPagamento: true,
                            pagamentos: {
                                orderBy: { createdAt: 'asc' },
                                select: {
                                    id: true, parcelaId: true, valorRecebido: true, valorDesconto: true, motivoDesconto: true,
                                    formaPagamento: true, dataPagamento: true, observacao: true, origem: true,
                                    confirmado: true, createdAt: true, caixaDiarioId: true,
                                    registradoPorId: true, registradoPor: { select: { id: true, nome: true } },
                                    caixaDiario: { select: { id: true, dataReferencia: true } },
                                    estornado: true, estornadoEm: true, estornadoPorId: true,
                                    estornadoPor: { select: { id: true, nome: true } }
                                }
                            },
                            cobrancasRota: {
                                orderBy: { createdAt: 'asc' },
                                select: {
                                    id: true, parcelaId: true, embarqueId: true, status: true, criadoPorId: true,
                                    destinadoParaId: true, cobradoPorId: true, cobradoPor: { select: { id: true, nome: true } },
                                    cobradoEm: true, dataReferencia: true, valorCobrado: true, formaPagamentoNome: true,
                                    observacao: true, responsavelTipo: true, baixadoPorId: true, baixadoEm: true,
                                    pagamentoParcelaId: true, aguardandoConciliacao: true, createdAt: true,
                                    embarque: { select: { id: true, numero: true, dataSaida: true, responsavel: { select: { id: true, nome: true } } } }
                                }
                            }
                        }
                    }
                }
            }
        }
    });
    if (!pedido) return null;

    const parcelas = pedido.contaReceber?.parcelas || [];
    const parcelaIds = parcelas.map((p) => p.id);
    const pagamentos = parcelas.flatMap((p) => p.pagamentos);
    const pagIds = pagamentos.map((p) => p.id);

    // Cobranças Asaas do pedido (inclui as amarradas a parcela e as de PIX de entrega, sem parcela).
    // NUNCA seleciona pixPayload/pixQrCodeBase64: o histórico não carrega QR.
    const cobrancasAsaas = await db.cobrancaAsaas.findMany({
        where: { OR: [{ pedidoId }, ...(parcelaIds.length ? [{ parcelaId: { in: parcelaIds } }] : [])] },
        orderBy: { createdAt: 'asc' },
        select: {
            id: true, asaasPaymentId: true, tipo: true, status: true, valor: true, valorRecebido: true,
            recebidoEm: true, vencimento: true, boletoUrl: true, parcelaId: true, pedidoId: true,
            criadoPorId: true, criadoPor: { select: { id: true, nome: true } },
            createdAt: true, updatedAt: true, ambiente: true,
            canceladoEm: true, canceladoPorId: true, canceladoPorNome: true, canceladoMotivo: true, canceladoDetalhe: true,
            estornoOk: true, baixaAppOk: true, baixaErro: true
        }
    });

    // Extrato (lastro/comprovante): direto na baixa ou pelo grupo de conciliação
    let lancamentos = [];
    if (pagIds.length) {
        const itens = await db.conciliacaoGrupoItem.findMany({
            where: { pagamentoParcelaId: { in: pagIds } }, select: { grupoId: true, pagamentoParcelaId: true }
        });
        const grupoIds = [...new Set(itens.map((i) => i.grupoId))];
        const doGrupo = grupoIds.length
            ? await db.conciliacaoGrupoItem.findMany({
                where: { grupoId: { in: grupoIds }, extratoLancamentoId: { not: null } },
                select: { grupoId: true, extratoLancamentoId: true }
            })
            : [];
        const lancIds = [...new Set(doGrupo.map((i) => i.extratoLancamentoId))];
        const lancs = await db.extratoLancamento.findMany({
            where: { OR: [{ pagamentoParcelaId: { in: pagIds } }, ...(lancIds.length ? [{ id: { in: lancIds } }] : [])] },
            select: {
                id: true, pagamentoParcelaId: true, status: true, conciliadoAuto: true,
                conciliadoPorId: true, conciliadoEm: true, comprovanteUrl: true
            }
        });
        const pagsPorGrupo = new Map();
        for (const i of itens) {
            if (!pagsPorGrupo.has(i.grupoId)) pagsPorGrupo.set(i.grupoId, []);
            pagsPorGrupo.get(i.grupoId).push(i.pagamentoParcelaId);
        }
        const lancPorId = new Map(lancs.map((l) => [l.id, l]));
        const vistos = new Set();
        const pushVinc = (pagId, l) => {
            if (!l) return;
            const k = `${pagId}|${l.id}`;
            if (vistos.has(k)) return;
            vistos.add(k);
            lancamentos.push({ pagamentoParcelaId: pagId, ...l });
        };
        for (const l of lancs) if (l.pagamentoParcelaId) pushVinc(l.pagamentoParcelaId, l);
        for (const i of doGrupo) for (const pagId of (pagsPorGrupo.get(i.grupoId) || [])) pushVinc(pagId, lancPorId.get(i.extratoLancamentoId));
    }

    // Nomes de quem não tem relação no schema (snapshots soltos)
    const ids = new Set();
    for (const p of parcelas) for (const c of p.cobrancasRota) {
        [c.criadoPorId, c.destinadoParaId, c.baixadoPorId].forEach((x) => x && ids.add(x));
    }
    lancamentos.forEach((l) => l.conciliadoPorId && ids.add(l.conciliadoPorId));
    cobrancasAsaas.forEach((c) => c.canceladoPorId && !c.canceladoPorNome && ids.add(c.canceladoPorId));
    const vendedores = ids.size
        ? await db.vendedor.findMany({ where: { id: { in: [...ids] } }, select: { id: true, nome: true } })
        : [];

    // Informações acrescentadas ao pedido (inclui as feitas na fila do site). Falha aqui não derruba o histórico.
    let observacoes = [];
    try {
        observacoes = (await observacaoSvc.buscarPorPedidos([pedidoId], { db })).get(pedidoId) || [];
    } catch (e) {
        console.error('[Histórico] falha ao ler as informações do pedido (segue sem):', e.message);
    }

    // Envios da nota por e-mail (audit_logs). Mesma regra: falha aqui não derruba o histórico.
    let enviosNota = [];
    try {
        enviosNota = await notaEmailSvc.listarEnviosDoPedido(db, pedidoId);
    } catch (e) {
        console.error('[Histórico] falha ao ler os envios da nota por e-mail (segue sem):', e.message);
    }

    return { pedido, parcelas, cobrancasAsaas, lancamentos, observacoes, enviosNota, nomes: Object.fromEntries(vendedores.map((v) => [v.id, v.nome])) };
}

// ── autor/origem de cada linha do ledger ────────────────────────────────────
function origemDaLinha(l) {
    if (l.origem) return { origem: l.origem, inferida: false };
    // Registro antigo sem coluna `origem`: só aceita o que o texto da baixa PROVA; o "default" do
    // classificador (manual em Contas a Receber) seria chute — vira desconhecido.
    const inf = classificarOrigemPagamento(l);
    return inf === 'MANUAL_CONTAS_RECEBER' ? { origem: null, inferida: false } : { origem: inf, inferida: true };
}

/** { quem, onde, origemInferida } de quem registrou uma linha do ledger. */
function autorDaLinha(l, lancDaLinha) {
    const { origem, inferida } = origemDaLinha(l);
    const us = () => QUEM.usuario(l.registradoPor?.id || l.registradoPorId, l.registradoPor?.nome);
    switch (origem) {
        case 'CAIXA_ROTA':
        case 'CAIXA_BAIXA_CA': return { quem: us(), onde: 'CAIXA', origem, inferida };
        case 'MANUAL': return { quem: us(), onde: 'CONTAS_RECEBER', origem, inferida };
        case 'CONCILIACAO': {
            const auto = lancDaLinha?.conciliadoAuto === true;
            return { quem: auto ? QUEM.sistema('Conciliação automática') : us(), onde: 'CONCILIACAO', origem, inferida };
        }
        case 'ASAAS': return { quem: QUEM.webhook(), onde: 'ASAAS', origem, inferida };
        case 'SYNC_CA':
        case 'CA_EXTRATO': return { quem: QUEM.sistema('Conta Azul (sincronização)'), onde: 'SYNC_CA', origem, inferida };
        case 'DEVOLUCAO': return { quem: us(), onde: 'DEVOLUCAO', origem, inferida };
        default: return { quem: QUEM.desconhecido(), onde: 'NAO_REGISTRADO', origem: null, inferida: false };
    }
}


// ── NOTA FISCAL (eventos FISCAIS + situação) — só leitura de `notas_fiscais_app` ─────────────────────
// Contrato: docs/historico-pedido/DECISOES-BACKEND-FISCAL.md. Cada registro de nota gera NFE_ENVIADA + o
// resultado (autorizada/recusada/denegada/cancelada/processando). O resultado aparece SEMPRE, mesmo com
// criadoEm == atualizadoEm (uma recusa imediata tem as duas datas coladas).
// A data do resultado é `atualizadoEm` (última mudança do registro no app), NÃO a hora da SEFAZ → DERIVADO.
const RESULTADO_NOTA = {
    AUTORIZADO: 'NFE_AUTORIZADA', ERRO: 'NFE_REJEITADA', DENEGADO: 'NFE_DENEGADA',
    CANCELADO: 'NFE_CANCELADA', PROCESSANDO: 'NFE_PROCESSANDO'
};
const DIA_MS = 24 * 3600 * 1000;
const tipoDaNota = (n) => n.tipo || 'VENDA';
const ehTeste = (n) => n.ambiente === 'homologacao';
const ehVendaReal = (n) => !ehTeste(n) && tipoDaNota(n) !== 'DEVOLUCAO';
// Erro gravado pela validação do PRÓPRIO app (antes de mandar para a SEFAZ)
const naoChegouNaSefaz = (n) => n.status === 'ERRO' && /^valida[cç][aã]o focus/i.test(String(n.mensagemSefaz || '').trim());

/**
 * DECISÃO fiscal do pedido (pura, sem eventos/permissões): é a ÚNICA fonte da regra — o histórico completo
 * (fiscalDoPedido) e o resumo da lista/detalhe (situacaoFiscalResumida) passam por aqui, para o navegador
 * nunca recalcular (foi a origem dos alarmes falsos).
 */
function pedidoCancelado(p) {
    return !!(p.cancelado || p.statusEnvio === 'EXCLUIDO' || ['CANCELADO', 'EXCLUIDO'].includes(p.situacaoCA));
}
// Mesma regra do focusNfeEmissaoService.emitirVenda: devolvido por inteiro antes da entrega = não há venda a documentar
function devolvidoPorInteiro(p) {
    return !!(p.devolucaoFinalizada && p.statusEntrega === 'PENDENTE'
        && (p.devolucoes || []).some((d) => (d.status == null || d.status === 'ATIVA') && d.escopo === 'TOTAL'));
}

function decidirSituacaoFiscal(pedido, agora) {
    const notas = pedido.notasFiscaisApp || [];
    const vendas = notas.filter(ehVendaReal);
    const autorizadasVenda = vendas.filter((n) => n.status === 'AUTORIZADO');
    const ultimo = (lista) => [...lista].sort((a, b) => t(b.atualizadoEm) - t(a.atualizadoEm))[0];
    const processando = vendas.filter((n) => n.status === 'PROCESSANDO');
    const recusadas = vendas.filter((n) => ['ERRO', 'DENEGADO'].includes(n.status));
    const canceladas = vendas.filter((n) => n.status === 'CANCELADO');
    const avisos = [];
    let situacaoFiscal; let motivoNeutro = null;
    let fiscal = { numero: null, chave: null, mensagem: null, status: null, origem: null };
    if (autorizadasVenda.length) {
        const n = ultimo(autorizadasVenda);
        situacaoFiscal = 'AUTORIZADA';
        fiscal = { numero: n.numero ?? null, chave: n.chave || null, mensagem: null, status: n.status, origem: 'APP' };
    } else if (pedido.nfeChave || pedido.nfeNumero != null) {
        // Pedido antigo faturado no Conta Azul: a nota não está em `notas_fiscais_app` e NÃO é problema.
        situacaoFiscal = 'AUTORIZADA';
        fiscal = { numero: pedido.nfeNumero ?? null, chave: pedido.nfeChave || null, mensagem: null, status: null, origem: 'CONTA_AZUL' };
    } else if (processando.length) {
        const n = ultimo(processando);
        situacaoFiscal = 'PROCESSANDO';
        fiscal = { numero: n.numero ?? null, chave: n.chave || null, mensagem: null, status: n.status, origem: 'APP' };
        const parada = Math.round((t(agora) - t(n.atualizadoEm)) / 60000);
        if (parada > MIN_NOTA_PROCESSANDO_PARADA) {
            avisos.push({ codigo: 'NFE_PROCESSANDO_PARADA', tom: 'aviso', texto: `A nota fiscal está aguardando resposta da SEFAZ há ${parada} minutos.` });
        }
    } else if (recusadas.length && (pedidoCancelado(pedido) || devolvidoPorInteiro(pedido))) {
        // Recusa em pedido que não precisa (mais) de nota: continua na linha do tempo, mas NÃO é alarme.
        situacaoFiscal = 'NAO_SE_APLICA';
        motivoNeutro = pedidoCancelado(pedido)
            ? 'Pedido cancelado: não precisa de nota fiscal.'
            : 'Pedido devolvido por inteiro: não há venda para documentar.';
    } else if (recusadas.length && pedido.bonificacao && !pedido.nfBonificacao) {
        situacaoFiscal = 'NAO_SE_APLICA';
        motivoNeutro = 'Bonificação registrada como "sem nota": não precisa de nota fiscal.';
    } else if (recusadas.length) {
        const n = ultimo(recusadas);
        const motivo = cat.mensagemSefazLegivel(n.mensagemSefaz);
        situacaoFiscal = 'RECUSADA';
        fiscal = { numero: n.numero ?? null, chave: n.chave || null, mensagem: motivo, status: n.status, origem: 'APP' };
        avisos.push({
            codigo: 'NFE_RECUSADA_SEM_AUTORIZADA', tom: 'vermelho',
            texto: `A nota fiscal deste pedido foi ${n.status === 'DENEGADO' ? 'denegada' : 'recusada'} pela SEFAZ e não há nota autorizada. Motivo: ${motivo || 'não informado.'}`
        });
        if (pedido.situacaoCA === 'FATURADO') {
            avisos.push({ codigo: 'FATURADO_SEM_NOTA', tom: 'vermelho', texto: 'O pedido consta como FATURADO, mas não existe nota fiscal autorizada para ele.' });
        }
    } else if (canceladas.length) {
        const n = ultimo(canceladas);
        situacaoFiscal = 'CANCELADA';
        fiscal = { numero: n.numero ?? null, chave: n.chave || null, mensagem: cat.mensagemSefazLegivel(n.mensagemSefaz), status: n.status, origem: 'APP' };
        if (pedido.situacaoCA === 'FATURADO' && !pedidoCancelado(pedido) && !devolvidoPorInteiro(pedido)) {
            avisos.push({ codigo: 'FATURADO_NOTA_CANCELADA', tom: 'vermelho', texto: 'O pedido consta como FATURADO, mas a nota fiscal foi cancelada e não há outra nota autorizada.' });
        }
    } else if (pedido.especial || (pedido.bonificacao && !pedido.nfBonificacao)) {
        situacaoFiscal = 'NAO_SE_APLICA';
    } else {
        situacaoFiscal = 'SEM_NOTA'; // sem registro do app e sem chave antiga: neutro, nunca alerta
    }
    return { situacaoFiscal, fiscal, avisos, motivoNeutro };
}

/**
 * Resumo para LISTA e DETALHE do pedido — mesma decisão do histórico, sem eventos. Pura: usa só o que o
 * pedido traz (notasFiscaisApp com status/tipo/ambiente/numero/chave/mensagemSefaz/atualizadoEm, nfeChave,
 * nfeNumero, cancelado, bonificacao, nfBonificacao, especial, situacaoCA, devolucoes ATIVAS).
 */
function situacaoFiscalResumida(pedido, agora = new Date()) {
    const d = decidirSituacaoFiscal(pedido, agora);
    return {
        situacao: d.situacaoFiscal,
        numero: d.fiscal.numero,
        mensagem: d.fiscal.mensagem,
        motivoNeutro: d.motivoNeutro,
        alertas: d.avisos.filter((a) => a.tom === 'vermelho').map((a) => a.codigo)
    };
}

function fiscalDoPedido(pedido, perms, agora, { avisos, lacuna }) {
    const notas = pedido.notasFiscaisApp || [];
    const eventos = [];
    const podeVer = !!(perms.admin || perms.Pode_Acessar_Notas_Fiscais);
    const podeDanfe = podeVer || !!perms.Pode_Fazer_Devolucao;
    const vendas = notas.filter(ehVendaReal);
    const autorizadasVenda = vendas.filter((n) => n.status === 'AUTORIZADO');
    const temNotaAntigaCA = !!(pedido.nfeChave || pedido.nfeNumero != null); // nota válida do Conta Azul: a recusa do app não é alerta
    const ultimaAutorizadaEm = autorizadasVenda.length ? Math.max(...autorizadasVenda.map((n) => t(n.atualizadoEm))) : null;
    const decisao = decidirSituacaoFiscal(pedido, agora);
    const recusaNeutra = decisao.situacaoFiscal === 'NAO_SE_APLICA' && !!decisao.motivoNeutro; // recusa em pedido que não precisa de nota

    for (const n of notas) {
        const tipo = tipoDaNota(n);
        const teste = ehTeste(n);
        const resultadoCodigo = RESULTADO_NOTA[n.status] || 'NFE_PROCESSANDO';
        const motivo = cat.mensagemSefazLegivel(n.mensagemSefaz);
        const chegou = !naoChegouNaSefaz(n);
        const quemEnvio = QUEM.sistema('Sistema (automático)');
        const quemSefaz = QUEM.sistema('SEFAZ (retorno automático)');
        const dadosNota = {
            notaId: n.id, tipoNota: tipo, status: n.status, ambiente: n.ambiente, serie: n.serie ?? null,
            numero: n.numero ?? null, chave: n.chave || null, mensagemSefaz: n.mensagemSefaz || null, chegouNaSefaz: chegou
        };
        const baseFrase = { tipoNota: tipo, teste, numeroNota: n.numero ?? null, serie: n.serie ?? null, motivo };

        if (chegou) {
            eventos.push(criarEvento({
                id: `notaFiscal:${n.id}:enviada`, codigo: 'NFE_ENVIADA', quando: n.criadoEm, quem: quemEnvio, onde: 'NOTA_FISCAL',
                dados: dadosNota, dadosFrase: baseFrase
            }));
        }

        const docs = [];
        if ((n.status === 'AUTORIZADO' || (n.status === 'CANCELADO' && n.caminhoXml)) && !teste) {
            if (podeDanfe) docs.push({ tipo: 'NFE_PDF', rotulo: 'DANFE (PDF)', url: `/api/notas-fiscais/${n.id}/danfe`, interno: true });
            if (podeVer) docs.push({ tipo: 'NFE_XML', rotulo: 'XML da nota', url: `/api/notas-fiscais/${n.id}/xml`, interno: true });
        }
        let tom = null;
        if (n.status === 'ERRO' || n.status === 'DENEGADO') {
            // Recusada e depois autorizada (outro registro): continua no histórico, sem alerta
            if (teste || temNotaAntigaCA || (recusaNeutra && ehVendaReal(n)) || (ultimaAutorizadaEm != null && ultimaAutorizadaEm > t(n.atualizadoEm))) tom = 'aviso';
        }
        let minutosParada = null;
        if (n.status === 'PROCESSANDO') {
            minutosParada = Math.max(0, Math.round((t(agora) - t(n.atualizadoEm)) / 60000));
            if (minutosParada > MIN_NOTA_PROCESSANDO_PARADA) tom = 'aviso';
        }
        const dataAproximada = n.status === 'AUTORIZADO' && t(n.atualizadoEm) - t(n.criadoEm) > DIA_MS;
        eventos.push(criarEvento({
            id: `notaFiscal:${n.id}:${resultadoCodigo.slice(4).toLowerCase()}`, codigo: resultadoCodigo,
            quando: n.atualizadoEm, quem: quemSefaz, onde: 'NOTA_FISCAL', origemDado: 'DERIVADO', tom: tom || undefined,
            documentos: docs, dados: dadosNota,
            dadosFrase: { ...baseFrase, chegouNaSefaz: chegou, dataAproximada, minutosParada }
        }));
    }
    if (notas.length) {
        lacuna('NFE_REEMISSAO_SOBRESCREVE', 'Reemitir uma nota reaproveita o mesmo registro: a recusa anterior de uma nota que depois foi autorizada não fica guardada.');
        lacuna('NFE_QUEM_EMITIU_NAO_GUARDADO', 'O app não guarda quem mandou emitir a nota; o resultado é registrado como retorno automático da SEFAZ.');
    }

    // ── situação fiscal do pedido (venda/bonificação): decidida em `decidirSituacaoFiscal` ──
    const { situacaoFiscal, fiscal } = decisao;
    avisos.push(...decisao.avisos);
    if (decisao.motivoNeutro) fiscal.motivoNeutro = decisao.motivoNeutro;

    // ── NF-e de devolução recusada (não toca na emissão: só avisa) ──
    const devRecusadas = notas.filter((n) => !ehTeste(n) && tipoDaNota(n) === 'DEVOLUCAO' && ['ERRO', 'DENEGADO'].includes(n.status));
    if (devRecusadas.length) {
        const motivos = devRecusadas.map((n) => cat.mensagemSefazLegivel(n.mensagemSefaz) || 'motivo não informado.');
        avisos.push({
            codigo: 'NFE_DEVOLUCAO_RECUSADA', tom: 'aviso',
            texto: devRecusadas.length === 1
                ? `A NF-e de devolução foi recusada e não foi emitida (a devolução continua registrada). Motivo: ${motivos[0]}`
                : `${devRecusadas.length} NF-e de devolução foram recusadas e não foram emitidas (as devoluções continuam registradas). Motivos: ${motivos.join(' ')}`
        });
    }
    return { eventos, situacaoFiscal, fiscal };
}

// ── construir (PURA) ────────────────────────────────────────────────────────
function construir(dados, perms = {}, agora = new Date()) {
    const { pedido, parcelas, cobrancasAsaas, lancamentos, nomes } = dados;
    const conta = pedido.contaReceber || null;
    const eventos = [];
    const lacunas = new Map();
    const avisos = [];
    const lacuna = (codigo, texto) => { if (!lacunas.has(codigo)) lacunas.set(codigo, { codigo, texto }); };

    const podeVerQr = pp.podeVerPix(perms);
    const totalParcelas = parcelas.length;
    const parcelaPorId = new Map(parcelas.map((p) => [p.id, p]));
    const rotuloDaParcela = (p) => cat.rotuloParcela({ numeroParcela: p?.numeroParcela, totalParcelas });
    const nomeDe = (id) => (id ? (nomes && nomes[id]) || null : null);
    const quemDaConciliacao = (lc) => (lc.conciliadoAuto ? QUEM.sistema('Conciliação automática')
        : QUEM.usuario(lc.conciliadoPorId, nomeDe(lc.conciliadoPorId)));

    const lancPorPag = new Map();
    for (const l of lancamentos || []) {
        if (!lancPorPag.has(l.pagamentoParcelaId)) lancPorPag.set(l.pagamentoParcelaId, []);
        lancPorPag.get(l.pagamentoParcelaId).push(l);
    }
    const lancDe = (pagId) => (lancPorPag.get(pagId) || []).find((l) => l.status === 'CONCILIADO') || (lancPorPag.get(pagId) || [])[0] || null;

    const todasLinhas = parcelas.flatMap((p) => p.pagamentos.map((l) => ({ ...l, _parcela: p })));
    const cobrancaRotaDaLinha = new Map();
    for (const p of parcelas) for (const c of p.cobrancasRota) if (c.pagamentoParcelaId) cobrancaRotaDaLinha.set(c.pagamentoParcelaId, c);

    // Autor (e onde) de cada linha, calculado uma vez
    const autor = new Map(todasLinhas.map((l) => [l.id, autorDaLinha(l, lancDe(l.id))]));

    // Dia do caixa de uma baixa (Caixa só)
    const caixaDaLinha = (l, a) => {
        if (a.onde !== 'CAIXA') return null;
        if (l.caixaDiario?.dataReferencia) return l.caixaDiario.dataReferencia;
        const cr = cobrancaRotaDaLinha.get(l.id);
        if (a.origem === 'CAIXA_ROTA' && cr?.dataReferencia) return cr.dataReferencia;
        if (a.origem === 'CAIXA_BAIXA_CA' && l.dataPagamento) return ymdUTC(l.dataPagamento); // gravada às 12:00 de Brasília
        return null;
    };

    // Extrato conciliado DEPOIS da baixa informada (Pix/cartão no Caixa). Vale para qualquer época: dá a linha
    // "conferido com o extrato do banco".
    const conciliadaDepoisEm = (l, a) => {
        if (!l.confirmado || !['CAIXA_ROTA', 'CAIXA_BAIXA_CA'].includes(a.origem)) return null;
        if (ehDinheiroPagamento(l.formaPagamento)) return null;
        const lc = lancDe(l.id);
        if (lc?.status === 'CONCILIADO' && lc.conciliadoEm && t(lc.conciliadoEm) - t(l.createdAt) > CONFIRMA_DEPOIS_MS) return lc;
        return null;
    };
    // Instante em que a linha passou a valer pela conciliação. SÓ para baixa criada depois da regra de
    // 09/2026 (ver REGRA_AGUARDANDO_BANCO_DESDE_MS); antes dela a baixa quitava na data dela mesma.
    // Só quem NASCE aguardando entra aqui. Usa a MESMA regra do Caixa (`classificarBaixaPorForma`): Dinheiro e
    // PIX Asaas já nascem confirmados (o PIX Asaas quita na hora; o crédito `pay_` do extrato é conciliado
    // depois, como fluxo normal) — para eles a conciliação tardia é só "conferência" e nunca move a quitação.
    const ehPixAsaasLinha = (l) => /asaas/i.test(String(l.formaPagamento || '')) || /\bpay_[a-z0-9]+/i.test(String(l.observacao || ''));
    const nasceAguardando = (l) => !classificarBaixaPorForma({ formaNome: l.formaPagamento, ehPixAsaas: ehPixAsaasLinha(l) }).confirmado;
    const confirmadaDepoisEm = (l, a) => (t(l.createdAt) >= REGRA_AGUARDANDO_BANCO_DESDE_MS && nasceAguardando(l) ? conciliadaDepoisEm(l, a) : null);
    const instanteEfetivo = (l, a) => {
        const lc = confirmadaDepoisEm(l, a);
        return lc ? t(lc.conciliadoEm) : t(l.createdAt);
    };

    // Soma "viva" (confirmada, não estornada) de uma parcela num instante
    const somaViva = (parcela, ate) => r2(todasLinhas
        .filter((x) => x.parcelaId === parcela.id && x.confirmado)
        .filter((x) => instanteEfetivo(x, autor.get(x.id)) <= ate && !(x.estornado && t(x.estornadoEm) <= ate))
        .reduce((s, x) => s + Number(x.valorRecebido || 0) + Number(x.valorDesconto || 0), 0));

    // ── Cobranças Asaas ───────────────────────────────────────────────────
    for (const c of cobrancasAsaas || []) {
        const parcela = c.parcelaId ? parcelaPorId.get(c.parcelaId) : null;
        const rot = parcela ? rotuloDaParcela(parcela) : null;
        const ehPix = c.tipo === 'PIX';
        const pagavel = COBRANCA_PAGAVEL.includes(c.status);
        const vinc = { cobrancaAsaasId: c.id, parcelaId: parcela?.id || null, numeroParcela: parcela?.numeroParcela ?? null };
        const comum = { tipoCobranca: c.tipo, rotuloParcela: rot };
        const criador = c.criadoPorId || c.criadoPor ? QUEM.usuario(c.criadoPorId, c.criadoPor?.nome) : QUEM.desconhecido();

        // 1) gerada
        const docs = [];
        if (pagavel && c.boletoUrl) {
            docs.push(ehPix
                ? { tipo: 'LINK_PAGAMENTO', rotulo: 'Link de pagamento do Pix', url: c.boletoUrl }
                : { tipo: 'BOLETO', rotulo: 'Boleto (2ª via)', url: c.boletoUrl });
        }
        eventos.push(criarEvento({
            id: `cobrancaAsaas:${c.id}:gerada`,
            codigo: ehPix ? 'ASAAS_PIX_GERADO' : 'ASAAS_BOLETO_GERADO',
            quando: c.createdAt, quem: criador, onde: 'ASAAS', valor: c.valor, vinculos: vinc, documentos: docs,
            acao: (ehPix && pagavel && podeVerQr) ? { tipo: 'VER_QR', cobrancaId: c.id } : null,
            dados: { tipoCobranca: c.tipo, statusAtual: c.status, vencimento: c.vencimento ? ymdUTC(c.vencimento) : null, ambiente: c.ambiente },
            dadosFrase: { ...comum, vencimentoDDMM: c.vencimento ? cat.ddmm(ymdUTC(c.vencimento)) : null }
        }));

        // 2) paga
        if (c.status === 'RECEBIDO' || c.recebidoEm) {
            const temData = !!c.recebidoEm;
            const soDia = temData && ehSoData(c.recebidoEm);
            const baixaNaoRegistrada = !!c.parcelaId && !c.baixaAppOk && c.status === 'RECEBIDO';
            if (baixaNaoRegistrada) avisos.push({ codigo: 'BAIXA_ASAAS_NAO_REGISTRADA', texto: `Um ${c.tipo === 'PIX' ? 'Pix' : 'boleto'} de ${cat.brl(c.valor)} foi pago no Asaas, mas a baixa no app não foi registrada${c.baixaErro ? ` (${c.baixaErro})` : ''}.` });
            eventos.push(criarEvento({
                id: `cobrancaAsaas:${c.id}:paga`, codigo: 'ASAAS_COBRANCA_PAGA',
                quando: temData ? c.recebidoEm : c.updatedAt, precisao: (temData && !soDia) ? 'HORA' : 'DIA',
                quem: QUEM.webhook(), onde: 'ASAAS', valor: c.valorRecebido ?? c.valor, vinculos: vinc,
                origemDado: temData ? 'REGISTRADO' : 'DERIVADO',
                tom: baixaNaoRegistrada ? 'aviso' : undefined,
                dados: { tipoCobranca: c.tipo, baixaNoApp: !!c.baixaAppOk },
                dadosFrase: { ...comum, baixaNaoRegistrada }
            }));
        }

        // 3) cancelada
        if (c.status === 'CANCELADO') {
            // Registro NOVO = tem `canceladoDetalhe` (a frase da causa só passou a ser gravada junto com o autor).
            // Sem autor, o registro novo é cancelamento automático do sistema (faxina, sync, rotina); só o
            // registro ANTIGO (sem detalhe) é que não sabe quem acionou.
            const registroNovo = !!c.canceladoDetalhe;
            let quem; let origemDado = 'REGISTRADO'; let quemDeduzido = false; let minutosAposBaixa = null;
            if (c.canceladoPorId || c.canceladoPorNome) {
                // Nome gravado, ou o do cadastro; sem nenhum dos dois o catálogo diz "usuário não identificado".
                quem = QUEM.usuario(c.canceladoPorId, c.canceladoPorNome || nomeDe(c.canceladoPorId));
            } else if (c.canceladoMotivo === 'ASAAS') {
                quem = QUEM.webhook(); // cancelado direto no painel do Asaas, avisado por webhook
            } else if (registroNovo) {
                quem = QUEM.sistema('Sistema (automático)');
            } else {
                quem = QUEM.desconhecido();
                const ded = deduzirAutorCancelamento(c, todasLinhas, autor);
                if (ded) { quem = ded.quem; origemDado = 'DEDUZIDO'; quemDeduzido = true; minutosAposBaixa = ded.minutos; }
            }
            if (quem.tipo === 'DESCONHECIDO') lacuna('CANCELAMENTO_SEM_AUTOR', 'Alguns boletos/QR foram cancelados numa época em que o sistema ainda não guardava quem acionou; nesses cancelamentos antigos o autor não é conhecido.');
            const causaTexto = c.canceladoDetalhe || cat.CAUSAS_CANCELAMENTO[c.canceladoMotivo] || null;
            const temQuando = !!c.canceladoEm;
            eventos.push(criarEvento({
                id: `cobrancaAsaas:${c.id}:cancelada`, codigo: 'ASAAS_COBRANCA_CANCELADA',
                quando: temQuando ? c.canceladoEm : c.updatedAt, precisao: temQuando ? 'HORA' : 'DIA',
                quem, onde: ['MANUAL', 'VALOR_ALTERADO'].includes(c.canceladoMotivo) ? 'PEDIDOS' : 'ASAAS',
                valor: c.valor, vinculos: vinc,
                origemDado: temQuando ? origemDado : (origemDado === 'DEDUZIDO' ? 'DEDUZIDO' : 'DERIVADO'),
                dados: { tipoCobranca: c.tipo, causa: c.canceladoMotivo || null, causaTexto, autorDeduzido: quemDeduzido },
                dadosFrase: { ...comum, causaTexto, quemDeduzido, minutosAposBaixa }
            }));
        }

        // 4) estornada (o Asaas devolveu o dinheiro ao cliente)
        if (c.status === 'ESTORNADO' || c.estornoOk) {
            const ligadas = todasLinhas.filter((l) => l.estornado && l.estornadoEm && c.asaasPaymentId && String(l.observacao || '').includes(c.asaasPaymentId));
            const quando = ligadas.length ? new Date(Math.max(...ligadas.map((l) => t(l.estornadoEm)))) : c.updatedAt;
            eventos.push(criarEvento({
                id: `cobrancaAsaas:${c.id}:estornada`, codigo: 'ASAAS_COBRANCA_ESTORNADA',
                quando, precisao: ligadas.length ? 'HORA' : 'DIA', quem: QUEM.webhook(), onde: 'ASAAS',
                valor: c.valorRecebido ?? c.valor, vinculos: vinc, origemDado: ligadas.length ? 'REGISTRADO' : 'DERIVADO',
                dados: { tipoCobranca: c.tipo }, dadosFrase: comum
            }));
        }
    }

    // ── Cobrança em Rota ──────────────────────────────────────────────────
    for (const p of parcelas) {
        for (const c of p.cobrancasRota) {
            lacuna('COBRANCA_ROTA_DESFEITA', 'Se um registro de cobrança em rota for desfeito/removido, ele some do sistema e não aparece aqui.');
            const rot = rotuloDaParcela(p);
            const vinc = {
                parcelaId: p.id, numeroParcela: p.numeroParcela, cobrancaRotaId: c.id,
                embarqueId: c.embarqueId || null, embarqueNumero: c.embarque?.numero ?? null,
                pagamentoParcelaId: c.pagamentoParcelaId || null, caixaData: c.dataReferencia || null
            };
            if (c.embarqueId) {
                eventos.push(criarEvento({
                    id: `cobrancaRota:${c.id}:incluida`, codigo: 'COBRANCA_ROTA_INCLUIDA_NA_CARGA',
                    quando: c.createdAt, quem: QUEM.usuario(c.criadoPorId, nomeDe(c.criadoPorId)), onde: 'ROTA',
                    valor: p.valor, vinculos: vinc,
                    dados: { motorista: c.embarque?.responsavel?.nome || null, cargaSaida: c.embarque?.dataSaida ? ymdUTC(c.embarque.dataSaida) : null },
                    dadosFrase: { embarqueNumero: c.embarque?.numero, motoristaNome: c.embarque?.responsavel?.nome || null, rotuloParcela: rot }
                }));
            }
            if (['COBRADA', 'BAIXADA'].includes(c.status) && c.cobradoEm) {
                eventos.push(criarEvento({
                    id: `cobrancaRota:${c.id}:cobrada`, codigo: 'COBRANCA_ROTA_REGISTRADA',
                    quando: c.cobradoEm, quem: QUEM.usuario(c.cobradoPorId, c.cobradoPor?.nome), onde: 'ROTA',
                    valor: c.valorCobrado, vinculos: vinc,
                    dados: { forma: c.formaPagamentoNome || null, observacao: c.observacao || null, statusAtual: c.status },
                    dadosFrase: { forma: c.formaPagamentoNome, rotuloParcela: rot, observacao: c.observacao }
                }));
            }
            if (c.status === 'NAO_COBRADA' && c.cobradoEm) {
                eventos.push(criarEvento({
                    id: `cobrancaRota:${c.id}:nao-cobrada`, codigo: 'COBRANCA_ROTA_NAO_COBRADA',
                    quando: c.cobradoEm, quem: QUEM.usuario(c.cobradoPorId, c.cobradoPor?.nome), onde: 'ROTA',
                    valor: p.valor, vinculos: vinc,
                    dados: { responsavelTipo: c.responsavelTipo || null, observacao: c.observacao || null },
                    dadosFrase: { responsavelTipo: c.responsavelTipo, observacao: c.observacao }
                }));
            }
        }
    }

    // ── Baixas, descontos, estornos (ledger) ──────────────────────────────
    const linhasOrdenadas = [...todasLinhas].sort((a, b) => (t(a.createdAt) - t(b.createdAt)) || String(a.id).localeCompare(String(b.id)));
    for (const l of linhasOrdenadas) {
        const p = l._parcela;
        const a = autor.get(l.id);
        const rot = rotuloDaParcela(p);
        const rec = r2(l.valorRecebido);
        const desc = r2(l.valorDesconto);
        const caixaData = caixaDaLinha(l, a);
        const cr = cobrancaRotaDaLinha.get(l.id);
        const lc = lancDe(l.id);
        const confirmadaDepois = confirmadaDepoisEm(l, a);   // regra nova: baixa ficou "aguardando" até o extrato
        const conciliadaDepois = conciliadaDepoisEm(l, a);   // qualquer época: extrato casou depois
        const vinc = {
            parcelaId: p.id, numeroParcela: p.numeroParcela, pagamentoParcelaId: l.id,
            caixaDiarioId: l.caixaDiarioId || null, caixaData,
            cobrancaRotaId: cr?.id || null, embarqueId: cr?.embarqueId || null, embarqueNumero: cr?.embarque?.numero ?? null
        };
        const origemDado = a.inferida ? 'DERIVADO' : 'REGISTRADO';
        const dataPgtoDif = l.dataPagamento && ymdSP(l.dataPagamento) !== ymdSP(l.createdAt)
            && !(a.onde === 'CAIXA') ? cat.ddmm(ehSoData(l.dataPagamento) ? ymdUTC(l.dataPagamento) : ymdSP(l.dataPagamento)) : null;
        const docs = [];
        if (lc?.comprovanteUrl && !conciliadaDepois) docs.push({ tipo: 'COMPROVANTE', rotulo: 'Comprovante do pagamento', url: lc.comprovanteUrl });
        const base = {
            quem: a.quem, onde: a.onde, vinculos: vinc, origemDado,
            dadosFrase: {
                rotuloParcela: rot, forma: l.formaPagamento || null, caixaDDMM: cat.ddmm(caixaData),
                cobradoPorNome: cr?.cobradoPor?.nome || null, dataPagamentoDDMM: dataPgtoDif, origemInferida: a.inferida
            }
        };

        if (rec > 0) {
            if (!l.confirmado || confirmadaDepois) {
                // Pix/cartão informado no Caixa. Se já foi confirmado no extrato depois (evento CONCILIADA
                // abaixo), o "aguardando" é DEDUZIDO: a linha de hoje já aparece confirmada, e a regra do
                // dono (09/2026) é que esse tipo de baixa nasce sempre aguardando.
                eventos.push(criarEvento({
                    ...base, id: `pagamentoParcela:${l.id}`, codigo: 'PARCELA_BAIXA_AGUARDANDO_BANCO',
                    quando: l.createdAt, valor: rec, origemDado: confirmadaDepois ? 'DEDUZIDO' : origemDado,
                    dados: { forma: l.formaPagamento || null, confirmado: !!l.confirmado, origem: a.origem }
                }));
            } else {
                const soma = somaViva({ id: p.id }, t(l.createdAt) + ATO_MS);
                const parcial = soma < r2(p.valor) - 0.01 && !(l.estornado && t(l.estornadoEm) <= t(l.createdAt) + ATO_MS);
                eventos.push(criarEvento({
                    ...base, id: `pagamentoParcela:${l.id}`, codigo: parcial ? 'PARCELA_BAIXA_PARCIAL' : 'PARCELA_BAIXA',
                    quando: l.createdAt, valor: rec, documentos: docs,
                    dados: { forma: l.formaPagamento || null, confirmado: true, origem: a.origem, saldoAposBaixa: parcial ? r2(Number(p.valor) - soma) : 0 },
                    dadosFrase: { ...base.dadosFrase, saldoAposBaixa: parcial ? r2(Number(p.valor) - soma) : null }
                }));
            }
            if (conciliadaDepois) {
                // Baixa anterior à regra de 09/2026 já valia desde o Caixa: a conciliação só CONFERE (não move a quitação).
                eventos.push(criarEvento({
                    id: `pagamentoParcela:${l.id}:conciliada`, codigo: 'PARCELA_BAIXA_CONCILIADA',
                    quando: conciliadaDepois.conciliadoEm, quem: quemDaConciliacao(conciliadaDepois), onde: 'CONCILIACAO',
                    valor: rec, vinculos: vinc,
                    documentos: conciliadaDepois.comprovanteUrl ? [{ tipo: 'COMPROVANTE', rotulo: 'Comprovante do pagamento', url: conciliadaDepois.comprovanteUrl }] : [],
                    dados: { forma: l.formaPagamento || null, soConferencia: !confirmadaDepois },
                    dadosFrase: { rotuloParcela: rot, auto: !!conciliadaDepois.conciliadoAuto, soConferencia: !confirmadaDepois }
                }));
            }
        }
        if (desc > 0) {
            const devolucao = a.origem === 'DEVOLUCAO';
            eventos.push(criarEvento({
                ...base, id: `pagamentoParcela:${l.id}:desconto`, codigo: devolucao ? 'PARCELA_ABATIMENTO_DEVOLUCAO' : 'PARCELA_DESCONTO',
                quando: l.createdAt, valor: desc,
                dados: { motivo: l.motivoDesconto || null, origem: a.origem },
                dadosFrase: { ...base.dadosFrase, motivo: l.motivoDesconto || null }
            }));
        }
        if (l.estornado && (rec > 0 || desc > 0)) {
            lacuna('MOTIVO_ESTORNO_NAO_GUARDADO', 'O sistema não guarda o motivo de um estorno de baixa.');
            const automatico = !l.estornadoPorId && a.origem === 'ASAAS';
            const quem = l.estornadoPorId ? QUEM.usuario(l.estornadoPorId, l.estornadoPor?.nome)
                : (automatico ? QUEM.webhook() : QUEM.desconhecido());
            eventos.push(criarEvento({
                id: `pagamentoParcela:${l.id}:estorno`, codigo: 'PARCELA_BAIXA_ESTORNADA',
                quando: l.estornadoEm || l.createdAt, precisao: l.estornadoEm ? 'HORA' : 'DIA',
                quem, onde: l.estornadoPorId ? 'CONTAS_RECEBER' : (automatico ? 'ASAAS' : 'NAO_REGISTRADO'),
                valor: rec > 0 ? rec : desc,
                vinculos: { ...vinc }, origemDado: l.estornadoEm ? 'REGISTRADO' : 'DERIVADO',
                dados: { forma: l.formaPagamento || null, origemDaBaixa: a.origem, descontoDesfeito: rec > 0 ? desc : 0 },
                dadosFrase: { rotuloParcela: rot, formaOriginal: l.formaPagamento || null, automatico, motivoAutomatico: 'dinheiro devolvido no Asaas', descontoDesfeito: rec > 0 ? desc : 0 }
            }));
        }
    }

    // ── Baixa legada: parcela com valor pago mas SEM nenhuma linha no ledger (anterior ao ledger) ──
    // A tela antiga mostrava esse pagamento; sem este evento a informação sumiria do histórico.
    for (const p of parcelas) {
        if (p.status === 'CANCELADO' || !['PARCIAL', 'PAGO'].includes(p.status)) continue;
        if (p.pagamentos.length > 0 || !(Number(p.valorPago || 0) > 0)) continue;
        lacuna('QUITACAO_SEM_REGISTRO_DETALHADO', 'Há parcela paga sem o registro detalhado da baixa (anterior ao ledger): só se sabe o dia.');
        if (!p.dataPagamento) continue; // sem a data não há onde pôr o evento (fica só a lacuna)
        eventos.push(criarEvento({
            id: `parcela:${p.id}:baixa-legada`, codigo: 'PARCELA_BAIXA_LEGADA', quando: p.dataPagamento, precisao: 'DIA',
            quem: QUEM.desconhecido(), onde: 'NAO_REGISTRADO', valor: p.valorPago, vinculos: { parcelaId: p.id, numeroParcela: p.numeroParcela },
            origemDado: 'DERIVADO',
            dados: { forma: p.formaPagamento || null, statusParcela: p.status },
            dadosFrase: { rotuloParcela: rotuloDaParcela(p), forma: p.formaPagamento || null, parcial: p.status === 'PARCIAL' }
        }));
    }

    // ── Parcela quitada ───────────────────────────────────────────────────
    for (const p of parcelas) {
        if (p.status !== 'PAGO') continue;
        const alvo = r2(p.valor) - 0.01;
        const linhas = todasLinhas.filter((x) => x.parcelaId === p.id && x.confirmado);
        const marcos = [];
        for (const x of linhas) {
            const ef = instanteEfetivo(x, autor.get(x.id));
            const v = Number(x.valorRecebido || 0) + Number(x.valorDesconto || 0);
            marcos.push({ em: ef, delta: v, linha: x });
            if (x.estornado && x.estornadoEm) marcos.push({ em: t(x.estornadoEm), delta: -v, linha: null });
        }
        marcos.sort((m1, m2) => (m1.em - m2.em) || (m2.delta - m1.delta)); // soma antes de subtrair no mesmo ms
        let soma = 0; let fechou = null;
        for (const m of marcos) {
            const antes = soma;
            soma = r2(soma + m.delta);
            if (antes < alvo && soma >= alvo) fechou = m;
            else if (soma < alvo) fechou = null;
        }
        const vinc = { parcelaId: p.id, numeroParcela: p.numeroParcela };
        if (fechou && fechou.linha) {
            const a = autor.get(fechou.linha.id);
            const lcConf = confirmadaDepoisEm(fechou.linha, a); // quitou quando o extrato confirmou
            eventos.push(criarEvento({
                id: `parcela:${p.id}:quitada`, codigo: 'PARCELA_QUITADA', quando: new Date(fechou.em),
                quem: lcConf ? quemDaConciliacao(lcConf) : a.quem, onde: lcConf ? 'CONCILIACAO' : a.onde, valor: p.valor,
                vinculos: { ...vinc, pagamentoParcelaId: fechou.linha.id, caixaDiarioId: fechou.linha.caixaDiarioId || null, caixaData: caixaDaLinha(fechou.linha, a) },
                origemDado: 'DERIVADO', dadosFrase: { rotuloParcela: rotuloDaParcela(p) }
            }));
        } else if (p.dataPagamento) {
            lacuna('QUITACAO_SEM_REGISTRO_DETALHADO', 'Há parcela paga sem o registro detalhado da baixa (anterior ao ledger): só se sabe o dia.');
            eventos.push(criarEvento({
                id: `parcela:${p.id}:quitada`, codigo: 'PARCELA_QUITADA', quando: p.dataPagamento, precisao: 'DIA',
                quem: QUEM.desconhecido(), onde: 'NAO_REGISTRADO', valor: p.valor, vinculos: vinc,
                origemDado: 'DERIVADO', dadosFrase: { rotuloParcela: rotuloDaParcela(p), semLedger: true }
            }));
        }
    }

    // ── Informações acrescentadas ao pedido ───────────────────────────────
    for (const o of dados.observacoes || []) {
        const daAna = o.origem === 'ANA';
        eventos.push(criarEvento({
            id: `pedidoObservacao:${o.id}`, codigo: 'PEDIDO_OBSERVACAO_ADICIONADA', quando: o.createdAt,
            quem: daAna ? QUEM.sistema(observacaoSvc.NOME_ANA) : QUEM.usuario(o.autorId, o.autorNome),
            onde: daAna ? 'WHATSAPP_ANA' : 'PEDIDOS', origemDado: 'REGISTRADO',
            dados: { origem: o.origem, texto: o.texto }, dadosFrase: { texto: o.texto }
        }));
    }

    // ── Nota fiscal ───────────────────────────────────────────────────────
    const nf = fiscalDoPedido(pedido, perms || {}, agora, { avisos, lacuna });
    eventos.push(...nf.eventos);

    // ── Nota enviada por e-mail ───────────────────────────────────────────
    for (const e of dados.enviosNota || []) {
        const n = (pedido.notasFiscaisApp || []).find((x) => x.id === e.notaId);
        eventos.push(criarEvento({
            id: `notaFiscal:${e.notaId}:email:${e.logId}`, codigo: 'NFE_EMAIL_ENVIADO', quando: e.quando,
            quem: QUEM.usuario(e.quemId, e.quemNome), onde: 'NOTA_FISCAL', origemDado: 'REGISTRADO',
            dados: { notaId: e.notaId, numero: e.numero, emails: e.emails, via: e.via || 'FOCUS' },
            dadosFrase: { tipoNota: n ? tipoDaNota(n) : 'VENDA', teste: n ? ehTeste(n) : false, numeroNota: e.numero, emails: e.emails, via: e.via || 'FOCUS' }
        }));
    }

    // ── Resumo, avisos, lacunas ───────────────────────────────────────────
    const vivas = parcelas.filter((p) => p.status !== 'CANCELADO');
    const resumo = {
        situacaoFinanceira: conta ? conta.status : 'SEM_CONTA',
        valorTotal: conta ? r2(conta.valorTotal) : null,
        valorPago: conta ? r2(vivas.reduce((s, p) => s + Number(p.valorPago || 0), 0)) : null,
        saldoAberto: conta ? r2(vivas.reduce((s, p) => s + Math.max(0, Number(p.valor) - Number(p.valorPago || 0) - Number(p.valorDescontoTotal || 0)), 0)) : null,
        situacaoFiscal: nf.situacaoFiscal,
        fiscal: nf.fiscal
    };
    if (conta?.aguardandoConciliacao && conta.status !== 'QUITADO') {
        avisos.push({ codigo: 'AGUARDANDO_CONCILIACAO', texto: 'Há Pix/cartão informado no Caixa esperando a conciliação bancária confirmar; enquanto isso a parcela segue em aberto.' });
    }
    if (!conta) lacuna('SEM_CONTA_A_RECEBER', 'Este pedido não tem conta a receber (ex.: bonificação ou ainda não enviado): não há cadeia financeira.');
    lacuna('FASE_1_SO_FINANCEIRO', 'Esta versão do histórico traz a cadeia financeira, a fiscal (nota fiscal) e as informações acrescentadas ao pedido. Criação, aprovação, entrega e mensagens ainda não estão aqui.');

    return {
        entidade: { tipo: 'PEDIDO', id: pedido.id, numeroExibicao: numeroExibicao(pedido) },
        geradoEm: new Date(agora).toISOString(),
        versaoFormato: cat.VERSAO_FORMATO,
        resumo,
        eventos: ordenarEventos(eventos),
        avisos,
        lacunas: [...lacunas.values()]
    };
}

/**
 * Cancelamento SEM autor gravado (registro antigo): atribui à baixa que o provocou só se houver
 * exatamente UM ato de baixa (mesma origem + mesmo registrador) até 10 min antes. Senão null.
 * Nunca deduz quando `canceladoDetalhe` existe (registro novo). Só vale para cancelamento por quitação (parcela/pedido) — nos outros motivos não há baixa causadora.
 */
function deduzirAutorCancelamento(c, todasLinhas, autor) {
    if (!['PARCELA_QUITADA', 'PEDIDO_QUITADO'].includes(c.canceladoMotivo) || !c.canceladoEm) return null;
    // Registro novo (tem a frase da causa) já diz a verdade; e faxina é rotina automática, nunca "a baixa que veio antes".
    if (c.canceladoDetalhe) return null;
    const fim = t(c.canceladoEm);
    const candidatas = todasLinhas.filter((l) => {
        if (c.canceladoMotivo === 'PARCELA_QUITADA' && c.parcelaId && l.parcelaId !== c.parcelaId) return false;
        const ms = t(l.createdAt);
        return ms >= fim - JANELA_DEDUCAO_MS && ms <= fim + TOLERANCIA_DEDUCAO_MS
            && (Number(l.valorRecebido || 0) > 0 || Number(l.valorDesconto || 0) > 0);
    });
    const atos = new Map();
    for (const l of candidatas) {
        const k = `${l.origem || '-'}|${l.registradoPorId || '-'}`;
        if (!atos.has(k)) atos.set(k, l);
    }
    if (atos.size !== 1) return null;
    const l = [...atos.values()][0];
    const a = autor.get(l.id);
    if (!a || a.quem.tipo === 'DESCONHECIDO') return null;
    const ultima = Math.max(...candidatas.map((x) => t(x.createdAt)));
    return { quem: a.quem, minutos: Math.max(0, Math.round((fim - ultima) / 60000)) };
}

/** Rota/serviço: monta o histórico do pedido ou devolve null se o pedido não existe. */
async function montar(pedidoId, perms = {}, { db = prisma, agora = new Date() } = {}) {
    const dados = await carregarDados(db, pedidoId);
    if (!dados) return null;
    return construir(dados, perms, agora);
}

module.exports = { montar, construir, carregarDados, deduzirAutorCancelamento, autorDaLinha, numeroExibicao, situacaoFiscalResumida };
