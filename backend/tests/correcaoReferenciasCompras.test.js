const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const s = require('../services/correcaoReferenciasComprasService');

const REGRAS = [
    { grupo: 'gordura', origemTipo: 'PROD', origemId: 'GORD', destinoProdutoId: 'GORD', fator: 14.5, mesmoProduto: true },
    { grupo: 'tipo1', origemTipo: 'PROD', origemId: 'MAL', destinoProdutoId: 'T1', fator: 25, mesmoProduto: false },
    { grupo: 'tipo1', origemTipo: 'PCP', origemId: 'FAR', destinoProdutoId: 'T1', fator: 'manter', mesmoProduto: false }
];
const item = (id, qtd, valor, cod = 'x') => ({ id, descricao: `item ${id}`, quantidade: qtd, valorTotal: valor, unidade: 'UN', codigoFornecedor: cod });
const mov = (itemId, destino, id, qtd, custo = 1) => ({ id: `l-${itemId}`, notaEntradaItemId: itemId, destino, produtoId: destino === 'PROD' ? id : null, itemPcpId: destino === 'PCP' ? id : null, quantidade: qtd, custoUnitario: custo });

test('nota com gordura (fator 1) e farinha Faritalia: troca os dois, os outros itens entram com a MESMA quantidade', () => {
    const nota = { id: 'n1', numero: '729600', status: 'CONFERIDA', itens: [item('a', 2, 329, '0014948'), item('b', 300, 1060.8, '0015246'), item('c', 1.018, 80)] };
    const ledger = [mov('a', 'PROD', 'GORD', 2), mov('b', 'PCP', 'FAR', 1500), mov('c', 'PCP', 'OUTRO', 1.018)];
    const p = s.planejarNota({ nota, ledger, compras: [{ id: 1 }, { id: 2 }, { id: 3 }], regras: REGRAS });
    assert.deepEqual(p.abortos, []);
    assert.equal(p.mudaAlgo, true);
    const por = Object.fromEntries(p.itensResolvidos.map((i) => [i.notaEntradaItemId, i]));
    assert.equal(p.itensResolvidos.length, 3, 'nenhum item some');
    assert.equal(por.a.quantidadeConvertida, 29); assert.equal(por.a.produtoId, 'GORD');
    assert.equal(por.b.destino, 'PROD'); assert.equal(por.b.produtoId, 'T1'); assert.equal(por.b.quantidadeConvertida, 1500); assert.equal(por.b.fator, 5);
    assert.equal(por.c.destino, 'PCP'); assert.equal(por.c.itemPcpId, 'OUTRO'); assert.equal(por.c.quantidadeConvertida, 1.018);
    assert.equal(por.a.custoUnitarioConvertido, Math.round(329 / 29 * 1e6) / 1e6);
    assert.equal(p.itens.find((i) => i.notaEntradaItemId === 'c').mudou, false);
});

test('idempotência: gordura já com fator 14,5 e nota sem origem → nada a fazer', () => {
    const nota = { id: 'n2', numero: '705664', status: 'CONFERIDA', itens: [item('a', 4, 638, '0014948')] };
    const p = s.planejarNota({ nota, ledger: [mov('a', 'PROD', 'GORD', 58)], compras: [{ id: 1 }], regras: REGRAS });
    assert.equal(p.mudaAlgo, false);
    assert.equal(p.itens[0].jaFeito, true);
    // Maletti já movido para o Tipo 1 (não é mais origem) também não é tocado
    const p2 = s.planejarNota({ nota: { ...nota, itens: [item('m', 10, 689, '9330')] }, ledger: [mov('m', 'PROD', 'T1', 250)], compras: [{ id: 1 }], regras: REGRAS });
    assert.equal(p2.mudaAlgo, false);
});

test('Maletti: SC × 25 kg; custo unitário por kg sai do valor da nota (o dinheiro não muda)', () => {
    const nota = { id: 'n3', numero: '245206', status: 'CONFERIDA', itens: [item('m', 10, 689, '9330')] };
    const p = s.planejarNota({ nota, ledger: [mov('m', 'PROD', 'MAL', 10)], compras: [{ id: 1 }], regras: REGRAS });
    const i = p.itensResolvidos[0];
    assert.equal(i.quantidadeConvertida, 250); assert.equal(i.produtoId, 'T1');
    assert.equal(Math.round(i.quantidadeConvertida * i.custoUnitarioConvertido * 100) / 100, 689);
});

