const svc = require('../services/iaClienteService');

// Erros seguem no formato simples { error } (+ `code` quando a regra de negócio dá um código
// fechado, v1.6.0 — ex.: PROMOCAO_INVALIDA nos pedidos; aqui hoje nenhum, mas o padrão é o mesmo).
const erro = (res, e, ctx) => {
    console.error(`[IaCliente] ${ctx}:`, e.message);
    // e.status (v1.6.3): erro com código fechado pode declarar o status HTTP certo (ex.: 404
    // "cliente não encontrado"). Sem e.status, cai no 400 de sempre.
    res.status(e.status && e.status < 500 ? e.status : 400).json(e.code ? { error: e.message, code: e.code } : { error: e.message });
};

// Resposta dos 2 endpoints novos de local de entrega (padrão de gravarEnderecoPedido/acrescentarObservacaoPedido)
async function responderLocalEntrega(res, ctx, fn) {
    try { res.json(await fn()); }
    catch (e) {
        if (!e || !e.status) {
            console.error(`[IaLocalEntrega] ${ctx}: erro inesperado (${(e && (e.code || e.name)) || 'sem código'})`);
            return res.status(500).json({ error: 'Erro interno ao gravar o local de entrega.' });
        }
        console.error(`[IaLocalEntrega] ${ctx} (${e.codigo || e.status})`);
        res.status(e.status).json({
            error: e.message,
            ...(e.codigo ? { code: e.codigo } : {}),
            ...(e.candidatos ? { candidatos: e.candidatos } : {}),
        });
    }
}

module.exports = {
    reconhecerTelefone: async (req, res) => {
        try { res.json(await svc.reconhecerPorTelefone(req.body.telefone)); }
        catch (e) { erro(res, e, 'reconhecerTelefone'); }
    },
    historicoPedidos: async (req, res) => {
        try { res.json(await svc.historicoPedidos(req.body.telefone, req.body.limite, req.body.comItens === true)); }
        catch (e) { erro(res, e, 'historicoPedidos'); }
    },
    criarLead: async (req, res) => {
        try { res.json(await svc.criarLead(req.body)); }
        catch (e) { erro(res, e, 'criarLead'); }
    },
    buscar: async (req, res) => {
        try { res.json(await svc.buscarClientes(req.body.busca, req.body.limite)); }
        catch (e) { erro(res, e, 'buscar'); }
    },
    ficha: async (req, res) => {
        try { res.json(await svc.fichaPorDocumento(req.body.documento)); }
        catch (e) { erro(res, e, 'ficha'); }
    },
    // ── v1.6.0 ──
    produtosComprados: async (req, res) => {
        try { res.json(await svc.produtosComprados(req.body.telefone, { meses: req.body.meses })); }
        catch (e) { erro(res, e, 'produtosComprados'); }
    },
    // 🔒 SÓ PAINEL da equipe do bot — nunca tool da IA (ver iaConsultaRoutes.js).
    situacao: async (req, res) => {
        try { res.json(await svc.situacaoFinanceira(req.body.telefone)); }
        catch (e) { erro(res, e, 'situacao'); }
    },
    // v1.6.3 — 🔒 SÓ PAINEL, nunca tool da IA: grava (não libera) um WhatsApp no cadastro do
    // cliente, a partir da tela logada da equipe que vinculou a conversa manualmente.
    adicionarWhatsapp: async (req, res) => {
        try { res.json(await svc.adicionarWhatsapp(req.body.documento, req.body.whatsapp, req.body.origem)); }
        catch (e) { erro(res, e, 'adicionarWhatsapp'); }
    },
    // POST /cliente/pedido/endereco-entrega (v1.9.0) — grava endereço/link de UM pedido. Erros com `code` fechado
    // (TELEFONE_OBRIGATORIO, LINK_INVALIDO, RETIRADA, PEDIDO_EM_CARGA...) no formato simples { error, code }.
    gravarEnderecoPedido: async (req, res) => {
        try { res.json(await require('../services/iaEnderecoPedidoService').gravarEnderecoPedido(req.body)); }
        catch (e) {
            if (!e.status) {
                console.error('[IaCliente] gravarEnderecoPedido:', e);
                return res.status(500).json({ error: 'Erro interno ao gravar o endereço do pedido.' });
            }
            console.error(`[IaCliente] gravarEnderecoPedido (${e.codigo || e.status}):`, e.message);
            res.status(e.status).json({ error: e.message, ...(e.codigo ? { code: e.codigo } : {}) });
        }
    },
    // POST /cliente/pedido/observacao (v1.10.0) — acrescenta uma informação a UM pedido ainda não entregue. Erros
    // com `code` fechado no formato simples { error, code }; PEDIDO_AMBIGUO traz também `candidatos`. Sem WhatsApp.
    acrescentarObservacaoPedido: async (req, res) => {
        try { res.json(await require('../services/iaObservacaoPedidoService').acrescentarObservacao(req.body)); }
        catch (e) {
            if (!e.status) {
                console.error('[IaCliente] acrescentarObservacaoPedido:', e);
                return res.status(500).json({ error: 'Erro interno ao acrescentar a informação no pedido.' });
            }
            console.error(`[IaCliente] acrescentarObservacaoPedido (${e.codigo || e.status}):`, e.message);
            res.status(e.status).json({
                error: e.message,
                ...(e.codigo ? { code: e.codigo } : {}),
                ...(e.candidatos ? { candidatos: e.candidatos } : {}),
            });
        }
    },
    // v1.11.0 — local de entrega pela Ana. Erros com `code` fechado no formato simples { error, code }; PEDIDO_AMBIGUO traz também
    // `candidatos`. Sem `e.status` = 500 genérico em português (a mensagem interna nunca sai e o log não leva endereço nem telefone).
    cadastrarOutraLoja: async (req, res) => responderLocalEntrega(res, 'cadastrarOutraLoja', () => require('../services/iaLocalEntregaService').cadastrarOutraLoja(req.body)),
    alterarLocalPedido: async (req, res) => responderLocalEntrega(res, 'alterarLocalPedido', () => require('../services/iaLocalEntregaService').alterarLocalPedido(req.body)),
    // GET /cliente/pedido/:numero?telefone=...&fonte=PEDIDO|FILA — exige o telefone (mesma regra).
    pedidoPorNumero: async (req, res) => {
        try {
            const telefone = String(req.query.telefone || '').trim();
            if (!telefone) return res.status(400).json({ error: 'Informe o telefone do cliente (?telefone=).' });
            const numero = parseInt(req.params.numero, 10);
            if (!Number.isInteger(numero) || numero <= 0) return res.status(400).json({ error: 'Número do pedido inválido.' });
            res.json(await svc.pedidoPorNumero(telefone, numero, req.query.fonte || null));
        } catch (e) { erro(res, e, 'pedidoPorNumero'); }
    },
};
