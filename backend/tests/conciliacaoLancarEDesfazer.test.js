// E6 — "Lançar pela conciliação": lançar-e-conciliar (anti-duplicidade), forma sugerida pelo banco,
// fornecedor pelo CNPJ (com dígito verificador) e o "Desfazer" único (manter / estornar).
//
// Sem rede e sem banco: o Prisma é um fake em memória que IMITA o que importa aqui — o
// `SELECT … FOR UPDATE` (quem chega depois espera o 1º terminar a transação) e o lock consultivo
// por documento. Assim a ordem "travar → reler → decidir" do service é exercitada de verdade.
// (A prova contra o Postgres real está em conciliacaoLancarBanco.test.js, que só roda com
// E6_TEST_DATABASE_URL.)
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-e6-0123456789abcdef';

const { stubModule, limparCacheContendo } = require('./helpers/mockPrisma');

const DB_MODULE = path.join(__dirname, '../config/database.js');
const SYNC_MODULE = path.join(__dirname, '../services/contasPagarCaSyncService.js');
const SERVICE = path.join(__dirname, '../services/conciliacaoBancariaService.js');

const CONTA = 'conta-banco';
const METODOS = [
    { value: 'PIX_PAGAMENTO_INSTANTANEO', label: 'Pix' },
    { value: 'TRANSFERENCIA_BANCARIA', label: 'Transferência bancária' },
    { value: 'BOLETO_BANCARIO', label: 'Boleto bancário' }
];
// CNPJ válido (DV conferido) e um de 14 dígitos que NÃO fecha o DV (código do PIX)
const CNPJ_OK = '11222333000181';
const CNPJ_RUIM = '12345678901234';

function criarBanco(seed = {}) {
    const db = {
        linhas: seed.linhas || [], fornecedores: seed.fornecedores || [], contas: [], parcelas: [], pagamentos: seed.pagamentos || [],
        categorias: [], audit: [], opcoesTx: [], seq: 0, recalculos: []
    };
    const id = (p) => `${p}${++db.seq}`;
    const filas = new Map();

    async function travar(tx, chave) {
        if (tx.chaves.has(chave)) return;
        tx.chaves.add(chave);
        const anterior = filas.get(chave) || Promise.resolve();
        let liberar;
        const atual = new Promise((r) => { liberar = r; });
        filas.set(chave, anterior.then(() => atual));
        await anterior;
        tx.liberar.push(liberar);
    }
    const eq = (reg, where = {}) => Object.entries(where).every(([k, v]) => {
        if (v && Array.isArray(v.in)) return v.in.includes(reg[k]);
        if (v && typeof v === 'object' && !(v instanceof Date)) return true; // outros filtros: o teste não depende deles
        return reg[k] === v;
    });
    const copia = (o) => (o ? { ...o } : o);

    const modelos = {
        extratoLancamento: {
            findUnique: async ({ where }) => copia(db.linhas.find((l) => l.id === where.id) || null),
            update: async ({ where, data }) => { Object.assign(db.linhas.find((l) => l.id === where.id), data); },
            updateMany: async ({ where, data }) => {
                const ls = db.linhas.filter((l) => eq(l, where));
                ls.forEach((l) => Object.assign(l, data));
                return { count: ls.length };
            }
        },
        conciliacaoGrupo: { findMany: async () => [] },
        conciliacaoGrupoItem: { findUnique: async () => null },
        transferenciaConta: { deleteMany: async () => ({ count: 0 }) },
        categoriaDespesa: {
            findMany: async ({ where }) => db.categorias.filter((c) => (where?.nome?.in || []).includes(c.nome)),
            findUnique: async ({ where }) => db.categorias.find((c) => c.id === where.id || c.nome === where.nome) || null,
            create: async ({ data }) => { const c = { id: id('cat'), ...data }; db.categorias.push(c); return c; }
        },
        fornecedor: {
            findMany: async ({ where }) => {
                const w = where?.cnpjCpf;
                let r = db.fornecedores;
                if (w?.contains) r = r.filter((f) => (f.cnpjCpf || '').toUpperCase().includes(String(w.contains).toUpperCase()));
                else if (w?.in) r = r.filter((f) => w.in.includes(f.cnpjCpf));
                else if (w?.not === null) r = r.filter((f) => f.cnpjCpf != null);
                return r.map(copia);
            },
            findUnique: async ({ where }) => copia(db.fornecedores.find((f) => f.id === where.id) || null),
            create: async ({ data }) => { const f = { id: id('forn'), criadoEm: new Date(), ...data }; db.fornecedores.push(f); return copia(f); }
        },
        contaPagar: {
            create: async ({ data }) => {
                const { parcelas, ...resto } = data;
                const conta = { id: id('conta'), ...resto };
                db.contas.push(conta);
                const ps = (parcelas?.create || []).map((p) => { const np = { id: id('parc'), contaPagarId: conta.id, status: 'PENDENTE', ...p }; db.parcelas.push(np); return np; });
                return { ...conta, parcelas: ps };
            }
        },
        pagamentoParcelaPagar: {
            create: async ({ data }) => { const p = { id: id('pag'), estornado: false, ...data }; db.pagamentos.push(p); return copia(p); },
            findUnique: async ({ where }) => copia(db.pagamentos.find((p) => p.id === where.id) || null),
            findMany: async ({ where }) => db.pagamentos.filter((p) => (where?.id?.in || []).includes(p.id)).map((p) => {
                const parc = db.parcelas.find((x) => x.id === p.parcelaPagarId);
                const conta = db.contas.find((c) => c.id === parc?.contaPagarId);
                const forn = db.fornecedores.find((f) => f.id === conta?.fornecedorId);
                return {
                    ...p,
                    parcelaPagar: parc ? { numeroParcela: parc.numeroParcela, contaPagar: { id: conta?.id, descricao: conta?.descricao, numeroNota: conta?.numeroNota, fornecedor: forn || null, _count: { parcelas: 1 } } } : null
                };
            }),
            updateMany: async ({ where, data }) => {
                const ps = db.pagamentos.filter((p) => eq(p, where));
                ps.forEach((p) => Object.assign(p, data));
                return { count: ps.length };
            }
        },
        parcelaPagar: { findMany: async () => [] },
        pagamentoParcela: { findUnique: async () => null }, // crédito conciliado: o desfazer olha se a baixa é de receita avulsa
        auditLog: { create: async ({ data }) => { db.audit.push(data); return data; } }
    };

    db.prisma = {
        ...modelos,
        $transaction: async (fn, opts) => {
            db.opcoesTx.push(opts);
            const tx = { ...modelos, chaves: new Set(), liberar: [] };
            tx.$queryRaw = async (strings, ...vals) => {
                const txt = strings.join('?');
                if (/FOR UPDATE/i.test(txt) && /extrato_lancamentos/.test(txt)) await travar(tx, `L:${vals[0]}`);
                else if (/FOR UPDATE/i.test(txt) && /parcelas_pagar/.test(txt)) await travar(tx, `P:${vals[0]}`);
                return [];
            };
            tx.$executeRaw = async (strings, ...vals) => {
                if (/pg_advisory_xact_lock/.test(strings.join('?'))) await travar(tx, `A:${vals[0]}`);
                return 0;
            };
            try { return await fn(tx); } finally { tx.liberar.forEach((f) => f()); }
        }
    };
    return db;
}

