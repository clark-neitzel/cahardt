/**
 * AVISO INTERNO DE PREÇO — "este pedido está ACIMA/ABAIXO do preço de tabela do cliente?"
 *
 * Motivo (dono, 12/2026): houve aumentos e descontos de preço; a equipe que aprova precisa ver QUAL cliente
 * está pagando acima/abaixo da tabela e quais itens estão em promoção. O preço que a Ana grava na fila é o
 * ÚLTIMO preço que o cliente pagou (não o de tabela), então a diferença aparece quando houve reajuste.
 *
 * ⚠️ SÓ INTERNO. Estes campos (`avisoPreco`) só podem sair nas rotas administrativas autenticadas da fila do
 * Site e da tela de Pedidos. NUNCA em WhatsApp, site público, /api/ia-consulta, NF-e, recibo ou e-mail.
 * Por isso a anexação é feita no CONTROLLER/ROTA admin (não nos serializadores compartilhados).
 *
 * Preço de tabela do cliente = (CongeladosProduto.precoCongelados ?? Produto.valorVenda) × (1 + acréscimo% da
 * condição) — a mesma conta de `congeladosService.precoVendedor` (reutilizada aqui, não duplicada).
 * Pedido normal (PedidoItem): compara `valor` com `valorBase` (já é tabela + acréscimo), SALVO pedido que nasceu
 * da fila do Site/Ana — nele a aprovação grava valorBase = valor, então a referência é recalculada na tabela atual.
 *
 * Contrato por item  (`item.avisoPreco`, ou null quando não há como comparar):
 *   { precoTabela, precoPedido, diferenca, diferencaPct, situacao: 'ACIMA'|'ABAIXO'|'NA_TABELA',
 *     emPromocao, nomePromocao }
 * Contrato por pedido (`pedido.avisoPreco`, ou null quando nenhum item é comparável / sem itens):
 *   { temAcima, qtdAcima, temAbaixo, qtdAbaixo, temPromocao, qtdPromocao, toleranciaPct }
 *   • item em promoção é comparado normalmente (tem diferença), mas NÃO conta em qtdAbaixo/temAbaixo
 *     (promoção abaixo da tabela é esperado); conta em qtdPromocao.
 */
const prisma = require('../config/database');
const pedidosConfig = require('../config/pedidosConfig');

const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// ───────────────────────── funções PURAS (testadas em tests/avisoPreco.test.js) ─────────────────────────

/**
 * Compara o preço do pedido com o de tabela. Devolve null se não dá para comparar
 * (tabela ausente/≤ 0 ou preço do pedido inválido/zero).
 * tolerancia = % (≥ 0). Com 0, qualquer diferença de 1 centavo já conta.
 */
function classificarItem({ precoPedido, precoTabela, emPromocao = false, nomePromocao = null }, tolerancia = 1) {
    const pedido = num(precoPedido);
    const tabela = num(precoTabela);
    // preço do pedido 0 (brinde digitado em pedido comum) também não é comparável: não vira "abaixo 100%"
    if (!Number.isFinite(pedido) || !Number.isFinite(tabela) || tabela <= 0 || pedido <= 0) return null;
    const tolNum = num(tolerancia);
    const tol = Number.isFinite(tolNum) && tolNum >= 0 ? tolNum : 1;

    const diferenca = round2(pedido - tabela);
    const diferencaPct = round2(((pedido - tabela) / tabela) * 100);
    let situacao = 'NA_TABELA';
    if (diferenca !== 0) {
        const passa = tol === 0 ? true : Math.abs(diferencaPct) > tol;
        if (passa) situacao = diferenca > 0 ? 'ACIMA' : 'ABAIXO';
    }
    return {
        precoTabela: round2(tabela),
        precoPedido: round2(pedido),
        diferenca,
        diferencaPct,
        situacao,
        emPromocao: !!emPromocao,
        nomePromocao: emPromocao ? (nomePromocao || null) : null,
    };
}

/** Resumo do pedido (tarja) a partir dos `avisoPreco` dos itens (nulls são ignorados). */
function resumir(avisosItens, tolerancia = 1) {
    const lista = (avisosItens || []).filter(Boolean);
    if (!lista.length) return null;
    const qtdAcima = lista.filter(a => a.situacao === 'ACIMA').length;
    // promoção abaixo da tabela é esperado: não conta no selo vermelho
    const qtdAbaixo = lista.filter(a => a.situacao === 'ABAIXO' && !a.emPromocao).length;
    const qtdPromocao = lista.filter(a => a.emPromocao).length;
    const tolNum = num(tolerancia);
    return {
        temAcima: qtdAcima > 0,
        qtdAcima,
        temAbaixo: qtdAbaixo > 0,
        qtdAbaixo,
        temPromocao: qtdPromocao > 0,
        qtdPromocao,
        toleranciaPct: Number.isFinite(tolNum) && tolNum >= 0 ? tolNum : 1,
    };
}

