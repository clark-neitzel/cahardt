// Notas Fiscais emitidas pelo APP (Focus NFe) — fila de emissão, emissão, status, DANFE/XML.
// Permissões (JSON do vendedor): Pode_Acessar_Notas_Fiscais (ver) · Pode_Emitir_NF (emitir).
// Montado em /api/notas-fiscais com authMiddleware (index.js).
const express = require('express');
const router = express.Router();
const prisma = require('../config/database');
const focusNfe = require('../services/focusNfeService');
const emissao = require('../services/focusNfeEmissaoService');
const elegibilidade = require('../services/devolucaoElegibilidadeService');
const { ieNota: ieNotaCliente } = require('../utils/cadastroFiscal');
const cadastroIeConfig = require('../services/cadastroIeConfigService');
const notaEmail = require('../services/notaEmailService');

const getPerms = async (userId) => {
    const vendedor = await prisma.vendedor.findUnique({ where: { id: userId }, select: { permissoes: true } });
    return typeof vendedor?.permissoes === 'string' ? JSON.parse(vendedor.permissoes) : (vendedor?.permissoes || {});
};

const checkVer = async (req, res, next) => {
    const perms = req._perms || await getPerms(req.user.id);
    req._perms = perms;
    if (!perms.admin && !perms.Pode_Acessar_Notas_Fiscais) {
        return res.status(403).json({ error: 'Sem permissão para acessar as notas fiscais.' });
    }
    next();
};

const checkEmitir = async (req, res, next) => {
    const perms = req._perms || await getPerms(req.user.id);
    req._perms = perms;
    if (!perms.admin && !perms.Pode_Emitir_NF) {
        return res.status(403).json({ error: 'Sem permissão para emitir notas fiscais.' });
    }
    next();
};

// A NF de DEVOLUÇÃO faz parte do fluxo de devolução: quem pode registrar a devolução
// (Caixa) precisa poder disparar a emissão automática e imprimir a DANFE dela — senão
// o registro passa e a nota fica presa num 403 silencioso.
const checkEmitirDevolucao = async (req, res, next) => {
    const perms = req._perms || await getPerms(req.user.id);
    req._perms = perms;
    if (!perms.admin && !perms.Pode_Emitir_NF && !perms.Pode_Fazer_Devolucao) {
        return res.status(403).json({ error: 'Sem permissão para emitir a NF de devolução.' });
    }
    next();
};

const checkVerOuDevolucao = async (req, res, next) => {
    const perms = req._perms || await getPerms(req.user.id);
    req._perms = perms;
    if (!perms.admin && !perms.Pode_Acessar_Notas_Fiscais && !perms.Pode_Fazer_Devolucao) {
        return res.status(403).json({ error: 'Sem permissão para acessar as notas fiscais.' });
    }
    next();
};

