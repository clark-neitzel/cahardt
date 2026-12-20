// PDF da DANFE da venda, em Buffer, com a MESMA receita da DANFE que a equipe baixa/imprime
// (routes/notasFiscaisRoutes.js `/:id/danfe` e services/impressaoLoteService.js `pdfDanfe`):
// lib node-pdf-nfe (patch do projeto) + logo da Hardt. Gera no servidor, sem navegador.
//
// Usa o MESMO cache em disco da impressão em lote (`uploads/cache-fiscal/danfe-<chave>.pdf`, dentro do
// volume): a NF-e autorizada não muda, então o PDF anexado ao e-mail é idêntico ao já impresso.
// Só LEITURA do XML — não mexe em emissão nem em nota.
//
// NT 2026.010 (layout novo do DANFE a partir de 01/12/2026: CRT no cabeçalho, bloco "Total do IBS/CBS/IS",
// NCM + cClassTrib + IBS/CBS por item): o nosso gerador (node-pdf-nfe) NÃO desenha isso. Decisão do dono (19/12/2026):
// TODA nota emitida PELO APP (qualquer NotaFiscalApp do ambiente do servidor: Simples ou regime normal, venda/devolução/
// bonificação) usa o PDF OFICIAL da Focus (`danfeOficialFocus`, cache `danfe-focus-<chave>.pdf`, que tem PRECEDÊNCIA sobre o
// antigo `danfe-<chave>.pdf`); se a Focus falhar (ou não tiver mais o PDF), cai no gerador próprio SEM gravar cache (para tentar
// a Focus de novo na próxima). Nota recebida (compras) e nota da era Conta Azul seguem 100% como antes.
// Nota CANCELADA: o PDF da Focus ganha a marca "CANCELADA" — nunca lê nem grava cache, sempre baixa o atual.
const fs = require('fs');
const path = require('path');

const DIR_CACHE = path.join(__dirname, '../uploads/cache-fiscal');
const PATH_LOGO = path.join(__dirname, '../assets/logo-danfe.png');

function lerCache(nome) {
    try {
        const arq = path.join(DIR_CACHE, nome);
        if (fs.existsSync(arq)) {
            const buf = fs.readFileSync(arq);
            if (buf.length > 0) return buf;
        }
    } catch (_) { /* cache é melhor esforço */ }
    return null;
}

// Grava em arquivo temporário e renomeia: quem lê nunca pega um PDF pela metade.
function gravarCache(nome, buffer) {
    const destino = path.join(DIR_CACHE, nome);
    const temporario = `${destino}.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`;
    try {
        fs.mkdirSync(DIR_CACHE, { recursive: true });
        fs.writeFileSync(temporario, buffer);
        fs.renameSync(temporario, destino);
    } catch (e) {
        try { fs.unlinkSync(temporario); } catch (_) { /* pode nem ter sido criado */ }
        console.error('[DanfePdf] não consegui gravar o cache (segue sem):', e.message);
    }
}

const ehPdf = (b) => Buffer.isBuffer(b) && b.length > 100 && b.slice(0, 5).equals(Buffer.from('%PDF-'));

/**
 * O PDF vindo da Focus abre de verdade? (cabeçalho `%PDF-` não basta: arquivo cortado/corrompido passaria e ficaria
 * preso no cache para sempre). Lança se não abrir — quem chama trata como falha DESTA nota (cai no gerador próprio).
 */
async function validarPdfAbre(buf) {
    try {
        const { PDFDocument } = require('pdf-lib');
        const doc = await PDFDocument.load(buf, { updateMetadata: false });
        if (doc.getPageCount() < 1) throw new Error('sem páginas');
    } catch (e) {
        throw new Error(`o PDF baixado da Focus está corrompido (${String(e.message || e).slice(0, 80)})`);
    }
}

// Tempo máximo de cada passo de rede com a Focus (consulta do caminho / download do PDF). Antes a consulta podia
// gastar até 30 s e o download 15 s por nota; no lote isso estourava o corte de 300 s do proxy.
const PRAZO_CONSULTA_MS = 8000;
const PRAZO_DOWNLOAD_MS = 12000;

