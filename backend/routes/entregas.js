const express = require('express');
const router = express.Router();
const { ordenarItensPorNome } = require('../utils/ordenarItens');
const prisma = require('../config/database'); // singleton compartilhado (pool único)
const verificarAuth = require('../middlewares/authMiddleware');
const { acharRegrasCondicao } = require('../services/condicaoRecebimentoService');
const {
    baixaDeEntregaViva, MSG_TITULO_JA_BAIXADO, ehResponsavelPelaCobranca
} = require('../services/recebimentoEntregaService');
const {
    lerResponsavel, validarPessoasResponsaveis, validarPagamentosDaEntrega
} = require('../services/pagamentoEntregaService');
const entregaDiretaService = require('../services/entregaDiretaService');
const localEntregaService = require('../services/localEntregaService');
const { pontoDaEntrega } = require('../utils/enderecoEntrega');
const { INCLUDE_ENTREGA_DIRETA, camposDoSelo, whereEntregasDoCaixa } = require('../utils/entregasDoCaixa');

// Coordenada aproveitável de verdade. O app do motorista manda marcadores quando não
// consegue posição ("FalhaSinal" no erro do GPS, "0,0" no desktop sem módulo) — gravar isso
// como ponto de cliente/lead colocaria o cadastro no meio do Atlântico.
const pontoUsavel = (s) => {
    if (!s) return null;
    const [lat, lng] = String(s).split(',').map(x => parseFloat(String(x).trim()));
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001) return null; // "0,0"
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return `${lat},${lng}`;
};

const getPerms = async (userId) => {
    const vendedor = await prisma.vendedor.findUnique({
        where: { id: userId },
        select: { permissoes: true }
    });
    return typeof vendedor?.permissoes === 'string'
        ? JSON.parse(vendedor.permissoes)
        : (vendedor?.permissoes || {});
};

// Campos do cliente que a ficha (ClientePopup) usa — UUID é obrigatório: sem ele
// o histórico não carrega e a validação do ponto GPS não ignora o próprio cliente
const CLIENTE_FICHA_SELECT = {
    UUID: true, NomeFantasia: true, Nome: true, Documento: true, Tipo_Pessoa: true,
    Telefone: true, Telefone_Celular: true, Email: true,
    End_Logradouro: true, End_Numero: true, End_Complemento: true, End_Bairro: true,
    End_Cidade: true, End_Estado: true, End_CEP: true, Ponto_GPS: true,
    Dia_de_venda: true, Dia_de_entrega: true, Condicao_de_pagamento: true,
    Observacoes_Gerais: true, Situacao_serasa: true,
    // Selo de WhatsApp na linha da lista (Entregas e Entregues, pedido e amostra):
    // o motorista vê, sem abrir a ficha, se o cliente TEM NÚMERO no cadastro e se
    // JÁ SAIU MENSAGEM nossa para ele.
    //
    // ATENÇÃO ao mexer aqui: `selo` NÃO é conferência de número. O sistema nunca
    // verifica se o número é do cliente — `EM_USO` só quer dizer "saiu mensagem
    // daqui nos últimos 180 dias" e `COM_PROBLEMA`, "o WhatsApp recusou o número".
    // Não escreva "validado"/"verificado" para este campo, em código nem em manual:
    // a tela passa a prometer à equipe uma garantia que não existe.
    //
    // SÓ `selo`: a lista não desenha estado "dispensado", então `dispensaMotivo` e
    // `dispensaEm` seriam payload morto em toda linha de entrega.
    // Só adição — uma edição aqui cobre os quatro usos deste SELECT.
    // Amostra de LEAD monta um `cliente` sintético mais abaixo (sem UUID e sem
    // este campo): quem consome precisa tolerar `whatsappStatus` ausente.
    whatsappStatus: { select: { selo: true } }
};

// Middleware interno: Permissão Entregador (ou quem pode ver todas entregas)
const checkAcessoEntregador = async (req, res, next) => {
    try {
        const perms = await getPerms(req.user.id);
        if (perms.admin || perms.Pode_Executar_Entregas || perms.Pode_Ver_Todas_Entregas) {
            req._perms = perms; // Salva para uso no handler
            return next();
        }
        return res.status(403).json({ error: 'Você não tem permissão de Motorista/Entregador.' });
    } catch (e) {
        return res.status(403).json({ error: 'Erro ao verificar permissão.' });
    }
};

// Middleware interno: Permissão Auditoria/Escritório
const checkAuditor = async (req, res, next) => {
    try {
        const perms = await getPerms(req.user.id);
        if (perms.admin || perms.Pode_Ver_Todas_Entregas || perms.Pode_Ajustar_Entregas) return next();
        return res.status(403).json({ error: 'Acesso negado. Requer privilégio de Auditoria Logística.' });
    } catch (e) {
        return res.status(403).json({ error: 'Erro ao verificar permissão.' });
    }
};

// Middleware interno: Permissão Correção Financeira
const checkAjustador = async (req, res, next) => {
    try {
        const perms = await getPerms(req.user.id);
        if (entregaDiretaService.podeEstornarPelaAuditoria(perms)) return next();
        return res.status(403).json({ error: 'Acesso negado. Ação restritiva ao Financeiro.' });
    } catch (e) {
        return res.status(403).json({ error: 'Erro ao verificar permissão.' });
    }
};

// ==========================================
// 0. MOTORISTA: CONFERIR FOLHA IMPRESSA (QR da folha × versão atual da carga)
// O app do motorista lê o QR do romaneio (HARDT-CARGA|id|numero|versao) e chama aqui
// para saber se aquela impressão ainda corresponde à carga atual.
// ==========================================
router.post('/conferir-folha', verificarAuth, checkAcessoEntregador, async (req, res) => {
    try {
        const { embarqueId, versaoFolha } = req.body;
        const vFolha = parseInt(versaoFolha, 10);

        if (!embarqueId || !Number.isFinite(vFolha) || vFolha < 1) {
            return res.status(400).json({ error: 'QR inválido: não foi possível ler a carga/versão da folha.' });
        }

        const embarque = await prisma.embarque.findUnique({
            where: { id: embarqueId },
            include: {
                responsavel: { select: { id: true, nome: true } },
                _count: { select: { pedidos: true, amostras: true } }
            }
        });

        if (!embarque) {
            return res.status(404).json({ error: 'Carga não encontrada. Esta folha pode ser de uma carga excluída.' });
        }

        const minha = embarque.responsavelId === req.user.id;
        const atualizada = vFolha >= embarque.versao;

        // O que mudou depois da versão impressa (impressões não contam como mudança)
        let mudancas = [];
        if (!atualizada) {
            mudancas = await prisma.embarqueVersaoLog.findMany({
                where: {
                    embarqueId,
                    versao: { gt: vFolha },
                    acao: { not: 'IMPRESSA' }
                },
                orderBy: { criadoEm: 'asc' },
                select: { versao: true, acao: true, alteracoes: true, alteradoPorNome: true, criadoEm: true }
            });
        }

        res.json({
            numero: embarque.numero,
            dataSaida: embarque.dataSaida,
            motorista: embarque.responsavel?.nome || null,
            minha,
            versaoFolha: vFolha,
            versaoAtual: embarque.versao,
            atualizada,
            mudancas,
            totais: { pedidos: embarque._count.pedidos, amostras: embarque._count.amostras }
        });
    } catch (error) {
        console.error('Erro ao conferir folha do embarque:', error);
        res.status(500).json({ error: 'Erro ao conferir a folha. Tente novamente.' });
    }
});

