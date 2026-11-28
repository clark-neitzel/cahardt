// Estoque SÓ LEITURA para o agente (Luke) — GET /api/agente/v1/estoque.
// Nada aqui grava: só prisma.produto.findMany (e relações de leitura). Mesma regra de visibilidade
// da tela Posição (GET /api/estoque/posicao): admin vê tudo; os demais só as categorias em permissoes.estoque.
const prisma = require('../config/database');

const CATEGORIA_ACABADO = 'Produto Acabado';
const LIMITE_PADRAO = 50;
const LIMITE_MAX = 500;

// Token "HF" no nome ou código (o sufixo "-HF" dos produtos de Kit Festa, ex.: "C/25-HF").
// Não pega códigos tipo H22MI1 (H22 ≠ HF).
const RE_HF = /(?:^|[^A-Za-z0-9])HF(?:[^A-Za-z0-9]|$)/i;

class EstoqueErro extends Error {
    constructor(status, message) { super(message); this.status = status; }
}

function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }

function bool(v) { return ['true', '1', 'sim'].includes(String(v == null ? '' : v).trim().toLowerCase()); }

function limiteDe(v) {
    if (v === undefined || v === null || v === '') return LIMITE_PADRAO;
    const n = Math.floor(Number(v));
    if (!Number.isFinite(n) || n < 1) throw new EstoqueErro(400, 'limite inválido: use um inteiro de 1 a ' + LIMITE_MAX + '.');
    return Math.min(n, LIMITE_MAX);
}

// null = sem restrição; [] = não vê nada; [..] = só estas categorias (igual à Posição).
function categoriasPermitidas(permissoes) {
    if (!permissoes || permissoes.admin) return null;
    const regras = Array.isArray(permissoes.estoque) ? permissoes.estoque : [];
    if (regras.length === 0) return [];
    if (regras.some((r) => !r.categoria)) return null;
    return [...new Set(regras.map((r) => r.categoria).filter(Boolean))];
}

// Kit Festa: registro em kitfesta_produtos OU token HF no nome/código (o marcador que o Clarkson citou).
function ehKitFesta(p) {
    if (p && p.kitFestaProduto) return true;
    return RE_HF.test(String(p && p.nome || '')) || RE_HF.test(String(p && p.codigo || ''));
}

// Ficha própria vigente: ItemPcp ATIVO ligado ao produto (produtoId) com Receita status=ativa
// e data de vigência cobrindo agora. É a mesma regra de "ficha própria" de indicadoresCustoService.
// Não conta ficha só de referência (produtoCustoReferenciaId).
function produtoTemReceita(p) {
    const itens = (p && p.itensPcp) || [];
    return itens.some((ip) => ip && ip.ativo !== false && Array.isArray(ip.receitasComoResultado) && ip.receitasComoResultado.length > 0);
}

function selectDe(agora) {
    return {
        id: true, codigo: true, nome: true, unidade: true, categoria: true, ativo: true,
        estoqueTotal: true, estoqueReservado: true, estoqueDisponivel: true, estoqueMinimo: true,
        kitFestaProduto: { select: { id: true } },
        itensPcp: {
            select: {
                id: true,
                ativo: true,
                receitasComoResultado: {
                    where: {
                        status: 'ativa',
                        dataInicioVigencia: { lte: agora },
                        OR: [{ dataFimVigencia: null }, { dataFimVigencia: { gte: agora } }],
                    },
                    select: { id: true },
                    take: 1,
                },
            },
        },
    };
}

// Formato de um item. `saldo` = estoque DISPONÍVEL (total − reservado), o mesmo que a tela Posição compara com o mínimo.
function formatar(p) {
    const saldo = num(p.estoqueDisponivel);
    const minimo = num(p.estoqueMinimo);
    return {
        id: p.id,
        codigo: p.codigo,
        nome: p.nome,
        unidade: p.unidade,
        categoria: p.categoria || null,
        saldo,
        estoqueTotal: num(p.estoqueTotal),
        estoqueReservado: num(p.estoqueReservado),
        estoqueMinimo: minimo,
        abaixoMinimo: minimo > 0 && saldo < minimo,
        demandaPendente: num(p.estoqueReservado), // pedidos ainda não entregues (ABERTO/ENVIAR/SINCRONIZANDO/ERRO)
        faltaProduzir: Math.max(0, num(p.estoqueReservado) - num(p.estoqueTotal)),
        temReceita: produtoTemReceita(p),
        kitFesta: ehKitFesta(p),
        ativo: p.ativo !== false,
    };
}

