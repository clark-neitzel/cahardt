const express = require('express');
const router = express.Router();
const prisma = require('../config/database'); // singleton compartilhado (pool único)
const verificarAuth = require('../middlewares/authMiddleware');
const cfgInad = require('../config/inadimplenciaConfig');
const {
    STATUS_PARCELA_ABERTA, STATUS_CONTA_ABERTA, STATUS_COBRANCA_ATIVA, FILTRO_PEDIDO_COBRAVEL,
    avaliarTitulo, carregarTitulos, travarParcelas
} = require('../services/tituloCobravelService');
const { fmtBRL } = require('../services/inadimplenciaService');

// ─────────────────────────────────────────────────────────────────────────
// COBRANÇA EM ROTA
// O escritório pendura títulos (parcelas em aberto) na carga; o motorista/vendedor
// cobra na rua (total ou parcial) ou marca "não consegui cobrar" (só registro).
// NADA aqui baixa a parcela — a baixa oficial sai pelo box do Caixa Diário
// (POST /api/caixa/cobrancas-rota/baixar), no mesmo ritual da Baixa CA.
// "Pode cobrar este título?" é respondido SÓ por services/tituloCobravelService.js.
// ─────────────────────────────────────────────────────────────────────────

const getPerms = async (userId) => {
    const vendedor = await prisma.vendedor.findUnique({
        where: { id: userId },
        select: { permissoes: true }
    });
    return typeof vendedor?.permissoes === 'string'
        ? JSON.parse(vendedor.permissoes)
        : (vendedor?.permissoes || {});
};

// Quem cobra na rua (motorista/entregador/vendedor autorizado)
const checkCobrador = async (req, res, next) => {
    try {
        const perms = req._perms || await getPerms(req.user.id);
        req._perms = perms;
        if (perms.admin || perms.Pode_Cobrar_Titulo_Rota) return next();
        return res.status(403).json({ error: 'Sem permissão para cobrar títulos em rota.', codigo: 'SEM_PERMISSAO' });
    } catch (e) {
        return res.status(403).json({ error: 'Erro ao verificar permissão.' });
    }
};

// Quem monta a carga (escritório/expedição)
const checkEscritorio = async (req, res, next) => {
    try {
        const perms = req._perms || await getPerms(req.user.id);
        req._perms = perms;
        if (perms.admin || perms.Pode_Acessar_Embarque) return next();
        return res.status(403).json({ error: 'Sem permissão para gerenciar cobranças da carga.', codigo: 'SEM_PERMISSAO' });
    } catch (e) {
        return res.status(403).json({ error: 'Erro ao verificar permissão.' });
    }
};

// Busca e listagem podem ser usadas tanto pelo escritório quanto pelo cobrador
const checkEscritorioOuCobrador = async (req, res, next) => {
    try {
        const perms = req._perms || await getPerms(req.user.id);
        req._perms = perms;
        if (perms.admin || perms.Pode_Acessar_Embarque || perms.Pode_Cobrar_Titulo_Rota) return next();
        return res.status(403).json({ error: 'Sem permissão para consultar cobranças em rota.', codigo: 'SEM_PERMISSAO' });
    } catch (e) {
        return res.status(403).json({ error: 'Erro ao verificar permissão.' });
    }
};

router.use(verificarAuth);

const hojeSP = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const round2 = (n) => Math.round(Number(n) * 100) / 100;

const saldoParcela = (p) =>
    round2(Number(p.valor) - Number(p.valorPago || 0) - Number(p.valorDescontoTotal || 0));

const nomeClienteConta = (contaReceber) =>
    contaReceber?.cliente?.NomeFantasia || contaReceber?.cliente?.Nome || 'Cliente';

const numeroExibicao = (pedido) =>
    pedido?.numero ? `${pedido.especial ? 'ZZ#' : '#'}${pedido.numero}` : null;

// Transação das escritas: banco compartilhado é lento no pico (padrão de 5s não serve)
const OPCOES_TX = { timeout: 20000, maxWait: 10000 };
const LIMITE_CLIENTES_BUSCA = 20;

