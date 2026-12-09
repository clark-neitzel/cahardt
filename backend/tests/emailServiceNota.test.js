// emailService.enviar — 4º parâmetro opcional (anexos, replyTo, timeout) e classificação das falhas.
// Usa um SMTP FALSO local (tests/helpers/smtpFalso.js): nenhum e-mail real sai, só @example.com.
// Aqui ficam PROVADOS os códigos do nodemailer que significam "a mensagem não saiu" x "pode ter saído".
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const R = (rel) => path.join(__dirname, '..', rel);
const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const { iniciarSmtpFalso, portaFechada } = require('./helpers/smtpFalso');

let cfgAtual = {};
const mock = makeMockPrisma({ appConfig: { findUnique: async () => ({ value: cfgAtual }) } });
const restaurar = stubModule(R('config/database.js'), mock);
limparCacheContendo(R('services/emailService.js'));
const email = require(R('services/emailService'));
restaurar();

async function comServidor(comportamento, fn, cfgExtra = {}) {
    const srv = await iniciarSmtpFalso(comportamento);
    cfgAtual = { ativo: true, host: '127.0.0.1', port: srv.porta, secure: false, user: 'atendimento@example.com', pass: 'segredo-do-teste', from: 'atendimento@example.com', fromName: 'Hardt Doces e Salgados', ...cfgExtra };
    email.limparCacheConfig();
    const silencio = console.error; const log = console.log; console.error = () => {}; console.log = () => {};
    try { return await fn(srv); } finally { console.error = silencio; console.log = log; await srv.fechar(); }
}

// ── caminho antigo (Régua de Cobrança etc.): 3 argumentos, comportamento idêntico ──
test('3 argumentos (Régua): envia como antes, sem anexo, sem Reply-To e a resposta é só { ok: true }', async () => {
    await comServidor('normal', async (srv) => {
        const r = await email.enviar('cliente@example.com', 'Aviso de pagamento em aberto', '<p>oi</p>');
        assert.deepEqual(r, { ok: true });
        const [m] = srv.mensagens();
        assert.equal(m.para, 'cliente@example.com');
        assert.equal(m.assunto, 'Aviso de pagamento em aberto');
        assert.match(m.de, /Hardt Doces e Salgados/);
        assert.equal(m.responderA, '');
        assert.equal(m.anexos.length, 0);
    });
});

test('3 argumentos: desativado, incompleto e destinatário inválido mantêm a mesma mensagem de antes', async () => {
    cfgAtual = { ativo: false }; email.limparCacheConfig();
    assert.equal((await email.enviar('a@example.com', 'x', 'y')).motivo, 'Envio de e-mail desativado nas configurações');
    cfgAtual = { ativo: true, host: 'h' }; email.limparCacheConfig();
    assert.equal((await email.enviar('a@example.com', 'x', 'y')).motivo, 'SMTP não configurado (host/usuário/senha)');
    cfgAtual = { ativo: true, host: 'h', user: 'u', pass: 'p' }; email.limparCacheConfig();
    assert.equal((await email.enviar('semarroba', 'x', 'y')).motivo, 'E-mail do destinatário inválido');
});

test('3 argumentos: falha NÃO afirma "certeza de que não saiu" (sem acompanhamento da conversa), só quando nada foi tentado', async () => {
    const porta = await portaFechada();
    cfgAtual = { ativo: true, host: '127.0.0.1', port: porta, secure: false, user: 'u@example.com', pass: 'p' }; email.limparCacheConfig();
    const silencio = console.error; console.error = () => {};
    try {
        const r = await email.enviar('a@example.com', 'x', 'y');
        assert.equal(r.ok, false);
        assert.ok(r.motivo);
        assert.equal(r.certezaNaoSaiu, false, 'envio simples não sabe se saiu');
    } finally { console.error = silencio; }
    cfgAtual = { ativo: false }; email.limparCacheConfig();
    assert.equal((await email.enviar('a@example.com', 'x', 'y')).certezaNaoSaiu, true, 'nada foi tentado');
});

