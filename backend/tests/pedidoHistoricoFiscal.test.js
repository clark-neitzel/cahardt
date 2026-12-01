// Histórico do pedido — eventos FISCAIS da NF-e. Testa a parte PURA (`construir`) com notas de mentira:
// nunca toca banco real nem a Focus/SEFAZ.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const R = (rel) => path.join(__dirname, '..', rel);
const svc = require(R('services/pedidoHistoricoService'));
const cat = require(R('config/historicoCatalogo'));

const iso = (s) => new Date(s);
const AGORA = iso('2026-12-01T15:00:00Z');
const ADMIN = { admin: true };
const MSG_RECUSA = 'Rejeicao: Dados de cobranca nao devem ser informados para pagamento a vista';

const nota = (o = {}) => ({
    id: 'nf1', ref: 'nf-p-ped1', ambiente: 'producao', tipo: 'VENDA', status: 'ERRO', numero: null, serie: null, chave: null,
    mensagemSefaz: MSG_RECUSA, caminhoXml: null, criadoEm: iso('2026-12-01T12:00:00.000Z'), atualizadoEm: iso('2026-12-01T12:00:00.400Z'), ...o
});
const dados = ({ notas = [], pedido = {} } = {}) => ({
    pedido: {
        id: 'ped1', numero: 4254, especial: false, bonificacao: false, situacaoCA: 'FATURADO', nfeChave: null, nfeNumero: null,
        nfBonificacao: false, notasFiscaisApp: notas, contaReceber: null, ...pedido
    },
    parcelas: [], cobrancasAsaas: [], lancamentos: [], nomes: {}
});
const hist = (o, perms = ADMIN) => svc.construir(dados(o), perms, AGORA);
const fisc = (h) => h.eventos.filter((e) => e.categoria === 'FISCAL');
const cod = (h) => fisc(h).map((e) => e.codigo);

test('recusada com criadoEm == atualizadoEm: o resultado APARECE, com o motivo e vermelho (caso do pedido #4254)', () => {
    const h = hist({ notas: [nota({ atualizadoEm: iso('2026-12-01T12:00:00.000Z') })] });
    assert.deepEqual(cod(h), ['NFE_ENVIADA', 'NFE_REJEITADA']);
    const rej = fisc(h)[1];
    assert.equal(rej.titulo, 'NF-e recusada pela SEFAZ');
    assert.match(rej.detalhe, /Motivo: Dados de cobranca nao devem ser informados para pagamento a vista\. A nota NÃO foi emitida\./);
    assert.equal(rej.tom, 'vermelho');
    assert.equal(rej.onde.codigo, 'NOTA_FISCAL');
    assert.equal(rej.origemDado, 'DERIVADO');
    assert.equal(rej.dados.mensagemSefaz, MSG_RECUSA, 'texto original preservado em dados');
    assert.equal(h.resumo.situacaoFiscal, 'RECUSADA');
    assert.equal(h.resumo.fiscal.mensagem, 'Dados de cobranca nao devem ser informados para pagamento a vista.');
    const av = h.avisos.map((a) => a.codigo);
    assert.deepEqual(av.sort(), ['FATURADO_SEM_NOTA', 'NFE_RECUSADA_SEM_AUTORIZADA']);
    assert.ok(h.avisos.every((a) => a.tom === 'vermelho'));
    assert.match(h.avisos.find((a) => a.codigo === 'NFE_RECUSADA_SEM_AUTORIZADA').texto, /recusada pela SEFAZ e não há nota autorizada\. Motivo: Dados de cobranca/);
    // enviada vem antes do resultado mesmo no mesmo instante
    assert.equal(h.eventos.findIndex((e) => e.codigo === 'NFE_ENVIADA') < h.eventos.findIndex((e) => e.codigo === 'NFE_REJEITADA'), true);
});

