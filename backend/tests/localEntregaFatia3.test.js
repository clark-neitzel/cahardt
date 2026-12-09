// Fatia 3 do Local de entrega (escritório, Delivery e carga) — tudo com o prisma simulado (sem banco).
//   • ligadoEm interno (ligação parcial, carimbo preguiçoso) e "falta escolher" só com a data da ligação
//   • anexarSeLigado: flag desligada = nenhuma consulta nova, resposta idêntica
//   • trava de carga (bloqueadosParaEmbarque) nos 4 caminhos, com a checagem ANTES do `continue` do FATURADO
//   • Delivery recusa tirar da etapa PEDIDO quando falta escolher o local
//   • aprovação da fila (gravarDaFila), busca pela cidade da entrega, histórico (AuditLog) de cada troca
process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-de-teste-local-entrega';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const prisma = require('../config/database');
const svc = require('../services/localEntregaService');
const embarquesRouter = require('../routes/embarques');
const { bloqueadosParaEmbarque } = embarquesRouter;
const deliveryService = require('../services/deliveryService');
const pedidoService = require('../services/pedidoService');
const conferenciaCarga = require('../services/conferenciaCargaService');
const { faltaEscolherLocal } = (() => { // não é exportada: testada pelo resolvedor
    const { resolverLocalEntrega } = require('../utils/enderecoEntrega');
    return { faltaEscolherLocal: (args) => resolverLocalEntrega(args).faltaEscolher === true };
})();

// ── dados ────────────────────────────────────────────────────────────────────
const LIGADO = { editor: true, exibir: true, operacao: true, mapa: true, ligadoEm: '2026-12-08T12:00:00.000Z' };
const DESLIGADO = { editor: false, exibir: false, operacao: false, mapa: false };

const cliente = (id, extra = {}) => ({ UUID: id, Nome: `Nome ${id}`, NomeFantasia: `Fantasia ${id}`, End_Logradouro: 'Rua A', End_Numero: '1', End_Bairro: 'Centro', End_Cidade: 'Araquari', End_Estado: 'SC', End_CEP: '89245-000', End_Complemento: null, Ponto_GPS: '-26.3,-48.7', ...extra });
const CLIENTES = [cliente('cA'), cliente('cB')];
// A loja de B vale desde 05/12; o recurso foi ligado em 08/12 12:00Z
const LOJA_B = { clienteUuid: 'cB', ativo: true, logradouro: 'Rua L', numero: '10', cidade: 'Joinville', estado: 'SC', pontoGps: '-26.3,-48.8', ativadoEm: new Date('2026-12-05T00:00:00Z'), createdAt: new Date('2026-12-05T00:00:00Z') };

const pedido = (id, numero, clienteId, extra = {}) => ({
    id, numero, clienteId, embarqueId: null, situacaoCA: 'FATURADO', statusEnvio: 'RECEBIDO', especial: false, bonificacao: false,
    cancelado: false, devolucaoFinalizada: false, statusEntrega: 'PENDENTE', createdAt: new Date('2026-12-09T10:00:00Z'), dataVenda: new Date('2026-12-10T12:00:00Z'),
    cliente: { UUID: clienteId, NomeFantasia: `Fantasia ${clienteId}`, Nome: `Nome ${clienteId}`, End_Cidade: 'Araquari' },
    ...extra,
});
const PEDIDOS = () => [
    pedido('pFalta', 1001, 'cB'),                                                          // com loja, sem escolha, criado DEPOIS da ligação
    pedido('pAntigo', 1002, 'cB', { createdAt: new Date('2026-12-06T10:00:00Z') }),        // aberto entre a loja e a ligação -> continua no cadastro
    pedido('pSemLoja', 1003, 'cA'),                                                         // cliente sem loja
    pedido('pCad', 1004, 'cB'),                                                             // escolheu Cadastro
    pedido('pEsp', 1005, 'cB', { especial: true, situacaoCA: null }),                       // especial aprovado, sem escolha
];
const PED_LOCAIS = () => [{ pedidoId: 'pCad', modo: 'CADASTRO' }];

// Simula o banco: devolve cópias NOVAS a cada consulta (o carregador muta os objetos) e conta as consultas
function montar({ config = LIGADO, pedidos = PEDIDOS(), pedLocais = PED_LOCAIS(), lojas = [LOJA_B] } = {}) {
    const consultas = { pedido: 0, pedidoLocal: 0, clienteLocal: 0, cliente: 0, kit: 0, appConfig: 0 };
    const orig = {};
    const trocar = (obj, nome, fn) => { (orig[nome] = orig[nome] || []).push([obj, nome, obj[nome]]); obj[nome] = fn; };
    const clone = (o) => ({ ...o, cliente: o.cliente ? { ...o.cliente } : o.cliente });
    const estado = { config, upserts: [] };
    svc._limparCacheConfig();
    trocar(prisma.appConfig, 'findUnique', async () => { consultas.appConfig++; return estado.config ? { value: estado.config } : null; });
    trocar(prisma.appConfig, 'upsert', async ({ update }) => { estado.upserts.push(update.value); estado.config = update.value; return {}; });
    trocar(prisma.pedido, 'findMany', async ({ where }) => {
        consultas.pedido++;
        const ids = where && where.id && where.id.in;
        return pedidos.filter((p) => !ids || ids.includes(p.id)).map(clone);
    });
    trocar(prisma.pedidoLocalEntrega, 'findMany', async () => { consultas.pedidoLocal++; return pedLocais.map((l) => ({ ...l })); });
    trocar(prisma.clienteLocalEntrega, 'findMany', async () => { consultas.clienteLocal++; return lojas.map((l) => ({ ...l })); });
    trocar(prisma.cliente, 'findMany', async () => { consultas.cliente++; return CLIENTES.map((c) => ({ ...c })); });
    trocar(prisma.kitFestaPedido, 'findMany', async () => { consultas.kit++; return []; });
    const restaurar = () => { for (const lista of Object.values(orig)) for (const [obj, nome, fn] of lista.reverse()) obj[nome] = fn; svc._limparCacheConfig(); };
    return { consultas, estado, restaurar, trocar };
}

