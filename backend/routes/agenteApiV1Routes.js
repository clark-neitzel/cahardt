// /api/agente/v1 — as rotas que o PRÓPRIO agente (token cah_ag_) alcança neste PR.
// A autenticação e a POLÍTICA do agente (authMiddleware -> services/agentePoliticaService.js) são aplicadas na montagem.
// Só leitura: nenhuma rota daqui escreve nada (as solicitações só são LIDAS; quem decide é o dono, em /api/agentes/solicitacoes).
const express = require('express');
const prisma = require('../config/database');
const { caminhosPermitidos } = require('../config/agenteAcesso');
const politica = require('../services/agentePoliticaService');
const solicitacoes = require('../services/agenteSolicitacaoService');
const kit = require('../services/agenteKitService');
const estoque = require('../services/agenteEstoqueService');
const ficha = require('../services/agenteFichaService');

const router = express.Router();

const DIA_MS = 24 * 60 * 60 * 1000;

// Dados (sem segredo) do token em uso: o Luke consegue avisar quando faltar pouco para vencer.
async function infoTokenEmUso(tokenId) {
    if (!tokenId) return null;
    try {
        const t = await prisma.agenteToken.findUnique({ where: { id: String(tokenId) }, select: { prefixo: true, expiraEm: true } });
        if (!t) return null;
        const exp = t.expiraEm ? new Date(t.expiraEm) : null;
        return {
            prefixo: t.prefixo,
            expiraEm: exp,
            diasRestantes: exp ? Math.max(0, Math.ceil((exp.getTime() - Date.now()) / DIA_MS)) : null,
        };
    } catch (e) {
        console.error('[Agente] meu-acesso: falha ao ler o token em uso:', e.message);
        return null; // nunca derruba a rota por causa do campo informativo
    }
}

// Quem sou eu e até onde posso ir: nome, permissões VIVAS do banco e caminhos liberados.
// `token` (acrescentado): { prefixo, expiraEm, diasRestantes } do token em uso — sem segredo/hash.
// `politica` (acrescentado, PR-A): resumo do que a política libera/pede/bloqueia hoje para ESTE agente
// (contagem de funções por nível e por família — sem listar as ~1200 rotas). `caminhosPermitidos` segue
// mostrando só o que é SEMPRE liberado (contrato antigo, não removido).
router.get('/meu-acesso', async (req, res) => {
    let resumo = null;
    try {
        resumo = await politica.resumoCurto(req.app, req.user.id);
    } catch (e) {
        console.error('[Agente] meu-acesso: falha ao resumir a política:', e.message);
    }
    // `matriz` (acrescentado, D1): null enquanto a matriz não está ativa para este agente (política antiga);
    // ativa -> o que cada módulo permite por ação (SIM / PEDE / NAO).
    let matrizResumo = null;
    try {
        matrizResumo = await require('../services/agenteMatrizService').resumoParaAgente(req.app, req.user.id);
    } catch (e) {
        console.error('[Agente] meu-acesso: falha ao resumir a matriz:', e.message);
    }
    let pendentes = 0;
    try {
        pendentes = await solicitacoes.pendentesDoAgente(req.user.id);
    } catch (e) {
        console.error('[Agente] meu-acesso: falha ao contar as solicitações:', e.message);
    }
    res.json({
        id: req.user.id,
        nome: req.user.nome,
        agente: req.user.agente === true,
        permissoes: req.user.permissoes || {},
        caminhosPermitidos: caminhosPermitidos(),
        token: await infoTokenEmUso(req.user.agenteTokenId),
        politica: resumo,
        matriz: matrizResumo,
        solicitacoes: { pendentes },
        // sem a matriz o texto é o de sempre; com ela ativa, a frase "escrita nunca é liberada direto" deixaria de ser verdade
        observacao: matrizResumo
            ? 'A matriz de permissões (campo `matriz`) vale por módulo e ação: SIM executa direto (criar exige o header Idempotency-Key, e o servidor pode rebaixar para PEDE por segurança — veja `motivoGuarda` na resposta 202); PEDE guarda o pedido e responde 202 (o dono autoriza ou recusa; acompanhe em /api/agente/v1/solicitacoes/:id); NAO responde 403 AGENTE_SEM_PERMISSAO. Bloqueios fixos e funções só de administrador não mudam.'
            : 'A política vale por função (MÉTODO + caminho): LIBERADO passa; PEDE guarda o pedido e responde 202 (o dono autoriza ou recusa; acompanhe em /api/agente/v1/solicitacoes/:id); BLOQUEADO nega. Função nova nasce BLOQUEADA. Escrita nunca é liberada direto: sempre passa pela autorização do dono.',
    });
});

