const prisma = require('../config/database');
const custoSnapshotService = require('./custoSnapshotService');

// Status de pedido que geram reserva de estoque (excluído e recebido/faturado não reservam)
const STATUS_RESERVA = ['ABERTO', 'ENVIAR', 'SINCRONIZANDO', 'ERRO'];

// Verifica se a categoria de produto (campo livre do CA) controla estoque
async function categoriaControlaEstoque(categoriaNome, db) {
    if (!categoriaNome) return false;
    const cat = await (db || prisma).categoriaEstoque.findUnique({
        where: { nome: categoriaNome },
        select: { controlaEstoque: true }
    });
    return cat?.controlaEstoque === true;
}

// Fase 6: controle POR PRODUTO — produto.controlaEstoque true/false força;
// null (padrão) segue a regra da categoria (comportamento antigo).
// `produto` precisa ter { controlaEstoque, categoria }.
async function produtoControlaEstoque(produto, db) {
    if (!produto) return false;
    if (produto.controlaEstoque === true) return true;
    if (produto.controlaEstoque === false) return false;
    return categoriaControlaEstoque(produto.categoria, db);
}

// Recalcula estoqueReservado e estoqueDisponivel para um produto com base nos pedidos ativos.
// Só atua se a categoria do produto tiver controlaEstoque=true.
// Pode receber uma transaction Prisma (tx) para rodar dentro de uma transação.
async function recalcularEstoqueProduto(produtoId, tx) {
    const db = tx || prisma;

    const produto = await db.produto.findUnique({
        where: { id: produtoId },
        select: { id: true, estoqueTotal: true, categoria: true, controlaEstoque: true }
    });
    if (!produto) return null;

    const controla = await produtoControlaEstoque(produto, db);
    if (!controla) return null;

    // Soma itens de pedidos ativos (todos os pedidos que ainda não saíram do estoque)
    const reservaResult = await db.pedidoItem.aggregate({
        where: {
            produtoId,
            pedido: { statusEnvio: { in: STATUS_RESERVA } }
        },
        _sum: { quantidade: true }
    });

    const reservado = parseFloat(reservaResult._sum.quantidade || 0);
    const total = parseFloat(produto.estoqueTotal || 0);
    const disponivel = total - reservado;

    await db.produto.update({
        where: { id: produtoId },
        data: { estoqueReservado: reservado, estoqueDisponivel: disponivel }
    });

    return { estoqueTotal: total, estoqueReservado: reservado, estoqueDisponivel: disponivel };
}

// Saldo efetivamente baixado de cada produto de um pedido: SAIDAs de faturamento
// menos ENTRADAs de estorno. É a base da idempotência de faturarPedido/cancelarPedido —
// chamar duas vezes não baixa nem credita em dobro (3 rotinas faturavam o mesmo pedido
// e produziam baixa dupla), e um pedido aprovado→revertido→aprovado baixa de novo correto.
const MOTIVOS_BAIXA_PEDIDO = ['FATURAMENTO', 'PEDIDO_ESPECIAL', 'PEDIDO_BONIFICACAO'];
const MOTIVOS_ESTORNO_PEDIDO = ['CANCELAMENTO_CA', 'CANCELAMENTO', 'EXCLUSAO'];
async function saldoBaixadoPorProduto(pedidoId, db) {
    const movs = await (db || prisma).movimentacaoEstoque.findMany({
        where: { pedidoId },
        select: { produtoId: true, tipo: true, quantidade: true, motivo: true }
    });
    const saldo = {};
    for (const mv of movs) {
        const q = parseFloat(mv.quantidade || 0);
        if (mv.tipo === 'SAIDA' && MOTIVOS_BAIXA_PEDIDO.includes(mv.motivo)) {
            saldo[mv.produtoId] = (saldo[mv.produtoId] || 0) + q;
        } else if (mv.tipo === 'ENTRADA' && MOTIVOS_ESTORNO_PEDIDO.includes(mv.motivo)) {
            saldo[mv.produtoId] = (saldo[mv.produtoId] || 0) - q;
        }
    }
    return saldo;
}

