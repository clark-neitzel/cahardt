const test = require('node:test');
const assert = require('node:assert/strict');
const { resolverLocalEntrega, pontoValido, montarTexto, configLigada } = require('../utils/enderecoEntrega');

const cliente = {
    End_Logradouro: 'Rua das Flores', End_Numero: '12', End_Complemento: null,
    End_Bairro: 'Centro', End_Cidade: 'Jaraguá do Sul', End_Estado: 'SC', End_CEP: '89251-000',
    Ponto_GPS: '-26.4850,-49.0660',
};
const local = {
    ativo: true, logradouro: 'Rua Dona Francisca', numero: '500', bairro: 'Atiradores',
    cidade: 'Joinville', estado: 'SC', cep: '89203-000', referencia: 'Portão azul', pontoGps: '-26.3045,-48.8487',
};

test('pontoValido: aceita lat,lng; recusa lixo e fora de faixa', () => {
    assert.equal(pontoValido('-26.3045, -48.8487'), '-26.3045,-48.8487');
    assert.equal(pontoValido(null), null);
    assert.equal(pontoValido(''), null);
    assert.equal(pontoValido('abc,def'), null);
    assert.equal(pontoValido('91,10'), null);
    assert.equal(pontoValido('10,181'), null);
    assert.equal(pontoValido('10'), null);
    assert.equal(pontoValido('10,20,30'), null);
    assert.equal(pontoValido(',20'), null);
});

test('montarTexto: linha única; vazio -> null', () => {
    assert.equal(
        montarTexto({ logradouro: 'Rua X', numero: '1', complemento: 'Ap 2', bairro: 'B', cidade: 'C', estado: 'SC', cep: '89000-000' }),
        'Rua X, 1, Ap 2, B, C - SC, 89000-000'
    );
    assert.equal(montarTexto({}), null);
});

const LIGADO = { editor: true, exibir: true, operacao: true, mapa: true, ligadoEm: '2026-12-10T00:00:00Z' };
const loja = { ...local, createdAt: '2026-12-01T00:00:00Z', ativadoEm: '2026-12-12T00:00:00Z' };
const pedido = { statusEntrega: 'PENDENTE', statusEnvio: 'RECEBIDO', cancelado: false, createdAt: '2026-12-15T00:00:00Z' };
const doCadastro = resolverLocalEntrega({ cliente });
const falta = (extra) => resolverLocalEntrega({ cliente, clienteLocal: loja, pedido, config: LIGADO, ...extra }).faltaEscolher === true;

// ── Cliente SEM outra loja: nada muda ──
test('sem loja -> CADASTRO com o formato de sempre (sem chave faltaEscolher), com tudo ligado', () => {
    const r = resolverLocalEntrega({ cliente, pedido, config: LIGADO });
    assert.deepEqual(r, {
        origem: 'CADASTRO', texto: 'Rua das Flores, 12, Centro, Jaraguá do Sul - SC, 89251-000',
        endereco: r.endereco, ponto: '-26.4850,-49.0660', cidade: 'Jaraguá do Sul', divergeCadastro: false,
    });
    assert.equal('faltaEscolher' in r, false);
});

test('sem loja: texto digitado solto (pedido ou Kit) NÃO muda motorista nem mapa', () => {
    assert.deepEqual(resolverLocalEntrega({ cliente, pedidoLocal: { modo: 'AVULSO', enderecoTexto: 'Rua Y, 9' } }), doCadastro);
    assert.deepEqual(resolverLocalEntrega({ cliente, kitFesta: { modo: 'entrega', enderecoEntrega: 'Rua das Palmeiras, 80, Joinville', linkLocalizacao: 'https://a.com/x' } }), doCadastro);
});

test('sem loja: "outro endereço" com Cidade conta (só desta vez); sem ponto = null', () => {
    const r = resolverLocalEntrega({ cliente, pedidoLocal: { modo: 'AVULSO', enderecoTexto: 'Rua XV, 80, Centro', cidade: 'Joinville', linkLocalizacao: 'https://maps.app.goo.gl/x' } });
    assert.equal(r.origem, 'PEDIDO');
    assert.equal(r.texto, 'Rua XV, 80, Centro'); // o texto digitado vence a cidade solta
    assert.equal(r.cidade, 'Joinville');
    assert.equal(r.ponto, null);
    assert.equal(r.linkLocalizacao, 'https://maps.app.goo.gl/x');
});

