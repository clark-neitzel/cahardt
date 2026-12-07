// DESCRIÇÃO LEGÍVEL do pedido do agente (aba "Autorizações" do Luke): em vez de "POST /api/..." + JSON, o dono lê
// "Lançar despesas em lote pela conciliação — 17 lançamentos, R$ 5.842,30, Posto Primavera" com linhas, total e lista curta.
// Contrato com o frontend: docs/contrato-descricao-solicitacao.md.
//
// Regras que NÃO podem quebrar:
//  - NUNCA falhar o pedido por causa da descrição: `montar` captura tudo e cai no genérico;
//  - leituras no banco só aqui, com orçamento de tempo total curto (ORCAMENTO_MS) e limite de linhas; NUNCA dentro de transação
//    (quem chama monta ANTES de abrir a transação de criação do pedido);
//  - este módulo NÃO importa o prisma: recebe `db` de quem chama (o service de solicitações) — assim o teste injeta o mock;
//  - nada sensível: campo com nome de segredo é ignorado; texto livre cortado em 80; valores em R$ pt-BR; datas dd/mm/aaaa.
const { rotuloOuPadrao } = require('../config/agenteRotulos');
const { normalizarFormaPagamento } = require('../utils/formaPagamentoUtil');
const { ehReceitaAvulsa } = require('./receitaAvulsaService');

const VERSAO = 1;
const ORCAMENTO_MS = 3000;     // tempo total para TODAS as leituras de uma descrição
const MAX_LINHAS = 8;
const MAX_ITENS = 5;
const MAX_GENERICAS = 6;
const MAX_TEXTO = 80;
const MAX_ROTULO = 60;      // rótulo de linha (inclusive o que vem da CHAVE do corpo) nunca passa disto
const MAX_CHAVES_CORPO = 60; // quantas chaves do corpo a descrição genérica olha
const SENSIVEL = /senha|password|passwd|token|secret|authorization|api[-_]?key|credencia|cookie|segredo/i;

// ───────────────────────── formatação ─────────────────────────
const num = (v) => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (v && typeof v === 'object' && typeof v.toNumber === 'function') return v.toNumber(); // Decimal do Prisma
    if (typeof v !== 'string' || !v.trim()) return null;
    let t = v.trim().replace(/^R\$\s*/i, '');
    if (/^\d{1,3}(\.\d{3})*,\d+$/.test(t)) t = t.replace(/\./g, '').replace(',', '.');
    else t = t.replace(',', '.');
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
};
const arred = (n) => Math.round(n * 100) / 100;

/** R$ 1.234,56 (formatação manual: não depende do ICU do Node). */
function brl(v) {
    const n = num(v);
    if (n === null) return null;
    const neg = n < 0;
    const [i, d] = Math.abs(arred(n)).toFixed(2).split('.');
    return `${neg ? '-' : ''}R$ ${i.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${d}`;
}

/** dd/mm/aaaa a partir de 'YYYY-MM-DD', ISO ou Date (no fuso de São Paulo). null se não for data. */
function dataBR(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'string') {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim());
        if (m) return `${m[3]}/${m[2]}/${m[1]}`;
    }
    const d = v instanceof Date ? v : new Date(v);
    if (Number.isNaN(d.getTime())) return null;
    const s = d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }); // YYYY-MM-DD
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : null;
}

function txt(v, max = MAX_TEXTO) {
    if (v == null) return null;
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    if (typeof v !== 'string') return null;
    const t = v.replace(/\s+/g, ' ').trim();
    if (!t || /cah_ag_/i.test(t)) return null;
    return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** CPF/CNPJ MASCARADO (nunca completo, em nenhuma visão): CNPJ `**.***.123/0001-**`, CPF `***.456.***-**`; outro tamanho: só os 3 últimos. */
function documento(v) {
    const d = String(v == null ? '' : v).replace(/[^0-9A-Za-z]/g, '');
    if (!d) return null;
    if (/^\d{11}$/.test(d)) return `***.${d.slice(3, 6)}.***-**`;
    if (d.length === 14) return `**.***.${d.slice(5, 8)}/${d.slice(8, 12)}-**`;
    return d.length > 3 ? `${'*'.repeat(Math.min(d.length - 3, 17))}${d.slice(-3)}` : '***';
}

const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const sentidoValor = (v) => brl(Math.abs(num(v) || 0));

// ───────────────────────── leituras (com orçamento de tempo) ─────────────────────────
function criarContexto(db, agora = Date.now) {
    const fim = agora() + ORCAMENTO_MS;
    const ctx = { db, falhou: false };
    ctx.ler = async (fn) => { // devolve o resultado ou null (erro, timeout ou orçamento esgotado). Nunca lança.
        const restante = fim - agora();
        if (!db || restante <= 0) return null;
        let timer;
        try {
            return await Promise.race([
                Promise.resolve().then(fn),
                new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('tempo esgotado')), restante); }),
            ]);
        } catch (e) {
            ctx.falhou = true;
            console.warn('[AgenteDescricao] leitura ignorada (a descrição segue sem ela):', e && e.message);
            return null;
        } finally { clearTimeout(timer); }
    };
    return ctx;
}

// selects usados nas leituras — conferidos contra o schema por tests/agenteDescricao.test.js
const SEL = {
    contaFinanceira: { nomeBanco: true },
    fornecedor: { razaoSocial: true, nomeFantasia: true, cnpjCpf: true },
    extratoLancamento: { id: true, data: true, valor: true, tipo: true, descricao: true, contaFinanceiraCaId: true, pagamentoParcelaId: true },
    contaPagar: { descricao: true, valorTotal: true, status: true, fornecedor: { select: { razaoSocial: true } } },
    parcelaPagar: { id: true, numeroParcela: true, valor: true, dataVencimento: true, contaPagar: { select: { descricao: true, fornecedor: { select: { razaoSocial: true } } } } },
    pagamentoParcelaPagar: { valorPago: true, dataPagamento: true },
    parcela: { id: true, numeroParcela: true, valor: true, dataVencimento: true, contaReceber: { select: { origem: true, cliente: { select: { Nome: true } } } } },
    pagamentoParcela: { valorRecebido: true, dataPagamento: true, parcela: { select: { contaReceber: { select: { origem: true } } } } },
    contaReceber: { origem: true, valorTotal: true, status: true, cliente: { select: { Nome: true } } },
    notaEntrada: { numero: true, fornecedorNome: true, valorTotal: true, emissao: true },
    cliente: { Nome: true, Documento: true },
    vendedor: { nome: true },
    caixaDiario: { vendedorId: true, dataReferencia: true },
    categoriaDespesa: { nome: true },
    categoriaReceita: { nome: true },
    ajusteSaldoConta: { descricao: true, valor: true, data: true },
    produto: { id: true, nome: true, unidade: true, estoqueTotal: true },
    itemPcp: { id: true, nome: true, unidade: true, estoqueAtual: true },
    funcionario: { nome: true, cargo: true },
    pontoRegistro: { funcionarioId: true, dataReferencia: true, tipo: true, hora: true, funcionario: { select: { nome: true } } },
    pontoAcerto: { motivo: true, status: true, funcionario: { select: { nome: true } } },
    curriculo: { nome: true, areaInteresse: true, status: true },
};

const L = (ctx) => ({
    conta: (id) => (id ? ctx.ler(() => ctx.db.contaFinanceira.findUnique({ where: { id: String(id) }, select: SEL.contaFinanceira })) : null),
    fornecedor: (id) => (id ? ctx.ler(() => ctx.db.fornecedor.findUnique({ where: { id: String(id) }, select: SEL.fornecedor })) : null),
    lancamentos: (ids) => (ids && ids.length ? ctx.ler(() => ctx.db.extratoLancamento.findMany({ where: { id: { in: ids.map(String) } }, select: SEL.extratoLancamento, take: 200 })) : null),
    contaPagar: (id) => (id ? ctx.ler(() => ctx.db.contaPagar.findUnique({ where: { id: String(id) }, select: SEL.contaPagar })) : null),
    parcelaPagar: (id) => (id ? ctx.ler(() => ctx.db.parcelaPagar.findUnique({ where: { id: String(id) }, select: SEL.parcelaPagar })) : null),
    parcelasPagar: (ids) => (ids && ids.length ? ctx.ler(() => ctx.db.parcelaPagar.findMany({ where: { id: { in: ids.map(String).slice(0, 200) } }, select: SEL.parcelaPagar, take: 200 })) : null),
    pagamentoPagar: (id) => (id ? ctx.ler(() => ctx.db.pagamentoParcelaPagar.findUnique({ where: { id: String(id) }, select: SEL.pagamentoParcelaPagar })) : null),
    parcelaReceber: (id) => (id ? ctx.ler(() => ctx.db.parcela.findUnique({ where: { id: String(id) }, select: SEL.parcela })) : null),
    parcelasReceber: (ids) => (ids && ids.length ? ctx.ler(() => ctx.db.parcela.findMany({ where: { id: { in: ids.map(String).slice(0, 200) } }, select: SEL.parcela, take: 200 })) : null),
    pagamentoReceber: (id) => (id ? ctx.ler(() => ctx.db.pagamentoParcela.findUnique({ where: { id: String(id) }, select: SEL.pagamentoParcela })) : null),
    contaReceber: (id) => (id ? ctx.ler(() => ctx.db.contaReceber.findUnique({ where: { id: String(id) }, select: SEL.contaReceber })) : null),
    nota: (id) => (id ? ctx.ler(() => ctx.db.notaEntrada.findUnique({ where: { id: String(id) }, select: SEL.notaEntrada })) : null),
    cliente: (id) => (id ? ctx.ler(() => ctx.db.cliente.findUnique({ where: { UUID: String(id) }, select: SEL.cliente })) : null),
    vendedor: (id) => (id ? ctx.ler(() => ctx.db.vendedor.findUnique({ where: { id: String(id) }, select: SEL.vendedor })) : null),
    caixa: (id) => (id ? ctx.ler(() => ctx.db.caixaDiario.findUnique({ where: { id: String(id) }, select: SEL.caixaDiario })) : null),
    categoria: (id) => (id ? ctx.ler(() => ctx.db.categoriaDespesa.findUnique({ where: { id: String(id) }, select: SEL.categoriaDespesa })) : null),
    categoriaReceita: (id) => (id ? ctx.ler(() => ctx.db.categoriaReceita.findUnique({ where: { id: String(id) }, select: SEL.categoriaReceita })) : null),
    produto: (id) => (id ? ctx.ler(() => ctx.db.produto.findUnique({ where: { id: String(id) }, select: SEL.produto })) : null),
    produtos: (ids) => (ids && ids.length ? ctx.ler(() => ctx.db.produto.findMany({ where: { id: { in: ids.map(String).slice(0, 500) } }, select: SEL.produto, take: 500 })) : null),
    itensPcp: (ids) => (ids && ids.length ? ctx.ler(() => ctx.db.itemPcp.findMany({ where: { id: { in: ids.map(String).slice(0, 500) } }, select: SEL.itemPcp, take: 500 })) : null),
    itemPcp: (id) => (id ? ctx.ler(() => ctx.db.itemPcp.findUnique({ where: { id: String(id) }, select: SEL.itemPcp })) : null),
    funcionario: (id) => (id ? ctx.ler(() => ctx.db.funcionario.findUnique({ where: { id: String(id) }, select: SEL.funcionario })) : null),
    pontoRegistro: (id) => (id ? ctx.ler(() => ctx.db.pontoRegistro.findUnique({ where: { id: String(id) }, select: SEL.pontoRegistro })) : null),
    pontoAcerto: (id) => (id ? ctx.ler(() => ctx.db.pontoAcerto.findUnique({ where: { id: String(id) }, select: SEL.pontoAcerto })) : null),
    curriculo: (id) => { const n = Number(id); return Number.isInteger(n) ? ctx.ler(() => ctx.db.curriculo.findUnique({ where: { id: n }, select: SEL.curriculo })) : null; },
    ajuste: (id) => (id ? ctx.ler(() => ctx.db.ajusteSaldoConta.findUnique({ where: { id: String(id) }, select: SEL.ajusteSaldoConta })) : null),
});