// ── lerConfigInterna / ligadoEm ──────────────────────────────────────────────

test('ligação PARCIAL: a config interna mantém o ligadoEm (a pública continua escondendo); sem as três ligadas nada é anexado', async () => {
    const h = montar({ config: { ...LIGADO, mapa: false } });
    try {
        assert.equal((await svc.lerConfigInterna()).ligadoEm, LIGADO.ligadoEm);
        assert.equal('ligadoEm' in await svc.lerConfig(), false);
        const lista = PEDIDOS();
        const antes = JSON.stringify(lista);
        const q0 = { ...h.consultas };
        assert.equal(await svc.anexarSeLigado(lista), lista);
        assert.equal(JSON.stringify(lista), antes);
        assert.deepEqual([h.consultas.pedidoLocal, h.consultas.clienteLocal, h.consultas.cliente, h.consultas.kit], [q0.pedidoLocal, q0.clienteLocal, q0.cliente, q0.kit]);
    } finally { h.restaurar(); }
});

test('ligadoEm interno: pedido criado ENTRE a loja e a ligação não vira "falta" mesmo com ligação parcial (corte = max(loja, ligadoEm))', async () => {
    const { resolverLocalEntrega } = require('../utils/enderecoEntrega');
    const parcial = { ...LIGADO, mapa: false };
    // com ligação parcial `anexarSeLigado` nem anexa; o corte é conferido no resolvedor com a config interna completa
    const r = resolverLocalEntrega({ cliente: cliente('cB'), clienteLocal: LOJA_B, pedido: PEDIDOS()[1], config: parcial, pedidoLocal: { modo: 'AVULSO', enderecoTexto: 'Rua Solta, 5' } });
    assert.equal(r.origem, 'CADASTRO'); // avulso SEM cidade em pedido anterior à ligação não vira destino
});

test('carimbo preguiçoso: as três ligadas direto no banco, sem ligadoEm -> carimba na 1ª leitura (uma vez só)', async () => {
    const h = montar({ config: { editor: true, exibir: true, operacao: true, mapa: true } });
    try {
        const c = await svc.lerConfigInterna();
        assert.equal(h.estado.upserts.length, 1);
        assert.ok(Number.isFinite(Date.parse(c.ligadoEm)));
        svc._limparCacheConfig();
        const c2 = await svc.lerConfigInterna();
        assert.equal(h.estado.upserts.length, 1); // já tinha: não carimba de novo
        assert.equal(c2.ligadoEm, c.ligadoEm);
    } finally { h.restaurar(); }
});

test('carimbo preguiçoso que FALHA: segue sem ligadoEm e ninguém fica em "falta escolher" (pior caso = nada trava)', async () => {
    const h = montar({ config: { editor: true, exibir: true, operacao: true, mapa: true } });
    h.trocar(prisma.appConfig, 'upsert', async () => { throw new Error('banco lento'); });
    try {
        const lista = PEDIDOS();
        await svc.anexarSeLigado(lista);
        assert.equal(lista.some((p) => p.localEntrega && p.localEntrega.faltaEscolher), false);
        assert.deepEqual(await bloqueadosParaEmbarque(['pFalta']), []);
    } finally { h.restaurar(); }
});

test('faltaEscolherLocal só é true com ligadoEm válido (sem a data = "não sei" = não falta)', () => {
    const base = { cliente: cliente('cB'), clienteLocal: LOJA_B, pedido: PEDIDOS()[0] };
    assert.equal(faltaEscolherLocal({ ...base, config: LIGADO }), true);
    const { ligadoEm, ...semData } = LIGADO; // eslint-disable-line no-unused-vars
    assert.equal(faltaEscolherLocal({ ...base, config: semData }), false);
    assert.equal(faltaEscolherLocal({ ...base, config: { ...LIGADO, ligadoEm: 'lixo' } }), false);
});

// ── anexarSeLigado ───────────────────────────────────────────────────────────

test('anexarSeLigado: flag DESLIGADA = mesmo array, sem campo novo e SEM nenhuma consulta além da config', async () => {
    const h = montar({ config: DESLIGADO });
    try {
        const lista = PEDIDOS();
        const antes = JSON.stringify(lista);
        const r = await svc.anexarSeLigado(lista, { marcarOutraLoja: true });
        assert.equal(r, lista);
        assert.equal(JSON.stringify(lista), antes);
        assert.deepEqual([h.consultas.pedido, h.consultas.pedidoLocal, h.consultas.clienteLocal, h.consultas.cliente, h.consultas.kit], [0, 0, 0, 0, 0]);
    } finally { h.restaurar(); }
});

test('anexarSeLigado: ligada marca só quem falta; "clienteTemOutraLoja" só no detalhe e só com loja', async () => {
    const h = montar();
    try {
        const lista = PEDIDOS();
        await svc.anexarSeLigado(lista);
        const porId = Object.fromEntries(lista.map((p) => [p.id, p]));
        assert.equal(porId.pFalta.localEntrega.faltaEscolher, true);
        assert.equal('localEntrega' in porId.pAntigo, false);   // anterior à ligação: entra normal
        assert.equal('localEntrega' in porId.pSemLoja, false);  // cliente sem loja: idêntico
        assert.equal('localEntrega' in porId.pCad, false);      // escolheu o cadastro
        assert.equal(porId.pEsp.localEntrega.faltaEscolher, true);
        assert.equal(lista.some((p) => 'clienteTemOutraLoja' in p), false); // lista/cards nunca ganham o campo

        const detB = PEDIDOS()[3]; // escolheu Cadastro, mas o cliente TEM loja -> botão "Alterar local"
        const detA = PEDIDOS()[2];
        await svc.anexarSeLigado(detB, { marcarOutraLoja: true });
        await svc.anexarSeLigado(detA, { marcarOutraLoja: true });
        assert.equal(detB.clienteTemOutraLoja, true);
        assert.equal('clienteTemOutraLoja' in detA, false);
    } finally { h.restaurar(); }
});

