const prisma = require('../config/database');
const { mapaFormaContaEfetiva } = require('./parcelaEfetivaService');
const promocaoService = require('./promocaoService');
const clienteInsightService = require('./clienteInsightService');
const { calcularItensComFlex, calcularDiferencaFlex, gerarParcelasData } = require('./pedidoCalculos');
const estoqueService = require('./estoqueService');
const { calcularFlexDinamico, obterRegrasCategoria } = require('./flexService');
const { camposFaltandoParaNota } = require('../utils/cadastroFiscal');
const { ordenarItensPorNome } = require('../utils/ordenarItens');
const { resumoKitFesta } = require('../utils/enderecoEntrega');
const pedidoReenvioService = require('./pedidoReenvioService');
const precoReajusteService = require('./precoReajusteService');

// ── Horário de entrega (11/2026) ─────────────────────────────────────────────
// Opcional, "HH:MM". null/""/undefined → sem horário (null). Formato inválido → erro 400.
const REGEX_HORA_ENTREGA = /^([01]\d|2[0-3]):[0-5]\d$/;
function normalizarHoraEntrega(v) {
    if (v === undefined || v === null) return null;
    const t = String(v).trim();
    if (t === '') return null;
    if (!REGEX_HORA_ENTREGA.test(t)) {
        const e = new Error('Horário de entrega inválido. Use o formato HH:MM (ex.: 14:00).');
        e.statusHttp = 400;
        throw e;
    }
    return t;
}

// ── Bonificação COM NOTA (09/2026) ───────────────────────────────────────────
// Prefixo da ref da NF-e do pedido no ambiente ATUAL ('nf-p-' | 'nf-h-'). Mesma ref
// da venda (`focusNfeEmissaoService`) — a de devolução é 'nfd-…' e não colide.
function prefixoRefNota() {
    const amb = require('./focusNfeService').ambiente();
    return `nf-${amb === 'producao' ? 'p' : 'h'}-`;
}

/**
 * Valida se o cliente pode RECEBER nota (CNPJ/CPF + endereço completo).
 * Lança Error com a mensagem em português que a tela mostra ao usuário.
 * Mesma regra da emissão (`utils/cadastroFiscal.js`) — o erro aparece na hora da
 * escolha, não dias depois com a nota travada no Financeiro.
 */
async function exigirClienteAptoParaNota(clienteId, tx = prisma) {
    const cli = await tx.cliente.findUnique({
        where: { UUID: clienteId },
        select: {
            Nome: true, Documento: true, End_Logradouro: true, End_Numero: true,
            End_Bairro: true, End_Cidade: true, End_Estado: true, End_CEP: true,
        },
    });
    if (!cli) throw new Error('Cliente não encontrado.');
    const faltando = camposFaltandoParaNota(cli);
    if (faltando.length) {
        throw new Error(`Cliente "${cli.Nome}" não pode receber nota: falta ${faltando.join(', ')}.`);
    }
}


// Condição Prisma dos chips "com nota" / "sem nota" / "nota pendente" da aba Bonificações.
// `pendente` = marcada COM NOTA e ainda SEM NF-e viva (AUTORIZADO/PROCESSANDO) no
// ambiente atual — é a lista que não pode ficar crescendo esquecida. Nota em ERRO
// continua contando como pendente (é justamente a que precisa de alguém).
function condicaoNotaBonificacao(valor) {
    const notaViva = {
        ref: { startsWith: prefixoRefNota() },
        status: { in: ['AUTORIZADO', 'PROCESSANDO'] },
    };
    if (valor === 'com') return { nfBonificacao: true };
    if (valor === 'sem') return { nfBonificacao: false };
    if (valor === 'pendente') return { nfBonificacao: true, notasFiscaisApp: { none: notaViva } };
    return null;
}

/**
 * Anexa `notaApp` a cada linha da listagem (só ADIÇÃO de campo).
 * `notaApp` = a NF-e DESTE pedido no ambiente atual (ref 'nf-p-…'/'nf-h-…'), ou null.
 * A nota de DEVOLUÇÃO também mora em `notasFiscaisApp` (ref 'nfd-…') — por isso o
 * casamento é pela ref, nunca "a primeira da lista".
 */
function situacaoFiscalDoPedido(p) {
    const { situacaoFiscalResumida } = require('./pedidoHistoricoService'); // require preguiçoso (evita ciclo de import)
    const r = situacaoFiscalResumida(p);
    return { situacao: r.situacao, numero: r.numero, mensagem: r.mensagem, motivoNeutro: r.motivoNeutro, alertas: r.alertas };
}

function anexarNotaApp(items) {
    if (!Array.isArray(items) || !items.length) return items;
    const prefixo = prefixoRefNota();
    for (const p of items) {
        const n = (p.notasFiscaisApp || []).find(x => x.ref === `${prefixo}${p.id}`) || null;
        p.notaApp = n ? { id: n.id, status: n.status, numero: n.numero, chave: n.chave } : null;
        // Decisão fiscal do SERVIDOR (mesma do histórico): a tela nunca recalcula. Só ADIÇÃO de campo; falha segue sem.
        try { p.situacaoFiscal = situacaoFiscalDoPedido(p); } catch (e) { console.error('[Pedido] situacaoFiscal na lista:', e.message); p.situacaoFiscal = null; }
        if (Array.isArray(p.itens)) p.itens = ordenarItensPorNome(p.itens); // itens em ordem alfabética (só leitura)
    }
    return items;
}

/**
 * Troca `kitFestaPedido` (cru) por { numero, modo, enderecoEntrega, divergeCadastro } ou null.
 * Só ADIÇÃO de campo na listagem paginada; precisa de cliente.End_Logradouro/End_Numero no select.
 */
function anexarKitFesta(items) {
    if (!Array.isArray(items)) return items;
    for (const p of items) {
        p.kitFestaPedido = resumoKitFesta(p.kitFestaPedido, p.cliente);
    }
    return items;
}

