// Cobrança em Rota — baixa no Caixa não pode sair em dobro e o "desfazer" não pode deixar
// duas cobranças ativas nem apagar uma baixada (POST /api/caixa/cobrancas-rota/baixar e
// POST /api/cobrancas-rota/:id/desfazer). Prisma falso em memória — nunca toca banco real.
//
// O banco falso imita o que importa aqui:
//   • transação com ROLLBACK total quando o callback lança;
//   • transações uma de cada vez (é o efeito da trava FOR UPDATE da parcela);
//   • `where` com status/cobradoEm de verdade em updateMany/deleteMany;
//   • uma "barreira" que segura a leitura de fora da transação até as duas requisições
//     terem lido o mesmo estado — é assim que a corrida acontece sempre, não por sorte.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-baixa-rota-0123456789abcd';

const { stubModule } = require('./helpers/mockPrisma');
const { startTestServer } = require('./helpers/httpServer');

const R = (rel) => path.join(__dirname, '..', rel);
const REGISTRADA_EM = new Date('2026-11-30T14:00:00Z');

// ── Banco falso ─────────────────────────────────────────────────────────────────────
let banco, escritas, opcoesTx, canceladasNoAsaas, antesDaTransacao, barreira;

function novoBanco({ parcela = {}, cobrancas = [{}] } = {}) {
    banco = {
        parcelas: [{ id: 'p1', contaReceberId: 'c1', numeroParcela: 1, valor: 100, valorPago: null, valorDescontoTotal: 0, status: 'PENDENTE', ...parcela }],
        contas: [{ id: 'c1', clienteId: 'cli1', pedidoId: null, status: 'ABERTO', aguardandoConciliacao: false }],
        pagamentos: [],
        cobrancas: cobrancas.map((c, i) => ({
            id: `cob${i + 1}`, parcelaId: 'p1', embarqueId: 'emb1', status: 'COBRADA', cobradoPorId: 'mot', cobradoEm: REGISTRADA_EM,
            dataReferencia: '2026-11-30', valorCobrado: 40, formaPagamentoNome: 'Dinheiro', pagamentoParcelaId: null, ...c,
        })),
    };
    escritas = [];
    opcoesTx = [];
    canceladasNoAsaas = [];
    antesDaTransacao = null;
    barreira = null;
}

// Segura as N primeiras leituras de fora da transação até as N chegarem
function esperarLeituras(n) {
    let chegaram = 0, soltar;
    const todas = new Promise((r) => { soltar = r; });
    barreira = async () => {
        if (chegaram >= n) return;
        if (++chegaram === n) soltar();
        await todas;
    };
}

const igual = (a, b) => (a instanceof Date || b instanceof Date
    ? new Date(a).getTime() === new Date(b).getTime()
    : a === b);
const casa = (linha, where = {}) => Object.entries(where).every(([campo, filtro]) => {
    if (filtro && typeof filtro === 'object' && !(filtro instanceof Date)) {
        if ('in' in filtro) return filtro.in.includes(linha[campo]);
        if ('not' in filtro) return linha[campo] !== filtro.not;
        throw new Error(`filtro não imitado: ${campo} ${JSON.stringify(filtro)}`);
    }
    return igual(linha[campo], filtro);
});
const copia = (o) => (o ? { ...o } : o);
const atualizar = (lista, where, data) => {
    const alvos = lista.filter((l) => casa(l, where));
    alvos.forEach((l) => Object.assign(l, data));
    return alvos;
};
const exigirUm = (alvos) => {
    if (!alvos.length) throw Object.assign(new Error('Record to update not found.'), { code: 'P2025' });
    return copia(alvos[0]);
};

