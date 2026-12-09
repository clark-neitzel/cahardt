/**
 * Contas a Pagar — Fase 1 do módulo financeiro.
 * Espelha as convenções de routes/contasReceber.js (permissões, ledger, Decimal).
 *
 * Permissões:
 *   ver      → admin ou Pode_Acessar_Contas_Pagar
 *   escrever → admin ou Pode_Baixar_Contas_Pagar (criar, editar, baixar, cancelar, estornar, reenviar)
 */

const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const router = express.Router();
const prisma = require('../config/database');
const verificarAuth = require('../middlewares/authMiddleware');
const contasPagarCaSyncService = require('../services/contasPagarCaSyncService');
const custoForaDaCurva = require('../services/custoForaDaCurvaService');
const categoriaDespesaService = require('../services/categoriaDespesaService');
const contaAzulService = require('../services/contaAzulService');
const anexoService = require('../services/anexoService');
// App é o dono do financeiro: com esta chave ligada, Contas a Pagar não envia mais ao CA
// (a despesa/baixa nasce "só no app"). A forma/banco continuam sendo capturados p/ os saldos.
const { CA_SOMENTE_LEITURA } = require('../config/contaAzulModo');

// PDF da despesa: salvo em disco na pasta backend/uploads/contas-pagar/ (máx 30 MB, somente PDF).
// ATENÇÃO: tem que ser '../uploads' (backend/uploads) — é a pasta persistida entre deploys, a mesma
// do certificado/XMLs/tarefas. Até 07/2026 estava '../../uploads', que no container resolve para
// /uploads (fora do app): o upload funcionava, mas o arquivo sumia no deploy seguinte e o
// "Visualizar" devolvia "Arquivo PDF não encontrado no servidor".
const PDF_DIR = path.join(__dirname, '../uploads/contas-pagar');
const PDF_DIR_LEGADO = path.join(__dirname, '../../uploads/contas-pagar');
if (!fs.existsSync(PDF_DIR)) fs.mkdirSync(PDF_DIR, { recursive: true });

/**
 * Resolve onde o PDF está de fato: caminho gravado no banco, pasta nova ou pasta legada
 * (despesas anexadas antes da correção guardaram o caminho antigo). Devolve null se sumiu.
 */
function localizarPdf(pdfPath) {
    if (!pdfPath) return null;
    if (fs.existsSync(pdfPath)) return pdfPath;
    const nome = path.basename(pdfPath);
    for (const dir of [PDF_DIR, PDF_DIR_LEGADO]) {
        const alt = path.join(dir, nome);
        if (fs.existsSync(alt)) return alt;
    }
    return null;
}

const uploadPdf = multer({
    storage: multer.diskStorage({
        destination: (_req, _file, cb) => {
            try { fs.mkdirSync(PDF_DIR, { recursive: true }); cb(null, PDF_DIR); } catch (e) { cb(e); }
        },
        filename: (req, _file, cb) => cb(null, `${Date.now()}-${req.params.id}.pdf`)
    }),
    limits: { fileSize: 30 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
        if (file.mimetype === 'application/pdf') cb(null, true);
        else cb(new Error('Somente arquivos PDF são aceitos.'));
    }
});

const getPerms = async (userId) => {
    const vendedor = await prisma.vendedor.findUnique({
        where: { id: userId },
        select: { permissoes: true }
    });
    return typeof vendedor?.permissoes === 'string'
        ? JSON.parse(vendedor.permissoes)
        : (vendedor?.permissoes || {});
};

const checkAcesso = async (req, res, next) => {
    const perms = req._perms || await getPerms(req.user.id);
    req._perms = perms;
    if (!perms.admin && !perms.Pode_Acessar_Contas_Pagar) {
        return res.status(403).json({ error: 'Sem permissão para acessar contas a pagar.' });
    }
    next();
};

const checkEscrita = async (req, res, next) => {
    const perms = req._perms || await getPerms(req.user.id);
    req._perms = perms;
    if (!perms.admin && !perms.Pode_Baixar_Contas_Pagar) {
        return res.status(403).json({ error: 'Sem permissão para alterar contas a pagar.' });
    }
    next();
};

// Mexer nos PRODUTOS de uma despesa já lançada mexe em estoque e custo (às vezes de mês
// fechado) — é a mesma natureza de "corrigir a entrada de uma nota", então usa a MESMA
// permissão, `Pode_Corrigir_Entrada_Estoque` (decisão do gerente, 08/2026). Molde:
// notasEntrada.js → checkCorrigirEstoque. O frontend precisa checar exatamente esta chave.
const checkEditarItens = async (req, res, next) => {
    const perms = req._perms || await getPerms(req.user.id);
    req._perms = perms;
    if (!perms.admin && !perms.Pode_Corrigir_Entrada_Estoque) {
        return res.status(403).json({ error: 'Sem permissão para corrigir os produtos de uma despesa já lançada.' });
    }
    next();
};

// Editar pagamento já lançado / despesa QUITADA (decisão do dono, 10/2026): permissão PRÓPRIA,
// separada de Pode_Baixar_Contas_Pagar. O frontend precisa checar exatamente esta chave.
const podeEditarPagamento = (perms) => !!(perms && (perms.admin || perms.Pode_Editar_Pagamento_Pagar === true));
const checkEditarPagamento = async (req, res, next) => {
    const perms = req._perms || await getPerms(req.user.id);
    req._perms = perms;
    if (!podeEditarPagamento(perms)) {
        return res.status(403).json({ error: 'Sem permissão para editar pagamentos já lançados.' });
    }
    next();
};
const ymdSP = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });

const num = (v) => (v == null ? null : Number(v));
const round2 = (v) => Math.round(Number(v) * 100) / 100;

// Mapa id → nome do banco/caixa (tabela local contas_financeiras, UUIDs do CA).
// Cache curto: a lista quase não muda e a listagem chama a cada request.
let _bancosCache = { mapa: null, em: 0 };
const mapaBancos = async () => {
    if (_bancosCache.mapa && Date.now() - _bancosCache.em < 5 * 60 * 1000) return _bancosCache.mapa;
    try {
        const contas = await prisma.contaFinanceira.findMany({ select: { id: true, nomeBanco: true } });
        const mapa = Object.fromEntries(contas.map((c) => [c.id, c.nomeBanco]));
        _bancosCache = { mapa, em: Date.now() };
        return mapa;
    } catch (e) {
        console.warn('[ContasPagar] Falha ao montar mapa de bancos:', e.message);
        return _bancosCache.mapa || {};
    }
};

// Baixa "travada" para data/banco: veio do Conta Azul/DDA/importação ou já foi enviada ao CA —
// mudar aqui deixaria o app diferente do CA (o CA não é atualizado). Só forma e observação liberadas.
const baixaTravada = (pg) =>
    ['CA', 'IMPORTADO_CA', 'DDA'].includes(pg.origem) || !!pg.idBaixaCA || ['ENVIADO', 'ENVIANDO'].includes(pg.statusEnvioCA);

const formatarPagamento = (pg, bancos = {}) => ({
    id: pg.id,
    valorPago: num(pg.valorPago),
    juros: num(pg.juros) || 0,
    multa: num(pg.multa) || 0,
    desconto: num(pg.desconto) || 0,
    formaPagamento: pg.formaPagamento,
    dataPagamento: pg.dataPagamento,
    observacao: pg.observacao || null,
    origem: pg.origem,
    temBaixaCA: !!pg.idBaixaCA,
    baixaTravada: baixaTravada(pg),
    estornado: pg.estornado,
    contaFinanceiraCaId: pg.contaFinanceiraCaId || null,
    banco: (pg.contaFinanceiraCaId && bancos[pg.contaFinanceiraCaId]) || null
});

// anexosResumo: Map contaId → { qtd, temEspelho } (anexoService.resumoPorContas)
const qtdAnexosDe = (c, resumo) => {
    const r = resumo && resumo.get(c.id);
    const base = r ? r.qtd : 0;
    return base + (c.pdfPath && !(r && r.temEspelho) ? 1 : 0);
};

const formatarConta = (c, bancos = {}, anexosResumo = null) => ({
    id: c.id,
    descricao: c.descricao,
    categoria: c.categoria,
    numeroNota: c.numeroNota,
    valorTotal: num(c.valorTotal),
    status: c.status,
    statusEnvioCA: c.statusEnvioCA,
    erroEnvioCA: c.erroEnvioCA,
    origem: c.origem,
    observacoes: c.observacoes,
    competencia: c.competencia,
    // Condição de pagamento da despesa (forma + banco/caixa) — editável em PUT /:id
    metodoPagamentoCA: c.metodoPagamentoCA || null,
    contaFinanceiraCaId: c.contaFinanceiraCaId || null,
    // Despesa que nasceu de NF-e/NFS-e: o fornecedor vem da nota e não pode ser trocado
    fornecedorTravado: ['NFE', 'NFSE'].includes(c.origem) || !!c.notaEntrada,
    // PDF: se tem arquivo, expõe true + nome do arquivo (sem o caminho completo)
    temPdf: !!c.pdfPath,
    pdfNome: c.pdfPath ? path.basename(c.pdfPath) : null,
    // Anexos múltiplos (tabela `anexos`). O PDF antigo conta como 1 mesmo antes do backfill (espelho ainda não criado).
    qtdAnexos: qtdAnexosDe(c, anexosResumo),
    temAnexo: qtdAnexosDe(c, anexosResumo) > 0,
    fornecedor: c.fornecedor
        ? { id: c.fornecedor.id, razaoSocial: c.fornecedor.razaoSocial, nomeFantasia: c.fornecedor.nomeFantasia, cnpjCpf: c.fornecedor.cnpjCpf || null }
        : null,
    parcelas: (c.parcelas || []).map((p) => ({
        id: p.id,
        numeroParcela: p.numeroParcela,
        valor: num(p.valor),
        dataVencimento: p.dataVencimento,
        status: p.status,
        dataPagamento: p.dataPagamento,
        valorPago: num(p.valorPago),
        baixadoViaCA: p.baixadoViaCA,
        // NF(s) vinculadas a ESTA parcela (nota que chegou depois de a despesa já estar lançada)
        notasVinculadas: (p.notasVinculadas || []).map((v) => ({
            notaEntradaId: v.notaEntradaId,
            numero: v.notaEntrada?.numero || null,
            chave: v.notaEntrada?.chave || null,
            valorVinculado: num(v.valorVinculado)
        })),
        pagamentos: (p.pagamentos || []).map((pg) => formatarPagamento(pg, bancos))
    }))
});

// Saldo restante da parcela considerando ledger não estornado (pago + desconto)
const saldoParcela = (parcela) => {
    const pagamentos = (parcela.pagamentos || []).filter((pg) => !pg.estornado);
    const quitado = pagamentos.reduce((s, pg) => s + Number(pg.valorPago) + Number(pg.desconto), 0);
    return Math.max(0, Number(parcela.valor) - quitado);
};