function whereBase(permissoes, { busca, categoria, incluirInativos, somenteAcabados }) {
    const cats = categoriasPermitidas(permissoes);
    if (cats !== null && cats.length === 0) return null;
    const where = {};
    if (!incluirInativos) where.ativo = true;
    const and = [];
    if (cats !== null) and.push({ categoria: { in: cats } });
    // Produto acabado = categoria de estoque "Produto Acabado" (o mesmo rótulo da tela Posição).
    // Não usa ItemPcp.tipo=PA: o catálogo de venda da Josi é o Produto, não o item de PCP.
    if (bool(somenteAcabados)) and.push({ categoria: { equals: CATEGORIA_ACABADO, mode: 'insensitive' } });
    if (categoria && String(categoria).trim()) and.push({ categoria: { equals: String(categoria).trim(), mode: 'insensitive' } });
    if (busca && String(busca).trim()) {
        const b = String(busca).trim().slice(0, 100);
        and.push({ OR: [{ nome: { contains: b, mode: 'insensitive' } }, { codigo: { contains: b, mode: 'insensitive' } }] });
    }
    if (and.length) where.AND = and;
    return where;
}

// ?busca= ?abaixoMinimo=true ?somenteAcabados=true ?semReceita=true ?comReceita=true
// ?excluirKitFesta=true ?limite= (padrão 50, máx. 500) ?categoria= ?incluirInativos=true
// Ordem: menor saldo primeiro (empate: nome).
async function listar(permissoes, query = {}) {
    const limite = limiteDe(query.limite);
    const where = whereBase(permissoes, { busca: query.busca, categoria: query.categoria, incluirInativos: bool(query.incluirInativos), somenteAcabados: query.somenteAcabados });
    if (where === null) return { total: 0, retornados: 0, ordenacao: 'saldo crescente', itens: [] };
    const linhas = await prisma.produto.findMany({ where, select: selectDe(new Date()) });
    let itens = linhas.map(formatar);
    if (bool(query.abaixoMinimo)) itens = itens.filter((i) => i.abaixoMinimo);
    if (bool(query.semReceita)) itens = itens.filter((i) => !i.temReceita);
    else if (bool(query.comReceita)) itens = itens.filter((i) => i.temReceita);
    if (bool(query.excluirKitFesta)) itens = itens.filter((i) => !i.kitFesta);
    itens.sort((a, b) => (a.saldo - b.saldo) || String(a.nome).localeCompare(String(b.nome), 'pt-BR'));
    const total = itens.length;
    itens = itens.slice(0, limite);
    return { total, retornados: itens.length, ordenacao: 'saldo crescente', itens };
}

// Um produto pelo id (uuid) ou pelo código.
async function um(permissoes, chave) {
    const k = String(chave || '').trim();
    if (!k) throw new EstoqueErro(400, 'Informe o id ou o código do produto.');
    const where = whereBase(permissoes, { incluirInativos: true });
    if (where === null) throw new EstoqueErro(404, 'Produto não encontrado.');
    const linhas = await prisma.produto.findMany({
        where: { ...where, AND: [...(where.AND || []), { OR: [{ id: k }, { codigo: k }] }] },
        select: selectDe(new Date()), take: 2,
    });
    const p = linhas.find((x) => x.id === k) || linhas[0];
    if (!p) throw new EstoqueErro(404, 'Produto não encontrado.');
    return formatar(p);
}

module.exports = {
    listar, um, formatar, categoriasPermitidas, ehKitFesta, produtoTemReceita, RE_HF,
    EstoqueErro, LIMITE_PADRAO, LIMITE_MAX, CATEGORIA_ACABADO,
};
