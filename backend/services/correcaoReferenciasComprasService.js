/**
 * Correção de referências de compras (plano de 06/12/2026 — docs/indicadores/PLANO-correcao-referencias-compras.md)
 *
 * O que faz: move as compras (e o estoque que elas somaram) de cadastros "errados" para o insumo que a receita usa,
 * corrige a conversão da gordura (balde = 14,5 kg), re-aponta o de-para de fornecedor, acerta rótulos/custo do espelho
 * PCP, zera os resíduos das origens (por inventário rastreável), inativa os cadastros aposentados e recategoriza produtos.
 *
 * COMO mexe nas compras: SÓ pelo fluxo oficial de "Corrigir entrada" da nota — notaEstoqueService.corrigirEstoqueNota
 * (estorna o ledger inteiro da nota e reaplica, na mesma transação). NUNCA há UPDATE direto em compras_itens / ledger /
 * estoque. NÃO encosta em contas_pagar, parcelas, pagamentos nem chama API externa (CA/Asaas/Focus).
 *
 * Regras de segurança:
 *  - dry=1 é o PADRÃO em tudo; idempotente (rodar de novo = "nada a fazer");
 *  - mapa FECHADO por código de cadastro (aborta se não achar exatamente 1, ou se o nome mudou);
 *  - a nota é reaplicada INTEIRA (itens que não mudam entram com o mesmo vínculo e a MESMA quantidade do ledger,
 *    senão o estoque deles sumiria); o mapa vale POR NOTA (todas as regras de uma vez);
 *  - uma transação por nota ({ timeout: 20000, maxWait: 10000 }) com FOR UPDATE na nota; log/auditoria/recálculo de
 *    custo FORA dela, em try/catch próprio;
 *  - antes de gravar cada nota, o retrato "antes" vai para backend/uploads/correcao-referencias/ (volume persistente) e
 *    o modo `reverter` usa esse retrato para voltar ao estado exato;
 *  - NUNCA chama reestimar-snapshots / backfillRetroativo (meses fechados e snapshots de pedidos não mudam — D5).
 */
const fs = require('fs');
const path = require('path');
const prisma = require('../config/database');
const notaEstoque = require('./notaEstoqueService');
const custoCalc = require('./custoCompraCalculo');
const inventario = require('./inventarioEstoqueService');

// ─── pasta dos retratos "antes" (volume persistente: SEMPRE ../uploads a partir de services/) ───
const DIR_BASE = path.join(__dirname, '../uploads/correcao-referencias');
const DIR_NOTAS = path.join(DIR_BASE, 'notas');
const DIR_PASSOS = path.join(DIR_BASE, 'passos');
const ARQ_RECAT = path.join(__dirname, '../data/recategorizacao-compras-2026-12.json');

const INVENTARIO_ID = 'correcao-ref-compras-2026-12';
const TX_OPTS = { timeout: 20000, maxWait: 10000 };
const TOL = 0.0005;

const num = (v) => Number(v || 0);
const round = (v, casas) => { const f = 10 ** casas; return Math.round(Number(v) * f) / f; };
const r3 = (v) => round(v, 3);
const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const novoRunId = () => new Date().toISOString().replace(/[:.]/g, '-');

// ─────────────────────────── MAPA FECHADO ───────────────────────────
// código do cadastro → nome esperado (trava: se o cadastro mudou de nome/duplicou, aborta tudo).
const PRODUTOS = {
    TIPO1: { codigo: '0014371', nome: 'FARINHA TRIGO TIPO 1' },
    EMPANAR: { codigo: '1269', nome: 'FARINHA PARA EMPANAR KG' },
    LEITE: { codigo: '94818', nome: 'LEITE PO INTEG INST KG' },
    CALABRESA: { codigo: '219711', nome: 'LINGUICA CALABRESA KG' },
    GORDURA: { codigo: '0014948', nome: 'GORDURA VEGETALKG' },
    MALETTI_ESP: { codigo: '9330', nome: 'MALETTI FAR.TRIGO ESPECIAL 25KG' },
    MALETTI_PAN: { codigo: '2085', nome: 'MALETTI FAR.TRIGO PANIFICACAO 25 KG' },
    URUCUM_MEDIA: { codigo: '1270', nome: 'FARINHA PARA EMPANAR MEDIA URUCUM 1X15' },
    URUCUM_FINA: { codigo: '1271', nome: 'FARINHA PARA EMPANAR FINA URUCUM 1X15' },
    LEITE_COMPOSTO: { codigo: '05359', nome: 'Leite Composto Pro 25kg' },
    CALABRESA_PERDIGAO: { codigo: '9973', nome: 'CALABRESA PERDIGAO INTEIRA kg' }
};
const ITEM_PCP_FARITALIA = { codigo: 'MP-022', nome: 'FARINHA DE TRIGO PIZZA FARITALIA 5KG - SC' };
// Os 8 vínculos fornecedor×produto que o plano re-aponta (CNPJ só dígitos + código do fornecedor). Qualquer OUTRO vínculo que
// aponte para uma origem NÃO é tocado: aparece em `foraDoPlano` (dry e real) para decisão humana.
const VINCULOS_PLANO = [
    ['81829228000190', '9330'], ['81829228000190', '2085'], ['15132425000474', '001070'], ['02854839000384', '1604'],
    ['02854839000384', '1605'], ['02921322000107', '07297'], ['23179956000106', '8653'], ['83731927004116', '0014948']
];
const soDigitos = (v) => String(v || '').replace(/\D/g, '');
const vinculoDoPlano = (v) => VINCULOS_PLANO.some(([cnpj, cod]) => cnpj === soDigitos(v.fornecedorCnpj) && cod === String(v.codigoFornecedor).trim());
const DESTINOS_ESPELHO = ['TIPO1', 'EMPANAR', 'LEITE', 'CALABRESA']; // destinos que têm ItemPcp espelho (produto_id)

// Ordem de execução do plano (do menor risco para o maior). fator: número fixo = fator de conversão da nota
// (1 un do fornecedor = N un nossas); 'manter' = mantém a conversão que o ledger já tem (Faritalia/Realta: pct→kg ×5).
const GRUPOS = [
    { id: 'calabresa', destino: 'CALABRESA', origens: [{ tipo: 'PROD', chave: 'CALABRESA_PERDIGAO', fator: 1 }] },
    { id: 'gordura', destino: 'GORDURA', origens: [{ tipo: 'PROD', chave: 'GORDURA', fator: 14.5 }] }, // mesmo produto: muda só a conversão
    { id: 'leite', destino: 'LEITE', origens: [{ tipo: 'PROD', chave: 'LEITE_COMPOSTO', fator: 25 }] },
    {
        id: 'empanar', destino: 'EMPANAR',
        origens: [{ tipo: 'PROD', chave: 'URUCUM_MEDIA', fator: 1 }, { tipo: 'PROD', chave: 'URUCUM_FINA', fator: 1 }]
    },
    {
        id: 'tipo1', destino: 'TIPO1',
        origens: [
            { tipo: 'PROD', chave: 'MALETTI_ESP', fator: 25 },
            { tipo: 'PROD', chave: 'MALETTI_PAN', fator: 25 },
            { tipo: 'PCP', chave: 'FARITALIA', fator: 'manter' }
        ]
    }
];
const GRUPO_IDS = GRUPOS.map((g) => g.id);

/**
 * Resolve o mapa no banco. Aborta (erros[]) se algum cadastro não existir exatamente 1 vez ou mudou de nome.
 * @returns {{ erros: string[], produtos: object, faritalia: object|null, espelhos: object, regras: Array }}
 */
async function resolverMapa(db = prisma) {
    const erros = [];
    const produtos = {};
    for (const [chave, def] of Object.entries(PRODUTOS)) {
        const achados = await db.produto.findMany({
            where: { codigo: def.codigo },
            select: { id: true, codigo: true, nome: true, unidade: true, ativo: true, categoria: true, estoqueTotal: true, custoManual: true }
        });
        if (achados.length !== 1) { erros.push(`Produto ${chave} (código ${def.codigo}): achei ${achados.length} cadastro(s), esperado exatamente 1.`); continue; }
        if (semAcento(achados[0].nome) !== semAcento(def.nome)) {
            erros.push(`Produto ${chave} (código ${def.codigo}): o nome mudou ("${achados[0].nome}" ≠ "${def.nome}") — confirme antes de seguir.`);
            continue;
        }
        produtos[chave] = achados[0];
    }
    const pcp = await db.itemPcp.findMany({
        where: { codigo: ITEM_PCP_FARITALIA.codigo },
        select: { id: true, codigo: true, nome: true, unidade: true, ativo: true, estoqueAtual: true, custoUnitario: true }
    });
    let faritalia = null;
    if (pcp.length !== 1) erros.push(`Insumo PCP ${ITEM_PCP_FARITALIA.codigo}: achei ${pcp.length}, esperado exatamente 1.`);
    else if (semAcento(pcp[0].nome) !== semAcento(ITEM_PCP_FARITALIA.nome)) erros.push(`Insumo PCP MP-022: o nome mudou ("${pcp[0].nome}").`);
    else faritalia = pcp[0];

    const espelhos = {};
    for (const chave of DESTINOS_ESPELHO) {
        if (!produtos[chave]) continue;
        const e = await db.itemPcp.findMany({
            where: { produtoId: produtos[chave].id },
            select: { id: true, codigo: true, nome: true, unidade: true, ativo: true, estoqueAtual: true, custoUnitario: true, produtoId: true }
        });
        if (e.length !== 1) erros.push(`Insumo PCP espelho de ${chave}: achei ${e.length}, esperado exatamente 1.`);
        else espelhos[chave] = e[0];
    }

    const regras = [];
    if (erros.length === 0) {
        for (const g of GRUPOS) {
            for (const o of g.origens) {
                const origem = o.tipo === 'PROD' ? produtos[o.chave] : faritalia;
                regras.push({
                    grupo: g.id,
                    origemTipo: o.tipo,
                    origemChave: o.chave,
                    origemId: origem.id,
                    origemNome: origem.nome,
                    destinoChave: g.destino,
                    destinoProdutoId: produtos[g.destino].id,
                    destinoNome: produtos[g.destino].nome,
                    fator: o.fator,
                    mesmoProduto: o.tipo === 'PROD' && produtos[g.destino].id === origem.id
                });
            }
        }
    }
    return { erros, produtos, faritalia, espelhos, regras };
}

// ─────────────────────────── PLANEJAMENTO (função PURA) ───────────────────────────
const chaveAlvo = (destino, id) => `${destino}:${id}`;

/** Unidade de peso (KG/G e variações de grafia do XML: "KG", "kg.", "KGS", "KILO", "GR"). */
const ehUnidadePeso = (u) => /^(KG|KGS|KILO|KILOS|QUILO|QUILOS|G|GR|GRS|GRAMA|GRAMAS)$/.test(String(u || '').toUpperCase().replace(/[.\s]/g, ''));

function regraDaLinha(linha, regras) {
    return regras.find((r) =>
        (r.origemTipo === 'PROD' && linha.destino === 'PROD' && linha.produtoId === r.origemId)
        || (r.origemTipo === 'PCP' && linha.destino === 'PCP' && linha.itemPcpId === r.origemId)) || null;
}

