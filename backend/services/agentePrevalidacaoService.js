// Pré-validação de FORMA do pedido do agente — roda em middlewares/authMiddleware.js (pedirAutorizacao) ANTES de o pedido
// entrar na fila de autorização. Sem isto, um pedido com observação ausente, lista vazia ou contado inválido virava
// solicitação, o dono autorizava e a rota respondia 400 na execução: autorização gasta à toa, cartão morto em ERRO.
//
// Regras desta camada:
//  - só olha o CORPO do pedido (nada de banco, nada que dependa de saldo: o saldo muda entre pedir e autorizar,
//    e o cartão já avisa); espelha só as validações de forma das rotas;
//  - erro => 400 imediato, NADA é guardado nem executado;
//  - função sem validador cadastrada aqui segue como sempre (a rota valida na execução).
// Para cadastrar uma função: chave EXATA do catálogo ('POST /api/...') => (body) => null | { error, invalidos? }.
const inventario = require('./inventarioEstoqueService');

const objeto = (b) => (b && typeof b === 'object' && !Array.isArray(b) ? b : {});

/** Espelho da validação de forma de POST /api/estoque/ajuste e POST /api/pcp/estoque/ajuste. */
function prevalidarAjuste(body, campoId, { motivosFechados = null } = {}) {
    const b = objeto(body);
    const id = b[campoId];
    if (typeof id !== 'string' || !id.trim()) return { error: `${campoId} é obrigatório (texto).` };
    if (!['ENTRADA', 'SAIDA'].includes(b.tipo)) return { error: 'tipo deve ser ENTRADA ou SAIDA.' };
    const q = (typeof b.quantidade === 'number' || typeof b.quantidade === 'string') ? parseFloat(b.quantidade) : NaN;
    if (!Number.isFinite(q) || q <= 0) return { error: 'quantidade deve ser um número maior que zero.' };
    if (b.observacao !== undefined && b.observacao !== null && typeof b.observacao !== 'string') return { error: 'A observação deve ser um texto.' };
    if (b.tipo === 'SAIDA' && String(b.observacao || '').trim().length < 3) {
        return { error: 'Informe o motivo da saída na observação (mínimo 3 caracteres): quem autoriza e o histórico precisam saber por que o estoque baixa.' };
    }
    if (motivosFechados && b.motivoCodigo !== undefined && b.motivoCodigo !== null && b.motivoCodigo !== '') {
        if (typeof b.motivoCodigo !== 'string' || !Object.prototype.hasOwnProperty.call(motivosFechados, b.motivoCodigo)) {
            return { error: `motivoCodigo inválido. Use um destes: ${Object.keys(motivosFechados).join(', ')}.` };
        }
    }
    return null;
}

const VALIDADORES = {
    'POST /api/estoque/inventario': (body) => inventario.prevalidarInventario(body, 'produtoId'),
    'POST /api/pcp/estoque/inventario': (body) => inventario.prevalidarInventario(body, 'itemPcpId'),
    'POST /api/estoque/ajuste': (body) => prevalidarAjuste(body, 'produtoId', { motivosFechados: require('./estoqueService').MOTIVOS_AJUSTE }),
    'POST /api/pcp/estoque/ajuste': (body) => prevalidarAjuste(body, 'itemPcpId'),
};

/**
 * @returns {null | { error: string, invalidos?: Array }} null = pode entrar na fila.
 * Um defeito do próprio validador NUNCA bloqueia o pedido (cai no comportamento de antes: a rota valida na execução).
 */
function prevalidar(chave, body) {
    const v = VALIDADORES[chave];
    if (!v) return null;
    try { return v(body) || null; } catch (e) {
        console.error('[Agente] pré-validação falhou (o pedido segue para a fila):', chave, e && e.message);
        return null;
    }
}

module.exports = { prevalidar, prevalidarAjuste, VALIDADORES };