/** Falha que afeta TODAS as notas (Focus fora do ar/lenta/recusando a chave) — o lote para de tentar a Focus. */
function ehFalhaGeralFocus(e) {
    if (!e) return false;
    if (e.name === 'TimeoutError' || e.name === 'AbortError' || e.code === 'FOCUS_PRAZO') return true;
    const msg = String(e.message || '');
    if (/fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network/i.test(msg)) return true;
    if (e.cause && /ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR/i.test(String(e.cause.code || ''))) return true;
    if (/HTTP (5\d\d|401|403|429)\b/.test(msg)) return true;
    if (/Token Focus NFe .* não configurado/.test(msg)) return true;
    return false;
}

function comPrazo(promessa, ms, rotulo) {
    let timer;
    const limite = new Promise((_, rej) => {
        timer = setTimeout(() => { const e = new Error(`${rotulo} passou de ${Math.round(ms / 1000)}s`); e.code = 'FOCUS_PRAZO'; rej(e); }, ms);
    });
    return Promise.race([promessa, limite]).finally(() => clearTimeout(timer));
}

/**
 * DANFE oficial da Focus para nota emitida pelo APP (qualquer regime/tipo, ambiente do servidor).
 * @param {{ xml?: string, chave?: string, nota?: object, notaAppId?: string,
 *           semRede?: boolean, prazoAte?: number }} p
 *   `nota` (NotaFiscalApp já carregada) ou `notaAppId`; sem nenhum dos dois procura pela chave (nota recebida não está lá).
 *   `semRede`: NÃO fala com a Focus (só lê o cache) — usado pelo lote depois da 1ª falha geral da Focus.
 *   `prazoAte`: instante (ms) a partir do qual não vale mais tentar a rede (orçamento de tempo do lote).
 * @returns {Promise<{ aplica: boolean, pdf: Buffer|null, falhaGeral?: boolean, pulouRede?: boolean }>}
 *   `aplica` = a nota exige o layout novo; `pdf` = o PDF da Focus (null se indisponível — o chamador cai no gerador próprio);
 *   `falhaGeral` = a Focus falhou por rede/timeout/5xx (vale para as demais notas do lote);
 *   `pulouRede` = nem tentou a rede (semRede ou orçamento esgotado);
 *   `semPdf` = a Focus respondeu mas não tem/entregou o PDF desta nota (404, sem caminho, arquivo inválido/corrompido) — reimprimir
 *   não resolve (o lote usa para escolher o texto do aviso). NUNCA lança.
 */
