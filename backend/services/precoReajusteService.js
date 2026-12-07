// Preço proporcional no reajuste de tabela (12/2026). A regra NASCE DESLIGADA.
//
// Regra do dono: "Use o % de desconto que o cliente tinha no preço atual: tabela 10 pagava 9,
// tabela virou 11, paga 9,90." e "Se a tabela baixar o preço do cliente não baixa, a não ser
// que veio no último pedido ajustado pelo vendedor."
//
//   precoPartida = ultimoPreco × max(1, tabelaHoje / tabelaRef), arredondado a centavos
//
// tabelaRef = maior entre (a) a tabela na data da compra MAIS ANTIGA da sequência com o mesmo
// valor pago e (b) a tabela nas compras da sequência feitas DEPOIS que a regra foi ligada.
// Aumento antigo que o sistema nunca repassou (repetia o preço sozinho) é aplicado; já depois
// de ligada, repetir o valor antigo é decisão do vendedor e vale.
//
// Exceção quando a tabela BAIXOU (tabelaHoje < tabelaRef): se a compra mais recente com valor > 0,
// de qualquer tipo, foi mais barata que o preço calculado, o preço desce até ela — mas nunca abaixo
// da tabela nova (e quem já pagava menos que a tabela nova continua no preço dele).
//
// É só o PREÇO DE PARTIDA: o piso de desconto e o acréscimo da condição continuam sendo
// aplicados por quem consome (congeladosService.precoVendedor e a tela Novo Pedido).
//
// Atenção: congeladosService requer este arquivo — o require dele aqui é preguiçoso
// (dentro de `simular`) para não criar ciclo.

const prisma = require('../config/database');

const CHAVE_CONFIG = 'preco_reajuste_proporcional';
const ACAO_LOG_PRECO = 'ALTERAR_PRECO_VENDA';
const ACAO_LOG_REGRA = 'PRECO_REAJUSTE_REGRA';

// Campos do item de pedido que decidem se a compra é referência e em que data ela vale.
const SELECT_COMPRA = { produtoId: true, pedidoId: true, valor: true, emPromocao: true, descricao: true };
const SELECT_PEDIDO = {
    createdAt: true, clienteId: true, bonificacao: true, cancelado: true, canalOrigem: true,
    congeladosPedido: { select: { createdAt: true } },
    kitFestaPedido: { select: { id: true } },
};

const centavos = (v) => Math.round(Number(v) * 100);
const chavePar = (a, b) => `${a}|${b}`;

// ───────── Funções puras (sem banco) ─────────

// Lê o texto do AuditLog gravado por produtoController:
//   `Preço de venda de "NOME" alterado de R$ 1.234,56 para R$ 1.300,00 por Fulano.`
// O NOME pode conter aspas e "R$": o `[\s\S]*` guloso casa sempre a ÚLTIMA ocorrência do trecho.
function lerLogPreco(detalhes) {
    const m = /^[\s\S]*" alterado de R\$\s*([\d.]+,\d{2}) para R\$\s*([\d.]+,\d{2}) por /.exec(String(detalhes || ''));
    if (!m) return null;
    const numero = (t) => Number(t.replace(/\./g, '').replace(',', '.'));
    return { de: numero(m[1]), para: numero(m[2]) };
}

// Preço de tabela vigente numa data. `logs` = [{ de, para, createdAt }] do produto, em ordem
// crescente: o `de` da primeira mudança DEPOIS da data; sem mudança depois, é o preço de hoje.
function tabelaEm(logs, tabelaHoje, data) {
    const quando = new Date(data).getTime();
    const log = (logs || []).find(l => new Date(l.createdAt).getTime() > quando);
    return log ? log.de : Number(tabelaHoje);
}

function calcularPrecoReajustado({ ultimoPreco, tabelaRef, tabelaHoje }) {
    const ultimo = Number(ultimoPreco);
    const ref = Number(tabelaRef);
    const hoje = Number(tabelaHoje);
    if (!(ref > 0) || !(hoje > ref)) return ultimo; // tabela igual ou menor: o preço do cliente não muda
    return Math.round((centavos(ultimo) * centavos(hoje)) / centavos(ref)) / 100;
}