test('autorizada: número, série, chave, DANFE e XML internos; selo AUTORIZADA; sem avisos', () => {
    const chave = '3'.repeat(44);
    const h = hist({ notas: [nota({ status: 'AUTORIZADO', numero: 1234, serie: 1, chave, mensagemSefaz: 'Autorizado o uso da NF-e', atualizadoEm: iso('2026-12-01T12:00:09Z') })] });
    assert.deepEqual(cod(h), ['NFE_ENVIADA', 'NFE_AUTORIZADA']);
    const a = fisc(h)[1];
    assert.equal(a.titulo, 'NF-e nº 1234 autorizada');
    assert.equal(a.tom, 'ouro');
    assert.deepEqual(a.documentos.map((d) => [d.tipo, d.url, d.interno]), [
        ['NFE_PDF', '/api/notas-fiscais/nf1/danfe', true], ['NFE_XML', '/api/notas-fiscais/nf1/xml', true]]);
    assert.equal(a.dados.chave, chave);
    assert.deepEqual(h.resumo.fiscal, { numero: 1234, chave, mensagem: null, status: 'AUTORIZADO', origem: 'APP' });
    assert.equal(h.resumo.situacaoFiscal, 'AUTORIZADA');
    assert.deepEqual(h.avisos, []);
});

test('documentos da nota obedecem a permissão da rota (sem permissão = lista vazia, sem erro)', () => {
    const n = nota({ status: 'AUTORIZADO', numero: 7, atualizadoEm: iso('2026-12-01T12:00:09Z') });
    const sem = fisc(hist({ notas: [n] }, {})).find((e) => e.codigo === 'NFE_AUTORIZADA');
    assert.deepEqual(sem.documentos, []);
    const dev = fisc(hist({ notas: [n] }, { Pode_Fazer_Devolucao: true })).find((e) => e.codigo === 'NFE_AUTORIZADA');
    assert.deepEqual(dev.documentos.map((d) => d.tipo), ['NFE_PDF']);
    const ver = fisc(hist({ notas: [n] }, { Pode_Acessar_Notas_Fiscais: true })).find((e) => e.codigo === 'NFE_AUTORIZADA');
    assert.deepEqual(ver.documentos.map((d) => d.tipo), ['NFE_PDF', 'NFE_XML']);
});

test('recusada e depois autorizada (dois registros): a recusa continua no histórico, em aviso e SEM alerta', () => {
    const h = hist({ notas: [
        nota({ id: 'nfA', ref: 'a', status: 'ERRO' }),
        nota({ id: 'nfB', ref: 'b', status: 'AUTORIZADO', numero: 55, criadoEm: iso('2026-12-01T13:00:00Z'), atualizadoEm: iso('2026-12-01T13:00:05Z'), mensagemSefaz: 'Autorizado' })
    ] });
    assert.deepEqual(cod(h).sort(), ['NFE_AUTORIZADA', 'NFE_ENVIADA', 'NFE_ENVIADA', 'NFE_REJEITADA']);
    assert.equal(fisc(h).find((e) => e.codigo === 'NFE_REJEITADA').tom, 'aviso');
    assert.equal(h.resumo.situacaoFiscal, 'AUTORIZADA');
    assert.deepEqual(h.avisos, []);
});

test('processando: aguardando resposta; parada há mais de 15 min vira aviso (evento e aviso do pedido)', () => {
    const recente = hist({ notas: [nota({ status: 'PROCESSANDO', mensagemSefaz: null, atualizadoEm: iso('2026-12-01T14:55:00Z'), criadoEm: iso('2026-12-01T14:55:00Z') })] });
    assert.equal(recente.resumo.situacaoFiscal, 'PROCESSANDO');
    assert.deepEqual(cod(recente), ['NFE_ENVIADA', 'NFE_PROCESSANDO']);
    assert.equal(fisc(recente)[1].tom, 'normal');
    assert.deepEqual(recente.avisos, []);
    const parada = hist({ notas: [nota({ status: 'PROCESSANDO', mensagemSefaz: null, atualizadoEm: iso('2026-12-01T13:00:00Z'), criadoEm: iso('2026-12-01T13:00:00Z') })] });
    assert.equal(fisc(parada)[1].tom, 'aviso');
    assert.match(fisc(parada)[1].detalhe, /Sem resposta há 120 minutos/);
    assert.deepEqual(parada.avisos.map((a) => a.codigo), ['NFE_PROCESSANDO_PARADA']);
});

