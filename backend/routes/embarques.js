const express = require('express');
const router = express.Router();
const { ordenarItensPorNome } = require('../utils/ordenarItens');
const prisma = require('../config/database'); // singleton compartilhado (pool único)
const verificarAuth = require('../middlewares/authMiddleware');
const conferenciaCarga = require('../services/conferenciaCargaService');
const amostraService = require('../services/amostraService');
const cargaSeparadaGuard = require('../services/cargaSeparadaGuard');
const gcal = require('../services/googleCalendarService');
const { camposNomeSaida, SELECT_NOTA_SAIDA, nfNumeroDoPedido } = require('../utils/nomeCliente'); // clienteRazao/clienteFantasia (12/2026)

const checkAcessoEmbarque = async (req, res, next) => {
    try {
        const vendedor = await prisma.vendedor.findUnique({
            where: { id: req.user.id },
            select: { permissoes: true }
        });
        const perms = typeof vendedor?.permissoes === 'string'
            ? JSON.parse(vendedor.permissoes)
            : (vendedor?.permissoes || {});
        if (perms.admin || perms.Pode_Acessar_Embarque) return next();
        return res.status(403).json({ error: 'Você não possui permissão para acessar Embarques/Expedição.' });
    } catch (e) {
        return res.status(403).json({ error: 'Erro ao verificar permissão de embarque.' });
    }
};

// ==========================================
// VERSIONAMENTO DA CARGA (best-effort)
// Toda alteração sobe a versão e grava no histórico (embarque_versao_log).
// Falha aqui NUNCA derruba a operação principal — a carga continua salvando igual sempre.
// ==========================================
const nomeUsuario = async (userId) => {
    if (!userId) return null;
    const u = await prisma.vendedor.findUnique({ where: { id: userId }, select: { nome: true } });
    return u?.nome || null;
};

// Sobe a versão do embarque e grava a entrada no histórico.
const registrarVersaoEmbarque = async (embarqueId, acao, alteracoes, userId) => {
    try {
        const nome = await nomeUsuario(userId);
        const atualizado = await prisma.embarque.update({
            where: { id: embarqueId },
            data: { versao: { increment: 1 } },
            select: { versao: true }
        });
        await prisma.embarqueVersaoLog.create({
            data: {
                embarqueId,
                versao: atualizado.versao,
                acao,
                alteracoes: alteracoes || {},
                alteradoPorId: userId || null,
                alteradoPorNome: nome
            }
        });
    } catch (e) {
        console.error(`[EmbarqueVersao] Falha ao registrar versão (${acao}) — operação principal NÃO afetada:`, e.message);
    }
};

// Grava entrada no histórico SEM subir a versão (criação = v1, impressão não muda a carga).
const registrarLogEmbarque = async (embarqueId, versao, acao, alteracoes, userId) => {
    try {
        const nome = await nomeUsuario(userId);
        await prisma.embarqueVersaoLog.create({
            data: {
                embarqueId,
                versao,
                acao,
                alteracoes: alteracoes || {},
                alteradoPorId: userId || null,
                alteradoPorNome: nome
            }
        });
    } catch (e) {
        console.error(`[EmbarqueVersao] Falha ao registrar log (${acao}) — operação principal NÃO afetada:`, e.message);
    }
};

// Coloca os pedidos na carga SÓ se nenhum ganhou devolução (nem foi entregue sem carga, no
// Delivery/balcão) desde a checagem de bloqueio.
// Tudo ou nada: um que falhe desfaz o lote (a transação do chamador faz rollback).
const MSG_PEDIDO_MUDOU = 'Um dos pedidos foi entregue, devolvido ou excluído enquanto você montava a carga. Atualize a tela e tente de novo.';
const atrelarPedidos = async (tx, embarqueId, pedidosIds) => {
    const ids = [...new Set(pedidosIds)];
    const r = await tx.pedido.updateMany({
        where: {
            id: { in: ids }, devolucaoFinalizada: false,
            // Entregue SEM carga voltaria a PENDENTE e sumiria do caixa de quem recebeu
            OR: [{ embarqueId: { not: null } }, { statusEntrega: 'PENDENTE' }]
        },
        data: {
            embarqueId,
            statusEntrega: 'PENDENTE', // Status de Partida do motorista
            // Item que ENTRA ou SAI de carga volta a "não conferido" — senão chegaria já verde na carga nova.
            ...conferenciaCarga.RESET_CONFERENCIA
        }
    });
    if (r.count !== ids.length) throw Object.assign(new Error(MSG_PEDIDO_MUDOU), { statusCode: 409 });
};

// ==========================================
// 1. LISTAGEM DE EMBARQUES
// ==========================================
router.get('/', verificarAuth, checkAcessoEmbarque, async (req, res) => {
    try {
        const { dataInicio, dataFim, responsavelId } = req.query;

        const where = {};

        if (dataInicio && dataFim) {
            where.dataSaida = {
                gte: new Date(dataInicio),
                lte: new Date(dataFim)
            };
        }

        if (responsavelId) {
            where.responsavelId = responsavelId;
        }

        const embarques = await prisma.embarque.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            include: {
                responsavel: { select: { id: true, nome: true } },
                _count: { select: { pedidos: true, amostras: true } }
            }
        });

        res.json(embarques);
    } catch (error) {
        console.error('Erro ao listar embarques:', error);
        res.status(500).json({ error: 'Erro ao processar a requisição.' });
    }
});

