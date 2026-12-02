// Luke no RH: leitura LIBERADA, escrita PEDE (fila de Solicitações); senha/link/foto/arquivos de saúde/convite por WhatsApp
// continuam BLOQUEADOS fixos. E o que o agente LÊ nunca traz credencial (pontoToken, senhaHash, código do candidato) —
// a leitura do currículo pelo agente não grava acesso nem muda a situação do candidato.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const { catalogoReal } = require('./helpers/agenteMatrizApp');

const RAIZ = path.join(__dirname, '..');
const DATABASE_MODULE = path.join(RAIZ, 'config/database.js');
const padrao = require('../config/agentePoliticaPadrao');
const modulos = require('../config/agenteModulos');
const classificacaoReal = require('../config/agenteClassificacao');

// ───────────────────────── política: LIBERADO / PEDE / BLOQUEADO por rota do RH ─────────────────────────
function politica() {
    const restaurar = stubModule(DATABASE_MODULE, makeMockPrisma({}));
    limparCacheContendo('services/agentePoliticaService.js');
    const m = require('../services/agentePoliticaService');
    restaurar();
    return m;
}
const rh = () => catalogoReal().filter((e) => e.exemplo.startsWith('/api/rh/'));
const porChave = (k) => { const e = catalogoReal().find((x) => x.chave === k); assert.ok(e, `rota inexistente no catálogo: ${k}`); return e; };
const FIXAS = ['PUT /api/rh/funcionarios/:p/senha', 'POST /api/rh/funcionarios/:p/gerar-link', 'POST /api/rh/funcionarios/:p/foto', 'POST /api/rh/funcionarios/:p/documentos',
    'DELETE /api/rh/funcionarios/:p/documentos/:p', 'DELETE /api/rh/funcionarios/:p/exames/:p',
    'DELETE /api/rh/funcionarios/:p/atestados/:p', 'GET /api/rh/curriculos/:p/whatsapp'];
// 02/12/2026: SAÍRAM do bloqueio fixo (viram PEDE, com arquivo em multipart): só o POST SEM id de exames e atestados
const ANEXOS = ['POST /api/rh/funcionarios/:p/exames', 'POST /api/rh/funcionarios/:p/atestados'];
const mapas = (celulas, ativa = true) => ({ funcao: new Map(), familia: new Map(), modulo: new Map(Object.entries(celulas)), matrizAtiva: ativa });
const SEED_RH = { 'rh_funcionarios.ver': 'LIBERADO', 'rh_funcionarios.criar': 'PEDE', 'rh_funcionarios.editar': 'PEDE', 'rh_funcionarios.excluir': 'PEDE',
    'rh_curriculos.ver': 'LIBERADO', 'rh_curriculos.editar': 'PEDE', 'rh_curriculos.excluir': 'PEDE' };

test('RH sem matriz (política antiga): GET liberado, escrita PEDE, bloqueios fixos (senha, link, foto, arquivos, WhatsApp) BLOQUEADOS', () => {
    const { resolverEntrada } = politica();
    for (const e of rh()) {
        const r = resolverEntrada(e, null);
        if (FIXAS.includes(e.chave)) { assert.equal(r.nivel, 'BLOQUEADO', e.chave); assert.equal(r.fixo, true, e.chave); continue; }
        assert.equal(r.nivel, e.metodo === 'GET' ? 'LIBERADO' : 'PEDE', `${e.chave} => ${JSON.stringify(r)}`);
    }
});

