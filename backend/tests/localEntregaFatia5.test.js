// Fatia 5 do Local de entrega (mapa, divisão de cargas e rota do motorista) — tudo com o prisma simulado (sem banco).
//   1. flag DESLIGADA = respostas byte a byte iguais ao "golden" capturado no HEAD da Fatia 4 (e nenhuma consulta ao local)
//   2. mesmo cliente, dois locais = dois pinos / duas paradas, na divisão e na estimativa
//   3. "falta escolher" fora do mapa, da divisão e da estimativa; nunca vai para a carga
//   4. "sem localização" (loja sem ponto): não geocodifica, pode ir para a carga, e some quando o ponto é marcado
//   5. outro endereço: ponto → link → geocodificação do texto DIGITADO (nunca o cadastro)
//   6. funções puras (chave da parada, coordenada do link, ponto da entrega)
//   7. roteirização do motorista usa o ponto da entrega
//   8. gravar local/loja marca a rota salva ("organize de novo"); flag desligada não consulta nem escreve
//   9. "cinto" do GET /roteirizar
//  10. aplicar-divisao preservado (rotasComPedidos movida sem mudar o comportamento)
//  11. falha de leitura do local = erro claro nas rotas que decidem; GET /roteirizar tolerante
process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-de-teste-local-entrega';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const H = require('./helpers/localEntregaFatia5Banco'); // ANTES das rotas (troca o geocodificador)
const svc = require('../services/localEntregaService');
const osrm = require('../services/osrmService');
const rotaSalva = require('../services/rotaSalvaService');
const { chaveLocalDaEntrega, coordenadaDoLink, pontoDaEntrega } = require('../utils/enderecoEntrega');
const golden = require('./helpers/localEntregaFatia5.golden.json');

const { montar, comServidor, chamarReq, LIGADO, DESLIGADO, PONTO_LOJA_B, PONTO_B, pedido, rotaSimples, ROTA_SALVA } = H;
const AUTOR = { id: 'admin', nome: 'Admin' };
// p1 escolheu Cadastro (sem isso ele seria "falta escolher": B tem loja e o pedido nasceu depois da ligação)
const PL = (extra = []) => [...H.PED_LOCAIS(), { pedidoId: 'p1', modo: 'CADASTRO' }, ...extra];
const sem = (...ids) => H.PEDIDOS().filter((p) => !ids.includes(p.id));
const so = (...ids) => H.PEDIDOS().filter((p) => ids.includes(p.id));
const porPedido = (lista) => Object.fromEntries(lista.map((x) => [x.pedidoId, x]));
const varrer = (v, f, acc = []) => { // acha chaves em qualquer profundidade
    if (Array.isArray(v)) v.forEach((x) => varrer(x, f, acc));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (f(k)) acc.push(k); varrer(x, f, acc); }
    return acc;
};
const chamarTodas = async (chamar) => {
    const out = {};
    for (const nome of ['mapa', 'sugerir', 'estimar', 'roteirizar', 'roteirizarGet']) out[nome] = await chamarReq(chamar, nome);
    return out;
};

// ── 1. flag desligada ────────────────────────────────────────────────────────
test('1) flag DESLIGADA: as 6 respostas são IGUAIS ao golden do HEAD (byte a byte), sem chave nova e sem consulta ao local', async () => {
    for (const nome of Object.keys(golden)) {
        const h = montar({ config: DESLIGADO }); // há linhas LOJA/AVULSO e lojas no banco simulado — e mesmo assim nada muda
        try {
            await comServidor(async (chamar) => {
                const r = await chamarReq(chamar, nome);
                assert.equal(r.status, golden[nome].status, nome);
                assert.equal(r.texto, golden[nome].texto, `${nome}: resposta diferente do golden`);
                assert.deepEqual(varrer(r.json, (k) => ['localEntrega', 'chaveLocal', 'faltaEscolher'].includes(k)), [], `${nome}: chave nova com a flag desligada`);
                if (nome === 'roteirizar') assert.equal(JSON.stringify(h.e.rotaUpserts), golden[nome].upserts);
                if (nome === 'aplicar') {
                    assert.equal(JSON.stringify(h.e.rotaUpdates), golden[nome].rotaUpdates);
                    assert.equal(JSON.stringify(h.e.rotaDeletes), golden[nome].rotaDeletes);
                    assert.equal(JSON.stringify(h.e.pedidoUpdates), golden[nome].pedidoUpdates);
                    assert.equal(JSON.stringify(h.e.txOpts), golden[nome].txOpts);
                }
            });
            assert.deepEqual([h.c.pedidoLocal, h.c.clienteLocal, h.c.kit], [0, 0, 0], `${nome}: consultou o local de entrega com a flag desligada`);
            assert.equal(h.c.queryRaw, nome === 'aplicar' ? h.c.queryRaw : 0);
        } finally { h.restaurar(); }
    }
});

test('1b) flag DESLIGADA: o geocodificador continua recebendo o endereço do CADASTRO (como hoje), inclusive para quem tem loja', async () => {
    const h = montar({ config: DESLIGADO });
    try {
        await comServidor(async (chamar) => { await chamarReq(chamar, 'mapa'); });
        const ruas = h.geoChamadas.map((a) => a.logradouro).sort();
        assert.deepEqual(ruas, ['Rua C', 'Rua C', 'Rua Dd'].sort()); // p4 e p11 (cC) e p9 (cD): o cadastro, como sempre
    } finally { h.restaurar(); }
});

// ── 2. mesmo cliente, dois locais ────────────────────────────────────────────
test('2) mesmo cliente em dois lugares: dois pinos (chaves, pontos e cidades distintos); a amostra fica no cadastro', async () => {
    const h = montar({ config: LIGADO, pedLocais: PL() });
    try {
        await comServidor(async (chamar) => {
            const r = (await chamarReq(chamar, 'mapa')).json;
            const e = porPedido(r.entregas);
            assert.equal(e.p1.chaveLocal, undefined);
            assert.equal(e.p1.localEntrega, undefined);
            assert.deepEqual(e.p1.gps, { lat: -26.37, lng: -48.72 });
            assert.equal(e.p1.cidade, 'Araquari');
            assert.equal(e.p2.chaveLocal, 'c:cB:loja');
            assert.equal(e.p2.localEntrega.origem, 'LOCAL_CLIENTE');
            assert.deepEqual(e.p2.gps, { lat: -26.3, lng: -48.85 });
            assert.equal(e.p2.cidade, 'Joinville');
            assert.equal(e.p2.origemGps, 'gps');
            assert.match(e.p2.endereco, /Rua L, 10/);
            assert.equal(e.p7.chaveLocal, 'c:cB:loja'); // dois pedidos para a mesma loja = a mesma parada
            const am = r.amostras.find((a) => a.amostraId === 'am1');
            assert.equal(am.chaveLocal, undefined);
            assert.equal(am.localEntrega, undefined);
            assert.deepEqual(am.gps, { lat: -26.37, lng: -48.72 }); // amostra no pino do cadastro
            assert.equal(r.cobrancas[0].chaveLocal, undefined);
            assert.ok(Array.isArray(r.faltaEscolher), 'com o recurso ligado a chave de topo existe');
            // nenhuma consulta extra de pedidos para "completar" campos (o select já traz o que o resolvedor precisa)
            assert.equal(h.c.pedidoFindMany, 2, 'só livres + em cargas');
        });
    } finally { h.restaurar(); }
});

