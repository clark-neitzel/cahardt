/**
 * Conciliação bancária — importar extrato OFX e bater com as baixas do app.
 * Permissão: admin ou Pode_Acessar_Financeiro_Gerencial (mesma dos relatórios gerenciais).
 */

const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const multer = require('multer');
const prisma = require('../config/database');
const verificarAuth = require('../middlewares/authMiddleware');
const conciliacaoService = require('../services/conciliacaoBancariaService');
const asaasExtratoService = require('../services/asaasExtratoService');

const uploadOfx = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const getPerms = async (userId) => {
    const vendedor = await prisma.vendedor.findUnique({
        where: { id: userId },
        select: { permissoes: true }
    });
    return typeof vendedor?.permissoes === 'string'
        ? JSON.parse(vendedor.permissoes)
        : (vendedor?.permissoes || {});
};

const checkAcesso = async (req, res, next) => {
    const perms = req._perms || await getPerms(req.user.id);
    req._perms = perms;
    if (!perms.admin && !perms.Pode_Acessar_Financeiro_Gerencial) {
        return res.status(403).json({ error: 'Sem permissão para acessar a conciliação bancária.' });
    }
    next();
};

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const validarPeriodo = (req, res) => {
    const { de, ate } = req.query.de ? req.query : req.body;
    if (!YMD.test(String(de)) || !YMD.test(String(ate))) {
        res.status(400).json({ error: 'Informe de e ate no formato YYYY-MM-DD.' });
        return null;
    }
    if (String(ate) < String(de)) {
        res.status(400).json({ error: 'A data final precisa ser maior ou igual à inicial.' });
        return null;
    }
    return { de: String(de), ate: String(ate) };
};

// ── POST /importar — sobe um extrato OFX ou PDF do Conta Azul (campo "arquivo") ──
// O tipo é detectado pelos bytes do arquivo (PDF começa com "%PDF"), não pela extensão.
router.post('/importar', verificarAuth, checkAcesso, uploadOfx.single('arquivo'), async (req, res) => {
    try {
        const contaFinanceiraCaId = String(req.body.contaFinanceiraCaId || '').trim();
        if (!contaFinanceiraCaId) return res.status(400).json({ error: 'Escolha o banco/caixa do extrato.' });
        if (!req.file?.buffer) return res.status(400).json({ error: 'Envie o arquivo OFX ou PDF do extrato.' });

        // "forcar" só chega quando o usuário confirmou, na tela, que quer importar mesmo
        // o arquivo tendo sido recusado pela trava de conta errada.
        const forcar = req.body.forcar === '1' || req.body.forcar === 'true' || req.body.forcar === true;
        // Agente de IA nunca força a trava de conta errada (a tela de um humano é que confirma). Humano: nada muda.
        if (require('../config/agenteGuardas').recusarSeAgente(res, forcar, 'Importar o extrato com "forcar" ignora a trava de conta errada: não é permitido ao agente.')) return;
        // Impressão digital do arquivo: pega o MESMO arquivo subindo em duas contas.
        const hashArquivo = crypto.createHash('sha256').update(req.file.buffer).digest('hex');

        const ehPdf = req.file.buffer.slice(0, 5).toString('latin1').startsWith('%PDF');
        const resultado = ehPdf
            ? await conciliacaoService.importarPdf({
                contaFinanceiraCaId,
                nomeArquivo: req.file.originalname || 'extrato.pdf',
                buffer: req.file.buffer,
                criadoPorId: req.user.id,
                hashArquivo,
                forcar
            })
            : await conciliacaoService.importarOfx({
                contaFinanceiraCaId,
                nomeArquivo: req.file.originalname || 'extrato.ofx',
                // OFX de banco brasileiro vem em Latin1 — decodificar às cegas em UTF-8
                // corrompia os acentos ("D�B.TIT.COMPE").
                conteudo: conciliacaoService.decodificarOfx(req.file.buffer),
                criadoPorId: req.user.id,
                hashArquivo,
                forcar
            });
        const partes = [`${resultado.novos} lançamento(s) novo(s) importado(s)`];
        if (resultado.duplicados) partes.push(`${resultado.duplicados} já existiam`);
        if (resultado.atualizados) partes.push(`${resultado.atualizados} tiveram a descrição corrigida`);
        const onde = resultado.contaNome ? ` na conta ${resultado.contaNome}` : '';
        res.json({ message: `${partes.join(', ')}${onde}.`, ...resultado });
    } catch (error) {
        // 409 = trava de conta errada. Devolve o detalhe para a tela explicar e oferecer
        // "importar mesmo assim" (nada foi gravado).
        if (error.status === 409 && error.bloqueios) {
            return res.status(409).json({
                error: error.message,
                bloqueios: error.bloqueios,
                contaSugerida: error.contaSugerida || null,
                contaEscolhida: error.contaEscolhida || null,
                podeForcar: true
            });
        }
        console.error('Erro ao importar extrato:', error);
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Erro ao importar o extrato.' });
    }
});

