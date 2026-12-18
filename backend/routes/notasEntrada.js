/**
 * Notas Recebidas (NF-e capturadas na SEFAZ) — Fase 2 do módulo financeiro.
 *
 * Caixa de entrada das notas emitidas contra o nosso CNPJ:
 *   listar/detalhar, baixar XML, ignorar/reativar e GERAR CONTA A PAGAR a partir
 *   da nota (com de-para produto do fornecedor → item PCP, lembrado por CNPJ).
 *
 * Permissões (padrão do contasPagar.js):
 *   ver     → admin ou Pode_Acessar_Notas_Recebidas
 *   ações   → admin ou Pode_Baixar_Contas_Pagar
 *   corrigir entrada de estoque de nota já lançada → admin ou Pode_Corrigir_Entrada_Estoque
 *   devolução a fornecedor (NF-e): ver → admin, Notas Recebidas ou Notas Fiscais; emitir/cancelar → admin ou Pode_Emitir_NF
 */

const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const prisma = require('../config/database');
const { normalizarNcm, ncmValido } = require('../utils/ncm');
const verificarAuth = require('../middlewares/authMiddleware');
const sefazDfeService = require('../services/sefazDfeService');
const nfseAdnService = require('../services/nfseAdnService');
const { montarDanfeHtml } = require('../services/danfeHtmlService');
const contasPagarCaSyncService = require('../services/contasPagarCaSyncService');
const categoriaDespesaService = require('../services/categoriaDespesaService');
const googleDriveService = require('../services/googleDriveService');
// Toda nota conferida SOMA no estoque (decisão do dono, 07/2026) — ledger + aplicação/estorno.
const notaEstoqueService = require('../services/notaEstoqueService');
const custoForaDaCurva = require('../services/custoForaDaCurvaService');
// Etapa 1 Entrada de Notas (09/2026): "Criar produto novo" na conferência cria um Produto
// de verdade (não mais um ItemPcp solto) — ver produtoService.criar.
const produtoService = require('../services/produtoService');
const devolucaoFornecedor = require('../services/devolucaoFornecedorNfeService');
const categoriaEstoqueService = require('../services/categoriaEstoqueService');
const pcpItemService = require('../services/pcpItemService');
const estoqueService = require('../services/estoqueService');
// CNPJ ALFANUMÉRICO: documento/chave podem conter letras — normalizar preservando-as.
const { normalizarDoc, normalizarChaveNFe } = require('../utils/documento');
// App é o dono do financeiro: com esta chave ligada, a conta a pagar gerada da nota
// nasce "só no app" (não vai ao CA). Ver contaAzulModo.js.
const { CA_SOMENTE_LEITURA } = require('../config/contaAzulModo');

// Caminho absoluto do XML salvo da nota (uploads/notas-xml/{chave}.xml).
const xmlAbsPath = (nota) => {
    if (nota.xmlPath) {
        return path.isAbsolute(nota.xmlPath) ? nota.xmlPath : path.join(__dirname, '..', nota.xmlPath);
    }
    return path.join(__dirname, '..', 'uploads', 'notas-xml', `${nota.chave}.xml`);
};

// Parse ao vivo do XML salvo (para notas já capturadas antes dos novos campos). null se não houver arquivo.
// Só para NF-e — a NFS-e já nasce com tudo preenchido na captura.
const parseXmlSalvo = (nota) => {
    try {
        if (nota.tipo !== 'NFE') return null;
        const abs = xmlAbsPath(nota);
        if (!fs.existsSync(abs)) return null;
        return sefazDfeService.parseProcNFe(fs.readFileSync(abs, 'utf8'));
    } catch (e) {
        console.warn('[NotasEntrada] Falha ao parsear XML salvo:', e.message);
        return null;
    }
};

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
    if (!perms.admin && !perms.Pode_Acessar_Notas_Recebidas) {
        return res.status(403).json({ error: 'Sem permissão para acessar as notas recebidas.' });
    }
    next();
};

const checkEscrita = async (req, res, next) => {
    const perms = req._perms || await getPerms(req.user.id);
    req._perms = perms;
    if (!perms.admin && !perms.Pode_Baixar_Contas_Pagar) {
        return res.status(403).json({ error: 'Sem permissão para executar ações nas notas recebidas.' });
    }
    next();
};

// Corrigir a entrada de estoque de uma nota JÁ lançada mexe em custo de mês fechado —
// permissão própria, separada de quem só confere nota (decisão do dono, 08/2026).
const checkCorrigirEstoque = async (req, res, next) => {
    const perms = req._perms || await getPerms(req.user.id);
    req._perms = perms;
    if (!perms.admin && !perms.Pode_Corrigir_Entrada_Estoque) {
        return res.status(403).json({ error: 'Sem permissão para corrigir a entrada de estoque de uma nota já lançada.' });
    }
    next();
};

// "Criar produto novo" direto da nota (11/2026): é o mesmo ato que a conferência já faz
// (checkEscrita) e que o painel de correção/lançamento abre para quem tem só
// Pode_Corrigir_Entrada_Estoque — por isso aceita QUALQUER das duas, sem permissão nova.
// Chaves lidas uma a uma (permissão é OBJETO no projeto — nunca `!!perms.x` num objeto pai).
const checkCriarProdutoNota = async (req, res, next) => {
    const perms = req._perms || await getPerms(req.user.id);
    req._perms = perms;
    if (!perms.admin && !perms.Pode_Baixar_Contas_Pagar && !perms.Pode_Corrigir_Entrada_Estoque) {
        return res.status(403).json({ error: 'Sem permissão para criar produto a partir de uma nota.' });
    }
    next();
};

// RECUSAR a nota na Receita (Desconhecimento / Operação não Realizada) é ato fiscal
// IRREVERSÍVEL contra o CNPJ da empresa — permissão própria, separada de quem só opera
// contas a pagar (decisão do dono, 08/2026). Confirmar a operação continua em checkEscrita.
// Atenção: permissão no projeto é OBJETO, não booleano — ler a chave, nunca `!!perms.x`
// sobre um objeto pai.
const checkRecusar = async (req, res, next) => {
    const perms = req._perms || await getPerms(req.user.id);
    req._perms = perms;
    if (!perms.admin && !perms.Pode_Recusar_Nota_Fiscal) {
        return res.status(403).json({ error: 'Sem permissão para recusar nota fiscal na SEFAZ.' });
    }
    next();
};

const num = (v) => (v == null ? null : Number(v));
const round2 = (v) => Math.round(Number(v) * 100) / 100;
const round4 = (v) => Math.round(Number(v) * 10000) / 10000;

/**
 * Rateio proporcional ao valor da nota (vNF), agrupando itens por categoria efetiva.
 * PURA e testável. Chave do grupo = categoriaCaId || nome da categoria.
 * O ÚLTIMO grupo absorve a diferença de arredondamento para a soma bater EXATO com vNF.
 * Sem itens (soma vProd == 0) → rateio único com a categoria padrão e valor = vNF.
 *
 * @param {number} vNF                valor total da nota
 * @param {Array}  itens              [{ vProd, categoria, categoriaCaId }]
 * @param {object} padrao            { categoria, categoriaCaId } fallback
 * @returns {Array} [{ categoria, categoriaCaId, valor }]
 */
const calcularRateio = (vNF, itens, padrao = {}) => {
    const total = round2(vNF);
    const somaVProd = round2((itens || []).reduce((s, i) => s + (Number(i.vProd) || 0), 0));

    if (!itens || itens.length === 0 || somaVProd <= 0) {
        return [{ categoria: padrao.categoria || null, categoriaCaId: padrao.categoriaCaId || null, valor: total }];
    }

    // Agrupa preservando a ordem de 1ª aparição
    const grupos = [];
    const idx = new Map();
    for (const it of itens) {
        const categoria = it.categoria || padrao.categoria || null;
        const categoriaCaId = it.categoriaCaId || padrao.categoriaCaId || null;
        const chave = categoriaCaId || categoria || '__sem__';
        if (!idx.has(chave)) {
            idx.set(chave, grupos.length);
            grupos.push({ categoria, categoriaCaId, somaVProd: 0 });
        }
        grupos[idx.get(chave)].somaVProd += (Number(it.vProd) || 0);
    }

    let acumulado = 0;
    return grupos.map((g, i) => {
        let valor;
        if (i === grupos.length - 1) {
            valor = round2(total - acumulado); // último absorve a diferença
        } else {
            valor = round2(total * (g.somaVProd / somaVProd));
            acumulado = round2(acumulado + valor);
        }
        return { categoria: g.categoria, categoriaCaId: g.categoriaCaId, valor };
    });
};

/**
 * Saldo ainda "vinculável" de uma parcela, considerando o que OUTRAS notas já ocupam.
 * PURA e testável. Nunca negativo.
 * @param {number} valorParcela
 * @param {Array}  vinculos          [{ notaEntradaId, valorVinculado }] já gravados na parcela
 * @param {string|null} ignorarNotaId nota que está sendo (re)vinculada agora
 */
const calcularSaldoDisponivel = (valorParcela, vinculos = [], ignorarNotaId = null) => {
    const ocupado = (vinculos || [])
        .filter((v) => !ignorarNotaId || v.notaEntradaId !== ignorarNotaId)
        .reduce((s, v) => s + (Number(v.valorVinculado) || 0), 0);
    return Math.max(0, round2(Number(valorParcela || 0) - ocupado));
};

// "Registrar entrada (sem pagamento)": motivos aceitos e rótulos para mensagens.
// Nota que entra no CNPJ (bonificação, amostra, remessa/troca, comodato, outro)
// mas NÃO gera conta a pagar nem mexe em estoque.
const MOTIVOS_ENTRADA = ['BONIFICACAO', 'AMOSTRA', 'REMESSA_TROCA', 'COMODATO', 'OUTRO'];
const LABEL_MOTIVO_ENTRADA = {
    BONIFICACAO: 'Bonificação',
    AMOSTRA: 'Amostra grátis',
    REMESSA_TROCA: 'Simples remessa / troca',
    COMODATO: 'Comodato',
    OUTRO: 'Outro'
};

// Rótulo do tipo do insumo do PCP (usado no subtítulo das opções de /itens-pcp)
const LABEL_TIPO_ITEM_PCP = { MP: 'Matéria-prima', SUB: 'Subproduto', PA: 'Produto acabado', EMB: 'Embalagem' };

// Formato ÚNICO das opções do de-para (11/2026): usado por GET /itens-pcp E pela resposta de
// POST /:id/criar-produto — o front insere `resp.opcao`/`resp.opcaoPcp` na lista como se
// tivessem vindo de /itens-pcp, então os dois TÊM que sair idênticos.
// `controlaEstoque` (boolean) é opcional: só entra na opção quando é boolean.
// `ativo` (boolean, 11/2026) SEMPRE presente: produto desativado aparece na busca (com
// ?incluirInativos=1), mas a tela o mostra diferente e o servidor recusa vínculo NOVO a ele.
const montarOpcaoProduto = (p, controlaEstoque) => ({
    tipo: 'PRODUTO',
    grupo: 'Produtos',
    id: p.id,
    value: `PROD:${p.id}`,
    nome: p.nome,
    unidade: p.unidade,
    sub: `Produto${p.codigo ? ` · ${p.codigo}` : ''}${p.categoria ? ` · ${p.categoria}` : ''}`,
    ativo: p.ativo !== false,
    ...(typeof controlaEstoque === 'boolean' ? { controlaEstoque } : {})
});
const montarOpcaoItemPcp = (i) => ({
    tipo: 'ITEM_PCP',
    grupo: 'Insumos (PCP)',
    id: i.id,
    value: `PCP:${i.id}`,
    nome: i.nome,
    unidade: i.unidade,
    sub: `Insumo${i.codigo ? ` · ${i.codigo}` : ''}${i.tipo ? ` · ${LABEL_TIPO_ITEM_PCP[i.tipo] || i.tipo}` : ''}`
});

// Ação escolhida no app quando a soma vinculada ≠ valor da nota → tipoDiferenca gravado.
const ACOES_DIFERENCA = ['NENHUMA', 'AJUSTAR_PARCELA', 'DESCONTO', 'ACRESCIMO'];
const tipoDiferencaDaAcao = (acao) => (acao === 'AJUSTAR_PARCELA' ? 'AJUSTE' : acao);

// Parcela "paga" para efeito do ajuste de valor: status PAGO ou com pagamento não estornado.
const parcelaEstaPaga = (parcela) =>
    parcela.status === 'PAGO' || (parcela.pagamentos || []).some((p) => !p.estornado);