// ==========================================
// 2b. AMOSTRAS ABERTAS SEM CARGA (faixa "não esqueça" da tela de Cargas)
// SOLICITADA/PREPARACAO/LIBERADO e sem embarque, com urgência pela data de entrega.
// ==========================================
router.get('/amostras-abertas', verificarAuth, checkAcessoEmbarque, async (req, res) => {
    try {
        const { hoje, amostras } = await amostraService.listarAbertasSemCarga();
        res.json({
            hoje,
            total: amostras.length,
            vermelhas: amostras.filter(a => a.urgencia === 'vermelho').length,
            amostras,
        });
    } catch (error) {
        console.error('Erro ao listar amostras abertas sem carga:', error);
        res.status(500).json({ error: 'Erro ao buscar amostras abertas.' });
    }
});

// ==========================================
// 2a. LISTA DE AMOSTRAS LIBERADAS LIVRES
// ==========================================
router.get('/amostras-disponiveis', verificarAuth, checkAcessoEmbarque, async (req, res) => {
    try {
        const amostrasLivres = await prisma.amostra.findMany({
            where: {
                status: 'LIBERADO',
                embarqueId: null
            },
            include: {
                itens: { include: { produto: { select: { nome: true, codigo: true } } } },
                solicitadoPor: { select: { nome: true } },
                lead: { select: { nomeEstabelecimento: true, numero: true } },
                cliente: { select: { UUID: true, NomeFantasia: true, Nome: true, End_Cidade: true } },
            },
            orderBy: { createdAt: 'asc' }
        });
        // ADITIVO: clienteRazao/clienteFantasia (razão social principal + fantasia junto); resto idêntico.
        res.json(amostrasLivres.map(a => ({ ...a, ...camposNomeSaida(a.cliente, a.lead?.nomeEstabelecimento) })));
    } catch (error) {
        console.error('Erro ao listar amostras disponíveis:', error);
        res.status(500).json({ error: 'Erro ao buscar amostras livres.' });
    }
});

// ==========================================
// 2b. LISTA DE PEDIDOS "FATURADOS" LIVRES
// ==========================================
// Pedidos que estão no Kanban de Delivery são entregues por outro fluxo
// e não devem aparecer no agrupamento de embarque.
const idsPedidosNoDelivery = async () => {
    const noDelivery = await prisma.deliveryStatus.findMany({ select: { pedidoId: true } });
    return noDelivery.map(d => d.pedidoId);
};

// Regra de Ouro: FATURADOS, Especiais APROVADOS ou Bonificações APROVADAS, sem Embarque.
// Para especial/bonificação a aprovação é o equivalente do faturamento (regra do dono,
// 08/2026): 'ENVIAR' = pendente de aprovação (é o estado que mostra "Pendente de
// aprovação"/"Aprovar agora" na tela de Pedidos) e NÃO pode embarcar; a aprovação
// (aprovarEspecial/aprovarBonificacao no pedidoController) grava statusEnvio 'RECEBIDO'
// + situacaoCA 'FATURADO' — só então o pedido entra em carga.
// Pedido cancelado NUNCA pode aparecer aqui — cancelar não mexe em situacaoCA/statusEnvio,
// então sem este filtro ele continuava listado como se estivesse livre.
// devolucaoFinalizada/EXCLUIDO são cinto de segurança: devolução só existe depois da entrega
// (pedido preso na carga), então na prática nem chegariam nesta consulta.
// Helper compartilhado com o mapa de divisão de cargas (routes/embarquesMapa.js).
const wherePedidosLivresParaEmbarque = (idsNoDelivery = []) => ({
    embarqueId: null,
    cancelado: false,
    devolucaoFinalizada: false,
    statusEntrega: 'PENDENTE', // entregue sem carga (balcão) não volta a ficar disponível
    statusEnvio: { not: 'EXCLUIDO' },
    ...(idsNoDelivery.length > 0 ? { id: { notIn: idsNoDelivery } } : {}),
    OR: [
        { situacaoCA: 'FATURADO' },
        { especial: true, statusEnvio: 'RECEBIDO' },
        { bonificacao: true, statusEnvio: 'RECEBIDO' }
    ]
});

router.get('/pedidos-disponiveis', verificarAuth, checkAcessoEmbarque, async (req, res) => {
    try {
        const idsNoDelivery = await idsPedidosNoDelivery();

        const pedidosLivres = await prisma.pedido.findMany({
            where: wherePedidosLivresParaEmbarque(idsNoDelivery),
            orderBy: { dataVenda: 'asc' }, // Prioriza as entregas mais velhas
            include: {
                cliente: { select: { UUID: true, NomeFantasia: true, Nome: true, End_Cidade: true } },
                vendedor: { select: { nome: true } },
                itens: true
            }
        });

        // Local de entrega (flag desligada = nada acontece): "falta escolher" aparece TRAVADO na lista, não some dela
        await require('../services/localEntregaService').anexarSeLigado(pedidosLivres);

        res.json(pedidosLivres);
    } catch (error) {
        console.error('Erro ao listar pedidos disponíveis para embarque:', error);
        res.status(500).json({ error: 'Erro ao buscar pedidos livres.' });
    }
});