test('RH com a matriz seed (ver SIM, resto PEDE): leitura LIBERADA, escrita PEDE; com `editar`/`excluir` em SIM continua PEDE (semprePede); NÃO bloqueia', () => {
    const { resolverEntrada } = politica();
    for (const e of rh()) {
        if (FIXAS.includes(e.chave)) continue;
        const r = resolverEntrada(e, mapas(SEED_RH));
        assert.equal(r.nivel, e.metodo === 'GET' ? 'LIBERADO' : 'PEDE', `${e.chave} => ${JSON.stringify(r)}`);
    }
    const tudoSim = mapas(Object.fromEntries(Object.keys(SEED_RH).map((k) => [k, 'LIBERADO'])));
    for (const k of ['PUT /api/rh/funcionarios/:p', 'PUT /api/rh/funcionarios/:p/folha', 'POST /api/rh/ponto/registros', 'POST /api/rh/ponto/importar', 'PUT /api/rh/ponto/registros/:p',
        'DELETE /api/rh/ponto/registros/:p', 'PUT /api/rh/curriculos/:p', 'DELETE /api/rh/curriculos/:p', 'POST /api/rh/funcionarios']) {
        const r = resolverEntrada(porChave(k), tudoSim);
        assert.equal(r.nivel, 'PEDE', `${k} em SIM deve continuar pedindo`);
        assert.ok(r.motivoGuarda, `${k}: sem motivo da guarda`);
    }
    // célula `excluir` em NÃO nega; `ver` NÃO fecha a leitura
    assert.equal(resolverEntrada(porChave('DELETE /api/rh/curriculos/:p'), mapas({ ...SEED_RH, 'rh_curriculos.excluir': 'BLOQUEADO' })).nivel, 'BLOQUEADO');
    assert.equal(resolverEntrada(porChave('GET /api/rh/funcionarios'), mapas({ ...SEED_RH, 'rh_funcionarios.ver': 'BLOQUEADO' })).nivel, 'BLOQUEADO');
    // módulo novo SEM células (matriz já ativa antes do deploy): nega por padrão até o seed rodar
    assert.equal(resolverEntrada(porChave('GET /api/rh/funcionarios'), mapas({})).nivel, 'BLOQUEADO');
});

test('RH: bloqueios fixos valem mesmo com TODAS as células em SIM e override FUNCAO LIBERADO (nem pedindo)', () => {
    const { resolverEntrada } = politica();
    const ov = mapas(Object.fromEntries(Object.keys(SEED_RH).map((k) => [k, 'LIBERADO'])));
    for (const k of FIXAS) ov.funcao.set(k, 'LIBERADO');
    for (const k of FIXAS) {
        const r = resolverEntrada(porChave(k), ov);
        assert.equal(r.nivel, 'BLOQUEADO', k); assert.equal(r.fixo, true, k);
    }
});

test('o que NÃO é do RH interno continua fora de escopo: /api/ponto-publico, /api/curriculos, /api/funcionarios, /api/comissoes...', () => {
    const { resolverEntrada } = politica();
    for (const u of ['/api/ponto-publico/x/estado', '/api/curriculos', '/api/funcionarios', '/api/comissoes', '/api/gps-clientes/x', '/api/ia-uso', '/api/visitors', '/api/diarios', '/api/impressao/x',
        '/api/copiloto/x', '/api/cobrancas-rota', '/api/chat-luke']) {
        for (const m of ['GET', 'POST']) {
            const r = resolverEntrada({ chave: `${m} ${u}`, metodo: m, exemplo: u, familia: `/${u.split('/')[1]}/${u.split('/')[2]}`, complexa: false }, mapas({}));
            assert.equal(r.nivel, 'BLOQUEADO', `${m} ${u}`); assert.equal(r.fixo, true, `${m} ${u}`);
        }
    }
});

test('módulos de RH: permissões-base batem com o check real das rotas (routes/rh.js)', () => {
    const f = modulos.moduloPorChave('rh_funcionarios'); const c = modulos.moduloPorChave('rh_curriculos');
    assert.deepEqual(f.permissoesBase.map((p) => p.chave).sort(), ['Pode_Editar_Ponto', 'Pode_Ver_Ponto']);
    assert.deepEqual(c.permissoesBase.map((p) => p.chave).sort(), ['Pode_Editar_RH', 'Pode_Excluir_RH', 'Pode_Ver_RH']);
    assert.deepEqual(c.permissoesBase.find((p) => p.chave === 'Pode_Excluir_RH').acoes, ['excluir']);
    const fonte = require('fs').readFileSync(path.join(RAIZ, 'routes/rh.js'), 'utf8');
    for (const p of [...f.permissoesBase, ...c.permissoesBase]) assert.ok(fonte.includes(p.chave), `${p.chave} não é usada em routes/rh.js`);
});

