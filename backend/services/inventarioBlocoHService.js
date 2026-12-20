/**
 * INVENTÁRIO 31/12 (Bloco H do SPED Fiscal) — relatório para a contabilidade.
 *
 * 100% LEITURA: não grava estoque, cadastro, movimentação nem snapshot. Só SELECT.
 *
 * Como o saldo "na data D" é calculado (nada é gravado — é sempre recalculado):
 *   saldo(D) = saldo atual − Σ(estoque_depois − estoque_antes) das movimentações com created_at > fim(D)
 * (fim(D) = 23:59:59.999 de D no fuso de São Paulo).
 *   - O delta é SEMPRE estoque_depois − estoque_antes, nunca `quantidade`: no PCP a saída faz clamp em 0
 *     (a quantidade registrada pode ser maior que o que realmente saiu). Mesmo critério nos dois ledgers.
 *   - Leitura cruzada (auditoria): último estoque_depois com created_at <= fim(D); sem ele, o estoque_antes da
 *     primeira movimentação posterior; sem nada, o saldo atual. Diferença > 0,001 → pendência
 *     HISTORICO_NAO_FECHA (o valor usado continua sendo o da 1ª conta).
 *   - contagemAte (opcional): se existe movimentação de motivo INVENTARIO feita depois de D e até contagemAte,
 *     o valor CONTADO (estoque_depois da última delas) vale como saldo de D — é a contagem física de 31/12
 *     digitada em janeiro.
 *
 * Quem entra no arquivo:
 *   - Produto com saldo(D) > 0 cuja categoria esteja selecionada OU nfeRevenda = true (ativo ou não).
 *   - O inventário é o do ESTOQUE DE PRODUTOS do sistema (o da contagem física lançada lá). O PCP fica DE FORA
 *     por padrão (decisão do dono, 19/12/2026): sem linhas PCP, sem pendências de PCP e sem ler o ledger do PCP.
 *   - Só com incluirPcp=1 explícito (opção avançada): ItemPcp ÓRFÃO (sem produtoId, origem != 'COZINHA') com
 *     saldo(D) > 0 entra (ativo ou não); ItemPcp ligado a Produto NÃO é somado (o Produto manda), só gera avisos.
 *   - Saldo < 0 nunca entra no arquivo: vira pendência SALDO_NEGATIVO.
 */
const { Prisma } = require('@prisma/client');
const prisma = require('../config/database');
const custoSvc = require('./indicadoresCustoService');

const CATEGORIA_SEM = '(sem categoria)';

// Categorias marcadas por padrão (Uso e Consumo, Imobilizado, Outras, Categoria padrão ficam fora).
const CATEGORIAS_PADRAO = [
    'Produto Acabado', 'Matéria-Prima', 'Embalagens', 'Material p/ revenda', 'Mercadoria para Revenda'
];

// Unidades aceitas sem aviso (comparação sem diferenciar maiúscula/minúscula). Levantado do cadastro real
// (dump de produção 18/12/2026): o resto — "Kilograma", "UNID", "UND", "UNI", "1", "03", "milh", "bld"… —
// vira aviso amarelo mostrando o valor encontrado.
const UNIDADES_PADRAO = ['UN', 'KG', 'G', 'L', 'LT', 'ML', 'CX', 'PCT', 'PT', 'PC', 'FD', 'GF', 'MT', 'RL', 'FR', 'KIT', 'TP'];