// ── Extrato AUTOMÁTICO do Asaas ─────────────────────────────────────────
// O worker busca sozinho a cada 30 min; o botão da tela é para quem não quer
// esperar. GET /asaas-info diz se a integração está de pé e qual conta é a do
// Asaas (a tela só mostra o botão nessa conta).
router.get('/asaas-info', verificarAuth, checkAcesso, async (req, res) => {
    try {
        res.json(await asaasExtratoService.info());
    } catch (error) {
        console.error('Erro no asaas-info:', error);
        res.status(500).json({ error: 'Erro ao consultar a integração do extrato Asaas.' });
    }
});

router.post('/sincronizar-asaas', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const r = await asaasExtratoService.sincronizar({ dias: Number(req.body?.dias) || 7 });
        if (!r.ok) return res.status(400).json({ error: r.motivo });
        const partes = [`${r.novos} lançamento(s) novo(s) do Asaas`];
        if (r.duplicados) partes.push(`${r.duplicados} já estavam aqui`);
        if (r.conciliadosAuto) partes.push(`${r.conciliadosAuto} conciliado(s) automaticamente`);
        res.json({ message: `${partes.join(', ')}.`, ...r });
    } catch (error) {
        console.error('Erro ao sincronizar extrato Asaas:', error);
        res.status(error.statusCode || error.status || 500)
            .json({ error: error.message || 'Erro ao buscar o extrato no Asaas.' });
    }
});

// ── GET /lancamentos?contaId&de&ate&status — extrato + sugestões + resumo ──
router.get('/lancamentos', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const periodo = validarPeriodo(req, res);
        if (!periodo) return;
        const contaId = String(req.query.contaId || '').trim();
        if (!contaId) return res.status(400).json({ error: 'Escolha o banco/caixa.' });
        const status = req.query.status ? String(req.query.status).toUpperCase() : 'todos';
        const dados = await conciliacaoService.listar({
            contaFinanceiraCaId: contaId,
            de: periodo.de,
            ate: periodo.ate,
            status: ['PENDENTE', 'PARCIAL', 'CONCILIADO', 'IGNORADO'].includes(status) ? status : 'todos'
        });
        res.json(dados);
    } catch (error) {
        console.error('Erro ao listar lançamentos do extrato:', error);
        res.status(500).json({ error: 'Erro ao listar o extrato.' });
    }
});

// ── POST /conciliar-auto — fecha sozinho os pendentes com exatamente 1 candidato ──
router.post('/conciliar-auto', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const periodo = validarPeriodo(req, res);
        if (!periodo) return;
        const contaId = String(req.body.contaId || '').trim();
        if (!contaId) return res.status(400).json({ error: 'Escolha o banco/caixa.' });
        const r = await conciliacaoService.conciliarAutomatico({
            contaFinanceiraCaId: contaId,
            de: periodo.de,
            ate: periodo.ate,
            userId: req.user.id
        });
        res.json({
            message: r.conciliados > 0
                ? `${r.conciliados} lançamento(s) conciliado(s) automaticamente${r.restantes ? `; ${r.restantes} ficaram para revisão` : ''}.`
                : 'Nenhum lançamento pôde ser conciliado sozinho — revise as sugestões na lista.',
            ...r
        });
    } catch (error) {
        console.error('Erro na conciliação automática:', error);
        res.status(500).json({ error: 'Erro na conciliação automática.' });
    }
});