test('cadastro sem ponto -> ponto null; sem argumentos não estoura', () => {
    assert.equal(resolverLocalEntrega({ cliente: { ...cliente, Ponto_GPS: null } }).ponto, null);
    const vazio = resolverLocalEntrega();
    assert.deepEqual([vazio.origem, vazio.texto, vazio.ponto], ['CADASTRO', null, null]);
});

// ── Cliente COM loja, sem escolha ──
test('com loja e sem escolha: NUNCA escolhe a loja sozinho; fica no cadastro e marca faltaEscolher', () => {
    const r = resolverLocalEntrega({ cliente, clienteLocal: loja, pedido, config: LIGADO });
    assert.deepEqual(r, { ...doCadastro, faltaEscolher: true });
    assert.equal(falta({ pedidoLocal: { modo: null, destinoConcluido: null } }), true);
    assert.equal(falta({ kitFesta: { modo: 'entrega', enderecoEntrega: '  ' } }), true); // Kit sem texto
    assert.equal(falta({ pedidoLocal: { modo: 'AVULSO', linkLocalizacao: 'https://a.com/x' } }), true); // só link não é escolha
});

test('não falta: entregue, cancelado, excluído, loja inativa/vazia, sem dados do pedido', () => {
    assert.equal(falta({ pedido: { ...pedido, statusEntrega: 'ENTREGUE' } }), false);
    assert.equal(falta({ pedido: { ...pedido, cancelado: true } }), false);
    assert.equal(falta({ pedido: { ...pedido, statusEnvio: 'EXCLUIDO' } }), false);
    assert.equal(falta({ clienteLocal: { ...loja, ativo: false } }), false);
    assert.equal(falta({ clienteLocal: { ativo: true, logradouro: ' ' } }), false);
    assert.equal(falta({ pedido: undefined }), false);
    assert.equal(falta({ pedido: { ...pedido, createdAt: undefined } }), false);
});

test('pedido anterior ao cadastro da loja (ou à ligação do recurso) continua no cadastro e não falta', () => {
    const em = (createdAt, extra) => falta({ pedido: { ...pedido, createdAt }, ...extra });
    assert.equal(em('2026-12-11T00:00:00Z'), false);                                   // depois de ligar, antes da loja
    assert.equal(em('2026-12-12T00:00:00Z'), true);                                    // a partir da loja
    assert.equal(em('2026-12-05T00:00:00Z', { clienteLocal: { ...loja, ativadoEm: null } }), false); // sem ativadoEm vale createdAt (01/12), mas é antes de ligar (10/12)
    assert.equal(em('2026-12-11T00:00:00Z', { clienteLocal: { ...loja, ativadoEm: null } }), true);
    assert.equal(em('2026-12-11T00:00:00Z', { config: { ...LIGADO, ligadoEm: undefined } }), false); // sem ligadoEm: corte é a loja
    assert.equal(resolverLocalEntrega({ cliente, clienteLocal: loja, pedido: { ...pedido, createdAt: '2026-12-11T00:00:00Z' }, config: LIGADO }).origem, 'CADASTRO');
});

test('flags desligadas (ou meio ligadas): nunca falta', () => {
    for (const f of ['exibir', 'operacao', 'mapa']) assert.equal(falta({ config: { ...LIGADO, [f]: false } }), false, f);
    assert.equal(falta({ config: { editor: true, exibir: false, operacao: false, mapa: false } }), false);
    assert.equal(falta({ config: undefined }), false);
    assert.equal(configLigada({ editor: false, exibir: true, operacao: true, mapa: true }), true); // editor não conta
});

