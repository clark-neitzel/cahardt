import api from './api';

// Serviço do painel ADMIN do Kit Festa (rotas protegidas /api/kitfesta).
export const kitFestaService = {
    // Produtos do site
    produtosApp: (params) => api.get('/kitfesta/produtos-app', { params }).then(r => r.data),
    salvarProdutoSite: (produtoId, dados) => api.put(`/kitfesta/produtos/${produtoId}`, dados).then(r => r.data),
    removerProdutoSite: (produtoId) => api.delete(`/kitfesta/produtos/${produtoId}`).then(r => r.data),

    // Categorias do site
    categorias: () => api.get('/kitfesta/categorias').then(r => r.data),
    salvarCategoria: (id, dados) => (id ? api.put(`/kitfesta/categorias/${id}`, dados) : api.post('/kitfesta/categorias', dados)).then(r => r.data),
    removerCategoria: (id) => api.delete(`/kitfesta/categorias/${id}`).then(r => r.data),

    // Agenda (por dia)
    agenda: (inicio, fim) => api.get('/kitfesta/agenda', { params: { inicio, fim } }).then(r => r.data),
    getDia: (data) => api.get(`/kitfesta/agenda/dia/${data}`).then(r => r.data),
    setStatusDia: (dados) => api.post('/kitfesta/agenda/dia', dados).then(r => r.data),
    salvarLote: (dados) => api.post('/kitfesta/agenda/lote', dados).then(r => r.data),

    // Bairros
    bairros: () => api.get('/kitfesta/bairros').then(r => r.data),
    salvarBairro: (id, dados) => (id ? api.put(`/kitfesta/bairros/${id}`, dados) : api.post('/kitfesta/bairros', dados)).then(r => r.data),
    removerBairro: (id) => api.delete(`/kitfesta/bairros/${id}`).then(r => r.data),

    // Cupons
    cupons: () => api.get('/kitfesta/cupons').then(r => r.data),
    salvarCupom: (id, dados) => (id ? api.put(`/kitfesta/cupons/${id}`, dados) : api.post('/kitfesta/cupons', dados)).then(r => r.data),
    removerCupom: (id) => api.delete(`/kitfesta/cupons/${id}`).then(r => r.data),
    cuponsUsos: (cupomId) => api.get('/kitfesta/cupons/usos', { params: { cupomId } }).then(r => r.data),

    // Indicações
    indicacoes: () => api.get('/kitfesta/indicacoes').then(r => r.data),

    // Avaliações
    avaliacoes: () => api.get('/kitfesta/avaliacoes').then(r => r.data),
    salvarAvaliacao: (id, dados) => (id ? api.put(`/kitfesta/avaliacoes/${id}`, dados) : api.post('/kitfesta/avaliacoes', dados)).then(r => r.data),
    removerAvaliacao: (id) => api.delete(`/kitfesta/avaliacoes/${id}`).then(r => r.data),

    // Config do site
    getConfig: () => api.get('/kitfesta/config').then(r => r.data),
    setConfig: (chave, valor) => api.put(`/kitfesta/config/${chave}`, { valor }).then(r => r.data),
    uploadLogo: (file) => {
        const fd = new FormData();
        fd.append('logo', file);
        return api.post('/kitfesta/logo', fd, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r => r.data);
    },

    // Pedidos (fila)
    pedidos: (params) => api.get('/kitfesta/pedidos', { params }).then(r => r.data),
    aprovarPedido: (id, dados) => api.post(`/kitfesta/pedidos/${id}/aprovar`, dados).then(r => r.data),
    recusarPedido: (id, motivo) => api.post(`/kitfesta/pedidos/${id}/recusar`, { motivo }).then(r => r.data),
    vincularCliente: (id, clienteUuid) => api.post(`/kitfesta/pedidos/${id}/vincular`, { clienteUuid }).then(r => r.data),
    criarCadastroDoPedido: (id) => api.post(`/kitfesta/pedidos/${id}/criar-cadastro`).then(r => r.data),
    marcarPago: (id, pago) => api.post(`/kitfesta/pedidos/${id}/pago`, { pago }).then(r => r.data),
    excluirPedido: (id) => api.delete(`/kitfesta/pedidos/${id}`).then(r => r.data),
    // Endereço de entrega + link da localização (só equipe; o motorista não vê)
    salvarEnderecoEntrega: (id, { enderecoEntrega, linkLocalizacao }) =>
        api.put(`/kitfesta/pedidos/${id}/endereco-entrega`, { enderecoEntrega, linkLocalizacao }).then(r => r.data),
};

export default kitFestaService;
