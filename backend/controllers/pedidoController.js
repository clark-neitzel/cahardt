const pedidoService = require('../services/pedidoService');
const { camposNomeSaida } = require('../utils/nomeCliente'); // clienteRazao/clienteFantasia (12/2026)
const { ordenarItensPorNome } = require('../utils/ordenarItens');
const prisma = require('../config/database'); // singleton compartilhado (pool único)
const axios = require('axios');
const contaAzulService = require('../services/contaAzulService');
const estoqueService = require('../services/estoqueService');
const pcpReceitaService = require('../services/pcpReceitaService');
const nomeCadastroSvc = require('../services/clienteNomeCadastroService'); // trava "cadastro a corrigir" (CPF sem sobrenome)
const pedidoReenvioService = require('../services/pedidoReenvioService'); // mesmo envio repetido não grava em dobro
const observacaoSvc = require('../services/pedidoObservacaoService'); // informações acrescentadas até a entrega

// Condição de pagamento precisa estar liberada para o cliente (mesma regra da tela:
// lista `condicoes_pagamento_permitidas` do cadastro, ou a condição padrão quando a lista
// está vazia). Manter a condição já gravada no pedido é sempre permitido — pedidos
// legados e os vindos do site carregam condições fora da lista (ex.: "Site").
async function validarCondicaoLiberada({ clienteId, nomeCondicao, especial, bonificacao, nomeAtual }) {
    if (!nomeCondicao || !clienteId) return null;
    if (nomeAtual && nomeCondicao === nomeAtual) return null;
    if (nomeCondicao === 'Especial' || nomeCondicao === 'Bonificação') return null;

    const cliente = await prisma.cliente.findUnique({
        where: { UUID: clienteId },
        select: { Condicao_de_pagamento: true, condicoes_pagamento_permitidas: true }
    });
    if (!cliente) return null;

    const todas = await prisma.tabelaPreco.findMany({ where: { ativo: true } });
    const ids = Array.isArray(cliente.condicoes_pagamento_permitidas)
        ? cliente.condicoes_pagamento_permitidas.filter(Boolean) : [];
    let doCliente = ids.length > 0
        ? todas.filter(c => ids.includes(c.idCondicao) || ids.includes(c.id))
        : todas.filter(c => c.id === cliente.Condicao_de_pagamento || c.idCondicao === cliente.Condicao_de_pagamento);
    if (especial) doCliente = doCliente.filter(c => c.permiteEspecial === true);
    else if (bonificacao) doCliente = doCliente.filter(c => c.permiteBonificacao === true);
    else doCliente = doCliente.filter(c => c.permitePedido !== false && c.permiteBonificacao !== true);

    if (!doCliente.some(c => c.nomeCondicao === nomeCondicao)) {
        const nomes = doCliente.map(c => c.nomeCondicao).join(', ') || 'nenhuma';
        return `A condição "${nomeCondicao}" não está liberada para este cliente (liberadas: ${nomes}). Ajuste as condições permitidas no cadastro do cliente se necessário.`;
    }
    return null;
}

// Bloqueio_Venda_Sem_Estoque: monta a mensagem de erro quando algum item do pedido
// pede mais do que o estoque disponível. Devolve null quando está tudo ok.
async function validarBloqueioEstoque(itens, pedidoIdEdicao) {
    const violacoes = await estoqueService.validarVendaSemEstoque(itens, pedidoIdEdicao);
    if (violacoes.length === 0) return null;
    const fmt = (v) => String(parseFloat(Number(v).toFixed(3))).replace('.', ',');
    const linhas = violacoes.map(v => `• ${v.nome}: pedido ${fmt(v.pedida)} ${v.unidade}, disponível ${fmt(v.disponivel)} ${v.unidade}`).join('\n');
    return `Estoque insuficiente — seu usuário não pode vender além do estoque disponível:\n${linhas}\nVocê pode salvar o pedido, mas só conseguirá enviá-lo quando houver estoque.`;
}

// Reenvio: o pedido que este envio estaria repetindo, ou null. Falha na checagem não derruba a venda.
async function procurarPedidoRepetido(dados, contexto) {
    if (!contexto) return null;
    try {
        return await pedidoReenvioService.buscarPedidoRepetido(dados, contexto);
    } catch (e) {
        console.error('[Reenvio] Falha ao checar pedido repetido (segue sem):', e.message);
        return null;
    }
}

// Resposta do envio repetido: o pedido que já existe, sem WhatsApp nem recálculo.
function responderPedidoRepetido(res, pedido, contexto) {
    console.log(`[Reenvio] Envio repetido reconhecido: pedido ${pedido.id} (usuário ${contexto.usuarioId}) — nada gravado.`);
    return res.status(200).json({ ...pedido, jaExistia: true });
}

// Data da venda/entrega no fuso de São Paulo, como 'YYYY-MM-DD'
function dataSP(d) {
    try { return new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }); }
    catch { return null; }
}

// Trava de aprovação por inadimplência (Entrega 2). Usa a fonte única; lê config FRESCA; nunca cacheia.
// `ignorarPedidoId`: a parcela do especial nasce vencida — sem isso o pedido se bloquearia sozinho.
// Devolve { resposta } (já enviada, 403) ou { obs } (linha "se responsabiliza" p/ gravar nas observações).
async function travaInadimplenciaAprovacao(req, res, pedido) {
    try {
        const inad = require('../services/inadimplenciaService');
        const r = await inad.exigirResponsavel({
            clienteId: pedido.clienteId,
            permissoes: req.user?.permissoes || {},
            nomeUsuario: req.user?.nome || req.user?.login || 'Usuário',
            ignorarPedidoId: pedido.id,
            acao: 'aprovacao',
        });
        if (r.bloqueado) {
            res.status(403).json({
                error: 'Este cliente está com contas em atraso. Só um responsável (permissão "Vender para inadimplente") pode liberar este pedido.',
                codigo: r.codigo,
                totalVencido: r.totalVencido,
                diasMaisAntiga: r.diasMaisAntiga,
            });
            return { resposta: true };
        }
        return { obs: r.obs || '' };
    } catch (e) {
        // Falha ao calcular NÃO libera nem derruba: mesma postura do criar() — segue sem trava, registra no log.
        console.error('[Inadimplência] Falha ao checar trava de aprovação (segue sem):', e.message);
        return { obs: '' };
    }
}

