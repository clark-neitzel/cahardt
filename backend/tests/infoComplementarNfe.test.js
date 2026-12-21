// Informações complementares (infCpl) da NF-e em LINHAS (dez/2026, pedido do dono): montagem, higiene do texto
// livre, leitura do "Pedido #N" em notas novas (LF / barra+n) e antigas ('#'), e o patch do gerador de reserva.
// Prisma simulado; nada toca banco nem a Focus.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const R = (rel) => path.join(__dirname, '..', rel);
const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const u = require('../utils/infoComplementarNfe');

// ── utilitário ────────────────────────────────────────────────────────────────────────────────────────────
test('higienizarTexto: tira #, CR/LF, barra+n e quebras Unicode; colapsa espaços', () => {
    assert.equal(u.higienizarTexto('Entregar\r\nna porta #2\ndos fundos'), 'Entregar na porta 2 dos fundos');
    assert.equal(u.higienizarTexto('linha1\\nlinha2\\r\\nlinha3'), 'linha1 linha2 linha3');
    assert.equal(u.higienizarTexto('a\u2028b\u2029c\u0085d'), 'a b c d');
    assert.equal(u.higienizarTexto('  ##  '), '');
    assert.equal(u.higienizarTexto(null), '');
    assert.equal(u.higienizarTexto(undefined), '');
});

test('montarInfoComplementar: próprias uma por linha, linha em branco, legais embaixo; vazios somem', () => {
    assert.equal(
        u.montarInfoComplementar({ proprias: ['FANTASIA', 'Pedido #1', null, '', 'Obs: x'], legais: ['LEGAL 1', 'LEGAL 2'] }),
        'FANTASIA\nPedido #1\nObs: x\n\nLEGAL 1\nLEGAL 2',
    );
    assert.equal(u.montarInfoComplementar({ proprias: ['Pedido #1'], legais: [] }), 'Pedido #1', 'sem legais: sem linha em branco no fim (regime normal)');
    assert.equal(u.montarInfoComplementar({ proprias: [], legais: ['LEGAL'] }), 'LEGAL', 'sem próprias: sem linha em branco no começo');
    assert.equal(u.montarInfoComplementar({}), '');
});

test('montarInfoComplementar: nenhuma linha consegue carregar quebra escondida (CR/LF/barra+n); o # de "Pedido #N" é preservado', () => {
    const t = u.montarInfoComplementar({ proprias: ['Pedido #7\\nInjetada', 'outra\r\nlinha'], legais: ['texto\\nlegal'] });
    assert.equal(t, 'Pedido #7 Injetada\noutra linha\n\ntexto legal');
});

test('numeroPedidoDoInfCpl: formato novo (LF e barra+n), antigo (#) e "Referente ao pedido"; ancorado', () => {
    const xmlLF = '<infAdic><infCpl>PADARIA\\nPedido #4772\\nObs: x\\n\\nLEGAL</infCpl></infAdic>'; // como a Focus grava no XML
    const xmlHash = '<infAdic><infCpl>PADARIA#Pedido #4772 - Entregar#PERMITE</infCpl></infAdic>';   // antigo
    const xmlLf2 = '<infAdic><infCpl>PADARIA\\n\\nPedido #4772 - obs longa</infCpl></infAdic>';
    const xmlSemFantasia = '<infAdic><infCpl>Pedido #4772\\nObs: x</infCpl></infAdic>';
    const xmlLFReal = '<infCpl>PADARIA\nPedido #4772\nObs: x</infCpl>';
    const xmlAntigoCA = '<infCpl>Referente ao pedido #99</infCpl>';
    for (const x of [xmlLF, xmlHash, xmlLf2, xmlSemFantasia, xmlLFReal]) assert.equal(u.numeroPedidoDoInfCpl(x), 4772, x);
    assert.equal(u.numeroPedidoDoInfCpl(xmlAntigoCA), 99);
    // "pedido #12" dentro de uma observação NÃO pode vincular a nota ao pedido errado
    assert.equal(u.numeroPedidoDoInfCpl('<infCpl>PADARIA\\nObs: igual ao pedido #12\\nLEGAL</infCpl>'), null);
    assert.equal(u.numeroPedidoDoInfCpl('<infCpl>PADARIA\\nPedido #5\\nObs: igual ao pedido #12</infCpl>'), 5, 'vale o primeiro, o do documento');
    assert.equal(u.numeroPedidoDoInfCpl('<infCpl>nada aqui</infCpl>'), null);
    assert.equal(u.numeroPedidoDoInfCpl(''), null);
    assert.equal(u.numeroPedidoDoInfCpl(null), null);
});

