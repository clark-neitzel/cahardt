const express = require('express');
const router = express.Router();
const pedidoController = require('../controllers/pedidoController');

// Buscar histórico/último preço
router.get('/ultimo-preco', pedidoController.obterUltimoPreco);

// Buscar histórico de compras por cliente (para novo pedido mobile)
router.get('/historico-cliente', pedidoController.historicoComprasCliente);

// Verificar pedidos duplicados (mesmo cliente + mesma data de entrega)
router.get('/verificar-duplicata', pedidoController.verificarDuplicata);

// Resumo de pendências (contagens por tipo e status)
router.get('/resumo-pendencias', pedidoController.resumoPendencias);

// Pedidos pendentes de faturamento (criados ontem, entrega hoje)
router.get('/pendente-faturamento', pedidoController.pendenteFaturamento);

// Relatório de Pedidos (com filtros avançados)
router.get('/relatorio', pedidoController.relatorio);

// Relatório de Vendas (agrupado por vendedor, cliente, condição, cidade, bairro)
router.get('/relatorio-vendas', pedidoController.relatorioVendas);
// Valores distintos p/ montar os menus do relatório antes de gerá-lo
router.get('/relatorio-vendas/opcoes', pedidoController.relatorioVendasOpcoes);

// Análise de Flex (por vendedor, pedidos com flex positivo/negativo)
router.get('/relatorio-flex', pedidoController.relatorioFlex);

// Listagem de Pedidos
router.get('/', pedidoController.listar);

// Impressão em lote (DANFEs 2 vias + boletos / recibo do especial)
router.post('/imprimir-lote/checar', pedidoController.imprimirLoteChecar);
router.post('/imprimir-lote/checar-pedido', pedidoController.imprimirLoteChecarPedido); // um por vez (ao vivo)
router.post('/imprimir-lote', pedidoController.imprimirLote);

// Avisos de pedido especial convertido (popup do faturamento a cada 5 min)
router.get('/avisos-convertidos', pedidoController.avisosConvertidos);

// Pedidos salvos (ABERTO) do próprio usuário — lembrete de envio a cada 30 min
router.get('/meus-nao-enviados', pedidoController.meusNaoEnviados);
router.post('/avisos-convertidos/:avisoId/ciente', pedidoController.avisoConvertidoCiente);

// Avisos de pagamento que caiu em pedido JÁ QUITADO (QR PIX pago depois da baixa).
// ⚠️ Precisa ficar ANTES do `router.get('/:id')` abaixo, senão vira "detalhar pedido".
router.get('/avisos-pagamento-apos-quitacao', pedidoController.avisosPagamentoAposQuitacao);
router.post('/avisos-pagamento-apos-quitacao/:avisoId/ciente', pedidoController.avisoPagamentoAposQuitacaoCiente);

// Histórico do pedido (linha do tempo única; Fase 1 = cadeia financeira). Mesmos guardas do GET /:id
// (authMiddleware no mount; nenhuma regra extra — decisão do dono, 01/12/2026). Ver docs/historico-eventos.md.
router.get('/:id/historico', pedidoController.historico);

// Informações acrescentadas ao pedido ATÉ A ENTREGA (registros imutáveis, uso interno). Ler = mesmo acesso do
// GET /:id; escrever = admin ou pedidos.edit (sem clientes:'todos', só o próprio). Regra: pedidoObservacaoService.
router.get('/:id/observacoes', pedidoController.listarObservacoes);
router.post('/:id/observacoes', pedidoController.adicionarObservacao);

// Detalhes de um pedido
router.get('/:id', pedidoController.detalhar);

// Criar Novo Pedido
router.post('/', pedidoController.criar);

// Editar Pedido (Apenas ABERTO)
router.put('/:id', pedidoController.atualizar);

// Marcar Pedido como Revisado
router.put('/:id/revisado', pedidoController.marcarRevisado);

// Aprovar Pedido Especial (sem nota)
router.put('/:id/aprovar-especial', pedidoController.aprovarEspecial);

// Reverter Pedido Especial (desfazer aprovação → volta para ABERTO)
router.put('/:id/reverter-especial', pedidoController.reverterEspecial);

// Conversão manual: especial → pedido com NF (qualquer forma de recebimento)
router.post('/:id/converter-especial', pedidoController.converterEspecial);

// Aprovar Pedido Bonificação
router.put('/:id/aprovar-bonificacao', pedidoController.aprovarBonificacao);

// Reverter Pedido Bonificação (desfazer aprovação → volta para ABERTO)
router.put('/:id/reverter-bonificacao', pedidoController.reverterBonificacao);

// Bonificação COM NOTA: corrigir a escolha "com nota / sem nota" enquanto a NF-e não saiu
router.patch('/:id/nf-bonificacao', pedidoController.alterarNfBonificacao);

// Cancelar Pedido (venda não vai acontecer) — só enquanto NÃO houver NF-e emitida
router.put('/:id/cancelar', pedidoController.cancelar);

// Excluir Pedido Existente (Apenas Rascunho/ABERTO/ERRO)
router.delete('/:id', pedidoController.excluir);

// Enviar pedido via WhatsApp
router.post('/:id/enviar-whatsapp', pedidoController.enviarWhatsapp);

// Reatribuir vendedor de um pedido (ajuste somente no app, não envia ao CA)
router.put('/:id/reatribuir-vendedor', pedidoController.reatribuirVendedor);

// Registrar Impressão de Pedido ou Especial
router.put('/:id/impresso', pedidoController.registrarImpressao);

// Consultar situação atual no Conta Azul (GET /v1/venda/{id}) e atualizar local
router.post('/:id/consultar-ca', pedidoController.consultarCA);

// Buscar links de cobrança (PIX/Boleto) do CA para um pedido
router.get('/:id/cobrancas-ca', pedidoController.buscarCobrancasCA);

// NF-e emitida no CA: dados (número/chave) e DANFE em PDF (gerada no app a partir do XML)
router.get('/:id/nota-fiscal', pedidoController.buscarNotaFiscal);
router.get('/:id/danfe', pedidoController.baixarDanfe);

module.exports = router;