// ───────────────────────── blocos de montagem ─────────────────────────
const linha = (rotulo, valor) => { const v = typeof valor === 'string' ? txt(valor, 120) : txt(valor == null ? null : String(valor), 120); return v ? { rotulo: txt(rotulo, MAX_ROTULO) || '?', valor: v } : null; };
const limpar = (arr) => arr.filter(Boolean);
const objeto = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const lista = (v) => (Array.isArray(v) ? v : []);
const nomeConta = (c) => (c && c.nomeBanco ? c.nomeBanco : null);
const nomeForn = (f) => (f ? (f.razaoSocial || f.nomeFantasia || null) : null);
const descLanc = (l) => [dataBR(l.data) || 's/ data', brl(l.valor), txt(l.descricao, 50) || 'sem descrição'].filter(Boolean).join(' · ');

const forma = (v) => { const t = normalizarFormaPagamento(v); return t ? txt(t, 40) : null; };

const segs = (caminho) => String(caminho || '').split('?')[0].split('/').filter(Boolean);

// ───────────────────────── resolvedores específicos ─────────────────────────
// Assinatura: async ({ body, caminho, ctx, l }) => { linhas, total?, itens?, itensRestantes?, alerta?, resumoCurto? } | null
const R = {};

// ── conciliação bancária ──
R['POST /api/conciliacao-bancaria/despesas-lote'] = async ({ body, l }) => {
    const ids = [...new Set(lista(body.lancamentoIds).filter((x) => typeof x === 'string'))];
    const [lancs, forn] = await Promise.all([l.lancamentos(ids), l.fornecedor(body.fornecedorId)]);
    const fornecedor = nomeForn(forn) || txt(body.fornecedorNovo) && `${txt(body.fornecedorNovo)} (novo cadastro)` || 'não informado';
    const linhas = [linha('Lançamentos do extrato', String(ids.length))];
    let total = null; let itens = []; let resto = 0; let curto = plural(ids.length, 'lançamento', 'lançamentos');
    let contaNome = null;
    if (lancs && lancs.length) {
        const valores = lancs.map((x) => num(x.valor) || 0);
        const soma = arred(valores.reduce((a, b) => a + b, 0));
        total = { rotulo: 'Total', valor: brl(soma) };
        const datas = lancs.map((x) => new Date(x.data).getTime()).filter(Number.isFinite).sort((a, b) => a - b);
        const cid = lancs[0].contaFinanceiraCaId;
        contaNome = nomeConta(await l.conta(cid));
        linhas.push(linha('Conta / banco', contaNome));
        linhas.push(linha('Fornecedor', fornecedor));
        linhas.push(linha('Categoria', txt(body.categoria) || 'sem categoria'));
        linhas.push(linha('Forma de pagamento', forma(body.metodoPagamento)));
        linhas.push(linha('Menor valor', brl(Math.min(...valores))));
        linhas.push(linha('Maior valor', brl(Math.max(...valores))));
        if (datas.length) linhas.push(linha('Período', `${dataBR(new Date(datas[0]))} a ${dataBR(new Date(datas[datas.length - 1]))}`));
        const ordenados = [...lancs].sort((a, b) => new Date(a.data) - new Date(b.data));
        itens = ordenados.slice(0, MAX_ITENS).map((x) => ({ texto: descLanc(x) }));
        resto = Math.max(0, ordenados.length - itens.length);
        curto = `${curto}, ${brl(soma)}, ${fornecedor}`;
    } else {
        linhas.push(linha('Fornecedor', fornecedor));
        linhas.push(linha('Categoria', txt(body.categoria) || 'sem categoria'));
        linhas.push(linha('Forma de pagamento', forma(body.metodoPagamento)));
        curto = `${curto}, ${fornecedor}`;
    }
    return { linhas: limpar(linhas).slice(0, MAX_LINHAS), total, itens, itensRestantes: resto, resumoCurto: curto,
        alerta: 'Cada lançamento vira uma despesa já paga e conciliada. Confira o fornecedor e a categoria: valem para todos.' };
};

R['POST /api/conciliacao-bancaria/:p/criar-despesa'] = async ({ body, caminho, l }) => {
    const [lanc] = (await l.lancamentos([segs(caminho)[2]])) || [];
    const forn = await l.fornecedor(body.fornecedorId);
    const fornecedor = nomeForn(forn) || (txt(body.fornecedorNovo) ? `${txt(body.fornecedorNovo)} (novo cadastro)` : null);
    const conta = lanc ? nomeConta(await l.conta(lanc.contaFinanceiraCaId)) : null;
    const linhas = limpar([
        linha('Descrição', body.descricao), linha('Fornecedor', fornecedor), linha('Categoria', body.categoria),
        lanc && linha('Valor que saiu do banco', brl(lanc.valor)), lanc && linha('Data do pagamento', dataBR(lanc.data)),
        linha('Conta / banco', conta), linha('Forma de pagamento', forma(body.metodoPagamento)),
        num(body.juros) > 0 && linha('Juros', brl(body.juros)), num(body.multa) > 0 && linha('Multa', brl(body.multa)),
    ]).slice(0, MAX_LINHAS);
    return { linhas, total: lanc ? { rotulo: 'Valor', valor: brl(lanc.valor) } : null,
        resumoCurto: [txt(body.descricao), lanc && brl(lanc.valor), fornecedor].filter(Boolean).join(', '),
        alerta: 'A despesa nasce já paga e a linha do extrato já fica conciliada (um passo só). Exige categoria e competência; fornecedor novo é cadastrado com o CNPJ.' };
};

R['POST /api/conciliacao-bancaria/:p/criar-receita'] = async ({ body, caminho, l }) => {
    const [lanc] = (await l.lancamentos([segs(caminho)[2]])) || [];
    const [cli, cat] = await Promise.all([l.cliente(body.clienteId), l.categoriaReceita(body.categoriaReceitaId)]);
    const conta = lanc ? nomeConta(await l.conta(lanc.contaFinanceiraCaId)) : null;
    const comp = /^(\d{4})-(\d{2})/.exec(String(body.competencia || ''));
    const linhas = limpar([
        linha('Histórico', body.descricao), linha('Cliente', cli && cli.Nome), linha('Categoria', cat && cat.nome),
        lanc && linha('Valor que entrou no banco', brl(lanc.valor)), lanc && linha('Data do recebimento', dataBR(lanc.data)),
        linha('Conta / banco', conta), linha('Forma de pagamento', forma(body.metodoPagamento)),
        comp && linha('Competência', `${comp[2]}/${comp[1]}`),
    ]).slice(0, MAX_LINHAS);
    return { linhas, total: lanc ? { rotulo: 'Valor', valor: brl(lanc.valor) } : null,
        resumoCurto: [txt(body.descricao), lanc && brl(lanc.valor), cli && txt(cli.Nome)].filter(Boolean).join(', '),
        alerta: 'A receita nasce já recebida e a linha do extrato já fica conciliada (um passo só). Não gera pedido, venda nem nota fiscal e não entra no faturamento.' };
};

R['POST /api/conciliacao-bancaria/:p/transferencia'] = async ({ body, caminho, l }) => {
    const [lanc] = (await l.lancamentos([segs(caminho)[2]])) || [];
    if (!lanc) return { linhas: limpar([linha('Outra conta', txt(body.outraContaId) ? 'conta escolhida' : 'conta fora do sistema'), linha('Observação', body.obs)]), resumoCurto: '' };
    const outra = body.outraContaId ? await l.conta(body.outraContaId) : null;
    const daConta = await l.conta(lanc.contaFinanceiraCaId);
    const extrato = nomeConta(daConta) || 'conta do extrato';
    const contraparte = body.outraContaId ? (nomeConta(outra) || 'outra conta') : 'conta fora do sistema';
    const credito = lanc.tipo === 'CREDITO';
    const origem = credito ? contraparte : extrato; const destino = credito ? extrato : contraparte;
    return { linhas: limpar([
        linha('Valor', brl(lanc.valor)), linha('Sai da conta', origem), linha('Entra na conta', destino), linha('Data', dataBR(lanc.data)),
        linha('Lançamento do extrato', descLanc(lanc)), linha('Observação', body.obs),
    ]), total: { rotulo: 'Valor transferido', valor: brl(lanc.valor) }, resumoCurto: `${brl(lanc.valor)}, ${origem} para ${destino}` };
};

