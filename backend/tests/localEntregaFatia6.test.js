// Fatia 6 do Local de entrega (resto das cidades e agenda) — tudo com o prisma simulado (sem banco).
//   • flag desligada: respostas IDÊNTICAS ao golden (gerado com o HEAD da Fatia 5) e NENHUMA consulta às tabelas do local
//   • cliente sem outra loja ligado: idêntico ao golden
//   • cliente com Araquari (cadastro) + Joinville (loja/outro endereço): cada tela/endpoint diz Joinville para a entrega de Joinville
//   • estrela de prioridade usa a mesma régua do "Organizar rota"; agenda; gancho da troca de local (agenda + versão da carga)
//   • falha de leitura: telas fail-open (cadastro + log), agenda fail-closed sem escrever
process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-de-teste-local-entrega';
const test = require('node:test');
const assert = require('node:assert/strict');
const prisma = require('../config/database');
const H = require('./helpers/localEntregaFatia6Banco');
const golden = require('./helpers/localEntregaFatia6.golden.json');
const svc = require('../services/localEntregaService');
const gcal = require('../services/googleCalendarService');
const gdrive = require('../services/googleDriveService');
const conferenciaCarga = require('../services/conferenciaCargaService');
const separacaoSvc = require('../services/separacaoCargaService');
const { google } = require('googleapis');
const { cidadeDaEntrega } = require('../utils/enderecoEntrega');

const ligado = (extra = {}) => H.montar({ config: H.LIGADO, ...extra });
const desligado = (extra = {}) => H.montar({ config: H.DESLIGADO, ...extra });
const esperar = () => new Promise((r) => setImmediate(r));

// procura uma chave em qualquer profundidade
function temChave(valor, chave) {
    if (Array.isArray(valor)) return valor.some((v) => temChave(v, chave));
    if (valor && typeof valor === 'object') return Object.entries(valor).some(([k, v]) => k === chave || temChave(v, chave));
    return false;
}
// O golden é de ANTES do nome da nota (12/2026): os 3 campos novos (additivos) são tirados do ATUAL antes de comparar —
// continua provando "o resto idêntico". Os próprios campos novos são testados em 3b e em nomeCliente.test.js.
const CAMPOS_NOME_NOTA = ['clienteRazao', 'clienteFantasia', 'nfNumero'];
const semNome = (v) => JSON.parse(JSON.stringify(v, (k, val) => (CAMPOS_NOME_NOTA.includes(k) ? undefined : val)));
const porId = (lista, id) => lista.find((x) => x.id === id);
const pedidoDaCarga = (json, etiqueta) => json.carga.pedidos.find((p) => p.etiqueta === etiqueta);

async function pegar(nome, config = H.LIGADO, extra = {}) {
    const h = H.montar({ config, ...extra });
    try {
        let r;
        await H.comServidor(async (chamar) => { r = await H.chamarReq(chamar, nome); });
        return { r, h, json: H.normalizar(r.json) };
    } finally { h.restaurar(); }
}

// ── 1. flag DESLIGADA: idêntico ao golden e zero consulta ao local ───────────
test('1) flag DESLIGADA: rotas, conferência da carga e agenda == golden (HEAD da Fatia 5), sem chave localEntrega e sem consulta ao local', async () => {
    const h = desligado();
    try {
        await H.comServidor(async (chamar) => {
            for (const nome of Object.keys(H.REQS)) {
                const r = await H.chamarReq(chamar, nome);
                const esperado = golden.rotas[nome];
                assert.equal(r.status, esperado.status, nome);
                assert.deepEqual(semNome(H.normalizar(r.json)), esperado.json, `${nome}: resposta difere do golden`);
                assert.equal(temChave(r.json, 'localEntrega'), false, `${nome}: com a flag desligada não pode existir localEntrega`);
                if (nome.startsWith('prioridade')) assert.equal(JSON.stringify(h.e.pedidoUpdates.filter((u) => u.id === nome.slice(-2).toLowerCase())), JSON.stringify(JSON.parse(esperado.pedidoUpdates)), `${nome}: gravação difere`);
            }
        });
        const conf = await H.rodarConferenciaCarga();
        assert.deepEqual(semNome(conf), golden.conferenciaCarga, 'conferência da carga difere do golden');
        assert.equal(temChave(conf, 'localEntrega'), false);
        assert.deepEqual(H.eventosDaAgenda(h), golden.agenda, 'evento da agenda difere do golden');
        assert.deepEqual({ pedidoLocal: h.c.pedidoLocal, clienteLocal: h.c.clienteLocal, kit: h.c.kit }, { pedidoLocal: 0, clienteLocal: 0, kit: 0 }, 'flag desligada não pode consultar as tabelas do local');
    } finally { h.restaurar(); }
});

test('1b) flag DESLIGADA com cidade do cadastro com espaço sobrando: sai como veio (nada é aparado)', async () => {
    const clientes = H.CLIENTES();
    clientes.cA.End_Cidade = '  Araquari ';
    const { json } = await pegar('separacao', H.DESLIGADO, { clientes });
    assert.equal(pedidoDaCarga(json, '#2006').cidade, '  Araquari ');
});

// ── 2. cliente SEM outra loja, recurso ligado: idêntico ao golden ───────────
test('2) cliente A (sem loja) com o recurso LIGADO: separação, conferência, gerencial, detalhe, dashboard, estrela e agenda == golden', async () => {
    const sep = await pegar('separacao');
    assert.deepEqual(semNome(pedidoDaCarga(sep.json, '#2006')), pedidoDaCarga(golden.rotas.separacao.json, '#2006'));
    const cm = await pegar('confMotorista');
    assert.deepEqual(semNome(pedidoDaCarga(cm.json, '#2006')), pedidoDaCarga(golden.rotas.confMotorista.json, '#2006'));
    const ger = await pegar('gerencial');
    assert.deepEqual(porId(ger.json.data, 'q8'), porId(golden.rotas.gerencial.json.data, 'q8'));
    const det = await pegar('detalheQ8');
    assert.deepEqual(det.json, golden.rotas.detalheQ8.json);
    const dash = await pegar('dashboard');
    assert.deepEqual(dash.json.rotaHoje.proximas.find((x) => x.pedidoId === 'q6'), golden.rotas.dashboard.json.rotaHoje.proximas.find((x) => x.pedidoId === 'q6'));
    const est = await pegar('prioridadeQ6');
    assert.deepEqual({ status: est.r.status, json: est.json }, { status: golden.rotas.prioridadeQ6.status, json: golden.rotas.prioridadeQ6.json });

    const h = ligado();
    try {
        const conf = await H.rodarConferenciaCarga();
        assert.deepEqual(semNome(porId(conf.itens, 'q6')), porId(golden.conferenciaCarga.itens, 'q6'));
        assert.deepEqual(semNome(porId(conf.itens, 'q8')), porId(golden.conferenciaCarga.itens, 'q8'));
        const iA = H.BIPES.indexOf('2006');
        assert.deepEqual(semNome(conf.bipes[iA]), golden.conferenciaCarga.bipes[iA], 'bipe do cliente A difere do golden');
        // agenda: pedido de A (sem local) continua com a MESMA descrição
        const p = h.e.pedidos.find((x) => x.id === 'q6');
        await svc.anexarSeLigado([p]);
        assert.equal(p.localEntrega, undefined);
        assert.deepEqual(H.eventosDaAgenda(h).q6, golden.agenda.q6);
    } finally { h.restaurar(); }
});