test('2b) sugerir-divisao: 2 pedidos do mesmo cliente = 2 paradas, podem cair em cargas diferentes; a matriz usa o ponto da LOJA', async () => {
    // cadastro de B longe (sul) e a loja perto da base (norte), com uma âncora em cada ponta
    const clientes = H.CLIENTES(); clientes.cB.Ponto_GPS = '-26.90,-48.67';
    const lojas = [H.lojaDe('cB', { pontoGps: '-26.22,-48.88' })];
    const h = montar({ config: LIGADO, pedLocais: PL(), pedidos: so('p1', 'p2'), clientes, lojas });
    try {
        await comServidor(async (chamar) => {
            const ancoras = [{ embarqueId: 'E1', gps: { lat: -26.90, lng: -48.67 } }, { embarqueId: 'E2', gps: { lat: -26.22, lng: -48.88 } }];
            const r = (await chamar('POST', '/embarques/sugerir-divisao', { ...H.REQS.sugerir[2], ancoras })).json;
            const grupoDe = (id) => r.grupos.find((g) => g.pedidoIds.includes(id)).embarqueId;
            assert.equal(grupoDe('p1'), 'E1', 'o do cadastro fica com a âncora do cadastro');
            assert.equal(grupoDe('p2'), 'E2', 'o da loja fica com a âncora da loja');
            assert.equal(r.grupos.reduce((s, g) => s + g.paradas, 0), 3, 'p1, p2 e a cobrança do cliente A: o cliente B conta DUAS paradas');
            const tabela = h.e.osrmChamadas.find((c) => c[0] === 'table')[1];
            assert.ok(tabela.includes('-48.88,-26.22'), 'a matriz foi montada com o ponto da loja');
            assert.ok(!tabela.includes('-48.85,-26.3'), 'e não com outro ponto');
        });
    } finally { h.restaurar(); }
});

test('2c) sem âncora, o MESMO cliente em dois lugares continua sendo duas paradas na estimativa (Recalcular preciso)', async () => {
    const h = montar({ config: LIGADO, pedLocais: PL() });
    try {
        await comServidor(async (chamar) => {
            const r = (await chamar('POST', '/embarques/estimar-rotas', { grupos: [{ embarqueId: 'E1', pedidoIds: ['p1', 'p2', 'p7'] }], horaSaida: '07:00' })).json;
            assert.equal(r.grupos[0].paradas, 2, 'p1 (cadastro) e p2+p7 (a mesma loja) = 2 paradas');
            assert.equal(r.semGps.length, 0);
            const coordsTrip = h.e.osrmChamadas.find((c) => c[0] === 'trip')[1];
            assert.ok(coordsTrip.includes('-48.85,-26.3'), 'mediu a viagem passando por Joinville');
        });
    } finally { h.restaurar(); }
});

// ── 3. falta escolher ────────────────────────────────────────────────────────
test('3) "falta escolher": só em faltaEscolher (livre e já em carga), fora dos pinos, da divisão e da estimativa; nunca vai para a carga', async () => {
    const h = montar({ config: LIGADO, pedLocais: PL() }); // p3 (livre) e p11 (cC, em E1) não escolheram
    try {
        await comServidor(async (chamar) => {
            const m = (await chamarReq(chamar, 'mapa')).json;
            const falta = porPedido(m.faltaEscolher);
            assert.deepEqual(Object.keys(falta).sort(), ['p11', 'p3']);
            assert.equal(falta.p3.embarqueId, null);
            assert.equal(falta.p11.embarqueId, 'E1');
            assert.equal(falta.p3.localEntrega.faltaEscolher, true);
            assert.equal(falta.p3.cidade, 'Araquari'); // a do cadastro
            for (const k of ['pedidoId', 'numero', 'etiqueta', 'clienteId', 'clienteNome', 'cidade', 'valorTotal', 'dataVenda', 'embarqueId', 'localEntrega']) assert.ok(k in falta.p3, k);
            const todosIds = [...m.entregas, ...m.semGps, ...m.amostras, ...m.cobrancas].map((x) => x.pedidoId);
            assert.ok(!todosIds.includes('p3') && !todosIds.includes('p11'));

            const s = (await chamarReq(chamar, 'sugerir')).json;
            const naDivisao = s.grupos.flatMap((g) => g.pedidoIds);
            assert.ok(!naDivisao.includes('p3') && !naDivisao.includes('p11'), 'fora da divisão sugerida');
            assert.ok(s.avisos.some((a) => /2 pedido\(s\) sem local de entrega escolhido ficaram fora da divisão/.test(a)));
            assert.ok(!s.semGps.some((x) => x.pedidoId === 'p3'));

            const est = (await chamar('POST', '/embarques/estimar-rotas', { grupos: [{ embarqueId: 'E1', pedidoIds: ['p3', 'p1'] }] })).json;
            assert.deepEqual(est.semGps.map((x) => [x.pedidoId, x.motivo]), [['p3', 'falta escolher o local de entrega']]);
            assert.equal(est.grupos[0].paradas, 1, 'só p1 foi medido');

            const ap = await chamar('POST', '/embarques/aplicar-divisao', { atribuicoes: [{ tipo: 'pedido', id: 'p3', embarqueId: 'E1' }], esperado: [{ tipo: 'pedido', id: 'p3', embarqueIdAtual: null }] });
            assert.equal(ap.status, 400);
            assert.match(JSON.stringify(ap.json.bloqueados), /falta escolher o local de entrega/);
        });
    } finally { h.restaurar(); }
});

