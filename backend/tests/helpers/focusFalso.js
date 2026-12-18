// FOCUS FALSA — para testar localmente sem falar com a Focus e sem disparar e-mail. NUNCA é carregada em produção.
//
// Subir o backend local:
//   FOCUS_NFE_AMBIENTE=homologacao FOCUS_NFE_TOKEN_HOMOLOGACAO=falso JWT_SECRET=teste-local-claude \
//     node -r ./tests/helpers/focusFalso.js index.js
//
// Troca o `fetch` global SÓ para *.focusnfe.com.br (nada sai da máquina); o resto segue normal.
// Cada chamada é impressa no console e gravada (uma por linha, JSON) em FOCUS_FALSO_LOG
// (padrão: <pasta temporária>/focus-falso.jsonl). O token não é gravado.
//
// POST /v2/nfe/REF/email responde conforme o destinatário (usar só @example.com):
//   naoautorizada@example.com → 400 nfe_nao_autorizada
//   erro@example.com          → 500
//   gateway@example.com       → 504 (gateway: o e-mail PODE ter saído; o serviço mantém a trava)
//   token@example.com         → 401 em HTML (como a Focus real)
//   demora@example.com        → timeout (sem resposta)
//   qualquer outro            → 200
// A resposta leva FOCUS_FALSO_ATRASO_MS (padrão 2000). GET /v2/nfe/* → processando_autorizacao.
// Qualquer outra chamada (emitir, cancelar, carta de correção...) é recusada.
//
// Com FOCUS_FALSO_EMITIR=1 (testes/QA da devolução a fornecedor) a emissão é simulada:
//   POST /v2/nfe?ref=     → 202 processando_autorizacao
//   GET  /v2/nfe/REF      → autorizado (nº/série/chave falsos); 404 se a ref nunca foi enviada a este processo
//   DELETE /v2/nfe/REF    → cancelado
//   GET  /arquivos_falsos → o XML da fixture da Seara (serve para testar DANFE/XML na tela)
// Palavras no motivo (informações complementares) para exercitar os caminhos de erro:
//   RECUSAR → 422 na emissão · REJEITAR → a SEFAZ rejeita na consulta · DEMORAR → fica processando
//   TIMEOUT → o envio não responde (a ref não chega à Focus)
//   QUEDA   → a Focus recebe a nota e a conexão cai antes da resposta ser lida (TypeError 'terminated')
// Reenviar uma ref que a Focus já tem (sem rejeição nem cancelamento) → 422, como a Focus real.
const fs = require('fs');
const os = require('os');
const path = require('path');

const ARQUIVO = process.env.FOCUS_FALSO_LOG || path.join(os.tmpdir(), 'focus-falso.jsonl');
const chamadas = [];
const fetchOriginal = global.fetch;

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const json = (status, corpo) => new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });

function ehFocus(url) {
    return url.hostname === 'focusnfe.com.br' || url.hostname.endsWith('.focusnfe.com.br');
}

const emitidas = new Map(); // ref -> { nota, numero, cancelada } (só com FOCUS_FALSO_EMITIR=1)
const XML_FIXTURE = path.join(__dirname, '../fixtures/nfe-seara-1558113.xml');