// ── 4º parâmetro: anexos, Reply-To, vários destinatários ──
test('com opções: anexos (PDF e XML com nome e conteúdo certos), Reply-To, texto e vários destinatários; senha não vaza', async () => {
    await comServidor('normal', async (srv) => {
        const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from([0, 1, 2, 250, 251, 252]), Buffer.from('\n%%EOF')]);
        const xml = '<nfeProc><NFe>ação</NFe></nfeProc>';
        const r = await email.enviar(['um@example.com', 'dois@example.com'], 'NF-e nº 10 — Hardt', '<p>html</p>', {
            texto: 'versão texto', replyTo: 'atendimento@example.com', timeoutMs: 5000,
            anexos: [
                { filename: 'danfe-10.pdf', content: pdf, contentType: 'application/pdf' },
                { filename: 'nfe-10.xml', content: Buffer.from(xml, 'utf8'), contentType: 'application/xml' },
            ],
        });
        assert.equal(r.ok, true);
        assert.deepEqual(r.aceitos.sort(), ['dois@example.com', 'um@example.com']);
        assert.deepEqual(r.recusados, []);
        const [m] = srv.mensagens();
        assert.equal(m.assunto, 'NF-e nº 10 — Hardt');
        assert.match(m.para, /um@example\.com/); assert.match(m.para, /dois@example\.com/);
        assert.match(m.responderA, /atendimento@example\.com/);
        assert.equal(m.corpos['text/plain'].trim(), 'versão texto');
        assert.match(m.corpos['text/html'], /html/);
        assert.deepEqual(m.anexos.map((a) => a.nome).sort(), ['danfe-10.pdf', 'nfe-10.xml']);
        assert.ok(m.anexos.find((a) => a.nome === 'danfe-10.pdf').conteudo.equals(pdf), 'PDF chega byte a byte');
        assert.equal(m.anexos.find((a) => a.nome === 'nfe-10.xml').conteudo.toString('utf8'), xml);
        assert.ok(!m.bruto.includes('segredo-do-teste'), 'a senha nunca aparece na mensagem');
    });
});

test('com opções: um destinatário recusado e outro aceito = sucesso informando quem foi recusado', async () => {
    await comServidor('rcpt-recusa', async (srv) => {
        const r = await email.enviar(['bom@example.com', 'recusado@example.com'], 'x', '<p>y</p>', { timeoutMs: 5000 });
        assert.equal(r.ok, true);
        assert.deepEqual(r.aceitos, ['bom@example.com']);
        assert.deepEqual(r.recusados, ['recusado@example.com']);
        assert.equal(srv.mensagens().length, 1);
    });
});

// ── classificação das falhas (a prova dos códigos do nodemailer) ──
test('conexão recusada (porta fechada) -> certezaNaoSaiu', async () => {
    const porta = await portaFechada();
    cfgAtual = { ativo: true, host: '127.0.0.1', port: porta, secure: false, user: 'u@example.com', pass: 'p' }; email.limparCacheConfig();
    const silencio = console.error; console.error = () => {};
    try {
        const r = await email.enviar('a@example.com', 'x', 'y', { timeoutMs: 3000 });
        assert.equal(r.ok, false);
        assert.ok(['ECONNECTION', 'ESOCKET'].includes(r.codigo), `código: ${r.codigo}`);
        assert.equal(r.certezaNaoSaiu, true);
    } finally { console.error = silencio; }
});

test('nome de servidor que não existe (DNS) -> certezaNaoSaiu', async () => {
    cfgAtual = { ativo: true, host: 'servidor-que-nao-existe.invalid', port: 587, secure: false, user: 'u@example.com', pass: 'p' }; email.limparCacheConfig();
    const silencio = console.error; console.error = () => {};
    try {
        const r = await email.enviar('a@example.com', 'x', 'y', { timeoutMs: 5000 });
        assert.equal(r.ok, false);
        assert.equal(r.certezaNaoSaiu, true, `código: ${r.codigo}`);
    } finally { console.error = silencio; }
});

test('senha recusada (EAUTH) -> certezaNaoSaiu, sem vazar a senha', async () => {
    await comServidor('senha-errada', async (srv) => {
        const r = await email.enviar('a@example.com', 'x', 'y', { timeoutMs: 5000 });
        assert.equal(r.ok, false);
        assert.equal(r.codigo, 'EAUTH');
        assert.equal(r.certezaNaoSaiu, true);
        assert.doesNotMatch(JSON.stringify(r), /segredo-do-teste/);
        assert.equal(srv.todas().length, 0);
    });
});

test('remetente recusado (EENVELOPE no MAIL FROM) -> certezaNaoSaiu, mas NÃO é "destinatário recusado"', async () => {
    await comServidor('remetente-ruim', async () => {
        const r = await email.enviar('a@example.com', 'x', 'y', { timeoutMs: 5000 });
        assert.equal(r.codigo, 'EENVELOPE');
        assert.equal(r.certezaNaoSaiu, true);
        assert.ok(!r.destinatarioRecusado);
    });
});

