const prisma = require('../config/database');
const { assertNaoAgente } = require('../utils/agenteContexto');

/**
 * Envio de e-mail via SMTP (nodemailer).
 * Config em app_configs chave 'email_config':
 * { ativo, host, port, secure, user, pass, from, fromName }
 * Ex.: Gmail => host smtp.gmail.com, port 465, secure true, pass = senha de app.
 */

let _cfgCache = null;
let _cfgCacheAt = 0;

async function carregarConfig() {
    if (_cfgCache && Date.now() - _cfgCacheAt < 30000) return _cfgCache;
    let cfg = {};
    try {
        const row = await prisma.appConfig.findUnique({ where: { key: 'email_config' } });
        cfg = row?.value || {};
    } catch (e) {
        console.error('[Email] Erro ao carregar config:', e.message);
    }
    _cfgCache = cfg;
    _cfgCacheAt = Date.now();
    return cfg;
}

function limparCacheConfig() {
    _cfgCache = null;
    _cfgCacheAt = 0;
}

/**
 * Códigos do nodemailer em que o servidor RECUSOU de forma explícita antes de a mensagem ser enviada
 * (senha errada, remetente/destinatário recusado, STARTTLS, comando DATA recusado). Provados em
 * tests/emailServiceNota.test.js com um SMTP falso.
 */
const CODIGOS_RECUSA_EXPLICITA = new Set(['EAUTH', 'EENVELOPE', 'EREQUIRETLS', 'ETLS']);

/**
 * `certezaNaoSaiu`: true SÓ quando é certo que a mensagem não foi entregue ao servidor.
 *  - nunca houve conversa com o servidor (conexão recusada, DNS, host fora do ar, timeout de conexão) → true;
 *  - recusa explícita antes do corpo (EAUTH, EENVELOPE, ETLS...) → true;
 *  - o servidor respondeu "não" ao FIM da mensagem (EMESSAGE com código 4xx/5xx) → true;
 *  - qualquer outra coisa (timeout/queda DEPOIS de conectar, socket fechado no meio) → false (pode ter saído).
 * Na dúvida é false: o chamador não deve tentar outro caminho, senão o destinatário recebe em dobro.
 */
function classificarFalha(error, conectou) {
    const codigo = error.code || 'ERRO';
    if (conectou === null) return { codigo, certezaNaoSaiu: false }; // sem acompanhamento da conversa: não dá para garantir
    if (!conectou) return { codigo, certezaNaoSaiu: true };
    if (CODIGOS_RECUSA_EXPLICITA.has(codigo)) return { codigo, certezaNaoSaiu: true };
    if (codigo === 'EMESSAGE' && (error.responseCode || error.command === 'MAIL FROM')) return { codigo, certezaNaoSaiu: true };
    return { codigo, certezaNaoSaiu: false };
}

function listaDeEnderecos(para) {
    return Array.isArray(para) ? para.map(String) : [String(para || '')];
}

/**
 * Envia um e-mail. Retorna { ok: true } ou { ok: false, motivo, codigo, certezaNaoSaiu }.
 * Nunca lança — quem chama decide o que fazer com a falha.
 *
 * 4º parâmetro OPCIONAL (sem ele o comportamento é o de sempre — Régua de Cobrança e testes de SMTP não mudam):
 *   { anexos: [{ filename, content, contentType }], replyTo, timeoutMs, texto }
 * Com ele, `para` pode ser uma lista de endereços. Sucesso devolve também `aceitos` e `recusados`.
 */
