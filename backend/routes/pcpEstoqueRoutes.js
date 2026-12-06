const express = require('express');
const router = express.Router();
const pcpEstoqueService = require('../services/pcpEstoqueService');
const prisma = require('../config/database');
const inventario = require('../services/inventarioEstoqueService');

async function getPermsFromDB(userId) {
    const v = await prisma.vendedor.findUnique({ where: { id: userId }, select: { permissoes: true } });
    return typeof v?.permissoes === 'string' ? JSON.parse(v.permissoes) : (v?.permissoes || {});
}

function temPermissaoPcp(permissoes) {
    return permissoes.admin || !!permissoes.pcp?.estoque;
}

// GET /api/pcp/estoque/posicao — posição de estoque dos itens PCP
router.get('/posicao', async (req, res) => {
    try {
        const permissoes = await getPermsFromDB(req.user.id);
        if (!temPermissaoPcp(permissoes)) return res.status(403).json({ error: 'Sem permissão PCP.' });

        const { tipo, search, apenasAbaixoMinimo } = req.query;
        const itens = await pcpEstoqueService.posicao({ tipo, search, apenasAbaixoMinimo });
        return res.json(itens);
    } catch (err) {
        console.error('[PCP Estoque] Erro posição:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// POST /api/pcp/estoque/ajuste — ajuste manual de estoque PCP
// Saída maior que o saldo => 400 com o saldo atual (antes gravava a quantidade cheia e travava o saldo em 0).
// Agente (Luke): a observação (mín. 3 caracteres) é obrigatória na SAÍDA — fica no histórico e no cartão de autorização.
router.post('/ajuste', async (req, res) => {
    try {
        const permissoes = await getPermsFromDB(req.user.id);
        if (!temPermissaoPcp(permissoes)) return res.status(403).json({ error: 'Sem permissão PCP.' });

        const { itemPcpId, tipo, quantidade, observacao } = req.body;
        if (!itemPcpId || !tipo || !quantidade) {
            return res.status(400).json({ error: 'itemPcpId, tipo e quantidade são obrigatórios.' });
        }
        if (typeof itemPcpId !== 'string') return res.status(400).json({ error: 'itemPcpId inválido.' });
        if (!['ENTRADA', 'SAIDA'].includes(tipo)) {
            return res.status(400).json({ error: 'tipo deve ser ENTRADA ou SAIDA.' });
        }
        const qtd = (typeof quantidade === 'number' || typeof quantidade === 'string') ? parseFloat(quantidade) : NaN;
        if (!Number.isFinite(qtd) || qtd <= 0) {
            return res.status(400).json({ error: 'quantidade deve ser maior que zero.' });
        }
        if (observacao !== undefined && observacao !== null && typeof observacao !== 'string') {
            return res.status(400).json({ error: 'A observação deve ser um texto.' });
        }
        if (req.user?.agente === true && tipo === 'SAIDA' && String(observacao || '').trim().length < 3) {
            return res.status(400).json({ error: 'Informe o motivo da saída na observação (mínimo 3 caracteres).' });
        }

        // Leitura + escrita do saldo e da movimentação juntas (antes eram 3 operações soltas: uma falha no meio deixava saldo sem histórico)
        const resultado = await prisma.$transaction((tx) => pcpEstoqueService.ajustar({
            itemPcpId,
            tipo,
            quantidade: qtd,
            observacao,
            criadoPorId: req.user?.id,
            estrito: true
        }, tx), { timeout: 20000, maxWait: 10000 });

        return res.json(resultado);
    } catch (err) {
        console.error('[PCP Estoque] Erro ajuste:', err.message);
        // erro do Prisma traz caminho/trecho do servidor na mensagem: nunca devolver ao cliente
        const interno = typeof err?.name === 'string' && err.name.startsWith('Prisma');
        return res.status(err.status || 500).json({ error: interno ? 'Não foi possível registrar o ajuste de estoque.' : err.message });
    }
});

// Valida e carrega os itens de um inventário PCP: ativo e fora da cozinha (itens "Digitar" da etiqueta não têm estoque).
async function carregarItensInventario(validos, invalidos) {
    const itens = await prisma.itemPcp.findMany({
        where: { id: { in: validos.map(v => v.id) } },
        select: { id: true, codigo: true, nome: true, unidade: true, ativo: true, origem: true, estoqueAtual: true, custoUnitario: true, produtoId: true }
    });
    const porId = new Map(itens.map(i => [i.id, i]));
    const aceitos = [];
    for (const v of validos) {
        const item = porId.get(v.id);
        if (!item) { invalidos.push({ id: v.id, motivo: 'item do PCP não encontrado' }); continue; }
        if (item.ativo === false) { invalidos.push({ id: v.id, motivo: `item inativo ("${item.nome}")` }); continue; }
        if (item.origem === 'COZINHA') { invalidos.push({ id: v.id, motivo: `item da cozinha não tem estoque ("${item.nome}")` }); continue; }
        aceitos.push({ ...v, item });
    }
    return aceitos;
}

// POST /api/pcp/estoque/inventario/previa — PRÉVIA (NÃO grava nada): antes/contado/delta, alertas e custo previsto.
// Corpo: { itens: [{ itemPcpId, contado }] } (até 500).
router.post('/inventario/previa', async (req, res) => {
    try {
        const permissoes = await getPermsFromDB(req.user.id);
        if (!temPermissaoPcp(permissoes)) return res.status(403).json({ error: 'Sem permissão PCP.' });

        const { itens } = req.body || {};
        if (!Array.isArray(itens) || itens.length === 0) return res.status(400).json({ error: 'Envie ao menos um item contado.' });
        if (itens.length > inventario.LIMITE_ITENS) return res.status(400).json({ error: `Inventário grande demais (máx. ${inventario.LIMITE_ITENS} itens por envio).` });

        const { validos, invalidos } = inventario.normalizarItens(itens, 'itemPcpId');
        const aceitos = await carregarItensInventario(validos, invalidos);

        // custo previsto: compras de todos os aceitos numa consulta só (CompraItem.itemPcpId — onde as compras de insumo ficam)
        const compras = aceitos.length ? await prisma.compraItem.findMany({
            where: { estornado: false, itemPcpId: { in: aceitos.map(a => a.id) } },
            select: { itemPcpId: true, id: true, quantidade: true, custoUnitario: true, dataCompra: true, criadoEm: true }
        }) : [];
        const porItem = new Map();
        for (const c of compras) {
            if (!porItem.has(c.itemPcpId)) porItem.set(c.itemPcpId, []);
            porItem.get(c.itemPcpId).push(c);
        }
        const linhas = aceitos.map(a => ({
            id: a.id, nome: a.item.nome, unidade: a.item.unidade,
            antes: parseFloat(a.item.estoqueAtual || 0), contado: a.contado,
            custoAtual: a.item.custoUnitario != null ? Number(a.item.custoUnitario) : null,
            custoPrevisto: inventario.custoPrevistoDe({ contado: a.contado, compras: porItem.get(a.id) || [], semControle: false, casas: 4 })
        }));
        return res.json({ ok: true, ...inventario.montarPrevia(linhas), invalidos });
    } catch (err) {
        console.error('[PCP Estoque] Erro prévia de inventário:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// POST /api/pcp/estoque/inventario — contagem física dos itens do PCP (espelho de /api/estoque/inventario).
// Corpo: { inventarioId, itens: [{ itemPcpId, contado }], observacao, recalcularCusto }.
// Saldo ABSOLUTO (contado vira o saldo); idempotente por inventarioId (reenviar só processa o que faltou); uma transação
// curta POR item; máx. 500 itens; motivo INVENTARIO; autor em criadoPorId. Agente: observação obrigatória (mín. 3).
// `recalcularCusto: true` (opt-in): refaz o custo dos itens ajustados DEPOIS e FORA da transação (falha não desfaz o saldo).
// Resposta: { ok, inventarioId, ajustados, semDiferenca, pulados, falhas, invalidos:[{id,motivo}], custos? }.
router.post('/inventario', async (req, res) => {
    try {
        const inicio = Date.now();
        const permissoes = await getPermsFromDB(req.user.id);
        if (!temPermissaoPcp(permissoes)) return res.status(403).json({ error: 'Sem permissão PCP.' });

        const { inventarioId, itens, observacao } = req.body || {};
        const recalcularCusto = req.body?.recalcularCusto === true || req.body?.recalcularCusto === 'true';
        const erroEnvio = inventario.validarEnvelope({ inventarioId, itens, observacao, agente: req.user?.agente === true });
        if (erroEnvio) return res.status(erroEnvio.status).json({ error: erroEnvio.error });

        const { validos, invalidos } = inventario.normalizarItens(itens, 'itemPcpId');
        const aceitos = await carregarItensInventario(validos, invalidos);

        // Itens deste inventário que já foram ajustados (reenvio após queda de conexão)
        const movsExistentes = await prisma.movimentacaoPcp.findMany({
            where: { motivo: 'INVENTARIO', observacao: { contains: inventarioId } },
            select: { itemPcpId: true, observacao: true }
        });
        // `contains` traz também inventários de id parecido ("inv-1" dentro de "inv-1-camara"): o filtro EXATO (marcador [inv:<id>]) é em JS
        const jaProcessados = new Set(movsExistentes.filter(m => inventario.pertenceAoInventario(m.observacao, inventarioId)).map(m => m.itemPcpId));

        const ajustados = [];
        const falhas = [];
        let semDiferenca = 0;

        // Uma transação CURTA por item: se cair no meio, o reenvio com o mesmo inventarioId continua de onde parou.
        for (const { id, contado, item } of aceitos) {
            if (jaProcessados.has(id)) { invalidos.push({ id, motivo: 'já lançado neste inventário (reenvio)' }); continue; }
            try {
                const r = await prisma.$transaction((tx) => pcpEstoqueService.definirSaldo({
                    itemPcpId: id,
                    contado,
                    observacao: inventario.observacaoInventario(inventarioId, contado, observacao),
                    criadoPorId: req.user?.id
                }, tx), { timeout: 20000, maxWait: 10000 });
                if (r.semDif) semDiferenca++;
                else ajustados.push({ itemPcpId: id, nome: item.nome, unidade: item.unidade, antes: r.antes, depois: r.depois, delta: r.delta });
            } catch (errItem) {
                console.error(`[PCP Estoque] Inventário ${inventarioId} — falha no item ${item.nome}:`, errItem.message);
                falhas.push({ itemPcpId: id, nome: item.nome });
            }
        }

        let custos;
        if (recalcularCusto) {
            const nomes = new Map(ajustados.map(a => [a.itemPcpId, a.nome]));
            const calc = await inventario.recalcularCustos(ajustados.map(a => ({ itemPcpId: a.itemPcpId })), { inicio });
            custos = calc.map(c => ({ ...c, nome: nomes.get(c.id) || null }));
        }

        const pulados = invalidos.length;
        console.log(`[PCP Estoque] Inventário ${inventarioId} por ${req.user?.id}: ${ajustados.length} ajustado(s), ${semDiferenca} sem diferença, ${pulados} pulado(s), ${falhas.length} falha(s)${recalcularCusto ? `, custo recalculado em ${custos.length}` : ''}.`);
        return res.json({ ok: falhas.length === 0, inventarioId, ajustados, semDiferenca, pulados, falhas, invalidos, ...(recalcularCusto ? { custos } : {}) });
    } catch (err) {
        console.error('[PCP Estoque] Erro inventário:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// GET /api/pcp/estoque/historico — histórico de movimentações PCP
router.get('/historico', async (req, res) => {
    try {
        const permissoes = await getPermsFromDB(req.user.id);
        if (!temPermissaoPcp(permissoes)) return res.status(403).json({ error: 'Sem permissão PCP.' });

        const { itemPcpId, tipo, motivo, dataInicio, dataFim, pagina, tamanhoPagina } = req.query;
        const resultado = await pcpEstoqueService.historico({
            itemPcpId,
            tipo,
            motivo,
            dataInicio,
            dataFim,
            pagina: pagina ? parseInt(pagina) : 1,
            tamanhoPagina: tamanhoPagina ? parseInt(tamanhoPagina) : 50
        });
        return res.json(resultado);
    } catch (err) {
        console.error('[PCP Estoque] Erro histórico:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

module.exports = router;