async function danfeOficialFocus({ xml = '', chave = '', nota = null, notaAppId = null, semRede = false, prazoAte = 0 } = {}) {
    try {
        const prisma = require('../config/database');
        const focusNfe = require('./focusNfeService');
        const chaveLimpa = String(chave || nota?.chave || '').replace(/\D/g, '');
        const SEL = { id: true, ref: true, ambiente: true, chave: true, status: true, caminhoDanfe: true, payloadEnviado: true };
        if (!nota) {
            if (notaAppId) nota = await prisma.notaFiscalApp.findUnique({ where: { id: notaAppId }, select: SEL });
            else if (chaveLimpa) nota = await prisma.notaFiscalApp.findFirst({ where: { chave: chaveLimpa }, select: SEL });
        }
        // Decisão do dono (19/12/2026): o layout novo (NT 2026.010) vale para TODA nota emitida pelo app — Simples ou
        // regime normal, venda/devolução/bonificação —, ou seja, qualquer NotaFiscalApp DO AMBIENTE deste servidor.
        // Nota recebida (compras) e nota que não está em `notas_fiscais_app` (era Conta Azul) seguem no gerador próprio.
        if (!nota) return { aplica: false, pdf: null };
        if (nota.ambiente && nota.ambiente !== focusNfe.ambiente()) {
            // nota de homologação num servidor de produção (ou o inverso): a Focus deste ambiente não a conhece
            return { aplica: false, pdf: null };
        }

        // Só AUTORIZADA e CANCELADA têm DANFE; processando/erro/denegada não: nem tenta a rede (o gerador próprio decide).
        if (!['AUTORIZADO', 'CANCELADO'].includes(nota.status)) return { aplica: true, pdf: null, pulouRede: true };

        const chaveNota = chaveLimpa || String(nota.chave || '').replace(/\D/g, '');
        // Nota cancelada: o PDF da Focus ganha a marca de cancelada depois do cancelamento (ver docs). O cache só vale
        // para nota AUTORIZADA — cancelada nunca lê nem grava, e baixa sempre o PDF atual.
        const usaCache = nota.status !== 'CANCELADO';
        const nome = (chaveNota && usaCache) ? `danfe-focus-${chaveNota}.pdf` : null;
        if (nome) {
            const doCache = lerCache(nome);
            if (ehPdf(doCache)) return { aplica: true, pdf: doCache };
        }
        if (semRede) return { aplica: true, pdf: null, pulouRede: true };
        if (prazoAte && Date.now() >= prazoAte) return { aplica: true, pdf: null, pulouRede: true };
        // Respeita o que sobra do orçamento do lote em cada passo de rede
        const resta = () => (prazoAte ? Math.max(1000, prazoAte - Date.now()) : Infinity);
        let caminho = nota.caminhoDanfe;
        if (!caminho) {
            const { httpStatus, data } = await comPrazo(focusNfe.consultar(nota.ref), Math.min(PRAZO_CONSULTA_MS, resta()), 'consulta à Focus');
            if (httpStatus >= 500 || httpStatus === 401 || httpStatus === 403 || httpStatus === 429) throw new Error(`consulta à Focus: HTTP ${httpStatus}`);
            caminho = data?.caminho_danfe;
            if (!caminho) throw new Error('a Focus ainda não devolveu o caminho do DANFE');
        }
        const limite = Math.min(PRAZO_DOWNLOAD_MS, resta());
        const pdf = await comPrazo(focusNfe.baixarArquivo(caminho, { timeoutMs: limite }), limite + 500, 'download do DANFE');
        if (!ehPdf(pdf)) throw new Error('o arquivo baixado da Focus não é um PDF');
        await validarPdfAbre(pdf); // corrompido → lança aqui: não cacheia e o catch abaixo devolve pdf:null
        if (nome) gravarCache(nome, pdf);
        return { aplica: true, pdf };
    } catch (e) {
        const geral = ehFalhaGeralFocus(e);
        console.warn(`[DanfePdf] DANFE da Focus indisponível (${e.message}) — usando o gerador próprio desta vez.`);
        return { aplica: true, pdf: null, falhaGeral: geral, semPdf: !geral };
    }
}

function docParaBuffer(doc) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        doc.on('data', (c) => chunks.push(c));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });
}

/**
 * @param {string} xml   XML autorizado (nfeProc)
 * @param {string} chave chave de acesso (só usada para o nome do cache; vazia = sem cache)
 * @returns {Promise<Buffer>} PDF da DANFE. Lança erro se o PDF não puder ser gerado.
 */
async function gerarDanfePdf(xml, chave, { notaAppId = null, nota = null } = {}) {
    const chaveLimpa = String(chave || '').replace(/\D/g, '');
    const focus = await danfeOficialFocus({ xml, chave: chaveLimpa, nota, notaAppId });
    if (focus.pdf) return focus.pdf;
    // Nota de regime normal sem o PDF da Focus (falha de rede): gerador próprio, mas SEM gravar `danfe-<chave>.pdf` —
    // senão esse PDF sem o layout novo ficaria preso no cache e a Focus nunca mais seria tentada.
    const nome = (chaveLimpa && !focus.aplica) ? `danfe-${chaveLimpa}.pdf` : null;
    if (nome) {
        const doCache = lerCache(nome);
        if (doCache) return doCache;
    }
    const { gerarPDF } = require('@alexssmusica/node-pdf-nfe');
    const doc = await gerarPDF(xml, fs.existsSync(PATH_LOGO) ? { pathLogo: PATH_LOGO } : {});
    const buf = await docParaBuffer(doc);
    if (!buf || !buf.length || !buf.slice(0, 5).equals(Buffer.from('%PDF-'))) throw new Error('A DANFE gerada não é um PDF válido.');
    if (nome) gravarCache(nome, buf);
    return buf;
}

module.exports = { gerarDanfePdf, danfeOficialFocus, ehFalhaGeralFocus, DIR_CACHE };