// ───────────────────────── controllers: agente lê sem credencial e sem efeito colateral ─────────────────────────
function res() {
    const r = { statusCode: 200, body: undefined };
    r.status = (c) => { r.statusCode = c; return r; };
    r.json = (b) => { r.body = b; return r; };
    return r;
}

function carregarFuncionario(prismaModelos) {
    const restaurar = stubModule(DATABASE_MODULE, makeMockPrisma(prismaModelos));
    limparCacheContendo('controllers/funcionarioController.js', 'services/pontoService.js', 'services/pontoAcertoService.js', 'services/setoresService.js');
    const c = require('../controllers/funcionarioController');
    restaurar();
    return c;
}

const FUNC = { id: 'f1', nome: 'Maria da Silva', cargo: 'Auxiliar', foto: null, setor: null, senhaNumerica: false, ativo: true, dataDemissao: null, motivoDesligamento: null,
    pontoToken: 'tok-secreto-do-link', senhaHash: '$2a$10$hashhashhash', registraPontoEm: 'APP', exames: [] };

test('GET /rh/funcionarios: agente NÃO recebe pontoToken; humano continua recebendo', async () => {
    const ctrl = carregarFuncionario({ funcionario: { findMany: async () => [FUNC] }, pontoRegistro: { findMany: async () => [] } });
    const ag = res();
    await ctrl.listar({ query: {}, user: { id: 'luke', agente: true, permissoes: {} } }, ag);
    assert.equal(ag.statusCode, 200);
    assert.equal(ag.body.length, 1); assert.equal(ag.body[0].nome, 'Maria da Silva');
    assert.ok(!('pontoToken' in ag.body[0]), 'agente não pode receber o pontoToken');
    assert.ok(!JSON.stringify(ag.body).includes('tok-secreto-do-link'));
    const hu = res();
    await ctrl.listar({ query: {}, user: { id: 'adm', permissoes: { admin: true } } }, hu);
    assert.equal(hu.body[0].pontoToken, 'tok-secreto-do-link');
});

test('GET /rh/funcionarios/:id: agente sem pontoToken/senhaHash e VÊ a saúde (cid, observações); humano continua recebendo o token', async () => {
    const completo = { ...FUNC, atestados: [{ id: 'a1', dias: 2, cid: 'J11', observacao: 'gripe forte' }], exames: [{ id: 'e1', tipo: 'ASO', resultado: 'Apto', observacao: 'ok' }], jornadas: [], documentos: [], avaliacoes: [] };
    const ctrl = carregarFuncionario({ funcionario: { findUnique: async () => ({ ...completo }) }, pontoRegistro: { findMany: async () => [] } });
    const ag = res();
    await ctrl.detalhe({ params: { id: 'f1' }, user: { id: 'luke', agente: true } }, ag);
    assert.equal(ag.statusCode, 200);
    assert.ok(!('pontoToken' in ag.body)); assert.ok(!('senhaHash' in ag.body));
    assert.ok(!JSON.stringify(ag.body).includes('tok-secreto-do-link') && !JSON.stringify(ag.body).includes('hashhash'));
    assert.equal(ag.body.temSenha, true);
    assert.equal(ag.body.atestados[0].cid, 'J11', 'saúde NÃO é mascarada');
    assert.equal(ag.body.atestados[0].observacao, 'gripe forte');
    assert.equal(ag.body.exames[0].resultado, 'Apto');
    const hu = res();
    await ctrl.detalhe({ params: { id: 'f1' }, user: { id: 'adm', permissoes: { admin: true } } }, hu);
    assert.equal(hu.body.pontoToken, 'tok-secreto-do-link'); assert.ok(!('senhaHash' in hu.body), 'o hash nunca sai (nem para humano)');
});