// ── POST /identificar-debitos-ca — descobre no CA de quem é cada débito "sem nome" ──
// body: { contaId, de, ate }. Roda em segundo plano: varre as contas a pagar do CA,
// casa as baixas desta conta por (data, valor) e grava fornecedor/descrição/nota
// nos lançamentos pendentes. Só match ÚNICO (ambíguo fica de fora).
router.post('/identificar-debitos-ca', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const r = await conciliacaoService.identificarDebitosViaCA({
            contaFinanceiraCaId: String(req.body.contaId || '').trim(),
            de: req.body.de,
            ate: req.body.ate
        });
        res.json(r);
    } catch (error) {
        console.error('Erro ao identificar débitos via CA:', error);
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Erro ao identificar débitos.' });
    }
});

// ── POST /corrigir-conta-baixa — move uma baixa lançada no banco errado ──
// body: { tipo: 'PAGAR'|'RECEBER', pagamentoId, contaId }. Atualiza o app e, quando a
// baixa tem vínculo com o CA (idBaixaCA), atualiza a conta financeira LÁ também.
router.post('/corrigir-conta-baixa', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const r = await conciliacaoService.corrigirContaBaixa({
            tipo: String(req.body.tipo || '').toUpperCase() === 'RECEBER' ? 'RECEBER' : 'PAGAR',
            pagamentoId: String(req.body.pagamentoId || '').trim(),
            novaContaId: String(req.body.contaId || '').trim(),
            userId: req.user.id
        });
        res.json(r);
    } catch (error) {
        console.error('Erro ao corrigir conta da baixa:', error);
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Erro ao corrigir a conta da baixa.' });
    }
});

// ── GET /baixas-disponiveis?contaId&de&ate&tipo=CREDITO|DEBITO ──
// Baixas do app ainda livres (para o modal de conciliação em grupo).
router.get('/baixas-disponiveis', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const periodo = validarPeriodo(req, res);
        if (!periodo) return;
        const contaId = String(req.query.contaId || '').trim();
        if (!contaId) return res.status(400).json({ error: 'Escolha o banco/caixa.' });
        const tipo = String(req.query.tipo || '').toUpperCase();
        if (!['CREDITO', 'DEBITO'].includes(tipo)) return res.status(400).json({ error: 'Informe o tipo (CREDITO ou DEBITO).' });
        const baixas = await conciliacaoService.baixasDisponiveis({
            contaFinanceiraCaId: contaId,
            de: periodo.de,
            ate: periodo.ate,
            tipo,
            busca: req.query.busca || ''
        });
        res.json(baixas);
    } catch (error) {
        console.error('Erro ao listar baixas disponíveis:', error);
        res.status(500).json({ error: 'Erro ao listar as baixas disponíveis.' });
    }
});

// ── GET /motivos-diferenca — o que a diferença entre extrato e baixas pode ser ──
router.get('/motivos-diferenca', verificarAuth, checkAcesso, (req, res) => {
    res.json(conciliacaoService.MOTIVOS_DIFERENCA);
});