function carregar(seed) {
    const db = criarBanco(seed);
    const fakeSync = {
        METODOS_PAGAMENTO_BAIXA: METODOS,
        METODOS_BAIXA_VALIDOS: new Set(METODOS.map((m) => m.value)),
        recalcularParcelaEConta: async (tx, parcelaId) => {
            db.recalculos.push(parcelaId);
            const parc = db.parcelas.find((p) => p.id === parcelaId);
            if (!parc) return null;
            const vivo = db.pagamentos.filter((p) => p.parcelaPagarId === parcelaId && !p.estornado);
            const pago = vivo.reduce((s, p) => s + Number(p.valorPago), 0);
            parc.status = pago >= Number(parc.valor) - 0.005 ? 'PAGO' : (pago > 0 ? 'PARCIAL' : 'PENDENTE');
            return { statusParcela: parc.status };
        }
    };
    const restDb = stubModule(DB_MODULE, db.prisma);
    const restSync = stubModule(SYNC_MODULE, fakeSync);
    limparCacheContendo('conciliacaoBancariaService', 'categoriaDespesaService');
    const svc = require(SERVICE);
    return { db, svc, restaurar: () => { restDb(); restSync(); limparCacheContendo('conciliacaoBancariaService', 'categoriaDespesaService'); } };
}

const linha = (over = {}) => ({
    id: 'l1', contaFinanceiraCaId: CONTA, tipo: 'DEBITO', status: 'PENDENTE', valor: 1500.5, data: new Date('2026-11-28T15:00:00Z'),
    descricao: 'Pagamento Pix 11.222.333/0001-81 CELESC', checkNum: 'E1234567890ABC', refNum: null,
    pagamentoParcelaId: null, pagamentoParcelaPagarId: null, conciliadoAuto: false, conciliadoPorId: null, conciliadoEm: null, ...over
});
const corpo = (over = {}) => ({
    lancamentoId: 'l1', fornecedorNovo: 'CELESC', descricao: 'Energia de outubro', categoria: 'Energia',
    competencia: '2026-10-15', metodoPagamento: 'PIX_PAGAMENTO_INSTANTANEO', userId: 'u1', user: { id: 'u1', nome: 'Ana' }, ...over
});
const rejeita = async (p, { status, codigo, msg }) => {
    await assert.rejects(p, (e) => {
        if (status) assert.equal(e.status, status, `status esperado ${status}, veio ${e.status} (${e.message})`);
        if (codigo) assert.equal(e.codigo, codigo);
        if (msg) assert.match(e.message, msg);
        return true;
    });
};

// ───────────────────────── sugerirFormaPagamento ─────────────────────────

test('sugerirFormaPagamento: PIX nunca vira boleto; TED/DOC/transferência; boleto; sem pista = null', () => {
    const { svc, restaurar } = carregar();
    try {
        const f = svc.sugerirFormaPagamento;
        assert.equal(f('Pagamento Pix 55.666.777/0001-88 CELESC'), 'PIX_PAGAMENTO_INSTANTANEO');
        assert.equal(f('PIX ENVIADO'), 'PIX_PAGAMENTO_INSTANTANEO');
        assert.equal(f('LIQUIDACAO COBRANÇA 123'), null, '"cobrança" sozinho não é pix');
        assert.equal(f('DÉB.TÍTULO COBRANÇA'), 'BOLETO_BANCARIO', 'boleto do banco não vira pix');
        assert.equal(f('PAGTO COBRANCA DE TITULO 123'), 'BOLETO_BANCARIO');
        assert.equal(f('qualquer coisa', 'BILL_PAYMENT'), 'BOLETO_BANCARIO');
        assert.equal(f('PAGAMENTO DE CONTA CELESC'), 'BOLETO_BANCARIO');
        assert.equal(f('PIX COBRANCA'), 'PIX_PAGAMENTO_INSTANTANEO');
        assert.equal(f('x', 'PIX'), 'PIX_PAGAMENTO_INSTANTANEO');
        assert.equal(f('Transferência Pix para fulano'), 'PIX_PAGAMENTO_INSTANTANEO', 'Pix vence "transferência"');
        assert.equal(f('TED ENVIADA FORNECEDOR'), 'TRANSFERENCIA_BANCARIA');
        assert.equal(f('DOC enviado'), 'TRANSFERENCIA_BANCARIA');
        assert.equal(f('Transferência entre contas'), 'TRANSFERENCIA_BANCARIA');
        assert.equal(f('qualquer coisa', 'XFER'), 'TRANSFERENCIA_BANCARIA', 'usa também o tipo do OFX');
        assert.equal(f('DÉB.TIT.COMPE EFETIVADO'), 'BOLETO_BANCARIO');
        assert.equal(f('Pagamento de boleto'), 'BOLETO_BANCARIO');
        assert.equal(f('INSTITUTO DE ESTUDOS'), null, '"tit" dentro de palavra não é boleto');
        assert.equal(f('TARIFA MANUTENCAO'), null);
        assert.equal(f(''), null);
        assert.equal(f(null, null), null);
    } finally { restaurar(); }
});

