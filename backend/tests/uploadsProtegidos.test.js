// Trava de /uploads (passo 2): quem abre documento de funcionário e foto de currículo, e o que nunca abre.
// Sem banco real: Prisma mockado. O express.static aponta para uma pasta temporária com arquivos de mentira.
// Permissão: a MESMA das rotas do RH (documentos = Ver/Editar Ponto; foto de currículo = Ver/Editar RH; admin os dois).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-jwt-0123456789abcdef';

const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');

const DATABASE_MODULE = path.join(__dirname, '../config/database.js');
const MIDDLEWARE = path.join(__dirname, '../middlewares/uploadsProtegidos.js');
const CPF = '11111111111';

const pessoa = (permissoes, extra = {}) => ({ ativo: true, agente: false, permissoes, ...extra });
const TODAS = { Pode_Ver_RH: true, Pode_Editar_RH: true, Pode_Ver_Ponto: true, Pode_Editar_Ponto: true };

const USUARIOS = {
    // equipe SEM a permissão
    comum: pessoa({ pedidos: { view: true } }),
    semPerm: pessoa(null),
    desligadas: pessoa({ Pode_Ver_Ponto: false, Pode_Ver_RH: false }),
    excluirRH: pessoa({ Pode_Excluir_RH: true }), // sozinha não abre a tela de Currículos (checkRH não a aceita)
    // Ponto
    verPonto: pessoa({ Pode_Ver_Ponto: true }),
    editPonto: pessoa({ Pode_Editar_Ponto: true }),
    pontoTexto: pessoa(JSON.stringify({ Pode_Ver_Ponto: true })),
    // RH (currículos)
    verRH: pessoa({ Pode_Ver_RH: true }),
    editRH: pessoa({ Pode_Editar_RH: true }),
    rhTexto: pessoa(JSON.stringify({ Pode_Ver_RH: true })),
    // admin
    admin: pessoa({ admin: true }),
    adminComChave: pessoa({ admin: true, Usuario_Externo: true }),
    // negados MESMO com as permissões: a negativa vem da situação da pessoa, não da falta de permissão
    externo: pessoa({ ...TODAS, Usuario_Externo: true, Pode_Acessar_Contabilidade: true }),
    externoTexto: pessoa(JSON.stringify({ ...TODAS, Usuario_Externo: true })),
    inativo: pessoa({ ...TODAS, admin: true }, { ativo: false }),
    agente: pessoa({ ...TODAS, admin: true }, { agente: true }),
    quebrado: pessoa('{nao-e-json'),
};

// Todas as combinações das chaves envolvidas: usadas para comparar a trava com as rotas do RH.
const CHAVES = ['admin', 'Pode_Ver_RH', 'Pode_Editar_RH', 'Pode_Excluir_RH', 'Pode_Ver_Ponto', 'Pode_Editar_Ponto'];
const COMBINACOES = Array.from({ length: 2 ** CHAVES.length }, (_, n) => (
    Object.fromEntries(CHAVES.filter((_c, i) => n & (1 << i)).map((c) => [c, true]))
));
COMBINACOES.forEach((permissoes, n) => { USUARIOS[`combo${n}`] = pessoa(permissoes); });

const ARQUIVOS = [
    'funcionarios/f1/documento.pdf', 'funcionarios/f1/foto-1.jpg', 'funcionarios/f1/sub/foto-2.jpg',
    'curriculos/minha.jpg', 'curriculos/alheia.jpg',
    'xml-nfe/nota.xml', 'backfill-cidades/s.json', 'produtos/p1/img.jpg',
    'certificado/c.pfx', 'notas-xml/n.xml', 'cache-fiscal/d.pdf', 'anexos/a.pdf', 'contas-pagar/c.pdf',
    'agente-solicitacoes/3f2b8a1c-9d4e-4b7a-8c11-5e6f7a8b9c0d.pdf', // quarentena dos anexos do agente (exame/atestado em análise)
    'correcao-referencias/notas/antes.json', // retratos "antes" da correção de compras (dado interno)
];

let raiz; let server; let porta; let rotasRH;

test.before(async () => {
    raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'trava-uploads-'));
    for (const a of ARQUIVOS) {
        fs.mkdirSync(path.dirname(path.join(raiz, a)), { recursive: true });
        fs.writeFileSync(path.join(raiz, a), `ARQUIVO:${a}`);
    }
    const prisma = makeMockPrisma({
        vendedor: { findUnique: async ({ where }) => USUARIOS[where.id] || null },
        curriculo: { findUnique: async ({ where }) => (where.cpf === CPF ? { foto: 'curriculos/minha.jpg' } : null) },
    });
    const restaurar = stubModule(DATABASE_MODULE, prisma);
    limparCacheContendo(MIDDLEWARE);
    const middleware = require(MIDDLEWARE);
    rotasRH = require('../routes/rh');
    restaurar();
    const app = express();
    app.use('/uploads', middleware);
    app.use('/uploads', express.static(raiz));
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    porta = server.address().port;
});