// ==========================================
// 1. MOTORISTA: MINHAS ATIVAS (PENDENTES)
// ==========================================
router.get('/pendentes', verificarAuth, checkAcessoEntregador, async (req, res) => {
    try {
        const perms = req._perms || {};
        const verTodas = perms.admin || perms.Pode_Ver_Todas_Entregas;

        // O motorista deve ver apenas cargas agendadas até a data de hoje.
        // Cargas para datas futuras (ex: amanhã) só deverão aparecer à meia-noite do dia da carga.
        const hojeStr = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
        const maxDataSaida = new Date(`${hojeStr}T23:59:59.999-03:00`);

        const where = { statusEntrega: 'PENDENTE' };
        const embarqueFiltro = { dataSaida: { lte: maxDataSaida } };

        if (!verTodas) {
            embarqueFiltro.responsavelId = req.user.id;
        } else if (req.query.responsavelId) {
            // Admin filtrando por um motorista específico
            embarqueFiltro.responsavelId = req.query.responsavelId;
        }
        where.embarque = embarqueFiltro;

        const entregas = await prisma.pedido.findMany({
            where,
            include: {
                cliente: { select: CLIENTE_FICHA_SELECT },
                embarque: { select: { numero: true, responsavel: { select: { id: true, nome: true } } } },
                vendedor: { select: { id: true, nome: true } },
                usuarioLancamento: { select: { id: true, nome: true } },
                itens: { include: { produto: { select: { id: true, nome: true, unidade: true } } } }
            },
            orderBy: [{ prioridadeEntrega: { sort: 'asc', nulls: 'last' } }, { cliente: { NomeFantasia: 'asc' } }]
        });
        entregas.forEach(e => { e.itens = ordenarItensPorNome(e.itens); }); // itens em ordem alfabética

        // Enriquece com o nome legível da condição de pagamento (join manual sem FK)
        // O pedido salva opcaoCondicaoPagamento = opcaoCondicao da TabelaPreco (não idCondicao!)
        const condicoesCodigos = [...new Set(entregas.map(e => e.opcaoCondicaoPagamento).filter(Boolean))];
        const nomesCondicoes = [...new Set(entregas.map(e => e.nomeCondicaoPagamento).filter(Boolean))];
        let mapaCondicoes = {};
        let mapaCondicoesPorOpcao = {};
        let mapaCondicoesPorNome = {};
        if (condicoesCodigos.length > 0 || nomesCondicoes.length > 0) {
            const whereOr = [];
            if (condicoesCodigos.length > 0) whereOr.push({ opcaoCondicao: { in: condicoesCodigos } });
            if (nomesCondicoes.length > 0) whereOr.push({ nomeCondicao: { in: nomesCondicoes } });
            const tabelas = await prisma.tabelaPreco.findMany({
                where: { OR: whereOr },
                select: { opcaoCondicao: true, tipoPagamento: true, nomeCondicao: true, idCondicao: true }
            });
            for (const t of tabelas) {
                const chave = `${t.tipoPagamento || ''}|${t.opcaoCondicao || ''}`;
                if (!mapaCondicoes[chave]) mapaCondicoes[chave] = { nome: t.nomeCondicao, idCondicao: t.idCondicao };
                if (t.opcaoCondicao && !mapaCondicoesPorOpcao[t.opcaoCondicao]) mapaCondicoesPorOpcao[t.opcaoCondicao] = { nome: t.nomeCondicao, idCondicao: t.idCondicao };
                if (!mapaCondicoesPorNome[t.nomeCondicao]) mapaCondicoesPorNome[t.nomeCondicao] = { nome: t.nomeCondicao, idCondicao: t.idCondicao };
            }
        }

        const pedidosEnriquecidos = entregas.map(e => {
            // Priorizar match por nomeCondicaoPagamento (exato) sobre tipoPagamento|opcaoCondicao (ambíguo p/ boletos)
            const chave = `${e.tipoPagamento || ''}|${e.opcaoCondicaoPagamento || ''}`;
            const info = mapaCondicoesPorNome[e.nomeCondicaoPagamento] || mapaCondicoes[chave] || mapaCondicoesPorOpcao[e.opcaoCondicaoPagamento];
            return {
                ...e,
                _tipoEntrega: 'pedido',
                nomeCondicaoPagamento: e.nomeCondicaoPagamento || info?.nome || e.opcaoCondicaoPagamento || null,
                idCondicaoResolvido: info?.idCondicao || null
            };
        });

        // Amostras pendentes no embarque
        const whereAmostra = { status: 'LIBERADO' };
        whereAmostra.embarque = { ...embarqueFiltro };

        const amostrasPendentes = await prisma.amostra.findMany({
            where: whereAmostra,
            include: {
                cliente: { select: CLIENTE_FICHA_SELECT },
                lead: { select: { nomeEstabelecimento: true, pontoGps: true } },
                embarque: { select: { numero: true, responsavel: { select: { id: true, nome: true } } } },
                solicitadoPor: { select: { id: true, nome: true } },
                itens: { include: { produto: { select: { id: true, nome: true, unidade: true } } } }
            },
            orderBy: { createdAt: 'asc' }
        });

        const amostrasFormatadas = amostrasPendentes.map(a => ({
            id: a.id,
            _tipoEntrega: 'amostra',
            numero: a.numero,
            status: a.status,
            observacao: a.observacao,
            dataEntrega: a.dataEntrega,
            embarque: a.embarque,
            embarqueId: a.embarqueId,
            solicitadoPor: a.solicitadoPor,
            itens: a.itens,
            cliente: a.cliente || (a.lead ? {
                NomeFantasia: a.lead.nomeEstabelecimento,
                Nome: a.lead.nomeEstabelecimento,
                Ponto_GPS: a.lead.pontoGps
            } : null),
        }));

        // Chip da Conferência do motorista (campo ADITIVO). Falha aqui NUNCA derruba o roteiro.
        let chipsConferencia = new Map();
        try {
            chipsConferencia = await require('../services/conferenciaMotoristaService').resumoPorPedidos(pedidosEnriquecidos.map(p => p.id));
        } catch (errConf) {
            console.error('[Entregas] chip da conferência do motorista indisponível (roteiro segue):', errConf.message);
        }
        pedidosEnriquecidos.forEach(p => { p.conferenciaMotorista = chipsConferencia.get(p.id) || null; });

        // Local de entrega (Fatia 4; campo ADITIVO, só pedidos — amostra fica no cadastro). Flag desligada = nenhuma consulta
        // extra e resposta idêntica. Falha vira log e a lista sai sem o campo: NUNCA derruba o roteiro.
        await localEntregaService.anexarSeLigado(pedidosEnriquecidos);

        // Informações acrescentadas até a entrega (campo ADITIVO; amostra fora). Falha NUNCA derruba o roteiro.
        await require('../services/pedidoObservacaoService').anexarEmPedidos(pedidosEnriquecidos, { contexto: 'motorista' });

        res.json([...pedidosEnriquecidos, ...amostrasFormatadas]);
    } catch (error) {
        console.error('Erro ao listar entregas pendentes:', error);
        res.status(500).json({ error: 'Erro ao buscar roteiro logístico.' });
    }
});