// ── GET /categorias — categorias de despesa da TABELA LOCAL (categorias_despesa).
// A tabela é alimentada por todos os caminhos que salvam despesa (importação do CA,
// notas de entrada, despesa manual via categoriaDespesaService.garantirIds) — não
// depende do token do CA. O CA entra só como complemento quando estiver conectado.
router.get('/categorias', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const locais = await prisma.categoriaDespesa.findMany({
            select: { id: true, nome: true },
            orderBy: { nome: 'asc' }
        });
        // Complemento: categoria que existe no CA mas nunca foi usada aqui (CA fora → [])
        let doCA = [];
        try {
            doCA = await contasPagarCaSyncService.listarCategoriasDespesaSeguro();
        } catch (_) {
            doCA = [];
        }
        const nomesLocais = new Set(locais.map((c) => c.nome));
        const extras = doCA.filter((c) => c?.nome && !nomesLocais.has(c.nome));
        const todas = [...locais, ...extras].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
        res.json(todas);
    } catch (error) {
        console.error('Erro ao listar categorias de despesa:', error);
        res.json([]); // frontend tem fallback
    }
});

// ── GET /opcoes-baixa — bancos/caixas do CA + formas de pagamento (para "já paguei") ──
router.get('/opcoes-baixa', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const contasFinanceiras = await contasPagarCaSyncService.listarContasFinanceirasSeguro();
        res.json({ contasFinanceiras, metodosPagamento: contasPagarCaSyncService.METODOS_PAGAMENTO_BAIXA });
    } catch (error) {
        console.error('Erro ao listar opções de baixa:', error);
        res.json({ contasFinanceiras: [], metodosPagamento: contasPagarCaSyncService.METODOS_PAGAMENTO_BAIXA });
    }
});

// ── GET /produtos-opcoes — produtos do catálogo para lançar compra na despesa manual ──
// Só o catálogo de produtos (tabela `produto`) — insumos PCP NÃO entram aqui, igual ao
// de-para das Notas Recebidas. Retorna { value:'PROD:<id>', nome, unidade, sub }.
router.get('/produtos-opcoes', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const produtos = await prisma.produto.findMany({
            where: { ativo: true },
            select: { id: true, codigo: true, nome: true, unidade: true, categoria: true },
            orderBy: { nome: 'asc' }
        });
        res.json(produtos.map((p) => ({
            value: `PROD:${p.id}`,
            nome: p.nome,
            unidade: p.unidade,
            sub: `Produto${p.codigo ? ` · ${p.codigo}` : ''}${p.categoria ? ` · ${p.categoria}` : ''}`
        })));
    } catch (error) {
        console.error('Erro ao listar opções de produto:', error);
        res.status(500).json({ error: 'Erro ao listar produtos.' });
    }
});

// Filtro de tipo de pagamento: helper compartilhado (utils/filtroMetodoPagamento.js)
const { montarFiltroMetodo } = require('../utils/filtroMetodoPagamento');

// ── GET / — listar contas com KPIs ──
router.get('/', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const { busca, descricao, status, categoria, mes, de, ate, metodo } = req.query;

        const hoje = new Date();
        hoje.setHours(0, 0, 0, 0);

        // Período por vencimento: de..ate. Aceita DATA (YYYY-MM-DD) ou MÊS (YYYY-MM);
        // compat: `mes` = de=ate=mês. Vazio nas duas pontas = sem limite (todas as datas).
        // Início de `de`: dia (00:00) ou 1º dia do mês. Fim de `ate`: dia (23:59) ou último dia do mês.
        const parseInicio = (v) => {
            if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(Number(v.slice(0, 4)), Number(v.slice(5, 7)) - 1, Number(v.slice(8, 10)), 0, 0, 0, 0);
            if (/^\d{4}-\d{2}$/.test(v)) return new Date(Number(v.slice(0, 4)), Number(v.slice(5, 7)) - 1, 1);
            return null;
        };
        const parseFim = (v) => {
            if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(Number(v.slice(0, 4)), Number(v.slice(5, 7)) - 1, Number(v.slice(8, 10)), 23, 59, 59, 999);
            if (/^\d{4}-\d{2}$/.test(v)) return new Date(Number(v.slice(0, 4)), Number(v.slice(5, 7)), 0, 23, 59, 59, 999);
            return null;
        };

        let inicioMes = parseInicio(de) || parseInicio(mes) || new Date(2000, 0, 1);
        let fimMes = parseFim(ate) || parseFim(mes) || new Date(2999, 11, 31, 23, 59, 59, 999);
        if (inicioMes > fimMes) { const t = inicioMes; inicioMes = fimMes; fimMes = t; } // normaliza ordem

        const where = {
            parcelas: { some: { dataVencimento: { gte: inicioMes, lte: fimMes } } }
        };
        // Obs.: o filtro de status é aplicado no frontend por PARCELA (Aberto/Vencido/
        // Parcial/Pago), que não corresponde 1:1 ao status da CONTA (ABERTO/QUITADO).
        // Filtrar aqui por conta.status esconderia parcelas (ex.: "Vencido"/"Pago" não
        // são status de conta). Então não pré-filtramos por status no backend.
        if (categoria) where.categoria = { equals: categoria, mode: 'insensitive' };
        // Tipo de pagamento (metodoPagamentoCA): aceita vários separados por vírgula.
        // Grupos: BOLETO, CARTAO (crédito+débito+link), PIX, NAO_INFORMADO (null), OUTROS (demais tipos); ou o valor cru do enum do CA.
        // Atenção: `in`/`not` do Prisma ignoram null — o "Não informado" entra por OR explícito.
        const filtroMetodo = montarFiltroMetodo(metodo);
        if (filtroMetodo) where.AND = [filtroMetodo];
        if (busca) {
            where.OR = [
                { numeroNota: { contains: busca, mode: 'insensitive' } },
                { fornecedor: { razaoSocial: { contains: busca, mode: 'insensitive' } } },
                { fornecedor: { nomeFantasia: { contains: busca, mode: 'insensitive' } } }
            ];
        }

        // Filtro separado de descrição (AND com busca/fornecedor e demais filtros)
        if (descricao && String(descricao).trim()) {
            where.AND = [...(where.AND || []), { descricao: { contains: String(descricao).trim(), mode: 'insensitive' } }];
        }

        const contas = await prisma.contaPagar.findMany({
            where,
            include: {
                notaEntrada: { select: { id: true } },
                fornecedor: { select: { id: true, razaoSocial: true, nomeFantasia: true, cnpjCpf: true } },
                parcelas: {
                    orderBy: { numeroParcela: 'asc' },
                    include: {
                        pagamentos: { orderBy: { dataPagamento: 'asc' } },
                        // NF que chegou depois e foi vinculada a esta parcela
                        notasVinculadas: {
                            include: { notaEntrada: { select: { numero: true, chave: true } } }
                        }
                    }
                }
            },
            orderBy: { criadoEm: 'desc' }
        });

        // ── KPIs ──
        const em7dias = new Date(hoje);
        em7dias.setDate(em7dias.getDate() + 7);
        em7dias.setHours(23, 59, 59, 999);

        // Vencidas: TODAS as parcelas abertas vencidas, independente do mês filtrado
        const parcelasVencidas = await prisma.parcelaPagar.findMany({
            where: {
                status: { in: ['PENDENTE', 'PARCIAL'] },
                dataVencimento: { lt: hoje },
                contaPagar: { status: { notIn: ['CANCELADO'] }, ...(filtroMetodo || {}) }
            },
            include: { pagamentos: { where: { estornado: false } } }
        });
        const vencidas = {
            valor: round2(parcelasVencidas.reduce((s, p) => s + saldoParcela(p), 0)),
            qtd: parcelasVencidas.length
        };

        // Próximos 7 dias: parcelas abertas com vencimento entre hoje e +7d (independente do mês)
        const parcelasProx7 = await prisma.parcelaPagar.findMany({
            where: {
                status: { in: ['PENDENTE', 'PARCIAL'] },
                dataVencimento: { gte: hoje, lte: em7dias },
                contaPagar: { status: { notIn: ['CANCELADO'] }, ...(filtroMetodo || {}) }
            },
            include: { pagamentos: { where: { estornado: false } } }
        });
        const proximos7 = {
            valor: round2(parcelasProx7.reduce((s, p) => s + saldoParcela(p), 0)),
            qtd: parcelasProx7.length
        };

        // Em aberto no mês / pago no mês — sobre o conjunto filtrado por mês
        let abertoValor = 0, abertoQtd = 0;
        let pagoValor = 0;
        const parcelasComPgtoNoMes = new Set();
        for (const conta of contas) {
            if (conta.status === 'CANCELADO') continue;
            for (const p of conta.parcelas) {
                const venc = new Date(p.dataVencimento);
                const noMes = venc >= inicioMes && venc <= fimMes;
                if (noMes && (p.status === 'PENDENTE' || p.status === 'PARCIAL')) {
                    abertoValor += saldoParcela(p);
                    abertoQtd++;
                }
                for (const pg of p.pagamentos) {
                    if (pg.estornado) continue;
                    const dp = new Date(pg.dataPagamento);
                    if (dp >= inicioMes && dp <= fimMes) {
                        pagoValor += Number(pg.valorPago) + Number(pg.juros) + Number(pg.multa);
                        parcelasComPgtoNoMes.add(p.id);
                    }
                }
            }
        }

        const bancos = await mapaBancos();
        const anexosResumo = await anexoService.resumoPorContas(contas.map((c) => c.id));
        res.json({
            kpis: {
                vencidas,
                proximos7,
                abertoMes: { valor: round2(abertoValor), qtd: abertoQtd },
                pagoMes: { valor: round2(pagoValor), qtd: parcelasComPgtoNoMes.size }
            },
            contas: contas.map((c) => formatarConta(c, bancos, anexosResumo))
        });
    } catch (error) {
        console.error('Erro ao listar contas a pagar:', error);
        res.status(500).json({ error: 'Erro ao listar contas a pagar.' });
    }
});

