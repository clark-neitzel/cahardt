// Fatia 7 do Local de entrega — API da Ana (/api/ia-consulta/v1, v1.11.0). Tudo com o prisma simulado (sem banco).
//   • recurso DESLIGADO: respostas IDÊNTICAS ao golden (gerado com o HEAD da Fatia 6 antes de qualquer mudança) e nenhuma consulta
//     às tabelas do local; `localEntrega` enviado → 409 LOCAL_ENTREGA_DESLIGADO e nada criado;
//   • recurso ligado: `locaisEntrega` nos reconhecimentos, `localEntrega` nos pedidos, `localEntrega` no POST /congelados/pedido;
//   • POST /cliente/local-entrega (só cria; nunca troca) e POST /cliente/pedido/local-entrega (fila e pedido real);
//   • segurança entre clientes: só telefone identifica; pedido de outro cliente = {encontrado:false}; erros não vazam endereço;
//   • o corpo do bot ATUAL (sem localEntrega) continua fechando pedido, com o recurso ligado ou desligado.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-de-teste-local-entrega-f7';
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers/localEntregaFatia7Banco');
const golden = require('./helpers/localEntregaFatia7.golden.json');

const { T } = H;

async function rodar(opts, fn) {
    const h = H.montar(opts);
    try { return await H.comServidor((chamar) => fn(chamar, h)); } finally { h.restaurar(); }
}
const ligado = (o = {}) => ({ config: H.LIGADO, ...o });
const desligado = (o = {}) => ({ config: H.DESLIGADO, ...o });
const dados = (r) => (r.body && r.body.dados) || null;
const temChave = (v, chave) => {
    if (Array.isArray(v)) return v.some((x) => temChave(x, chave));
    if (v && typeof v === 'object') return Object.entries(v).some(([k, x]) => k === chave || temChave(x, chave));
    return false;
};
const CRIAR = (tel, extra = {}) => ({ telefone: tel, itens: [{ id: 'cp1', quantidade: 5 }], data: '2026-12-17', modo: 'entrega', idempotencyKey: `k-${tel}-${Math.random().toString(36).slice(2, 8)}`, ...extra });
const LOJA_NOVA = { logradouro: 'Rua Nova', numero: '10', bairro: 'Centro', cidade: 'Joinville', confirmadoPeloCliente: true };

// pedidos do cenário + os que os testes de escrita precisam
function pedidosDoCenario() {
    const p = H.PEDIDOS();
    const por = (id) => p.find((x) => x.id === id);
    por('p7').createdAt = new Date('2026-12-09T10:00:00Z'); // B sem escolha, criado DEPOIS de ligar o recurso → "falta escolher"
    p.push(
        H.pedidoBase('p11', 1020, 'cB', { canalOrigem: null, createdAt: new Date('2026-12-09T11:00:00Z'), congeladosPedido: { modo: 'retirada', numero: 20, origem: 'WHATSAPP_IA', observacaoInterna: null, observacoesAdicionais: [] } }),
        H.pedidoBase('p12', 1021, 'cB', { canalOrigem: null, createdAt: new Date('2026-12-09T11:00:00Z'), statusEnvio: 'EXCLUIDO' }),
        H.pedidoBase('p13', 1022, 'cB', { canalOrigem: null, createdAt: new Date('2026-12-09T11:00:00Z'), devolucaoFinalizada: true }),
        H.pedidoBase('p14', 1030, 'cB', { canalOrigem: null, createdAt: new Date('2026-12-09T11:00:00Z') }),
    );
    return p;
}

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// 1. Recurso DESLIGADO = idêntico a hoje
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
test('desligado: TODAS as respostas idênticas ao golden do HEAD da Fatia 6 (texto exato) e nenhuma consulta ao local', async () => {
    const saida = await H.rodarGolden(H.DESLIGADO);
    assert.deepEqual(Object.keys(saida.rotas), Object.keys(golden.rotas));
    for (const nome of Object.keys(golden.rotas)) {
        assert.equal(saida.rotas[nome].status, golden.rotas[nome].status, `${nome}: status`);
        assert.equal(saida.rotas[nome].dados, golden.rotas[nome].dados, `${nome}: corpo`);
    }
    assert.deepEqual(saida.consultasAoLocal, golden.consultasAoLocal);
    assert.equal(saida.filaCriada, golden.filaCriada);
    // findUnique também: com o recurso desligado NENHUMA leitura da loja/linha do pedido; cliente/congeladosCliente = o mesmo número do HEAD da Fatia 6
    assert.deepEqual(saida.consultasUnique, { clienteLocal: 0, pedidoLocal: 0, cliente: 5, congeladosCliente: 11 });
    for (const [nome, v] of Object.entries(saida.rotas)) {
        assert.ok(!v.dados.includes('"localEntrega"') && !v.dados.includes('"locaisEntrega"'), `${nome}: chave nova vazou com o recurso desligado`);
    }
});

test('versão 1.11.0 + aviso informativo no envelope; nada removido', async () => {
    await rodar(desligado(), async (chamar) => {
        const r = await chamar('POST', '/cliente/reconhecer-telefone', { telefone: T.A });
        assert.equal(r.body.meta.versaoApi, '1.11.0');
        assert.ok(r.body.meta.avisos.some((a) => a.desde === '2026-12-10' && /Local de entrega/.test(a.mensagem)));
        assert.ok(r.body.meta.avisos.length >= 5, 'os avisos antigos continuam');
    });
});

test('desligado: localEntrega enviado → 409 LOCAL_ENTREGA_DESLIGADO e NADA é criado; sem localEntrega o pedido fecha normal', async () => {
    await rodar(desligado(), async (chamar, h) => {
        const r = await chamar('POST', '/congelados/pedido', CRIAR(T.B, { localEntrega: { modo: 'CADASTRO' } }));
        assert.equal(r.status, 409);
        assert.deepEqual(r.body, { error: r.body.error, code: 'LOCAL_ENTREGA_DESLIGADO' });
        assert.equal(h.c.filaCreate, 0, 'nada foi criado');
        const ok = await chamar('POST', '/congelados/pedido', CRIAR(T.B));
        assert.equal(ok.status, 200);
        assert.equal(h.c.filaCreate, 1);
        assert.ok(!temChave(ok.body, 'localEntrega'));
    });
});