const pedidoController = {
    resumoPendencias: async (req, res) => {
        try {
            const filtros = {};
            if (req.query.dataVendaDe) filtros.dataVendaDe = req.query.dataVendaDe;
            if (req.query.dataVendaAte) filtros.dataVendaAte = req.query.dataVendaAte;

            if (req.user) {
                const permissoes = req.user.permissoes || {};
                const podeVerTodos = permissoes.admin || permissoes.pedidos?.clientes === 'todos';
                if (!podeVerTodos) filtros.vendedorId = req.user.id;
            }

            const resumo = await pedidoService.resumoPendencias(filtros);
            res.json(resumo);
        } catch (error) {
            console.error('Erro ao buscar resumo de pendências:', error);
            res.status(500).json({ error: 'Erro ao buscar resumo de pendências' });
        }
    },

    listar: async (req, res) => {
        try {
            const filtros = req.query;

            if (req.user) {
                const permissoes = req.user.permissoes || {};
                const permissaoPedidos = permissoes.pedidos || {};
                const podeVerTodos = permissoes.admin || permissaoPedidos.clientes === 'todos';
                
                // Se não puder ver todos, filtra os pedidos apenas do vendedor logado
                if (!podeVerTodos) {
                    filtros.vendedorId = req.user.id;
                }
            }

            const pedidos = await pedidoService.listar(filtros);

            // Situação Asaas por pedido (check ✓ nos botões de boleto/PIX da lista)
            try {
                const lista = Array.isArray(pedidos) ? pedidos : (pedidos?.items || pedidos?.pedidos || []);
                const ids = lista.map(p => p.id).filter(Boolean);
                if (ids.length > 0) {
                    const cobrancas = await prisma.cobrancaAsaas.findMany({
                        where: { pedidoId: { in: ids }, status: { in: ['PENDENTE', 'EXPIRADO', 'RECEBIDO'] } },
                        select: { pedidoId: true, tipo: true, status: true },
                        orderBy: { createdAt: 'asc' }
                    });
                    const mapa = {};
                    for (const c of cobrancas) {
                        const m = mapa[c.pedidoId] || (mapa[c.pedidoId] = {});
                        const chave = c.tipo === 'BOLETO' ? 'asaasBoleto' : 'asaasPix';
                        // RECEBIDO tem prioridade sobre PENDENTE
                        // EXPIRADO = QR vencido mas ainda pagável: conta como PENDENTE no selo
                        if (m[chave] !== 'RECEBIDO') m[chave] = c.status === 'EXPIRADO' ? 'PENDENTE' : c.status;
                    }
                    // caBoletoStatus já vem do pedido (cache) — o front usa nos dois checks
                    lista.forEach(p => Object.assign(p, mapa[p.id] || {}));
                }
            } catch (e) {
                console.error('Falha ao anexar situação Asaas na listagem (segue sem):', e.message);
            }

            // Selo de inadimplência por pedido (Entrega 2): UMA consulta em lote pelos clientes da página.
            // Só no modo paginado (tela de Pedidos). Falha segue sem o campo.
            try {
                if (!Array.isArray(pedidos) && Array.isArray(pedidos?.items)) {
                    const inad = require('../services/inadimplenciaService');
                    const cids = [...new Set(pedidos.items.map(p => p.clienteId).filter(Boolean))];
                    const mapaInad = await inad.situacaoPorClientes(cids);
                    pedidos.items.forEach(p => { p.inadimplencia = p.clienteId ? inad.resumir(mapaInad.get(p.clienteId)) : null; });
                }
            } catch (e) {
                console.error('Falha ao anexar inadimplência na listagem (segue sem):', e.message);
            }

            // Botão "Converter" do especial: false quando a condição não permite pedido comum (só ADICIONA campo).
            try {
                const lista = Array.isArray(pedidos) ? pedidos : (pedidos?.items || pedidos?.pedidos || []);
                if (lista.some(p => p.especial)) {
                    const conv = require('../services/pedidoConversaoService');
                    const bloqueados = await conv.carregarNomesCondicaoSemPedidoComum();
                    for (const p of lista) {
                        p.podeConverterEspecial = !(p.especial && await conv.condicaoBloqueiaConversao(p.nomeCondicaoPagamento, bloqueados));
                    }
                }
            } catch (e) {
                console.error('Falha ao calcular podeConverterEspecial na listagem (segue sem):', e.message);
            }

            // Aviso INTERNO de preço acima/abaixo da tabela (só modo paginado = tela de Pedidos). Só ADIÇÃO; falha segue sem o campo.
            try {
                if (!Array.isArray(pedidos) && Array.isArray(pedidos?.items)) {
                    await require('../services/avisoPrecoService').anexarEmPedidos(pedidos.items);
                }
            } catch (e) {
                console.error('Falha ao anexar aviso de preço na listagem (segue sem):', e.message);
            }

            // Aviso INTERNO de hábito de compra (produto NOVO / que VOLTOU a comprar). Só modo paginado; try/catch PRÓPRIO:
            // falha aqui nunca derruba a lista nem o aviso de preço acima. Só ADIÇÃO.
            try {
                if (!Array.isArray(pedidos) && Array.isArray(pedidos?.items)) {
                    await require('../services/avisoCompraService').anexarEmPedidos(pedidos.items);
                }
            } catch (e) {
                console.error('Falha ao anexar aviso de compra na listagem (segue sem):', e.message);
            }

            // Informações acrescentadas até a entrega (selo/última na lista). Só ADIÇÃO; falha segue com [].
            await observacaoSvc.anexarEmPedidos(Array.isArray(pedidos) ? pedidos : (pedidos?.items || pedidos?.pedidos || []), { contexto: 'pedidos' });

            res.json(pedidos);
        } catch (error) {
            console.error('Erro ao listar pedidos:', error);
            res.status(500).json({ error: 'Erro ao listar pedidos' });
        }
    },

    // ── Impressão em lote (DANFEs 2 vias + boletos / recibo do especial) ──
    imprimirLoteChecar: async (req, res) => {
        try {
            const { pedidoIds } = req.body || {};
            if (!Array.isArray(pedidoIds) || !pedidoIds.length) {
                return res.status(400).json({ error: 'Selecione ao menos um pedido.' });
            }
            const impressaoLoteService = require('../services/impressaoLoteService');
            const itens = await impressaoLoteService.checar(pedidoIds.slice(0, 100));
            res.json({ itens });
        } catch (e) {
            console.error('Erro ao checar lote de impressão:', e);
            res.status(500).json({ error: 'Erro ao checar os pedidos.' });
        }
    },

    // Checagem de UM pedido — o app chama em sequência (um por vez), mostrando o
    // progresso na tela. Evita mandar várias consultas ao CA de uma vez.
    imprimirLoteChecarPedido: async (req, res) => {
        try {
            const { pedidoId, forcar } = req.body || {};
            if (!pedidoId) return res.status(400).json({ error: 'Informe o pedido.' });
            const impressaoLoteService = require('../services/impressaoLoteService');
            const item = await impressaoLoteService.checarPedido(pedidoId, { forcar: !!forcar });
            res.json(item);
        } catch (e) {
            console.error('Erro ao checar pedido do lote:', e.message);
            res.status(500).json({ error: e.message || 'Erro ao checar o pedido.' });
        }
    },

    imprimirLote: async (req, res) => {
        try {
            const { pedidoIds, amostraIds, duasVias, incluirBoletos } = req.body || {};
            const temPedidos = Array.isArray(pedidoIds) && pedidoIds.length > 0;
            const temAmostras = Array.isArray(amostraIds) && amostraIds.length > 0;
            if (!temPedidos && !temAmostras) {
                return res.status(400).json({ error: 'Selecione ao menos um pedido ou amostra.' });
            }
            const impressaoLoteService = require('../services/impressaoLoteService');
            const { pdf, erros, paginas } = await impressaoLoteService.gerar({
                pedidoIds: temPedidos ? pedidoIds.slice(0, 100) : [],
                amostraIds: temAmostras ? amostraIds.slice(0, 100) : [],
                duasVias: duasVias !== false,
                incluirBoletos: incluirBoletos !== false
            });
            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', `inline; filename="impressao-lote-${paginas}p.pdf"`);
            res.setHeader('X-Lote-Erros', encodeURIComponent(JSON.stringify(erros)));
            res.send(pdf);
        } catch (e) {
            console.error('Erro ao gerar lote de impressão:', e);
            res.status(e.statusCode || 500).json({ error: e.message || 'Erro ao gerar o PDF do lote.' });
        }
    },

    // ── Avisos de pedido especial convertido (popup do faturamento) ──
    avisosConvertidos: async (req, res) => {
        try {
            const vendedor = await prisma.vendedor.findUnique({
                where: { id: req.user.id },
                select: { alertaPedidoConvertido: true }
            });
            if (!vendedor?.alertaPedidoConvertido) return res.json({ avisos: [] });

            const avisos = await prisma.pedidoConvertidoAviso.findMany({
                where: { cienteEm: null },
                orderBy: { createdAt: 'asc' },
                take: 10,
                include: {
                    pedido: {
                        select: {
                            id: true, numero: true, situacaoCA: true,
                            cliente: { select: { Nome: true, NomeFantasia: true } }
                        }
                    }
                }
            });
            res.json({
                avisos: avisos.map(a => ({
                    id: a.id,
                    pedidoId: a.pedidoId,
                    numeroAntigo: a.numeroAntigo,
                    numeroNovo: a.numeroNovo ?? a.pedido?.numero,
                    valorPago: a.valorPago != null ? Number(a.valorPago) : null,
                    cliente: a.pedido?.cliente?.NomeFantasia || a.pedido?.cliente?.Nome || '—',
                    ...camposNomeSaida(a.pedido?.cliente),
                    situacaoCA: a.pedido?.situacaoCA || null,
                    criadoEm: a.createdAt
                }))
            });
        } catch (e) {
            console.error('Erro ao listar avisos de conversão:', e);
            res.status(500).json({ error: 'Erro ao listar avisos.' });
        }
    },

    // Pedidos ABERTOS (salvos e ainda não enviados) do próprio usuário — alimenta o
    // lembrete de 30 em 30 minutos na tela do vendedor (AlertaPedidosNaoEnviados).
    meusNaoEnviados: async (req, res) => {
        try {
            if (!req.user?.id) return res.json({ total: 0, pedidos: [] });
            // Só pedidos com entrega HOJE ou futura: rascunho com data passada nem
            // pode mais ser enviado (trava de data no ENVIAR) — avisar seria só ruído.
            const hojeSP = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
            const pedidos = await prisma.pedido.findMany({
                where: {
                    statusEnvio: 'ABERTO',
                    dataVenda: { gte: new Date(hojeSP + 'T00:00:00-03:00') },
                    OR: [{ vendedorId: req.user.id }, { usuarioLancamentoId: req.user.id }]
                },
                select: {
                    id: true, dataVenda: true, createdAt: true, especial: true, bonificacao: true,
                    cliente: { select: { Nome: true, NomeFantasia: true } }
                },
                orderBy: { createdAt: 'asc' },
                take: 20
            });
            res.json({
                total: pedidos.length,
                pedidos: pedidos.map(p => ({
                    id: p.id,
                    cliente: p.cliente?.NomeFantasia || p.cliente?.Nome || '—',
                    ...camposNomeSaida(p.cliente),
                    dataEntrega: p.dataVenda,
                    especial: p.especial,
                    bonificacao: p.bonificacao
                }))
            });
        } catch (e) {
            console.error('Erro ao listar pedidos não enviados:', e);
            res.status(500).json({ error: 'Erro ao listar pedidos não enviados.' });
        }
    },

    // ── Avisos de PAGAMENTO DEPOIS DA QUITAÇÃO (dinheiro entrou num título já fechado) ──
    // Gravados por `asaasService.marcarRecebida` quando o cliente paga um QR PIX que
    // continuou vivo depois de o Caixa quitar a conta por fora. É recebimento em DOBRO:
    // alguém precisa devolver ou virar crédito. Só ADMIN vê (é acerto de dinheiro);
    // quem não é admin recebe lista VAZIA, não 403 — mesmo espírito de `avisosConvertidos`.
    avisosPagamentoAposQuitacao: async (req, res) => {
        try {
            if (!req.user?.permissoes?.admin) return res.json({ avisos: [] });
            const avisos = await prisma.pagamentoAposQuitacaoAviso.findMany({
                where: { cienteEm: null },
                orderBy: { createdAt: 'asc' },
                take: 10,
                include: {
                    pedido: {
                        select: {
                            id: true, numero: true,
                            cliente: { select: { Nome: true, NomeFantasia: true } }
                        }
                    }
                }
            });
            res.json({
                avisos: avisos.map(a => ({
                    id: a.id,
                    pedidoId: a.pedidoId,
                    numeroPedido: a.numeroPedido ?? a.pedido?.numero ?? null,
                    cliente: a.pedido?.cliente?.NomeFantasia || a.pedido?.cliente?.Nome || '—',
                    ...camposNomeSaida(a.pedido?.cliente),
                    valor: a.valor != null ? Number(a.valor) : null, // Decimal vira STRING no JSON: converte aqui
                    especialNaHora: a.especialNaHora === true,
                    criadoEm: a.createdAt,
                    createdAt: a.createdAt, // apelido: a tela aceita os dois nomes
                    // objeto aninhado, para quem lê `pedido.cliente.NomeFantasia` direto
                    pedido: a.pedido ? {
                        id: a.pedido.id,
                        numero: a.pedido.numero,
                        cliente: {
                            Nome: a.pedido.cliente?.Nome || null,
                            NomeFantasia: a.pedido.cliente?.NomeFantasia || null
                        }
                    } : null
                }))
            });
        } catch (e) {
            console.error('Erro ao listar avisos de pagamento após quitação:', e);
            res.status(500).json({ error: 'Erro ao listar avisos.' });
        }
    },

    avisoPagamentoAposQuitacaoCiente: async (req, res) => {
        try {
            if (!req.user?.permissoes?.admin) return res.status(403).json({ error: 'Sem permissão.' });
            await prisma.pagamentoAposQuitacaoAviso.update({
                where: { id: req.params.avisoId },
                data: { cienteEm: new Date(), cientePorId: req.user.id }
            });
            res.json({ ok: true });
        } catch (e) {
            res.status(500).json({ error: 'Erro ao registrar ciência.' });
        }
    },

    avisoConvertidoCiente: async (req, res) => {
        try {
            await prisma.pedidoConvertidoAviso.update({
                where: { id: req.params.avisoId },
                data: { cienteEm: new Date(), cientePorId: req.user.id }
            });
            res.json({ ok: true });
        } catch (e) {
            res.status(500).json({ error: 'Erro ao registrar ciência.' });
        }
    },

    criar: async (req, res) => {
        try {
            const dadosPedido = req.body;
            try { pedidoService.normalizarHoraEntrega(dadosPedido.horaEntrega); }
            catch (eHora) { return res.status(400).json({ error: eHora.message }); }
            if (req.user && req.user.id) {
                dadosPedido.usuarioLancamentoId = req.user.id;
                // Quem marcou "com nota / sem nota" — só o snapshot da bonificação,
                // não é campo do Pedido.
                dadosPedido.nfBonificacaoPorId = req.user.id;
                dadosPedido.nfBonificacaoPorNome = req.user.nome || req.user.login || null;
            }

            // Validação de permissão para pedidos especiais
            if (dadosPedido.especial) {
                const permissoes = req.user?.permissoes || {};
                if (!permissoes.Pode_Criar_Especial && !permissoes.admin) {
                    return res.status(403).json({ error: 'Você não tem permissão para criar pedidos especiais.' });
                }
            }

            // Validação de permissão para pedidos bonificação
            if (dadosPedido.bonificacao) {
                const permissoes = req.user?.permissoes || {};
                if (!permissoes.Pode_Criar_Bonificacao && !permissoes.admin) {
                    return res.status(403).json({ error: 'Você não tem permissão para criar pedidos de bonificação.' });
                }
            }

            // Reenvio do mesmo pedido (a resposta do 1º envio se perdeu): devolve o que já existe.
            // PRECISA vir antes de estoque, inadimplência, horário e GPS — senão o reenvio é
            // recusado por causa do próprio 1º pedido ("Estoque insuficiente").
            const reenvio = req.user?.id
                ? { usuarioId: req.user.id, duplicatasVistas: dadosPedido.duplicatasVistas }
                : null;
            const repetido = await procurarPedidoRepetido(dadosPedido, reenvio);
            if (repetido) return responderPedidoRepetido(res, repetido, reenvio);

            // Validação de horário e fim de semana para criação de pedidos
            {
                const permissoes = req.user?.permissoes || {};
                if (!permissoes.admin && dadosPedido.dataVenda) {
                    const agora = new Date();
                    const horaAtual = agora.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour12: false, hour: '2-digit', minute: '2-digit' });
                    const diaSemanaAtual = agora.toLocaleDateString('en-US', { timeZone: 'America/Sao_Paulo', weekday: 'short' });
                    const hojeStr = agora.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

                    const dataEntrega = new Date(dadosPedido.dataVenda);
                    const dataEntregaStr = dataEntrega.toISOString().split('T')[0];
                    const diaSemanaEntrega = dataEntrega.getUTCDay(); // 0=dom, 6=sab

                    // Bloquear entrega no fim de semana sem permissão
                    if ((diaSemanaEntrega === 0 || diaSemanaEntrega === 6) && !permissoes.Pode_Entregar_Fim_Semana) {
                        return res.status(403).json({ error: 'Você não tem permissão para criar pedidos com entrega no sábado ou domingo.' });
                    }

                    // Regras de horário só se aplicam quando o pedido é criado em dia útil (seg-sex)
                    const criadoNoFimDeSemana = diaSemanaAtual === 'Sat' || diaSemanaAtual === 'Sun';
                    if (!criadoNoFimDeSemana) {
                        const amanha = new Date(agora.toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
                        amanha.setDate(amanha.getDate() + 1);
                        const amanhaStr = amanha.toLocaleDateString('en-CA');

                        if (dataEntregaStr === hojeStr) {
                            const limite = permissoes.horarioLimiteHoje || '12:00';
                            if (horaAtual >= limite) {
                                return res.status(403).json({ error: `Horário limite para pedidos com entrega hoje já passou (${limite}). Atual: ${horaAtual}.` });
                            }
                        } else if (dataEntregaStr === amanhaStr) {
                            const limite = permissoes.horarioLimiteAmanha || '18:00';
                            if (horaAtual >= limite) {
                                return res.status(403).json({ error: `Horário limite para pedidos com entrega amanhã já passou (${limite}). Atual: ${horaAtual}.` });
                            }
                        }
                    }
                }
            }

            // Cadastro a corrigir (11/2026): CPF com nome de 1 palavra não vende — vale p/ TODOS os tipos
            // (normal, especial, bonificação) e p/ qualquer status. Só age com a chave LIGADA
            // (Configurações) e é fail-open: erro na checagem nunca bloqueia a venda.
            if (dadosPedido.clienteId) {
                try { await nomeCadastroSvc.exigirCadastroOk(dadosPedido.clienteId, { acao: 'criar pedido' }); }
                catch (eCad) {
                    if (nomeCadastroSvc.ehErroBloqueio(eCad)) return res.status(403).json(eCad.payload);
                    throw eCad;
                }
            }

            // Verificar inadimplência do cliente (apenas pedidos normais — especial e bonificação são isentos aqui).
            // FONTE ÚNICA: services/inadimplenciaService. Só trava quando `bloqueiaVenda` (atraso há >= carência
            // dias E soma >= valor mínimo, ambos configuráveis); atraso menor aparece como selo mas não trava.
            // A trava lê a config FRESCA (sem cache) e nunca usa cache de nada.
            if (dadosPedido.clienteId && !dadosPedido.especial && !dadosPedido.bonificacao) {
                const permissoes = req.user?.permissoes || {};
                const { exigirResponsavel } = require('../services/inadimplenciaService');
                const liberacao = await exigirResponsavel({
                    clienteId: dadosPedido.clienteId,
                    permissoes,
                    nomeUsuario: req.user?.nome || 'Vendedor',
                    aVista: (dadosPedido.nomeCondicaoPagamento || '').toLowerCase().includes('vista'),
                    // Pode ser que o pagamento já esteja no CA mas não baixado aqui: sincroniza antes de bloquear
                    sincronizar: async (clienteId) => {
                        const { sincronizarContasCliente } = require('../services/contasReceberSyncService');
                        await sincronizarContasCliente(clienteId);
                    }
                });
                if (liberacao.bloqueado) {
                    return res.status(liberacao.status).json({
                        error: liberacao.mensagem,
                        codigo: liberacao.codigo,
                        totalVencido: liberacao.totalVencido,
                        diasMaisAntiga: liberacao.diasMaisAntiga
                    });
                }
                if (liberacao.obs) dadosPedido.observacoes = (dadosPedido.observacoes || '') + liberacao.obs;
            }

            const erroCondicao = await validarCondicaoLiberada({
                clienteId: dadosPedido.clienteId,
                nomeCondicao: dadosPedido.nomeCondicaoPagamento,
                especial: !!dadosPedido.especial,
                bonificacao: !!dadosPedido.bonificacao,
            });
            if (erroCondicao) return res.status(400).json({ error: erroCondicao });

            // Data de entrega não pode ficar no passado
            if (dadosPedido.dataVenda) {
                const hojeSP = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
                const entregaSP = dataSP(dadosPedido.dataVenda);
                if (entregaSP && entregaSP < hojeSP) {
                    return res.status(400).json({ error: `A data de entrega (${entregaSP.split('-').reverse().join('/')}) está no passado. Escolha hoje ou uma data futura.` });
                }
            }

            // Bloqueio por usuário: não vender além do estoque disponível.
            // Só trava o ENVIO — salvar como ABERTO é permitido (o vendedor guarda o
            // pedido e envia quando o estoque for reposto). Aplica também a admin.
            if (req.user?.permissoes?.Bloqueio_Venda_Sem_Estoque && dadosPedido.statusEnvio === 'ENVIAR') {
                const erroEstoque = await validarBloqueioEstoque(dadosPedido.itens);
                if (erroEstoque) {
                    // O 1º envio pode ter terminado depois da checagem lá de cima e reservado o estoque.
                    const gravadoAgora = await procurarPedidoRepetido(dadosPedido, reenvio);
                    if (gravadoAgora) return responderPedidoRepetido(res, gravadoAgora, reenvio);
                    return res.status(403).json({ error: erroEstoque });
                }
            }

            // Cliente precisa de ponto GPS (ou ser balcão) para ENVIAR — interruptor
            // na tela Saúde dos Pontos; salvar como ABERTO continua permitido.
            if (dadosPedido.statusEnvio === 'ENVIAR' && dadosPedido.clienteId) {
                const gpsClientesService = require('../services/gpsClientesService');
                const erroGps = await gpsClientesService.validarPedidoEnviar(dadosPedido.clienteId);
                if (erroGps) return res.status(403).json({ error: erroGps, codigo: 'SEM_GPS', clienteId: dadosPedido.clienteId });
            }

            // Cliente precisa de WhatsApp no cadastro (ou dispensa justificada dentro da
            // validade) para ENVIAR — interruptor na tela Pendências de WhatsApp; salvar
            // como ABERTO continua permitido.
            if (dadosPedido.statusEnvio === 'ENVIAR' && dadosPedido.clienteId) {
                const whatsappClienteService = require('../services/whatsappClienteService');
                const erroWhats = await whatsappClienteService.validarPedidoEnviar(dadosPedido.clienteId);
                if (erroWhats) {
                    const c = await prisma.cliente.findUnique({
                        where: { UUID: dadosPedido.clienteId },
                        select: { Nome: true, NomeFantasia: true }
                    });
                    return res.status(403).json({
                        error: erroWhats,
                        codigo: 'SEM_WHATSAPP',
                        clienteId: dadosPedido.clienteId,
                        clienteNome: c?.NomeFantasia || c?.Nome || null
                    });
                }
            }

            const novoPedido = await pedidoService.criar(dadosPedido, { reenvio });
            // Corrida: o outro envio gravou primeiro (reconhecido dentro da transação)
            if (novoPedido.jaExistia) return responderPedidoRepetido(res, novoPedido, reenvio);

            // Notificação de WhatsApp ao cliente (não bloqueia a resposta)
            if (novoPedido.statusEnvio === 'ENVIAR') {
                const webhookService = require('../services/webhookService');
                webhookService.notificarPedido(novoPedido.id).catch(err =>
                    console.error('[Webhook] Erro async:', err.message)
                );
            }

            res.status(201).json(novoPedido);

            // Recalcular insight do cliente em background (sem criar atendimento duplicado)
            if (novoPedido.clienteId) {
                const clienteInsightService = require('../services/clienteInsightService');
                clienteInsightService.recalcularCliente(novoPedido.clienteId)
                    .catch(err => console.error('[Insight] Erro ao recalcular após pedido:', err.message));
            }
        } catch (error) {
            if (nomeCadastroSvc.ehErroBloqueio(error)) return res.status(403).json(error.payload);
            console.error('Erro ao criar pedido:', error);
            res.status(400).json({ error: error.message });
        }
    },

    atualizar: async (req, res) => {
        try {
            const id = req.params.id;

            // 🔒 Bloqueio: pedidos recebidos pelo CA não podem ser editados aqui
            const pedidoAtual = await prisma.pedido.findUnique({
                where: { id },
                select: { statusEnvio: true, situacaoCA: true, clienteId: true, especial: true, bonificacao: true, nomeCondicaoPagamento: true, dataVenda: true }
            });
            if (!pedidoAtual) return res.status(404).json({ error: 'Pedido não encontrado.' });

            const situacoesCABloqueadas = ['APROVADO', 'FATURADO', 'EM_ABERTO'];
            if (pedidoAtual.statusEnvio === 'RECEBIDO' || situacoesCABloqueadas.includes(pedidoAtual.situacaoCA)) {
                return res.status(403).json({
                    error: 'Este pedido já foi faturado e não pode ser editado por aqui.'
                });
            }

            const dadosPedido = req.body;
            if (dadosPedido.horaEntrega !== undefined) {
                try { pedidoService.normalizarHoraEntrega(dadosPedido.horaEntrega); }
                catch (eHora) { return res.status(400).json({ error: eHora.message }); }
            }

            const erroCondicao = await validarCondicaoLiberada({
                clienteId: dadosPedido.clienteId || pedidoAtual.clienteId,
                nomeCondicao: dadosPedido.nomeCondicaoPagamento,
                especial: dadosPedido.especial !== undefined ? !!dadosPedido.especial : pedidoAtual.especial,
                bonificacao: dadosPedido.bonificacao !== undefined ? !!dadosPedido.bonificacao : pedidoAtual.bonificacao,
                nomeAtual: pedidoAtual.nomeCondicaoPagamento,
            });
            if (erroCondicao) return res.status(400).json({ error: erroCondicao });

            // Data de entrega não pode ser MUDADA para o passado (manter a data que o
            // pedido já tinha continua permitido — pedidos antigos têm datas antigas)
            if (dadosPedido.dataVenda) {
                const hojeSP = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
                const entregaSP = dataSP(dadosPedido.dataVenda);
                const atualSP = pedidoAtual.dataVenda ? dataSP(pedidoAtual.dataVenda) : null;
                if (entregaSP && entregaSP < hojeSP && entregaSP !== atualSP) {
                    return res.status(400).json({ error: `A data de entrega (${entregaSP.split('-').reverse().join('/')}) está no passado. Escolha hoje ou uma data futura.` });
                }
            }

            // Bloqueio por usuário: não vender além do estoque disponível (a reserva
            // do próprio pedido volta ao disponível antes da comparação). Só trava
            // quando o pedido está sendo ENVIADO — salvar/editar como ABERTO pode.
            const statusFinal = dadosPedido.statusEnvio || pedidoAtual.statusEnvio;
            if (req.user?.permissoes?.Bloqueio_Venda_Sem_Estoque && dadosPedido.itens && statusFinal === 'ENVIAR') {
                const erroEstoque = await validarBloqueioEstoque(dadosPedido.itens, id);
                if (erroEstoque) return res.status(403).json({ error: erroEstoque });
            }

            // Cadastro a corrigir (11/2026): ao ENVIAR o pedido ou ao TROCAR o cliente, CPF com nome de
            // 1 palavra não passa (chave ligada; fail-open). Salvar rascunho ABERTO do mesmo cliente continua livre.
            {
                const trocouCliente = !!dadosPedido.clienteId && dadosPedido.clienteId !== pedidoAtual.clienteId;
                if (statusFinal === 'ENVIAR' || trocouCliente) {
                    try { await nomeCadastroSvc.exigirCadastroOk(dadosPedido.clienteId || pedidoAtual.clienteId, { acao: 'enviar pedido' }); }
                    catch (eCad) {
                        if (nomeCadastroSvc.ehErroBloqueio(eCad)) return res.status(403).json(eCad.payload);
                        throw eCad;
                    }
                }
            }

            // Cliente precisa de ponto GPS (ou ser balcão) para ENVIAR
            if (statusFinal === 'ENVIAR') {
                const clienteAlvo = dadosPedido.clienteId || pedidoAtual.clienteId;
                const gpsClientesService = require('../services/gpsClientesService');
                const erroGps = await gpsClientesService.validarPedidoEnviar(clienteAlvo);
                if (erroGps) return res.status(403).json({ error: erroGps, codigo: 'SEM_GPS', clienteId: clienteAlvo });

                // Cliente precisa de WhatsApp no cadastro (ou dispensa justificada válida)
                const whatsappClienteService = require('../services/whatsappClienteService');
                const erroWhats = await whatsappClienteService.validarPedidoEnviar(clienteAlvo);
                if (erroWhats) {
                    const c = await prisma.cliente.findUnique({
                        where: { UUID: clienteAlvo },
                        select: { Nome: true, NomeFantasia: true }
                    });
                    return res.status(403).json({
                        error: erroWhats,
                        codigo: 'SEM_WHATSAPP',
                        clienteId: clienteAlvo,
                        clienteNome: c?.NomeFantasia || c?.Nome || null
                    });
                }
            }

            // Quem está mexendo agora — só para carimbar a escolha "com nota / sem nota"
            // da bonificação. NÃO mexe em `usuarioLancamentoId` (dono do lançamento).
            if (req.user?.id) {
                dadosPedido.nfBonificacaoPorId = req.user.id;
                dadosPedido.nfBonificacaoPorNome = req.user.nome || req.user.login || null;
            }

            const pedidoAtualizado = await pedidoService.editar(id, dadosPedido);
            res.json(pedidoAtualizado);
        } catch (error) {
            if (nomeCadastroSvc.ehErroBloqueio(error)) return res.status(403).json(error.payload);
            console.error('Erro ao atualizar pedido:', error);
            res.status(error.statusHttp || 400).json({ error: error.message });
        }
    },

    detalhar: async (req, res) => {
        try {
            const id = req.params.id;
            const pedido = await pedidoService.detalhar(id);
            if (!pedido) {
                return res.status(404).json({ error: 'Pedido não encontrado' });
            }
            try {
                if (pedido.especial) {
                    const conv = require('../services/pedidoConversaoService');
                    pedido.podeConverterEspecial = !(await conv.condicaoBloqueiaConversao(pedido.nomeCondicaoPagamento));
                }
            } catch (e) { console.error('Falha ao calcular podeConverterEspecial (segue sem):', e.message); }
            // PIX do pedido (11/2026): só ADIÇÃO de campos. Falha aqui nunca derruba o detalhe.
            try {
                const perms = req.user?.permissoes || {};
                const pp = require('../utils/permissoesPix');
                const podeVerEnviarPix = pp.podeVerPix(perms);
                const podeCancelarQr = pp.podeCancelarQr(perms);
                const ehFinanceiro = pp.ehFinanceiro(perms);
                pedido.cobrancasAsaas = (pedido.cobrancasAsaas || []).map(c => ({
                    ...c,
                    qrDisponivel: c.tipo === 'PIX' && ['PENDENTE', 'EXPIRADO'].includes(c.status)
                }));
                const pixDiv = require('../services/pixDivergenciaService');
                // Baixas do Caixa (e lastro no extrato) só para o financeiro; os demais recebem []
                const baixas = ehFinanceiro
                    ? await pixDiv.carregarBaixasDoPedido(prisma, pedido.id, pedido.embarque?.responsavel?.nome
                        || (await prisma.pedidoEntregaDireta.findFirst({ where: { pedidoId: pedido.id, desfeitaEm: null }, select: { usuarioNome: true } }))?.usuarioNome || null)
                    : [];
                pedido.baixasCaixa = baixas.map(b => ({
                    valor: b.valor, em: b.em, porNome: b.porNome, origem: b.origem, forma: b.forma,
                    caixaData: b.caixaData, temLastro: b.temLastro, estornado: b.estornado
                }));
                pedido.permissoesPix = { ver: podeVerEnviarPix, enviar: podeVerEnviarPix, cancelar: podeCancelarQr };
                pedido.avisoDivergenciaPix = ehFinanceiro ? pixDiv.calcularAvisoDivergencia(baixas, pedido.cobrancasAsaas) : null;
            } catch (e) {
                console.error('Falha ao montar dados de PIX do pedido (segue sem):', e.message);
                pedido.baixasCaixa = pedido.baixasCaixa || [];
                pedido.permissoesPix = pedido.permissoesPix || { ver: false, enviar: false, cancelar: false };
                pedido.avisoDivergenciaPix = null;
            }
            // Entrega x Caixa (Delivery/balcão): só ADIÇÃO de campo (botões "Lançar no caixa" /
            // "Desfazer entrega"). null = fora do Delivery. Falha aqui nunca derruba o detalhe.
            try {
                pedido.entregaCaixa = await require('../services/entregaDiretaService').estadoDoPedido(pedido.id, req.user);
            } catch (e) {
                console.error('Falha ao montar a entrega do pedido (segue sem):', e.message);
                pedido.entregaCaixa = null;
            }
            // Aviso INTERNO de preço acima/abaixo da tabela. Só ADIÇÃO; falha segue sem o campo.
            try { await require('../services/avisoPrecoService').anexarEmPedidos([pedido]); }
            catch (e) { console.error('Falha ao anexar aviso de preço no detalhe (segue sem):', e.message); }
            // Aviso INTERNO de hábito de compra (produto NOVO / que VOLTOU). Só ADIÇÃO; falha segue sem o campo.
            try { await require('../services/avisoCompraService').anexarEmPedidos([pedido]); }
            catch (e) { console.error('Falha ao anexar aviso de compra no detalhe (segue sem):', e.message); }
            await observacaoSvc.anexarEmPedidos([pedido], { contexto: 'detalhe' });
            res.json(pedido);
        } catch (error) {
            console.error('Erro ao detalhar pedido:', error);
            res.status(500).json({ error: 'Erro ao detalhar pedido' });
        }
    },

    // GET /api/pedidos/:id/observacoes — informações acrescentadas até a entrega. Mesmo acesso do detalhar.
    // `podeAdicionar` já considera permissão E bloqueio: a tela não recalcula.
    listarObservacoes: async (req, res) => {
        try {
            const pedido = await prisma.pedido.findUnique({
                where: { id: req.params.id },
                select: { ...observacaoSvc.SELECT_PEDIDO_BLOQUEIO, vendedorId: true, usuarioLancamentoId: true },
            });
            if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.', code: 'PEDIDO_NAO_ENCONTRADO' });
            const [quadro, mapa] = await Promise.all([
                prisma.deliveryStatus.findUnique({ where: { pedidoId: pedido.id }, select: { etapa: true } }),
                observacaoSvc.listarPorPedidos([pedido.id]),
            ]);
            const lista = mapa.get(pedido.id) || [];
            // Entregue/encerrado vem antes do limite (é o motivo que não se resolve)
            const bloqueio = observacaoSvc.avaliarBloqueio({ pedido, etapaDelivery: quadro?.etapa || null })
                || observacaoSvc.avaliarLimite(lista.length);
            res.json({
                observacoesAdicionais: lista,
                podeAdicionar: !bloqueio && observacaoSvc.podeAdicionar(req.user?.permissoes, req.user?.id, pedido),
                bloqueio,
                limiteCaracteres: observacaoSvc.LIMITE,
            });
        } catch (error) {
            console.error('Erro ao listar observações do pedido:', error);
            res.status(500).json({ error: 'Erro ao buscar as informações do pedido.' });
        }
    },

    // POST /api/pedidos/:id/observacoes { texto, idempotencyKey } — 201 gravou · 200 repetição.
    // Permissão: admin ou pedidos.edit; sem `clientes: 'todos'`, só no próprio pedido. Nada é enviado a ninguém.
    adicionarObservacao: async (req, res) => {
        try {
            const pedido = await prisma.pedido.findUnique({
                where: { id: req.params.id },
                select: { id: true, vendedorId: true, usuarioLancamentoId: true },
            });
            if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.', code: 'PEDIDO_NAO_ENCONTRADO' });
            if (!observacaoSvc.podeAdicionar(req.user?.permissoes, req.user?.id, pedido)) {
                return res.status(403).json({ error: 'Você não tem permissão para acrescentar informações neste pedido.', code: 'SEM_PERMISSAO' });
            }
            let nome = req.user.nome || null;
            if (!nome) {
                const v = await prisma.vendedor.findUnique({ where: { id: req.user.id }, select: { nome: true } });
                nome = v?.nome || req.user.login || null;
            }
            const r = await observacaoSvc.adicionar({
                alvo: { pedidoId: pedido.id },
                texto: req.body?.texto,
                origem: 'APP',
                autor: { id: req.user.id, nome },
                idempotencyKey: req.body?.idempotencyKey,
            });
            // Contrato do app: `gravado:true` nos dois casos (a informação ESTÁ gravada); o status diz se é repetição.
            res.status(r.gravado ? 201 : 200).json({
                gravado: true,
                observacao: observacaoSvc.serializar(r.observacao),
                observacoesAdicionais: r.observacoes.map(observacaoSvc.serializar),
            });
        } catch (error) {
            if (error.status) return res.status(error.status).json({ error: error.message, code: error.codigo });
            console.error('Erro ao acrescentar observação no pedido:', error);
            res.status(500).json({ error: 'Erro ao salvar a informação. Tente novamente.' });
        }
    },

    // GET /api/pedidos/:id/historico — linha do tempo do pedido (Fase 1: cadeia financeira).
    // Somente leitura. Mesmo acesso do detalhar (quem abre o pedido vê o histórico inteiro).
    historico: async (req, res) => {
        try {
            const pedidoHistorico = require('../services/pedidoHistoricoService');
            const historico = await pedidoHistorico.montar(req.params.id, req.user?.permissoes || {});
            if (!historico) return res.status(404).json({ error: 'Pedido não encontrado' });
            res.json(historico);
        } catch (error) {
            console.error('Erro ao montar histórico do pedido:', error);
            res.status(500).json({ error: 'Erro ao montar o histórico do pedido' });
        }
    },

    enviarWhatsapp: async (req, res) => {
        try {
            const webhookService = require('../services/webhookService');
            const result = await webhookService.notificarPedido(req.params.id, { forceManual: true });
            if (result.ok) {
                res.json({ ok: true });
            } else {
                res.status(400).json({ ok: false, motivo: result.motivo });
            }
        } catch (error) {
            console.error('Erro ao enviar WhatsApp:', error);
            res.status(500).json({ ok: false, motivo: error.message });
        }
    },

    marcarRevisado: async (req, res) => {
        try {
            const id = req.params.id;
            const pedidoAtualizado = await pedidoService.editar(id, { revisaoPendente: false });
            res.json({ message: 'Revisão concluída', revisaoPendente: pedidoAtualizado.revisaoPendente });
        } catch (error) {
            console.error('Erro ao marcar pedido como revisado:', error);
            res.status(500).json({ error: 'Erro ao marcar revisão' });
        }
    },

    obterUltimoPreco: async (req, res) => {
        try {
            const { clienteId, produtoId } = req.query;
            if (!clienteId || !produtoId) {
                return res.status(400).json({ error: 'clienteId e produtoId são obrigatórios' });
            }

            const ultimoPreco = await pedidoService.obterUltimoPreco(clienteId, produtoId);
            res.json(ultimoPreco || { msg: 'Nenhum histórico encontrado' });
        } catch (error) {
            console.error('Erro ao buscar último preço:', error);
            res.status(500).json({ error: 'Erro buscar histórico de preço' });
        }
    },

    historicoComprasCliente: async (req, res) => {
        try {
            const { clienteId } = req.query;
            if (!clienteId) {
                return res.status(400).json({ error: 'clienteId é obrigatório' });
            }
            const historico = await pedidoService.historicoComprasCliente(clienteId);
            res.json(historico);
        } catch (error) {
            console.error('Erro ao buscar histórico de compras:', error);
            res.status(500).json({ error: 'Erro ao buscar histórico de compras' });
        }
    },

    aprovarEspecial: async (req, res) => {
        try {
            const id = req.params.id;
            const permissoes = req.user?.permissoes || {};

            if (!permissoes.Pode_Aprovar_Especial && !permissoes.admin) {
                return res.status(403).json({ error: 'Você não tem permissão para aprovar pedidos especiais.' });
            }

            const pedido = await prisma.pedido.findUnique({
                where: { id },
                include: { itens: true, contaReceber: true }
            });
            if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.' });
            if (!pedido.especial) return res.status(400).json({ error: 'Este pedido não é especial.' });
            if (pedido.statusEnvio === 'RECEBIDO') return res.status(400).json({ error: 'Este pedido já foi aprovado.' });
            if (pedido.cancelado) return res.status(400).json({ error: 'Este pedido está cancelado e não pode ser aprovado.' });

            // Cadastro a corrigir (11/2026): aprovação HUMANA do especial não passa com CPF de nome único
            // (chave ligada; fail-open). Antes de qualquer escrita. A conversão automática por PIX recebido
            // NÃO passa por aqui (o dinheiro já entrou).
            await nomeCadastroSvc.exigirCadastroOk(pedido.clienteId, { acao: 'aprovar pedido especial' });

            // Trava de inadimplência (back de verdade): vendedor sem Pode_Vender_Inadimplente leva 403.
            const trava = await travaInadimplenciaAprovacao(req, res, pedido);
            if (trava.resposta) return;

            const pedidoAprovado = await prisma.$transaction(async (tx) => {
                const updated = await tx.pedido.update({
                    where: { id },
                    data: {
                        statusEnvio: 'RECEBIDO',
                        situacaoCA: 'FATURADO',
                        enviadoEm: new Date(),
                        ...(trava.obs ? { observacoes: `${pedido.observacoes || ''}${trava.obs}`.trim() } : {})
                    }
                });

                // Criar ContaReceber local se ainda não existe
                if (!pedido.contaReceber) {
                    const valorTotal = pedido.itens.reduce((s, i) => s + (i.valor * i.quantidade), 0);
                    const { gerarParcelasData } = require('../services/pedidoCalculos');
                    const parcelasData = gerarParcelasData({
                        valorTotal,
                        qtdParcelas: pedido.qtdParcelas,
                        intervaloDias: pedido.intervaloDias,
                        primeiroVencimento: pedido.primeiroVencimento,
                        dataVenda: pedido.dataVenda
                    });

                    await tx.contaReceber.create({
                        data: {
                            pedidoId: id,
                            clienteId: pedido.clienteId,
                            origem: 'ESPECIAL',
                            valorTotal: Math.round(valorTotal * 100) / 100,
                            status: 'ABERTO',
                            parcelas: { create: parcelasData }
                        }
                    });
                }

                return updated;
            }, { timeout: 20000, maxWait: 10000 });

            // Baixa de estoque do pedido aprovado (idempotente — não duplica se já baixou).
            // Fora da transação: falha aqui não desfaz a aprovação, só fica registrada no log.
            try {
                await estoqueService.faturarPedido(id, req.user?.id || null);
            } catch (eEstoque) {
                console.error(`[Especial] Falha ao baixar estoque do pedido ${id}:`, eEstoque.message);
            }

            res.json({ message: 'Pedido especial aprovado com sucesso.', pedido: pedidoAprovado });
        } catch (error) {
            if (nomeCadastroSvc.ehErroBloqueio(error)) return res.status(403).json(error.payload);
            console.error('Erro ao aprovar pedido especial:', error);
            res.status(500).json({ error: 'Erro ao aprovar pedido especial.' });
        }
    },

    reverterEspecial: async (req, res) => {
        try {
            const id = req.params.id;
            const permissoes = req.user?.permissoes || {};

            if (!permissoes.Pode_Reverter_Especial && !permissoes.admin) {
                return res.status(403).json({ error: 'Você não tem permissão para reverter pedidos especiais.' });
            }

            const pedido = await prisma.pedido.findUnique({
                where: { id },
                select: { especial: true, statusEnvio: true, situacaoCA: true, statusEntrega: true, devolucaoFinalizada: true },
            });
            if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.' });
            if (!pedido.especial) return res.status(400).json({ error: 'Este pedido não é especial.' });
            if (pedido.statusEnvio !== 'RECEBIDO') return res.status(400).json({ error: 'Pedido não está aprovado/faturado.' });
            // A devolução já voltou o estoque e acertou o título: reverter faria tudo de novo
            if (pedido.devolucaoFinalizada) {
                return res.status(400).json({ error: 'Não é possível reverter: este pedido tem devolução registrada. Se foi engano, reverta a devolução antes.' });
            }
            // Mercadoria que JÁ SAIU não volta por reversão de aprovação: reverter cancela
            // as parcelas e devolve o estoque. Antes, a baixa automática da entrega deixava
            // a conta QUITADO e era isso que barrava — sem a baixa automática, a trava tem
            // que ser explícita (senão especial entregue e ainda não conferido passa reto).
            if (['ENTREGUE', 'ENTREGUE_PARCIAL'].includes(pedido.statusEntrega)) {
                return res.status(400).json({
                    error: 'Não é possível reverter: este pedido já foi entregue. Para desfazer a entrega, use "Desfazer entrega" (Delivery/balcão) ou o estorno em Auditoria de Entregas; para anular a venda, registre a devolução.'
                });
            }

            // Dinheiro já recebido trava a reversão. Desde 08/2026 a baixa do especial
            // pode ser PARCIAL (parcela com parte do dinheiro registrada no ledger), e a
            // reversão CANCELA as parcelas — sem esta trava, dinheiro real sumiria do
            // contas a receber sem estorno. Conferimos as três pontas: status da conta,
            // status das parcelas e a existência de pagamento vivo (não estornado).
            const conta = await prisma.contaReceber.findFirst({
                where: { pedidoId: id },
                include: { parcelas: { select: { id: true, status: true } } }
            });
            if (conta && ['QUITADO', 'PARCIAL'].includes(conta.status)) {
                return res.status(400).json({ error: 'Não é possível reverter: a conta a receber já tem baixa (total ou parcial). Estorne a baixa em Contas a Receber primeiro.' });
            }
            if (conta?.parcelas?.some(p => ['PAGO', 'PARCIAL'].includes(p.status))) {
                return res.status(400).json({ error: 'Não é possível reverter: existem parcelas já pagas (total ou parcialmente). Estorne a baixa em Contas a Receber primeiro.' });
            }
            if (conta) {
                const ledgerVivo = await prisma.pagamentoParcela.count({
                    where: { parcelaId: { in: conta.parcelas.map(p => p.id) }, estornado: false }
                });
                if (ledgerVivo > 0) {
                    return res.status(400).json({ error: 'Não é possível reverter: há recebimento registrado neste título. Estorne a baixa em Contas a Receber primeiro.' });
                }
            }

            // Reverter pedido para ABERTO — só se ninguém entregou nem devolveu desde a checagem
            const revertido = await prisma.pedido.updateMany({
                where: { id, devolucaoFinalizada: false, statusEntrega: { notIn: ['ENTREGUE', 'ENTREGUE_PARCIAL'] } },
                data: {
                    statusEnvio: 'ABERTO',
                    situacaoCA: null,
                    enviadoEm: null
                }
            });
            if (revertido.count !== 1) {
                return res.status(409).json({ error: 'Não é possível reverter: o pedido foi entregue ou devolvido agora há pouco. Atualize a tela.' });
            }
            const pedidoRevertido = await prisma.pedido.findUnique({ where: { id } });

            // Devolver ao estoque o que a aprovação baixou (idempotente — credita só o saldo baixado)
            try {
                await estoqueService.cancelarPedido(id, {
                    motivo: 'CANCELAMENTO',
                    observacao: 'Estorno por reversão da aprovação (pedido especial)'
                });
            } catch (eEstoque) {
                console.error(`[Especial] Falha ao estornar estoque do pedido ${id}:`, eEstoque.message);
            }

            // Se tinha conta a receber, cancelar parcelas pendentes e atualizar status
            if (conta) {
                // Callback (não array): na forma de ARRAY o Prisma só aceita
                // `isolationLevel` — timeout/maxWait são ignorados em silêncio e a
                // transação volta a morrer nos 5s padrão com o banco lento em pico.
                await prisma.$transaction(async (tx) => {
                    await tx.parcela.updateMany({
                        where: { contaReceberId: conta.id, status: { notIn: ['PAGO', 'PARCIAL'] } },
                        data: { status: 'CANCELADO' }
                    });
                    await tx.contaReceber.update({
                        where: { id: conta.id },
                        data: { status: 'CANCELADO' }
                    });
                }, { timeout: 20000, maxWait: 10000 }); // banco compartilhado é lento em pico
            }

            // Registrar auditoria
            await prisma.auditLog.create({
                data: {
                    acao: 'REVERTER_ESPECIAL',
                    entidade: 'Pedido',
                    entidadeId: id,
                    detalhes: `Pedido especial revertido para ABERTO por ${req.user.nome || req.user.login}`,
                    usuarioId: req.user.id,
                    usuarioNome: req.user.nome || req.user.login || '-'
                }
            });

            res.json({ message: 'Pedido revertido para ABERTO com sucesso.', pedido: pedidoRevertido });
        } catch (error) {
            console.error('Erro ao reverter pedido especial:', error);
            res.status(500).json({ error: 'Erro ao reverter pedido especial.' });
        }
    },

    // Conversão MANUAL: especial → pedido com NF, em qualquer estágio (aberto ou
    // faturado) e com qualquer forma de recebimento. Mesmo motor da conversão por
    // PIX — é o MESMO registro que muda de aba (nada duplica; entrega/carga ficam).
    converterEspecial: async (req, res) => {
        try {
            const pedidoConversaoService = require('../services/pedidoConversaoService');
            const permissoes = req.user?.permissoes || {};
            if (!permissoes.Pode_Aprovar_Especial && !permissoes.admin) {
                return res.status(403).json({ error: 'Você não tem permissão para converter pedidos especiais.' });
            }

            // Trava de inadimplência: só a conversão HUMANA (a automática por PIX não passa por aqui).
            // Ignora a conta do próprio especial (já faturado, a parcela nasce vencida).
            const alvo = await prisma.pedido.findUnique({ where: { id: req.params.id }, select: { id: true, clienteId: true, observacoes: true, especial: true, nomeCondicaoPagamento: true } });
            // Cadastro a corrigir (11/2026): conversão HUMANA (gera NF-e) não passa com CPF de nome único
            // (chave ligada; fail-open). A conversão AUTOMÁTICA por PIX recebido nunca passa por este controller.
            if (alvo?.clienteId) await nomeCadastroSvc.exigirCadastroOk(alvo.clienteId, { acao: 'converter pedido especial' });
            // Condição que não permite pedido comum: recusa ANTES de qualquer pergunta de inadimplência.
            if (alvo?.especial && await pedidoConversaoService.condicaoBloqueiaConversao(alvo.nomeCondicaoPagamento)) {
                return res.status(409).json({ error: pedidoConversaoService.MSG_CONDICAO_BLOQUEADA(alvo.nomeCondicaoPagamento) });
            }
            let obsResp = '';
            if (alvo?.especial) {
                const trava = await travaInadimplenciaAprovacao(req, res, alvo);
                if (trava.resposta) return;
                obsResp = trava.obs;
            }

            const resultado = await pedidoConversaoService.converterManual(req.params.id, req.user?.id || null);

            // Quem assumiu a responsabilidade fica registrado nas observações (fora da conversão).
            if (obsResp) {
                try {
                    const atual = await prisma.pedido.findUnique({ where: { id: req.params.id }, select: { observacoes: true } });
                    await prisma.pedido.update({ where: { id: req.params.id }, data: { observacoes: `${atual?.observacoes || ''}${obsResp}`.trim() } });
                } catch (eObs) {
                    console.error('[Conversão] Falha ao gravar a observação de responsabilidade (conversão já efetivada):', eObs.message);
                }
            }

            // Auditoria fora da conversão (falha aqui não desfaz nada)
            try {
                await prisma.auditLog.create({
                    data: {
                        acao: 'CONVERTER_ESPECIAL',
                        entidade: 'Pedido',
                        entidadeId: req.params.id,
                        detalhes: `Especial ZZ#${resultado.numeroAntigo ?? '?'} convertido manualmente no pedido #${resultado.numeroNovo}`,
                        usuarioId: req.user.id,
                        usuarioNome: req.user.nome || req.user.login || '-'
                    }
                });
            } catch (eLog) {
                console.error('[Conversão] Falha no audit log (conversão já efetivada):', eLog.message);
            }

            res.json({
                message: `Pedido convertido: ZZ#${resultado.numeroAntigo ?? '?'} virou o pedido #${resultado.numeroNovo}. Ele segue para o faturamento e emissão da NF-e.`,
                ...resultado
            });
        } catch (error) {
            if (nomeCadastroSvc.ehErroBloqueio(error)) return res.status(403).json(error.payload);
            console.error('Erro ao converter pedido especial:', error);
            res.status(error.statusHttp || 400).json({ error: error.message || 'Erro ao converter pedido especial.' });
        }
    },

    aprovarBonificacao: async (req, res) => {
        try {
            const id = req.params.id;
            const permissoes = req.user?.permissoes || {};

            if (!permissoes.Pode_Aprovar_Bonificacao && !permissoes.admin) {
                return res.status(403).json({ error: 'Você não tem permissão para aprovar pedidos de bonificação.' });
            }

            const pedido = await prisma.pedido.findUnique({ where: { id }, select: { bonificacao: true, statusEnvio: true, clienteId: true, cancelado: true } });
            if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.' });
            if (!pedido.bonificacao) return res.status(400).json({ error: 'Este pedido não é uma bonificação.' });
            if (pedido.statusEnvio === 'RECEBIDO') return res.status(400).json({ error: 'Este pedido já foi aprovado.' });
            if (pedido.cancelado) return res.status(400).json({ error: 'Este pedido está cancelado e não pode ser aprovado.' });

            // Cadastro a corrigir (11/2026): aprovar a bonificação (que também libera a NF-e da BN# "com nota")
            // não passa com CPF de nome único (chave ligada; fail-open). Antes de qualquer escrita.
            await nomeCadastroSvc.exigirCadastroOk(pedido.clienteId, { acao: 'aprovar bonificação' });

            const pedidoAprovado = await prisma.pedido.update({
                where: { id },
                data: {
                    statusEnvio: 'RECEBIDO',
                    situacaoCA: 'FATURADO',
                    enviadoEm: new Date()
                }
            });

            // Baixa de estoque da bonificação aprovada (idempotente — não duplica se já baixou)
            try {
                await estoqueService.faturarPedido(id, req.user?.id || null);
            } catch (eEstoque) {
                console.error(`[Bonificação] Falha ao baixar estoque do pedido ${id}:`, eEstoque.message);
            }

            res.json({ message: 'Bonificação aprovada com sucesso.', pedido: pedidoAprovado });
        } catch (error) {
            if (nomeCadastroSvc.ehErroBloqueio(error)) return res.status(403).json(error.payload);
            console.error('Erro ao aprovar bonificação:', error);
            res.status(500).json({ error: 'Erro ao aprovar bonificação.' });
        }
    },

    /**
     * PATCH /api/pedidos/:id/nf-bonificacao  { nfBonificacao: boolean }
     * Corrige a escolha "com nota / sem nota" de uma BN# — enquanto a NF-e não saiu.
     *
     * Permissão: quem JÁ pode criar bonificação (admin || Pode_Criar_Bonificacao).
     * NENHUMA permissão nova (decisão do dono, 09/2026).
     */
    alterarNfBonificacao: async (req, res) => {
        try {
            const id = req.params.id;
            const permissoes = req.user?.permissoes || {};
            if (!permissoes.admin && !permissoes.Pode_Criar_Bonificacao) {
                return res.status(403).json({ error: 'Você não tem permissão para alterar a bonificação.' });
            }

            const { nfBonificacao } = req.body || {};
            if (typeof nfBonificacao !== 'boolean') {
                return res.status(400).json({ error: 'Informe se a bonificação sai com nota (true) ou sem nota (false).' });
            }

            const pedido = await prisma.pedido.findUnique({
                where: { id },
                select: {
                    id: true, numero: true, bonificacao: true, nfBonificacao: true, clienteId: true,
                    cancelado: true, statusEnvio: true, situacaoCA: true,
                    cliente: {
                        select: {
                            Nome: true, Documento: true, End_Logradouro: true, End_Numero: true,
                            End_Bairro: true, End_Cidade: true, End_Estado: true, End_CEP: true,
                        },
                    },
                },
            });
            if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.' });
            if (!pedido.bonificacao) return res.status(400).json({ error: 'Este pedido não é uma bonificação.' });

            // Bonificação cancelada/excluída não pode ser marcada "com nota": ela nunca vai
            // emitir (a emissão recusa pedido cancelado) e ficaria para sempre no chip
            // "Nota pendente", que existe justamente para não acumular pendência falsa.
            // Desmarcar ("sem nota") continua permitido — é limpar uma pendência, não criar.
            if (nfBonificacao === true) {
                if (pedido.cancelado) {
                    return res.status(400).json({ error: 'Esta bonificação está cancelada — não é possível marcá-la para sair com nota fiscal.' });
                }
                if (pedido.statusEnvio === 'EXCLUIDO' || ['CANCELADO', 'EXCLUIDO'].includes(pedido.situacaoCA)) {
                    return res.status(400).json({ error: 'Esta bonificação está excluída/cancelada — não é possível marcá-la para sair com nota fiscal.' });
                }
            }

            // Nota já viva = escolha congelada. O app não cancela NF-e: mudar a escolha
            // aqui deixaria uma nota autorizada órfã de justificativa.
            const focusNfeSvc = require('../services/focusNfeService');
            const ref = `nf-${focusNfeSvc.ambiente() === 'producao' ? 'p' : 'h'}-${id}`;
            const nota = await prisma.notaFiscalApp.findUnique({
                where: { ref },
                select: { status: true, numero: true },
            });
            if (nota && ['AUTORIZADO', 'PROCESSANDO'].includes(nota.status)) {
                return res.status(400).json({
                    error: nota.status === 'AUTORIZADO'
                        ? `Esta bonificação já tem NF-e autorizada${nota.numero ? ` nº ${nota.numero}` : ''} — não dá para mudar a escolha. O app não cancela NF-e.`
                        : 'A NF-e desta bonificação está sendo processada na SEFAZ — aguarde o retorno antes de mudar a escolha.',
                });
            }

            // Ligar para "com nota" exige cadastro fiscal completo (mesma regra da emissão)
            if (nfBonificacao === true) {
                const { camposFaltandoParaNota } = require('../utils/cadastroFiscal');
                const faltando = camposFaltandoParaNota(pedido.cliente);
                if (faltando.length) {
                    return res.status(400).json({
                        error: `Cliente "${pedido.cliente?.Nome}" não pode receber nota: falta ${faltando.join(', ')}.`,
                    });
                }
            }

            const atualizado = await prisma.pedido.update({
                where: { id },
                data: {
                    nfBonificacao,
                    nfBonificacaoDefinidaEm: new Date(),
                    nfBonificacaoDefinidaPorId: req.user.id,
                    nfBonificacaoDefinidaPorNome: req.user.nome || req.user.login || null,
                },
                select: {
                    id: true, nfBonificacao: true,
                    nfBonificacaoDefinidaPorNome: true, nfBonificacaoDefinidaEm: true,
                },
            });

            // Log FORA de qualquer transação e em try/catch próprio — falha de log nunca
            // desfaz a operação principal.
            try {
                await prisma.auditLog.create({
                    data: {
                        acao: 'NF_BONIFICACAO',
                        entidade: 'Pedido',
                        entidadeId: id,
                        detalhes: `BN#${pedido.numero ?? '?'}: escolha alterada de "${pedido.nfBonificacao ? 'com nota' : 'sem nota'}" para "${nfBonificacao ? 'com nota' : 'sem nota'}"`,
                        usuarioId: req.user.id,
                        usuarioNome: req.user.nome || req.user.login || '-',
                    },
                });
            } catch (logErr) {
                console.error('Falha ao registrar log da escolha de NF da bonificação (alteração já efetivada):', logErr.message);
            }

            res.json({ ok: true, pedido: atualizado });
        } catch (error) {
            console.error('Erro ao alterar escolha de NF da bonificação:', error);
            res.status(400).json({ error: error.message });
        }
    },

    reverterBonificacao: async (req, res) => {
        try {
            const id = req.params.id;
            const permissoes = req.user?.permissoes || {};

            if (!permissoes.Pode_Reverter_Bonificacao && !permissoes.admin) {
                return res.status(403).json({ error: 'Você não tem permissão para reverter bonificações.' });
            }

            const pedido = await prisma.pedido.findUnique({
                where: { id },
                select: { bonificacao: true, statusEnvio: true, embarqueId: true, nfBonificacao: true, numero: true, devolucaoFinalizada: true },
            });
            if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.' });
            if (!pedido.bonificacao) return res.status(400).json({ error: 'Este pedido não é uma bonificação.' });
            if (pedido.statusEnvio !== 'RECEBIDO') return res.status(400).json({ error: 'Bonificação não está aprovada/faturada.' });
            if (pedido.devolucaoFinalizada) {
                return res.status(400).json({ error: 'Não é possível reverter: esta bonificação tem devolução registrada. Se foi engano, reverta a devolução antes.' });
            }

            // Bonificação COM NOTA já autorizada (09/2026): NÃO bloqueia — quem reverte
            // pode ter motivo (mercadoria não saiu). Mas o app não cancela NF-e, então a
            // nota continua valendo na SEFAZ: exige confirmação explícita de quem reverte.
            const focusNfeSvc = require('../services/focusNfeService');
            const refNota = `nf-${focusNfeSvc.ambiente() === 'producao' ? 'p' : 'h'}-${id}`;
            const notaBonif = pedido.nfBonificacao
                ? await prisma.notaFiscalApp.findUnique({ where: { ref: refNota }, select: { status: true, numero: true } })
                : null;
            const temNotaAutorizada = notaBonif?.status === 'AUTORIZADO';
            if (temNotaAutorizada && req.body?.confirmarComNotaEmitida !== true) {
                return res.status(409).json({
                    error: `Esta bonificação tem NF-e autorizada nº ${notaBonif.numero ?? '?'}. O app não cancela NF-e — confirme apenas se a contabilidade já foi avisada.`,
                    exigeConfirmacao: true,
                    numeroNota: notaBonif.numero ?? null,
                });
            }

            // Entregue no Delivery/balcão: a mercadoria saiu — desfaça a entrega antes. A trava
            // na linha do pedido impede que a entrega seja gravada no meio da reversão.
            const pedidoRevertido = await prisma.$transaction(async (tx) => {
                await tx.pedido.updateMany({ where: { id }, data: { statusEnvio: 'ABERTO' } });
                const entregue = await tx.pedidoEntregaDireta.count({ where: { pedidoId: id, desfeitaEm: null } });
                if (entregue > 0) throw Object.assign(new Error('ENTREGA_SEM_CARGA'), { statusCode: 409 });
                return tx.pedido.update({
                    where: { id },
                    data: {
                        statusEnvio: 'ABERTO',
                        situacaoCA: null,
                        enviadoEm: null
                    }
                });
            }, { timeout: 20000, maxWait: 10000 });

            // Devolver ao estoque o que a aprovação baixou (idempotente — credita só o saldo baixado)
            try {
                await estoqueService.cancelarPedido(id, {
                    motivo: 'CANCELAMENTO',
                    observacao: 'Estorno por reversão da aprovação (bonificação)'
                });
            } catch (eEstoque) {
                console.error(`[Bonificação] Falha ao estornar estoque do pedido ${id}:`, eEstoque.message);
            }

            await prisma.auditLog.create({
                data: {
                    acao: 'REVERTER_BONIFICACAO',
                    entidade: 'Pedido',
                    entidadeId: id,
                    detalhes: `Bonificação revertida para ABERTO por ${req.user.nome || req.user.login}`
                        + (temNotaAutorizada ? ` — COM NF-e nº ${notaBonif.numero ?? '?'} JÁ AUTORIZADA (não cancelada pelo app; reversão confirmada pelo usuário)` : ''),
                    usuarioId: req.user.id,
                    usuarioNome: req.user.nome || req.user.login || '-'
                }
            });

            res.json({ message: 'Bonificação revertida para ABERTO com sucesso.', pedido: pedidoRevertido });
        } catch (error) {
            if (error.message === 'ENTREGA_SEM_CARGA') {
                return res.status(409).json({ error: 'Não é possível reverter: esta bonificação foi entregue pelo Delivery/balcão. Use "Desfazer entrega" antes.' });
            }
            console.error('Erro ao reverter bonificação:', error);
            res.status(500).json({ error: 'Erro ao reverter bonificação.' });
        }
    },

    relatorio: async (req, res) => {
        try {
            const { dataVendaDe, dataVendaAte, dataCriacaoDe, dataCriacaoAte, vendedorId, clienteId, statusEnvio, especial, situacaoCA, statusEntrega } = req.query;

            // Permissão: só admin ou quem pode ver todos os pedidos
            const permissoes = req.user?.permissoes || {};
            const podeVerTodos = permissoes.admin || permissoes.pedidos?.clientes === 'todos';

            const where = {};

            // Se não pode ver todos, restringe ao próprio vendedor
            if (!podeVerTodos) {
                where.vendedorId = req.user.id;
            } else if (vendedorId) {
                where.vendedorId = vendedorId;
            }

            if (clienteId) where.clienteId = clienteId;
            if (statusEnvio) where.statusEnvio = statusEnvio;
            if (situacaoCA) where.situacaoCA = situacaoCA;
            if (statusEntrega) where.statusEntrega = statusEntrega;

            if (especial === 'true') where.especial = true;
            else if (especial === 'false') where.especial = false;

            // Filtro de data de criação
            if (dataCriacaoDe || dataCriacaoAte) {
                where.createdAt = {};
                if (dataCriacaoDe) where.createdAt.gte = new Date(dataCriacaoDe + 'T00:00:00.000Z');
                if (dataCriacaoAte) where.createdAt.lte = new Date(dataCriacaoAte + 'T23:59:59.999Z');
            }

            // Filtro de data de venda/entrega
            if (dataVendaDe || dataVendaAte) {
                where.dataVenda = {};
                if (dataVendaDe) where.dataVenda.gte = new Date(dataVendaDe + 'T00:00:00.000Z');
                if (dataVendaAte) where.dataVenda.lte = new Date(dataVendaAte + 'T23:59:59.999Z');
            }

            // Excluir excluídos por padrão
            if (!statusEnvio) {
                where.statusEnvio = { not: 'EXCLUIDO' };
            }

            const pedidos = await prisma.pedido.findMany({
                where,
                include: {
                    cliente: { select: { Nome: true, NomeFantasia: true, Documento: true } },
                    vendedor: { select: { nome: true } },
                    itens: {
                        include: { produto: { select: { nome: true, codigo: true, categoria: true } } }
                    },
                    contaReceber: { select: { status: true, valorTotal: true } },
                    pagamentosReais: { select: { formaPagamentoNome: true, valor: true } }
                },
                orderBy: { dataVenda: 'desc' }
            });

            // Calcular totais
            const totalPedidos = pedidos.length;
            let valorTotalGeral = 0;
            let totalItens = 0;

            const pedidosFormatados = pedidos.map(p => {
                const valorTotal = p.itens.reduce((sum, item) => sum + Number(item.valor || 0) * Number(item.quantidade || 0), 0);
                const qtdItens = p.itens.reduce((sum, item) => sum + Number(item.quantidade || 0), 0);
                valorTotalGeral += valorTotal;
                totalItens += qtdItens;

                return {
                    id: p.id,
                    numero: p.numero,
                    createdAt: p.createdAt,
                    dataVenda: p.dataVenda,
                    clienteNome: p.cliente?.NomeFantasia || p.cliente?.Nome || '-',
                    ...camposNomeSaida(p.cliente),
                    clienteDocumento: p.cliente?.Documento || '-',
                    vendedorNome: p.vendedor?.nome || '-',
                    especial: p.especial,
                    statusEnvio: p.statusEnvio,
                    situacaoCA: p.situacaoCA,
                    statusEntrega: p.statusEntrega,
                    dataEntrega: p.dataEntrega || null,
                    observacaoEntrega: p.observacaoEntrega || null,
                    condicaoPagamento: p.nomeCondicaoPagamento || '-',
                    valorTotal,
                    qtdItens,
                    flexTotal: Number(p.flexTotal || 0),
                    contaReceberStatus: p.contaReceber?.status || null,
                    canalOrigem: p.canalOrigem || '-',
                    observacoes: p.observacoes || '',
                    pagamentosReais: (p.pagamentosReais || []).map(pg => ({
                        forma: pg.formaPagamentoNome,
                        valor: Number(pg.valor)
                    })),
                    itens: ordenarItensPorNome(p.itens).map(item => ({
                        produtoNome: item.produto?.nome || item.descricao || '-',
                        produtoCodigo: item.produto?.codigo || '-',
                        quantidade: Number(item.quantidade),
                        valor: Number(item.valor),
                        valorBase: Number(item.valorBase),
                        flexGerado: Number(item.flexGerado || 0),
                        emPromocao: item.emPromocao,
                        nomePromocao: item.nomePromocao || null
                    }))
                };
            });

            res.json({
                pedidos: pedidosFormatados,
                resumo: {
                    totalPedidos,
                    valorTotalGeral,
                    totalItens,
                    ticketMedio: totalPedidos > 0 ? valorTotalGeral / totalPedidos : 0
                }
            });
        } catch (error) {
            console.error('Erro ao gerar relatório:', error);
            res.status(500).json({ error: 'Erro ao gerar relatório' });
        }
    },

    relatorioFlex: async (req, res) => {
        try {
            const { dataDe, dataAte, vendedorId } = req.query;
            const permissoes = req.user?.permissoes || {};
            const podeVerTodos = permissoes.admin || permissoes.pedidos?.clientes === 'todos';

            const where = { statusEnvio: { not: 'EXCLUIDO' } };

            if (!podeVerTodos) {
                where.vendedorId = req.user.id;
            } else if (vendedorId) {
                where.vendedorId = vendedorId;
            }

            if (dataDe || dataAte) {
                where.createdAt = {};
                if (dataDe) where.createdAt.gte = new Date(dataDe + 'T00:00:00.000Z');
                if (dataAte) where.createdAt.lte = new Date(dataAte + 'T23:59:59.999Z');
            }

            // Só pedidos que usaram flex (flexTotal != 0)
            where.flexTotal = { not: 0 };

            const pedidos = await prisma.pedido.findMany({
                where,
                include: {
                    cliente: { select: { Nome: true, NomeFantasia: true } },
                    vendedor: { select: { id: true, nome: true, flexMensal: true, flexDisponivel: true } },
                    itens: { select: { valor: true, valorBase: true, flexGerado: true, quantidade: true, produto: { select: { nome: true, codigo: true } } } }
                },
                orderBy: { createdAt: 'desc' }
            });

            // Agrupar por vendedor
            const vendedoresMap = new Map();
            for (const p of pedidos) {
                const vid = p.vendedorId || 'SEM_VENDEDOR';
                if (!vendedoresMap.has(vid)) {
                    vendedoresMap.set(vid, {
                        vendedorId: vid,
                        vendedorNome: p.vendedor?.nome || 'Sem Vendedor',
                        flexMensal: Number(p.vendedor?.flexMensal || 0),
                        flexDisponivel: Number(p.vendedor?.flexDisponivel || 0),
                        flexNegativo: 0,
                        flexPositivo: 0,
                        qtdPedidosNegativo: 0,
                        qtdPedidosPositivo: 0,
                        pedidos: []
                    });
                }
                const v = vendedoresMap.get(vid);
                const ft = Number(p.flexTotal);
                if (ft < 0) { v.flexNegativo += ft; v.qtdPedidosNegativo++; }
                else { v.flexPositivo += ft; v.qtdPedidosPositivo++; }

                v.pedidos.push({
                    id: p.id,
                    numero: p.numero,
                    especial: p.especial,
                    createdAt: p.createdAt,
                    clienteNome: p.cliente?.NomeFantasia || p.cliente?.Nome || '-',
                    ...camposNomeSaida(p.cliente),
                    flexTotal: ft,
                    valorTotal: p.itens.reduce((s, i) => s + Number(i.valor) * Number(i.quantidade), 0),
                    itens: ordenarItensPorNome(p.itens).map(i => ({
                        produtoNome: i.produto?.nome || '-',
                        produtoCodigo: i.produto?.codigo || '-',
                        quantidade: Number(i.quantidade),
                        valor: Number(i.valor),
                        valorBase: Number(i.valorBase),
                        flexGerado: Number(i.flexGerado || 0)
                    }))
                });
            }

            // Buscar todos os vendedores para mostrar quem tem orçamento mesmo sem uso
            let vendedoresCompleto = Array.from(vendedoresMap.values());
            if (podeVerTodos && !vendedorId) {
                const todosVendedores = await prisma.vendedor.findMany({
                    where: { ativo: true },
                    select: { id: true, nome: true, flexMensal: true, flexDisponivel: true }
                });
                for (const v of todosVendedores) {
                    if (!vendedoresMap.has(v.id) && Number(v.flexMensal) > 0) {
                        vendedoresCompleto.push({
                            vendedorId: v.id,
                            vendedorNome: v.nome,
                            flexMensal: Number(v.flexMensal),
                            flexDisponivel: Number(v.flexDisponivel),
                            flexNegativo: 0,
                            flexPositivo: 0,
                            qtdPedidosNegativo: 0,
                            qtdPedidosPositivo: 0,
                            pedidos: []
                        });
                    }
                }
            }

            vendedoresCompleto.sort((a, b) => a.flexNegativo - b.flexNegativo);

            res.json({ vendedores: vendedoresCompleto });
        } catch (error) {
            console.error('Erro ao gerar relatório flex:', error);
            res.status(500).json({ error: 'Erro ao gerar relatório flex' });
        }
    },

    // Menus do Relatório de Vendas (valores distintos, no mesmo escopo de vendedor do relatório)
    relatorioVendasOpcoes: async (req, res) => {
        try {
            const permissoes = req.user?.permissoes || {};
            const podeVerTodos = permissoes.admin || permissoes.pedidos?.clientes === 'todos';
            const where = { statusEnvio: { not: 'EXCLUIDO' } };
            if (!podeVerTodos) where.vendedorId = req.user.id;

            // groupBy: o banco devolve só os valores distintos (nada de trazer todas as linhas)
            const [condRows, cidRows, catIdRows, tipoRows] = await Promise.all([
                prisma.pedido.groupBy({ by: ['nomeCondicaoPagamento'], where }),
                prisma.cliente.groupBy({ by: ['End_Cidade'], where: { pedidos: { some: where } } }),
                prisma.produto.groupBy({ by: ['categoriaProdutoId'], where: { itens: { some: { pedido: where } } } }),
                prisma.pedido.groupBy({ by: ['bonificacao', 'especial'], where })
            ]);
            const catIds = catIdRows.map(r => r.categoriaProdutoId).filter(Boolean);
            const cats = catIds.length ? await prisma.categoriaProduto.findMany({ where: { id: { in: catIds } }, select: { nome: true } }) : [];
            const catNomes = cats.map(c => c.nome || 'Sem categoria');
            if (catIdRows.some(r => !r.categoriaProdutoId)) catNomes.push('Sem categoria');
            const ordenar = (arr) => [...new Set(arr)].sort((a, b) => a.localeCompare(b, 'pt-BR'));
            res.json({
                cidades: ordenar(cidRows.map(r => r.End_Cidade || 'Não informada')),
                condicoes: ordenar(condRows.map(r => r.nomeCondicaoPagamento || 'Não informada')),
                categorias: ordenar(catNomes),
                tipos: ordenar(tipoRows.map(r => r.bonificacao ? 'Bonificação' : r.especial ? 'Especial' : 'Normal'))
            });
        } catch (error) {
            console.error('Erro ao listar opções do relatório de vendas:', error);
            res.status(500).json({ error: 'Erro ao listar opções do relatório de vendas.' });
        }
    },

    relatorioVendas: async (req, res) => {
        try {
            const { dataVendaDe, dataVendaAte, dataCriacaoDe, dataCriacaoAte, vendedorId, situacaoCA, excluirBonificacao } = req.query;

            // Filtros multi-seleção (lista separada por vírgula), aplicados no servidor
            const lista = (v) => (v ? String(v).split(',').map(x => x.trim()).filter(Boolean) : []);
            const norm = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
            const fClientes = lista(req.query.clienteId);
            const fCidades = new Set(lista(req.query.cidade).map(norm));
            const fTipos = new Set(lista(req.query.tipo).map(norm));
            const fCondicoes = new Set(lista(req.query.condicao).map(norm));
            const fCategorias = new Set(lista(req.query.categoria).map(norm));

            const permissoes = req.user?.permissoes || {};
            const podeVerTodos = permissoes.admin || permissoes.pedidos?.clientes === 'todos';

            const where = { statusEnvio: { not: 'EXCLUIDO' } };

            if (!podeVerTodos) {
                where.vendedorId = req.user.id;
            } else if (vendedorId) {
                where.vendedorId = vendedorId;
            }

            if (situacaoCA) where.situacaoCA = situacaoCA;
            if (excluirBonificacao === 'true') where.bonificacao = false;
            if (fClientes.length) where.clienteId = { in: fClientes };

            if (dataCriacaoDe || dataCriacaoAte) {
                where.createdAt = {};
                if (dataCriacaoDe) where.createdAt.gte = new Date(dataCriacaoDe + 'T00:00:00.000Z');
                if (dataCriacaoAte) where.createdAt.lte = new Date(dataCriacaoAte + 'T23:59:59.999Z');
            }

            if (dataVendaDe || dataVendaAte) {
                where.dataVenda = {};
                if (dataVendaDe) where.dataVenda.gte = new Date(dataVendaDe + 'T00:00:00.000Z');
                if (dataVendaAte) where.dataVenda.lte = new Date(dataVendaAte + 'T23:59:59.999Z');
            }

            let pedidos = await prisma.pedido.findMany({
                where,
                select: {
                    id: true,
                    numero: true,
                    dataVenda: true,
                    createdAt: true,
                    clienteId: true,
                    vendedorId: true,
                    nomeCondicaoPagamento: true,
                    bonificacao: true,
                    especial: true,
                    cliente: {
                        select: {
                            Nome: true, NomeFantasia: true, End_Cidade: true, End_Bairro: true,
                            indicacao: { select: { Nome: true, NomeFantasia: true } }
                        }
                    },
                    vendedor: { select: { nome: true, telefone: true } },
                    itens: {
                        select: {
                            id: true,
                            valor: true,
                            quantidade: true,
                            produto: { select: { id: true, nome: true, categoriaProduto: { select: { nome: true } } } }
                        }
                    }
                },
                orderBy: { dataVenda: 'desc' }
            });

            // Filtros de nível pedido (mesmos rótulos/fallbacks que a resposta devolve por linha)
            if (fCidades.size || fTipos.size || fCondicoes.size) {
                pedidos = pedidos.filter(p => {
                    const tipo = p.bonificacao ? 'Bonificação' : p.especial ? 'Especial' : 'Normal';
                    if (fTipos.size && !fTipos.has(norm(tipo))) return false;
                    if (fCidades.size && !fCidades.has(norm(p.cliente?.End_Cidade || 'Não informada'))) return false;
                    if (fCondicoes.size && !fCondicoes.has(norm(p.nomeCondicaoPagamento || 'Não informada'))) return false;
                    return true;
                });
            }
            // Categoria é por item: mantém só os itens da categoria e descarta pedidos sem nenhum
            if (fCategorias.size) {
                const catItem = (i) => i.produto?.categoriaProduto?.nome || 'Sem categoria';
                pedidos = pedidos
                    .map(p => ({ ...p, itens: p.itens.filter(i => fCategorias.has(norm(catItem(i)))) }))
                    .filter(p => p.itens.length > 0);
            }

            // Custo de produção por produto — usa a MESMA função oficial do PCP
            // (pcpReceitaService.calcularCusto), garantindo que o relatório bate com a tela
            // da receita. Ela resolve SUB recursivamente, pega o custo da MP em
            // Produto.custoManual (compras) → ItemPcp.custoUnitario, e aplica a perda
            // (custoPorUnidade = custoTotal / (rendimentoBase × (1 - perda%))).
            const produtoIds = [...new Set(
                pedidos.flatMap(p => p.itens.map(i => i.produto?.id).filter(Boolean))
            )];
            const custoPorProduto = {};
            if (produtoIds.length > 0) {
                const itensPcp = await prisma.itemPcp.findMany({
                    where: { produtoId: { in: produtoIds } },
                    select: { id: true, produtoId: true }
                });
                const agora = new Date();
                const receitas = await prisma.receita.findMany({
                    where: {
                        itemPcpId: { in: itensPcp.map(i => i.id) },
                        status: 'ativa',
                        dataInicioVigencia: { lte: agora },
                        OR: [{ dataFimVigencia: null }, { dataFimVigencia: { gte: agora } }]
                    },
                    orderBy: { versao: 'desc' },
                    select: { id: true, itemPcpId: true }
                });
                const receitaPorItem = {}; // itemPcpId -> receitaId (ativa mais recente)
                receitas.forEach(r => { if (!receitaPorItem[r.itemPcpId]) receitaPorItem[r.itemPcpId] = r.id; });

                // calcula o custo por unidade de cada receita (em lotes p/ não esgotar conexões)
                const recipeIds = [...new Set(Object.values(receitaPorItem))];
                const custoPorReceita = {};
                const LOTE = 8;
                for (let i = 0; i < recipeIds.length; i += LOTE) {
                    const lote = recipeIds.slice(i, i + LOTE);
                    await Promise.all(lote.map(async (rid) => {
                        try {
                            const c = await pcpReceitaService.calcularCusto(rid);
                            custoPorReceita[rid] = (c && c.custoPorUnidade != null) ? Number(c.custoPorUnidade) : null;
                        } catch {
                            custoPorReceita[rid] = null;
                        }
                    }));
                }

                itensPcp.forEach(ip => {
                    const rid = receitaPorItem[ip.id];
                    if (!rid) return;
                    const c = custoPorReceita[rid];
                    if (c != null && c > 0) custoPorProduto[ip.produtoId] = c;
                });
            }

            let totalGeral = 0;
            const registros = [];
            const pedidosIds = new Set();
            pedidos.forEach(p => {
                pedidosIds.add(p.id);
                const tipo = p.bonificacao ? 'Bonificação' : p.especial ? 'Especial' : 'Normal';
                const base = {
                    pedidoId: p.id,
                    numero: p.numero,
                    dataVenda: p.dataVenda ? p.dataVenda.toISOString().split('T')[0] : null,
                    dataCriacao: p.createdAt ? p.createdAt.toISOString().split('T')[0] : null,
                    clienteNome: p.cliente?.NomeFantasia || p.cliente?.Nome || '-',
                    ...camposNomeSaida(p.cliente),
                    nomeCondicaoPagamento: p.nomeCondicaoPagamento || 'Não informada',
                    tipo,
                    cidade: p.cliente?.End_Cidade || 'Não informada',
                    bairro: p.cliente?.End_Bairro || 'Não informado',
                    indicacao: p.cliente?.indicacao?.NomeFantasia || p.cliente?.indicacao?.Nome || '',
                    vendedorNome: p.vendedor?.nome || '-',
                    vendedorTelefone: p.vendedor?.telefone || ''
                };
                if (p.itens.length === 0) {
                    registros.push({ ...base, id: p.id, produto: '-', categoriaComercial: 'Sem categoria', quantidade: 0, valorUnit: 0, valorTotal: 0, precoCusto: null, custoTotal: null });
                } else {
                    p.itens.forEach(item => {
                        const valorUnit = Number(item.valor || 0);
                        const quantidade = Number(item.quantidade || 0);
                        const valorTotal = valorUnit * quantidade;
                        totalGeral += valorTotal;
                        const precoCusto = custoPorProduto[item.produto?.id] ?? null;
                        registros.push({
                            ...base,
                            id: `${p.id}-${item.id}`,
                            produto: item.produto?.nome || '-',
                            categoriaComercial: item.produto?.categoriaProduto?.nome || 'Sem categoria',
                            quantidade,
                            valorUnit,
                            valorTotal,
                            precoCusto,
                            custoTotal: precoCusto != null ? precoCusto * quantidade : null
                        });
                    });
                }
            });

            res.json({
                resumo: {
                    totalPedidos: pedidosIds.size,
                    valorTotalGeral: totalGeral,
                    ticketMedio: pedidosIds.size > 0 ? totalGeral / pedidosIds.size : 0
                },
                pedidos: registros
            });
        } catch (error) {
            console.error('Erro ao gerar relatório de vendas:', error);
            res.status(500).json({ error: 'Erro ao gerar relatório de vendas.' });
        }
    },

    excluir: async (req, res) => {
        try {
            const id = req.params.id;
            const permissoes = req.user?.permissoes || {};

            // Buscar pedido para verificar se é especial
            const pedido = await pedidoService.detalhar(id);
            if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.' });

            // Verificar permissão específica
            if (pedido.especial) {
                if (!permissoes.Pode_Excluir_Especial && !permissoes.admin) {
                    return res.status(403).json({ error: 'Você não tem permissão para excluir pedidos especiais.' });
                }
            } else {
                if (!permissoes.Pode_Excluir_Pedido && !permissoes.admin) {
                    return res.status(403).json({ error: 'Você não tem permissão para excluir pedidos.' });
                }
            }

            const deletado = await pedidoService.excluir(id, { usuario: req.user?.id ? { id: req.user.id, nome: req.user.nome || null } : undefined });
            res.json({ message: 'Pedido excluído com sucesso', id: deletado.id });
        } catch (error) {
            console.error('Erro ao excluir pedido:', error);
            res.status(400).json({ error: error.message });
        }
    },

    // Cancelar pedido: a venda não vai acontecer, mas o registro fica no histórico.
    // Some da fila de faturamento/NF e trava a emissão da nota. Mesma permissão da exclusão
    // (quem pode apagar o pedido pode cancelá-lo) — o cancelamento é a opção menos destrutiva.
    cancelar: async (req, res) => {
        try {
            const id = req.params.id;
            const permissoes = req.user?.permissoes || {};
            const motivo = (req.body?.motivo || '').trim();

            const pedido = await prisma.pedido.findUnique({
                where: { id },
                select: { id: true, numero: true, especial: true, bonificacao: true }
            });
            if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.' });

            const podeCancelar = permissoes.admin || (
                pedido.bonificacao ? permissoes.Pode_Excluir_Bonificacao
                    : pedido.especial ? permissoes.Pode_Excluir_Especial
                        : permissoes.Pode_Excluir_Pedido
            );
            if (!podeCancelar) {
                return res.status(403).json({ error: 'Você não tem permissão para cancelar pedidos.' });
            }

            const cancelado = await pedidoService.cancelar(id, {
                motivo,
                usuarioId: req.user?.id || null,
                usuarioNome: req.user?.nome || req.user?.login || null,
            });

            // Auditoria fora do fluxo crítico — log lento não pode derrubar o cancelamento
            try {
                await prisma.auditLog.create({
                    data: {
                        acao: 'CANCELAR_PEDIDO',
                        entidade: 'Pedido',
                        entidadeId: id,
                        detalhes: `Pedido #${pedido.numero || id} cancelado por ${req.user?.nome || req.user?.login || '-'}${motivo ? ` — motivo: ${motivo}` : ''}`,
                        usuarioId: req.user?.id,
                        usuarioNome: req.user?.nome || req.user?.login || '-'
                    }
                });
            } catch (logErr) {
                console.error('Falha no log de cancelamento (pedido já cancelado):', logErr.message);
            }

            res.json({ message: 'Pedido cancelado com sucesso.', pedido: cancelado });
        } catch (error) {
            console.error('Erro ao cancelar pedido:', error);
            res.status(400).json({ error: error.message });
        }
    },

    reatribuirVendedor: async (req, res) => {
        try {
            const id = req.params.id;
            const { vendedorId } = req.body;

            const permissoes = req.user?.permissoes || {};
            if (!permissoes.admin && !permissoes.Pode_Reatribuir_Vendedor) {
                return res.status(403).json({ error: 'Você não tem permissão para reatribuir vendedor de pedidos.' });
            }

            if (!vendedorId || typeof vendedorId !== 'string') {
                return res.status(400).json({ error: 'vendedorId é obrigatório.' });
            }

            const pedido = await prisma.pedido.findUnique({ where: { id }, select: { id: true, vendedorId: true } });
            if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.' });

            const novoVendedor = await prisma.vendedor.findUnique({ where: { id: vendedorId }, select: { id: true, nome: true } });
            if (!novoVendedor) return res.status(400).json({ error: 'Vendedor destino inválido.' });

            const atualizado = await prisma.pedido.update({
                where: { id },
                data: { vendedorId },
                include: { vendedor: { select: { id: true, nome: true } } }
            });

            console.log(`[Pedido ${id}] Vendedor reatribuído de ${pedido.vendedorId || 'NULL'} → ${vendedorId} por ${req.user?.id} (${req.user?.nome || ''})`);

            res.json({ message: 'Vendedor reatribuído com sucesso.', pedido: atualizado });
        } catch (error) {
            console.error('Erro ao reatribuir vendedor:', error);
            res.status(500).json({ error: 'Erro ao reatribuir vendedor.' });
        }
    },

    consultarCA: async (req, res) => {
        try {
            const id = req.params.id;
            const pedido = await prisma.pedido.findUnique({ where: { id } });
            if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado' });
            if (!pedido.idVendaContaAzul) {
                return res.status(400).json({ error: 'Pedido sem venda de faturamento antigo vinculada.' });
            }

            const token = await contaAzulService.getAccessToken();
            const url = `https://api-v2.contaazul.com/v1/venda/${pedido.idVendaContaAzul}`;
            const resCA = await axios.get(url, { headers: { Authorization: `Bearer ${token}` } });
            const vendaObj = resCA.data?.venda || resCA.data;
            const situacaoRaw = vendaObj?.situacao;
            let situacaoNome = (typeof situacaoRaw === 'object' ? situacaoRaw?.nome : situacaoRaw) || vendaObj?.status || null;
            const temParcelas = Array.isArray(vendaObj?.parcelas) && vendaObj.parcelas.length > 0;
            if (situacaoNome === 'APROVADO' && temParcelas) situacaoNome = 'FATURADO';
            // CA sinaliza exclusão via venda.status (top-level) = "CANCELADO", mesmo que venda.situacao.nome continue "APROVADO"
            if (vendaObj?.status === 'CANCELADO') situacaoNome = 'CANCELADO';

            const data = { contaAzulUpdatedAt: new Date() };
            let statusEnvioFinal = pedido.statusEnvio;
            // Entrega sem carga que está no caixa de alguém não é apagada por esta consulta
            const temEntregaNoCaixa = await prisma.pedidoEntregaDireta.count({ where: { pedidoId: id, desfeitaEm: null } }) > 0;
            if (!situacaoNome || situacaoNome === 'CANCELADO') {
                data.statusEnvio = 'EXCLUIDO';
                data.situacaoCA = situacaoNome || 'EXCLUIDO';
                data.revisaoPendente = true;
                data.embarqueId = null;
                if (!temEntregaNoCaixa) {
                    data.statusEntrega = 'PENDENTE';
                    data.dataEntrega = null;
                }
                statusEnvioFinal = 'EXCLUIDO';
            } else if (situacaoNome !== pedido.situacaoCA) {
                data.situacaoCA = situacaoNome;
            }

            const atualizado = await prisma.pedido.update({ where: { id }, data });

            if (situacaoNome === 'FATURADO' && pedido.situacaoCA !== 'FATURADO') {
                try { await estoqueService.faturarPedido(id); } catch (e) {
                    console.error(`[consultarCA] Erro ao faturar estoque pedido ${id}:`, e.message);
                }
            }
            if (statusEnvioFinal === 'EXCLUIDO' && pedido.statusEnvio === 'RECEBIDO') {
                try { await estoqueService.cancelarPedido(id); } catch (e) {
                    console.error(`[consultarCA] Erro ao estornar estoque pedido ${id}:`, e.message);
                }
            }

            // Atualiza o check da pílula CA (tem boleto no Conta Azul?) — melhor esforço
            let caBoletoStatus = atualizado.caBoletoStatus;
            if (situacaoNome === 'FATURADO' && !pedido.especial && !pedido.bonificacao) {
                try {
                    const cliente = await prisma.cliente.findUnique({
                        where: { UUID: pedido.clienteId }, select: { UUID: true }
                    });
                    const dataVendaStr = new Date(pedido.dataVenda).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
                    const boletos = await contaAzulService.buscarBoletosDaVenda(cliente.UUID, pedido.idVendaContaAzul, dataVendaStr);
                    caBoletoStatus = boletos.length === 0 ? 'SEM' : (boletos.every(b => b.pago) ? 'PAGO' : 'PENDENTE');
                    await prisma.pedido.update({
                        where: { id },
                        data: { caBoletoStatus, caBoletoVerificado: new Date() }
                    });
                } catch (e) {
                    console.warn(`[consultarCA] Falha ao checar boleto do CA (pedido ${id}):`, e.message);
                }
            }

            res.json({
                message: `Situação atualizada: ${situacaoNome || 'EXCLUIDO'}`,
                situacaoCA: atualizado.situacaoCA,
                statusEnvio: atualizado.statusEnvio,
                caBoletoStatus,
            });
        } catch (error) {
            const status = error.response?.status;
            // 404 = excluído definitivamente | 400 = ID V1 legado rejeitado pelo CA (tratamos como excluído, igual garbage collector)
            if (status === 404 || status === 400) {
                try {
                    const pedidoAtual = await prisma.pedido.findUnique({
                        where: { id: req.params.id },
                        select: { statusEnvio: true, embarqueId: true }
                    });
                    const temEntregaNoCaixa = await prisma.pedidoEntregaDireta.count({ where: { pedidoId: req.params.id, desfeitaEm: null } }) > 0;
                    await prisma.pedido.update({
                        where: { id: req.params.id },
                        data: {
                            statusEnvio: 'EXCLUIDO',
                            situacaoCA: 'EXCLUIDO',
                            revisaoPendente: true,
                            embarqueId: null,
                            ...(temEntregaNoCaixa ? {} : { statusEntrega: 'PENDENTE', dataEntrega: null }),
                            contaAzulUpdatedAt: new Date()
                        }
                    });
                    if (pedidoAtual?.statusEnvio === 'RECEBIDO') {
                        try { await estoqueService.cancelarPedido(req.params.id); } catch (e) {
                            console.error(`[consultarCA ${status}] Erro estorno:`, e.message);
                        }
                    }
                } catch (_) { }
                return res.json({ message: 'Pedido não existe mais no faturamento antigo — marcado como EXCLUIDO.', situacaoCA: 'EXCLUIDO', statusEnvio: 'EXCLUIDO' });
            }
            console.error('Erro ao consultar CA:', error.message);
            res.status(500).json({ error: error.message || 'Erro ao consultar faturamento antigo' });
        }
    },

    registrarImpressao: async (req, res) => {
        try {
            const id = req.params.id;
            const pedido = await prisma.pedido.update({
                where: { id },
                data: { impressoEm: new Date() }
            });
            res.json({ message: 'Impressão registrada com sucesso', impressoEm: pedido.impressoEm });
        } catch (error) {
            console.error('Erro ao registrar impressão:', error);
            res.status(500).json({ error: 'Erro ao registrar impressão' });
        }
    },

    // Pedidos criados ontem com entrega para hoje que ainda não foram faturados
    pendenteFaturamento: async (req, res) => {
        try {
            const hoje = new Date();
            hoje.setHours(0, 0, 0, 0);

            const hojeFim = new Date(hoje);
            hojeFim.setHours(23, 59, 59, 999);

            const pedidos = await prisma.pedido.findMany({
                where: {
                    dataVenda: { gte: hoje, lte: hojeFim },
                    bonificacao: false,
                    cancelado: false, // pedido cancelado não cobra faturamento
                    AND: [
                        // situacaoCA != FATURADO incluindo nulls (NULL != 'FATURADO' é NULL/falsy em SQL)
                        { OR: [{ situacaoCA: null }, { situacaoCA: { not: 'FATURADO' } }] },
                        {
                            OR: [
                                // Pedidos normais: no pipeline de envio ao CA
                                { especial: false, statusEnvio: { in: ['RECEBIDO', 'ENVIAR', 'SINCRONIZANDO'] } },
                                // Pedidos especiais: ABERTO ou ENVIAR, não entregues
                                { especial: true, statusEntrega: { not: 'ENTREGUE' } }
                            ]
                        }
                    ]
                },
                select: {
                    id: true,
                    numero: true,
                    situacaoCA: true,
                    especial: true,
                    cliente: { select: { Nome: true } },
                    vendedor: { select: { nome: true } }
                },
                orderBy: { createdAt: 'asc' }
            });

            res.json({ total: pedidos.length, pedidos });
        } catch (error) {
            console.error('Erro ao buscar pedidos pendentes de faturamento:', error);
            res.status(500).json({ error: 'Erro ao buscar pedidos pendentes de faturamento' });
        }
    },

    // ── NF-e / DANFE ──────────────────────────────────────────────
    // Localiza a NF-e da venda no CA varrendo janelas de 7 dias (a API exige
    // range curto de datas; ranges longos devolvem 500). Cacheia a chave no
    // pedido para as próximas consultas serem instantâneas.
    _localizarNotaFiscal: async (pedido) => {
        // NF-e emitida pelo PRÓPRIO APP (Focus NFe) tem prioridade — desde 07/2026 o CA
        // não emite mais. O XML dela vem da Focus, não da API do CA.
        const emissaoApp = require('../services/focusNfeEmissaoService');
        const notaApp = await emissaoApp.notaAutorizadaDoPedido(pedido.id);
        if (notaApp) {
            return { chave_acesso: notaApp.chave, numero_nota: notaApp.numero, status: 'EMITIDA', origem: 'APP', caminhoXml: notaApp.caminhoXml, notaAppId: notaApp.id };
        }
        if (pedido.nfeChave) {
            return { chave_acesso: pedido.nfeChave, numero_nota: pedido.nfeNumero, status: 'EMITIDA', cache: true };
        }
        if (!pedido.idVendaContaAzul) {
            const e = new Error(await pedidoController._motivoSemNota(pedido));
            e.statusCode = 400;
            throw e;
        }

        const fmt = (d) => d.toISOString().split('T')[0];
        const base = pedido.enviadoEm || pedido.dataVenda || pedido.createdAt || new Date();
        let ini = new Date(base);
        ini.setDate(ini.getDate() - 1);
        // data_final da API se comporta como EXCLUSIVA (nota de hoje só aparece com
        // data_final = amanhã) — por isso o limite vai um dia além de hoje.
        const limite = new Date(Date.now() + 24 * 3600 * 1000);
        let nota = null;
        for (let i = 0; i < 12 && ini <= limite && !nota; i++) {
            const fim = new Date(Math.min(ini.getTime() + 6 * 24 * 3600 * 1000, limite.getTime()));
            const itens = await contaAzulService.listarNotasFiscais({
                dataInicial: fmt(ini),
                dataFinal: fmt(fim),
                idVenda: pedido.idVendaContaAzul
            });
            nota = itens.find(n => ['EMITIDA', 'CORRIGIDA COM SUCESSO'].includes(n.status)) || itens[0] || null;
            ini = new Date(fim.getTime() + 24 * 3600 * 1000);
        }
        if (!nota) {
            const e = new Error('NF-e não encontrada — a nota pode ainda não ter sido emitida.');
            e.statusCode = 404;
            throw e;
        }
        await prisma.pedido.update({
            where: { id: pedido.id },
            data: { nfeChave: nota.chave_acesso, nfeNumero: nota.numero_nota, nfeConsultadoEm: new Date() }
        }).catch(() => { /* cache é melhor esforço */ });
        return nota;
    },

    // "Nota fiscal recusada pela SEFAZ: <motivo>. A nota não foi emitida." (motivo limpo, sem "Rejeicao:" repetido)
    _textoNotaRecusada: (nota) => {
        const cat = require('../config/historicoCatalogo');
        const verbo = nota.status === 'DENEGADO' ? 'denegada' : 'recusada';
        const motivo = (cat.mensagemSefazLegivel(nota.mensagemSefaz) || 'motivo não informado.').replace(/\.$/, '');
        return `Nota fiscal ${verbo} pela SEFAZ: ${motivo}. A nota não foi emitida.`;
    },

    // Motivo (texto) se a nota do APP deste pedido, no ambiente atual, está recusada/denegada; senão null.
    // Só leitura. NÃO entra em `_localizarNotaFiscal` de propósito: a emissão (focusNfeEmissaoService) usa aquele
    // método e trata 400 como "pode emitir" — mudar lá pularia a conferência anti-nota-em-dobro no Conta Azul.
    _motivoNotaAppRecusada: async (pedido) => {
        try {
            const focusNfeSvc = require('../services/focusNfeService');
            const ref = `nf-${focusNfeSvc.ambiente() === 'producao' ? 'p' : 'h'}-${pedido.id}`;
            const nota = await prisma.notaFiscalApp.findUnique({ where: { ref }, select: { status: true, mensagemSefaz: true } });
            return ['ERRO', 'DENEGADO'].includes(nota?.status) ? pedidoController._textoNotaRecusada(nota) : null;
        } catch (e) {
            console.error('[DANFE] Falha ao ler o estado da nota (segue o fluxo normal):', e.message);
            return null;
        }
    },

    // PURA: dada a `situacaoFiscal` (resumo do servidor), diz se o DANFE deve ser barrado e com qual mensagem.
    // `textoRecusada` = texto já montado da nota do app recusada (ou null → monta pelo motivo da decisão).
    // Devolve { status, error } ou null (null = segue o fluxo normal de buscar a nota).
    _respostaDanfePorSituacao: (sf, textoRecusada = null) => {
        if (!sf) return null;
        if (sf.situacao === 'RECUSADA') {
            const motivo = String(sf.mensagem || 'motivo não informado.').replace(/\.$/, '');
            return { status: 400, error: textoRecusada || `Nota fiscal recusada pela SEFAZ: ${motivo}. A nota não foi emitida.` };
        }
        if (sf.situacao === 'CANCELADA') {
            return { status: 400, error: 'A nota fiscal deste pedido foi cancelada na SEFAZ. Não há DANFE válido.' };
        }
        if (sf.situacao === 'NAO_SE_APLICA' && sf.motivoNeutro) {
            const motivo = String(sf.motivoNeutro).replace(/\.$/, '');
            return { status: 400, error: `Este pedido não tem nota fiscal emitida (${motivo}).` };
        }
        return null;
    },

    // Só leitura: calcula a decisão fiscal do servidor para este pedido e devolve a resposta de barragem (ou null).
    // Se a decisão falhar por qualquer motivo, null → cai no fluxo antigo.
    _respostaDanfeFiscal: async (pedido) => {
        try {
            const { situacaoFiscalResumida } = require('../services/pedidoHistoricoService');
            const completo = await prisma.pedido.findUnique({
                where: { id: pedido.id },
                include: {
                    notasFiscaisApp: { select: { id: true, ref: true, tipo: true, status: true, numero: true, chave: true, ambiente: true, atualizadoEm: true, mensagemSefaz: true } },
                    devolucoes: { select: { status: true, escopo: true } }
                }
            });
            const sf = situacaoFiscalResumida(completo || pedido);
            const textoRecusada = sf.situacao === 'RECUSADA' ? await pedidoController._motivoNotaAppRecusada(pedido) : null;
            return pedidoController._respostaDanfePorSituacao(sf, textoRecusada);
        } catch (e) {
            console.error('[DANFE] Falha ao decidir a situação fiscal (segue o fluxo normal):', e.message);
            return null;
        }
    },

    // Texto leigo de "por que este pedido não tem DANFE" (quem lê é a equipe, na tela)
    _motivoSemNota: async (pedido) => {
        if (pedido.especial) return 'Pedido especial não tem nota fiscal.';
        try {
            const focusNfeSvc = require('../services/focusNfeService');
            const ref = `nf-${focusNfeSvc.ambiente() === 'producao' ? 'p' : 'h'}-${pedido.id}`;
            const nota = await prisma.notaFiscalApp.findUnique({ where: { ref }, select: { status: true, mensagemSefaz: true } });
            if (nota?.status === 'PROCESSANDO') {
                return 'A nota fiscal deste pedido está em processamento na SEFAZ. Tente de novo em alguns minutos.';
            }
            if (['ERRO', 'DENEGADO'].includes(nota?.status)) {
                return pedidoController._textoNotaRecusada(nota);
            }
        } catch (e) {
            console.error('[DANFE] Falha ao ler o estado da nota (segue com a mensagem geral):', e.message);
        }
        return 'Este pedido ainda não tem nota fiscal emitida.';
    },

    // GET /:id/nota-fiscal — número/chave da NF-e emitida no CA
    buscarNotaFiscal: async (req, res) => {
        try {
            const pedido = await prisma.pedido.findUnique({ where: { id: req.params.id } });
            if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado' });
            const nota = await pedidoController._localizarNotaFiscal(pedido);
            res.json({
                numero: nota.numero_nota,
                chave: nota.chave_acesso,
                status: nota.status || 'EMITIDA',
                dataEmissao: nota.data_emissao || null
            });
        } catch (e) {
            res.status(e.statusCode || 500).json({ error: e.message });
        }
    },

    // GET /:id/danfe — PDF da DANFE gerado no app a partir do XML autorizado (API do CA)
    baixarDanfe: async (req, res) => {
        try {
            const pedido = await prisma.pedido.findUnique({ where: { id: req.params.id } });
            if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado' });
            // A resposta do DANFE segue a MESMA decisão fiscal da tela/histórico (situacaoFiscalResumida): nota recusada,
            // cancelada ou pedido que não precisa de nota respondem com o motivo ANTES de tentar o Conta Azul
            // (senão o usuário via "sessão com a Conta Azul expirou"). AUTORIZADA e demais casos seguem o fluxo de sempre.
            const barrado = await pedidoController._respostaDanfeFiscal(pedido);
            if (barrado) return res.status(barrado.status).json({ error: barrado.error });
            const nota = await pedidoController._localizarNotaFiscal(pedido);
            // Nota do app (NT 2026.010): DANFE oficial da Focus PRIMEIRO — vem do cache em disco, sem precisar do XML nem da
            // Focus no ar. Só se não houver PDF oficial é que busca o XML e cai no gerador próprio, abaixo.
            if (nota.origem === 'APP') {
                const oficial = await require('../services/danfePdfService').danfeOficialFocus({ chave: nota.chave_acesso, notaAppId: nota.notaAppId });
                if (oficial.pdf) {
                    res.setHeader('Content-Type', 'application/pdf');
                    res.setHeader('Content-Disposition', `inline; filename="danfe-nf-${nota.numero_nota || pedido.numero || 'pedido'}.pdf"`);
                    return res.send(oficial.pdf);
                }
            }
            let xml;
            if (nota.origem === 'APP') {
                // Nota emitida pelo app: XML vem da Focus (com cache local em uploads)
                const xmlNfeService = require('../services/xmlNfeService');
                xml = await xmlNfeService.obterXmlNotaApp(nota.notaAppId);
            } else {
                // Nota antiga do CA: arquivo local baixado (backup) ou API do CA como último recurso
                const xmlNfeService = require('../services/xmlNfeService');
                xml = await xmlNfeService.obterXmlNotaCA(nota.chave_acesso);
            }
            const { gerarPDF } = require('@alexssmusica/node-pdf-nfe');
            // Logo da Hardt no quadro do emitente (permitido pelo MOC, item 3.1.3)
            const path = require('path');
            const fs = require('fs');
            const pathLogo = path.join(__dirname, '../assets/logo-danfe.png');
            const doc = await gerarPDF(xml, fs.existsSync(pathLogo) ? { pathLogo } : {});
            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', `inline; filename="danfe-nf-${nota.numero_nota || pedido.numero || 'pedido'}.pdf"`);
            doc.pipe(res);
        } catch (e) {
            console.error('Erro ao gerar DANFE:', e.message);
            res.status(e.statusCode || 500).json({ error: e.message || 'Erro ao gerar a DANFE.' });
        }
    },

    buscarCobrancasCA: async (req, res) => {
        try {
            const id = req.params.id;
            const pedido = await prisma.pedido.findUnique({
                where: { id },
                include: { cliente: { select: { UUID: true } } }
            });
            if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado' });
            if (!pedido.idVendaContaAzul) return res.status(400).json({ error: 'Pedido sem venda de faturamento antigo vinculada' });

            const clienteCAId = pedido.cliente?.UUID;
            if (!clienteCAId) return res.status(400).json({ error: 'Cliente sem vínculo de faturamento antigo' });

            const dataVendaStr = new Date(pedido.dataVenda).toISOString().split('T')[0];
            const parcelas = await contaAzulService.encontrarParcelasDeVenda(
                clienteCAId, pedido.idVendaContaAzul, dataVendaStr
            );

            if (!parcelas.length) return res.json({ cobrancas: [] });

            const cobrancas = [];
            let idx = 1;

            for (const parcela of parcelas) {
                const solicitacoes = parcela.solicitacoes_cobrancas || [];
                for (const cob of solicitacoes) {
                    if (!cob?.id) continue;
                    cobrancas.push({
                        label: `Cob-${idx}`,
                        url: cob.url || null,
                        tipo: cob.tipo_solicitacao_cobranca || cob.tipo || null
                    });
                    idx++;
                }
            }

            res.json({ cobrancas });
        } catch (error) {
            console.error('Erro ao buscar cobranças CA:', error.message);
            res.status(500).json({ error: error.message || 'Erro ao buscar cobranças' });
        }
    },

    verificarDuplicata: async (req, res) => {
        try {
            const { clienteId, dataVenda } = req.query;
            if (!clienteId || !dataVenda) {
                return res.status(400).json({ error: 'clienteId e dataVenda são obrigatórios' });
            }

            const dataStr = dataVenda.split('T')[0];
            const inicioDia = new Date(dataStr + 'T00:00:00Z');
            const fimDia = new Date(dataStr + 'T23:59:59Z');

            const pedidos = await prisma.pedido.findMany({
                where: {
                    clienteId,
                    dataVenda: { gte: inicioDia, lte: fimDia },
                    statusEnvio: { not: 'EXCLUIDO' }
                },
                include: {
                    itens: {
                        include: { produto: { select: { nome: true } } }
                    },
                    vendedor: { select: { nome: true } }
                },
                orderBy: { createdAt: 'asc' }
            });

            const resultado = pedidos.map(p => ({
                id: p.id,
                numero: p.numero,
                statusEnvio: p.statusEnvio,
                situacaoCA: p.situacaoCA,
                especial: p.especial,
                bonificacao: p.bonificacao,
                vendedorNome: p.vendedor?.nome || null,
                nomeCondicaoPagamento: p.nomeCondicaoPagamento,
                total: p.itens.reduce((s, i) => s + Number(i.quantidade) * Number(i.valor), 0),
                itens: ordenarItensPorNome(p.itens).map(i => ({
                    nome: i.produto?.nome || i.produtoId,
                    quantidade: Number(i.quantidade),
                    valor: Number(i.valor)
                }))
            }));

            res.json(resultado);
        } catch (error) {
            console.error('Erro ao verificar duplicata:', error);
            res.status(500).json({ error: 'Erro ao verificar pedidos duplicados' });
        }
    }
};

module.exports = pedidoController;
