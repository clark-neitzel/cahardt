// DESFECHO de execução 2xx (lote que fez só parte não é "Feito"): regra genérica e teste-tabela com as respostas REAIS das rotas de lote.
const test = require('node:test');
const assert = require('node:assert/strict');
const { desfechoDe } = require('../config/agenteDesfecho');
const { montarAviso } = require('../services/chatLukeStatusService');

const itens = (n, extra = {}) => Array.from({ length: n }, (_, i) => ({ id: `x${i}`, ...extra }));

const TABELA = [
    // [rota, resposta real, desfecho esperado]
    ['despesas-lote: 17 pedidos, 16 lançados', { message: 'm', criadas: 16, totalValor: 1, falhas: itens(1, { descricao: 'POSTO', erro: 'e' }) }, { tipo: 'PARCIAL', feitos: 16, falhas: 1 }],
    ['despesas-lote: lançamentos apagados (0 criadas)', { message: 'm', criadas: 0, totalValor: 0, falhas: itens(3) }, { tipo: 'NADA', feitos: 0, falhas: 3 }],
    ['despesas-lote: tudo certo', { message: 'm', criadas: 17, totalValor: 5, falhas: [] }, { tipo: 'TOTAL', feitos: 17 }],
    ['contas-pagar baixar-lote: parte ignorada (motivo desconhecido = conservador)', { message: 'm', baixadas: 5, ignoradas: itens(2, { motivo: 'outro' }) }, { tipo: 'PARCIAL', feitos: 5, falhas: 2 }],
    ['contas-pagar baixar-lote: nenhuma baixada (sem motivo = conservador)', { message: 'm', baixadas: 0, ignoradas: itens(2) }, { tipo: 'NADA', feitos: 0, falhas: 2 }],
    ['contas-pagar baixar-lote: tudo certo', { message: 'm', baixadas: 3, ignoradas: [] }, { tipo: 'TOTAL', feitos: 3 }],
    ['contas-receber baixa-lote: parte ignorada', { message: 'm', totalBaixadas: 4, totalIgnoradas: 1 }, { tipo: 'PARCIAL', feitos: 4, falhas: 1 }],
    ['contas-receber baixa-lote: tudo certo', { message: 'm', totalBaixadas: 4, totalIgnoradas: 0 }, { tipo: 'TOTAL', feitos: 4 }],
    ['conciliar-auto: nada casou (nada para casar sozinho não é falha)', { conciliados: 0, restantes: 5 }, { tipo: 'TOTAL', feitos: 0, restantes: 5 }],
    ['conciliar-auto: parte casou (restantes é normal)', { conciliados: 3, restantes: 2 }, { tipo: 'TOTAL', feitos: 3, restantes: 2 }],
    ['conciliar-auto: com erro de verdade', { conciliados: 3, restantes: 2, erros: itens(1) }, { tipo: 'PARCIAL', feitos: 3, falhas: 1, restantes: 2 }],
    ['conciliar-auto: só erros', { conciliados: 0, restantes: 2, erros: itens(2) }, { tipo: 'NADA', feitos: 0, falhas: 2, restantes: 2 }],
    ['conciliar-auto: tudo casou', { conciliados: 3, restantes: 0 }, { tipo: 'TOTAL', feitos: 3, restantes: 0 }],
    ['conciliar-auto: nada a fazer', { conciliados: 0, restantes: 0 }, { tipo: 'TOTAL', feitos: 0, restantes: 0 }],
    ['confirmar-identificadas: parte ficou para análise', { message: 'm', confirmadas: 2, comTarifa: 0, naoFecham: itens(1, { venda: 'V', motivo: 'm' }) }, { tipo: 'PARCIAL', feitos: 2, falhas: 1 }],
    ['confirmar-identificadas: tudo confirmado', { message: 'm', confirmadas: 2, comTarifa: 1, naoFecham: [] }, { tipo: 'TOTAL', feitos: 2 }],
    ['caixa cobrancas-rota/baixar: OK + ERRO', { resultados: [{ id: 1, status: 'OK' }, { id: 2, status: 'ERRO', motivo: 'm' }] }, { tipo: 'PARCIAL', feitos: 1, falhas: 1 }],
    ['caixa cobrancas-rota/baixar: tudo ERRO', { resultados: [{ id: 1, status: 'ERRO' }, { id: 2, status: 'ERRO' }] }, { tipo: 'NADA', feitos: 0, falhas: 2 }],
    ['caixa quitar-ca: OK + já quitado', { resultados: [{ status: 'OK' }, { status: 'JA_QUITADO' }] }, { tipo: 'TOTAL', feitos: 2 }],
    ['caixa quitar-ca: sem baixa', { resultados: [{ status: 'SEM_BAIXA' }] }, { tipo: 'NADA', feitos: 0, falhas: 1 }],
    ['conciliar-unificado (operação única)', { message: 'Conciliado!', boletosAsaasCancelados: 0 }, { tipo: 'TOTAL' }],
    ['importar extrato (duplicados não são falha)', { message: 'm', novos: 0, duplicados: 5, atualizados: 0 }, { tipo: 'TOTAL' }],
    ['falhas sem contador de feitos', { falhas: itens(2) }, { tipo: 'PARCIAL', falhas: 2 }],
    ['pcp importar-lote: lista de {sucesso}', [{ sucesso: true, item: { id: 1 } }, { sucesso: false, produtoId: 'p', tipo: 'MP', erro: 'e' }, { sucesso: true, item: { id: 3 } }], { tipo: 'PARCIAL', feitos: 2, falhas: 1 }],
    ['pcp importar-lote: tudo falhou', [{ sucesso: false, erro: 'a' }, { sucesso: false, erro: 'b' }], { tipo: 'NADA', feitos: 0, falhas: 2 }],
    ['pcp importar-lote: tudo certo', [{ sucesso: true, item: {} }, { sucesso: true, item: {} }], { tipo: 'TOTAL', feitos: 2 }],
    ['resultados[] com ok booleano', { resultados: [{ ok: true }, { ok: false }] }, { tipo: 'PARCIAL', feitos: 1, falhas: 1 }],
    ['clientes/lote: {count} > 0', { count: 7 }, { tipo: 'TOTAL', feitos: 7 }],
    ['clientes/lote: {count: 0} (sem falhas não inventa falha)', { count: 0 }, { tipo: 'TOTAL', feitos: 0 }],
    ['baixar-lote: só "já paga"/"sem saldo" ignoradas (idempotente)', { baixadas: 2, ignoradas: [{ parcelaId: 'a', motivo: 'já paga' }, { parcelaId: 'b', motivo: 'sem saldo' }] }, { tipo: 'TOTAL', feitos: 2 }],
    ['baixar-lote: nada baixado porque já estavam pagas', { baixadas: 0, ignoradas: [{ motivo: 'já paga' }, { motivo: 'já paga' }] }, { tipo: 'TOTAL', feitos: 0 }],
    ['baixar-lote: já paga + erro real', { baixadas: 2, ignoradas: [{ motivo: 'já paga' }, { motivo: 'erro ao gravar' }, { motivo: 'não encontrada' }, { motivo: 'cancelada' }] }, { tipo: 'PARCIAL', feitos: 2, falhas: 3 }],
    ['baixar-lote: nenhuma baixada e erro real', { baixadas: 0, ignoradas: [{ motivo: 'erro ao gravar' }] }, { tipo: 'NADA', feitos: 0, falhas: 1 }],
    ['sucesso:false', { sucesso: false }, { tipo: 'NADA', feitos: 0 }],
    ['lista no topo (resultados)', [{ status: 'OK' }, { status: 'ERRO' }], { tipo: 'PARCIAL', feitos: 1, falhas: 1 }],
    ['resposta sem nada reconhecível', { id: 'conta-1', numero: 3 }, { tipo: 'TOTAL' }],
    ['resultado vazio / texto / null', null, { tipo: 'TOTAL' }],
    ['truncado', { truncado: true, bytes: 99999 }, { tipo: 'TOTAL' }],
];

