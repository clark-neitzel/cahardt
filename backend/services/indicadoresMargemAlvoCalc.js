/**
 * Indicadores de Gestão — margem ALVO por produto (plano: docs/plano-indicadores-margem-alvo.md §2).
 *
 * FUNÇÕES PURAS: sem banco, sem relógio, sem I/O. Quem chama (indicadoresGestaoService.produtos)
 * carrega os números; aqui só se faz a conta. Mesma conta que o front usa na interpolação do
 * "como chegar" — por isso o servidor devolve `k`, `precoNecessario` e `custoIdeal` prontos.
 *
 * Régua = a MESMA do cartão "Margem de contribuição" (receita líquida de imposto, descontadas as
 * despesas variáveis):
 *   RL_un  = P·(1−τ)
 *   MC_un  = P·(1−τ−δ) − C
 *   MC%    = MC_un ÷ RL_un
 *   k      = (1−τ)(1−a) − δ     (fração do preço que pode ser custo para dar exatamente o alvo)
 *   P*     = C ÷ k  (arredonda PARA CIMA ao centavo — garante margem ≥ alvo)
 *   C*     = P × k  (arredonda PARA BAIXO ao centavo — garante margem ≥ alvo)
 *
 * Dado faltando NUNCA vira "no alvo" nem zero enganoso (tabela 2.4 do plano).
 */

/** Abaixo disso nenhum preço resolve ("alvo inviável com as despesas de hoje"). */
const K_MINIMO = 0.05;
/** Tolerância de ponto flutuante nos arredondamentos de centavo (21,66 não pode virar 21,65). */
const EPS = 1e-6;

const ok = (v) => typeof v === 'number' && Number.isFinite(v);
const r2 = (v) => Math.round(v * 100) / 100;
const r4 = (v) => Math.round(v * 10000) / 10000;
const ceil2 = (v) => Math.ceil(v * 100 - EPS) / 100;
const floor2 = (v) => Math.floor(v * 100 + EPS) / 100;

/**
 * Taxas do período: δ (despesa variável ÷ receita bruta) e τ (imposto) do produto.
 *  - ALIQUOTA: τ = aliquota × (receita faturada com nota do produto ÷ receita do produto)
 *              (pedido especial não paga imposto).
 *  - PAGO (sem alíquota cadastrada): τ = imposto do período ÷ receita bruta do período.
 * Devolve null no que não dá para calcular (nunca zero "de enfeite").
 */
function taxas({ impostoOrigem, aliquotaPct, receitaProduto, receitaFatProduto, impostoPeriodo, receitaBrutaPeriodo, despesasVariaveisPeriodo, semSentido }) {
    let delta = null;
    if (!semSentido && ok(receitaBrutaPeriodo) && receitaBrutaPeriodo > 0 && ok(despesasVariaveisPeriodo)) {
        delta = Math.max(0, despesasVariaveisPeriodo / receitaBrutaPeriodo);
    }
    let tau = null;
    if (impostoOrigem === 'ALIQUOTA') {
        if (ok(aliquotaPct) && ok(receitaProduto) && receitaProduto > 0 && ok(receitaFatProduto)) {
            tau = (aliquotaPct / 100) * Math.min(1, Math.max(0, receitaFatProduto / receitaProduto));
        }
    } else if (ok(receitaBrutaPeriodo) && receitaBrutaPeriodo > 0 && ok(impostoPeriodo)) {
        tau = Math.max(0, impostoPeriodo / receitaBrutaPeriodo);
    }
    return { tau, delta };
}

/**
 * Margem de um produto na régua completa + o caminho até o alvo.
 * @param {object} p
 * @param {number|null} p.P        preço médio praticado (R/q)
 * @param {number|null} p.C        custo variável por unidade (null/≤0 = sem custo)
 * @param {number|null} p.tau      imposto (fração do preço)
 * @param {number|null} p.delta    despesa variável (fração do preço)
 * @param {number} p.q             quantidade vendida
 * @param {number|null} p.alvoPct  margem alvo em % (meta MC_PCT); null = sem meta cadastrada
 * @param {boolean} [p.custoIncompleto] custo conhecido só em parte (item sem custo, insumo sem preço)
 * @returns {object} status: 'abaixo' | 'no_alvo' | 'sem_dado' | 'sem_alvo'
 */