test('desligado: os dois endpoints novos respondem 409 LOCAL_ENTREGA_DESLIGADO e não gravam nada', async () => {
    await rodar(desligado(), async (chamar, h) => {
        const a = await chamar('POST', '/cliente/local-entrega', { telefone: T.A, ...LOJA_NOVA });
        const b = await chamar('POST', '/cliente/pedido/local-entrega', { telefone: T.B, fonte: 'PEDIDO', numero: 1010, localEntrega: { modo: 'CADASTRO' } });
        const c = await chamar('POST', '/cliente/pedido/local-entrega', { telefone: T.B, fonte: 'FILA', numero: 10, localEntrega: { modo: 'CADASTRO' } });
        for (const r of [a, b, c]) { assert.equal(r.status, 409); assert.equal(r.body.code, 'LOCAL_ENTREGA_DESLIGADO'); }
        assert.equal(h.c.clienteLocalWrite + h.c.pedLocalWrite + h.c.filaUpdate, 0);
    });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// 2. Leitura com o recurso ligado: locaisEntrega e localEntrega
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
test('ligado: locaisEntrega nos DOIS reconhecimentos (cliente com outra loja, sem outra loja, editor desligado, telefone em 2 cadastros)', async () => {
    await rodar(ligado(), async (chamar) => {
        for (const rota of ['/cliente/reconhecer-telefone', '/congelados/reconhecer-telefone']) {
            const b = dados(await chamar('POST', rota, { telefone: T.B })).locaisEntrega;
            assert.deepEqual(b, {
                perguntar: true,
                cadastro: { cidade: 'Araquari', resumo: 'Rua B, 5, Centro' },
                outraLoja: { cidade: 'Joinville', resumo: 'Rua dos Ipês, 450, América', referencia: 'ao lado do posto', temPontoNoMapa: true },
                podeCadastrarOutraLoja: false,
            });
            const a = dados(await chamar('POST', rota, { telefone: T.A })).locaisEntrega;
            assert.deepEqual(a, { perguntar: false, cadastro: { cidade: 'Araquari', resumo: 'Rua das Palmeiras, 120, Centro' }, outraLoja: null, podeCadastrarOutraLoja: true });
            const nao = dados(await chamar('POST', rota, { telefone: T.NOVO }));
            assert.ok(!temChave(nao, 'locaisEntrega'), 'não reconhecido: sem a chave');
        }
        // endereço do cliente A nunca aparece na resposta do B (e vice-versa)
        const txtA = JSON.stringify(dados(await chamar('POST', '/cliente/reconhecer-telefone', { telefone: T.A })));
        assert.ok(!txtA.includes('Ipês') && !txtA.includes('Rua B'));
        // mesmo telefone em 2 cadastros: não pode cadastrar loja (não dá para saber de quem)
        const amb = dados(await chamar('POST', '/cliente/reconhecer-telefone', { telefone: T.C })).locaisEntrega;
        assert.equal(amb.podeCadastrarOutraLoja, false);
        assert.equal(amb.perguntar, false);
    });
    await rodar({ config: H.LIGADO_SEM_EDITOR }, async (chamar) => {
        const a = dados(await chamar('POST', '/cliente/reconhecer-telefone', { telefone: T.A })).locaisEntrega;
        assert.equal(a.podeCadastrarOutraLoja, false, 'editor desligado: a Ana não pode cadastrar');
    });
});

test('ligado: localEntrega nos objetos de pedido (GET pedido, histórico, em aberto, fila) com os valores certos', async () => {
    await rodar(ligado({ pedidos: pedidosDoCenario() }), async (chamar) => {
        const get = async (url) => dados(await chamar('GET', url)).pedido || dados(await chamar('GET', url));
        const le = async (url) => { const d = dados(await chamar('GET', url)); return d.localEntrega !== undefined ? d.localEntrega : (d.pedido && d.pedido.localEntrega); };
        void get;
        assert.deepEqual(await le(`/cliente/pedido/1001?telefone=${T.B}`), { modo: 'OUTRA_LOJA', cidade: 'Joinville', resumo: 'Rua dos Ipês, 450, América', faltaEscolher: false });
        assert.deepEqual(await le(`/cliente/pedido/1010?telefone=${T.B}`), { modo: null, cidade: null, resumo: null, faltaEscolher: true });
        assert.equal(await le(`/cliente/pedido/1011?telefone=${T.B}`), null, 'pedido anterior à loja: sem objeto');
        assert.equal(await le(`/cliente/pedido/1003?telefone=${T.B}`), null, 'Kit Festa tem fluxo próprio');
        assert.equal(await le(`/cliente/pedido/1020?telefone=${T.B}`), null, 'retirada: sem local');
        assert.deepEqual(await le(`/cliente/pedido/10?telefone=${T.B}&fonte=FILA`), { modo: 'OUTRO_ENDERECO', cidade: 'Joinville', resumo: 'Rua XV, 80, Centro', faltaEscolher: false });
        assert.deepEqual(await le(`/cliente/pedido/8?telefone=${T.B}&fonte=FILA`), { modo: 'OUTRA_LOJA', cidade: 'Joinville', resumo: 'Rua dos Ipês, 450, América', faltaEscolher: false });
        assert.equal(await le(`/cliente/pedido/6?telefone=${T.B}&fonte=FILA`), null, 'fila já convertida: o pedido real carrega a escolha');
        assert.equal(await le(`/cliente/pedido/12?telefone=${T.B}&fonte=FILA`), null, 'fila de retirada');
        // histórico e reconhecimento passam pelo MESMO serializador
        const hist = dados(await chamar('POST', '/cliente/historico-pedidos', { telefone: T.B, comItens: true, limite: 20 }));
        const ped1001 = hist.pedidos.find((p) => p.numero === 1001 && p.fonte === 'PEDIDO');
        assert.equal(ped1001.localEntrega.modo, 'OUTRA_LOJA');
        assert.ok(hist.pedidos.every((p) => Object.prototype.hasOwnProperty.call(p, 'localEntrega')), 'toda entrada do histórico traz a chave (valor ou null)');
    });
});

test('ligado: pedido de OUTRO cliente / telefone que não bate continua {encontrado:false} sem objeto de local', async () => {
    await rodar(ligado(), async (chamar) => {
        const r = await chamar('GET', `/cliente/pedido/1001?telefone=${T.A}`);
        assert.equal(r.status, 200);
        assert.ok(!JSON.stringify(r.body.dados).includes('Joinville'));
        assert.equal(r.body.dados.encontrado, false);
    });
});

test('ligado e leitura do local FALHA: a resposta sai como hoje (sem a chave), nunca erro', async () => {
    await rodar(ligado(), async (chamar, h) => {
        h.e.falhaLocal = true;
        const r = await chamar('POST', '/cliente/reconhecer-telefone', { telefone: T.B });
        assert.equal(r.status, 200);
        assert.equal(r.body.dados.reconhecido, true);
        const h2 = await chamar('POST', '/cliente/historico-pedidos', { telefone: T.B });
        assert.equal(h2.status, 200);
    });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// 3. POST /congelados/pedido com localEntrega
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
test('o corpo do bot ATUAL (sem localEntrega) fecha pedido: recurso ligado e desligado, cliente com e sem loja, visitante', async () => {
    for (const cfg of [H.DESLIGADO, H.LIGADO]) {
        await rodar({ config: cfg }, async (chamar, h) => {
            const corpoAtual = { telefone: T.B, itens: [{ id: 'cp1', quantidade: 5 }], data: '2026-12-17', modo: 'entrega', observacoes: 'portao azul', idempotencyKey: 'k-bot-1' };
            const r = await chamar('POST', '/congelados/pedido', corpoAtual);
            assert.equal(r.status, 200, JSON.stringify(r.body));
            assert.ok(r.body.dados.id && r.body.dados.numero && Array.isArray(r.body.dados.itens));
            assert.equal(h.e.fila.at(-1).localEntrega ?? null, null, 'sem escolha nada é gravado na fila');
            const a = await chamar('POST', '/congelados/pedido', { ...corpoAtual, telefone: T.A, idempotencyKey: 'k-bot-2' });
            assert.equal(a.status, 200);
            const v = await chamar('POST', '/congelados/pedido', { ...corpoAtual, telefone: T.NOVO, visitante: { nome: 'Novo Cliente', cpf: H.CPF_VALIDO }, idempotencyKey: 'k-bot-3' });
            assert.equal(v.status, 200);
            const retirada = await chamar('POST', '/congelados/pedido', { ...corpoAtual, modo: 'retirada', idempotencyKey: 'k-bot-4' });
            assert.equal(retirada.status, 200);
        });
    }
});

test('ligado: pedido sem localEntrega devolve localEntrega (faltaEscolher p/ quem tem loja) e não grava escolha', async () => {
    await rodar(ligado(), async (chamar, h) => {
        const r = await chamar('POST', '/congelados/pedido', CRIAR(T.B));
        assert.equal(r.status, 200);
        assert.deepEqual(r.body.dados.localEntrega, { modo: null, cidade: null, resumo: null, faltaEscolher: true });
        assert.equal(h.e.fila.at(-1).localEntrega ?? null, null);
        const a = await chamar('POST', '/congelados/pedido', CRIAR(T.A));
        assert.equal(a.body.dados.localEntrega, null, 'cliente sem outra loja: nada a escolher');
    });
});

test('ligado: OUTRA_LOJA / CADASTRO / OUTRO_ENDERECO gravam o Json certo na fila e a resposta repete a escolha', async () => {
    await rodar(ligado(), async (chamar, h) => {
        const loja = await chamar('POST', '/congelados/pedido', CRIAR(T.B, { localEntrega: { modo: 'OUTRA_LOJA' } }));
        assert.equal(loja.status, 200);
        assert.deepEqual(h.e.fila.at(-1).localEntrega, { modo: 'LOJA' });
        assert.deepEqual(loja.body.dados.localEntrega, { modo: 'OUTRA_LOJA', cidade: 'Joinville', resumo: 'Rua dos Ipês, 450, América', faltaEscolher: false });

        const cad = await chamar('POST', '/congelados/pedido', CRIAR(T.B, { localEntrega: { modo: ' cadastro ' } })); // caixa/espaços tolerados
        assert.equal(cad.status, 200);
        assert.deepEqual(h.e.fila.at(-1).localEntrega, { modo: 'CADASTRO' });
        assert.equal(cad.body.dados.localEntrega.modo, 'CADASTRO');

        const av = await chamar('POST', '/congelados/pedido', CRIAR(T.A, { localEntrega: { modo: 'OUTRO_ENDERECO', endereco: ' Rua XV, 80, Centro ', cidade: 'joinville', linkLocalizacao: 'https://www.google.com/maps?q=-26.30,-48.84' } }));
        assert.equal(av.status, 200, JSON.stringify(av.body));
        assert.deepEqual(h.e.fila.at(-1).localEntrega, { modo: 'AVULSO', endereco: { texto: 'Rua XV, 80, Centro', cidade: 'Joinville', linkLocalizacao: 'https://www.google.com/maps?q=-26.30,-48.84' } });
        assert.deepEqual(av.body.dados.localEntrega, { modo: 'OUTRO_ENDERECO', cidade: 'Joinville', resumo: 'Rua XV, 80, Centro', faltaEscolher: false });

        // visitante (telefone novo): aceita OUTRO_ENDERECO e CADASTRO; OUTRA_LOJA não existe
        const visit = (le) => CRIAR(T.NOVO, { visitante: { nome: 'Novo Cliente', cpf: H.CPF_VALIDO }, localEntrega: le });
        assert.equal((await chamar('POST', '/congelados/pedido', visit({ modo: 'OUTRO_ENDERECO', endereco: 'Rua Z, 1', cidade: 'Joinville' }))).status, 200);
        const antes = h.c.filaCreate;
        const v = await chamar('POST', '/congelados/pedido', visit({ modo: 'OUTRA_LOJA' }));
        assert.equal(v.status, 409);
        assert.equal(v.body.code, 'SEM_OUTRA_LOJA');
        assert.equal(h.c.filaCreate, antes, 'nada criado');
    });
});

test('ligado: escolha inválida → status e code certos, e NADA é criado (nem conta de visitante)', async () => {
    const casos = [
        [{ modo: 'XYZ' }, 400, 'MODO_INVALIDO'],
        [{}, 400, 'MODO_INVALIDO'],
        ['OUTRA_LOJA', 400, 'MODO_INVALIDO'],
        [[], 400, 'MODO_INVALIDO'],
        [{ modo: 'OUTRO_ENDERECO', cidade: 'Joinville' }, 400, 'ENDERECO_VAZIO'],
        [{ modo: 'OUTRO_ENDERECO', endereco: '   ', cidade: 'Joinville' }, 400, 'ENDERECO_VAZIO'],
        [{ modo: 'OUTRO_ENDERECO', endereco: 'x'.repeat(501), cidade: 'Joinville' }, 400, 'ENDERECO_LONGO'],
        [{ modo: 'OUTRO_ENDERECO', endereco: 12345, cidade: 'Joinville' }, 400, 'ENDERECO_INVALIDO'],
        [{ modo: 'OUTRO_ENDERECO', endereco: 'Rua A, 1' }, 400, 'CIDADE_OBRIGATORIA'],
        [{ modo: 'OUTRO_ENDERECO', endereco: 'Rua A, 1', cidade: 'Joinville', linkLocalizacao: 'javascript:alert(1)' }, 400, 'LINK_INVALIDO'],
        [{ modo: 'OUTRA_LOJA' }, 409, 'SEM_OUTRA_LOJA'], // cliente A não tem loja
    ];
    await rodar(ligado(), async (chamar, h) => {
        for (const [le, status, code] of casos) {
            const r = await chamar('POST', '/congelados/pedido', CRIAR(T.A, { localEntrega: le }));
            assert.equal(r.status, status, JSON.stringify(le));
            assert.equal(r.body.code, code, JSON.stringify(le));
            assert.ok(r.body.error && !JSON.stringify(r.body).includes('Ipês'), 'erro sem endereço de loja');
        }
        assert.equal(h.c.filaCreate, 0, 'nenhum pedido criado por escolha inválida');
        // erros de hoje continuam 400 pelo handler de sempre
        const semCpf = await chamar('POST', '/congelados/pedido', { telefone: T.NOVO, itens: [{ id: 'cp1', quantidade: 5 }], localEntrega: { modo: 'CADASTRO' } });
        assert.equal(semCpf.status, 400);
        assert.ok(!['MODO_INVALIDO', 'SEM_OUTRA_LOJA'].includes(semCpf.body.code));
    });
});

test('retirada ignora a escolha (sem validar) e não grava nada; null/ausente = sem escolha', async () => {
    await rodar(ligado(), async (chamar, h) => {
        const r = await chamar('POST', '/congelados/pedido', CRIAR(T.B, { modo: 'retirada', localEntrega: { modo: 'XYZ' } }));
        assert.equal(r.status, 200);
        assert.equal(h.e.fila.at(-1).localEntrega ?? null, null);
        assert.equal(r.body.dados.localEntrega, null);
        const n = await chamar('POST', '/congelados/pedido', CRIAR(T.A, { localEntrega: null }));
        assert.equal(n.status, 200);
    });
});

test('retry idempotente: devolve o que ficou gravado (escolha nova ignorada) e não cria outro pedido', async () => {
    await rodar(ligado(), async (chamar, h) => {
        const corpo = CRIAR(T.B, { idempotencyKey: 'k-retry-1', localEntrega: { modo: 'OUTRA_LOJA' } });
        const a = await chamar('POST', '/congelados/pedido', corpo);
        assert.equal(a.status, 200);
        const b = await chamar('POST', '/congelados/pedido', { ...corpo, localEntrega: { modo: 'CADASTRO' } });
        assert.equal(b.status, 200);
        assert.equal(b.body.dados.id, a.body.dados.id);
        assert.equal(h.c.filaCreate, 1);
        assert.equal(b.body.dados.localEntrega.modo, 'OUTRA_LOJA', 'valor gravado, não o do retry');
        assert.deepEqual(h.e.fila.at(-1).localEntrega, { modo: 'LOJA' });
    });
});

test('ligado e leitura da config FALHA: com localEntrega = 500 LOCAL_ENTREGA_INDISPONIVEL (nada criado); sem localEntrega o pedido fecha', async () => {
    await rodar(ligado(), async (chamar, h) => {
        const { _limparCacheConfig } = h.req('services/localEntregaService.js');
        _limparCacheConfig();
        h.e.falhaConfig = true;
        const r = await chamar('POST', '/congelados/pedido', CRIAR(T.B, { localEntrega: { modo: 'CADASTRO' } }));
        assert.equal(r.status, 500);
        assert.equal(r.body.code, 'LOCAL_ENTREGA_INDISPONIVEL');
        assert.equal(h.c.filaCreate, 0);
        const ok = await chamar('POST', '/congelados/pedido', CRIAR(T.B));
        assert.equal(ok.status, 200, JSON.stringify(ok.body));
        assert.ok(!temChave(ok.body, 'localEntrega'), 'config ilegível: resposta de hoje, sem a chave');
    });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// 4. POST /cliente/local-entrega — cadastrar a outra loja
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
test('cadastrar outra loja: cria, é idempotente, nunca troca a que existe e não vaza o endereço da loja', async () => {
    await rodar(ligado(), async (chamar, h) => {
        const a = await chamar('POST', '/cliente/local-entrega', { telefone: T.A, ...LOJA_NOVA, cidade: 'joinville', referencia: 'portão azul' });
        assert.equal(a.status, 200, JSON.stringify(a.body));
        assert.deepEqual(a.body.dados, { encontrado: true, gravado: true, jaGravado: false, outraLoja: { cidade: 'Joinville', resumo: 'Rua Nova, 10, Centro', referencia: 'portão azul', temPontoNoMapa: false } });
        const loja = h.e.lojas.find((l) => l.clienteUuid === 'cA');
        assert.equal(loja.ativo, true);
        assert.equal(h.e.lojaLogs.length, 1);
        assert.equal(h.e.lojaLogs[0].origem, 'ANA');
        assert.equal(h.e.lojaLogs[0].autorNome, 'Ana (WhatsApp)');

        const repete = await chamar('POST', '/cliente/local-entrega', { telefone: T.A, ...LOJA_NOVA, cidade: 'joinville', referencia: 'portão azul' });
        assert.equal(repete.status, 200);
        assert.equal(repete.body.dados.gravado, false);
        assert.equal(repete.body.dados.jaGravado, true);
        assert.equal(h.e.lojaLogs.length, 1, 'retry não duplica o histórico');

        // outro endereço com a loja já cadastrada: recusa e a loja guardada NÃO muda
        const troca = await chamar('POST', '/cliente/local-entrega', { telefone: T.A, ...LOJA_NOVA, logradouro: 'Rua Diferente' });
        assert.equal(troca.status, 409);
        assert.deepEqual(troca.body, { error: troca.body.error, code: 'JA_TEM_OUTRA_LOJA' });
        assert.ok(!JSON.stringify(troca.body).includes('Rua Nova'), 'o erro não ecoa o endereço da loja');
        assert.equal(h.e.lojas.find((l) => l.clienteUuid === 'cA').logradouro, 'Rua Nova');

        // cliente que já tinha loja (B) idem
        const b = await chamar('POST', '/cliente/local-entrega', { telefone: T.B, ...LOJA_NOVA });
        assert.equal(b.status, 409);
        assert.equal(b.body.code, 'JA_TEM_OUTRA_LOJA');
        assert.ok(!JSON.stringify(b.body).includes('Ipês'));
        assert.equal(h.e.lojas.find((l) => l.clienteUuid === 'cB').logradouro, 'Rua dos Ipês');
    });
});

// Loja completa (complemento, estado, cep e ponto) para exercitar CADA campo da comparação normalizada do retry.
const LOJA_COMPLETA = { logradouro: 'Rua dos Cravos', numero: '12', complemento: 'Sala 2', bairro: 'América', cidade: 'Joinville', estado: 'SC', cep: '89201-000', latitude: -26.30, longitude: -48.84, confirmadoPeloCliente: true };
// Cadastra a loja base (com `guardada` por cima) e repete com `retry` por cima da MESMA base; devolve as respostas e o estado final.
async function cadastrarERepetir(guardada, retry, { semPontoNoRetry = false, corpoParcial = false } = {}) {
    return rodar(ligado(), async (chamar, h) => {
        const a = await chamar('POST', '/cliente/local-entrega', { telefone: T.A, ...LOJA_COMPLETA, ...guardada });
        assert.equal(a.status, 200, JSON.stringify(a.body));
        const logs = h.e.lojaLogs.length;
        // corpoParcial: o retry traz SÓ o que está em `retry` (+ telefone e confirmação) — o resto vale o que está guardado
        const corpo = corpoParcial ? { telefone: T.A, confirmadoPeloCliente: true, ...retry } : { telefone: T.A, ...LOJA_COMPLETA, ...guardada, ...retry };
        if (semPontoNoRetry) { delete corpo.latitude; delete corpo.longitude; }
        const r = await chamar('POST', '/cliente/local-entrega', corpo);
        return { r, logs, h, antes: { ...h.e.lojas.find((l) => l.clienteUuid === 'cA') } };
    });
}
const exigeJaGravado = (x, rotulo) => {
    assert.equal(x.r.status, 200, `${rotulo}: ${JSON.stringify(x.r.body)}`);
    assert.equal(x.r.body.dados.gravado, false, rotulo);
    assert.equal(x.r.body.dados.jaGravado, true, rotulo);
    assert.equal(x.h.e.lojaLogs.length, x.logs, `${rotulo}: não duplica histórico`);
};
const exige409 = (x, rotulo) => {
    assert.equal(x.r.status, 409, `${rotulo}: ${JSON.stringify(x.r.body)}`);
    assert.equal(x.r.body.code, 'JA_TEM_OUTRA_LOJA', rotulo);
    assert.equal(x.h.e.lojaLogs.length, x.logs, `${rotulo}: não grava`);
};

test('cadastrar outra loja: retry com a MESMA loja em outra grafia (caixa, acento, espaço, pontuação) é jaGravado e não reescreve o guardado', async () => {
    for (const [rotulo, retry] of [
        ['caixa/acento', { logradouro: 'rua dos cravos', bairro: 'america', complemento: 'sala 2', cidade: 'joinville' }],
        ['espaços repetidos e bordas', { logradouro: '  RUA   DOS  CRAVOS ', bairro: 'AMÉRICA', complemento: ' Sala   2 ' }],
        ['pontuação final', { logradouro: 'Rua dos Cravos.', complemento: 'Sala 2.' }],
    ]) {
        const x = await cadastrarERepetir({}, retry);
        exigeJaGravado(x, rotulo);
        assert.equal(x.h.e.lojas.find((l) => l.clienteUuid === 'cA').logradouro, 'Rua dos Cravos', `${rotulo}: o guardado não é reescrito`);
    }
    // retry PARCIAL (só rua e cidade em outra grafia): o que o corpo não traz (número, complemento, cep, ponto...) vale o guardado
    const parcial = await cadastrarERepetir({}, { logradouro: 'RUA DOS CRAVOS', cidade: 'joinville' }, { corpoParcial: true });
    exigeJaGravado(parcial, 'retry parcial (só rua e cidade)');
    assert.equal(parcial.h.e.lojas.find((l) => l.clienteUuid === 'cA').complemento, 'Sala 2');
    // número: "10-A" e "10 A" são o mesmo número
    exigeJaGravado(await cadastrarERepetir({ numero: '10-A' }, { numero: '10 A' }), '10-A x 10 A');
});

test('cadastrar outra loja: retry com loja realmente diferente é 409 JA_TEM_OUTRA_LOJA e nada muda (cada campo conta)', async () => {
    for (const [rotulo, guardada, retry] of [
        ['número 1-1 x 11', { numero: '11' }, { numero: '1-1' }],
        ['Rua 1 x Rua 11', { logradouro: 'Rua 11' }, { logradouro: 'Rua 1' }],
        ['outra rua', {}, { logradouro: 'Rua dos Cravinhos' }],
        ['outro número', {}, { numero: '13' }],
        ['outro bairro', {}, { bairro: 'Centro' }],
        ['outro cep', {}, { cep: '89201-999' }],
        ['outro estado', {}, { estado: 'PR' }],
        ['outra cidade', {}, { cidade: 'Araquari' }],
        ['outro complemento', {}, { complemento: 'Sala 3' }],
        ['complemento vazio (o guardado tinha)', {}, { complemento: null }],
        ['ponto diferente', {}, { latitude: -26.31, longitude: -48.85 }],
    ]) {
        const x = await cadastrarERepetir(guardada, retry);
        exige409(x, rotulo);
        const depois = x.h.e.lojas.find((l) => l.clienteUuid === 'cA');
        for (const c of ['logradouro', 'numero', 'complemento', 'bairro', 'cidade', 'estado', 'cep', 'pontoGps']) assert.equal(depois[c], x.antes[c], `${rotulo}: ${c} do guardado mudou`);
    }
});

test('cadastrar outra loja: retry SEM ponto é jaGravado (ponto só conta se veio no corpo) e o ponto guardado fica', async () => {
    const x = await cadastrarERepetir({}, {}, { semPontoNoRetry: true });
    exigeJaGravado(x, 'retry sem ponto');
    assert.equal(x.h.e.lojas.find((l) => l.clienteUuid === 'cA').pontoGps, x.antes.pontoGps);
    assert.ok(x.antes.pontoGps, 'a loja base foi guardada com ponto');
});

test('cadastrar outra loja: texto só de símbolos não vira "" igual a tudo (a comparação usa letras/números de qualquer idioma)', async () => {
    // guardado e retry sem nenhuma letra/número: normalizados ficariam '' = "iguais" — têm de continuar diferentes
    exige409(await cadastrarERepetir({ complemento: '###' }, { complemento: '***' }), 'símbolos diferentes');
    exigeJaGravado(await cadastrarERepetir({ complemento: '###' }, { complemento: '###' }), 'mesmos símbolos');
    // letras fora do a-z (ç, ñ, grego) contam: "Ação" x "Aço" são lojas diferentes
    exige409(await cadastrarERepetir({ complemento: 'Ação' }, { complemento: 'Aço' }), 'Ação x Aço');
    // símbolo junto de texto: letras fora do a-z não podem sumir da comparação ("Sala Ω" x "Sala Ψ")
    exige409(await cadastrarERepetir({ complemento: 'Sala Ω' }, { complemento: 'Sala Ψ' }), 'Sala Ω x Sala Ψ');
    exigeJaGravado(await cadastrarERepetir({ complemento: 'Ação' }, { complemento: 'AÇÃO' }), 'Ação x AÇÃO');
});

test('cadastrar outra loja: corrida — outra requisição criou antes → 409 e a loja dela NÃO é sobrescrita', async () => {
    await rodar(ligado(), async (chamar, h) => {
        h.e.corridaLoja = (e) => { e.lojas.push(H.lojaDe('cA', { logradouro: 'Rua Do Outro Pedido', numero: '1' })); };
        const r = await chamar('POST', '/cliente/local-entrega', { telefone: T.A, ...LOJA_NOVA });
        assert.equal(r.status, 409);
        assert.equal(r.body.code, 'JA_TEM_OUTRA_LOJA');
        assert.equal(h.e.lojas.filter((l) => l.clienteUuid === 'cA').length, 1);
        assert.equal(h.e.lojas.find((l) => l.clienteUuid === 'cA').logradouro, 'Rua Do Outro Pedido');
    });
});

test('cadastrar outra loja: reativa loja desativada (só cria quando não há loja ATIVA)', async () => {
    await rodar(ligado({ lojas: [H.lojaDe('cA', { ativo: false, logradouro: 'Rua Antiga' })] }), async (chamar, h) => {
        const r = await chamar('POST', '/cliente/local-entrega', { telefone: T.A, ...LOJA_NOVA });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.dados.gravado, true);
        const l = h.e.lojas.find((x) => x.clienteUuid === 'cA');
        assert.equal(l.ativo, true);
        assert.equal(l.logradouro, 'Rua Nova');
    });
});

test('cadastrar outra loja: ordem e códigos das recusas (400/409/200 não encontrado) e nada gravado', async () => {
    await rodar(ligado(), async (chamar, h) => {
        const casos = [
            [{ ...LOJA_NOVA, telefone: '' }, 400, 'TELEFONE_OBRIGATORIO'],
            [{ ...LOJA_NOVA, telefone: undefined, documento: '11111111000191' }, 400, 'TELEFONE_OBRIGATORIO'],   // CPF/CNPJ sozinho NUNCA identifica
            [{ ...LOJA_NOVA, telefone: T.A, confirmadoPeloCliente: undefined }, 400, 'CONFIRMACAO_OBRIGATORIA'],
            [{ ...LOJA_NOVA, telefone: T.A, confirmadoPeloCliente: false }, 400, 'CONFIRMACAO_OBRIGATORIA'],
            [{ ...LOJA_NOVA, telefone: T.A, confirmadoPeloCliente: 'true' }, 400, 'CONFIRMACAO_OBRIGATORIA'],
            [{ ...LOJA_NOVA, telefone: T.C }, 409, 'TELEFONE_EM_VARIOS_CADASTROS'],
            [{ ...LOJA_NOVA, telefone: T.A, cidade: undefined }, 400, 'ENDERECO_INCOMPLETO'],
            [{ ...LOJA_NOVA, telefone: T.A, logradouro: undefined }, 400, 'ENDERECO_INCOMPLETO'],
            [{ ...LOJA_NOVA, telefone: T.A, cep: '123' }, 400, 'ENDERECO_INVALIDO'],
            [{ ...LOJA_NOVA, telefone: T.A, estado: 'Santa Catarina' }, 400, 'ENDERECO_INVALIDO'],
            [{ ...LOJA_NOVA, telefone: T.A, latitude: -26.3 }, 400, 'PONTO_INVALIDO'],                              // só um dos dois
            [{ ...LOJA_NOVA, telefone: T.A, latitude: 40.7, longitude: -74 }, 400, 'PONTO_INVALIDO'],              // fora do Brasil
            [{ ...LOJA_NOVA, telefone: T.A, latitude: 'abc', longitude: 'def' }, 400, 'PONTO_INVALIDO'],
            [{ ...LOJA_NOVA, telefone: T.A, linkLocalizacao: 'ftp://x.com/y' }, 400, 'LINK_INVALIDO'],
            [{ telefone: T.A, logradouro: 'Rua das Palmeiras', numero: '120', cidade: 'Araquari', confirmadoPeloCliente: true }, 409, 'ENDERECO_IGUAL_CADASTRO'],
        ];
        for (const [corpo, status, code] of casos) {
            const r = await chamar('POST', '/cliente/local-entrega', corpo);
            assert.equal(r.status, status, `${code}: ${JSON.stringify(r.body)}`);
            assert.equal(r.body.code, code);
        }
        assert.equal(h.c.clienteLocalWrite, 0, 'nada foi gravado por nenhuma recusa');
        // telefone desconhecido: 200 {encontrado:false}
        const nao = await chamar('POST', '/cliente/local-entrega', { telefone: T.NOVO, ...LOJA_NOVA });
        assert.equal(nao.status, 200);
        assert.deepEqual(nao.body.dados, { encontrado: false });
        // mesma rua do cadastro em OUTRA cidade é outra loja de verdade
        const outraCidade = await chamar('POST', '/cliente/local-entrega', { telefone: T.A, logradouro: 'Rua das Palmeiras', numero: '120', cidade: 'Joinville', confirmadoPeloCliente: true });
        assert.equal(outraCidade.status, 200);
    });
    await rodar({ config: H.LIGADO_SEM_EDITOR }, async (chamar, h) => {
        const r = await chamar('POST', '/cliente/local-entrega', { telefone: T.A, ...LOJA_NOVA });
        assert.equal(r.status, 409);
        assert.equal(r.body.code, 'LOCAL_ENTREGA_DESLIGADO', 'editor desligado: a Ana não cadastra');
        assert.equal(h.c.clienteLocalWrite, 0);
    });
});

test('cadastrar outra loja: ponto no mapa por latitude/longitude e pela coordenada do link', async () => {
    await rodar(ligado(), async (chamar, h) => {
        const a = await chamar('POST', '/cliente/local-entrega', { telefone: T.A, ...LOJA_NOVA, latitude: '-26.3044', longitude: -48.8487 });
        assert.equal(a.status, 200);
        assert.equal(a.body.dados.outraLoja.temPontoNoMapa, true);
        assert.equal(h.e.lojas.find((l) => l.clienteUuid === 'cA').pontoGps, '-26.3044,-48.8487');
    });
    await rodar(ligado(), async (chamar, h) => {
        const a = await chamar('POST', '/cliente/local-entrega', { telefone: T.A, ...LOJA_NOVA, linkLocalizacao: 'https://www.google.com/maps?q=-26.30,-48.84' });
        assert.equal(a.status, 200);
        assert.equal(a.body.dados.outraLoja.temPontoNoMapa, true);
        assert.equal(h.e.lojas.find((l) => l.clienteUuid === 'cA').pontoGps, '-26.3,-48.84');
    });
    await rodar(ligado(), async (chamar) => {
        const a = await chamar('POST', '/cliente/local-entrega', { telefone: T.A, ...LOJA_NOVA, linkLocalizacao: 'https://maps.app.goo.gl/abc123' }); // link curto, sem coordenada
        assert.equal(a.status, 200);
        assert.equal(a.body.dados.outraLoja.temPontoNoMapa, false);
    });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// 5. POST /cliente/pedido/local-entrega — pedido real
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
const ALTERA = (tel, numero, le, extra = {}) => ({ telefone: tel, fonte: 'PEDIDO', numero, localEntrega: le, ...extra });

test('pedido real: grava, repete (jaGravado), troca, devolve o LocalEntregaIA e registra a origem Ana', async () => {
    await rodar(ligado({ pedidos: pedidosDoCenario() }), async (chamar, h) => {
        const a = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA(T.B, 1010, { modo: 'OUTRA_LOJA' }));
        assert.equal(a.status, 200, JSON.stringify(a.body));
        assert.deepEqual(a.body.dados, { encontrado: true, gravado: true, jaGravado: false, fonte: 'PEDIDO', numero: 1010, pedidoId: 'p7', localEntrega: { modo: 'OUTRA_LOJA', cidade: 'Joinville', resumo: 'Rua dos Ipês, 450, América', faltaEscolher: false } });
        assert.equal(h.e.pedLocais.find((l) => l.pedidoId === 'p7').modo, 'LOJA');
        assert.equal(h.e.pedLocais.find((l) => l.pedidoId === 'p7').atualizadoPorNome, 'Ana (WhatsApp)');
        assert.ok(h.e.audits.some((x) => x.entidadeId === 'p7' && /ANA/.test(x.detalhes || '')), 'troca de local fica no histórico, origem ANA');

        const igual = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA(T.B, 1010, { modo: 'OUTRA_LOJA' }));
        assert.equal(igual.body.dados.gravado, false);
        assert.equal(igual.body.dados.jaGravado, true);

        const troca = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA(T.B, 1010, { modo: 'CADASTRO' }));
        assert.equal(troca.body.dados.gravado, true);
        assert.equal(troca.body.dados.localEntrega.modo, 'CADASTRO');

        const av = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA(T.B, 1010, { modo: 'OUTRO_ENDERECO', endereco: 'Rua XV, 80, Centro', cidade: 'joinville', linkLocalizacao: 'https://www.google.com/maps?q=-26.30,-48.84' }));
        assert.equal(av.status, 200, JSON.stringify(av.body));
        assert.deepEqual(av.body.dados.localEntrega, { modo: 'OUTRO_ENDERECO', cidade: 'Joinville', resumo: 'Rua XV, 80, Centro', faltaEscolher: false });
        const linha = h.e.pedLocais.find((l) => l.pedidoId === 'p7');
        assert.equal(linha.modo, 'AVULSO');
        assert.equal(linha.cidade, 'Joinville');
        assert.equal(linha.enderecoTexto, 'Rua XV, 80, Centro');
        assert.equal(linha.linkLocalizacao, 'https://www.google.com/maps?q=-26.30,-48.84');
        // retry idêntico do avulso
        const rep = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA(T.B, 1010, { modo: 'OUTRO_ENDERECO', endereco: 'Rua XV, 80, Centro', cidade: 'Joinville', linkLocalizacao: 'https://www.google.com/maps?q=-26.30,-48.84' }));
        assert.equal(rep.body.dados.jaGravado, true);
    });
});

test('pedido real: a Ana PODE trocar o endereço digitado de um pedido fora de carga (com histórico) — pedidoId resolve o número repetido', async () => {
    await rodar(ligado({ pedidos: pedidosDoCenario() }), async (chamar, h) => {
        // 1005 existe 2x no cliente B (p5 em carga, p6 especial aberto): sem pedidoId é ambíguo e só lista candidatos de B
        const amb = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA(T.B, 1005, { modo: 'CADASTRO' }));
        assert.equal(amb.status, 409);
        assert.equal(amb.body.code, 'PEDIDO_AMBIGUO');
        assert.deepEqual(amb.body.candidatos.map((c) => c.pedidoId).sort(), ['p5', 'p6']);
        assert.equal(h.c.pedLocalWrite, 0);
        const antes = h.c.auditLog;
        const r = await chamar('POST', '/cliente/pedido/local-entrega', { telefone: T.B, fonte: 'PEDIDO', pedidoId: 'p6', localEntrega: { modo: 'CADASTRO' } });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.dados.gravado, true);
        const l = h.e.pedLocais.find((x) => x.pedidoId === 'p6');
        assert.equal(l.modo, 'CADASTRO');
        assert.equal(l.enderecoTexto, null, 'o endereço digitado antigo foi substituído');
        assert.ok(h.c.auditLog > antes, 'o texto antigo foi para o histórico (AuditLog)');
        const emCarga = await chamar('POST', '/cliente/pedido/local-entrega', { telefone: T.B, fonte: 'PEDIDO', pedidoId: 'p5', localEntrega: { modo: 'OUTRA_LOJA' } });
        assert.equal(emCarga.status, 409);
        assert.equal(emCarga.body.code, 'PEDIDO_EM_CARGA');
    });
});

