// Aviso interno de HÁBITO DE COMPRA (produto NOVO / que VOLTOU a comprar).
// Parte PURA (classificarItem/avaliar/historicoAnterior) + anexação em lote contra Prisma falso que APLICA o `where`
// (clienteId, statusEnvio, cancelado, bonificacao, canalOrigem) e o filtro de produtoId dos itens — para provar que
// cancelado/excluído/bonificação/Kit Festa ficam fora do histórico (ABERTO conta) e que o filtro por produto não
// muda o resultado. Nunca toca banco real.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-jwt-0123456789abcdef';

const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');

const DATABASE_MODULE = path.join(__dirname, '../config/database.js');
const R = (rel) => path.join(__dirname, '..', rel);

// ── Prisma falso que aplica o where usado pelo serviço ──
function aplica(p, where) {
    if (where.clienteId?.in && !where.clienteId.in.includes(p.clienteId)) return false;
    if (where.dataVenda?.gte && !(p.dataVenda >= where.dataVenda.gte)) return false;
    if (where.statusEnvio?.in && !where.statusEnvio.in.includes(p.statusEnvio)) return false;
    if (where.cancelado !== undefined && p.cancelado !== where.cancelado) return false;
    if (where.bonificacao !== undefined && p.bonificacao !== where.bonificacao) return false;
    if (where.OR) {
        const ok = where.OR.some(c => ('canalOrigem' in c)
            && (c.canalOrigem === null ? p.canalOrigem == null : (p.canalOrigem != null && p.canalOrigem !== c.canalOrigem.not)));
        if (!ok) return false;
    }
    return true;
}
const D = (s) => new Date(`${s}T12:00:00.000Z`);
let seq = 0;
// ped('2026-11-01', ['A','B'], { cancelado:true }) -> pedido do cliente C1 (histórico válido por padrão)
function ped(dia, produtos, extra = {}) {
    seq += 1;
    return {
        id: `p${seq}`, clienteId: 'C1', dataVenda: D(dia), createdAt: new Date(D(dia).getTime() + seq * 1000),
        statusEnvio: 'RECEBIDO', cancelado: false, bonificacao: false, canalOrigem: null, especial: false,
        produtos, ...extra,
    };
}
const espera = (ms) => new Promise(r => setTimeout(r, ms));
function carregar(bancoPedidos, consultas = [], { atrasoMs = 0, falha = false } = {}) {
    const restaurar = stubModule(DATABASE_MODULE, makeMockPrisma({
        pedido: { findMany: async ({ where }) => {
            consultas.push(['pedido', where]);
            if (atrasoMs) await espera(atrasoMs);
            if (falha) throw new Error('banco caiu');
            return bancoPedidos.filter(p => aplica(p, where)).map(({ id, clienteId, dataVenda, createdAt }) => ({ id, clienteId, dataVenda, createdAt }));
        } },
        pedidoItem: { findMany: async ({ where }) => {
            consultas.push(['pedidoItem', where.pedido, where.produtoId]);
            const so = where.produtoId?.in;
            return bancoPedidos.filter(p => aplica(p, where.pedido)).flatMap(p => p.produtos.filter(pr => !so || so.includes(pr)).map(pr => ({ pedidoId: p.id, produtoId: pr })));
        } },
    }));
    limparCacheContendo(R('services/avisoCompraService.js'), R('services/avisoPrecoService.js'), R('config/pedidosConfig.js'), R('services/congeladosService.js'));
    const svc = require(R('services/avisoCompraService'));
    restaurar();
    return svc;
}
const hoje = () => new Date().toISOString().slice(0, 10);
const diasAtras = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

// pedido novo (ABERTO, ainda não entregue) a ser avaliado
function atual(itens, extra = {}) {
    seq += 1;
    return {
        id: `atual${seq}`, clienteId: 'C1', dataVenda: D(hoje()), createdAt: new Date(), statusEnvio: 'ABERTO', cancelado: false,
        bonificacao: false, canalOrigem: null, statusEntrega: 'PENDENTE',
        itens: itens.map(produtoId => ({ produtoId })), ...extra,
    };
}

// ───────────────────────── PURA ─────────────────────────
const h = (dia, ...prods) => ({ dataVenda: D(dia), produtos: new Set(prods) });