// ── POST /conciliar-unificado — a AÇÃO ÚNICA: "este lançamento do banco é isto" ──
// body: { lancamentoIds: [], parcelaPagarIds: [] (boletos em aberto → cria baixa),
//         pagamentoIds: [] (baixas já registradas → só amarra), metodoPagamento,
//         juros, multa, desconto, motivoDiferenca?, obsDiferenca? }
router.post('/conciliar-unificado', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const r = await conciliacaoService.conciliarUnificado({
            lancamentoIds: Array.isArray(req.body.lancamentoIds) ? req.body.lancamentoIds : [],
            parcelaPagarIds: Array.isArray(req.body.parcelaPagarIds) ? req.body.parcelaPagarIds : [],
            parcelaReceberIds: Array.isArray(req.body.parcelaReceberIds) ? req.body.parcelaReceberIds : [],
            pagamentoIds: Array.isArray(req.body.pagamentoIds) ? req.body.pagamentoIds : [],
            metodoPagamento: req.body.metodoPagamento || null,
            juros: req.body.juros,
            multa: req.body.multa,
            desconto: req.body.desconto,
            motivoDiferenca: req.body.motivoDiferenca || null,
            obsDiferenca: req.body.obsDiferenca || null,
            difTarifa: req.body.difTarifa,
            difJuros: req.body.difJuros,
            difDesconto: req.body.difDesconto,
            userId: req.user.id
        });
        res.json(r);
    } catch (error) {
        console.error('Erro ao conciliar:', error);
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Erro ao conciliar.' });
    }
});

// ── POST /:id/conciliar — vincula o lançamento à baixa escolhida ──
router.post('/:id/conciliar', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const r = await conciliacaoService.conciliar({
            lancamentoId: req.params.id,
            pagamentoParcelaId: req.body.pagamentoParcelaId || null,
            pagamentoParcelaPagarId: req.body.pagamentoParcelaPagarId || null,
            userId: req.user.id
        });
        res.json(r);
    } catch (error) {
        console.error('Erro ao conciliar lançamento:', error);
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Erro ao conciliar.' });
    }
});

// ── POST /:id/ignorar — tarifa, transferência interna etc. ──
router.post('/:id/ignorar', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const r = await conciliacaoService.ignorar({ lancamentoId: req.params.id, obs: req.body.obs, userId: req.user.id });
        res.json(r);
    } catch (error) {
        console.error('Erro ao ignorar lançamento:', error);
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Erro ao ignorar.' });
    }
});

// ── POST /confirmar-identificadas — confirma em lote os créditos IDENTIFICADOS ──
// body: { contaId, de, ate }. Identificado = "Venda NNNN" do extrato (PDF do CA) que é
// o pedido NNNN do app, com valor fechando exato ou exato+tarifa do boleto. Disparado
// pelo botão da tela; os que não fecham ficam para análise (devolvidos com motivo).
router.post('/confirmar-identificadas', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const r = await conciliacaoService.confirmarIdentificadas({
            contaFinanceiraCaId: String(req.body.contaId || '').trim(),
            de: req.body.de,
            ate: req.body.ate,
            userId: req.user.id
        });
        res.json(r);
    } catch (error) {
        console.error('Erro ao confirmar identificadas:', error);
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Erro ao confirmar as identificadas.' });
    }
});

// ── POST /:id/transferencia — dinheiro movido entre contas da própria empresa ──
// body: { outraContaId?, obs? } — outraContaId vazio = conta fora do sistema.
// Cria o registro TransferenciaConta (relatórios por conta) e marca o lançamento
// como TRANSFERENCIA (sai dos pendentes; "desfazer" apaga a transferência junto).
router.post('/:id/transferencia', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const r = await conciliacaoService.transferir({
            lancamentoId: req.params.id,
            outraContaId: req.body.outraContaId,
            obs: req.body.obs,
            userId: req.user.id
        });
        res.json(r);
    } catch (error) {
        console.error('Erro ao registrar transferência:', error);
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Erro ao registrar transferência.' });
    }
});

// ── GET /:id/desfazer-info — o que a janela "Desfazer" precisa mostrar antes de perguntar ──
// regra: ESCOLHER (saída 1↔1: manter ou estornar a baixa) | SO_ESTORNAR (vários títulos) | SIMPLES (o resto).
router.get('/:id/desfazer-info', verificarAuth, checkAcesso, async (req, res) => {
    try {
        res.json(await conciliacaoService.desfazerInfo(req.params.id));
    } catch (error) {
        console.error('Erro ao carregar o desfazer:', error);
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Erro ao carregar o desfazer.' });
    }
});