test('pedido real: recusas por estado do pedido (Kit Festa, retirada, cancelado, entregue, devolvido, entrega no quadro, sem loja)', async () => {
    await rodar(ligado({ pedidos: pedidosDoCenario() }), async (chamar, h) => {
        h.e.etapas = { p14: 'ENTREGUE' };
        const casos = [
            [T.B, 1003, 'PEDIDO_KITFESTA'], [T.B, 1020, 'RETIRADA'], [T.B, 1012, 'PEDIDO_CANCELADO'], [T.B, 1002, 'ENTREGA_NAO_PENDENTE'],
            [T.B, 1022, 'PEDIDO_DEVOLVIDO'], [T.B, 1030, 'ENTREGA_NAO_PENDENTE'],
        ];
        for (const [tel, numero, code] of casos) {
            const r = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA(tel, numero, { modo: 'CADASTRO' }));
            assert.equal(r.status, 409, `${numero}: ${JSON.stringify(r.body)}`);
            assert.equal(r.body.code, code, String(numero));
        }
        const semLoja = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA(T.A, 1004, { modo: 'OUTRA_LOJA' }));
        assert.equal(semLoja.status, 409);
        assert.equal(semLoja.body.code, 'SEM_OUTRA_LOJA');
        // excluído: some para a Ana
        const excl = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA(T.B, 1021, { modo: 'CADASTRO' }));
        assert.deepEqual(excl.body.dados, { encontrado: false });
        assert.equal(h.c.pedLocalWrite, 0, 'nenhuma recusa gravou');
    });
});

