// "Enviar nota por e-mail" (12/2026). Plano e contrato: docs/nota-por-email/PLANO.md e PLANO-remetente-proprio.md.
//
// Caminho 1 (preferido, `via: 'SMTP'`): sai do NOSSO e-mail (app_configs.email_config, o mesmo SMTP da Régua de
// Cobrança), com texto nosso e a NOSSA DANFE (PDF) + o XML em anexo. Respostas do cliente caem no próprio remetente.
// Caminho 2 (`via: 'FOCUS'`): a Focus manda (POST /v2/nfe/REF/email), com o remetente e o PDF dela.
// Cai para a Focus SÓ quando é certo que o nosso e-mail não saiu (SMTP desligado, anexo que não monta, conexão/
// senha/remetente recusados). Se o envio por SMTP ficou incerto (timeout, queda no meio), NÃO tenta a Focus —
// o cliente poderia receber a nota em dobro — e responde "não deu para confirmar" mantendo a trava de 60 s.
//
// Só nota do ambiente ATUAL, de venda/bonificação (ref `nf-<p|h>-`; a devolução `nfd-` fica de fora) e
// AUTORIZADA. O e-mail digitado NÃO é salvo no cadastro. O registro de quem enviou vai para `audit_logs`
// (alimenta a janela de envio e a linha do tempo do pedido).
const prisma = require('../config/database');
const focusNfe = require('./focusNfeService');
const emailService = require('./emailService');

const ACAO_AUDITORIA = 'NFE_EMAIL';
const MAX_EMAILS = 10;
const MAX_CARACTERES = 254;
const TRAVA_MS = 60 * 1000;
// Anexo é grande (PDF + XML): 45 s no SMTP, contra os 20 s do e-mail simples da Régua.
const TIMEOUT_SMTP_MS = Number(process.env.NOTA_EMAIL_SMTP_TIMEOUT_MS) > 0 ? Number(process.env.NOTA_EMAIL_SMTP_TIMEOUT_MS) : 45000;
const MAX_ANEXOS_BYTES = 10 * 1024 * 1024; // Gmail aceita 25 MB no total; a gente fica bem abaixo
const NOME_EMPRESA = 'Hardt Doces e Salgados';
const LINK_CONSULTA_SEFAZ = 'https://www.nfe.fazenda.gov.br/portal/consulta.aspx';