// Formata uma CobrancaRota (com includes) para o frontend
const formatarCobranca = (c) => ({
    id: c.id,
    status: c.status,
    parcelaId: c.parcelaId,
    numeroParcela: c.parcela?.numeroParcela,
    totalParcelas: c.parcela?.contaReceber?.parcelas?.length || null,
    valorParcela: c.parcela ? Number(c.parcela.valor) : null,
    saldoParcela: c.parcela ? saldoParcela(c.parcela) : null,
    dataVencimento: c.parcela?.dataVencimento || null,
    statusParcela: c.parcela?.status || null,
    clienteNome: nomeClienteConta(c.parcela?.contaReceber),
    clienteId: c.parcela?.contaReceber?.clienteId || null,
    pedidoNumero: c.parcela?.contaReceber?.pedido?.numero || null,
    especial: !!c.parcela?.contaReceber?.pedido?.especial,
    numeroExibicao: numeroExibicao(c.parcela?.contaReceber?.pedido),
    dataCompra: c.parcela?.contaReceber?.pedido?.dataVenda || null,
    embarqueId: c.embarqueId,
    embarqueNumero: c.embarque?.numero || null,
    valorCobrado: c.valorCobrado != null ? Number(c.valorCobrado) : null,
    formaPagamentoNome: c.formaPagamentoNome,
    observacao: c.observacao,
    responsavelTipo: c.responsavelTipo,
    cobradoPorNome: c.cobradoPor?.nome || null,
    cobradoEm: c.cobradoEm,
    dataReferencia: c.dataReferencia,
    baixadoEm: c.baixadoEm,
    criadoEm: c.createdAt
});

const INCLUDE_PADRAO = {
    parcela: {
        include: {
            contaReceber: {
                include: {
                    cliente: { select: { UUID: true, NomeFantasia: true, Nome: true, idVendedor: true } },
                    pedido: { select: { numero: true, especial: true, dataVenda: true } },
                    parcelas: { select: { id: true } }
                }
            }
        }
    },
    embarque: { select: { id: true, numero: true, responsavelId: true } },
    cobradoPor: { select: { id: true, nome: true } }
};

// Histórico da carga SEM subir a versão: cobrança não muda a folha impressa
// (romaneio/separação), então não deve disparar o aviso de "reimprima".
const registrarLogCarga = async (embarqueId, acao, alteracoes, userId) => {
    try {
        const emb = await prisma.embarque.findUnique({ where: { id: embarqueId }, select: { versao: true } });
        const usuario = await prisma.vendedor.findUnique({ where: { id: userId }, select: { nome: true } });
        await prisma.embarqueVersaoLog.create({
            data: {
                embarqueId,
                versao: emb?.versao || 1,
                acao,
                alteracoes: alteracoes || {},
                alteradoPorId: userId || null,
                alteradoPorNome: usuario?.nome || null
            }
        });
    } catch (e) {
        console.error(`[CobrancaRota] Falha ao registrar histórico da carga (${acao}) — operação principal NÃO afetada:`, e.message);
    }
};

// Um título no formato da busca (contrato: docs/cobranca-rota/PLANO-ENTREGA-1.md)
const formatarTituloBusca = ({ parcela, conta }, a, contexto, hoje) => {
    const pedido = conta.pedido;
    const bloqueada = a.situacao === 'TRAVADO';
    const ativa = a.cobrancaAtiva;
    return {
        parcelaId: parcela.id,
        clienteId: conta.clienteId,
        clienteNome: nomeClienteConta(conta),
        pedidoNumero: pedido?.numero || null,
        especial: !!pedido?.especial,
        numeroExibicao: numeroExibicao(pedido),
        dataCompra: pedido?.dataVenda || null,
        numeroParcela: parcela.numeroParcela,
        totalParcelas: conta.parcelas.length || 1,
        valor: Number(parcela.valor),
        dataVencimento: parcela.dataVencimento,
        status: parcela.status,
        // Data de calendário (mesma régua da inadimplência): vence hoje ainda não está vencida
        vencida: parcela.dataVencimento ? new Date(parcela.dataVencimento).toISOString().slice(0, 10) < hoje : false,
        statusEntrega: pedido?.statusEntrega || null,
        saldoAberto: a.saldoAberto,
        valorInformado: a.valorInformado,
        saldoCobravel: a.saldoCobravel,
        saldo: a.situacao === 'LIVRE' ? a.saldoCobravel : a.saldoAberto,
        bloqueada,
        codigoBloqueio: bloqueada ? a.codigo : null,
        motivoBloqueio: bloqueada ? a.motivo : null,
        avisos: a.avisos,
        // true também com cobrança ativa que não trava: protege o app antigo ainda aberto no celular
        jaEmRota: bloqueada || !!ativa,
        jaEmRotaEmbarque: ativa?.embarqueNumero ?? null,
        // Cobrança PENDENTE que este usuário pode cobrar (usa /:id/cobrar)
        cobrancaId: contexto === 'COBRAR' && a.situacao === 'LIVRE' && ativa?.status === 'PENDENTE' ? ativa.id : null
    };
};

