// A anotação interna "[Fulano se responsabiliza ... em atraso]" que o servidor grava em
// Pedido.observacoes NUNCA pode chegar ao cliente (WhatsApp, recibo, NF-e).
// Dentro da empresa a linha continua gravada e visível — aqui só se testa a saída ao cliente.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const { obsParaCliente, tirarLinhasInternasDoFim } = require('../utils/obsInterna');
const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');

const LINHA_VENDA = '[Clarkson Neitzel se responsabiliza pela venda — cliente com R$ 170,00 em atraso]';
const LINHA_APROVACAO = '[Maria se responsabiliza pela aprovação — cliente com R$ 1.250,90 em atraso]';
const LINHA_AVISTA = '[João responsável — venda à vista para cliente com R$ 80,00 em atraso]';

test('obsParaCliente: obs só com a linha interna vira vazio', () => {
    assert.equal(obsParaCliente(LINHA_VENDA), '');
    assert.equal(obsParaCliente(`\n${LINHA_VENDA}`), '');
    assert.equal(obsParaCliente(`\n${LINHA_VENDA}\n${LINHA_AVISTA}`), '');
});

test('obsParaCliente: texto + linha interna (exemplo do print) fica só o texto', () => {
    assert.equal(obsParaCliente(`ENCAIXE DE ENTREGA\n${LINHA_VENDA}`), 'ENCAIXE DE ENTREGA');
});

test('obsParaCliente: linha no meio do texto', () => {
    assert.equal(obsParaCliente(`Entregar cedo\n${LINHA_VENDA}\nPortão azul`), 'Entregar cedo\nPortão azul');
});

test('obsParaCliente: duas linhas internas (venda + aprovação), e as 3 variantes', () => {
    assert.equal(obsParaCliente(`Obs\n${LINHA_VENDA}\n${LINHA_APROVACAO}`), 'Obs');
    assert.equal(obsParaCliente(`Obs\n${LINHA_APROVACAO}`), 'Obs');
    assert.equal(obsParaCliente(`Obs\n${LINHA_AVISTA}`), 'Obs');
});

test('obsParaCliente: linha colada no texto (sem quebra) tira só a anotação', () => {
    assert.equal(obsParaCliente(`ENCAIXE ${LINHA_VENDA}`), 'ENCAIXE');
});

test('obsParaCliente: null / undefined / vazio', () => {
    assert.equal(obsParaCliente(null), '');
    assert.equal(obsParaCliente(undefined), '');
    assert.equal(obsParaCliente(''), '');
});

test('obsParaCliente: obs comum com colchetes (que NÃO é a linha interna) fica intacta', () => {
    assert.equal(obsParaCliente('Entregar [portão 2] antes das 8h'), 'Entregar [portão 2] antes das 8h');
    assert.equal(obsParaCliente('[URGENTE] cliente em atraso na entrega'), '[URGENTE] cliente em atraso na entrega');
    assert.equal(obsParaCliente('Linha 1\n\nLinha 3 [ok]'), 'Linha 1\n\nLinha 3 [ok]');
});

test('o reenvio (pedidoReenvioService) continua reconhecendo a linha só no fim — mesma fonte de padrão', () => {
    const rodar = (obs) => {
        const restaurar = stubModule(path.join(__dirname, '../config/database.js'), makeMockPrisma());
        limparCacheContendo('pedidoReenvioService');
        const svc = require('../services/pedidoReenvioService');
        restaurar();
        return svc;
    };
    const svc = rodar();
    if (svc.observacaoComparavel) {
        assert.equal(svc.observacaoComparavel(`ENCAIXE\n${LINHA_VENDA}`), 'ENCAIXE');
        assert.equal(svc.observacaoComparavel(LINHA_APROVACAO), '');
    }
});

test('obsParaCliente: nome com colchetes ("João [Gerente]") e valor R$ 1.170,00', () => {
    const l = '[João [Gerente] se responsabiliza pela venda — cliente com R$ 1.170,00 em atraso]';
    assert.equal(obsParaCliente(`x\n${l}`), 'x');
    assert.equal(obsParaCliente(l), '');
    assert.equal(obsParaCliente(`ENCAIXE ${l}`), 'ENCAIXE');
    assert.equal(obsParaCliente('[portão 2] deixar lá [Gerente] se responsabiliza pelo portão'), '[portão 2] deixar lá [Gerente] se responsabiliza pelo portão');
    // colchete do vendedor antes da anotação não é engolido
    assert.equal(obsParaCliente(`[portão 2] entregar. ${LINHA_VENDA}`), '[portão 2] entregar.');
});