const parseVencimento = (v) => {
    const s = String(v);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T12:00:00-03:00`) : new Date(s);
};

// ── Manifestação do Destinatário (SEFAZ) ──────────────────────────────────────
// Tipos aceitos no corpo da rota (o app NUNCA manda código de evento da SEFAZ).
const MANIFESTACAO_TIPOS = ['CONFIRMACAO', 'DESCONHECIMENTO', 'NAO_REALIZADA'];
// Só estas duas RECUSAM a nota na Receita (viram status RECUSADA).
const MANIFESTACAO_RECUSAS = ['DESCONHECIMENTO', 'NAO_REALIZADA'];
// As mesmas duas, no vocabulário do que fica GRAVADO na nota (`manifestacaoTipo`).
// Cuidado para não confundir com MANIFESTACAO_RECUSAS acima: lá é o `tipo` que o app
// recebe no corpo da requisição ('DESCONHECIMENTO'), aqui é a marca gravada na coluna
// ('DESCONHECIDA'). São vocabulários diferentes de propósito.
const MANIFESTACAO_MARCAS_RECUSA = ['DESCONHECIDA', 'NAO_REALIZADA'];
// Rótulo do que ficou gravado na nota (`manifestacaoTipo`).
const LABEL_MANIFESTACAO = {
    CONFIRMADA: 'Confirmação da Operação',
    DESCONHECIDA: 'Desconhecimento da Operação',
    NAO_REALIZADA: 'Operação não Realizada'
};
// Rótulo por código de evento (histórico).
const LABEL_EVENTO_MANIFESTACAO = {
    210200: 'Confirmação da Operação',
    210210: 'Ciência da Operação',
    210220: 'Desconhecimento da Operação',
    210240: 'Operação não Realizada'
};
const TIPO_POR_EVENTO_MANIFESTACAO = {
    210200: 'CONFIRMACAO',
    210220: 'DESCONHECIMENTO',
    210240: 'NAO_REALIZADA'
};
const dataBr = (d) => (d ? new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : 'data não registrada');

// ── Trava anti-envio-duplo da manifestação ────────────────────────────────────
// Usada pelos DOIS caminhos que falam com a SEFAZ: o botão manual (rota /manifestar) e
// a confirmação automática dos lançamentos. Até 08/2026 a trava existia só na rota, e a
// automática passava por fora — dava para a automática e o botão saírem juntos e mandarem
// dois eventos para a mesma chave (dano baixo, porque a própria SEFAZ recusa o segundo por
// duplicidade, mas gera um 573 sem motivo na cara do usuário).
//
// NOTA para quem for mexer: o lugar "certo" desta trava seria dentro do
// `sefazDfeService.manifestar`, para valer para qualquer chamador futuro. Não foi movida
// para lá de propósito — o service tem 5 pontos de retorno antecipado antes do envio
// (tipo inválido, justificativa, nota inexistente, sem certificado) e envolvê-lo num
// try/finally exigiria reestruturar uma função de caminho fiscal recém-aprovada.
// Decisão do gerente de entrega (08/2026): fechar o buraco aqui, sem reestruturar.
// Se um TERCEIRO chamador de `manifestar` aparecer, ele PRECISA usar estas duas funções.
const TRAVA_MANIFESTACAO_MS = 120000; // 2 min — teto de um envio pendurado

/** @returns {Promise<boolean>} true se ESTA chamada conquistou a trava. */
const travarManifestacao = async (notaId) => {
    // O `OR` com `{ manifestacaoEnviandoEm: null }` é obrigatório: no Prisma o operador
    // `lt` EXCLUI as linhas null — que são justamente as notas livres.
    const r = await prisma.notaEntrada.updateMany({
        where: {
            id: notaId,
            manifestacaoTipo: null,
            OR: [
                { manifestacaoEnviandoEm: null },
                { manifestacaoEnviandoEm: { lt: new Date(Date.now() - TRAVA_MANIFESTACAO_MS) } }
            ]
        },
        data: { manifestacaoEnviandoEm: new Date() }
    });
    return r.count > 0;
};

const liberarManifestacao = async (notaId) => {
    await prisma.notaEntrada.updateMany({
        where: { id: notaId },
        data: { manifestacaoEnviandoEm: null }
    }).catch((e) => console.error('[NotasEntrada] falha ao liberar a trava de manifestação:', e?.message || e));
};

/**
 * CONFIRMAÇÃO AUTOMÁTICA da operação na SEFAZ ("recebi a mercadoria") — pedido do dono.
 * Chamada nos três caminhos em que a nota entra de verdade no CNPJ: gerar conta,
 * registrar entrada sem pagamento e vincular a parcela já lançada.
 *
 * INEGOCIÁVEL (mesmo espírito da NF-e de devolução):
 *   - roda SEMPRE FORA da $transaction, depois de a operação já estar efetivada;
 *   - falha aqui NUNCA desfaz nem bloqueia o lançamento — devolve só um aviso de tela;
 *   - se a nota já tem manifestação, não faz nada (é irreversível, não há segundo envio);
 *   - vai com `automatica: true` → teto de espera de 15s (contra 30s do botão manual).
 *     Este `await` está DENTRO do clique do usuário: ampulheta longa faz ele clicar de
 *     novo, e este projeto já teve estrago por clique repetido. Falha rápida (rejeição,
 *     403, DNS) volta em segundos e gera o aviso igual; só conexão pendurada gasta os 15s.
 *
 * @returns {Promise<string|null>} aviso para a tela, ou null quando deu certo/não se aplica.
 */
const confirmarOperacaoAuto = async (nota, usuarioId) => {
    try {
        if (!nota || nota.tipo !== 'NFE') return null;                       // NFS-e não tem manifestação
        if (String(nota.chave || '').startsWith('MANUAL-')) return null;     // nota digitada na mão
        const atual = await prisma.notaEntrada.findUnique({
            where: { id: nota.id },
            select: { manifestacaoTipo: true }
        });
        if (!atual || atual.manifestacaoTipo) return null;                   // já manifestada

        // Mesma trava do botão manual: se já houver um envio em andamento para esta nota,
        // esta confirmação simplesmente não sai (o outro envio resolve). Silencioso de
        // propósito — o usuário não pediu esta confirmação, ela é um brinde do lançamento.
        if (!(await travarManifestacao(nota.id))) {
            console.warn(`[NotasEntrada] confirmação automática pulada (já há envio em andamento) — nota ${nota.numero || nota.id}`);
            return null;
        }
        try {
            const r = await sefazDfeService.manifestar({ notaId: nota.id, tipo: 'CONFIRMACAO', usuarioId, automatica: true });
            if (r?.aceito) return null;
            console.warn(`[NotasEntrada] confirmação automática não saiu (nota ${nota.numero || nota.id}):`, r?.motivo || r?.codigo);
            return 'A confirmação da operação na SEFAZ não saiu. Use o botão "Confirmar operação" na nota para tentar de novo.';
        } finally {
            await liberarManifestacao(nota.id);
        }
    } catch (e) {
        console.error('[NotasEntrada] confirmação automática:', e?.message || e);
        return 'A confirmação da operação na SEFAZ não saiu. Use o botão "Confirmar operação" na nota para tentar de novo.';
    }
};

const formatarNotaLista = (n) => ({
    id: n.id,
    tipo: n.tipo,
    chave: n.chave,
    numero: n.numero,
    fornecedorNome: n.fornecedorNome,
    fornecedorCnpj: n.fornecedorCnpj,
    emissao: n.emissao,
    valorTotal: num(n.valorTotal),
    status: n.status,
    motivoEntrada: n.motivoEntrada || null, // badge de "entrada sem pagamento" na lista
    // Selo da manifestação do destinatário: CONFIRMADA | DESCONHECIDA | NAO_REALIZADA | null
    manifestacaoTipo: n.manifestacaoTipo || null,
    contaPagarId: n.contaPagarId
});

// ── GET / — caixa de entrada + status da captura ──
router.get('/', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const { status, chip, busca, tipo, dataInicio, dataFim, pagina, tamanhoPagina } = req.query;

        const where = {};
        // Situação: aceita `chip` (agrupado, usado pela tela) ou `status` (direto/legado).
        // NOVAS agrupa NOVA + AGUARDANDO_XML (resumos que ainda esperam o XML completo).
        // ATENÇÃO (corrigido em 08/2026): o front manda NOVAS | GERADAS | SEM_PAGAMENTO |
        // IGNORADAS | RECUSADAS | TODAS. Antes o back não conhecia SEM_PAGAMENTO — o chip caía
        // no `else` sem filtro nenhum e a aba "Sem pagamento" devolvia TODAS as notas. E
        // GERADAS pegava só CONFERIDA, escondendo as VINCULADAS (que também já viraram despesa).
        const chipUp = String(chip || '').toUpperCase();
        if (chipUp === 'NOVAS') where.status = { in: ['NOVA', 'AGUARDANDO_XML'] };
        else if (chipUp === 'GERADAS') where.status = { in: ['CONFERIDA', 'VINCULADA'] };
        else if (chipUp === 'SEM_PAGAMENTO') where.status = 'ENTRADA_REGISTRADA';
        else if (chipUp === 'VINCULADAS') where.status = 'VINCULADA'; // legado (anexadas a parcela já lançada)
        else if (chipUp === 'IGNORADAS') where.status = 'IGNORADA';
        else if (chipUp === 'RECUSADAS') {
            // A aba "Recusadas" NÃO pode depender só do status. Se o fornecedor cancelar a
            // nota DEPOIS de nós a recusarmos, `registrarEvento` sobrescreve RECUSADA por
            // CANCELADA_EMITENTE (benigno para o dado — a nota segue congelada e a
            // manifestação sobrevive) e a nota SUMIA justamente da aba onde o dono vai
            // procurar a prova da recusa dele. Por isso: status RECUSADA **ou** marca de
            // recusa gravada, qualquer que seja o status.
            //
            // Vai em `AND` (e não em `where.OR`) porque o filtro de BUSCA, mais abaixo,
            // também escreve em `where.OR` — e como ele roda depois, sobrescreveria este
            // filtro por completo. Seria o mesmo defeito mudo do chip SEM_PAGAMENTO:
            // buscar dentro de "Recusadas" passaria a varrer a caixa inteira.
            //
            // `in` NÃO casa com linha NULL (semântica do SQL), então nota sem manifestação
            // nenhuma não entra aqui — que é exatamente o que se quer. (A armadilha do
            // projeto é o contrário: `not`/`notIn`, que EXCLUEM os NULL sem avisar.)
            where.AND = [
                ...(Array.isArray(where.AND) ? where.AND : []),
                {
                    OR: [
                        { status: 'RECUSADA' },
                        { manifestacaoTipo: { in: MANIFESTACAO_MARCAS_RECUSA } }
                    ]
                }
            ];
        }
        else if (chipUp === 'TODAS') { /* sem filtro de situação */ }
        else if (status) where.status = status;

        // Filtro por tipo de nota (NFE = produto / NFSE = serviço)
        const tipoUp = String(tipo || '').toUpperCase();
        if (tipoUp === 'NFE' || tipoUp === 'NFSE') where.tipo = tipoUp;

        // Filtro por período de EMISSÃO (datas YYYY-MM-DD no fuso de São Paulo).
        // gte no início do dia inicial; lte no fim do dia final.
        const isYMD = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
        const emissaoRange = {};
        if (isYMD(dataInicio)) emissaoRange.gte = new Date(`${dataInicio}T00:00:00-03:00`);
        if (isYMD(dataFim)) emissaoRange.lte = new Date(`${dataFim}T23:59:59.999-03:00`);
        if (emissaoRange.gte || emissaoRange.lte) where.emissao = emissaoRange;

        if (busca?.trim()) {
            const b = busca.trim();
            where.OR = [
                { chave: { contains: normalizarDoc(b) || b } },
                { numero: { contains: b, mode: 'insensitive' } },
                { fornecedorNome: { contains: b, mode: 'insensitive' } },
                { fornecedorCnpj: { contains: normalizarDoc(b) || b } },
                // produtos da nota (itens só existem após o XML completo chegar)
                {
                    itens: {
                        some: {
                            OR: [
                                { descricao: { contains: b, mode: 'insensitive' } },
                                { codigoFornecedor: { contains: b, mode: 'insensitive' } },
                                { ean: { contains: b.replace(/\D/g, '') || b } }
                            ]
                        }
                    }
                }
            ];
        }

        // Paginação: COM pagina/tamanhoPagina → página (skip/take); SEM → legado (até 500 numa página só).
        const tam = tamanhoPagina ? parseInt(tamanhoPagina) : 500;
        const pag = pagina ? parseInt(pagina) : 1;
        const skip = (pag - 1) * tam;

        const [notas, total, novas, aguardandoXml, captura, capturaNfse] = await Promise.all([
            prisma.notaEntrada.findMany({
                where,
                orderBy: [{ emissao: { sort: 'desc', nulls: 'last' } }, { criadoEm: 'desc' }],
                skip,
                take: tam
            }),
            prisma.notaEntrada.count({ where }),
            prisma.notaEntrada.count({ where: { status: 'NOVA' } }),
            prisma.notaEntrada.count({ where: { status: 'AGUARDANDO_XML' } }),
            sefazDfeService.statusCaptura(),
            nfseAdnService.statusCaptura()
        ]);

        res.json({
            statusCaptura: {
                ativa: captura.ativa,
                ultimaConsulta: captura.ultimaConsulta,
                ultimoResultado: captura.ultimoResultado,
                bloqueadoAte: captura.bloqueadoAte,
                novas,
                aguardandoXml
            },
            statusCapturaNfse: {
                ativa: capturaNfse.ativa,
                ultimaConsulta: capturaNfse.ultimaConsulta,
                ultimoResultado: capturaNfse.ultimoResultado,
                bloqueadoAte: capturaNfse.bloqueadoAte
            },
            notas: notas.map(formatarNotaLista),
            total
        });
    } catch (error) {
        console.error('Erro ao listar notas recebidas:', error);
        res.status(500).json({ error: 'Erro ao listar notas recebidas.' });
    }
});

// ── GET /itens-pcp — opções do de-para: catálogo de Produtos + insumos do PCP ──
// Retorna um ARRAY plano (formato inalterado, só com opções A MAIS):
//   { tipo:'PRODUTO'|'ITEM_PCP', grupo:'Produtos'|'Insumos (PCP)', id, value, nome, unidade, sub }
//   value = 'PROD:<id>' (produto do catálogo) | 'PCP:<id>' (insumo do PCP) — o mesmo que
//   `decodeVinculo` entende no corpo da conferência.
// Até 08/2026 a rota devolvia SÓ `Produto`, apesar do nome: o usuário só chegava a um insumo
// CRIANDO um novo, mesmo quando o insumo já existia. Agora os ItemPcp ativos também aparecem.
// Produtos vêm primeiro; dentro de cada grupo, por nome.
// Sem limite: a tela carrega tudo e filtra a busca no cliente. `?busca=` filtra também no banco.
// `?incluirInativos=1` (11/2026): devolve TAMBÉM os produtos desativados (cada opção de PRODUTO traz
// `ativo: boolean`; os inativos vêm com `ativo:false`). Sem o parâmetro: só ativos, como sempre
// (a opção ganhou o campo `ativo:true` — só adição). Insumos PCP continuam só os ativos.
router.get('/itens-pcp', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const busca = req.query.busca?.trim();
        const b = busca || '';

        const incluirInativos = ['1', 'true'].includes(String(req.query.incluirInativos || '').toLowerCase());
        const whereProd = incluirInativos ? {} : { ativo: true };
        if (busca) {
            whereProd.OR = [
                { nome: { contains: b, mode: 'insensitive' } },
                { codigo: { contains: b, mode: 'insensitive' } },
                { ean: { contains: b, mode: 'insensitive' } }
            ];
        }
        const whereItem = { ativo: true };
        if (busca) {
            whereItem.OR = [
                { nome: { contains: b, mode: 'insensitive' } },
                { codigo: { contains: b, mode: 'insensitive' } }
            ];
        }

        const [produtos, itensPcp] = await Promise.all([
            prisma.produto.findMany({
                where: whereProd,
                select: { id: true, codigo: true, nome: true, unidade: true, categoria: true, controlaEstoque: true, ativo: true },
                orderBy: { nome: 'asc' }
            }),
            prisma.itemPcp.findMany({
                where: whereItem,
                select: { id: true, codigo: true, nome: true, unidade: true, tipo: true },
                orderBy: { nome: 'asc' }
            })
        ]);

        // `controlaEstoque` efetivo por produto (campo A MAIS, 11/2026): o do próprio produto
        // quando definido; senão o da categoria (mesma regra de estoqueService.produtoControlaEstoque).
        // Se a leitura das categorias falhar, as opções saem sem o campo — nunca derruba a rota.
        let controlaPorCategoria = null;
        try {
            controlaPorCategoria = new Map((await categoriaEstoqueService.flagsCategorias()).map((c) => [c.nome, c.controlaEstoque === true]));
        } catch (e) {
            console.warn('[NotasEntrada] itens-pcp sem controlaEstoque (categorias indisponíveis):', e.message);
        }
        const controlaEfetivo = (p) => {
            if (p.controlaEstoque === true || p.controlaEstoque === false) return p.controlaEstoque;
            return controlaPorCategoria ? (controlaPorCategoria.get(p.categoria) === true) : undefined;
        };

        const opcoes = [
            ...produtos.map((p) => montarOpcaoProduto(p, controlaEfetivo(p))),
            ...itensPcp.map(montarOpcaoItemPcp)
        ];

        res.json(opcoes);
    } catch (error) {
        console.error('Erro ao buscar produtos e insumos:', error);
        res.status(500).json({ error: 'Erro ao buscar produtos e insumos.' });
    }
});

// ── POST /consultar-agora — dispara os ciclos de captura (NF-e e NFS-e) em background ──
// (antes de /:id para a rota não ser engolida pelo parâmetro)
router.post('/consultar-agora', verificarAuth, checkEscrita, async (req, res) => {
    try {
        // Manual: usa o piso de ~1h (não a cadência automática de 3h) — força a consulta se a SEFAZ já liberou.
        const [preNfe, preNfse] = await Promise.all([
            sefazDfeService.podeConsultar({ manual: true }),
            nfseAdnService.podeConsultar({ manual: true })
        ]);
        if (!preNfe.ok && !preNfse.ok) {
            const proxima = preNfe.proximaConsultaEm || preNfse.proximaConsultaEm || null;
            return res.json({ ok: false, iniciado: false, emEspera: !!(preNfe.emEspera || preNfse.emEspera), proximaConsultaEm: proxima, motivo: preNfe.motivo || preNfse.motivo });
        }

        if (preNfe.ok) {
            sefazDfeService.executarCiclo({ manual: true })
                .catch((e) => console.error('[NotasEntrada] Erro no ciclo manual NF-e:', e.message));
        }
        if (preNfse.ok) {
            nfseAdnService.executarCiclo({ manual: true })
                .catch((e) => console.error('[NotasEntrada] Erro no ciclo manual NFS-e:', e.message));
        }

        res.json({ ok: true, iniciado: true });
    } catch (error) {
        console.error('Erro ao iniciar consulta à SEFAZ:', error);
        res.status(500).json({ error: 'Erro ao iniciar consulta à SEFAZ.' });
    }
});

// Body parser dedicado do XML (o express.json global tem limite de 100kb; um XML de nota passa disso).
// type:()=>true → aceita o corpo em qualquer content-type (text/plain, application/xml…).
const bodyXml = express.text({ type: () => true, limit: '25mb' });

// ── POST /importar-xml — importa o XML de UMA nota (NF-e ou NFS-e do padrão nacional) ──
// Reaproveita a MESMA gravação da captura automática → a nota importada se comporta idêntica.
// Idempotente por chave: reimportar completa/atualiza sem duplicar.
router.post('/importar-xml', verificarAuth, checkEscrita, bodyXml, async (req, res) => {
    try {
        const xmlString = (typeof req.body === 'string' ? req.body : '').trim();
        if (!xmlString || !xmlString.includes('<')) {
            return res.status(400).json({ error: 'Envie o conteúdo de um arquivo XML de nota fiscal.' });
        }

        // Nosso CNPJ (do certificado ativo) — para recusar XML de nota que a PRÓPRIA empresa emitiu.
        let cnpjNosso = null;
        try {
            const cert = await prisma.certificadoDigital.findFirst({
                where: { ativo: true }, orderBy: { instaladoEm: 'desc' }, select: { cnpj: true }
            });
            cnpjNosso = cert?.cnpj ? normalizarDoc(cert.cnpj) : null;
        } catch { /* sem certificado: segue sem a checagem de nota própria */ }

        const ehNfse = /infNFSe/i.test(xmlString) || /<\s*NFSe[\s>]/i.test(xmlString);

        // 1) Parse (valida o XML e detecta nota própria ANTES de gravar).
        let chave, emitenteCnpj, tipoNota;
        try {
            if (ehNfse) {
                const p = nfseAdnService.parseNfse(xmlString);
                chave = p.chave; emitenteCnpj = p.prestador?.cnpj || ''; tipoNota = 'NFSE';
            } else {
                const p = sefazDfeService.parseProcNFe(xmlString);
                chave = p.chave; emitenteCnpj = p.emitente?.cnpj || ''; tipoNota = 'NFE';
            }
        } catch (e) {
            return res.status(422).json({
                error: ehNfse
                    ? 'Não consegui ler este XML de NFS-e. Muitas prefeituras usam um layout próprio, diferente do padrão nacional — nesse caso use a opção "Lançar manualmente".'
                    : `Não consegui ler este XML de NF-e: ${e.message}`
            });
        }

        const chaveMin = tipoNota === 'NFSE' ? 40 : 44;
        if (!chave || chave.length < chaveMin) {
            return res.status(422).json({ error: 'O XML não tem uma chave de acesso válida.' });
        }
        if (cnpjNosso && emitenteCnpj && emitenteCnpj === cnpjNosso) {
            return res.status(400).json({ error: 'Este XML é de uma nota que a SUA empresa emitiu (você é o emitente). Aqui entram só notas recebidas de fornecedores.' });
        }

        const existente = await prisma.notaEntrada.findUnique({ where: { chave } });

        // 2) Grava com a mesma função da captura automática (nsu=null: veio de upload manual).
        if (ehNfse) await nfseAdnService.registrarNfse(xmlString, null, cnpjNosso);
        else await sefazDfeService.registrarProcNFe(xmlString, null, cnpjNosso);

        const nota = await prisma.notaEntrada.findUnique({ where: { chave } });
        if (!nota) return res.status(500).json({ error: 'A nota não pôde ser gravada.' });

        res.status(existente ? 200 : 201).json({
            ok: true,
            jaExistia: !!existente,
            statusAnterior: existente?.status || null,
            nota: formatarNotaLista(nota)
        });
    } catch (error) {
        console.error('Erro ao importar XML de nota:', error);
        res.status(500).json({ error: 'Erro ao importar o XML da nota.' });
    }
});

// ── POST /lancar-manual — cria uma nota "na mão" quando não há XML legível ──
// (ex.: NFS-e de prefeitura fora do padrão nacional, que nunca chega sozinha).
// A nota entra como NOVA, pronta para conferir e gerar a despesa. Chave sintética
// (não vai ao Conta Azul — o CA usa o número da nota, não a chave).
router.post('/lancar-manual', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const body = req.body || {};
        const tipo = String(body.tipo || 'NFSE').toUpperCase() === 'NFE' ? 'NFE' : 'NFSE';
        const fornecedorNome = String(body.fornecedorNome || '').trim();
        const cnpj = normalizarDoc(body.fornecedorCnpj); // preserva letras do CNPJ alfanumérico
        const numero = body.numero ? String(body.numero).trim() : null;
        const valor = Number(body.valorTotal);
        const emissao = body.emissao;

        if (!fornecedorNome) return res.status(400).json({ error: 'Informe o nome do fornecedor.' });
        if (!Number.isFinite(valor) || valor <= 0) return res.status(400).json({ error: 'Informe o valor total da nota (maior que zero).' });
        if (!emissao || isNaN(new Date(emissao).getTime())) return res.status(400).json({ error: 'Informe uma data de emissão válida.' });

        // Fornecedor: reaproveita/cria (mesmo padrão da captura automática).
        let fornecedor = cnpj ? await prisma.fornecedor.findFirst({ where: { cnpjCpf: cnpj } }) : null;
        if (!fornecedor && cnpj) {
            fornecedor = await prisma.fornecedor.create({
                data: { cnpjCpf: cnpj, razaoSocial: fornecedorNome || `Fornecedor ${cnpj}`, origem: tipo, statusEnvioCA: 'NAO_ENVIAR' }
            });
        }

        // Evita duplicar o mesmo lançamento (fornecedor + número).
        if (numero && cnpj) {
            const dup = await prisma.notaEntrada.findFirst({
                where: { fornecedorCnpj: cnpj, numero, status: { not: 'CANCELADA_EMITENTE' } }
            });
            if (dup) return res.status(409).json({ error: `Já existe a nota ${dup.numero} deste fornecedor na lista (status ${dup.status}).` });
        }

        const chaveManual = `MANUAL-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const descricao = String(body.descricao || '').trim()
            || (tipo === 'NFSE' ? 'Serviço (lançamento manual)' : 'Item (lançamento manual)');

        const nota = await prisma.notaEntrada.create({
            data: {
                tipo,
                chave: chaveManual,
                numero,
                fornecedorCnpj: cnpj || '',
                fornecedorNome,
                fornecedorId: fornecedor?.id || null,
                emissao: parseVencimento(emissao),
                valorTotal: round2(valor),
                status: 'NOVA',
                manifestada: true,
                infComplementar: 'Nota lançada manualmente (sem XML capturado).',
                itens: {
                    create: [{
                        numeroItem: 1,
                        codigoFornecedor: 'MANUAL',
                        descricao,
                        unidade: tipo === 'NFSE' ? 'SV' : 'UN',
                        quantidade: 1,
                        valorUnitario: round2(valor),
                        valorTotal: round2(valor)
                    }]
                }
            }
        });

        res.status(201).json({ ok: true, nota: formatarNotaLista(nota) });
    } catch (error) {
        console.error('Erro ao lançar nota manual:', error);
        res.status(500).json({ error: 'Erro ao lançar a nota manualmente.' });
    }
});

