/**
 * Configuração GERAL de PEDIDOS (seção "Pedidos" em Configurações).
 * Guardada em `app_configs`, chave abaixo (mesmo mecanismo chave/valor das demais configs).
 *
 *   avisoPrecoToleranciaPct — tolerância (%) do aviso interno "preço acima/abaixo da tabela do cliente".
 *   Diferença até esse percentual (para mais ou para menos) conta como "na tabela". Padrão 1. Faixa 0–100.
 *
 * ⚠️ A gravação passa SEMPRE por `salvar()` (rota PUT /api/config/pedidos): valida o número e
 * registra quem mudou no AuditLog. Não usar o genérico `POST /api/config/pedidos_config`.
 */
const prisma = require('./database');

const CHAVE = 'pedidos_config';

const PADRAO = {
    avisoPrecoToleranciaPct: 1,
};

// Cache curto: a listagem de Pedidos lê a tolerância a cada página.
let _cache = null;
let _cacheEm = 0;
const TTL_MS = 30000;

function validarTolerancia(v) {
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v.replace(',', '.')) : v;
    if (typeof n !== 'number' || !Number.isFinite(n)) return { ok: false, erro: 'avisoPrecoToleranciaPct: informe um número.' };
    if (n < 0 || n > 100) return { ok: false, erro: 'avisoPrecoToleranciaPct: use um valor entre 0 e 100.' };
    return { ok: true, valor: Math.round(n * 100) / 100 };
}

const get = async ({ fresh = false } = {}) => {
    if (!fresh && _cache && Date.now() - _cacheEm < TTL_MS) return _cache;
    try {
        const linha = await prisma.appConfig.findUnique({ where: { key: CHAVE } });
        const valor = linha?.value && typeof linha.value === 'object' ? linha.value : {};
        const cfg = { ...PADRAO };
        if (valor.avisoPrecoToleranciaPct !== undefined) {
            const r = validarTolerancia(valor.avisoPrecoToleranciaPct);
            if (r.ok) cfg.avisoPrecoToleranciaPct = r.valor;
        }
        _cache = cfg;
    } catch (e) {
        // Banco fora do ar não derruba a listagem: mantém o último valor bom (ou o padrão).
        console.error('[PedidosConfig] Falha ao ler config:', e.message);
        if (!_cache) _cache = { ...PADRAO };
    }
    _cacheEm = Date.now();
    return _cache;
};

/** Grava só o que mudou. `usuario` = { id, nome }. Devolve { cfg, erros[], alteradas[] }. */
const salvar = async (parcial, usuario) => {
    const atual = await get({ fresh: true });
    const novo = { ...atual };
    const erros = [];
    const alteradas = [];
    for (const [chave, bruto] of Object.entries(parcial || {})) {
        if (!(chave in PADRAO)) { erros.push(`Chave desconhecida: ${chave}`); continue; }
        const r = validarTolerancia(bruto);
        if (!r.ok) { erros.push(r.erro); continue; }
        if (atual[chave] !== r.valor) {
            alteradas.push({ chave, de: atual[chave], para: r.valor });
            novo[chave] = r.valor;
        }
    }
    if (erros.length) return { cfg: atual, erros, alteradas: [] };
    if (alteradas.length) {
        await prisma.appConfig.upsert({
            where: { key: CHAVE },
            update: { value: novo },
            create: { key: CHAVE, value: novo },
        });
        _cache = novo;
        _cacheEm = Date.now();
        // Histórico depois do upsert, em try/catch próprio: log nunca desfaz a config.
        for (const a of alteradas) {
            try {
                await prisma.auditLog.create({
                    data: {
                        acao: 'CONFIG_PEDIDOS',
                        entidade: 'AppConfig',
                        entidadeId: CHAVE,
                        detalhes: JSON.stringify(a),
                        usuarioId: String(usuario?.id || 'desconhecido'),
                        usuarioNome: String(usuario?.nome || 'Desconhecido'),
                    },
                });
            } catch (e) {
                console.error('[PedidosConfig] Falha ao gravar histórico:', e.message);
            }
        }
    }
    return { cfg: novo, erros: [], alteradas };
};

const limparCache = () => { _cache = null; _cacheEm = 0; };

module.exports = { CHAVE, PADRAO, get, salvar, validarTolerancia, limparCache };