// ───────────────────────── pistas: fornecedor pelo CNPJ ─────────────────────────

test('pistasDeDebito: CNPJ válido casa o fornecedor (id + nome); 14 dígitos sem DV não vira CNPJ; devolve formaSugerida', async () => {
    const forn = [{ id: 'f-celesc', cnpjCpf: CNPJ_OK, razaoSocial: 'CELESC DISTRIBUICAO S.A', nomeFantasia: null, criadoEm: new Date('2026-01-01') }];
    const { svc, restaurar } = carregar({ fornecedores: forn });
    try {
        const ok = linha({ id: 'a', descricao: 'Pagamento Pix 11.222.333/0001-81 CELESC' });
        const ruim = linha({ id: 'b', descricao: `Pagamento Pix ${CNPJ_RUIM}`, nome: null });
        const boleto = linha({ id: 'c', descricao: 'DÉB.TIT.COMPE EFETIVADO' });
        const pistas = await svc.pistasDeDebito([ok, ruim, boleto]);

        const a = pistas.get('a');
        assert.equal(a.documento, CNPJ_OK);
        assert.equal(a.documentoValido, true);
        assert.equal(a.fornecedorDoDocumento, 'CELESC DISTRIBUICAO S.A');
        assert.equal(a.fornecedorDoDocumentoId, 'f-celesc');
        assert.equal(a.formaSugerida, 'PIX_PAGAMENTO_INSTANTANEO');

        const b = pistas.get('b');
        assert.equal(b.documentoValido, false, 'o código do PIX parece CNPJ mas o dígito verificador não fecha');
        assert.equal(b.fornecedorDoDocumentoId, null);
        assert.equal(b.formaSugerida, 'PIX_PAGAMENTO_INSTANTANEO');

        const c = pistas.get('c');
        assert.equal(c.documento, null);
        assert.equal(c.documentoValido, false);
        assert.equal(c.formaSugerida, 'BOLETO_BANCARIO');
        // campos que já existiam continuam lá (nada renomeado)
        for (const k of ['documento', 'documentoParcial', 'fornecedorDoDocumento', 'fornecedorProvavel', 'textoBeneficiario', 'abertasExatas', 'parcelasAbertas']) assert.ok(k in a, k);
    } finally { restaurar(); }
});

// ───────────────────────── lançar e conciliar ─────────────────────────

test('G1: 3 chamadas SIMULTÂNEAS na mesma linha → 1×criada, 2×409 LINHA_JA_TRATADA; 1 conta, 1 baixa, 1 fornecedor; linha CONCILIADA', async () => {
    const { db, svc, restaurar } = carregar({ linhas: [linha()] });
    try {
        const rs = await Promise.allSettled([1, 2, 3].map(() => svc.criarDespesaDoLancamento(corpo({ fornecedorNovoDocumento: '11.222.333/0001-81' }))));
        const ok = rs.filter((r) => r.status === 'fulfilled');
        const falhas = rs.filter((r) => r.status === 'rejected');
        assert.equal(ok.length, 1);
        assert.equal(falhas.length, 2);
        for (const f of falhas) { assert.equal(f.reason.status, 409); assert.equal(f.reason.codigo, 'LINHA_JA_TRATADA'); }
        assert.equal(db.contas.length, 1);
        assert.equal(db.parcelas.length, 1);
        assert.equal(db.pagamentos.length, 1);
        assert.equal(db.fornecedores.length, 1);
        const l = db.linhas[0];
        assert.equal(l.status, 'CONCILIADO');
        assert.equal(l.pagamentoParcelaPagarId, db.pagamentos[0].id);
        assert.equal(l.conciliadoPorId, 'u1');
        assert.ok(l.conciliadoEm instanceof Date);
        assert.equal(db.audit.filter((a) => a.acao === 'LANCAR_E_CONCILIAR').length, 1, 'um registro de quem lançou');
        assert.ok(db.opcoesTx.every((o) => o && o.timeout === 20000 && o.maxWait === 10000), 'transação com timeout/maxWait');
        const r = ok[0].value;
        assert.equal(r.status, 'CONCILIADO');
        assert.equal(r.lancamentoId, 'l1');
        assert.equal(r.contaPagarId, db.contas[0].id);
        assert.equal(r.pagamentoParcelaPagarId, db.pagamentos[0].id);
        assert.equal(r.fornecedorId, db.fornecedores[0].id);
        assert.equal(r.fornecedorReaproveitado, false);
        assert.match(r.message, /1\.500,50/);
    } finally { restaurar(); }
});

test('forma, nota e documento do banco: PIX → nº da nota vazio, código do banco na observação da baixa; nada vai ao Conta Azul', async () => {
    const { db, svc, restaurar } = carregar({ linhas: [linha()] });
    try {
        await svc.criarDespesaDoLancamento(corpo({ numeroNota: '  ', observacoes: 'ref. outubro' }));
        const conta = db.contas[0];
        const pag = db.pagamentos[0];
        assert.equal(conta.numeroNota, null, 'o código do PIX NÃO é número da nota');
        assert.match(pag.observacao, /Doc\. do banco: E1234567890ABC/);
        assert.equal(pag.formaPagamento, 'PIX_PAGAMENTO_INSTANTANEO');
        assert.equal(conta.statusEnvioCA, 'NAO_ENVIAR');
        assert.equal(pag.statusEnvioCA, 'NAO_ENVIAR');
        assert.equal(db.fornecedores[0].statusEnvioCA, 'NAO_ENVIAR');
        assert.equal(Number(pag.valorPago), 1500.5);
        assert.equal(pag.contaFinanceiraCaId, CONTA);
        assert.equal(conta.competencia.toISOString().slice(0, 10), '2026-10-01', 'competência sempre no dia 1');
        assert.equal(conta.categoria, 'Energia');
        assert.ok(conta.categoriaDespesaId, 'categoria resolvida para o id');
        assert.match(conta.observacoes, /ref\. outubro/);
    } finally { restaurar(); }
});