// `comprasDesc` = [{ valor, data }] da mais recente para a mais antiga, já só com as compras que
// contam. Olha a sequência CONTÍNUA com o mesmo valor pago. `ligadoEm` vazio = agora.
function referenciaDoHistorico(comprasDesc, logsAsc, tabelaHoje, ligadoEm) {
    if (!comprasDesc?.length) return null;
    const ultimoPreco = Number(comprasDesc[0].valor);
    const fim = comprasDesc.findIndex(c => centavos(c.valor) !== centavos(ultimoPreco));
    const sequencia = fim === -1 ? comprasDesc : comprasDesc.slice(0, fim);
    const tempo = (c) => new Date(c.data).getTime();
    const maisAntiga = sequencia.reduce((a, b) => (tempo(b) < tempo(a) ? b : a));
    const tabelaAntiga = tabelaEm(logsAsc, tabelaHoje, maisAntiga.data);
    const marco = ligadoEm ? new Date(ligadoEm).getTime() : Date.now();

    let tabelaRef = tabelaAntiga;
    let jaComprouDepoisDoAumento = false;
    for (const c of sequencia) {
        const tabela = tabelaEm(logsAsc, tabelaHoje, c.data);
        if (tabela > tabelaAntiga) jaComprouDepoisDoAumento = true;
        if (tempo(c) >= marco) tabelaRef = Math.max(tabelaRef, tabela);
    }
    return { ultimoPreco, tabelaRef, jaComprouDepoisDoAumento };
}

// Kit Festa sai a preço fixo (mesma definição da tela Novo Pedido: canal ou item carimbado). O
// carimbo se perde quando o pedido é editado, por isso também vale o vínculo com o pedido do kit.
function compraKitFesta(item) {
    return item.descricao === 'KIT_FESTA_PRECO_FIXO' || item.pedido.canalOrigem === 'KIT_FESTA' || !!item.pedido.kitFestaPedido;
}

// 'normal' | 'promocao' | 'bonificacao' | 'cancelado' | 'kit_festa'
function tipoDaCompra(item, promosSite) {
    if (item.pedido.cancelado) return 'cancelado';
    if (item.pedido.bonificacao) return 'bonificacao';
    if (compraKitFesta(item)) return 'kit_festa';
    if (item.emPromocao || promosSite.has(chavePar(item.pedidoId, item.produtoId))) return 'promocao';
    return 'normal';
}

// Compra que vale como referência: venda de verdade (nem bonificação, nem pedido cancelado, nem
// Kit Festa), preço > 0 e fora de promoção (do vendedor ou do site/Ana).
function compraConta(item, promosSite) {
    return Number(item.valor) > 0 && tipoDaCompra(item, promosSite) === 'normal';
}

// Pedido do site/Ana: o preço foi calculado quando o cliente pediu, não na aprovação.
const dataDaCompra = (item) => item.pedido.congeladosPedido?.createdAt || item.pedido.createdAt;

// Primeiro item de cada produto (a lista vem do pedido mais recente para o mais antigo).
function ultimaPorProduto(itens) {
    const mapa = new Map();
    for (const it of itens) if (!mapa.has(it.produtoId)) mapa.set(it.produtoId, it);
    return mapa;
}

