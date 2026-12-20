// Inventário 31/12 (Bloco H): saldo na data, pendências, CSV/XLSX e a geração completa
// (contra um Prisma FALSO — nunca toca banco). O SQL de verdade foi provado contra o dump de produção.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-jwt-0123456789abcdef';

const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');

const DATABASE_MODULE = path.join(__dirname, '../config/database.js');
const R = (rel) => path.join(__dirname, '..', rel);

function carregar(overrides = {}) {
    const restaurar = stubModule(DATABASE_MODULE, makeMockPrisma(overrides));
    limparCacheContendo(R('services/inventarioBlocoHService.js'), R('services/indicadoresCustoService.js'));
    const svc = require(R('services/inventarioBlocoHService'));
    restaurar();
    return svc;
}
const svc = carregar();

// ───────────────────────── saldoNaData ─────────────────────────
test('saldoNaData: sem movimentação depois da data → saldo atual; duas leituras batem', () => {
    const r = svc.saldoNaData({ saldoAtual: 10, deltaPosterior: 0, ultimoAte: 10, temMovimentacao: true });
    assert.equal(r.saldo, 10);
    assert.equal(r.saldoPelaCadeia, 10);
    assert.equal(r.divergiu, false);
    assert.equal(r.semMovimentacao, false);
    assert.equal(r.ajustePosterior, false);
    assert.equal(r.fonte, 'SOMA');
});

test('saldoNaData: movimentação DEPOIS da data é desfeita (saída de 4 depois: 6 vira 10)', () => {
    // 10 → (31/12) → saída de 4 em janeiro → 6 hoje
    const r = svc.saldoNaData({ saldoAtual: 6, deltaPosterior: -4, ultimoAte: 10, primeiroPosteriorAntes: 10, temMovimentacao: true });
    assert.equal(r.saldo, 10);
    assert.equal(r.saldoPelaCadeia, 10);
    assert.equal(r.divergiu, false);
});

test('saldoNaData: movimentação ANTES da data não é desfeita', () => {
    const r = svc.saldoNaData({ saldoAtual: 7.5, deltaPosterior: 0, ultimoAte: 7.5, temMovimentacao: true });
    assert.equal(r.saldo, 7.5);
});

test('saldoNaData: item sem nenhuma movimentação → saldo atual e marca SEM_MOVIMENTACAO', () => {
    const r = svc.saldoNaData({ saldoAtual: 3, deltaPosterior: 0, temMovimentacao: false });
    assert.equal(r.saldo, 3);
    assert.equal(r.saldoPelaCadeia, 3);
    assert.equal(r.semMovimentacao, true);
    assert.equal(r.divergiu, false);
});

test('saldoNaData: leitura por cadeia usa o estoque_antes da 1ª posterior quando não há movimento até a data', () => {
    // item criado depois da data com entrada de 5 (antes 0): na data valia 0
    const r = svc.saldoNaData({ saldoAtual: 5, deltaPosterior: 5, ultimoAte: null, primeiroPosteriorAntes: 0, temMovimentacao: true });
    assert.equal(r.saldo, 0);
    assert.equal(r.saldoPelaCadeia, 0);
    assert.equal(r.divergiu, false);
});

test('saldoNaData: clamp do PCP — o delta é depois−antes, não a quantidade da saída', () => {
    // PCP tinha 2; saída de 10 → clamp em 0 (delta real = −2, quantidade registrada = 10).
    // Hoje 0; desfazendo pelo DELTA volta a 2 (desfazer pela quantidade daria 10, errado).
    const delta = 0 - 2;
    const r = svc.saldoNaData({ saldoAtual: 0, deltaPosterior: delta, ultimoAte: 2, primeiroPosteriorAntes: 2, temMovimentacao: true });
    assert.equal(r.saldo, 2);
    assert.equal(r.divergiu, false);
});

test('saldoNaData: divergência entre as duas leituras acusa e mantém o valor da 1ª conta', () => {
    // hoje 6; posteriores somam −4 (→ 10), mas a última movimentação até a data diz 12
    const r = svc.saldoNaData({ saldoAtual: 6, deltaPosterior: -4, ultimoAte: 12, temMovimentacao: true });
    assert.equal(r.saldo, 10);
    assert.equal(r.saldoPelaCadeia, 12);
    assert.equal(r.divergiu, true);
});