// ── 3. cliente B (Araquari + Joinville), recurso ligado ──────────────────────
test('3a) cenário: q4 é mesmo "falta escolher" e q5 (anterior à loja) é cadastro', async () => {
    const h = ligado();
    try {
        const ps = ['q1', 'q2', 'q3', 'q4', 'q5'].map((id) => h.e.pedidos.find((p) => p.id === id));
        await svc.anexarSeLigado(ps);
        assert.equal(ps[0].localEntrega, undefined);                       // CADASTRO escolhido: sem chave
        assert.equal(ps[1].localEntrega.origem, 'LOCAL_CLIENTE');
        assert.equal(ps[2].localEntrega.origem, 'PEDIDO');
        assert.equal(ps[3].localEntrega.faltaEscolher, true);
        assert.equal(ps[4].localEntrega, undefined);
    } finally { h.restaurar(); }
});

for (const [nome, rotulo] of [['separacao', 'separação da carga'], ['confMotorista', 'conferência do motorista']]) {
    test(`3b) ${rotulo}: a entrega de Joinville diz Joinville (e leva o local), o resto fica no cadastro`, async () => {
        const { json } = await pegar(nome);
        const g = golden.rotas[nome].json;
        const t = (et) => pedidoDaCarga(json, et);
        assert.equal(t('#2001').cidade, 'Araquari'); assert.equal('localEntrega' in t('#2001'), false);
        assert.equal(t('#2002').cidade, 'Joinville'); assert.equal(t('#2002').localEntrega.origem, 'LOCAL_CLIENTE');
        assert.equal(t('ZZ#2003').cidade, 'Joinville'); assert.equal(t('ZZ#2003').localEntrega.origem, 'PEDIDO');
        assert.equal(t('#2004').cidade, 'Araquari'); assert.equal('localEntrega' in t('#2004'), false); // falta escolher = cadastro
        assert.equal(t('#2005').cidade, 'Araquari'); assert.equal('localEntrega' in t('#2005'), false); // anterior à loja
        assert.equal(t('#2006').cidade, 'Araquari');
        // nome da NOTA (12/2026): razão + fantasia (diferentes no fixture do cliente A) + nº da NF (sem nota no fixture = null)
        assert.equal(t('#2006').clienteRazao, 'Nome cA'); assert.equal(t('#2006').clienteFantasia, 'Fantasia cA'); assert.equal(t('#2006').nfNumero, null);
        assert.equal(t('#2006').cliente, 'Fantasia cA'); // campo antigo intacto
        // contrato: mesma ordem, mesma assinatura (trocar o local não invalida a separação em andamento), campos antigos intactos
        assert.deepEqual(json.carga.pedidos.map((p) => p.id), g.carga.pedidos.map((p) => p.id));
        assert.equal(json.carga.assinatura, g.carga.assinatura);
        for (const p of json.carga.pedidos) {
            const antes = g.carga.pedidos.find((x) => x.id === p.id);
            const { cidade, localEntrega, clienteRazao, clienteFantasia, nfNumero, ...resto } = p; // eslint-disable-line no-unused-vars
            const { cidade: c0, ...resto0 } = antes; // eslint-disable-line no-unused-vars
            assert.deepEqual(resto, resto0, `${p.etiqueta}: só cidade (e localEntrega) podem mudar`);
        }
        assert.deepEqual(json.carga.produtos, g.carga.produtos);
    });
}

test('3c) conferência da carga (itens e bipe): Joinville para a entrega de Joinville; amostra continua com a cidade do cadastro', async () => {
    const h = ligado();
    try {
        const conf = await H.rodarConferenciaCarga();
        const it = (id) => porId(conf.itens, id);
        assert.equal(it('q1').cidade, 'Araquari'); assert.equal('localEntrega' in it('q1'), false);
        assert.equal(it('q2').cidade, 'Joinville'); assert.equal(it('q2').localEntrega.origem, 'LOCAL_CLIENTE');
        assert.equal(it('q3').cidade, 'Joinville'); assert.equal(it('q3').localEntrega.origem, 'PEDIDO');
        assert.equal(it('q4').cidade, 'Araquari'); assert.equal('localEntrega' in it('q4'), false);
        assert.equal(it('q5').cidade, 'Araquari');
        assert.equal(it('q7').cidade, 'Joinville'); // já entregue: o resolvedor lê a foto gravada
        // bipe: por número, por chave da NF-e (q2) e por recibo ZZ (q3) — todos resolvem o item com o local certo
        const b = (i) => conf.bipes[i].r;
        assert.equal(b(1).resultado, 'CONFERIDA'); assert.equal(b(1).item.cidade, 'Joinville'); assert.equal(b(1).item.localEntrega.origem, 'LOCAL_CLIENTE');
        assert.equal(b(2).item.cidade, 'Joinville'); assert.equal(b(2).item.localEntrega.origem, 'PEDIDO');
        assert.equal(b(3).item.cidade, 'Araquari');
        // resto do item e da contagem == golden
        conf.bipes.forEach((x, i) => {
            const g = golden.conferenciaCarga.bipes[i].r;
            assert.equal(x.r.resultado, g.resultado);
            assert.equal(x.r.mensagem, g.mensagem);
            assert.equal(`${x.r.conferidas}/${x.r.total}/${x.r.faltam}`, `${g.conferidas}/${g.total}/${g.faltam}`);
        });
        // faltantes (lista da tela): o item de Joinville traz a cidade de Joinville
        assert.deepEqual(conf.faltantes.map((f) => f.id), golden.conferenciaCarga.faltantes.map((f) => f.id));
    } finally { h.restaurar(); }
});

