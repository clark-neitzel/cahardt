/**
 * Ensaio COMPLETO da correção de referências de compras num banco LOCAL (cópia do dump de produção).
 *   DATABASE_URL=postgresql://.../hardt_correcao_teste node scripts/teste-correcao-referencias-banco.js
 * Sequência: baseline → dry → execução real por grupo (com pré-dry e conferência de cada grupo) → baseline final → critérios
 * de aceite (seção 6 do plano) → REVERTER tudo (compara com o baseline inicial) → executa de novo → idempotência.
 * Só roda em banco local (exigir-banco-local). Nada aqui toca produção.
 */
require('dotenv').config();
require('./exigir-banco-local')('ensaio da correção de referências de compras');
const fs = require('fs');
const path = require('path');
const prisma = require('../config/database');
const svc = require('../services/correcaoReferenciasComprasService');

const num = (v) => Number(v || 0);
const falhas = [];
const ok = (cond, msg) => { console.log(`${cond ? '  [OK]  ' : '  [FALHA]'} ${msg}`); if (!cond) falhas.push(msg); };
const secao = (t) => console.log(`\n==================== ${t} ====================`);
const near = (a, b, tol) => Math.abs(num(a) - num(b)) <= tol;

// Mapa INDEPENDENTE do serviço (conferência cruzada): código do fornecedor → destino e fator
const ESPERADO = {
    '9330': { destino: '0014371', fator: 25 }, '2085': { destino: '0014371', fator: 25 },
    '001070': { destino: '0014371', fator: 'ledger' }, '0015246': { destino: '0014371', fator: 'ledger' },
    '1604': { destino: '1269', fator: 1 }, '1605': { destino: '1269', fator: 1 },
    '07297': { destino: '94818', fator: 25 }, '8653': { destino: '219711', fator: 1 },
    '0014948': { destino: '0014948', fator: 14.5 }
};
const NOTAS26 = ['13450', '14100', '14368', '15048', '15536', '15648', '16125', '16682', '245206', '247128', '249779', '251866', '252383', '252938', '52728', '705664', '708001', '710576', '723520', '724626', '726402', '729600', '730245', '733424', '895308', '912370'];

async function fotoNotas() {
    const notas = await prisma.notaEntrada.findMany({ where: { numero: { in: NOTAS26 } }, include: { itens: true }, orderBy: { numero: 'asc' } });
    const out = {};
    for (const n of notas) {
        const ledger = await prisma.notaEntradaEstoqueMov.findMany({ where: { notaEntradaId: n.id, estornado: false }, include: { produto: { select: { codigo: true } } } });
        const compras = await prisma.compraItem.findMany({ where: { notaEntradaId: n.id, estornado: false }, include: { produto: { select: { codigo: true } } } });
        out[n.numero] = {
            id: n.id, status: n.status, ledger: ledger.map((l) => ({ item: l.notaEntradaItemId, cod: l.produto?.codigo || `PCP:${l.itemPcpId}`, qtd: num(l.quantidade), custo: l.custoUnitario != null ? num(l.custoUnitario) : null })),
            nCompras: compras.length, valorCompras: Math.round(compras.reduce((s, c) => s + num(c.valorTotal), 0) * 100) / 100,
            itens: n.itens.map((i) => ({ id: i.id, cod: i.codigoFornecedor, qtd: num(i.quantidade), valor: num(i.valorTotal) }))
        };
    }
    return out;
}

async function contagens() {
    const q = async (sql) => (await prisma.$queryRawUnsafe(sql))[0].n;
    return {
        mov_estoque: await q('select count(*)::int n from movimentacoes_estoque'),
        mov_pcp: await q('select count(*)::int n from movimentacoes_pcp'),
        ledger_total: await q('select count(*)::int n from nota_entrada_estoque_movs'),
        compras_total: await q('select count(*)::int n from compras_itens'),
        audit: await q('select count(*)::int n from audit_logs')
    };
}

const alvo = (b, chave) => b.alvos.find((a) => a.chave === chave);

async function vinculos8() {
    const cods = [['81829228000190', '9330'], ['81829228000190', '2085'], ['15132425000474', '001070'], ['02854839000384', '1604'], ['02854839000384', '1605'], ['02921322000107', '07297'], ['23179956000106', '8653'], ['83731927004116', '0014948']];
    const out = [];
    for (const [cnpj, cod] of cods) {
        const v = await prisma.fornecedorProdutoVinculo.findUnique({ where: { fornecedorCnpj_codigoFornecedor: { fornecedorCnpj: cnpj, codigoFornecedor: cod } }, include: { produto: { select: { codigo: true } } } });
        out.push({ cod, produto: v?.produto?.codigo || null, itemPcpId: v?.itemPcpId || null, fator: v ? num(v.fatorConversao) : null });
    }
    return out;
}

// receitas que dependem (direta ou via SUB) dos 4 insumos
async function dependentes(espelhoIds) {
    const receitas = await prisma.receita.findMany({ where: { status: 'ativa' }, select: { id: true, itemPcpId: true, itens: { select: { itemPcpId: true, quantidade: true } } } });
    const porItem = new Map(receitas.map((r) => [r.itemPcpId, r]));
    const memo = new Map();
    const dep = (r, vis = new Set()) => {
        if (memo.has(r.id)) return memo.get(r.id);
        if (vis.has(r.id)) return false;
        vis.add(r.id);
        let d = false;
        for (const it of r.itens) {
            if (espelhoIds.has(it.itemPcpId)) { d = true; break; }
            const sub = porItem.get(it.itemPcpId);
            if (sub && sub.id !== r.id && dep(sub, vis)) { d = true; break; }
        }
        memo.set(r.id, d);
        return d;
    };
    const res = new Map();
    for (const r of receitas) res.set(r.id, dep(r));
    return res;
}