// ── POST /:id/desfazer — volta para pendente ──
// body (opcional): { acao: 'MANTER_BAIXA' | 'ESTORNAR_BAIXA', motivo }. Em SAÍDA conciliada, `acao` presente
// exige `motivo`; sem `acao` (app antigo/agente) o efeito é o de sempre: só solta a linha.
router.post('/:id/desfazer', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const r = await conciliacaoService.desfazer({
            lancamentoId: req.params.id, user: req.user,
            acao: req.body?.acao || null, motivo: req.body?.motivo || null
        });
        res.json(r);
    } catch (error) {
        console.error('Erro ao desfazer lançamento:', error);
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Erro ao desfazer.' });
    }
});

// ── Vários títulos / parcial (só saída do extrato ↔ Contas a Pagar) ──
const respErro = (res, error, msg) => res.status(error.status || 500).json({ error: error.status ? error.message : msg });

// GET /titulos-pagar-abertos?de&ate&condicoes&q&valor&tol&referencia — títulos em aberto (venc.)
router.get('/titulos-pagar-abertos', verificarAuth, checkAcesso, async (req, res) => {
    try {
        res.json(await conciliacaoService.titulosPagarAbertos({
            de: req.query.de, ate: req.query.ate, condicoes: req.query.condicoes,
            q: req.query.q, valor: req.query.valor, tol: req.query.tol, referencia: req.query.referencia
        }));
    } catch (error) {
        console.error('Erro ao listar títulos a pagar em aberto:', error);
        respErro(res, error, 'Erro ao listar os títulos em aberto.');
    }
});

// GET /opcoes-varios — condições (com "Não informado"/"Outros") e categorias dos filtros
router.get('/opcoes-varios', verificarAuth, checkAcesso, async (req, res) => {
    try {
        res.json(await conciliacaoService.opcoesVarios());
    } catch (error) {
        console.error('Erro ao montar opções do conciliar vários:', error);
        respErro(res, error, 'Erro ao carregar as opções.');
    }
});

// POST /:id/conciliar-varios { parcelaPagarIds, metodoPagamento?, valorConciliadoEsperado }
router.post('/:id/conciliar-varios', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const r = await conciliacaoService.conciliarVarios({
            lancamentoId: req.params.id,
            parcelaPagarIds: req.body.parcelaPagarIds,
            metodoPagamento: req.body.metodoPagamento,
            valorConciliadoEsperado: req.body.valorConciliadoEsperado,
            juros: req.body.juros,
            multa: req.body.multa,
            userId: req.user.id,
            user: req.user
        });
        res.json(r);
    } catch (error) {
        console.error('Erro ao conciliar vários títulos:', error);
        respErro(res, error, 'Erro ao conciliar os títulos.');
    }
});

// GET /:id/parciais — títulos já conciliados na linha (bloco "Já conciliado")
router.get('/:id/parciais', verificarAuth, checkAcesso, async (req, res) => {
    try {
        res.json(await conciliacaoService.parciaisDaLinha({ lancamentoId: req.params.id }));
    } catch (error) {
        console.error('Erro ao listar parciais:', error);
        respErro(res, error, 'Erro ao listar o que já foi conciliado.');
    }
});

// POST /:id/desfazer-titulo { pagamentoId } — estorna a baixa daquele título e recalcula a linha
router.post('/:id/desfazer-titulo', verificarAuth, checkAcesso, async (req, res) => {
    try {
        res.json(await conciliacaoService.desfazerTitulo({
            lancamentoId: req.params.id, pagamentoId: req.body.pagamentoId, user: req.user
        }));
    } catch (error) {
        console.error('Erro ao desfazer título:', error);
        respErro(res, error, 'Erro ao desfazer o título.');
    }
});