// Devolução a fornecedor mora em Notas Recebidas: quem acessa aquela tela também abre a DANFE e o XML,
// mas SÓ desse tipo de nota — as demais continuam com a permissão de sempre (`base`).
const comDevolucaoFornecedor = (base) => async (req, res, next) => {
    try {
        const perms = req._perms || await getPerms(req.user.id);
        req._perms = perms;
        if (perms.Pode_Acessar_Notas_Recebidas) {
            const nota = await prisma.notaFiscalApp.findUnique({ where: { id: req.params.id }, select: { tipo: true } });
            if (nota?.tipo === 'DEVOLUCAO_FORNECEDOR') return next();
        }
        return base(req, res, next);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
};

// GET /api/notas-fiscais/fila?de=YYYY-MM-DD&ate=YYYY-MM-DD — pedidos do período com o
// estado da nota de cada um (sem nota / processando / autorizada / erro / emitida no CA).
router.get('/fila', checkVer, async (req, res) => {
    try {
        await emissao.sincronizarEventos(); // aplica webhooks pendentes antes de listar

        const de = req.query.de ? new Date(`${req.query.de}T00:00:00-03:00`) : null;
        const ate = req.query.ate ? new Date(`${req.query.ate}T23:59:59-03:00`) : null;
        const ambiente = focusNfe.ambiente();
        const prefixo = `nf-${ambiente === 'producao' ? 'p' : 'h'}-`;

        // Devolvido por inteiro antes da entrega e sem documento emitido: não há venda para
        // faturar — fora da fila. Com nota autorizada/processando/cancelada continua listado.
        const semVendaParaFaturar = {
            NOT: {
                AND: [
                    await elegibilidade.whereDevolvidoAntesDaEntrega(),
                    { nfeChave: null },
                    { notasFiscaisApp: { none: { ref: { startsWith: prefixo }, status: { in: ['AUTORIZADO', 'PROCESSANDO', 'CANCELADO'] } } } },
                ],
            },
        };

        // Backstop bem acima de qualquer mês real (~600 pedidos/mês) — um mês inteiro
        // precisa caber, senão as notas do começo do período somem da tela sem aviso.
        const LIMITE = 2000;
        const pedidos = await prisma.pedido.findMany({
            where: {
                especial: false,
                cancelado: false, // pedido cancelado no app não entra na fila de emissão
                statusEnvio: { not: 'EXCLUIDO' },
                numero: { not: null },
                // ⚠️ DOIS `OR` no mesmo objeto se atropelam em silêncio (o segundo
                // sobrescreve o primeiro) — por isso os dois vão como termos do AND.
                AND: [
                    // Cancelado/excluído na era Conta Azul não entra (venda que não
                    // aconteceu aparecia como "Sem nota" com botão de emitir).
                    // situacaoCA é nullable e `notIn` do Prisma EXCLUI linhas null.
                    { OR: [{ situacaoCA: null }, { situacaoCA: { notIn: ['CANCELADO', 'EXCLUIDO'] } }] },
                    // Venda entra sempre; bonificação só a marcada "com nota" (09/2026).
                    // A BN# "sem nota" NUNCA aparece aqui — não é o escritório que decide
                    // o que quem criou o pedido já decidiu.
                    { OR: [{ bonificacao: false }, { bonificacao: true, nfBonificacao: true }] },
                    semVendaParaFaturar,
                ],
                ...(de || ate ? { dataVenda: { ...(de ? { gte: de } : {}), ...(ate ? { lte: ate } : {}) } } : {}),
            },
            include: {
                // Indicador + IE só alimentam `cliente.ieNota` (CNPJ sem IE e sem isento) — a IE em si não sai na resposta
                cliente: { select: { UUID: true, Nome: true, Documento: true, Indicador_Inscricao_Estadual: true, fiscal: { select: { inscricaoEstadual: true } } } },
                itens: { select: { quantidade: true, valor: true } },
                notasFiscaisApp: true,
                avisosConversao: { select: { numeroAntigo: true }, orderBy: { createdAt: 'desc' }, take: 1 },
            },
            orderBy: { numero: 'desc' },
            take: LIMITE,
        });

        // ESPECIAL CONVERTIDO sem nota entra SEMPRE na fila, mesmo fora do período filtrado
        // (a tela abre em "Hoje"; o ZZ vendido dias antes e convertido hoje não pode sumir).
        // Mesmos critérios da fila + ainda sem nota no ambiente atual e sem nota do CA.
        const idsDoPeriodo = new Set(pedidos.map(p => p.id));
        const convertidosPendentes = await prisma.pedido.findMany({
            where: {
                especial: false,
                cancelado: false,
                statusEnvio: { not: 'EXCLUIDO' },
                numero: { not: null },
                nfeChave: null,
                avisosConversao: { some: {} },
                notasFiscaisApp: { none: { ref: { startsWith: prefixo } } },
                AND: [
                    { OR: [{ situacaoCA: null }, { situacaoCA: { notIn: ['CANCELADO', 'EXCLUIDO'] } }] },
                    semVendaParaFaturar,
                ],
                ...(idsDoPeriodo.size > 0 ? { id: { notIn: [...idsDoPeriodo] } } : {}),
            },
            include: {
                // Indicador + IE só alimentam `cliente.ieNota` (CNPJ sem IE e sem isento) — a IE em si não sai na resposta
                cliente: { select: { UUID: true, Nome: true, Documento: true, Indicador_Inscricao_Estadual: true, fiscal: { select: { inscricaoEstadual: true } } } },
                itens: { select: { quantidade: true, valor: true } },
                notasFiscaisApp: true,
                avisosConversao: { select: { numeroAntigo: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 1 },
            },
            orderBy: { numero: 'desc' },
            take: 200,
        });
        // conversão mais recente primeiro
        const dataConv = (p) => (p.avisosConversao?.[0]?.createdAt ? new Date(p.avisosConversao[0].createdAt).getTime() : 0);
        convertidosPendentes.sort((a, b) => dataConv(b) - dataConv(a));
        pedidos.unshift(...convertidosPendentes); // convertidos pendentes primeiro

        const resposta = pedidos.map(p => {
            const doc = String(p.cliente?.Documento || '').replace(/[^0-9A-Za-z]/g, '');
            const total = p.itens.reduce((s, i) => s + Math.round(Number(i.quantidade) * Number(i.valor) * 100) / 100, 0);
            const nota = p.notasFiscaisApp.find(n => n.ref === `${prefixo}${p.id}`) || null;
            // A bonificação só pode emitir depois de APROVADA (é a aprovação que baixa o
            // estoque dela). Antes disso a linha aparece na fila, mas com o motivo do
            // bloqueio — para o Financeiro saber que falta alguém aprovar, e não achar
            // que a nota sumiu.
            const bloqueioEmissao = (p.bonificacao && p.statusEnvio !== 'RECEBIDO') ? 'AGUARDANDO_APROVACAO' : null;
            return {
                id: p.id,
                numero: p.numero,
                dataVenda: p.dataVenda,
                total: Math.round(total * 100) / 100,
                tipoPagamento: p.tipoPagamento,
                // Tipo e RÓTULO JÁ FORMATADO ('#12480' / 'BN#61') — o front não monta prefixo.
                tipo: p.bonificacao ? 'BONIFICACAO' : 'VENDA',
                rotulo: `${p.bonificacao ? 'BN#' : '#'}${p.numero}`,
                bonificacao: p.bonificacao,
                nfBonificacao: p.nfBonificacao,
                marcadaPor: p.nfBonificacaoDefinidaPorNome
                    ? { nome: p.nfBonificacaoDefinidaPorNome, em: p.nfBonificacaoDefinidaEm }
                    : null,
                // Campos opcionais novos: pedido que nasceu especial (ZZ#) e foi convertido.
                convertidoDeEspecial: (p.avisosConversao || []).length > 0,
                numeroEspecialOrigem: p.avisosConversao?.[0]?.numeroAntigo ?? null,
                podeEmitir: !bloqueioEmissao,
                bloqueioEmissao,
                cliente: {
                    // (12/2026, aditivo) id do cliente — a tela linka a ficha `/clientes/:uuid` dos CNPJs pendentes.
                    uuid: p.cliente?.UUID || null,
                    nome: p.cliente?.Nome || '—',
                    documento: p.cliente?.Documento || null,
                    tipoDoc: /^\d{11}$/.test(doc) ? 'CPF' : 'CNPJ',
                    // (12/2026, aditivo) { ok, motivo, status }: ok:false = CNPJ sem IE e sem "isento" — com a chave
                    // `cadastro_ie_config.exigirNaNota` ligada a nota NÃO sai; a tela pode avisar antes do clique.
                    ieNota: ieNotaCliente(p.cliente),
                },
                notaCA: p.nfeChave ? { chave: p.nfeChave, numero: p.nfeNumero } : null,
                nota: nota && {
                    id: nota.id,
                    status: nota.status,
                    numero: nota.numero,
                    serie: nota.serie,
                    chave: nota.chave,
                    mensagemSefaz: nota.mensagemSefaz,
                    atualizadoEm: nota.atualizadoEm,
                },
            };
        });
        // truncado: o período pediu mais pedidos do que o backstop — a tela avisa o
        // usuário para escolher um período menor em vez de esconder notas em silêncio.
        // (12/2026, aditivo) espelho da chave `cadastro_ie_config.exigirNaNota` para QUALQUER usuário da fila (a rota
        // `GET /config-notas/cadastro-ie` é só admin): com ela ligada o "Emitir todas" pula os CNPJs `ieNota.ok === false`.
        // Leitura fresca e FAIL-OPEN (erro/ausente = false) — o próprio service já engole a falha.
        const exigirIeNaNota = (await cadastroIeConfig.lerConfigFresca()).exigirNaNota === true;
        res.json({ ambiente, truncado: pedidos.length - convertidosPendentes.length === LIMITE, exigirIeNaNota, pedidos: resposta });
    } catch (e) {
        console.error('[NotasFiscais] fila:', e);
        res.status(500).json({ error: e.message });
    }
});

// GET /api/notas-fiscais/devolucoes?de=YYYY-MM-DD&ate=YYYY-MM-DD — aba "Devoluções" da tela
// Notas Fiscais: TODAS as devoluções do período (por Devolucao.dataDevolucao, fuso de Brasília)
// com a NF de devolução de cada uma (ref `nfd-<p|h>-<id>` do ambiente atual) e a situação
// calculada no servidor. SÓ LEITURA. Fica ANTES de qualquer rota `/:id...`.
router.get('/devolucoes', checkVer, async (req, res) => {
    try {
        try { await emissao.sincronizarEventos(); } // aplica webhooks pendentes antes de listar
        catch (e) { console.error('[NotasFiscais] devolucoes: falha ao sincronizar eventos:', e.message); }

        const de = req.query.de ? new Date(`${req.query.de}T00:00:00-03:00`) : null;
        const ate = req.query.ate ? new Date(`${req.query.ate}T23:59:59.999-03:00`) : null;
        if ((de && isNaN(de)) || (ate && isNaN(ate))) {
            return res.status(400).json({ error: 'Datas inválidas (use YYYY-MM-DD).' });
        }
        const where = {};
        if (de || ate) {
            where.dataDevolucao = {};
            if (de) where.dataDevolucao.gte = de;
            if (ate) where.dataDevolucao.lte = ate;
        }

        const LIMITE = 1000; // backstop — se bater, `truncado: true` e a tela avisa
        const itens = await prisma.devolucao.findMany({
            where,
            select: {
                id: true, numero: true, dataDevolucao: true, valorTotal: true, status: true,
                tipo: true, notaDevolucaoCA: true,
                cliente: { select: { Nome: true, Documento: true } },
                pedidoOriginal: { select: { id: true, numero: true, especial: true, bonificacao: true, nfeChave: true } },
            },
            orderBy: { dataDevolucao: 'desc' },
            take: LIMITE,
        });

        const amb = focusNfe.ambiente() === 'producao' ? 'p' : 'h';
        // Notas de devolução (ref nfd-) e notas de ORIGEM (ref nf-: venda ou bonificação) — 2 consultas, sem N+1.
        const refsDev = itens.map(d => `nfd-${amb}-${d.id}`);
        const refsOrigem = [...new Set(itens.map(d => d.pedidoOriginal?.id).filter(Boolean))].map(id => `nf-${amb}-${id}`);
        const [notasDev, notasOrigem] = await Promise.all([
            refsDev.length ? prisma.notaFiscalApp.findMany({
                where: { ref: { in: refsDev } },
                select: { ref: true, id: true, status: true, numero: true, serie: true, chave: true, mensagemSefaz: true },
            }) : [],
            refsOrigem.length ? prisma.notaFiscalApp.findMany({
                where: { ref: { in: refsOrigem }, status: 'AUTORIZADO' },
                select: { ref: true, tipo: true },
            }) : [],
        ]);
        const porRef = new Map(notasDev.map(n => [n.ref, n]));
        const origemAutorizada = new Map(notasOrigem.map(n => [n.ref, n])); // ref -> nota (venda ou bonificação)

        const devolucoes = itens.map(d => {
            const ped = d.pedidoOriginal || null;
            const notaReg = porRef.get(`nfd-${amb}-${d.id}`) || null;
            const nota = notaReg ? {
                id: notaReg.id, status: notaReg.status, numero: notaReg.numero ?? null,
                serie: notaReg.serie ?? null, chave: notaReg.chave ?? null, mensagemSefaz: notaReg.mensagemSefaz ?? null,
            } : null;
            const prefixoRotulo = ped?.bonificacao ? 'BN#' : (ped?.especial ? 'ZZ#' : '#');

            // ESPELHA as travas de focusNfeEmissaoService.emitirDevolucao (mesma ordem).
            // Se mudar lá, mudar aqui. É só EXIBIÇÃO — a autoridade é emitirDevolucao.
            let motivoNaoEmite = null;
            let bloqueioEmissao = null; // não é "nunca emite", mas hoje não dá para emitir
            if (d.status !== 'ATIVA') {
                motivoNaoEmite = 'Devolução revertida';
            } else if (ped?.bonificacao) {
                if (ped.especial) motivoNaoEmite = 'Pedido especial não gera nota';
                else if (d.notaDevolucaoCA) motivoNaoEmite = `Já tem nota antiga do Conta Azul nº ${d.notaDevolucaoCA}`;
                else if (!origemAutorizada.get(`nf-${amb}-${ped.id}`) || origemAutorizada.get(`nf-${amb}-${ped.id}`).tipo !== 'BONIFICACAO') {
                    motivoNaoEmite = 'Bonificação sem nota: devolução não gera nota';
                }
            } else if (d.tipo === 'ESPECIAL' || ped?.especial) {
                motivoNaoEmite = 'Pedido especial não gera nota';
            } else if (d.notaDevolucaoCA) {
                motivoNaoEmite = `Já tem nota antiga do Conta Azul nº ${d.notaDevolucaoCA}`;
            } else if (ped && !origemAutorizada.get(`nf-${amb}-${ped.id}`) && !ped.nfeChave) {
                bloqueioEmissao = 'A NF-e original da venda não foi encontrada';
            }

            let situacaoNf;
            if (nota && ['AUTORIZADO', 'PROCESSANDO'].includes(nota.status)) {
                situacaoNf = nota.status === 'AUTORIZADO' ? 'AUTORIZADA' : 'PROCESSANDO';
                motivoNaoEmite = null; // nota viva vence qualquer outro motivo
            } else if (motivoNaoEmite) {
                situacaoNf = 'NAO_EMITE';
            } else if (nota && nota.status === 'CANCELADO') {
                situacaoNf = 'CANCELADA';
            } else if (nota) { // ERRO | DENEGADO | outro
                situacaoNf = 'REJEITADA';
            } else {
                situacaoNf = 'SEM_NOTA';
            }
            const podeEmitir = ['SEM_NOTA', 'REJEITADA', 'CANCELADA'].includes(situacaoNf) && !bloqueioEmissao;

            return {
                id: d.id,
                numero: d.numero ?? null,
                pedido: ped ? { id: ped.id, numero: ped.numero ?? null, rotulo: `${prefixoRotulo}${ped.numero ?? ''}` } : null,
                cliente: { nome: d.cliente?.Nome || '—', documento: d.cliente?.Documento || null },
                dataDevolucao: d.dataDevolucao,
                valorTotal: Number(d.valorTotal),
                status: d.status,
                nota,
                situacaoNf,
                motivoNaoEmite,
                bloqueioEmissao,
                podeEmitir,
            };
        });
        res.json({ devolucoes, total: devolucoes.length, truncado: itens.length === LIMITE });
    } catch (e) {
        console.error('[NotasFiscais] devolucoes:', e);
        res.status(500).json({ error: e.message });
    }
});

// POST /api/notas-fiscais/emitir/:pedidoId — emite (ou reemite após rejeição).
router.post('/emitir/:pedidoId', checkEmitir, async (req, res) => {
    try {
        const nota = await emissao.emitirVenda(req.params.pedidoId);
        res.json({ ok: true, nota });
    } catch (e) {
        // Cadastro a corrigir (11/2026): 403 no formato do contrato (nada foi gravado nem enviado à Focus)
        if (e.codigo === 'CADASTRO_A_CORRIGIR' && e.payload) return res.status(403).json(e.payload);
        res.status(400).json({ error: e.message });
    }
});

// POST /api/notas-fiscais/emitir-devolucao/:devolucaoId — NF-e de devolução de venda
// (só devolução de pedido COM nota; especial não gera NF).
router.post('/emitir-devolucao/:devolucaoId', checkEmitirDevolucao, async (req, res) => {
    try {
        const nota = await emissao.emitirDevolucao(req.params.devolucaoId);
        res.json({ ok: true, nota });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

// GET /api/notas-fiscais/xmls-zip?de=YYYY-MM-DD&ate=YYYY-MM-DD — ZIP com os XMLs do período
// (notas do app + notas antigas do CA já copiadas/localizáveis) para enviar à contabilidade.
router.get('/xmls-zip', checkVer, async (req, res) => {
    try {
        const { de, ate } = req.query;
        if (!de || !ate) return res.status(400).json({ error: 'Informe ?de=YYYY-MM-DD&ate=YYYY-MM-DD' });
        const ini = new Date(`${de}T00:00:00-03:00`);
        const fim = new Date(`${ate}T23:59:59-03:00`);
        const AdmZip = require('adm-zip');
        const xmlNfeService = require('../services/xmlNfeService');
        const zip = new AdmZip();
        const erros = [];

        // Notas emitidas pelo app (venda e devolução) autorizadas no período
        const notasApp = await prisma.notaFiscalApp.findMany({
            where: { status: 'AUTORIZADO', ambiente: 'producao', atualizadoEm: { gte: ini, lte: fim } },
            include: { pedido: { select: { numero: true } }, notaEntrada: { select: { numero: true } } },
        });
        for (const n of notasApp) {
            try {
                const xml = await xmlNfeService.obterXmlNotaApp(n.id);
                const rotulo = n.tipo === 'DEVOLUCAO' ? 'devolucao' : n.tipo === 'BONIFICACAO' ? 'bonificacao' : 'venda';
                const nome = n.tipo === 'DEVOLUCAO_FORNECEDOR'
                    ? `nfe-${n.numero || n.ref}-devolucao-fornecedor-entrada-${n.notaEntrada?.numero || ''}.xml`
                    : `nfe-${n.numero || n.ref}-${rotulo}-pedido-${n.pedido?.numero || ''}.xml`;
                zip.addFile(nome, Buffer.from(xml, 'utf8'));
            } catch (e) {
                erros.push(`NF ${n.numero || n.ref}: ${e.message}`);
            }
        }

        // Notas antigas do CA cujos pedidos são do período (chave em cache)
        const pedidosCA = await prisma.pedido.findMany({
            where: { nfeChave: { not: null }, dataVenda: { gte: ini, lte: fim } },
            select: { numero: true, nfeChave: true, nfeNumero: true },
        });
        for (const p of pedidosCA) {
            try {
                const xml = await xmlNfeService.obterXmlNotaCA(p.nfeChave);
                zip.addFile(`nfe-${p.nfeNumero || p.nfeChave}-venda-ca-pedido-${p.numero || ''}.xml`, Buffer.from(xml, 'utf8'));
            } catch (e) {
                erros.push(`NF antiga ${p.nfeNumero || ''} (pedido ${p.numero}): ${e.message}`);
            }
        }

        if (erros.length) zip.addFile('_avisos.txt', Buffer.from(`XMLs que não puderam ser incluídos:\n${erros.join('\n')}\n`, 'utf8'));
        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="xmls-nfe-${de}-a-${ate}.zip"`);
        res.send(zip.toBuffer());
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/notas-fiscais/:id/consultar — força atualização de status na Focus.
router.post('/:id/consultar', checkVer, async (req, res) => {
    try {
        const nota = await emissao.consultarAtualizar(req.params.id);
        res.json({ nota });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

// GET /api/notas-fiscais/:id/danfe — PDF no layout do app (mesmo gerador das notas do CA).
// GET /api/notas-fiscais/:id/xml — XML autorizado (nfeProc).
async function baixar(req, res, qual) {
    const nota = await prisma.notaFiscalApp.findUnique({ where: { id: req.params.id } });
    if (!nota) return res.status(404).json({ error: 'Nota não encontrada.' });
    if (nota.status !== 'AUTORIZADO' && nota.status !== 'CANCELADO') {
        return res.status(400).json({ error: `Nota ainda "${nota.status}" — arquivo disponível só após autorização.` });
    }
    // DANFE: PDF oficial da Focus PRIMEIRO (NT 2026.010 — o nosso gerador não desenha o layout novo). Vem do cache em disco
    // sem precisar do XML nem da Focus no ar; só se não houver PDF oficial é que busca o XML e cai no gerador próprio.
    if (qual === 'danfe') {
        const oficial = await require('../services/danfePdfService').danfeOficialFocus({ nota, chave: nota.chave });
        if (oficial.pdf) {
            res.setHeader('Content-Type', 'application/pdf');
            return res.send(oficial.pdf);
        }
    }
    const caminho = nota.caminhoXml || (await emissao.consultarAtualizar(nota.id)).caminhoXml;
    if (!caminho) return res.status(404).json({ error: 'XML ainda não disponível na Focus.' });
    const xml = (await focusNfe.baixarArquivo(caminho)).toString('utf8');
    if (qual === 'xml') {
        res.setHeader('Content-Type', 'application/xml');
        res.setHeader('Content-Disposition', `attachment; filename="nfe-${nota.numero || nota.ref}.xml"`);
        return res.send(xml);
    }
    const { gerarPDF } = require('@alexssmusica/node-pdf-nfe');
    const path = require('path');
    const fs = require('fs');
    const pathLogo = path.join(__dirname, '../assets/logo-danfe.png');
    const doc = await gerarPDF(xml, fs.existsSync(pathLogo) ? { pathLogo } : {});
    res.setHeader('Content-Type', 'application/pdf');
    doc.pipe(res);
}

router.get('/:id/danfe', comDevolucaoFornecedor(checkVerOuDevolucao), (req, res) => {
    baixar(req, res, 'danfe').catch(e => res.status(500).json({ error: e.message }));
});
router.get('/:id/xml', comDevolucaoFornecedor(checkVer), (req, res) => {
    baixar(req, res, 'xml').catch(e => res.status(500).json({ error: e.message }));
});

// GET/POST /api/notas-fiscais/:id/email — "Enviar nota por e-mail" (sai pelo e-mail da Hardt (SMTP) com fallback na Focus). Mesma permissão da DANFE.
// Fica sob /notas-fiscais de propósito: é bloqueio fixo para o agente de IA.
function responderErroEmail(res, e) {
    if (e instanceof notaEmail.ErroNotaEmail) return res.status(e.status).json({ error: e.message });
    console.error('[NotasFiscais] email:', e);
    return res.status(500).json({ error: 'Não foi possível concluir agora. Tente de novo em instantes.' });
}

router.get('/:id/email', checkVerOuDevolucao, async (req, res) => {
    try {
        res.json(await notaEmail.dadosParaEnvio(req.params.id));
    } catch (e) {
        responderErroEmail(res, e);
    }
});

router.post('/:id/email', checkVerOuDevolucao, async (req, res) => {
    try {
        res.json(await notaEmail.enviar(req.params.id, req.body?.emails, req.user));
    } catch (e) {
        responderErroEmail(res, e);
    }
});

module.exports = router;
