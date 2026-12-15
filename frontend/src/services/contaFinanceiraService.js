import api from './api';

const contaFinanceiraService = {
    listar: async () => {
        const response = await api.get('/contas-financeiras');
        return response.data;
    },
    // dados: { nomeBanco, tipoUso, obs?, ativo? }
    criar: async (dados) => {
        const response = await api.post('/contas-financeiras', dados);
        return response.data;
    },
    // dados: { nomeBanco?, ativo?, obs? } — o tipo de uso não é editável
    atualizar: async (id, dados) => {
        const response = await api.put(`/contas-financeiras/${id}`, dados);
        return response.data;
    }
};

export default contaFinanceiraService;