test('numeroNota digitado pelo usuário é gravado; documentoBanco informado vence o da linha', async () => {
    const { db, svc, restaurar } = carregar({ linhas: [linha()] });
    try {
        await svc.criarDespesaDoLancamento(corpo({ numeroNota: 'NF 4521', documentoBanco: 'DOC-77' }));
        assert.equal(db.contas[0].numeroNota, 'NF 4521');
        assert.match(db.pagamentos[0].observacao, /Doc\. do banco: DOC-77/);
    } finally { restaurar(); }
});

test('juros e multa: parcela = extrato − juros − multa; baixa guarda juros/multa; soma ≥ valor → 400', async () => {
    const { db, svc, restaurar } = carregar({ linhas: [linha({ id: 'l1', valor: 1000 }), linha({ id: 'l2', valor: 100 })] });
    try {
        await svc.criarDespesaDoLancamento(corpo({ juros: 30, multa: 20 }));
        assert.equal(Number(db.parcelas[0].valor), 950);
        assert.equal(Number(db.pagamentos[0].juros), 30);
        assert.equal(Number(db.pagamentos[0].multa), 20);
        await rejeita(svc.criarDespesaDoLancamento(corpo({ lancamentoId: 'l2', juros: 60, multa: 40 })), { status: 400, msg: /maiores ou iguais/ });
        assert.equal(db.linhas[1].status, 'PENDENTE');
        await rejeita(svc.criarDespesaDoLancamento(corpo({ lancamentoId: 'l2', juros: -5 })), { status: 400, msg: /inválido/ });
    } finally { restaurar(); }
});

test('categoria e competência são obrigatórias; forma inválida/ausente, fornecedor ausente e descrição ausente → 400 sem criar nada', async () => {
    const { db, svc, restaurar } = carregar({ linhas: [linha()] });
    try {
        await rejeita(svc.criarDespesaDoLancamento(corpo({ categoria: '' })), { status: 400, msg: /categoria/i });
        await rejeita(svc.criarDespesaDoLancamento(corpo({ categoria: 'Sem categoria' })), { status: 400, msg: /categoria/i });
        await rejeita(svc.criarDespesaDoLancamento(corpo({ competencia: '' })), { status: 400, msg: /compet/i });
        await rejeita(svc.criarDespesaDoLancamento(corpo({ competencia: '2026-13-01' })), { status: 400, msg: /compet/i });
        await rejeita(svc.criarDespesaDoLancamento(corpo({ metodoPagamento: '' })), { status: 400, msg: /forma/i });
        await rejeita(svc.criarDespesaDoLancamento(corpo({ metodoPagamento: 'BITCOIN' })), { status: 400, msg: /forma/i });
        await rejeita(svc.criarDespesaDoLancamento(corpo({ fornecedorNovo: '' })), { status: 400, msg: /fornecedor/i });
        await rejeita(svc.criarDespesaDoLancamento(corpo({ descricao: ' ' })), { status: 400, msg: /descri/i });
        assert.equal(db.contas.length + db.pagamentos.length + db.fornecedores.length, 0);
        assert.equal(db.linhas[0].status, 'PENDENTE');
        // competência no formato do mês (YYYY-MM) também vale
        await svc.criarDespesaDoLancamento(corpo({ competencia: '2026-10' }));
        assert.equal(db.contas[0].competencia.toISOString().slice(0, 10), '2026-10-01');
    } finally { restaurar(); }
});

test('linha inexistente → 404; linha já conciliada/ignorada ou ENTRADA → 409 LINHA_JA_TRATADA, sem criar nada', async () => {
    const { db, svc, restaurar } = carregar({ linhas: [linha({ id: 'conc', status: 'CONCILIADO' }), linha({ id: 'ign', status: 'IGNORADO' }), linha({ id: 'cred', tipo: 'CREDITO' })] });
    try {
        await rejeita(svc.criarDespesaDoLancamento(corpo({ lancamentoId: 'nada' })), { status: 404 });
        for (const id of ['conc', 'ign', 'cred']) await rejeita(svc.criarDespesaDoLancamento(corpo({ lancamentoId: id })), { status: 409, codigo: 'LINHA_JA_TRATADA' });
        assert.equal(db.contas.length + db.pagamentos.length + db.fornecedores.length, 0);
    } finally { restaurar(); }
});

test('fornecedor novo: CNPJ válido nasce com CNPJ (só dígitos); o 2º PIX do mesmo CNPJ REAPROVEITA, mesmo que o nome digitado seja outro', async () => {
    const { db, svc, restaurar } = carregar({ linhas: [linha({ id: 'l1' }), linha({ id: 'l2' })] });
    try {
        const a = await svc.criarDespesaDoLancamento(corpo({ lancamentoId: 'l1', fornecedorNovo: 'CELESC', fornecedorNovoDocumento: '11.222.333/0001-81' }));
        assert.equal(db.fornecedores.length, 1);
        assert.equal(db.fornecedores[0].cnpjCpf, CNPJ_OK);
        assert.equal(a.fornecedorReaproveitado, false);
        const b = await svc.criarDespesaDoLancamento(corpo({ lancamentoId: 'l2', fornecedorNovo: 'Celesc Distribuição', fornecedorNovoDocumento: CNPJ_OK }));
        assert.equal(db.fornecedores.length, 1, 'não nasce o 2º fornecedor');
        assert.equal(b.fornecedorReaproveitado, true);
        assert.equal(b.fornecedorId, a.fornecedorId);
        assert.equal(db.contas[1].fornecedorId, a.fornecedorId);
    } finally { restaurar(); }
});

test('fornecedor antigo com CNPJ pontuado também é reaproveitado (compara normalizado)', async () => {
    const { db, svc, restaurar } = carregar({
        linhas: [linha()],
        fornecedores: [{ id: 'f-velho', cnpjCpf: '11.222.333/0001-81', razaoSocial: 'CELESC ANTIGA', criadoEm: new Date('2025-01-01') }]
    });
    try {
        const r = await svc.criarDespesaDoLancamento(corpo({ fornecedorNovoDocumento: CNPJ_OK }));
        assert.equal(r.fornecedorId, 'f-velho');
        assert.equal(r.fornecedorReaproveitado, true);
        assert.equal(db.fornecedores.length, 1);
    } finally { restaurar(); }
});