// Agrega itens POR produtoId (soma todas as linhas do mesmo produto no pedido inteiro — ex.:
// mesmo produto em linha normal + linha de promoção) e compara com o estoque disponível.
// NÃO faz consulta ao banco: recebe `mapaProdutos` já carregado (Map produtoId -> { nome,
// unidade, disponivel, controla }), para quem for chamar em lote (várias dezenas de pedidos,
// como a listagem da fila de Congelados) poder montar esse mapa com uma única query e evitar N+1.
// `reservaPropria` (opcional) soma de volta ao disponível a quantidade já reservada pelo próprio
// pedido em edição. Retorna [] quando tudo ok, ou [{ produtoId, nome, unidade, pedida, disponivel }]
// por produto estourado — é a mesma regra usada tanto na aprovação quanto na listagem/alerta prévio.
function detectarEstoqueInsuficiente(itens, mapaProdutos, reservaPropria) {
    const porProduto = new Map();
    for (const item of itens || []) {
        if (!item.produtoId) continue;
        const q = parseFloat(item.quantidade || 0);
        if (q > 0) porProduto.set(item.produtoId, (porProduto.get(item.produtoId) || 0) + q);
    }

    const violacoes = [];
    for (const [produtoId, pedida] of porProduto) {
        const info = mapaProdutos && mapaProdutos.get(produtoId);
        if (!info || !info.controla) continue;
        const disponivel = info.disponivel + ((reservaPropria && reservaPropria.get(produtoId)) || 0);
        if (pedida > disponivel) {
            violacoes.push({ produtoId, nome: info.nome, unidade: info.unidade || 'un', pedida, disponivel: Math.max(0, disponivel) });
        }
    }
    return violacoes;
}

// Valida os itens de um pedido contra o estoque disponível (permissão Bloqueio_Venda_Sem_Estoque).
// Na edição, a quantidade já reservada pelo próprio pedido volta ao disponível antes de comparar —
// senão salvar o pedido sem mudar nada seria bloqueado. Produtos que não controlam estoque passam direto.
// Retorna [] quando tudo ok, ou [{ produtoId, nome, unidade, pedida, disponivel }] por produto estourado.
async function validarVendaSemEstoque(itens, pedidoIdEdicao) {
    const produtoIds = new Set();
    for (const item of itens || []) {
        if (!item.produtoId) continue;
        if (parseFloat(item.quantidade || 0) > 0) produtoIds.add(item.produtoId);
    }
    if (produtoIds.size === 0) return [];

    const produtos = await prisma.produto.findMany({
        where: { id: { in: [...produtoIds] } },
        select: { id: true, nome: true, unidade: true, estoqueDisponivel: true, categoria: true, controlaEstoque: true }
    });

    const mapaProdutos = new Map();
    for (const p of produtos) {
        const controla = await produtoControlaEstoque(p);
        mapaProdutos.set(p.id, { nome: p.nome, unidade: p.unidade, disponivel: parseFloat(p.estoqueDisponivel || 0), controla });
    }

    const reservaPropria = new Map();
    if (pedidoIdEdicao) {
        const itensAtuais = await prisma.pedidoItem.findMany({
            where: { pedidoId: pedidoIdEdicao, pedido: { statusEnvio: { in: STATUS_RESERVA } } },
            select: { produtoId: true, quantidade: true }
        });
        for (const it of itensAtuais) {
            reservaPropria.set(it.produtoId, (reservaPropria.get(it.produtoId) || 0) + parseFloat(it.quantidade || 0));
        }
    }

    return detectarEstoqueInsuficiente(itens, mapaProdutos, reservaPropria);
}

// Converte "1,5" / 1.5 / "" em número. Vazio/null/undefined => null (não informado).
// Qualquer coisa que não seja número de verdade => NaN (quem chama recusa com 400).
function numeroDecimal(v) {
    if (v === undefined || v === null) return null;
    if (typeof v === 'number') return v;
    if (typeof v !== 'string') return NaN;
    const t = v.trim().replace(',', '.');
    if (t === '') return null;
    return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
}