test('saldoNaData: diferença de até 0,001 não é divergência', () => {
    const r = svc.saldoNaData({ saldoAtual: 6, deltaPosterior: -4, ultimoAte: 10.001, temMovimentacao: true });
    assert.equal(r.divergiu, false);
});

test('saldoNaData: contagemAte — o valor contado (INVENTARIO depois da data) vale como saldo da data', () => {
    // 31/12 tinha 10 no sistema; contagem física digitada em 03/01 = 8 (estoque_depois=8); hoje 8
    const r = svc.saldoNaData({ saldoAtual: 8, deltaPosterior: -2, ultimoAte: 10, contagemDepois: 8, ajustesPosteriores: 1, temMovimentacao: true });
    assert.equal(r.saldo, 8);
    assert.equal(r.fonte, 'CONTAGEM');
    assert.equal(r.divergiu, false);
    assert.equal(r.ajustePosterior, true);
});

test('saldoNaData: sem contagemAte o inventário posterior É desfeito e acusa AJUSTE_POSTERIOR', () => {
    const r = svc.saldoNaData({ saldoAtual: 8, deltaPosterior: -2, ultimoAte: 10, ajustesPosteriores: 1, temMovimentacao: true });
    assert.equal(r.saldo, 10);
    assert.equal(r.fonte, 'SOMA');
    assert.equal(r.ajustePosterior, true);
});

// ───────────────────────── parâmetros ─────────────────────────
test('interpretarParametros: data obrigatória, real e no formato; contagemAte não pode ser anterior', () => {
    assert.match(svc.interpretarParametros({}).erro, /Informe a data/);
    assert.match(svc.interpretarParametros({ data: '31/12/2026' }).erro, /inválida/);
    assert.match(svc.interpretarParametros({ data: '2026-02-30' }).erro, /inválida/);
    assert.match(svc.interpretarParametros({ data: '2026-12-31', contagemAte: 'abc' }).erro, /contagem inválida/);
    assert.match(svc.interpretarParametros({ data: '2026-12-31', contagemAte: '2026-12-30' }).erro, /anterior/);
    const ok = svc.interpretarParametros({ data: '2026-12-31' });
    assert.deepEqual(ok.params, { data: '2026-12-31', categorias: undefined, incluirPcp: false, contagemAte: null });
    // PCP é opção avançada: só liga com valor afirmativo explícito
    for (const v of [undefined, '', '0', 'false', 'nao', 'abc']) {
        assert.equal(svc.interpretarParametros({ data: '2026-12-31', incluirPcp: v }).params.incluirPcp, false, `incluirPcp=${v}`);
    }
    for (const v of ['1', 'true', 'sim', 'S']) {
        assert.equal(svc.interpretarParametros({ data: '2026-12-31', incluirPcp: v }).params.incluirPcp, true, `incluirPcp=${v}`);
    }
    assert.deepEqual(svc.interpretarParametros({ data: '2026-12-31', categorias: 'A, B' }).params.categorias, ['A', 'B']);
    assert.deepEqual(svc.interpretarParametros({ data: '2026-12-31', categorias: '' }).params.categorias, []);
});

test('fimDoDiaSP: 31/12 23:59:59.999 em São Paulo = 01/01 02:59:59.999 UTC', () => {
    assert.equal(svc.fimDoDiaSP('2026-12-31').toISOString(), '2027-01-01T02:59:59.999Z');
    assert.equal(svc.fimDoDiaSP('2026-13-01'), null);
});

// ───────────────────────── pendências ─────────────────────────
const base = (o = {}) => ({
    chave: 'P:1', origem: 'PRODUTO', ativo: true, unidade: 'UN', quantidade: 5, custoUnitario: 2, ncm: '19022000',
    divergiu: false, semMovimentacao: false, ajustePosterior: false, ...o
});
const tipos = (l) => svc.pendenciasDaLinha(l).map((p) => p.tipo);

test('pendências: linha limpa não gera nada', () => assert.deepEqual(tipos(base()), []));

test('pendências: SEM_CUSTO (null e zero)', () => {
    assert.deepEqual(tipos(base({ custoUnitario: null })), ['SEM_CUSTO']);
    assert.deepEqual(tipos(base({ custoUnitario: 0 })), ['SEM_CUSTO']);
});

