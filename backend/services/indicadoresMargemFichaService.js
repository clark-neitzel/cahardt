/**
 * Indicadores de Gestão — ficha do produto para a "receita sugerida" (E2 do plano margem-alvo,
 * seção "DECISÕES DO DONO"). Somente LEITURA. O cálculo do corte é do frontend.
 *
 * Regra de montagem, a partir da ficha efetiva do produto:
 *  - ItemPcp.tipo 'EMB'                       → linha fixa (embalagem nunca muda);
 *  - SUB em unidade UN com ficha vigente      → PEÇA (coxinha, risole…): abre a ficha dela num grupo
 *                                               próprio; a CONTAGEM de peças não é linha cortável;
 *  - SUB ou PA em UN que não foi aberto (sem ficha) → CONTAGEM (`contagem`): linha fixa, não se corta;
 *  - todo o resto (massa/recheio em KG/L, MP, SUB sem ficha em KG/L) → linha cortável, sem abrir.
 * `pecasNoPacote` conta só o que entra DIRETO na ficha do produto (SUB/PA em UN, com ou sem ficha).
 * Vale o tipo do ItemPcp, nunca o de ReceitaItem (as fichas gravam embalagem como 'MP').
 *
 * O custo espelha custoFicha (indicadoresCustoService), inclusive o arredondamento a 4 casas em
 * CADA nível: as linhas de um nível são ajustadas por round4(total)/total para a soma fechar com o
 * número que a tabela de produtos mostra.
 */
const prisma = require('../config/database');
const custo = require('./indicadoresCustoService');

const TOLERANCIA = 0.0001;
const TTL_FICHAS = 60 * 1000; // mesma chave/TTL do ctxFichas de indicadoresGestaoService (mesmo número da tabela)
const r8 = (v) => Math.round(Number(v) * 1e8) / 1e8;

/** Rendimento líquido (já descontada a perda) — igual ao de custoFicha. */
function rendimentoLiquido(receita) {
    const base = Number(receita.rendimentoBase) || 0;
    const perda = receita.perdaPercentual != null ? Number(receita.perdaPercentual) : 0;
    return base > 0 ? base * (1 - perda / 100) : 0;
}

/** Custo de 1 unidade do ingrediente — mesmos ramos de custoFicha. */
function custoDoIngrediente(ip, ctx, visitados) {
    if (ip.tipo === 'SUB') {
        const sub = ctx.receitaPorItemPcp.get(ip.id);
        if (sub) {
            const c = custo.custoFicha(sub, ctx, custo.resolverAtual, null, visitados);
            return { custoUn: c.custoPorUnidade, semPreco: c.temCustoFaltando };
        }
        if (ip.custoUnitario != null) return { custoUn: Number(ip.custoUnitario), semPreco: false };
        return { custoUn: 0, semPreco: true };
    }
    const c = custo.resolverAtual(ip);
    return c != null && c > 0 ? { custoUn: c, semPreco: false } : { custoUn: 0, semPreco: true };
}

/** Subproduto ou produto pronto contado em unidade: é a quantidade de peças. */
function ehContado(ip) {
    return (ip.tipo === 'SUB' || ip.tipo === 'PA') && String(ip.unidade || '').trim().toUpperCase() === 'UN';
}

/**
 * Peças por unidade vendida: só o 1º nível da ficha do produto (peça dentro de peça não soma). PURA.
 * @returns {number|null} null quando a ficha não tem nada contado em peça
 */
function contarPecas(receita, fator = 1) {
    const liquido = receita ? rendimentoLiquido(receita) : 0;
    if (!(liquido > 0)) return null;
    const total = receita.itens.reduce((s, i) => s + (i.itemPcp && ehContado(i.itemPcp) ? Number(i.quantidade) || 0 : 0), 0);
    return total > 0 ? r8((total / liquido) * fator) : null;
}

/** A ficha da peça que a linha abre, ou null (linha comum). `caminho` = receitas já abertas (ciclo). */
function fichaDaPeca(ip, ctx, caminho) {
    if (ip.tipo !== 'SUB' || !ehContado(ip)) return null;
    const sub = ctx.receitaPorItemPcp.get(ip.id);
    if (!sub || caminho.has(sub.id) || !(rendimentoLiquido(sub) > 0)) return null;
    return sub;
}

/**
 * Monta os grupos da ficha. PURA.
 * @param receita ficha efetiva do produto (formato de carregarFichasVigentes)
 * @param ctx     { receitaPorItemPcp }
 * @param fator   fator da ficha de referência (1 na própria)
 * @returns {Array<{ id, peca, pecasPorProduto, contemPeca, linhas }>} peças primeiro, linhas diretas do produto por último
 */
