// "Enviar nota por e-mail" (12/2026) — quem manda o e-mail é a FOCUS (POST /v2/nfe/REF/email), com a
// DANFE/XML dela. Plano e contrato: docs/nota-por-email/PLANO.md.
//
// Só nota do ambiente ATUAL, de venda/bonificação (ref `nf-<p|h>-`; a devolução `nfd-` fica de fora) e
// AUTORIZADA. O e-mail digitado NÃO é salvo no cadastro. O registro de quem enviou vai para `audit_logs`
// (alimenta a janela de envio e a linha do tempo do pedido).
const prisma = require('../config/database');
const focusNfe = require('./focusNfeService');

const ACAO_AUDITORIA = 'NFE_EMAIL';
const MAX_EMAILS = 10;
const MAX_CARACTERES = 254;
const TRAVA_MS = 60 * 1000;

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
            id: true, ref: true, status: true, numero: true, serie: true, pedidoId: true,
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

/** Linha do audit_logs → envio. Registro ilegível devolve null (é ignorado). */
function envioDoLog(log) {
    let d;
    try { d = JSON.parse(log.detalhes); } catch { return null; }
    if (!d || !Array.isArray(d.emails)) return null;
    return {
        logId: log.id, notaId: d.notaId || null, numero: d.numero ?? null, emails: d.emails.map(String),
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

/** Dados da janela "Enviar nota por e-mail". `envios` vem do mais NOVO para o mais antigo. */
async function dadosParaEnvio(notaId) {
    const nota = await notaEnviavel(notaId);
    let envios = [];
    try {
        envios = (await listarEnviosDoPedido(prisma, nota.pedidoId))
            .filter((e) => e.notaId === nota.id)
            .reverse()
            .map((e) => ({ quando: e.quando, quemNome: e.quemNome, emails: e.emails }));
    } catch (e) {
        console.error('[NotaEmail] falha ao ler os envios anteriores (segue sem):', e.message);
    }
    return {
        nota: { id: nota.id, numero: nota.numero ?? null, serie: nota.serie ?? null },
        emailCadastro: String(nota.pedido?.cliente?.Email || '').trim() || null,
        envios,
    };
}

async function enviar(notaId, textoEmails, usuario) {
    const emails = lerEmails(textoEmails);
    const nota = await notaEnviavel(notaId);

    // Marcada ANTES de chamar a Focus (sem await no meio): duas requisições juntas viram uma chamada só.
    const chave = `${nota.id}|${emails.map((e) => e.toLowerCase()).sort().join(',')}`;
    travar(chave);

    let resposta;
    try {
        resposta = await focusNfe.enviarEmail(nota.ref, emails);
    } catch (e) {
        console.error(`[NotaEmail] falha ao chamar a Focus (nota ${nota.id}, ref ${nota.ref}): ${e.name}: ${e.message}`);
        // Nada saiu daqui (agente barrado ou token não configurado): libera para tentar de novo.
        if (e.codigo === 'AGENTE_ACAO_PROIBIDA') { travas.delete(chave); throw new ErroNotaEmail(403, e.message); }
        if (/^Token Focus NFe/.test(e.message)) { travas.delete(chave); throw new ErroNotaEmail(502, MSG.recusado); }
        // Timeout/queda de rede: o e-mail PODE ter saído — a trava fica.
        throw new ErroNotaEmail(502, MSG.semConfirmacao);
    }

    const { httpStatus, data } = resposta;
    if (httpStatus < 200 || httpStatus >= 300) {
        console.error(`[NotaEmail] Focus recusou o envio (nota ${nota.id}, ref ${nota.ref}): HTTP ${httpStatus}, codigo ${data?.codigo || '-'}`);
        // 502/503/504 = problema de gateway: a Focus pode ter processado e o e-mail pode ter saído — a trava fica.
        if (httpStatus === 502 || httpStatus === 503 || httpStatus === 504) throw new ErroNotaEmail(502, MSG.semConfirmacao);
        travas.delete(chave); // a Focus respondeu com erro: dá para tentar de novo
        if (data?.codigo === 'nfe_nao_autorizada') throw new ErroNotaEmail(400, MSG.naoAutorizada);
        throw new ErroNotaEmail(502, MSG.recusado);
    }

    // Registro de quem mandou para quem. O e-mail já saiu: falha aqui NUNCA vira erro na tela.
    try {
        await prisma.auditLog.create({
            data: {
                acao: ACAO_AUDITORIA,
                entidade: 'Pedido',
                entidadeId: nota.pedidoId,
                detalhes: JSON.stringify({ notaId: nota.id, numero: nota.numero ?? null, emails }),
                usuarioId: usuario.id,
                usuarioNome: usuario.nome || usuario.login || '-',
            },
        });
    } catch (e) {
        console.error(`[NotaEmail] e-mail da nota ${nota.id} aceito pela Focus, mas o registro falhou:`, e.message);
    }

    return { ok: true, emails };
}

module.exports = {
    ACAO_AUDITORIA, MSG, ErroNotaEmail,
    lerEmails, dadosParaEnvio, enviar, listarEnviosDoPedido,
};
