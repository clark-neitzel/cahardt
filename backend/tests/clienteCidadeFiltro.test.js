// Filtro/menu de cidade da tela Clientes: a MESMA cidade em grafias diferentes conta junta.
const test = require('node:test');
const assert = require('node:assert/strict');

const { agruparCidades, variantesDasCidades } = require('../utils/clienteCidadeFiltro');

const g = (valor, total) => ({ valor, total });

test('agrupa grafias da mesma cidade e soma o total (menu com UMA linha por cidade)', () => {
    const r = agruparCidades([
        g('Joinville', 651), g('joinville', 10), g('JOINVILLE', 5), g(' Joinville ', 2),
        g('Jaraguá do Sul', 71), g('JARAGUA DO SUL', 2),
        g('Itajaí', 58), g('ITAJAI', 2),
    ]);
    assert.deepEqual(r.cidades.map(c => [c.cidade, c.total]), [
        ['Itajaí', 60], ['Jaraguá do Sul', 73], ['Joinville', 668],
    ]);
    assert.equal(r.totalClientes, 801);
    assert.equal(r.semCidade, 0);
});

test('null, vazio e só-espaços contam como sem cidade; soma fecha com o total', () => {
    const r = agruparCidades([g(null, 4), g('', 2), g('   ', 1), g('Penha', 6)]);
    assert.equal(r.semCidade, 7);
    assert.equal(r.cidades.length, 1);
    assert.equal(r.cidades.reduce((s, c) => s + c.total, 0) + r.semCidade, r.totalClientes);
});

test('nome exibido: oficial do cadastro > mais clientes > acento > caixa mista (determinístico)', () => {
    const oficiais = new Map([['itapoa', 'Itapoá']]);
    assert.equal(agruparCidades([g('ITAPOA', 900), g('Itapoa', 3)], oficiais).cidades[0].cidade, 'Itapoá');
    // sem oficial: a grafia com mais clientes
    assert.equal(agruparCidades([g('PENHA', 5), g('Penha', 2)]).cidades[0].cidade, 'PENHA');
    // empate: acento ganha
    assert.equal(agruparCidades([g('SAO TOME', 1), g('São Tomé', 1)]).cidades[0].cidade, 'São Tomé');
    // empate sem acento: caixa mista ganha de TUDO MAIÚSCULO e de minúscula, em qualquer ordem de entrada
    assert.equal(agruparCidades([g('JOINVILLE', 1), g('Joinville', 1), g('joinville', 1)]).cidades[0].cidade, 'Joinville');
    assert.equal(agruparCidades([g('joinville', 1), g('JOINVILLE', 1), g('Joinville', 1)]).cidades[0].cidade, 'Joinville');
    // grafias que só diferem em espaço contam como a mesma grafia (soma antes de comparar)
    assert.equal(agruparCidades([g(' Penha ', 2), g('Penha', 1), g('PENHA', 2)]).cidades[0].cidade, 'Penha');
});

test('ordem alfabética pt-BR pelo nome exibido (acento não atrapalha)', () => {
    const r = agruparCidades([g('São Paulo', 1), g('Araquari', 1), g('Águas Mornas', 1), g('Joinville', 1)]);
    assert.deepEqual(r.cidades.map(c => c.cidade), ['Águas Mornas', 'Araquari', 'Joinville', 'São Paulo']);
});

test('filtro: qualquer grafia pedida traz TODAS as grafias existentes da cidade', () => {
    const existentes = [g('Joinville'), g('joinville'), g('JOINVILLE'), g(' Joinville '), g('Araquari'), g(null), g(''), g('  ')];
    const esperado = ['Joinville', 'joinville', 'JOINVILLE', ' Joinville '];
    for (const pedido of ['Joinville', 'JOINVILLE', 'joinville', '  JoInVillE ']) {
        assert.deepEqual(variantesDasCidades(existentes, [pedido]), esperado, pedido);
    }
    assert.deepEqual(variantesDasCidades([g('Jaraguá do Sul'), g('JARAGUA DO SUL')], ['jaragua do sul']), ['Jaraguá do Sul', 'JARAGUA DO SUL']);
});

test('filtro: várias cidades, cidade inexistente (lista vazia = 0 resultados) e "sem cidade"', () => {
    const existentes = [g('Joinville'), g('Araquari'), g('ARAQUARI'), g(null), g(''), g('   ')];
    assert.deepEqual(variantesDasCidades(existentes, ['Joinville', 'araquari']), ['Joinville', 'Araquari', 'ARAQUARI']);
    assert.deepEqual(variantesDasCidades(existentes, ['Atlântida']), []);
    // "sem cidade": só as grafias vazias (null é tratado por fora, com End_Cidade: null)
    assert.deepEqual(variantesDasCidades(existentes, [], true), ['', '   ']);
    assert.deepEqual(variantesDasCidades(existentes, [], false), []);
});

test('menu e filtro concordam: total da cidade == linhas que o filtro pega', () => {
    const contagem = [g('Joinville', 7), g('joinville', 3), g(' JOINVILLE', 1), g('Penha', 4), g('', 2), g(null, 1)];
    const menu = agruparCidades(contagem);
    const joinville = menu.cidades.find(c => c.cidade === 'Joinville');
    const pegos = new Set(variantesDasCidades(contagem, ['Joinville']));
    const somaFiltro = contagem.filter(x => pegos.has(x.valor)).reduce((s, x) => s + x.total, 0);
    assert.equal(joinville.total, somaFiltro);
    const vazias = new Set(variantesDasCidades(contagem, [], true));
    const semFiltro = contagem.filter(x => x.valor === null || vazias.has(x.valor)).reduce((s, x) => s + x.total, 0);
    assert.equal(menu.semCidade, semFiltro);
});
