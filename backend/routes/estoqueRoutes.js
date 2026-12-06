const express = require('express');
const router = express.Router();
const estoqueService = require('../services/estoqueService');
const inventario = require('../services/inventarioEstoqueService');
const prisma = require('../config/database');
const { exigeEdicaoProdutos } = require('../middlewares/permissaoProdutos');

// Busca permissões frescas do banco (o JWT pode estar desatualizado)
async function getPermsFromDB(userId) {
    const v = await prisma.vendedor.findUnique({ where: { id: userId }, select: { permissoes: true } });
    return typeof v?.permissoes === 'string' ? JSON.parse(v.permissoes) : (v?.permissoes || {});
}

// Verifica se o usuário tem permissão de estoque para a categoria e tipo de operação
function verificarPermissaoEstoque(permissoes, categoriasProduto, tipo) {
    if (!permissoes) return false;
    if (permissoes.admin) return true;
    const regraEstoque = permissoes.estoque;
    if (!Array.isArray(regraEstoque)) return false;

    return regraEstoque.some(regra => {
        const categoriaOk = !regra.categoria || categoriasProduto.includes(regra.categoria);
        const tipoOk = Array.isArray(regra.pode) && regra.pode.includes(tipo === 'ENTRADA' ? 'adicionar' : 'diminuir');
        return categoriaOk && tipoOk;
    });
}

// POST /api/estoque/ajuste — ajuste manual de estoque
router.post('/ajuste', async (req, res) => {
    try {
        const { produtoId, tipo, quantidade, observacao: observacaoBruta, motivoCodigo } = req.body;
        let observacao = observacaoBruta;
        const vendedorId = req.user?.id;
        const permissoes = await getPermsFromDB(req.user.id);

        if (!produtoId || !tipo || !quantidade) {
            return res.status(400).json({ error: 'produtoId, tipo e quantidade são obrigatórios.' });
        }
        // Tipo errado no corpo (número, objeto, array) não pode chegar ao Prisma: o erro dele
        // vem com o caminho e o trecho do arquivo do servidor dentro da mensagem.
        if (typeof produtoId !== 'string' || !produtoId.trim()) {
            return res.status(400).json({ error: 'produtoId inválido.' });
        }
        if (!['ENTRADA', 'SAIDA'].includes(tipo)) {
            return res.status(400).json({ error: 'tipo deve ser ENTRADA ou SAIDA.' });
        }
        // parseFloat de objeto/array/"abc" vira NaN, e NaN <= 0 é false — passava direto.
        const qtdNum = (typeof quantidade === 'number' || typeof quantidade === 'string')
            ? parseFloat(quantidade)
            : NaN;
        if (!Number.isFinite(qtdNum) || qtdNum <= 0) {
            return res.status(400).json({ error: 'quantidade deve ser maior que zero.' });
        }
        // Observação, quando vier, tem que ser texto — inclusive na ENTRADA, onde é opcional.
        if (observacao !== undefined && observacao !== null && typeof observacao !== 'string') {
            return res.status(400).json({ error: 'A observação deve ser um texto.' });
        }
        // Texto digitado da saída (>= 3 letras) é checado ANTES de compor "<rótulo>: <texto>",
        // senão só o rótulo já bastaria.
        if (tipo === 'SAIDA' && String(observacao || '').trim().length < 3) {
            return res.status(400).json({ error: 'Informe o motivo da saída (mínimo 3 caracteres).' });
        }
        // Motivo estruturado (opcional, lista fechada): grava "<rótulo>: <texto>" na observação.
        if (motivoCodigo !== undefined && motivoCodigo !== null && motivoCodigo !== '') {
            const rotulo = typeof motivoCodigo === 'string' && Object.prototype.hasOwnProperty.call(estoqueService.MOTIVOS_AJUSTE, motivoCodigo)
                ? estoqueService.MOTIVOS_AJUSTE[motivoCodigo] : null;
            if (!rotulo) {
                return res.status(400).json({ error: 'Motivo inválido.' });
            }
            const txt = String(observacao || '').trim();
            observacao = txt ? `${rotulo}: ${txt}` : rotulo;
        }
        // Permissão de estoque primeiro (sem permissão => 403, nunca 400)
        const prodCtl = await prisma.produto.findUnique({
            where: { id: produtoId },
            select: { categoria: true, controlaEstoque: true }
        });
        if (!permissoes.admin) {
            const categorias = prodCtl?.categoria ? [prodCtl.categoria] : [];
            if (!verificarPermissaoEstoque(permissoes, categorias, tipo)) {
                return res.status(403).json({ error: 'Você não tem permissão para realizar este tipo de ajuste nesta categoria.' });
            }
        }

        // Produto que não controla estoque não aceita ajuste manual (nasce e fica em 0)
        if (prodCtl && !(await estoqueService.produtoControlaEstoque(prodCtl))) {
            return res.status(400).json({ error: 'Este produto não controla estoque.' });
        }

        const resultado = await estoqueService.ajustar({
            produtoId,
            vendedorId,
            tipo,
            quantidade: qtdNum,
            motivo: 'AJUSTE_MANUAL',
            observacao
        });

        return res.json(resultado);
    } catch (err) {
        console.error('[Estoque] Erro ajuste manual:', err);
        // Erro do Prisma traz caminho e trecho do arquivo do servidor na mensagem — nunca
        // devolver isso ao cliente. Erro de negócio ("Produto não encontrado") continua saindo.
        const ehErroInterno = typeof err?.name === 'string' && err.name.startsWith('Prisma');
        return res.status(500).json({
            error: ehErroInterno ? 'Não foi possível registrar o ajuste de estoque.' : err.message
        });
    }
});

