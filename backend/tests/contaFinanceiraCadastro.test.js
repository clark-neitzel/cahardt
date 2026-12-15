// Cadastro de conta financeira pelo app (POST/PUT /api/contas-financeiras) — SEM banco:
// o Prisma é um fake em memória; a autenticação é simulada por headers (x-perfil = permissões,
// x-agente = usuário-agente). Rota, controller e service são os REAIS.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const express = require('express');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-jwt-0123456789abcdef';

const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const { startTestServer } = require('./helpers/httpServer');

const DATABASE_MODULE = path.join(__dirname, '../config/database.js');
const R = (rel) => path.join(__dirname, '..', rel);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Mesmas colunas do model ContaFinanceira (o GET devolve a linha inteira)
const CHAVES_LINHA = ['id', 'nomeBanco', 'tipoUso', 'ativo', 'ultimaCapturaEm', 'fonteVendaId', 'obs', 'opcaoCondicao', 'createdAt', 'updatedAt'].sort();

function linha(over) {
    return {
        id: 'x', nomeBanco: 'X', tipoUso: 'CONTA_CORRENTE', ativo: true, ultimaCapturaEm: null, fonteVendaId: null,
        obs: null, opcaoCondicao: null, createdAt: new Date('2026-01-01T00:00:00Z'), updatedAt: new Date('2026-01-01T00:00:00Z'), ...over
    };
}

function montarApp(seed) {
    const tabela = seed.map((l) => linha(l));
    let fila = Promise.resolve(); // $transaction fake: uma de cada vez (imita o advisory lock do Postgres)
    const trava = { $executeRaw: async () => 0 };
    const contaFinanceira = {
            findFirst: async ({ where }) => { const l = tabela.find((x) => Object.entries(where || {}).every(([k, v]) => x[k] === v)); return l ? { ...l } : null; },
            findMany: async () => [...tabela].sort((a, b) => a.nomeBanco.localeCompare(b.nomeBanco)).map((l) => ({ ...l })),
            findUnique: async ({ where }) => { const l = tabela.find((x) => x.id === where.id); return l ? { ...l } : null; },
            create: async ({ data }) => { const l = linha({ ...data }); tabela.push(l); return { ...l }; },
            update: async ({ where, data }) => { const l = tabela.find((x) => x.id === where.id); Object.assign(l, data, { updatedAt: new Date() }); return { ...l }; }
    };
    const db = makeMockPrisma({
        contaFinanceira,
        $transaction: (fn, opcoes) => {
            assert.ok(opcoes && opcoes.timeout >= 20000 && opcoes.maxWait >= 10000, '$transaction sem timeout/maxWait do padrão');
            const rodar = fila.then(() => fn({ ...trava, contaFinanceira }));
            fila = rodar.catch(() => {});
            return rodar;
        }
    });
    const restaurar = stubModule(DATABASE_MODULE, db);
    limparCacheContendo(R('routes/contaFinanceiraRoutes.js'), R('controllers/contaFinanceiraController.js'), R('services/contaFinanceiraCadastroService.js'));
    const router = require(R('routes/contaFinanceiraRoutes.js'));
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.user = { id: 'u1', permissoes: JSON.parse(req.headers['x-perfil'] || '{}'), ...(req.headers['x-agente'] ? { agente: true } : {}) };
        next();
    });
    app.use('/api/contas-financeiras', router);
    restaurar();
    return { app, tabela };
}

const perfil = (p) => ({ 'x-perfil': JSON.stringify(p) });
const ADMIN = perfil({ admin: true });
const COMUM = perfil({ pedidos: { view: true } });
const FINANCEIRO = perfil({ Pode_Acessar_Financeiro_Gerencial: true });
const AGENTE = { ...perfil({ admin: true }), 'x-agente': '1' };

const SEED = [
    { id: 'c-banco', nomeBanco: 'Sicoob', tipoUso: 'BOLETO_BANCARIO' },
    { id: 'c-caixa', nomeBanco: 'Caixinha', tipoUso: 'DINHEIRO' },
    { id: 'c-ca', nomeBanco: 'Conta Azul', tipoUso: 'BOLETO_BANCARIO' },
    { id: 'c-acre', nomeBanco: 'Acredicoop', tipoUso: 'BOLETO_BANCARIO' }
];