test('3d) conferência da carga: AMOSTRA fica com a cidade do cadastro do cliente (e sem localEntrega)', async () => {
    const h = ligado();
    try {
        h.trocar(prisma.amostra, 'findMany', async () => [{ id: 'am1', numero: 7, embarqueId: 'E1', status: 'LIBERADO', cargaConferidaEm: null, cargaConferidaPorId: null, cargaConferidaPorNome: null, cargaConferidaOrigem: null, cliente: H.CLIENTES().cB, lead: null }]);
        const itens = await conferenciaCarga.itensDaCarga('E1');
        const am = itens.find((i) => i.tipo === 'amostra');
        assert.equal(am.cidade, 'Araquari');
        assert.equal('localEntrega' in am, false);
        assert.equal(itens.find((i) => i.id === 'q2').cidade, 'Joinville');
    } finally { h.restaurar(); }
});

test('3e) gerencial e detalhe: entrega concluída na loja traz o local (a foto gravada); cadastro sem chave', async () => {
    const ger = await pegar('gerencial');
    const q7 = porId(ger.json.data, 'q7');
    assert.equal(q7.localEntrega.origem, 'LOCAL_CLIENTE');
    assert.equal(q7.localEntrega.cidade, 'Joinville');
    assert.equal(cidadeDaEntrega(q7.localEntrega, q7.cliente.End_Cidade), 'Joinville');
    assert.equal(q7.cliente.End_Cidade, 'Araquari', 'o bloco do cliente continua sendo o do cadastro');
    assert.equal('localEntrega' in porId(ger.json.data, 'q8'), false);
    // o JSON ganha só localEntrega: o resto é o do golden
    const { localEntrega, ...resto } = q7; // eslint-disable-line no-unused-vars
    assert.deepEqual(resto, porId(golden.rotas.gerencial.json.data, 'q7'));

    const det = await pegar('detalheQ2'); // (id q7)
    assert.equal(det.json.localEntrega.origem, 'LOCAL_CLIENTE');
    assert.match(det.json.localEntrega.texto, /Rua L, 10/);
    const { localEntrega: le, ...restoDet } = det.json; // eslint-disable-line no-unused-vars
    assert.deepEqual(restoDet, golden.rotas.detalheQ2.json);
});

test('3f) gerencial e detalhe: não acrescentam End_* ao cliente da resposta (o select continua o de hoje)', async () => {
    const ger = await pegar('gerencial');
    assert.deepEqual(Object.keys(porId(ger.json.data, 'q7').cliente).sort(), Object.keys(porId(golden.rotas.gerencial.json.data, 'q7').cliente).sort());
    const det = await pegar('detalheQ2');
    assert.deepEqual(Object.keys(det.json.cliente).sort(), Object.keys(golden.rotas.detalheQ2.json.cliente).sort());
});

// ── 4. cidades do dashboard do entregador ───────────────────────────────────
test('4) rota de hoje do entregador: "cidades" = cidade da ENTREGA (P1+P2 → Araquari e Joinville; só P2 → só Joinville)', async () => {
    const dash = await pegar('dashboard');
    assert.deepEqual(dash.json.rotaHoje.cidades, ['Araquari', 'Joinville']);
    // contrato: o resto do dashboard (proximas de cadastro, contadores) segue igual ao golden
    assert.deepEqual(dash.json.rotaHoje.proximas.find((x) => x.pedidoId === 'q1'), golden.rotas.dashboard.json.rotaHoje.proximas.find((x) => x.pedidoId === 'q1'));
    assert.deepEqual(dash.json.hoje, golden.rotas.dashboard.json.hoje);

    // só P2 na carga (os demais soltos): cidades = só Joinville
    const pedidos = H.PEDIDOS().map((p) => (['q2', 'q7', 'q8'].includes(p.id) ? p : { ...p, embarqueId: null }));
    const so = await pegar('dashboard', H.LIGADO, { pedidos });
    assert.deepEqual(so.json.rotaHoje.cidades, ['Joinville']);
    // e com a flag desligada a mesma situação diz Araquari (cadastro), como hoje
    const off = await pegar('dashboard', H.DESLIGADO, { pedidos });
    assert.deepEqual(off.json.rotaHoje.cidades, ['Araquari']);
});

// ── 5. função pura ──────────────────────────────────────────────────────────
test('5) cidadeDaEntrega: tabela', () => {
    const loja = { origem: 'LOCAL_CLIENTE', cidade: 'Joinville' };
    assert.equal(cidadeDaEntrega(undefined, 'Araquari'), 'Araquari');            // sem le
    assert.equal(cidadeDaEntrega(null, 'Araquari'), 'Araquari');
    assert.equal(cidadeDaEntrega({ origem: 'CADASTRO', cidade: 'Outra' }, 'Araquari'), 'Araquari');
    assert.equal(cidadeDaEntrega({ origem: 'RETIRADA', cidade: null }, 'Araquari'), 'Araquari');
    assert.equal(cidadeDaEntrega({ ...loja, faltaEscolher: true }, 'Araquari'), 'Araquari'); // falta escolher = cadastro
    assert.equal(cidadeDaEntrega(loja, 'Araquari'), 'Joinville');
    assert.equal(cidadeDaEntrega({ origem: 'PEDIDO', cidade: 'Curitiba' }, 'Araquari'), 'Curitiba');
    assert.equal(cidadeDaEntrega({ origem: 'PEDIDO', cidade: null }, 'Araquari'), 'Araquari');   // outro endereço sem cidade
    assert.equal(cidadeDaEntrega({ origem: 'PEDIDO', cidade: '   ' }, 'Araquari'), 'Araquari');
    assert.equal(cidadeDaEntrega(loja, null), 'Joinville');
    assert.equal(cidadeDaEntrega(undefined, undefined), null);                   // cadastro vazio
    assert.equal(cidadeDaEntrega(undefined, ''), '');                            // como veio (quem chama põe o `|| ''`)
    assert.equal(cidadeDaEntrega({ origem: 'PEDIDO', cidade: null }, null), null);
});