test.after(() => {
    if (server) { server.closeAllConnections?.(); server.close(); }
    if (raiz) fs.rmSync(raiz, { recursive: true, force: true });
});

// http.get manda o caminho CRU (o fetch normalizaria `//` e `..` antes de sair).
const pedir = (caminho, headers = {}) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: porta, path: caminho, headers }, (r) => {
        let corpo = '';
        r.on('data', (c) => { corpo += c; });
        r.on('end', () => resolve({ status: r.statusCode, corpo, headers: r.headers }));
    }).on('error', reject);
});

const assinar = (payload, opcoes = { expiresIn: '1h' }) => jwt.sign(payload, process.env.JWT_SECRET, opcoes);
const login = (id) => ({ authorization: `Bearer ${assinar({ id })}` });
const midia = (uid) => `?mt=${assinar({ tipo: 'midia', uid })}`;
const edicao = (cpf) => `?mt=${assinar({ tipo: 'curriculo_edit', cpf })}`;

const DOC = '/uploads/funcionarios/f1/documento.pdf';
const MINHA = '/uploads/curriculos/minha.jpg';
const ALHEIA = '/uploads/curriculos/alheia.jpg';

const abre = async (url, headers) => {
    const r = await pedir(url, headers);
    assert.equal(r.status, 200, `deveria abrir: ${url} -> ${r.status}`);
    assert.ok(r.corpo.startsWith('ARQUIVO:'));
    return r;
};
const nega = async (url, headers) => {
    const r = await pedir(url, headers);
    assert.notEqual(r.status, 200, `NÃO deveria abrir: ${url}`);
    assert.ok(!r.corpo.includes('ARQUIVO:'), `vazou conteúdo: ${url}`);
    return r;
};

test('sem login: documento de funcionário e foto de currículo dão 403', async () => {
    for (const url of [DOC, MINHA, ALHEIA]) {
        const r = await nega(url);
        assert.equal(r.status, 403);
        assert.match(r.corpo, /Acesso negado/);
    }
});

const negaPorMidiaELogin = async (url, quem) => {
    assert.equal((await nega(url + midia(quem))).status, 403, `${quem} mt ${url}`);
    assert.equal((await nega(url, login(quem))).status, 403, `${quem} bearer ${url}`);
};
const abrePorMidiaELogin = async (url, quem) => {
    for (const r of [await abre(url + midia(quem)), await abre(url, login(quem))]) {
        assert.equal(r.headers['cache-control'], 'private, max-age=3600');
    }
};

test('equipe sem permissão: 403 em documento e currículo, por mídia e por Bearer', async () => {
    for (const quem of ['comum', 'semPerm', 'desligadas', 'excluirRH']) {
        for (const url of [DOC, MINHA, ALHEIA]) await negaPorMidiaELogin(url, quem);
    }
});

test('com Ver ou Editar Ponto: abre documento e NÃO abre currículo', async () => {
    for (const quem of ['verPonto', 'editPonto', 'pontoTexto']) {
        await abrePorMidiaELogin(DOC, quem);
        await negaPorMidiaELogin(MINHA, quem);
        await negaPorMidiaELogin(ALHEIA, quem);
    }
});

test('com Ver ou Editar RH: abre currículo e NÃO abre documento', async () => {
    for (const quem of ['verRH', 'editRH', 'rhTexto']) {
        await abrePorMidiaELogin(MINHA, quem);
        await abrePorMidiaELogin(ALHEIA, quem);
        await negaPorMidiaELogin(DOC, quem);
    }
});

test('admin abre os dois (inclusive com o interruptor de externo ligado)', async () => {
    for (const quem of ['admin', 'adminComChave']) {
        await abrePorMidiaELogin(DOC, quem);
        await abrePorMidiaELogin(MINHA, quem);
    }
});