function montarGrupos(receita, ctx, fator = 1) {
    if (!receita) return [];
    const diretas = { id: 'direto', peca: null, pecasPorProduto: null, contemPeca: false, linhas: [] };
    const pecas = [];
    let seqLinha = 0;

    // multiplicador = quantas unidades DESTA receita entram em 1 unidade vendida
    // escala        = ajuste de arredondamento acumulado dos níveis acima
    const abrir = (rec, grupo, multiplicador, escala, visitados) => {
        const caminho = new Set(visitados).add(rec.id);
        const liquido = rendimentoLiquido(rec);
        const calculadas = rec.itens.filter((i) => i.itemPcp).map((item) => ({
            ip: item.itemPcp,
            quantidade: Number(item.quantidade) || 0,
            ...custoDoIngrediente(item.itemPcp, ctx, caminho)
        }));
        const total = liquido > 0
            ? calculadas.reduce((s, l) => s + l.custoUn * l.quantidade, 0) / liquido
            : 0;
        const escalaAqui = escala * (total > 0 ? custo.round4(total) / total : 1);

        for (const l of calculadas) {
            const porUnidadeDaReceita = liquido > 0 ? l.quantidade / liquido : 0;
            const porProduto = porUnidadeDaReceita * multiplicador;
            const sub = fichaDaPeca(l.ip, ctx, caminho);
            if (sub) {
                // peça com outra peça dentro: as linhas dela não são o peso inteiro
                if (grupo.peca != null) grupo.contemPeca = true;
                const g = { id: `peca-${pecas.length + 1}`, peca: l.ip.nome, pecasPorProduto: r8(porProduto), contemPeca: false, linhas: [] };
                pecas.push(g);
                abrir(sub, g, porProduto, escalaAqui, caminho);
                continue;
            }
            const tipo = l.ip.tipo === 'SUB' || l.ip.tipo === 'EMB' ? l.ip.tipo : 'MP';
            grupo.linhas.push({
                id: `l${++seqLinha}`,
                itemPcpId: l.ip.id,
                nome: l.ip.nome,
                unidade: l.ip.unidade,
                tipo,
                fixo: tipo === 'EMB' || ehContado(l.ip),
                contagem: ehContado(l.ip),
                // PA em UN que tem ficha própria: o aviso não pode dizer que "não tem ficha"
                prontoComFicha: l.ip.tipo === 'PA' && ctx.receitaPorItemPcp.has(l.ip.id),
                qtdPorPeca: grupo.peca != null ? r8(porUnidadeDaReceita) : null,
                qtdPorProduto: r8(porProduto),
                custoPorProduto: r8(l.custoUn * porProduto * escalaAqui),
                semPreco: l.semPreco
            });
        }
    };

    abrir(receita, diretas, fator, 1, new Set());
    // peça que só contém outra peça fica sem linha própria: não vira grupo vazio
    return [...pecas, diretas].filter((g) => g.linhas.length > 0);
}

/** Soma das linhas × custo da tabela. PURA. Sem custo na tabela = não fecha. */
function conferirFechamento(grupos, custoFichaUn) {
    const soma = grupos.reduce((s, g) => s + g.linhas.reduce((t, l) => t + l.custoPorProduto, 0), 0);
    if (custoFichaUn == null) return { fecha: false, diferenca: null };
    const diferenca = r8(soma - custoFichaUn);
    return { fecha: Math.abs(diferenca) <= TOLERANCIA + 1e-9, diferenca };
}

/**
 * Resposta de GET /produtos/:produtoId/ficha-margem.
 * Sem permissão de receitas a ficha nem é carregada.
 */
async function fichaMargem(produtoId, { podeVerReceita }) {
    const produto = await prisma.produto.findUnique({ where: { id: produtoId }, select: { id: true, nome: true } });
    if (!produto) {
        const e = new Error('Produto não encontrado.');
        e.status = 404;
        throw e;
    }
    const resposta = { produtoId: produto.id, nome: produto.nome, fichaBloqueada: !podeVerReceita, ficha: null };
    if (!podeVerReceita) return resposta;

    const ctx = await custo.comCache('ctxFichas', TTL_FICHAS, () => custo.carregarFichasVigentes());
    const efetiva = custo.fichaEfetiva(ctx, produto.id);
    if (!efetiva) return resposta; // revenda / sem classe

    const [custos, origem] = await Promise.all([
        custo.custoAgora([produto.id], ctx),
        efetiva.ref
            ? prisma.produto.findUnique({ where: { id: efetiva.refProdutoId }, select: { nome: true } })
            : null
    ]);
    const atual = custos.get(produto.id);
    const custoFichaUn = atual && atual.custo != null ? custo.round4(atual.custo) : null;
    const receita = ctx.receitaPorItemPcp.get(efetiva.itemPcpId);
    const grupos = montarGrupos(receita, ctx, efetiva.fator);

    resposta.ficha = {
        tipoFicha: efetiva.ref ? 'REFERENCIA' : 'PROPRIA',
        produtoOrigem: origem?.nome || null,
        fator: efetiva.fator,
        custoFichaUn,
        ...conferirFechamento(grupos, custoFichaUn),
        pecasNoPacote: contarPecas(receita, efetiva.fator),
        grupos
    };
    return resposta;
}

module.exports = { fichaMargem, montarGrupos, conferirFechamento, contarPecas };