// ── POST /buscar-chave — busca UMA NF-e na SEFAZ pela chave de acesso (44 dígitos) ──
// Puxa a nota sem precisar do arquivo XML (a chave está na DANFE/boleto/e-mail).
// Só NF-e (SEFAZ) e só onde a empresa é a destinatária.
router.post('/buscar-chave', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const chave = normalizarChaveNFe(req.body?.chave); // 44 posições, pode ser alfanumérica
        if (!chave) {
            return res.status(400).json({ error: 'Informe a chave de acesso com 44 posições (está na DANFE, no boleto ou no e-mail da nota).' });
        }

        const jaExistente = await prisma.notaEntrada.findUnique({ where: { chave } });
        const r = await sefazDfeService.buscarPorChave(chave);
        if (!r.ok) {
            // Em espera (SEFAZ no intervalo) → o front oferece agendar. Não é erro: HTTP 200 com emEspera.
            if (r.emEspera) return res.json({ ok: false, emEspera: true, proximaConsultaEm: r.proximaConsultaEm || null, motivo: r.motivo });
            return res.status(422).json({ error: r.motivo || 'Não foi possível consultar a SEFAZ agora.' });
        }

        const nota = await prisma.notaEntrada.findUnique({ where: { chave } });
        if (!nota) {
            return res.status(404).json({ error: 'A SEFAZ não retornou essa nota. Confira a chave — e lembre que só dá para puxar notas em que a sua empresa é a destinatária.' });
        }

        res.status(jaExistente ? 200 : 201).json({
            ok: true,
            jaExistia: !!jaExistente,
            aguardandoXml: nota.status === 'AGUARDANDO_XML',
            nota: formatarNotaLista(nota)
        });
    } catch (error) {
        console.error('Erro ao buscar nota por chave:', error);
        res.status(500).json({ error: 'Erro ao buscar a nota pela chave.' });
    }
});

// ── POST /buscar-chave/agendar — agenda a busca por chave quando a SEFAZ está no intervalo de espera ──
// O worker processa quando liberar e a nota aparece sozinha na lista.
router.post('/buscar-chave/agendar', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const chave = normalizarChaveNFe(req.body?.chave); // 44 posições, pode ser alfanumérica
        if (!chave) {
            return res.status(400).json({ error: 'Informe a chave de acesso com 44 posições.' });
        }
        // Se a nota já está na lista, não precisa agendar.
        const existente = await prisma.notaEntrada.findUnique({ where: { chave } });
        if (existente) {
            return res.json({ ok: true, jaExistia: true, nota: formatarNotaLista(existente) });
        }
        // Dedupe: se já houver uma pendente para a mesma chave, reaproveita.
        const pendente = await prisma.notaBuscaAgendada.findFirst({ where: { chave, status: 'PENDENTE' } });
        if (!pendente) {
            await prisma.notaBuscaAgendada.create({ data: { chave, criadoPorId: req.user.id } });
        }
        const status = await sefazDfeService.statusCaptura();
        res.status(201).json({ ok: true, agendada: true, proximaConsultaEm: status.proximaConsultaEm || null });
    } catch (error) {
        console.error('Erro ao agendar busca por chave:', error);
        res.status(500).json({ error: 'Erro ao agendar a busca pela chave.' });
    }
});

// ── GET /:id — detalhe da nota com itens (+ de-para lembrado) e duplicatas ──
router.get('/:id', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const nota = await prisma.notaEntrada.findUnique({
            where: { id: req.params.id },
            include: {
                fornecedor: { select: { id: true, razaoSocial: true, nomeFantasia: true, contaAzulId: true } },
                itens: { orderBy: { numeroItem: 'asc' } },
                duplicatas: { orderBy: { vencimento: 'asc' } },
                parcelasVinculadas: {
                    orderBy: { criadoEm: 'asc' },
                    include: {
                        parcelaPagar: {
                            include: { contaPagar: { select: { id: true, descricao: true } } }
                        }
                    }
                },
                // Histórico de manifestações (inclusive as recusadas pela SEFAZ) — mais recente primeiro.
                manifestacoes: { orderBy: { criadoEm: 'desc' } }
            }
        });
        if (!nota) return res.status(404).json({ error: 'Nota não encontrada.' });

        // Parcelas já lançadas às quais esta nota foi vinculada (caminho "NF chegou depois").
        const contasVinculadas = [...new Set(nota.parcelasVinculadas.map((v) => v.parcelaPagar.contaPagarId))];
        const totaisPorConta = new Map();
        for (const contaId of contasVinculadas) {
            totaisPorConta.set(contaId, await prisma.parcelaPagar.count({
                where: { contaPagarId: contaId, status: { not: 'CANCELADO' } }
            }));
        }
        const parcelasVinculadas = nota.parcelasVinculadas.map((v) => ({
            parcelaPagarId: v.parcelaPagarId,
            contaPagarId: v.parcelaPagar.contaPagarId,
            descricao: v.parcelaPagar.contaPagar?.descricao || null,
            numeroParcela: v.parcelaPagar.numeroParcela,
            totalParcelas: totaisPorConta.get(v.parcelaPagar.contaPagarId) || null,
            dataVencimento: v.parcelaPagar.dataVencimento,
            valorParcela: num(v.parcelaPagar.valor),
            valorVinculado: num(v.valorVinculado),
            statusParcela: v.parcelaPagar.status,
            tipoDiferenca: v.tipoDiferenca,
            observacao: v.observacao
        }));
        const somaVinculada = round2(parcelasVinculadas.reduce((s, v) => s + (v.valorVinculado || 0), 0));

        // De-para lembrado: match por (fornecedorCnpj + codigoFornecedor), fallback EAN
        const vinculos = nota.fornecedorCnpj
            ? await prisma.fornecedorProdutoVinculo.findMany({
                where: { fornecedorCnpj: nota.fornecedorCnpj },
                include: {
                    itemPcp: { select: { id: true, nome: true, unidade: true } },
                    produto: { select: { id: true, nome: true, unidade: true, ativo: true } }
                }
            })
            : [];
        const porCodigo = new Map(vinculos.map((v) => [v.codigoFornecedor, v]));
        const porEan = new Map(vinculos.filter((v) => v.ean).map((v) => [v.ean, v]));

        // Parse ao vivo do XML salvo — só quando faltar algum dado no banco (notas antigas,
        // capturadas antes de infAdProd/naturezaOperacao/cfop virarem colunas).
        const precisaXml = nota.infComplementar == null
            || nota.naturezaOperacao == null
            || nota.itens.some((i) => i.infAdProd == null || i.cfop == null);
        const parsed = precisaXml ? parseXmlSalvo(nota) : null;
        const parsedItens = new Map((parsed?.itens || []).map((i) => [String(i.codigoFornecedor), i]));

        // Nome de quem marcou os itens como "não é estoque" e de quem manifestou a nota
        // (ids SEM FK — resolvidos aqui, numa consulta só).
        const marcadoresIds = [...new Set([
            ...nota.itens.map((i) => i.semEstoqueMarcadoPorId),
            nota.manifestacaoPorId,
            ...nota.manifestacoes.map((m) => m.criadoPorId)
        ].filter(Boolean))];
        const marcadores = marcadoresIds.length > 0
            ? await prisma.vendedor.findMany({ where: { id: { in: marcadoresIds } }, select: { id: true, nome: true } })
            : [];
        const nomePorId = new Map(marcadores.map((v) => [v.id, v.nome]));

        const itens = nota.itens.map((item) => {
            const v = porCodigo.get(item.codigoFornecedor) || (item.ean ? porEan.get(item.ean) : null) || null;
            // Item marcado como "não é estoque" NESTA nota: a marcação vence a memória do
            // de-para SÓ na parte do PRODUTO (senão a tela reabriria sugerindo produto para o
            // frete/imposto e o usuário salvaria mercadoria que não existe no estoque).
            // A memória de CATEGORIA continua valendo — é justamente o item "não é estoque"
            // (frete, serviço, imposto) que mais depende dela: sem isso, refazer a conferência
            // jogaria a linha na categoria padrão e mudaria o rateio/DRE em silêncio.
            const marcadoSemEstoque = !!item.semEstoqueMotivo;
            // Memória existe se houver vínculo de produto (Produto ou ItemPcp) OU categoria memorizada
            const temMemoria = v && (
                (!marcadoSemEstoque && (v.produtoId != null || v.itemPcpId != null))
                || v.categoria != null || v.categoriaCaId != null
            );
            const px = parsedItens.get(String(item.codigoFornecedor));

            // Resolve o alvo do vínculo (Produto tem prioridade se ambos setados, mas gravamos só um).
            // Item marcado como "não é estoque" nunca devolve alvo — vai sem produto sugerido.
            const alvo = !marcadoSemEstoque && v && v.produtoId
                ? { value: `PROD:${v.produtoId}`, nome: v.produto?.nome || null, unidade: v.produto?.unidade || null }
                : (!marcadoSemEstoque && v && v.itemPcpId
                    ? { value: `PCP:${v.itemPcpId}`, nome: v.itemPcp?.nome || null, unidade: v.itemPcp?.unidade || null }
                    : { value: null, nome: null, unidade: null });
            return {
                id: item.id,
                numeroItem: item.numeroItem,
                codigoFornecedor: item.codigoFornecedor,
                ean: item.ean,
                descricao: item.descricao,
                ncm: item.ncm,
                unidade: item.unidade,
                quantidade: num(item.quantidade),
                valorUnitario: num(item.valorUnitario),
                valorTotal: num(item.valorTotal),
                cfop: item.cfop || px?.cfop || null,
                categoria: item.categoria || null,
                categoriaCaId: item.categoriaCaId || null,
                infAdProd: item.infAdProd || px?.infAdProd || null,
                // "Não é estoque": destino explícito do item que não vira produto/insumo.
                semEstoqueMotivo: item.semEstoqueMotivo || null,
                semEstoqueObs: item.semEstoqueObs || null,
                semEstoqueMarcadoEm: item.semEstoqueMarcadoEm || null,
                semEstoqueMarcadoPorNome: item.semEstoqueMarcadoPorId ? (nomePorId.get(item.semEstoqueMarcadoPorId) || null) : null,
                vinculo: temMemoria
                    ? {
                        value: alvo.value,          // "PROD:<id>" | "PCP:<id>" | null
                        nome: alvo.nome,            // nome do produto/insumo vinculado
                        unidade: alvo.unidade,      // unidade "nossa" (para conversão/custo)
                        // (11/2026) produto sugerido está ativo? false = desativado (a tela avisa; vínculo novo é
                        // recusado no servidor). null quando o alvo não é Produto (insumo PCP / sem alvo).
                        ativo: !marcadoSemEstoque && v.produtoId ? v.produto?.ativo !== false : null,
                        // legado — mantido para telas antigas de detalhe:
                        itemPcpId: marcadoSemEstoque ? null : (v.itemPcpId || null),
                        itemPcpNome: alvo.nome,
                        itemPcpUnidade: alvo.unidade,
                        // item marcado não semeia conversão (não há produto para converter)
                        fatorConversao: marcadoSemEstoque ? 0 : num(v.fatorConversao),
                        categoria: v.categoria || null,
                        categoriaCaId: v.categoriaCaId || null,
                        lembrado: true
                    }
                    : null
            };
        });

        // "Registrar entrada (sem pagamento)": natureza + CFOPs efetivos (banco ou parse ao
        // vivo do XML, para notas antigas) alimentam a sugestão automática do motivo.
        const naturezaOperacao = nota.naturezaOperacao || parsed?.naturezaOperacao || null;
        const motivoSugerido = sefazDfeService.detectarMotivoEntrada({
            naturezaOperacao,
            cfops: itens.map((i) => i.cfop)
        });

        // A nota já tem entrada de estoque ATIVA? (ledger com linhas não estornadas; para
        // notas conferidas antes do ledger, o histórico de compras antigo faz esse papel)
        // `entradaEstoque` = o que está somado HOJE (produto, quantidade convertida e custo
        // de cada item) — é o que a tela de correção usa para pré-preencher, em vez da
        // memória do de-para, que pode ter mudado numa nota posterior do mesmo fornecedor.
        const entradaEstoque = await notaEstoqueService.entradaAplicada(prisma, nota.id);
        const estoqueAplicado = entradaEstoque.length > 0;

        // Produtos que o servidor considera "já gravados" nesta nota (MESMA função da trava de
        // produto desativado): a tela usa para não bloquear reconferência/correção de um produto
        // que foi desativado depois. Sempre array (vazio se nenhum). Falha aqui não derruba a nota.
        let produtosJaGravadosIds = [];
        try {
            produtosJaGravadosIds = [...(await produtosJaGravadosNaNota(prisma, nota.id))];
        } catch (e) {
            console.error('[NotasEntrada] produtosJaGravadosIds:', e.message);
        }

        res.json({
            id: nota.id,
            tipo: nota.tipo,
            // ids de Produto já gravados nesta nota (ledger/compras, inclusive estornados)
            produtosJaGravadosIds,
            chave: nota.chave,
            nsu: nota.nsu,
            numero: nota.numero,
            serie: nota.serie,
            fornecedorCnpj: nota.fornecedorCnpj,
            fornecedorNome: nota.fornecedorNome,
            fornecedor: nota.fornecedor
                ? { id: nota.fornecedor.id, razaoSocial: nota.fornecedor.razaoSocial, nomeFantasia: nota.fornecedor.nomeFantasia, sincronizadoCA: !!nota.fornecedor.contaAzulId }
                : null,
            emissao: nota.emissao,
            valorTotal: num(nota.valorTotal),
            status: nota.status,
            manifestada: nota.manifestada, // Ciência da Operação (210210) automática — NÃO é o aceite
            // Manifestação do destinatário (ato do usuário). Só existe quando a SEFAZ ACEITOU.
            manifestacaoTipo: nota.manifestacaoTipo || null,
            manifestacaoEm: nota.manifestacaoEm || null,
            manifestacaoJustificativa: nota.manifestacaoJustificativa || null,
            manifestacaoProtocolo: nota.manifestacaoProtocolo || null,
            manifestacaoCStat: nota.manifestacaoCStat || null,
            manifestacaoPorNome: nota.manifestacaoPorId ? (nomePorId.get(nota.manifestacaoPorId) || null) : null,
            // Histórico COMPLETO das tentativas (inclusive as que a SEFAZ recusou).
            manifestacoes: nota.manifestacoes.map((m) => ({
                id: m.id,
                tipoEvento: m.tipoEvento,
                tipo: TIPO_POR_EVENTO_MANIFESTACAO[m.tipoEvento] || null,
                rotulo: LABEL_EVENTO_MANIFESTACAO[m.tipoEvento] || m.tipoEvento,
                justificativa: m.justificativa || null,
                aceito: m.aceito,
                cStat: m.cStat || null,
                xMotivo: m.xMotivo || null,
                protocolo: m.protocolo || null,
                erro: m.erro || null,
                criadoEm: m.criadoEm,
                criadoPorNome: m.criadoPorId ? (nomePorId.get(m.criadoPorId) || null) : null
            })),
            naturezaOperacao,
            // Entrada sem pagamento (bonificação/amostra/remessa/comodato)
            motivoEntrada: nota.motivoEntrada || null,
            observacaoEntrada: nota.observacaoEntrada || null,
            entradaRegistradaEm: nota.entradaRegistradaEm,
            motivoSugerido, // null quando natureza/CFOPs não indicam entrada sem pagamento
            observacoes: nota.infComplementar || parsed?.infComplementar || null,
            temXml: !!nota.xmlPath,
            contaPagarId: nota.contaPagarId,
            estoqueAplicado, // true = esta nota já somou estoque (ledger ativo, ou histórico antigo)
            entradaEstoque,  // [{ notaEntradaItemId, vinculo, nome, unidade, quantidade, custoUnitario }]
            criadoEm: nota.criadoEm,
            itens,
            duplicatas: nota.duplicatas.map((d) => ({
                numero: d.numero,
                vencimento: d.vencimento,
                valor: num(d.valor)
            })),
            parcelasVinculadas,
            somaVinculada
        });
    } catch (error) {
        console.error('Erro ao detalhar nota recebida:', error);
        res.status(500).json({ error: 'Erro ao detalhar nota recebida.' });
    }
});

// ── GET /:id/xml — download do XML completo ──
router.get('/:id/xml', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const nota = await prisma.notaEntrada.findUnique({ where: { id: req.params.id } });
        if (!nota) return res.status(404).json({ error: 'Nota não encontrada.' });
        if (!nota.xmlPath) return res.status(404).json({ error: 'O XML completo desta nota ainda não foi baixado da SEFAZ.' });

        const abs = path.isAbsolute(nota.xmlPath)
            ? nota.xmlPath
            : path.join(__dirname, '..', nota.xmlPath);
        if (!fs.existsSync(abs)) return res.status(404).json({ error: 'Arquivo XML não encontrado no servidor.' });

        res.setHeader('Content-Type', 'application/xml');
        res.setHeader('Content-Disposition', `attachment; filename="${nota.chave}.xml"`);
        fs.createReadStream(abs).pipe(res);
    } catch (error) {
        console.error('Erro ao baixar XML da nota:', error);
        res.status(500).json({ error: 'Erro ao baixar o XML da nota.' });
    }
});

// ── GET /:id/danfe — DANFE (NF-e) ou espelho da NFS-e em HTML, do XML salvo ──
router.get('/:id/danfe', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const nota = await prisma.notaEntrada.findUnique({ where: { id: req.params.id } });
        if (!nota) return res.status(404).json({ error: 'Nota não encontrada.' });

        const abs = xmlAbsPath(nota);
        if (!fs.existsSync(abs)) {
            return res.status(404).json({ error: 'O XML completo desta nota ainda não foi baixado — não é possível gerar a impressão.' });
        }

        let html;
        try {
            const xmlString = fs.readFileSync(abs, 'utf8');
            html = nota.tipo === 'NFSE'
                ? nfseAdnService.montarEspelhoNfseHtml(xmlString)
                : montarDanfeHtml(xmlString); // recebe a STRING crua do XML e parseia tudo internamente
        } catch (e) {
            return res.status(422).json({ error: `Não foi possível ler o XML da nota: ${e.message}` });
        }

        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(html);
    } catch (error) {
        console.error('Erro ao gerar DANFE da nota:', error);
        res.status(500).json({ error: 'Erro ao gerar a DANFE da nota.' });
    }
});

