// "Enviar nota por e-mail" — backend (services/notaEmailService.js + rotas /api/notas-fiscais/:id/email).
// Nunca toca banco real, Focus real nem SMTP real: Prisma falso + Focus falsa (tests/helpers/focusFalso.js) + SMTP falso
// (tests/helpers/smtpFalso.js, servidor local em porta aleatória). Só @example.com.
// Por padrão o SMTP da Hardt fica DESLIGADO nos testes (cai na Focus, o caminho antigo); os testes "SMTP:" ligam.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');

process.env.FOCUS_NFE_AMBIENTE = 'homologacao';
process.env.FOCUS_NFE_TOKEN_HOMOLOGACAO = 'token-falso';
process.env.FOCUS_FALSO_ATRASO_MS = '0';
process.env.NOTA_EMAIL_SMTP_TIMEOUT_MS = '700'; // timeout curto do SMTP só nos testes (em produção: 45 s)
process.env.FOCUS_FALSO_LOG = path.join(os.tmpdir(), `focus-falso-teste-${process.pid}.jsonl`);

const R = (rel) => path.join(__dirname, '..', rel);
const focusFalso = require('./helpers/focusFalso');
const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const { iniciarSmtpFalso, portaFechada } = require('./helpers/smtpFalso');

// ── banco falso (em memória) ─────────────────────────────────────────────────
const db = { notas: new Map(), logs: [], falharAuditCreate: false, falharAuditFind: false, cfgEmail: {}, falharXml: false, falharPdf: false, pdfBytes: 2000 };
const XML_FALSO = (numero) => `<?xml version="1.0"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe"><NFe><infNFe Id="NFe${'3'.repeat(44)}"><ide><serie>1</serie><nNF>${numero}</nNF></ide><total><ICMSTot><vNF>1234.50</vNF></ICMSTot></total></infNFe></NFe><protNFe><infProt><chNFe>${'3'.repeat(44)}</chNFe></infProt></protNFe></nfeProc>`;
const mock = makeMockPrisma({
    appConfig: { findUnique: async () => ({ value: db.cfgEmail }) },
    notaFiscalApp: {
        findUnique: async ({ where }) => db.notas.get(where.id) || null,
    },
    auditLog: {
        create: async ({ data }) => {
            if (db.falharAuditCreate) throw new Error('banco fora (teste)');
            const log = { id: `log${db.logs.length + 1}`, createdAt: new Date(), ...data };
            db.logs.push(log);
            return log;
        },
        findMany: async ({ where }) => {
            if (db.falharAuditFind) throw new Error('banco fora (teste)');
            return db.logs.filter((l) => l.acao === where.acao && l.entidade === where.entidade && l.entidadeId === where.entidadeId);
        },
    },
});
const restaurarDb = stubModule(R('config/database.js'), mock);
limparCacheContendo(R('services/notaEmailService.js'), R('services/emailService.js'));
// XML e PDF falsos (o gerador real de DANFE tem o seu próprio teste: tests/danfePdfService.test.js)
const restaurarXml = stubModule(R('services/xmlNfeService.js'), {
    obterXmlNotaApp: async (id) => {
        if (db.falharXml) throw new Error('XML ainda não disponível na Focus.');
        return XML_FALSO(db.notas.get(id)?.numero ?? 1);
    },
});
const restaurarPdf = stubModule(R('services/danfePdfService.js'), {
    gerarDanfePdf: async () => {
        if (db.falharPdf) throw new Error('falha ao gerar o PDF (teste)');
        return Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(db.pdfBytes, 65)]);
    },
});
const svc = require(R('services/notaEmailService'));
const emailService = require(R('services/emailService'));
restaurarDb();

const USUARIO = { id: 'u1', nome: 'Maria Teste' };
let seq = 0;
/** Cria uma nota autorizada de homologação com ref única (a trava é por nota+e-mails). */
function novaNota(o = {}) {
    seq += 1;
    const nota = {
        id: `nota${seq}`, ref: `nf-h-ped${seq}`, status: 'AUTORIZADO', numero: 100 + seq, serie: 1, pedidoId: `ped${seq}`,
        pedido: { cliente: { Email: 'cadastro@example.com' } }, ...o,
    };
    db.notas.set(nota.id, nota);
    return nota;
}
const chamadasEmail = () => focusFalso.chamadas.filter((c) => /\/email$/.test(c.caminho));
const rejeita = (fn, status, re) => assert.rejects(fn, (e) => {
    assert.equal(e.name, 'ErroNotaEmail');
    assert.equal(e.status, status);
    if (re) assert.match(e.message, re);
    return true;
});

// ── lerEmails ────────────────────────────────────────────────────────────────
test('lerEmails: vazio, só espaços e não-texto -> 400 "Digite pelo menos um e-mail"', () => {
    for (const v of ['', '   ', ' ;, ; ', undefined, null, 42, {}]) {
        assert.throws(() => svc.lerEmails(v), (e) => e.status === 400 && /pelo menos um e-mail/.test(e.message), `valor: ${JSON.stringify(v)}`);
    }
});

test('lerEmails: e-mail inválido -> 400 citando o e-mail', () => {
    for (const ruim of ['semarroba', 'a@b', '@x.com', 'a@@x.com', 'a b@x.com', 'a@x..com', 'a@x.c', '<a@x.com>', 'a@x.com:8080']) {
        assert.throws(() => svc.lerEmails(ruim), (e) => e.status === 400 && /E-mail inválido/.test(e.message), ruim);
    }
    assert.throws(() => svc.lerEmails('ok@example.com, quebrado'), (e) => e.status === 400 && /inválido: quebrado\./.test(e.message));
    const gigante = `${'a'.repeat(250)}@example.com`;
    assert.throws(() => svc.lerEmails(gigante), (e) => e.status === 400 && /\.\.\./.test(e.message), 'e-mail > 254 chars é cortado na mensagem');
});

test('lerEmails: 10 e-mails passam; 11 -> 400 "No máximo 10"', () => {
    const dez = Array.from({ length: 10 }, (_, i) => `p${i}@example.com`);
    assert.equal(svc.lerEmails(dez.join(',')).length, 10);
    assert.throws(() => svc.lerEmails([...dez, 'p10@example.com'].join(',')), (e) => e.status === 400 && /No máximo 10/.test(e.message));
});