test('pedido real: retry do bot que já gravou continua jaGravado mesmo depois do pedido entrar em carga', async () => {
    await rodar(ligado({ pedidos: pedidosDoCenario(), pedLocais: [{ pedidoId: 'p5', modo: 'LOJA' }] }), async (chamar) => {
        const r = await chamar('POST', '/cliente/pedido/local-entrega', { telefone: T.B, fonte: 'PEDIDO', pedidoId: 'p5', localEntrega: { modo: 'OUTRA_LOJA' } });
        assert.equal(r.status, 200);
        assert.equal(r.body.dados.jaGravado, true);
    });
});

test('SEGURANÇA: pedido/fila de outro cliente, número inexistente e telefone que não bate dão a MESMA resposta {encontrado:false}', async () => {
    await rodar(ligado({ pedidos: pedidosDoCenario() }), async (chamar, h) => {
        const le = { modo: 'CADASTRO' };
        const respostas = [
            await chamar('POST', '/cliente/pedido/local-entrega', ALTERA(T.A, 1001, le)),                                   // pedido de B pelo telefone de A
            await chamar('POST', '/cliente/pedido/local-entrega', ALTERA(T.A, 987654, le)),                                 // não existe
            await chamar('POST', '/cliente/pedido/local-entrega', ALTERA(T.NOVO, 1001, le)),                                // telefone desconhecido
            await chamar('POST', '/cliente/pedido/local-entrega', { telefone: T.A, fonte: 'PEDIDO', pedidoId: 'p1', localEntrega: le }), // pedidoId de B
            await chamar('POST', '/cliente/pedido/local-entrega', { telefone: T.A, fonte: 'FILA', numero: 8, localEntrega: le }),     // fila de B
            await chamar('POST', '/cliente/pedido/local-entrega', { telefone: T.A, fonte: 'FILA', numero: 987654, localEntrega: le }),
            await chamar('POST', '/cliente/pedido/local-entrega', { telefone: T.NOVO, fonte: 'FILA', numero: 8, localEntrega: le }),
        ];
        for (const r of respostas) { assert.equal(r.status, 200); assert.equal(r.texto.includes('encontrado'), true); assert.deepEqual(r.body.dados, { encontrado: false }); }
        assert.equal(h.c.pedLocalWrite + h.c.filaUpdate, 0, 'nada foi gravado no pedido de outro cliente');
        assert.deepEqual(h.e.fila.find((f) => f.id === 'f1').localEntrega, { modo: 'LOJA' }, 'fila do outro cliente intacta');
        // candidatos do PEDIDO_AMBIGUO nunca trazem pedido de outro cliente (A não tem número repetido → 1 candidato só)
        const ok = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA(T.A, 1004, le));
        assert.equal(ok.status, 200);
        assert.equal(ok.body.dados.pedidoId, 'p4');
    });
});

