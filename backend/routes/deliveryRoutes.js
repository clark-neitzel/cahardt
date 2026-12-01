const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/deliveryController');

// Config (admin)
router.get('/config/categorias', ctrl.listarCategorias);
router.patch('/config/categorias/:nome', ctrl.salvarCategoria);
router.get('/config/permissoes', ctrl.listarPermissoes);
router.put('/config/permissoes/:vendedorId', ctrl.salvarPermissao);

// Permissão do usuário atual
router.get('/me', ctrl.minhaPermissao);

// Diagnóstico
router.get('/debug/:numeroOuId', ctrl.diagnosticar);

// Kanban
router.get('/pedidos', ctrl.listarPedidos);
router.patch('/pedidos/:pedidoId/etapa', ctrl.moverEtapa);
router.patch('/pedidos/:pedidoId/silenciar-whatsapp', ctrl.setSilenciarWhatsapp);
router.patch('/pedidos/:pedidoId/hora-entrega', ctrl.setHoraEntrega);
router.post('/pedidos/:pedidoId/reenviar', ctrl.reenviar);
router.get('/pedidos/:pedidoId/previa-mensagem', ctrl.previaMensagem);

// Entrega sem carga × Caixa (permissão conferida em cada uma — ver docs CONTRATO-F2)
router.get('/pedidos/:pedidoId/recebimento', ctrl.recebimento);
router.post('/pedidos/:pedidoId/lancar-no-caixa', ctrl.lancarNoCaixa);
router.get('/pedidos/:pedidoId/entrega-direta', ctrl.entregaDireta);
router.post('/pedidos/:pedidoId/desfazer-entrega', ctrl.desfazerEntrega);

module.exports = router;
