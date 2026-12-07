// "Cadastrar receita" pela Conciliação Bancária (12/2026): entrada do extrato sem venda no app vira
// conta a receber AVULSA já recebida e a linha fica conciliada.
//
// Sem rede e sem banco: Prisma fake em memória que imita o `SELECT … FOR UPDATE` da linha.
// A prova contra o Postgres real (rotas, DRE, contas a receber) está em conciliacaoReceitaBanco.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-e6-0123456789abcdef';
const { stubModule, limparCacheContendo } = require('./helpers/mockPrisma');

const DB_MODULE = path.join(__dirname, '../config/database.js');
const SERVICE = path.join(__dirname, '../services/conciliacaoBancariaService.js');
const CONTA = 'conta-banco';
const CACHE = ['conciliacaoBancariaService', 'categoriaReceitaService', 'categoriaDespesaService', 'receitaAvulsaService', 'financeiroGerencialService'];

function carregar({ linhas = [] } = {}) {
    const db = { linhas, contas: [], parcelas: [], pagamentos: [], audit: [], opcoesTx: [], seq: 0 };
    const id = (p) => `${p}${++db.seq}`;
    const clientes = [{ UUID: 'cli1', Nome: 'Mercado do Zé', NomeFantasia: null }];
    const categorias = [
        { id: 'catR', nome: 'Ressarcimentos e Indenizações', entraNoResultado: true, ativo: true },
        { id: 'catOff', nome: 'Categoria desligada', entraNoResultado: true, ativo: false }
    ];
    const filas = new Map();
    const copia = (o) => (o ? { ...o } : o);
    const modelos = {
        cliente: { findUnique: async ({ where }) => copia(clientes.find((c) => c.UUID === where.UUID) || null) },
        categoriaReceita: { findUnique: async ({ where }) => copia(categorias.find((c) => c.id === where.id) || null) },
        extratoLancamento: {
            findUnique: async ({ where }) => copia(db.linhas.find((l) => l.id === where.id) || null),
            update: async ({ where, data }) => { Object.assign(db.linhas.find((l) => l.id === where.id), data); },
            updateMany: async ({ where, data }) => {
                const ls = db.linhas.filter((l) => Object.entries(where).every(([k, v]) => l[k] === v));
                ls.forEach((l) => Object.assign(l, data));
                return { count: ls.length };
            }
        },
        contaReceber: {
            create: async ({ data }) => {
                const { parcelas, ...resto } = data;
                const conta = { id: id('cr'), aguardandoConciliacao: false, ...resto };
                db.contas.push(conta);
                const ps = parcelas.create.map((p) => {
                    const np = { id: id('par'), contaReceberId: conta.id, status: 'PENDENTE', ...p };
                    db.parcelas.push(np);
                    return np;
                });
                return { ...conta, parcelas: ps.map(copia) };
            },
            update: async ({ where, data }) => { Object.assign(db.contas.find((c) => c.id === where.id), data); }
        },
        parcela: {
            findUnique: async ({ where }) => {
                const p = db.parcelas.find((x) => x.id === where.id);
                return p ? { ...p, pagamentos: db.pagamentos.filter((g) => g.parcelaId === p.id && !g.estornado) } : null;
            },
            findMany: async ({ where }) => db.parcelas.filter((p) => p.contaReceberId === where.contaReceberId).map(copia),
            update: async ({ where, data }) => {
                const p = db.parcelas.find((x) => x.id === where.id);
                for (const [k, v] of Object.entries(data)) if (v !== undefined) p[k] = v;
            },
            updateMany: async ({ where, data }) => {
                const ps = db.parcelas.filter((p) => p.contaReceberId === where.contaReceberId);
                ps.forEach((p) => Object.assign(p, data));
                return { count: ps.length };
            }
        },
        pagamentoParcela: {
            create: async ({ data }) => { const g = { id: id('pg'), estornado: false, confirmado: true, valorDesconto: 0, ...data }; db.pagamentos.push(g); return copia(g); },
            count: async () => 0,
            findMany: async ({ where }) => db.pagamentos.filter((g) => !g.estornado
                && db.parcelas.find((p) => p.id === g.parcelaId)?.contaReceberId === where.parcela.contaReceberId).map((g) => ({ id: g.id })),
            updateMany: async ({ where, data }) => {
                const gs = db.pagamentos.filter((g) => where.id.in.includes(g.id));
                gs.forEach((g) => Object.assign(g, data));
                return { count: gs.length };
            },
            findUnique: async ({ where }) => {
                const g = db.pagamentos.find((x) => x.id === where.id);
                if (!g) return null;
                const p = db.parcelas.find((x) => x.id === g.parcelaId);
                const conta = db.contas.find((c) => c.id === p.contaReceberId);
                const cli = clientes.find((c) => c.UUID === conta.clienteId);
                const cat = categorias.find((c) => c.id === conta.categoriaReceitaId);
                return { ...g, parcela: { contaReceberId: conta.id, contaReceber: { origem: conta.origem, descricao: conta.descricao, cliente: cli || null, categoriaReceita: cat || null } } };
            }
        },
        conciliacaoGrupo: { findMany: async () => [] },
        conciliacaoGrupoItem: { findUnique: async () => null },
        transferenciaConta: { deleteMany: async () => ({ count: 0 }) },
        auditLog: { create: async ({ data }) => { db.audit.push(data); return data; } }
    };
    const prisma = {
        ...modelos,
        $transaction: async (fn, opts) => {
            db.opcoesTx.push(opts);
            const tx = { ...modelos, liberar: [] };
            tx.$queryRaw = async (strings, ...vals) => {
                if (!/extrato_lancamentos/.test(strings.join('?'))) return [];
                const anterior = filas.get(vals[0]) || Promise.resolve();
                let soltar;
                const atual = new Promise((r) => { soltar = r; });
                filas.set(vals[0], anterior.then(() => atual));
                await anterior;
                tx.liberar.push(soltar);
                return [];
            };
            try { return await fn(tx); } finally { tx.liberar.forEach((f) => f()); }
        }
    };
    const restDb = stubModule(DB_MODULE, prisma);
    limparCacheContendo(...CACHE);
    const svc = require(SERVICE);
    return { db, svc, restaurar: () => { restDb(); limparCacheContendo(...CACHE); } };
}