// ── GET /:id/detalhe — dados completos da despesa: nota fiscal + itens/produtos ──
// Usado ao abrir o modal de detalhes. Traz o que a nota tinha (produtos comprados,
// observações da nota) para quem clica na despesa entender exatamente do que se trata.
router.get('/:id/detalhe', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const conta = await prisma.contaPagar.findUnique({
            where: { id: req.params.id },
            include: {
                notaEntrada: {
                    include: {
                        itens: { orderBy: { numeroItem: 'asc' } },
                        compras: {
                            where: { estornado: false },
                            include: { produto: { select: { nome: true } }, itemPcp: { select: { nome: true } } }
                        },
                        // Registro (rastro de origem): quem deu entrada na nota
                        entradaRegistradaPor: { select: { id: true, nome: true } }
                    }
                },
                // Registro (rastro de origem): quem lançou a despesa + ledger de baixas
                // (inclusive estornadas) das parcelas — tudo em UMA consulta, sem N+1.
                criadoPor: { select: { id: true, nome: true } },
                parcelas: {
                    select: {
                        numeroParcela: true,
                        // Notas vinculadas a esta parcela depois do lançamento (NotaEntradaParcela)
                        notasVinculadas: {
                            select: {
                                valorVinculado: true,
                                notaEntrada: {
                                    select: {
                                        id: true, criadoEm: true, emissao: true, dataEntrada: true, status: true,
                                        naturezaOperacao: true, fornecedorCnpj: true, fornecedorNome: true,
                                        numero: true, serie: true, chave: true, entradaRegistradaEm: true,
                                        motivoEntrada: true, manifestacaoTipo: true, manifestacaoEm: true,
                                        entradaRegistradaPor: { select: { id: true, nome: true } }
                                    }
                                }
                            }
                        },
                        pagamentos: {
                            orderBy: { criadoEm: 'asc' },
                            select: {
                                valorPago: true, dataPagamento: true, formaPagamento: true, origem: true,
                                estornado: true, estornadoEm: true, criadoEm: true,
                                registradoPor: { select: { id: true, nome: true } }
                            }
                        }
                    },
                    orderBy: { numeroParcela: 'asc' }
                }
            }
        });
        if (!conta) return res.status(404).json({ error: 'Conta não encontrada.' });

        const nota = conta.notaEntrada;
        // Mapa descrição do item na nota → produto do nosso sistema (o que aquele item alimentou)
        const vinculoPorDescricao = {};
        for (const c of (nota?.compras || [])) {
            const nome = c.produto?.nome || c.itemPcp?.nome || null;
            if (nome && c.descricaoFornecedor) vinculoPorDescricao[c.descricaoFornecedor] = nome;
        }

        // Despesa manual (sem nota): os "itens" são as compras lançadas junto com a despesa
        const comprasManuais = !nota
            ? await prisma.compraItem.findMany({
                where: { contaPagarId: conta.id, notaEntradaId: null, estornado: false },
                include: {
                    produto: { select: { nome: true } },
                    itemPcp: { select: { nome: true } }
                },
                orderBy: { criadoEm: 'asc' }
            })
            : [];

        // Registro: de onde a despesa veio (campo NOVO — só adicionado, nada removido)
        const pagamentosRegistro = [];
        for (const par of (conta.parcelas || [])) {
            for (const pg of (par.pagamentos || [])) {
                pagamentosRegistro.push({
                    numeroParcela: par.numeroParcela,
                    valorPago: num(pg.valorPago),
                    dataPagamento: pg.dataPagamento,
                    formaPagamento: pg.formaPagamento,
                    origem: pg.origem,
                    estornado: pg.estornado,
                    estornadoEm: pg.estornadoEm || null,
                    registradoPor: pg.registradoPor || null,
                    criadoEm: pg.criadoEm
                });
            }
        }
        pagamentosRegistro.sort((a, b) => new Date(a.criadoEm) - new Date(b.criadoEm));

        // Mesmo formato para a nota 1:1 (registro.nota) e para as vinculadas às parcelas
        const mapNotaRegistro = (n) => ({
            capturadaEm: n.criadoEm,
            emissao: n.emissao,
            dataEntrada: n.dataEntrada,
            status: n.status,
            naturezaOperacao: n.naturezaOperacao,
            fornecedorCnpj: n.fornecedorCnpj,
            fornecedorNome: n.fornecedorNome,
            numero: n.numero,
            serie: n.serie,
            chave: n.chave,
            entradaRegistradaEm: n.entradaRegistradaEm,
            entradaRegistradaPor: n.entradaRegistradaPor || null,
            motivoEntrada: n.motivoEntrada,
            manifestacaoTipo: n.manifestacaoTipo,
            manifestacaoEm: n.manifestacaoEm
        });
        // Notas vinculadas às parcelas, deduplicadas por nota (a mesma pode estar em várias
        // parcelas); a nota 1:1 da despesa não se repete aqui.
        const vinculadasMap = new Map();
        for (const par of (conta.parcelas || [])) {
            for (const v of (par.notasVinculadas || [])) {
                const n = v.notaEntrada;
                if (!n || n.id === conta.notaEntrada?.id) continue;
                let item = vinculadasMap.get(n.id);
                if (!item) {
                    item = { ...mapNotaRegistro(n), valorVinculado: 0, parcelas: [] };
                    vinculadasMap.set(n.id, item);
                }
                item.valorVinculado = round2(item.valorVinculado + num(v.valorVinculado));
                item.parcelas.push(par.numeroParcela);
            }
        }
        const notasVinculadasRegistro = [...vinculadasMap.values()];
        const registro = {
            criadoEm: conta.criadoEm,
            atualizadoEm: conta.atualizadoEm,
            criadoPor: conta.criadoPor || null,
            origem: conta.origem,
            statusEnvioCA: conta.statusEnvioCA,
            dataEmissao: conta.dataEmissao,
            nota: nota ? mapNotaRegistro(nota) : null,
            notasVinculadas: notasVinculadasRegistro,
            pagamentos: pagamentosRegistro
        };

        res.json({
            id: conta.id,
            origem: conta.origem,
            numeroNota: conta.numeroNota,
            chaveNfe: conta.chaveNfe,
            registro,
            nota: nota ? {
                tipo: nota.tipo,
                numero: nota.numero,
                serie: nota.serie,
                emissao: nota.emissao,
                valorTotal: num(nota.valorTotal),
                observacoes: nota.infComplementar || null,
                temXml: !!nota.xmlPath
            } : null,
            itens: nota
                ? (nota.itens || []).map((i) => ({
                    numeroItem: i.numeroItem,
                    codigo: i.codigoFornecedor,
                    ean: i.ean,
                    descricao: i.descricao,
                    ncm: i.ncm,
                    unidade: i.unidade,
                    quantidade: num(i.quantidade),
                    valorUnitario: num(i.valorUnitario),
                    valorTotal: num(i.valorTotal),
                    categoria: i.categoria,
                    infAdProd: i.infAdProd,
                    produtoVinculado: vinculoPorDescricao[i.descricao] || null
                }))
                : comprasManuais.map((c, idx) => ({
                    numeroItem: idx + 1,
                    codigo: null,
                    ean: null,
                    descricao: c.descricaoFornecedor,
                    ncm: null,
                    unidade: c.unidade,
                    quantidade: num(c.quantidade),
                    valorUnitario: num(c.custoUnitario),
                    valorTotal: num(c.valorTotal),
                    categoria: null,
                    infAdProd: null,
                    produtoVinculado: c.produto?.nome || c.itemPcp?.nome || null,
                    // Campos NOVOS (08/2026) — só ADICIONADOS: a tela de edição de produtos
                    // precisa saber qual linha é (compraItemId) e para onde ela aponta
                    // (vinculo no mesmo formato "PROD:<id>"/"PCP:<id>" do POST / e do
                    // PUT /:id/itens). Nada foi removido nem renomeado aqui.
                    compraItemId: c.id,
                    vinculo: c.produtoId ? `PROD:${c.produtoId}` : (c.itemPcpId ? `PCP:${c.itemPcpId}` : null)
                }))
        });
    } catch (error) {
        console.error('Erro ao carregar detalhe da conta a pagar:', error);
        res.status(500).json({ error: 'Erro ao carregar detalhe da despesa.' });
    }
});

// ── POST /:id/pdf — fazer upload do PDF da despesa ──
router.post('/:id/pdf', verificarAuth, checkEscrita, (req, res, next) => {
    uploadPdf.single('arquivo')(req, res, (err) => {
        if (err) return res.status(400).json({ error: err.message || 'Erro no upload do arquivo.' });
        next();
    });
}, async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ error: 'Nenhum arquivo PDF enviado.' });

        const conta = await prisma.contaPagar.findUnique({ where: { id: req.params.id } });
        if (!conta) {
            // Remove o arquivo órfão
            fs.unlink(req.file.path, () => {});
            return res.status(404).json({ error: 'Conta não encontrada.' });
        }

        // Remove PDF anterior se houver (inclusive o que ficou na pasta legada)
        const anterior = localizarPdf(conta.pdfPath);
        if (anterior) fs.unlink(anterior, () => {});

        await prisma.contaPagar.update({
            where: { id: req.params.id },
            data: { pdfPath: req.file.path }
        });
        // Dupla escrita: reflete em `anexos` (chaveLegado 'pdf:<id>'); nunca falha a rota antiga
        await anexoService.espelharPdfLegado(req.params.id, req.file.path, { id: req.user?.id, nome: req.user?.nome || null });

        res.json({
            message: 'PDF anexado com sucesso!',
            temPdf: true,
            pdfNome: path.basename(req.file.path)
        });
    } catch (error) {
        console.error('Erro ao fazer upload do PDF:', error);
        if (req.file?.path && fs.existsSync(req.file.path)) fs.unlink(req.file.path, () => {});
        res.status(500).json({ error: 'Erro ao salvar o PDF.' });
    }
});

// ── GET /:id/pdf — baixar/visualizar o PDF da despesa ──
router.get('/:id/pdf', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const conta = await prisma.contaPagar.findUnique({ where: { id: req.params.id }, select: { pdfPath: true, descricao: true } });
        if (!conta) return res.status(404).json({ error: 'Conta não encontrada.' });
        if (!conta.pdfPath) return res.status(404).json({ error: 'Nenhum PDF anexado a esta despesa.' });

        const arquivo = localizarPdf(conta.pdfPath);
        if (!arquivo) {
            return res.status(404).json({
                error: 'O arquivo deste PDF não está mais no servidor (anexo antigo, perdido numa atualização). Anexe o documento novamente.'
            });
        }

        const nome = path.basename(arquivo);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(nome)}"`);
        fs.createReadStream(arquivo).pipe(res);
    } catch (error) {
        console.error('Erro ao servir PDF:', error);
        res.status(500).json({ error: 'Erro ao carregar o PDF.' });
    }
});

// ── DELETE /:id/pdf — remover o PDF da despesa ──
router.delete('/:id/pdf', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const conta = await prisma.contaPagar.findUnique({ where: { id: req.params.id }, select: { pdfPath: true } });
        if (!conta) return res.status(404).json({ error: 'Conta não encontrada.' });
        if (!conta.pdfPath) return res.status(404).json({ error: 'Nenhum PDF para remover.' });

        const arquivo = localizarPdf(conta.pdfPath);
        if (arquivo) fs.unlink(arquivo, () => {});

        await prisma.contaPagar.update({ where: { id: req.params.id }, data: { pdfPath: null } });
        await anexoService.desativarEspelhoPdfLegado(req.params.id, { id: req.user?.id });

        res.json({ message: 'PDF removido com sucesso!', temPdf: false, pdfNome: null });
    } catch (error) {
        console.error('Erro ao remover PDF:', error);
        res.status(500).json({ error: 'Erro ao remover o PDF.' });
    }
});

// ── Validação compartilhada de parcelas do body ──
const validarParcelasBody = (parcelas) => {
    if (!Array.isArray(parcelas) || parcelas.length === 0) {
        return 'Informe ao menos uma parcela.';
    }
    for (const p of parcelas) {
        const valor = Number(p?.valor);
        if (!Number.isFinite(valor) || valor <= 0) return 'Toda parcela precisa de um valor maior que zero.';
        if (!p?.dataVencimento || isNaN(new Date(p.dataVencimento).getTime())) return 'Toda parcela precisa de uma data de vencimento válida.';
    }
    return null;
};

// Competência "YYYY-MM" (input month) → "YYYY-MM-01" (senão vira o último dia do mês anterior em SP)
const normalizaCompetencia = (v) => (/^\d{4}-\d{2}$/.test(String(v || '').trim()) ? `${String(v).trim()}-01` : v);