R['POST /api/conciliacao-bancaria/:p/conciliar'] = async ({ body, caminho, l }) => {
    const [lanc] = (await l.lancamentos([segs(caminho)[2]])) || [];
    const tipo = body.pagamentoParcelaPagarId ? 'uma baixa de conta a pagar' : (body.pagamentoParcelaId ? 'uma baixa de conta a receber' : null);
    const linhas = limpar([lanc && linha('Lançamento do extrato', descLanc(lanc)), tipo && linha('Vincular a', tipo)]);
    return { linhas, total: lanc ? { rotulo: 'Valor', valor: brl(lanc.valor) } : null, resumoCurto: lanc ? descLanc(lanc) : '' };
};

R['POST /api/conciliacao-bancaria/:p/conciliar-varios'] = async ({ body, caminho, l }) => {
    const [lanc] = (await l.lancamentos([segs(caminho)[2]])) || [];
    const ids = lista(body.parcelaPagarIds);
    const parcelas = await l.parcelasPagar(ids);
    const soma = parcelas && parcelas.length ? arred(parcelas.reduce((a, p) => a + (num(p.valor) || 0), 0)) : null;
    const linhas = limpar([
        lanc && linha('Lançamento do extrato', descLanc(lanc)), linha('Títulos a pagar', plural(ids.length, 'título', 'títulos')),
        soma !== null && linha('Soma dos títulos', brl(soma)), num(body.valorConciliadoEsperado) != null && linha('Valor a conciliar', brl(body.valorConciliadoEsperado)),
        num(body.juros) > 0 && linha('Juros', brl(body.juros)), num(body.multa) > 0 && linha('Multa', brl(body.multa)), linha('Forma de pagamento', forma(body.metodoPagamento)),
    ]);
    const itens = (parcelas || []).slice(0, MAX_ITENS).map((p) => ({ texto: textoParcelaPagar(p) }));
    return { linhas, itens, itensRestantes: Math.max(0, (parcelas || []).length - itens.length), total: soma !== null ? { rotulo: 'Total dos títulos', valor: brl(soma) } : null,
        resumoCurto: `${plural(ids.length, 'título', 'títulos')}${soma !== null ? `, ${brl(soma)}` : ''}` };
};

// Receita avulsa nunca volta a ficar em aberto: todo estorno dela CANCELA (ver receitaAvulsaService).
const ALERTA_ESTORNO_AVULSA = 'Atenção: é uma receita avulsa. Estornar CANCELA a receita: ela sai de Outras receitas na DRE, não volta a ficar em aberto e a linha do extrato ligada a ela volta para Pendente.';

R['POST /api/conciliacao-bancaria/:p/desfazer'] = async ({ body, caminho, l }) => {
    const [lanc] = (await l.lancamentos([segs(caminho)[2]])) || [];
    const estorna = String(body.acao || '').toUpperCase() === 'ESTORNAR_BAIXA';
    const pg = estorna && lanc && lanc.pagamentoParcelaId ? await l.pagamentoReceber(lanc.pagamentoParcelaId) : null;
    const avulsa = ehReceitaAvulsa(pg && pg.parcela && pg.parcela.contaReceber);
    return { linhas: limpar([lanc && linha('Lançamento do extrato', descLanc(lanc)), avulsa && linha('O que será feito', 'Estornar e CANCELAR a receita'), avulsa && linha('Motivo', body.motivo)]),
        resumoCurto: lanc ? descLanc(lanc) : '',
        alerta: avulsa ? ALERTA_ESTORNO_AVULSA : 'O lançamento volta a ficar pendente; se estava em grupo, o grupo inteiro é desfeito. Numa saída conciliada com uma baixa, quem desfaz escolhe manter a baixa paga ou estornar também (motivo obrigatório; fica registrado).' };
};

R['POST /api/conciliacao-bancaria/:p/ignorar'] = async ({ body, caminho, l }) => {
    const [lanc] = (await l.lancamentos([segs(caminho)[2]])) || [];
    return { linhas: limpar([lanc && linha('Lançamento do extrato', descLanc(lanc)), linha('Motivo', body.obs)]), resumoCurto: lanc ? descLanc(lanc) : '' };
};

R['POST /api/conciliacao-bancaria/importar'] = async ({ body, l }) => {
    const conta = await l.conta(body.contaFinanceiraCaId);
    return { linhas: limpar([linha('Banco / caixa', nomeConta(conta)), linha('Forçar a importação', body.forcar ? 'sim (ignora a trava de conta errada)' : null)]), resumoCurto: nomeConta(conta) || '' };
};

// ── contas a pagar ──
function textoParcelaPagar(p) {
    const forn = p.contaPagar && p.contaPagar.fornecedor ? p.contaPagar.fornecedor.razaoSocial : null;
    return `${txt(p.contaPagar && p.contaPagar.descricao, 40) || 'conta'}${forn ? ` (${txt(forn, 30)})` : ''} · parcela ${p.numeroParcela} · vence ${dataBR(p.dataVencimento) || '?'} · ${brl(p.valor) || ''}`.trim();
}

R['POST /api/contas-pagar'] = async ({ body, l }) => {
    const parcelas = lista(body.parcelas);
    const soma = arred(parcelas.reduce((a, p) => a + (num(objeto(p).valor) || 0), 0));
    const venc = parcelas.map((p) => objeto(p).dataVencimento).filter(Boolean).sort();
    const forn = await l.fornecedor(body.fornecedorId);
    const conta = body.contaFinanceiraCaId ? await l.conta(body.contaFinanceiraCaId) : null;
    const pago = body.pago === true || body.pago === 'true' || !!body.dataPagamento;
    const itens = lista(body.itens);
    const linhas = limpar([
        linha('Fornecedor', nomeForn(forn) || (body.fornecedorId ? null : 'não informado')), linha('Descrição', body.descricao),
        soma > 0 && linha('Valor total', brl(soma)),
        parcelas.length && linha('Parcelas', `${plural(parcelas.length, 'parcela', 'parcelas')}${venc.length ? ` — 1º vencimento ${dataBR(venc[0])}` : ''}`),
        linha('Categoria', body.categoria), linha('Nota / documento', body.numeroNota), linha('Banco / caixa', nomeConta(conta)),
        linha('Situação', pago ? `já paga${body.dataPagamento ? ` em ${dataBR(body.dataPagamento)}` : ''}` : 'a pagar'),
    ]).slice(0, MAX_LINHAS);
    return { linhas, total: soma > 0 ? { rotulo: 'Valor total', valor: brl(soma) } : null,
        resumoCurto: [txt(body.descricao), soma > 0 ? brl(soma) : null].filter(Boolean).join(' · '),
        alerta: itens.length ? 'A despesa leva produtos: dá entrada no estoque e altera o custo, sem nota fiscal.' : (pago ? 'A despesa já nasce paga (é uma baixa).' : null) };
};

const CAMPOS_EDITAR_CONTA = { descricao: 'Nova descrição', categoria: 'Nova categoria', numeroNota: 'Novo nº do documento', observacoes: 'Novas observações', competencia: 'Nova competência', metodoPagamentoCA: 'Nova forma de pagamento' };
async function cabecalhoConta(id, l) {
    const c = await l.contaPagar(id);
    if (!c) return { c: null, linhas: [] };
    const forn = c.fornecedor && c.fornecedor.razaoSocial;
    return { c, linhas: limpar([linha('Conta', c.descricao), linha('Fornecedor', forn), linha('Valor total', brl(c.valorTotal)), linha('Situação atual', String(c.status || '').toLowerCase())]) };
}

R['PUT /api/contas-pagar/:p'] = async ({ body, caminho, l }) => {
    const { c, linhas } = await cabecalhoConta(segs(caminho)[2], l);
    const muda = [];
    for (const [k, rot] of Object.entries(CAMPOS_EDITAR_CONTA)) if (body[k] !== undefined) muda.push(linha(rot, body[k] === null || body[k] === '' ? '(vazio)' : String(body[k])));
    if (body.fornecedorId !== undefined) muda.push(linha('Novo fornecedor', nomeForn(await l.fornecedor(body.fornecedorId)) || '(vazio)'));
    if (body.valorTotal !== undefined && body.valorTotal !== null) muda.push(linha('Novo valor total', brl(body.valorTotal)));
    if (Array.isArray(body.parcelas)) muda.push(linha('Novas parcelas', plural(body.parcelas.length, 'parcela', 'parcelas')));
    return { linhas: [...linhas, ...limpar(muda)].slice(0, MAX_LINHAS), resumoCurto: c ? txt(c.descricao, 60) : '' };
};

R['PUT /api/contas-pagar/:p/itens'] = async ({ body, caminho, l }) => {
    const { c, linhas } = await cabecalhoConta(segs(caminho)[2], l);
    return { linhas: [...linhas, ...limpar([linha('Produtos informados', String(lista(body.itens).length))])], resumoCurto: c ? txt(c.descricao, 60) : '',
        alerta: 'Corrigir os produtos pode mexer no estoque e no custo.' };
};

R['POST /api/contas-pagar/:p/cancelar'] = async ({ caminho, l }) => {
    const { c, linhas } = await cabecalhoConta(segs(caminho)[2], l);
    return { linhas, total: c ? { rotulo: 'Valor da conta', valor: brl(c.valorTotal) } : null, resumoCurto: c ? `${txt(c.descricao, 60)}, ${brl(c.valorTotal)}` : '' };
};

