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

async function responder(metodo, url, corpo) {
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

module.exports = { chamadas, arquivo: ARQUIVO, restaurar: () => { global.fetch = fetchOriginal; } };