// ── GET /parcelas-abertas?q=nome|clienteId=&para=carga|cobrar — títulos em aberto por cliente ──
// Usada pelo escritório (inserir na carga) e pelo cobrador (busca livre na rua).
// Sem `para`: avalia como "inserir" (qualquer cobrança ativa bloqueia).
router.get('/parcelas-abertas', checkEscritorioOuCobrador, async (req, res) => {
    try {
        const q = String(req.query.q || '').trim();
        const clienteId = String(req.query.clienteId || '').trim();
        const para = String(req.query.para || '').trim();
        const perms = req._perms;

        if (para && !['carga', 'cobrar'].includes(para)) {
            return res.status(400).json({ error: 'Parâmetro "para" inválido.', codigo: 'PARAMETRO_INVALIDO' });
        }
        if (para === 'carga' && !(perms.admin || perms.Pode_Acessar_Embarque)) {
            return res.status(403).json({ error: 'Sem permissão para gerenciar cobranças da carga.', codigo: 'SEM_PERMISSAO' });
        }
        if (para === 'cobrar' && !(perms.admin || perms.Pode_Cobrar_Titulo_Rota)) {
            return res.status(403).json({ error: 'Sem permissão para cobrar títulos em rota.', codigo: 'SEM_PERMISSAO' });
        }
        if (!clienteId && q.length < 2) return res.json([]);

        // 1) Quem são os clientes candidatos (consulta leve), do vencimento mais antigo ao mais novo
        const candidatas = await prisma.contaReceber.findMany({
            where: {
                status: { in: STATUS_CONTA_ABERTA },
                parcelas: { some: { status: { in: STATUS_PARCELA_ABERTA } } },
                ...(clienteId
                    ? { clienteId }
                    : {
                        cliente: {
                            OR: [
                                { NomeFantasia: { contains: q, mode: 'insensitive' } },
                                { Nome: { contains: q, mode: 'insensitive' } }
                            ]
                        }
                    }),
                ...FILTRO_PEDIDO_COBRAVEL
            },
            select: {
                clienteId: true,
                parcelas: { where: { status: { in: STATUS_PARCELA_ABERTA } }, select: { dataVencimento: true } }
            }
        });
        const maisAntigo = new Map();
        for (const c of candidatas) {
            for (const p of c.parcelas) {
                const t = new Date(p.dataVencimento).getTime();
                if (!maisAntigo.has(c.clienteId) || t < maisAntigo.get(c.clienteId)) maisAntigo.set(c.clienteId, t);
            }
        }
        const clientes = [...maisAntigo.keys()].sort((a, b) => maisAntigo.get(a) - maisAntigo.get(b));

        // 2) Avalia em lotes até juntar 20 clientes com algo visível — cada um com TODAS as notas
        const cfg = await cfgInad.get();
        const hoje = hojeSP();
        const contexto = para === 'cobrar' ? 'COBRAR' : 'INSERIR';
        const resposta = [];
        let clientesVisiveis = 0;
        for (let i = 0; i < clientes.length && clientesVisiveis < LIMITE_CLIENTES_BUSCA; i += LIMITE_CLIENTES_BUSCA) {
            const lote = clientes.slice(i, i + LIMITE_CLIENTES_BUSCA);
            const titulos = await carregarTitulos(prisma, { clienteIds: lote });
            const porCliente = new Map(lote.map(id => [id, []]));
            for (const titulo of titulos) {
                const a = avaliarTitulo({
                    ...titulo, contexto, usuarioId: req.user.id, admin: !!perms.admin, cfg, hojeSP: hoje
                });
                if (a.situacao === 'OCULTO') continue;
                porCliente.get(titulo.conta.clienteId).push(formatarTituloBusca(titulo, a, contexto, hoje));
            }
            for (const itens of porCliente.values()) {
                if (!itens.length || clientesVisiveis >= LIMITE_CLIENTES_BUSCA) continue;
                itens.sort((x, y) => (new Date(x.dataVencimento) - new Date(y.dataVencimento)) || (x.numeroParcela - y.numeroParcela));
                resposta.push(...itens);
                clientesVisiveis++;
            }
        }

        res.json(resposta);
    } catch (error) {
        console.error('[CobrancaRota] Erro na busca de parcelas abertas:', error);
        res.status(500).json({ error: 'Erro ao buscar títulos em aberto.' });
    }
});

// Avalia cobranças JÁ existentes (sem contar a própria), do ponto de vista de quem vai cobrar
const avaliarCobrancasExistentes = async (cobrancas, quemCobra) => {
    const titulos = await carregarTitulos(prisma, { parcelaIds: [...new Set(cobrancas.map(c => c.parcelaId))] });
    const porParcela = new Map(titulos.map(t => [t.parcela.id, t]));
    const cfg = await cfgInad.get();
    const hoje = hojeSP();
    return new Map(cobrancas.map(c => [c.id, avaliarTitulo({
        ...porParcela.get(c.parcelaId), contexto: 'COBRAR', ignorarCobrancaId: c.id, cfg, hojeSP: hoje, ...quemCobra(c)
    })]));
};

