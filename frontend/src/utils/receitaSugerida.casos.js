// Casos da receita sugerida — rodar: node frontend/src/utils/receitaSugerida.casos.js (sai com código 1 se falhar).
import assert from 'node:assert/strict';
import { calcularReceitaSugerida, avisosReceita, fraseCorte, textosDaLinha, textoPecas, mensagemPecaForaDeUn, AVISO_PESO } from './receitaSugerida.js';
import { montarFolhaReceita } from './receitaSugeridaFolha.js';

const L = (id, unidade, tipo, porPeca, porProduto, custo, extra = {}) => ({
    id, itemPcpId: id, nome: id, unidade, tipo, fixo: tipo === 'EMB', contagem: false,
    qtdPorPeca: porPeca, qtdPorProduto: porProduto, custoPorProduto: custo, semPreco: false, ...extra,
});
// pacote com 20 peças: massa 30 g + recheio 20 g por peça; saco fixo. Custo 6 + 3 + 1 = 10
const ficha = (extra = {}) => ({
    tipoFicha: 'PROPRIA', produtoOrigem: null, fator: 1, custoFichaUn: 10, fecha: true, pecasNoPacote: 20,
    grupos: [
        { id: 'peca-1', peca: 'Coxinha', pecasPorProduto: 20, linhas: [L('massa', 'KG', 'SUB', 0.03, 0.6, 6), L('recheio', 'KG', 'SUB', 0.02, 0.4, 3)] },
        { id: 'direto', peca: null, pecasPorProduto: null, linhas: [L('saco', 'UN', 'EMB', null, 1, 1)] },
    ],
    ...extra,
});
const casos = [];
const caso = (nome, fn) => casos.push([nome, fn]);

