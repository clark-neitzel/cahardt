/**
 * Cadastro de CONTA FINANCEIRA (banco/caixa) pelo app — criar e editar (nunca excluir).
 *
 * Até aqui as contas nasciam só do seed (migrationService) ou do sync com o Conta Azul.
 * Este service permite ao ADMIN cadastrar uma conta nova e ajustar nome/ativa/observação,
 * e garante a "Banco Clarkson" (conta corrente do sócio) no boot.
 *
 * Regras:
 *  - `tipoUso` vem de uma lista fechada e NÃO pode ser mudado depois (há lógica que olha o tipo);
 *  - nome único (comparando sem acento, caixa e espaços repetidos);
 *  - o nome de uma conta nova não pode conter "caixinha" nem "conta azul": há rotinas do sistema
 *    que acham a conta do Caixa / do CA por `nomeBanco contains` — uma homônima as confundiria;
 *  - as contas que JÁ têm essas palavras (Caixinha, Conta Azul) são PROTEGIDAS: não inativam nem perdem a palavra;
 *  - não se cria conta tipo DINHEIRO (a Caixinha é a única) e só pode haver 1 CONTA_SOCIO;
 *  - criar/editar rodam em transação com trava (advisory lock) para não haver corrida de duplicata;
 *  - nada aqui mexe em transferência, DRE ou saldo: a conta é uma conta como as outras.
 *
 * Erros saem estruturados: { status, codigo, message }.
 */
const crypto = require('crypto');
const prisma = require('../config/database');

// Lista fechada para contas CRIADAS pelo app.
// Todos os tipos conhecidos (exibição/legado). DINHEIRO existe, mas NÃO se cria mais: a "Caixinha" é a única.
const TIPOS_USO = Object.freeze([
    'CONTA_CORRENTE', 'BOLETO_BANCARIO', 'DINHEIRO', 'ASAAS', 'CARTAO_CREDITO',
    'APLICACAO', 'POUPANCA', 'OUTROS', 'CONTA_SOCIO'
]);
// Tipos que o app deixa CRIAR (sem DINHEIRO).
const TIPOS_USO_CRIAVEIS = Object.freeze(TIPOS_USO.filter((t) => t !== 'DINHEIRO'));
// Valores que o sistema já grava por conta própria (não se escolhe na tela; só existem em linhas antigas).
const TIPOS_USO_LEGADOS = Object.freeze(['DESCONHECIDA', 'LEGADO']);

// Conta do sócio: id FIXO (uuid v4 literal) — o mesmo em qualquer ambiente.
const CONTA_SOCIO_ID = '6f1c2b8e-3a47-4d59-9e0b-5c7d2a41b9f3';
const CONTA_SOCIO_NOME = 'Banco Clarkson';
const CONTA_SOCIO_TIPO = 'CONTA_SOCIO';
const CONTA_SOCIO_OBS = 'Conta corrente do sócio Clarkson Neitzel (Nubank). Transferências da Hardt entram aqui; despesas da empresa pagas no cartão pessoal saem daqui.';

const NOME_MAX = 80;
const RESERVADOS = ['caixinha', 'conta azul'];
// Trava de concorrência (advisory lock do Postgres, vale até o fim da transação): criar/editar conta é raro,
// então serializar tudo numa fila só é barato e impede 3 cliques/POSTs paralelos de criarem 3 contas iguais.
const LOCK_CADASTRO_CONTA = 7301204;
const TX_OPCOES = { timeout: 20000, maxWait: 10000 };

const MSG_PROTEGIDA = (palavras) =>
    `Esta conta não pode ser inativada nem perder o nome "${palavras.map((p) => (p === 'caixinha' ? 'Caixinha' : 'Conta Azul')).join('" / "')}": o sistema encontra essa conta pelo nome (Caixa, recebimentos em dinheiro e Conta Azul). Se mudar, os recebimentos deixam de cair nela.`;

function erro(status, codigo, message) {
    const e = new Error(message);
    e.status = status; e.codigo = codigo;
    return e;
}

/** trim, espaços repetidos viram um, minúsculas, sem acento. */
function normalizarNome(s) {
    return String(s == null ? '' : s)
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/\s+/g, ' ').trim().toLowerCase();
}

/** trim, espaços repetidos viram um, minúsculas — MANTÉM o acento (é assim que o ILIKE do Postgres enxerga o nome). */
function nomeLiteral(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase();
}