// ── GET /embarque/:embarqueId — cobranças penduradas numa carga ──
// As PENDENTE saem com `situacaoTitulo` (LIVRE | TRAVADO | OCULTO): o título pode ter sido
// pago/cancelado DEPOIS de entrar na carga. Só leitura — nada é gravado aqui.
router.get('/embarque/:embarqueId', checkEscritorioOuCobrador, async (req, res) => {
    try {
        const cobrancas = await prisma.cobrancaRota.findMany({
            where: { embarqueId: req.params.embarqueId },
            include: INCLUDE_PADRAO,
            orderBy: { createdAt: 'asc' }
        });
        const avaliacoes = await avaliarCobrancasExistentes(
            cobrancas.filter(c => c.status === 'PENDENTE'),
            (c) => ({ usuarioId: c.embarque?.responsavelId || null, admin: false })
        );
        res.json(cobrancas.map(c => {
            const a = avaliacoes.get(c.id);
            const bloqueio = a && a.situacao !== 'LIVRE' ? a : null;
            return {
                ...formatarCobranca(c),
                situacaoTitulo: a?.situacao || null,
                codigoBloqueio: bloqueio?.codigo || null,
                motivoBloqueio: bloqueio?.motivo || null,
                saldoCobravel: a ? a.saldoCobravel : null,
                avisos: a?.avisos || []
            };
        }));
    } catch (error) {
        console.error('[CobrancaRota] Erro ao listar cobranças da carga:', error);
        res.status(500).json({ error: 'Erro ao listar cobranças da carga.' });
    }
});

// ── POST /embarque/:embarqueId — escritório pendura títulos na carga ──
router.post('/embarque/:embarqueId', checkEscritorio, async (req, res) => {
    try {
        const { parcelaIds } = req.body;
        const embarqueId = req.params.embarqueId;
        if (!Array.isArray(parcelaIds) || parcelaIds.length === 0 || !parcelaIds.every(id => typeof id === 'string' && id)) {
            return res.status(400).json({ error: 'Informe as parcelas a incluir na carga.', codigo: 'PARCELA_OBRIGATORIA' });
        }

        const embarque = await prisma.embarque.findUnique({ where: { id: embarqueId }, select: { id: true } });
        if (!embarque) return res.status(404).json({ error: 'Carga não encontrada.', codigo: 'CARGA_NAO_ENCONTRADA' });

        const ids = [...new Set(parcelaIds)];
        const cfg = await cfgInad.get(); // fora da transação
        const hoje = hojeSP();

        // Trava as parcelas → relê → reavalia → grava (duas inclusões simultâneas não duplicam)
        const { criadas, recusadas } = await prisma.$transaction(async (tx) => {
            await travarParcelas(tx, ids);
            const titulos = await carregarTitulos(tx, { parcelaIds: ids });
            const porParcela = new Map(titulos.map(t => [t.parcela.id, t]));
            const criadas = [];
            const recusadas = [];
            for (const parcelaId of ids) {
                const titulo = porParcela.get(parcelaId);
                if (!titulo) {
                    recusadas.push({ parcelaId, motivo: 'Título não encontrado.', codigo: 'PARCELA_NAO_ENCONTRADA' });
                    continue;
                }
                const a = avaliarTitulo({ ...titulo, contexto: 'INSERIR', cfg, hojeSP: hoje });
                if (a.situacao !== 'LIVRE') {
                    recusadas.push({ parcelaId, motivo: a.motivo, codigo: a.codigo });
                    continue;
                }
                const nova = await tx.cobrancaRota.create({
                    data: { parcelaId, embarqueId, criadoPorId: req.user.id }
                });
                criadas.push({ id: nova.id, cliente: nomeClienteConta(titulo.conta), valor: a.saldoCobravel });
            }
            return { criadas, recusadas };
        }, OPCOES_TX);

        if (criadas.length > 0) {
            await registrarLogCarga(embarqueId, 'COBRANCAS_ADICIONADAS', {
                cobrancas: criadas.map(c => ({ cliente: c.cliente, valor: c.valor }))
            }, req.user.id);
        }

        res.json({
            message: `${criadas.length} cobrança(s) adicionada(s) à carga.`,
            criadas: criadas.length,
            recusadas
        });
    } catch (error) {
        console.error('[CobrancaRota] Erro ao inserir cobranças na carga:', error);
        res.status(500).json({ error: 'Erro ao inserir cobranças na carga.' });
    }
});

