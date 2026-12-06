// Inventário de estoque — peças COMPARTILHADAS entre /api/estoque/inventario (Produto) e /api/pcp/estoque/inventario (ItemPcp):
//  - validação do envio (itens, contado, repetidos) devolvendo `invalidos:[{id, motivo}]` em vez de pular em silêncio;
//  - PRÉVIA (não grava nada): antes/contado/delta, alertas e custo previsto;
//  - recálculo de custo OPCIONAL (recalcularCusto) — sempre FORA da transação, um item por vez, com try/catch:
//    falha no custo NUNCA desfaz o saldo (regra do projeto).
// Só a PRÉVIA e o recálculo falam com o banco; as funções de validação/alerta são puras (testáveis offline).
const custoCompra = require('./custoCompraCalculo');

const LIMITE_ITENS = 500;
const LIMITE_VALOR = 999999999.999;   // Decimal(12,3)
const MULTIPLO_ALERTA = 10;           // contado > 10x o saldo atual = suspeita de erro de digitação/unidade
const PRAZO_RECALCULO_MS = 40 * 1000; // a chamada local do agente desiste em 90 s: o custo para antes disso e avisa o que ficou

const arred3 = (v) => Math.round(Number(v) * 1000) / 1000;
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/** Valor contado -> número ou NaN. Aceita número e texto ("12,5"). Vazio/null = NaN (contado é obrigatório). */
function lerContado(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
    if (typeof v !== 'string') return NaN;
    const t = v.trim().replace(',', '.');
    if (t === '' || !/^-?\d+(\.\d+)?$/.test(t)) return NaN;
    return Number(t);
}

/**
 * Valida a lista de itens do envio. `campoId` = 'produtoId' ou 'itemPcpId'.
 * @returns {{ validos: Array<{id:string, contado:number}>, invalidos: Array<{id:string|null, motivo:string}> }}
 * Regras: objeto com id texto; contado número >= 0 e <= limite; id repetido no envio entra UMA vez (a 1ª) e a repetição é reportada.
 */
function normalizarItens(itens, campoId) {
    const validos = [];
    const invalidos = [];
    const vistos = new Set();
    for (const item of Array.isArray(itens) ? itens : []) {
        const id = item && typeof item[campoId] === 'string' ? item[campoId].trim() : '';
        if (!id) { invalidos.push({ id: null, motivo: `item sem ${campoId}` }); continue; }
        if (vistos.has(id)) { invalidos.push({ id, motivo: 'repetido no mesmo envio (só a primeira contagem vale)' }); continue; }
        const contado = lerContado(item.contado);
        if (Number.isNaN(contado)) { invalidos.push({ id, motivo: 'contado ausente ou não é um número' }); continue; }
        if (contado < 0) { invalidos.push({ id, motivo: 'contado não pode ser negativo' }); continue; }
        if (contado > LIMITE_VALOR) { invalidos.push({ id, motivo: 'contado grande demais' }); continue; }
        vistos.add(id);
        validos.push({ id, contado });
    }
    return { validos, invalidos };
}

/** Marcador EXATO do inventário na observação das movimentações ("inv-1" nunca confunde com "inv-1-camara"). */
const marcadorInventario = (inventarioId) => `[inv:${inventarioId}]`;

/** Texto gravado na observação da movimentação de um item do inventário (começa pelo marcador exato). */
function observacaoInventario(inventarioId, contado, observacao) {
    return `${marcadorInventario(inventarioId)} Inventário ${inventarioId} — contado ${contado}${observacao ? ` · ${observacao}` : ''}`;
}

/**
 * Essa movimentação (observação gravada) pertence a ESTE inventário? Marcador exato; os inventários antigos de produtos
 * (sem marcador) são reconhecidos pelo texto antigo `Inventário <id> — ...` colado no começo — exato também, sem pegar prefixo.
 */
function pertenceAoInventario(observacaoGravada, inventarioId) {
    const o = String(observacaoGravada || '');
    if (o.includes(marcadorInventario(inventarioId))) return true;
    if (o.startsWith('[inv:')) return false; // tem marcador de OUTRO inventário
    return o.startsWith(`Inventário ${inventarioId} —`);
}

/**
 * Valida o ENVELOPE (inventarioId, itens, observação do agente). Devolve null se estiver ok, senão { status, error }.
 * `agente` (req.user.agente): a observação (mín. 3 caracteres) é OBRIGATÓRIA — é o que o dono lê ao autorizar e o que fica no histórico.
 */
function validarEnvelope({ inventarioId, itens, observacao, agente }) {
    if (!inventarioId || typeof inventarioId !== 'string' || inventarioId.length < 8) {
        return { status: 400, error: 'inventarioId é obrigatório (texto único com 8 ou mais caracteres, o mesmo em todo reenvio).' };
    }
    if (!Array.isArray(itens) || itens.length === 0) return { status: 400, error: 'Envie ao menos um item contado.' };
    if (itens.length > LIMITE_ITENS) return { status: 400, error: `Inventário grande demais (máx. ${LIMITE_ITENS} itens por envio).` };
    if (observacao !== undefined && observacao !== null && typeof observacao !== 'string') return { status: 400, error: 'A observação deve ser um texto.' };
    if (agente === true && String(observacao || '').trim().length < 3) {
        return { status: 400, error: 'Informe a observação do inventário (mínimo 3 caracteres): quem autoriza e o histórico precisam saber o motivo da contagem.' };
    }
    return null;
}