// =============================================================
// NF-e DE DEVOLUÇÃO A FORNECEDOR (devolução de compra) — services/devolucaoFornecedorNfeService.js
// Não mexe em estoque nem em contas a pagar. Bloqueado para agente de IA (política + assertNaoAgente).
// =============================================================
const checkVerDevolucaoFornecedor = async (req, res, next) => {
    const perms = req._perms || await getPerms(req.user.id);
    req._perms = perms;
    if (!perms.admin && !perms.Pode_Acessar_Notas_Recebidas && !perms.Pode_Acessar_Notas_Fiscais) {
        return res.status(403).json({ error: 'Sem permissão para ver as devoluções desta nota.' });
    }
    next();
};

const checkEmitirNF = async (req, res, next) => {
    const perms = req._perms || await getPerms(req.user.id);
    req._perms = perms;
    if (!perms.admin && !perms.Pode_Emitir_NF) {
        return res.status(403).json({ error: 'Sem permissão para emitir notas fiscais.' });
    }
    next();
};

const rotaDevolucaoFornecedor = (acao) => async (req, res) => {
    try {
        res.json(await acao(req));
    } catch (error) {
        if (error.status && error.status < 500) return res.status(error.status).json({ error: error.message });
        console.error('[NotasEntrada] devolução a fornecedor:', error);
        res.status(500).json({ error: 'Erro na devolução a fornecedor. Atualize a tela antes de tentar de novo.' });
    }
};

router.get('/:id/devolucao-fornecedor', verificarAuth, checkVerDevolucaoFornecedor,
    rotaDevolucaoFornecedor((req) => devolucaoFornecedor.consultar(req.params.id)));

router.post('/:id/devolucao-fornecedor/previa', verificarAuth, checkEmitirNF,
    rotaDevolucaoFornecedor((req) => devolucaoFornecedor.montarPrevia(req.params.id, req.body || {})));

router.post('/:id/devolucao-fornecedor/emitir', verificarAuth, checkEmitirNF,
    rotaDevolucaoFornecedor(async (req) => ({ ok: true, devolucao: await devolucaoFornecedor.emitir(req.params.id, req.body || {}, req.user) })));

router.post('/:id/devolucao-fornecedor/:notaId/consultar', verificarAuth, checkEmitirNF,
    rotaDevolucaoFornecedor(async (req) => ({ ok: true, devolucao: await devolucaoFornecedor.consultarNota(req.params.id, req.params.notaId) })));

router.post('/:id/devolucao-fornecedor/:notaId/cancelar', verificarAuth, checkEmitirNF,
    rotaDevolucaoFornecedor(async (req) => ({ ok: true, devolucao: await devolucaoFornecedor.cancelar(req.params.id, req.params.notaId, req.body?.justificativa) })));

// =============================================================
// VINCULAR NOTA A PARCELA(S) JÁ LANÇADA(S)
// Caminho alternativo ao "gerar despesa nova": o contrato/serviço já foi lançado
// (às vezes já pago) e a NF só chega depois. Vincular NÃO cria conta a pagar.
// =============================================================

// ── GET /:id/parcelas-compativeis — parcelas candidatas para vincular ──
// Padrão: parcelas do MESMO fornecedor da nota (inclusive PAGAS).
// Com ?busca= procura em QUALQUER fornecedor (fallback quando o CNPJ não bate).
router.get('/:id/parcelas-compativeis', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const nota = await prisma.notaEntrada.findUnique({ where: { id: req.params.id } });
        if (!nota) return res.status(404).json({ error: 'Nota não encontrada.' });

        const busca = String(req.query.busca || '').trim();

        const whereParcela = {
            status: { not: 'CANCELADO' },
            contaPagar: { status: { not: 'CANCELADO' } }
        };

        if (busca) {
            // Busca livre: qualquer fornecedor (descrição da conta, nº da nota, nome do fornecedor)
            whereParcela.contaPagar = {
                status: { not: 'CANCELADO' },
                OR: [
                    { descricao: { contains: busca, mode: 'insensitive' } },
                    { numeroNota: { contains: busca, mode: 'insensitive' } },
                    { fornecedor: { razaoSocial: { contains: busca, mode: 'insensitive' } } },
                    { fornecedor: { nomeFantasia: { contains: busca, mode: 'insensitive' } } }
                ]
            };
        } else {
            // Padrão: só o fornecedor da nota (por fornecedorId ou por CNPJ normalizado)
            const ids = new Set();
            if (nota.fornecedorId) ids.add(nota.fornecedorId);
            const cnpj = normalizarDoc(nota.fornecedorCnpj);
            if (cnpj) {
                const forns = await prisma.fornecedor.findMany({ where: { cnpjCpf: cnpj }, select: { id: true } });
                forns.forEach((f) => ids.add(f.id));
            }
            if (ids.size === 0) {
                return res.json({ notaValor: num(nota.valorTotal), jaVinculadoTotal: 0, parcelas: [] });
            }
            whereParcela.contaPagar = { status: { not: 'CANCELADO' }, fornecedorId: { in: [...ids] } };
        }

        const parcelas = await prisma.parcelaPagar.findMany({
            where: whereParcela,
            orderBy: { dataVencimento: 'asc' },
            take: 300,
            include: {
                contaPagar: {
                    select: {
                        id: true, descricao: true, categoria: true,
                        fornecedor: { select: { razaoSocial: true, nomeFantasia: true } }
                    }
                },
                notasVinculadas: { include: { notaEntrada: { select: { id: true, numero: true } } } }
            }
        });

        // Quantas parcelas (não canceladas) cada conta tem — para exibir "2/12"
        const contaIds = [...new Set(parcelas.map((p) => p.contaPagarId))];
        const totais = contaIds.length
            ? await prisma.parcelaPagar.groupBy({
                by: ['contaPagarId'],
                where: { contaPagarId: { in: contaIds }, status: { not: 'CANCELADO' } },
                _count: { _all: true }
            })
            : [];
        const totalPorConta = new Map(totais.map((t) => [t.contaPagarId, t._count._all]));

        const jaVinculadoTotal = round2(
            parcelas.reduce((s, p) => s + p.notasVinculadas
                .filter((v) => v.notaEntradaId === nota.id)
                .reduce((s2, v) => s2 + Number(v.valorVinculado), 0), 0)
        );

        res.json({
            notaValor: num(nota.valorTotal),
            jaVinculadoTotal,
            parcelas: parcelas.map((p) => ({
                parcelaPagarId: p.id,
                contaPagarId: p.contaPagarId,
                descricao: p.contaPagar?.descricao || null,
                categoria: p.contaPagar?.categoria || null,
                numeroParcela: p.numeroParcela,
                totalParcelas: totalPorConta.get(p.contaPagarId) || null,
                dataVencimento: p.dataVencimento,
                valor: num(p.valor),
                status: p.status,
                fornecedorNome: p.contaPagar?.fornecedor?.razaoSocial || p.contaPagar?.fornecedor?.nomeFantasia || null,
                saldoDisponivel: calcularSaldoDisponivel(p.valor, p.notasVinculadas, nota.id),
                notasVinculadas: p.notasVinculadas.map((v) => ({
                    notaEntradaId: v.notaEntradaId,
                    numero: v.notaEntrada?.numero || null,
                    valorVinculado: num(v.valorVinculado)
                }))
            }))
        });
    } catch (error) {
        console.error('Erro ao listar parcelas compatíveis:', error);
        res.status(500).json({ error: 'Erro ao listar as parcelas compatíveis.' });
    }
});

// ── POST /:id/vincular-parcelas — anexa a nota a parcela(s) já existente(s) ──
// Body: { vinculos:[{ parcelaPagarId, valorVinculado }], acaoDiferenca, observacao? }
router.post('/:id/vincular-parcelas', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const { vinculos, acaoDiferenca, observacao } = req.body || {};

        const nota = await prisma.notaEntrada.findUnique({ where: { id: req.params.id } });
        if (!nota) return res.status(404).json({ error: 'Nota não encontrada.' });
        if (nota.status === 'ENTRADA_REGISTRADA') {
            return res.status(400).json({ error: `Esta nota foi registrada como entrada sem pagamento (motivo: ${LABEL_MOTIVO_ENTRADA[nota.motivoEntrada] || nota.motivoEntrada || 'não informado'}). Desfaça o registro antes de vincular a parcelas.` });
        }
        if (!['NOVA', 'VINCULADA'].includes(nota.status)) {
            return res.status(400).json({ error: `Só é possível vincular nota com status NOVA ou VINCULADA (status atual: ${nota.status}).` });
        }

        if (!Array.isArray(vinculos) || vinculos.length === 0) {
            return res.status(400).json({ error: 'Selecione ao menos uma parcela para vincular.' });
        }
        const acao = String(acaoDiferenca || 'NENHUMA').toUpperCase();
        if (!ACOES_DIFERENCA.includes(acao)) {
            return res.status(400).json({ error: 'Ação para a diferença inválida (use NENHUMA, AJUSTAR_PARCELA, DESCONTO ou ACRESCIMO).' });
        }

        // Normaliza e valida os valores
        const pedidos = [];
        const vistos = new Set();
        for (const v of vinculos) {
            const parcelaPagarId = String(v?.parcelaPagarId || '');
            const valorVinculado = round2(Number(v?.valorVinculado));
            if (!parcelaPagarId) return res.status(400).json({ error: 'Vínculo sem parcela informada.' });
            if (vistos.has(parcelaPagarId)) return res.status(400).json({ error: 'A mesma parcela foi enviada duas vezes.' });
            vistos.add(parcelaPagarId);
            if (!Number.isFinite(valorVinculado) || valorVinculado <= 0) {
                return res.status(400).json({ error: 'Todo vínculo precisa de um valor maior que zero.' });
            }
            pedidos.push({ parcelaPagarId, valorVinculado });
        }

        const parcelas = await prisma.parcelaPagar.findMany({
            where: { id: { in: pedidos.map((p) => p.parcelaPagarId) } },
            include: {
                contaPagar: { select: { id: true, status: true } },
                pagamentos: { where: { estornado: false } },
                notasVinculadas: true
            }
        });
        const porId = new Map(parcelas.map((p) => [p.id, p]));

        for (const pedido of pedidos) {
            const parcela = porId.get(pedido.parcelaPagarId);
            if (!parcela) return res.status(400).json({ error: 'Uma das parcelas selecionadas não existe mais.' });
            if (parcela.status === 'CANCELADO') {
                return res.status(400).json({ error: `A parcela ${parcela.numeroParcela} está cancelada e não pode receber nota.` });
            }
            if (parcela.contaPagar?.status === 'CANCELADO') {
                return res.status(400).json({ error: `A despesa da parcela ${parcela.numeroParcela} está cancelada e não pode receber nota.` });
            }
            const saldo = calcularSaldoDisponivel(parcela.valor, parcela.notasVinculadas, nota.id);
            if (pedido.valorVinculado > saldo + 0.01) {
                return res.status(400).json({
                    error: `O valor vinculado à parcela ${parcela.numeroParcela} (R$ ${pedido.valorVinculado.toFixed(2)}) passa do que ainda está livre nela (R$ ${saldo.toFixed(2)}) — outra nota já ocupa parte dessa parcela.`
                });
            }
        }

        const somaVinculada = round2(pedidos.reduce((s, p) => s + p.valorVinculado, 0));
        const valorNota = nota.valorTotal != null ? round2(Number(nota.valorTotal)) : null;
        if (valorNota != null && somaVinculada > valorNota + 0.01) {
            return res.status(400).json({
                error: `A soma vinculada (R$ ${somaVinculada.toFixed(2)}) não pode passar do valor da nota (R$ ${valorNota.toFixed(2)}).`
            });
        }

        const tipoDiferenca = tipoDiferencaDaAcao(acao);
        const obs = observacao?.trim() || null;
        const avisos = [];

        // Parcelas que o ajuste NÃO pode tocar (já pagas) — só avisamos.
        const pagasIgnoradas = acao === 'AJUSTAR_PARCELA'
            ? pedidos.map((p) => porId.get(p.parcelaPagarId)).filter(parcelaEstaPaga)
            : [];
        if (pagasIgnoradas.length > 0) {
            avisos.push(`Parcela(s) já paga(s) não tiveram o valor ajustado: ${pagasIgnoradas.map((p) => `nº ${p.numeroParcela}`).join(', ')}.`);
        }

        await prisma.$transaction(async (tx) => {
            const contasAfetadas = new Set();

            for (const pedido of pedidos) {
                const parcela = porId.get(pedido.parcelaPagarId);
                await tx.notaEntradaParcela.upsert({
                    where: {
                        notaEntradaId_parcelaPagarId: {
                            notaEntradaId: nota.id,
                            parcelaPagarId: pedido.parcelaPagarId
                        }
                    },
                    update: { valorVinculado: pedido.valorVinculado, tipoDiferenca, observacao: obs },
                    create: {
                        notaEntradaId: nota.id,
                        parcelaPagarId: pedido.parcelaPagarId,
                        valorVinculado: pedido.valorVinculado,
                        tipoDiferenca,
                        observacao: obs
                    }
                });

                // Ajuste do valor da parcela — só nas NÃO pagas.
                if (acao === 'AJUSTAR_PARCELA' && !parcelaEstaPaga(parcela)) {
                    await tx.parcelaPagar.update({
                        where: { id: parcela.id },
                        data: { valor: pedido.valorVinculado }
                    });
                    contasAfetadas.add(parcela.contaPagarId);
                }
            }

            // Recalcula total e status das contas cujas parcelas mudaram de valor.
            for (const contaId of contasAfetadas) {
                const todas = await tx.parcelaPagar.findMany({
                    where: { contaPagarId: contaId, status: { not: 'CANCELADO' } }
                });
                const novoTotal = round2(todas.reduce((s, p) => s + Number(p.valor), 0));
                const novoStatus = contasPagarCaSyncService.calcularStatusContaPagar(todas);
                const conta = await tx.contaPagar.findUnique({ where: { id: contaId }, select: { status: true } });
                await tx.contaPagar.update({
                    where: { id: contaId },
                    data: {
                        valorTotal: novoTotal,
                        ...(conta && conta.status !== 'CANCELADO' ? { status: novoStatus } : {})
                    }
                });
            }

            // A nota vira VINCULADA. contaPagarId NÃO é tocado (é do fluxo "gerou despesa nova").
            await tx.notaEntrada.update({
                where: { id: nota.id },
                data: { status: 'VINCULADA', ...(nota.dataEntrada ? {} : { dataEntrada: new Date() }) }
            });
        }, { timeout: 20000, maxWait: 10000 });

        // Total vinculado a esta nota DEPOIS da operação (pode incluir vínculos anteriores).
        const todosVinculos = await prisma.notaEntradaParcela.findMany({ where: { notaEntradaId: nota.id } });
        const totalVinculado = round2(todosVinculos.reduce((s, v) => s + Number(v.valorVinculado), 0));
        const diferenca = valorNota != null ? round2(valorNota - totalVinculado) : null;

        if (diferenca != null && Math.abs(diferenca) > 0.01 && acao === 'NENHUMA') {
            avisos.push(`Sobrou diferença de R$ ${diferenca.toFixed(2)} entre o valor da nota e o que foi vinculado (registrada, sem alterar as parcelas).`);
        }

        // Log/side-effect fora da transação (nunca derruba a operação principal).
        googleDriveService.salvarXmlNota(nota, xmlAbsPath(nota))
            .catch((err) => console.error('[NotasEntrada] Drive (vincular-parcelas):', err?.message || err));

        // Confirmação da operação na SEFAZ — a nota é nossa e a mercadoria/serviço entrou.
        // FORA da transação; falha vira aviso, nunca desfaz o vínculo.
        const manifestacaoAviso = await confirmarOperacaoAuto(nota, req.user.id);

        res.json({
            ok: true,
            message: 'Nota vinculada à(s) parcela(s) existente(s). Nenhuma despesa nova foi criada.',
            vinculadas: pedidos.length,
            somaVinculada: totalVinculado,
            valorNota,
            diferenca,
            avisos,
            ...(manifestacaoAviso ? { manifestacaoAviso } : {})
        });
    } catch (error) {
        console.error('Erro ao vincular nota a parcelas:', error);
        res.status(500).json({ error: 'Erro ao vincular a nota às parcelas.' });
    }
});

// ── POST /:id/desvincular-parcelas — remove um vínculo (ou todos) ──
// Body opcional: { parcelaPagarId }. NÃO desfaz ajustes de valor já aplicados.
router.post('/:id/desvincular-parcelas', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const nota = await prisma.notaEntrada.findUnique({ where: { id: req.params.id } });
        if (!nota) return res.status(404).json({ error: 'Nota não encontrada.' });

        const parcelaPagarId = req.body?.parcelaPagarId ? String(req.body.parcelaPagarId) : null;
        const where = { notaEntradaId: nota.id, ...(parcelaPagarId ? { parcelaPagarId } : {}) };

        const existentes = await prisma.notaEntradaParcela.findMany({ where });
        if (existentes.length === 0) {
            return res.status(400).json({ error: 'Não há vínculo para remover nesta nota.' });
        }

        let restantes = 0;
        await prisma.$transaction(async (tx) => {
            await tx.notaEntradaParcela.deleteMany({ where });
            restantes = await tx.notaEntradaParcela.count({ where: { notaEntradaId: nota.id } });
            if (restantes === 0) {
                await tx.notaEntrada.update({
                    where: { id: nota.id },
                    data: { status: nota.xmlPath ? 'NOVA' : 'AGUARDANDO_XML', dataEntrada: null }
                });
            }
        }, { timeout: 20000, maxWait: 10000 });

        res.json({
            ok: true,
            message: parcelaPagarId ? 'Vínculo removido.' : 'Todos os vínculos foram removidos.',
            removidos: existentes.length,
            restantes,
            status: restantes === 0 ? (nota.xmlPath ? 'NOVA' : 'AGUARDANDO_XML') : 'VINCULADA',
            aviso: 'Se o valor de alguma parcela tinha sido ajustado no vínculo, ele NÃO volta sozinho — confira em Contas a Pagar.'
        });
    } catch (error) {
        console.error('Erro ao desvincular nota de parcelas:', error);
        res.status(500).json({ error: 'Erro ao remover o vínculo da nota.' });
    }
});

// Decodifica o vínculo unificado "PROD:<id>" / "PCP:<id>" → { produtoId, itemPcpId } (o não usado = null)
const decodeVinculo = (value) => {
    const s = String(value || '');
    if (s.startsWith('PROD:')) return { produtoId: s.slice(5) || null, itemPcpId: null };
    if (s.startsWith('PCP:')) return { produtoId: null, itemPcpId: s.slice(4) || null };
    return { produtoId: null, itemPcpId: null };
};