const linha = (over = {}) => ({
    id: 'l1', contaFinanceiraCaId: CONTA, tipo: 'CREDITO', status: 'PENDENTE', valor: 812.4, data: new Date('2026-11-18T15:00:00Z'),
    descricao: 'Pix recebido SEGURADORA', checkNum: 'E99', refNum: null, pagamentoParcelaId: null, pagamentoParcelaPagarId: null, ...over
});
const corpo = (over = {}) => ({
    lancamentoId: 'l1', clienteId: 'cli1', descricao: 'Ressarcimento do seguro', categoriaReceitaId: 'catR',
    competencia: '2026-10', metodoPagamento: 'Pix', userId: 'u1', user: { id: 'u1', nome: 'Ana' }, ...over
});
const rejeita = (p, status, codigo, msg) => assert.rejects(p, (e) => {
    assert.equal(e.status, status, e.message);
    if (codigo) assert.equal(e.codigo, codigo);
    if (msg) assert.match(e.message, msg);
    return true;
});

test('normalizarMetodoReceita: aceita código, rótulo e apelido; desconhecida é recusada', () => {
    const { svc, restaurar } = carregar();
    try {
        const f = svc.normalizarMetodoReceita;
        const casos = {
            Pix: 'PIX_PAGAMENTO_INSTANTANEO', pix: 'PIX_PAGAMENTO_INSTANTANEO', PIX_PAGAMENTO_INSTANTANEO: 'PIX_PAGAMENTO_INSTANTANEO',
            Boleto: 'BOLETO_BANCARIO', 'Boleto bancário': 'BOLETO_BANCARIO', 'Transferência': 'TRANSFERENCIA_BANCARIA', TED: 'TRANSFERENCIA_BANCARIA',
            'Transferência bancária': 'TRANSFERENCIA_BANCARIA', Dinheiro: 'DINHEIRO', 'Depósito': 'DEPOSITO_BANCARIO', Cheque: 'CHEQUE',
            'Cartão de crédito': 'CARTAO_CREDITO', 'Cartão Débito': 'CARTAO_DEBITO'
        };
        for (const [entrada, esperado] of Object.entries(casos)) assert.equal(f(entrada), esperado, entrada);
        for (const ruim of ['', null, 'fiado', 'Cartão', 'constructor', '__proto__']) assert.equal(f(ruim), null, String(ruim));
    } finally { restaurar(); }
});