test('anexarSeLigado: erro de leitura — telas seguem sem o campo; a trava (propagar) falha FECHADA', async () => {
    const h = montar();
    h.trocar(prisma.clienteLocalEntrega, 'findMany', async () => { throw new Error('banco fora'); });
    const log = console.error; console.error = () => {};
    try {
        const lista = PEDIDOS();
        assert.equal(await svc.anexarSeLigado(lista), lista);
        assert.equal(lista.some((p) => 'localEntrega' in p), false);
        await assert.rejects(() => svc.anexarSeLigado(PEDIDOS(), { propagar: true }), /banco fora/);
    } finally { console.error = log; h.restaurar(); }
});

// ── trava de carga ───────────────────────────────────────────────────────────

test('bloqueadosParaEmbarque: "falta escolher" é recusado (mesmo FATURADO e especial aprovado); antigo, sem loja e com escolha entram', async () => {
    const h = montar();
    try {
        const r = await bloqueadosParaEmbarque(['pFalta', 'pAntigo', 'pSemLoja', 'pCad', 'pEsp']);
        assert.deepEqual(r.map((b) => [b.pedido, b.motivo]), [
            ['#1001', 'falta escolher o local de entrega'],
            ['ZZ#1005', 'falta escolher o local de entrega'],
        ]);
    } finally { h.restaurar(); }
});

test('bloqueadosParaEmbarque: depois de escolher o local o pedido entra; flag desligada = nenhuma consulta nova e nada recusado', async () => {
    let h = montar({ pedLocais: [{ pedidoId: 'pFalta', modo: 'CADASTRO' }] });
    try { assert.deepEqual(await bloqueadosParaEmbarque(['pFalta']), []); } finally { h.restaurar(); }

    h = montar({ config: DESLIGADO });
    try {
        assert.deepEqual(await bloqueadosParaEmbarque(['pFalta', 'pEsp']), []);
        assert.deepEqual([h.consultas.pedidoLocal, h.consultas.clienteLocal, h.consultas.cliente, h.consultas.kit], [0, 0, 0, 0]);
        assert.equal(h.consultas.pedido, 1); // só a consulta que a função já fazia
    } finally { h.restaurar(); }
});

test('bloqueadosParaEmbarque: UMA leitura em lote (sem N+1) e erro de leitura propaga (não deixa passar)', async () => {
    let h = montar();
    try {
        await bloqueadosParaEmbarque(['pFalta', 'pAntigo', 'pSemLoja', 'pCad', 'pEsp']);
        assert.deepEqual([h.consultas.pedidoLocal, h.consultas.clienteLocal, h.consultas.cliente, h.consultas.kit], [1, 1, 1, 1]);
    } finally { h.restaurar(); }
    h = montar();
    h.trocar(prisma.pedidoLocalEntrega, 'findMany', async () => { throw new Error('banco fora'); });
    try { await assert.rejects(() => bloqueadosParaEmbarque(['pFalta']), /banco fora/); } finally { h.restaurar(); }
});

test('aplicar-divisão (cargasPermitidas): pedido que já está numa carga do arranjo e falta escolher também é recusado', async () => {
    const h = montar({ pedidos: [pedido('pFalta', 1001, 'cB', { embarqueId: 'E1' }), pedido('pOk', 1003, 'cA', { embarqueId: 'E1' })] });
    try {
        const r = await bloqueadosParaEmbarque(['pFalta', 'pOk'], { cargasPermitidas: new Set(['E1']) });
        assert.deepEqual(r.map((b) => [b.pedido, b.motivo]), [['#1001', 'falta escolher o local de entrega']]);
    } finally { h.restaurar(); }
});

test('doca (conferenciaCargaService): pedido solto que falta escolher aparece como "não pode ser adicionado"', async () => {
    const h = montar();
    const solto = { id: 'pFalta', numero: 100, especial: true, bonificacao: false, embarqueId: null, nfeChave: null, nfeNumero: null, statusEntrega: 'PENDENTE', cargaConferidaEm: null, cliente: { UUID: 'cB', NomeFantasia: 'Fantasia cB', Nome: 'Nome cB', End_Cidade: 'Araquari' } };
    h.trocar(prisma.pedido, 'findFirst', async () => solto);
    h.trocar(prisma.pedido, 'count', async () => 0);
    h.trocar(prisma.amostra, 'count', async () => 0);
    try {
        const r = await conferenciaCarga.biparNaCarga({ embarqueId: 'E1', texto: 'ZZ100', usuario: { id: 'u', nome: 'U' } });
        assert.equal(r.resultado, 'FORA_DA_CARGA');
        assert.equal(r.podeAdicionar, false);
        assert.equal(r.motivoBloqueio, 'falta escolher o local de entrega');
        assert.match(r.mensagem, /não pode ser adicionado/);
    } finally { h.restaurar(); }
});