/**
 * Monta o plano de UMA nota. Sem I/O.
 * @param {object} p { nota: {id,numero,status,itens:[{id,descricao,quantidade,valorTotal,unidade,codigoFornecedor}]},
 *                     ledger: [{id,notaEntradaItemId,destino,produtoId,itemPcpId,quantidade,custoUnitario}],
 *                     compras: [{id,semEstoque,valorTotal}], regras }
 * @returns {{ abortos: string[], comCusto: boolean, itens: Array, itensResolvidos: Array, mudaAlgo: boolean }}
 */
function planejarNota({ nota, ledger, compras = [], regras }) {
    const abortos = [];
    if (!ledger || ledger.length === 0) abortos.push('Nota sem ledger de estoque ativo (nota legada ou sem entrada) — não é tratada por esta ferramenta.');
    if (compras.some((c) => c.semEstoque)) abortos.push('Nota com histórico "sem estoque" (produto que não controla estoque) — reaplicar a nota perderia esse histórico.');
    if (compras.length > (ledger || []).length) abortos.push(`Nota com mais compras ativas (${compras.length}) do que linhas de ledger (${ledger.length}).`);

    const itensNota = new Map((nota.itens || []).map((i) => [i.id, i]));
    const vistos = new Set();
    const itens = [];
    const itensResolvidos = [];
    let mudaAlgo = false;

    for (const l of ledger || []) {
        const item = itensNota.get(l.notaEntradaItemId);
        if (!l.notaEntradaItemId || !item) { abortos.push(`Linha de ledger ${l.id} sem item da nota correspondente.`); continue; }
        if (vistos.has(item.id)) { abortos.push(`Item ${item.id} com mais de uma linha de ledger ativa.`); continue; }
        vistos.add(item.id);

        const qi = num(item.quantidade);
        const qtdAtual = num(l.quantidade);
        if (!(qi > 0) || !(qtdAtual > 0)) { abortos.push(`Item "${item.descricao}" com quantidade zerada (nota ${qi}, ledger ${qtdAtual}).`); continue; }

        const regra = regraDaLinha(l, regras);
        const de = { destino: l.destino, id: l.destino === 'PROD' ? l.produtoId : l.itemPcpId, quantidade: qtdAtual };
        let para;
        let mudou = false;
        let jaFeito = false;
        if (!regra) {
            para = { destino: l.destino, produtoId: l.produtoId || null, itemPcpId: l.itemPcpId || null, quantidade: qtdAtual, fator: round(qtdAtual / qi, 4) };
        } else {
            // Trava M1: fator fixo > 1 é "1 caixa/balde/saco = N kg". Se o item da nota já vem em peso (KG/G), multiplicar
            // inflaria o estoque (ex.: 25 kg × 25). Aborta a nota inteira, com mensagem clara.
            if (regra.fator !== 'manter' && regra.fator > 1 && ehUnidadePeso(item.unidade)) {
                abortos.push(`Item "${item.descricao}" (cód. ${item.codigoFornecedor || '—'}) vem em "${item.unidade}" (peso) e o mapa multiplicaria por ${regra.fator} — não aplico fator em cima de kg. Confira a nota/o mapa antes.`);
                continue;
            }
            const fator = regra.fator === 'manter' ? qtdAtual / qi : regra.fator;
            const qtdNova = r3(qi * fator);
            para = { destino: 'PROD', produtoId: regra.destinoProdutoId, itemPcpId: null, quantidade: qtdNova, fator: round(fator, 4) };
            const mesmoAlvo = l.destino === 'PROD' && l.produtoId === regra.destinoProdutoId;
            jaFeito = mesmoAlvo && Math.abs(qtdNova - qtdAtual) <= TOL;
            mudou = !jaFeito;
        }
        if (mudou) mudaAlgo = true;

        itens.push({
            notaEntradaItemId: item.id,
            descricao: item.descricao,
            codigoFornecedor: item.codigoFornecedor,
            unidadeNota: item.unidade,
            quantidadeNota: qi,
            valorTotal: num(item.valorTotal),
            grupo: regra ? regra.grupo : null,
            de,
            para: { ...para, id: para.destino === 'PROD' ? para.produtoId : para.itemPcpId },
            mudou,
            jaFeito
        });

        const qtdConv = para.quantidade;
        itensResolvidos.push({
            notaEntradaItemId: item.id,
            destino: para.destino,
            produtoId: para.produtoId,
            itemPcpId: para.itemPcpId,
            quantidadeConvertida: qtdConv,
            custoUnitarioConvertido: qtdConv > 0 ? round(num(item.valorTotal) / qtdConv, 6) : null,
            itemNota: item,
            fator: para.fator > 0 ? para.fator : 1
        });
    }

    const comCusto = nota.status === 'CONFERIDA' || (ledger || []).some((l) => l.custoUnitario != null);
    return { abortos, comCusto, itens, itensResolvidos, mudaAlgo };
}

/**
 * Função PURA: separa os alvos da nota em "mudados" (algum item trocou de alvo ou de quantidade — o custo deles DEVE ser
 * refeito) e "preservados" (só aparecem em itens que não mudam — o custo guardado hoje fica como está).
 * Por quê: reaplicar a nota inteira recalcula o custo de todos os alvos dela; se o custo gravado no cadastro não é o que a
 * regra das compras daria hoje (ajuste manual, estoque mexido depois), a correção mudaria, sem querer, o custo de produtos
 * que nada têm a ver com a troca — e com ele o custo das fichas.
 * @param {Array<{destino,id,quantidade}>} antes  linhas do ledger ativo
 * @param {Array<{destino,id,quantidade}>} depois linhas que serão gravadas (mesma ordem de itens NÃO é exigida: casa por item)
 */
function classificarAlvos(antes, depois) {
    const porItemAntes = new Map(antes.map((a) => [a.itemId, a]));
    const mudados = new Set();
    const candidatos = new Set();
    for (const d of depois) {
        const a = porItemAntes.get(d.itemId);
        const kd = chaveAlvo(d.destino, d.id);
        if (a && chaveAlvo(a.destino, a.id) === kd && Math.abs(num(a.quantidade) - num(d.quantidade)) <= TOL) candidatos.add(kd);
        else { mudados.add(kd); if (a) mudados.add(chaveAlvo(a.destino, a.id)); }
    }
    for (const a of antes) if (!depois.some((d) => d.itemId === a.itemId)) mudados.add(chaveAlvo(a.destino, a.id));
    const preservados = new Set([...candidatos].filter((k) => !mudados.has(k)));
    return { mudados, preservados };
}

/**
 * Função PURA: aplica as variações de estoque de várias notas sobre os saldos atuais.
 * @param {Map<string, number>} saldos  chaveAlvo → saldo atual
 * @param {Array<{ antes: Array<{destino,id,quantidade}>, depois: Array<{destino,id,quantidade}> }>} movimentos
 * @returns {{ saldoFinal: Map<string, number>, delta: Map<string, number> }}
 */
function simularSaldos(saldos, movimentos) {
    const delta = new Map();
    for (const m of movimentos) {
        for (const a of m.antes) delta.set(chaveAlvo(a.destino, a.id), num(delta.get(chaveAlvo(a.destino, a.id))) - num(a.quantidade));
        for (const d of m.depois) delta.set(chaveAlvo(d.destino, d.id), num(delta.get(chaveAlvo(d.destino, d.id))) + num(d.quantidade));
    }
    const saldoFinal = new Map(saldos);
    for (const [k, v] of delta) saldoFinal.set(k, r3(num(saldos.get(k)) + v));
    return { saldoFinal, delta };
}

/**
 * Função PURA: custo previsto de um alvo no estado final (mesma regra de custoCompraCalculo).
 * @param {object} p { estoqueFinal, comprasAtuais: [{id,quantidade,custoUnitario,dataCompra,criadoEm,notaEntradaId}],
 *                     notasReprocessadas: Set<notaId>, novas: [{id,quantidade,custoUnitario,dataCompra,criadoEm}], casas }
 */
function custoPrevisto({ estoqueFinal, comprasAtuais, notasReprocessadas, novas, casas = 2 }) {
    const mantidas = comprasAtuais.filter((c) => !(c.notaEntradaId && notasReprocessadas.has(c.notaEntradaId)));
    const c = custoCalc.custoDasCompras(estoqueFinal, [...mantidas, ...novas]);
    return c > 0 ? round(c, casas) : null;
}

// ─────────────────────────── LEITURA ───────────────────────────
async function carregarNota(db, notaId) {
    const nota = await db.notaEntrada.findUnique({ where: { id: notaId }, include: { itens: true } });
    if (!nota) return null;
    const ledger = await db.notaEntradaEstoqueMov.findMany({ where: { notaEntradaId: notaId, estornado: false }, orderBy: [{ criadoEm: 'asc' }, { id: 'asc' }] });
    const compras = await db.compraItem.findMany({ where: { notaEntradaId: notaId, estornado: false }, orderBy: [{ criadoEm: 'asc' }, { id: 'asc' }] });
    return { nota, ledger, compras };
}

const assinaturaLedger = (ledger) => ledger.map((l) => `${l.id}|${l.destino}|${l.produtoId || l.itemPcpId}|${num(l.quantidade)}`).sort().join(';');

/** Notas (id, número, emissão) que têm entrada ativa em alguma origem das regras dadas. */
async function notasDasRegras(db, regras) {
    if (regras.length === 0) return [];
    const prodIds = regras.filter((r) => r.origemTipo === 'PROD').map((r) => r.origemId);
    const pcpIds = regras.filter((r) => r.origemTipo === 'PCP').map((r) => r.origemId);
    const or = [];
    if (prodIds.length) or.push({ produtoId: { in: prodIds } });
    if (pcpIds.length) or.push({ itemPcpId: { in: pcpIds } });
    const linhas = await db.notaEntradaEstoqueMov.findMany({
        where: { estornado: false, OR: or },
        select: { notaEntradaId: true, notaEntrada: { select: { id: true, numero: true, emissao: true } } }
    });
    const mapa = new Map();
    for (const l of linhas) mapa.set(l.notaEntradaId, l.notaEntrada);
    return [...mapa.values()].sort((a, b) => (new Date(a.emissao || 0) - new Date(b.emissao || 0)) || String(a.numero).localeCompare(String(b.numero)));
}

async function saldosDosAlvos(db, chaves) {
    const saldos = new Map();
    const prodIds = [...new Set(chaves.filter((k) => k.startsWith('PROD:')).map((k) => k.slice(5)))];
    const pcpIds = [...new Set(chaves.filter((k) => k.startsWith('PCP:')).map((k) => k.slice(4)))];
    const ps = prodIds.length ? await db.produto.findMany({ where: { id: { in: prodIds } }, select: { id: true, nome: true, estoqueTotal: true, custoManual: true, categoria: true, controlaEstoque: true } }) : [];
    const is = pcpIds.length ? await db.itemPcp.findMany({ where: { id: { in: pcpIds } }, select: { id: true, nome: true, estoqueAtual: true, custoUnitario: true } }) : [];
    const info = new Map();
    for (const p of ps) { saldos.set(`PROD:${p.id}`, num(p.estoqueTotal)); info.set(`PROD:${p.id}`, { nome: p.nome, custoAtual: p.custoManual != null ? num(p.custoManual) : null, produto: p }); }
    for (const i of is) { saldos.set(`PCP:${i.id}`, num(i.estoqueAtual)); info.set(`PCP:${i.id}`, { nome: i.nome, custoAtual: i.custoUnitario != null ? num(i.custoUnitario) : null }); }
    return { saldos, info };
}

