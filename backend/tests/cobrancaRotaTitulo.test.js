// Cobrança em Rota — regra única "pode cobrar este título?" (services/tituloCobravelService.js).
// Uma prova por linha da tabela de precedência, mais o caso real do pedido #1335.
// Função PURA: sem banco e sem rede.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-cobranca-rota-0123456789';

const { avaliarTitulo } = require('../services/tituloCobravelService');

const HOJE = '2026-11-30';

// Cenário base: pedido faturado, entregue, boleto vencido, nada recebido → LIVRE
function cenario({ parcela = {}, conta = {}, pedido = {}, semPedido = false, ...extra } = {}) {
    const p = {
        id: 'p1', numeroParcela: 1, status: 'PENDENTE', valor: 300, valorPago: null, valorDescontoTotal: 0,
        dataVencimento: new Date('2026-11-10T12:00:00Z'),
        pagamentos: [], cobrancasRota: [], cobrancasAsaas: [],
        ...parcela,
    };
    const ped = semPedido ? null : {
        numero: 100, especial: false, bonificacao: false, cancelado: false, statusEnvio: 'RECEBIDO',
        situacaoCA: null, statusEntrega: 'ENTREGUE', dataEntrega: new Date('2026-11-03T12:00:00Z'),
        nomeCondicaoPagamento: '7 dias - Boleto', pagamentosReais: [], cobrancasAsaas: [],
        ...pedido,
    };
    return { parcela: p, conta: { id: 'c1', status: 'ABERTO', parcelas: [p], pedido: ped, ...conta }, hojeSP: HOJE, ...extra };
}

const avaliar = (opcoes) => avaliarTitulo(cenario(opcoes));
const confere = (r, situacao, codigo) => assert.deepEqual([r.situacao, r.codigo], [situacao, codigo]);
const codigosDeAviso = (r) => r.avisos.map((a) => a.codigo);

const informado = (valor, forma = 'À vista - Pix') => ({ valorRecebido: valor, formaPagamento: forma, confirmado: false, estornado: false });
const apontado = (valor, forma) => ({ valor, formaPagamentoNome: forma, createdAt: new Date('2026-11-29T15:00:00Z') });
const cobrancaRota = (status, responsavelId = 'outro', id = 'cob1', numero = 7) =>
    ({ id, status, embarque: responsavelId === null ? null : { numero, responsavelId } });

test('base: título vencido de pedido entregue é LIVRE', () => {
    const r = avaliar();
    confere(r, 'LIVRE', null);
    assert.equal(r.saldoAberto, 300);
    assert.equal(r.saldoCobravel, 300);
    assert.equal(r.cobrancaAtiva, null);
});

test('linha 1: parcela paga/cancelada ou conta fechada → OCULTO', () => {
    confere(avaliar({ parcela: { status: 'PAGO', valorPago: 300 } }), 'OCULTO', 'TITULO_PAGO');
    confere(avaliar({ parcela: { status: 'CANCELADO' } }), 'OCULTO', 'TITULO_CANCELADO');
    confere(avaliar({ conta: { status: 'QUITADO' } }), 'OCULTO', 'TITULO_PAGO');
    confere(avaliar({ conta: { status: 'CANCELADO' } }), 'OCULTO', 'TITULO_CANCELADO');
});

test('linha 2: pedido cancelado, excluído ou bonificação → OCULTO', () => {
    confere(avaliar({ pedido: { cancelado: true } }), 'OCULTO', 'PEDIDO_CANCELADO');
    confere(avaliar({ pedido: { situacaoCA: 'CANCELADO' } }), 'OCULTO', 'PEDIDO_CANCELADO');
    confere(avaliar({ pedido: { statusEnvio: 'EXCLUIDO' } }), 'OCULTO', 'PEDIDO_EXCLUIDO');
    confere(avaliar({ pedido: { situacaoCA: 'EXCLUIDO' } }), 'OCULTO', 'PEDIDO_EXCLUIDO');
    confere(avaliar({ pedido: { bonificacao: true } }), 'OCULTO', 'BONIFICACAO');
});

test('linha 2: situacaoCA nulo ou conta sem pedido NÃO são tratados como cancelados', () => {
    confere(avaliar({ pedido: { situacaoCA: null } }), 'LIVRE', null);
    confere(avaliar({ semPedido: true }), 'LIVRE', null);
});

