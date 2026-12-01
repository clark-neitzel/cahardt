const deliveryService = require('../services/deliveryService');
const entregaDiretaService = require('../services/entregaDiretaService');

const isAdmin = (req) => !!req.user?.permissoes?.admin;

// Erro de regra traz status e código; o resto não vaza texto técnico para a tela
const responderErro = (res, err, onde) => {
    console.error(`[Delivery] ${onde}:`, err.message);
    if (err.statusHttp) return res.status(err.statusHttp).json({ error: err.message, codigo: err.codigo });
    return res.status(500).json({ error: 'Não foi possível concluir agora. Atualize a tela e tente de novo.' });
};

// Janela de recebimento: no quadro (DELIVERY) vale a permissão do Delivery para "Entregue";
// no acerto das antigas (ACERTO), administrador ou quem pode editar o Caixa.
const recusaDoRecebimento = async (user, modo) => {
    if (modo === 'ACERTO') {
        return entregaDiretaService.podeAcertarCaixa(user?.permissoes) ? null
            : 'Só o administrador ou quem pode editar o Caixa pode lançar entregas antigas.';
    }
    const perm = await deliveryService.permissaoDoUsuario(user);
    if (!perm.podeVer) return 'Sem permissão para Delivery.';
    return perm.admin || perm.etapasPermitidas.includes('ENTREGUE') ? null : 'Sem permissão para mover para esta etapa.';
};