test('CNPJ/CPF sem dígito verificador (código do PIX) NÃO vira documento do fornecedor → 400; sem documento o fornecedor nasce só com nome', async () => {
    const { db, svc, restaurar } = carregar({ linhas: [linha({ id: 'l1' }), linha({ id: 'l2' })] });
    try {
        await rejeita(svc.criarDespesaDoLancamento(corpo({ fornecedorNovoDocumento: CNPJ_RUIM })), { status: 400, msg: /inválido|dígito/i });
        assert.equal(db.fornecedores.length, 0);
        assert.equal(db.linhas[0].status, 'PENDENTE');
        await svc.criarDespesaDoLancamento(corpo({ lancamentoId: 'l2' }));
        assert.equal(db.fornecedores[0].cnpjCpf, null);
    } finally { restaurar(); }
});

test('mesmo CNPJ novo em 3 linhas DIFERENTES ao mesmo tempo → 1 fornecedor só (lock por documento)', async () => {
    const { db, svc, restaurar } = carregar({ linhas: [linha({ id: 'l1' }), linha({ id: 'l2' }), linha({ id: 'l3' })] });
    try {
        const rs = await Promise.all(['l1', 'l2', 'l3'].map((id) => svc.criarDespesaDoLancamento(corpo({ lancamentoId: id, fornecedorNovoDocumento: CNPJ_OK }))));
        assert.equal(db.fornecedores.length, 1);
        assert.equal(rs.filter((r) => r.fornecedorReaproveitado).length, 2);
        assert.equal(new Set(rs.map((r) => r.fornecedorId)).size, 1);
        assert.equal(db.contas.length, 3);
    } finally { restaurar(); }
});

test('fornecedorId que não existe → 400 (e nada fica criado)', async () => {
    const { db, svc, restaurar } = carregar({ linhas: [linha()] });
    try {
        await rejeita(svc.criarDespesaDoLancamento(corpo({ fornecedorId: 'fantasma', fornecedorNovo: null })), { status: 400, msg: /fornecedor/i });
        assert.equal(db.contas.length, 0);
    } finally { restaurar(); }
});

test('falha no registro de auditoria NÃO desfaz o lançamento (log fora da transação)', async () => {
    const { db, svc, restaurar } = carregar({ linhas: [linha()] });
    const orig = db.prisma.auditLog.create;
    db.prisma.auditLog.create = async () => { throw new Error('banco do log fora do ar'); };
    const log = console.error; console.error = () => { };
    try {
        const r = await svc.criarDespesaDoLancamento(corpo());
        assert.equal(r.status, 'CONCILIADO');
        assert.equal(db.linhas[0].status, 'CONCILIADO');
    } finally { console.error = log; db.prisma.auditLog.create = orig; restaurar(); }
});

// ───────────────────────── desfazer ─────────────────────────

/** Linha de saída já conciliada 1↔1 com uma baixa MANUAL (como a que o "Lançar e conciliar" cria). */
function cenarioConciliado(origem = 'MANUAL') {
    return {
        linhas: [linha({ id: 'l1', status: 'CONCILIADO', pagamentoParcelaPagarId: 'pag1', conciliadoPorId: 'u1', conciliadoEm: new Date() })],
        pagamentos: [{ id: 'pag1', parcelaPagarId: 'parc1', valorPago: 1500.5, juros: 0, multa: 0, origem, estornado: false, observacao: 'Baixa criada pela conciliação bancária (Pix).' }],
        extra: (db) => { db.parcelas.push({ id: 'parc1', contaPagarId: 'c1', numeroParcela: 1, valor: 1500.5, status: 'PAGO' }); db.contas.push({ id: 'c1', descricao: 'Energia', fornecedorId: null }); }
    };
}
function carregarConciliado(origem) {
    const seed = cenarioConciliado(origem);
    const c = carregar(seed);
    seed.extra(c.db);
    return c;
}
const U = { id: 'u9', nome: 'Beto' };

test('desfazer MANTER_BAIXA: linha volta a pendente, a baixa continua paga, registro com quem e motivo', async () => {
    const { db, svc, restaurar } = carregarConciliado();
    try {
        const r = await svc.desfazer({ lancamentoId: 'l1', user: U, acao: 'MANTER_BAIXA', motivo: 'conciliei na linha errada' });
        assert.equal(r.ok, true);
        assert.equal(r.estornadas, 0);
        assert.equal(db.linhas[0].status, 'PENDENTE');
        assert.equal(db.linhas[0].pagamentoParcelaPagarId, null);
        assert.equal(db.linhas[0].conciliadoPorId, null);
        assert.equal(db.pagamentos[0].estornado, false);
        assert.equal(db.parcelas[0].status, 'PAGO');
        const a = db.audit.find((x) => x.acao === 'CONCILIACAO_DESFEITA');
        const d = JSON.parse(a.detalhes);
        assert.equal(a.usuarioId, 'u9');
        assert.equal(a.usuarioNome, 'Beto');
        assert.equal(d.acao, 'MANTER_BAIXA');
        assert.equal(d.motivo, 'conciliei na linha errada');
        assert.equal(d.baixaEstornada, false);
        assert.equal(d.valor, 1500.5);
    } finally { restaurar(); }
});

test('desfazer SEM acao (app antigo/agente): efeito de sempre (só solta a linha) e registra "sem escolha"', async () => {
    const { db, svc, restaurar } = carregarConciliado();
    try {
        const r = await svc.desfazer({ lancamentoId: 'l1', user: U });
        assert.equal(r.message, 'Lançamento voltou para pendente.');
        assert.equal(db.linhas[0].status, 'PENDENTE');
        assert.equal(db.pagamentos[0].estornado, false);
        const d = JSON.parse(db.audit.find((x) => x.acao === 'CONCILIACAO_DESFEITA').detalhes);
        assert.equal(d.semEscolha, true);
        assert.match(d.motivo, /sem escolha/);
    } finally { restaurar(); }
});