function cliente({ naTransacao }) {
    const grava = (nome) => escritas.push(nome);
    return {
        vendedor: { findUnique: async () => ({ permissoes: { admin: true }, ativo: true, agente: false }) },
        contaFinanceira: { findFirst: async () => ({ id: 'caixinha' }), findUnique: async () => ({ id: 'caixinha' }) },
        atendimento: { create: async () => ({}) },
        // Desfazer COBRADA consulta o caixa do dia de quem registrou (Entrega 2): aqui sempre aberto
        appConfig: { findUnique: async () => null, upsert: async () => ({}) },
        caixaDiario: { findUnique: async () => null },
        $queryRaw: async () => { grava('trava'); return []; },
        cobrancaRota: {
            findUnique: async ({ where }) => {
                const c = banco.cobrancas.find((x) => x.id === where.id);
                const parcela = c && banco.parcelas.find((p) => p.id === c.parcelaId);
                const conta = parcela && banco.contas.find((x) => x.id === parcela.contaReceberId);
                const foto = c && { ...c, parcela: { ...parcela, contaReceber: { ...conta, cliente: { Nome: 'Cliente Teste' } } }, cobradoPor: { nome: 'Motorista' } };
                if (!naTransacao && barreira) await barreira();
                return foto || null;
            },
            findFirst: async ({ where }) => {
                const c = banco.cobrancas.find((x) => casa(x, where));
                return c ? { status: c.status, embarque: c.embarqueId ? { numero: 7 } : null } : null;
            },
            updateMany: async ({ where, data }) => { grava('cobrancaRota.updateMany'); return { count: atualizar(banco.cobrancas, where, data).length }; },
            update: async ({ where, data }) => { grava('cobrancaRota.update'); return exigirUm(atualizar(banco.cobrancas, where, data)); },
            delete: async ({ where }) => {
                grava('cobrancaRota.delete');
                const alvo = exigirUm(banco.cobrancas.filter((l) => casa(l, where)));
                banco.cobrancas = banco.cobrancas.filter((l) => l.id !== alvo.id);
                return alvo;
            },
            deleteMany: async ({ where }) => {
                grava('cobrancaRota.deleteMany');
                const antes = banco.cobrancas.length;
                banco.cobrancas = banco.cobrancas.filter((l) => !casa(l, where));
                return { count: antes - banco.cobrancas.length };
            },
        },
        parcela: {
            findUnique: async ({ where }) => copia(banco.parcelas.find((p) => casa(p, where))),
            findMany: async ({ where }) => banco.parcelas.filter((p) => casa(p, where)).map(copia),
            update: async ({ where, data }) => { grava('parcela.update'); return exigirUm(atualizar(banco.parcelas, where, data)); },
        },
        contaReceber: {
            update: async ({ where, data }) => { grava('contaReceber.update'); return exigirUm(atualizar(banco.contas, where, data)); },
        },
        pagamentoParcela: {
            create: async ({ data }) => {
                grava('pagamentoParcela.create');
                const linha = { id: `pg${banco.pagamentos.length + 1}`, ...data };
                banco.pagamentos.push(linha);
                return copia(linha);
            },
        },
    };
}

let fila = Promise.resolve();
const prismaFalso = {
    ...cliente({ naTransacao: false }),
    $transaction: (callback, opcoes) => {
        const rodar = async () => {
            opcoesTx.push(opcoes);
            if (antesDaTransacao) { const mexer = antesDaTransacao; antesDaTransacao = null; mexer(); }
            const foto = structuredClone(banco);
            escritas.push('INICIO');
            try {
                const r = await callback(cliente({ naTransacao: true }));
                escritas.push('COMMIT');
                return r;
            } catch (e) {
                banco = foto;
                escritas.push('ROLLBACK');
                throw e;
            }
        };
        const vez = fila.then(rodar);
        fila = vez.catch(() => {});
        return vez;
    },
};

stubModule(R('config/database.js'), prismaFalso);
stubModule(R('services/asaasService.js'), {
    cancelarCobrancasDaParcela: async (parcelaId) => { canceladasNoAsaas.push({ parcelaId, depoisDoCommit: escritas.includes('COMMIT') }); },
});

const app = express();
app.use(express.json());
app.use('/api/caixa', require(R('routes/caixa.js')));
app.use('/api/cobrancas-rota', require(R('routes/cobrancasRota.js')));

let http;
test.before(async () => { http = await startTestServer(app); });
test.after(async () => { await http.close(); });

