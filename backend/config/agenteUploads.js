// Funções do agente que ACEITAM ARQUIVO (multipart) na fila de autorização. DEFAULT-DENY: só entra aqui a função que
// o dono liberou explicitamente para receber anexo; qualquer outra chave com multipart continua recusada (422) em
// services/agenteSolicitacaoService.js#lerPedido. Mexeu aqui? Atualize também config/agenteExemplos.js (OpenAPI).
//
// Cada entrada diz: qual campo traz o arquivo, se é obrigatório, tipos e tamanho aceitos, em que posição do caminho está o
// id do funcionário (validado ANTES de gravar qualquer coisa) e como normalizar/validar os campos de texto.
// Os campos de texto seguem "IGUAL À TELA HUMANA" (controllers/funcionarioController.js addExame/addAtestado): campo vazio
// assume o padrão da rota (e o valor real é gravado no pedido, para o dono ver na tela de Autorizações o que será lançado);
// valor PRESENTE e inválido vira 422 (a rota humana deixaria `parseInt('abc')` = NaN derrubar o Prisma).
const MB = 1024 * 1024;

const MIMES_ARQUIVO = Object.freeze({
    'application/pdf': 'pdf',
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
});

const TIPOS_EXAME = Object.freeze(['ADMISSIONAL', 'PERIODICO', 'DEMISSIONAL', 'RETORNO', 'MUDANCA_FUNCAO']);
const RESULTADOS_EXAME = Object.freeze(['APTO', 'INAPTO']);
const MAX_OBS = 500;
const MAX_CID = 20;
const MAX_DIAS = 365;

/** Hoje (YYYY-MM-DD) no fuso de São Paulo — o "data = hoje" do padrão da rota humana. */
function hojeSP(agora = new Date()) {
    return agora.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

/** 'YYYY-MM-DD' de calendário válido (rejeita 2026-02-31). */
function dataValida(t) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
    if (!m) return false;
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** Texto do campo: undefined/'' -> null (vazio); não-string -> erro. */
function lerTexto(campos, nome, problemas) {
    const v = campos[nome];
    if (v === undefined || v === null) return null;
    if (typeof v !== 'string') { problemas.push({ campo: nome, problema: 'envie um único valor de texto' }); return null; }
    const t = v.trim();
    return t === '' ? null : t;
}

function lerData(campos, nome, problemas) {
    const t = lerTexto(campos, nome, problemas);
    if (t === null) return null;
    if (!dataValida(t)) { problemas.push({ campo: nome, problema: 'use a data no formato AAAA-MM-DD (ex.: 2026-12-02)' }); return null; }
    return t;
}

function lerObs(campos, nome, max, problemas) {
    const t = lerTexto(campos, nome, problemas);
    if (t === null) return null;
    if (t.length > max) { problemas.push({ campo: nome, problema: `no máximo ${max} caracteres` }); return null; }
    return t;
}

function normalizarExame(campos, { agora } = {}) {
    const problemas = [];
    let tipo = lerTexto(campos, 'tipo', problemas);
    if (tipo !== null) {
        tipo = tipo.toUpperCase();
        if (!TIPOS_EXAME.includes(tipo)) { problemas.push({ campo: 'tipo', problema: `use um destes: ${TIPOS_EXAME.join(', ')}` }); tipo = null; }
    }
    const data = lerData(campos, 'data', problemas);
    const validade = lerData(campos, 'validade', problemas);
    let resultado = lerTexto(campos, 'resultado', problemas);
    if (resultado !== null) {
        resultado = resultado.toUpperCase();
        if (!RESULTADOS_EXAME.includes(resultado)) { problemas.push({ campo: 'resultado', problema: `use APTO ou INAPTO` }); resultado = null; }
    }
    const obs = lerObs(campos, 'obs', MAX_OBS, problemas);
    const dataFinal = data || hojeSP(agora);
    if (validade && validade < dataFinal) problemas.push({ campo: 'validade', problema: 'a validade não pode ser anterior à data do exame' });
    if (problemas.length) return { ok: false, problemas };
    const valores = { tipo: tipo || 'PERIODICO', data: dataFinal };
    if (validade) valores.validade = validade;
    if (resultado) valores.resultado = resultado;
    if (obs) valores.obs = obs;
    return { ok: true, valores };
}

function normalizarAtestado(campos, { agora } = {}) {
    const problemas = [];
    const ini = lerData(campos, 'dataInicio', problemas);
    const alias = lerData(campos, 'data', problemas); // apelido de dataInicio
    if (ini && alias && ini !== alias) problemas.push({ campo: 'data', problema: 'diverge de dataInicio: envie só um dos dois' });
    const diasTxt = lerTexto(campos, 'dias', problemas);
    let dias = 1;
    if (diasTxt !== null) {
        if (!/^\d{1,4}$/.test(diasTxt) || Number(diasTxt) < 1 || Number(diasTxt) > MAX_DIAS) {
            problemas.push({ campo: 'dias', problema: `use um número inteiro de 1 a ${MAX_DIAS}` });
        } else dias = Number(diasTxt);
    }
    const cid = lerObs(campos, 'cid', MAX_CID, problemas);
    const obs = lerObs(campos, 'obs', MAX_OBS, problemas);
    if (problemas.length) return { ok: false, problemas };
    const valores = { dataInicio: ini || alias || hojeSP(agora), dias };
    if (cid) valores.cid = cid;
    if (obs) valores.obs = obs;
    return { ok: true, valores };
}

const FUNCIONARIO = Object.freeze({ modelo: 'funcionario', segmento: 3 }); // /api/rh/funcionarios/<id>/...

const UPLOADS = Object.freeze({
    'POST /api/rh/funcionarios/:p/exames': Object.freeze({
        campoArquivo: 'arquivo', obrigatorio: true, mimes: MIMES_ARQUIVO, maxBytes: 15 * MB,
        alvo: FUNCIONARIO, camposPermitidos: Object.freeze(['tipo', 'data', 'validade', 'resultado', 'obs']), normalizar: normalizarExame,
    }),
    'POST /api/rh/funcionarios/:p/atestados': Object.freeze({
        campoArquivo: 'arquivo', obrigatorio: true, mimes: MIMES_ARQUIVO, maxBytes: 15 * MB,
        alvo: FUNCIONARIO, camposPermitidos: Object.freeze(['dataInicio', 'data', 'dias', 'cid', 'obs']), normalizar: normalizarAtestado,
    }),
});

/** Configuração de upload da função (ou null: a função NÃO aceita arquivo). */
function uploadDe(chave) {
    return Object.prototype.hasOwnProperty.call(UPLOADS, String(chave || '')) ? UPLOADS[chave] : null;
}

module.exports = { UPLOADS, uploadDe, MIMES_ARQUIVO, TIPOS_EXAME, RESULTADOS_EXAME, MAX_OBS, MAX_CID, MAX_DIAS, hojeSP, dataValida };
