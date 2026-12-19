const express = require('express');
const router = express.Router();
const prisma = require('../config/database'); // singleton compartilhado (pool único)
const verificarAuth = require('../middlewares/authMiddleware');
const cfgInad = require('../config/inadimplenciaConfig');
const cfgConferencia = require('../config/caixaConferenciaConfig');
const { situacaoDoCaixaParaLancar } = require('../services/caixaConferenciaService');
const {
    STATUS_PARCELA_ABERTA, STATUS_CONTA_ABERTA, STATUS_COBRANCA_ATIVA, FILTRO_PEDIDO_COBRAVEL,
    avaliarTitulo, carregarTitulos, travarParcelas, centavos, ordenarMaisAntigoPrimeiro, alocarEmCentavos
} = require('../services/tituloCobravelService');
const { fmtBRL } = require('../services/inadimplenciaService');
const { camposNomeSaida } = require('../utils/nomeCliente'); // clienteRazao/clienteFantasia (12/2026)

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

// Recusa tipada: a transação devolve isto e a rota responde { error, codigo } com o status
const recusa = (status, codigo, erro) => ({ status, codigo, erro });
const responderRecusa = (res, r) => res.status(r.status).json({ error: r.erro, codigo: r.codigo, ...(r.extra || {}) });

// A cobrança saiu de PENDENTE (ou foi apagada) entre a leitura e a gravação
const MUDOU_NO_MEIO = recusa(409, 'JA_REGISTRADA', 'Esta cobrança acabou de mudar. Atualize a lista e confira.');