test('desfazer ESTORNAR_BAIXA: linha pendente, baixa estornada, título volta a "em aberto", despesa NÃO cancelada, registro', async () => {
    const { db, svc, restaurar } = carregarConciliado();
    try {
        const r = await svc.desfazer({ lancamentoId: 'l1', user: U, acao: 'ESTORNAR_BAIXA', motivo: 'paguei em duplicidade' });
        assert.equal(r.estornadas, 1);
        assert.match(r.message, /1\.500,50.*estornada/);
        assert.equal(db.linhas[0].status, 'PENDENTE');
        assert.equal(db.linhas[0].pagamentoParcelaPagarId, null);
        assert.equal(db.pagamentos[0].estornado, true);
        assert.equal(db.pagamentos[0].estornadoPorId, 'u9');
        assert.ok(db.pagamentos[0].estornadoEm instanceof Date);
        assert.equal(db.parcelas[0].status, 'PENDENTE', 'recalculou: volta a em aberto');
        assert.equal(db.contas[0].status, undefined, 'a conta não foi cancelada');
        const d = JSON.parse(db.audit.find((x) => x.acao === 'CONCILIACAO_DESFEITA').detalhes);
        assert.equal(d.acao, 'ESTORNAR_BAIXA');
        assert.equal(d.motivo, 'paguei em duplicidade');
        assert.equal(d.baixaEstornada, true);
        assert.ok(db.opcoesTx.every((o) => o && o.timeout === 20000 && o.maxWait === 10000));
    } finally { restaurar(); }
});

test('desfazer com acao exige MOTIVO (400) e acao desconhecida é recusada; nada muda', async () => {
    const { db, svc, restaurar } = carregarConciliado();
    try {
        await rejeita(svc.desfazer({ lancamentoId: 'l1', user: U, acao: 'ESTORNAR_BAIXA', motivo: '  ' }), { status: 400, msg: /motivo/i });
        await rejeita(svc.desfazer({ lancamentoId: 'l1', user: U, acao: 'MANTER_BAIXA' }), { status: 400, msg: /motivo/i });
        await rejeita(svc.desfazer({ lancamentoId: 'l1', user: U, acao: 'APAGAR_TUDO', motivo: 'x' }), { status: 400, msg: /inválida/i });
        assert.equal(db.linhas[0].status, 'CONCILIADO');
        assert.equal(db.pagamentos[0].estornado, false);
        assert.equal(db.audit.length, 0);
    } finally { restaurar(); }
});

test('desfazer ESTORNAR_BAIXA SIMULTÂNEO (3 cliques): estorna UMA vez; as outras recebem 409 ou "nada para desfazer"', async () => {
    const { db, svc, restaurar } = carregarConciliado();
    try {
        const rs = await Promise.allSettled([1, 2, 3].map(() => svc.desfazer({ lancamentoId: 'l1', user: U, acao: 'ESTORNAR_BAIXA', motivo: 'teste' })));
        assert.equal(rs.filter((r) => r.status === 'fulfilled').length, 1);
        for (const r of rs.filter((x) => x.status === 'rejected')) assert.ok([400, 409].includes(r.reason.status), r.reason.message);
        assert.equal(db.pagamentos[0].estornado, true);
        assert.equal(db.recalculos.length, 1, 'recalculou a parcela uma única vez');
        assert.equal(db.audit.filter((a) => a.acao === 'CONCILIACAO_DESFEITA').length, 1);
        assert.equal(db.linhas[0].status, 'PENDENTE');
    } finally { restaurar(); }
});

test('linha mudou entre a leitura e o estorno (outra pessoa conciliou de novo com OUTRA baixa) → 409 e a baixa NÃO é estornada', async () => {
    const { db, svc, restaurar } = carregarConciliado();
    try {
        // simula a corrida: no instante em que a transação trava a linha, ela já aponta para outra baixa
        const orig = db.prisma.$transaction;
        db.prisma.$transaction = async (fn, o) => { db.linhas[0].pagamentoParcelaPagarId = 'pag-outra'; return orig(fn, o); };
        await rejeita(svc.desfazer({ lancamentoId: 'l1', user: U, acao: 'ESTORNAR_BAIXA', motivo: 'teste' }), { status: 409, msg: /mudou/ });
        assert.equal(db.pagamentos[0].estornado, false);
        assert.equal(db.audit.length, 0);
    } finally { restaurar(); }
});

test('baixa IMPORTADA do Conta Azul: "Estornar" é recusado com explicação; "Manter" funciona', async () => {
    for (const origem of ['IMPORTADO_CA', 'CA']) {
        const { db, svc, restaurar } = carregarConciliado(origem);
        try {
            await rejeita(svc.desfazer({ lancamentoId: 'l1', user: U, acao: 'ESTORNAR_BAIXA', motivo: 'x' }), { status: 400, msg: /Conta Azul/ });
            assert.equal(db.pagamentos[0].estornado, false);
            assert.equal(db.linhas[0].status, 'CONCILIADO');
            const info = await svc.desfazerInfo('l1');
            assert.equal(info.baixas[0].podeEstornar, false);
            assert.match(info.baixas[0].motivoBloqueio, /Conta Azul/);
            const r = await svc.desfazer({ lancamentoId: 'l1', user: U, acao: 'MANTER_BAIXA', motivo: 'só soltar' });
            assert.equal(r.ok, true);
            assert.equal(db.linhas[0].status, 'PENDENTE');
        } finally { restaurar(); }
    }
});

test('desfazerInfo: ESCOLHER num débito simples (contrato dos campos); SIMPLES em crédito, ignorada e pendente', async () => {
    const seed = cenarioConciliado();
    seed.linhas.push(linha({ id: 'cred', tipo: 'CREDITO', status: 'CONCILIADO', pagamentoParcelaId: 'x' }), linha({ id: 'ign', status: 'IGNORADO' }), linha({ id: 'pen' }));
    const { db, svc, restaurar } = carregar(seed);
    seed.extra(db);
    db.fornecedores.push({ id: 'f1', razaoSocial: 'CELESC', nomeFantasia: null });
    db.contas[0].fornecedorId = 'f1'; db.contas[0].numeroNota = 'NF 9';
    try {
        const info = await svc.desfazerInfo('l1');
        assert.equal(info.regra, 'ESCOLHER');
        assert.equal(info.lancamentoId, 'l1');
        assert.equal(info.tipo, 'DEBITO');
        assert.equal(info.status, 'CONCILIADO');
        assert.equal(info.baixas.length, 1);
        assert.deepEqual(Object.keys(info.baixas[0]).sort(), ['contaPagarId', 'criadaPelaConciliacao', 'descricao', 'fornecedor', 'juros', 'motivoBloqueio', 'multa', 'numeroNota', 'origem', 'parcela', 'parcelaPagarId', 'pagamentoId', 'podeEstornar', 'valor'].sort());
        assert.equal(info.baixas[0].criadaPelaConciliacao, true);
        assert.equal(info.baixas[0].podeEstornar, true);
        assert.equal(info.baixas[0].motivoBloqueio, null);
        assert.equal(info.baixas[0].fornecedor, 'CELESC');
        assert.equal(info.baixas[0].parcela, '1/1');
        assert.equal(info.baixas[0].valor, 1500.5);
        for (const id of ['cred', 'ign', 'pen']) {
            const i = await svc.desfazerInfo(id);
            assert.equal(i.regra, 'SIMPLES', id);
            assert.deepEqual(i.baixas, []);
        }
        await rejeita(svc.desfazerInfo('nada'), { status: 404 });
    } finally { restaurar(); }
});