const resumoRel = (rel) => {
    const out = [];
    const notas = rel.passos?.notas || {};
    for (const [g, r] of Object.entries(notas)) {
        out.push(`  grupo ${g}: notasSel=${r.notasSelecionadas} aMudar=${r.notasAMudar} jaFeitas=${r.notasJaFeitas} abortos=${JSON.stringify(r.abortos)} aplicado=${r.aplicado} parou=${r.parouEm || '-'}`);
        for (const a of r.aplicadas || []) out.push(`     NF ${a.nota}: ${a.ok ? 'ok' : 'ERRO ' + a.erro} ${a.custosPreservados && a.custosPreservados.length ? '(custos preservados: ' + a.custosPreservados.map((c) => `${c.nome} ${c.mantido}`).join('; ') + ')' : ''}`);
    }
    return out.join('\n');
};

// Execução real SEMPRE passo a passo (passo=todos com dry=0 é recusado pelo serviço): grupos de notas na ordem do plano + auxiliares.
async function rodarTudoReal() {
    const out = { passos: { notas: {} } };
    for (const g of ['calabresa', 'gordura', 'leite', 'empanar', 'tipo1']) {
        const r = await svc.executar({ dry: false, passo: 'notas', grupo: g });
        out.passos.notas[g] = r.passos.notas[g];
        if (r.interrompido) { out.interrompido = r.interrompido; return out; }
    }
    for (const p of ['unidade-gordura', 'vinculos', 'unidade-itempcp', 'espelho-custo', 'zerar-residuos', 'inativar-origens', 'recategorizar']) {
        out.passos[p] = (await svc.executar({ dry: false, passo: p })).passos[p];
    }
    return out;
}

async function unidadesCompraGordura() {
    const rows = await prisma.$queryRawUnsafe(`select distinct c.unidade from compras_itens c join produtos p on p.id=c.produto_id where p.codigo='0014948' and c.estornado=false`);
    return rows.map((r) => String(r.unidade).toLowerCase()).sort();
}