test('a trava decide igual às rotas do RH (checkPonto e checkRH) em todas as combinações', async () => {
    const guarda = (caminho) => {
        const camada = rotasRH.stack.find((c) => c.route && c.route.path === caminho && c.route.methods.get);
        assert.ok(camada, `rota GET ${caminho} sumiu de routes/rh.js`);
        return camada.route.stack[0].handle;
    };
    const rotaDeixa = (checagem, permissoes) => {
        let passou = false;
        checagem({ user: { permissoes } }, { status: () => ({ json: () => {} }) }, () => { passou = true; });
        return passou;
    };
    const casos = [[DOC, guarda('/funcionarios/:id')], [MINHA, guarda('/curriculos/:id')]];
    for (let n = 0; n < COMBINACOES.length; n += 1) {
        for (const [url, checagem] of casos) {
            const r = await pedir(url + midia(`combo${n}`));
            assert.equal(r.status === 200, rotaDeixa(checagem, COMBINACOES[n]),
                `${url} com ${JSON.stringify(COMBINACOES[n])}: arquivo respondeu ${r.status}, a rota decide diferente`);
        }
    }
});

test('externo, inativo, agente, inexistente e permissão ilegível: 403 por mídia e por Bearer', async () => {
    for (const quem of ['externo', 'externoTexto', 'inativo', 'agente', 'ninguem', 'quebrado']) {
        for (const url of [DOC, MINHA]) await negaPorMidiaELogin(url, quem);
    }
});

test('foto de rosto do funcionário segue pública (só funcionarios/<id>/foto-*)', async () => {
    await abre('/uploads/funcionarios/f1/foto-1.jpg');
    await abre('/uploads/funcionarios/f1/foto-1.jpg' + midia('externo'));
    await abre('/uploads/funcionarios/f1/foto-1.jpg' + midia('comum'));
    await nega('/uploads/funcionarios/f1/sub/foto-2.jpg');
});

test('candidato: abre só a própria foto', async () => {
    await abre(MINHA + edicao(CPF));
    await nega(ALHEIA + edicao(CPF));
    await nega(DOC + edicao(CPF));
    await nega(MINHA + edicao('22222222222'));
});

test('tokens que não valem: expirado, adulterado, tipo errado no lugar errado', async () => {
    // sempre com um admin: a negativa vem do token, não da falta de permissão
    await nega(`${DOC}?mt=${assinar({ tipo: 'midia', uid: 'admin' }, { expiresIn: -10 })}`);
    await nega(`${DOC}?mt=${jwt.sign({ tipo: 'midia', uid: 'admin' }, 'outro-segredo-qualquer-123456')}`);
    await nega(`${DOC}?mt=${assinar({ id: 'admin' })}`); // login comum na URL não vale
    await nega(DOC, { authorization: `Bearer ${assinar({ tipo: 'midia', uid: 'admin' })}` });
    await nega(MINHA, { authorization: `Bearer ${assinar({ tipo: 'curriculo_edit', cpf: CPF, id: 'admin' })}` });
    await nega(`${DOC}?mt=a&mt=b`);
});

test('pastas que nunca abrem por URL, nem com login — inclusive por caminho "torto"', async () => {
    const alvos = {
        'xml-nfe': 'nota.xml', 'backfill-cidades': 's.json', certificado: 'c.pfx', 'notas-xml': 'n.xml',
        'cache-fiscal': 'd.pdf', anexos: 'a.pdf', 'contas-pagar': 'c.pdf',
        'agente-solicitacoes': '3f2b8a1c-9d4e-4b7a-8c11-5e6f7a8b9c0d.pdf',
        'correcao-referencias': 'notas/antes.json',
    };
    for (const [pasta, arq] of Object.entries(alvos)) {
        const codificada = `%${pasta.charCodeAt(0).toString(16)}${pasta.slice(1)}`;
        for (const url of [`/uploads/${pasta}/${arq}`, `/uploads//${pasta}/${arq}`, `/uploads/${codificada}/${arq}`,
            `/uploads/./${pasta}/${arq}`, `/uploads/${pasta.toUpperCase()}/${arq}`, `/uploads/${pasta}%2F${arq}`]) {
            await nega(url);
            await nega(url + midia('adminComChave'));
            await nega(url, login('adminComChave'));
        }
    }
});

test('quarentena dos anexos do agente: 403 sempre — sem login, com admin, com Ponto, com agente (Bearer e ?mt=) — e documento definitivo segue 403 para o agente', async () => {
    const Q = '/uploads/agente-solicitacoes/3f2b8a1c-9d4e-4b7a-8c11-5e6f7a8b9c0d.pdf';
    await nega(Q);
    for (const quem of ['admin', 'adminComChave', 'verPonto', 'editPonto', 'verRH', 'agente', 'comum']) {
        await nega(Q + midia(quem)); await nega(Q, login(quem));
    }
    for (const url of ['/uploads//agente-solicitacoes/x.pdf', '/uploads/AGENTE-SOLICITACOES/x.pdf', '/uploads/agente%2Dsolicitacoes/x.pdf', '/uploads/./agente-solicitacoes/x.pdf', '/uploads/produtos/../agente-solicitacoes/x.pdf']) {
        await nega(url); await nega(url, login('admin'));
    }
    // o arquivo que a rota real grava (funcionarios/<id>/<arq>) continua fechado para o usuário-agente
    await nega('/uploads/funcionarios/f1/documento.pdf', login('agente'));
    await nega('/uploads/funcionarios/f1/documento.pdf' + midia('agente'));
});