test('pendências: SEM_NCM (vazio, curto, com máscara correta passa)', () => {
    assert.deepEqual(tipos(base({ ncm: '' })), ['SEM_NCM']);
    assert.deepEqual(tipos(base({ ncm: '1902' })), ['SEM_NCM']);
    assert.deepEqual(tipos(base({ ncm: '1902.20.00' })), []);
});

test('pendências: UNIDADE_FORA_PADRAO mostra o valor encontrado; pct minúsculo é aceito', () => {
    const p = svc.pendenciasDaLinha(base({ unidade: 'Kilograma' }));
    assert.deepEqual(p, [{ tipo: 'UNIDADE_FORA_PADRAO', detalhe: 'Kilograma' }]);
    assert.deepEqual(tipos(base({ unidade: 'pct' })), []);
    assert.deepEqual(tipos(base({ unidade: 'UNID' })), ['UNIDADE_FORA_PADRAO']);
    assert.deepEqual(tipos(base({ unidade: '03' })), ['UNIDADE_FORA_PADRAO']);
});

test('pendências: INATIVO_COM_SALDO, PCP_SEM_PRODUTO, SEM_MOVIMENTACAO, AJUSTE_POSTERIOR, HISTORICO_NAO_FECHA', () => {
    assert.deepEqual(tipos(base({ ativo: false })), ['INATIVO_COM_SALDO']);
    assert.deepEqual(tipos(base({ origem: 'PCP' })), ['PCP_SEM_PRODUTO']);
    assert.deepEqual(tipos(base({ semMovimentacao: true })), ['SEM_MOVIMENTACAO']);
    assert.deepEqual(tipos(base({ ajustePosterior: true })), ['AJUSTE_POSTERIOR']);
    assert.deepEqual(tipos(base({ divergiu: true, saldoPelaCadeia: 9 })), ['HISTORICO_NAO_FECHA']);
});

test('pendências: SALDO_NEGATIVO (e não acusa custo/NCM de quem fica fora do arquivo)', () => {
    assert.deepEqual(tipos(base({ quantidade: -3, custoUnitario: null, ncm: '' })), ['SALDO_NEGATIVO']);
});

test('pendências: linha só informativa carrega apenas os avisos do PCP ligado', () => {
    const l = base({ chave: 'I:9', origem: 'PCP', apenasInformativa: true, infoFlags: ['PCP_SALDO_PRESO', 'PCP_DIVERGE_PRODUTO'], ncm: '' });
    assert.deepEqual(tipos(l), ['PCP_SALDO_PRESO', 'PCP_DIVERGE_PRODUTO']);
});

test('classificarPendencias: agrupa por tipo, severidade certa e nenhuma é bloqueante', () => {
    const linhas = [
        base({ chave: 'P:a', custoUnitario: null }),
        base({ chave: 'P:b', custoUnitario: null, ncm: '' }),
        base({ chave: 'P:c', quantidade: -1 })
    ];
    const r = svc.classificarPendencias(linhas);
    assert.deepEqual(r.contagem, { SEM_CUSTO: 2, SEM_NCM: 1, SALDO_NEGATIVO: 1 });
    const semCusto = r.pendencias.find((p) => p.tipo === 'SEM_CUSTO');
    assert.equal(semCusto.severidade, 'vermelha');
    assert.deepEqual(semCusto.chaves, ['P:a', 'P:b']);
    assert.equal(svc.PENDENCIAS.UNIDADE_FORA_PADRAO.severidade, 'amarela');
    assert.equal(svc.PENDENCIAS.PCP_DIVERGE_PRODUTO.severidade, 'informativa');
    assert.deepEqual(r.flagsPorChave.get('P:b'), ['SEM_CUSTO', 'SEM_NCM']);
});

// ───────────────────────── CSV ─────────────────────────
const linhaCsv = (o) => ({ chave: 'P:x', noArquivo: true, codigo: '10', produto: 'Coxinha', unidade: 'PT', quantidade: 96, custoUnitario: 10.752, total: 1032.19, ncm: '1902.20.00', ...o });

test('CSV: BOM, cabeçalho exato, ; e vírgula decimal (3/4/2 casas), NCM só dígitos, sem linha de total', () => {
    const csv = svc.montarCsv([linhaCsv()]);
    assert.equal(csv.charCodeAt(0), 0xFEFF);
    const [cab, l1, resto] = csv.slice(1).split('\n');
    assert.equal(cab, 'Código;Produto;Estoque atual;UN;Preço unitário;Total;NCM');
    assert.equal(l1, '10;Coxinha;96,000;PT;10,7520;1032,19;19022000');
    assert.equal(resto, '');
});