R['POST /api/contas-pagar/:p/parcelas/:p/baixar'] = async ({ body, caminho, l }) => {
    const p = await l.parcelaPagar(segs(caminho)[4]);
    const conta = body.contaFinanceiraCaId ? await l.conta(body.contaFinanceiraCaId) : null;
    const linhas = limpar([
        p && linha('Conta', p.contaPagar && p.contaPagar.descricao), p && p.contaPagar && p.contaPagar.fornecedor && linha('Fornecedor', p.contaPagar.fornecedor.razaoSocial),
        p && linha('Parcela', `${p.numeroParcela} — vence ${dataBR(p.dataVencimento)} — ${brl(p.valor)}`),
        linha('Valor pago', brl(body.valorPago)), num(body.juros) > 0 && linha('Juros', brl(body.juros)), num(body.multa) > 0 && linha('Multa', brl(body.multa)),
        num(body.desconto) > 0 && linha('Desconto', brl(body.desconto)), linha('Data do pagamento', dataBR(body.dataPagamento) || 'hoje'),
        linha('Forma de pagamento', forma(body.formaPagamento)), linha('Banco / caixa', nomeConta(conta)),
    ]).slice(0, MAX_LINHAS);
    return { linhas, total: num(body.valorPago) ? { rotulo: 'Valor pago', valor: brl(body.valorPago) } : null,
        resumoCurto: [p && txt(p.contaPagar && p.contaPagar.descricao, 50), brl(body.valorPago)].filter(Boolean).join(', ') };
};

R['POST /api/contas-pagar/baixar-lote'] = async ({ body, l }) => {
    const ids = [...new Set(lista(body.parcelaIds))];
    const ps = await l.parcelasPagar(ids);
    const conta = body.contaFinanceiraCaId ? await l.conta(body.contaFinanceiraCaId) : null;
    const soma = ps && ps.length ? arred(ps.reduce((a, p) => a + (num(p.valor) || 0), 0)) : null;
    const itens = (ps || []).slice(0, MAX_ITENS).map((p) => ({ texto: textoParcelaPagar(p) }));
    return { linhas: limpar([linha('Parcelas', plural(ids.length, 'parcela', 'parcelas')), linha('Data do pagamento', dataBR(body.dataPagamento) || 'hoje'),
        linha('Forma de pagamento', forma(body.metodoPagamento)), linha('Banco / caixa', nomeConta(conta))]),
    total: soma !== null ? { rotulo: 'Total a pagar', valor: brl(soma) } : null, itens, itensRestantes: Math.max(0, (ps ? ps.length : ids.length) - itens.length),
    resumoCurto: `${plural(ids.length, 'parcela', 'parcelas')}${soma !== null ? `, ${brl(soma)}` : ''}` };
};

R['POST /api/contas-pagar/:p/parcelas/:p/estorno'] = async ({ body, caminho, l }) => {
    const s = segs(caminho);
    const [p, pg] = await Promise.all([l.parcelaPagar(s[4]), l.pagamentoPagar(body.pagamentoId)]);
    return { linhas: limpar([p && linha('Conta', p.contaPagar && p.contaPagar.descricao), p && linha('Parcela', `${p.numeroParcela} — vence ${dataBR(p.dataVencimento)} — ${brl(p.valor)}`),
        pg && linha('Pagamento a estornar', `${brl(pg.valorPago)} em ${dataBR(pg.dataPagamento)}`)]),
    total: pg ? { rotulo: 'Valor estornado', valor: brl(pg.valorPago) } : null, resumoCurto: pg ? `${brl(pg.valorPago)} de ${dataBR(pg.dataPagamento)}` : '',
    alerta: 'A parcela volta a ficar em aberto.' };
};

// ── contas a receber ──
function textoParcelaReceber(p) {
    const cli = p.contaReceber && p.contaReceber.cliente ? p.contaReceber.cliente.Nome : null;
    return `${txt(cli, 40) || 'cliente'} · parcela ${p.numeroParcela} · vence ${dataBR(p.dataVencimento) || '?'} · ${brl(p.valor) || ''}`.trim();
}
const nomeCliParcela = (p) => (p && p.contaReceber && p.contaReceber.cliente ? p.contaReceber.cliente.Nome : null);

R['POST /api/contas-receber/:p/baixa'] = async ({ body, caminho, l }) => {
    const p = await l.parcelaReceber(segs(caminho)[2]);
    const recebido = body.valorRecebido !== undefined ? body.valorRecebido : body.valorPago;
    const conta = body.contaFinanceiraCaId ? await l.conta(body.contaFinanceiraCaId) : null;
    return { linhas: limpar([p && linha('Cliente', nomeCliParcela(p)), p && linha('Parcela', `${p.numeroParcela} — vence ${dataBR(p.dataVencimento)} — ${brl(p.valor)}`),
        linha('Valor recebido', brl(recebido)), num(body.valorDesconto) > 0 && linha('Desconto', brl(body.valorDesconto)), linha('Motivo do desconto', body.motivoDesconto),
        linha('Forma de recebimento', forma(body.formaPagamento)), linha('Data', dataBR(body.dataPagamento) || 'hoje'), linha('Banco / caixa', nomeConta(conta))]).slice(0, MAX_LINHAS),
    total: num(recebido) ? { rotulo: 'Valor recebido', valor: brl(recebido) } : null,
    resumoCurto: [p && txt(nomeCliParcela(p), 50), brl(recebido)].filter(Boolean).join(', ') };
};

R['POST /api/contas-receber/baixa-lote'] = async ({ body, l }) => {
    const ids = [...new Set(lista(body.parcelaIds))];
    const ps = await l.parcelasReceber(ids);
    const soma = ps && ps.length ? arred(ps.reduce((a, p) => a + (num(p.valor) || 0), 0)) : null;
    const itens = (ps || []).slice(0, MAX_ITENS).map((p) => ({ texto: textoParcelaReceber(p) }));
    const conta = body.contaFinanceiraCaId ? await l.conta(body.contaFinanceiraCaId) : null;
    return { linhas: limpar([linha('Parcelas', plural(ids.length, 'parcela', 'parcelas')), linha('Forma de recebimento', forma(body.formaPagamento)),
        linha('Data', dataBR(body.dataPagamento) || 'hoje'), linha('Banco / caixa', nomeConta(conta))]),
    total: soma !== null ? { rotulo: 'Total a receber', valor: brl(soma) } : null, itens, itensRestantes: Math.max(0, (ps ? ps.length : ids.length) - itens.length),
    resumoCurto: `${plural(ids.length, 'parcela', 'parcelas')}${soma !== null ? `, ${brl(soma)}` : ''}` };
};

R['DELETE /api/contas-receber/:p/baixa'] = async ({ caminho, l }) => {
    const p = await l.parcelaReceber(segs(caminho)[2]);
    return { linhas: limpar([p && linha('Cliente', nomeCliParcela(p)), p && linha('Parcela', `${p.numeroParcela} — vence ${dataBR(p.dataVencimento)} — ${brl(p.valor)}`)]),
        resumoCurto: p ? `${txt(nomeCliParcela(p), 50) || 'parcela'}, ${brl(p.valor)}` : '',
        alerta: ehReceitaAvulsa(p && p.contaReceber) ? ALERTA_ESTORNO_AVULSA : 'Todos os pagamentos da parcela serão estornados e ela volta a ficar em aberto.' };
};

R['DELETE /api/contas-receber/:p/pagamentos/:p'] = async ({ caminho, l }) => {
    const s = segs(caminho);
    const [p, pg] = await Promise.all([l.parcelaReceber(s[2]), l.pagamentoReceber(s[4])]);
    return { linhas: limpar([p && linha('Cliente', nomeCliParcela(p)), p && linha('Parcela', `${p.numeroParcela} — vence ${dataBR(p.dataVencimento)} — ${brl(p.valor)}`),
        pg && linha('Pagamento a estornar', `${brl(pg.valorRecebido)} em ${dataBR(pg.dataPagamento)}`)]),
    total: pg ? { rotulo: 'Valor estornado', valor: brl(pg.valorRecebido) } : null, resumoCurto: pg ? `${txt(nomeCliParcela(p), 40) || 'parcela'}, ${brl(pg.valorRecebido)}` : '',
    alerta: ehReceitaAvulsa(p && p.contaReceber) ? ALERTA_ESTORNO_AVULSA : null };
};

const resolverContaReceber = async ({ caminho, l }, { estorno = false } = {}) => {
    const c = await l.contaReceber(segs(caminho)[2]);
    return { linhas: limpar([c && linha('Cliente', c.cliente && c.cliente.Nome), c && linha('Valor da conta', brl(c.valorTotal)), c && linha('Situação atual', String(c.status || '').toLowerCase())]),
        total: c ? { rotulo: 'Valor da conta', valor: brl(c.valorTotal) } : null, resumoCurto: c ? `${txt(c.cliente && c.cliente.Nome, 50) || 'conta'}, ${brl(c.valorTotal)}` : '',
        alerta: estorno && ehReceitaAvulsa(c) ? ALERTA_ESTORNO_AVULSA : null };
};
R['PATCH /api/contas-receber/:p/cancelar'] = resolverContaReceber;
R['PATCH /api/contas-receber/:p/reverter-cancelamento'] = resolverContaReceber;
R['PUT /api/contas-receber/:p/reverter-quitacao'] = (args) => resolverContaReceber(args, { estorno: true });

// ── notas recebidas ──
async function cabecalhoNota(id, l) {
    const n = await l.nota(id);
    if (!n) return { n: null, linhas: [] };
    return { n, linhas: limpar([linha('Fornecedor', n.fornecedorNome), linha('Nota nº', n.numero), linha('Valor da nota', brl(n.valorTotal)), linha('Emissão', dataBR(n.emissao))]) };
}
const curtoNota = (n) => (n ? [txt(n.fornecedorNome, 40), n.numero ? `nota ${txt(n.numero, 20)}` : null, brl(n.valorTotal)].filter(Boolean).join(', ') : '');

R['POST /api/notas-entrada/:p/gerar-conta'] = async ({ body, caminho, l }) => {
    const { n, linhas } = await cabecalhoNota(segs(caminho)[2], l);
    const parcelas = lista(body.parcelas); const conta = body.contaFinanceiraCaId ? await l.conta(body.contaFinanceiraCaId) : null;
    const pago = body.pago === true || body.pago === 'true';
    return { linhas: [...linhas, ...limpar([parcelas.length && linha('Parcelas', plural(parcelas.length, 'parcela', 'parcelas')), linha('Categoria', body.categoriaPadrao),
        linha('Banco / caixa', nomeConta(conta)), linha('Situação', pago ? `já paga${body.dataPagamento ? ` em ${dataBR(body.dataPagamento)}` : ''}` : 'a pagar')])].slice(0, MAX_LINHAS),
    total: n ? { rotulo: 'Valor da nota', valor: brl(n.valorTotal) } : null, resumoCurto: curtoNota(n),
    alerta: lista(body.itens).length ? 'Classificar errado esconde uma dívida ou mexe no estoque: confira a classificação dos itens.' : null };
};