// ==========================================
// 3. DETALHAR UM EMBARQUE (Para Separação e Impressão)
// ==========================================
router.get('/:id', verificarAuth, checkAcessoEmbarque, async (req, res) => {
    try {
        const embarque = await prisma.embarque.findUnique({
            where: { id: req.params.id },
            include: {
                responsavel: { select: { nome: true } },
                pedidos: {
                    include: {
                        cliente: { select: { UUID: true, NomeFantasia: true, Nome: true, End_Cidade: true, End_Logradouro: true, End_Numero: true, End_Bairro: true } },
                        itens: {
                            include: { produto: { select: { nome: true, unidade: true } } }
                        },
                        // NF-e emitida pelo app (AUTORIZADA em produção) → vira `nfNumero` abaixo. (O `nfeNumero` escalar do CA já vem no include.)
                        notasFiscaisApp: SELECT_NOTA_SAIDA.notasFiscaisApp
                    },
                    orderBy: { cliente: { NomeFantasia: 'asc' } }
                },
                amostras: {
                    include: {
                        itens: { include: { produto: { select: { nome: true, codigo: true } } } },
                        solicitadoPor: { select: { nome: true } },
                        lead: { select: { nomeEstabelecimento: true, numero: true } },
                        cliente: { select: { NomeFantasia: true, Nome: true, End_Cidade: true } },
                    }
                },
                versoes: { orderBy: { criadoEm: 'desc' } }
            }
        });

        if (!embarque) return res.status(404).json({ error: 'Embarque não encontrado.' });

        // Buscar nomes por extenso das condições de pagamento via TabelaPreco
        // O Pedido salva opcaoCondicaoPagamento = opcaoCondicao da TabelaPreco (não idCondicao!)
        const todasCondicoes = await prisma.tabelaPreco.findMany({
            where: { ativo: true },
            select: { opcaoCondicao: true, tipoPagamento: true, nomeCondicao: true }
        });
        // Mapa por chave composta para distinguir condições com mesma opcaoCondicao (ex: À vista vs À vista - ZZ)
        const mapaCondicoes = {};
        const mapaCondicoesPorOpcao = {};
        for (const t of todasCondicoes) {
            const chave = `${t.tipoPagamento || ''}|${t.opcaoCondicao || ''}`;
            if (!mapaCondicoes[chave]) mapaCondicoes[chave] = t.nomeCondicao;
            if (!mapaCondicoesPorOpcao[t.opcaoCondicao]) mapaCondicoesPorOpcao[t.opcaoCondicao] = t.nomeCondicao;
        }

        // Injetar dado mastigado no array pra exibição
        embarque.pedidos = embarque.pedidos.map(p => {
            const chave = `${p.tipoPagamento || ''}|${p.opcaoCondicaoPagamento || ''}`;
            const { notasFiscaisApp, ...pedidoSemNotas } = p; // a lista bruta não vai na resposta; sai só o `nfNumero`
            return {
                ...pedidoSemNotas,
                nfNumero: nfNumeroDoPedido(p), // número da NF-e que sai impressa (app > cache do CA; especial ignora o cache) | null
                itens: ordenarItensPorNome(p.itens), // itens em ordem alfabética
                nomeCondicaoPagamento: p.nomeCondicaoPagamento || mapaCondicoes[chave] || mapaCondicoesPorOpcao[p.opcaoCondicaoPagamento] || p.opcaoCondicaoPagamento || p.tipoPagamento || '-'
            };
        });

        // ADITIVO nas amostras da carga: clienteRazao/clienteFantasia (razão social principal + fantasia junto).
        embarque.amostras = (embarque.amostras || []).map(a => ({ ...a, ...camposNomeSaida(a.cliente, a.lead?.nomeEstabelecimento) }));

        // Local de entrega (flag desligada = nada acontece; falha segue sem o campo)
        await require('../services/localEntregaService').anexarSeLigado(embarque.pedidos);

        // Informações acrescentadas até a entrega (campo ADITIVO nos pedidos da carga e no romaneio; falha segue com [])
        await require('../services/pedidoObservacaoService').anexarEmPedidos(embarque.pedidos, { contexto: 'embarque' });

        res.json(embarque);
    } catch (error) {
        console.error('Erro ao detalhar embarque:', error);
        res.status(500).json({ error: 'Erro ao processar a requisição.' });
    }
});

// ==========================================
// 3b. EDITAR UM EMBARQUE (dataSaida / responsavel)
// ==========================================
router.patch('/:id', verificarAuth, async (req, res) => {
    try {
        const vendedor = await prisma.vendedor.findUnique({
            where: { id: req.user.id },
            select: { permissoes: true }
        });
        const perms = typeof vendedor?.permissoes === 'string'
            ? JSON.parse(vendedor.permissoes)
            : (vendedor?.permissoes || {});
        if (!perms.admin && !perms.Pode_Editar_Embarque) {
            return res.status(403).json({ error: 'Você não possui permissão para editar embarques.' });
        }

        const { dataSaida, responsavelId } = req.body;
        if (!dataSaida && !responsavelId) {
            return res.status(400).json({ error: 'Informe dataSaida ou responsavelId para atualizar.' });
        }

        const data = {};
        if (dataSaida) data.dataSaida = new Date(`${dataSaida}T12:00:00-03:00`);
        if (responsavelId) data.responsavelId = responsavelId;

        // Estado anterior (para o histórico de versões — não interfere na atualização)
        const antes = await prisma.embarque.findUnique({
            where: { id: req.params.id },
            select: { dataSaida: true, responsavelId: true, responsavel: { select: { nome: true } } }
        });

        const embarque = await prisma.embarque.update({
            where: { id: req.params.id },
            data,
            include: { responsavel: { select: { id: true, nome: true } } }
        });

        // Versionamento: registra só o que de fato mudou (best-effort, não bloqueia a resposta)
        try {
            const alteracoes = {};
            const fmt = (d) => d ? new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—';
            if (dataSaida && antes && fmt(antes.dataSaida) !== fmt(embarque.dataSaida)) {
                alteracoes.dataSaida = { de: fmt(antes.dataSaida), para: fmt(embarque.dataSaida) };
            }
            if (responsavelId && antes && antes.responsavelId !== embarque.responsavelId) {
                alteracoes.motorista = { de: antes.responsavel?.nome || '—', para: embarque.responsavel?.nome || '—' };
            }
            if (Object.keys(alteracoes).length > 0) {
                await registrarVersaoEmbarque(req.params.id, 'EDITADA', alteracoes, req.user.id);
            }
        } catch (e) {
            console.error('[EmbarqueVersao] Erro no registro pós-edição (ignorado):', e.message);
        }

        res.json(embarque);
    } catch (error) {
        console.error('Erro ao editar embarque:', error);
        res.status(500).json({ error: 'Erro ao atualizar o embarque.' });
    }
});