test('crédito / ignorada: desfazer continua como sempre (acao é ignorada, sem motivo, sem estorno)', async () => {
    const { db, svc, restaurar } = carregar({
        linhas: [
            linha({ id: 'cred', tipo: 'CREDITO', status: 'CONCILIADO', pagamentoParcelaId: 'bx', conciliadoPorId: 'u1' }),
            linha({ id: 'ign', status: 'IGNORADO', obs: 'tarifa' })
        ]
    });
    try {
        const a = await svc.desfazer({ lancamentoId: 'cred', user: U, acao: 'ESTORNAR_BAIXA' });
        assert.equal(a.message, 'Lançamento voltou para pendente.');
        assert.equal(db.linhas[0].status, 'PENDENTE');
        assert.equal(db.linhas[0].pagamentoParcelaId, null);
        await svc.desfazer({ lancamentoId: 'ign', user: U });
        assert.equal(db.linhas[1].status, 'PENDENTE');
        assert.equal(db.audit.length, 2, 'agora todo desfazer deixa registro (crédito e ignorada), sem mudar o efeito');
        assert.deepEqual(db.audit.map((x) => JSON.parse(x.detalhes).oQueEra), ['recebimento', 'ignorada']);
        await rejeita(svc.desfazer({ lancamentoId: 'cred', user: U }), { status: 400, msg: /Nada para desfazer/ });
    } finally { restaurar(); }
});

// ───────────────────────── ressalvas do revisor (E6) ─────────────────────────

test('desfazerInfo: emGrupo + efeito verdadeiro em cada caso (grupo de tarifa, crédito, ignorada, transferência, vários títulos, importada)', async () => {
    const seed = cenarioConciliado();
    seed.linhas.push(
        linha({ id: 'cred', tipo: 'CREDITO', status: 'CONCILIADO', pagamentoParcelaId: 'x' }),
        linha({ id: 'ign', status: 'IGNORADO' }),
        linha({ id: 'trf', status: 'TRANSFERENCIA' }),
        linha({ id: 'pen' }),
        linha({ id: 'tar', status: 'CONCILIADO' }), linha({ id: 'tar2', status: 'CONCILIADO' }),
        linha({ id: 'gcred', tipo: 'CREDITO', status: 'CONCILIADO' })
    );
    const { db, svc, restaurar } = carregar(seed);
    seed.extra(db);
    db.fornecedores.push({ id: 'f1', razaoSocial: 'CELESC', nomeFantasia: null });
    db.contas[0].fornecedorId = 'f1';
    // grupo g1 (com despesa de tarifa) com duas linhas; grupo g2 só de crédito, sem despesa de tarifa
    const itens = [{ extratoLancamentoId: 'tar', grupoId: 'g1' }, { extratoLancamentoId: 'tar2', grupoId: 'g1' }, { extratoLancamentoId: 'gcred', grupoId: 'g2' }];
    db.prisma.conciliacaoGrupoItem = {
        findUnique: async ({ where }) => itens.find((i) => i.extratoLancamentoId === where.extratoLancamentoId) || null,
        findMany: async ({ where }) => itens.filter((i) => i.grupoId === where.grupoId)
    };
    db.prisma.contaPagar.findFirst = async ({ where }) => (where.observacoes.contains.includes('g1') ? { id: 'desp-tarifa' } : null);
    try {
        const esc = await svc.desfazerInfo('l1');
        assert.equal(esc.emGrupo, false);
        assert.match(esc.efeito, /Manter a baixa.*continua paga.*Estornar a baixa.*não é cancelada/);

        const tar = await svc.desfazerInfo('tar');
        assert.equal(tar.emGrupo, true);
        assert.match(tar.efeito, /grupo inteiro.*2 linhas.*A despesa da tarifa criada por este lançamento será cancelada/);

        const gc = await svc.desfazerInfo('gcred');
        assert.equal(gc.emGrupo, true);
        assert.doesNotMatch(gc.efeito, /tarifa/);

        const cred = await svc.desfazerInfo('cred');
        assert.equal(cred.emGrupo, false);
        assert.equal(cred.efeito, 'A linha volta a pendente; nenhum pagamento é estornado.');
        assert.match((await svc.desfazerInfo('ign')).efeito, /deixa de ser ignorada/);
        assert.match((await svc.desfazerInfo('trf')).efeito, /transferência.*apagada/);
        assert.match((await svc.desfazerInfo('pen')).efeito, /já está pendente/);

        // baixa importada: só manter
        db.pagamentos[0].origem = 'IMPORTADO_CA';
        assert.match((await svc.desfazerInfo('l1')).efeito, /só pode ser mantida/);
        for (const r of [esc, tar, cred]) assert.ok(['lancamentoId', 'tipo', 'status', 'regra', 'baixas'].every((k) => k in r), 'campos antigos preservados');
    } finally { restaurar(); }
});