// ── 4. sem localização (loja sem ponto) ──────────────────────────────────────
test('4) loja SEM ponto: "sem localização" com o motivo certo, NUNCA geocodifica o cadastro, pode ir para a carga; ao marcar o ponto vira pino', async () => {
    const h = montar({ config: LIGADO, pedLocais: PL(), pedidos: so('p1', 'p4', 'p6') });
    try {
        await comServidor(async (chamar) => {
            const m = (await chamarReq(chamar, 'mapa')).json;
            const sg = m.semGps.find((x) => x.pedidoId === 'p4');
            assert.equal(sg.motivo, 'A outra loja (Joinville) ainda não tem o ponto marcado no mapa');
            assert.equal(sg.localEntrega.origem, 'LOCAL_CLIENTE');
            assert.equal(sg.chaveLocal, 'c:cC:loja');
            assert.ok(!m.entregas.some((x) => x.pedidoId === 'p4'));
            assert.ok(!h.geoChamadas.some((a) => a.logradouro === 'Rua C'), 'o endereço do CADASTRO de C não foi geocodificado para a loja');

            const ap = await chamar('POST', '/embarques/aplicar-divisao', { atribuicoes: [{ tipo: 'pedido', id: 'p4', embarqueId: 'E1' }], esperado: [{ tipo: 'pedido', id: 'p4', embarqueIdAtual: null }] });
            assert.equal(ap.status, 200, JSON.stringify(ap.json));

            // marca o ponto da loja (o caminho próprio — grava na loja, nunca em clientes.Ponto_GPS)
            const r = await svc.gravarPontoDoCliente({ clienteUuid: 'cC', pontoGps: '-26.31,-48.80', autor: AUTOR });
            assert.equal(r.gravado, true);
            assert.equal(h.e.clientes.cC.Ponto_GPS, null, 'o cadastro continua sem ponto');
            svc._limparCacheConfig();
            const m2 = (await chamarReq(chamar, 'mapa')).json;
            const p4 = m2.entregas.find((x) => x.pedidoId === 'p4');
            assert.deepEqual(p4.gps, { lat: -26.31, lng: -48.8 });
            assert.equal(p4.origemGps, 'gps');
            assert.ok(!m2.semGps.some((x) => x.pedidoId === 'p4'));
        });
    } finally { h.restaurar(); }
});

// ── 5. outro endereço ────────────────────────────────────────────────────────
const avulso = (extra) => [...PL().filter((l) => l.pedidoId !== 'p5'), { pedidoId: 'p5', modo: 'AVULSO', ...extra }];
const mapaDoP5 = async (pedLocais, geocode) => {
    const h = montar({ config: LIGADO, pedLocais, pedidos: so('p1', 'p5'), ...(geocode ? { geocode } : {}) });
    try {
        return await comServidor(async (chamar) => {
            const m = (await chamarReq(chamar, 'mapa')).json;
            return { item: [...m.entregas, ...m.semGps].find((x) => x.pedidoId === 'p5'), geo: [...h.geoChamadas], m, h };
        });
    } finally { h.restaurar(); }
};

test('5) outro endereço: ponto > coordenada do link > geocodificação do texto DIGITADO com cidade (nunca o cadastro) > sem localização', async () => {
    // (a) ponto gravado
    let r = await mapaDoP5(avulso({ cidade: 'Joinville', enderecoTexto: 'Rua X, 450', pontoGps: '-26.31,-48.81' }));
    assert.deepEqual(r.item.gps, { lat: -26.31, lng: -48.81 }); assert.equal(r.item.origemGps, 'gps'); assert.equal(r.geo.length, 0);
    // (b) só o link do Google com coordenadas
    r = await mapaDoP5(avulso({ cidade: 'Joinville', enderecoTexto: 'Rua X, 450', linkLocalizacao: 'https://www.google.com/maps/@-26.3012,-48.8456,17z' }));
    assert.deepEqual(r.item.gps, { lat: -26.3012, lng: -48.8456 }); assert.equal(r.item.origemGps, 'gps'); assert.equal(r.geo.length, 0);
    // (c) só texto + cidade: geocodifica o endereço DIGITADO com a cidade DELE
    r = await mapaDoP5(avulso({ cidade: 'Joinville', enderecoTexto: 'Rua X, 450, Bairro Y' }));
    assert.equal(r.geo.length, 1);
    assert.equal(r.geo[0].logradouro, 'Rua X, 450, Bairro Y');
    assert.equal(r.geo[0].cidade, 'Joinville');
    assert.notEqual(r.geo[0].logradouro, 'Rua B', 'nunca o endereço do cadastro');
    assert.equal(r.item.origemGps, 'endereco'); assert.ok(r.item.gps);
    assert.equal(r.item.cidade, 'Joinville');
    assert.equal(r.item.chaveLocal, 'p:p5');
    // (d) texto solto SEM cidade (Kit/texto digitado): não geocodifica
    r = await mapaDoP5(avulso({ enderecoTexto: 'perto da praça, casa azul' }));
    assert.equal(r.geo.length, 0);
    assert.equal(r.item.gps, null);
    assert.equal(r.item.motivo, 'Endereço digitado sem cidade — não dá para localizar no mapa');
    assert.ok(r.m.semGps.some((x) => x.pedidoId === 'p5'));
    // (e) não achou no geocodificador: motivo com o link como saída
    r = await mapaDoP5(avulso({ cidade: 'Joinville', enderecoTexto: 'Rua Inexistente 1' }), async () => ({ geo: null }));
    assert.equal(r.item.motivo, 'Endereço de entrega (Joinville) não localizado no mapa — informe o link da localização no pedido');
    // (f) a posição estrutura: cidade + rua em campos (modo avulso do seletor)
    r = await mapaDoP5(avulso({ cidade: 'Joinville', logradouro: 'Rua Estruturada', numero: '77', bairro: 'Bairro Z', estado: 'SC' }));
    assert.equal(r.geo[0].logradouro, 'Rua Estruturada'); assert.equal(r.geo[0].numero, '77'); assert.equal(r.geo[0].cidade, 'Joinville');
});

test('5b) dois "outro endereço" do mesmo cliente = duas paradas (p:<id1> e p:<id2>)', async () => {
    const pedidos = [...so('p1'), pedido('p20', 'cB'), pedido('p21', 'cB')];
    const h = montar({ config: LIGADO, pedidos, pedLocais: [{ pedidoId: 'p1', modo: 'CADASTRO' },
        { pedidoId: 'p20', modo: 'AVULSO', cidade: 'Joinville', enderecoTexto: 'Rua M, 1', pontoGps: '-26.31,-48.81' },
        { pedidoId: 'p21', modo: 'AVULSO', cidade: 'Joinville', enderecoTexto: 'Rua M, 1', pontoGps: '-26.31,-48.81' }] });
    try {
        await comServidor(async (chamar) => {
            const m = (await chamarReq(chamar, 'mapa')).json;
            const e = porPedido(m.entregas);
            assert.equal(e.p20.chaveLocal, 'p:p20');
            assert.equal(e.p21.chaveLocal, 'p:p21');
            const est = (await chamar('POST', '/embarques/estimar-rotas', { grupos: [{ embarqueId: 'E1', pedidoIds: ['p20', 'p21'] }] })).json;
            assert.equal(est.grupos[0].paradas, 2);
        });
    } finally { h.restaurar(); }
});