// Trava única de quem pode entrar numa carga — usada ao criar o embarque e ao
// adicionar pedidos depois. Devolve a lista de bloqueados com o motivo em texto.
// O caso que acontece de verdade é o pedido CANCELADO; devolvido/excluído ficam
// aqui só como rede de segurança (devolução só nasce de pedido já preso na carga).
// opts.cargasPermitidas (Set de embarqueIds): usado pelo aplicar-divisao do mapa —
// pedido que já está numa das cargas DO PRÓPRIO ARRANJO não conta como "em outra carga".
async function bloqueadosParaEmbarque(pedidosIds, opts = {}) {
    const cargasPermitidas = opts.cargasPermitidas instanceof Set ? opts.cargasPermitidas : null;
    const candidatos = await prisma.pedido.findMany({
        where: { id: { in: pedidosIds } },
        select: {
            id: true, numero: true, embarqueId: true, situacaoCA: true, statusEnvio: true,
            especial: true, bonificacao: true, cancelado: true, devolucaoFinalizada: true,
            statusEntrega: true, clienteId: true, createdAt: true,
            cliente: { select: { NomeFantasia: true, Nome: true } }
        }
    });
    // Local de entrega: UMA leitura em lote para todos os candidatos (sem N+1). Flag desligada = nenhuma consulta nova.
    // `propagar:true`: se a leitura falhar, o erro sobe e o embarque é recusado (falha FECHADA) — não deixa passar "falta escolher".
    await require('../services/localEntregaService').anexarSeLigado(candidatos, { propagar: true });

    const bloqueados = [];
    for (const p of candidatos) {
        const etiqueta = `${p.bonificacao ? 'BN#' : p.especial ? 'ZZ#' : '#'}${p.numero || p.id.slice(0, 8)}`;
        const cliente = p.cliente?.NomeFantasia || p.cliente?.Nome || null;
        const nomesCliente = camposNomeSaida(p.cliente); // { clienteRazao, clienteFantasia } — acréscimo; `cliente` não muda
        const bloquear = (motivo) => bloqueados.push({ pedido: etiqueta, cliente, ...nomesCliente, motivo });
        if (p.cancelado) { bloquear('pedido cancelado'); continue; }
        if (p.devolucaoFinalizada) { bloquear('pedido já devolvido'); continue; }
        if (p.statusEnvio === 'EXCLUIDO') { bloquear('pedido excluído'); continue; }
        if (p.embarqueId && !(cargasPermitidas && cargasPermitidas.has(p.embarqueId))) { bloquear('já está em outra carga'); continue; }
        // Entregue SEM carga (balcão/Delivery): entrar numa carga voltaria o pedido a
        // PENDENTE e apagaria a entrega.
        if (!p.embarqueId && p.statusEntrega && p.statusEntrega !== 'PENDENTE') { bloquear('pedido já entregue'); continue; }
        // Cliente com outra loja e o local de entrega ainda não escolhido: não entra em carga. FICA ANTES do `continue`
        // do FATURADO logo abaixo — senão o pedido faturado (o caso comum) passaria direto.
        if (p.localEntrega && p.localEntrega.faltaEscolher) { bloquear('falta escolher o local de entrega'); continue; }
        if (p.situacaoCA === 'FATURADO') continue;                     // OK: faturado
        if (p.especial && p.statusEnvio === 'RECEBIDO') continue;      // OK: especial aprovado
        if (p.bonificacao && p.statusEnvio === 'RECEBIDO') continue;   // OK: bonificação aprovada
        // Aprovação é o "faturamento" do especial/bonificação — pendente NÃO embarca.
        if (p.especial && p.statusEnvio === 'ENVIAR') { bloquear('especial pendente de aprovação'); continue; }
        if (p.bonificacao && p.statusEnvio === 'ENVIAR') { bloquear('bonificação pendente de aprovação'); continue; }
        bloquear('não está faturado nem aprovado para envio');
    }
    return bloqueados;
}