async function comApp(fn, seed = SEED) {
    const { app, tabela } = montarApp(seed);
    const srv = await startTestServer(app);
    try { await fn(srv, tabela); } finally { await srv.close(); }
}

test('POST com admin: 201, id uuid, mesmos campos do GET, ativo=true por padrão', async () => {
    await comApp(async (srv) => {
        const r = await srv.request('POST', '/api/contas-financeiras', { headers: ADMIN, body: { nomeBanco: '  Banco   Clarkson  ', tipoUso: 'CONTA_SOCIO', obs: 'teste' } });
        assert.equal(r.status, 201, r.texto);
        assert.match(r.body.id, UUID);
        assert.equal(r.body.nomeBanco, 'Banco Clarkson');
        assert.equal(r.body.tipoUso, 'CONTA_SOCIO');
        assert.equal(r.body.ativo, true);
        assert.equal(r.body.obs, 'teste');
        assert.deepEqual(Object.keys(r.body).sort(), CHAVES_LINHA);
        const lista = await srv.request('GET', '/api/contas-financeiras', { headers: COMUM });
        assert.equal(lista.status, 200);
        assert.deepEqual(Object.keys(lista.body.find((c) => c.id === r.body.id)).sort(), CHAVES_LINHA);
    });
});

test('POST com ativo=false respeita; ativo não booleano = 400', async () => {
    await comApp(async (srv) => {
        const ok = await srv.request('POST', '/api/contas-financeiras', { headers: ADMIN, body: { nomeBanco: 'Poupança Nubank', tipoUso: 'POUPANCA', ativo: false } });
        assert.equal(ok.status, 201);
        assert.equal(ok.body.ativo, false);
        const ruim = await srv.request('POST', '/api/contas-financeiras', { headers: ADMIN, body: { nomeBanco: 'Outra', tipoUso: 'POUPANCA', ativo: 'sim' } });
        assert.equal(ruim.status, 400);
    });
});

test('POST nome duplicado → 409 NOME_DUPLICADO, inclusive "BANCO  clárkson" e acentos/caixa', async () => {
    await comApp(async (srv, tabela) => {
        const a = await srv.request('POST', '/api/contas-financeiras', { headers: ADMIN, body: { nomeBanco: 'Banco Clarkson', tipoUso: 'CONTA_SOCIO' } });
        assert.equal(a.status, 201);
        for (const nome of ['BANCO  clárkson', 'banco clarkson', ' Banco Clarkson ', 'SICOOB']) {
            const r = await srv.request('POST', '/api/contas-financeiras', { headers: ADMIN, body: { nomeBanco: nome, tipoUso: 'OUTROS' } });
            assert.equal(r.status, 409, nome);
            assert.equal(r.body.codigo, 'NOME_DUPLICADO');
            assert.ok(r.body.error);
        }
        assert.equal(tabela.length, SEED.length + 1);
    });
});

