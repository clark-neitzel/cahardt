// ANEXO (arquivo) nos pedidos do agente que entram na fila de autorização (hoje: exame/ASO e atestado de funcionário).
//
// Fluxo: o agente manda multipart (campo `arquivo` + campos de texto) -> o authMiddleware autentica, aplica rate limit e política
// (só depois, nunca antes: requisição não autenticada NUNCA grava em disco) -> `lerPedidoMultipart` grava o arquivo na QUARENTENA
// (uploads/agente-solicitacoes/<id-da-solicitação>.<ext>), confere o tipo pelo CONTEÚDO, calcula o SHA-256 e normaliza os campos.
// O dono vê o anexo (rota própria, só admin) e AUTORIZA: o sistema reemite o multipart POR LOOPBACK lendo da quarentena — a rota real
// (permissões vivas do agente, multer da rota, gravação em uploads/funcionarios/<id>/) roda inteira. A cópia da quarentena é
// apagada quando o pedido sai do ar (recusado, expirado, autorizado, com erro); ERRO_INDETERMINADO guarda 7 dias (o "Repetir" precisa).
//
// Regras que NÃO podem quebrar:
//  - o destino é `../uploads/agente-solicitacoes` a partir de services/ (dentro do volume persistido; um `../` a mais some no deploy);
//  - o nome em disco é `<uuid>.<ext>` (ext vem do tipo DETECTADO) — nunca do `originalname`, que só aparece sanitizado como texto;
//  - NADA daqui roda dentro de `$transaction`; a quarentena NUNCA é servida por /uploads (bloqueada em index.js e uploadsProtegidos);
//  - o arquivo vai ao disco só depois de: funcionário existir, teto de pendentes com arquivo não estourado e Content-Length <= 16 MB.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const prisma = require('../config/database');
const { uploadDe, MIMES_ARQUIVO } = require('../config/agenteUploads');

const MB = 1024 * 1024;
const PASTA = 'agente-solicitacoes';
const estado = { dir: path.join(__dirname, '../uploads/agente-solicitacoes') }; // `../uploads` = volume persistido (NUNCA `../../`)

const MAX_CONTENT_LENGTH = 16 * MB;                 // arquivo (15 MB) + campos + cabeçalhos do multipart
const MAX_PENDENTES_COM_ARQUIVO = 20;               // por agente
const MAX_BYTES_PENDENTES = 300 * MB;               // soma dos anexos em espera, por agente
const RETENCAO_INDETERMINADO_MS = 7 * 24 * 60 * 60 * 1000;
const ORFAO_MS = 2 * 60 * 60 * 1000;                // arquivo sem linha no banco só é apagado depois de 2 h
const MAX_ARQUIVOS_POR_VARREDURA = 500;
const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RE_CAMINHO = /^agente-solicitacoes\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(pdf|jpg|png|webp)$/;
const RE_NOME_DISCO = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(pdf|jpg|png|webp|part)$/;
const STATUS_FINAIS = ['RECUSADA', 'EXPIRADA', 'AUTORIZADA', 'ERRO'];
const ROTULO_TIPO = { 'application/pdf': 'PDF', 'image/jpeg': 'Imagem JPG', 'image/png': 'Imagem PNG', 'image/webp': 'Imagem WEBP' };

function erro(status, msg, codigo) {
    const e = new Error(msg);
    e.status = status;
    if (codigo) e.codigo = codigo;
    return e;
}

const solicitacoesSvc = () => require('./agenteSolicitacaoService'); // lazy: o service de solicitações também requer este módulo

/** Só para TESTE: aponta a quarentena para uma pasta temporária. Em produção nunca é chamado (vale o caminho acima). */
function _usarPasta(dir) { estado.dir = dir; }
function pastaQuarentena() { return estado.dir; }