// ==========================================
// 4. CRIAR UM EMBARQUE
// ==========================================
router.post('/', verificarAuth, checkAcessoEmbarque, async (req, res) => {
    try {
        const { dataSaida, responsavelId, pedidosIds } = req.body;

        if (!dataSaida || !responsavelId) {
            return res.status(400).json({ error: 'Data de saída e Usuário Responsável são obrigatórios.' });
        }

        // Mesma trava do "adicionar pedidos": cancelado/devolvido não entra em carga
        if (pedidosIds && pedidosIds.length > 0) {
            const bloqueados = await bloqueadosParaEmbarque(pedidosIds);
            if (bloqueados.length > 0) {
                return res.status(400).json({
                    error: `Não dá para embarcar: ${bloqueados.map(b => `${b.pedido} (${b.motivo})`).join(', ')}.`,
                    bloqueados
                });
            }
        }

        // Criar o embarque e opcionalmente atrelar pedidos iniciais (se vierem), juntos
        const embarque = await prisma.$transaction(async (tx) => {
            const criado = await tx.embarque.create({
                data: {
                    dataSaida: new Date(`${dataSaida}T12:00:00-03:00`),
                    responsavelId
                },
                include: { responsavel: { select: { nome: true } } }
            });
            if (pedidosIds && pedidosIds.length > 0) await atrelarPedidos(tx, criado.id, pedidosIds);
            return criado;
        }, { timeout: 20000, maxWait: 10000 });

        // Histórico: nasce como versão 1 (best-effort)
        await registrarLogEmbarque(embarque.id, 1, 'CRIADA', {
            motorista: embarque.responsavel?.nome || null,
            pedidos: pedidosIds?.length || 0
        }, req.user.id);

        res.status(201).json(embarque);
    } catch (error) {
        if (error.statusCode === 409) return res.status(409).json({ error: error.message });
        console.error('Erro ao criar embarque:', error);
        res.status(500).json({ error: 'Erro ao processar a criação do embarque.' });
    }
});

// ==========================================
// 5. INSERIR PEDIDOS NUM EMBARQUE EXISTENTE
// ==========================================
router.post('/:id/pedidos', verificarAuth, checkAcessoEmbarque, async (req, res) => {
    try {
        const { pedidosIds } = req.body; // Array de UUIDs de Pedidos
        const embarqueId = req.params.id;

        if (!pedidosIds || !pedidosIds.length) {
            return res.status(400).json({ error: 'Forneça a lista de pedidos a incluir.' });
        }

        // Trava: carga com separação CONCLUÍDA na câmara fria não recebe mais pedido (cria-se uma carga nova).
        // Separação só iniciada não trava. Recusa o lote inteiro, sem aplicar nada.
        const separada = await cargaSeparadaGuard.cargaJaSeparada(embarqueId);
        if (separada) return res.status(409).json(cargaSeparadaGuard.corpoErro(separada));

        // Trava: Validar se os pedidos realmente estão livres e aptos para embarque
        // (cancelado e devolvido ficam de fora — a mercadoria não vai sair)
        const pedidosBloqueados = await bloqueadosParaEmbarque(pedidosIds);

        if (pedidosBloqueados.length > 0) {
            return res.status(400).json({
                error: `Não dá para embarcar: ${pedidosBloqueados.map(b => `${b.pedido} (${b.motivo})`).join(', ')}.`,
                bloqueados: pedidosBloqueados
            });
        }

        // Atrelar no prisma
        await prisma.$transaction(
            (tx) => atrelarPedidos(tx, embarqueId, pedidosIds),
            { timeout: 20000, maxWait: 10000 }
        );

        // Versionamento (best-effort): registra quais pedidos entraram
        try {
            const adicionados = await prisma.pedido.findMany({
                where: { id: { in: pedidosIds } },
                select: { numero: true, especial: true, bonificacao: true, cliente: { select: { NomeFantasia: true, Nome: true } } }
            });
            await registrarVersaoEmbarque(embarqueId, 'PEDIDOS_ADICIONADOS', {
                pedidos: adicionados.map(p => ({
                    numero: `${p.bonificacao ? 'BN#' : p.especial ? 'ZZ#' : ''}${p.numero}`,
                    cliente: p.cliente?.NomeFantasia || p.cliente?.Nome || null
                }))
            }, req.user.id);
        } catch (e) {
            console.error('[EmbarqueVersao] Erro no registro pós-inclusão de pedidos (ignorado):', e.message);
        }

        res.json({ message: `${pedidosIds.length} pedidos atrelados com sucesso ao Embarque.` });
    } catch (error) {
        if (error.statusCode === 409) return res.status(409).json({ error: error.message });
        console.error('Erro ao adicionar pedidos na carga:', error);
        res.status(500).json({ error: 'Falha crítica ao atrelar cargas.' });
    }
});