// ── DELETE /:id — tirar cobrança da carga (só se ainda não cobrada) ──
router.delete('/:id', checkEscritorio, async (req, res) => {
    try {
        const cobranca = await prisma.cobrancaRota.findUnique({
            where: { id: req.params.id },
            include: INCLUDE_PADRAO
        });
        if (!cobranca) return res.status(404).json({ error: 'Cobrança não encontrada.' });
        if (cobranca.status !== 'PENDENTE') {
            return res.status(400).json({ error: `Esta cobrança já foi trabalhada pelo motorista (${cobranca.status === 'BAIXADA' ? 'baixada no caixa' : cobranca.status === 'COBRADA' ? 'cobrada na rua' : 'marcada como não cobrada'}) e não pode ser removida.` });
        }

        await prisma.cobrancaRota.delete({ where: { id: req.params.id } });

        if (cobranca.embarqueId) {
            await registrarLogCarga(cobranca.embarqueId, 'COBRANCA_REMOVIDA', {
                cobrancas: [{ cliente: nomeClienteConta(cobranca.parcela?.contaReceber), valor: cobranca.parcela ? saldoParcela(cobranca.parcela) : null }]
            }, req.user.id);
        }

        res.status(204).send();
    } catch (error) {
        console.error('[CobrancaRota] Erro ao remover cobrança da carga:', error);
        res.status(500).json({ error: 'Erro ao remover cobrança da carga.' });
    }
});

// ── GET /minhas — cobranças do cobrador logado (pendentes das minhas cargas + trabalhadas hoje) ──
// `?vendedorId=` mostra a lista de outro motorista (só para quem já pode ver a rota alheia,
// mesma regra da tela Rota/Entregas); quem não tem essa permissão sempre vê a própria.
router.get('/minhas', checkCobrador, async (req, res) => {
    try {
        const hoje = hojeSP();
        const perms = req._perms;
        const podeVerDeOutro = perms.admin || perms.Pode_Ver_Todas_Entregas || perms.Pode_Editar_Caixa;
        const alvo = (podeVerDeOutro && req.query.vendedorId) ? req.query.vendedorId : req.user.id;

        const [pendentes, trabalhadasHoje] = await Promise.all([
            prisma.cobrancaRota.findMany({
                where: { status: 'PENDENTE', embarque: { responsavelId: alvo } },
                include: INCLUDE_PADRAO,
                orderBy: { createdAt: 'asc' }
            }),
            prisma.cobrancaRota.findMany({
                where: { cobradoPorId: alvo, dataReferencia: hoje },
                include: INCLUDE_PADRAO,
                orderBy: { cobradoEm: 'desc' }
            })
        ]);
        // Pendente que deixou de ser cobrável (pago, informado, cancelado...) sai da lista
        // de trabalho e vai para `indisponiveis` com o motivo. Nada é gravado neste GET.
        const quemCobra = () => ({ usuarioId: alvo, admin: alvo === req.user.id && !!perms.admin });
        const avaliacoes = await avaliarCobrancasExistentes([...pendentes, ...trabalhadasHoje], quemCobra);
        const comTitulo = (c) => {
            const a = avaliacoes.get(c.id);
            return { ...formatarCobranca(c), saldoCobravel: a.saldoCobravel, avisos: a.avisos };
        };
        const livre = (c) => avaliacoes.get(c.id).situacao === 'LIVRE';

        res.json({
            vendedorId: alvo,
            souEu: alvo === req.user.id,
            pendentes: pendentes.filter(livre).map(comTitulo),
            trabalhadasHoje: trabalhadasHoje.map(comTitulo),
            indisponiveis: pendentes.filter(c => !livre(c)).map(c => ({
                ...comTitulo(c),
                codigoBloqueio: avaliacoes.get(c.id).codigo,
                motivoBloqueio: avaliacoes.get(c.id).motivo
            }))
        });
    } catch (error) {
        console.error('[CobrancaRota] Erro ao listar minhas cobranças:', error);
        res.status(500).json({ error: 'Erro ao listar suas cobranças.' });
    }
});

// ── Registro da cobrança em campo ────────────────────────────────────────────
// Padrão das duas rotas de cobrar: transação → trava a parcela → relê → reavalia → grava.
const recusa = (status, codigo, erro) => ({ status, codigo, erro });
const responderRecusa = (res, r) => res.status(r.status).json({ error: r.erro, codigo: r.codigo });

const validarEntrada = ({ valor, formaPagamentoNome }) => {
    if (!(round2(valor) > 0)) return recusa(400, 'VALOR_OBRIGATORIO', 'Informe o valor recebido.');
    if (!formaPagamentoNome || typeof formaPagamentoNome !== 'string') {
        return recusa(400, 'FORMA_OBRIGATORIA', 'Informe a forma de pagamento.');
    }
    return null;
};