test('CSV: ordena por código, só entra saldo > 0 e noArquivo', () => {
    const csv = svc.montarCsv([
        linhaCsv({ chave: 'a', codigo: '2' }),
        linhaCsv({ chave: 'b', codigo: '10' }),
        linhaCsv({ chave: 'c', codigo: '1', noArquivo: false }),
        linhaCsv({ chave: 'd', codigo: '3', quantidade: -2 }),
        linhaCsv({ chave: 'e', codigo: '4', quantidade: 0 })
    ]);
    const cods = csv.slice(1).trim().split('\n').slice(1).map((l) => l.split(';')[0]);
    assert.deepEqual(cods, ['2', '10']);
});

test('CSV: texto protegido contra fórmula do Excel e contra ; " quebra de linha', () => {
    assert.equal(svc.textoCsv('=SOMA(A1)'), "'=SOMA(A1)");
    assert.equal(svc.textoCsv('+55'), "'+55");
    assert.equal(svc.textoCsv('-1'), "'-1");
    assert.equal(svc.textoCsv('@cmd'), "'@cmd");
    assert.equal(svc.textoCsv('A;B'), '"A;B"');
    assert.equal(svc.textoCsv('Ele disse "oi"'), '"Ele disse ""oi"""');
    assert.equal(svc.textoCsv('linha1\nlinha2'), 'linha1 linha2');
    assert.equal(svc.textoCsv(null), '');
    const csv = svc.montarCsv([linhaCsv({ produto: '=1+1' })]);
    assert.ok(csv.includes("10;'=1+1;"));
});

test('CSV: item sem custo sai com preço 0,0000 e total 0,00 (a pendência avisa)', () => {
    const csv = svc.montarCsv([linhaCsv({ custoUnitario: null, total: 0 })]);
    assert.ok(csv.includes(';0,0000;0,00;'));
});

test('XLSX: arquivo de verdade, 7 colunas, números como número, NCM como texto', async () => {
    const buf = await svc.montarXlsx([linhaCsv(), linhaCsv({ chave: 'z', codigo: '9', noArquivo: false })]);
    assert.equal(buf.slice(0, 2).toString(), 'PK'); // zip
    const ExcelJS = require('exceljs');
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const ws = wb.getWorksheet('Inventário');
    assert.deepEqual(ws.getRow(1).values.slice(1), ['Código', 'Produto', 'Estoque atual', 'UN', 'Preço unitário', 'Total', 'NCM']);
    assert.equal(ws.rowCount, 2); // cabeçalho + 1 linha (a fora do arquivo não entra)
    const r = ws.getRow(2).values.slice(1);
    assert.deepEqual(r, ['10', 'Coxinha', 96, 'PT', 10.752, 1032.19, '19022000']);
});

// ───────────────────────── gerar (Prisma falso) ─────────────────────────
// $queryRaw falso: identifica a consulta pelo texto do SQL e devolve o que o teste preparou.
function fakeLedgers({ est = {}, pcp = {} }) {
    return async (strings, ...values) => {
        const sqlTxt = strings.join('?');
        const tabela = values.map((v) => (v && v.strings ? v.strings.join('') : '')).join(' ');
        const ehPcp = tabela.includes('movimentacoes_pcp');
        if (ehPcp) chamadas.ledgerPcp += 1;
        const L = ehPcp ? pcp : est;
        if (sqlTxt.includes('COUNT(*)')) return L.agg || [];
        if (sqlTxt.includes("motivo = 'INVENTARIO'")) return L.contagem || [];
        if (sqlTxt.includes('created_at <=') && sqlTxt.includes('DISTINCT ON')) return L.ultimo || [];
        if (sqlTxt.includes('created_at >') && sqlTxt.includes('DISTINCT ON')) return L.primeiro || [];
        throw new Error('SQL inesperado: ' + sqlTxt);
    };
}

const chamadas = { itemPcp: 0, ledgerPcp: 0 };

