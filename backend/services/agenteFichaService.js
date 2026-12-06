// Ficha técnica e NECESSIDADE DE MATÉRIA-PRIMA, SÓ LEITURA, para o agente (Luke):
//   GET /api/agente/v1/ficha-tecnica/:chave          — a ficha vigente de um produto, explodida até o insumo
//   GET /api/agente/v1/estoque/necessidade-mp        — quanta MP os produtos acabados em estoque "consumiram" (saldo × ficha)
// Reaproveita indicadoresCustoService (a MESMA ficha vigente / ficha de referência / explosão de sub-receita dos Indicadores).
// Nada aqui grava: só findMany/findFirst.
//
// Unidades: a ficha rende na unidade do ItemPcp resultado; o saldo do produto está na unidade do cadastro dele (UN, CX...).
// O serviço NÃO converte — quando as unidades não casam, AVISA (avisos.unidade / avisosUnidade) e quem decide é uma pessoa.
const prisma = require('../config/database');
const ind = require('./indicadoresCustoService');

const CATEGORIA_ACABADO = 'Produto Acabado';
const MAX_FONTES = 5;

class FichaErro extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const r3 = (v) => Math.round(Number(v) * 1000) / 1000;
const r4 = (v) => Math.round(Number(v) * 10000) / 10000;
const upper = (v) => String(v == null ? '' : v).trim().toUpperCase();

// Mesmo critério de GET /api/pcp/receitas (permissoes.pcp.receitas) e de GET /api/pcp/estoque (permissoes.pcp.estoque).
function temPcp(permissoes, area) {
    return !!(permissoes && (permissoes.admin || (permissoes.pcp && permissoes.pcp[area])));
}

/** Sub-receitas (SUB) usadas na ficha que NÃO têm receita vigente: o consumo delas fica fora da explosão. */
function subSemFichaDe(receita, ctx, acc = new Map(), visitados = new Set()) {
    if (!receita || visitados.has(receita.id)) return acc;
    const v = new Set(visitados);
    v.add(receita.id);
    for (const it of receita.itens || []) {
        const ip = it.itemPcp;
        if (!ip || ip.tipo !== 'SUB') continue;
        const sub = ctx.receitaPorItemPcp.get(ip.id);
        if (sub) subSemFichaDe(sub, ctx, acc, v);
        else if (!acc.has(ip.id)) acc.set(ip.id, { itemPcpId: ip.id, nome: ip.nome });
    }
    return acc;
}

/** Onde estão as compras (CompraItem) de cada insumo: 'itemPcp' | 'produto' | null — para saber QUAL registro acertar (custo/estoque). */
async function comprasEmDe(insumos) {
    const ids = insumos.map((i) => i.id);
    const produtoIds = insumos.map((i) => i.produtoId).filter(Boolean);
    const [porItem, porProduto] = await Promise.all([
        ids.length ? prisma.compraItem.findMany({ where: { estornado: false, itemPcpId: { in: ids } }, select: { itemPcpId: true }, distinct: ['itemPcpId'] }) : [],
        produtoIds.length ? prisma.compraItem.findMany({ where: { estornado: false, produtoId: { in: produtoIds } }, select: { produtoId: true }, distinct: ['produtoId'] }) : [],
    ]);
    const setItem = new Set(porItem.map((c) => c.itemPcpId));
    const setProd = new Set(porProduto.map((c) => c.produtoId));
    return (ip) => (setItem.has(ip.id) ? 'itemPcp' : (ip.produtoId && setProd.has(ip.produtoId) ? 'produto' : null));
}

/** Aviso de unidade (ou null): a ficha rende em `unidadeFicha`; o produto é vendido/estocado em `unidadeProduto`. NÃO converte. */
function avisoUnidade({ unidadeProduto, unidadeFicha, quantidadePorCaixa }) {
    const msgs = [];
    if (upper(unidadeProduto) && upper(unidadeFicha) && upper(unidadeProduto) !== upper(unidadeFicha)) {
        msgs.push(`A ficha rende em ${unidadeFicha}, mas o produto é estocado/vendido em ${unidadeProduto}. Nenhuma conversão foi feita: a quantidade por unidade final está na unidade da ficha.`);
    }
    if (quantidadePorCaixa != null && Number(quantidadePorCaixa) > 0) {
        msgs.push(`O produto tem quantidade por caixa (${quantidadePorCaixa}); confira se o saldo/ficha estão por caixa ou por unidade. Nenhuma conversão foi feita.`);
    }
    return msgs.length ? { unidadeProduto: unidadeProduto || null, unidadeFicha: unidadeFicha || null, quantidadePorCaixa: quantidadePorCaixa == null ? null : Number(quantidadePorCaixa), mensagens: msgs } : null;
}