test('lerEmails: repetidos (inclusive em maiúsculas) viram um só e 11 com repetido NÃO estoura', () => {
    assert.deepEqual(svc.lerEmails('A@Example.com, a@example.com; A@EXAMPLE.COM'), ['A@Example.com']);
    const dez = Array.from({ length: 10 }, (_, i) => `p${i}@example.com`);
    assert.equal(svc.lerEmails([...dez, 'P0@EXAMPLE.COM'].join(' ')).length, 10);
});

test('lerEmails: separadores vírgula, ponto e vírgula, espaço e quebra de linha', () => {
    assert.deepEqual(svc.lerEmails('a@example.com,b@example.com;c@example.com d@example.com\ne@example.com\r\nf@example.com'),
        ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com', 'e@example.com', 'f@example.com']);
    assert.deepEqual(svc.lerEmails('  ,a@example.com ;; '), ['a@example.com']);
});

// ── enviar: caminho feliz ────────────────────────────────────────────────────
test('enviar: 1 chamada à Focus, com a ref da nota e os e-mails certos; grava o registro de quem mandou', async () => {
    const nota = novaNota();
    const antes = chamadasEmail().length;
    const r = await svc.enviar(nota.id, 'Cliente@Example.com; contador@example.com', USUARIO);
    assert.deepEqual(r, { ok: true, emails: ['Cliente@Example.com', 'contador@example.com'], via: 'FOCUS' });
    const novas = chamadasEmail().slice(antes);
    assert.equal(novas.length, 1, 'exatamente uma chamada à Focus');
    assert.equal(novas[0].metodo, 'POST');
    assert.equal(novas[0].host, 'homologacao.focusnfe.com.br');
    assert.equal(novas[0].caminho, `/v2/nfe/${nota.ref}/email`);
    assert.deepEqual(novas[0].corpo, { emails: ['Cliente@Example.com', 'contador@example.com'] });
    const log = db.logs.find((l) => l.entidadeId === nota.pedidoId);
    assert.ok(log, 'registro gravado no audit_logs');
    assert.equal(log.acao, 'NFE_EMAIL');
    assert.equal(log.entidade, 'Pedido');
    assert.equal(log.usuarioId, 'u1');
    assert.equal(log.usuarioNome, 'Maria Teste');
    assert.deepEqual(JSON.parse(log.detalhes), { notaId: nota.id, numero: nota.numero, emails: ['Cliente@Example.com', 'contador@example.com'], via: 'FOCUS', motivoFallback: 'smtp_inativo' });
});

test('enviar: e-mail inválido/vazio recusa ANTES de chamar a Focus', async () => {
    const nota = novaNota();
    const antes = chamadasEmail().length;
    await rejeita(() => svc.enviar(nota.id, 'quebrado', USUARIO), 400, /inválido/);
    await rejeita(() => svc.enviar(nota.id, '', USUARIO), 400, /pelo menos um/);
    assert.equal(chamadasEmail().length, antes);
});

// ── enviar: trava de clique repetido ─────────────────────────────────────────
test('enviar: duplo envio SIMULTÂNEO = 1 chamada à Focus e o 2º recebe 409', async () => {
    const nota = novaNota();
    const antes = chamadasEmail().length;
    const [a, b] = await Promise.allSettled([
        svc.enviar(nota.id, 'duplo@example.com', USUARIO),
        svc.enviar(nota.id, 'DUPLO@example.com', USUARIO), // maiúsculas não furam a trava
    ]);
    assert.equal(a.status, 'fulfilled');
    assert.equal(b.status, 'rejected');
    assert.equal(b.reason.status, 409);
    assert.match(b.reason.message, /Espere 1 minuto/);
    assert.equal(chamadasEmail().length - antes, 1);
    assert.equal(db.logs.filter((l) => l.entidadeId === nota.pedidoId).length, 1, 'um registro só');
    // e depois do sucesso, o clique repetido segue travado
    await rejeita(() => svc.enviar(nota.id, 'duplo@example.com', USUARIO), 409);
});

test('enviar: outro destinatário (ou outra nota) para a mesma nota passa', async () => {
    const nota = novaNota();
    await svc.enviar(nota.id, 'um@example.com', USUARIO);
    const antes = chamadasEmail().length;
    await svc.enviar(nota.id, 'dois@example.com', USUARIO);
    const outra = novaNota();
    await svc.enviar(outra.id, 'um@example.com', USUARIO);
    assert.equal(chamadasEmail().length - antes, 2);
});

// ── enviar: erros da Focus ───────────────────────────────────────────────────
test('enviar: Focus respondeu com erro (500) -> 502 e LIBERA nova tentativa (chega de novo à Focus)', async () => {
    const nota = novaNota();
    const antes = chamadasEmail().length;
    await rejeita(() => svc.enviar(nota.id, 'erro@example.com', USUARIO), 502, /não aceitou o envio/);
    await rejeita(() => svc.enviar(nota.id, 'erro@example.com', USUARIO), 502, /não aceitou o envio/); // não é 409
    assert.equal(chamadasEmail().length - antes, 2, 'a 2ª tentativa foi permitida');
    assert.equal(db.logs.filter((l) => l.entidadeId === nota.pedidoId).length, 0, 'nada registrado quando falhou');
});

test('enviar: Focus respondeu 504 (gateway) MANTÉM a trava -> 502 "Não deu para confirmar" e a repetição dá 409 sem nova chamada', async () => {
    const nota = novaNota();
    await rejeita(() => svc.enviar(nota.id, 'gateway@example.com', USUARIO), 502, /Não deu para confirmar o envio/);
    const antes = chamadasEmail().length;
    await rejeita(() => svc.enviar(nota.id, 'gateway@example.com', USUARIO), 409, /Espere 1 minuto/);
    assert.equal(chamadasEmail().length, antes, 'não chamou a Focus de novo');
    assert.equal(db.logs.filter((l) => l.entidadeId === nota.pedidoId).length, 0, 'nada registrado');
});

test('enviar: pedido especial -> 400 "Pedido especial não tem nota fiscal." e NÃO chama a Focus', async () => {
    const nota = novaNota({ pedido: { especial: true, cliente: { Email: 'cadastro@example.com' } } });
    const antes = chamadasEmail().length;
    await rejeita(() => svc.enviar(nota.id, 'especial@example.com', USUARIO), 400, /^Pedido especial não tem nota fiscal\.$/);
    await rejeita(() => svc.dadosParaEnvio(nota.id), 400, /^Pedido especial não tem nota fiscal\.$/);
    assert.equal(chamadasEmail().length, antes);
    assert.equal(db.logs.filter((l) => l.entidadeId === nota.pedidoId).length, 0);
    // a recusa não prende a trava nem atrapalha pedido normal
    const normal = novaNota({ pedido: { especial: false, cliente: { Email: 'cadastro@example.com' } } });
    await svc.enviar(normal.id, 'especial@example.com', USUARIO);
});

test('enviar: Focus diz nfe_nao_autorizada -> 400 "nota autorizada" e libera nova tentativa', async () => {
    const nota = novaNota();
    await rejeita(() => svc.enviar(nota.id, 'naoautorizada@example.com', USUARIO), 400, /nota autorizada pela SEFAZ/);
    const antes = chamadasEmail().length;
    await rejeita(() => svc.enviar(nota.id, 'naoautorizada@example.com', USUARIO), 400);
    assert.equal(chamadasEmail().length - antes, 1);
});

test('enviar: 401 da Focus (HTML) vira 502 — NUNCA 401 (deslogaria o usuário)', async () => {
    const nota = novaNota();
    await assert.rejects(() => svc.enviar(nota.id, 'token@example.com', USUARIO), (e) => {
        assert.equal(e.status, 502);
        assert.notEqual(e.status, 401);
        assert.doesNotMatch(e.message, /Access denied|html|HTTP Basic/i, 'não vaza o HTML da Focus');
        return true;
    });
});

test('enviar: timeout MANTÉM a trava (o e-mail pode ter saído) -> 502 e a repetição dá 409 sem nova chamada', async () => {
    const nota = novaNota();
    await rejeita(() => svc.enviar(nota.id, 'demora@example.com', USUARIO), 502, /Não deu para confirmar o envio/);
    const antes = chamadasEmail().length;
    await rejeita(() => svc.enviar(nota.id, 'demora@example.com', USUARIO), 409, /Espere 1 minuto/);
    assert.equal(chamadasEmail().length, antes, 'não chamou a Focus de novo');
    assert.equal(db.logs.filter((l) => l.entidadeId === nota.pedidoId).length, 0);
});

test('enviar: token da Focus não configurado -> 502 e libera (nada saiu)', async () => {
    const nota = novaNota();
    const guardado = process.env.FOCUS_NFE_TOKEN_HOMOLOGACAO;
    delete process.env.FOCUS_NFE_TOKEN_HOMOLOGACAO;
    try {
        await rejeita(() => svc.enviar(nota.id, 'semtoken@example.com', USUARIO), 502, /não aceitou o envio/);
        process.env.FOCUS_NFE_TOKEN_HOMOLOGACAO = guardado;
        await svc.enviar(nota.id, 'semtoken@example.com', USUARIO); // liberada: passa
    } finally {
        process.env.FOCUS_NFE_TOKEN_HOMOLOGACAO = guardado;
    }
});

test('enviar: dentro de requisição de agente de IA -> 403 e não chama a Focus', async () => {
    const { rodarComoAgente } = require(R('utils/agenteContexto'));
    const nota = novaNota();
    const antes = chamadasEmail().length;
    await rodarComoAgente({}, () => rejeita(() => svc.enviar(nota.id, 'agente@example.com', USUARIO), 403, /agente de IA/));
    assert.equal(chamadasEmail().length, antes);
    await svc.enviar(nota.id, 'agente@example.com', USUARIO); // humano logo depois: trava liberada
});

// ── enviar: nota que não pode ser enviada ────────────────────────────────────
test('enviar: nota não autorizada, inexistente, de outro ambiente ou de devolução é recusada SEM chamar a Focus', async () => {
    const antes = chamadasEmail().length;
    for (const status of ['PROCESSANDO', 'ERRO', 'CANCELADO', 'DENEGADO']) {
        const n = novaNota({ status });
        await rejeita(() => svc.enviar(n.id, 'a@example.com', USUARIO), 400, /nota autorizada pela SEFAZ/);
    }
    await rejeita(() => svc.enviar('nao-existe', 'a@example.com', USUARIO), 404, /Nota não encontrada/);
    const producao = novaNota({ ref: 'nf-p-pedX' }); // servidor está em homologação
    await rejeita(() => svc.enviar(producao.id, 'a@example.com', USUARIO), 404, /Nota não encontrada/);
    const devolucao = novaNota({ ref: 'nfd-h-dev1' });
    await rejeita(() => svc.enviar(devolucao.id, 'a@example.com', USUARIO), 404, /Nota não encontrada/);
    assert.equal(chamadasEmail().length, antes);
});

test('enviar: em ambiente de produção só aceita nf-p- (nf-h- é recusada)', async () => {
    process.env.FOCUS_NFE_AMBIENTE = 'producao';
    try {
        const hom = novaNota({ ref: 'nf-h-pedY' });
        await rejeita(() => svc.enviar(hom.id, 'a@example.com', USUARIO), 404);
    } finally {
        process.env.FOCUS_NFE_AMBIENTE = 'homologacao';
    }
});

// ── enviar: falha do registro ────────────────────────────────────────────────
test('enviar: falha do auditLog.create AINDA devolve sucesso (o e-mail já saiu)', async () => {
    const nota = novaNota();
    db.falharAuditCreate = true;
    const logSilenciado = console.error; console.error = () => {};
    try {
        const r = await svc.enviar(nota.id, 'semlog@example.com', USUARIO);
        assert.deepEqual(r, { ok: true, emails: ['semlog@example.com'], via: 'FOCUS' });
    } finally {
        db.falharAuditCreate = false; console.error = logSilenciado;
    }
    // a trava segue ligada: o clique repetido não manda de novo
    await rejeita(() => svc.enviar(nota.id, 'semlog@example.com', USUARIO), 409);
});

// ── dadosParaEnvio (janela "Enviar nota por e-mail") ─────────────────────────
test('dadosParaEnvio: e-mail do cadastro + envios anteriores desta nota, do mais novo para o mais antigo', async () => {
    const nota = novaNota();
    const outra = novaNota({ pedidoId: nota.pedidoId }); // outra nota do MESMO pedido
    await svc.enviar(nota.id, 'primeiro@example.com', USUARIO);
    await svc.enviar(outra.id, 'daoutra@example.com', USUARIO);
    await svc.enviar(nota.id, 'segundo@example.com', { id: 'u2', login: 'joao' });
    const d = await svc.dadosParaEnvio(nota.id);
    assert.deepEqual(d.nota, { id: nota.id, numero: nota.numero, serie: 1 });
    assert.equal(d.emailCadastro, 'cadastro@example.com');
    assert.deepEqual(d.envios.map((e) => e.emails), [['segundo@example.com'], ['primeiro@example.com']]);
    assert.deepEqual(d.envios.map((e) => e.quemNome), ['joao', 'Maria Teste'], 'sem nome usa o login');
    assert.deepEqual(d.canal, { proprio: false, remetente: null }, 'SMTP desligado: janela mostra e-mail padrão');
    assert.deepEqual(d.envios.map((e) => e.via), ['FOCUS', 'FOCUS']);
});

test('dadosParaEnvio: cliente sem e-mail -> null; falha ao ler os envios segue sem eles; nota não autorizada -> 400', async () => {
    const sem = novaNota({ pedido: { cliente: { Email: '  ' } } });
    assert.equal((await svc.dadosParaEnvio(sem.id)).emailCadastro, null);
    db.falharAuditFind = true;
    const logSilenciado = console.error; console.error = () => {};
    try {
        assert.deepEqual((await svc.dadosParaEnvio(sem.id)).envios, []);
    } finally { db.falharAuditFind = false; console.error = logSilenciado; }
    const erro = novaNota({ status: 'ERRO' });
    await rejeita(() => svc.dadosParaEnvio(erro.id), 400);
});

// ── linha do tempo do pedido ─────────────────────────────────────────────────
test('linha do tempo: o envio aparece como NFE_EMAIL_ENVIADO ("mandou", com quem, para quem e a nota)', async () => {
    const nota = novaNota();
    await svc.enviar(nota.id, 'tempo1@example.com; tempo2@example.com', USUARIO);
    const enviosNota = await svc.listarEnviosDoPedido(mock, nota.pedidoId);
    assert.equal(enviosNota.length, 1);

    const hist = require(R('services/pedidoHistoricoService'));
    const dados = {
        pedido: {
            id: nota.pedidoId, numero: 777, especial: false, bonificacao: false, situacaoCA: 'FATURADO', nfeChave: null, nfeNumero: null, nfBonificacao: false,
            notasFiscaisApp: [{ id: nota.id, ref: nota.ref, ambiente: 'homologacao', tipo: 'VENDA', status: 'AUTORIZADO', numero: nota.numero, serie: 1, chave: '3'.repeat(44),
                mensagemSefaz: 'Autorizado', caminhoXml: null, criadoEm: new Date('2026-12-01T12:00:00Z'), atualizadoEm: new Date('2026-12-01T12:00:05Z') }],
            contaReceber: null,
        },
        parcelas: [], cobrancasAsaas: [], lancamentos: [], enviosNota, nomes: {},
    };
    const h = hist.construir(dados, { admin: true }, new Date('2026-12-02T12:00:00Z'));
    const ev = h.eventos.find((e) => e.codigo === 'NFE_EMAIL_ENVIADO');
    assert.ok(ev, 'evento presente na linha do tempo');
    assert.equal(ev.categoria, 'FISCAL');
    assert.match(ev.titulo, /Maria Teste mandou a .*por e-mail/);
    assert.ok(ev.titulo.includes(String(nota.numero)), 'cita o número da nota');
    assert.doesNotMatch(ev.titulo, /entregue|chegou/i, 'nunca promete entrega');
    assert.equal(ev.detalhe, 'Para: tempo1@example.com, tempo2@example.com · enviado pelo serviço de nota fiscal (e-mail padrão)');
    assert.equal(ev.origemDado, 'REGISTRADO');
    assert.equal(ev.onde.codigo, 'NOTA_FISCAL');
});

// ── rotas /api/notas-fiscais/:id/email (permissão da DANFE) ──────────────────
const express = require('express');
const { startTestServer } = require('./helpers/httpServer');

const permissoes = { sem: {}, ver: { Pode_Acessar_Notas_Fiscais: true }, devolucao: { Pode_Fazer_Devolucao: true }, admin: { admin: true }, emitir: { Pode_Emitir_NF: true } };
function montarRotas() {
    const rotaAbs = R('routes/notasFiscaisRoutes.js');
    const mockRota = makeMockPrisma({
        vendedor: { findUnique: async ({ where }) => ({ permissoes: permissoes[where.id] || {} }) },
        notaFiscalApp: mock.notaFiscalApp,
        auditLog: mock.auditLog,
    });
    const restaurar = stubModule(R('config/database.js'), mockRota);
    limparCacheContendo(rotaAbs, R('services/notaEmailService.js'));
    const router = require(rotaAbs);
    restaurar();
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: req.headers['x-teste-perfil'] || 'sem', nome: 'Rota Teste' }; next(); });
    app.use('/api/notas-fiscais', router);
    return app;
}