const contemReservado = (norm) => RESERVADOS.some((r) => norm.includes(r));

function validarNome(bruto) {
    if (bruto === undefined || bruto === null) throw erro(400, 'NOME_OBRIGATORIO', 'Informe o nome da conta.');
    if (typeof bruto !== 'string') throw erro(400, 'NOME_INVALIDO', 'O nome da conta precisa ser um texto.');
    const nome = bruto.replace(/\s+/g, ' ').trim();
    if (!nome) throw erro(400, 'NOME_OBRIGATORIO', 'Informe o nome da conta.');
    if (nome.length > NOME_MAX) throw erro(400, 'NOME_LONGO', `O nome da conta pode ter no máximo ${NOME_MAX} caracteres.`);
    return nome;
}

function validarObs(bruto) {
    if (bruto === undefined || bruto === null) return null;
    if (typeof bruto !== 'string') throw erro(400, 'OBS_INVALIDA', 'A observação precisa ser um texto.');
    const t = bruto.trim();
    if (t.length > 500) throw erro(400, 'OBS_LONGA', 'A observação pode ter no máximo 500 caracteres.');
    return t || null;
}

async function nomeJaExiste(db, nomeNorm, ignorarId = null) {
    const todas = await db.contaFinanceira.findMany({ select: { id: true, nomeBanco: true } });
    return todas.some((c) => c.id !== ignorarId && normalizarNome(c.nomeBanco) === nomeNorm);
}

async function criar({ nomeBanco, tipoUso, obs, ativo } = {}) {
    const nome = validarNome(nomeBanco);
    const norm = normalizarNome(nome);
    if (tipoUso === 'DINHEIRO') {
        throw erro(400, 'TIPO_DINHEIRO_NAO_CRIAVEL', 'Já existe a conta de dinheiro (Caixinha) — todo o dinheiro vivo entra nela. Não é possível criar outra conta do tipo Dinheiro.');
    }
    if (!TIPOS_USO_CRIAVEIS.includes(tipoUso)) {
        throw erro(400, 'TIPO_INVALIDO', `Tipo de conta inválido. Use um destes: ${TIPOS_USO_CRIAVEIS.join(', ')}.`);
    }
    if (ativo !== undefined && typeof ativo !== 'boolean') throw erro(400, 'ATIVO_INVALIDO', 'O campo "ativo" precisa ser verdadeiro ou falso.');
    if (contemReservado(norm)) {
        throw erro(400, 'NOME_RESERVADO', 'Esse nome não pode ser usado: "Caixinha" e "Conta Azul" são nomes reservados do sistema.');
    }
    const observacao = validarObs(obs);

    try {
        return await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_CADASTRO_CONTA})`;
            // checagens SÓ depois de pegar a trava: quem chegou depois enxerga o que o primeiro gravou
            if (tipoUso === CONTA_SOCIO_TIPO) {
                const ja = await tx.contaFinanceira.findFirst({ where: { tipoUso: CONTA_SOCIO_TIPO }, select: { id: true } });
                if (ja) throw erro(409, 'CONTA_SOCIO_JA_EXISTE', 'Já existe a "Conta do sócio" (ativa ou inativa). Só pode haver uma — edite a que já existe.');
            }
            if (await nomeJaExiste(tx, norm)) throw erro(409, 'NOME_DUPLICADO', 'Já existe uma conta com esse nome.');
            return tx.contaFinanceira.create({
                data: { id: crypto.randomUUID(), nomeBanco: nome, tipoUso, ativo: ativo === undefined ? true : ativo, obs: observacao }
            });
        }, TX_OPCOES);
    } catch (e) {
        if (e && e.code === 'P2002') throw erro(409, 'NOME_DUPLICADO', 'Já existe uma conta com esse nome.');
        throw e;
    }
}

async function atualizar(id, corpo = {}) {
    if (Object.prototype.hasOwnProperty.call(corpo, 'tipoUso')) {
        throw erro(400, 'TIPO_NAO_EDITAVEL', 'O tipo da conta não pode ser alterado depois de criada.');
    }
    // validações que não dependem do banco, antes de abrir a transação
    const nomeNovo = corpo.nomeBanco !== undefined ? validarNome(corpo.nomeBanco) : undefined;
    if (corpo.ativo !== undefined && typeof corpo.ativo !== 'boolean') throw erro(400, 'ATIVO_INVALIDO', 'O campo "ativo" precisa ser verdadeiro ou falso.');
    const obsNova = corpo.obs !== undefined ? validarObs(corpo.obs) : undefined;

    try {
        return await prisma.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_CADASTRO_CONTA})`;
            const atual = await tx.contaFinanceira.findUnique({ where: { id: String(id) } });
            if (!atual) throw erro(404, 'CONTA_NAO_ENCONTRADA', 'Conta não encontrada.');
            // protegida se o nome atual tem a palavra na forma literal OU sem acento (as duas contam)
            const lit = nomeLiteral(atual.nomeBanco);
            const normAtual = normalizarNome(atual.nomeBanco);
            const palavrasAtuais = RESERVADOS.filter((r) => lit.includes(r) || normAtual.includes(r));
            const protegida = palavrasAtuais.length > 0;

            const data = {};
            if (nomeNovo !== undefined) {
                const norm = normalizarNome(nomeNovo);
                if (protegida) {
                    // conta que o sistema acha pelo nome (ILIKE, que NÃO ignora acento): o nome novo tem que
                    // manter a(s) palavra(s) LITERAIS — "Caixínha" / "Conta Azúl" não servem
                    const litNovo = nomeLiteral(nomeNovo);
                    if (!palavrasAtuais.every((p) => litNovo.includes(p))) throw erro(400, 'CONTA_PROTEGIDA', MSG_PROTEGIDA(palavrasAtuais));
                } else if (contemReservado(norm)) {
                    throw erro(400, 'NOME_RESERVADO', 'Esse nome não pode ser usado: "Caixinha" e "Conta Azul" são nomes reservados do sistema.');
                }
                if (await nomeJaExiste(tx, norm, atual.id)) throw erro(409, 'NOME_DUPLICADO', 'Já existe uma conta com esse nome.');
                data.nomeBanco = nomeNovo;
            }
            if (corpo.ativo !== undefined) {
                if (protegida && corpo.ativo === false) throw erro(400, 'CONTA_PROTEGIDA', MSG_PROTEGIDA(palavrasAtuais));
                data.ativo = corpo.ativo;
            }
            if (obsNova !== undefined) data.obs = obsNova;

            if (Object.keys(data).length === 0) return atual;
            return tx.contaFinanceira.update({ where: { id: atual.id }, data });
        }, TX_OPCOES);
    } catch (e) {
        if (e && e.code === 'P2002') throw erro(409, 'NOME_DUPLICADO', 'Já existe uma conta com esse nome.');
        throw e;
    }
}