test('POST validações: tipoUso inválido, sem nome, nome longo → 400; nome reservado (caixinha / conta azul) → 400', async () => {
    await comApp(async (srv, tabela) => {
        const casos = [
            [{ nomeBanco: 'Nubank', tipoUso: 'QUALQUER' }, 'TIPO_INVALIDO'],
            [{ nomeBanco: 'Nubank' }, 'TIPO_INVALIDO'],
            [{ tipoUso: 'OUTROS' }, 'NOME_OBRIGATORIO'],
            [{ nomeBanco: '   ', tipoUso: 'OUTROS' }, 'NOME_OBRIGATORIO'],
            [{ nomeBanco: 'x'.repeat(81), tipoUso: 'OUTROS' }, 'NOME_LONGO'],
            [{ nomeBanco: 'Caixinha da Maria', tipoUso: 'OUTROS' }, 'NOME_RESERVADO'],
            [{ nomeBanco: 'Dinheiro da loja', tipoUso: 'DINHEIRO' }, 'TIPO_DINHEIRO_NAO_CRIAVEL'],
            [{ nomeBanco: 'Nubank', tipoUso: 'OUTROS', obs: { a: 1 } }, 'OBS_INVALIDA'],
            [{ nomeBanco: 'Nubank', tipoUso: 'OUTROS', obs: ['x'] }, 'OBS_INVALIDA'],
            [{ nomeBanco: 'Nubank', tipoUso: 'OUTROS', obs: 5 }, 'OBS_INVALIDA'],
            [{ nomeBanco: { x: 1 }, tipoUso: 'OUTROS' }, 'NOME_INVALIDO'],
            [{ nomeBanco: ['Nubank'], tipoUso: 'OUTROS' }, 'NOME_INVALIDO'],
            [{ nomeBanco: 123, tipoUso: 'OUTROS' }, 'NOME_INVALIDO'],
            [{ nomeBanco: 'Minha CONTA   Azúl', tipoUso: 'OUTROS' }, 'NOME_RESERVADO'],
        ];
        for (const [body, codigo] of casos) {
            const r = await srv.request('POST', '/api/contas-financeiras', { headers: ADMIN, body });
            assert.equal(r.status, 400, JSON.stringify(body));
            assert.equal(r.body.codigo, codigo, JSON.stringify(body));
        }
        assert.equal(tabela.length, SEED.length);
        // exatamente 80 caracteres passa
        const ok = await srv.request('POST', '/api/contas-financeiras', { headers: ADMIN, body: { nomeBanco: 'y'.repeat(80), tipoUso: 'OUTROS' } });
        assert.equal(ok.status, 201);
    });
});

test('quem não é admin NÃO cadastra nem edita: comum, só-financeiro e agente → 403 SEM_PERMISSAO; nada é gravado', async () => {
    await comApp(async (srv, tabela) => {
        for (const headers of [COMUM, FINANCEIRO, AGENTE, {}]) {
            const p = await srv.request('POST', '/api/contas-financeiras', { headers, body: { nomeBanco: 'Nova', tipoUso: 'OUTROS' } });
            assert.equal(p.status, 403);
            assert.equal(p.body.codigo, 'SEM_PERMISSAO');
            assert.ok(p.body.error);
            const u = await srv.request('PUT', '/api/contas-financeiras/c-banco', { headers, body: { nomeBanco: 'Mudou' } });
            assert.equal(u.status, 403);
            assert.equal(u.body.codigo, 'SEM_PERMISSAO');
        }
        assert.equal(tabela.length, SEED.length);
        assert.equal(tabela.find((c) => c.id === 'c-banco').nomeBanco, 'Sicoob');
    });
});

test('PUT: renomear, inativar e mexer na observação; devolve a linha completa', async () => {
    await comApp(async (srv) => {
        let r = await srv.request('PUT', '/api/contas-financeiras/c-banco', { headers: ADMIN, body: { nomeBanco: 'Sicoob Empresarial' } });
        assert.equal(r.status, 200, r.texto);
        assert.equal(r.body.nomeBanco, 'Sicoob Empresarial');
        assert.deepEqual(Object.keys(r.body).sort(), CHAVES_LINHA);
        r = await srv.request('PUT', '/api/contas-financeiras/c-banco', { headers: ADMIN, body: { ativo: false, obs: 'conta encerrada' } });
        assert.equal(r.status, 200);
        assert.equal(r.body.ativo, false);
        assert.equal(r.body.obs, 'conta encerrada');
        assert.equal(r.body.nomeBanco, 'Sicoob Empresarial');
        // renomear para o próprio nome (outra caixa) não é duplicata
        r = await srv.request('PUT', '/api/contas-financeiras/c-banco', { headers: ADMIN, body: { nomeBanco: 'SICOOB EMPRESARIAL' } });
        assert.equal(r.status, 200);
        // limpar a observação
        r = await srv.request('PUT', '/api/contas-financeiras/c-banco', { headers: ADMIN, body: { obs: '' } });
        assert.equal(r.status, 200);
        assert.equal(r.body.obs, null);
    });
});