test('rotas: sem a permissão da DANFE -> 403 (GET e POST) e a Focus não é chamada', async () => {
    const { close, request } = await startTestServer(montarRotas());
    try {
        const nota = novaNota();
        const antes = chamadasEmail().length;
        for (const perfil of ['sem', 'emitir']) { // emitir NF sozinho NÃO dá acesso a DANFE/e-mail
            const h = { 'x-teste-perfil': perfil };
            assert.equal((await request('GET', `/api/notas-fiscais/${nota.id}/email`, { headers: h })).status, 403, perfil);
            assert.equal((await request('POST', `/api/notas-fiscais/${nota.id}/email`, { headers: h, body: { emails: 'rota@example.com' } })).status, 403, perfil);
        }
        assert.equal(chamadasEmail().length, antes);
    } finally { await close(); }
});

test('rotas: com permissão (ver notas, devolução ou admin) GET devolve a janela e POST envia', async () => {
    const { close, request } = await startTestServer(montarRotas());
    try {
        for (const perfil of ['ver', 'devolucao', 'admin']) {
            const nota = novaNota();
            const h = { 'x-teste-perfil': perfil };
            const g = await request('GET', `/api/notas-fiscais/${nota.id}/email`, { headers: h });
            assert.equal(g.status, 200, perfil);
            assert.equal(g.body.emailCadastro, 'cadastro@example.com');
            const antes = chamadasEmail().length;
            const p = await request('POST', `/api/notas-fiscais/${nota.id}/email`, { headers: h, body: { emails: `rota-${perfil}@example.com` } });
            assert.equal(p.status, 200, perfil);
            assert.deepEqual(p.body, { ok: true, emails: [`rota-${perfil}@example.com`], via: 'FOCUS' });
            assert.equal(chamadasEmail().length - antes, 1);
        }
    } finally { await close(); }
});