// ── Cada escolha ──
test('escolha LOJA: endereço, cidade e ponto da loja; editar a loja reflete (é referência)', () => {
    const r = resolverLocalEntrega({ cliente, clienteLocal: loja, pedidoLocal: { modo: 'LOJA' }, pedido, config: LIGADO });
    assert.equal(r.origem, 'LOCAL_CLIENTE');
    assert.equal(r.texto, 'Rua Dona Francisca, 500, Atiradores, Joinville - SC, 89203-000');
    assert.deepEqual([r.ponto, r.cidade, r.endereco.referencia, r.divergeCadastro], ['-26.3045,-48.8487', 'Joinville', 'Portão azul', true]);
    assert.equal('faltaEscolher' in r, false);
    assert.equal(resolverLocalEntrega({ cliente, clienteLocal: { ...loja, numero: '900' }, pedidoLocal: { modo: 'loja' } }).endereco.numero, '900');
});

test('escolha LOJA sem ponto (ou ponto inválido): ponto null, nunca o do cadastro', () => {
    for (const pontoGps of [null, 'lixo']) {
        const r = resolverLocalEntrega({ cliente, clienteLocal: { ...loja, pontoGps }, pedidoLocal: { modo: 'LOJA' } });
        assert.deepEqual([r.origem, r.ponto], ['LOCAL_CLIENTE', null]);
    }
});

test('loja removida: escolha LOJA volta ao cadastro; sem escolha também, sem falta', () => {
    for (const clienteLocal of [null, { ...loja, ativo: false }]) {
        assert.deepEqual(resolverLocalEntrega({ cliente, clienteLocal, pedidoLocal: { modo: 'LOJA' }, pedido, config: LIGADO }), doCadastro);
        assert.deepEqual(resolverLocalEntrega({ cliente, clienteLocal, pedido, config: LIGADO }), doCadastro);
    }
});

test('entrega concluída: vale a foto gravada no pedido, mesmo com a loja editada ou removida', () => {
    const foto = { modo: 'LOJA', destinoConcluido: 'LOCAL_CLIENTE', logradouro: 'Rua Antiga', numero: '1', cidade: 'Joinville', pontoGps: '-26.1,-48.1' };
    const r = resolverLocalEntrega({ cliente, clienteLocal: null, pedidoLocal: foto });
    assert.deepEqual([r.origem, r.texto, r.ponto], ['LOCAL_CLIENTE', 'Rua Antiga, 1, Joinville', '-26.1,-48.1']);
});

test('escolha CADASTRO: vale mesmo com loja ativa e Kit com outro texto; não falta', () => {
    const r = resolverLocalEntrega({
        cliente, clienteLocal: loja, pedidoLocal: { modo: 'CADASTRO' }, pedido, config: LIGADO,
        kitFesta: { modo: 'entrega', enderecoEntrega: 'Rua Kit, 77' },
    });
    assert.deepEqual(r, doCadastro);
});

test('escolha AVULSO: vence a loja e o Kit; ponto só o do próprio avulso', () => {
    const r = resolverLocalEntrega({
        cliente, clienteLocal: loja, pedido, config: LIGADO,
        pedidoLocal: { modo: 'avulso', logradouro: 'Rua Y', numero: '9', cidade: 'Blumenau', pontoGps: '-26.9,-49.0' },
        kitFesta: { modo: 'entrega', enderecoEntrega: 'Rua Kit, 77' },
    });
    assert.deepEqual([r.origem, r.texto, r.ponto, r.cidade, r.divergeCadastro], ['PEDIDO', 'Rua Y, 9, Blumenau', '-26.9,-49', 'Blumenau', true]);
    assert.equal('faltaEscolher' in r, false);
    const semPonto = resolverLocalEntrega({ cliente, clienteLocal: loja, pedidoLocal: { modo: 'AVULSO', logradouro: 'Rua Y', pontoGps: '999,999' } });
    assert.deepEqual([semPonto.origem, semPonto.ponto], ['PEDIDO', null]); // sem cidade, mas o cliente tem loja: conta
});

test('retirada vence tudo e nunca falta', () => {
    const r = resolverLocalEntrega({
        cliente, clienteLocal: loja, pedido, config: LIGADO,
        pedidoLocal: { modo: 'AVULSO', logradouro: 'Rua Y', numero: '9' },
        kitFesta: { modo: 'retirada', enderecoEntrega: 'Rua Z, 1' },
    });
    assert.deepEqual(r, { origem: 'RETIRADA', texto: null, endereco: null, ponto: null, cidade: null, divergeCadastro: null });
});