test('classificarItem: NOVO quando nenhum pedido anterior tem o produto', () => {
    const svc = carregar([]);
    const hist = [h('2026-11-10', 'A'), h('2026-11-01', 'B')];
    assert.deepEqual(svc.classificarItem('Z', hist), { situacao: 'NOVO', ultimaCompraEm: null, pedidosSemComprar: null });
});

test('classificarItem: VOLTOU quando o produto só aparece além dos 3 pedidos mais recentes', () => {
    const svc = carregar([]);
    const hist = [h('2026-11-20', 'A'), h('2026-11-10', 'B'), h('2026-11-01', 'C'), h('2026-10-15', 'Z'), h('2026-10-01', 'Z')];
    assert.deepEqual(svc.classificarItem('Z', hist), { situacao: 'VOLTOU', ultimaCompraEm: '2026-10-15', pedidosSemComprar: 3 });
});

test('classificarItem: habitual (null) quando está em um dos 3 pedidos mais recentes', () => {
    const svc = carregar([]);
    const hist = [h('2026-11-20', 'A'), h('2026-11-10', 'B'), h('2026-11-01', 'Z'), h('2026-10-15', 'Z')];
    assert.equal(svc.classificarItem('Z', hist), null);
});

test('classificarItem: com menos de 3 anteriores e produto em algum deles → habitual, nunca VOLTOU', () => {
    const svc = carregar([]);
    assert.equal(svc.classificarItem('A', [h('2026-11-10', 'B'), h('2026-11-01', 'A')]), null);
    assert.equal(svc.classificarItem('A', [h('2026-11-01', 'A')]), null);
});

test('classificarItem: sem produtoId ou sem histórico → null', () => {
    const svc = carregar([]);
    assert.equal(svc.classificarItem(null, [h('2026-11-01', 'A')]), null);
    assert.equal(svc.classificarItem('A', []), null);
});

test('avaliar: primeiro pedido → itens todos null e só a flag', () => {
    const svc = carregar([]);
    const r = svc.avaliar(['A', 'B'], []);
    assert.deepEqual(r.avisos, [null, null]);
    assert.deepEqual(r.resumo, { primeiroPedido: true, qtdNovo: 0, qtdVoltou: 0, janelaPedidos: 3 });
});

test('avaliar: conta NOVO e VOLTOU no resumo', () => {
    const svc = carregar([]);
    const hist = [h('2026-11-20', 'A'), h('2026-11-10', 'A'), h('2026-11-01', 'A'), h('2026-10-01', 'V')];
    const r = svc.avaliar(['A', 'V', 'N'], hist);
    assert.equal(r.avisos[0], null);
    assert.equal(r.avisos[1].situacao, 'VOLTOU');
    assert.equal(r.avisos[2].situacao, 'NOVO');
    assert.deepEqual(r.resumo, { primeiroPedido: false, qtdNovo: 1, qtdVoltou: 1, janelaPedidos: 3 });
});

test('ehAnterior: o próprio pedido não conta; empate de data desempata por criação', () => {
    const svc = carregar([]);
    const ref = { id: 'x', dataVenda: D('2026-11-10'), createdAt: new Date('2026-11-09T10:00:00Z') };
    assert.equal(svc.ehAnterior({ id: 'x', dataVenda: D('2026-11-01'), createdAt: new Date() }, ref), false);
    assert.equal(svc.ehAnterior({ id: 'y', dataVenda: D('2026-11-01'), createdAt: new Date() }, ref), true);
    assert.equal(svc.ehAnterior({ id: 'y', dataVenda: D('2026-11-20'), createdAt: new Date('2026-01-01') }, ref), false);
    assert.equal(svc.ehAnterior({ id: 'y', dataVenda: D('2026-11-10'), createdAt: new Date('2026-11-09T09:00:00Z') }, ref), true);
    assert.equal(svc.ehAnterior({ id: 'y', dataVenda: D('2026-11-10'), createdAt: new Date('2026-11-09T11:00:00Z') }, ref), false);
});