// Etapa 1 Entrada de Notas (09/2026): categoria de estoque → tipo do item PCP espelho
// (Matéria-Prima → MP, Embalagem → EMB). Compartilhado com pcpItemService (promoção de
// item órfão) — mora em categoriaEstoqueService.tipoPcpDaCategoria.
const tipoPcpDaCategoria = categoriaEstoqueService.tipoPcpDaCategoria;

// Motivos válidos para "este item NÃO é estoque" (destino explícito do item que não vira
// produto/insumo): serviço embutido, frete, imposto/taxa lançado como item, consumo
// imediato, bem imobilizado (freezer, painel LED, móveis — não é produto/insumo de
// compra recorrente, mas também não é exatamente "consumo imediato").
const MOTIVOS_SEM_ESTOQUE = ['SERVICO', 'FRETE', 'IMPOSTO', 'CONSUMO_IMEDIATO', 'IMOBILIZADO', 'OUTRO'];

// Normaliza a marcação "não é estoque" vinda do corpo → { motivo, obs } ou null.
const lerSemEstoque = (it) => {
    const motivo = String(it?.semEstoqueMotivo || '').toUpperCase().trim();
    if (!motivo) return null;
    const obs = String(it?.semEstoqueObs || '').trim();
    return { motivo, obs: obs || null };
};

// Item tem destino explícito? (vínculo com produto/insumo, criação de produto novo,
// ou marcação "não é estoque" com motivo)
const temDestinoExplicito = (it) => {
    if (!it) return false;
    const { produtoId, itemPcpId } = decodeVinculo(it.vinculo);
    return !!(produtoId || itemPcpId || it.criarProduto || lerSemEstoque(it));
};

// Validação do bloco `criarProduto` (nome, unidade, categoria existente). Devolve a mensagem de
// erro (string) ou null. Compartilhada por validarItensBody (gerar-conta/registrar-entrada/
// correção) e por POST /:id/criar-produto — mesmas regras, mesmas mensagens.
// `itemNota` (opcional) só entra na mensagem de categoria inexistente.
const validarCriarProduto = async (cp, itemNota = null) => {
    const { nome, categoria, unidade } = cp || {};
    if (!nome?.trim()) return 'Informe o nome do novo produto.';
    if (!unidade?.trim()) return 'Informe a unidade do novo produto.';
    if (!categoria?.trim()) return 'Escolha a categoria de estoque do novo produto.';
    const categoriaCanonica = await categoriaEstoqueService.canonizarNome(categoria);
    const categoriaExiste = await prisma.categoriaEstoque.findUnique({ where: { nome: categoriaCanonica }, select: { nome: true } });
    if (!categoriaExiste) {
        return `Categoria de estoque "${categoria}" não encontrada${itemNota ? ` (item "${itemNota.descricao || itemNota.id}")` : ''}. Cadastre-a em Configurações → Categorias de Estoque antes de usá-la.`;
    }
    return null;
};

/**
 * Cria o Produto novo de um item da nota (+ espelho no PCP quando a categoria é Matéria-Prima/
 * Embalagem). Roda DENTRO da transação `tx` — só banco, sem rede. Núcleo único usado pela
 * conferência (`processarItensConferencia`, via `criarProduto` no corpo) e por
 * POST /:id/criar-produto.
 * `itemNota` pode ser null (criação sem item): aí EAN/NCM/nomeOrigemNota vêm só do corpo.
 * @returns {{ produto, criado: {id,nome,codigo,categoria,itemPcpId}, itemPcp: object|null }}
 */
const criarProdutoDoItem = async (tx, nota, itemNota, cp, usuarioId) => {
    const { produto } = await produtoService.criar({
        nome: cp.nome,
        categoria: cp.categoria,
        categoriaProdutoId: cp.categoriaProdutoId || null,
        controlaEstoque: cp.controlaEstoque,
        unidade: cp.unidade,
        ean: cp.ean?.trim() || itemNota?.ean || null,
        // NCM do XML do fornecedor/da tela: inválido (≠ 8 dígitos) vira null — NUNCA trava a conferência.
        ncm: [cp.ncm, itemNota?.ncm].map(v => ncmValido(v) ? normalizarNcm(v) : null).find(Boolean) || null,
        nomeOrigemNota: itemNota?.descricao || null,
        notaOrigemId: nota.id
    }, { id: usuarioId }, tx);
    const criado = { id: produto.id, nome: produto.nome, codigo: produto.codigo, categoria: produto.categoria, itemPcpId: null };

    // Categoria Matéria-Prima/Embalagem: o produto vira TAMBÉM o espelho no PCP —
    // é a regra de fundo (MP/EMB só nascem de um Produto do cadastro, via importar)
    // passando a valer também na conferência da nota. O vínculo do ITEM DA NOTA
    // (o que entra no estoque e no de-para do fornecedor) continua sendo o
    // produtoId — por isso o chamador NÃO atribui `itemPcpId` (só vai no retorno, para
    // o toast/telas de PCP mostrarem o espelho criado junto).
    let itemPcp = null;
    const tipoPcp = tipoPcpDaCategoria(produto.categoria);
    if (tipoPcp) {
        itemPcp = await pcpItemService.importar({ produtoId: produto.id, tipo: tipoPcp }, tx);
        criado.itemPcpId = itemPcp.id;
    }
    return { produto, criado, itemPcp };
};

/**
 * FONTE ÚNICA de "produtos já gravados nesta nota" (11/2026) — usada pela trava de produto
 * desativado (`checarProdutosInativosNovos`) E pelo `GET /:id` (campo `produtosJaGravadosIds`,
 * para a tela saber exatamente o que o servidor aceita sem exigir permissão de Produtos).
 *
 * Um produto conta como "já gravado" quando existe linha DELE (estornada ou não) no ledger de
 * estoque da nota (`NotaEntradaEstoqueMov`) ou no histórico de compras da nota (`CompraItem`,
 * que também guarda a compra de produto que NÃO controla estoque, com `semEstoque:true`, e o
 * formato antigo). A memória do de-para (`FornecedorProdutoVinculo`) NÃO conta: ela só sugere —
 * e uma sugestão de produto desativado numa nota nova é justamente o caso que o dono quer travar.
 *
 * LIMITAÇÃO CONHECIDA (sem mudar schema não há como fechar): `NotaEntradaItem` NÃO guarda o
 * produto vinculado ao item. Logo, um produto que não deixou NENHUMA linha — ex.: produto que
 * não controla estoque numa `registrar-entrada` SEM custo (não gera CompraItem), ou item com
 * quantidade convertida 0 (pulado) — não é reconhecido como "já gravado"; se for desativado
 * depois, reenviar o mesmo vínculo recebe 400 PRODUTO_INATIVO (ativar o produto resolve).
 *
 * @param {object} db         prisma ou tx
 * @param {string} notaId
 * @param {string[]} [somenteIds] restringe a consulta a estes produtos (otimização da trava)
 * @returns {Promise<Set<string>>} ids de Produto
 */
const produtosJaGravadosNaNota = async (db, notaId, somenteIds = null) => {
    const filtroProduto = Array.isArray(somenteIds) ? { in: somenteIds } : { not: null };
    const [movs, compras] = await Promise.all([
        db.notaEntradaEstoqueMov.findMany({ where: { notaEntradaId: notaId, produtoId: filtroProduto }, select: { produtoId: true } }),
        db.compraItem.findMany({ where: { notaEntradaId: notaId, produtoId: filtroProduto }, select: { produtoId: true } })
    ]);
    return new Set([...movs, ...compras].map((m) => m.produtoId).filter(Boolean));
};

/**
 * Trava de PRODUTO DESATIVADO (11/2026, pedido do dono). Defesa no servidor, além da tela:
 * um item NÃO pode ser vinculado (PROD:<id>) a produto inativo sem que alguém com a permissão
 * "Produtos → editar" o ative antes (PATCH /api/produtos/:id/status { ativo:true }).
 *
 * Só vale para vínculo NOVO. "Já gravado" = `produtosJaGravadosNaNota` (ver critério e
 * limitação lá): o vínculo com um produto inativo é aceito se esse MESMO produto já esteve
 * ligado a esta nota. Assim reabrir/reconferir (cancelar-conferencia + gerar-conta de novo) e
 * corrigir mantendo o mesmo vínculo continuam funcionando.
 * Granularidade: por NOTA (o ledger tem o item, o CompraItem antigo não) — trocar o produto de um
 * item por outro inativo que já era de OUTRO item da mesma nota passa; é raro e inofensivo.
 * `PCP:` (insumo) e produto novo (`criarProduto`, nasce ativo) não são afetados.
 * @returns {Promise<null|{error:string,codigo:string,itensPendentes:Array}>}
 */
const checarProdutosInativosNovos = async (itensBody, itensNota, nota) => {
    const alvos = [];
    for (const it of itensBody) {
        const { produtoId } = decodeVinculo(it?.vinculo);
        if (produtoId && itensNota.has(it.itemId)) alvos.push({ itemNota: itensNota.get(it.itemId), produtoId });
    }
    if (alvos.length === 0) return null;
    const ids = [...new Set(alvos.map((a) => a.produtoId))];
    const inativos = await prisma.produto.findMany({ where: { id: { in: ids }, ativo: false }, select: { id: true, nome: true } });
    if (inativos.length === 0) return null;

    const jaGravados = await produtosJaGravadosNaNota(prisma, nota.id, inativos.map((p) => p.id));
    const nomePorId = new Map(inativos.map((p) => [p.id, p.nome]));

    const itensPendentes = alvos
        .filter((a) => nomePorId.has(a.produtoId) && !jaGravados.has(a.produtoId))
        .map((a) => ({
            id: a.itemNota.id,
            descricao: a.itemNota.descricao,
            codigoFornecedor: a.itemNota.codigoFornecedor,
            produtoId: a.produtoId,
            produtoNome: nomePorId.get(a.produtoId)
        }));
    if (itensPendentes.length === 0) return null;

    const nomes = [...new Set(itensPendentes.map((i) => i.produtoNome))];
    const quais = nomes.length === 1 ? `O produto "${nomes[0]}" está desativado` : `Os produtos ${nomes.map((n) => `"${n}"`).join(', ')} estão desativados`;
    return {
        error: `${quais}. Peça a quem tem a permissão de Produtos para ativá-lo antes de usar.`,
        codigo: 'PRODUTO_INATIVO',
        itensPendentes
    };
};

// Validação dos itens do de-para (mesma para gerar-conta, registrar-entrada e correção).
// Devolve null se tudo OK, ou { error, itensPendentes? } — o chamador responde 400 com
// { ok:false, ...retorno }. `itensPendentes` só aparece na trava de destino obrigatório.
// ASSÍNCRONA desde 09/2026 (Etapa 1): `criarProduto.categoria` é conferida contra o
// cadastro de CategoriaEstoque antes de abrir a transação — todos os 3 chamadores usam
// `await`.
//
// `exigirDestino` (conferência de nota que NÃO é NFS-e): CADA item da nota precisa de um
// destino — vínculo (PROD:/PCP:), produto novo, ou motivo "não é estoque". Item em branco
// era descartado em silêncio (não somava estoque nem gerava custo/CompraItem); a partir de
// 08/2026 a conferência trava. NFS-e continua isenta (serviço não vira estoque).
//
// `travarInativos`: recusa vínculo NOVO a produto desativado (ver checarProdutosInativosNovos).
//
// `criarItemPcp` (nome antigo do botão "+ Criar item PCP") foi DESATIVADO em 09/2026: a
// conferência criava um insumo do PCP solto, sem produto por trás (112 casos em produção,
// ver docs/entrada-notas/plano-etapa1.md) — quem manda um corpo assim recebe 400 com a
// orientação de usar `criarProduto`.
const validarItensBody = async (itensBody, itensNota, { nota = null, exigirDestino = false, travarInativos = false } = {}) => {
    for (const it of itensBody) {
        if (!it?.itemId || !itensNota.has(it.itemId)) {
            return { error: 'Item informado não pertence a esta nota.' };
        }
        if (it.criarItemPcp) {
            return { error: 'Criar item PCP direto da conferência não é mais permitido — crie um produto (categoria Matéria-Prima ou Embalagem vira insumo do PCP automaticamente).' };
        }
        if (it.criarProduto) {
            const erroProduto = await validarCriarProduto(it.criarProduto, itensNota.get(it.itemId));
            if (erroProduto) return { error: erroProduto };
        }
        const semEstoque = lerSemEstoque(it);
        if (semEstoque) {
            if (!MOTIVOS_SEM_ESTOQUE.includes(semEstoque.motivo)) {
                return { error: `Motivo inválido para "não é estoque" (use ${MOTIVOS_SEM_ESTOQUE.join(', ')}).` };
            }
            if (semEstoque.motivo === 'OUTRO' && !semEstoque.obs) {
                const itemNota = itensNota.get(it.itemId);
                return { error: `Explique por que o item "${itemNota?.descricao || it.itemId}" não entra no estoque (motivo "Outro" exige a observação).` };
            }
        }
    }

    if (exigirDestino && nota && nota.tipo !== 'NFSE') {
        const porItemId = new Map(itensBody.map((it) => [it.itemId, it]));
        const itensPendentes = [];
        for (const itemNota of itensNota.values()) {
            if (temDestinoExplicito(porItemId.get(itemNota.id))) continue;
            itensPendentes.push({
                id: itemNota.id,
                descricao: itemNota.descricao,
                codigoFornecedor: itemNota.codigoFornecedor
            });
        }
        if (itensPendentes.length > 0) {
            return { error: 'Há itens sem destino definido.', itensPendentes };
        }
    }

    // Produto DESATIVADO: vínculo novo recusado (gerar-conta, registrar-entrada, correção).
    if (travarInativos && nota && nota.tipo !== 'NFSE') {
        const erroInativo = await checarProdutosInativosNovos(itensBody, itensNota, nota);
        if (erroInativo) return erroInativo;
    }
    return null;
};

/**
 * Núcleo compartilhado da conferência de itens (gerar-conta E registrar-entrada):
 * decodifica o vínculo (PROD:/PCP:), cria o Produto novo quando pedido (Etapa 1,
 * 09/2026 — `criarProduto`, no lugar do antigo `criarItemPcp`), grava a categoria
 * efetiva no item da nota (só no gerar-conta) e memoriza o de-para por fornecedor+cProd
 * (FornecedorProdutoVinculo). Roda DENTRO da transação (tx) — produto + espelho PCP
 * (quando a categoria é Matéria-Prima/Embalagem) + entrada de estoque são tudo-ou-nada.
 *
 * Também grava/limpa a marcação "não é estoque" (motivo + observação + quem marcou e
 * quando) no NotaEntradaItem: item marcado NÃO entra em `vinculados` (não soma estoque,
 * como antes), mas agora a decisão fica registrada e auditável em vez de sumir em branco.
 * Item que passa a ter vínculo tem a marcação LIMPA (o usuário pode mudar de ideia numa
 * reconferência/correção).
 *
 * @returns {{ vinculados: Array, produtosCriados: Array }}
 *   vinculados: itens prontos para a entrada de estoque — [{ itemNota, produtoId, itemPcpId, fator }]
 *   produtosCriados: [{ id, nome, codigo, categoria, itemPcpId }] — para o toast da tela.
 */
const processarItensConferencia = async (tx, nota, itensBody, itensNota, { catPadrao = null, catPadraoCaId = null, gravarCategoria = true, usuarioId = null } = {}) => {
    const vinculados = [];
    const produtosCriados = [];
    for (const it of itensBody) {
        const itemNota = itensNota.get(it.itemId);

        // Decodifica o vínculo unificado (PROD:/PCP:) ou cria um Produto novo.
        let { produtoId, itemPcpId } = decodeVinculo(it.vinculo);
        if (!produtoId && !itemPcpId && it.criarProduto) {
            const { produto, criado } = await criarProdutoDoItem(tx, nota, itemNota, it.criarProduto, usuarioId);
            produtoId = produto.id;
            produtosCriados.push(criado);
        }
        const temProduto = !!(produtoId || itemPcpId);
        const fator = Number(it.fatorConversao) > 0 ? round4(it.fatorConversao) : 1;
        if (temProduto && nota.tipo !== 'NFSE') {
            vinculados.push({ itemNota, produtoId: produtoId || null, itemPcpId: itemPcpId || null, fator });
        }

        const catItem = gravarCategoria ? (it.categoria?.trim() || catPadrao) : null;
        const catItemCaId = gravarCategoria ? (it.categoriaCaId || catPadraoCaId) : null;

        const dataItem = {};

        // Persiste categoria efetiva no item da nota (fluxo gerar-conta)
        if (gravarCategoria) {
            dataItem.categoria = catItem;
            dataItem.categoriaCaId = catItemCaId;
            dataItem.categoriaDespesaId = await categoriaDespesaService.idPorNome(catItem, tx);
        }

        // "Não é estoque": grava motivo/observação + carimbo de quem marcou.
        // Com vínculo, LIMPA a marcação antiga (reconferência/correção).
        const semEstoque = temProduto ? null : lerSemEstoque(it);
        if (semEstoque) {
            const obs = semEstoque.obs;
            const mudou = itemNota.semEstoqueMotivo !== semEstoque.motivo
                || (itemNota.semEstoqueObs || null) !== obs
                || itemNota.semEstoqueMarcadoEm == null;
            dataItem.semEstoqueMotivo = semEstoque.motivo;
            dataItem.semEstoqueObs = obs;
            if (mudou) {
                dataItem.semEstoqueMarcadoPorId = usuarioId || null;
                dataItem.semEstoqueMarcadoEm = new Date();
            }
        } else if (temProduto && (itemNota.semEstoqueMotivo != null || itemNota.semEstoqueMarcadoEm != null)) {
            dataItem.semEstoqueMotivo = null;
            dataItem.semEstoqueObs = null;
            dataItem.semEstoqueMarcadoPorId = null;
            dataItem.semEstoqueMarcadoEm = null;
        }

        if (Object.keys(dataItem).length > 0) {
            await tx.notaEntradaItem.update({ where: { id: itemNota.id }, data: dataItem });
        }

        // Memória por fornecedor+cProd: grava se houver produto OU categoria
        const temCategoria = !!(catItem || catItemCaId);
        if (!nota.fornecedorCnpj || (!temProduto && !temCategoria)) continue;

        // update parcial: preserva campos existentes (não apaga memória de produto ao salvar só categoria)
        const updateData = {
            ean: itemNota.ean,
            descricaoFornecedor: itemNota.descricao,
            unidadeFornecedor: itemNota.unidade
        };
        // Ao (re)vincular, define explicitamente o campo não usado como null — nunca deixa os dois setados.
        if (temProduto) {
            updateData.produtoId = produtoId || null;
            updateData.itemPcpId = itemPcpId || null;
            updateData.fatorConversao = fator;
        }
        if (temCategoria) { updateData.categoria = catItem; updateData.categoriaCaId = catItemCaId; }

        await tx.fornecedorProdutoVinculo.upsert({
            where: {
                fornecedorCnpj_codigoFornecedor: {
                    fornecedorCnpj: nota.fornecedorCnpj,
                    codigoFornecedor: itemNota.codigoFornecedor
                }
            },
            update: updateData,
            create: {
                fornecedorCnpj: nota.fornecedorCnpj,
                codigoFornecedor: itemNota.codigoFornecedor,
                ean: itemNota.ean,
                descricaoFornecedor: itemNota.descricao,
                unidadeFornecedor: itemNota.unidade,
                produtoId: produtoId || null,
                itemPcpId: itemPcpId || null,
                fatorConversao: temProduto ? fator : 1,
                categoria: temCategoria ? catItem : null,
                categoriaCaId: temCategoria ? catItemCaId : null
            }
        });
    }
    return { vinculados, produtosCriados };
};