// ── 6. funções puras ─────────────────────────────────────────────────────────
test('6a) chaveLocalDaEntrega: legado sem local/CADASTRO/RETIRADA/falta; loja = ":loja"; outro endereço = "p:"; amostra e cobrança sempre legado', () => {
    const ped = { tipo: 'pedido', pedidoId: 'P', clienteId: 'C' };
    assert.equal(chaveLocalDaEntrega(ped, undefined), 'c:C');
    assert.equal(chaveLocalDaEntrega(ped, null), 'c:C');
    assert.equal(chaveLocalDaEntrega(ped, { origem: 'CADASTRO' }), 'c:C');
    assert.equal(chaveLocalDaEntrega(ped, { origem: 'RETIRADA' }), 'c:C');
    assert.equal(chaveLocalDaEntrega(ped, { origem: 'CADASTRO', faltaEscolher: true }), 'c:C');
    assert.equal(chaveLocalDaEntrega(ped, { origem: 'LOCAL_CLIENTE', faltaEscolher: true }), 'c:C');
    assert.equal(chaveLocalDaEntrega(ped, { origem: 'LOCAL_CLIENTE' }), 'c:C:loja');
    assert.equal(chaveLocalDaEntrega(ped, { origem: 'PEDIDO' }), 'p:P');
    assert.equal(chaveLocalDaEntrega({ pedidoId: 'P', clienteId: 'C' }, { origem: 'PEDIDO' }), 'p:P', 'item cru de pedido (sem tipo)');
    assert.equal(chaveLocalDaEntrega({ id: 'P', clienteId: 'C' }, { origem: 'LOCAL_CLIENTE' }), 'c:C:loja');
    for (const tipo of [{ tipo: 'amostra', amostraId: 'A', clienteId: 'C' }, { tipo: 'cobranca', cobrancaRotaId: 'K', clienteId: 'C' }]) {
        assert.equal(chaveLocalDaEntrega(tipo, { origem: 'LOCAL_CLIENTE' }), 'c:C');
        assert.equal(chaveLocalDaEntrega(tipo, { origem: 'PEDIDO' }), 'c:C');
    }
    assert.equal(chaveLocalDaEntrega({ tipo: 'amostra', amostraId: 'A', leadId: 'L' }, null), 'l:L');
    assert.equal(chaveLocalDaEntrega({ tipo: 'amostra', amostraId: 'A' }, null), 'i:A');
});

test('6b) coordenadaDoLink: formatos reais; link curto, fora do Brasil, lixo e javascript: = null', () => {
    const ok = [
        ['https://www.google.com/maps/place/Foo/@-26.3012,-48.8456,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d-26.3011!4d-48.8450', '-26.3011,-48.845'], // o pino vence o centro do mapa
        ['https://www.google.com/maps/@-26.3012,-48.8456,17z', '-26.3012,-48.8456'],
        ['https://maps.google.com/?q=-26.3012,-48.8456', '-26.3012,-48.8456'],
        ['https://maps.google.com/?q=-26.3012%2C-48.8456', '-26.3012,-48.8456'],
        ['https://www.google.com/maps?q=-26.3012,+-48.8456', '-26.3012,-48.8456'],
        ['https://www.google.com/maps/search/?api=1&query=-26.3012,-48.8456', '-26.3012,-48.8456'],
        ['https://www.google.com/maps/place/-26.3012,-48.8456', '-26.3012,-48.8456'],
        ['https://waze.com/ul?ll=-26.3012,-48.8456&navigate=yes', '-26.3012,-48.8456'],
        ['https://maps.apple.com/?ll=-26.3012,-48.8456', '-26.3012,-48.8456'],
        ['https://www.google.com/maps/dir/?api=1&destination=-26.3012,-48.8456', '-26.3012,-48.8456'],
    ];
    for (const [link, esperado] of ok) assert.equal(coordenadaDoLink(link), esperado, link);
    for (const nulo of ['https://maps.app.goo.gl/AbC123xyz', 'https://goo.gl/maps/abc1', 'https://www.google.com/maps/@40.7128,-74.0060,12z', 'lixo', '', '  ', null, undefined, '-26.3,-48.8', 'javascript:alert(1)', 'https://exemplo.com/pagina?x=1']) {
        assert.equal(coordenadaDoLink(nulo), null, String(nulo));
    }
});

test('6c) pontoDaEntrega: só fora do cadastro; ponto > link > nada; NUNCA devolve o cadastro', () => {
    assert.deepEqual(pontoDaEntrega(null), { ponto: null, origem: null });
    assert.deepEqual(pontoDaEntrega({ origem: 'CADASTRO', ponto: PONTO_B }), { ponto: null, origem: null }, 'cadastro não passa por aqui');
    assert.deepEqual(pontoDaEntrega({ origem: 'RETIRADA', ponto: PONTO_B }), { ponto: null, origem: null });
    assert.deepEqual(pontoDaEntrega({ origem: 'LOCAL_CLIENTE', faltaEscolher: true, ponto: PONTO_LOJA_B }), { ponto: null, origem: null });
    assert.deepEqual(pontoDaEntrega({ origem: 'LOCAL_CLIENTE', ponto: PONTO_LOJA_B }), { ponto: PONTO_LOJA_B, origem: 'ponto' });
    assert.deepEqual(pontoDaEntrega({ origem: 'PEDIDO', ponto: null, linkLocalizacao: 'https://maps.google.com/?q=-26.3,-48.8' }), { ponto: '-26.3,-48.8', origem: 'link' });
    assert.deepEqual(pontoDaEntrega({ origem: 'PEDIDO', ponto: '-26.1,-48.1', linkLocalizacao: 'https://maps.google.com/?q=-26.3,-48.8' }), { ponto: '-26.1,-48.1', origem: 'ponto' });
    assert.deepEqual(pontoDaEntrega({ origem: 'PEDIDO', ponto: null, linkLocalizacao: 'https://maps.app.goo.gl/x' }), { ponto: null, origem: null });
    assert.deepEqual(pontoDaEntrega({ origem: 'LOCAL_CLIENTE', ponto: null }), { ponto: null, origem: null });
});

// ── 7. roteirização do motorista ─────────────────────────────────────────────
const pedidosM1 = () => [
    pedido('p7', 'cB', { embarqueId: 'E1' }), pedido('p10', 'cB', { embarqueId: 'E1' }), pedido('p12', 'cA', { embarqueId: 'E1', prioridadeEntrega: 1 }),
    pedido('p13', 'cB', { embarqueId: 'E1' }), pedido('p14', 'cB', { embarqueId: 'E1' }),
];
const locaisM1 = () => [{ pedidoId: 'p7', modo: 'LOJA' }, { pedidoId: 'p10', modo: 'CADASTRO' },
    { pedidoId: 'p13', modo: 'AVULSO', cidade: 'Joinville', enderecoTexto: 'Rua Sem Ponto, 9' }]; // p14: sem escolha = "falta escolher" em carga