test('rotas: erros viram JSON {error} com o status NOSSO (400/404/409/502), nunca 401 da Focus', async () => {
    const { close, request } = await startTestServer(montarRotas());
    try {
        const h = { 'x-teste-perfil': 'admin' };
        const nota = novaNota();
        const post = (id, emails) => request('POST', `/api/notas-fiscais/${id}/email`, { headers: h, body: { emails } });
        const invalido = await post(nota.id, 'quebrado');
        assert.equal(invalido.status, 400); assert.match(invalido.body.error, /E-mail inválido/);
        assert.equal((await post(nota.id, undefined)).status, 400);
        assert.equal((await post('nao-existe', 'a@example.com')).status, 404);
        assert.equal((await post(novaNota({ status: 'ERRO' }).id, 'a@example.com')).status, 400);
        assert.equal((await post(nota.id, 'token@example.com')).status, 502, '401 da Focus não vaza');
        assert.equal((await post(nota.id, 'rota-dup@example.com')).status, 200);
        const dup = await post(nota.id, 'rota-dup@example.com');
        assert.equal(dup.status, 409); assert.match(dup.body.error, /Espere 1 minuto/);
    } finally { await close(); }
});

// ═════════════════════════════════════════════════════════════════════════════
// Remetente próprio (SMTP da Hardt) + fallback para a Focus — docs/nota-por-email/PLANO-remetente-proprio.md
// ═════════════════════════════════════════════════════════════════════════════
const REMETENTE = 'atendimento@example.com';
const cfgSmtp = (porta, extra = {}) => ({ ativo: true, host: '127.0.0.1', port: porta, secure: false, user: REMETENTE, pass: 'segredo-do-teste', from: REMETENTE, fromName: 'Hardt Doces e Salgados', ...extra });

