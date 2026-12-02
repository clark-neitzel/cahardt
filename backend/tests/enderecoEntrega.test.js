const test = require('node:test');
const assert = require('node:assert/strict');
const { divergeDoCadastro, resumoKitFesta } = require('../utils/enderecoEntrega');

const cli = { End_Logradouro: 'Rua das Flores', End_Numero: '12' };

test('igual ao cadastro (formato "completo") -> false', () => {
    assert.equal(divergeDoCadastro('Rua das Flores, nº 12, Centro, Joinville', cli), false);
});

test('rua diferente -> true', () => {
    assert.equal(divergeDoCadastro('Rua das Palmeiras, 12, Centro', cli), true);
});

test('número diferente -> true (inclusive 12 vs 120)', () => {
    assert.equal(divergeDoCadastro('Rua das Flores, 99', cli), true);
    assert.equal(divergeDoCadastro('Rua das Flores, 120', cli), true);
});

test('"R." vs "Rua", acento e caixa não divergem', () => {
    assert.equal(divergeDoCadastro('R. DAS FLORES 12 - centro', cli), false);
    assert.equal(divergeDoCadastro('Rua das Flôres, 12', { End_Logradouro: 'R. das Flores', End_Numero: '12' }), false);
    assert.equal(divergeDoCadastro('Av. Brasil, 500', { End_Logradouro: 'Avenida Brasil', End_Numero: '500' }), false);
});

test('"nº 12" vs "12" e número com letra', () => {
    assert.equal(divergeDoCadastro('Rua das Flores nº 12', cli), false);
    assert.equal(divergeDoCadastro('Rua das Flores, 12A', cli), false);
    assert.equal(divergeDoCadastro('Rua das Flores', { ...cli, End_Numero: 'nº 12' }), true);
    assert.equal(divergeDoCadastro('Rua das Flores, 12', { ...cli, End_Numero: 'nº 12' }), false);
});

test('cadastro sem logradouro -> null', () => {
    assert.equal(divergeDoCadastro('Rua das Flores, 12', { End_Logradouro: null, End_Numero: '12' }), null);
    assert.equal(divergeDoCadastro('Rua das Flores, 12', { End_Logradouro: '  ', End_Numero: '12' }), null);
    assert.equal(divergeDoCadastro('Rua das Flores, 12', null), null);
});

test('cadastro sem número (S/N) compara só o logradouro', () => {
    assert.equal(divergeDoCadastro('Rua das Flores, 77', { ...cli, End_Numero: 'S/N' }), false);
    assert.equal(divergeDoCadastro('Rua das Flores, 77', { ...cli, End_Numero: null }), false);
});

test('pedido sem endereço -> null', () => {
    assert.equal(divergeDoCadastro(null, cli), null);
    assert.equal(divergeDoCadastro('   ', cli), null);
});

test('resumoKitFesta: retirada -> null; entrega compara; sem kit -> null', () => {
    assert.equal(resumoKitFesta(null, cli), null);
    assert.deepEqual(
        resumoKitFesta({ numero: 5, modo: 'retirada', enderecoEntrega: 'Rua X, 1' }, cli),
        { numero: 5, modo: 'retirada', enderecoEntrega: 'Rua X, 1', divergeCadastro: null }
    );
    assert.deepEqual(
        resumoKitFesta({ numero: 6, modo: 'entrega', enderecoEntrega: 'Rua das Flores, 12' }, cli),
        { numero: 6, modo: 'entrega', enderecoEntrega: 'Rua das Flores, 12', divergeCadastro: false }
    );
    assert.deepEqual(
        resumoKitFesta({ numero: 7, modo: 'entrega', enderecoEntrega: null }, cli),
        { numero: 7, modo: 'entrega', enderecoEntrega: null, divergeCadastro: null }
    );
});

// ── Endereço digitado + link da localização (12/2026) ──
const { validarLinkLocalizacao, validarTextoEndereco } = require('../utils/enderecoEntrega');
const codigoDe = (fn) => { try { fn(); return null; } catch (e) { return `${e.status}:${e.codigo}`; } };