test('SEGURANÇA: CPF/CNPJ sozinho nunca identifica; entradas inválidas têm code fechado e nada é gravado', async () => {
    await rodar(ligado({ pedidos: pedidosDoCenario() }), async (chamar, h) => {
        const le = { modo: 'CADASTRO' };
        const casos = [
            [{ documento: '22222222000192', cnpj: '22222222000192', fonte: 'PEDIDO', numero: 1001, localEntrega: le }, 400, 'TELEFONE_OBRIGATORIO'],
            [{ telefone: T.B, fonte: 'PEDIDO', numero: 'abc', localEntrega: le }, 400, 'NUMERO_INVALIDO'],
            [{ telefone: T.B, fonte: 'PEDIDO', numero: 0, localEntrega: le }, 400, 'NUMERO_INVALIDO'],
            [{ telefone: T.B, fonte: 'PEDIDO', numero: 99999999999, localEntrega: le }, 400, 'NUMERO_INVALIDO'],
            [{ telefone: T.B, fonte: 'KITFESTA', numero: 1003, localEntrega: le }, 400, 'FONTE_INVALIDA'],
            [{ telefone: T.B, numero: 1010, localEntrega: le }, 400, 'FONTE_INVALIDA'],
            [{ telefone: T.B, fonte: 'PEDIDO', numero: 1010, tipo: 'XPTO', localEntrega: le }, 400, 'TIPO_INVALIDO'],
            [{ telefone: T.B, fonte: 'PEDIDO', numero: 1010 }, 400, 'MODO_INVALIDO'],
            [{ telefone: T.B, fonte: 'PEDIDO', numero: 1010, localEntrega: { modo: 'OUTRO_ENDERECO', endereco: 'Rua A, 1' } }, 400, 'CIDADE_OBRIGATORIA'],
            [{ telefone: T.B, fonte: 'PEDIDO', numero: 1010, localEntrega: { modo: 'OUTRO_ENDERECO', cidade: 'Joinville' } }, 400, 'ENDERECO_VAZIO'],
            [{ telefone: T.B, fonte: 'PEDIDO', numero: 1010, localEntrega: { modo: 'OUTRO_ENDERECO', endereco: 'Rua A, 1', cidade: 'Joinville', linkLocalizacao: 'file:///etc/passwd' } }, 400, 'LINK_INVALIDO'],
        ];
        for (const [corpo, status, code] of casos) {
            const r = await chamar('POST', '/cliente/pedido/local-entrega', corpo);
            assert.equal(r.status, status, JSON.stringify(corpo));
            assert.equal(r.body.code, code, JSON.stringify(corpo));
        }
        assert.equal(h.c.pedLocalWrite + h.c.filaUpdate, 0);
        // tipo afina a busca por número: 1005 NORMAL é o p5 (em carga), ESPECIAL é o p6 (aberto)
        const esp = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA(T.B, 1005, { modo: 'CADASTRO' }, { tipo: 'ESPECIAL' }));
        assert.equal(esp.status, 200);
        assert.equal(esp.body.dados.pedidoId, 'p6');
    });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// 6. POST /cliente/pedido/local-entrega — fila do site
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
const ALTERA_FILA = (tel, numero, le, extra = {}) => ({ telefone: tel, fonte: 'FILA', numero, localEntrega: le, ...extra });

test('fila: troca a escolha (Json canônico), repete como jaGravado (qualquer ordem de chaves) e devolve o LocalEntregaIA', async () => {
    await rodar(ligado(), async (chamar, h) => {
        const a = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA_FILA(T.B, 10, { modo: 'CADASTRO' }));
        assert.equal(a.status, 200, JSON.stringify(a.body));
        assert.deepEqual(a.body.dados, { encontrado: true, gravado: true, jaGravado: false, fonte: 'FILA', numero: 10, pedidoId: 'f4', localEntrega: { modo: 'CADASTRO', cidade: 'Araquari', resumo: 'Rua B, 5, Centro', faltaEscolher: false } });
        assert.deepEqual(h.e.fila.find((f) => f.id === 'f4').localEntrega, { modo: 'CADASTRO' });
        const b = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA_FILA(T.B, 10, { modo: 'CADASTRO' }));
        assert.equal(b.body.dados.jaGravado, true);
        assert.equal(h.c.filaUpdate, 1);

        // o Postgres (jsonb) devolve as chaves em outra ordem: continua "mesma escolha"
        h.e.fila.find((f) => f.id === 'f4').localEntrega = { endereco: { linkLocalizacao: null, cidade: 'Joinville', texto: 'Rua XV, 80, Centro' }, modo: 'AVULSO' };
        const c = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA_FILA(T.B, 10, { modo: 'OUTRO_ENDERECO', endereco: 'Rua XV, 80, Centro', cidade: 'Joinville' }));
        assert.equal(c.body.dados.jaGravado, true);
        assert.equal(h.c.filaUpdate, 1, 'não regravou');
    });
});