// ── 6. estrela de prioridade ────────────────────────────────────────────────
const AVULSO_Q3 = (extra = {}) => ({ pedidoId: 'q3', modo: 'AVULSO', cidade: 'Joinville', enderecoTexto: 'Rua X, 450, Bairro Y', ...extra });

test('6a) estrela em entrega fora do cadastro SEM ponto mas COM link do Google com coordenada → aceita (como o "Organizar rota")', async () => {
    const h = ligado({ pedLocais: [AVULSO_Q3({ linkLocalizacao: 'https://www.google.com/maps/@-26.30,-48.85,17z' })] });
    try {
        await H.comServidor(async (chamar) => {
            const ok = await chamar('PATCH', '/entregas/q3/prioridade', { prioridade: 1 });
            assert.equal(ok.status, 200, ok.texto);
        });
    } finally { h.restaurar(); }
});

test('6b) estrela em entrega fora do cadastro sem ponto e sem coordenada (sem link, link curto, loja sem ponto) → 400 com a mensagem de hoje', async () => {
    for (const [rotulo, pedLocais, id] of [
        ['sem link', [AVULSO_Q3()], 'q3'],
        ['link curto', [AVULSO_Q3({ linkLocalizacao: 'https://maps.app.goo.gl/abc123' })], 'q3'],
        ['loja sem ponto', [{ pedidoId: 'q2', modo: 'LOJA' }], 'q2'],
    ]) {
        const h = ligado({ pedLocais, lojas: id === 'q2' ? [H.lojaDe('cB', { pontoGps: null })] : H.LOJAS() });
        try {
            await H.comServidor(async (chamar) => {
                const r = await chamar('PATCH', `/entregas/${id}/prioridade`, { prioridade: 1 });
                assert.equal(r.status, 400, `${rotulo}: ${r.texto}`);
                assert.match(r.json.error, /não tem localização no mapa/, rotulo);
                assert.match(r.json.error, /\(Joinville\)/, rotulo);
            });
            assert.equal(h.e.pedidoUpdates.length, 0, `${rotulo}: não pode gravar prioridade`);
        } finally { h.restaurar(); }
    }
});

test('6c) estrela em entrega do cadastro: régua Ponto_GPS como hoje (200 com GPS; 400 sem GPS com a mensagem de sempre) e entrega com ponto da loja → 200', async () => {
    const comGps = await pegar('prioridadeQ6');
    assert.equal(comGps.r.status, 200);
    const lojaOk = await pegar('prioridadeQ2'); // loja de B tem ponto
    assert.equal(lojaOk.r.status, 200);
    const clientes = H.CLIENTES();
    clientes.cA.Ponto_GPS = null;
    const h = ligado({ clientes });
    try {
        await H.comServidor(async (chamar) => {
            const r = await chamar('PATCH', '/entregas/q6/prioridade', { prioridade: 1 });
            assert.equal(r.status, 400);
            assert.match(r.json.error, /não possui localização GPS cadastrada/);
        });
    } finally { h.restaurar(); }
});

test('6d) estrela: erro ao resolver o destino → cai no cadastro (log), a estrela não trava o motorista', async () => {
    const h = ligado();
    try {
        h.e.falhaLocal = true;
        await H.comServidor(async (chamar) => {
            const r = await chamar('PATCH', '/entregas/q2/prioridade', { prioridade: 1 });
            assert.equal(r.status, 200, r.texto); // cB tem Ponto_GPS no cadastro
        });
        assert.ok(h.e.logs.some((l) => l.includes('[LocalEntrega]')), 'deve logar');
    } finally { h.restaurar(); }
});

// ── 7. Google Agenda ────────────────────────────────────────────────────────
const comNoLocal = (h, id) => { const p = h.e.pedidos.find((x) => x.id === id); return p; };

test('7a) montarPedidoDelivery: outra loja traz o endereço da loja + cidade e NÃO traz a rua do cadastro; outro endereço; "falta escolher" ganha o aviso', async () => {
    const h = ligado();
    try {
        const ps = ['q1', 'q2', 'q3', 'q4'].map((id) => comNoLocal(h, id));
        await svc.anexarSeLigado(ps);
        // monta a descrição com o local JÁ anexado nos pedidos (anexarSeLigado acima)
        const montar = (id) => {
            const p = comNoLocal(h, id);
            return gcal._montarPedidoDelivery({ ...structuredClone(p), cliente: structuredClone(h.e.clientes[p.clienteId]), vendedor: { nome: 'Vendedor Um' } }, 'PEDIDO');
        };
        const q2 = montar('q2').descricao;
        assert.match(q2, /Entrega em outra loja: Rua L, 10, Bairro L, Joinville - SC, 89200-000/);
        assert.doesNotMatch(q2, /Rua B/);       // a rua do cadastro de B
        assert.doesNotMatch(q2, /^Endereço:/m);
        const q3 = montar('q3').descricao;
        assert.match(q3, /Entrega em outro endereço: Rua X, 450, Bairro Y \(Joinville\)/); // o texto não cita a cidade → ela é acrescentada
        assert.doesNotMatch(q3, /Rua B/);
        const q4 = montar('q4').descricao;
        assert.match(q4, /⚠ Local de entrega ainda não escolhido \(endereço abaixo é do cadastro\)/);
        assert.match(q4, /Endereço: Rua B, 1, Centro, Araquari/);
        // cadastro escolhido (sem chave): descrição de sempre
        assert.equal(montar('q1').descricao, golden.agenda.q1.descricao);
        // o título e o resto do evento não mudam
        assert.equal(montar('q2').titulo, golden.agenda.q2.titulo);
    } finally { h.restaurar(); }
});

function prepararAgenda(h) {
    const chamadas = { insert: [], update: [], delete: [] };
    h.e.gcalConfig = { calendarId: 'cal1' };
    gcal.limparCacheConfig();
    h.trocar(gdrive, 'carregarConfig', async () => ({ ativo: true, clientId: 'a', clientSecret: 'b', refreshToken: 'c' }));
    let n = 0;
    const falso = { events: {
        insert: async (a) => { chamadas.insert.push(a.requestBody); return { data: { id: `ev${++n}` } }; },
        update: async (a) => { chamadas.update.push({ eventId: a.eventId, ...a.requestBody }); return { data: { id: a.eventId } }; },
        delete: async (a) => { chamadas.delete.push(a.eventId); return {}; },
    } };
    h.trocar(google, 'calendar', () => falso);
    const ds = require('../services/deliveryService');
    h.trocar(ds, '_produtoWhereFiltros', async () => [{ nome: { contains: 'x' } }]);
    h.e.deliveryNoQuadro = ['q1', 'q2', 'q3', 'q4', 'q6'];
    return chamadas;
}