test('7) rota do motorista: dois pedidos do mesmo cliente = duas paradas, cada uma no seu ponto; avulso sem ponto → sem GPS (sem geocodificar); "falta" em carga = cadastro', async () => {
    const h = montar({ config: LIGADO, pedidos: pedidosM1(), pedLocais: locaisM1(), rotas: [] });
    try {
        await comServidor(async (chamar) => {
            const r = (await chamarReq(chamar, 'roteirizar')).json;
            const seq = porPedido(r.sequencia);
            assert.deepEqual(r.sequencia.map((x) => x.pedidoId)[0], 'p12', 'prioridade manual respeitada por pedido');
            assert.deepEqual(seq.p7.gps, { lat: -26.3, lng: -48.85 }, 'loja = ponto de Joinville');
            assert.deepEqual(seq.p10.gps, { lat: -26.37, lng: -48.72 }, 'cadastro = ponto de Araquari');
            assert.notDeepEqual(seq.p7.gps, seq.p10.gps);
            assert.equal(seq.p7.cidade, 'Joinville');
            assert.equal(seq.p7.chaveLocal, 'c:cB:loja');
            assert.match(seq.p7.endereco, /Rua L, 10/);
            assert.deepEqual(Object.keys(seq.p10).includes('chaveLocal'), false, 'item do cadastro idêntico ao de hoje');
            assert.equal(seq.p10.cidade, undefined);
            assert.equal(seq.p10.endereco, 'Rua B, 1, Araquari');
            assert.ok(seq.p14, '"falta escolher" em carga segue como cadastro (ponto de Araquari)');
            assert.deepEqual(seq.p14.gps, { lat: -26.37, lng: -48.72 });
            assert.equal(seq.p14.chaveLocal, undefined);
            const sg = porPedido(r.semGPS);
            assert.equal(sg.p13.motivo, 'Sem localização da entrega (Joinville) — peça ao escritório para marcar o ponto');
            assert.equal(sg.p13.chaveLocal, 'p:p13');
            assert.equal(h.geoChamadas.length, 0, 'a roteirização não geocodifica');
            assert.equal(r.resumo.recalcularNecessario, false);
            assert.equal(h.e.rotaUpserts.length, 1);
            assert.equal(osrm.getLock(), null, 'lock do OSRM liberado');
        });
    } finally { h.restaurar(); }
});

test('7b) rota do motorista: pedido SEM GPS do cadastro continua com o motivo de sempre', async () => {
    const h = montar({ config: LIGADO, pedidos: [pedido('p11', 'cC', { embarqueId: 'E1' }), pedido('p10', 'cB', { embarqueId: 'E1' })], pedLocais: [{ pedidoId: 'p11', modo: 'CADASTRO' }, { pedidoId: 'p10', modo: 'CADASTRO' }], rotas: [] });
    try {
        await comServidor(async (chamar) => {
            const r = (await chamarReq(chamar, 'roteirizar')).json;
            assert.deepEqual(r.semGPS, [{ pedidoId: 'p11', numero: 1011, clienteNome: 'Fantasia cC', motivo: 'Sem GPS no cadastro' }]);
        });
    } finally { h.restaurar(); }
});

// ── 8. marcação da rota salva ────────────────────────────────────────────────
// rotas: rA (M1) cita p2, p5, p7, p10; rB (M2) cita só p8 (entregue); rC (M3) cita só p9 (outro cliente)
const rotasMarca = () => [rotaSimples('rA', 'M1', ['p2', 'p5', 'p7', 'p10']), rotaSimples('rB', 'M2', ['p8']), rotaSimples('rC', 'M3', ['p9'])];
const marcadas = (h) => h.e.rotas.filter((r) => r.resumo.recalcularNecessario === true).map((r) => r.id).sort();
const novoH = (extra = {}) => montar({ config: LIGADO, pedLocais: PL(), rotas: rotasMarca(), ...extra });

test('8) gravar o local do PEDIDO marca só as rotas que o citam; reenvio idêntico não marca de novo; rota já marcada não é regravada', async () => {
    const h = novoH();
    try {
        const r1 = await svc.gravarDoPedido({ pedidoId: 'p7', modo: 'CADASTRO', autor: AUTOR });
        assert.equal(r1.gravado, true);
        assert.deepEqual(marcadas(h), ['rA'], 'só a rota que cita p7 (a de M2/M3 não)');
        // totais preservados (só marca)
        const rA = h.e.rotas.find((r) => r.id === 'rA');
        assert.equal(rA.resumo.duracaoTotalMin, 30); assert.equal(rA.sequencia.length, 4);
        const escritas = h.e.rotaUpdates.length;
        const r2 = await svc.gravarDoPedido({ pedidoId: 'p7', modo: 'CADASTRO', autor: AUTOR });
        assert.equal(r2.gravado, false);
        assert.equal(h.e.rotaUpdates.length, escritas, 'reenvio idêntico não mexe na rota');
        h.e.rotas.find((r) => r.id === 'rA').resumo.recalcularNecessario = false;
        await svc.gravarDoPedido({ pedidoId: 'p10', modo: 'LOJA', autor: AUTOR });
        assert.deepEqual(marcadas(h), ['rA']);
        const n = h.e.rotaUpdates.length;
        await svc.gravarDoPedido({ pedidoId: 'p2', modo: 'CADASTRO', autor: AUTOR }); // rA já marcada
        assert.equal(h.e.rotaUpdates.length, n, 'rota já marcada não é regravada');
    } finally { h.restaurar(); }
});

test('8b) limparDoPedido, endereço digitado do pedido e escolha do Kit marcam a rota', async () => {
    let h = novoH();
    try {
        assert.equal((await svc.limparDoPedido({ pedidoId: 'p7', autor: AUTOR })).limpo, true);
        assert.deepEqual(marcadas(h), ['rA']);
    } finally { h.restaurar(); }
    h = novoH();
    try {
        const r = await svc.gravarEnderecoDoPedido({ pedidoId: 'p5', texto: 'Rua Nova, 10', autor: AUTOR });
        assert.equal(r.gravado, true);
        assert.deepEqual(marcadas(h), ['rA']);
    } finally { h.restaurar(); }
    h = novoH({ kits: [{ id: 'k1', numero: 5, status: 'CONFIRMADO', modo: 'entrega', pedidoId: 'p5', enderecoEntrega: 'Rua Velha 1', linkLocalizacao: null, enderecoEditadoEquipeEm: null, updatedAt: new Date('2026-12-09T09:00:00Z') }] });
    try {
        h.trocar(require('../config/database').kitFestaPedido, 'findUnique', async () => ({ ...h.e.kits[0] }));
        h.trocar(require('../config/database').kitFestaPedido, 'updateMany', async () => ({ count: 1 }));
        const r = await svc.gravarEnderecoDoKit({ kitId: 'k1', texto: 'Rua Nova do Kit, 99', autor: AUTOR });
        assert.equal(r.gravado, true);
        assert.deepEqual(marcadas(h), ['rA']);
    } finally { h.restaurar(); }
});