async function enviar(para, assunto, html, opcoes) {
    assertNaoAgente('EMAIL');
    const extra = opcoes && typeof opcoes === 'object' ? opcoes : null;
    const antes = (motivo, codigo) => ({ ok: false, motivo, codigo, certezaNaoSaiu: true });
    // Mensagem nunca vai para a tela/log com a senha: só host, código e destinatário.
    const progresso = { conectou: extra ? false : null }; // null = envio simples, sem acompanhamento
    try {
        const cfg = await carregarConfig();
        if (!cfg.ativo) return antes('Envio de e-mail desativado nas configurações', 'SMTP_INATIVO');
        if (!cfg.host || !cfg.user || !cfg.pass) return antes('SMTP não configurado (host/usuário/senha)', 'SMTP_INCOMPLETO');
        const enderecos = listaDeEnderecos(para);
        if (!enderecos.length || enderecos.some((e) => !/\S+@\S+\.\S+/.test(e))) return antes('E-mail do destinatário inválido', 'DESTINATARIO_INVALIDO');

        const nodemailer = require('nodemailer');
        const timeoutMs = extra && Number(extra.timeoutMs) > 0 ? Number(extra.timeoutMs) : null;
        const opcoesTransporte = {
            host: cfg.host,
            port: Number(cfg.port || 465),
            secure: cfg.secure !== false, // 465 = true; 587 = false (STARTTLS)
            auth: { user: cfg.user, pass: cfg.pass },
            connectionTimeout: timeoutMs ? Math.min(20000, timeoutMs) : 20000,
            socketTimeout: timeoutMs || 20000
        };
        if (timeoutMs) opcoesTransporte.greetingTimeout = Math.min(30000, timeoutMs);
        if (extra) {
            // Só o envio "novo" acompanha a conversa com o servidor, para saber se algo chegou a ser transmitido.
            // O registro guarda apenas o fato "o servidor falou", nunca o conteúdo (nem a senha).
            const marca = (entrada) => { if (entrada && (entrada.tnx === 'server' || entrada.tnx === 'client')) progresso.conectou = true; };
            const mudo = () => {};
            opcoesTransporte.transactionLog = true;
            opcoesTransporte.logger = { level: mudo, trace: mudo, debug: marca, info: marca, warn: mudo, error: mudo, fatal: mudo };
        }
        const transporter = nodemailer.createTransport(opcoesTransporte);

        const mensagem = {
            from: `"${cfg.fromName || 'Hardt Salgados'}" <${cfg.from || cfg.user}>`,
            to: Array.isArray(para) ? enderecos.join(', ') : para,
            subject: assunto,
            html
        };
        if (extra) {
            if (extra.texto) mensagem.text = extra.texto;
            if (extra.replyTo) mensagem.replyTo = extra.replyTo;
            if (Array.isArray(extra.anexos) && extra.anexos.length) mensagem.attachments = extra.anexos;
        }

        let info;
        if (timeoutMs) {
            // O socketTimeout do nodemailer é de INATIVIDADE; este teto cobre o envio inteiro.
            let timer;
            const teto = new Promise((_, rejeita) => {
                timer = setTimeout(() => {
                    const e = new Error('Tempo esgotado no envio de e-mail');
                    e.code = 'ETIMEDOUT';
                    rejeita(e);
                }, timeoutMs + 15000);
            });
            try { info = await Promise.race([transporter.sendMail(mensagem), teto]); }
            finally { clearTimeout(timer); try { transporter.close(); } catch (_) { /* já fechado */ } }
        } else {
            info = await transporter.sendMail(mensagem);
        }
        console.log(`[Email] Enviado para ${enderecos.join(', ')}: ${assunto}`);
        const resultado = { ok: true };
        if (extra) {
            resultado.aceitos = (info?.accepted || []).map(String);
            resultado.recusados = (info?.rejected || []).map(String);
        }
        return resultado;
    } catch (error) {
        const { codigo, certezaNaoSaiu } = classificarFalha(error, progresso.conectou);
        console.error(`[Email] Erro ao enviar (${codigo}, host ${_cfgCache?.host || '-'}):`, error.message);
        const resultado = { ok: false, motivo: error.message, codigo, certezaNaoSaiu };
        // Destinatário recusado pelo servidor (550 no RCPT): quem chama decide (a nota não cai para outro caminho).
        if (codigo === 'EENVELOPE' && error.command === 'RCPT TO' && Number(error.responseCode) >= 500) resultado.destinatarioRecusado = true;
        return resultado;
    }
}

/** Testa a conexão SMTP com as credenciais salvas (sem enviar nada). */
async function testarConexao() {
    assertNaoAgente('EMAIL');
    try {
        limparCacheConfig();
        const cfg = await carregarConfig();
        if (!cfg.host || !cfg.user || !cfg.pass) return { ok: false, motivo: 'SMTP não configurado (host/usuário/senha)' };
        const nodemailer = require('nodemailer');
        const transporter = nodemailer.createTransport({
            host: cfg.host,
            port: Number(cfg.port || 465),
            secure: cfg.secure !== false,
            auth: { user: cfg.user, pass: cfg.pass },
            connectionTimeout: 15000
        });
        await transporter.verify();
        return { ok: true };
    } catch (error) {
        return { ok: false, motivo: error.message };
    }
}

module.exports = { enviar, testarConexao, limparCacheConfig, carregarConfig, classificarFalha };