/**
 * Validação de FORMA do pedido do agente (roda ANTES de o pedido entrar na fila de autorização: o dono não gasta uma
 * autorização numa solicitação que já nasce fadada ao erro). Só olha o corpo — nada que dependa de saldo ou do banco.
 * @returns {null | { error: string, invalidos?: Array }}
 */
function prevalidarInventario(body, campoId) {
    const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const erro = validarEnvelope({ inventarioId: b.inventarioId, itens: b.itens, observacao: b.observacao, agente: true });
    if (erro) return { error: erro.error };
    const { invalidos } = normalizarItens(b.itens, campoId);
    if (invalidos.length) {
        return { error: `${invalidos.length} item(ns) do inventário estão inválidos (${campoId} ausente, contado que não é número >= 0, ou item repetido). Corrija e envie de novo.`, invalidos };
    }
    return null;
}

/** Alertas de UMA linha da prévia { antes, contado }. Puro. */
function alertasDaLinha({ antes, contado }) {
    const alertas = [];
    if (antes > 0 && contado > antes * MULTIPLO_ALERTA) {
        alertas.push({ tipo: 'MUITO_ACIMA_DO_SALDO', mensagem: `Contado (${contado}) é mais de ${MULTIPLO_ALERTA}x o saldo atual (${antes}) — confira unidade e digitação.` });
    }
    if (contado === 0 && antes > 0) alertas.push({ tipo: 'ZERA_O_SALDO', mensagem: `A contagem zera um saldo de ${antes}.` });
    if (antes < 0) alertas.push({ tipo: 'SALDO_ATUAL_NEGATIVO', mensagem: `O saldo atual está negativo (${antes}); o inventário vira o saldo para ${contado}.` });
    return alertas;
}

/**
 * Monta a PRÉVIA a partir de linhas já lidas do banco. Puro.
 * @param linhas [{ id, nome, unidade, antes, contado, custoAtual, custoPrevisto, categoria? }]
 */
function montarPrevia(linhas) {
    const itens = [];
    const alertas = [];
    let sobem = 0; let descem = 0; let semDiferenca = 0;
    for (const l of linhas) {
        const antes = arred3(num(l.antes));
        const contado = arred3(l.contado);
        const delta = arred3(contado - antes);
        const sentido = Math.abs(delta) < 0.0005 ? null : (delta > 0 ? 'ENTRADA' : 'SAIDA');
        if (sentido === 'ENTRADA') sobem++; else if (sentido === 'SAIDA') descem++; else semDiferenca++;
        const al = alertasDaLinha({ antes, contado });
        for (const a of al) alertas.push({ id: l.id, nome: l.nome, ...a });
        itens.push({
            id: l.id, nome: l.nome, unidade: l.unidade || null, antes, contado, delta, sentido,
            custoAtual: l.custoAtual == null ? null : l.custoAtual,
            custoPrevisto: l.custoPrevisto == null ? null : l.custoPrevisto,
            alertas: al,
        });
    }
    return { itens, alertas, resumo: { total: itens.length, sobem, descem, semDiferenca } };
}

/** Custo que o alvo teria com o saldo CONTADO (mesma regra do recálculo real, sem gravar). null = sem compras / não muda. */
function custoPrevistoDe({ contado, compras, semControle, casas }) {
    const c = custoCompra.custoDasCompras(contado, compras, { semControle });
    if (!(c > 0)) return null;
    const f = 10 ** casas;
    return Math.round(c * f) / f;
}

/**
 * Recalcula o custo dos alvos (`[{ produtoId } | { itemPcpId }]`) pela regra das compras recentes.
 * FORA da transação do inventário, um por um, cada um no seu try/catch: falha de custo vira linha com `motivo:'erro'` e o saldo fica.
 * Para antes de `prazoMs` (o resto sai como `motivo:'nao-recalculado-tempo'` — dá para recalcular depois).
 * @returns {Promise<Array<{id:string, antes:number|null, depois:number|null, motivo:string}>>}
 */
async function recalcularCustos(alvos, { prazoMs = PRAZO_RECALCULO_MS, inicio = Date.now(), agora = Date.now, recalcular = custoCompra.recalcularCustoAlvo } = {}) {
    const saida = [];
    for (const alvo of alvos) {
        const id = alvo.produtoId || alvo.itemPcpId;
        if (agora() - inicio > prazoMs) { saida.push({ id, antes: null, depois: null, motivo: 'nao-recalculado-tempo' }); continue; }
        try {
            const r = await recalcular(alvo);
            saida.push({ id, antes: r.custoAtual == null ? null : r.custoAtual, depois: r.custo == null ? null : r.custo, motivo: r.motivo });
        } catch (e) {
            console.error(`[Inventario] recálculo de custo falhou para ${id} (o saldo já está gravado):`, e && e.message);
            saida.push({ id, antes: null, depois: null, motivo: 'erro' });
        }
    }
    return saida;
}

module.exports = {
    LIMITE_ITENS, LIMITE_VALOR, MULTIPLO_ALERTA, PRAZO_RECALCULO_MS,
    lerContado, normalizarItens, validarEnvelope, prevalidarInventario, marcadorInventario, observacaoInventario, pertenceAoInventario, alertasDaLinha, montarPrevia, custoPrevistoDe, recalcularCustos,
};