// ── Kit Festa de cliente com loja ──
const kit = (enderecoEntrega, extra = {}) => resolverLocalEntrega({
    cliente, clienteLocal: loja, pedido, config: LIGADO, kitFesta: { modo: 'entrega', enderecoEntrega, ...extra },
});

test('Kit com loja: rua+número+cidade da loja -> LOJA; do cadastro -> CADASTRO; resto -> outro endereço; nunca falta', () => {
    const l = kit('R. Dona Francisca, nº 500, Atiradores, Joinville/SC', { linkLocalizacao: 'https://maps.app.goo.gl/k' });
    assert.deepEqual([l.origem, l.ponto, l.cidade, l.linkLocalizacao], ['LOCAL_CLIENTE', '-26.3045,-48.8487', 'Joinville', 'https://maps.app.goo.gl/k']);
    assert.deepEqual(kit('Rua das Flores, nº 12, Centro'), doCadastro);
    const o = kit('  Rua das Palmeiras, 80, Joinville ');
    assert.deepEqual([o.origem, o.texto, o.ponto, o.cidade, o.divergeCadastro], ['PEDIDO', 'Rua das Palmeiras, 80, Joinville', null, null, true]);
    for (const r of [l, o, kit('Rua das Flores, 12')]) assert.equal('faltaEscolher' in r, false);
    assert.equal('linkLocalizacao' in o, false);
    assert.equal(kit('Rua Dona Francisca, 500').origem, 'PEDIDO'); // sem a cidade não dá para afirmar que é a loja
});

test('Kit com loja: rua homônima em outra cidade não vira cadastro; cidade no NOME da rua não confunde', () => {
    const r = kit('Rua das Flores, 12, Joinville');
    assert.deepEqual([r.origem, r.divergeCadastro], ['PEDIDO', true]);
    const comRuaJoinville = resolverLocalEntrega({
        cliente: { ...cliente, End_Logradouro: 'Rua Joinville' }, clienteLocal: loja,
        kitFesta: { modo: 'entrega', enderecoEntrega: 'Rua Joinville, 12, Centro' },
    });
    assert.equal(comRuaJoinville.origem, 'CADASTRO');
});

test('local ativo com o cadastro sem logradouro: divergeCadastro null', () => {
    const r = resolverLocalEntrega({ cliente: { ...cliente, End_Logradouro: null }, clienteLocal: loja, pedidoLocal: { modo: 'LOJA' } });
    assert.deepEqual([r.origem, r.divergeCadastro], ['LOCAL_CLIENTE', null]);
});

test('estruturado vale mais que enderecoTexto; sem link o retorno não ganha a chave', () => {
    const r = resolverLocalEntrega({ cliente, pedidoLocal: { modo: 'AVULSO', logradouro: 'Rua Y', numero: '9', cidade: 'C', enderecoTexto: 'outro texto' } });
    assert.deepEqual([r.origem, r.texto], ['PEDIDO', 'Rua Y, 9, C']);
    assert.equal('linkLocalizacao' in r, false);
});

// ── Pedido já aberto quando a loja foi cadastrada: destino fica no CADASTRO (texto digitado é só informação) ──
const ANTES = { ...pedido, createdAt: '2026-12-11T00:00:00Z' };   // loja ativada em 12/12, recurso ligado em 10/12
const DEPOIS = { ...pedido, createdAt: '2026-12-15T00:00:00Z' };
const kitFora = { modo: 'entrega', enderecoEntrega: 'Rua das Palmeiras, 80, Joinville' };

test('pedido ANTIGO com texto digitado SEM cidade continua no CADASTRO; criado DEPOIS da loja vira "outro endereço"', () => {
    const pedidoLocal = { modo: 'AVULSO', enderecoTexto: 'Rua Y, 9' };
    const antigo = resolverLocalEntrega({ cliente, clienteLocal: loja, pedidoLocal, pedido: ANTES, config: LIGADO });
    assert.deepEqual(antigo, doCadastro);
    assert.equal(resolverLocalEntrega({ cliente, clienteLocal: loja, pedidoLocal, pedido: DEPOIS, config: LIGADO }).origem, 'PEDIDO');
});