// ───────────────────────── tipo pelo conteúdo ─────────────────────────
/** Mime pelos primeiros bytes (PDF, JPEG, PNG, WEBP) ou null. */
function detectarTipo(buf) {
    if (!buf || buf.length < 12) return null;
    if (buf.slice(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
    if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'image/jpeg';
    if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))) return 'image/png';
    if (buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
    return null;
}

function lerCabecalho(abs) {
    const fd = fs.openSync(abs, 'r');
    try {
        const buf = Buffer.alloc(16);
        const n = fs.readSync(fd, buf, 0, 16, 0);
        return buf.slice(0, n);
    } finally { fs.closeSync(fd); }
}

function sha256Arquivo(abs) {
    return new Promise((resolve, reject) => {
        const h = crypto.createHash('sha256');
        const s = fs.createReadStream(abs);
        s.on('error', reject);
        s.on('data', (c) => h.update(c));
        s.on('end', () => resolve(h.digest('hex')));
    });
}

/** Nome original só para EXIBIR: sem caminho, sem caracteres de controle/perigosos, até 100 caracteres. Nunca vai para o disco. */
function nomeSeguro(nome) {
    let bruto = String(nome == null ? '' : nome);
    // multer 1.x entrega o nome em latin1 (acento vira "Ã§"): reconverte para UTF-8 quando for um UTF-8 válido
    if (/^[\u0000-\u00ff]*$/.test(bruto)) { const u = Buffer.from(bruto, 'latin1').toString('utf8'); if (!u.includes('\uFFFD')) bruto = u; }
    const base = bruto.split(/[\\/]/).pop() || '';
    const t = base.replace(/[\u0000-\u001f\u007f<>:"|?*\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
    return (t || 'arquivo').slice(0, 100);
}

function tamanhoLegivel(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < MB) return `${Math.round(n / 1024)} KB`;
    return `${(n / MB).toFixed(1).replace('.', ',')} MB`;
}

/** "PDF · 240 KB" (linha "Anexo" da descrição). */
function resumoAnexo(a) {
    if (!a) return null;
    return `${ROTULO_TIPO[a.mime] || 'Arquivo'} · ${tamanhoLegivel(a.tamanho)}`;
}

function caminhoAbsoluto(caminho) {
    const m = RE_CAMINHO.exec(String(caminho || ''));
    return m ? { abs: path.join(estado.dir, `${m[1]}.${m[2]}`), id: m[1], ext: m[2] } : null;
}

// ───────────────────────── apagar ─────────────────────────
/** Apaga o arquivo da quarentena de `{ caminho }`. true = não existe mais (apagou ou já não havia); false = falhou. Nunca lança. */
async function apagarArquivo(arquivo) {
    const c = arquivo && caminhoAbsoluto(arquivo.caminho);
    if (!c) return true;
    try { await fs.promises.unlink(c.abs); return true; }
    catch (e) {
        if (e && e.code === 'ENOENT') return true;
        console.error('[AgenteUpload] não foi possível apagar o anexo da quarentena:', e && e.message);
        return false;
    }
}

function resumoSemCaminho(a) {
    return { campo: a.campo || 'arquivo', nomeOriginal: a.nomeOriginal, mime: a.mime, tamanho: a.tamanho, sha256: a.sha256, apagadoEm: new Date().toISOString() };
}

/** Apaga o anexo de uma solicitação e troca o campo por um resumo SEM `caminho`. Fora de qualquer transação. Nunca lança. */
async function descartarDaSolicitacao(s) {
    try {
        const a = s && s.arquivoGuardado;
        if (!a || typeof a !== 'object' || !a.caminho) return false;
        if (!(await apagarArquivo(a))) return false;
        await prisma.agenteSolicitacao.updateMany({ where: { id: s.id }, data: { arquivoGuardado: resumoSemCaminho(a) } });
        return true;
    } catch (e) {
        console.error('[AgenteUpload] falha ao descartar o anexo da solicitação (a varredura tenta de novo):', e && e.message);
        return false;
    }
}

// ───────────────────────── tetos ─────────────────────────
/** null se pode receber mais um anexo; senão { motivo } (429). Conta o que está em espera/executando do agente. */
async function conferirTeto(agenteId, contentLength) {
    const linhas = await prisma.agenteSolicitacao.findMany({
        where: { agenteId: String(agenteId), status: { in: ['PENDENTE', 'EXECUTANDO'] } },
        select: { arquivoGuardado: true },
    });
    let n = 0; let bytes = 0;
    for (const l of linhas) {
        const a = l && l.arquivoGuardado;
        if (a && typeof a === 'object' && a.caminho) { n += 1; bytes += Number(a.tamanho) || 0; }
    }
    if (n >= MAX_PENDENTES_COM_ARQUIVO) return { motivo: `Há ${n} pedidos com anexo aguardando o dono (teto ${MAX_PENDENTES_COM_ARQUIVO}). Aguarde a decisão antes de enviar mais arquivos.` };
    if (bytes + (Number(contentLength) || 0) > MAX_BYTES_PENDENTES) return { motivo: `Os anexos em espera deste agente já somam ${Math.round(bytes / MB)} MB (teto ${MAX_BYTES_PENDENTES / MB} MB). Aguarde a decisão do dono antes de enviar mais arquivos.` };
    return null;
}

const ALVOS = {
    funcionario: (id) => prisma.funcionario.findUnique({ where: { id }, select: { id: true } }),
};

// ───────────────────────── leitura do pedido multipart ─────────────────────────
/**
 * Roda o multer E ouve o aborto: se o cliente derruba a conexão no meio do corpo, o callback do multer NUNCA dispara — sem isto
 * ficariam o `.part` e o descritor do arquivo abertos (até 2 h / até reiniciar). No aborto: `aoAbortar()` destrói os fluxos de
 * escrita abertos e a promise é rejeitada com `UPLOAD_ABORTADO`, para o chamador limpar. Cobre também a conexão que já caiu
 * antes de o multer ser plugado (os eventos `aborted`/`close` já passaram).
 */
function rodarMulter(up, req, res, aoAbortar) {
    return new Promise((resolve, reject) => {
        let fim = false;
        const terminar = (err) => {
            if (fim) return;
            fim = true;
            req.removeListener('aborted', abortou); req.removeListener('close', abortou);
            if (err) reject(err); else resolve();
        };
        const abortou = () => {
            if (req.complete) return; // corpo inteiro recebido: o 'close' normal não é aborto
            try { req.unpipe(); } catch (_) { /* já solto */ }
            try { aoAbortar(); } catch (_) { /* melhor esforço */ }
            const e = new Error('upload interrompido pelo cliente'); e.code = 'UPLOAD_ABORTADO';
            terminar(e);
        };
        req.on('aborted', abortou); req.on('close', abortou);
        if (req.destroyed && !req.complete) return abortou();
        up(req, res, (err) => terminar(err));
    });
}

function motivoDoMulter(e) {
    switch (e && e.code) {
        case 'LIMIT_FILE_SIZE': return 'arquivo maior que 15 MB';
        case 'LIMIT_UNEXPECTED_FILE': return 'envie UM arquivo, no campo "arquivo"';
        case 'LIMIT_FILE_COUNT': return 'envie UM único arquivo, no campo "arquivo"';
        case 'LIMIT_FIELD_COUNT': case 'LIMIT_PART_COUNT': return 'campos demais no envio';
        case 'LIMIT_FIELD_VALUE': case 'LIMIT_FIELD_KEY': return 'um dos campos de texto é grande demais';
        case 'TIPO_ARQUIVO': return e.message;
        case 'UPLOAD_ABORTADO': return 'o envio foi interrompido antes de terminar';
        default: return 'o envio multipart está incompleto ou inválido';
    }
}

/**
 * Lê o pedido multipart do agente para uma função de `config/agenteUploads.js`. NUNCA grava linha no banco; grava o arquivo na
 * quarentena só depois de tudo o que dá para conferir sem ele. Devolve o MESMO formato de `lerPedido` mais
 * `arquivo` e `solicitacaoId`, ou `{ ok:false, motivo, status, codigo, campos? }`. Em qualquer falha nenhum arquivo fica em disco.
 */
async function lerPedidoMultipart(req, res, { decisao, vendedor }) {
    const sol = solicitacoesSvc();
    const invalido = (motivo, extra) => ({ ok: false, status: 422, codigo: 'AGENTE_SOLICITACAO_INVALIDA', motivo, ...(extra || {}) });
    const cfg = uploadDe(decisao && decisao.chave);
    if (!cfg) return invalido('Esta função não aceita arquivo.');
    const dica = `Esta função recebe um arquivo: envie multipart/form-data com o campo "${cfg.campoArquivo}" (PDF, JPG, PNG ou WEBP, até ${cfg.maxBytes / MB} MB) e os demais campos de texto.`;

    // (a) tipo do corpo e tamanho declarado
    const tipo = String(req.headers['content-type'] || '');
    if (!/^multipart\/form-data\s*;\s*boundary=/i.test(tipo)) return invalido(dica);
    const tamanho = Number(req.headers['content-length']);
    if (Number.isFinite(tamanho) && tamanho > MAX_CONTENT_LENGTH) return invalido(`O envio passa de ${MAX_CONTENT_LENGTH / MB} MB. Reduza o arquivo (máximo ${cfg.maxBytes / MB} MB).`, { fecharConexao: true });
    const { caminho, query } = sol.partesDaUrl(req);
    if (query.length > sol.MAX_QUERY) return invalido('Parâmetros de URL grandes demais para a fila de autorização.');
    if (/cah_ag_/i.test(query)) return invalido('O pedido contém um token de agente nos parâmetros; remova-o.');

    // (b) o alvo (funcionário) existe? — antes de gravar qualquer byte
    const idAlvo = String(caminho.split('/').filter(Boolean)[cfg.alvo.segmento] || '');
    if (!RE_UUID.test(idAlvo)) return invalido('Identificador do funcionário inválido na URL.');
    const alvo = await ALVOS[cfg.alvo.modelo](idAlvo);
    if (!alvo) return invalido('Funcionário não encontrado. Nada foi guardado.');

    // (c) tetos de anexos em espera
    const teto = await conferirTeto(vendedor.id, tamanho);
    if (teto) return { ok: false, status: 429, codigo: 'AGENTE_SOLICITACOES_EXCESSO', motivo: teto.motivo };

    // (d) multer próprio -> quarentena
    const solId = crypto.randomUUID();
    const parte = path.join(estado.dir, `${solId}.part`);
    const final = (ext) => path.join(estado.dir, `${solId}.${ext}`);
    let ext = null;
    const limpar = () => { for (const f of [parte, ext && final(ext)].filter(Boolean)) { try { fs.unlinkSync(f); } catch (_) { /* já não existe */ } } };
    try {
        fs.mkdirSync(estado.dir, { recursive: true });
        // storage próprio (igual ao diskStorage, mas guarda o fluxo de escrita para poder DESTRUÍ-LO se a conexão cair no meio)
        const abertos = new Set();
        const storage = {
            _handleFile(r, file, cb) {
                const out = fs.createWriteStream(parte);
                abertos.add(out);
                out.on('close', () => abertos.delete(out));
                file.stream.on('error', (e) => { out.destroy(); cb(e); });
                out.on('error', cb);
                out.on('finish', () => cb(null, { destination: estado.dir, filename: `${solId}.part`, path: parte, size: out.bytesWritten }));
                file.stream.pipe(out);
            },
            _removeFile(r, file, cb) { fs.unlink(file.path, () => cb(null)); },
        };
        let fechando = Promise.resolve();
        // destrói o fluxo de escrita e devolve a promessa de ele ter FECHADO (só então o `.part` pode ser apagado sem risco de reaparecer)
        const aoAbortar = () => {
            fechando = Promise.all([...abertos].map((o) => new Promise((resolve) => { if (o.closed) return resolve(); o.once('close', resolve); o.destroy(); })));
        };
        const up = multer({
            storage,
            limits: { fileSize: cfg.maxBytes, files: 1, fields: 10, fieldSize: 2000, parts: 12 },
            fileFilter: (r, file, cb) => {
                if (MIMES_ARQUIVO[file.mimetype] || file.mimetype === 'application/octet-stream') return cb(null, true); // o tipo real é conferido pelo conteúdo, logo abaixo
                const e = new Error('Apenas PDF e imagens (JPG, PNG, WEBP) são aceitos.'); e.code = 'TIPO_ARQUIVO';
                return cb(e, false);
            },
        }).single(cfg.campoArquivo);
        try { await rodarMulter(up, req, res, aoAbortar); }
        catch (e) {
            if (e && e.code === 'UPLOAD_ABORTADO') await Promise.race([fechando, new Promise((r) => setTimeout(r, 2000))]);
            limpar(); try { req.resume(); } catch (_) { /* socket já fechado */ }
            return invalido(`Não foi possível ler o arquivo: ${motivoDoMulter(e)}.`); }
        const arq = req.file;
        const campos = Object.assign({}, req.body || {});
        if (!arq) { limpar(); return invalido(`Falta o arquivo: envie-o no campo "${cfg.campoArquivo}". ${dica}`); }

        // (e) tipo real pelo conteúdo
        const detectado = detectarTipo(lerCabecalho(parte));
        if (!detectado) { limpar(); return invalido('O conteúdo do arquivo não é PDF, JPG, PNG nem WEBP.'); }
        if (MIMES_ARQUIVO[arq.mimetype] && arq.mimetype !== detectado) { limpar(); return invalido('O tipo informado do arquivo não confere com o conteúdo.'); }
        ext = MIMES_ARQUIVO[detectado];
        fs.renameSync(parte, final(ext));

        // (f) SHA-256 + tamanho reais
        const sha = await sha256Arquivo(final(ext));
        const tamanhoReal = fs.statSync(final(ext)).size;
        if (tamanhoReal <= 0) { limpar(); return invalido('O arquivo está vazio.'); }

        // (g) campos: desconhecidos e inválidos -> 422 com a lista
        const desconhecidos = Object.keys(campos).filter((k) => !cfg.camposPermitidos.includes(k));
        if (desconhecidos.length) { limpar(); return invalido('Há campos que esta função não aceita.', { campos: desconhecidos.map((c) => ({ campo: String(c).slice(0, 40), problema: 'campo não aceito' })) }); }
        const norm = cfg.normalizar(campos);
        if (!norm.ok) { limpar(); return invalido('Há campos inválidos. Nada foi guardado.', { campos: norm.problemas }); }
        const body = norm.valores;

        // (h) checagens que valem para qualquer pedido (token no corpo, limites de exibição)
        const serial = JSON.stringify(body);
        if (/cah_ag_/i.test(serial)) { limpar(); return invalido('O pedido contém um token de agente nos campos; remova-o.'); }
        if (sol.excedeLimitesDeExibicao(body)) { limpar(); return invalido('Campos grandes demais para o dono revisar.'); }

        // (i) mesmo formato de lerPedido + o arquivo
        const arquivo = { campo: cfg.campoArquivo, nomeOriginal: nomeSeguro(arq.originalname), mime: detectado, tamanho: tamanhoReal, sha256: sha, caminho: `${PASTA}/${solId}.${ext}` };
        return {
            ok: true, metodo: 'POST', caminho, query, body,
            corpoHash: sol.sha256(sol.estavel({ ...body, __arquivoSha256: sha })), // (j) arquivos diferentes não são "o mesmo pedido"
            origem: sol.origemDoRequest(req), solicitacaoId: solId, arquivo,
        };
    } catch (e) {
        limpar();
        throw e;
    }
}

// ───────────────────────── execução (reemissão por loopback) ─────────────────────────
/** Antes de reivindicar/enviar: o anexo guardado ainda existe e confere? { ok:true } (também sem anexo) ou { ok:false, motivo }. Nunca lança. */
async function verificarParaExecucao(s) {
    const a = s && s.arquivoGuardado;
    if (!a || typeof a !== 'object') return { ok: true };
    const perdido = (m) => ({ ok: false, motivo: m });
    if (!a.caminho) return perdido('O anexo deste pedido já foi descartado.');
    const c = caminhoAbsoluto(a.caminho);
    if (!c) return perdido('Caminho do anexo inválido.');
    try {
        const st = await fs.promises.stat(c.abs);
        if (!st.isFile() || st.size !== Number(a.tamanho)) return perdido('O anexo guardado foi alterado ou se perdeu.');
        if ((await sha256Arquivo(c.abs)) !== a.sha256) return perdido('O anexo guardado foi alterado ou se perdeu.');
        return { ok: true };
    } catch (e) {
        return perdido('O anexo guardado se perdeu (arquivo não encontrado).');
    }
}

/** Monta o multipart que a rota real vai receber: campos de texto = `s.body`; arquivo = `arquivo` lido do disco. Sem dependência nova. */
function montarMultipartLoopback(s) {
    const a = s.arquivoGuardado;
    const c = caminhoAbsoluto(a && a.caminho);
    if (!c) throw new Error('anexo sem caminho válido');
    const boundary = `----cahardt${crypto.randomBytes(16).toString('hex')}`;
    let cabecalho = '';
    for (const [k, v] of Object.entries(s.body && typeof s.body === 'object' ? s.body : {})) {
        if (v === null || v === undefined || !/^[A-Za-z]{1,30}$/.test(k)) continue;
        cabecalho += `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${String(v)}\r\n`;
    }
    // o nome enviado à rota NUNCA é o original: a rota usa só a extensão (e a extensão é a do tipo detectado)
    cabecalho += `--${boundary}\r\nContent-Disposition: form-data; name="${a.campo || 'arquivo'}"; filename="anexo.${c.ext}"\r\nContent-Type: ${a.mime}\r\n\r\n`;
    const rodape = `\r\n--${boundary}--\r\n`;
    const tamanho = fs.statSync(c.abs).size;
    return {
        contentType: `multipart/form-data; boundary=${boundary}`,
        length: Buffer.byteLength(cabecalho) + tamanho + Buffer.byteLength(rodape),
        /** Escreve o corpo em `rq` (http.ClientRequest) e encerra. Erro de leitura destrói a requisição. */
        enviar(rq) {
            rq.write(cabecalho);
            const leitura = fs.createReadStream(c.abs);
            leitura.on('error', (e) => rq.destroy(e));
            leitura.on('end', () => rq.end(rodape));
            rq.on('close', () => leitura.destroy()); // timeout de 90 s / queda da conexão: solta o descritor do arquivo
            leitura.pipe(rq, { end: false });
        },
    };
}

// ───────────────────────── leitura pelo admin ─────────────────────────
/** Dados para servir o anexo ao admin. Lança erro(410) se foi descartado/perdido. */
async function abrirParaAdmin(s) {
    const a = s && s.arquivoGuardado;
    if (!a || typeof a !== 'object') throw erro(404, 'Esta solicitação não tem anexo.', 'SEM_ANEXO');
    const c = a.caminho && caminhoAbsoluto(a.caminho);
    if (!c) throw erro(410, 'O anexo foi descartado depois da decisão (ou se perdeu). Peça ao agente para enviar de novo, se precisar.', 'ANEXO_INDISPONIVEL');
    let st;
    try { st = await fs.promises.stat(c.abs); } catch (_) { st = null; }
    if (!st || !st.isFile()) throw erro(410, 'O anexo foi descartado ou se perdeu. Peça ao agente para enviar de novo, se precisar.', 'ANEXO_INDISPONIVEL');
    return { abs: c.abs, mime: a.mime, nome: a.nomeOriginal, tamanho: st.size };
}

// ───────────────────────── varredura ─────────────────────────
/**
 * Limpa a quarentena (chamada pela varredura de 5 min; NUNCA dentro de transação). Para cada arquivo:
 *  - pedido RECUSADA/EXPIRADA/AUTORIZADA/ERRO -> apaga (e troca `arquivoGuardado` pelo resumo sem `caminho`);
 *  - ERRO_INDETERMINADO -> mantém 7 dias (o "Repetir" precisa dele);
 *  - sem linha no banco e com mais de 2 h -> órfão (upload interrompido): apaga.
 * Cobre também `recusarPendentesDoAgente` e `expirarVencidas`, que fazem updateMany e não passam por `recusar()`.
 * Devolve quantos arquivos apagou. Nunca lança.
 */
async function limparArquivos({ agora = Date.now() } = {}) {
    let apagados = 0;
    try {
        let nomes;
        try { nomes = await fs.promises.readdir(estado.dir); } catch (_) { return 0; } // pasta ainda não existe: nada a limpar
        for (const nome of nomes.slice(0, MAX_ARQUIVOS_POR_VARREDURA)) {
            const m = RE_NOME_DISCO.exec(nome);
            if (!m) continue;
            const abs = path.join(estado.dir, nome);
            let st;
            try { st = await fs.promises.stat(abs); } catch (_) { continue; }
            if (!st.isFile()) continue;
            let linha = null;
            if (m[2] !== 'part') linha = await prisma.agenteSolicitacao.findUnique({ where: { id: m[1] }, select: { id: true, status: true, updatedAt: true, arquivoGuardado: true } });
            if (!linha) { // órfão (upload interrompido ou duplicata que não chegou a virar linha): só depois de 2 h
                if (agora - st.mtimeMs > ORFAO_MS) { try { await fs.promises.unlink(abs); apagados += 1; } catch (_) { /* tenta na próxima */ } }
                continue;
            }
            const velhoIndeterminado = linha.status === 'ERRO_INDETERMINADO' && agora - new Date(linha.updatedAt).getTime() > RETENCAO_INDETERMINADO_MS;
            if (STATUS_FINAIS.includes(linha.status) || velhoIndeterminado) {
                const a = linha.arquivoGuardado && typeof linha.arquivoGuardado === 'object' ? linha.arquivoGuardado : null;
                if (a && a.caminho === `${PASTA}/${nome}`) { if (await descartarDaSolicitacao(linha)) apagados += 1; }
                else { try { await fs.promises.unlink(abs); apagados += 1; } catch (_) { /* tenta na próxima */ } }
            }
        }
    } catch (e) {
        console.error('[AgenteUpload] falha na limpeza da quarentena (tenta de novo no próximo ciclo):', e && e.message);
    }
    return apagados;
}

module.exports = {
    PASTA, MAX_CONTENT_LENGTH, MAX_PENDENTES_COM_ARQUIVO, MAX_BYTES_PENDENTES, RETENCAO_INDETERMINADO_MS, ORFAO_MS,
    detectarTipo, nomeSeguro, tamanhoLegivel, resumoAnexo, caminhoAbsoluto, sha256Arquivo,
    lerPedidoMultipart, verificarParaExecucao, montarMultipartLoopback, abrirParaAdmin,
    apagarArquivo, descartarDaSolicitacao, limparArquivos, conferirTeto, pastaQuarentena, _usarPasta,
};