function prismaFalso({ produtos, itensPcp, ledgers }) {
    return {
        produto: {
            findMany: async (args = {}) => {
                if (args.where && args.where.produtoCustoReferenciaId) return [];
                if (args.where && args.where.id) {
                    const ids = args.where.id.in;
                    return produtos.filter((p) => ids.includes(p.id)).map((p) => ({ id: p.id, custoManual: p.custoManual ?? null, custoMedio: p.custoMedio ?? null }));
                }
                return produtos;
            }
        },
        itemPcp: { findMany: async () => { chamadas.itemPcp += 1; return itensPcp; } },
        receita: { findMany: async () => [] },
        $queryRaw: fakeLedgers(ledgers || {})
    };
}

function carregarComPrisma(cfg) {
    const restaurar = stubModule(DATABASE_MODULE, prismaFalso(cfg));
    limparCacheContendo(R('services/inventarioBlocoHService.js'), R('services/indicadoresCustoService.js'));
    const s = require(R('services/inventarioBlocoHService'));
    restaurar();
    return s;
}

const prod = (o) => ({ id: 'p1', codigo: '1', nome: 'Produto', unidade: 'UN', categoria: 'Produto Acabado', ncm: '19022000', ativo: true, estoqueTotal: 0, nfeRevenda: false, custoManual: 2, ...o });
const pcpItem = (o) => ({ id: 'i1', codigo: 'MP-001', nome: 'Insumo', tipo: 'MP', unidade: 'KG', ativo: true, estoqueAtual: 0, custoUnitario: 3, produtoId: null, origem: 'CADASTRO', ...o });
const movs = (id, extra = {}) => ({ agg: [{ id, delta_post: 0, n: 1, ajustes_post: 0 }], ultimo: [{ id, v: extra.v ?? 0 }], ...extra.l });

test('gerar: categoria selecionada entra; Uso e Consumo fica fora com contagem e valor; revenda entra mesmo fora da seleção', async () => {
    const s = carregarComPrisma({
        produtos: [
            prod({ id: 'a', codigo: '1', estoqueTotal: 10 }),
            prod({ id: 'b', codigo: '2', categoria: 'Material de Uso e Consumo', estoqueTotal: 4 }),
            prod({ id: 'c', codigo: '3', categoria: 'Outras', nfeRevenda: true, estoqueTotal: 5, custoManual: 4 })
        ],
        itensPcp: [],
        ledgers: { est: { agg: ['a', 'b', 'c'].map((id) => ({ id, delta_post: 0, n: 1, ajustes_post: 0 })), ultimo: [{ id: 'a', v: 10 }, { id: 'b', v: 4 }, { id: 'c', v: 5 }] } }
    });
    const r = await s.gerar({ data: '2026-12-31', agora: new Date('2027-01-05T12:00:00Z') });
    assert.deepEqual(r.linhas.map((l) => l.codigo), ['1', '3']);
    assert.equal(r.resumo.linhas, 2);
    assert.equal(r.resumo.valorTotal, 10 * 2 + 5 * 4);
    assert.deepEqual(r.resumo.foraDoArquivo, { itens: 1, valor: 8 });
    const uso = r.categorias.disponiveis.find((c) => c.nome === 'Material de Uso e Consumo');
    assert.deepEqual([uso.itensComSaldo, uso.valor, uso.padrao, uso.selecionada], [1, 8, false, false]);
    assert.ok(r.categorias.selecionadas.includes('Produto Acabado'));
    assert.ok(!r.avisos.some((a) => a.codigo === 'DATA_FUTURA'));
});

test('gerar: saldo ≤ 0 fica FORA do arquivo e vira SALDO_NEGATIVO; 0 some', async () => {
    const s = carregarComPrisma({
        produtos: [prod({ id: 'a', codigo: '1', estoqueTotal: -3 }), prod({ id: 'b', codigo: '2', estoqueTotal: 0 })],
        itensPcp: [],
        ledgers: { est: { agg: [{ id: 'a', delta_post: 0, n: 1, ajustes_post: 0 }], ultimo: [{ id: 'a', v: -3 }] } }
    });
    const r = await s.gerar({ data: '2026-12-31', agora: new Date('2027-01-05T12:00:00Z') });
    assert.equal(r.resumo.linhas, 0);
    assert.equal(r.linhas.length, 1);
    assert.equal(r.linhas[0].noArquivo, false);
    assert.deepEqual(r.resumo.pendencias, { SALDO_NEGATIVO: 1 });
    assert.equal(s.montarCsv(r.linhas).trim().split('\n').length, 1); // só o cabeçalho
});