const SELECT_INSUMO = { id: true, codigo: true, nome: true, tipo: true, unidade: true, ativo: true, estoqueAtual: true, custoUnitario: true, produtoId: true, produto: { select: { custoManual: true } } };

function formatarInsumo(ip, qtdPorUnidade, comprasEm) {
    const custo = ind.resolverAtual(ip); // o custo que a ficha usa: Produto.custoManual > 0, senão ItemPcp.custoUnitario
    const compraProd = ip.produto && ip.produto.custoManual != null ? Number(ip.produto.custoManual) : 0;
    return {
        itemPcpId: ip.id,
        codigo: ip.codigo,
        nome: ip.nome,
        tipo: ip.tipo,
        unidade: ip.unidade,
        qtdPorUnidade: r4(qtdPorUnidade),
        estoqueAtual: r3(num(ip.estoqueAtual)),
        custoUnitario: custo == null ? null : r4(custo),
        custoOrigem: custo == null ? null : (compraProd > 0 ? 'produto' : 'itemPcp'),
        produtoId: ip.produtoId || null,
        comprasEm: comprasEm(ip),
    };
}

/** Produto pelo id (uuid) ou código. 404 claro. */
async function acharProduto(chave) {
    const k = String(chave || '').trim();
    if (!k) throw new FichaErro(400, 'Informe o id ou o código do produto.');
    const linhas = await prisma.produto.findMany({
        where: { OR: [{ id: k }, { codigo: k }] },
        select: { id: true, codigo: true, nome: true, unidade: true, ativo: true, quantidadePorCaixa: true },
        take: 2,
    });
    const p = linhas.find((x) => x.id === k) || linhas[0];
    if (!p) throw new FichaErro(404, 'Produto não encontrado.');
    return p;
}