test('PUT/POST de funcionário executado pela fila (contexto de agente): a resposta não leva pontoToken nem senhaHash', async () => {
    const ctrl = carregarFuncionario({ funcionario: { update: async () => ({ ...FUNC }), create: async () => ({ ...FUNC }), findUnique: async () => null } });
    const a = res();
    await ctrl.atualizar({ params: { id: 'f1' }, body: { cargo: 'Gerente' }, user: { id: 'luke', agente: true } }, a);
    assert.ok(!('pontoToken' in a.body) && !('senhaHash' in a.body));
    const c = res();
    await ctrl.criar({ body: { nome: 'Maria' }, user: { id: 'luke', agente: true } }, c);
    assert.equal(c.statusCode, 201); assert.ok(!('pontoToken' in c.body) && !('senhaHash' in c.body));
    const h = res();
    await ctrl.atualizar({ params: { id: 'f1' }, body: { cargo: 'Gerente' }, user: { id: 'adm', permissoes: { admin: true } } }, h);
    assert.equal(h.body.pontoToken, 'tok-secreto-do-link', 'humano: comportamento de sempre');
});

function carregarCurriculo(modelos) {
    const restaurar = stubModule(DATABASE_MODULE, makeMockPrisma(modelos));
    limparCacheContendo('controllers/curriculoController.js');
    const c = require('../controllers/curriculoController');
    restaurar();
    return c;
}
const CURR = { id: 7, nome: 'João Pereira', whatsapp: '47999990000', cpf: '12345678901', status: 'Novo', observacao: null,
    acessoCodigo: '482913', acessoCodigoExp: new Date(Date.now() + 60000), acessoTentativas: 2, acessos: [], historico: [] };

test('GET /rh/curriculos/:id como AGENTE: leitura pura (não grava acesso, não muda Novo→Em Análise) e sem acessoCodigo*', async () => {
    const gravou = [];
    const ctrl = carregarCurriculo({
        curriculo: { findUnique: async () => ({ ...CURR }), update: async (a) => { gravou.push(['curriculo.update', a]); return {}; } },
        curriculoAcesso: { create: async (a) => { gravou.push(['curriculoAcesso.create', a]); return {}; } },
    });
    const ag = res();
    await ctrl.detalhe({ params: { id: '7' }, user: { id: 'luke', agente: true } }, ag);
    assert.equal(ag.statusCode, 200);
    assert.equal(ag.body.nome, 'João Pereira'); assert.equal(ag.body.status, 'Novo', 'a situação do candidato não muda quando o agente lê');
    for (const k of ['acessoCodigo', 'acessoCodigoExp', 'acessoTentativas']) assert.ok(!(k in ag.body), `${k} não pode ir ao agente`);
    assert.ok(!JSON.stringify(ag.body).includes('482913'));
    assert.deepEqual(gravou, [], 'o agente não pode gravar nada ao ler');
});

test('GET /rh/curriculos/:id como HUMANO: comportamento de sempre (registra acesso e passa para Em Análise)', async () => {
    const gravou = [];
    const ctrl = carregarCurriculo({
        curriculo: { findUnique: async () => ({ ...CURR }), update: async (a) => { gravou.push(['curriculo.update', a.data]); return {}; } },
        curriculoAcesso: { create: async (a) => { gravou.push(['curriculoAcesso.create', a.data]); return {}; } },
    });
    const hu = res();
    await ctrl.detalhe({ params: { id: '7' }, user: { id: 'u1', permissoes: { Pode_Ver_RH: true } } }, hu);
    assert.equal(hu.body.status, 'Em Análise');
    assert.deepEqual(gravou, [['curriculoAcesso.create', { curriculoId: 7, vendedorId: 'u1' }], ['curriculo.update', { status: 'Em Análise' }]]);
});