// Extrai as categorias permitidas pelas regras de estoque do usuário
function categoriasPermitidasEstoque(permissoes) {
    if (!permissoes || permissoes.admin) return null; // null = sem restrição
    const regras = Array.isArray(permissoes.estoque) ? permissoes.estoque : [];
    if (regras.length === 0) return []; // sem regras = não vê nada
    // Se alguma regra tem categoria vazia, significa "todas"
    if (regras.some(r => !r.categoria)) return null;
    return [...new Set(regras.map(r => r.categoria).filter(Boolean))];
}

// Campos de um item da Posição — também usado pela busca por código de barras (mesmo formato)
const POSICAO_SELECT = {
        id: true,
        nome: true,
        codigo: true,
        unidade: true,
        categoria: true,
        estoqueTotal: true,
        estoqueReservado: true,
        estoqueDisponivel: true,
        estoqueMinimo: true,
        quantidadePorCaixa: true,
        categoriaProduto: { select: { id: true, nome: true } }
    };

// GET /api/estoque/posicao — produtos com saldo de estoque para a tela Posição
router.get('/posicao', async (req, res) => {
    try {
        const { search, categorias, categoriasComerciais } = req.query;
        const permissoes = await getPermsFromDB(req.user.id);

        const where = { ativo: true };

        // Restrição por permissão de estoque (não-admin só vê categorias configuradas)
        const catPermitidas = categoriasPermitidasEstoque(permissoes);
        if (catPermitidas !== null) {
            if (catPermitidas.length === 0) return res.json([]);
            where.categoria = { in: catPermitidas };
        }

        if (search?.trim()) {
            where.OR = [
                { nome: { contains: search.trim(), mode: 'insensitive' } },
                { codigo: { contains: search.trim(), mode: 'insensitive' } }
            ];
        }

        if (categorias) {
            const cats = categorias.split(',').map(c => c.trim()).filter(Boolean);
            if (cats.length > 0) {
                // Intersecta com as categorias permitidas
                if (catPermitidas !== null) {
                    const permitidoSet = new Set(catPermitidas);
                    const filtradas = cats.filter(c => permitidoSet.has(c));
                    if (filtradas.length === 0) return res.json([]);
                    where.categoria = { in: filtradas };
                } else {
                    where.categoria = { in: cats };
                }
            }
        }

        if (categoriasComerciais) {
            const cats = categoriasComerciais.split(',').map(c => c.trim()).filter(Boolean);
            if (cats.length > 0) where.categoriaProdutoId = { in: cats };
        }

        const produtos = await prisma.produto.findMany({
            where,
            select: POSICAO_SELECT,
            orderBy: [{ categoria: 'asc' }, { nome: 'asc' }]
        });

        return res.json(produtos);
    } catch (err) {
        console.error('[Estoque] Erro posição:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// ---- Código de barras (leitor USB na tela de Ajuste) ----
// Normaliza: só letras/dígitos, sem espaços/hífens, maiúsculo.
function normalizarCodigoBarras(c) {
    return String(c == null ? '' : c).replace(/[^0-9A-Za-z]/g, '').toUpperCase();
}

// Acha o produto dono do código, SÓ por Produto.ean (fonte única).
async function acharProdutoPorCodigo(norm) {
    // Produto.ean é a fonte ÚNICA do código de barras. Não há fallback pela etiqueta: a coluna da
    // etiqueta pode guardar código velho e devolveria o produto errado.
    const pr = await prisma.$queryRaw`
        SELECT id AS "produtoId" FROM produtos
        WHERE ean IS NOT NULL
          AND UPPER(REGEXP_REPLACE(ean, '[^0-9A-Za-z]', '', 'g')) = ${norm}
        ORDER BY ativo DESC LIMIT 1`;
    if (pr.length) return { produtoId: pr[0].produtoId, origem: 'ean' };
    return null;
}

// GET /api/estoque/codigo-barras/:codigo — produto (formato da /posicao) pelo código bipado
router.get('/codigo-barras/:codigo', async (req, res) => {
    try {
        const norm = normalizarCodigoBarras(req.params.codigo);
        if (norm.length < 3) return res.status(404).json({ erro: 'Código de barras não cadastrado' });
        const achado = await acharProdutoPorCodigo(norm);
        if (!achado) return res.status(404).json({ erro: 'Código de barras não cadastrado' });
        const produto = await prisma.produto.findUnique({ where: { id: achado.produtoId }, select: POSICAO_SELECT });
        if (!produto) return res.status(404).json({ erro: 'Código de barras não cadastrado' });
        const permissoes = await getPermsFromDB(req.user.id);
        const cats = categoriasPermitidasEstoque(permissoes);
        if (cats !== null && !cats.includes(produto.categoria)) {
            return res.status(403).json({ erro: 'Você não tem permissão de estoque para a categoria deste produto.' });
        }
        return res.json({ produto, origem: achado.origem });
    } catch (err) {
        console.error('[Estoque] Erro código de barras:', err.message);
        return res.status(500).json({ erro: 'Não foi possível buscar o código de barras.' });
    }
});

// POST /api/estoque/codigo-barras/vincular { produtoId, codigo } — grava Produto.ean
router.post('/codigo-barras/vincular', async (req, res) => {
    try {
        const { produtoId, codigo } = req.body || {};
        if (typeof produtoId !== 'string' || !produtoId.trim() || codigo == null || typeof codigo !== 'string' && typeof codigo !== 'number') {
            return res.status(400).json({ erro: 'produtoId e codigo são obrigatórios.' });
        }
        const norm = normalizarCodigoBarras(codigo);
        if (norm.length < 3) return res.status(400).json({ erro: 'Código de barras inválido.' });

        const permissoes = await getPermsFromDB(req.user.id);
        const alvo = await prisma.produto.findUnique({ where: { id: produtoId }, select: { id: true, categoria: true, ean: true } });
        if (!alvo) return res.status(404).json({ erro: 'Produto não encontrado.' });
        const categorias = alvo.categoria ? [alvo.categoria] : [];
        if (!verificarPermissaoEstoque(permissoes, categorias, 'ENTRADA') && !verificarPermissaoEstoque(permissoes, categorias, 'SAIDA')) {
            return res.status(403).json({ erro: 'Você não tem permissão de ajuste de estoque nesta categoria.' });
        }

        const dono = await acharProdutoPorCodigo(norm);
        if (dono && dono.produtoId !== produtoId) {
            const outro = await prisma.produto.findUnique({ where: { id: dono.produtoId }, select: { codigo: true, nome: true } });
            return res.status(409).json({ erro: `Este código já pertence ao produto ${outro?.codigo || ''} ${outro?.nome || ''}`.replace(/\s+$/, '') });
        }

        // Produto que já tem EAN: não sobrescreve (o ean também casa itens de nota de entrada)
        const eanAtual = alvo.ean ? normalizarCodigoBarras(alvo.ean) : '';
        if (eanAtual && eanAtual !== norm) {
            return res.status(409).json({ erro: `Este produto já tem o código ${alvo.ean} cadastrado. Para trocar, edite o produto no cadastro.` });
        }

        if (eanAtual !== norm) await prisma.produto.update({ where: { id: produtoId }, data: { ean: norm } });
        const produto = await prisma.produto.findUnique({ where: { id: produtoId }, select: POSICAO_SELECT });
        return res.json({ ok: true, produto });
    } catch (err) {
        console.error('[Estoque] Erro vincular código de barras:', err.message);
        return res.status(500).json({ erro: 'Não foi possível vincular o código de barras.' });
    }
});

// GET /api/estoque/analise-demanda — comparativo de saída líquida entre quinzenas
router.get('/analise-demanda', async (req, res) => {
    try {
        const { search, categorias, categoriasComerciais } = req.query;
        const permissoes = await getPermsFromDB(req.user.id);
        const resultado = await estoqueService.getAnaliseDemanda({ search, categorias, categoriasComerciais, permissoes });
        return res.json(resultado);
    } catch (err) {
        console.error('[Estoque] Erro análise demanda:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// GET /api/estoque/historico — listagem de movimentações
router.get('/historico', async (req, res) => {
    try {
        const { produtoId, nomeProduto, vendedorId, motivo, tipo, dataInicio, dataFim, pagina, tamanhoPagina } = req.query;
        const resultado = await estoqueService.listarMovimentacoes({
            produtoId,
            nomeProduto,
            vendedorId,
            motivo,
            tipo,
            dataInicio,
            dataFim,
            pagina: pagina ? parseInt(pagina) : 1,
            tamanhoPagina: tamanhoPagina ? parseInt(tamanhoPagina) : 50
        });
        return res.json(resultado);
    } catch (err) {
        console.error('[Estoque] Erro listar histórico:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// POST /api/estoque/sync-produto/:produtoId — sincroniza um produto específico com o CA
// Admin OU produtos.edit (mesmo middleware das rotas de escrita de /api/produtos) — antes qualquer logado chamava o CA.
router.post('/sync-produto/:produtoId', exigeEdicaoProdutos, async (req, res) => {
    try {
        const produto = await prisma.produto.findUnique({
            where: { id: req.params.produtoId },
            select: { contaAzulId: true, nome: true, estoqueDisponivel: true }
        });
        if (!produto) return res.status(404).json({ error: 'Produto não encontrado.' });
        if (!produto.contaAzulId) return res.json({ sincCA: false, motivo: 'Produto sem vínculo de sincronização antiga.' });

        const contaAzulService = require('../services/contaAzulService');
        const resultado = await contaAzulService.syncProdutoIndividual(produto.contaAzulId);
        return res.json({ sincCA: true, estoqueDisponivel: resultado.estoqueDisponivel });
    } catch (err) {
        console.error('[Estoque] Erro sync-produto:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// PATCH /api/estoque/produto/:produtoId/minimo — atualiza estoqueMinimo (e estoqueMaximo, opcional)
// Admin OU produtos.edit (mesma regra do PUT /produtos/:id). Só produto que controla estoque.
router.patch('/produto/:produtoId/minimo', async (req, res) => {
    try {
        const permissoes = await getPermsFromDB(req.user.id);
        const { ligado } = require('../middlewares/permissaoProdutos');
        const podeEditar = ligado(permissoes.admin) || ligado(permissoes.produtos?.edit);
        if (!podeEditar) return res.status(403).json({ error: 'Você não tem permissão para alterar o estoque mínimo/máximo.' });

        const { estoqueMinimo, estoqueMaximo } = req.body || {};
        if (estoqueMinimo === undefined && estoqueMaximo === undefined) {
            return res.status(400).json({ error: 'Informe estoqueMinimo e/ou estoqueMaximo.' });
        }
        let lim;
        try { lim = estoqueService.validarLimites({ min: estoqueMinimo, max: estoqueMaximo }); }
        catch (e) { return res.status(e.status || 400).json({ error: e.message }); }
        if (lim.min === null && lim.max === null) {
            return res.status(400).json({ error: 'estoqueMinimo inválido.' });
        }

        const atual = await prisma.produto.findUnique({
            where: { id: req.params.produtoId },
            select: { id: true, categoria: true, controlaEstoque: true, estoqueMinimo: true, estoqueMaximo: true }
        });
        if (!atual) return res.status(404).json({ error: 'Produto não encontrado.' });
        if (!(await estoqueService.produtoControlaEstoque(atual))) {
            return res.status(400).json({ error: 'Este produto não controla estoque: não há estoque mínimo/máximo para definir.' });
        }
        const minFinal = lim.min !== null ? lim.min : Number(atual.estoqueMinimo);
        const maxFinal = lim.max !== null ? lim.max : Number(atual.estoqueMaximo);
        try { estoqueService.validarParMinMax(minFinal, maxFinal); }
        catch (e) { return res.status(400).json({ error: e.message }); }

        const data = {};
        if (lim.min !== null) data.estoqueMinimo = lim.min;
        if (lim.max !== null) data.estoqueMaximo = lim.max;
        const produto = await prisma.produto.update({
            where: { id: req.params.produtoId },
            data,
            select: { id: true, nome: true, estoqueMinimo: true, estoqueMaximo: true, estoqueDisponivel: true, estoqueTotal: true, estoqueReservado: true }
        });
        return res.json(produto);
    } catch (err) {
        console.error('[Estoque] Erro ao atualizar estoqueMinimo:', err.message);
        return res.status(500).json({ error: 'Não foi possível atualizar o estoque mínimo/máximo.' });
    }
});

// POST /api/estoque/produto/:produtoId/recalcular — força recálculo dos 3 estados de estoque
router.post('/produto/:produtoId/recalcular', async (req, res) => {
    try {
        const permissoes = await getPermsFromDB(req.user.id);
        if (!permissoes.admin) return res.status(403).json({ error: 'Apenas administradores podem forçar o recálculo.' });

        const resultado = await estoqueService.recalcularEstoqueProduto(req.params.produtoId);
        if (!resultado) return res.status(400).json({ error: 'Produto não encontrado ou categoria não controla estoque.' });
        return res.json(resultado);
    } catch (err) {
        console.error('[Estoque] Erro ao recalcular:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// POST /api/estoque/inventario/previa — PRÉVIA do inventário (NÃO grava nada): por item { antes, contado, delta },
// alertas (contado > 10x o saldo, zera saldo, saldo negativo...) e o custo que ficaria com a contagem.
// Corpo: { itens: [{ produtoId, contado }] } (até 500). Só enxerga as categorias de estoque que o usuário pode ver.
router.post('/inventario/previa', async (req, res) => {
    try {
        const { itens } = req.body || {};
        if (!Array.isArray(itens) || itens.length === 0) return res.status(400).json({ error: 'Envie ao menos um item contado.' });
        if (itens.length > inventario.LIMITE_ITENS) return res.status(400).json({ error: `Inventário grande demais (máx. ${inventario.LIMITE_ITENS} itens por envio).` });

        const { validos, invalidos } = inventario.normalizarItens(itens, 'produtoId');
        const permissoes = await getPermsFromDB(req.user.id);
        const cats = categoriasPermitidasEstoque(permissoes); // null = vê tudo

        const produtos = await prisma.produto.findMany({
            where: { id: { in: validos.map(v => v.id) } },
            select: { id: true, nome: true, unidade: true, categoria: true, estoqueTotal: true, controlaEstoque: true, custoManual: true }
        });
        const porId = new Map(produtos.map(p => [p.id, p]));

        const aceitos = [];
        for (const v of validos) {
            const p = porId.get(v.id);
            if (!p) { invalidos.push({ id: v.id, motivo: 'produto não encontrado' }); continue; }
            if (cats !== null && !(p.categoria && cats.includes(p.categoria))) {
                invalidos.push({ id: v.id, motivo: `sem permissão de estoque na categoria "${p.categoria || 'sem categoria'}"` });
                continue;
            }
            aceitos.push({ ...v, produto: p });
        }

        // custo previsto: compras de todos os aceitos numa consulta só (sem N+1)
        const compras = aceitos.length ? await prisma.compraItem.findMany({
            where: { estornado: false, produtoId: { in: aceitos.map(a => a.id) } },
            select: { produtoId: true, id: true, quantidade: true, custoUnitario: true, dataCompra: true, criadoEm: true }
        }) : [];
        const comprasPorProduto = new Map();
        for (const c of compras) {
            if (!comprasPorProduto.has(c.produtoId)) comprasPorProduto.set(c.produtoId, []);
            comprasPorProduto.get(c.produtoId).push(c);
        }
        // controle de estoque: produto com true/false decide sozinho; os demais seguem a regra da CATEGORIA, que é
        // resolvida UMA vez por categoria (antes era 1 consulta por item, até 500)
        const controlaPorCategoria = new Map();
        const linhas = [];
        for (const a of aceitos) {
            let controla;
            if (typeof a.produto.controlaEstoque === 'boolean') controla = a.produto.controlaEstoque;
            else {
                const chaveCat = a.produto.categoria || '';
                if (!controlaPorCategoria.has(chaveCat)) controlaPorCategoria.set(chaveCat, await estoqueService.produtoControlaEstoque(a.produto));
                controla = controlaPorCategoria.get(chaveCat);
            }
            linhas.push({
                id: a.id, nome: a.produto.nome, unidade: a.produto.unidade, categoria: a.produto.categoria,
                antes: parseFloat(a.produto.estoqueTotal || 0), contado: a.contado,
                custoAtual: a.produto.custoManual != null ? Number(a.produto.custoManual) : null,
                custoPrevisto: inventario.custoPrevistoDe({ contado: a.contado, compras: comprasPorProduto.get(a.id) || [], semControle: !controla, casas: 2 })
            });
        }
        return res.json({ ok: true, ...inventario.montarPrevia(linhas), invalidos });
    } catch (err) {
        console.error('[Estoque] Erro prévia de inventário:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// POST /api/estoque/inventario — contagem física (inventário) de uma categoria.
// Feita para funcionar com internet instável: o celular conta offline e envia depois.
// Idempotente por inventarioId (gerado no celular): reenviar o mesmo inventário só
// processa os produtos que ainda não foram ajustados — nada é aplicado em dobro.
// `recalcularCusto: true` (opt-in; o padrão NÃO muda o custo): depois de gravar os saldos, refaz o custo dos produtos
// ajustados pela regra "compras recentes que cobrem o estoque" — FORA da transação, falha de custo não desfaz o saldo.
// Resposta: ...ajustados/semDiferenca/pulados/falhas (como sempre) + `invalidos: [{id, motivo}]` (o que foi pulado e por quê)
// + `custos: [{id, nome, antes, depois, motivo}]` quando recalcularCusto.
router.post('/inventario', async (req, res) => {
    try {
        const inicio = Date.now();
        const { inventarioId, itens, observacao } = req.body;
        const recalcularCusto = req.body.recalcularCusto === true || req.body.recalcularCusto === 'true';
        const vendedorId = req.user?.id;

        const erroEnvio = inventario.validarEnvelope({ inventarioId, itens, observacao, agente: req.user?.agente === true });
        if (erroEnvio) return res.status(erroEnvio.status).json({ error: erroEnvio.error });

        const permissoes = await getPermsFromDB(req.user.id);

        const { validos, invalidos } = inventario.normalizarItens(itens, 'produtoId');
        const ids = validos.map(v => v.id);
        const produtos = await prisma.produto.findMany({
            where: { id: { in: ids } },
            select: { id: true, nome: true, categoria: true, unidade: true }
        });
        const porId = new Map(produtos.map(p => [p.id, p]));

        // Inventário mexe nos dois sentidos: exige permissão de adicionar E diminuir na categoria
        if (!permissoes.admin) {
            for (const p of produtos) {
                const cats = p.categoria ? [p.categoria] : [];
                if (!verificarPermissaoEstoque(permissoes, cats, 'ENTRADA') ||
                    !verificarPermissaoEstoque(permissoes, cats, 'SAIDA')) {
                    return res.status(403).json({
                        error: `Inventário exige permissão de adicionar e diminuir estoque na categoria "${p.categoria || 'sem categoria'}".`
                    });
                }
            }
        }

        // Produtos deste inventário que já foram ajustados (reenvio após queda de conexão)
        const movsExistentes = await prisma.movimentacaoEstoque.findMany({
            where: { motivo: 'INVENTARIO', observacao: { contains: inventarioId } },
            select: { produtoId: true, observacao: true }
        });
        // `contains` traz também inventários de id parecido ("inv-1" dentro de "inv-1-camara"): o filtro EXATO é em JS
        // (marcador [inv:<id>] nas movimentações novas; texto antigo "Inventário <id> —" nas antigas)
        const jaProcessados = new Set(movsExistentes.filter(m => inventario.pertenceAoInventario(m.observacao, inventarioId)).map(m => m.produtoId));

        const ajustados = [];
        const falhas = [];
        let semDiferenca = 0;

        // Uma transação CURTA por produto (banco compartilhado é lento — uma transação
        // gigante com todos os itens estouraria o timeout). Se cair no meio, o reenvio
        // com o mesmo inventarioId continua de onde parou.
        for (const { id: produtoId, contado } of validos) {
            const produto = porId.get(produtoId);
            if (!produto) { invalidos.push({ id: produtoId, motivo: 'produto não encontrado' }); continue; }
            if (jaProcessados.has(produtoId)) { invalidos.push({ id: produtoId, motivo: 'já lançado neste inventário (reenvio)' }); continue; }

            try {
                const resultado = await prisma.$transaction(async (tx) => {
                    const atual = await tx.produto.findUnique({
                        where: { id: produtoId },
                        select: { estoqueTotal: true }
                    });
                    const antes = parseFloat(atual?.estoqueTotal || 0);
                    const delta = contado - antes;
                    if (Math.abs(delta) < 0.0005) return { semDif: true };

                    // estoqueDisponivel parte do mesmo valor; o recálculo corrige com as reservas
                    await tx.produto.update({
                        where: { id: produtoId },
                        data: { estoqueTotal: contado, estoqueDisponivel: contado }
                    });
                    await tx.movimentacaoEstoque.create({
                        data: {
                            produtoId,
                            vendedorId,
                            tipo: delta > 0 ? 'ENTRADA' : 'SAIDA',
                            quantidade: Math.abs(delta),
                            motivo: 'INVENTARIO',
                            observacao: inventario.observacaoInventario(inventarioId, contado, observacao),
                            estoqueAntes: antes,
                            estoqueDepois: contado,
                            sincCA: false,
                            erroCA: null
                        }
                    });
                    await estoqueService.recalcularEstoqueProduto(produtoId, tx);
                    return { antes, depois: contado, delta };
                }, { timeout: 20000, maxWait: 10000 });

                if (resultado.semDif) semDiferenca++;
                else ajustados.push({ produtoId, nome: produto.nome, unidade: produto.unidade, ...resultado });
            } catch (errItem) {
                console.error(`[Estoque] Inventário ${inventarioId} — falha no produto ${produto.nome}:`, errItem.message);
                falhas.push({ produtoId, nome: produto.nome });
            }
        }

        // Custo (opt-in): DEPOIS e FORA da transação — um item que falhe aqui só aparece em `custos` com motivo 'erro'.
        let custos;
        if (recalcularCusto) {
            const nomes = new Map(ajustados.map(a => [a.produtoId, a.nome]));
            const calc = await inventario.recalcularCustos(ajustados.map(a => ({ produtoId: a.produtoId })), { inicio });
            custos = calc.map(c => ({ ...c, nome: nomes.get(c.id) || null }));
        }

        const pulados = invalidos.length;
        console.log(`[Estoque] Inventário ${inventarioId} por ${vendedorId}: ${ajustados.length} ajustado(s), ${semDiferenca} sem diferença, ${pulados} pulado(s), ${falhas.length} falha(s)${recalcularCusto ? `, custo recalculado em ${custos.length}` : ''}.`);
        return res.json({ ok: falhas.length === 0, inventarioId, ajustados, semDiferenca, pulados, falhas, invalidos, ...(recalcularCusto ? { custos } : {}) });
    } catch (err) {
        console.error('[Estoque] Erro inventário:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// GET /api/estoque/permissoes — retorna o que o usuário logado pode fazer
router.get('/permissoes', async (req, res) => {
    const permissoes = await getPermsFromDB(req.user.id);
    if (permissoes.admin) {
        return res.json({ admin: true, pode: { adicionar: true, diminuir: true }, categoriasPermitidas: null });
    }
    const regraEstoque = Array.isArray(permissoes.estoque) ? permissoes.estoque : [];
    const catPermitidas = categoriasPermitidasEstoque(permissoes);
    return res.json({ admin: false, regras: regraEstoque, categoriasPermitidas: catPermitidas });
});

module.exports = router;