// ─────────────────────────── retratos "antes" ───────────────────────────
function gravarJson(dir, nome, conteudo) {
    fs.mkdirSync(dir, { recursive: true });
    const arq = path.join(dir, nome);
    fs.writeFileSync(arq, JSON.stringify(conteudo, null, 1), 'utf8');
    return arq;
}

/** Lista arquivos "antes" ainda NÃO revertidos (mais antigos primeiro). */
function listarAntes(dir, prefixo = '') {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir)
        .filter((f) => f.endsWith('.json') && !f.endsWith('.revertido.json') && f.startsWith(prefixo))
        .sort()
        .map((f) => path.join(dir, f));
}
function marcarRevertido(arq) { fs.renameSync(arq, arq.replace(/\.json$/, '.revertido.json')); }

// ─────────────────────────── PASSO: NOTAS ───────────────────────────
/**
 * Seleciona as notas e planeja cada uma (todas as regras valem em cada nota).
 * @returns {{ planos: Array, abortos: string[] }}
 */
async function planejarNotas({ regras, mapa, grupos, notaFiltro }) {
    const regrasDoGrupo = regras.filter((r) => grupos.includes(r.grupo));
    let notas = await notasDasRegras(prisma, regrasDoGrupo);
    if (notaFiltro) {
        const f = String(notaFiltro);
        // Mesmo número em fornecedores diferentes: não adivinha — pede o id da nota.
        const porId = await prisma.notaEntrada.findUnique({ where: { id: f }, select: { id: true } });
        if (!porId) {
            const homonimas = await prisma.notaEntrada.findMany({ where: { numero: f }, select: { id: true, fornecedorNome: true } });
            if (homonimas.length > 1) {
                throw erro400(`Há ${homonimas.length} notas com o número ${f} (fornecedores diferentes). Informe o ID da nota em nota=: ${homonimas.map((h) => `${h.id} (${h.fornecedorNome})`).join('; ')}.`);
            }
        }
        notas = notas.filter((n) => n.id === f || String(n.numero) === f);
        if (notas.length === 0) return { planos: [], abortos: [`Nenhuma nota com entrada ativa nas origens do(s) grupo(s) bate com "${f}" (já corrigida, ou número/grupo errado).`] };
    }
    const planos = [];
    for (const n of notas) {
        const c = await carregarNota(prisma, n.id);
        const plano = planejarNota({ nota: c.nota, ledger: c.ledger, compras: c.compras, regras });
        planos.push({ notaId: n.id, numero: c.nota.numero, emissao: c.nota.emissao, status: c.nota.status, fornecedor: c.nota.fornecedorNome, fornecedorCnpj: c.nota.fornecedorCnpj, contaPagarId: c.nota.contaPagarId || null, ...plano, _c: c });
    }
    return { planos, abortos: [] };
}

/** Pré-checagens do conjunto de notas (saldos nunca ficam negativos; destino controla estoque; mapa ok). */
async function preChecagens({ planos, mapa }) {
    const abortos = [];
    const movimentos = [];
    for (const p of planos) {
        if (p.abortos.length) abortos.push(...p.abortos.map((a) => `NF ${p.numero}: ${a}`));
        if (!p.mudaAlgo) continue;
        movimentos.push({
            antes: p._c.ledger.map((l) => ({ destino: l.destino, id: l.destino === 'PROD' ? l.produtoId : l.itemPcpId, quantidade: num(l.quantidade) })),
            depois: p.itensResolvidos.map((i) => ({ destino: i.destino, id: i.destino === 'PROD' ? i.produtoId : i.itemPcpId, quantidade: i.quantidadeConvertida }))
        });
    }
    const chaves = new Set();
    for (const m of movimentos) for (const x of [...m.antes, ...m.depois]) chaves.add(chaveAlvo(x.destino, x.id));
    const { saldos, info } = await saldosDosAlvos(prisma, [...chaves]);
    const { saldoFinal, delta } = simularSaldos(saldos, movimentos);
    const estoqueService = require('./estoqueService');
    const saldosRel = [];
    // só relata (e simula custo de) o que a troca de fato toca; alvos de itens "inalterados" ficam fora do relatório
    const mudadosRun = new Set();
    for (const p of planos) {
        if (!p.mudaAlgo) continue;
        const { mudados } = classificarAlvos(
            p._c.ledger.map((l) => ({ itemId: l.notaEntradaItemId, destino: l.destino, id: l.destino === 'PROD' ? l.produtoId : l.itemPcpId, quantidade: num(l.quantidade) })),
            p.itensResolvidos.map((i) => ({ itemId: i.notaEntradaItemId, destino: i.destino, id: i.destino === 'PROD' ? i.produtoId : i.itemPcpId, quantidade: i.quantidadeConvertida }))
        );
        for (const k of mudados) mudadosRun.add(k);
    }
    for (const k of chaves) {
        const antes = num(saldos.get(k));
        const depois = num(saldoFinal.get(k));
        const d = num(delta.get(k));
        if (d < -TOL && depois < -TOL) abortos.push(`Saldo de "${info.get(k)?.nome}" ficaria negativo (${antes} → ${depois}).`);
        if (k.startsWith('PROD:') && d > TOL) {
            const p = info.get(k)?.produto;
            if (p && !(await estoqueService.produtoControlaEstoque(p, prisma))) abortos.push(`Produto de destino "${p.nome}" não controla estoque — a entrada não somaria quantidade.`);
        }
        if (mudadosRun.has(k)) saldosRel.push({ alvo: k, nome: info.get(k)?.nome || null, antes, delta: r3(d), depois });
    }
    return { abortos, movimentos, saldos, saldoFinal, info, saldosRel, mudadosRun };
}

/** Prévia do custo final dos alvos que ganham compras (simulação, sem escrita). */
async function previaCustos({ planos, saldoFinal, info, mudadosRun }) {
    const reproc = new Set(planos.filter((p) => p.mudaAlgo).map((p) => p.notaId));
    const alvos = new Set();
    for (const p of planos) for (const i of p.itensResolvidos) alvos.add(chaveAlvo(i.destino, i.destino === 'PROD' ? i.produtoId : i.itemPcpId));
    const out = [];
    let ordem = 0;
    for (const k of alvos) {
        if (mudadosRun && !mudadosRun.has(k)) continue;
        const [tipo, id] = [k.split(':')[0], k.slice(k.indexOf(':') + 1)];
        const atuais = await prisma.compraItem.findMany({
            where: { estornado: false, ...(tipo === 'PROD' ? { produtoId: id } : { itemPcpId: id }) },
            select: { id: true, quantidade: true, custoUnitario: true, dataCompra: true, criadoEm: true, notaEntradaId: true }
        });
        const novas = [];
        for (const p of planos) {
            if (!p.mudaAlgo || !p.comCusto) continue;
            for (const i of p.itensResolvidos) {
                const alvo = chaveAlvo(i.destino, i.destino === 'PROD' ? i.produtoId : i.itemPcpId);
                if (alvo === k && num(i.custoUnitarioConvertido) > 0) {
                    novas.push({ id: `sim-${p.notaId}-${i.notaEntradaItemId}`, quantidade: i.quantidadeConvertida, custoUnitario: i.custoUnitarioConvertido, dataCompra: p.emissao, criadoEm: new Date(Date.now() + (++ordem)) });
                }
            }
        }
        const estoqueFinal = saldoFinal.has(k) ? saldoFinal.get(k) : num((await saldosDosAlvos(prisma, [k])).saldos.get(k));
        const prev = custoPrevisto({ estoqueFinal, comprasAtuais: atuais, notasReprocessadas: reproc, novas, casas: tipo === 'PROD' ? 2 : 4 });
        out.push({ alvo: k, nome: info.get(k)?.nome || null, custoAtual: info.get(k)?.custoAtual ?? null, custoPrevisto: prev, estoqueFinal, comprasNovas: novas.length });
    }
    return out;
}

async function alertasForaDaCurva(plano) {
    try {
        const ffc = require('./custoForaDaCurvaService');
        const lote = plano.itens.filter((i) => i.mudou).map((i) => ({
            chave: i.notaEntradaItemId, descricao: i.descricao,
            produtoId: i.para.destino === 'PROD' ? i.para.produtoId : null,
            itemPcpId: i.para.destino === 'PCP' ? i.para.itemPcpId : null,
            quantidade: i.quantidadeNota, valorTotal: i.valorTotal, unidadeFornecedor: i.unidadeNota, fator: i.para.fator,
            checarCusto: plano.comCusto, checarEmbalagem: true
        }));
        const alertas = await ffc.avaliarLote(lote, { excluirNotaId: plano.notaId });
        return alertas.map((a) => ({ tipo: a.tipo, item: a.descricao || a.chave, mensagem: a.mensagem }));
    } catch (err) {
        return [{ tipo: 'FALHA_AO_AVALIAR', mensagem: err.message }];
    }
}

const resumoPlano = (p) => ({
    nota: p.numero, status: p.status, fornecedor: p.fornecedor, emissao: p.emissao ? new Date(p.emissao).toISOString().slice(0, 10) : null,
    comCusto: p.comCusto, jaFeito: !p.mudaAlgo,
    abortos: p.abortos,
    itens: p.itens.map((i) => ({
        item: i.descricao, cod: i.codigoFornecedor, grupo: i.grupo, mudou: i.mudou, jaFeito: i.jaFeito,
        de: { destino: i.de.destino, id: i.de.id, qtd: i.de.quantidade },
        para: { destino: i.para.destino, id: i.para.id, qtd: i.para.quantidade, fator: i.para.fator }
    }))
});

/** Retrato "antes" de uma nota (para o modo reverter e para auditoria). */
async function retratoAntes(c, plano, runId) {
    const alvosProd = new Set(); const alvosPcp = new Set();
    for (const l of c.ledger) { if (l.produtoId) alvosProd.add(l.produtoId); if (l.itemPcpId) alvosPcp.add(l.itemPcpId); }
    for (const i of plano.itensResolvidos) { if (i.produtoId) alvosProd.add(i.produtoId); if (i.itemPcpId) alvosPcp.add(i.itemPcpId); }
    const produtos = alvosProd.size ? await prisma.produto.findMany({ where: { id: { in: [...alvosProd] } }, select: { id: true, codigo: true, nome: true, unidade: true, estoqueTotal: true, estoqueDisponivel: true, custoManual: true } }) : [];
    const insumos = alvosPcp.size ? await prisma.itemPcp.findMany({ where: { id: { in: [...alvosPcp] } }, select: { id: true, codigo: true, nome: true, unidade: true, estoqueAtual: true, custoUnitario: true } }) : [];
    return {
        versao: 1, runId, geradoEm: new Date().toISOString(),
        nota: { id: c.nota.id, numero: c.nota.numero, status: c.nota.status, fornecedorCnpj: c.nota.fornecedorCnpj, emissao: c.nota.emissao, contaPagarId: c.nota.contaPagarId || null },
        ledger: c.ledger, compras: c.compras, alvosAntes: { produtos, insumos },
        grupos: [...new Set(plano.itens.filter((i) => i.grupo).map((i) => i.grupo))],
        plano: resumoPlano({ ...plano, numero: c.nota.numero, status: c.nota.status, fornecedor: c.nota.fornecedorNome, emissao: c.nota.emissao })
    };
}

