/**
 * Clientes da rota SEM atendimento no Caixa Diário + "finalização" em lote.
 *
 * Quem opera o Caixa pode marcar clientes da rota como NÃO atendidos (com motivo) para
 * zerar a pendência do dia — inclusive retroativo. Isso NÃO cria `Atendimento`: é um
 * registro próprio (`CaixaAtendimentoFinalizado`), que só diz "o caixa deste dia está ciente
 * de que este cliente não foi atendido". Não aparece no painel de Atendimentos, não conta
 * como visita. Mas LIBERA a trava de Pendências de Rota do vendedor: o cliente finalizado para
 * (vendedor, dia) sai da pendência (atendimentoService.buscarPendenciasRota/clienteEstaPendenteRota);
 * desfazer a finalização devolve o cliente à pendência.
 *
 * O cálculo de `clientesNaoAtendidos` MORA AQUI (era inline em `GET /caixa/resumo`) para que a
 * tela e a rota de finalizar usem exatamente a mesma conta — o servidor nunca confia na lista
 * de pendentes que vem do navegador.
 */
const prisma = require('../config/database');
const cfgConferencia = require('../config/caixaConferenciaConfig');
const rotaHistoricaService = require('./rotaHistoricaService');
const atendimentoService = require('./atendimentoService'); // FILTRO_NAO_PAUSADO (mesma regra da trava de rota)
const { whereEntregasDoCaixa } = require('../utils/entregasDoCaixa');
const { intervaloDoCaixa, ehFimDeSemana, dataCaixaDe, hojeStr, diaUtilSeguinte } = require('../utils/diasUteisCaixa');

// Lista FECHADA de motivos (chave → rótulo mostrado na tela e no relatório).
const MOTIVOS = Object.freeze({
    NAO_ATENDEU: 'Vendedor não atendeu',
    NAO_FOI_ATRAS: 'Não foi atrás do cliente',
    JA_ATENDIDO_SEM_REGISTRO: 'Já foi atendido, mas sem registro',
    CLIENTE_SEM_RESPOSTA: 'Cliente sem resposta ou fechado',
    ROTA_NAO_RODOU: 'Rota não rodou neste dia',
    OUTRO: 'Outro',
});

const MAX_CLIENTES = 200;
const MAX_OBSERVACAO = 1000;

/** Erro de validação com status HTTP — a rota devolve `{ error }` com este status. */
class ErroCaixaAtendimento extends Error {
    constructor(status, mensagem) {
        super(mensagem);
        this.status = status;
    }
}