test('linha 3: saldo de até R$ 1 → OCULTO', () => {
    confere(avaliar({ parcela: { status: 'PARCIAL', valorPago: 299 } }), 'OCULTO', 'SEM_SALDO');
    confere(avaliar({ parcela: { status: 'PARCIAL', valorPago: 298.99 } }), 'LIVRE', null);
});

test('linha 4: funcionário e especial não entregue → OCULTO', () => {
    confere(avaliar({ pedido: { nomeCondicaoPagamento: 'À vista - Funcionário' } }), 'OCULTO', 'FUNCIONARIO');
    confere(avaliar({ pedido: { especial: true, statusEntrega: 'PENDENTE' } }), 'OCULTO', 'ESPECIAL_NAO_ENTREGUE');
});

test('linha 5: tudo já informado no Caixa → TRAVADO AGUARDANDO_BANCO', () => {
    const r = avaliar({ parcela: { pagamentos: [informado(300)] } });
    confere(r, 'TRAVADO', 'AGUARDANDO_BANCO');
    assert.equal(r.valorInformado, 300);
    assert.equal(r.saldoCobravel, 0);
    // falta só R$ 1: ainda é "tudo informado"
    confere(avaliar({ parcela: { pagamentos: [informado(299)] } }), 'TRAVADO', 'AGUARDANDO_BANCO');
});

test('linha 5 vem antes da 6: Pix processado no Caixa aparece travado, não some', () => {
    const r = avaliar({
        parcela: { pagamentos: [informado(300)] },
        pedido: { pagamentosReais: [apontado(300, 'À vista - Pix')] },
    });
    confere(r, 'TRAVADO', 'AGUARDANDO_BANCO');
});

test('linha 5: linha estornada ou confirmada não conta como informado', () => {
    const r = avaliar({ parcela: { pagamentos: [
        { ...informado(300), estornado: true },
        { ...informado(300), confirmado: true },
    ] } });
    confere(r, 'LIVRE', null);
    assert.equal(r.valorInformado, 0);
});

test('linha 6: apontado na entrega e sem conferência (em espera ou a confirmar) → OCULTO', () => {
    // em espera: entregue ontem
    confere(avaliar({ pedido: { dataEntrega: new Date('2026-11-29T12:00:00Z'), pagamentosReais: [apontado(300, 'À vista - Dinheiro')] } }),
        'OCULTO', 'AGUARDANDO_CAIXA');
    // a confirmar: passou do prazo e a parcela está vencida
    confere(avaliar({ pedido: { pagamentosReais: [apontado(300, 'À vista - Dinheiro')] } }), 'OCULTO', 'AGUARDANDO_CAIXA');
});

test('linha 7: pago no Asaas sem baixa no app → TRAVADO PAGO_ASAAS', () => {
    confere(avaliar({ parcela: { cobrancasAsaas: [{ tipo: 'BOLETO', status: 'RECEBIDO', baixaAppOk: false }] } }),
        'TRAVADO', 'PAGO_ASAAS');
    confere(avaliar({ parcela: { cobrancasAsaas: [{ tipo: 'BOLETO', status: 'RECEBIDO', baixaAppOk: true }] } }),
        'LIVRE', null);
});

test('entrega DEVOLVIDO é aviso, não trava', () => {
    const r = avaliar({ pedido: { statusEntrega: 'DEVOLVIDO' } });
    confere(r, 'LIVRE', null);
    assert.deepEqual(codigosDeAviso(r), ['DEVOLVIDO_NA_ENTREGA']);
});

test('linha 9: já cobrado na rua → TRAVADO JA_COBRADA nos dois contextos', () => {
    for (const contexto of ['INSERIR', 'COBRAR']) {
        const r = avaliar({ parcela: { cobrancasRota: [cobrancaRota('COBRADA', 'eu')] }, contexto, usuarioId: 'eu', admin: true });
        confere(r, 'TRAVADO', 'JA_COBRADA');
        assert.equal(r.cobrancaAtiva.status, 'COBRADA');
    }
});

test('linha 10: INSERIR trava com qualquer cobrança PENDENTE (inclusive admin)', () => {
    const r = avaliar({ parcela: { cobrancasRota: [cobrancaRota('PENDENTE', 'eu')] }, contexto: 'INSERIR', usuarioId: 'eu', admin: true });
    confere(r, 'TRAVADO', 'EM_CARGA');
    assert.equal(r.cobrancaAtiva.embarqueNumero, 7);
});

test('linha 10: sem contexto informado vale o mais restritivo (INSERIR)', () => {
    confere(avaliar({ parcela: { cobrancasRota: [cobrancaRota('PENDENTE', 'eu')] }, usuarioId: 'eu' }), 'TRAVADO', 'EM_CARGA');
});

