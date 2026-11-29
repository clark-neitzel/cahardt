// AVISO DE ANDAMENTO no chat do Luke: quando uma solicitação LIGADA a uma conversa muda de estado (autorizada e executando, feita,
// recusada, erro, resultado incerto, expirada), grava uma mensagem de autor SISTEMA na conversa de quem pediu — para quem não é o
// dono (e não vê a aba Autorizações) saber o que está acontecendo. Contrato: docs/contrato-descricao-solicitacao.md (seção 3).
//
// Regras que NÃO podem quebrar:
//  - NUNCA lança: falha aqui jamais derruba nem desfaz a decisão/execução (quem chama usa try/catch por cima, e aqui também);
//  - roda DEPOIS da decisão/execução, fora de qualquer transação dela; a gravação da mensagem tem a SUA transação curta (com timeout);
//  - idempotente: uma mensagem por (conversa, solicitação+estado) — `chaveIdempotencia` = `sol:<id>:<status>` (com sufixo de repetição).
//    Chave de usuário/agente nunca colide: o chat sempre as grava com prefixo `u:`/`l:` (ver `lerChave` do chatLukeService);
//  - o texto/dados só levam o TÍTULO (rótulo), o nome de quem decidiu e a observação digitada por ele — nunca valor ou nome vindo do banco;
//  - NÃO cria evento `chat.mensagem` do webhook (mensagem do sistema nunca vai ao Luke: evita laço);
//  - sem conversa vinculada = não há chat a avisar: não faz nada;
//  - não importa o prisma: recebe `db` (o service de quem chama), para o teste injetar o mock.
const { rotuloOuPadrao } = require('../config/agenteRotulos');

const TIPO = 'STATUS_SOLICITACAO';
const STATUS_AVISADOS = ['EXECUTANDO', 'AUTORIZADA', 'RECUSADA', 'ERRO', 'ERRO_INDETERMINADO', 'EXPIRADA'];
const LOTE_VARREDURA = 200;
const JANELA_VARREDURA_MS = 60 * 60 * 1000; // a rede de segurança só avisa o que mudou na última hora (nunca despeja histórico antigo no chat)