test('obsParaCliente: CRLF', () => {
    assert.equal(obsParaCliente(`ENCAIXE\r\n${LINHA_VENDA}`), 'ENCAIXE');
    assert.equal(obsParaCliente(`a\r\n${LINHA_VENDA}\r\nb`), 'a\r\nb');
    assert.equal(obsParaCliente(`${LINHA_VENDA}\r\n`), '');
});

test('obsParaCliente: no máximo uma linha em branco onde a anotação saiu; texto sem anotação volta idêntico', () => {
    assert.equal(obsParaCliente(`a\n\n${LINHA_VENDA}\n\nb`), 'a\n\nb');
    assert.equal(obsParaCliente(`a\n${LINHA_VENDA}\n\nb`), 'a\n\nb');
    // sem anotação: byte a byte (espaços, linhas em branco, tudo)
    for (const t of ['  a\n\n\nb  \n', 'x [y] z', '\n\n', ' ', 'linha em atraso] solta', 'a\r\n\r\nb']) {
        assert.equal(obsParaCliente(t), t);
    }
});

test('obsParaCliente: tempo linear (entrada hostil não trava)', () => {
    const casos = [
        '[' + 'se responsabiliza '.repeat(20000),
        '[' + 'se responsabiliza '.repeat(20000) + 'em atraso]',
        '['.repeat(50000) + 'se responsabiliza em atraso]',
        ('[a] se responsabiliza ').repeat(20000),
        (`${LINHA_VENDA}\n`).repeat(5000),
    ];
    for (const c of casos) {
        const t0 = process.hrtime.bigint();
        obsParaCliente(c);
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        console.log(`  hostil (${c.length} chars): ${ms.toFixed(1)} ms`);
        assert.ok(ms < 200, `demorou ${ms} ms`);
    }
    const t0 = process.hrtime.bigint();
    obsParaCliente('[' + 'se responsabiliza '.repeat(20000));
    assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 50);
});

test('tirarLinhasInternasDoFim: só do fim; nome com colchetes; mantém o resto', () => {
    assert.equal(tirarLinhasInternasDoFim(`ENCAIXE\n${LINHA_VENDA}\n${LINHA_AVISTA}`), 'ENCAIXE');
    assert.equal(tirarLinhasInternasDoFim(LINHA_APROVACAO), '');
    assert.equal(tirarLinhasInternasDoFim('x\n[João [Gerente] se responsabiliza pela venda — cliente com R$ 1.170,00 em atraso]'), 'x');
    assert.equal(tirarLinhasInternasDoFim(`${LINHA_VENDA}\nresto`), `${LINHA_VENDA}\nresto`);
});

test('WhatsApp ao cliente: confirmação do pedido NÃO leva a linha interna, leva o resto da Obs', () => {
    const restaurar = stubModule(path.join(__dirname, '../config/database.js'), makeMockPrisma());
    limparCacheContendo('webhookService', 'botWhatsappService');
    const wh = require('../services/webhookService');
    restaurar();

    const pedido = {
        numero: 4821, createdAt: new Date('2026-12-01T15:00:00Z'), dataVenda: new Date('2026-12-02T12:00:00Z'),
        cliente: { NomeFantasia: 'Padaria Pão Quente', Nome: 'PADARIA PAO QUENTE LTDA' },
        nomeCondicaoPagamento: 'Boleto 7 dias', valorFrete: 0,
        itens: [{ quantidade: 10, valor: 12.5, produto: { nome: 'Coxinha' } }],
        observacoes: `ENCAIXE DE ENTREGA\n${LINHA_VENDA}`,
    };
    const msg = wh.montarMensagemPedido(pedido);
    console.log('--- mensagem ao cliente (pedido) ---\n' + msg);
    assert.match(msg, /📝 \*Obs:\* ENCAIXE DE ENTREGA/);
    assert.doesNotMatch(msg, /se responsabiliza/);
    assert.doesNotMatch(msg, /em atraso/);
    assert.doesNotMatch(msg, /170,00/);

    // Obs só com a linha interna → bloco "Obs" some inteiro
    const msg2 = wh.montarMensagemPedido({ ...pedido, observacoes: `\n${LINHA_VENDA}` });
    assert.doesNotMatch(msg2, /Obs/);
    assert.doesNotMatch(msg2, /em atraso/);

    // Delivery ao CLIENTE (etapas com resumo) também
    for (const etapa of ['PEDIDO', 'PRODUCAO']) {
        const d = wh.montarMensagemDeliveryCliente(pedido, etapa).texto;
        assert.match(d, /ENCAIXE DE ENTREGA/);
        assert.doesNotMatch(d, /se responsabiliza|em atraso/);
    }

    // Resumo INTERNO do delivery (equipe) continua mostrando a linha
    const interno = wh.montarPartesDeliveryInterno(pedido, 'Em Produção', '4821', 'Padaria').rodape;
    assert.match(interno, /se responsabiliza pela venda/);
});