/** Preço de tabela do cliente: base × (1 + acréscimo%). Reaproveita `precoVendedor` do congeladosService. */
function precoTabelaCliente(base, acrescimoPct) {
    // require tardio: congeladosService importa este módulo (evita ciclo no carregamento)
    const { precoVendedor } = require('./congeladosService');
    return precoVendedor({ base, acrescimoPct, ultimoPreco: null, maxDescontoPct: 100 });
}

/**
 * Pedido da fila do Site/Ana é comparado com a tabela de HOJE — por isso só enquanto a entrega ainda não ocorreu
 * (statusEntrega PENDENTE, não cancelado, não excluído). Depois disso fica sem aviso: um reajuste de tabela não pode
 * pintar tarja falsa em pedido antigo. (Pedido normal compara com o valorBase gravado na época: fato histórico, segue.)
 */
function filaAindaAvaliavel(p) {
    if (!p || p.cancelado || p.statusEnvio === 'EXCLUIDO') return false;
    const ent = p.statusEntrega;
    return ent === undefined || ent === null || ent === 'PENDENTE';
}

/** Kit Festa (preço próprio, sem tabela de condição) e bonificação nunca têm aviso. */
function semAvisoSempre(p) {
    return !p || !!p.bonificacao || p.canalOrigem === 'KIT_FESTA';
}

// ───────────────────────── carregamento em LOTE (sem N+1) ─────────────────────────

async function lerTolerancia() {
    try { return (await pedidosConfig.get()).avisoPrecoToleranciaPct; } catch (_) { return pedidosConfig.PADRAO.avisoPrecoToleranciaPct; }
}

async function acrescimosPorTabela(ids) {
    const unicos = [...new Set((ids || []).filter(Boolean))];
    if (!unicos.length) return new Map();
    const tabs = await prisma.tabelaPreco.findMany({ where: { id: { in: unicos } }, select: { id: true, acrescimoPreco: true } });
    return new Map(tabs.map(t => [t.id, Number(t.acrescimoPreco) || 0]));
}

/**
 * FILA do Site/Ana (congeladosService.adminListarPedidos): anexa `p.avisoPreco` e `it.avisoPreco`.
 * `ehAlvo(p)` escolhe os pedidos (a fila só avalia os ainda pendentes). Aditivo; quem chama põe em try/catch.
 */
async function anexarNaFila(pedidos, ehAlvo = () => true) {
    const alvo = (pedidos || []).filter(p => ehAlvo(p) && p.tabelaPrecoId && Array.isArray(p.itens) && p.itens.length);
    for (const p of pedidos || []) { if (!alvo.includes(p)) p.avisoPreco = null; }
    if (!alvo.length) return;

    const tol = await lerTolerancia();
    const cpIds = [...new Set(alvo.flatMap(p => p.itens.map(i => i.congeladosProdutoId)).filter(Boolean))];
    const [cps, acrescimos] = await Promise.all([
        cpIds.length
            ? prisma.congeladosProduto.findMany({
                where: { id: { in: cpIds } },
                select: { id: true, precoCongelados: true, produto: { select: { valorVenda: true } } },
            })
            : [],
        acrescimosPorTabela(alvo.map(p => p.tabelaPrecoId)),
    ]);
    const cpMap = new Map(cps.map(c => [c.id, c]));

    for (const p of alvo) {
        if (!acrescimos.has(p.tabelaPrecoId)) { p.avisoPreco = null; p.itens.forEach(i => { i.avisoPreco = null; }); continue; }
        const acr = acrescimos.get(p.tabelaPrecoId);
        const avisos = [];
        for (const it of p.itens) {
            const cp = it.congeladosProdutoId ? cpMap.get(it.congeladosProdutoId) : null;
            let aviso = null;
            if (cp) {
                const base = cp.precoCongelados != null ? Number(cp.precoCongelados) : Number(cp.produto?.valorVenda);
                aviso = classificarItem({
                    precoPedido: it.precoUnitario,
                    precoTabela: precoTabelaCliente(base, acr),
                    emPromocao: !!it.promocaoId || !!it.nomePromocao,
                    nomePromocao: it.nomePromocao || null,
                }, tol);
            }
            it.avisoPreco = aviso;
            avisos.push(aviso);
        }
        p.avisoPreco = resumir(avisos, tol);
    }
}