// ── GET /parcelas-pagar-abertas?valor=&busca=&de=&ate= — boletos EM ABERTO ──
// Janela de vencimento de/ate (padrão na tela: ±15 dias da data do débito, ajustável,
// como no Conta Azul). As que fecham com o valor do extrato vêm primeiro.
router.get('/parcelas-pagar-abertas', verificarAuth, checkAcesso, async (req, res) => {
    try {
        res.json(await conciliacaoService.parcelasPagarEmAberto({
            valor: req.query.valor,
            busca: req.query.busca,
            de: req.query.de,
            ate: req.query.ate
        }));
    } catch (error) {
        console.error('Erro ao listar parcelas a pagar em aberto:', error);
        res.status(500).json({ error: 'Erro ao listar as contas a pagar em aberto.' });
    }
});

// ── GET /parcelas-receber-abertas?valor=&busca=&de=&ate= — contas a RECEBER em aberto ──
// Espelho das a-pagar, para conciliar uma ENTRADA (PIX/transferência no banco/Asaas)
// dando a baixa ali mesmo. Janela de vencimento de/ate; as que batem no valor vêm 1º.
router.get('/parcelas-receber-abertas', verificarAuth, checkAcesso, async (req, res) => {
    try {
        res.json(await conciliacaoService.parcelasReceberEmAberto({
            valor: req.query.valor,
            busca: req.query.busca,
            de: req.query.de,
            ate: req.query.ate
        }));
    } catch (error) {
        console.error('Erro ao listar contas a receber em aberto:', error);
        res.status(500).json({ error: 'Erro ao listar as contas a receber em aberto.' });
    }
});

// ── GET /opcoes-despesa — fornecedores + categorias + formas de pagamento ──
// Serve o modal de "criar despesa" DA CONCILIAÇÃO. Fica aqui (e não em /contas-pagar)
// de propósito: a permissão tem que ser a MESMA da tela onde o botão aparece, senão
// quem concilia abriria um modal que não consegue salvar.
router.get('/opcoes-despesa', verificarAuth, checkAcesso, async (req, res) => {
    try {
        res.json(await conciliacaoService.opcoesDespesa());
    } catch (error) {
        console.error('Erro ao carregar opções da despesa:', error);
        res.status(500).json({ error: 'Erro ao carregar fornecedores/categorias.' });
    }
});

// ── POST /:id/criar-despesa — LANÇAR E CONCILIAR (E6) ──
// Cria a despesa JÁ PAGA (o dinheiro saiu do banco) com a data/valor/banco da linha E concilia a linha,
// tudo numa transação. Chamada repetida/simultânea na mesma linha: 1× 201, as demais 409 LINHA_JA_TRATADA.
// body: fornecedorId | (fornecedorNovo + fornecedorNovoDocumento?), descricao*, categoria*, competencia* (YYYY-MM[-DD]),
//       metodoPagamento*, dataVencimento?, juros?, multa?, observacoes?, numeroNota?, documentoBanco?
router.post('/:id/criar-despesa', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const r = await conciliacaoService.criarDespesaDoLancamento({
            lancamentoId: req.params.id,
            fornecedorId: req.body.fornecedorId || null,
            fornecedorNovo: req.body.fornecedorNovo || null,
            fornecedorNovoDocumento: req.body.fornecedorNovoDocumento || null,
            descricao: req.body.descricao,
            categoria: req.body.categoria,
            categoriaCaId: req.body.categoriaCaId,
            numeroNota: req.body.numeroNota,
            competencia: req.body.competencia,
            observacoes: req.body.observacoes,
            metodoPagamento: req.body.metodoPagamento,
            dataVencimento: req.body.dataVencimento,
            juros: req.body.juros,
            multa: req.body.multa,
            documentoBanco: req.body.documentoBanco,
            userId: req.user.id,
            user: req.user
        });
        res.status(201).json(r);
    } catch (error) {
        if (error.status && error.status < 500) console.warn('[Conciliação] lançar despesa recusado:', error.status, error.message);
        else console.error('Erro ao lançar despesa pela conciliação:', error);
        res.status(error.status || 500).json({
            error: error.status ? error.message : 'Erro ao lançar a despesa.',
            ...(error.codigo ? { codigo: error.codigo } : {})
        });
    }
});