test('PUT: duplicado → 409; inexistente → 404; mudar tipoUso → 400 TIPO_NAO_EDITAVEL (nada muda)', async () => {
    await comApp(async (srv, tabela) => {
        let r = await srv.request('PUT', '/api/contas-financeiras/c-banco', { headers: ADMIN, body: { nomeBanco: 'ACREDICOOP ' } });
        assert.equal(r.status, 409);
        assert.equal(r.body.codigo, 'NOME_DUPLICADO');
        r = await srv.request('PUT', '/api/contas-financeiras/nao-existe', { headers: ADMIN, body: { nomeBanco: 'Qualquer' } });
        assert.equal(r.status, 404);
        r = await srv.request('PUT', '/api/contas-financeiras/c-banco', { headers: ADMIN, body: { tipoUso: 'DINHEIRO' } });
        assert.equal(r.status, 400);
        assert.equal(r.body.codigo, 'TIPO_NAO_EDITAVEL');
        r = await srv.request('PUT', '/api/contas-financeiras/c-banco', { headers: ADMIN, body: { nomeBanco: 'Novo', tipoUso: 'DINHEIRO' } });
        assert.equal(r.status, 400);
        const c = tabela.find((x) => x.id === 'c-banco');
        assert.equal(c.tipoUso, 'BOLETO_BANCARIO');
        assert.equal(c.nomeBanco, 'Sicoob');
    });
});

test('PUT: nome reservado só barra se o nome NOVO tem a palavra e a conta ANTIGA não tinha', async () => {
    await comApp(async (srv) => {
        // Sicoob → "Caixinha 2": barra
        const r = await srv.request('PUT', '/api/contas-financeiras/c-banco', { headers: ADMIN, body: { nomeBanco: 'Caixinha 2' } });
        assert.equal(r.status, 400);
        assert.equal(r.body.codigo, 'NOME_RESERVADO');
    });
});

test('PUT: Caixinha e Conta Azul são PROTEGIDAS — não inativam e não perdem a palavra; observação e ajuste do nome com a palavra passam', async () => {
    await comApp(async (srv, tabela) => {
        const msg = /Caixa, recebimentos em dinheiro e Conta Azul/;
        for (const [id, semPalavra] of [['c-caixa', 'Cofre da loja'], ['c-ca', 'Banco antigo']]) {
            let r = await srv.request('PUT', `/api/contas-financeiras/${id}`, { headers: ADMIN, body: { ativo: false } });
            assert.equal(r.status, 400, id);
            assert.equal(r.body.codigo, 'CONTA_PROTEGIDA');
            assert.match(r.body.error, msg);
            r = await srv.request('PUT', `/api/contas-financeiras/${id}`, { headers: ADMIN, body: { nomeBanco: semPalavra } });
            assert.equal(r.status, 400, id);
            assert.equal(r.body.codigo, 'CONTA_PROTEGIDA');
            // nome + ativo juntos: nada é gravado
            r = await srv.request('PUT', `/api/contas-financeiras/${id}`, { headers: ADMIN, body: { nomeBanco: semPalavra, ativo: false, obs: 'x' } });
            assert.equal(r.status, 400);
            assert.equal(tabela.find((c) => c.id === id).ativo, true);
            assert.equal(tabela.find((c) => c.id === id).obs, null);
        }
        assert.equal(tabela.find((c) => c.id === 'c-caixa').nomeBanco, 'Caixinha');
        assert.equal(tabela.find((c) => c.id === 'c-ca').nomeBanco, 'Conta Azul');
        // o que pode: manter a palavra no nome, observação, reativar (ativo:true)
        let r = await srv.request('PUT', '/api/contas-financeiras/c-caixa', { headers: ADMIN, body: { nomeBanco: 'Caixinha da loja', obs: 'dinheiro vivo', ativo: true } });
        assert.equal(r.status, 200, r.texto);
        assert.equal(r.body.nomeBanco, 'Caixinha da loja');
        r = await srv.request('PUT', '/api/contas-financeiras/c-ca', { headers: ADMIN, body: { nomeBanco: 'CONTA   AZUL (consulta)' } });
        assert.equal(r.status, 200, r.texto);
        // depois de renomeada continua protegida
        r = await srv.request('PUT', '/api/contas-financeiras/c-caixa', { headers: ADMIN, body: { ativo: false } });
        assert.equal(r.status, 400);
        // conta comum continua podendo inativar
        r = await srv.request('PUT', '/api/contas-financeiras/c-banco', { headers: ADMIN, body: { ativo: false } });
        assert.equal(r.status, 200);
    });
});

