const prisma = require('../config/database');
const gcal = require('./googleCalendarService');
const amostraAvisoService = require('./amostraAvisoService');
const conferenciaCarga = require('./conferenciaCargaService');
const { getDataReferencia } = require('../utils/dataReferenciaBrasilia');
const { camposNomeSaida } = require('../utils/nomeCliente');

const STATUS_ABERTOS = ['SOLICITADA', 'PREPARACAO', 'LIBERADO'];

// ---- Régua de urgência (ÚNICA, no backend) ----
// dataEntrega é guardada como meia-noite UTC do dia escolhido -> o dia é o slice do ISO.
const diaEntrega = (dataEntrega) => (dataEntrega ? new Date(dataEntrega).toISOString().slice(0, 10) : null);
const somarDias = (ymd, n) => {
    const d = new Date(ymd + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};
// 'vermelho' (hoje/atrasada) | 'ambar' (amanhã) | 'cinza' (resto ou sem data)
const urgencia = (dataEntrega, hojeBr) => {
    const dia = diaEntrega(dataEntrega);
    if (!dia) return 'cinza';
    if (dia <= hojeBr) return 'vermelho';
    if (dia === somarDias(hojeBr, 1)) return 'ambar';
    return 'cinza';
};
const PESO_URG = { vermelho: 0, ambar: 1, cinza: 2 };
const ordenarPorUrgencia = (lista) => lista.sort((a, b) =>
    (PESO_URG[a.urgencia] - PESO_URG[b.urgencia])
    || ((a.dataEntregaDia || '9999') < (b.dataEntregaDia || '9999') ? -1 : (a.dataEntregaDia || '9999') > (b.dataEntregaDia || '9999') ? 1 : 0)
    || (a.numero - b.numero));
const aberta = (a) => STATUS_ABERTOS.includes(a.status) && !a.embarqueId;

const amostraService = {

    criar: async ({ leadId, clienteId, dataEntrega, observacao, solicitadoPorId, itens }) => {
        // Cadastro a corrigir (11/2026): amostra para CLIENTE com CPF de nome único não sai (chave ligada;
        // fail-open). Amostra de LEAD (sem clienteId) não é afetada.
        if (clienteId) await require('./clienteNomeCadastroService').exigirCadastroOk(clienteId, { acao: 'criar amostra' });
        const criada = await prisma.amostra.create({
            data: {
                leadId: leadId || null,
                clienteId: clienteId || null,
                dataEntrega: dataEntrega ? new Date(dataEntrega) : null,
                observacao: observacao || null,
                solicitadoPorId,
                itens: {
                    create: itens.map(item => ({
                        produtoId: item.produtoId,
                        quantidade: item.quantidade,
                        nomeProduto: item.nomeProduto || `Amostra - ${item.nome || ''}`,
                    }))
                }
            },
            include: {
                itens: { include: { produto: { select: { nome: true, codigo: true } } } },
                solicitadoPor: { select: { nome: true } },
                cliente: { select: { UUID: true, NomeFantasia: true, Nome: true } },
                lead: { select: { nomeEstabelecimento: true, numero: true } },
            }
        });
        // Agenda "Produção" (Google Calendar): best-effort, nunca bloqueia a criação.
        gcal.disparar(gcal.sincronizarAmostra, criada.id);
        // Aviso no WhatsApp (best-effort, sem await: nunca atrasa nem derruba a criação).
        amostraAvisoService.avisarNovaAmostra(criada).catch(e => console.error('[AvisoAmostra]', e.message));
        // ADITIVO: razão social + fantasia (regra de saída). `cliente`/`lead` continuam no objeto como antes.
        return { ...criada, ...camposNomeSaida(criada.cliente, criada.lead?.nomeEstabelecimento) };
    },

    listar: async (filtros = {}) => {
        const { status, solicitadoPorId, leadId, clienteId, semCarga, dataEntregaDe, dataEntregaAte, createdAtDe, createdAtAte, busca } = filtros;
        
        const where = {};
        if (status) where.status = status;
        if (solicitadoPorId) where.solicitadoPorId = solicitadoPorId;
        if (leadId) where.leadId = leadId;
        if (clienteId) where.clienteId = clienteId;
        // Só abertas sem carga (esquecidas). Combina com a visibilidade (solicitadoPorId) do controller.
        if (semCarga) {
            where.embarqueId = null;
            where.status = status && STATUS_ABERTOS.includes(status) ? status : { in: STATUS_ABERTOS };
        }

        // Filtro por Data de Entrega
        if (dataEntregaDe || dataEntregaAte) {
            where.dataEntrega = {};
            if (dataEntregaDe) where.dataEntrega.gte = new Date(dataEntregaDe + 'T00:00:00.000Z');
            if (dataEntregaAte) where.dataEntrega.lte = new Date(dataEntregaAte + 'T23:59:59.999Z');
        }

        // Filtro por Data de Criação
        if (createdAtDe || createdAtAte) {
            where.createdAt = {};
            if (createdAtDe) where.createdAt.gte = new Date(createdAtDe + 'T00:00:00.000Z');
            if (createdAtAte) where.createdAt.lte = new Date(createdAtAte + 'T23:59:59.999Z');
        }

        // Busca Genérica
        if (busca && busca.trim() !== '') {
            const termo = busca.trim();
            const numBusca = parseInt(termo);

            where.OR = [
                { lead: { nomeEstabelecimento: { contains: termo, mode: 'insensitive' } } },
                { cliente: { Nome: { contains: termo, mode: 'insensitive' } } },
                { cliente: { NomeFantasia: { contains: termo, mode: 'insensitive' } } },
                { cliente: { Documento: { contains: termo, mode: 'insensitive' } } },
                { cliente: { End_Cidade: { contains: termo, mode: 'insensitive' } } },
                { cliente: { End_Bairro: { contains: termo, mode: 'insensitive' } } },
                { solicitadoPor: { nome: { contains: termo, mode: 'insensitive' } } },
                !isNaN(numBusca) ? { numero: numBusca } : null,
                // Prefixo AM#
                termo.toLowerCase().startsWith('am#') && !isNaN(parseInt(termo.substring(3)))
                    ? { numero: parseInt(termo.substring(3)) } : null,
            ].filter(Boolean);
        }

        const lista = await prisma.amostra.findMany({
            where,
            include: {
                itens: { include: { produto: { select: { nome: true, codigo: true } } } },
                solicitadoPor: { select: { nome: true } },
                embarque: { select: { id: true, numero: true } },
                // id: sem ele a ficha rápida do cliente (ClientePopup) não consegue buscar o
                // cadastro completo do lead ao ser aberta a partir do card da amostra.
                lead: { select: { id: true, nomeEstabelecimento: true, numero: true } },
                cliente: { select: { UUID: true, NomeFantasia: true, Nome: true, End_Cidade: true, End_Bairro: true } },
            },
            orderBy: { createdAt: 'desc' }
        });
        const hoje = getDataReferencia();
        return lista.map(a => ({
            ...a,
            ...camposNomeSaida(a.cliente, a.lead?.nomeEstabelecimento), // ADITIVO: clienteRazao/clienteFantasia
            dataEntregaDia: diaEntrega(a.dataEntrega),
            urgencia: aberta(a) ? urgencia(a.dataEntrega, hoje) : null,
        }));
    },

    // Abertas (SOLICITADA/PREPARACAO/LIBERADO) sem carga, enxutas, já ordenadas por urgência.
    // Usada pela faixa de Cargas, Central de Pendências e resumo da sub-aba.
    listarAbertasSemCarga: async ({ solicitadoPorId } = {}) => {
        const where = { embarqueId: null, status: { in: STATUS_ABERTOS } };
        if (solicitadoPorId) where.solicitadoPorId = solicitadoPorId;
        const rows = await prisma.amostra.findMany({
            where,
            select: {
                id: true, numero: true, status: true, dataEntrega: true, createdAt: true, embarqueId: true,
                leadId: true, clienteId: true,
                solicitadoPor: { select: { nome: true } },
                cliente: { select: { NomeFantasia: true, Nome: true, End_Cidade: true } },
                lead: { select: { nomeEstabelecimento: true, cidade: true } },
                _count: { select: { itens: true } },
            },
        });
        const hoje = getDataReferencia();
        const lista = rows.map(a => ({
            id: a.id,
            numero: a.numero,
            etiqueta: `AM#${a.numero}`,
            status: a.status,
            dataEntregaDia: diaEntrega(a.dataEntrega),
            urgencia: urgencia(a.dataEntrega, hoje),
            tipoDestino: a.leadId && !a.clienteId ? 'lead' : 'cliente',
            destinatario: a.cliente?.NomeFantasia || a.cliente?.Nome || a.lead?.nomeEstabelecimento || 'Sem destinatário',
            // ADITIVO (regra de saída: razão social principal + fantasia junto) — `destinatario` acima NÃO muda.
            ...camposNomeSaida(a.cliente, a.lead?.nomeEstabelecimento),
            cidade: a.cliente?.End_Cidade || a.lead?.cidade || null,
            vendedor: a.solicitadoPor?.nome || null,
            qtdItens: a._count?.itens || 0,
            criadaEm: a.createdAt,
        }));
        return { hoje, amostras: ordenarPorUrgencia(lista) };
    },

    // Libera direto (SOLICITADA/PREPARACAO -> LIBERADO). Idempotente.
    // Retorna { codigo: 200|404|409, ... }
    liberar: async (id) => {
        const r = await prisma.amostra.updateMany({
            where: { id, status: { in: ['SOLICITADA', 'PREPARACAO'] } },
            data: { status: 'LIBERADO' },
        });
        if (r.count > 0) {
            gcal.disparar(gcal.sincronizarAmostra, id);
            return { codigo: 200, ok: true, status: 'LIBERADO', jaEstava: false };
        }
        const atual = await prisma.amostra.findUnique({ where: { id }, select: { status: true } });
        if (!atual) return { codigo: 404, error: 'Amostra não encontrada.' };
        if (atual.status === 'LIBERADO') return { codigo: 200, ok: true, status: 'LIBERADO', jaEstava: true };
        return { codigo: 409, error: 'Amostra já entregue/cancelada - não dá para liberar.' };
    },

    // Etiqueta impressa: SOLICITADA -> PREPARACAO, condicional (nunca regride).
    marcarEtiquetaImpressa: async (id) => {
        const r = await prisma.amostra.updateMany({
            where: { id, status: 'SOLICITADA' },
            data: { status: 'PREPARACAO' },
        });
        if (r.count > 0) {
            gcal.disparar(gcal.sincronizarAmostra, id);
            return { codigo: 200, ok: true, status: 'PREPARACAO', avancou: true };
        }
        const atual = await prisma.amostra.findUnique({ where: { id }, select: { status: true } });
        if (!atual) return { codigo: 404, error: 'Amostra não encontrada.' };
        return { codigo: 200, ok: true, status: atual.status, avancou: false };
    },

    buscarPorId: async (id) => {
        const a = await prisma.amostra.findUnique({
            where: { id },
            include: {
                itens: { include: { produto: { select: { nome: true, codigo: true, unidade: true } } } },
                solicitadoPor: { select: { nome: true } },
                lead: { select: { nomeEstabelecimento: true, numero: true, contato: true, whatsapp: true, cidade: true } }, // etiqueta da amostra p/ lead
                cliente: { select: { UUID: true, NomeFantasia: true, Nome: true, End_Logradouro: true, End_Numero: true, End_Bairro: true, End_Cidade: true, End_CEP: true, Telefone_Celular: true, Telefone: true } },
            }
        });
        // ADITIVO: clienteRazao/clienteFantasia (etiqueta/telas de saída). Resto do objeto idêntico.
        return a ? { ...a, ...camposNomeSaida(a.cliente, a.lead?.nomeEstabelecimento) } : a;
    },

    atualizarStatus: async (id, novoStatus) => {
        const statusValidos = ['SOLICITADA', 'PREPARACAO', 'LIBERADO', 'ENTREGUE', 'CANCELADA'];
        if (!statusValidos.includes(novoStatus)) {
            throw new Error(`Status inválido: ${novoStatus}`);
        }
        // Cancelar exige motivo (quem/quando/por quê) e tira da carga — só pelo `cancelar` abaixo.
        if (novoStatus === 'CANCELADA') {
            throw new Error('Use o cancelamento com motivo.');
        }
        const atualizada = await prisma.amostra.update({
            where: { id },
            data: { status: novoStatus }
        });
        gcal.disparar(gcal.sincronizarAmostra, id); // agenda Produção: cria/atualiza (preparação/liberada) ou apaga (solicitada/cancelada)
        return atualizada;
    },

    // Só o necessário para a checagem de permissão do cancelar.
    buscarSolicitante: async (id) => {
        return await prisma.amostra.findUnique({ where: { id }, select: { id: true, solicitadoPorId: true } });
    },

    // Cancela com motivo (mantém o registro visível como CANCELADA). Se estava numa carga,
    // desvincula — amostra cancelada não pode seguir no romaneio do motorista.
    // Retorna { codigo: 200|400|404|409, ... } (mesmo padrão de liberar/marcarEtiquetaImpressa).
    cancelar: async (id, { motivo, usuario } = {}) => {
        const motivoLimpo = typeof motivo === 'string' ? motivo.trim() : '';
        if (motivoLimpo.length < 3 || motivoLimpo.length > 500) {
            return { codigo: 400, error: 'Informe o motivo do cancelamento.' };
        }
        const atual = await prisma.amostra.findUnique({
            where: { id },
            select: {
                id: true, numero: true, status: true, embarqueId: true,
                embarque: { select: { numero: true } },
                // Nome do destinatário p/ o histórico da carga (mesmo formato do DELETE /embarques/:id/amostras/:amostraId).
                cliente: { select: { NomeFantasia: true, Nome: true } },
                lead: { select: { nomeEstabelecimento: true } },
            },
        });
        if (!atual) return { codigo: 404, error: 'Amostra não encontrada.' };
        if (atual.status === 'ENTREGUE') return { codigo: 409, error: 'Amostra já entregue — não dá para cancelar.' };
        if (atual.status === 'CANCELADA') return { codigo: 409, error: 'Amostra já está cancelada.' };

        const usuarioId = usuario?.id || null;
        let usuarioNome = usuario?.nome || null;
        if (!usuarioNome && usuarioId) {
            const v = await prisma.vendedor.findUnique({ where: { id: usuarioId }, select: { nome: true } }).catch(() => null);
            usuarioNome = v?.nome || null;
        }
        const agora = new Date();
        const cargaAntigaId = atual.embarqueId || null;
        const cargaNumero = atual.embarque?.numero ?? null;

        // Só o atômico: status + carimbo do cancelamento + saída da carga (+ zera a conferência da carga,
        // igual ao DELETE /embarques/:id/amostras/:amostraId). Condicional no status: dois cliques
        // simultâneos não cancelam duas vezes.
        const r = await prisma.$transaction(async (tx) => {
            return await tx.amostra.updateMany({
                where: { id, status: { notIn: ['ENTREGUE', 'CANCELADA'] } },
                data: {
                    status: 'CANCELADA',
                    motivoCancelamento: motivoLimpo,
                    canceladoEm: agora,
                    canceladoPorId: usuarioId,
                    canceladoPorNome: usuarioNome,
                    ...(cargaAntigaId ? { embarqueId: null, ...conferenciaCarga.RESET_CONFERENCIA } : {}),
                },
            });
        }, { timeout: 20000, maxWait: 10000 });
        if (r.count === 0) {
            // Mudou entre a leitura e a gravação (outro usuário entregou/cancelou).
            const dep = await prisma.amostra.findUnique({ where: { id }, select: { status: true } });
            if (!dep) return { codigo: 404, error: 'Amostra não encontrada.' };
            if (dep.status === 'CANCELADA') return { codigo: 409, error: 'Amostra já está cancelada.' };
            return { codigo: 409, error: 'Amostra já entregue — não dá para cancelar.' };
        }

        // Fora da transação (best-effort, nunca desfaz o cancelamento):
        // agenda "Produção" apaga o evento de amostra cancelada.
        try { gcal.disparar(gcal.sincronizarAmostra, id); }
        catch (e) { console.error('[Amostra] Falha ao sincronizar agenda após cancelar (cancelamento já efetivado):', e.message); }
        // Versionamento da carga (mesmo padrão de registrarVersaoEmbarque em routes/embarques.js —
        // replicado aqui para não importar rota dentro de service).
        if (cargaAntigaId) {
            try {
                const emb = await prisma.embarque.update({
                    where: { id: cargaAntigaId },
                    data: { versao: { increment: 1 } },
                    select: { versao: true },
                });
                await prisma.embarqueVersaoLog.create({
                    data: {
                        embarqueId: cargaAntigaId,
                        versao: emb.versao,
                        acao: 'AMOSTRA_REMOVIDA',
                        alteracoes: {
                            motivo: 'AMOSTRA_CANCELADA',
                            amostras: [{
                                numero: `AM#${atual.numero}`,
                                destinatario: atual.cliente?.NomeFantasia || atual.cliente?.Nome || atual.lead?.nomeEstabelecimento || null,
                                motivoCancelamento: motivoLimpo,
                            }],
                        },
                        alteradoPorId: usuarioId,
                        alteradoPorNome: usuarioNome,
                    },
                });
            } catch (e) {
                console.error('[EmbarqueVersao] Falha ao registrar versão (AMOSTRA_REMOVIDA por cancelamento) — cancelamento NÃO afetado:', e.message);
            }
        }

        const amostra = await prisma.amostra.findUnique({
            where: { id },
            select: { id: true, numero: true, status: true, motivoCancelamento: true, canceladoEm: true, canceladoPorNome: true, embarqueId: true },
        });
        return { codigo: 200, ok: true, removidaDaCarga: !!cargaAntigaId, cargaNumero, amostra };
    },

    excluir: async (id, { forceAdmin = false } = {}) => {
        const amostra = await prisma.amostra.findUnique({ where: { id } });
        if (!amostra) throw new Error('Amostra não encontrada.');
        if (amostra.status === 'ENTREGUE' && !forceAdmin) {
            throw new Error('Não é possível excluir uma amostra já entregue.');
        }
        const removida = await prisma.$transaction(async (tx) => {
            await tx.amostraItem.deleteMany({ where: { amostraId: id } });
            await tx.atendimento.updateMany({ where: { amostraId: id }, data: { amostraId: null } });
            return await tx.amostra.delete({ where: { id } });
        }, { timeout: 20000, maxWait: 10000 });
        if (amostra.gcalEventId) gcal.disparar(gcal.removerEvento, amostra.gcalEventId); // fora da transação
        return removida;
    },

    // Amostras com status LIBERADO e sem embarque (para embarcar)
    listarDisponiveis: async () => {
        return await prisma.amostra.findMany({
            where: {
                status: 'LIBERADO',
                embarqueId: null
            },
            include: {
                itens: { include: { produto: { select: { nome: true, codigo: true } } } },
                solicitadoPor: { select: { nome: true } },
                lead: { select: { nomeEstabelecimento: true, numero: true } },
                cliente: { select: { UUID: true, NomeFantasia: true, Nome: true } },
            },
            orderBy: { createdAt: 'asc' }
        });
    },
};

amostraService.STATUS_ABERTOS = STATUS_ABERTOS;
amostraService.diaEntrega = diaEntrega;
amostraService.urgencia = urgencia;
amostraService.somarDias = somarDias;
amostraService.ordenarPorUrgencia = ordenarPorUrgencia;

module.exports = amostraService;