// ==========================================
// 2. MOTORISTA: MEU HISTÓRICO (JÁ CONCLUÍDAS)
// ==========================================
router.get('/concluidas', verificarAuth, checkAcessoEntregador, async (req, res) => {
    try {
        const perms = req._perms || {};
        const verTodas = perms.admin || perms.Pode_Ver_Todas_Entregas;

        // Painel do motorista: só carga. Entrega sem carga (Delivery/balcão) fica no Caixa e na Auditoria
        const where = { statusEntrega: { in: ['ENTREGUE', 'ENTREGUE_PARCIAL', 'DEVOLVIDO'] }, embarqueId: { not: null } };
        if (!verTodas) {
            where.embarque = { responsavelId: req.user.id };
        } else if (req.query.responsavelId) {
            where.embarque = { responsavelId: req.query.responsavelId };
        }

        const entregas = await prisma.pedido.findMany({
            where,
            include: {
                cliente: { select: CLIENTE_FICHA_SELECT },
                embarque: { select: { numero: true, responsavel: { select: { id: true, nome: true } } } },
                vendedor: { select: { id: true, nome: true } },
                itens: { include: { produto: { select: { id: true, nome: true, unidade: true } } } },
                pagamentosReais: true,
                itensDevolvidos: { include: { produto: { select: { id: true, nome: true } } } }
            },
            orderBy: { dataEntrega: 'desc' },
            take: 50
        });
        entregas.forEach(e => { e.itens = ordenarItensPorNome(e.itens); }); // itens em ordem alfabética

        // Enriquece com o nome legível da condição de pagamento
        const condicoesCodigos = [...new Set(entregas.map(e => e.opcaoCondicaoPagamento).filter(Boolean))];
        let mapaCondicoes = {};
        let mapaCondicoesPorOpcao2 = {};
        if (condicoesCodigos.length > 0) {
            const tabelas = await prisma.tabelaPreco.findMany({
                where: { opcaoCondicao: { in: condicoesCodigos } },
                select: { opcaoCondicao: true, tipoPagamento: true, nomeCondicao: true }
            });
            for (const t of tabelas) {
                const chave = `${t.tipoPagamento || ''}|${t.opcaoCondicao || ''}`;
                if (!mapaCondicoes[chave]) mapaCondicoes[chave] = t.nomeCondicao;
                if (!mapaCondicoesPorOpcao2[t.opcaoCondicao]) mapaCondicoesPorOpcao2[t.opcaoCondicao] = t.nomeCondicao;
            }
        }

        const pedidosEnriquecidos = entregas.map(e => {
            const chave = `${e.tipoPagamento || ''}|${e.opcaoCondicaoPagamento || ''}`;
            return {
                ...e,
                _tipoEntrega: 'pedido',
                condicaoNome: e.nomeCondicaoPagamento || mapaCondicoes[chave] || mapaCondicoesPorOpcao2[e.opcaoCondicaoPagamento] || e.opcaoCondicaoPagamento || null
            };
        });

        // Local de entrega (Fatia 4; campo ADITIVO, só leitura): a lista de finalizadas mostra o local da entrega, não o cadastro.
        // Flag desligada = resposta idêntica; falha vira log e a lista sai sem o campo.
        await localEntregaService.anexarSeLigado(pedidosEnriquecidos);

        // Amostras entregues
        const whereAmostraConcluida = { status: 'ENTREGUE', embarqueId: { not: null } };
        if (!verTodas) {
            whereAmostraConcluida.embarque = { responsavelId: req.user.id };
        } else if (req.query.responsavelId) {
            whereAmostraConcluida.embarque = { responsavelId: req.query.responsavelId };
        }

        const amostrasEntregues = await prisma.amostra.findMany({
            where: whereAmostraConcluida,
            include: {
                cliente: { select: CLIENTE_FICHA_SELECT },
                // pontoGps é obrigatório aqui: a ficha do cliente na aba Entregues usa
                // Ponto_GPS para saber se o cadastro tem ponto. Sem ele, a amostra de lead
                // caía no aviso de "não foi possível carregar o ponto GPS" (mesmo select
                // do irmão em /pendentes).
                lead: { select: { nomeEstabelecimento: true, pontoGps: true } },
                embarque: { select: { numero: true, responsavel: { select: { id: true, nome: true } } } },
                solicitadoPor: { select: { id: true, nome: true } },
                itens: { include: { produto: { select: { id: true, nome: true, unidade: true } } } }
            },
            orderBy: { updatedAt: 'desc' },
            take: 50
        });

        const amostrasFormatadas = amostrasEntregues.map(a => ({
            id: a.id,
            _tipoEntrega: 'amostra',
            numero: a.numero,
            status: a.status,
            observacao: a.observacao,
            // `observacaoEntrega`/`gpsEntrega`: o que quem ENTREGOU anotou na porta
            // (a `observacao` acima é o pedido do vendedor na solicitação).
            observacaoEntrega: a.observacaoEntrega,
            gpsEntrega: a.gpsEntrega,
            // entregueEm é o carimbo da entrega; updatedAt só como resgate das
            // amostras entregues ANTES deste campo existir (09/2026).
            dataEntrega: a.entregueEm || a.updatedAt,
            embarque: a.embarque,
            solicitadoPor: a.solicitadoPor,
            itens: a.itens,
            cliente: a.cliente || (a.lead ? {
                NomeFantasia: a.lead.nomeEstabelecimento,
                Nome: a.lead.nomeEstabelecimento,
                Ponto_GPS: a.lead.pontoGps
            } : null),
        }));

        res.json([...pedidosEnriquecidos, ...amostrasFormatadas]);
    } catch (error) {
        console.error('Erro ao listar entregas finalizadas:', error);
        res.status(500).json({ error: 'Erro ao buscar histórico logístico.' });
    }
});

// ==========================================
// 2b. MOTORISTA: CONCLUIR ENTREGA DE AMOSTRA
// ==========================================
router.post('/amostra/:id/concluir', verificarAuth, checkAcessoEntregador, async (req, res) => {
    try {
        const { id } = req.params;
        const { gpsEntrega, observacaoEntrega } = req.body;

        const amostra = await prisma.amostra.findUnique({
            where: { id },
            include: {
                embarque: true,
                cliente: { select: { UUID: true, Ponto_GPS: true, gps: { select: { balcao: true } } } },
                lead: { select: { id: true, nomeEstabelecimento: true, pontoGps: true } }
            }
        });

        if (!amostra) return res.status(404).json({ error: 'Amostra não localizada.' });
        if (amostra.status !== 'LIBERADO') return res.status(400).json({ error: `Amostra já está como ${amostra.status}.` });

        const permsUser = await getPerms(req.user.id);
        if (amostra.embarque?.responsavelId !== req.user.id && !permsUser.admin) {
            return res.status(403).json({ error: 'Esta amostra pertence à carga de outro motorista.' });
        }

        // GPS e observação são OPCIONAIS: entrega de amostra nunca pode travar por falta de
        // sinal (o motorista pode estar num ponto sem cobertura). O que chegar, a gente guarda.
        const pontoEntrega = pontoUsavel(gpsEntrega);
        const obsEntrega = (observacaoEntrega || '').trim().slice(0, 1000) || null;

        await prisma.amostra.update({
            where: { id },
            data: {
                status: 'ENTREGUE',
                entregueEm: new Date(),
                gpsEntrega: pontoEntrega || null,
                observacaoEntrega: obsEntrega
            }
        });
        // Agenda Google Produção: título passa a "Entregue" (best-effort, nunca bloqueia a entrega)
        try { const gcal = require('../services/googleCalendarService'); gcal.disparar(gcal.sincronizarAmostra, id); } catch (_) { /* agenda é opcional */ }

        // Ponto do cadastro: mesma ideia da entrega de pedido.
        //  - CLIENTE sem ponto (ou entrega longe dele) → o app pergunta "está na porta?" e a
        //    resposta com foto define/corrige o ponto (rota /gps-clientes/cliente/:uuid/na-porta).
        //  - LEAD sem ponto → grava direto: prospect não tem selo nem histórico de GPS, e a
        //    amostra costuma ser a PRIMEIRA visita — é a única chance de fisgar o lugar.
        // Nada aqui pode derrubar a entrega: já está registrada.
        let gpsInfo = null;
        let leadPontoDefinido = false;
        try {
            const gpsClientesService = require('../services/gpsClientesService');
            if (amostra.cliente && !amostra.cliente.gps?.balcao) {
                const selo = gpsClientesService.seloEntrega(pontoEntrega, amostra.cliente.Ponto_GPS);
                gpsInfo = {
                    clienteUuid: amostra.cliente.UUID || null,
                    status: selo.status,
                    distanciaM: selo.distanciaM,
                    perguntarNaPorta: ['FORA', 'SEM_PONTO'].includes(selo.status) && !!pontoEntrega
                };
                if (pontoEntrega && amostra.cliente.UUID) {
                    gpsClientesService.reavaliarCliente(amostra.cliente.UUID)
                        .catch(err => console.error('[GpsClientes] reavaliar pós-amostra:', err.message));
                }
            } else if (amostra.lead && !amostra.lead.pontoGps && pontoEntrega) {
                await prisma.lead.update({ where: { id: amostra.lead.id }, data: { pontoGps: pontoEntrega } });
                leadPontoDefinido = true;
            }
        } catch (gpsErr) {
            console.error('[GpsClientes] ponto pós-amostra (amostra já entregue):', gpsErr.message);
        }

        res.json({ message: 'Amostra entregue com sucesso!', gps: gpsInfo, leadPontoDefinido });
    } catch (error) {
        console.error('Erro ao concluir entrega de amostra:', error);
        res.status(500).json({ error: 'Erro ao processar entrega da amostra.' });
    }
});

