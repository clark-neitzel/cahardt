// PDF da DANFE da venda, em Buffer, com a MESMA receita da DANFE que a equipe baixa/imprime
// (routes/notasFiscaisRoutes.js `/:id/danfe` e services/impressaoLoteService.js `pdfDanfe`):
// lib node-pdf-nfe (patch do projeto) + logo da Hardt. Gera no servidor, sem navegador.
//
// Usa o MESMO cache em disco da impressão em lote (`uploads/cache-fiscal/danfe-<chave>.pdf`, dentro do
// volume): a NF-e autorizada não muda, então o PDF anexado ao e-mail é idêntico ao já impresso.
// Só LEITURA do XML — não mexe em emissão nem em nota.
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
async function gerarDanfePdf(xml, chave) {
    const chaveLimpa = String(chave || '').replace(/\D/g, '');
    const nome = chaveLimpa ? `danfe-${chaveLimpa}.pdf` : null;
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

module.exports = { gerarDanfePdf, DIR_CACHE };
