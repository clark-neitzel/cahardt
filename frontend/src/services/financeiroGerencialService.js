import api from './api';

// Fase 5 — Fluxo de Caixa e DRE (relatórios gerenciais, somente leitura)
const financeiroGerencialService = {
    // { kpis, totais, linhas: [{ chave, entradasPrevistas, entradasRealizadas, ... }] }
    fluxoCaixa: async (de, ate, granularidade = 'dia') => {
        const response = await api.get('/financeiro-gerencial/fluxo-caixa', { params: { de, ate, granularidade } });
        return response.data;
    },
    // { meses, receita: {faturada, especial, devolucoes, liquida}, despesas: {categorias, total}, resultado, margem }
    dre: async (de, ate) => {
        const response = await api.get('/financeiro-gerencial/dre', { params: { de, ate } });
        return response.data;
    },
    // Categorias de despesa com o "balde" (classificação), bloco e natureza e o total gasto
    // [{ id, nome, classificacao, natureza, grupoDreId, total }]
    categoriasDespesa: async () => {
        const response = await api.get('/financeiro-gerencial/categorias-despesa');
        return response.data;
    },
    // Salvar classificação: [{ nome, classificacao, grupoDreId?, natureza? }]
    salvarCategoriasDespesa: async (categorias) => {
        const response = await api.put('/financeiro-gerencial/categorias-despesa', { categorias });
        return response.data;
    },
    // Criar categoria nova (sem esperar ela aparecer numa despesa)
    criarCategoriaDespesa: async (dados) => {
        const response = await api.post('/financeiro-gerencial/categorias-despesa', dados);
        return response.data;
    },
    // Apagar categoria que ainda não foi usada em nenhum lançamento
    excluirCategoriaDespesa: async (id) => {
        const response = await api.delete(`/financeiro-gerencial/categorias-despesa/${id}`);
        return response.data;
    },
    // Blocos da DRE (grupos): [{ id, nome, ordem }]
    gruposDre: async () => {
        const response = await api.get('/financeiro-gerencial/grupos-dre');
        return response.data;
    },
    criarGrupoDre: async (nome) => {
        const response = await api.post('/financeiro-gerencial/grupos-dre', { nome });
        return response.data;
    },
    renomearGrupoDre: async (id, nome) => {
        const response = await api.put(`/financeiro-gerencial/grupos-dre/${id}`, { nome });
        return response.data;
    },
    reordenarGruposDre: async (ids) => {
        const response = await api.put('/financeiro-gerencial/grupos-dre/ordem', { ids });
        return response.data;
    },
    excluirGrupoDre: async (id) => {
        const response = await api.delete(`/financeiro-gerencial/grupos-dre/${id}`);
        return response.data;
    },
    // Totais por conta financeira (banco/caixa) no período: { contas:[{id,nome,entradas,saidas,resultado,saldoCA}], totais }
    porConta: async (de, ate, saldoCA = false) => {
        const response = await api.get('/financeiro-gerencial/por-conta', { params: { de, ate, saldoCA: saldoCA ? 1 : 0 } });
        return response.data;
    },
    // Extrato (lançamentos) de UMA conta no período. contaId null → sem banco informado
    extratoPorConta: async (contaId, de, ate) => {
        const response = await api.get('/financeiro-gerencial/por-conta/extrato', { params: { contaId: contaId || 'sem', de, ate } });
        return response.data;
    },
    // Move um lançamento para outra conta (banco/caixa). origem: RECEBER | PAGAR | AJUSTE
    moverLancamentoBanco: async (origem, id, contaId) => {
        const response = await api.put('/financeiro-gerencial/por-conta/lancamento-banco', { origem, id, contaId: contaId || 'sem' });
        return response.data;
    },
    // Cria um ajuste manual de saldo. tipo: ENTRADA | SAIDA; valor > 0; data 'YYYY-MM-DD'
    criarAjusteSaldo: async ({ contaId, tipo, valor, data, descricao }) => {
        const response = await api.post('/financeiro-gerencial/por-conta/ajuste', { contaId: contaId || 'sem', tipo, valor, data, descricao });
        return response.data;
    },
    excluirAjusteSaldo: async (id) => {
        const response = await api.delete(`/financeiro-gerencial/por-conta/ajuste/${id}`);
        return response.data;
    },
    // Relatório da "conta do sócio" para a contabilidade: { conta, de, ate, transferencias, despesas, ajustes, totais, saldo }
    // (404 quando não existe conta do sócio cadastrada)
    contaSocio: async (de, ate, contaId) => {
        const params = { de, ate };
        if (contaId) params.contaId = contaId;
        const response = await api.get('/financeiro-gerencial/conta-socio', { params });
        return response.data;
    },
    // Mesmo relatório em CSV: baixa pelo axios (com o token) e dispara o download — nunca window.open
    baixarContaSocioCsv: async (de, ate, contaId) => {
        const params = { de, ate, formato: 'csv' };
        if (contaId) params.contaId = contaId;
        let response;
        try {
            response = await api.get('/financeiro-gerencial/conta-socio', { params, responseType: 'blob' });
        } catch (err) {
            // Com responseType 'blob' o erro do servidor também chega como Blob: devolve como objeto { error }
            if (err.response?.data instanceof Blob) {
                try { err.response.data = JSON.parse(await err.response.data.text()); } catch { /* corpo não era JSON */ }
            }
            throw err;
        }
        const url = window.URL.createObjectURL(new Blob([response.data], { type: 'text/csv;charset=utf-8' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = `conta-socio-${de}-a-${ate}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => window.URL.revokeObjectURL(url), 1000);
    },
    // Margem por produto: { de, ate, linhas:[{produtoId, nome, quantidade, receita, custoUnitario, fonteCusto, margem, margemPct}], totais }
    margemProdutos: async (de, ate) => {
        const response = await api.get('/financeiro-gerencial/margem-produtos', { params: { de, ate } });
        return response.data;
    },
    // Visão geral: { kpis, fluxo30, contas30, aging, margemMes, dreMes, conciliacaoPendentes }
    dashboard: async () => {
        const response = await api.get('/financeiro-gerencial/dashboard');
        return response.data;
    }
};

export default financeiroGerencialService;