test('todos os destinatários recusados (550) -> EENVELOPE, certezaNaoSaiu e destinatarioRecusado', async () => {
    await comServidor('rcpt-recusa', async (srv) => {
        const r = await email.enviar('recusado@example.com', 'x', 'y', { timeoutMs: 5000 });
        assert.equal(r.ok, false);
        assert.equal(r.codigo, 'EENVELOPE');
        assert.equal(r.certezaNaoSaiu, true);
        assert.equal(r.destinatarioRecusado, true);
        assert.equal(srv.todas().length, 0, 'nenhuma mensagem foi aceita');
    });
});

test('destinatário com erro temporário (450) -> certezaNaoSaiu, mas NÃO é recusa definitiva', async () => {
    await comServidor('rcpt-temp', async () => {
        const r = await email.enviar('a@example.com', 'x', 'y', { timeoutMs: 5000 });
        assert.equal(r.codigo, 'EENVELOPE');
        assert.equal(r.certezaNaoSaiu, true);
        assert.ok(!r.destinatarioRecusado);
    });
});

test('servidor que aceita a conexão e nunca fala (timeout da saudação) -> certezaNaoSaiu (nada foi transmitido)', async () => {
    await comServidor('sem-saudacao', async () => {
        const r = await email.enviar('a@example.com', 'x', 'y', { timeoutMs: 600 });
        assert.equal(r.ok, false);
        assert.equal(r.codigo, 'ETIMEDOUT');
        assert.equal(r.certezaNaoSaiu, true, 'o servidor nunca disse nada: nada foi transmitido');
    });
});

test('servidor que recebe o corpo e não responde (timeout depois de enviar) -> ETIMEDOUT INCERTO', async () => {
    await comServidor('trava-no-fim', async (srv) => {
        const r = await email.enviar('a@example.com', 'x', 'y', { timeoutMs: 600 });
        assert.equal(r.ok, false);
        assert.equal(r.codigo, 'ETIMEDOUT');
        assert.equal(r.certezaNaoSaiu, false, 'o corpo foi transmitido: pode ter sido aceito');
        assert.equal(srv.todas().length, 1, 'o servidor falso recebeu mesmo o corpo');
    });
});

test('conexão derrubada depois de enviar o corpo -> INCERTO (certezaNaoSaiu false)', async () => {
    await comServidor('cai-no-fim', async () => {
        const r = await email.enviar('a@example.com', 'x', 'y', { timeoutMs: 3000 });
        assert.equal(r.ok, false);
        assert.ok(['ECONNECTION', 'ESOCKET'].includes(r.codigo), `código: ${r.codigo}`);
        assert.equal(r.certezaNaoSaiu, false);
    });
});

test('servidor recusa a mensagem no fim (554, EMESSAGE) -> certezaNaoSaiu (recusa definitiva)', async () => {
    await comServidor('recusa-no-fim', async () => {
        const r = await email.enviar('a@example.com', 'x', 'y', { timeoutMs: 3000 });
        assert.equal(r.codigo, 'EMESSAGE');
        assert.equal(r.certezaNaoSaiu, true);
    });
});

test('classificarFalha: códigos de transporte desconhecidos depois de conectar são incertos; antes de conectar, certos', () => {
    for (const codigo of ['ETIMEDOUT', 'ESOCKET', 'ECONNECTION', 'EPROTOCOL', 'ESTREAM', undefined]) {
        assert.equal(email.classificarFalha(Object.assign(new Error('x'), { code: codigo }), true).certezaNaoSaiu, false, String(codigo));
        assert.equal(email.classificarFalha(Object.assign(new Error('x'), { code: codigo }), false).certezaNaoSaiu, true, String(codigo));
        assert.equal(email.classificarFalha(Object.assign(new Error('x'), { code: codigo }), null).certezaNaoSaiu, false, String(codigo));
    }
});

test('assertNaoAgente continua valendo (4 argumentos também)', async () => {
    const { rodarComoAgente } = require(R('utils/agenteContexto'));
    await assert.rejects(rodarComoAgente({ vendedorId: 'luke' }, () => email.enviar('a@example.com', 'x', 'y', { anexos: [] })), (e) => e && e.codigo === 'AGENTE_ACAO_PROIBIDA');
});