(async () => {
    const t0 = Date.now();
    const dirBase = path.join(__dirname, '../uploads/correcao-referencias');
    fs.rmSync(dirBase, { recursive: true, force: true }); // ensaio limpo (pasta só do ambiente local)

    // ─────────────────────── 0. BASELINE INICIAL ───────────────────────
    secao('0. BASELINE INICIAL');
    const A = await svc.baseline({ salvar: true });
    console.log('alvos:'); for (const a of A.alvos) console.log(`  ${a.chave.padEnd(24)} ${a.nome.slice(0, 40).padEnd(40)} un=${a.unidade} ativo=${a.ativo} estoque=${a.estoque} custo=${a.custo} comprasAtivas=${a.comprasAtivas} (R$ ${a.comprasValor}) ledger=${a.ledgerAtivo}`);
    console.log('snapshots:', JSON.stringify(A.snapshots));
    console.log('ordens_producao:', A.checksums.ordens_producao, '| receitas ativas:', A.receitas.length);
    const fotoA = await fotoNotas();
    const contA = await contagens();
    const vincA = await vinculos8();
    const espelhoIds = new Set((await prisma.itemPcp.findMany({ where: { produtoId: { in: ['0014371', '1269', '94818', '219711'].length ? (await prisma.produto.findMany({ where: { codigo: { in: ['0014371', '1269', '94818', '219711'] } }, select: { id: true } })).map((p) => p.id) : [] } }, select: { id: true } })).map((i) => i.id));
    const dependeMapa = await dependentes(espelhoIds);
    console.log('receitas que dependem dos 4 insumos (direto ou via SUB):', [...dependeMapa.values()].filter(Boolean).length);

    // ─────────────────────── 1. DRY GERAL ───────────────────────
    secao('1. DRY-RUN GERAL (nada grava)');
    const dry = await svc.executar({ dry: true });
    console.log(resumoRel(dry));
    const antesDry = await svc.baseline({ comReceitas: false, salvar: false });
    ok(JSON.stringify(antesDry.snapshots) === JSON.stringify(A.snapshots) && antesDry.alvos.every((a, i) => a.estoque === A.alvos[i].estoque && a.custo === A.alvos[i].custo), 'dry-run não alterou nada (estoque/custo/snapshots iguais)');
    ok(!fs.existsSync(path.join(dirBase, 'notas')), 'dry-run não gravou arquivo "antes"');

    // ─────────────────────── 1B. FALHAS (rollback e pré-checagem) ───────────────────────
    secao('1B. FALHAS: erro no meio da nota desfaz tudo; saldo insuficiente aborta antes de gravar');
    const notaEstoqueSvc = require('../services/notaEstoqueService');
    const original = notaEstoqueSvc.corrigirEstoqueNota;
    notaEstoqueSvc.corrigirEstoqueNota = async (...args) => { await original(...args); throw new Error('falha simulada DEPOIS de mexer em tudo'); };
    const f1 = await svc.executar({ dry: false, passo: 'notas', grupo: 'calabresa' });
    notaEstoqueSvc.corrigirEstoqueNota = original;
    const ap = f1.passos.notas.calabresa;
    console.log('  resultado com falha simulada:', JSON.stringify(ap.aplicadas));
    ok(ap.aplicado === false && ap.aplicadas[0].ok === false, 'falha no meio: a correção reportou erro e parou');
    const depoisFalha = await svc.baseline({ comReceitas: false, salvar: false });
    ok(JSON.stringify(depoisFalha.alvos) === JSON.stringify(antesDry.alvos) && JSON.stringify(depoisFalha.checksums) === JSON.stringify(antesDry.checksums), 'falha no meio: ROLLBACK total — estoque, custo, compras, ledger e checksums idênticos');
    const fotoFalha = await fotoNotas();
    ok(JSON.stringify(fotoFalha['252383']) === JSON.stringify(fotoA['252383']), 'falha no meio: a nota 252383 ficou exatamente como estava (ids do ledger inclusive)');
    ok(!fs.existsSync(path.join(dirBase, 'notas')) || fs.readdirSync(path.join(dirBase, 'notas')).length === 0, 'falha no meio: o arquivo "antes" da nota que falhou foi removido');
    // saldo insuficiente na origem (MP-022 com menos do que as notas vão retirar)
    const faritalia = await prisma.itemPcp.findFirst({ where: { codigo: 'MP-022' }, select: { id: true, estoqueAtual: true } });
    await prisma.itemPcp.update({ where: { id: faritalia.id }, data: { estoqueAtual: 100 } });
    const f2dry = await svc.executar({ dry: true, passo: 'notas', grupo: 'tipo1' });
    const f2real = await svc.executar({ dry: false, passo: 'notas', grupo: 'tipo1' });
    await prisma.itemPcp.update({ where: { id: faritalia.id }, data: { estoqueAtual: faritalia.estoqueAtual } });
    console.log('  abortos (dry):', JSON.stringify(f2dry.passos.notas.tipo1.abortos));
    ok(f2dry.passos.notas.tipo1.abortos.some((a) => /Faritalia|negativo/i.test(a)), 'saldo insuficiente: o dry acusa aborto');
    ok(f2real.passos.notas.tipo1.aplicado === false && (f2real.passos.notas.tipo1.aplicadas || []).length === 0, 'saldo insuficiente: o real recusa e não grava nada');
    const depoisSaldo = await svc.baseline({ comReceitas: false, salvar: false });
    ok(JSON.stringify(depoisSaldo.alvos) === JSON.stringify(antesDry.alvos), 'saldo insuficiente: nada mudou (saldo restaurado para o teste seguir)');
    // exigências do modo real
    let e1 = null; try { await svc.executar({ dry: false }); } catch (e) { e1 = e.message; }
    let e2 = null; try { await svc.executar({ dry: false, passo: 'notas' }); } catch (e) { e2 = e.message; }
    ok(/informe o passo/.test(e1 || ''), 'dry=0 sem passo é recusado');
    ok(/informe o grupo/.test(e2 || ''), 'dry=0 passo=notas sem grupo/nota é recusado');
    const recusa = async (args) => { try { await svc.executar(args); return null; } catch (e) { return `${e.status}:${e.message}`; } };
    ok(/^400:.*passo=todos só vale em dry=1/.test(await recusa({ dry: false, passo: 'todos', grupo: 'todos' }) || ''), 'M2: dry=0 passo=todos → 400');
    ok(/^400:.*UM grupo por vez/.test(await recusa({ dry: false, passo: 'notas', grupo: 'todos' }) || ''), 'M2: dry=0 notas grupo=todos → 400');
    ok(/^400:.*exige o grupo/.test(await recusa({ dry: true, passo: 'notas', grupo: 'todos', nota: '729600' }) || ''), 'B6: nota= com grupo=todos → 400');
    ok(/^400:.*tudo-ou-nada/.test(await recusa({ dry: true, reverter: true, passo: 'notas', grupo: 'gordura' }) || ''), 'B2: reverter parcial (grupo) → 400');
    ok(/^400:.*tudo-ou-nada/.test(await recusa({ dry: false, reverter: true, passo: 'vinculos', grupo: 'todos' }) || ''), 'B2: reverter parcial (passo) → 400');
    const semGordura = await svc.executar({ dry: true, passo: 'unidade-gordura', grupo: 'leite' });
    ok(semGordura.passos['unidade-gordura'].ignorado === true, 'M2: unidade-gordura com grupo=leite não roda (só quando envolve gordura)');
    const dupl = await prisma.$queryRawUnsafe(`select numero from notas_entrada where numero is not null group by numero having count(*) > 1 limit 1`);
    console.log('   (número de nota repetido entre fornecedores neste banco:', dupl.length ? dupl[0].numero : 'nenhum', ')');
    if (dupl.length) ok(/^400:.*ID da nota/.test(await recusa({ dry: true, passo: 'notas', grupo: 'gordura', nota: dupl[0].numero }) || ''), 'B5: nota= duplicada entre fornecedores → 400 pedindo o id');
    // M1 / vínculos fora do plano: no dry, lista o que NÃO está entre os 8
    const vdry = (await svc.executar({ dry: true, passo: 'vinculos' })).passos.vinculos;
    ok(vdry.total === 8 && Array.isArray(vdry.foraDoPlano), `M1: dry de vínculos lista os 8 do plano e o campo foraDoPlano (${vdry.foraDoPlano.length} fora)`);

    // ─────────────────────── 2. REAL: passo a passo ───────────────────────
    const previstos = {}; // destino → custo previsto no dry imediatamente antes do grupo
    const ordemGrupos = ['calabresa', 'gordura', 'leite', 'empanar', 'tipo1'];
    const mid = {}; // baselines intermediários
    for (const g of ordemGrupos) {
        secao(`2.${g.toUpperCase()} — dry imediato + execução real`);
        const dryG = await svc.executar({ dry: true, passo: 'notas', grupo: g });
        const rDry = dryG.passos.notas[g];
        console.log(`  dry: aMudar=${rDry.notasAMudar} abortos=${JSON.stringify(rDry.abortos)}`);
        for (const c of rDry.custosPrevistos) console.log(`     previsto ${c.nome}: ${c.custoAtual} → ${c.custoPrevisto} (estoque final ${c.estoqueFinal})`);
        ok(rDry.abortos.length === 0, `grupo ${g}: sem abortos no dry`);
        const real = await svc.executar({ dry: false, passo: 'notas', grupo: g });
        console.log(resumoRel(real));
        ok(real.passos.notas[g].aplicado === true, `grupo ${g}: aplicado`);
        const bg = await svc.baseline({ comReceitas: g === 'gordura' || g === 'calabresa' || g === 'tipo1', salvar: false });
        mid[g] = bg;
        for (const c of rDry.custosPrevistos.filter((x) => x.custoPrevisto != null)) {
            const nomeAlvo = bg.alvos.find((a) => a.id === c.alvo.slice(c.alvo.indexOf(':') + 1));
            if (!nomeAlvo) continue;
            ok(near(nomeAlvo.custo, c.custoPrevisto, c.alvo.startsWith('PROD') ? 0.0101 : 0.00011), `grupo ${g}: custo real de "${c.nome}" (${nomeAlvo.custo}) = previsto no dry (${c.custoPrevisto})`);
        }
        const dry2 = await svc.executar({ dry: true, passo: 'notas', grupo: g });
        ok(dry2.passos.notas[g].notasAMudar === 0, `grupo ${g}: 2º dry diz "nada a fazer"`);
    }

    secao('2.AUX — demais passos (vínculos, rótulos, espelho, resíduos, inativar, recategorizar)');
    let recatAntes; let recatDepois;
    for (const passo of ['vinculos', 'unidade-itempcp', 'espelho-custo', 'zerar-residuos', 'inativar-origens', 'recategorizar']) {
        const d = await svc.executar({ dry: true, passo });
        if (passo === 'recategorizar') recatAntes = await svc.baseline({ comReceitas: false, salvar: false });
        const r = await svc.executar({ dry: false, passo });
        if (passo === 'recategorizar') recatDepois = await svc.baseline({ comReceitas: false, salvar: false });
        console.log(`  ${passo}: dry=${JSON.stringify(d.passos[passo]).slice(0, 260)}`);
        console.log(`  ${passo}: REAL=${JSON.stringify(r.passos[passo]).slice(0, 400)}`);
        if (passo === 'zerar-residuos') ok(r.passos[passo].aplicado === true && r.passos[passo].zerados === 5, `zerar-residuos: aplicado=true e 5 zerados (a Calabresa Perdigão já estava com saldo 0) (${r.passos[passo].zerados})`);
    }

    // ─────────────────────── 3. CRITÉRIOS DE ACEITE ───────────────────────
    secao('3. CRITÉRIOS DE ACEITE (seção 6 do plano)');
    const B = await svc.baseline({ salvar: true });
    const fotoB = await fotoNotas();
    const contB = await contagens();

    console.log('\n[1] origens sem compras ativas; valor por nota idêntico');
    for (const k of ['MALETTI_ESP', 'MALETTI_PAN', 'URUCUM_MEDIA', 'URUCUM_FINA', 'LEITE_COMPOSTO', 'CALABRESA_PERDIGAO', 'FARITALIA(MP-022)']) ok(alvo(B, k).comprasAtivas === 0 && alvo(B, k).ledgerAtivo === 0, `${k}: compras ativas = 0 e ledger ativo = 0`);
    for (const n of NOTAS26) ok(fotoA[n].valorCompras === fotoB[n].valorCompras, `NF ${n}: Σ valor das compras ${fotoA[n].valorCompras} = ${fotoB[n].valorCompras}`);

    console.log('\n[2] ledger de cada nota aponta ao destino, qtd = qtd_item × fator, nenhuma linha perdida');
    let linhasOk = true;
    for (const n of NOTAS26) {
        const a = fotoA[n]; const b = fotoB[n];
        if (a.ledger.length !== b.ledger.length || a.nCompras !== b.nCompras) { linhasOk = false; console.log(`   NF ${n}: ledger ${a.ledger.length}→${b.ledger.length} compras ${a.nCompras}→${b.nCompras}`); }
        for (const la of a.ledger) {
            const item = a.itens.find((i) => i.id === la.item);
            const esp = ESPERADO[item.cod];
            const lb = b.ledger.find((x) => x.item === la.item);
            if (!lb) { linhasOk = false; console.log(`   NF ${n} item ${item.cod}: linha sumiu`); continue; }
            if (!esp) { if (lb.cod !== la.cod || !near(lb.qtd, la.qtd, 0.0005)) { linhasOk = false; console.log(`   NF ${n} item inalterado ${item.cod} mudou: ${la.cod}/${la.qtd} → ${lb.cod}/${lb.qtd}`); } continue; }
            const fator = esp.fator === 'ledger' ? la.qtd / item.qtd : esp.fator;
            if (lb.cod !== esp.destino || !near(lb.qtd, item.qtd * fator, 0.0005)) { linhasOk = false; console.log(`   NF ${n} item ${item.cod}: esperado ${esp.destino}/${item.qtd * fator}, achei ${lb.cod}/${lb.qtd}`); }
        }
    }
    ok(linhasOk, 'todas as 26 notas: ledger final = esperado (alvo e quantidade), nenhum item inalterado perdeu linha ou mudou');
    ok(fotoB['730245'].ledger.length === 1 && fotoB['730245'].nCompras === 0, 'NF 730245 (entrada sem pagamento): segue sem compra/custo (entrada a custo zero preservada)');

    console.log('\n[3] estoque');
    const dEst = (k) => Math.round((alvo(B, k).estoque - alvo(A, k).estoque) * 1000) / 1000;
    ok(near(alvo(B, 'FARITALIA(MP-022)').estoque, 0, 0.0005), 'MP-022 = 0,000');
    ok(near(dEst('EMPANAR'), 2100, 0.0005), `Empanar +2100 (Δ=${dEst('EMPANAR')})`);
    ok(near(dEst('LEITE'), 125, 0.0005), `Leite pó +125 (Δ=${dEst('LEITE')})`);
    ok(near(dEst('CALABRESA'), 9, 0.0005), `Calabresa +9 (Δ=${dEst('CALABRESA')})`);
    ok(near(dEst('GORDURA'), 202.5, 0.0005), `Gordura +202,5 (Δ=${dEst('GORDURA')}: 280→482,5)`);
    ok(near(dEst('TIPO1'), 7940, 0.0005), 'Tipo 1 exatamente +7940 (4375 Maletti + 3565 Faritalia/Realta)');
    ok(alvo(B, 'MALETTI_ESP').estoque === 0 && alvo(B, 'MALETTI_PAN').estoque === 0 && alvo(B, 'URUCUM_FINA').estoque === 0 && alvo(B, 'URUCUM_MEDIA').estoque === 0 && alvo(B, 'LEITE_COMPOSTO').estoque === 0 && alvo(B, 'CALABRESA_PERDIGAO').estoque === 0, 'resíduos das 6 origens zerados por inventário');
    const incons = await prisma.$queryRawUnsafe(`select count(*)::int n from produtos p where p.estoque_total <> coalesce((select m.estoque_depois from movimentacoes_estoque m where m.produto_id = p.id order by m.created_at desc, m.id desc limit 1), p.estoque_total)`);
    console.log('   produtos cujo estoque ≠ última movimentação do razão (antes de qualquer correção já pode haver):', incons[0].n);

    console.log('\n[4] custo dos destinos');
    for (const k of ['TIPO1', 'EMPANAR', 'LEITE', 'CALABRESA', 'GORDURA']) console.log(`   ${k}: ${alvo(A, k).custo} → ${alvo(B, k).custo}`);
    ok(near(alvo(B, 'TIPO1').custo, 3.10, 0.0101), 'Tipo 1 ≈ 3,10');
    ok(near(alvo(B, 'EMPANAR').custo, 9.56, 0.0101), 'Empanar ≈ 9,56');
    ok(near(alvo(B, 'LEITE').custo, 18.34, 0.0101), 'Leite pó ≈ 18,34');
    ok(near(alvo(B, 'CALABRESA').custo, 17.23, 0.0101), 'Calabresa ≈ 17,23');
    ok(near(alvo(B, 'GORDURA').custo, 11.04, 0.0101), 'Gordura ≈ 11,04');
    for (const k of ['TIPO1', 'EMPANAR', 'LEITE', 'CALABRESA']) { const e = B.alvos.find((a) => a.chave === `ESPELHO_${k}`); ok(near(e.custo, alvo(B, k).custo, 0.00011), `espelho PCP de ${k}: ${e.custo} = custo do produto ${alvo(B, k).custo}; unidade ${e.unidade}`); ok(String(e.unidade).toUpperCase() === 'KG', `espelho PCP de ${k}: unidade KG`); }
    ok(String(alvo(B, 'GORDURA').unidade).toUpperCase() === 'KG', 'Gordura: Produto.unidade = KG');

    console.log('\n[5] fichas (receitas ativas)');
    const mapaA = new Map(A.receitas.map((r) => [r.id, r])); const mapaB = new Map(B.receitas.map((r) => [r.id, r]));
    let indevidas = 0; let mudaram = 0; let dependMudou = 0; let dependTotal = 0;
    for (const [id, ra] of mapaA) {
        const rb = mapaB.get(id);
        const dep = dependeMapa.get(id);
        if (dep) dependTotal++;
        const mudou = !near(ra.custoPorUnidade, rb.custoPorUnidade, 0.00005);
        if (mudou) mudaram++;
        if (dep && mudou) dependMudou++;
        if (!dep && mudou) { indevidas++; console.log(`   MUDOU SEM DEPENDER: ${ra.nome} ${ra.custoPorUnidade} → ${rb.custoPorUnidade}`); }
    }
    console.log(`   receitas ativas=${mapaA.size}; dependem dos 4 insumos=${dependTotal}; mudaram=${mudaram}; dependentes que mudaram=${dependMudou}`);
    ok(indevidas === 0, 'nenhuma receita que NÃO usa os 4 insumos mudou de custo (diff zero)');
    // conferência à mão de 3 receitas diretas (Δ = Σ qtd × (custoNovo − custoAntigo) ÷ rendimento líquido)
    const espelhosDados = await prisma.itemPcp.findMany({ where: { id: { in: [...espelhoIds] } }, select: { id: true, nome: true } });
    const custoAntigoPorItem = new Map(); const custoNovoPorItem = new Map();
    for (const k of ['TIPO1', 'EMPANAR', 'LEITE', 'CALABRESA']) {
        const e = B.alvos.find((a) => a.chave === `ESPELHO_${k}`);
        const antigoProd = alvo(A, k).custo; const antigoItem = A.alvos.find((a) => a.chave === `ESPELHO_${k}`).custo;
        custoAntigoPorItem.set(e.id, antigoProd != null && antigoProd > 0 ? antigoProd : antigoItem);
        custoNovoPorItem.set(e.id, alvo(B, k).custo);
    }
    const diretas = await prisma.receita.findMany({ where: { status: 'ativa', itens: { some: { itemPcpId: { in: [...espelhoIds] } } } }, include: { itens: true } });
    let conferidas = 0; let maxErro = 0;
    for (const r of diretas) {
        const ra = mapaA.get(r.id); const rb = mapaB.get(r.id); if (!ra || !rb) continue;
        let soma = 0;
        for (const it of r.itens) if (custoNovoPorItem.has(it.itemPcpId)) soma += num(it.quantidade) * (custoNovoPorItem.get(it.itemPcpId) - custoAntigoPorItem.get(it.itemPcpId));
        const rend = num(r.rendimentoBase) * (1 - num(r.perdaPercentual) / 100);
        const deltaEsperado = rend > 0 ? soma / rend : 0;
        const deltaReal = rb.custoPorUnidade - ra.custoPorUnidade;
        // a ficha só se move exatamente por Δ quando os insumos são os únicos que mudam e o item não é SUB-dependente; tolerância de arredondamento
        const erro = Math.abs(deltaEsperado - deltaReal);
        maxErro = Math.max(maxErro, erro);
        if (conferidas < 3) console.log(`   ficha "${r.nome}": Δ esperado=${deltaEsperado.toFixed(4)} real=${deltaReal.toFixed(4)}`);
        conferidas++;
    }
    console.log(`   fichas diretas conferidas: ${conferidas}; maior diferença |Δ esperado − Δ real| = ${maxErro.toFixed(5)} (sobe quando a ficha também usa SUB que depende dos insumos)`);
    ok(dependMudou > 0, `${dependMudou} ficha(s) dependente(s) mudaram como esperado`);
    let gorduraMuda = 0;
    for (const r of mid.gordura.receitas) { const ra = mid.calabresa.receitas.find((x) => x.id === r.id); if (ra && !near(ra.custoPorUnidade, r.custoPorUnidade, 0.00005)) { gorduraMuda++; } }
    console.log(`   após o grupo GORDURA (vs. após calabresa): ${gorduraMuda} ficha(s) mudaram (só pela NF 729600, que leva a farinha Realta ao Tipo 1 junto com a gordura)`);

    console.log('\n[6] snapshots e ordens');
    ok(JSON.stringify(A.snapshots) === JSON.stringify(B.snapshots), `checksum dos snapshots de pedido idêntico (${A.snapshots.md5}; total=${A.snapshots.total}, reais=${A.snapshots.reais}, estimados=${A.snapshots.estimados})`);
    ok(B.checksums.ordens_producao === 0, 'ordens_producao continua vazia');

    console.log('\n[7] financeiro e notas');
    for (const t of Object.keys(A.checksums)) if (t !== 'ordens_producao') ok(JSON.stringify(A.checksums[t]) === JSON.stringify(B.checksums[t]), `checksum de ${t} idêntico (${A.checksums[t].n} linhas, ${A.checksums[t].md5})`);

    console.log('\n[8] vínculos de fornecedor');
    const vincB = await vinculos8();
    console.table(vincB);
    const esp = { '9330': ['0014371', 25], '2085': ['0014371', 25], '001070': ['0014371', 1], '1604': ['1269', 1], '1605': ['1269', 1], '07297': ['94818', 25], '8653': ['219711', 1], '0014948': ['0014948', 14.5] };
    for (const v of vincB) ok(v.produto === esp[v.cod][0] && v.itemPcpId == null && near(v.fator, esp[v.cod][1], 0.0001), `vínculo ${v.cod} → produto ${esp[v.cod][0]} fator ${esp[v.cod][1]}`);

    console.log('\n[10] arquivos "antes"');
    const arqs = fs.readdirSync(path.join(dirBase, 'notas'));
    ok(arqs.length === 25, `${arqs.length} retratos de nota gravados em uploads/correcao-referencias/notas (25 notas mudaram; a 705664 já estava certa)`);
    console.log('   passos:', fs.readdirSync(path.join(dirBase, 'passos')).join(', '));

    console.log('\n[recategorização]');
    const catA = Object.fromEntries(A.categoriasAtivas.map((c) => [c.categoria, c.n])); const catB = Object.fromEntries(B.categoriasAtivas.map((c) => [c.categoria, c.n]));
    console.log('   antes:', JSON.stringify(catA)); console.log('   depois:', JSON.stringify(catB));
    ok(JSON.stringify(recatAntes.produtosEstoqueCusto) === JSON.stringify(recatDepois.produtosEstoqueCusto), `recategorização: estoque_total e custo_manual de TODOS os ${recatAntes.produtosEstoqueCusto.n} produtos idênticos antes/depois (${recatAntes.produtosEstoqueCusto.md5})`);
    ok(recatAntes.movimentacoesEstoque === recatDepois.movimentacoesEstoque, `recategorização: nº de movimentações de estoque idêntico (${recatAntes.movimentacoesEstoque})`);
    const cA = Object.fromEntries(recatAntes.categoriasAtivas.map((c) => [c.categoria, c.n])); const cD = Object.fromEntries(recatDepois.categoriasAtivas.map((c) => [c.categoria, c.n]));
    console.log('   categorias ativas antes da recategorização:', JSON.stringify(cA)); console.log('   categorias ativas depois:', JSON.stringify(cD));
    ok(cD['Material de Uso e Consumo'] - cA['Material de Uso e Consumo'] === 93 && cD['Imobilizado'] - cA['Imobilizado'] === 4 && cD['Matéria-Prima'] - cA['Matéria-Prima'] === -19 && cD['Outras'] - cA['Outras'] === -77, 'recategorização: Uso e Consumo +93 (74+19+1−1), Imobilizado +4 (3+1), Matéria-Prima −19, Outras −77');

    // ─────────────────────── 4. IDEMPOTÊNCIA ───────────────────────
    secao('4. IDEMPOTÊNCIA (2º dry e 2º real)');
    const dry3 = await svc.executar({ dry: true });
    const nada = Object.values(dry3.passos.notas).every((r) => r.notasAMudar === 0);
    ok(nada, '2º dry: nenhuma nota a mudar em nenhum grupo');
    for (const p of ['vinculos', 'unidade-itempcp', 'espelho-custo', 'zerar-residuos', 'inativar-origens', 'recategorizar', 'unidade-gordura']) {
        const v = dry3.passos[p];
        const nadaAux = (v.aMudar === 0 || v.aAplicar === 0 || v.jaFeito === true || (v.itens && v.itens.every((i) => i.jaFeito)) || (v.aZerar === 0 && v.pendentesDasNotas === 0));
        ok(!!nadaAux, `2º dry: ${p} → nada a fazer (${JSON.stringify(v).slice(0, 110)})`);
    }
    const c1 = await contagens();
    const real2 = await rodarTudoReal();
    const c2 = await contagens();
    ok(JSON.stringify(c1) === JSON.stringify(c2), `2º real (passo a passo) não criou nenhuma movimentação/ledger/compra/auditoria nova (${JSON.stringify(c1)})`);
    ok(Object.values(real2.passos.notas).every((r) => (r.aplicadas || []).length === 0), '2º real: nenhuma nota reaplicada');
    ok(real2.passos['zerar-residuos'].aplicado !== true, '2º real: zerar-residuos não diz aplicado:true (nada a zerar)');

    // ─────────────────────── 5. REVERTER ───────────────────────
    secao('5. REVERTER (volta ao baseline inicial?)');
    const rdry = await svc.executar({ dry: true, reverter: true, passo: 'todos', grupo: 'todos' });
    console.log('   dry reverter — abortos:', JSON.stringify(rdry.passos.notas.abortos), '| notas com retrato:', rdry.passos.notas.notasComRetrato, '| custos que voltam:', rdry.passos.notas.custosQueVoltam);
    ok(rdry.passos.notas.abortos.length === 0 && rdry.passos.notas.notasComRetrato === 25, 'dry do reverter: 25 notas com retrato, sem abortos');
    const rr = await svc.executar({ dry: false, reverter: true, passo: 'todos', grupo: 'todos' });
    console.log(`   reverter: aplicado=${rr.passos.notas.aplicado} custosRestaurados=${rr.passos.notas.custosRestaurados} notas=${(rr.passos.notas.aplicadas || []).map((a) => a.nota + (a.ok ? '' : '!' + a.erro)).join(',')}`);
    ok(rr.passos.notas.aplicado === true, 'reverter tudo-ou-nada: aplicado');
    const C = await svc.baseline({ salvar: false });
    const fotoC = await fotoNotas();
    let alvosIguais = true;
    for (const a of A.alvos) {
        const c = C.alvos.find((x) => x.chave === a.chave);
        const igual = near(a.estoque, c.estoque, 0.0005) && near(a.custo, c.custo, 0.00005) && a.comprasAtivas === c.comprasAtivas && near(a.comprasValor, c.comprasValor, 0.005) && a.ledgerAtivo === c.ledgerAtivo && a.unidade === c.unidade && a.ativo === c.ativo;
        if (!igual) { alvosIguais = false; console.log(`   DIFERE ${a.chave}: antes ${JSON.stringify({ e: a.estoque, c: a.custo, n: a.comprasAtivas, v: a.comprasValor, l: a.ledgerAtivo, u: a.unidade, at: a.ativo })} depois ${JSON.stringify({ e: c.estoque, c: c.custo, n: c.comprasAtivas, v: c.comprasValor, l: c.ledgerAtivo, u: c.unidade, at: c.ativo })}`); }
    }
    ok(alvosIguais, 'reverter: estoque, custo, nº/valor de compras, ledger, unidade e ativo de TODOS os alvos = baseline inicial');
    let notasIguais = true;
    for (const n of NOTAS26) {
        const a = fotoA[n]; const c = fotoC[n];
        const mapaL = (f) => f.ledger.map((l) => `${l.item}|${l.cod}|${l.qtd}`).sort().join(';');
        if (mapaL(a) !== mapaL(c) || a.valorCompras !== c.valorCompras || a.nCompras !== c.nCompras) { notasIguais = false; console.log(`   NF ${n} difere do original`); }
    }
    ok(notasIguais, 'reverter: ledger (alvo+quantidade por item), nº e valor de compras das 26 notas = original');
    const vincC = await vinculos8();
    ok(JSON.stringify(vincC) === JSON.stringify(vincA), 'reverter: os 8 vínculos de fornecedor voltaram ao original');
    ok(JSON.stringify(A.snapshots) === JSON.stringify(C.snapshots), 'reverter: snapshots idênticos');
    for (const t of Object.keys(A.checksums)) if (t !== 'ordens_producao') ok(JSON.stringify(A.checksums[t]) === JSON.stringify(C.checksums[t]), `reverter: checksum ${t} idêntico`);
    ok(JSON.stringify(catA) === JSON.stringify(Object.fromEntries(C.categoriasAtivas.map((c) => [c.categoria, c.n]))), 'reverter: categorias ativas voltaram ao original');
    const rec2 = await svc.baseline({ salvar: false });
    let recIguais = true;
    for (const ra of A.receitas) { const rc = rec2.receitas.find((x) => x.id === ra.id); if (!near(ra.custoPorUnidade, rc.custoPorUnidade, 0.00005)) { recIguais = false; console.log(`   ficha ${ra.nome}: ${ra.custoPorUnidade} → ${rc.custoPorUnidade}`); } }
    ok(recIguais, 'reverter: custo de todas as fichas = original');
    const unC = await unidadesCompraGordura();
    ok(unC.length === 1 && unC[0] === 'bld', `B1/D2: após reverter, TODAS as compras da gordura voltaram com rótulo 'bld' (${JSON.stringify(unC)})`);
    ok(String(alvo(C, 'GORDURA').unidade).toLowerCase() === 'bld', 'B1/D2: produto Gordura voltou à unidade original');
    const dry4 = await svc.executar({ dry: true, reverter: true, passo: 'todos', grupo: 'todos' });
    ok(dry4.passos.notas.notasComRetrato === 0, '2º reverter: nada a reverter (retratos já marcados como revertidos)');

    // ─────────────────────── 6. REAPLICAR depois do reverter ───────────────────────
    secao('6. REAPLICAR depois de reverter (prova que dá para refazer)');
    const again = await rodarTudoReal();
    console.log(resumoRel(again));
    ok(!again.interrompido, 'reaplicar: nenhum grupo interrompido');
    ok(again.passos['zerar-residuos'].aplicado === true && again.passos['zerar-residuos'].zerados === 5, `D1 (QA): reaplicar depois de reverter → zerar-residuos grava de verdade (aplicado=${again.passos['zerar-residuos'].aplicado}, zerados=${again.passos['zerar-residuos'].zerados}; marcador por execução)`);
    const D = await svc.baseline({ salvar: false });
    ok(['TIPO1', 'EMPANAR', 'LEITE', 'CALABRESA', 'GORDURA'].every((k) => near(alvo(D, k).estoque, alvo(B, k).estoque, 0.0005) && near(alvo(D, k).custo, alvo(B, k).custo, 0.0101)), 'reaplicado: estoque/custo dos destinos = primeira execução');
    ok(JSON.stringify(D.snapshots) === JSON.stringify(A.snapshots), 'reaplicado: snapshots idênticos');
    ok(['MALETTI_ESP', 'MALETTI_PAN', 'URUCUM_FINA', 'URUCUM_MEDIA', 'LEITE_COMPOSTO', 'CALABRESA_PERDIGAO'].every((k) => alvo(D, k).estoque === 0), 'D1 (QA): reaplicado — resíduos das 6 origens zerados de novo');
    const dry5 = await svc.executar({ dry: true });
    ok(Object.values(dry5.passos.notas).every((r) => r.notasAMudar === 0), 'reaplicado: dry geral diz "nada a fazer" nas notas');

    secao(`FIM — ${falhas.length === 0 ? 'TODOS OS CRITÉRIOS OK' : falhas.length + ' FALHA(S)'} (${Math.round((Date.now() - t0) / 1000)}s)`);
    falhas.forEach((f) => console.log('  FALHA:', f));
    process.exit(falhas.length ? 1 : 0);
})().catch((e) => { console.error('ERRO NO ENSAIO:', e); process.exit(2); });