// Caixa do dia de quem cobra já fechado/conferido: dinheiro novo não entra num dia já prestado
const MSG_CAIXA_FECHADO = 'Seu caixa de hoje já foi fechado. Peça a reabertura para registrar.';
const dataBR = (iso) => String(iso || '').split('-').reverse().join('/');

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
    ...camposNomeSaida(c.parcela?.contaReceber?.cliente),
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
        ...camposNomeSaida(conta?.cliente),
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
// Transação com a parcela travada (a mesma trava do registro): se o motorista registrar a
// cobrança entre a leitura e a gravação, o delete NÃO apaga um recebimento — count 0 = 409.
router.delete('/:id', checkEscritorio, async (req, res) => {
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
                include: INCLUDE_PADRAO
            });
            if (!cobranca) return recusa(404, 'NAO_ENCONTRADA', 'Cobrança não encontrada.');
            if (cobranca.status !== 'PENDENTE') {
                return recusa(409, 'JA_REGISTRADA', `Esta cobrança já foi trabalhada pelo motorista (${cobranca.status === 'BAIXADA' ? 'baixada no caixa' : cobranca.status === 'COBRADA' ? 'cobrada na rua' : 'marcada como não cobrada'}) e não pode ser removida.`);
            }
            const { count } = await tx.cobrancaRota.deleteMany({ where: { id: cobranca.id, status: 'PENDENTE' } });
            return count === 1 ? { cobranca } : MUDOU_NO_MEIO;
        }, OPCOES_TX);

        if (resultado.erro) return responderRecusa(res, resultado);
        const { cobranca } = resultado;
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

        const [pendentes, trabalhadasHoje, sitCaixa] = await Promise.all([
            prisma.cobrancaRota.findMany({
                where: { status: 'PENDENTE', embarque: { responsavelId: alvo } },
                include: INCLUDE_PADRAO,
                orderBy: { createdAt: 'asc' }
            }),
            prisma.cobrancaRota.findMany({
                where: { cobradoPorId: alvo, dataReferencia: hoje },
                include: INCLUDE_PADRAO,
                orderBy: { cobradoEm: 'desc' }
            }),
            // O caixa é de quem está LOGADO (quem registra), mesmo vendo a rota de outro motorista
            cfgConferencia.get().then((cfgCaixa) => situacaoDoCaixaParaLancar(req.user.id, hoje, { cfg: cfgCaixa }))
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
            caixa: { fechado: sitCaixa.fechado, status: sitCaixa.status, mensagem: sitCaixa.fechado ? MSG_CAIXA_FECHADO : null },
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
// Padrão das rotas que gravam: transação → trava a parcela → relê → reavalia → grava.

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

// `agora`/`dia` permitem que um lote inteiro ("Receber de um cliente") leve o MESMO instante e o mesmo dia
const dadosCobrada = ({ valor, formaPagamentoNome, observacao }, userId, { agora = new Date(), dia = hojeSP() } = {}) => ({
    status: 'COBRADA',
    cobradoPorId: userId,
    cobradoEm: agora,
    dataReferencia: dia,
    valorCobrado: round2(valor),
    formaPagamentoNome,
    observacao: observacao || null
});

// Registrar dinheiro de rua exige o caixa de HOJE de quem cobra aberto (independe da chave
// `caixa_conferencia`). Roda DENTRO da transação (`tx`); `cfgCaixa` foi lida fora dela.
const recusaSeCaixaFechado = async (tx, userId, cfgCaixa, dia = hojeSP()) => {
    const sit = await situacaoDoCaixaParaLancar(userId, dia, { db: tx, cfg: cfgCaixa });
    return sit.fechado ? { recusa: recusa(409, 'CAIXA_FECHADO', MSG_CAIXA_FECHADO), situacao: sit } : { situacao: sit };
};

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

// ── POST /receber — "Receber de um cliente": várias notas de UM cliente numa só vez ──
// O motorista recebeu um valor do cliente (dinheiro, Pix, cartão) e marca as notas que ele
// quitou/abateu. O valor é distribuído em CENTAVOS pela nota mais antiga primeiro (vencimento,
// data da compra, nº da parcela, id). Tudo ou nada: UMA transação, parcelas travadas, cada
// título reavaliado pela regra única; uma nota indisponível = nada é gravado (409 + lista).
// Como nas outras rotas: NÃO baixa — nasce COBRADA e entra no caixa de hoje de quem recebeu;
// a baixa oficial continua só no Caixa. Nada de Asaas/WhatsApp aqui dentro.
const FORMAS_RECEBER = ['Dinheiro', 'Pix', 'Cartão', 'Outro'];
const MAX_NOTAS_RECEBER = 30;
const itemDoLote = ({ cobranca, titulo, avaliacao }) => ({
    cobrancaId: cobranca.id,
    parcelaId: titulo.parcela.id,
    numeroExibicao: numeroExibicao(titulo.conta.pedido),
    numeroParcela: titulo.parcela.numeroParcela,
    dataVencimento: titulo.parcela.dataVencimento,
    valorAplicado: round2(Number(cobranca.valorCobrado)),
    saldoRestante: round2(avaliacao.saldoCobravel - Number(cobranca.valorCobrado))
});

const rotuloNota = (titulo) => numeroExibicao(titulo.conta.pedido) || `parcela ${titulo.parcela.numeroParcela}`;

router.post('/receber', checkCobrador, async (req, res) => {
    try {
        const { clienteId, parcelaIds, formaPagamentoNome } = req.body;
        const observacao = typeof req.body.observacao === 'string' ? req.body.observacao.trim().slice(0, 500) : '';

        if (!Array.isArray(parcelaIds) || parcelaIds.length < 1 || parcelaIds.length > MAX_NOTAS_RECEBER
            || !parcelaIds.every(id => typeof id === 'string' && id) || new Set(parcelaIds).size !== parcelaIds.length) {
            return res.status(400).json({ error: `Marque de 1 a ${MAX_NOTAS_RECEBER} notas, sem repetir.`, codigo: 'PARCELAS_INVALIDAS' });
        }
        if (!clienteId || typeof clienteId !== 'string') {
            return res.status(400).json({ error: 'Informe o cliente.', codigo: 'CLIENTE_DIVERGENTE' });
        }
        if (!FORMAS_RECEBER.includes(formaPagamentoNome)) {
            return res.status(400).json({ error: 'Escolha a forma de pagamento: Dinheiro, Pix, Cartão ou Outro.', codigo: 'FORMA_INVALIDA' });
        }
        const valorNum = typeof req.body.valor === 'string' ? Number(req.body.valor.replace(',', '.')) : Number(req.body.valor);
        if (!Number.isFinite(valorNum) || centavos(valorNum) <= 0) {
            return res.status(400).json({ error: 'Informe o valor recebido.', codigo: 'VALOR_INVALIDO' });
        }
        const valorCent = centavos(valorNum);

        const cfg = await cfgInad.get(); // fora da transação
        const cfgCaixa = await cfgConferencia.get();
        const hoje = hojeSP();
        const agora = new Date();
        const admin = !!req._perms.admin;

        const resultado = await prisma.$transaction(async (tx) => {
            await travarParcelas(tx, parcelaIds);
            const titulos = await carregarTitulos(tx, { parcelaIds });
            const porParcela = new Map(titulos.map(t => [t.parcela.id, t]));

            // Nota de outro cliente no lote = pedido malformado (400, nada gravado)
            if (titulos.some(t => t.conta.clienteId !== clienteId)) {
                return recusa(400, 'CLIENTE_DIVERGENTE', 'Há nota de outro cliente na seleção. Escolha o cliente de novo.');
            }
            const avaliar = (titulo) => avaliarTitulo({
                ...titulo, contexto: 'COBRAR', usuarioId: req.user.id, admin, cfg, hojeSP: hoje
            });

            // Toque repetido: as notas já têm COBRADA — se é DESTE usuário, de hoje, mesma forma e
            // a mesma soma, é o mesmo recebimento (200, nada gravado); qualquer outra coisa = 409.
            const jaCobradas = await tx.cobrancaRota.findMany({
                where: { parcelaId: { in: parcelaIds }, status: 'COBRADA' },
                orderBy: { createdAt: 'asc' }
            });
            if (jaCobradas.length) {
                const itens = jaCobradas.map(c => itemDoLote({ cobranca: c, titulo: porParcela.get(c.parcelaId), avaliacao: avaliar(porParcela.get(c.parcelaId)) }));
                const mesmoRecebimento = jaCobradas.every(c => c.cobradoPorId === req.user.id
                        && c.dataReferencia === hoje && c.formaPagamentoNome === formaPagamentoNome)
                    && jaCobradas.reduce((s, c) => s + centavos(c.valorCobrado), 0) === valorCent;
                if (mesmoRecebimento) {
                    const cobradas = new Set(jaCobradas.map(c => c.parcelaId));
                    return {
                        repetido: true, itens, avisos: [],
                        naoAplicadas: parcelaIds.filter(id => !cobradas.has(id))
                            .map(id => ({ parcelaId: id, numeroExibicao: numeroExibicao(porParcela.get(id)?.conta.pedido) }))
                    };
                }
                return {
                    ...recusa(409, 'JA_REGISTRADO', 'Alguma dessas notas já tem um recebimento registrado. Atualize a lista e confira antes de registrar de novo.'),
                    extra: { itens: itens.map(i => ({ parcelaId: i.parcelaId, numeroExibicao: i.numeroExibicao, numeroParcela: i.numeroParcela })) }
                };
            }

            // Cada nota tem que continuar cobrável AGORA (relida com a parcela travada)
            const indisponiveis = [];
            const livres = [];
            for (const parcelaId of parcelaIds) {
                const titulo = porParcela.get(parcelaId);
                if (!titulo) {
                    indisponiveis.push({ parcelaId, numeroExibicao: null, numeroParcela: null, codigo: 'PARCELA_NAO_ENCONTRADA', motivo: 'Nota não encontrada.' });
                    continue;
                }
                const avaliacao = avaliar(titulo);
                if (avaliacao.situacao !== 'LIVRE') {
                    indisponiveis.push({
                        parcelaId, numeroExibicao: numeroExibicao(titulo.conta.pedido),
                        numeroParcela: titulo.parcela.numeroParcela, codigo: avaliacao.codigo, motivo: avaliacao.motivo
                    });
                    continue;
                }
                livres.push({ titulo, avaliacao });
            }
            if (indisponiveis.length) {
                return {
                    ...recusa(409, 'TITULO_INDISPONIVEL', indisponiveis.length === 1
                        ? 'Uma das notas não pode mais ser cobrada. Nada foi registrado.'
                        : `${indisponiveis.length} notas não podem mais ser cobradas. Nada foi registrado.`),
                    extra: { itens: indisponiveis }
                };
            }

            // Alocação em centavos: nota mais antiga primeiro
            const ordenadas = ordenarMaisAntigoPrimeiro(livres.map(l => l.titulo))
                .map(t => livres.find(l => l.titulo === t));
            const { aplicados, sobra } = alocarEmCentavos(valorCent, ordenadas.map(l => centavos(l.avaliacao.saldoCobravel)));
            if (sobra > 0) {
                const totalCent = valorCent - sobra;
                return recusa(400, 'VALOR_INVALIDO', `O valor (R$ ${fmtBRL(valorCent / 100)}) é maior que o que falta cobrar nas notas marcadas (R$ ${fmtBRL(totalCent / 100)}).`);
            }

            const { recusa: caixaFechado, situacao: sitCaixa } = await recusaSeCaixaFechado(tx, req.user.id, cfgCaixa, hoje);
            if (caixaFechado) return caixaFechado;

            const itens = [];
            const naoAplicadas = [];
            const avisosBoleto = [];
            for (const [i, { titulo, avaliacao }] of ordenadas.entries()) {
                const aplicadoCent = aplicados[i];
                if (aplicadoCent <= 0) {
                    naoAplicadas.push({ parcelaId: titulo.parcela.id, numeroExibicao: numeroExibicao(titulo.conta.pedido) });
                    continue;
                }
                const data = dadosCobrada(
                    { valor: aplicadoCent / 100, formaPagamentoNome, observacao }, req.user.id, { agora, dia: hoje }
                );
                // Nota pendurada na carga (do usuário, ou de outro quando admin) usa a cobrança que já existe
                const pendente = avaliacao.cobrancaAtiva?.status === 'PENDENTE' ? avaliacao.cobrancaAtiva : null;
                const cobranca = pendente
                    ? await tx.cobrancaRota.update({ where: { id: pendente.id, status: 'PENDENTE' }, data })
                    : await tx.cobrancaRota.create({
                        data: { parcelaId: titulo.parcela.id, destinadoParaId: req.user.id, criadoPorId: req.user.id, ...data }
                    });
                itens.push(itemDoLote({ cobranca, titulo, avaliacao }));
                if (avaliacao.avisos.some(a => a.codigo === 'BOLETO_ATIVO')) avisosBoleto.push(rotuloNota(titulo));
            }

            const avisos = [];
            if (avisosBoleto.length) {
                avisos.push({
                    codigo: 'BOLETO_ATIVO',
                    texto: `${avisosBoleto.join(', ')}: há boleto ativo. Se a nota ficar quitada, o Caixa cancela o boleto na baixa; se ficar parcial, o boleto continua ativo.`
                });
            }
            if (formaPagamentoNome === 'Dinheiro' && sitCaixa.dinheiroConferido) {
                avisos.push({
                    codigo: 'CAIXA_CONFERIDO',
                    texto: 'O dinheiro do seu caixa de hoje já tinha sido conferido. Este valor muda o total a prestar, então a conferência será refeita.'
                });
            }
            return {
                repetido: false, itens, naoAplicadas, avisos,
                pedidoUnico: itens.length === 1 ? ordenadas.find(l => l.titulo.parcela.id === itens[0].parcelaId).titulo.conta.pedidoId : null,
                notas: itens.map(i => `${i.numeroExibicao || `parcela ${i.numeroParcela}`} (R$ ${fmtBRL(i.valorAplicado)})`)
            };
        }, OPCOES_TX);

        if (resultado.erro) return responderRecusa(res, resultado);

        // Histórico no cliente (best-effort, FORA da transação): um registro por recebimento
        if (!resultado.repetido) {
            try {
                await prisma.atendimento.create({
                    data: {
                        tipo: 'FINANCEIRO',
                        observacao: `Recebimento em rota: R$ ${fmtBRL(valorCent / 100)} (${formaPagamentoNome}) — ${resultado.notas.join(', ')} — aguardando baixa no caixa${observacao ? ` | ${observacao}` : ''}`,
                        clienteId,
                        idVendedor: req.user.id,
                        pedidoId: resultado.pedidoUnico || null
                    }
                });
            } catch (logErr) {
                console.error('[CobrancaRota] Falha no histórico do recebimento (já registrado):', logErr.message);
            }
        }

        res.json({
            message: resultado.repetido
                ? 'Este recebimento já estava registrado. Nada foi gravado de novo.'
                : 'Recebimento registrado! Entrou no seu caixa de hoje.',
            repetido: resultado.repetido,
            total: valorCent / 100,
            itens: resultado.itens,
            naoAplicadas: resultado.naoAplicadas,
            avisos: resultado.avisos
        });
    } catch (error) {
        // Outra requisição mexeu na cobrança PENDENTE entre a leitura e a gravação (já travado, mas por garantia)
        if (error.code === 'P2025') return res.status(409).json({ error: 'Uma das notas acabou de mudar. Atualize a lista e confira.', codigo: 'JA_REGISTRADO' });
        console.error('[CobrancaRota] Erro ao receber de um cliente:', error);
        res.status(500).json({ error: 'Erro ao registrar o recebimento.' });
    }
});

// ── GET /clientes-devendo?ids=a,b,c — quanto cada cliente tem de nota cobrável (botão "Receber" no cartão da entrega) ──
// Só títulos LIVRES no contexto COBRAR (o pedido da própria entrega pendente fica de fora pela
// regra ENTREGA_DA_MINHA_CARGA / ENTREGA_EM_CARGA). Cliente sem nota cobrável não aparece no objeto. Só leitura.
router.get('/clientes-devendo', checkCobrador, async (req, res) => {
    try {
        const ids = [...new Set(String(req.query.ids || '').split(',').map(s => s.trim()).filter(Boolean))];
        if (ids.length > 100) {
            return res.status(400).json({ error: 'Informe no máximo 100 clientes.', codigo: 'PARAMETRO_INVALIDO' });
        }
        if (!ids.length) return res.json({});

        const cfg = await cfgInad.get();
        const hoje = hojeSP();
        const resposta = {};
        for (let i = 0; i < ids.length; i += LIMITE_CLIENTES_BUSCA) {
            const titulos = await carregarTitulos(prisma, { clienteIds: ids.slice(i, i + LIMITE_CLIENTES_BUSCA) });
            for (const titulo of titulos) {
                const a = avaliarTitulo({
                    ...titulo, contexto: 'COBRAR', usuarioId: req.user.id, admin: !!req._perms.admin, cfg, hojeSP: hoje
                });
                if (a.situacao !== 'LIVRE') continue;
                const r = resposta[titulo.conta.clienteId] || (resposta[titulo.conta.clienteId] = { quantidade: 0, total: 0, vencidas: 0, totalVencido: 0 });
                r.quantidade++;
                r.total = round2(r.total + a.saldoCobravel);
                if (titulo.parcela.dataVencimento && new Date(titulo.parcela.dataVencimento).toISOString().slice(0, 10) < hoje) {
                    r.vencidas++;
                    r.totalVencido = round2(r.totalVencido + a.saldoCobravel);
                }
            }
        }
        res.json(resposta);
    } catch (error) {
        console.error('[CobrancaRota] Erro ao consultar clientes devendo:', error);
        res.status(500).json({ error: 'Erro ao consultar os clientes.' });
    }
});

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
        const cfgCaixa = await cfgConferencia.get();
        const hoje = hojeSP(); // o MESMO dia na avaliação, na checagem do caixa e na gravação
        const resultado = await prisma.$transaction(async (tx) => {
            await travarParcelas(tx, [parcelaId]);
            const [titulo] = await carregarTitulos(tx, { parcelaIds: [parcelaId] });
            if (!titulo) return recusa(404, 'PARCELA_NAO_ENCONTRADA', 'Parcela não encontrada.');

            const a = avaliarTitulo({
                ...titulo, contexto: 'COBRAR', usuarioId: req.user.id, admin: !!req._perms.admin, cfg, hojeSP: hoje
            });
            const impedimento = validarTituloEValor(a, req.body.valor);
            if (impedimento) return impedimento;
            const { recusa: caixaFechado } = await recusaSeCaixaFechado(tx, req.user.id, cfgCaixa, hoje);
            if (caixaFechado) return caixaFechado;

            const data = dadosCobrada(req.body, req.user.id, { dia: hoje });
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
        const cfgCaixa = await cfgConferencia.get();
        const hoje = hojeSP(); // o MESMO dia na avaliação, na checagem do caixa e na gravação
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
                ignorarCobrancaId: cobranca.id, cfg, hojeSP: hoje
            });
            const impedimento = validarTituloEValor(a, req.body.valor);
            if (impedimento) return impedimento;
            const { recusa: caixaFechado } = await recusaSeCaixaFechado(tx, req.user.id, cfgCaixa, hoje);
            if (caixaFechado) return caixaFechado;

            return {
                cobranca: await tx.cobrancaRota.update({
                    where: { id: cobranca.id, status: 'PENDENTE' },
                    data: dadosCobrada(req.body, req.user.id, { dia: hoje }),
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
// Mesma trava do registro: só grava se a cobrança continua PENDENTE (um "cobrada" que chegou
// no meio do caminho nunca é sobrescrito) — count 0 = 409.
router.post('/:id/nao-cobrada', checkCobrador, async (req, res) => {
    try {
        const { responsavelTipo, observacao } = req.body;
        if (!['VENDEDOR', 'ESCRITORIO'].includes(responsavelTipo)) {
            return res.status(400).json({ error: 'Informe quem fica responsável: VENDEDOR ou ESCRITORIO.', codigo: 'RESPONSAVEL_INVALIDO' });
        }

        const referencia = await prisma.cobrancaRota.findUnique({
            where: { id: req.params.id },
            select: { parcelaId: true }
        });
        if (!referencia) return res.status(404).json({ error: 'Cobrança não encontrada.', codigo: 'NAO_ENCONTRADA' });

        const resultado = await prisma.$transaction(async (tx) => {
            await travarParcelas(tx, [referencia.parcelaId]);
            const cobranca = await tx.cobrancaRota.findUnique({
                where: { id: req.params.id },
                include: INCLUDE_PADRAO
            });
            if (!cobranca) return recusa(404, 'NAO_ENCONTRADA', 'Cobrança não encontrada.');
            if (cobranca.status !== 'PENDENTE') return recusa(409, 'JA_REGISTRADA', 'Esta cobrança já foi registrada.');
            if (!req._perms.admin && cobranca.embarque && cobranca.embarque.responsavelId !== req.user.id) {
                return recusa(403, 'OUTRO_MOTORISTA', 'Esta cobrança está na carga de outro motorista.');
            }

            // Vendedor responsável = vendedor da carteira do cliente (só para acompanhamento)
            const responsavelVendedorId = responsavelTipo === 'VENDEDOR'
                ? (cobranca.parcela?.contaReceber?.cliente?.idVendedor || null)
                : null;

            const { count } = await tx.cobrancaRota.updateMany({
                where: { id: cobranca.id, status: 'PENDENTE' },
                data: {
                    status: 'NAO_COBRADA',
                    cobradoPorId: req.user.id,
                    cobradoEm: new Date(),
                    dataReferencia: hojeSP(),
                    responsavelTipo,
                    responsavelVendedorId,
                    observacao: observacao || null
                }
            });
            if (count !== 1) return MUDOU_NO_MEIO;
            return { cobranca: await tx.cobrancaRota.findUnique({ where: { id: cobranca.id }, include: INCLUDE_PADRAO }) };
        }, OPCOES_TX);

        if (resultado.erro) return responderRecusa(res, resultado);
        const atualizada = resultado.cobranca;

        // Histórico no cliente (best-effort, FORA da transação)
        try {
            await prisma.atendimento.create({
                data: {
                    tipo: 'FINANCEIRO',
                    observacao: `Cobrança em rota NÃO realizada (parcela ${atualizada.parcela.numeroParcela}) — responsável: ${responsavelTipo === 'VENDEDOR' ? 'vendedor' : 'escritório'}${observacao ? ` | ${observacao}` : ''}`,
                    clienteId: atualizada.parcela.contaReceber.clienteId,
                    idVendedor: req.user.id,
                    pedidoId: atualizada.parcela.contaReceber.pedidoId || null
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

        const cfgCaixa = await cfgConferencia.get(); // fora da transação
        const resultado = await prisma.$transaction(async (tx) => {
            await travarParcelas(tx, [referencia.parcelaId]);
            const cobranca = await tx.cobrancaRota.findUnique({
                where: { id: req.params.id },
                select: { id: true, status: true, embarqueId: true, cobradoPorId: true, dataReferencia: true }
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

            // Desfazer COBRADA mexe no "a prestar" do dia em que foi registrada: caixa já
            // fechado/conferido não se altera. (NAO_COBRADA não tem dinheiro — não checa.)
            if (cobranca.status === 'COBRADA' && cobranca.cobradoPorId && cobranca.dataReferencia) {
                const sit = await situacaoDoCaixaParaLancar(cobranca.cobradoPorId, cobranca.dataReferencia, { db: tx, cfg: cfgCaixa });
                if (sit.fechado) {
                    const dono = cobranca.cobradoPorId === req.user.id ? 'Seu caixa' : 'O caixa de quem registrou';
                    return recusa(409, 'CAIXA_FECHADO', `${dono} de ${dataBR(cobranca.dataReferencia)} já foi fechado. Peça a reabertura para desfazer este registro.`);
                }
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