test('denegada e cancelada têm evento próprio', () => {
    const d = hist({ notas: [nota({ status: 'DENEGADO', mensagemSefaz: 'Denegado: irregularidade fiscal do destinatario' })] });
    assert.deepEqual(cod(d), ['NFE_ENVIADA', 'NFE_DENEGADA']);
    assert.match(fisc(d)[1].detalhe, /Motivo: Denegado: irregularidade fiscal do destinatario\. A nota NÃO foi emitida e não pode ser usada/);
    assert.equal(d.resumo.situacaoFiscal, 'RECUSADA');
    assert.match(d.avisos[0].texto, /denegada pela SEFAZ/);
    const c = hist({ notas: [nota({ status: 'CANCELADO', numero: 9, mensagemSefaz: null, caminhoXml: '/x.xml', atualizadoEm: iso('2026-12-02T12:00:00Z') })] });
    assert.deepEqual(cod(c), ['NFE_ENVIADA', 'NFE_CANCELADA']);
    assert.equal(fisc(c)[1].titulo, 'NF-e nº 9 cancelada');
    assert.equal(c.resumo.situacaoFiscal, 'CANCELADA');
    // pedido FATURADO com a nota cancelada e sem outra: aviso próprio (ver teste "FATURADO_NOTA_CANCELADA" abaixo)
    assert.deepEqual(c.avisos.map((a) => a.codigo), ['FATURADO_NOTA_CANCELADA']);
});

test('validação do próprio app ("Validação Focus"): não diz que foi enviada nem que a SEFAZ recusou', () => {
    const h = hist({ notas: [nota({ mensagemSefaz: 'Validação Focus: NCM inválido no item 2' })] });
    assert.deepEqual(cod(h), ['NFE_REJEITADA']);
    assert.equal(fisc(h)[0].titulo, 'NF-e recusada na validação do app — não chegou à SEFAZ');
    assert.match(fisc(h)[0].detalhe, /Motivo: NCM inválido no item 2\./);
    assert.equal(fisc(h)[0].dados.chegouNaSefaz, false);
    assert.equal(h.resumo.situacaoFiscal, 'RECUSADA');
});

test('devolução: rótulo próprio, não define a situação da venda, e recusada gera aviso (devolução segue registrada)', () => {
    const venda = nota({ id: 'nfV', status: 'AUTORIZADO', numero: 10, atualizadoEm: iso('2026-12-01T12:00:09Z') });
    const dev = nota({ id: 'nfD', ref: 'nfd-p-1', tipo: 'DEVOLUCAO', status: 'ERRO', criadoEm: iso('2026-12-01T14:00:00Z'), atualizadoEm: iso('2026-12-01T14:00:01Z') });
    const h = hist({ notas: [venda, dev] });
    assert.equal(h.resumo.situacaoFiscal, 'AUTORIZADA');
    assert.equal(h.resumo.fiscal.numero, 10);
    assert.ok(fisc(h).some((e) => e.titulo === 'NF-e de devolução recusada pela SEFAZ'));
    assert.deepEqual(h.avisos.map((a) => a.codigo), ['NFE_DEVOLUCAO_RECUSADA']);
    assert.equal(h.avisos[0].tom, 'aviso');
    assert.match(h.avisos[0].texto, /a devolução continua registrada/);
    // só devolução recusada → a venda continua sem nota recusada (sem alerta vermelho de venda)
    const so = hist({ notas: [dev], pedido: { situacaoCA: null } });
    assert.equal(so.resumo.situacaoFiscal, 'SEM_NOTA');
    assert.deepEqual(so.avisos.map((a) => a.codigo), ['NFE_DEVOLUCAO_RECUSADA']);
});