// `itens` de um cliente (TODOS os tipos), em ordem do pedido mais recente
// → Map produtoId → referência + preço.
function referenciasPorProduto(itens, tabela, promosSite, ligadoEm) {
    const compras = new Map();
    for (const it of itens) {
        if (!compraConta(it, promosSite)) continue;
        if (!compras.has(it.produtoId)) compras.set(it.produtoId, []);
        compras.get(it.produtoId).push({ valor: Number(it.valor), data: dataDaCompra(it) });
    }
    const recentes = ultimaPorProduto(itens.filter((it) => Number(it.valor) > 0));
    const refs = new Map();
    for (const [produtoId, lista] of compras) {
        const produto = tabela.get(produtoId);
        if (!produto) continue;
        const ref = referenciaDoHistorico(lista, produto.logs, produto.tabelaHoje, ligadoEm);
        let preco = calcularPrecoReajustado({ ...ref, tabelaHoje: produto.tabelaHoje });
        // Tabela baixou e a compra mais recente foi mais barata: desce, no máximo até a tabela nova.
        const recente = Number(recentes.get(produtoId).valor);
        if (centavos(produto.tabelaHoje) < centavos(ref.tabelaRef) && recente < preco) {
            preco = Math.max(recente, Math.min(produto.tabelaHoje, preco));
        }
        refs.set(produtoId, { ...ref, preco });
    }
    return refs;
}

// ───────── Com banco ─────────

// { ativo, ligadoEm } — `ligadoEm` é a data da PRIMEIRA vez em que a regra foi ligada.
async function lerConfig() {
    const row = await prisma.appConfig.findUnique({ where: { key: CHAVE_CONFIG } });
    return row?.value || {};
}

async function ativo() {
    try {
        return (await lerConfig()).ativo === true;
    } catch (e) {
        console.error('[PrecoReajuste] Falha ao ler a configuração (regra tratada como desligada):', e.message);
        return false;
    }
}

async function definirAtivo(valor) {
    const ligar = valor === true;
    const atual = await lerConfig();
    const ligadoEm = atual.ligadoEm || (ligar ? new Date().toISOString() : null);
    const value = { ativo: ligar, ...(ligadoEm ? { ligadoEm } : {}) };
    await prisma.appConfig.upsert({ where: { key: CHAVE_CONFIG }, update: { value }, create: { key: CHAVE_CONFIG, value } });
    try {
        await prisma.auditLog.create({
            data: {
                acao: ACAO_LOG_REGRA,
                entidade: 'AppConfig',
                entidadeId: CHAVE_CONFIG,
                detalhes: `Preço proporcional no reajuste: regra ${ligar ? 'ligada' : 'desligada'}.`,
                usuarioId: '-',
                usuarioNome: 'admin-exec',
            },
        });
    } catch (logErr) {
        console.error('[PrecoReajuste] Falha ao registrar auditoria (alteração já efetivada):', logErr.message);
    }
    return ligar;
}

// Map produtoId → { nome, tabelaHoje, logs }. Sem `produtoIds`: todos os que têm mudança registrada.
async function carregarTabela(produtoIds) {
    const registros = await prisma.auditLog.findMany({
        where: { acao: ACAO_LOG_PRECO, entidade: 'Produto', ...(produtoIds ? { entidadeId: { in: produtoIds } } : {}) },
        select: { entidadeId: true, detalhes: true, createdAt: true },
        orderBy: { createdAt: 'asc' },
    });
    const logs = new Map();
    for (const r of registros) {
        const lido = lerLogPreco(r.detalhes);
        if (!lido) {
            console.warn(`[PrecoReajuste] Registro de preço ilegível (produto ${r.entidadeId}) — ignorado.`);
            continue;
        }
        if (!logs.has(r.entidadeId)) logs.set(r.entidadeId, []);
        logs.get(r.entidadeId).push({ ...lido, createdAt: r.createdAt });
    }
    const ids = produtoIds || [...logs.keys()];
    const produtos = ids.length
        ? await prisma.produto.findMany({ where: { id: { in: ids } }, select: { id: true, nome: true, valorVenda: true } })
        : [];
    return new Map(produtos.map(p => [p.id, { nome: p.nome, tabelaHoje: Number(p.valorVenda), logs: logs.get(p.id) || [] }]));
}