// ==========================================
// 6. REMOVER PEDIDO DA CARGA (DESPACHO)
// ==========================================
router.delete('/:id/pedidos/:pedidoId', verificarAuth, checkAcessoEmbarque, async (req, res) => {
    try {
        const { id, pedidoId } = req.params;

        // Regra de Ouro: Só sai do embarque se estiver PENDENTE. Se o motorista já visitou/devolveu, FICA BLOQUEADO pra sempre na carga.
        const pedido = await prisma.pedido.findUnique({
            where: { id: pedidoId },
            select: { statusEntrega: true, embarqueId: true, numero: true, especial: true, bonificacao: true, cliente: { select: { NomeFantasia: true, Nome: true } } }
        });

        if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.' });
        if (pedido.embarqueId !== id) return res.status(400).json({ error: 'Pedido não pertence a este embarque.' });

        if (pedido.statusEntrega !== 'PENDENTE') {
            return res.status(403).json({
                error: `Descarregamento Recusado: Este pedido (Status: ${pedido.statusEntrega}) já foi roteirizado ou concluído/devolvido pelo Motorista na rua e não pode mais sair deste romaneio de prestação de contas.`
            });
        }

        // Remove do Embarque
        await prisma.pedido.update({
            where: { id: pedidoId },
            data: {
                embarqueId: null,
                // Item que ENTRA ou SAI de carga volta a "não conferido" — senão chegaria já verde na carga nova.
                ...conferenciaCarga.RESET_CONFERENCIA
            }
        });

        // Versionamento (best-effort)
        await registrarVersaoEmbarque(id, 'PEDIDO_REMOVIDO', {
            pedidos: [{
                numero: `${pedido.bonificacao ? 'BN#' : pedido.especial ? 'ZZ#' : ''}${pedido.numero}`,
                cliente: pedido.cliente?.NomeFantasia || pedido.cliente?.Nome || null
            }]
        }, req.user.id);

        res.status(204).send();
    } catch (error) {
        console.error('Erro ao remover pedido:', error);
        res.status(500).json({ error: 'Erro ao desvincular pedido.' });
    }
});

// ==========================================
// 7. INSERIR AMOSTRAS NUM EMBARQUE
// ==========================================
router.post('/:id/amostras', verificarAuth, checkAcessoEmbarque, async (req, res) => {
    try {
        const { amostrasIds, liberar } = req.body;
        const embarqueId = req.params.id;

        if (!amostrasIds || !amostrasIds.length) {
            return res.status(400).json({ error: 'Forneça a lista de amostras a incluir.' });
        }

        const liberarJunto = liberar === true;
        let idsLiberadasAgora = [];

        if (liberarJunto) {
            // Liberar + embarcar: aceita SOLICITADA/PREPARACAO/LIBERADO sem carga.
            // Um único updateMany guardado por status/embarqueId (atômico): se algo mudou no meio, 409 e nada fica pela metade.
            const ids = [...new Set(amostrasIds)];
            const antes = await prisma.amostra.findMany({
                where: { id: { in: ids }, embarqueId: null, status: { in: amostraService.STATUS_ABERTOS } },
                select: { id: true, status: true }
            });
            if (antes.length !== ids.length) {
                return res.status(409).json({ error: 'Uma ou mais amostras mudaram (já embarcadas, entregues ou canceladas). Atualize a tela.' });
            }
            idsLiberadasAgora = antes.filter(a => a.status !== 'LIBERADO').map(a => a.id);
            // Tudo-ou-nada: se a contagem não bater (alguém mexeu no meio), a transação
            // inteira desfaz — nenhuma amostra fica liberada/embarcada pela metade.
            const MUDARAM = 'AMOSTRAS_MUDARAM';
            try {
                await prisma.$transaction(async (tx) => {
                    const r = await tx.amostra.updateMany({
                        where: { id: { in: ids }, embarqueId: null, status: { in: amostraService.STATUS_ABERTOS } },
                        // Item que ENTRA ou SAI de carga volta a "não conferido" — senão chegaria já verde na carga nova.
                        data: { embarqueId, status: 'LIBERADO', ...conferenciaCarga.RESET_CONFERENCIA }
                    });
                    if (r.count !== ids.length) throw new Error(MUDARAM);
                }, { timeout: 20000, maxWait: 10000 });
            } catch (e) {
                if (e.message === MUDARAM) {
                    return res.status(409).json({ error: 'Uma ou mais amostras mudaram (já embarcadas, entregues ou canceladas). Atualize a tela.' });
                }
                throw e;
            }
        } else {
            // Validar: só LIBERADO e sem embarque
            const bloqueadas = await prisma.amostra.findMany({
                where: {
                    id: { in: amostrasIds },
                    OR: [
                        { embarqueId: { not: null } },
                        { status: { not: 'LIBERADO' } }
                    ]
                }
            });

            if (bloqueadas.length > 0) {
                return res.status(400).json({
                    error: 'Uma ou mais amostras não estão LIBERADAS ou já pertencem a outro embarque.',
                    bloqueadas: bloqueadas.map(a => a.numero || a.id)
                });
            }

            await prisma.amostra.updateMany({
                where: { id: { in: amostrasIds } },
                // // Item que ENTRA ou SAI de carga volta a "não conferido" — senão chegaria já verde na carga nova.
                data: { embarqueId, ...conferenciaCarga.RESET_CONFERENCIA }
            });
        }

        // Agenda Produção (best-effort, fora de transação) para as que mudaram de status
        for (const aid of idsLiberadasAgora) gcal.disparar(gcal.sincronizarAmostra, aid);

        // Versionamento (best-effort)
        try {
            const adicionadas = await prisma.amostra.findMany({
                where: { id: { in: amostrasIds } },
                select: { id: true, numero: true, cliente: { select: { NomeFantasia: true, Nome: true } }, lead: { select: { nomeEstabelecimento: true } } }
            });
            await registrarVersaoEmbarque(embarqueId, 'AMOSTRAS_ADICIONADAS', {
                amostras: adicionadas.map(a => ({
                    numero: `AM#${a.numero}`,
                    destinatario: a.cliente?.NomeFantasia || a.cliente?.Nome || a.lead?.nomeEstabelecimento || null,
                    ...(idsLiberadasAgora.includes(a.id) ? { liberadaAgora: true } : {})
                }))
            }, req.user.id);
        } catch (e) {
            console.error('[EmbarqueVersao] Erro no registro pós-inclusão de amostras (ignorado):', e.message);
        }

        res.json({ message: `${amostrasIds.length} amostras atreladas ao embarque.`, liberadas: idsLiberadasAgora.length });
    } catch (error) {
        console.error('Erro ao adicionar amostras na carga:', error);
        res.status(500).json({ error: 'Erro ao atrelar amostras.' });
    }
});

