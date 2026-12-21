import api from './api';

const configNotasService = {
    getCertificado: async () => {
        const response = await api.get('/config-notas/certificado');
        return response.data;
    },
    instalarCertificado: async (arquivo, senha) => {
        const fd = new FormData();
        fd.append('arquivo', arquivo);
        fd.append('senha', senha);
        const response = await api.post('/config-notas/certificado', fd, {
            headers: { 'Content-Type': 'multipart/form-data' }
        });
        return response.data;
    },
    // Captura automática de notas: { nfeAtiva, ultimaConsulta, ultimoResultado, totalCapturadas, bloqueadoAte }
    getCaptura: async () => {
        const response = await api.get('/config-notas/captura');
        return response.data;
    },
    setCaptura: async (dados) => {
        const response = await api.put('/config-notas/captura', dados);
        return response.data;
    },
    // Emissão de NF-e (Simples Nacional): { aliquotaCreditoSimples, ncmPadrao, textosLegais, padrao, ... }
    getEmissao: async () => {
        const response = await api.get('/config-notas/emissao');
        return response.data;
    },
    setEmissao: async (dados) => {
        const response = await api.put('/config-notas/emissao', dados);
        return response.data;
    },
    // Referência da nota de origem POR ITEM na NF-e de devolução (NT 2025.002).
    // O GET não exige `configuracoes.edit` (qualquer usuário logado lê o estado — é ele que
    // alimenta o lembrete na tela); o PUT exige, e o próprio GET já avisa isso em `podeEditar`.
    // { chave, modo, modos, ligado, definido, obrigatorioEm, diasRestantes, ambiente,
    //   atualizadoEm, atualizadoPorNome, podeEditar }
    getDevolucaoRefItem: async () => {
        const response = await api.get('/config-notas/devolucao-ref-item');
        return response.data;
    },
    // modo: 'auto' | 'sempre' | 'nunca' → { ok, chave, modo, modoAnterior, ligado, ambiente }
    setDevolucaoRefItem: async (modo) => {
        const response = await api.put('/config-notas/devolucao-ref-item', { modo });
        return response.data;
    },
    // ── NF-e a partir de 01/01/2027 (regime normal): alíquotas/parâmetros ajustáveis sem publicar ──
    // GET → { personalizado, efetivo, gravado, padrao, limites, pisCofinsCstValidos, regime, ambiente, atualizadoEm, atualizadoPorNome, podeEditar }
    getReformaAliquotas: async () => {
        const response = await api.get('/config-notas/reforma-aliquotas');
        return response.data;
    },
    // PUT só com os campos alterados → { ok, efetivo, alterados, atualizadoEm } | 400 { error, erros: [{ campo, mensagem }] }
    setReformaAliquotas: async (dados) => {
        const response = await api.put('/config-notas/reforma-aliquotas', dados);
        return response.data;
    },
    // ── Revisão de CNPJ sem inscrição estadual (SÓ admin) ──
    listarClientesSemIe: async (params) => {
        const response = await api.get('/config-notas/clientes-sem-ie', { params });
        return response.data;
    },
    // Só sugere (não grava): { consultaOk, sugestao: { ie, situacao, razaoSocial, motivo }, podeGravar, ieAtual }
    consultarIeCliente: async (uuid) => {
        const response = await api.post(`/config-notas/clientes-sem-ie/${encodeURIComponent(uuid)}/consultar`);
        return response.data;
    },
    // origem: 'SEFAZ' | 'MANUAL' → { ok, inscricaoEstadual, situacao }
    gravarIeCliente: async (uuid, ie, origem) => {
        const response = await api.post(`/config-notas/clientes-sem-ie/${encodeURIComponent(uuid)}/gravar`, { ie, origem });
        return response.data;
    },
    // Marca o CNPJ como "Contribuinte Isento" (a SEFAZ é consultada antes; com log) → { ok, jaEstava, clienteUuid, cnpj, indicador, origem: 'SEFAZ'|'MANUAL'|null, situacao }
    // 409 (SEFAZ diz que TEM IE habilitada / já tem IE / cadastro mudou no meio) com { error } pronto.
    marcarIsentoCliente: async (uuid) => {
        const response = await api.post(`/config-notas/clientes-sem-ie/${encodeURIComponent(uuid)}/isento`);
        return response.data;
    },
    // ── Trava "CNPJ sem inscrição estadual não emite nota" (SÓ admin; nasce desligada) ──
    // GET → { chave, exigirNaNota, atualizadoEm, atualizadoPorNome }
    getCadastroIe: async () => {
        const response = await api.get('/config-notas/cadastro-ie');
        return response.data;
    },
    // PUT { exigirNaNota: boolean } → { ok, chave, exigirNaNota, anterior }
    setCadastroIe: async (exigirNaNota) => {
        const response = await api.put('/config-notas/cadastro-ie', { exigirNaNota });
        return response.data;
    }
};

export default configNotasService;