// ───────────────────────── anexarEmPedidos (lote, Prisma falso) ─────────────────────────
test('anexarEmPedidos: NOVO, VOLTOU e habitual no mesmo pedido, com resumo', async () => {
    const banco = [
        ped(diasAtras(40), ['V', 'A']), ped(diasAtras(30), ['A']), ped(diasAtras(20), ['A', 'B']), ped(diasAtras(10), ['A']),
    ];
    const svc = carregar(banco);
    const p = atual(['A', 'V', 'N']);
    await svc.anexarEmPedidos([p]);
    assert.equal(p.itens[0].avisoCompra, null); // A: habitual
    assert.deepEqual(p.itens[1].avisoCompra, { situacao: 'VOLTOU', ultimaCompraEm: diasAtras(40), pedidosSemComprar: 3 });
    assert.deepEqual(p.itens[2].avisoCompra, { situacao: 'NOVO', ultimaCompraEm: null, pedidosSemComprar: null });
    assert.deepEqual(p.avisoCompra, { primeiroPedido: false, qtdNovo: 1, qtdVoltou: 1, janelaPedidos: 3 });
});

test('anexarEmPedidos: cliente sem nenhum pedido anterior → primeiroPedido, itens null', async () => {
    const svc = carregar([]);
    const p = atual(['A', 'B']);
    await svc.anexarEmPedidos([p]);
    assert.deepEqual(p.avisoCompra, { primeiroPedido: true, qtdNovo: 0, qtdVoltou: 0, janelaPedidos: 3 });
    assert.deepEqual(p.itens.map(i => i.avisoCompra), [null, null]);
});

test('anexarEmPedidos: cliente com menos de 3 pedidos — produto em algum deles é habitual; ausente é NOVO', async () => {
    const svc = carregar([ped(diasAtras(20), ['A']), ped(diasAtras(10), ['B'])]);
    const p = atual(['A', 'Z']);
    await svc.anexarEmPedidos([p]);
    assert.equal(p.itens[0].avisoCompra, null);
    assert.equal(p.itens[1].avisoCompra.situacao, 'NOVO');
});

test('anexarEmPedidos: o próprio pedido não conta como histórico dele mesmo (e pedidos posteriores também não)', async () => {
    const proprio = ped(diasAtras(5), ['N'], { id: 'MEU' });
    const posterior = ped(diasAtras(1), ['N']);
    const svc = carregar([ped(diasAtras(30), ['A']), proprio, posterior]);
    const p = { ...atual(['N']), id: 'MEU', dataVenda: proprio.dataVenda, createdAt: proprio.createdAt, statusEnvio: 'RECEBIDO' };
    await svc.anexarEmPedidos([p]);
    assert.equal(p.itens[0].avisoCompra.situacao, 'NOVO');
});

test('anexarEmPedidos: cancelado, excluído, bonificação e Kit Festa NÃO entram no histórico', async () => {
    const banco = [
        ped(diasAtras(50), ['A']),                                        // válido (único)
        ped(diasAtras(40), ['X'], { cancelado: true }),
        ped(diasAtras(30), ['X'], { statusEnvio: 'EXCLUIDO' }),
        ped(diasAtras(25), ['X'], { bonificacao: true }),
        ped(diasAtras(20), ['X'], { canalOrigem: 'KIT_FESTA' }),
    ];
    const svc = carregar(banco);
    const p = atual(['X', 'A']);
    await svc.anexarEmPedidos([p]);
    assert.equal(p.itens[0].avisoCompra.situacao, 'NOVO'); // X só existe em pedido inválido
    assert.equal(p.itens[1].avisoCompra, null);            // A (1 anterior válido) é habitual
});

test('anexarEmPedidos: pedido ESPECIAL e canal do Site contam no histórico (canalOrigem null não é cortado pelo `not`)', async () => {
    const svc = carregar([ped(diasAtras(20), ['A'], { especial: true }), ped(diasAtras(10), ['B'], { canalOrigem: 'SITE_CONGELADOS' }), ped(diasAtras(5), ['C'], { canalOrigem: null })]);
    const p = atual(['A', 'B', 'C']);
    await svc.anexarEmPedidos([p]);
    assert.deepEqual(p.itens.map(i => i.avisoCompra), [null, null, null]);
});