/**
 * Reaplica a nota INTEIRA com os itens resolvidos dados, na transação, com as verificações de segurança.
 * (usada pelo fluxo normal e pelo reverter)
 */
async function reaplicarNotaNaTransacao({ notaId, assinaturaEsperada, itensResolvidosDe, criadoPorId, semRecalculo = false }) {
    let resultado;
    await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM notas_entrada WHERE id = ${notaId} FOR UPDATE`;
        const c = await carregarNota(tx, notaId);
        if (!c) throw new Error('Nota não encontrada.');
        if (assinaturaLedger(c.ledger) !== assinaturaEsperada) throw new Error('A entrada da nota mudou enquanto a correção rodava — nada foi gravado; rode de novo.');
        const itensResolvidos = itensResolvidosDe(c);
        const comCusto = c.nota.status === 'CONFERIDA' || c.ledger.some((l) => l.custoUnitario != null);
        const valorAntes = r3(c.compras.reduce((s, x) => s + num(x.valorTotal), 0));

        // Custo dos alvos que a troca NÃO toca: guardado agora e devolvido ao final (ver classificarAlvos).
        const { mudados, preservados } = classificarAlvos(
            c.ledger.map((l) => ({ itemId: l.notaEntradaItemId, destino: l.destino, id: l.destino === 'PROD' ? l.produtoId : l.itemPcpId, quantidade: num(l.quantidade) })),
            itensResolvidos.map((i) => ({ itemId: i.notaEntradaItemId, destino: i.destino, id: i.destino === 'PROD' ? i.produtoId : i.itemPcpId, quantidade: i.quantidadeConvertida }))
        );
        const custosGuardados = [];
        for (const k of preservados) {
            const [tipo, id] = [k.split(':')[0], k.slice(k.indexOf(':') + 1)];
            if (tipo === 'PROD') { const p = await tx.produto.findUnique({ where: { id }, select: { custoManual: true } }); custosGuardados.push({ tipo, id, custo: p?.custoManual ?? null }); }
            else { const i = await tx.itemPcp.findUnique({ where: { id }, select: { custoUnitario: true } }); custosGuardados.push({ tipo, id, custo: i?.custoUnitario ?? null }); }
        }

        const r = await notaEstoque.corrigirEstoqueNota(tx, c.nota, itensResolvidos, { comCusto, criadoPorId, contaPagarId: c.nota.contaPagarId || null });

        const custosPreservados = [];
        for (const g of custosGuardados) {
            if (g.tipo === 'PROD') {
                const p = await tx.produto.findUnique({ where: { id: g.id }, select: { custoManual: true, nome: true } });
                if (num(p?.custoManual) !== num(g.custo) || (p?.custoManual == null) !== (g.custo == null)) {
                    await tx.produto.update({ where: { id: g.id }, data: { custoManual: g.custo } });
                    custosPreservados.push({ alvo: `PROD:${g.id}`, nome: p?.nome, mantido: g.custo != null ? num(g.custo) : null, regraDariaHoje: p?.custoManual != null ? num(p.custoManual) : null });
                }
            } else {
                const i = await tx.itemPcp.findUnique({ where: { id: g.id }, select: { custoUnitario: true, nome: true } });
                if (num(i?.custoUnitario) !== num(g.custo) || (i?.custoUnitario == null) !== (g.custo == null)) {
                    await tx.itemPcp.update({ where: { id: g.id }, data: { custoUnitario: g.custo } });
                    custosPreservados.push({ alvo: `PCP:${g.id}`, nome: i?.nome, mantido: g.custo != null ? num(g.custo) : null, regraDariaHoje: i?.custoUnitario != null ? num(i.custoUnitario) : null });
                }
            }
        }

        // Conferência dentro da transação: se algo não bate, desfaz tudo (rollback).
        const depois = await notaEstoque.entradaAplicada(tx, notaId);
        if (depois.length !== itensResolvidos.length) throw new Error(`Ledger final com ${depois.length} linha(s), esperado ${itensResolvidos.length} — desfeito.`);
        for (const it of itensResolvidos) {
            const l = depois.find((d) => d.notaEntradaItemId === it.notaEntradaItemId);
            const vinc = it.destino === 'PROD' ? `PROD:${it.produtoId}` : `PCP:${it.itemPcpId}`;
            if (!l || l.vinculo !== vinc || Math.abs(num(l.quantidade) - it.quantidadeConvertida) > TOL) throw new Error(`Ledger final do item ${it.notaEntradaItemId} não bate com o plano — desfeito.`);
        }
        const comprasDepois = await tx.compraItem.findMany({ where: { notaEntradaId: notaId, estornado: false }, select: { valorTotal: true } });
        const valorDepois = r3(comprasDepois.reduce((s, x) => s + num(x.valorTotal), 0));
        if (Math.abs(valorAntes - valorDepois) > 0.005) throw new Error(`O valor das compras da nota mudou (${valorAntes} → ${valorDepois}) — desfeito.`);
        // alvos cujo custo deve ser refeito depois do commit = só os mudados (os preservados já voltaram ao valor de antes).
        // Na reversão (semRecalculo) nada é recalculado: o custo original de cada alvo é devolvido no fim, de uma vez (reverterNotas).
        const alvosRecalcular = semRecalculo ? { produtoIds: [], itemPcpIds: [] } : {
            produtoIds: r.alvos.produtoIds.filter((id) => !preservados.has(`PROD:${id}`)),
            itemPcpIds: r.alvos.itemPcpIds.filter((id) => !preservados.has(`PCP:${id}`))
        };
        resultado = { ...r, alvos: alvosRecalcular, comCusto, valorCompras: valorDepois, custosPreservados };
    }, TX_OPTS);
    return resultado;
}

/** Recálculo de custo dos alvos tocados + auditoria — FORA da transação, cada um em try/catch próprio. */
async function posNota({ resultado, notaId, numero, acao, detalhes }) {
    const custos = [];
    if (resultado.comCusto) {
        for (const produtoId of resultado.alvos.produtoIds) {
            try { const novo = await custoCalc.recalcularCustoAlvo({ produtoId }); if (novo.motivo === 'ok') custos.push({ produtoId, custo: novo.custo }); }
            catch (e) { console.error(`[correcao-referencias] custo do produto ${produtoId}:`, e.message); }
        }
        for (const itemPcpId of resultado.alvos.itemPcpIds) {
            try { const novo = await custoCalc.recalcularCustoAlvo({ itemPcpId }); if (novo.motivo === 'ok') custos.push({ itemPcpId, custo: novo.custo }); }
            catch (e) { console.error(`[correcao-referencias] custo do insumo ${itemPcpId}:`, e.message); }
        }
    }
    try {
        await prisma.auditLog.create({
            data: { acao, entidade: 'NotaEntrada', entidadeId: notaId, detalhes: JSON.stringify(detalhes).slice(0, 8000), usuarioId: '-', usuarioNome: 'admin-exec (correção de referências de compras)' }
        });
    } catch (e) { console.error(`[correcao-referencias] auditoria da NF ${numero} (correção já efetivada):`, e.message); }
    return custos;
}

async function passoNotas({ dry, reverter, grupos, notaFiltro, usuarioId, runId, regras, mapa }) {
    if (reverter) return reverterNotas({ dry, usuarioId });

    const { planos, abortos: abortosSel } = await planejarNotas({ regras, mapa, grupos, notaFiltro });
    const pre = await preChecagens({ planos, mapa });
    const abortos = [...abortosSel, ...pre.abortos];
    const aMudar = planos.filter((p) => p.mudaAlgo);
    const rel = {
        grupos, abortos,
        notasSelecionadas: planos.length, notasAMudar: aMudar.length, notasJaFeitas: planos.length - aMudar.length,
        notas: planos.map(resumoPlano),
        saldos: pre.saldosRel
    };
    rel.custosPrevistos = aMudar.length ? await previaCustos({ planos: aMudar, saldoFinal: pre.saldoFinal, info: pre.info, mudadosRun: pre.mudadosRun }) : [];
    rel.alertasForaDaCurva = [];
    for (const p of aMudar) { const a = await alertasForaDaCurva(p); if (a.length) rel.alertasForaDaCurva.push({ nota: p.numero, alertas: a }); }

    if (dry) return { ...rel, observacao: aMudar.length ? 'dry-run: nada foi gravado.' : 'Nada a fazer neste(s) grupo(s).' };
    if (abortos.length) return { ...rel, aplicado: false, observacao: 'ABORTADO: há pré-checagem falhando — nada foi gravado.' };

    // Gordura: a unidade do produto precisa ser KG ANTES de reaplicar (senão a compra sai com "bld" e quantidade em kg).
    // Vale para QUALQUER nota que vá gravar compra no produto da gordura (inclusive a NF 729600, que tem gordura e farinha).
    const idGordura = mapa.produtos.GORDURA.id;
    if (aMudar.some((p) => p.itensResolvidos.some((i) => i.produtoId === idGordura) && p.itens.some((i) => i.para.id === idGordura && i.mudou))) {
        rel.unidadeGordura = await passoUnidadeGordura({ dry: false, reverter: false, mapa, runId });
    }

    const aplicadas = [];
    for (const p of aMudar) {
        // retrato "antes" gravado ANTES da transação; se a transação falhar, o arquivo é apagado (nada mudou).
        const antes = await retratoAntes(p._c, p, runId);
        const arq = gravarJson(DIR_NOTAS, `${runId}_${String(p.numero).replace(/[^\w-]/g, '')}_${p.notaId.slice(0, 8)}.json`, antes);
        // 1) transação (atômica). Só aqui, se falhar, o retrato "antes" é apagado (nada mudou).
        let resultado;
        try {
            resultado = await reaplicarNotaNaTransacao({
                notaId: p.notaId,
                assinaturaEsperada: assinaturaLedger(p._c.ledger),
                itensResolvidosDe: (c) => planejarNota({ nota: c.nota, ledger: c.ledger, compras: c.compras, regras }).itensResolvidos,
                criadoPorId: usuarioId || null
            });
        } catch (err) {
            try { fs.unlinkSync(arq); } catch { /* nada a limpar */ }
            aplicadas.push({ nota: p.numero, ok: false, erro: err.message });
            rel.parouEm = p.numero;
            break; // para no primeiro erro: nunca segue "às cegas"
        }
        // 2) pós-processamento (custo + auditoria), FORA da transação: erro aqui NUNCA apaga o retrato de nota já gravada.
        let custos = [];
        let avisoPos = null;
        try {
            custos = await posNota({
                resultado, notaId: p.notaId, numero: p.numero, acao: 'CORRECAO_REFERENCIAS_COMPRAS',
                detalhes: { nota: p.numero, arquivoAntes: path.basename(arq), itens: resumoPlano(p).itens, custosPreservados: resultado.custosPreservados }
            });
        } catch (err) {
            avisoPos = `Nota gravada, mas o recálculo de custo/auditoria falhou: ${err.message}`;
            console.error(`[correcao-referencias] pós-processamento da NF ${p.numero} (correção já efetivada):`, err.message);
        }
        aplicadas.push({ nota: p.numero, ok: true, arquivoAntes: path.basename(arq), estornadas: resultado.estornadas, avisos: resultado.avisos, custos, custosPreservados: resultado.custosPreservados, ...(avisoPos ? { avisoPos } : {}) });
    }
    return { ...rel, aplicado: aplicadas.every((a) => a.ok), aplicadas };
}

// ─────────────────────────── REVERTER NOTAS ───────────────────────────
/**
 * Reverte TODAS as notas que têm retrato "antes" ainda não revertido (tudo-ou-nada: notas como a 729600 e a 733424 são
 * compartilhadas por mais de um grupo — reverter só um grupo desfaria a outra metade e devolveria custo defasado).
 * O custo de cada alvo volta ao valor do retrato MAIS ANTIGO que o contém (o estado original), aplicado uma única vez no fim.
 */
async function reverterNotas({ dry, usuarioId }) {
    // retratos "antes" ainda não revertidos, do mais antigo para o mais novo
    const retratos = listarAntes(DIR_NOTAS).map((arq) => ({ arq, j: JSON.parse(fs.readFileSync(arq, 'utf8')) }))
        .sort((a, b) => (a.j.geradoEm < b.j.geradoEm ? -1 : a.j.geradoEm > b.j.geradoEm ? 1 : 0));
    // ledger de cada nota: o do retrato mais antigo dela (estado original, antes de qualquer correção desta ferramenta)
    const porNota = new Map();
    for (const r of retratos) if (!porNota.has(r.j.nota.id)) porNota.set(r.j.nota.id, r);
    // custo original de cada alvo: o do retrato mais antigo que o contém
    const custoOriginal = new Map();
    for (const { j } of retratos) {
        for (const x of j.alvosAntes.produtos || []) if (!custoOriginal.has(`PROD:${x.id}`)) custoOriginal.set(`PROD:${x.id}`, x.custoManual);
        for (const x of j.alvosAntes.insumos || []) if (!custoOriginal.has(`PCP:${x.id}`)) custoOriginal.set(`PCP:${x.id}`, x.custoUnitario);
    }
    // reverte na ordem inversa da execução (mais recente primeiro)
    const alvos = [...porNota.values()].sort((a, b) => (b.j.geradoEm > a.j.geradoEm ? 1 : -1));

    const rel = { reverter: true, notasComRetrato: alvos.length, notas: [], abortos: [] };
    const movimentos = [];
    for (const { j } of alvos) {
        movimentos.push({
            antes: (await prisma.notaEntradaEstoqueMov.findMany({ where: { notaEntradaId: j.nota.id, estornado: false } }))
                .map((l) => ({ destino: l.destino, id: l.destino === 'PROD' ? l.produtoId : l.itemPcpId, quantidade: num(l.quantidade) })),
            depois: j.ledger.map((l) => ({ destino: l.destino, id: l.destino === 'PROD' ? l.produtoId : l.itemPcpId, quantidade: num(l.quantidade) }))
        });
    }
    const chaves = new Set();
    for (const m of movimentos) for (const x of [...m.antes, ...m.depois]) chaves.add(chaveAlvo(x.destino, x.id));
    const { saldos, info } = await saldosDosAlvos(prisma, [...chaves]);
    const { saldoFinal, delta } = simularSaldos(saldos, movimentos);
    for (const k of chaves) {
        if (num(delta.get(k)) < -TOL && num(saldoFinal.get(k)) < -TOL) rel.abortos.push(`Reverter deixaria "${info.get(k)?.nome}" negativo (${saldos.get(k)} → ${saldoFinal.get(k)}).`);
    }
    rel.saldos = [...chaves].map((k) => ({ alvo: k, nome: info.get(k)?.nome, antes: saldos.get(k), depois: saldoFinal.get(k) }));
    for (const { j } of alvos) rel.notas.push({ nota: j.nota.numero, grupos: j.grupos, itens: j.plano.itens.map((i) => ({ item: i.item, voltaPara: i.de })) });
    rel.custosQueVoltam = custoOriginal.size;
    if (dry) return { ...rel, observacao: 'dry-run: nada foi gravado.' };
    if (rel.abortos.length) return { ...rel, aplicado: false, observacao: 'ABORTADO — nada foi gravado.' };

    const aplicadas = [];
    for (const { arq, j } of alvos) {
        // 1) transação
        let resultado;
        try {
            const atualC = await carregarNota(prisma, j.nota.id);
            resultado = await reaplicarNotaNaTransacao({
                notaId: j.nota.id,
                assinaturaEsperada: assinaturaLedger(atualC.ledger),
                itensResolvidosDe: (c) => {
                    const porItem = new Map(c.nota.itens.map((i) => [i.id, i]));
                    return j.ledger.map((l) => {
                        const item = porItem.get(l.notaEntradaItemId);
                        const qtd = num(l.quantidade);
                        return {
                            notaEntradaItemId: l.notaEntradaItemId, destino: l.destino, produtoId: l.produtoId || null, itemPcpId: l.itemPcpId || null,
                            quantidadeConvertida: qtd,
                            custoUnitarioConvertido: qtd > 0 ? round(num(item.valorTotal) / qtd, 6) : null,
                            itemNota: item, fator: num(item.quantidade) > 0 ? round(qtd / num(item.quantidade), 4) : 1
                        };
                    });
                },
                criadoPorId: usuarioId || null,
                semRecalculo: true
            });
        } catch (err) {
            aplicadas.push({ nota: j.nota.numero, ok: false, erro: err.message });
            break;
        }
        // 2) nota já voltou: marca o retrato como revertido ANTES de qualquer pós-processamento (evita reversão em dobro)
        try { marcarRevertido(arq); } catch (e) { console.error('[correcao-referencias] marcar retrato revertido:', e.message); }
        // 3) auditoria, fora da transação
        let avisoPos = null;
        try {
            await posNota({ resultado, notaId: j.nota.id, numero: j.nota.numero, acao: 'REVERTER_CORRECAO_REFERENCIAS_COMPRAS', detalhes: { nota: j.nota.numero, restauradoDe: path.basename(arq) } });
        } catch (err) { avisoPos = err.message; console.error(`[correcao-referencias] pós-reversão da NF ${j.nota.numero}:`, err.message); }
        aplicadas.push({ nota: j.nota.numero, ok: true, ...(avisoPos ? { avisoPos } : {}) });
    }
    const tudoOk = aplicadas.length === alvos.length && aplicadas.every((a) => a.ok);
    // custo de cada alvo volta ao valor ORIGINAL (uma vez, só se todas as notas voltaram)
    if (tudoOk) {
        try {
            await prisma.$transaction(async (tx) => {
                for (const [k, custo] of custoOriginal) {
                    const id = k.slice(k.indexOf(':') + 1);
                    if (k.startsWith('PROD:')) await tx.produto.update({ where: { id }, data: { custoManual: custo } });
                    else await tx.itemPcp.update({ where: { id }, data: { custoUnitario: custo } });
                }
            }, TX_OPTS);
            rel.custosRestaurados = custoOriginal.size;
        } catch (err) {
            rel.erroCustos = `Notas revertidas, mas os custos originais NÃO foram devolvidos: ${err.message}`;
            return { ...rel, aplicado: false, aplicadas };
        }
    }
    return { ...rel, aplicado: tudoOk, aplicadas };
}

// ─────────────────────────── PASSOS AUXILIARES ───────────────────────────
function lerUltimoAntes(prefixo) {
    const arqs = listarAntes(DIR_PASSOS, prefixo);
    return arqs.length ? { arq: arqs[arqs.length - 1], j: JSON.parse(fs.readFileSync(arqs[arqs.length - 1], 'utf8')) } : null;
}

async function passoUnidadeGordura({ dry, reverter, mapa, runId }) {
    const g = mapa.produtos.GORDURA;
    if (reverter) {
        const ult = lerUltimoAntes('unidade-gordura_');
        if (!ult) return { observacao: 'Sem retrato "antes" desta etapa — nada a reverter.' };
        const atual = await prisma.produto.findUnique({ where: { id: g.id }, select: { unidade: true } });
        if (!dry) { await prisma.produto.update({ where: { id: g.id }, data: { unidade: ult.j.unidadeAntes } }); marcarRevertido(ult.arq); }
        return { de: atual.unidade, para: ult.j.unidadeAntes, aplicado: !dry };
    }
    const atual = g.unidade;
    if (String(atual).toUpperCase() === 'KG') return { jaFeito: true, unidade: atual };
    if (String(atual).toLowerCase() !== 'bld') return { abortado: true, observacao: `Unidade atual da gordura é "${atual}" (esperado "bld"). Confirme antes.` };
    if (dry) return { aplicaria: `Produto ${g.nome}: unidade ${atual} → KG` };
    gravarJson(DIR_PASSOS, `unidade-gordura_${runId}.json`, { versao: 1, runId, produtoId: g.id, unidadeAntes: atual });
    await prisma.produto.update({ where: { id: g.id }, data: { unidade: 'KG' } });
    return { de: atual, para: 'KG', aplicado: true };
}

async function passoVinculos({ dry, reverter, mapa, regras, runId, grupos }) {
    if (reverter) {
        const ult = lerUltimoAntes('vinculos_');
        if (!ult) return { observacao: 'Sem retrato "antes" desta etapa — nada a reverter.' };
        if (!dry) {
            await prisma.$transaction(async (tx) => {
                for (const v of ult.j.vinculos) {
                    await tx.fornecedorProdutoVinculo.update({ where: { id: v.id }, data: { produtoId: v.produtoId, itemPcpId: v.itemPcpId, fatorConversao: v.fatorConversao } });
                }
            }, TX_OPTS);
            marcarRevertido(ult.arq);
        }
        return { restaura: ult.j.vinculos.length, aplicado: !dry };
    }
    const lista = [];
    const foraDoPlano = [];
    for (const r of regras.filter((x) => grupos.includes(x.grupo))) {
        const where = r.mesmoProduto
            ? { produtoId: r.destinoProdutoId }
            : (r.origemTipo === 'PROD' ? { produtoId: r.origemId } : { itemPcpId: r.origemId });
        const vs = await prisma.fornecedorProdutoVinculo.findMany({ where });
        for (const v of vs) {
            if (!vinculoDoPlano(v)) {
                foraDoPlano.push({ id: v.id, fornecedorCnpj: v.fornecedorCnpj, codigo: v.codigoFornecedor, descricao: v.descricaoFornecedor, aponta: r.origemNome, grupo: r.grupo, fator: num(v.fatorConversao), acao: 'NÃO tocado — fora dos 8 vínculos do plano; decidir à mão' });
                continue;
            }
            const fatorNovo = r.fator === 'manter' ? num(v.fatorConversao) : r.fator;
            const igual = v.produtoId === r.destinoProdutoId && v.itemPcpId == null && Math.abs(num(v.fatorConversao) - fatorNovo) < 0.00005;
            lista.push({
                id: v.id, fornecedorCnpj: v.fornecedorCnpj, codigo: v.codigoFornecedor, descricao: v.descricaoFornecedor, grupo: r.grupo,
                de: { produtoId: v.produtoId, itemPcpId: v.itemPcpId, fator: num(v.fatorConversao) },
                para: { produtoId: r.destinoProdutoId, destino: r.destinoNome, fator: fatorNovo }, jaFeito: igual,
                _antes: { id: v.id, produtoId: v.produtoId, itemPcpId: v.itemPcpId, fatorConversao: v.fatorConversao }
            });
        }
    }
    const aMudar = lista.filter((x) => !x.jaFeito);
    const vista = lista.map(({ _antes, ...resto }) => resto);
    if (dry) return { total: lista.length, aMudar: aMudar.length, vinculos: vista, foraDoPlano };
    if (aMudar.length === 0) return { total: lista.length, aMudar: 0, jaFeito: true, vinculos: vista, foraDoPlano };
    gravarJson(DIR_PASSOS, `vinculos_${runId}.json`, { versao: 1, runId, vinculos: aMudar.map((x) => x._antes) });
    await prisma.$transaction(async (tx) => {
        for (const x of aMudar) {
            await tx.fornecedorProdutoVinculo.update({ where: { id: x.id }, data: { produtoId: x.para.produtoId, itemPcpId: null, fatorConversao: x.para.fator } });
        }
    }, TX_OPTS);
    return { total: lista.length, aMudar: aMudar.length, aplicado: true, vinculos: vista, foraDoPlano };
}

async function passoUnidadeItemPcp({ dry, reverter, mapa, runId }) {
    if (reverter) {
        const ult = lerUltimoAntes('unidade-itempcp_');
        if (!ult) return { observacao: 'Sem retrato "antes" desta etapa — nada a reverter.' };
        if (!dry) {
            await prisma.$transaction(async (tx) => { for (const i of ult.j.itens) await tx.itemPcp.update({ where: { id: i.id }, data: { unidade: i.unidade } }); }, TX_OPTS);
            marcarRevertido(ult.arq);
        }
        return { restaura: ult.j.itens.length, aplicado: !dry };
    }
    const itens = Object.entries(mapa.espelhos).map(([chave, i]) => ({ chave, id: i.id, codigo: i.codigo, nome: i.nome, de: i.unidade, para: 'KG' }));
    const aMudar = itens.filter((i) => String(i.de).toUpperCase() !== 'KG');
    if (dry) return { aMudar: aMudar.length, itens };
    if (aMudar.length === 0) return { aMudar: 0, jaFeito: true, itens };
    gravarJson(DIR_PASSOS, `unidade-itempcp_${runId}.json`, { versao: 1, runId, itens: aMudar.map((i) => ({ id: i.id, unidade: i.de })) });
    await prisma.$transaction(async (tx) => { for (const i of aMudar) await tx.itemPcp.update({ where: { id: i.id }, data: { unidade: 'KG' } }); }, TX_OPTS);
    return { aMudar: aMudar.length, aplicado: true, itens };
}

async function passoEspelhoCusto({ dry, reverter, mapa, runId }) {
    if (reverter) {
        const ult = lerUltimoAntes('espelho-custo_');
        if (!ult) return { observacao: 'Sem retrato "antes" desta etapa — nada a reverter.' };
        if (!dry) {
            await prisma.$transaction(async (tx) => { for (const i of ult.j.itens) await tx.itemPcp.update({ where: { id: i.id }, data: { custoUnitario: i.custoUnitario } }); }, TX_OPTS);
            marcarRevertido(ult.arq);
        }
        return { restaura: ult.j.itens.length, aplicado: !dry };
    }
    const itens = [];
    for (const [chave, i] of Object.entries(mapa.espelhos)) {
        const p = await prisma.produto.findUnique({ where: { id: i.produtoId }, select: { custoManual: true } });
        const novo = p?.custoManual != null ? round(num(p.custoManual), 4) : null;
        const atual = await prisma.itemPcp.findUnique({ where: { id: i.id }, select: { custoUnitario: true } });
        const antes = atual.custoUnitario != null ? num(atual.custoUnitario) : null;
        itens.push({ chave, id: i.id, nome: i.nome, de: antes, para: novo, jaFeito: novo == null || (antes != null && Math.abs(antes - novo) < 0.00005) });
    }
    const aMudar = itens.filter((x) => !x.jaFeito);
    if (dry) return { aMudar: aMudar.length, itens, observacao: 'O valor copiado é o custo do PRODUTO no momento da execução (rode depois das notas).' };
    if (aMudar.length === 0) return { aMudar: 0, jaFeito: true, itens };
    gravarJson(DIR_PASSOS, `espelho-custo_${runId}.json`, { versao: 1, runId, itens: aMudar.map((x) => ({ id: x.id, custoUnitario: x.de })) });
    await prisma.$transaction(async (tx) => { for (const x of aMudar) await tx.itemPcp.update({ where: { id: x.id }, data: { custoUnitario: x.para } }); }, TX_OPTS);
    return { aMudar: aMudar.length, aplicado: true, itens };
}

/** Origens que serão aposentadas (produtos de origem; gordura NÃO — é o mesmo produto do destino). */
function origensAposentadas(mapa, regras) {
    const vistos = new Set();
    const lista = [];
    for (const r of regras) {
        if (r.mesmoProduto || vistos.has(`${r.origemTipo}:${r.origemId}`)) continue;
        vistos.add(`${r.origemTipo}:${r.origemId}`);
        lista.push(r);
    }
    return lista;
}

async function pendenciasOrigem(r) {
    const whereC = r.origemTipo === 'PROD' ? { produtoId: r.origemId } : { itemPcpId: r.origemId };
    const [compras, ledger] = await Promise.all([
        prisma.compraItem.count({ where: { ...whereC, estornado: false } }),
        prisma.notaEntradaEstoqueMov.findMany({ where: { ...whereC, estornado: false }, select: { quantidade: true } })
    ]);
    return { compras, ledger: ledger.length, ledgerQtd: ledger.reduce((s, l) => s + num(l.quantidade), 0) };
}

async function passoZerarResiduos({ dry, reverter, mapa, regras, runId, usuarioId }) {
    const destinoDe = (r) => r.destinoNome;
    if (reverter) {
        const ult = lerUltimoAntes('zerar-residuos_');
        if (!ult) return { observacao: 'Sem retrato "antes" desta etapa — nada a reverter.' };
        if (!dry) {
            for (const x of ult.j.itens) {
                await prisma.$transaction(async (tx) => {
                    const atual = await tx.produto.findUnique({ where: { id: x.produtoId }, select: { estoqueTotal: true } });
                    const antes = num(atual.estoqueTotal);
                    const alvo = num(x.saldoAntes);
                    const delta = alvo - antes;
                    if (Math.abs(delta) < TOL) return;
                    await tx.produto.update({ where: { id: x.produtoId }, data: { estoqueTotal: alvo, estoqueDisponivel: alvo } });
                    await tx.movimentacaoEstoque.create({
                        data: {
                            produtoId: x.produtoId, vendedorId: usuarioId || null, tipo: delta > 0 ? 'ENTRADA' : 'SAIDA', quantidade: Math.abs(delta), motivo: 'INVENTARIO',
                            observacao: inventario.observacaoInventario(`${INVENTARIO_ID}-reversao`, alvo, 'Reversão da correção de referências de compras'),
                            estoqueAntes: antes, estoqueDepois: alvo, sincCA: false, erroCA: null
                        }
                    });
                    await require('./estoqueService').recalcularEstoqueProduto(x.produtoId, tx);
                }, TX_OPTS);
            }
            marcarRevertido(ult.arq);
        }
        return { restaura: ult.j.itens.length, aplicado: !dry };
    }
    const itens = [];
    const abortos = [];
    for (const r of origensAposentadas(mapa, regras)) {
        if (r.origemTipo === 'PCP') {
            const i = await prisma.itemPcp.findUnique({ where: { id: r.origemId }, select: { estoqueAtual: true, nome: true } });
            const pend = await pendenciasOrigem(r);
            const previsto = r3(num(i.estoqueAtual) - pend.ledgerQtd);
            itens.push({ origem: r.origemNome, tipo: 'PCP', saldo: num(i.estoqueAtual), pendenteNotas: pend.compras + pend.ledger > 0, saldoAposNotas: previsto, observacao: 'insumo PCP: o saldo vai a 0 pelas notas (não é zerado aqui)' });
            if (pend.compras + pend.ledger === 0 && Math.abs(num(i.estoqueAtual)) > TOL) abortos.push(`${r.origemNome}: saldo ${i.estoqueAtual} sem entradas ativas — conferir à mão.`);
            continue;
        }
        const p = await prisma.produto.findUnique({ where: { id: r.origemId }, select: { id: true, nome: true, estoqueTotal: true } });
        const pend = await pendenciasOrigem(r);
        const saldo = num(p.estoqueTotal);
        itens.push({
            produtoId: p.id, origem: p.nome, destino: destinoDe(r), saldo, pendenteNotas: pend.compras + pend.ledger > 0,
            residuoPrevistoAposNotas: r3(saldo - pend.ledgerQtd), jaFeito: pend.compras + pend.ledger === 0 && Math.abs(saldo) < TOL
        });
    }
    const aZerar = itens.filter((i) => i.produtoId && !i.pendenteNotas && !i.jaFeito);
    const pendentes = itens.filter((i) => i.pendenteNotas);
    if (dry) return { abortos, aZerar: aZerar.length, pendentesDasNotas: pendentes.length, itens };
    if (abortos.length) return { abortos, aplicado: false, itens };
    if (pendentes.length) return { aplicado: false, observacao: `Há ${pendentes.length} origem(ns) com compras ativas — rode as notas antes.`, itens };
    if (aZerar.length === 0) return { aZerar: 0, jaFeito: true, itens };
    // Marcador POR EXECUÇÃO: um marcador fixo bloqueava o zerar-residuos na reaplicação depois de um reverter (D1 do QA).
    // A idempotência entre execuções é pelo ESTADO (saldo ≠ 0 e sem entradas ativas), não por marcador.
    const idInventario = `${INVENTARIO_ID}-${runId}`;
    const nomeArq = `zerar-residuos_${runId}.json`;
    const arq = gravarJson(DIR_PASSOS, nomeArq, { versao: 1, runId, itens: aZerar.map((x) => ({ produtoId: x.produtoId, nome: x.origem, saldoAntes: x.saldo })) });
    const feitos = [];
    const zerados = [];
    for (const x of aZerar) {
        const destino = itens.find((i) => i.produtoId === x.produtoId).destino;
        const ja = await prisma.movimentacaoEstoque.findFirst({ where: { produtoId: x.produtoId, motivo: 'INVENTARIO', observacao: { contains: `[inv:${idInventario}]` } }, select: { id: true } });
        if (ja) { feitos.push({ origem: x.origem, pulado: 'já lançado nesta execução' }); continue; }
        const zerou = await prisma.$transaction(async (tx) => {
            const atual = await tx.produto.findUnique({ where: { id: x.produtoId }, select: { estoqueTotal: true } });
            const antes = num(atual.estoqueTotal);
            if (Math.abs(antes) < TOL) return false;
            await tx.produto.update({ where: { id: x.produtoId }, data: { estoqueTotal: 0, estoqueDisponivel: 0 } });
            await tx.movimentacaoEstoque.create({
                data: {
                    produtoId: x.produtoId, vendedorId: usuarioId || null, tipo: antes > 0 ? 'SAIDA' : 'ENTRADA', quantidade: Math.abs(antes), motivo: 'INVENTARIO',
                    observacao: inventario.observacaoInventario(idInventario, 0, `Aposentado: referência trocada para ${destino}`),
                    estoqueAntes: antes, estoqueDepois: 0, sincCA: false, erroCA: null
                }
            });
            await require('./estoqueService').recalcularEstoqueProduto(x.produtoId, tx);
            return true;
        }, TX_OPTS);
        if (zerou) { feitos.push({ origem: x.origem, zerado: x.saldo }); zerados.push(x); }
        else feitos.push({ origem: x.origem, pulado: 'saldo já era zero' });
    }
    // O retrato guarda só o que de fato foi zerado (o reverter nunca mexe em produto que esta execução não tocou).
    if (zerados.length === 0) { try { fs.unlinkSync(arq); } catch { /* nada a limpar */ } }
    else if (zerados.length < aZerar.length) gravarJson(DIR_PASSOS, nomeArq, { versao: 1, runId, itens: zerados.map((x) => ({ produtoId: x.produtoId, nome: x.origem, saldoAntes: x.saldo })) });
    return { aZerar: aZerar.length, zerados: zerados.length, aplicado: zerados.length > 0, ...(zerados.length === 0 ? { observacao: 'Nada foi zerado: todos os itens foram pulados.' } : {}), feitos, itens };
}

async function passoInativarOrigens({ dry, reverter, mapa, regras, runId }) {
    if (reverter) {
        const ult = lerUltimoAntes('inativar-origens_');
        if (!ult) return { observacao: 'Sem retrato "antes" desta etapa — nada a reverter.' };
        if (!dry) {
            await prisma.$transaction(async (tx) => {
                for (const i of ult.j.produtos) await tx.produto.update({ where: { id: i }, data: { ativo: true } });
                for (const i of ult.j.itensPcp) await tx.itemPcp.update({ where: { id: i }, data: { ativo: true } });
            }, TX_OPTS);
            marcarRevertido(ult.arq);
        }
        return { reativa: ult.j.produtos.length + ult.j.itensPcp.length, aplicado: !dry };
    }
    const itens = [];
    for (const r of origensAposentadas(mapa, regras)) {
        const pend = await pendenciasOrigem(r);
        let ativo; let saldo; let extra = [];
        if (r.origemTipo === 'PROD') {
            const p = await prisma.produto.findUnique({ where: { id: r.origemId }, select: { ativo: true, estoqueTotal: true } });
            ativo = p.ativo; saldo = num(p.estoqueTotal);
            const ped = await prisma.pedidoItem.count({ where: { produtoId: r.origemId } });
            if (ped > 0) extra.push(`${ped} item(ns) de pedido usam este produto`);
        } else {
            const i = await prisma.itemPcp.findUnique({ where: { id: r.origemId }, select: { ativo: true, estoqueAtual: true } });
            ativo = i.ativo; saldo = num(i.estoqueAtual);
            const [rec, rit] = await Promise.all([
                prisma.receita.count({ where: { itemPcpId: r.origemId } }),
                prisma.receitaItem.count({ where: { itemPcpId: r.origemId } })
            ]);
            if (rec + rit > 0) extra.push('usado em receita');
        }
        const bloqueios = [...extra];
        if (pend.compras + pend.ledger > 0) bloqueios.push('ainda tem compras/entradas ativas');
        if (Math.abs(saldo) > TOL) bloqueios.push(`saldo ${saldo} (precisa ser 0)`);
        itens.push({ tipo: r.origemTipo, id: r.origemId, nome: r.origemNome, ativo, saldo, jaFeito: ativo === false, bloqueios });
    }
    const aMudar = itens.filter((i) => !i.jaFeito && i.bloqueios.length === 0);
    const bloqueados = itens.filter((i) => !i.jaFeito && i.bloqueios.length > 0);
    if (dry) return { aMudar: aMudar.length, bloqueados: bloqueados.length, itens };
    if (bloqueados.length) return { aplicado: false, observacao: 'Há origem(ns) com pendência — nada foi inativado.', itens };
    if (aMudar.length === 0) return { aMudar: 0, jaFeito: true, itens };
    gravarJson(DIR_PASSOS, `inativar-origens_${runId}.json`, { versao: 1, runId, produtos: aMudar.filter((i) => i.tipo === 'PROD').map((i) => i.id), itensPcp: aMudar.filter((i) => i.tipo === 'PCP').map((i) => i.id) });
    await prisma.$transaction(async (tx) => {
        for (const i of aMudar) {
            if (i.tipo === 'PROD') await tx.produto.update({ where: { id: i.id }, data: { ativo: false } });
            else await tx.itemPcp.update({ where: { id: i.id }, data: { ativo: false } });
        }
    }, TX_OPTS);
    return { aMudar: aMudar.length, aplicado: true, itens };
}

// ─────────────────────────── RECATEGORIZAÇÃO ───────────────────────────
function lerListaRecat() { return JSON.parse(fs.readFileSync(ARQ_RECAT, 'utf8')).itens; }

/** Função PURA: decide o que fazer com cada item da lista dado os produtos de mesmo nome encontrados. */
function classificarRecat(lista, produtosPorNome) {
    const r = { aplicar: [], jaFeito: [], pulados: [] };
    for (const it of lista) {
        const achados = produtosPorNome.get(it.nome) || [];
        if (achados.length === 0) { r.pulados.push({ nome: it.nome, motivo: 'produto não encontrado (nome exato)' }); continue; }
        if (achados.length > 1) { r.pulados.push({ nome: it.nome, motivo: `${achados.length} produtos com o mesmo nome` }); continue; }
        const p = achados[0];
        if (p.categoria === it.para) { r.jaFeito.push({ nome: it.nome, categoria: p.categoria }); continue; }
        if (p.categoria !== it.de) { r.pulados.push({ nome: it.nome, motivo: `categoria atual "${p.categoria}" ≠ esperada "${it.de}" (alguém mexeu)` }); continue; }
        r.aplicar.push({ id: p.id, nome: it.nome, de: it.de, para: it.para });
    }
    return r;
}

async function passoRecategorizar({ dry, reverter, runId }) {
    const categoriaEstoqueService = require('./categoriaEstoqueService');
    if (reverter) {
        const ult = lerUltimoAntes('recategorizar_');
        if (!ult) return { observacao: 'Sem retrato "antes" desta etapa — nada a reverter.' };
        if (!dry) {
            await prisma.$transaction(async (tx) => {
                for (const x of ult.j.itens) await tx.produto.updateMany({ where: { id: x.id, categoria: x.para }, data: { categoria: x.de } });
            }, { timeout: 20000, maxWait: 10000 });
            categoriaEstoqueService.invalidarCacheFlags();
            marcarRevertido(ult.arq);
        }
        return { restaura: ult.j.itens.length, aplicado: !dry };
    }
    const lista = lerListaRecat();
    const nomes = lista.map((i) => i.nome);
    const prods = await prisma.produto.findMany({ where: { nome: { in: nomes } }, select: { id: true, nome: true, categoria: true } });
    const por = new Map();
    for (const p of prods) { if (!por.has(p.nome)) por.set(p.nome, []); por.get(p.nome).push(p); }
    const cls = classificarRecat(lista, por);
    const transicoes = {};
    for (const a of cls.aplicar) { const k = `${a.de} → ${a.para}`; transicoes[k] = (transicoes[k] || 0) + 1; }
    const rel = { totalNaLista: lista.length, aAplicar: cls.aplicar.length, jaFeito: cls.jaFeito.length, pulados: cls.pulados, transicoes };
    if (dry) return rel;
    if (cls.aplicar.length === 0) return { ...rel, observacao: 'Nada a fazer.' };

    // retrato de segurança: estoque e custo de TODOS os produtos tocados (a recategorização não pode mexer neles)
    const ids = cls.aplicar.map((a) => a.id);
    const antesEC = await prisma.produto.findMany({ where: { id: { in: ids } }, select: { id: true, estoqueTotal: true, custoManual: true }, orderBy: { id: 'asc' } });
    gravarJson(DIR_PASSOS, `recategorizar_${runId}.json`, { versao: 1, runId, itens: cls.aplicar });
    const canon = new Map();
    for (const p of cls.aplicar) if (!canon.has(p.para)) canon.set(p.para, (await categoriaEstoqueService.canonizarNome(p.para)) || p.para);
    let gravados = 0;
    for (let i = 0; i < cls.aplicar.length; i += 40) {
        const lote = cls.aplicar.slice(i, i + 40);
        await prisma.$transaction(async (tx) => {
            for (const p of lote) {
                const r = await tx.produto.updateMany({ where: { id: p.id, categoria: p.de }, data: { categoria: canon.get(p.para) } });
                gravados += r.count;
            }
        }, TX_OPTS);
    }
    categoriaEstoqueService.invalidarCacheFlags();
    const depoisEC = await prisma.produto.findMany({ where: { id: { in: ids } }, select: { id: true, estoqueTotal: true, custoManual: true }, orderBy: { id: 'asc' } });
    const intocados = JSON.stringify(antesEC) === JSON.stringify(depoisEC);
    try {
        await prisma.auditLog.create({
            data: { acao: 'RECATEGORIZAR_PRODUTOS_COMPRAS', entidade: 'Produto', entidadeId: 'lote', detalhes: JSON.stringify({ runId, transicoes, produtos: cls.aplicar.map((a) => a.nome) }).slice(0, 8000), usuarioId: '-', usuarioNome: 'admin-exec (correção de referências de compras)' }
        });
    } catch (e) { console.error('[correcao-referencias] auditoria da recategorização (já efetivada):', e.message); }
    return { ...rel, aplicado: true, gravados, estoqueECustoIntocados: intocados };
}

// ─────────────────────────── BASELINE ───────────────────────────
async function md5Tabela(sql) {
    const r = await prisma.$queryRawUnsafe(sql);
    return r[0];
}

async function baseline({ comReceitas = true, salvar = true } = {}) {
    const mapa = await resolverMapa();
    const out = { geradoEm: new Date().toISOString(), erros: mapa.erros };
    const alvos = [];
    const addProd = async (chave, p) => {
        const [c, l] = await Promise.all([
            prisma.compraItem.aggregate({ where: { produtoId: p.id, estornado: false }, _count: true, _sum: { valorTotal: true, quantidade: true } }),
            prisma.notaEntradaEstoqueMov.aggregate({ where: { produtoId: p.id, estornado: false }, _count: true, _sum: { quantidade: true } })
        ]);
        const f = await prisma.produto.findUnique({ where: { id: p.id }, select: { estoqueTotal: true, custoManual: true, unidade: true, ativo: true, categoria: true } });
        alvos.push({ chave, tipo: 'PROD', id: p.id, codigo: p.codigo, nome: p.nome, unidade: f.unidade, ativo: f.ativo, categoria: f.categoria, estoque: num(f.estoqueTotal), custo: f.custoManual != null ? num(f.custoManual) : null, comprasAtivas: c._count, comprasValor: num(c._sum.valorTotal), comprasQtd: num(c._sum.quantidade), ledgerAtivo: l._count, ledgerQtd: num(l._sum.quantidade) });
    };
    const addPcp = async (chave, i) => {
        const [c, l] = await Promise.all([
            prisma.compraItem.aggregate({ where: { itemPcpId: i.id, estornado: false }, _count: true, _sum: { valorTotal: true, quantidade: true } }),
            prisma.notaEntradaEstoqueMov.aggregate({ where: { itemPcpId: i.id, estornado: false }, _count: true, _sum: { quantidade: true } })
        ]);
        const f = await prisma.itemPcp.findUnique({ where: { id: i.id }, select: { estoqueAtual: true, custoUnitario: true, unidade: true, ativo: true } });
        alvos.push({ chave, tipo: 'PCP', id: i.id, codigo: i.codigo, nome: i.nome, unidade: f.unidade, ativo: f.ativo, estoque: num(f.estoqueAtual), custo: f.custoUnitario != null ? num(f.custoUnitario) : null, comprasAtivas: c._count, comprasValor: num(c._sum.valorTotal), comprasQtd: num(c._sum.quantidade), ledgerAtivo: l._count, ledgerQtd: num(l._sum.quantidade) });
    };
    for (const [k, p] of Object.entries(mapa.produtos)) await addProd(k, p);
    if (mapa.faritalia) await addPcp('FARITALIA(MP-022)', mapa.faritalia);
    for (const [k, i] of Object.entries(mapa.espelhos)) await addPcp(`ESPELHO_${k}`, i);
    out.alvos = alvos;

    const ids = await prisma.$queryRawUnsafe(`
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE custo_snapshot_estimado = false)::int AS reais,
               count(*) FILTER (WHERE custo_snapshot_estimado = true)::int AS estimados,
               md5(coalesce(string_agg(id || '|' || coalesce(custo_unitario_snapshot::text,'') || '|' || custo_snapshot_estimado::text || '|' || coalesce(custo_snapshot_em::text,''), ';' ORDER BY id), '')) AS md5
        FROM pedido_itens WHERE custo_unitario_snapshot IS NOT NULL`);
    out.snapshots = ids[0];
    const tabelas = ['contas_pagar', 'parcelas_pagar', 'pagamentos_parcela_pagar', 'contas_pagar_rateio', 'nota_entrada_parcelas', 'notas_entrada', 'notas_entrada_itens'];
    out.checksums = {};
    for (const t of tabelas) {
        const r = await md5Tabela(`SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text, ';' ORDER BY x.id), '')) AS md5 FROM ${t} x`);
        out.checksums[t] = r;
    }
    out.checksums.ordens_producao = (await md5Tabela('SELECT count(*)::int AS n FROM ordens_producao')).n;
    out.produtosEstoqueCusto = await md5Tabela(`SELECT count(*)::int AS n, md5(coalesce(string_agg(id || '|' || estoque_total::text || '|' || coalesce(custo_manual::text,''), ';' ORDER BY id), '')) AS md5 FROM produtos`);
    out.movimentacoesEstoque = (await md5Tabela('SELECT count(*)::int AS n FROM movimentacoes_estoque')).n;
    out.categoriasAtivas = await prisma.$queryRawUnsafe(`SELECT coalesce(categoria,'(sem)') AS categoria, count(*)::int AS n FROM produtos WHERE ativo = true GROUP BY 1 ORDER BY 1`);

    if (comReceitas) {
        const pcpReceita = require('./pcpReceitaService');
        const espelhoIds = new Set(Object.values(mapa.espelhos).map((i) => i.id));
        const receitas = await prisma.receita.findMany({ where: { status: 'ativa' }, select: { id: true, nome: true, itemPcpId: true, itens: { select: { itemPcpId: true } } }, orderBy: { id: 'asc' } });
        out.receitas = [];
        for (const r of receitas) {
            try {
                const c = await pcpReceita.calcularCusto(r.id);
                out.receitas.push({ id: r.id, nome: r.nome, usaInsumoDireto: r.itens.some((x) => espelhoIds.has(x.itemPcpId)), custoPorUnidade: c.custoPorUnidade, custoTotal: c.custoTotal, temCustoFaltando: c.temCustoFaltando });
            } catch (e) { out.receitas.push({ id: r.id, nome: r.nome, erro: e.message }); }
        }
    }
    if (salvar) out.arquivo = path.basename(gravarJson(DIR_BASE, `baseline_${novoRunId()}.json`, out));
    return out;
}

// ─────────────────────────── ORQUESTRAÇÃO ───────────────────────────
const PASSOS = ['unidade-gordura', 'notas', 'vinculos', 'unidade-itempcp', 'espelho-custo', 'zerar-residuos', 'inativar-origens', 'recategorizar'];

/**
 * @param {object} p { passo: string|'todos', grupo: string|'todos', nota?: string, dry?: boolean (default true),
 *                     reverter?: boolean, usuarioId?: string }
 * Regras de segurança (todas devolvem 400 com a explicação):
 *  - modo real (dry=0) exige `passo` EXPLÍCITO e UM passo por vez — `passo=todos` só vale em dry=1 e no reverter;
 *  - `notas` em modo real exige `grupo` específico (ou `nota` + o grupo dela); `nota=` nunca vale com grupo=todos;
 *  - `reverter` é tudo-ou-nada (passo=todos & grupo=todos): notas compartilhadas por grupos (NF 729600/733424) e custos
 *    não suportam reversão parcial;
 *  - `unidade-gordura` só roda quando o grupo selecionado envolve a gordura.
 * NUNCA chama reestimar-snapshots.
 */
async function executar({ passo = null, grupo = null, nota = null, dry = true, reverter = false, usuarioId = null } = {}) {
    if (!dry && !passo) throw erro400(`Para gravar (dry=0) informe o passo (${PASSOS.join(', ')}). Execução é passo a passo.`);
    if (!dry && passo === 'todos' && !reverter) throw erro400(`passo=todos só vale em dry=1 (e no reverter). Para gravar, rode UM passo por vez (${PASSOS.join(', ')}) — dry=1 antes de cada dry=0.`);
    if (passo && passo !== 'todos' && !PASSOS.includes(passo)) throw erro400(`Passo desconhecido: ${passo}. Válidos: ${PASSOS.join(', ')}, todos.`);
    if (grupo && grupo !== 'todos' && !GRUPO_IDS.includes(grupo)) throw erro400(`Grupo desconhecido: ${grupo}. Válidos: ${GRUPO_IDS.join(', ')}, todos.`);
    if (reverter) {
        if ((passo && passo !== 'todos') || (grupo && grupo !== 'todos') || nota) {
            throw erro400('reverter só aceita tudo-ou-nada (passo=todos & grupo=todos, sem nota). Reverter por grupo/passo desfaria só metade das notas compartilhadas (NF 729600 e 733424) e devolveria custo defasado.');
        }
        if (!dry && (passo !== 'todos' || grupo !== 'todos')) throw erro400('Para reverter de verdade (dry=0) informe explicitamente passo=todos e grupo=todos.');
    } else {
        if (nota && (!grupo || grupo === 'todos')) throw erro400('nota= exige o grupo a que a nota pertence (ex.: grupo=gordura&nota=729600); grupo=todos não vale com nota.');
        if (!dry && (passo === 'notas') && !grupo) throw erro400(`Para gravar notas informe o grupo (${GRUPO_IDS.join(', ')}).`);
        if (!dry && (passo === 'notas') && grupo === 'todos') throw erro400(`Para gravar notas informe UM grupo por vez (${GRUPO_IDS.join(', ')}), na ordem do plano.`);
    }
    passo = passo || 'todos';
    grupo = grupo || 'todos';
    const mapa = await resolverMapa();
    if (mapa.erros.length) return { dry, abortado: true, erros: mapa.erros };
    if (usuarioId) {
        const v = await prisma.vendedor.findUnique({ where: { id: String(usuarioId) }, select: { id: true } });
        if (!v) throw erro400('usuarioId não existe.');
    }
    const grupos = grupo === 'todos' ? [...GRUPO_IDS] : [grupo];
    const runId = novoRunId();
    const ctx = { dry, reverter, mapa, regras: mapa.regras, grupos, runId, usuarioId, notaFiltro: nota };
    const lista = passo === 'todos' ? [...PASSOS] : [passo];
    // Reversão: ordem inversa, MAS a unidade da gordura volta ANTES das notas — as compras recriadas pela reversão
    // nascem com o rótulo da unidade do produto ('bld'), como eram originalmente.
    const ORDEM_REVERSAO = ['recategorizar', 'inativar-origens', 'zerar-residuos', 'espelho-custo', 'unidade-itempcp', 'vinculos', 'unidade-gordura', 'notas'];
    const ordem = reverter ? ORDEM_REVERSAO.filter((x) => lista.includes(x)) : lista;
    const out = { dry, reverter, runId, passo, grupo, passos: {} };

    for (const p of ordem) {
        if (p === 'notas') {
            if (reverter) {
                out.passos.notas = await passoNotas({ ...ctx, grupos: [...GRUPO_IDS] });
            } else {
                // ordem segura do plano: calabresa → gordura → leite → empanar → tipo1 (um grupo por vez; para ao primeiro problema)
                out.passos.notas = {};
                for (const g of grupos) {
                    const r = await passoNotas({ ...ctx, grupos: [g] });
                    out.passos.notas[g] = r;
                    if (!dry && (r.aplicado === false || (r.abortos && r.abortos.length))) { out.interrompido = `grupo ${g}`; break; }
                }
            }
        } else if (p === 'unidade-gordura') {
            if (!reverter && !grupos.includes('gordura')) out.passos[p] = { ignorado: true, observacao: 'Etapa só roda quando o grupo selecionado envolve a gordura.' };
            else out.passos[p] = await passoUnidadeGordura(ctx);
        }
        else if (p === 'vinculos') out.passos[p] = await passoVinculos(ctx);
        else if (p === 'unidade-itempcp') out.passos[p] = await passoUnidadeItemPcp(ctx);
        else if (p === 'espelho-custo') out.passos[p] = await passoEspelhoCusto(ctx);
        else if (p === 'zerar-residuos') out.passos[p] = await passoZerarResiduos(ctx);
        else if (p === 'inativar-origens') out.passos[p] = await passoInativarOrigens(ctx);
        else if (p === 'recategorizar') out.passos[p] = await passoRecategorizar(ctx);
        if (out.interrompido) break;
    }
    return out;
}

function erro400(msg) { const e = new Error(msg); e.status = 400; return e; }

module.exports = {
    PASSOS, GRUPO_IDS, GRUPOS, PRODUTOS,
    executar, baseline, resolverMapa,
    // puras (testáveis offline)
    planejarNota, simularSaldos, classificarAlvos, custoPrevisto, classificarRecat, assinaturaLedger
};