test('7b) sincronizar o pedido Delivery: com o recurso ligado o evento sai com o local da entrega; trocar para o cadastro atualiza o evento', async () => {
    const h = ligado();
    try {
        const ev = prepararAgenda(h);
        const r = await gcal.sincronizarPedidoDelivery('q2');
        assert.equal(r.ok, true, JSON.stringify(r));
        assert.equal(ev.insert.length, 1);
        assert.match(ev.insert[0].description, /Entrega em outra loja: Rua L, 10/);
        assert.doesNotMatch(ev.insert[0].description, /Rua B/);
        // escritório troca o pedido para o cadastro: o evento volta
        h.e.pedLocais.find((l) => l.pedidoId === 'q2').modo = 'CADASTRO';
        const r2 = await gcal.sincronizarPedidoDelivery('q2');
        assert.equal(r2.ok, true);
        assert.equal(ev.update.length, 1);
        assert.match(ev.update[0].description, /Endereço: Rua B, 1, Centro, Araquari/);
        assert.doesNotMatch(ev.update[0].description, /outra loja/);
        // "falta escolher" ganha a linha de aviso
        await gcal.sincronizarPedidoDelivery('q4');
        assert.match(ev.insert[1].description, /Local de entrega ainda não escolhido/);
    } finally { h.restaurar(); }
});

test('7c) flag DESLIGADA: o evento sai com a MESMA descrição de hoje, mesmo com linhas de local gravadas, e sem consulta ao local', async () => {
    const h = desligado();
    try {
        const ev = prepararAgenda(h);
        const r = await gcal.sincronizarPedidoDelivery('q2');
        assert.equal(r.ok, true, JSON.stringify(r));
        assert.equal(ev.insert[0].description, golden.agenda.q2.descricao);
        assert.deepEqual({ pedidoLocal: h.c.pedidoLocal, clienteLocal: h.c.clienteLocal }, { pedidoLocal: 0, clienteLocal: 0 });
    } finally { h.restaurar(); }
});

test('7d) FAIL-CLOSED: leitura do local falhando → NENHUM criarEvento/atualizarEvento (a agenda nunca recebe a cidade errada)', async () => {
    // (i) falha das tabelas do local, com o recurso ligado
    const h = ligado();
    try {
        const ev = prepararAgenda(h);
        h.e.falhaLocal = true;
        const r = await gcal.sincronizarPedidoDelivery('q2');
        assert.equal(r.ok, false);
        assert.equal(ev.insert.length + ev.update.length, 0, 'não pode enviar nada ao Google');
        // (ii) falha ao ler a config, último valor conhecido LIGADO → também recusa
        h.e.falhaLocal = false;
        await gcal.sincronizarPedidoDelivery('q6'); // lê a config com sucesso (último conhecido = ligado)
        const antes = ev.insert.length;
        svc._expirarCacheConfig();
        h.e.falhaConfig = true;
        const r2 = await gcal.sincronizarPedidoDelivery('q2');
        assert.equal(r2.ok, false);
        assert.equal(ev.insert.length, antes, 'config ilegível com o recurso ligado: não escreve');
    } finally { h.restaurar(); }
});

test('7e) último valor conhecido DESLIGADO: config ilegível não faz o recurso desligado passar a falhar (evento de sempre)', async () => {
    const h = desligado();
    try {
        const ev = prepararAgenda(h);
        await gcal.sincronizarPedidoDelivery('q6'); // lê a config: desligada
        svc._expirarCacheConfig();
        h.e.falhaConfig = true;
        const r = await gcal.sincronizarPedidoDelivery('q2');
        assert.equal(r.ok, true, JSON.stringify(r));
        assert.equal(ev.insert[1].description, golden.agenda.q2.descricao);
    } finally { h.restaurar(); }
});

// ── 8. gancho da troca de local (agenda + versão da carga) ───────────────────
function espiarGancho(h) {
    const sync = [];
    h.trocar(gcal, 'sincronizarPedidoDelivery', async (id) => { sync.push(id); return { ok: true }; });
    return sync;
}
const AUTOR = { id: 'u1', nome: 'Fulana do Escritório' };

test('8a) gravar o local do pedido (ligado): dispara a agenda e sobe a versão da carga SÓ de pedido PENDENTE em carga', async () => {
    const h = ligado();
    try {
        const sync = espiarGancho(h);
        const r = await svc.gravarDoPedido({ pedidoId: 'q5', modo: 'LOJA', autor: AUTOR });
        assert.equal(r.gravado, true);
        await esperar();
        assert.deepEqual(sync, ['q5']);
        assert.equal(h.e.versaoLogs.length, 1);
        const log = h.e.versaoLogs[0];
        assert.equal(log.acao, 'LOCAL_ENTREGA_ALTERADO');
        assert.equal(log.embarqueId, 'E1');
        assert.equal(log.versao, 2);
        assert.equal(log.alteradoPorId, 'u1');
        assert.deepEqual(log.alteracoes, { pedidos: [{ numero: '2005', cliente: 'Fantasia cB' }] });
        assert.equal(h.e.cargas[0].versao, 2);
        // reenvio idêntico (gravado:false): não dispara nada de novo
        const r2 = await svc.gravarDoPedido({ pedidoId: 'q5', modo: 'LOJA', autor: AUTOR });
        assert.equal(r2.gravado, false);
        await esperar();
        assert.deepEqual(sync, ['q5']);
        assert.equal(h.e.versaoLogs.length, 1);
    } finally { h.restaurar(); }
});

test('8b) pedido FORA de carga: dispara a agenda, mas não mexe em versão nenhuma', async () => {
    const pedidos = H.PEDIDOS().map((p) => (p.id === 'q5' ? { ...p, embarqueId: null } : p));
    const h = ligado({ pedidos });
    try {
        const sync = espiarGancho(h);
        await svc.gravarDoPedido({ pedidoId: 'q5', modo: 'LOJA', autor: AUTOR });
        await esperar();
        assert.deepEqual(sync, ['q5']);
        assert.equal(h.e.versaoLogs.length, 0);
        assert.equal(h.e.embarqueUpdates.length, 0);
    } finally { h.restaurar(); }
});