// ── Trava de "custo fora da curva" (20/10/2026) ──
// Avalia (só leitura) os itens da conferência ANTES de gravar: custo unitário > 3x ou < 1/3 da
// referência do produto, e unidade de embalagem (CX, FD...) com fator 1. Quantidade, valor e
// unidade do fornecedor vêm SEMPRE do banco (NotaEntradaItem), nunca do corpo. Mesmo cálculo
// de fator de processarItensConferencia. Fica nas ROTAS, fora de qualquer $transaction.
//   checarCusto=false (entrada sem pagamento não mexe em custo) → só embalagem.
//   antesAplicado (correção) → só os itens que MUDARAM em relação ao que está somado hoje.
const avaliarItensDaNota = async (nota, itensBody, { checarCusto = true, antesAplicado = null } = {}) => {
    if (nota.tipo === 'NFSE') return [];
    const itensNota = new Map(nota.itens.map((i) => [i.id, i]));
    const antesPorItem = antesAplicado ? new Map(antesAplicado.filter((l) => l.notaEntradaItemId).map((l) => [l.notaEntradaItemId, l])) : null;
    const lote = [];
    for (const it of itensBody) {
        const itemNota = itensNota.get(it?.itemId);
        if (!itemNota) continue;
        const { produtoId, itemPcpId } = decodeVinculo(it.vinculo);
        const fator = Number(it.fatorConversao) > 0 ? round4(it.fatorConversao) : 1;
        const criado = !produtoId && !itemPcpId && it.criarProduto?.unidade ? String(it.criarProduto.unidade).trim() : null;
        if (!produtoId && !itemPcpId && !criado) continue; // sem destino / "não é estoque"
        if (antesPorItem) {
            const antes = antesPorItem.get(itemNota.id);
            const qtdNova = Math.round(Number(itemNota.quantidade) * fator * 1000) / 1000;
            const igual = antes && !criado
                && antes.vinculo === (produtoId ? `PROD:${produtoId}` : `PCP:${itemPcpId}`)
                && Math.abs(Number(antes.quantidade) - qtdNova) <= 0.0005;
            if (igual) continue;
        }
        lote.push({
            chave: itemNota.id,
            descricao: itemNota.descricao,
            produtoId, itemPcpId,
            alvoUnidadeNovo: criado,
            quantidade: Number(itemNota.quantidade),
            valorTotal: Number(itemNota.valorTotal),
            unidadeFornecedor: itemNota.unidade,
            fator,
            checarCusto: checarCusto && !criado,
            checarEmbalagem: true
        });
    }
    return custoForaDaCurva.avaliarLote(lote, { excluirNotaId: nota.id });
};

// Porta de entrada comum das 3 rotas de gravação. Devolve true se JÁ respondeu 409.
// Falha da avaliação (banco lento etc.) NUNCA bloqueia a gravação — só registra no log.
const bloquearSeCustoSuspeito = async (req, res, nota, itensBody, opts, contexto) => {
    try {
        const alertas = await avaliarItensDaNota(nota, itensBody, opts);
        if (alertas.length === 0) return false;
        if (req.body?.confirmarCustoForaDaCurva === true) {
            custoForaDaCurva.logConfirmacao(alertas, req.user.id, `${contexto} nota=${nota.id}`);
            return false;
        }
        res.status(409).json(custoForaDaCurva.respostaBloqueio(alertas));
        return true;
    } catch (err) {
        console.error('[CustoForaDaCurva] Falha ao avaliar a nota (gravação segue):', err.message);
        return false;
    }
};

// ── POST /:id/avaliar-custo — prévia (só leitura) da trava de custo fora da curva ──
// Body: { itens (mesmo formato do gerar-conta), modo: 'GERAR_CONTA'|'ENTRADA_SEM_PAGAMENTO'|'CORRECAO' }
router.post('/:id/avaliar-custo', verificarAuth, checkAcesso, async (req, res) => {
    try {
        const modo = String(req.body?.modo || 'GERAR_CONTA').toUpperCase();
        if (!['GERAR_CONTA', 'ENTRADA_SEM_PAGAMENTO', 'CORRECAO'].includes(modo)) {
            return res.status(400).json({ error: 'Modo inválido.' });
        }
        const nota = await prisma.notaEntrada.findUnique({ where: { id: req.params.id }, include: { itens: true } });
        if (!nota) return res.status(404).json({ error: 'Nota não encontrada.' });
        const itensBody = Array.isArray(req.body?.itens) ? req.body.itens : [];
        const itensNota = new Map(nota.itens.map((i) => [i.id, i]));
        const erroItens = await validarItensBody(itensBody, itensNota, { nota });
        if (erroItens) return res.status(400).json({ ok: false, ...erroItens });

        let opts = { checarCusto: modo === 'GERAR_CONTA' };
        if (modo === 'CORRECAO') {
            const antesAplicado = await notaEstoqueService.entradaAplicada(prisma, nota.id);
            const comCusto = nota.status === 'CONFERIDA' || antesAplicado.some((l) => l.custoUnitario != null);
            opts = { checarCusto: comCusto, antesAplicado };
        }
        const alertas = await avaliarItensDaNota(nota, itensBody, opts);
        res.json({ ok: true, temAlerta: alertas.length > 0, alertas });
    } catch (error) {
        console.error('Erro ao avaliar o custo da nota:', error);
        res.status(500).json({ error: 'Erro ao avaliar o custo da nota.' });
    }
});