test('entrada sem pagamento (ENTRADA_REGISTRADA, custo null) segue sem custo', () => {
    const nota = { id: 'n4', numero: '730245', status: 'ENTRADA_REGISTRADA', itens: [item('f', 3, 0, '0015246')] };
    const p = s.planejarNota({ nota, ledger: [mov('f', 'PCP', 'FAR', 15, null)], compras: [], regras: REGRAS });
    assert.equal(p.comCusto, false);
    assert.equal(p.itensResolvidos[0].quantidadeConvertida, 15);
});

test('abortos: ledger vazio, histórico sem estoque, mais compras que ledger, linha sem item', () => {
    const nota = { id: 'n5', numero: '1', status: 'CONFERIDA', itens: [item('a', 1, 10)] };
    assert.ok(s.planejarNota({ nota, ledger: [], compras: [], regras: REGRAS }).abortos.length >= 1);
    assert.ok(s.planejarNota({ nota, ledger: [mov('a', 'PROD', 'MAL', 1)], compras: [{ semEstoque: true }], regras: REGRAS }).abortos.some((a) => /sem estoque/.test(a)));
    assert.ok(s.planejarNota({ nota, ledger: [mov('a', 'PROD', 'MAL', 1)], compras: [{}, {}], regras: REGRAS }).abortos.some((a) => /mais compras/.test(a)));
    assert.ok(s.planejarNota({ nota, ledger: [mov('zzz', 'PROD', 'MAL', 1)], compras: [], regras: REGRAS }).abortos.some((a) => /sem item/.test(a)));
});

test('classificarAlvos: custo de quem a troca não toca é preservado', () => {
    const antes = [
        { itemId: 'a', destino: 'PROD', id: 'MAL', quantidade: 10 },
        { itemId: 'b', destino: 'PROD', id: 'RECHEIO', quantidade: 50 },
        { itemId: 'c', destino: 'PROD', id: 'GORD', quantidade: 2 }
    ];
    const depois = [
        { itemId: 'a', destino: 'PROD', id: 'T1', quantidade: 250 },
        { itemId: 'b', destino: 'PROD', id: 'RECHEIO', quantidade: 50 },
        { itemId: 'c', destino: 'PROD', id: 'GORD', quantidade: 29 }
    ];
    const r = s.classificarAlvos(antes, depois);
    assert.deepEqual([...r.mudados].sort(), ['PROD:GORD', 'PROD:MAL', 'PROD:T1']);
    assert.deepEqual([...r.preservados], ['PROD:RECHEIO']);
});

test('simularSaldos: origem desce, destino sobe, resto fica', () => {
    const saldos = new Map([['PROD:MAL', 840], ['PROD:T1', 26690], ['PCP:FAR', 3565]]);
    const r = s.simularSaldos(saldos, [
        { antes: [{ destino: 'PROD', id: 'MAL', quantidade: 90 }], depois: [{ destino: 'PROD', id: 'T1', quantidade: 2250 }] },
        { antes: [{ destino: 'PCP', id: 'FAR', quantidade: 3565 }], depois: [{ destino: 'PROD', id: 'T1', quantidade: 3565 }] }
    ]);
    assert.equal(r.saldoFinal.get('PROD:MAL'), 750);
    assert.equal(r.saldoFinal.get('PROD:T1'), 26690 + 2250 + 3565);
    assert.equal(r.saldoFinal.get('PCP:FAR'), 0);
});

test('custoPrevisto: retira as compras da nota reprocessada e soma as novas (regra das compras recentes que cobrem o saldo)', () => {
    const d = (x) => new Date(x);
    const atuais = [
        { id: 'c1', quantidade: 100, custoUnitario: 10, dataCompra: d('2026-10-01'), criadoEm: d('2026-10-02'), notaEntradaId: 'x' },
        { id: 'c2', quantidade: 100, custoUnitario: 20, dataCompra: d('2026-09-01'), criadoEm: d('2026-09-02'), notaEntradaId: 'velha' }
    ];
    const novas = [{ id: 's', quantidade: 50, custoUnitario: 30, dataCompra: d('2026-11-01'), criadoEm: d('2026-12-01') }];
    // saldo 120: nova (50) + c2 (100) cobrem; c1 saiu junto com a nota "x"
    const c = s.custoPrevisto({ estoqueFinal: 120, comprasAtuais: atuais, notasReprocessadas: new Set(['x']), novas, casas: 2 });
    assert.equal(c, Math.round(((50 * 30 + 100 * 20) / 150) * 100) / 100);
});

