// Descrição legível dos pedidos do agente (aba Autorizações) + rótulos de TODAS as funções de escrita classificadas.
// Contrato com o frontend: docs/contrato-descricao-solicitacao.md. Prisma é mock em memória (nunca toca o banco).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const { modeloSolicitacoes, transacaoSolicitacoes } = require('./helpers/memSolicitacoes');

const RAIZ = path.join(__dirname, '..');
const DATABASE_MODULE = path.join(RAIZ, 'config/database.js');
const CACHE = ['services/agenteSolicitacaoService.js', 'services/agenteDescricaoService.js', 'services/chatLukeStatusService.js', 'config/agenteRotulos.js',
    'services/agentePoliticaService.js', 'config/agentePoliticaPadrao.js', 'config/agenteAntes.js', 'config/agenteTelas.js', 'services/agenteCatalogoRotas.js'];

const { CLASSIFICACAO } = require('../config/agenteClassificacao');
const { ROTULOS, rotuloDe, rotuloOuPadrao } = require('../config/agenteRotulos');
const catalogo = require('../services/agenteCatalogoRotas');
const modulos = require('../config/agenteModulos');
const desc = require('../services/agenteDescricaoService');

// ───────────────────────── rótulos ─────────────────────────
test('rótulos: toda função de escrita classificada (não morta) tem rótulo em português simples, sem /api/ nem verbo HTTP', () => {
    const chaves = Object.keys(CLASSIFICACAO);
    assert.ok(chaves.length >= 172, 'a classificação tem as 172 funções');
    const sem = []; const feios = [];
    for (const k of chaves) {
        if (CLASSIFICACAO[k].morta) continue;
        const r = rotuloDe(k);
        if (!r) { sem.push(k); continue; }
        if (/\/api\//i.test(r) || /^(GET|POST|PUT|PATCH|DELETE)\b/.test(r) || /:p\b/.test(r)) feios.push(`${k} => ${r}`);
    }
    assert.deepEqual(sem, [], `funções classificadas SEM rótulo: ${sem.join(' | ')}`);
    assert.deepEqual(feios, [], `rótulos com cara de código: ${feios.join(' | ')}`);
});

test('rótulos: NENHUM rótulo do arquivo tem /api/ ou começa com verbo HTTP; os financeiros têm rótulo específico (não o padrão)', () => {
    for (const [k, v] of Object.entries(ROTULOS)) {
        assert.ok(!/\/api\//i.test(v) && !/^(GET|POST|PUT|PATCH|DELETE)\b/.test(v), `${k} => ${v}`);
    }
    const financeiros = new Set(['contas_pagar', 'notas_recebidas', 'contas_receber', 'conciliacao', 'caixa', 'dre_categorias', 'cadastros', 'produtos']);
    for (const k of Object.keys(CLASSIFICACAO)) {
        const mod = modulos.moduloDaFamilia(catalogo.familiaDe(k.split(' ')[1]));
        if (mod && financeiros.has(mod.chave) && !CLASSIFICACAO[k].morta) assert.ok(ROTULOS[k], `${k} (${mod.chave}) precisa de rótulo próprio`);
    }
});

test('rótulos: rotuloOuPadrao nunca devolve método+caminho (função desconhecida cai em texto genérico)', () => {
    assert.equal(rotuloOuPadrao('POST /api/conciliacao-bancaria/despesas-lote'), 'Lançar despesas em lote pela conciliação');
    assert.equal(rotuloOuPadrao('POST /api/algo-novo/:p'), 'Alterar dados do sistema');
    assert.equal(rotuloOuPadrao('GET /api/algo-novo'), 'Consultar dados do sistema');
    assert.equal(rotuloOuPadrao('POST /api/pedidos/qualquer-coisa-nova'), 'Alterar dados em Pedidos');
    assert.ok(!/\/api\//.test(rotuloOuPadrao(undefined)));
});

test('selects do agenteDescricaoService existem no schema do Prisma (campo inexistente derrubaria a leitura)', () => {
    const { Prisma } = require('@prisma/client');
    const modelos = new Map(Prisma.dmmf.datamodel.models.map((m) => [m.name, m]));
    const paraModelo = {
        contaFinanceira: 'ContaFinanceira', fornecedor: 'Fornecedor', extratoLancamento: 'ExtratoLancamento', contaPagar: 'ContaPagar', parcelaPagar: 'ParcelaPagar',
        pagamentoParcelaPagar: 'PagamentoParcelaPagar', parcela: 'Parcela', pagamentoParcela: 'PagamentoParcela', contaReceber: 'ContaReceber', notaEntrada: 'NotaEntrada',
        cliente: 'Cliente', vendedor: 'Vendedor', caixaDiario: 'CaixaDiario', categoriaDespesa: 'CategoriaDespesa', categoriaReceita: 'CategoriaReceita', ajusteSaldoConta: 'AjusteSaldoConta',
        produto: 'Produto', itemPcp: 'ItemPcp', funcionario: 'Funcionario', pontoRegistro: 'PontoRegistro', pontoAcerto: 'PontoAcerto', curriculo: 'Curriculo',
    };
    const conferir = (nomeModelo, sel, trilha) => {
        const m = modelos.get(nomeModelo);
        assert.ok(m, `modelo ${nomeModelo} não existe`);
        for (const [campo, v] of Object.entries(sel)) {
            const f = m.fields.find((x) => x.name === campo);
            assert.ok(f, `${trilha}.${campo} não existe em ${nomeModelo}`);
            if (v && typeof v === 'object' && v.select) conferir(f.type, v.select, `${trilha}.${campo}`);
        }
    };
    for (const [k, sel] of Object.entries(desc.SEL)) { assert.ok(paraModelo[k], `mapeie ${k}`); conferir(paraModelo[k], sel, k); }
});

// ───────────────────────── descrição ─────────────────────────
const dec = (n) => ({ toNumber: () => n });
function dbFalso(extra = {}) {
    const contas = { 'c-sicredi': { nomeBanco: 'Sicredi Conta Corrente' }, 'c-caixa': { nomeBanco: 'Caixa da Loja' } };
    return {
        contaFinanceira: { findUnique: async ({ where }) => contas[where.id] || null },
        fornecedor: { findUnique: async ({ where }) => (where.id === 'f1' ? { razaoSocial: 'Posto Primavera LTDA', nomeFantasia: null, cnpjCpf: '11222333000181' } : null) },
        ...extra,
    };
}

function lancamentos17() {
    const rows = [];
    for (let i = 0; i < 17; i += 1) {
        rows.push({ id: `l${i + 1}`, data: new Date(`2026-11-${String(i + 3).padStart(2, '0')}T15:00:00Z`), valor: dec(100 + i * 10), tipo: 'DEBITO', descricao: 'POSTO PRIMAVERA LTDA', contaFinanceiraCaId: 'c-sicredi' });
    }
    return rows; // soma = 17*100 + 10*(0+...+16) = 1700 + 1360 = 3060
}

test('despesas-lote: 17 lançamentos viram contagem, soma, banco, fornecedor por nome, categoria, menor/maior, período e os 5 primeiros + "+12"', async () => {
    const rows = lancamentos17();
    const db = dbFalso({ extratoLancamento: { findMany: async ({ where }) => rows.filter((r) => where.id.in.includes(r.id)) } });
    const d = await desc.montar({
        chave: 'POST /api/conciliacao-bancaria/despesas-lote', caminho: '/api/conciliacao-bancaria/despesas-lote', db,
        body: { lancamentoIds: rows.map((r) => r.id), fornecedorId: 'f1', categoria: 'Combustível', metodoPagamento: 'PIX', categoriaCaId: 'x' },
    });
    assert.equal(d.origem, 'especifica'); assert.equal(d.versao, 1);
    assert.equal(d.titulo, 'Lançar despesas em lote pela conciliação');
    const por = Object.fromEntries(d.linhas.map((x) => [x.rotulo, x.valor]));
    assert.equal(por['Lançamentos do extrato'], '17');
    assert.equal(por['Conta / banco'], 'Sicredi Conta Corrente');
    assert.equal(por.Fornecedor, 'Posto Primavera LTDA');
    assert.equal(por.Categoria, 'Combustível');
    assert.equal(por['Menor valor'], 'R$ 100,00'); assert.equal(por['Maior valor'], 'R$ 260,00');
    assert.equal(por['Período'], '03/11/2026 a 19/11/2026');
    assert.equal(d.total.valor, 'R$ 3.060,00');
    assert.equal(d.itens.length, 5); assert.equal(d.itensRestantes, 12);
    assert.equal(d.itens[0].texto, '03/11/2026 · R$ 100,00 · POSTO PRIMAVERA LTDA');
    assert.match(d.resumoCurto, /^17 lançamentos, R\$ 3\.060,00, Posto Primavera LTDA$/);
    assert.ok(d.linhas.length <= 8);
    assert.ok(d.alerta && /fornecedor e a categoria/.test(d.alerta));
    assert.equal(desc.resumoHumano(d.titulo, d), 'Lançar despesas em lote pela conciliação — 17 lançamentos, R$ 3.060,00, Posto Primavera LTDA');
});

test('transferência: valor, conta de origem → destino (pelo sentido do extrato), data e o lançamento', async () => {
    const lanc = { id: 'l9', data: new Date('2026-11-27T15:00:00Z'), valor: dec(3000), tipo: 'DEBITO', descricao: 'TED ENVIADA', contaFinanceiraCaId: 'c-sicredi' };
    const db = dbFalso({ extratoLancamento: { findMany: async () => [lanc] } });
    const d = await desc.montar({ chave: 'POST /api/conciliacao-bancaria/:p/transferencia', caminho: '/api/conciliacao-bancaria/l9/transferencia', body: { outraContaId: 'c-caixa', obs: 'reforço do caixa' }, db });
    const por = Object.fromEntries(d.linhas.map((x) => [x.rotulo, x.valor]));
    assert.equal(por.Valor, 'R$ 3.000,00'); assert.equal(por['Sai da conta'], 'Sicredi Conta Corrente'); assert.equal(por['Entra na conta'], 'Caixa da Loja');
    assert.equal(por.Data, '27/11/2026'); assert.equal(por['Lançamento do extrato'], '27/11/2026 · R$ 3.000,00 · TED ENVIADA'); assert.equal(por['Observação'], 'reforço do caixa');
    assert.equal(d.total.valor, 'R$ 3.000,00');
    assert.equal(d.resumoCurto, 'R$ 3.000,00, Sicredi Conta Corrente para Caixa da Loja');
    // crédito: o dinheiro ENTROU no extrato, então a conta do extrato é o destino
    lanc.tipo = 'CREDITO';
    const c = await desc.montar({ chave: 'POST /api/conciliacao-bancaria/:p/transferencia', caminho: '/api/conciliacao-bancaria/l9/transferencia', body: { outraContaId: 'c-caixa' }, db });
    assert.match(c.resumoCurto, /Caixa da Loja para Sicredi Conta Corrente/);
    // conta fora do sistema
    const f = await desc.montar({ chave: 'POST /api/conciliacao-bancaria/:p/transferencia', caminho: '/api/conciliacao-bancaria/l9/transferencia', body: {}, db });
    assert.match(f.resumoCurto, /conta fora do sistema/);
});

test('criar conta a pagar: fornecedor, descrição, total, parcelas, 1º vencimento, categoria e se já nasce paga', async () => {
    const d = await desc.montar({
        chave: 'POST /api/contas-pagar', caminho: '/api/contas-pagar', db: dbFalso(),
        body: { fornecedorId: 'f1', descricao: 'Conta de luz de novembro', categoria: 'Energia', parcelas: [{ valor: 300, dataVencimento: '2026-12-10' }, { valor: '300,50', dataVencimento: '2027-01-10' }], pago: true, dataPagamento: '2026-11-27', contaFinanceiraCaId: 'c-sicredi' },
    });
    const por = Object.fromEntries(d.linhas.map((x) => [x.rotulo, x.valor]));
    assert.equal(por.Fornecedor, 'Posto Primavera LTDA'); assert.equal(por['Descrição'], 'Conta de luz de novembro'); assert.equal(por['Valor total'], 'R$ 600,50');
    assert.equal(por.Parcelas, '2 parcelas — 1º vencimento 10/12/2026'); assert.equal(por.Categoria, 'Energia');
    assert.equal(por['Banco / caixa'], 'Sicredi Conta Corrente'); assert.equal(por['Situação'], 'já paga em 27/11/2026');
    assert.equal(d.total.valor, 'R$ 600,50'); assert.match(d.alerta, /já nasce paga/);
    assert.equal(d.resumoCurto, 'Conta de luz de novembro · R$ 600,50');
});

test('função SEM resolvedor: rótulo + até 6 campos humanizados (ids e segredos de fora, R$ e dd/mm/aaaa)', async () => {
    const d = await desc.montar({
        chave: 'POST /api/estoque/codigo-barras/vincular', caminho: '/api/estoque/codigo-barras/vincular', db: dbFalso(),
        body: { produtoId: 'abc', quantidade: 12, motivo: 'Quebra no transporte', valorCusto: 3.5, dataMovimento: '2026-11-28', senhaConfirmacao: 'segredo', token: 'cah_ag_x', itens: [1, 2, 3], observacao: 'ok', extra1: 'a', extra2: 'b' },
    });
    assert.equal(d.origem, 'generica'); assert.equal(d.titulo, 'Vincular um código de barras a um produto');
    assert.ok(d.linhas.length <= 6);
    const todo = JSON.stringify(d);
    assert.ok(!/segredo|cah_ag_|abc/.test(todo), 'sem segredo nem id');
    const por = Object.fromEntries(d.linhas.map((x) => [x.rotulo, x.valor]));
    assert.equal(por.Quantidade, '12'); assert.equal(por.Motivo, 'Quebra no transporte'); assert.equal(por['Valor custo'], 'R$ 3,50'); assert.equal(por['Data movimento'], '28/11/2026');
    assert.ok(!/\/api\//.test(todo));
});

test('erro do resolvedor / banco fora NÃO derruba: cai na descrição genérica com o que o corpo trouxer', async () => {
    const boom = async () => { throw new Error('banco fora'); };
    const db = { extratoLancamento: { findMany: boom }, fornecedor: { findUnique: boom }, contaFinanceira: { findUnique: boom } };
    const d = await desc.montar({ chave: 'POST /api/conciliacao-bancaria/despesas-lote', caminho: '/api/conciliacao-bancaria/despesas-lote', db, body: { lancamentoIds: ['a', 'b'], categoria: 'Tarifas', fornecedorNovo: 'Banco X' } });
    assert.ok(d && d.titulo === 'Lançar despesas em lote pela conciliação');
    const por = Object.fromEntries(d.linhas.map((x) => [x.rotulo, x.valor]));
    assert.equal(por['Lançamentos do extrato'], '2'); assert.equal(por.Fornecedor, 'Banco X (novo cadastro)');
    // sem db nenhum e corpo estranho
    const e = await desc.montar({ chave: 'POST /api/contas-pagar', caminho: '/api/contas-pagar', db: null, body: { parcelas: 'não é lista', descricao: 5 } });
    assert.equal(typeof e.titulo, 'string');
    const n = await desc.montar({ chave: 'POST /api/contas-pagar', caminho: '/api/contas-pagar', db: null, body: null });
    assert.equal(n.titulo, 'Criar conta a pagar');
});

test('leitura lenta: o orçamento de tempo corta e a descrição sai mesmo assim', async () => {
    const lento = async () => new Promise((r) => { setTimeout(() => r({ nomeBanco: 'Tarde demais' }), 60000).unref(); });
    let t = 0; const agora = () => { t += 1600; return t; }; // 2ª leitura já estoura o orçamento de 3 s
    const db = { contaFinanceira: { findUnique: lento }, fornecedor: { findUnique: lento }, extratoLancamento: { findMany: async () => [] } };
    const ini = Date.now();
    const d = await desc.montar({ chave: 'POST /api/contas-pagar', caminho: '/api/contas-pagar', db, agora, body: { fornecedorId: 'f1', descricao: 'X', contaFinanceiraCaId: 'c', parcelas: [{ valor: 1, dataVencimento: '2026-12-01' }] } });
    assert.ok(Date.now() - ini < 2500, 'não esperou a leitura lenta');
    assert.equal(d.origem, 'especifica');
});

test('pedido ANTIGO (sem descricao/motivoPede e com "[Pede por segurança: …]" no resumo) é montado na leitura', () => {
    const v = desc.visaoLegivel({
        chave: 'POST /api/conciliacao-bancaria/despesas-lote', metodo: 'POST', caminho: '/api/conciliacao-bancaria/despesas-lote',
        resumo: 'POST /api/conciliacao-bancaria/despesas-lote [Pede por segurança: lote de despesas]', body: { lancamentoIds: ['a', 'b', 'c'], categoria: 'Tarifas' }, descricao: undefined,
    });
    assert.equal(v.rotulo, 'Lançar despesas em lote pela conciliação');
    assert.equal(v.resumo, 'Lançar despesas em lote pela conciliação');
    assert.equal(v.motivoPede, 'Pede autorização por segurança: lote de despesas.');
    assert.equal(v.descricao.origem, 'antiga'); assert.equal(v.descricao.titulo, v.rotulo);
    assert.ok(v.descricao.linhas.some((x) => x.rotulo === 'Categoria' && x.valor === 'Tarifas'));
    // linha nova: usa o gravado
    const n = desc.visaoLegivel({ chave: 'POST /api/pedidos', metodo: 'POST', caminho: '/api/pedidos', resumo: 'Criar um pedido — x', motivoPede: 'Esta função sempre pede autorização: y.', descricao: { versao: 1, titulo: 'Criar um pedido', linhas: [], total: null, itens: [], itensRestantes: 0, alerta: null, origem: 'generica', resumoCurto: 'x' } });
    assert.equal(n.resumo, 'Criar um pedido — x'); assert.equal(n.motivoPede, 'Esta função sempre pede autorização: y.'); assert.equal(n.descricao.origem, 'generica');
    // nunca lança, nem com lixo
    assert.ok(desc.visaoLegivel(null).rotulo); assert.ok(desc.visaoLegivel({}).descricao);
});

// ───────────────────────── gravação no pedido ─────────────────────────
function carregarSolicitacoes(extraPrisma = {}) {
    const db = { solicitacoes: [] };
    const modelo = modeloSolicitacoes(db);
    const prisma = makeMockPrisma({ agenteSolicitacao: modelo, $transaction: transacaoSolicitacoes(modelo), ...extraPrisma });
    const restaurar = stubModule(DATABASE_MODULE, prisma);
    limparCacheContendo(...CACHE);
    const svc = require('../services/agenteSolicitacaoService');
    restaurar();
    return { db, svc };
}
const vendedor = { id: 'ag-1', nome: 'Luke' };
// matriz ativa + célula `conciliacao.ver` = SIM para o agente (o que autoriza a descrição a LER o banco)
const POLITICA_VER_SIM = [{ escopo: 'MATRIZ', chave: 'ativa', nivel: 'LIBERADO' }, { escopo: 'MODULO', chave: 'conciliacao.ver', nivel: 'LIBERADO' }];
const POLITICA_VER_NAO = [{ escopo: 'MATRIZ', chave: 'ativa', nivel: 'LIBERADO' }, { escopo: 'MODULO', chave: 'conciliacao.ver', nivel: 'BLOQUEADO' }];
const DECISAO_MATRIZ = { matriz: true, modulo: 'conciliacao', nivel: 'PEDE', rebaixada: false };
const pedidoDe = (over) => ({ metodo: 'POST', caminho: '/api/conciliacao-bancaria/despesas-lote', query: '', corpoHash: `h-${Math.random()}`, origem: null, ...over });

test('criação do pedido grava descricao + motivoPede, resumo humano SEM colchetes, e a lista/itens devolvem os campos novos', async () => {
    const rows = lancamentos17();
    const { db, svc } = carregarSolicitacoes({
        agentePolitica: { findMany: async () => POLITICA_VER_SIM },
        extratoLancamento: { findMany: async ({ where }) => rows.filter((r) => where.id.in.includes(r.id)) },
        fornecedor: { findUnique: async () => ({ razaoSocial: 'Posto Primavera LTDA' }) },
        contaFinanceira: { findUnique: async () => ({ nomeBanco: 'Sicredi Conta Corrente' }) },
    });
    const body = { lancamentoIds: rows.map((r) => r.id), fornecedorId: 'f1', categoria: 'Combustível', metodoPagamento: 'PIX' };
    const { solicitacao, duplicada } = await svc.criarOuReaproveitar({
        pedido: pedidoDe({ body }), decisao: { ...DECISAO_MATRIZ, chave: 'POST /api/conciliacao-bancaria/despesas-lote', motivoGuarda: 'lote de despesas' }, vendedor, tokenPrefixo: 'x',
    });
    assert.equal(duplicada, false);
    assert.equal(solicitacao.resumo, 'Lançar despesas em lote pela conciliação — 17 lançamentos, R$ 3.060,00, Posto Primavera LTDA');
    assert.ok(!solicitacao.resumo.includes('['));
    assert.equal(solicitacao.motivoPede, 'Esta função sempre pede autorização: lote de despesas.');
    assert.equal(solicitacao.descricao.origem, 'especifica'); assert.equal(solicitacao.descricao.total.valor, 'R$ 3.060,00');
    const item = svc.paraItem(db.solicitacoes[0]);
    assert.equal(item.rotulo, 'Lançar despesas em lote pela conciliação'); assert.equal(item.resumo, solicitacao.resumo); assert.equal(item.descricao.itensRestantes, 12);
    assert.equal(item.motivoPede, solicitacao.motivoPede);
    const r = svc.resposta202(db.solicitacoes[0], false);
    assert.equal(r.descricao.titulo, item.rotulo); assert.equal(r.rotulo, item.rotulo); assert.ok(r.motivoPede);
    // visão do agente também
    const ag = (await svc.doAgente('ag-1', db.solicitacoes[0].id));
    assert.equal(ag.descricao.versao, 1); assert.equal(ag.rotulo, item.rotulo); assert.ok(!ag.resumo.includes('['));
});

test('erro ao montar a descrição NÃO derruba o pedido: ele é criado com o resumo simples', async () => {
    const { db, svc } = carregarSolicitacoes({
        agentePolitica: { findMany: async () => POLITICA_VER_SIM },
        extratoLancamento: { findMany: async () => { throw new Error('banco fora'); } },
        fornecedor: { findUnique: async () => { throw new Error('banco fora'); } },
        contaFinanceira: { findUnique: async () => { throw new Error('banco fora'); } },
    });
    const { solicitacao } = await svc.criarOuReaproveitar({
        pedido: pedidoDe({ body: { lancamentoIds: ['a'], categoria: 'Tarifas' } }), decisao: { ...DECISAO_MATRIZ, chave: 'POST /api/conciliacao-bancaria/despesas-lote' }, vendedor,
    });
    assert.equal(db.solicitacoes.length, 1);
    assert.match(solicitacao.resumo, /^Lançar despesas em lote pela conciliação/);
    assert.equal(solicitacao.motivoPede, null);
    assert.ok(solicitacao.descricao && solicitacao.descricao.titulo);
});

test('pedido ANTIGO no banco (sem descricao) é listado com descrição montada na leitura, sem quebrar', async () => {
    const { db, svc } = carregarSolicitacoes();
    const agora = new Date();
    db.solicitacoes.push({
        id: 'antigo-1', agenteId: 'ag-1', agenteNome: 'Luke', metodo: 'POST', caminho: '/api/estoque/ajuste', query: '', chave: 'POST /api/estoque/ajuste', body: { quantidade: 4, motivo: 'perda' },
        corpoHash: 'h', resumo: 'POST /api/estoque/ajuste [Pede por segurança: teste]', antes: null, status: 'PENDENTE', expiraEm: new Date(Date.now() + 1e6), createdAt: agora, updatedAt: agora,
    });
    const item = svc.paraItem(db.solicitacoes[0]);
    assert.equal(item.rotulo, 'Ajustar o estoque de um produto'); assert.equal(item.resumo, 'Ajustar o estoque de um produto');
    assert.equal(item.motivoPede, 'Pede autorização por segurança: teste.'); assert.equal(item.descricao.origem, 'antiga');
    assert.ok(item.descricao.linhas.some((x) => x.rotulo === 'Quantidade' && x.valor === '4'));
    const ag = await svc.doAgente('ag-1', 'antigo-1');
    assert.equal(ag.descricao.origem, 'antiga');
});

test('o código da criação NÃO lê o banco dentro da transação (descrição montada antes do $transaction)', () => {
    const fonte = require('fs').readFileSync(path.join(RAIZ, 'services/agenteSolicitacaoService.js'), 'utf8');
    const iDesc = fonte.indexOf('await prepararDescricao(pedido, decisao, vendedor)');
    const iTx = fonte.indexOf('await prisma.$transaction(async (tx) => {\n        await tx.$executeRaw');
    assert.ok(iDesc > 0 && iTx > iDesc, 'descrição montada antes de abrir a transação de criação');
    assert.match(fonte, /\{ timeout: 20000, maxWait: 10000 \}/);
});

// ───────────────────────── revisão: `ver` do agente, mascaramento, rótulos, ids por posição ─────────────────────────
function espiaBanco(extra = {}) {
    const lido = [];
    const rows = lancamentos17().slice(0, 3);
    const gravar = (nome, fn) => async (...a) => { lido.push(nome); return fn(...a); };
    return {
        lido,
        modelos: {
            extratoLancamento: { findMany: gravar('extratoLancamento', async ({ where }) => rows.filter((r) => where.id.in.includes(r.id))) },
            fornecedor: { findUnique: gravar('fornecedor', async () => ({ razaoSocial: 'Posto Primavera LTDA' })) },
            contaFinanceira: { findUnique: gravar('contaFinanceira', async () => ({ nomeBanco: 'Sicredi Conta Corrente' })) },
            ...extra,
        },
        ids: rows.map((r) => r.id),
    };
}
const CORPO_LOTE = (ids) => ({ lancamentoIds: ids, fornecedorId: 'f1', categoria: 'Combustível', metodoPagamento: 'PIX' });
const CHAVE_LOTE = 'POST /api/conciliacao-bancaria/despesas-lote';

test('`ver` do módulo: SIM lê o banco e guarda a descrição específica', async () => {
    const e = espiaBanco();
    const { db, svc } = carregarSolicitacoes({ agentePolitica: { findMany: async () => POLITICA_VER_SIM }, ...e.modelos });
    await svc.criarOuReaproveitar({ pedido: pedidoDe({ body: CORPO_LOTE(e.ids) }), decisao: { ...DECISAO_MATRIZ, chave: CHAVE_LOTE }, vendedor });
    assert.equal(db.solicitacoes[0].descricao.origem, 'especifica');
    assert.ok(e.lido.length > 0);
});

test('`ver` do módulo: NÃO / sem célula / sem matriz / função casada em mais de um módulo → NENHUMA leitura e descrição genérica guardada', async () => {
    const casos = [
        ['ver = NÃO', POLITICA_VER_NAO, DECISAO_MATRIZ],
        ['ver = PEDE (equivale a NÃO)', [{ escopo: 'MATRIZ', chave: 'ativa', nivel: 'LIBERADO' }, { escopo: 'MODULO', chave: 'conciliacao.ver', nivel: 'PEDE' }], DECISAO_MATRIZ],
        ['sem a célula `ver`', [{ escopo: 'MATRIZ', chave: 'ativa', nivel: 'LIBERADO' }], DECISAO_MATRIZ],
        ['matriz desligada (política antiga)', [{ escopo: 'MODULO', chave: 'conciliacao.ver', nivel: 'LIBERADO' }], DECISAO_MATRIZ],
        ['decisão sem matriz', POLITICA_VER_SIM, { nivel: 'PEDE' }],
        ['casada em mais de um módulo', POLITICA_VER_SIM, { ...DECISAO_MATRIZ, chavesCasadas: ['a', 'b'] }],
        ['banco de políticas fora', null, DECISAO_MATRIZ],
    ];
    for (const [nome, politica, decisao] of casos) {
        const e = espiaBanco();
        const { db, svc } = carregarSolicitacoes({ agentePolitica: { findMany: async () => { if (politica === null) throw new Error('fora'); return politica; } }, ...e.modelos });
        await svc.criarOuReaproveitar({ pedido: pedidoDe({ body: CORPO_LOTE(e.ids) }), decisao: { ...decisao, chave: CHAVE_LOTE }, vendedor });
        assert.deepEqual(e.lido, [], `${nome}: não pode ler o banco`);
        const d = db.solicitacoes[0].descricao;
        assert.equal(d.origem, 'generica', nome);
        assert.ok(!/Primavera|Sicredi/.test(JSON.stringify(d)), `${nome}: sem nome vindo do banco`);
        // o AGENTE vê só isso (resposta 202 e consulta)
        assert.equal(svc.resposta202(db.solicitacoes[0], false).descricao.origem, 'generica');
        assert.equal((await svc.doAgente('ag-1', db.solicitacoes[0].id)).descricao.origem, 'generica');
    }
});

test('ADMIN recebe a descrição COMPLETA calculada na hora mesmo quando o agente não podia ler; nada disso é persistido nem vai ao agente', async () => {
    const e = espiaBanco();
    const { db, svc } = carregarSolicitacoes({ agentePolitica: { findMany: async () => POLITICA_VER_NAO }, ...e.modelos });
    await svc.criarOuReaproveitar({ pedido: pedidoDe({ body: CORPO_LOTE(e.ids) }), decisao: { ...DECISAO_MATRIZ, chave: CHAVE_LOTE, motivoGuarda: 'lote de despesas' }, vendedor });
    assert.deepEqual(e.lido, []);
    const admin = await svc.item(db.solicitacoes[0].id);
    assert.equal(admin.descricao.origem, 'especifica');
    assert.equal(admin.descricao.linhas.find((x) => x.rotulo === 'Fornecedor').valor, 'Posto Primavera LTDA');
    assert.match(admin.resumo, /3 lançamentos, R\$ 330,00, Posto Primavera LTDA$/);
    assert.equal(db.solicitacoes[0].descricao.origem, 'generica', 'o guardado continua genérico');
    const agente = await svc.doAgente('ag-1', db.solicitacoes[0].id);
    assert.equal(agente.descricao.origem, 'generica'); assert.ok(!/Primavera|Sicredi/.test(JSON.stringify(agente)));
    // a lista do admin também traz a completa
    const lista = await svc.listar({});
    assert.equal(lista.data[0].descricao.origem, 'especifica');
});

test('CPF/CNPJ nunca completo (resolvedores e genérico): máscara com o nome preservado', async () => {
    assert.equal(desc.documento('11.222.333/0001-81'), '**.***.333/0001-**');
    assert.equal(desc.documento('12345678909'), '***.456.***-**');
    assert.equal(desc.documento(''), null);
    const forn = await desc.montar({ chave: 'POST /api/fornecedores', caminho: '/api/fornecedores', db: null, body: { razaoSocial: 'Posto Primavera LTDA', cnpjCpf: '11222333000181' } });
    assert.ok(!/11222333000181|11\.222\.333/.test(JSON.stringify(forn)));
    assert.equal(forn.linhas.find((x) => x.rotulo === 'CNPJ/CPF').valor, '**.***.333/0001-**'); assert.match(forn.resumoCurto, /^Posto Primavera LTDA, \*\*\.\*\*\*\.333\/0001-\*\*$/);
    const edit = await desc.montar({ chave: 'PUT /api/fornecedores/:p', caminho: '/api/fornecedores/f1', body: { cnpjCpf: '11222333000181' }, db: { fornecedor: { findUnique: async () => ({ razaoSocial: 'Posto Primavera LTDA', cnpjCpf: '11222333000181' }) } } });
    assert.ok(!JSON.stringify(edit).includes('11222333000181')); assert.ok(JSON.stringify(edit).includes('Posto Primavera LTDA'));
    const cli = await desc.montar({ chave: 'POST /api/clientes', caminho: '/api/clientes', db: null, body: { Nome: 'Maria', Documento: '12345678909' } });
    assert.ok(!JSON.stringify(cli).includes('12345678909')); assert.ok(JSON.stringify(cli).includes('Maria'));
    const nota = await desc.montar({ chave: 'POST /api/notas-entrada/lancar-manual', caminho: '/api/notas-entrada/lancar-manual', db: null, body: { fornecedorNome: 'X', fornecedorCnpj: '11222333000181', valorTotal: 10, emissao: '2026-11-01' } });
    assert.ok(!JSON.stringify(nota).includes('11222333000181'));
    const gen = await desc.montar({ chave: 'POST /api/produtos', caminho: '/api/produtos', db: null, body: { nome: 'Pão', cnpjFornecedor: '11222333000181', cpf: '12345678909' } });
    assert.ok(!/11222333000181|12345678909/.test(JSON.stringify(gen)));
});

test('rótulo vindo da CHAVE do corpo é truncado (60) e só as primeiras chaves do corpo são lidas', async () => {
    const longa = `campo${'x'.repeat(500)}`;
    const corpo = { [longa]: 'valor', descricao: 'ok' };
    for (let i = 0; i < 500; i += 1) corpo[`chave${i}`] = `v${i}`;
    const d = await desc.montar({ chave: 'POST /api/estoque/inventario', caminho: '/api/estoque/inventario', db: null, body: corpo });
    assert.ok(d.linhas.every((x) => x.rotulo.length <= 60), JSON.stringify(d.linhas.map((x) => x.rotulo.length)));
    assert.ok(d.linhas.length <= 6);
    // resolvedor com rótulo gigante também passa por `normalizar`
    const g = await desc.montar({ chave: 'POST /api/conciliacao-bancaria/despesas-lote', caminho: '/api/conciliacao-bancaria/despesas-lote', db: null, body: { lancamentoIds: ['a'], categoria: 'C' } });
    assert.ok(g.linhas.every((x) => x.rotulo.length <= 60));
    const n = await desc.montar({ chave: 'POST /api/x', caminho: '/api/x', db: null, body: { [`${'y'.repeat(300)}`]: 'v' } });
    assert.ok(n.linhas.every((x) => x.rotulo.length <= 60));
});

test('ids por posição do caminho: cada resolvedor consulta o id certo (teste-tabela)', async () => {
    const lidos = [];
    const um = (nome, devolve) => ({ findUnique: async ({ where }) => { lidos.push(`${nome}:${where.id || where.UUID}`); return devolve; }, findMany: async ({ where }) => { lidos.push(`${nome}:${(where.id && where.id.in || []).join(',')}`); return []; } });
    const db = {
        extratoLancamento: um('lanc', null), contaPagar: um('contaPagar', { descricao: 'D', valorTotal: 1, status: 'ABERTO', fornecedor: { razaoSocial: 'F' } }),
        parcelaPagar: um('parcelaPagar', null), pagamentoParcelaPagar: um('pagPagar', null), parcela: um('parcelaReceber', null), pagamentoParcela: um('pagReceber', null),
        contaReceber: um('contaReceber', null), notaEntrada: um('nota', null), fornecedor: um('fornecedor', null), cliente: um('cliente', null), categoriaDespesa: um('categoria', null),
        ajusteSaldoConta: um('ajuste', null), caixaDiario: um('caixa', null), produto: um('produto', null), itemPcp: um('itemPcp', null), contaFinanceira: um('conta', null), vendedor: um('vendedor', null),
        funcionario: um('funcionario', null), pontoRegistro: um('pontoRegistro', null), pontoAcerto: um('pontoAcerto', null), curriculo: um('curriculo', null),
    };
    const tabela = [
        ['POST /api/conciliacao-bancaria/:p/transferencia', '/api/conciliacao-bancaria/ID1/transferencia', {}, 'lanc:ID1'],
        ['POST /api/conciliacao-bancaria/:p/criar-despesa', '/api/conciliacao-bancaria/ID1/criar-despesa', {}, 'lanc:ID1'],
        ['POST /api/conciliacao-bancaria/:p/criar-receita', '/api/conciliacao-bancaria/ID1/criar-receita', {}, 'lanc:ID1'],
        ['POST /api/conciliacao-bancaria/:p/conciliar', '/api/conciliacao-bancaria/ID1/conciliar', {}, 'lanc:ID1'],
        ['POST /api/conciliacao-bancaria/:p/conciliar-varios', '/api/conciliacao-bancaria/ID1/conciliar-varios', { parcelaPagarIds: ['P1', 'P2'] }, 'lanc:ID1'],
        ['POST /api/conciliacao-bancaria/:p/desfazer', '/api/conciliacao-bancaria/ID1/desfazer', {}, 'lanc:ID1'],
        ['POST /api/conciliacao-bancaria/:p/ignorar', '/api/conciliacao-bancaria/ID1/ignorar', {}, 'lanc:ID1'],
        ['PUT /api/contas-pagar/:p', '/api/contas-pagar/ID1', {}, 'contaPagar:ID1'],
        ['PUT /api/contas-pagar/:p/itens', '/api/contas-pagar/ID1/itens', {}, 'contaPagar:ID1'],
        ['POST /api/contas-pagar/:p/cancelar', '/api/contas-pagar/ID1/cancelar', {}, 'contaPagar:ID1'],
        ['POST /api/contas-pagar/:p/parcelas/:p/baixar', '/api/contas-pagar/ID1/parcelas/ID2/baixar', {}, 'parcelaPagar:ID2'],
        ['POST /api/contas-pagar/:p/parcelas/:p/estorno', '/api/contas-pagar/ID1/parcelas/ID2/estorno', { pagamentoId: 'PG1' }, 'parcelaPagar:ID2'],
        ['POST /api/contas-pagar/:p/parcelas/:p/estorno', '/api/contas-pagar/ID1/parcelas/ID2/estorno', { pagamentoId: 'PG1' }, 'pagPagar:PG1'],
        ['POST /api/contas-receber/:p/baixa', '/api/contas-receber/ID1/baixa', {}, 'parcelaReceber:ID1'],
        ['DELETE /api/contas-receber/:p/baixa', '/api/contas-receber/ID1/baixa', {}, 'parcelaReceber:ID1'],
        ['DELETE /api/contas-receber/:p/pagamentos/:p', '/api/contas-receber/ID1/pagamentos/PG9', {}, 'parcelaReceber:ID1'],
        ['DELETE /api/contas-receber/:p/pagamentos/:p', '/api/contas-receber/ID1/pagamentos/PG9', {}, 'pagReceber:PG9'],
        ['PATCH /api/contas-receber/:p/cancelar', '/api/contas-receber/ID1/cancelar', {}, 'contaReceber:ID1'],
        ['PATCH /api/contas-receber/:p/reverter-cancelamento', '/api/contas-receber/ID1/reverter-cancelamento', {}, 'contaReceber:ID1'],
        ['PUT /api/contas-receber/:p/reverter-quitacao', '/api/contas-receber/ID1/reverter-quitacao', {}, 'contaReceber:ID1'],
        ['POST /api/notas-entrada/:p/gerar-conta', '/api/notas-entrada/ID1/gerar-conta', {}, 'nota:ID1'],
        ['POST /api/notas-entrada/:p/registrar-entrada', '/api/notas-entrada/ID1/registrar-entrada', {}, 'nota:ID1'],
        ['POST /api/notas-entrada/:p/vincular-parcelas', '/api/notas-entrada/ID1/vincular-parcelas', {}, 'nota:ID1'],
        ['POST /api/notas-entrada/:p/ignorar', '/api/notas-entrada/ID1/ignorar', {}, 'nota:ID1'],
        ['POST /api/notas-entrada/:p/desfazer-entrada', '/api/notas-entrada/ID1/desfazer-entrada', {}, 'nota:ID1'],
        ['POST /api/notas-entrada/:p/reativar', '/api/notas-entrada/ID1/reativar', {}, 'nota:ID1'],
        ['POST /api/notas-entrada/:p/desvincular-parcelas', '/api/notas-entrada/ID1/desvincular-parcelas', {}, 'nota:ID1'],
        ['POST /api/notas-entrada/:p/cancelar-conferencia', '/api/notas-entrada/ID1/cancelar-conferencia', {}, 'nota:ID1'],
        ['PUT /api/fornecedores/:p', '/api/fornecedores/ID1', {}, 'fornecedor:ID1'],
        ['POST /api/fornecedores/:p/excluir', '/api/fornecedores/ID1/excluir', {}, 'fornecedor:ID1'],
        ['PATCH /api/clientes/:p', '/api/clientes/ID1', {}, 'cliente:ID1'],
        ['DELETE /api/financeiro-gerencial/por-conta/ajuste/:p', '/api/financeiro-gerencial/por-conta/ajuste/ID1', {}, 'ajuste:ID1'],
        ['DELETE /api/financeiro-gerencial/categorias-despesa/:p', '/api/financeiro-gerencial/categorias-despesa/ID1', {}, 'categoria:ID1'],
        ['POST /api/estoque/ajuste', '/api/estoque/ajuste', { produtoId: 'PR1' }, 'produto:PR1'],
        ['POST /api/pcp/estoque/ajuste', '/api/pcp/estoque/ajuste', { itemPcpId: 'IT1' }, 'itemPcp:IT1'],
        // RH: funcionário pelo caminho (4º segmento) ou pelo corpo; batida/acerto pelo 5º; currículo (id numérico) pelo 4º
        ['PUT /api/rh/funcionarios/:p', '/api/rh/funcionarios/ID1', {}, 'funcionario:ID1'],
        ['PUT /api/rh/funcionarios/:p/jornada', '/api/rh/funcionarios/ID1/jornada', {}, 'funcionario:ID1'],
        ['PUT /api/rh/funcionarios/:p/folha', '/api/rh/funcionarios/ID1/folha', { de: '2026-12-01', ate: '2026-12-31' }, 'funcionario:ID1'],
        ['POST /api/rh/funcionarios/:p/avaliacoes', '/api/rh/funcionarios/ID1/avaliacoes', {}, 'funcionario:ID1'],
        ['POST /api/rh/funcionarios/:p/exames', '/api/rh/funcionarios/ID1/exames', { tipo: 'PERIODICO', data: '2026-12-02' }, 'funcionario:ID1'],
        ['POST /api/rh/funcionarios/:p/atestados', '/api/rh/funcionarios/ID1/atestados', { dataInicio: '2026-12-02', dias: 2 }, 'funcionario:ID1'],
        ['POST /api/rh/ponto/marcar-dia', '/api/rh/ponto/marcar-dia', { funcionarioId: 'FU1' }, 'funcionario:FU1'],
        ['POST /api/rh/ponto/marcar-dias', '/api/rh/ponto/marcar-dias', { funcionarioId: 'FU1', datas: ['2026-12-01'] }, 'funcionario:FU1'],
        ['POST /api/rh/ponto/registros', '/api/rh/ponto/registros', { funcionarioId: 'FU1' }, 'funcionario:FU1'],
        ['PUT /api/rh/ponto/registros/:p', '/api/rh/ponto/registros/RG1', {}, 'pontoRegistro:RG1'],
        ['DELETE /api/rh/ponto/registros/:p', '/api/rh/ponto/registros/RG1', {}, 'pontoRegistro:RG1'],
        ['POST /api/rh/ponto/acertos/:p/responder', '/api/rh/ponto/acertos/AC1/responder', {}, 'pontoAcerto:AC1'],
        ['PUT /api/rh/curriculos/:p', '/api/rh/curriculos/7', {}, 'curriculo:7'],
        ['DELETE /api/rh/curriculos/:p', '/api/rh/curriculos/7', {}, 'curriculo:7'],
    ];
    for (const [chave, caminho, body, esperado] of tabela) {
        lidos.length = 0;
        await desc.montar({ chave, caminho, body, db });
        assert.ok(lidos.includes(esperado), `${chave} (${caminho}): esperava ler ${esperado}, leu ${JSON.stringify(lidos)}`);
    }
    // todos os resolvedores com :p no caminho estão cobertos pela tabela
    const cobertas = new Set(tabela.map((t) => t[0]));
    const semTeste = Object.keys(desc.RESOLVEDORES).filter((k) => /:p/.test(k) && !cobertas.has(k) && !k.includes('/caixa/'));
    assert.deepEqual(semTeste, [], `resolvedores com id no caminho sem teste-tabela: ${semTeste.join(' | ')}`);
});

test('forma de pagamento sai canônica ("Pix"); ajuste de estoque mostra o NOME do produto/item', async () => {
    const d = await desc.montar({ chave: 'POST /api/contas-pagar/:p/parcelas/:p/baixar', caminho: '/api/contas-pagar/c/parcelas/p/baixar', db: null, body: { valorPago: 10, formaPagamento: 'PIX_PAGAMENTO_INSTANTANEO' } });
    assert.equal(d.linhas.find((x) => x.rotulo === 'Forma de pagamento').valor, 'Pix');
    const prod = await desc.montar({ chave: 'POST /api/estoque/ajuste', caminho: '/api/estoque/ajuste', body: { produtoId: 'p1', tipo: 'SAIDA', quantidade: 4, observacao: 'quebra' }, db: { produto: { findUnique: async () => ({ nome: 'Pão de queijo 1kg' }) } } });
    const por = Object.fromEntries(prod.linhas.map((x) => [x.rotulo, x.valor]));
    assert.equal(por.Produto, 'Pão de queijo 1kg'); assert.equal(por.Tipo, 'Saída'); assert.equal(por.Quantidade, '4'); assert.equal(por.Motivo, 'quebra');
    const pcp = await desc.montar({ chave: 'POST /api/pcp/estoque/ajuste', caminho: '/api/pcp/estoque/ajuste', body: { itemPcpId: 'i1', tipo: 'ENTRADA', quantidade: 25 }, db: { itemPcp: { findUnique: async () => ({ nome: 'Farinha de trigo', unidade: 'KG' }) } } });
    const p2 = Object.fromEntries(pcp.linhas.map((x) => [x.rotulo, x.valor]));
    assert.equal(p2['Item do PCP'], 'Farinha de trigo'); assert.equal(p2.Quantidade, '25 KG'); assert.equal(p2.Tipo, 'Entrada');
    // sem `ver` (db fora): nenhum nome, só o corpo
    const sem = await desc.montar({ chave: 'POST /api/estoque/ajuste', caminho: '/api/estoque/ajuste', body: { produtoId: 'p1', tipo: 'SAIDA', quantidade: 4 }, db: { produto: { findUnique: async () => ({ nome: 'NÃO PODE' }) } }, lerBanco: false });
    assert.ok(!JSON.stringify(sem).includes('NÃO PODE')); assert.equal(sem.origem, 'generica');
});

test('RH: o pedido mostra o NOME do funcionário/candidato (nunca o id) e não vaza credencial', async () => {
    const db = {
        funcionario: { findUnique: async () => ({ nome: 'Maria da Silva', cargo: 'Auxiliar' }) },
        pontoRegistro: { findUnique: async () => ({ funcionarioId: 'f1', dataReferencia: '2026-12-01', tipo: 'SAIDA', hora: new Date('2026-12-01T20:30:00Z'), funcionario: { nome: 'Maria da Silva' } }) },
        pontoAcerto: { findUnique: async () => ({ motivo: 'esqueci de bater', status: 'PENDENTE', funcionario: { nome: 'Maria da Silva' } }) },
        curriculo: { findUnique: async () => ({ nome: 'João Pereira', areaInteresse: 'Cozinha', status: 'Novo' }) },
    };
    const por = (d) => Object.fromEntries(d.linhas.map((x) => [x.rotulo, x.valor]));
    const m = await desc.montar({ chave: 'POST /api/rh/ponto/marcar-dias', caminho: '/api/rh/ponto/marcar-dias', db, body: { funcionarioId: 'f1', datas: ['2026-12-03', '2026-12-01', '2026-12-02'], tipo: 'FERIAS' } });
    assert.equal(m.origem, 'especifica'); assert.equal(m.titulo, 'Marcar vários dias do ponto de uma vez');
    assert.equal(por(m).Funcionário, 'Maria da Silva'); assert.equal(por(m).Dias, '3'); assert.equal(por(m).Período, '01/12/2026 a 03/12/2026'); assert.equal(por(m)['Marcação'], 'férias');
    assert.ok(!JSON.stringify(m).includes('f1'));
    const reg = await desc.montar({ chave: 'DELETE /api/rh/ponto/registros/:p', caminho: '/api/rh/ponto/registros/x1', db, body: {} });
    assert.equal(por(reg).Funcionário, 'Maria da Silva'); assert.equal(por(reg).Dia, '01/12/2026'); assert.match(por(reg).Batida, /^Saída às /);
    const ac = await desc.montar({ chave: 'POST /api/rh/ponto/acertos/:p/responder', caminho: '/api/rh/ponto/acertos/a1/responder', db, body: { itens: [{ id: 'i1', aprovar: true }] } });
    assert.equal(por(ac).Funcionário, 'Maria da Silva'); assert.equal(por(ac)['Horários respondidos'], '1');
    const folha = await desc.montar({ chave: 'PUT /api/rh/funcionarios/:p/folha', caminho: '/api/rh/funcionarios/f1/folha', db, body: { de: '2026-12-01', ate: '2026-12-31', outrosDescontos: '150,50', senha: 'x' } });
    assert.equal(por(folha)['Outros descontos'], 'R$ 150,50'); assert.equal(por(folha).Funcionário, 'Maria da Silva');
    const cv = await desc.montar({ chave: 'PUT /api/rh/curriculos/:p', caminho: '/api/rh/curriculos/7', db, body: { status: 'Entrevista' } });
    assert.equal(por(cv).Candidato, 'João Pereira'); assert.equal(por(cv)['Novo(a) situação'], 'Entrevista');
    // sem `ver` (lerBanco:false): nenhum nome, só o corpo
    const sem = await desc.montar({ chave: 'PUT /api/rh/curriculos/:p', caminho: '/api/rh/curriculos/7', db, body: { status: 'Entrevista' }, lerBanco: false });
    assert.ok(!JSON.stringify(sem).includes('João')); assert.equal(sem.origem, 'generica');
});

test('RH importar ponto: mostra só "N batidas" (sem CPF/identificação das linhas) e não lê o banco', async () => {
    const linhas = [{ identificacao: '123.456.789-09', data: '2026-12-01', hora: '07:30' }, { identificacao: '98765432100', data: '2026-12-01', hora: '11:30' }, { identificacao: '12345678909', data: '2026-12-01', hora: '13:00' }];
    const db = new Proxy({}, { get() { throw new Error('não deveria ler o banco'); } });
    const d = await desc.montar({ chave: 'POST /api/rh/ponto/importar', caminho: '/api/rh/ponto/importar', db, body: { linhas } });
    assert.equal(d.origem, 'especifica'); assert.equal(d.titulo, 'Importar batidas de ponto');
    assert.equal(d.resumoCurto, '3 batidas');
    assert.equal(d.linhas.find((x) => x.rotulo === 'Batidas a importar').valor, '3');
    assert.ok(!/123\.?456|98765432100|12345678909|identificacao/i.test(JSON.stringify(d)), 'nenhum dado pessoal na descrição');
    const um = await desc.montar({ chave: 'POST /api/rh/ponto/importar', caminho: '/api/rh/ponto/importar', db, body: { linhas: linhas.slice(0, 1) } });
    assert.equal(um.resumoCurto, '1 batida');
    const vazio = await desc.montar({ chave: 'POST /api/rh/ponto/importar', caminho: '/api/rh/ponto/importar', db, body: {} });
    assert.equal(vazio.resumoCurto, '0 batidas');
});

test('estorno de receita AVULSA: os cartões avisam que ela é CANCELADA e sai da DRE; venda continua como antes', async () => {
    const db = (origem) => ({
        extratoLancamento: { findMany: async () => [{ id: 'L1', data: new Date('2026-09-17T15:00:00Z'), valor: dec(300), tipo: 'CREDITO', descricao: 'Pix recebido', contaFinanceiraCaId: 'c', pagamentoParcelaId: 'PG1' }] },
        pagamentoParcela: { findUnique: async () => ({ valorRecebido: dec(300), dataPagamento: new Date('2026-09-17T15:00:00Z'), parcela: { contaReceber: { origem } } }) },
        parcela: { findUnique: async () => ({ id: 'P1', numeroParcela: 1, valor: dec(300), dataVencimento: new Date('2026-09-17T15:00:00Z'), contaReceber: { origem, cliente: { Nome: 'Seguradora' } } }) },
        contaReceber: { findUnique: async () => ({ origem, valorTotal: dec(300), status: 'QUITADO', cliente: { Nome: 'Seguradora' } }) },
    });
    const casos = [
        ['POST /api/conciliacao-bancaria/:p/desfazer', '/api/conciliacao-bancaria/L1/desfazer', { acao: 'ESTORNAR_BAIXA', motivo: 'era venda' }],
        ['DELETE /api/contas-receber/:p/baixa', '/api/contas-receber/P1/baixa', {}],
        ['DELETE /api/contas-receber/:p/pagamentos/:p', '/api/contas-receber/P1/pagamentos/PG1', {}],
        ['PUT /api/contas-receber/:p/reverter-quitacao', '/api/contas-receber/C1/reverter-quitacao', {}],
    ];
    for (const [chave, caminho, body] of casos) {
        const avulsa = await desc.montar({ chave, caminho, body, db: db('RECEITA_AVULSA') });
        assert.equal(avulsa.origem, 'especifica', chave);
        assert.match(avulsa.alerta, /CANCELA a receita/, chave);
        assert.match(avulsa.alerta, /sai de Outras receitas na DRE/, chave);
        assert.ok(!avulsa.alerta.endsWith('…'), `${chave}: aviso cortado`);
        const venda = await desc.montar({ chave, caminho, body, db: db('ESPECIAL') });
        assert.ok(!/CANCELA|DRE/.test(String(venda.alerta)), `${chave}: venda não muda`);
    }
    // manter a baixa (ou sem escolha) não cancela nada: aviso de sempre
    for (const body of [{ acao: 'MANTER_BAIXA' }, {}]) {
        const d = await desc.montar({ chave: casos[0][0], caminho: casos[0][1], body, db: db('RECEITA_AVULSA') });
        assert.match(d.alerta, /volta a ficar pendente/);
        assert.ok(!/CANCELA/.test(d.alerta));
    }
});