const PENDENCIAS = {
    SEM_CUSTO: { severidade: 'vermelha', rotulo: 'Item com saldo e sem custo (o total sai R$ 0,00)' },
    SEM_NCM: { severidade: 'vermelha', rotulo: 'Item sem NCM válido (precisa ter 8 dígitos)' },
    SALDO_NEGATIVO: { severidade: 'vermelha', rotulo: 'Saldo negativo na data — fica FORA do arquivo' },
    UNIDADE_FORA_PADRAO: { severidade: 'amarela', rotulo: 'Unidade fora do padrão' },
    INATIVO_COM_SALDO: { severidade: 'amarela', rotulo: 'Item inativo com saldo' },
    PCP_SEM_PRODUTO: { severidade: 'amarela', rotulo: 'Item do PCP com saldo e sem produto correspondente no cadastro' },
    HISTORICO_NAO_FECHA: { severidade: 'amarela', rotulo: 'Histórico de movimentações não fecha com o saldo (duas leituras diferentes)' },
    SEM_MOVIMENTACAO: { severidade: 'amarela', rotulo: 'Item com saldo e nenhuma movimentação registrada (saldo = o atual)' },
    AJUSTE_POSTERIOR: { severidade: 'amarela', rotulo: 'Houve inventário/ajuste manual depois da data (confira o saldo)' },
    PCP_SALDO_PRESO: { severidade: 'informativa', rotulo: 'Item do PCP inativo, ligado a produto, com saldo preso (não entra no arquivo)' },
    PCP_DIVERGE_PRODUTO: { severidade: 'informativa', rotulo: 'Saldo do PCP difere do saldo do produto ligado (vale o do produto)' }
};
const ORDEM_PENDENCIAS = [
    'SEM_CUSTO', 'SEM_NCM', 'SALDO_NEGATIVO', 'UNIDADE_FORA_PADRAO', 'INATIVO_COM_SALDO', 'PCP_SEM_PRODUTO',
    'HISTORICO_NAO_FECHA', 'SEM_MOVIMENTACAO', 'AJUSTE_POSTERIOR', 'PCP_SALDO_PRESO', 'PCP_DIVERGE_PRODUTO'
];

const TOLERANCIA = 0.001;

// ─────────────────────────────────────────────────────────────
// Utilitários puros
// ─────────────────────────────────────────────────────────────
const num = (v) => (v == null || v === '' ? 0 : Number(v));
const round2 = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
const round3 = (v) => Math.round((Number(v) + Number.EPSILON) * 1000) / 1000;
const norm = (s) => String(s == null ? '' : s).trim().toLowerCase();