test('8c) pedido já ENTREGUE não sobe a versão (só PENDENTE em carga); vários pedidos da mesma carga = UMA versão', async () => {
    const h = ligado();
    try {
        espiarGancho(h);
        await svc.reagirAoLocalDoPedido({ pedidoIds: ['q7', 'q8'], autor: AUTOR });
        assert.equal(h.e.versaoLogs.length, 0, 'entregue não conta');
        await svc.reagirAoLocalDoPedido({ pedidoIds: ['q1', 'q2', 'q2'], autor: AUTOR });
        assert.equal(h.e.versaoLogs.length, 1);
        assert.deepEqual(h.e.versaoLogs[0].alteracoes.pedidos.map((p) => p.numero), ['2001', '2002']);
    } finally { h.restaurar(); }
});

test('8d) flag DESLIGADA: gravar o local não dispara agenda, não consulta pedido e não sobe versão (zero consulta/escrita extra)', async () => {
    const h = desligado();
    try {
        const sync = espiarGancho(h);
        let consultas = 0;
        const original = prisma.pedido.findMany;
        h.trocar(prisma.pedido, 'findMany', async (...a) => { consultas++; return original(...a); });
        const r = await svc.gravarDoPedido({ pedidoId: 'q5', modo: 'LOJA', autor: AUTOR });
        assert.equal(r.gravado, true);
        await esperar();
        assert.deepEqual(sync, []);
        assert.equal(consultas, 0);
        assert.equal(h.e.versaoLogs.length + h.e.embarqueUpdates.length, 0);
    } finally { h.restaurar(); }
});

test('8e) falha do gancho (consulta e subida de versão) NÃO desfaz a gravação do local e vai para o log', async () => {
    const h = ligado();
    try {
        espiarGancho(h);
        h.trocar(prisma.pedido, 'findMany', async () => { throw new Error('banco lento (gancho simulado)'); });
        const r = await svc.gravarDoPedido({ pedidoId: 'q5', modo: 'LOJA', autor: AUTOR });
        assert.equal(r.gravado, true, 'a gravação já estava feita');
        assert.equal(h.e.pedLocais.find((l) => l.pedidoId === 'q5').modo, 'LOJA');
        assert.ok(h.e.logs.some((l) => l.includes('[LocalEntrega] não consegui subir a versão da carga')), h.e.logs.join('\n'));
    } finally { h.restaurar(); }
    // e a subida de versão falhando por dentro (best-effort do próprio registrarVersaoEmbarque)
    const h2 = ligado();
    try {
        espiarGancho(h2);
        h2.trocar(prisma.embarque, 'update', async () => { throw new Error('banco lento (versão simulada)'); });
        const r = await svc.gravarDoPedido({ pedidoId: 'q5', modo: 'LOJA', autor: AUTOR });
        assert.equal(r.gravado, true);
        assert.ok(h2.e.logs.some((l) => l.includes('[EmbarqueVersao]')), h2.e.logs.join('\n'));
    } finally { h2.restaurar(); }
});

test('8f) limpar o local do pedido e gravar o endereço digitado também reagem (mesmos gravadores da Fatia 5)', async () => {
    const h = ligado();
    try {
        const sync = espiarGancho(h);
        const r = await svc.limparDoPedido({ pedidoId: 'q2', autor: AUTOR });
        assert.equal(r.limpo, true);
        await esperar();
        assert.deepEqual(sync, ['q2']);
        assert.equal(h.e.versaoLogs.length, 1);
    } finally { h.restaurar(); }
});

// ── 9. falha de leitura: telas fail-open ────────────────────────────────────
test('9a) leitura do local falhando: separação, conferência, gerencial, detalhe e dashboard respondem 200 com a cidade do cadastro e logam', async () => {
    const h = ligado();
    try {
        h.e.falhaLocal = true;
        await H.comServidor(async (chamar) => {
            for (const nome of ['separacao', 'confMotorista', 'gerencial', 'detalheQ2', 'dashboard']) {
                const r = await H.chamarReq(chamar, nome);
                assert.equal(r.status, 200, `${nome}: ${r.texto}`);
                assert.equal(temChave(r.json, 'localEntrega'), false, `${nome}: sem o local, sem a chave`);
            }
            const sep = await H.chamarReq(chamar, 'separacao');
            assert.equal(pedidoDaCarga(sep.json, '#2002').cidade, 'Araquari', 'cai na cidade do cadastro');
            const dash = await H.chamarReq(chamar, 'dashboard');
            assert.deepEqual(dash.json.rotaHoje.cidades, ['Araquari']);
        });
        assert.ok(h.e.logs.some((l) => l.includes('[LocalEntrega] falha ao anexar')), 'deve logar a falha');
        // conferência da carga: o bipe continua
        const conf = await H.rodarConferenciaCarga();
        assert.ok(conf.bipes.every((b) => b.r.item && b.r.item.cidade === 'Araquari' || b.r.resultado === 'JA_CONFERIDA'));
        assert.deepEqual(conf.bipes.map((b) => b.r.resultado), golden.conferenciaCarga.bipes.map((b) => b.r.resultado));
    } finally { h.restaurar(); }
});

test('9b) config ilegível: a tela cai no cadastro e a falha NÃO vai para o cache (a próxima leitura já vê o local)', async () => {
    const h = ligado();
    try {
        h.e.falhaConfig = true;
        await H.comServidor(async (chamar) => {
            const a = await H.chamarReq(chamar, 'separacao');
            assert.equal(a.status, 200);
            assert.equal(pedidoDaCarga(a.json, '#2002').cidade, 'Araquari');
            h.e.falhaConfig = false;
            const b = await H.chamarReq(chamar, 'separacao');
            assert.equal(pedidoDaCarga(b.json, '#2002').cidade, 'Joinville', 'falha não pode ficar presa no cache de 30 s');
        });
    } finally { h.restaurar(); }
});