const AUTH = { Authorization: `Bearer ${jwt.sign({ id: 'adm', nome: 'Admin' }, process.env.JWT_SECRET)}` };
const baixar = (id = 'cob1') => http.request('POST', '/api/caixa/cobrancas-rota/baixar', { headers: AUTH, body: { ids: [id] } });
const desfazer = (id = 'cob1') => http.request('POST', `/api/cobrancas-rota/${id}/desfazer`, { headers: AUTH, body: {} });
const statusDe = (r) => r.body.resultados[0].status;
const cob = (id = 'cob1') => banco.cobrancas.find((c) => c.id === id);

// ── Baixa ───────────────────────────────────────────────────────────────────────────
for (const [forma, valor, esperado] of [
    ['Dinheiro', 100, { valorPago: 100, status: 'PAGO', confirmado: true }],
    ['Dinheiro', 40, { valorPago: 40, status: 'PARCIAL', confirmado: true }],
    ['Pix', 40, { valorPago: null, status: 'PENDENTE', confirmado: false }],
]) {
    test(`baixa: duas requisições simultâneas na mesma cobrança (${forma} ${valor}) geram UM pagamento`, async () => {
        novoBanco({ cobrancas: [{ valorCobrado: valor, formaPagamentoNome: forma }] });
        esperarLeituras(2); // as duas leem "COBRADA" antes de qualquer gravação
        const respostas = await Promise.all([baixar(), baixar()]);

        assert.deepEqual(respostas.map(statusDe).sort(), ['JA_BAIXADO', 'OK']);
        assert.equal(banco.pagamentos.length, 1);
        assert.equal(banco.pagamentos[0].confirmado, esperado.confirmado);
        assert.equal(banco.parcelas[0].valorPago, esperado.valorPago);
        assert.equal(banco.parcelas[0].status, esperado.status);
        assert.equal(cob().status, 'BAIXADA');
        assert.equal(cob().pagamentoParcelaId, 'pg1');
        assert.equal(cob().aguardandoConciliacao, !esperado.confirmado);
        // Boleto Asaas: cancelado uma única vez, só quando o dinheiro quita, e depois da transação
        const quitou = esperado.status === 'PAGO';
        assert.deepEqual(canceladasNoAsaas, quitou ? [{ parcelaId: 'p1', depoisDoCommit: true }] : []);
    });
}

test('baixa: a primeira escrita da transação é a reserva da cobrança, com timeout generoso', async () => {
    novoBanco();
    const r = await baixar();
    assert.equal(statusDe(r), 'OK');
    const dentro = escritas.slice(escritas.indexOf('INICIO') + 1);
    assert.deepEqual(dentro.slice(0, 2), ['trava', 'cobrancaRota.updateMany']);
    assert.deepEqual(opcoesTx[0], { timeout: 20000, maxWait: 10000 });
    assert.equal(r.body.resultados[0].novoStatusParcela, 'PARCIAL');
    assert.equal(r.body.resultados[0].aguardandoConciliacao, false);
});

test('baixa: registro desfeito entre a leitura e a gravação → ERRO e nada é gravado', async () => {
    for (const mexer of [
        () => Object.assign(cob(), { status: 'PENDENTE', cobradoEm: null }),          // desfeito (da carga)
        () => { banco.cobrancas = []; },                                              // desfeito (avulsa, apagada)
        () => Object.assign(cob(), { cobradoEm: new Date('2026-11-30T15:00:00Z') }),  // desfeito e registrado de novo
    ]) {
        novoBanco();
        antesDaTransacao = mexer;
        const r = await baixar();
        assert.equal(statusDe(r), 'ERRO');
        assert.match(r.body.resultados[0].motivo, /desfeito/);
        assert.equal(banco.pagamentos.length, 0);
        assert.equal(banco.parcelas[0].valorPago, null);
    }
});