function tratar(res, e, msg) {
    if (e && e.status) return res.status(e.status).json({ error: e.message });
    console.error(msg, e && e.message);
    return res.status(500).json({ error: msg });
}

// As solicitações do PRÓPRIO agente (nunca as de outro): andamento e resultado de cada pedido de autorização.
// { status, resultadoStatus, resultado, idsResultado, decididoPorNome, observacaoDecisao, createdAt, expiraEm } (+ id, resumo).
router.get('/solicitacoes', async (req, res) => {
    try { res.json(await solicitacoes.listarDoAgente(req.user.id, req.query || {})); }
    catch (e) { tratar(res, e, 'Erro ao listar as suas solicitações.'); }
});

router.get('/solicitacoes/:id', async (req, res) => {
    try { res.json(await solicitacoes.doAgente(req.user.id, req.params.id)); }
    catch (e) { tratar(res, e, 'Erro ao ler a solicitação.'); }
});

// Estoque (SÓ LEITURA): produtos com saldo, mínimo e unidade, do menor saldo para o maior.
//   GET /estoque  ?busca=<nome|código> &abaixoMinimo=true &somenteAcabados=true &semReceita=true &comReceita=true &excluirKitFesta=true &limite=<1..500, padrão 50> &categoria= &incluirInativos=true
//   GET /estoque/:chave  um produto pelo id ou pelo código
// -> { total, retornados, ordenacao, itens: [{ id, codigo, nome, unidade, categoria, saldo, estoqueTotal, estoqueReservado, estoqueMinimo, abaixoMinimo, demandaPendente, faltaProduzir, temReceita, kitFesta, ativo }] }
// Todo GET de /api/agente/v1 é LIBERADO (não pede autorização); aqui nada grava.
router.get('/estoque', async (req, res) => {
    try { res.json(await estoque.listar(req.user.permissoes, req.query || {})); }
    catch (e) { tratar(res, e, 'Erro ao consultar o estoque.'); }
});

// Necessidade de MATÉRIA-PRIMA (SÓ LEITURA, exige permissão pcp.estoque): quanta MP os produtos acabados em estoque representam
// (saldo × ficha técnica vigente, sub-receitas explodidas), por insumo, com estoque atual e diferença.
//   GET /estoque/necessidade-mp  ?base=total|disponivel (padrão total)
// -> { base, totalAcabadosComSaldo, comFicha, necessidades: [{ itemPcpId, produtoId, codigo, nome, tipo, unidade, necessario, estoqueAtual, diferenca, comprasEm, principaisFontes: [...] }],
//      produtosSemFicha: [...], subSemFicha: [...], avisosUnidade: [...], observacao }
// DECLARADA ANTES de /estoque/:chave (senão "necessidade-mp" seria lido como código de produto).
router.get('/estoque/necessidade-mp', async (req, res) => {
    try { res.json(await ficha.necessidadeMp(req.user.permissoes, req.query || {})); }
    catch (e) { tratar(res, e, 'Erro ao calcular a necessidade de matéria-prima.'); }
});

router.get('/estoque/:chave', async (req, res) => {
    try { res.json(await estoque.um(req.user.permissoes, req.params.chave)); }
    catch (e) { tratar(res, e, 'Erro ao consultar o produto no estoque.'); }
});

// Ficha técnica vigente de um produto (SÓ LEITURA, exige permissão pcp.receitas): 1º nível + lista EXPLODIDA por unidade final
// (sub-receitas abertas), com estoque/custo de cada insumo e `comprasEm` ('itemPcp'|'produto'|null: onde acertar). 404 se não há ficha.
//   GET /ficha-tecnica/:chave   (chave = id ou código do produto)
// -> { produto, fonte: { tipo: 'propria'|'referencia', fator }, receita, custoPorUnidade, temCustoFaltando, itens: [...], explodida: [...], avisos: { subSemFicha, unidade }, observacao }
router.get('/ficha-tecnica/:chave', async (req, res) => {
    try { res.json(await ficha.fichaTecnica(req.user.permissoes, req.params.chave)); }
    catch (e) { tratar(res, e, 'Erro ao consultar a ficha técnica.'); }
});

// Catálogo vivo em formato OpenAPI 3.1.0 filtrado para ESTE agente (sem rotas em NÃO nem bloqueios fixos).
router.get('/openapi.json', async (req, res) => {
    try {
        res.set('Cache-Control', 'no-store');
        res.json(await kit.gerarOpenApi(req.app, req.user.id, { baseUrl: kit.baseUrlDe(req) }));
    } catch (e) { tratar(res, e, 'Erro ao gerar a especificação OpenAPI.'); }
});

module.exports = router;