const MOTIVOS_ENTRADA = { BONIFICACAO: 'Bonificação', AMOSTRA: 'Amostra', REMESSA_TROCA: 'Remessa de troca', COMODATO: 'Comodato', OUTRO: 'Outro' };
R['POST /api/notas-entrada/:p/registrar-entrada'] = async ({ body, caminho, l }) => {
    const { n, linhas } = await cabecalhoNota(segs(caminho)[2], l);
    return { linhas: [...linhas, ...limpar([linha('Motivo', MOTIVOS_ENTRADA[String(body.motivo || '').toUpperCase()] || body.motivo)])], resumoCurto: curtoNota(n),
        alerta: 'Dá entrada no estoque SEM criar conta a pagar: a nota não será cobrada.' };
};

R['POST /api/notas-entrada/:p/vincular-parcelas'] = async ({ body, caminho, l }) => {
    const { n, linhas } = await cabecalhoNota(segs(caminho)[2], l);
    return { linhas: [...linhas, ...limpar([linha('Parcelas vinculadas', String(lista(body.vinculos).length)), linha('Se houver diferença', body.acaoDiferenca)])], resumoCurto: curtoNota(n) };
};

R['POST /api/notas-entrada/:p/ignorar'] = async ({ caminho, l }) => { const { n, linhas } = await cabecalhoNota(segs(caminho)[2], l); return { linhas, resumoCurto: curtoNota(n) }; };
R['POST /api/notas-entrada/:p/desfazer-entrada'] = R['POST /api/notas-entrada/:p/ignorar'];
R['POST /api/notas-entrada/:p/reativar'] = R['POST /api/notas-entrada/:p/ignorar'];
R['POST /api/notas-entrada/:p/desvincular-parcelas'] = R['POST /api/notas-entrada/:p/ignorar'];
R['POST /api/notas-entrada/:p/cancelar-conferencia'] = R['POST /api/notas-entrada/:p/ignorar'];

R['POST /api/notas-entrada/lancar-manual'] = async ({ body }) => {
    const total = num(body.valorTotal);
    return { linhas: limpar([linha('Fornecedor', body.fornecedorNome), linha('CNPJ/CPF', documento(body.fornecedorCnpj)), linha('Nota nº', body.numero),
        linha('Tipo', String(body.tipo || '').toUpperCase() === 'NFE' ? 'NF-e (produtos)' : 'NFS-e (serviço)'), linha('Valor da nota', brl(body.valorTotal)), linha('Emissão', dataBR(body.emissao))]),
    total: total ? { rotulo: 'Valor da nota', valor: brl(total) } : null, resumoCurto: [txt(body.fornecedorNome, 40), body.numero ? `nota ${txt(body.numero, 20)}` : null, brl(total)].filter(Boolean).join(', ') };
};

// ── fornecedores e clientes ──
const linhasFornecedor = (b) => limpar([linha('Nome', b.razaoSocial), linha('Nome fantasia', b.nomeFantasia), linha('CNPJ/CPF', documento(b.cnpjCpf)), linha('E-mail', b.email),
    linha('Telefone', b.telefone), b.cidade && linha('Cidade', `${txt(b.cidade, 40)}${b.uf ? `/${txt(b.uf, 2)}` : ''}`)]);

R['POST /api/fornecedores'] = async ({ body }) => ({ linhas: linhasFornecedor(body), resumoCurto: [txt(body.razaoSocial, 60), documento(body.cnpjCpf)].filter(Boolean).join(', ') });
R['PUT /api/fornecedores/:p'] = async ({ body, caminho, l }) => {
    const f = await l.fornecedor(segs(caminho)[2]);
    const muda = linhasFornecedor(body).map((x) => ({ rotulo: `Novo(a) ${x.rotulo.toLowerCase()}`, valor: x.valor }));
    if (body.ativo !== undefined) muda.push({ rotulo: 'Situação', valor: body.ativo === false ? 'inativar' : 'ativar' });
    return { linhas: [...limpar([f && linha('Fornecedor atual', `${nomeForn(f)}${f.cnpjCpf ? ` (${documento(f.cnpjCpf)})` : ''}`)]), ...muda].slice(0, MAX_LINHAS), resumoCurto: f ? txt(nomeForn(f), 60) : '' };
};
R['POST /api/fornecedores/:p/excluir'] = async ({ caminho, l }) => {
    const f = await l.fornecedor(segs(caminho)[2]);
    return { linhas: limpar([f && linha('Fornecedor', nomeForn(f)), f && linha('CNPJ/CPF', documento(f.cnpjCpf))]), resumoCurto: f ? txt(nomeForn(f), 60) : '',
        alerta: 'Se o fornecedor já tem movimento, ele será apenas inativado.' };
};

R['POST /api/clientes'] = async ({ body }) => ({
    linhas: limpar([linha('Nome', body.Nome || body.nome), linha('Nome fantasia', body.NomeFantasia), linha('CPF/CNPJ', documento(body.Documento)), linha('Telefone', body.Telefone), linha('E-mail', body.Email)]),
    resumoCurto: [txt(body.Nome || body.nome, 60), documento(body.Documento)].filter(Boolean).join(', ') });
R['PATCH /api/clientes/:p'] = async ({ body, caminho, l }) => {
    const c = await l.cliente(segs(caminho)[2]);
    const g = genericas(body, 5);
    return { linhas: [...limpar([c && linha('Cliente', `${txt(c.Nome, 60)}${c.Documento ? ` (${documento(c.Documento)})` : ''}`)]), ...g.linhas.map((x) => ({ rotulo: `Novo(a) ${x.rotulo.toLowerCase()}`, valor: x.valor }))].slice(0, MAX_LINHAS), resumoCurto: c ? txt(c.Nome, 60) : g.resumoCurto };
};

// ── caixa ──
async function resolverCaixa({ body, l }) {
    const cx = body.id ? await l.caixa(body.id) : null;
    const vId = body.vendedorId || (cx && cx.vendedorId);
    const v = vId ? await l.vendedor(vId) : null;
    const data = body.data || (cx && cx.dataReferencia);
    return { linhas: limpar([v && linha('Caixa de', v.nome), data && linha('Dia', dataBR(data)), body.motivo && linha('Motivo', body.motivo), body.obsAdmin && linha('Observação', body.obsAdmin),
        body.valor !== undefined && linha('Valor', brl(body.valor))]), resumoCurto: [v && txt(v.nome, 40), data && dataBR(data)].filter(Boolean).join(', ') };
}
for (const k of ['POST /api/caixa/fechar', 'POST /api/caixa/conferir', 'POST /api/caixa/reverter-conferencia', 'POST /api/caixa/reabrir', 'PATCH /api/caixa/adiantamento']) R[k] = resolverCaixa;

R['POST /api/caixa/quitar-ca'] = async ({ body }) => ({ linhas: limpar([linha('Pedidos a quitar', String(lista(body.pedidoIds).length)), linha('Data do pagamento', dataBR(body.dataPagamento) || 'hoje')]),
    resumoCurto: plural(lista(body.pedidoIds).length, 'pedido', 'pedidos') });
R['POST /api/caixa/cobrancas-rota/baixar'] = async ({ body }) => ({ linhas: limpar([linha('Cobranças a baixar', String(lista(body.ids).length))]), resumoCurto: plural(lista(body.ids).length, 'cobrança', 'cobranças') });

// ── financeiro gerencial ──
R['POST /api/financeiro-gerencial/por-conta/ajuste'] = async ({ body, l }) => {
    const conta = body.contaId && body.contaId !== 'sem' ? await l.conta(body.contaId) : null;
    const saida = String(body.tipo || '').toUpperCase() === 'SAIDA';
    return { linhas: limpar([linha('Conta', nomeConta(conta) || 'não informada'), linha('Tipo', saida ? 'saída (diminui o saldo)' : 'entrada (aumenta o saldo)'), linha('Valor', brl(body.valor)),
        linha('Data', dataBR(body.data)), linha('Motivo', body.descricao)]), total: num(body.valor) ? { rotulo: saida ? 'Saída' : 'Entrada', valor: brl(body.valor) } : null,
    resumoCurto: `${saida ? 'saída' : 'entrada'} de ${brl(body.valor) || '?'}${nomeConta(conta) ? ` em ${nomeConta(conta)}` : ''}`, alerta: 'Ajuste manual muda o saldo da conta sem lançamento de origem.' };
};
R['DELETE /api/financeiro-gerencial/por-conta/ajuste/:p'] = async ({ caminho, l }) => {
    const a = await l.ajuste(segs(caminho)[4]);
    return { linhas: limpar([a && linha('Ajuste', a.descricao), a && linha('Valor', brl(a.valor)), a && linha('Data', dataBR(a.data))]), resumoCurto: a ? `${txt(a.descricao, 50)}, ${brl(a.valor)}` : '' };
};
R['POST /api/financeiro-gerencial/categorias-despesa'] = async ({ body }) => ({ linhas: limpar([linha('Nome da categoria', body.nome), linha('Classificação', body.classificacao)]), resumoCurto: txt(body.nome, 60) || '' });
R['DELETE /api/financeiro-gerencial/categorias-despesa/:p'] = async ({ caminho, l }) => {
    const c = await l.categoria(segs(caminho)[3]);
    return { linhas: limpar([c && linha('Categoria', c.nome)]), resumoCurto: c ? txt(c.nome, 60) : '' };
};
R['PUT /api/financeiro-gerencial/categorias-despesa'] = async ({ body }) => {
    const ls = lista(body.categorias);
    return { linhas: limpar([linha('Categorias a alterar', String(ls.length))]), itens: ls.slice(0, MAX_ITENS).map((c) => ({ texto: `${txt(objeto(c).nome, 40) || '?'} → ${txt(objeto(c).classificacao, 30) || '?'}` })),
        itensRestantes: Math.max(0, ls.length - MAX_ITENS), resumoCurto: plural(ls.length, 'categoria', 'categorias'), alerta: 'Mudar a classificação muda a DRE e os indicadores.' };
};

