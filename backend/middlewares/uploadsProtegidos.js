// Guarda de /uploads: fecha com login as pastas sensíveis que antes abriam sem autenticação.
// Montado em index.js ANTES do express.static('/uploads').
//
//  - xml-nfe, backfill-cidades ........ 403 sempre (só leitura pelo servidor/rotas autenticadas)
//  - certificado, notas-xml, cache-fiscal, anexos, contas-pagar, agente-solicitacoes, correcao-referencias
//    ................................... 403 sempre. REFORÇO: o index.js já barra essas pastas pelo texto da URL; aqui a
//                                        mesma regra vale sobre o caminho normalizado, como o express.static o lê
//                                        (em produção o atalho por endereço escrito de outro jeito não se reproduziu).
//  - funcionarios/** ................... admin ou Ver/Editar Ponto, por login (Bearer) ou ?mt=<token de mídia>;
//                                        EXCEÇÃO: funcionarios/<id>/foto-* continua público (tablet do Como Fazer)
//  - curriculos/** ..................... admin ou Ver/Editar RH, idem; + ?mt= de edição do candidato (tipo
//                                        curriculo_edit), restrito ao arquivo da foto do PRÓPRIO candidato (cpf do token)
//
// O token de mídia (tipo 'midia', 12h) é emitido por GET /api/auth/midia-token e NÃO vale como login. Ele só diz
// QUEM é: a permissão é lida do banco a cada pedido (cache de 60s), no token de mídia e no Bearer.
// "Login" aqui = o mesmo do authMiddleware: usuário externo (contador) e usuário-agente NÃO abrem.
const path = require('path');
const jwt = require('jsonwebtoken');
const prisma = require('../config/database');
const JWT_SECRET = require('../config/jwtSecret');

const PASTAS_BLOQUEADAS = new Set([
    'xml-nfe', 'backfill-cidades',
    'certificado', 'notas-xml', 'cache-fiscal', 'anexos', 'contas-pagar',
    'correcao-referencias', // retratos "antes" da correção de compras/estoque (dado interno): só pelo servidor, nunca por URL
    'agente-solicitacoes', // quarentena dos anexos do agente (exame/atestado em análise): só pela rota de admin /api/agentes/solicitacoes/:id/arquivo
]);
// Quem abre cada pasta protegida. MESMA expressão das rotas que servem essas telas em routes/rh.js
// (funcionarios = checkPonto; curriculos = checkRH). Mexeu lá, mexa aqui — o teste compara os dois.
const REGRA_DA_PASTA = new Map([
    ['funcionarios', (p) => p.admin === true || !!p.Pode_Ver_Ponto || !!p.Pode_Editar_Ponto],
    ['curriculos', (p) => p.admin === true || !!p.Pode_Ver_RH || !!p.Pode_Editar_RH],
]);

const negar = (res) => res.status(403).json({ error: 'Acesso negado.' });

// cache curto: uid -> { perms, ate }  (evita consultar o banco a cada imagem); perms null = não abre nada
const CACHE_MS = 60 * 1000;
const cacheUsuarios = new Map();

// Permissões (objeto) de quem PODE abrir arquivos; null para inexistente, inativo, agente ou externo.
async function permissoesDoUsuario(uid) {
    const id = typeof uid === 'string' ? uid : '';
    if (!id || id.length > 100) return null; // Vendedor.id é String (UUID do CA)
    const hit = cacheUsuarios.get(id);
    if (hit && hit.ate > Date.now()) return hit.perms;
    let perms = null;
    try {
        const v = await prisma.vendedor.findUnique({ where: { id }, select: { ativo: true, agente: true, permissoes: true } });
        if (v && v.ativo !== false && v.agente !== true) {
            const p = typeof v.permissoes === 'string' ? JSON.parse(v.permissoes) : v.permissoes || {};
            // Espelha o authMiddleware: externo = !admin && Usuario_Externo === true (admin ignora o interruptor).
            if (!(!p.admin && p.Usuario_Externo === true)) perms = p;
        }
    } catch (e) {
        console.error('[uploadsProtegidos] falha ao consultar usuário:', e.message);
        return null; // na dúvida (banco fora ou permissão ilegível), nega
    }
    if (cacheUsuarios.size > 500) cacheUsuarios.clear();
    cacheUsuarios.set(id, { perms, ate: Date.now() + CACHE_MS });
    return perms;
}

async function usuarioPodeAbrir(uid, regra) {
    const perms = await permissoesDoUsuario(uid);
    return !!perms && regra(perms);
}

// Decodifica e normaliza como o express.static faria, para não haver divergência (maiúsculas, %2e%2e, //, /../).
function normalizar(rawPath) {
    let dec;
    try { dec = decodeURIComponent(rawPath); } catch { return null; }
    if (dec.includes('\0')) return null;
    dec = dec.replace(/\\/g, '/');
    const norm = path.posix.normalize('/' + dec).replace(/^\/+/, '');
    if (norm === '..' || norm.startsWith('../')) return null;
    return norm.split('/').filter(Boolean);
}

async function uploadsProtegidos(req, res, next) {
    try {
        const partes = normalizar(req.path);
        if (partes === null) return negar(res);
        if (!partes.length) return next();
        const pasta = partes[0].toLowerCase(); // FS do Mac é case-insensitive; compara em minúsculas

        if (PASTAS_BLOQUEADAS.has(pasta)) return negar(res);
        const regra = REGRA_DA_PASTA.get(pasta);
        if (!regra) return next();

        // Foto de funcionário: funcionarios/<id>/foto-<...> (exatamente 3 segmentos) segue pública
        if (pasta === 'funcionarios' && partes.length === 3 && partes[2].toLowerCase().startsWith('foto-')) {
            return next();
        }

        let liberado = false;

        // 1) Login normal (Bearer) — nunca aceita token de mídia/curriculo_edit aqui
        const h = req.headers.authorization || '';
        if (h.startsWith('Bearer ')) {
            try {
                const d = jwt.verify(h.slice(7), JWT_SECRET, { algorithms: ['HS256'] });
                if (!d.tipo && d.id != null && await usuarioPodeAbrir(d.id, regra)) liberado = true;
            } catch { /* token inválido: segue para ?mt= */ }
        }

        // 2) ?mt=
        const mt = typeof req.query.mt === 'string' ? req.query.mt : '';
        if (!liberado && mt) {
            try {
                const d = jwt.verify(mt, JWT_SECRET, { algorithms: ['HS256'] });
                if (d.tipo === 'midia' && await usuarioPodeAbrir(d.uid, regra)) {
                    liberado = true;
                } else if (d.tipo === 'curriculo_edit' && pasta === 'curriculos' && partes.length === 2 && d.cpf) {
                    // só o arquivo da foto do próprio candidato
                    const c = await prisma.curriculo.findUnique({ where: { cpf: String(d.cpf) }, select: { foto: true } });
                    if (c && c.foto && path.posix.basename(c.foto) === partes[1]) liberado = true;
                }
            } catch { /* expirado/adulterado */ }
        }

        if (!liberado) return negar(res);
        res.set('Cache-Control', 'private, max-age=3600');
        return next();
    } catch (e) {
        console.error('[uploadsProtegidos]', e);
        return negar(res);
    }
}

module.exports = uploadsProtegidos;