// O limite do valor é o que ainda dá para cobrar (saldo menos o já informado e não confirmado)
const validarTituloEValor = (a, valor) => {
    if (a.situacao !== 'LIVRE') return recusa(409, a.codigo, a.motivo);
    const v = round2(valor);
    if (v > a.saldoCobravel + 0.01) {
        return recusa(400, 'VALOR_MAIOR_QUE_SALDO', `Valor informado (R$ ${fmtBRL(v)}) é maior que o que falta cobrar deste título (R$ ${fmtBRL(a.saldoCobravel)}).`);
    }
    return null;
};

const dadosCobrada = ({ valor, formaPagamentoNome, observacao }, userId) => ({
    status: 'COBRADA',
    cobradoPorId: userId,
    cobradoEm: new Date(),
    dataReferencia: hojeSP(),
    valorCobrado: round2(valor),
    formaPagamentoNome,
    observacao: observacao || null
});

// Histórico no cliente (best-effort, FORA da transação: nunca derruba o registro)
const registrarHistoricoCobranca = async (cobranca, userId) => {
    try {
        await prisma.atendimento.create({
            data: {
                tipo: 'FINANCEIRO',
                observacao: `Cobrança em rota: recebido R$ ${Number(cobranca.valorCobrado).toFixed(2)} (${cobranca.formaPagamentoNome}) da parcela ${cobranca.parcela.numeroParcela} — aguardando baixa no caixa${cobranca.observacao ? ` | ${cobranca.observacao}` : ''}`,
                clienteId: cobranca.parcela.contaReceber.clienteId,
                idVendedor: userId,
                pedidoId: cobranca.parcela.contaReceber.pedidoId || null
            }
        });
    } catch (logErr) {
        console.error('[CobrancaRota] Falha no histórico (cobrança já registrada):', logErr.message);
    }
};

const concluirCobranca = async (res, resultado, userId) => {
    if (resultado.erro) return responderRecusa(res, resultado);
    await registrarHistoricoCobranca(resultado.cobranca, userId);
    return res.json({ message: 'Cobrança registrada! Ela entra no seu caixa de hoje para conferência.', cobranca: formatarCobranca(resultado.cobranca) });
};

// A cobrança saiu de PENDENTE (ou foi apagada) entre a leitura e a gravação
const MUDOU_NO_MEIO = recusa(409, 'JA_REGISTRADA', 'Esta cobrança acabou de mudar. Atualize a lista e confira.');

// ── POST /avulsa/cobrar — busca livre: cobra um título na hora, sem carga ──
// DEVE vir ANTES de '/:id/cobrar': o Express casa na ordem de registro e '/:id/cobrar'
// engoliria esta rota com id='avulsa' (404 "Cobrança não encontrada").
router.post('/avulsa/cobrar', checkCobrador, async (req, res) => {
    try {
        const { parcelaId } = req.body;
        if (!parcelaId || typeof parcelaId !== 'string') {
            return res.status(400).json({ error: 'Informe a parcela.', codigo: 'PARCELA_OBRIGATORIA' });
        }
        const entradaInvalida = validarEntrada(req.body);
        if (entradaInvalida) return responderRecusa(res, entradaInvalida);

        const cfg = await cfgInad.get(); // fora da transação
        const resultado = await prisma.$transaction(async (tx) => {
            await travarParcelas(tx, [parcelaId]);
            const [titulo] = await carregarTitulos(tx, { parcelaIds: [parcelaId] });
            if (!titulo) return recusa(404, 'PARCELA_NAO_ENCONTRADA', 'Parcela não encontrada.');

            const a = avaliarTitulo({
                ...titulo, contexto: 'COBRAR', usuarioId: req.user.id, admin: !!req._perms.admin, cfg, hojeSP: hojeSP()
            });
            const impedimento = validarTituloEValor(a, req.body.valor);
            if (impedimento) return impedimento;

            const data = dadosCobrada(req.body, req.user.id);
            // Já pendurada numa carga que eu posso cobrar? Usa a cobrança existente.
            // Senão nasce direto COBRADA (nunca sobra cobrança PENDENTE órfã da busca livre).
            const cobranca = a.cobrancaAtiva
                ? await tx.cobrancaRota.update({
                    where: { id: a.cobrancaAtiva.id, status: 'PENDENTE' }, data, include: INCLUDE_PADRAO
                })
                : await tx.cobrancaRota.create({
                    data: { parcelaId, destinadoParaId: req.user.id, criadoPorId: req.user.id, ...data },
                    include: INCLUDE_PADRAO
                });
            return { cobranca };
        }, OPCOES_TX);

        return await concluirCobranca(res, resultado, req.user.id);
    } catch (error) {
        if (error.code === 'P2025') return responderRecusa(res, MUDOU_NO_MEIO);
        console.error('[CobrancaRota] Erro na cobrança avulsa:', error);
        res.status(500).json({ error: 'Erro ao registrar a cobrança.' });
    }
});

