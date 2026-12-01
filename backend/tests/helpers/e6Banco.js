// Suporte dos testes que precisam de BANCO DE VERDADE (concorrência do "Lançar e conciliar").
//
// Só roda quando `E6_TEST_DATABASE_URL` aponta para um banco descartável cujo nome termina em
// `_teste` (ex.: hardt_e6_teste). Sem a variável, os testes que usam este helper são PULADOS —
// a suite normal (`npm test`) continua sem tocar em banco nenhum, como sempre.
//
// Usa a rota REAL (`routes/conciliacaoBancaria.js`) + service REAL + Prisma REAL; só a
// autenticação é trocada por um stub que põe um admin em `req.user` (o JWT não é o assunto).
const path = require('path');
const express = require('express');
const http = require('http');

const URL_BANCO = process.env.E6_TEST_DATABASE_URL || '';
const nomeBanco = (URL_BANCO.split('?')[0].split('/').pop() || '');
const BANCO_OK = !!URL_BANCO && /_teste$/.test(nomeBanco);
const MOTIVO_SKIP = BANCO_OK
    ? false
    : 'defina E6_TEST_DATABASE_URL apontando para um banco descartável terminado em _teste (ex.: hardt_e6_teste)';

const ADMIN_ID = 'e6t-admin';
const CONTA_ID = 'e6t-conta-banco';
const OUTRA_CONTA_ID = 'e6t-conta-outro-banco';

let prisma = null;
let servidor = null;
let baseUrl = null;
let contador = 0;

async function iniciar() {
    if (!BANCO_OK) throw new Error('E6_TEST_DATABASE_URL inválida (precisa terminar em _teste)');
    process.env.DATABASE_URL = URL_BANCO.includes('connection_limit') ? URL_BANCO : `${URL_BANCO}${URL_BANCO.includes('?') ? '&' : '?'}connection_limit=6`;
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-e6-0123456789abcdef';
    prisma = require('../../config/database');

    // stub da autenticação: o resto (rota, permissão `checkAcesso`, service, banco) é real
    const authPath = require.resolve('../../middlewares/authMiddleware');
    require.cache[authPath] = {
        id: authPath, filename: authPath, loaded: true,
        exports: (req, _res, next) => { req.user = { id: ADMIN_ID, nome: 'QA E6', login: 'qae6' }; next(); }
    };
    const router = require('../../routes/conciliacaoBancaria');
    const app = express();
    app.use(express.json());
    app.use('/api/conciliacao-bancaria', router);

    await prisma.vendedor.upsert({
        where: { id: ADMIN_ID },
        update: {},
        create: { id: ADMIN_ID, nome: 'QA E6 (descartável)', permissoes: JSON.stringify({ admin: true }) }
    });
    for (const id of [CONTA_ID, OUTRA_CONTA_ID]) {
        await prisma.contaFinanceira.upsert({
            where: { id }, update: {}, create: { id, nomeBanco: `E6 ${id}`, tipoUso: 'BANCO', ativo: true }
        });
    }
    servidor = http.createServer(app);
    await new Promise((r) => servidor.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${servidor.address().port}`;
    return { prisma, ADMIN_ID, CONTA_ID, OUTRA_CONTA_ID };
}

async function encerrar() {
    if (servidor) { servidor.closeAllConnections?.(); await new Promise((r) => servidor.close(r)); servidor = null; }
    if (prisma) await prisma.$disconnect();
}

/** Cria uma linha de extrato PENDENTE (tipo DEBITO por padrão). */
async function criarLinha(extra = {}) {
    contador++;
    const importacao = await prisma.extratoImportacao.create({
        data: { contaFinanceiraCaId: extra.contaFinanceiraCaId || CONTA_ID, nomeArquivo: `e6t-${Date.now()}-${contador}.ofx` }
    });
    return prisma.extratoLancamento.create({
        data: {
            importacaoId: importacao.id,
            contaFinanceiraCaId: extra.contaFinanceiraCaId || CONTA_ID,
            fitId: `e6t-${Date.now()}-${contador}-${Math.random().toString(36).slice(2, 8)}`,
            data: new Date('2026-11-28T15:00:00Z'),
            valor: 1.5,
            tipo: 'DEBITO',
            descricao: 'Pagamento Pix 55.666.777/0001-88 CELESC',
            checkNum: 'E1234567890ABC',
            ...extra
        }
    });
}

async function chamar(metodo, caminho, corpo) {
    const resp = await fetch(baseUrl + '/api/conciliacao-bancaria' + caminho, {
        method: metodo,
        headers: corpo !== undefined ? { 'Content-Type': 'application/json' } : {},
        body: corpo !== undefined ? JSON.stringify(corpo) : undefined
    });
    let json = null;
    try { json = await resp.json(); } catch (_) { /* sem corpo */ }
    return { status: resp.status, json };
}

module.exports = { BANCO_OK, MOTIVO_SKIP, ADMIN_ID, CONTA_ID, OUTRA_CONTA_ID, iniciar, encerrar, criarLinha, chamar, getPrisma: () => prisma };
