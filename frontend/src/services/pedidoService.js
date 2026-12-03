import api from './api';

const pedidoService = {
    // Buscar histórico/último preço
    obterUltimoPreco: async (clienteId, produtoId) => {
        const response = await api.get('/pedidos/ultimo-preco', {
            params: { clienteId, produtoId }
        });
        return response.data;
    },

    // Buscar histórico de compras do cliente (todos os produtos com 5 últimas compras)
    historicoComprasCliente: async (clienteId) => {
        const response = await api.get('/pedidos/historico-cliente', {
            params: { clienteId }
        });
        return response.data;
    },

    // Verificar pedidos duplicados para mesmo cliente + data de entrega
    verificarDuplicata: async (clienteId, dataVenda) => {
        const response = await api.get('/pedidos/verificar-duplicata', {
            params: { clienteId, dataVenda }
        });
        return response.data;
    },



    // Endereço de entrega digitado + link da localização (Kit Festa ou pedido comum).
    // GET devolve { origem, texto, link, retirada, podeEditar, motivoBloqueio }
    obterEnderecoEntrega: async (id) => {
        const response = await api.get(`/pedidos/${id}/endereco-entrega`);
        return response.data;
    },
    // As duas chaves SEMPRE vão no body (string ou null)
    salvarEnderecoEntrega: async (id, { enderecoEntrega, linkLocalizacao }) => {
        const response = await api.put(`/pedidos/${id}/endereco-entrega`, { enderecoEntrega, linkLocalizacao });
        return response.data;
    },

    // Resumo de pendências (contagens por tipo e status)
    resumoPendencias: async (filtros = {}) => {
        const response = await api.get('/pedidos/resumo-pendencias', { params: filtros });
        return response.data;
    },

    // Pedidos salvos (ABERTO) do próprio usuário — lembrete de envio (30 em 30 min)
    meusNaoEnviados: async () => {
        const response = await api.get('/pedidos/meus-nao-enviados');
        return response.data;
    },

    // Listagem de Pedidos
    listar: async (filtros) => {
        const response = await api.get('/pedidos', { params: filtros });
        return response.data;
    },

    // Detalhes de um pedido
    detalhar: async (id) => {
        const response = await api.get(`/pedidos/${id}`);
        return response.data;
    },

    // Informações acrescentadas ao pedido até a entrega. O servidor decide se aceita
    // (`podeAdicionar` / `bloqueio`) — a tela só obedece.
    listarObservacoes: async (id) => {
        const response = await api.get(`/pedidos/${id}/observacoes`);
        return response.data;
    },
    // `idempotencyKey` identifica o envio: repetir a mesma chave não grava em dobro
    adicionarObservacao: async (id, { texto, idempotencyKey }) => {
        const response = await api.post(`/pedidos/${id}/observacoes`, { texto, idempotencyKey });
        return response.data;
    },

    // Histórico (linha do tempo) do pedido — GET /api/pedidos/:id/historico (formato em
    // backend/docs/historico-eventos.md). Mesma permissão de abrir o pedido.
    historico: async (id) => {
        const response = await api.get(`/pedidos/${id}/historico`);
        return response.data;
    },

    // Criar Novo Pedido
    criar: async (dadosPedido) => {
        const response = await api.post('/pedidos', dadosPedido);
        return response.data;
    },

    // Atualizar Pedido Existente (Apenas Rascunho/Em Aberto)
    atualizar: async (id, dadosPedido) => {
        const response = await api.put(`/pedidos/${id}`, dadosPedido);
        return response.data;
    },

    // Marcar Pedido Modificado no CA como Revisado pelo Vendedor
    marcarRevisado: async (id) => {
        const response = await api.put(`/pedidos/${id}/revisado`);
        return response.data;
    },

    // Aprovar Pedido Especial (sem nota)
    aprovarEspecial: async (id) => {
        const response = await api.put(`/pedidos/${id}/aprovar-especial`);
        return response.data;
    },

    // Reverter Pedido Especial (desfaz aprovação → volta ABERTO)
    reverterEspecial: async (id) => {
        const response = await api.put(`/pedidos/${id}/reverter-especial`);
        return response.data;
    },

    // Aprovar Pedido Bonificação
    aprovarBonificacao: async (id) => {
        const response = await api.put(`/pedidos/${id}/aprovar-bonificacao`);
        return response.data;
    },

    // Bonificação COM/SEM nota fiscal — corrige a escolha enquanto a NF-e não saiu.
    // Erros (400/403/409) voltam em { error: "<texto em português>" }.
    definirNfBonificacao: async (id, nfBonificacao) => {
        const response = await api.patch(`/pedidos/${id}/nf-bonificacao`, { nfBonificacao: !!nfBonificacao });
        return response.data;
    },

    // Reverter Pedido Bonificação (desfaz aprovação → volta ABERTO).
    // Bonificação com NF-e AUTORIZADA volta 409 { error, exigeConfirmacao: true, numeroNota }:
    // só reverte com `{ confirmarComNotaEmitida: true }` no corpo (o app NÃO cancela a NF-e).
    reverterBonificacao: async (id, corpo) => {
        const response = await api.put(`/pedidos/${id}/reverter-bonificacao`, corpo || {});
        return response.data;
    },

    // Excluir Pedido Existente (Apenas Rascunho/Em Aberto)
    excluir: async (id) => {
        const response = await api.delete(`/pedidos/${id}`);
        return response.data;
    },

    // Cancelar Pedido (venda não vai acontecer) — só enquanto não houver NF-e emitida
    cancelar: async (id, motivo) => {
        const response = await api.put(`/pedidos/${id}/cancelar`, { motivo });
        return response.data;
    },

    // Enviar pedido via WhatsApp
    enviarWhatsapp: async (id) => {
        const response = await api.post(`/pedidos/${id}/enviar-whatsapp`);
        return response.data;
    },

    // Reatribuir vendedor de um pedido (ajuste somente no app)
    reatribuirVendedor: async (id, vendedorId) => {
        const response = await api.put(`/pedidos/${id}/reatribuir-vendedor`, { vendedorId });
        return response.data;
    },

    // Registrar data e hora de impressão
    registrarImpressao: async (id) => {
        const response = await api.put(`/pedidos/${id}/impresso`);
        return response.data;
    },

    // Consultar situação atual no Conta Azul (sincroniza este pedido específico)
    consultarCA: async (id) => {
        const response = await api.post(`/pedidos/${id}/consultar-ca`);
        return response.data;
    },

    // Buscar links de cobrança (PIX/Boleto) no CA para um pedido
    buscarCobrancasCA: async (id) => {
        const response = await api.get(`/pedidos/${id}/cobrancas-ca`);
        return response.data;
    },

    // Pedidos pendentes de faturamento (criados ontem, entrega hoje)
    pendenteFaturamento: async () => {
        const response = await api.get('/pedidos/pendente-faturamento');
        return response.data;
    },

    // ── Impressão em lote (DANFEs 2 vias + boletos / recibo do especial) ──
    imprimirLoteChecar: async (pedidoIds) => {
        const response = await api.post('/pedidos/imprimir-lote/checar', { pedidoIds });
        return response.data;
    },
    // Checa UM pedido (o app chama em sequência, mostrando o progresso na tela).
    // forcar: ignora a conferência recente e consulta o CA de novo.
    imprimirLoteChecarPedido: async (pedidoId, forcar = false) => {
        const response = await api.post('/pedidos/imprimir-lote/checar-pedido', { pedidoId, forcar });
        return response.data;
    },
    imprimirLote: async ({ pedidoIds, amostraIds, duasVias, incluirBoletos }) => {
        // devolve o response inteiro (blob + header X-Lote-Erros)
        return api.post('/pedidos/imprimir-lote', { pedidoIds, amostraIds, duasVias, incluirBoletos }, { responseType: 'blob' });
    },

    // ── Avisos de pedido especial convertido (popup do faturamento) ──
    avisosConvertidos: async () => {
        const response = await api.get('/pedidos/avisos-convertidos');
        return response.data;
    },
    avisoConvertidoCiente: async (avisoId) => {
        const response = await api.post(`/pedidos/avisos-convertidos/${avisoId}/ciente`);
        return response.data;
    },

    // ── Avisos de pagamento que caiu em pedido JÁ QUITADO (popup do admin) ──
    // Espelha o par acima. Backend: tabela `pagamentos_apos_quitacao_avisos`.
    // O contrato esperado está documentado em
    // `frontend/src/components/AlertaPagamentoAposQuitacao.jsx` (topo do arquivo).
    avisosPagamentoAposQuitacao: async () => {
        const response = await api.get('/pedidos/avisos-pagamento-apos-quitacao');
        return response.data;
    },
    avisoPagamentoAposQuitacaoCiente: async (avisoId) => {
        const response = await api.post(`/pedidos/avisos-pagamento-apos-quitacao/${avisoId}/ciente`);
        return response.data;
    }
};

export default pedidoService;