const FORMATO_EMAIL = /^[^\s@,;<>()[\]"\\:/]+@(?:[^\s@,;<>()[\]"\\:/.]+\.)+[^\s@,;<>()[\]"\\:/.]{2,}$/;

const MSG = {
    vazio: 'Digite pelo menos um e-mail.',
    muitos: `No máximo ${MAX_EMAILS} e-mails por envio.`,
    naoAutorizada: 'Só dá para enviar nota autorizada pela SEFAZ.',
    naoEncontrada: 'Nota não encontrada.',
    especial: 'Pedido especial não tem nota fiscal.',
    repetido: 'Essa nota acabou de ser enviada para esse e-mail. Espere 1 minuto.',
    semConfirmacao: 'Não deu para confirmar o envio. Espere 1 minuto antes de tentar de novo.',
    recusado: 'O serviço de nota fiscal não aceitou o envio agora. Tente de novo em alguns minutos.',
    enderecoRecusado: 'O servidor de e-mail recusou o endereço. Confira se ele está escrito certo e tente de novo.',
};

/** Erro com a mensagem pronta para a tela. O status é SEMPRE nosso, nunca o da Focus (401 dela deslogaria o usuário). */
class ErroNotaEmail extends Error {
    constructor(status, mensagem) {
        super(mensagem);
        this.name = 'ErroNotaEmail';
        this.status = status;
    }
}

/** "a@x.com; b@y.com" → lista limpa, sem repetidos (ignorando maiúsculas). Lança ErroNotaEmail. */
function lerEmails(texto) {
    const partes = (typeof texto === 'string' ? texto : '').split(/[\s,;]+/).filter(Boolean);
    const porChave = new Map();
    for (const e of partes) if (!porChave.has(e.toLowerCase())) porChave.set(e.toLowerCase(), e);
    const emails = [...porChave.values()];
    if (!emails.length) throw new ErroNotaEmail(400, MSG.vazio);
    const invalido = emails.find((e) => e.length > MAX_CARACTERES || !FORMATO_EMAIL.test(e));
    if (invalido) {
        const mostrado = invalido.length > 80 ? `${invalido.slice(0, 77)}...` : invalido;
        throw new ErroNotaEmail(400, `E-mail inválido: ${mostrado}.`);
    }
    if (emails.length > MAX_EMAILS) throw new ErroNotaEmail(400, MSG.muitos);
    return emails;
}

// ── trava de clique repetido (memória do processo; zera no deploy) ───────────
const travas = new Map(); // chave → expira em (ms)

/** O envio virou INCERTO (pode ter saído): a partir de AGORA valem mais 60 s — o tempo gasto na DANFE/SMTP não come a trava. */
function renovarTrava(chave) {
    travas.set(chave, Date.now() + TRAVA_MS);
}

function travar(chave) {
    const agora = Date.now();
    for (const [k, expira] of travas) if (expira <= agora) travas.delete(k);
    if (travas.has(chave)) throw new ErroNotaEmail(409, MSG.repetido);
    travas.set(chave, agora + TRAVA_MS);
}

/** A nota que pode ser enviada: existe, é do ambiente atual (venda/bonificação) e está autorizada. */
async function notaEnviavel(notaId) {
    const nota = await prisma.notaFiscalApp.findUnique({
        where: { id: notaId },
        select: {
            id: true, ref: true, status: true, numero: true, serie: true, pedidoId: true, chave: true,
            pedido: { select: { especial: true, cliente: { select: { Email: true } } } },
        },
    });
    const prefixo = `nf-${focusNfe.ambiente() === 'producao' ? 'p' : 'h'}-`;
    if (!nota || !String(nota.ref || '').startsWith(prefixo)) throw new ErroNotaEmail(404, MSG.naoEncontrada);
    // Pedido especial nunca tem nota fiscal: recusa aqui (vale para a janela e para o envio) sem chegar na Focus.
    if (nota.pedido?.especial) throw new ErroNotaEmail(400, MSG.especial);
    if (nota.status !== 'AUTORIZADO') throw new ErroNotaEmail(400, MSG.naoAutorizada);
    return nota;
}

/** Registros antigos não têm `via`: eram todos da Focus. */
function viaDoRegistro(d) {
    return d && d.via === 'SMTP' ? 'SMTP' : 'FOCUS';
}

/** Linha do audit_logs → envio. Registro ilegível devolve null (é ignorado). */
function envioDoLog(log) {
    let d;
    try { d = JSON.parse(log.detalhes); } catch { return null; }
    if (!d || !Array.isArray(d.emails)) return null;
    return {
        logId: log.id, notaId: d.notaId || null, numero: d.numero ?? null, emails: d.emails.map(String),
        via: viaDoRegistro(d), remetente: d.remetente || null,
        quando: log.createdAt, quemId: log.usuarioId || null, quemNome: log.usuarioNome || null,
    };
}

/** Envios por e-mail já registrados no pedido, do mais antigo para o mais novo. */
async function listarEnviosDoPedido(db, pedidoId) {
    const logs = await db.auditLog.findMany({
        where: { acao: ACAO_AUDITORIA, entidade: 'Pedido', entidadeId: pedidoId },
        orderBy: { createdAt: 'asc' },
        select: { id: true, detalhes: true, usuarioId: true, usuarioNome: true, createdAt: true },
    });
    return logs.map(envioDoLog).filter(Boolean);
}

/** O SMTP da Hardt está ligado e completo? (O mesmo cadastro da Régua; a senha nunca sai daqui.) */
function smtpPronto(cfg) {
    return !!(cfg && cfg.ativo && cfg.host && cfg.user && cfg.pass);
}
const remetenteDe = (cfg) => String(cfg.from || cfg.user || '').trim() || null;

/** `{ proprio, remetente }` para a janela avisar "Sai de: atendimento@...". Falha ao ler config = usa a Focus. */
async function canalDeEnvio() {
    try {
        const cfg = await emailService.carregarConfig();
        return smtpPronto(cfg) ? { proprio: true, remetente: remetenteDe(cfg) } : { proprio: false, remetente: null };
    } catch (e) {
        console.error('[NotaEmail] falha ao ler a config de e-mail (segue como e-mail padrão):', e.message);
        return { proprio: false, remetente: null };
    }
}

/** Dados da janela "Enviar nota por e-mail". `envios` vem do mais NOVO para o mais antigo. */
async function dadosParaEnvio(notaId) {
    const nota = await notaEnviavel(notaId);
    let envios = [];
    try {
        envios = (await listarEnviosDoPedido(prisma, nota.pedidoId))
            .filter((e) => e.notaId === nota.id)
            .reverse()
            .map((e) => ({ quando: e.quando, quemNome: e.quemNome, emails: e.emails, via: e.via }));
    } catch (e) {
        console.error('[NotaEmail] falha ao ler os envios anteriores (segue sem):', e.message);
    }
    return {
        nota: { id: nota.id, numero: nota.numero ?? null, serie: nota.serie ?? null },
        emailCadastro: String(nota.pedido?.cliente?.Email || '').trim() || null,
        envios,
        canal: await canalDeEnvio(),
    };
}

// ── e-mail nosso: assunto, corpo e anexos ────────────────────────────────────
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const tag = (xml, nome) => (xml.match(new RegExp(`<${nome}>([^<]*)</${nome}>`)) || [])[1] || null;

/** Número, série, valor e chave: do XML autorizado (nunca de campo digitado); o cadastro da nota cobre o que faltar. */
function dadosDaNota(nota, xml) {
    const vNF = tag(xml, 'vNF');
    const chave = String(tag(xml, 'chNFe') || (xml.match(/Id="NFe(\d{44})"/) || [])[1] || nota.chave || '').replace(/\D/g, '');
    return {
        numero: tag(xml, 'nNF') || (nota.numero != null ? String(nota.numero) : null),
        serie: tag(xml, 'serie') || (nota.serie != null ? String(nota.serie) : null),
        valor: vNF && Number.isFinite(Number(vNF)) ? Number(vNF).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/ /g, ' ') : null,
        chave: chave.length === 44 ? chave : null,
    };
}