test('truques de caminho não furam a trava dos documentos', async () => {
    for (const url of [
        '/uploads//funcionarios/f1/documento.pdf', '/uploads/%66uncionarios/f1/documento.pdf',
        '/uploads/FUNCIONARIOS/f1/documento.pdf', '/uploads/./funcionarios/f1/documento.pdf',
        '/uploads/funcionarios%2Ff1%2Fdocumento.pdf', '/uploads/produtos/../funcionarios/f1/documento.pdf',
        '/uploads/produtos/%2e%2e/funcionarios/f1/documento.pdf', '/uploads/funcionarios/f1/foto-1.jpg/../documento.pdf',
        '/uploads/funcionarios/f1/foto-x%2F..%2Fdocumento.pdf', '/uploads/funcionarios%5Cf1%5Cdocumento.pdf',
        '/UPLOADS/funcionarios/f1/documento.pdf', '/uploads//curriculos/minha.jpg', '/uploads/%63urriculos/minha.jpg',
    ]) await nega(url);
});

test('caminho torto não empresta a permissão de uma pasta para a outra', async () => {
    for (const url of ['/uploads/curriculos/../funcionarios/f1/documento.pdf', '/uploads/curriculos/%2e%2e/funcionarios/f1/documento.pdf']) {
        await nega(url + midia('verRH'));
    }
    for (const url of ['/uploads/funcionarios/../curriculos/minha.jpg', '/uploads/funcionarios/%2e%2e/curriculos/minha.jpg']) {
        await nega(url + midia('verPonto'));
    }
});

test('backend/index.js monta a trava ANTES do express.static de /uploads (app real)', () => {
    const pedidos = [
        { nome: 'documento sem login', caminho: DOC },
        { nome: 'currículo sem login', caminho: MINHA },
        { nome: 'documento sem permissão', caminho: DOC, uid: 'semNada' },
        { nome: 'documento com Ponto', caminho: DOC, uid: 'comPonto' },
        { nome: 'foto de rosto sem login', caminho: '/uploads/funcionarios/f1/foto-1.jpg' },
        { nome: 'produto sem login', caminho: '/uploads/produtos/p1/img.jpg' },
        { nome: 'quarentena do agente sem login', caminho: '/uploads/agente-solicitacoes/3f2b8a1c-9d4e-4b7a-8c11-5e6f7a8b9c0d.pdf' },
        { nome: 'quarentena do agente com Ponto', caminho: '/uploads/agente-solicitacoes/3f2b8a1c-9d4e-4b7a-8c11-5e6f7a8b9c0d.pdf', uid: 'comPonto' },
    ];
    const r = spawnSync(process.execPath, [path.join(__dirname, 'helpers/appRealUploads.js')], {
        env: {
            ...process.env, CAH_SEM_LISTEN: '1', DATABASE_URL: 'postgresql://x:x@127.0.0.1:1/x',
            RAIZ_UPLOADS_TESTE: raiz, PEDIDOS_TESTE: JSON.stringify(pedidos),
        },
        encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024,
    });
    const linha = String(r.stdout || '').split('\n').find((l) => l.startsWith('RESULTADO:'));
    assert.ok(linha, `o app real não respondeu (status ${r.status}): ${r.stderr}`);
    assert.deepEqual(JSON.parse(linha.slice('RESULTADO:'.length)), {
        'documento sem login': '403',
        'currículo sem login': '403',
        'documento sem permissão': '403',
        'documento com Ponto': '200 + arquivo',
        'foto de rosto sem login': '200 + arquivo', // prova que o estático está servindo a pasta do teste
        'produto sem login': '200 + arquivo',
        'quarentena do agente sem login': '403',
        'quarentena do agente com Ponto': '403',
    }, 'A trava não está valendo no app real. Confira em backend/index.js: a linha '
        + 'app.use(\'/uploads\', require(\'./middlewares/uploadsProtegidos\')) existe e vem ANTES do express.static? '
        + '(se existe e está na ordem, o problema é a regra de permissão da trava)');
});

test('o resto de /uploads continua público', async () => {
    await abre('/uploads/produtos/p1/img.jpg');
});
