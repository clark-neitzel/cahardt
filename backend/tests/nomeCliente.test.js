// Nome do cliente nas telas de saída: razão social (igual à NF-e) + fantasia só quando diferente.
const test = require('node:test');
const assert = require('node:assert/strict');
const { nomeClienteSaida, nfNumeroDoPedido } = require('../utils/nomeCliente');

test('fantasia diferente da razão aparece como secundária', () => {
    assert.deepEqual(nomeClienteSaida({ Nome: 'Luiz Inácio da Silva ME', NomeFantasia: 'Hamburgão' }),
        { razao: 'Luiz Inácio da Silva ME', fantasia: 'Hamburgão' });
});
test('fantasia igual à razão (acento/caixa/espaço duplo diferentes) vira null', () => {
    assert.equal(nomeClienteSaida({ Nome: 'Padaria São João', NomeFantasia: '  PADARIA   SAO JOAO ' }).fantasia, null);
});
test('fantasia vazia, só espaços ou ausente vira null', () => {
    assert.equal(nomeClienteSaida({ Nome: 'A', NomeFantasia: '' }).fantasia, null);
    assert.equal(nomeClienteSaida({ Nome: 'A', NomeFantasia: '   ' }).fantasia, null);
    assert.equal(nomeClienteSaida({ Nome: 'A' }).fantasia, null);
});
test('cliente null: sem fallback tudo null; com fallback a razão é o fallback', () => {
    assert.deepEqual(nomeClienteSaida(null), { razao: null, fantasia: null });
    assert.deepEqual(nomeClienteSaida(undefined, 'Lead X'), { razao: 'Lead X', fantasia: null });
});
test('cliente sem Nome usa fallback e compara a fantasia com ele', () => {
    assert.deepEqual(nomeClienteSaida({ Nome: null, NomeFantasia: 'Lead X' }, 'lead x'), { razao: 'lead x', fantasia: null });
});
test('nfNumeroDoPedido: app > CA > null; especial ignora o cache do CA', () => {
    assert.equal(nfNumeroDoPedido({ notasFiscaisApp: [{ numero: 1234 }], nfeNumero: 99 }), 1234);
    assert.equal(nfNumeroDoPedido({ notasFiscaisApp: [], nfeNumero: 99 }), 99);
    assert.equal(nfNumeroDoPedido({ notasFiscaisApp: [] }), null);
    assert.equal(nfNumeroDoPedido({ especial: true, notasFiscaisApp: [], nfeNumero: 9 }), null);
    assert.equal(nfNumeroDoPedido({ especial: true, notasFiscaisApp: [{ numero: 5 }] }), 5); // nota autorizada de verdade vale
    assert.equal(nfNumeroDoPedido(null), null);
});