// ── POST /:id/cobrar — motorista/vendedor registra a cobrança (total ou parcial) ──
router.post('/:id/cobrar', checkCobrador, async (req, res) => {
    try {
        const referencia = await prisma.cobrancaRota.findUnique({
            where: { id: req.params.id },
            select: { parcelaId: true }
        });
        if (!referencia) return res.status(404).json({ error: 'Cobrança não encontrada.', codigo: 'NAO_ENCONTRADA' });
        const entradaInvalida = validarEntrada(req.body);
        if (entradaInvalida) return responderRecusa(res, entradaInvalida);

        const cfg = await cfgInad.get(); // fora da transação
        const resultado = await prisma.$transaction(async (tx) => {
            await travarParcelas(tx, [referencia.parcelaId]);
            const cobranca = await tx.cobrancaRota.findUnique({
                where: { id: req.params.id },
                select: { id: true, status: true, embarque: { select: { responsavelId: true } } }
            });
            if (!cobranca) return recusa(404, 'NAO_ENCONTRADA', 'Cobrança não encontrada.');
            if (cobranca.status !== 'PENDENTE') return recusa(409, 'JA_REGISTRADA', 'Esta cobrança já foi registrada.');
            // Só o responsável atual da carga (ou admin) cobra as cobranças da carga
            if (!req._perms.admin && cobranca.embarque && cobranca.embarque.responsavelId !== req.user.id) {
                return recusa(403, 'OUTRO_MOTORISTA', 'Esta cobrança está na carga de outro motorista.');
            }

            const [titulo] = await carregarTitulos(tx, { parcelaIds: [referencia.parcelaId] });
            const a = avaliarTitulo({
                ...titulo, contexto: 'COBRAR', usuarioId: req.user.id, admin: !!req._perms.admin,
                ignorarCobrancaId: cobranca.id, cfg, hojeSP: hojeSP()
            });
            const impedimento = validarTituloEValor(a, req.body.valor);
            if (impedimento) return impedimento;

            return {
                cobranca: await tx.cobrancaRota.update({
                    where: { id: cobranca.id, status: 'PENDENTE' },
                    data: dadosCobrada(req.body, req.user.id),
                    include: INCLUDE_PADRAO
                })
            };
        }, OPCOES_TX);

        return await concluirCobranca(res, resultado, req.user.id);
    } catch (error) {
        if (error.code === 'P2025') return responderRecusa(res, MUDOU_NO_MEIO);
        console.error('[CobrancaRota] Erro ao registrar cobrança:', error);
        res.status(500).json({ error: 'Erro ao registrar a cobrança.' });
    }
});

// ── POST /:id/nao-cobrada — não conseguiu cobrar: SÓ REGISTRO (título segue em aberto) ──
router.post('/:id/nao-cobrada', checkCobrador, async (req, res) => {
    try {
        const { responsavelTipo, observacao } = req.body;
        if (!['VENDEDOR', 'ESCRITORIO'].includes(responsavelTipo)) {
            return res.status(400).json({ error: 'Informe quem fica responsável: VENDEDOR ou ESCRITORIO.' });
        }

        const cobranca = await prisma.cobrancaRota.findUnique({
            where: { id: req.params.id },
            include: INCLUDE_PADRAO
        });
        if (!cobranca) return res.status(404).json({ error: 'Cobrança não encontrada.' });
        if (cobranca.status !== 'PENDENTE') {
            return res.status(400).json({ error: 'Esta cobrança já foi registrada.' });
        }
        if (!req._perms.admin && cobranca.embarque && cobranca.embarque.responsavelId !== req.user.id) {
            return res.status(403).json({ error: 'Esta cobrança está na carga de outro motorista.' });
        }

        // Vendedor responsável = vendedor da carteira do cliente (só para acompanhamento)
        const responsavelVendedorId = responsavelTipo === 'VENDEDOR'
            ? (cobranca.parcela?.contaReceber?.cliente?.idVendedor || null)
            : null;

        const atualizada = await prisma.cobrancaRota.update({
            where: { id: req.params.id },
            data: {
                status: 'NAO_COBRADA',
                cobradoPorId: req.user.id,
                cobradoEm: new Date(),
                dataReferencia: hojeSP(),
                responsavelTipo,
                responsavelVendedorId,
                observacao: observacao || null
            },
            include: INCLUDE_PADRAO
        });

        // Histórico no cliente (best-effort)
        try {
            await prisma.atendimento.create({
                data: {
                    tipo: 'FINANCEIRO',
                    observacao: `Cobrança em rota NÃO realizada (parcela ${cobranca.parcela.numeroParcela}) — responsável: ${responsavelTipo === 'VENDEDOR' ? 'vendedor' : 'escritório'}${observacao ? ` | ${observacao}` : ''}`,
                    clienteId: cobranca.parcela.contaReceber.clienteId,
                    idVendedor: req.user.id,
                    pedidoId: cobranca.parcela.contaReceber.pedidoId || null
                }
            });
        } catch (logErr) {
            console.error('[CobrancaRota] Falha no histórico (registro já efetivado):', logErr.message);
        }

        res.json({ message: 'Registrado: não foi possível cobrar. O título continua em aberto.', cobranca: formatarCobranca(atualizada) });
    } catch (error) {
        console.error('[CobrancaRota] Erro ao registrar não-cobrança:', error);
        res.status(500).json({ error: 'Erro ao registrar.' });
    }
});

