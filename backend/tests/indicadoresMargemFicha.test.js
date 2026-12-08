// Ficha da "receita sugerida" (E2 do plano margem-alvo). Sem banco, sem rede.
const test = require('node:test');
const assert = require('node:assert/strict');

// banco falso (só o que pcpItemService.atualizar usa) — instalado ANTES de qualquer service
const banco = { item: null, gravado: null, receitaAtiva: null };
const caminhoDb = require.resolve('../config/database');
require.cache[caminhoDb] = {
    id: caminhoDb, filename: caminhoDb, loaded: true,
    exports: {
        itemPcp: {
            findUnique: async () => banco.item,
            update: async ({ data }) => { banco.gravado = data; return { ...banco.item, ...data }; }
        },
        receita: { findFirst: async () => banco.receitaAtiva }
    }
};
const pcpItemService = require('../services/pcpItemService');
const { montarGrupos, conferirFechamento, contarPecas } = require('../services/indicadoresMargemFichaService');
const { custoFicha, round4 } = require('../services/indicadoresCustoService');
const { tipoPcpDaCategoria } = require('../services/categoriaEstoqueService');

const perto = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} deveria ser ~${b}`);

const item = (id, tipo, unidade, custoUnitario = null) => ({ id, nome: id, tipo, unidade, custoUnitario, produto: null });
const receita = (id, itens, rendimentoBase = 1, perdaPercentual = null) => ({
    id, rendimentoBase, perdaPercentual, itens: itens.map(([itemPcp, quantidade]) => ({ itemPcp, quantidade }))
});
const ctxCom = (pares) => ({ receitaPorItemPcp: new Map(pares) });

const linhasDe = (grupos) => grupos.flatMap((g) => g.linhas);
const soma = (grupos) => linhasDe(grupos).reduce((s, l) => s + l.custoPorProduto, 0);
const linha = (grupos, itemPcpId) => linhasDe(grupos).find((l) => l.itemPcpId === itemPcpId);

/** Mesmo número que a tabela de produtos mostra (custoAgora): própria ou referência × fator. */
const custoTabela = (rec, ctx, fator = 1) => round4(custoFicha(rec, ctx).custoPorUnidade * fator);
const fechaCom = (grupos, rec, ctx, fator = 1) => {
    const f = conferirFechamento(grupos, custoTabela(rec, ctx, fator));
    assert.equal(f.fecha, true, `não fechou: diferença ${f.diferenca}`);
};

// cenário do dono: pacote = 20 coxinhas + saco + etiqueta; coxinha = massa + recheio (kg)
function cenarioCoxinha() {
    const farinha = item('farinha', 'MP', 'KG', 3.17);
    const massa = item('massa', 'SUB', 'KG');
    const recheio = item('recheio', 'SUB', 'KG', 14.3333); // sem ficha
    const coxinha = item('coxinha', 'SUB', 'un');          // unidade em minúsculas
    const saco = item('saco', 'EMB', 'UN', 0.3069);
    const etiqueta = item('etiqueta', 'EMB', 'UN', 0.0733);
    const rMassa = receita('r-massa', [[farinha, 0.7]], 1.9, 3);
    const rCoxinha = receita('r-coxinha', [[massa, 1.333], [recheio, 0.777]], 41, 2.5);
    const rPacote = receita('r-pacote', [[coxinha, 20], [saco, 1], [etiqueta, 1]]);
    const ctx = ctxCom([['massa', rMassa], ['coxinha', rCoxinha]]);
    return { ctx, rPacote };
}

test('peça: abre a coxinha, não abre a massa; a contagem de peças não é linha; EMB é fixa', () => {
    const { ctx, rPacote } = cenarioCoxinha();
    const grupos = montarGrupos(rPacote, ctx);

    assert.deepEqual(grupos.map((g) => g.peca), ['coxinha', null]);
    const [peca, diretas] = grupos;
    assert.equal(peca.pecasPorProduto, 20);
    assert.deepEqual(peca.linhas.map((l) => l.itemPcpId), ['massa', 'recheio']);
    assert.equal(linha(grupos, 'farinha'), undefined, 'ingrediente de dentro da massa não aparece');
    assert.equal(linha(grupos, 'coxinha'), undefined, 'a quantidade de peças não é linha cortável');

    const massa = linha(grupos, 'massa');
    const liquido = 41 * 0.975;
    perto(massa.qtdPorPeca, 1.333 / liquido, 1e-8);
    perto(massa.qtdPorProduto, (1.333 / liquido) * 20, 1e-7);
    assert.equal(massa.fixo, false);
    assert.equal(massa.tipo, 'SUB');

    assert.equal(diretas.pecasPorProduto, null);
    assert.deepEqual(diretas.linhas.map((l) => [l.itemPcpId, l.fixo, l.qtdPorPeca]), [['saco', true, null], ['etiqueta', true, null]]);
    fechaCom(grupos, rPacote, ctx);
});

test('arredondamento por nível: 500 peças não deixam a soma escapar da tolerância', () => {
    const a = item('a', 'MP', 'KG', 1.23456);
    const mini = item('mini', 'SUB', 'UN');
    const rMini = receita('r-mini', [[a, 0.001]], 7);
    const rPacote = receita('r-p', [[mini, 500]]);
    const ctx = ctxCom([['mini', rMini]]);
    // sem o ajuste por nível a diferença seria 500 × (0,0002 − 0,000176…) ≈ 0,012
    assert.ok(Math.abs(500 * (0.001 * 1.23456 / 7) - custoTabela(rPacote, ctx)) > 0.01);
    fechaCom(montarGrupos(rPacote, ctx), rPacote, ctx);
});

test('peça dentro de peça vira outro grupo, com a quantidade já multiplicada', () => {
    const queijo = item('queijo', 'MP', 'KG', 30.55);
    const presunto = item('presunto', 'MP', 'KG', 18.9);
    const bolinha = item('bolinha', 'SUB', 'UN');
    const salgado = item('salgado', 'SUB', 'UN');
    const rBolinha = receita('r-bol', [[queijo, 0.5]], 30);
    const rSalgado = receita('r-sal', [[bolinha, 24], [presunto, 0.25]], 12);
    const rPacote = receita('r-pac', [[salgado, 10]]);
    const ctx = ctxCom([['bolinha', rBolinha], ['salgado', rSalgado]]);

    const grupos = montarGrupos(rPacote, ctx);
    assert.deepEqual(grupos.map((g) => [g.peca, g.pecasPorProduto]), [['salgado', 10], ['bolinha', 20]]);
    assert.deepEqual(grupos.map((g) => g.contemPeca), [true, false], 'só a peça de fora é marcada');
    perto(linha(grupos, 'queijo').qtdPorPeca, 0.5 / 30, 1e-8);
    perto(linha(grupos, 'queijo').qtdPorProduto, (0.5 / 30) * 20, 1e-7);
    assert.equal(new Set(grupos.map((g) => g.id)).size, grupos.length);
    assert.equal(new Set(linhasDe(grupos).map((l) => l.id)).size, linhasDe(grupos).length);
    fechaCom(grupos, rPacote, ctx);
});

test('ficha de referência × fator: quantidade e custo por produto saem multiplicados', () => {
    const { ctx, rPacote } = cenarioCoxinha();
    const base = montarGrupos(rPacote, ctx);
    const meio = montarGrupos(rPacote, ctx, 0.5);
    assert.equal(meio[0].pecasPorProduto, 10);
    assert.equal(linha(meio, 'massa').qtdPorPeca, linha(base, 'massa').qtdPorPeca, 'a peça em si não muda');
    perto(linha(meio, 'saco').qtdPorProduto, 0.5);
    perto(soma(meio), soma(base) * 0.5);
    fechaCom(meio, rPacote, ctx, 0.5);
    for (const fator of [0.3333, 1.7, 2.5, 12]) fechaCom(montarGrupos(rPacote, ctx, fator), rPacote, ctx, fator);
});

test('sub em UN sem ficha é contagem (linha fixa); sub em KG com ficha não abre e é cortável', () => {
    const massa = item('massa', 'SUB', 'KG');
    const semFicha = item('bolinho', 'SUB', 'UN', 0.8);
    const rMassa = receita('r-m', [[item('f', 'MP', 'KG', 4), 1]], 2);
    const rec = receita('r', [[semFicha, 10], [massa, 0.5]]);
    const ctx = ctxCom([['massa', rMassa]]);
    const grupos = montarGrupos(rec, ctx);
    assert.deepEqual(grupos.map((g) => g.peca), [null]);
    assert.deepEqual(grupos[0].linhas.map((l) => [l.itemPcpId, l.fixo, l.contagem, l.custoPorProduto, l.semPreco]), [
        ['bolinho', true, true, 8, false],
        ['massa', false, false, 1, false]
    ]);
    fechaCom(grupos, rec, ctx);
});

test('produto pronto (PA) em UN é contagem; PA com ficha é marcado', () => {
    const pa = item('pronto', 'PA', 'un', 2);
    const paComFicha = { ...item('kit', 'PA', 'UN', 3), produto: null };
    const rec = receita('r', [[pa, 4], [paComFicha, 1], [item('mp', 'MP', 'UN', 1), 2]]);
    const ctx = ctxCom([['kit', receita('r-kit', [[item('f', 'MP', 'KG', 1), 1]])]]);
    const grupos = montarGrupos(rec, ctx);
    assert.deepEqual(linhasDe(grupos).map((l) => [l.itemPcpId, l.fixo, l.contagem, l.prontoComFicha]), [
        ['pronto', true, true, false], ['kit', true, true, true], ['mp', false, false, false]
    ]);
    assert.equal(contarPecas(rec), 5, 'MP em unidade não é peça');
});

test('peças no pacote: peça dentro de peça não soma (20, não 40)', () => {
    const recheio = item('rech', 'SUB', 'UN');
    const salgado = item('salgado', 'SUB', 'UN');
    const rRecheio = receita('r-rech', [[item('q', 'MP', 'KG', 10), 0.01]]);
    const rSalgado = receita('r-sal', [[recheio, 1], [item('m', 'MP', 'KG', 5), 0.05]]);
    const rec = receita('r', [[salgado, 20], [item('saco', 'EMB', 'UN', 0.3), 1]]);
    const ctx = ctxCom([['rech', rRecheio], ['salgado', rSalgado]]);
    assert.deepEqual(montarGrupos(rec, ctx).map((g) => g.pecasPorProduto), [20, 20, null]);
    assert.equal(contarPecas(rec), 20);
});

test('peças no pacote: pacote misto (10 com ficha + 10 sem ficha = 20), com fator e sem peça', () => {
    const com = item('com', 'SUB', 'UN');
    const sem = item('sem', 'SUB', 'UN', 0.5);
    const rec = receita('r', [[com, 10], [sem, 10], [item('saco', 'EMB', 'UN', 0.3), 1]]);
    assert.equal(contarPecas(rec), 20);
    assert.equal(contarPecas(rec, 0.5), 10);
    assert.equal(contarPecas(receita('r2', [[com, 200]], 10)), 20, 'ficha que rende 10 pacotes');
    assert.equal(contarPecas(receita('r3', [[item('mp', 'MP', 'KG', 1), 1]])), null);
    assert.equal(contarPecas(null), null);
});

test('sem preço: MP sem custo, sub sem ficha nem custo e massa com ingrediente sem preço são marcados', () => {
    const massa = item('massa', 'SUB', 'KG');
    const rMassa = receita('r-m', [[item('x', 'MP', 'KG'), 1], [item('y', 'MP', 'KG', 2), 1]], 2);
    const rec = receita('r', [
        [item('sal', 'MP', 'KG'), 1], [item('orfao', 'SUB', 'KG'), 1], [massa, 1], [item('ok', 'MP', 'KG', 5), 1]
    ]);
    const ctx = ctxCom([['massa', rMassa]]);
    const grupos = montarGrupos(rec, ctx);
    assert.deepEqual(linhasDe(grupos).map((l) => [l.itemPcpId, l.semPreco, l.custoPorProduto]), [
        ['sal', true, 0], ['orfao', true, 0], ['massa', true, 1], ['ok', false, 5]
    ]);
    fechaCom(grupos, rec, ctx);
});

test('custoManual do produto manda no preço do ingrediente (mesmo resolverAtual)', () => {
    const mp = { ...item('mp', 'MP', 'KG', 1), produto: { custoManual: 7 } };
    const rec = receita('r', [[mp, 2]]);
    assert.equal(linha(montarGrupos(rec, ctxCom([])), 'mp').custoPorProduto, 14);
});

test('ciclo: peça que contém ela mesma (direta ou indireta) não entra em laço', () => {
    const a = item('a', 'SUB', 'UN');
    const b = item('b', 'SUB', 'UN');
    const rA = receita('r-a', [[b, 2], [item('mp', 'MP', 'KG', 3), 1]]);
    const rB = receita('r-b', [[a, 1], [item('mp2', 'MP', 'KG', 4), 1]]);
    const rec = receita('r', [[a, 5]]);
    const ctx = ctxCom([['a', rA], ['b', rB]]);
    const grupos = montarGrupos(rec, ctx);
    const volta = linhasDe(grupos).find((l) => l.itemPcpId === 'a');
    assert.equal(volta.semPreco, true);
    assert.equal(volta.custoPorProduto, 0);
    fechaCom(grupos, rec, ctx);
});

test('fechamento: sem custo na tabela ou custo de outra fonte não fecha', () => {
    const rec = receita('r', [[item('mp', 'MP', 'KG'), 1]]);
    const grupos = montarGrupos(rec, ctxCom([]));
    assert.deepEqual(conferirFechamento(grupos, null), { fecha: false, diferenca: null });
    assert.deepEqual(conferirFechamento(grupos, 9.5), { fecha: false, diferenca: -9.5 });
});

test('categoria "Embalagens" (nome real em produção) vira EMB, como "Embalagem"', () => {
    for (const nome of ['Embalagens', 'EMBALAGENS ', 'Embalagem']) assert.equal(tipoPcpDaCategoria(nome), 'EMB');
    assert.equal(tipoPcpDaCategoria('Matéria-Prima'), 'MP');
    assert.equal(tipoPcpDaCategoria('Material de Uso e Consumo'), null);
});

const trocarTipo = async (item, tipo) => {
    banco.item = item; banco.gravado = null;
    await pcpItemService.atualizar('i1', { tipo, estoqueMinimo: 2 });
    return banco.gravado.tipo;
};

test('item ligado a Produto: só MP <-> EMB muda de tipo; o resto continua ignorado', async () => {
    const ligado = (tipo) => ({ tipo, produtoId: 'p1' });
    assert.equal(await trocarTipo(ligado('MP'), 'EMB'), 'EMB');
    assert.equal(await trocarTipo(ligado('EMB'), 'MP'), 'MP');
    for (const [de, para] of [['MP', 'SUB'], ['MP', 'PA'], ['EMB', 'PA'], ['PA', 'EMB'], ['PA', 'MP'], ['SUB', 'EMB'], ['MP', 'MP'], ['MP', undefined]]) {
        assert.equal(await trocarTipo(ligado(de), para), undefined, `${de} -> ${para} não pode gravar tipo`);
        assert.equal(banco.gravado.estoqueMinimo, 2, 'os demais campos continuam sendo gravados');
    }
});

test('item órfão continua podendo mudar o tipo como antes', async () => {
    assert.equal(await trocarTipo({ tipo: 'MP', produtoId: null }, 'SUB'), 'SUB');
});