test('fila: aprovada → aplica no pedido REAL (fonte FILA, pedidoId real); recusada/retirada recusam; sem loja = SEM_OUTRA_LOJA', async () => {
    await rodar(ligado({ pedidos: pedidosDoCenario() }), async (chamar, h) => {
        const conv = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA_FILA(T.B, 6, { modo: 'CADASTRO' }));
        assert.equal(conv.status, 200, JSON.stringify(conv.body));
        assert.equal(conv.body.dados.fonte, 'FILA');
        assert.equal(conv.body.dados.pedidoId, 'p1');
        assert.equal(conv.body.dados.gravado, true);
        assert.equal(h.e.pedLocais.find((l) => l.pedidoId === 'p1').modo, 'CADASTRO');
        assert.equal(h.c.filaUpdate, 0, 'a fila convertida não é mexida');

        const rec = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA_FILA(T.B, 11, { modo: 'CADASTRO' }));
        assert.equal(rec.status, 409); assert.equal(rec.body.code, 'PEDIDO_ENCERRADO');
        const ret = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA_FILA(T.B, 12, { modo: 'CADASTRO' }));
        assert.equal(ret.status, 409); assert.equal(ret.body.code, 'RETIRADA');
        const semLoja = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA_FILA(T.A, 9, { modo: 'OUTRA_LOJA' }));
        assert.equal(semLoja.status, 409); assert.equal(semLoja.body.code, 'SEM_OUTRA_LOJA');
        assert.equal(h.c.filaUpdate, 0);
        // pedidoId (id da fila) vale mais que o número
        const porId = await chamar('POST', '/cliente/pedido/local-entrega', { telefone: T.A, fonte: 'FILA', pedidoId: 'f3', localEntrega: { modo: 'CADASTRO' } });
        assert.equal(porId.status, 200);
        assert.equal(porId.body.dados.numero, 9);
        assert.deepEqual(h.e.fila.find((f) => f.id === 'f3').localEntrega, { modo: 'CADASTRO' });
    });
});