function margemDoProduto({ P, C, tau, delta, q, alvoPct, custoIncompleto = false }) {
    const vazio = (status, motivoSemDado) => ({
        status, motivoSemDado, custoIncompleto: !!custoIncompleto,
        alvoPct: ok(alvoPct) ? alvoPct : null, tau: null, delta: null,
        mcContribUn: null, mcContribPct: null, mcContribTotal: null, diferencaAlvoPt: null,
        k: null, kPleno: null, viavel: null, precoNecessario: null, custoIdeal: null,
        aumentoPrecoPct: null, reducaoCustoPct: null, faltaMargemPeriodo: null
    });

    if (!ok(P) || P <= 0 || !ok(q) || q <= 0) return vazio('sem_dado', 'sem_preco');
    if (!ok(C) || C <= 0) return vazio('sem_dado', 'sem_custo');
    if (!ok(tau) || !ok(delta) || tau >= 1) return vazio('sem_dado', 'sem_taxas');

    const rlUn = P * (1 - tau);
    const mcUn = P * (1 - tau - delta) - C;
    const mcPct = (mcUn / rlUn) * 100;
    const base = {
        custoIncompleto: !!custoIncompleto,
        tau: r4(tau), delta: r4(delta),
        mcContribUn: r2(mcUn), mcContribPct: r2(mcPct), mcContribTotal: r2(mcUn * q)
    };

    if (!ok(alvoPct)) {
        return { ...vazio('sem_alvo', null), ...base };
    }
    const a = alvoPct / 100;
    const k = (1 - tau) * (1 - a) - delta;
    const viavel = k > K_MINIMO + 1e-9; // folga de ponto flutuante: k = 0,05 "exato" nunca pode passar
    const abaixo = mcPct < alvoPct;

    // Custo incompleto nunca vira "no alvo": a margem real é ≤ à mostrada.
    let status = abaixo ? 'abaixo' : 'no_alvo';
    let motivoSemDado = null;
    if (!abaixo && custoIncompleto) { status = 'sem_dado'; motivoSemDado = 'custo_incompleto'; }

    const out = {
        ...base, status, motivoSemDado, alvoPct,
        diferencaAlvoPt: r2(mcPct - alvoPct),
        k: r4(k), kPleno: k, viavel, // kPleno = k sem arredondar: é o que o front usa na régua preço × custo
        precoNecessario: null, custoIdeal: null, aumentoPrecoPct: null, reducaoCustoPct: null,
        faltaMargemPeriodo: abaixo ? r2(Math.max(0, q * (a * rlUn - mcUn))) : 0
    };
    if (viavel) {
        const pStar = ceil2(C / k);
        const cStar = floor2(P * k);
        out.precoNecessario = pStar;
        out.custoIdeal = cStar;
        out.aumentoPrecoPct = r2((pStar / P - 1) * 100);
        out.reducaoCustoPct = r2((1 - cStar / C) * 100);
    }
    return out;
}

/**
 * Ponto s ∈ [0,1] da régua preço × custo (0 = tudo no custo, 1 = tudo no preço).
 *
 * CONTA EXATA (o front repete esta mesma conta com k, precoNecessario (P*) e custoIdeal (C*) que o
 * servidor devolveu em `margem`; P é o `precoMedio` da linha; ceil2/floor2 abaixo):
 *   ceil2(v)  = Math.ceil(v*100 − 1e-6) / 100      (centavo PARA CIMA, tolerando ponto flutuante)
 *   floor2(v) = Math.floor(v*100 + 1e-6) / 100     (centavo PARA BAIXO)
 *   s = 0  →  preco = P            (preço atual, SEM arredondar)  ·  custo = C*  (= margem.custoIdeal)
 *   s = 1  →  preco = P*           (= margem.precoNecessario, exato)
 *   0<s<1  →  preco = ceil2(P + s·(P* − P)), limitado ao intervalo [min(P,P*), max(P,P*)]
 *   custo  = floor2(preco · k)     (em s=0 isso é exatamente custoIdeal)
 *   ATENÇÃO: aqui k = (1−τ)(1−a)−δ com τ e δ SEM arredondar. O `margem.k` do JSON tem 4 casas (r4) e
 *   `margem.tau/delta` também; com o k de 4 casas o custo pode errar 1 centavo e a margem ficar um
 *   triz abaixo do alvo. Por isso o front usa `margem.kPleno` (k sem arredondar), nunca `margem.k`.
 *   ganhoPeriodo = q·(a·preco·(1−τ) − MC_un)      (a = alvo/100; MC_un = P·(1−τ−δ) − C)
 * Garantia: em qualquer s, com o preço `preco` e o custo `custo`, a margem fica ≥ alvo
 * (custo é sempre arredondado para BAIXO e preço sempre para CIMA).
 * Devolve null quando o alvo é inviável ou falta dado.
 */