test('8c) mexer na LOJA (endereço, ponto, desativar) marca as rotas dos pedidos desse cliente em carga — e só elas', async () => {
    const casos = [
        ['endereço', () => svc.gravarDoCliente({ clienteUuid: 'cB', endereco: { logradouro: 'Rua Nova da Loja', cidade: 'Joinville' }, origem: 'EQUIPE', autor: AUTOR })],
        ['ponto', () => svc.gravarPontoDoCliente({ clienteUuid: 'cB', pontoGps: '-26.31,-48.84', autor: AUTOR })],
        ['desativar', () => svc.desativar({ clienteUuid: 'cB', origem: 'EQUIPE', autor: AUTOR })],
    ];
    for (const [nome, executar] of casos) {
        const h = novoH();
        try {
            const r = await executar();
            assert.ok(r.gravado === true || r.desativado === true, nome);
            assert.deepEqual(marcadas(h), ['rA'], `${nome}: rA cita pedidos de B em carga; rB (M2) e rC (cliente D) ficam intactas`);
        } finally { h.restaurar(); }
    }
    // reenvio idêntico do ponto: não grava, não marca
    const h = novoH();
    try {
        const r = await svc.gravarPontoDoCliente({ clienteUuid: 'cB', pontoGps: PONTO_LOJA_B, autor: AUTOR });
        assert.equal(r.gravado, false);
        assert.deepEqual(marcadas(h), []);
    } finally { h.restaurar(); }
});

test('8d) ligar e desligar o recurso marca as rotas de quem tem loja; mexer só no "editor" não', async () => {
    let h = montar({ config: DESLIGADO, pedLocais: PL(), rotas: rotasMarca() });
    try {
        await svc.gravarConfig({ editor: true }, AUTOR);
        assert.deepEqual(marcadas(h), [], 'só o editor: o significado do ponto não mudou');
        await svc.gravarConfig({ exibir: true, operacao: true, mapa: true }, AUTOR);
        assert.deepEqual(marcadas(h), ['rA'], 'ligou: rotas de clientes com loja ficam velhas');
        h.e.rotas.forEach((r) => { r.resumo.recalcularNecessario = false; });
        await svc.gravarConfig({ mapa: false }, AUTOR);
        assert.deepEqual(marcadas(h), ['rA'], 'desligou: idem');
    } finally { h.restaurar(); }
    h = montar({ config: LIGADO, pedLocais: PL(), rotas: rotasMarca() });
    try {
        await svc.gravarConfig({ editor: false }, AUTOR); // continua ligado (as 3 flags)
        assert.deepEqual(marcadas(h), []);
    } finally { h.restaurar(); }
});

test('8e) flag DESLIGADA: gravar local não consulta nem escreve em roteirizacoes', async () => {
    const h = montar({ config: DESLIGADO, pedLocais: PL(), rotas: rotasMarca() });
    try {
        await svc.gravarDoPedido({ pedidoId: 'p7', modo: 'CADASTRO', autor: AUTOR });
        await svc.gravarPontoDoCliente({ clienteUuid: 'cB', pontoGps: '-26.31,-48.84', autor: AUTOR });
        assert.equal(h.c.queryRaw, 0);
        assert.deepEqual(h.e.rotaUpdates, []);
        assert.deepEqual(marcadas(h), []);
    } finally { h.restaurar(); }
});

test('8f) falha ao marcar a rota NUNCA desfaz a gravação do local (vai para o log)', async () => {
    const h = novoH();
    try {
        h.e.falhaRotaWrite = true;
        const r = await svc.gravarDoPedido({ pedidoId: 'p7', modo: 'CADASTRO', autor: AUTOR });
        assert.equal(r.gravado, true);
        assert.equal(h.e.pedLocais.find((l) => l.pedidoId === 'p7').modo, 'CADASTRO', 'a escolha ficou gravada');
        assert.ok(h.e.logs.some((l) => /\[RotaSalva\]/.test(l)), 'a falha foi logada');
        // erro ao ler a config também não derruba a gravação
        h.e.falhaRotaWrite = false;
        h.e.falhaConfig = true; svc._limparCacheConfig();
        const r2 = await svc.gravarDoPedido({ pedidoId: 'p2', modo: 'CADASTRO', autor: AUTOR });
        assert.equal(r2.gravado, true);
    } finally { h.restaurar(); }
});

test('8g) trocar o cliente do pedido avisa a rota salva (hook no pedidoService, depois da transação, só com o recurso ligado)', async () => {
    const h = novoH();
    try {
        await svc.marcarRotasSeLigado({ pedidoIds: ['p7'] });
        assert.deepEqual(marcadas(h), ['rA']);
    } finally { h.restaurar(); }
    const fonte = fs.readFileSync(path.join(__dirname, '../services/pedidoService.js'), 'utf8');
    const iTx = fonte.indexOf('let trocouClienteDoPedido = false');
    const iApaga = fonte.indexOf("tx.pedidoLocalEntrega.deleteMany({ where: { pedidoId: id } });\n                trocouClienteDoPedido = true;");
    const iHook = fonte.indexOf("if (trocouClienteDoPedido) await require('./localEntregaService').marcarRotasSeLigado({ pedidoIds: [id] });");
    assert.ok(iTx > 0 && iApaga > iTx && iHook > iApaga, 'a marca é ligada à troca de cliente e roda depois da transação');
    assert.ok(fonte.slice(iApaga, iHook).includes("{ timeout: 20000, maxWait: 10000 }"), 'o hook está depois do fim da $transaction (com timeout)');
});

// ── 9. cinto ─────────────────────────────────────────────────────────────────
const rotaDoMotorista = (extra = {}) => {
    const r = ROTA_SALVA();
    r.sequencia = [
        { ...r.sequencia[1], pedidoId: 'p10' }, // cadastro (sem chaveLocal)
        { ...r.sequencia[2], pedidoId: 'p12' },
        { ...r.sequencia[0], pedidoId: 'p7', ...extra }, // p7 hoje é LOJA
    ];
    r.semGPS = [];
    return r;
};