/**
 * PEDIDOS já criados (listagem paginada e detalhe): anexa `p.avisoPreco` e `it.avisoPreco`.
 * Exige `p.itens[]` com `valor`, `valorBase`, `produtoId`, `emPromocao`, `nomePromocao` (já vêm do include).
 * Bonificação e pedido sem itens → `avisoPreco: null`. Pedido que nasceu da fila (canalOrigem SITE_CONGELADOS)
 * usa a tabela ATUAL como referência (a aprovação grava valorBase = valor) e herda a promoção da fila.
 * Uma consulta extra por página, só se houver pedido da fila.
 */
async function anexarEmPedidos(pedidos) {
    const lista = (pedidos || []).filter(Boolean);
    if (!lista.length) return;
    const tol = await lerTolerancia();

    // 1) pedidos que vieram da fila do Site/Ana: referência = tabela atual
    const idsFila = lista.filter(p => p.canalOrigem === 'SITE_CONGELADOS' && filaAindaAvaliavel(p) && !semAvisoSempre(p)).map(p => p.id);
    const filaPorPedido = new Map();
    if (idsFila.length) {
        const filas = await prisma.congeladosPedido.findMany({
            where: { pedidoId: { in: idsFila } },
            select: {
                pedidoId: true,
                tabelaPrecoId: true,
                itens: { select: { precoUnitario: true, promocaoId: true, nomePromocao: true, congeladosProduto: { select: { produtoId: true, precoCongelados: true, produto: { select: { valorVenda: true } } } } } },
            },
        });
        const acrescimos = await acrescimosPorTabela(filas.map(f => f.tabelaPrecoId));
        for (const f of filas) {
            if (!f.pedidoId || !f.tabelaPrecoId || !acrescimos.has(f.tabelaPrecoId)) continue;
            const porProduto = new Map();
            for (const fi of f.itens) {
                const cp = fi.congeladosProduto;
                if (!cp?.produtoId) continue;
                const base = cp.precoCongelados != null ? Number(cp.precoCongelados) : Number(cp.produto?.valorVenda);
                // o mesmo produto pode aparecer 2× (linha normal + linha de promoção): guarda todas
                if (!porProduto.has(cp.produtoId)) porProduto.set(cp.produtoId, []);
                porProduto.get(cp.produtoId).push({
                    precoUnitario: Number(fi.precoUnitario),
                    precoTabela: precoTabelaCliente(base, acrescimos.get(f.tabelaPrecoId)),
                    emPromocao: !!fi.promocaoId || !!fi.nomePromocao,
                    nomePromocao: fi.nomePromocao || null,
                });
            }
            filaPorPedido.set(f.pedidoId, porProduto);
        }
    }

    // 2) classifica
    for (const p of lista) {
        if (!Array.isArray(p.itens) || !p.itens.length) { p.avisoPreco = null; continue; }
        if (semAvisoSempre(p) || (p.canalOrigem === 'SITE_CONGELADOS' && !filaAindaAvaliavel(p))) { p.avisoPreco = null; p.itens.forEach(i => { i.avisoPreco = null; }); continue; }
        const daFila = filaPorPedido.get(p.id);
        const avisos = [];
        for (const it of p.itens) {
            // aprovação grava valor = precoUnitario da fila: casa a linha pelo produto + preço (cai na 1ª se não achar)
            const refs = daFila ? (daFila.get(it.produtoId) || []) : [];
            const ref = refs.find(r => Math.abs(r.precoUnitario - Number(it.valor)) < 0.005) || refs[0] || null;
            let aviso;
            if (p.canalOrigem === 'SITE_CONGELADOS' && !daFila) {
                aviso = null; // veio da fila mas sem condição de preço/registro da fila: nunca compara com valorBase (= valor)
            } else if (daFila) {
                aviso = ref ? classificarItem({
                    precoPedido: it.valor, precoTabela: ref.precoTabela,
                    emPromocao: ref.emPromocao || !!it.emPromocao, nomePromocao: ref.nomePromocao || it.nomePromocao || null,
                }, tol) : null;
            } else {
                aviso = classificarItem({
                    precoPedido: it.valor, precoTabela: it.valorBase,
                    emPromocao: !!it.emPromocao, nomePromocao: it.nomePromocao || null,
                }, tol);
            }
            it.avisoPreco = aviso;
            avisos.push(aviso);
        }
        p.avisoPreco = resumir(avisos, tol);
    }
}

module.exports = { classificarItem, resumir, filaAindaAvaliavel, semAvisoSempre, precoTabelaCliente, anexarNaFila, anexarEmPedidos };