const parseVencimento = (v) => {
    const s = String(v);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T12:00:00-03:00`) : new Date(s);
};

// Decodifica o vínculo unificado "PROD:<id>" / "PCP:<id>" → { produtoId, itemPcpId } (o não usado = null)
const decodeVinculo = (value) => {
    const s = String(value || '');
    if (s.startsWith('PROD:')) return { produtoId: s.slice(5) || null, itemPcpId: null };
    if (s.startsWith('PCP:')) return { produtoId: null, itemPcpId: s.slice(4) || null };
    return { produtoId: null, itemPcpId: null };
};

// ── Validação compartilhada dos PRODUTOS do body (POST / e PUT /:id/itens) ──
// Uma regra só nos dois caminhos: se mudar aqui, muda nos dois. Devolve
// { erro } ou { itens } já normalizados (alvo resolvido, nome/unidade do catálogo).
const validarItensBody = async (itens) => {
    const itensBody = Array.isArray(itens) ? itens : [];
    const itensCompra = [];
    // O MESMO produto/insumo não pode aparecer duas vezes na mesma despesa (08/2026).
    // A idempotência de registrarCompras inclui a descrição do fornecedor, então duas
    // descrições diferentes apontando para o mesmo produto criariam DUAS linhas de compra —
    // e a tela usa o vínculo como identidade da linha, então o usuário editaria uma e a
    // outra mudaria junto, em silêncio. Quem comprou o mesmo produto em duas linhas da
    // nota soma as quantidades numa linha só (o valor da despesa não depende disto).
    const vistos = new Set();
    for (const it of itensBody) {
        const { produtoId, itemPcpId } = decodeVinculo(it?.vinculo);
        if (!produtoId && !itemPcpId) {
            return { erro: 'Todo produto lançado precisa estar vinculado a um item do catálogo ou insumo PCP.' };
        }
        const chaveAlvo = produtoId ? `PROD:${produtoId}` : `PCP:${itemPcpId}`;
        if (vistos.has(chaveAlvo)) {
            return { erro: `O produto "${String(it?.descricao || '').trim() || 'selecionado'}" está repetido na lista. Deixe uma linha só, somando as quantidades.` };
        }
        vistos.add(chaveAlvo);
        const quantidade = Number(it?.quantidade);
        const valorTotal = Number(it?.valorTotal);
        if (!Number.isFinite(quantidade) || quantidade <= 0) {
            return { erro: `Produto "${it?.descricao || '?'}": informe uma quantidade maior que zero.` };
        }
        if (!Number.isFinite(valorTotal) || valorTotal <= 0) {
            return { erro: `Produto "${it?.descricao || '?'}": informe um valor maior que zero.` };
        }
        let alvoNome = null;
        let alvoUnidade = null;
        if (produtoId) {
            const p = await prisma.produto.findUnique({ where: { id: produtoId }, select: { nome: true, unidade: true } });
            if (!p) return { erro: 'Produto não encontrado no catálogo.' };
            alvoNome = p.nome; alvoUnidade = p.unidade;
        } else {
            const i = await prisma.itemPcp.findUnique({ where: { id: itemPcpId }, select: { nome: true, unidade: true } });
            if (!i) return { erro: 'Insumo PCP não encontrado.' };
            alvoNome = i.nome; alvoUnidade = i.unidade;
        }
        itensCompra.push({
            produtoId, itemPcpId,
            descricao: String(it?.descricao || '').trim() || alvoNome,
            unidade: alvoUnidade,
            quantidade, valorTotal
        });
    }
    return { itens: itensCompra };
};

// ── Trava de "custo fora da curva" (20/10/2026) — despesa manual ──
// Só aviso de custo (despesa manual não tem unidade do fornecedor → sem checagem de embalagem).
// Leitura pura; roda ANTES de qualquer gravação/transação. Na edição, a linha idêntica a uma
// compra ATIVA da própria despesa (mesmo alvo, mesma quantidade e valor) não é reavaliada.
const avaliarItensDespesa = async (itens, contaId = null) => {
    let jaLancados = [];
    if (contaId) {
        jaLancados = await prisma.compraItem.findMany({
            where: { contaPagarId: contaId, estornado: false },
            select: { produtoId: true, itemPcpId: true, quantidadeFornecedor: true, valorTotal: true }
        });
    }
    const lote = [];
    for (const it of itens) {
        const quantidade = Number(it.quantidade);
        const valorTotal = Number(it.valorTotal);
        if (!(quantidade > 0) || !(valorTotal > 0)) continue;
        if (!it.produtoId && !it.itemPcpId) continue;
        const igual = jaLancados.some((c) =>
            (it.produtoId ? c.produtoId === it.produtoId : c.itemPcpId === it.itemPcpId)
            && Math.abs(Number(c.quantidadeFornecedor) - quantidade) < 0.0005
            && Math.abs(Number(c.valorTotal) - valorTotal) < 0.005);
        if (igual) continue;
        lote.push({
            chave: it.produtoId ? `PROD:${it.produtoId}` : `PCP:${it.itemPcpId}`,
            descricao: String(it.descricao || '').trim() || null,
            produtoId: it.produtoId || null, itemPcpId: it.itemPcpId || null,
            quantidade, valorTotal, fator: 1,
            checarCusto: true, checarEmbalagem: false
        });
    }
    return custoForaDaCurva.avaliarLote(lote, { excluirContaId: contaId });
};

// Porta de entrada comum de POST / e PUT /:id/itens. true = já respondeu 409.
// Falha da avaliação nunca bloqueia a gravação (só log).
const bloquearSeCustoSuspeito = async (req, res, itens, contaId, contexto) => {
    try {
        const alertas = await avaliarItensDespesa(itens, contaId);
        if (alertas.length === 0) return false;
        if (req.body?.confirmarCustoForaDaCurva === true) {
            custoForaDaCurva.logConfirmacao(alertas, req.user.id, `${contexto}${contaId ? ` conta=${contaId}` : ''}`);
            return false;
        }
        res.status(409).json(custoForaDaCurva.respostaBloqueio(alertas));
        return true;
    } catch (err) {
        console.error('[CustoForaDaCurva] Falha ao avaliar a despesa (gravação segue):', err.message);
        return false;
    }
};

// ── POST /avaliar-custo — prévia (só leitura) da trava de custo fora da curva ──
// Body: { contaId?, itens: [{ vinculo, descricao?, quantidade, valorTotal }] }
// Declarada ANTES de qualquer rota /:id.
router.post('/avaliar-custo', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const itens = (Array.isArray(req.body?.itens) ? req.body.itens : []).map((it) => ({
            ...decodeVinculo(it?.vinculo),
            descricao: it?.descricao, quantidade: it?.quantidade, valorTotal: it?.valorTotal
        }));
        const contaId = req.body?.contaId ? String(req.body.contaId) : null;
        const alertas = await avaliarItensDespesa(itens, contaId);
        res.json({ ok: true, temAlerta: alertas.length > 0, alertas });
    } catch (error) {
        console.error('Erro ao avaliar o custo da despesa:', error);
        res.status(500).json({ error: 'Erro ao avaliar o custo da despesa.' });
    }
});

// ── POST / — criar conta a pagar ──
router.post('/', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const {
            fornecedorId, descricao, categoria, categoriaCaId, numeroNota,
            competencia, observacoes, enviarCA, parcelas, itens,
            metodoPagamento, contaFinanceiraCaId, pago, dataPagamento
        } = req.body;

        if (!descricao?.trim()) return res.status(400).json({ error: 'Informe a descrição da conta.' });
        const erroParcelas = validarParcelasBody(parcelas);
        if (erroParcelas) return res.status(400).json({ error: erroParcelas });

        // A forma/banco/"já paguei" continuam sendo capturados localmente (saldos por conta),
        // mas o ENVIO ao CA só acontece se o app não estiver em modo somente-leitura.
        const enviarCAefetivo = enviarCA && !CA_SOMENTE_LEITURA;

        let fornecedor = null;
        if (fornecedorId) {
            fornecedor = await prisma.fornecedor.findUnique({ where: { id: fornecedorId } });
            if (!fornecedor) return res.status(400).json({ error: 'Fornecedor não encontrado.' });
        }
        if (enviarCA && !fornecedorId) {
            return res.status(400).json({ error: 'Informe o fornecedor.' });
        }

        // ── Condição de pagamento (forma + banco) — OBRIGATÓRIA ao enviar ao Conta Azul.
        // "Já paguei" (ex.: dinheiro saindo do caixinha) também registra a baixa e marca para quitar no CA.
        let condicaoCA = null; // { metodoPagamento, contaFinanceiraCaId }
        let pagto = null;      // preenchido só quando "já paguei"
        if (enviarCA) {
            const metodo = String(metodoPagamento || '').toUpperCase();
            if (!contasPagarCaSyncService.METODOS_BAIXA_VALIDOS.has(metodo)) {
                return res.status(400).json({ error: 'Escolha a forma de pagamento.' });
            }
            if (!contaFinanceiraCaId) {
                return res.status(400).json({ error: 'Escolha o banco/caixa da despesa.' });
            }
            condicaoCA = { metodoPagamento: metodo, contaFinanceiraCaId: String(contaFinanceiraCaId) };
            if (pago) {
                if (!dataPagamento || isNaN(new Date(dataPagamento).getTime())) {
                    return res.status(400).json({ error: 'Informe uma data de pagamento válida.' });
                }
                pagto = { ...condicaoCA, dataPagamento: parseVencimento(dataPagamento) };
            }
        }

        // ── Produtos comprados (opcional): validação antes de criar a conta ──
        const validacaoItens = await validarItensBody(itens);
        if (validacaoItens.erro) return res.status(400).json({ error: validacaoItens.erro });
        const itensCompra = validacaoItens.itens;
        // Trava de custo fora da curva (409 sem a confirmação explícita) — antes de criar a conta.
        if (itensCompra.length > 0 && await bloquearSeCustoSuspeito(req, res, itensCompra, null, 'contas-pagar POST')) return;

        const valorTotal = round2(parcelas.reduce((s, p) => s + Number(p.valor), 0));
        const includeConta = {
            fornecedor: { select: { id: true, razaoSocial: true, nomeFantasia: true, cnpjCpf: true } },
            parcelas: { orderBy: { numeroParcela: 'asc' }, include: { pagamentos: true } }
        };

        // Resolve o ID da categoria fora da transação (cria a linha se for nova)
        const categoriaDespesaId = await categoriaDespesaService.idPorNome(categoria?.trim());
        const dataEmissaoManual = competencia ? parseVencimento(normalizaCompetencia(competencia)) : new Date();

        let conta;
        await prisma.$transaction(async (tx) => {
            conta = await tx.contaPagar.create({
                data: {
                    fornecedorId: fornecedorId || null,
                    descricao: descricao.trim(),
                    categoria: categoria?.trim() || null,
                    categoriaCaId: categoriaCaId || null,
                    categoriaDespesaId,
                    numeroNota: numeroNota?.trim() || null,
                    competencia: dataEmissaoManual,
                    dataEmissao: dataEmissaoManual,
                    observacoes: observacoes?.trim() || null,
                    origem: 'MANUAL',
                    valorTotal,
                    status: 'ABERTO',
                    statusEnvioCA: enviarCAefetivo ? 'ENVIAR' : 'NAO_ENVIAR',
                    metodoPagamentoCA: condicaoCA?.metodoPagamento || null,
                    contaFinanceiraCaId: condicaoCA?.contaFinanceiraCaId || null,
                    criadoPorId: req.user.id,
                    parcelas: {
                        create: parcelas.map((p, i) => ({
                            numeroParcela: i + 1,
                            valor: round2(p.valor),
                            dataVencimento: parseVencimento(p.dataVencimento)
                        }))
                    }
                },
                include: includeConta
            });

            // "Já paguei" (ex.: dinheiro do caixinha): registra a baixa em cada parcela e marca p/ empurrar ao CA.
            if (pagto) {
                const labelMetodo = contasPagarCaSyncService.METODOS_PAGAMENTO_BAIXA
                    .find((m) => m.value === pagto.metodoPagamento)?.label || pagto.metodoPagamento;
                for (const p of conta.parcelas) {
                    await tx.pagamentoParcelaPagar.create({
                        data: {
                            parcelaPagarId: p.id,
                            valorPago: round2(p.valor),
                            dataPagamento: pagto.dataPagamento,
                            formaPagamento: pagto.metodoPagamento,
                            contaFinanceiraCaId: pagto.contaFinanceiraCaId,
                            statusEnvioCA: enviarCAefetivo ? 'ENVIAR' : 'NAO_ENVIAR',
                            origem: 'MANUAL',
                            observacao: `Pago na criação da despesa (${labelMetodo}).`,
                            registradoPorId: req.user.id
                        }
                    });
                    await contasPagarCaSyncService.recalcularParcelaEConta(tx, p.id);
                }
            }
        }, { timeout: 20000, maxWait: 10000 });

        // Se pagou, re-busca para refletir o status atualizado das parcelas/conta na resposta.
        if (pagto) {
            conta = await prisma.contaPagar.findUnique({ where: { id: conta.id }, include: includeConta });
        }

        // Produtos lançados dão ENTRADA no estoque, atualizam o custo e alimentam o
        // histórico de compras. Best-effort: falha aqui NÃO desfaz a conta criada.
        let estoque = { registradas: 0, avisos: [] };
        if (itensCompra.length > 0) {
            try {
                const compraEstoqueService = require('../services/compraEstoqueService');
                estoque = await compraEstoqueService.registrarComprasManuais(conta, fornecedor, itensCompra, req.user.id);
            } catch (e) {
                console.error('[ContasPagar] Falha na entrada de estoque da despesa manual:', e.message);
                estoque.avisos.push('Falha na entrada de estoque — ajuste manualmente se necessário.');
            }
        }

        res.status(201).json({
            message: 'Conta a pagar criada!',
            conta: formatarConta(conta, await mapaBancos(), await anexoService.resumoPorContas([conta.id])),
            estoque: { entradas: estoque.registradas, avisos: estoque.avisos }
        });
    } catch (error) {
        console.error('Erro ao criar conta a pagar:', error);
        res.status(500).json({ error: 'Erro ao criar conta a pagar.' });
    }
});

// ── PUT /:id — editar conta (campos e parcelas não pagas) ──
// Despesa QUITADA também pode ser editada (campos de cadastro, sem parcelas/valores) — exige a
// permissão Pode_Editar_Pagamento_Pagar. Nunca chama o Conta Azul nesse caminho.
router.put('/:id', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const conta = await prisma.contaPagar.findUnique({
            where: { id: req.params.id },
            include: {
                notaEntrada: { select: { id: true } },
                parcelas: { include: { pagamentos: { where: { estornado: false } } }, orderBy: { numeroParcela: 'asc' } }
            }
        });
        if (!conta) return res.status(404).json({ error: 'Conta não encontrada.' });
        if (conta.status === 'CANCELADO') {
            return res.status(400).json({ error: 'Conta cancelada não pode ser editada.' });
        }
        const quitada = conta.status === 'QUITADO';
        if (quitada && !podeEditarPagamento(req._perms)) {
            return res.status(403).json({ error: 'Sem permissão para editar uma despesa já quitada.' });
        }

        const {
            fornecedorId, descricao, categoria, categoriaCaId, numeroNota,
            competencia, observacoes, parcelas, metodoPagamentoCA, contaFinanceiraCaId, valorTotal
        } = req.body;

        if (quitada && (Array.isArray(parcelas) || (valorTotal !== undefined && valorTotal !== null))) {
            return res.status(400).json({ error: 'Despesa quitada: parcelas e valores não mudam por aqui.' });
        }

        if (fornecedorId) {
            const fornecedor = await prisma.fornecedor.findUnique({ where: { id: fornecedorId } });
            if (!fornecedor) return res.status(400).json({ error: 'Fornecedor não encontrado.' });
        }
        const fornecedorTravado = ['NFE', 'NFSE'].includes(conta.origem) || !!conta.notaEntrada;
        if (fornecedorTravado && fornecedorId !== undefined && (fornecedorId || null) !== (conta.fornecedorId || null)) {
            return res.status(400).json({ error: 'O fornecedor desta despesa vem da nota fiscal e não pode ser trocado. Só despesa lançada manualmente permite trocar o fornecedor.' });
        }

        const dadosConta = {};
        if (descricao !== undefined) {
            if (!descricao?.trim()) return res.status(400).json({ error: 'Descrição não pode ficar vazia.' });
            dadosConta.descricao = descricao.trim();
        }
        if (fornecedorId !== undefined) dadosConta.fornecedorId = fornecedorId || null;
        if (categoria !== undefined) {
            dadosConta.categoria = categoria?.trim() || null;
            dadosConta.categoriaDespesaId = await categoriaDespesaService.idPorNome(categoria?.trim());
        }
        if (categoriaCaId !== undefined) dadosConta.categoriaCaId = categoriaCaId || null;
        if (numeroNota !== undefined) dadosConta.numeroNota = numeroNota?.trim() || null;
        if (competencia !== undefined) {
            const compNorm = competencia ? normalizaCompetencia(competencia) : null;
            if (compNorm && isNaN(parseVencimento(compNorm).getTime())) {
                return res.status(400).json({ error: 'Competência inválida.' });
            }
            dadosConta.competencia = compNorm ? parseVencimento(compNorm) : null;
            // A emissão de despesa que nasceu de nota é a da nota — só mexe nas demais
            if (dadosConta.competencia && !fornecedorTravado) dadosConta.dataEmissao = dadosConta.competencia;
        }
        if (observacoes !== undefined) dadosConta.observacoes = observacoes?.trim() || null;
        if (metodoPagamentoCA !== undefined) {
            const m = metodoPagamentoCA ? String(metodoPagamentoCA).toUpperCase() : null;
            if (m && !contasPagarCaSyncService.METODOS_BAIXA_VALIDOS.has(m)) {
                return res.status(400).json({ error: 'Forma de pagamento inválida.' });
            }
            dadosConta.metodoPagamentoCA = m;
        }
        if (contaFinanceiraCaId !== undefined) {
            if (contaFinanceiraCaId) {
                const cf = await prisma.contaFinanceira.findUnique({ where: { id: String(contaFinanceiraCaId) }, select: { id: true } });
                if (!cf) return res.status(400).json({ error: 'Banco/caixa não encontrado.' });
            }
            dadosConta.contaFinanceiraCaId = contaFinanceiraCaId ? String(contaFinanceiraCaId) : null;
        }

        // Despesa QUITADA: grava só o que realmente mudou + trilha de auditoria (antes/depois).
        if (quitada) {
            const antes = {}, depois = {};
            const mudou = {};
            for (const [k, v] of Object.entries(dadosConta)) {
                const atual = conta[k];
                const igual = (atual instanceof Date || v instanceof Date)
                    ? (atual && v && ymdSP(atual) === ymdSP(v)) || (!atual && !v)
                    : (atual ?? null) === (v ?? null);
                if (igual) continue;
                mudou[k] = v;
                antes[k] = atual instanceof Date ? atual.toISOString() : (atual ?? null);
                depois[k] = v instanceof Date ? v.toISOString() : (v ?? null);
            }
            if (Object.keys(mudou).length === 0) {
                const semMudanca = await prisma.contaPagar.findUnique({
                    where: { id: conta.id },
                    include: {
                        notaEntrada: { select: { id: true } },
                        fornecedor: { select: { id: true, razaoSocial: true, nomeFantasia: true, cnpjCpf: true } },
                        parcelas: { orderBy: { numeroParcela: 'asc' }, include: { pagamentos: { orderBy: { dataPagamento: 'asc' } } } }
                    }
                });
                return res.json({ message: 'Nada foi alterado.', alterado: false, conta: formatarConta(semMudanca, await mapaBancos(), await anexoService.resumoPorContas([semMudanca.id])) });
            }
            await prisma.contaPagar.update({ where: { id: conta.id }, data: mudou });
            try {
                await prisma.auditLog.create({
                    data: {
                        acao: 'EDITAR_DESPESA_QUITADA', entidade: 'ContaPagar', entidadeId: conta.id,
                        detalhes: JSON.stringify({ descricao: conta.descricao, antes, depois }),
                        usuarioId: String(req.user?.id || 'desconhecido'),
                        usuarioNome: String(req.user?.nome || req.user?.login || 'desconhecido')
                    }
                });
            } catch (e) { console.error('[ContasPagar] falha no audit log (edição já efetivada):', e.message); }
            const atualizadaQ = await prisma.contaPagar.findUnique({
                where: { id: conta.id },
                include: {
                    notaEntrada: { select: { id: true } },
                    fornecedor: { select: { id: true, razaoSocial: true, nomeFantasia: true, cnpjCpf: true } },
                    parcelas: { orderBy: { numeroParcela: 'asc' }, include: { pagamentos: { orderBy: { dataPagamento: 'asc' } } } }
                }
            });
            return res.json({ message: 'Despesa atualizada!', alterado: true, conta: formatarConta(atualizadaQ, await mapaBancos(), await anexoService.resumoPorContas([atualizadaQ.id])) });
        }

        // Edição de parcelas.
        //  • Antes do envio ao CA (NAO_ENVIAR / ENVIAR / ERRO): edição livre local (add/remove/valor/venc).
        //  • Já enviada ao CA (ENVIADO / SINCRONIZADO): edição RESTRITA — só vencimento e valor das
        //    parcelas em aberto, propagando a mudança para o Conta Azul (PATCH updateInstallment).
        //  • Em trânsito (ENVIANDO / AGUARDANDO_PROTOCOLO): bloqueado até o envio terminar.
        let novoValorTotal = null;
        if (Array.isArray(parcelas)) {
            const preEnvio = ['NAO_ENVIAR', 'ENVIAR', 'ERRO'].includes(conta.statusEnvioCA);
            const enviadaCA = ['ENVIADO', 'SINCRONIZADO'].includes(conta.statusEnvioCA);
            if (!preEnvio && !enviadaCA) {
                return res.status(400).json({ error: 'Conta em processamento — aguarde terminar (alguns minutos) para alterar as parcelas.' });
            }
            const erroParcelas = validarParcelasBody(parcelas);
            if (erroParcelas) return res.status(400).json({ error: erroParcelas });

            const fixas = conta.parcelas.filter((p) => p.status === 'PAGO' || p.status === 'PARCIAL' || p.pagamentos.length > 0);
            const editaveisIds = new Set(conta.parcelas.filter((p) => !fixas.some((f) => f.id === p.id)).map((p) => p.id));

            // ── Despesa já no Conta Azul: só ajustar vencimento/valor das parcelas em aberto ──
            if (enviadaCA) {
                const abertas = conta.parcelas.filter((p) => editaveisIds.has(p.id) && p.status !== 'CANCELADO');
                const abertasIds = new Set(abertas.map((p) => p.id));
                const enviadosIds = new Set(parcelas.filter((p) => p.id).map((p) => p.id));

                // Pós-envio não permite adicionar nem remover parcelas — só editar as existentes em aberto.
                if (parcelas.some((p) => !p.id)) {
                    return res.status(400).json({ error: 'Despesa antiga (importada): não dá para adicionar parcelas novas, só ajustar o vencimento/valor das que estão em aberto.' });
                }
                for (const id of abertasIds) {
                    if (!enviadosIds.has(id)) {
                        return res.status(400).json({ error: 'Despesa antiga (importada): não dá para excluir parcelas.' });
                    }
                }
                for (const p of parcelas) {
                    if (!abertasIds.has(p.id)) {
                        return res.status(400).json({ error: 'Parcela inválida para edição (já paga ou inexistente nesta despesa).' });
                    }
                }

                const ymd = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });

                // Detecta o que mudou
                const alteracoes = [];
                for (const p of parcelas) {
                    const atual = abertas.find((a) => a.id === p.id);
                    const novoVenc = parseVencimento(p.dataVencimento);
                    const novoValor = round2(p.valor);
                    const vencMudou = ymd(atual.dataVencimento) !== ymd(novoVenc);
                    const valorMudou = round2(Number(atual.valor)) !== novoValor;
                    if (vencMudou || valorMudou) alteracoes.push({ atual, novoVenc, novoValor, vencMudou, valorMudou });
                }

                // Passo 1 — valida no CA (versão + não pode estar paga lá). Nada é gravado ainda.
                const preparadas = [];
                for (const alt of alteracoes) {
                    if (!alt.atual.idParcelaCA) {
                        return res.status(400).json({ error: `A parcela ${alt.atual.numeroParcela} ainda está em processamento — tente de novo em alguns minutos.` });
                    }
                    let detalhe;
                    try {
                        detalhe = await contaAzulService.buscarParcelaDetalhe(alt.atual.idParcelaCA);
                    } catch (e) {
                        console.error('[ContasPagar] Falha ao consultar parcela no CA:', e.response?.data || e.message);
                        return res.status(502).json({ error: 'Não consegui consultar a parcela agora. Tente novamente em instantes.' });
                    }
                    const statusCA = String(detalhe?.status || detalhe?.status_traduzido || '').toUpperCase();
                    if (['RECEBIDO', 'RECEBIDO_PARCIAL', 'PAGO', 'PAGO_PARCIAL'].includes(statusCA)) {
                        return res.status(409).json({ error: `A parcela ${alt.atual.numeroParcela} já está paga — não dá para alterar o vencimento/valor.` });
                    }
                    const payloadCA = { versao: detalhe.versao };
                    if (alt.vencMudou) {
                        // A parcela no CA tem DUAS datas: data_vencimento e data_pagamento_previsto
                        // (esta última é a que a tela do CA mostra na linha de pagamento / no dia de pagar).
                        // Precisam mudar JUNTAS, senão a data "não muda" na hora do pagamento.
                        payloadCA.vencimento = ymd(alt.novoVenc);
                        payloadCA.data_pagamento_esperado = ymd(alt.novoVenc);
                    }
                    if (alt.valorMudou) payloadCA.composicao_valor = { valor_bruto: alt.novoValor, valor_liquido: alt.novoValor };
                    preparadas.push({ alt, payloadCA });
                }

                // Passo 2 — aplica no CA e espelha no banco (parcela a parcela).
                for (const { alt, payloadCA } of preparadas) {
                    try {
                        await contaAzulService.atualizarParcela(alt.atual.idParcelaCA, payloadCA);
                    } catch (e) {
                        console.error('[ContasPagar] Falha ao atualizar parcela no CA:', e.response?.data || e.message);
                        return res.status(502).json({ error: `Não consegui atualizar a parcela ${alt.atual.numeroParcela} agora. As parcelas anteriores desta lista que já mudaram foram salvas; refaça a edição das restantes.` });
                    }
                    await prisma.parcelaPagar.update({
                        where: { id: alt.atual.id },
                        data: { dataVencimento: alt.novoVenc, valor: alt.novoValor }
                    });
                }

                const todas = await prisma.parcelaPagar.findMany({ where: { contaPagarId: conta.id, status: { not: 'CANCELADO' } } });
                novoValorTotal = round2(todas.reduce((s, p) => s + Number(p.valor), 0));
                await prisma.contaPagar.update({
                    where: { id: conta.id },
                    data: { ...dadosConta, valorTotal: novoValorTotal }
                });

                const atualizada = await prisma.contaPagar.findUnique({
                    where: { id: conta.id },
                    include: {
                        notaEntrada: { select: { id: true } },
                        fornecedor: { select: { id: true, razaoSocial: true, nomeFantasia: true, cnpjCpf: true } },
                        parcelas: { orderBy: { numeroParcela: 'asc' }, include: { pagamentos: { orderBy: { dataPagamento: 'asc' } } } }
                    }
                });
                return res.json({ message: 'Despesa atualizada!', conta: formatarConta(atualizada, await mapaBancos(), await anexoService.resumoPorContas([atualizada.id])) });
            }

            await prisma.$transaction(async (tx) => {
                // Remove parcelas editáveis que não vieram no payload
                const idsEnviados = new Set(parcelas.filter((p) => p.id).map((p) => p.id));
                for (const id of editaveisIds) {
                    if (!idsEnviados.has(id)) await tx.parcelaPagar.delete({ where: { id } });
                }
                // Atualiza/cria
                let proximoNumero = fixas.length;
                for (const p of parcelas) {
                    if (p.id && fixas.some((f) => f.id === p.id)) continue; // parcela paga: intocável
                    proximoNumero++;
                    if (p.id && editaveisIds.has(p.id)) {
                        await tx.parcelaPagar.update({
                            where: { id: p.id },
                            data: { numeroParcela: proximoNumero, valor: round2(p.valor), dataVencimento: parseVencimento(p.dataVencimento) }
                        });
                    } else if (!p.id) {
                        await tx.parcelaPagar.create({
                            data: {
                                contaPagarId: conta.id,
                                numeroParcela: proximoNumero,
                                valor: round2(p.valor),
                                dataVencimento: parseVencimento(p.dataVencimento)
                            }
                        });
                    }
                }
                const todas = await tx.parcelaPagar.findMany({ where: { contaPagarId: conta.id, status: { not: 'CANCELADO' } } });
                novoValorTotal = round2(todas.reduce((s, p) => s + Number(p.valor), 0));
                await tx.contaPagar.update({
                    where: { id: conta.id },
                    data: { ...dadosConta, valorTotal: novoValorTotal }
                });
            }, { timeout: 20000, maxWait: 10000 });
        } else if (Object.keys(dadosConta).length > 0) {
            await prisma.contaPagar.update({ where: { id: conta.id }, data: dadosConta });
        }

        const atualizada = await prisma.contaPagar.findUnique({
            where: { id: conta.id },
            include: {
                notaEntrada: { select: { id: true } },
                fornecedor: { select: { id: true, razaoSocial: true, nomeFantasia: true, cnpjCpf: true } },
                parcelas: { orderBy: { numeroParcela: 'asc' }, include: { pagamentos: { orderBy: { dataPagamento: 'asc' } } } }
            }
        });
        res.json({ message: 'Conta atualizada!', conta: formatarConta(atualizada, await mapaBancos(), await anexoService.resumoPorContas([atualizada.id])) });
    } catch (error) {
        console.error('Erro ao editar conta a pagar:', error);
        res.status(500).json({ error: 'Erro ao editar conta a pagar.' });
    }
});

// =============================================================
// EDITAR OS PRODUTOS DE UMA DESPESA (08/2026)
//
// O problema que isto resolve: despesa lançada com a QUANTIDADE errada (o caso real
// foi PALMITO PUPUNHA 20 UN × R$ 47,50) deixa o estoque e o `custoManual` errados e
// não havia conserto — o `PUT /:id` nem lê `itens`, e cancelar a despesa devolvia o
// estoque mas deixava o custo torto.
//
// Rota SEPARADA do `PUT /:id` de propósito: produto não vai para o Conta Azul e não
// tem relação com parcela. Se fosse no mesmo PUT, seria preciso furar a trava
// "QUITADO não edita" — e é exatamente a despesa já quitada que precisa ser corrigida.
//
// Esta rota mexe SÓ em estoque, custo e histórico de compras. NUNCA em valorTotal,
// parcelas, pagamentos ou envio ao CA. Nenhuma chamada externa.
//
// Corpo: { itens: [{ vinculo, descricao, quantidade, valorTotal }] } — mesmo formato
// do POST /. Lista vazia = tirar todos os produtos da despesa.
//
// Permissão: EXATAMENTE o que a tela exige — `Pode_Baixar_Contas_Pagar` (checkEscrita,
// é o que libera o botão Editar da despesa) MAIS `Pode_Corrigir_Entrada_Estoque`
// (checkEditarItens, mexer em estoque/custo). Sem o checkEscrita, quem tinha só a segunda
// permissão mexia em estoque e custo pela API embora a tela nunca oferecesse o botão.
// As duas mensagens de 403 são diferentes de propósito, para dar para saber qual travou.
// =============================================================
router.put('/:id/itens', verificarAuth, checkAcesso, checkEscrita, checkEditarItens, async (req, res) => {
    try {
        const compraEstoqueService = require('../services/compraEstoqueService');
        const conta = await prisma.contaPagar.findUnique({
            where: { id: req.params.id },
            include: {
                fornecedor: { select: { id: true, razaoSocial: true, nomeFantasia: true, cnpjCpf: true } },
                notaEntrada: { select: { id: true } }
            }
        });
        if (!conta) return res.status(404).json({ error: 'Despesa não encontrada.' });

        // Despesa CANCELADA: as compras já foram estornadas — relançar aqui somaria
        // estoque numa despesa que não existe mais.
        if (conta.status === 'CANCELADO') {
            return res.status(400).json({ error: 'Despesa cancelada — os produtos já foram devolvidos ao estoque. Lance uma despesa nova.' });
        }

        // Despesa vinda de nota fiscal: quem manda ali é o XML (quantidade e valor saem
        // da nota). Corrigir por aqui deixaria a despesa e a nota contando histórias
        // diferentes — o caminho é Notas Recebidas → Corrigir entrada.
        const temCompraDeNota = await prisma.compraItem.count({
            where: { contaPagarId: conta.id, notaEntradaId: { not: null }, estornado: false }
        });
        if (conta.notaEntrada || ['NFE', 'NFSE'].includes(conta.origem) || temCompraDeNota > 0) {
            return res.status(400).json({
                error: 'Esta despesa veio de uma nota fiscal — corrija em Notas Recebidas → Corrigir entrada.'
            });
        }

        const validacao = await validarItensBody(req.body?.itens);
        if (validacao.erro) return res.status(400).json({ error: validacao.erro });
        const itensDesejados = validacao.itens;
        if (await bloquearSeCustoSuspeito(req, res, itensDesejados, conta.id, 'contas-pagar PUT itens')) return;

        // Estorna tudo e relança a lista nova numa transação só (a idempotência de
        // registrarCompras não olha quantidade/valor: sem estornar antes, o reenvio
        // seria ignorado em silêncio e a tela mentiria "salvo").
        let resultado;
        await prisma.$transaction(async (tx) => {
            resultado = await compraEstoqueService.sincronizarComprasConta(
                tx, conta, conta.fornecedor, itensDesejados, req.user.id
            );
        }, { timeout: 20000, maxWait: 10000 });

        // DEPOIS do commit: fecha o custo de cada alvo tocado (dos dois lados — o produto
        // que saiu também). Ajuste secundário, em try/catch próprio: falhar aqui não
        // desfaz o estoque, que já está efetivado.
        let custos = [];
        // `avisos` = o que pede ação do usuário (estoque negativo, insumo travado em zero,
        // custo que NÃO deu para recalcular) — a tela mostra com ⚠️.
        // `infos` = recado informativo (custo novo, custo devolvido) — sem alarme.
        const avisos = [...resultado.avisos];
        const infos = [...resultado.infos];
        try {
            const fechamento = await compraEstoqueService.fecharCustoDosAlvos({
                produtoIds: resultado.alvos.produtoIds,
                itemPcpIds: resultado.alvos.itemPcpIds,
                restaurados: resultado.restaurados
            });
            custos = fechamento.custos;
            avisos.push(...fechamento.avisos);
            infos.push(...fechamento.infos);
        } catch (e) {
            console.error('[ContasPagar] Falha ao fechar o custo após editar os produtos:', e.message);
            avisos.push('Não consegui recalcular o custo dos produtos — o estoque já está corrigido, confira o Custo Manual deles.');
        }

        // A soma dos produtos não precisa bater com o total da despesa (frete, imposto,
        // serviço). Só avisa — nunca bloqueia, e o valor da despesa não é tocado.
        const somaItens = round2(itensDesejados.reduce((s, i) => s + Number(i.valorTotal), 0));
        if (itensDesejados.length > 0 && Math.abs(somaItens - Number(conta.valorTotal)) >= 0.01) {
            avisos.push(`A soma dos produtos (R$ ${somaItens.toFixed(2)}) é diferente do valor da despesa (R$ ${Number(conta.valorTotal).toFixed(2)}) — o valor da despesa NÃO foi alterado.`);
        }

        res.json({
            ok: true,
            message: itensDesejados.length === 0
                ? 'Produtos removidos da despesa. O estoque foi devolvido — a despesa, as parcelas e os pagamentos não mudaram.'
                : `Produtos da despesa atualizados (${resultado.registradas} item(ns)). Estoque e custo ajustados — a despesa, as parcelas e os pagamentos não mudaram.`,
            antes: resultado.antes,
            depois: resultado.depois,
            custos,
            avisos,
            infos
        });
    } catch (error) {
        console.error('Erro ao editar os produtos da despesa:', error);
        res.status(500).json({ error: 'Erro ao editar os produtos da despesa.' });
    }
});

// ── POST /:id/cancelar ──
router.post('/:id/cancelar', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const conta = await prisma.contaPagar.findUnique({
            where: { id: req.params.id },
            include: { parcelas: { include: { pagamentos: { where: { estornado: false } } } } }
        });
        if (!conta) return res.status(404).json({ error: 'Conta não encontrada.' });
        if (conta.status === 'CANCELADO') return res.status(400).json({ error: 'Conta já está cancelada.' });

        const temPagamento = conta.parcelas.some((p) => p.pagamentos.length > 0);
        if (temPagamento) {
            return res.status(400).json({ error: 'Conta tem pagamento registrado. Estorne os pagamentos antes de cancelar.' });
        }

        // Forma interativa (callback), não a de array: só ela aceita timeout/maxWait — o
        // banco compartilhado passa dos 5s padrão em horário de pico e o cancelamento
        // falhava de forma intermitente ("só funciona na 2ª tentativa").
        await prisma.$transaction(async (tx) => {
            await tx.parcelaPagar.updateMany({
                where: { contaPagarId: conta.id, status: { not: 'PAGO' } },
                data: { status: 'CANCELADO' }
            });
            await tx.contaPagar.update({
                where: { id: conta.id },
                data: { status: 'CANCELADO', statusEnvioCA: conta.statusEnvioCA === 'ENVIAR' ? 'NAO_ENVIAR' : conta.statusEnvioCA }
            });
        }, { timeout: 20000, maxWait: 10000 });

        if (['ENVIADO', 'AGUARDANDO_PROTOCOLO', 'ENVIANDO'].includes(conta.statusEnvioCA)) {
            console.warn(`[ContasPagar] ⚠️ Conta ${conta.id} cancelada localmente mas já enviada ao CA — remover manualmente no Conta Azul se necessário.`);
        }

        // Despesa manual com produtos lançados → estorna as entradas de estoque.
        // (Compras vindas de NF-e são estornadas pelo cancelar-conferência da nota.)
        let estorno = { estornadas: 0, avisos: [], infos: [] };
        try {
            const compraEstoqueService = require('../services/compraEstoqueService');
            estorno = await compraEstoqueService.estornarEntradasConta(conta.id, req.user.id);
        } catch (e) {
            console.error('[ContasPagar] Falha ao estornar compras da despesa manual:', e.message);
            estorno.avisos.push('Falha ao estornar o estoque — confira e ajuste manualmente.');
        }

        res.json({
            message: estorno.estornadas > 0
                ? `Conta cancelada. ${estorno.estornadas} produto(s) devolvido(s) do estoque.`
                : 'Conta cancelada com sucesso!',
            // avisos = pede ação (estoque negativo, custo não recalculado); infos = só informa.
            estoque: { estornadas: estorno.estornadas, avisos: estorno.avisos, infos: estorno.infos || [] }
        });
    } catch (error) {
        console.error('Erro ao cancelar conta a pagar:', error);
        res.status(500).json({ error: 'Erro ao cancelar conta a pagar.' });
    }
});

// ── POST /:id/reenviar-ca — só quando statusEnvioCA = ERRO ──
router.post('/:id/reenviar-ca', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const conta = await prisma.contaPagar.findUnique({ where: { id: req.params.id } });
        if (!conta) return res.status(404).json({ error: 'Conta não encontrada.' });
        if (conta.statusEnvioCA !== 'ERRO') {
            return res.status(400).json({ error: 'Só é possível reenviar contas com erro de envio.' });
        }
        if (conta.status === 'CANCELADO') return res.status(400).json({ error: 'Conta cancelada não pode ser reenviada.' });

        await prisma.contaPagar.update({
            where: { id: conta.id },
            data: { statusEnvioCA: 'ENVIAR', erroEnvioCA: null }
        });
        res.json({ message: 'Conta reprocessada.' });
    } catch (error) {
        console.error('Erro ao reenviar conta ao CA:', error);
        res.status(500).json({ error: 'Erro ao reprocessar a conta.' });
    }
});

// ── POST /:id/parcelas/:parcelaId/baixar — baixa manual (ledger) ──
router.post('/:id/parcelas/:parcelaId/baixar', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const { id, parcelaId } = req.params;
        const { dataPagamento, valorPago, juros, multa, desconto, formaPagamento, observacao, contaFinanceiraCaId } = req.body;

        const parcela = await prisma.parcelaPagar.findUnique({
            where: { id: parcelaId },
            include: { contaPagar: true, pagamentos: { where: { estornado: false } } }
        });
        if (!parcela || parcela.contaPagarId !== id) return res.status(404).json({ error: 'Parcela não encontrada.' });
        if (parcela.status === 'PAGO') return res.status(400).json({ error: 'Parcela já está paga. Estorne antes de lançar um novo pagamento.' });
        if (parcela.status === 'CANCELADO') return res.status(400).json({ error: 'Parcela cancelada.' });
        if (parcela.contaPagar.status === 'CANCELADO') return res.status(400).json({ error: 'Conta cancelada.' });

        const vPago = Math.max(0, Number(valorPago) || 0);
        const vJuros = Math.max(0, Number(juros) || 0);
        const vMulta = Math.max(0, Number(multa) || 0);
        const vDesconto = Math.max(0, Number(desconto) || 0);
        if (vPago <= 0 && vDesconto <= 0) {
            return res.status(400).json({ error: 'Informe um valor pago ou um desconto.' });
        }

        const saldo = saldoParcela(parcela);
        if (vPago + vDesconto > saldo + 0.01) {
            return res.status(400).json({ error: `Valor informado (R$ ${(vPago + vDesconto).toFixed(2)}) é maior que o saldo restante (R$ ${saldo.toFixed(2)}). Juros/multa não entram nesse limite.` });
        }

        const dataPgto = dataPagamento ? parseVencimento(dataPagamento) : new Date();

        // A conta vai ao CA? (foi enviada/está na fila) → empurra a baixa no banco escolhido; senão fica só local.
        const naCA = parcela.contaPagar.statusEnvioCA && parcela.contaPagar.statusEnvioCA !== 'NAO_ENVIAR';

        let resultado;
        await prisma.$transaction(async (tx) => {
            await tx.pagamentoParcelaPagar.create({
                data: {
                    parcelaPagarId: parcelaId,
                    valorPago: round2(vPago),
                    juros: round2(vJuros),
                    multa: round2(vMulta),
                    desconto: round2(vDesconto),
                    formaPagamento: formaPagamento || null,
                    dataPagamento: dataPgto,
                    // Banco/caixa de onde saiu o pagamento. Se a conta vai ao CA, marca p/ empurrar a baixa.
                    contaFinanceiraCaId: contaFinanceiraCaId ? String(contaFinanceiraCaId) : null,
                    statusEnvioCA: (naCA && contaFinanceiraCaId) ? 'ENVIAR' : 'NAO_ENVIAR',
                    observacao: observacao?.trim() || null,
                    origem: 'MANUAL',
                    registradoPorId: req.user.id
                }
            });
            resultado = await contasPagarCaSyncService.recalcularParcelaEConta(tx, parcelaId);
        }, { timeout: 20000, maxWait: 10000 });

        res.json({
            message: resultado?.statusParcela === 'PAGO' ? 'Parcela quitada com sucesso!' : 'Baixa parcial registrada com sucesso!',
            novoStatusParcela: resultado?.statusParcela,
            novoStatusConta: resultado?.statusConta
        });
    } catch (error) {
        console.error('Erro ao baixar parcela a pagar:', error);
        res.status(500).json({ error: 'Erro ao dar baixa na parcela.' });
    }
});

// ── POST /baixar-lote — quita VÁRIAS parcelas de uma vez (mesma data/forma/banco) ──
// Cada parcela recebe uma baixa pelo SALDO restante. Para contas que vão ao Conta Azul,
// a baixa é marcada para ser empurrada (worker), no banco escolhido. As locais ficam só aqui.
router.post('/baixar-lote', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const { parcelaIds, dataPagamento, metodoPagamento, contaFinanceiraCaId, observacao } = req.body;
        if (!Array.isArray(parcelaIds) || parcelaIds.length === 0) {
            return res.status(400).json({ error: 'Selecione ao menos uma parcela para quitar.' });
        }
        const metodo = String(metodoPagamento || '').toUpperCase();
        if (!contasPagarCaSyncService.METODOS_BAIXA_VALIDOS.has(metodo)) {
            return res.status(400).json({ error: 'Escolha uma forma de pagamento válida.' });
        }
        if (!contaFinanceiraCaId) {
            return res.status(400).json({ error: 'Escolha o banco/caixa de onde saiu o pagamento.' });
        }
        const dataPgto = dataPagamento ? parseVencimento(dataPagamento) : new Date();

        let baixadas = 0;
        const ignoradas = [];
        for (const parcelaId of parcelaIds) {
            const parcela = await prisma.parcelaPagar.findUnique({
                where: { id: parcelaId },
                include: { contaPagar: true, pagamentos: { where: { estornado: false } } }
            });
            if (!parcela) { ignoradas.push({ parcelaId, motivo: 'não encontrada' }); continue; }
            if (parcela.status === 'PAGO') { ignoradas.push({ parcelaId, motivo: 'já paga' }); continue; }
            if (parcela.status === 'CANCELADO' || parcela.contaPagar.status === 'CANCELADO') {
                ignoradas.push({ parcelaId, motivo: 'cancelada' }); continue;
            }
            const saldo = saldoParcela(parcela);
            if (saldo <= 0.01) { ignoradas.push({ parcelaId, motivo: 'sem saldo' }); continue; }

            // Vai ao CA? (conta enviada/na fila) → empurra a baixa; senão fica só local.
            const naCA = parcela.contaPagar.statusEnvioCA && parcela.contaPagar.statusEnvioCA !== 'NAO_ENVIAR';
            try {
                await prisma.$transaction(async (tx) => {
                    await tx.pagamentoParcelaPagar.create({
                        data: {
                            parcelaPagarId: parcelaId,
                            valorPago: round2(saldo),
                            dataPagamento: dataPgto,
                            formaPagamento: metodo,
                            // Banco/caixa registrado sempre (rastreio local); só empurra ao CA se a conta está lá.
                            contaFinanceiraCaId: String(contaFinanceiraCaId),
                            statusEnvioCA: naCA ? 'ENVIAR' : 'NAO_ENVIAR',
                            observacao: observacao?.trim() || 'Baixa em lote',
                            origem: 'MANUAL',
                            registradoPorId: req.user.id
                        }
                    });
                    await contasPagarCaSyncService.recalcularParcelaEConta(tx, parcelaId);
                }, { timeout: 20000, maxWait: 10000 });
                baixadas++;
            } catch (err) {
                console.error(`[baixar-lote] Falha na parcela ${parcelaId}:`, err.message);
                ignoradas.push({ parcelaId, motivo: 'erro ao gravar' });
            }
        }

        res.json({
            message: `${baixadas} parcela(s) quitada(s)${ignoradas.length ? `, ${ignoradas.length} ignorada(s)` : ''}.`,
            baixadas,
            ignoradas
        });
    } catch (error) {
        console.error('Erro na baixa em lote:', error);
        res.status(500).json({ error: 'Erro ao quitar as parcelas em lote.' });
    }
});

// ── PUT /:id/parcelas/:parcelaId/pagamentos/:pagamentoId — corrige um pagamento já lançado ──
// Edita data, forma, banco/caixa e observação SEM estornar (a despesa continua quitada).
// Permissão própria: Pode_Editar_Pagamento_Pagar (+ checkEscrita). NUNCA chama o Conta Azul.
//  • Baixa conciliada com o extrato: trocar banco ou data => 409 PAGAMENTO_CONCILIADO.
//  • Baixa vinda do CA (origem 'CA' / idBaixaCA): só forma e observação.
router.put('/:id/parcelas/:parcelaId/pagamentos/:pagamentoId', verificarAuth, checkEscrita, checkEditarPagamento, async (req, res) => {
    try {
        const { id, parcelaId, pagamentoId } = req.params;
        const { dataPagamento, formaPagamento, contaFinanceiraCaId, observacao } = req.body || {};

        const pagamento = await prisma.pagamentoParcelaPagar.findUnique({
            where: { id: pagamentoId },
            include: { parcelaPagar: { include: { contaPagar: true } } }
        });
        if (!pagamento || pagamento.parcelaPagarId !== parcelaId || pagamento.parcelaPagar.contaPagarId !== id) {
            return res.status(404).json({ error: 'Pagamento não encontrado.' });
        }
        if (pagamento.estornado) return res.status(400).json({ error: 'Este pagamento foi estornado e não pode ser editado.' });
        if (pagamento.parcelaPagar.contaPagar.status === 'CANCELADO') return res.status(400).json({ error: 'Conta cancelada não pode ser editada.' });

        const dados = {};
        let mudaBancoOuData = false;

        if (formaPagamento !== undefined) {
            const forma = String(formaPagamento || '').toUpperCase();
            if (!contasPagarCaSyncService.METODOS_BAIXA_VALIDOS.has(forma)) {
                return res.status(400).json({ error: 'Forma de pagamento inválida.' });
            }
            if (forma !== (pagamento.formaPagamento || null)) dados.formaPagamento = forma;
        }
        if (observacao !== undefined) {
            const obs = observacao ? String(observacao).trim() : null;
            if ((obs || null) !== (pagamento.observacao || null)) dados.observacao = obs || null;
        }
        if (contaFinanceiraCaId !== undefined) {
            if (!contaFinanceiraCaId) return res.status(400).json({ error: 'Escolha o banco/caixa do pagamento.' });
            const cf = await prisma.contaFinanceira.findUnique({ where: { id: String(contaFinanceiraCaId) }, select: { id: true } });
            if (!cf) return res.status(400).json({ error: 'Banco/caixa não encontrado.' });
            if (String(contaFinanceiraCaId) !== (pagamento.contaFinanceiraCaId || null)) {
                dados.contaFinanceiraCaId = String(contaFinanceiraCaId);
                mudaBancoOuData = true;
            }
        }
        if (dataPagamento !== undefined) {
            const s = String(dataPagamento || '');
            const nova = parseVencimento(s);
            if (!s || isNaN(nova.getTime())) return res.status(400).json({ error: 'Informe uma data de pagamento válida.' });
            if (ymdSP(nova) > ymdSP(new Date())) return res.status(400).json({ error: 'A data do pagamento não pode ser no futuro.' });
            if (ymdSP(nova) !== ymdSP(pagamento.dataPagamento)) {
                dados.dataPagamento = nova;
                mudaBancoOuData = true;
            }
        }

        if (mudaBancoOuData) {
            if (baixaTravada(pagamento)) {
                return res.status(400).json({ error: 'Baixa importada (antiga): aqui só dá para mudar a forma de pagamento e a observação.' });
            }
            const conciliadoExtrato = await prisma.extratoLancamento.findFirst({ where: { pagamentoParcelaPagarId: pagamentoId }, select: { id: true } });
            const conciliadoGrupo = conciliadoExtrato ? null : await prisma.conciliacaoGrupoItem.findFirst({ where: { pagamentoParcelaPagarId: pagamentoId }, select: { id: true } });
            if (conciliadoExtrato || conciliadoGrupo) {
                return res.status(409).json({
                    codigo: 'PAGAMENTO_CONCILIADO',
                    error: 'Esta baixa está conciliada com o extrato. Desfaça a conciliação antes de trocar banco ou data.'
                });
            }
        }

        const montar = async () => {
            const c = await prisma.contaPagar.findUnique({
                where: { id },
                include: {
                    notaEntrada: { select: { id: true } },
                    fornecedor: { select: { id: true, razaoSocial: true, nomeFantasia: true, cnpjCpf: true } },
                    parcelas: { orderBy: { numeroParcela: 'asc' }, include: { pagamentos: { orderBy: { dataPagamento: 'asc' } } } }
                }
            });
            return formatarConta(c, await mapaBancos(), await anexoService.resumoPorContas([c.id]));
        };

        if (Object.keys(dados).length === 0) {
            return res.json({ message: 'Nada foi alterado.', alterado: false, conta: await montar() });
        }

        await prisma.$transaction(async (tx) => {
            await tx.pagamentoParcelaPagar.update({ where: { id: pagamentoId }, data: dados });
            await contasPagarCaSyncService.recalcularParcelaEConta(tx, parcelaId);
        }, { timeout: 20000, maxWait: 10000 });

        try {
            const antes = {}, depois = {};
            for (const [k, v] of Object.entries(dados)) {
                const a = pagamento[k];
                antes[k] = a instanceof Date ? a.toISOString() : (a ?? null);
                depois[k] = v instanceof Date ? v.toISOString() : (v ?? null);
            }
            await prisma.auditLog.create({
                data: {
                    acao: 'EDITAR_PAGAMENTO_PAGAR', entidade: 'PagamentoParcelaPagar', entidadeId: pagamentoId,
                    detalhes: JSON.stringify({ contaPagarId: id, parcelaPagarId: parcelaId, despesa: pagamento.parcelaPagar.contaPagar.descricao, antes, depois }),
                    usuarioId: String(req.user?.id || 'desconhecido'),
                    usuarioNome: String(req.user?.nome || req.user?.login || 'desconhecido')
                }
            });
        } catch (e) { console.error('[ContasPagar] falha no audit log (edição já efetivada):', e.message); }

        res.json({ message: 'Pagamento atualizado!', alterado: true, conta: await montar() });
    } catch (error) {
        console.error('Erro ao editar pagamento de parcela a pagar:', error);
        res.status(500).json({ error: 'Erro ao editar o pagamento.' });
    }
});

// ── POST /:id/parcelas/:parcelaId/estorno — estorna um pagamento do ledger ──
router.post('/:id/parcelas/:parcelaId/estorno', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const { id, parcelaId } = req.params;
        const { pagamentoId } = req.body;
        if (!pagamentoId) return res.status(400).json({ error: 'Informe o pagamento a estornar.' });

        const pagamento = await prisma.pagamentoParcelaPagar.findUnique({ where: { id: pagamentoId } });
        if (!pagamento || pagamento.parcelaPagarId !== parcelaId) {
            return res.status(404).json({ error: 'Pagamento não encontrado.' });
        }
        if (pagamento.estornado) return res.status(400).json({ error: 'Este pagamento já foi estornado.' });

        const parcela = await prisma.parcelaPagar.findUnique({ where: { id: parcelaId } });
        if (!parcela || parcela.contaPagarId !== id) return res.status(404).json({ error: 'Parcela não encontrada.' });

        // Baixa que veio do Conta Azul (DDA/conferência): excluir a baixa LÁ primeiro —
        // senão o robô de conferência (30 min) recria o pagamento aqui no ciclo seguinte.
        // Só estorna localmente depois que o CA confirmar a exclusão (404 = já não existe lá).
        if (pagamento.origem === 'CA') {
            if (!pagamento.idBaixaCA) {
                return res.status(400).json({ error: 'Baixa importada (antiga) sem vínculo rastreável — não dá para excluir por aqui.' });
            }
            try {
                await contaAzulService.excluirBaixaFinanceira(pagamento.idBaixaCA);
            } catch (e) {
                if (e?.response?.status !== 404) {
                    console.error('[ContasPagar] Falha ao excluir baixa no CA:', e?.response?.status, e?.response?.data || e.message);
                    return res.status(400).json({ error: 'Não foi possível excluir a baixa importada (antiga). Desfaça a conciliação e tente de novo.' });
                }
            }
        }

        let resultado;
        await prisma.$transaction(async (tx) => {
            await tx.pagamentoParcelaPagar.update({
                where: { id: pagamentoId },
                data: { estornado: true, estornadoEm: new Date(), estornadoPorId: req.user.id }
            });
            resultado = await contasPagarCaSyncService.recalcularParcelaEConta(tx, parcelaId);
        }, { timeout: 20000, maxWait: 10000 });

        // Conciliação bancária presa nesta baixa volta para pendente (estorno já efetivado).
        try {
            await require('../services/conciliacaoBancariaService').desconciliarPorBaixa({ pagamentoParcelaPagarId: pagamentoId });
        } catch (e) {
            console.error('Falha ao desconciliar extrato após estorno (estorno já efetivado):', e);
        }

        res.json({
            message: 'Pagamento estornado com sucesso!',
            novoStatusParcela: resultado?.statusParcela,
            novoStatusConta: resultado?.statusConta
        });
    } catch (error) {
        console.error('Erro ao estornar pagamento de parcela a pagar:', error);
        res.status(500).json({ error: 'Erro ao estornar pagamento.' });
    }
});

module.exports = router;