test('PUT: conta protegida exige a palavra LITERAL (o ILIKE não ignora acento): "Caixínha" e "Conta Azúl" → 400; "Caixinha da Loja" e "CAIXINHA" passam', async () => {
    await comApp(async (srv, tabela) => {
        for (const [id, ruim, original] of [['c-caixa', 'Caixínha', 'Caixinha'], ['c-ca', 'Conta Azúl', 'Conta Azul'], ['c-ca', 'CONTA   AZÚL (consulta)', 'Conta Azul']]) {
            const r = await srv.request('PUT', `/api/contas-financeiras/${id}`, { headers: ADMIN, body: { nomeBanco: ruim } });
            assert.equal(r.status, 400, `${ruim}: ${r.texto}`);
            assert.equal(r.body.codigo, 'CONTA_PROTEGIDA');
            assert.equal(tabela.find((c) => c.id === id).nomeBanco, original);
        }
        let r = await srv.request('PUT', '/api/contas-financeiras/c-caixa', { headers: ADMIN, body: { nomeBanco: 'Caixinha da Loja' } });
        assert.equal(r.status, 200, r.texto);
        r = await srv.request('PUT', '/api/contas-financeiras/c-caixa', { headers: ADMIN, body: { nomeBanco: 'CAIXINHA' } });
        assert.equal(r.status, 200, r.texto);
        assert.equal(tabela.find((c) => c.id === 'c-caixa').nomeBanco, 'CAIXINHA');
    });
});

test('PUT: tipos inválidos em nomeBanco/obs → 400 (objeto, array, número); obs null limpa', async () => {
    await comApp(async (srv, tabela) => {
        for (const [body, codigo] of [
            [{ nomeBanco: { a: 1 } }, 'NOME_INVALIDO'], [{ nomeBanco: ['x'] }, 'NOME_INVALIDO'], [{ nomeBanco: 7 }, 'NOME_INVALIDO'],
            [{ nomeBanco: null }, 'NOME_OBRIGATORIO'],
            [{ obs: { a: 1 } }, 'OBS_INVALIDA'], [{ obs: ['x'] }, 'OBS_INVALIDA'], [{ obs: 3 }, 'OBS_INVALIDA']
        ]) {
            const r = await srv.request('PUT', '/api/contas-financeiras/c-banco', { headers: ADMIN, body });
            assert.equal(r.status, 400, JSON.stringify(body));
            assert.equal(r.body.codigo, codigo, JSON.stringify(body));
        }
        assert.equal(tabela.find((c) => c.id === 'c-banco').nomeBanco, 'Sicoob');
        await srv.request('PUT', '/api/contas-financeiras/c-banco', { headers: ADMIN, body: { obs: 'a' } });
        const r = await srv.request('PUT', '/api/contas-financeiras/c-banco', { headers: ADMIN, body: { obs: null } });
        assert.equal(r.status, 200);
        assert.equal(r.body.obs, null);
    });
});

test('POST: tipo DINHEIRO não é criável; a 2ª CONTA_SOCIO (mesmo inativa) → 409 CONTA_SOCIO_JA_EXISTE', async () => {
    await comApp(async (srv, tabela) => {
        let r = await srv.request('POST', '/api/contas-financeiras', { headers: ADMIN, body: { nomeBanco: 'Cofre', tipoUso: 'DINHEIRO' } });
        assert.equal(r.status, 400);
        assert.equal(r.body.codigo, 'TIPO_DINHEIRO_NAO_CRIAVEL');
        assert.match(r.body.error, /^Já existe a conta de dinheiro \(Caixinha\)/);
        const { TIPOS_USO, TIPOS_USO_CRIAVEIS } = require(R('services/contaFinanceiraCadastroService.js'));
        assert.ok(TIPOS_USO.includes('DINHEIRO') && !TIPOS_USO_CRIAVEIS.includes('DINHEIRO'));
        r = await srv.request('POST', '/api/contas-financeiras', { headers: ADMIN, body: { nomeBanco: 'Banco Clarkson', tipoUso: 'CONTA_SOCIO', ativo: false } });
        assert.equal(r.status, 201);
        r = await srv.request('POST', '/api/contas-financeiras', { headers: ADMIN, body: { nomeBanco: 'Outra do sócio', tipoUso: 'CONTA_SOCIO' } });
        assert.equal(r.status, 409);
        assert.equal(r.body.codigo, 'CONTA_SOCIO_JA_EXISTE');
        assert.equal(tabela.filter((c) => c.tipoUso === 'CONTA_SOCIO').length, 1);
    });
});