// ── POST /:id/criar-produto — cria o Produto NA HORA a partir de um item da nota (11/2026) ──
// Body: { itemId?, nome, categoria, categoriaProdutoId?, controlaEstoque? (true|false|null),
//         unidade, ean?, ncm? }   (o `fator` de conversão NÃO vem aqui — fica na tela)
// O produto fica no cadastro mesmo que a nota nunca seja salva (decisão do dono). Vincular o
// item da nota ao produto é feito DEPOIS, pela conferência/correção normal (`PROD:<id>`).
//   201 { ok, jaExistia:false, produto, opcao, opcaoPcp|null, itemPcpId|null }
//   200 { ... jaExistia:true }   → já existe produto desse nome criado POR ESTA nota (idempotente:
//                                   duplo clique / reenvio devolvem o mesmo produto, nunca outro)
//   409 { error, codigo:'PRODUTO_DUPLICADO', existente:<opcao> } → nome já usado por produto de OUTRA origem
//   400 validação / categoria inexistente / item de outra nota / NFS-e · 403 · 404
// `opcao`/`opcaoPcp` saem no MESMO formato de GET /itens-pcp (o front insere na lista direto).
class ProdutoDuplicadoNota extends Error {
    constructor(existente) { super('PRODUTO_DUPLICADO'); this.existente = existente; }
}
router.post('/:id/criar-produto', verificarAuth, checkAcesso, checkCriarProdutoNota, async (req, res) => {
    try {
        const corpo = req.body || {};
        const cp = {
            nome: typeof corpo.nome === 'string' ? corpo.nome.trim() : '',
            categoria: typeof corpo.categoria === 'string' ? corpo.categoria.trim() : '',
            unidade: typeof corpo.unidade === 'string' ? corpo.unidade.trim() : '',
            categoriaProdutoId: typeof corpo.categoriaProdutoId === 'string' && corpo.categoriaProdutoId ? corpo.categoriaProdutoId : null,
            controlaEstoque: corpo.controlaEstoque === true || corpo.controlaEstoque === false ? corpo.controlaEstoque : null,
            ean: typeof corpo.ean === 'string' ? corpo.ean : null,
            ncm: typeof corpo.ncm === 'string' || typeof corpo.ncm === 'number' ? String(corpo.ncm) : null
        };

        // Leituras FORA da transação.
        const nota = await prisma.notaEntrada.findUnique({ where: { id: req.params.id }, select: { id: true, tipo: true } });
        if (!nota) return res.status(404).json({ error: 'Nota não encontrada.' });
        if (nota.tipo === 'NFSE') {
            return res.status(400).json({ error: 'Nota de serviço (NFS-e) não gera produto de estoque.' });
        }
        let itemNota = null;
        if (corpo.itemId != null && corpo.itemId !== '') {
            itemNota = typeof corpo.itemId === 'string'
                ? await prisma.notaEntradaItem.findFirst({ where: { id: corpo.itemId, notaEntradaId: nota.id } })
                : null;
            if (!itemNota) return res.status(400).json({ error: 'Item informado não pertence a esta nota.' });
        }
        const erroValidacao = await validarCriarProduto(cp, itemNota);
        if (erroValidacao) return res.status(400).json({ error: erroValidacao });

        let resultado;
        try {
            resultado = await prisma.$transaction(async (tx) => {
                // Trava por NOME: duas requisições simultâneas com o mesmo nome (duplo clique)
                // se enfileiram aqui; a 2ª já enxerga o produto da 1ª e cai na idempotência.
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'criar-produto:' + cp.nome.toLowerCase()}::text))`;

                const existente = await tx.produto.findFirst({
                    where: { nome: { equals: cp.nome, mode: 'insensitive' } },
                    select: { id: true, codigo: true, nome: true, unidade: true, categoria: true, controlaEstoque: true, notaOrigemId: true, ativo: true }
                });
                if (existente) {
                    const controla = await estoqueService.produtoControlaEstoque(existente, tx);
                    const opcao = montarOpcaoProduto(existente, controla);
                    if (existente.notaOrigemId !== nota.id) {
                        throw new ProdutoDuplicadoNota({ ...opcao, ativo: existente.ativo !== false });
                    }
                    const espelho = tipoPcpDaCategoria(existente.categoria)
                        ? await tx.itemPcp.findFirst({ where: { produtoId: existente.id }, select: { id: true, codigo: true, nome: true, unidade: true, tipo: true } })
                        : null;
                    return { jaExistia: true, produto: existente, itemPcp: espelho, controla };
                }

                const { produto, itemPcp } = await criarProdutoDoItem(tx, nota, itemNota, cp, req.user.id);
                const controla = await estoqueService.produtoControlaEstoque(produto, tx);
                return { jaExistia: false, produto, itemPcp, controla };
            }, { timeout: 20000, maxWait: 10000 });
        } catch (e) {
            if (e instanceof ProdutoDuplicadoNota) {
                return res.status(409).json({
                    error: `Já existe um produto chamado "${e.existente.nome}" no cadastro.`,
                    codigo: 'PRODUTO_DUPLICADO',
                    existente: e.existente
                });
            }
            throw e;
        }

        const { produto, itemPcp, jaExistia, controla } = resultado;

        // Auditoria FORA da transação: log lento ou com defeito nunca desfaz o produto já criado.
        if (!jaExistia) {
            try {
                let usuarioNome = req.user.nome || null;
                if (!usuarioNome) {
                    const v = await prisma.vendedor.findUnique({ where: { id: req.user.id }, select: { nome: true } });
                    usuarioNome = v?.nome || null;
                }
                usuarioNome = usuarioNome || '(sem nome)';
                await prisma.auditLog.create({
                    data: {
                        acao: 'CRIAR_PRODUTO_NOTA',
                        entidade: 'Produto',
                        entidadeId: produto.id,
                        detalhes: `Produto "${produto.nome}" (categoria ${produto.categoria}) criado a partir da nota ${nota.id}${itemNota ? ` / item "${itemNota.descricao}"` : ''} por ${usuarioNome}.`,
                        usuarioId: req.user.id,
                        usuarioNome
                    }
                });
            } catch (logErr) {
                console.error('[NotasEntrada] falha no log de criar-produto (produto JÁ criado):', logErr.message);
            }
        }

        res.status(jaExistia ? 200 : 201).json({
            ok: true,
            jaExistia,
            produto: {
                id: produto.id,
                codigo: produto.codigo,
                nome: produto.nome,
                categoria: produto.categoria,
                unidade: produto.unidade,
                controlaEstoque: controla
            },
            opcao: montarOpcaoProduto(produto, controla),
            opcaoPcp: itemPcp ? montarOpcaoItemPcp(itemPcp) : null,
            itemPcpId: itemPcp?.id || null
        });
    } catch (error) {
        if (error?.status && error.status >= 400 && error.status < 500) {
            return res.status(error.status).json({ error: error.message });
        }
        console.error('Erro ao criar produto a partir da nota:', error);
        res.status(500).json({ error: 'Erro ao criar o produto.' });
    }
});

// ── POST /:id/gerar-conta — cria a Conta a Pagar a partir da nota ──
router.post('/:id/gerar-conta', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const { categoriaPadrao, categoriaPadraoCaId, enviarCA, observacoes, parcelas, itens,
                metodoPagamento, contaFinanceiraCaId, pago, dataPagamento } = req.body;
        // Forma/banco/"já paguei" seguem capturados localmente (saldos); o ENVIO ao CA só ocorre
        // se o app não estiver em modo somente-leitura.
        const enviarCAefetivo = enviarCA && !CA_SOMENTE_LEITURA;

        const nota = await prisma.notaEntrada.findUnique({
            where: { id: req.params.id },
            include: { itens: true, fornecedor: true }
        });
        if (!nota) return res.status(404).json({ error: 'Nota não encontrada.' });
        if (nota.contaPagarId) return res.status(400).json({ error: 'Esta nota já tem uma conta a pagar gerada.' });
        // Nota registrada como entrada SEM pagamento: gerar despesa contradiria o registro.
        if (nota.status === 'ENTRADA_REGISTRADA') {
            return res.status(400).json({ error: `Esta nota foi registrada como entrada sem pagamento (motivo: ${LABEL_MOTIVO_ENTRADA[nota.motivoEntrada] || nota.motivoEntrada || 'não informado'}). Desfaça o registro antes de gerar uma conta a pagar.` });
        }
        // Nota já anexada a parcela(s) existente(s): gerar despesa nova duplicaria a dívida.
        const jaVinculada = await prisma.notaEntradaParcela.count({ where: { notaEntradaId: nota.id } });
        if (jaVinculada > 0) {
            return res.status(400).json({ error: 'Esta nota já está vinculada a parcela(s) existente(s). Desvincule antes de gerar uma despesa nova.' });
        }
        if (nota.status !== 'NOVA') {
            return res.status(400).json({ error: `Só é possível gerar conta de nota com status NOVA (status atual: ${nota.status}).` });
        }

        // ── Parcelas ──
        if (!Array.isArray(parcelas) || parcelas.length === 0) {
            return res.status(400).json({ error: 'Informe ao menos uma parcela.' });
        }
        for (const p of parcelas) {
            const valor = Number(p?.valor);
            if (!Number.isFinite(valor) || valor <= 0) return res.status(400).json({ error: 'Toda parcela precisa de um valor maior que zero.' });
            if (!p?.dataVencimento || isNaN(new Date(p.dataVencimento).getTime())) return res.status(400).json({ error: 'Toda parcela precisa de uma data de vencimento válida.' });
        }
        const somaParcelas = round2(parcelas.reduce((s, p) => s + Number(p.valor), 0));
        if (nota.valorTotal != null && Math.abs(somaParcelas - Number(nota.valorTotal)) > 0.01) {
            return res.status(400).json({
                error: `A soma das parcelas (R$ ${somaParcelas.toFixed(2)}) precisa ser igual ao total da nota (R$ ${Number(nota.valorTotal).toFixed(2)}).`
            });
        }

        // ── Fornecedor (garantia extra — normalmente já veio da captura) ──
        let fornecedor = nota.fornecedor;
        if (!fornecedor && nota.fornecedorCnpj) {
            fornecedor = await prisma.fornecedor.findFirst({ where: { cnpjCpf: nota.fornecedorCnpj } });
            if (!fornecedor) {
                fornecedor = await prisma.fornecedor.create({
                    data: {
                        cnpjCpf: nota.fornecedorCnpj,
                        razaoSocial: nota.fornecedorNome || `Fornecedor ${nota.fornecedorCnpj}`,
                        origem: nota.tipo === 'NFSE' ? 'NFSE' : 'NFE',
                        statusEnvioCA: 'NAO_ENVIAR'
                    }
                });
            }
        }
        if (enviarCA && !fornecedor) {
            return res.status(400).json({ error: 'A nota precisa ter o fornecedor identificado.' });
        }

        // ── Condição de pagamento (forma + banco) — OBRIGATÓRIA ao enviar ao Conta Azul.
        // Vai no payload da despesa (metodo_pagamento + conta_financeira de cada parcela).
        // Se "pago" = true ("já paguei"), também registra a baixa e marca para quitar no CA.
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

        // ── Validação dos itens do de-para ──
        const itensBody = Array.isArray(itens) ? itens : [];
        const itensNota = new Map(nota.itens.map((i) => [i.id, i]));
        // Trava: em nota que não é NFS-e, todo item precisa de destino (vínculo ou "não é estoque").
        const erroItens = await validarItensBody(itensBody, itensNota, { nota, exigirDestino: true, travarInativos: true });
        if (erroItens) return res.status(400).json({ ok: false, ...erroItens });
        // Trava de custo fora da curva (409 sem a confirmação explícita) — antes de qualquer gravação.
        if (await bloquearSeCustoSuspeito(req, res, nota, itensBody, { checarCusto: true }, 'gerar-conta')) return;

        const catPadrao = categoriaPadrao?.trim() || null;
        const catPadraoCaId = categoriaPadraoCaId || null;
        const porItemId = new Map(itensBody.map((it) => [it.itemId, it]));

        // ── Categoria efetiva de cada item (própria ou padrão) para o rateio ──
        const itensParaRateio = nota.itens.map((itemNota) => {
            const body = porItemId.get(itemNota.id);
            return {
                categoria: body?.categoria?.trim() || catPadrao,
                categoriaCaId: body?.categoriaCaId || catPadraoCaId,
                vProd: Number(itemNota.valorTotal) || 0
            };
        });

        // vNF = total da nota (fallback para soma das parcelas quando a nota não tem valor)
        const vNF = nota.valorTotal != null ? Number(nota.valorTotal) : somaParcelas;
        const rateio = calcularRateio(vNF, itensParaRateio, { categoria: catPadrao, categoriaCaId: catPadraoCaId });

        // ── Ao enviar ao CA, todo grupo precisa de categoriaCaId ──
        if (enviarCA) {
            const gruposSemCa = rateio.filter((g) => !g.categoriaCaId);
            if (gruposSemCa.length > 0) {
                const nomes = gruposSemCa.map((g) => g.categoria || '(sem categoria)').join(', ');
                return res.status(400).json({
                    error: `Defina a categoria dos itens: ${nomes}`
                });
            }
        }

        // ── Categoria/ID resultantes da conta (único grupo → aquele; senão "Vários") ──
        const categoriaConta = rateio.length === 1 ? (rateio[0].categoria || null) : 'Vários';
        const categoriaContaCaId = rateio.length === 1 ? (rateio[0].categoriaCaId || null) : null;

        let contaCriada;
        let estoqueResultado = { itens: [], avisos: [] }; // entradas de estoque aplicadas NA transação
        let produtosCriados = [];
        await prisma.$transaction(async (tx) => {
            // 1) Cria produtos pedidos (+ espelho PCP quando MP/Embalagem), resolve o
            // de-para e memoriza produto+categoria
            const resultadoItens = await processarItensConferencia(tx, nota, itensBody, itensNota, {
                catPadrao,
                catPadraoCaId,
                gravarCategoria: true,
                usuarioId: req.user.id
            });
            const vinculados = resultadoItens.vinculados;
            produtosCriados = resultadoItens.produtosCriados;

            // 2) Cria a conta a pagar + parcelas + rateio
            const catIds = await categoriaDespesaService.garantirIds(rateio.map((g) => g.categoria), tx);
            contaCriada = await tx.contaPagar.create({
                data: {
                    fornecedorId: fornecedor?.id || null,
                    descricao: `${nota.tipo === 'NFSE' ? 'NFS-e' : 'NF-e'} ${nota.numero || 's/nº'} — ${fornecedor?.razaoSocial || nota.fornecedorNome}`,
                    categoria: categoriaConta,
                    categoriaCaId: categoriaContaCaId,
                    categoriaDespesaId: rateio.length === 1 ? (catIds.get(rateio[0].categoria) || null) : null,
                    numeroNota: nota.numero,
                    chaveNfe: nota.chave,
                    origem: nota.tipo === 'NFSE' ? 'NFSE' : 'NFE',
                    competencia: nota.emissao || new Date(),
                    dataEmissao: nota.emissao || new Date(),
                    observacoes: observacoes?.trim() || null,
                    valorTotal: somaParcelas,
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
                    },
                    rateios: {
                        create: rateio.map((g) => ({
                            categoria: g.categoria || null,
                            categoriaCaId: g.categoriaCaId || null,
                            categoriaDespesaId: catIds.get(g.categoria) || null,
                            valor: round2(g.valor)
                        }))
                    }
                }
            });

            // 3) Fornecedor sem vínculo no CA entra na fila de envio (o worker cria lá primeiro)
            if (enviarCAefetivo && fornecedor && !fornecedor.contaAzulId && ['NAO_ENVIAR', 'ERRO'].includes(fornecedor.statusEnvioCA)) {
                await tx.fornecedor.update({
                    where: { id: fornecedor.id },
                    data: { statusEnvioCA: 'ENVIAR', erroEnvioCA: null }
                });
            }

            // 3.5) "Já paguei": registra o pagamento (baixa) local em cada parcela e marca para
            // empurrar a baixa ao CA (o worker faz isso depois de mapear a parcela no CA).
            if (pagto) {
                const parcelasCriadas = await tx.parcelaPagar.findMany({
                    where: { contaPagarId: contaCriada.id },
                    orderBy: { numeroParcela: 'asc' }
                });
                const labelMetodo = contasPagarCaSyncService.METODOS_PAGAMENTO_BAIXA
                    .find((m) => m.value === pagto.metodoPagamento)?.label || pagto.metodoPagamento;
                for (const p of parcelasCriadas) {
                    await tx.pagamentoParcelaPagar.create({
                        data: {
                            parcelaPagarId: p.id,
                            valorPago: round2(p.valor),
                            dataPagamento: pagto.dataPagamento,
                            formaPagamento: pagto.metodoPagamento,       // enum do CA (empurrado como metodo_pagamento)
                            contaFinanceiraCaId: pagto.contaFinanceiraCaId,
                            statusEnvioCA: enviarCAefetivo ? 'ENVIAR' : 'NAO_ENVIAR', // worker empurra a baixa ao CA (só se envio ligado)
                            origem: 'MANUAL',
                            observacao: `Pago na entrada da nota (${labelMetodo}).`,
                            registradoPorId: req.user.id
                        }
                    });
                    await contasPagarCaSyncService.recalcularParcelaEConta(tx, p.id);
                }
            }

            // 4) Nota conferida e vinculada à conta
            await tx.notaEntrada.update({
                where: { id: nota.id },
                data: { status: 'CONFERIDA', contaPagarId: contaCriada.id, fornecedorId: fornecedor?.id || nota.fornecedorId, dataEntrada: new Date() }
            });

            // 5) TODA nota conferida SOMA no estoque (decisão do dono, 07/2026):
            // itens vinculados entram na MESMA transação, com custo por média ponderada
            // (idempotente pelo ledger NotaEntradaEstoqueMov). Item sem vínculo não soma.
            if (vinculados.length > 0) {
                estoqueResultado = await notaEstoqueService.aplicarEstoqueNota(
                    tx,
                    nota,
                    notaEstoqueService.montarItensResolvidos(vinculados),
                    { comCusto: true, criadoPorId: req.user.id, contaPagarId: contaCriada.id }
                );
            }
        }, { timeout: 20000, maxWait: 10000 });

        // 6) Salva o XML na pasta do mês na Contabilidade (Drive) — best-effort, não bloqueia a entrada.
        googleDriveService.salvarXmlNota(nota, xmlAbsPath(nota))
            .catch((err) => console.error('[NotasEntrada] Drive (gerar-conta):', err?.message || err));

        const resposta = {
            message: pagto
                ? (enviarCAefetivo
                    ? 'Conta a pagar criada como PAGA!'
                    : 'Conta a pagar criada e já quitada!')
                : (enviarCAefetivo
                    ? 'Conta a pagar criada!'
                    : 'Conta a pagar criada!'),
            contaPagarId: contaCriada.id,
            notaStatus: 'CONFERIDA',
            // O que entrou no estoque nesta conferência (para a tela mostrar).
            estoque: estoqueResultado.itens,
            estoqueAvisos: estoqueResultado.avisos,
            // Produtos criados pelo botão "Criar produto novo" nesta conferência (Etapa 1, 09/2026).
            produtosCriados
        };

        // 7) Confirmação da operação na SEFAZ ("recebi a mercadoria") — FORA da transação,
        // com a conta já criada. Falhar aqui não desfaz nada: só vira aviso na tela.
        const manifestacaoAviso = await confirmarOperacaoAuto(nota, req.user.id);
        if (manifestacaoAviso) resposta.manifestacaoAviso = manifestacaoAviso;

        res.status(201).json(resposta);
    } catch (error) {
        if (error.status) return res.status(error.status).json({ error: error.message });
        console.error('Erro ao gerar conta a pagar da nota:', error);
        res.status(500).json({ error: 'Erro ao gerar a conta a pagar da nota.' });
    }
});

// =============================================================
// REGISTRAR ENTRADA (SEM PAGAMENTO)
// Terceiro caminho da nota: ela ENTROU no CNPJ (bonificação, amostra grátis,
// simples remessa/troca, comodato, outro) mas NÃO representa uma dívida —
// não cria conta a pagar, não mexe em estoque. Só marca a nota como tratada.
// =============================================================

// ── POST /:id/registrar-entrada — body { motivo, observacao?, itens? } ──
// `itens` (opcional, mesmo formato do gerar-conta: [{ itemId, vinculo, fatorConversao,
// criarItemPcp }]): itens vinculados SOMAM no estoque na mesma transação — sem custo
// (mercadoria sem pagamento entra a custo zero, o custo do produto não muda) — e a
// memória do de-para (fornecedor+cProd) é gravada igual ao gerar-conta.
router.post('/:id/registrar-entrada', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const motivo = String(req.body?.motivo || '').toUpperCase().trim();
        if (!MOTIVOS_ENTRADA.includes(motivo)) {
            return res.status(400).json({ error: 'Motivo inválido. Use BONIFICACAO, AMOSTRA, REMESSA_TROCA, COMODATO ou OUTRO.' });
        }

        const nota = await prisma.notaEntrada.findUnique({
            where: { id: req.params.id },
            include: { itens: true }
        });
        if (!nota) return res.status(404).json({ error: 'Nota não encontrada.' });
        if (nota.status === 'ENTRADA_REGISTRADA') {
            return res.status(400).json({ error: 'Esta nota já está registrada como entrada sem pagamento.' });
        }
        if (nota.status === 'CONFERIDA') {
            return res.status(400).json({ error: 'Esta nota já virou conta a pagar. Cancele a conferência antes de registrá-la como entrada sem pagamento.' });
        }
        if (nota.status === 'VINCULADA') {
            return res.status(400).json({ error: 'Esta nota está vinculada a parcela(s) existente(s). Desvincule antes de registrá-la como entrada sem pagamento.' });
        }
        if (nota.status === 'IGNORADA') {
            return res.status(400).json({ error: 'Esta nota está ignorada. Reative-a antes de registrá-la como entrada sem pagamento.' });
        }
        if (nota.status !== 'NOVA') {
            return res.status(400).json({ error: `Só é possível registrar entrada de nota com status NOVA (status atual: ${nota.status}).` });
        }

        const itensBody = Array.isArray(req.body?.itens) ? req.body.itens : [];
        const itensNota = new Map(nota.itens.map((i) => [i.id, i]));
        // Trava: em nota que não é NFS-e, todo item precisa de destino (vínculo ou "não é estoque").
        const erroItens = await validarItensBody(itensBody, itensNota, { nota, exigirDestino: true, travarInativos: true });
        if (erroItens) return res.status(400).json({ ok: false, ...erroItens });
        // Entrada sem pagamento não mexe em custo: a trava aqui só olha embalagem com fator 1.
        if (await bloquearSeCustoSuspeito(req, res, nota, itensBody, { checarCusto: false }, 'registrar-entrada')) return;

        let estoqueResultado = { itens: [], avisos: [] };
        let produtosCriados = [];
        await prisma.$transaction(async (tx) => {
            // Mesma memória de vínculo do gerar-conta (sem categoria — aqui não há despesa)
            let vinculados = [];
            if (itensBody.length > 0) {
                const resultadoItens = await processarItensConferencia(tx, nota, itensBody, itensNota, { gravarCategoria: false, usuarioId: req.user.id });
                vinculados = resultadoItens.vinculados;
                produtosCriados = resultadoItens.produtosCriados;
            }

            await tx.notaEntrada.update({
                where: { id: nota.id },
                data: {
                    status: 'ENTRADA_REGISTRADA',
                    motivoEntrada: motivo,
                    observacaoEntrada: req.body?.observacao?.trim() || null,
                    entradaRegistradaEm: new Date(),
                    entradaRegistradaPorId: req.user.id,
                    dataEntrada: new Date()
                }
            });

            // Entrada sem pagamento SOMA a quantidade no estoque, mas NÃO mexe no custo.
            if (vinculados.length > 0) {
                estoqueResultado = await notaEstoqueService.aplicarEstoqueNota(
                    tx,
                    nota,
                    notaEstoqueService.montarItensResolvidos(vinculados),
                    { comCusto: false, criadoPorId: req.user.id }
                );
            }
        }, { timeout: 20000, maxWait: 10000 });

        // XML vai para a pasta do mês na Contabilidade (Drive) — mesmo destino do
        // "gerar conta" (a nota entrou de verdade no CNPJ). Best-effort, nunca bloqueia.
        if (nota.xmlPath) {
            googleDriveService.salvarXmlNota(nota, xmlAbsPath(nota))
                .catch((err) => console.error('[NotasEntrada] Drive (registrar-entrada):', err?.message || err));
        }

        const resposta = {
            ok: true,
            message: `Entrada registrada como ${LABEL_MOTIVO_ENTRADA[motivo]} — sem gerar conta a pagar.`,
            status: 'ENTRADA_REGISTRADA',
            motivo,
            // O que entrou no estoque (sem custo) — para a tela mostrar.
            estoque: estoqueResultado.itens,
            estoqueAvisos: estoqueResultado.avisos,
            produtosCriados
        };

        // Confirmação da operação na SEFAZ — a mercadoria entrou de verdade no CNPJ.
        // FORA da transação; falha vira aviso, nunca desfaz o registro.
        const manifestacaoAviso = await confirmarOperacaoAuto(nota, req.user.id);
        if (manifestacaoAviso) resposta.manifestacaoAviso = manifestacaoAviso;

        res.json(resposta);
    } catch (error) {
        if (error.status) return res.status(error.status).json({ error: error.message });
        console.error('Erro ao registrar entrada sem pagamento:', error);
        res.status(500).json({ error: 'Erro ao registrar a entrada sem pagamento.' });
    }
});

// ── POST /:id/desfazer-entrada — volta a nota registrada para a conferência ──
router.post('/:id/desfazer-entrada', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const nota = await prisma.notaEntrada.findUnique({ where: { id: req.params.id } });
        if (!nota) return res.status(404).json({ error: 'Nota não encontrada.' });
        if (nota.status !== 'ENTRADA_REGISTRADA') {
            return res.status(400).json({ error: 'Só uma nota registrada como entrada sem pagamento pode ter o registro desfeito.' });
        }

        const novoStatus = nota.xmlPath ? 'NOVA' : 'AGUARDANDO_XML';
        let estorno = { estornadas: 0, avisos: [] };
        await prisma.$transaction(async (tx) => {
            await tx.notaEntrada.update({
                where: { id: nota.id },
                data: {
                    status: novoStatus,
                    motivoEntrada: null,
                    observacaoEntrada: null,
                    entradaRegistradaEm: null,
                    entradaRegistradaPorId: null,
                    dataEntrada: null
                }
            });
            // Se a entrada tinha somado estoque, sai de volta na mesma transação.
            estorno = await notaEstoqueService.estornarEstoqueNota(tx, nota.id, { criadoPorId: req.user.id });
        }, { timeout: 20000, maxWait: 10000 });

        res.json({
            ok: true,
            message: 'Registro de entrada desfeito. A nota voltou para conferência.',
            status: novoStatus,
            estoque: { estornadas: estorno.estornadas, avisos: estorno.avisos }
        });
    } catch (error) {
        console.error('Erro ao desfazer registro de entrada:', error);
        res.status(500).json({ error: 'Erro ao desfazer o registro de entrada.' });
    }
});

// ── POST /:id/ignorar ──
router.post('/:id/ignorar', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const nota = await prisma.notaEntrada.findUnique({ where: { id: req.params.id } });
        if (!nota) return res.status(404).json({ error: 'Nota não encontrada.' });
        if (!['NOVA', 'AGUARDANDO_XML'].includes(nota.status)) {
            return res.status(400).json({ error: `Nota com status ${nota.status} não pode ser ignorada.` });
        }
        await prisma.notaEntrada.update({ where: { id: nota.id }, data: { status: 'IGNORADA' } });
        // XML da ignorada vai para a subpasta "Ignoradas" do mês (Drive) — best-effort.
        if (nota.xmlPath) {
            googleDriveService.salvarXmlNota(nota, xmlAbsPath(nota), { ignorada: true })
                .catch((err) => console.error('[NotasEntrada] Drive (ignorar):', err?.message || err));
        }
        res.json({ message: 'Nota ignorada.', status: 'IGNORADA' });
    } catch (error) {
        console.error('Erro ao ignorar nota:', error);
        res.status(500).json({ error: 'Erro ao ignorar a nota.' });
    }
});

// ── POST /:id/reativar ──
router.post('/:id/reativar', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const nota = await prisma.notaEntrada.findUnique({ where: { id: req.params.id } });
        if (!nota) return res.status(404).json({ error: 'Nota não encontrada.' });
        if (nota.status !== 'IGNORADA') {
            return res.status(400).json({ error: 'Só notas ignoradas podem ser reativadas.' });
        }
        const novoStatus = nota.xmlPath ? 'NOVA' : 'AGUARDANDO_XML';
        await prisma.notaEntrada.update({ where: { id: nota.id }, data: { status: novoStatus } });
        res.json({ message: 'Nota reativada.', status: novoStatus });
    } catch (error) {
        console.error('Erro ao reativar nota:', error);
        res.status(500).json({ error: 'Erro ao reativar a nota.' });
    }
});

// =============================================================
// MANIFESTAÇÃO DO DESTINATÁRIO (SEFAZ) — 08/2026
//
// Três atos, todos IRREVERSÍVEIS (a SEFAZ não aceita o mesmo evento duas vezes
// para a mesma chave):
//   CONFIRMACAO     (210200) "recebi a mercadoria"          → não muda o status da nota
//   DESCONHECIMENTO (210220) "essa nota não é minha"        → status RECUSADA
//   NAO_REALIZADA   (210240) "a mercadoria não chegou"      → status RECUSADA
//
// Regra que sustenta tudo: se a SEFAZ NÃO aceitar, a nota fica EXATAMENTE como estava
// (é o service quem garante isso — ver sefazDfeService.manifestar).
// Recusar uma nota já lançada é BLOQUEADO (não desfazemos conta a pagar/estoque por
// tabela): o usuário desfaz o lançamento primeiro, depois recusa.
// =============================================================

// A permissão depende do ATO: confirmar é operação normal da nota; RECUSAR na Receita
// tem permissão própria. Tipo inválido responde 400 aqui (antes de qualquer 403).
const checkManifestar = (req, res, next) => {
    const tipo = String(req.body?.tipo || '').toUpperCase().trim();
    if (!MANIFESTACAO_TIPOS.includes(tipo)) {
        return res.status(400).json({ error: 'Tipo de manifestação inválido.' });
    }
    return MANIFESTACAO_RECUSAS.includes(tipo) ? checkRecusar(req, res, next) : checkEscrita(req, res, next);
};

// Mensagem de bloqueio da RECUSA por status — a nota já foi lançada e precisa ser
// desfeita antes (nunca desfazemos nada automaticamente aqui).
const BLOQUEIO_RECUSA_POR_STATUS = {
    CONFERIDA: "Esta nota já gerou uma conta a pagar. Use 'Cancelar entrada e refazer' antes de recusar a nota na SEFAZ.",
    VINCULADA: 'Esta nota está anexada a parcela(s) já lançada(s). Desvincule antes de recusar a nota na SEFAZ.',
    ENTRADA_REGISTRADA: "Esta nota está registrada como entrada sem pagamento. Use 'Desfazer registro' antes de recusar a nota na SEFAZ.",
    IGNORADA: 'Esta nota está ignorada. Reative-a antes de recusar a nota na SEFAZ.'
};

// Status em que a CONFIRMAÇÃO da operação é permitida (a mercadoria chegou de verdade).
const STATUS_CONFIRMACAO_OK = ['NOVA', 'CONFERIDA', 'VINCULADA', 'ENTRADA_REGISTRADA'];
// Status em que a RECUSA é permitida (nada foi lançado ainda).
const STATUS_RECUSA_OK = ['NOVA', 'AGUARDANDO_XML'];

// ── POST /:id/manifestar — body { tipo, justificativa? } ──
router.post('/:id/manifestar', verificarAuth, checkManifestar, async (req, res) => {
    const tipo = String(req.body?.tipo || '').toUpperCase().trim();
    const ehRecusa = MANIFESTACAO_RECUSAS.includes(tipo);
    let travou = false;
    try {
        // Justificativa: obrigatória nas duas recusas, ignorada na confirmação.
        // Validada JÁ NORMALIZADA (sem acento/controle) — é o texto que vai ao XML.
        let justificativa = null;
        if (ehRecusa) {
            justificativa = sefazDfeService.normalizarJustificativa(req.body?.justificativa);
            if (justificativa.length < 15) {
                return res.status(400).json({ error: 'A justificativa precisa ter de 15 a 255 caracteres.' });
            }
        }

        const nota = await prisma.notaEntrada.findUnique({
            where: { id: req.params.id },
            select: {
                id: true, tipo: true, chave: true, numero: true, status: true,
                manifestacaoTipo: true, manifestacaoEm: true
            }
        });
        if (!nota) return res.status(404).json({ error: 'Nota não encontrada.' });

        // Nota que a SEFAZ não conhece / não aceita evento de destinatário:
        // NFS-e (outro ambiente), nota lançada na mão (chave MANUAL-) e nota já cancelada.
        if (nota.tipo !== 'NFE'
            || nota.status === 'CANCELADA_EMITENTE'
            || String(nota.chave || '').startsWith('MANUAL-')) {
            return res.status(400).json({ error: 'Esta nota não aceita manifestação do destinatário.' });
        }

        // Já manifestada → é IRREVERSÍVEL, não há segundo envio.
        if (nota.manifestacaoTipo) {
            return res.status(409).json({
                error: `Esta nota já foi manifestada como ${LABEL_MANIFESTACAO[nota.manifestacaoTipo] || nota.manifestacaoTipo} em ${dataBr(nota.manifestacaoEm)}.`
            });
        }

        // Trava por status.
        if (ehRecusa) {
            if (!STATUS_RECUSA_OK.includes(nota.status)) {
                return res.status(400).json({
                    error: BLOQUEIO_RECUSA_POR_STATUS[nota.status]
                        || `Nota com status ${nota.status} não pode ser recusada na SEFAZ.`
                });
            }
        } else if (!STATUS_CONFIRMACAO_OK.includes(nota.status)) {
            const motivo = nota.status === 'AGUARDANDO_XML'
                ? 'O XML completo desta nota ainda não chegou da SEFAZ. Aguarde a próxima consulta para confirmar a operação.'
                : (nota.status === 'IGNORADA'
                    ? 'Esta nota está ignorada. Reative-a antes de confirmar a operação na SEFAZ.'
                    : `Nota com status ${nota.status} não aceita a confirmação da operação.`);
            return res.status(400).json({ error: motivo });
        }

        // ── Trava anti-clique-duplo, ANTES de falar com a SEFAZ ──
        travou = await travarManifestacao(nota.id);
        if (!travou) {
            return res.status(409).json({ error: 'Já existe um envio desta manifestação em andamento.' });
        }

        const r = await sefazDfeService.manifestar({
            notaId: nota.id,
            tipo,
            justificativa,
            usuarioId: req.user.id
        });

        if (r.ok && r.aceito) {
            const rotuloAto = LABEL_MANIFESTACAO[r.marca] || r.rotulo || 'Manifestação';
            return res.json({
                ok: true,
                aceito: true,
                tipo,
                // A confirmação NÃO muda o status da nota; as recusas mandam para RECUSADA.
                status: r.status || nota.status,
                manifestacaoTipo: r.marca,
                manifestacaoEm: r.manifestacaoEm,
                protocolo: r.protocolo || null,
                cStat: r.cStat || null,
                message: ehRecusa
                    ? `${rotuloAto} registrada na SEFAZ. A nota foi recusada e não pode mais ser lançada.`
                    : `${rotuloAto} registrada na SEFAZ.`
            });
        }

        // A partir daqui a nota está INTACTA — o service não escreve nada quando não é aceito.
        if (r.codigo === 'REJEITADA') {
            return res.status(422).json({
                ok: false,
                aceito: false,
                cStat: r.cStat || null,
                xMotivo: r.xMotivo || null,
                error: `A SEFAZ não aceitou a manifestação: ${r.xMotivo || 'motivo não informado'} (cStat ${r.cStat || '—'}). A nota continua como estava.`
            });
        }
        if (r.codigo === 'SEM_CERTIFICADO') {
            return res.status(412).json({ ok: false, aceito: false, error: 'Nenhum certificado digital válido instalado.' });
        }
        if (r.codigo === 'REDE') {
            console.error('[NotasEntrada] manifestar — falha de rede/SOAP:', r.motivo);
            return res.status(502).json({ ok: false, aceito: false, error: 'Não foi possível falar com a SEFAZ agora. Tente de novo em alguns minutos — a nota continua como estava.' });
        }
        if (r.codigo === 'JUSTIFICATIVA') {
            return res.status(400).json({ ok: false, aceito: false, error: 'A justificativa precisa ter de 15 a 255 caracteres.' });
        }
        if (r.codigo === 'TIPO_INVALIDO') {
            return res.status(400).json({ ok: false, aceito: false, error: 'Tipo de manifestação inválido.' });
        }
        if (r.codigo === 'NOTA_NAO_ENCONTRADA') {
            return res.status(404).json({ ok: false, aceito: false, error: 'Nota não encontrada.' });
        }
        // GRAVACAO e qualquer imprevisto: a mensagem do service já explica o estado real.
        return res.status(500).json({
            ok: false,
            aceito: !!r.aceito,
            error: r.motivo || 'Erro ao registrar a manifestação da nota.'
        });
    } catch (error) {
        console.error('Erro ao manifestar nota:', error);
        return res.status(500).json({ error: 'Erro ao registrar a manifestação da nota.' });
    } finally {
        // Libera a trava SEMPRE (inclusive nos caminhos de erro).
        if (travou) await liberarManifestacao(req.params.id);
    }
});

// ── POST /:id/cancelar-conferencia — desfaz a entrada gerada e reabre a nota ──
// Usado quando a conferência saiu errada (produto/categoria/parcela errados).
// Cancela a Conta a Pagar gerada e devolve a nota para NOVA (dá para conferir de novo).
router.post('/:id/cancelar-conferencia', verificarAuth, checkEscrita, async (req, res) => {
    try {
        const nota = await prisma.notaEntrada.findUnique({
            where: { id: req.params.id },
            include: {
                contaPagar: {
                    include: { parcelas: { include: { pagamentos: { where: { estornado: false } } } } }
                }
            }
        });
        if (!nota) return res.status(404).json({ error: 'Nota não encontrada.' });
        if (nota.status !== 'CONFERIDA' || !nota.contaPagarId) {
            return res.status(400).json({ error: 'Só uma entrada já gerada pode ser cancelada.' });
        }
        const conta = nota.contaPagar;
        const temPagamento = (conta?.parcelas || []).some((p) => (p.pagamentos || []).length > 0);
        if (temPagamento) {
            return res.status(400).json({ error: 'A conta a pagar já tem baixa/pagamento registrado. Estorne a baixa em Contas a Pagar antes de cancelar a entrada.' });
        }
        // A despesa pode já ter chegado na Conta Azul. Inclui ERRO: o CA pode ter criado
        // o evento (HTTP 200 + protocolo) mesmo quando o app registrou erro no envio.
        const chegouCA = !!conta?.idEventoCA
            || ['AGUARDANDO_PROTOCOLO', 'ENVIANDO', 'ENVIADO', 'ERRO'].includes(conta?.statusEnvioCA);

        let estornoLedger = { estornadas: 0, avisos: [] };
        await prisma.$transaction(async (tx) => {
            if (conta) {
                await tx.parcelaPagar.updateMany({ where: { contaPagarId: conta.id }, data: { status: 'CANCELADO' } });
                await tx.contaPagar.update({
                    where: { id: conta.id },
                    data: { status: 'CANCELADO', statusEnvioCA: 'NAO_ENVIAR' }
                });
            }
            await tx.notaEntrada.update({
                where: { id: nota.id },
                data: { status: nota.xmlPath ? 'NOVA' : 'AGUARDANDO_XML', contaPagarId: null, dataEntrada: null }
            });
            // Estorna as entradas do LEDGER na mesma transação (quantidade sai de volta;
            // custo é restaurado para o valor anterior quando ninguém mexeu no meio).
            estornoLedger = await notaEstoqueService.estornarEstoqueNota(tx, nota.id, { criadoPorId: req.user.id });
        }, { timeout: 20000, maxWait: 10000 });

        // O custo dos alvos tocados é SEMPRE refeito pela regra nova (compras VÁLIDAS mais
        // recentes que cobrem o estoque) — o estorno não devolve mais o "custo anterior"
        // inline (nem no ledger, nem no caminho legado). Sem compra válida → custo intocado
        // + aviso. Best-effort: falha não trava o cancelamento.
        let estorno = { estornadas: 0, avisos: [], infos: [] };
        try {
            const compraEstoqueService = require('../services/compraEstoqueService');
            const fechamento = await compraEstoqueService.fecharCustoDosAlvos({
                produtoIds: estornoLedger.alvos?.produtoIds || [],
                itemPcpIds: estornoLedger.alvos?.itemPcpIds || []
            });
            // Rede de segurança: qualquer linha antiga que não tenha saído acima.
            estorno = await compraEstoqueService.estornarEntradasNota(nota.id, req.user.id);
            estorno.avisos = [...(fechamento.avisos || []), ...(estorno.avisos || [])];
            estorno.infos = [...(fechamento.infos || []), ...(estorno.infos || [])];
        } catch (e) {
            console.error('[NotasEntrada] Falha ao estornar entradas de estoque:', e.message);
            estorno.avisos.push('Falha ao estornar o estoque — confira e ajuste manualmente.');
        }
        estorno = {
            estornadas: estorno.estornadas + estornoLedger.estornadas,
            avisos: [...estornoLedger.avisos, ...estorno.avisos],
            // Informativo (ex.: "custo devolvido ao valor de antes desta compra"): sai
            // separado dos avisos, que são os que pedem ação do usuário.
            infos: [...(estorno.infos || [])]
        };

        res.json({
            ok: true,
            message: 'Entrada cancelada. A nota voltou para conferência.',
            avisoCA: chegouCA,
            estoque: { estornadas: estorno.estornadas, avisos: estorno.avisos, infos: estorno.infos }
        });
    } catch (error) {
        console.error('Erro ao cancelar conferência da nota:', error);
        res.status(500).json({ error: 'Erro ao cancelar a entrada.' });
    }
});

// =============================================================
// CORRIGIR A ENTRADA DE ESTOQUE (sem mexer no financeiro) — 08/2026
//
// O problema que isto resolve: uma conferência com o PRODUTO ou a CONVERSÃO errados
// bagunça o custo (custo = valor do item ÷ quantidade convertida). Até aqui, a única
// saída era "Cancelar entrada e refazer" — que exige estornar as baixas, cancelar a
// despesa e refazer o pagamento, com risco de duplicar a despesa no Conta Azul.
//
// A mesma rota também LANÇA a entrada que nunca aconteceu: conferência feita sem
// nenhum item vinculado a produto/insumo vira só despesa e não soma estoque — antes
// não havia como consertar isso depois, a não ser cancelando a entrada e refazendo.
//
// Esta rota corrige (ou lança) SÓ o lado do estoque/custo:
//   • estorna o ledger da nota e reaplica com os vínculos/fatores novos;
//   • recalcula o custo pelo histórico de compras válidas (compras posteriores entram
//     na conta — só "restaurar o custo anterior" não bastaria);
//   • NÃO encosta em ContaPagar, parcelas, pagamentos nem no envio ao Conta Azul.
//
// O VALOR é intocável: quantidade e custo saem sempre de `notaEntradaItem`
// (quantidade × fator, valorTotal ÷ quantidade convertida). O corpo da requisição
// só informa PARA ONDE vai e em QUE conversão — nunca quanto vale.
// =============================================================

// ── POST /:id/corrigir-entrada-estoque — body { itens: [{ itemId, vinculo, fatorConversao, criarProduto? }] } ──
router.post('/:id/corrigir-entrada-estoque', verificarAuth, checkAcesso, checkCorrigirEstoque, async (req, res) => {
    try {
        const nota = await prisma.notaEntrada.findUnique({
            where: { id: req.params.id },
            include: { itens: true }
        });
        if (!nota) return res.status(404).json({ error: 'Nota não encontrada.' });
        if (!['CONFERIDA', 'ENTRADA_REGISTRADA'].includes(nota.status)) {
            return res.status(400).json({ error: `Só dá para corrigir a entrada de uma nota já lançada (status atual: ${nota.status}).` });
        }
        if (nota.tipo === 'NFSE') {
            return res.status(400).json({ error: 'Nota de serviço (NFS-e) não movimenta estoque — não há entrada para corrigir.' });
        }

        // O que está somado hoje: define o que estornar e se a entrada tem custo.
        // Vale também para nota conferida antes do ledger (entrada só no histórico de
        // compras) — nesse caso a correção já grava o ledger novo.
        //
        // Lista VAZIA é um caso legítimo: nota conferida sem nenhum item vinculado a
        // produto/insumo (a conferência foi só financeira) — nunca entrou nada no estoque.
        // Aqui a mesma rota LANÇA a entrada que faltou; não há o que estornar antes.
        const antesAplicado = await notaEstoqueService.entradaAplicada(prisma, nota.id);
        // Entrada com pagamento (nota que virou despesa) mexe no custo; entrada sem
        // pagamento (bonificação/amostra) entrou a custo zero e continua assim.
        const comCusto = nota.status === 'CONFERIDA' || antesAplicado.some((l) => l.custoUnitario != null);

        const itensBody = Array.isArray(req.body?.itens) ? req.body.itens : [];
        const itensNota = new Map(nota.itens.map((i) => [i.id, i]));
        // Aqui NÃO se exige destino de todo item: esta rota é o conserto de nota já lançada
        // (inclusive nota antiga, conferida antes da trava) e tem guarda própria logo abaixo —
        // travar aqui deixaria a nota velha sem caminho de correção. A marcação "não é estoque"
        // que vier no corpo continua sendo validada e gravada.
        const erroItens = await validarItensBody(itensBody, itensNota, { nota, travarInativos: true });
        if (erroItens) return res.status(400).json({ ok: false, ...erroItens });
        // Nada aplicado hoje E nada vinculado agora = pedido vazio (não é "corrigir para zero").
        const vaiVincular = itensBody.some((i) => i.vinculo || i.criarProduto);
        if (antesAplicado.length === 0 && !vaiVincular) {
            return res.status(400).json({ error: 'Esta nota não tem entrada de estoque — vincule pelo menos um item a um produto ou insumo para lançar a entrada.' });
        }
        // Só os itens que MUDARAM em relação ao que está somado hoje entram na avaliação.
        if (await bloquearSeCustoSuspeito(req, res, nota, itensBody, { checarCusto: comCusto, antesAplicado }, 'corrigir-entrada-estoque')) return;

        let resultado = { antes: [], depois: [], avisos: [], alvos: { produtoIds: [], itemPcpIds: [] } };
        let produtosCriados = [];
        await prisma.$transaction(async (tx) => {
            // Mesmo núcleo da conferência: resolve PROD:/PCP:, cria produto novo se pedido e
            // atualiza a memória do de-para por fornecedor+cProd (a próxima nota já vem certa).
            // Categoria NÃO é tocada — mexer nela mudaria o rateio da despesa/DRE.
            const resultadoItens = await processarItensConferencia(tx, nota, itensBody, itensNota, { gravarCategoria: false, usuarioId: req.user.id });
            const vinculados = resultadoItens.vinculados;
            produtosCriados = resultadoItens.produtosCriados;

            resultado = await notaEstoqueService.corrigirEstoqueNota(
                tx,
                nota,
                notaEstoqueService.montarItensResolvidos(vinculados),
                { comCusto, criadoPorId: req.user.id, contaPagarId: nota.contaPagarId || null }
            );
        }, { timeout: 20000, maxWait: 10000 });

        // Custo refeito pelo histórico de compras VÁLIDAS de cada alvo tocado — fora da
        // transação (é ajuste secundário e lê muitas linhas; falhar aqui não desfaz a
        // correção do estoque, que já está efetivada).
        const custos = [];
        if (comCusto) {
            const compraEstoqueService = require('../services/compraEstoqueService');
            for (const produtoId of resultado.alvos.produtoIds) {
                try {
                    const novo = await compraEstoqueService.recalcularCustoPelasCompras({ produtoId });
                    if (novo != null) custos.push({ produtoId, custo: novo });
                } catch (err) {
                    console.error(`[NotasEntrada] Falha ao recalcular custo do produto ${produtoId}:`, err.message);
                    resultado.avisos.push('Não consegui recalcular o custo de um dos produtos — confira o Custo Manual dele.');
                }
            }
            for (const itemPcpId of resultado.alvos.itemPcpIds) {
                try {
                    const novo = await compraEstoqueService.recalcularCustoPelasCompras({ itemPcpId });
                    if (novo != null) custos.push({ itemPcpId, custo: novo });
                } catch (err) {
                    console.error(`[NotasEntrada] Falha ao recalcular custo do insumo ${itemPcpId}:`, err.message);
                    resultado.avisos.push('Não consegui recalcular o custo de um dos insumos — confira o custo unitário no PCP.');
                }
            }
        }

        res.json({
            ok: true,
            message: antesAplicado.length === 0
                ? 'Entrada lançada. Estoque e custo atualizados — a despesa e os pagamentos não foram alterados.'
                : 'Entrada corrigida. Estoque e custo ajustados — a despesa e os pagamentos não foram alterados.',
            antes: resultado.antes,
            depois: resultado.depois,
            custos,
            avisos: resultado.avisos,
            produtosCriados
        });
    } catch (error) {
        if (error.status) return res.status(error.status).json({ error: error.message });
        console.error('Erro ao corrigir a entrada de estoque da nota:', error);
        res.status(500).json({ error: 'Erro ao corrigir a entrada de estoque da nota.' });
    }
});

// Exposto para testes offline (função pura, sem efeitos)
router._calcularRateio = calcularRateio;
router._calcularSaldoDisponivel = calcularSaldoDisponivel;
router._tipoDiferencaDaAcao = tipoDiferencaDaAcao;

module.exports = router;