test('bonificação: rótulo "NF-e de bonificação"; sem NF-e de bonificação = NAO_SE_APLICA', () => {
    const h = hist({ pedido: { bonificacao: true, nfBonificacao: true, situacaoCA: 'FATURADO' }, notas: [nota({ tipo: 'BONIFICACAO', status: 'AUTORIZADO', numero: 3, atualizadoEm: iso('2026-12-01T12:00:09Z') })] });
    assert.equal(fisc(h)[1].titulo, 'NF-e de bonificação nº 3 autorizada');
    assert.equal(h.resumo.situacaoFiscal, 'AUTORIZADA');
    const sem = hist({ pedido: { bonificacao: true, nfBonificacao: false, situacaoCA: 'FATURADO' } });
    assert.equal(sem.resumo.situacaoFiscal, 'NAO_SE_APLICA');
    assert.deepEqual(sem.avisos, []);
});

test('pedido ANTIGO faturado no Conta Azul, sem registro no app: SEM aviso falso e SEM evento fiscal', () => {
    const semChave = hist({ pedido: { situacaoCA: 'FATURADO' } });
    assert.deepEqual(fisc(semChave), []);
    assert.equal(semChave.resumo.situacaoFiscal, 'SEM_NOTA');
    assert.deepEqual(semChave.avisos, []);
    const comChave = hist({ pedido: { situacaoCA: 'FATURADO', nfeChave: '1'.repeat(44), nfeNumero: 888 } });
    assert.equal(comChave.resumo.situacaoFiscal, 'AUTORIZADA');
    assert.deepEqual(comChave.resumo.fiscal, { numero: 888, chave: '1'.repeat(44), mensagem: null, status: null, origem: 'CONTA_AZUL' });
    assert.deepEqual(comChave.avisos, []);
    // tentativa do app em ERRO, mas o pedido tem nota válida do Conta Azul: sem alerta
    const misto = hist({ pedido: { nfeChave: '1'.repeat(44), nfeNumero: 888 }, notas: [nota()] });
    assert.equal(misto.resumo.situacaoFiscal, 'AUTORIZADA');
    assert.deepEqual(misto.avisos, []);
    assert.equal(fisc(misto).find((e) => e.codigo === 'NFE_REJEITADA').tom, 'aviso');
});

test('especial: não se aplica, sem eventos nem avisos', () => {
    const h = hist({ pedido: { especial: true, situacaoCA: null } });
    assert.equal(h.resumo.situacaoFiscal, 'NAO_SE_APLICA');
    assert.deepEqual(fisc(h), []);
    assert.deepEqual(h.avisos, []);
});

test('nota de homologação (teste): aparece com "(teste)", não conta para situação nem avisos', () => {
    const h = hist({ notas: [nota({ ambiente: 'homologacao' })] });
    assert.equal(fisc(h)[1].titulo, 'NF-e (teste) recusada pela SEFAZ');
    assert.equal(fisc(h)[1].tom, 'aviso');
    assert.equal(h.resumo.situacaoFiscal, 'SEM_NOTA');
    assert.deepEqual(h.avisos, []);
});