// rotas HTTP: criar carga, adicionar pedidos, e as listas que alimentam a tela
async function comServidor(fn) {
    const app = express();
    app.use(express.json());
    app.use('/api/embarques', embarquesRouter);
    const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const chamar = async (metodo, caminho, body) => {
        const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/embarques${caminho}`, {
            method: metodo,
            headers: { Authorization: `Bearer ${jwt.sign({ id: 'admin' }, process.env.JWT_SECRET)}`, 'Content-Type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined,
        });
        return { status: r.status, texto: await r.text() };
    };
    try { await fn(chamar); } finally { srv.close(); }
}

function authFalsa(h) {
    h.trocar(prisma.vendedor, 'findUnique', async ({ where }) => ({ id: where.id, nome: where.id, ativo: true, permissoes: { admin: true } }));
    h.trocar(prisma.separacaoCargaConclusao, 'findFirst', async () => null);
    h.trocar(prisma.deliveryStatus, 'findMany', async () => []);
}

test('POST /embarques e POST /embarques/:id/pedidos recusam pedido que falta escolher (400) — e o que já escolheu passa da trava', async () => {
    const h = montar();
    authFalsa(h);
    try {
        await comServidor(async (chamar) => {
            let r = await chamar('POST', '/', { dataSaida: '2026-12-10', responsavelId: 'r1', pedidosIds: ['pFalta'] });
            assert.equal(r.status, 400);
            assert.match(JSON.parse(r.texto).error, /Não dá para embarcar: #1001 \(falta escolher o local de entrega\)/);
            r = await chamar('POST', '/E1/pedidos', { pedidosIds: ['pFalta', 'pSemLoja'] });
            assert.equal(r.status, 400);
            assert.match(JSON.parse(r.texto).error, /#1001 \(falta escolher o local de entrega\)/);
            assert.doesNotMatch(r.texto, /#1003/);
        });
    } finally { h.restaurar(); }
});

test('GET /embarques/pedidos-disponiveis: desligado = resposta idêntica à de hoje; ligado = "falta" aparece TRAVADO na lista (não some)', async () => {
    const cru = JSON.stringify(PEDIDOS().map((p) => ({ ...p, vendedor: { nome: 'V' }, itens: [] })));
    const comExtras = () => PEDIDOS().map((p) => ({ ...p, vendedor: { nome: 'V' }, itens: [] }));
    let h = montar({ config: DESLIGADO, pedidos: comExtras() });
    authFalsa(h);
    try {
        await comServidor(async (chamar) => {
            const r = await chamar('GET', '/pedidos-disponiveis');
            assert.equal(r.status, 200);
            assert.equal(r.texto, cru); // byte a byte o que `res.json(pedidosLivres)` devolvia
        });
    } finally { h.restaurar(); }

    h = montar({ pedidos: comExtras() });
    authFalsa(h);
    try {
        await comServidor(async (chamar) => {
            const lista = JSON.parse((await chamar('GET', '/pedidos-disponiveis')).texto);
            assert.equal(lista.length, 5); // ninguém sumiu
            const por = Object.fromEntries(lista.map((p) => [p.id, p]));
            assert.equal(por.pFalta.localEntrega.faltaEscolher, true);
            assert.equal('localEntrega' in por.pSemLoja, false);
            assert.equal('localEntrega' in por.pAntigo, false);
        });
    } finally { h.restaurar(); }
});

// ── Delivery ─────────────────────────────────────────────────────────────────

function simularDelivery(h, etapaAtual = 'PEDIDO') {
    h.trocar(deliveryService, 'permissaoDoUsuario', async () => ({ podeVer: true, admin: true, etapasPermitidas: [] }));
    h.trocar(prisma.deliveryStatus, 'findUnique', async ({ where }) => ({ pedidoId: where.pedidoId, etapa: etapaAtual, silenciarWhatsapp: false }));
    h.trocar(prisma.pedido, 'findUnique', async ({ where }) => {
        const p = PEDIDOS().find((x) => x.id === where.id);
        return p && { situacaoCA: 'FATURADO', cancelado: false, statusEnvio: 'RECEBIDO', devolucaoFinalizada: false, embarqueId: null, statusEntrega: 'PENDENTE', clienteId: p.clienteId };
    });
    h.trocar(prisma, '$transaction', async () => { throw new Error('PASSOU_DA_TRAVA'); });
}

test('Delivery moverEtapa: pedido que falta escolher NÃO sai de "Pedido" (409 LOCAL_NAO_ESCOLHIDO), mesmo com o card velho na tela', async () => {
    const h = montar();
    simularDelivery(h);
    const log = console.error; console.error = () => {};
    try {
        for (const destino of ['PRODUCAO', 'SAINDO', 'ENTREGUE']) {
            await assert.rejects(
                () => deliveryService.moverEtapa({ pedidoId: 'pFalta', novaEtapa: destino, user: { id: 'u' } }),
                (e) => e.codigo === 'LOCAL_NAO_ESCOLHIDO' && e.statusHttp === 409 && /Escolha o local de entrega/.test(e.message),
                destino,
            );
        }
        // quem não falta (sem loja, antigo, com escolha) passa da trava (o stub da transação corta logo depois)
        for (const id of ['pSemLoja', 'pAntigo', 'pCad']) {
            await assert.rejects(() => deliveryService.moverEtapa({ pedidoId: id, novaEtapa: 'PRODUCAO', user: { id: 'u' } }), /PASSOU_DA_TRAVA/, id);
        }
    } finally { console.error = log; h.restaurar(); }
});

test('Delivery moverEtapa: flag desligada não consulta nada; só SAIR de "Pedido" é travado (voltar etapa segue livre)', async () => {
    let h = montar({ config: DESLIGADO });
    simularDelivery(h);
    try {
        await assert.rejects(() => deliveryService.moverEtapa({ pedidoId: 'pFalta', novaEtapa: 'PRODUCAO', user: { id: 'u' } }), /PASSOU_DA_TRAVA/);
        assert.deepEqual([h.consultas.pedidoLocal, h.consultas.clienteLocal, h.consultas.cliente], [0, 0, 0]);
    } finally { h.restaurar(); }
    h = montar();
    simularDelivery(h, 'PRODUCAO');
    try { await assert.rejects(() => deliveryService.moverEtapa({ pedidoId: 'pFalta', novaEtapa: 'PEDIDO', user: { id: 'u' } }), /PASSOU_DA_TRAVA/); } finally { h.restaurar(); }
});

// ── aprovação da fila (congelados) ───────────────────────────────────────────

// pedido novo, banco de "escolha do pedido" em memória
function simularGravacao(h, { loja = LOJA_B } = {}) {
    const st = { linha: null, logs: [] };
    h.trocar(prisma.pedido, 'findUnique', async () => ({ id: 'pNovo', clienteId: 'cB', cancelado: false, statusEntrega: 'PENDENTE', statusEnvio: 'ABERTO', devolucaoFinalizada: false }));
    h.trocar(prisma.clienteLocalEntrega, 'findUnique', async () => (loja ? { ...loja } : null));
    h.trocar(prisma.pedidoLocalEntrega, 'findUnique', async () => (st.linha ? { ...st.linha } : null));
    h.trocar(prisma.pedidoLocalEntrega, 'create', async ({ data }) => { st.linha = { ...data, updatedAt: new Date() }; return st.linha; });
    h.trocar(prisma.pedidoLocalEntrega, 'updateMany', async ({ data }) => { st.linha = { ...st.linha, ...data, updatedAt: new Date() }; return { count: 1 }; });
    h.trocar(prisma.pedidoLocalEntrega, 'deleteMany', async () => { const n = st.linha ? 1 : 0; st.linha = null; return { count: n }; });
    h.trocar(prisma.pedidoLocalEntrega, 'update', async ({ data }) => { st.linha = { ...st.linha, ...data }; return st.linha; });
    h.trocar(prisma.auditLog, 'create', async ({ data }) => { st.logs.push(data); return {}; });
    return st;
}
const fila = (extra = {}) => ({ createdAt: new Date('2026-12-09T09:00:00Z'), modo: 'entrega', localEntrega: null, ...extra });
const aprovar = (args) => svc.gravarDaFila({ pedidoId: 'pNovo', clienteUuid: 'cB', autor: { id: 'u1', nome: 'Marina' }, ...args });

test('aprovação da fila: fila ANTERIOR à loja/ligação -> CADASTRO gravado; fila posterior sem escolha -> não grava (vira "falta")', async () => {
    const h = montar();
    const st = simularGravacao(h);
    try {
        let r = await aprovar({ fila: fila({ createdAt: new Date('2026-12-06T09:00:00Z') }) }); // entre a loja (05/12) e a ligação (08/12)
        assert.deepEqual([r.gravou, r.modo, st.linha.modo], [true, 'CADASTRO', 'CADASTRO']);

        st.linha = null;
        r = await aprovar({ fila: fila() }); // posterior ao corte, sem escolha
        assert.deepEqual([r.gravou, st.linha], [false, null]);
    } finally { h.restaurar(); }
});

test('aprovação da fila: retirada -> CADASTRO (senão viraria "falta"); loja removida com escolha LOJA -> CADASTRO; AVULSO com cidade segue como veio', async () => {
    let h = montar();
    let st = simularGravacao(h);
    try {
        const r = await aprovar({ fila: fila({ modo: 'retirada' }) });
        assert.deepEqual([r.gravou, st.linha.modo], [true, 'CADASTRO']);
    } finally { h.restaurar(); }

    h = montar(); // flag ligada mas loja removida
    st = simularGravacao(h, { loja: null });
    try {
        const r = await aprovar({ fila: fila({ localEntrega: { modo: 'LOJA' } }) });
        assert.deepEqual([r.gravou, r.modo, st.linha.modo], [true, 'CADASTRO', 'CADASTRO']);
    } finally { h.restaurar(); }

    h = montar({ config: DESLIGADO }); // trouxe escolha: vale mesmo com a flag desligada
    st = simularGravacao(h, { loja: null });
    try {
        const r = await aprovar({ fila: fila({ localEntrega: { modo: 'AVULSO', endereco: { texto: 'Rua XV, 80', cidade: 'Joinville' } } }) });
        assert.deepEqual([r.gravou, r.modo, st.linha.modo, st.linha.cidade], [true, 'AVULSO', 'AVULSO', 'Joinville']);
    } finally { h.restaurar(); }
});

test('aprovação da fila: cliente sem loja e flag desligada não gravam nada (nem consultam a loja)', async () => {
    let h = montar();
    let st = simularGravacao(h, { loja: null });
    try {
        assert.equal((await aprovar({ fila: fila({ modo: 'retirada' }) })).gravou, false);
        assert.equal(st.linha, null);
    } finally { h.restaurar(); }

    h = montar({ config: DESLIGADO });
    st = simularGravacao(h);
    let consultouLoja = 0;
    h.trocar(prisma.clienteLocalEntrega, 'findUnique', async () => { consultouLoja++; return { ...LOJA_B }; });
    try {
        assert.equal((await aprovar({ fila: fila({ createdAt: new Date('2026-12-01T00:00:00Z') }) })).gravou, false);
        assert.deepEqual([st.linha, consultouLoja], [null, 0]);
    } finally { h.restaurar(); }
});

test('aprovação da fila: erro ao gravar PROPAGA para quem chama (adminAprovarPedido põe em try/catch e não desfaz a aprovação)', async () => {
    const h = montar();
    simularGravacao(h);
    h.trocar(prisma.pedidoLocalEntrega, 'create', async () => { throw new Error('banco lento'); });
    try { await assert.rejects(() => aprovar({ fila: fila({ modo: 'retirada' }) }), /banco lento/); } finally { h.restaurar(); }
    // o try/catch em volta da chamada está no código da aprovação
    const fonte = require('fs').readFileSync(require.resolve('../services/congeladosService'), 'utf8');
    const trecho = fonte.slice(fonte.indexOf("require('./localEntregaService').gravarDaFila"), fonte.indexOf("require('./localEntregaService').gravarDaFila") + 600);
    assert.match(fonte.slice(fonte.indexOf("require('./localEntregaService').gravarDaFila") - 200, fonte.indexOf("require('./localEntregaService').gravarDaFila")), /try \{/);
    assert.match(trecho, /catch \(leErr\)/);
});

// ── histórico de cada troca ──────────────────────────────────────────────────

test('AuditLog LOCAL_ENTREGA_PEDIDO: 1 linha por troca (antes/depois); reenvio idêntico e "limpar" sem nada não gravam', async () => {
    const h = montar();
    const st = simularGravacao(h);
    try {
        await svc.gravarDoPedido({ pedidoId: 'pNovo', modo: 'LOJA', autor: { id: 'u1', nome: 'Marina' } });
        assert.equal(st.logs.length, 1);
        assert.equal(st.logs[0].acao, 'LOCAL_ENTREGA_PEDIDO');
        assert.equal(st.logs[0].entidade, 'Pedido');
        assert.equal(st.logs[0].entidadeId, 'pNovo');
        assert.equal(st.logs[0].usuarioNome, 'Marina');
        let d = JSON.parse(st.logs[0].detalhes);
        assert.deepEqual([d.antes.modo, d.depois.modo, d.via], [null, 'LOJA', 'local-entrega']);

        await svc.gravarDoPedido({ pedidoId: 'pNovo', modo: 'LOJA', autor: { id: 'u1', nome: 'Marina' } }); // idêntico
        assert.equal(st.logs.length, 1);

        await svc.gravarDoPedido({ pedidoId: 'pNovo', modo: 'CADASTRO', autor: { id: 'u2', nome: 'Paulo' } });
        assert.equal(st.logs.length, 2);
        d = JSON.parse(st.logs[1].detalhes);
        assert.deepEqual([d.antes.modo, d.depois.modo], ['LOJA', 'CADASTRO']);

        assert.equal((await svc.limparDoPedido({ pedidoId: 'pNovo', autor: { id: 'u2', nome: 'Paulo' } })).limpo, true);
        assert.equal(st.logs.length, 3);
        d = JSON.parse(st.logs[2].detalhes);
        assert.deepEqual([d.antes.modo, d.depois.modo], ['CADASTRO', null]);

        assert.equal((await svc.limparDoPedido({ pedidoId: 'pNovo', autor: { id: 'u2', nome: 'Paulo' } })).limpo, false); // nada a limpar
        assert.equal(st.logs.length, 3);
    } finally { h.restaurar(); }
});

test('AuditLog: falha no log nunca desfaz a gravação', async () => {
    const h = montar();
    const st = simularGravacao(h);
    h.trocar(prisma.auditLog, 'create', async () => { throw new Error('log fora'); });
    const log = console.error; console.error = () => {};
    try {
        assert.equal((await svc.gravarDoPedido({ pedidoId: 'pNovo', modo: 'LOJA' })).gravado, true);
        assert.equal(st.linha.modo, 'LOJA');
    } finally { console.error = log; h.restaurar(); }
});

// ── busca de Pedidos pela cidade da entrega ──────────────────────────────────

test('busca de Pedidos: com o recurso ligado ACRESCENTA a cidade da entrega ao OR; desligado o filtro é o de sempre', () => {
    const sem = pedidoService._montarWhereListagem({ busca: 'joinville' });
    const com = pedidoService._montarWhereListagem({ busca: 'joinville' }, { cidadeEntrega: true });
    assert.equal(JSON.stringify(sem).includes('localEntrega'), false);
    // aditivo: tudo o que a busca já achava continua no OR, na mesma ordem
    assert.deepEqual(com.OR.slice(0, sem.OR.length), sem.OR);
    assert.equal(com.OR.length, sem.OR.length + 2);
    const extra = JSON.stringify(com.OR.slice(sem.OR.length));
    assert.match(extra, /"cidade":\{"contains":"joinville","mode":"insensitive"\}/);
    assert.match(extra, /AVULSO/);
    assert.equal(/"not"|notIn/.test(extra), false); // nenhuma cláusula negativa (not/notIn excluem null no Prisma)
    // sem busca, nada muda
    assert.deepEqual(pedidoService._montarWhereListagem({}, { cidadeEntrega: true }), pedidoService._montarWhereListagem({}));
});

// ═════════════════════════════════════════════════════════════════════════════
// REVISÃO DA FATIA 3 — falha fechada de verdade + testes que travam a fiação
// ═════════════════════════════════════════════════════════════════════════════

// A leitura da config (appConfig) falha — como num solavanco do banco compartilhado
const configQuebrada = (h, msg = 'appConfig fora') => h.trocar(prisma.appConfig, 'findUnique', async () => { throw new Error(msg); });

test('falha FECHADA: appConfig fora na trava de carga -> a trava ERRA (não libera "falta escolher"); a falha não fica no cache', async () => {
    const h = montar();
    const log = console.error; console.error = () => {};
    try {
        const ok = h.estado; // guarda o estado para religar a leitura depois
        configQuebrada(h);
        await assert.rejects(() => bloqueadosParaEmbarque(['pFalta']), /appConfig fora/);
        await assert.rejects(() => svc.faltaEscolherDoPedido('pFalta', 'cB'), /appConfig fora/);
        await assert.rejects(() => svc.lerConfigInterna({ estrito: true }), /appConfig fora/);
        // banco voltou: SEM limpar o cache à mão, a próxima leitura já é a de verdade (a falha não foi guardada)
        h.trocar(prisma.appConfig, 'findUnique', async () => ({ value: ok.config }));
        assert.deepEqual((await bloqueadosParaEmbarque(['pFalta'])).map((b) => b.pedido), ['#1001']);
    } finally { console.error = log; h.restaurar(); }
});

test('falha FECHADA via HTTP: POST /embarques e POST /embarques/:id/pedidos respondem 500 (não 201) quando a config não pode ser lida', async () => {
    const h = montar();
    authFalsa(h);
    configQuebrada(h);
    const log = console.error; console.error = () => {};
    try {
        await comServidor(async (chamar) => {
            let r = await chamar('POST', '/', { dataSaida: '2026-12-10', responsavelId: 'r1', pedidosIds: ['pFalta'] });
            assert.equal(r.status, 500);
            r = await chamar('POST', '/E1/pedidos', { pedidosIds: ['pFalta'] });
            assert.equal(r.status, 500);
        });
    } finally { console.error = log; h.restaurar(); }
});

test('falha FECHADA no Delivery: appConfig fora -> moverEtapa de "Pedido" erra (não passa da trava); telas e listas seguem sem o campo', async () => {
    const h = montar();
    simularDelivery(h);
    configQuebrada(h);
    const log = console.error; console.error = () => {};
    try {
        await assert.rejects(() => deliveryService.moverEtapa({ pedidoId: 'pFalta', novaEtapa: 'PRODUCAO', user: { id: 'u' } }), /appConfig fora/);
        // tela/lista (propagar:false) engole e loga: resposta sai como saía
        const lista = PEDIDOS();
        assert.equal(await svc.anexarSeLigado(lista), lista);
        assert.equal(lista.some((p) => 'localEntrega' in p), false);
        assert.deepEqual(await svc.lerConfigInterna(), { editor: false, exibir: false, operacao: false, mapa: false });
        // o banco voltou: a falha (config "desligada") NÃO ficou no cache — a próxima leitura já é a real
        h.trocar(prisma.appConfig, 'findUnique', async () => ({ value: LIGADO }));
        assert.equal((await svc.lerConfigInterna()).exibir, true);
    } finally { console.error = log; h.restaurar(); }
});

// ── a fiação nos consumidores (cada um falha se a chamada de anexarSeLigado sair) ──

test('FIAÇÃO pedidoService.listar (paginado): "falta escolher" chega na lista; desligado = lista sem o campo', async () => {
    const itens = () => PEDIDOS().map((p) => ({ ...p, itens: [], notasFiscaisApp: [], kitFestaPedido: null }));
    let h = montar();
    h.trocar(prisma.pedido, 'findMany', async () => itens());
    h.trocar(prisma.pedido, 'count', async () => 5);
    try {
        const r = await pedidoService.listar({ pagina: '2', tamanhoPagina: '50' }); // pag 2: sem chips
        const por = Object.fromEntries(r.items.map((p) => [p.id, p]));
        assert.equal(por.pFalta.localEntrega.faltaEscolher, true);
        assert.equal('localEntrega' in por.pSemLoja, false);
    } finally { h.restaurar(); }
    h = montar({ config: DESLIGADO });
    h.trocar(prisma.pedido, 'findMany', async () => itens());
    h.trocar(prisma.pedido, 'count', async () => 5);
    try {
        const r = await pedidoService.listar({ pagina: '2', tamanhoPagina: '50' });
        assert.equal(r.items.some((p) => 'localEntrega' in p), false);
    } finally { h.restaurar(); }
});

test('FIAÇÃO pedidoService.detalhar: ligado marca "falta escolher" e "clienteTemOutraLoja"; desligado não acrescenta nada', async () => {
    const detalhe = () => ({ ...PEDIDOS()[3], cliente: { ...CLIENTES[1] }, itens: [], contaReceber: null, kitFestaPedido: null, bonificacao: false }); // pCad: escolheu Cadastro, mas o cliente tem loja
    let h = montar();
    h.trocar(prisma.pedido, 'findUnique', async () => detalhe());
    try {
        const p = await pedidoService.detalhar('pCad');
        assert.equal(p.clienteTemOutraLoja, true);
        h.trocar(prisma.pedido, 'findUnique', async () => ({ ...detalhe(), id: 'pFalta' }));
        assert.equal((await pedidoService.detalhar('pFalta')).localEntrega.faltaEscolher, true);
    } finally { h.restaurar(); }
    h = montar({ config: DESLIGADO });
    h.trocar(prisma.pedido, 'findUnique', async () => detalhe());
    try {
        const p = await pedidoService.detalhar('pCad');
        assert.equal('clienteTemOutraLoja' in p, false);
        assert.equal('localEntrega' in p, false);
    } finally { h.restaurar(); }
});

test('FIAÇÃO Delivery listarPedidos (cards): o card do pedido que falta escolher leva localEntrega.faltaEscolher', async () => {
    const h = montar();
    const cartoes = PEDIDOS().map((p) => ({
        ...p, vendedor: null, itens: [], contaReceber: null, entregasDiretas: [], kitFestaPedido: null,
        cliente: { UUID: p.clienteId, Nome: `Nome ${p.clienteId}`, NomeFantasia: `Fantasia ${p.clienteId}` },
    }));
    h.trocar(deliveryService, '_produtoWhereFiltros', async () => [{ categoria: 'X' }]);
    h.trocar(deliveryService, 'backfillStatus', async () => {});
    h.trocar(prisma.deliveryStatus, 'findMany', async () => cartoes.map((p) => ({ pedidoId: p.id, etapa: 'PEDIDO' })));
    h.trocar(prisma.pedido, 'findMany', async () => cartoes.map((p) => ({ ...p })));
    try {
        const r = await deliveryService.listarPedidos({ id: 'u' });
        const todos = Object.values(r).flat();
        const por = Object.fromEntries(todos.map((c) => [c.id, c]));
        assert.equal(por.pFalta.localEntrega.faltaEscolher, true);
        assert.equal('localEntrega' in por.pSemLoja, false);
    } finally { h.restaurar(); }
});

test('FIAÇÃO GET /embarques/:id: pedido da carga que falta escolher leva localEntrega.faltaEscolher', async () => {
    const h = montar();
    authFalsa(h);
    h.trocar(prisma.embarque, 'findUnique', async () => ({ id: 'E1', pedidos: PEDIDOS().map((p) => ({ ...p, itens: [], tipoPagamento: null })), amostras: [], versoes: [] }));
    h.trocar(prisma.tabelaPreco, 'findMany', async () => []);
    try {
        await comServidor(async (chamar) => {
            const r = await chamar('GET', '/E1');
            assert.equal(r.status, 200);
            const por = Object.fromEntries(JSON.parse(r.texto).pedidos.map((p) => [p.id, p]));
            assert.equal(por.pFalta.localEntrega.faltaEscolher, true);
            assert.equal('localEntrega' in por.pSemLoja, false);
        });
    } finally { h.restaurar(); }
});

// ── moverEtapa: a trava vale SÓ para quem SAI de "Pedido" ──

test('Delivery moverEtapa: com "falta escolher", PRODUCAO -> SAINDO passa (não é saída de "Pedido"); PEDIDO -> PRODUCAO/SAINDO é 409', async () => {
    let h = montar();
    simularDelivery(h, 'PRODUCAO');
    try {
        for (const destino of ['SAINDO', 'PEDIDO']) { // (ENTREGUE exige forma de pagamento: outra regra, fora do foco)
            await assert.rejects(() => deliveryService.moverEtapa({ pedidoId: 'pFalta', novaEtapa: destino, user: { id: 'u' } }), /PASSOU_DA_TRAVA/, `PRODUCAO->${destino}`);
        }
    } finally { h.restaurar(); }
    h = montar();
    simularDelivery(h, 'PEDIDO');
    try {
        for (const destino of ['PRODUCAO', 'SAINDO']) {
            await assert.rejects(() => deliveryService.moverEtapa({ pedidoId: 'pFalta', novaEtapa: destino, user: { id: 'u' } }), (e) => e.codigo === 'LOCAL_NAO_ESCOLHIDO' && e.statusHttp === 409, `PEDIDO->${destino}`);
        }
    } finally { h.restaurar(); }
});

// ── busca de Pedidos pela cidade da entrega: a fiação em listar() ──

test('FIAÇÃO busca de Pedidos (listar paginado): ligado acha pela cidade da entrega; desligado e modo LEGADO (sem paginação) usam o where de sempre', async () => {
    const pegarWhere = async (config, filtros) => {
        const h = montar({ config });
        let where = null;
        h.trocar(prisma.pedido, 'findMany', async (args) => { where = args.where; return []; });
        h.trocar(prisma.pedido, 'count', async () => 0);
        try { await pedidoService.listar(filtros); } finally { h.restaurar(); }
        return where;
    };
    const temCidade = (w) => /"cidade":\{"contains":"joinville"/.test(JSON.stringify(w));
    assert.equal(temCidade(await pegarWhere(LIGADO, { busca: 'joinville', pagina: '2', tamanhoPagina: '50' })), true);
    assert.equal(temCidade(await pegarWhere(DESLIGADO, { busca: 'joinville', pagina: '2', tamanhoPagina: '50' })), false);
    assert.equal(temCidade(await pegarWhere({ ...LIGADO, mapa: false }, { busca: 'joinville', pagina: '2', tamanhoPagina: '50' })), false); // ligação parcial = desligado
    // modo legado (sem pagina/tamanhoPagina): o where é o de hoje mesmo com o recurso ligado
    assert.equal(temCidade(await pegarWhere(LIGADO, { busca: 'joinville' })), false);
});

// ── pedidosAfetadosPelaLoja usa a config INTERNA (com ligadoEm, mesmo em ligação parcial) ──

test('pedidosAfetadosPelaLoja: ligação parcial mantém o corte max(loja, ligadoEm) — pedido aberto entre a loja e a ligação NÃO é "afetado"', async () => {
    const afetados = async (config, createdAt) => {
        const h = montar({ config });
        h.trocar(prisma.pedido, 'findMany', async () => [{
            id: 'pAvulso', numero: 2001, especial: false, bonificacao: false, dataVenda: new Date('2026-12-10T12:00:00Z'), createdAt,
            embarque: null, kitFestaPedido: null,
            localEntrega: { modo: 'AVULSO', enderecoTexto: 'Rua Solta, 5', cidade: null, destinoConcluido: null },
        }]);
        h.trocar(prisma.cliente, 'findUnique', async () => ({ ...CLIENTES[1] }));
        try { return await svc.pedidosAfetadosPelaLoja('cB', { ...LOJA_B }); } finally { h.restaurar(); }
    };
    const entre = new Date('2026-12-06T10:00:00Z');   // depois da loja (05/12), antes da ligação (08/12)
    const depois = new Date('2026-12-09T10:00:00Z');  // depois da ligação
    const parcial = { ...LIGADO, mapa: false };
    assert.deepEqual(await afetados(parcial, entre), []);                       // já era "cadastro": remover a loja não muda nada
    assert.deepEqual((await afetados(parcial, depois)).map((p) => p.id), ['pAvulso']);
    assert.deepEqual(await afetados(LIGADO, entre), []);                        // ligação completa: mesmo resultado
    // recurso DESLIGADO mas com `ligadoEm` já carimbado: o corte continua max(loja, ligadoEm) (comportamento intencional, documentado no código)
    assert.deepEqual(await afetados({ ...DESLIGADO, ligadoEm: LIGADO.ligadoEm }, entre), []);
    // nunca ligado (sem `ligadoEm`): o corte é só a data da loja (05/12), então o pedido de 06/12 já é posterior a ela
    assert.deepEqual((await afetados(DESLIGADO, entre)).map((p) => p.id), ['pAvulso']);
});

// ── AuditLog: troca só de rua/número/CEP/ponto também registra ──

test('AuditLog LOCAL_ENTREGA_PEDIDO: trocar SÓ rua, número, bairro, CEP ou ponto de um AVULSO registra a troca; reenvio idêntico não grava', async () => {
    const h = montar();
    const st = simularGravacao(h);
    const base = { cidade: 'Joinville', estado: 'SC', logradouro: 'Rua XV', numero: '80', bairro: 'Centro', cep: '89201-000', pontoGps: '-26.30,-48.84' };
    const gravar = (e) => svc.gravarDoPedido({ pedidoId: 'pNovo', modo: 'AVULSO', endereco: e, autor: { id: 'u1', nome: 'Marina' } });
    try {
        assert.equal((await gravar(base)).gravado, true);
        assert.equal(st.logs.length, 1);
        assert.equal((await gravar(base)).gravado, false); // idêntico
        assert.equal(st.logs.length, 1);
        const trocas = [{ logradouro: 'Rua XVI' }, { numero: '81' }, { bairro: 'Bucarein' }, { cep: '89201-001' }, { pontoGps: '-26.31,-48.85' }];
        let atual = { ...base };
        for (const t of trocas) {
            atual = { ...atual, ...t };
            const n = st.logs.length;
            assert.equal((await gravar(atual)).gravado, true, JSON.stringify(t));
            assert.equal(st.logs.length, n + 1, `sem AuditLog para ${JSON.stringify(t)}`);
            const d = JSON.parse(st.logs[n].detalhes);
            assert.notDeepEqual(d.antes, d.depois);
        }
        const ult = JSON.parse(st.logs[st.logs.length - 1].detalhes);
        assert.equal(ult.depois.ponto, '-26.31,-48.85');
        assert.equal(ult.depois.logradouro, 'Rua XVI');
    } finally { h.restaurar(); }
});