// ── RH (funcionários, ponto, currículos): mostrar o NOME da pessoa, nunca o id ──
const TIPOS_MARCACAO_TXT = { FALTA: 'falta', ABONO: 'abono', ATESTADO: 'atestado', FERIAS: 'férias', FOLGA: 'folga' };
const tipoMarcacao = (t) => (t ? (TIPOS_MARCACAO_TXT[String(t).toUpperCase()] || txt(String(t).toLowerCase(), 30)) : null);
const horaHM = (v) => { const d = v instanceof Date ? v : new Date(v); return Number.isNaN(d.getTime()) ? null : d.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }); };
const nomeFunc = (f) => (f && f.nome ? txt(f.nome, 60) : null);

R['PUT /api/rh/funcionarios/:p'] = async ({ body, caminho, l }) => {
    const f = await l.funcionario(segs(caminho)[3]);
    const g = genericas(body, 5);
    return { linhas: [...limpar([f && linha('Funcionário', `${nomeFunc(f)}${f.cargo ? ` (${txt(f.cargo, 30)})` : ''}`)]), ...g.linhas.map((x) => ({ rotulo: `Novo(a) ${x.rotulo.toLowerCase()}`, valor: x.valor }))].slice(0, MAX_LINHAS),
        resumoCurto: f ? nomeFunc(f) : g.resumoCurto };
};
R['POST /api/rh/ponto/importar'] = async ({ body }) => { // só a contagem: `linhas` traz CPF/matrícula de cada pessoa — nada disso é lido nem mostrado
    const n = lista(body.linhas).length;
    return { linhas: limpar([linha('Batidas a importar', String(n))]), resumoCurto: plural(n, 'batida', 'batidas'),
        alerta: 'Cada linha vira uma batida de ponto (origem CSV) do funcionário com o CPF informado; repetidas são ignoradas.' };
};
R['PUT /api/rh/funcionarios/:p/jornada'] = async ({ body, caminho, l }) => {
    const f = await l.funcionario(segs(caminho)[3]);
    const dias = lista(body.jornadas).length;
    return { linhas: limpar([f && linha('Funcionário', nomeFunc(f)), dias ? linha('Dias da escala', String(dias)) : null, body.jornadaMovel !== undefined ? linha('Jornada móvel', body.jornadaMovel ? 'Sim' : 'Não') : null]),
        resumoCurto: f ? nomeFunc(f) : '', alerta: 'Muda a escala usada no cálculo de atrasos, faltas e horas extras.' };
};
R['PUT /api/rh/funcionarios/:p/folha'] = async ({ body, caminho, l }) => {
    const f = await l.funcionario(segs(caminho)[3]);
    const de = dataBR(body.de); const ate = dataBR(body.ate);
    return { linhas: limpar([f && linha('Funcionário', nomeFunc(f)), de && ate && linha('Período', `${de} a ${ate}`), linha('Outros proventos', brl(body.outrosProventos)), linha('Outros descontos', brl(body.outrosDescontos)), body.obs && linha('Observação', body.obs)]),
        resumoCurto: [f && nomeFunc(f), de && ate && `${de} a ${ate}`].filter(Boolean).join(', '), alerta: 'Muda o valor da folha do período.' };
};
R['POST /api/rh/funcionarios/:p/avaliacoes'] = async ({ body, caminho, l }) => {
    const f = await l.funcionario(segs(caminho)[3]);
    return { linhas: limpar([f && linha('Funcionário', nomeFunc(f)), linha('Período', body.periodo), body.nota != null && linha('Nota', String(body.nota)), body.obs && linha('Observação', body.obs)]), resumoCurto: f ? nomeFunc(f) : '' };
};
// Exame/ASO e atestado (com anexo): só o que o dono precisa para decidir. NUNCA `cid`, `obs`, `resultado` (apto/inapto) nem texto clínico nas linhas
// (o conteúdo do documento o dono vê no próprio anexo). A linha "Anexo" é acrescentada por quem monta o pedido.
const TIPOS_EXAME_TXT = { ADMISSIONAL: 'Admissional', PERIODICO: 'Periódico', DEMISSIONAL: 'Demissional', RETORNO: 'Retorno ao trabalho', MUDANCA_FUNCAO: 'Mudança de função' };
const tipoExame = (t) => (t ? (TIPOS_EXAME_TXT[String(t).toUpperCase()] || txt(String(t), 30)) : null);
R['POST /api/rh/funcionarios/:p/exames'] = async ({ body, caminho, l }) => {
    const f = await l.funcionario(segs(caminho)[3]);
    const t = tipoExame(body.tipo);
    return { linhas: limpar([f && linha('Funcionário', nomeFunc(f)), linha('Tipo', t), linha('Data do exame', dataBR(body.data)), linha('Validade', dataBR(body.validade))]),
        resumoCurto: [f && nomeFunc(f), t, dataBR(body.data)].filter(Boolean).join(', '), alerta: 'Anexa um exame (ASO) ao cadastro do funcionário. É dado de saúde: confira o anexo antes de autorizar.' };
};
R['POST /api/rh/funcionarios/:p/atestados'] = async ({ body, caminho, l }) => {
    const f = await l.funcionario(segs(caminho)[3]);
    const d = num(body.dias);
    return { linhas: limpar([f && linha('Funcionário', nomeFunc(f)), linha('Início', dataBR(body.dataInicio)), d !== null && linha('Dias de afastamento', String(d))]),
        resumoCurto: [f && nomeFunc(f), dataBR(body.dataInicio), d !== null ? plural(d, 'dia', 'dias') : null].filter(Boolean).join(', '), alerta: 'Anexa um atestado ao cadastro do funcionário. É dado de saúde: confira o anexo antes de autorizar.' };
};
R['POST /api/rh/ponto/marcar-dia'] = async ({ body, l }) => {
    const f = await l.funcionario(body.funcionarioId);
    const t = tipoMarcacao(body.tipo);
    return { linhas: limpar([f && linha('Funcionário', nomeFunc(f)), linha('Dia', dataBR(body.data)), linha('Marcação', t || 'remover a marcação do dia'), body.obs && linha('Observação', body.obs)]),
        resumoCurto: [f && nomeFunc(f), dataBR(body.data), t].filter(Boolean).join(', ') };
};
R['POST /api/rh/ponto/marcar-dias'] = async ({ body, l }) => {
    const f = await l.funcionario(body.funcionarioId);
    const dias = lista(body.datas).filter((x) => typeof x === 'string').map((x) => x.slice(0, 10)).sort();
    const t = tipoMarcacao(body.tipo);
    return { linhas: limpar([f && linha('Funcionário', nomeFunc(f)), linha('Dias', String(dias.length)), dias.length && linha('Período', `${dataBR(dias[0])} a ${dataBR(dias[dias.length - 1])}`), linha('Marcação', t || 'remover as marcações'), body.obs && linha('Observação', body.obs)]),
        resumoCurto: [f && nomeFunc(f), plural(dias.length, 'dia', 'dias'), t].filter(Boolean).join(', ') };
};
R['POST /api/rh/ponto/registros'] = async ({ body, l }) => {
    const f = await l.funcionario(body.funcionarioId);
    return { linhas: limpar([f && linha('Funcionário', nomeFunc(f)), linha('Dia', dataBR(body.data)), linha('Hora', body.hora), linha('Tipo', body.tipo === 'SAIDA' ? 'Saída' : (body.tipo === 'ENTRADA' ? 'Entrada' : 'pela posição no dia')), body.obs && linha('Observação', body.obs)]),
        resumoCurto: [f && nomeFunc(f), dataBR(body.data), body.hora].filter(Boolean).join(', ') };
};
R['PUT /api/rh/ponto/registros/:p'] = async ({ body, caminho, l }) => {
    const r = await l.pontoRegistro(segs(caminho)[4]);
    return { linhas: limpar([r && linha('Funcionário', nomeFunc(r.funcionario)), r && linha('Dia', dataBR(r.dataReferencia)), r && linha('Batida atual', `${r.tipo === 'SAIDA' ? 'Saída' : 'Entrada'} às ${horaHM(r.hora) || '?'}`),
        body.hora && linha('Nova hora', body.hora), body.tipo && linha('Novo tipo', body.tipo === 'SAIDA' ? 'Saída' : 'Entrada'), body.obs !== undefined && body.obs && linha('Observação', body.obs)]),
        resumoCurto: r ? [nomeFunc(r.funcionario), dataBR(r.dataReferencia)].filter(Boolean).join(', ') : '' };
};
R['DELETE /api/rh/ponto/registros/:p'] = async ({ caminho, l }) => {
    const r = await l.pontoRegistro(segs(caminho)[4]);
    return { linhas: limpar([r && linha('Funcionário', nomeFunc(r.funcionario)), r && linha('Dia', dataBR(r.dataReferencia)), r && linha('Batida', `${r.tipo === 'SAIDA' ? 'Saída' : 'Entrada'} às ${horaHM(r.hora) || '?'}`)]),
        resumoCurto: r ? [nomeFunc(r.funcionario), dataBR(r.dataReferencia)].filter(Boolean).join(', ') : '' };
};
R['POST /api/rh/ponto/acertos/:p/responder'] = async ({ body, caminho, l }) => {
    const a = await l.pontoAcerto(segs(caminho)[4]);
    const itens = lista(body.itens);
    return { linhas: limpar([a && linha('Funcionário', nomeFunc(a.funcionario)), a && a.motivo && linha('Motivo do pedido', a.motivo), itens.length ? linha('Horários respondidos', String(itens.length)) : null]),
        resumoCurto: a ? nomeFunc(a.funcionario) : '' };
};
R['PUT /api/rh/curriculos/:p'] = async ({ body, caminho, l }) => {
    const c = await l.curriculo(segs(caminho)[3]);
    const g = genericas(body, 5);
    return { linhas: [...limpar([c && linha('Candidato', nomeFunc(c)), c && linha('Área de interesse', c.areaInteresse), c && linha('Situação atual', c.status)]), ...g.linhas.map((x) => ({ rotulo: `Novo(a) ${x.rotulo.toLowerCase()}`, valor: x.valor }))].slice(0, MAX_LINHAS),
        resumoCurto: c ? nomeFunc(c) : g.resumoCurto };
};
R['DELETE /api/rh/curriculos/:p'] = async ({ caminho, l }) => {
    const c = await l.curriculo(segs(caminho)[3]);
    return { linhas: limpar([c && linha('Candidato', nomeFunc(c)), c && linha('Área de interesse', c.areaInteresse), c && linha('Situação', c.status)]), resumoCurto: c ? nomeFunc(c) : '',
        alerta: 'Apaga o currículo e o histórico do candidato.' };
};