test('anexarEmPedidos: fora do alvo → avisoCompra null (bonificação, Kit Festa, cancelado, já entregue, sem cliente, sem itens)', async () => {
    const consultas = [];
    const svc = carregar([ped(diasAtras(20), ['A'])], consultas);
    const casos = [
        atual(['Z'], { bonificacao: true }), atual(['Z'], { canalOrigem: 'KIT_FESTA' }), atual(['Z'], { cancelado: true }),
        atual(['Z'], { statusEntrega: 'ENTREGUE' }), atual(['Z'], { clienteId: null }), atual([]),
    ];
    await svc.anexarEmPedidos(casos);
    for (const c of casos) {
        assert.equal(c.avisoCompra, null);
        c.itens.forEach(i => assert.equal(i.avisoCompra, null));
    }
    assert.equal(consultas.length, 0, 'nada alvo → nenhuma consulta ao banco');
});

test('anexarEmPedidos: LOTE — vários pedidos e clientes = só 2 consultas (pedido + itens), sem N+1', async () => {
    const consultas = [];
    const banco = [
        ped(diasAtras(20), ['A']),
        { ...ped(diasAtras(20), ['A']), clienteId: 'C2' },
    ];
    const svc = carregar(banco, consultas);
    const lista = [atual(['A']), atual(['Z']), { ...atual(['A']), clienteId: 'C2' }];
    await svc.anexarEmPedidos(lista);
    assert.equal(consultas.length, 2);
    assert.deepEqual(consultas[0][1].clienteId.in.sort(), ['C1', 'C2']);
    assert.deepEqual(consultas[1][2].in.sort(), ['A', 'Z'], 'itens só dos produtos presentes nos pedidos-alvo');
    assert.deepEqual(lista[0].avisoCompra.qtdNovo, 0);
    assert.deepEqual(lista[1].avisoCompra.qtdNovo, 1);
    assert.deepEqual(lista[2].avisoCompra.qtdNovo, 0);
});

test('anexarEmPedidos: histórico limitado a 18 meses (where dataVenda >= corte)', async () => {
    const consultas = [];
    const svc = carregar([ped(diasAtras(20), ['A'])], consultas);
    await svc.anexarEmPedidos([atual(['A'])]);
    const corte = consultas[0][1].dataVenda.gte;
    const meses = (Date.now() - corte.getTime()) / (30.44 * 864e5);
    assert.ok(Math.abs(meses - svc.HISTORICO_MESES) < 0.2, `corte ~${svc.HISTORICO_MESES} meses (deu ${meses.toFixed(2)})`);
    assert.deepEqual(consultas[0][1].statusEnvio.in, ['ABERTO', 'ENVIAR', 'SINCRONIZANDO', 'RECEBIDO', 'ERRO']);
});

// ───────────────────────── anexarNaFila ─────────────────────────
function pedidoFila(prods, extra = {}) {
    return {
        id: `f${++seq}`, status: 'AGUARDANDO', pedidoId: null,
        congeladosCliente: { clienteUuid: 'C1' },
        itens: prods.map(pid => ({ congeladosProduto: pid ? { produtoId: pid } : null })),
        ...extra,
    };
}

test('anexarNaFila: NOVO / VOLTOU / habitual por item; só pendentes; visitante sem cadastro = null', async () => {
    const banco = [ped(diasAtras(40), ['V']), ped(diasAtras(30), ['A']), ped(diasAtras(20), ['A']), ped(diasAtras(10), ['A'])];
    const svc = carregar(banco);
    const pend = pedidoFila(['A', 'V', 'N', null]);
    const convertido = pedidoFila(['N'], { status: 'CONVERTIDO' });
    const semCadastro = pedidoFila(['N'], { congeladosCliente: { clienteUuid: null } });
    await svc.anexarNaFila([pend, convertido, semCadastro], p => ['AGUARDANDO', 'PENDENTE_CADASTRO'].includes(p.status));
    assert.equal(pend.itens[0].avisoCompra, null);
    assert.deepEqual(pend.itens[1].avisoCompra, { situacao: 'VOLTOU', ultimaCompraEm: diasAtras(40), pedidosSemComprar: 3 });
    assert.equal(pend.itens[2].avisoCompra.situacao, 'NOVO');
    assert.equal(pend.itens[3].avisoCompra, null); // item sem produto vinculado
    assert.deepEqual(pend.avisoCompra, { primeiroPedido: false, qtdNovo: 1, qtdVoltou: 1, janelaPedidos: 3 });
    assert.equal(convertido.avisoCompra, null);
    assert.equal(semCadastro.avisoCompra, null);
    assert.equal(semCadastro.itens[0].avisoCompra, null);
});