/** Texto do e-mail (versão texto e HTML). Só diz o que é verdade: número/série, valor, link da SEFAZ e os anexos. */
function montarMensagem(d) {
    const nota = `nota fiscal eletrônica (NF-e) nº ${d.numero || '-'}${d.serie ? `, série ${d.serie}` : ''}`;
    const linhas = [
        'Olá!',
        `Segue a ${nota}, do seu pedido na ${NOME_EMPRESA}${d.valor ? `, no valor de ${d.valor}` : ''}.`,
        'A DANFE (em PDF) e o XML da nota seguem em anexo a este e-mail.',
        `Para conferir a autenticidade da nota, consulte a chave de acesso no portal da SEFAZ: ${LINK_CONSULTA_SEFAZ}`,
        ...(d.chave ? [`Chave de acesso: ${d.chave}`] : []),
        NOME_EMPRESA,
    ];
    const html = '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222;line-height:1.5">'
        + linhas.map((l, i) => (i === linhas.length - 1
            ? `<p style="margin:16px 0 0"><strong>${esc(l)}</strong></p>`
            : `<p style="margin:0 0 12px">${esc(l).replace(LINK_CONSULTA_SEFAZ, `<a href="${LINK_CONSULTA_SEFAZ}">${LINK_CONSULTA_SEFAZ}</a>`)}</p>`)).join('')
        + '</div>';
    return {
        assunto: `NF-e nº ${d.numero || '-'}${d.serie ? `, série ${d.serie}` : ''} — ${NOME_EMPRESA}`,
        texto: linhas.join('\n\n'),
        html,
    };
}

/** Monta XML + PDF (a NOSSA DANFE). Qualquer falha lança: nada foi enviado, o chamador cai para a Focus. */
async function montarAnexos(nota) {
    const xml = String(await require('./xmlNfeService').obterXmlNotaApp(nota.id) || '');
    if (!/<nfeProc|<NFe/.test(xml)) throw new Error('XML da nota não está disponível.');
    const dados = dadosDaNota(nota, xml);
    const pdf = await require('./danfePdfService').gerarDanfePdf(xml, dados.chave || nota.chave, { notaAppId: nota.id });
    // Só dígitos do número (vira nome de arquivo); se não sobrar nada, cai no id da nota (também só dígitos/letras seguras).
    const nome = String(dados.numero || nota.numero || '').replace(/\D/g, '') || String(nota.id).replace(/[^A-Za-z0-9_-]/g, '') || 'nota';
    const anexos = [
        { filename: `DANFE-NFe-${nome}.pdf`, content: pdf, contentType: 'application/pdf' },
        { filename: `nfe-${nome}.xml`, content: Buffer.from(xml, 'utf8'), contentType: 'application/xml' },
    ];
    return { anexos, dados, bytes: pdf.length + Buffer.byteLength(xml, 'utf8') };
}

