import api from './api';

const deliveryService = {
    ETAPAS: ['PEDIDO', 'PRODUCAO', 'SAINDO', 'ENTREGUE'],
    LABELS: {
        PEDIDO: 'Pedido',
        PRODUCAO: 'Em Produção',
        SAINDO: 'Saindo Entrega',
        ENTREGUE: 'Entregue'
    },

    listarCategorias: async () => (await api.get('/delivery/config/categorias')).data,
    // payload: { ativo?: boolean, categoriasComerciaisIds?: string[] | null }
    salvarCategoria: async (nome, payload) => {
        const body = typeof payload === 'object' && payload !== null ? payload : { ativo: !!payload };
        return (await api.patch(`/delivery/config/categorias/${encodeURIComponent(nome)}`, body)).data;
    },

    listarPermissoes: async () => (await api.get('/delivery/config/permissoes')).data,
    salvarPermissao: async (vendedorId, dados) =>
        (await api.put(`/delivery/config/permissoes/${vendedorId}`, dados)).data,

    minhaPermissao: async () => (await api.get('/delivery/me')).data,

    listarPedidos: async () => (await api.get('/delivery/pedidos')).data,
    // avisar: undefined → só { novaEtapa } (backend decide pelo flag do card);
    // true/false → { novaEtapa, avisar } (a escolha da hora vence o flag persistente).
    // recebimento: { pagamentos } — obrigatório ao marcar "Entregue" um pedido sem carga ainda não entregue.
    // Resposta: DeliveryStatus + { avisarCliente, semMudanca, entrega }.
    moverEtapa: async (pedidoId, novaEtapa, avisar, recebimento) => {
        const body = typeof avisar === 'boolean' ? { novaEtapa, avisar } : { novaEtapa };
        if (recebimento) body.recebimento = recebimento;
        return (await api.patch(`/delivery/pedidos/${pedidoId}/etapa`, body)).data;
    },
    // ── Entrega sem carga × Caixa (contrato: docs/devolucao-delivery-caixa/CONTRATO-F2.md) ──
    // modo: 'DELIVERY' (quem marca recebe) | 'ACERTO' (usuarioId = quem recebeu). Só leitura.
    recebimento: async (pedidoId, { modo = 'DELIVERY', usuarioId } = {}) =>
        (await api.get(`/delivery/pedidos/${pedidoId}/recebimento`, {
            params: { modo, ...(usuarioId ? { usuarioId } : {}) }
        })).data,
    lancarNoCaixa: async (pedidoId, usuarioId, pagamentos) =>
        (await api.post(`/delivery/pedidos/${pedidoId}/lancar-no-caixa`, { usuarioId, pagamentos })).data,
    entregaDireta: async (pedidoId) =>
        (await api.get(`/delivery/pedidos/${pedidoId}/entrega-direta`)).data,
    desfazerEntrega: async (pedidoId, motivo) =>
        (await api.post(`/delivery/pedidos/${pedidoId}/desfazer-entrega`, { motivo })).data,
    setSilenciarWhatsapp: async (pedidoId, silenciar) =>
        (await api.patch(`/delivery/pedidos/${pedidoId}/silenciar-whatsapp`, { silenciar })).data,
    setHoraEntrega: async (pedidoId, horaEntrega) =>
        (await api.patch(`/delivery/pedidos/${pedidoId}/hora-entrega`, { horaEntrega })).data,
    reenviar: async (pedidoId) =>
        (await api.post(`/delivery/pedidos/${pedidoId}/reenviar`)).data,
    previaMensagem: async (pedidoId) =>
        (await api.get(`/delivery/pedidos/${pedidoId}/previa-mensagem`)).data
};

export default deliveryService;
