const prisma = require('../config/database');

const pcpEstoqueService = {

    posicao: async ({ tipo, search, apenasAbaixoMinimo }) => {
        const where = { ativo: true, origem: { not: 'COZINHA' } }; // itens digitados na cozinha (etiqueta) não têm estoque; origem nunca é null (default CADASTRO)
        if (tipo) where.tipo = tipo;
        if (search?.trim()) {
            where.OR = [
                { nome: { contains: search.trim(), mode: 'insensitive' } },
                { codigo: { contains: search.trim(), mode: 'insensitive' } }
            ];
        }

        const itens = await prisma.itemPcp.findMany({
            where,
            select: {
                id: true,
                codigo: true,
                nome: true,
                tipo: true,
                unidade: true,
                estoqueAtual: true,
                estoqueMinimo: true,
                estoqueReservado: true,
                custoUnitario: true
            },
            orderBy: [{ tipo: 'asc' }, { nome: 'asc' }]
        });

        if (apenasAbaixoMinimo === 'true' || apenasAbaixoMinimo === true) {
            return itens.filter(i => parseFloat(i.estoqueAtual) < parseFloat(i.estoqueMinimo) && parseFloat(i.estoqueMinimo) > 0);
        }

        return itens;
    },

    // `estrito` (só o ajuste MANUAL da tela/agente liga): SAIDA maior que o saldo vira ERRO CLARO (400) em vez de
    // gravar a quantidade cheia e parar o saldo em 0 (movimentação dizia 50 saindo, saldo só caía 10).
    // Os chamadores INTERNOS (finalizar OP, estorno de compra) NÃO usam estrito de propósito: eles dependem do
    // clamp em 0 — o consumo real da produção / o estorno de insumo já usado não pode travar a operação.
    ajustar: async ({ itemPcpId, tipo, quantidade, motivo = 'AJUSTE_MANUAL', observacao = null, criadoPorId = null, ordemProducaoId = null, estrito = false }, tx) => {
        const db = tx || prisma;

        const item = await db.itemPcp.findUnique({
            where: { id: itemPcpId },
            select: { id: true, nome: true, unidade: true, estoqueAtual: true }
        });
        if (!item) { const e = new Error('Item PCP não encontrado'); e.status = 404; throw e; }

        const delta = tipo === 'ENTRADA' ? Math.abs(quantidade) : -Math.abs(quantidade);
        const antes = parseFloat(item.estoqueAtual);
        if (estrito && tipo === 'SAIDA' && Math.abs(quantidade) > antes + 0.0005) {
            const e = new Error(`Saída de ${Math.abs(quantidade)} ${item.unidade || ''} maior que o saldo atual de "${item.nome}" (${antes} ${item.unidade || ''}). Nada foi gravado — confira a quantidade ou faça uma entrada/inventário antes.`.replace(/\s+/g, ' '));
            e.status = 400;
            throw e;
        }
        const depois = Math.max(0, Math.round((antes + delta) * 1000) / 1000);

        await db.itemPcp.update({
            where: { id: itemPcpId },
            data: { estoqueAtual: depois }
        });

        const mov = await db.movimentacaoPcp.create({
            data: {
                itemPcpId,
                tipo,
                quantidade: Math.abs(quantidade),
                motivo,
                ordemProducaoId,
                observacao,
                estoqueAntes: antes,
                estoqueDepois: depois,
                criadoPorId
            }
        });

        return { movId: mov.id, estoqueAntes: antes, estoqueDepois: depois };
    },

    // Inventário: grava o saldo ABSOLUTO contado (lê o saldo atual de dentro de `tx`, para a conta ser atômica).
    // Devolve { semDif: true } quando já bate, senão { antes, depois, delta }. Quem chama abre a transação.
    definirSaldo: async ({ itemPcpId, contado, observacao = null, criadoPorId = null }, tx) => {
        const db = tx || prisma;
        const atual = await db.itemPcp.findUnique({ where: { id: itemPcpId }, select: { estoqueAtual: true } });
        if (!atual) { const e = new Error('Item PCP não encontrado'); e.status = 404; throw e; }
        const antes = parseFloat(atual.estoqueAtual || 0);
        const depois = Math.round(contado * 1000) / 1000;
        const delta = Math.round((depois - antes) * 1000) / 1000;
        if (Math.abs(delta) < 0.0005) return { semDif: true, antes, depois };

        await db.itemPcp.update({ where: { id: itemPcpId }, data: { estoqueAtual: depois } });
        await db.movimentacaoPcp.create({
            data: {
                itemPcpId,
                tipo: delta > 0 ? 'ENTRADA' : 'SAIDA',
                quantidade: Math.abs(delta),
                motivo: 'INVENTARIO',
                observacao,
                estoqueAntes: antes,
                estoqueDepois: depois,
                criadoPorId
            }
        });
        return { antes, depois, delta };
    },

    historico: async ({ itemPcpId, tipo, motivo, dataInicio, dataFim, pagina = 1, tamanhoPagina = 50 }) => {
        const where = {};
        if (itemPcpId) where.itemPcpId = itemPcpId;
        if (tipo) where.tipo = tipo;
        if (motivo) where.motivo = motivo;
        if (dataInicio || dataFim) {
            where.createdAt = {};
            if (dataInicio) where.createdAt.gte = new Date(dataInicio + 'T00:00:00.000Z');
            if (dataFim) where.createdAt.lte = new Date(dataFim + 'T23:59:59.999Z');
        }

        const skip = (pagina - 1) * tamanhoPagina;
        const [items, total] = await Promise.all([
            prisma.movimentacaoPcp.findMany({
                where,
                include: {
                    itemPcp: { select: { nome: true, codigo: true, unidade: true, tipo: true } }
                },
                orderBy: { createdAt: 'desc' },
                skip,
                take: tamanhoPagina
            }),
            prisma.movimentacaoPcp.count({ where })
        ]);

        return { items, total, pagina, tamanhoPagina };
    }
};

module.exports = pcpEstoqueService;