function misturaPrecoCusto({ P, C, tau, delta, q, alvoPct, s }) {
    const m = margemDoProduto({ P, C, tau, delta, q, alvoPct });
    if (!m.viavel || m.precoNecessario == null) return null;
    const ss = Math.min(1, Math.max(0, Number(s)));
    if (!Number.isFinite(ss)) return null;
    const a = alvoPct / 100;
    const k = (1 - tau) * (1 - a) - delta; // k pleno (sem r4): é o mesmo de margemDoProduto
    let pS;
    if (ss === 0) pS = P;
    else if (ss === 1) pS = m.precoNecessario;
    else {
        pS = ceil2(P + ss * (m.precoNecessario - P));
        pS = Math.min(Math.max(pS, Math.min(P, m.precoNecessario)), Math.max(P, m.precoNecessario));
    }
    const cS = floor2(pS * k);
    return {
        s: ss, preco: pS, custoIdeal: cS,
        ganhoPeriodo: r2(q * (a * pS * (1 - tau) - (P * (1 - tau - delta) - C)))
    };
}

/**
 * Chave de ordenação de /produtos. Só aceita chave da lista (entrada lixo como `constructor`,
 * `__proto__` ou `toString` cai no padrão `mcTotal`). Visão reduzida sempre ordena por quantidade.
 * @returns {{chave:string, daMargem:boolean}} daMargem = o valor mora em linha.margem.<chave>
 */
const ORDENS_LINHA = ['mcTotal', 'quantidadeVendida', 'markup', 'mcPct', 'variacaoCusto4sPct'];
const ORDENS_MARGEM = ['mcContribPct', 'faltaMargemPeriodo']; // valem em linha.margem.*
function escolherChaveOrdem(ordem, reduzido) {
    if (reduzido) return { chave: 'quantidadeVendida', daMargem: false };
    if (typeof ordem === 'string' && ORDENS_MARGEM.includes(ordem)) return { chave: ordem, daMargem: true };
    if (typeof ordem === 'string' && ORDENS_LINHA.includes(ordem)) return { chave: ordem, daMargem: false };
    return { chave: 'mcTotal', daMargem: false };
}

/** Bloco `margemAlvo` do topo de /produtos (só visão completa): alvo, taxas, contagens, R$ a recuperar e conciliação com o cartão. */
function montarMargemAlvo({ calcP, metaMc, alvoPct, linhas }) {
    const resumo = {
        abaixo: { qtd: 0, faltaMargemPeriodo: 0 },
        noAlvo: { qtd: 0 },
        semDado: { qtd: 0, motivos: { sem_preco: 0, sem_custo: 0, custo_incompleto: 0, sem_taxas: 0 } },
        semAlvo: { qtd: 0 }
    };
    let somaProdutos = 0, temSoma = false, foraQtd = 0, foraReceita = 0;
    for (const l of linhas) {
        const m = l.margem;
        if (!m) continue;
        if (m.status === 'abaixo') { resumo.abaixo.qtd++; resumo.abaixo.faltaMargemPeriodo += m.faltaMargemPeriodo || 0; }
        else if (m.status === 'no_alvo') resumo.noAlvo.qtd++;
        else if (m.status === 'sem_alvo') resumo.semAlvo.qtd++;
        else { resumo.semDado.qtd++; if (m.motivoSemDado && m.motivoSemDado in resumo.semDado.motivos) resumo.semDado.motivos[m.motivoSemDado]++; }
        if (m.mcContribTotal != null) { somaProdutos += m.mcContribTotal; temSoma = true; }
        else if (l.precoMedio > 0 && l.quantidadeVendida > 0) { foraQtd++; foraReceita += l.precoMedio * l.quantidadeVendida; } // sem custo/taxa: fora da soma
    }
    resumo.abaixo.faltaMargemPeriodo = r2(resumo.abaixo.faltaMargemPeriodo);
    const mcCartao = calcP.semSentido ? null : calcP.margemContribuicao;
    const soma = temSoma ? r2(somaProdutos) : null;
    const dif = mcCartao != null && soma != null ? r2(soma - mcCartao) : null;
    return {
        alvoPct, definido: alvoPct != null,
        toleranciaAgirPt: metaMc && Number.isFinite(metaMc.toleranciaAgir) ? metaMc.toleranciaAgir : null,
        atualizadoPorNome: metaMc?.atualizadoPorNome ?? null,
        taxas: {
            delta: calcP.receitaBruta > 0 && !calcP.semSentido ? r4(Math.max(0, calcP.despesasVariaveis / calcP.receitaBruta)) : null,
            impostoOrigem: calcP.impostoOrigem, aliquotaPct: calcP.aliquota ?? null
        },
        resumo,
        // Soma dos produtos × cartão: a diferença vem de devoluções, produto inativo e item sem custo (conta como custo zero)
        conciliacao: {
            mcCartao, somaProdutos: soma, diferenca: dif,
            foraDaSoma: { qtd: foraQtd, receitaBruta: r2(foraReceita) }, // produtos sem custo/taxa: têm venda mas não entram na soma
            diferencaPct: dif != null && mcCartao ? r2((dif / Math.abs(mcCartao)) * 100) : null
        }
    };
}

module.exports = { taxas, margemDoProduto, misturaPrecoCusto, montarMargemAlvo, escolherChaveOrdem, K_MINIMO };