test('fila: corrida aprovar × mudar — a aprovação passou no meio: a escolha vai para o pedido real; se foi recusada, PEDIDO_ENCERRADO', async () => {
    await rodar(ligado({ pedidos: pedidosDoCenario() }), async (chamar, h) => {
        h.e.corridaFila = (e) => { const f = e.fila.find((x) => x.id === 'f3'); f.status = 'CONVERTIDO'; f.pedidoId = 'p4'; };
        const r = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA_FILA(T.A, 9, { modo: 'CADASTRO' }));
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.dados.pedidoId, 'p4');
        assert.equal(h.e.pedLocais.find((l) => l.pedidoId === 'p4').modo, 'CADASTRO');
    });
    await rodar(ligado(), async (chamar, h) => {
        h.e.corridaFila = (e) => { e.fila.find((x) => x.id === 'f3').status = 'RECUSADO'; };
        const r = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA_FILA(T.A, 9, { modo: 'CADASTRO' }));
        assert.equal(r.status, 409);
        assert.equal(r.body.code, 'PEDIDO_ENCERRADO');
        assert.equal(h.e.fila.find((f) => f.id === 'f3').localEntrega ?? null, null, 'a escolha não foi gravada na fila recusada');
    });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// 7. Logs e respostas não vazam endereço nem telefone inteiro
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
test('log do servidor: sem endereço e sem telefone inteiro, mesmo nos erros', async () => {
    await rodar(ligado({ pedidos: pedidosDoCenario() }), async (chamar, h) => {
        await chamar('POST', '/cliente/local-entrega', { telefone: T.B, ...LOJA_NOVA, logradouro: 'Rua Segredo Absoluto' });                  // 409
        await chamar('POST', '/cliente/pedido/local-entrega', ALTERA(T.B, 1003, { modo: 'OUTRO_ENDERECO', endereco: 'Rua Segredo Absoluto, 9', cidade: 'Joinville' })); // 409 kit
        await chamar('POST', '/cliente/pedido/local-entrega', ALTERA(T.B, 1010, { modo: 'OUTRO_ENDERECO', endereco: 'Rua Segredo Absoluto, 9' }));                    // 400
        await chamar('POST', '/congelados/pedido', CRIAR(T.A, { localEntrega: { modo: 'OUTRO_ENDERECO', endereco: 'Rua Segredo Absoluto, 9' } }));                    // 400
        const log = h.e.logs.join('\n');
        assert.ok(!log.includes('Segredo'), 'endereço nos logs');
        assert.ok(!log.includes(T.B) && !log.includes(T.A), 'telefone inteiro nos logs');
    });
});