// ── 10. consultas: caminho quente e "sincronizar" ────────────────────────────
test('10a) bipe do cliente A: ZERO consulta ao local com a flag desligada e no máximo 2 por tabela ligada', async () => {
    const off = desligado();
    try {
        await conferenciaCarga.biparNaCarga({ embarqueId: 'E1', texto: '2006', usuario: { id: 'M1', nome: 'x' }, origem: 'DIGITADO' });
        assert.deepEqual({ p: off.c.pedidoLocal, c: off.c.clienteLocal, k: off.c.kit }, { p: 0, c: 0, k: 0 });
    } finally { off.restaurar(); }
    const on = ligado();
    try {
        await conferenciaCarga.biparNaCarga({ embarqueId: 'E1', texto: '2006', usuario: { id: 'M1', nome: 'x' }, origem: 'DIGITADO' });
        assert.ok(on.c.pedidoLocal <= 2 && on.c.clienteLocal <= 2, `consultas: ${JSON.stringify(on.c)}`);
        assert.equal(on.c.kit, 0, 'o Kit vem junto no select do pedido (sem consulta extra)');
    } finally { on.restaurar(); }
});

test('10b) montarCarga sem comLocal (usado pelo sincronizar): nenhuma consulta ao local mesmo ligado, e cidade do cadastro', async () => {
    const h = ligado();
    try {
        const carga = await separacaoSvc.montarCarga('E1');
        assert.deepEqual({ p: h.c.pedidoLocal, c: h.c.clienteLocal }, { p: 0, c: 0 });
        assert.equal(carga.pedidos.find((p) => p.etiqueta === '#2002').cidade, 'Araquari');
        assert.equal(temChave(carga, 'localEntrega'), false);
        const comLocal = await separacaoSvc.montarCarga('E1', { comLocal: true });
        assert.equal(comLocal.pedidos.find((p) => p.etiqueta === '#2002').cidade, 'Joinville');
        assert.equal(comLocal.assinatura, carga.assinatura, 'a assinatura não inclui a cidade');
    } finally { h.restaurar(); }
});

test('10c) trocar o local depois de baixar a carga não muda a assinatura (a separação em andamento não é invalidada)', async () => {
    const h = ligado();
    try {
        espiarGancho(h);
        const antes = await separacaoSvc.montarCarga('E1', { comLocal: true });
        await svc.gravarDoPedido({ pedidoId: 'q1', modo: 'LOJA', autor: AUTOR });
        const depois = await separacaoSvc.montarCarga('E1', { comLocal: true });
        assert.equal(depois.pedidos.find((p) => p.etiqueta === '#2001').cidade, 'Joinville');
        assert.equal(depois.assinatura, antes.assinatura);
    } finally { h.restaurar(); }
});

// ═════════════════════════════════════════════════════════════════════════════
// Lacunas apontadas pela revisão (só testes — nada de código de produção)
// ═════════════════════════════════════════════════════════════════════════════
const { dvValido } = require('../utils/chaveNfe');
const chaveComDv = (base43) => { for (let d = 0; d <= 9; d++) { const c = `${base43}${d}`; if (dvValido(c)) return c; } throw new Error('sem DV válido'); };
const CH_R3 = chaveComDv('4212123456789000019955001000030030100000000'); // pedido solto — achado pela nota (findUnique)
const CH_R4 = chaveComDv('4212123456789000019955001000040040100000000'); // pedido em outra carga — achado pelo nfeChave do pedido (fallback)

// pedidos de B (Araquari no cadastro) que NÃO estão na carga E1: um solto e dois em outra carga (E2)
function cenarioForaDaCarga() {
    const base = (id, numero, extra) => H.pedido(id, 'cB', { numero, especial: true, ...extra });
    const pedidos = [
        ...H.PEDIDOS(),
        base('r1', 2101, { embarqueId: null }),                       // solto, ZZ2101, AVULSO Joinville
        base('r2', 2102, { embarqueId: 'E2' }),                       // em outra carga, ZZ2102, LOJA
        base('r3', 2103, { embarqueId: null, especial: false, nfeChave: CH_R3 }),   // solto, por chave (nota autorizada)
        base('r4', 2104, { embarqueId: 'E2', especial: false, nfeChave: CH_R4 }),   // em outra carga, por chave (só o nfeChave do pedido)
    ];
    const pedLocais = [
        ...H.PED_LOCAIS(),
        { pedidoId: 'r1', modo: 'AVULSO', cidade: 'Joinville', enderecoTexto: 'Rua X, 450, Bairro Y' },
        { pedidoId: 'r2', modo: 'LOJA' },
        { pedidoId: 'r3', modo: 'LOJA' },
        { pedidoId: 'r4', modo: 'AVULSO', cidade: 'Joinville', enderecoTexto: 'Rua Z, 9' },
    ];
    const cargas = [...H.CARGAS(), { id: 'E2', numero: 2, dataSaida: new Date('2026-12-10T15:00:00Z'), versao: 1, ultimaImpressaoVersao: null, responsavelId: 'M2', responsavel: { id: 'M2', nome: 'Motorista Dois' } }];
    return { pedidos, pedLocais, cargas };
}
const bipar = (texto) => conferenciaCarga.biparNaCarga({ embarqueId: 'E1', texto, usuario: { id: 'M1', nome: 'Motorista Um' }, origem: 'DIGITADO' });

test('11a) bipe de pedido de Joinville FORA da carga (solto / em outra carga), por recibo ZZ e por chave: o item traz Joinville e o local', async () => {
    const h = ligado(cenarioForaDaCarga());
    try {
        h.trocar(prisma.notaFiscalApp, 'findFirst', async ({ where }) => (where.chave === CH_R3 ? { pedidoId: 'r3' } : null)); // CH_R4: sem nota → cai no nfeChave do pedido
        const casos = [
            // [texto, resultado esperado, origem do local]
            ['ZZ2101', 'FORA_DA_CARGA', 'PEDIDO'],      // RECIBO, solto
            ['ZZ2102', 'EM_OUTRA_CARGA', 'LOCAL_CLIENTE'], // RECIBO, em outra carga
            [CH_R3, 'FORA_DA_CARGA', 'LOCAL_CLIENTE'],  // CHAVE achada pela nota (findUnique)
            [CH_R4, 'EM_OUTRA_CARGA', 'PEDIDO'],        // CHAVE achada pelo nfeChave do pedido (findFirst)
        ];
        for (const [texto, resultado, origem] of casos) {
            const r = await bipar(texto);
            assert.equal(r.resultado, resultado, `${texto}: ${JSON.stringify(r.mensagem)}`);
            assert.equal(r.item.cidade, 'Joinville', `${texto}: a doca precisa ver a cidade da ENTREGA`);
            assert.equal(r.item.localEntrega && r.item.localEntrega.origem, origem, `${texto}: item sem o local`);
        }
    } finally { h.restaurar(); }
});