test('gerar: saldo é o da DATA — produto zerado hoje mas com saldo em 31/12 entra', async () => {
    const s = carregarComPrisma({
        produtos: [prod({ id: 'a', codigo: '1', estoqueTotal: 0 })],
        itensPcp: [],
        ledgers: { est: { agg: [{ id: 'a', delta_post: -7, n: 3, ajustes_post: 0 }], ultimo: [{ id: 'a', v: 7 }] } }
    });
    const r = await s.gerar({ data: '2026-12-31', agora: new Date('2027-01-05T12:00:00Z') });
    assert.equal(r.linhas[0].quantidade, 7);
    assert.equal(r.linhas[0].saldoAtual, 0);
    assert.equal(r.linhas[0].saldoPelaCadeia, 7);
});

test('gerar: incluirPcp=1 explícito — ItemPcp órfão INATIVO com saldo entra marcado PCP; ligado a produto NÃO é somado (só aviso)', async () => {
    const s = carregarComPrisma({
        produtos: [prod({ id: 'a', codigo: '1', estoqueTotal: 10 })],
        itensPcp: [
            pcpItem({ id: 'o1', codigo: 'MP-009', ativo: false, estoqueAtual: 4 }),               // órfão inativo
            pcpItem({ id: 'o2', codigo: 'MP-010', estoqueAtual: 6, origem: 'COZINHA' }),            // cozinha: ignorado
            pcpItem({ id: 'l1', codigo: 'PA-001', produtoId: 'a', estoqueAtual: 12 })               // ligado, diverge do produto (10)
        ],
        ledgers: {
            est: { agg: [{ id: 'a', delta_post: 0, n: 1, ajustes_post: 0 }], ultimo: [{ id: 'a', v: 10 }] },
            pcp: {
                agg: [{ id: 'o1', delta_post: 0, n: 1, ajustes_post: 0 }, { id: 'l1', delta_post: 0, n: 1, ajustes_post: 0 }],
                ultimo: [{ id: 'o1', v: 4 }, { id: 'l1', v: 12 }]
            }
        }
    });
    const r = await s.gerar({ data: '2026-12-31', incluirPcp: true, agora: new Date('2027-01-05T12:00:00Z') });
    const orfao = r.linhas.find((l) => l.id === 'o1');
    assert.equal(orfao.origem, 'PCP');
    assert.equal(orfao.noArquivo, true);
    assert.equal(orfao.ncm, '');
    assert.equal(orfao.total, 12);
    assert.deepEqual(orfao.flags.sort(), ['INATIVO_COM_SALDO', 'PCP_SEM_PRODUTO', 'SEM_NCM'].sort());
    assert.ok(!r.linhas.some((l) => l.id === 'o2'));
    const ligado = r.linhas.find((l) => l.id === 'l1');
    assert.equal(ligado.noArquivo, false);
    assert.deepEqual(ligado.flags, ['PCP_DIVERGE_PRODUTO']);
    assert.equal(r.resumo.valorTotal, 10 * 2 + 4 * 3); // o ligado (12) NÃO somou
    assert.equal(r.resumo.linhas, 2);
    assert.deepEqual(r.resumo.pcp, { itens: 1, valor: 12, incluido: true, calculado: true });
});