for (const [nome, resposta, esperado] of TABELA) {
    test(`desfecho: ${nome}`, () => assert.deepEqual(desfechoDe(resposta), esperado));
}

test('desfecho: nunca lança, nem com lixo', () => {
    for (const lixo of [undefined, 'texto', 42, [], [null, 1, 'a'], { falhas: 'não é lista', criadas: -1 }, { resultados: 'x' }]) assert.ok(['TOTAL', 'PARCIAL', 'NADA'].includes(desfechoDe(lixo).tipo));
});

const sol = (over) => ({ id: 'sol-1', chave: 'POST /api/conciliacao-bancaria/despesas-lote', status: 'AUTORIZADA', descricao: { titulo: 'Lançar despesas em lote pela conciliação' }, decididoPorId: 'adm', decididoPorNome: 'Clarkson', desfecho: null, repetidoEm: null, ...over });

test('aviso do chat: TOTAL → Feito; PARCIAL → "Feito em parte — N de M"; NADA → "Nada foi feito"; só números em dados.desfecho', () => {
    const t = montarAviso(sol({ desfecho: { tipo: 'TOTAL', feitos: 17 } }), 'AUTORIZADA');
    assert.equal(t.texto, '✔️ Feito: Lançar despesas em lote pela conciliação.'); assert.deepEqual(t.dados.desfecho, { tipo: 'TOTAL', feitos: 17 });
    const p = montarAviso(sol({ desfecho: { tipo: 'PARCIAL', feitos: 16, falhas: 1 } }), 'AUTORIZADA');
    assert.equal(p.texto, '⚠️ Feito em parte: Lançar despesas em lote pela conciliação — 16 de 17. A administração vai conferir o restante.');
    assert.deepEqual(p.dados.desfecho, { tipo: 'PARCIAL', feitos: 16, falhas: 1 }); assert.equal(p.dados.status, 'AUTORIZADA');
    const n = montarAviso(sol({ desfecho: { tipo: 'NADA', feitos: 0, falhas: 3 } }), 'AUTORIZADA');
    assert.equal(n.texto, '⚠️ Nada foi feito: Lançar despesas em lote pela conciliação. A administração vai conferir.');
    // sem N conhecido: sem "N de M"
    assert.equal(montarAviso(sol({ desfecho: { tipo: 'PARCIAL', falhas: 2 } }), 'AUTORIZADA').texto, '⚠️ Feito em parte: Lançar despesas em lote pela conciliação. A administração vai conferir o restante.');
    // pedido sem desfecho gravado (antigo) ou lixo → "Feito"; lixo não vaza para dados
    assert.match(montarAviso(sol({ desfecho: null }), 'AUTORIZADA').texto, /^✔️ Feito:/);
    const lixo = montarAviso(sol({ desfecho: { tipo: 'PARCIAL', feitos: 'POSTO PRIMAVERA', falhas: { nome: 'x' }, extra: 'R$ 9' } }), 'AUTORIZADA');
    assert.ok(!/PRIMAVERA|R\$ 9|nome/.test(JSON.stringify(lixo)));
    assert.equal(montarAviso(sol({ desfecho: { tipo: 'XPTO' } }), 'AUTORIZADA').dados.desfecho, undefined);
    // a chave do aviso continua por solicitação+estado (não por desfecho)
    const { chaveDe } = require('../services/chatLukeStatusService');
    assert.equal(chaveDe(sol(), 'AUTORIZADA'), 'sol:sol-1:AUTORIZADA');
});