// ==========================================
// 8. REMOVER AMOSTRA DA CARGA
// ==========================================
router.delete('/:id/amostras/:amostraId', verificarAuth, checkAcessoEmbarque, async (req, res) => {
    try {
        const { id, amostraId } = req.params;

        const amostra = await prisma.amostra.findUnique({
            where: { id: amostraId },
            select: { embarqueId: true, numero: true, cliente: { select: { NomeFantasia: true, Nome: true } }, lead: { select: { nomeEstabelecimento: true } } }
        });

        if (!amostra) return res.status(404).json({ error: 'Amostra não encontrada.' });
        if (amostra.embarqueId !== id) return res.status(400).json({ error: 'Amostra não pertence a este embarque.' });

        await prisma.amostra.update({
            where: { id: amostraId },
            // // Item que ENTRA ou SAI de carga volta a "não conferido" — senão chegaria já verde na carga nova.
            data: { embarqueId: null, ...conferenciaCarga.RESET_CONFERENCIA }
        });

        // Versionamento (best-effort)
        await registrarVersaoEmbarque(id, 'AMOSTRA_REMOVIDA', {
            amostras: [{
                numero: `AM#${amostra.numero}`,
                destinatario: amostra.cliente?.NomeFantasia || amostra.cliente?.Nome || amostra.lead?.nomeEstabelecimento || null
            }]
        }, req.user.id);

        res.status(204).send();
    } catch (error) {
        console.error('Erro ao remover amostra:', error);
        res.status(500).json({ error: 'Erro ao desvincular amostra.' });
    }
});

// ==========================================
// 9. REGISTRAR IMPRESSÃO DA FOLHA
// Carimba qual versão foi impressa (para o aviso "reimprimir" e a conferência do motorista).
// NÃO sobe a versão — imprimir não muda a carga.
// ==========================================
router.post('/:id/impressao', verificarAuth, checkAcessoEmbarque, async (req, res) => {
    try {
        const atual = await prisma.embarque.findUnique({
            where: { id: req.params.id },
            select: { versao: true }
        });
        if (!atual) return res.status(404).json({ error: 'Embarque não encontrado.' });

        const embarque = await prisma.embarque.update({
            where: { id: req.params.id },
            data: { ultimaImpressaoVersao: atual.versao, ultimaImpressaoEm: new Date() },
            select: { versao: true, ultimaImpressaoVersao: true, ultimaImpressaoEm: true }
        });

        await registrarLogEmbarque(req.params.id, atual.versao, 'IMPRESSA', {}, req.user.id);

        res.json(embarque);
    } catch (error) {
        console.error('Erro ao registrar impressão do embarque:', error);
        res.status(500).json({ error: 'Erro ao registrar a impressão.' });
    }
});


// ==========================================
// 10. CONFERÊNCIA DE CARGA POR BIPAGEM (doca, 08/2026)
// A pessoa bipa a DANFE (chave 44 dígitos) ou o recibo (ZZ#/BN#/AM#) ao colocar o
// volume no caminhão. A conferência é PERSISTIDA — duas pessoas podem bipar a mesma
// carga ao mesmo tempo e o contador é sempre recontado no servidor.
//
// ⚠️ REGRA DURA: SEMPRE HTTP 200 no caminho normal, INCLUSIVE nas recusas
// (JA_CONFERIDA, FORA_DA_CARGA, EM_OUTRA_CARGA, DESCONHECIDO, INVALIDO, PEDE_PREFIXO).
// 4xx cai no interceptor genérico do axios e vira um toast vermelho sem informação —
// a doca precisa da mensagem PRECISA (mesmo motivo de canhotoService.bipar).
//
// Conferir NÃO sobe a `versao` do embarque (precedente: POST /:id/impressao) — conferir
// não muda a carga, então não pede reimpressão da folha. Adicionar um item por bipe usa
// o POST /:id/pedidos de sempre, que já sobe a versão.
// ==========================================
router.post('/:id/conferir', verificarAuth, checkAcessoEmbarque, async (req, res) => {
    try {
        const { texto, origem } = req.body || {};
        const embarque = await prisma.embarque.findUnique({ where: { id: req.params.id }, select: { id: true } });
        if (!embarque) return res.status(404).json({ error: 'Embarque não encontrado.' });

        const nome = req.user.nome || await nomeUsuario(req.user.id);
        const r = await conferenciaCarga.biparNaCarga({
            embarqueId: req.params.id,
            texto,
            usuario: { id: req.user.id, nome },
            origem
        });
        res.json(r); // 200 SEMPRE — ver comentário acima
    } catch (error) {
        console.error('Erro ao conferir item da carga:', error);
        res.status(500).json({ error: 'Erro ao registrar a conferência.' });
    }
});