function dataValida(ymd) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ymd || ''))) return false;
    const d = new Date(`${ymd}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === ymd;
}

/** "2026-12-31" → Date no último instante do dia em São Paulo (-03:00). */
function fimDoDiaSP(ymd) {
    return dataValida(ymd) ? new Date(`${ymd}T23:59:59.999-03:00`) : null;
}

/**
 * Valida e normaliza os parâmetros da rota. Devolve { erro } (mensagem clara p/ 400) ou { params }.
 * categorias: ausente → padrão (undefined); presente e vazio → nenhuma categoria marcada.
 */
function interpretarParametros(query = {}) {
    const data = String(query.data || '').trim();
    if (!data) return { erro: 'Informe a data do inventário (parâmetro "data", formato AAAA-MM-DD, ex.: 2026-12-31).' };
    if (!dataValida(data)) return { erro: `Data inválida: "${data}". Use o formato AAAA-MM-DD (ex.: 2026-12-31).` };
    let contagemAte = null;
    if (query.contagemAte != null && String(query.contagemAte).trim() !== '') {
        contagemAte = String(query.contagemAte).trim();
        if (!dataValida(contagemAte)) return { erro: `Data de contagem inválida: "${contagemAte}". Use o formato AAAA-MM-DD.` };
        if (contagemAte < data) return { erro: 'A data limite da contagem não pode ser anterior à data do inventário.' };
    }
    let categorias;
    if (query.categorias !== undefined) {
        categorias = String(query.categorias).split(',').map((s) => s.trim()).filter(Boolean);
    }
    // PCP é opção avançada: ausente/vazio = DESLIGADO; só entra com valor afirmativo explícito.
    const p = String(query.incluirPcp == null ? '' : query.incluirPcp).trim().toLowerCase();
    const incluirPcp = ['1', 'true', 'sim', 's', 'on'].includes(p);
    return { params: { data, categorias, incluirPcp, contagemAte } };
}

/**
 * Saldo na data a partir das duas leituras do ledger (função pura).
 * @param {object} e
 *   saldoAtual               saldo hoje (produtos.estoque_total / itens_pcp.estoque_atual)
 *   deltaPosterior           Σ(depois − antes) das movimentações com created_at > fim(D)
 *   ultimoAte                estoque_depois da última movimentação com created_at <= fim(D) (ou null)
 *   primeiroPosteriorAntes   estoque_antes da primeira movimentação com created_at > fim(D) (ou null)
 *   contagemDepois           estoque_depois da última movimentação INVENTARIO em (fim(D), fim(contagemAte)] (ou null)
 *   temMovimentacao          existe qualquer movimentação do item
 *   ajustesPosteriores       nº de INVENTARIO/AJUSTE_MANUAL depois de fim(D)
 */
function saldoNaData(e) {
    const saldoAtual = round3(num(e.saldoAtual));
    const contagem = e.contagemDepois != null ? round3(num(e.contagemDepois)) : null;
    const porSoma = round3(saldoAtual - num(e.deltaPosterior));

    let cadeia;
    if (e.ultimoAte != null) cadeia = round3(num(e.ultimoAte));
    else if (e.primeiroPosteriorAntes != null) cadeia = round3(num(e.primeiroPosteriorAntes));
    else cadeia = saldoAtual;

    if (contagem != null) {
        // contagem física digitada depois da data: vale como saldo de D (leitura cruzada não se aplica)
        return {
            saldo: contagem, saldoPelaCadeia: null, fonte: 'CONTAGEM', divergiu: false,
            semMovimentacao: !e.temMovimentacao, ajustePosterior: num(e.ajustesPosteriores) > 0
        };
    }
    return {
        saldo: porSoma,
        saldoPelaCadeia: cadeia,
        fonte: 'SOMA',
        divergiu: Math.abs(porSoma - cadeia) > TOLERANCIA,
        semMovimentacao: !e.temMovimentacao,
        ajustePosterior: num(e.ajustesPosteriores) > 0
    };
}

const soDigitos = (v) => String(v == null ? '' : v).replace(/\D/g, '');
const unidadePadrao = (un) => UNIDADES_PADRAO.includes(String(un == null ? '' : un).trim().toUpperCase());

/**
 * Pendências de UMA linha (função pura). Retorna lista de { tipo, detalhe? }.
 * Linha "apenasInformativa" (item do PCP ligado a produto) só carrega os avisos que já trazem em infoFlags.
 */
function pendenciasDaLinha(l) {
    if (l.apenasInformativa) return (l.infoFlags || []).map((tipo) => ({ tipo }));
    const out = [];
    const qtd = num(l.quantidade);
    if (qtd < 0) out.push({ tipo: 'SALDO_NEGATIVO', detalhe: String(qtd).replace('.', ',') });
    if (qtd > 0) {
        if (!(num(l.custoUnitario) > 0)) out.push({ tipo: 'SEM_CUSTO' });
        const nd = soDigitos(l.ncm);
        if (nd.length !== 8) out.push({ tipo: 'SEM_NCM', detalhe: nd ? nd : '(vazio)' });
        if (!unidadePadrao(l.unidade)) out.push({ tipo: 'UNIDADE_FORA_PADRAO', detalhe: String(l.unidade == null || l.unidade === '' ? '(vazia)' : l.unidade) });
        if (l.origem === 'PCP') out.push({ tipo: 'PCP_SEM_PRODUTO' });
    }
    if (l.ativo === false) out.push({ tipo: 'INATIVO_COM_SALDO' });
    if (l.divergiu) out.push({ tipo: 'HISTORICO_NAO_FECHA', detalhe: `cadeia ${String(l.saldoPelaCadeia).replace('.', ',')} × soma ${String(round3(num(l.quantidade))).replace('.', ',')}` });
    if (l.semMovimentacao) out.push({ tipo: 'SEM_MOVIMENTACAO' });
    if (l.ajustePosterior) out.push({ tipo: 'AJUSTE_POSTERIOR' });
    return out;
}

/**
 * Agrupa as pendências de todas as linhas.
 * @returns {{ pendencias: Array, contagem: Object, flagsPorChave: Map }}
 */
function classificarPendencias(linhas) {
    const grupos = new Map(ORDEM_PENDENCIAS.map((t) => [t, []]));
    const flagsPorChave = new Map();
    for (const l of linhas) {
        const lista = pendenciasDaLinha(l);
        flagsPorChave.set(l.chave, lista.map((x) => x.tipo));
        for (const p of lista) grupos.get(p.tipo).push({ chave: l.chave, detalhe: p.detalhe || null });
    }
    const pendencias = [];
    const contagem = {};
    for (const tipo of ORDEM_PENDENCIAS) {
        const itens = grupos.get(tipo);
        if (!itens.length) continue;
        contagem[tipo] = itens.length;
        pendencias.push({
            tipo,
            severidade: PENDENCIAS[tipo].severidade,
            rotulo: PENDENCIAS[tipo].rotulo,
            chaves: itens.map((i) => i.chave),
            itens
        });
    }
    return { pendencias, contagem, flagsPorChave };
}

const compararCodigo = (a, b) => String(a.codigo || '').localeCompare(String(b.codigo || ''), 'pt-BR', { numeric: true, sensitivity: 'base' })
    || String(a.chave).localeCompare(String(b.chave));

// ─────────────────────────────────────────────────────────────
// CSV / Excel
// ─────────────────────────────────────────────────────────────
const CABECALHO = ['Código', 'Produto', 'Estoque atual', 'UN', 'Preço unitário', 'Total', 'NCM'];

/** Texto seguro para o Excel: neutraliza fórmula (= + - @ TAB CR) e protege ; " e quebra de linha. */
function textoCsv(v) {
    let s = String(v == null ? '' : v).replace(/\r?\n|\r/g, ' ').trim();
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    if (/[;"]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
    return s;
}
const numCsv = (v, casas) => Number(v).toFixed(casas).replace('.', ',');

/** Linhas que vão pro arquivo: noArquivo e saldo > 0, ordenadas por código. */
function linhasDoArquivo(linhas) {
    return linhas.filter((l) => l.noArquivo && num(l.quantidade) > 0).sort(compararCodigo);
}

function montarCsv(linhas) {
    const corpo = linhasDoArquivo(linhas).map((l) => [
        textoCsv(l.codigo),
        textoCsv(l.produto),
        numCsv(l.quantidade, 3),
        textoCsv(l.unidade),
        numCsv(l.custoUnitario == null ? 0 : l.custoUnitario, 4),
        numCsv(l.total, 2),
        soDigitos(l.ncm)
    ].join(';'));
    return '﻿' + CABECALHO.join(';') + '\n' + corpo.join('\n') + (corpo.length ? '\n' : '');
}

/** Excel de verdade (.xlsx): mesmas 7 colunas; números como número; NCM como texto (mantém zeros). */
async function montarXlsx(linhas) {
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    wb.creator = 'CA-Hardt';
    const ws = wb.addWorksheet('Inventário');
    ws.columns = [
        { header: CABECALHO[0], key: 'codigo', width: 16 },
        { header: CABECALHO[1], key: 'produto', width: 56 },
        { header: CABECALHO[2], key: 'qtd', width: 14, style: { numFmt: '#,##0.000' } },
        { header: CABECALHO[3], key: 'un', width: 8 },
        { header: CABECALHO[4], key: 'preco', width: 14, style: { numFmt: '#,##0.0000' } },
        { header: CABECALHO[5], key: 'total', width: 14, style: { numFmt: '#,##0.00' } },
        { header: CABECALHO[6], key: 'ncm', width: 12, style: { numFmt: '@' } }
    ];
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    for (const l of linhasDoArquivo(linhas)) {
        // strings do exceljs são sempre texto (nunca fórmula) — não precisa do apóstrofo do CSV
        ws.addRow({
            codigo: String(l.codigo == null ? '' : l.codigo),
            produto: String(l.produto == null ? '' : l.produto),
            qtd: round3(l.quantidade),
            un: String(l.unidade == null ? '' : l.unidade),
            preco: l.custoUnitario == null ? 0 : Number(l.custoUnitario),
            total: round2(l.total),
            ncm: soDigitos(l.ncm)
        });
    }
    return Buffer.from(await wb.xlsx.writeBuffer());
}

// ─────────────────────────────────────────────────────────────
// Leitura do ledger (SQL agregada por tabela — nada por item)
// ─────────────────────────────────────────────────────────────
const tsUTC = (iso) => Prisma.sql`(${iso}::timestamptz AT TIME ZONE 'UTC')`;

/** Lê as agregações de UMA tabela de movimentação. Devolve Map<id, {...}> pronto p/ saldoNaData. */
async function lerLedger(tabela, colId, fimIso, contagemIso) {
    const T = Prisma.raw(tabela);
    const C = Prisma.raw(colId);
    const fim = tsUTC(fimIso);
    const mapa = new Map();
    const dado = (id) => {
        if (!mapa.has(id)) mapa.set(id, { deltaPosterior: 0, temMovimentacao: false, ajustesPosteriores: 0, ultimoAte: null, primeiroPosteriorAntes: null, contagemDepois: null });
        return mapa.get(id);
    };

    const agg = await prisma.$queryRaw`
        SELECT ${C} AS id,
               COALESCE(SUM(CASE WHEN created_at > ${fim} THEN estoque_depois - estoque_antes ELSE 0 END), 0)::float8 AS delta_post,
               COUNT(*)::int AS n,
               (COUNT(*) FILTER (WHERE created_at > ${fim} AND motivo IN ('INVENTARIO', 'AJUSTE_MANUAL')))::int AS ajustes_post
          FROM ${T}
         GROUP BY ${C}`;
    for (const r of agg) {
        const d = dado(r.id);
        d.deltaPosterior = Number(r.delta_post);
        d.temMovimentacao = Number(r.n) > 0;
        d.ajustesPosteriores = Number(r.ajustes_post);
    }

    const ultimo = await prisma.$queryRaw`
        SELECT DISTINCT ON (${C}) ${C} AS id, estoque_depois::float8 AS v
          FROM ${T}
         WHERE created_at <= ${fim}
         ORDER BY ${C}, created_at DESC, id DESC`;
    for (const r of ultimo) dado(r.id).ultimoAte = Number(r.v);

    const primeiro = await prisma.$queryRaw`
        SELECT DISTINCT ON (${C}) ${C} AS id, estoque_antes::float8 AS v
          FROM ${T}
         WHERE created_at > ${fim}
         ORDER BY ${C}, created_at ASC, id ASC`;
    for (const r of primeiro) dado(r.id).primeiroPosteriorAntes = Number(r.v);

    if (contagemIso) {
        const fimContagem = tsUTC(contagemIso);
        const contagem = await prisma.$queryRaw`
            SELECT DISTINCT ON (${C}) ${C} AS id, estoque_depois::float8 AS v
              FROM ${T}
             WHERE motivo = 'INVENTARIO' AND created_at > ${fim} AND created_at <= ${fimContagem}
             ORDER BY ${C}, created_at DESC, id DESC`;
        for (const r of contagem) dado(r.id).contagemDepois = Number(r.v);
    }
    return mapa;
}

const SEM_LEDGER = { deltaPosterior: 0, temMovimentacao: false, ajustesPosteriores: 0, ultimoAte: null, primeiroPosteriorAntes: null, contagemDepois: null };

// ─────────────────────────────────────────────────────────────
// Geração
// ─────────────────────────────────────────────────────────────
/**
 * @param {{ data:string, categorias?:string[], incluirPcp?:boolean, contagemAte?:string|null, agora?:Date }} opcoes
 */
async function gerar({ data, categorias, incluirPcp = false, contagemAte = null, agora = new Date() }) {
    const fim = fimDoDiaSP(data);
    if (!fim) throw Object.assign(new Error(`Data inválida: ${data}`), { status: 400 });
    const fimContagem = contagemAte ? fimDoDiaSP(contagemAte) : null;
    const fimIso = fim.toISOString();
    const contagemIso = fimContagem ? fimContagem.toISOString() : null;

    const [produtos, itensPcp, ledgerProd, ledgerPcp, ctxFichas] = await Promise.all([
        prisma.produto.findMany({
            select: { id: true, codigo: true, nome: true, unidade: true, categoria: true, ncm: true, ativo: true, estoqueTotal: true, nfeRevenda: true }
        }),
        // PCP desligado (padrão): nem o cadastro nem o ledger do PCP são consultados
        incluirPcp ? prisma.itemPcp.findMany({
            select: { id: true, codigo: true, nome: true, tipo: true, unidade: true, ativo: true, estoqueAtual: true, custoUnitario: true, produtoId: true, origem: true }
        }) : Promise.resolve([]),
        lerLedger('movimentacoes_estoque', 'produto_id', fimIso, contagemIso),
        incluirPcp ? lerLedger('movimentacoes_pcp', 'item_pcp_id', fimIso, contagemIso) : Promise.resolve(new Map()),
        custoSvc.carregarFichasVigentes()
    ]);

    const nomeCat = (c) => (c == null || String(c).trim() === '' ? CATEGORIA_SEM : String(c).trim());

    // categorias selecionadas (ausente = padrão)
    const alvoNorm = new Set((categorias === undefined ? CATEGORIAS_PADRAO : categorias).map(norm));
    const padraoNorm = new Set(CATEGORIAS_PADRAO.map(norm));

    // saldo de cada produto na data
    const saldoProd = new Map();
    for (const p of produtos) {
        const s = saldoNaData({ saldoAtual: num(p.estoqueTotal), ...(ledgerProd.get(p.id) || SEM_LEDGER) });
        saldoProd.set(p.id, s);
    }

    // produtos com saldo ≠ 0 na data (base de tudo: categorias, custo, linhas)
    const comSaldo = produtos.filter((p) => Math.abs(saldoProd.get(p.id).saldo) > 0.0005);
    const custos = await custoSvc.custoAgora(comSaldo.filter((p) => saldoProd.get(p.id).saldo > 0).map((p) => p.id), ctxFichas);

    // lista de categorias (todas do cadastro) com contagem e valor
    const catMapa = new Map();
    const catDe = (nome) => {
        const k = norm(nome);
        if (!catMapa.has(k)) catMapa.set(k, { nome, itensComSaldo: 0, valor: 0, padrao: padraoNorm.has(k), selecionada: alvoNorm.has(k) });
        return catMapa.get(k);
    };
    for (const p of produtos) catDe(nomeCat(p.categoria));

    const linhas = [];
    const foraArquivo = { itens: 0, valor: 0 };

    const montarLinhaProduto = (p, s, noArquivo) => {
        const c = custos.get(p.id) || { custo: null, fonte: 'SEM_CUSTO' };
        const qtd = s.saldo;
        const custoUnit = c.custo != null && c.custo > 0 ? c.custo : null;
        return {
            chave: `P:${p.id}`, origem: 'PRODUTO', id: p.id, codigo: p.codigo, produto: p.nome, categoria: nomeCat(p.categoria),
            ativo: p.ativo !== false, unidade: p.unidade, quantidade: qtd,
            custoUnitario: custoUnit, fonteCusto: qtd > 0 ? (c.fonte || 'SEM_CUSTO') : null,
            total: qtd > 0 ? round2(qtd * (custoUnit || 0)) : 0,
            ncm: soDigitos(p.ncm), flags: [],
            saldoAtual: round3(num(p.estoqueTotal)), saldoPelaCadeia: s.saldoPelaCadeia, noArquivo,
            // internos (removidos da resposta)
            divergiu: s.divergiu, semMovimentacao: s.semMovimentacao, ajustePosterior: s.ajustePosterior, fonteSaldo: s.fonte
        };
    };

    for (const p of comSaldo) {
        const s = saldoProd.get(p.id);
        const cat = catDe(nomeCat(p.categoria));
        const entra = cat.selecionada || p.nfeRevenda === true;
        if (s.saldo > 0) {
            const c = custos.get(p.id);
            const v = round2(s.saldo * (c && c.custo > 0 ? c.custo : 0));
            cat.itensComSaldo += 1;
            cat.valor = round2(cat.valor + v);
            if (!entra) { foraArquivo.itens += 1; foraArquivo.valor = round2(foraArquivo.valor + v); continue; }
            linhas.push(montarLinhaProduto(p, s, true));
        } else {
            // saldo negativo: conta na categoria e vira pendência (só se a categoria entraria no arquivo)
            cat.itensComSaldo += 1;
            if (entra) linhas.push(montarLinhaProduto(p, s, false));
        }
    }

    // ── PCP ──
    // incluido:false => itens/valor ficam 0 porque o PCP não foi lido (calculado:false)
    const pcpResumo = { itens: 0, valor: 0, incluido: !!incluirPcp, calculado: !!incluirPcp };
    for (const ip of itensPcp) { // vazio quando incluirPcp=false
        const s = saldoNaData({ saldoAtual: num(ip.estoqueAtual), ...(ledgerPcp.get(ip.id) || SEM_LEDGER) });
        if (Math.abs(s.saldo) <= 0.0005) continue;

        if (ip.produtoId) {
            // ligado a produto: o Produto manda; só avisos informativos
            const infoFlags = [];
            if (ip.ativo === false) infoFlags.push('PCP_SALDO_PRESO');
            const sp = saldoProd.get(ip.produtoId);
            const saldoProduto = sp ? sp.saldo : 0;
            if (Math.abs(s.saldo - saldoProduto) > TOLERANCIA) infoFlags.push('PCP_DIVERGE_PRODUTO');
            if (!infoFlags.length) continue;
            linhas.push({
                chave: `I:${ip.id}`, origem: 'PCP', id: ip.id, codigo: ip.codigo, produto: ip.nome, categoria: `PCP · ${ip.tipo}`, tipoPcp: ip.tipo,
                ativo: ip.ativo !== false, unidade: ip.unidade, quantidade: s.saldo, custoUnitario: null, fonteCusto: null, total: 0, ncm: '',
                flags: [], saldoAtual: round3(num(ip.estoqueAtual)), saldoPelaCadeia: s.saldoPelaCadeia, noArquivo: false,
                apenasInformativa: true, infoFlags, produtoLigadoId: ip.produtoId, saldoProdutoLigado: round3(saldoProduto)
            });
            continue;
        }

        // órfão
        if (ip.origem === 'COZINHA') continue; // item criado por "Digitar" na cozinha: não é estoque contábil
        let custoUnit = ip.custoUnitario != null && num(ip.custoUnitario) > 0 ? num(ip.custoUnitario) : null;
        let fonte = custoUnit ? 'PCP' : 'SEM_CUSTO';
        if (!custoUnit && ip.tipo === 'SUB') {
            const rec = ctxFichas.receitaPorItemPcp.get(ip.id);
            if (rec) {
                const cf = custoSvc.custoFicha(rec, ctxFichas);
                if (cf.custoPorUnidade > 0) { custoUnit = cf.custoPorUnidade; fonte = 'FICHA'; }
            }
        }
        if (s.saldo > 0) {
            pcpResumo.itens += 1;
            pcpResumo.valor = round2(pcpResumo.valor + round2(s.saldo * (custoUnit || 0)));
        }
        linhas.push({
            chave: `I:${ip.id}`, origem: 'PCP', id: ip.id, codigo: ip.codigo, produto: ip.nome, categoria: `PCP · ${ip.tipo}`, tipoPcp: ip.tipo,
            ativo: ip.ativo !== false, unidade: ip.unidade, quantidade: s.saldo,
            custoUnitario: custoUnit, fonteCusto: s.saldo > 0 ? fonte : null,
            total: s.saldo > 0 ? round2(s.saldo * (custoUnit || 0)) : 0,
            ncm: '', flags: [], saldoAtual: round3(num(ip.estoqueAtual)), saldoPelaCadeia: s.saldoPelaCadeia,
            noArquivo: s.saldo > 0,
            divergiu: s.divergiu, semMovimentacao: s.semMovimentacao, ajustePosterior: s.ajustePosterior, fonteSaldo: s.fonte
        });
    }

    // ── pendências ──
    const { pendencias, contagem, flagsPorChave } = classificarPendencias(linhas);
    let usouContagem = 0;
    for (const l of linhas) {
        l.flags = flagsPorChave.get(l.chave) || [];
        if (l.fonteSaldo === 'CONTAGEM') usouContagem += 1;
        delete l.divergiu; delete l.semMovimentacao; delete l.ajustePosterior; delete l.fonteSaldo;
        delete l.apenasInformativa; delete l.infoFlags;
    }

    // ordenação: no arquivo (por código) → fora do arquivo (por código)
    linhas.sort((a, b) => (Number(b.noArquivo) - Number(a.noArquivo)) || compararCodigo(a, b));

    const noArquivo = linhas.filter((l) => l.noArquivo);
    const totalCentavos = noArquivo.reduce((acc, l) => acc + Math.round(l.total * 100), 0);

    const avisos = [];
    const dataBr = (ymd) => (/^\d{4}-\d{2}-\d{2}$/.test(String(ymd || '')) ? String(ymd).split('-').reverse().join('/') : ymd);
    if (fim.getTime() > new Date(agora).getTime()) {
        avisos.push({ codigo: 'DATA_FUTURA', mensagem: `A data ${dataBr(data)} ainda não chegou: o saldo mostrado é o de hoje. Gere de novo depois do dia ${dataBr(data)}.` });
    }
    if (usouContagem) {
        avisos.push({ codigo: 'CONTAGEM_USADA', mensagem: `${usouContagem} item(ns) usaram a contagem (inventário digitado até ${dataBr(contagemAte)}) como saldo de ${dataBr(data)}.` });
    }
    avisos.push({ codigo: 'CUSTO_VIGENTE', mensagem: 'O custo unitário é o vigente no momento da geração (ficha técnica / custo de compra / custo do cadastro), não o custo da data do inventário.' });

    const disponiveis = [...catMapa.values()]
        .sort((a, b) => Number(b.padrao) - Number(a.padrao) || a.nome.localeCompare(b.nome, 'pt-BR'))
        .map((c) => ({ nome: c.nome, itensComSaldo: c.itensComSaldo, valor: c.valor, padrao: c.padrao, selecionada: c.selecionada }));

    return {
        data,
        contagemAte: contagemAte || null,
        geradoEm: new Date(agora).toISOString(),
        categorias: {
            disponiveis,
            selecionadas: disponiveis.filter((c) => c.selecionada).map((c) => c.nome)
        },
        resumo: {
            linhas: noArquivo.length,
            valorTotal: totalCentavos / 100,
            foraDoArquivo: foraArquivo,
            pcp: pcpResumo,
            pendencias: contagem
        },
        linhas,
        pendencias,
        avisos
    };
}

module.exports = {
    CATEGORIAS_PADRAO, UNIDADES_PADRAO, PENDENCIAS, CABECALHO,
    interpretarParametros, fimDoDiaSP, dataValida,
    saldoNaData, pendenciasDaLinha, classificarPendencias,
    textoCsv, montarCsv, montarXlsx, linhasDoArquivo,
    gerar
};