test('baixa: duas cobranças do mesmo título somam — valorPago não é sobrescrito', async () => {
    novoBanco({ cobrancas: [{ valorCobrado: 30 }, { valorCobrado: 40 }] });
    esperarLeituras(2);
    const respostas = await Promise.all([baixar('cob1'), baixar('cob2')]);
    assert.deepEqual(respostas.map(statusDe), ['OK', 'OK']);
    assert.equal(banco.parcelas[0].valorPago, 70);
});

test('baixa: segunda cobrança que passa do saldo é recusada e continua COBRADA (rollback total)', async () => {
    novoBanco({ cobrancas: [{ valorCobrado: 60 }, { valorCobrado: 60 }] });
    esperarLeituras(2);
    const respostas = await Promise.all([baixar('cob1'), baixar('cob2')]);
    assert.deepEqual(respostas.map(statusDe).sort(), ['ERRO', 'OK']);
    assert.match(respostas.map((r) => r.body.resultados[0].motivo).find(Boolean), /maior que o saldo/);
    assert.equal(banco.pagamentos.length, 1);
    assert.equal(banco.parcelas[0].valorPago, 60);
    assert.deepEqual(banco.cobrancas.map((c) => c.status).sort(), ['BAIXADA', 'COBRADA']);
});

test('baixa: parcela CANCELADO é recusada — nada é gravado e a cobrança continua COBRADA', async () => {
    for (const formaPagamentoNome of ['Dinheiro', 'Pix']) {
        novoBanco({ parcela: { status: 'CANCELADO' }, cobrancas: [{ formaPagamentoNome }] });
        const r = await baixar();
        assert.equal(statusDe(r), 'ERRO');
        assert.match(r.body.resultados[0].motivo, /cancelado/);
        assert.equal(banco.pagamentos.length, 0);
        assert.equal(banco.parcelas[0].status, 'CANCELADO');
        assert.equal(banco.parcelas[0].valorPago, null);
        assert.equal(banco.contas[0].aguardandoConciliacao, false);
        assert.equal(cob().status, 'COBRADA');
        assert.deepEqual(canceladasNoAsaas, []);
    }
});

// ── Desfazer ────────────────────────────────────────────────────────────────────────
const NAO_COBRADA = { status: 'NAO_COBRADA', valorCobrado: null, formaPagamentoNome: null };

for (const outra of ['PENDENTE', 'COBRADA']) {
    test(`desfazer: não volta para a lista se o título já tem outra cobrança ${outra}`, async () => {
        novoBanco({ cobrancas: [NAO_COBRADA, { status: outra }] });
        const r = await desfazer('cob1');
        assert.equal(r.status, 409);
        assert.equal(r.body.codigo, 'OUTRA_COBRANCA_ATIVA');
        assert.equal(cob('cob1').status, 'NAO_COBRADA');
    });
}

test('desfazer: sem outra ativa (só histórico) volta para PENDENTE, em transação com trava', async () => {
    novoBanco({ cobrancas: [NAO_COBRADA, { status: 'BAIXADA' }] });
    const r = await desfazer('cob1');
    assert.equal(r.status, 200);
    assert.equal(cob('cob1').status, 'PENDENTE');
    assert.equal(cob('cob1').cobradoEm, null);
    assert.equal(escritas[escritas.indexOf('INICIO') + 1], 'trava');
    assert.deepEqual(opcoesTx[0], { timeout: 20000, maxWait: 10000 });
});

test('desfazer: cobrança avulsa COBRADA é apagada', async () => {
    novoBanco({ cobrancas: [{ embarqueId: null }] });
    const r = await desfazer();
    assert.equal(r.status, 200);
    assert.equal(banco.cobrancas.length, 0);
});

test('desfazer: baixada no meio do caminho não é desfeita nem apagada', async () => {
    for (const embarqueId of ['emb1', null]) {
        novoBanco({ cobrancas: [{ embarqueId }] });
        antesDaTransacao = () => Object.assign(cob(), { status: 'BAIXADA' });
        const r = await desfazer();
        assert.equal(r.status, 400);
        assert.equal(r.body.codigo, 'JA_BAIXADA');
        assert.equal(banco.cobrancas.length, 1);
    }
});