router.post('/:id/concluir', verificarAuth, checkAcessoEntregador, async (req, res) => {
    try {
        const { id } = req.params;
        const { statusEntrega, gpsEntrega, divergenciaPagamento, pagamentos, itensDevolvidos, motivoDevolucao, observacaoEntrega } = req.body;

        if (!['ENTREGUE', 'ENTREGUE_PARCIAL', 'DEVOLVIDO'].includes(statusEntrega)) {
            return res.status(400).json({ error: 'Status de Entrega inválido.' });
        }

        const pedido = await prisma.pedido.findUnique({
            where: { id },
            include: {
                embarque: true, itens: true,
                cliente: {
                    select: {
                        UUID: true, Ponto_GPS: true, gps: { select: { balcao: true } },
                        // para resolver o local de entrega sem consulta extra (não muda a resposta)
                        End_Logradouro: true, End_Numero: true, End_Complemento: true, End_Bairro: true,
                        End_Cidade: true, End_Estado: true, End_CEP: true
                    }
                }
            }
        });

        if (!pedido) return res.status(404).json({ error: 'Pedido não localizado.' });
        if (pedido.statusEntrega !== 'PENDENTE') return res.status(400).json({ error: `Este pedido já foi finalizado anteriormente como ${pedido.statusEntrega}.` });
        if (!pedido.embarque) {
            return res.status(400).json({ error: 'Este pedido não está em uma carga. Se foi entregue no balcão ou pelo Delivery, marque como Entregue no quadro Delivery.' });
        }
        const permsUser = await getPerms(req.user.id);
        if (pedido.embarque.responsavelId !== req.user.id && !permsUser.admin) {
            return res.status(403).json({ error: 'Este pedido pertence à carga de outro motorista.' });
        }

        // Buscar regras da condição de pagamento do pedido (prioriza nome exato sobre chave ambígua)
        let regrasCondicao = null;
        if (pedido.opcaoCondicaoPagamento || pedido.tipoPagamento || pedido.nomeCondicaoPagamento) {
            const condicoes = await prisma.tabelaPreco.findMany({ where: { ativo: true } });
            // Prioridade nome exato > tipo|opção > opção (regra compartilhada com a baixa do caixa)
            regrasCondicao = acharRegrasCondicao(pedido, condicoes);
        }

        // Validar restrições de devolução da condição
        if (regrasCondicao) {
            if (statusEntrega === 'DEVOLVIDO' && regrasCondicao.permiteDevolucaoTotal === false) {
                return res.status(400).json({ error: 'Esta condição de pagamento não permite devolução total.' });
            }
            if (statusEntrega === 'ENTREGUE_PARCIAL' && regrasCondicao.permiteDevolucaoParcial === false) {
                return res.status(400).json({ error: 'Esta condição de pagamento não permite devolução parcial.' });
            }
        }

        // Validação Matemática Financeira! (Se o motorista não devolveu tudo, tem que pagar o resto).
        let valorDevolvidoBruto = 0;
        const operacoesItem = [];

        if (statusEntrega === 'ENTREGUE_PARCIAL' && itensDevolvidos && itensDevolvidos.length > 0) {
            for (const item of itensDevolvidos) {
                valorDevolvidoBruto += (Number(item.quantidade) * Number(item.valorBaseItem));
                operacoesItem.push({
                    produtoId: item.produtoId,
                    quantidade: item.quantidade,
                    valorBaseItem: item.valorBaseItem
                });
            }
        }

        let valorSaldoDevedor = 0;
        if (statusEntrega === 'DEVOLVIDO') {
            // Conta morre
            valorSaldoDevedor = 0;
        } else {
            // Calcula total bruto da venda do pedido
            const totalBruto = pedido.itens.reduce((acc, i) => acc + (Number(i.valor) * Number(i.quantidade)), 0);
            valorSaldoDevedor = Number((totalBruto - valorDevolvidoBruto).toFixed(2));
        }

        // Se há saldo a pagar, as linhas de pagamento (Dinheiro, Pix, Dívida Escritório, etc) do array de `pagamentos` devem somar o valor líquido.
        let operacoesPgto = [];

        if (valorSaldoDevedor > 0) {
            // Critério único com o Delivery/balcão — services/pagamentoEntregaService
            const validacao = await validarPagamentosDaEntrega({
                pedidoId: id, pagamentos, valorSaldoDevedor, usuarioLogadoId: req.user.id, regrasCondicao
            });
            if (validacao.erro) return res.status(400).json({ error: validacao.erro });
            operacoesPgto = validacao.operacoesPgto;
        }

        // Onde esta entrega vai (Fatia 4): fora do cadastro = outra loja/outro endereço. Resolvido ANTES de gravar, em memória,
        // para decidir a proteção do GPS mesmo que o carimbo falhe depois. Falha ao resolver NUNCA bloqueia a entrega:
        // fica "destino incerto" e a postura é a conservadora para o ponto do cliente (sem pergunta, sem reavaliação).
        let destino = null;
        let destinoIncerto = false;
        try {
            destino = await localEntregaService.destinoForaDoCadastro(pedido, { propagar: true });
        } catch (destErr) {
            destinoIncerto = true;
            console.error('[LocalEntrega] destino da entrega indeterminado (entrega segue):', destErr.message);
        }

        let entregaJaFinalizada = false;
        const concluidoAgora = new Date(); // = dataEntrega gravada abaixo; identifica o CICLO desta conclusão para o carimbo em segundo plano
        await prisma.$transaction(async (tx) => {
            // Condicional: duas requisições simultâneas (duplo clique) passam pela checagem de
            // PENDENTE lá em cima, mas só UMA vence este update — a outra aborta sem gravar pagamento.
            const marcou = await tx.pedido.updateMany({
                where: { id, statusEntrega: 'PENDENTE' },
                data: {
                    statusEntrega,
                    gpsEntrega: gpsEntrega || null,
                    divergenciaPagamento: divergenciaPagamento || false,
                    dataEntrega: concluidoAgora,
                    motivoDevolucao: motivoDevolucao || null,
                    observacaoEntrega: observacaoEntrega || null
                }
            });
            if (marcou.count === 0) { entregaJaFinalizada = true; return; }

            if (operacoesPgto.length > 0) {
                await tx.pedidoPagamentoReal.createMany({
                    data: operacoesPgto.map(op => ({ ...op, pedidoId: id }))
                });
            }

            if (operacoesItem.length > 0) {
                await tx.entregaItemDevolvido.createMany({
                    data: operacoesItem.map(op => ({ ...op, pedidoId: id }))
                });
            }

            // NÃO existe mais baixa automática de título aqui (removida em 08/2026, decisão do dono).
            // A entrega só REGISTRA o que o motorista recebeu (pedidoPagamentoReal); o título do
            // pedido especial continua EM ABERTO até alguém baixar na conferência do Caixa
            // (routes/caixa.js → POST /baixa-lote, ramo dos especiais), que é onde a baixa passa a
            // ter dono (quem confere) e vira linha de ledger em pagamentos_parcela.
            // O dinheiro do motorista continua no "a prestar" dele — esse cálculo sai dos
            // pagamentos da entrega (pagamentos_reais), nunca do status da parcela.
        }, { timeout: 20000, maxWait: 10000 });

        if (entregaJaFinalizada) {
            return res.status(400).json({ error: 'Este pedido já foi finalizado (a entrega acabou de ser registrada por outra requisição).' });
        }

        // Carimbo do local da entrega (Fatia 4): fora da transação; nunca lança e NUNCA desfaz a entrega. Se falhar (banco lento)
        // ou se o destino ficou incerto, refaz em segundo plano (sem aguardar aqui) — é o carimbo que tira o GPS desta entrega do
        // voto no ponto do cliente. Lacuna residual documentada em localEntregaService.carimbarComReforco.
        try {
            if (destino || destinoIncerto) await localEntregaService.carimbarComReforco({ pedidoId: id, pedido, destino, destinoIncerto, ciclo: concluidoAgora });
        } catch (carimboErr) {
            console.error(`[LocalEntrega] carimbo da entrega pedidoId=${id} (entrega já registrada):`, carimboErr.message);
        }

        // Pedido ESPECIAL pago em Pix COMUM (sem QR Asaas) vira pedido normal (entra na fila de NF-e;
        // a NF-e NÃO sai sozinha). Bloco isolado: nada aqui altera o status HTTP nem desfaz a entrega.
        let convertidoInfo = null;
        try {
            if (pedido.especial && statusEntrega !== 'DEVOLVIDO') {
                const r = await require('../services/pedidoConversaoService').converterSePixNaEntrega(id, {
                    criadoPorId: req.user.id,
                    criadoPorNome: req.user.nome || req.user.login || null,
                    comoConverteu: 'Pix na entrega'
                });
                if (r.convertido) convertidoInfo = { numeroNovo: r.numeroNovo, numeroAntigo: r.numeroAntigo };
            }
        } catch (convErr) {
            console.error('[Conversão] Pix na entrega (entrega já registrada):', convErr.message);
        }

        // Ponto GPS do cliente: se a entrega concluiu LONGE do ponto cadastrado (ou o
        // cliente nem tem ponto), o app pergunta ao motorista se ele está na porta —
        // resposta "sim" (com foto da fachada) vira sinal de correção do cadastro.
        let gpsInfo = null;
        try {
            const gpsClientesService = require('../services/gpsClientesService');
            if (destino || destinoIncerto) {
                // Entrega fora do cadastro (ou destino incerto): o ponto do cliente NÃO é tocado — sem comparar com o
                // cadastro, sem "você está na porta?" e sem reavaliar o selo.
                gpsInfo = null;
            } else if (['ENTREGUE', 'ENTREGUE_PARCIAL'].includes(statusEntrega) && !pedido.cliente?.gps?.balcao) {
                const selo = gpsClientesService.seloEntrega(gpsEntrega, pedido.cliente?.Ponto_GPS);
                gpsInfo = {
                    clienteUuid: pedido.cliente?.UUID || null,
                    status: selo.status,
                    distanciaM: selo.distanciaM,
                    perguntarNaPorta: ['FORA', 'SEM_PONTO'].includes(selo.status) && !!gpsEntrega
                };
                // Reavaliar o selo de confiança em background
                if (gpsEntrega && pedido.cliente?.UUID) {
                    gpsClientesService.reavaliarCliente(pedido.cliente.UUID)
                        .catch(err => console.error('[GpsClientes] reavaliar pós-entrega:', err.message));
                }
            }
        } catch (gpsErr) {
            console.error('[GpsClientes] selo pós-entrega (entrega já registrada):', gpsErr.message);
        }

        res.json({
            message: 'Entrega Finalizada e Registrada com Sucesso!',
            gps: gpsInfo,
            ...(convertidoInfo ? { convertido: convertidoInfo } : {})
        });
    } catch (error) {
        console.error('Erro na submissão de baixa logística:', error);
        res.status(500).json({ error: 'Erro crítico ao processar o fechamento de caixa do motorista.' });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// Preservar QUEM FICOU RESPONSÁVEL ao reescrever os pagamentos da entrega
// ─────────────────────────────────────────────────────────────────────────────
// A edição administrativa apaga e recria as linhas de `pedido_pagamentos_reais`. Como o
// formulário do escritório nunca enviou `vendedorResponsavelId` / `escritorioResponsavel`,
// toda correção de valor apagava silenciosamente a marcação de quem ficou de cobrar — o
// título continuava em aberto, mas sem dono, e sumia do fechamento do responsável.
//
// Regra: a marcação só muda quando o payload FALA dela. Se o item vier sem os campos
// (`undefined`), herdamos a marcação da linha antiga equivalente (mesma forma de pagamento).
// Mandar `vendedorResponsavelId: null` + `escritorioResponsavel: false` continua limpando.
//
// ⚠️ O PAPEL é herdado JUNTO, e CRU (inclusive vazio). Herdar só a pessoa rebaixava em
// silêncio uma marcação de MOTORISTA para "vendedor" a cada correção de valor feita pela
// Auditoria — o mesmo tipo de perda que já obrigou a remendar esta função uma vez. Linha
// herdada também não passa pela validação de papel: é dado que já estava no banco, e
// revalidá-lo carimbaria um papel novo por cima das 44 marcações legadas.
// ⚠️ A chave tem que ser SIMÉTRICA. A primeira versão caía no id quando havia id e no nome
// quando não havia — e como 100% das linhas marcadas do banco têm `formaPagamentoEntregaId`,
// nenhum payload que manda só `{ formaPagamentoNome, valor }` (é o caso da tela de Rota,
// `frontend/src/pages/Rota/RotaLeads.jsx`) casava com nada: a fila vinha vazia e a marcação
// era apagada. Agora cada linha antiga entra na fila pelas DUAS chaves (id e nome) e a linha
// nova procura pelas duas — quem casar primeiro consome a marcação, e uma marcação só é
// consumida uma vez.
const chavesFormaPagamento = (p) => {
    const chaves = [];
    if (p?.formaPagamentoEntregaId) chaves.push(`id:${p.formaPagamentoEntregaId}`);
    const nome = String(p?.formaPagamentoNome || '').trim().toLowerCase();
    if (nome) chaves.push(`nome:${nome}`);
    return chaves;
};

const preservarResponsaveis = (pagamentosNovos, pagamentosAntigos) => {
    // Fila por forma: duas linhas da mesma forma herdam marcações diferentes, na ordem.
    const filas = new Map();
    for (const antigo of (pagamentosAntigos || [])) {
        if (!ehResponsavelPelaCobranca(antigo)) continue;
        const entrada = { antigo, usado: false };
        for (const k of chavesFormaPagamento(antigo)) {
            if (!filas.has(k)) filas.set(k, []);
            filas.get(k).push(entrada);
        }
    }
    // Tira da fila a próxima marcação ainda não usada que case por id OU por nome.
    const proximaMarcacao = (p) => {
        for (const k of chavesFormaPagamento(p)) {
            const fila = filas.get(k);
            if (!fila) continue;
            while (fila.length > 0 && fila[0].usado) fila.shift();
            if (fila.length > 0) {
                const entrada = fila.shift();
                entrada.usado = true;
                return entrada.antigo;
            }
        }
        return null;
    };
    return (pagamentosNovos || []).map(p => {
        const declarou = p.vendedorResponsavelId !== undefined
            || p.escritorioResponsavel !== undefined
            || p.responsavelPapel !== undefined;
        // Declarou → a linha vai passar por `lerResponsavel` (validação de papel/pessoa).
        if (declarou) return { ...p, _declarou: true };
        const herdado = proximaMarcacao(p);
        return {
            ...p,
            _declarou: false,
            responsavelPapel: herdado?.responsavelPapel || null,
            vendedorResponsavelId: herdado?.vendedorResponsavelId || null,
            escritorioResponsavel: !!herdado?.escritorioResponsavel
        };
    });
};


// Entrega com devolução ATIVA não volta a PENDENTE nem muda de status: a devolução (estoque,
// cobrança e nota) foi calculada em cima do status atual.
const MSG_ENTREGA_COM_DEVOLUCAO = 'Este pedido tem uma devolução registrada. '
    + 'Reverta a devolução (Pedidos → Devoluções) antes de estornar a entrega ou mudar o status dela.';
const temDevolucaoAtiva = async (db, pedidoId) =>
    (await db.devolucao.count({ where: { pedidoOriginalId: pedidoId, status: 'ATIVA' } })) > 0;
const erroDevolucaoAtiva = () => Object.assign(new Error(MSG_ENTREGA_COM_DEVOLUCAO), { statusCode: 409 });

// ==========================================
// 3b. ADMIN: EDITAR LANÇAMENTO DE ENTREGA
// ==========================================
router.patch('/:id/editar', verificarAuth, checkAjustador, async (req, res) => {
    try {
        const { id } = req.params;
        const { statusEntrega, divergenciaPagamento, pagamentos, itensDevolvidos, motivoDevolucao, observacaoEntrega } = req.body;

        const pedido = await prisma.pedido.findUnique({ where: { id }, include: { itens: true } });
        if (!pedido) return res.status(404).json({ error: 'Pedido não localizado.' });
        if (pedido.statusEntrega === 'PENDENTE') return res.status(400).json({ error: 'Este pedido ainda não foi finalizado.' });

        // Entrega SEM carga (Delivery/balcão): aqui só se corrige pagamento e observação, e
        // só com o caixa dela aberto.
        const direta = await entregaDiretaService.registroAtivo(id, pedido.embarqueId);

        // Baixa NASCIDA DESTA ENTREGA (conferência do caixa) trava a edição: reescrever
        // os pagamentos aqui deixaria a baixa sem lastro. Baixa de outra procedência
        // (conciliação, sync do CA, Asaas, manual) não entra — corrigir a forma lançada
        // na entrega não pode exigir estorno de uma conciliação bancária.
        const baixaEditar = await baixaDeEntregaViva(id);
        if (baixaEditar.temBaixa) {
            return res.status(409).json({ error: MSG_TITULO_JA_BAIXADO });
        }

        if (statusEntrega && !['ENTREGUE', 'ENTREGUE_PARCIAL', 'DEVOLVIDO'].includes(statusEntrega)) {
            return res.status(400).json({ error: 'Status de Entrega inválido.' });
        }

        // Só a MUDANÇA de status é recusada: corrigir pagamento, itens ou observação continua livre
        const mudaStatus = !!statusEntrega && statusEntrega !== pedido.statusEntrega;
        if (mudaStatus && await temDevolucaoAtiva(prisma, id)) {
            return res.status(409).json({ error: MSG_ENTREGA_COM_DEVOLUCAO });
        }

        if (direta) {
            if (mudaStatus || itensDevolvidos?.length) {
                return res.status(409).json({ error: 'Esta entrega foi marcada no Delivery/balcão: aqui só dá para corrigir o pagamento e a observação. Para devolver mercadoria use Pedidos → Devolver; para desfazer use "Desfazer entrega".' });
            }
            if (pagamentos) {
                const fechado = await entregaDiretaService.motivoCaixaDaEntregaFechado(direta, pedido.dataEntrega);
                if (fechado) return res.status(409).json({ error: fechado });
            }
        }

        // Marcações atuais de responsável — lidas ANTES do delete/recreate para não se perderem
        // quando o formulário mandar os pagamentos sem falar de responsável.
        const pagamentosAntigos = pagamentos
            ? await prisma.pedidoPagamentoReal.findMany({
                where: { pedidoId: id },
                select: {
                    formaPagamentoEntregaId: true, formaPagamentoNome: true,
                    responsavelPapel: true, vendedorResponsavelId: true, escritorioResponsavel: true
                }
            })
            : [];
        const pagamentosPreservados = pagamentos
            ? preservarResponsaveis(pagamentos, pagamentosAntigos)
            : [];

        // Só a linha que o formulário DECLAROU é validada/normalizada. A herdada passa
        // reto, com o papel exatamente como estava no banco (inclusive vazio = legado).
        for (const p of pagamentosPreservados) {
            if (!p._declarou) continue;
            const resp = lerResponsavel(p, { contexto: 'AUDITORIA', usuarioLogadoId: req.user.id });
            if (resp.erro) return res.status(400).json({ error: resp.erro });
            p.responsavelPapel = resp.responsavelPapel;
            p.vendedorResponsavelId = resp.vendedorResponsavelId;
            p.escritorioResponsavel = resp.escritorioResponsavel;
        }
        // Quem JÁ era responsável neste pedido pode continuar sendo, mesmo inativo (ver
        // `validarPessoasResponsaveis`). Trocar para alguém inativo continua sendo 400.
        const erroPessoaEdicao = await validarPessoasResponsaveis(
            pagamentosPreservados.filter(p => p._declarou),
            { idsJaMarcados: pagamentosAntigos.map(a => a.vendedorResponsavelId) }
        );
        if (erroPessoaEdicao) return res.status(400).json({ error: erroPessoaEdicao });

        await prisma.$transaction(async (tx) => {
            // Entrega sem carga: trava o pedido e reconfere (pode ter sido desfeita, ou o caixa fechado, no meio)
            if (direta) await entregaDiretaService.exigirRegistroVivo(tx, id, direta.id, { caixaAberto: !!pagamentos, dataEntrega: pedido.dataEntrega, registro: direta });
            // Atualiza campos do pedido
            const updateData = {};
            if (statusEntrega) updateData.statusEntrega = statusEntrega;
            if (divergenciaPagamento !== undefined) updateData.divergenciaPagamento = divergenciaPagamento;
            if (motivoDevolucao !== undefined) updateData.motivoDevolucao = motivoDevolucao || null;
            if (observacaoEntrega !== undefined) updateData.observacaoEntrega = observacaoEntrega || null;
            if (Object.keys(updateData).length > 0) {
                await tx.pedido.update({ where: { id }, data: updateData });
            }
            // Conferido de novo já com a linha do pedido travada pelo update acima
            if (mudaStatus && await temDevolucaoAtiva(tx, id)) throw erroDevolucaoAtiva();

            // Se pagamentos foram enviados, reescreve todos
            if (pagamentos) {
                await tx.pedidoPagamentoReal.deleteMany({ where: { pedidoId: id } });
                if (pagamentosPreservados.length > 0) {
                    await tx.pedidoPagamentoReal.createMany({
                        data: pagamentosPreservados.map(p => ({
                            pedidoId: id,
                            formaPagamentoEntregaId: p.formaPagamentoEntregaId || null,
                            formaPagamentoNome: p.formaPagamentoNome,
                            valor: Number(p.valor),
                            responsavelPapel: p.responsavelPapel || null,
                            vendedorResponsavelId: p.vendedorResponsavelId || null,
                            escritorioResponsavel: p.escritorioResponsavel || false
                        }))
                    });
                }
            }

            // Se itensDevolvidos foram enviados, reescreve todos
            if (itensDevolvidos) {
                await tx.entregaItemDevolvido.deleteMany({ where: { pedidoId: id } });
                if (itensDevolvidos.length > 0) {
                    await tx.entregaItemDevolvido.createMany({
                        data: itensDevolvidos.map(i => ({
                            pedidoId: id,
                            produtoId: i.produtoId,
                            quantidade: Number(i.quantidade),
                            valorBaseItem: Number(i.valorBaseItem)
                        }))
                    });
                }
            }
        }, { timeout: 20000, maxWait: 10000 });

        // Admin trocou/acrescentou linha Pix num pedido ESPECIAL: mesma regra da conclusão (só converte).
        let convertidoEdicao = null;
        try {
            if (pedido.especial && pagamentos) {
                const r = await require('../services/pedidoConversaoService').converterSePixNaEntrega(id, {
                    criadoPorId: req.user.id,
                    criadoPorNome: req.user.nome || req.user.login || null,
                    comoConverteu: 'Pix na edição da entrega'
                });
                if (r.convertido) convertidoEdicao = { numeroNovo: r.numeroNovo, numeroAntigo: r.numeroAntigo };
            }
        } catch (convErr) {
            console.error('[Conversão] Pix na edição da entrega (edição já registrada):', convErr.message);
        }

        res.json({
            message: 'Lançamento de entrega atualizado com sucesso.',
            ...(convertidoEdicao ? { convertido: convertidoEdicao } : {})
        });
    } catch (error) {
        if (error.statusCode === 409 || error.statusHttp === 409) return res.status(409).json({ error: error.message });
        console.error('Erro ao editar lançamento de entrega:', error);
        res.status(500).json({ error: 'Erro ao atualizar lançamento.' });
    }
});

// ==========================================
// 4. ADMIN: LISTAGEM GLOBAL AUDITORIA
// ==========================================
router.get('/auditoria', verificarAuth, checkAuditor, async (req, res) => {
    try {
        const { embarqueId, divergente, data, motorista, cliente } = req.query;
        const where = { statusEntrega: { not: 'PENDENTE' } }; // Auditamos o que já foi finalizado

        if (embarqueId) where.embarqueId = embarqueId;
        if (divergente === 'true') where.divergenciaPagamento = true;

        if (data) {
            where.dataEntrega = {
                gte: new Date(`${data}T00:00:00.000Z`),
                lte: new Date(`${data}T23:59:59.999Z`)
            };
        }

        if (motorista) {
            // Motorista da carga OU quem recebeu a entrega sem carga (Delivery/balcão)
            where.AND = [{
                OR: [
                    { embarque: { responsavel: { nome: { contains: motorista, mode: 'insensitive' } } } },
                    { embarqueId: null, entregasDiretas: { some: { desfeitaEm: null, usuarioNome: { contains: motorista, mode: 'insensitive' } } } }
                ]
            }];
        }

        if (cliente) {
            const numeroPedido = parseInt(cliente, 10);
            const condicoes = [
                { cliente: { OR: [
                    { NomeFantasia: { contains: cliente, mode: 'insensitive' } },
                    { Nome: { contains: cliente, mode: 'insensitive' } }
                ]}}
            ];
            if (!isNaN(numeroPedido)) condicoes.push({ numero: numeroPedido });
            where.OR = condicoes;
        }

        const entregas = await prisma.pedido.findMany({
            where,
            include: {
                embarque: { select: { numero: true, responsavel: { select: { nome: true } } } },
                cliente: { select: { NomeFantasia: true, Nome: true } },
                pagamentosReais: true,
                itensDevolvidos: { include: { produto: { select: { nome: true } } } },
                entregasDiretas: INCLUDE_ENTREGA_DIRETA
            },
            orderBy: { dataEntrega: 'desc' },
            take: 500
        });

        res.json(entregas.map(({ entregasDiretas, ...e }) => ({ ...e, ...camposDoSelo({ ...e, entregasDiretas }) })));
    } catch (error) {
        console.error('Erro ao listar auditoria de entregas:', error);
        res.status(500).json({ error: 'Erro interno na Auditoria.' });
    }
});

// ==========================================
// 4b. ADMIN: LISTAGEM GERENCIAL (LOGÍSTICA COMPLETA)
// ==========================================
router.get('/gerencial', verificarAuth, checkAuditor, async (req, res) => {
    try {
        const { search, dataInicio, dataFim, vendedorId, entregadorId, status, page = 1, limit = 20 } = req.query;
        const skip = (Number(page) - 1) * Number(limit);

        const where = {};

        // Filtros (Só finalizadas, assim como na auditoria, ou PENDENTES tbm? O usuario diz "entregas realizadas")
        if (status) {
            where.statusEntrega = status;
        } else {
            where.statusEntrega = { not: 'PENDENTE' }; // Default: apenas já realizadas
        }

        if (search) {
            where.cliente = {
                OR: [
                    { NomeFantasia: { contains: search, mode: 'insensitive' } },
                    { Nome: { contains: search, mode: 'insensitive' } },
                    { Documento: { contains: search } }
                ]
            };
        }

        if (vendedorId) where.vendedorId = vendedorId;

        if (entregadorId) {
            // Cargas do entregador + entregas sem carga que ele recebeu
            where.AND = [whereEntregasDoCaixa(entregadorId)];
        }

        if (dataInicio || dataFim) {
            where.dataEntrega = {};
            if (dataInicio) {
                where.dataEntrega.gte = new Date(`${dataInicio}T00:00:00.000Z`);
            }
            if (dataFim) {
                where.dataEntrega.lte = new Date(`${dataFim}T23:59:59.999Z`);
            }
        }

        const [total, entregas] = await Promise.all([
            prisma.pedido.count({ where }),
            prisma.pedido.findMany({
                where,
                include: {
                    cliente: { select: { NomeFantasia: true, Nome: true, Documento: true, End_Cidade: true } },
                    embarque: { select: { numero: true, responsavel: { select: { id: true, nome: true } } } },
                    vendedor: { select: { id: true, nome: true } },
                    itens: { include: { produto: { select: { nome: true } } } },
                    itensDevolvidos: { include: { produto: { select: { nome: true } } } },
                    pagamentosReais: true,
                    entregasDiretas: INCLUDE_ENTREGA_DIRETA
                },
                orderBy: { dataEntrega: 'desc' },
                skip,
                take: Number(limit)
            })
        ]);

        entregas.forEach(e => { e.itens = ordenarItensPorNome(e.itens); }); // itens em ordem alfabética
        // Local de entrega (Fatia 6): a cidade/endereço da ENTREGA, não só os do cadastro. Flag desligada = nenhuma consulta e nenhum
        // campo novo; falha de leitura = fail-open (log + resposta sem o campo). O `cliente` daqui só traz End_Cidade: o carregador
        // faz 1 consulta extra de clientes, e só com o recurso ligado.
        await localEntregaService.anexarSeLigado(entregas);
        const totalPages = Math.ceil(total / Number(limit));

        res.json({
            data: entregas.map(({ entregasDiretas, ...e }) => ({ ...e, ...camposDoSelo({ ...e, entregasDiretas }) })),
            meta: { total, totalPages, currentPage: Number(page) }
        });
    } catch (error) {
        console.error('Erro ao listar entregas gerencial:', error);
        res.status(500).json({ error: 'Erro ao buscar dados logísticos.' });
    }
});

// ==========================================
// 5. ADMIN FINANCEIRO: ESTORNO LOGÍSTICO (UNDO)
// ==========================================
router.delete('/:id/estorno', verificarAuth, checkAjustador, async (req, res) => {
    try {
        const { id } = req.params;

        const pedido = await prisma.pedido.findUnique({ where: { id } });
        if (!pedido) return res.status(404).json({ error: 'Pedido inexistente.' });

        // Entrega SEM carga (Delivery/balcão): mesmo "Desfazer entrega" do Delivery — exige
        // motivo, caixa aberto, apaga os pagamentos e volta o cartão para "Saindo".
        if (await entregaDiretaService.registroAtivo(id, pedido.embarqueId)) {
            await entregaDiretaService.desfazer({
                pedidoId: id,
                usuario: req.user,
                motivo: req.body?.motivo ?? req.query?.motivo,
                autorizadoPelaAuditoria: true
            });
            return res.status(204).send();
        }

        // Idem: só a baixa nascida da conferência do caixa desta entrega trava o estorno.
        const baixaEstorno = await baixaDeEntregaViva(id);
        if (baixaEstorno.temBaixa) {
            return res.status(409).json({ error: MSG_TITULO_JA_BAIXADO });
        }
        if (await temDevolucaoAtiva(prisma, id)) {
            return res.status(409).json({ error: MSG_ENTREGA_COM_DEVOLUCAO });
        }

        // Transação de Desfazimento (Undo)
        await prisma.$transaction(async (tx) => {
            // Apaga rastros de devoluções físicas
            await tx.entregaItemDevolvido.deleteMany({ where: { pedidoId: id } });
            // Apaga extrato de pagamentos de guichê
            await tx.pedidoPagamentoReal.deleteMany({ where: { pedidoId: id } });

            // Reverte Pedido a Estágio Neutro PENDENTE no Caminhão daquela Carga
            await tx.pedido.update({
                where: { id },
                data: {
                    statusEntrega: 'PENDENTE',
                    gpsEntrega: null,
                    divergenciaPagamento: false,
                    dataEntrega: null
                }
            });
            // Local de entrega (Fatia 4): apaga o carimbo e a foto da loja; a próxima conclusão grava de novo (sem efeito se não houver linha)
            await localEntregaService.limparConclusao({ pedidoId: id, db: tx });
            // Conferido de novo já com a linha do pedido travada pelo update acima
            if (await temDevolucaoAtiva(tx, id)) throw erroDevolucaoAtiva();
        }, { timeout: 20000, maxWait: 10000 });

        res.status(204).send();
    } catch (error) {
        if (error.statusCode === 409) return res.status(409).json({ error: error.message });
        if (error.statusHttp) return res.status(error.statusHttp).json({ error: error.message, codigo: error.codigo });
        console.error('Erro ao estornar check-in logístico:', error);
        res.status(500).json({ error: 'Erro de estorno crítico.' });
    }
});

// ==========================================
// 6. DETALHE DE UMA ENTREGA ESPECÍFICA
// ==========================================
router.get('/:id', verificarAuth, checkAuditor, async (req, res) => {
    try {
        const { id } = req.params;
        const pedido = await prisma.pedido.findUnique({
            where: { id },
            include: {
                cliente: { select: { NomeFantasia: true, Nome: true, Documento: true, End_Logradouro: true, End_Numero: true, End_Bairro: true, End_Cidade: true, Telefone: true, Telefone_Celular: true } },
                embarque: { select: { numero: true, responsavel: { select: { id: true, nome: true } } } },
                vendedor: { select: { id: true, nome: true } },
                itens: { include: { produto: { select: { id: true, nome: true, unidade: true } } } },
                pagamentosReais: true,
                itensDevolvidos: { include: { produto: { select: { id: true, nome: true, unidade: true } } } },
                entregasDiretas: INCLUDE_ENTREGA_DIRETA
            }
        });

        if (!pedido) return res.status(404).json({ error: 'Entrega não localizada.' });

        // Resolve nome da condição de pagamento
        let condicaoNome = pedido.nomeCondicaoPagamento || pedido.opcaoCondicaoPagamento;
        if (!condicaoNome && pedido.opcaoCondicaoPagamento) {
            const tabela = await prisma.tabelaPreco.findFirst({
                where: { opcaoCondicao: pedido.opcaoCondicaoPagamento },
                select: { nomeCondicao: true }
            });
            if (tabela) condicaoNome = tabela.nomeCondicao;
        }

        pedido.itens = ordenarItensPorNome(pedido.itens);
        // Local de entrega (Fatia 6): entrega concluída traz a FOTO gravada (o resolvedor já a lê); flag desligada = nada muda
        await localEntregaService.anexarSeLigado(pedido);
        const { entregasDiretas, ...semRegistros } = pedido;
        res.json({ ...semRegistros, condicaoNome, ...camposDoSelo(pedido) });
    } catch (error) {
        console.error('Erro ao detalhar entrega:', error);
        res.status(500).json({ error: 'Erro ao buscar detalhes da entrega.' });
    }
});

// ==========================================
// MOTORISTA: DEFINIR/REMOVER PRIORIDADE
// ==========================================
router.patch('/:id/prioridade', verificarAuth, checkAcessoEntregador, async (req, res) => {
    try {
        const { id } = req.params;
        let { prioridade } = req.body; // número (1,2,3...) ou null para remover

        const pedido = await prisma.pedido.findUnique({
            where: { id },
            include: {
                cliente: {
                    select: {
                        UUID: true, Ponto_GPS: true, NomeFantasia: true,
                        End_Logradouro: true, End_Numero: true, End_Complemento: true, End_Bairro: true,
                        End_Cidade: true, End_Estado: true, End_CEP: true
                    }
                },
                embarque: { select: { responsavelId: true } }
            }
        });

        if (!pedido) return res.status(404).json({ error: 'Entrega não encontrada.' });
        if (pedido.statusEntrega !== 'PENDENTE') return res.status(400).json({ error: 'Só é possível priorizar entregas pendentes.' });

        // Entrega FORA do cadastro (Fatia 4): a régua é o ponto da ENTREGA, nunca o do cadastro. Erro ao resolver = trata como cadastro.
        let destinoPrioridade = null;
        if (prioridade) {
            try { destinoPrioridade = await localEntregaService.destinoForaDoCadastro(pedido); }
            catch (e) { console.error('[LocalEntrega] prioridade: destino indeterminado (usa o cadastro):', e.message); }
        }

        // Validar GPS ao definir prioridade
        if (prioridade && destinoPrioridade) {
            // Mesma régua do "Organizar rota": o ponto da loja/avulso OU a coordenada do link do Google (Fatia 6). Nunca o do cadastro.
            if (!pontoDaEntrega(destinoPrioridade).ponto) {
                const onde = destinoPrioridade.cidade ? ` (${destinoPrioridade.cidade})` : '';
                return res.status(400).json({
                    error: `A entrega deste pedido${onde} não tem localização no mapa. Peça ao escritório para marcar o ponto.`
                });
            }
        } else if (prioridade && !pedido.cliente?.Ponto_GPS) {
            return res.status(400).json({
                error: `Cliente "${pedido.cliente?.NomeFantasia}" não possui localização GPS cadastrada. Solicite ao administrador ou remova a prioridade.`
            });
        }

        // Se está definindo (não removendo), calcular próxima prioridade do MOTORISTA deste pedido
        if (prioridade) {
            const motoristaId = pedido.embarque?.responsavelId;
            const prioridadesDoMotorista = await prisma.pedido.findMany({
                where: {
                    statusEntrega: 'PENDENTE',
                    embarqueId: { not: null },
                    prioridadeEntrega: { not: null },
                    embarque: { responsavelId: motoristaId }
                },
                select: { prioridadeEntrega: true }
            });
            const maxAtual = prioridadesDoMotorista.length > 0
                ? Math.max(...prioridadesDoMotorista.map(p => p.prioridadeEntrega))
                : 0;
            prioridade = maxAtual + 1;
        }

        await prisma.pedido.update({
            where: { id },
            data: { prioridadeEntrega: prioridade || null }
        });

        // Auto-reordenar prioridades deste motorista após alteração
        const motoristaId = pedido.embarque?.responsavelId;
        if (motoristaId) {
            const priorizados = await prisma.pedido.findMany({
                where: {
                    statusEntrega: 'PENDENTE',
                    embarqueId: { not: null },
                    prioridadeEntrega: { not: null },
                    embarque: { responsavelId: motoristaId }
                },
                orderBy: { prioridadeEntrega: 'asc' },
                select: { id: true, prioridadeEntrega: true }
            });
            for (let i = 0; i < priorizados.length; i++) {
                if (priorizados[i].prioridadeEntrega !== i + 1) {
                    await prisma.pedido.update({
                        where: { id: priorizados[i].id },
                        data: { prioridadeEntrega: i + 1 }
                    });
                }
            }
        }

        res.json({ success: true, prioridade: prioridade || null });
    } catch (error) {
        console.error('Erro ao definir prioridade:', error);
        res.status(500).json({ error: 'Erro ao definir prioridade.' });
    }
});

// ==========================================
// MOTORISTA: REORDENAR PRIORIDADES (compactar gaps)
// ==========================================
router.post('/reordenar-prioridades', verificarAuth, checkAcessoEntregador, async (req, res) => {
    try {
        // Reordena prioridades agrupadas por motorista (responsavelId do embarque)
        const todosPriorizados = await prisma.pedido.findMany({
            where: { statusEntrega: 'PENDENTE', embarqueId: { not: null }, prioridadeEntrega: { not: null } },
            orderBy: { prioridadeEntrega: 'asc' },
            select: { id: true, prioridadeEntrega: true, embarque: { select: { responsavelId: true } } }
        });

        // Agrupar por motorista
        const porMotorista = {};
        for (const p of todosPriorizados) {
            const mId = p.embarque?.responsavelId || '_sem';
            if (!porMotorista[mId]) porMotorista[mId] = [];
            porMotorista[mId].push(p);
        }

        let totalAtualizado = 0;
        for (const lista of Object.values(porMotorista)) {
            for (let i = 0; i < lista.length; i++) {
                if (lista[i].prioridadeEntrega !== i + 1) {
                    await prisma.pedido.update({
                        where: { id: lista[i].id },
                        data: { prioridadeEntrega: i + 1 }
                    });
                    totalAtualizado++;
                }
            }
        }

        res.json({ success: true, total: totalAtualizado });
    } catch (error) {
        console.error('Erro ao reordenar prioridades:', error);
        res.status(500).json({ error: 'Erro ao reordenar.' });
    }
});

module.exports = router;
// Exposto só para teste automatizado da herança de responsável (ver item 2 da revisão).
module.exports.__preservarResponsaveis = preservarResponsaveis;