test('crédito vira conta a receber AVULSA, QUITADA e conciliada, com data/valor/banco da linha', async () => {
    const { db, svc, restaurar } = carregar({ linhas: [linha()] });
    try {
        const r = await svc.criarReceitaDoLancamento(corpo());
        assert.deepEqual(Object.keys(r).sort(), ['clienteId', 'contaReceberId', 'lancamentoId', 'message', 'pagamentoParcelaId', 'parcelaId', 'status']);
        assert.equal(r.status, 'CONCILIADO');
        const [conta] = db.contas; const [parcela] = db.parcelas; const [pag] = db.pagamentos;
        assert.equal(conta.status, 'QUITADO');
        assert.equal(conta.origem, 'RECEITA_AVULSA');
        assert.equal(conta.pedidoId, undefined, 'sem pedido/venda');
        assert.equal(conta.valorTotal, 812.4);
        assert.equal(conta.descricao, 'Ressarcimento do seguro');
        assert.equal(conta.competencia.toISOString().slice(0, 10), '2026-10-01');
        assert.equal(parcela.status, 'PAGO');
        assert.equal(parcela.valorPago, 812.4);
        assert.equal(parcela.dataPagamento.getTime(), db.linhas[0].data.getTime(), 'data da linha, não a de agora');
        assert.equal(parcela.contaFinanceiraCaId, CONTA);
        assert.equal(parcela.formaPagamento, 'PIX_PAGAMENTO_INSTANTANEO');
        assert.equal(parcela.baixadoPorId, 'u1');
        assert.equal(pag.origem, 'CONCILIACAO');
        assert.equal(pag.contaFinanceiraCaId, CONTA);
        assert.equal(pag.caixaDiarioId, undefined, 'não passa pelo Caixa');
        assert.match(pag.observacao, /pela conciliação bancária.*E99/);
        assert.equal(db.linhas[0].status, 'CONCILIADO');
        assert.equal(db.linhas[0].pagamentoParcelaId, pag.id);
        assert.deepEqual(db.opcoesTx, [{ timeout: 20000, maxWait: 10000 }]);
        assert.equal(db.audit.filter((a) => a.acao === 'CADASTRAR_RECEITA_E_CONCILIAR').length, 1);
    } finally { restaurar(); }
});

test('débito é recusado (400), linha inexistente 404, tratada 409, campos inválidos 400 — nada é criado', async () => {
    const { db, svc, restaurar } = carregar({ linhas: [linha(), linha({ id: 'deb', tipo: 'DEBITO' }), linha({ id: 'ign', status: 'IGNORADO' })] });
    try {
        await rejeita(svc.criarReceitaDoLancamento(corpo({ lancamentoId: 'deb' })), 400, 'LINHA_NAO_E_CREDITO');
        await rejeita(svc.criarReceitaDoLancamento(corpo({ lancamentoId: 'nada' })), 404);
        await rejeita(svc.criarReceitaDoLancamento(corpo({ lancamentoId: 'ign' })), 409, 'LINHA_JA_TRATADA');
        for (const [over, msg] of [
            [{ descricao: ' ' }, /histórico/i], [{ clienteId: '' }, /cliente/i], [{ clienteId: 'x' }, /Cliente não encontrado/],
            [{ categoriaReceitaId: '' }, /categoria/i], [{ categoriaReceitaId: 'x' }, /Categoria/], [{ categoriaReceitaId: 'catOff' }, /Categoria/],
            [{ competencia: '2026-13' }, /competência/i], [{ metodoPagamento: '' }, /forma/i], [{ metodoPagamento: 'fiado' }, /inválida/i]
        ]) await rejeita(svc.criarReceitaDoLancamento(corpo(over)), 400, null, msg);
        assert.equal(db.contas.length, 0);
        assert.equal(db.pagamentos.length, 0);
        assert.ok(db.linhas.every((l) => l.pagamentoParcelaId === null));
    } finally { restaurar(); }
});

test('3 chamadas simultâneas na mesma linha criam UMA receita; as outras recebem 409', async () => {
    const { db, svc, restaurar } = carregar({ linhas: [linha()] });
    try {
        const rs = await Promise.allSettled([1, 2, 3].map(() => svc.criarReceitaDoLancamento(corpo())));
        assert.equal(rs.filter((r) => r.status === 'fulfilled').length, 1);
        assert.deepEqual(rs.filter((r) => r.status === 'rejected').map((r) => r.reason.codigo), ['LINHA_JA_TRATADA', 'LINHA_JA_TRATADA']);
        assert.equal(db.contas.length, 1);
    } finally { restaurar(); }
});