// Valida estoque mínimo/máximo. Devolve { min, max } normalizados (null = não veio)
// ou lança Error com .status = 400 e mensagem clara.
// Regras: finitos, >= 0, <= 999999999.999, máximo 3 casas; se max > 0 então max >= min.
function validarLimites({ min, max } = {}) {
    const falha = (msg) => { const e = new Error(msg); e.status = 400; throw e; };
    const out = { min: null, max: null };
    for (const [chave, bruto, rotulo] of [['min', min, 'mínimo'], ['max', max, 'máximo']]) {
        const n = numeroDecimal(bruto);
        if (n === null) continue;
        if (!Number.isFinite(n)) falha(`Estoque ${rotulo} inválido: informe um número.`);
        if (n < 0) falha(`Estoque ${rotulo} inválido: não pode ser negativo.`);
        if (n > 999999999.999) falha(`Estoque ${rotulo} inválido: valor muito grande.`);
        if (Math.round(n * 1000) / 1000 !== n) falha(`Estoque ${rotulo} inválido: use no máximo 3 casas decimais.`);
        out[chave] = n;
    }
    return out;
}

// Confere min x max já com os valores FINAIS (os que vão ficar gravados).
function validarParMinMax(min, max) {
    if (Number(max) > 0 && Number(max) < Number(min)) {
        const e = new Error('O estoque máximo não pode ser menor que o estoque mínimo.');
        e.status = 400;
        throw e;
    }
}

// Lista fechada de motivos do ajuste manual (rótulos gravados na observação).
const MOTIVOS_AJUSTE = {
    PERDA_QUEBRA: 'Perda/quebra',
    AMOSTRA: 'Amostra',
    USO_INTERNO: 'Uso interno',
    CORRECAO_CONTAGEM: 'Correção de contagem',
    COMPRA_AVULSA: 'Compra avulsa',
    CONSUMO_PRODUCAO: 'Consumo na produção',
    OUTRO: 'Outro'
};