// ───────────────────────── GET /ficha-tecnica/:chave ─────────────────────────
async function fichaTecnica(permissoes, chave) {
    if (!temPcp(permissoes, 'receitas')) throw new FichaErro(403, 'Sem permissão para ver fichas técnicas (PCP → Receitas). Peça ao administrador para liberar.');
    const produto = await acharProduto(chave);
    const ctx = await ind.carregarFichasVigentes();
    const fe = ind.fichaEfetiva(ctx, produto.id);
    if (!fe) throw new FichaErro(404, `O produto "${produto.nome}" não tem ficha técnica vigente (nem própria nem de referência).`);
    const receita = ctx.receitaPorItemPcp.get(fe.itemPcpId);
    if (!receita) throw new FichaErro(404, `O produto "${produto.nome}" não tem ficha técnica vigente.`);

    const base = num(receita.rendimentoBase);
    const perda = receita.perdaPercentual != null ? num(receita.perdaPercentual) : 0;
    const liquido = base > 0 ? base * (1 - perda / 100) : 0;

    const explodida = ind.explodirFicha(receita, ctx, fe.fator); // Map itemPcpId -> qtd por 1 unidade final
    const idsPrimeiroNivel = (receita.itens || []).map((i) => i.itemPcp && i.itemPcp.id).filter(Boolean);
    const idsTodos = [...new Set([...idsPrimeiroNivel, ...explodida.keys()])];
    const insumos = idsTodos.length ? await prisma.itemPcp.findMany({ where: { id: { in: idsTodos } }, select: SELECT_INSUMO }) : [];
    const porId = new Map(insumos.map((i) => [i.id, i]));
    const comprasEm = await comprasEmDe(insumos);

    const itens = [];
    for (const it of receita.itens || []) {
        const ip = it.itemPcp && porId.get(it.itemPcp.id);
        if (!ip) continue;
        const porUn = liquido > 0 ? (num(it.quantidade) / liquido) * fe.fator : 0;
        itens.push({
            ...formatarInsumo(ip, porUn, comprasEm),
            quantidadeNaReceita: r3(num(it.quantidade)),
            ehSubReceita: ip.tipo === 'SUB',
            temFichaPropria: ip.tipo === 'SUB' ? ctx.receitaPorItemPcp.has(ip.id) : null,
        });
    }
    const lista = [...explodida.entries()]
        .map(([id, q]) => (porId.get(id) ? formatarInsumo(porId.get(id), q, comprasEm) : null))
        .filter(Boolean)
        .sort((a, b) => a.tipo.localeCompare(b.tipo) || a.nome.localeCompare(b.nome, 'pt-BR'));

    const sub = [...subSemFichaDe(receita, ctx).values()];
    if (sub.length) {
        const subIps = await prisma.itemPcp.findMany({ where: { id: { in: sub.map((s) => s.itemPcpId) } }, select: { id: true, codigo: true } });
        const cod = new Map(subIps.map((s) => [s.id, s.codigo]));
        for (const s of sub) s.codigo = cod.get(s.itemPcpId) || null;
    }
    const unidadeFicha = receita.itemPcp ? receita.itemPcp.unidade : null;
    const aviso = avisoUnidade({ unidadeProduto: produto.unidade, unidadeFicha, quantidadePorCaixa: produto.quantidadePorCaixa });
    const custo = ind.custoFicha(receita, ctx);

    let refProduto = null;
    if (fe.ref && fe.refProdutoId) {
        refProduto = await prisma.produto.findUnique({ where: { id: fe.refProdutoId }, select: { id: true, codigo: true, nome: true } });
    }

    return {
        produto: { id: produto.id, codigo: produto.codigo, nome: produto.nome, unidade: produto.unidade, quantidadePorCaixa: produto.quantidadePorCaixa == null ? null : produto.quantidadePorCaixa, ativo: produto.ativo !== false },
        fonte: fe.ref
            ? { tipo: 'referencia', fator: fe.fator, produtoReferencia: refProduto }
            : { tipo: 'propria', fator: 1, produtoReferencia: null },
        receita: {
            id: receita.id, versao: receita.versao,
            rendimentoBase: r3(base), perdaPercentual: perda, rendimentoLiquido: r3(liquido),
            unidade: unidadeFicha, itemResultado: receita.itemPcp ? { itemPcpId: receita.itemPcp.id, nome: receita.itemPcp.nome } : null,
        },
        custoPorUnidade: r4(custo.custoPorUnidade * fe.fator),
        temCustoFaltando: custo.temCustoFaltando === true,
        itens,
        explodida: lista,
        avisos: {
            subSemFicha: sub,
            unidade: aviso ? [aviso] : [],
        },
        observacao: 'qtdPorUnidade = quantidade do insumo para 1 unidade final (rendimento líquido da ficha, já com a perda). `comprasEm` diz onde as compras do insumo estão registradas: "itemPcp" (acerte pelo ajuste/inventário do PCP) ou "produto" (acerte pelo estoque do produto vinculado, `produtoId`).',
    };
}