test('5 POSTs paralelos com o mesmo nome (fake com fila): 1 criado, 4 × 409', async () => {
    await comApp(async (srv, tabela) => {
        const rs = await Promise.all(Array.from({ length: 5 }, () => srv.request('POST', '/api/contas-financeiras', { headers: ADMIN, body: { nomeBanco: 'Corrida', tipoUso: 'OUTROS' } })));
        assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409, 409, 409, 409]);
        assert.equal(tabela.filter((c) => c.nomeBanco === 'Corrida').length, 1);
    });
});

test('não existe DELETE: /api/contas-financeiras/:id responde 404', async () => {
    await comApp(async (srv, tabela) => {
        const r = await srv.request('DELETE', '/api/contas-financeiras/c-banco', { headers: ADMIN });
        assert.equal(r.status, 404);
        assert.equal(tabela.length, SEED.length);
    });
});

test('GET devolve as MESMAS chaves de sempre, ordenado por nome, para qualquer usuário logado', async () => {
    await comApp(async (srv) => {
        const r = await srv.request('GET', '/api/contas-financeiras', { headers: COMUM });
        assert.equal(r.status, 200);
        assert.deepEqual(r.body.map((c) => c.nomeBanco), ['Acredicoop', 'Caixinha', 'Conta Azul', 'Sicoob']);
        for (const c of r.body) assert.deepEqual(Object.keys(c).sort(), CHAVES_LINHA);
    });
});

test('observação vazia ou só espaços ("limpar" do front) é aceita e grava null — no POST e no PUT', async () => {
    await comApp(async (srv) => {
        for (const obs of ['', '   ']) {
            const p = await srv.request('POST', '/api/contas-financeiras', { headers: ADMIN, body: { nomeBanco: `Conta obs [${obs.length}]`, tipoUso: 'OUTROS', obs } });
            assert.equal(p.status, 201, p.texto);
            assert.equal(p.body.obs, null);
        }
        let r = await srv.request('PUT', '/api/contas-financeiras/c-banco', { headers: ADMIN, body: { obs: 'com texto' } });
        assert.equal(r.body.obs, 'com texto');
        for (const obs of ['', '   ']) {
            await srv.request('PUT', '/api/contas-financeiras/c-banco', { headers: ADMIN, body: { obs: 'com texto' } });
            r = await srv.request('PUT', '/api/contas-financeiras/c-banco', { headers: ADMIN, body: { obs } });
            assert.equal(r.status, 200);
            assert.equal(r.body.obs, null);
        }
    });
});

test('descreverSaldo: valor com sinal, direção por extenso e valor absoluto em reais', () => {
    const { descreverSaldo } = require('../services/contaSocioRelatorioService');
    const a = descreverSaldo(-1234.5);
    assert.equal(a.situacao, 'A_FAVOR_DO_SOCIO');
    assert.match(a.descricao, /^A empresa deve R\$ 1\.234,50 ao sócio/);
    const b = descreverSaldo(927.75);
    assert.equal(b.situacao, 'A_FAVOR_DA_EMPRESA');
    assert.match(b.descricao, /R\$ 927,75/);
    assert.ok(!/-/.test(b.descricao.split(':')[0]));
    for (const z of [0, 0.004, -0.009]) assert.equal(descreverSaldo(z).situacao, 'ZERADO');
});
