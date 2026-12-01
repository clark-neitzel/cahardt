// Histórico do pedido — Fase 1 (cadeia financeira). Testa a parte PURA (`construir`), o catálogo,
// o carimbo de autor/frase no cancelamento do Asaas e o carregamento (I/O) contra um Prisma falso.
// Nunca toca banco real.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const { stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const R = (rel) => path.join(__dirname, '..', rel);

const svc = require(R('services/pedidoHistoricoService'));
const cat = require(R('config/historicoCatalogo'));
const { criarEvento, ordenarEventos, QUEM } = require(R('utils/historicoEvento'));

// ── construtores de cenário ─────────────────────────────────────────────────
const iso = (s) => new Date(s);
const MARCOS = { id: 'v-marcos', nome: 'Marcos' };
const PAULA = { id: 'v-paula', nome: 'Paula' };
const CRIADOR_QR = { id: 'v-criador', nome: 'Renata' };

const linha = (o) => ({
    id: 'pg1', parcelaId: 'p1', valorRecebido: 0, valorDesconto: 0, motivoDesconto: null, formaPagamento: 'Dinheiro',
    dataPagamento: iso('2026-11-30T15:00:00Z'), observacao: null, origem: 'CAIXA_ROTA', confirmado: true,
    createdAt: iso('2026-11-30T20:00:00Z'), caixaDiarioId: null, registradoPorId: PAULA.id, registradoPor: PAULA,
    caixaDiario: null, estornado: false, estornadoEm: null, estornadoPorId: null, estornadoPor: null, ...o
});
const parcela = (o = {}) => ({
    id: 'p1', numeroParcela: 1, valor: 410.88, dataVencimento: iso('2026-11-10T12:00:00Z'), status: 'PAGO',
    valorPago: 410.88, valorDescontoTotal: 0, dataPagamento: iso('2026-11-30T20:00:00Z'),
    pagamentos: [], cobrancasRota: [], ...o
});
const cobrancaRota = (o = {}) => ({
    id: 'cr1', parcelaId: 'p1', embarqueId: 'emb1', status: 'BAIXADA', criadoPorId: PAULA.id, destinadoParaId: MARCOS.id,
    cobradoPorId: MARCOS.id, cobradoPor: MARCOS, cobradoEm: iso('2026-11-30T17:00:00Z'), dataReferencia: '2026-11-30',
    valorCobrado: 410.88, formaPagamentoNome: 'Dinheiro', observacao: null, responsavelTipo: null, baixadoPorId: PAULA.id,
    baixadoEm: iso('2026-11-30T20:00:00Z'), pagamentoParcelaId: 'pg1', aguardandoConciliacao: false,
    createdAt: iso('2026-11-30T09:00:00Z'),
    embarque: { id: 'emb1', numero: 87, dataSaida: iso('2026-11-30T15:00:00Z'), responsavel: MARCOS }, ...o
});
const asaas = (o = {}) => ({
    id: 'cb1', asaasPaymentId: 'pay_abc', tipo: 'BOLETO', status: 'CANCELADO', valor: 410.88, valorRecebido: null,
    recebidoEm: null, vencimento: iso('2026-11-10T15:00:00Z'), boletoUrl: 'https://asaas.exemplo/boleto/1', parcelaId: 'p1',
    pedidoId: 'ped1', criadoPorId: CRIADOR_QR.id, criadoPor: CRIADOR_QR, createdAt: iso('2026-11-01T12:00:00Z'),
    updatedAt: iso('2026-11-30T20:00:05Z'), ambiente: 'PRODUCAO', canceladoEm: iso('2026-11-30T20:00:03Z'),
    canceladoPorId: PAULA.id, canceladoPorNome: PAULA.nome, canceladoMotivo: 'PARCELA_QUITADA',
    canceladoDetalhe: 'cobrada na rota e baixada no caixa', estornoOk: false, baixaAppOk: false, baixaErro: null, ...o
});
const dados = ({ parcelas = [parcela()], cobrancasAsaas = [], lancamentos = [], conta = {}, pedido = {} } = {}) => ({
    pedido: {
        id: 'ped1', numero: 1335, especial: false, bonificacao: false,
        contaReceber: { id: 'c1', status: 'QUITADO', valorTotal: 410.88, aguardandoConciliacao: false, parcelas, ...conta }, ...pedido
    },
    parcelas, cobrancasAsaas, lancamentos, nomes: { [PAULA.id]: PAULA.nome, [MARCOS.id]: MARCOS.nome }
});
const por = (h, codigo) => h.eventos.filter((e) => e.codigo === codigo);
const um = (h, codigo) => { const r = por(h, codigo); assert.equal(r.length, 1, `esperava 1 ${codigo}, veio ${r.length}`); return r[0]; };
const PERMS_ADMIN = { admin: true };

// ── 1. A cadeia do aceite 1 ─────────────────────────────────────────────────
function cadeia() {
    const pg = linha({ id: 'pg1', valorRecebido: 410.88, origem: 'CAIXA_ROTA' });
    const p = parcela({ pagamentos: [pg], cobrancasRota: [cobrancaRota()] });
    return dados({ parcelas: [p], cobrancasAsaas: [asaas()] });
}

test('aceite 1: boleto gerado → cobrou na rota → baixa no Caixa → boleto cancelado com a causa → parcela quitada', () => {
    const h = svc.construir(cadeia(), PERMS_ADMIN);
    const codigos = h.eventos.map((e) => e.codigo);
    assert.deepEqual(codigos, [
        'ASAAS_BOLETO_GERADO', 'COBRANCA_ROTA_INCLUIDA_NA_CARGA', 'COBRANCA_ROTA_REGISTRADA',
        'PARCELA_BAIXA', 'ASAAS_COBRANCA_CANCELADA', 'PARCELA_QUITADA'
    ]);
    const cobrou = um(h, 'COBRANCA_ROTA_REGISTRADA');
    assert.equal(cobrou.titulo, 'Marcos cobrou R$ 410,88 em dinheiro na rota');
    assert.deepEqual(cobrou.quem, { tipo: 'USUARIO', id: MARCOS.id, nome: 'Marcos' });
    assert.equal(cobrou.onde.codigo, 'ROTA');

    const baixa = um(h, 'PARCELA_BAIXA');
    assert.equal(baixa.titulo, 'Paula deu a baixa de R$ 410,88 (Dinheiro) no Caixa (caixa de 30/11)');
    assert.equal(baixa.quem.nome, 'Paula');
    assert.equal(baixa.onde.codigo, 'CAIXA');
    assert.equal(baixa.vinculos.caixaData, '2026-11-30');
    assert.equal(baixa.vinculos.cobrancaRotaId, 'cr1');
    assert.equal(baixa.vinculos.embarqueNumero, 87);
    assert.match(baixa.detalhe, /Cobrado na rua por Marcos/);

    const canc = um(h, 'ASAAS_COBRANCA_CANCELADA');
    assert.match(canc.titulo, /cancelado no Asaas — cobrada na rota e baixada no caixa/);
    assert.deepEqual(canc.quem, { tipo: 'USUARIO', id: PAULA.id, nome: 'Paula' });
    assert.equal(canc.origemDado, 'REGISTRADO');
    assert.equal(canc.dados.causa, 'PARCELA_QUITADA');

    const q = um(h, 'PARCELA_QUITADA');
    assert.equal(q.titulo, 'Parcela 1 quitada');
    assert.equal(q.quem.nome, 'Paula');
    // a quitada leva o carimbo da baixa; a ordem causal a põe DEPOIS do cancelamento
    assert.ok(new Date(q.quando) <= new Date(canc.quando));
});