const DATA_RE = /^\d{4}-\d{2}-\d{2}$/;
const dataValida = (s) => {
    if (typeof s !== 'string' || !DATA_RE.test(s)) return false;
    const d = new Date(`${s}T12:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

const DIAS_SIGLA = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB'];

/**
 * Clientes que são da rota do vendedor naquele dia.
 * Caixa de HOJE: cadastro atual já É a rota do dia. RETROATIVO: reconstruído como a rota ERA
 * no dia (rotaHistoricaService) — cliente que só entrou na rota depois não é cobrado.
 * (Lógica movida SEM alteração de GET /caixa/resumo.)
 */
async function clientesDaRotaDoDia(vendedorId, data) {
    if (data === hojeStr()) {
        const siglaDoDia = DIAS_SIGLA[new Date(data + 'T12:00:00').getDay()];
        const clientesHoje = await prisma.cliente.findMany({
            where: {
                idVendedor: vendedorId,
                Ativo: true,
                Dia_de_venda: { contains: siglaDoDia, mode: 'insensitive' }
            },
            select: { UUID: true, NomeFantasia: true, Nome: true, Dia_de_venda: true }
        });
        return clientesHoje
            // Dia_de_venda é "SEG,QUA" — validar match exato para evitar falso-positivo (ex: "DOMINGO")
            .filter(c => (c.Dia_de_venda || '').toUpperCase().split(',').map(s => s.trim()).includes(siglaDoDia))
            .map(c => ({ clienteId: c.UUID, clienteNome: c.NomeFantasia || c.Nome, diaVenda: c.Dia_de_venda }));
    }
    return rotaHistoricaService.clientesDaRotaNoDia(vendedorId, data);
}

/**
 * Carrega o que o cálculo precisa quando quem chama NÃO tem isso em memória
 * (o `/resumo` já tem e repassa em `contexto`, sem consulta repetida).
 */
async function carregarContexto(vendedorId, data) {
    const cfgDias = await cfgConferencia.get();
    const { dias, inicio, fim } = intervaloDoCaixa(data, cfgDias.soDiasUteis);

    // Mesmos filtros do /resumo, só com as colunas que o cálculo usa (clienteId).
    const entregas = await prisma.pedido.findMany({
        where: {
            dataEntrega: { gte: inicio, lte: fim },
            statusEntrega: { in: ['ENTREGUE', 'ENTREGUE_PARCIAL', 'DEVOLVIDO'] },
            ...whereEntregasDoCaixa(vendedorId)
        },
        select: { clienteId: true }
    });
    const clienteIdsEntregues = [...new Set(entregas.filter(e => e.clienteId).map(e => e.clienteId))];
    const atendimentosDia = await prisma.atendimento.findMany({
        where: {
            criadoEm: { gte: inicio, lte: fim },
            tipo: { not: 'FINANCEIRO' },
            OR: [
                { idVendedor: vendedorId },
                ...(clienteIdsEntregues.length > 0 ? [{ clienteId: { in: clienteIdsEntregues } }] : [])
            ]
        },
        select: { clienteId: true }
    });
    const pedidosDoVendedorDia = await prisma.pedido.findMany({
        where: { vendedorId, createdAt: { gte: inicio, lte: fim } },
        select: { clienteId: true }
    });
    return { diasDoCaixa: dias, inicioDia: inicio, fimDia: fim, atendimentosDia, pedidosDoVendedorDia, entregas };
}

/**
 * Linhas de finalização de (vendedor, dia) já com o nome do cliente — formato do campo
 * `clientesFinalizadosSemAtendimento` do /resumo.
 */
async function listarFinalizados(vendedorId, data, nomesConhecidos = new Map()) {
    // Leitura de apoio do /resumo: se a tabela falhar, o Caixa inteiro NÃO pode dar 500 —
    // cai em lista vazia (mesmo critério de atendimentoService.idsFinalizadosPeloCaixa).
    // As rotas de ESCRITA (finalizar/desfazer) não passam por aqui e continuam devolvendo erro.
    try {
        const linhas = await prisma.caixaAtendimentoFinalizado.findMany({
            where: { vendedorId, dataReferencia: data },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }]
        });
        if (linhas.length === 0) return [];
        const faltam = linhas.map(l => l.clienteId).filter(id => !nomesConhecidos.has(id));
        const nomes = new Map(nomesConhecidos);
        if (faltam.length > 0) {
            const cs = await prisma.cliente.findMany({
                where: { UUID: { in: faltam } },
                select: { UUID: true, NomeFantasia: true, Nome: true }
            });
            cs.forEach(c => nomes.set(c.UUID, c.NomeFantasia || c.Nome));
        }
        // createMany grava o mesmo createdAt no lote → ordem estável por nome do cliente (desempate por id)
        return linhas.map(l => ({
            id: l.id,
            clienteId: l.clienteId,
            clienteNome: nomes.get(l.clienteId) || 'Cliente',
            motivo: l.motivo,
            motivoLabel: MOTIVOS[l.motivo] || l.motivo,
            observacao: l.observacao || null,
            finalizadoPorNome: l.finalizadoPorNome,
            criadoEm: l.createdAt
        })).sort((a, b) =>
            String(a.clienteNome).localeCompare(String(b.clienteNome), 'pt-BR', { sensitivity: 'base' })
            || String(a.id).localeCompare(String(b.id)));
    } catch (e) {
        console.error('[caixaAtendimento] leitura de finalizados falhou (seguindo sem eles):', e.message);
        return [];
    }
}

/**
 * Clientes da rota do dia SEM atendimento/pedido/entrega e AINDA NÃO finalizados pelo caixa.
 *
 * `contexto` (opcional) = { diasDoCaixa, inicioDia, fimDia, atendimentosDia, pedidosDoVendedorDia, entregas }
 * — o `/resumo` já carregou isso e repassa. Sem ele, o serviço carrega sozinho.
 *
 * Devolve:
 *   clientesDoDia          — a rota do dia (todos)
 *   clientesNaoAtendidos   — pendentes (mesmo formato do /resumo: { clienteId, clienteNome, diaVenda })
 *   finalizadosSemAtendimento — linhas de finalização do dia (campo novo do /resumo)
 *   idsFinalizados         — Set de clienteId finalizados do dia
 */
async function calcularClientesNaoAtendidos({ vendedorId, data, contexto }) {
    const ctx = contexto || await carregarContexto(vendedorId, data);
    const { diasDoCaixa, inicioDia, atendimentosDia, pedidosDoVendedorDia, entregas } = ctx;

    const rotaCompleta = await clientesDaRotaDoDia(vendedorId, data);

    // Cliente com visitas PAUSADAS não é cobrado — mesmo critério da trava de Pendências de Rota
    // (atendimentoService.FILTRO_NAO_PAUSADO, reaproveitado, não duplicado). No caixa de hoje e no
    // retroativo vale a pausa ATUAL (clientes_pausa guarda só a pausa vigente, sem histórico:
    // não dá para reconstruir se o cliente estava pausado naquele dia).
    let clientesDoDia = rotaCompleta;
    if (rotaCompleta.length > 0) {
        const naoPausados = await prisma.cliente.findMany({
            where: { UUID: { in: rotaCompleta.map(c => c.clienteId) }, ...atendimentoService.FILTRO_NAO_PAUSADO() },
            select: { UUID: true }
        });
        const idsNaoPausados = new Set(naoPausados.map(c => c.UUID));
        clientesDoDia = rotaCompleta.filter(c => idsNaoPausados.has(c.clienteId));
    }

    // Atendimento de QUALQUER usuário conta como atendido (igual à trava de Pendências de Rota,
    // que não filtra por vendedor): o `atendimentosDia` do contexto só traz o do próprio vendedor
    // ou de cliente entregue no caixa — e isso gerava "já foi atendido e tem que atender de novo".
    // Só decide quem está pendente; a lista exibida no card do caixa continua sendo `atendimentosDia`.
    //
    // A mesma consulta cobre o atendimento de COMPENSAÇÃO: a trava de Pendências de Rota obriga o
    // vendedor a registrar o atendimento (ou "Sem resposta / Ausente") do cliente de ontem ANTES
    // de iniciar o dia seguinte — então esse registro nasce com a data de HOJE, não a de ontem.
    // O caixa de ontem tem que enxergá-lo, senão fica "26 clientes sem atendimento" para
    // sempre e ninguém imprime/fecha o caixa (caso real: Jociel, 09/10/2026). Mesma janela
    // da trava (atendimentoService.buscarPendenciasRota): até o fim do dia útil seguinte.
    let atendimentosRota = [];
    if (clientesDoDia.length > 0) {
        const ultimoDiaDoCaixa = diasDoCaixa[diasDoCaixa.length - 1];
        const fimCompensacao = new Date(`${diaUtilSeguinte(ultimoDiaDoCaixa)}T23:59:59.999Z`);
        atendimentosRota = await prisma.atendimento.findMany({
            where: {
                clienteId: { in: clientesDoDia.map(c => c.clienteId) },
                criadoEm: { gte: inicioDia, lte: fimCompensacao },
                tipo: { not: 'FINANCEIRO' },
            },
            select: { clienteId: true }
        });
    }
    const atendidosIds = new Set([
        ...atendimentosDia.filter(a => a.clienteId).map(a => a.clienteId),
        ...atendimentosRota.map(a => a.clienteId),
        ...pedidosDoVendedorDia.map(p => p.clienteId),
        ...entregas.filter(e => e.clienteId).map(e => e.clienteId)
    ]);

    // Finalizados pelo caixa (não é atendimento: só tira da lista de pendências do dia)
    const nomesRota = new Map(clientesDoDia.map(c => [c.clienteId, c.clienteNome]));
    const finalizadosSemAtendimento = await listarFinalizados(vendedorId, data, nomesRota);
    const idsFinalizados = new Set(finalizadosSemAtendimento.map(f => f.clienteId));

    const clientesNaoAtendidos = clientesDoDia.filter(c => !atendidosIds.has(c.clienteId) && !idsFinalizados.has(c.clienteId));

    return { clientesDoDia, clientesNaoAtendidos, finalizadosSemAtendimento, idsFinalizados, atendidosIds };
}

/** Valida data (YYYY-MM-DD, existente, não futura, dia com caixa). Lança ErroCaixaAtendimento. */
async function validarData(data) {
    if (!dataValida(data)) throw new ErroCaixaAtendimento(400, 'Data inválida. Use o formato AAAA-MM-DD.');
    if (data > hojeStr()) throw new ErroCaixaAtendimento(400, 'Não é possível finalizar atendimentos de uma data futura.');
    const cfgDias = await cfgConferencia.get();
    if (cfgDias.soDiasUteis && ehFimDeSemana(data)) {
        throw new ErroCaixaAtendimento(400, `Sábado e domingo não abrem caixa — use o caixa de ${dataCaixaDe(data)}.`);
    }
}

/**
 * Finaliza (marca como NÃO atendidos) clientes da rota do dia.
 * Só grava quem AINDA está pendente (recalculado aqui); o resto volta em `ignorados`.
 * Idempotente: repetir a chamada não duplica (unique + skipDuplicates).
 */
async function finalizar({ vendedorId, data, clienteIds, motivo, observacao, usuario }) {
    await validarData(data);
    if (!vendedorId) throw new ErroCaixaAtendimento(400, 'Vendedor não informado.');
    if (typeof motivo !== 'string' || !Object.prototype.hasOwnProperty.call(MOTIVOS, motivo)) {
        throw new ErroCaixaAtendimento(400, `Motivo inválido. Use um destes: ${Object.keys(MOTIVOS).join(', ')}.`);
    }
    const obs = typeof observacao === 'string' ? observacao.trim() : '';
    if (motivo === 'OUTRO' && !obs) throw new ErroCaixaAtendimento(400, 'Informe a observação quando o motivo for "Outro".');
    if (obs.length > MAX_OBSERVACAO) throw new ErroCaixaAtendimento(400, `Observação muito longa (máximo ${MAX_OBSERVACAO} caracteres).`);
    if (!Array.isArray(clienteIds) || clienteIds.length === 0) throw new ErroCaixaAtendimento(400, 'Selecione ao menos um cliente.');
    if (clienteIds.some(id => typeof id !== 'string' || !id.trim())) throw new ErroCaixaAtendimento(400, 'Lista de clientes inválida.');
    const ids = [...new Set(clienteIds.map(id => id.trim()))];
    if (ids.length > MAX_CLIENTES) throw new ErroCaixaAtendimento(400, `Máximo de ${MAX_CLIENTES} clientes por vez.`);

    // O servidor recalcula — nunca confia na lista vinda do navegador.
    const { clientesDoDia, clientesNaoAtendidos, idsFinalizados } = await calcularClientesNaoAtendidos({ vendedorId, data });
    const pendentes = new Map(clientesNaoAtendidos.map(c => [c.clienteId, c]));
    const naRota = new Map(clientesDoDia.map(c => [c.clienteId, c]));

    const gravar = [];
    const ignorados = [];
    let jaFinalizados = 0;
    const foraDaRota = [];
    for (const id of ids) {
        if (pendentes.has(id)) { gravar.push(id); continue; }
        if (idsFinalizados.has(id)) { jaFinalizados++; continue; }
        if (naRota.has(id)) {
            ignorados.push({ clienteId: id, clienteNome: naRota.get(id).clienteNome, codigo: 'JA_ATENDIDO',
                razao: 'Cliente já tem atendimento, pedido ou entrega neste dia.' });
        } else {
            foraDaRota.push(id);
        }
    }
    if (foraDaRota.length > 0) {
        const cs = await prisma.cliente.findMany({
            where: { UUID: { in: foraDaRota } },
            select: { UUID: true, NomeFantasia: true, Nome: true }
        });
        const nomes = new Map(cs.map(c => [c.UUID, c.NomeFantasia || c.Nome]));
        for (const id of foraDaRota) {
            ignorados.push({ clienteId: id, clienteNome: nomes.get(id) || 'Cliente não encontrado', codigo: 'FORA_DA_ROTA',
                razao: 'Cliente não está na rota deste vendedor neste dia (ou está com as visitas pausadas).' });
        }
    }

    let finalizados = 0;
    if (gravar.length > 0) {
        const r = await prisma.caixaAtendimentoFinalizado.createMany({
            data: gravar.map(clienteId => ({
                vendedorId,
                clienteId,
                dataReferencia: data,
                motivo,
                observacao: obs || null,
                finalizadoPorId: usuario.id,
                finalizadoPorNome: usuario.nome || 'Usuário',
            })),
            skipDuplicates: true
        });
        finalizados = r.count;
        // Duas chamadas simultâneas: quem perdeu a corrida conta como "já finalizado".
        jaFinalizados += gravar.length - r.count;
    }

    // Auditoria FORA da operação: se falhar, a finalização já foi gravada.
    if (finalizados > 0) {
        try {
            const caixa = await prisma.caixaDiario.findUnique({
                where: { vendedorId_dataReferencia: { vendedorId, dataReferencia: data } },
                select: { id: true }
            });
            await prisma.auditLog.create({
                data: {
                    acao: 'CAIXA_ATENDIMENTO_FINALIZADO',
                    entidade: 'CaixaDiario',
                    entidadeId: caixa?.id || `${vendedorId}:${data}`,
                    detalhes: JSON.stringify({
                        vendedorId, data, motivo, observacao: obs || null,
                        quantidade: finalizados,
                        clienteIds: gravar,
                    }),
                    usuarioId: usuario.id,
                    usuarioNome: usuario.nome || 'Usuário'
                }
            });
        } catch (logErr) {
            console.error('[CaixaAtendimento] Falha no log (finalização já efetivada):', logErr.message);
        }
    }

    return { ok: true, finalizados, jaFinalizados, ignorados };
}

/** Desfaz a finalização de UM cliente (volta a aparecer como pendente). */
async function desfazer({ vendedorId, data, clienteId, usuario }) {
    if (!dataValida(data)) throw new ErroCaixaAtendimento(400, 'Data inválida. Use o formato AAAA-MM-DD.');
    if (!vendedorId) throw new ErroCaixaAtendimento(400, 'Vendedor não informado.');
    if (typeof clienteId !== 'string' || !clienteId.trim()) throw new ErroCaixaAtendimento(400, 'Cliente não informado.');

    const chave = { vendedorId_clienteId_dataReferencia: { vendedorId, clienteId: clienteId.trim(), dataReferencia: data } };
    const linha = await prisma.caixaAtendimentoFinalizado.findUnique({ where: chave });
    if (!linha) throw new ErroCaixaAtendimento(404, 'Este cliente não está finalizado neste dia — nada a desfazer.');

    // deleteMany: se alguém desfez no mesmo instante, não estoura erro (resultado igual).
    await prisma.caixaAtendimentoFinalizado.deleteMany({ where: { id: linha.id } });

    try {
        const caixa = await prisma.caixaDiario.findUnique({
            where: { vendedorId_dataReferencia: { vendedorId, dataReferencia: data } },
            select: { id: true }
        });
        await prisma.auditLog.create({
            data: {
                acao: 'CAIXA_ATENDIMENTO_FINALIZACAO_DESFEITA',
                entidade: 'CaixaDiario',
                entidadeId: caixa?.id || `${vendedorId}:${data}`,
                detalhes: JSON.stringify({
                    vendedorId, data, clienteId: linha.clienteId,
                    motivoAnterior: linha.motivo, observacaoAnterior: linha.observacao,
                    finalizadoPorAnterior: linha.finalizadoPorNome,
                }),
                usuarioId: usuario.id,
                usuarioNome: usuario.nome || 'Usuário'
            }
        });
    } catch (logErr) {
        console.error('[CaixaAtendimento] Falha no log (desfazer já efetivado):', logErr.message);
    }
    return { ok: true };
}

module.exports = {
    MOTIVOS, MAX_CLIENTES, ErroCaixaAtendimento,
    calcularClientesNaoAtendidos, listarFinalizados, finalizar, desfazer,
    // exportados para teste
    clientesDaRotaDoDia, carregarContexto, dataValida,
};