test('desfazer: sem ação/MANTER só solta; ESTORNAR exige motivo e CANCELA (nunca volta a ficar em aberto)', async () => {
    const { db, svc, restaurar } = carregar({ linhas: [linha()] });
    const U = { id: 'u1', nome: 'Ana' };
    try {
        const r = await svc.criarReceitaDoLancamento(corpo());
        const info = await svc.desfazerInfo('l1');
        assert.equal(info.regra, 'ESCOLHER');
        assert.equal(info.tipoBaixa, 'RECEITA_AVULSA');
        assert.equal(info.emGrupo, false);
        assert.equal(info.motivoBloqueio, null);
        assert.deepEqual(info.baixas[0], {
            pagamentoId: r.pagamentoParcelaId, contaReceberId: r.contaReceberId, parcelaId: r.parcelaId, valor: 812.4, juros: 0, multa: 0,
            cliente: 'Mercado do Zé', descricao: 'Ressarcimento do seguro', categoria: 'Ressarcimentos e Indenizações',
            criadaPelaConciliacao: true, podeEstornar: true, motivoBloqueio: null
        });

        const solto = await svc.desfazer({ lancamentoId: 'l1', user: U });
        assert.equal(solto.estornadas, 0);
        assert.equal(db.linhas[0].status, 'PENDENTE');
        assert.equal(db.contas[0].status, 'QUITADO');
        assert.equal(db.pagamentos[0].estornado, false);

        Object.assign(db.linhas[0], { status: 'CONCILIADO', pagamentoParcelaId: r.pagamentoParcelaId });
        await rejeita(svc.desfazer({ lancamentoId: 'l1', user: U, acao: 'ESTORNAR_BAIXA' }), 400, null, /motivo/i);
        const est = await svc.desfazer({ lancamentoId: 'l1', user: U, acao: 'ESTORNAR_BAIXA', motivo: 'era venda' });
        assert.equal(est.ok, true);
        assert.equal(est.estornadas, 1);
        assert.equal(db.linhas[0].status, 'PENDENTE');
        assert.equal(db.linhas[0].pagamentoParcelaId, null);
        assert.equal(db.pagamentos[0].estornado, true);
        assert.equal(db.parcelas[0].status, 'CANCELADO');
        assert.equal(db.contas[0].status, 'CANCELADO');
    } finally { restaurar(); }
});

test('DRE: receita avulsa fica em "outras receitas" — faturamento e margem de contribuição idênticos', () => {
    const { restaurar } = carregar();
    try {
        const { montarDre } = require('../services/financeiroGerencialService');
        const args = [
            ['2026-10', '2026-11'],
            [{ mes: '2026-10', origem: 'FATURADO', total: 1000 }, { mes: '2026-11', origem: 'ESPECIAL', total: 500 }],
            [{ mes: '2026-10', total: 50 }],
            [{ mes: '2026-10', categoria: 'Energia', valor: 200 }],
            () => 'OPERACIONAL'
        ];
        const antes = montarDre(...args);
        const depois = montarDre(...args, {
            outrasReceitas: [
                { mes: '2026-10', categoriaId: 'catR', nome: 'Ressarcimentos', entraNoResultado: true, valor: 300 },
                { mes: '2026-10', categoriaId: 'catS', nome: 'Saldo anterior', entraNoResultado: false, valor: 900 },
                { mes: '2025-01', categoriaId: 'catR', nome: 'Ressarcimentos', entraNoResultado: true, valor: 7 }
            ]
        });
        assert.deepEqual(depois.receita, antes.receita);
        assert.deepEqual(depois.fixoVariavel, antes.fixoVariavel);
        assert.deepEqual(depois.despesas, antes.despesas);
        assert.deepEqual(antes.outrasReceitas, { categorias: [], total: { valores: [0, 0], total: 0 }, totalNoResultado: { valores: [0, 0], total: 0 } });
        assert.deepEqual(depois.outrasReceitas.total, { valores: [1200, 0], total: 1200 });
        assert.deepEqual(depois.outrasReceitas.totalNoResultado, { valores: [300, 0], total: 300 });
        assert.deepEqual(depois.outrasReceitas.categorias.map((c) => [c.id, c.total, c.entraNoResultado]), [['catS', 900, false], ['catR', 300, true]]);
        assert.deepEqual(depois.resultado.valores, [antes.resultado.valores[0] + 300, antes.resultado.valores[1]]);
    } finally { restaurar(); }
});
