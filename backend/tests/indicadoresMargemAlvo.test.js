// Margem alvo por produto (E1 do plano docs/plano-indicadores-margem-alvo.md). Funções puras: sem banco, sem rede.
const test = require('node:test');
const assert = require('node:assert/strict');
const { taxas, margemDoProduto, misturaPrecoCusto, montarMargemAlvo, escolherChaveOrdem, K_MINIMO } = require('../services/indicadoresMargemAlvoCalc');

const perto = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} deveria ser ~${b}`);
/** Margem % recalculada do zero na régua do cartão (independente do código sob teste). */
const mcPct = (P, C, tau, delta) => ((P * (1 - tau - delta) - C) / (P * (1 - tau))) * 100;

test('caso do plano: τ=0, δ=8%, alvo 35% → k=0,57; P*≈42,28; C*=21,66', () => {
    const m = margemDoProduto({ P: 38, C: 24.1, tau: 0, delta: 0.08, q: 100, alvoPct: 35 });
    assert.equal(m.status, 'abaixo');
    assert.equal(m.k, 0.57);
    assert.equal(m.viavel, true);
    // MC/un = 38·0,92 − 24,10 = 10,86 → 28,58% da receita líquida
    assert.equal(m.mcContribUn, 10.86);
    assert.equal(m.mcContribPct, 28.58);
    assert.equal(m.mcContribTotal, 1086);
    // C* = 38 × 0,57 = 21,66 exato (não pode cair para 21,65 por ponto flutuante)
    assert.equal(m.custoIdeal, 21.66);
    // P* exato = 24,10 ÷ 0,57 = 42,2807…; o plano escreve 42,28 (truncado). Arredondado PARA CIMA = 42,29.
    assert.ok(24.1 / 0.57 > 42.28 && 24.1 / 0.57 < 42.29);
    assert.equal(m.precoNecessario, 42.29);
    // falta = 100 × (0,35 × 38 − 10,86) = 244
    assert.equal(m.faltaMargemPeriodo, 244);
    assert.equal(m.aumentoPrecoPct, 11.29);
    assert.equal(m.reducaoCustoPct, 10.12);
    assert.equal(m.diferencaAlvoPt, -6.42);
});

test('com alíquota 6% (todo faturado): k=0,531 e P*≈45,39 — o imposto sobe o preço necessário', () => {
    const m = margemDoProduto({ P: 38, C: 24.1, tau: 0.06, delta: 0.08, q: 100, alvoPct: 35 });
    assert.equal(m.k, 0.531);
    assert.equal(m.precoNecessario, 45.39); // 24,10 ÷ 0,531 = 45,3860… → 45,39
    assert.ok(m.precoNecessario > 42.29);
});

test('propriedade: no P* a margem é ≥ alvo (e < alvo + 0,02 ponto); no C* idem — vários cenários', () => {
    const cenarios = [
        [38, 24.1, 0, 0.08, 35], [38, 24.1, 0.06, 0.08, 35], [12.5, 9.9, 0.04, 0.1, 30],
        [7.33, 5.1, 0, 0.05, 40], [120, 98.77, 0.0425, 0.0731, 25], [2.99, 2.4, 0.06, 0.08, 20]
    ];
    for (const [P, C, tau, delta, alvo] of cenarios) {
        const m = margemDoProduto({ P, C, tau, delta, q: 10, alvoPct: alvo });
        assert.equal(m.viavel, true);
        const noPreco = mcPct(m.precoNecessario, C, tau, delta);
        assert.ok(noPreco >= alvo - 1e-9, `P*: ${noPreco} < ${alvo}`);
        // custo de 1 centavo de preço ≈ 0,1 ponto em preço baixo; a folga máxima é 1 centavo de P*
        const folgaMaxPt = (0.01 * 100 * (C / (m.precoNecessario * m.precoNecessario))) / (1 - tau) + 0.02;
        assert.ok(noPreco - alvo < folgaMaxPt + 1e-9, `P*: folga ${noPreco - alvo} acima de ${folgaMaxPt}`);
        const noCusto = mcPct(P, m.custoIdeal, tau, delta);
        assert.ok(noCusto >= alvo - 1e-9, `C*: ${noCusto} < ${alvo}`);
        assert.ok(noCusto - alvo < (0.01 / (P * (1 - tau))) * 100 + 1e-9, `C*: folga ${noCusto - alvo}`);
    }
});

test('produto já no alvo: status no_alvo, sem falta, ainda informa P*/C* e a folga', () => {
    const m = margemDoProduto({ P: 38, C: 18, tau: 0, delta: 0.08, q: 50, alvoPct: 35 });
    assert.equal(m.status, 'no_alvo');
    assert.equal(m.faltaMargemPeriodo, 0);
    assert.ok(m.diferencaAlvoPt > 0);
    assert.ok(m.precoNecessario < 38 && m.custoIdeal > 18);
});

test('exatamente no alvo conta como no_alvo (comparação estrita "abaixo")', () => {
    // P=100, τ=0, δ=0 , C=65 → MC=35%
    const m = margemDoProduto({ P: 100, C: 65, tau: 0, delta: 0, q: 1, alvoPct: 35 });
    assert.equal(m.mcContribPct, 35);
    assert.equal(m.status, 'no_alvo');
});

test('alvo inviável (k ≤ 0,05): nenhum NaN/Infinity, sem P*/C*, sem caminho', () => {
    const m = margemDoProduto({ P: 38, C: 24.1, tau: 0.06, delta: 0.08, q: 100, alvoPct: 80 });
    // k = 0,94 × 0,2 − 0,08 = 0,108 → ainda viável; 90% tira
    assert.equal(m.viavel, true);
    const inv = margemDoProduto({ P: 38, C: 24.1, tau: 0.06, delta: 0.08, q: 100, alvoPct: 90 }); // k = 0,94×0,1−0,08 = 0,014
    assert.ok(inv.k <= K_MINIMO);
    assert.equal(inv.viavel, false);
    assert.equal(inv.status, 'abaixo');
    assert.equal(inv.precoNecessario, null);
    assert.equal(inv.custoIdeal, null);
    assert.equal(inv.aumentoPrecoPct, null);
    assert.equal(inv.reducaoCustoPct, null);
    assert.ok(inv.faltaMargemPeriodo > 0, 'a falta em R$ continua calculável');
    for (const v of Object.values(inv)) assert.ok(!(typeof v === 'number') || Number.isFinite(v), 'sem NaN/Infinity');
    // alvo 100%: k negativo
    const cem = margemDoProduto({ P: 38, C: 24.1, tau: 0, delta: 0.08, q: 1, alvoPct: 100 });
    assert.equal(cem.viavel, false);
    assert.equal(cem.precoNecessario, null);
    // k exatamente no limite (0,05) ainda é inviável
    const lim = margemDoProduto({ P: 10, C: 5, tau: 0, delta: 0.1, q: 1, alvoPct: 85 }); // k = 0,15−0,1 = 0,05
    assert.equal(lim.viavel, false);
    // misturaPrecoCusto também recusa
    assert.equal(misturaPrecoCusto({ P: 38, C: 24.1, tau: 0.06, delta: 0.08, q: 1, alvoPct: 90, s: 0.5 }), null);
});

test('dado faltando: preço 0/nulo ou quantidade 0 → sem_dado "sem_preco", nenhum número', () => {
    for (const args of [{ P: 0 }, { P: null }, { P: -3 }, { q: 0 }, { P: NaN }]) {
        const m = margemDoProduto({ P: 38, C: 24.1, tau: 0, delta: 0.08, q: 10, alvoPct: 35, ...args });
        assert.equal(m.status, 'sem_dado');
        assert.equal(m.motivoSemDado, 'sem_preco');
        assert.equal(m.mcContribPct, null);
        assert.equal(m.faltaMargemPeriodo, null);
        assert.equal(m.precoNecessario, null);
    }
});

test('dado faltando: custo nulo/zero → sem_dado "sem_custo" (nunca "no alvo" nem zero enganoso)', () => {
    for (const C of [null, undefined, 0, -1, NaN]) {
        const m = margemDoProduto({ P: 38, C, tau: 0, delta: 0.08, q: 10, alvoPct: 35 });
        assert.equal(m.status, 'sem_dado');
        assert.equal(m.motivoSemDado, 'sem_custo');
        assert.equal(m.mcContribPct, null);
        assert.equal(m.mcContribTotal, null);
        assert.equal(m.faltaMargemPeriodo, null);
    }
});

test('custo incompleto: se já está abaixo continua abaixo (com aviso); se passaria, vira sem_dado — nunca no_alvo', () => {
    const abaixo = margemDoProduto({ P: 38, C: 24.1, tau: 0, delta: 0.08, q: 10, alvoPct: 35, custoIncompleto: true });
    assert.equal(abaixo.status, 'abaixo');
    assert.equal(abaixo.custoIncompleto, true);
    assert.ok(abaixo.faltaMargemPeriodo > 0);
    const passaria = margemDoProduto({ P: 38, C: 18, tau: 0, delta: 0.08, q: 10, alvoPct: 35, custoIncompleto: true });
    assert.equal(passaria.status, 'sem_dado');
    assert.equal(passaria.motivoSemDado, 'custo_incompleto');
    assert.equal(passaria.custoIncompleto, true);
    assert.equal(passaria.faltaMargemPeriodo, 0);
    assert.notEqual(passaria.status, 'no_alvo');
});

test('taxas ausentes (δ ou τ nulos, τ ≥ 1) → sem_dado "sem_taxas"', () => {
    for (const args of [{ delta: null }, { tau: null }, { tau: 1 }, { delta: NaN }]) {
        const m = margemDoProduto({ P: 38, C: 24.1, tau: 0, delta: 0.08, q: 10, alvoPct: 35, ...args });
        assert.equal(m.status, 'sem_dado');
        assert.equal(m.motivoSemDado, 'sem_taxas');
    }
});

test('sem alvo cadastrado: ninguém é classificado, mas a margem e as taxas aparecem', () => {
    for (const alvoPct of [null, undefined, NaN]) {
        const m = margemDoProduto({ P: 38, C: 24.1, tau: 0, delta: 0.08, q: 10, alvoPct });
        assert.equal(m.status, 'sem_alvo');
        assert.equal(m.alvoPct, null);
        assert.equal(m.mcContribPct, 28.58);
        assert.equal(m.k, null);
        assert.equal(m.precoNecessario, null);
        assert.equal(m.custoIdeal, null);
        assert.equal(m.faltaMargemPeriodo, null);
    }
});

test('alvo 0 é um alvo válido (não confundir com "sem alvo")', () => {
    const m = margemDoProduto({ P: 38, C: 24.1, tau: 0, delta: 0.08, q: 10, alvoPct: 0 });
    assert.equal(m.status, 'no_alvo');
    assert.equal(m.alvoPct, 0);
});

test('taxas(): δ = despesa variável ÷ receita bruta; sem receita ou semSentido → null', () => {
    const base = { impostoOrigem: 'ALIQUOTA', aliquotaPct: 6, receitaProduto: 1000, receitaFatProduto: 1000, impostoPeriodo: 0, receitaBrutaPeriodo: 50000, despesasVariaveisPeriodo: 4000, semSentido: false };
    assert.equal(taxas(base).delta, 0.08);
    assert.equal(taxas({ ...base, receitaBrutaPeriodo: 0 }).delta, null);
    assert.equal(taxas({ ...base, semSentido: true }).delta, null);
    assert.equal(taxas({ ...base, despesasVariaveisPeriodo: null }).delta, null);
    assert.equal(taxas({ ...base, despesasVariaveisPeriodo: 0 }).delta, 0);
});

test('taxas(): τ por alíquota considera só a parte faturada COM nota (especial não paga imposto)', () => {
    const base = { impostoOrigem: 'ALIQUOTA', aliquotaPct: 6, receitaProduto: 1000, receitaFatProduto: 1000, receitaBrutaPeriodo: 50000, despesasVariaveisPeriodo: 4000, semSentido: false };
    perto(taxas(base).tau, 0.06);
    perto(taxas({ ...base, receitaFatProduto: 500 }).tau, 0.03);
    perto(taxas({ ...base, receitaFatProduto: 0 }).tau, 0);
    assert.equal(taxas({ ...base, receitaProduto: 0 }).tau, null);
});

test('taxas(): sem alíquota (PAGO) τ = imposto pago ÷ receita bruta do período', () => {
    const t = taxas({ impostoOrigem: 'PAGO', aliquotaPct: null, receitaProduto: 1000, receitaFatProduto: 0, impostoPeriodo: 2500, receitaBrutaPeriodo: 50000, despesasVariaveisPeriodo: 4000, semSentido: false });
    perto(t.tau, 0.05);
    assert.equal(taxas({ impostoOrigem: 'PAGO', impostoPeriodo: 2500, receitaBrutaPeriodo: 0 }).tau, null);
});

test('misturaPrecoCusto: s=0 reproduz C*; s=1 reproduz P*; meio do caminho é intermediário', () => {
    const args = { P: 38, C: 24.1, tau: 0, delta: 0.08, q: 100, alvoPct: 35 };
    const m = margemDoProduto(args);
    const s0 = misturaPrecoCusto({ ...args, s: 0 });
    const s1 = misturaPrecoCusto({ ...args, s: 1 });
    assert.equal(s0.preco, 38);
    assert.equal(s0.custoIdeal, m.custoIdeal);
    assert.equal(s1.preco, m.precoNecessario);
    // com o preço no P*, o custo ideal ≈ o próprio custo atual (já fecha o alvo)
    assert.ok(Math.abs(s1.custoIdeal - 24.1) <= 0.01);
    const meio = misturaPrecoCusto({ ...args, s: 0.5 });
    assert.ok(meio.preco > 38 && meio.preco < m.precoNecessario);
    assert.ok(meio.custoIdeal < 24.1 && meio.custoIdeal > m.custoIdeal);
    // s fora de [0,1] é limitado
    assert.equal(misturaPrecoCusto({ ...args, s: 7 }).preco, s1.preco);
    assert.equal(misturaPrecoCusto({ ...args, s: -2 }).preco, 38);
});

test('misturaPrecoCusto com P NÃO redondo (38,456): s=0 mantém o preço e reproduz custoIdeal; s=1 reproduz precoNecessario', () => {
    const args = { P: 38.456, C: 24.1, tau: 0.0425, delta: 0.0731, q: 100, alvoPct: 35 };
    const m = margemDoProduto(args);
    assert.equal(m.viavel, true);
    const s0 = misturaPrecoCusto({ ...args, s: 0 });
    const s1 = misturaPrecoCusto({ ...args, s: 1 });
    assert.equal(s0.preco, 38.456, 's=0 NÃO arredonda o preço atual para cima');
    assert.equal(s0.custoIdeal, m.custoIdeal);
    assert.equal(s1.preco, m.precoNecessario);
    const meio = misturaPrecoCusto({ ...args, s: 0.5 });
    assert.ok(meio.preco > 38.456 && meio.preco < m.precoNecessario);
    assert.ok(meio.custoIdeal > m.custoIdeal);
    // ganho em s=0 = falta do período (mesma conta)
    assert.equal(s0.ganhoPeriodo, m.faltaMargemPeriodo);
});

test('misturaPrecoCusto: em QUALQUER s a margem com (preço, custo) fica ≥ alvo — varredura de s e de cenários', () => {
    const cenarios = [
        [38.456, 24.1, 0.0425, 0.0731, 35], [38, 24.1, 0, 0.08, 35], [12.5, 9.9, 0.04, 0.1, 30],
        [7.333, 5.1, 0, 0.05, 40], [120.01, 98.77, 0.06, 0.08, 25], [2.99, 2.4, 0.06, 0.08, 20]
    ];
    for (const [P, C, tau, delta, alvoPct] of cenarios) {
        for (let i = 0; i <= 100; i++) {
            const s = i / 100;
            const r = misturaPrecoCusto({ P, C, tau, delta, q: 10, alvoPct, s });
            assert.ok(r, `viável: ${P} s=${s}`);
            // custo nunca é maior que o do preço: margem recalculada do zero, na régua do cartão
            const mc = mcPct(r.preco, r.custoIdeal, tau, delta);
            assert.ok(mc >= alvoPct - 1e-9, `P=${P} s=${s}: margem ${mc} < alvo ${alvoPct}`);
            const m = margemDoProduto({ P, C, tau, delta, q: 10, alvoPct });
            assert.ok(r.preco >= Math.min(P, m.precoNecessario) - 1e-9 && r.preco <= Math.max(P, m.precoNecessario) + 1e-9, 'preço dentro do intervalo');
        }
    }
});

test('misturaPrecoCusto: produto já no alvo (P* < P) — preço não sobe acima do atual em nenhum s', () => {
    const args = { P: 38.456, C: 18, tau: 0, delta: 0.08, q: 50, alvoPct: 35 };
    const m = margemDoProduto(args);
    assert.ok(m.precoNecessario < 38.456);
    for (const s of [0, 0.001, 0.3, 0.999, 1]) {
        const r = misturaPrecoCusto({ ...args, s });
        assert.ok(r.preco <= 38.456 && r.preco >= m.precoNecessario, `s=${s} preço ${r.preco}`);
    }
    assert.equal(misturaPrecoCusto({ ...args, s: 1 }).preco, m.precoNecessario);
    assert.equal(misturaPrecoCusto({ ...args, s: 0 }).custoIdeal, m.custoIdeal);
});

test('misturaPrecoCusto: s inválido (texto, NaN, undefined) → null; sem dado → null', () => {
    const args = { P: 38, C: 24.1, tau: 0, delta: 0.08, q: 100, alvoPct: 35 };
    for (const s of ['abc', NaN, undefined]) assert.equal(misturaPrecoCusto({ ...args, s }), null);
    assert.equal(misturaPrecoCusto({ ...args, C: null, s: 0.5 }), null);
});

test('escolherChaveOrdem: só aceita chave da lista; lixo (constructor, __proto__, toString…) cai em mcTotal', () => {
    for (const lixo of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', '', null, undefined, 42, {}, ['mcPct'], 'MCTOTAL']) {
        assert.deepEqual(escolherChaveOrdem(lixo, false), { chave: 'mcTotal', daMargem: false }, String(lixo));
    }
    for (const ok of ['mcTotal', 'quantidadeVendida', 'markup', 'mcPct', 'variacaoCusto4sPct']) {
        assert.deepEqual(escolherChaveOrdem(ok, false), { chave: ok, daMargem: false });
    }
    for (const ok of ['mcContribPct', 'faltaMargemPeriodo']) {
        assert.deepEqual(escolherChaveOrdem(ok, false), { chave: ok, daMargem: true });
    }
    // visão reduzida ignora qualquer ordem
    assert.deepEqual(escolherChaveOrdem('mcPct', true), { chave: 'quantidadeVendida', daMargem: false });
    assert.deepEqual(escolherChaveOrdem('constructor', true), { chave: 'quantidadeVendida', daMargem: false });
});

test('montarMargemAlvo: contagens, falta total e conciliação com o cartão', () => {
    const mk = (args) => ({ margem: margemDoProduto({ q: 10, tau: 0, delta: 0.08, alvoPct: 35, ...args }), precoMedio: args.P, quantidadeVendida: 10 });
    const linhas = [
        mk({ P: 38, C: 24.1 }),                               // abaixo
        mk({ P: 38, C: 18 }),                                 // no alvo
        mk({ P: 38, C: null }),                               // sem_custo (fora da soma)
        mk({ P: 38, C: 18, custoIncompleto: true }),          // sem_dado custo_incompleto
        mk({ P: 0, C: 5 })                                    // sem_preco, sem venda válida
    ];
    const calcP = { semSentido: false, margemContribuicao: 1000, receitaBruta: 50000, despesasVariaveis: 4000, impostoOrigem: 'ALIQUOTA', aliquota: 6 };
    const r = montarMargemAlvo({ calcP, metaMc: { alvo: 35, toleranciaAgir: 5, atualizadoPorNome: 'Ana' }, alvoPct: 35, linhas });
    assert.equal(r.alvoPct, 35);
    assert.equal(r.definido, true);
    assert.equal(r.toleranciaAgirPt, 5);
    assert.equal(r.atualizadoPorNome, 'Ana');
    assert.deepEqual(r.taxas, { delta: 0.08, impostoOrigem: 'ALIQUOTA', aliquotaPct: 6 });
    assert.equal(r.resumo.abaixo.qtd, 1);
    assert.equal(r.resumo.abaixo.faltaMargemPeriodo, linhas[0].margem.faltaMargemPeriodo);
    assert.equal(r.resumo.noAlvo.qtd, 1);
    assert.equal(r.resumo.semDado.qtd, 3);
    assert.deepEqual(r.resumo.semDado.motivos, { sem_preco: 1, sem_custo: 1, custo_incompleto: 1, sem_taxas: 0 });
    assert.equal(r.resumo.semAlvo.qtd, 0);
    // soma = abaixo (108,6… = 10,86×10) + no alvo (38×0,92−18=16,96 ×10) ; custo incompleto também tem MC calculada
    const esperado = linhas[0].margem.mcContribTotal + linhas[1].margem.mcContribTotal + (linhas[3].margem.mcContribTotal ?? 0);
    assert.equal(r.conciliacao.somaProdutos, Math.round(esperado * 100) / 100);
    assert.equal(r.conciliacao.mcCartao, 1000);
    assert.equal(r.conciliacao.diferenca, Math.round((r.conciliacao.somaProdutos - 1000) * 100) / 100);
    assert.equal(r.conciliacao.foraDaSoma.qtd, 1); // o produto sem custo tem venda mas não entra na soma
    assert.equal(r.conciliacao.foraDaSoma.receitaBruta, 380);
});

test('montarMargemAlvo: sem meta cadastrada, período sem sentido e nenhuma soma → nulls, sem NaN', () => {
    const r = montarMargemAlvo({
        calcP: { semSentido: true, margemContribuicao: 500, receitaBruta: 0, despesasVariaveis: 0, impostoOrigem: 'PAGO', aliquota: undefined },
        metaMc: null, alvoPct: null, linhas: []
    });
    assert.equal(r.definido, false);
    assert.equal(r.alvoPct, null);
    assert.equal(r.toleranciaAgirPt, null);
    assert.equal(r.atualizadoPorNome, null);
    assert.equal(r.taxas.delta, null);
    assert.equal(r.taxas.aliquotaPct, null);
    assert.equal(r.conciliacao.mcCartao, null);
    assert.equal(r.conciliacao.somaProdutos, null);
    assert.equal(r.conciliacao.diferenca, null);
    assert.equal(r.conciliacao.diferencaPct, null);
});