test('anexarNaFila: cliente sem histórico → primeiroPedido; Pedido já gerado dessa fila não conta como histórico', async () => {
    const gerado = ped(diasAtras(2), ['N'], { id: 'GERADO' });
    const svc = carregar([gerado]);
    const p = pedidoFila(['N'], { pedidoId: 'GERADO' });
    await svc.anexarNaFila([p]);
    assert.equal(p.avisoCompra.primeiroPedido, true);
    assert.equal(p.itens[0].avisoCompra, null);
});

// ───────────────────────── regras novas (revisão 12/2026) ─────────────────────────
test('ABERTO conta no histórico (pedido aprovado e ainda não enviado / revertido para ABERTO)', async () => {
    const svc = carregar([ped(diasAtras(10), ['A', 'N'], { statusEnvio: 'ABERTO' })]);
    const p = atual(['A', 'N']);
    await svc.anexarEmPedidos([p]);
    assert.equal(p.avisoCompra.primeiroPedido, false);
    assert.deepEqual(p.itens.map(i => i.avisoCompra), [null, null]);
});

test('ABERTO conta, mas EXCLUIDO continua fora', async () => {
    const svc = carregar([ped(diasAtras(10), ['N'], { statusEnvio: 'EXCLUIDO' })]);
    const p = atual(['N']);
    await svc.anexarEmPedidos([p]);
    assert.equal(p.avisoCompra.primeiroPedido, true);
});

test('histórico entregue fora de ordem pelo banco: ordena por data (mais recente primeiro)', async () => {
    const banco = [ped(diasAtras(10), ['A']), ped(diasAtras(40), ['V']), ped(diasAtras(20), ['A']), ped(diasAtras(30), ['A'])]; // desordenado
    const svc = carregar(banco);
    const p = atual(['V']);
    await svc.anexarEmPedidos([p]);
    assert.deepEqual(p.itens[0].avisoCompra, { situacao: 'VOLTOU', ultimaCompraEm: diasAtras(40), pedidosSemComprar: 3 });
});

test('dois pedidos no MESMO dia: o DIA empata e o createdAt decide (hora artificial da dataVenda não conta)', async () => {
    const dia1 = diasAtras(5);
    // A foi lançado 'depois' mas com dataVenda 00:00Z; B tem dataVenda 12:00Z e foi criado ANTES de A
    const a = ped(dia1, ['X'], { id: 'A', dataVenda: new Date(`${dia1}T00:00:00.000Z`), createdAt: new Date(`${dia1}T15:00:00.000Z`) });
    const b = ped(dia1, ['Y'], { id: 'B', dataVenda: new Date(`${dia1}T12:00:00.000Z`), createdAt: new Date(`${dia1}T09:00:00.000Z`) });
    const svc = carregar([a, b]);
    const ehA = { id: 'A', dataVenda: a.dataVenda, createdAt: a.createdAt };
    assert.equal(svc.ehAnterior(b, ehA), true, 'B (criado antes) é anterior a A');
    const ehB = { id: 'B', dataVenda: b.dataVenda, createdAt: b.createdAt };
    assert.equal(svc.ehAnterior(a, ehB), false, 'A (criado depois) NÃO é anterior a B');
    // ordenação do histórico usa o mesmo critério
    const ord = svc.historicoAnterior([a, b], null);
    assert.deepEqual(ord.map(x => x.id), ['A', 'B'], 'mais recente (createdAt) primeiro dentro do mesmo dia');
    // fim a fim: avaliando A, só B é anterior → X é NOVO e Y habitual
    const pa = { ...atual(['X', 'Y']), id: 'A', dataVenda: a.dataVenda, createdAt: a.createdAt, statusEnvio: 'RECEBIDO' };
    await svc.anexarEmPedidos([pa]);
    assert.equal(pa.itens[0].avisoCompra.situacao, 'NOVO');
    assert.equal(pa.itens[1].avisoCompra, null);
});