test('nenhum endpoint novo grava arquivo nem manda WhatsApp (só banco): nada além dos modelos esperados é tocado', async () => {
    await rodar(ligado({ pedidos: pedidosDoCenario() }), async (chamar, h) => {
        await chamar('POST', '/cliente/local-entrega', { telefone: T.A, ...LOJA_NOVA });
        await chamar('POST', '/cliente/pedido/local-entrega', ALTERA(T.B, 1010, { modo: 'OUTRA_LOJA' }));
        await chamar('POST', '/cliente/pedido/local-entrega', ALTERA_FILA(T.B, 10, { modo: 'CADASTRO' }));
        const tocados = [...new Set(h.e.naoTratadas)].filter((n) => /botWhatsappEnvio|webhook/i.test(n));
        assert.deepEqual(tocados, []);
    });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
// 8. Revisão: fila APROVADA passa pelas mesmas travas do pedido real; dono; auditoria da fila; log do controller
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
test('fila APROVADA: pedido real em carga → 409 PEDIDO_EM_CARGA; entrega andando no quadro → ENTREGA_NAO_PENDENTE; nada gravado', async () => {
    const ped = pedidosDoCenario();
    ped.find((x) => x.id === 'p1').embarqueId = 'E1';
    await rodar(ligado({ pedidos: ped }), async (chamar, h) => {
        const r = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA_FILA(T.B, 6, { modo: 'CADASTRO' }));
        assert.equal(r.status, 409, JSON.stringify(r.body));
        assert.equal(r.body.code, 'PEDIDO_EM_CARGA');
        assert.equal(h.e.pedLocais.find((l) => l.pedidoId === 'p1').modo, 'LOJA', 'o local do pedido em carga não mudou');
        assert.equal(h.c.pedLocalWrite, 0);
    });
    await rodar(ligado({ pedidos: pedidosDoCenario() }), async (chamar, h) => {
        h.e.etapas = { p1: 'ENTREGUE' };
        const r = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA_FILA(T.B, 6, { modo: 'CADASTRO' }));
        assert.equal(r.status, 409, JSON.stringify(r.body));
        assert.equal(r.body.code, 'ENTREGA_NAO_PENDENTE');
        assert.equal(h.c.pedLocalWrite, 0);
    });
});

test('fila aprovada: retry da escolha que já está no pedido continua jaGravado, mesmo com o pedido já em carga', async () => {
    const ped = pedidosDoCenario();
    ped.find((x) => x.id === 'p1').embarqueId = 'E1';
    await rodar(ligado({ pedidos: ped }), async (chamar) => {
        const r = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA_FILA(T.B, 6, { modo: 'OUTRA_LOJA' })); // p1 já está com LOJA
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.dados.jaGravado, true);
        assert.equal(r.body.dados.fonte, 'FILA');
    });
});

test('fila aprovada na CORRIDA (aprovou no meio da chamada) também respeita a carga', async () => {
    const ped = pedidosDoCenario();
    ped.find((x) => x.id === 'p4').embarqueId = 'E1';
    await rodar(ligado({ pedidos: ped }), async (chamar, h) => {
        h.e.corridaFila = (e) => { const f = e.fila.find((x) => x.id === 'f3'); f.status = 'CONVERTIDO'; f.pedidoId = 'p4'; };
        const r = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA_FILA(T.A, 9, { modo: 'CADASTRO' }));
        assert.equal(r.status, 409);
        assert.equal(r.body.code, 'PEDIDO_EM_CARGA');
        assert.equal(h.c.pedLocalWrite, 0);
    });
});

test('fila aprovada apontando para pedido de OUTRO cliente: nunca grava nele (PEDIDO_ENCERRADO)', async () => {
    const fila = H.FILA();
    fila.find((f) => f.id === 'f2').pedidoId = 'p4'; // p4 é do cliente A; a fila é do B
    await rodar(ligado({ pedidos: pedidosDoCenario(), fila }), async (chamar, h) => {
        const r = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA_FILA(T.B, 6, { modo: 'CADASTRO' }));
        assert.equal(r.status, 409);
        assert.equal(r.body.code, 'PEDIDO_ENCERRADO');
        assert.equal(h.c.pedLocalWrite, 0);
        assert.ok(!h.e.pedLocais.some((l) => l.pedidoId === 'p4'));
    });
});

test('fila: a troca da escolha vai para o AuditLog (só o modo, sem endereço); retry idêntico não duplica', async () => {
    await rodar(ligado(), async (chamar, h) => {
        const antes = h.e.audits.length;
        const a = await chamar('POST', '/cliente/pedido/local-entrega', ALTERA_FILA(T.B, 10, { modo: 'OUTRO_ENDERECO', endereco: 'Rua Segredo Absoluto, 9', cidade: 'Joinville' }));
        assert.equal(a.status, 200, JSON.stringify(a.body));
        const novos = h.e.audits.slice(antes).filter((x) => x.acao === 'LOCAL_ENTREGA_FILA');
        assert.equal(novos.length, 1);
        assert.equal(novos[0].entidadeId, 'f4');
        assert.equal(novos[0].usuarioNome, 'Ana (WhatsApp)');
        assert.deepEqual(JSON.parse(novos[0].detalhes), { origem: 'ANA', antes: { modo: 'AVULSO' }, depois: { modo: 'AVULSO' } });
        assert.ok(!novos[0].detalhes.includes('Segredo'));
        await chamar('POST', '/cliente/pedido/local-entrega', ALTERA_FILA(T.B, 10, { modo: 'OUTRO_ENDERECO', endereco: 'Rua Segredo Absoluto, 9', cidade: 'Joinville' }));
        assert.equal(h.e.audits.slice(antes).filter((x) => x.acao === 'LOCAL_ENTREGA_FILA').length, 1, 'retry não audita de novo');
    });
});

test('log do catch do controller (POST /congelados/pedido com localEntrega inválido): só o código, sem endereço nem telefone inteiro', async () => {
    await rodar(ligado(), async (chamar, h) => {
        const r = await chamar('POST', '/congelados/pedido', CRIAR(T.A, { localEntrega: { modo: 'OUTRO_ENDERECO', endereco: 'Rua Segredo Absoluto, 9' } }));
        assert.equal(r.status, 400);
        const log = h.e.logs.filter((l) => l.includes('criarPedidoIA'));
        assert.equal(log.length, 1, 'o log do catch do controller foi exercitado');
        assert.match(log[0], /\[IaLocalEntrega\] criarPedidoIA \(CIDADE_OBRIGATORIA\)/);
        assert.ok(!log[0].includes('Segredo') && !log[0].includes(T.A));
    });
});