const curto = (t, n) => { const s = String(t == null ? '' : t).replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

function tituloDe(s) {
    const d = s && s.descricao;
    return curto(d && typeof d === 'object' && d.titulo ? d.titulo : rotuloOuPadrao(s && s.chave), 160);
}

/** `desfecho` guardado → só { tipo, feitos?, falhas? } com números inteiros; qualquer outra coisa é ignorada (= TOTAL). */
function desfechoSeguro(d) {
    if (!d || typeof d !== 'object' || !['TOTAL', 'PARCIAL', 'NADA'].includes(d.tipo)) return null;
    const o = { tipo: d.tipo };
    if (Number.isInteger(d.feitos) && d.feitos >= 0) o.feitos = d.feitos;
    if (Number.isInteger(d.falhas) && d.falhas >= 0) o.falhas = d.falhas;
    return o;
}

/** Chave determinística: uma mensagem por solicitação+estado; repetição manual (ERRO_INDETERMINADO → repetir) ganha sufixo próprio. */
function chaveDe(s, status) {
    const rep = s.repetidoEm ? `:r${new Date(s.repetidoEm).getTime()}` : '';
    return `sol:${s.id}:${status}${rep}`;
}

/** { texto, dados } do aviso. `agora` = ISO (testes fixam). */
function montarAviso(s, status, agora = new Date().toISOString()) {
    const titulo = tituloDe(s);
    const automatica = s.decididoPorId === 'sistema';
    const repetiu = !!(s.repetidoEm && s.repetidoPorNome);
    const quem = status === 'EXECUTANDO' && repetiu ? curto(s.repetidoPorNome, 80) : (!automatica && s.decididoPorNome ? curto(s.decididoPorNome, 80) : null);
    const dados = { solicitacaoId: s.id, status, titulo, quando: agora };
    if (quem && status !== 'EXPIRADA') dados.porNome = quem;
    let texto;
    switch (status) {
        case 'EXECUTANDO':
            texto = repetiu ? `🔁 ${quem} mandou repetir: ${titulo}. O Luke está executando…` : `✅ ${quem || 'O dono'} autorizou: ${titulo}. O Luke está executando…`;
            break;
        case 'AUTORIZADA': {
            // 2xx não quer dizer "fez tudo": lote que fez só parte (ou nada) não pode virar "Feito ✓". Só números (N de M), nunca nome/valor.
            const df = desfechoSeguro(s.desfecho);
            if (df) dados.desfecho = df;
            if (df && df.tipo === 'NADA') texto = `⚠️ Nada foi feito: ${titulo}. A administração vai conferir.`;
            else if (df && df.tipo === 'PARCIAL') {
                const m = Number.isInteger(df.feitos) && Number.isInteger(df.falhas) ? ` — ${df.feitos} de ${df.feitos + df.falhas}` : '';
                texto = `⚠️ Feito em parte: ${titulo}${m}. A administração vai conferir o restante.`;
            } else texto = `✔️ Feito: ${titulo}.`;
            break;
        }
        case 'RECUSADA': {
            const obs = curto(s.observacaoDecisao, 200);
            if (obs) dados.observacao = obs;
            texto = `${automatica || !quem ? '🚫 O pedido foi recusado automaticamente' : `🚫 ${quem} recusou`}: ${titulo}.${obs ? ` Motivo: ${obs}` : ''}`;
            break;
        }
        case 'ERRO':
            // a mensagem de erro da rota NÃO vai para o chat: pode trazer nomes/valores do banco e quem lê é o usuário comum
            texto = `⚠️ Deu erro ao executar: ${titulo}. A administração vai conferir.`;
            break;
        case 'ERRO_INDETERMINADO':
            texto = `❓ Resultado incerto: ${titulo}. A administração vai conferir.`;
            break;
        case 'EXPIRADA':
            texto = `⌛ O pedido expirou sem decisão: ${titulo}.`;
            break;
        default:
            return null;
    }
    return { texto: curto(texto, 1000), dados };
}

/** Grava a mensagem (uma transação curta: mensagem + toque na conversa). Devolve true se criou, false se já existia. Lança só erro inesperado. */
async function gravar(db, conversaId, chave, aviso) {
    const ja = await db.chatLukeMensagem.findFirst({ where: { conversaId, chaveIdempotencia: chave }, select: { id: true } });
    if (ja) return false;
    try {
        await db.$transaction(async (tx) => {
            const m = await tx.chatLukeMensagem.create({
                data: {
                    conversaId, autor: 'SISTEMA', usuarioId: null, texto: aviso.texto, assunto: null, tipo: TIPO, dados: aviso.dados,
                    status: 'RESPONDIDO', chaveIdempotencia: chave,
                },
            });
            // `ultimaMensagemEm` + toque (@updatedAt): o polling do chat (por atualizadoEm) e a lista de conversas do agente percebem
            await tx.chatLukeConversa.update({ where: { id: conversaId }, data: { ultimaMensagemEm: m.criadoEm } });
        }, { timeout: 20000, maxWait: 10000 });
        return true;
    } catch (e) {
        if (e && e.code === 'P2002') return false; // outra instância gravou a mesma (conversa, chave) ao mesmo tempo
        throw e;
    }
}

/** Conversas (únicas) às quais as solicitações dadas estão ligadas: Map<solicitacaoId, Set<conversaId>>. */
async function conversasDe(db, solicitacaoIds) {
    const vinculos = await db.chatLukeMensagemSolicitacao.findMany({
        where: { solicitacaoId: { in: solicitacaoIds } },
        select: { solicitacaoId: true, mensagem: { select: { conversaId: true } } },
    });
    const mapa = new Map();
    for (const v of vinculos) {
        const cid = v.mensagem && v.mensagem.conversaId;
        if (!cid) continue;
        const set = mapa.get(v.solicitacaoId) || new Set();
        set.add(cid);
        mapa.set(v.solicitacaoId, set);
    }
    return mapa;
}

/** Avisa o chat de UMA solicitação no estado em que ela está. Nunca lança. Devolve { avisos } (mensagens criadas). */
async function avisar(db, solicitacao) {
    try {
        const s = solicitacao;
        if (!s || !s.id || !STATUS_AVISADOS.includes(s.status)) return { avisos: 0 };
        const conversas = (await conversasDe(db, [s.id])).get(s.id);
        if (!conversas || !conversas.size) return { avisos: 0 }; // sem chat vinculado: nada a avisar
        const aviso = montarAviso(s, s.status);
        if (!aviso) return { avisos: 0 };
        let n = 0;
        for (const cid of conversas) { if (await gravar(db, cid, chaveDe(s, s.status), aviso)) n += 1; }
        return { avisos: n };
    } catch (e) {
        console.error('[ChatLukeStatus] falha ao avisar o chat (a decisão/execução já foi efetivada):', e && e.message);
        return { avisos: 0, erro: true };
    }
}

/**
 * Rede de segurança (chamada pela varredura que já existe, a cada 15 s): para as solicitações em estado final dadas, cria o aviso
 * que faltar (expiradas, recusadas em massa, indeterminadas marcadas pelo servidor, falha pontual ao avisar). Nunca lança.
 */
async function varrer(db, linhas) {
    try {
        const corte = Date.now() - JANELA_VARREDURA_MS;
        const alvo = (linhas || [])
            .filter((s) => s && STATUS_AVISADOS.includes(s.status) && (!s.updatedAt || new Date(s.updatedAt).getTime() >= corte))
            .slice(0, LOTE_VARREDURA);
        if (!alvo.length) return { avisos: 0 };
        const mapa = await conversasDe(db, alvo.map((s) => s.id));
        const pares = [];
        for (const s of alvo) for (const cid of (mapa.get(s.id) || [])) pares.push({ s, cid, chave: chaveDe(s, s.status) });
        if (!pares.length) return { avisos: 0 };
        const existentes = await db.chatLukeMensagem.findMany({
            where: { chaveIdempotencia: { in: [...new Set(pares.map((p) => p.chave))] }, conversaId: { in: [...new Set(pares.map((p) => p.cid))] } },
            select: { conversaId: true, chaveIdempotencia: true },
        });
        const ja = new Set(existentes.map((m) => `${m.conversaId}|${m.chaveIdempotencia}`));
        let n = 0;
        for (const p of pares) {
            if (ja.has(`${p.cid}|${p.chave}`)) continue;
            try {
                const aviso = montarAviso(p.s, p.s.status);
                if (aviso && await gravar(db, p.cid, p.chave, aviso)) n += 1;
            } catch (e) { console.error('[ChatLukeStatus] varredura: falha ao gravar um aviso (tenta de novo no próximo ciclo):', e && e.message); }
        }
        return { avisos: n };
    } catch (e) {
        console.error('[ChatLukeStatus] varredura de avisos falhou:', e && e.message);
        return { avisos: 0, erro: true };
    }
}

module.exports = { desfechoSeguro, TIPO, STATUS_AVISADOS, chaveDe, montarAviso, avisar, varrer };