const SEM_ENVIO_SMTP = Symbol('semEnvioSmtp');

/**
 * Tenta o nosso e-mail. Devolve:
 *  - `{ via: 'SMTP', remetente, aviso? }` enviado;
 *  - `{ [SEM_ENVIO_SMTP]: true, motivo }` certeza de que NADA saiu → o chamador usa a Focus;
 * ou LANÇA ErroNotaEmail (endereço recusado = 400 e libera a trava; envio incerto = 502 e a trava fica).
 */
async function tentarSmtp(nota, emails, chaveTrava) {
    let cfg;
    try { cfg = await emailService.carregarConfig(); } catch { cfg = {}; }
    if (!smtpPronto(cfg)) return { [SEM_ENVIO_SMTP]: true, motivo: 'smtp_inativo' };

    let montado;
    try {
        montado = await montarAnexos(nota);
    } catch (e) {
        console.error(`[NotaEmail] não consegui montar a DANFE/XML da nota ${nota.id} (usa o e-mail padrão):`, e.message);
        return { [SEM_ENVIO_SMTP]: true, motivo: 'anexo_falhou' };
    }
    if (montado.bytes > MAX_ANEXOS_BYTES) {
        console.error(`[NotaEmail] anexos da nota ${nota.id} passam de 10 MB (${montado.bytes} bytes): usa o e-mail padrão.`);
        return { [SEM_ENVIO_SMTP]: true, motivo: 'anexo_grande' };
    }

    const remetente = remetenteDe(cfg);
    const msg = montarMensagem(montado.dados);
    let r;
    try {
        r = await emailService.enviar(emails, msg.assunto, msg.html, {
            texto: msg.texto, replyTo: remetente || undefined, anexos: montado.anexos, timeoutMs: TIMEOUT_SMTP_MS,
        });
    } catch (e) {
        // Agente de IA barrado dentro do emailService: nada saiu, libera.
        if (e.codigo === 'AGENTE_ACAO_PROIBIDA') { travas.delete(chaveTrava); throw new ErroNotaEmail(403, e.message); }
        throw e;
    }

    if (r.ok) {
        const recusados = (r.recusados || []).filter(Boolean);
        // Quem de fato recebeu o envelope: os ACEITOS pelo servidor (se ele não informou, vale o que pedimos menos os recusados).
        const minusculo = (e) => String(e).toLowerCase();
        const recusadosMin = new Set(recusados.map(minusculo));
        // Mantém a grafia e a ordem digitadas (o servidor pode devolver em minúsculas).
        const aceitosMin = new Set((r.aceitos || []).filter(Boolean).map(minusculo));
        let aceitos = aceitosMin.size
            ? emails.filter((e) => aceitosMin.has(minusculo(e)))
            : emails.filter((e) => !recusadosMin.has(minusculo(e)));
        if (!aceitos.length) aceitos = emails;
        return {
            via: 'SMTP', remetente, aceitos, recusados,
            aviso: recusados.length ? `Não foi para: ${recusados.join(', ')} (o servidor de e-mail recusou o endereço).` : undefined,
        };
    }
    console.error(`[NotaEmail] SMTP não enviou a nota ${nota.id}: ${r.codigo || '-'} (certezaNaoSaiu=${!!r.certezaNaoSaiu})`);
    if (r.destinatarioRecusado) { travas.delete(chaveTrava); throw new ErroNotaEmail(400, MSG.enderecoRecusado); }
    if (r.certezaNaoSaiu) return { [SEM_ENVIO_SMTP]: true, motivo: `smtp_${String(r.codigo || 'erro').toLowerCase()}` };
    // Timeout/queda no meio do envio: o e-mail PODE ter saído. Não cai para a Focus e a trava fica (renovada: 60 s a partir de agora).
    renovarTrava(chaveTrava);
    throw new ErroNotaEmail(502, MSG.semConfirmacao);
}