test('9) cinto do GET /roteirizar: rota guardada com o pedido no cadastro, mas hoje na loja → recalcularNecessario true (e a marca é gravada)', async () => {
    const h = montar({ config: LIGADO, pedLocais: PL(), rotas: [rotaDoMotorista()] });
    try {
        await comServidor(async (chamar) => {
            const r = (await chamarReq(chamar, 'roteirizarGet')).json;
            assert.equal(r.recalcularNecessario, true);
            assert.equal(r.resumo.recalcularNecessario, true);
            assert.equal(h.e.rotas[0].resumo.recalcularNecessario, true, 'a marca ficou gravada');
            // segunda leitura: já marcada, nem consulta de novo
            const antes = h.c.pedidoFindMany;
            const r2 = (await chamarReq(chamar, 'roteirizarGet')).json;
            assert.equal(r2.recalcularNecessario, true);
            assert.equal(h.c.pedidoFindMany, antes);
        });
    } finally { h.restaurar(); }
});

test('9b) cinto: sem diferença = resposta idêntica à de hoje; mudou o PONTO da loja = desatualizada', async () => {
    const guardado = { chaveLocal: 'c:cB:loja', gps: { lat: -26.3, lng: -48.85 } };
    let h = montar({ config: LIGADO, pedLocais: PL(), rotas: [rotaDoMotorista(guardado)] });
    try {
        await comServidor(async (chamar) => {
            const r = (await chamarReq(chamar, 'roteirizarGet')).json;
            assert.equal(r.recalcularNecessario, false);
            assert.equal(h.e.rotaUpdates.length, 0, 'nada gravado');
            assert.deepEqual(Object.keys(r), ['sequencia', 'semGPS', 'resumo', 'recalcularNecessario', 'dadosConfig', 'updatedAt']);
        });
    } finally { h.restaurar(); }
    h = montar({ config: LIGADO, pedLocais: PL(), rotas: [rotaDoMotorista({ ...guardado, gps: { lat: -26.0, lng: -48.0 } })] });
    try {
        await comServidor(async (chamar) => { assert.equal((await chamarReq(chamar, 'roteirizarGet')).json.recalcularNecessario, true); });
    } finally { h.restaurar(); }
});

test('9c) cinto: flag desligada = zero consulta extra; falha de leitura é tolerada (200, sem inventar aviso)', async () => {
    let h = montar({ config: DESLIGADO, pedLocais: PL(), rotas: [rotaDoMotorista()] });
    try {
        await comServidor(async (chamar) => {
            const r = (await chamarReq(chamar, 'roteirizarGet')).json;
            assert.equal(r.recalcularNecessario, false);
            assert.equal(h.c.pedidoFindMany, 0); assert.equal(h.c.pedidoLocal, 0); assert.equal(h.c.clienteLocal, 0);
        });
    } finally { h.restaurar(); }
    h = montar({ config: LIGADO, pedLocais: PL(), rotas: [rotaDoMotorista()] });
    try {
        h.e.falhaLocal = true;
        await comServidor(async (chamar) => {
            const r = await chamarReq(chamar, 'roteirizarGet');
            assert.equal(r.status, 200);
            assert.equal(r.json.recalcularNecessario, false);
        });
    } finally { h.restaurar(); }
});

test('9d) estaDesatualizada (pura): pedido já entregue/ausente não conta; "sem chave" = cadastro', () => {
    const rota = { sequencia: [{ pedidoId: 'a', gps: { lat: 1, lng: 2 } }, { pedidoId: 'b', chaveLocal: 'c:X:loja', gps: { lat: -26.3, lng: -48.85 } }], semGPS: [{ pedidoId: 'c', chaveLocal: 'p:c' }] };
    const base = { pendente: true, fora: false, chave: null, ponto: null };
    assert.equal(rotaSalva.estaDesatualizada(rota, new Map([['a', base], ['b', { pendente: true, fora: true, chave: 'c:X:loja', ponto: '-26.3,-48.85' }], ['c', { pendente: true, fora: true, chave: 'p:c', ponto: null }]])), false);
    assert.equal(rotaSalva.estaDesatualizada(rota, new Map([['a', { ...base, fora: true, chave: 'c:X:loja', ponto: '-26.3,-48.85' }]])), true, 'o item do cadastro virou loja');
    assert.equal(rotaSalva.estaDesatualizada(rota, new Map([['a', { ...base, pendente: false, fora: true, chave: 'c:X:loja' }]])), false, 'já entregue não conta');
    assert.equal(rotaSalva.estaDesatualizada(rota, new Map([['c', { pendente: true, fora: true, chave: 'p:c', ponto: '-26.3,-48.8' }]])), true, 'o avulso ganhou ponto (link novo)');
    assert.equal(rotaSalva.estaDesatualizada(rota, new Map()), false);
    assert.equal(rotaSalva.estaDesatualizada(null, new Map([['a', base]])), false);
});

// ── 10. aplicar-divisao preservado ───────────────────────────────────────────
test('10) aplicar-divisao (caracterização): paradas movidas saem da rota salva, rota vazia é apagada, rota afetada é marcada, totais preservados; $transaction com timeout — com a flag LIGADA também', async () => {
    for (const config of [DESLIGADO, LIGADO]) {
        const h = montar({ config, pedLocais: PL() });
        try {
            await comServidor(async (chamar) => {
                const r = await chamarReq(chamar, 'aplicar');
                assert.equal(r.status, 200, JSON.stringify(r.json));
                assert.deepEqual(r.json.cargasAfetadas.sort(), ['E1', 'E2']);
                const rot1 = h.e.rotas.find((x) => x.id === 'rot1');
                assert.deepEqual(rot1.sequencia.map((i) => i.pedidoId), ['p10', 'p12'], 'p7 saiu da rota de M1');
                assert.deepEqual(rot1.sequencia.map((i) => i.sequencia), [1, 2], 'renumerada');
                assert.equal(rot1.resumo.totalParadas, 2);
                assert.equal(rot1.resumo.recalcularNecessario, true);
                assert.equal(rot1.resumo.duracaoTotalMin, 60); assert.equal(rot1.resumo.distanciaTotalKm, '20.0');
                assert.deepEqual(h.e.rotaDeletes, ['rot3'], 'rota que ficou sem paradas deixa de existir');
                assert.equal(h.e.rotas.find((x) => x.id === 'rot2').resumo.recalcularNecessario, true, 'M2 ganhou pedido: só avisa');
                assert.deepEqual(h.e.txOpts, [{ timeout: 20000, maxWait: 10000 }]);
                if (config === DESLIGADO) {
                    assert.equal(JSON.stringify(h.e.rotaUpdates), golden.aplicar.rotaUpdates, 'as escritas são as mesmas do HEAD');
                }
            });
        } finally { h.restaurar(); }
    }
});