caso('corte igual em tudo que não é embalagem e o total fecha no custo ideal', () => {
    const r = calcularReceitaSugerida(ficha(), 9.1);
    assert.equal(r.status, 'ok');
    assert.ok(Math.abs(r.f - 0.1) < 1e-9);
    assert.ok(Math.abs(r.custoSugerido - 9.1) < 0.01);
    const [peca, direto] = r.grupos;
    for (const l of peca.linhas) assert.ok(Math.abs(l.qtdNova / l.qtdHoje - 0.9) < 1e-9);
    assert.equal(direto.linhas[0].qtdNova, 1);
    assert.deepEqual(textosDaLinha(peca.linhas[0]), { hoje: '30 g', sugerido: '27 g', diferenca: '−3 g' });
    assert.equal(textosDaLinha(direto.linhas[0]).sugerido, 'não muda');
    assert.ok(Math.abs(peca.peso.hoje - 50) < 1e-9 && Math.abs(peca.peso.sugerido - 45) < 1e-9);
    assert.equal(fraseCorte(r), 'Reduza 10,0% em cada ingrediente. Embalagem não muda. O pacote continua com 20 peças.');
    assert.deepEqual(avisosReceita(r, ficha()).map((a) => a.id), ['peso']);
});
caso('ficha já mais barata que o ideal (ou diferença de 1 centavo): sem corte', () => {
    assert.equal(calcularReceitaSugerida(ficha(), 12).status, 'sem_corte');
    assert.equal(calcularReceitaSugerida(ficha(), 10).status, 'sem_corte');
    assert.equal(calcularReceitaSugerida(ficha(), 9.99).status, 'sem_corte');
});
caso('corte de 100% ou mais, ou só embalagem: inviável', () => {
    assert.equal(calcularReceitaSugerida(ficha(), 1).status, 'inviavel');
    assert.equal(calcularReceitaSugerida(ficha(), 0.5).status, 'inviavel');
    const soEmb = ficha({ custoFichaUn: 1, grupos: [{ id: 'direto', peca: null, linhas: [L('saco', 'UN', 'EMB', null, 1, 1)] }] });
    assert.equal(calcularReceitaSugerida(soEmb, 0.5).status, 'inviavel');
});
caso('sem custo da ficha ou sem custo ideal: sem dado, nunca NaN', () => {
    assert.equal(calcularReceitaSugerida(ficha({ custoFichaUn: null }), 9).status, 'sem_dado');
    assert.equal(calcularReceitaSugerida(ficha(), null).status, 'sem_dado');
    assert.equal(calcularReceitaSugerida(null, 9).status, 'sem_dado');
});
caso('avisos: corte alto, sem preço, não fecha, referência e item contado em unidade', () => {
    const f = ficha({ fecha: false, tipoFicha: 'REFERENCIA', produtoOrigem: 'Pacote grande' });
    f.grupos[1].linhas.push(L('caixa', 'UN', 'MP', null, 1, 0, { semPreco: true }));
    const r = calcularReceitaSugerida(f, 8);
    assert.deepEqual(avisosReceita(r, f).map((a) => a.id), ['nao-fecha', 'peso', 'corte-alto', 'sem-preco', 'contados', 'referencia']);
});
caso('contagem (sem ficha / produto pronto): não é cortada, e a tela e a folha avisam', () => {
    const contado = (id, extra) => L(id, 'UN', 'SUB', null, 20, 5, { fixo: true, contagem: true, ...extra });
    const f = ficha({ grupos: [{ id: 'direto', peca: null, linhas: [contado('bolinho'), L('molho', 'LT', 'MP', null, 0.2, 5)] }] });
    const r = calcularReceitaSugerida(f, 9);
    assert.equal(r.grupos[0].linhas[0].qtdNova, 20);
    assert.ok(Math.abs(r.custoSugerido - 9) < 0.01);
    assert.equal(textosDaLinha(r.grupos[0].linhas[1]).hoje, '200 ml');
    const textos = avisosReceita(r, f).map((a) => a.texto);
    assert.ok(textos.includes('‘bolinho’ não tem ficha: não foi reduzido.'));
    const { corpo } = montarFolhaReceita({ nome: 'x', receita: r, ficha: f });
    assert.ok(corpo.includes('‘bolinho’ não tem ficha: não foi reduzido.'));
    assert.ok(!corpo.includes(AVISO_PESO), 'nenhuma linha de peça foi reduzida');
    f.grupos[0].linhas[0] = contado('kit', { prontoComFicha: true });
    assert.ok(avisosReceita(calcularReceitaSugerida(f, 9), f).some((a) => a.texto === '‘kit’ é um produto pronto: não foi reduzido.'));
});
caso('peça "UN-..." cadastrada fora de UN: bloqueia a receita, sem tabela e sem folha', () => {
    const f = ficha({ grupos: [{ id: 'direto', peca: null, linhas: [L('UN-TRAVESSEIRO 60GR', 'KG', 'SUB', null, 30, 9), L('saco', 'UN', 'EMB', null, 1, 1)] }] });
    for (const ideal of [8, 12, 0.5, null]) {
        const r = calcularReceitaSugerida(f, ideal);
        assert.equal(r.status, 'peca_fora_de_un');
        assert.deepEqual(r.grupos, []);
        assert.deepEqual(avisosReceita(r, f), []);
    }
    assert.equal(mensagemPecaForaDeUn(calcularReceitaSugerida(f, 8).pecasForaDeUn[0]),
        '‘UN-TRAVESSEIRO 60GR’ parece ser uma peça, mas está cadastrado em KG. Troque a unidade para UN em PCP → Itens.');
});
caso('peso por peça some quando há ingrediente cortado em outra unidade', () => {
    const f = ficha();
    f.grupos[0].linhas.push(L('gema', 'UN', 'MP', 0.001, 0.02, 0));
    assert.equal(calcularReceitaSugerida(f, 9).grupos[0].peso, null);
});
caso('peso por peça some com outra peça dentro ou item contado; a peça de dentro mantém o dela', () => {
    const g = (id, extra, linhas) => ({ id, peca: id, pecasPorProduto: 10, contemPeca: false, linhas, ...extra });
    const massa = (id) => L(id, 'KG', 'MP', 0.05, 0.5, 5);
    const f = ficha({ grupos: [
        g('fora', { contemPeca: true }, [massa('a')]),
        g('dentro', {}, [massa('b')]),
        g('com-contado', {}, [massa('c'), L('azeitona', 'UN', 'SUB', 1, 10, 0, { fixo: true, contagem: true })]),
    ] });
    const r = calcularReceitaSugerida(f, 9);
    assert.deepEqual(r.grupos.map((x) => !!x.peso), [false, true, false]);
    assert.ok(avisosReceita(r, f).some((a) => a.texto === AVISO_PESO));
});
caso('peça fora de UN repetida na ficha aparece uma vez só', () => {
    const t = (id) => ({ ...L(id, 'KG', 'SUB', null, 3, 1), nome: 'UN-X' });
    const f = ficha({ grupos: [{ id: 'direto', peca: null, linhas: [t('a'), t('b')] }] });
    assert.equal(calcularReceitaSugerida(f, 9).pecasForaDeUn.length, 1);
});
caso('a frase usa o número de peças do servidor, não a soma dos grupos', () => {
    assert.ok(fraseCorte(calcularReceitaSugerida(ficha({ pecasNoPacote: 40 }), 9)).endsWith('com 40 peças.'));
    assert.ok(fraseCorte(calcularReceitaSugerida(ficha({ pecasNoPacote: null }), 9)).endsWith('Embalagem não muda.'));
});
caso('contagem de peças em texto', () => {
    assert.equal(textoPecas(1), '1 peça');
    assert.equal(textoPecas(66.665), 'cerca de 67 peças');
    assert.equal(textoPecas(0), null);
});
caso('folha da cozinha: sem R$, preço ou margem; nomes escapados', () => {
    const f = ficha({ tipoFicha: 'REFERENCIA', produtoOrigem: 'A & B' });
    f.grupos[0].linhas[0].nome = 'massa <b>';
    const r = calcularReceitaSugerida(f, 8);
    const { corpo } = montarFolhaReceita({ nome: 'Pacote <x>', receita: r, ficha: f });
    assert.ok(!/R\$|preço|margem|custo/i.test(corpo), corpo);
    assert.ok(corpo.includes('massa &lt;b&gt;') && corpo.includes('Pacote &lt;x&gt;'));
    assert.ok(corpo.includes('SIMULAÇÃO — não é a ficha oficial. Testar em lote pequeno.'));
});

let falhas = 0;
for (const [nome, fn] of casos) {
    try { fn(); console.log(`ok   ${nome}`); }
    catch (e) { falhas++; console.log(`FALHA ${nome}\n${e.message}`); }
}
console.log(`${casos.length - falhas}/${casos.length} casos passaram`);
if (falhas) process.exit(1);
