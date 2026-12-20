// validarReformaConfig (PUT /api/config-notas/reforma-aliquotas): ICMS nunca zero por engano e números só em decimal simples.
const test = require('node:test');
const assert = require('node:assert/strict');
const trib = require('../services/nfeTributacaoService');

const atual = trib.sanearReformaConfig(null);
const v = (b) => trib.validarReformaConfig(b, atual);

test('limites expostos: ICMS tem mínimo 1 (a tela lê isto em GET .../reforma-aliquotas → limites)', () => {
    assert.equal(trib.LIMITES_REFORMA.icmsContribuinte.min, 1);
    assert.equal(trib.LIMITES_REFORMA.icmsConsumidorFinal.min, 1);
    assert.equal(trib.LIMITES_REFORMA.cbs.min, 0);
});

test('ICMS 0 (número, texto ou vírgula) é recusado com a faixa na mensagem; 1 passa', () => {
    for (const campo of ['icmsContribuinte', 'icmsConsumidorFinal']) {
        for (const zero of [0, '0', '0,0', '0.00']) {
            const r = v({ [campo]: zero });
            assert.equal(r.ok, false, `${campo}=${JSON.stringify(zero)}`);
            assert.match(r.erros[0].mensagem, /entre 1 e 30/);
        }
        assert.equal(v({ [campo]: 1 }).valor[campo], 1);
    }
});

test('notação científica, hexadecimal e formatos esquisitos são recusados em TODOS os numéricos', () => {
    for (const campo of Object.keys(trib.LIMITES_REFORMA)) {
        for (const torto of ['1e1', '0x10', '1e-1', '.5', '+12', '1_0', 'Infinity', 1e21]) {
            const r = v({ [campo]: torto });
            assert.equal(r.ok, false, `${campo}=${JSON.stringify(torto)}`);
            assert.match(r.erros[0].mensagem, /informe um número/);
        }
    }
});

test('decimais normais continuam valendo (12, "10,4", "10.4", " 17 ", 4.2); CBS pode ser 0', () => {
    assert.equal(v({ icmsContribuinte: 12 }).valor.icmsContribuinte, 12);
    assert.equal(v({ cbs: '10,4' }).valor.cbs, 10.4);
    assert.equal(v({ cbs: '10.4' }).valor.cbs, 10.4);
    assert.equal(v({ icmsConsumidorFinal: ' 17 ' }).valor.icmsConsumidorFinal, 17);
    assert.equal(v({ reducao: 4.2 }).valor.reducao, 4.2);
    assert.equal(v({ cbs: 0 }).valor.cbs, 0);
});

test('leitura tolerante: ICMS 0 já gravado cai no padrão (nunca emite sem ICMS); CBS 0 continua 0', () => {
    const s = trib.sanearReformaConfig({ icmsContribuinte: 0, icmsConsumidorFinal: '0', cbs: 0 });
    assert.equal(s.icmsContribuinte, trib.REFORMA_PADRAO.icmsContribuinte);
    assert.equal(s.icmsConsumidorFinal, trib.REFORMA_PADRAO.icmsConsumidorFinal);
    assert.equal(s.cbs, 0);
});