test('quebrasReaisDoInfCpl: barra+n vira quebra real; texto sem barra+n fica igual', () => {
    assert.equal(u.quebrasReaisDoInfCpl('A\\nB\\n\\nC'), 'A\nB\n\nC');
    assert.equal(u.quebrasReaisDoInfCpl('A\\r\\nB'), 'A\nB');
    assert.equal(u.quebrasReaisDoInfCpl('Pedido #4772 - BN#12'), 'Pedido #4772 - BN#12');
    assert.equal(u.quebrasReaisDoInfCpl(null), '');
});

// ── montadores de payload ────────────────────────────────────────────────────────────────────────────────
function carregarEmissao() {
    const fake = makeMockPrisma({
        appConfig: {
            findUnique: async ({ where }) => {
                if (where.key === 'focus_nfe_config') return { value: { aliquotaCreditoSimples: 3.82, ncmPadrao: '19022000', textosLegais: ['DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL.', 'NAO GERA DIREITO A CREDITO FISCAL DE IPI.'] } };
                return null;
            },
        },
    });
    const restaurar = stubModule(R('config/database.js'), fake);
    limparCacheContendo('services/focusNfeEmissaoService.js', 'services/cadastroIeConfigService.js');
    const svc = require(R('services/focusNfeEmissaoService.js'));
    restaurar();
    return svc;
}
const cliBase = { Nome: 'CLIENTE TESTE LTDA', NomeFantasia: 'Padaria Pão # Quente', End_Logradouro: 'Rua A', End_Numero: '10', End_Bairro: 'Centro', End_Cidade: 'Joinville', End_Estado: 'SC', End_CEP: '89200000' };
const prod = { id: 'p1', codigo: '101', nome: 'Produto 1', ncm: '19022000', unidade: 'PT', nfeRevenda: false };
const CLI = {
    cnpj: { ...cliBase, Documento: '11222333000181', fiscal: { inscricaoEstadual: '255372744' } },
    cpf: { ...cliBase, Nome: 'JOAO', NomeFantasia: null, Documento: '12345678909', fiscal: null },
};
const pedido = (cliente, extra = {}) => ({ id: 'ped1', numero: 4772, observacoes: null, cliente, itens: [{ id: 'i1', produtoId: 'p1', quantidade: 2, valor: 10, produto: prod }], tipoPagamento: 'DINHEIRO', qtdParcelas: 1, intervaloDias: 0, dataVenda: new Date('2026-12-20T15:00:00Z'), ...extra });
async function comRelogio(iso, fn) { const real = Date.now; Date.now = () => Date.parse(iso); try { return await fn(); } finally { Date.now = real; } }

