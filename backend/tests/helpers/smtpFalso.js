// SMTP FALSO para os testes de e-mail — um servidor mínimo em memória, em 127.0.0.1 numa porta aleatória.
// NADA sai da máquina: serve para provar o que o app manda (cabeçalhos, anexos) e como o nodemailer
// classifica cada tipo de falha. Só use endereços @example.com. NUNCA é carregado em produção.
//
// comportamento (um por servidor):
//   'normal'        aceita tudo e guarda a mensagem
//   'senha-errada'  recusa o AUTH (535)
//   'remetente-ruim' recusa o MAIL FROM (550)
//   'rcpt-recusa'   recusa (550) os destinatários que começam com "recusado" — os demais passam
//   'rcpt-temp'     recusa (450) todos os destinatários
//   'sem-saudacao'  aceita a conexão e nunca fala (greeting timeout)
//   'trava-no-fim'  recebe o corpo inteiro e NUNCA responde (a mensagem pode ter sido aceita)
//   'cai-no-fim'    recebe o corpo e derruba a conexão sem responder
//   'recusa-no-fim' recebe o corpo e responde 554 (recusa definitiva)
const net = require('net');

function decodificarAssunto(valor) {
    // RFC 2047: espaço entre duas palavras codificadas seguidas não conta
    return String(valor || '').replace(/\?=\s+=\?UTF-8/gi, '?==?UTF-8').replace(/=\?UTF-8\?([BQ])\?([^?]*)\?=/gi, (_, tipo, texto) => (
        tipo.toUpperCase() === 'B'
            ? Buffer.from(texto, 'base64').toString('utf8')
            : Buffer.from(texto.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (__, h) => String.fromCharCode(parseInt(h, 16))), 'binary').toString('utf8')
    ));
}

function cabecalhos(texto) {
    const fim = texto.indexOf('\r\n\r\n');
    const bloco = (fim === -1 ? texto : texto.slice(0, fim)).replace(/\r\n[ \t]+/g, ' ');
    const mapa = {};
    for (const linha of bloco.split('\r\n')) {
        const i = linha.indexOf(':');
        if (i > 0) mapa[linha.slice(0, i).toLowerCase()] = linha.slice(i + 1).trim();
    }
    return mapa;
}

/** Quebra o MIME bruto em partes (recursivo) e devolve cabeçalhos, anexos decodificados e corpos de texto. */
function lerMensagem(bruto) {
    const h = cabecalhos(bruto);
    const anexos = [];
    const corpos = {};
    function visitar(texto) {
        const cab = cabecalhos(texto);
        const corpo = texto.slice(texto.indexOf('\r\n\r\n') + 4);
        const tipo = cab['content-type'] || 'text/plain';
        const limite = /boundary="?([^";\s]+)"?/i.exec(tipo);
        if (/^multipart\//i.test(tipo) && limite) {
            const partes = corpo.split(`--${limite[1]}`).slice(1);
            for (const parte of partes) {
                if (parte.startsWith('--')) break;
                visitar(parte.replace(/^\r\n/, ''));
            }
            return;
        }
        const codificacao = (cab['content-transfer-encoding'] || '7bit').toLowerCase();
        const conteudo = codificacao === 'base64' ? Buffer.from(corpo.replace(/\s+/g, ''), 'base64') : Buffer.from(corpo, 'utf8');
        const disposicao = cab['content-disposition'] || '';
        const nome = /filename="?([^";]+)"?/i.exec(disposicao) || /name="?([^";]+)"?/i.exec(tipo);
        if (/attachment/i.test(disposicao) && nome) {
            anexos.push({ nome: nome[1], tipo: tipo.split(';')[0].trim(), conteudo });
        } else {
            let texto2 = conteudo.toString('utf8');
            if (codificacao === 'quoted-printable') {
                texto2 = Buffer.from(texto2.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16))), 'binary').toString('utf8');
            }
            corpos[tipo.split(';')[0].trim().toLowerCase()] = texto2;
        }
    }
    visitar(bruto);
    return {
        bruto,
        de: h.from || '', para: h.to || '', responderA: h['reply-to'] || '',
        assunto: decodificarAssunto(h.subject), anexos, corpos,
    };
}

