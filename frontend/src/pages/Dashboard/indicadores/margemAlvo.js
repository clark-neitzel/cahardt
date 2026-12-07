import { temValor } from './formatos';

// Ajudantes da "margem alvo" por produto (E1 do plano docs/plano-indicadores-margem-alvo.md).
// O SERVIDOR classifica e calcula (`linha.margem`, `produtos.margemAlvo`); aqui só se lê com
// tolerância (servidor antigo = campo ausente) e se faz a única conta do front: a interpolação
// linear da régua preço × custo (ver `misturar`).

export const MOTIVO_CURTO = {
    sem_preco: 'sem preço',
    sem_custo: 'custo faltando',
    custo_incompleto: 'custo incompleto',
    sem_taxas: 'sem taxas no período',
};

export const MOTIVO_LONGO = {
    sem_preco: 'Este produto não teve preço no período (ou não vendeu). Sem preço não há como calcular a margem.',
    sem_custo: 'Falta o custo deste produto. Cadastre a ficha técnica ou a compra para a margem poder ser calculada.',
    custo_incompleto: 'Parte do custo está faltando (alguma venda sem custo registrado ou insumo da ficha sem preço). A margem mostrada pode estar acima da real — por isso o produto não é dado como "no alvo".',
    sem_taxas: 'Não há venda ou despesa suficiente neste período para calcular o imposto e as despesas variáveis. Escolha um período maior.',
};

/** Bloco `margem` da linha (ou null quando o servidor é antigo / visão produção). */
export const margemDe = (l) => (l && l.margem && typeof l.margem === 'object' ? l.margem : null);

/** Bloco `margemAlvo` do topo de /produtos (ou null). `definido === false` = sem meta cadastrada. */
export const blocoAlvo = (dados) => (dados && dados.margemAlvo && typeof dados.margemAlvo === 'object' ? dados.margemAlvo : null);

export const ehFabricado = (l) => l?.classe === 'FABRICADO';

/** O produto tem os 3 números do caminho (preço necessário, custo ideal, k) e o alvo é viável. */
export const temCaminho = (m) => !!m && m.viavel === true && temValor(m.precoNecessario) && temValor(m.custoIdeal) && temValor(m.k);

const ceil2 = (v) => Math.ceil(v * 100 - 1e-6) / 100;
const floor2 = (v) => Math.floor(v * 100 + 1e-6) / 100;

/** k SEM arredondar (`kPleno`). `margem.k` vem com 4 casas e erra 1 centavo; só serve de reserva (servidor antigo). */
const kDe = (m) => (temValor(m.kPleno) ? Number(m.kPleno) : Number(m.k));

/** Há números de preço/custo em que se possa confiar para mostrar? (custo incompleto = sugestão não é confiável) */
export const caminhoConfiavel = (m) => temCaminho(m) && m.custoIncompleto !== true;

/**
 * Ponto s ∈ [0,1] da régua (0 = tudo no custo, 1 = tudo no preço). Mesma lógica de `misturaPrecoCusto`
 * (backend/services/indicadoresMargemAlvoCalc.js):
 *   s=0 → preço = precoMedio (sem arredondar), custo = margem.custoIdeal
 *   s=1 → preço = margem.precoNecessario
 *   0<s<1 → preço = ceil2(P + s·(P*−P)) limitado a [min(P,P*), max(P,P*)]
 *   custo (s>0) = floor2(preço · kPleno)
 * Nas PONTAS (s=0 e s=1) o PREÇO e o CUSTO batem exato com o servidor (o ganho em R$ só bate exato na ponta s=0,
 * "Só custo"; fora dela pode diferir alguns reais do que o servidor calcularia, pois parte de τ arredondado). Nos pontos do MEIO o front parte do preço médio
 * já arredondado (`linha.precoMedio` tem 2 casas), então o preço/custo podem diferir 1 centavo do que o
 * servidor calcularia com o preço sem arredondar; a garantia "margem ≥ alvo" se mantém (preço sempre para
 * cima, custo sempre para baixo).
 * GANHO em R$ no período: parte SEMPRE do `faltaMargemPeriodo` do servidor (sem refazer a conta com taxas
 * arredondadas): s=0 → o próprio valor; s>0 → falta + q·a·(preço − P)·(1−τ). Sem `faltaMargemPeriodo`
 * o ganho fica null (a tela mostra "—"). Devolve null se faltar dado ou o alvo for inviável.
 */