// Situação atual da conferência (abrir a tela / dois aparelhos bipando).
router.get('/:id/conferencia', verificarAuth, checkAcessoEmbarque, async (req, res) => {
    try {
        const embarque = await prisma.embarque.findUnique({
            where: { id: req.params.id },
            select: {
                id: true, numero: true, dataSaida: true, versao: true,
                conferenciaConcluidaEm: true, conferenciaConcluidaPorNome: true, conferenciaFaltantes: true,
                responsavel: { select: { nome: true } }
            }
        });
        if (!embarque) return res.status(404).json({ error: 'Embarque não encontrado.' });

        const [itens, contagem] = await Promise.all([
            conferenciaCarga.itensDaCarga(req.params.id),
            conferenciaCarga.contarCarga(req.params.id)
        ]);
        res.json({
            embarque: {
                id: embarque.id,
                numero: embarque.numero,
                dataSaida: embarque.dataSaida,
                versao: embarque.versao,
                motorista: embarque.responsavel?.nome || null,
                concluidaEm: embarque.conferenciaConcluidaEm,
                concluidaPorNome: embarque.conferenciaConcluidaPorNome,
                faltantesNoFecho: embarque.conferenciaFaltantes
            },
            itens,
            ...contagem
        });
    } catch (error) {
        console.error('Erro ao carregar conferência da carga:', error);
        res.status(500).json({ error: 'Erro ao carregar a conferência.' });
    }
});

// Desmarcar um item conferido (bipou errado / tirou o volume do caminhão). Não sobe versão.
router.delete('/:id/conferir/:tipo/:itemId', verificarAuth, checkAcessoEmbarque, async (req, res) => {
    try {
        const { id, tipo, itemId } = req.params;
        if (!['pedido', 'amostra'].includes(tipo)) {
            return res.status(400).json({ error: 'Tipo inválido (use pedido ou amostra).' });
        }
        const r = await conferenciaCarga.desmarcar({ embarqueId: id, tipo, itemId });
        res.json(r); // 200 SEMPRE — inclusive NAO_ENCONTRADO
    } catch (error) {
        console.error('Erro ao desmarcar conferência:', error);
        res.status(500).json({ error: 'Erro ao desfazer a conferência.' });
    }
});

// Concluir a conferência. Com item faltando, exige confirmação explícita — e o que
// faltou fica GRAVADO no cabeçalho da carga (é a prova de que saiu incompleta).
router.post('/:id/conferencia/concluir', verificarAuth, checkAcessoEmbarque, async (req, res) => {
    try {
        const { confirmarFaltantes } = req.body || {};
        const embarque = await prisma.embarque.findUnique({
            where: { id: req.params.id },
            select: { id: true, versao: true }
        });
        if (!embarque) return res.status(404).json({ error: 'Embarque não encontrado.' });

        const contagem = await conferenciaCarga.contarCarga(req.params.id);
        if (contagem.faltam > 0 && !confirmarFaltantes) {
            const faltantes = await conferenciaCarga.faltantesDaCarga(req.params.id);
            return res.json({
                ok: false,
                resultado: 'FALTAM',
                mensagem: `Ainda ${contagem.faltam === 1 ? 'falta 1 item' : `faltam ${contagem.faltam} itens`} para bipar.`,
                faltantes,
                ...contagem
            }); // 200 SEMPRE
        }

        const nome = req.user.nome || await nomeUsuario(req.user.id);
        const faltantes = contagem.faltam > 0 ? await conferenciaCarga.faltantesDaCarga(req.params.id) : [];
        const atualizado = await prisma.embarque.update({
            where: { id: req.params.id },
            data: {
                conferenciaConcluidaEm: new Date(),
                conferenciaConcluidaPorId: req.user.id,
                conferenciaConcluidaPorNome: nome,
                conferenciaFaltantes: contagem.faltam
            },
            select: { conferenciaConcluidaEm: true, conferenciaConcluidaPorNome: true, conferenciaFaltantes: true }
        });

        // Histórico SEM subir a versão (best-effort — nunca derruba a conclusão).
        await registrarLogEmbarque(req.params.id, embarque.versao, 'CONFERENCIA_CONCLUIDA', {
            conferidas: contagem.conferidas,
            faltantes: faltantes.map(f => f.etiqueta)
        }, req.user.id);

        res.json({
            ok: true,
            resultado: 'CONCLUIDA',
            mensagem: contagem.faltam > 0
                ? `Conferência concluída com ${contagem.faltam} item(ns) faltando.`
                : 'Conferência concluída — carga completa.',
            concluidaEm: atualizado.conferenciaConcluidaEm,
            concluidaPorNome: atualizado.conferenciaConcluidaPorNome,
            faltantes,
            ...contagem
        });
    } catch (error) {
        console.error('Erro ao concluir conferência da carga:', error);
        res.status(500).json({ error: 'Erro ao concluir a conferência.' });
    }
});

module.exports = router;

// Helpers compartilhados com o mapa de divisão de cargas (routes/embarquesMapa.js).
// Exportados como propriedades do router para não duplicar regra de negócio.
module.exports.checkAcessoEmbarque = checkAcessoEmbarque;
module.exports.idsPedidosNoDelivery = idsPedidosNoDelivery;
module.exports.wherePedidosLivresParaEmbarque = wherePedidosLivresParaEmbarque;
module.exports.bloqueadosParaEmbarque = bloqueadosParaEmbarque;
module.exports.registrarVersaoEmbarque = registrarVersaoEmbarque;
module.exports.registrarLogEmbarque = registrarLogEmbarque;