// Compras de promoção feitas pelo site/Ana: nesses pedidos PedidoItem.emPromocao fica false,
// a marca está no item do pedido do site. Devolve Set de "pedidoId|produtoId". Só leitura.
async function promocoesDoSite(pedidoIds) {
    const itens = await prisma.congeladosPedidoItem.findMany({
        where: { promocaoId: { not: null }, congeladosPedido: { pedidoId: pedidoIds ? { in: pedidoIds } : { not: null } } },
        select: { congeladosPedido: { select: { pedidoId: true } }, congeladosProduto: { select: { produtoId: true } } },
    });
    return new Set(itens
        .filter(i => i.congeladosProduto)
        .map(i => chavePar(i.congeladosPedido.pedidoId, i.congeladosProduto.produtoId)));
}

// Set de produtoId de UM pedido que foram comprados em promoção pelo site/Ana.
async function produtosEmPromocaoDoSite(pedidoId) {
    return new Set([...await promocoesDoSite([pedidoId])].map(par => par.split('|')[1]));
}

// { produtoId: preço de partida } do cliente. Produto sem compra que conte fica de fora.
async function precosDePartida(clienteUuid, produtoIds) {
    const ids = [...new Set((produtoIds || []).filter(Boolean))];
    if (!clienteUuid || !ids.length) return {};
    const itens = await prisma.pedidoItem.findMany({
        where: { produtoId: { in: ids }, pedido: { clienteId: clienteUuid, statusEnvio: { not: 'EXCLUIDO' } } },
        select: { ...SELECT_COMPRA, pedido: { select: SELECT_PEDIDO } },
        orderBy: { pedido: { createdAt: 'desc' } }, // "último" = pedido FEITO por último
    });
    if (!itens.length) return {};
    const [tabela, promos, config] = await Promise.all([
        carregarTabela(ids),
        promocoesDoSite([...new Set(itens.map(i => i.pedidoId))]),
        lerConfig(),
    ]);
    const mapa = {};
    for (const [produtoId, ref] of referenciasPorProduto(itens, tabela, promos, config.ligadoEm)) mapa[produtoId] = ref.preco;
    return mapa;
}