export function misturar(l, s) {
    const m = margemDe(l);
    if (!temCaminho(m)) return null;
    const P = Number(l.precoMedio), q = Number(l.quantidadeVendida);
    if (!(P > 0)) return null;
    const ss = Math.min(1, Math.max(0, Number(s)));
    if (!Number.isFinite(ss)) return null;
    const k = kDe(m), pStar = Number(m.precoNecessario);
    let preco;
    if (ss === 0) preco = P;
    else if (ss === 1) preco = pStar;
    else preco = Math.min(Math.max(ceil2(P + ss * (pStar - P)), Math.min(P, pStar)), Math.max(P, pStar));
    const custoIdeal = ss === 0 ? Number(m.custoIdeal) : floor2(preco * k);
    let ganhoPeriodo = null;
    if (temValor(m.faltaMargemPeriodo)) {
        if (ss === 0) ganhoPeriodo = Number(m.faltaMargemPeriodo);
        else if (temValor(m.tau) && temValor(m.alvoPct) && Number.isFinite(q)) {
            ganhoPeriodo = Number(m.faltaMargemPeriodo) + q * (Number(m.alvoPct) / 100) * (preco - P) * (1 - Number(m.tau));
        }
        if (ganhoPeriodo != null) ganhoPeriodo = Math.max(0, Math.round(ganhoPeriodo * 100) / 100);
    }
    return { s: ss, preco, custoIdeal, ganhoPeriodo };
}

/**
 * A ficha/compra de HOJE já está no custo ideal, mas a margem do período ficou abaixo do alvo: as vendas
 * saíram com custo médio mais alto. Só leitura dos campos que já existem — nenhum número novo.
 */
export function fichaJaNoIdeal(l) {
    const m = margemDe(l);
    if (!m || m.status !== 'abaixo' || m.custoIncompleto === true || !temCaminho(m)) return false;
    if (!temValor(l.custoFichaUn) || !temValor(l.custoVariavelUn)) return false;
    return Number(l.custoFichaUn) <= Number(m.custoIdeal) && Number(l.custoVariavelUn) > Number(m.custoIdeal);
}

/** A ficha de hoje difere do custo médio da conta em 1 centavo ou mais? (para mostrar "ficha hoje R$ X") */
export function fichaDifere(l) {
    return temValor(l?.custoFichaUn) && temValor(l?.custoVariavelUn) && Math.abs(Number(l.custoFichaUn) - Number(l.custoVariavelUn)) >= 0.01 - 1e-9;
}

/**
 * Resumo dos produtos ABAIXO do alvo dentro de uma lista de linhas (ex.: a lista já filtrada por categoria).
 * Mesma soma do servidor (`faltaMargemPeriodo` de cada linha), só que sobre as linhas que a tela mostra.
 * `inviaveis` = abaixo do alvo mas sem preço que resolva com as despesas de hoje (`viavel === false`):
 * a promessa "R$ a recuperar" só vale para os viáveis (`faltaViavel`).
 */
export function resumirAbaixo(linhas) {
    let qtd = 0, inviaveis = 0, incompletos = 0, falta = 0, faltaViavel = 0;
    (Array.isArray(linhas) ? linhas : []).forEach((l) => {
        const m = margemDe(l);
        if (!m || m.status !== 'abaixo') return;
        qtd++;
        if (m.custoIncompleto === true) incompletos++; // já abaixo mesmo com custo incompleto: o R$ real pode ser maior
        const f = temValor(m.faltaMargemPeriodo) ? Number(m.faltaMargemPeriodo) : 0;
        falta += f;
        if (m.viavel === false) inviaveis++; else faltaViavel += f;
    });
    const r2 = (v) => Math.round(v * 100) / 100;
    return { qtd, inviaveis, incompletos, viaveis: qtd - inviaveis, falta: r2(falta), faltaViavel: r2(faltaViavel) };
}