// ── GET /opcoes-receita — clientes + categorias de receita + formas de pagamento ──
// Mesma permissão da tela (quem vê o botão "Cadastrar receita" consegue salvar).
router.get('/opcoes-receita', verificarAuth, checkAcesso, async (req, res) => {
    try {
        res.json(await conciliacaoService.opcoesReceita());
    } catch (error) {
        console.error('Erro ao carregar opções da receita:', error);
        res.status(500).json({ error: 'Erro ao carregar clientes/categorias.' });
    }
});

// ── POST /:id/criar-receita — CADASTRAR RECEITA E CONCILIAR (só ENTRADA do extrato) ──
// Cria a conta a receber avulsa JÁ RECEBIDA (sem pedido, venda ou NF) com a data/valor/banco da linha
// E concilia a linha, numa transação. Repetida/simultânea na mesma linha: 1× 201, as demais 409.
// body: clienteId*, descricao*, categoriaReceitaId*, competencia* (YYYY-MM[-DD]), metodoPagamento*,
//       observacoes?, documentoBanco?
router.post('/:id/criar-receita', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const r = await conciliacaoService.criarReceitaDoLancamento({
            lancamentoId: req.params.id,
            clienteId: req.body.clienteId,
            descricao: req.body.descricao,
            categoriaReceitaId: req.body.categoriaReceitaId,
            competencia: req.body.competencia,
            metodoPagamento: req.body.metodoPagamento,
            observacoes: req.body.observacoes,
            documentoBanco: req.body.documentoBanco,
            userId: req.user.id,
            user: req.user
        });
        res.status(201).json(r);
    } catch (error) {
        if (error.status && error.status < 500) console.warn('[Conciliação] cadastrar receita recusado:', error.status, error.message);
        else console.error('Erro ao cadastrar receita pela conciliação:', error);
        res.status(error.status || 500).json({
            error: error.status ? error.message : 'Erro ao cadastrar a receita.',
            ...(error.codigo ? { codigo: error.codigo } : {})
        });
    }
});

// ── POST /despesas-lote — lança em massa (tarifas repetidas) e já concilia ──
// body: { lancamentoIds:[], fornecedorId|fornecedorNovo, categoria, categoriaCaId, metodoPagamento }
// Cada saída selecionada vira sua própria despesa (mantém descrição + nº do doc do
// banco), já paga e conciliada. Fornecedor/categoria/forma valem para todas.
router.post('/despesas-lote', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const r = await conciliacaoService.criarDespesasLoteEConciliar({
            lancamentoIds: req.body.lancamentoIds,
            fornecedorId: req.body.fornecedorId || null,
            fornecedorNovo: req.body.fornecedorNovo || null,
            categoria: req.body.categoria,
            categoriaCaId: req.body.categoriaCaId,
            metodoPagamento: req.body.metodoPagamento,
            userId: req.user.id
        });
        res.status(201).json(r);
    } catch (error) {
        console.error('Erro ao lançar despesas em lote:', error);
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Erro ao lançar as despesas em lote.' });
    }
});

// ── GET /importacoes?contaId — histórico de arquivos importados ──
router.get('/importacoes', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const contaId = String(req.query.contaId || '').trim();
        if (!contaId) return res.status(400).json({ error: 'Escolha o banco/caixa.' });
        res.json(await conciliacaoService.listarImportacoes(contaId));
    } catch (error) {
        console.error('Erro ao listar importações:', error);
        res.status(500).json({ error: 'Erro ao listar as importações.' });
    }
});

// ── DELETE /importacoes/:id — desfaz uma importação inteira ──
// Conserto de "importei o arquivo errado": tira do extrato os lançamentos que ESTA
// importação trouxe. Só funciona enquanto nenhum deles foi conciliado/ignorado.
router.delete('/importacoes/:id', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const r = await conciliacaoService.removerImportacao({ importacaoId: req.params.id });
        res.json(r);
    } catch (error) {
        console.error('Erro ao remover importação:', error);
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Erro ao remover a importação.' });
    }
});

module.exports = router;