test('VENDA Simples CNPJ: fantasia, Pedido e Obs em linhas próprias; crédito + textos legais embaixo, após linha em branco', async () => {
    const svc = carregarEmissao();
    const n = await comRelogio('2026-12-15T15:00:00Z', () => svc.montarNotaVenda(pedido(CLI.cnpj, { observacoes: 'Entregar\r\nna porta # dos fundos', nomeCondicaoPagamento: 'Vendedor responsável' })));
    const linhas = n.informacoes_adicionais_contribuinte.split('\n');
    assert.deepEqual(linhas.slice(0, 4), ['PADARIA PÃO QUENTE', 'Pedido #4772', 'Obs: Entregar na porta dos fundos', 'Cobrança: Vendedor responsável']);
    assert.equal(linhas[4], '', 'linha em branco antes dos textos legais');
    assert.match(linhas[5], /^PERMITE O APROVEITAMENTO DO CREDITO DE ICMS NO VALOR DE R\$ 0,76, CORRESPONDENTE A ALIQUOTA DE 3,82%/);
    assert.deepEqual(linhas.slice(6), ['DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL.', 'NAO GERA DIREITO A CREDITO FISCAL DE IPI.']);
    assert.ok(!/#(?!4772)/.test(n.informacoes_adicionais_contribuinte), 'o único # é o de "Pedido #4772"');
});

test('VENDA sem observação: sem linha "Obs:"; CPF: sem fantasia e sem frase de crédito', async () => {
    const svc = carregarEmissao();
    const n = await comRelogio('2026-12-15T15:00:00Z', () => svc.montarNotaVenda(pedido(CLI.cpf)));
    assert.equal(n.informacoes_adicionais_contribuinte, 'Pedido #4772\n\nDOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL.\nNAO GERA DIREITO A CREDITO FISCAL DE IPI.');
});

test('VENDA regime normal (2027): só as linhas do documento, sem linha em branco nem legais', async () => {
    const svc = carregarEmissao();
    const n = await comRelogio('2027-01-05T15:00:00Z', () => svc.montarNotaVenda(pedido(CLI.cnpj, { observacoes: 'Ligar antes', dataVenda: new Date('2027-01-05T15:00:00Z') })));
    assert.equal(n.informacoes_adicionais_contribuinte, 'PADARIA PÃO QUENTE\nPedido #4772\nObs: Ligar antes');
});

test('BONIFICAÇÃO: fantasia, BN#N, Obs e a frase da bonificação em linhas; textos legais embaixo', async () => {
    const svc = carregarEmissao();
    const n = await comRelogio('2026-12-15T15:00:00Z', () => svc.montarNotaBonificacao(pedido(CLI.cnpj, { bonificacao: true, observacoes: 'Lançamento' })));
    assert.equal(n.informacoes_adicionais_contribuinte, [
        'PADARIA PÃO QUENTE', 'Bonificação BN#4772', 'Obs: Lançamento',
        'MERCADORIA ENTREGUE EM BONIFICACAO - SEM COBRANCA AO DESTINATARIO.', '',
        'DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL.', 'NAO GERA DIREITO A CREDITO FISCAL DE IPI.',
    ].join('\n'));
});

test('observação gigante (4.500 caracteres) continua montando; só o texto do cliente cresce', async () => {
    const svc = carregarEmissao();
    const obs = 'x'.repeat(4500);
    const n = await comRelogio('2026-12-15T15:00:00Z', () => svc.montarNotaVenda(pedido(CLI.cnpj, { observacoes: obs })));
    assert.ok(n.informacoes_adicionais_contribuinte.includes(`Obs: ${obs}`));
});

// ── patch do gerador próprio de reserva (backend/patches) ────────────────────────────────────────────────────
test('patch do node-pdf-nfe: quebra em barra+n e em # não seguido de dígito; Pedido #N / BN#12 / DEV#3 inteiros', () => {
    const patch = fs.readFileSync(R('patches/@alexssmusica+node-pdf-nfe+1.2.21.patch'), 'utf8');
    const m = patch.match(/^\+\s+\.replace\((\/[^\n]*\/g), '\\n'\)\s*$/m);
    assert.ok(m, 'linha do replace de quebra encontrada no patch');
    // eslint-disable-next-line no-eval
    const re = eval(m[1]);
    const quebra = (t) => t.replace(re, '\n');
    assert.equal(quebra('A\\nPedido #4772\\nB'), 'A\nPedido #4772\nB');
    assert.equal(quebra('A#Pedido #4772#B'), 'A\nPedido #4772\nB', 'nota antiga com # continua quebrando');
    assert.equal(quebra('Bonificação BN#12 - Devolução DEV#3'), 'Bonificação BN#12 - Devolução DEV#3');
});