test('produto duplicado no pedido: conta 1 no resumo, mas cada linha recebe o aviso', async () => {
    const svc = carregar([ped(diasAtras(10), ['A'])]);
    const p = atual(['N', 'N', 'A']);
    await svc.anexarEmPedidos([p]);
    assert.equal(p.itens[0].avisoCompra.situacao, 'NOVO');
    assert.equal(p.itens[1].avisoCompra.situacao, 'NOVO');
    assert.equal(p.avisoCompra.qtdNovo, 1);
    const r = svc.avaliar(['V', 'V'], [h('2026-11-20', 'A'), h('2026-11-10', 'A'), h('2026-11-01', 'A'), h('2026-10-01', 'V')]);
    assert.equal(r.resumo.qtdVoltou, 1);
});

test('filtro por produtoId não altera o resultado: produto de OUTRO pedido/cliente da página não interfere em "1º pedido" nem na janela dos 3', async () => {
    const consultas = [];
    // C1 só comprou 'Q' (produto que NÃO está em nenhum pedido-alvo da página) em 4 pedidos; 'A' há muito tempo
    const banco = [
        ped(diasAtras(60), ['A']), ped(diasAtras(30), ['Q']), ped(diasAtras(20), ['Q']), ped(diasAtras(10), ['Q']),
        { ...ped(diasAtras(15), ['Q']), clienteId: 'C3' },   // C3: só tem pedido com produto fora do filtro
    ];
    const svc = carregar(banco, consultas);
    const p1 = atual(['A']);                                  // 'A' saiu da janela dos 3 → VOLTOU (pedidosSemComprar 3)
    const p3 = { ...atual(['A']), clienteId: 'C3' };          // C3 tem pedido (de 'Q') → NÃO é 1º pedido; A é NOVO
    await svc.anexarEmPedidos([p1, p3]);
    assert.deepEqual(consultas[1][2].in, ['A'], 'itens filtrados só por A');
    assert.deepEqual(p1.itens[0].avisoCompra, { situacao: 'VOLTOU', ultimaCompraEm: diasAtras(60), pedidosSemComprar: 3 });
    assert.equal(p3.avisoCompra.primeiroPedido, false);
    assert.equal(p3.itens[0].avisoCompra.situacao, 'NOVO');
    // mesmo resultado que sem filtro (todos os produtos presentes): janela dos 3 inclui os pedidos de Q
    const svc2 = carregar(banco);
    const p1b = atual(['A', 'Q']);
    await svc2.anexarEmPedidos([p1b]);
    assert.equal(p1b.itens[0].avisoCompra.situacao, 'VOLTOU');
    assert.equal(p1b.itens[1].avisoCompra, null);
});

test('prazo estourado: devolve avisoCompra null, sem lançar, e loga [AvisoCompra] prazo estourado', async () => {
    const svc = carregar([ped(diasAtras(10), ['A'])], [], { atrasoMs: 150 });
    const logs = [];
    const warn = console.warn; console.warn = (...a) => logs.push(a.join(' '));
    try {
        const p = atual(['N']);
        const fila = pedidoFila(['N']);
        await svc.anexarEmPedidos([p], { prazoMs: 20 });
        await svc.anexarNaFila([fila], () => true, { prazoMs: 20 });
        assert.equal(p.avisoCompra, null);
        assert.equal(p.itens[0].avisoCompra, null);
        assert.equal(fila.avisoCompra, null);
        assert.equal(fila.itens[0].avisoCompra, null);
    } finally { console.warn = warn; }
    assert.ok(logs.some(l => l.includes('[AvisoCompra] prazo estourado')), 'logou o estouro');
    await espera(200); // deixa a promise perdedora terminar: não pode gerar unhandled rejection
});

test('prazo estourado + falha tardia do banco: sem unhandled rejection', async () => {
    const svc = carregar([], [], { atrasoMs: 80, falha: true });
    const naoTratadas = [];
    const h = (e) => naoTratadas.push(e);
    process.on('unhandledRejection', h);
    const warn = console.warn; console.warn = () => {};
    try {
        const p = atual(['N']);
        await svc.anexarEmPedidos([p], { prazoMs: 10 });
        assert.equal(p.avisoCompra, null);
        await espera(200);
    } finally { console.warn = warn; process.off('unhandledRejection', h); }
    assert.deepEqual(naoTratadas, []);
});