test('classificarRecat: aplica só com nome exato único e categoria atual conferida', () => {
    const lista = [
        { nome: 'A', de: 'Outras', para: 'Material de Uso e Consumo' }, { nome: 'B', de: 'Outras', para: 'Imobilizado' },
        { nome: 'C', de: 'Outras', para: 'Imobilizado' }, { nome: 'D', de: 'Outras', para: 'Imobilizado' }, { nome: 'E', de: 'Outras', para: 'Imobilizado' }
    ];
    const por = new Map([
        ['A', [{ id: 1, categoria: 'Outras' }]],
        ['B', [{ id: 2, categoria: 'Imobilizado' }]],                       // já feito
        ['C', [{ id: 3, categoria: 'Outras' }, { id: 4, categoria: 'Outras' }]], // ambíguo
        ['D', [{ id: 5, categoria: 'Produto Acabado' }]]                    // alguém mexeu
    ]);                                                                      // E não existe
    const r = s.classificarRecat(lista, por);
    assert.deepEqual(r.aplicar.map((x) => x.id), [1]);
    assert.deepEqual(r.jaFeito.map((x) => x.nome), ['B']);
    assert.equal(r.pulados.length, 3);
});

test('lista congelada de recategorização: 98 itens, sem repetição, sem a Calabresa Perdigão e sem órfãos do PCP', () => {
    const j = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/recategorizacao-compras-2026-12.json'), 'utf8'));
    assert.equal(j.itens.length, 98);
    assert.equal(new Set(j.itens.map((i) => i.nome)).size, 98);
    assert.ok(!j.itens.some((i) => /CALABRESA PERDIGAO INTEIRA/.test(i.nome)));
    assert.ok(!j.itens.some((i) => i.de === 'Insumo PCP sem receita'));
    assert.ok(j.itens.every((i) => i.de !== i.para));
    const cats = new Set(['Material de Uso e Consumo', 'Imobilizado']);
    assert.ok(j.itens.every((i) => cats.has(i.para)));
});

