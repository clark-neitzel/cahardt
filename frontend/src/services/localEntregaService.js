import api from './api';

// ─────────────────────────────────────────────────────────────────────────────
// Local de entrega (outra loja do cliente) — chamadas à API.
// Backend: backend/routes/localEntrega.js. As flags (editor/exibir/operacao/mapa) NÃO bloqueiam as rotas:
// quem decide o que aparece na tela é este front, lendo /local-entrega/config.
// ─────────────────────────────────────────────────────────────────────────────

const CACHE_MS = 30 * 1000;
const TIMEOUT_TELA_MS = 8000; // rede ruim: estoura e a tela volta aos campos de sempre (não fica "carregando" para sempre)
let _cfg = null; // { em, valor }

const SEM_FLAGS = Object.freeze({ editor: false, exibir: false, operacao: false, mapa: false });

// Último estado conhecido das flags, guardado no aparelho. Serve só para o 1º quadro do Novo Pedido: enquanto a
// resposta de /config não chega, a tela age conforme o que valia da última vez — recurso desligado (produção hoje)
// = campos de sempre na hora, sem "Carregando…" e sem segurar o Salvar. Nada salvo (1º uso) = desligado: o risco
// é só o pedido sair como "Falta escolher o local", estado previsto e editável. Quando a resposta real chega, vale ela.
const CHAVE_CFG = 'local-entrega:cfg';
const lerCfgSalva = () => {
    try {
        const o = JSON.parse(localStorage.getItem(CHAVE_CFG) || 'null');
        const f = o && o.flags;
        if (!f || typeof f !== 'object') return null;
        return { editor: f.editor === true, exibir: f.exibir === true, operacao: f.operacao === true, mapa: f.mapa === true };
    } catch { return null; }
};
const gravarCfgSalva = (flags) => {
    try { localStorage.setItem(CHAVE_CFG, JSON.stringify({ flags, em: Date.now() })); } catch { /* sem armazenamento: segue sem lembrar */ }
};

// "Bloco Entregar em" do pedido só vale com as três flags de operação ligadas JUNTAS (igual ao backend)
export const operacaoLigada = (cfg) => !!(cfg && cfg.exibir === true && cfg.operacao === true && cfg.mapa === true);

// A outra loja existe e vale (a rota devolve a linha mesmo desativada)
export const lojaVale = (loja) => !!(loja && loja.ativo !== false && (loja.logradouro || loja.cidade));

const localEntregaService = {
    // Flags, com cache curto. Falhou (rede/servidor antigo): devolve tudo desligado = tela como era antes.
    config: async ({ forcar = false } = {}) => {
        if (!forcar && _cfg && Date.now() - _cfg.em < CACHE_MS) return _cfg.valor;
        try {
            const r = await api.get('/local-entrega/config', { timeout: TIMEOUT_TELA_MS });
            const d = r.data || {};
            const valor = {
                editor: d.editor === true, exibir: d.exibir === true,
                operacao: d.operacao === true, mapa: d.mapa === true,
            };
            _cfg = { em: Date.now(), valor };
            gravarCfgSalva(valor);
            return valor;
        } catch {
            return { ...SEM_FLAGS, falhou: true }; // não guarda no cache
        }
    },
    limparCache: () => { _cfg = null; },
    // Flags para usar ANTES da resposta chegar: memória > último estado salvo no aparelho > desligado
    cfgProvisoria: () => (_cfg && _cfg.valor) || lerCfgSalva() || SEM_FLAGS,

    // ── Cliente (a outra loja) ──
    // → { localEntrega: linha|null, pedidosAfetados? }  (pendentes=true só para quem edita o cadastro)
    obterLoja: async (clienteUuid, { pendentes = false } = {}) => {
        const r = await api.get(`/clientes/${clienteUuid}/local-entrega`, { params: pendentes ? { pendentes: 1 } : undefined, timeout: TIMEOUT_TELA_MS });
        return r.data;
    },
    // endereco: { logradouro, numero, complemento, bairro, cidade, estado, cep, referencia, pontoGps? }
    salvarLoja: async (clienteUuid, endereco) => (await api.put(`/clientes/${clienteUuid}/local-entrega`, { endereco })).data,
    removerLoja: async (clienteUuid) => (await api.delete(`/clientes/${clienteUuid}/local-entrega`)).data,
    // pontoGps: "lat,lng" ou null para limpar
    salvarPontoLoja: async (clienteUuid, pontoGps) => (await api.put(`/clientes/${clienteUuid}/local-entrega/ponto`, { pontoGps, origem: 'CADASTRO' })).data,

    // ── Pedido ──
    // → { localEntrega: linha|null, podeEditar, motivoBloqueio, faltaEscolher }
    obterDoPedido: async (pedidoId) => (await api.get(`/pedidos/${pedidoId}/local-entrega`)).data,
    // modo: 'LOJA' | 'CADASTRO' | 'AVULSO'; endereco só no AVULSO: { texto, cidade, linkLocalizacao }
    salvarDoPedido: async (pedidoId, { modo, endereco }) => {
        const corpo = { modo };
        if (modo === 'AVULSO') corpo.endereco = endereco;
        return (await api.put(`/pedidos/${pedidoId}/local-entrega`, corpo)).data;
    },
};

// Mensagem em português simples para qualquer falha desta área (nunca jargão)
// `pedidoSalvo`: a falha veio DEPOIS do pedido já estar salvo (2º passo) — a mensagem não pode dizer "nada foi salvo".
export function mensagemErroLocal(e, padrao = 'Não foi possível concluir. Tente de novo.', { pedidoSalvo = false } = {}) {
    if (!e || !e.response) {
        return pedidoSalvo
            ? 'Sem internet no momento da gravação.'
            : 'Sem internet agora. Nada foi salvo; tente de novo quando o sinal voltar.';
    }
    const d = e.response.data || {};
    if (d.codigo === 'SEM_PERMISSAO' || e.response.status === 403) {
        // quando o servidor já explica (ex.: "Sem permissão para alterar o local…"), vale a explicação dele
        return d.error || 'Você não tem permissão para fazer essa alteração. Peça a quem cuida do Delivery ou a um administrador.';
    }
    if (d.codigo === 'CONFLITO') return 'Outra pessoa mexeu aqui ao mesmo tempo. Abra de novo e confira.';
    if (d.codigo === 'SEM_LOJA') return 'Este cliente não tem mais outra loja cadastrada. Escolha outra opção.';
    return d.error || padrao;
}

// Garante ponto final no fim da frase (para emendar outra frase em seguida sem "..")
export const fimDeFrase = (s) => {
    const t = String(s || '').trim();
    return t && !/[.!?]$/.test(t) ? `${t}.` : t;
};

export default localEntregaService;