test('contrato: eventos fiscais seguem o envelope; lacunas fiscais; mensagem legível; JSON serializa', () => {
    const h = hist({ notas: [nota()] });
    for (const e of fisc(h)) {
        assert.ok(cat.CATEGORIAS.includes(e.categoria) && e.id.startsWith('notaFiscal:nf1:'));
        assert.ok(Array.isArray(e.documentos));
        assert.ok(!/undefined|NaN|\[object/.test(e.titulo + (e.detalhe || '')));
        assert.equal(e.quem.tipo, 'SISTEMA');
    }
    assert.ok(h.lacunas.some((l) => l.codigo === 'NFE_REEMISSAO_SOBRESCREVE'));
    assert.ok(h.lacunas.some((l) => l.codigo === 'NFE_QUEM_EMITIU_NAO_GUARDADO'));
    assert.equal(cat.mensagemSefazLegivel('  Rejeição:   falta   X  '), 'Falta X.');
    assert.equal(cat.mensagemSefazLegivel(null), null);
    assert.ok(cat.mensagemSefazLegivel('x'.repeat(900)).length <= 502);
    JSON.parse(JSON.stringify(h));
});

test('carregarDados pede as notas SEM payloadEnviado (JSON gigante) e pelo select do pedido', async () => {
    let args;
    const db = {
        pedido: { findUnique: async (a) => { args = a; return null; } },
    };
    await svc.carregarDados(db, 'x');
    const sel = args.select.notasFiscaisApp.select;
    assert.ok(sel.status && sel.mensagemSefaz && sel.atualizadoEm);
    assert.equal(sel.payloadEnviado, undefined);
    assert.ok(args.select.situacaoCA && args.select.nfeChave && args.select.nfeNumero && args.select.nfBonificacao);
});

// ── Alarme falso (12/2026): decisão fiscal vem do servidor, em UM lugar ─────────────────────────────────
// A função resumida (lista/detalhe) TEM que dar o mesmo resultado do histórico completo.
function confere(o, esperado) {
    const d = dados(o);
    const h = svc.construir(d, ADMIN, AGORA);
    const r = svc.situacaoFiscalResumida(d.pedido, AGORA);
    assert.equal(r.situacao, esperado, 'resumida');
    assert.equal(h.resumo.situacaoFiscal, esperado, 'histórico');
    assert.equal(r.numero, h.resumo.fiscal.numero);
    assert.equal(r.mensagem, h.resumo.fiscal.mensagem);
    assert.equal(r.motivoNeutro, h.resumo.fiscal.motivoNeutro ?? null);
    const vermelhos = h.avisos.filter((a) => a.tom === 'vermelho').map((a) => a.codigo);
    assert.deepEqual(r.alertas, vermelhos, 'alertas vermelhos iguais');
    return { h, r };
}

test('pedido #4254-like (venda real recusada, faturado, sem nota válida) → RECUSADA com os dois alertas', () => {
    const { r } = confere({ notas: [nota()] }, 'RECUSADA');
    assert.deepEqual(r.alertas.sort(), ['FATURADO_SEM_NOTA', 'NFE_RECUSADA_SEM_AUTORIZADA']);
    assert.equal(r.mensagem, 'Dados de cobranca nao devem ser informados para pagamento a vista.');
});

test('pedido CANCELADO + nota ERRO → NAO_SE_APLICA neutro: sem alerta vermelho, evento da recusa em tom aviso', () => {
    const { h, r } = confere({ pedido: { cancelado: true, situacaoCA: 'CANCELADO' }, notas: [nota()] }, 'NAO_SE_APLICA');
    assert.match(r.motivoNeutro, /cancelado/i);
    assert.deepEqual(h.avisos, []);
    assert.equal(fisc(h).find((e) => e.codigo === 'NFE_REJEITADA').tom, 'aviso');
    // denegada idem
    confere({ pedido: { cancelado: true }, notas: [nota({ status: 'DENEGADO' })] }, 'NAO_SE_APLICA');
});

test('pedido devolvido por inteiro antes da entrega + nota ERRO → neutro; devolução TOTAL sem finalizar/após entrega continua RECUSADA', () => {
    const tot = [{ id: 'd1', status: 'ATIVA', escopo: 'TOTAL' }];
    const { h } = confere({ pedido: { devolucaoFinalizada: true, statusEntrega: 'PENDENTE', devolucoes: tot }, notas: [nota()] }, 'NAO_SE_APLICA');
    assert.deepEqual(h.avisos, []);
    confere({ pedido: { devolucaoFinalizada: true, statusEntrega: 'ENTREGUE', devolucoes: tot }, notas: [nota()] }, 'RECUSADA');
    confere({ pedido: { devolucaoFinalizada: true, statusEntrega: 'PENDENTE', devolucoes: [{ id: 'd2', status: 'ATIVA', escopo: 'PARCIAL' }] }, notas: [nota()] }, 'RECUSADA');
});

test('bonificação SEM nota (nfBonificacao=false) com nota ERRO antiga → NAO_SE_APLICA, sem alerta', () => {
    const { h } = confere({ pedido: { bonificacao: true, nfBonificacao: false }, notas: [nota({ tipo: 'BONIFICACAO' })] }, 'NAO_SE_APLICA');
    assert.deepEqual(h.avisos, []);
    assert.equal(fisc(h).find((e) => e.codigo === 'NFE_REJEITADA').tom, 'aviso');
    // bonificação COM nota e recusada continua alarmando
    confere({ pedido: { bonificacao: true, nfBonificacao: true }, notas: [nota({ tipo: 'BONIFICACAO' })] }, 'RECUSADA');
});

test('FATURADO com nota CANCELADA na SEFAZ e sem outra autorizada → aviso vermelho FATURADO_NOTA_CANCELADA', () => {
    const { h, r } = confere({ notas: [nota({ status: 'CANCELADO', numero: 55, mensagemSefaz: null })] }, 'CANCELADA');
    assert.deepEqual(h.avisos.map((a) => a.codigo), ['FATURADO_NOTA_CANCELADA']);
    assert.equal(h.avisos[0].tom, 'vermelho');
    assert.match(h.avisos[0].texto, /consta como FATURADO, mas a nota fiscal foi cancelada/);
    assert.deepEqual(r.alertas, ['FATURADO_NOTA_CANCELADA']);
    // outra nota autorizada depois: sem aviso
    const d = confere({ notas: [nota({ id: 'a', status: 'CANCELADO', numero: 55 }), nota({ id: 'b', ref: 'x', status: 'AUTORIZADO', numero: 56, atualizadoEm: iso('2026-12-01T13:00:00Z') })] }, 'AUTORIZADA');
    assert.deepEqual(d.h.avisos, []);
    // não faturado: sem aviso
    assert.deepEqual(confere({ pedido: { situacaoCA: null }, notas: [nota({ status: 'CANCELADO' })] }, 'CANCELADA').h.avisos, []);
});

test('pedido com nfeChave do CA + nota do app em ERRO → AUTORIZADA (origem Conta Azul), sem alerta', () => {
    const { h, r } = confere({ pedido: { nfeChave: '9'.repeat(44), nfeNumero: 321 }, notas: [nota()] }, 'AUTORIZADA');
    assert.equal(r.numero, 321);
    assert.deepEqual(h.avisos, []);
});

test('só nota de homologação em ERRO → nada de alerta (SEM_NOTA)', () => {
    const { h } = confere({ notas: [nota({ ambiente: 'homologacao' })] }, 'SEM_NOTA');
    assert.deepEqual(h.avisos, []);
});

test('resumida em conjunto de situações simples dá o mesmo do histórico (autorizada, processando parada, especial, sem nota)', () => {
    confere({ notas: [nota({ status: 'AUTORIZADO', numero: 9, atualizadoEm: iso('2026-12-01T12:00:09Z') })] }, 'AUTORIZADA');
    const p = confere({ notas: [nota({ status: 'PROCESSANDO', mensagemSefaz: null, atualizadoEm: iso('2026-12-01T12:00:00Z') })] }, 'PROCESSANDO');
    assert.deepEqual(p.r.alertas, []); // parada = aviso (não vermelho)
    confere({ pedido: { especial: true } }, 'NAO_SE_APLICA');
    confere({}, 'SEM_NOTA');
});

test('carregarDados traz os campos da decisão (cancelado, devolução TOTAL ativa, statusEntrega)', async () => {
    let args;
    await svc.carregarDados({ pedido: { findUnique: async (a) => { args = a; return null; } } }, 'x');
    const s = args.select;
    assert.ok(s.cancelado && s.statusEnvio && s.devolucaoFinalizada && s.statusEntrega && s.devolucoes);
    assert.deepEqual(s.devolucoes.where, { status: 'ATIVA', escopo: 'TOTAL' });
});

test('texto do DANFE de nota recusada: motivo limpo, sem "Rejeicao:" repetido', () => {
    const ctrl = require(R('controllers/pedidoController'));
    assert.equal(ctrl._textoNotaRecusada({ status: 'ERRO', mensagemSefaz: MSG_RECUSA }),
        'Nota fiscal recusada pela SEFAZ: Dados de cobranca nao devem ser informados para pagamento a vista. A nota não foi emitida.');
    assert.equal(ctrl._textoNotaRecusada({ status: 'ERRO', mensagemSefaz: 'Rejeicao: Rejeicao: duplicidade' }),
        'Nota fiscal recusada pela SEFAZ: Duplicidade. A nota não foi emitida.');
    assert.equal(ctrl._textoNotaRecusada({ status: 'DENEGADO', mensagemSefaz: null }),
        'Nota fiscal denegada pela SEFAZ: motivo não informado. A nota não foi emitida.');
});

// ---------- DANFE: a resposta segue a decisão fiscal do servidor ----------
const ctrl = require(R('controllers/pedidoController'));
const sfDe = (o = {}) => svc.situacaoFiscalResumida(dados(o).pedido, AGORA);
const danfe = (o) => ctrl._respostaDanfePorSituacao(sfDe(o));

test('DANFE: nota recusada em pedido faturado -> 400 "recusada pela SEFAZ: <motivo>"', () => {
    const r = danfe({ notas: [nota()] });
    assert.equal(r.status, 400);
    assert.match(r.error, /^Nota fiscal recusada pela SEFAZ: .+\. A nota não foi emitida\.$/);
});

test('DANFE: nota cancelada na SEFAZ, sem outra autorizada -> 400 "cancelada", antes do Conta Azul', () => {
    const r = danfe({ notas: [nota({ status: 'CANCELADO', mensagemSefaz: null })] });
    assert.deepEqual(r, { status: 400, error: 'A nota fiscal deste pedido foi cancelada na SEFAZ. Não há DANFE válido.' });
});

test('DANFE: pedido cancelado / devolvido por inteiro / bonificação sem nota com recusa antiga -> 400 neutro (nunca "recusada pela SEFAZ")', () => {
    const casos = [
        { notas: [nota()], pedido: { cancelado: true } },
        { notas: [nota()], pedido: { devolucaoFinalizada: true, statusEntrega: 'PENDENTE', devolucoes: [{ status: 'ATIVA', escopo: 'TOTAL' }] } },
        { notas: [nota()], pedido: { bonificacao: true, nfBonificacao: false } },
    ];
    for (const c of casos) {
        const r = danfe(c);
        assert.equal(r.status, 400);
        assert.match(r.error, /^Este pedido não tem nota fiscal emitida \(.+\)\.$/);
        assert.doesNotMatch(r.error, /recusada pela SEFAZ/);
    }
});

test('DANFE: AUTORIZADA (app ou Conta Azul), sem nota e especial -> null (fluxo de hoje intocado)', () => {
    assert.equal(danfe({ notas: [nota({ status: 'AUTORIZADO', mensagemSefaz: null, numero: 9 })] }), null);
    assert.equal(danfe({ notas: [nota()], pedido: { nfeChave: '1'.repeat(44) } }), null);
    assert.equal(danfe({ notas: [] }), null);
    assert.equal(danfe({ notas: [], pedido: { especial: true } }), null);
    assert.equal(ctrl._respostaDanfePorSituacao(null), null);
});

test('Devolvido por inteiro com nota cancelada: situação CANCELADA, SEM alerta FATURADO_NOTA_CANCELADA; faturado normal continua alertando', () => {
    const canc = [nota({ status: 'CANCELADO', mensagemSefaz: null })];
    const dev = sfDe({ notas: canc, pedido: { devolucaoFinalizada: true, statusEntrega: 'PENDENTE', devolucoes: [{ status: 'ATIVA', escopo: 'TOTAL' }] } });
    assert.equal(dev.situacao, 'CANCELADA');
    assert.deepEqual(dev.alertas, []);
    assert.deepEqual(sfDe({ notas: canc }).alertas, ['FATURADO_NOTA_CANCELADA']);
    assert.deepEqual(sfDe({ notas: canc, pedido: { cancelado: true } }).alertas, []);
});