// ───────────────────────── 02/12/2026: exame e atestado com ARQUIVO saíram do bloqueio fixo (viram PEDE) ─────────────────────────
test('ANEXOS: POST exames/atestados (sem id) são PEDE — sem matriz, com a matriz seed, com tudo em SIM e com override FUNCAO LIBERADO (semprePede); nunca bloqueio fixo', () => {
    const { resolverEntrada } = politica();
    for (const k of ANEXOS) {
        const e = porChave(k);
        assert.equal(padrao.ehBloqueioFixo('POST', e.exemplo), false, k);
        assert.equal(resolverEntrada(e, null).nivel, 'PEDE', `${k} sem matriz`);
        assert.equal(resolverEntrada(e, mapas(SEED_RH)).nivel, 'PEDE', `${k} matriz seed`);
        const tudoSim = mapas(Object.fromEntries(Object.keys(SEED_RH).map((c) => [c, 'LIBERADO'])));
        const r = resolverEntrada(e, tudoSim);
        assert.equal(r.nivel, 'PEDE', `${k} em SIM deve continuar pedindo`); assert.ok(r.motivoGuarda, `${k}: sem motivo da guarda`);
        tudoSim.funcao.set(k, 'LIBERADO');
        assert.equal(resolverEntrada(e, tudoSim).nivel, 'PEDE', `${k}: override LIBERADO (linha torta/antiga) não pode liberar o envio de arquivo de saúde`);
        // célula `criar` em NÃO continua negando
        assert.equal(resolverEntrada(e, mapas({ ...SEED_RH, 'rh_funcionarios.criar': 'BLOQUEADO' })).nivel, 'BLOQUEADO', `${k} com criar em NÃO`);
        assert.ok(classificacaoReal.CLASSIFICACAO[k].semprePede, `${k} deveria sempre pedir`); assert.equal(classificacaoReal.CLASSIFICACAO[k].acao, 'criar');
    }
});

test('ANEXOS: o que NÃO mudou segue fixo — DELETE exame/atestado, qualquer método com id, documentos (POST/DELETE), foto, senha, gerar-link, WhatsApp do currículo', () => {
    for (const [m, u] of [
        ['DELETE', '/api/rh/funcionarios/abc/exames/x1'], ['DELETE', '/api/rh/funcionarios/abc/atestados/x1'], ['DELETE', '/api/rh/funcionarios/:p/exames/:p'],
        ['POST', '/api/rh/funcionarios/abc/exames/x1'], ['PUT', '/api/rh/funcionarios/abc/atestados/x1'], ['PATCH', '/api/rh/funcionarios/abc/exames/x1'],
        ['DELETE', '/api/rh/funcionarios/abc/exames'], ['PUT', '/api/rh/funcionarios/abc/atestados'], ['PATCH', '/api/rh/funcionarios/abc/exames/'],
        ['POST', '/api/rh/funcionarios/abc/documentos'], ['DELETE', '/api/rh/funcionarios/abc/documentos/d1'], ['POST', '/api/rh/funcionarios/abc/documentos/d1'],
        ['POST', '/api/rh/funcionarios/abc/foto'], ['PUT', '/api/rh/funcionarios/abc/foto'], ['PUT', '/api/rh/funcionarios/abc/senha'], ['POST', '/api/rh/funcionarios/abc/gerar-link'],
        ['GET', '/api/rh/curriculos/12/whatsapp'],
    ]) assert.equal(padrao.ehBloqueioFixo(m, u), true, `${m} ${u} voltou a poder passar`);
    for (const [m, u] of [['POST', '/api/rh/funcionarios/abc/exames'], ['POST', '/api/rh/funcionarios/abc/exames/'], ['POST', '/api/rh/funcionarios/abc/atestados'], ['post', '/api/rh/funcionarios/:p/atestados']]) {
        assert.equal(padrao.ehBloqueioFixo(m, u), false, `${m} ${u}`);
    }
    // o BLOQUEIO_RH continua pegando exatamente o esperado no catálogo real (sem as duas rotas de anexo)
    const fixas = rh().filter((e) => padrao.BLOQUEIO_RH.some((re) => re.test(`${e.metodo} ${e.exemplo}`))).map((e) => e.chave).sort();
    assert.deepEqual(fixas, [...FIXAS].sort());
    for (const k of ANEXOS) assert.ok(!fixas.includes(k), k);
});