// ───────────────────────── GET /estoque/necessidade-mp ─────────────────────────
// base=total (estoqueTotal, o que está na prateleira) | disponivel (estoqueDisponivel = total − reservado por pedidos).
async function necessidadeMp(permissoes, query = {}) {
    if (!temPcp(permissoes, 'estoque')) throw new FichaErro(403, 'Sem permissão para ver o estoque do PCP (PCP → Estoque). Peça ao administrador para liberar.');
    const base = String(query.base || 'total').trim().toLowerCase();
    if (!['total', 'disponivel'].includes(base)) throw new FichaErro(400, 'base inválida: use "total" ou "disponivel".');
    const campo = base === 'total' ? 'estoqueTotal' : 'estoqueDisponivel';

    const produtos = await prisma.produto.findMany({
        where: { ativo: true, categoria: { equals: CATEGORIA_ACABADO, mode: 'insensitive' } },
        select: { id: true, codigo: true, nome: true, unidade: true, quantidadePorCaixa: true, estoqueTotal: true, estoqueDisponivel: true },
    });
    const comSaldo = produtos.filter((p) => num(p[campo]) > 0);

    const ctx = await ind.carregarFichasVigentes();
    const semFicha = [];
    const avisosUnidade = [];
    const subSemFicha = new Map(); // itemPcpId -> { itemPcpId, nome, usadoEm: [codigo] }
    const necessario = new Map(); // itemPcpId -> { total, fontes: Map<produtoId, {produto, quantidade}> }

    for (const p of comSaldo) {
        const saldo = num(p[campo]);
        const fe = ind.fichaEfetiva(ctx, p.id);
        const receita = fe ? ctx.receitaPorItemPcp.get(fe.itemPcpId) : null;
        if (!receita) { semFicha.push({ produtoId: p.id, codigo: p.codigo, nome: p.nome, saldo: r3(saldo) }); continue; }

        const av = avisoUnidade({ unidadeProduto: p.unidade, unidadeFicha: receita.itemPcp ? receita.itemPcp.unidade : null, quantidadePorCaixa: p.quantidadePorCaixa });
        if (av) avisosUnidade.push({ produtoId: p.id, codigo: p.codigo, nome: p.nome, ...av });

        for (const s of subSemFichaDe(receita, ctx).values()) {
            if (!subSemFicha.has(s.itemPcpId)) subSemFicha.set(s.itemPcpId, { itemPcpId: s.itemPcpId, nome: s.nome, usadoEm: [] });
            const u = subSemFicha.get(s.itemPcpId).usadoEm;
            if (u.length < 20 && !u.includes(p.codigo)) u.push(p.codigo);
        }

        for (const [ipId, porUn] of ind.explodirFicha(receita, ctx, fe.fator)) {
            const qtd = porUn * saldo;
            if (!necessario.has(ipId)) necessario.set(ipId, { total: 0, fontes: new Map() });
            const n = necessario.get(ipId);
            n.total += qtd;
            const f = n.fontes.get(p.id) || { produtoId: p.id, codigo: p.codigo, nome: p.nome, saldo: r3(saldo), quantidade: 0 };
            f.quantidade += qtd;
            n.fontes.set(p.id, f);
        }
    }

    const ids = [...necessario.keys()];
    const insumos = ids.length ? await prisma.itemPcp.findMany({ where: { id: { in: ids } }, select: SELECT_INSUMO }) : [];
    const porId = new Map(insumos.map((i) => [i.id, i]));
    const comprasEm = await comprasEmDe(insumos);

    const necessidades = [];
    for (const [id, n] of necessario) {
        const ip = porId.get(id);
        if (!ip) continue;
        const estoque = num(ip.estoqueAtual);
        necessidades.push({
            itemPcpId: ip.id,
            produtoId: ip.produtoId || null,
            codigo: ip.codigo,
            nome: ip.nome,
            tipo: ip.tipo,
            unidade: ip.unidade,
            necessario: r3(n.total),
            estoqueAtual: r3(estoque),
            diferenca: r3(estoque - n.total), // estoqueAtual − necessário: negativo = a matéria-prima NÃO cobre o que os acabados em estoque representam
            comprasEm: comprasEm(ip),
            principaisFontes: [...n.fontes.values()].sort((a, b) => b.quantidade - a.quantidade).slice(0, MAX_FONTES)
                .map((f) => ({ ...f, quantidade: r3(f.quantidade) })),
        });
    }
    necessidades.sort((a, b) => a.diferenca - b.diferenca || a.nome.localeCompare(b.nome, 'pt-BR'));

    return {
        base,
        totalAcabadosComSaldo: comSaldo.length,
        comFicha: comSaldo.length - semFicha.length,
        necessidades,
        produtosSemFicha: semFicha.sort((a, b) => b.saldo - a.saldo),
        subSemFicha: [...subSemFicha.values()],
        avisosUnidade,
        observacao: 'necessario = soma, por insumo, de (saldo do produto acabado × quantidade do insumo por unidade na ficha vigente, sub-receitas explodidas). É o que o estoque de acabados "já consumiu" de matéria-prima — base para acertar o estoque de MP depois da produção. diferenca = estoqueAtual − necessario. Produtos sem ficha e sub-receitas sem ficha ficam FORA da conta (veja produtosSemFicha e subSemFicha). Unidades não são convertidas: veja avisosUnidade.',
    };
}

module.exports = { fichaTecnica, necessidadeMp, FichaErro, temPcp, avisoUnidade, subSemFichaDe };