test('validarLinkLocalizacao: aceita http/https e domínio sem esquema (ganha https://)', () => {
    assert.equal(validarLinkLocalizacao('https://maps.app.goo.gl/abc123'), 'https://maps.app.goo.gl/abc123');
    assert.equal(validarLinkLocalizacao('  http://www.waze.com/ul?ll=-26.3,-48.8  '), 'http://www.waze.com/ul?ll=-26.3,-48.8');
    assert.equal(validarLinkLocalizacao('maps.app.goo.gl/abc123'), 'https://maps.app.goo.gl/abc123');
    assert.equal(validarLinkLocalizacao('www.google.com/maps?q=-26.30,-48.84'), 'https://www.google.com/maps?q=-26.30,-48.84');
    assert.equal(validarLinkLocalizacao('HTTPS://Maps.Google.com/?q=1'), 'HTTPS://Maps.Google.com/?q=1');
});

test('validarLinkLocalizacao: vazio/null limpa (devolve null)', () => {
    assert.equal(validarLinkLocalizacao(null), null);
    assert.equal(validarLinkLocalizacao(undefined), null);
    assert.equal(validarLinkLocalizacao(''), null);
    assert.equal(validarLinkLocalizacao('   '), null);
});

test('validarLinkLocalizacao: recusa esquema perigoso, espaço, quebra de linha, usuário:senha@, longo e lixo -> 400 LINK_INVALIDO', () => {
    const ruins = [
        'javascript:alert(1)', 'JaVaScRiPt://a.com/%0aalert(1)', 'data:text/html,<b>x</b>', 'file:///etc/passwd',
        'ftp://a.com/x', 'vbscript:msgbox(1)', 'https://a b.com', 'https://a.com/x\ny', 'https://a.com/\u0000x',
        'https://usuario:senha@a.com', 'https://usuario@a.com', 'https://a.com/' + 'x'.repeat(500),
        'localhost:3000/x', 'http://localhost/x', 'foo', '//evil.com', 'https://semponto', 12345, { a: 1 },
    ];
    for (const v of ruins) assert.equal(codigoDe(() => validarLinkLocalizacao(v)), '400:LINK_INVALIDO', JSON.stringify(v));
    // limite exato de 500 passa
    assert.equal(validarLinkLocalizacao('https://a.com/' + 'x'.repeat(486)).length, 500);
});

test('validarTextoEndereco: apara, limita 500, recusa \\u0000 e tipo errado; vazio limpa (ou 400 se obrigatório)', () => {
    assert.equal(validarTextoEndereco('  Rua X, 1  '), 'Rua X, 1');
    assert.equal(validarTextoEndereco(''), null);
    assert.equal(validarTextoEndereco(null), null);
    assert.equal(validarTextoEndereco('x'.repeat(500)).length, 500);
    assert.equal(codigoDe(() => validarTextoEndereco('x'.repeat(501))), '400:ENDERECO_LONGO');
    assert.equal(codigoDe(() => validarTextoEndereco('', { obrigatorio: true })), '400:ENDERECO_VAZIO');
    assert.equal(codigoDe(() => validarTextoEndereco('   ', { obrigatorio: true })), '400:ENDERECO_VAZIO');
    assert.equal(codigoDe(() => validarTextoEndereco(null, { obrigatorio: true })), '400:ENDERECO_VAZIO');
    assert.equal(codigoDe(() => validarTextoEndereco('a\u0000b')), '400:ENDERECO_INVALIDO');
    assert.equal(codigoDe(() => validarTextoEndereco(123)), '400:ENDERECO_INVALIDO');
});

test('resumoKitFesta: linkLocalizacao só entra quando preenchido (sem link = formato de sempre, sem a chave)', () => {
    const kf = { numero: 8, modo: 'entrega', enderecoEntrega: 'Rua das Flores, 12' };
    assert.deepEqual(resumoKitFesta({ ...kf, linkLocalizacao: null }, cli), { numero: 8, modo: 'entrega', enderecoEntrega: 'Rua das Flores, 12', divergeCadastro: false });
    assert.deepEqual(resumoKitFesta({ ...kf, linkLocalizacao: '  ' }, cli), { numero: 8, modo: 'entrega', enderecoEntrega: 'Rua das Flores, 12', divergeCadastro: false });
    assert.deepEqual(
        resumoKitFesta({ ...kf, linkLocalizacao: 'https://maps.app.goo.gl/x' }, cli),
        { numero: 8, modo: 'entrega', enderecoEntrega: 'Rua das Flores, 12', divergeCadastro: false, linkLocalizacao: 'https://maps.app.goo.gl/x' }
    );
});