const estoqueService = {

    recalcularEstoqueProduto,
    produtoControlaEstoque,
    saldoBaixadoPorProduto,
    validarLimites,
    validarParMinMax,
    numeroDecimal,
    MOTIVOS_AJUSTE,
    validarVendaSemEstoque,
    detectarEstoqueInsuficiente,

    // Ajuste manual de estoque: afeta somente estoqueTotal, depois recalcula disponivel/reservado.
    // tipo: 'ENTRADA' | 'SAIDA'
    // motivo: 'AJUSTE_MANUAL' (padrão para ajustes via painel)
    ajustar: async ({ produtoId, vendedorId = null, pedidoId = null, tipo, quantidade, motivo = 'AJUSTE_MANUAL', observacao = null }) => {
        const produto = await prisma.produto.findUnique({
            where: { id: produtoId },
            select: { id: true, estoqueTotal: true, estoqueReservado: true, estoqueDisponivel: true, categoria: true }
        });
        if (!produto) throw new Error('Produto não encontrado');

        const delta = tipo === 'ENTRADA' ? Math.abs(quantidade) : -Math.abs(quantidade);
        const totalAntes = parseFloat(produto.estoqueTotal || 0);
        // Saída pode deixar o estoque NEGATIVO (igual ao faturamento de pedido): venda
        // autorizada sem saldo precisa aparecer como débito, e a produção/entrada
        // seguinte compensa o negativo. Não travar em zero.
        const totalDepois = totalAntes + delta;

        const result = await prisma.$transaction(async (tx) => {
            // Atualiza estoqueTotal; estoqueDisponivel parte do mesmo valor e será corrigido
            // pelo recalculo se a categoria controlar estoque (com reservas de pedidos).
            await tx.produto.update({
                where: { id: produtoId },
                data: { estoqueTotal: totalDepois, estoqueDisponivel: totalDepois }
            });

            const mov = await tx.movimentacaoEstoque.create({
                data: {
                    produtoId,
                    vendedorId,
                    pedidoId,
                    tipo,
                    quantidade: Math.abs(quantidade),
                    motivo,
                    observacao,
                    estoqueAntes: totalAntes,
                    estoqueDepois: totalDepois,
                    sincCA: false,
                    erroCA: null
                }
            });

            // Se a categoria controla estoque, recalcula reservado/disponivel
            const recalc = await recalcularEstoqueProduto(produtoId, tx);
            return { movId: mov.id, recalc };
        }, { timeout: 20000, maxWait: 10000 });

        const reservado = result.recalc?.estoqueReservado ?? parseFloat(produto.estoqueReservado || 0);
        const disponivel = result.recalc?.estoqueDisponivel ?? totalDepois;

        return {
            estoqueAntes: totalAntes,
            estoqueDepois: totalDepois,
            estoqueTotal: result.recalc?.estoqueTotal ?? totalDepois,
            estoqueReservado: reservado,
            estoqueDisponivel: disponivel
        };
    },

    // Chamado quando um pedido é faturado/recebido: deduz os itens do estoqueTotal e recalcula.
    // Para pedidos já reservados, o reservado cai automaticamente ao recalcular (pois o statusEnvio
    // sai de STATUS_RESERVA), e o estoqueTotal também é reduzido, resultando em saldo correto.
    faturarPedido: async (pedidoId, vendedorId = null) => {
        const pedido = await prisma.pedido.findUnique({
            where: { id: pedidoId },
            include: {
                itens: {
                    include: {
                        produto: { select: { id: true, nome: true, estoqueTotal: true, categoria: true, controlaEstoque: true } }
                    }
                }
            }
        });
        if (!pedido) throw new Error('Pedido não encontrado');
        // Pedido cancelado não sai do estoque, venha a chamada de onde vier (o cancelamento já estornou).
        if (pedido.cancelado) return [];

        const motivo = pedido.bonificacao ? 'PEDIDO_BONIFICACAO' : (pedido.especial ? 'PEDIDO_ESPECIAL' : 'FATURAMENTO');
        const produtosAfetados = new Set();
        const resultados = [];

        await prisma.$transaction(async (tx) => {
            // Idempotência: o que este pedido já baixou (menos estornos) não baixa de novo.
            const saldoBaixado = await saldoBaixadoPorProduto(pedidoId, tx);

            for (const item of pedido.itens) {
                if (!item.produto) continue;

                const controla = await produtoControlaEstoque(item.produto, tx);
                if (!controla) continue;

                const qtd = parseFloat(item.quantidade || 0);
                const jaBaixado = saldoBaixado[item.produtoId] || 0;
                const qtdBaixar = qtd - jaBaixado;
                if (qtdBaixar <= 0) continue; // já baixado por outra rotina — não duplicar
                saldoBaixado[item.produtoId] = jaBaixado + qtdBaixar;

                // estoqueTotal lido dentro da transação (o include de fora pode estar defasado)
                const prodAtual = await tx.produto.findUnique({
                    where: { id: item.produtoId },
                    select: { estoqueTotal: true }
                });
                const totalAntes = parseFloat(prodAtual?.estoqueTotal || 0);
                const totalDepois = totalAntes - qtdBaixar;

                await tx.produto.update({
                    where: { id: item.produtoId },
                    data: { estoqueTotal: totalDepois }
                });

                await tx.movimentacaoEstoque.create({
                    data: {
                        produtoId: item.produtoId,
                        vendedorId,
                        pedidoId,
                        tipo: 'SAIDA',
                        quantidade: qtdBaixar,
                        motivo,
                        observacao: `Faturamento pedido #${pedido.numero || pedidoId}`,
                        estoqueAntes: totalAntes,
                        estoqueDepois: totalDepois,
                        sincCA: false,
                        erroCA: null
                    }
                });

                produtosAfetados.add(item.produtoId);
                resultados.push({ produtoId: item.produtoId, nome: item.produto.nome, totalAntes, totalDepois });
            }

            for (const pid of produtosAfetados) {
                await recalcularEstoqueProduto(pid, tx);
            }
        }, { timeout: 20000, maxWait: 10000 });

        // Indicadores de Gestão: congela o custo do dia nos itens. FORA da transação, nunca lança
        // e nunca bloqueia o faturamento (idempotente: não sobrescreve snapshot existente).
        try { await custoSnapshotService.gravarSnapshotPedido(pedidoId); }
        catch (snapErr) { console.error('[CustoSnapshot] (faturarPedido) falha ignorada:', snapErr.message); }

        return resultados;
    },

    // Credita estoque de volta quando um pedido faturado é cancelado/excluído no CA
    // ou quando uma aprovação de especial/bonificação é revertida (opts.motivo).
    // Idempotente por saldo: credita somente o que o pedido efetivamente baixou e ainda
    // não foi estornado — chamar de novo credita 0, e pedido cancelado antes de faturar
    // não gera crédito fantasma.
    cancelarPedido: async (pedidoId, opts = {}) => {
        const motivo = opts.motivo || 'CANCELAMENTO_CA';

        const pedido = await prisma.pedido.findUnique({
            where: { id: pedidoId },
            include: {
                itens: { include: { produto: { select: { id: true, nome: true, estoqueTotal: true, categoria: true, controlaEstoque: true } } } }
            }
        });
        if (!pedido) return [];

        const produtosAfetados = new Set();
        const resultados = [];

        await prisma.$transaction(async (tx) => {
            const saldoBaixado = await saldoBaixadoPorProduto(pedidoId, tx);

            for (const item of pedido.itens) {
                if (!item.produto) continue;
                const controla = await produtoControlaEstoque(item.produto, tx);
                if (!controla) continue;

                const qtd = parseFloat(item.quantidade || 0);
                const creditar = Math.min(qtd, saldoBaixado[item.produtoId] || 0);
                if (creditar <= 0) continue; // nada baixado (ou já estornado) — não credita
                saldoBaixado[item.produtoId] -= creditar;

                const prodAtual = await tx.produto.findUnique({
                    where: { id: item.produtoId },
                    select: { estoqueTotal: true }
                });
                const totalAntes = parseFloat(prodAtual?.estoqueTotal || 0);
                const totalDepois = totalAntes + creditar;

                await tx.produto.update({
                    where: { id: item.produtoId },
                    data: { estoqueTotal: totalDepois }
                });

                await tx.movimentacaoEstoque.create({
                    data: {
                        produtoId: item.produtoId,
                        pedidoId,
                        tipo: 'ENTRADA',
                        quantidade: creditar,
                        motivo,
                        observacao: opts.observacao || `Estorno por cancelamento pedido #${pedido.numero || pedidoId}`,
                        estoqueAntes: totalAntes,
                        estoqueDepois: totalDepois,
                        sincCA: false,
                        erroCA: null
                    }
                });

                produtosAfetados.add(item.produtoId);
                resultados.push({ produtoId: item.produtoId, nome: item.produto.nome, totalAntes, totalDepois });
            }

            for (const pid of produtosAfetados) {
                await recalcularEstoqueProduto(pid, tx);
            }
        }, { timeout: 20000, maxWait: 10000 });

        // Pedido saiu da receita / aprovação revertida: solta o custo congelado (o próximo
        // faturarPedido regrava com o custo do dia). Fora da transação, nunca lança.
        try { await custoSnapshotService.limparSnapshotPedido(pedidoId); }
        catch (snapErr) { console.error('[CustoSnapshot] (cancelarPedido) falha ignorada:', snapErr.message); }

        return resultados;
    },

    // Credita itens devolvidos de volta ao estoque (ENTRADA com motivo DEVOLUCAO).
    // itens: [{ produtoId, quantidade }]
    creditarDevolucao: async (pedidoId, itens, vendedorId = null) => {
        const produtosAfetados = new Set();
        const resultados = [];

        await prisma.$transaction(async (tx) => {
            for (const item of itens) {
                const produto = await tx.produto.findUnique({
                    where: { id: item.produtoId },
                    select: { id: true, nome: true, estoqueTotal: true, categoria: true, controlaEstoque: true }
                });
                if (!produto) continue;

                const controla = await produtoControlaEstoque(produto, tx);
                if (!controla) continue;

                const qtd = parseFloat(item.quantidade || 0);
                const totalAntes = parseFloat(produto.estoqueTotal || 0);
                const totalDepois = totalAntes + qtd;

                await tx.produto.update({
                    where: { id: item.produtoId },
                    data: { estoqueTotal: totalDepois }
                });

                await tx.movimentacaoEstoque.create({
                    data: {
                        produtoId: item.produtoId,
                        vendedorId,
                        pedidoId,
                        tipo: 'ENTRADA',
                        quantidade: qtd,
                        motivo: 'DEVOLUCAO',
                        observacao: `Devolução de itens do pedido ${pedidoId}`,
                        estoqueAntes: totalAntes,
                        estoqueDepois: totalDepois,
                        sincCA: false,
                        erroCA: null
                    }
                });

                produtosAfetados.add(item.produtoId);
                resultados.push({ produtoId: item.produtoId, nome: produto.nome, totalAntes, totalDepois });
            }

            for (const pid of produtosAfetados) {
                await recalcularEstoqueProduto(pid, tx);
            }
        }, { timeout: 20000, maxWait: 10000 });

        return resultados;
    },

    // Debita itens quando uma devolução é revertida (SAIDA com motivo REVERSAO_DEVOLUCAO).
    // itens: [{ produtoId, quantidade }]
    debitarReversaoDevolucao: async (pedidoId, itens, vendedorId = null) => {
        const produtosAfetados = new Set();
        const resultados = [];

        await prisma.$transaction(async (tx) => {
            for (const item of itens) {
                const produto = await tx.produto.findUnique({
                    where: { id: item.produtoId },
                    select: { id: true, nome: true, estoqueTotal: true, categoria: true, controlaEstoque: true }
                });
                if (!produto) continue;

                const controla = await produtoControlaEstoque(produto, tx);
                if (!controla) continue;

                const qtd = parseFloat(item.quantidade || 0);
                const totalAntes = parseFloat(produto.estoqueTotal || 0);
                const totalDepois = totalAntes - qtd;

                await tx.produto.update({
                    where: { id: item.produtoId },
                    data: { estoqueTotal: totalDepois }
                });

                await tx.movimentacaoEstoque.create({
                    data: {
                        produtoId: item.produtoId,
                        vendedorId,
                        pedidoId,
                        tipo: 'SAIDA',
                        quantidade: qtd,
                        motivo: 'REVERSAO_DEVOLUCAO',
                        observacao: `Reversão de devolução do pedido ${pedidoId}`,
                        estoqueAntes: totalAntes,
                        estoqueDepois: totalDepois,
                        sincCA: false,
                        erroCA: null
                    }
                });

                produtosAfetados.add(item.produtoId);
                resultados.push({ produtoId: item.produtoId, nome: produto.nome, totalAntes, totalDepois });
            }

            for (const pid of produtosAfetados) {
                await recalcularEstoqueProduto(pid, tx);
            }
        }, { timeout: 20000, maxWait: 10000 });

        return resultados;
    },

    // Recalcula reserva para todos os produtos de um pedido.
    // Usar em: criar pedido, editar itens, cancelar, excluir.
    recalcularPedido: async (pedidoId) => {
        const pedido = await prisma.pedido.findUnique({
            where: { id: pedidoId },
            select: { itens: { select: { produtoId: true } } }
        });
        if (!pedido) return;

        const produtosUnicos = [...new Set(pedido.itens.map(i => i.produtoId))];
        for (const produtoId of produtosUnicos) {
            await recalcularEstoqueProduto(produtoId);
        }
    },

    // Análise de demanda: compara saída líquida (descontando devoluções) dos últimos 15 dias
    // com a mesma quinzena do mês anterior. Calcula mínimo sugerido para 7d e 15d.
    getAnaliseDemanda: async ({ search, categorias, categoriasComerciais, permissoes }) => {
        function subtractOneMonth(date) {
            const d = new Date(date);
            const day = d.getDate();
            d.setDate(1);
            d.setMonth(d.getMonth() - 1);
            const daysInMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
            d.setDate(Math.min(day, daysInMonth));
            return d;
        }

        const hoje = new Date();
        const inicioAtual = new Date(hoje);
        inicioAtual.setDate(inicioAtual.getDate() - 15);

        const fimAnterior = subtractOneMonth(hoje);
        const inicioAnterior = subtractOneMonth(inicioAtual);

        const periodoAtualDe = new Date(inicioAtual); periodoAtualDe.setHours(0, 0, 0, 0);
        const periodoAtualAte = new Date(hoje); periodoAtualAte.setHours(23, 59, 59, 999);
        const periodoAnteriorDe = new Date(inicioAnterior); periodoAnteriorDe.setHours(0, 0, 0, 0);
        const periodoAnteriorAte = new Date(fimAnterior); periodoAnteriorAte.setHours(23, 59, 59, 999);

        function fmt(d) { return d.toISOString().split('T')[0]; }

        function getCategoriasPermitidas() {
            if (!permissoes || permissoes.admin) return null;
            const regras = Array.isArray(permissoes.estoque) ? permissoes.estoque : [];
            if (regras.length === 0) return [];
            if (regras.some(r => !r.categoria)) return null;
            return [...new Set(regras.map(r => r.categoria).filter(Boolean))];
        }

        const catPermitidas = getCategoriasPermitidas();
        const whereProduto = { ativo: true };

        const periodoInfo = {
            periodoAtual: { de: fmt(periodoAtualDe), ate: fmt(hoje) },
            periodoAnterior: { de: fmt(periodoAnteriorDe), ate: fmt(fimAnterior) }
        };

        if (catPermitidas !== null) {
            if (catPermitidas.length === 0) return { ...periodoInfo, produtos: [] };
            whereProduto.categoria = { in: catPermitidas };
        }

        if (search?.trim()) {
            whereProduto.OR = [
                { nome: { contains: search.trim(), mode: 'insensitive' } },
                { codigo: { contains: search.trim(), mode: 'insensitive' } }
            ];
        }

        if (categorias) {
            const cats = categorias.split(',').map(c => c.trim()).filter(Boolean);
            if (cats.length > 0) {
                if (catPermitidas !== null) {
                    const filtradas = cats.filter(c => new Set(catPermitidas).has(c));
                    if (filtradas.length === 0) return { ...periodoInfo, produtos: [] };
                    whereProduto.categoria = { in: filtradas };
                } else {
                    whereProduto.categoria = { in: cats };
                }
            }
        }

        if (categoriasComerciais) {
            const cats = categoriasComerciais.split(',').map(c => c.trim()).filter(Boolean);
            if (cats.length > 0) whereProduto.categoriaProdutoId = { in: cats };
        }

        const produtos = await prisma.produto.findMany({
            where: whereProduto,
            select: {
                id: true, nome: true, codigo: true, unidade: true, categoria: true,
                estoqueDisponivel: true, estoqueMinimo: true,
                categoriaProduto: { select: { id: true, nome: true } }
            },
            orderBy: [{ categoria: 'asc' }, { nome: 'asc' }]
        });

        if (produtos.length === 0) return { ...periodoInfo, produtos: [] };

        const produtoIds = produtos.map(p => p.id);
        const MOTIVOS_SAIDA = ['FATURAMENTO', 'PEDIDO_ESPECIAL', 'PEDIDO_BONIFICACAO'];

        // 4 queries em paralelo: saídas e devoluções de cada período
        const [movsAtual, movsAnterior, devsAtual, devsAnterior] = await Promise.all([
            prisma.movimentacaoEstoque.groupBy({
                by: ['produtoId'],
                where: { produtoId: { in: produtoIds }, tipo: 'SAIDA', motivo: { in: MOTIVOS_SAIDA }, createdAt: { gte: periodoAtualDe, lte: periodoAtualAte } },
                _sum: { quantidade: true }
            }),
            prisma.movimentacaoEstoque.groupBy({
                by: ['produtoId'],
                where: { produtoId: { in: produtoIds }, tipo: 'SAIDA', motivo: { in: MOTIVOS_SAIDA }, createdAt: { gte: periodoAnteriorDe, lte: periodoAnteriorAte } },
                _sum: { quantidade: true }
            }),
            prisma.movimentacaoEstoque.groupBy({
                by: ['produtoId'],
                where: { produtoId: { in: produtoIds }, tipo: 'ENTRADA', motivo: 'DEVOLUCAO', createdAt: { gte: periodoAtualDe, lte: periodoAtualAte } },
                _sum: { quantidade: true }
            }),
            prisma.movimentacaoEstoque.groupBy({
                by: ['produtoId'],
                where: { produtoId: { in: produtoIds }, tipo: 'ENTRADA', motivo: 'DEVOLUCAO', createdAt: { gte: periodoAnteriorDe, lte: periodoAnteriorAte } },
                _sum: { quantidade: true }
            })
        ]);

        const toMap = (arr) => Object.fromEntries(arr.map(m => [m.produtoId, parseFloat(m._sum.quantidade || 0)]));
        const mapSaidaAtual = toMap(movsAtual);
        const mapSaidaAnterior = toMap(movsAnterior);
        const mapDevAtual = toMap(devsAtual);
        const mapDevAnterior = toMap(devsAnterior);

        const resultado = produtos.map(p => {
            const saidaAtual = Math.max(0, (mapSaidaAtual[p.id] || 0) - (mapDevAtual[p.id] || 0));
            const saidaAnterior = Math.max(0, (mapSaidaAnterior[p.id] || 0) - (mapDevAnterior[p.id] || 0));

            const mediaDiaria = saidaAtual / 15;
            const minimoSugerido7d = Math.ceil(mediaDiaria * 7);
            const minimoSugerido15d = Math.ceil(saidaAtual);

            let variacaoPercent = null;
            let tendencia = 'SEM_MOVIMENTO';

            if (saidaAtual === 0 && saidaAnterior === 0) {
                tendencia = 'SEM_MOVIMENTO';
            } else if (saidaAnterior === 0 && saidaAtual > 0) {
                tendencia = 'NOVA_DEMANDA';
            } else {
                variacaoPercent = Math.round(((saidaAtual - saidaAnterior) / saidaAnterior) * 100);
                if (variacaoPercent > 10) tendencia = 'ALTA';
                else if (variacaoPercent < -10) tendencia = 'QUEDA';
                else tendencia = 'ESTAVEL';
            }

            return {
                id: p.id, nome: p.nome, codigo: p.codigo, unidade: p.unidade,
                categoria: p.categoria, categoriaProduto: p.categoriaProduto,
                estoqueDisponivel: parseFloat(p.estoqueDisponivel || 0),
                estoqueMinimo: parseFloat(p.estoqueMinimo || 0),
                saidaAtual, saidaAnterior, variacaoPercent,
                mediaDiariaAtual: parseFloat(mediaDiaria.toFixed(2)),
                minimoSugerido7d, minimoSugerido15d, tendencia
            };
        });

        const ordemTendencia = { ALTA: 0, NOVA_DEMANDA: 1, ESTAVEL: 2, QUEDA: 3, SEM_MOVIMENTO: 4 };
        resultado.sort((a, b) => {
            const diff = (ordemTendencia[a.tendencia] ?? 5) - (ordemTendencia[b.tendencia] ?? 5);
            if (diff !== 0) return diff;
            return (b.variacaoPercent ?? 0) - (a.variacaoPercent ?? 0);
        });

        return { ...periodoInfo, produtos: resultado };
    },

    // Listagem de movimentações com filtros e paginação
    listarMovimentacoes: async ({ produtoId, nomeProduto, vendedorId, motivo, tipo, dataInicio, dataFim, pagina = 1, tamanhoPagina = 50 }) => {
        const where = {};
        if (produtoId) where.produtoId = produtoId;
        if (nomeProduto) where.produto = { nome: { contains: nomeProduto, mode: 'insensitive' } };
        if (vendedorId) where.vendedorId = vendedorId;
        if (motivo) where.motivo = motivo;
        if (tipo) where.tipo = tipo;
        if (dataInicio || dataFim) {
            where.createdAt = {};
            if (dataInicio) where.createdAt.gte = new Date(dataInicio + 'T00:00:00.000Z');
            if (dataFim) where.createdAt.lte = new Date(dataFim + 'T23:59:59.999Z');
        }

        const skip = (pagina - 1) * tamanhoPagina;
        const [items, total, agg] = await Promise.all([
            prisma.movimentacaoEstoque.findMany({
                where,
                include: {
                    produto: { select: { nome: true, codigo: true, ean: true } },
                    vendedor: { select: { nome: true } }
                },
                orderBy: { createdAt: 'desc' },
                skip,
                take: tamanhoPagina
            }),
            prisma.movimentacaoEstoque.count({ where }),
            // Totais do filtro inteiro (todas as páginas): nº de lançamentos e soma das quantidades
            prisma.movimentacaoEstoque.groupBy({
                by: ['tipo'],
                where,
                _sum: { quantidade: true },
                _count: { _all: true }
            })
        ]);

        const totais = {
            entradas: { lancamentos: 0, caixas: 0 },
            saidas: { lancamentos: 0, caixas: 0 }
        };
        for (const g of agg) {
            const alvo = g.tipo === 'ENTRADA' ? totais.entradas : totais.saidas;
            alvo.lancamentos = g._count._all;
            alvo.caixas = parseFloat(g._sum.quantidade || 0);
        }

        return { items, total, totais, pagina, tamanhoPagina };
    }
};

module.exports = estoqueService;