// ── estoque ──
const sentido = (t) => (String(t || '').toUpperCase() === 'SAIDA' ? 'Saída' : (String(t || '').toUpperCase() === 'ENTRADA' ? 'Entrada' : null));
// Quantidade legível ("12,5 KG"): até 3 casas, vírgula decimal, unidade quando houver.
const qtdTxt = (n, un) => `${String(Math.round(n * 1000) / 1000).replace('.', ',')}${un ? ` ${un}` : ''}`;
const sinal = (n) => `${n > 0 ? '+' : ''}${String(Math.round(n * 1000) / 1000).replace('.', ',')}`;
const MOTIVOS_AJUSTE_TXT = { PERDA_QUEBRA: 'Perda/quebra', AMOSTRA: 'Amostra', USO_INTERNO: 'Uso interno', CORRECAO_CONTAGEM: 'Correção de contagem', COMPRA_AVULSA: 'Compra avulsa', CONSUMO_PRODUCAO: 'Consumo na produção', OUTRO: 'Outro' };

R['POST /api/estoque/ajuste'] = async ({ body, l }) => {
    const p = await l.produto(body.produtoId);
    const q = num(body.quantidade);
    const motivo = [MOTIVOS_AJUSTE_TXT[body.motivoCodigo], txt(body.observacao)].filter(Boolean).join(': ') || null;
    return { linhas: limpar([p && linha('Produto', p.nome), linha('Tipo', sentido(body.tipo)), linha('Quantidade', q !== null ? qtdTxt(q, p && p.unidade) : body.quantidade), linha('Motivo', motivo)]),
        resumoCurto: [p && txt(p.nome, 50), sentido(body.tipo), q !== null ? qtdTxt(q, p && p.unidade) : null, motivo && txt(motivo, 50)].filter(Boolean).join(', '),
        alerta: String(body.tipo).toUpperCase() === 'SAIDA' ? 'Baixa o estoque do produto no sistema (o saldo pode ficar negativo).' : null };
};
R['POST /api/pcp/estoque/ajuste'] = async ({ body, l }) => {
    const i = await l.itemPcp(body.itemPcpId);
    const q = num(body.quantidade);
    return { linhas: limpar([i && linha('Item do PCP', i.nome), linha('Tipo', sentido(body.tipo)), linha('Quantidade', q !== null ? qtdTxt(q, i && i.unidade) : body.quantidade), linha('Saldo atual', i && num(i.estoqueAtual) !== null ? qtdTxt(num(i.estoqueAtual), i.unidade) : null), linha('Motivo', body.observacao)]),
        resumoCurto: [i && txt(i.nome, 50), sentido(body.tipo), q !== null ? qtdTxt(q, i && i.unidade) : null, body.observacao && txt(body.observacao, 50)].filter(Boolean).join(', '),
        alerta: String(body.tipo).toUpperCase() === 'SAIDA' && i && q !== null && q > num(i.estoqueAtual) ? `A saída (${qtdTxt(q, i.unidade)}) é maior que o saldo atual (${qtdTxt(num(i.estoqueAtual), i.unidade)}): o sistema vai recusar.` : null };
};

// Inventário (produtos ou insumos do PCP): UM cartão por lote, com resumo legível — "N itens, X sobem, Y descem; maiores mudanças: ...".
// Sem leitura do banco (sem `ver`/tempo esgotado) cai só na contagem de itens, sem inventar diferenças.
function descreverInventario({ body, campoId, campoSaldo, lidos, rotuloOnde }) {
    const itens = lista(body.itens).filter((x) => x && typeof x === 'object');
    const porId = new Map((lidos || []).map((x) => [String(x.id), x]));
    let sobem = 0; let descem = 0; let iguais = 0; let semDado = 0; let muitoAcima = 0; let zeram = 0;
    const mudancas = [];
    for (const it of itens) {
        const info = porId.get(String(it[campoId]));
        const contado = num(it.contado);
        if (!info || contado === null) { semDado += 1; continue; }
        const antes = num(info[campoSaldo]) || 0;
        const delta = Math.round((contado - antes) * 1000) / 1000;
        if (Math.abs(delta) < 0.0005) { iguais += 1; continue; }
        if (delta > 0) sobem += 1; else descem += 1;
        if (antes > 0 && contado > antes * 10) muitoAcima += 1;
        if (contado === 0 && antes > 0) zeram += 1;
        mudancas.push({ nome: info.nome, unidade: info.unidade, antes, contado, delta });
    }
    mudancas.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    const top = mudancas.slice(0, 3).map((m) => `${txt(m.nome, 40)} (${sinal(m.delta)})`);
    const n = itens.length;
    const partes = [plural(n, 'item', 'itens')];
    if (lidos && lidos.length) partes.push(plural(sobem, 'sobe', 'sobem'), plural(descem, 'desce', 'descem'));
    const curto = partes.join(', ') + (top.length ? `; maiores mudanças: ${top.join(', ')}` : '');
    const alertas = [];
    if (muitoAcima) alertas.push(`${plural(muitoAcima, 'contagem', 'contagens')} acima de 10 vezes o saldo atual (confira unidade/digitação)`);
    if (zeram) alertas.push(`${plural(zeram, 'item zera', 'itens zeram')} o saldo`);
    return {
        linhas: limpar([
            linha('Onde', rotuloOnde), linha('Itens contados', String(n)),
            lidos && lidos.length ? linha('Vão subir', String(sobem)) : null, lidos && lidos.length ? linha('Vão descer', String(descem)) : null,
            lidos && lidos.length ? linha('Sem diferença', String(iguais)) : null, semDado && lidos ? linha('Sem leitura do saldo', String(semDado)) : null,
            body.observacao && linha('Motivo da contagem', body.observacao),
            body.recalcularCusto === true || body.recalcularCusto === 'true' ? linha('Custo', 'será recalculado pelas compras recentes') : null,
        ]).slice(0, MAX_LINHAS),
        itens: mudancas.slice(0, MAX_ITENS).map((m) => ({ texto: `${txt(m.nome, 50)}: ${qtdTxt(m.antes, m.unidade)} → ${qtdTxt(m.contado, m.unidade)} (${sinal(m.delta)})` })),
        itensRestantes: Math.max(0, mudancas.length - MAX_ITENS),
        resumoCurto: curto,
        alerta: alertas.length ? `Atenção: ${alertas.join('; ')}.` : 'O contado vira o novo saldo de cada item (o sistema grava a diferença como entrada ou saída de inventário).',
    };
}
R['POST /api/estoque/inventario'] = async ({ body, l }) => {
    const ids = [...new Set(lista(body.itens).map((x) => x && x.produtoId).filter((x) => typeof x === 'string'))];
    return descreverInventario({ body, campoId: 'produtoId', campoSaldo: 'estoqueTotal', lidos: ids.length ? await l.produtos(ids) : null, rotuloOnde: 'Estoque de produtos' });
};
R['POST /api/pcp/estoque/inventario'] = async ({ body, l }) => {
    const ids = [...new Set(lista(body.itens).map((x) => x && x.itemPcpId).filter((x) => typeof x === 'string'))];
    return descreverInventario({ body, campoId: 'itemPcpId', campoSaldo: 'estoqueAtual', lidos: ids.length ? await l.itensPcp(ids) : null, rotuloOnde: 'Insumos do PCP (matéria-prima, subproduto, embalagem)' });
};

// ───────────────────────── genérico: rótulo + até 6 campos do corpo ─────────────────────────
const NOMES_CAMPOS = {
    descricao: 'Descrição', nome: 'Nome', Nome: 'Nome', razaoSocial: 'Razão social', nomeFantasia: 'Nome fantasia', NomeFantasia: 'Nome fantasia', fornecedorNome: 'Fornecedor',
    valor: 'Valor', valorTotal: 'Valor total', total: 'Total', quantidade: 'Quantidade', qtd: 'Quantidade', motivo: 'Motivo', observacao: 'Observação', observacoes: 'Observações',
    obs: 'Observação', status: 'Situação', ativo: 'Ativo', data: 'Data', dataPagamento: 'Data do pagamento', dataVencimento: 'Vencimento', vencimento: 'Vencimento', competencia: 'Competência',
    numeroNota: 'Nota nº', numero: 'Número', categoria: 'Categoria', formaPagamento: 'Forma de pagamento', metodoPagamento: 'Forma de pagamento', cnpjCpf: 'CNPJ/CPF', Documento: 'CPF/CNPJ',
    email: 'E-mail', Email: 'E-mail', telefone: 'Telefone', Telefone: 'Telefone', cidade: 'Cidade', uf: 'UF', preco: 'Preço', custo: 'Custo', minimo: 'Mínimo', tipo: 'Tipo', titulo: 'Título',
    juros: 'Juros', multa: 'Multa', desconto: 'Desconto', ean: 'Código de barras', codigoBarras: 'Código de barras', senhaConfirmacao: null,
};
const CAMPO_DINHEIRO = /^(valor|total|preco|custo|juros|multa|desconto|adiantamento|saldo)/i;
const CAMPO_DATA = /(^data|data$|vencimento|competencia|emissao|^validade$)/i;
const CAMPO_ID = /(^id$|Id$|Ids$|^uuid$|^UUID$|hash|^_)/;
const CAMPO_DOC = /(cnpj|cpf|documento)/i;