function responderEmissao(metodo, url, corpo) {
    if (metodo === 'GET' && url.pathname.startsWith('/arquivos_falsos/')) {
        return new Response(fs.readFileSync(XML_FIXTURE, 'utf8'), { status: 200, headers: { 'Content-Type': 'application/xml' } });
    }
    if (metodo === 'POST' && url.pathname === '/v2/nfe') {
        const ref = url.searchParams.get('ref');
        const obs = String(corpo?.informacoes_adicionais_contribuinte || '');
        if (obs.includes('TIMEOUT')) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        if (obs.includes('RECUSAR')) return json(422, { codigo: 'erro_validacao', mensagem: 'Recusada pela Focus falsa (motivo contém RECUSAR)' });
        const jaTem = emitidas.get(ref);
        if (jaTem && !jaTem.cancelada && !String(jaTem.nota?.informacoes_adicionais_contribuinte || '').includes('REJEITAR')) {
            return json(422, { codigo: 'already_processed', mensagem: 'A nota fiscal já foi autorizada (falso)' });
        }
        emitidas.set(ref, { nota: corpo, numero: 9000 + emitidas.size + 1, cancelada: false });
        if (obs.includes('QUEDA')) return { status: 202, text: async () => { throw new TypeError('terminated'); } };
        return json(202, { status: 'processando_autorizacao', ref });
    }
    const m = url.pathname.match(/^\/v2\/nfe\/([^/]+)$/);
    if (!m) return null;
    const ref = decodeURIComponent(m[1]);
    const nf = emitidas.get(ref);
    if (metodo === 'DELETE') {
        if (!nf) return json(404, { codigo: 'nao_encontrado', mensagem: 'Nota fiscal não encontrada' });
        nf.cancelada = true;
        return json(200, { status: 'cancelado', status_sefaz: '135', mensagem_sefaz: 'Evento registrado e vinculado a NF-e (falso)' });
    }
    if (metodo === 'GET') {
        if (!nf) return json(404, { codigo: 'nao_encontrado', mensagem: 'Nota fiscal não encontrada' });
        const obs = String(nf.nota?.informacoes_adicionais_contribuinte || '');
        if (obs.includes('DEMORAR')) return json(200, { status: 'processando_autorizacao', ref });
        if (obs.includes('REJEITAR')) return json(200, { status: 'erro_autorizacao', ref, status_sefaz: '999', mensagem_sefaz: 'Rejeicao simulada pela Focus falsa (motivo contém REJEITAR)' });
        return json(200, {
            status: nf.cancelada ? 'cancelado' : 'autorizado', ref,
            numero: String(nf.numero), serie: '1', chave_nfe: `NFe${String(nf.numero).padStart(44, '4')}`,
            mensagem_sefaz: 'Autorizado o uso da NF-e (falso)',
            caminho_xml_nota_fiscal: `/arquivos_falsos/${ref}.xml`, caminho_danfe: `/arquivos_falsos/${ref}.pdf`,
        });
    }
    return null;
}

async function responder(metodo, url, corpo) {
    if (process.env.FOCUS_FALSO_EMITIR === '1' && !url.pathname.endsWith('/email')) {
        const simulada = responderEmissao(metodo, url, corpo);
        if (simulada) return simulada;
    }
    if (metodo === 'POST' && /^\/v2\/nfe\/[^/]+\/email$/.test(url.pathname)) {
        const atraso = Number(process.env.FOCUS_FALSO_ATRASO_MS ?? 2000);
        await esperar(atraso);
        const para = ((corpo && corpo.emails) || []).map((e) => String(e).toLowerCase());
        if (para.includes('naoautorizada@example.com')) return json(400, { codigo: 'nfe_nao_autorizada', mensagem: 'Nota fiscal não autorizada' });
        if (para.includes('erro@example.com')) return json(500, { codigo: 'erro_interno', mensagem: 'Erro interno (falso)' });
        if (para.includes('gateway@example.com')) return json(504, { codigo: 'gateway_timeout', mensagem: 'Gateway timeout (falso)' });
        if (para.includes('token@example.com')) {
            return new Response('<html><body>HTTP Basic: Access denied.</body></html>', { status: 401, headers: { 'Content-Type': 'text/html' } });
        }
        if (para.includes('demora@example.com')) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        return json(200, {});
    }
    if (metodo === 'GET' && url.pathname.startsWith('/v2/nfe/')) return json(200, { status: 'processando_autorizacao' });
    return json(422, { codigo: 'focus_falso', mensagem: 'Focus falsa: nada foi enviado.' });
}

global.fetch = async function fetchComFocusFalsa(entrada, opcoes = {}) {
    let url = null;
    try { url = new URL(typeof entrada === 'string' ? entrada : (entrada.url || String(entrada))); } catch { /* deixa o fetch real reclamar */ }
    if (!url || !ehFocus(url)) return fetchOriginal(entrada, opcoes);

    const metodo = String(opcoes.method || entrada.method || 'GET').toUpperCase();
    let corpo = null;
    if (opcoes.body) { try { corpo = JSON.parse(opcoes.body); } catch { corpo = String(opcoes.body); } }
    const chamada = { quando: new Date().toISOString(), metodo, host: url.hostname, caminho: url.pathname + url.search, corpo };
    chamadas.push(chamada);
    try { fs.appendFileSync(ARQUIVO, `${JSON.stringify(chamada)}\n`); } catch (e) { console.error('[FocusFalsa] não gravou o log:', e.message); }
    console.log(`[FocusFalsa] ${metodo} ${url.hostname}${chamada.caminho}${corpo ? ` ${JSON.stringify(corpo)}` : ''}`);
    return responder(metodo, url, corpo);
};

console.log(`[FocusFalsa] ATIVA — nada sai para a Focus. Chamadas gravadas em ${ARQUIVO}`);

module.exports = { chamadas, emitidas, arquivo: ARQUIVO, restaurar: () => { global.fetch = fetchOriginal; } };