module.exports = {
    // ── Categorias ──
    listarCategorias: async (req, res) => {
        try {
            const lista = await deliveryService.listarCategorias();
            res.json(lista);
        } catch (err) {
            console.error('[Delivery] listarCategorias:', err.message);
            res.status(500).json({ error: err.message });
        }
    },

    salvarCategoria: async (req, res) => {
        try {
            if (!isAdmin(req)) return res.status(403).json({ error: 'Apenas administradores.' });
            const { ativo, categoriasComerciaisIds } = req.body;
            const payload = {};
            if (ativo !== undefined) {
                if (typeof ativo !== 'boolean') {
                    return res.status(400).json({ error: 'ativo deve ser true ou false.' });
                }
                payload.ativo = ativo;
            }
            if (categoriasComerciaisIds !== undefined) {
                if (categoriasComerciaisIds !== null && !Array.isArray(categoriasComerciaisIds)) {
                    return res.status(400).json({ error: 'categoriasComerciaisIds deve ser array ou null.' });
                }
                payload.categoriasComerciaisIds = categoriasComerciaisIds;
            }
            const out = await deliveryService.salvarCategoria(decodeURIComponent(req.params.nome), payload);
            res.json(out);
        } catch (err) {
            console.error('[Delivery] salvarCategoria:', err.message);
            res.status(500).json({ error: err.message });
        }
    },

    // ── Permissões ──
    listarPermissoes: async (req, res) => {
        try {
            if (!isAdmin(req)) return res.status(403).json({ error: 'Apenas administradores.' });
            const lista = await deliveryService.listarPermissoes();
            res.json(lista);
        } catch (err) {
            console.error('[Delivery] listarPermissoes:', err.message);
            res.status(500).json({ error: err.message });
        }
    },

    salvarPermissao: async (req, res) => {
        try {
            if (!isAdmin(req)) return res.status(403).json({ error: 'Apenas administradores.' });
            const { podeVer, etapasPermitidas } = req.body;
            const out = await deliveryService.salvarPermissao(req.params.vendedorId, { podeVer, etapasPermitidas });
            res.json(out);
        } catch (err) {
            console.error('[Delivery] salvarPermissao:', err.message);
            res.status(500).json({ error: err.message });
        }
    },

    // ── Permissão efetiva do usuário atual ──
    minhaPermissao: async (req, res) => {
        try {
            const perm = await deliveryService.permissaoDoUsuario(req.user);
            res.json(perm);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    },

    // ── Kanban ──
    listarPedidos: async (req, res) => {
        try {
            const perm = await deliveryService.permissaoDoUsuario(req.user);
            if (!perm.podeVer) return res.status(403).json({ error: 'Sem permissão para Delivery.' });
            const buckets = await deliveryService.listarPedidos(req.user);
            res.json({ ...buckets, minhaPermissao: perm });
        } catch (err) {
            console.error('[Delivery] listarPedidos:', err.message);
            res.status(500).json({ error: err.message });
        }
    },

    reenviar: async (req, res) => {
        try {
            const out = await deliveryService.reenviarNotificacao({ pedidoId: req.params.pedidoId, user: req.user });
            res.json(out);
        } catch (err) {
            res.status(400).json({ error: err.message });
        }
    },

    previaMensagem: async (req, res) => {
        try {
            const out = await deliveryService.previaMensagem({ pedidoId: req.params.pedidoId, user: req.user });
            res.json(out);
        } catch (err) {
            const msg = err.message || 'Erro ao montar prévia.';
            const status = msg === 'Pedido não está no fluxo.' ? 400 : (msg === 'Sem permissão para Delivery.' ? 403 : 400);
            res.status(status).json({ error: msg });
        }
    },

    setHoraEntrega: async (req, res) => {
        try {
            const out = await deliveryService.setHoraEntrega({
                pedidoId: req.params.pedidoId,
                horaEntrega: req.body?.horaEntrega,
                user: req.user
            });
            res.json(out);
        } catch (err) {
            console.error('[Delivery] setHoraEntrega:', err.message);
            res.status(err.statusHttp || 400).json({ error: err.message });
        }
    },

    diagnosticar: async (req, res) => {
        try {
            const out = await deliveryService.diagnosticar(req.params.numeroOuId);
            res.json(out);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    },

    setSilenciarWhatsapp: async (req, res) => {
        try {
            const { silenciar } = req.body;
            const out = await deliveryService.setSilenciarWhatsapp({
                pedidoId: req.params.pedidoId,
                silenciar: !!silenciar,
                user: req.user
            });
            res.json(out);
        } catch (err) {
            console.error('[Delivery] setSilenciarWhatsapp:', err.message);
            res.status(400).json({ error: err.message });
        }
    },

    moverEtapa: async (req, res) => {
        try {
            const { novaEtapa, avisar, recebimento } = req.body;
            // `avisar` é opcional; se vier, tem que ser boolean (a escolha deste movimento vence o flag do card)
            if (avisar !== undefined && typeof avisar !== 'boolean') {
                return res.status(400).json({ error: 'avisar deve ser true ou false.' });
            }
            if (recebimento !== undefined && recebimento !== null
                && (typeof recebimento !== 'object' || !Array.isArray(recebimento.pagamentos || []))) {
                return res.status(400).json({ error: 'recebimento deve ser { pagamentos: [] }.' });
            }
            const out = await deliveryService.moverEtapa({
                pedidoId: req.params.pedidoId,
                novaEtapa,
                avisar,
                recebimento,
                user: req.user
            });
            res.json(out);
        } catch (err) {
            console.error('[Delivery] moverEtapa:', err.message);
            // Falha de banco não vai com texto técnico para a tela
            if (!err.statusHttp && err.clientVersion) {
                return res.status(500).json({ error: 'Não foi possível concluir agora. Atualize a tela e tente de novo.' });
            }
            res.status(err.statusHttp || 400).json({ error: err.message, ...(err.codigo && err.statusHttp ? { codigo: err.codigo } : {}) });
        }
    },

    // ── Entrega sem carga × Caixa ──
    recebimento: async (req, res) => {
        try {
            const modo = String(req.query.modo || 'DELIVERY').toUpperCase() === 'ACERTO' ? 'ACERTO' : 'DELIVERY';
            const recusa = await recusaDoRecebimento(req.user, modo);
            if (recusa) return res.status(403).json({ error: recusa, codigo: 'SEM_PERMISSAO' });
            res.json(await entregaDiretaService.recebimentoParaTela({
                pedidoId: req.params.pedidoId, modo, usuario: req.user,
                recebedorId: typeof req.query.usuarioId === 'string' ? req.query.usuarioId : null
            }));
        } catch (err) { responderErro(res, err, 'recebimento'); }
    },

    lancarNoCaixa: async (req, res) => {
        try {
            const recusa = await recusaDoRecebimento(req.user, 'ACERTO');
            if (recusa) return res.status(403).json({ error: recusa, codigo: 'SEM_PERMISSAO' });
            const { usuarioId, pagamentos } = req.body || {};
            if (typeof usuarioId !== 'string' || !usuarioId) {
                return res.status(400).json({ error: 'Escolha quem recebeu.', codigo: 'RECEBEDOR_INVALIDO' });
            }
            res.json(await entregaDiretaService.registrar({
                pedidoId: req.params.pedidoId, modo: 'ACERTO', ator: req.user, recebedorId: usuarioId,
                pagamentos: pagamentos || []
            }));
        } catch (err) { responderErro(res, err, 'lancarNoCaixa'); }
    },

    entregaDireta: async (req, res) => {
        try {
            res.json(await entregaDiretaService.desfazerParaTela({ pedidoId: req.params.pedidoId, usuario: req.user }));
        } catch (err) { responderErro(res, err, 'entregaDireta'); }
    },

    desfazerEntrega: async (req, res) => {
        try {
            res.json(await entregaDiretaService.desfazer({
                pedidoId: req.params.pedidoId, usuario: req.user, motivo: req.body?.motivo
            }));
        } catch (err) { responderErro(res, err, 'desfazerEntrega'); }
    }
};