/** Liga o SMTP da Hardt apontando para um servidor falso; devolve o servidor. Sempre desliga ao terminar. */
async function comSmtp(comportamento, fn) {
    const srv = await iniciarSmtpFalso(comportamento);
    db.cfgEmail = cfgSmtp(srv.porta);
    emailService.limparCacheConfig();
    const erro = console.error; const log = console.log;
    console.error = () => {}; console.log = () => {};
    try { return await fn(srv); }
    finally { console.error = erro; console.log = log; db.cfgEmail = {}; emailService.limparCacheConfig(); await srv.fechar(); }
}
const logsDoPedido = (nota) => db.logs.filter((l) => l.entidadeId === nota.pedidoId);

test('SMTP: sai do e-mail da Hardt com texto nosso, DANFE+XML em anexo, Reply-To = remetente; a Focus NÃO é chamada', async () => {
    await comSmtp('normal', async (srv) => {
        const nota = novaNota({ numero: 4321 });
        const antes = chamadasEmail().length;
        const r = await svc.enviar(nota.id, 'Cliente@Example.com; contador@example.com', USUARIO);
        assert.deepEqual(r, { ok: true, emails: ['Cliente@Example.com', 'contador@example.com'], via: 'SMTP' });
        assert.equal(chamadasEmail().length, antes, 'Focus não foi chamada');
        const msgs = srv.mensagens();
        assert.equal(msgs.length, 1, 'um e-mail só, com os dois destinatários');
        const m = msgs[0];
        assert.match(m.de, /Hardt Doces e Salgados/); assert.match(m.de, new RegExp(REMETENTE));
        assert.match(m.responderA, new RegExp(REMETENTE), 'respostas do cliente caem no remetente');
        assert.match(m.para, /cliente@example\.com/i); assert.match(m.para, /contador@example\.com/);
        assert.equal(m.assunto, 'NF-e nº 4321, série 1 — Hardt Doces e Salgados');
        const texto = m.corpos['text/plain'];
        assert.match(texto, /nota fiscal eletrônica \(NF-e\) nº 4321, série 1/);
        assert.match(texto, /no valor de R\$\s1\.234,50/);
        assert.match(texto, /DANFE \(em PDF\) e o XML da nota seguem em anexo/);
        assert.match(texto, /https:\/\/www\.nfe\.fazenda\.gov\.br\/portal\/consulta\.aspx/);
        assert.ok(texto.includes('3'.repeat(44)), 'chave de acesso (vem do XML)');
        assert.match(texto, /Hardt Doces e Salgados\s*$/);
        assert.doesNotMatch(texto, /entregue|garant|prazo|desconto|promo/i, 'sem prometer nada além do combinado');
        assert.match(m.corpos['text/html'], /<a href="https:\/\/www\.nfe\.fazenda\.gov\.br/);
        assert.deepEqual(m.anexos.map((a) => [a.nome, a.tipo]).sort(), [['DANFE-NFe-4321.pdf', 'application/pdf'], ['nfe-4321.xml', 'application/xml']]);
        assert.ok(m.anexos.find((a) => a.nome === 'DANFE-NFe-4321.pdf').conteudo.slice(0, 5).equals(Buffer.from('%PDF-')));
        assert.match(m.anexos.find((a) => a.nome === 'nfe-4321.xml').conteudo.toString('utf8'), /<nNF>4321<\/nNF>/);
        assert.ok(!m.bruto.includes('segredo-do-teste'));
        const log = JSON.parse(logsDoPedido(nota)[0].detalhes);
        assert.deepEqual(log, { notaId: nota.id, numero: 4321, emails: ['Cliente@Example.com', 'contador@example.com'], via: 'SMTP', remetente: REMETENTE });
    });
});

test('SMTP desligado (ativo:false) ou sem senha -> Focus, motivo smtp_inativo, SEM abrir conexão', async () => {
    const srv = await iniciarSmtpFalso('normal');
    try {
        for (const cfg of [cfgSmtp(srv.porta, { ativo: false }), cfgSmtp(srv.porta, { pass: '' }), cfgSmtp(srv.porta, { host: '' })]) {
            db.cfgEmail = cfg; emailService.limparCacheConfig();
            const nota = novaNota();
            const antes = chamadasEmail().length;
            const r = await svc.enviar(nota.id, 'inativo@example.com', USUARIO);
            assert.equal(r.via, 'FOCUS');
            assert.equal(chamadasEmail().length - antes, 1);
            assert.equal(JSON.parse(logsDoPedido(nota)[0].detalhes).motivoFallback, 'smtp_inativo');
        }
        assert.equal(srv.todas().length, 0);
    } finally { db.cfgEmail = {}; emailService.limparCacheConfig(); await srv.fechar(); }
});

test('SMTP: conexão recusada, senha errada, remetente recusado e recusa no fim -> caem na Focus (nada saiu)', async () => {
    const casos = [['senha-errada', 'smtp_eauth'], ['remetente-ruim', 'smtp_eenvelope'], ['recusa-no-fim', 'smtp_emessage']];
    for (const [comportamento, motivo] of casos) {
        await comSmtp(comportamento, async (srv) => {
            const nota = novaNota();
            const antes = chamadasEmail().length;
            const r = await svc.enviar(nota.id, `${comportamento}@example.com`, USUARIO);
            assert.equal(r.via, 'FOCUS', comportamento);
            assert.equal(chamadasEmail().length - antes, 1, comportamento);
            assert.equal(srv.mensagens().length, 0, `${comportamento}: nenhum e-mail aceito pelo SMTP`);
            assert.equal(JSON.parse(logsDoPedido(nota)[0].detalhes).motivoFallback, motivo);
        });
    }
    // porta onde ninguém escuta
    const porta = await portaFechada();
    db.cfgEmail = cfgSmtp(porta); emailService.limparCacheConfig();
    const erro = console.error; console.error = () => {};
    try {
        const nota = novaNota();
        const antes = chamadasEmail().length;
        const r = await svc.enviar(nota.id, 'refusada@example.com', USUARIO);
        assert.equal(r.via, 'FOCUS');
        assert.equal(chamadasEmail().length - antes, 1);
        assert.match(JSON.parse(logsDoPedido(nota)[0].detalhes).motivoFallback, /^smtp_(esocket|econnection)$/);
    } finally { console.error = erro; db.cfgEmail = {}; emailService.limparCacheConfig(); }
});

test('SMTP: o servidor recebeu o corpo e não respondeu (timeout) -> 502 "não deu para confirmar", Focus NÃO chamada, trava mantida', async () => {
    await comSmtp('trava-no-fim', async (srv) => {
        const nota = novaNota();
        const antes = chamadasEmail().length;
        await rejeita(() => svc.enviar(nota.id, 'timeout@example.com', USUARIO), 502, /Não deu para confirmar o envio\. Espere 1 minuto/);
        assert.equal(chamadasEmail().length, antes, 'não caiu para a Focus (o e-mail pode ter saído)');
        assert.equal(logsDoPedido(nota).length, 0);
        await rejeita(() => svc.enviar(nota.id, 'timeout@example.com', USUARIO), 409, /Espere 1 minuto/);
        assert.equal(srv.todas().length, 1, 'a 2ª tentativa nem chegou ao SMTP');
        assert.equal(chamadasEmail().length, antes);
    });
});

/** Relógio falso: Date.now() anda `salto` ms de uma vez (o resto do tempo é real). Devolve a função que restaura. */
function relogioComSalto() {
    const real = Date.now; let extra = 0;
    Date.now = () => real() + extra;
    return { avanca: (ms) => { extra += ms; }, restaura: () => { Date.now = real; } };
}

test('trava: SMTP incerto que termina DEPOIS dos 60 s originais ainda deixa a repetição dar 409 (trava renovada a partir do fim incerto)', async () => {
    await comSmtp('normal', async (srv) => {
        const relogio = relogioComSalto();
        const enviarOriginal = emailService.enviar;
        // O envio "demora" 61 s (além da trava original de 60 s) e termina incerto (pode ter saído).
        emailService.enviar = async () => { relogio.avanca(61 * 1000); return { ok: false, codigo: 'ETIMEDOUT', certezaNaoSaiu: false }; };
        try {
            const nota = novaNota();
            const antes = chamadasEmail().length;
            await rejeita(() => svc.enviar(nota.id, 'incerto@example.com', USUARIO), 502, /Não deu para confirmar/);
            // Sem a renovação, a trava de 60 s já teria vencido aqui e a repetição mandaria o e-mail de novo.
            await rejeita(() => svc.enviar(nota.id, 'incerto@example.com', USUARIO), 409, /Espere 1 minuto/);
            assert.equal(chamadasEmail().length, antes, 'não caiu para a Focus');
            // Passado 1 minuto do fim incerto, libera (não fica presa para sempre).
            relogio.avanca(61 * 1000);
            emailService.enviar = async () => ({ ok: true, aceitos: ['incerto@example.com'], recusados: [] });
            const r = await svc.enviar(nota.id, 'incerto@example.com', USUARIO);
            assert.equal(r.via, 'SMTP');
        } finally { emailService.enviar = enviarOriginal; relogio.restaura(); }
    });
});

test('trava: Focus incerta (timeout e 504) que termina DEPOIS dos 60 s originais ainda deixa a repetição dar 409', async () => {
    const focusNfe = require(R('services/focusNfeService'));
    const original = focusNfe.enviarEmail;
    const relogio = relogioComSalto();
    try {
        focusNfe.enviarEmail = async () => { relogio.avanca(61 * 1000); throw new Error('timeout (teste)'); };
        const a = novaNota();
        await rejeita(() => svc.enviar(a.id, 'foc-timeout@example.com', USUARIO), 502, /Não deu para confirmar/);
        await rejeita(() => svc.enviar(a.id, 'foc-timeout@example.com', USUARIO), 409, /Espere 1 minuto/);

        focusNfe.enviarEmail = async () => { relogio.avanca(61 * 1000); return { httpStatus: 504, data: {} }; };
        const b = novaNota();
        await rejeita(() => svc.enviar(b.id, 'foc-504@example.com', USUARIO), 502, /Não deu para confirmar/);
        await rejeita(() => svc.enviar(b.id, 'foc-504@example.com', USUARIO), 409, /Espere 1 minuto/);
    } finally { focusNfe.enviarEmail = original; relogio.restaura(); }
});

test('SMTP: nome dos anexos usa só os dígitos do número da nota', async () => {
    await comSmtp('normal', async (srv) => {
        const nota = novaNota({ numero: 'A-77/9' });
        db.notas.set(nota.id, nota);
        await svc.enviar(nota.id, 'nome-anexo@example.com', USUARIO);
        const m = srv.todas()[srv.todas().length - 1];
        for (const a of m.anexos) assert.match(a.nome, /^(DANFE-NFe-\d+\.pdf|nfe-\d+\.xml)$/);
    });
});

test('SMTP: conexão derrubada no meio do envio -> 502 sem Focus e trava mantida', async () => {
    await comSmtp('cai-no-fim', async () => {
        const nota = novaNota();
        const antes = chamadasEmail().length;
        await rejeita(() => svc.enviar(nota.id, 'caiu@example.com', USUARIO), 502, /Não deu para confirmar/);
        await rejeita(() => svc.enviar(nota.id, 'caiu@example.com', USUARIO), 409);
        assert.equal(chamadasEmail().length, antes);
    });
});

test('SMTP: todos os endereços recusados pelo servidor -> 400 "recusou o endereço", sem Focus, e libera para corrigir', async () => {
    await comSmtp('rcpt-recusa', async (srv) => {
        const nota = novaNota();
        const antes = chamadasEmail().length;
        await rejeita(() => svc.enviar(nota.id, 'recusado1@example.com', USUARIO), 400, /recusou o endereço/);
        await rejeita(() => svc.enviar(nota.id, 'recusado1@example.com', USUARIO), 400, /recusou o endereço/); // trava liberada (não é 409)
        assert.equal(chamadasEmail().length, antes);
        assert.equal(logsDoPedido(nota).length, 0);
        const r = await svc.enviar(nota.id, 'certo@example.com', USUARIO); // corrigiu o endereço
        assert.equal(r.via, 'SMTP');
        assert.equal(srv.mensagens().length, 1);
    });
});

test('SMTP: um endereço recusado e outro aceito = sucesso com aviso "Não foi para: ..."', async () => {
    await comSmtp('rcpt-recusa', async () => {
        const nota = novaNota();
        const r = await svc.enviar(nota.id, 'bom@example.com recusado2@example.com', USUARIO);
        assert.equal(r.via, 'SMTP');
        assert.deepEqual(r.emails, ['bom@example.com'], 'a resposta lista só o ACEITO');
        assert.match(r.aviso, /Não foi para: recusado2@example\.com/);
        // audit: só o aceito em emails + rastro do recusado
        const log = db.logs[db.logs.length - 1];
        const det = JSON.parse(log.detalhes);
        assert.deepEqual(det.emails, ['bom@example.com']);
        assert.deepEqual(det.recusados, ['recusado2@example.com']);
        assert.equal(det.via, 'SMTP');
        // linha do tempo: "Para:" só com o aceito
        const hist = require(R('services/pedidoHistoricoService'));
        const envios = await svc.listarEnviosDoPedido(mock, nota.pedidoId);
        const ev = hist.construir({
            pedido: { id: nota.pedidoId, numero: 779, especial: false, bonificacao: false, situacaoCA: 'FATURADO', nfeChave: null, nfeNumero: null, nfBonificacao: false,
                notasFiscaisApp: [{ id: nota.id, ref: nota.ref, ambiente: 'homologacao', tipo: 'VENDA', status: 'AUTORIZADO', numero: nota.numero, serie: 1, chave: '3'.repeat(44),
                    mensagemSefaz: 'Autorizado', caminhoXml: null, criadoEm: new Date('2026-12-01T12:00:00Z'), atualizadoEm: new Date('2026-12-01T12:00:05Z') }], contaReceber: null },
            parcelas: [], cobrancasAsaas: [], lancamentos: [], enviosNota: envios, nomes: {},
        }, { admin: true }, new Date('2026-12-02T12:00:00Z')).eventos.find((e) => e.codigo === 'NFE_EMAIL_ENVIADO');
        assert.equal(ev.detalhe, 'Para: bom@example.com · enviado pelo e-mail da Hardt');
        assert.doesNotMatch(ev.detalhe, /recusado2/);
    });
});

test('SMTP: XML ou PDF que não monta, ou anexos acima de 10 MB -> nada saiu, cai na Focus', async () => {
    await comSmtp('normal', async (srv) => {
        const casos = [
            ['xml', () => { db.falharXml = true; }, () => { db.falharXml = false; }],
            ['pdf', () => { db.falharPdf = true; }, () => { db.falharPdf = false; }],
        ];
        for (const [nome, liga, desliga] of casos) {
            liga();
            try {
                const nota = novaNota();
                const antes = chamadasEmail().length;
                const r = await svc.enviar(nota.id, `${nome}@example.com`, USUARIO);
                assert.equal(r.via, 'FOCUS', nome);
                assert.equal(chamadasEmail().length - antes, 1, nome);
                assert.equal(JSON.parse(logsDoPedido(nota)[0].detalhes).motivoFallback, 'anexo_falhou', nome);
            } finally { desliga(); }
        }
        db.pdfBytes = 11 * 1024 * 1024;
        try {
            const nota = novaNota();
            const r = await svc.enviar(nota.id, 'grande@example.com', USUARIO);
            assert.equal(r.via, 'FOCUS');
            assert.equal(JSON.parse(logsDoPedido(nota)[0].detalhes).motivoFallback, 'anexo_grande');
        } finally { db.pdfBytes = 2000; }
        assert.equal(srv.todas().length, 0, 'o SMTP nunca recebeu nada');
    });
});

test('SMTP caiu para a Focus e a Focus respondeu erro -> 502 e libera nova tentativa (como no caminho antigo)', async () => {
    await comSmtp('senha-errada', async () => {
        const nota = novaNota();
        await rejeita(() => svc.enviar(nota.id, 'erro@example.com', USUARIO), 502, /não aceitou o envio/);
        await rejeita(() => svc.enviar(nota.id, 'erro@example.com', USUARIO), 502, /não aceitou o envio/); // não é 409
        assert.equal(logsDoPedido(nota).length, 0);
    });
});

test('SMTP: duplo envio SIMULTÂNEO = 1 e-mail só; o 2º recebe 409; repetir depois do sucesso também', async () => {
    await comSmtp('normal', async (srv) => {
        const nota = novaNota();
        const [a, b] = await Promise.allSettled([
            svc.enviar(nota.id, 'duplo@example.com', USUARIO),
            svc.enviar(nota.id, 'DUPLO@example.com', USUARIO),
        ]);
        assert.equal(a.status, 'fulfilled'); assert.equal(b.status, 'rejected'); assert.equal(b.reason.status, 409);
        assert.equal(srv.mensagens().length, 1);
        await rejeita(() => svc.enviar(nota.id, 'duplo@example.com', USUARIO), 409);
        assert.equal(srv.mensagens().length, 1);
        assert.equal(logsDoPedido(nota).length, 1);
    });
});

test('SMTP: falha do auditLog.create AINDA devolve sucesso (o e-mail já saiu)', async () => {
    await comSmtp('normal', async (srv) => {
        const nota = novaNota();
        db.falharAuditCreate = true;
        try {
            const r = await svc.enviar(nota.id, 'semlog-smtp@example.com', USUARIO);
            assert.deepEqual(r, { ok: true, emails: ['semlog-smtp@example.com'], via: 'SMTP' });
        } finally { db.falharAuditCreate = false; }
        assert.equal(srv.mensagens().length, 1);
        await rejeita(() => svc.enviar(nota.id, 'semlog-smtp@example.com', USUARIO), 409);
    });
});

test('SMTP: agente de IA -> 403, nada enviado, trava liberada', async () => {
    const { rodarComoAgente } = require(R('utils/agenteContexto'));
    await comSmtp('normal', async (srv) => {
        const nota = novaNota();
        const antes = chamadasEmail().length;
        await rodarComoAgente({}, () => rejeita(() => svc.enviar(nota.id, 'agente2@example.com', USUARIO), 403, /agente de IA/));
        assert.equal(srv.todas().length, 0);
        assert.equal(chamadasEmail().length, antes);
        assert.equal((await svc.enviar(nota.id, 'agente2@example.com', USUARIO)).via, 'SMTP');
    });
});

test('janela: canal próprio mostra o remetente (sem senha) e cada envio traz o caminho (`via`); registro antigo = FOCUS', async () => {
    await comSmtp('normal', async () => {
        const nota = novaNota();
        db.logs.push({ id: 'antigo', createdAt: new Date('2026-12-01T10:00:00Z'), acao: 'NFE_EMAIL', entidade: 'Pedido', entidadeId: nota.pedidoId,
            detalhes: JSON.stringify({ notaId: nota.id, numero: nota.numero, emails: ['velho@example.com'] }), usuarioId: 'u9', usuarioNome: 'Antigo' });
        await svc.enviar(nota.id, 'novo@example.com', USUARIO);
        const d = await svc.dadosParaEnvio(nota.id);
        assert.deepEqual(d.canal, { proprio: true, remetente: REMETENTE });
        assert.doesNotMatch(JSON.stringify(d), /segredo-do-teste/);
        assert.deepEqual(d.envios.map((e) => [e.emails[0], e.via]), [['novo@example.com', 'SMTP'], ['velho@example.com', 'FOCUS']]);
        assert.deepEqual(Object.keys(d.nota).sort(), ['id', 'numero', 'serie'], 'campos que já existiam seguem iguais');
    });
});

test('linha do tempo: o evento diz por qual caminho saiu (e-mail da Hardt x serviço de nota fiscal)', async () => {
    const hist = require(R('services/pedidoHistoricoService'));
    const montar = (nota, enviosNota) => hist.construir({
        pedido: { id: nota.pedidoId, numero: 778, especial: false, bonificacao: false, situacaoCA: 'FATURADO', nfeChave: null, nfeNumero: null, nfBonificacao: false,
            notasFiscaisApp: [{ id: nota.id, ref: nota.ref, ambiente: 'homologacao', tipo: 'VENDA', status: 'AUTORIZADO', numero: nota.numero, serie: 1, chave: '3'.repeat(44),
                mensagemSefaz: 'Autorizado', caminhoXml: null, criadoEm: new Date('2026-12-01T12:00:00Z'), atualizadoEm: new Date('2026-12-01T12:00:05Z') }], contaReceber: null },
        parcelas: [], cobrancasAsaas: [], lancamentos: [], enviosNota, nomes: {},
    }, { admin: true }, new Date('2026-12-02T12:00:00Z')).eventos.filter((e) => e.codigo === 'NFE_EMAIL_ENVIADO');
    await comSmtp('normal', async () => {
        const nota = novaNota();
        await svc.enviar(nota.id, 'tempo-smtp@example.com', USUARIO);
        db.logs.push({ id: 'logantigo', createdAt: new Date(), acao: 'NFE_EMAIL', entidade: 'Pedido', entidadeId: nota.pedidoId,
            detalhes: JSON.stringify({ notaId: nota.id, numero: nota.numero, emails: ['antigo@example.com'] }), usuarioId: 'u9', usuarioNome: 'Antigo' });
        const envios = await svc.listarEnviosDoPedido(mock, nota.pedidoId);
        const evs = montar(nota, envios);
        assert.equal(evs.length, 2);
        const smtp = evs.find((e) => e.detalhe.includes('tempo-smtp'));
        const antigo = evs.find((e) => e.detalhe.includes('antigo@'));
        assert.equal(smtp.detalhe, 'Para: tempo-smtp@example.com · enviado pelo e-mail da Hardt');
        assert.equal(smtp.dados.via, 'SMTP');
        assert.equal(antigo.detalhe, 'Para: antigo@example.com · enviado pelo serviço de nota fiscal (e-mail padrão)');
        assert.equal(antigo.dados.via, 'FOCUS');
        assert.doesNotMatch(smtp.titulo, /entregue|chegou/i);
    });
});

test('rota POST: devolve via (e aviso, quando houver); o que já existia (ok, emails) segue igual', async () => {
    const { close, request } = await startTestServer(montarRotas());
    try {
        await comSmtp('rcpt-recusa', async () => {
            const h = { 'x-teste-perfil': 'admin' };
            const nota = novaNota();
            const p = await request('POST', `/api/notas-fiscais/${nota.id}/email`, { headers: h, body: { emails: 'bom@example.com, recusado3@example.com' } });
            assert.equal(p.status, 200);
            assert.equal(p.body.ok, true);
            assert.deepEqual(p.body.emails, ['bom@example.com'], 'só o aceito');
            assert.equal(p.body.via, 'SMTP');
            assert.match(p.body.aviso, /Não foi para: recusado3@example\.com/);
            const g = await request('GET', `/api/notas-fiscais/${nota.id}/email`, { headers: h });
            assert.deepEqual(g.body.canal, { proprio: true, remetente: REMETENTE });
            const todosRecusados = await request('POST', `/api/notas-fiscais/${nota.id}/email`, { headers: h, body: { emails: 'recusado4@example.com' } });
            assert.equal(todosRecusados.status, 400);
            assert.match(todosRecusados.body.error, /recusou o endereço/);
        });
    } finally { await close(); }
});