test('linha 10: COBRAR trava só carga de outro motorista, e admin passa', () => {
    const parcela = { cobrancasRota: [cobrancaRota('PENDENTE', 'outro')] };
    confere(avaliar({ parcela, contexto: 'COBRAR', usuarioId: 'eu' }), 'TRAVADO', 'EM_CARGA');
    confere(avaliar({ parcela, contexto: 'COBRAR', usuarioId: 'eu', admin: true }), 'LIVRE', null);
    const minha = avaliar({ parcela: { cobrancasRota: [cobrancaRota('PENDENTE', 'eu')] }, contexto: 'COBRAR', usuarioId: 'eu' });
    confere(minha, 'LIVRE', null);
    assert.equal(minha.cobrancaAtiva.id, 'cob1');
});

test('linha 10: cobrança PENDENTE sem carga não é "de outro motorista"', () => {
    confere(avaliar({ parcela: { cobrancasRota: [cobrancaRota('PENDENTE', null)] }, contexto: 'COBRAR', usuarioId: 'eu' }), 'LIVRE', null);
});

test('a própria cobrança é ignorada; NAO_COBRADA e BAIXADA não travam', () => {
    confere(avaliar({
        parcela: { cobrancasRota: [cobrancaRota('PENDENTE', 'outro')] }, contexto: 'INSERIR', ignorarCobrancaId: 'cob1',
    }), 'LIVRE', null);
    confere(avaliar({ parcela: { cobrancasRota: [cobrancaRota('NAO_COBRADA'), cobrancaRota('BAIXADA', 'outro', 'cob2')] } }), 'LIVRE', null);
});

test('aviso NAO_ENTREGUE: pedido faturado ainda não entregue continua LIVRE', () => {
    const r = avaliar({ pedido: { statusEntrega: 'PENDENTE', dataEntrega: null }, parcela: { dataVencimento: new Date('2026-12-08T12:00:00Z') } });
    confere(r, 'LIVRE', null);
    assert.deepEqual(r.avisos, [{ codigo: 'NAO_ENTREGUE', texto: 'Ainda não entregue' }]);
});

test('aviso PARCIALMENTE_INFORMADO: cobra só o resto', () => {
    const r = avaliar({ parcela: { pagamentos: [informado(100)] } });
    confere(r, 'LIVRE', null);
    assert.equal(r.valorInformado, 100);
    assert.equal(r.saldoCobravel, 200);
    assert.deepEqual(codigosDeAviso(r), ['PARCIALMENTE_INFORMADO']);
});

test('aviso BOLETO_ATIVO: boleto da parcela ou do pedido, pendente ou expirado', () => {
    for (const status of ['PENDENTE', 'EXPIRADO']) {
        assert.deepEqual(codigosDeAviso(avaliar({ parcela: { cobrancasAsaas: [{ tipo: 'BOLETO', status }] } })), ['BOLETO_ATIVO']);
    }
    assert.deepEqual(codigosDeAviso(avaliar({ pedido: { cobrancasAsaas: [{ tipo: 'BOLETO', status: 'PENDENTE' }] } })), ['BOLETO_ATIVO']);
    assert.deepEqual(codigosDeAviso(avaliar({ parcela: { cobrancasAsaas: [{ tipo: 'BOLETO', status: 'CANCELADO' }] } })), []);
    assert.deepEqual(codigosDeAviso(avaliar({ parcela: { cobrancasAsaas: [{ tipo: 'PIX', status: 'PENDENTE' }] } })), []);
});

test('caso real #1335: entregue, "7 dias - Boleto" apontado, boleto Asaas EXPIRADO → LIVRE com aviso', () => {
    const r = avaliarTitulo(cenario({
        parcela: {
            valor: 410.88, dataVencimento: new Date('2026-06-10T12:00:00Z'),
            cobrancasAsaas: [{ tipo: 'BOLETO', status: 'EXPIRADO', baixaAppOk: false }],
        },
        pedido: {
            numero: 1335, dataEntrega: new Date('2026-06-03T12:00:00Z'),
            pagamentosReais: [apontado(410.88, '7 dias - Boleto')],
        },
        contexto: 'COBRAR', usuarioId: 'motorista',
    }));
    confere(r, 'LIVRE', null);
    assert.equal(r.saldoCobravel, 410.88);
    assert.deepEqual(codigosDeAviso(r), ['BOLETO_ATIVO']);
});