const pedidoService = {
    // Resumo de pendências: conta pedidos por tipo e status (leve, só COUNT)
    resumoPendencias: async (filtros = {}) => {
        const { vendedorId, dataVendaDe, dataVendaAte } = filtros;

        // Pendentes = tudo que NÃO está faturado. Atenção: nesta versão do Prisma
        // `not` NÃO inclui null, e pedidos ENVIAR/ABERTO têm situacaoCA null — sem o
        // OR explícito, os avisos de "Enviar"/"Erro" ficavam zerados (bug antigo).
        const where = {
            cancelado: false, // pedido cancelado não é pendência
            OR: [
                { situacaoCA: null },
                { situacaoCA: { not: 'FATURADO' } },
            ],
        };
        if (vendedorId) where.vendedorId = vendedorId;
        if (dataVendaDe || dataVendaAte) {
            where.dataVenda = {};
            if (dataVendaDe) where.dataVenda.gte = new Date(dataVendaDe + 'T00:00:00.000Z');
            if (dataVendaAte) where.dataVenda.lte = new Date(dataVendaAte + 'T23:59:59.999Z');
        }

        const rows = await prisma.pedido.groupBy({
            by: ['especial', 'bonificacao', 'statusEnvio', 'situacaoCA'],
            where,
            _count: { id: true },
        });

        // Agrupa em estrutura útil para o frontend
        const resultado = { pedidos: {}, especiais: {}, bonificacao: {} };
        for (const r of rows) {
            const tipo = r.bonificacao ? 'bonificacao' : r.especial ? 'especiais' : 'pedidos';
            // Para APROVADO/EM_ABERTO usamos situacaoCA como chave, senão statusEnvio
            const status = ['APROVADO', 'EM_ABERTO'].includes(r.situacaoCA) ? r.situacaoCA : r.statusEnvio;
            resultado[tipo][status] = (resultado[tipo][status] || 0) + r._count.id;
        }
        return resultado;
    },

    // Monta o WHERE de listagem (tab, datas, embarque, busca...) SEM o filtro rápido
    // de status — reaproveitado tanto pela listagem paginada quanto pela contagem dos chips.
    // `cidadeEntrega` (só com o Local de entrega ligado): a busca TAMBÉM acha pela cidade onde a entrega vai ser feita.
    // Só ADICIONA cláusulas ao OR — nenhum pedido que a busca achava antes deixa de ser achado.
    _montarWhereListagem: (filtros, { cidadeEntrega = false } = {}) => {
        const { statusEnvio, vendedorId, clienteId, especial, bonificacao, dataVendaDe, dataVendaAte, createdAtDe, createdAtAte, vencimentoDe, vencimentoAte, embarqueNumero, motorista, busca } = filtros;

        const where = {};
        if (statusEnvio) where.statusEnvio = statusEnvio;
        if (vendedorId) where.vendedorId = vendedorId;
        if (clienteId) where.clienteId = clienteId;

        if (vencimentoDe || vencimentoAte) {
            where.primeiroVencimento = {};
            if (vencimentoDe) where.primeiroVencimento.gte = new Date(vencimentoDe + 'T00:00:00.000Z');
            if (vencimentoAte) where.primeiroVencimento.lte = new Date(vencimentoAte + 'T23:59:59.999Z');
        }

        if (embarqueNumero) {
            const num = parseInt(embarqueNumero);
            if (!isNaN(num)) where.embarque = { ...(where.embarque || {}), numero: num };
        }

        if (motorista) {
            where.embarque = {
                ...(where.embarque || {}),
                responsavel: { nome: { contains: motorista, mode: 'insensitive' } }
            };
        }

        if (bonificacao !== undefined && bonificacao !== '') {
            where.bonificacao = (bonificacao === 'true' || bonificacao === true);
        }

        if (especial !== undefined && especial !== '') {
            where.especial = (especial === 'true' || especial === true);
        }

        // Filtro por Data de Entrega (dataVenda)
        if (dataVendaDe || dataVendaAte) {
            where.dataVenda = {};
            if (dataVendaDe) where.dataVenda.gte = new Date(dataVendaDe + 'T00:00:00.000Z');
            if (dataVendaAte) where.dataVenda.lte = new Date(dataVendaAte + 'T23:59:59.999Z');
        }

        // Filtro por Data de Criação (createdAt)
        if (createdAtDe || createdAtAte) {
            where.createdAt = {};
            if (createdAtDe) where.createdAt.gte = new Date(createdAtDe + 'T00:00:00.000Z');
            if (createdAtAte) where.createdAt.lte = new Date(createdAtAte + 'T23:59:59.999Z');
        }

        // Busca Genérica
        if (busca && busca.trim() !== '') {
            const termo = busca.trim();
            const numBusca = parseInt(termo);

            where.OR = [
                { cliente: { Nome: { contains: termo, mode: 'insensitive' } } },
                { cliente: { NomeFantasia: { contains: termo, mode: 'insensitive' } } },
                { cliente: { Documento: { contains: termo, mode: 'insensitive' } } },
                { cliente: { End_Cidade: { contains: termo, mode: 'insensitive' } } },
                { cliente: { End_Bairro: { contains: termo, mode: 'insensitive' } } },
                { vendedor: { nome: { contains: termo, mode: 'insensitive' } } },
                !isNaN(numBusca) ? { numero: numBusca } : null,
                // Suporte para busca por prefixo ZZ#, BN# e #
                termo.toLowerCase().startsWith('zz#') && !isNaN(parseInt(termo.substring(3)))
                    ? { numero: parseInt(termo.substring(3)), especial: true } : null,
                termo.toLowerCase().startsWith('bn#') && !isNaN(parseInt(termo.substring(3)))
                    ? { numero: parseInt(termo.substring(3)), bonificacao: true } : null,
                termo.startsWith('#') && !isNaN(parseInt(termo.substring(1)))
                    ? { numero: parseInt(termo.substring(1)), especial: false, bonificacao: false } : null,
            ].filter(Boolean);
            if (cidadeEntrega) {
                const cidadeLike = { contains: termo, mode: 'insensitive' };
                where.OR.push(
                    // escolha própria do pedido (outro endereço) ou foto da loja já entregue
                    { localEntrega: { is: { modo: { in: ['AVULSO', 'LOJA'] }, cidade: cidadeLike } } },
                    // outra loja como referência viva (a cidade mora na loja do cliente)
                    { localEntrega: { is: { modo: 'LOJA' } }, cliente: { localEntrega: { is: { ativo: true, cidade: cidadeLike } } } },
                );
            }
        }

        return where;
    },

    // Contagem dos chips de status (TODOS/ABERTO/ENVIAR/... /FATURADO) para a aba/filtro
    // atual. groupBy leve (só COUNT, sem include) — espelha a lógica client-side antiga.
    contarPorStatus: async (whereBase) => {
        const rows = await prisma.pedido.groupBy({
            by: ['statusEnvio', 'situacaoCA'],
            where: whereBase,
            _count: { id: true },
        });
        const c = { TODOS: 0, ABERTO: 0, ENVIAR: 0, SINCRONIZANDO: 0, APROVADO: 0, ERRO: 0, FATURADO: 0, CONVERTIDO: 0 };
        for (const r of rows) {
            const n = r._count.id;
            c.TODOS += n;
            if (r.situacaoCA === 'FATURADO') c.FATURADO += n;
            else if (r.situacaoCA === 'APROVADO') c.APROVADO += n;
            else if (c[r.statusEnvio] !== undefined) c[r.statusEnvio] += n;
        }
        // Especiais convertidos (chip próprio — count leve, não entra no groupBy acima)
        try {
            c.CONVERTIDO = await prisma.pedido.count({
                where: { ...whereBase, avisosConversao: { some: {} } }
            });
        } catch (e) {
            console.error('Falha ao contar convertidos (chip segue zerado):', e.message);
        }
        return c;
    },

    // Chips "Com nota" / "Sem nota" / "Nota pendente" da aba Bonificações (3 COUNTs leves).
    // O WHERE base já traz `bonificacao: true` — sem ele os números não querem dizer nada,
    // por isso o chamador só pede dentro da aba.
    contarNotaBonificacao: async (whereBase) => {
        const semChipNota = { ...whereBase };
        const [com, sem, pendente] = await Promise.all([
            prisma.pedido.count({ where: { ...semChipNota, AND: [...(semChipNota.AND || []), condicaoNotaBonificacao('com')] } }),
            prisma.pedido.count({ where: { ...semChipNota, AND: [...(semChipNota.AND || []), condicaoNotaBonificacao('sem')] } }),
            prisma.pedido.count({ where: { ...semChipNota, AND: [...(semChipNota.AND || []), condicaoNotaBonificacao('pendente')] } }),
        ]);
        return { com, sem, pendente };
    },

    // 1. Listagem de pedidos com filtros. DOIS modos, pelo parâmetro de paginação:
    //   - SEM pagina/tamanhoPagina → retorna ARRAY com todos os itens (modo legado; usado
    //     por Rota, HistoricoModal, DetalheCliente e outras telas que esperam array).
    //   - COM pagina/tamanhoPagina → retorna { items, total, pagina, tamanhoPagina, contagens }
    //     (tela de Pedidos): total p/ "Carregar mais"; contagens dos chips só na 1ª página.
    listar: async (filtros) => {
        const { statusRapido, pagina, tamanhoPagina } = filtros;

        // Busca por cidade da ENTREGA só com o recurso ligado E só no modo PAGINADO (tela de Pedidos); o modo legado
        // (sem paginação) fica idêntico ao de hoje. Desligado: where idêntico ao de sempre. Falha de leitura = desligado.
        const paginado = !(pagina === undefined && tamanhoPagina === undefined);
        let cidadeEntrega = false;
        if (paginado && filtros.busca && String(filtros.busca).trim() !== '') {
            try {
                const les = require('./localEntregaService');
                cidadeEntrega = require('../utils/enderecoEntrega').configLigada(await les.lerConfigInterna());
            } catch (e) { console.error('[Pedido] config do local de entrega na busca:', e.message); }
        }
        const whereBase = pedidoService._montarWhereListagem(filtros, { cidadeEntrega });

        // Aplica o filtro rápido de status por cima do WHERE base (sem mutar o base)
        const where = { ...whereBase };

        // Chip de nota da aba Bonificações (com / sem / pendente) — 09/2026.
        // Fica FORA do `whereBase` de propósito: se entrasse lá, a contagem dos próprios
        // chips sairia filtrada por si mesma ("Sem nota" mostraria 0 com "Com nota" ativo).
        if (whereBase.bonificacao === true && filtros.notaBonificacao && filtros.notaBonificacao !== 'todas') {
            const condNota = condicaoNotaBonificacao(filtros.notaBonificacao);
            if (condNota) where.AND = [...(where.AND || []), condNota];
        }
        // Filtro "Só clientes em atraso" (Entrega 2). Também fica FORA do `whereBase`: os chips de
        // contagem não podem sair filtrados por ele. Tolera cache (é filtro de lista, não trava).
        if (filtros.soEmAtraso === '1' || filtros.soEmAtraso === 1 || filtros.soEmAtraso === true || filtros.soEmAtraso === 'true') {
            const { clienteIdsEmAtraso } = require('./inadimplenciaService');
            const emAtraso = await clienteIdsEmAtraso();
            // Se a tela já filtra por um cliente, o filtro novo só confirma/esvazia (não sobrescreve).
            where.clienteId = typeof where.clienteId === 'string'
                ? { in: emAtraso.filter(id => id === where.clienteId) }
                : { in: emAtraso };
        }
        if (statusRapido && statusRapido !== 'TODOS') {
            if (statusRapido === 'FATURADO') {
                where.situacaoCA = 'FATURADO';
            } else if (statusRapido === 'APROVADO') {
                where.situacaoCA = 'APROVADO';
            } else if (statusRapido === 'CONVERTIDO') {
                // Pedidos que nasceram especiais e foram convertidos (têm aviso de conversão)
                where.avisosConversao = { some: {} };
            } else {
                where.statusEnvio = statusRapido;
                // situacaoCA != FATURADO e != APROVADO — INCLUINDO null (pedidos em aberto têm
                // situacaoCA null). Atenção: nesta versão do Prisma `not`/`notIn` NÃO inclui null,
                // por isso o OR explícito com { situacaoCA: null }. Vai como termo do AND para não
                // colidir com o where.OR da busca.
                where.AND = [
                    ...(where.AND || []),
                    { OR: [{ situacaoCA: null }, { situacaoCA: { notIn: ['FATURADO', 'APROVADO'] } }] },
                ];
            }
        }

        const includePedido = {
            cliente: {
                // UUID: sem ele a ficha rápida do cliente (ClientePopup) não consegue completar
                // o cadastro ao ser aberta a partir do card do pedido.
                select: { UUID: true, Nome: true, NomeFantasia: true, Documento: true, End_Cidade: true, End_Bairro: true }
            },
            vendedor: {
                select: { id: true, nome: true }
            },
            usuarioLancamento: {
                select: { nome: true }
            },
            itens: {
                include: {
                    produto: { select: { nome: true, codigo: true } }
                }
            },
            itensDevolvidos: {
                include: {
                    produto: { select: { nome: true } }
                }
            },
            pagamentosReais: {
                select: { formaPagamentoNome: true, valor: true }
            },
            embarque: {
                select: { id: true, numero: true, responsavel: { select: { id: true, nome: true } } }
            },
            avisosConversao: {
                select: { numeroAntigo: true, valorPago: true, createdAt: true }
            },
            devolucoes: {
                where: { status: 'ATIVA' },
                select: {
                    id: true, numero: true, tipo: true, escopo: true,
                    valorTotal: true, dataDevolucao: true, motivo: true,
                    notaDevolucaoCA: true, pdfDevolucaoUrl: true, pdfBoletoUrl: true, processadoCA: true,
                    itens: { select: { quantidade: true, valorUnitario: true, produto: { select: { nome: true } } } }
                }
            },
            // Estado da NF-e do app — a lista usa para saber se o pedido ainda pode ser
            // cancelado, e (bonificação com nota) para montar `notaApp` na linha.
            // `ref` é o que identifica a nota DESTE pedido no ambiente atual
            // (a de devolução também mora aqui, com ref 'nfd-…').
            // `ambiente`/`atualizadoEm`/`mensagemSefaz` entram só para a decisão fiscal do SERVIDOR (`situacaoFiscal`).
            notasFiscaisApp: { select: { id: true, ref: true, tipo: true, status: true, numero: true, chave: true, ambiente: true, atualizadoEm: true, mensagemSefaz: true } }
        };

        // Modo LEGADO (sem paginação): retorna ARRAY com TODOS os itens. Mantém compatíveis
        // as telas que consomem pedidoService.listar esperando array (Rota/atendido-hoje,
        // HistoricoModal, DetalheCliente). SÓ a tela de Pedidos passa pagina/tamanhoPagina.
        if (pagina === undefined && tamanhoPagina === undefined) {
            return anexarNotaApp(await prisma.pedido.findMany({
                where,
                include: includePedido,
                orderBy: { createdAt: 'desc' }
            }));
        }

        // Modo PAGINADO (tela de Pedidos): retorna { items, total, contagens }
        const pag = pagina ? parseInt(pagina) : 1;
        const tam = tamanhoPagina ? parseInt(tamanhoPagina) : 50;
        const skip = (pag - 1) * tam;

        const [items, total] = await Promise.all([
            prisma.pedido.findMany({
                where,
                skip,
                take: tam,
                // Só o modo paginado ganha estes campos (o legado fica idêntico):
                //  - cliente.End_Logradouro/End_Numero: base do `divergeCadastro`
                //  - kitFestaPedido: selo/endereço do Kit Festa na linha da lista
                include: {
                    ...includePedido,
                    cliente: { select: { ...includePedido.cliente.select, End_Logradouro: true, End_Numero: true } },
                    kitFestaPedido: { select: { numero: true, modo: true, enderecoEntrega: true, linkLocalizacao: true } }
                },
                orderBy: { createdAt: 'desc' }
            }),
            prisma.pedido.count({ where }),
        ]);

        anexarNotaApp(items);
        anexarKitFesta(items);
        // Endereço/link digitado em pedido COMUM (12/2026): só ADIÇÃO e só onde há algo digitado; falha segue sem o campo.
        try { await require('./localEntregaService').anexarEnderecoDigitado(items); } catch (e) { console.error('[Pedido] enderecoEntregaPedido na lista:', e.message); }
        // Local de entrega (flag desligada = nada acontece; falha segue sem o campo)
        await require('./localEntregaService').anexarSeLigado(items);

        // Contagem dos chips só na 1ª página (não recalcula a cada "Carregar mais")
        let contagens = null;
        let contagensNota = null;
        if (pag === 1) {
            contagens = await pedidoService.contarPorStatus(whereBase);
            // Chips da aba Bonificações (com nota / sem nota / nota pendente). Só na aba —
            // nas outras abas fica null e o front nem desenha.
            if (whereBase.bonificacao === true) {
                contagensNota = await pedidoService.contarNotaBonificacao(whereBase);
            }
        }

        return { items, total, pagina: pag, tamanhoPagina: tam, contagens, contagensNota };
    },

    // 2. Criação de novo pedido validando banco e regras de negócio
    // `reenvio` ({ usuarioId, duplicatasVistas }) só é passado pelo pedidoController (tela): liga a
    // proteção contra gravar o mesmo envio duas vezes. Vem em argumento separado de propósito —
    // nada do corpo da requisição liga ou desliga. Kit Festa e Congelados não passam.
    // Quando é repetição, devolve o pedido já existente com `jaExistia: true`, sem escrever nada.
    criar: async (dadosPedido, { reenvio = null } = {}) => {
        const {
            clienteId,
            vendedorId,
            dataVenda,
            observacoes,
            tipoPagamento,
            opcaoCondicaoPagamento,
            nomeCondicaoPagamento,
            qtdParcelas,
            primeiroVencimento,
            intervaloDias,
            idContaFinanceira,
            idCategoria,
            latLng,
            canalOrigem,
            usuarioLancamentoId,
            especial, // Pedido especial (sem nota)
            bonificacao, // Pedido bonificação (não vai pro CA, valor 0)
            nfBonificacao, // Bonificação COM NOTA (09/2026) — escolha de quem cria o pedido
            itens, // array de objetos
            statusEnvio, // ABERTO ou ENVIAR
            valorFrete,
            horaEntrega
        } = dadosPedido;
        const horaEntregaNorm = normalizarHoraEntrega(horaEntrega); // valida antes de abrir a transação

        if (!clienteId || !itens || itens.length === 0) {
            throw new Error('Cliente e itens são obrigatórios');
        }

        // Rede de segurança do "cadastro a corrigir" (11/2026): cobre o caminho que NÃO passa pelo
        // pedidoController — a APROVAÇÃO/conversão da fila do Kit Festa e dos Congelados. Roda ANTES
        // de qualquer escrita (nada fica meio feito: o pedido da fila continua AGUARDANDO). Chave
        // desligada ou erro na checagem = não bloqueia (fail-open, dentro de exigirCadastroOk).
        await require('./clienteNomeCadastroService').exigirCadastroOk(clienteId, { acao: 'criar pedido' });

        // Verificar se o vendedor está ativo
        if (vendedorId) {
            const vendedor = await prisma.vendedor.findUnique({ where: { id: vendedorId }, select: { ativo: true } });
            if (vendedor && !vendedor.ativo) {
                throw new Error('O vendedor deste cliente está inativo. Atualize o vendedor no cadastro do cliente antes de emitir o pedido.');
            }
        }

        // Buscar categoria do cliente para regras de flex/desconto
        const clienteComCategoria = await prisma.cliente.findUnique({
            where: { UUID: clienteId },
            select: { categoriaCliente: { select: { isentoFlex: true, semLimiteDesconto: true } } }
        });
        const isentoFlex = clienteComCategoria?.categoriaCliente?.isentoFlex || false;

        // Buscar promoções ativas de todos os produtos antes de entrar na transação
        const produtoIds = [...new Set(itens.map(item => item.produtoId))];
        const promocoesAtivas = {};
        for (const prodId of produtoIds) {
            const promo = await promocaoService.buscarAtivaPorProduto(prodId);
            if (promo) promocoesAtivas[prodId] = promo;
        }

        // Calcular valor total para avaliação de condicionais
        const valorTotalEstimado = itens.reduce((acc, item) =>
            acc + parseFloat(item.valor) * parseFloat(item.quantidade), 0
        );

        // Buscar regras de flex por categoria (antes da transação)
        const regrasCategoria = await obterRegrasCategoria(produtoIds);

        // Bonificação COM NOTA: o cliente precisa de cadastro fiscal completo. Validado
        // AQUI, FORA da transação (é só leitura) e antes de qualquer escrita — o vendedor
        // descobre na hora, não dias depois com a nota travada no Financeiro.
        // Campo AUSENTE = false: vendedor com JS velho em cache não pode ser travado.
        const querNotaBonif = !!bonificacao && nfBonificacao === true;
        if (querNotaBonif) await exigirClienteAptoParaNota(clienteId);

        // A validação de Flex e atualização do vendedor ocorrerá dentro de uma transação
        const gravar = (contextoReenvio) => prisma.$transaction(async (tx) => {
            // Dois envios ao mesmo tempo: o 2º espera a trava, enxerga o 1º já gravado e o devolve.
            // PRECISA vir antes de qualquer escrita (inclusive do número de especial/bonificação).
            if (contextoReenvio) {
                let existente;
                try {
                    existente = await pedidoReenvioService.travarEProcurar(tx, dadosPedido, contextoReenvio);
                } catch (e) {
                    // Erro de SQL aborta a transação no banco: sai dela e grava de novo sem a checagem.
                    e.falhaChecagemReenvio = true;
                    throw e;
                }
                if (existente) return { ...existente, jaExistia: true };
            }

            // Montar os itens com avaliação de promoção e regras de flex por categoria
            let { itensData, flexTotalPedido } = calcularItensComFlex(itens, promocoesAtivas, valorTotalEstimado, regrasCategoria);

            // Se cliente isento de flex, zera todos os valores de flex nos itens e no pedido
            if (isentoFlex) {
                itensData = itensData.map(i => ({ ...i, flexGerado: 0 }));
                flexTotalPedido = 0;
            }

            // Se pedido especial, atribuir número ZZ sequencial
            let numeroEspecial = undefined;
            if (especial && statusEnvio === 'ENVIAR') {
                const ultimoEspecial = await tx.pedido.findFirst({
                    where: { especial: true, numero: { not: null } },
                    orderBy: { numero: 'desc' },
                    select: { numero: true }
                });
                numeroEspecial = (ultimoEspecial?.numero || 0) + 1;
            }

            // Se pedido bonificação, atribuir número BN sequencial
            let numeroBonificacao = undefined;
            if (bonificacao && statusEnvio === 'ENVIAR') {
                const ultimoBonificacao = await tx.pedido.findFirst({
                    where: { bonificacao: true, numero: { not: null } },
                    orderBy: { numero: 'desc' },
                    select: { numero: true }
                });
                numeroBonificacao = (ultimoBonificacao?.numero || 0) + 1;
            }

            // Criação base do pedido
            const novoPedido = await tx.pedido.create({
                data: {
                    clienteId,
                    vendedorId,
                    dataVenda: new Date(dataVenda),
                    horaEntrega: horaEntregaNorm,
                    observacoes,
                    especial: !!especial,
                    bonificacao: !!bonificacao,
                    // Só bonificação carrega a escolha; pedido/especial ficam no default false.
                    ...(bonificacao ? {
                        nfBonificacao: querNotaBonif,
                        // Carimbo de quem decidiu — gravado sempre que o campo veio explícito.
                        ...(nfBonificacao !== undefined ? {
                            nfBonificacaoDefinidaEm: new Date(),
                            nfBonificacaoDefinidaPorId: dadosPedido.nfBonificacaoPorId || dadosPedido.usuarioLancamentoId || null,
                            nfBonificacaoDefinidaPorNome: dadosPedido.nfBonificacaoPorNome || null,
                        } : {}),
                    } : {}),
                    numero: numeroBonificacao || numeroEspecial || undefined,
                    tipoPagamento: tipoPagamento || (especial ? 'DINHEIRO' : (bonificacao ? 'DINHEIRO' : undefined)),
                    opcaoCondicaoPagamento: opcaoCondicaoPagamento || undefined,
                    nomeCondicaoPagamento: nomeCondicaoPagamento || (especial ? 'Especial' : (bonificacao ? 'Bonificação' : null)),
                    qtdParcelas: qtdParcelas ? parseInt(qtdParcelas) : 1,
                    primeiroVencimento: primeiroVencimento ? new Date(primeiroVencimento) : undefined,
                    intervaloDias: intervaloDias ? parseInt(intervaloDias) : 0,
                    idContaFinanceira: idContaFinanceira || undefined,
                    idCategoria,
                    latLng,
                    canalOrigem,
                    usuarioLancamentoId: usuarioLancamentoId || undefined,
                    statusEnvio: statusEnvio || 'ABERTO',
                    valorFrete: valorFrete != null && valorFrete !== '' ? Number(valorFrete) : null,
                    itens: {
                        create: itensData
                    }
                },
                include: {
                    itens: true
                }
            });

            // Atualiza Flex Total do Pedido
            await tx.pedido.update({
                where: { id: novoPedido.id },
                data: { flexTotal: flexTotalPedido }
            });

            // Validação de flex: usa cálculo dinâmico (% sobre vendas líquidas dos últimos 30 dias)
            // Pula se a categoria do cliente é isenta de flex
            if (vendedorId && !isentoFlex && statusEnvio === 'ENVIAR' && flexTotalPedido < 0) {
                const flexInfo = await calcularFlexDinamico(vendedorId, tx);
                if (flexInfo.orcamento > 0) {
                    // disponivel já inclui os pedidos anteriores; subtrai o gasto deste pedido
                    const disponivelAposEste = flexInfo.disponivel + flexTotalPedido;
                    if (disponivelAposEste < 0) {
                        throw new Error(`Saldo Flex insuficiente para finalizar. Disponível: R$ ${flexInfo.disponivel.toFixed(2)}, tentando usar: R$ ${Math.abs(flexTotalPedido).toFixed(2)}`);
                    }
                }
            }

            // 🟢 Async Detached Trigger para Etapa 2 Comercial Intelligence
            if (novoPedido.statusEnvio === 'ENVIAR') {
                setTimeout(() => {
                    clienteInsightService.recalcularCliente(clienteId).catch(console.error);
                }, 0);
            }

            // Recalcula reservas de estoque para todos os pedidos criados
            setTimeout(() => {
                estoqueService.recalcularPedido(novoPedido.id).catch(err =>
                    console.error(`[Estoque] Falha ao recalcular estoque do pedido ${novoPedido.id}:`, err.message)
                );
            }, 0);

            // Delivery (Kit Festa): cria delivery_status se houver item de categoria ativa
            setTimeout(() => {
                const deliveryService = require('./deliveryService');
                deliveryService.garantirStatusParaPedido(novoPedido.id).catch(err =>
                    console.error(`[Delivery] Falha ao criar status do pedido ${novoPedido.id}:`, err.message)
                );
            }, 0);

            // Gerar Conta a Receber para todos os pedidos enviados (exceto bonificação)
            if (statusEnvio === 'ENVIAR' && !bonificacao) {
                const valorTotal = itensData.reduce((s, i) => s + (i.valor * i.quantidade), 0);
                const parcelasData = gerarParcelasData({ valorTotal, qtdParcelas, intervaloDias, primeiroVencimento, dataVenda });

                await tx.contaReceber.create({
                    data: {
                        pedidoId: novoPedido.id,
                        clienteId,
                        origem: especial ? 'ESPECIAL' : 'FATURADO_CA',
                        valorTotal: Math.round(valorTotal * 100) / 100,
                        status: 'ABERTO',
                        parcelas: { create: parcelasData }
                    }
                });
            }

            return novoPedido;
        }, { timeout: 20000, maxWait: 10000 });

        try {
            return await gravar(reenvio);
        } catch (e) {
            // Falha na checagem de repetição nunca derruba a venda (nada foi escrito ainda).
            if (!e?.falhaChecagemReenvio) throw e;
            console.error('[Reenvio] Falha ao checar pedido repetido dentro da transação:', e.message);
            // Última procura, já FORA da transação abortada: o outro envio pode ter gravado
            // (ex.: a espera pela trava estourou o tempo). Se ela também falhar, grava.
            try {
                const existente = await pedidoReenvioService.buscarPedidoRepetido(dadosPedido, reenvio);
                if (existente) return { ...existente, jaExistia: true };
            } catch (erroBusca) {
                console.error('[Reenvio] Falha ao procurar pedido repetido fora da transação (grava sem a checagem):', erroBusca.message);
            }
            return await gravar(null);
        }
    },

    editar: async (id, dadosPedido) => {
        const { clienteId, vendedorId, itens, statusEnvio, observacoes, dataVenda, opcaoCondicaoPagamento, nomeCondicaoPagamento, tipoPagamento, especial, bonificacao, nfBonificacao, valorFrete, horaEntrega } = dadosPedido;
        // undefined = não mexe; ''/null = limpa; inválido = 400
        const horaEntregaNorm = horaEntrega === undefined ? undefined : normalizarHoraEntrega(horaEntrega);

        // Buscar isentoFlex do cliente antes da transação
        const clienteEditado = clienteId ? await prisma.cliente.findUnique({
            where: { UUID: clienteId },
            select: { categoriaCliente: { select: { isentoFlex: true } } }
        }) : null;
        const isentoFlexEdit = clienteEditado?.categoriaCliente?.isentoFlex || false;

        // Bonificação COM NOTA: valida o cadastro fiscal FORA da transação (só leitura).
        // Campo ausente = não mexe na escolha que já está gravada.
        if (nfBonificacao === true && clienteId) await exigirClienteAptoParaNota(clienteId);

        // TRAVA: desmarcar "especial" numa edição É uma conversão. Não pode escapar da regra da condição
        // que não permite pedido comum (a do pedido ou a nova, se estiver sendo trocada). Leitura, fora da transação.
        if (especial !== undefined && !especial) {
            const antes = await prisma.pedido.findUnique({ where: { id }, select: { especial: true, nomeCondicaoPagamento: true } });
            if (antes?.especial) {
                const conv = require('./pedidoConversaoService');
                const nomes = [...new Set([antes.nomeCondicaoPagamento, nomeCondicaoPagamento].filter(Boolean))];
                for (const n of nomes) {
                    if (await conv.condicaoBloqueiaConversao(n)) {
                        const err = new Error(conv.MSG_CONDICAO_BLOQUEADA(n));
                        err.statusHttp = 409;
                        throw err;
                    }
                }
            }
        }

        // Promoções vigentes dos itens: lidas ANTES da transação (como na criação). Sem isso a
        // edição regravava os itens sem emPromocao/promocaoId e o selo/preço de promoção sumia.
        const itensEdicao = (itens || []).filter(i => i && i.produtoId);
        const promocoesAtivasEdit = {};
        for (const prodId of [...new Set(itensEdicao.map(i => i.produtoId))]) {
            const promo = await promocaoService.buscarAtivaPorProduto(prodId);
            if (promo) promocoesAtivasEdit[prodId] = promo;
        }

        let trocouClienteDoPedido = false; // Fatia 5: avisa a rota salva do motorista (fora da transação)
        const pedidoEditado = await prisma.$transaction(async (tx) => {
            const pedidoAntigo = await tx.pedido.findUnique({
                where: { id },
                include: { itens: true }
            });

            if (!pedidoAntigo) throw new Error('Pedido não encontrado');

            // Escolha "com nota / sem nota" da bonificação (09/2026).
            // `vaiGravarNfBonificacao`: o campo veio explícito E o pedido é (ou está virando)
            // bonificação. `mudouEscolhaNfBonificacao`: o valor é DIFERENTE do que está gravado —
            // é o único caso em que o carimbo de quem decidiu pode ser reescrito.
            const ehBonificacaoAgora = bonificacao !== undefined ? !!bonificacao : pedidoAntigo.bonificacao;
            const querNotaBonifEdit = nfBonificacao === true;
            const vaiGravarNfBonificacao = nfBonificacao !== undefined && ehBonificacaoAgora;
            const mudouEscolhaNfBonificacao = vaiGravarNfBonificacao && querNotaBonifEdit !== pedidoAntigo.nfBonificacao;

            // Permite edição de 'revisaoPendente' mesmo se o pedido não estiver ABERTO
            const isSomenteRevisao = Object.keys(dadosPedido).length === 1 && typeof dadosPedido.revisaoPendente === 'boolean';

            const podeEditarEspecial = pedidoAntigo.especial && pedidoAntigo.statusEnvio === 'ENVIAR';
            const podeEditarBonificacao = pedidoAntigo.bonificacao && pedidoAntigo.statusEnvio === 'ENVIAR';

            // Pedido cancelado não se edita: a edição de especial/rascunho em ENVIAR apaga e RECRIA a
            // conta a receber, e isso ressuscitava título em aberto de pedido cancelado.
            if (pedidoAntigo.cancelado && !isSomenteRevisao) {
                throw new Error('Este pedido está cancelado e não pode ser editado.');
            }

            if (!['ABERTO', 'ERRO'].includes(pedidoAntigo.statusEnvio) && !isSomenteRevisao && !podeEditarEspecial && !podeEditarBonificacao) {
                throw new Error('Só é permitido editar dados de vendas em Rascunho (Em Aberto), com Erro de Envio ou Especiais/Bonificação Pendentes.');
            }

            if (isSomenteRevisao) {
                return await tx.pedido.update({
                    where: { id },
                    data: { revisaoPendente: dadosPedido.revisaoPendente },
                    include: { itens: true }
                });
            }

            let totalPedido = 0;
            let flexTotalPedido = 0;

            const editProdutoIds = [...new Set((itens || []).map(i => i.produtoId).filter(Boolean))];
            const editRegras = await obterRegrasCategoria(editProdutoIds, tx);

            // Mesmo cálculo da criação (promoção + regras de flex por categoria). parseFloat(...)||0
            // protege contra NaN (a edição sempre tolerou valor/quantidade vazios).
            const itensNormalizados = (itens || []).map(item => ({
                ...item,
                valor: parseFloat(item.valor) || 0,
                valorBase: parseFloat(item.valorBase) || 0,
                quantidade: parseFloat(item.quantidade) || 0,
            }));
            const valorTotalEstimadoEdit = itensNormalizados.reduce((acc, i) => acc + i.valor * i.quantidade, 0);
            const calculo = calcularItensComFlex(itensNormalizados, promocoesAtivasEdit, valorTotalEstimadoEdit, editRegras);
            let novosItens = calculo.itensData;
            flexTotalPedido = calculo.flexTotalPedido;
            // Cliente isento de flex: zera flex dos itens e do pedido (igual à criação)
            if (isentoFlexEdit) {
                novosItens = novosItens.map(i => ({ ...i, flexGerado: 0 }));
                flexTotalPedido = 0;
            }
            totalPedido = novosItens.reduce((s, i) => s + i.valor * i.quantidade, 0);

            // Trocou o cliente: a escolha de local (e o endereço digitado) era do cliente anterior. Na mesma
            // transação — senão um "outra loja" passaria a apontar para a loja do cliente novo.
            if (clienteId && pedidoAntigo.clienteId && clienteId !== pedidoAntigo.clienteId) {
                await tx.pedidoLocalEntrega.deleteMany({ where: { pedidoId: id } });
                trocouClienteDoPedido = true;
            }

            // Exclui os itens anteriores
            await tx.pedidoItem.deleteMany({
                where: { pedidoId: id }
            });

            // Se for enviar pedido especial ou bonificacao e ainda nao tem numero, gera a sequencia
            let numeroGerado = undefined;
            if (statusEnvio === 'ENVIAR') {
                const isEspecial = especial !== undefined ? !!especial : pedidoAntigo.especial;
                const isBonificacao = bonificacao !== undefined ? !!bonificacao : pedidoAntigo.bonificacao;
                
                if (isEspecial && !pedidoAntigo.numero) {
                    const ultimoEspecial = await tx.pedido.findFirst({
                        where: { especial: true, numero: { not: null } },
                        orderBy: { numero: 'desc' },
                        select: { numero: true }
                    });
                    numeroGerado = (ultimoEspecial?.numero || 0) + 1;
                } else if (isBonificacao && !pedidoAntigo.numero) {
                    const ultimoBonificacao = await tx.pedido.findFirst({
                        where: { bonificacao: true, numero: { not: null } },
                        orderBy: { numero: 'desc' },
                        select: { numero: true }
                    });
                    numeroGerado = (ultimoBonificacao?.numero || 0) + 1;
                }
            }

            const pedidoAtualizado = await tx.pedido.update({
                where: { id },
                data: {
                    cliente: { connect: { UUID: clienteId } },
                    ...(vendedorId ? { vendedor: { connect: { id: vendedorId } } } : {}),
                    flexTotal: flexTotalPedido,
                    statusEnvio,
                    observacoes,
                    especial: especial !== undefined ? !!especial : undefined,
                    bonificacao: bonificacao !== undefined ? !!bonificacao : undefined,
                    // Escolha "com nota / sem nota" (09/2026): só grava quando veio explícita
                    // e o pedido é (ou está virando) bonificação.
                    // ⚠️ O CARIMBO ("quem decidiu pela nota" e quando) só é reescrito quando o
                    // valor MUDA de verdade. O NovoPedido manda `nfBonificacao` em todo salvamento;
                    // carimbar sempre transformaria o rastro em "quem editou a BN# por último" —
                    // e é justamente esse rastro que o Financeiro lê para saber de onde veio a nota.
                    ...(vaiGravarNfBonificacao ? {
                        nfBonificacao: querNotaBonifEdit,
                        ...(mudouEscolhaNfBonificacao ? {
                            nfBonificacaoDefinidaEm: new Date(),
                            nfBonificacaoDefinidaPorId: dadosPedido.nfBonificacaoPorId || null,
                            nfBonificacaoDefinidaPorNome: dadosPedido.nfBonificacaoPorNome || null,
                        } : {}),
                    } : {}),
                    ...(numeroGerado !== undefined ? { numero: numeroGerado } : {}),
                    opcaoCondicaoPagamento,
                    nomeCondicaoPagamento: nomeCondicaoPagamento || undefined,
                    tipoPagamento: tipoPagamento || undefined,
                    idContaFinanceira: dadosPedido.idContaFinanceira,
                    erroEnvio: statusEnvio === 'ENVIAR' ? null : undefined,
                    dataVenda: dataVenda ? new Date(dataVenda) : new Date(),
                    ...(horaEntregaNorm !== undefined ? { horaEntrega: horaEntregaNorm } : {}),
                    usuarioLancamentoId: dadosPedido.usuarioLancamentoId || undefined,
                    ...(valorFrete !== undefined ? { valorFrete: valorFrete != null && valorFrete !== '' ? Number(valorFrete) : null } : {}),
                    itens: {
                        create: novosItens
                    }
                },
                include: {
                    itens: true
                }
            });

            // Ao finalizar pedido, valida flex dinâmico (% sobre vendas líquidas 30 dias)
            if (statusEnvio === 'ENVIAR') {
                if (vendedorId && !isentoFlexEdit && flexTotalPedido < 0) {
                    const { diferencaFlex } = calcularDiferencaFlex(flexTotalPedido, pedidoAntigo);
                    if (diferencaFlex < 0) {
                        const flexInfo = await calcularFlexDinamico(vendedorId, tx);
                        if (flexInfo.orcamento > 0) {
                            const disponivelAposEste = flexInfo.disponivel + diferencaFlex;
                            if (disponivelAposEste < 0) {
                                throw new Error(`Saldo Flex insuficiente para finalizar. Disponível: R$ ${flexInfo.disponivel.toFixed(2)}`);
                            }
                        }
                    }
                }

                // Cria/recria a conta a receber quando o pedido já estava enviado OU está
                // sendo enviado agora (ABERTO→ENVIAR). Sem o segundo caso, pedido criado
                // como rascunho/site (ex.: Site Congelados) ficava para sempre SEM conta
                // a receber — e sem conta não dá baixa nem emite boleto/PIX Asaas.
                if ((pedidoAntigo.statusEnvio === 'ENVIAR' || statusEnvio === 'ENVIAR') && !bonificacao) {
                    const crExistente = await tx.contaReceber.findUnique({
                        where: { pedidoId: id },
                        include: { parcelas: { select: { status: true } } }
                    });
                    // PARCIAL conta como paga: desde 08/2026 a baixa do especial pode quitar
                    // só parte do título, e a parcela guarda dinheiro de verdade no ledger.
                    if (crExistente?.parcelas?.some(p => ['PAGO', 'PARCIAL'].includes(p.status))) {
                        throw new Error("Não é possível editar: existem parcelas já pagas (total ou parcialmente) nesta conta a receber. Estorne a baixa em Contas a Receber antes.");
                    }
                    await tx.contaReceber.deleteMany({ where: { pedidoId: id } });

                    const valorTotalCalc = novosItens.reduce((s, i) => s + (i.valor * i.quantidade), 0);
                    const parcelasData = gerarParcelasData({
                        valorTotal: valorTotalCalc,
                        qtdParcelas: dadosPedido.qtdParcelas,
                        intervaloDias: dadosPedido.intervaloDias,
                        primeiroVencimento: dadosPedido.primeiroVencimento,
                        dataVenda: dataVenda || new Date()
                    });

                    const contaNova = await tx.contaReceber.create({
                        data: {
                            pedidoId: id,
                            clienteId,
                            origem: pedidoAntigo.especial ? 'ESPECIAL' : 'FATURADO_CA',
                            valorTotal: Math.round(valorTotalCalc * 100) / 100,
                            status: 'ABERTO',
                            parcelas: { create: parcelasData }
                        }
                    });
                    // Anexo é do TÍTULO e o título acabou de renascer com outro id: os arquivos vão junto
                    // (inclusive os removidos, pela trilha). Mesma transação — senão o anexo fica órfão e some da tela.
                    if (crExistente) {
                        await tx.anexo.updateMany({
                            where: { entidadeTipo: 'CONTA_RECEBER', entidadeId: crExistente.id },
                            data: { entidadeId: contaNova.id }
                        });
                    }
                }

                // 🟢 Async Detached Trigger para Etapa 2 Comercial Intelligence
                setTimeout(() => {
                    clienteInsightService.recalcularCliente(clienteId).catch(console.error);
                }, 0);

            }

            // Recalcula reservas de estoque após qualquer edição de pedido
            setTimeout(() => {
                estoqueService.recalcularPedido(id).catch(err =>
                    console.error(`[Estoque] Falha ao recalcular estoque pedido ${id}:`, err.message)
                );
            }, 0);

            return pedidoAtualizado;
        }, { timeout: 20000, maxWait: 10000 });

        // A escolha de local do pedido foi apagada junto com a troca de cliente → se alguma rota salva cita este pedido,
        // ela fica velha. Só age com o Local de entrega ligado; nunca lança nem desfaz a edição (já commitada).
        if (trocouClienteDoPedido) await require('./localEntregaService').marcarRotasSeLigado({ pedidoIds: [id] });

        // Agenda Produção: horário (ou data) mudou → atualiza o evento. Fora da transação, já commitada.
        if (horaEntregaNorm !== undefined || dataVenda) {
            try {
                const gcal = require('./googleCalendarService');
                const kfs = await prisma.kitFestaPedido.findMany({ where: { pedidoId: id }, select: { id: true } });
                kfs.forEach(k => gcal.disparar(gcal.sincronizarKitFesta, k.id)); // kit do site: evento é o do kit
                gcal.disparar(gcal.sincronizarPedidoDelivery, id);
            } catch (gErr) { console.error('[Agenda] sync após editar pedido:', gErr.message); }
        }
        return pedidoEditado;
    },

    // 3. Buscar último preço de um produto vendido para um cliente
    // "Último" = o pedido FEITO por último (data de criação), não pela data de entrega.
    obterUltimoPreco: async (clienteId, produtoId) => {
        // Busca o último item de pedido deste produto para este cliente
        const ultimoItem = await prisma.pedidoItem.findFirst({
            where: {
                produtoId: produtoId,
                pedido: {
                    clienteId: clienteId,
                    statusEnvio: { not: 'EXCLUIDO' }
                }
            },
            orderBy: {
                pedido: {
                    createdAt: 'desc'
                }
            },
            select: {
                valor: true,
                pedido: { select: { dataVenda: true } }
            }
        });

        // Preço proporcional no reajuste: só acrescenta campo com a regra ligada.
        // semReferencia = tem histórico, mas só de promoção/bonificação/cancelado: vale a tabela.
        if (ultimoItem && await precoReajusteService.ativo()) {
            const partida = await precoReajusteService.precosDePartida(clienteId, [produtoId]);
            if (partida[produtoId] != null) return { ...ultimoItem, precoSugerido: partida[produtoId] };
            return { ...ultimoItem, semReferencia: true };
        }

        return ultimoItem;
    },

    // Retorna os produtos que o cliente já comprou, com as últimas 5 compras de cada
    // Ordenado: os mais recentemente comprados primeiro
    historicoComprasCliente: async (clienteId) => {
        // Busca todos os itens de pedidos fechados deste cliente
        const itens = await prisma.pedidoItem.findMany({
            where: {
                pedido: {
                    clienteId: clienteId,
                    statusEnvio: { not: 'EXCLUIDO' }
                }
            },
            // "Último" = pedido FEITO por último (data de criação), não pela data de entrega.
            orderBy: { pedido: { createdAt: 'desc' } },
            select: {
                valor: true,
                quantidade: true,
                produtoId: true,
                pedido: { select: { dataVenda: true, createdAt: true, numero: true, canalOrigem: true, usuarioLancamento: { select: { nome: true } } } }
            }
        });

        // Agrupar por produto mantendo as 5 últimas compras (o 1º de cada = pedido mais recente)
        const porProduto = new Map();
        for (const item of itens) {
            if (!item.produtoId) continue;
            if (!porProduto.has(item.produtoId)) {
                porProduto.set(item.produtoId, {
                    produtoId: item.produtoId,
                    ultimaCompra: item.pedido.dataVenda,
                    _ultimaCriacao: item.pedido.createdAt,
                    ultimoPreco: Number(item.valor),
                    compras: []
                });
            }
            const entry = porProduto.get(item.produtoId);
            if (entry.compras.length < 5) {
                entry.compras.push({
                    data: item.pedido.dataVenda,
                    numero: item.pedido.numero,
                    quantidade: Number(item.quantidade),
                    valor: Number(item.valor)
                });
            }
        }

        // Preço proporcional no reajuste: só acrescenta campo com a regra ligada
        // (ultimoPreco e compras continuam com os valores reais pagos).
        // semReferencia = tem histórico, mas só de promoção/bonificação/cancelado: vale a tabela.
        if (porProduto.size && await precoReajusteService.ativo()) {
            const partida = await precoReajusteService.precosDePartida(clienteId, [...porProduto.keys()]);
            for (const [produtoId, entry] of porProduto) {
                if (partida[produtoId] != null) entry.precoSugerido = partida[produtoId];
                else entry.semReferencia = true;
            }
        }

        // Retornar como array ordenado pelo pedido feito mais recentemente
        return Array.from(porProduto.values())
            .sort((a, b) => new Date(b._ultimaCriacao) - new Date(a._ultimaCriacao))
            .map(({ _ultimaCriacao, ...rest }) => rest);
    },



    // 4. Detalhar um pedido
    detalhar: async (id) => {
        const pedido = await prisma.pedido.findUnique({
            where: { id },
            include: {
                cliente: true,
                // Mesmos campos de antes, MENOS o hash da senha (este objeto vai inteiro para o navegador em GET /pedidos/:id)
                vendedor: { omit: { senha: true } },
                usuarioLancamento: { omit: { senha: true } },
                itens: {
                    include: { produto: true }
                },
                itensDevolvidos: {
                    include: { produto: { select: { id: true, nome: true } } }
                },
                devolucoes: {
                    orderBy: { dataDevolucao: 'desc' },
                    include: {
                        itens: { include: { produto: { select: { id: true, nome: true, codigo: true } } } },
                        registradoPor: { select: { id: true, nome: true } }
                    }
                },
                contaReceber: {
                    include: {
                        parcelas: {
                            orderBy: { numeroParcela: 'asc' },
                            include: { contaFinanceira: { select: { nomeBanco: true } } }
                        }
                    }
                },
                pagamentosReais: true,
                embarque: { select: { id: true, numero: true, dataSaida: true, responsavel: { select: { nome: true } } } },
                avisosConversao: {
                    select: { numeroAntigo: true, numeroNovo: true, valorPago: true, createdAt: true }
                },
                cobrancasAsaas: {
                    select: {
                        id: true, tipo: true, status: true, valor: true, valorRecebido: true, recebidoEm: true, createdAt: true,
                        // histórico completo do QR (SEM pixPayload/QR em base64 — peso; o QR vem de /api/asaas/pedidos/:id/pix-ativo)
                        parcelaId: true, pixExpiraEm: true, vencimento: true,
                        criadoPor: { select: { id: true, nome: true } },
                        canceladoEm: true, canceladoPorNome: true, canceladoMotivo: true
                    },
                    orderBy: { createdAt: 'asc' }
                },
                notasFiscaisApp: {
                    select: { id: true, tipo: true, status: true, numero: true, serie: true, criadoEm: true, atualizadoEm: true, ambiente: true, chave: true, mensagemSefaz: true },
                    orderBy: { criadoEm: 'asc' }
                },
                // Kit Festa: só o resumo p/ a tela (selo + endereço de entrega + aviso de divergência)
                kitFestaPedido: { select: { numero: true, modo: true, enderecoEntrega: true, linkLocalizacao: true } }
            }
        });
        if (pedido) pedido.kitFestaPedido = resumoKitFesta(pedido.kitFestaPedido, pedido.cliente); // cliente vem inteiro (include: true)
        // Endereço/link digitado em pedido COMUM (12/2026): só quando há algo digitado; falha segue sem o campo.
        if (pedido) { try { await require('./localEntregaService').anexarEnderecoDigitado(pedido); } catch (e) { console.error('[Pedido] enderecoEntregaPedido no detalhe:', e.message); } }
        if (pedido) await require('./localEntregaService').anexarSeLigado(pedido, { marcarOutraLoja: true });
        if (pedido && Array.isArray(pedido.itens)) pedido.itens = ordenarItensPorNome(pedido.itens);
        // Decisão fiscal do SERVIDOR (mesma do histórico). Só ADIÇÃO de campo; falha segue sem.
        if (pedido) {
            try { pedido.situacaoFiscal = situacaoFiscalDoPedido(pedido); } catch (e) { console.error('[Pedido] situacaoFiscal no detalhe:', e.message); pedido.situacaoFiscal = null; }
        }
        // Forma/conta EFETIVAS das parcelas: baixa via conciliação/Asaas só grava o
        // ledger e o popup do pedido mostrava "Forma: -". Derivação na leitura, pelo
        // mesmo helper do Contas a Receber (não escreve nada na parcela).
        if (pedido?.contaReceber?.parcelas?.length) {
            const efetivas = await mapaFormaContaEfetiva(pedido.contaReceber.parcelas);
            pedido.contaReceber.parcelas = pedido.contaReceber.parcelas.map(p => ({ ...p, ...efetivas(p) }));
        }
        // Bonificação COM NOTA (09/2026): `nfBonificacaoAutorizada` = resumo da NF-e de
        // bonificação AUTORIZADA no ambiente atual, ou null (também null para nota em
        // PROCESSANDO/ERRO/CANCELADO e para pedido que não é BN#). Só ADIÇÃO de campo —
        // contrato do front: null | { id, numero, serie, chave }. `require` preguiçoso para
        // não criar ciclo de import com o serviço de emissão.
        if (pedido) {
            pedido.nfBonificacaoAutorizada = null;
            if (pedido.bonificacao) {
                try {
                    const emissao = require('./focusNfeEmissaoService');
                    pedido.nfBonificacaoAutorizada = emissao.resumoNotaParaFront(await emissao.notaBonificacaoAutorizada(id));
                } catch (e) {
                    console.error('[Pedido] Falha ao anexar NF-e da bonificação ao detalhe:', e.message);
                }
            }
        }
        return pedido;
    },

    // 5. Excluir pedido (apenas se não estiver ENVIADO/SINCRONIZADO)
    excluir: async (id, { usuario } = {}) => {
        const pedido = await prisma.pedido.findUnique({
            where: { id },
            include: {
                contaReceber: { include: { parcelas: { select: { status: true } } } },
                notasFiscaisApp: { select: { id: true, status: true, numero: true } },
                cobrancasAsaas: { select: { id: true, status: true, tipo: true } },
            }
        });
        if (!pedido) throw new Error("Pedido não encontrado");

        // Travas de exclusão
        // Devolvido antes da entrega continua PENDENTE: sem esta trava a exclusão
        // devolveria o estoque pela segunda vez e apagaria o rastro da devolução.
        if (pedido.devolucaoFinalizada) {
            throw new Error("Não é possível excluir: o pedido tem devolução registrada. Se foi engano, reverta a devolução antes.");
        }
        if (pedido.embarqueId) {
            throw new Error("Não é possível excluir: pedido está vinculado a uma carga/embarque.");
        }
        if (pedido.statusEntrega && pedido.statusEntrega !== 'PENDENTE') {
            throw new Error("Não é possível excluir: pedido já foi entregue ou devolvido.");
        }
        if (['FATURADO', 'EM_ABERTO'].includes(pedido.situacaoCA)) {
            throw new Error("Não é possível excluir: pedido já foi faturado.");
        }
        if (pedido.contaReceber && pedido.contaReceber.status === 'QUITADO') {
            throw new Error("Não é possível excluir: conta a receber já foi quitada.");
        }
        if (pedido.contaReceber?.parcelas?.some(p => ['PAGO', 'PARCIAL'].includes(p.status))) {
            throw new Error("Não é possível excluir: existem parcelas já pagas (total ou parcialmente) nesta conta a receber. Estorne a baixa em Contas a Receber antes.");
        }
        // NF-e: pedido com nota viva (autorizada ou em processamento) NUNCA pode ser apagado —
        // o documento fiscal existe na SEFAZ e o XML/DANFE tem que continuar rastreável.
        // Tentativas rejeitadas (ERRO/DENEGADO) e nota já cancelada podem ir junto com o pedido.
        const notaViva = pedido.notasFiscaisApp?.find(n => ['AUTORIZADO', 'PROCESSANDO'].includes(n.status));
        if (notaViva) {
            throw new Error(notaViva.status === 'AUTORIZADO'
                ? `Não é possível excluir: este pedido já tem NF-e emitida (nº ${notaViva.numero || '—'}). Cancele a NF-e na SEFAZ antes.`
                : 'Não é possível excluir: a NF-e deste pedido está em processamento na SEFAZ. Aguarde o retorno.');
        }
        if (pedido.nfeChave) {
            throw new Error(`Não é possível excluir: este pedido já tem NF-e emitida (nº ${pedido.nfeNumero || '—'}).`);
        }
        // Cobrança Asaas paga trava a exclusão (dinheiro entrou); pendente só é desvinculada.
        if (pedido.cobrancasAsaas?.some(c => c.status === 'RECEBIDO')) {
            throw new Error('Não é possível excluir: existe cobrança Asaas já paga vinculada a este pedido.');
        }

        // Coleta produtos afetados antes de excluir (para recalcular estoque depois)
        const produtosAfetados = pedido.itens
            ? [...new Set(pedido.itens.map(i => i.produtoId))]
            : (await prisma.pedidoItem.findMany({ where: { pedidoId: id }, select: { produtoId: true } })).map(i => i.produtoId);

        const kitsDoPedido = await prisma.kitFestaPedido.findMany({ where: { pedidoId: id }, select: { id: true } }).catch(() => []);
        const gcalEventIdPedido = (await prisma.pedido.findUnique({ where: { id }, select: { gcalEventId: true } }).catch(() => null))?.gcalEventId || null;
        const resultado = await prisma.$transaction(async (tx) => {
            // Trava a linha do pedido ANTES de mexer em qualquer coisa: devolução registrada
            // entre a leitura acima e aqui derruba a exclusão (senão o estoque voltaria 2×).
            const trava = await tx.pedido.updateMany({
                where: { id, devolucaoFinalizada: false, statusEntrega: 'PENDENTE' },
                data: { devolucaoFinalizada: false }
            });
            if (trava.count !== 1) {
                throw new Error('Não é possível excluir: o pedido foi entregue ou recebeu uma devolução (ou já foi excluído). Atualize a tela.');
            }
            // Busca movimentações de SAIDA deste pedido para criar entradas compensatórias
            const saidaMovs = await tx.movimentacaoEstoque.findMany({
                where: { pedidoId: id, tipo: 'SAIDA' },
                select: { produtoId: true, quantidade: true }
            });

            // Acumula quantidade por produto
            const qtdPorProduto = new Map();
            for (const mov of saidaMovs) {
                const atual = qtdPorProduto.get(mov.produtoId) || 0;
                qtdPorProduto.set(mov.produtoId, atual + parseFloat(mov.quantidade || 0));
            }

            // Cria entradas compensatórias e restaura estoqueTotal
            // (sem pedidoId para não ser deletado junto com as movimentações do pedido)
            for (const [produtoId, qtd] of qtdPorProduto) {
                if (qtd <= 0) continue;
                const prod = await tx.produto.findUnique({
                    where: { id: produtoId },
                    select: { estoqueTotal: true }
                });
                const totalAntes = parseFloat(prod?.estoqueTotal || 0);
                const totalDepois = totalAntes + qtd;

                await tx.produto.update({
                    where: { id: produtoId },
                    data: { estoqueTotal: totalDepois }
                });

                await tx.movimentacaoEstoque.create({
                    data: {
                        produtoId,
                        tipo: 'ENTRADA',
                        quantidade: qtd,
                        motivo: 'EXCLUSAO',
                        observacao: `Estorno por exclusão do pedido #${pedido.numero || id}`,
                        estoqueAntes: totalAntes,
                        estoqueDepois: totalDepois,
                        sincCA: false,
                    }
                });
            }

            // Remove dependências
            await tx.entregaItemDevolvido.deleteMany({ where: { pedidoId: id } });
            await tx.pedidoPagamentoReal.deleteMany({ where: { pedidoId: id } });
            await tx.movimentacaoEstoque.deleteMany({ where: { pedidoId: id } });
            await tx.pedidoItem.deleteMany({ where: { pedidoId: id } });
            // Remove conta a receber e parcelas se existirem
            const cr = await tx.contaReceber.findUnique({ where: { pedidoId: id } });
            if (cr) {
                await tx.parcela.deleteMany({ where: { contaReceberId: cr.id } });
                await tx.contaReceber.delete({ where: { id: cr.id } });
            }
            // Remove conferência de caixa se existir
            await tx.caixaEntregaConferida.deleteMany({ where: { pedidoId: id } });
            // Remove tentativas de NF-e rejeitadas/canceladas (as vivas já barraram acima).
            // Sem isso o delete estoura em `notas_fiscais_app_pedido_id_fkey`.
            await tx.notaFiscalApp.deleteMany({ where: { pedidoId: id } });
            // Desvincula cobranças Asaas pendentes (o registro do Asaas continua existindo lá)
            await tx.cobrancaAsaas.updateMany({ where: { pedidoId: id }, data: { pedidoId: null } });
            // Desvincula pedidos do site (Kit Festa / Congelados) que geraram este pedido
            await tx.kitFestaPedido.updateMany({ where: { pedidoId: id }, data: { pedidoId: null } });
            await tx.congeladosPedido.updateMany({ where: { pedidoId: id }, data: { pedidoId: null } });
            // Remove pedido
            return await tx.pedido.delete({ where: { id } });
        }, { timeout: 20000, maxWait: 10000 });

        // Agenda Produção: Kit Festa que perdeu o pedido volta ao status "Aprovado" (best-effort)
        try {
            const gcal = require('./googleCalendarService');
            kitsDoPedido.forEach(k => gcal.disparar(gcal.sincronizarKitFesta, k.id));
            if (gcalEventIdPedido) gcal.disparar(gcal.removerEvento, gcalEventIdPedido); // evento do pedido no quadro Delivery
        } catch (gErr) { console.error('[Pedido] agenda Produção:', gErr.message); }

        // Recalcula estoqueReservado/estoqueDisponivel dos produtos afetados
        for (const produtoId of produtosAfetados) {
            try {
                await estoqueService.recalcularEstoqueProduto(produtoId);
            } catch (err) {
                console.error(`[Estoque] Falha ao recalcular produto ${produtoId} após exclusão do pedido ${id}:`, err.message);
            }
        }

        // Cancela no Asaas as cobranças que ficaram órfãs (fora da transação — é rede)
        for (const cob of (pedido.cobrancasAsaas || [])) {
            if (!['PENDENTE', 'EXPIRADO'].includes(cob.status)) continue;
            try {
                await require('./asaasService').cancelarCobranca(cob.id, { motivo: 'PEDIDO_EXCLUIDO', usuario });
            } catch (err) {
                console.error(`[Asaas] Não cancelou a cobrança ${cob.id} do pedido excluído ${id}:`, err.message);
            }
        }

        return resultado;
    },

    // 6. Cancelar pedido — a venda não vai acontecer (cliente baixado na Receita, desistência),
    // mas o registro precisa ficar no histórico. Sai da fila de faturamento/NF e nunca mais
    // emite nota. Só é permitido ENQUANTO NÃO EXISTE NF-e: com nota autorizada o caminho é
    // cancelar a NF-e na SEFAZ (ou emitir devolução), não cancelar o pedido aqui.
    cancelar: async (id, { motivo, usuarioId, usuarioNome } = {}) => {
        const pedido = await prisma.pedido.findUnique({
            where: { id },
            include: {
                contaReceber: { include: { parcelas: { select: { status: true } } } },
                notasFiscaisApp: { select: { id: true, status: true, numero: true } },
                cobrancasAsaas: { select: { id: true, status: true } },
            }
        });
        if (!pedido) throw new Error('Pedido não encontrado.');
        if (pedido.cancelado) throw new Error('Este pedido já está cancelado.');
        // Devolvido antes da entrega continua PENDENTE: cancelar creditaria o estoque de novo
        if (pedido.devolucaoFinalizada) {
            throw new Error('Não é possível cancelar: o pedido tem devolução registrada. Se foi engano, reverta a devolução antes.');
        }

        // Mercadoria que já saiu não se cancela — o caminho é a devolução (que ajusta
        // estoque e cobrança pelo fluxo certo). Aqui o estoque volta integral.
        if (pedido.embarqueId) {
            throw new Error('Não é possível cancelar: o pedido está numa carga/embarque. Tire-o da carga primeiro.');
        }
        if (pedido.statusEntrega && pedido.statusEntrega !== 'PENDENTE') {
            throw new Error('Não é possível cancelar: o pedido já foi entregue. Registre uma devolução em vez de cancelar.');
        }

        // Trava principal: NF-e já emitida (app ou Conta Azul)
        const notaViva = pedido.notasFiscaisApp?.find(n => ['AUTORIZADO', 'PROCESSANDO'].includes(n.status));
        if (notaViva) {
            throw new Error(notaViva.status === 'AUTORIZADO'
                ? `Não é possível cancelar: a NF-e deste pedido já foi emitida (nº ${notaViva.numero || '—'}). Cancele a nota na SEFAZ ou emita uma devolução.`
                : 'Não é possível cancelar: a NF-e deste pedido está em processamento na SEFAZ. Aguarde o retorno e tente de novo.');
        }
        if (pedido.nfeChave) {
            throw new Error(`Não é possível cancelar: este pedido já tem NF-e emitida (nº ${pedido.nfeNumero || '—'}).`);
        }
        // Dinheiro já recebido: estornar antes
        if (pedido.contaReceber?.status === 'QUITADO') {
            throw new Error('Não é possível cancelar: a conta a receber já está quitada. Estorne a baixa primeiro.');
        }
        if (pedido.contaReceber?.parcelas?.some(p => ['PAGO', 'PARCIAL'].includes(p.status))) {
            throw new Error('Não é possível cancelar: existem parcelas já pagas (total ou parcialmente). Estorne a baixa em Contas a Receber primeiro.');
        }
        if (pedido.cobrancasAsaas?.some(c => c.status === 'RECEBIDO')) {
            throw new Error('Não é possível cancelar: existe cobrança Asaas já paga neste pedido. Faça a devolução do valor antes.');
        }

        const atualizado = await prisma.$transaction(async (tx) => {
            // Marca o cancelamento PRIMEIRO e só se continuar sem devolução: a registrada
            // entre a leitura acima e aqui derruba tudo (senão o estoque voltaria 2×).
            const trava = await tx.pedido.updateMany({
                where: { id, cancelado: false, devolucaoFinalizada: false, statusEntrega: 'PENDENTE' },
                data: {
                    cancelado: true,
                    canceladoEm: new Date(),
                    canceladoPorId: usuarioId || null,
                    canceladoPorNome: usuarioNome || null,
                    motivoCancelamento: motivo || null,
                    revisaoPendente: false,
                }
            });
            if (trava.count !== 1) {
                throw new Error('Não é possível cancelar: o pedido já foi cancelado, entregue ou recebeu uma devolução. Atualize a tela.');
            }
            // Cancela conta a receber e parcelas ainda em aberto
            if (pedido.contaReceber) {
                await tx.parcela.updateMany({
                    // (as travas acima já impedem chegar aqui com PAGO/PARCIAL — cinto e suspensório)
                    where: { contaReceberId: pedido.contaReceber.id, status: { notIn: ['PAGO', 'PARCIAL'] } },
                    data: { status: 'CANCELADO' }
                });
                await tx.contaReceber.update({
                    where: { id: pedido.contaReceber.id },
                    data: { status: 'CANCELADO' }
                });
            }
            return await tx.pedido.findUnique({ where: { id } });
        }, { timeout: 20000, maxWait: 10000 });

        // Devolve ao estoque o que o pedido baixou (idempotente — credita só o saldo baixado)
        try {
            await estoqueService.cancelarPedido(id, {
                motivo: 'CANCELAMENTO',
                observacao: `Estorno por cancelamento do pedido #${pedido.numero || id}`
            });
        } catch (err) {
            console.error(`[Estoque] Falha ao estornar estoque do pedido cancelado ${id}:`, err.message);
        }

        // Cancela cobranças Asaas em aberto (rede — fora da transação, melhor esforço)
        for (const cob of (pedido.cobrancasAsaas || [])) {
            if (!['PENDENTE', 'EXPIRADO'].includes(cob.status)) continue;
            try {
                await require('./asaasService').cancelarCobranca(cob.id, { motivo: 'PEDIDO_CANCELADO', usuario: usuarioId ? { id: usuarioId, nome: usuarioNome || null } : undefined });
            } catch (err) {
                console.error(`[Asaas] Não cancelou a cobrança ${cob.id} do pedido cancelado ${id}:`, err.message);
            }
        }

        // Agenda Google Produção: pedido de Kit Festa cancelado tira o evento da agenda (best-effort)
        try {
            const gcal = require('./googleCalendarService');
            const kfs = await prisma.kitFestaPedido.findMany({ where: { pedidoId: id }, select: { id: true } });
            kfs.forEach(k => gcal.disparar(gcal.sincronizarKitFesta, k.id));
            gcal.disparar(gcal.sincronizarPedidoDelivery, id); // cancelado → sai do quadro → apaga o evento do pedido
        } catch (gErr) { console.error('[Pedido] agenda Produção:', gErr.message); }

        return atualizado;
    }
};

pedidoService.normalizarHoraEntrega = normalizarHoraEntrega;

module.exports = pedidoService;