test('gerar: PADRÃO sem PCP — sem linhas PCP, sem pendências de PCP e sem consultar cadastro/ledger do PCP', async () => {
    const cfg = {
        produtos: [prod({ id: 'a', codigo: '1', estoqueTotal: 10 })],
        itensPcp: [
            pcpItem({ id: 'o1', codigo: 'MP-009', estoqueAtual: 4 }),              // órfão
            pcpItem({ id: 'l1', codigo: 'PA-001', produtoId: 'a', ativo: false, estoqueAtual: 12 }) // ligado, inativo, diverge
        ],
        ledgers: {
            est: { agg: [{ id: 'a', delta_post: 0, n: 1, ajustes_post: 0 }], ultimo: [{ id: 'a', v: 10 }] },
            pcp: { agg: [{ id: 'o1', delta_post: 0, n: 1, ajustes_post: 0 }], ultimo: [{ id: 'o1', v: 4 }] }
        }
    };
    const agora = new Date('2027-01-05T12:00:00Z');
    for (const opcoes of [{}, { incluirPcp: false }]) {
        chamadas.itemPcp = 0; chamadas.ledgerPcp = 0;
        const r = await carregarComPrisma(cfg).gerar({ data: '2026-12-31', agora, ...opcoes });
        assert.deepEqual(r.linhas.map((l) => l.origem), ['PRODUTO']);
        assert.equal(r.resumo.linhas, 1);
        assert.equal(r.resumo.valorTotal, 20);
        for (const t of ['PCP_SEM_PRODUTO', 'PCP_SALDO_PRESO', 'PCP_DIVERGE_PRODUTO']) {
            assert.ok(!r.pendencias.some((p) => p.tipo === t), t);
            assert.equal(r.resumo.pendencias[t], undefined, t);
        }
        assert.equal(chamadas.itemPcp, 0, 'não leu itens do PCP');
        assert.equal(chamadas.ledgerPcp, 0, 'não leu o ledger do PCP');
        // contrato preservado: resumo.pcp continua existindo
        assert.deepEqual(r.resumo.pcp, { itens: 0, valor: 0, incluido: false, calculado: false });
    }
    // pela rota (parâmetro ausente) também vem desligado, e só incluirPcp=1 liga
    const viaRota = svc.interpretarParametros({ data: '2026-12-31' }).params;
    const r2 = await carregarComPrisma(cfg).gerar({ ...viaRota, agora });
    assert.ok(!r2.linhas.some((l) => l.origem === 'PCP'));
    const r3 = await carregarComPrisma(cfg).gerar({ ...svc.interpretarParametros({ data: '2026-12-31', incluirPcp: '1' }).params, agora });
    assert.ok(r3.linhas.some((l) => l.origem === 'PCP'));
    assert.equal(r3.resumo.valorTotal, 10 * 2 + 4 * 3);
});

test('gerar: PCP_SALDO_PRESO (item ligado, inativo, com saldo)', async () => {
    const s = carregarComPrisma({
        produtos: [prod({ id: 'a', estoqueTotal: 5 })],
        itensPcp: [pcpItem({ id: 'l1', produtoId: 'a', ativo: false, estoqueAtual: 5 })],
        ledgers: {
            est: { agg: [{ id: 'a', delta_post: 0, n: 1, ajustes_post: 0 }], ultimo: [{ id: 'a', v: 5 }] },
            pcp: { agg: [{ id: 'l1', delta_post: 0, n: 1, ajustes_post: 0 }], ultimo: [{ id: 'l1', v: 5 }] }
        }
    });
    const r = await s.gerar({ data: '2026-12-31', incluirPcp: true, agora: new Date('2027-01-05T12:00:00Z') });
    assert.deepEqual(r.linhas.find((l) => l.id === 'l1').flags, ['PCP_SALDO_PRESO']);
    assert.equal(r.resumo.linhas, 1);
});

test('gerar: contagemAte usa o valor contado e avisa; sem ela desfaz o inventário posterior', async () => {
    const cfg = (comContagem) => ({
        produtos: [prod({ id: 'a', estoqueTotal: 8 })],
        itensPcp: [],
        ledgers: {
            est: {
                agg: [{ id: 'a', delta_post: -2, n: 2, ajustes_post: 1 }],
                ultimo: [{ id: 'a', v: 10 }],
                primeiro: [{ id: 'a', v: 10 }],
                contagem: comContagem ? [{ id: 'a', v: 8 }] : []
            }
        }
    });
    const agora = new Date('2027-01-10T12:00:00Z');
    const com = await carregarComPrisma(cfg(true)).gerar({ data: '2026-12-31', contagemAte: '2027-01-05', agora });
    assert.equal(com.linhas[0].quantidade, 8);
    assert.ok(com.avisos.some((a) => a.codigo === 'CONTAGEM_USADA'));
    const sem = await carregarComPrisma(cfg(false)).gerar({ data: '2026-12-31', agora });
    assert.equal(sem.linhas[0].quantidade, 10);
    assert.ok(sem.linhas[0].flags.includes('AJUSTE_POSTERIOR'));
});