// SOMENTE LEITURA — funciona com a regra desligada. Compara, por cliente e produto, o preço de
// hoje (último preço pago) com o preço pela regra do reajuste.
async function simular({ meses = 6 } = {}) {
    const { precoVendedor, contextoPreco } = require('./congeladosService'); // preguiçoso: evita ciclo

    const tabela = await carregarTabela();
    const idsComLog = [...tabela.keys()].filter(id => tabela.get(id).logs.length);

    const mudancasDeTabela = idsComLog
        .flatMap(id => tabela.get(id).logs.map(l => ({ produtoId: id, produto: tabela.get(id).nome, de: l.de, para: l.para, em: l.createdAt })))
        .sort((a, b) => new Date(a.em) - new Date(b.em));

    const desde = new Date();
    desde.setMonth(desde.getMonth() - meses);
    const recentes = idsComLog.length
        ? await prisma.pedidoItem.findMany({
            where: { produtoId: { in: idsComLog }, pedido: { statusEnvio: { not: 'EXCLUIDO' }, createdAt: { gte: desde } } },
            select: { produtoId: true, pedido: { select: { clienteId: true } } },
        })
        : [];
    const comprados = new Map(); // clienteUuid → Set(produtoId) comprados no período
    for (const r of recentes) {
        if (!comprados.has(r.pedido.clienteId)) comprados.set(r.pedido.clienteId, new Set());
        comprados.get(r.pedido.clienteId).add(r.produtoId);
    }

    const linhas = [];
    const clienteIds = [...comprados.keys()];
    if (clienteIds.length) {
        const [historico, clientes, promos, config] = await Promise.all([
            prisma.pedidoItem.findMany({
                where: { produtoId: { in: idsComLog }, pedido: { clienteId: { in: clienteIds }, statusEnvio: { not: 'EXCLUIDO' } } },
                select: { ...SELECT_COMPRA, pedido: { select: SELECT_PEDIDO } },
                orderBy: { pedido: { createdAt: 'desc' } },
            }),
            prisma.cliente.findMany({
                where: { UUID: { in: clienteIds } },
                select: {
                    UUID: true, Nome: true, NomeFantasia: true, Condicao_de_pagamento: true, idVendedor: true,
                    categoriaCliente: { select: { semLimiteDesconto: true } },
                    vendedor: { select: { nome: true } },
                },
            }),
            promocoesDoSite(),
            lerConfig(), // sem ligadoEm (nunca ligada), a referência considera "agora"
        ]);
        const porCliente = new Map();
        for (const it of historico) {
            if (!porCliente.has(it.pedido.clienteId)) porCliente.set(it.pedido.clienteId, []);
            porCliente.get(it.pedido.clienteId).push(it);
        }

        // contextoPreco só depende destes três dados do cliente — evita repetir consultas.
        const contextos = new Map();
        for (const cliente of clientes) {
            const chaveCtx = JSON.stringify([cliente.Condicao_de_pagamento, !!cliente.categoriaCliente?.semLimiteDesconto, cliente.idVendedor]);
            if (!contextos.has(chaveCtx)) contextos.set(chaveCtx, await contextoPreco(cliente));
            const ctx = contextos.get(chaveCtx);

            const itens = porCliente.get(cliente.UUID) || [];
            const ultimas = ultimaPorProduto(itens); // como hoje: o item mais recente, sem filtro
            const refs = referenciasPorProduto(itens, tabela, promos, config.ligadoEm);

            for (const produtoId of comprados.get(cliente.UUID)) {
                const produto = tabela.get(produtoId);
                if (!produto) continue;
                const ref = refs.get(produtoId);
                const preco = (ultimoPreco) => precoVendedor({ base: produto.tabelaHoje, acrescimoPct: ctx.acrescimoPct, ultimoPreco, maxDescontoPct: ctx.maxDescontoPct });
                const ultima = ultimas.get(produtoId);
                const precoHoje = preco(ultima && Number(ultima.valor));
                const precoNovo = preco(ref?.preco);
                if (centavos(precoHoje) === centavos(precoNovo)) continue;
                linhas.push({
                    clienteUuid: cliente.UUID,
                    cliente: cliente.NomeFantasia || cliente.Nome,
                    vendedor: cliente.vendedor?.nome || null,
                    produto: produto.nome,
                    tabelaRef: ref?.tabelaRef ?? null,
                    tabelaHoje: produto.tabelaHoje,
                    ultimoPreco: ref?.ultimoPreco ?? null,
                    precoHoje,
                    precoNovo,
                    diferenca: (centavos(precoNovo) - centavos(precoHoje)) / 100,
                    jaComprouDepoisDoAumento: ref?.jaComprouDepoisDoAumento ?? false,
                    ultimaCompra: ultima ? { valor: Number(ultima.valor), data: dataDaCompra(ultima), tipo: tipoDaCompra(ultima, promos) } : null,
                });
            }
        }
        linhas.sort((a, b) => String(a.cliente).localeCompare(String(b.cliente)) || String(a.produto).localeCompare(String(b.produto)));
    }

    // Produtos com preço próprio no site: lá a base é precoCongelados, não o valorVenda.
    const proprios = await prisma.congeladosProduto.findMany({
        where: { ativo: true, precoCongelados: { not: null } },
        select: { precoCongelados: true, produto: { select: { nome: true, valorVenda: true } } },
    });

    return {
        ativo: await ativo(),
        mudancasDeTabela,
        linhas,
        totais: {
            clientes: new Set(linhas.map(l => l.clienteUuid)).size,
            produtos: new Set(linhas.map(l => l.produto)).size,
            linhas: linhas.length,
        },
        produtosComPrecoProprioNoSite: proprios.map(p => ({
            produto: p.produto.nome,
            precoCongelados: Number(p.precoCongelados),
            valorVenda: Number(p.produto.valorVenda),
        })),
    };
}

module.exports = {
    lerLogPreco,
    tabelaEm,
    calcularPrecoReajustado,
    referenciaDoHistorico,
    ativo,
    definirAtivo,
    precosDePartida,
    produtosEmPromocaoDoSite,
    simular,
};