function rotuloCampo(k) {
    if (Object.prototype.hasOwnProperty.call(NOMES_CAMPOS, k)) return NOMES_CAMPOS[k];
    const t = String(k).slice(0, MAX_ROTULO * 2).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase().trim();
    const r = t ? t.charAt(0).toUpperCase() + t.slice(1) : null;
    return r ? txt(r, MAX_ROTULO) : null; // a chave vem do corpo do agente: rótulo com limite
}

function valorCampo(k, v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'boolean') return v ? 'Sim' : 'Não';
    if (Array.isArray(v)) return v.length ? plural(v.length, 'item', 'itens') : null;
    if (typeof v === 'object') return null;
    if (typeof v === 'number') return CAMPO_DINHEIRO.test(k) ? brl(v) : String(v);
    if (CAMPO_DOC.test(k) && (typeof v === 'string' || typeof v === 'number')) return documento(v);
    if (/^(formaPagamento|metodoPagamento)$/.test(k) && typeof v === 'string') return forma(v);
    if (typeof v === 'string') {
        if (CAMPO_DATA.test(k)) { const d = dataBR(v); if (d) return d; }
        if (CAMPO_DINHEIRO.test(k) && num(v) !== null && /^[\d.,\sR$]+$/.test(v)) return brl(v);
        return txt(v);
    }
    return null;
}

/** Até `max` campos do corpo, humanizados (ids e segredos de fora). Devolve { linhas, resumoCurto }. */
function genericas(body, max = MAX_GENERICAS, ignorar = null) {
    const b = objeto(body);
    const conhecidos = Object.keys(NOMES_CAMPOS).filter((k) => k in b);
    const outros = Object.keys(b).slice(0, MAX_CHAVES_CORPO).filter((k) => !(k in NOMES_CAMPOS)); // só as primeiras chaves do corpo
    const linhas = [];
    const usados = new Set();
    for (const k of [...conhecidos, ...outros]) {
        if (linhas.length >= max) break;
        if (SENSIVEL.test(k) || CAMPO_ID.test(k) || (ignorar && ignorar.has(k))) continue;
        const rot = rotuloCampo(k);
        if (!rot || usados.has(rot)) continue;
        const v = valorCampo(k, b[k]);
        if (!v) continue;
        usados.add(rot);
        linhas.push({ rotulo: rot, valor: v });
    }
    return { linhas, resumoCurto: linhas.slice(0, 3).map((x) => `${x.rotulo.toLowerCase()}: ${x.valor}`).join(' · ') };
}

// Campos que a descrição GENÉRICA nunca mostra, por função: dado de saúde fica fora da lista reduzida (o dono lê no anexo).
const IGNORAR_NA_GENERICA = {
    'POST /api/rh/funcionarios/:p/exames': new Set(['cid', 'obs', 'resultado']),
    'POST /api/rh/funcionarios/:p/atestados': new Set(['cid', 'obs', 'resultado']),
};

// ───────────────────────── entrada ─────────────────────────
function normalizar(titulo, p, origem) {
    const o = objeto(p);
    const linhas = lista(o.linhas).filter((x) => x && x.rotulo && x.valor).slice(0, MAX_LINHAS)
        .map((x) => ({ rotulo: txt(String(x.rotulo), MAX_ROTULO) || '?', valor: String(x.valor) }));
    const itens = lista(o.itens).filter((x) => x && x.texto).slice(0, MAX_ITENS);
    const total = o.total && o.total.valor ? { rotulo: txt(String(o.total.rotulo || 'Total'), MAX_ROTULO) || 'Total', valor: String(o.total.valor) } : null;
    return {
        versao: VERSAO, titulo, resumoCurto: txt(o.resumoCurto, 200) || '', linhas, total, itens,
        itensRestantes: Math.max(0, Number(o.itensRestantes) || 0), alerta: txt(o.alerta, 300), origem,
    };
}

/**
 * Descrição do pedido. Devolve SEMPRE um objeto (nunca lança): específica quando há resolvedor, senão genérica; erro do resolvedor
 * = genérica com o que o corpo trouxer. `db` = cliente Prisma de quem chama (pode ser ausente: só corpo).
 */
async function montar({ chave, caminho, body, db, agora, lerBanco = true }) {
    const titulo = rotuloOuPadrao(chave);
    const corpo = objeto(body);
    // `lerBanco:false` = quem pede NÃO tem direito de ver esses dados (célula `ver` do módulo): só o genérico, a partir do corpo, sem leitura nenhuma
    const resolvedor = lerBanco === false ? null : R[chave];
    if (resolvedor) {
        try {
            const ctx = criarContexto(db, agora);
            const r = await resolvedor({ body: corpo, caminho, ctx, l: L(ctx) });
            if (r && (r.linhas || []).length + (r.itens || []).length > 0) return normalizar(titulo, r, 'especifica');
        } catch (e) {
            console.warn('[AgenteDescricao] resolvedor falhou (usando a descrição genérica):', chave, e && e.message);
        }
    }
    try {
        const g = genericas(corpo, MAX_GENERICAS, IGNORAR_NA_GENERICA[chave] || null);
        return normalizar(titulo, g, 'generica');
    } catch (_) {
        return normalizar(titulo, {}, 'generica');
    }
}

/** A função tem resolvedor específico (que lê o banco para trocar id por nome)? */
const temResolvedor = (chave) => Object.prototype.hasOwnProperty.call(R, chave);

// Descrição COMPLETA calculada na hora para o ADMIN (a persistida/devolvida ao agente pode ser só genérica, por falta da célula `ver`).
// Cache curto por solicitação: a lista do admin e o chat não repetem as leituras a cada abertura.
const CACHE_COMPLETA_MS = 60 * 1000;
const CACHE_COMPLETA_MAX = 500;
const cacheCompleta = new Map(); // id -> { ate, descricao }

/** `s` = linha da solicitação ({ id, chave, caminho, body }). Devolve a descrição específica ou null (sem resolvedor/erro/sem dados). Nunca lança. */
async function completar(s, db) {
    try {
        if (!s || !s.id || !temResolvedor(s.chave)) return null;
        const c = cacheCompleta.get(s.id);
        if (c && c.ate > Date.now()) return c.descricao;
        const d = await montar({ chave: s.chave, caminho: s.caminho, body: s.body, db, lerBanco: true });
        const ok = d && d.origem === 'especifica' ? d : null;
        if (ok) {
            if (cacheCompleta.size >= CACHE_COMPLETA_MAX) cacheCompleta.delete(cacheCompleta.keys().next().value);
            cacheCompleta.set(s.id, { ate: Date.now() + CACHE_COMPLETA_MS, descricao: ok });
        }
        return ok;
    } catch (_) { return null; }
}

/** Descrição REDUZIDA (usuário comum no chat): só o título; sem linhas, total, itens nem resumoCurto. */
function reduzida(titulo) { return { versao: VERSAO, titulo, origem: 'reduzida' }; }

/** Pedido antigo (sem `descricao` gravada): monta na leitura só com o rótulo e o corpo (sem consultar o banco). */
function descricaoAntiga(chave, body) {
    try { return normalizar(rotuloOuPadrao(chave), genericas(objeto(body), MAX_GENERICAS, IGNORAR_NA_GENERICA[chave] || null), 'antiga'); }
    catch (_) { return normalizar(rotuloOuPadrao(chave), {}, 'antiga'); }
}

/** "Rótulo — identificação" (o `resumo` curto das listas). */
function resumoHumano(titulo, descricao) {
    const c = descricao && descricao.resumoCurto ? descricao.resumoCurto : '';
    return (c ? `${titulo} — ${c}` : titulo).slice(0, 300);
}

/** Frase do motivo de pedir autorização (ou null). `semprePede` = a função é sempre PEDE; senão a guarda rebaixou um SIM. */
function motivoPedeDe(motivoGuarda, { semprePede = false } = {}) {
    const m = txt(String(motivoGuarda || ''), 380);
    if (!m) return null;
    const fim = /[.!?]$/.test(m) ? '' : '.';
    return `${semprePede ? 'Esta função sempre pede autorização' : 'Pede autorização por segurança'}: ${m}${fim}`;
}

const RE_MOTIVO_LEGADO = /\s*\[Pede por segurança: (.+)\]\s*$/;

/**
 * Campos legíveis de uma linha de solicitação (nova OU antiga), para a lista, o item e o cartão do chat.
 * Linha nova: usa o que foi gravado. Linha antiga (sem `descricao`/`motivoPede`): monta na leitura — tira o "[Pede por segurança: …]" do
 * resumo para o campo próprio e troca "POST /api/…" cru pelo rótulo. Nunca lança.
 */
function visaoLegivel(s) {
    const chave = s && s.chave;
    const rotulo = rotuloOuPadrao(chave);
    try {
        const gravada = s.descricao && typeof s.descricao === 'object' && !Array.isArray(s.descricao) ? s.descricao : null;
        const descricao = gravada || descricaoAntiga(chave, s.body);
        let resumo = typeof s.resumo === 'string' ? s.resumo : rotulo;
        let motivoPede = typeof s.motivoPede === 'string' && s.motivoPede ? s.motivoPede : null;
        const m = RE_MOTIVO_LEGADO.exec(resumo);
        if (m) {
            resumo = resumo.slice(0, m.index);
            if (!motivoPede) motivoPede = motivoPedeDe(m[1], { semprePede: false });
        }
        const cru = `${s.metodo || ''} ${s.caminho || ''}`.trim();
        if (cru && resumo.startsWith(cru)) resumo = `${rotulo}${resumo.slice(cru.length)}`;
        return { rotulo, resumo, motivoPede, descricao };
    } catch (_) {
        return { rotulo, resumo: typeof (s && s.resumo) === 'string' ? s.resumo : rotulo, motivoPede: null, descricao: normalizar(rotulo, {}, 'antiga') };
    }
}

module.exports = { visaoLegivel, temResolvedor, completar, reduzida, _limparCacheCompleta: () => cacheCompleta.clear(), VERSAO, SEL, ORCAMENTO_MS, montar, descricaoAntiga, resumoHumano, motivoPedeDe, genericas, brl, dataBR, documento, RESOLVEDORES: R };