test('desfazerInfo: vários títulos (SO_ESTORNAR) diz quantas baixas serão estornadas', async () => {
    const seed = cenarioConciliado();
    const { db, svc, restaurar } = carregar(seed);
    seed.extra(db);
    db.fornecedores.push({ id: 'f1', razaoSocial: 'CELESC', nomeFantasia: null });
    db.linhas[0].status = 'PARCIAL';
    db.prisma.conciliacaoGrupo = { findMany: async () => [{ itens: [{ pagamentoParcelaPagarId: db.pagamentos[0].id }] }] };
    try {
        const info = await svc.desfazerInfo('l1');
        assert.equal(info.regra, 'SO_ESTORNAR');
        assert.equal(info.emGrupo, false);
        assert.match(info.efeito, /A baixa criada por esta conciliação será estornada/);
    } finally { restaurar(); }
});

test('criar-despesa com a assinatura da tela velha (sem competência + nº da nota = documento do banco) → 400 ATUALIZE_O_APP; outras faltas seguem com a mensagem de sempre', async () => {
    const { db, svc, restaurar } = carregar({ linhas: [linha()] });
    try {
        await rejeita(svc.criarDespesaDoLancamento(corpo({ competencia: undefined, numeroNota: 'E1234567890ABC' })),
            { status: 400, codigo: 'ATUALIZE_O_APP', msg: /^Esta tela está desatualizada\. Atualize o app \(ícone de atualizar\) e tente de novo\.$/ });
        // sem competência mas com nº de nota DIGITADO (diferente do banco): mensagem antiga
        await rejeita(svc.criarDespesaDoLancamento(corpo({ competencia: '', numeroNota: 'NF 77' })), { status: 400, msg: /compet/i });
        // sem competência e sem nº da nota: mensagem antiga
        await rejeita(svc.criarDespesaDoLancamento(corpo({ competencia: undefined })), { status: 400, msg: /compet/i });
        // com competência, o nº da nota igual ao do banco continua valendo (tela nova)
        await svc.criarDespesaDoLancamento(corpo({ numeroNota: 'E1234567890ABC' }));
        assert.equal(db.linhas[0].status, 'CONCILIADO');
    } finally { restaurar(); }
});

test('titulosPagarAbertos sem "de": o corte de 500 preserva os MAIS PRÓXIMOS da data de referência; com "de" mantém vencimento ascendente', async () => {
    const { db, svc, restaurar } = carregar({ linhas: [] });
    // 600 parcelas, 1 por dia de 2024-01-01 em diante (já ordenadas por vencimento asc, como o banco devolveria)
    const base = Date.parse('2024-01-01T12:00:00Z');
    const parcelas = Array.from({ length: 600 }, (_, i) => ({
        id: `p${i}`, contaPagarId: `c${i}`, numeroParcela: 1, valor: 10, status: 'PENDENTE', pagamentos: [],
        dataVencimento: new Date(base + i * 86400000), contaPagar: { descricao: 'x', fornecedor: null }
    }));
    db.prisma.parcelaPagar = {
        findMany: async () => parcelas,
        groupBy: async () => []
    };
    try {
        const ate = new Date(base + 599 * 86400000).toISOString().slice(0, 10);
        const r = await svc.titulosPagarAbertos({ ate });
        assert.equal(r.total, 600);
        assert.equal(r.titulos.length, 500);
        assert.equal(r.truncado, true);
        assert.equal(r.titulos[0].vencimento, ate, 'o mais próximo de "ate" vem primeiro');
        assert.ok(r.titulos.some((t) => t.vencimento === ate), 'o mais recente NÃO foi cortado');
        assert.ok(!r.titulos.some((t) => t.vencimento === '2024-01-01'), 'o mais antigo é que foi cortado');
        // com "de": comportamento anterior (ordem do banco, corta o fim)
        const c = await svc.titulosPagarAbertos({ de: '2024-01-01', ate });
        assert.equal(c.titulos[0].vencimento, '2024-01-01');
    } finally { restaurar(); }
});

test('titulosPagarAbertos: "referencia" ordena por |vencimento − referência| (empate: vencido antes do futuro) e valida a data', async () => {
    const { db, svc, restaurar } = carregar({ linhas: [] });
    const mk = (id, ymdStr) => ({
        id, contaPagarId: `c-${id}`, numeroParcela: 1, valor: 10, status: 'PENDENTE', pagamentos: [],
        dataVencimento: new Date(`${ymdStr}T12:00:00Z`), contaPagar: { descricao: id, fornecedor: null }
    });
    // ordem do banco (vencimento asc); referência = 2024-03-10; ate = 2024-03-25 (pagamento + 15 dias)
    const parcelas = [mk('a', '2024-02-20'), mk('b', '2024-03-05'), mk('c', '2024-03-09'), mk('d', '2024-03-11'), mk('e', '2024-03-15'), mk('f', '2024-03-24')];
    db.prisma.parcelaPagar = { findMany: async () => parcelas, groupBy: async () => [] };
    try {
        const ids = (r) => r.titulos.map((t) => t.descricao);
        // com referência: c(1d vencido) e d(1d futuro) empatam → vencido primeiro; depois b/e (5d: b vencido antes), f (14d), a (19d)
        const r = await svc.titulosPagarAbertos({ ate: '2024-03-25', referencia: '2024-03-10' });
        assert.deepEqual(ids(r), ['c', 'd', 'b', 'e', 'f', 'a']);
        assert.equal(r.total, 6);
        assert.equal(r.truncado, false);
        // sem referência: usa `ate` (comportamento anterior) — f e e vêm antes dos vencidos próximos
        const s = await svc.titulosPagarAbertos({ ate: '2024-03-25' });
        assert.deepEqual(ids(s), ['f', 'e', 'd', 'c', 'b', 'a']);
        // com `de`: ordem do banco (vencimento asc), referencia não reordena
        const c = await svc.titulosPagarAbertos({ de: '2024-01-01', ate: '2024-03-25', referencia: '2024-03-10' });
        assert.deepEqual(ids(c), ['a', 'b', 'c', 'd', 'e', 'f']);
        // referência inválida = 400
        for (const ruim of ['10/03/2024', '2024-13-01', '2024-02-30', 'abc']) {
            await assert.rejects(() => svc.titulosPagarAbertos({ referencia: ruim }), (e) => e.status === 400 && /refer/i.test(e.message), ruim);
        }
        // vazio = ignorado
        assert.equal((await svc.titulosPagarAbertos({ ate: '2024-03-25', referencia: '' })).titulos[0].descricao, 'f');
    } finally { restaurar(); }
});