/**
 * Garante a conta do sócio (chamada no boot). Idempotente e NUNCA sobrescreve:
 * se já existe uma conta do tipo CONTA_SOCIO, ou uma chamada "Banco Clarkson" (mesmo renomeada
 * depois pelo dono, o tipo a identifica), não faz nada.
 * @returns {Promise<{criada: boolean, id?: string}>}
 */
async function garantirContaSocio() {
    const todas = await prisma.contaFinanceira.findMany({ select: { id: true, nomeBanco: true, tipoUso: true } });
    const existente = todas.find((c) => c.tipoUso === CONTA_SOCIO_TIPO || normalizarNome(c.nomeBanco) === normalizarNome(CONTA_SOCIO_NOME));
    if (existente) return { criada: false, id: existente.id };
    try {
        await prisma.contaFinanceira.create({
            data: { id: CONTA_SOCIO_ID, nomeBanco: CONTA_SOCIO_NOME, tipoUso: CONTA_SOCIO_TIPO, ativo: true, obs: CONTA_SOCIO_OBS }
        });
        return { criada: true, id: CONTA_SOCIO_ID };
    } catch (e) {
        if (e && e.code === 'P2002') return { criada: false, id: CONTA_SOCIO_ID }; // outra instância criou primeiro
        throw e;
    }
}

module.exports = {
    TIPOS_USO, TIPOS_USO_CRIAVEIS, TIPOS_USO_LEGADOS, CONTA_SOCIO_ID, CONTA_SOCIO_NOME, CONTA_SOCIO_TIPO, CONTA_SOCIO_OBS,
    normalizarNome, criar, atualizar, garantirContaSocio
};