// ── POST /:id/desfazer — desfaz um registro de rua feito por engano (antes da baixa) ──
// Transação → trava a parcela (a mesma trava da baixa no Caixa) → relê → grava SÓ se o
// status ainda for o lido. Nunca desfaz/apaga cobrança BAIXADA e não devolve para
// PENDENTE se o título já tem outra cobrança ativa (ficariam duas).
router.post('/:id/desfazer', checkEscritorioOuCobrador, async (req, res) => {
    try {
        const referencia = await prisma.cobrancaRota.findUnique({
            where: { id: req.params.id },
            select: { parcelaId: true }
        });
        if (!referencia) return res.status(404).json({ error: 'Cobrança não encontrada.', codigo: 'NAO_ENCONTRADA' });

        const resultado = await prisma.$transaction(async (tx) => {
            await travarParcelas(tx, [referencia.parcelaId]);
            const cobranca = await tx.cobrancaRota.findUnique({
                where: { id: req.params.id },
                select: { id: true, status: true, embarqueId: true, cobradoPorId: true }
            });
            if (!cobranca) return recusa(404, 'NAO_ENCONTRADA', 'Cobrança não encontrada.');
            if (cobranca.status === 'BAIXADA') {
                return recusa(400, 'JA_BAIXADA', 'Esta cobrança já foi baixada no caixa. Use o estorno do Contas a Receber.');
            }
            if (cobranca.status === 'PENDENTE') {
                return recusa(400, 'NAO_REGISTRADA', 'Esta cobrança ainda não foi registrada na rua.');
            }
            const perms = req._perms;
            const souQuemCobrou = cobranca.cobradoPorId === req.user.id;
            if (!perms.admin && !perms.Pode_Editar_Caixa && !perms.Pode_Baixar_Caixa && !souQuemCobrou) {
                return recusa(403, 'SEM_PERMISSAO', 'Sem permissão para desfazer este registro.');
            }

            const comoFoiLida = { id: cobranca.id, status: cobranca.status };
            if (!cobranca.embarqueId && cobranca.status === 'COBRADA') {
                // Avulsa (busca livre): desfazer = apagar o registro
                const { count } = await tx.cobrancaRota.deleteMany({ where: comoFoiLida });
                return count === 1 ? { mensagem: 'Registro desfeito.' } : MUDOU_NO_MEIO;
            }

            const outra = await tx.cobrancaRota.findFirst({
                where: { parcelaId: referencia.parcelaId, id: { not: cobranca.id }, status: { in: STATUS_COBRANCA_ATIVA } },
                select: { status: true, embarque: { select: { numero: true } } }
            });
            if (outra) {
                const onde = outra.status === 'COBRADA'
                    ? 'já cobrada na rua, aguardando o Caixa'
                    : `na lista${outra.embarque?.numero ? ` da carga #${outra.embarque.numero}` : ' de cobrança'}`;
                return recusa(409, 'OUTRA_COBRANCA_ATIVA', `Não dá para desfazer: este título já tem outra cobrança aberta (${onde}). Se esta voltasse para a lista, ficariam duas.`);
            }

            const { count } = await tx.cobrancaRota.updateMany({
                where: comoFoiLida,
                data: {
                    status: 'PENDENTE',
                    cobradoPorId: null,
                    cobradoEm: null,
                    dataReferencia: null,
                    valorCobrado: null,
                    formaPagamentoNome: null,
                    responsavelTipo: null,
                    responsavelVendedorId: null
                }
            });
            return count === 1 ? { mensagem: 'Registro desfeito. A cobrança voltou para a lista da carga.' } : MUDOU_NO_MEIO;
        }, OPCOES_TX);

        if (resultado.erro) return responderRecusa(res, resultado);
        res.json({ message: resultado.mensagem });
    } catch (error) {
        console.error('[CobrancaRota] Erro ao desfazer registro:', error);
        res.status(500).json({ error: 'Erro ao desfazer o registro.' });
    }
});

module.exports = router;