test('regras de segurança do código: arquivo "antes" no volume, sem reestimar snapshots, sem UPDATE direto em compras/ledger', () => {
    const src = fs.readFileSync(path.join(__dirname, '../services/correcaoReferenciasComprasService.js'), 'utf8');
    assert.ok(src.includes("path.join(__dirname, '../uploads/correcao-referencias')"));
    assert.ok(!src.includes('../../uploads'));
    assert.ok(!/require\(['"]\.\/(indicadoresAjustesService|custoSnapshotService)['"]\)/.test(src), 'não pode chamar reestimar-snapshots');
    assert.ok(!/compraItem\.(update|updateMany|delete|create)\b/.test(src), 'compras só mudam pelo serviço oficial da nota');
    assert.ok(!/notaEntradaEstoqueMov\.(update|updateMany|delete|create)\b/.test(src), 'ledger só muda pelo serviço oficial da nota');
    // toda $transaction com timeout e maxWait
    const trans = src.match(/\$transaction\(/g) || [];
    const opts = src.match(/TX_OPTS|timeout: 20000, maxWait: 10000/g) || [];
    assert.ok(opts.length >= trans.length);
    assert.ok(/const TX_OPTS = \{ timeout: 20000, maxWait: 10000 \}/.test(src));
});

// ───────────── regressões da revisão (M1, M2, D1, B2/D3, B1/D2) ─────────────
test('M1: item que já vem em peso (KG/G) com fator > 1 aborta a nota; em BLD/SC aplica normalmente', () => {
    for (const un of ['KG', 'kg.', 'Kgs', 'G', 'GR']) {
        const nota = { id: 'n', numero: '1', status: 'CONFERIDA', itens: [{ ...item('m', 10, 689, '9330'), unidade: un }] };
        const p = s.planejarNota({ nota, ledger: [mov('m', 'PROD', 'MAL', 10)], compras: [{ id: 1 }], regras: REGRAS });
        assert.equal(p.abortos.length, 1, `unidade ${un} deveria abortar`);
        assert.match(p.abortos[0], /peso/);
        assert.equal(p.itensResolvidos.length, 0, 'nada é aplicado em cima de kg');
    }
    const ok = s.planejarNota({ nota: { id: 'n', numero: '1', status: 'CONFERIDA', itens: [{ ...item('m', 10, 689, '9330'), unidade: 'SC' }] }, ledger: [mov('m', 'PROD', 'MAL', 10)], compras: [{ id: 1 }], regras: REGRAS });
    assert.deepEqual(ok.abortos, []);
    assert.equal(ok.itensResolvidos[0].quantidadeConvertida, 250);
    // fator 'manter' (Faritalia) e fator 1 não são afetados pela trava
    const f = s.planejarNota({ nota: { id: 'n', numero: '1', status: 'CONFERIDA', itens: [{ ...item('b', 300, 1060, '0015246'), unidade: 'KG' }] }, ledger: [mov('b', 'PCP', 'FAR', 1500)], compras: [{ id: 1 }], regras: REGRAS });
    assert.deepEqual(f.abortos, []);
});

test('M2: dry=0 com passo=todos (ou sem passo) → 400; notas sem grupo específico → 400; nota= sem grupo → 400', async () => {
    const rej = async (args, re) => assert.rejects(() => s.executar(args), (e) => { assert.equal(e.status, 400); assert.match(e.message, re); return true; });
    await rej({ dry: false }, /passo/);
    await rej({ dry: false, passo: 'todos' }, /passo=todos só vale em dry=1/);
    await rej({ dry: false, passo: 'todos', grupo: 'todos' }, /passo=todos só vale em dry=1/);
    await rej({ dry: false, passo: 'notas' }, /grupo/);
    await rej({ dry: false, passo: 'notas', grupo: 'todos' }, /UM grupo por vez/);
    await rej({ dry: true, passo: 'notas', nota: '729600' }, /exige o grupo/);
    await rej({ dry: true, passo: 'notas', grupo: 'todos', nota: '729600' }, /exige o grupo/);
    await rej({ dry: true, passo: 'passo-que-nao-existe' }, /Passo desconhecido/);
});

test('B2/D3: reverter só aceita tudo-ou-nada (passo=todos & grupo=todos, sem nota)', async () => {
    const rej = async (args) => assert.rejects(() => s.executar({ reverter: true, ...args }), (e) => { assert.equal(e.status, 400); assert.match(e.message, /tudo-ou-nada/); return true; });
    await rej({ dry: true, passo: 'notas', grupo: 'gordura' });
    await rej({ dry: true, passo: 'notas' });
    await rej({ dry: true, grupo: 'tipo1' });
    await rej({ dry: false, passo: 'vinculos', grupo: 'todos' });
    await rej({ dry: false, passo: 'todos', grupo: 'todos', nota: '729600' });
    // real exige explicitar os dois
    await assert.rejects(() => s.executar({ reverter: true, dry: false, passo: 'todos' }), (e) => e.status === 400 && /explicitamente/.test(e.message));
});

test('D1 (QA): zerar-residuos usa marcador POR EXECUÇÃO e nunca diz aplicado:true quando tudo foi pulado', () => {
    const src = fs.readFileSync(path.join(__dirname, '../services/correcaoReferenciasComprasService.js'), 'utf8');
    assert.ok(!src.includes('contains: `[inv:${INVENTARIO_ID}]`'), 'marcador fixo bloqueava a reaplicação após reverter');
    assert.ok(src.includes('const idInventario = `${INVENTARIO_ID}-${runId}`'));
    assert.ok(/aplicado: zerados\.length > 0/.test(src));
    assert.ok(!/return \{ aZerar: aZerar\.length, aplicado: true/.test(src));
});

test('B1/D2: na reversão a unidade da gordura volta ANTES das notas; o reverter de notas é único', () => {
    const src = fs.readFileSync(path.join(__dirname, '../services/correcaoReferenciasComprasService.js'), 'utf8');
    const m = src.match(/const ORDEM_REVERSAO = \[([^\]]+)\]/);
    assert.ok(m);
    const ordem = m[1].split(',').map((x) => x.trim().replace(/'/g, ''));
    assert.ok(ordem.indexOf('unidade-gordura') < ordem.indexOf('notas'), 'rótulo bld precisa estar de volta antes de recriar as compras');
    assert.ok(ordem.indexOf('zerar-residuos') < ordem.indexOf('notas'));
    assert.equal(ordem.length, s.PASSOS.length);
    assert.deepEqual([...ordem].sort(), [...s.PASSOS].sort());
});