/** Pede à Focus que mande (caminho antigo, inalterado). Lança ErroNotaEmail em qualquer falha. */
async function enviarPelaFocus(nota, emails, chave) {
    let resposta;
    try {
        resposta = await focusNfe.enviarEmail(nota.ref, emails);
    } catch (e) {
        console.error(`[NotaEmail] falha ao chamar a Focus (nota ${nota.id}, ref ${nota.ref}): ${e.name}: ${e.message}`);
        // Nada saiu daqui (agente barrado ou token não configurado): libera para tentar de novo.
        if (e.codigo === 'AGENTE_ACAO_PROIBIDA') { travas.delete(chave); throw new ErroNotaEmail(403, e.message); }
        if (/^Token Focus NFe/.test(e.message)) { travas.delete(chave); throw new ErroNotaEmail(502, MSG.recusado); }
        // Timeout/queda de rede: o e-mail PODE ter saído — a trava fica (renovada: 60 s a partir de agora).
        renovarTrava(chave);
        throw new ErroNotaEmail(502, MSG.semConfirmacao);
    }

    const { httpStatus, data } = resposta;
    if (httpStatus < 200 || httpStatus >= 300) {
        console.error(`[NotaEmail] Focus recusou o envio (nota ${nota.id}, ref ${nota.ref}): HTTP ${httpStatus}, codigo ${data?.codigo || '-'}`);
        // 502/503/504 = problema de gateway: a Focus pode ter processado e o e-mail pode ter saído — a trava fica.
        if (httpStatus === 502 || httpStatus === 503 || httpStatus === 504) { renovarTrava(chave); throw new ErroNotaEmail(502, MSG.semConfirmacao); }
        travas.delete(chave); // a Focus respondeu com erro: dá para tentar de novo
        if (data?.codigo === 'nfe_nao_autorizada') throw new ErroNotaEmail(400, MSG.naoAutorizada);
        throw new ErroNotaEmail(502, MSG.recusado);
    }
}

async function enviar(notaId, textoEmails, usuario) {
    const emails = lerEmails(textoEmails);
    const nota = await notaEnviavel(notaId);

    // Marcada ANTES de qualquer envio (sem await no meio): duas requisições juntas viram um envio só.
    const chave = `${nota.id}|${emails.map((e) => e.toLowerCase()).sort().join(',')}`;
    travar(chave);

    let via;
    let remetente = null;
    let aviso;
    let motivoFallback = null;
    let destinatarios = emails; // Focus: os pedidos; SMTP: só os aceitos pelo servidor
    let recusados = [];
    const smtp = await tentarSmtp(nota, emails, chave);
    if (smtp[SEM_ENVIO_SMTP]) {
        motivoFallback = smtp.motivo;
        await enviarPelaFocus(nota, emails, chave);
        via = 'FOCUS';
    } else {
        via = 'SMTP';
        remetente = smtp.remetente;
        aviso = smtp.aviso;
        destinatarios = smtp.aceitos;
        recusados = smtp.recusados;
    }

    // Registro de quem mandou, para quem e por qual caminho. O e-mail já saiu: falha aqui NUNCA vira erro na tela.
    try {
        const detalhes = { notaId: nota.id, numero: nota.numero ?? null, emails: destinatarios, via };
        if (recusados.length) detalhes.recusados = recusados;
        if (remetente) detalhes.remetente = remetente;
        if (motivoFallback) detalhes.motivoFallback = motivoFallback;
        await prisma.auditLog.create({
            data: {
                acao: ACAO_AUDITORIA,
                entidade: 'Pedido',
                entidadeId: nota.pedidoId,
                detalhes: JSON.stringify(detalhes),
                usuarioId: usuario.id,
                usuarioNome: usuario.nome || usuario.login || '-',
            },
        });
    } catch (e) {
        console.error(`[NotaEmail] e-mail da nota ${nota.id} enviado (${via}), mas o registro falhou:`, e.message);
    }

    const resposta = { ok: true, emails: destinatarios, via };
    if (aviso) resposta.aviso = aviso;
    return resposta;
}

module.exports = {
    ACAO_AUDITORIA, MSG, ErroNotaEmail,
    lerEmails, dadosParaEnvio, enviar, listarEnviosDoPedido,
    viaDoRegistro, montarMensagem, dadosDaNota,
};