async function iniciarSmtpFalso(comportamento = 'normal') {
    const recebidas = [];
    const conexoes = new Set();
    const server = net.createServer((socket) => {
        conexoes.add(socket);
        socket.on('close', () => conexoes.delete(socket));
        socket.on('error', () => {});
        if (comportamento === 'sem-saudacao') return; // nunca fala
        const responder = (linha) => { if (!socket.destroyed) socket.write(`${linha}\r\n`); };
        let envelope = { de: null, para: [] };
        let dadosAbertos = false;
        let acumulado = '';
        let buffer = '';
        responder('220 smtp-falso.example.com ESMTP');
        socket.on('data', (pedaco) => {
            buffer += pedaco.toString('binary');
            for (;;) {
                if (dadosAbertos) {
                    const fim = buffer.indexOf('\r\n.\r\n');
                    if (fim === -1) { return; }
                    acumulado = buffer.slice(0, fim);
                    buffer = buffer.slice(fim + 5);
                    dadosAbertos = false;
                    const bruto = Buffer.from(acumulado, 'binary').toString('utf8').replace(/\r\n\.\./g, '\r\n.');
                    if (comportamento === 'trava-no-fim') { recebidas.push({ ...envelope, bruto, aceita: false }); return; }
                    if (comportamento === 'cai-no-fim') { recebidas.push({ ...envelope, bruto, aceita: false }); socket.destroy(); return; }
                    if (comportamento === 'recusa-no-fim') { recebidas.push({ ...envelope, bruto, aceita: false }); responder('554 5.7.1 Mensagem recusada (falso)'); continue; }
                    recebidas.push({ ...envelope, bruto, aceita: true });
                    responder('250 2.0.0 OK mensagem aceita');
                    envelope = { de: null, para: [] };
                    continue;
                }
                const i = buffer.indexOf('\r\n');
                if (i === -1) return;
                const linha = buffer.slice(0, i);
                buffer = buffer.slice(i + 2);
                const cmd = linha.toUpperCase();
                if (cmd.startsWith('EHLO') || cmd.startsWith('HELO')) {
                    socket.write('250-smtp-falso.example.com\r\n250-AUTH PLAIN\r\n250 8BITMIME\r\n');
                } else if (cmd.startsWith('AUTH')) {
                    responder(comportamento === 'senha-errada' ? '535 5.7.8 Usuario ou senha invalidos (falso)' : '235 2.7.0 Autenticado');
                } else if (cmd.startsWith('MAIL FROM')) {
                    if (comportamento === 'remetente-ruim') { responder('550 5.7.1 Remetente recusado (falso)'); continue; }
                    envelope.de = linha.replace(/^MAIL FROM:\s*<?/i, '').replace(/>.*$/, '');
                    responder('250 OK');
                } else if (cmd.startsWith('RCPT TO')) {
                    const para = linha.replace(/^RCPT TO:\s*<?/i, '').replace(/>.*$/, '');
                    if (comportamento === 'rcpt-temp') { responder('450 4.2.0 Tente depois (falso)'); continue; }
                    if (comportamento === 'rcpt-recusa' && /^recusado/i.test(para)) { responder('550 5.1.1 Usuario desconhecido (falso)'); continue; }
                    envelope.para.push(para);
                    responder('250 OK');
                } else if (cmd === 'DATA') {
                    dadosAbertos = true;
                    responder('354 Envie');
                } else if (cmd === 'RSET') {
                    envelope = { de: null, para: [] };
                    responder('250 OK');
                } else if (cmd === 'QUIT') {
                    responder('221 Tchau');
                    socket.end();
                    return;
                } else {
                    responder('250 OK');
                }
            }
        });
    });
    await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
    return {
        porta: server.address().port,
        recebidas,
        mensagens: () => recebidas.filter((r) => r.aceita).map((r) => ({ ...r, ...lerMensagem(r.bruto) })),
        todas: () => recebidas.map((r) => ({ ...r, ...lerMensagem(r.bruto) })),
        fechar: () => new Promise((ok) => { for (const s of conexoes) s.destroy(); server.close(() => ok()); }),
    };
}

/** Uma porta onde ninguém escuta (conexão recusada). */
async function portaFechada() {
    const s = net.createServer();
    await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
    const { port } = s.address();
    await new Promise((ok) => s.close(ok));
    return port;
}

module.exports = { iniciarSmtpFalso, portaFechada, lerMensagem };