test('contrato: campos obrigatórios, ids únicos e estáveis, datas ISO, só categoria FINANCEIRO', () => {
    const h = svc.construir(cadeia(), PERMS_ADMIN);
    assert.deepEqual(h.entidade, { tipo: 'PEDIDO', id: 'ped1', numeroExibicao: '#1335' });
    assert.equal(h.versaoFormato, 1);
    assert.match(h.geradoEm, /^\d{4}-\d\d-\d\dT/);
    assert.deepEqual(Object.keys(h.resumo).sort(), ['fiscal', 'saldoAberto', 'situacaoFinanceira', 'situacaoFiscal', 'valorPago', 'valorTotal']);
    // os 4 campos financeiros não mudaram; pedido sem nota do app e sem chave antiga = SEM_NOTA (neutro)
    assert.deepEqual(h.resumo, { situacaoFinanceira: 'QUITADO', valorTotal: 410.88, valorPago: 410.88, saldoAberto: 0,
        situacaoFiscal: 'SEM_NOTA', fiscal: { numero: null, chave: null, mensagem: null, status: null, origem: null } });
    const ids = h.eventos.map((e) => e.id);
    assert.equal(new Set(ids).size, ids.length, 'ids únicos');
    assert.ok(ids.includes('pagamentoParcela:pg1') && ids.includes('cobrancaAsaas:cb1:cancelada') && ids.includes('parcela:p1:quitada'));
    for (const e of h.eventos) {
        assert.equal(e.categoria, 'FINANCEIRO');
        assert.ok(cat.TIPOS_QUEM.includes(e.quem.tipo));
        assert.ok(e.onde.codigo && e.onde.rotulo);
        assert.ok(cat.ORIGENS_DADO.includes(e.origemDado));
        assert.ok(cat.TONS.includes(e.tom));
        assert.ok(['HORA', 'DIA'].includes(e.precisao));
        assert.ok(!Number.isNaN(new Date(e.quando).getTime()));
        assert.ok(Array.isArray(e.documentos));
        assert.deepEqual(Object.keys(e.vinculos).sort(),
            ['caixaData', 'caixaDiarioId', 'cobrancaAsaasId', 'cobrancaRotaId', 'embarqueId', 'embarqueNumero', 'numeroParcela', 'parcelaId', 'pagamentoParcelaId'].sort());
        assert.equal(typeof e.titulo, 'string');
        assert.ok(!/undefined|NaN|\[object/.test(e.titulo + (e.detalhe || '')), `frase suja em ${e.id}: ${e.titulo} | ${e.detalhe}`);
    }
    assert.ok(Array.isArray(h.avisos) && Array.isArray(h.lacunas));
    // ordenado por quando (a quitada pode vir logo após o cancelamento, nunca fora da janela de 60 s)
    const t = h.eventos.map((e) => new Date(e.quando).getTime());
    for (let i = 1; i < t.length; i++) assert.ok(t[i] >= t[i - 1] - 60000);
});

test('numeroExibicao: #, ZZ# e BN#', () => {
    assert.equal(svc.numeroExibicao({ numero: 12, especial: true, bonificacao: false }), 'ZZ#12');
    assert.equal(svc.numeroExibicao({ numero: 3, especial: false, bonificacao: true }), 'BN#3');
    assert.equal(svc.numeroExibicao({ numero: null, especial: false, bonificacao: false }), '#s/n');
});

// ── 2. Cancelamento antigo: dedução 0/1/2 baixas ────────────────────────────
const cancAntigo = (o = {}) => asaas({ canceladoPorId: null, canceladoPorNome: null, canceladoDetalhe: null, ...o });
const hCancel = (linhas, cancObj = cancAntigo()) => svc.construir(
    dados({ parcelas: [parcela({ pagamentos: linhas })], cobrancasAsaas: [cancObj] }), PERMS_ADMIN);

test('dedutor: 0 baixas na janela → autor desconhecido, e SÓ no registro antigo diz que o sistema ainda não guardava o autor', () => {
    const c = um(hCancel([]), 'ASAAS_COBRANCA_CANCELADA');
    assert.equal(c.quem.tipo, 'DESCONHECIDO');
    assert.equal(c.origemDado, 'REGISTRADO');
    assert.match(c.detalhe, /Cancelamento antigo: nessa época o sistema ainda não guardava quem acionou/);
    assert.ok(hCancel([]).lacunas.some((l) => l.codigo === 'CANCELAMENTO_SEM_AUTOR'));
});

test('dedutor: exatamente 1 baixa nos 10 min anteriores → autor DEDUZIDO, marcado como tal', () => {
    const pg = linha({ id: 'pgA', valorRecebido: 410.88, createdAt: iso('2026-11-30T19:56:00Z') }); // 4 min antes
    const c = um(hCancel([pg]), 'ASAAS_COBRANCA_CANCELADA');
    assert.equal(c.origemDado, 'DEDUZIDO');
    assert.equal(c.quem.nome, 'Paula');
    assert.match(c.detalhe, /deduzido/);
    assert.equal(c.dados.autorDeduzido, true);
});

test('dedutor: 2 baixas de autores diferentes → NÃO deduz', () => {
    const a = linha({ id: 'pgA', valorRecebido: 200, createdAt: iso('2026-11-30T19:58:00Z') });
    const b = linha({ id: 'pgB', valorRecebido: 210.88, createdAt: iso('2026-11-30T19:59:00Z'), registradoPorId: MARCOS.id, registradoPor: MARCOS });
    const c = um(hCancel([a, b]), 'ASAAS_COBRANCA_CANCELADA');
    assert.equal(c.quem.tipo, 'DESCONHECIDO');
    assert.equal(c.origemDado, 'REGISTRADO');
});

test('dedutor: 2 linhas do MESMO ato (mesma origem e mesmo autor) contam como 1 baixa', () => {
    const a = linha({ id: 'pgA', valorRecebido: 100, formaPagamento: 'Dinheiro', createdAt: iso('2026-11-30T19:59:00.100Z') });
    const b = linha({ id: 'pgB', valorRecebido: 310.88, formaPagamento: 'Dinheiro', createdAt: iso('2026-11-30T19:59:00.300Z') });
    const c = um(hCancel([a, b]), 'ASAAS_COBRANCA_CANCELADA');
    assert.equal(c.origemDado, 'DEDUZIDO');
    assert.equal(c.quem.nome, 'Paula');
});

test('dedutor: baixa fora da janela (mais de 10 min antes) ou motivo que não é quitação → NÃO deduz', () => {
    const longe = linha({ id: 'pgA', valorRecebido: 410.88, createdAt: iso('2026-11-30T19:30:00Z') });
    assert.equal(um(hCancel([longe]), 'ASAAS_COBRANCA_CANCELADA').quem.tipo, 'DESCONHECIDO');
    const perto = linha({ id: 'pgA', valorRecebido: 410.88, createdAt: iso('2026-11-30T19:59:00Z') });
    const devolucao = um(hCancel([perto], cancAntigo({ canceladoMotivo: 'DEVOLUCAO' })), 'ASAAS_COBRANCA_CANCELADA');
    assert.equal(devolucao.quem.tipo, 'DESCONHECIDO');
});

test('dedutor: a baixa causadora é Asaas (automática) → autor é o Asaas, nunca o criador do QR', () => {
    const pg = linha({ id: 'pgA', valorRecebido: 410.88, origem: 'ASAAS', registradoPorId: CRIADOR_QR.id, registradoPor: CRIADOR_QR, createdAt: iso('2026-11-30T19:59:00Z') });
    const c = um(hCancel([pg]), 'ASAAS_COBRANCA_CANCELADA');
    assert.equal(c.quem.tipo, 'WEBHOOK');
    assert.equal(c.origemDado, 'DEDUZIDO');
});

test('cancelamento novo com autor e frase gravados → REGISTRADO (sem dedução); cancelamento direto no Asaas = webhook', () => {
    const novo = um(hCancel([]/* sem baixa nenhuma */, asaas()), 'ASAAS_COBRANCA_CANCELADA');
    assert.equal(novo.origemDado, 'REGISTRADO');
    assert.equal(novo.quem.nome, 'Paula');
    const painel = um(hCancel([], cancAntigo({ canceladoMotivo: 'ASAAS' })), 'ASAAS_COBRANCA_CANCELADA');
    assert.equal(painel.quem.tipo, 'WEBHOOK');
    const manual = um(hCancel([], asaas({ canceladoMotivo: 'MANUAL', canceladoDetalhe: null })), 'ASAAS_COBRANCA_CANCELADA');
    assert.equal(manual.onde.codigo, 'PEDIDOS');
    assert.match(manual.titulo, /cancelado manualmente/);
});

test('cancelamento legado sem data de cancelamento → precisão DIA e DERIVADO', () => {
    const c = um(hCancel([], cancAntigo({ canceladoEm: null })), 'ASAAS_COBRANCA_CANCELADA');
    assert.equal(c.precisao, 'DIA');
    assert.equal(c.origemDado, 'DERIVADO');
});

// ── 3. Rótulos por origem da baixa ──────────────────────────────────────────
const hLinhas = (linhas, extra = {}) => svc.construir(dados({
    parcelas: [parcela({ pagamentos: linhas, status: 'PAGO', ...(extra.parcela || {}) })], ...extra.dados
}), PERMS_ADMIN);

test('webhook Asaas: "confirmado pelo banco (automático)", autor é o WEBHOOK e NUNCA o criador do QR', () => {
    const pg = linha({ id: 'pgW', valorRecebido: 410.88, origem: 'ASAAS', formaPagamento: 'Boleto Asaas', registradoPorId: CRIADOR_QR.id, registradoPor: CRIADOR_QR });
    const b = um(hLinhas([pg]), 'PARCELA_BAIXA');
    assert.match(b.titulo, /confirmada pelo banco \(automático\)/);
    assert.equal(b.quem.tipo, 'WEBHOOK');
    assert.equal(b.onde.codigo, 'ASAAS');
    assert.ok(!JSON.stringify(b).includes('Renata'));
    assert.equal(um(hLinhas([pg]), 'PARCELA_QUITADA').quem.tipo, 'WEBHOOK');
});

test('baixa manual = Contas a Receber; Caixa só para CAIXA_*', () => {
    const m = um(hLinhas([linha({ id: 'pgM', valorRecebido: 410.88, origem: 'MANUAL', formaPagamento: 'Pix' })]), 'PARCELA_BAIXA');
    assert.equal(m.onde.codigo, 'CONTAS_RECEBER');
    assert.match(m.titulo, /Paula deu a baixa de R\$ 410,88 \(Pix\) em Contas a Receber/);
    assert.equal(m.vinculos.caixaData, null);
    const c = um(hLinhas([linha({ id: 'pgC', valorRecebido: 410.88, origem: 'CAIXA_BAIXA_CA' })]), 'PARCELA_BAIXA');
    assert.equal(c.onde.codigo, 'CAIXA');
    assert.equal(c.vinculos.caixaData, '2026-11-30'); // dataPagamento às 12:00 de Brasília
});

test('conciliação tem rótulo próprio; a automática (conciliadoAuto) é SISTEMA', () => {
    const pg = linha({ id: 'pgK', valorRecebido: 410.88, origem: 'CONCILIACAO', formaPagamento: 'Pix' });
    const manual = um(hLinhas([pg]), 'PARCELA_BAIXA');
    assert.equal(manual.onde.codigo, 'CONCILIACAO');
    assert.match(manual.titulo, /pela conciliação bancária \(Paula\)/);
    const auto = um(hLinhas([pg], { dados: { lancamentos: [{ pagamentoParcelaId: 'pgK', id: 'l1', status: 'CONCILIADO', conciliadoAuto: true, conciliadoPorId: null, conciliadoEm: iso('2026-11-30T20:00:00Z'), comprovanteUrl: null }] } }), 'PARCELA_BAIXA');
    assert.equal(auto.quem.tipo, 'SISTEMA');
    assert.match(auto.titulo, /pela conciliação bancária$/);
});

test('sync do Conta Azul é automático (SISTEMA em SYNC_CA)', () => {
    const b = um(hLinhas([linha({ id: 'pgS', valorRecebido: 410.88, origem: 'SYNC_CA' })]), 'PARCELA_BAIXA');
    assert.equal(b.quem.tipo, 'SISTEMA');
    assert.equal(b.onde.codigo, 'SYNC_CA');
});

test('baixa antiga sem `origem`: texto prova a origem (DERIVADO); sem prova, autor DESCONHECIDO (nunca chuta)', () => {
    const comTexto = um(hLinhas([linha({ id: 'pgL', valorRecebido: 410.88, origem: null, observacao: 'Cobrança em rota — cobrada por Marcos' })]), 'PARCELA_BAIXA');
    assert.equal(comTexto.onde.codigo, 'CAIXA');
    assert.equal(comTexto.origemDado, 'DERIVADO');
    const semProva = um(hLinhas([linha({ id: 'pgN', valorRecebido: 410.88, origem: null, observacao: 'baixa qualquer' })]), 'PARCELA_BAIXA');
    assert.equal(semProva.quem.tipo, 'DESCONHECIDO');
    assert.equal(semProva.quem.nome, 'Não registrado');
    assert.equal(semProva.onde.codigo, 'NAO_REGISTRADO');
    assert.match(semProva.titulo, /autor não registrado/);
});

// ── 4. Estorno, desconto, parcial, Pix aguardando ───────────────────────────
test('estorno, desconto e baixa parcial saem em linhas próprias', () => {
    const p1 = linha({ id: 'pgP', valorRecebido: 100, origem: 'MANUAL', createdAt: iso('2026-11-20T12:00:00Z') });
    const d = linha({ id: 'pgD', valorRecebido: 0, valorDesconto: 10, motivoDesconto: 'cliente antigo', origem: 'MANUAL', createdAt: iso('2026-11-21T12:00:00Z') });
    const e = linha({ id: 'pgE', valorRecebido: 300.88, origem: 'MANUAL', createdAt: iso('2026-11-22T12:00:00Z'), estornado: true, estornadoEm: iso('2026-11-23T12:00:00Z'), estornadoPorId: MARCOS.id, estornadoPor: MARCOS });
    const h = hLinhas([p1, d, e], { parcela: { status: 'PARCIAL', valorPago: 100, valorDescontoTotal: 10 } });
    const parcial = um(h, 'PARCELA_BAIXA_PARCIAL');
    assert.equal(parcial.valor, 100);
    assert.match(parcial.titulo, /baixa parcial de R\$ 100,00/);
    assert.equal(parcial.dados.saldoAposBaixa, 310.88);
    const desc = um(h, 'PARCELA_DESCONTO');
    assert.equal(desc.valor, 10);
    assert.match(desc.detalhe, /Motivo: cliente antigo/);
    const est = um(h, 'PARCELA_BAIXA_ESTORNADA');
    assert.equal(est.quem.nome, 'Marcos');
    assert.equal(est.valor, 300.88);
    assert.equal(est.onde.codigo, 'CONTAS_RECEBER');
    assert.equal(est.quando, '2026-11-23T12:00:00.000Z');
    // a baixa estornada continua no histórico como fato original (fechou a parcela naquele momento)
    assert.equal(por(h, 'PARCELA_BAIXA').length, 1);
    assert.equal(por(h, 'PARCELA_QUITADA').length, 0, 'parcela não está PAGO hoje → sem quitada');
    assert.ok(h.lacunas.some((l) => l.codigo === 'MOTIVO_ESTORNO_NAO_GUARDADO'));
});

test('estorno automático de baixa Asaas (sem autor gravado) → WEBHOOK; estorno antigo sem autor → DESCONHECIDO', () => {
    const asa = linha({ id: 'pgA', valorRecebido: 410.88, origem: 'ASAAS', estornado: true, estornadoEm: iso('2026-11-30T21:00:00Z') });
    const e1 = um(hLinhas([asa], { parcela: { status: 'PENDENTE' } }), 'PARCELA_BAIXA_ESTORNADA');
    assert.equal(e1.quem.tipo, 'WEBHOOK');
    assert.match(e1.titulo, /estornada automaticamente/);
    const man = linha({ id: 'pgB', valorRecebido: 410.88, origem: 'MANUAL', estornado: true, estornadoEm: iso('2026-11-30T21:00:00Z') });
    const e2 = um(hLinhas([man], { parcela: { status: 'PENDENTE' } }), 'PARCELA_BAIXA_ESTORNADA');
    assert.equal(e2.quem.tipo, 'DESCONHECIDO');
    assert.match(e2.detalhe, /não guardou quem estornou/);
});

test('devolução que abate a parcela não é "desconto" nem dinheiro recebido', () => {
    const dev = linha({ id: 'pgV', valorRecebido: 0, valorDesconto: 50, origem: 'DEVOLUCAO', motivoDesconto: 'Devolução de mercadoria (conferência do caixa)' });
    const h = hLinhas([dev]);
    assert.equal(por(h, 'PARCELA_DESCONTO').length, 0);
    const a = um(h, 'PARCELA_ABATIMENTO_DEVOLUCAO');
    assert.equal(a.valor, 50);
    assert.equal(a.onde.codigo, 'DEVOLUCAO');
});

test('Pix informado no Caixa (confirmado=false) = "aguardando o banco"; quando o extrato confirma, nasce o evento de conciliação', () => {
    const inf = linha({ id: 'pgX', valorRecebido: 410.88, origem: 'CAIXA_ROTA', formaPagamento: 'Pix', confirmado: false });
    const h1 = hLinhas([inf], { parcela: { status: 'PENDENTE', valorPago: null, dataPagamento: null }, dados: { conta: { status: 'ABERTO', aguardandoConciliacao: true } } });
    const ag = um(h1, 'PARCELA_BAIXA_AGUARDANDO_BANCO');
    assert.equal(ag.tom, 'aviso');
    assert.match(ag.titulo, /informou R\$ 410,88 em pix no Caixa — aguardando o banco confirmar/);
    assert.equal(por(h1, 'PARCELA_BAIXA').length, 0);
    assert.equal(por(h1, 'PARCELA_QUITADA').length, 0);
    assert.ok(h1.avisos.some((a) => a.codigo === 'AGUARDANDO_CONCILIACAO'));

    const conf = linha({ id: 'pgX', valorRecebido: 410.88, origem: 'CAIXA_ROTA', formaPagamento: 'Pix', confirmado: true });
    const lanc = [{ pagamentoParcelaId: 'pgX', id: 'l9', status: 'CONCILIADO', conciliadoAuto: false, conciliadoPorId: MARCOS.id, conciliadoEm: iso('2026-12-01T12:00:00Z'), comprovanteUrl: 'https://asaas.exemplo/comprovante/9' }];
    const h2 = svc.construir(dados({ parcelas: [parcela({ pagamentos: [conf] })], lancamentos: lanc }), PERMS_ADMIN);
    assert.equal(um(h2, 'PARCELA_BAIXA_AGUARDANDO_BANCO').origemDado, 'DEDUZIDO');
    const c = um(h2, 'PARCELA_BAIXA_CONCILIADA');
    assert.equal(c.quem.nome, 'Marcos');
    assert.equal(c.onde.codigo, 'CONCILIACAO');
    assert.deepEqual(c.documentos, [{ tipo: 'COMPROVANTE', rotulo: 'Comprovante do pagamento', url: 'https://asaas.exemplo/comprovante/9' }]);
    assert.equal(um(h2, 'PARCELA_QUITADA').quando, '2026-12-01T12:00:00.000Z', 'quitou quando o extrato confirmou');
    assert.equal(um(h2, 'PARCELA_QUITADA').onde.codigo, 'CONCILIACAO');
});

// ── 5. Documentos, QR e permissões ──────────────────────────────────────────
test('documentos: boleto só enquanto pagável; comprovante quando existir; nunca QR/payload', () => {
    const vivo = asaas({ id: 'v', status: 'EXPIRADO', canceladoEm: null, canceladoMotivo: null, canceladoDetalhe: null, canceladoPorId: null, canceladoPorNome: null });
    const h = svc.construir(dados({ cobrancasAsaas: [vivo, asaas({ id: 'm' })], parcelas: [parcela({ status: 'PENDENTE' })] }), PERMS_ADMIN);
    const gerados = por(h, 'ASAAS_BOLETO_GERADO');
    assert.deepEqual(gerados.find((e) => e.vinculos.cobrancaAsaasId === 'v').documentos, [{ tipo: 'BOLETO', rotulo: 'Boleto (2ª via)', url: 'https://asaas.exemplo/boleto/1' }]);
    assert.deepEqual(gerados.find((e) => e.vinculos.cobrancaAsaasId === 'm').documentos, [], 'cancelado não é mais pagável');

    const pg = linha({ id: 'pgY', valorRecebido: 410.88, origem: 'ASAAS', formaPagamento: 'PIX Asaas' });
    const h2 = svc.construir(dados({ parcelas: [parcela({ pagamentos: [pg] })], lancamentos: [{ pagamentoParcelaId: 'pgY', id: 'l2', status: 'CONCILIADO', conciliadoAuto: true, conciliadoPorId: null, conciliadoEm: iso('2026-12-01T10:00:00Z'), comprovanteUrl: 'https://asaas.exemplo/comp/2' }] }), PERMS_ADMIN);
    assert.deepEqual(um(h2, 'PARCELA_BAIXA').documentos.map((d) => d.tipo), ['COMPROVANTE']);

    const s = JSON.stringify(h);
    assert.ok(!/pixPayload|pixQrCode|base64/i.test(s));
});

test('acao VER_QR só aparece com permissão de ver o QR e para Pix ainda pagável', () => {
    const pix = asaas({ id: 'px', tipo: 'PIX', status: 'PENDENTE', canceladoEm: null, canceladoMotivo: null, canceladoDetalhe: null, canceladoPorId: null, canceladoPorNome: null });
    const d = dados({ cobrancasAsaas: [pix], parcelas: [parcela({ status: 'PENDENTE' })] });
    const com = um(svc.construir(d, { Pode_Executar_Entregas: true }), 'ASAAS_PIX_GERADO');
    assert.deepEqual(com.acao, { tipo: 'VER_QR', cobrancaId: 'px' });
    assert.deepEqual(com.documentos.map((x) => x.tipo), ['LINK_PAGAMENTO']);
    assert.equal(um(svc.construir(d, {}), 'ASAAS_PIX_GERADO').acao, null);
    const cancelado = um(svc.construir(dados({ cobrancasAsaas: [{ ...pix, status: 'CANCELADO' }] }), PERMS_ADMIN), 'ASAAS_PIX_GERADO');
    assert.equal(cancelado.acao, null);
});

test('o que não é financeiro-de-quem-vê: o histórico é o mesmo para qualquer perfil (decisão do dono: tudo aberto)', () => {
    const d = cadeia();
    const ids = (h) => h.eventos.map((e) => `${e.id}|${e.titulo}|${JSON.stringify(e.quem)}`);
    const admin = svc.construir(d, PERMS_ADMIN);
    const vendedor = svc.construir(d, { pedidos: { view: true } });
    assert.deepEqual(ids(vendedor), ids(admin));
});

// ── 6. Outros cenários ──────────────────────────────────────────────────────
test('Asaas pago pelo cliente: evento próprio + aviso quando a baixa no app não foi registrada', () => {
    const paga = asaas({ id: 'pg', status: 'RECEBIDO', valorRecebido: 410.88, recebidoEm: iso('2026-11-25T00:00:00Z'), canceladoEm: null, canceladoMotivo: null, canceladoDetalhe: null, canceladoPorId: null, canceladoPorNome: null, baixaAppOk: false, baixaErro: 'sem usuário' });
    const h = svc.construir(dados({ cobrancasAsaas: [paga], parcelas: [parcela({ status: 'PENDENTE' })] }), PERMS_ADMIN);
    const p = um(h, 'ASAAS_COBRANCA_PAGA');
    assert.equal(p.precisao, 'DIA');
    assert.equal(p.quem.tipo, 'WEBHOOK');
    assert.equal(p.tom, 'aviso');
    assert.ok(h.avisos.some((a) => a.codigo === 'BAIXA_ASAAS_NAO_REGISTRADA'));
});

test('cobrança em rota "não consegui cobrar" e título sem carga (avulsa)', () => {
    const nao = cobrancaRota({ id: 'crN', status: 'NAO_COBRADA', responsavelTipo: 'ESCRITORIO', observacao: 'cliente fechado', valorCobrado: null, pagamentoParcelaId: null });
    const avulsa = cobrancaRota({ id: 'crA', status: 'COBRADA', embarqueId: null, embarque: null, pagamentoParcelaId: null });
    const h = svc.construir(dados({ parcelas: [parcela({ status: 'PENDENTE', cobrancasRota: [nao, avulsa] })] }), PERMS_ADMIN);
    const n = um(h, 'COBRANCA_ROTA_NAO_COBRADA');
    assert.match(n.titulo, /Marcos não conseguiu cobrar/);
    assert.match(n.detalhe, /escritório/);
    assert.equal(por(h, 'COBRANCA_ROTA_INCLUIDA_NA_CARGA').length, 1, 'só a que tem carga');
});

test('pedido sem conta a receber: histórico vazio, sem quebrar, com lacuna explicando', () => {
    const h = svc.construir({ pedido: { id: 'ped2', numero: 7, especial: false, bonificacao: true, contaReceber: null }, parcelas: [], cobrancasAsaas: [], lancamentos: [], nomes: {} }, PERMS_ADMIN);
    assert.equal(h.entidade.numeroExibicao, 'BN#7');
    assert.deepEqual(h.eventos, []);
    assert.equal(h.resumo.situacaoFinanceira, 'SEM_CONTA');
    assert.ok(h.lacunas.some((l) => l.codigo === 'SEM_CONTA_A_RECEBER'));
});

test('parcela PAGO sem ledger (anterior ao ledger): quitada só com o DIA, autor desconhecido', () => {
    const h = svc.construir(dados({ parcelas: [parcela({ pagamentos: [] })] }), PERMS_ADMIN);
    const q = um(h, 'PARCELA_QUITADA');
    assert.equal(q.precisao, 'DIA');
    assert.equal(q.quem.tipo, 'DESCONHECIDO');
    assert.equal(q.origemDado, 'DERIVADO');
});

test('parcela quitada em duas baixas: a quitada aponta a que fechou; a 1ª é parcial', () => {
    const a = linha({ id: 'pgA', valorRecebido: 200, origem: 'MANUAL', createdAt: iso('2026-11-20T12:00:00Z') });
    const b = linha({ id: 'pgB', valorRecebido: 210.88, origem: 'CAIXA_BAIXA_CA', createdAt: iso('2026-11-30T12:00:00Z'), registradoPorId: MARCOS.id, registradoPor: MARCOS });
    const h = hLinhas([a, b]);
    assert.equal(um(h, 'PARCELA_BAIXA_PARCIAL').id, 'pagamentoParcela:pgA');
    assert.equal(um(h, 'PARCELA_BAIXA').id, 'pagamentoParcela:pgB');
    assert.equal(um(h, 'PARCELA_QUITADA').vinculos.pagamentoParcelaId, 'pgB');
    assert.equal(um(h, 'PARCELA_QUITADA').quem.nome, 'Marcos');
});

// ── 7. Catálogo e envelope ──────────────────────────────────────────────────
test('catálogo: todo código é MAIÚSCULO, tem categoria válida, descrição e frase que não gera lixo', () => {
    const lista = cat.listarCatalogo();
    assert.ok(lista.length >= 16);
    for (const c of lista) {
        assert.match(c.codigo, /^[A-Z][A-Z_]+$/);
        assert.ok(cat.CATEGORIAS.includes(c.categoria));
        assert.ok(c.descricao.length > 20);
        const f = cat.montarFrase(c.codigo, { valor: 10, quem: QUEM.usuario('x', 'Fulano'), ondeCodigo: 'CAIXA', tipoCobranca: 'BOLETO', rotuloParcela: 'Parcela 1/2' });
        assert.ok(f.titulo && !/undefined|NaN|\[object/.test(f.titulo + (f.detalhe || '')), `${c.codigo}: ${f.titulo}`);
    }
    // códigos mínimos do contrato nunca podem sumir
    for (const c of ['ASAAS_BOLETO_GERADO', 'ASAAS_PIX_GERADO', 'ASAAS_COBRANCA_PAGA', 'ASAAS_COBRANCA_CANCELADA', 'ASAAS_COBRANCA_ESTORNADA',
        'COBRANCA_ROTA_INCLUIDA_NA_CARGA', 'COBRANCA_ROTA_REGISTRADA', 'COBRANCA_ROTA_NAO_COBRADA', 'PARCELA_BAIXA',
        'PARCELA_BAIXA_AGUARDANDO_BANCO', 'PARCELA_DESCONTO', 'PARCELA_BAIXA_ESTORNADA', 'PARCELA_QUITADA']) {
        assert.ok(cat.EVENTOS[c], `código do contrato ausente: ${c}`);
    }
});

test('criarEvento recusa código fora do catálogo, "onde" inventado e evento sem autor; brl formata como o app', () => {
    const base = { id: 'x', quando: new Date(), quem: QUEM.sistema(), onde: 'CAIXA' };
    assert.throws(() => criarEvento({ ...base, codigo: 'INVENTADO' }), /fora do catálogo/);
    assert.throws(() => criarEvento({ ...base, codigo: 'PARCELA_QUITADA', onde: 'LUA' }), /fora do catálogo/);
    assert.throws(() => criarEvento({ ...base, codigo: 'PARCELA_QUITADA', quem: null }), /quem/);
    assert.equal(cat.brl(1234.5), 'R$ 1.234,50');
    assert.equal(cat.brl(0), 'R$ 0,00');
    assert.equal(QUEM.usuario(null, null).tipo, 'DESCONHECIDO');
});

test('ordenarEventos: só a quitada é reposicionada (logo após cancelamentos dentro de 60 s)', () => {
    const mk = (id, codigo, quando) => ({ id, codigo, quando, _ordem: cat.EVENTOS[codigo].ordem });
    const lista = ordenarEventos([
        mk('q', 'PARCELA_QUITADA', '2026-11-30T20:00:00.000Z'),
        mk('b', 'PARCELA_BAIXA', '2026-11-30T20:00:00.000Z'),
        mk('c', 'ASAAS_COBRANCA_CANCELADA', '2026-11-30T20:00:02.000Z'),
        mk('late', 'ASAAS_COBRANCA_CANCELADA', '2026-11-30T21:00:00.000Z')
    ]);
    assert.deepEqual(lista.map((e) => e.id), ['b', 'c', 'q', 'late']);
});

// ── 8. Carregamento (I/O) com Prisma falso: só leitura, selects sem QR ──────
test('montar(): lê o banco só com findMany/findUnique, nunca seleciona QR/payload; pedido inexistente → null', async () => {
    const chamadas = [];
    const registro = (nome, retorno) => async (args) => { chamadas.push([nome, JSON.stringify(args)]); return typeof retorno === 'function' ? retorno(args) : retorno; };
    const d = cadeia();
    const db = {
        pedido: { findUnique: registro('pedido.findUnique', ({ where }) => (where.id === 'ped1' ? d.pedido : null)) },
        cobrancaAsaas: { findMany: registro('cobrancaAsaas.findMany', d.cobrancasAsaas) },
        conciliacaoGrupoItem: { findMany: registro('conciliacaoGrupoItem.findMany', []) },
        extratoLancamento: { findMany: registro('extratoLancamento.findMany', []) },
        vendedor: { findMany: registro('vendedor.findMany', [PAULA, MARCOS]) }
    };
    const h = await svc.montar('ped1', PERMS_ADMIN, { db });
    assert.equal(h.entidade.numeroExibicao, '#1335');
    assert.equal(h.eventos.length, 6);
    assert.equal(await svc.montar('nao-existe', PERMS_ADMIN, { db }), null);
    const todas = chamadas.map((c) => c.join(' ')).join('\n');
    assert.ok(!/pixPayload|pixQrCodeBase64/.test(todas), 'select nunca pede QR');
    assert.ok(chamadas.every(([n]) => /findUnique|findMany/.test(n)), 'só leitura');
});

// ── 9. asaasService: cancelamento em lote carimba autor e frase ─────────────
const casaCampo = (obj, cond) => Object.entries(cond).every(([k, v]) => (v && typeof v === 'object' && v.in ? v.in.includes(obj[k]) : obj[k] === v));

function comAsaasStub(corpo) {
    const AXIOS = require.resolve('axios');
    const db = { cob: { id: 'cbx', asaasPaymentId: 'pay_x', tipo: 'BOLETO', status: 'EXPIRADO', parcelaId: 'par1', pedidoId: 'ped1', ambiente: 'PRODUCAO' } };
    const http = { delete: async () => ({ data: {} }), get: async () => ({ data: {} }), post: async () => ({ data: {} }), put: async () => ({ data: {} }) };
    const prisma = {
        cobrancaAsaas: {
            findMany: async ({ where }) => (casaCampo(db.cob, { status: where.status, ambiente: where.ambiente, ...(where.parcelaId ? { parcelaId: where.parcelaId } : { pedidoId: where.pedidoId }) }) ? [{ ...db.cob }] : []),
            updateMany: async ({ where, data }) => {
                if (!casaCampo(db.cob, { status: where.status })) return { count: 0 };
                Object.assign(db.cob, data); return { count: 1 };
            }
        }
    };
    const antesKey = process.env.ASAAS_API_KEY;
    process.env.ASAAS_API_KEY = 'aact_chave_de_teste';
    const restAxios = stubModule(AXIOS, { create: () => http, ...http });
    const restDb = stubModule(R('config/database'), prisma);
    limparCacheContendo('asaasService');
    const logOrig = console.log; console.log = () => {};
    return Promise.resolve().then(() => corpo({ svc: require(R('services/asaasService')), db, http })).finally(() => {
        console.log = logOrig;
        restAxios(); restDb(); limparCacheContendo('asaasService');
        if (antesKey === undefined) delete process.env.ASAAS_API_KEY; else process.env.ASAAS_API_KEY = antesKey;
    });
}

test('cancelarCobrancasDaParcela com usuario: grava autor, nome e a frase da causa (antes era descartada)', () => comAsaasStub(async ({ svc: asaasSvc, db }) => {
    const r = await asaasSvc.cancelarCobrancasDaParcela('par1', 'cobrada na rota e baixada no caixa', { usuario: { id: 'u1', nome: 'Paula' } });
    assert.equal(r.canceladas, 1);
    assert.equal(db.cob.status, 'CANCELADO');
    assert.equal(db.cob.canceladoMotivo, 'PARCELA_QUITADA');
    assert.equal(db.cob.canceladoPorId, 'u1');
    assert.equal(db.cob.canceladoPorNome, 'Paula');
    assert.equal(db.cob.canceladoDetalhe, 'cobrada na rota e baixada no caixa');
    assert.ok(db.cob.canceladoEm instanceof Date);
}));

test('cancelarCobrancasDoPedido com usuario: idem; e sem usuario grava só a frase (nunca inventa autor)', () => comAsaasStub(async ({ svc: asaasSvc, db }) => {
    const r = await asaasSvc.cancelarCobrancasDoPedido('ped1', 'conta quitada na conferência do caixa', { usuario: { id: 'u2', nome: 'Marcos' } });
    assert.equal(r.canceladas, 1);
    assert.equal(db.cob.canceladoMotivo, 'PEDIDO_QUITADO');
    assert.equal(db.cob.canceladoPorId, 'u2');
    assert.equal(db.cob.canceladoDetalhe, 'conta quitada na conferência do caixa');
    delete db.cob.canceladoPorId; delete db.cob.canceladoPorNome; db.cob.status = 'PENDENTE';
    await asaasSvc.cancelarCobrancasDaParcela('par1', 'baixa veio do Conta Azul'); // chamada antiga, 2 argumentos
    assert.equal(db.cob.status, 'CANCELADO');
    assert.equal(db.cob.canceladoDetalhe, 'baixa veio do Conta Azul');
    assert.equal(db.cob.canceladoPorId, undefined, 'sem usuário não grava autor');
}));

test('cancelamento segue idempotente: 2ª chamada não encontra aberta; RECEBIDO no meio não vira CANCELADO', () => comAsaasStub(async ({ svc: asaasSvc, db, http }) => {
    const a = await asaasSvc.cancelarCobrancasDaParcela('par1', 'x', { usuario: { id: 'u1', nome: 'Paula' } });
    const b = await asaasSvc.cancelarCobrancasDaParcela('par1', 'x', { usuario: { id: 'u1', nome: 'Paula' } });
    assert.deepEqual([a.canceladas, b.canceladas], [1, 0]);
    db.cob.status = 'PENDENTE'; delete db.cob.canceladoDetalhe;
    http.delete = async () => { db.cob.status = 'RECEBIDO'; return { data: {} }; };
    const warn = console.warn; console.warn = () => {};
    const c = await asaasSvc.cancelarCobrancasDaParcela('par1', 'y', { usuario: { id: 'u1', nome: 'Paula' } });
    console.warn = warn;
    assert.equal(c.canceladas, 0);
    assert.equal(db.cob.status, 'RECEBIDO');
    assert.equal(db.cob.canceladoDetalhe, undefined, 'não carimba cobrança que foi paga');
}));

test('Asaas desligado (sem chave): cancelar não dá erro e não mexe em nada', async () => {
    const antes = process.env.ASAAS_API_KEY; delete process.env.ASAAS_API_KEY;
    limparCacheContendo('asaasService');
    try {
        const s = require(R('services/asaasService'));
        assert.deepEqual(await s.cancelarCobrancasDaParcela('p', 'x', { usuario: { id: 'u', nome: 'n' } }), { canceladas: 0, erros: [] });
        assert.deepEqual(await s.cancelarCobrancasDoPedido('p', 'x', { usuario: { id: 'u', nome: 'n' } }), { canceladas: 0, erros: [] });
    } finally { limparCacheContendo('asaasService'); if (antes !== undefined) process.env.ASAAS_API_KEY = antes; }
});

test('baixa + desconto/devolução gravados no mesmo ato (ms de diferença) quitam juntos: a baixa NÃO é "parcial"', () => {
    const din = linha({ id: 'pgA', valorRecebido: 360.88, origem: 'CAIXA_BAIXA_CA', createdAt: iso('2026-11-30T20:00:00.100Z') });
    const dev = linha({ id: 'pgB', valorRecebido: 0, valorDesconto: 50, origem: 'DEVOLUCAO', createdAt: iso('2026-11-30T20:00:00.300Z') });
    const h = hLinhas([din, dev]);
    assert.equal(por(h, 'PARCELA_BAIXA_PARCIAL').length, 0);
    assert.equal(um(h, 'PARCELA_BAIXA').valor, 360.88);
    assert.equal(um(h, 'PARCELA_QUITADA').vinculos.pagamentoParcelaId, 'pgB', 'quem fechou foi a última linha do ato');
});

test('estorno de uma baixa que levava desconto junto avisa que o desconto também foi desfeito', () => {
    const l = linha({ id: 'pgE', valorRecebido: 80, valorDesconto: 20, origem: 'MANUAL', estornado: true, estornadoEm: iso('2026-11-30T21:00:00Z'), estornadoPorId: MARCOS.id, estornadoPor: MARCOS });
    const e = um(hLinhas([l], { parcela: { status: 'PENDENTE' } }), 'PARCELA_BAIXA_ESTORNADA');
    assert.match(e.detalhe, /Desfez também o desconto de R\$ 20,00/);
    assert.equal(e.dados.descontoDesfeito, 20);
});


// ── 10. Revisão: cancelamento NOVO sem usuário, devolução com autor, regra de 09/2026, baixa legada ──
const cancNovoSemUsuario = (o = {}) => asaas({
    canceladoPorId: null, canceladoPorNome: null, canceladoMotivo: 'PARCELA_QUITADA',
    canceladoDetalhe: 'título quitado (faxina automática)', ...o
});

test('cancelamento NOVO sem usuário (faxina/sync/rotina) = "cancelado automaticamente pelo sistema" (SISTEMA), nunca "antes de guardar o autor"', () => {
    const h = hCancel([], cancNovoSemUsuario());
    const c = um(h, 'ASAAS_COBRANCA_CANCELADA');
    assert.equal(c.quem.tipo, 'SISTEMA');
    assert.equal(c.origemDado, 'REGISTRADO');
    assert.match(c.titulo, /cancelado no Asaas — título quitado \(faxina automática\)/);
    assert.match(c.detalhe, /Cancelado automaticamente pelo sistema/);
    assert.ok(!/antes|antigo|ainda não guardava|não registrado/i.test(c.titulo + c.detalhe));
    assert.ok(!h.lacunas.some((l) => l.codigo === 'CANCELAMENTO_SEM_AUTOR'), 'sem a lacuna de "antes de o sistema guardar"');
});

test('cancelamento novo sem usuário NUNCA deduz autor por janela, mesmo com uma única baixa logo antes (nem em faxina)', () => {
    const pg = linha({ id: 'pgA', valorRecebido: 410.88, createdAt: iso('2026-11-30T19:59:00Z') }); // 3 s antes: dedutor antigo atribuiria à Paula
    for (const detalhe of ['título quitado (faxina automática)', 'baixa veio do Conta Azul']) {
        const c = um(hCancel([pg], cancNovoSemUsuario({ canceladoDetalhe: detalhe })), 'ASAAS_COBRANCA_CANCELADA');
        assert.equal(c.quem.tipo, 'SISTEMA', detalhe);
        assert.equal(c.origemDado, 'REGISTRADO');
        assert.equal(c.dados.autorDeduzido, false);
    }
    assert.equal(svc.deduzirAutorCancelamento(cancNovoSemUsuario(), [pg], new Map([[pg.id, { quem: QUEM.usuario('x', 'Paula') }]])), null);
    // controle: o MESMO cenário sem frase (registro antigo) ainda deduz
    assert.equal(um(hCancel([pg]), 'ASAAS_COBRANCA_CANCELADA').origemDado, 'DEDUZIDO');
});

test('cancelamento de devolução COM autor gravado: mostra o nome de quem registrou a devolução', () => {
    const c = um(hCancel([], asaas({ canceladoMotivo: 'DEVOLUCAO', canceladoDetalhe: 'devolução total do pedido', canceladoPorId: PAULA.id, canceladoPorNome: PAULA.nome })), 'ASAAS_COBRANCA_CANCELADA');
    assert.deepEqual(c.quem, { tipo: 'USUARIO', id: PAULA.id, nome: 'Paula' });
    assert.match(c.titulo, /devolução total do pedido/);
    assert.match(c.detalhe, /Acionado por Paula/);
});

test('canceladoPorId sem nome gravado: resolve o nome pelo cadastro; sem cadastro diz "usuário não identificado" (nunca "autor não registrado")', () => {
    const semNome = cancNovoSemUsuario({ canceladoPorId: MARCOS.id, canceladoPorNome: null });
    const ok = um(hCancel([], semNome), 'ASAAS_COBRANCA_CANCELADA');
    assert.equal(ok.quem.nome, 'Marcos');
    assert.match(ok.detalhe, /Acionado por Marcos/);
    const d = dados({ parcelas: [parcela({ pagamentos: [] })], cobrancasAsaas: [cancNovoSemUsuario({ canceladoPorId: 'v-sumiu', canceladoPorNome: null })] });
    const c = um(svc.construir(d, PERMS_ADMIN), 'ASAAS_COBRANCA_CANCELADA');
    assert.equal(c.quem.tipo, 'USUARIO');
    assert.match(c.detalhe, /usuário não identificado/);
    assert.ok(!/não registrado|autor não/i.test(c.titulo + c.detalhe));
});

test('carregarDados pede o nome de quem cancelou quando só o id foi gravado', async () => {
    const buscados = [];
    const db = {
        pedido: { findUnique: async () => ({ id: 'ped1', numero: 1, especial: false, bonificacao: false, contaReceber: { id: 'c1', status: 'ABERTO', valorTotal: 10, aguardandoConciliacao: false, parcelas: [parcela({ status: 'PENDENTE' })] } }) },
        cobrancaAsaas: { findMany: async () => [cancNovoSemUsuario({ canceladoPorId: 'v-x', canceladoPorNome: null })] },
        conciliacaoGrupoItem: { findMany: async () => [] }, extratoLancamento: { findMany: async () => [] },
        vendedor: { findMany: async ({ where }) => { buscados.push(...where.id.in); return [{ id: 'v-x', nome: 'Beatriz' }]; } }
    };
    const h = await svc.montar('ped1', PERMS_ADMIN, { db });
    assert.ok(buscados.includes('v-x'));
    assert.equal(um(h, 'ASAAS_COBRANCA_CANCELADA').quem.nome, 'Beatriz');
});

test('asaasService.cancelarCobranca (1 cobrança): sempre grava a frase da causa e o autor quando informado', async () => {
    const AXIOS = require.resolve('axios');
    const db = { cob: { id: 'cb9', asaasPaymentId: 'pay_9', tipo: 'BOLETO', status: 'PENDENTE' } };
    const http = { delete: async () => ({ data: {} }), get: async () => ({ data: {} }), post: async () => ({ data: {} }), put: async () => ({ data: {} }) };
    const prisma = { cobrancaAsaas: { findUnique: async () => ({ ...db.cob }), update: async ({ data }) => Object.assign(db.cob, data) } };
    const antesKey = process.env.ASAAS_API_KEY; process.env.ASAAS_API_KEY = 'aact_chave_de_teste';
    const restAxios = stubModule(AXIOS, { create: () => http, ...http });
    const restDb = stubModule(R('config/database'), prisma);
    limparCacheContendo('asaasService');
    try {
        const s = require(R('services/asaasService'));
        await s.cancelarCobranca('cb9', { motivo: 'PEDIDO_CANCELADO', usuario: { id: 'u1', nome: 'Paula' } });
        assert.equal(db.cob.canceladoDetalhe, 'pedido cancelado');
        assert.equal(db.cob.canceladoPorId, 'u1');
        db.cob.status = 'PENDENTE'; delete db.cob.canceladoPorId;
        await s.cancelarCobranca('cb9'); // chamada sem nada (antiga)
        assert.equal(db.cob.canceladoDetalhe, 'cancelado no app', 'registro novo sempre tem frase, para o histórico não chamar de "antigo"');
    } finally {
        restAxios(); restDb(); limparCacheContendo('asaasService');
        if (antesKey === undefined) delete process.env.ASAAS_API_KEY; else process.env.ASAAS_API_KEY = antesKey;
    }
});

test('devolução: o cancelamento do Asaas recebe quem registrou a devolução; falha ao achar o nome NUNCA derruba nada', async () => {
    const chamadas = [];
    const asaasFake = {
        cancelarCobrancasDaParcela: async (id, motivo, opc) => { chamadas.push(['parcela', id, motivo, opc]); return { canceladas: 1, erros: [] }; },
        cancelarCobrancasDoPedido: async (id, motivo, opc) => { chamadas.push(['pedido', id, motivo, opc]); return { canceladas: 0, erros: [] }; }
    };
    let buscaNome = async () => ({ nome: 'Paula (cadastro)' });
    const prisma = { vendedor: { findUnique: (...a) => buscaNome(...a) } };
    const restAsaas = stubModule(R('services/asaasService'), asaasFake);
    const restDb = stubModule(R('config/database'), prisma);
    limparCacheContendo('devolucaoService');
    try {
        const dev = require(R('services/devolucaoService'))._interno;
        // 1) tem o nome em req.user → não consulta o banco
        buscaNome = async () => { throw new Error('não devia consultar'); };
        const a1 = await dev.autorDaDevolucao('u1', { id: 'u1', nome: 'Paula' });
        assert.deepEqual(a1, { id: 'u1', nome: 'Paula' });
        // 2) sem nome → busca no cadastro
        buscaNome = async () => ({ nome: 'Paula (cadastro)' });
        assert.deepEqual(await dev.autorDaDevolucao('u1', {}), { id: 'u1', nome: 'Paula (cadastro)' });
        // 3) a busca do nome FALHA → segue só com o id (a devolução/NF não podem sentir)
        const err = console.error; console.error = () => {};
        buscaNome = async () => { throw new Error('banco lento'); };
        assert.deepEqual(await dev.autorDaDevolucao('u1', {}), { id: 'u1', nome: null });
        console.error = err;
        assert.equal(await dev.autorDaDevolucao(null, null), undefined);
        // 4) o autor chega ao asaasService nas duas varreduras
        await dev.cancelarCobrancasDasParcelas(['par1'], 'devolução total do pedido', a1);
        await dev.cancelarCobrancasDoPedido('ped1', 'devolução total do pedido', a1);
        assert.deepEqual(chamadas.map((c) => [c[0], c[3]]), [['parcela', { usuario: a1 }], ['pedido', { usuario: a1 }]]);
    } finally { restAsaas(); restDb(); limparCacheContendo('devolucaoService'); }
});

// Baixa não-dinheiro informada no Caixa e conciliada no extrato DEPOIS.
const pixConciliado = (criadaEm, conciliadaEm, o = {}) => {
    const pg = linha({ id: 'pgX', valorRecebido: 410.88, origem: 'CAIXA_ROTA', formaPagamento: 'Pix', confirmado: true, createdAt: iso(criadaEm), ...o });
    const lanc = [{ pagamentoParcelaId: 'pgX', id: 'l9', status: 'CONCILIADO', conciliadoAuto: false, conciliadoPorId: MARCOS.id, conciliadoEm: iso(conciliadaEm), comprovanteUrl: 'https://asaas.exemplo/comprovante/9' }];
    return svc.construir(dados({ parcelas: [parcela({ pagamentos: [pg], dataPagamento: iso(criadaEm) })], lancamentos: lanc }), PERMS_ADMIN);
};

test('baixa Pix ANTERIOR à regra de 09/2026, conciliada depois: baixa normal na data dela; a conciliação é só "conferido com o extrato"', () => {
    const h = pixConciliado('2026-08-20T15:00:00Z', '2026-08-25T12:00:00Z');
    assert.equal(por(h, 'PARCELA_BAIXA_AGUARDANDO_BANCO').length, 0, 'não afirma "aguardando o banco"');
    const b = um(h, 'PARCELA_BAIXA');
    assert.equal(b.quando, '2026-08-20T15:00:00.000Z');
    assert.equal(b.onde.codigo, 'CAIXA');
    const q = um(h, 'PARCELA_QUITADA');
    assert.equal(q.quando, '2026-08-20T15:00:00.000Z', 'quitou na data da baixa, não na da conciliação');
    assert.equal(q.onde.codigo, 'CAIXA');
    const c = um(h, 'PARCELA_BAIXA_CONCILIADA');
    assert.equal(c.quando, '2026-08-25T12:00:00.000Z');
    assert.equal(c.dados.soConferencia, true);
    assert.match(c.titulo, /Marcos conferiu R\$ 410,88 com o extrato do banco/);
    assert.match(c.detalhe, /já valia desde o Caixa/);
    assert.deepEqual(c.documentos.map((d) => d.tipo), ['COMPROVANTE']);
    assert.deepEqual(b.documentos, [], 'o comprovante fica só na linha da conferência');
});

test('baixa Pix POSTERIOR à regra de 09/2026, conciliada depois: continua "aguardando o banco" (deduzido) e quita só na conciliação', () => {
    const h = pixConciliado('2026-10-10T15:00:00Z', '2026-10-12T12:00:00Z');
    assert.equal(um(h, 'PARCELA_BAIXA_AGUARDANDO_BANCO').origemDado, 'DEDUZIDO');
    assert.equal(por(h, 'PARCELA_BAIXA').length, 0);
    const c = um(h, 'PARCELA_BAIXA_CONCILIADA');
    assert.equal(c.dados.soConferencia, false);
    assert.match(c.titulo, /confirmou R\$ 410,88 no extrato do banco/);
    assert.equal(um(h, 'PARCELA_QUITADA').quando, '2026-10-12T12:00:00.000Z');
    assert.equal(um(h, 'PARCELA_QUITADA').onde.codigo, 'CONCILIACAO');
});

test('PIX Asaas baixado no Caixa (CAIXA_BAIXA_CA) e conciliado DEPOIS do marco: baixa normal, quitada no dia do Caixa, conciliação = só conferência', () => {
    const h = pixConciliado('2026-10-10T15:00:00Z', '2026-10-12T12:00:00Z', { origem: 'CAIXA_BAIXA_CA', formaPagamento: 'PIX Asaas' });
    assert.equal(por(h, 'PARCELA_BAIXA_AGUARDANDO_BANCO').length, 0, 'não afirma "aguardando o banco"');
    const b = um(h, 'PARCELA_BAIXA');
    assert.equal(b.quando, '2026-10-10T15:00:00.000Z');
    assert.equal(b.onde.codigo, 'CAIXA');
    const q = um(h, 'PARCELA_QUITADA');
    assert.equal(q.quando, '2026-10-10T15:00:00.000Z', 'quitou na data do Caixa, não na da conciliação');
    assert.equal(q.onde.codigo, 'CAIXA');
    const c = um(h, 'PARCELA_BAIXA_CONCILIADA');
    assert.equal(c.dados.soConferencia, true);
    assert.match(c.titulo, /conferiu R\$ 410,88 com o extrato do banco/);
});

test('cartão posterior ao marco, conciliado depois: continua "aguardando o banco"', () => {
    const h = pixConciliado('2026-10-10T15:00:00Z', '2026-10-12T12:00:00Z', { origem: 'CAIXA_BAIXA_CA', formaPagamento: 'Cartão de Crédito' });
    assert.equal(um(h, 'PARCELA_BAIXA_AGUARDANDO_BANCO').origemDado, 'DEDUZIDO');
    assert.equal(por(h, 'PARCELA_BAIXA').length, 0);
    assert.equal(um(h, 'PARCELA_QUITADA').quando, '2026-10-12T12:00:00.000Z');
});

test('marco da regra: baixa criada 1 min antes do marco (07/09/2026 19:03Z) é "antiga"; 1 min depois é "nova"', () => {
    const antes = pixConciliado('2026-09-07T19:02:00Z', '2026-09-08T12:00:00Z');
    assert.equal(por(antes, 'PARCELA_BAIXA_AGUARDANDO_BANCO').length, 0);
    assert.equal(um(antes, 'PARCELA_QUITADA').quando, '2026-09-07T19:02:00.000Z');
    const depois = pixConciliado('2026-09-07T19:04:00Z', '2026-09-08T12:00:00Z');
    assert.equal(por(depois, 'PARCELA_BAIXA_AGUARDANDO_BANCO').length, 1);
    assert.equal(um(depois, 'PARCELA_QUITADA').quando, '2026-09-08T12:00:00.000Z');
});

test('baixa anterior à regra, em dinheiro ou conciliada no mesmo minuto: nenhuma linha de conferência extra', () => {
    const din = svc.construir(dados({ parcelas: [parcela({ pagamentos: [linha({ id: 'pgD', valorRecebido: 410.88, formaPagamento: 'Dinheiro', createdAt: iso('2026-08-20T15:00:00Z') })] })] }), PERMS_ADMIN);
    assert.equal(por(din, 'PARCELA_BAIXA_CONCILIADA').length, 0);
    assert.equal(por(pixConciliado('2026-08-20T15:00:00Z', '2026-08-20T15:01:00Z'), 'PARCELA_BAIXA_CONCILIADA').length, 0);
});

test('parcela legada PAGA/PARCIAL (valorPago > 0, sem linha no ledger): evento DERIVADO "registrada antes do histórico detalhado", sem autor', () => {
    const pago = parcela({ id: 'pL', status: 'PAGO', valorPago: 410.88, formaPagamento: 'Pix', dataPagamento: iso('2026-03-10T15:00:00Z'), pagamentos: [] });
    const h = svc.construir(dados({ parcelas: [pago] }), PERMS_ADMIN);
    const l = um(h, 'PARCELA_BAIXA_LEGADA');
    assert.equal(l.titulo, 'Baixa de R$ 410,88 (Pix) registrada antes do histórico detalhado');
    assert.equal(l.origemDado, 'DERIVADO');
    assert.equal(l.precisao, 'DIA');
    assert.equal(l.quem.tipo, 'DESCONHECIDO');
    assert.equal(l.valor, 410.88);
    assert.equal(l.id, 'parcela:pL:baixa-legada');
    assert.equal(um(h, 'PARCELA_QUITADA').precisao, 'DIA');
    assert.ok(h.lacunas.some((x) => x.codigo === 'QUITACAO_SEM_REGISTRO_DETALHADO'));

    const parcial = parcela({ id: 'pP', status: 'PARCIAL', valorPago: 100, formaPagamento: null, dataPagamento: iso('2026-03-10T15:00:00Z'), pagamentos: [] });
    const hp = svc.construir(dados({ parcelas: [parcial], conta: { status: 'PARCIAL' } }), PERMS_ADMIN);
    assert.match(um(hp, 'PARCELA_BAIXA_LEGADA').titulo, /^Baixa parcial de R\$ 100,00 registrada antes do histórico detalhado$/);
    assert.equal(por(hp, 'PARCELA_QUITADA').length, 0);

    // com ledger, ou sem nada pago: nenhum evento legado
    const comLedger = svc.construir(dados({ parcelas: [parcela({ pagamentos: [linha({ id: 'pgZ', valorRecebido: 410.88 })] })] }), PERMS_ADMIN);
    assert.equal(por(comLedger, 'PARCELA_BAIXA_LEGADA').length, 0);
    const aberta = svc.construir(dados({ parcelas: [parcela({ status: 'PENDENTE', valorPago: null, dataPagamento: null, pagamentos: [] })] }), PERMS_ADMIN);
    assert.equal(por(aberta, 'PARCELA_BAIXA_LEGADA').length, 0);
});

// ── Ajustes do QA (ordem DIA × hora, forma legível, texto do deduzido) ──────
test('ordem: cancelamento/pagamento/estorno só-DIA do mesmo dia NUNCA vem antes da geração da cobrança', () => {
    const gerada = '2026-11-12T17:00:00Z'; // 14:00 em Brasília
    const mesmoDia = '2026-11-12T20:00:00Z';
    for (const [tipo, extra, codigo] of [
        ['BOLETO', { canceladoPorId: null, canceladoPorNome: null, canceladoDetalhe: null, canceladoEm: null }, 'ASAAS_COBRANCA_CANCELADA'],
        ['PIX', { canceladoPorId: null, canceladoPorNome: null, canceladoDetalhe: null, canceladoEm: null }, 'ASAAS_COBRANCA_CANCELADA'],
        ['BOLETO', { status: 'RECEBIDO', recebidoEm: null, canceladoEm: null, canceladoMotivo: null, canceladoDetalhe: null }, 'ASAAS_COBRANCA_PAGA'],
        ['BOLETO', { status: 'ESTORNADO', estornoOk: true, recebidoEm: null, canceladoEm: null, canceladoMotivo: null, canceladoDetalhe: null }, 'ASAAS_COBRANCA_ESTORNADA']
    ]) {
        const h = svc.construir(dados({ cobrancasAsaas: [asaas({ tipo, ...extra, createdAt: iso(gerada), updatedAt: iso(mesmoDia) })] }), PERMS_ADMIN);
        const ger = h.eventos.findIndex((e) => e.codigo === (tipo === 'PIX' ? 'ASAAS_PIX_GERADO' : 'ASAAS_BOLETO_GERADO'));
        const dep = h.eventos.findIndex((e) => e.codigo === codigo);
        assert.ok(ger >= 0 && dep >= 0, `${tipo}/${codigo} presentes`);
        assert.ok(dep > ger, `${codigo} (${tipo}) tem que vir depois da geração`);
        assert.equal(h.eventos[dep].precisao, 'DIA');                 // a hora continua não inventada
        assert.equal(h.eventos[dep].quando, '2026-11-12T03:00:00.000Z');
    }
});

test('ordem: só-DIA de OUTRO dia segue a ordem cronológica; baixa estornada só-DIA vem depois da própria baixa', () => {
    const h = svc.construir(dados({ cobrancasAsaas: [cancAntigo({ canceladoEm: null, createdAt: iso('2026-11-01T12:00:00Z'), updatedAt: iso('2026-11-12T20:00:00Z') })] }), PERMS_ADMIN);
    assert.deepEqual(h.eventos.map((e) => e.codigo).filter((c) => c.startsWith('ASAAS_')), ['ASAAS_BOLETO_GERADO', 'ASAAS_COBRANCA_CANCELADA']);
    const pg = linha({ id: 'pgE', valorRecebido: 100, origem: 'MANUAL', createdAt: iso('2026-11-12T17:00:00Z'), estornado: true, estornadoEm: null });
    const h2 = hLinhas([pg]);
    const cods = h2.eventos.map((e) => e.codigo);
    assert.ok(cods.indexOf('PARCELA_BAIXA_ESTORNADA') > cods.indexOf('PARCELA_BAIXA'));
});

test('forma de pagamento crua vira rótulo legível no título; o valor cru continua em `dados`', () => {
    const casos = [['PIX_PAGAMENTO_INSTANTANEO', 'Pix'], ['DINHEIRO', 'Dinheiro'], ['BOLETO_BANCARIO', 'Boleto'], ['CARTAO_CREDITO', 'Cartão de crédito']];
    for (const [crua, rotulo] of casos) {
        const b = um(hLinhas([linha({ id: 'pgF', valorRecebido: 410.88, origem: 'MANUAL', formaPagamento: crua })]), 'PARCELA_BAIXA');
        assert.match(b.titulo, new RegExp(`\\(${rotulo}\\)`), b.titulo);
        assert.doesNotMatch(b.titulo, /_/);
        assert.equal(b.dados.forma, crua);
    }
    // aguardando o banco (nasce aguardando, mesmo cru) e cobrança em rota
    const ag = um(hLinhas([linha({ id: 'pgG', valorRecebido: 410.88, origem: 'CAIXA_ROTA', formaPagamento: 'PIX_PAGAMENTO_INSTANTANEO', confirmado: false })]), 'PARCELA_BAIXA_AGUARDANDO_BANCO');
    assert.match(ag.titulo, /em pix no Caixa/);
    assert.equal(ag.dados.forma, 'PIX_PAGAMENTO_INSTANTANEO');
    const rota = um(svc.construir(dados({ parcelas: [parcela({ cobrancasRota: [cobrancaRota({ formaPagamentoNome: 'DINHEIRO' })] })] }), PERMS_ADMIN), 'COBRANCA_ROTA_REGISTRADA');
    assert.match(rota.titulo, /em dinheiro na rota/);
    // nome já legível é mantido; vazio some
    assert.equal(cat.formaLegivel('PIX Asaas'), 'PIX Asaas');
    assert.equal(cat.formaLegivel('Cartão de Crédito'), 'Cartão de Crédito');
    assert.equal(cat.formaLegivel(null), null);
});

test('deduzido: nunca "0 min antes" — "no mesmo minuto", singular e plural corretos', () => {
    const frase = (iniciaEm) => um(hCancel([linha({ id: 'pgD0', valorRecebido: 410.88, createdAt: iso(iniciaEm) })]), 'ASAAS_COBRANCA_CANCELADA').detalhe;
    // cancelamento às 20:00:03Z
    const zero = frase('2026-11-30T20:00:00Z');
    assert.match(zero, /no mesmo minuto do cancelamento/);
    assert.doesNotMatch(zero, /\b0 min/);
    assert.match(frase('2026-11-30T19:59:00Z'), /1 minuto antes do cancelamento/);
    assert.match(frase('2026-11-30T19:56:00Z'), /4 minutos antes do cancelamento/);
    assert.match(cat.montarFrase('ASAAS_COBRANCA_CANCELADA', { quem: QUEM.usuario('x', 'Paula'), quemDeduzido: true, minutosAposBaixa: null, valor: 1 }).detalhe, /pouco antes do cancelamento/);
});