test('11b) mesmos bipes com a flag DESLIGADA: item com a cidade do cadastro (Araquari) e sem localEntrega', async () => {
    const h = desligado(cenarioForaDaCarga());
    try {
        h.trocar(prisma.notaFiscalApp, 'findFirst', async ({ where }) => (where.chave === CH_R3 ? { pedidoId: 'r3' } : null));
        for (const texto of ['ZZ2101', 'ZZ2102', CH_R3, CH_R4]) {
            const r = await bipar(texto);
            assert.equal(r.item.cidade, 'Araquari', texto);
            assert.equal('localEntrega' in r.item, false, texto);
        }
        assert.deepEqual({ p: h.c.pedidoLocal, c: h.c.clienteLocal, k: h.c.kit }, { p: 0, c: 0, k: 0 });
    } finally { h.restaurar(); }
});

test('11c) bipe por NÚMERO ambíguo (pedido e amostra com o mesmo número na carga): as opções trazem o pedido de Joinville com o local', async () => {
    const h = ligado();
    try {
        h.trocar(prisma.amostra, 'findMany', async ({ where }) => (where.embarqueId === 'E1' && where.numero === 2002
            ? [{ id: 'am9', numero: 2002, embarqueId: 'E1', status: 'LIBERADO', cargaConferidaEm: null, cargaConferidaPorId: null, cargaConferidaPorNome: null, cargaConferidaOrigem: null, cliente: H.CLIENTES().cB, lead: null }]
            : []));
        const r = await bipar('2002');
        assert.equal(r.resultado, 'PEDE_PREFIXO');
        const ped = r.opcoes.find((o) => o.tipo === 'pedido');
        assert.equal(ped.cidade, 'Joinville');
        assert.equal(ped.localEntrega.origem, 'LOCAL_CLIENTE');
        assert.equal(r.opcoes.find((o) => o.tipo === 'amostra').cidade, 'Araquari', 'amostra fica no cadastro');
    } finally { h.restaurar(); }
});

// ── 12. fallback da cidade (cadastro sem cidade) ─────────────────────────────
for (const [rotuloCidade, valor] of [['null', null], ['string vazia', '']]) {
    for (const [rotuloFlag, cfg] of [['desligada', H.DESLIGADO], ['ligada', H.LIGADO]]) {
        test(`12) cadastro com End_Cidade ${rotuloCidade}, flag ${rotuloFlag}: '' na separação e na conferência do motorista, null na conferência da carga`, async () => {
            const clientes = H.CLIENTES();
            clientes.cA.End_Cidade = valor;
            for (const nome of ['separacao', 'confMotorista']) {
                const { json } = await pegar(nome, cfg, { clientes });
                assert.strictEqual(pedidoDaCarga(json, '#2006').cidade, '', `${nome}: cai em ''`);
            }
            const h = H.montar({ config: cfg, clientes });
            try {
                const itens = await conferenciaCarga.itensDaCarga('E1');
                assert.strictEqual(porId(itens, 'q6').cidade, null, 'conferência da carga: cai em null');
                const r = await bipar('2006');
                assert.strictEqual(r.item.cidade, null);
            } finally { h.restaurar(); }
        });
    }
}

// ── 13. menores ──────────────────────────────────────────────────────────────
test('13a) sincronizar da conferência do motorista NÃO consulta o local (comLocal ausente), mesmo com o recurso ligado', async () => {
    const conferenciaMotoristaSvc = require('../services/conferenciaMotoristaService');
    const h = ligado();
    try {
        h.trocar(prisma.conferenciaMotoristaCarga, 'findUnique', async () => ({ id: 'cm1', linhas: [], pedidos: [], conclusoes: [] }));
        h.trocar(prisma.conferenciaMotoristaLinha, 'findMany', async () => []);
        h.trocar(prisma.conferenciaMotoristaPedido, 'findMany', async () => []);
        const r = await conferenciaMotoristaSvc.sincronizar({ embarqueId: 'E1', user: { id: 'M1', nome: 'x', permissoes: { admin: true } }, loteId: 'lote-0000001', aparelho: 'teste', ops: [] });
        assert.ok(r && r.assinatura, 'o sincronizar tem que ter rodado até o fim');
        assert.deepEqual({ p: h.c.pedidoLocal, c: h.c.clienteLocal, k: h.c.kit }, { p: 0, c: 0, k: 0 }, 'nenhuma consulta ao local');
        // e o contraste: o /baixar (comLocal) consulta
        await conferenciaMotoristaSvc.montarCarga('E1', { comLocal: true });
        assert.ok(h.c.pedidoLocal > 0);
    } finally { h.restaurar(); }
});

test('13b) gancho: pedido CANCELADO dentro da carga não sobe a versão', async () => {
    const pedidos = [...H.PEDIDOS(), H.pedido('q9', 'cB', { cancelado: true })]; // q9 em E1, pendente, mas cancelado
    const h = ligado({ pedidos });
    try {
        espiarGancho(h);
        await svc.reagirAoLocalDoPedido({ pedidoIds: ['q9'], autor: AUTOR });
        assert.equal(h.e.versaoLogs.length, 0, 'cancelado não conta');
        assert.equal(h.e.embarqueUpdates.length, 0);
        await svc.reagirAoLocalDoPedido({ pedidoIds: ['q9', 'q1'], autor: AUTOR }); // o ativo ao lado continua contando
        assert.deepEqual(h.e.versaoLogs[0].alteracoes.pedidos.map((p) => p.numero), ['2001']);
    } finally { h.restaurar(); }
});

test('13c) gancho: ids repetidos disparam a agenda UMA vez por pedido', async () => {
    const h = ligado();
    try {
        const sync = espiarGancho(h);
        await svc.reagirAoLocalDoPedido({ pedidoIds: ['q1', 'q1', 'q2', 'q2', 'q1', null, undefined], autor: AUTOR });
        await esperar();
        assert.deepEqual([...sync].sort(), ['q1', 'q2']);
    } finally { h.restaurar(); }
});