test('pedido ANTIGO: escolha explícita continua valendo (avulso COM cidade, modo LOJA, modo CADASTRO)', () => {
    const r = resolverLocalEntrega({ cliente, clienteLocal: loja, pedido: ANTES, config: LIGADO, pedidoLocal: { modo: 'AVULSO', enderecoTexto: 'Rua XV, 80', cidade: 'Joinville' } });
    assert.equal(r.origem, 'PEDIDO');
    assert.equal(resolverLocalEntrega({ cliente, clienteLocal: loja, pedido: ANTES, config: LIGADO, pedidoLocal: { modo: 'LOJA' } }).origem, 'LOCAL_CLIENTE');
    assert.deepEqual(resolverLocalEntrega({ cliente, clienteLocal: loja, pedido: ANTES, config: LIGADO, pedidoLocal: { modo: 'CADASTRO' } }), doCadastro);
});

test('Kit ANTIGO com texto diferente do cadastro fica no CADASTRO (sem faltaEscolher); Kit criado DEPOIS segue a regra nova', () => {
    const antigo = resolverLocalEntrega({ cliente, clienteLocal: loja, kitFesta: kitFora, pedido: ANTES, config: LIGADO });
    assert.deepEqual(antigo, doCadastro);
    const novo = resolverLocalEntrega({ cliente, clienteLocal: loja, kitFesta: kitFora, pedido: DEPOIS, config: LIGADO });
    assert.equal(novo.origem, 'PEDIDO');
    assert.equal(novo.ponto, null);
    // Kit antigo cujo texto cita a loja também fica no cadastro (não vira a loja sozinho)
    const kitLoja = { modo: 'entrega', enderecoEntrega: 'Rua da Loja, 10, Joinville' };
    const lojaJv = { ...loja, logradouro: 'Rua da Loja', numero: '10', cidade: 'Joinville' };
    assert.equal(resolverLocalEntrega({ cliente, clienteLocal: lojaJv, kitFesta: kitLoja, pedido: DEPOIS, config: LIGADO }).origem, 'LOCAL_CLIENTE');
    assert.equal(resolverLocalEntrega({ cliente, clienteLocal: lojaJv, kitFesta: kitLoja, pedido: ANTES, config: LIGADO }).origem, 'CADASTRO');
});

test('sem dados do pedido (createdAt/pedido ausente) NÃO ativa a regra do pedido antigo (comportamento de antes)', () => {
    const pedidoLocal = { modo: 'AVULSO', enderecoTexto: 'Rua Y, 9' };
    assert.equal(resolverLocalEntrega({ cliente, clienteLocal: loja, pedidoLocal }).origem, 'PEDIDO');
    assert.equal(resolverLocalEntrega({ cliente, clienteLocal: loja, pedidoLocal, pedido: { ...pedido, createdAt: undefined } }).origem, 'PEDIDO');
});

test('"falta escolher" só vale com a data da ligação (ligadoEm válido); sem ela = "não sei" = não falta', () => {
    assert.equal(falta(), true);
    for (const ligadoEm of [undefined, null, '', 'lixo']) {
        assert.equal(falta({ config: { ...LIGADO, ligadoEm } }), false, String(ligadoEm));
    }
    // pedido bem recente, loja bem antiga: mesmo assim sem a data da ligação nada trava
    assert.equal(falta({ pedido: { ...pedido, createdAt: '2027-01-01T00:00:00Z' }, config: { ...LIGADO, ligadoEm: undefined } }), false);
});

test('pedidoAnteriorALoja é exportada (usada pela aprovação da fila)', () => {
    const { pedidoAnteriorALoja } = require('../utils/enderecoEntrega');
    assert.equal(pedidoAnteriorALoja({ pedido: { createdAt: '2026-12-11T00:00:00Z' }, clienteLocal: loja, config: LIGADO }), true);
    assert.equal(pedidoAnteriorALoja({ pedido: { createdAt: '2026-12-13T00:00:00Z' }, clienteLocal: loja, config: LIGADO }), false);
    assert.equal(pedidoAnteriorALoja({ pedido: {}, clienteLocal: loja, config: LIGADO }), null);
});