test('gerar: cenário do dono — contagem ANTES de 31/12 + baixas manuais depois dela, sem contagemAte: saldo(31/12) = contagem − baixas', async () => {
    // contagem de 100 em 20/12 (motivo INVENTARIO), baixas manuais de 5 (22/12) e 3 (28/12); hoje = 92.
    // Tudo acontece ANTES do fim de 31/12 → nada é desfeito; a cadeia (último estoque_depois ≤ 31/12) = 92.
    const s = carregarComPrisma({
        produtos: [prod({ id: 'a', codigo: '1', estoqueTotal: 92 })],
        itensPcp: [],
        ledgers: { est: { agg: [{ id: 'a', delta_post: 0, n: 3, ajustes_post: 0 }], ultimo: [{ id: 'a', v: 92 }] } }
    });
    const antes = await s.gerar({ data: '2026-12-31', agora: new Date('2026-12-30T12:00:00Z') });
    assert.equal(antes.linhas[0].quantidade, 100 - 5 - 3);
    assert.equal(antes.linhas[0].saldoPelaCadeia, 92);
    assert.deepEqual(antes.linhas[0].flags, []); // nada a corrigir: sem divergência, sem AJUSTE_POSTERIOR
    // e se a baixa de 2 ainda for lançada em janeiro (depois de 31/12) SEM contagemAte, ela é desfeita pelo ledger
    const s2 = carregarComPrisma({
        produtos: [prod({ id: 'a', codigo: '1', estoqueTotal: 90 })],
        itensPcp: [],
        ledgers: { est: { agg: [{ id: 'a', delta_post: -2, n: 4, ajustes_post: 1 }], ultimo: [{ id: 'a', v: 92 }], primeiro: [{ id: 'a', v: 92 }] } }
    });
    const jan = await s2.gerar({ data: '2026-12-31', agora: new Date('2027-01-10T12:00:00Z') });
    assert.equal(jan.linhas[0].quantidade, 92);
});

test('gerar: divergência entre as leituras → HISTORICO_NAO_FECHA; sem movimentação → SEM_MOVIMENTACAO; data futura avisa', async () => {
    const s = carregarComPrisma({
        produtos: [prod({ id: 'a', codigo: '1', estoqueTotal: 6 }), prod({ id: 'b', codigo: '2', estoqueTotal: 3 })],
        itensPcp: [],
        ledgers: { est: { agg: [{ id: 'a', delta_post: -4, n: 2, ajustes_post: 0 }], ultimo: [{ id: 'a', v: 12 }] } }
    });
    const r = await s.gerar({ data: '2026-12-31', agora: new Date('2026-12-19T12:00:00Z') });
    const a = r.linhas.find((l) => l.id === 'a');
    assert.equal(a.quantidade, 10);
    assert.equal(a.saldoPelaCadeia, 12);
    assert.deepEqual(a.flags, ['HISTORICO_NAO_FECHA']);
    assert.deepEqual(r.linhas.find((l) => l.id === 'b').flags, ['SEM_MOVIMENTACAO']);
    const futuro = r.avisos.find((x) => x.codigo === 'DATA_FUTURA');
    assert.ok(futuro);
    assert.ok(futuro.mensagem.includes('31/12/2026') && !futuro.mensagem.includes('2026-12-31'), 'data do aviso em dd/mm/aaaa');
});

test('gerar: SEM_CUSTO no produto sem custo; total geral = soma dos totais já arredondados', async () => {
    const s = carregarComPrisma({
        produtos: [
            prod({ id: 'a', codigo: '1', estoqueTotal: 3, custoManual: 0.335 }),
            prod({ id: 'b', codigo: '2', estoqueTotal: 3, custoManual: 0.335 }),
            prod({ id: 'c', codigo: '3', estoqueTotal: 1, custoManual: null })
        ],
        itensPcp: [],
        ledgers: { est: { agg: ['a', 'b', 'c'].map((id) => ({ id, delta_post: 0, n: 1, ajustes_post: 0 })), ultimo: [{ id: 'a', v: 3 }, { id: 'b', v: 3 }, { id: 'c', v: 1 }] } }
    });
    const r = await s.gerar({ data: '2026-12-31', agora: new Date('2027-01-05T12:00:00Z') });
    const somaTotais = Math.round(r.linhas.reduce((acc, l) => acc + Math.round(l.total * 100), 0)) / 100;
    assert.equal(r.resumo.valorTotal, somaTotais);
    assert.ok(r.pendencias.find((p) => p.tipo === 'SEM_CUSTO').chaves.includes('P:c'));
});

test('gerar: não escreve nada — só chama leitura (o Prisma falso explode em qualquer escrita)', async () => {
    const s = carregarComPrisma({ produtos: [], itensPcp: [], ledgers: {} });
    const r = await s.gerar({ data: '2026-12-31', agora: new Date('2027-01-05T12:00:00Z') });
    assert.equal(r.resumo.linhas, 0);
});