// ── 11. falha de leitura ─────────────────────────────────────────────────────
test('11) leitura do local falhou: mapa, sugerir, estimar e roteirizar respondem ERRO claro (não 200 com o cadastro); lock liberado; GET tolerante', async () => {
    for (const falha of ['falhaLocal', 'falhaConfig']) {
        const h = montar({ config: LIGADO, pedLocais: PL(), rotas: [rotaDoMotorista()] });
        try {
            h.e[falha] = true; svc._limparCacheConfig();
            await comServidor(async (chamar) => {
                for (const nome of ['mapa', 'sugerir', 'estimar', 'roteirizar']) {
                    const r = await chamarReq(chamar, nome);
                    assert.equal(r.status, 500, `${falha}/${nome}`);
                    assert.equal(r.json.codigo, 'LOCAL_ENTREGA_INDISPONIVEL', `${falha}/${nome}`);
                    assert.equal(r.json.error, 'Não deu para ler o local de entrega dos pedidos agora. Tente de novo.');
                    assert.equal(osrm.getLock(), null, `${falha}/${nome}: lock do OSRM liberado`);
                }
                assert.equal(h.e.rotaUpserts.length, 0, 'nenhuma rota foi calculada com o endereço do cadastro');
                if (falha === 'falhaLocal') assert.equal((await chamarReq(chamar, 'roteirizarGet')).status, 200);
            });
        } finally { h.restaurar(); }
    }
});

// Falha de leitura da config (banco lento) × último valor conhecido: a leitura nova NÃO pode derrubar quem está com o recurso DESLIGADO.
// Prepara: uma leitura com sucesso (aquece o "último valor conhecido"), vence o cache de 30s e passa a falhar.
const aquecerEFalhar = async (h, chamar) => {
    assert.equal((await chamarReq(chamar, 'mapa')).status, 200); // leitura com sucesso da config
    svc._expirarCacheConfig(); h.e.falhaConfig = true;
};

test('11b) config falha e o ÚLTIMO valor conhecido era LIGADO: mapa, sugerir, estimar e roteirizar = 500 LOCAL_ENTREGA_INDISPONIVEL (fail-closed)', async () => {
    const h = montar({ config: LIGADO, pedLocais: PL(), rotas: [rotaDoMotorista()] });
    try {
        await comServidor(async (chamar) => {
            await aquecerEFalhar(h, chamar);
            for (const nome of ['mapa', 'sugerir', 'estimar', 'roteirizar']) {
                const r = await chamarReq(chamar, nome);
                assert.equal(r.status, 500, nome);
                assert.equal(r.json.codigo, 'LOCAL_ENTREGA_INDISPONIVEL', nome);
                assert.equal(osrm.getLock(), null, `${nome}: lock liberado`);
            }
            assert.equal(h.e.rotaUpserts.length, 0);
        });
    } finally { h.restaurar(); }
});

test('11c) config falha e o ÚLTIMO valor conhecido era DESLIGADO: as rotas seguem como desligadas — resposta IGUAL ao golden, sem 500, com log', async () => {
    const h = montar({ config: DESLIGADO });
    try {
        await comServidor(async (chamar) => {
            await aquecerEFalhar(h, chamar);
            for (const nome of ['mapa', 'sugerir', 'estimar', 'roteirizar']) {
                const r = await chamarReq(chamar, nome);
                assert.equal(r.status, 200, nome);
                assert.equal(r.texto, golden[nome].texto, `${nome}: tem que ser a resposta de sempre`);
                assert.equal(osrm.getLock(), null, `${nome}: lock liberado`);
            }
            assert.deepEqual([h.c.pedidoLocal, h.c.clienteLocal, h.c.kit], [0, 0, 0], 'desligado: nenhuma consulta ao local');
            assert.ok(h.e.logs.some((l) => l.includes('[LocalEntrega]') && l.includes('DESLIGADO')), 'a falha foi para o log: ' + JSON.stringify(h.e.logs));
        });
    } finally { h.restaurar(); }
});

test('11d) config NUNCA conhecida (cache frio, processo novo) e banco falhando: 500 mesmo que o recurso esteja desligado (não dá para saber)', async () => {
    const h = montar({ config: DESLIGADO });
    try {
        h.e.falhaConfig = true; svc._limparCacheConfig(); // _limparCacheConfig também esquece o último valor conhecido
        await comServidor(async (chamar) => {
            for (const nome of ['mapa', 'sugerir', 'estimar', 'roteirizar']) {
                const r = await chamarReq(chamar, nome);
                assert.equal(r.status, 500, nome);
                assert.equal(r.json.codigo, 'LOCAL_ENTREGA_INDISPONIVEL', nome);
            }
        });
    } finally { h.restaurar(); }
});

test('11e) a tolerância vale SÓ para mapa/rota: a trava (anexarSeLigado propagar, recursoLigado estrito) continua fail-closed mesmo com último valor DESLIGADO', async () => {
    const h = montar({ config: DESLIGADO });
    try {
        await comServidor(async (chamar) => {
            await aquecerEFalhar(h, chamar);
            await assert.rejects(() => svc.anexarSeLigado(H.PEDIDOS(), { propagar: true }), /banco lento/);
            await assert.rejects(() => svc.recursoLigado({ estrito: true }), /banco lento/);
            await assert.rejects(() => svc.lerConfigInterna({ estrito: true }), /banco lento/);
            assert.equal((await svc.lerConfigInterna()).exibir, false); // não-estrito: desligada + log (como sempre)
        });
    } finally { h.restaurar(); }
});

test('11f) a falha tolerada NÃO vai para o cache e o valor conhecido se atualiza: banco volta e o recurso foi ligado → a rota já enxerga LIGADO', async () => {
    const h = montar({ config: DESLIGADO, pedLocais: PL() });
    try {
        await comServidor(async (chamar) => {
            await aquecerEFalhar(h, chamar);
            assert.equal((await chamarReq(chamar, 'mapa')).status, 200); // tolerado como desligado
            h.e.falhaConfig = false; h.e.config = LIGADO; // banco volta, alguém ligou o recurso
            const r = await chamarReq(chamar, 'mapa');
            assert.equal(r.status, 200);
            assert.ok(varrer(r.json, (k) => k === 'localEntrega' || k === 'faltaEscolher').length > 0, 'enxerga o recurso LIGADO assim que o banco volta');
            // e se o banco falhar de novo agora, o último conhecido é LIGADO → fail-closed
            svc._expirarCacheConfig(); h.e.falhaConfig = true;
            assert.equal((await chamarReq(chamar, 'mapa')).status, 500);
        });
    } finally { h.restaurar(); }
});
