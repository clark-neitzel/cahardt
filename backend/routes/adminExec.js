/**
 * ROTA ADMIN-EXEC
 * Endpoints internos protegidos por ADMIN_SECRET (variável de ambiente).
 * Usados para operações de diagnóstico e manutenção em produção.
 *
 * Header obrigatório: x-admin-secret: <ADMIN_SECRET>
 */
const express = require('express');
const router = express.Router();
const prisma = require('../config/database');
const { montarInfoComplementar, numeroPedidoDoInfCpl } = require('../utils/infoComplementarNfe');
const clienteInsightService = require('../services/clienteInsightService');
const orientacaoService = require('../services/orientacaoService');
const estoqueService = require('../services/estoqueService');
// Papel do responsável pela cobrança — ponto ÚNICO de derivação. Os diagnósticos abaixo
// liam os campos crus e por isso mentiam (ver comentários em cada um).
const {
    ehRecebimentoProprio, ehResponsavelPelaCobranca, papelResponsavel
} = require('../services/recebimentoEntregaService');
const contaAzulService = require('../services/contaAzulService');
// Classificação de origem do ledger — ponto único (09/2026), reusado pelo retroativo
// "Pix comum/cartão SEM banco" (reverter-baixas-sem-banco) e por diag-baixas-origem.
const { classificarOrigemPagamento, ehDinheiroPagamento } = require('../services/pagamentoOrigemService');
// Peso do pacote da etiqueta — validação única (mesma do /api/pcp/etiquetas)
const { pesoPacoteDaPlanilhaKg } = require('../utils/pesoPacote');
// Comparação de segredo/token em tempo constante — padrão único (evita ataque de timing)
const { segredoConfere } = require('../utils/segredoConfere');

// Estado do backfill assíncrono da conta financeira em Contas a Receber (varre em segundo plano)
const _backfillReceber = { rodando: false, progresso: null };
const _backfillLedger = { rodando: false, progresso: null };

// Middleware: valida ADMIN_SECRET
router.use((req, res, next) => {
    const esperado = process.env.ADMIN_SECRET;
    // Fail-closed: sem segredo configurado no ambiente, ninguém entra (evita
    // comparar contra undefined e deixar a rota aberta por engano).
    if (!esperado) {
        console.error('[admin-exec] ADMIN_SECRET não configurado no ambiente — acesso bloqueado.');
        return res.status(503).json({ error: 'Servidor sem ADMIN_SECRET configurado.' });
    }
    const secret = req.headers['x-admin-secret'];
    if (!secret || !segredoConfere(String(secret), esperado)) {
        return res.status(401).json({ error: 'Não autorizado.' });
    }
    next();
});

// POST /api/admin-exec/como-fazer-seed
// Cria (idempotente, nunca sobrescreve) os 3 conteúdos de exemplo do Como Fazer como RASCUNHO.
router.post('/como-fazer-seed', async (req, res) => {
    try {
        const { seed } = require('../scripts/seedComoFazer');
        res.json({ ok: true, resultado: await seed() });
    } catch (err) {
        console.error('[admin-exec] como-fazer-seed:', err);
        res.status(500).json({ ok: false, error: err.message });
    }
});

// GET /api/admin-exec/agente-solicitacao-arquivo?id=<solicitacaoId>
// DIAGNÓSTICO SOMENTE LEITURA do anexo de uma solicitação do agente (exame/atestado): o arquivo ainda está na quarentena e confere o
// SHA-256? E o arquivo que a rota real gravou em uploads/funcionarios/<id>/ (depois de autorizada) existe? Serve para provar, em
// produção, o ciclo gravar -> publicar -> ler. Não grava nada; não devolve conteúdo, caminho absoluto nem hash completo.
router.get('/agente-solicitacao-arquivo', async (req, res) => {
    try {
        const fs = require('fs');
        const path = require('path');
        const up = require('../services/agenteUploadSolicitacaoService');
        const id = String(req.query.id || '');
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return res.status(400).json({ ok: false, error: 'Informe ?id=<uuid da solicitação>.' });
        const s = await prisma.agenteSolicitacao.findUnique({ where: { id }, select: { id: true, status: true, chave: true, arquivoGuardado: true, resultado: true, updatedAt: true } });
        if (!s) return res.status(404).json({ ok: false, error: 'Solicitação não encontrada.' });
        const a = s.arquivoGuardado && typeof s.arquivoGuardado === 'object' ? s.arquivoGuardado : null;
        const quarentena = { existe: false, tamanho: null, sha256Confere: null, descartadoEm: a && a.apagadoEm ? a.apagadoEm : null };
        if (a && a.caminho) {
            const v = await up.verificarParaExecucao(s);
            const c = up.caminhoAbsoluto(a.caminho);
            let st = null;
            try { st = c ? fs.statSync(c.abs) : null; } catch (_) { st = null; }
            quarentena.existe = !!st;
            quarentena.tamanho = st ? st.size : null;
            quarentena.sha256Confere = st ? v.ok === true : null;
        }
        // destino: o que a rota real gravou (campo `arquivo` da resposta guardada em `resultado`)
        const rel = s.resultado && typeof s.resultado === 'object' && typeof s.resultado.arquivo === 'string' ? s.resultado.arquivo : null;
        const destino = { existe: false, tamanho: null, caminhoRelativo: rel };
        if (rel && /^funcionarios\/[0-9a-f-]{36}\/[A-Za-z0-9._-]+$/i.test(rel)) {
            try { const st = fs.statSync(path.join(__dirname, '../uploads', rel)); destino.existe = st.isFile(); destino.tamanho = st.size; } catch (_) { /* não existe */ }
        }
        let arquivosNaQuarentena = 0;
        try { arquivosNaQuarentena = fs.readdirSync(up.pastaQuarentena()).length; } catch (_) { arquivosNaQuarentena = 0; }
        res.json({ ok: true, solicitacao: { id: s.id, status: s.status, chave: s.chave, temAnexo: !!a }, quarentena, destino, arquivosNaQuarentena });
    } catch (err) {
        console.error('[admin-exec] agente-solicitacao-arquivo:', err);
        res.status(500).json({ ok: false, error: err.message });
    }
});

// GET /api/admin-exec/ping
// Verifica se o servidor está respondendo e com as variáveis corretas
router.get('/ping', (req, res) => {
    res.json({
        ok: true,
        // Marcador de deploy: bumpar a cada mudança de backend que precise de confirmação
        // em produção (não há outro jeito de saber de fora qual versão está no ar).
        deployMarker: 'cnpj-ie-nota-linhas-2026-12-21',
        uptimeSegundos: Math.round(process.uptime()),
        timestamp: new Date().toISOString(),
        openaiConfigurada: !!process.env.OPENAI_API_KEY,
        jwtConfigurada: !!process.env.JWT_SECRET,          // termômetro: JWT_SECRET setado no ambiente?
        certEncKeyConfigurada: !!process.env.CERT_ENC_KEY, // idem para a chave do certificado A1
        caClientConfigurada: !!(process.env.CONTA_AZUL_CLIENT_ID && process.env.CONTA_AZUL_CLIENT_SECRET),
        asaasConfigurada: !!process.env.ASAAS_API_KEY,
        asaasWebhookTokenConfigurado: !!process.env.ASAAS_WEBHOOK_TOKEN,
        botWhatsappConfigurado: !!(process.env.BOT_WHATSAPP_URL && process.env.BOT_WHATSAPP_API_KEY),
        node: process.version,
    });
});

// GET  /api/admin-exec/local-entrega-config   -> estado atual das chaves do "local de entrega" (sem segredo)
// POST /api/admin-exec/local-entrega-config   { editor?, exibir?, operacao?, mapa? }  (booleanos)
// Liga/desliga o recurso em produção SEM tela e sem login de admin do app (só o x-admin-secret). É a MESMA gravação da rota
// autenticada (POST /api/local-entrega/config): service.gravarConfig (carimbo único de ligadoEm, zera cache, log da flag
// alterada com autor 'Admin-exec (dono)'). Mais estrita que a rota do app: exibir/operacao/mapa só entram JUNTAS (as três no
// mesmo corpo, com o mesmo valor) — ligação parcial não faz sentido e aqui é recusada. Reversível: tudo false desliga.
const CHAVES_LOCAL_ENTREGA = ['editor', 'exibir', 'operacao', 'mapa'];
const TRIO_LOCAL_ENTREGA = ['exibir', 'operacao', 'mapa'];
const respostaLocalEntrega = async (svc) => {
    const publica = await svc.lerConfig();
    const interna = await svc.lerConfigInterna();
    return { ok: true, config: publica, interna, recursoLigado: !!(interna.exibir && interna.operacao && interna.mapa) };
};
router.get('/local-entrega-config', async (req, res) => {
    try {
        res.json(await respostaLocalEntrega(require('../services/localEntregaService')));
    } catch (err) {
        console.error('[admin-exec] local-entrega-config (GET):', err);
        res.status(500).json({ ok: false, error: err.message });
    }
});
router.post('/local-entrega-config', async (req, res) => {
    try {
        const b = req.body;
        if (!b || typeof b !== 'object' || Array.isArray(b)) return res.status(400).json({ ok: false, error: 'Envie um objeto JSON com editor/exibir/operacao/mapa (true ou false).' });
        const chaves = Object.keys(b);
        if (!chaves.length) return res.status(400).json({ ok: false, error: 'Envie ao menos uma chave: editor, exibir, operacao, mapa.' });
        const estranha = chaves.find((k) => !CHAVES_LOCAL_ENTREGA.includes(k));
        if (estranha) return res.status(400).json({ ok: false, error: `Chave desconhecida: "${String(estranha).slice(0, 40)}". Use só editor, exibir, operacao, mapa.` });
        const naoBool = chaves.find((k) => typeof b[k] !== 'boolean');
        if (naoBool) return res.status(400).json({ ok: false, error: `"${naoBool}" deve ser true ou false (booleano).` });
        const noTrio = TRIO_LOCAL_ENTREGA.filter((k) => k in b);
        if (noTrio.length && (noTrio.length !== 3 || new Set(TRIO_LOCAL_ENTREGA.map((k) => b[k])).size !== 1)) {
            return res.status(400).json({ ok: false, error: 'exibir, operacao e mapa só ligam (ou desligam) juntas: envie as três, com o mesmo valor.' });
        }
        const patch = {};
        for (const k of chaves) patch[k] = b[k];
        const svc = require('../services/localEntregaService');
        await svc.gravarConfig(patch, { id: null, nome: 'Admin-exec (dono)' });
        console.log('[admin-exec] local-entrega-config gravado ' + JSON.stringify({ patch, em: new Date().toISOString() }));
        res.json(await respostaLocalEntrega(svc));
    } catch (err) {
        if (err && err.status) return res.status(err.status).json({ ok: false, error: err.message });
        console.error('[admin-exec] local-entrega-config (POST):', err);
        res.status(500).json({ ok: false, error: err.message });
    }
});

// GET  /api/admin-exec/delivery-permissoes
// POST /api/admin-exec/delivery-permissao  { login|vendedorId, podeVer, etapasPermitidas: ['PRODUCAO','SAINDO','ENTREGUE'] }
// Libera (ou revoga) a tela Delivery para um usuário sem precisar achar a aba Permissões
// (Delivery → Config → Permissões). Passa pelo deliveryService.salvarPermissao, que também
// propaga vendedor.permissoes.delivery (é o que faz o item aparecer no menu lateral).
router.get('/delivery-permissoes', async (req, res) => {
    try {
        const deliveryService = require('../services/deliveryService');
        const lista = await deliveryService.listarPermissoes();
        res.json({ etapas: deliveryService.ETAPAS, usuarios: lista.filter(u => req.query.todos === '1' || u.podeVer) });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

router.post('/delivery-permissao', async (req, res) => {
    try {
        const deliveryService = require('../services/deliveryService');
        const { login, vendedorId, podeVer = true, etapasPermitidas = [] } = req.body || {};
        if (!login && !vendedorId) return res.status(400).json({ error: 'Informe login ou vendedorId.' });
        const vendedor = await prisma.vendedor.findFirst({
            where: vendedorId ? { id: String(vendedorId) } : { login: { equals: String(login), mode: 'insensitive' } },
            select: { id: true, nome: true, login: true, ativo: true, permissoes: true }
        });
        if (!vendedor) return res.status(404).json({ error: 'Usuário não encontrado.' });
        const invalidas = (Array.isArray(etapasPermitidas) ? etapasPermitidas : []).filter(e => !deliveryService.ETAPAS.includes(e));
        if (invalidas.length) return res.status(400).json({ error: `Etapas inválidas: ${invalidas.join(', ')}. Válidas: ${deliveryService.ETAPAS.join(', ')}` });
        const salvo = await deliveryService.salvarPermissao(vendedor.id, { podeVer: !!podeVer, etapasPermitidas });
        const depois = await prisma.vendedor.findUnique({ where: { id: vendedor.id }, select: { permissoes: true } });
        res.json({
            ok: true,
            usuario: { id: vendedor.id, nome: vendedor.nome, login: vendedor.login, ativo: vendedor.ativo },
            podeVer: salvo.podeVer,
            etapasPermitidas: salvo.etapasPermitidas,
            menuDelivery: depois?.permissoes?.delivery === true
        });
    } catch (err) {
        console.error('[admin-exec] delivery-permissao:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/etiquetas-sincronizar-ean[?aplicar=1]
// Produto.ean é a fonte única do código de barras. Alinha a coluna etiquetas_produtos.codigo_barras
// ao EAN do produto vinculado. Sem ?aplicar=1 só SIMULA. `semEan` = etiquetas vinculadas a produto
// sem EAN (ficam sem código impresso até o cadastro do produto receber o EAN); ao aplicar, a coluna
// delas é zerada para ficar coerente com o GET.
router.post('/etiquetas-sincronizar-ean', async (req, res) => {
    try {
        const aplicar = req.query.aplicar === '1';
        const ets = await prisma.etiquetaProduto.findMany({
            where: { produtoId: { not: null } },
            select: { id: true, codigoProduto: true, nomeProduto: true, codigoBarras: true, ativo: true, produto: { select: { ean: true } } },
        });
        const alteradas = [];
        const semEan = [];
        for (const et of ets) {
            const ean = et.produto?.ean ? String(et.produto.ean).trim() : '';
            if (!ean) {
                semEan.push({ etiquetaId: et.id, codigoProduto: et.codigoProduto, nomeProduto: et.nomeProduto, ativo: et.ativo, codigoBarrasGravado: et.codigoBarras || null, zerada: !!(aplicar && et.codigoBarras) });
                // Coluna coerente com o GET (produto sem EAN => sem código)
                if (aplicar && et.codigoBarras) await prisma.etiquetaProduto.update({ where: { id: et.id }, data: { codigoBarras: null } });
                continue;
            }
            if ((et.codigoBarras || '') !== ean) {
                alteradas.push({ etiquetaId: et.id, codigoProduto: et.codigoProduto, nomeProduto: et.nomeProduto, antes: et.codigoBarras || null, depois: ean });
                if (aplicar) await prisma.etiquetaProduto.update({ where: { id: et.id }, data: { codigoBarras: ean } });
            }
        }
        res.json({ simulacao: !aplicar, total: alteradas.length, alteradas, semEan });
    } catch (err) {
        console.error('[AdminExec] etiquetas-sincronizar-ean:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/promocoes-encerrar-vencidas[?aplicar=1]
// Encerra (status ENCERRADA, encerradoPor 'sistema') as promoções ATIVA cuja dataFim já passou.
// Sem ?aplicar=1 só SIMULA. Idempotente.
router.post('/promocoes-encerrar-vencidas', async (req, res) => {
    try {
        res.json(await require('../services/promocaoService').encerrarVencidas({ aplicar: req.query.aplicar === '1' }));
    } catch (err) {
        console.error('[AdminExec] promocoes-encerrar-vencidas:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/qr-pix-conceder-permissao[?aplicar=1]
// Concede Pode_Cancelar_QR_Pix (cancelar QR PIX do pedido) a: login 'Atendimento', login
// 'Leticia' e o usuário de nome contendo 'Piske'. Sem ?aplicar=1 só SIMULA. Se algum dos três
// critérios achar ≠ 1 usuário, NÃO aplica e devolve as listas. Idempotente (quem já tem não muda).
// Grava o histórico de permissões (VendedorPermissoesHistorico), como o painel de permissões.
router.post('/qr-pix-conceder-permissao', async (req, res) => {
    try {
        const aplicar = req.query.aplicar === '1';
        const sel = { id: true, nome: true, login: true, ativo: true, permissoes: true };
        const criterios = [
            { criterio: "login = 'Atendimento'", where: { login: { equals: 'Atendimento', mode: 'insensitive' } } },
            { criterio: "login = 'Leticia'", where: { login: { equals: 'Leticia', mode: 'insensitive' } } },
            { criterio: "nome contém 'Piske'", where: { nome: { contains: 'Piske', mode: 'insensitive' } } },
        ];
        const achados = [];
        for (const c of criterios) {
            const lista = await prisma.vendedor.findMany({ where: c.where, select: sel });
            achados.push({ criterio: c.criterio, encontrados: lista });
        }
        const resumo = (v) => ({ id: v.id, nome: v.nome, login: v.login, ativo: v.ativo });
        const ambiguos = achados.filter(a => a.encontrados.length !== 1);
        if (ambiguos.length) {
            return res.status(409).json({
                ok: false, aplicado: false, simulacao: !aplicar,
                erro: 'Algum critério não achou exatamente 1 usuário — nada foi alterado.',
                criterios: achados.map(a => ({ criterio: a.criterio, encontrados: a.encontrados.map(resumo) }))
            });
        }
        const alvos = new Map();
        achados.forEach(a => alvos.set(a.encontrados[0].id, a.encontrados[0]));
        const resultado = [];
        for (const v of alvos.values()) {
            let perms = v.permissoes;
            if (typeof perms === 'string') { try { perms = JSON.parse(perms); } catch { perms = {}; } }
            perms = perms || {};
            const jaTem = perms.Pode_Cancelar_QR_Pix === true;
            if (aplicar && !jaTem) {
                const depois = { ...perms, Pode_Cancelar_QR_Pix: true };
                await prisma.vendedor.update({ where: { id: v.id }, data: { permissoes: depois } });
                try {
                    await prisma.vendedorPermissoesHistorico.create({
                        data: {
                            vendedorId: v.id, alteradoPorId: null, alteradoPorNome: 'admin-exec (QR PIX)',
                            permissoesAntes: perms, permissoesDepois: depois
                        }
                    });
                } catch (h) { console.error('[AdminExec] histórico de permissões (permissão já gravada):', h.message); }
            }
            resultado.push({ ...resumo(v), jaTinha: jaTem, concedida: aplicar && !jaTem });
        }
        res.json({ ok: true, simulacao: !aplicar, aplicado: aplicar, usuarios: resultado });
    } catch (err) {
        console.error('[AdminExec] qr-pix-conceder-permissao:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/diag-impressao
// Impressão direta (Etiquetas da Cozinha): agentes (SEM token/hash), impressoras e últimos trabalhos.
router.get('/diag-impressao', async (req, res) => {
    try {
        const impressaoService = require('../services/impressaoService');
        const [agentes, impressoras, fila, porStatus] = await Promise.all([
            prisma.impressaoAgente.findMany({ orderBy: { createdAt: 'asc' } }),
            prisma.impressora.findMany({ orderBy: { nome: 'asc' } }),
            prisma.impressaoTrabalho.findMany({
                orderBy: { pedidoEm: 'desc' }, take: 20,
                select: { id: true, tipo: true, status: true, tentativas: true, erro: true, pedidoEm: true, expiraEm: true, impressoEm: true, conteudoBytes: true, impressoraId: true },
            }),
            prisma.impressaoTrabalho.groupBy({ by: ['status'], _count: { _all: true } }),
        ]);
        res.json({
            ok: true,
            versaoAgenteNoServidor: impressaoService.VERSAO_SERVIDOR,
            agentes: agentes.map(impressaoService.agentePublico),
            impressoras,
            trabalhosPorStatus: Object.fromEntries(porStatus.map(g => [g.status, g._count._all])),
            ultimosTrabalhos: fila,
        });
    } catch (e) {
        console.error('[diag-impressao]', e);
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/diag-comissao-projecao?mes=YYYY-MM[&vendedorId=xxx]
// Confere EM PRODUÇÃO a apuração de comissão com a projeção por dia da semana
// e a regra do % mínimo. Não altera nada.
router.get('/diag-comissao-projecao', async (req, res) => {
    try {
        const comissaoService = require('../services/comissaoService');
        const dayjs = require('dayjs');
        const mes = /^\d{4}-\d{2}$/.test(req.query.mes || '') ? req.query.mes : dayjs().format('YYYY-MM');
        const resultados = req.query.vendedorId
            ? [await comissaoService.apurarVendedor(req.query.vendedorId, mes)]
            : await comissaoService.apurarTodos(mes);
        res.json({
            mes,
            vendedores: resultados.map(r => ({
                vendedor: r.vendedor?.nome,
                temMeta: r.temMeta,
                temConfig: r.temConfig,
                configHerdadaDe: r.config?.herdadaDe || null,
                percMinimoMeta: r.config?.percMinimoMeta,
                realizado: r.realizado != null ? Math.round(r.realizado) : null,
                percRealizado: r.percRealizado != null ? Math.round(r.percRealizado) : null,
                minimoNaoAtingido: r.calculo?.minimoNaoAtingido,
                totalComissao: r.calculo ? Math.round(r.calculo.totalComissao) : null,
                projecao: r.projecao ? {
                    metodo: r.projecao.metodo,
                    diasRestantes: r.projecao.diasRestantes,
                    valorProjetado: Math.round(r.projecao.valorProjetado),
                    comissaoProjetada: Math.round(r.projecao.comissao.total),
                    minimoNaoAtingido: r.projecao.minimoNaoAtingido,
                } : null,
            })),
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/diag-inadimplencia?clienteId=<uuid>|q=<nome>[&formas=1]
// Compara o cálculo NOVO (services/inadimplenciaService) com o ANTIGO (idsContasEmEsperaDeConferencia
// + soma de parcelas vencidas) e lista a classificação de cada pagamento apontado.
// Sem clienteId/q: resumo global (quantos clientes mudaram de status).
router.get('/diag-inadimplencia', async (req, res) => {
    try {
        const inad = require('../services/inadimplenciaService');
        const cfgInad = require('../config/inadimplenciaConfig');
        const { idsContasEmEsperaDeConferencia } = require('../services/recebimentoEntregaService');
        const cfg = await cfgInad.get({ fresh: true });
        const hojeSP = inad.hojeSPStr();
        const hoje = new Date(`${hojeSP}T00:00:00.000Z`);
        const saldo = (p) => Number(p.valor) - Number(p.valorPago || 0) - Number(p.valorDescontoTotal || 0);

        // Cálculo ANTIGO reimplementado a partir da função legada (mantida só para isto).
        const antigoDe = (contas, emEspera) => {
            const porCliente = {};
            for (const c of contas) {
                if (emEspera.has(c.id)) continue;
                for (const p of c.parcelas) {
                    if (!['PENDENTE', 'PARCIAL', 'VENCIDO'].includes(p.status) || new Date(p.dataVencimento) >= hoje) continue;
                    const s = saldo(p);
                    porCliente[c.clienteId] = porCliente[c.clienteId] || { total: 0, parcelas: 0 };
                    porCliente[c.clienteId].total += s;
                    if (s > 0.01) porCliente[c.clienteId].parcelas += 1;
                }
            }
            for (const id of Object.keys(porCliente)) if (porCliente[id].total <= 0.01) delete porCliente[id];
            return porCliente;
        };

        let { clienteId } = req.query;
        if (!clienteId && req.query.q) {
            const achados = await prisma.cliente.findMany({
                where: { OR: [{ Nome: { contains: String(req.query.q), mode: 'insensitive' } }, { NomeFantasia: { contains: String(req.query.q), mode: 'insensitive' } }] },
                select: { UUID: true, Nome: true, NomeFantasia: true }, take: 10
            });
            if (achados.length !== 1) return res.json({ aviso: 'Informe clienteId (a busca q não achou exatamente 1)', candidatos: achados });
            clienteId = achados[0].UUID;
        }

        const resultado = { config: cfg, hojeSP };

        if (clienteId) {
            const det = await inad.detalheCliente(clienteId, { fresh: true });
            const emEsperaAntigo = await idsContasEmEsperaDeConferencia({ clienteIds: [clienteId] });
            const contasAntigo = await inad.carregarContas({ clienteIds: [clienteId], soComAtrasoOuEntregue: false });
            const ant = antigoDe(contasAntigo, emEsperaAntigo)[clienteId];
            resultado.cliente = await prisma.cliente.findUnique({ where: { UUID: clienteId }, select: { UUID: true, Nome: true, NomeFantasia: true } });
            const { cfg: _c, classificadas, ...situacao } = det;
            resultado.novo = {
                ...situacao,
                contas: classificadas.map(({ conta, r }) => ({
                    contaId: conta.id, pedidoNumero: conta.pedido?.numero ?? null,
                    situacao: inad.rotuloSituacaoConta(r), destino: r.destino, motivo: r.motivo,
                    saldoAberto: r.saldoAberto, forma: r.forma, elegivel: r.elegivel, aConfirmar: r.aConfirmar,
                    parcelasVencidas: r.vencidas.map(v => ({ numero: v.numeroParcela, saldo: v.saldo, diasAtraso: v.diasAtraso })),
                    pagamentosApontados: (conta.pedido?.pagamentosReais || []).map(pg => ({
                        forma: pg.formaPagamentoNome, valor: Number(pg.valor),
                        classe: inad.classificarFormaApontada(pg.formaPagamentoNome),
                        recebimentoProprio: ehRecebimentoProprio(pg), cobrancaAsaasId: pg.cobrancaAsaasId || null, asaasRecebido: !!pg.asaasRecebido
                    })),
                    condicao: conta.pedido?.nomeCondicaoPagamento || null,
                    especial: conta.pedido?.especial || false, statusEntrega: conta.pedido?.statusEntrega || null,
                    dataEntrega: conta.pedido?.dataEntrega || null
                }))
            };
            resultado.antigo = {
                inadimplente: !!ant, totalVencido: ant ? Math.round(ant.total * 100) / 100 : 0,
                parcelasVencidas: ant ? ant.parcelas : 0, idsEmEspera: [...emEsperaAntigo]
            };
            resultado.diferenca = {
                mudouInadimplente: resultado.antigo.inadimplente !== situacao.inadimplente,
                deltaTotalVencido: Math.round((situacao.totalVencido - resultado.antigo.totalVencido) * 100) / 100
            };
        } else {
            const t0 = Date.now();
            const contas = await inad.carregarContas({});
            const emEsperaAntigo = await idsContasEmEsperaDeConferencia();
            const ant = antigoDe(contas, emEsperaAntigo);
            const porCliente = new Map();
            for (const c of contas) {
                if (!porCliente.has(c.clienteId)) porCliente.set(c.clienteId, []);
                porCliente.get(c.clienteId).push({ conta: c, r: inad.classificarConta(c, cfg, hojeSP) });
            }
            const novo = {};
            const contagemDestino = {};
            for (const [cid, lista] of porCliente) {
                novo[cid] = inad.agregar(lista, cfg);
                for (const { r } of lista) contagemDestino[r.destino + (r.motivo ? `/${r.motivo}` : '')] = (contagemDestino[r.destino + (r.motivo ? `/${r.motivo}` : '')] || 0) + 1;
            }
            const vermelhosNovo = Object.entries(novo).filter(([, s]) => s.inadimplente);
            const bloqueiam = vermelhosNovo.filter(([, s]) => s.bloqueiaVenda);
            const amarelos = Object.entries(novo).filter(([, s]) => s.aConfirmar);
            const antigosIds = Object.keys(ant);
            const novosIds = new Set(vermelhosNovo.map(([id]) => id));
            const apareceram = vermelhosNovo.filter(([id]) => !ant[id]);
            const sumiram = antigosIds.filter(id => !novosIds.has(id));
            const soma = (arr) => Math.round(arr.reduce((s, v) => s + v, 0) * 100) / 100;
            const nomes = await prisma.cliente.findMany({
                where: { UUID: { in: [...apareceram.map(([id]) => id), ...sumiram, ...amarelos.map(([id]) => id)] } },
                select: { UUID: true, Nome: true, NomeFantasia: true }
            });
            const nome = Object.fromEntries(nomes.map(n => [n.UUID, n.NomeFantasia || n.Nome]));
            resultado.resumo = {
                msCalculo: Date.now() - t0,
                contasAnalisadas: contas.length,
                contasPorDestino: contagemDestino,
                antigo: { clientesVermelhos: antigosIds.length, totalVencido: soma(Object.values(ant).map(a => a.total)) },
                novo: {
                    clientesVermelhos: vermelhosNovo.length, totalVencido: soma(vermelhosNovo.map(([, s]) => s.totalVencido)),
                    clientesBloqueiam: bloqueiam.length, totalQueBloqueia: soma(bloqueiam.map(([, s]) => s.totalVencido)),
                    clientesAConfirmar: amarelos.length, totalAConfirmar: soma(amarelos.map(([, s]) => s.aConfirmar.valor))
                },
                apareceram: apareceram.map(([id, s]) => ({ clienteId: id, nome: nome[id], totalVencido: s.totalVencido, dias: s.diasMaisAntiga, bloqueia: s.bloqueiaVenda })),
                sumiram: sumiram.map(id => ({ clienteId: id, nome: nome[id], totalAntigo: Math.round(ant[id].total * 100) / 100 })),
                aConfirmar: amarelos.map(([id, s]) => ({ clienteId: id, nome: nome[id], ...s.aConfirmar }))
            };
        }

        if (req.query.formas) {
            const grupos = await prisma.pedidoPagamentoReal.groupBy({ by: ['formaPagamentoNome'], _count: { _all: true }, _sum: { valor: true } });
            resultado.formas = grupos.map(g => ({
                nome: g.formaPagamentoNome, classe: inad.classificarFormaApontada(g.formaPagamentoNome),
                qtd: g._count._all, valor: Number(g._sum.valor || 0)
            })).sort((a, b) => b.qtd - a.qtd);
        }
        res.json(resultado);
    } catch (e) {
        console.error('[diag-inadimplencia]', e);
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/diag-conferencia-caixa
// Confere EM PRODUÇÃO que a conferência do dinheiro subiu inteira: colunas novas
// no banco (caixa_diario + vendedores.quebra_caixa), estado da chave que liga a
// regra, quem tem cada permissão e o que está na fila. Não altera nada.
router.get('/diag-conferencia-caixa', async (req, res) => {
    try {
        const cfgConferencia = require('../config/caixaConferenciaConfig');
        const conf = require('../services/caixaConferenciaService');

        // 1. Colunas novas existem mesmo no banco de produção?
        const colunas = await prisma.$queryRawUnsafe(`
            SELECT column_name FROM information_schema.columns
            WHERE (table_name = 'caixa_diario' AND column_name IN
                    ('dinheiro_conferido','dinheiro_conferido_por_id','valor_contado','contagem_dinheiro',
                     'diferenca_conferencia','quebra_aplicada','enviado_conferencia_em','fechado_por_id','reaberto_motivo'))
               OR (table_name = 'vendedores' AND column_name = 'quebra_caixa')
        `);
        const nomes = colunas.map(c => c.column_name).sort();

        // 2. Chave que liga a exigência
        const cfg = await cfgConferencia.get();

        // 3. Quem pode conferir / autorizar / fechar
        const equipe = await prisma.vendedor.findMany({
            where: { ativo: true },
            select: { id: true, nome: true, permissoes: true, quebraCaixa: true, telefone: true },
        });
        const papel = (filtro) => equipe.filter(v => filtro(conf.permsDe(v)))
            .map(v => ({ nome: v.nome, quebraCaixa: Number(v.quebraCaixa || 0), temTelefone: !!v.telefone }));

        // 4a. Quais caixas estão esperando contagem (nome, dia e valor)
        const filaCaixas = await prisma.caixaDiario.findMany({
            where: { status: 'ABERTO', enviadoConferenciaEm: { not: null }, dinheiroConferido: false },
            include: { vendedor: { select: { nome: true } } },
            orderBy: { dataReferencia: 'desc' },
            take: 20,
        });
        const fila = [];
        for (const c of filaCaixas) {
            let valor = null;
            try { valor = (await conf.calcularValorAPrestar(c.vendedorId, c.dataReferencia, cfg)).valorAPrestar; } catch { /* informativo */ }
            fila.push({
                vendedor: c.vendedor?.nome, data: c.dataReferencia, valorAPrestar: valor,
                entrouPor: c.enviadoConferenciaOrigem === 'IMPRESSAO' ? 'folha impressa'
                    : c.enviadoConferenciaOrigem === 'VIRADA_DIA' ? 'virada do dia' : 'manual',
            });
        }

        // 4. Situação atual dos caixas
        const [aguardando, conferidos, fechados] = await Promise.all([
            prisma.caixaDiario.count({ where: { status: 'ABERTO', enviadoConferenciaEm: { not: null }, dinheiroConferido: false } }),
            prisma.caixaDiario.count({ where: { dinheiroConferido: true } }),
            prisma.caixaDiario.count({ where: { status: 'FECHADO', fechadoPorId: { not: null } } }),
        ]);

        res.json({
            ok: nomes.length === 10,
            colunasNoBanco: nomes,
            colunasEsperadas: 10,
            regra: {
                exigeConferenciaParaFechar: cfg.ativo,
                valendoDesde: cfg.desde,
                instaladoEm: cfg.instaladoEm,
                caixaSoDiasUteis: cfg.soDiasUteis,
                whatsappAtrasoDias: cfg.whatsappAtrasoDias,
                tarefaNaDiferenca: cfg.tarefaDiferenca,
            },
            quemConfere: papel(p => !p.admin && p.Pode_Conferir_Dinheiro_Caixa),
            quemAutorizaDiferenca: papel(p => !p.admin && p.Pode_Autorizar_Diferenca_Caixa),
            quemFecha: papel(p => !p.admin && (p.Pode_Fechar_Caixa || p.Pode_Editar_Caixa)),
            admins: equipe.filter(v => conf.permsDe(v).admin).map(v => v.nome),
            caixas: { aguardandoConferencia: aguardando, jaConferidos: conferidos, fechadosComAutor: fechados },
            filaDeConferencia: fila,
            aviso: cfg.ativo
                ? 'Regra LIGADA: nenhum caixa fecha sem o dinheiro conferido.'
                : 'Regra DESLIGADA: a tela de conferência já funciona, mas o fechamento ainda não está travado.',
        });
    } catch (error) {
        console.error('[diag-conferencia-caixa]', error);
        res.status(500).json({ error: error.message });
    }
});

// GET /api/admin-exec/diag-entrega-amostra
// Sonda de deploy + conferência da entrega de amostra (09/2026): as colunas novas
// de `amostras` existem no banco de produção, e o que já foi gravado por elas.
// Devolve 404 antes do deploy desta entrega e 200 depois. Só leitura.
router.get('/diag-entrega-amostra', async (req, res) => {
    try {
        const colunas = await prisma.$queryRawUnsafe(`
            SELECT column_name FROM information_schema.columns
            WHERE table_name = 'amostras'
              AND column_name IN ('gps_entrega','observacao_entrega','entregue_em')
        `);
        const nomes = colunas.map(c => c.column_name).sort();

        const [entregues, comGps, comObs, comCarimbo] = await Promise.all([
            prisma.amostra.count({ where: { status: 'ENTREGUE' } }),
            prisma.amostra.count({ where: { gpsEntrega: { not: null } } }),
            prisma.amostra.count({ where: { observacaoEntrega: { not: null } } }),
            prisma.amostra.count({ where: { entregueEm: { not: null } } }),
        ]);

        const ultimas = await prisma.amostra.findMany({
            where: { entregueEm: { not: null } },
            orderBy: { entregueEm: 'desc' },
            take: 5,
            select: {
                numero: true, entregueEm: true, gpsEntrega: true, observacaoEntrega: true,
                cliente: { select: { NomeFantasia: true, Nome: true, Ponto_GPS: true } },
                lead: { select: { nomeEstabelecimento: true, pontoGps: true } },
            },
        });

        res.json({
            ok: nomes.length === 3,
            colunasNoBanco: nomes,
            colunasEsperadas: ['entregue_em', 'gps_entrega', 'observacao_entrega'],
            amostras: { entregues, comGpsDaEntrega: comGps, comObservacaoDaEntrega: comObs, comCarimboDeEntrega: comCarimbo },
            ultimasEntregues: ultimas.map(a => ({
                numero: a.numero,
                destinatario: a.cliente?.NomeFantasia || a.cliente?.Nome || a.lead?.nomeEstabelecimento || null,
                tipo: a.cliente ? 'cliente' : 'lead',
                entregueEm: a.entregueEm,
                gpsDaEntrega: a.gpsEntrega,
                observacaoDaEntrega: a.observacaoEntrega,
                pontoNoCadastro: a.cliente ? (a.cliente.Ponto_GPS || null) : (a.lead?.pontoGps || null),
            })),
            aviso: nomes.length === 3
                ? 'Colunas no ar. Amostra entregue antes desta data continua sem gps/observação — é esperado.'
                : 'Colunas AINDA NÃO existem no banco: o deploy desta entrega não subiu.',
        });
    } catch (error) {
        console.error('[diag-entrega-amostra]', error);
        res.status(500).json({ error: error.message });
    }
});

// GET /api/admin-exec/diag-nf-bonificacao[?pedidoId=]
// Sonda de deploy + conferência da NF-e de BONIFICAÇÃO (09/2026). SOMENTE LEITURA:
// MONTA o JSON que iria para a Focus, mas NÃO EMITE NADA (não chama a Focus, não grava).
// Serve para a contabilidade conferir natOp/CFOP/CSOSN/infoAdic em produção antes da
// primeira nota real. Sem `pedidoId`, pega a BN# marcada "com nota" mais recente.
router.get('/diag-nf-bonificacao', async (req, res) => {
    try {
        const colunas = await prisma.$queryRawUnsafe(`
            SELECT column_name FROM information_schema.columns
            WHERE table_name = 'pedidos'
              AND column_name IN ('nf_bonificacao','nf_bonificacao_definida_em','nf_bonificacao_definida_por_id','nf_bonificacao_definida_por_nome')
        `);
        const nomes = colunas.map(c => c.column_name).sort();
        if (nomes.length !== 4) {
            return res.status(404).json({
                ok: false,
                colunasNoBanco: nomes,
                aviso: 'As colunas da bonificação com nota AINDA NÃO existem no banco: o deploy desta entrega não subiu.',
            });
        }

        const emissao = require('../services/focusNfeEmissaoService');
        const focusNfeSvc = require('../services/focusNfeService');
        const ambiente = focusNfeSvc.ambiente();

        const [comNota, semNota, pendentes] = await Promise.all([
            prisma.pedido.count({ where: { bonificacao: true, nfBonificacao: true } }),
            prisma.pedido.count({ where: { bonificacao: true, nfBonificacao: false } }),
            prisma.pedido.count({
                where: {
                    bonificacao: true, nfBonificacao: true,
                    notasFiscaisApp: {
                        none: {
                            ref: { startsWith: `nf-${ambiente === 'producao' ? 'p' : 'h'}-` },
                            status: { in: ['AUTORIZADO', 'PROCESSANDO'] },
                        },
                    },
                },
            }),
        ]);

        const pedido = await prisma.pedido.findFirst({
            where: req.query.pedidoId
                ? { id: String(req.query.pedidoId) }
                : { bonificacao: true, nfBonificacao: true },
            orderBy: { createdAt: 'desc' },
            include: { cliente: { include: { fiscal: true } }, itens: { include: { produto: true } } },
        });

        let payload = null;
        let erroMontagem = null;
        if (pedido?.bonificacao) {
            try {
                payload = await emissao.montarNotaBonificacao(pedido);
            } catch (e) {
                erroMontagem = e.message;
            }
        }

        res.json({
            ok: true,
            ambiente,
            colunasNoBanco: nomes,
            bonificacoes: { comNota, semNota, pendentesDeEmissao: pendentes },
            pedidoConferido: pedido ? {
                id: pedido.id,
                rotulo: `${pedido.bonificacao ? 'BN#' : '#'}${pedido.numero}`,
                bonificacao: pedido.bonificacao,
                nfBonificacao: pedido.nfBonificacao,
                marcadaPor: pedido.nfBonificacaoDefinidaPorNome,
                marcadaEm: pedido.nfBonificacaoDefinidaEm,
                statusEnvio: pedido.statusEnvio,
                situacaoCA: pedido.situacaoCA,
                clienteUF: pedido.cliente?.End_Estado || null,
            } : null,
            erroMontagem,
            payloadQueSeriaEnviado: payload,
            aviso: 'SOMENTE LEITURA — esta rota NÃO emite nota nenhuma. Ela só monta o JSON para conferência.',
        });
    } catch (error) {
        console.error('[diag-nf-bonificacao]', error);
        res.status(500).json({ error: error.message });
    }
});

// GET /api/admin-exec/diag-nf-devolucao-bonificacao[?numero=<nº da devolução>]
// Sonda + conferência da NF-e de DEVOLUÇÃO DE BONIFICAÇÃO (09/2026). SOMENTE LEITURA:
// MONTA o JSON que iria para a Focus (`montarNotaDevolucaoBonificacao`, função pura), mas
// NÃO EMITE, NÃO chama a Focus e NÃO grava nada (nem NotaFiscalApp, nem XML no volume —
// a fonte dos itens é o payload da própria nota de bonificação, que mora no banco).
// Serve para a contabilidade conferir natOp/CFOP 1949-2949/CSOSN/infoAdic em produção
// antes da primeira nota real. Sem `numero`, pega a devolução ATIVA mais recente de BN#
// que tem NF-e de bonificação autorizada.
router.get('/diag-nf-devolucao-bonificacao', async (req, res) => {
    try {
        const emissao = require('../services/focusNfeEmissaoService');
        const focusNfeSvc = require('../services/focusNfeService');
        const ambiente = focusNfeSvc.ambiente();
        const prefixoNf = `nf-${ambiente === 'producao' ? 'p' : 'h'}-`;
        const prefixoNfd = `nfd-${ambiente === 'producao' ? 'p' : 'h'}-`;

        // Contadores do ambiente atual
        const notasBonif = await prisma.notaFiscalApp.findMany({
            where: { tipo: 'BONIFICACAO', status: 'AUTORIZADO', ambiente, ref: { startsWith: prefixoNf } },
            select: { pedidoId: true },
        });
        const idsBnComNota = [...new Set(notasBonif.map(n => n.pedidoId))];
        const devsBnAtivas = await prisma.devolucao.findMany({
            where: { status: 'ATIVA', pedidoOriginal: { bonificacao: true } },
            select: { id: true, numero: true, pedidoOriginalId: true, dataDevolucao: true },
            orderBy: { numero: 'desc' },
        });
        const nfdVivas = devsBnAtivas.length
            ? await prisma.notaFiscalApp.findMany({
                where: { ref: { in: devsBnAtivas.map(d => `${prefixoNfd}${d.id}`) }, status: { in: ['AUTORIZADO', 'PROCESSANDO'] } },
                select: { ref: true },
            })
            : [];
        const temNfd = new Set(nfdVivas.map(n => n.ref));
        const setBnComNota = new Set(idsBnComNota);
        const devsBnComNotaSemNfd = devsBnAtivas.filter(d => setBnComNota.has(d.pedidoOriginalId) && !temNfd.has(`${prefixoNfd}${d.id}`));

        // Devolução conferida: a pedida, ou a ATIVA mais recente de BN# com nota autorizada
        const numero = req.query.numero ? parseInt(req.query.numero, 10) : null;
        if (req.query.numero && !Number.isFinite(numero)) return res.status(400).json({ error: 'numero inválido' });
        const alvoId = numero
            ? (await prisma.devolucao.findFirst({ where: { numero }, select: { id: true } }))?.id
            : devsBnAtivas.find(d => setBnComNota.has(d.pedidoOriginalId))?.id;
        const dev = alvoId ? await prisma.devolucao.findUnique({
            where: { id: alvoId },
            include: {
                itens: { include: { produto: true } },
                cliente: { include: { fiscal: true } },
                pedidoOriginal: true,
            },
        }) : null;
        if (numero && !dev) return res.status(404).json({ error: `Devolução nº ${numero} não encontrada.` });

        const contadores = {
            bonificacoesComNotaAutorizada: idsBnComNota.length,
            devolucoesDeBnAtivas: devsBnAtivas.length,
            devolucoesDeBnSemNfDevolucao: devsBnComNotaSemNfd.length,
        };
        const interruptorRefItem = { chave: 'nfe_devolucao_ref_item', ligado: await emissao.refItemLigada(), obrigatorioEm: emissao.DATA_OBRIGATORIA_REF_ITEM };
        if (!dev) {
            return res.json({
                ok: true, ambiente, emiteNota: false, somenteLeitura: true, contadores, interruptorRefItem,
                devolucaoConferida: null,
                aviso: 'Nenhuma devolução ATIVA de bonificação com NF-e autorizada para conferir. Passe ?numero=<nº da devolução> para forçar uma.',
            });
        }

        const pedido = dev.pedidoOriginal;
        const notaBonif = pedido ? await emissao.notaBonificacaoAutorizada(pedido.id) : null;
        const notaDev = await prisma.notaFiscalApp.findUnique({ where: { ref: `${prefixoNfd}${dev.id}` } });
        const itensValidos = (dev.itens || []).filter(i => Number(i.quantidade) > 0);

        // Cadastro do cliente (mesma regra da emissão — `validarCadastroFiscal`)
        const { camposFaltandoParaNota } = require('../utils/cadastroFiscal');
        const faltandoCad = dev.cliente ? camposFaltandoParaNota(dev.cliente) : ['cliente'];

        // ── Travas REAIS, na ordem em que `emitirDevolucao` → `emitirDevolucaoBonificacao` as aplica ──
        const travasDaEmissao = [
            { trava: 'status ATIVA', bloqueia: dev.status !== 'ATIVA', gravaMotivo: false, detalhe: dev.status },
            { trava: 'despacho: pedidoOriginal.bonificacao (sem isso cai no caminho da venda)', bloqueia: !pedido?.bonificacao, gravaMotivo: false, detalhe: `bonificacao=${!!pedido?.bonificacao} tipoDev=${dev.tipo}` },
            { trava: 'pedido especial', bloqueia: !!pedido?.especial, gravaMotivo: false, detalhe: `especial=${!!pedido?.especial}` },
            { trava: 'já tem NF de devolução do Conta Azul', bloqueia: !!dev.notaDevolucaoCA, gravaMotivo: false, detalhe: dev.notaDevolucaoCA || null },
            { trava: 'BN# com NF-e de bonificação AUTORIZADA (tipo BONIFICACAO, ambiente atual)', bloqueia: !notaBonif, gravaMotivo: false, detalhe: notaBonif ? `nº ${notaBonif.numero} chave ${notaBonif.chave}` : 'sem nota autorizada (PROCESSANDO/ERRO/sem nota contam como ausente)' },
            { trava: 'idempotência (nota já AUTORIZADO/PROCESSANDO)', bloqueia: !!notaDev && ['AUTORIZADO', 'PROCESSANDO'].includes(notaDev.status), gravaMotivo: false, detalhe: notaDev?.status || 'sem registro' },
            { trava: 'devolução com itens (quantidade > 0)', bloqueia: itensValidos.length === 0, gravaMotivo: false, detalhe: `${itensValidos.length} item(ns)` },
            { trava: 'cadastro do cliente completo (CPF/CNPJ + endereço)', bloqueia: faltandoCad.length > 0, gravaMotivo: false, detalhe: faltandoCad.length ? `falta ${faltandoCad.join(', ')}` : 'ok' },
        ];

        // Montagem (pura) — o casamento por item sai do próprio montador
        let payload = null;
        let refItem = null;
        let erroMontagem = null;
        if (pedido && notaBonif && itensValidos.length) {
            try {
                const r = await emissao.montarNotaDevolucaoBonificacao({ dev, pedido, cliente: dev.cliente, notaBonif, usarRefItem: interruptorRefItem.ligado });
                payload = r.nota;
                refItem = r.refItem;
            } catch (e) {
                erroMontagem = { mensagem: e.message, codigo: e.codigo || null };
            }
        }
        travasDaEmissao.push({
            trava: 'referência por item resolve (só com o interruptor ligado)',
            bloqueia: !!(erroMontagem && erroMontagem.codigo === 'REF_ITEM'),
            gravaMotivo: true,
            detalhe: !interruptorRefItem.ligado ? 'interruptor desligado' : (erroMontagem?.codigo === 'REF_ITEM' ? erroMontagem.mensagem : (refItem ? `fonte=${refItem.fonte}` : 'não avaliada')),
        });

        res.json({
            ok: true,
            ambiente,
            emiteNota: false,
            somenteLeitura: true,
            observacao: 'Não emite nota, não chama a Focus e não grava nada. Só lê o banco e monta o JSON para conferência.',
            contadores,
            interruptorRefItem,
            travasDaEmissao,
            primeiraQueBloqueia: travasDaEmissao.find(t => t.bloqueia) || null,
            emitiriaHoje: !travasDaEmissao.some(t => t.bloqueia),
            devolucaoConferida: { numero: dev.numero, id: dev.id, status: dev.status, tipo: dev.tipo, escopo: dev.escopo, dataDevolucao: dev.dataDevolucao },
            pedido: pedido ? { numero: pedido.numero, rotulo: `${pedido.bonificacao ? 'BN#' : pedido.especial ? 'ZZ#' : '#'}${pedido.numero}`, bonificacao: pedido.bonificacao, especial: pedido.especial, nfBonificacao: pedido.nfBonificacao, statusEnvio: pedido.statusEnvio, situacaoCA: pedido.situacaoCA } : null,
            clienteUF: dev.cliente?.End_Estado || null,
            notaBonificacao: emissao.resumoNotaParaFront(notaBonif),
            cfopRemessa: notaBonif?.payloadEnviado?.items?.[0]?.cfop || null,
            notaDevolucaoNoApp: notaDev ? { ref: notaDev.ref, status: notaDev.status, numero: notaDev.numero, mensagemSefaz: notaDev.mensagemSefaz } : null,
            casamento: refItem ? refItem.casamento : [],
            erroMontagem,
            payload,
            devolucoesDeBnSemNfDevolucao: devsBnComNotaSemNfd.slice(0, 50).map(d => ({ devolucao: d.numero, dataDevolucao: d.dataDevolucao })),
            aviso: 'SOMENTE LEITURA — esta rota NÃO emite nota nenhuma. Ela só monta o JSON para conferência.',
        });
    } catch (error) {
        console.error('[diag-nf-devolucao-bonificacao]', error);
        res.status(500).json({ error: error.message });
    }
});

// GET /api/admin-exec/diag-cartao-ponto?funcionarioId=&de=&ate=
// Confere em produção o cartão de ponto por período + folha (tabelas novas de
// 08/2026: ponto_ocorrencias e folha_periodos, e as colunas de cálculo da folha).
// Sem funcionarioId, usa o primeiro funcionário ativo e o mês corrente.
router.get('/diag-cartao-ponto', async (req, res) => {
    try {
        const pontoService = require('../services/pontoService');
        const { de, ate } = req.query;

        // As tabelas/colunas novas existem? (se o db push do deploy não passou, cai aqui)
        const tabelas = {
            ocorrencias: await prisma.pontoOcorrencia.count(),
            folhaPeriodos: await prisma.folhaPeriodo.count(),
            acertos: await prisma.pontoAcerto.count(),
            acertosPendentes: await prisma.pontoAcerto.count({ where: { status: 'PENDENTE' } }),
            acertoItens: await prisma.pontoAcertoItem.count()
        };
        // como cada pessoa registra o ponto (app / relógio / não registra)
        const porRegistro = {};
        for (const g of await prisma.funcionario.groupBy({ by: ['registraPontoEm'], where: { ativo: true }, _count: true })) {
            porRegistro[g.registraPontoEm] = g._count;
        }
        const porContrato = {};
        for (const g of await prisma.funcionario.groupBy({ by: ['tipoContrato'], where: { ativo: true }, _count: true })) {
            porContrato[g.tipoContrato] = g._count;
        }
        const feriados = await pontoService.getFeriados();

        let funcionarioId = req.query.funcionarioId;
        if (!funcionarioId) {
            const f = await prisma.funcionario.findFirst({ where: { ativo: true }, orderBy: { nome: 'asc' } });
            funcionarioId = f?.id;
        }
        if (!funcionarioId) return res.json({ ok: true, tabelas, feriados, aviso: 'Nenhum funcionário cadastrado.' });

        const cartao = await pontoService.montarCartao(funcionarioId, { de, ate });
        const porSituacao = {};
        for (const l of cartao.linhas) porSituacao[l.situacao] = (porSituacao[l.situacao] || 0) + 1;

        res.json({
            ok: true,
            tabelas,
            porRegistro,
            porContrato,
            feriados,
            funcionario: cartao.funcionario,
            periodo: cartao.periodo,
            diasNoPeriodo: cartao.linhas.length,
            porSituacao,
            resumo: cartao.resumo,
            folha: cartao.folha
        });
    } catch (error) {
        console.error('[admin-exec] diag-cartao-ponto:', error);
        res.status(500).json({ ok: false, erro: error.message });
    }
});

// GET /api/admin-exec/gps-pendencias-status
// Confirma a migração 07/2026 (pendências de ponto GPS aplicadas nos cadastros):
// flag de execução, quantas ainda restam PENDENTES e as últimas aplicadas pelo sistema.
router.get('/gps-pendencias-status', async (req, res) => {
    try {
        const prisma = require('../config/database');
        const flag = await prisma.appConfig.findUnique({ where: { key: 'gps_pendencias_legadas_aplicadas' } });
        const restantes = await prisma.clienteGpsLog.count({ where: { status: 'PENDENTE' } });
        const aplicadasPeloSistema = await prisma.clienteGpsLog.findMany({
            where: { status: 'APLICADO', decididoPorNome: { contains: 'aprovação automática' } },
            orderBy: { decididoEm: 'desc' },
            take: 20,
            include: { cliente: { select: { Nome: true, NomeFantasia: true } } }
        });
        res.json({
            migracaoRodou: !!flag,
            detalheFlag: flag?.value || null,
            pendentesRestantes: restantes,
            aplicadasPeloSistema: aplicadasPeloSistema.map(l => ({
                cliente: l.cliente?.NomeFantasia || l.cliente?.Nome || l.clienteUuid,
                pontoNovo: l.pontoNovo, distanciaM: l.distanciaM,
                autorOriginal: l.autorNome, aplicadaEm: l.decididoEm
            }))
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/diag-backup
// Status do backup automático: último banco/arquivos OK, versão do pg_dump x
// versão do servidor Postgres, Drive configurado.
router.get('/diag-backup', async (req, res) => {
    try {
        const backupService = require('../services/backupService');
        res.json(await backupService.statusBackup());
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/backup-executar?tipo=banco|uploads
// Dispara um backup agora (fora do agendamento). uploads aceita ?forcar=1.
router.post('/backup-executar', async (req, res) => {
    try {
        const backupService = require('../services/backupService');
        const tipo = req.query.tipo || 'banco';
        const r = tipo === 'uploads'
            ? await backupService.executarBackupUploads({ forcar: req.query.forcar === '1' })
            : await backupService.executarBackupBanco();
        res.json(r);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/diag-pedidos-abertos-antigos
// Rascunhos ABERTOS com data de entrega no passado, agrupados por usuário — são os
// que apareciam no lembrete "pedidos salvos sem enviar" (hoje o lembrete filtra
// entrega >= hoje; estes ficam quietos no banco). Ajuda a decidir se limpa.
router.get('/diag-pedidos-abertos-antigos', async (req, res) => {
    try {
        const hojeSP = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
        const antigos = await prisma.pedido.findMany({
            where: { statusEnvio: 'ABERTO', dataVenda: { lt: new Date(hojeSP + 'T00:00:00-03:00') } },
            select: {
                id: true, numero: true, dataVenda: true, createdAt: true,
                especial: true, bonificacao: true,
                cliente: { select: { Nome: true, NomeFantasia: true } },
                vendedor: { select: { nome: true } },
                usuarioLancamento: { select: { nome: true } }
            },
            orderBy: { dataVenda: 'asc' }
        });
        const porUsuario = {};
        for (const p of antigos) {
            const dono = p.usuarioLancamento?.nome || p.vendedor?.nome || '(sem dono)';
            if (!porUsuario[dono]) porUsuario[dono] = [];
            porUsuario[dono].push({
                id: p.id,
                cliente: p.cliente?.NomeFantasia || p.cliente?.Nome || '—',
                entrega: p.dataVenda?.toISOString?.().slice(0, 10) || null,
                criadoEm: p.createdAt?.toISOString?.().slice(0, 10) || null,
                tipo: p.especial ? 'ESPECIAL' : p.bonificacao ? 'BONIFICACAO' : 'NORMAL'
            });
        }
        res.json({ total: antigos.length, porUsuario });
    } catch (e) {
        console.error('[diag-pedidos-abertos-antigos]', e);
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/limpar-pedidos-abertos-antigos { "confirmar": true, "antesDe": "YYYY-MM-DD" (opcional) }
// Exclui os rascunhos ABERTOS com entrega no passado (não enviados ao CA, sem
// financeiro). Rodar o diag acima antes; a exclusão remove itens junto.
router.post('/limpar-pedidos-abertos-antigos', async (req, res) => {
    try {
        if (req.body?.confirmar !== true) return res.status(400).json({ error: 'Envie { "confirmar": true } para excluir.' });
        const hojeSP = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
        const limite = req.body?.antesDe || hojeSP;
        const alvo = await prisma.pedido.findMany({
            where: { statusEnvio: 'ABERTO', dataVenda: { lt: new Date(limite + 'T00:00:00-03:00') } },
            select: { id: true }
        });
        const ids = alvo.map(p => p.id);
        let excluidos = 0;
        const falhas = [];
        for (const id of ids) {
            try {
                await prisma.$transaction(async (tx) => {
                    await tx.pedidoItem.deleteMany({ where: { pedidoId: id } });
                    await tx.pedido.delete({ where: { id } });
                }, { timeout: 20000, maxWait: 10000 });
                excluidos++;
            } catch (delErr) {
                console.error(`[limpar-pedidos-abertos-antigos] pedido ${id}:`, delErr.message);
                // Contar o que está pendurado neste pedido (para decidir com segurança)
                const dependentes = {};
                try {
                    const checagens = {
                        movimentacoesEstoque: () => prisma.movimentacaoEstoque.count({ where: { pedidoId: id } }),
                        pagamentosReais: () => prisma.pedidoPagamentoReal.count({ where: { pedidoId: id } }),
                        itensDevolvidos: () => prisma.entregaItemDevolvido.count({ where: { pedidoId: id } }),
                        contaReceber: () => prisma.contaReceber.count({ where: { pedidoId: id } }),
                        cobrancasAsaas: () => prisma.cobrancaAsaas.count({ where: { pedidoId: id } }),
                        caixaConferencias: () => prisma.caixaEntregaConferida.count({ where: { pedidoId: id } }),
                        devolucoes: () => prisma.devolucao.count({ where: { pedidoId: id } }),
                        avisosConversao: () => prisma.pedidoConvertidoAviso.count({ where: { pedidoId: id } }),
                        notasFiscaisApp: () => prisma.notaFiscalApp.count({ where: { pedidoId: id } })
                    };
                    for (const [nome, fn] of Object.entries(checagens)) {
                        try { const n = await fn(); if (n > 0) dependentes[nome] = n; } catch { /* modelo sem campo */ }
                    }
                } catch { /* melhor esforço */ }
                falhas.push({ id, erro: (delErr.message || '').split('\n').pop().slice(0, 200), dependentes });
            }
        }
        res.json({ ok: true, encontrados: ids.length, excluidos, falhas });
    } catch (e) {
        console.error('[limpar-pedidos-abertos-antigos]', e);
        res.status(500).json({ error: e.message });
    }
});

// ── Padronizar a grafia da cidade dos CLIENTES (12/2026) ─────────────────────────────
// O filtro de cidade da lista de Clientes já agrupa as grafias por `chaveCidade`, mas o dado
// continua misto no banco ("joinville", "JOINVILLE", "JARAGUA DO SUL"...). O que vai para a
// NF-e (`municipio_destinatario`), metas e dashboards é o texto cru de `End_Cidade`.
// Regra: só toca cliente cuja CHAVE bate com uma cidade OFICIAL ATIVA da tabela `cidades` e
// cuja grafia gravada difere do nome oficial (inclui espaço nas pontas). Cidade que não existe
// na tabela fica de fora (só aparece em `semOficial`, informativo).
// Reaproveita `chaveCidade` (utils/cidade.js) — a mesma regra do filtro. Só escreve `End_Cidade`
// (o Prisma ainda carimba `updated_at` por causa do @updatedAt; ninguém lê esse campo no cliente).
async function levantarClientesCidadeGrafia() {
    const { chaveCidade } = require('../utils/cidade');
    const oficiaisRows = await prisma.cidade.findMany({ where: { ativo: true }, select: { chave: true, nome: true } });
    const oficiais = new Map(oficiaisRows.map(r => [r.chave, r.nome]));

    const grupos = await prisma.cliente.groupBy({ by: ['End_Cidade'], _count: { _all: true } });
    const valoresADiferir = []; // grafias gravadas != nome oficial
    const semOficialMap = new Map(); // chave -> { chave, grafias: {valor: n}, total }
    for (const g of grupos) {
        const chave = chaveCidade(g.End_Cidade);
        if (!chave) continue; // null, '' e só-espaços: não é cidade
        const oficial = oficiais.get(chave);
        if (oficial === undefined) {
            const it = semOficialMap.get(chave) || { chave, grafias: {}, total: 0 };
            it.grafias[g.End_Cidade] = g._count._all;
            it.total += g._count._all;
            semOficialMap.set(chave, it);
        } else if (g.End_Cidade !== oficial) {
            valoresADiferir.push({ de: g.End_Cidade, para: oficial });
        }
    }

    const lista = [];
    if (valoresADiferir.length) {
        const clientes = await prisma.cliente.findMany({
            where: { End_Cidade: { in: valoresADiferir.map(v => v.de) } },
            select: { UUID: true, Nome: true, End_Cidade: true },
            orderBy: [{ End_Cidade: 'asc' }, { Nome: 'asc' }]
        });
        const paraPorDe = new Map(valoresADiferir.map(v => [v.de, v.para]));
        for (const c of clientes) {
            lista.push({ uuid: c.UUID, nome: c.Nome, cidadeAtual: c.End_Cidade, cidadeNova: paraPorDe.get(c.End_Cidade) });
        }
    }

    const resumoMap = new Map();
    for (const c of lista) {
        const k = JSON.stringify([c.cidadeAtual, c.cidadeNova]);
        const r = resumoMap.get(k) || { de: c.cidadeAtual, para: c.cidadeNova, clientes: 0 };
        r.clientes++;
        resumoMap.set(k, r);
    }
    const resumo = [...resumoMap.values()].sort((a, b) => b.clientes - a.clientes || a.para.localeCompare(b.para, 'pt-BR'));
    const semOficial = [...semOficialMap.values()].sort((a, b) => b.total - a.total);
    return { total: lista.length, resumo, clientes: lista, semOficial };
}

// GET /api/admin-exec/diag-clientes-cidade-grafia — SOMENTE LEITURA.
router.get('/diag-clientes-cidade-grafia', async (req, res) => {
    try {
        const r = await levantarClientesCidadeGrafia();
        res.json({ total: r.total, resumo: r.resumo, clientes: r.clientes, semOficial: r.semOficial });
    } catch (e) {
        console.error('[diag-clientes-cidade-grafia]', e);
        res.status(500).json({ error: e.message });
    }
});

// Separa o levantamento em: grupos que PODEM ser gravados e `ignorados` (com motivo, sem gravar).
// Defesa extra: só grava grupo cuja chave de `para` é a mesma de `de` (é só grafia, nunca outra cidade),
// e cujo `para` não está vazio nem tem espaço nas pontas (não trocar um defeito por outro).
// `total`/`clientes`/`resumo` devolvidos já são SÓ o que será gravado.
function planejarPadronizacaoCidade(r) {
    const { chaveCidade } = require('../utils/cidade');
    const grupos = [];
    const ignorados = [];
    for (const g of r.resumo) {
        let motivo = null;
        if (typeof g.para !== 'string' || !g.para) motivo = 'nome oficial vazio';
        else if (g.para !== g.para.trim()) motivo = 'nome oficial com espaço nas pontas';
        else if (chaveCidade(g.para) !== chaveCidade(g.de)) motivo = 'nome oficial tem chave diferente da grafia gravada';
        if (motivo) ignorados.push({ de: g.de, para: g.para, clientes: g.clientes, motivo });
        else grupos.push(g);
    }
    const chavesOk = new Set(grupos.map(g => JSON.stringify([g.de, g.para])));
    const clientes = r.clientes.filter(c => chavesOk.has(JSON.stringify([c.cidadeAtual, c.cidadeNova])));
    return { total: clientes.length, resumo: grupos, clientes, semOficial: r.semOficial, ignorados };
}

// POST /api/admin-exec/clientes-padronizar-cidade            -> SIMULAÇÃO (não grava nada, nem histórico)
// POST /api/admin-exec/clientes-padronizar-cidade?aplicar=1  -> grava (ou body { "aplicar": true })
//   + `esperado=<n>` (query ou body): só grava se o total do levantamento feito AGORA for n
//     (o número visto na simulação). Diferente -> 409 e nada é gravado.
// Aplicar: atualiza SÓ End_Cidade para o nome oficial, por grupo (de -> para), restrito aos UUIDs
// que o levantamento listou (nada além do que a simulação mostrou). Registro para desfazer:
//   1) console.log "[clientes-padronizar-cidade] ANTES" com o JSON {uuid, cidadeAtual, cidadeNova}
//      de TODOS os clientes, ANTES do primeiro update (fica no log do servidor);
//   2) uma linha por cliente em `cliente_alteracoes` (campo End_Cidade, autor sistema), gravada
//      DEPOIS do update, fora de transação e em try/catch próprio — falha ali só vira aviso;
//   3) a resposta traz antes e depois por cliente.
// Idempotente: rodar de novo encontra 0 (e não cria histórico).
router.post('/clientes-padronizar-cidade', async (req, res) => {
    const TAG = '[clientes-padronizar-cidade]';
    try {
        const aplicar = req.query.aplicar === '1' || req.body?.aplicar === true;
        const esperadoBruto = req.query.esperado ?? req.body?.esperado;
        let esperado = null;
        if (esperadoBruto !== undefined && esperadoBruto !== null && esperadoBruto !== '') {
            esperado = Number(esperadoBruto);
            if (!Number.isInteger(esperado) || esperado < 0) {
                return res.status(400).json({ error: '`esperado` deve ser um número inteiro (o total visto na simulação).' });
            }
        }
        const r = planejarPadronizacaoCidade(await levantarClientesCidadeGrafia());
        if (!aplicar) {
            return res.json({
                aplicado: false, total: r.total, alterados: 0, resumo: r.resumo, clientes: r.clientes,
                ignorados: r.ignorados, semOficial: r.semOficial
            });
        }
        if (esperado !== null && esperado !== r.total) {
            console.warn(`${TAG} ABORTADO (nada gravado): esperado=${esperado}, levantamento atual=${r.total}`);
            return res.status(409).json({
                error: `O levantamento mudou desde a simulação (esperado ${esperado}, agora ${r.total}). Nada foi gravado. Rode a simulação de novo.`,
                codigo: 'ESPERADO_DIFERENTE', esperado, totalAtual: r.total,
                levantamento: { total: r.total, resumo: r.resumo, clientes: r.clientes, ignorados: r.ignorados, semOficial: r.semOficial }
            });
        }

        // Registro durável do "antes" — ANTES do primeiro update. Se nem isso o log conseguir, segue (é console).
        console.log(`${TAG} ANTES ${JSON.stringify({ total: r.total, clientes: r.clientes.map(c => ({ uuid: c.uuid, cidadeAtual: c.cidadeAtual, cidadeNova: c.cidadeNova })) })}`);

        let alterados = 0;
        const porGrupo = [];
        const divergencias = [];
        const gruposAplicados = []; // grupos cujo updateMany terminou (base do histórico e da resposta parcial)
        let falha = null;
        // Cada grupo é um updateMany atômico por si; um grupo que falhe não desfaz os já feitos
        // (idempotente: rodar de novo só pega o que sobrou). Sem log/rede dentro de transação (não há transação).
        for (const g of r.resumo) {
            const uuids = r.clientes.filter(c => c.cidadeAtual === g.de && c.cidadeNova === g.para).map(c => c.uuid);
            try {
                const out = await prisma.cliente.updateMany({
                    where: { End_Cidade: g.de, UUID: { in: uuids } },
                    data: { End_Cidade: g.para }
                });
                alterados += out.count;
                const reg = { de: g.de, para: g.para, esperados: g.clientes, alterados: out.count };
                porGrupo.push(reg);
                gruposAplicados.push({ ...g, uuids });
                console.log(`${TAG} grupo gravado: ${JSON.stringify(reg)}`);
                if (out.count !== g.clientes) divergencias.push({ ...reg, motivo: 'alterados diferente de esperados' });
            } catch (e) {
                falha = { de: g.de, para: g.para, erro: e.message };
                console.error(`${TAG} FALHA no grupo ${JSON.stringify({ de: g.de, para: g.para })}:`, e);
                break;
            }
        }

        // Relê do banco o que ficou de fato (aplicados + o que não foi tentado).
        const avisos = [];
        const uuidsAplicados = new Set(gruposAplicados.flatMap(g => g.uuids));
        const aplicadosLista = r.clientes.filter(c => uuidsAplicados.has(c.uuid));
        const relidos = new Map();
        try {
            const rows = await prisma.cliente.findMany({
                where: { UUID: { in: r.clientes.map(c => c.uuid) } },
                select: { UUID: true, End_Cidade: true }
            });
            rows.forEach(x => relidos.set(x.UUID, x.End_Cidade));
        } catch (e) {
            console.error(`${TAG} não conseguiu reler os clientes:`, e);
            avisos.push(`Não foi possível reler os clientes após gravar: ${e.message}`);
        }
        const comDepois = (c) => ({ ...c, cidadeDepois: relidos.has(c.uuid) ? relidos.get(c.uuid) : undefined });
        const clientesResp = r.clientes.map(comDepois);
        for (const c of aplicadosLista) {
            if (relidos.has(c.uuid) && relidos.get(c.uuid) !== c.cidadeNova) {
                divergencias.push({ uuid: c.uuid, esperado: c.cidadeNova, noBanco: relidos.get(c.uuid), motivo: 'cidade no banco diferente da nova após gravar' });
            }
        }

        // Histórico do cliente (secundário): depois do update, em try/catch próprio, só quem de fato ficou com o valor novo.
        let historicoGravado = 0, historicoEsperado = 0;
        try {
            const historico = require('../services/clienteHistoricoService');
            for (const c of aplicadosLista) {
                if (relidos.has(c.uuid) && relidos.get(c.uuid) !== c.cidadeNova) continue;
                historicoEsperado++;
                historicoGravado += await historico.registrar({
                    clienteId: c.uuid,
                    ator: { sistema: 'Padronização automática de grafia da cidade' },
                    tela: 'admin-exec/clientes-padronizar-cidade',
                    mudancas: [{ campo: 'End_Cidade', de: c.cidadeAtual, para: c.cidadeNova }]
                });
            }
        } catch (e) {
            console.error(`${TAG} histórico falhou (padronização já efetivada):`, e);
        }
        if (historicoGravado !== historicoEsperado) {
            avisos.push(`Histórico gravado em ${historicoGravado} de ${historicoEsperado} cliente(s); a padronização em si foi efetivada. O "antes" completo está no log do servidor (${TAG} ANTES).`);
        }

        console.log(`${TAG} fim: ${alterados} cliente(s) em ${porGrupo.length} grupo(s)${falha ? ' — INTERROMPIDO POR FALHA' : ''}; histórico ${historicoGravado}/${historicoEsperado}; divergências ${divergencias.length}`);

        if (falha) {
            const feitos = new Set(gruposAplicados.map(g => JSON.stringify([g.de, g.para])));
            return res.status(500).json({
                error: `Falhou no grupo "${falha.de}" -> "${falha.para}": ${falha.erro}. Os grupos já gravados NÃO foram desfeitos (rode de novo: é idempotente).`,
                aplicado: 'parcial', total: r.total, alterados, porGrupo, grupoQueFalhou: falha,
                gruposNaoTentados: r.resumo.filter(g => !feitos.has(JSON.stringify([g.de, g.para])) && !(g.de === falha.de && g.para === falha.para))
                    .map(g => ({ de: g.de, para: g.para, clientes: g.clientes })),
                clientesAplicados: aplicadosLista.map(comDepois),
                divergencias, historico: { gravados: historicoGravado, esperados: historicoEsperado }, avisos
            });
        }
        res.json({
            aplicado: true, total: r.total, alterados,
            porGrupo, divergencias, ignorados: r.ignorados,
            historico: { gravados: historicoGravado, esperados: historicoEsperado },
            avisos,
            // Registro para desfazer: cidadeAtual = valor ANTES; cidadeNova = valor pretendido;
            // cidadeDepois = o que a RELEITURA do banco mostrou depois de gravar.
            clientes: clientesResp
        });
    } catch (e) {
        console.error(TAG, e);
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/corrigir-especiais-entregues-abertos { "confirmar": true }
// Especiais ABERTOS que já foram entregues e pagos na prática (têm pagamento real /
// conta a receber) ganham o status de especial aprovado (RECEBIDO/FATURADO) —
// SÓ o status: sem baixa de estoque retroativa (aprovar de verdade meses depois
// bagunçaria o saldo atual).
router.post('/corrigir-especiais-entregues-abertos', async (req, res) => {
    try {
        if (req.body?.confirmar !== true) return res.status(400).json({ error: 'Envie { "confirmar": true }.' });
        const alvo = await prisma.pedido.findMany({
            where: {
                statusEnvio: 'ABERTO',
                especial: true,
                statusEntrega: { in: ['ENTREGUE', 'ENTREGUE_PARCIAL'] }
            },
            select: {
                id: true, numero: true, statusEntrega: true, dataVenda: true,
                cliente: { select: { Nome: true, NomeFantasia: true } },
                pagamentosReais: { select: { id: true }, take: 1 }
            }
        });
        const corrigidos = [];
        for (const p of alvo) {
            await prisma.pedido.update({
                where: { id: p.id },
                data: { statusEnvio: 'RECEBIDO', situacaoCA: 'FATURADO', enviadoEm: new Date() }
            });
            corrigidos.push({
                id: p.id, numero: p.numero,
                cliente: p.cliente?.NomeFantasia || p.cliente?.Nome || '—',
                statusEntrega: p.statusEntrega,
                entrega: p.dataVenda?.toISOString?.().slice(0, 10) || null
            });
        }
        res.json({ ok: true, corrigidos });
    } catch (e) {
        console.error('[corrigir-especiais-entregues-abertos]', e);
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/diag-bloqueio-estoque?login=xxx
// Diagnóstico do bloqueio de venda sem estoque: confirma que este backend tem a
// validação (marcador de deploy) e mostra quem está com a restrição ligada.
// Com ?login= também roda a validação de teste contra um produto real.
router.get('/diag-bloqueio-estoque', async (req, res) => {
    try {
        const estoqueService = require('../services/estoqueService');
        const marcador = typeof estoqueService.validarVendaSemEstoque === 'function';

        const vendedores = await prisma.vendedor.findMany({
            where: { ativo: true },
            select: { id: true, nome: true, login: true, permissoes: true }
        });
        const parse = (p) => (typeof p === 'string' ? JSON.parse(p) : p) || {};
        const comBloqueio = vendedores
            .filter(v => parse(v.permissoes).Bloqueio_Venda_Sem_Estoque === true)
            .map(v => ({ nome: v.nome, login: v.login }));

        let usuario = null;
        let testeValidacao = null;
        if (req.query.login) {
            const v = vendedores.find(x => (x.login || '').toLowerCase() === String(req.query.login).toLowerCase());
            if (!v) return res.status(404).json({ error: `Login "${req.query.login}" não encontrado entre os ativos.` });
            usuario = { nome: v.nome, login: v.login, bloqueioLigado: parse(v.permissoes).Bloqueio_Venda_Sem_Estoque === true };

            const prod = await prisma.produto.findFirst({
                where: { ativo: true, estoqueDisponivel: { gt: 0 } },
                select: { id: true, nome: true, estoqueDisponivel: true },
                orderBy: { estoqueDisponivel: 'desc' }
            });
            if (prod && marcador) {
                const disp = parseFloat(prod.estoqueDisponivel);
                const violacoes = await estoqueService.validarVendaSemEstoque([{ produtoId: prod.id, quantidade: disp + 100 }]);
                testeValidacao = { produto: prod.nome, disponivel: disp, pedindo: disp + 100, violou: violacoes.length === 1 };
            }
        }

        res.json({ ok: true, backendComBloqueio: marcador, usuario, testeValidacao, usuariosComBloqueioLigado: comBloqueio });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// ── Integração Focus NFe ──────────────────────────────────────────

// GET /api/admin-exec/focus-nfe-status — as 4 env vars estão setadas? os tokens autenticam na Focus?
// Não expõe valor de token (só tamanho) e não emite nada: consulta uma ref inexistente
// (404 = autenticou; 403 = token errado) e lista empresas com o token de conta.
router.get('/focus-nfe-status', async (req, res) => {
    const envInfo = (nome) => {
        const v = process.env[nome];
        if (!v) return { configurada: false };
        return {
            configurada: true,
            tamanho: v.length,
            comEspacoNasPontas: v !== v.trim(), // detecta espaço colado no copiar/colar
        };
    };
    const auth = (token) => 'Basic ' + Buffer.from(`${token || ''}:`).toString('base64');
    const testarToken = async (baseUrl, token) => {
        if (!token) return { testado: false, motivo: 'token não configurado' };
        try {
            const r = await fetch(`${baseUrl}/v2/nfe/diag-ref-inexistente`, {
                headers: { Authorization: auth(token.trim()) },
                signal: AbortSignal.timeout(10000),
            });
            // 404 (ref não existe) = token válido; 403/401 = token recusado
            return { testado: true, autenticou: r.status === 404, httpStatus: r.status };
        } catch (e) {
            return { testado: true, autenticou: false, erro: e.message };
        }
    };

    const tokenConta = process.env.FOCUS_NFE_TOKEN_CONTA;
    let conta = { testado: false, motivo: 'token não configurado' };
    if (tokenConta) {
        try {
            // Gestão de empresas é sempre na URL de produção (ver backend/docs/focus-nfe-api.md)
            const r = await fetch('https://api.focusnfe.com.br/v2/empresas', {
                headers: { Authorization: auth(tokenConta.trim()) },
                signal: AbortSignal.timeout(10000),
            });
            const corpo = r.ok ? await r.json() : null;
            conta = {
                testado: true,
                autenticou: r.ok,
                httpStatus: r.status,
                empresasCadastradas: Array.isArray(corpo) ? corpo.map(e => ({ id: e.id, nome: e.nome, cnpj: e.cnpj })) : undefined,
            };
        } catch (e) {
            conta = { testado: true, autenticou: false, erro: e.message };
        }
    }

    res.json({
        ambiente: process.env.FOCUS_NFE_AMBIENTE || '(não configurado)',
        envs: {
            FOCUS_NFE_TOKEN_CONTA: envInfo('FOCUS_NFE_TOKEN_CONTA'),
            FOCUS_NFE_TOKEN_PRODUCAO: envInfo('FOCUS_NFE_TOKEN_PRODUCAO'),
            FOCUS_NFE_TOKEN_HOMOLOGACAO: envInfo('FOCUS_NFE_TOKEN_HOMOLOGACAO'),
            FOCUS_NFE_AMBIENTE: envInfo('FOCUS_NFE_AMBIENTE'),
        },
        testes: {
            tokenConta: conta,
            tokenProducao: await testarToken('https://api.focusnfe.com.br', process.env.FOCUS_NFE_TOKEN_PRODUCAO),
            tokenHomologacao: await testarToken('https://homologacao.focusnfe.com.br', process.env.FOCUS_NFE_TOKEN_HOMOLOGACAO),
        },
    });
});

// POST /api/admin-exec/focus-nfe-webhook-secret — grava o segredo que a Focus
// manda no header x-focus-secret (cadastrado no painel dela em Webhooks).
// Body: { "secret": "..." }. A env FOCUS_NFE_WEBHOOK_SECRET, se setada, tem precedência.
router.post('/focus-nfe-webhook-secret', async (req, res) => {
    try {
        const secret = String(req.body?.secret || '').trim();
        if (secret.length < 16) return res.status(400).json({ error: 'Informe { secret } com pelo menos 16 caracteres.' });
        await prisma.appConfig.upsert({
            where: { key: 'focus_nfe_webhook_secret' },
            update: { value: { secret } },
            create: { key: 'focus_nfe_webhook_secret', value: { secret } },
        });
        res.json({ ok: true, tamanho: secret.length, envTemPrecedencia: !!process.env.FOCUS_NFE_WEBHOOK_SECRET });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/diag-focus-nfe-eventos — últimos eventos recebidos do webhook
// (?ref=... filtra por referência). Não expõe o segredo, só se está configurado.
router.get('/diag-focus-nfe-eventos', async (req, res) => {
    try {
        const where = req.query.ref ? { ref: String(req.query.ref) } : {};
        const eventos = await prisma.focusNfeEvento.findMany({
            where,
            orderBy: { id: 'desc' },
            take: 20,
        });
        const cfg = await prisma.appConfig.findUnique({ where: { key: 'focus_nfe_webhook_secret' } });
        res.json({
            segredoWebhook: process.env.FOCUS_NFE_WEBHOOK_SECRET ? 'env' : (cfg?.value?.secret ? 'app_configs' : 'NÃO CONFIGURADO'),
            total: await prisma.focusNfeEvento.count(),
            eventos,
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/focus-nfe-emitir-teste — emite uma NF-e de ENSAIO no ambiente
// configurado (só permite em homologação — sem valor fiscal). Body: { tipo: 'cnpj'|'cpf', regime?: 'normal'|'simples' }.
// `regime: 'normal'` força o regime normal (CRT 3 + ICMS 00 + IBS/CBS) para o QA testar ANTES da virada de
// 01/01/2027; sem `regime` vale o regime pela data (a partir de 01/01/2027 sai normal sozinho).
// Usa o perfil fiscal real extraído das notas do CA (backend/docs/focus-nfe-api.md, seção 12).
router.post('/focus-nfe-emitir-teste', async (req, res) => {
    try {
        const focusNfe = require('../services/focusNfeService');
        if (focusNfe.ambiente() !== 'homologacao') {
            return res.status(400).json({ error: 'Teste só é permitido com FOCUS_NFE_AMBIENTE=homologacao.' });
        }
        const tipo = req.body?.tipo === 'cpf' ? 'cpf' : 'cnpj';
        // Horário de Brasília de verdade (UTC-3) — mandar UTC etiquetado de -03:00 cai na
        // rejeição 703 "Data-Hora de Emissao posterior ao horario de recebimento".
        const agora = new Date(Date.now() - 3 * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, '-03:00');

        // Regime desta nota (pela data de emissão; `regime` do body força só em homologação — que é o único ambiente desta rota).
        const emissaoSvc = require('../services/focusNfeEmissaoService');
        const tributacao = require('../services/nfeTributacaoService');
        const forcar = ['normal', 'simples'].includes(req.body?.regime) ? req.body.regime : null;
        const rg = await emissaoSvc.resolverRegimeNota(agora, { forcar });
        const normal = rg.regime === 'normal';
        const emitente = {
            cnpj_emitente: '08766459000102',
            nome_emitente: 'HARDT DOCES E SALGADOS LTDA',
            nome_fantasia_emitente: 'HARDT DOCES E SALGADOS LTDA',
            logradouro_emitente: 'R 15 DE OUTUBRO',
            numero_emitente: '170',
            bairro_emitente: 'RIO BONITO',
            municipio_emitente: 'Joinville',
            uf_emitente: 'SC',
            cep_emitente: '89239700',
            inscricao_estadual_emitente: '255372744',
            regime_tributario_emitente: normal ? 3 : 1,
        };
        // Em homologação a SEFAZ força este nome no destinatário.
        const destinatario = tipo === 'cpf'
            ? {
                nome_destinatario: 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL',
                cpf_destinatario: '11144477735', // CPF de teste (DV válido)
                indicador_inscricao_estadual_destinatario: 9,
            }
            : {
                nome_destinatario: 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL',
                cnpj_destinatario: '82146549000153', // CNPJ real de cliente (sem efeito em homologação)
                // SC rejeitou indicador 2 (isento) com "IE do destinatario nao informada" —
                // contribuinte com a IE real do cliente, igual às notas do CA.
                indicador_inscricao_estadual_destinatario: 1,
                inscricao_estadual_destinatario: '252073649',
            };
        const enderecoDest = {
            logradouro_destinatario: 'RUA DE TESTE',
            numero_destinatario: '100',
            bairro_destinatario: 'CENTRO',
            municipio_destinatario: 'Joinville',
            uf_destinatario: 'SC',
            cep_destinatario: '89201000',
            pais_destinatario: 'Brasil',
        };

        const valor = 41.66;
        const aliquotaCred = 3.82;
        const item = {
            numero_item: 1,
            codigo_produto: '3086',
            descricao: '3-DOGUINHO 2.SALSICHAS C/08 220GR',
            cfop: '5101',
            codigo_ncm: '19022000',
            unidade_comercial: 'PT',
            unidade_tributavel: 'PT',
            quantidade_comercial: 1,
            quantidade_tributavel: 1,
            valor_unitario_comercial: valor,
            valor_unitario_tributavel: valor,
            valor_bruto: valor,
            inclui_no_total: 1,
            ...(normal
                ? tributacao.tributosItem({ regime: 'normal', perfil: 'venda', bruto: valor, ehCPF: tipo === 'cpf', temIE: tipo === 'cnpj', aliquotaCreditoSimples: aliquotaCred, reforma: rg.reforma })
                : {
                    icms_origem: 0,
                    pis_situacao_tributaria: '49',
                    cofins_situacao_tributaria: '49',
                    ...(tipo === 'cpf'
                        ? { icms_situacao_tributaria: '102' }
                        : {
                            icms_situacao_tributaria: '101',
                            icms_aliquota_credito_simples: aliquotaCred,
                            icms_valor_credito_simples: +(valor * aliquotaCred / 100).toFixed(2),
                        }),
                }),
        };

        // Regime normal: sem frases do Simples (a contabilidade: "não há informações complementares a informar").
        const textosLegais = normal ? [] : [
            'DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL.',
            'NAO GERA DIREITO A CREDITO FISCAL DE IPI.',
        ];
        if (tipo === 'cnpj' && !normal) {
            const vCred = (valor * aliquotaCred / 100).toFixed(2).replace('.', ',');
            textosLegais.push(`PERMITE O APROVEITAMENTO DO CREDITO DE ICMS NO VALOR DE R$ ${vCred}, CORRESPONDENTE A ALIQUOTA DE ${String(aliquotaCred).replace('.', ',')}%, NOS TERMOS DO ART. 23 DA LC 123/2006.`);
        }

        const nota = {
            natureza_operacao: tipo === 'cpf' ? 'Venda a Nao Contribuinte' : 'Venda de Mercadorias / Produtos',
            data_emissao: agora,
            data_entrada_saida: agora,
            tipo_documento: 1,
            finalidade_emissao: 1,
            local_destino: 1,
            consumidor_final: tipo === 'cpf' ? 1 : 0,
            presenca_comprador: 1,
            ...emitente,
            ...destinatario,
            ...enderecoDest,
            modalidade_frete: 0,
            valor_frete: 0,
            valor_seguro: 0,
            valor_desconto: 0,
            valor_outras_despesas: 0,
            valor_produtos: valor,
            valor_total: valor,
            formas_pagamento: [{ forma_pagamento: '01', valor_pagamento: valor }],
            // Uma informação por linha ('\n') + textos legais embaixo — o mesmo formato das notas reais
            // (utils/infoComplementarNfe.js). O DANFE da Focus só quebra linha com '\n'.
            informacoes_adicionais_contribuinte: montarInfoComplementar({ proprias: ['Pedido TESTE (nota de ensaio do app)'], legais: textosLegais }),
            items: [item],
        };

        const ref = req.body?.ref || `teste-${tipo}-${Date.now()}`;
        const resultado = await focusNfe.emitir(ref, nota);
        res.status(resultado.httpStatus >= 400 ? 502 : 200).json({ ref, ambiente: focusNfe.ambiente(), ...resultado, notaEnviada: nota });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/focus-nfe-homolog-numeracao — ajusta APENAS a numeração de
// HOMOLOGAÇÃO da empresa na Focus (a empresa já testou NF-e em 2014 e a numeração nova
// colide — rejeição "Duplicidade de NF-e"). Body: { proximoNumero: 5001 }.
// Produção não é alterada aqui de propósito (a virada de produção é decisão à parte).
router.post('/focus-nfe-homolog-numeracao', async (req, res) => {
    try {
        const proximoNumero = parseInt(req.body?.proximoNumero, 10);
        if (!proximoNumero) return res.status(400).json({ error: 'Informe { proximoNumero }.' });
        const tokenConta = process.env.FOCUS_NFE_TOKEN_CONTA;
        if (!tokenConta) return res.status(400).json({ error: 'FOCUS_NFE_TOKEN_CONTA não configurado.' });
        const auth = 'Basic ' + Buffer.from(`${tokenConta.trim()}:`).toString('base64');
        // Gestão de empresas é sempre na URL de produção (ver backend/docs/focus-nfe-api.md)
        const lista = await fetch('https://api.focusnfe.com.br/v2/empresas?cnpj=08766459000102', {
            headers: { Authorization: auth }, signal: AbortSignal.timeout(15000),
        }).then(r => r.json());
        const empresa = Array.isArray(lista) ? lista[0] : null;
        if (!empresa?.id) return res.status(404).json({ error: 'Empresa não encontrada na Focus.', lista });
        const r = await fetch(`https://api.focusnfe.com.br/v2/empresas/${empresa.id}`, {
            method: 'PUT',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify({ proximo_numero_nfe_homologacao: proximoNumero, serie_nfe_homologacao: 1 }),
            signal: AbortSignal.timeout(15000),
        });
        const data = await r.json().catch(() => ({}));
        res.json({
            httpStatus: r.status,
            empresaId: empresa.id,
            proximo_numero_nfe_homologacao: data.proximo_numero_nfe_homologacao,
            serie_nfe_homologacao: data.serie_nfe_homologacao,
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/focus-nfe-emitir-pedido — emite a NF-e de um pedido REAL pelo fluxo
// oficial (focusNfeEmissaoService), para teste sem login de usuário. Body: { numero: 2268, regime?: 'normal' }.
// `regime: 'normal'` força o regime normal (virada de 01/01/2027) — só em homologação.
// Só roda em homologação (produção é pela tela, com permissão).
router.post('/focus-nfe-emitir-pedido', async (req, res) => {
    try {
        const focusNfeSvc = require('../services/focusNfeService');
        if (focusNfeSvc.ambiente() !== 'homologacao') {
            return res.status(400).json({ error: 'Rota de teste: só em FOCUS_NFE_AMBIENTE=homologacao.' });
        }
        const numero = parseInt(req.body?.numero, 10);
        if (!numero) return res.status(400).json({ error: 'Informe { numero } do pedido.' });
        const pedido = await prisma.pedido.findFirst({ where: { numero, especial: false, bonificacao: false } });
        if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.' });
        const emissao = require('../services/focusNfeEmissaoService');
        const nota = await emissao.emitirVenda(pedido.id, { regimeForcado: req.body?.regime === 'normal' ? 'normal' : null });
        res.json({ ok: true, nota });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

// GET /api/admin-exec/diag-nf-pedido?numero=2269 — raio-X: pedido + notas do app + eventos
// do webhook + (query ?sincronizar=1) reprocessa eventos pendentes na hora.
router.get('/diag-nf-pedido', async (req, res) => {
    try {
        const numero = parseInt(req.query.numero, 10);
        if (!numero) return res.status(400).json({ error: 'Informe ?numero=' });
        const emissao = require('../services/focusNfeEmissaoService');
        let sincronizados = null;
        if (req.query.sincronizar === '1') sincronizados = await emissao.sincronizarEventos();
        const pedido = await prisma.pedido.findFirst({
            where: { numero },
            select: {
                id: true, numero: true, situacaoCA: true, statusEnvio: true,
                nfeChave: true, nfeNumero: true, especial: true, bonificacao: true,
                notasFiscaisApp: true,
            },
        });
        if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.' });
        const refs = pedido.notasFiscaisApp.map(n => n.ref);
        const eventos = refs.length
            ? await prisma.focusNfeEvento.findMany({ where: { ref: { in: refs } }, orderBy: { id: 'asc' } })
            : [];
        res.json({ sincronizados, pedido, eventos });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/focus-nfe-producao-numeracao — configura a numeração de PRODUÇÃO na
// Focus para continuar a sequência do Conta Azul. Body: { proximoNumero: 84844 }.
// Rodar UMA vez na virada, depois de o dono confirmar o nº da última nota do CA.
router.post('/focus-nfe-producao-numeracao', async (req, res) => {
    try {
        const proximoNumero = parseInt(req.body?.proximoNumero, 10);
        if (!proximoNumero) return res.status(400).json({ error: 'Informe { proximoNumero }.' });
        const tokenConta = process.env.FOCUS_NFE_TOKEN_CONTA;
        if (!tokenConta) return res.status(400).json({ error: 'FOCUS_NFE_TOKEN_CONTA não configurado.' });
        const auth = 'Basic ' + Buffer.from(`${tokenConta.trim()}:`).toString('base64');
        const lista = await fetch('https://api.focusnfe.com.br/v2/empresas?cnpj=08766459000102', {
            headers: { Authorization: auth }, signal: AbortSignal.timeout(15000),
        }).then(r => r.json());
        const empresa = Array.isArray(lista) ? lista[0] : null;
        if (!empresa?.id) return res.status(404).json({ error: 'Empresa não encontrada na Focus.' });
        const r = await fetch(`https://api.focusnfe.com.br/v2/empresas/${empresa.id}`, {
            method: 'PUT',
            headers: { Authorization: auth, 'Content-Type': 'application/json' },
            body: JSON.stringify({ proximo_numero_nfe_producao: proximoNumero, serie_nfe_producao: 1 }),
            signal: AbortSignal.timeout(15000),
        });
        const data = await r.json().catch(() => ({}));
        res.json({
            httpStatus: r.status,
            proximo_numero_nfe_producao: data.proximo_numero_nfe_producao,
            serie_nfe_producao: data.serie_nfe_producao,
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/nfe-backup-ca-xml — baixa TODOS os XMLs de NF-e do Conta Azul para
// o volume do app (uploads/xml-nfe), em segundo plano, antes do CA cortar o acesso de vez.
// Body opcional: { meses: 24 }. GET na mesma rota mostra o progresso.
router.post('/nfe-backup-ca-xml', async (req, res) => {
    try {
        const xmlNfeService = require('../services/xmlNfeService');
        const estado = await xmlNfeService.backupXmlsCA(parseInt(req.body?.meses, 10) || 24);
        res.json({ ok: true, estado });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});
router.get('/nfe-backup-ca-xml', (req, res) => {
    const xmlNfeService = require('../services/xmlNfeService');
    res.json(xmlNfeService.backupStatus());
});

// POST /api/admin-exec/nfe-vincular-xmls — vincula os XMLs já baixados aos pedidos sem
// chave ("Referente ao pedido #N" no infCpl) — some o falso "Sem nota" dos antigos.
router.post('/nfe-vincular-xmls', async (req, res) => {
    try {
        const xmlNfeService = require('../services/xmlNfeService');
        res.json(await xmlNfeService.vincularXmlsBaixados());
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/focus-nfe-sync-ie-clientes — para cada pedido do período sem nota
// cujo cliente PJ está SEM inscrição estadual no app, re-sincroniza o cliente do Conta Azul
// (o sync traz a IE p/ cliente_fiscal). Body opcional: { dias: 3 }.
router.post('/focus-nfe-sync-ie-clientes', async (req, res) => {
    try {
        const dias = parseInt(req.body?.dias, 10) || 3;
        const desde = new Date(Date.now() - dias * 24 * 3600 * 1000);
        const pedidos = await prisma.pedido.findMany({
            where: { especial: false, bonificacao: false, numero: { not: null }, dataVenda: { gte: desde } },
            include: { cliente: { include: { fiscal: true } } },
        });
        const semIE = [...new Map(
            pedidos
                .filter(p => {
                    const doc = String(p.cliente?.Documento || '').replace(/[^0-9A-Za-z]/g, '');
                    return doc && !/^\d{11}$/.test(doc) && !p.cliente?.fiscal?.inscricaoEstadual;
                })
                .map(p => [p.cliente.UUID, p.cliente])
        ).values()];
        const resultados = [];
        for (const c of semIE) {
            try {
                await contaAzulService.sincronizarClienteUnico(c.UUID);
                const fiscal = await prisma.clienteFiscal.findUnique({ where: { clienteUuid: c.UUID } });
                resultados.push({ cliente: c.Nome, ieAgora: fiscal?.inscricaoEstadual || null });
            } catch (e) {
                resultados.push({ cliente: c.Nome, erro: e.message });
            }
        }
        res.json({ clientesSemIE: semIE.length, resultados });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/diag-consulta-cnpj?cnpj=XXXXXXXXXXXXXX — testa a consulta combinada
// (Receita via BrasilAPI/CNPJá + IE via SEFAZ CadConsultaCadastro4 com o certificado A1).
router.get('/diag-consulta-cnpj', async (req, res) => {
    try {
        const consultaCnpjService = require('../services/consultaCnpjService');
        const resultado = await consultaCnpjService.consultarCnpj(String(req.query.cnpj || ''));
        res.json(resultado);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/diag-cliente-doc?doc=XXXXXXXXXXXXXX — mostra como um CNPJ/CPF está
// cadastrado: linha na tabela clientes (ativo ou não, perfis) e na tabela fornecedores.
// Serve para diagnosticar "não aparece na lista mas diz que já tem cadastro".
router.get('/diag-cliente-doc', async (req, res) => {
    try {
        const doc = String(req.query.doc || '').replace(/[^\dA-Za-z]/g, '').toUpperCase();
        if (!doc) return res.status(400).json({ error: 'Informe ?doc=' });
        const clientes = await prisma.cliente.findMany({
            where: { Documento: doc },
            select: { UUID: true, Codigo: true, Nome: true, NomeFantasia: true, Ativo: true, Documento: true, idVendedor: true, Perfis: true }
        });
        const fornecedores = await prisma.fornecedor.findMany({
            where: { cnpjCpf: doc },
            select: { id: true, razaoSocial: true, nomeFantasia: true, ativo: true, origem: true }
        });
        res.json({ doc, clientes, fornecedores });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/clientes-preencher-ie-sefaz — consulta a IE na SEFAZ (certificado A1)
// para clientes PJ ATIVOS sem inscrição estadual e grava em cliente_fiscal.
// Só grava IE HABILITADA (IE baixada/não habilitada na nota causa rejeição — o certo é isento).
// Quem a SEFAZ diz não ser contribuinte fica marcado NAO_CONTRIBUINTE e sai das próximas rodadas.
// Body opcional: { limite: 30 }
router.post('/clientes-preencher-ie-sefaz', async (req, res) => {
    try {
        const consultaCnpjService = require('../services/consultaCnpjService');
        const limite = Math.min(parseInt(req.body?.limite, 10) || 30, 100);
        const clientes = await prisma.cliente.findMany({
            where: {
                Ativo: true,
                Tipo_Pessoa: 'JURIDICA',
                AND: [
                    { OR: [{ fiscal: null }, { fiscal: { inscricaoEstadual: null } }] },
                    { OR: [{ Indicador_Inscricao_Estadual: null }, { Indicador_Inscricao_Estadual: { notIn: ['NAO_CONTRIBUINTE', 'CONTRIBUINTE_ISENTO'] } }] }
                ]
            },
            select: { UUID: true, Nome: true, Documento: true, End_Estado: true },
            take: limite,
            orderBy: { Nome: 'asc' }
        });
        const resultados = [];
        for (const c of clientes) {
            const cnpj = String(c.Documento || '').replace(/[^0-9A-Za-z]/g, '');
            if (!/^\d{14}$/.test(cnpj)) { resultados.push({ cliente: c.Nome, pulado: 'documento não é CNPJ numérico' }); continue; }
            const r = await consultaCnpjService.consultarIeSefaz(cnpj, c.End_Estado || 'SC');
            if (r.ok && r.ie && r.situacaoIe === 'HABILITADO') {
                await prisma.clienteFiscal.upsert({
                    where: { clienteUuid: c.UUID },
                    create: { clienteUuid: c.UUID, inscricaoEstadual: r.ie },
                    update: { inscricaoEstadual: r.ie }
                });
                await prisma.cliente.update({ where: { UUID: c.UUID }, data: { Indicador_Inscricao_Estadual: 'CONTRIBUINTE' } })
                    .catch(() => {});
                resultados.push({ cliente: c.Nome, ie: r.ie, situacao: r.situacaoIe });
            } else if (r.ok) {
                // Sem IE utilizável (não contribuinte ou IE não habilitada) → nota sai como isento
                await prisma.cliente.update({ where: { UUID: c.UUID }, data: { Indicador_Inscricao_Estadual: 'NAO_CONTRIBUINTE' } })
                    .catch(() => {});
                resultados.push({ cliente: c.Nome, ie: null, motivo: r.ie ? `IE ${r.ie} não habilitada — deixado como não contribuinte` : (r.motivo || 'sem IE (não contribuinte)') });
            } else {
                resultados.push({ cliente: c.Nome, ie: null, motivo: r.motivo || 'consulta indisponível' });
            }
            await new Promise(rr => setTimeout(rr, 500)); // não martelar a SEFAZ
        }
        res.json({ candidatos: clientes.length, resultados });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/clientes-corrigir-ie-nao-habilitada — remove do cadastro as IEs
// informadas (gravadas por engano quando a SEFAZ devolveu situação NÃO habilitada) e marca
// os clientes como NAO_CONTRIBUINTE. Body: { ies: ["256319235", ...] }
router.post('/clientes-corrigir-ie-nao-habilitada', async (req, res) => {
    try {
        const ies = Array.isArray(req.body?.ies) ? req.body.ies.map(v => String(v).replace(/\D/g, '')).filter(Boolean) : [];
        if (!ies.length) return res.status(400).json({ error: 'Informe body.ies (lista de IEs a remover)' });
        const fiscais = await prisma.clienteFiscal.findMany({ where: { inscricaoEstadual: { in: ies } } });
        const resultados = [];
        for (const f of fiscais) {
            await prisma.clienteFiscal.update({ where: { clienteUuid: f.clienteUuid }, data: { inscricaoEstadual: null } });
            await prisma.cliente.update({ where: { UUID: f.clienteUuid }, data: { Indicador_Inscricao_Estadual: 'NAO_CONTRIBUINTE' } })
                .catch(() => {});
            resultados.push({ clienteUuid: f.clienteUuid, ieRemovida: f.inscricaoEstadual });
        }
        res.json({ corrigidos: resultados.length, resultados });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/focus-nfe-marcar-revenda — marca os produtos de REVENDA confirmados
// pelo dono (espetinho frango c/ bacon → CEST 1707900; bolinho de carne). CFOP 5102 na emissão.
router.post('/focus-nfe-marcar-revenda', async (req, res) => {
    try {
        const espetinho = await prisma.produto.updateMany({
            where: { nome: { contains: 'ESPETINHO', mode: 'insensitive' }, AND: { nome: { contains: 'BAC', mode: 'insensitive' } } },
            data: { nfeRevenda: true, nfeCest: '1707900' },
        });
        const bolinho = await prisma.produto.updateMany({
            where: { nome: { contains: 'BOLINHO DE CARNE', mode: 'insensitive' } },
            data: { nfeRevenda: true },
        });
        const marcados = await prisma.produto.findMany({ where: { nfeRevenda: true }, select: { nome: true, nfeCest: true } });
        res.json({ espetinho: espetinho.count, bolinho: bolinho.count, marcados });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/focus-nfe-consultar?ref=...&completa=1 — status de uma emissão na Focus.
router.get('/focus-nfe-consultar', async (req, res) => {
    try {
        const focusNfe = require('../services/focusNfeService');
        if (!req.query.ref) return res.status(400).json({ error: 'Informe ?ref=' });
        const r = await focusNfe.consultar(String(req.query.ref), req.query.completa === '1');
        res.json({ ambiente: focusNfe.ambiente(), ...r });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/focus-nfe-consultar-presas — roda na hora o fallback do webhook:
// consulta na Focus toda nota parada em PROCESSANDO e grava o status real. Só LÊ da Focus
// (nunca reemite). Body opcional: { minutos: 3, maxNotas: 20 }.
router.post('/focus-nfe-consultar-presas', async (req, res) => {
    try {
        const emissao = require('../services/focusNfeEmissaoService');
        const minutos = req.body?.minutos != null ? parseInt(req.body.minutos, 10) : 3;
        const maxNotas = req.body?.maxNotas != null ? parseInt(req.body.maxNotas, 10) : 20;
        res.json(await emissao.consultarPresas({ minutos, maxNotas }));
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/focus-nfe-arquivo?ref=...&qual=danfe|xml|danfe-app — baixa a DANFE (PDF)
// ou o XML de uma nota emitida. `danfe-app` gera a DANFE com o NOSSO gerador (o mesmo layout
// que o app usa hoje para as notas do CA) a partir do XML da Focus.
router.get('/focus-nfe-arquivo', async (req, res) => {
    try {
        const focusNfe = require('../services/focusNfeService');
        if (!req.query.ref) return res.status(400).json({ error: 'Informe ?ref=' });
        const { data } = await focusNfe.consultar(String(req.query.ref));
        const qual = req.query.qual;
        const caminho = qual === 'danfe' ? data.caminho_danfe : data.caminho_xml_nota_fiscal;
        if (!caminho) return res.status(404).json({ error: 'Arquivo ainda não disponível.', statusNota: data.status, data });
        if (qual === 'danfe-app') {
            const xml = (await focusNfe.baixarArquivo(caminho)).toString('utf8');
            const { gerarPDF } = require('@alexssmusica/node-pdf-nfe');
            const path = require('path');
            const fs = require('fs');
            const pathLogo = path.join(__dirname, '../assets/logo-danfe.png');
            const doc = await gerarPDF(xml, fs.existsSync(pathLogo) ? { pathLogo } : {});
            res.setHeader('Content-Type', 'application/pdf');
            doc.pipe(res);
            return;
        }
        const buf = await focusNfe.baixarArquivo(caminho);
        res.setHeader('Content-Type', qual === 'xml' ? 'application/xml' : 'application/pdf');
        res.send(buf);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// ── Integração de WhatsApp (bot da Ana) ───────────────────────────

// GET /api/admin-exec/bot-whatsapp-status — a chave do EasyPanel é aceita? como está a fila?
router.get('/bot-whatsapp-status', async (req, res) => {
    try {
        const botWhatsapp = require('../services/botWhatsappService');
        const [bot, fila] = await Promise.all([
            botWhatsapp.status(),
            prisma.botWhatsappEnvio.groupBy({ by: ['status'], _count: true }),
        ]);
        res.json({ bot, fila: Object.fromEntries(fila.map(f => [f.status, f._count])) });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/bot-whatsapp-testar — manda uma mensagem de teste real.
// Body: { telefone, texto? }. Sempre tipo 'interno' (é teste da equipe, não cliente)
// e referência nova a cada chamada, para poder repetir sem cair na idempotência.
router.post('/bot-whatsapp-testar', async (req, res) => {
    try {
        const botWhatsapp = require('../services/botWhatsappService');
        const { telefone, texto } = req.body || {};
        if (!telefone) return res.status(400).json({ error: 'Informe o telefone.' });

        const r = await botWhatsapp.enviar({
            telefone,
            texto: texto || 'Teste da integração de WhatsApp do sistema Hardt. Se você recebeu isto, está tudo funcionando. ✅',
            tipo: 'interno',
            origem: 'teste-integracao',
            referencia: botWhatsapp.referenciaUnica(`teste-${String(telefone).replace(/\D/g, '')}`),
        });
        res.json(r);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// ── Integração Asaas ──────────────────────────────────────────────

// GET /api/admin-exec/asaas-status — chave configurada? conta responde? webhook token setado?
router.get('/asaas-status', async (req, res) => {
    try {
        const asaasService = require('../services/asaasService');
        const status = await asaasService.statusIntegracao();
        // Diagnóstico seguro da chave (só prefixo + tamanho — detecta corte do "$" pelo EasyPanel)
        const k = process.env.ASAAS_API_KEY || '';
        res.json({
            ...status,
            webhookTokenConfigurado: !!process.env.ASAAS_WEBHOOK_TOKEN,
            chaveDiag: k ? `${k.slice(0, 6)}... (${k.length} caracteres)` : null
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/asaas-registrar-webhook — cria/atualiza o webhook no painel do Asaas
// Body opcional: { url } (padrão: URL pública do app + /api/asaas/webhook)
router.post('/asaas-registrar-webhook', async (req, res) => {
    try {
        const asaasService = require('../services/asaasService');
        // Atenção: o webhook precisa apontar para o domínio do BACKEND (o do frontend serve só o app)
        const url = req.body?.url || 'https://cahardt-hardt-backend.xrqvlq.easypanel.host/api/asaas/webhook';
        const resultado = await asaasService.registrarWebhook(url);
        res.json({ ok: true, url, ...resultado });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/asaas-configurar-conta-ca — acha a conta financeira "ASAAS" no
// Conta Azul e grava o id em app_configs.asaas_conta_financeira_ca_id (baixas do PIX caem nela)
router.post('/asaas-configurar-conta-ca', async (req, res) => {
    try {
        const contas = await contaAzulService.listarContasFinanceiras();
        const alvo = req.body?.nome || 'asaas';
        const conta = contas.find(c => (c.nome || '').toLowerCase().includes(String(alvo).toLowerCase()));
        if (!conta) {
            return res.status(404).json({ ok: false, error: `Nenhuma conta financeira com "${alvo}" no nome.`, contas: contas.map(c => c.nome) });
        }
        await prisma.appConfig.upsert({
            where: { key: 'asaas_conta_financeira_ca_id' },
            create: { key: 'asaas_conta_financeira_ca_id', value: conta.id },
            update: { value: conta.id }
        });
        res.json({ ok: true, contaEscolhida: conta });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/asaas-extrato-sync — dispara a busca do extrato do Asaas para a
// conciliação bancária (o worker roda sozinho a cada 30 min; isto é para diagnóstico/backfill).
// Body opcional: { dias } (padrão 7, máx 90 — usar 90 na primeira carga).
router.post('/asaas-extrato-sync', async (req, res) => {
    try {
        const asaasExtratoService = require('../services/asaasExtratoService');
        const r = await asaasExtratoService.sincronizar({ dias: Number(req.body?.dias) || 7 });
        res.status(r.ok ? 200 : 400).json(r);
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/asaas-corrigir-baixa-entrega — conserta o caso "PIX de entrega
// recebido no Asaas mas parcela aberta" (Caixa só trocou a forma no CA, sem baixar).
// Body: { paymentId } (ex.: pay_3x25fglydot6ist0). Vincula a cobrança à parcela aberta
// de valor compatível e roda a baixa padrão (app: ledger na conta Asaas; CA: baixa na
// conta Asaas, PIX). Idempotente — reprocessar não duplica (flags baixaAppOk/baixaCaOk).
router.post('/asaas-corrigir-baixa-entrega', async (req, res) => {
    try {
        const paymentId = String(req.body?.paymentId || '').trim();
        if (!paymentId) return res.status(400).json({ error: 'Informe paymentId.' });

        const cobranca = await prisma.cobrancaAsaas.findUnique({ where: { asaasPaymentId: paymentId } });
        if (!cobranca) return res.status(404).json({ error: 'Cobrança não encontrada no app.' });
        if (cobranca.status !== 'RECEBIDO') return res.status(400).json({ error: `Cobrança está ${cobranca.status} — só corrijo cobrança RECEBIDA.` });
        if (!cobranca.pedidoId) return res.status(400).json({ error: 'Cobrança sem pedido vinculado.' });

        // Vincula a parcela aberta de valor compatível (se ainda não vinculada)
        if (!cobranca.parcelaId) {
            const conta = await prisma.contaReceber.findFirst({
                where: { pedidoId: cobranca.pedidoId },
                include: { parcelas: { orderBy: { numeroParcela: 'asc' } } }
            });
            if (!conta) return res.status(400).json({ error: 'Pedido sem conta a receber no app.' });
            const valorCob = Number(cobranca.valorRecebido ?? cobranca.valor);
            const abertas = conta.parcelas.filter(p => ['PENDENTE', 'VENCIDO', 'PARCIAL'].includes(p.status));
            const alvo = abertas.find(p => Math.abs(Number(p.valor) - Number(p.valorPago || 0) - valorCob) <= 0.01) || (abertas.length === 1 ? abertas[0] : null);
            if (!alvo) return res.status(400).json({ error: 'Nenhuma parcela aberta com valor compatível (ambíguo — corrigir à mão).', parcelas: conta.parcelas.map(p => ({ n: p.numeroParcela, valor: p.valor, status: p.status })) });
            await prisma.cobrancaAsaas.update({ where: { id: cobranca.id }, data: { parcelaId: alvo.id } });
        }

        const asaasBaixaService = require('../services/asaasBaixaService');
        const r = await asaasBaixaService.registrarBaixa(cobranca.id);
        res.json({ ok: r.erros.length === 0, ...r });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/asaas-reprocessar-baixas — cobranças RECEBIDAS com baixa pendente (app ou CA)
router.post('/asaas-reprocessar-baixas', async (req, res) => {
    try {
        const asaasBaixaService = require('../services/asaasBaixaService');
        const resultados = await asaasBaixaService.reprocessarPendentes();
        res.json({ ok: true, total: resultados.length, resultados });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/backfill-contas-receber — cria a conta a receber de pedidos
// enviados que ficaram sem (bug do fluxo ABERTO→ENVIAR, ex.: pedidos do Site Congelados).
// Faturados no CA: parcelas espelham as do CA (vencimento/valor oficiais).
// Especiais sem venda no CA: 1 parcela com o total, vencendo na data da venda.
// Body opcional: { numeros: [2035, ...] } para limitar; { dryRun: true } só lista.
router.post('/backfill-contas-receber', async (req, res) => {
    try {
        const numeros = (req.body?.numeros || []).map(n => parseInt(n, 10)).filter(Boolean);
        const dryRun = !!req.body?.dryRun;
        const pedidos = await prisma.pedido.findMany({
            where: {
                bonificacao: false,
                statusEnvio: { in: ['ENVIAR', 'RECEBIDO', 'SINCRONIZANDO'] },
                contaReceber: null,
                ...(numeros.length ? { numero: { in: numeros } } : {})
            },
            include: {
                cliente: { select: { UUID: true } },
                itens: { select: { valor: true, quantidade: true } }
            }
        });

        const resultados = [];
        for (const p of pedidos) {
            const item = { numero: p.numero, especial: p.especial, pedidoId: p.id };
            try {
                const totalItens = Math.round(p.itens.reduce((s, i) => s + Number(i.valor) * Number(i.quantidade), 0) * 100) / 100;
                let parcelasData = null;

                if (p.idVendaContaAzul && p.cliente?.UUID) {
                    // Fonte oficial: parcelas da venda no CA — espelha vencimento, valor E status
                    // (parcela já RECEBIDA no CA entra como PAGO aqui; senão criaria inadimplência falsa)
                    const dataVendaStr = new Date(p.dataVenda).toISOString().split('T')[0];
                    const parcelasCA = await contaAzulService.encontrarParcelasDeVenda(p.cliente.UUID, p.idVendaContaAzul, dataVendaStr);
                    if (parcelasCA?.length) {
                        parcelasData = parcelasCA
                            .sort((a, b) => new Date(a.data_vencimento) - new Date(b.data_vencimento))
                            .map((pc, i) => {
                                const valor = Math.round(Number(pc.valor_composicao?.valor_bruto ?? pc.valor ?? 0) * 100) / 100;
                                const pagaNoCA = pc.status === 'RECEBIDO';
                                return {
                                    numeroParcela: i + 1,
                                    valor,
                                    dataVencimento: new Date(pc.data_vencimento),
                                    ...(pagaNoCA ? {
                                        status: 'PAGO',
                                        valorPago: valor,
                                        dataPagamento: pc.data_quitacao ? new Date(pc.data_quitacao) : new Date(pc.data_vencimento),
                                        observacao: 'Baixa espelhada do Conta Azul (backfill de conta a receber).'
                                    } : {})
                                };
                            });
                    }
                }
                if (!parcelasData) {
                    // Sem venda no CA (ex.: especial): 1 parcela com o total do pedido
                    parcelasData = [{ numeroParcela: 1, valor: totalItens, dataVencimento: new Date(p.dataVenda) }];
                }

                const valorTotal = Math.round(parcelasData.reduce((s, x) => s + x.valor, 0) * 100) / 100;
                const pagas = parcelasData.filter(x => x.status === 'PAGO').length;
                const statusConta = pagas === parcelasData.length ? 'QUITADO' : (pagas > 0 ? 'PARCIAL' : 'ABERTO');
                item.parcelas = parcelasData.map(x => ({ valor: x.valor, venc: x.dataVencimento.toISOString().split('T')[0], status: x.status || 'PENDENTE' }));
                item.valorTotal = valorTotal;
                item.statusConta = statusConta;

                if (!dryRun) {
                    await prisma.contaReceber.create({
                        data: {
                            pedidoId: p.id,
                            clienteId: p.clienteId,
                            origem: p.especial ? 'ESPECIAL' : 'FATURADO_CA',
                            valorTotal,
                            status: statusConta,
                            parcelas: { create: parcelasData }
                        }
                    });
                    item.criada = true;
                }
            } catch (e) {
                item.erro = e.message;
            }
            resultados.push(item);
        }
        res.json({ ok: true, dryRun, total: resultados.length, resultados });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-nota-fiscal?idVenda=... — resposta crua da API de notas fiscais do CA
// (investigação: a API devolve link de DANFE PDF/XML?)
router.get('/diag-nota-fiscal', async (req, res) => {
    try {
        // `qs` cru para experimentar formatos (ex.: ?qs=pagina=1%26tamanho_pagina=5).
        // `path` opcional para variar o recurso (ex.: notas-fiscais/{id}/pdf).
        const path = req.query.path || 'notas-fiscais';
        let qs = req.query.qs;
        if (!qs) {
            const hoje = new Date();
            const antes = new Date(hoje.getTime() - 30 * 24 * 3600 * 1000);
            qs = `pagina=1&tamanho_pagina=5&data_inicial=${antes.toISOString().split('T')[0]}&data_final=${hoje.toISOString().split('T')[0]}`;
        }
        const url = `https://api-v2.contaazul.com/v1/${path}${qs ? `?${qs}` : ''}`;
        const response = await contaAzulService._axiosGet(url, 'NOTA_FISCAL_DIAG');
        res.json({ url, data: response.data });
    } catch (e) {
        res.status(500).json({ error: e.message, detalhe: e.response?.data || null, status: e.response?.status || null });
    }
});

// GET /api/admin-exec/diag-danfe?numero=2028 — testa o fluxo completo da DANFE de um pedido
router.get('/diag-danfe', async (req, res) => {
    try {
        const numero = parseInt(req.query.numero, 10);
        if (!numero) return res.status(400).json({ error: 'Informe ?numero=' });
        const pedido = await prisma.pedido.findFirst({ where: { numero, especial: false, bonificacao: false } });
        if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.' });
        const pedidoController = require('../controllers/pedidoController');
        const nota = await pedidoController._localizarNotaFiscal(pedido);
        const xml = await contaAzulService.buscarXmlNotaFiscal(nota.chave_acesso);
        const { gerarPDF } = require('@alexssmusica/node-pdf-nfe');
        const path = require('path');
        const fs = require('fs');
        const pathLogo = path.join(__dirname, '../assets/logo-danfe.png');
        const doc = await gerarPDF(xml, fs.existsSync(pathLogo) ? { pathLogo } : {});
        // ?pdf=1 → devolve o PDF em si (conferência visual); senão devolve o resumo JSON
        if (req.query.pdf === '1') {
            res.setHeader('Content-Type', 'application/pdf');
            doc.pipe(res);
            return;
        }
        const chunks = [];
        doc.on('data', c => chunks.push(c));
        doc.on('end', () => res.json({
            ok: true,
            numeroNota: nota.numero_nota,
            chave: nota.chave_acesso,
            cache: !!nota.cache,
            xmlBytes: xml.length,
            pdfBytes: Buffer.concat(chunks).length
        }));
    } catch (e) {
        res.status(e.statusCode || 500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/danfe-limpar-cache — apaga as DANFEs do cache em disco para
// serem regeradas com o layout atual na próxima impressão (a NF-e em si não muda).
// Body opcional: { chave: '4226...' } limpa só uma; sem body limpa todas.
router.post('/danfe-limpar-cache', async (req, res) => {
    try {
        const fs = require('fs');
        const path = require('path');
        const dir = path.join(__dirname, '../uploads/cache-fiscal');
        if (!fs.existsSync(dir)) return res.json({ ok: true, removidos: [] });
        const chave = (req.body?.chave || '').replace(/\D/g, '');
        const alvos = fs.readdirSync(dir).filter(n =>
            chave ? n === `danfe-${chave}.pdf` : /^danfe-.*\.pdf$/.test(n));
        for (const n of alvos) fs.unlinkSync(path.join(dir, n));
        res.json({ ok: true, removidos: alvos });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/asaas-verificar-vencidos-ca — para cada boleto Asaas VENCIDO
// e ainda PENDENTE, confere a parcela correspondente no Conta Azul. Se estiver
// quitada lá e body { aplicar: true }, roda o sync da conta (aplica a baixa local
// e cancela o boleto no Asaas na sequência). Sequencial — não martela o CA.
router.post('/asaas-verificar-vencidos-ca', async (req, res) => {
    try {
        const aplicar = !!req.body?.aplicar;
        const hoje = new Date();
        const cobs = await prisma.cobrancaAsaas.findMany({
            where: { tipo: 'BOLETO', status: 'PENDENTE', vencimento: { lt: hoje }, parcelaId: { not: null } },
            include: {
                parcela: { select: { id: true, numeroParcela: true, status: true, contaReceberId: true } },
                pedido: { select: { numero: true, idVendaContaAzul: true, dataVenda: true } },
                cliente: { select: { UUID: true, Nome: true } }
            },
            orderBy: { vencimento: 'asc' }
        });
        const PAGO_CA = ['RECEBIDO', 'RECEBIDO_PARCIAL', 'QUITADO', 'QUITADO_PARCIAL', 'ACQUITTED', 'PAID'];
        const contasReceberSyncService = require('../services/contasReceberSyncService');
        const resultados = [];
        for (const cob of cobs) {
            const item = {
                pedido: cob.pedido?.numero || null,
                cliente: cob.cliente?.Nome || null,
                parcela: cob.parcela?.numeroParcela,
                valor: Number(cob.valor),
                vencimento: cob.vencimento?.toISOString?.().split('T')[0],
                statusLocal: cob.parcela?.status
            };
            try {
                if (!cob.pedido?.idVendaContaAzul) {
                    item.statusCA = 'SEM_VENDA_CA';
                } else {
                    const dataVendaStr = new Date(cob.pedido.dataVenda).toISOString().split('T')[0];
                    const parcelasCA = await contaAzulService.encontrarParcelasDeVenda(cob.cliente.UUID, cob.pedido.idVendaContaAzul, dataVendaStr);
                    const caPar = (parcelasCA || []).find(p => (p.numero_parcela || 1) === (cob.parcela?.numeroParcela || 1)) || (parcelasCA || [])[0];
                    item.statusCA = caPar?.status || 'NAO_ENCONTRADA';
                    item.quitadaNoCA = PAGO_CA.includes(caPar?.status);
                    if (item.quitadaNoCA && aplicar && cob.parcela?.contaReceberId) {
                        const r = await contasReceberSyncService.sincronizarConta(cob.parcela.contaReceberId);
                        item.baixasAplicadas = r.aplicadas;
                        const depois = await prisma.cobrancaAsaas.findUnique({ where: { id: cob.id }, select: { status: true } });
                        item.boletoAgora = depois?.status;
                    }
                }
            } catch (e) {
                item.erro = e.message;
            }
            resultados.push(item);
        }
        const quitadasCA = resultados.filter(r => r.quitadaNoCA).length;
        res.json({ ok: true, aplicar, total: resultados.length, quitadasNoCA: quitadasCA, resultados });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/asaas-quitar-residuo-ca — acha parcelas no CA que ficaram com
// resíduo de CENTAVOS "Em Aberto" após a baixa automática do Asaas (boleto de 341,20
// contra parcela de 341,21 — arredondamento diferente na divisão das parcelas) e,
// com body { aplicar: true }, quita o resíduo lá com uma baixa de desconto.
// Sem aplicar = só lista (dry-run). Sequencial com pausa — não martela o CA.
router.post('/asaas-quitar-residuo-ca', async (req, res) => {
    try {
        const aplicar = !!req.body?.aplicar;
        const dias = Number(req.body?.dias) || 90;
        const desde = new Date(); desde.setDate(desde.getDate() - dias);
        const cobs = await prisma.cobrancaAsaas.findMany({
            where: {
                status: 'RECEBIDO',
                baixaCaOk: true,
                parcelaId: { not: null },
                recebidoEm: { gte: desde },
                ...(req.body?.pedido ? { pedido: { numero: Number(req.body.pedido) } } : {})
            },
            include: {
                parcela: { select: { numeroParcela: true, dataVencimento: true } },
                pedido: { select: { numero: true, idVendaContaAzul: true, dataVenda: true } },
                cliente: { select: { UUID: true, Nome: true } }
            },
            orderBy: { recebidoEm: 'desc' },
            take: 60
        });
        const cfg = await prisma.appConfig.findUnique({ where: { key: 'asaas_conta_financeira_ca_id' } });
        const contaCaId = cfg?.value || null;
        const resultados = [];
        for (const cob of cobs) {
            if (!cob.pedido?.idVendaContaAzul || !cob.cliente?.UUID) continue;
            if (resultados.length > 0) await new Promise(r => setTimeout(r, 2000));
            const item = {
                pedido: cob.pedido.numero,
                cliente: cob.cliente.Nome,
                parcela: cob.parcela?.numeroParcela,
                valorBoleto: Number(cob.valorRecebido ?? cob.valor),
                paymentId: cob.asaasPaymentId
            };
            try {
                const dataVendaStr = new Date(cob.pedido.dataVenda).toISOString().split('T')[0];
                const parcelasCA = await contaAzulService.encontrarParcelasDeVenda(
                    cob.cliente.UUID, cob.pedido.idVendaContaAzul, dataVendaStr
                );
                const vencLocal = cob.parcela?.dataVencimento ? new Date(cob.parcela.dataVencimento).toISOString().split('T')[0] : null;
                const caPar = (parcelasCA || []).find(p => (p.numero_parcela || 0) === cob.parcela?.numeroParcela)
                    || (parcelasCA || []).find(p => p.data_vencimento === vencLocal)
                    || ((parcelasCA || []).length === 1 ? parcelasCA[0] : null);
                if (!caPar) { item.resultado = 'PARCELA_CA_NAO_ENCONTRADA'; resultados.push(item); continue; }

                const nominalCA = Number(caPar?.valor_composicao?.valor_bruto || 0);
                const pagoCA = Number(caPar?.valor_pago || 0);
                const residuo = Math.round((nominalCA - pagoCA) * 100) / 100;
                item.nominalCA = nominalCA; item.pagoCA = pagoCA; item.residuo = residuo;

                if (!(pagoCA > 0 && residuo > 0 && residuo <= 0.05)) {
                    item.resultado = residuo <= 0 ? 'OK_QUITADA' : 'RESIDUO_GRANDE_NAO_MEXER';
                    resultados.push(item); continue;
                }
                if (!aplicar) { item.resultado = 'RESIDUO_ENCONTRADO (dry-run)'; resultados.push(item); continue; }
                if (!contaCaId) throw new Error('asaas_conta_financeira_ca_id não configurada');

                await contaAzulService.criarBaixa(caPar.id, {
                    data_pagamento: new Date(cob.recebidoEm || Date.now()).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }),
                    composicao_valor: { valor_bruto: residuo, multa: 0, juros: 0, desconto: residuo, taxa: 0 },
                    conta_financeira: contaCaId,
                    metodo_pagamento: cob.tipo === 'BOLETO' ? 'BOLETO_BANCARIO' : 'PIX_PAGAMENTO_INSTANTANEO',
                    observacao: `Resíduo de arredondamento quitado como desconto (${cob.asaasPaymentId})`
                });
                item.resultado = 'RESIDUO_QUITADO';
            } catch (e) {
                item.erro = e.response?.data ? JSON.stringify(e.response.data) : e.message;
            }
            resultados.push(item);
        }
        const comResiduo = resultados.filter(r => (r.resultado || '').startsWith('RESIDUO')).length;
        res.json({ ok: true, aplicar, analisadas: resultados.length, comResiduo, resultados });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/asaas-cancelar-boletos-quitados — cancela no Asaas os boletos
// PENDENTES cuja parcela já está PAGA/CANCELADA no app (cliente pagou por outro meio,
// ex.: boleto antigo do CA). Body: { dryRun: true } só lista, sem cancelar.
router.post('/asaas-cancelar-boletos-quitados', async (req, res) => {
    try {
        const dryRun = !!req.body?.dryRun;
        const orfas = await prisma.cobrancaAsaas.findMany({
            where: {
                status: { in: ['PENDENTE', 'EXPIRADO'] }, // EXPIRADO = boleto vencido, ainda pagável no Asaas
                parcelaId: { not: null },
                parcela: { status: { in: ['PAGO', 'CANCELADO'] } }
            },
            include: {
                parcela: { select: { status: true, numeroParcela: true, valorPago: true } },
                pedido: { select: { numero: true } },
                cliente: { select: { Nome: true } }
            }
        });
        const asaasService = require('../services/asaasService');
        const resultados = [];
        for (const cob of orfas) {
            const item = {
                pedido: cob.pedido?.numero || null,
                cliente: cob.cliente?.Nome || null,
                tipo: cob.tipo,
                valor: Number(cob.valor),
                parcela: cob.parcela?.numeroParcela,
                statusParcela: cob.parcela?.status,
                paymentId: cob.asaasPaymentId
            };
            if (!dryRun) {
                const r = await asaasService.cancelarCobrancasDaParcela(cob.parcelaId, 'faxina: parcela já quitada no app/CA');
                item.cancelada = r.canceladas > 0;
                if (r.erros?.length) item.erro = r.erros.map(x => x.erro).join('; ');
            }
            resultados.push(item);
        }
        res.json({ ok: true, dryRun, total: resultados.length, resultados });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/asaas-cancelar-qr-pedido-quitado — FAXINA do QR PIX de ENTREGA.
// A faxina de cima só enxerga cobrança COM parcela; o PIX do motorista nasce com
// `parcelaId: null` (a baixa dele acontece no Caixa), então ficava de fora: título
// quitado por fora do QR (chave PIX/dinheiro) e o QR vivo no Asaas por até 12 meses —
// o cliente ainda pode pagar de novo (caso real: pedido #2887).
// Body: { dryRun: true } só lista, sem cancelar. Filtra `ambiente` de propósito
// (sandbox e produção convivem na mesma tabela).
router.post('/asaas-cancelar-qr-pedido-quitado', async (req, res) => {
    try {
        const dryRun = !!req.body?.dryRun;
        const asaasService = require('../services/asaasService');
        const abertas = await prisma.cobrancaAsaas.findMany({
            where: {
                status: { in: ['PENDENTE', 'EXPIRADO'] }, // EXPIRADO = vencido, ainda pagável no Asaas
                ambiente: asaasService.AMBIENTE,
                parcelaId: null,                          // PIX de entrega (sem parcela)
                pedido: { contaReceber: { status: 'QUITADO' } }
            },
            include: {
                pedido: { select: { id: true, numero: true, especial: true, baixaCaRealizada: true } },
                cliente: { select: { Nome: true } }
            },
            orderBy: { createdAt: 'desc' }
        });

        // Uma passada POR PEDIDO: cancelarCobrancasDoPedido já varre todas as cobranças
        // abertas daquele pedido, então chamar por cobrança repetiria trabalho.
        const porPedido = new Map();
        for (const cob of abertas) {
            if (!cob.pedidoId) continue;
            if (!porPedido.has(cob.pedidoId)) porPedido.set(cob.pedidoId, []);
            porPedido.get(cob.pedidoId).push(cob);
        }

        const resultados = [];
        for (const [pedidoId, cobs] of porPedido) {
            const item = {
                pedido: cobs[0].pedido?.numero || null,
                especial: !!cobs[0].pedido?.especial,
                cliente: cobs[0].cliente?.Nome || null,
                cobrancas: cobs.map(c => ({
                    paymentId: c.asaasPaymentId, tipo: c.tipo, status: c.status,
                    valor: Number(c.valor), criadaEm: c.createdAt
                }))
            };
            if (!dryRun) {
                const r = await asaasService.cancelarCobrancasDoPedido(pedidoId, 'faxina: título do pedido já quitado');
                item.canceladas = r.canceladas;
                if (r.erros?.length) item.erro = r.erros.map(x => x.erro).join('; ');
            }
            resultados.push(item);
        }
        res.json({
            ok: true, dryRun, ambiente: asaasService.AMBIENTE,
            pedidos: resultados.length, cobrancas: abertas.length, resultados
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-asaas-faxina — SOMENTE LEITURA. Estado da faxina automática
// (services/asaasFaxinaService.js): última execução (app_configs.asaas_faxina_ultima), o que é
// elegível agora, o que está em espera (backoff em memória — zera a cada deploy) e as cobranças
// IGNORADAS por terem sido criadas depois da quitação.
router.get('/diag-asaas-faxina', async (req, res) => {
    try {
        const asaasService = require('../services/asaasService');
        const faxina = require('../services/asaasFaxinaService');
        const [ultima, busca] = await Promise.all([
            prisma.appConfig.findUnique({ where: { key: faxina.CHAVE_RESUMO } }),
            faxina.buscarElegiveis({ agora: new Date() })
        ]);
        const desligada = process.env.ASAAS_FAXINA_DESLIGADA === '1';
        res.json({
            ok: true,
            ambiente: asaasService.AMBIENTE,
            asaasConfigurado: asaasService.configurado(),
            ambienteLocal: require('../services/backupService').ambienteLocal(),
            desligadaPorEnv: desligada,
            ultimaExecucao: ultima?.value || null,
            elegiveisAgora: busca.elegiveis.length,
            elegiveis: busca.elegiveis,
            emCarencia: busca.emCarencia.length,
            ignoradaPorSerPosterior: busca.ignoradaPorSerPosterior,
            emBackoff: faxina.estadoBackoff()
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-asaas-qr-vivos?limit=100&conferirAsaas=1 — SOMENTE LEITURA.
// Lista TODA cobrança Asaas ainda aberta (PENDENTE/EXPIRADO) do ambiente atual, com o
// estado do pedido e da conta a receber. SEM filtro `especial: false` de propósito: a
// varredura anterior não enxergava os especiais e era justamente ali que sobrava QR vivo.
// `deveriaEstarMorta` = a conta do pedido já está QUITADA (mesma regra do cancelamento).
// Com ?conferirAsaas=1 confere cada uma direto na API do Asaas (teto de linhas).
router.get('/diag-asaas-qr-vivos', async (req, res) => {
    try {
        const asaasService = require('../services/asaasService');
        const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
        const conferirAsaas = req.query.conferirAsaas === '1';
        const TETO_CONFERE = 40; // cada linha é uma chamada de rede ao Asaas

        const abertas = await prisma.cobrancaAsaas.findMany({
            where: { status: { in: ['PENDENTE', 'EXPIRADO'] }, ambiente: asaasService.AMBIENTE },
            include: {
                cliente: { select: { Nome: true } },
                pedido: {
                    select: {
                        numero: true, especial: true, baixaCaRealizada: true,
                        contaReceber: { select: { status: true } }
                    }
                },
                parcela: { select: { numeroParcela: true, status: true } }
            },
            orderBy: { createdAt: 'desc' },
            take: limit
        });

        const linhas = abertas.map(c => {
            const statusConta = c.pedido?.contaReceber?.status || null;
            return {
                paymentId: c.asaasPaymentId,
                tipo: c.tipo,
                statusApp: c.status,
                valor: Number(c.valor),
                criadaEm: c.createdAt,
                vencimento: c.vencimento?.toISOString?.().split('T')[0] || null,
                cliente: c.cliente?.Nome || null,
                pedido: c.pedido?.numero || null,
                especial: c.pedido ? !!c.pedido.especial : null,
                baixaCaRealizada: c.pedido ? !!c.pedido.baixaCaRealizada : null,
                parcelaId: c.parcelaId,
                parcela: c.parcela ? { n: c.parcela.numeroParcela, status: c.parcela.status } : null,
                statusConta,
                // Conta quitada (ou parcela PAGO/CANCELADO) + cobrança aberta = dinheiro podendo entrar duas vezes
                deveriaEstarMorta: statusConta === 'QUITADO' || ['PAGO', 'CANCELADO'].includes(c.parcela?.status)
            };
        });

        if (conferirAsaas) {
            let key = process.env.ASAAS_API_KEY || '';
            if (key.startsWith('aact_')) key = '$' + key;
            if (!key) {
                linhas.forEach(l => { l.erroAsaas = 'ASAAS_API_KEY não configurada neste servidor'; });
            } else {
                const axios = require('axios');
                const asaasHttp = axios.create({
                    baseURL: key.includes('hmlg') ? 'https://api-sandbox.asaas.com/v3' : 'https://api.asaas.com/v3',
                    timeout: 20000,
                    headers: { access_token: key, 'User-Agent': 'CA-Hardt-App' }
                });
                // As "deveriam estar mortas" primeiro — são as que interessam no teto
                const ordem = [...linhas].sort((a, b) => (b.deveriaEstarMorta === true) - (a.deveriaEstarMorta === true));
                for (const l of ordem.slice(0, TETO_CONFERE)) {
                    try {
                        const r = await asaasHttp.get(`/payments/${l.paymentId}`);
                        l.noAsaas = {
                            status: r.data?.status, deletado: !!r.data?.deleted,
                            valor: r.data?.value, vencimento: r.data?.dueDate
                        };
                        // Viva de verdade lá = ainda dá para o cliente pagar
                        l.vivaNoAsaas = !r.data?.deleted && ['PENDING', 'OVERDUE', 'AWAITING_RISK_ANALYSIS'].includes(r.data?.status);
                    } catch (e) {
                        l.erroAsaas = e.response?.status === 404
                            ? 'não existe mais no Asaas (404)'
                            : (e.response?.data?.errors?.[0]?.description || e.message);
                    }
                }
            }
        }

        res.json({
            ok: true,
            ambiente: asaasService.AMBIENTE,
            asaasConfigurado: !!process.env.ASAAS_API_KEY,
            total: linhas.length,
            limite: limit,
            conferidasNoAsaas: conferirAsaas ? Math.min(linhas.length, TETO_CONFERE) : 0,
            deveriamEstarMortas: linhas.filter(l => l.deveriaEstarMorta).length,
            linhas
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-parcela-venda?numero=2034 — parcela CA de uma VENDA (contas a receber):
// mostra todos os campos do detalhe (nome do campo da conta financeira, versao, vencimento)
// + dados locais do pedido/parcelas para comparar vencimentos.
router.get('/diag-parcela-venda', async (req, res) => {
    try {
        const numero = parseInt(req.query.numero, 10);
        if (!numero) return res.status(400).json({ error: 'Informe ?numero=' });
        const pedido = await prisma.pedido.findFirst({
            where: { numero, especial: false, bonificacao: false },
            include: {
                cliente: { select: { UUID: true, Nome: true } },
                contaReceber: { include: { parcelas: { orderBy: { numeroParcela: 'asc' } } } }
            }
        });
        if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.' });

        const dataVendaStr = new Date(pedido.dataVenda).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
        let parcelasCA = [];
        let detalhe = null;
        if (pedido.idVendaContaAzul) {
            parcelasCA = await contaAzulService.encontrarParcelasDeVenda(pedido.cliente.UUID, pedido.idVendaContaAzul, dataVendaStr);
            if (parcelasCA[0]?.id) {
                try { detalhe = await contaAzulService.buscarParcelaDetalhe(parcelasCA[0].id); } catch (e) { detalhe = { erro: e.message }; }
            }
        }
        res.json({
            pedidoLocal: {
                numero: pedido.numero,
                dataVenda: pedido.dataVenda,
                nomeCondicaoPagamento: pedido.nomeCondicaoPagamento,
                tipoPagamento: pedido.tipoPagamento,
                primeiroVencimento: pedido.primeiroVencimento,
                intervaloDias: pedido.intervaloDias,
                idContaFinanceira: pedido.idContaFinanceira,
                situacaoCA: pedido.situacaoCA
            },
            parcelasLocais: (pedido.contaReceber?.parcelas || []).map(p => ({ n: p.numeroParcela, venc: p.dataVencimento, status: p.status, valor: p.valor })),
            parcelasCA: parcelasCA.map(p => ({ id: p.id, n: p.numero_parcela, venc: p.data_vencimento, status: p.status })),
            detalheParcelaCA: detalhe
        });
    } catch (e) {
        res.status(500).json({ error: e.message, detalhe: e.response?.data || null });
    }
});

// POST /api/admin-exec/asaas-reprocessar-estorno — força o tratamento de estorno de
// uma cobrança (webhook antigo/perdido). Body: { paymentId } ou { cobrancaId }.
// registrarEstorno é idempotente: se não há baixa, só normaliza o status + gera o aviso.
router.post('/asaas-reprocessar-estorno', async (req, res) => {
    try {
        const { paymentId, cobrancaId } = req.body || {};
        const cobranca = cobrancaId
            ? await prisma.cobrancaAsaas.findUnique({ where: { id: cobrancaId } })
            : await prisma.cobrancaAsaas.findUnique({ where: { asaasPaymentId: paymentId } });
        if (!cobranca) return res.status(404).json({ error: 'Cobrança não encontrada.' });
        const asaasBaixaService = require('../services/asaasBaixaService');
        const resultado = await asaasBaixaService.registrarEstorno(cobranca.id);
        const depois = await prisma.cobrancaAsaas.findUnique({ where: { id: cobranca.id } });
        res.json({ ok: true, statusAntes: cobranca.status, statusDepois: depois.status, resultado });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-cobrancas-ca?limite=8 — varre pedidos de BOLETO faturados e
// mostra as solicitações de cobrança do CA (url/tipo/status) + o content-type da URL
// (para saber se o boleto do CA é PDF mergeável na impressão em lote).
router.get('/diag-cobrancas-ca', async (req, res) => {
    try {
        const axios = require('axios');
        const limite = Math.min(parseInt(req.query.limite, 10) || 8, 20);
        const pedidos = await prisma.pedido.findMany({
            where: {
                especial: false, bonificacao: false,
                tipoPagamento: 'BOLETO_BANCARIO',
                idVendaContaAzul: { not: null },
                situacaoCA: 'FATURADO'
            },
            orderBy: { createdAt: 'desc' },
            take: limite,
            include: { cliente: { select: { UUID: true, Nome: true } } }
        });

        const saida = [];
        for (const p of pedidos) {
            const dataVendaStr = new Date(p.dataVenda).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
            try {
                const parcelas = await contaAzulService.encontrarParcelasDeVenda(p.cliente.UUID, p.idVendaContaAzul, dataVendaStr);
                const cobs = [];
                for (const par of (parcelas || [])) {
                    for (const c of (par.solicitacoes_cobrancas || [])) {
                        let contentType = null, bytes = null;
                        if (c.url && req.query.testarUrl === '1') {
                            try {
                                const r = await axios.get(c.url, { responseType: 'arraybuffer', timeout: 20000, maxRedirects: 5 });
                                contentType = r.headers['content-type'];
                                bytes = r.data?.length || null;
                            } catch (e) { contentType = `ERRO: ${e.message}`; }
                        }
                        cobs.push({
                            parcela: par.numero_parcela, statusParcela: par.status,
                            tipo: c.tipo_solicitacao_cobranca || c.tipo || null,
                            status: c.status || null,
                            url: c.url || null,
                            _chaves: Object.keys(c || {}),
                            contentType, bytes
                        });
                    }
                }
                saida.push({ numero: p.numero, parcelasCA: (parcelas || []).length, cobrancas: cobs });
            } catch (e) {
                saida.push({ numero: p.numero, erro: e.message });
            }
        }
        res.json({ total: saida.length, pedidos: saida });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/diag-checar-lote — roda a MESMA checagem da impressão em lote
// (consulta o CA e classifica os boletos). Body: { numeros: [2027, 2025] }
router.post('/diag-checar-lote', async (req, res) => {
    try {
        const numeros = (req.body?.numeros || []).map(n => parseInt(n, 10)).filter(Boolean);
        if (!numeros.length) return res.status(400).json({ error: 'Informe numeros: [..]' });
        const pedidos = await prisma.pedido.findMany({
            where: { numero: { in: numeros }, especial: false, bonificacao: false },
            select: { id: true, numero: true }
        });
        const impressaoLoteService = require('../services/impressaoLoteService');
        const itens = await impressaoLoteService.checar(pedidos.map(p => p.id));
        res.json({ itens });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/diag-parcela-patch — testa PATCH numa parcela CA (ex.: trocar conta financeira)
// Body: { parcelaId, payload } — versao atual é buscada automaticamente
router.post('/diag-parcela-patch', async (req, res) => {
    try {
        const { parcelaId, payload } = req.body || {};
        if (!parcelaId || !payload) return res.status(400).json({ error: 'Informe parcelaId e payload.' });
        const antes = await contaAzulService.buscarParcelaDetalhe(parcelaId);
        const patch = { versao: antes.versao, ...payload };
        await contaAzulService.atualizarParcela(parcelaId, patch);
        const depois = await contaAzulService.buscarParcelaDetalhe(parcelaId);
        res.json({
            ok: true,
            patchEnviado: patch,
            contaAntes: antes.conta_financeira?.nome || null,
            contaDepois: depois.conta_financeira?.nome || null,
            metodoDepois: depois.metodo_pagamento,
            vencimentoDepois: depois.data_vencimento
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message, detalhe: e.response?.data || null });
    }
});

// GET /api/admin-exec/asaas-cobrancas — últimas cobranças (diagnóstico)
router.get('/asaas-cobrancas', async (req, res) => {
    try {
        // ?pedidoNumero=2041 filtra por pedido; nesse caso devolve também a conta/parcelas
        const numero = parseInt(req.query.pedidoNumero, 10) || null;
        const cobrancas = await prisma.cobrancaAsaas.findMany({
            where: numero ? { pedido: { numero, especial: false, bonificacao: false } } : {},
            orderBy: { createdAt: 'desc' },
            take: 20,
            include: { cliente: { select: { Nome: true } }, pedido: { select: { numero: true } } }
        });
        let conta = null;
        if (numero) {
            conta = await prisma.contaReceber.findFirst({
                where: { pedido: { numero, especial: false, bonificacao: false } },
                include: { parcelas: true, pedido: { select: { numero: true, baixaCaRealizada: true, situacaoCA: true } } }
            });
        }
        const eventos = numero ? [] : await prisma.asaasWebhookEvento.findMany({ orderBy: { createdAt: 'desc' }, take: 10 });
        res.json({ cobrancas, conta, eventos });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/diag-asaas-cliente?nome=CLARA — compara as cobranças de um
// cliente no ASAAS com as registradas no app. Aponta órfãs (existem só no Asaas —
// ex.: 2ª via emitida em duplicidade) e o estado das parcelas locais.
router.get('/diag-asaas-cliente', async (req, res) => {
    try {
        const nome = (req.query.nome || '').trim();
        if (!nome) return res.status(400).json({ error: 'Informe ?nome=' });
        const asaasService = require('../services/asaasService');
        const axios = require('axios');
        let key = process.env.ASAAS_API_KEY || '';
        if (key.startsWith('aact_')) key = '$' + key;
        const asaasHttp = axios.create({
            baseURL: key.includes('hmlg') ? 'https://api-sandbox.asaas.com/v3' : 'https://api.asaas.com/v3',
            timeout: 20000,
            headers: { access_token: key, 'User-Agent': 'CA-Hardt-App' }
        });

        const clientes = await prisma.cliente.findMany({
            where: { OR: [{ Nome: { contains: nome, mode: 'insensitive' } }, { NomeFantasia: { contains: nome, mode: 'insensitive' } }] },
            select: { UUID: true, Nome: true },
            take: 3
        });
        const saida = [];
        for (const cli of clientes) {
            const item = { cliente: cli.Nome, clienteUuid: cli.UUID };
            const locais = await prisma.cobrancaAsaas.findMany({
                where: { clienteId: cli.UUID },
                orderBy: { createdAt: 'desc' },
                take: 30,
                include: {
                    pedido: { select: { numero: true } },
                    parcela: { select: { numeroParcela: true, status: true, valor: true, valorPago: true, dataVencimento: true } }
                }
            });
            item.cobrancasApp = locais.map(c => ({
                paymentId: c.asaasPaymentId, tipo: c.tipo, status: c.status,
                valor: Number(c.valor), vencimento: c.vencimento?.toISOString?.().split('T')[0] || null,
                criadaEm: c.createdAt, pedido: c.pedido?.numero || null,
                parcelaId: c.parcelaId,
                parcela: c.parcela ? { n: c.parcela.numeroParcela, status: c.parcela.status, valor: Number(c.parcela.valor), pago: Number(c.parcela.valorPago || 0), venc: c.parcela.dataVencimento?.toISOString?.().split('T')[0] } : null
            }));
            const vinculo = await prisma.clienteAsaas.findUnique({ where: { clienteUuid: cli.UUID } });
            item.asaasCustomerId = vinculo?.asaasCustomerId || null;
            if (vinculo?.asaasCustomerId && key) {
                try {
                    const r = await asaasHttp.get('/payments', { params: { customer: vinculo.asaasCustomerId, limit: 50 } });
                    const idsLocais = new Set(locais.map(c => c.asaasPaymentId));
                    item.cobrancasAsaas = (r.data?.data || []).map(p => ({
                        paymentId: p.id, status: p.status, tipo: p.billingType,
                        valor: p.value, vencimento: p.dueDate, criadaEm: p.dateCreated,
                        descricao: (p.description || '').slice(0, 60),
                        deletado: !!p.deleted,
                        externalReference: p.externalReference || null,
                        noApp: idsLocais.has(p.id) // false = ÓRFÃ (só no Asaas)
                    }));
                    item.orfas = item.cobrancasAsaas.filter(p => !p.noApp && !p.deleted).length;
                } catch (e) {
                    item.erroAsaas = e.response?.data?.errors?.[0]?.description || e.message;
                }
            }
            saida.push(item);
        }
        res.json({ ambiente: asaasService.AMBIENTE, clientes: saida });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/asaas-cancelar-payment?paymentId=pay_xxx — cancela UMA cobrança
// direto no Asaas (mesmo órfã, sem registro local). Recusa se já paga. ?confirmar=1 aplica.
router.post('/asaas-cancelar-payment', async (req, res) => {
    try {
        const paymentId = (req.query.paymentId || '').trim();
        if (!paymentId.startsWith('pay_')) return res.status(400).json({ error: 'Informe ?paymentId=pay_...' });
        const axios = require('axios');
        let key = process.env.ASAAS_API_KEY || '';
        if (key.startsWith('aact_')) key = '$' + key;
        if (!key) return res.status(503).json({ error: 'ASAAS_API_KEY não configurada.' });
        const asaasHttp = axios.create({
            baseURL: key.includes('hmlg') ? 'https://api-sandbox.asaas.com/v3' : 'https://api.asaas.com/v3',
            timeout: 20000,
            headers: { access_token: key, 'User-Agent': 'CA-Hardt-App' }
        });
        const { data: p } = await asaasHttp.get(`/payments/${paymentId}`);
        const resumo = { paymentId: p.id, status: p.status, valor: p.value, vencimento: p.dueDate, descricao: p.description, deletado: !!p.deleted };
        if (['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'].includes(p.status)) {
            return res.status(400).json({ error: 'Cobrança já foi PAGA — não cancelo.', cobranca: resumo });
        }
        if (p.deleted) return res.json({ ok: true, jaEstavaCancelada: true, cobranca: resumo });
        if (req.query.confirmar !== '1') {
            return res.json({ ok: true, dryRun: true, aviso: 'Adicione ?confirmar=1 para cancelar de verdade.', cobranca: resumo });
        }
        await asaasHttp.delete(`/payments/${paymentId}`);
        await prisma.cobrancaAsaas.updateMany({ where: { asaasPaymentId: paymentId }, data: { status: 'CANCELADO' } });
        res.json({ ok: true, cancelada: true, cobranca: resumo });
    } catch (e) {
        res.status(e.response?.status === 404 ? 404 : 500).json({ error: e.response?.data?.errors?.[0]?.description || e.message });
    }
});

// POST /api/admin-exec/asaas-sincronizar-vencimentos?pedidoNumero=2090
// Realinha o vencimento dos boletos PENDENTES de um pedido ao vencimento atual das
// parcelas (caso a parcela tenha sido adiada DEPOIS da emissão do boleto).
router.post('/asaas-sincronizar-vencimentos', async (req, res) => {
    try {
        const numero = parseInt(req.query.pedidoNumero, 10) || null;
        if (!numero) return res.status(400).json({ error: 'Informe ?pedidoNumero=' });
        const asaasService = require('../services/asaasService');
        const cobrancas = await prisma.cobrancaAsaas.findMany({
            where: { pedido: { numero, especial: false, bonificacao: false }, tipo: 'BOLETO', status: 'PENDENTE' },
            include: { parcela: { select: { numeroParcela: true, dataVencimento: true } } }
        });
        const resultados = [];
        for (const c of cobrancas) {
            const nova = await asaasService.sincronizarVencimentoBoleto(c.id);
            resultados.push({
                parcela: c.parcela?.numeroParcela,
                vencimentoParcela: c.parcela?.dataVencimento,
                boletoAntes: c.vencimento,
                boletoDepois: nova.vencimento,
                mudou: String(c.vencimento) !== String(nova.vencimento),
                linhaDigitavel: nova.linhaDigitavel
            });
        }
        res.json({ pedido: numero, resultados });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/asaas-comprovantes-backfill {limite=25 (máx 40 por chamada), dias=null}
// Preenche o LINK do comprovante (PIX/pagamento) dos lançamentos do extrato Asaas que ainda
// não têm. O worker de 30 min já faz 25 por rodada; aqui dá para acelerar os antigos em lotes.
// Teto de 40 por chamada: com ~0,8 s por chamada ao Asaas, 40 chamadas ficam em ~30-40 s,
// abaixo do prazo típico de proxy. Para muitos pendentes, REPITA a chamada até `pendentesAntes`
// parar de cair. Atenção: linhas que sempre dão erro 5xx/rede não gastam tentativa, então
// `pendentesAntes` pode NÃO chegar a zero — isso é esperado, não é falha. Não baixa PDF, só o link.
router.post('/asaas-comprovantes-backfill', async (req, res) => {
    try {
        const asaasExtratoService = require('../services/asaasExtratoService');
        const r = await asaasExtratoService.completarComprovantes({
            limite: Math.max(1, Math.min(40, Number(req.body?.limite) || 25)),
            dias: Number(req.body?.dias) || null
        });
        res.json(r);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/diag-asaas-comprovante?data=YYYY-MM-DD&amostra=3 — SÓ LEITURA no Asaas.
// PASSO ZERO do comprovante: mostra (a) o que o /financialTransactions de 1 dia traz de verdade
// (tipos, quais têm paymentId/transferId, se algum item já traz campo de link) e (b) o que
// GET /payments/{id} e GET /transfers/{id} devolvem em transactionReceiptUrl. O link é
// devolvido só como prefixo (host + começo do caminho) — nunca inteiro; no `exemplo` do item
// cru, qualquer valor string que comece com http também é cortado em ~45 caracteres.
router.get('/diag-asaas-comprovante', async (req, res) => {
    try {
        const axios = require('axios');
        let key = process.env.ASAAS_API_KEY || '';
        if (!key) return res.status(503).json({ error: 'Sem ASAAS_API_KEY neste ambiente.' });
        if (key.startsWith('aact_')) key = '$' + key;
        const asaas = axios.create({
            baseURL: key.includes('hmlg') ? 'https://api-sandbox.asaas.com/v3' : 'https://api.asaas.com/v3',
            timeout: 20000,
            headers: { access_token: key, 'User-Agent': 'CA-Hardt-App' }
        });
        const ontem = new Date(Date.now() - 24 * 3600 * 1000).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
        const data = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.data || '')) ? String(req.query.data) : ontem;
        const amostra = Math.max(1, Math.min(6, Number(req.query.amostra) || 3));

        // (a) itens crus do dia
        const itens = [];
        let offset = 0;
        for (let pg = 0; pg < 10; pg++) {
            const r = await asaas.get('/financialTransactions', { params: { startDate: data, finishDate: data, offset, limit: 100, order: 'asc' } });
            const lote = r.data?.data || [];
            itens.push(...lote);
            if (!r.data?.hasMore || lote.length === 0) break;
            offset += lote.length;
        }
        const porTipo = {};
        const chaves = new Set();
        const camposComUrl = new Set();
        for (const t of itens) {
            const p = (porTipo[t.type] ||= { qtd: 0, comPaymentId: 0, comTransferId: 0, sinal: new Set(), exemplo: null });
            p.qtd++;
            if (t.paymentId) p.comPaymentId++;
            if (t.transferId) p.comTransferId++;
            p.sinal.add(Number(t.value) < 0 ? 'DEBITO' : 'CREDITO');
            if (!p.exemplo) p.exemplo = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, (typeof v === 'string' && /^https?:\/\//i.test(v)) ? v.slice(0, 45) + '…' : v]));
            for (const [k, v] of Object.entries(t)) {
                chaves.add(k);
                if (typeof v === 'string' && /^https?:\/\//i.test(v)) camposComUrl.add(k);
            }
        }
        const resumoTipos = Object.fromEntries(Object.entries(porTipo).map(([k, v]) => [k, { ...v, sinal: [...v.sinal] }]));

        // (b) comprovante de amostras reais
        const mascara = (u) => (u ? String(u).slice(0, 45) + '…' : null);
        const pays = itens.filter((t) => t.paymentId && Number(t.value) > 0).slice(0, amostra);
        const trfs = itens.filter((t) => t.transferId).slice(0, amostra);
        const lerPay = async (id) => {
            try { const r = await asaas.get(`/payments/${id}`); return { id, status: r.data?.status, billingType: r.data?.billingType, temTransactionReceiptUrl: !!r.data?.transactionReceiptUrl, urlPrefixo: mascara(r.data?.transactionReceiptUrl), campoPresente: 'transactionReceiptUrl' in (r.data || {}) }; }
            catch (e) { return { id, erroHttp: e.response?.status || e.message }; }
        };
        const lerTrf = async (id) => {
            try { const r = await asaas.get(`/transfers/${id}`); return { id, type: r.data?.type, operationType: r.data?.operationType, status: r.data?.status, temTransactionReceiptUrl: !!r.data?.transactionReceiptUrl, urlPrefixo: mascara(r.data?.transactionReceiptUrl), campoPresente: 'transactionReceiptUrl' in (r.data || {}) }; }
            catch (e) { return { id, erroHttp: e.response?.status || e.message }; }
        };
        const pagamentos = [];
        for (const t of pays) { pagamentos.push({ trnType: t.type, ...(await lerPay(t.paymentId)) }); await new Promise((r) => setTimeout(r, 200)); }
        const transferencias = [];
        for (const t of trfs) { transferencias.push({ trnType: t.type, valor: t.value, ...(await lerTrf(t.transferId)) }); await new Promise((r) => setTimeout(r, 200)); }

        res.json({
            data, totalItens: itens.length,
            chavesDosItens: [...chaves].sort(),
            camposDoItemQueTrazemUrl: [...camposComUrl],
            porTipo: resumoTipos,
            comprovantesPagamentos: pagamentos,
            comprovantesTransferencias: transferencias
        });
    } catch (e) {
        res.status(500).json({ error: e.message, httpAsaas: e.response?.status || null });
    }
});

// GET /api/admin-exec/diag-extrato-asaas-pendentes — SÓ LEITURA. Cruza os CRÉDITOS
// pendentes do extrato Asaas (conciliação) com as cobranças/pedidos/parcelas do app
// para achar descompasso: dinheiro que entrou no Asaas mas cuja parcela está aberta
// ou foi baixada em outra conta (ex.: Caixa trocou a forma no CA e não criou a baixa).
router.get('/diag-extrato-asaas-pendentes', async (req, res) => {
    try {
        const cfg = await prisma.appConfig.findUnique({ where: { key: 'asaas_conta_financeira_ca_id' } });
        const contaAsaas = cfg?.value || null;
        if (!contaAsaas) return res.status(400).json({ error: 'Conta Asaas não vinculada.' });

        const creditos = await prisma.extratoLancamento.findMany({
            where: { contaFinanceiraCaId: contaAsaas, tipo: 'CREDITO', status: 'PENDENTE' },
            orderBy: { data: 'desc' },
            take: 100
        });

        const relatorio = [];
        for (const l of creditos) {
            const item = {
                data: l.data, valor: Number(l.valor), descricao: l.descricao,
                paymentId: l.refNum || null, situacao: 'SEM_COBRANCA_NO_APP', detalhe: null
            };
            const cobranca = l.refNum
                ? await prisma.cobrancaAsaas.findUnique({
                    where: { asaasPaymentId: l.refNum },
                    include: { pedido: { select: { id: true, numero: true, baixaCaRealizada: true, baixaCaEm: true } } }
                })
                : null;
            if (cobranca) {
                item.pedido = cobranca.pedido?.numero || null;
                item.tipoCobranca = cobranca.tipo;
                item.statusCobranca = cobranca.status;
                item.baixaAppOk = cobranca.baixaAppOk;
                item.parcelaVinculada = !!cobranca.parcelaId;

                // Pagamentos registrados na entrega (o vínculo é o que separa PIX Asaas de Pix comum no Caixa)
                if (cobranca.pedidoId) {
                    const pagsReais = await prisma.pedidoPagamentoReal.findMany({
                        where: { pedidoId: cobranca.pedidoId },
                        select: { formaPagamentoNome: true, valor: true, cobrancaAsaasId: true }
                    });
                    item.pagamentosEntrega = pagsReais.map(p => ({
                        forma: p.formaPagamentoNome, valor: Number(p.valor), vinculadoAsaas: !!p.cobrancaAsaasId
                    }));
                    const conta = await prisma.contaReceber.findFirst({
                        where: { pedidoId: cobranca.pedidoId },
                        include: {
                            parcelas: {
                                include: { pagamentos: { where: { estornado: false }, select: { valorRecebido: true, contaFinanceiraCaId: true, formaPagamento: true } } }
                            }
                        }
                    });
                    if (conta) {
                        item.statusConta = conta.status;
                        item.parcelas = conta.parcelas.map(p => ({
                            numero: p.numeroParcela, valor: Number(p.valor), status: p.status,
                            contaFinanceiraCaId: p.contaFinanceiraCaId,
                            baixadaNaContaAsaas: p.contaFinanceiraCaId === contaAsaas,
                            pagamentos: p.pagamentos.map(pg => ({ valor: Number(pg.valorRecebido), conta: pg.contaFinanceiraCaId, forma: pg.formaPagamento }))
                        }));
                        const temAberta = conta.parcelas.some(p => ['PENDENTE', 'PARCIAL'].includes(p.status));
                        const pagaForaAsaas = conta.parcelas.some(p => p.status === 'PAGO' && p.contaFinanceiraCaId && p.contaFinanceiraCaId !== contaAsaas);
                        if (temAberta) {
                            item.situacao = 'DESCOMPASSO_PARCELA_ABERTA';
                            item.detalhe = 'Dinheiro entrou no Asaas mas a parcela segue aberta no app (e provavelmente no CA).';
                        } else if (pagaForaAsaas) {
                            item.situacao = 'BAIXADA_EM_OUTRA_CONTA';
                            item.detalhe = 'Parcela paga, mas registrada em outra conta financeira (não a do Asaas).';
                        } else {
                            item.situacao = 'PAGA_SEM_LEDGER_NA_CONTA';
                            item.detalhe = 'Parcela paga; conferir por que a conciliação não achou a baixa (baixa sem ledger ou sem conta).';
                        }
                    } else {
                        item.situacao = 'PEDIDO_SEM_CONTA_RECEBER';
                    }
                } else {
                    item.situacao = 'COBRANCA_SEM_PEDIDO';
                }
            }
            relatorio.push(item);
        }

        const resumo = {};
        for (const r of relatorio) resumo[r.situacao] = (resumo[r.situacao] || 0) + 1;
        res.json({ contaAsaas, totalCreditosPendentes: creditos.length, resumo, relatorio });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/diag-extrato-contas — SOMENTE LEITURA. Raio-X do que está gravado
// na tabela extrato_lancamentos: agrupa por conta_financeira_ca_id (count, menor/maior data,
// status), lista as últimas importações (ExtratoImportacao) e cruza com as contas financeiras
// do Conta Azul (ativas e inativas) para descobrir por que um extrato importado "não aparece"
// (conta gravada != conta selecionada na tela, conta inativa some do dropdown, datas fora do
// período padrão de 30 dias, etc). Use ?busca=acredi para destacar uma conta pelo nome.
router.get('/diag-extrato-contas', async (req, res) => {
    try {
        const busca = (req.query.busca || '').toString().trim().toLowerCase();

        // 1) Agrupamento do que está gravado no extrato, por conta
        const grupos = await prisma.$queryRawUnsafe(`
            SELECT conta_financeira_ca_id AS conta,
                   COUNT(*)::int             AS total,
                   MIN(data)                 AS data_min,
                   MAX(data)                 AS data_max,
                   SUM(CASE WHEN status='PENDENTE'      THEN 1 ELSE 0 END)::int AS pendentes,
                   SUM(CASE WHEN status='CONCILIADO'    THEN 1 ELSE 0 END)::int AS conciliados,
                   SUM(CASE WHEN status='IGNORADO'      THEN 1 ELSE 0 END)::int AS ignorados,
                   SUM(CASE WHEN status='TRANSFERENCIA' THEN 1 ELSE 0 END)::int AS transferencias
            FROM extrato_lancamentos
            GROUP BY conta_financeira_ca_id
            ORDER BY MAX(data) DESC
        `);

        // 2) Últimas importações registradas
        const importacoes = await prisma.extratoImportacao.findMany({
            orderBy: { criadoEm: 'desc' },
            take: 25
        }).catch(() => []);

        // 3) Contas financeiras do Conta Azul — TODAS (ativas e inativas) para saber
        //    se a conta do extrato ainda aparece no dropdown (apenas_ativo=true).
        let contasCa = [];
        try {
            contasCa = await contaAzulService.listarContasFinanceiras();
        } catch (e) {
            contasCa = [{ erro: e.message }];
        }
        const mapaConta = {};
        for (const c of contasCa) if (c && c.id) mapaConta[c.id] = c;

        // Anota cada grupo com o nome/ativo da conta
        const gruposAnotados = grupos.map(g => {
            const c = mapaConta[g.conta] || null;
            return {
                contaFinanceiraCaId: g.conta,
                nomeConta: c ? (c.nome || c.nomeBanco || c.apelido || '(sem nome)') : '⚠️ NÃO ESTÁ NO DROPDOWN (conta inativa/arquivada ou id diferente)',
                apareceNoDropdown: !!c,
                total: g.total,
                dataMin: g.data_min,
                dataMax: g.data_max,
                pendentes: g.pendentes,
                conciliados: g.conciliados,
                ignorados: g.ignorados,
                transferencias: g.transferencias,
            };
        });

        const contasDropdown = contasCa
            .filter(c => c && c.id)
            .map(c => ({ id: c.id, nome: c.nome || c.nomeBanco || c.apelido, destaque: busca && (String(c.nome || c.nomeBanco || '').toLowerCase().includes(busca)) }));

        res.json({
            hoje: new Date().toISOString().slice(0, 10),
            observacao: 'A tela de conciliação filtra por conta + período (padrão: últimos 30 dias) + status. Compare dataMin/dataMax de cada grupo com hoje; e veja se apareceNoDropdown=false.',
            gruposNoExtrato: gruposAnotados,
            totalContasNoDropdown: contasDropdown.length,
            contasDropdown,
            ultimasImportacoes: importacoes.map(i => ({
                id: i.id, contaFinanceiraCaId: i.contaFinanceiraCaId,
                nomeConta: mapaConta[i.contaFinanceiraCaId]?.nome || mapaConta[i.contaFinanceiraCaId]?.nomeBanco || '(conta não está no dropdown)',
                arquivo: i.nomeArquivo, totalArquivo: i.totalArquivo, novos: i.novos, duplicados: i.duplicados,
                dataInicio: i.dataInicio, dataFim: i.dataFim, criadoEm: i.criadoEm
            })),
        });
    } catch (e) {
        res.status(500).json({ error: e.message, stack: e.stack });
    }
});

// GET /api/admin-exec/diag-extrato-listar?conta=<uuid>&de=YYYY-MM-DD&ate=YYYY-MM-DD
// SOMENTE LEITURA. Roda o MESMO conciliacaoService.listar() que a tela usa, mas devolve
// o erro completo (mensagem + stack) quando estoura — a rota real engole tudo num
// "Erro ao listar o extrato." genérico. Serve para descobrir por que uma conta específica
// (ex.: ACREDICOOP, cheia de pendentes) quebra a listagem.
router.get('/diag-extrato-listar', async (req, res) => {
    try {
        const conciliacaoService = require('../services/conciliacaoBancariaService');
        const conta = String(req.query.conta || '').trim();
        const de = String(req.query.de || '').trim();
        const ate = String(req.query.ate || '').trim();
        if (!conta || !de || !ate) return res.status(400).json({ error: 'Passe ?conta=<uuid>&de=YYYY-MM-DD&ate=YYYY-MM-DD' });
        const dados = await conciliacaoService.listar({ contaFinanceiraCaId: conta, de, ate, status: 'todos' });
        res.json({ ok: true, resumo: dados.resumo, totalLancamentos: dados.lancamentos.length });
    } catch (e) {
        res.status(500).json({ ok: false, erro: e.message, stack: (e.stack || '').split('\n').slice(0, 12) });
    }
});

// ── Remoção de importação de extrato feita na CONTA ERRADA ─────────────────
// Caso real (30/07/2026): o OFX exportado do Conta Azul ("Extrato CA Julho 2026.ofx",
// 326 lançamentos da Conta PJ CA IP) foi importado dentro da conta SICOOB na
// conciliação bancária. Estas rotas desfazem isso: soltam as conciliações feitas
// em cima desses lançamentos (1↔1, grupo, transferência, ignorado) e apagam os
// lançamentos + o registro da importação. Genéricas: servem para qualquer importação.

// Raio-X de uma importação: lançamentos por status e tudo que está pendurado neles
// (grupos, transferências, despesas que NASCERAM da conciliação desses lançamentos).
async function _resumoImportacaoExtrato(importacaoId) {
    const imp = await prisma.extratoImportacao.findUnique({ where: { id: importacaoId } });
    if (!imp) return null;
    const lancs = await prisma.extratoLancamento.findMany({
        where: { importacaoId },
        select: {
            id: true, data: true, valor: true, tipo: true, descricao: true, status: true,
            pagamentoParcelaId: true, pagamentoParcelaPagarId: true
        }
    });
    const ids = lancs.map((l) => l.id);
    const porStatus = {};
    for (const l of lancs) porStatus[l.status] = (porStatus[l.status] || 0) + 1;

    const [itensGrupo, transferencias] = await Promise.all([
        ids.length ? prisma.conciliacaoGrupoItem.findMany({
            where: { extratoLancamentoId: { in: ids } }, select: { grupoId: true }
        }) : [],
        ids.length ? prisma.transferenciaConta.findMany({
            where: { extratoLancamentoId: { in: ids } }, select: { id: true, data: true, valor: true, descricao: true }
        }) : []
    ]);
    const gruposIds = [...new Set(itensGrupo.map((i) => i.grupoId))];

    // Baixas de contas a PAGAR vinculadas 1↔1 cuja baixa foi CRIADA pela própria
    // conciliação (fluxos "criar despesa" unitário e em lote) — a despesa nasceu
    // deste lançamento errado e é candidata a cancelamento junto.
    const idsBaixaPagar = lancs.map((l) => l.pagamentoParcelaPagarId).filter(Boolean);
    const baixasPagar = idsBaixaPagar.length ? await prisma.pagamentoParcelaPagar.findMany({
        where: { id: { in: idsBaixaPagar } },
        select: {
            id: true, valorPago: true, observacao: true,
            parcelaPagar: { select: { id: true, contaPagar: { select: { id: true, descricao: true, valorTotal: true, status: true } } } }
        }
    }) : [];
    const despesasDaConciliacao = baixasPagar
        .filter((b) => /pela conciliação bancária/i.test(b.observacao || ''))
        .map((b) => ({
            pagamentoParcelaPagarId: b.id,
            parcelaPagarId: b.parcelaPagar?.id || null,
            contaPagarId: b.parcelaPagar?.contaPagar?.id || null,
            descricao: b.parcelaPagar?.contaPagar?.descricao || null,
            valor: Number(b.valorPago),
            statusConta: b.parcelaPagar?.contaPagar?.status || null
        }));

    return {
        importacao: {
            id: imp.id, contaFinanceiraCaId: imp.contaFinanceiraCaId, arquivo: imp.nomeArquivo,
            criadoEm: imp.criadoEm, dataInicio: imp.dataInicio, dataFim: imp.dataFim,
            totalArquivo: imp.totalArquivo, novos: imp.novos, duplicados: imp.duplicados
        },
        totalLancamentos: lancs.length,
        porStatus,
        conciliados1a1Receber: lancs.filter((l) => l.pagamentoParcelaId).length,
        conciliados1a1Pagar: lancs.filter((l) => l.pagamentoParcelaPagarId).length,
        gruposEnvolvidos: gruposIds.length,
        transferencias,
        despesasDaConciliacao
    };
}

// GET /api/admin-exec/diag-trava-extrato?conta=<uuid>&bankId=756&acctId=12345-6
// SOMENTE LEITURA. Roda a trava de "extrato na conta errada" com uma identidade de
// arquivo fictícia, sem importar nada — serve para conferir, em produção, o que a
// tela responderia a um arquivo daquele banco/conta. Sem bankId/acctId, mostra só a
// identidade que cada conta já aprendeu.
router.get('/diag-trava-extrato', async (req, res) => {
    try {
        const conciliacaoService = require('../services/conciliacaoBancariaService');
        const conta = String(req.query.conta || '').trim();

        const aprendidas = await prisma.extratoImportacao.findMany({
            where: { OR: [{ bankId: { not: null } }, { acctId: { not: null } }] },
            select: { contaFinanceiraCaId: true, bankId: true, acctId: true, orgArquivo: true, nomeArquivo: true, criadoEm: true },
            orderBy: { criadoEm: 'desc' },
            take: 50
        });
        const contas = await prisma.contaFinanceira.findMany({ select: { id: true, nomeBanco: true } });
        const nomePorId = new Map(contas.map((c) => [c.id, c.nomeBanco]));
        const identidadesConhecidas = aprendidas.map((a) => ({
            conta: nomePorId.get(a.contaFinanceiraCaId) || a.contaFinanceiraCaId,
            arquivo: a.nomeArquivo,
            identidade: conciliacaoService.rotuloIdentidade({ bankId: a.bankId, acctId: a.acctId, org: a.orgArquivo }),
            chave: conciliacaoService.chaveIdentidade(a)
        }));

        if (!conta) {
            return res.json({
                observacao: 'Cada conta aprende sua identidade na PRIMEIRA importação feita depois de 30/07/2026. Passe ?conta=<uuid>&bankId=&acctId= para simular um arquivo.',
                identidadesConhecidas
            });
        }

        const identidade = (req.query.bankId || req.query.acctId)
            ? {
                bankId: req.query.bankId ? String(req.query.bankId).toUpperCase() : null,
                acctId: req.query.acctId ? String(req.query.acctId).toUpperCase() : null,
                org: req.query.org ? String(req.query.org).toUpperCase() : null
            }
            : null;
        let fitIds = String(req.query.fitIds || '').split(',').map((s) => s.trim()).filter(Boolean);
        // ?fitsDe=<contaId>&n=20 — simula um arquivo com lançamentos REAIS de outra conta
        // (é assim que se confere, sem importar nada, se a 3ª trava pegaria o arquivo trocado).
        if (req.query.fitsDe) {
            const amostra = await prisma.extratoLancamento.findMany({
                where: { contaFinanceiraCaId: String(req.query.fitsDe) },
                select: { fitId: true },
                orderBy: { data: 'desc' },
                take: Math.min(200, Number(req.query.n) || 20)
            });
            fitIds = amostra.map((a) => a.fitId);
        }

        const r = await conciliacaoService.conferirArquivoDaConta({
            contaFinanceiraCaId: conta,
            identidade,
            hashArquivo: req.query.hash ? String(req.query.hash) : null,
            fitIds
        });
        res.json({
            contaTestada: { id: conta, nome: nomePorId.get(conta) || null },
            identidadeSimulada: conciliacaoService.rotuloIdentidade(identidade),
            lancamentosSimulados: fitIds.length,
            resultado: r.bloqueios.length === 0 ? 'PASSARIA (nada barra este arquivo)' : 'SERIA BLOQUEADO',
            bloqueios: r.bloqueios,
            contaSugerida: r.contaSugerida,
            identidadesConhecidas
        });
    } catch (e) {
        res.status(500).json({ ok: false, erro: e.message, stack: (e.stack || '').split('\n').slice(0, 12) });
    }
});

// GET /api/admin-exec/diag-extrato-importacao?id=<uuid> — SOMENTE LEITURA: o resumo acima.
// Sem ?id, lista as importações de uma conta: ?conta=<uuid>.
router.get('/diag-extrato-importacao', async (req, res) => {
    try {
        const id = String(req.query.id || '').trim();
        if (!id) {
            const conta = String(req.query.conta || '').trim();
            if (!conta) return res.status(400).json({ error: 'Passe ?id=<importacaoId> ou ?conta=<contaFinanceiraCaId>' });
            const imps = await prisma.extratoImportacao.findMany({
                where: { contaFinanceiraCaId: conta }, orderBy: { criadoEm: 'desc' }, take: 50
            });
            return res.json({ importacoes: imps });
        }
        const resumo = await _resumoImportacaoExtrato(id);
        if (!resumo) return res.status(404).json({ error: 'Importação não encontrada.' });
        res.json(resumo);
    } catch (e) {
        res.status(500).json({ ok: false, erro: e.message, stack: (e.stack || '').split('\n').slice(0, 12) });
    }
});

// POST /api/admin-exec/extrato-remover-importacao?id=<uuid>&confirmar=1[&cancelarDespesas=1]
// Sem confirmar=1: só devolve a PRÉVIA (mesmo resumo do diag) — não mexe em nada.
// Com confirmar=1:
//   1) desfaz cada lançamento não-pendente pelo conciliacaoService.desfazer (o MESMO do
//      botão da tela): solta vínculo 1↔1, desfaz grupo inteiro (irmãos de outras importações
//      voltam a PENDENTE), apaga transferência e cancela despesa de tarifa de grupo;
//   2) com cancelarDespesas=1, cancela também as despesas que nasceram do "criar despesa"
//      da conciliação sobre ESTES lançamentos (estorna a baixa + cancela parcela e conta,
//      statusEnvioCA vira NAO_ENVIAR);
//   3) apaga os lançamentos e o registro da importação.
router.post('/extrato-remover-importacao', async (req, res) => {
    try {
        const conciliacaoService = require('../services/conciliacaoBancariaService');
        const id = String(req.query.id || '').trim();
        if (!id) return res.status(400).json({ error: 'Passe ?id=<importacaoId>' });
        const resumo = await _resumoImportacaoExtrato(id);
        if (!resumo) return res.status(404).json({ error: 'Importação não encontrada.' });
        if (req.query.confirmar !== '1') {
            return res.json({
                previa: true, mexeuEmAlgo: false, resumo,
                comoConfirmar: `POST /api/admin-exec/extrato-remover-importacao?id=${id}&confirmar=1` +
                    (resumo.despesasDaConciliacao.length ? ' — adicione &cancelarDespesas=1 para cancelar também as despesas criadas pela conciliação' : '')
            });
        }
        const cancelarDespesas = req.query.cancelarDespesas === '1';

        // 1) desfazer conciliações (grupo/1↔1/transferência/ignorado) — snapshot das
        //    despesas-da-conciliação já está no resumo (o desfazer limpa o vínculo).
        const lancs = await prisma.extratoLancamento.findMany({
            where: { importacaoId: id }, select: { id: true, status: true }
        });
        let desfeitos = 0;
        const errosDesfazer = [];
        for (const l of lancs) {
            // Mesmo PENDENTE pode estar num grupo (não deveria, mas custa 1 consulta conferir)
            const temGrupo = await prisma.conciliacaoGrupoItem.findUnique({
                where: { extratoLancamentoId: l.id }, select: { id: true }
            });
            if (l.status === 'PENDENTE' && !temGrupo) continue;
            try {
                await conciliacaoService.desfazer({ lancamentoId: l.id });
                desfeitos++;
            } catch (e) {
                if (!/Nada para desfazer/i.test(e.message)) errosDesfazer.push({ lancamentoId: l.id, erro: e.message });
            }
        }

        // 2) cancelar as despesas que nasceram da conciliação destes lançamentos
        const despesasCanceladas = [];
        const errosDespesa = [];
        if (cancelarDespesas) {
            for (const d of resumo.despesasDaConciliacao) {
                if (!d.contaPagarId || d.statusConta === 'CANCELADO') continue;
                try {
                    await prisma.$transaction(async (tx) => {
                        await tx.pagamentoParcelaPagar.updateMany({
                            where: { parcelaPagarId: d.parcelaPagarId, estornado: false },
                            data: { estornado: true, estornadoEm: new Date(), statusEnvioCA: 'NAO_ENVIAR' }
                        });
                        await tx.parcelaPagar.update({ where: { id: d.parcelaPagarId }, data: { status: 'CANCELADO' } });
                        await tx.contaPagar.update({
                            where: { id: d.contaPagarId },
                            data: { status: 'CANCELADO', statusEnvioCA: 'NAO_ENVIAR' }
                        });
                    }, { timeout: 20000, maxWait: 10000 });
                    despesasCanceladas.push({ contaPagarId: d.contaPagarId, descricao: d.descricao, valor: d.valor });
                } catch (e) {
                    errosDespesa.push({ contaPagarId: d.contaPagarId, erro: e.message });
                }
            }
        }

        // 3) apagar lançamentos + importação (só se nada travou no desfazer)
        if (errosDesfazer.length > 0) {
            return res.status(409).json({
                ok: false, desfeitos, errosDesfazer, despesasCanceladas, errosDespesa,
                aviso: 'Alguns lançamentos não desfizeram — NADA foi apagado. Corrija e rode de novo.'
            });
        }
        const del = await prisma.extratoLancamento.deleteMany({ where: { importacaoId: id } });
        await prisma.extratoImportacao.delete({ where: { id } });

        res.json({
            ok: true,
            lancamentosApagados: del.count,
            conciliacoesDesfeitas: desfeitos,
            despesasCanceladas,
            errosDespesa,
            resumoAntes: resumo
        });
    } catch (e) {
        res.status(500).json({ ok: false, erro: e.message, stack: (e.stack || '').split('\n').slice(0, 12) });
    }
});

// GET /api/admin-exec/diag-conciliacao-vinculos-cruzados?contaId=&de=YYYY-MM-DD&ate=YYYY-MM-DD&limite=500
// SOMENTE LEITURA. Créditos CONCILIADOS do Asaas (pay_) ligados à baixa de OUTRO título
// (ex.: PIX de entrega × boleto com 1 centavo de diferença, 23/10). Padrão: conta Asaas
// (app_configs.asaas_conta_financeira_ca_id), últimos 60 dias. Pares simétricos saem com
// `trocaSugerida` — é o que se manda para POST /conciliacao-trocar-vinculos.
router.get('/diag-conciliacao-vinculos-cruzados', async (req, res) => {
    try {
        const conciliacaoService = require('../services/conciliacaoBancariaService');
        let contaId = req.query.contaId || null;
        if (!contaId) {
            const cfg = await prisma.appConfig.findUnique({ where: { key: 'asaas_conta_financeira_ca_id' } });
            contaId = cfg?.value || null;
        }
        if (!contaId) return res.status(400).json({ ok: false, error: 'Informe ?contaId= (conta Asaas não vinculada).' });
        const ymdOk = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) ? v : undefined;
        res.json({
            ok: true,
            ...(await conciliacaoService.diagnosticarVinculosCruzados({
                contaFinanceiraCaId: contaId, de: ymdOk(req.query.de), ate: ymdOk(req.query.ate), limite: req.query.limite
            }))
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/conciliacao-trocar-vinculos  body: { trocas:[{lancamentoA, lancamentoB}], dryRun }
// Corrige créditos do extrato que ficaram cada um na baixa do OUTRO (ver o diag acima). PADRÃO dryRun
// (só mostra antes/depois); só grava com "dryRun": false EXPLÍCITO. Mexe só em
// extrato_lancamentos.pagamentoParcelaId — não toca baixa/parcela/conta. IDs vêm do body, nunca fixos.
// Resposta: 200 se todas as trocas ok (ou já corrigidas); senão o status do 1º problema (409 = estado
// divergente do esperado, 422 = validação, 404 = lançamento inexistente) e NADA daquele par é gravado.
router.post('/conciliacao-trocar-vinculos', async (req, res) => {
    try {
        const conciliacaoService = require('../services/conciliacaoBancariaService');
        const r = await conciliacaoService.trocarVinculosCruzados({
            trocas: req.body?.trocas,
            dryRun: req.body?.dryRun === false ? false : true,
            user: { id: 'admin-exec', nome: 'admin-exec' }
        });
        const problema = r.resultados.find((x) => !x.ok);
        res.status(problema ? (problema.status || 422) : 200).json(r);
    } catch (e) {
        res.status(e.status || 500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-conciliacao-asaas-causas — SOMENTE LEITURA: para cada
// crédito PENDENTE da conta Asaas, roda o matching REAL (candidatosPara) e localiza
// a baixa "ideal" pelo pay_ do extrato (refNum → cobrança → parcela), explicando a
// CAUSA de não ter conciliado sozinho: juros/multa no valor, ambiguidade (2+
// candidatos), baixa já usada em outro lançamento, data fora da janela, etc.
router.get('/diag-conciliacao-asaas-causas', async (req, res) => {
    try {
        const conciliacaoService = require('../services/conciliacaoBancariaService');
        const cfg = await prisma.appConfig.findUnique({ where: { key: 'asaas_conta_financeira_ca_id' } });
        const contaAsaas = cfg?.value || null;
        if (!contaAsaas) return res.status(400).json({ error: 'Conta Asaas não vinculada.' });

        const ymd = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
        const round2 = (v) => Math.round(Number(v) * 100) / 100;

        const pendentes = await prisma.extratoLancamento.findMany({
            where: { contaFinanceiraCaId: contaAsaas, tipo: 'CREDITO', status: 'PENDENTE' },
            orderBy: { data: 'desc' },
            take: 100
        });
        if (pendentes.length === 0) return res.json({ contaAsaas, pendentes: 0, relatorio: [] });

        // Pool de entradas (baixas de recebimento na conta Asaas) na janela dos pendentes ±3d
        const datas = pendentes.map((l) => l.data.getTime());
        const gte = new Date(Math.min(...datas) - 4 * 86400000);
        const lte = new Date(Math.max(...datas) + 4 * 86400000);
        const baixas = await prisma.pagamentoParcela.findMany({
            where: { estornado: false, contaFinanceiraCaId: contaAsaas, dataPagamento: { gte, lte } },
            select: { id: true, valorRecebido: true, dataPagamento: true, formaPagamento: true, parcelaId: true }
        });
        const entradas = baixas.map((b) => ({ id: b.id, valor: round2(b.valorRecebido), data: ymd(b.dataPagamento) }));

        // Baixas já vinculadas a algum lançamento conciliado (ou grupo) — ficam fora do matching
        const [diretos, grupos] = await Promise.all([
            prisma.extratoLancamento.findMany({
                where: { contaFinanceiraCaId: contaAsaas, status: 'CONCILIADO', pagamentoParcelaId: { not: null } },
                select: { pagamentoParcelaId: true, data: true, valor: true }
            }),
            prisma.conciliacaoGrupo.findMany({
                where: { contaFinanceiraCaId: contaAsaas },
                select: { itens: { select: { pagamentoParcelaId: true } } }
            })
        ]);
        const usados = new Set([
            ...diretos.map((u) => u.pagamentoParcelaId),
            ...grupos.flatMap((g) => g.itens.map((i) => i.pagamentoParcelaId))
        ].filter(Boolean));
        const ondeUsada = new Map(diretos.filter((u) => u.pagamentoParcelaId)
            .map((u) => [u.pagamentoParcelaId, `lançamento de ${ymd(u.data)} R$ ${round2(u.valor).toFixed(2)}`]));

        const relatorio = [];
        for (const l of pendentes) {
            const item = { data: ymd(l.data), valor: round2(l.valor), descricao: l.descricao, paymentId: l.refNum || null };

            const cands = conciliacaoService.candidatosPara(
                { data: ymd(l.data), valor: round2(l.valor), tipo: 'CREDITO' },
                { entradas, saidas: [] }, usados
            );
            item.candidatosMatching = cands.map((c) => ({ valor: c.valor, data: c.data, tarifa: c.tarifa || null }));

            // Baixa "ideal": segue o pay_ do extrato até a parcela e suas baixas no app
            let ideais = [];
            const cobranca = l.refNum
                ? await prisma.cobrancaAsaas.findUnique({ where: { asaasPaymentId: l.refNum }, select: { parcelaId: true, pedidoId: true, status: true, tipo: true } })
                : null;
            if (cobranca) {
                item.cobranca = { tipo: cobranca.tipo, status: cobranca.status };
                let parcelaIds = cobranca.parcelaId ? [cobranca.parcelaId] : [];
                if (parcelaIds.length === 0 && cobranca.pedidoId) {
                    const conta = await prisma.contaReceber.findFirst({
                        where: { pedidoId: cobranca.pedidoId }, select: { parcelas: { select: { id: true } } }
                    });
                    parcelaIds = (conta?.parcelas || []).map((p) => p.id);
                }
                if (parcelaIds.length > 0) {
                    ideais = await prisma.pagamentoParcela.findMany({
                        where: { estornado: false, parcelaId: { in: parcelaIds } },
                        select: { id: true, valorRecebido: true, dataPagamento: true, formaPagamento: true, contaFinanceiraCaId: true }
                    });
                }
            }
            item.baixasDaCobranca = ideais.map((b) => ({
                valorRecebido: round2(b.valorRecebido),
                dataPagamento: ymd(b.dataPagamento),
                forma: b.formaPagamento,
                naContaAsaas: b.contaFinanceiraCaId === contaAsaas,
                jaConciliadaCom: ondeUsada.get(b.id) || (usados.has(b.id) ? 'grupo' : null),
                diferencaVsExtrato: round2(round2(l.valor) - round2(b.valorRecebido))
            }));

            // Classificação da causa
            const livre = item.baixasDaCobranca.find((b) => b.naContaAsaas && !b.jaConciliadaCom);
            if (cands.length > 1) item.causa = 'AMBIGUO_MAIS_DE_UM_CANDIDATO';
            else if (cands.length === 1) item.causa = 'TEM_1_CANDIDATO_DEVE_FECHAR_NA_PROXIMA_SYNC';
            else if (!cobranca) item.causa = 'SEM_COBRANCA_NO_APP';
            else if (ideais.length === 0) item.causa = 'COBRANCA_SEM_BAIXA_NO_APP';
            else if (!item.baixasDaCobranca.some((b) => b.naContaAsaas)) item.causa = 'BAIXA_EM_OUTRA_CONTA';
            else if (!livre) item.causa = 'BAIXA_JA_CONCILIADA_COM_OUTRO_LANCAMENTO';
            else if (Math.abs(livre.diferencaVsExtrato) > 0.01) item.causa = 'VALOR_NAO_BATE_JUROS_MULTA';
            else item.causa = 'DATA_FORA_DA_JANELA_3_DIAS';
            relatorio.push(item);
        }

        const resumo = {};
        for (const r of relatorio) resumo[r.causa] = (resumo[r.causa] || 0) + 1;
        res.json({ contaAsaas, pendentes: pendentes.length, resumo, relatorio });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/asaas-emitir-boletos-pedido — emite os boletos Asaas das
// parcelas em aberto de um pedido (mesmo caminho do botão do app; idempotente —
// parcela que já tem boleto PENDENTE reaproveita). Body: { numero }
router.post('/asaas-emitir-boletos-pedido', async (req, res) => {
    try {
        const numero = parseInt(req.body?.numero, 10);
        if (!numero) return res.status(400).json({ error: 'Informe { numero }.' });
        const pedido = await prisma.pedido.findFirst({
            where: { numero, especial: false, bonificacao: false },
            select: { id: true, contaReceber: { select: { id: true, parcelas: { where: { status: { in: ['PENDENTE', 'VENCIDO', 'PARCIAL'] } }, orderBy: { numeroParcela: 'asc' }, select: { id: true, numeroParcela: true } } } } }
        });
        if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.' });
        if (!pedido.contaReceber) return res.status(400).json({ error: 'Pedido sem conta a receber.' });
        const asaasService = require('../services/asaasService');
        const resultados = [];
        for (const parcela of pedido.contaReceber.parcelas) {
            try {
                const cob = await asaasService.criarBoletoParcela({ parcelaId: parcela.id, criadoPorId: null });
                resultados.push({ parcela: parcela.numeroParcela, ok: true, status: cob.status, vencimento: cob.vencimento, url: cob.boletoUrl });
            } catch (e) {
                resultados.push({ parcela: parcela.numeroParcela, ok: false, erro: e.message });
            }
        }
        res.json({ ok: true, numero, resultados });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/diag-dashboard-vendas — confere as vendas do mês na regra do
// Dashboard Gerencial (FATURADO ou especial, sem bonificação) direto no banco de
// produção: total do mês, últimos 7 dias por dia e o pedido mais recente.
router.get('/diag-dashboard-vendas', async (req, res) => {
    try {
        const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
        const mes = hoje.slice(0, 7);
        const gte = new Date(`${mes}-01T00:00:00-03:00`);
        const lte = new Date(`${hoje}T23:59:59.999-03:00`);
        const [y, m] = mes.split('-').map(Number);
        const fimMes = new Date(`${mes}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}T23:59:59.999-03:00`);
        const [totalMes, totalMesInteiro, porDia, ultimo, devolucoes] = await Promise.all([
            prisma.$queryRaw`
                SELECT COALESCE(SUM(i.valor * i.quantidade), 0)::float AS total, COUNT(DISTINCT p.id)::int AS pedidos
                FROM pedidos p JOIN pedido_itens i ON i.pedido_id = p.id
                WHERE p.bonificacao = false AND (p.situacao_ca = 'FATURADO' OR p.especial = true)
                  AND p.data_venda >= ${gte} AND p.data_venda <= ${lte}`,
            prisma.$queryRaw`
                SELECT COALESCE(SUM(i.valor * i.quantidade), 0)::float AS total, COUNT(DISTINCT p.id)::int AS pedidos
                FROM pedidos p JOIN pedido_itens i ON i.pedido_id = p.id
                WHERE p.bonificacao = false AND (p.situacao_ca = 'FATURADO' OR p.especial = true)
                  AND p.data_venda >= ${gte} AND p.data_venda <= ${fimMes}`,
            prisma.$queryRaw`
                SELECT to_char((p.data_venda AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD') AS dia,
                       COALESCE(SUM(i.valor * i.quantidade), 0)::float AS total, COUNT(DISTINCT p.id)::int AS pedidos
                FROM pedidos p JOIN pedido_itens i ON i.pedido_id = p.id
                WHERE p.bonificacao = false AND (p.situacao_ca = 'FATURADO' OR p.especial = true)
                  AND p.data_venda >= ${gte}
                GROUP BY 1 ORDER BY 1 DESC LIMIT 10`,
            prisma.pedido.findFirst({
                where: { bonificacao: false },
                orderBy: { createdAt: 'desc' },
                select: { numero: true, createdAt: true, dataVenda: true, situacaoCA: true, especial: true }
            }),
            prisma.devolucao.aggregate({
                _sum: { valorTotal: true },
                where: { status: 'ATIVA', dataDevolucao: { gte, lte } }
            })
        ]);
        res.json({
            hojeSP: hoje,
            regra: 'FATURADO ou especial, sem bonificação, data_venda no período',
            mesAteHoje: { ...totalMes[0] },
            mesInteiro: { ...totalMesInteiro[0], nota: 'é este que o Dashboard Gerencial mostra' },
            devolucoesMes: Number(devolucoes._sum.valorTotal || 0),
            porDia,
            pedidoMaisRecente: ultimo
        });
    } catch (error) {
        console.error('[admin-exec] diag-dashboard-vendas:', error);
        res.status(500).json({ error: error.message });
    }
});

// GET /api/admin-exec/diag-produto-custo — confere o histórico de custo dos produtos
// (tabela produto_custo_historico) em produção: total de linhas, meses cobertos e
// uma amostra. ?backfill=1 força o backfill inicial se a tabela estiver vazia.
router.get('/diag-produto-custo', async (req, res) => {
    try {
        const produtoMargemService = require('../services/produtoMargemService');
        if (req.query.backfill === '1') {
            const r = await produtoMargemService.backfillInicial(6);
            return res.json({ acao: 'backfill', resultado: r });
        }
        const total = await prisma.produtoCustoHistorico.count();
        const porMes = await prisma.produtoCustoHistorico.groupBy({
            by: ['mesReferencia'],
            _count: { _all: true },
            orderBy: { mesReferencia: 'asc' }
        });
        const amostra = await prisma.produtoCustoHistorico.findMany({
            where: { fonteCusto: 'FICHA' },
            take: 3,
            orderBy: { mesReferencia: 'desc' },
            select: { mesReferencia: true, custoUnitario: true, fonteCusto: true, estimado: true, produto: { select: { nome: true } } }
        });
        res.json({ total, porMes: porMes.map((m) => ({ mes: m.mesReferencia, produtos: m._count._all })), amostraFicha: amostra });
    } catch (error) {
        console.error('[admin-exec] diag-produto-custo:', error);
        res.status(500).json({ error: error.message });
    }
});

// GET /api/admin-exec/diag-receita-custo?nome=<parte>&insumo=<parte opcional> — SÓ-LEITURA.
// Descobre de ONDE sai o custo de um ingrediente na ficha da receita, em produção.
// Para cada item da receita reproduz EXATAMENTE a leitura de pcpReceitaService.calcularCusto
// (produto.custoManual>0 => 'compra'; senão itemPcp.custoUnitario => 'manual'; SUB => 'receita';
// sem custo => 'sem-custo') e mostra o custoManual do produto vs. o que a média ponderada das
// compras DARIA (compraEstoqueService.recalcularCustoDetalhado, SEM gravar), para revelar
// custoManual travado, produto duplicado (homônimo) e divergência de unidade (kg x UN).
// NENHUMA escrita — só findMany/findFirst/findUnique + calcularCusto (read-only).
router.get('/diag-receita-custo', async (req, res) => {
    try {
        const pcpReceitaService = require('../services/pcpReceitaService');
        const { custoMedioPonderado } = require('../services/compraEstoqueService');

        const nome = (req.query.nome || '').trim();
        const insumo = (req.query.insumo || '').trim();
        if (!nome && !insumo) {
            return res.status(400).json({
                error: 'Informe ao menos um parâmetro: ?nome=<parte do nome da receita> e/ou ?insumo=<parte do nome do item PCP>. Ex.: /diag-receita-custo?nome=Palmito%20Tortinha&insumo=palmito'
            });
        }

        const arred = (v, casas) => { const f = 10 ** casas; return Math.round(Number(v || 0) * f) / f; };
        const num = (v) => Number(v || 0);

        // Mesma ordenação de compraEstoqueService.compararPorCriacao (criadoEm, estoqueAnterior, id).
        const compararPorCriacao = (a, b) => {
            const ta = new Date(a.criadoEm || 0).getTime();
            const tb = new Date(b.criadoEm || 0).getTime();
            if (ta !== tb) return ta - tb;
            const ea = a.estoqueAnterior != null ? num(a.estoqueAnterior) : -Infinity;
            const eb = b.estoqueAnterior != null ? num(b.estoqueAnterior) : -Infinity;
            if (ea !== eb) return ea - eb;
            return String(a.id || '').localeCompare(String(b.id || ''));
        };

        // Reproduz recalcularCustoDetalhado (linhas 562-611) SEM gravar. casas: 2 (produto) | 4 (itemPcp).
        const simularCusto = async ({ produtoId, itemPcpId }, casas) => {
            const where = { estornado: false };
            if (produtoId) where.produtoId = produtoId;
            else if (itemPcpId) where.itemPcpId = itemPcpId;
            else return { simulado: null, motivo: 'sem-alvo', mediaSimplesPonderada: null, qtdCompras: 0 };

            const linhas = await prisma.compraItem.findMany({
                where,
                select: {
                    id: true, criadoEm: true, quantidade: true, custoUnitario: true,
                    estoqueAnterior: true, custoAnterior: true
                }
            });
            if (linhas.length === 0) return { simulado: null, motivo: 'sem-compras', mediaSimplesPonderada: null, qtdCompras: 0 };
            const compras = [...linhas].sort(compararPorCriacao);

            // Semente: 1ª compra com estoqueAnterior != null (as anteriores já estão nesse retrato).
            let inicio = compras.findIndex((c) => c.estoqueAnterior != null);
            let est = 0, custo = 0;
            if (inicio >= 0) {
                est = Math.max(num(compras[inicio].estoqueAnterior), 0);
                custo = compras[inicio].custoAnterior != null ? num(compras[inicio].custoAnterior) : 0;
            } else {
                inicio = 0;
            }
            for (let k = inicio; k < compras.length; k++) {
                const qtd = num(compras[k].quantidade);
                if (qtd <= 0) continue;
                custo = custoMedioPonderado(est, custo, qtd, num(compras[k].custoUnitario));
                est += qtd;
            }
            // Referência p/ o dono: média aritmética ponderada por quantidade (ignora semente).
            let somaVal = 0, somaQtd = 0;
            for (const c of compras) {
                const q = num(c.quantidade);
                if (q > 0) { somaVal += q * num(c.custoUnitario); somaQtd += q; }
            }
            const mediaSimplesPonderada = somaQtd > 0 ? arred(somaVal / somaQtd, casas) : null;

            if (!(custo > 0)) return { simulado: null, motivo: 'custo-zero', mediaSimplesPonderada, qtdCompras: linhas.length };
            return { simulado: arred(custo, casas), motivo: 'ok', mediaSimplesPonderada, qtdCompras: linhas.length };
        };

        const SELECT_COMPRA = {
            id: true, dataCompra: true, criadoEm: true, quantidade: true, custoUnitario: true,
            valorTotal: true, estoqueAnterior: true, custoAnterior: true, custoPosterior: true,
            numeroNota: true, descricaoFornecedor: true, unidade: true, unidadeFornecedor: true,
            fatorConversao: true, estornado: true
        };
        // Ativas (asc, até 20) + últimas 5 estornadas do mesmo alvo.
        const carregarCompras = async ({ produtoId, itemPcpId }) => {
            if (!produtoId && !itemPcpId) return { ativas: [], estornadas: [] };
            const base = produtoId ? { produtoId } : { itemPcpId };
            const [ativas, estornadas] = await Promise.all([
                prisma.compraItem.findMany({
                    where: { ...base, estornado: false },
                    orderBy: { criadoEm: 'asc' }, take: 20, select: SELECT_COMPRA
                }),
                prisma.compraItem.findMany({
                    where: { ...base, estornado: true },
                    orderBy: { criadoEm: 'desc' }, take: 5, select: SELECT_COMPRA
                })
            ]);
            return { ativas, estornadas };
        };

        const SELECT_PRODUTO = {
            id: true, nome: true, codigo: true, unidade: true,
            custoManual: true, custoMedio: true, controlaEstoque: true, estoqueTotal: true
        };

        // Unidades divergentes? (produto/compras x unidade do item na receita) — pega kg x UN.
        const norm = (u) => String(u || '').trim().toUpperCase();
        const calcAlertaUnidade = (unidadeReceita, produtoUnidade, compras) => {
            const alvo = norm(unidadeReceita);
            if (!alvo) return false;
            const unids = [produtoUnidade, ...compras.map((c) => c.unidade)]
                .map(norm).filter(Boolean);
            return unids.some((u) => u !== alvo);
        };

        // Bloco completo de um "alvo" (produto e/ou itemPcp): simulação + compras + unidade.
        const analisarAlvo = async ({ produtoId, itemPcpId, unidadeReceita }) => {
            const [compProd, compItem] = await Promise.all([
                produtoId ? carregarCompras({ produtoId }) : Promise.resolve({ ativas: [], estornadas: [] }),
                itemPcpId ? carregarCompras({ itemPcpId }) : Promise.resolve({ ativas: [], estornadas: [] })
            ]);
            return { compProd, compItem };
        };

        // ---- produtosHomonimos: mesmo termo buscado (ou PALMITO) — detecta produto duplicado.
        const termoHom = (insumo || nome || 'PALMITO').trim();
        const produtosHomonimos = await prisma.produto.findMany({
            where: { nome: { contains: termoHom, mode: 'insensitive' } },
            select: SELECT_PRODUTO,
            orderBy: { nome: 'asc' },
            take: 50
        });

        const resposta = {
            parametros: { nome: nome || null, insumo: insumo || null, termoHomonimos: termoHom },
            receitas: [],
            insumos: [],
            produtosHomonimos
        };

        // ---- RECEITAS (por nome do item PCP produzido pela receita) ----
        if (nome) {
            const includeItens = {
                itemPcp: { select: { id: true, nome: true, unidade: true, tipo: true } },
                itens: {
                    orderBy: [{ ordem: 'asc' }, { ordemEtapa: 'asc' }],
                    include: {
                        itemPcp: {
                            select: {
                                id: true, nome: true, tipo: true, unidade: true,
                                produtoId: true, custoUnitario: true,
                                produto: { select: SELECT_PRODUTO }
                            }
                        }
                    }
                }
            };
            let receitas = await prisma.receita.findMany({
                where: { status: 'ativa', itemPcp: { nome: { contains: nome, mode: 'insensitive' } } },
                orderBy: { versao: 'desc' }, take: 5, include: includeItens
            });
            if (receitas.length === 0) {
                // Sem ativa: a(s) mais recente(s) por versão.
                receitas = await prisma.receita.findMany({
                    where: { itemPcp: { nome: { contains: nome, mode: 'insensitive' } } },
                    orderBy: { versao: 'desc' }, take: 5, include: includeItens
                });
            }

            for (const rec of receitas) {
                const itensOut = [];
                for (const item of rec.itens) {
                    const ip = item.itemPcp;
                    const qtd = num(item.quantidade);

                    // MESMA leitura de calcularCusto:534-544 (+ ramo SUB 512-533).
                    let custoUnitarioFinal = 0;
                    let fonteUsada = 'sem-custo';
                    if (ip?.tipo === 'SUB') {
                        const sub = await prisma.receita.findFirst({
                            where: {
                                itemPcpId: ip.id, status: 'ativa',
                                dataInicioVigencia: { lte: new Date() },
                                OR: [{ dataFimVigencia: null }, { dataFimVigencia: { gte: new Date() } }]
                            },
                            orderBy: { versao: 'desc' }, select: { id: true }
                        });
                        if (sub) {
                            const custoSub = await pcpReceitaService.calcularCusto(sub.id);
                            custoUnitarioFinal = custoSub.custoPorUnidade;
                            fonteUsada = 'receita';
                        } else if (ip.custoUnitario != null && num(ip.custoUnitario) > 0) {
                            custoUnitarioFinal = num(ip.custoUnitario); fonteUsada = 'manual';
                        } else {
                            fonteUsada = 'sem-custo';
                        }
                    } else {
                        const compraProd = ip?.produto?.custoManual != null ? num(ip.produto.custoManual) : 0;
                        const manualItem = ip?.custoUnitario != null ? num(ip.custoUnitario) : 0;
                        if (compraProd > 0) { custoUnitarioFinal = compraProd; fonteUsada = 'compra'; }
                        else if (manualItem > 0) { custoUnitarioFinal = manualItem; fonteUsada = 'manual'; }
                        else { custoUnitarioFinal = 0; fonteUsada = 'sem-custo'; }
                    }
                    const custoUnitFinalR = arred(custoUnitarioFinal, 4);
                    const custoTotalItem = arred(custoUnitarioFinal * qtd, 4);

                    const { compProd, compItem } = await analisarAlvo({
                        produtoId: ip?.produtoId, itemPcpId: ip?.id, unidadeReceita: ip?.unidade
                    });

                    // Simulação do custo travado (produto: 2 casas; itemPcp: 4 casas).
                    let produtoOut = null;
                    if (ip?.produtoId && ip.produto) {
                        const sim = await simularCusto({ produtoId: ip.produtoId }, 2);
                        const atual = ip.produto.custoManual != null ? num(ip.produto.custoManual) : null;
                        produtoOut = {
                            ...ip.produto,
                            custoManualSimulacao: {
                                custoManualAtual: atual,
                                custoManualSimulado: sim.simulado,
                                batem: (sim.simulado != null && atual != null) ? Math.abs(atual - sim.simulado) < 0.005 : false,
                                motivoSimulacao: sim.motivo,
                                custoMediaSimplesCompras: sim.mediaSimplesPonderada,
                                qtdComprasValidas: sim.qtdCompras
                            }
                        };
                    }
                    const simItem = await simularCusto({ itemPcpId: ip?.id }, 4);
                    const atualItem = ip?.custoUnitario != null ? num(ip.custoUnitario) : null;

                    const alertaUnidade =
                        calcAlertaUnidade(ip?.unidade, ip?.produto?.unidade, compProd.ativas) ||
                        calcAlertaUnidade(ip?.unidade, null, compItem.ativas);

                    itensOut.push({
                        itemPcp: {
                            id: ip?.id, nome: ip?.nome, tipo: ip?.tipo, unidade: ip?.unidade,
                            produtoId: ip?.produtoId, custoUnitario: ip?.custoUnitario,
                            custoUnitarioSimulacao: {
                                atual: atualItem,
                                simulado: simItem.simulado,
                                batem: (simItem.simulado != null && atualItem != null) ? Math.abs(atualItem - simItem.simulado) < 0.005 : false,
                                motivo: simItem.motivo,
                                mediaSimplesCompras: simItem.mediaSimplesPonderada
                            }
                        },
                        produto: produtoOut,
                        quantidade: item.quantidade,
                        unidadeReceita: ip?.unidade,
                        fonteUsada,
                        custoUnitarioFinal: custoUnitFinalR,
                        custoTotalItem,
                        alertaUnidade,
                        comprasProduto: compProd.ativas,
                        comprasItemPcp: compItem.ativas,
                        comprasEstornadas: { produto: compProd.estornadas, itemPcp: compItem.estornadas }
                    });
                }

                // custoTotalReceita / custoPorUnidade pelo PRÓPRIO service (bate com o PDF).
                let custoService = null;
                try {
                    const c = await pcpReceitaService.calcularCusto(rec.id);
                    custoService = {
                        custoTotalReceita: c.custoTotal,
                        custoPorUnidade: c.custoPorUnidade,
                        temCustoFaltando: c.temCustoFaltando,
                        rendimentoLiquido: c.rendimentoLiquido
                    };
                } catch (e) {
                    custoService = { erro: e.message };
                }

                resposta.receitas.push({
                    id: rec.id,
                    nome: rec.nome,
                    versao: rec.versao,
                    status: rec.status,
                    rendimentoBase: rec.rendimentoBase,
                    perdaPercentual: rec.perdaPercentual,
                    itemPcpResultado: rec.itemPcp ? { id: rec.itemPcp.id, nome: rec.itemPcp.nome, unidade: rec.itemPcp.unidade, tipo: rec.itemPcp.tipo } : null,
                    itens: itensOut,
                    ...custoService
                });
            }
        }

        // ---- INSUMOS (itens PCP por nome) ----
        if (insumo) {
            const itens = await prisma.itemPcp.findMany({
                where: { nome: { contains: insumo, mode: 'insensitive' } },
                orderBy: { nome: 'asc' }, take: 10,
                select: {
                    id: true, nome: true, tipo: true, unidade: true,
                    produtoId: true, custoUnitario: true,
                    produto: { select: SELECT_PRODUTO }
                }
            });
            for (const ip of itens) {
                const { compProd, compItem } = await analisarAlvo({
                    produtoId: ip.produtoId, itemPcpId: ip.id, unidadeReceita: ip.unidade
                });

                let produtoOut = null;
                if (ip.produtoId && ip.produto) {
                    const sim = await simularCusto({ produtoId: ip.produtoId }, 2);
                    const atual = ip.produto.custoManual != null ? num(ip.produto.custoManual) : null;
                    produtoOut = {
                        ...ip.produto,
                        custoManualSimulacao: {
                            custoManualAtual: atual,
                            custoManualSimulado: sim.simulado,
                            batem: (sim.simulado != null && atual != null) ? Math.abs(atual - sim.simulado) < 0.005 : false,
                            motivoSimulacao: sim.motivo,
                            custoMediaSimplesCompras: sim.mediaSimplesPonderada,
                            qtdComprasValidas: sim.qtdCompras
                        }
                    };
                }
                const simItem = await simularCusto({ itemPcpId: ip.id }, 4);
                const atualItem = ip.custoUnitario != null ? num(ip.custoUnitario) : null;
                const alertaUnidade =
                    calcAlertaUnidade(ip.unidade, ip.produto?.unidade, compProd.ativas) ||
                    calcAlertaUnidade(ip.unidade, null, compItem.ativas);

                resposta.insumos.push({
                    itemPcp: {
                        id: ip.id, nome: ip.nome, tipo: ip.tipo, unidade: ip.unidade,
                        produtoId: ip.produtoId, custoUnitario: ip.custoUnitario,
                        custoUnitarioSimulacao: {
                            atual: atualItem,
                            simulado: simItem.simulado,
                            batem: (simItem.simulado != null && atualItem != null) ? Math.abs(atualItem - simItem.simulado) < 0.005 : false,
                            motivo: simItem.motivo,
                            mediaSimplesCompras: simItem.mediaSimplesPonderada
                        }
                    },
                    produto: produtoOut,
                    alertaUnidade,
                    comprasProduto: compProd.ativas,
                    comprasItemPcp: compItem.ativas,
                    comprasEstornadas: { produto: compProd.estornadas, itemPcp: compItem.estornadas }
                });
            }
        }

        res.json(resposta);
    } catch (error) {
        console.error('[admin-exec] diag-receita-custo:', error);
        res.status(500).json({ error: error.message });
    }
});

// POST /api/admin-exec/anexos-migrar-pdf-contas-pagar — espelha cada contas_pagar.pdfPath em `anexos`
// (chaveLegado 'pdf:<contaId>'). Idempotente; não move nem copia arquivo.
// SEGURO POR PADRÃO: sem parâmetro (ou ?dry=1, que vence ?gravar=1) só SIMULA. Grava apenas com ?gravar=1.
// PDF cujo arquivo sumiu também ganha o anexo (tamanho 0; abrir = ARQUIVO_PERDIDO) e continua em `contasComArquivoSumido`.
// ?limite=N (padrão 200, máx 5000) processa em lotes; a resposta traz `restantes` (repita até 0).
router.post('/anexos-migrar-pdf-contas-pagar', async (req, res) => {
    try {
        const dry = req.query.dry === '1' || req.query.gravar !== '1'; // dry=1 sempre vence
        res.json(await require('../services/anexoService').migrarPdfLegado({ dry, limite: req.query.limite }));
    } catch (err) {
        console.error('[anexos-migrar-pdf-contas-pagar]', err);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/diag-contas-pagar-pdf — onde estão (ou não) os PDFs anexados às despesas.
// ?limpar=1 zera o pdfPath das despesas cujo arquivo sumiu (tira o selo "PDF" da lista).
router.get('/diag-contas-pagar-pdf', async (req, res) => {
    try {
        const fs = require('fs');
        const path = require('path');
        const DIR_NOVO = path.join(__dirname, '../uploads/contas-pagar');
        const DIR_LEGADO = path.join(__dirname, '../../uploads/contas-pagar');

        const listar = (dir) => {
            try { return fs.readdirSync(dir); } catch { return null; } // null = pasta não existe
        };
        const pastas = {
            novo: { caminho: DIR_NOVO, arquivos: listar(DIR_NOVO) },
            legado: { caminho: DIR_LEGADO, arquivos: listar(DIR_LEGADO) },
            // referência: pastas que sabidamente sobrevivem a deploy
            certificado: { caminho: path.join(__dirname, '../uploads/certificado'), arquivos: listar(path.join(__dirname, '../uploads/certificado')) },
            tarefas: { caminho: path.join(__dirname, '../uploads/tarefas'), arquivos: listar(path.join(__dirname, '../uploads/tarefas')) }
        };
        for (const k of Object.keys(pastas)) {
            pastas[k].qtd = pastas[k].arquivos ? pastas[k].arquivos.length : null;
            pastas[k].arquivos = pastas[k].arquivos ? pastas[k].arquivos.slice(0, 10) : null;
        }

        const contas = await prisma.contaPagar.findMany({
            where: { NOT: { pdfPath: null } },
            select: { id: true, descricao: true, pdfPath: true }
        });
        const achar = (p) => {
            if (!p) return null;
            if (fs.existsSync(p)) return p;
            const nome = path.basename(p);
            for (const d of [DIR_NOVO, DIR_LEGADO]) {
                const alt = path.join(d, nome);
                if (fs.existsSync(alt)) return alt;
            }
            return null;
        };
        const detalhe = contas.map((c) => ({ id: c.id, descricao: c.descricao, pdfPath: c.pdfPath, encontrado: achar(c.pdfPath) }));
        const perdidos = detalhe.filter((d) => !d.encontrado);

        let limpos = 0;
        if (req.query.limpar === '1' && perdidos.length) {
            const r = await prisma.contaPagar.updateMany({ where: { id: { in: perdidos.map((p) => p.id) } }, data: { pdfPath: null } });
            limpos = r.count;
        }

        res.json({
            cwd: process.cwd(),
            dirnameRota: __dirname,
            pastas,
            totalComPdfNoBanco: contas.length,
            ok: detalhe.length - perdidos.length,
            perdidos: perdidos.length,
            listaPerdidos: perdidos.slice(0, 20).map((p) => ({ id: p.id, descricao: p.descricao, pdfPath: p.pdfPath })),
            limpos
        });
    } catch (error) {
        console.error('[admin-exec] diag-contas-pagar-pdf:', error);
        res.status(500).json({ error: error.message });
    }
});

// GET /api/admin-exec/diag-uploads-persistencia — prova que a pasta de upload sobrevive ao deploy.
// ?gravar=1 escreve um arquivo carimbado em backend/uploads/contas-pagar; chamando de novo DEPOIS
// de uma publicação, o arquivo tem que continuar lá. ?apagar=1 remove os arquivos de teste.
router.get('/diag-uploads-persistencia', async (req, res) => {
    try {
        const fs = require('fs');
        const path = require('path');
        const DIR = path.join(__dirname, '../uploads/contas-pagar');
        if (!fs.existsSync(DIR)) fs.mkdirSync(DIR, { recursive: true });

        if (req.query.gravar === '1') {
            const nome = `_teste-persistencia-${Date.now()}.pdf`;
            fs.writeFileSync(path.join(DIR, nome), '%PDF-1.4\n% teste de persistencia do volume\n%%EOF\n');
        }
        if (req.query.apagar === '1') {
            for (const f of fs.readdirSync(DIR)) {
                if (f.startsWith('_teste-persistencia-')) fs.unlinkSync(path.join(DIR, f));
            }
        }

        const arquivos = fs.readdirSync(DIR).map((f) => {
            const st = fs.statSync(path.join(DIR, f));
            return { nome: f, bytes: st.size, criadoEm: st.mtime.toISOString() };
        });
        res.json({ dir: DIR, total: arquivos.length, testes: arquivos.filter((a) => a.nome.startsWith('_teste-persistencia-')), arquivos: arquivos.slice(0, 30) });
    } catch (error) {
        console.error('[admin-exec] diag-uploads-persistencia:', error);
        res.status(500).json({ error: error.message });
    }
});

// GET /api/admin-exec/diag-checklist-arquivo?caminho=/uploads/checklists-veiculo/... — SOMENTE LEITURA.
// Devolve os bytes de uma foto de checklist/modelo de veículo do volume. Só aceita caminhos sob
// /uploads/checklists-veiculo/ ou /uploads/veiculos/, extensão de imagem, e que (após realpath)
// fiquem dentro de backend/uploads (sem `..`, sem symlink que escape).
router.get('/diag-checklist-arquivo', async (req, res) => {
    try {
        const fs = require('fs');
        const path = require('path');
        const caminho = String(req.query.caminho || '');
        const okPrefixo = caminho.startsWith('/uploads/checklists-veiculo/') || caminho.startsWith('/uploads/veiculos/');
        const ext = path.extname(caminho).toLowerCase();
        const TIPOS = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
        if (!okPrefixo || !TIPOS[ext] || caminho.includes('\0') || caminho.split('/').includes('..')) {
            return res.status(400).json({ error: 'Caminho não permitido.' });
        }
        const BASE = path.join(__dirname, '../uploads');
        let baseReal;
        try { baseReal = await fs.promises.realpath(BASE); }
        catch { return res.status(404).json({ error: 'Arquivo não encontrado.' }); }
        const alvo = path.resolve(BASE, '.' + caminho.slice('/uploads'.length));
        let real;
        try { real = await fs.promises.realpath(alvo); }
        catch { return res.status(404).json({ error: 'Arquivo não encontrado.' }); }
        if (!real.startsWith(baseReal + path.sep)) {
            return res.status(400).json({ error: 'Caminho não permitido.' });
        }
        const st = await fs.promises.stat(real);
        if (!st.isFile()) return res.status(404).json({ error: 'Arquivo não encontrado.' });
        res.set('Cache-Control', 'no-store');
        res.type(TIPOS[ext]);
        res.send(await fs.promises.readFile(real));
    } catch (error) {
        console.error('[admin-exec] diag-checklist-arquivo:', error);
        res.status(500).json({ error: error.message });
    }
});

// GET /api/admin-exec/diag-checklist-fotos?veiculoId=&data=YYYY-MM-DD — SOMENTE LEITURA.
// Lista as fotos dos checklists do veículo no dia + os modelos ativos, p/ achar os caminhos reais.
router.get('/diag-checklist-fotos', async (req, res) => {
    try {
        const { veiculoId, data } = req.query;
        if (!veiculoId || !/^\d{4}-\d{2}-\d{2}$/.test(String(data || ''))) {
            return res.status(400).json({ error: 'Informe veiculoId e data=YYYY-MM-DD.' });
        }
        const brt = (d) => d ? d.toLocaleString('sv-SE', { timeZone: 'America/Sao_Paulo' }).replace(' ', 'T') + '-03:00' : null;
        const checklists = await prisma.checklistVeiculo.findMany({
            where: { veiculoId: String(veiculoId), dataReferencia: String(data) },
            select: {
                id: true, momento: true, status: true, veredito: true, vendedorId: true,
                fotos: {
                    select: { id: true, checklistId: true, angulo: true, caminho: true, ativa: true, statusIa: true, leituras: true, criadoEm: true },
                    orderBy: { criadoEm: 'asc' },
                },
            },
            orderBy: { criadoEm: 'asc' },
        });
        const modelos = await prisma.veiculoFotoModelo.findMany({
            where: { veiculoId: String(veiculoId), ativa: true },
            select: { angulo: true, caminho: true, criadoEm: true },
            orderBy: [{ angulo: 'asc' }, { criadoEm: 'asc' }],
        });
        const fotos = [];
        for (const c of checklists) {
            for (const f of c.fotos) {
                fotos.push({
                    id: f.id, checklistId: f.checklistId, momento: c.momento, angulo: f.angulo,
                    caminho: f.caminho, ativa: f.ativa, statusIa: f.statusIa, leituras: f.leituras, criadoEm: brt(f.criadoEm),
                });
            }
        }
        res.json({
            checklists: checklists.map((c) => ({ id: c.id, momento: c.momento, status: c.status, veredito: c.veredito, vendedorId: c.vendedorId })),
            fotos,
            modelos: modelos.map((m) => ({ angulo: m.angulo, caminho: m.caminho, criadoEm: brt(m.criadoEm) })),
        });
    } catch (error) {
        console.error('[admin-exec] diag-checklist-fotos:', error);
        res.status(500).json({ error: error.message });
    }
});

// GET /api/admin-exec/testar-alerta-certificado — roda o alerta de validade do A1 na hora.
// Se faltar > 30 dias, só retorna { dias, alertado:false } (não envia WhatsApp) — seguro p/ testar.
router.get('/testar-alerta-certificado', async (req, res) => {
    try {
        const certificadoService = require('../services/certificadoService');
        const r = await certificadoService.alertarValidadeCertificado();
        res.json(r);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/diag-parcela-ca?nota=1802  — diagnóstico de edição de vencimento no CA
router.get('/diag-parcela-ca', async (req, res) => {
    try {
        const { nota } = req.query;
        if (!nota) return res.status(400).json({ error: 'Informe ?nota=NUMERO' });

        const conta = await prisma.contaPagar.findFirst({
            where: { OR: [{ numeroNota: String(nota) }, { descricao: { contains: String(nota) } }] },
            include: { parcelas: { orderBy: { numeroParcela: 'asc' } } },
            orderBy: { criadoEm: 'desc' }
        });
        if (!conta) return res.json({ ok: false, motivo: `Nenhuma conta com nota "${nota}"` });

        const parcelasLocal = conta.parcelas.map((p) => ({
            id: p.id, numeroParcela: p.numeroParcela, status: p.status,
            dataVencimentoLocal: p.dataVencimento, valorLocal: p.valor, idParcelaCA: p.idParcelaCA
        }));

        // Estado REAL no CA da 1ª parcela mapeada (mostra o nome/valor do campo de vencimento no CA)
        let parcelaCA = null;
        const mapeada = conta.parcelas.find((p) => p.idParcelaCA);
        if (mapeada) {
            try {
                const det = await contaAzulService.buscarParcelaDetalhe(mapeada.idParcelaCA);
                parcelaCA = {
                    idParcelaCA: mapeada.idParcelaCA,
                    versao: det?.versao,
                    status: det?.status, status_traduzido: det?.status_traduzido,
                    data_vencimento: det?.data_vencimento, vencimento: det?.vencimento,
                    total: det?.total, valor_composicao: det?.valor_composicao,
                    _chaves: Object.keys(det || {})
                };
            } catch (e) {
                parcelaCA = { erro: e.response?.data || e.message };
            }
        }

        const logs = await prisma.syncLog.findMany({
            where: { tipo: { in: ['PARCELA_ATUALIZAR', 'PARCELA_DETALHE'] } },
            orderBy: { dataHora: 'desc' }, take: 8,
            select: { tipo: true, status: true, mensagem: true, requestMethod: true, responseStatus: true, responseBody: true, dataHora: true }
        });

        res.json({
            ok: true,
            conta: { id: conta.id, descricao: conta.descricao, numeroNota: conta.numeroNota, statusEnvioCA: conta.statusEnvioCA, idEventoCA: conta.idEventoCA },
            parcelasLocal, parcelaCA, logsRecentes: logs
        });
    } catch (error) {
        console.error('[admin-exec] Erro diag-parcela-ca:', error);
        res.status(500).json({ error: error.message });
    }
});

// GET /api/admin-exec/diag-conciliacao?nota=858860  (ou ?busca=produpan)
// SOMENTE LEITURA: refaz a busca de conciliação ao vivo no CA e mostra por que casou/ não casou.
router.get('/diag-conciliacao', async (req, res) => {
    try {
        const { nota, busca } = req.query;
        const BASE = 'https://api-v2.contaazul.com';
        const fmtDataCA = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
        const round2 = (v) => Math.round(Number(v) * 100) / 100;

        const where = nota
            ? { numeroNota: { contains: String(nota) } }
            : { OR: [
                { descricao: { contains: String(busca || ''), mode: 'insensitive' } },
                { fornecedor: { razaoSocial: { contains: String(busca || ''), mode: 'insensitive' } } }
              ] };
        const contas = await prisma.contaPagar.findMany({ where, orderBy: { criadoEm: 'desc' }, take: 3, include: { fornecedor: true, parcelas: true } });
        if (contas.length === 0) return res.json({ erro: 'Nenhuma conta encontrada no app', where });

        const info = {
            contasApp: contas.map(c => ({
                id: c.id, numeroNota: c.numeroNota, valorTotal: Number(c.valorTotal),
                statusEnvioCA: c.statusEnvioCA, idEventoCA: c.idEventoCA, erroEnvioCA: c.erroEnvioCA,
                fornecedorCaId: c.fornecedor?.contaAzulId,
                vencs: c.parcelas.map(p => fmtDataCA(p.dataVencimento))
            }))
        };

        const conta = contas[0];
        const numero = String(conta.numeroNota || '').trim();
        const datas = conta.parcelas.map(p => new Date(p.dataVencimento).getTime()).filter(t => !isNaN(t));
        const bc = new Date(conta.competencia || Date.now()).getTime(); if (!isNaN(bc)) datas.push(bc);
        const JAN = 45 * 24 * 60 * 60 * 1000;
        const de = fmtDataCA(new Date(Math.min(...datas) - JAN));
        const ate = fmtDataCA(new Date(Math.max(...datas) + JAN));
        const statusQS = ['RECEBIDO', 'EM_ABERTO', 'ATRASADO', 'RECEBIDO_PARCIAL', 'RENEGOCIADO', 'PERDIDO'].map(s => `&status=${s}`).join('');
        const url = `${BASE}/v1/financeiro/eventos-financeiros/contas-a-pagar/buscar?pagina=1&tamanho_pagina=100&data_vencimento_de=${de}&data_vencimento_ate=${ate}${statusQS}`;

        const valorConta = round2(Number(conta.valorTotal || 0));
        const alvoForn = String(conta.fornecedor?.razaoSocial || 'produpan').toLowerCase().split(' ')[0];
        const candidatos = [];
        let pagina = 1, totalItens = null, itensVarridos = 0;
        try {
            while (pagina <= 10) {
                const purl = `${BASE}/v1/financeiro/eventos-financeiros/contas-a-pagar/buscar?pagina=${pagina}&tamanho_pagina=100&data_vencimento_de=${de}&data_vencimento_ate=${ate}${statusQS}`;
                const resp = await contaAzulService._axiosGet(purl, 'DIAG_CONCILIA');
                const itens = resp.data?.itens || resp.data?.items || [];
                totalItens = Number(resp.data?.itens_totais || totalItens || 0);
                itensVarridos += itens.length;
                for (const it of itens) {
                    const totalIt = round2(Number(it.total ?? it.nao_pago ?? 0));
                    const desc = String(it.descricao || '');
                    const forn = String(it.fornecedor?.nome || '');
                    const valorBate = Math.abs(totalIt - valorConta) < 0.01;
                    const numNaDesc = numero && desc.includes(numero);
                    const pareceForn = forn.toLowerCase().includes(alvoForn) || desc.toLowerCase().includes('produpan') || desc.includes('858860');
                    if (valorBate || numNaDesc || pareceForn) {
                        let det = {};
                        try {
                            const d = await contaAzulService._axiosGet(`${BASE}/v1/financeiro/eventos-financeiros/parcelas/${it.id}`, 'DIAG_DET');
                            const ev = d.data?.evento || {};
                            det = { evento_id: ev.id, codigo_referencia: ev.codigo_referencia, origem: ev.origem, evento_descricao: ev.descricao };
                        } catch (e) { det = { erroDetalhe: e.message }; }
                        candidatos.push({ parcelaId: it.id, total: totalIt, descricao: desc, fornecedor: forn, valorBate, numeroAppNaDesc: numNaDesc, ...det });
                    }
                }
                if (itens.length < 100) break;
                if (totalItens && pagina * 100 >= totalItens) break;
                pagina++;
            }
        } catch (e) {
            info.buscaErro = e.response?.status ? `HTTP ${e.response.status}: ${JSON.stringify(e.response.data).slice(0, 300)}` : e.message;
        }
        info.busca = { numeroApp: numero, de, ate, itens_totais: totalItens, itensVarridos, paginas: pagina };
        info.candidatos = candidatos;

        // Chama a função REAL de conciliação para confirmar o que ela adotaria hoje (só leitura).
        try {
            const contasPagarCaSyncService = require('../services/contasPagarCaSyncService');
            const adotaria = await contasPagarCaSyncService._encontrarEventoPorNumeroNota(conta);
            info.conciliacaoReal = { adotariaEventoId: adotaria || null };
        } catch (e) {
            info.conciliacaoReal = { erro: e.message };
        }

        // Testa a busca de fornecedor por documento (dedup de cadastro no CA).
        try {
            const cnpj = conta.fornecedor?.cnpjCpf;
            const achado = cnpj ? await contaAzulService.buscarFornecedorPorDocumento(cnpj) : null;
            info.fornecedorNoCA = { cnpj: cnpj || null, appUsaContaAzulId: conta.fornecedor?.contaAzulId || null, buscaPorDocumentoRetornou: achado };
        } catch (e) {
            info.fornecedorNoCA = { erro: e.message };
        }
        res.json(info);
    } catch (error) {
        res.status(500).json({ error: error.message, stack: (error.stack || '').split('\n').slice(0, 5) });
    }
});

// POST /api/admin-exec/kitfesta-reenviar-whatsapp/:numero
// Reenvia (ou envia) ao celular do cliente a confirmação de um pedido do Kit Festa.
// Útil para pedidos criados antes do recurso entrar no ar ou que falharam no envio.
router.post('/kitfesta-reenviar-whatsapp/:numero', async (req, res) => {
    try {
        const numero = parseInt(req.params.numero, 10);
        if (!numero) return res.status(400).json({ error: 'Número de pedido inválido.' });
        const pedido = await prisma.kitFestaPedido.findUnique({ where: { numero } });
        if (!pedido) return res.status(404).json({ error: 'Pedido Kit Festa não encontrado.' });
        const webhookService = require('../services/webhookService');
        const result = await webhookService.notificarPedidoKitFesta(pedido.id);
        res.json({ numero, telefoneCliente: pedido.telefoneCliente, ...result });
    } catch (error) {
        console.error('[admin-exec] Erro kitfesta-reenviar-whatsapp:', error);
        res.status(500).json({ ok: false, motivo: error.message });
    }
});

// GET /api/admin-exec/diag-colunas
// SOMENTE LEITURA. Conta, por tabela, colunas vivas vs "fantasma" (dropped) que
// ainda ocupam vaga no limite de 1600 do Postgres. Usado para diagnosticar o
// estoque de colunas mortas (ex.: tabela "clientes" no teto).
// ── POST /corrigir-tipo-condicao — corrige o tipo de pagamento de uma condição ──
// A condição "À vista - Funcionário" estava cadastrada como BOLETO_BANCARIO (venda a
// funcionário não é boleto — o pedido é especial e nem vai ao CA). Isso a fazia cair no filtro
// "Cobrança = Boleto" de Contas a Receber. Corrige o cadastro (tabela_precos) e o tipo gravado
// nos pedidos já feitos com essa condição.
// Body: { condicaoId: "4000", tipoNovo: "DINHEIRO", aplicar: false }  (aplicar=false → só simula)
router.post('/corrigir-tipo-condicao', async (req, res) => {
    try {
        const { condicaoId, tipoNovo, aplicar } = req.body || {};
        if (!condicaoId || !tipoNovo) {
            return res.status(400).json({ ok: false, error: 'Informe condicaoId e tipoNovo.' });
        }
        const condicao = await prisma.tabelaPreco.findUnique({ where: { id: String(condicaoId) } });
        if (!condicao) return res.status(404).json({ ok: false, error: 'Condição não encontrada.' });

        // `not` no Prisma exclui linhas null — daí o OR explícito para pegar também pedido sem tipo
        const alvoPedidos = {
            nomeCondicaoPagamento: condicao.nomeCondicao,
            OR: [{ tipoPagamento: { not: tipoNovo } }, { tipoPagamento: null }]
        };
        const pedidosAfetados = await prisma.pedido.count({ where: alvoPedidos });

        const resumo = {
            condicao: { id: condicao.id, nome: condicao.nomeCondicao, tipoAtual: condicao.tipoPagamento, tipoNovo },
            pedidosAfetados,
            aplicado: false
        };
        if (!aplicar) return res.json({ ok: true, simulacao: true, ...resumo });

        await prisma.tabelaPreco.update({ where: { id: condicao.id }, data: { tipoPagamento: tipoNovo } });
        const upd = await prisma.pedido.updateMany({ where: alvoPedidos, data: { tipoPagamento: tipoNovo } });
        res.json({ ok: true, simulacao: false, ...resumo, aplicado: true, pedidosAtualizados: upd.count });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

router.get('/diag-colunas', async (req, res) => {
    try {
        const linhas = await prisma.$queryRawUnsafe(`
            SELECT
                c.relname AS tabela,
                count(*) FILTER (WHERE a.attnum > 0 AND NOT a.attisdropped)::int AS colunas_vivas,
                count(*) FILTER (WHERE a.attnum > 0 AND a.attisdropped)::int     AS colunas_fantasma,
                count(*) FILTER (WHERE a.attnum > 0)::int                        AS total_slots
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            JOIN pg_attribute a ON a.attrelid = c.oid
            WHERE n.nspname = 'public' AND c.relkind = 'r'
            GROUP BY c.relname
            ORDER BY total_slots DESC
            LIMIT 40
        `);
        res.json({ ok: true, limiteMaximo: 1600, tabelas: linhas });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/recalcular-dia/:diaSigla
// Recalcula insights + orientação para todos os clientes de um dia de rota
router.post('/recalcular-dia/:diaSigla', async (req, res) => {
    const sigla = (req.params.diaSigla || '').toUpperCase().trim();
    const DIAS_VALIDOS = ['SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB', 'DOM'];

    if (!DIAS_VALIDOS.includes(sigla)) {
        return res.status(400).json({ error: `Sigla inválida. Use: ${DIAS_VALIDOS.join(', ')}` });
    }

    try {
        const clientes = await prisma.cliente.findMany({
            where: { Ativo: true, Dia_de_venda: { not: null } },
            select: { UUID: true, Nome: true, NomeFantasia: true, Dia_de_venda: true },
        });

        const filtrados = clientes.filter(c =>
            c.Dia_de_venda.toUpperCase().split(',').map(d => d.trim()).includes(sigla)
        );

        const resultados = [];
        for (const c of filtrados) {
            const insight = await clienteInsightService.recalcularCliente(c.UUID);
            const cat = insight ? orientacaoService.CATALOGO[insight.insightPrincipalTipo] : null;
            resultados.push({
                clienteId: c.UUID,
                nome: c.NomeFantasia || c.Nome,
                cenario: insight?.insightPrincipalTipo ?? null,
                situacao: cat?.situacao ?? null,
                objetivo: cat?.objetivo ?? null,
                canalRecomendado: cat?.canalRecomendado ?? null,
                acaoSugerida: cat?.acaoSugerida ?? null,
                statusRecompra: insight?.statusRecompra ?? null,
                diasSemComprar: insight?.diasSemComprar ?? null,
                ticketRecente: insight?.ticketMedioRecente ? Number(insight.ticketMedioRecente).toFixed(2) : null,
                variacaoTicket: insight?.variacaoTicketPct ? Number(insight.variacaoTicketPct).toFixed(1) + '%' : null,
                atendimentosSemPedido30d: insight?.qtdAtendimentosSemPedido30d ?? null,
                ok: !!insight,
            });
        }

        res.json({ dia: sigla, total: filtrados.length, resultados });
    } catch (error) {
        console.error('[admin-exec] Erro recalcular-dia:', error);
        res.status(500).json({ error: error.message });
    }
});

// POST /api/admin-exec/ia-uso-backfill
// Importa o histórico antigo de uso da IA (ia_analise_logs, como_fazer_ia_usos, checklist_veiculo_fotos)
// para ia_uso_logs. Idempotente (refRetro único): pode rodar quantas vezes quiser sem duplicar.
router.post('/ia-uso-backfill', async (req, res) => {
    try {
        res.json({ ok: true, ...(await require('../services/iaUsoService').backfill()) });
    } catch (error) {
        console.error('[admin-exec] ia-uso-backfill:', error);
        res.status(500).json({ error: error.message });
    }
});

// POST /api/admin-exec/ia-uso-recalcular-custos
// Preenche custo_usd/custo_brl NULOS em ia_uso_logs com o preço resolvido (cadastrado > padrão). Idempotente.
router.post('/ia-uso-recalcular-custos', async (req, res) => {
    try {
        res.json({ ok: true, ...(await require('../services/iaUsoService').recalcularCustos()) });
    } catch (error) {
        console.error('[admin-exec] ia-uso-recalcular-custos:', error);
        res.status(500).json({ error: error.message });
    }
});

// POST /api/admin-exec/ia-dia/:diaSigla
// Gera orientação via IA (modelo configurado em aiProvider) para todos os clientes de um dia de rota
router.post('/ia-dia/:diaSigla', async (req, res) => {
    const sigla = (req.params.diaSigla || '').toUpperCase().trim();
    const DIAS_VALIDOS = ['SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB', 'DOM'];
    if (!DIAS_VALIDOS.includes(sigla)) {
        return res.status(400).json({ error: `Sigla inválida. Use: ${DIAS_VALIDOS.join(', ')}` });
    }
    try {
        const clientes = await prisma.cliente.findMany({
            where: { Ativo: true, Dia_de_venda: { not: null } },
            select: { UUID: true, Nome: true, NomeFantasia: true, Dia_de_venda: true }
        });
        const filtrados = clientes.filter(c =>
            c.Dia_de_venda.toUpperCase().split(',').map(d => d.trim()).includes(sigla)
        );
        const resultados = [];
        for (const c of filtrados) {
            try {
                const resultado = await orientacaoService.gerarOrientacaoIA(c.UUID, { disparadoPor: 'MANUAL' });
                resultados.push({ ok: true, ...resultado });
            } catch (err) {
                resultados.push({ ok: false, clienteId: c.UUID, nome: c.NomeFantasia || c.Nome, erro: err.message });
            }
        }
        res.json({ dia: sigla, total: filtrados.length, resultados });
    } catch (error) {
        console.error('[admin-exec] Erro ia-dia:', error);
        res.status(500).json({ error: error.message });
    }
});

// POST /api/admin-exec/migrate-ia-log
// Cria tabela ia_analise_logs se não existir (migração manual)
router.post('/migrate-ia-log', async (req, res) => {
    const steps = [];
    try {
        await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "ia_analise_logs" ("id" SERIAL NOT NULL, "cliente_id" TEXT NOT NULL, "vendedor_id" TEXT, "disparado_por" TEXT NOT NULL, "disparado_por_usuario_id" TEXT, "atendimento_id" INTEGER, "modelo" TEXT NOT NULL DEFAULT 'gpt-6-luna', "prompt_enviado" TEXT NOT NULL, "dados_entrada" JSONB NOT NULL, "resposta_ia" JSONB, "tokens_prompt" INTEGER, "tokens_resposta" INTEGER, "tokens_total" INTEGER, "duracao_ms" INTEGER, "sucesso" BOOLEAN NOT NULL DEFAULT true, "erro_msg" TEXT, "criado_em" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, CONSTRAINT "ia_analise_logs_pkey" PRIMARY KEY ("id"))`);
        steps.push('tabela criada');
        await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ia_analise_logs_cliente_id_idx" ON "ia_analise_logs"("cliente_id")`);
        steps.push('index cliente_id');
        await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ia_analise_logs_criado_em_idx" ON "ia_analise_logs"("criado_em" DESC)`);
        steps.push('index criado_em');
        await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ia_analise_logs_vendedor_id_idx" ON "ia_analise_logs"("vendedor_id")`);
        steps.push('index vendedor_id');
        await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "ia_analise_logs_disparado_por_idx" ON "ia_analise_logs"("disparado_por")`);
        steps.push('index disparado_por');
        // FK com verificação manual (DO $$ não é prepared statement)
        const [fkExiste] = await prisma.$queryRaw`SELECT COUNT(*) as c FROM information_schema.table_constraints WHERE constraint_name = 'ia_analise_logs_cliente_id_fkey'`;
        if (Number(fkExiste.c) === 0) {
            await prisma.$executeRawUnsafe(`ALTER TABLE "ia_analise_logs" ADD CONSTRAINT "ia_analise_logs_cliente_id_fkey" FOREIGN KEY ("cliente_id") REFERENCES "clientes"("UUID") ON DELETE RESTRICT ON UPDATE CASCADE`);
            steps.push('FK adicionada');
        } else {
            steps.push('FK já existe');
        }
        // Corrigir tipo da coluna atendimento_id de INTEGER para TEXT (fix UUID)
        try {
            await prisma.$executeRawUnsafe(`ALTER TABLE "ia_analise_logs" ALTER COLUMN "atendimento_id" TYPE TEXT USING "atendimento_id"::text`);
            steps.push('coluna atendimento_id convertida para TEXT');
        } catch (e) {
            steps.push(`atendimento_id já é TEXT ou erro: ${e.message}`);
        }
        res.json({ ok: true, steps, mensagem: 'Tabela ia_analise_logs criada/verificada com sucesso.' });
    } catch (error) {
        console.error('[admin-exec] Erro migrate-ia-log:', error);
        res.status(500).json({ error: error.message, steps });
    }
});

// GET /api/admin-exec/ia-log-status
// Diagnóstico: verifica se iaAnaliseLog está disponível no Prisma e conta registros
router.get('/ia-log-status', async (req, res) => {
    try {
        // 1. Conta via raw SQL (sempre funciona se a tabela existe)
        const [countRaw] = await prisma.$queryRaw`SELECT COUNT(*)::int as total FROM "ia_analise_logs"`;
        // 2. Testa se o model Prisma está disponível
        let prismaModelOk = false;
        let prismaCount = null;
        try {
            prismaCount = await prisma.iaAnaliseLog.count();
            prismaModelOk = true;
        } catch (e) {
            prismaModelOk = false;
        }
        res.json({
            tabelaExiste: true,
            totalRegistrosRaw: countRaw.total,
            prismaModelDisponivel: prismaModelOk,
            prismaCount,
        });
    } catch (error) {
        res.status(500).json({ error: error.message, tabelaExiste: false });
    }
});

// POST /api/admin-exec/limpar-atendimentos-pedido
// Remove atendimentos auto-criados do tipo PEDIDO (gerados erroneamente ao criar pedido)
router.post('/limpar-atendimentos-pedido', async (req, res) => {
    try {
        const result = await prisma.atendimento.deleteMany({ where: { tipo: 'PEDIDO' } });
        res.json({ ok: true, removidos: result.count });
    } catch (error) {
        console.error('[admin-exec] Erro limpar-atendimentos-pedido:', error);
        res.status(500).json({ error: error.message });
    }
});

// GET /api/admin-exec/debug-pendencias?email=xxx&data=2026-04-21
// Diagnostica o que existe no banco para um vendedor em uma data
router.get('/debug-pendencias', async (req, res) => {
    try {
        const { email, data } = req.query;
        if (!email || !data) return res.status(400).json({ error: 'email e data obrigatórios' });

        const vendedor = await prisma.vendedor.findFirst({ where: { email } });
        if (!vendedor) return res.status(404).json({ error: 'Vendedor não encontrado', email });

        const vendedorId = vendedor.id;
        const inicioDia = new Date(data + 'T00:00:00Z');
        const fimAmanha = new Date(data + 'T23:59:59.999Z');
        fimAmanha.setDate(fimAmanha.getDate() + 1);

        // Clientes da rota do dia
        const SIGLAS = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB'];
        const sigla = SIGLAS[new Date(data + 'T12:00:00Z').getDay()];
        const todosClientes = await prisma.cliente.findMany({
            where: { idVendedor: vendedorId, Ativo: true, Dia_de_venda: { not: null } },
            select: { UUID: true, NomeFantasia: true, Nome: true, Dia_de_venda: true },
        });
        const clientesDoDia = todosClientes.filter(c =>
            (c.Dia_de_venda || '').toUpperCase().split(',').map(d => d.trim()).includes(sigla)
        );
        const uuids = clientesDoDia.map(c => c.UUID);

        const atendimentos = await prisma.atendimento.findMany({
            where: { clienteId: { in: uuids }, criadoEm: { gte: inicioDia, lte: fimAmanha }, tipo: { not: 'FINANCEIRO' } },
            select: { id: true, tipo: true, criadoEm: true, observacao: true, clienteId: true, cliente: { select: { NomeFantasia: true } } },
        });
        const pedidos = await prisma.pedido.findMany({
            where: { clienteId: { in: uuids }, createdAt: { gte: inicioDia, lte: fimAmanha } },
            select: { id: true, createdAt: true, dataVenda: true, clienteId: true, cliente: { select: { NomeFantasia: true } } },
        });

        const atendidos = new Set([...atendimentos.map(a => a.clienteId), ...pedidos.map(p => p.clienteId)]);
        const pendentes = clientesDoDia.filter(c => !atendidos.has(c.UUID));

        res.json({
            vendedor: vendedor.nome || vendedor.email,
            vendedorId,
            sigla,
            totalRota: clientesDoDia.length,
            atendimentos: atendimentos.length,
            pedidos: pedidos.length,
            pendentes: pendentes.length,
            clientesPendentes: pendentes.map(c => c.NomeFantasia || c.Nome),
            detalheAtendimentos: atendimentos,
            detalhePedidos: pedidos,
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// GET /api/admin-exec/debug-cliente-atendimentos?clienteId=xxx
// Últimos atendimentos de um cliente (sem filtro de data)
router.get('/debug-cliente-atendimentos', async (req, res) => {
    try {
        const { clienteId } = req.query;
        if (!clienteId) return res.status(400).json({ error: 'clienteId obrigatório' });
        const atendimentos = await prisma.atendimento.findMany({
            where: { clienteId },
            select: { id: true, tipo: true, acaoKey: true, acaoLabel: true, observacao: true, criadoEm: true, idVendedor: true },
            orderBy: { criadoEm: 'desc' },
            take: 10,
        });
        res.json({ total: atendimentos.length, atendimentos });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// POST /api/admin-exec/recalcular-todos
// Recalcula insights de TODOS os clientes ativos
router.post('/recalcular-todos', async (req, res) => {
    res.json({ ok: true, mensagem: 'Recálculo iniciado em background.' });
    setImmediate(() => {
        clienteInsightService.recalcularTodosClientes().catch(console.error);
    });
});

// GET /api/admin-exec/diag-receber-conciliacao?pedido=2033  (SOMENTE LEITURA)
// Mostra, para um pedido, o ledger de recebimentos (PagamentoParcela) com a conta
// financeira de cada baixa, a conta Asaas, e os lançamentos do extrato pendentes
// na conta Asaas — para diagnosticar por que um crédito do Asaas não acha par.
router.get('/diag-receber-conciliacao', async (req, res) => {
    try {
        const numero = parseInt(req.query.pedido, 10);
        if (!numero) return res.status(400).json({ error: 'Informe ?pedido=NUMERO' });
        const ymd = (d) => d ? new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) : null;

        const pedido = await prisma.pedido.findFirst({ where: { numero }, select: { id: true, numero: true } });
        if (!pedido) return res.json({ ok: false, motivo: `Nenhum pedido ${numero}` });

        const contas = await prisma.contaReceber.findMany({
            where: { pedidoId: pedido.id },
            select: {
                id: true, status: true, valorTotal: true,
                parcelas: {
                    select: {
                        id: true, numeroParcela: true, valor: true, valorPago: true, status: true,
                        contaFinanceiraCaId: true, dataPagamento: true,
                        pagamentos: {
                            select: {
                                id: true, valorRecebido: true, formaPagamento: true, contaFinanceiraCaId: true,
                                dataPagamento: true, estornado: true, observacao: true
                            },
                            orderBy: { dataPagamento: 'asc' }
                        }
                    }
                }
            }
        });

        // Conta Asaas (pela integração) + nome das contas envolvidas
        const asaasCfg = await prisma.appConfig.findUnique({ where: { key: 'asaas_conta_financeira_ca_id' } }).catch(() => null);
        const asaasContaId = (typeof asaasCfg?.value === 'string' && asaasCfg.value) ? asaasCfg.value : null;
        const contasFin = await prisma.contaFinanceira.findMany({ select: { id: true, nomeBanco: true } });
        const nomeConta = (id) => contasFin.find((c) => c.id === id)?.nomeBanco || (id ? '(conta não cadastrada)' : '(sem conta)');

        const ledger = [];
        for (const cr of contas) {
            for (const p of cr.parcelas) {
                for (const pg of p.pagamentos) {
                    ledger.push({
                        parcela: p.numeroParcela, valorRecebido: Number(pg.valorRecebido), forma: pg.formaPagamento,
                        contaFinanceiraCaId: pg.contaFinanceiraCaId, conta: nomeConta(pg.contaFinanceiraCaId),
                        ehAsaas: !!asaasContaId && pg.contaFinanceiraCaId === asaasContaId,
                        data: ymd(pg.dataPagamento), estornado: pg.estornado
                    });
                }
            }
        }

        // Lançamentos do extrato pendentes na conta Asaas com valor 10 (o crédito do exemplo)
        const extratoAsaas = asaasContaId ? await prisma.extratoLancamento.findMany({
            where: { contaFinanceiraCaId: asaasContaId, status: 'PENDENTE', tipo: 'CREDITO' },
            select: { id: true, data: true, valor: true, descricao: true, status: true },
            orderBy: { data: 'desc' }, take: 30
        }) : [];

        res.json({
            ok: true,
            pedido: numero,
            asaasContaId, asaasContaNome: nomeConta(asaasContaId),
            parcelas: contas.flatMap((c) => c.parcelas.map((p) => ({
                numeroParcela: p.numeroParcela, valor: Number(p.valor), valorPago: Number(p.valorPago || 0),
                status: p.status, contaFinanceiraCaId: p.contaFinanceiraCaId, conta: nomeConta(p.contaFinanceiraCaId)
            }))),
            ledgerRecebimentos: ledger,
            temRecebimentoAsaas: ledger.some((l) => l.ehAsaas && !l.estornado),
            extratoAsaasPendenteCredito: extratoAsaas.map((l) => ({ ...l, valor: Number(l.valor), data: ymd(l.data) }))
        });
    } catch (error) {
        console.error('[admin-exec] Erro diag-receber-conciliacao:', error);
        res.status(500).json({ error: error.message });
    }
});

// GET /api/admin-exec/debug-contas-receber-abertas — diagnóstico de contas ABERTO/PARCIAL por status do pedido
router.get('/debug-contas-receber-abertas', async (req, res) => {
    try {
        const contas = await prisma.contaReceber.findMany({
            where: { status: { in: ['ABERTO', 'PARCIAL'] } },
            select: {
                id: true, status: true, origem: true,
                pedido: { select: { numero: true, statusEnvio: true, situacaoCA: true, bonificacao: true, especial: true } }
            },
            orderBy: { createdAt: 'asc' }
        });

        const agrupado = {};
        for (const c of contas) {
            const key = c.pedido
                ? `pedido: statusEnvio=${c.pedido.statusEnvio} | situacaoCA=${c.pedido.situacaoCA} | bonificacao=${c.pedido.bonificacao} | especial=${c.pedido.especial}`
                : 'sem pedido (ESPECIAL)';
            if (!agrupado[key]) agrupado[key] = { count: 0, exemplos: [] };
            agrupado[key].count++;
            if (agrupado[key].exemplos.length < 5) {
                agrupado[key].exemplos.push({
                    contaStatus: c.status,
                    pedidoNumero: c.pedido?.numero || null
                });
            }
        }

        res.json({ total: contas.length, agrupado });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/cancelar-contas-pedido-excluido[?executar=1][&contaId=<id>]
// Cancela contas em aberto cujo pedido foi cancelado no app, excluído, ou excluído/cancelado no CA.
// SEM ?executar=1 só lista (não grava nada). ?contaId age em UMA conta só. Conta com QUALQUER sinal de
// dinheiro (ver `sinaisDeDinheiro`) fica intocada, em `ignoradas`, com o motivo.
router.post('/cancelar-contas-pedido-excluido', async (req, res) => {
    try {
        const { executar, contaId, simular, ...desconhecidos } = req.query;
        // parâmetro escrito errado (ex.: contaid) não pode virar "cancelar todas"
        if (Object.keys(desconhecidos).length > 0) {
            return res.status(400).json({ error: `Parâmetro desconhecido: ${Object.keys(desconhecidos).join(', ')}. Use executar=1 e/ou contaId=<id>.` });
        }
        if (contaId !== undefined && (typeof contaId !== 'string' || !contaId.trim())) {
            return res.status(400).json({ error: 'contaId precisa ser o id de uma conta.' });
        }
        const simulacao = executar !== '1' || simular !== undefined;

        const { ehRecebimentoProprio, formaExigeBaixaNoCaixa } = require('../services/recebimentoEntregaService');
        const WHERE = {
            status: { in: ['ABERTO', 'PARCIAL'] },
            pedido: {
                OR: [
                    { cancelado: true },
                    { statusEnvio: 'EXCLUIDO' },
                    { situacaoCA: { in: ['CANCELADO', 'EXCLUIDO'] } }
                ]
            }
        };
        const SELECT = {
            id: true, status: true,
            cliente: { select: { Nome: true } },
            pedido: {
                select: {
                    id: true, numero: true, cancelado: true, motivoCancelamento: true, statusEnvio: true, situacaoCA: true, bonificacao: true,
                    // Pix/boleto emitido só no PEDIDO (parcelaId nulo) não aparece pela parcela
                    cobrancasAsaas: { select: { status: true } },
                    pagamentosReais: { select: { valor: true, formaPagamentoNome: true, responsavelPapel: true, vendedorResponsavelId: true, escritorioResponsavel: true } }
                }
            },
            parcelas: {
                select: {
                    status: true, valor: true, valorPago: true, valorDescontoTotal: true,
                    pagamentos: { where: { estornado: false }, select: { id: true } },
                    cobrancasAsaas: { select: { status: true } },
                    cobrancasRota: { select: { status: true } }
                }
            }
        };

        const cobrancasAsaasDe = (c) => [...(c.pedido?.cobrancasAsaas || []), ...c.parcelas.flatMap(p => p.cobrancasAsaas)];
        const sinaisDeDinheiro = (c) => [
            c.parcelas.some(p => ['PAGO', 'PARCIAL'].includes(p.status) || Number(p.valorPago || 0) > 0) && 'parcela paga ou parcial',
            c.parcelas.some(p => p.pagamentos.length > 0) && 'baixa ou Pix/cartão informado',
            cobrancasAsaasDe(c).some(x => x.status === 'RECEBIDO') && 'Pix/boleto recebido no Asaas',
            c.parcelas.some(p => p.cobrancasRota.some(x => ['COBRADA', 'BAIXADA'].includes(x.status))) && 'cobrado na rota',
            (c.pedido?.pagamentosReais || []).some(l => Number(l.valor) > 0 && ehRecebimentoProprio(l) && formaExigeBaixaNoCaixa(l)) && 'recebimento apontado na entrega'
        ].filter(Boolean);
        const resumo = (c) => ({
            contaId: c.id,
            cliente: c.cliente?.Nome || null,
            pedidoId: c.pedido?.id,
            pedidoNumero: c.pedido?.numero,
            cancelado: c.pedido?.cancelado,
            motivoCancelamento: c.pedido?.motivoCancelamento,
            statusEnvio: c.pedido?.statusEnvio,
            situacaoCA: c.pedido?.situacaoCA,
            bonificacao: c.pedido?.bonificacao,
            valorEmAberto: Math.round(c.parcelas
                .filter(p => ['PENDENTE', 'VENCIDO', 'PARCIAL'].includes(p.status))
                .reduce((s, p) => s + Number(p.valor) - Number(p.valorPago || 0) - Number(p.valorDescontoTotal || 0), 0) * 100) / 100,
            // Cobrança ainda viva no Asaas: esta rota não a cancela (só mexe no banco)
            cobrancaAsaasAberta: cobrancasAsaasDe(c).some(x => ['PENDENTE', 'EXPIRADO'].includes(x.status))
        });

        const contas = await prisma.contaReceber.findMany({
            where: { ...WHERE, ...(contaId ? { id: contaId } : {}) },
            select: SELECT
        });
        if (contaId && contas.length === 0) {
            return res.status(404).json({ error: 'Esta conta não está entre as candidatas (não existe, já foi cancelada/quitada ou o pedido não está cancelado/excluído).' });
        }

        let canceladas = 0;
        const detalhes = [];
        const ignoradas = [];
        const ignorar = (c, motivos) => ignoradas.push({ ...resumo(c), motivos });
        for (const c of contas) {
            const motivos = sinaisDeDinheiro(c);
            if (motivos.length > 0) { ignorar(c, motivos); continue; }
            if (simulacao) { detalhes.push(resumo(c)); continue; }
            const mudou = await prisma.$transaction(async (tx) => {
                // trava as parcelas e relê TUDO: uma baixa/cobrança pode ter entrado depois da lista acima
                await tx.$queryRaw`SELECT id FROM parcelas WHERE conta_receber_id = ${c.id} FOR UPDATE`;
                const agora = await tx.contaReceber.findFirst({ where: { ...WHERE, id: c.id }, select: SELECT });
                if (!agora) return ['a conta mudou durante a execução'];
                const sinais = sinaisDeDinheiro(agora);
                if (sinais.length > 0) return sinais;
                await tx.parcela.updateMany({ where: { contaReceberId: c.id }, data: { status: 'CANCELADO' } });
                await tx.contaReceber.update({ where: { id: c.id }, data: { status: 'CANCELADO' } });
                return null;
            }, { timeout: 20000, maxWait: 10000 });
            if (mudou) ignorar(c, mudou);
            else { canceladas++; detalhes.push(resumo(c)); }
        }

        res.json({ ok: true, simulacao, canceladas, detalhes, ignoradas });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/debug-inadimplencia?clienteId=xxx — parcelas vencidas PENDENTES de um cliente
router.get('/debug-inadimplencia', async (req, res) => {
    try {
        const { clienteId } = req.query;
        if (!clienteId) return res.status(400).json({ error: 'clienteId obrigatório' });
        const hoje = new Date(); hoje.setHours(0, 0, 0, 0);

        const parcelas = await prisma.parcela.findMany({
            where: {
                status: 'PENDENTE',
                dataVencimento: { lt: hoje },
                contaReceber: { clienteId, status: { in: ['ABERTO', 'PARCIAL'] } }
            },
            include: {
                contaReceber: {
                    select: { id: true, status: true, origem: true, pedidoId: true,
                        pedido: { select: { numero: true, statusEnvio: true, situacaoCA: true } } }
                }
            }
        });

        const todasContas = await prisma.contaReceber.findMany({
            where: { clienteId },
            select: { id: true, status: true, origem: true,
                pedido: { select: { numero: true, statusEnvio: true, situacaoCA: true } },
                parcelas: { select: { status: true, dataVencimento: true, valor: true } }
            }
        });

        res.json({ parcelasVencidasPendentes: parcelas.length, parcelas, todasContas });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/cancelar-contas-bonificacao — cancela contasReceber de pedidos bonificação (não deveriam existir)
router.post('/cancelar-contas-bonificacao', async (req, res) => {
    try {
        const contas = await prisma.contaReceber.findMany({
            where: { status: { in: ['ABERTO', 'PARCIAL'] }, pedido: { bonificacao: true } },
            select: { id: true, pedido: { select: { numero: true } } }
        });

        let canceladas = 0;
        for (const c of contas) {
            await prisma.$transaction(async (tx) => {
                await tx.parcela.updateMany({
                    where: { contaReceberId: c.id, status: { notIn: ['PAGO'] } },
                    data: { status: 'CANCELADO' }
                });
                await tx.contaReceber.update({ where: { id: c.id }, data: { status: 'CANCELADO' } });
            }, { timeout: 20000, maxWait: 10000 });
            canceladas++;
        }

        res.json({ ok: true, canceladas, pedidos: contas.map(c => c.pedido?.numero) });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/listar-contas-sem-pedido — lista todas as contas sem pedido vinculado (especial de teste)
router.get('/listar-contas-sem-pedido', async (req, res) => {
    try {
        const contas = await prisma.contaReceber.findMany({
            where: { pedidoId: null },
            select: {
                id: true, status: true, origem: true,
                valorTotal: true, createdAt: true,
                cliente: { select: { Nome: true, NomeFantasia: true } },
                parcelas: { select: { id: true, status: true, valor: true, dataVencimento: true } }
            },
            orderBy: { createdAt: 'asc' }
        });
        res.json({ total: contas.length, contas });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/deletar-contas-ids — deleta permanentemente contas a receber por IDs
// Body: { ids: ["id1","id2",...] }
router.post('/deletar-contas-ids', async (req, res) => {
    try {
        const { ids } = req.body;
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ error: 'Body deve conter { ids: [...] }' });
        }
        const deletadas = [];
        for (const id of ids) {
            const conta = await prisma.contaReceber.findUnique({
                where: { id },
                select: { id: true, status: true, cliente: { select: { Nome: true } }, pedidoId: true }
            });
            if (!conta) { deletadas.push({ id, status: 'não encontrada' }); continue; }
            await prisma.$transaction(async (tx) => {
                await tx.parcela.deleteMany({ where: { contaReceberId: id } });
                await tx.contaReceber.delete({ where: { id } });
            }, { timeout: 20000, maxWait: 10000 });
            deletadas.push({ id, cliente: conta.cliente?.Nome, status: 'deletada' });
        }
        res.json({ ok: true, deletadas });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/setar-combustivel — define tipoCombustivel em veículos pelo array {placa, tipo}
router.post('/setar-combustivel', async (req, res) => {
    try {
        const { veiculos } = req.body; // [{ placa: 'RLB6E01', tipo: 'DIESEL' }, ...]
        if (!Array.isArray(veiculos)) return res.status(400).json({ error: 'veiculos deve ser array' });
        const resultados = [];
        for (const { placa, tipo } of veiculos) {
            const v = await prisma.veiculo.findUnique({ where: { placa: placa.toUpperCase() } });
            if (!v) { resultados.push({ placa, ok: false, erro: 'não encontrado' }); continue; }
            await prisma.veiculo.update({ where: { id: v.id }, data: { tipoCombustivel: tipo } });
            resultados.push({ placa, ok: true, tipo });
        }
        res.json({ ok: true, resultados });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/debug-charge/:pedidoId — retorna raw do CA para cobranças do pedido
router.get('/debug-charge/:pedidoId', async (req, res) => {
    try {
        const contaAzulService = require('../services/contaAzulService');
        const axios = require('axios');

        const pedido = await prisma.pedido.findUnique({
            where: { id: req.params.pedidoId },
            include: { cliente: { select: { UUID: true } } }
        });
        if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado' });
        if (!pedido.idVendaContaAzul) return res.status(400).json({ error: 'Pedido sem idVendaContaAzul' });

        const dataVendaStr = new Date(pedido.dataVenda).toISOString().split('T')[0];
        const parcelas = await contaAzulService.encontrarParcelasDeVenda(
            pedido.cliente.UUID, pedido.idVendaContaAzul, dataVendaStr
        );

        const token = await contaAzulService.getAccessToken();
        const resultado = [];

        for (const parcela of parcelas) {
            const solicitacoes = parcela.solicitacoes_cobrancas || [];
            for (const cob of solicitacoes) {
                if (!cob?.id) continue;
                try {
                    const r = await axios.get(`https://api-v2.contaazul.com/v1/charge/${cob.id}`, {
                        headers: { Authorization: `Bearer ${token}` }
                    });
                    resultado.push({ cobObj: cob, chargeRaw: r.data });
                } catch (e) {
                    resultado.push({ cobObj: cob, erro: e.response?.data || e.message });
                }
            }
        }

        res.json({ pedidoId: pedido.id, idVendaCA: pedido.idVendaContaAzul, parcelas: parcelas.length, cobranças: resultado });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/export-full-db
// Exporta todas as tabelas como JSON para backup/sync local.
// Query param opcional: ?skip=sync_logs,ia_analise_logs
router.get('/export-full-db', async (req, res) => {
    const skip = (req.query.skip || '').split(',').filter(Boolean);

    const ALL_TABLES = [
        'categorias_produto', 'categorias_estoque', 'categorias_cliente',
        'condicoes_pagamento', 'tabela_precos', 'contas_financeiras',
        'formas_pagamento_entrega', 'delivery_categorias',
        'app_configs', 'conta_azul_config',
        'vendedores', 'veiculos',
        'produtos', 'produto_imagens',
        'clientes', 'cliente_arquivos',
        'leads', 'embarques',
        'amostras', 'amostra_itens',
        'pedidos', 'pedido_itens', 'pedido_pagamentos_reais',
        'entrega_itens_devolvidos', 'movimentacoes_estoque',
        'atendimentos',
        'devolucoes', 'devolucao_itens',
        'diario_vendedor', 'despesas',
        'caixa_diario', 'caixa_entrega_conferida',
        'contas_receber', 'parcelas',
        'promocoes', 'promocao_condicao_grupos', 'promocao_condicoes',
        'cliente_insights', 'ia_analise_logs',
        'roteirizacoes',
        'meta_mensal_vendedor', 'meta_cidades', 'meta_produtos', 'meta_promocoes',
        'delivery_status', 'delivery_permissoes', 'delivery_webhook_logs',
        'audit_logs', 'manutencao_alertas',
        'itens_pcp', 'receitas', 'receita_itens', 'receita_versao_log',
        'ordens_producao', 'ordens_consumo', 'agenda_producao',
        'movimentacoes_pcp', 'sugestoes_producao',
        'sync_logs',
    ];

    const tables = ALL_TABLES.filter(t => !skip.includes(t));

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="backup.json"');

    res.write('{"_exportedAt":"' + new Date().toISOString() + '"');

    for (const table of tables) {
        try {
            const rows = await prisma.$queryRawUnsafe(
                `SELECT row_to_json(t)::text AS r FROM (SELECT * FROM "${table}") t`
            );
            const parsed = rows.map(r => { try { return JSON.parse(r.r); } catch { return r.r; } });
            res.write(',\n"' + table + '":' + JSON.stringify(parsed));
            console.log(`[export-full-db] ${table}: ${rows.length} rows`);
        } catch (e) {
            console.error(`[export-full-db] Erro em ${table}:`, e.message);
            res.write(',\n"' + table + '_error":"' + e.message.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"');
        }
    }

    res.end('\n}');
});

// GET /api/admin-exec/especiais-abertos — lista pedidos especiais entregues com conta ainda aberta
router.get('/especiais-abertos', async (req, res) => {
    try {
        const contas = await prisma.contaReceber.findMany({
            where: {
                status: { in: ['ABERTO', 'PARCIAL'] },
                pedido: {
                    especial: true,
                    statusEntrega: { in: ['ENTREGUE', 'ENTREGUE_PARCIAL'] }
                }
            },
            include: {
                cliente: { select: { NomeFantasia: true, Nome: true } },
                pedido: {
                    select: {
                        numero: true, statusEntrega: true, dataEntrega: true,
                        pagamentosReais: { where: { valor: { gt: 0 } }, select: { formaPagamentoNome: true, valor: true, responsavelPapel: true, escritorioResponsavel: true, vendedorResponsavelId: true } }
                    }
                },
                parcelas: { where: { status: { not: 'CANCELADO' } }, select: { id: true, numeroParcela: true, status: true, valor: true } }
            }
        });

        const resultado = contas.map(c => {
            const pgtos = c.pedido?.pagamentosReais || [];
            // Critério único (`ehRecebimentoProprio`), não `!escritorioResponsavel`: linha de
            // VENDEDOR/MOTORISTA responsável também não é dinheiro no caixa, e o teste antigo
            // a contava como recebida — o diagnóstico devolvia um total inflado.
            const totalCaixa = pgtos.filter(p => ehRecebimentoProprio(p)).reduce((s, p) => s + Number(p.valor), 0);
            const totalParcelas = c.parcelas.filter(p => p.status !== 'PAGO').reduce((s, p) => s + Number(p.valor), 0);
            return {
                contaId: c.id,
                pedidoNumero: c.pedido?.numero,
                cliente: c.cliente?.NomeFantasia || c.cliente?.Nome,
                statusEntrega: c.pedido?.statusEntrega,
                dataEntrega: c.pedido?.dataEntrega,
                totalCaixa,
                totalParcelasAbertas: totalParcelas,
                cobreTotal: totalCaixa >= totalParcelas - 0.05,
                pagamentos: pgtos,
                parcelas: c.parcelas
            };
        });

        res.json({ total: resultado.length, casos: resultado });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/diag-impacto-responsavel-caixa — SOMENTE LEITURA.
// Mede o impacto da decisão de 08/2026 ("responsável fica devendo, não presta o dinheiro
// no dia"): quanto sai do "a prestar" e quantos caixas já conferidos passariam a aparecer
// como DESATUALIZADO (o valor esperado da conferência muda). Nada é alterado aqui.
router.get('/diag-impacto-responsavel-caixa', async (req, res) => {
    try {
        const conferidos = await prisma.caixaDiario.findMany({
            where: { dinheiroConferido: true, valorEsperadoConferencia: { not: null } },
            select: { id: true, vendedorId: true, dataReferencia: true, status: true, valorEsperadoConferencia: true }
        });
        // Todas as linhas de RESPONSÁVEL — não só as que têm pessoa. O `not: null` sozinho
        // (o filtro antigo) nunca enxergava o ESCRITÓRIO, então o impacto vinha subestimado.
        // O papel é derivado depois, em JS, porque linha legada tem `responsavelPapel` vazio.
        const pgtos = (await prisma.pedidoPagamentoReal.findMany({
            where: {
                valor: { gt: 0 },
                OR: [
                    { responsavelPapel: { not: null } },
                    { vendedorResponsavelId: { not: null } },
                    { escritorioResponsavel: true }
                ]
            },
            select: {
                valor: true, responsavelPapel: true, vendedorResponsavelId: true, escritorioResponsavel: true,
                pedido: { select: { numero: true, especial: true, dataEntrega: true, statusEntrega: true, embarque: { select: { responsavelId: true } } } }
            }
        })).filter(p => ehResponsavelPelaCobranca(p));
        const porDiaVendedor = new Map();
        for (const p of pgtos) {
            const d = p.pedido?.dataEntrega, v = p.pedido?.embarque?.responsavelId;
            if (!d || !v || p.pedido.statusEntrega === 'DEVOLVIDO') continue;
            const chave = `${v}|${new Date(d).toISOString().slice(0, 10)}`;
            porDiaVendedor.set(chave, Math.round(((porDiaVendedor.get(chave) || 0) + Number(p.valor)) * 100) / 100);
        }
        const afetados = conferidos
            .filter(c => porDiaVendedor.has(`${c.vendedorId}|${c.dataReferencia}`))
            .map(c => ({
                caixaId: c.id, data: c.dataReferencia, status: c.status,
                valorEsperadoAntes: Number(c.valorEsperadoConferencia),
                sairaDoAPrestar: porDiaVendedor.get(`${c.vendedorId}|${c.dataReferencia}`)
            }));
        res.json({
            somenteLeitura: true,
            // Nome mantido por compatibilidade com quem já lê este diagnóstico; agora conta
            // TODA linha de responsável (motorista, vendedor e escritório).
            pagamentosVendedorResponsavel: pgtos.length,
            pagamentosResponsavelPorPapel: pgtos.reduce((acc, p) => {
                const papel = papelResponsavel(p) || 'SEM_PAPEL';
                acc[papel] = (acc[papel] || 0) + 1;
                return acc;
            }, {}),
            valorTotalQueSaiDoAPrestar: Math.round(pgtos.reduce((s, p) => s + Number(p.valor), 0) * 100) / 100,
            caixasComConferenciaDeDinheiro: conferidos.length,
            caixasQueViramDESATUALIZADO: afetados.length,
            afetados: afetados.slice(0, 50)
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/corrigir-especiais-abertos — DESATIVADA em 08/2026.
//
// Esta rota marcava em LOTE as parcelas de pedido especial como PAGO (valor cheio,
// sem linha em pagamentos_parcela, sem conta financeira e com o vendedor do pedido
// como autor). Era a mesma baixa automática que gerou 638 parcelas / R$ 203.718,88
// pagas sem histórico. O dono nunca pediu baixa automática: a baixa do especial é
// feita — e assinada — por quem confere o Caixa.
// O GET /especiais-abertos (logo acima) continua no ar — somente leitura.
router.post('/corrigir-especiais-abertos', async (req, res) => {
    return res.status(410).json({
        error: 'Rota desativada em 08/2026. Baixa de pedido especial não é mais feita em lote por aqui.',
        comoFazer: 'Dê a baixa na conferência do Caixa (Caixa → selecionar as entregas → Processar). '
            + 'Lá a baixa gera o histórico de pagamento (valor, forma, conta financeira, quem baixou) '
            + 'e só quita quando o recebido cobre o valor do título.',
        diagnostico: 'GET /api/admin-exec/especiais-abertos continua disponível (somente leitura).'
    });
});

// POST /api/admin-exec/db-push — executa prisma db push (cria tabelas novas sem migration)
router.post('/db-push', async (req, res) => {
    const { execSync } = require('child_process');
    try {
        const out = execSync('npx prisma db push --skip-generate --accept-data-loss 2>&1', {
            cwd: process.cwd(),
            timeout: 60000,
            env: { ...process.env },
        }).toString();
        res.json({ ok: true, output: out });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message, output: e.stdout?.toString() });
    }
});

// POST /api/admin-exec/import-curriculos — importa os currículos do CSV incluído no repositório
router.post('/import-curriculos', async (req, res) => {
    const { execSync } = require('child_process');
    const path = require('path');
    const csvPath = path.join(process.cwd(), 'scripts', 'Curriculos.csv');
    try {
        const out = execSync(`node scripts/importarCurriculos.js "${csvPath}" 2>&1`, {
            cwd: process.cwd(),
            timeout: 120000,
            env: { ...process.env },
        }).toString();
        res.json({ ok: true, output: out });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message, output: e.stdout?.toString() });
    }
});

// GET /api/admin-exec/estoque-reconciliacao — reconciliação completa por produto desde uma data
// Query param: ?desde=2026-04-01
router.get('/estoque-reconciliacao', async (req, res) => {
    try {
        const desde = req.query.desde || '2026-04-01';

        // Última movimentação ANTES de 'desde' → estoque_depois é o saldo inicial do período
        const iniciais = await prisma.$queryRawUnsafe(`
            SELECT DISTINCT ON (produto_id)
                produto_id,
                estoque_depois AS estoque_inicial
            FROM movimentacoes_estoque
            WHERE created_at < $1::timestamp
            ORDER BY produto_id, created_at DESC
        `, desde + 'T00:00:00');

        // Se produto não tem movimento antes de 'desde', pegar estoque_antes do primeiro movimento no período
        const primeiros = await prisma.$queryRawUnsafe(`
            SELECT DISTINCT ON (produto_id)
                produto_id,
                estoque_antes AS estoque_inicial
            FROM movimentacoes_estoque
            WHERE created_at >= $1::timestamp
            ORDER BY produto_id, created_at ASC
        `, desde + 'T00:00:00');

        // Movimentos por produto/tipo/motivo NO período
        const movimentos = await prisma.$queryRawUnsafe(`
            SELECT
                m.produto_id,
                p.nome AS produto_nome,
                m.tipo,
                m.motivo,
                SUM(m.quantidade) AS total_qtd,
                COUNT(*) AS num_movs
            FROM movimentacoes_estoque m
            JOIN produtos p ON p.id = m.produto_id
            WHERE m.created_at >= $1::timestamp
            GROUP BY m.produto_id, p.nome, m.tipo, m.motivo
            ORDER BY p.nome, m.tipo, m.motivo
        `, desde + 'T00:00:00');

        // Estoque atual (último movimento de todos os tempos)
        const atuais = await prisma.$queryRawUnsafe(`
            SELECT DISTINCT ON (produto_id)
                produto_id,
                estoque_depois AS estoque_atual,
                created_at AS ultima_mov
            FROM movimentacoes_estoque
            ORDER BY produto_id, created_at DESC
        `);

        // Montar mapa
        const mapaInicial = {};
        for (const r of iniciais) mapaInicial[r.produto_id] = Number(r.estoque_inicial);
        for (const r of primeiros) {
            if (mapaInicial[r.produto_id] === undefined)
                mapaInicial[r.produto_id] = Number(r.estoque_inicial);
        }
        const mapaAtual = {};
        for (const r of atuais) mapaAtual[r.produto_id] = { estoque: Number(r.estoque_atual), ultimaMov: r.ultima_mov };

        // Agrupar por produto
        const porProduto = {};
        for (const m of movimentos) {
            const pid = m.produto_id;
            if (!porProduto[pid]) {
                porProduto[pid] = {
                    nome: m.produto_nome,
                    estoqueInicial: mapaInicial[pid] ?? 0,
                    estoqueAtual: mapaAtual[pid]?.estoque ?? 0,
                    ultimaMov: mapaAtual[pid]?.ultimaMov,
                    entradas: {},
                    saidas: {},
                    totalEntradas: 0,
                    totalSaidas: 0,
                };
            }
            const qtd = Number(m.total_qtd);
            if (m.tipo === 'ENTRADA') {
                porProduto[pid].entradas[m.motivo] = (porProduto[pid].entradas[m.motivo] || 0) + qtd;
                porProduto[pid].totalEntradas += qtd;
            } else {
                porProduto[pid].saidas[m.motivo] = (porProduto[pid].saidas[m.motivo] || 0) + qtd;
                porProduto[pid].totalSaidas += qtd;
            }
        }

        // Verificar equação: inicial + entradas - saidas = atual
        const resultado = Object.values(porProduto).map(p => {
            const calculado = p.estoqueInicial + p.totalEntradas - p.totalSaidas;
            return {
                ...p,
                calculado,
                bate: Math.abs(calculado - p.estoqueAtual) < 0.001,
                diferenca: p.estoqueAtual - calculado,
            };
        });

        const inconsistentes = resultado.filter(p => !p.bate);
        const negativos = resultado.filter(p => p.estoqueAtual < 0);

        res.json({ desde, totalProdutos: resultado.length, inconsistentes: inconsistentes.length, negativos: negativos.length, produtos: resultado });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/estoque-status — resumo do estoque atual (último movimento por produto)
router.get('/estoque-status', async (req, res) => {
    try {
        const rows = await prisma.$queryRawUnsafe(`
            SELECT
                p.nome,
                p.id AS produto_id,
                m.tipo,
                m.motivo,
                m.estoque_depois AS estoque_atual,
                m.created_at AS ultima_mov,
                tot.total_entradas,
                tot.total_saidas
            FROM (
                SELECT DISTINCT ON (produto_id)
                    produto_id, tipo, motivo,
                    estoque_depois,
                    created_at
                FROM movimentacoes_estoque
                ORDER BY produto_id, created_at DESC
            ) m
            JOIN produtos p ON p.id = m.produto_id
            LEFT JOIN (
                SELECT
                    produto_id,
                    SUM(CASE WHEN tipo = 'ENTRADA' THEN quantidade ELSE 0 END) AS total_entradas,
                    SUM(CASE WHEN tipo = 'SAIDA'   THEN quantidade ELSE 0 END) AS total_saidas
                FROM movimentacoes_estoque
                GROUP BY produto_id
            ) tot ON tot.produto_id = m.produto_id
            ORDER BY p.nome
        `);
        const resultado = rows.map(r => ({
            nome: r.nome,
            estoqueAtual: Number(r.estoque_atual),
            ultimaMov: r.ultima_mov,
            totalEntradas: Number(r.total_entradas || 0),
            totalSaidas: Number(r.total_saidas || 0),
        }));
        const negativos = resultado.filter(r => r.estoqueAtual < 0);
        res.json({ total: resultado.length, negativos: negativos.length, produtos: resultado });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/diag-estoque-produto?nome=<parte do nome>&desde=YYYY-MM-DD
// Pente fino READ-ONLY de UM produto: todas as movimentações do período (com vendedor
// e pedido), pedidos que contêm o produto, devoluções de entrega e devoluções formais.
// A análise/cruzamento é feita por quem consome — aqui só devolve os dados escopados.
router.get('/diag-estoque-produto', async (req, res) => {
    try {
        const { nome } = req.query;
        if (!nome) return res.status(400).json({ error: 'Informe ?nome= (parte do nome do produto).' });
        const desde = new Date((req.query.desde || '2026-05-21') + 'T00:00:00-03:00');

        const produto = await prisma.produto.findFirst({
            where: { nome: { contains: nome, mode: 'insensitive' } },
            select: {
                id: true, nome: true, codigo: true, categoria: true, controlaEstoque: true,
                estoqueTotal: true, estoqueReservado: true, estoqueDisponivel: true, updatedAt: true
            }
        });
        if (!produto) return res.status(404).json({ error: 'Produto não encontrado.' });

        const [movAnterior, movimentos, pedidos, devolvidosEntrega, devolucaoItens] = await Promise.all([
            // última movimentação ANTES do período → saldo inicial
            prisma.movimentacaoEstoque.findFirst({
                where: { produtoId: produto.id, createdAt: { lt: desde } },
                orderBy: { createdAt: 'desc' },
                select: { createdAt: true, tipo: true, motivo: true, quantidade: true, estoqueAntes: true, estoqueDepois: true }
            }),
            prisma.movimentacaoEstoque.findMany({
                where: { produtoId: produto.id, createdAt: { gte: desde } },
                orderBy: { createdAt: 'asc' },
                include: {
                    vendedor: { select: { nome: true } },
                    pedido: { select: { numero: true, statusEnvio: true, statusEntrega: true, especial: true, bonificacao: true } }
                }
            }),
            prisma.pedido.findMany({
                where: {
                    itens: { some: { produtoId: produto.id } },
                    OR: [{ dataVenda: { gte: desde } }, { createdAt: { gte: desde } }]
                },
                orderBy: { createdAt: 'asc' },
                select: {
                    id: true, numero: true, statusEnvio: true, situacaoCA: true, statusEntrega: true,
                    especial: true, bonificacao: true, dataVenda: true, dataEntrega: true, createdAt: true,
                    itens: { where: { produtoId: produto.id }, select: { quantidade: true } },
                    cliente: { select: { Nome: true } },
                    vendedor: { select: { nome: true } }
                }
            }),
            prisma.entregaItemDevolvido.findMany({
                where: { produtoId: produto.id, createdAt: { gte: desde } },
                select: { pedidoId: true, quantidade: true, createdAt: true, pedido: { select: { numero: true } } }
            }),
            prisma.devolucaoItem.findMany({
                where: { produtoId: produto.id, devolucao: { dataDevolucao: { gte: desde } } },
                select: {
                    quantidade: true,
                    devolucao: {
                        select: {
                            numero: true, tipo: true, escopo: true, status: true, dataDevolucao: true,
                            pedidoOriginalId: true, pedidoOriginal: { select: { numero: true } }
                        }
                    }
                }
            })
        ]);

        res.json({ desde, produto, movAnterior, movimentos, pedidos, devolvidosEntrega, devolucaoItens });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/estoque-produtos?categoria=Produto%20Acabado
// Lista produtos de uma categoria com estoque atual e se controlam estoque
// (base para rodar a correção retroativa produto a produto).
router.get('/estoque-produtos', async (req, res) => {
    try {
        const categoria = req.query.categoria;
        if (!categoria) return res.status(400).json({ error: 'Informe ?categoria=' });
        const produtos = await prisma.produto.findMany({
            where: { categoria },
            orderBy: { nome: 'asc' },
            select: {
                id: true, nome: true, codigo: true, ativo: true, categoria: true,
                controlaEstoque: true, estoqueTotal: true, estoqueReservado: true, estoqueDisponivel: true
            }
        });
        const saida = [];
        for (const p of produtos) {
            const controla = await estoqueService.produtoControlaEstoque(p);
            saida.push({ ...p, controla });
        }
        res.json({ categoria, total: saida.length, produtos: saida });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/estoque-corrigir-retroativo
// Corrige retroativamente o estoque de UM produto desde uma data:
//  - pedido RECEBIDO sem baixa (bug do especial/bonificação) → registra a SAIDA que faltou
//  - pedido com baixa em dobro → credita a diferença (ENTRADA AJUSTE_MANUAL)
// Compara a quantidade do pedido com o saldo efetivamente baixado (saídas − estornos),
// então é idempotente: rodar de novo encontra delta 0 e não mexe em nada.
// Body: { produtoId | produtoNome, desde='2026-05-21', executar=false } — executar=false só simula.
router.post('/estoque-corrigir-retroativo', async (req, res) => {
    try {
        const { produtoId, produtoNome, desde: desdeStr, executar = false } = req.body || {};
        if (!produtoId && !produtoNome) return res.status(400).json({ error: 'Informe produtoId ou produtoNome.' });
        const desde = new Date((desdeStr || '2026-05-21') + 'T00:00:00-03:00');

        const produto = await prisma.produto.findFirst({
            where: produtoId ? { id: produtoId } : { nome: { contains: produtoNome, mode: 'insensitive' } },
            select: { id: true, nome: true, estoqueTotal: true }
        });
        if (!produto) return res.status(404).json({ error: 'Produto não encontrado.' });

        const pedidos = await prisma.pedido.findMany({
            where: {
                statusEnvio: 'RECEBIDO',
                // situacaoCA null entra (pedido recém-sincronizado); CANCELADO fica de fora
                OR: [{ situacaoCA: null }, { situacaoCA: { not: 'CANCELADO' } }],
                AND: [{ OR: [{ dataVenda: { gte: desde } }, { createdAt: { gte: desde } }] }],
                itens: { some: { produtoId: produto.id } }
            },
            orderBy: { createdAt: 'asc' },
            select: {
                id: true, numero: true, especial: true, bonificacao: true,
                itens: { where: { produtoId: produto.id }, select: { quantidade: true } }
            }
        });

        const movs = await prisma.movimentacaoEstoque.findMany({
            where: { produtoId: produto.id, pedidoId: { in: pedidos.map(p => p.id) } },
            select: { pedidoId: true, tipo: true, quantidade: true, motivo: true }
        });
        const MOTIVOS_BAIXA = ['FATURAMENTO', 'PEDIDO_ESPECIAL', 'PEDIDO_BONIFICACAO'];
        // AJUSTE_MANUAL entra como estorno AQUI porque os créditos de "baixa em dobro"
        // desta própria rota são gravados assim (com pedidoId — ajuste da tela não tem
        // pedidoId e nem passa neste filtro). Sem isso, rodar de novo creditaria em dobro.
        const MOTIVOS_ESTORNO = ['CANCELAMENTO_CA', 'CANCELAMENTO', 'EXCLUSAO', 'AJUSTE_MANUAL'];
        const saldoPorPedido = {};
        for (const mv of movs) {
            const q = parseFloat(mv.quantidade || 0);
            if (mv.tipo === 'SAIDA' && MOTIVOS_BAIXA.includes(mv.motivo)) {
                saldoPorPedido[mv.pedidoId] = (saldoPorPedido[mv.pedidoId] || 0) + q;
            } else if (mv.tipo === 'ENTRADA' && MOTIVOS_ESTORNO.includes(mv.motivo)) {
                saldoPorPedido[mv.pedidoId] = (saldoPorPedido[mv.pedidoId] || 0) - q;
            }
        }

        const correcoes = [];
        for (const pe of pedidos) {
            const qtdPedido = pe.itens.reduce((s, i) => s + parseFloat(i.quantidade || 0), 0);
            const baixado = saldoPorPedido[pe.id] || 0;
            const delta = qtdPedido - baixado;
            if (Math.abs(delta) < 0.001) continue;
            if (delta > 0) {
                correcoes.push({
                    pedidoId: pe.id, numero: pe.numero, tipo: 'SAIDA', quantidade: delta,
                    motivo: pe.bonificacao ? 'PEDIDO_BONIFICACAO' : (pe.especial ? 'PEDIDO_ESPECIAL' : 'FATURAMENTO'),
                    observacao: `Baixa retroativa pedido #${pe.numero || pe.id} — aprovado sem baixa de estoque (correção do bug, jul/2026)`
                });
            } else {
                correcoes.push({
                    pedidoId: pe.id, numero: pe.numero, tipo: 'ENTRADA', quantidade: -delta,
                    motivo: 'AJUSTE_MANUAL',
                    observacao: `Correção de baixa em dobro pedido #${pe.numero || pe.id} (bug corrigido, jul/2026)`
                });
            }
        }

        const totalSaidas = correcoes.filter(c => c.tipo === 'SAIDA').reduce((s, c) => s + c.quantidade, 0);
        const totalEntradas = correcoes.filter(c => c.tipo === 'ENTRADA').reduce((s, c) => s + c.quantidade, 0);
        const estoqueAtual = parseFloat(produto.estoqueTotal || 0);
        const projetado = estoqueAtual - totalSaidas + totalEntradas;

        if (!executar) {
            return res.json({
                simulacao: true, produto: produto.nome, desde,
                pedidosVerificados: pedidos.length, correcoes: correcoes.length,
                totalSaidasFaltantes: totalSaidas, totalCreditosDuplicidade: totalEntradas,
                estoqueAtual, estoqueProjetado: projetado, detalhes: correcoes
            });
        }

        // Execução: cada correção em transação própria (banco compartilhado lento);
        // se parar no meio, rodar de novo continua de onde parou (delta já corrigido vira 0).
        const aplicadas = [];
        for (const c of correcoes) {
            await prisma.$transaction(async (tx) => {
                const atual = await tx.produto.findUnique({
                    where: { id: produto.id },
                    select: { estoqueTotal: true }
                });
                const antes = parseFloat(atual?.estoqueTotal || 0);
                const depois = c.tipo === 'SAIDA' ? antes - c.quantidade : antes + c.quantidade;
                await tx.produto.update({ where: { id: produto.id }, data: { estoqueTotal: depois } });
                await tx.movimentacaoEstoque.create({
                    data: {
                        produtoId: produto.id,
                        pedidoId: c.pedidoId,
                        tipo: c.tipo,
                        quantidade: c.quantidade,
                        motivo: c.motivo,
                        observacao: c.observacao,
                        estoqueAntes: antes,
                        estoqueDepois: depois,
                        sincCA: false,
                        erroCA: null
                    }
                });
                aplicadas.push({ numero: c.numero, tipo: c.tipo, quantidade: c.quantidade, antes, depois });
            }, { timeout: 20000, maxWait: 10000 });
        }

        const recalc = await estoqueService.recalcularEstoqueProduto(produto.id);
        const produtoFinal = await prisma.produto.findUnique({
            where: { id: produto.id },
            select: { estoqueTotal: true, estoqueReservado: true, estoqueDisponivel: true }
        });

        res.json({
            executado: true, produto: produto.nome,
            correcoesAplicadas: aplicadas.length,
            totalSaidasFaltantes: totalSaidas, totalCreditosDuplicidade: totalEntradas,
            estoqueFinal: produtoFinal, recalc, detalhes: aplicadas
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/estoque-ajuste-batch — aplica ajustes manuais em lote
// Body: { ajustes: [{ nomeProduto, quantidade, tipo, observacao }] }
router.post('/estoque-ajuste-batch', async (req, res) => {
    const { ajustes } = req.body;
    if (!Array.isArray(ajustes) || ajustes.length === 0) {
        return res.status(400).json({ error: 'ajustes deve ser um array não vazio.' });
    }
    const resultados = [];
    const erros = [];

    for (const aj of ajustes) {
        try {
            const produto = await prisma.produto.findFirst({
                where: { nome: aj.nomeProduto },
                select: { id: true, nome: true }
            });
            if (!produto) {
                erros.push({ nomeProduto: aj.nomeProduto, erro: 'Produto não encontrado' });
                continue;
            }
            const qtd = parseFloat(aj.quantidade);
            if (!qtd || qtd <= 0) {
                erros.push({ nomeProduto: aj.nomeProduto, erro: 'Quantidade inválida' });
                continue;
            }
            const resultado = await estoqueService.ajustar({
                produtoId: produto.id,
                vendedorId: null,
                tipo: aj.tipo || 'ENTRADA',
                quantidade: qtd,
                motivo: 'AJUSTE_MANUAL',
                observacao: aj.observacao || 'Correção de estoque via admin'
            });
            resultados.push({ nomeProduto: produto.nome, tipo: aj.tipo || 'ENTRADA', quantidade: qtd, estoqueDepois: resultado.estoqueDepois });
        } catch (err) {
            erros.push({ nomeProduto: aj.nomeProduto, erro: err.message });
        }
    }

    return res.json({ ok: true, aplicados: resultados.length, erros: erros.length, resultados, erros });
});

// Peso do pacote na planilha de importação: KG com até 3 casas (vírgula ou ponto) —
// a MESMA unidade que o formulário da tela mostra. Converte para gramas inteiras e
// devolve erro quando a célula não converte; ver backend/utils/pesoPacote.js.

// POST /api/admin-exec/import-etiquetas — upsert em lote de etiquetas (por codigoProduto)
router.post('/import-etiquetas', async (req, res) => {
    try {
        const { etiquetas, limparVazios } = req.body;

        if (limparVazios) {
            const del = await prisma.etiquetaProduto.deleteMany({
                where: { OR: [{ codigoProduto: '' }, { nomeProduto: '' }] }
            });
            if (!etiquetas?.length) return res.json({ ok: true, deletados: del.count });
        }

        // Pré-carrega produtos do catálogo para auto-vincular por código
        const todosProdutos = await prisma.produto.findMany({ select: { id: true, codigo: true } });
        if (!Array.isArray(etiquetas) || etiquetas.length === 0)
            return res.status(400).json({ error: 'Array etiquetas vazio.' });

        const criados = [], atualizados = [], erros = [];

        for (let i = 0; i < etiquetas.length; i++) {
            const et = etiquetas[i] || {};
            const linha = i + 1;   // 1 = primeira etiqueta enviada (linha da planilha)
            try {
                // Peso do pacote vem em KG na planilha. Célula vazia/ausente não mexe no que já
                // está gravado; célula preenchida e ilegível/fora da faixa DERRUBA a linha inteira
                // para erros[] — antes virava null calado e a linha era contada como sucesso.
                const peso = pesoPacoteDaPlanilhaKg(et.pesoPacote);
                if (!peso.ok) {
                    erros.push({ linha, codigo: et.codigoProduto, erro: peso.erro });
                    continue;
                }

                // Match por codigoProduto + pesoUnitario para não sobrescrever versões diferentes
                const existente = await prisma.etiquetaProduto.findFirst({
                    where: {
                        codigoProduto: String(et.codigoProduto),
                        pesoUnitario: parseInt(et.pesoUnitario) || 0,
                    }
                });
                // Auto-link: procura produto no catálogo, respeita unique constraint (produtoId)
                const produtoCat = todosProdutos.find(p => String(p.codigo).trim() === String(et.codigoProduto).trim());
                let produtoIdFinal = undefined;
                if (produtoCat?.id) {
                    const jaOcupado = await prisma.etiquetaProduto.findFirst({
                        where: { produtoId: produtoCat.id, id: { not: existente?.id ?? 'none' } }
                    });
                    if (!jaOcupado) produtoIdFinal = produtoCat.id;
                }
                const data = {
                    codigoProduto:         String(et.codigoProduto || ''),
                    nomeProduto:           String(et.nomeProduto || ''),
                    pesoUnitario:          parseInt(et.pesoUnitario) || 0,
                    pesoTabelaNutricional: parseInt(et.pesoTabelaNutricional) || 0,
                    valorEnergetico:       et.valorEnergetico   || null,
                    carboidratos:          et.carboidratos       || null,
                    acucaresTotais:        et.acucaresTotais      || null,
                    acucaresAdicionados:   et.acucaresAdicionados || null,
                    proteinas:             et.proteinas          || null,
                    gordurasTotais:        et.gordurasTotais     || null,
                    gordurasSaturadas:     et.gordurasSaturadas  || null,
                    gordurasTrans:         et.gordurasTrans      || null,
                    fibraAlimentar:        et.fibraAlimentar     || null,
                    sodio:                 et.sodio              || null,
                    produtoId:             produtoIdFinal,
                    quantidadeEmbalagem:   parseInt(et.quantidadeEmbalagem) || 1,
                    quantidadeAproximada:  Boolean(et.quantidadeAproximada),
                    // peso FIXO do pacote em gramas, convertido dos KG da planilha (1,350 → 1350).
                    // Célula vazia/ausente NÃO apaga o que já está gravado.
                    ...(peso.ausente ? {} : { pesoPacote: peso.gramas }),
                    composicao:            String(et.composicao  || ''),
                    modoPreparo:           String(et.modoPreparo || ''),
                    codigoBarras:          et.codigoBarras       || null,
                    contemLeite:           Boolean(et.contemLeite),
                    contemGluten:          Boolean(et.contemGluten),
                    contemLactose:         Boolean(et.contemLactose),
                    contemOvo:             Boolean(et.contemOvo),
                    alergenos:             Array.isArray(et.alergenos) ? et.alergenos.filter(Boolean) : [],
                    especieCrustaceos:     et.especieCrustaceos   || null,
                    especiePeixes:         et.especiePeixes        || null,
                    outrosAlergenos:       et.outrosAlergenos    || null,
                    avisosRotulo:          et.avisosRotulo        || null,
                    armazenamento:         et.armazenamento       || null,
                    validadeDias:          parseInt(et.validadeDias) || 90,
                    ativo:                 et.ativo !== false,
                    tipoProduto:           et.tipoProduto         || null,
                    tarjaPreta:            Boolean(et.tarjaPreta),
                };
                if (existente) {
                    await prisma.etiquetaProduto.update({ where: { id: existente.id }, data });
                    atualizados.push(et.codigoProduto);
                } else {
                    await prisma.etiquetaProduto.create({ data });
                    criados.push(et.codigoProduto);
                }
            } catch (e) {
                erros.push({ linha, codigo: et.codigoProduto, erro: e.message });
            }
        }
        return res.json({ ok: true, criados: criados.length, atualizados: atualizados.length, erros, detalhe: { criados, atualizados } });
    } catch (err) {
        console.error('[import-etiquetas]', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/migrar-alergenos
// Converte os booleans antigos (contemLeite/contemOvo) para a lista alergenos[]
router.post('/migrar-alergenos', async (req, res) => {
    try {
        const todas = await prisma.etiquetaProduto.findMany({
            select: { id: true, nomeProduto: true, contemLeite: true, contemOvo: true, alergenos: true }
        });
        const atualizadas = [];
        for (const et of todas) {
            if (Array.isArray(et.alergenos) && et.alergenos.length > 0) continue; // já tem
            const lista = [];
            if (et.contemLeite) lista.push('Leite');
            if (et.contemOvo)   lista.push('Ovos');
            if (lista.length === 0) continue;
            await prisma.etiquetaProduto.update({ where: { id: et.id }, data: { alergenos: lista } });
            atualizadas.push({ nome: et.nomeProduto, alergenos: lista });
        }
        return res.json({ ok: true, atualizadas: atualizadas.length, detalhe: atualizadas });
    } catch (err) {
        console.error('[migrar-alergenos]', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/fix-km-combustivel — corrige km errado em abastecimento
// Body: { veiculoId, kmErrado, kmCorreto }
router.post('/fix-km-combustivel', async (req, res) => {
    try {
        const { veiculoId, kmErrado, kmCorreto } = req.body;
        if (!veiculoId || kmErrado === undefined) {
            return res.status(400).json({ error: 'veiculoId e kmErrado obrigatórios' });
        }
        const registros = await prisma.despesa.findMany({
            where: { veiculoId, categoria: 'COMBUSTIVEL', kmNoAbastecimento: Number(kmErrado) },
            select: { id: true, dataReferencia: true, kmNoAbastecimento: true, litros: true, valor: true }
        });
        if (registros.length === 0) {
            return res.json({ ok: false, mensagem: 'Nenhum registro encontrado com esse km.' });
        }
        if (kmCorreto === null || kmCorreto === undefined) {
            // Sem kmCorreto: apenas lista os registros encontrados
            return res.json({ ok: true, encontrados: registros.length, registros });
        }
        const atualizados = [];
        for (const r of registros) {
            await prisma.despesa.update({ where: { id: r.id }, data: { kmNoAbastecimento: Number(kmCorreto) } });
            atualizados.push(r.id);
        }
        res.json({ ok: true, corrigidos: atualizados.length, ids: atualizados });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/recalcular-flex-historico
// Recalcula flexGerado por item e flexTotal dos pedidos dos últimos 30 dias
// aplicando as regras atuais de categoria (flexPositivo, flexNegativo, contabilizaFlex, isentoFlex)
router.post('/recalcular-flex-historico', async (req, res) => {
    try {
        const diasParam = parseInt(req.query.dias) || 30;
        const apenasSimular = req.query.simular === 'true';

        const trintaDiasAtras = new Date();
        trintaDiasAtras.setDate(trintaDiasAtras.getDate() - diasParam);

        // Carrega regras de categorias CA
        const catEstoque = await prisma.categoriaEstoque.findMany({ select: { nome: true, contabilizaFlex: true } });
        const catEstoqueMap = new Map(catEstoque.map(c => [c.nome, c.contabilizaFlex]));

        // Carrega regras de categorias comerciais
        const catProduto = await prisma.categoriaProduto.findMany({ select: { id: true, flexPositivo: true, flexNegativo: true } });
        const catProdutoMap = new Map(catProduto.map(c => [c.id, { flexPositivo: c.flexPositivo, flexNegativo: c.flexNegativo }]));

        // Busca produtos com suas categorias
        const produtos = await prisma.produto.findMany({ select: { id: true, categoria: true, categoriaProdutoId: true } });
        const produtoMap = new Map(produtos.map(p => {
            const contabilizaFlex = p.categoria ? (catEstoqueMap.get(p.categoria) ?? true) : true;
            const catComercial = p.categoriaProdutoId ? catProdutoMap.get(p.categoriaProdutoId) : null;
            return [p.id, { contabilizaFlex, flexPositivo: catComercial?.flexPositivo ?? true, flexNegativo: catComercial?.flexNegativo ?? true }];
        }));

        // Busca pedidos do período
        const pedidos = await prisma.pedido.findMany({
            where: {
                createdAt: { gte: trintaDiasAtras },
                statusEnvio: { not: 'EXCLUIDO' }
            },
            include: {
                itens: { select: { id: true, produtoId: true, valor: true, valorBase: true, quantidade: true, flexGerado: true } },
                cliente: { select: { categoriaCliente: { select: { isentoFlex: true } } } }
            }
        });

        const resultados = [];
        let pedidosAlterados = 0;
        let itensAlterados = 0;

        for (const pedido of pedidos) {
            const isentoFlex = pedido.cliente?.categoriaCliente?.isentoFlex || false;
            let novoFlexTotal = 0;
            const itensParaAtualizar = [];

            for (const item of pedido.itens) {
                let novoFlexGerado;

                if (isentoFlex || pedido.bonificacao) {
                    novoFlexGerado = 0;
                } else {
                    const flexBruto = (Number(item.valor) - Number(item.valorBase)) * Number(item.quantidade);
                    const regra = produtoMap.get(item.produtoId);
                    if (!regra || !regra.contabilizaFlex) {
                        novoFlexGerado = 0;
                    } else if (flexBruto > 0 && !regra.flexPositivo) {
                        novoFlexGerado = 0;
                    } else if (flexBruto < 0 && !regra.flexNegativo) {
                        novoFlexGerado = 0;
                    } else {
                        novoFlexGerado = flexBruto;
                    }
                }

                novoFlexTotal += novoFlexGerado;

                const flexAtual = Number(item.flexGerado || 0);
                if (Math.abs(flexAtual - novoFlexGerado) > 0.001) {
                    itensParaAtualizar.push({ id: item.id, novoFlexGerado, flexAtual });
                }
            }

            const flexTotalAtual = Number(pedido.flexTotal || 0);
            const mudouTotal = Math.abs(flexTotalAtual - novoFlexTotal) > 0.001;
            const mudouItens = itensParaAtualizar.length > 0;

            if (mudouTotal || mudouItens) {
                pedidosAlterados++;
                itensAlterados += itensParaAtualizar.length;
                resultados.push({
                    pedidoId: pedido.id,
                    numero: pedido.numero,
                    especial: pedido.especial,
                    flexAntes: flexTotalAtual,
                    flexDepois: novoFlexTotal,
                    itensMudados: itensParaAtualizar.length
                });

                if (!apenasSimular) {
                    // Atualiza itens
                    for (const it of itensParaAtualizar) {
                        await prisma.pedidoItem.update({ where: { id: it.id }, data: { flexGerado: it.novoFlexGerado } });
                    }
                    // Atualiza flexTotal do pedido
                    await prisma.pedido.update({ where: { id: pedido.id }, data: { flexTotal: novoFlexTotal } });
                }
            }
        }

        res.json({
            ok: true,
            simulacao: apenasSimular,
            diasConsiderados: diasParam,
            totalPedidos: pedidos.length,
            pedidosAlterados,
            itensAlterados,
            detalhes: resultados
        });
    } catch (e) {
        console.error('[admin-exec] recalcular-flex-historico:', e);
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/autolink-etiquetas-ean
// Vincula etiquetas sem produtoId procurando produto pelo EAN (codigoBarras == produto.ean)
router.post('/autolink-etiquetas-ean', async (req, res) => {
    try {
        const etiquetasSemLink = await prisma.etiquetaProduto.findMany({
            where: { produtoId: null },
            select: { id: true, codigoBarras: true, codigoProduto: true, nomeProduto: true }
        });

        const vinculadas = [], semMatch = [], erros = [];

        for (const et of etiquetasSemLink) {
            if (!et.codigoBarras) { semMatch.push(et.codigoProduto); continue; }
            try {
                const produto = await prisma.produto.findFirst({
                    where: { ean: et.codigoBarras },
                    select: { id: true, codigo: true, nome: true }
                });
                if (!produto) { semMatch.push(`${et.codigoProduto} (EAN ${et.codigoBarras})`); continue; }

                await prisma.etiquetaProduto.update({
                    where: { id: et.id },
                    data: { produtoId: produto.id }
                });
                vinculadas.push({ etiqueta: et.nomeProduto, produto: produto.nome, sku: produto.codigo });
            } catch (e) {
                erros.push({ codigo: et.codigoProduto, erro: e.message });
            }
        }

        return res.json({ ok: true, vinculadas: vinculadas.length, semMatch: semMatch.length, erros: erros.length, detalhe: { vinculadas, semMatch, erros } });
    } catch (err) {
        console.error('[autolink-etiquetas-ean]', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/sync-itempcp-nomes
// Corrige nomes defasados: faz o nome de cada ItemPcp (usado nas receitas)
// espelhar o nome atual do Produto vinculado. Idempotente.
router.post('/sync-itempcp-nomes', async (req, res) => {
    try {
        const itens = await prisma.itemPcp.findMany({
            where: { produtoId: { not: null } },
            select: { id: true, nome: true, produto: { select: { nome: true } } }
        });
        const corrigidos = [];
        for (const it of itens) {
            const nomeProduto = it.produto?.nome;
            if (nomeProduto && nomeProduto !== it.nome) {
                await prisma.itemPcp.update({ where: { id: it.id }, data: { nome: nomeProduto } });
                corrigidos.push({ de: it.nome, para: nomeProduto });
            }
        }
        return res.json({ ok: true, verificados: itens.length, corrigidos: corrigidos.length, detalhe: corrigidos });
    } catch (err) {
        console.error('[sync-itempcp-nomes]', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/dfe-status
// Diagnóstico da captura de NF-e (SEFAZ DF-e): controle de NSU, contagens por
// status e as 5 notas mais recentes.
router.get('/dfe-status', async (req, res) => {
    try {
        const sefazDfeService = require('../services/sefazDfeService');
        const [controle, ativa, porStatus, recentes] = await Promise.all([
            prisma.dfeControle.findUnique({ where: { id: 'dfe' } }),
            sefazDfeService.capturaAtiva(),
            prisma.notaEntrada.groupBy({ by: ['status'], _count: { _all: true } }),
            prisma.notaEntrada.findMany({
                orderBy: { criadoEm: 'desc' },
                take: 5,
                select: {
                    id: true, chave: true, numero: true, fornecedorNome: true,
                    emissao: true, valorTotal: true, status: true, manifestada: true, criadoEm: true
                }
            })
        ]);
        res.json({
            ok: true,
            capturaAtiva: ativa,
            controle,
            contagens: Object.fromEntries(porStatus.map((s) => [s.status, s._count._all])),
            notasRecentes: recentes
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/dfe-consultar
// Força um ciclo de captura de NF-e agora. Resposta síncrona resumida
// (timeout de 60s — se estourar, o ciclo continua em background).
router.post('/dfe-consultar', async (req, res) => {
    try {
        const sefazDfeService = require('../services/sefazDfeService');
        const timeout = new Promise((resolve) => setTimeout(
            () => resolve({ ok: true, timeout: true, motivo: 'Ciclo ainda em execução após 60s — segue em background (veja /dfe-status).' }),
            60000
        ));
        const resultado = await Promise.race([sefazDfeService.executarCiclo(), timeout]);
        res.json(resultado);
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/contas-pagar-status
// Diagnóstico do envio de Contas a Pagar → Conta Azul: contagens por status de
// envio, fornecedores pendentes/erro e as contas mais recentes com o motivo do erro.
router.get('/contas-pagar-status', async (req, res) => {
    try {
        const [porStatusConta, porStatusForn, contas, fornPend] = await Promise.all([
            prisma.contaPagar.groupBy({ by: ['statusEnvioCA'], _count: { _all: true } }),
            prisma.fornecedor.groupBy({ by: ['statusEnvioCA'], _count: { _all: true } }),
            prisma.contaPagar.findMany({
                orderBy: { criadoEm: 'desc' },
                take: 10,
                select: {
                    id: true, descricao: true, valorTotal: true, origem: true,
                    statusEnvioCA: true, erroEnvioCA: true, idEventoCA: true, protocoloCA: true,
                    criadoEm: true,
                    fornecedor: { select: { razaoSocial: true, contaAzulId: true, statusEnvioCA: true, erroEnvioCA: true } }
                }
            }),
            prisma.fornecedor.findMany({
                where: { statusEnvioCA: { in: ['ENVIAR', 'ENVIANDO', 'ERRO'] } },
                take: 10,
                select: { id: true, razaoSocial: true, cnpjCpf: true, statusEnvioCA: true, erroEnvioCA: true, contaAzulId: true }
            })
        ]);
        const caConfig = await prisma.contaAzulConfig.findFirst({ select: { id: true, updatedAt: true } }).catch(() => null);
        res.json({
            ok: true,
            caConectada: !!caConfig,
            contasPorStatusEnvio: Object.fromEntries(porStatusConta.map((s) => [s.statusEnvioCA, s._count._all])),
            fornecedoresPorStatusEnvio: Object.fromEntries(porStatusForn.map((s) => [s.statusEnvioCA, s._count._all])),
            fornecedoresPendentes: fornPend,
            contasRecentes: contas
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/contas-pagar-reenviar
// Re-enfileira para o CA todas as Contas a Pagar que ficaram em ERRO
// (equivale ao botão "reenviar" da tela, em lote). Diagnóstico/manutenção.
router.post('/contas-pagar-reenviar', async (req, res) => {
    try {
        const r = await prisma.contaPagar.updateMany({
            where: { statusEnvioCA: 'ERRO' },
            data: { statusEnvioCA: 'ENVIAR', erroEnvioCA: null }
        });
        res.json({ ok: true, reenfileiradas: r.count });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/contas-pagar-reconciliar
// Conserta contas que ficaram em ERRO mas cujo erro menciona "protocolo" (indício de que o CA
// aceitou/criou o evento apesar do erro). Para cada uma, tenta localizar o evento no CA pelo
// codigo_referencia (id da conta). Se achar → adota (idEventoCA + mapeia parcelas + ENVIADO),
// SEM duplicar. Se não achar com segurança, deixa como está e reporta.
// Recupera casos como a despesa da "BERNADETE" (existe no CA, ERRO no app).
router.post('/contas-pagar-reconciliar', async (req, res) => {
    try {
        const caSync = require('../services/contasPagarCaSyncService');
        const caConfig = await prisma.contaAzulConfig.findFirst().catch(() => null);
        if (!caConfig) return res.status(400).json({ ok: false, error: 'Conta Azul não conectada (sem token).' });

        const candidatas = await prisma.contaPagar.findMany({
            where: {
                statusEnvioCA: 'ERRO',
                erroEnvioCA: { contains: 'protocolo', mode: 'insensitive' }
            },
            include: { fornecedor: true, parcelas: true },
            orderBy: { criadoEm: 'asc' },
            take: 100
        });

        let reconciliadas = 0;
        const detalhes = [];
        for (const conta of candidatas) {
            try {
                const eventoId = await caSync._encontrarEventoPorReferencia(conta.id, conta);
                if (eventoId) {
                    await prisma.contaPagar.update({
                        where: { id: conta.id },
                        data: { idEventoCA: eventoId, erroEnvioCA: null }
                    });
                    await caSync._mapearParcelasCA(conta.id, eventoId); // fecha em ENVIADO ao casar as parcelas
                    reconciliadas++;
                    detalhes.push({ id: conta.id, descricao: conta.descricao, resultado: 'RECONCILIADA', eventoId });
                } else {
                    detalhes.push({ id: conta.id, descricao: conta.descricao, resultado: 'NAO_ENCONTRADA' });
                }
            } catch (err) {
                detalhes.push({ id: conta.id, descricao: conta.descricao, resultado: 'ERRO_BUSCA', erro: err.message });
            }
        }

        res.json({ ok: true, verificadas: candidatas.length, reconciliadas, detalhes });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-extrato-conciliado?contaId=&limite=20
// Confere o que a conciliação bancária fez: cada lançamento CONCILIADO com a baixa a que
// ficou preso (valor do extrato × valor da baixa, incluindo juros/multa) e se a baixa foi
// ao CA. Serve para auditar as conciliações de teste — conciliar NÃO dá baixa em nada,
// então aqui a gente confirma que os dois lados batem de verdade.
router.get('/diag-extrato-conciliado', async (req, res) => {
    try {
        const where = { status: 'CONCILIADO' };
        if (req.query.contaId) where.contaFinanceiraCaId = String(req.query.contaId);
        const linhas = await prisma.extratoLancamento.findMany({
            where,
            orderBy: { conciliadoEm: 'desc' },
            take: Math.min(Number(req.query.limite) || 20, 100)
        });

        const n = (v) => Number(v || 0);
        const saida = [];
        for (const l of linhas) {
            const base = {
                data: l.data.toISOString().slice(0, 10),
                descricao: l.descricao,
                beneficiarioNoBanco: l.nome || l.payee || null,
                documento: l.checkNum || l.refNum || null,
                tipo: l.tipo,
                valorExtrato: n(l.valor),
                auto: l.conciliadoAuto,
                conciliadoEm: l.conciliadoEm
            };
            if (l.pagamentoParcelaPagarId) {
                const p = await prisma.pagamentoParcelaPagar.findUnique({
                    where: { id: l.pagamentoParcelaPagarId },
                    include: { parcelaPagar: { include: { contaPagar: { include: { fornecedor: true } } } } }
                });
                const totalBaixa = p ? n(p.valorPago) + n(p.juros) + n(p.multa) : 0;
                saida.push({
                    ...base,
                    baixa: p ? {
                        despesa: p.parcelaPagar?.contaPagar?.descricao,
                        fornecedor: p.parcelaPagar?.contaPagar?.fornecedor?.razaoSocial || null,
                        valorPago: n(p.valorPago), juros: n(p.juros), multa: n(p.multa), total: totalBaixa,
                        dataPagamento: p.dataPagamento?.toISOString().slice(0, 10),
                        statusEnvioCA: p.statusEnvioCA,
                        origem: p.origem,
                        estornado: p.estornado
                    } : null,
                    confere: p ? Math.abs(totalBaixa - n(l.valor)) <= 0.01 : false
                });
            } else if (l.pagamentoParcelaId) {
                const p = await prisma.pagamentoParcela.findUnique({
                    where: { id: l.pagamentoParcelaId },
                    include: { parcela: { include: { contaReceber: { include: { cliente: true } } } } }
                });
                saida.push({
                    ...base,
                    baixa: p ? {
                        cliente: p.parcela?.contaReceber?.cliente?.Nome || null,
                        valorRecebido: n(p.valorRecebido),
                        dataPagamento: p.dataPagamento?.toISOString().slice(0, 10),
                        estornado: p.estornado
                    } : null,
                    confere: p ? Math.abs(n(p.valorRecebido) - n(l.valor)) <= 0.01 : false
                });
            } else {
                saida.push({ ...base, baixa: 'GRUPO (N↔M)', confere: null });
            }
        }
        res.json({
            total: saida.length,
            divergentes: saida.filter((s) => s.confere === false).length,
            lancamentos: saida
        });
    } catch (error) {
        console.error('Erro no diag da conciliação bancária:', error);
        res.status(500).json({ error: error.message });
    }
});

// GET /api/admin-exec/diag-conciliados-sem-baixa?contaId=&de=YYYY-MM-DD&ate=YYYY-MM-DD
// AUDITORIA (somente leitura): todo lançamento CONCILIADO da conciliação bancária cuja
// contraparte no app NÃO está quitada — a regra do sistema é "conciliar dá baixa"
// (direto no aberto) ou "conciliar amarra uma baixa que já existe" (parcela já paga).
// Encontra: (a) crédito conciliado com parcela a receber ainda ABERTO/PARCIAL/VENCIDO,
// (b) idem para débito × parcela a pagar, (c) conciliado apontando para baixa ESTORNADA,
// (d) conciliado órfão: sem vínculo direto E sem grupo (fora as linhas ca-arq-, que são
// recebimentos arquivados do CA sem parcela local — esperado).
router.get('/diag-conciliados-sem-baixa', async (req, res) => {
    try {
        const ymd = (d) => d ? new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) : null;
        const n = (v) => Number(v || 0);
        const where = { status: 'CONCILIADO' };
        if (req.query.contaId) where.contaFinanceiraCaId = String(req.query.contaId);
        if (req.query.de || req.query.ate) {
            where.data = {};
            if (req.query.de) where.data.gte = new Date(`${req.query.de}T00:00:00-03:00`);
            if (req.query.ate) where.data.lte = new Date(`${req.query.ate}T23:59:59-03:00`);
        }
        const lancs = await prisma.extratoLancamento.findMany({
            where,
            select: {
                id: true, fitId: true, data: true, valor: true, tipo: true, descricao: true,
                contaFinanceiraCaId: true, conciliadoAuto: true, conciliadoEm: true,
                pagamentoParcelaId: true, pagamentoParcelaPagarId: true
            }
        });

        // Grupos dos lançamentos sem vínculo direto
        const idsSemLink = lancs.filter((l) => !l.pagamentoParcelaId && !l.pagamentoParcelaPagarId).map((l) => l.id);
        const itensLanc = idsSemLink.length ? await prisma.conciliacaoGrupoItem.findMany({
            where: { extratoLancamentoId: { in: idsSemLink } },
            select: { grupoId: true, extratoLancamentoId: true }
        }) : [];
        const grupoPorLanc = new Map(itensLanc.map((i) => [i.extratoLancamentoId, i.grupoId]));
        const grupoIds = [...new Set(itensLanc.map((i) => i.grupoId))];
        const itensGrupos = grupoIds.length ? await prisma.conciliacaoGrupoItem.findMany({
            where: { grupoId: { in: grupoIds } },
            select: { grupoId: true, pagamentoParcelaId: true, pagamentoParcelaPagarId: true }
        }) : [];
        const baixasPorGrupo = new Map();
        for (const it of itensGrupos) {
            if (!baixasPorGrupo.has(it.grupoId)) baixasPorGrupo.set(it.grupoId, { rec: [], pag: [] });
            if (it.pagamentoParcelaId) baixasPorGrupo.get(it.grupoId).rec.push(it.pagamentoParcelaId);
            if (it.pagamentoParcelaPagarId) baixasPorGrupo.get(it.grupoId).pag.push(it.pagamentoParcelaPagarId);
        }

        // Todas as baixas envolvidas (diretas + de grupo), com a parcela e a conta
        const recIds = [...new Set([
            ...lancs.map((l) => l.pagamentoParcelaId).filter(Boolean),
            ...itensGrupos.map((i) => i.pagamentoParcelaId).filter(Boolean)
        ])];
        const pagIds = [...new Set([
            ...lancs.map((l) => l.pagamentoParcelaPagarId).filter(Boolean),
            ...itensGrupos.map((i) => i.pagamentoParcelaPagarId).filter(Boolean)
        ])];
        const [recs, pags] = await Promise.all([
            recIds.length ? prisma.pagamentoParcela.findMany({
                where: { id: { in: recIds } },
                select: {
                    id: true, estornado: true, valorRecebido: true,
                    parcela: {
                        select: {
                            id: true, numeroParcela: true, status: true, valor: true, valorPago: true,
                            contaReceber: {
                                select: {
                                    status: true,
                                    pedido: { select: { numero: true } },
                                    cliente: { select: { Nome: true, NomeFantasia: true } }
                                }
                            }
                        }
                    }
                }
            }) : [],
            pagIds.length ? prisma.pagamentoParcelaPagar.findMany({
                where: { id: { in: pagIds } },
                select: {
                    id: true, estornado: true, valorPago: true,
                    parcelaPagar: {
                        select: {
                            id: true, numeroParcela: true, status: true, valor: true,
                            contaPagar: { select: { status: true, descricao: true, fornecedor: { select: { razaoSocial: true } } } }
                        }
                    }
                }
            }) : []
        ]);
        const recPorId = new Map(recs.map((r) => [r.id, r]));
        const pagPorId = new Map(pags.map((p) => [p.id, p]));

        const ABERTOS = new Set(['PENDENTE', 'ABERTO', 'PARCIAL', 'VENCIDO', 'ATRASADO']);
        const problemas = [];
        const orfaosInesperados = [];
        let orfaosCaArq = 0, okDireto = 0, okGrupo = 0;

        const checarRec = (r) => {
            if (!r) return { tipo: 'BAIXA_SUMIU' };
            if (r.estornado) return { tipo: 'BAIXA_ESTORNADA' };
            const st = r.parcela?.status;
            if (ABERTOS.has(st)) return { tipo: 'PARCELA_NAO_QUITADA', status: st };
            const stConta = r.parcela?.contaReceber?.status;
            if (ABERTOS.has(stConta)) return { tipo: 'CONTA_NAO_QUITADA', status: stConta };
            return null;
        };
        const checarPag = (p) => {
            if (!p) return { tipo: 'BAIXA_SUMIU' };
            if (p.estornado) return { tipo: 'BAIXA_ESTORNADA' };
            const st = p.parcelaPagar?.status;
            if (ABERTOS.has(st)) return { tipo: 'PARCELA_NAO_QUITADA', status: st };
            const stConta = p.parcelaPagar?.contaPagar?.status;
            if (ABERTOS.has(stConta)) return { tipo: 'CONTA_NAO_QUITADA', status: stConta };
            return null;
        };
        const rotuloRec = (r) => r ? {
            pedido: r.parcela?.contaReceber?.pedido?.numero || null,
            cliente: r.parcela?.contaReceber?.cliente?.NomeFantasia || r.parcela?.contaReceber?.cliente?.Nome || null,
            parcela: r.parcela?.numeroParcela ?? null,
            parcelaId: r.parcela?.id || null,
            statusParcela: r.parcela?.status || null,
            statusConta: r.parcela?.contaReceber?.status || null,
            valorParcela: n(r.parcela?.valor), valorPago: n(r.parcela?.valorPago), valorBaixa: n(r.valorRecebido)
        } : null;
        const rotuloPag = (p) => p ? {
            fornecedor: p.parcelaPagar?.contaPagar?.fornecedor?.razaoSocial || null,
            despesa: p.parcelaPagar?.contaPagar?.descricao || null,
            parcela: p.parcelaPagar?.numeroParcela ?? null,
            parcelaId: p.parcelaPagar?.id || null,
            statusParcela: p.parcelaPagar?.status || null,
            statusConta: p.parcelaPagar?.contaPagar?.status || null,
            valorParcela: n(p.parcelaPagar?.valor), valorBaixa: n(p.valorPago)
        } : null;

        for (const l of lancs) {
            const base = {
                lancamentoId: l.id, data: ymd(l.data), valor: n(l.valor), tipo: l.tipo,
                descricao: l.descricao, contaFinanceiraCaId: l.contaFinanceiraCaId,
                auto: l.conciliadoAuto, conciliadoEm: l.conciliadoEm
            };
            if (l.pagamentoParcelaId || l.pagamentoParcelaPagarId) {
                const prob = l.pagamentoParcelaId ? checarRec(recPorId.get(l.pagamentoParcelaId)) : checarPag(pagPorId.get(l.pagamentoParcelaPagarId));
                if (prob) {
                    problemas.push({
                        ...base, vinculo: 'DIRETO', problema: prob.tipo, statusEncontrado: prob.status || null,
                        alvo: l.pagamentoParcelaId ? rotuloRec(recPorId.get(l.pagamentoParcelaId)) : rotuloPag(pagPorId.get(l.pagamentoParcelaPagarId))
                    });
                } else okDireto++;
                continue;
            }
            const grupoId = grupoPorLanc.get(l.id);
            if (grupoId) {
                const b = baixasPorGrupo.get(grupoId) || { rec: [], pag: [] };
                const probs = [
                    ...b.rec.map((id) => ({ id, prob: checarRec(recPorId.get(id)), alvo: rotuloRec(recPorId.get(id)) })),
                    ...b.pag.map((id) => ({ id, prob: checarPag(pagPorId.get(id)), alvo: rotuloPag(pagPorId.get(id)) }))
                ].filter((x) => x.prob);
                if (b.rec.length + b.pag.length === 0) {
                    problemas.push({ ...base, vinculo: 'GRUPO', problema: 'GRUPO_SEM_NENHUMA_BAIXA', grupoId });
                } else if (probs.length) {
                    problemas.push({
                        ...base, vinculo: 'GRUPO', grupoId,
                        problema: probs[0].prob.tipo, statusEncontrado: probs[0].prob.status || null,
                        alvos: probs.map((x) => x.alvo)
                    });
                } else okGrupo++;
                continue;
            }
            // Sem vínculo e sem grupo
            if (String(l.fitId || '').startsWith('ca-arq-')) { orfaosCaArq++; continue; }
            orfaosInesperados.push(base);
        }

        const contasFin = await prisma.contaFinanceira.findMany({ select: { id: true, nomeBanco: true } });
        const nomeConta = new Map(contasFin.map((c) => [c.id, c.nomeBanco]));
        const marcarConta = (x) => ({ ...x, conta: nomeConta.get(x.contaFinanceiraCaId) || x.contaFinanceiraCaId });

        res.json({
            ok: true,
            regra: 'Conciliar dá baixa (aberto) ou amarra baixa existente (parcela já paga) — aqui aparece o que fugiu disso.',
            totalConciliados: lancs.length,
            saudaveis: { vinculoDireto: okDireto, viaGrupo: okGrupo, arquivadosCA: orfaosCaArq },
            problemas: { qtd: problemas.length, itens: problemas.slice(0, 200).map(marcarConta) },
            orfaosInesperados: { qtd: orfaosInesperados.length, itens: orfaosInesperados.slice(0, 100).map(marcarConta) }
        });
    } catch (error) {
        console.error('[admin-exec] Erro diag-conciliados-sem-baixa:', error);
        res.status(500).json({ ok: false, error: error.message });
    }
});

// POST /api/admin-exec/diag-conciliados-sem-baixa/corrigir  body: { aplicar: true|false }
// Corrige os vínculos quebrados achados pela auditoria acima (sem aplicar = só mostra o plano):
//  (a) lançamento CONCILIADO preso a baixa ESTORNADA com a parcela PAGA por outra baixa ativa
//      → re-aponta o vínculo para a baixa ativa (mesma parcela, mesma conta, valor batendo, livre);
//  (b) GRUPO cujas baixas foram TODAS estornadas/canceladas depois da conciliação
//      → desfaz a conciliação (a linha do extrato volta para PENDENTE, para conciliar de novo
//        com a despesa certa). Nada além desses dois casos é tocado.
router.post('/diag-conciliados-sem-baixa/corrigir', async (req, res) => {
    try {
        const aplicar = req.body?.aplicar === true;
        const n = (v) => Number(v || 0);
        const plano = [];

        // ── (a) vínculo direto → baixa estornada ──
        const lancs = await prisma.extratoLancamento.findMany({
            where: { status: 'CONCILIADO', OR: [{ pagamentoParcelaId: { not: null } }, { pagamentoParcelaPagarId: { not: null } }] },
            select: { id: true, valor: true, tipo: true, data: true, descricao: true, contaFinanceiraCaId: true, pagamentoParcelaId: true, pagamentoParcelaPagarId: true }
        });
        const recIds = lancs.map((l) => l.pagamentoParcelaId).filter(Boolean);
        const pagIds = lancs.map((l) => l.pagamentoParcelaPagarId).filter(Boolean);
        const [recsEst, pagsEst] = await Promise.all([
            recIds.length ? prisma.pagamentoParcela.findMany({ where: { id: { in: recIds }, estornado: true }, select: { id: true, parcelaId: true } }) : [],
            pagIds.length ? prisma.pagamentoParcelaPagar.findMany({ where: { id: { in: pagIds }, estornado: true }, select: { id: true, parcelaPagarId: true } }) : []
        ]);
        const recEstPorId = new Map(recsEst.map((r) => [r.id, r]));
        const pagEstPorId = new Map(pagsEst.map((p) => [p.id, p]));

        // baixas já usadas em qualquer lugar (vínculo direto ou item de grupo)
        const [usoDireto, usoGrupo] = await Promise.all([
            prisma.extratoLancamento.findMany({ where: { status: 'CONCILIADO' }, select: { pagamentoParcelaId: true, pagamentoParcelaPagarId: true } }),
            prisma.conciliacaoGrupoItem.findMany({ select: { pagamentoParcelaId: true, pagamentoParcelaPagarId: true } })
        ]);
        const usados = new Set([...usoDireto, ...usoGrupo].flatMap((u) => [u.pagamentoParcelaId, u.pagamentoParcelaPagarId]).filter(Boolean));

        for (const l of lancs) {
            const est = l.pagamentoParcelaId ? recEstPorId.get(l.pagamentoParcelaId) : pagEstPorId.get(l.pagamentoParcelaPagarId);
            if (!est) continue;
            let novo = null, motivo = null, ativasInfo = [];
            if (l.pagamentoParcelaId) {
                // Candidatas: baixas ativas da MESMA parcela e das parcelas IRMÃS da mesma conta
                const parcelaEst = await prisma.parcela.findUnique({ where: { id: est.parcelaId }, select: { contaReceberId: true } });
                const ativas = await prisma.pagamentoParcela.findMany({
                    where: { estornado: false, parcela: { contaReceberId: parcelaEst?.contaReceberId || '-' } },
                    select: { id: true, valorRecebido: true, contaFinanceiraCaId: true, dataPagamento: true, observacao: true, parcela: { select: { numeroParcela: true } } }
                });
                ativasInfo = ativas.map((b) => ({ id: b.id, parcela: b.parcela?.numeroParcela, valor: n(b.valorRecebido), conta: b.contaFinanceiraCaId, data: b.dataPagamento, jaUsada: usados.has(b.id), obs: (b.observacao || '').slice(0, 80) }));
                const livres = ativas.filter((b) => !usados.has(b.id) && Math.abs(n(b.valorRecebido) - n(l.valor)) <= 0.02);
                novo = livres.length === 1 ? livres[0] : null;
                motivo = livres.length === 0 ? 'sem baixa ativa livre com o valor — desconciliar' : (livres.length > 1 ? 'mais de uma candidata — manual' : null);
            } else {
                const parcelaEst = await prisma.parcelaPagar.findUnique({ where: { id: est.parcelaPagarId }, select: { contaPagarId: true } });
                const ativas = await prisma.pagamentoParcelaPagar.findMany({
                    where: { estornado: false, parcelaPagar: { contaPagarId: parcelaEst?.contaPagarId || '-' } },
                    select: { id: true, valorPago: true, juros: true, multa: true, contaFinanceiraCaId: true, dataPagamento: true, origem: true, observacao: true, parcelaPagar: { select: { numeroParcela: true } } }
                });
                ativasInfo = ativas.map((b) => ({ id: b.id, parcela: b.parcelaPagar?.numeroParcela, valor: Math.round((n(b.valorPago) + n(b.juros) + n(b.multa)) * 100) / 100, conta: b.contaFinanceiraCaId, data: b.dataPagamento, origem: b.origem, jaUsada: usados.has(b.id), obs: (b.observacao || '').slice(0, 80) }));
                const livres = ativas.filter((b) => !usados.has(b.id) && Math.abs(n(b.valorPago) + n(b.juros) + n(b.multa) - n(l.valor)) <= 0.02);
                novo = livres.length === 1 ? livres[0] : null;
                motivo = livres.length === 0 ? 'sem baixa ativa livre com o valor — desconciliar' : (livres.length > 1 ? 'mais de uma candidata — manual' : null);
            }
            const desconciliar = !novo && motivo && motivo.includes('desconciliar');
            const acao = {
                caso: novo ? 'RELINK_BAIXA_ESTORNADA' : (desconciliar ? 'DESCONCILIAR_SEM_BAIXA_VIVA' : 'MANUAL'),
                lancamentoId: l.id, data: l.data, valor: n(l.valor),
                tipo: l.tipo, descricao: l.descricao, baixaEstornadaId: est.id,
                novaBaixaId: novo?.id || null, executado: false, motivoSemAcao: novo ? null : motivo,
                baixasAtivasDaConta: ativasInfo
            };
            if (aplicar && novo) {
                await prisma.extratoLancamento.update({
                    where: { id: l.id },
                    data: l.pagamentoParcelaId ? { pagamentoParcelaId: novo.id } : { pagamentoParcelaPagarId: novo.id }
                });
                usados.add(novo.id);
                acao.executado = true;
            } else if (aplicar && desconciliar) {
                // Nada vivo para amarrar: a linha volta para PENDENTE (conciliar de novo com o certo)
                await prisma.extratoLancamento.update({
                    where: { id: l.id },
                    data: { status: 'PENDENTE', pagamentoParcelaId: null, pagamentoParcelaPagarId: null, conciliadoAuto: false, conciliadoPorId: null, conciliadoEm: null }
                });
                acao.executado = true;
            }
            plano.push(acao);
        }

        // ── (b) grupos com TODAS as baixas estornadas ──
        const grupos = await prisma.conciliacaoGrupo.findMany({
            select: { id: true, itens: { select: { extratoLancamentoId: true, pagamentoParcelaId: true, pagamentoParcelaPagarId: true } } }
        });
        for (const g of grupos) {
            const recG = g.itens.map((i) => i.pagamentoParcelaId).filter(Boolean);
            const pagG = g.itens.map((i) => i.pagamentoParcelaPagarId).filter(Boolean);
            if (recG.length + pagG.length === 0) continue;
            const [recAtivas, pagAtivas] = await Promise.all([
                recG.length ? prisma.pagamentoParcela.count({ where: { id: { in: recG }, estornado: false } }) : 0,
                pagG.length ? prisma.pagamentoParcelaPagar.count({ where: { id: { in: pagG }, estornado: false } }) : 0
            ]);
            if (recAtivas + pagAtivas > 0) continue; // alguma baixa viva — grupo fica
            const lancIds = g.itens.map((i) => i.extratoLancamentoId).filter(Boolean);
            const acao = { caso: 'DESFAZER_GRUPO_TODO_ESTORNADO', grupoId: g.id, lancamentos: lancIds, executado: false };
            if (aplicar && lancIds.length) {
                const conciliacaoService = require('../services/conciliacaoBancariaService');
                await conciliacaoService.desfazer({ lancamentoId: lancIds[0] }); // desfaz o grupo inteiro (irmãos juntos)
                acao.executado = true;
            }
            plano.push(acao);
        }

        res.json({ ok: true, aplicar, acoes: plano.length, plano });
    } catch (error) {
        console.error('[admin-exec] Erro corrigir conciliados-sem-baixa:', error);
        res.status(500).json({ ok: false, error: error.message });
    }
});

// GET /api/admin-exec/contas-pagar-conciliacao-suspeitas
// Varre vínculos suspeitos com o CA (incidente do ICMS DESTDA, 07/2026):
//  (a) parcelas com baixa vinda do CA cujo total pago EXCEDE o valor da parcela
//      (indício de parcela mapeada no evento errado — a baixa era de outro título);
//  (b) contas vinculadas a evento do CA cuja "nota" é texto livre (não numérica) —
//      grupo de risco da conciliação antiga, que casava por texto sem conferir valor.
router.get('/contas-pagar-conciliacao-suspeitas', async (req, res) => {
    try {
        const parcelas = await prisma.parcelaPagar.findMany({
            where: { idParcelaCA: { not: null }, pagamentos: { some: { origem: 'CA', estornado: false } } },
            include: {
                pagamentos: { where: { estornado: false } },
                contaPagar: {
                    select: {
                        id: true, descricao: true, numeroNota: true, idEventoCA: true, statusEnvioCA: true,
                        fornecedor: { select: { razaoSocial: true } }
                    }
                }
            }
        });
        const baixasDivergentes = [];
        for (const p of parcelas) {
            const pago = p.pagamentos.reduce((s, x) => s + Number(x.valorPago), 0);
            const desconto = p.pagamentos.reduce((s, x) => s + Number(x.desconto || 0), 0);
            if (pago > Number(p.valor) - desconto + 0.02) {
                baixasDivergentes.push({
                    contaId: p.contaPagar.id,
                    descricao: p.contaPagar.descricao,
                    fornecedor: p.contaPagar.fornecedor?.razaoSocial || null,
                    numeroNota: p.contaPagar.numeroNota,
                    idEventoCA: p.contaPagar.idEventoCA,
                    parcelaId: p.id, numeroParcela: p.numeroParcela, status: p.status,
                    vencimento: p.dataVencimento,
                    valorParcela: Number(p.valor),
                    totalPago: Math.round(pago * 100) / 100
                });
            }
        }
        const comEventoENota = await prisma.contaPagar.findMany({
            where: { idEventoCA: { not: null }, numeroNota: { not: null } },
            select: { id: true, descricao: true, numeroNota: true, idEventoCA: true, valorTotal: true, statusEnvioCA: true }
        });
        const notaTextoLivre = comEventoENota.filter(
            (c) => !/^\d{3,}([-/.]\d{1,4})?$/.test(String(c.numeroNota).trim())
        );
        res.json({ ok: true, baixasDivergentes, contasNotaTextoLivreComEvento: notaTextoLivre });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/contas-pagar-desvincular/:contaId?reenviar=1
// Desfaz um vínculo ERRADO com o CA: apaga as baixas importadas do CA (origem 'CA') das
// parcelas da conta, zera idParcelaCA/baixadoViaCA/idEventoCA/protocoloCA, recalcula os
// status e (com ?reenviar=1) re-enfileira o envio para criar a despesa certa no CA.
// NÃO mexe em baixas registradas no app (origem != 'CA').
router.post('/contas-pagar-desvincular/:contaId', async (req, res) => {
    try {
        const caSync = require('../services/contasPagarCaSyncService');
        const { contaId } = req.params;
        const reenviar = String(req.query.reenviar || '') === '1';
        const conta = await prisma.contaPagar.findUnique({
            where: { id: contaId },
            include: { parcelas: true }
        });
        if (!conta) return res.status(404).json({ ok: false, error: 'Conta não encontrada.' });

        const resumo = { contaId, descricao: conta.descricao, baixasApagadas: 0, parcelasDesvinculadas: 0 };
        await prisma.$transaction(async (tx) => {
            for (const p of conta.parcelas) {
                const r = await tx.pagamentoParcelaPagar.deleteMany({
                    where: { parcelaPagarId: p.id, origem: 'CA' }
                });
                resumo.baixasApagadas += r.count;
                if (p.idParcelaCA || p.baixadoViaCA) {
                    await tx.parcelaPagar.update({
                        where: { id: p.id },
                        data: { idParcelaCA: null, baixadoViaCA: false }
                    });
                    resumo.parcelasDesvinculadas++;
                }
            }
            await tx.contaPagar.update({
                where: { id: contaId },
                data: {
                    idEventoCA: null,
                    protocoloCA: null,
                    ...(reenviar ? { statusEnvioCA: 'ENVIAR', erroEnvioCA: null } : {})
                }
            });
        }, { timeout: 20000, maxWait: 10000 });

        // Recalcula status fora da transação (cada recálculo é idempotente e isolado)
        for (const p of conta.parcelas) {
            await caSync.recalcularParcelaEConta(prisma, p.id);
        }
        const depois = await prisma.contaPagar.findUnique({
            where: { id: contaId },
            select: {
                status: true, statusEnvioCA: true, idEventoCA: true,
                parcelas: { select: { numeroParcela: true, status: true, valorPago: true, idParcelaCA: true } }
            }
        });
        res.json({ ok: true, ...resumo, reenviar, depois });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// ── Financeiro POR CONTA (banco/caixa) — diagnóstico e backfill ──

// GET /api/admin-exec/financeiro-contas-diag — quanto de cada lado já tem a conta financeira preenchida
router.get('/financeiro-contas-diag', async (req, res) => {
    try {
        const [contasFin, pagTotal, pagSemConta, recPagas, recSemConta] = await Promise.all([
            prisma.contaFinanceira.count(),
            prisma.pagamentoParcelaPagar.count({ where: { estornado: false } }),
            prisma.pagamentoParcelaPagar.count({ where: { estornado: false, contaFinanceiraCaId: null } }),
            prisma.parcela.count({ where: { status: 'PAGO' } }),
            prisma.parcela.count({ where: { status: 'PAGO', contaFinanceiraCaId: null } })
        ]);
        const bancos = await prisma.contaFinanceira.findMany({ select: { id: true, nomeBanco: true, tipoUso: true, ativo: true }, orderBy: { nomeBanco: 'asc' } });
        res.json({
            ok: true,
            contasFinanceirasCadastradas: contasFin,
            pagar: { totalBaixas: pagTotal, semConta: pagSemConta, comConta: pagTotal - pagSemConta },
            receber: { totalPagas: recPagas, semConta: recSemConta, comConta: recPagas - recSemConta },
            backfillReceber: _backfillReceber,
            bancos
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/contas-financeiras-sync — puxa a lista de bancos/caixas do CA para a tabela local
router.post('/contas-financeiras-sync', async (req, res) => {
    try {
        const caSync = require('../services/contasPagarCaSyncService');
        const r = await caSync.sincronizarContasFinanceiras();
        res.json(r);
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/backfill-conta-pagar?limite=300 — preenche o banco nas baixas antigas de contas a PAGAR
router.post('/backfill-conta-pagar', async (req, res) => {
    try {
        const caSync = require('../services/contasPagarCaSyncService');
        const limite = Math.min(1000, Math.max(1, parseInt(req.query.limite, 10) || 300));
        const r = await caSync.backfillContasFinanceirasPagar(limite);
        res.json(r);
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/backfill-conta-receber?limite=40 — re-sincroniza do CA as contas a RECEBER
// pagas que estão sem banco, para preencher contaFinanceiraCaId. Limitado (cada conta bate no CA).
router.post('/backfill-conta-receber', async (req, res) => {
    try {
        const receberSync = require('../services/contasReceberSyncService');
        const caConfig = await prisma.contaAzulConfig.findFirst().catch(() => null);
        if (!caConfig) return res.status(400).json({ ok: false, error: 'Conta Azul não conectada (sem token).' });

        // Modo assíncrono (?async=1): dispara o processamento no servidor e responde na hora,
        // varrendo TODAS as contas em segundo plano (evita timeout do proxy em lotes grandes).
        // Acompanhe pela rota financeiro-contas-diag (receber.semConta cai até zerar).
        if (req.query.async === '1' || req.query.async === 'true') {
            if (_backfillReceber.rodando) {
                return res.json({ ok: true, jaRodando: true, progresso: _backfillReceber.progresso });
            }
            _backfillReceber.rodando = true;
            _backfillReceber.progresso = { processadas: 0, erros: 0, iniciadoEm: new Date().toISOString() };
            (async () => {
                try {
                    // eslint-disable-next-line no-constant-condition
                    while (true) {
                        const parcelas = await prisma.parcela.findMany({
                            where: { status: 'PAGO', contaFinanceiraCaId: null, contaReceber: { pedido: { idVendaContaAzul: { not: null }, especial: false } } },
                            select: { contaReceberId: true },
                            take: 400
                        });
                        const ids = [...new Set(parcelas.map((p) => p.contaReceberId))];
                        if (ids.length === 0) break;
                        let algumPreenchido = false;
                        for (const contaId of ids) {
                            try {
                                await receberSync.sincronizarConta(contaId, { semLog: true });
                                const cheias = await prisma.parcela.count({ where: { contaReceberId: contaId, status: 'PAGO', contaFinanceiraCaId: { not: null } } });
                                if (cheias > 0) algumPreenchido = true;
                                _backfillReceber.progresso.processadas++;
                            } catch (err) {
                                _backfillReceber.progresso.erros++;
                            }
                        }
                        // Se uma varredura inteira não preencheu nada, o restante não tem banco no CA — para.
                        if (!algumPreenchido) break;
                    }
                    console.log('[admin-exec] Backfill receber (async) concluído:', _backfillReceber.progresso);
                } catch (e) {
                    console.error('[admin-exec] Backfill receber (async) erro:', e.message);
                } finally {
                    _backfillReceber.rodando = false;
                }
            })();
            return res.json({ ok: true, iniciado: true, aviso: 'Rodando em segundo plano; acompanhe em financeiro-contas-diag.' });
        }

        const limite = Math.min(50, Math.max(1, parseInt(req.query.limite, 10) || 40));
        // Contas com alguma parcela PAGA sem banco, cujo pedido já tem espelho no CA
        const parcelas = await prisma.parcela.findMany({
            where: { status: 'PAGO', contaFinanceiraCaId: null, contaReceber: { pedido: { idVendaContaAzul: { not: null }, especial: false } } },
            select: { contaReceberId: true },
            take: limite * 8
        });
        const contaIds = [...new Set(parcelas.map((p) => p.contaReceberId))].slice(0, limite);

        let reSincronizadas = 0, preenchidas = 0;
        const detalhes = [];
        for (const contaId of contaIds) {
            try {
                await receberSync.sincronizarConta(contaId, { semLog: true });
                reSincronizadas++;
                const restam = await prisma.parcela.count({ where: { contaReceberId: contaId, status: 'PAGO', contaFinanceiraCaId: null } });
                const cheias = await prisma.parcela.count({ where: { contaReceberId: contaId, status: 'PAGO', contaFinanceiraCaId: { not: null } } });
                if (cheias > 0) preenchidas++;
                detalhes.push({ contaId, restamSemConta: restam, comConta: cheias });
            } catch (err) {
                detalhes.push({ contaId, erro: err.message });
            }
        }
        res.json({ ok: true, contasAlvo: contaIds.length, reSincronizadas, comAlgumBanco: preenchidas, detalhes });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/backfill-ledger-receber?limite=40  (ou ?async=1)
// Re-sincroniza do CA as contas a RECEBER pagas cujas parcelas NÃO têm ledger individual
// (baixas antigas, feitas antes do ledger existir). O sync (soLedger) cria uma linha de
// PagamentoParcela por baixa do CA, com o banco de cada uma — assim a divisão por conta
// (ex.: PIX Asaas + dinheiro Caixinha) passa a existir no app e a conciliação/saldo a
// enxergam. NÃO mexe em status/valor da parcela. Cada conta bate no CA → capado/async.
router.post('/backfill-ledger-receber', async (req, res) => {
    try {
        const receberSync = require('../services/contasReceberSyncService');
        const caConfig = await prisma.contaAzulConfig.findFirst().catch(() => null);
        if (!caConfig) return res.status(400).json({ ok: false, error: 'Conta Azul não conectada (sem token).' });

        // Parcelas PAGAS, com pedido espelhado no CA, e SEM nenhum pagamento ativo no ledger.
        const whereParcela = {
            status: 'PAGO',
            contaReceber: { pedido: { idVendaContaAzul: { not: null }, especial: false } },
            pagamentos: { none: { estornado: false } }
        };

        if (req.query.async === '1' || req.query.async === 'true') {
            if (_backfillLedger.rodando) return res.json({ ok: true, jaRodando: true, progresso: _backfillLedger.progresso });
            _backfillLedger.rodando = true;
            _backfillLedger.progresso = { processadas: 0, comLedger: 0, erros: 0, iniciadoEm: new Date().toISOString() };
            (async () => {
                try {
                    // eslint-disable-next-line no-constant-condition
                    while (true) {
                        const parcelas = await prisma.parcela.findMany({ where: whereParcela, select: { contaReceberId: true }, take: 400 });
                        const ids = [...new Set(parcelas.map((p) => p.contaReceberId))];
                        if (ids.length === 0) break;
                        let algum = false;
                        for (const contaId of ids) {
                            try {
                                await receberSync.sincronizarConta(contaId, { semLog: true, origem: 'BACKFILL_LEDGER' });
                                const comLedger = await prisma.pagamentoParcela.count({ where: { parcela: { contaReceberId: contaId }, estornado: false } });
                                if (comLedger > 0) { algum = true; _backfillLedger.progresso.comLedger++; }
                                _backfillLedger.progresso.processadas++;
                            } catch (err) { _backfillLedger.progresso.erros++; }
                        }
                        if (!algum) break; // varredura inteira sem criar ledger → o resto não tem baixa no CA
                    }
                    console.log('[admin-exec] Backfill ledger (async) concluído:', _backfillLedger.progresso);
                } catch (e) {
                    console.error('[admin-exec] Backfill ledger (async) erro:', e.message);
                } finally {
                    _backfillLedger.rodando = false;
                }
            })();
            return res.json({ ok: true, iniciado: true, aviso: 'Rodando em segundo plano; reconsulte esta rota (GET financeiro-contas-diag) para acompanhar.' });
        }

        const limite = Math.min(50, Math.max(1, parseInt(req.query.limite, 10) || 40));
        const parcelas = await prisma.parcela.findMany({ where: whereParcela, select: { contaReceberId: true }, take: limite * 8 });
        const contaIds = [...new Set(parcelas.map((p) => p.contaReceberId))].slice(0, limite);

        let reSincronizadas = 0, comLedger = 0;
        const detalhes = [];
        for (const contaId of contaIds) {
            try {
                await receberSync.sincronizarConta(contaId, { semLog: true, origem: 'BACKFILL_LEDGER' });
                reSincronizadas++;
                const n = await prisma.pagamentoParcela.count({ where: { parcela: { contaReceberId: contaId }, estornado: false } });
                if (n > 0) comLedger++;
                detalhes.push({ contaId, linhasLedger: n });
            } catch (err) {
                detalhes.push({ contaId, erro: err.message });
            }
        }
        res.json({ ok: true, progresso: _backfillLedger.progresso, contasAlvo: contaIds.length, reSincronizadas, comLedger, detalhes });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/sync-ledger-pedido/:numero — re-sincroniza UM pedido do CA.
// Cria o ledger dividido por conta (soLedger) se a parcela estiver paga sem ledger —
// para consertar um caso pontual (ex.: R$ 10 do PIX Asaas do pedido 2033). Read/write
// de uma conta só. Devolve o ledger antes/depois para conferência.
router.post('/sync-ledger-pedido/:numero', async (req, res) => {
    try {
        const receberSync = require('../services/contasReceberSyncService');
        const numero = parseInt(req.params.numero, 10);
        if (!numero) return res.status(400).json({ error: 'Informe o número do pedido.' });
        const caConfig = await prisma.contaAzulConfig.findFirst().catch(() => null);
        if (!caConfig) return res.status(400).json({ ok: false, error: 'Conta Azul não conectada (sem token).' });

        const pedido = await prisma.pedido.findFirst({ where: { numero }, select: { id: true } });
        if (!pedido) return res.status(404).json({ ok: false, error: `Pedido ${numero} não encontrado.` });
        const conta = await prisma.contaReceber.findFirst({ where: { pedidoId: pedido.id }, select: { id: true } });
        if (!conta) return res.status(404).json({ ok: false, error: `Pedido ${numero} sem conta a receber.` });

        const antes = await prisma.pagamentoParcela.count({ where: { parcela: { contaReceberId: conta.id }, estornado: false } });
        let r = null;
        try { r = await receberSync.sincronizarConta(conta.id, { semLog: true, origem: 'FIX_LEDGER' }); }
        catch (syncErr) { r = { erro: syncErr.message }; }

        // ?fallbackLocal=1 — o CA não devolveu as baixas (venda antiga/sem referência):
        // espelha o ledger dos DADOS DA PRÓPRIA parcela (valorPago/conta/data já corretos).
        // Só age em parcela PAGA e sem nenhum pagamento ativo (idempotente).
        if (req.query.fallbackLocal === '1') {
            const pagas = await prisma.parcela.findMany({
                where: { contaReceberId: conta.id, status: 'PAGO', pagamentos: { none: { estornado: false } } },
                select: { id: true, valorPago: true, contaFinanceiraCaId: true, dataPagamento: true, formaPagamento: true, baixadoPorId: true }
            });
            for (const p of pagas) {
                if (!(Number(p.valorPago) > 0) || !p.baixadoPorId) continue;
                await prisma.pagamentoParcela.create({
                    data: {
                        parcelaId: p.id,
                        valorRecebido: p.valorPago,
                        contaFinanceiraCaId: p.contaFinanceiraCaId,
                        dataPagamento: p.dataPagamento || new Date(),
                        formaPagamento: p.formaPagamento || null,
                        observacao: 'Ledger criado a partir da própria parcela (CA sem baixas para espelhar) [fix admin]',
                        registradoPorId: p.baixadoPorId
                    }
                });
            }
        }

        const ledger = await prisma.pagamentoParcela.findMany({
            where: { parcela: { contaReceberId: conta.id }, estornado: false },
            select: { valorRecebido: true, formaPagamento: true, contaFinanceiraCaId: true, dataPagamento: true }
        });
        const nomes = await prisma.contaFinanceira.findMany({ select: { id: true, nomeBanco: true } });
        const nome = (id) => nomes.find((c) => c.id === id)?.nomeBanco || (id ? '(não cadastrada)' : '(sem conta)');
        res.json({
            ok: true, pedido: numero,
            ledgerAntes: antes, ledgerDepois: ledger.length, aplicadas: r?.aplicadas ?? null,
            ledger: ledger.map((l) => ({ valor: Number(l.valorRecebido), forma: l.formaPagamento, conta: nome(l.contaFinanceiraCaId) }))
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-pdf-extrato — SOMENTE LEITURA, autocontido.
// Gera em memória um PDF sintético no layout do extrato do Conta Azul e roda o
// parsePdfExtratoCA NESTE servidor — prova se a leitura de PDF funciona em produção
// (dependência instalada, Node compatível) sem precisar subir arquivo.
router.get('/diag-pdf-extrato', async (req, res) => {
    try {
        const { PDFDocument, StandardFonts } = require('pdf-lib');
        const conciliacaoService = require('../services/conciliacaoBancariaService');
        const pdf = await PDFDocument.create();
        const font = await pdf.embedFont(StandardFonts.Helvetica);
        const page = pdf.addPage([842, 595]);
        const draw = (x, y, t) => page.drawText(t, { x, y, size: 9, font });
        let y = 540;
        const linha = (data, desc, status, valor) => { draw(40, y, data); draw(120, y, desc); draw(480, y, status); draw(640, y, valor); y -= 22; };
        draw(40, y, '01/07/2026'); draw(120, y, 'Saldo do dia'); draw(700, y, 'R$ 31.878,76'); y -= 22;
        linha('01/07/2026', 'Recebimento de cobranca - Venda 1593 - 1/1', 'Conciliado', 'R$ 361,07');
        linha('01/07/2026', 'Pagamento de Boleto para Nome nao encontrado', 'Conciliado', '- R$ 416,94');
        const bytes = await pdf.save();
        const r = await conciliacaoService.parsePdfExtratoCA(Buffer.from(bytes));
        res.json({
            ok: true,
            lancamentos: r.lancamentos.length,
            avisos: r.avisos,
            amostra: r.lancamentos.map((l) => ({ data: l.data, tipo: l.tipo, valor: l.valor, descricao: l.descricao }))
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message, stack: (e.stack || '').split('\n').slice(0, 4) });
    }
});

// GET /api/admin-exec/diag-ledger-receber?contaId=UUID&de=2026-07-01&ate=2026-07-31
// SOMENTE LEITURA. Para a conciliação: quantas parcelas PAGAS no período têm (ou não)
// o ledger individual (PagamentoParcela) — sem ledger, o crédito do extrato não acha par.
router.get('/diag-ledger-receber', async (req, res) => {
    try {
        const contaId = String(req.query.contaId || '').trim() || null;
        const de = new Date(`${req.query.de || '2026-07-01'}T00:00:00-03:00`);
        const ate = new Date(`${req.query.ate || '2026-07-31'}T23:59:59-03:00`);

        const pagas = await prisma.parcela.findMany({
            where: {
                status: 'PAGO',
                dataPagamento: { gte: de, lte: ate },
                ...(contaId ? { contaFinanceiraCaId: contaId } : {})
            },
            select: {
                id: true, valorPago: true, dataPagamento: true, contaFinanceiraCaId: true,
                pagamentos: { where: { estornado: false }, select: { id: true } },
                contaReceber: { select: { pedido: { select: { numero: true, nfeNumero: true } } } }
            }
        });
        const semLedger = pagas.filter((p) => p.pagamentos.length === 0);
        const comLedger = pagas.length - semLedger.length;
        res.json({
            ok: true,
            filtro: { contaId, de: req.query.de || '2026-07-01', ate: req.query.ate || '2026-07-31' },
            parcelasPagasNoPeriodo: pagas.length,
            comLedger,
            semLedger: semLedger.length,
            amostraSemLedger: semLedger.slice(0, 15).map((p) => ({
                pedido: p.contaReceber?.pedido?.numero || null,
                nfe: p.contaReceber?.pedido?.nfeNumero || null,
                valorPago: Number(p.valorPago || 0),
                dataPagamento: p.dataPagamento
            }))
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-pdf-ultimo — SOMENTE LEITURA. Mostra as linhas de texto
// que o servidor extraiu do ÚLTIMO PDF de extrato cuja leitura falhou (0 lançamentos)
// — gravadas pelo parsePdfExtratoCA em app_configs.diag_pdf_extrato_ultimo.
router.get('/diag-pdf-ultimo', async (req, res) => {
    try {
        const cfg = await prisma.appConfig.findUnique({ where: { key: 'diag_pdf_extrato_ultimo' } });
        if (!cfg) return res.json({ ok: false, motivo: 'Nenhum diagnóstico gravado ainda (nenhuma importação de PDF falhou desde o deploy).' });
        res.json({ ok: true, ...cfg.value });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-baixas-sem-banco?de=2026-06-01&ate=2026-07-31 — SOMENTE LEITURA.
// Por que o backfill de banco não casou: agrupa as baixas sem conta do período pelo
// perfil da despesa (nota numérica? importada? tem vínculo com o CA?) + amostra.
router.get('/diag-baixas-sem-banco', async (req, res) => {
    try {
        const de = new Date(`${String(req.query.de || '2026-06-01')}T00:00:00-03:00`);
        const ate = new Date(`${String(req.query.ate || '2026-07-31')}T23:59:59-03:00`);
        const pags = await prisma.pagamentoParcelaPagar.findMany({
            where: { estornado: false, contaFinanceiraCaId: null, dataPagamento: { gte: de, lte: ate } },
            select: {
                id: true, valorPago: true, dataPagamento: true, origem: true,
                parcelaPagar: {
                    select: {
                        idParcelaCA: true,
                        contaPagar: { select: { numeroNota: true, origem: true, statusEnvioCA: true, descricao: true, fornecedor: { select: { razaoSocial: true } } } }
                    }
                }
            }
        });
        const REGEX_NOTA = /^\d{3,}([-/.]\d{1,4})?$/;
        const grupos = { notaNumerica: 0, notaTextoLivre: 0, semNota: 0, comVinculoCA: 0 };
        const amostra = [];
        for (const p of pags) {
            const cp = p.parcelaPagar?.contaPagar;
            const nota = String(cp?.numeroNota || '').trim();
            if (p.parcelaPagar?.idParcelaCA) grupos.comVinculoCA++;
            else if (!nota) grupos.semNota++;
            else if (REGEX_NOTA.test(nota)) grupos.notaNumerica++;
            else grupos.notaTextoLivre++;
            if (amostra.length < 20) {
                amostra.push({
                    fornecedor: cp?.fornecedor?.razaoSocial || null,
                    descricao: (cp?.descricao || '').slice(0, 60),
                    nota: nota || null,
                    origemDespesa: cp?.origem || null,
                    envioCA: cp?.statusEnvioCA || null,
                    valor: Number(p.valorPago),
                    pago: p.dataPagamento
                });
            }
        }
        res.json({ ok: true, total: pags.length, grupos, amostra });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-pagamentos-pagar?busca=kontisa — SOMENTE LEITURA.
// Lista as baixas (ledger) das despesas cujo fornecedor/descrição bate a busca.
router.get('/diag-pagamentos-pagar', async (req, res) => {
    try {
        const busca = String(req.query.busca || '').trim();
        if (busca.length < 3) return res.status(400).json({ error: 'busca com 3+ letras' });
        const contas = await prisma.contaPagar.findMany({
            where: {
                OR: [
                    { descricao: { contains: busca, mode: 'insensitive' } },
                    { fornecedor: { razaoSocial: { contains: busca, mode: 'insensitive' } } },
                    { fornecedor: { nomeFantasia: { contains: busca, mode: 'insensitive' } } }
                ]
            },
            include: {
                fornecedor: { select: { razaoSocial: true } },
                parcelas: { include: { pagamentos: true }, orderBy: { numeroParcela: 'asc' } }
            },
            orderBy: { criadoEm: 'desc' },
            take: 10
        });
        res.json({
            ok: true,
            contas: contas.map((c) => ({
                contaId: c.id, fornecedor: c.fornecedor?.razaoSocial, descricao: c.descricao,
                nota: c.numeroNota, status: c.status, envioCA: c.statusEnvioCA, valorTotal: Number(c.valorTotal),
                parcelas: c.parcelas.map((p) => ({
                    parcelaId: p.id, numero: p.numeroParcela, status: p.status, idParcelaCA: p.idParcelaCA,
                    pagamentos: p.pagamentos.map((pg) => ({
                        pagamentoId: pg.id, valorPago: Number(pg.valorPago), data: pg.dataPagamento,
                        origem: pg.origem, idBaixaCA: pg.idBaixaCA, estornado: pg.estornado,
                        contaFinanceiraCaId: pg.contaFinanceiraCaId
                    }))
                }))
            }))
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET/POST /api/admin-exec/ca-ofx-duplicados — OFX do CA importado por cima das
// linhas automáticas (ca-*) duplica os movimentos (FITIDs diferentes). GET analisa:
// casa cada linha do(s) OFX recente(s) com a linha derivada (mesmo sentido/valor
// ±0,01 em ±2 dias; crédito de boleto também casa LÍQUIDO = bruto − R$1,50).
// POST {aplicar:true} remove as linhas OFX PENDENTES que são duplicata (a linha
// derivada, já conciliada, fica). Linha OFX sem par (tarifa, crédito sem baixa)
// nunca é tocada. ?dias= janela das importações (padrão 7).
router.all('/ca-ofx-duplicados', async (req, res) => {
    try {
        const dias = Number(req.query.dias || req.body?.dias) || 7;
        const aplicar = req.method === 'POST' && req.body?.aplicar === true;
        const conta = await prisma.contaFinanceira.findFirst({
            where: { nomeBanco: { contains: 'conta azul', mode: 'insensitive' }, ativo: true }, select: { id: true }
        });
        if (!conta) return res.status(400).json({ ok: false, error: 'Conta do CA não encontrada' });

        const importacoes = await prisma.extratoImportacao.findMany({
            where: {
                contaFinanceiraCaId: conta.id,
                nomeArquivo: { not: 'Conta Azul (automático)' },
                criadoEm: { gte: new Date(Date.now() - dias * 86400000) }
            },
            select: { id: true, nomeArquivo: true, criadoEm: true, totalArquivo: true, novos: true }
        });
        if (!importacoes.length) return res.json({ ok: true, importacoes: [], mensagem: `Nenhuma importação manual na conta CA nos últimos ${dias} dias.` });

        const ofx = await prisma.extratoLancamento.findMany({
            where: { importacaoId: { in: importacoes.map(i => i.id) } },
            select: { id: true, fitId: true, data: true, valor: true, tipo: true, status: true, descricao: true }
        });
        const datasOfx = ofx.map(l => new Date(l.data).getTime());
        const derivadas = await prisma.extratoLancamento.findMany({
            where: {
                contaFinanceiraCaId: conta.id,
                fitId: { startsWith: 'ca-' },
                data: { gte: new Date(Math.min(...datasOfx) - 3 * 86400000), lte: new Date(Math.max(...datasOfx) + 3 * 86400000) }
            },
            select: { id: true, data: true, valor: true, tipo: true }
        });
        const pool = derivadas.map(d => ({ t: new Date(d.data).getTime(), valor: Number(d.valor), tipo: d.tipo, usada: false }));
        const casaCom = (l) => {
            const t = new Date(l.data).getTime();
            const v = Number(l.valor);
            let p = pool.find(x => !x.usada && x.tipo === l.tipo && Math.abs(x.valor - v) <= 0.01 && Math.abs(x.t - t) <= 2 * 86400000);
            if (p) { p.usada = true; return 'exata'; }
            if (l.tipo === 'CREDITO') {
                p = pool.find(x => !x.usada && x.tipo === 'CREDITO' && (x.valor - v) >= 1.49 && (x.valor - v) <= 1.51 && Math.abs(x.t - t) <= 2 * 86400000);
                if (p) { p.usada = true; return 'tarifaBoleto'; }
            }
            return null;
        };

        const dupExata = [], dupTarifa = [], semPar = [], conciliadasNaoTocadas = [];
        for (const l of ofx) {
            const tipoDup = casaCom(l);
            const item = { id: l.id, data: new Date(l.data).toISOString().slice(0, 10), valor: Number(l.valor), tipo: l.tipo, descricao: (l.descricao || '').slice(0, 60), status: l.status };
            if (!tipoDup) { semPar.push(item); continue; }
            if (l.status !== 'PENDENTE') { conciliadasNaoTocadas.push({ ...item, seria: tipoDup }); continue; }
            (tipoDup === 'exata' ? dupExata : dupTarifa).push(item);
        }

        let removidas = 0;
        if (aplicar) {
            const ids = [...dupExata, ...dupTarifa].map(l => l.id);
            if (ids.length) {
                const r = await prisma.extratoLancamento.deleteMany({ where: { id: { in: ids }, status: 'PENDENTE' } });
                removidas = r.count;
            }
        }

        const soma = (arr) => Math.round(arr.reduce((s, l) => s + l.valor, 0) * 100) / 100;
        res.json({
            ok: true, aplicado: aplicar, removidas,
            importacoes,
            resumo: {
                linhasOfx: ofx.length,
                duplicadasExatas: { n: dupExata.length, total: soma(dupExata) },
                duplicadasBoletoLiquido: { n: dupTarifa.length, total: soma(dupTarifa), tarifasEmbutidas: Math.round(dupTarifa.length * 1.5 * 100) / 100 },
                semPar: { n: semPar.length, total: soma(semPar) },
                jaConciliadasNaoTocadas: conciliadasNaoTocadas.length
            },
            duplicadasExatas: dupExata.slice(0, 60),
            duplicadasBoletoLiquido: dupTarifa.slice(0, 60),
            semPar: semPar.slice(0, 60),
            jaConciliadasNaoTocadas: conciliadasNaoTocadas.slice(0, 20)
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-ca-arquivo?parcela=UUID
// SOMENTE LEITURA: mostra o registro de ca_receber_importado da parcela — os campos
// que a 4ª fonte do extrato usa (status, temPedidoApp, parcelaLocalId, vencimento)
// e um resumo das baixas do JSON arquivado (valor, data, conta na baixa e no detalhe).
router.get('/diag-ca-arquivo', async (req, res) => {
    try {
        // Modo busca por VALOR: lista linhas de extrato e pagamentos do app que batem
        // com ?valor=NN.NN (±0,01) na conta ?conta= (padrão: conta do CA), p/ investigar
        // anti-duplicidade da 4ª fonte. Ex.: ?valor=606.36
        if (req.query.valor) {
            const alvo = Number(req.query.valor);
            const contaQ = String(req.query.conta || 'ed4798c2-f8e3-4e87-9ff3-8f264dcf6aa0');
            const linhas = await prisma.extratoLancamento.findMany({
                where: { contaFinanceiraCaId: contaQ, valor: { gte: alvo - 0.01, lte: alvo + 0.01 } },
                select: { fitId: true, data: true, valor: true, tipo: true, status: true, descricao: true },
                orderBy: { data: 'asc' }, take: 50
            });
            const pagos = await prisma.pagamentoParcela.findMany({
                where: { contaFinanceiraCaId: contaQ, valorRecebido: { gte: alvo - 0.01, lte: alvo + 0.01 } },
                select: { id: true, dataPagamento: true, valorRecebido: true, estornado: true, observacao: true },
                orderBy: { dataPagamento: 'asc' }, take: 50
            });
            return res.json({ ok: true, valor: alvo, conta: contaQ, linhasExtrato: linhas, pagamentosApp: pagos });
        }
        // Modo resumo por CONTA: ?desde=YYYY-MM-DD — para cada banco/caixa, quantas
        // baixas de receber caíram lá desde a data (nº, soma) + as sem banco informado.
        // Mostra onde o dinheiro está sendo registrado (ou se falta escolher a conta).
        if (req.query.desde) {
            const desde = new Date(`${String(req.query.desde)}T00:00:00-03:00`);
            const pagos = await prisma.pagamentoParcela.findMany({
                where: { estornado: false, dataPagamento: { gte: desde } },
                select: { contaFinanceiraCaId: true, valorRecebido: true, formaPagamento: true, dataPagamento: true }
            });
            const bancos = await prisma.contaFinanceira.findMany({ select: { id: true, nomeBanco: true } });
            const nome = (cid) => cid ? (bancos.find(b => b.id === cid)?.nomeBanco || `(conta ${cid.slice(0, 8)}…)`) : 'SEM BANCO INFORMADO';
            const porConta = {};
            for (const p of pagos) {
                const k = nome(p.contaFinanceiraCaId);
                porConta[k] = porConta[k] || { baixas: 0, total: 0, formas: {} };
                porConta[k].baixas++;
                porConta[k].total = Math.round((porConta[k].total + Number(p.valorRecebido || 0)) * 100) / 100;
                const f = p.formaPagamento || '?';
                porConta[k].formas[f] = (porConta[k].formas[f] || 0) + 1;
            }
            return res.json({ ok: true, desde: String(req.query.desde), totalBaixas: pagos.length, porConta });
        }
        const id = String(req.query.parcela || '').trim();
        if (!id) return res.status(400).json({ error: 'Informe ?parcela=UUID (idParcelaCA), ?valor=NN.NN ou ?desde=YYYY-MM-DD' });
        const arch = await prisma.caReceberImportado.findUnique({ where: { idParcelaCA: id } });
        if (!arch) return res.json({ ok: false, motivo: 'não está no arquivo' });
        const det = arch.dadosDetalhe || null;
        const contaDe = (cf) => cf ? (typeof cf === 'string' ? cf : cf.id || null) : null;
        res.json({
            ok: true,
            idParcelaCA: arch.idParcelaCA,
            status: arch.status,
            temPedidoApp: arch.temPedidoApp,
            parcelaLocalId: arch.parcelaLocalId,
            contaReceberId: arch.contaReceberId,
            dataVencimento: arch.dataVencimento,
            clienteNome: arch.clienteNome,
            descricao: arch.descricao,
            temDetalhe: !!det,
            contaNoDetalhe: contaDe(det?.conta_financeira ?? det?.id_conta_financeira),
            baixas: (det?.baixas || []).map(b => ({
                valorBruto: b?.valor_composicao?.valor_bruto,
                dataPagamento: b?.data_pagamento,
                metodo: b?.metodo_pagamento,
                contaNaBaixa: contaDe(b?.conta_financeira)
            }))
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-ca-pix-conciliacao?dias=8&limite=200
// SOMENTE LEITURA: lista os recebimentos (baixas) registrados no CA que caíram
// na conta do Conta Azul e cruza com o extrato derivado da Conciliação Bancária
// do app. Mostra quais estão lá e quais faltam (com o motivo). Janela = parcelas
// ALTERADAS no CA nos últimos `dias`.
router.get('/diag-ca-pix-conciliacao', async (req, res) => {
    try {
        const dias = Math.max(1, Number(req.query.dias) || 8);
        const limite = Math.min(Number(req.query.limite) || 200, 500);
        const round2 = (v) => Math.round(Number(v) * 100) / 100;
        const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
        const somaDias = (s, n) => { const d = new Date(`${s}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
        const fimJanela = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.ate || '')) ? String(req.query.ate) : hoje;
        const ini = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.de || '')) ? String(req.query.de) : somaDias(fimJanela, -dias);

        // Conta alvo: a do Conta Azul (mesma regra do caExtratoService)
        let contaAlvo = String(req.query.conta || '');
        if (!contaAlvo) {
            const c = await prisma.contaFinanceira.findFirst({
                where: { nomeBanco: { contains: 'conta azul', mode: 'insensitive' }, ativo: true }, select: { id: true }
            });
            contaAlvo = c?.id || '';
        }
        if (!contaAlvo) return res.status(400).json({ ok: false, error: 'Conta do Conta Azul não encontrada.' });

        // 1) Parcelas de receber ALTERADAS na janela (paginado)
        const itens = [];
        for (let pagina = 1; pagina <= 5; pagina++) {
            const url = `https://api-v2.contaazul.com/v1/financeiro/eventos-financeiros/contas-a-receber/buscar` +
                `?pagina=${pagina}&tamanho_pagina=100&data_vencimento_de=${somaDias(hoje, -730)}&data_vencimento_ate=${somaDias(hoje, 365)}` +
                `&data_alteracao_de=${encodeURIComponent(ini + 'T00:00:00')}&data_alteracao_ate=${encodeURIComponent(fimJanela + 'T23:59:59')}`;
            const resp = await contaAzulService._axiosGet(url, 'DIAG_PIX_CONC');
            const pag = resp.data?.itens || [];
            itens.push(...pag);
            if (itens.length >= Number(resp.data?.itens_totais || 0) || pag.length === 0) break;
            await new Promise(r => setTimeout(r, 300));
        }
        const PAGAS = ['RECEBIDO', 'RECEBIDO_PARCIAL', 'QUITADO', 'QUITADO_PARCIAL', 'ACQUITTED', 'PAID'];
        const recebidas = itens.filter(i => PAGAS.includes(String(i.status_traduzido || i.status || '').toUpperCase())).slice(0, limite);

        // 2) Detalhe de cada parcela → baixas na conta alvo
        const baixasAlvo = [];
        let detalhesFalha = 0;
        for (const item of recebidas) {
            try {
                const det = await contaAzulService.buscarParcelaDetalhe(item.id);
                for (const b of (det?.baixas || [])) {
                    const cfRaw = b?.conta_financeira ?? det?.conta_financeira;
                    const cfId = cfRaw ? (typeof cfRaw === 'string' ? cfRaw : cfRaw.id || null) : null;
                    if (cfId !== contaAlvo) continue;
                    const valor = round2(b?.valor_composicao?.valor_bruto || 0);
                    if (valor <= 0) continue;
                    baixasAlvo.push({
                        idParcelaCA: item.id,
                        cliente: item.cliente?.nome || null,
                        descricao: item.descricao || null,
                        metodo: b?.metodo_pagamento || null,
                        data: String(b?.data_pagamento || '').slice(0, 10),
                        valor
                    });
                }
                await new Promise(r => setTimeout(r, 250));
            } catch (e) { detalhesFalha++; if (e.response?.status === 429) await new Promise(r => setTimeout(r, 5000)); }
        }

        // 3) Extrato da conciliação na conta alvo (janela + margem) → pool de CRÉDITOS
        const margIni = new Date(new Date(`${ini}T00:00:00-03:00`).getTime() - 5 * 86400000);
        const extrato = await prisma.extratoLancamento.findMany({
            where: { contaFinanceiraCaId: contaAlvo, tipo: 'CREDITO', data: { gte: margIni } },
            select: { id: true, fitId: true, data: true, valor: true, descricao: true, status: true }
        });
        const pool = extrato.map(l => ({ t: new Date(l.data).getTime(), valor: round2(l.valor), fitId: l.fitId, usada: false }));
        const casa = (b) => {
            const t = new Date(`${b.data}T12:00:00-03:00`).getTime();
            const p = pool.find(x => !x.usada && Math.abs(x.valor - b.valor) <= 0.01 && Math.abs(x.t - t) <= 2 * 86400000);
            if (p) { p.usada = true; return p.fitId; }
            return null;
        };

        // 4) Cruzar e explicar as que faltam
        const ok = [], faltando = [];
        for (const b of baixasAlvo) {
            const fitId = casa(b);
            if (fitId) { ok.push({ ...b, fitId }); continue; }
            let motivo = 'desconhecido';
            const arch = await prisma.caReceberImportado.findUnique({ where: { idParcelaCA: b.idParcelaCA } }).catch(() => null);
            if (!arch) motivo = 'parcela não está no arquivo ca_receber_importado (importador não viu essa parcela)';
            else if (arch.temPedidoApp) motivo = 'parcela de pedido do app — sync de baixas não espelhou (conta já fechada no app? conferir)';
            else if (arch.parcelaLocalId) {
                const pgs = await prisma.pagamentoParcela.count({ where: { parcelaId: arch.parcelaLocalId, estornado: false } });
                motivo = pgs === 0
                    ? 'parcela local existe mas SEM baixa no app (baixa feita só no CA — nada importa baixas de conta IMPORTADO_CA)'
                    : 'parcela local tem baixa mas em outra conta/valor (conferir contaFinanceiraCaId do pagamento)';
            } else {
                const baixasArq = arch.dadosDetalhe?.baixas;
                const temBaixasArq = Array.isArray(baixasArq) && baixasArq.length > 0;
                motivo = temBaixasArq
                    ? 'arquivada COM baixas no JSON — 4ª fonte do extrato deveria cobrir (investigar filtro/dedup)'
                    : 'arquivada SEM detalhe de baixas (dadosDetalhe incompleto) — aguarda re-busca';
                faltando.push({ ...b, motivo, temDetalheArq: !!arch.dadosDetalhe, temBaixasArq });
                continue;
            }
            faltando.push({ ...b, motivo });
        }

        const porMotivo = {};
        for (const f of faltando) porMotivo[f.motivo] = (porMotivo[f.motivo] || 0) + 1;
        res.json({
            ok: true, contaAlvo, janelaAlteracao: { de: ini, ate: fimJanela },
            parcelasAlteradas: itens.length, recebidasVerificadas: recebidas.length, detalhesFalha,
            baixasNaContaCA: baixasAlvo.length, naConciliacao: ok.length,
            faltandoTotal: faltando.length, porMotivo, faltando
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.response?.data || e.message });
    }
});

// GET /api/admin-exec/diag-ca-get?path=/v1/...
// SOMENTE LEITURA: repassa um GET cru à API v2 do Conta Azul (com o token OAuth
// de produção). Para sondar endpoints não documentados (ex.: extrato de conta
// financeira). Restrito a paths /v1/ — nunca faz escrita.
router.get('/diag-ca-get', async (req, res) => {
    try {
        const p = String(req.query.path || '').trim();
        if (!p.startsWith('/v1/')) return res.status(400).json({ error: 'Informe ?path=/v1/...' });
        try {
            const resp = await contaAzulService._axiosGet(`https://api-v2.contaazul.com${p}`, 'DIAG_CA_GET');
            res.json({ ok: true, path: p, status: resp.status, data: resp.data });
        } catch (e) {
            res.json({ ok: false, path: p, status: e.response?.status || null, data: e.response?.data || e.message });
        }
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-parcela-ca-baixas?parcela=UUID
// SOMENTE LEITURA: detalhe cru de UMA parcela no CA + as baixas que já existem nela.
// Para investigar erros tipo "soma das baixas excede o valor nominal da parcela".
router.get('/diag-parcela-ca-baixas', async (req, res) => {
    try {
        const parcelaId = String(req.query.parcela || '').trim();
        if (!parcelaId) return res.status(400).json({ error: 'Informe ?parcela=UUID' });

        let detalhe = null, baixas = null;
        try { detalhe = await contaAzulService.buscarParcelaDetalhe(parcelaId); }
        catch (e) { detalhe = { erro: e.response?.data || e.message }; }
        try {
            const resp = await contaAzulService._axiosGet(
                `https://api-v2.contaazul.com/v1/financeiro/eventos-financeiros/parcelas/${parcelaId}/baixa`,
                'PARCELA_BAIXAS_DIAG'
            );
            baixas = Array.isArray(resp.data) ? resp.data : (resp.data?.itens || resp.data);
        } catch (e) { baixas = { erro: e.response?.data || e.message }; }

        res.json({ ok: true, parcelaId, detalhe, baixas });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-baixas-pendentes-pagar[?parcelaCa=UUID]
// SOMENTE LEITURA: baixas "já paguei" aguardando envio ao CA (statusEnvioCA=ENVIAR),
// com fornecedor/descrição — para identificar qual conta está falhando no worker.
router.get('/diag-baixas-pendentes-pagar', async (req, res) => {
    try {
        const parcelaCa = String(req.query.parcelaCa || '').trim();
        const where = parcelaCa
            ? { parcelaPagar: { idParcelaCA: parcelaCa } }
            : { statusEnvioCA: 'ENVIAR', estornado: false };
        const pendentes = await prisma.pagamentoParcelaPagar.findMany({
            where,
            take: 30,
            orderBy: { dataPagamento: 'desc' },
            include: {
                parcelaPagar: {
                    include: {
                        contaPagar: {
                            select: {
                                id: true, descricao: true, numeroNota: true, status: true,
                                valorTotal: true, origem: true,
                                fornecedor: { select: { razaoSocial: true, nomeFantasia: true } }
                            }
                        }
                    }
                }
            }
        });
        res.json({
            ok: true,
            total: pendentes.length,
            baixas: pendentes.map((pg) => ({
                pagamentoId: pg.id,
                statusEnvioCA: pg.statusEnvioCA,
                erroEnvioCA: pg.erroEnvioCA,
                valorPago: Number(pg.valorPago),
                dataPagamento: pg.dataPagamento,
                formaPagamento: pg.formaPagamento,
                fornecedor: pg.parcelaPagar?.contaPagar?.fornecedor?.razaoSocial
                    || pg.parcelaPagar?.contaPagar?.fornecedor?.nomeFantasia || null,
                descricao: pg.parcelaPagar?.contaPagar?.descricao,
                numeroNota: pg.parcelaPagar?.contaPagar?.numeroNota,
                numeroParcela: pg.parcelaPagar?.numeroParcela,
                vencimento: pg.parcelaPagar?.dataVencimento,
                idParcelaCA: pg.parcelaPagar?.idParcelaCA,
                contaPagarId: pg.parcelaPagar?.contaPagar?.id
            }))
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/estornar-baixa-pagar/:pagamentoId?cancelarConta=1
// Mesmo fluxo do estorno da tela: baixa vinda do CA → exclui a baixa LÁ primeiro
// (404 = já não existe), depois estorna no ledger local e recalcula parcela/conta.
// Com cancelarConta=1, cancela a despesa em seguida (se não sobrar pagamento ativo).
router.post('/estornar-baixa-pagar/:pagamentoId', async (req, res) => {
    try {
        const contaAzulService = require('../services/contaAzulService');
        const caSync = require('../services/contasPagarCaSyncService');
        const pagamento = await prisma.pagamentoParcelaPagar.findUnique({
            where: { id: req.params.pagamentoId },
            include: { parcelaPagar: true }
        });
        if (!pagamento) return res.status(404).json({ error: 'Pagamento não encontrado.' });
        if (pagamento.estornado) return res.status(400).json({ error: 'Já estornado.' });

        let caExclusao = 'nao-precisou';
        if (pagamento.origem === 'CA') {
            if (!pagamento.idBaixaCA) return res.status(400).json({ error: 'Baixa do CA sem idBaixaCA.' });
            try {
                await contaAzulService.excluirBaixaFinanceira(pagamento.idBaixaCA);
                caExclusao = 'excluida';
            } catch (e) {
                if (e?.response?.status !== 404) {
                    return res.status(400).json({ ok: false, error: 'CA recusou excluir a baixa', status: e?.response?.status, detalhe: e?.response?.data || e.message });
                }
                caExclusao = 'ja-nao-existia';
            }
        }

        let resultado;
        await prisma.$transaction(async (tx) => {
            await tx.pagamentoParcelaPagar.update({
                where: { id: pagamento.id },
                data: { estornado: true, estornadoEm: new Date() }
            });
            resultado = await caSync.recalcularParcelaEConta(tx, pagamento.parcelaPagarId);
        }, { timeout: 20000, maxWait: 10000 });

        // Conciliação bancária presa nesta baixa volta para pendente (estorno já efetivado)
        try {
            await require('../services/conciliacaoBancariaService').desconciliarPorBaixa({ pagamentoParcelaPagarId: pagamento.id });
        } catch (e) {
            console.error('Falha ao desconciliar extrato após estorno (estorno já efetivado):', e);
        }

        let cancelamento = null;
        if (String(req.query.cancelarConta || '') === '1') {
            const contaId = pagamento.parcelaPagar.contaPagarId;
            const ativos = await prisma.pagamentoParcelaPagar.count({
                where: { estornado: false, parcelaPagar: { contaPagarId: contaId } }
            });
            if (ativos > 0) {
                cancelamento = { ok: false, motivo: `${ativos} pagamento(s) ativo(s) — não cancelada` };
            } else {
                await prisma.$transaction(async (tx) => {
                    await tx.parcelaPagar.updateMany({ where: { contaPagarId: contaId, status: { not: 'PAGO' } }, data: { status: 'CANCELADO' } });
                    await tx.contaPagar.update({ where: { id: contaId }, data: { status: 'CANCELADO' } });
                }, { timeout: 20000, maxWait: 10000 });
                cancelamento = { ok: true };
            }
        }
        res.json({ ok: true, caExclusao, novoStatusParcela: resultado?.statusParcela, novoStatusConta: resultado?.statusConta, cancelamento });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/backfill-banco-importadas — progresso do job SEM iniciar nada
router.get('/backfill-banco-importadas', (req, res) => {
    try {
        const caSync = require('../services/contasPagarCaSyncService');
        res.json({ ok: true, ...caSync.statusBancoImportadas() });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/backfill-banco-importadas?de=2026-06-01&ate=2026-07-31
// Preenche o BANCO das baixas sem conta de despesas importadas do CA: casa por
// (descrição normalizada + dia do pagamento + total pago) numa varredura única do CA
// — as importadas vieram do CSV do próprio CA, então a descrição é idêntica lá — e
// copia a conta financeira da baixa quando o banco é inequívoco (parcela com
// idParcelaCA usa o detalhe direto). Async em segundo plano; GET devolve o progresso.
router.post('/backfill-banco-importadas', async (req, res) => {
    try {
        const caSync = require('../services/contasPagarCaSyncService');
        const de = String(req.query.de || '2026-06-01');
        const ate = String(req.query.ate || '2026-07-31');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
            return res.status(400).json({ error: 'Datas em YYYY-MM-DD.' });
        }
        const r = await caSync.backfillBancoImportadas({ de, ate });
        res.json(r);
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/compras-estoque-check
// SOMENTE LEITURA. Para CADA nota CONFERIDA: quantos itens tinha, quantos estavam
// vinculados a produto/insumo (de-para memorizado) e quantas entradas de estoque
// (compras_itens ativas) foram registradas — mostra quem alimentou o estoque e quem não.
router.get('/compras-estoque-check', async (req, res) => {
    try {
        const notas = await prisma.notaEntrada.findMany({
            where: { status: 'CONFERIDA' },
            orderBy: { atualizadoEm: 'desc' },
            select: {
                id: true, tipo: true, numero: true, fornecedorNome: true, fornecedorCnpj: true,
                emissao: true, valorTotal: true, atualizadoEm: true,
                itens: { select: { codigoFornecedor: true, descricao: true } }
            }
        });

        // Compras ativas por nota
        const compras = await prisma.compraItem.groupBy({
            by: ['notaEntradaId'],
            where: { estornado: false },
            _count: { id: true }
        });
        const comprasPorNota = new Map(compras.map((c) => [c.notaEntradaId, c._count.id]));

        // Vínculos memorizados (produto OU insumo) por fornecedor+código
        const cnpjs = [...new Set(notas.map((n) => n.fornecedorCnpj).filter(Boolean))];
        const vinculos = await prisma.fornecedorProdutoVinculo.findMany({
            where: {
                fornecedorCnpj: { in: cnpjs },
                OR: [{ produtoId: { not: null } }, { itemPcpId: { not: null } }]
            },
            select: { fornecedorCnpj: true, codigoFornecedor: true }
        });
        const temVinculo = new Set(vinculos.map((v) => `${v.fornecedorCnpj}|${v.codigoFornecedor}`));

        const linhas = notas.map((n) => {
            const itens = n.itens.length;
            const itensVinculados = n.tipo === 'NFSE' ? 0 : n.itens
                .filter((i) => temVinculo.has(`${n.fornecedorCnpj}|${i.codigoFornecedor}`)).length;
            const entradas = comprasPorNota.get(n.id) || 0;
            let situacao;
            if (n.tipo === 'NFSE') situacao = 'SERVICO_SEM_ESTOQUE';       // serviço nunca movimenta
            else if (entradas > 0 && entradas >= itensVinculados) situacao = 'ALIMENTOU_ESTOQUE';
            else if (entradas > 0) situacao = 'PARCIAL';
            else if (itensVinculados > 0) situacao = 'SEM_ENTRADA_COM_VINCULO'; // conferida antes da Fase 6?
            else situacao = 'SEM_ENTRADA_SEM_VINCULO';
            return {
                numero: n.numero, tipo: n.tipo, fornecedor: n.fornecedorNome,
                emissao: n.emissao, valorTotal: n.valorTotal, conferidaEm: n.atualizadoEm,
                itens, itensVinculados, entradasEstoque: entradas, situacao
            };
        });

        const resumo = {};
        for (const l of linhas) resumo[l.situacao] = (resumo[l.situacao] || 0) + 1;

        res.json({ totalConferidas: linhas.length, resumo, notas: linhas });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/itens-nota-sem-estoque?de=YYYY-MM-DD&ate=YYYY-MM-DD&limite=200
// SOMENTE LEITURA (Fase 0 do trabalho de item sem vínculo). Mede o estrago de itens de
// notas JÁ CONFERIDAS que nunca somaram estoque nem custo porque não tinham vínculo com
// Produto/ItemPcp (o filtro em notaEstoqueService descarta silenciosamente).
// Classificação de cada item:
//   OK            → existe NotaEntradaEstoqueMov ativo apontando para o próprio item;
//   ORFAO         → a NOTA inteira não tem nenhum mov ativo nem CompraItem ativo (nunca somou nada);
//   INDETERMINADO → a nota tem CompraItem ativo (formato legado, que não referencia o item),
//                   mas este item não tem mov — precisa conferência manual.
// Performance: 4 consultas em lote (notas → itens em blocos de 300 notas → movs em blocos →
// groupBy de CompraItem). Nenhum N+1, nenhuma escrita, nenhuma transação.
router.get('/itens-nota-sem-estoque', async (req, res) => {
    try {
        const RE_DATA = /^\d{4}-\d{2}-\d{2}$/;
        const de = req.query.de ? String(req.query.de) : null;
        const ate = req.query.ate ? String(req.query.ate) : null;
        if ((de && !RE_DATA.test(de)) || (ate && !RE_DATA.test(ate))) {
            return res.status(400).json({ ok: false, error: 'Datas em YYYY-MM-DD.' });
        }
        const limite = Math.min(Math.max(parseInt(req.query.limite, 10) || 200, 1), 2000);

        const whereNota = {
            status: { in: ['CONFERIDA', 'ENTRADA_REGISTRADA'] },
            tipo: { not: 'NFSE' }
        };
        if (de || ate) {
            whereNota.emissao = {};
            if (de) whereNota.emissao.gte = new Date(`${de}T00:00:00`);
            if (ate) whereNota.emissao.lte = new Date(`${ate}T23:59:59.999`);
        }

        // 1) Notas (sem os itens, para não trazer tudo de uma vez)
        const notas = await prisma.notaEntrada.findMany({
            where: whereNota,
            orderBy: { emissao: 'desc' },
            select: {
                id: true, numero: true, emissao: true, dataEntrada: true, status: true,
                fornecedorNome: true, fornecedorCnpj: true
            }
        });
        const notaPorId = new Map(notas.map((n) => [n.id, n]));
        const ids = notas.map((n) => n.id);

        const emBlocos = (arr, tam) => {
            const out = [];
            for (let i = 0; i < arr.length; i += tam) out.push(arr.slice(i, i + tam));
            return out;
        };
        const blocos = emBlocos(ids, 300);

        // 2) Itens dessas notas (em blocos)
        const itens = [];
        for (const bloco of blocos) {
            const parte = await prisma.notaEntradaItem.findMany({
                where: { notaEntradaId: { in: bloco } },
                select: {
                    id: true, notaEntradaId: true, codigoFornecedor: true, descricao: true,
                    ncm: true, cfop: true, unidade: true, quantidade: true, valorTotal: true,
                    categoria: true
                }
            });
            itens.push(...parte);
        }

        // 3) Movimentos de estoque ATIVOS dessas notas (ledger novo — referencia o item)
        const itensComMov = new Set();
        const notasComMov = new Set();
        for (const bloco of blocos) {
            const movs = await prisma.notaEntradaEstoqueMov.findMany({
                where: { estornado: false, notaEntradaId: { in: bloco } },
                select: { notaEntradaId: true, notaEntradaItemId: true }
            });
            for (const m of movs) {
                notasComMov.add(m.notaEntradaId);
                if (m.notaEntradaItemId) itensComMov.add(m.notaEntradaItemId);
            }
        }

        // 4) CompraItem ativo por nota (formato legado — não referencia o item)
        const compras = await prisma.compraItem.groupBy({
            by: ['notaEntradaId'],
            where: { estornado: false, notaEntradaId: { in: ids } },
            _count: { id: true }
        });
        const notasComCompra = new Set(compras.map((c) => c.notaEntradaId).filter(Boolean));

        const num = (v) => (v == null ? 0 : Number(v));

        const totais = {
            notasAnalisadas: notas.length,
            itensAnalisados: itens.length,
            ok: 0, orfao: 0, indeterminado: 0,
            valorOrfao: 0, valorIndeterminado: 0,
            // Recorte dentro de INDETERMINADO: o 1º caso é orfandade PROVADA (a nota já usa o
            // ledger novo, que grava o id do item — se este item não está lá, ele foi descartado);
            // o 2º é nota antiga, só com CompraItem legado, que realmente exige olhar manual.
            indeterminadoNotaComLedger: 0, valorIndeterminadoNotaComLedger: 0,
            indeterminadoSoCompraLegado: 0, valorIndeterminadoSoCompraLegado: 0
        };
        const porFornecedor = new Map();
        const porNcm = new Map();
        const porCfop = new Map();
        const porCodigo = new Map();
        const detalhe = [];

        for (const it of itens) {
            const nota = notaPorId.get(it.notaEntradaId);
            if (!nota) continue;
            const valor = num(it.valorTotal);
            let classe;
            if (itensComMov.has(it.id)) classe = 'OK';
            else if (!notasComMov.has(it.notaEntradaId) && !notasComCompra.has(it.notaEntradaId)) classe = 'ORFAO';
            else classe = 'INDETERMINADO';

            if (classe === 'OK') { totais.ok++; continue; }
            if (classe === 'INDETERMINADO') {
                totais.indeterminado++;
                totais.valorIndeterminado += valor;
                if (notasComMov.has(it.notaEntradaId)) {
                    totais.indeterminadoNotaComLedger++;
                    totais.valorIndeterminadoNotaComLedger += valor;
                } else {
                    totais.indeterminadoSoCompraLegado++;
                    totais.valorIndeterminadoSoCompraLegado += valor;
                }
                continue;
            }

            totais.orfao++;
            totais.valorOrfao += valor;

            const chaveF = `${nota.fornecedorCnpj || ''}|${nota.fornecedorNome || ''}`;
            const f = porFornecedor.get(chaveF)
                || { fornecedorNome: nota.fornecedorNome, fornecedorCnpj: nota.fornecedorCnpj, itens: 0, valor: 0 };
            f.itens++; f.valor += valor; porFornecedor.set(chaveF, f);

            const kNcm = it.ncm || '(sem NCM)';
            const n1 = porNcm.get(kNcm) || { ncm: kNcm, itens: 0, valor: 0 };
            n1.itens++; n1.valor += valor; porNcm.set(kNcm, n1);

            const kCfop = it.cfop || '(sem CFOP)';
            const c1 = porCfop.get(kCfop) || { cfop: kCfop, itens: 0, valor: 0 };
            c1.itens++; c1.valor += valor; porCfop.set(kCfop, c1);

            const kCod = `${nota.fornecedorCnpj || ''}|${it.codigoFornecedor}|${it.descricao}`;
            const p1 = porCodigo.get(kCod) || {
                fornecedorCnpj: nota.fornecedorCnpj, fornecedorNome: nota.fornecedorNome,
                codigoFornecedor: it.codigoFornecedor, descricao: it.descricao,
                unidade: it.unidade, ocorrencias: 0, valor: 0
            };
            p1.ocorrencias++; p1.valor += valor; porCodigo.set(kCod, p1);

            if (detalhe.length < limite) {
                detalhe.push({
                    itemId: it.id,
                    notaId: nota.id, notaNumero: nota.numero, notaStatus: nota.status,
                    emissao: nota.emissao, dataEntrada: nota.dataEntrada,
                    fornecedorNome: nota.fornecedorNome, fornecedorCnpj: nota.fornecedorCnpj,
                    codigoFornecedor: it.codigoFornecedor, descricao: it.descricao,
                    ncm: it.ncm, cfop: it.cfop, unidade: it.unidade,
                    quantidade: num(it.quantidade), valorTotal: valor,
                    categoria: it.categoria
                });
            }
        }

        const arred = (v) => Math.round(v * 100) / 100;
        const ordenar = (mapa, campo) => [...mapa.values()]
            .sort((a, b) => (b[campo] - a[campo]) || (b.valor - a.valor))
            .map((x) => ({ ...x, valor: arred(x.valor) }));

        res.json({
            ok: true,
            filtro: { de, ate, limite, statusConsiderados: ['CONFERIDA', 'ENTRADA_REGISTRADA'] },
            legenda: {
                OK: 'item tem movimento de estoque ativo pelo próprio id',
                ORFAO: 'a nota inteira nunca somou estoque nem custo — item perdido de verdade',
                INDETERMINADO: 'a nota somou alguma coisa, mas não dá para provar que foi ESTE item — ver o recorte abaixo',
                indeterminadoNotaComLedger: 'a nota já usa o ledger novo (que grava o id do item) e este item não está lá — na prática é órfão, contado à parte para não inflar o número duro',
                indeterminadoSoCompraLegado: 'nota antiga, só com CompraItem legado (não referencia o item) — exige conferência manual'
            },
            totais: {
                ...totais,
                valorOrfao: arred(totais.valorOrfao),
                valorIndeterminado: arred(totais.valorIndeterminado),
                valorIndeterminadoNotaComLedger: arred(totais.valorIndeterminadoNotaComLedger),
                valorIndeterminadoSoCompraLegado: arred(totais.valorIndeterminadoSoCompraLegado)
            },
            rankingFornecedores: ordenar(porFornecedor, 'itens').slice(0, 50),
            rankingNcm: ordenar(porNcm, 'itens').slice(0, 50),
            rankingCfop: ordenar(porCfop, 'itens').slice(0, 50),
            topItensOrfaos: ordenar(porCodigo, 'ocorrencias').slice(0, 50),
            itensOrfaos: { limite, exibidos: detalhe.length, total: totais.orfao, lista: detalhe }
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// ── Fase 6: entrada RETROATIVA de compras (notas conferidas antes da fase) ──
// Monta, por nota CONFERIDA sem compras ativas, as entradas a partir do vínculo
// memorizado (fornecedor+cProd → produto/insumo + fator). Idempotente.
async function _montarEntradasRetroativas() {
    const notas = await prisma.notaEntrada.findMany({
        where: { status: 'CONFERIDA', tipo: { not: 'NFSE' } },
        select: {
            id: true, tipo: true, numero: true, fornecedorNome: true, fornecedorCnpj: true,
            fornecedorId: true, emissao: true, contaPagarId: true,
            itens: true,
            compras: { where: { estornado: false }, select: { id: true } }
        }
    });
    const pendentes = notas.filter((n) => n.compras.length === 0 && n.fornecedorCnpj);

    const resultado = [];
    for (const nota of pendentes) {
        const vinculos = await prisma.fornecedorProdutoVinculo.findMany({
            where: {
                fornecedorCnpj: nota.fornecedorCnpj,
                OR: [{ produtoId: { not: null } }, { itemPcpId: { not: null } }]
            },
            select: { codigoFornecedor: true, produtoId: true, itemPcpId: true, fatorConversao: true }
        });
        const porCodigo = new Map(vinculos.map((v) => [v.codigoFornecedor, v]));
        const entradas = [];
        for (const itemNota of nota.itens) {
            const v = porCodigo.get(itemNota.codigoFornecedor);
            if (!v) continue;
            entradas.push({
                itemNota,
                produtoId: v.produtoId || null,
                itemPcpId: v.produtoId ? null : v.itemPcpId,
                fator: Number(v.fatorConversao) > 0 ? Number(v.fatorConversao) : 1
            });
        }
        if (entradas.length > 0) resultado.push({ nota, entradas });
    }
    return resultado;
}

// GET /api/admin-exec/compras-retroativas-simulacao — SOMENTE LEITURA: o que seria lançado
router.get('/compras-retroativas-simulacao', async (req, res) => {
    try {
        const estoqueService = require('../services/estoqueService');
        const planos = await _montarEntradasRetroativas();
        const linhas = [];
        for (const { nota, entradas } of planos) {
            for (const e of entradas) {
                let alvo = null;
                let controla = null;
                if (e.produtoId) {
                    const p = await prisma.produto.findUnique({
                        where: { id: e.produtoId },
                        select: { nome: true, unidade: true, categoria: true, controlaEstoque: true }
                    });
                    alvo = p ? `PRODUTO: ${p.nome}` : 'PRODUTO (não encontrado)';
                    controla = p ? await estoqueService.produtoControlaEstoque(p) : false;
                } else if (e.itemPcpId) {
                    const i = await prisma.itemPcp.findUnique({ where: { id: e.itemPcpId }, select: { nome: true } });
                    alvo = i ? `INSUMO: ${i.nome}` : 'INSUMO (não encontrado)';
                    controla = true;
                }
                const qtd = Number(e.itemNota.quantidade) * e.fator;
                linhas.push({
                    nota: nota.numero,
                    fornecedor: nota.fornecedorNome,
                    item: e.itemNota.descricao,
                    alvo,
                    quantidadeConvertida: Math.round(qtd * 1000) / 1000,
                    valor: Number(e.itemNota.valorTotal),
                    custoUnitario: qtd > 0 ? Math.round((Number(e.itemNota.valorTotal) / qtd) * 10000) / 10000 : null,
                    movimentaEstoque: controla,
                    efeito: controla ? 'entrada de estoque + custo + histórico' : 'só custo + histórico (não controla estoque)'
                });
            }
        }
        res.json({ notasPendentes: planos.length, itens: linhas.length, linhas });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/compras-retroativas — EXECUTA as entradas retroativas (idempotente)
router.post('/compras-retroativas', async (req, res) => {
    try {
        const compraEstoqueService = require('../services/compraEstoqueService');
        const planos = await _montarEntradasRetroativas();
        let totalRegistradas = 0;
        const avisos = [];
        const porNota = [];
        for (const { nota, entradas } of planos) {
            const r = await compraEstoqueService.registrarEntradasCompra(nota, nota.contaPagarId, entradas, null);
            totalRegistradas += r.registradas;
            avisos.push(...r.avisos.map((a) => `Nota ${nota.numero}: ${a}`));
            porNota.push({ nota: nota.numero, fornecedor: nota.fornecedorNome, registradas: r.registradas });
        }
        res.json({ ok: true, notasProcessadas: planos.length, totalRegistradas, porNota, avisos });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/nota-estoque-aplicar/:notaId
// Aplica estoque RETROATIVAMENTE numa nota já tratada (CONFERIDA ou ENTRADA_REGISTRADA)
// que ainda não passou pelo ledger novo (NotaEntradaEstoqueMov). Resolve cada item
// pela memória FornecedorProdutoVinculo (cnpj+cProd, fallback EAN). comCusto conforme
// o caminho: CONFERIDA (compra) = com custo; ENTRADA_REGISTRADA (bonificação) = sem.
// UMA nota por chamada — o dono revisa nota a nota, sem aplicação em massa.
router.post('/nota-estoque-aplicar/:notaId', async (req, res) => {
    try {
        const notaEstoqueService = require('../services/notaEstoqueService');

        const nota = await prisma.notaEntrada.findUnique({
            where: { id: req.params.notaId },
            include: { itens: { orderBy: { numeroItem: 'asc' } } }
        });
        if (!nota) return res.status(404).json({ ok: false, error: 'Nota não encontrada.' });
        if (!['CONFERIDA', 'ENTRADA_REGISTRADA'].includes(nota.status)) {
            return res.status(400).json({ ok: false, error: `Só nota CONFERIDA ou ENTRADA_REGISTRADA (status atual: ${nota.status}).` });
        }
        if (nota.tipo === 'NFSE') {
            return res.status(400).json({ ok: false, error: 'NFS-e (serviço) não movimenta estoque.' });
        }

        // Já aplicado pelo ledger novo?
        const ledgerAtivo = await prisma.notaEntradaEstoqueMov.count({
            where: { notaEntradaId: nota.id, estornado: false }
        });
        if (ledgerAtivo > 0) {
            return res.status(400).json({ ok: false, error: 'Esta nota já tem entrada de estoque aplicada (ledger ativo). Nada a fazer.' });
        }
        // Já aplicado pelo fluxo ANTIGO (Fase 6 / CompraItem)? Aplicar de novo somaria em dobro.
        const compraAtiva = await prisma.compraItem.count({
            where: { notaEntradaId: nota.id, estornado: false }
        });
        if (compraAtiva > 0) {
            return res.status(400).json({ ok: false, error: `Esta nota já teve ${compraAtiva} entrada(s) aplicada(s) pelo fluxo antigo (CompraItem ativo). Aplicar de novo somaria em dobro.` });
        }

        // Resolve cada item pela memória do fornecedor (cnpj+cProd; fallback EAN)
        const vinculos = nota.fornecedorCnpj
            ? await prisma.fornecedorProdutoVinculo.findMany({ where: { fornecedorCnpj: nota.fornecedorCnpj } })
            : [];
        const porCodigo = new Map(vinculos.map((v) => [v.codigoFornecedor, v]));
        const porEan = new Map(vinculos.filter((v) => v.ean).map((v) => [v.ean, v]));

        const vinculados = [];
        const pulados = [];
        for (const itemNota of nota.itens) {
            const v = porCodigo.get(itemNota.codigoFornecedor) || (itemNota.ean ? porEan.get(itemNota.ean) : null);
            if (!v || (!v.produtoId && !v.itemPcpId)) {
                pulados.push({ item: itemNota.descricao, motivo: 'sem memória de vínculo (fornecedor+cProd/EAN)' });
                continue;
            }
            vinculados.push({
                itemNota,
                produtoId: v.produtoId || null,
                itemPcpId: v.produtoId ? null : v.itemPcpId,
                fator: Number(v.fatorConversao) > 0 ? Number(v.fatorConversao) : 1
            });
        }
        if (vinculados.length === 0) {
            return res.status(400).json({ ok: false, error: 'Nenhum item da nota tem memória de vínculo — nada para aplicar.', pulados });
        }

        const comCusto = nota.status === 'CONFERIDA';
        let resultado = { itens: [], avisos: [] };
        await prisma.$transaction(async (tx) => {
            resultado = await notaEstoqueService.aplicarEstoqueNota(
                tx,
                nota,
                notaEstoqueService.montarItensResolvidos(vinculados),
                { comCusto, criadoPorId: null, contaPagarId: nota.contaPagarId || null }
            );
        }, { timeout: 20000, maxWait: 10000 });

        res.json({
            ok: true,
            nota: { id: nota.id, numero: nota.numero, fornecedor: nota.fornecedorNome, status: nota.status },
            comCusto,
            aplicados: resultado.itens,
            pulados,
            avisos: resultado.avisos
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-nota-entrada-estoque?numero=701430  (ou ?id=<uuid>)
// SOMENTE LEITURA. Mostra o que a tela de Notas Recebidas enxerga da entrada de
// estoque de uma nota: se o app considera "estoque somado" (é isso que libera o
// botão "Corrigir produto/conversão") e de onde veio esse retrato — do ledger novo
// ou do histórico antigo (nota conferida antes de 27/07/2026).
router.get('/diag-nota-entrada-estoque', async (req, res) => {
    try {
        const notaEstoqueService = require('../services/notaEstoqueService');
        const { numero, id } = req.query;
        if (!numero && !id) return res.status(400).json({ ok: false, error: 'Informe ?numero= ou ?id=' });

        const nota = id
            ? await prisma.notaEntrada.findUnique({ where: { id } })
            : await prisma.notaEntrada.findFirst({ where: { numero: String(numero) }, orderBy: { criadoEm: 'desc' } });
        if (!nota) return res.status(404).json({ ok: false, error: 'Nota não encontrada.' });

        const [ledgerAtivo, legadoAtivo, entrada] = await Promise.all([
            prisma.notaEntradaEstoqueMov.count({ where: { notaEntradaId: nota.id, estornado: false } }),
            prisma.compraItem.count({ where: { notaEntradaId: nota.id, estornado: false } }),
            notaEstoqueService.entradaAplicada(prisma, nota.id)
        ]);

        res.json({
            ok: true,
            nota: {
                id: nota.id, numero: nota.numero, tipo: nota.tipo, status: nota.status,
                fornecedor: nota.fornecedorNome, emissao: nota.emissao, valorTotal: nota.valorTotal,
                contaPagarId: nota.contaPagarId
            },
            ledgerAtivo,
            legadoAtivo,
            origemDoRetrato: entrada.some((l) => l.legado) ? 'HISTORICO_ANTIGO' : (entrada.length ? 'LEDGER' : 'NENHUM'),
            estoqueAplicado: entrada.length > 0, // true = botão de corrigir aparece na tela
            podeCorrigir: entrada.length > 0 && ['CONFERIDA', 'ENTRADA_REGISTRADA'].includes(nota.status) && nota.tipo !== 'NFSE',
            entrada
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/gerencial-diag
// SOMENTE LEITURA. Roda o Fluxo de Caixa e a DRE (Fase 5) e devolve um resumo
// compacto — validar os números reais em produção logo após o deploy.
router.get('/gerencial-diag', async (req, res) => {
    try {
        const svc = require('../services/financeiroGerencialService');
        const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
        const mes = hoje.slice(0, 7);
        const [fluxo, dreDados] = await Promise.all([
            svc.fluxoCaixa(`${mes}-01`, hoje, 'dia'),
            svc.dre(`${mes.slice(0, 4)}-01`, mes)
        ]);
        res.json({
            fluxo: { kpis: fluxo.kpis, totais: fluxo.totais, dias: fluxo.linhas.length },
            dre: {
                meses: dreDados.meses,
                receitaLiquida: dreDados.receita.liquida.valores,
                totalDespesas: dreDados.despesas.total.valores,
                resultado: dreDados.resultado.valores,
                topCategorias: dreDados.despesas.categorias.slice(0, 8).map((c) => `${c.nome}: ${c.total}`)
            }
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/nfse-status
// SOMENTE LEITURA. Status da captura de NFS-e (linha 'nfse' da dfe_controle) +
// contagem de notas NFSE — acompanhar o primeiro ciclo real em produção.
router.get('/nfse-status', async (req, res) => {
    try {
        const nfseAdnService = require('../services/nfseAdnService');
        const status = await nfseAdnService.statusCaptura();
        const [notasNfse, ultimas] = await Promise.all([
            prisma.notaEntrada.count({ where: { tipo: 'NFSE' } }),
            prisma.notaEntrada.findMany({
                where: { tipo: 'NFSE' },
                orderBy: { criadoEm: 'desc' },
                take: 5,
                select: { numero: true, fornecedorNome: true, valorTotal: true, emissao: true, status: true }
            })
        ]);
        res.json({ status, notasNfse, ultimas });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/nfse-ciclo
// Dispara UM ciclo de captura de NFS-e no ADN (síncrono) e devolve o resultado +
// status do controle. Diagnóstico da Fase 4 — validar o formato real da resposta
// do ambiente nacional sem depender do worker de 60min.
router.post('/nfse-ciclo', async (req, res) => {
    try {
        const nfseAdnService = require('../services/nfseAdnService');
        const resultado = await nfseAdnService.executarCiclo();
        const status = await nfseAdnService.statusCaptura();
        const notasNfse = await prisma.notaEntrada.count({ where: { tipo: 'NFSE' } });
        res.json({ resultado, status, notasNfse });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/gdrive-config
// Grava (upsert) a config do Google Drive em app_configs (chave gdrive_config).
// Body: { ativo, clientId, clientSecret, refreshToken, envioContabilidadeId }
// Nunca devolve os segredos — só confirma o que ficou salvo (mascarado).
router.post('/gdrive-config', async (req, res) => {
    try {
        const { ativo, clientId, clientSecret, refreshToken, envioContabilidadeId } = req.body || {};
        if (!clientId || !clientSecret || !refreshToken) {
            return res.status(400).json({ ok: false, error: 'clientId, clientSecret e refreshToken são obrigatórios.' });
        }
        const value = {
            ativo: ativo !== false,
            clientId, clientSecret, refreshToken,
            ...(envioContabilidadeId ? { envioContabilidadeId } : {}),
        };
        await prisma.appConfig.upsert({
            where: { key: 'gdrive_config' },
            update: { value },
            create: { key: 'gdrive_config', value },
        });
        try { require('../services/googleDriveService').limparCacheConfig(); } catch (_) {}
        const mask = (s) => (s ? `${String(s).slice(0, 6)}…${String(s).slice(-4)}` : null);
        res.json({ ok: true, salvo: { ativo: value.ativo, clientId: mask(clientId), refreshToken: mask(refreshToken), envioContabilidadeId: value.envioContabilidadeId || '(padrão)' } });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/gdrive-status
// Testa o acesso ao Drive com as credenciais atuais (não expõe segredos).
router.get('/gdrive-status', async (req, res) => {
    try {
        const googleDriveService = require('../services/googleDriveService');
        const r = await googleDriveService.testarAcesso();
        res.json(r);
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/gcal-web-client
// Grava as credenciais do cliente OAuth "Aplicativo da Web" em app_configs.gcal_config
// (webClientId/webClientSecret), preservando o resto (calendarId). Nunca devolve o segredo.
// Body: { clientId, clientSecret }
router.post('/gcal-web-client', async (req, res) => {
    try {
        const { clientId, clientSecret } = req.body || {};
        if (!clientId || !clientSecret) {
            return res.status(400).json({ ok: false, error: 'clientId e clientSecret são obrigatórios.' });
        }
        const gcal = require('../services/googleCalendarService');
        const row = await prisma.appConfig.findUnique({ where: { key: 'gcal_config' } });
        const atual = (row?.value && typeof row.value === 'object') ? row.value : {};
        const value = { ...atual, webClientId: String(clientId).trim(), webClientSecret: String(clientSecret).trim() };
        await prisma.appConfig.upsert({ where: { key: 'gcal_config' }, update: { value }, create: { key: 'gcal_config', value } });
        gcal.limparCacheConfig();
        const mask = (s) => (s ? `${String(s).slice(0, 6)}…${String(s).slice(-4)}` : null);
        res.json({ ok: true, salvo: { webClientId: mask(value.webClientId), calendarId: value.calendarId || '(não definido)' } });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/gcal-sincronizar
// Manda para a agenda "Produção" os Kit Festa aprovados e amostras em aberto (data >= hoje).
// Idempotente. Resposta: { criados, jaExistiam, erros, errosLista }
router.post('/gcal-sincronizar', async (req, res) => {
    try {
        res.json(await require('../services/googleCalendarService').sincronizarExistentes());
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/gcal-status — conexão com a agenda (sem expor segredos)
router.get('/gcal-status', async (req, res) => {
    try {
        res.json(await require('../services/googleCalendarService').status());
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// ═══════════════ RÉGUA DE COBRANÇA (diagnóstico/config em produção) ═══════════════

// POST /api/admin-exec/cobranca-email-config
// Grava (upsert) a config SMTP em app_configs (chave email_config).
// Body: { ativo, host, port, secure, user, pass, from, fromName }
router.post('/cobranca-email-config', async (req, res) => {
    try {
        const { ativo, host, port, secure, user, pass, from, fromName } = req.body || {};
        if (!host || !user || !pass) {
            return res.status(400).json({ ok: false, error: 'host, user e pass são obrigatórios.' });
        }
        const value = { ativo: ativo !== false, host, port: Number(port || 465), secure: secure !== false, user, pass, from: from || user, fromName: fromName || 'Hardt Salgados' };
        await prisma.appConfig.upsert({
            where: { key: 'email_config' },
            update: { value },
            create: { key: 'email_config', value },
        });
        try { require('../services/emailService').limparCacheConfig(); } catch (_) {}
        res.json({ ok: true, salvo: { ativo: value.ativo, host, port: value.port, user, from: value.from } });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/cobranca-email-teste?para=alguem@dominio.com
// Verifica a conexão SMTP e (se ?para=) envia um e-mail de teste.
router.get('/cobranca-email-teste', async (req, res) => {
    try {
        const emailService = require('../services/emailService');
        const conexao = await emailService.testarConexao();
        let envio = null;
        if (conexao.ok && req.query.para) {
            envio = await emailService.enviar(req.query.para, 'Teste — Régua de Cobrança Hardt', '<p>E-mail de teste da régua de cobrança. Se você recebeu, o SMTP está funcionando. ✅</p>');
        }
        res.json({ conexao, envio });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/cobranca-executar — roda a régua agora (mesmo pausada)
router.post('/cobranca-executar', async (req, res) => {
    try {
        const cobrancaService = require('../services/cobrancaService');
        const r = await cobrancaService.executarRegua({ forcarManual: true });
        res.json(r);
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-catalogo-condicoes — SOMENTE LEITURA
// Mostra, por condição, se aparece no catálogo personalizado e se exige aprovação de crédito.
router.get('/diag-catalogo-condicoes', async (req, res) => {
    try {
        const condicoes = await prisma.$queryRawUnsafe(`
            SELECT id, nome_condicao, ativo,
                   permite_catalogo_personalizado AS catalogo,
                   exige_aprovacao_credito AS aprov_credito
            FROM tabela_precos
            ORDER BY id ASC
        `);
        res.json({
            ok: true,
            total: condicoes.length,
            ativas: condicoes.filter(c => c.ativo).length,
            no_catalogo: condicoes.filter(c => c.catalogo).length,
            condicoes
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-pedido-cancelamento?numero=2428 — SOMENTE LEITURA
// Diz por que um pedido pode (ou não) ser cancelado/excluído: notas fiscais do app,
// nota do CA, parcelas, cobranças Asaas, carga e entrega. Usado quando alguém reclama
// que "não consigo excluir o pedido" ou que ele fica cobrando faturamento.
router.get('/diag-pedido-cancelamento', async (req, res) => {
    try {
        const numero = parseInt(req.query.numero, 10);
        if (!numero) return res.status(400).json({ error: 'Informe ?numero=' });

        const pedido = await prisma.pedido.findFirst({
            where: { numero },
            include: {
                cliente: { select: { Nome: true, Documento: true } },
                notasFiscaisApp: { select: { id: true, ref: true, tipo: true, status: true, numero: true, mensagemSefaz: true } },
                cobrancasAsaas: { select: { id: true, tipo: true, status: true, valor: true } },
                contaReceber: { include: { parcelas: { select: { numeroParcela: true, status: true, valor: true } } } },
            },
        });
        if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.' });

        const notaViva = pedido.notasFiscaisApp.find(n => ['AUTORIZADO', 'PROCESSANDO'].includes(n.status)) || null;
        const parcelaPaga = pedido.contaReceber?.parcelas?.some(p => p.status === 'PAGO') || false;
        const asaasPago = pedido.cobrancasAsaas.some(c => c.status === 'RECEBIDO');

        const impedimentos = [];
        if (notaViva) impedimentos.push(`NF-e do app está ${notaViva.status}${notaViva.numero ? ` (nº ${notaViva.numero})` : ''}`);
        if (pedido.nfeChave) impedimentos.push(`NF-e emitida no Conta Azul (nº ${pedido.nfeNumero || '—'})`);
        if (pedido.contaReceber?.status === 'QUITADO') impedimentos.push('conta a receber QUITADA');
        if (parcelaPaga) impedimentos.push('existe parcela PAGA');
        if (asaasPago) impedimentos.push('existe cobrança Asaas RECEBIDA');
        if (pedido.embarqueId) impedimentos.push('pedido está numa carga/embarque');
        if (pedido.statusEntrega && pedido.statusEntrega !== 'PENDENTE') impedimentos.push(`entrega em ${pedido.statusEntrega}`);

        res.json({
            ok: true,
            pedido: {
                id: pedido.id, numero: pedido.numero, cliente: pedido.cliente?.Nome, documento: pedido.cliente?.Documento,
                statusEnvio: pedido.statusEnvio, situacaoCA: pedido.situacaoCA, statusEntrega: pedido.statusEntrega,
                embarqueId: pedido.embarqueId, especial: pedido.especial, bonificacao: pedido.bonificacao,
                cancelado: pedido.cancelado, canceladoEm: pedido.canceladoEm,
                canceladoPorNome: pedido.canceladoPorNome, motivoCancelamento: pedido.motivoCancelamento,
                nfeChave: pedido.nfeChave, nfeNumero: pedido.nfeNumero,
            },
            notasFiscaisApp: pedido.notasFiscaisApp,
            cobrancasAsaas: pedido.cobrancasAsaas,
            contaReceber: pedido.contaReceber && {
                status: pedido.contaReceber.status,
                parcelas: pedido.contaReceber.parcelas,
            },
            podeCancelar: !pedido.cancelado && impedimentos.length === 0,
            podeExcluir: impedimentos.length === 0 && !['FATURADO', 'EM_ABERTO'].includes(pedido.situacaoCA),
            impedimentos,
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-pedido-site-condicao?numero=2213 — SOMENTE LEITURA
// Investiga por que um pedido vindo do Site Congelados saiu com determinada condição
// de pagamento e de onde veio o preço de cada item (base + acréscimo vs. último preço pago).
router.get('/diag-pedido-site-condicao', async (req, res) => {
    try {
        const numero = parseInt(req.query.numero, 10);
        if (!numero) return res.status(400).json({ error: 'Informe ?numero=' });

        const pedido = await prisma.pedido.findFirst({
            where: { numero },
            include: {
                cliente: { select: { UUID: true, Nome: true, NomeFantasia: true, Condicao_de_pagamento: true, condicoes_pagamento_permitidas: true } },
                itens: { include: { produto: { select: { id: true, nome: true, valorVenda: true } } } },
                congeladosPedido: { include: { itens: true } },
            },
        });
        if (!pedido) return res.status(404).json({ error: 'Pedido não encontrado.' });

        const condCliente = pedido.cliente?.Condicao_de_pagamento
            ? await prisma.tabelaPreco.findUnique({ where: { id: pedido.cliente.Condicao_de_pagamento } }).catch(() => null)
            : null;

        const cp = pedido.congeladosPedido;
        const condSite = cp?.tabelaPrecoId
            ? await prisma.tabelaPreco.findUnique({ where: { id: cp.tabelaPrecoId } }).catch(() => null)
            : null;

        // Tabela cujo nome bate com a condição gravada no pedido (para ver o acréscimo aplicado)
        const condDoPedido = pedido.nomeCondicaoPagamento
            ? await prisma.tabelaPreco.findFirst({ where: { nomeCondicao: pedido.nomeCondicaoPagamento } }).catch(() => null)
            : null;

        // De onde veio o preço: último preço pago pelo cliente em cada produto ANTES deste pedido
        const produtoIds = pedido.itens.map(i => i.produtoId);
        const anteriores = await prisma.pedidoItem.findMany({
            where: {
                produtoId: { in: produtoIds },
                pedido: {
                    clienteId: pedido.clienteId,
                    statusEnvio: { not: 'EXCLUIDO' },
                    createdAt: { lt: pedido.createdAt },
                },
            },
            select: {
                produtoId: true, valor: true,
                pedido: { select: { numero: true, createdAt: true, nomeCondicaoPagamento: true, canalOrigem: true } },
            },
            orderBy: { pedido: { createdAt: 'desc' } },
        });
        const ultimoAnterior = {};
        for (const it of anteriores) {
            if (!ultimoAnterior[it.produtoId]) ultimoAnterior[it.produtoId] = {
                valor: Number(it.valor),
                pedidoNumero: it.pedido?.numero,
                data: it.pedido?.createdAt,
                condicao: it.pedido?.nomeCondicaoPagamento,
                canal: it.pedido?.canalOrigem,
            };
        }

        // Preço de tabela do site para os mesmos produtos (precoCongelados ?? valorVenda)
        const cprods = await prisma.congeladosProduto.findMany({
            where: { produtoId: { in: produtoIds } },
            select: { produtoId: true, precoCongelados: true },
        });
        const precoSiteMap = {};
        cprods.forEach(c => { precoSiteMap[c.produtoId] = c.precoCongelados != null ? Number(c.precoCongelados) : null; });

        res.json({
            pedido: {
                numero: pedido.numero,
                createdAt: pedido.createdAt,
                updatedAt: pedido.updatedAt,
                dataVenda: pedido.dataVenda,
                canalOrigem: pedido.canalOrigem,
                observacoes: pedido.observacoes,
                nomeCondicaoPagamento: pedido.nomeCondicaoPagamento,
                tipoPagamento: pedido.tipoPagamento,
                opcaoCondicaoPagamento: pedido.opcaoCondicaoPagamento,
                especial: pedido.especial,
                condicaoDoPedidoTabela: condDoPedido ? { id: condDoPedido.id, acrescimo: Number(condDoPedido.acrescimoPreco), tipoPagamento: condDoPedido.tipoPagamento } : null,
                acrescimoCondicaoSite: condSite ? Number(condSite.acrescimoPreco) : null,
                flexTotal: Number(pedido.flexTotal),
                usuarioLancamentoId: pedido.usuarioLancamentoId,
                vendedorId: pedido.vendedorId,
                total: pedido.itens.reduce((s, i) => s + Number(i.valor) * Number(i.quantidade), 0),
            },
            cliente: {
                nome: pedido.cliente?.Nome,
                condicaoCadastrada: pedido.cliente?.Condicao_de_pagamento,
                condicaoCadastradaNome: condCliente?.nomeCondicao || null,
                acrescimoCondicao: condCliente ? Number(condCliente.acrescimoPreco) : null,
                condicoesPermitidas: pedido.cliente?.condicoes_pagamento_permitidas,
            },
            pedidoSite: cp ? {
                numero: cp.numero,
                createdAt: cp.createdAt,
                tabelaPrecoId: cp.tabelaPrecoId,
                condicaoNome: cp.condicaoNome,
                condicaoNomeAtual: condSite?.nomeCondicao || null,
                encaixe: cp.encaixe,
                tipoConversao: cp.tipoConversao,
                aprovadoPorId: cp.aprovadoPorId,
                aprovadoPorNome: cp.aprovadoPorId
                    ? (await prisma.vendedor.findUnique({ where: { id: cp.aprovadoPorId }, select: { nome: true } }).catch(() => null))?.nome || null
                    : null,
                aprovadoEm: cp.aprovadoEm,
                total: Number(cp.total),
                itens: cp.itens.map(i => ({ nome: i.nomeProduto, qtd: i.quantidade, precoUnitario: Number(i.precoUnitario) })),
            } : null,
            itens: pedido.itens.map(i => ({
                produto: i.produto?.nome,
                quantidade: Number(i.quantidade),
                valorCobrado: Number(i.valor),
                valorBase: Number(i.valorBase),
                flexGerado: Number(i.flexGerado),
                precoTabelaSite: precoSiteMap[i.produtoId] ?? null,
                valorVendaProduto: i.produto ? Number(i.produto.valorVenda) : null,
                ultimaCompraAnterior: ultimoAnterior[i.produtoId] || null,
            })),
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// GET /api/admin-exec/diag-pedido-site-data?numero=37 — SOMENTE LEITURA.
// Investiga a data de entrega do pedido do Site Congelados / WhatsApp IA: a que o cliente
// escolheu (cp.dataEntrega) vs. a que saiu no Pedido convertido (pedido.dataVenda — no
// sistema, Pedido.dataVenda É a data de entrega). Bug real corrigido em 09/2026: a
// aprovação usava `new Date()` (dia da aprovação) em vez da data escolhida pelo cliente.
// Sem ?numero: lista os últimos 15 CONVERTIDOS com a comparação e a flag `divergente`.
router.get('/diag-pedido-site-data', async (req, res) => {
    try {
        const numeroQS = req.query.numero != null ? parseInt(req.query.numero, 10) : null;

        const toYMD = (d) => d ? new Date(d).toISOString().slice(0, 10) : null;

        if (numeroQS) {
            const cp = await prisma.congeladosPedido.findFirst({
                where: { numero: numeroQS },
                include: {
                    pedido: { select: { numero: true, dataVenda: true, createdAt: true } },
                    congeladosCliente: { include: { cliente: { select: { Dia_de_entrega: true } } } },
                },
            });
            if (!cp) return res.status(404).json({ error: 'Pedido do site não encontrado.' });

            const dataEntregaYMD = toYMD(cp.dataEntrega);
            const dataVendaYMD = toYMD(cp.pedido?.dataVenda);
            return res.json({
                numero: cp.numero,
                dataEntrega: cp.dataEntrega,
                dataEntregaYMD,
                diaEntrega: cp.diaEntrega,
                encaixe: cp.encaixe,
                modo: cp.modo,
                origem: cp.origem,
                observacoes: cp.observacoes,
                status: cp.status,
                aprovadoEm: cp.aprovadoEm,
                clienteDiaEntrega: cp.congeladosCliente?.cliente?.Dia_de_entrega || null,
                pedido: cp.pedido ? {
                    numero: cp.pedido.numero,
                    dataVenda: cp.pedido.dataVenda,
                    dataVendaYMD,
                    createdAt: cp.pedido.createdAt,
                } : null,
                divergente: !!(dataEntregaYMD && dataVendaYMD && dataEntregaYMD !== dataVendaYMD),
            });
        }

        const lista = await prisma.congeladosPedido.findMany({
            where: { status: 'CONVERTIDO' },
            orderBy: { aprovadoEm: 'desc' },
            take: 15,
            include: { pedido: { select: { numero: true, dataVenda: true, createdAt: true } } },
        });
        res.json({
            itens: lista.map(cp => {
                const dataEntregaYMD = toYMD(cp.dataEntrega);
                const dataVendaYMD = toYMD(cp.pedido?.dataVenda);
                return {
                    numeroSite: cp.numero,
                    dataEntrega: cp.dataEntrega,
                    dataEntregaYMD,
                    diaEntrega: cp.diaEntrega,
                    encaixe: cp.encaixe,
                    modo: cp.modo,
                    aprovadoEm: cp.aprovadoEm,
                    pedidoNumero: cp.pedido?.numero || null,
                    dataVenda: cp.pedido?.dataVenda || null,
                    dataVendaYMD,
                    divergente: !!(dataEntregaYMD && dataVendaYMD && dataEntregaYMD !== dataVendaYMD),
                };
            }),
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/admin-exec/corrigir-condicao-pedido — corrige a condição de pagamento de um pedido
// gravada errada (ex.: tela de edição auto-selecionou "À vista - Funcionário" num pedido do site).
// Body: { numero, tabelaId, aplicar }. Sem `aplicar: true` só simula (mostra antes/depois).
// Restaura valorBase = valor cobrado (como a conversão do site grava) e zera o flex.
router.post('/corrigir-condicao-pedido', async (req, res) => {
    try {
        const { numero, tabelaId, aplicar } = req.body || {};
        if (!numero || !tabelaId) return res.status(400).json({ ok: false, error: 'Informe numero e tabelaId.' });

        const pedido = await prisma.pedido.findFirst({
            where: { numero: parseInt(numero, 10), especial: false, bonificacao: false },
            include: { itens: true },
        });
        if (!pedido) return res.status(404).json({ ok: false, error: 'Pedido não encontrado.' });

        const tabela = await prisma.tabelaPreco.findUnique({ where: { id: String(tabelaId) } });
        if (!tabela) return res.status(404).json({ ok: false, error: 'Tabela de preço não encontrada.' });

        const resumo = {
            pedido: { numero: pedido.numero, statusEnvio: pedido.statusEnvio, situacaoCA: pedido.situacaoCA },
            antes: {
                nomeCondicaoPagamento: pedido.nomeCondicaoPagamento,
                tipoPagamento: pedido.tipoPagamento,
                opcaoCondicaoPagamento: pedido.opcaoCondicaoPagamento,
                flexTotal: Number(pedido.flexTotal),
                itens: pedido.itens.map(i => ({ valor: Number(i.valor), valorBase: Number(i.valorBase), flexGerado: Number(i.flexGerado) })),
            },
            depois: {
                nomeCondicaoPagamento: tabela.nomeCondicao,
                tipoPagamento: tabela.tipoPagamento,
                opcaoCondicaoPagamento: tabela.opcaoCondicao,
                qtdParcelas: tabela.qtdParcelas || 1,
                intervaloDias: tabela.parcelasDias || 0,
                flexTotal: 0,
                itens: pedido.itens.map(i => ({ valor: Number(i.valor), valorBase: Number(i.valor), flexGerado: 0 })),
            },
            aplicado: false,
        };
        if (!aplicar) return res.json({ ok: true, simulacao: true, ...resumo });

        await prisma.$transaction(async (tx) => {
            await tx.pedido.update({
                where: { id: pedido.id },
                data: {
                    nomeCondicaoPagamento: tabela.nomeCondicao,
                    tipoPagamento: tabela.tipoPagamento,
                    opcaoCondicaoPagamento: tabela.opcaoCondicao,
                    qtdParcelas: tabela.qtdParcelas || 1,
                    intervaloDias: tabela.parcelasDias || 0,
                    flexTotal: 0,
                },
            });
            for (const it of pedido.itens) {
                await tx.pedidoItem.update({ where: { id: it.id }, data: { valorBase: it.valor, flexGerado: 0 } });
            }
        }, { timeout: 20000, maxWait: 10000 });

        res.json({ ok: true, simulacao: false, ...resumo, aplicado: true });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// ── Importação COMPLETA do contas a receber do CA → app (23/07/2026) ─────────
// POST /api/admin-exec/ca-receber-importar        — dispara em background
//   body opcional: { de: 'YYYY-MM-DD', ate: 'YYYY-MM-DD', comDetalhe: true }
// GET  /api/admin-exec/ca-receber-importar-status — progresso/resumo ao vivo
// GET  /api/admin-exec/ca-receber-importado-resumo — números da tabela arquivo
router.post('/ca-receber-importar', async (req, res) => {
    try {
        const caReceberImport = require('../services/caReceberImportService');
        const opts = req.body || {};
        // fire-and-forget: a varredura leva vários minutos (2 chamadas CA por parcela)
        caReceberImport.importarTudo(opts)
            .then(r => console.log('[CA Import Receber] Concluído:', JSON.stringify({ ...r, erros: r.erros.length })))
            .catch(e => console.error('[CA Import Receber] Falhou:', e.message));
        res.status(202).json({ ok: true, mensagem: 'Importação iniciada em background. Acompanhe em ca-receber-importar-status.' });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

router.get('/ca-receber-importar-status', (req, res) => {
    const caReceberImport = require('../services/caReceberImportService');
    res.json({ ok: true, ...caReceberImport.resumo() });
});

// GET /api/admin-exec/diag-faturamento-local — SOMENTE LEITURA: confere o fluxo
// "CA somente leitura": pedidos faturados localmente (RECEBIDO sem idVendaContaAzul),
// fila ENVIAR atual e último número de venda gerado.
router.get('/diag-faturamento-local', async (req, res) => {
    try {
        const [faturadosLocais, filaEnviar, maxNumero, ultimos] = await Promise.all([
            prisma.pedido.count({ where: { statusEnvio: 'RECEBIDO', idVendaContaAzul: null, especial: false, bonificacao: false } }),
            prisma.pedido.count({ where: { statusEnvio: { in: ['ENVIAR', 'SINCRONIZANDO'] }, especial: false, bonificacao: false } }),
            prisma.pedido.aggregate({ _max: { numero: true } }),
            prisma.pedido.findMany({
                where: { statusEnvio: 'RECEBIDO', idVendaContaAzul: null, especial: false, bonificacao: false },
                orderBy: { updatedAt: 'desc' }, take: 5,
                select: { numero: true, updatedAt: true, cliente: { select: { Nome: true, NomeFantasia: true } }, contaReceber: { select: { id: true, status: true } } }
            })
        ]);
        res.json({
            ok: true,
            pedidosFaturadosLocalmente: faturadosLocais,
            aguardandoFaturar: filaEnviar,
            ultimoNumeroVenda: maxNumero._max.numero,
            exemplos: ultimos.map(p => ({
                numero: p.numero, quando: p.updatedAt,
                cliente: p.cliente?.NomeFantasia || p.cliente?.Nome,
                contaReceber: p.contaReceber ? p.contaReceber.status : 'SEM CONTA'
            }))
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

router.get('/ca-receber-importado-resumo', async (req, res) => {
    try {
        const [total, porStatus, comPedido, operacionais] = await Promise.all([
            prisma.caReceberImportado.count(),
            prisma.caReceberImportado.groupBy({ by: ['status'], _count: { _all: true }, _sum: { valorTotal: true } }),
            prisma.caReceberImportado.count({ where: { temPedidoApp: true } }),
            prisma.caReceberImportado.count({ where: { contaReceberId: { not: null } } }),
        ]);
        res.json({
            ok: true, totalParcelasArquivadas: total, comPedidoNoApp: comPedido,
            contasOperacionaisCriadas: operacionais,
            porStatus: porStatus.map(s => ({ status: s.status, qtd: s._count._all, valor: Number(s._sum.valorTotal || 0) }))
        });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-boleto-vencimento?numeros=2278,2280,2281,2282
// Confere, para cada pedido: dataVenda, intervaloDias/qtdParcelas/primeiroVencimento
// gravados no pedido, o vencimento de cada parcela e o vencimento do boleto Asaas.
// Serve para confirmar por que o boleto saiu com vencimento errado (na data da venda).
router.get('/diag-boleto-vencimento', async (req, res) => {
    try {
        const numeros = String(req.query.numeros || '').split(',').map(n => parseInt(n.trim(), 10)).filter(Boolean);
        if (!numeros.length) return res.status(400).json({ ok: false, error: 'Informe ?numeros=2278,2280,...' });
        const ymd = (d) => d ? new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) : null;
        const pedidos = await prisma.pedido.findMany({
            where: { numero: { in: numeros } },
            select: {
                numero: true, dataVenda: true, especial: true, bonificacao: true,
                canalOrigem: true, idVendaContaAzul: true,
                qtdParcelas: true, intervaloDias: true, primeiroVencimento: true, nomeCondicaoPagamento: true,
                contaReceber: {
                    select: {
                        parcelas: {
                            orderBy: { numeroParcela: 'asc' },
                            select: {
                                id: true, numeroParcela: true, dataVencimento: true, status: true, valor: true,
                                cobrancasAsaas: {
                                    where: { tipo: 'BOLETO' },
                                    orderBy: { createdAt: 'desc' },
                                    select: { id: true, asaasPaymentId: true, status: true, vencimento: true, valor: true }
                                }
                            }
                        }
                    }
                }
            }
        });
        const relatorio = pedidos.map(p => {
            const dv = ymd(p.dataVenda);
            return {
                numero: p.numero, dataVenda: dv, canalOrigem: p.canalOrigem,
                faturadoLocal: !p.idVendaContaAzul,
                condicao: p.nomeCondicaoPagamento,
                qtdParcelas: p.qtdParcelas, intervaloDias: p.intervaloDias,
                primeiroVencimento: ymd(p.primeiroVencimento),
                parcelas: (p.contaReceber?.parcelas || []).map(par => ({
                    numeroParcela: par.numeroParcela, status: par.status, valor: Number(par.valor),
                    vencimentoParcela: ymd(par.dataVencimento),
                    vencimentoIgualVenda: ymd(par.dataVencimento) === dv,
                    boletos: par.cobrancasAsaas.map(c => ({
                        id: c.id, asaasPaymentId: c.asaasPaymentId, status: c.status,
                        vencimentoBoleto: ymd(c.vencimento), valor: Number(c.valor)
                    }))
                }))
            };
        });
        res.json({ ok: true, hoje: ymd(new Date()), pedidos: relatorio });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/corrigir-boleto-vencimento  Body: { numeros: [2278,2280,2281] }
// Conserta pedidos cujo vencimento saiu no dia da venda (bug do prazo no faturamento
// local): recalcula a data de vencimento de cada parcela pela condição gravada no
// pedido (mesma regra do gerarParcelasData) e realinha o boleto no Asaas (data + nova
// linha digitável + PDF) via asaasService.sincronizarVencimentoBoleto. Idempotente:
// parcela/boleto que já estiver na data certa não é tocado.
router.post('/corrigir-boleto-vencimento', async (req, res) => {
    try {
        const numeros = (Array.isArray(req.body?.numeros) ? req.body.numeros : [])
            .map(n => parseInt(n, 10)).filter(Boolean);
        if (!numeros.length) return res.status(400).json({ ok: false, error: 'Informe { numeros: [2278,...] }.' });

        const { gerarParcelasData } = require('../services/pedidoCalculos');
        const asaasService = require('../services/asaasService');
        const ymd = (d) => d ? new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) : null;

        const pedidos = await prisma.pedido.findMany({
            where: { numero: { in: numeros } },
            select: {
                numero: true, dataVenda: true, qtdParcelas: true, intervaloDias: true, primeiroVencimento: true,
                contaReceber: {
                    select: {
                        valorTotal: true,
                        parcelas: {
                            orderBy: { numeroParcela: 'asc' },
                            select: {
                                id: true, numeroParcela: true, dataVencimento: true,
                                cobrancasAsaas: { where: { tipo: 'BOLETO', status: 'PENDENTE' }, select: { id: true } }
                            }
                        }
                    }
                }
            }
        });

        const resultados = [];
        for (const p of pedidos) {
            const parcelas = p.contaReceber?.parcelas || [];
            if (!parcelas.length) { resultados.push({ numero: p.numero, ok: false, motivo: 'sem parcelas' }); continue; }

            // Datas corretas na mesma regra do cadastro do pedido
            const corretas = gerarParcelasData({
                valorTotal: Number(p.contaReceber.valorTotal || 0),
                qtdParcelas: p.qtdParcelas, intervaloDias: p.intervaloDias,
                primeiroVencimento: p.primeiroVencimento, dataVenda: p.dataVenda
            });

            const detalhe = [];
            for (let i = 0; i < parcelas.length; i++) {
                const par = parcelas[i];
                const novaData = corretas[i]?.dataVencimento;   // pareado por ordem (numeroParcela asc)
                if (!novaData) continue;
                const antes = ymd(par.dataVencimento);
                const depois = ymd(novaData);
                let parcelaAtualizada = false;
                if (antes !== depois) {
                    await prisma.parcela.update({ where: { id: par.id }, data: { dataVencimento: novaData } });
                    parcelaAtualizada = true;
                }
                // Realinha o boleto no Asaas (só há um PENDENTE por parcela normalmente)
                const boletos = [];
                for (const cob of par.cobrancasAsaas) {
                    const r = await asaasService.sincronizarVencimentoBoleto(cob.id);
                    boletos.push({ id: cob.id, vencimentoBoleto: ymd(r?.vencimento) });
                }
                detalhe.push({ numeroParcela: par.numeroParcela, de: antes, para: depois, parcelaAtualizada, boletos });
            }
            resultados.push({ numero: p.numero, ok: true, parcelas: detalhe });
        }

        const naoEncontrados = numeros.filter(n => !pedidos.some(p => p.numero === n));
        res.json({ ok: true, hoje: ymd(new Date()), corrigidos: resultados, naoEncontrados });
    } catch (e) {
        res.status(500).json({ ok: false, error: e.message });
    }
});

// ---------------------------------------------------------------------------
// TRAVA-ZERO DO ESTOQUE (correção 07/2026)
// De 03/04/2026 (criação do estoque local, commit 6a7c16e8) até 31/07/2026 o
// ajuste manual travava o saldo em zero (Math.max(0, ...)); entre 03/04 e
// 14/04 (fe7a8d32) as saídas de pedido também. O lançamento ficava gravado no
// histórico com estoqueDepois segurado no zero, mas a diferença nunca saía do
// saldo — o estoque ficou MAIOR do que o real nesses produtos.
//
// Detecção exata, sem depender de data: toda movimentação grava estoqueAntes e
// estoqueDepois, e depois deveria ser antes ± quantidade. Quando não bate, a
// diferença é exatamente o que a trava engoliu (nenhum outro fluxo grava
// antes/depois inconsistente — conferido em todos os call sites em 07/2026).
// Um INVENTARIO (contagem física zera a discussão: o saldo vira o contado) ou
// uma correção já aplicada por esta rotina ([correcao-trava-zero]) descartam
// tudo que veio antes — só conta o engolido DEPOIS do último desses marcos.

const TAG_CORRECAO_TRAVA_ZERO = '[correcao-trava-zero]';

async function analisarTravaZeroEstoque() {
    const movs = await prisma.movimentacaoEstoque.findMany({
        orderBy: { createdAt: 'asc' },
        select: {
            id: true, produtoId: true, tipo: true, quantidade: true, motivo: true,
            observacao: true, estoqueAntes: true, estoqueDepois: true, createdAt: true
        }
    });

    const porProduto = new Map();
    for (const mv of movs) {
        let st = porProduto.get(mv.produtoId);
        if (!st) { st = { lancamentos: [], ultimoMarco: null }; porProduto.set(mv.produtoId, st); }

        // Marco de reset: inventário físico ou correção anterior desta rotina
        if (mv.motivo === 'INVENTARIO' || (mv.observacao || '').includes(TAG_CORRECAO_TRAVA_ZERO)) {
            st.lancamentos = [];
            st.ultimoMarco = { motivo: mv.motivo, data: mv.createdAt };
            continue;
        }

        const q = parseFloat(mv.quantidade || 0);
        const antes = parseFloat(mv.estoqueAntes || 0);
        const depois = parseFloat(mv.estoqueDepois || 0);
        const esperado = mv.tipo === 'ENTRADA' ? antes + q : antes - q;
        const engolido = Math.round((depois - esperado) * 1000) / 1000;
        if (Math.abs(engolido) < 0.001) continue;

        st.lancamentos.push({
            movId: mv.id, data: mv.createdAt, tipo: mv.tipo, motivo: mv.motivo,
            observacao: mv.observacao, quantidade: q,
            estoqueAntes: antes, estoqueDepois: depois, engolido
        });
    }

    const afetados = [];
    for (const [produtoId, st] of porProduto) {
        if (st.lancamentos.length === 0) continue;
        const engolido = Math.round(st.lancamentos.reduce((s, l) => s + l.engolido, 0) * 1000) / 1000;
        if (Math.abs(engolido) < 0.001) continue;
        afetados.push({ produtoId, engolido, ultimoMarco: st.ultimoMarco, lancamentos: st.lancamentos });
    }
    if (afetados.length === 0) return [];

    const produtos = await prisma.produto.findMany({
        where: { id: { in: afetados.map(a => a.produtoId) } },
        select: {
            id: true, codigo: true, nome: true, unidade: true, categoria: true,
            ativo: true, estoqueTotal: true, estoqueReservado: true, estoqueDisponivel: true
        }
    });
    const pMap = new Map(produtos.map(p => [p.id, p]));

    return afetados.map(a => {
        const p = pMap.get(a.produtoId);
        const saldoAtual = parseFloat(p?.estoqueTotal || 0);
        const saldoCorrigido = Math.round((saldoAtual - a.engolido) * 1000) / 1000;
        return {
            produtoId: a.produtoId,
            codigo: p?.codigo || null,
            nome: p?.nome || '(produto não encontrado)',
            unidade: p?.unidade || 'un',
            categoria: p?.categoria || null,
            ativo: p?.ativo ?? null,
            saldoAtual,
            engolido: a.engolido,
            saldoCorrigido,
            ficaNegativo: saldoCorrigido < 0,
            ultimoMarco: a.ultimoMarco,
            lancamentos: a.lancamentos
        };
    }).sort((x, y) => y.engolido - x.engolido);
}

// GET /api/admin-exec/estoque-trava-zero
// Relatório: produtos cujo saldo ficou inflado pela trava do zero, com cada
// lançamento engolido (data, motivo, quanto), saldo atual e saldo corrigido
// proposto (pode ficar negativo — é o esperado para venda autorizada sem saldo).
// Só leitura, não mexe em nada.
router.get('/estoque-trava-zero', async (req, res) => {
    try {
        const produtos = await analisarTravaZeroEstoque();
        res.json({
            ok: true,
            produtosAfetados: produtos.length,
            totalEngolido: Math.round(produtos.reduce((s, p) => s + p.engolido, 0) * 1000) / 1000,
            comoCorrigir: 'POST /api/admin-exec/estoque-trava-zero/corrigir com body {"todos":true} ou {"produtoIds":["id1","id2"]}',
            produtos
        });
    } catch (e) {
        console.error('[admin-exec] estoque-trava-zero:', e.message);
        res.status(500).json({ ok: false, error: e.message });
    }
});

// POST /api/admin-exec/estoque-trava-zero/corrigir
// Aplica a correção: para cada produto, registra UMA saída AJUSTE_MANUAL com o
// total engolido (marcada com [correcao-trava-zero]) e atualiza o saldo — que
// pode ficar negativo. Idempotente: a marca vira "marco" na análise, então
// rodar de novo encontra 0 e não mexe. Uma transação curta por produto (banco
// compartilhado lento); se parar no meio, rodar de novo continua de onde parou.
// Body: { todos: true } ou { produtoIds: [...] }
router.post('/estoque-trava-zero/corrigir', async (req, res) => {
    try {
        const { todos, produtoIds } = req.body || {};
        if (todos !== true && !Array.isArray(produtoIds)) {
            return res.status(400).json({ error: 'Envie { "todos": true } ou { "produtoIds": ["..."] }.' });
        }

        const analise = await analisarTravaZeroEstoque();
        const alvo = todos === true ? analise : analise.filter(p => produtoIds.includes(p.produtoId));

        const aplicadas = [];
        const falhas = [];
        for (const p of alvo) {
            if (p.engolido <= 0) {
                // Trava só segura o saldo pra CIMA — engolido negativo indica algo fora do padrão
                falhas.push({ produtoId: p.produtoId, nome: p.nome, erro: `Engolido não positivo (${p.engolido}) — conferir manualmente.` });
                continue;
            }
            try {
                const r = await prisma.$transaction(async (tx) => {
                    const atual = await tx.produto.findUnique({
                        where: { id: p.produtoId },
                        select: { estoqueTotal: true }
                    });
                    const antes = parseFloat(atual?.estoqueTotal || 0);
                    const depois = Math.round((antes - p.engolido) * 1000) / 1000;

                    await tx.produto.update({
                        where: { id: p.produtoId },
                        data: { estoqueTotal: depois, estoqueDisponivel: depois }
                    });

                    await tx.movimentacaoEstoque.create({
                        data: {
                            produtoId: p.produtoId,
                            tipo: 'SAIDA',
                            quantidade: p.engolido,
                            motivo: 'AJUSTE_MANUAL',
                            observacao: `${TAG_CORRECAO_TRAVA_ZERO} Correção de ${p.lancamentos.length} lançamento(s) que a trava do zero engoliu (bug 03/04–31/07/2026)`,
                            estoqueAntes: antes,
                            estoqueDepois: depois,
                            sincCA: false,
                            erroCA: null
                        }
                    });

                    await estoqueService.recalcularEstoqueProduto(p.produtoId, tx);
                    return { antes, depois };
                }, { timeout: 20000, maxWait: 10000 });

                aplicadas.push({
                    produtoId: p.produtoId, codigo: p.codigo, nome: p.nome,
                    engolido: p.engolido, saldoAntes: r.antes, saldoDepois: r.depois
                });
            } catch (errItem) {
                console.error(`[admin-exec] estoque-trava-zero/corrigir — falha em ${p.nome}:`, errItem.message);
                falhas.push({ produtoId: p.produtoId, nome: p.nome, erro: errItem.message });
            }
        }

        console.log(`[admin-exec] estoque-trava-zero/corrigir: ${aplicadas.length} produto(s) corrigido(s), ${falhas.length} falha(s).`);
        res.json({ ok: falhas.length === 0, corrigidos: aplicadas.length, aplicadas, falhas });
    } catch (e) {
        console.error('[admin-exec] estoque-trava-zero/corrigir:', e.message);
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-embarque-disponiveis?ate=YYYY-MM-DD
// Só leitura. Lista as "notas" (pedidos) que estão livres para entrar num embarque
// com data de entrega ATÉ a data informada (padrão: ontem, fuso SP) — mesma regra
// da tela Expedição → Nova Carga (GET /api/embarques/pedidos-disponiveis):
// sem embarque, fora do Kanban de Delivery, e FATURADO / especial ENVIAR / bonificação ENVIAR.
router.get('/diag-embarque-disponiveis', async (req, res) => {
    try {
        const ate = String(req.query.ate || '').match(/^\d{4}-\d{2}-\d{2}$/)
            ? String(req.query.ate)
            : new Date(Date.now() - 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
        const limite = new Date(ate + 'T23:59:59-03:00');

        const noDelivery = await prisma.deliveryStatus.findMany({ select: { pedidoId: true } });
        const idsNoDelivery = noDelivery.map(d => d.pedidoId);

        const pedidos = await prisma.pedido.findMany({
            where: {
                embarqueId: null,
                dataVenda: { lte: limite },
                // Mesmos filtros da tela (embarques.js): cancelado/devolvido não entra em carga
                cancelado: false,
                devolucaoFinalizada: false,
                statusEnvio: { not: 'EXCLUIDO' },
                ...(idsNoDelivery.length > 0 ? { id: { notIn: idsNoDelivery } } : {}),
                OR: [
                    { situacaoCA: 'FATURADO' },
                    { especial: true, statusEnvio: 'ENVIAR' },
                    { bonificacao: true, statusEnvio: 'ENVIAR' }
                ]
            },
            orderBy: { dataVenda: 'asc' },
            select: {
                id: true, numero: true, dataVenda: true, createdAt: true,
                especial: true, bonificacao: true, cancelado: true,
                situacaoCA: true, statusEnvio: true, statusEntrega: true,
                nfeNumero: true, nfeChave: true,
                cliente: { select: { Nome: true, NomeFantasia: true, End_Cidade: true } },
                vendedor: { select: { nome: true } },
                itens: { select: { quantidade: true, valor: true } },
                notasFiscaisApp: {
                    where: { status: 'AUTORIZADO', tipo: 'VENDA' },
                    select: { numero: true, serie: true, criadoEm: true }
                }
            }
        });

        const hojeSP = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
        const lista = pedidos.map(p => {
            const data = p.dataVenda?.toISOString?.().slice(0, 10) || null;
            const total = p.itens.reduce((s, i) => s + Number(i.quantidade) * Number(i.valor), 0);
            const nfApp = p.notasFiscaisApp[0];
            return {
                id: p.id,
                numero: p.numero,
                nota: nfApp?.numero || p.nfeNumero || null,
                origemNota: nfApp ? 'APP' : (p.nfeNumero ? 'CA' : null),
                dataEntrega: data,
                diasParado: data ? Math.round((new Date(hojeSP) - new Date(data)) / 86400000) : null,
                cliente: p.cliente?.NomeFantasia || p.cliente?.Nome || '—',
                cidade: p.cliente?.End_Cidade || '—',
                vendedor: p.vendedor?.nome || '—',
                tipo: p.especial ? 'ESPECIAL' : p.bonificacao ? 'BONIFICACAO' : 'NORMAL',
                situacaoCA: p.situacaoCA,
                statusEnvio: p.statusEnvio,
                statusEntrega: p.statusEntrega,
                cancelado: p.cancelado,
                itens: p.itens.length,
                valorTotal: Math.round(total * 100) / 100
            };
        });

        const porData = {};
        for (const p of lista) {
            const k = p.dataEntrega || '(sem data)';
            if (!porData[k]) porData[k] = { qtd: 0, valor: 0 };
            porData[k].qtd++;
            porData[k].valor = Math.round((porData[k].valor + p.valorTotal) * 100) / 100;
        }

        // Quem a trava nova está segurando (deveria aparecer na tela antes do fix)
        const barrados = await prisma.pedido.findMany({
            where: {
                embarqueId: null,
                dataVenda: { lte: limite },
                OR: [
                    { cancelado: true },
                    { devolucaoFinalizada: true },
                    { statusEnvio: 'EXCLUIDO' }
                ],
                AND: [{
                    OR: [
                        { situacaoCA: 'FATURADO' },
                        { especial: true, statusEnvio: 'ENVIAR' },
                        { bonificacao: true, statusEnvio: 'ENVIAR' }
                    ]
                }]
            },
            select: {
                numero: true, dataVenda: true, especial: true, bonificacao: true,
                cancelado: true, devolucaoFinalizada: true, statusEnvio: true,
                motivoCancelamento: true, cliente: { select: { Nome: true, NomeFantasia: true } }
            },
            orderBy: { dataVenda: 'asc' }
        });

        res.json({
            ok: true,
            ate,
            total: lista.length,
            valorTotal: Math.round(lista.reduce((s, p) => s + p.valorTotal, 0) * 100) / 100,
            canceladosNaLista: lista.filter(p => p.cancelado).length,
            barradosPelaTrava: barrados.map(b => ({
                pedido: `${b.bonificacao ? 'BN#' : b.especial ? 'ZZ#' : '#'}${b.numero}`,
                data: b.dataVenda?.toISOString?.().slice(0, 10) || null,
                cliente: b.cliente?.NomeFantasia || b.cliente?.Nome || '—',
                motivo: b.cancelado ? `cancelado (${b.motivoCancelamento || 'sem motivo'})`
                    : b.devolucaoFinalizada ? 'devolvido' : 'excluído'
            })),
            porTipo: {
                NORMAL: lista.filter(p => p.tipo === 'NORMAL').length,
                ESPECIAL: lista.filter(p => p.tipo === 'ESPECIAL').length,
                BONIFICACAO: lista.filter(p => p.tipo === 'BONIFICACAO').length
            },
            porData,
            pedidos: lista
        });
    } catch (e) {
        console.error('[admin-exec] diag-embarque-disponiveis:', e.message);
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-embarque-historico?ate=YYYY-MM-DD
// Só leitura. Para cada nota livre de embarque (mesma regra do diag acima), mostra
// o histórico completo: devoluções, cancelamento, NF-e do app (qualquer status),
// entrega/conferência de caixa e o Contas a Receber com as parcelas e as baixas
// (forma, data, quem baixou, estorno). Serve para saber por que a nota ficou parada.
router.get('/diag-embarque-historico', async (req, res) => {
    try {
        const ate = String(req.query.ate || '').match(/^\d{4}-\d{2}-\d{2}$/)
            ? String(req.query.ate)
            : new Date(Date.now() - 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
        const limite = new Date(ate + 'T23:59:59-03:00');

        const noDelivery = await prisma.deliveryStatus.findMany({ select: { pedidoId: true } });
        const idsNoDelivery = noDelivery.map(d => d.pedidoId);

        const pedidos = await prisma.pedido.findMany({
            where: {
                embarqueId: null,
                dataVenda: { lte: limite },
                ...(idsNoDelivery.length > 0 ? { id: { notIn: idsNoDelivery } } : {}),
                OR: [
                    { situacaoCA: 'FATURADO' },
                    { especial: true, statusEnvio: 'ENVIAR' },
                    { bonificacao: true, statusEnvio: 'ENVIAR' }
                ]
            },
            orderBy: { dataVenda: 'asc' },
            select: {
                id: true, numero: true, dataVenda: true, createdAt: true,
                especial: true, bonificacao: true,
                cancelado: true, canceladoEm: true, canceladoPorNome: true, motivoCancelamento: true,
                situacaoCA: true, statusEnvio: true, statusEntrega: true, dataEntrega: true,
                devolucaoFinalizada: true, motivoDevolucao: true, observacaoEntrega: true,
                baixaCaRealizada: true, baixaCaValor: true, baixaCaEm: true,
                nfeNumero: true, nfeChave: true,
                cliente: { select: { Nome: true, NomeFantasia: true } },
                vendedor: { select: { nome: true } },
                itens: { select: { quantidade: true, valor: true } },
                notasFiscaisApp: {
                    select: { numero: true, serie: true, tipo: true, status: true, ambiente: true, criadoEm: true, mensagemSefaz: true },
                    orderBy: { criadoEm: 'asc' }
                },
                devolucoes: {
                    select: {
                        numero: true, tipo: true, escopo: true, status: true, motivo: true,
                        valorTotal: true, dataDevolucao: true, notaDevolucaoCA: true
                    },
                    orderBy: { dataDevolucao: 'asc' }
                },
                itensDevolvidos: { select: { quantidade: true, valorBaseItem: true } },
                pagamentosReais: { select: { formaPagamentoNome: true, valor: true, createdAt: true } },
                caixaConferencias: { select: { conferido: true, conferidoEm: true, conferidoPor: true } },
                contaReceber: {
                    select: {
                        id: true, origem: true, status: true, valorTotal: true, observacao: true, createdAt: true,
                        parcelas: {
                            orderBy: { numeroParcela: 'asc' },
                            select: {
                                numeroParcela: true, valor: true, dataVencimento: true, status: true,
                                dataPagamento: true, valorPago: true, valorDescontoTotal: true,
                                formaPagamento: true, observacao: true,
                                baixadoPor: { select: { nome: true } },
                                pagamentos: {
                                    orderBy: { dataPagamento: 'asc' },
                                    select: {
                                        valorRecebido: true, valorDesconto: true, motivoDesconto: true,
                                        formaPagamento: true, dataPagamento: true, estornado: true, estornadoEm: true,
                                        registradoPor: { select: { nome: true } }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        });

        const d10 = (v) => v?.toISOString?.().slice(0, 10) || null;
        const n2 = (v) => v == null ? null : Math.round(Number(v) * 100) / 100;

        const lista = pedidos.map(p => {
            const nfVenda = p.notasFiscaisApp.filter(n => n.tipo === 'VENDA');
            const nfAutorizada = nfVenda.find(n => n.status === 'AUTORIZADO');
            const cr = p.contaReceber;
            const parcelas = cr?.parcelas || [];
            const totalPago = parcelas.reduce((s, x) => s + Number(x.valorPago || 0), 0);
            const totalDesconto = parcelas.reduce((s, x) => s + Number(x.valorDescontoTotal || 0), 0);

            return {
                pedido: p.numero,
                dataEntrega: d10(p.dataVenda),
                cliente: p.cliente?.NomeFantasia || p.cliente?.Nome || '—',
                vendedor: p.vendedor?.nome || '—',
                valorPedido: n2(p.itens.reduce((s, i) => s + Number(i.quantidade) * Number(i.valor), 0)),
                nota: nfAutorizada?.numero || p.nfeNumero || null,
                origemNota: nfAutorizada ? 'APP' : (p.nfeNumero ? 'CA' : null),

                cancelamento: p.cancelado
                    ? { cancelado: true, em: d10(p.canceladoEm), por: p.canceladoPorNome, motivo: p.motivoCancelamento }
                    : { cancelado: false },

                nfeApp: p.notasFiscaisApp.map(n => ({
                    tipo: n.tipo, status: n.status, numero: n.numero, serie: n.serie,
                    ambiente: n.ambiente, em: d10(n.criadoEm), msg: n.mensagemSefaz?.slice(0, 120) || null
                })),

                devolucoes: p.devolucoes.map(dv => ({
                    numero: dv.numero, tipo: dv.tipo, escopo: dv.escopo, status: dv.status,
                    valor: n2(dv.valorTotal), em: d10(dv.dataDevolucao),
                    notaDevolucaoCA: dv.notaDevolucaoCA, motivo: dv.motivo?.slice(0, 120) || null
                })),
                devolucaoFinalizada: p.devolucaoFinalizada,
                itensDevolvidosNaEntrega: p.itensDevolvidos.length,
                motivoDevolucao: p.motivoDevolucao?.slice(0, 120) || null,

                entrega: {
                    status: p.statusEntrega,
                    em: d10(p.dataEntrega),
                    observacao: p.observacaoEntrega?.slice(0, 120) || null,
                    pagamentosNaEntrega: p.pagamentosReais.map(x => ({ forma: x.formaPagamentoNome, valor: n2(x.valor), em: d10(x.createdAt) })),
                    conferidoNoCaixa: p.caixaConferencias.some(c => c.conferido),
                    baixaCaRealizada: p.baixaCaRealizada,
                    baixaCaValor: n2(p.baixaCaValor),
                    baixaCaEm: d10(p.baixaCaEm)
                },

                contaReceber: cr ? {
                    origem: cr.origem,
                    status: cr.status,
                    valorTotal: n2(cr.valorTotal),
                    criadaEm: d10(cr.createdAt),
                    observacao: cr.observacao?.slice(0, 160) || null,
                    totalPago: n2(totalPago),
                    totalDesconto: n2(totalDesconto),
                    saldoAberto: n2(Number(cr.valorTotal) - totalPago - totalDesconto),
                    parcelas: parcelas.map(x => ({
                        n: x.numeroParcela,
                        valor: n2(x.valor),
                        vencimento: d10(x.dataVencimento),
                        status: x.status,
                        pagoEm: d10(x.dataPagamento),
                        valorPago: n2(x.valorPago),
                        desconto: n2(x.valorDescontoTotal),
                        forma: x.formaPagamento,
                        baixadoPor: x.baixadoPor?.nome || null,
                        observacao: x.observacao?.slice(0, 120) || null,
                        baixas: x.pagamentos.map(g => ({
                            valor: n2(g.valorRecebido), desconto: n2(g.valorDesconto), motivoDesconto: g.motivoDesconto,
                            forma: g.formaPagamento, em: d10(g.dataPagamento),
                            por: g.registradoPor?.nome || null,
                            estornado: g.estornado, estornadoEm: d10(g.estornadoEm)
                        }))
                    }))
                } : null
            };
        });

        res.json({
            ok: true,
            ate,
            total: lista.length,
            resumo: {
                comDevolucao: lista.filter(x => x.devolucoes.length > 0).length,
                canceladas: lista.filter(x => x.cancelamento.cancelado).length,
                comNfeCancelada: lista.filter(x => x.nfeApp.some(n => n.status === 'CANCELADO')).length,
                jaEntregues: lista.filter(x => x.entrega.status !== 'PENDENTE').length,
                semContaReceber: lista.filter(x => !x.contaReceber).length,
                contaQuitada: lista.filter(x => x.contaReceber?.status === 'QUITADO').length,
                contaParcial: lista.filter(x => x.contaReceber?.status === 'PARCIAL').length,
                contaAberta: lista.filter(x => x.contaReceber?.status === 'ABERTO').length,
                contaCancelada: lista.filter(x => x.contaReceber?.status === 'CANCELADO').length
            },
            notas: lista
        });
    } catch (e) {
        console.error('[admin-exec] diag-embarque-historico:', e.message);
        res.status(500).json({ ok: false, error: e.message });
    }
});

// ── GET /diag-baixas-origem?dias=90 — por qual CAMINHO cada baixa de contas a receber entrou ──
// Responde "está sendo baixado sem receber?": separa o que veio de caminho com lastro
// (conciliação bancária, caixa/rota, Asaas, sync do CA) do que foi digitado na mão na tela
// de Contas a Receber — e, dentro da mão, quanto é dinheiro, quem baixou e o que nunca
// apareceu no extrato. Só leitura.
router.get('/diag-baixas-origem', async (req, res) => {
    try {
        const dias = Math.min(400, Math.max(1, parseInt(req.query.dias) || 90));
        const desde = new Date(Date.now() - dias * 24 * 60 * 60 * 1000);

        const pagamentos = await prisma.pagamentoParcela.findMany({
            where: { dataPagamento: { gte: desde } },
            select: {
                id: true, valorRecebido: true, valorDesconto: true, formaPagamento: true, origem: true,
                contaFinanceiraCaId: true, dataPagamento: true, observacao: true, estornado: true,
                confirmado: true,
                registradoPor: { select: { id: true, nome: true } },
                parcela: {
                    select: {
                        id: true, numeroParcela: true,
                        contaReceber: {
                            select: {
                                pedido: { select: { numero: true, statusEntrega: true, dataEntrega: true, especial: true } },
                                cliente: { select: { NomeFantasia: true, Nome: true } }
                            }
                        }
                    }
                }
            },
            orderBy: { dataPagamento: 'desc' }
        });

        // Lastro bancário: o pagamento aparece amarrado a um lançamento do extrato (1↔1 ou em grupo)
        const ids = pagamentos.map(p => p.id);
        const conciliados = new Set();
        for (let i = 0; i < ids.length; i += 500) {
            const fatia = ids.slice(i, i + 500);
            const [diretos, emGrupo] = await Promise.all([
                prisma.extratoLancamento.findMany({ where: { pagamentoParcelaId: { in: fatia } }, select: { pagamentoParcelaId: true } }),
                prisma.conciliacaoGrupoItem.findMany({ where: { pagamentoParcelaId: { in: fatia } }, select: { pagamentoParcelaId: true } })
            ]);
            diretos.forEach(d => conciliados.add(d.pagamentoParcelaId));
            emGrupo.forEach(g => conciliados.add(g.pagamentoParcelaId));
        }

        // Caminho de origem — PONTO ÚNICO extraído para services/pagamentoOrigemService.js
        // (09/2026, reusado pelo retroativo "Pix comum/cartão SEM banco" — ver
        // POST/GET /admin-exec/reverter-baixas-sem-banco).
        const classificar = classificarOrigemPagamento;
        const ehDinheiro = ehDinheiroPagamento;
        const r2 = (n) => Math.round(n * 100) / 100;

        const porOrigem = {};
        const porPessoa = {};
        const semLastro = [];
        const vindasDoCA = []; // baixa feita DENTRO do Conta Azul e só copiada pelo app
        // Title quitado sem a mercadoria ter sido entregue: entrega ainda PENDENTE ou
        // DEVOLVIDA. É o padrão que mais chama atenção — cobrança some da tela do cliente
        // sem a venda ter se concretizado. Conta ESPECIAL sem pedido não entra (não tem entrega).
        const semEntrega = [];
        const porStatusEntrega = {};

        for (const p of pagamentos) {
            if (p.estornado) continue;
            const origem = classificar(p);
            const valor = Number(p.valorRecebido);
            const o = porOrigem[origem] || (porOrigem[origem] = { baixas: 0, valor: 0, dinheiro: 0, semContaFinanceira: 0, semLastroBancario: 0, aguardandoConciliacao: 0, valorAguardando: 0, formas: {} });
            o.baixas++;
            o.valor = r2(o.valor + valor);
            if (ehDinheiro(p.formaPagamento)) o.dinheiro = r2(o.dinheiro + valor);
            if (!p.contaFinanceiraCaId) o.semContaFinanceira++;
            if (!conciliados.has(p.id)) o.semLastroBancario++;
            // Pix comum/cartão informado no Caixa (09/2026) — visível aqui, não escondido;
            // só não é somado como "confirmado" (é exatamente o que esta rota já checava
            // olhando `semContaFinanceira`, agora com a coluna de verdade).
            if (p.confirmado === false) { o.aguardandoConciliacao++; o.valorAguardando = r2(o.valorAguardando + valor); }
            const f = p.formaPagamento || 'N/I';
            o.formas[f] = r2((o.formas[f] || 0) + valor);

            const ped = p.parcela?.contaReceber?.pedido;
            const statusEntrega = ped ? (ped.statusEntrega || 'PENDENTE') : 'SEM_PEDIDO';
            if (valor > 0) {
                const se = porStatusEntrega[statusEntrega] || (porStatusEntrega[statusEntrega] = { baixas: 0, valor: 0 });
                se.baixas++;
                se.valor = r2(se.valor + valor);
                if (ped && (statusEntrega === 'PENDENTE' || statusEntrega === 'DEVOLVIDO')) {
                    semEntrega.push({
                        data: p.dataPagamento.toISOString().slice(0, 10),
                        statusEntrega,
                        origem,
                        cliente: p.parcela?.contaReceber?.cliente?.NomeFantasia || p.parcela?.contaReceber?.cliente?.Nome || 'N/I',
                        pedido: ped.numero,
                        especial: ped.especial,
                        parcela: p.parcela?.numeroParcela || null,
                        valor: r2(valor),
                        forma: p.formaPagamento || 'N/I',
                        baixadoPor: p.registradoPor?.nome || 'N/I',
                        temLastroNoExtrato: conciliados.has(p.id)
                    });
                }
            }

            if ((origem === 'SYNC_CA' || origem === 'CA_EXTRATO') && valor > 0) {
                vindasDoCA.push({
                    data: p.dataPagamento.toISOString().slice(0, 10),
                    origem,
                    cliente: p.parcela?.contaReceber?.cliente?.NomeFantasia || p.parcela?.contaReceber?.cliente?.Nome || 'N/I',
                    pedido: p.parcela?.contaReceber?.pedido?.numero || null,
                    valor: r2(valor),
                    forma: p.formaPagamento || 'N/I'
                });
            }

            if (origem !== 'MANUAL_CONTAS_RECEBER') continue;

            const nome = p.registradoPor?.nome || 'N/I';
            const q = porPessoa[nome] || (porPessoa[nome] = { baixas: 0, valor: 0, dinheiro: 0, semContaFinanceira: 0, semLastroBancario: 0, formas: {} });
            q.baixas++;
            q.valor = r2(q.valor + valor);
            if (ehDinheiro(p.formaPagamento)) q.dinheiro = r2(q.dinheiro + valor);
            if (!p.contaFinanceiraCaId) q.semContaFinanceira++;
            if (!conciliados.has(p.id)) q.semLastroBancario++;
            q.formas[f] = r2((q.formas[f] || 0) + valor);

            // O que preocupa: baixa na mão, sem dinheiro conferido no extrato
            if (!conciliados.has(p.id) && valor > 0) {
                semLastro.push({
                    data: p.dataPagamento.toISOString().slice(0, 10),
                    cliente: p.parcela?.contaReceber?.cliente?.NomeFantasia || p.parcela?.contaReceber?.cliente?.Nome || 'N/I',
                    pedido: p.parcela?.contaReceber?.pedido?.numero || null,
                    parcela: p.parcela?.numeroParcela || null,
                    valor: r2(valor),
                    forma: p.formaPagamento || 'N/I',
                    contaInformada: !!p.contaFinanceiraCaId,
                    confirmado: p.confirmado !== false,
                    baixadoPor: nome,
                    obs: (p.observacao || '').slice(0, 120) || null
                });
            }
        }

        const manual = porOrigem.MANUAL_CONTAS_RECEBER || { baixas: 0, valor: 0, dinheiro: 0, semLastroBancario: 0 };
        const totalValor = r2(Object.values(porOrigem).reduce((s, o) => s + o.valor, 0));

        res.json({
            ok: true,
            periodo: { dias, desde: desde.toISOString().slice(0, 10) },
            totalBaixas: pagamentos.filter(p => !p.estornado).length,
            totalValor,
            veredito: {
                valorNaMao: r2(manual.valor),
                percentualNaMao: totalValor > 0 ? Math.round((manual.valor / totalValor) * 1000) / 10 : 0,
                dinheiroNaMao: r2(manual.dinheiro),
                naMaoSemLastroBancario: manual.semLastroBancario
            },
            porOrigem,
            manualPorPessoa: porPessoa,
            manualSemLastro: {
                total: semLastro.length,
                valor: r2(semLastro.reduce((s, x) => s + x.valor, 0)),
                itens: semLastro.slice(0, 200)
            },
            // Quitado sem entrega concluída — a pergunta "sumiu da cobrança do cliente
            // sem a mercadoria ter ficado com ele?"
            porStatusEntrega,
            quitadoSemEntrega: {
                total: semEntrega.length,
                valor: r2(semEntrega.reduce((s, x) => s + x.valor, 0)),
                devolvidos: semEntrega.filter(x => x.statusEntrega === 'DEVOLVIDO').length,
                pendentes: semEntrega.filter(x => x.statusEntrega === 'PENDENTE').length,
                itens: semEntrega.sort((a, b) => b.data.localeCompare(a.data)).slice(0, 150)
            },
            // Baixa feita DENTRO do Conta Azul e só copiada para cá — não passa por caixa
            // nem por conciliação. O app não consegue impedir; serve para enxergar.
            vindasDoCA: {
                total: vindasDoCA.length,
                valor: r2(vindasDoCA.reduce((s, x) => s + x.valor, 0)),
                dinheiro: r2(vindasDoCA.filter(x => ehDinheiro(x.forma)).reduce((s, x) => s + x.valor, 0)),
                ultimas: vindasDoCA.sort((a, b) => b.data.localeCompare(a.data)).slice(0, 40)
            }
        });
    } catch (e) {
        console.error('[admin-exec] diag-baixas-origem:', e.message);
        res.status(500).json({ ok: false, error: e.message });
    }
});

// ═══════════════════════════════════════════════════════════════════
// RETROATIVO — "Pix comum/cartão SEM banco" (09/2026)
//
// Antes desta mudança, Pix comum/cartão quitavam no Caixa (conferência/especial/
// normal-local/rota) com `contaFinanceiraCaId: null` — o próprio código chamava isso
// de baixa "SEM banco". O dono determinou o fim disso: nenhuma baixa fica sem vínculo
// bancário real. Esta rota devolve ao estado "aguardando conciliação" (confirmado:false)
// as baixas antigas que quitaram assim, sem tocar em Dinheiro nem em nenhuma baixa que
// já tem conta financeira (essas continuam corretas como estão).
//
// GET  = dry-run, só leitura, devolve a lista + `mensagemWhatsApp` pronta pro dono revisar.
// POST = execução de verdade, recebendo os MESMOS ids do dry-run (nunca recalcula filtro
//        sozinho) — ver salvaguardas no comentário de cada rota abaixo.
// ═══════════════════════════════════════════════════════════════════

const r2Reversao = (n) => Math.round(Number(n || 0) * 100) / 100;

/** Candidatos: ledger SEM banco, nascido no Caixa (nunca Dinheiro), ainda não revertido. */
async function candidatosBaixasSemBanco(gte, lte) {
    const pagamentos = await prisma.pagamentoParcela.findMany({
        where: {
            estornado: false,
            confirmado: true, // já revertido (confirmado:false) não é candidato de novo — idempotência
            contaFinanceiraCaId: null,
            origem: { in: ['CAIXA_BAIXA_CA', 'CAIXA_ROTA'] },
            dataPagamento: { gte, lte }
        },
        select: {
            id: true, valorRecebido: true, formaPagamento: true, origem: true, dataPagamento: true,
            registradoPor: { select: { nome: true } },
            parcela: {
                select: {
                    id: true, numeroParcela: true, contaReceberId: true,
                    contaReceber: {
                        select: {
                            id: true, status: true,
                            cliente: { select: { NomeFantasia: true, Nome: true } },
                            pedido: { select: { numero: true, especial: true, idVendaContaAzul: true } }
                        }
                    }
                }
            }
        },
        orderBy: { dataPagamento: 'asc' }
    });
    // ehDinheiroPagamento por segurança extra: Dinheiro sempre teve conta (Caixinha) — se
    // aparecer aqui é outro problema (config faltando), fora do escopo deste retroativo.
    return pagamentos.filter(p => !ehDinheiroPagamento(p.formaPagamento)).map(p => ({
        id: p.id,
        data: p.dataPagamento.toISOString().slice(0, 10),
        valor: r2Reversao(Number(p.valorRecebido)),
        forma: p.formaPagamento || 'N/I',
        origem: p.origem,
        cliente: p.parcela?.contaReceber?.cliente?.NomeFantasia || p.parcela?.contaReceber?.cliente?.Nome || 'Cliente',
        pedido: p.parcela?.contaReceber?.pedido?.numero ?? null,
        especial: !!p.parcela?.contaReceber?.pedido?.especial,
        numeroParcela: p.parcela?.numeroParcela ?? null,
        parcelaId: p.parcela?.id || null,
        contaReceberId: p.parcela?.contaReceberId || null,
        statusContaAtual: p.parcela?.contaReceber?.status || null,
        baixadoPor: p.registradoPor?.nome || 'N/I',
        temVendaContaAzul: !!p.parcela?.contaReceber?.pedido?.idVendaContaAzul
    }));
}

/** Mensagem pronta pra WhatsApp — sem tabela, `*negrito*`, agrupada, com totais, resumida por cliente se >50 linhas. */
function mensagemWhatsAppReversao(candidatos, { executado }) {
    const totais = { quantidade: candidatos.length, valor: r2Reversao(candidatos.reduce((s, c) => s + c.valor, 0)) };
    const abertura = executado
        ? '⚠️ *Reversão de baixas SEM banco* — os títulos abaixo, que tinham quitado direto no Caixa com Pix comum/cartão sem conta financeira vinculada, foram *revertidos*: voltam a ficar em aberto até serem identificados na Conciliação Bancária.'
        : '⚠️ *Pix comum/cartão SEM banco* — os títulos abaixo quitaram no Caixa sem conta financeira vinculada (era assim que o sistema funcionava antes desta correção). Ao confirmar, eles voltam a ficar em aberto até serem identificados na Conciliação Bancária.\n\n*Revise a lista antes de aprovar a reversão.*';

    if (candidatos.length === 0) {
        return `${abertura}\n\nNenhum título encontrado no período informado.`;
    }

    const linhas = [];
    if (candidatos.length > 50) {
        // Resumido por cliente (nome, contagem, soma) — lista linha a linha ficaria gigante
        const porCliente = new Map();
        for (const c of candidatos) {
            const info = porCliente.get(c.cliente) || { contagem: 0, soma: 0 };
            info.contagem++;
            info.soma = r2Reversao(info.soma + c.valor);
            porCliente.set(c.cliente, info);
        }
        const ordenado = [...porCliente.entries()].sort((a, b) => b[1].soma - a[1].soma);
        linhas.push(`*Resumo por cliente* (${ordenado.length} clientes):`);
        for (const [cliente, info] of ordenado) {
            linhas.push(`• ${cliente} — ${info.contagem}x — R$ ${info.soma.toFixed(2)}`);
        }
    } else {
        // Agrupada por forma de pagamento
        const porForma = new Map();
        for (const c of candidatos) {
            if (!porForma.has(c.forma)) porForma.set(c.forma, []);
            porForma.get(c.forma).push(c);
        }
        for (const [forma, itens] of porForma) {
            linhas.push(`\n*${forma}* (${itens.length}):`);
            for (const it of itens) {
                const pedidoTxt = it.pedido ? `pedido #${it.pedido}` : 'especial';
                linhas.push(`• ${it.cliente} · ${pedidoTxt}/parcela ${it.numeroParcela} · R$ ${it.valor.toFixed(2)} · ${it.data}`);
            }
        }
    }

    const comVendaCA = candidatos.filter(c => c.temVendaContaAzul).length;
    const avisoCA = comVendaCA > 0
        ? `\n\n_${comVendaCA} título(s) têm venda espelhada no Conta Azul — vale conferir lá antes de aprovar (o app é só leitura do CA, mas a venda existe dos dois lados)._`
        : '';

    const fechamento = `\n\n*Total: ${totais.quantidade} título(s) — R$ ${totais.valor.toFixed(2)}*`;
    return `${abertura}\n${linhas.join('\n')}${fechamento}${avisoCA}`;
}

// ── GET /reverter-baixas-sem-banco?de=YYYY-MM-DD&ate=YYYY-MM-DD — DRY-RUN, só leitura ──
router.get('/reverter-baixas-sem-banco', async (req, res) => {
    try {
        const { de, ate } = req.query;
        if (!de || !ate || !/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ate)) {
            return res.status(400).json({ error: 'Informe ?de=YYYY-MM-DD&ate=YYYY-MM-DD.' });
        }
        const gte = new Date(`${de}T00:00:00-03:00`);
        const lte = new Date(`${ate}T23:59:59-03:00`);
        if (lte < gte) return res.status(400).json({ error: '"ate" não pode ser antes de "de".' });

        const candidatos = await candidatosBaixasSemBanco(gte, lte);
        const totais = { quantidade: candidatos.length, valor: r2Reversao(candidatos.reduce((s, c) => s + c.valor, 0)) };

        res.json({
            ok: true,
            periodo: { de, ate },
            totais,
            candidatos,
            mensagemWhatsApp: mensagemWhatsAppReversao(candidatos, { executado: false })
        });
    } catch (e) {
        console.error('[admin-exec] reverter-baixas-sem-banco (dry-run):', e.message);
        res.status(500).json({ ok: false, error: e.message });
    }
});

// ── POST /reverter-baixas-sem-banco — EXECUÇÃO, recebe os IDs exatos do dry-run ──
//
// Salvaguardas (plano aprovado 09/2026):
//  1. Dry-run sempre primeiro (GET acima) — o dono revisa a `mensagemWhatsApp` antes.
//  2. Esta rota SÓ aceita `ids` explícitos — nunca recalcula o filtro de data sozinha,
//     então não existe "reverter tudo de novo" por engano.
//  3. Idempotência: rodar duas vezes não reverte duas vezes — linha já `confirmado:false`
//     é pulada com aviso, não re-processada.
//  4. `DEVOLUCAO` e linha de "responsável" nunca entram (não são criadas por esta origem).
//  5. Erro de NF-e ou de rede nunca entra aqui — é só banco, dentro da transação.
router.post('/reverter-baixas-sem-banco', async (req, res) => {
    try {
        const { recalcularParcelaReceber } = require('../services/conciliacaoBancariaService');
        const { ids } = req.body;
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ error: 'Informe `ids` — os ids exatos devolvidos pelo dry-run (GET desta mesma rota).' });
        }
        if (ids.length > 500) {
            return res.status(400).json({ error: 'Máximo de 500 ids por execução — rode em lotes menores.' });
        }

        const linhas = await prisma.pagamentoParcela.findMany({
            where: { id: { in: [...new Set(ids)] } },
            select: {
                id: true, estornado: true, confirmado: true, contaFinanceiraCaId: true, origem: true,
                formaPagamento: true, valorRecebido: true, dataPagamento: true, parcelaId: true,
                registradoPor: { select: { nome: true } },
                parcela: {
                    select: {
                        id: true, numeroParcela: true, contaReceberId: true,
                        contaReceber: {
                            select: {
                                id: true, status: true,
                                cliente: { select: { NomeFantasia: true, Nome: true } },
                                pedido: { select: { numero: true, especial: true, idVendaContaAzul: true } }
                            }
                        }
                    }
                }
            }
        });
        const encontrados = new Set(linhas.map(l => l.id));
        const naoEncontrados = ids.filter(id => !encontrados.has(id));

        const revertidos = [];
        const puladosJaRevertido = [];
        const puladosForaDoEscopo = [];

        for (const l of linhas) {
            // Recusas — a linha não é (ou deixou de ser) candidata de verdade
            if (l.estornado) { puladosForaDoEscopo.push({ id: l.id, motivo: 'estornado' }); continue; }
            if (l.contaFinanceiraCaId) { puladosForaDoEscopo.push({ id: l.id, motivo: 'já tem conta financeira vinculada' }); continue; }
            if (!['CAIXA_BAIXA_CA', 'CAIXA_ROTA'].includes(l.origem)) { puladosForaDoEscopo.push({ id: l.id, motivo: `origem "${l.origem}" fora do escopo (só CAIXA_BAIXA_CA/CAIXA_ROTA)` }); continue; }
            if (ehDinheiroPagamento(l.formaPagamento)) { puladosForaDoEscopo.push({ id: l.id, motivo: 'é Dinheiro — nunca deveria ter entrado nesta lista' }); continue; }
            // Idempotência: já revertido numa execução anterior — não reverte de novo
            if (l.confirmado === false) { puladosJaRevertido.push(l.id); continue; }

            const cliente = l.parcela?.contaReceber?.cliente?.NomeFantasia || l.parcela?.contaReceber?.cliente?.Nome || 'Cliente';
            const pedido = l.parcela?.contaReceber?.pedido?.numero ?? null;

            await prisma.$transaction(async (tx) => {
                await tx.pagamentoParcela.update({ where: { id: l.id }, data: { confirmado: false } });
                // Mesma função que CONFIRMA um Pix aguardando na Conciliação — aqui faz o
                // caminho inverso: recompõe parcela/conta como se esta linha tivesse
                // nascido `confirmado:false` desde sempre (não soma mais em valorPago).
                await recalcularParcelaReceber(tx, l.parcelaId);
            }, { timeout: 20000, maxWait: 10000 });

            revertidos.push({
                id: l.id, cliente, pedido, especial: !!l.parcela?.contaReceber?.pedido?.especial,
                numeroParcela: l.parcela?.numeroParcela ?? null, valor: r2Reversao(Number(l.valorRecebido)),
                forma: l.formaPagamento || 'N/I', data: l.dataPagamento.toISOString().slice(0, 10),
                baixadoPor: l.registradoPor?.nome || 'N/I'
            });
        }

        const totais = { quantidade: revertidos.length, valor: r2Reversao(revertidos.reduce((s, c) => s + c.valor, 0)) };

        // Log FORA das transações individuais (auditLog não tem FK de vendedor — é o
        // registro certo para ação de admin-exec, sem sessão de usuário logado) — falha
        // no log nunca desfaz as reversões já efetivadas.
        if (revertidos.length > 0) {
            try {
                await prisma.auditLog.create({
                    data: {
                        acao: 'REVERTER_BAIXAS_SEM_BANCO',
                        entidade: 'PagamentoParcela',
                        entidadeId: revertidos.map(r => r.id).join(','),
                        detalhes: JSON.stringify({ totais, revertidos }),
                        usuarioId: 'admin-exec',
                        usuarioNome: 'Retroativo (admin-exec)'
                    }
                });
            } catch (logErr) {
                console.error('[admin-exec] reverter-baixas-sem-banco: falha no audit log (reversão já efetivada):', logErr.message);
            }
        }

        res.json({
            ok: true,
            totais,
            revertidos,
            puladosJaRevertido,
            puladosForaDoEscopo,
            naoEncontrados,
            mensagemWhatsApp: mensagemWhatsAppReversao(revertidos, { executado: true })
        });
    } catch (e) {
        console.error('[admin-exec] reverter-baixas-sem-banco (execução):', e.message);
        res.status(500).json({ ok: false, error: e.message });
    }
});

// ── GET /diag-pedido-financeiro/:numero — histórico completo do dinheiro de um pedido ──
// Para o caso "entrega devolvida mas conta quitada": mostra a entrega, as devoluções, cada
// parcela e CADA lançamento do ledger (quem registrou, por qual caminho, se foi estornado,
// se tem lastro no extrato). Só leitura.
router.get('/diag-pedido-financeiro/:numero', async (req, res) => {
    try {
        const numero = parseInt(String(req.params.numero).replace(/[^0-9]/g, ''), 10);
        if (!numero) return res.status(400).json({ ok: false, error: 'Informe o número do pedido.' });
        const pedido = await prisma.pedido.findFirst({
            where: { numero },
            select: {
                id: true, numero: true, especial: true, dataVenda: true,
                statusEntrega: true, dataEntrega: true, motivoDevolucao: true,
                statusEnvio: true, situacaoCA: true, idVendaContaAzul: true,
                devolucaoFinalizada: true, baixaCaRealizada: true, baixaCaValor: true, baixaCaEm: true,
                itens: { select: { quantidade: true, valor: true } },
                cliente: { select: { NomeFantasia: true, Nome: true } },
                vendedor: { select: { nome: true } },
                itensDevolvidos: { select: { quantidade: true, valorBaseItem: true, produto: { select: { nome: true } } } },
                devolucoes: {
                    select: {
                        numero: true, escopo: true, status: true, valorTotal: true, motivo: true,
                        dataDevolucao: true, notaDevolucaoCA: true,
                        registradoPor: { select: { nome: true } }
                    }
                },
                pagamentosReais: { select: { formaPagamentoNome: true, valor: true, escritorioResponsavel: true, vendedorResponsavelId: true } }
            }
        });
        if (!pedido) return res.status(404).json({ ok: false, error: `Pedido ${numero} não encontrado.` });

        const conta = await prisma.contaReceber.findFirst({
            where: { pedidoId: pedido.id },
            select: {
                id: true, status: true, valorTotal: true, origem: true, observacao: true,
                parcelas: {
                    orderBy: { numeroParcela: 'asc' },
                    select: {
                        id: true, numeroParcela: true, valor: true, dataVencimento: true, status: true,
                        valorPago: true, valorDescontoTotal: true, dataPagamento: true, formaPagamento: true,
                        contaFinanceiraCaId: true, observacao: true,
                        baixadoPor: { select: { nome: true } },
                        cobrancasAsaas: { select: { asaasPaymentId: true, tipo: true, status: true, valor: true, vencimento: true } },
                        pagamentos: {
                            orderBy: { createdAt: 'asc' },
                            select: {
                                id: true, valorRecebido: true, valorDesconto: true, motivoDesconto: true,
                                formaPagamento: true, contaFinanceiraCaId: true, confirmado: true,
                                dataPagamento: true, observacao: true, origem: true,
                                caixaDiarioId: true, estornado: true, estornadoEm: true, createdAt: true,
                                registradoPor: { select: { nome: true } },
                                estornadoPor: { select: { nome: true } }
                            }
                        }
                    }
                }
            }
        });

        // Lastro: algum lançamento do extrato aponta para estes pagamentos?
        const pagIds = (conta?.parcelas || []).flatMap(p => p.pagamentos.map(x => x.id));
        const comLastro = new Set();
        if (pagIds.length) {
            const [diretos, emGrupo] = await Promise.all([
                prisma.extratoLancamento.findMany({ where: { pagamentoParcelaId: { in: pagIds } }, select: { pagamentoParcelaId: true, descricao: true, data: true } }),
                prisma.conciliacaoGrupoItem.findMany({ where: { pagamentoParcelaId: { in: pagIds } }, select: { pagamentoParcelaId: true } })
            ]);
            diretos.forEach(d => comLastro.add(d.pagamentoParcelaId));
            emGrupo.forEach(g => comLastro.add(g.pagamentoParcelaId));
        }

        const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
        const parcelas = (conta?.parcelas || []).map(p => ({
            numero: p.numeroParcela,
            valor: r2(p.valor),
            vencimento: p.dataVencimento?.toISOString().slice(0, 10),
            status: p.status,
            valorPago: r2(p.valorPago),
            valorDesconto: r2(p.valorDescontoTotal),
            dataPagamento: p.dataPagamento?.toISOString().slice(0, 10) || null,
            formaPagamento: p.formaPagamento,
            baixadoPor: p.baixadoPor?.nome || null,
            observacao: p.observacao || null,
            // Boleto/PIX Asaas da parcela: PENDENTE depois de quitada = cliente ainda
            // consegue pagar (risco de recebimento em dobro).
            cobrancasAsaas: p.cobrancasAsaas.map(c => ({
                paymentId: c.asaasPaymentId, tipo: c.tipo, status: c.status,
                valor: r2(c.valor), vencimento: c.vencimento?.toISOString().slice(0, 10) || null
            })),
            lancamentos: p.pagamentos.map(x => ({
                data: x.dataPagamento?.toISOString().slice(0, 10),
                lancadoEm: x.createdAt?.toISOString().slice(0, 16).replace('T', ' '),
                recebido: r2(x.valorRecebido),
                desconto: r2(x.valorDesconto),
                motivoDesconto: x.motivoDesconto || null,
                forma: x.formaPagamento || null,
                origem: x.origem || '(antes do carimbo — ver observação)',
                porQuem: x.registradoPor?.nome || null,
                noCaixaDe: x.caixaDiarioId || null,
                banco: x.contaFinanceiraCaId || null,
                // Pix comum/cartão informado no Caixa (09/2026) fica visível aqui como
                // qualquer outra linha — só não conta em `valorPago` até confirmar.
                confirmado: x.confirmado !== false,
                temLastroNoExtrato: comLastro.has(x.id),
                estornado: x.estornado,
                estornadoPor: x.estornadoPor?.nome || null,
                observacao: x.observacao || null
            }))
        }));

        const recebidoTotal = r2(parcelas.reduce((s, p) => s + p.valorPago, 0));
        const descontoTotal = r2(parcelas.reduce((s, p) => s + p.valorDesconto, 0));
        const devolvidoTotal = r2((pedido.devolucoes || []).filter(d => d.status === 'ATIVA').reduce((s, d) => s + Number(d.valorTotal || 0), 0));

        res.json({
            ok: true,
            pedido: {
                numero: pedido.numero,
                cliente: pedido.cliente?.NomeFantasia || pedido.cliente?.Nome,
                vendedor: pedido.vendedor?.nome,
                dataVenda: pedido.dataVenda,
                valorTotal: r2(pedido.itens.reduce((t, i) => t + Number(i.quantidade) * Number(i.valor), 0)),
                baixaCa: pedido.baixaCaRealizada ? { valor: r2(pedido.baixaCaValor), em: pedido.baixaCaEm } : null,
                especial: pedido.especial,
                idVendaContaAzul: pedido.idVendaContaAzul,
                situacaoCA: pedido.situacaoCA,
                statusEnvio: pedido.statusEnvio
            },
            entrega: {
                status: pedido.statusEntrega,
                dataEntrega: pedido.dataEntrega,
                motivoDevolucao: pedido.motivoDevolucao,
                devolucaoFinalizada: pedido.devolucaoFinalizada,
                itensDevolvidos: pedido.itensDevolvidos.map(i => ({ produto: i.produto?.nome || null, qtd: Number(i.quantidade), valorBase: r2(i.valorBaseItem) })),
                pagamentosRegistradosNaEntrega: pedido.pagamentosReais.map(p => ({ forma: p.formaPagamentoNome, valor: r2(p.valor), escritorio: p.escritorioResponsavel, vendedorResp: p.vendedorResponsavelId }))
            },
            devolucoes: pedido.devolucoes.map(d => ({
                numero: d.numero, escopo: d.escopo, status: d.status, valor: r2(d.valorTotal),
                motivo: d.motivo, data: d.dataDevolucao, notaCA: d.notaDevolucaoCA,
                registradoPor: d.registradoPor?.nome || null
            })),
            conta: conta ? { status: conta.status, valorTotal: r2(conta.valorTotal), origem: conta.origem, observacao: conta.observacao || null } : null,
            parcelas,
            veredito: {
                recebidoTotal,
                descontoTotal,
                devolvidoAtivoTotal: devolvidoTotal,
                entregaDevolvida: pedido.statusEntrega === 'DEVOLVIDO',
                // O que acende a luz: mercadoria voltou, mas a conta foi quitada com
                // dinheiro (não com desconto de devolução) e sem lastro no extrato.
                quitadoComDinheiroMesmoDevolvido: pedido.statusEntrega === 'DEVOLVIDO' && recebidoTotal > 0,
                semLastroNoExtrato: parcelas.every(p => p.lancamentos.every(l => !l.temLastroNoExtrato))
            }
        });
    } catch (e) {
        console.error('[admin-exec] diag-pedido-financeiro:', e.message);
        res.status(500).json({ ok: false, error: e.message });
    }
});

// GET /api/admin-exec/diag-categorias-produto — lista categorias do CA com contagem
router.get('/diag-categorias-produto', async (req, res) => {
    try {
        const rows = await prisma.produto.groupBy({
            by: ['categoria'],
            _count: { _all: true },
        });
        const lista = rows
            .map(r => ({ categoria: r.categoria, total: r._count._all }))
            .sort((a, b) => b.total - a.total);
        return res.json({ ok: true, categorias: lista });
    } catch (err) {
        return res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/set-validade-produtos — seta validadeDias por categoria (CA)
// Body: { categorias: ["Produto Acabado","Revenda"], dias: 180 }
router.post('/set-validade-produtos', async (req, res) => {
    try {
        const { categorias, dias } = req.body;
        if (!Array.isArray(categorias) || !categorias.length)
            return res.status(400).json({ error: 'Informe categorias[].' });
        const n = parseInt(dias);
        if (!Number.isFinite(n) || n < 1)
            return res.status(400).json({ error: 'Informe dias >= 1.' });

        const r = await prisma.produto.updateMany({
            where: { categoria: { in: categorias } },
            data: { validadeDias: n },
        });
        return res.json({ ok: true, atualizados: r.count, categorias, dias: n });
    } catch (err) {
        console.error('[set-validade-produtos]', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// ═══════════════════════════════════════════════════════════════════
// CONTABILIDADE — FASE 0 (fundação): diagnóstico e backfill
// Objetivo: deixar os dados prontos para os relatórios contábeis —
// contas financeiras órfãs corrigidas (pré-requisito das FKs), categoria
// de despesa ligada por ID, datas de emissão/entrada preenchidas e
// forma de pagamento normalizada.
// ═══════════════════════════════════════════════════════════════════

// Tabelas que guardam contaFinanceiraCaId (coluna → tabela). Usado no diag e na correção.
const TABELAS_CONTA_FINANCEIRA = [
    { tabela: 'parcelas', coluna: 'conta_financeira_ca_id' },
    { tabela: 'pagamentos_parcela', coluna: 'conta_financeira_ca_id' },
    { tabela: 'contas_pagar', coluna: 'conta_financeira_ca_id' },
    { tabela: 'pagamentos_parcela_pagar', coluna: 'conta_financeira_ca_id' },
    { tabela: 'extrato_importacoes', coluna: 'conta_financeira_ca_id' },
    { tabela: 'extrato_lancamentos', coluna: 'conta_financeira_ca_id' },
    { tabela: 'conciliacao_grupos', coluna: 'conta_financeira_ca_id' },
    { tabela: 'ajustes_saldo_conta', coluna: 'conta_financeira_ca_id' },
    { tabela: 'transferencias_conta', coluna: 'conta_origem_id' },
    { tabela: 'transferencias_conta', coluna: 'conta_destino_id' },
];

// GET /api/admin-exec/contabilidade-diag-fase0
// Fotografia do que precisa de acerto. Não altera nada.
router.get('/contabilidade-diag-fase0', async (req, res) => {
    try {
        // 0) FKs de conta financeira já aplicadas no banco? (10 = deploy das FKs concluído)
        const fkRows = await prisma.$queryRawUnsafe(
            `SELECT COUNT(*)::int AS n FROM pg_constraint WHERE contype='f' AND confrelid='contas_financeiras'::regclass`);
        const fksContaFinanceira = fkRows[0]?.n ?? 0;

        // 1) Valores de conta financeira que não existem em contas_financeiras (órfãos)
        const orfaos = [];
        for (const { tabela, coluna } of TABELAS_CONTA_FINANCEIRA) {
            const rows = await prisma.$queryRawUnsafe(`
                SELECT t."${coluna}" AS valor, COUNT(*)::int AS qtd
                FROM "${tabela}" t
                WHERE t."${coluna}" IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM contas_financeiras cf WHERE cf.id = t."${coluna}")
                GROUP BY t."${coluna}" ORDER BY qtd DESC`);
            for (const r of rows) orfaos.push({ tabela, coluna, valor: r.valor, qtd: r.qtd });
        }

        // 2) Categorias usadas em contas/rateios/itens sem linha em categorias_despesa
        const categoriasSemLinha = await prisma.$queryRawUnsafe(`
            SELECT nome, SUM(qtd)::int AS qtd FROM (
                SELECT cp.categoria AS nome, COUNT(*)::int AS qtd FROM contas_pagar cp
                  WHERE cp.categoria IS NOT NULL AND cp.categoria NOT IN ('Vários','Sem categoria')
                    AND NOT EXISTS (SELECT 1 FROM categorias_despesa cd WHERE cd.nome = cp.categoria)
                  GROUP BY cp.categoria
                UNION ALL
                SELECT r.categoria, COUNT(*)::int FROM contas_pagar_rateio r
                  WHERE r.categoria IS NOT NULL
                    AND NOT EXISTS (SELECT 1 FROM categorias_despesa cd WHERE cd.nome = r.categoria)
                  GROUP BY r.categoria
                UNION ALL
                SELECT i.categoria, COUNT(*)::int FROM notas_entrada_itens i
                  WHERE i.categoria IS NOT NULL
                    AND NOT EXISTS (SELECT 1 FROM categorias_despesa cd WHERE cd.nome = i.categoria)
                  GROUP BY i.categoria
            ) u GROUP BY nome ORDER BY qtd DESC`);

        // 3) categoria_despesa_id ainda vazio (com categoria preenchida e resolvível)
        const [catContas, catRateios, catItens] = await Promise.all([
            prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM contas_pagar WHERE categoria IS NOT NULL AND categoria NOT IN ('Vários','Sem categoria') AND categoria_despesa_id IS NULL`),
            prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM contas_pagar_rateio WHERE categoria IS NOT NULL AND categoria_despesa_id IS NULL`),
            prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM notas_entrada_itens WHERE categoria IS NOT NULL AND categoria_despesa_id IS NULL`),
        ]);

        // 4) Datas faltando
        const [emissao, compet, entrada] = await Promise.all([
            prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM contas_pagar WHERE data_emissao IS NULL`),
            prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM contas_pagar WHERE competencia IS NULL`),
            prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM notas_entrada WHERE data_entrada IS NULL AND status IN ('CONFERIDA','VINCULADA','ENTRADA_REGISTRADA')`),
        ]);

        // 5) Forma de pagamento suja (valor colado / prefixo de condição / enum cru do CA)
        const REGEX_SUJA = `forma_pagamento ~* 'R\\$|à vista|a vista|a prazo' OR forma_pagamento ~ '^[A-Z][A-Z_]{3,}$'`;
        const [formasParcela, formasLedger] = await Promise.all([
            prisma.$queryRawUnsafe(`SELECT forma_pagamento AS forma, COUNT(*)::int AS qtd FROM parcelas WHERE ${REGEX_SUJA} GROUP BY forma_pagamento ORDER BY qtd DESC LIMIT 30`),
            prisma.$queryRawUnsafe(`SELECT forma_pagamento AS forma, COUNT(*)::int AS qtd FROM pagamentos_parcela WHERE ${REGEX_SUJA} GROUP BY forma_pagamento ORDER BY qtd DESC LIMIT 30`),
        ]);

        res.json({
            ok: true,
            fksContaFinanceira, // 10 = FKs no ar
            orfaosContaFinanceira: orfaos,
            totalOrfaos: orfaos.reduce((s, o) => s + o.qtd, 0),
            prontoParaFK: orfaos.length === 0,
            categoriasSemLinha,
            categoriaDespesaIdFaltando: {
                contasPagar: catContas[0].n, rateios: catRateios[0].n, itensNota: catItens[0].n
            },
            datasFaltando: {
                dataEmissaoContasPagar: emissao[0].n,
                competenciaContasPagar: compet[0].n,
                dataEntradaNotas: entrada[0].n
            },
            formasSujas: { parcelas: formasParcela, ledgerReceber: formasLedger }
        });
    } catch (err) {
        console.error('[contabilidade-diag-fase0]', err);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/contabilidade-backfill-fase0
// Preenche o histórico (idempotente — pode rodar quantas vezes precisar):
//   1. cria linhas de CategoriaDespesa que faltam (contas/rateios/itens)
//   2. liga categoria_despesa_id por nome nas 3 tabelas
//   3. contas_pagar.data_emissao: emissão da NF → competência → criado_em
//   4. contas_pagar.competencia nula ← data_emissao
//   5. notas_entrada.data_entrada: entrada_registrada_em → criação da conta gerada
//      → 1º vínculo de parcela → criado_em (só p/ notas que deram entrada)
//   6. normaliza forma_pagamento suja (parcelas + ledger receber)
// Body opcional: { dryRun: true } — só conta, não grava.
router.post('/contabilidade-backfill-fase0', async (req, res) => {
    const dryRun = !!req.body?.dryRun;
    const passos = {};
    try {
        const categoriaDespesaService = require('../services/categoriaDespesaService');
        const { normalizarFormaPagamento } = require('../utils/formaPagamentoUtil');

        // 1) Categorias que faltam
        const nomesFaltando = await prisma.$queryRawUnsafe(`
            SELECT DISTINCT nome FROM (
                SELECT categoria AS nome FROM contas_pagar WHERE categoria IS NOT NULL
                UNION SELECT categoria FROM contas_pagar_rateio WHERE categoria IS NOT NULL
                UNION SELECT categoria FROM notas_entrada_itens WHERE categoria IS NOT NULL
            ) u WHERE nome NOT IN ('Vários','Sem categoria')
              AND NOT EXISTS (SELECT 1 FROM categorias_despesa cd WHERE cd.nome = u.nome)`);
        passos.categoriasCriadas = nomesFaltando.length;
        if (!dryRun && nomesFaltando.length) {
            await categoriaDespesaService.garantirIds(nomesFaltando.map((r) => r.nome));
        }

        // 2) categoria_despesa_id por nome
        const sqlLigar = [
            `UPDATE contas_pagar cp SET categoria_despesa_id = cd.id FROM categorias_despesa cd
               WHERE cd.nome = cp.categoria AND cp.categoria_despesa_id IS NULL AND cp.categoria IS NOT NULL`,
            `UPDATE contas_pagar_rateio r SET categoria_despesa_id = cd.id FROM categorias_despesa cd
               WHERE cd.nome = r.categoria AND r.categoria_despesa_id IS NULL AND r.categoria IS NOT NULL`,
            `UPDATE notas_entrada_itens i SET categoria_despesa_id = cd.id FROM categorias_despesa cd
               WHERE cd.nome = i.categoria AND i.categoria_despesa_id IS NULL AND i.categoria IS NOT NULL`,
        ];
        passos.categoriaIdLigada = 0;
        if (!dryRun) for (const sql of sqlLigar) passos.categoriaIdLigada += await prisma.$executeRawUnsafe(sql);

        // 3+4) Datas das contas a pagar
        if (!dryRun) {
            passos.dataEmissaoDaNota = await prisma.$executeRawUnsafe(`
                UPDATE contas_pagar cp SET data_emissao = ne.emissao
                FROM notas_entrada ne WHERE ne.conta_pagar_id = cp.id
                  AND cp.data_emissao IS NULL AND ne.emissao IS NOT NULL`);
            passos.dataEmissaoDaCompetencia = await prisma.$executeRawUnsafe(`
                UPDATE contas_pagar SET data_emissao = competencia
                WHERE data_emissao IS NULL AND competencia IS NOT NULL`);
            passos.dataEmissaoDaCriacao = await prisma.$executeRawUnsafe(`
                UPDATE contas_pagar SET data_emissao = criado_em WHERE data_emissao IS NULL`);
            passos.competenciaPreenchida = await prisma.$executeRawUnsafe(`
                UPDATE contas_pagar SET competencia = data_emissao WHERE competencia IS NULL`);
        }

        // 5) data_entrada das notas que deram entrada
        if (!dryRun) {
            passos.dataEntradaRegistro = await prisma.$executeRawUnsafe(`
                UPDATE notas_entrada SET data_entrada = entrada_registrada_em
                WHERE data_entrada IS NULL AND entrada_registrada_em IS NOT NULL`);
            passos.dataEntradaDaConta = await prisma.$executeRawUnsafe(`
                UPDATE notas_entrada ne SET data_entrada = cp.criado_em
                FROM contas_pagar cp WHERE cp.id = ne.conta_pagar_id
                  AND ne.data_entrada IS NULL AND ne.status = 'CONFERIDA'`);
            passos.dataEntradaDoVinculo = await prisma.$executeRawUnsafe(`
                UPDATE notas_entrada ne SET data_entrada = v.primeiro
                FROM (SELECT nota_entrada_id, MIN(criado_em) AS primeiro FROM nota_entrada_parcelas GROUP BY nota_entrada_id) v
                WHERE v.nota_entrada_id = ne.id AND ne.data_entrada IS NULL AND ne.status = 'VINCULADA'`);
            passos.dataEntradaDaCriacao = await prisma.$executeRawUnsafe(`
                UPDATE notas_entrada SET data_entrada = criado_em
                WHERE data_entrada IS NULL AND status IN ('CONFERIDA','VINCULADA','ENTRADA_REGISTRADA')`);
        }

        // 6) Normalização das formas sujas (em JS, para reusar exatamente a mesma regra do app)
        for (const alvo of [
            { tabela: 'parcelas', chave: 'formasParcelas' },
            { tabela: 'pagamentos_parcela', chave: 'formasLedger' },
        ]) {
            const sujas = await prisma.$queryRawUnsafe(
                `SELECT DISTINCT forma_pagamento AS forma FROM "${alvo.tabela}" WHERE forma_pagamento ~* 'R\\$|à vista|a vista|a prazo' OR forma_pagamento ~ '^[A-Z][A-Z_]{3,}$'`);
            const mapa = sujas.map((r) => ({ de: r.forma, para: normalizarFormaPagamento(r.forma) }))
                .filter((m) => m.para && m.para !== m.de);
            let atualizadas = 0;
            if (!dryRun) {
                for (const m of mapa) {
                    atualizadas += await prisma.$executeRawUnsafe(
                        `UPDATE "${alvo.tabela}" SET forma_pagamento = $1 WHERE forma_pagamento = $2`, m.para, m.de);
                }
            }
            passos[alvo.chave] = { distintas: mapa.length, linhasAtualizadas: atualizadas, mapa: mapa.slice(0, 20) };
        }

        res.json({ ok: true, dryRun, passos });
    } catch (err) {
        console.error('[contabilidade-backfill-fase0]', err);
        res.status(500).json({ error: err.message, passosConcluidos: passos });
    }
});

// GET /api/admin-exec/contabilidade-diag-nfe-pedidos
// Pedidos FATURADOS no CA que estão sem o número/chave da NF-e no cache
// (o relatório da Contabilidade mostra "Sem NF registrada" para eles).
// Correção: POST nfe-vincular-xmls (XMLs já baixados) e POST nfe-backup-ca-xml
// { meses: N } (baixa do CA o que falta e vincula).
router.get('/contabilidade-diag-nfe-pedidos', async (req, res) => {
    try {
        const porMes = await prisma.$queryRawUnsafe(`
            SELECT to_char(date_trunc('month', data_venda), 'YYYY-MM') AS mes,
                   COUNT(*)::int AS sem_nf,
                   ARRAY_AGG(numero ORDER BY numero DESC) FILTER (WHERE numero IS NOT NULL) AS numeros
            FROM pedidos
            WHERE id_venda_contaazul IS NOT NULL
              AND situacao_ca = 'FATURADO'
              AND nfe_chave IS NULL
              AND status_envio != 'EXCLUIDO'
              AND bonificacao = false AND especial = false
            GROUP BY 1 ORDER BY 1 DESC LIMIT 24`);
        const total = porMes.reduce((s, m) => s + m.sem_nf, 0);
        res.json({
            ok: true,
            totalPedidosFaturadosSemNF: total,
            porMes: porMes.map((m) => ({ mes: m.mes, semNF: m.sem_nf, exemplos: (m.numeros || []).slice(0, 8) }))
        });
    } catch (err) {
        console.error('[contabilidade-diag-nfe-pedidos]', err);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/contabilidade-diag-nfe-venda/:numero
// Investiga UM pedido: pergunta ao CA, janela a janela (de -28d a +28d da venda),
// que notas existem — com o filtro id_venda e sem ele (total da janela). Mostra o
// retorno cru. Serve para descobrir POR QUE uma venda aparece "sem NF".
router.get('/contabilidade-diag-nfe-venda/:numero', async (req, res) => {
    try {
        const contaAzul = require('../services/contaAzulService');
        const ped = await prisma.pedido.findFirst({
            where: { numero: parseInt(req.params.numero, 10) },
            select: { numero: true, dataVenda: true, idVendaContaAzul: true, situacaoCA: true, nfeChave: true, nfeNumero: true, createdAt: true }
        });
        if (!ped) return res.status(404).json({ error: 'Pedido não encontrado.' });
        const fmt = (d) => new Date(d).toISOString().slice(0, 10);
        const somaDias = (d, n) => new Date(new Date(d).getTime() + n * 86400000);
        const janelas = [];
        for (let j = -4; j < 4; j++) {
            const ini = somaDias(ped.dataVenda, j * 7);
            const fim = somaDias(ini, 6);
            const [comFiltro, semFiltro] = await Promise.all([
                contaAzul.listarNotasFiscais({ dataInicial: fmt(ini), dataFinal: fmt(fim), idVenda: ped.idVendaContaAzul }),
                contaAzul.listarNotasFiscais({ dataInicial: fmt(ini), dataFinal: fmt(fim) })
            ]);
            janelas.push({
                janela: `${fmt(ini)} a ${fmt(fim)}`,
                comFiltroIdVenda: (comFiltro || []).map((n) => ({ numero: n.numero, chave: n.chave_acesso, situacao: n.situacao || n.status, data: n.data_emissao || n.data, campos: Object.keys(n) })),
                totalNaJanelaSemFiltro: (semFiltro || []).length
            });
            await new Promise((r) => setTimeout(r, 200));
        }
        // A própria venda no CA (GET /venda/{id}) — estrutura pode revelar a NF sem depender de janela de datas
        let vendaCA = null;
        let janelasIdLegado = null;
        try {
            const axios = require('axios');
            const token = await contaAzul.getAccessToken();
            const resp = await axios.get(`https://api-v2.contaazul.com/v1/venda/${ped.idVendaContaAzul}`, { headers: { Authorization: `Bearer ${token}` } });
            const bruto = resp.data || {};
            const texto = JSON.stringify(bruto);
            vendaCA = {
                idLegado: bruto.venda?.id_legado ?? null,
                chavesTopo: Object.keys(bruto),
                chavesVenda: bruto.venda ? Object.keys(bruto.venda) : null,
                trechosComNota: (texto.match(/"[^"]*nota[^"]*"\s*:\s*("[^"]*"|\{[^}]{0,200}|\[[^\]]{0,200}|[^,}]{0,80})/gi) || []).slice(0, 10),
                trechosComFiscal: (texto.match(/"[^"]*(fiscal|nfe|nf_e)[^"]*"\s*:\s*("[^"]*"|\{[^}]{0,200}|\[[^\]]{0,200}|[^,}]{0,80})/gi) || []).slice(0, 10)
            };
            // Repete a busca de notas usando o id_legado como id_venda (suspeita: o filtro quer o id numérico antigo)
            if (vendaCA.idLegado != null) {
                janelasIdLegado = [];
                for (let j = -4; j < 4; j++) {
                    const ini = somaDias(ped.dataVenda, j * 7);
                    const itens = await contaAzul.listarNotasFiscais({
                        dataInicial: fmt(ini), dataFinal: fmt(somaDias(ini, 6)), idVenda: String(vendaCA.idLegado)
                    });
                    if ((itens || []).length) {
                        janelasIdLegado.push({ janela: `${fmt(ini)} a ${fmt(somaDias(ini, 6))}`, notas: itens.map((n) => ({ numero: n.numero, chave: n.chave_acesso, situacao: n.situacao || n.status, data: n.data_emissao || n.data })) });
                    }
                    await new Promise((r) => setTimeout(r, 150));
                }
            }
        } catch (e) {
            vendaCA = { erro: e.response?.status ? `HTTP ${e.response.status}` : e.message };
        }
        res.json({ ok: true, pedido: ped, vendaCA, janelasIdLegado, janelas });
    } catch (err) {
        console.error('[contabilidade-diag-nfe-venda]', err);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/contabilidade-diag-notas-janela?de=YYYY-MM-DD&ate=YYYY-MM-DD
// O que a listagem paginada de notas do CA devolve numa janela: números, situação,
// tem chave? Serve para conferir se uma nota conhecida aparece na resposta.
router.get('/contabilidade-diag-notas-janela', async (req, res) => {
    try {
        const contaAzul = require('../services/contaAzulService');
        const itens = await contaAzul.listarNotasFiscaisTodas({ dataInicial: String(req.query.de), dataFinal: String(req.query.ate) });
        res.json({
            ok: true,
            total: itens.length,
            camposDoPrimeiro: itens[0] ? Object.keys(itens[0]) : [],
            notas: itens.map((n) => ({
                numero: n.numero_nota ?? n.numero ?? null, serie: n.serie ?? null,
                chave: n.chave_acesso || null, situacao: n.situacao || n.status || null,
                data: n.data_emissao || n.data || null, destinatario: n.nome_destinatario || null
            })).slice(0, 200)
        });
    } catch (err) {
        console.error('[contabilidade-diag-notas-janela]', err);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/contabilidade-diag-xml-chave/:chave
// O arquivo desta chave existe? Tamanho e começo do conteúdo (pega download corrompido).
router.get('/contabilidade-diag-xml-chave/:chave', (req, res) => {
    try {
        const fs = require('fs');
        const path = require('path');
        const chave = String(req.params.chave).replace(/\D/g, '');
        const arq = path.join(__dirname, '../uploads/xml-nfe', `${chave}.xml`);
        if (!fs.existsSync(arq)) return res.json({ ok: true, chave, existe: false });
        const conteudo = fs.readFileSync(arq, 'utf8');
        res.json({
            ok: true, chave, existe: true, bytes: conteudo.length,
            pareceXmlDeNfe: conteudo.includes('<NFe') || conteudo.includes('<nfeProc'),
            contemAChave: conteudo.includes(chave),
            inicio: conteudo.slice(0, 200)
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/contabilidade-reparar-xmls
// Varre o acervo e RE-BAIXA do CA os arquivos inválidos (vazio, corpo de erro,
// chave não bate). Body: { dryRun: true } só lista. Sequencial e educado.
router.post('/contabilidade-reparar-xmls', async (req, res) => {
    try {
        const fs = require('fs');
        const path = require('path');
        const contaAzul = require('../services/contaAzulService');
        const dryRun = req.body?.dryRun !== false;
        const DIR = path.join(__dirname, '../uploads/xml-nfe');
        const arquivos = fs.readdirSync(DIR).filter((n) => n.endsWith('.xml'));
        const invalidos = [];
        for (const arq of arquivos) {
            const chave = arq.replace('.xml', '');
            const conteudo = fs.readFileSync(path.join(DIR, arq), 'utf8');
            const valido = conteudo.length > 500 && (conteudo.includes('<NFe') || conteudo.includes('<nfeProc')) && conteudo.includes(chave);
            if (!valido) invalidos.push({ chave, bytes: conteudo.length, inicio: conteudo.slice(0, 80) });
        }
        const resumo = { total: arquivos.length, invalidos: invalidos.length, rebaixados: 0, falhas: [], dryRun, amostra: invalidos.slice(0, 10) };
        if (!dryRun) {
            for (const inv of invalidos) {
                try {
                    const xml = await contaAzul.buscarXmlNotaFiscal(inv.chave);
                    if (xml && String(xml).includes(inv.chave)) {
                        fs.writeFileSync(path.join(DIR, `${inv.chave}.xml`), String(xml), 'utf8');
                        resumo.rebaixados++;
                    } else {
                        resumo.falhas.push({ chave: inv.chave, motivo: 'retorno sem a chave' });
                    }
                    await new Promise((r) => setTimeout(r, 400));
                } catch (e) {
                    resumo.falhas.push({ chave: inv.chave, motivo: e.response?.status ? `HTTP ${e.response.status}` : e.message });
                }
            }
            resumo.falhas = resumo.falhas.slice(0, 20);
        }
        res.json({ ok: true, ...resumo });
    } catch (err) {
        console.error('[contabilidade-reparar-xmls]', err);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/contabilidade-diag-xml-nnf/:numero
// Procura no acervo local o XML da NF número N: mostra chave, destinatário,
// valor, emissão, referência de pedido no texto e QUEM (qual pedido) usa a chave.
router.get('/contabilidade-diag-xml-nnf/:numero', async (req, res) => {
    try {
        const fs = require('fs');
        const path = require('path');
        const alvo = `<nNF>${parseInt(req.params.numero, 10)}</nNF>`;
        const DIR = path.join(__dirname, '../uploads/xml-nfe');
        const achados = [];
        for (const arq of fs.readdirSync(DIR).filter((n) => n.endsWith('.xml'))) {
            const xml = fs.readFileSync(path.join(DIR, arq), 'utf8');
            if (!xml.includes(alvo)) continue;
            const chave = arq.replace('.xml', '');
            const mDest = xml.match(/<dest>[\s\S]*?<(CNPJ|CPF)>([^<]+)<\/\1>/);
            const mNome = xml.match(/<dest>[\s\S]*?<xNome>([^<]+)<\/xNome>/);
            const mVal = xml.match(/<vNF>([\d.]+)<\/vNF>/);
            const mData = xml.match(/<dhEmi>([\d-]{10})/) || xml.match(/<dEmi>([\d-]{10})/);
            const mTp = xml.match(/<tpNF>(\d)<\/tpNF>/);
            const refPedidoNoXml = numeroPedidoDoInfCpl(xml);
            const dono = await prisma.pedido.findFirst({ where: { nfeChave: chave }, select: { numero: true } });
            achados.push({
                chave, tpNF: mTp?.[1] ?? null, destDoc: mDest?.[2] ?? null, destNome: mNome?.[1] ?? null,
                vNF: mVal?.[1] ?? null, emissao: mData?.[1] ?? null,
                referenciaPedidoNoXml: refPedidoNoXml,
                pedidoQueUsaAChave: dono?.numero ?? null
            });
        }
        res.json({ ok: true, numero: parseInt(req.params.numero, 10), achados, noAcervo: achados.length > 0 });
    } catch (err) {
        console.error('[contabilidade-diag-xml-nnf]', err);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/contabilidade-diag-receber-filtro?de=YYYY-MM-DD&ate=YYYY-MM-DD
// Prova dos nove do relatório de Receber: quantas parcelas de contas criadas no
// período existem, e quantas cada motivo de exclusão esconde (inclusive a
// armadilha do notIn com situacaoCA NULL).
router.get('/contabilidade-diag-receber-filtro', async (req, res) => {
    try {
        const de = String(req.query.de || '');
        const ate = String(req.query.ate || '');
        const ini = new Date(`${de}T00:00:00-03:00`);
        const fim = new Date(`${ate}T23:59:59.999-03:00`);
        const baseWhere = { contaReceber: { createdAt: { gte: ini, lte: fim } } };
        const conta = (extra) => prisma.parcela.count({ where: { ...baseWhere, contaReceber: { ...baseWhere.contaReceber, ...extra } } });
        const [total, semPedido, bonificacao, excluido, canceladoCA, situacaoNull] = await Promise.all([
            conta({}),
            conta({ pedidoId: null }),
            conta({ pedido: { bonificacao: true } }),
            conta({ pedido: { statusEnvio: 'EXCLUIDO' } }),
            conta({ pedido: { situacaoCA: { in: ['CANCELADO', 'EXCLUIDO'] } } }),
            conta({ pedido: { situacaoCA: null } }),
        ]);
        // como o relatório filtra HOJE (pós-correção: null passa)
        const passamAgora = await prisma.parcela.count({
            where: {
                ...baseWhere,
                contaReceber: {
                    ...baseWhere.contaReceber,
                    OR: [
                        { pedidoId: null },
                        { pedido: { statusEnvio: { notIn: ['EXCLUIDO'] }, bonificacao: false, OR: [{ situacaoCA: null }, { situacaoCA: { notIn: ['CANCELADO', 'EXCLUIDO'] } }] } }
                    ]
                }
            }
        });
        res.json({
            ok: true, periodo: { de, ate },
            totalParcelasCriadasNoPeriodo: total,
            escondidasPorMotivo: { bonificacao, pedidoExcluido: excluido, canceladoNoCA: canceladoCA },
            info: { contasSemPedido: semPedido, pedidosComSituacaoVazia: situacaoNull },
            aparecemNoRelatorio: passamAgora
        });
    } catch (err) {
        console.error('[contabilidade-diag-receber-filtro]', err);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/contabilidade-conciliar-nfe-por-xml
// PROVA POR EXAUSTÃO: temos TODAS as notas do CA baixadas (backup paginado).
// Casa os XMLs "órfãos" (nota que nenhum pedido usa) com os pedidos faturados
// sem NF, por CNPJ/CPF do destinatário + valor da venda + proximidade de data.
// Body: { dryRun: true (padrão), toleranciaDias: 35 }. Só grava com dryRun:false
// e casamento ÚNICO (1 nota ↔ 1 pedido); ambíguos são listados, nunca gravados.
router.post('/contabilidade-conciliar-nfe-por-xml', async (req, res) => {
    try {
        const fs = require('fs');
        const path = require('path');
        const dryRun = req.body?.dryRun !== false;
        const tolDias = Math.min(parseInt(req.body?.toleranciaDias, 10) || 35, 90);
        const DIR = path.join(__dirname, '../uploads/xml-nfe');

        const chavesUsadas = new Set(
            (await prisma.pedido.findMany({ where: { nfeChave: { not: null } }, select: { nfeChave: true } })).map((p) => p.nfeChave)
        );
        // Pedidos candidatos: faturados no CA, sem NF no cache
        const pedidos = await prisma.pedido.findMany({
            where: {
                idVendaContaAzul: { not: null }, nfeChave: null, situacaoCA: 'FATURADO',
                statusEnvio: { not: 'EXCLUIDO' }, bonificacao: false, especial: false
            },
            select: {
                id: true, numero: true, dataVenda: true,
                cliente: { select: { Documento: true } },
                contaReceber: { select: { valorTotal: true } }
            }
        });
        const soDoc = (s) => String(s || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
        const candidatos = pedidos.map((p) => ({
            id: p.id, numero: p.numero, dataVenda: new Date(p.dataVenda),
            doc: soDoc(p.cliente?.Documento), valor: Number(p.contaReceber?.valorTotal || 0)
        })).filter((p) => p.doc && p.valor > 0);

        let arquivos = [];
        try { arquivos = fs.readdirSync(DIR).filter((n) => n.endsWith('.xml')); } catch (_) {}
        const resumo = { xmlsNoDisco: arquivos.length, orfaos: 0, devolucoes: 0, casadosUnicos: 0, ambiguos: [], semCandidato: 0, gravados: 0, dryRun, exemplos: [] };

        for (const arq of arquivos) {
            const chave = arq.replace('.xml', '');
            if (chavesUsadas.has(chave)) continue; // nota já pertence a um pedido
            const xml = fs.readFileSync(path.join(DIR, arq), 'utf8');
            if (!xml.includes('<CNPJ>08766459000102</CNPJ>')) continue; // não é emissão nossa
            const mTp = xml.match(/<tpNF>(\d)<\/tpNF>/);
            if (mTp && mTp[1] === '0') { resumo.devolucoes++; continue; } // nota de entrada/devolução
            resumo.orfaos++;
            const mDest = xml.match(/<dest>[\s\S]*?<(CNPJ|CPF)>([^<]+)<\/\1>/);
            const mVal = xml.match(/<vNF>([\d.]+)<\/vNF>/);
            const mData = xml.match(/<dhEmi>([\d-]{10})/) || xml.match(/<dEmi>([\d-]{10})/);
            const mNum = xml.match(/<nNF>(\d+)<\/nNF>/);
            if (!mDest || !mVal || !mData) { resumo.semCandidato++; continue; }
            const doc = soDoc(mDest[2]);
            const valor = Number(mVal[1]);
            const dEmi = new Date(`${mData[1]}T12:00:00-03:00`);
            const base = candidatos.filter((p) => p.doc === doc && Math.abs(p.valor - valor) <= 0.02);
            // 1º passe APERTADO (±4 dias): separa cliente de pedido semanal com valor repetido
            // (pedidos irmãos ficam 7 dias distantes). Se ainda empatar, tenta a janela larga.
            let casam = base.filter((p) => Math.abs(p.dataVenda - dEmi) <= 4 * 86400000);
            if (casam.length !== 1) {
                const larga = base.filter((p) => Math.abs(p.dataVenda - dEmi) <= tolDias * 86400000);
                if (casam.length === 0) casam = larga;
                else if (casam.length > 1) casam = larga.length === 1 ? larga : casam;
            }
            if (casam.length === 1) {
                const p = casam[0];
                resumo.casadosUnicos++;
                if (resumo.exemplos.length < 15) resumo.exemplos.push({ pedido: p.numero, nfe: mNum ? parseInt(mNum[1], 10) : null, valor, emissao: mData[1] });
                if (!dryRun) {
                    await prisma.pedido.update({
                        where: { id: p.id },
                        data: { nfeChave: chave, nfeNumero: mNum ? parseInt(mNum[1], 10) : null, nfeConsultadoEm: new Date() }
                    });
                    resumo.gravados++;
                    candidatos.splice(candidatos.indexOf(p), 1); // cada pedido casa com uma nota só
                    chavesUsadas.add(chave);
                }
            } else if (casam.length > 1) {
                if (resumo.ambiguos.length < 30) resumo.ambiguos.push({ nfe: mNum ? parseInt(mNum[1], 10) : null, valor, emissao: mData[1], pedidos: casam.map((c) => c.numero) });
            } else {
                resumo.semCandidato++;
            }
        }
        res.json({ ok: true, ...resumo, ambiguosTotal: resumo.ambiguos.length });
    } catch (err) {
        console.error('[contabilidade-conciliar-nfe-por-xml]', err);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/contabilidade-verifica-nfe-cache?horas=48
// AUDITORIA dos vínculos de NF feitos recentemente: para cada pedido cujo
// nfe_consultado_em está na janela, abre o XML local da chave e confere se o
// infCpl diz "Referente ao pedido #<numero>". Pega vínculo errado (nota de
// outra venda) e vínculo sem XML para conferir.
router.get('/contabilidade-verifica-nfe-cache', async (req, res) => {
    try {
        const fs = require('fs');
        const path = require('path');
        const horas = Math.min(parseInt(req.query.horas, 10) || 48, 24 * 14);
        const pedidos = await prisma.pedido.findMany({
            where: { nfeChave: { not: null }, nfeConsultadoEm: { gte: new Date(Date.now() - horas * 3600000) } },
            select: { numero: true, nfeChave: true, nfeNumero: true },
            orderBy: { nfeConsultadoEm: 'desc' },
            take: 2000
        });
        const DIR = path.join(__dirname, '../uploads/xml-nfe');
        const resultado = { conferidos: 0, divergentes: [], semReferenciaNoXml: 0, xmlAusente: 0, total: pedidos.length };
        for (const p of pedidos) {
            const arq = path.join(DIR, `${p.nfeChave}.xml`);
            if (!fs.existsSync(arq)) { resultado.xmlAusente++; continue; }
            const xml = fs.readFileSync(arq, 'utf8');
            const xmlDizPedido = numeroPedidoDoInfCpl(xml);
            if (xmlDizPedido === null) { resultado.semReferenciaNoXml++; continue; }
            if (xmlDizPedido === p.numero) resultado.conferidos++;
            else resultado.divergentes.push({ pedido: p.numero, nfeNumero: p.nfeNumero, xmlDizPedido });
        }
        resultado.divergentes = resultado.divergentes.slice(0, 50);
        res.json({ ok: true, horas, ...resultado });
    } catch (err) {
        console.error('[contabilidade-verifica-nfe-cache]', err);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/contabilidade-backfill-nfe-por-venda
// Para cada pedido FATURADO sem nfe_chave, pergunta ao CA "esta venda tem NF-e?"
// (GET /v1/notas-fiscais?id_venda=...) e preenche o cache do pedido. É a correção
// PRECISA do "Sem NF registrada" falso — o vínculo por texto do XML só pega nota
// cujo infCpl diz "Referente ao pedido #N". Roda em segundo plano (sequencial,
// educado com a API). Body: { limite: 300, meses: 6 } — GET mostra o progresso.
const _backfillNfe = { rodando: false, progresso: null };
router.post('/contabilidade-backfill-nfe-por-venda', async (req, res) => {
    if (_backfillNfe.rodando) return res.json({ ok: false, motivo: 'Já está rodando.', progresso: _backfillNfe.progresso });
    const limite = Math.min(parseInt(req.body?.limite, 10) || 300, 1000);
    const meses = Math.min(parseInt(req.body?.meses, 10) || 6, 36);
    const contaAzul = require('../services/contaAzulService');
    const xmlNfeService = require('../services/xmlNfeService');
    const fmt = (d) => new Date(d).toISOString().slice(0, 10);
    const somaDias = (d, n) => new Date(new Date(d).getTime() + n * 86400000);

    _backfillNfe.rodando = true;
    _backfillNfe.progresso = { total: 0, feitos: 0, comNota: 0, semNota: 0, erros: 0, iniciadoEm: new Date().toISOString(), terminou: null };
    res.json({ ok: true, mensagem: `Rodando em segundo plano (até ${limite} pedidos, ${meses} meses). GET nesta rota mostra o progresso.` });

    (async () => {
        const p = _backfillNfe.progresso;
        try {
            const pedidos = await prisma.pedido.findMany({
                where: {
                    idVendaContaAzul: { not: null },
                    situacaoCA: 'FATURADO',
                    nfeChave: null,
                    statusEnvio: { not: 'EXCLUIDO' },
                    bonificacao: false,
                    especial: false,
                    dataVenda: { gte: somaDias(new Date(), -meses * 30) }
                },
                select: { id: true, numero: true, idVendaContaAzul: true, dataVenda: true },
                orderBy: { dataVenda: 'desc' },
                take: limite
            });
            p.total = pedidos.length;
            for (const ped of pedidos) {
                try {
                    // A API exige janela ≤7 dias — a NF sai no faturamento, perto da venda.
                    let nota = null;
                    for (let j = 0; j < 4 && !nota; j++) {
                        const ini = somaDias(ped.dataVenda, j * 7);
                        const itens = await contaAzul.listarNotasFiscais({
                            dataInicial: fmt(ini), dataFinal: fmt(somaDias(ini, 6)), idVenda: ped.idVendaContaAzul
                        });
                        nota = (itens || []).find((n) => n.chave_acesso) || null;
                        await new Promise((r) => setTimeout(r, 250));
                    }
                    if (nota) {
                        const chave = String(nota.chave_acesso).replace(/\D/g, '');
                        const numero = parseInt(nota.numero ?? chave.slice(25, 34), 10) || null;
                        await prisma.pedido.update({
                            where: { id: ped.id },
                            data: { nfeChave: chave, nfeNumero: numero, nfeConsultadoEm: new Date() }
                        });
                        p.comNota++;
                        // Guarda o XML no backup local (best-effort — a contabilidade vai querer)
                        try { await xmlNfeService.obterXmlNotaCA(chave); } catch (_) { /* sem XML agora, tudo bem */ }
                    } else {
                        p.semNota++; // a venda realmente não tem NF-e no CA
                    }
                } catch (e) {
                    p.erros++;
                    if (p.erros <= 5) console.error(`[BackfillNfe] pedido #${ped.numero}:`, e.message);
                }
                p.feitos++;
            }
        } catch (e) {
            console.error('[BackfillNfe] falha geral:', e.message);
        } finally {
            p.terminou = new Date().toISOString();
            _backfillNfe.rodando = false;
        }
    })();
});
router.get('/contabilidade-backfill-nfe-por-venda', (req, res) => {
    res.json({ rodando: _backfillNfe.rodando, progresso: _backfillNfe.progresso });
});

// POST /api/admin-exec/contabilidade-corrigir-conta-orfa
// Corrige UM valor órfão de conta financeira em todas as tabelas.
// Body: { de: "<valor órfão>", para: "<id de conta existente>" }
//    ou { de: "<valor órfão>", criarInativa: { nome: "Conta legada X" } }
router.post('/contabilidade-corrigir-conta-orfa', async (req, res) => {
    try {
        const de = String(req.body?.de || '').trim();
        const para = req.body?.para ? String(req.body.para).trim() : null;
        const criarInativa = req.body?.criarInativa || null;
        if (!de) return res.status(400).json({ error: 'Informe "de" (o valor órfão).' });
        if (!para && !criarInativa?.nome) {
            return res.status(400).json({ error: 'Informe "para" (conta destino) OU criarInativa: { nome }.' });
        }

        if (para) {
            const destino = await prisma.contaFinanceira.findUnique({ where: { id: para } });
            if (!destino) return res.status(400).json({ error: `Conta destino ${para} não existe.` });
        } else {
            // Mantém o próprio id órfão, criando a conta como inativa (preserva o histórico sem remapear)
            await prisma.contaFinanceira.upsert({
                where: { id: de },
                update: {},
                create: { id: de, nomeBanco: String(criarInativa.nome).trim(), tipoUso: 'LEGADO', ativo: false, obs: 'Criada pela correção de órfãos (Fase 0 Contabilidade).' }
            });
        }

        const resultado = {};
        if (para) {
            for (const { tabela, coluna } of TABELAS_CONTA_FINANCEIRA) {
                const n = await prisma.$executeRawUnsafe(
                    `UPDATE "${tabela}" SET "${coluna}" = $1 WHERE "${coluna}" = $2`, para, de);
                if (n > 0) resultado[`${tabela}.${coluna}`] = n;
            }
        }
        res.json({ ok: true, de, para: para || de, criadaInativa: !para, atualizadas: resultado });
    } catch (err) {
        console.error('[contabilidade-corrigir-conta-orfa]', err);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/contabilidade-diag-virada-focus — SOMENTE LEITURA
// Responde duas dúvidas da contabilidade sobre a virada CA → Focus NFe:
//  1) Qual foi a PRIMEIRA NF-e emitida pelo app (Focus, produção) e existe nota
//     emitida no CA DEPOIS dela? A numeração é uma sequência única (a Focus
//     continuou a numeração do CA), então nota do CA com número MAIOR que a
//     primeira do app = emitida depois do início da Focus.
//  2) Quais devoluções ATIVAS de pedido com nota estão SEM NF-e de devolução
//     (nem número do CA, nem nota do app) — ex.: caso do pedido #2374.
router.get('/contabilidade-diag-virada-focus', async (req, res) => {
    try {
        const notasApp = await prisma.notaFiscalApp.findMany({
            where: { ambiente: 'producao', status: 'AUTORIZADO', numero: { not: null } },
            select: {
                tipo: true, numero: true, serie: true, chave: true, criadoEm: true,
                pedido: { select: { numero: true } }
            },
            orderBy: { numero: 'asc' }
        });
        const vendasApp = notasApp.filter(n => n.tipo === 'VENDA');
        const primeiraApp = notasApp[0] || null;
        const d10 = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
        const resumoNota = (n) => n && ({
            numero: n.numero, tipo: n.tipo, pedido: n.pedido?.numero || null, emitidaEm: d10(n.criadoEm)
        });

        // Notas de VENDA do CA = cache do pedido cuja chave NÃO é de nota do app
        const chavesApp = new Set(notasApp.map(n => n.chave).filter(Boolean));
        const pedidosComNota = await prisma.pedido.findMany({
            where: { nfeChave: { not: null } },
            select: { numero: true, nfeNumero: true, nfeChave: true, dataVenda: true }
        });
        const notasCA = pedidosComNota.filter(p => !chavesApp.has(p.nfeChave));
        const maxCA = notasCA.reduce((m, p) => (p.nfeNumero > (m?.nfeNumero || 0) ? p : m), null);

        // Devoluções com nota do CA (número digitado na época do CA)
        const devolucoes = await prisma.devolucao.findMany({
            select: {
                id: true, numero: true, status: true, tipo: true, escopo: true,
                notaDevolucaoCA: true, dataDevolucao: true, valorTotal: true, motivo: true,
                registradoPor: { select: { nome: true } },
                pedidoOriginal: { select: { numero: true, especial: true, bonificacao: true, nfeChave: true } }
            }
        });
        const devCA = devolucoes.filter(d => d.notaDevolucaoCA);
        const numDevCA = (d) => parseInt(String(d.notaDevolucaoCA).replace(/\D/g, ''), 10) || 0;
        const maxDevCA = devCA.reduce((m, d) => (numDevCA(d) > (m ? numDevCA(m) : 0) ? d : m), null);

        // Nota do CA emitida DEPOIS da 1ª nota do app? (número maior = depois)
        const corte = primeiraApp?.numero || null;
        const violacoesVenda = corte ? notasCA.filter(p => p.nfeNumero != null && p.nfeNumero >= corte) : [];
        const violacoesDevolucao = corte ? devCA.filter(d => numDevCA(d) >= corte) : [];

        // Devoluções ATIVAS sem NENHUMA nota de devolução (CA ou app)
        const notasDevApp = await prisma.notaFiscalApp.findMany({
            where: { tipo: 'DEVOLUCAO' },
            select: { ref: true, status: true, numero: true, mensagemSefaz: true }
        });
        const notaDevPorRef = new Map(notasDevApp.map(n => [n.ref, n]));
        // Critério pelo PEDIDO (não pelo tipo gravado): o ModalDevolucao classificava por
        // idVendaContaAzul e gravou devolução de pedido local como ESPECIAL (ex.: dev 126).
        const semNF = devolucoes
            .filter(d => d.status === 'ATIVA' && !d.notaDevolucaoCA && !d.pedidoOriginal?.especial && !d.pedidoOriginal?.bonificacao)
            .map(d => {
                const nApp = notaDevPorRef.get(`nfd-p-${d.id}`) || null;
                return { d, nApp };
            })
            .filter(({ nApp }) => !nApp || !['AUTORIZADO', 'PROCESSANDO'].includes(nApp.status))
            .map(({ d, nApp }) => ({
                devolucao: d.numero,
                pedido: d.pedidoOriginal?.numero || null,
                tipoGravado: d.tipo, // 'ESPECIAL' aqui = classificada errado (pedido não é especial)
                escopo: d.escopo,
                valor: Number(d.valorTotal),
                em: d10(d.dataDevolucao),
                registradoPor: d.registradoPor?.nome || null,
                motivo: d.motivo?.slice(0, 80) || null,
                notaApp: nApp ? { status: nApp.status, erro: nApp.mensagemSefaz?.slice(0, 160) || null } : 'NUNCA_EMITIDA'
            }));

        // ?dev=126 → mostra o registro cru de uma devolução e a nota do app dela (depuração)
        let debugDev = null;
        if (req.query.dev) {
            const d = devolucoes.find(x => x.numero === parseInt(req.query.dev, 10)) || null;
            debugDev = d && {
                ...d,
                valorTotal: Number(d.valorTotal),
                refEsperada: `nfd-p-${d.id}`,
                notaAppDaRef: notaDevPorRef.get(`nfd-p-${d.id}`) || null,
                notasDevComEsseId: notasDevApp.filter(n => n.ref.includes(d.id))
            };
        }

        res.json({
            ok: true,
            ...(req.query.dev ? { debugDev } : {}),
            focus: {
                primeiraNotaApp: resumoNota(primeiraApp),
                primeiraVendaApp: resumoNota(vendasApp[0]),
                totalNotasApp: notasApp.length,
                ultimaNotaApp: resumoNota(notasApp[notasApp.length - 1])
            },
            contaAzul: {
                totalNotasVendaCA: notasCA.length,
                ultimaVendaCA: maxCA ? { numero: maxCA.nfeNumero, pedido: maxCA.numero, dataVenda: d10(maxCA.dataVenda) } : null,
                totalNotasDevolucaoCA: devCA.length,
                ultimaDevolucaoCA: maxDevCA ? { numero: numDevCA(maxDevCA), devolucao: maxDevCA.numero, em: d10(maxDevCA.dataDevolucao) } : null
            },
            notaCAdepoisDaFocus: {
                vendas: violacoesVenda.map(p => ({ pedido: p.numero, numeroNota: p.nfeNumero, dataVenda: d10(p.dataVenda) })),
                devolucoes: violacoesDevolucao.map(d => ({ devolucao: d.numero, numeroNota: numDevCA(d), em: d10(d.dataDevolucao) }))
            },
            devolucoesAtivasSemNF: semNF
        });
    } catch (err) {
        console.error('[contabilidade-diag-virada-focus]', err);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/contabilidade-corrigir-devolucao-tipo
// Reclassifica devoluções gravadas como ESPECIAL cujo pedido NÃO é especial nem
// bonificação (bug do ModalDevolucao: classificava por idVendaContaAzul, que pedido
// faturado localmente desde 23/07 não tem). Com o tipo certo (CONTA_AZUL) o botão
// "Emitir NF de devolução" da aba Devoluções volta a aparecer e a emissão é aceita.
// Body: { somenteListar: true } só lista; { numero: 126 } corrige uma; vazio corrige todas.
router.post('/contabilidade-corrigir-devolucao-tipo', async (req, res) => {
    try {
        const alvo = req.body?.numero ? { numero: parseInt(req.body.numero, 10) } : {};
        const erradas = await prisma.devolucao.findMany({
            where: { tipo: 'ESPECIAL', pedidoOriginal: { especial: false, bonificacao: false }, ...alvo },
            select: {
                id: true, numero: true, status: true, dataDevolucao: true,
                valorTotal: true, notaDevolucaoCA: true,
                pedidoOriginal: { select: { numero: true, nfeNumero: true } }
            },
            orderBy: { numero: 'asc' }
        });
        const lista = erradas.map(d => ({
            devolucao: d.numero, status: d.status,
            pedido: d.pedidoOriginal?.numero || null,
            notaOriginal: d.pedidoOriginal?.nfeNumero || null,
            valor: Number(d.valorTotal),
            em: d.dataDevolucao ? new Date(d.dataDevolucao).toISOString().slice(0, 10) : null
        }));
        if (req.body?.somenteListar) return res.json({ ok: true, encontradas: lista.length, corrigidas: 0, devolucoes: lista });
        const r = erradas.length
            ? await prisma.devolucao.updateMany({ where: { id: { in: erradas.map(d => d.id) } }, data: { tipo: 'CONTA_AZUL' } })
            : { count: 0 };
        res.json({ ok: true, encontradas: lista.length, corrigidas: r.count, devolucoes: lista });
    } catch (err) {
        console.error('[contabilidade-corrigir-devolucao-tipo]', err);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/contabilidade-emitir-devolucoes-pendentes
// Emite a NF-e de devolução (Focus) de toda devolução ATIVA sem nota — pedido com
// nota original, não-especial/não-bonificação. Usa o MESMO serviço do botão da aba
// Devoluções (todas as travas valem: idempotência por ref, revertida não emite…).
// `bonificacao: false` FICA (09/2026): a BN# com nota tem caminho próprio (despacho em
// `emitirDevolucao` → `emitirDevolucaoBonificacao`, CFOP 1949/2949, sem efeito
// financeiro) e a emissão dela é pelo Caixa/aba Devoluções, uma a uma — não em lote.
// Sequencial; erro em uma não trava as demais. Body: { numero: 126 } emite só uma;
// { somenteListar: true } só mostra o que seria emitido.
router.post('/contabilidade-emitir-devolucoes-pendentes', async (req, res) => {
    try {
        const emissao = require('../services/focusNfeEmissaoService');
        const alvo = req.body?.numero ? { numero: parseInt(req.body.numero, 10) } : {};
        const candidatas = await prisma.devolucao.findMany({
            where: {
                status: 'ATIVA', notaDevolucaoCA: null, ...alvo,
                pedidoOriginal: { especial: false, bonificacao: false }
            },
            select: { id: true, numero: true, valorTotal: true, pedidoOriginal: { select: { numero: true, nfeNumero: true } } },
            orderBy: { numero: 'asc' }
        });
        const notasDev = await prisma.notaFiscalApp.findMany({
            where: { tipo: 'DEVOLUCAO', status: { in: ['AUTORIZADO', 'PROCESSANDO'] } },
            select: { ref: true }
        });
        const jaTem = new Set(notasDev.map(n => n.ref));
        const pendentes = candidatas.filter(d => !jaTem.has(`nfd-p-${d.id}`));
        if (req.body?.somenteListar) {
            return res.json({ ok: true, pendentes: pendentes.map(d => ({ devolucao: d.numero, pedido: d.pedidoOriginal?.numero, valor: Number(d.valorTotal) })) });
        }
        const resultados = [];
        for (const d of pendentes) {
            try {
                const nota = await emissao.emitirDevolucao(d.id);
                resultados.push({ devolucao: d.numero, pedido: d.pedidoOriginal?.numero, ok: true, status: nota?.status, numero: nota?.numero || null });
            } catch (e) {
                resultados.push({ devolucao: d.numero, pedido: d.pedidoOriginal?.numero, ok: false, erro: e.message });
            }
            await new Promise(r => setTimeout(r, 300));
        }
        res.json({ ok: true, emitidas: resultados.filter(r => r.ok).length, falhas: resultados.filter(r => !r.ok).length, resultados });
    } catch (err) {
        console.error('[contabilidade-emitir-devolucoes-pendentes]', err);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/contabilidade-diag-mes?mes=2026-08 — SOMENTE LEITURA
// Raio-X fiscal de um mês: vendas faturadas sem NF, notas do app emitidas no mês
// (faixa de números) e devoluções do mês com a situação da NF de cada uma.
router.get('/contabilidade-diag-mes', async (req, res) => {
    try {
        const mes = /^\d{4}-\d{2}$/.test(String(req.query.mes || '')) ? req.query.mes : new Date().toISOString().slice(0, 7);
        const ini = new Date(`${mes}-01T00:00:00-03:00`);
        const fim = new Date(new Date(ini).setMonth(ini.getMonth() + 1) - 1);

        const pedidos = await prisma.pedido.findMany({
            where: {
                dataVenda: { gte: ini, lte: fim },
                especial: false, bonificacao: false, cancelado: false,
                statusEnvio: { not: 'EXCLUIDO' }, situacaoCA: { notIn: ['CANCELADO', 'EXCLUIDO'] }
            },
            select: {
                numero: true, dataVenda: true, situacaoCA: true, nfeNumero: true, nfeChave: true,
                cliente: { select: { Nome: true } },
                notasFiscaisApp: { where: { tipo: 'VENDA' }, select: { status: true, numero: true } }
            }
        });
        const comNota = (p) => p.nfeChave || p.notasFiscaisApp.some(n => n.status === 'AUTORIZADO');
        const faturados = pedidos.filter(p => p.situacaoCA === 'FATURADO');
        const semNF = faturados.filter(p => !comNota(p) && !p.notasFiscaisApp.some(n => n.status === 'PROCESSANDO'));

        const notasMes = await prisma.notaFiscalApp.findMany({
            where: { ambiente: 'producao', status: 'AUTORIZADO', criadoEm: { gte: ini, lte: fim } },
            select: { tipo: true, numero: true }
        });
        const nums = notasMes.map(n => n.numero).filter(Boolean);

        const devs = await prisma.devolucao.findMany({
            where: { dataDevolucao: { gte: ini, lte: fim } },
            select: {
                id: true, numero: true, status: true, escopo: true, valorTotal: true,
                dataDevolucao: true, notaDevolucaoCA: true,
                pedidoOriginal: { select: { numero: true, especial: true, bonificacao: true } }
            },
            orderBy: { numero: 'asc' }
        });
        const notasDev = await prisma.notaFiscalApp.findMany({ where: { tipo: 'DEVOLUCAO' }, select: { ref: true, status: true, numero: true } });
        const notaDevPorRef = new Map(notasDev.map(n => [n.ref, n]));
        const situacaoDev = (d) => {
            if (d.pedidoOriginal?.especial || d.pedidoOriginal?.bonificacao) return 'SEM_NOTA_DE_PROPOSITO';
            if (d.status !== 'ATIVA') return 'REVERTIDA';
            if (d.notaDevolucaoCA) return `NF_CA_${d.notaDevolucaoCA}`;
            const n = notaDevPorRef.get(`nfd-p-${d.id}`);
            return n ? `${n.status}${n.numero ? `_${n.numero}` : ''}` : 'SEM_NF';
        };

        res.json({
            ok: true, mes,
            vendas: {
                pedidosFaturados: faturados.length,
                comNF: faturados.length - semNF.length,
                semNF: semNF.map(p => ({ pedido: p.numero, cliente: p.cliente?.Nome || '—', dataVenda: p.dataVenda?.toISOString().slice(0, 10) }))
            },
            notasAppNoMes: {
                total: notasMes.length,
                vendas: notasMes.filter(n => n.tipo === 'VENDA').length,
                devolucoes: notasMes.filter(n => n.tipo === 'DEVOLUCAO').length,
                faixaNumeros: nums.length ? [Math.min(...nums), Math.max(...nums)] : null
            },
            devolucoesNoMes: devs.map(d => ({
                devolucao: d.numero, pedido: d.pedidoOriginal?.numero || null, escopo: d.escopo,
                valor: Number(d.valorTotal), em: d.dataDevolucao?.toISOString().slice(0, 10), nf: situacaoDev(d)
            }))
        });
    } catch (err) {
        console.error('[contabilidade-diag-mes]', err);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/diag-devolucoes-pendentes[?desde=YYYY-MM-DD]
// Entregas marcadas como DEVOLVIDO / ENTREGUE_PARCIAL pelo motorista que NUNCA tiveram
// a devolução registrada na conferência do Caixa (devolucaoFinalizada = false).
// Nesses casos o título continua ABERTO no Contas a Receber (e o boleto segue cobrando),
// porque quem baixa/cancela a parcela é o registro da devolução, não o status da entrega.
// Somente leitura.
router.get('/diag-devolucoes-pendentes', async (req, res) => {
    try {
        const desde = req.query.desde ? new Date(`${req.query.desde}T00:00:00.000Z`) : null;

        const pedidos = await prisma.pedido.findMany({
            where: {
                statusEntrega: { in: ['DEVOLVIDO', 'ENTREGUE_PARCIAL'] },
                devolucaoFinalizada: false,
                cancelado: false,
                statusEnvio: { not: 'EXCLUIDO' },
                ...(desde ? { dataEntrega: { gte: desde } } : {})
            },
            orderBy: { dataEntrega: 'asc' },
            select: {
                numero: true, dataVenda: true, dataEntrega: true, statusEntrega: true,
                motivoDevolucao: true, observacaoEntrega: true,
                especial: true, bonificacao: true, situacaoCA: true, statusEnvio: true,
                cliente: { select: { Nome: true, NomeFantasia: true } },
                vendedor: { select: { nome: true } },
                itens: { select: { quantidade: true, valor: true } },
                itensDevolvidos: { select: { id: true } },
                embarque: { select: { numero: true, responsavelId: true, responsavel: { select: { nome: true } } } },
                caixaConferencias: { select: { conferido: true, conferidoEm: true } },
                devolucoes: { select: { numero: true, status: true } },
                contaReceber: {
                    select: {
                        status: true, valorTotal: true, origem: true,
                        parcelas: {
                            orderBy: { numeroParcela: 'asc' },
                            select: {
                                numeroParcela: true, valor: true, dataVencimento: true,
                                status: true, valorPago: true
                            }
                        }
                    }
                }
            }
        });

        const d10 = (v) => v?.toISOString?.().slice(0, 10) || null;
        const n2 = (v) => v == null ? null : Math.round(Number(v) * 100) / 100;
        const hoje = new Date().toISOString().slice(0, 10);

        // Caixa do responsável na data da entrega: mostra se a trava de fechamento
        // (que barra devolução pendente) chegou a ser exercida ou se o caixa ficou aberto.
        const responsaveis = [...new Set(pedidos.map(p => p.embarque?.responsavelId).filter(Boolean))];
        const datas = [...new Set(pedidos.map(p => d10(p.dataEntrega)).filter(Boolean))];
        const caixas = responsaveis.length && datas.length
            ? await prisma.caixaDiario.findMany({
                where: { vendedorId: { in: responsaveis }, dataReferencia: { in: datas } },
                select: { vendedorId: true, dataReferencia: true, status: true, fechadoEm: true, fechadoPorNome: true }
            })
            : [];
        const caixaDe = new Map(caixas.map(c => [`${c.vendedorId}|${c.dataReferencia}`, c]));

        const lista = pedidos.map(p => {
            const cr = p.contaReceber;
            const parcelas = cr?.parcelas || [];
            const emAberto = parcelas.filter(x => !['PAGO', 'CANCELADO'].includes(x.status));
            const valorEmAberto = emAberto.reduce((s, x) => s + Number(x.valor || 0), 0);
            const vencidas = emAberto.filter(x => d10(x.dataVencimento) < hoje).length;

            return {
                pedido: p.numero,
                cliente: p.cliente?.NomeFantasia || p.cliente?.Nome || '—',
                vendedor: p.vendedor?.nome || '—',
                dataVenda: d10(p.dataVenda),
                dataEntrega: d10(p.dataEntrega),
                statusEntrega: p.statusEntrega,
                motivo: p.motivoDevolucao?.slice(0, 120) || p.observacaoEntrega?.slice(0, 120) || null,
                valorPedido: n2(p.itens.reduce((s, i) => s + Number(i.quantidade) * Number(i.valor), 0)),
                itensMarcadosNaEntrega: p.itensDevolvidos.length,
                embarque: p.embarque ? `#${p.embarque.numero}` : null,
                responsavelEntrega: p.embarque?.responsavel?.nome || '—',
                conferidoNoCaixa: p.caixaConferencias.some(c => c.conferido),
                caixaDoDia: (() => {
                    const cx = caixaDe.get(`${p.embarque?.responsavelId}|${d10(p.dataEntrega)}`);
                    if (!cx) return 'sem caixa nesse dia';
                    return cx.status === 'FECHADO'
                        ? `FECHADO em ${d10(cx.fechadoEm)} por ${cx.fechadoPorNome || '—'}`
                        : cx.status;
                })(),
                especial: p.especial, bonificacao: p.bonificacao,
                situacaoCA: p.situacaoCA, statusEnvio: p.statusEnvio,
                devolucoesJaRegistradas: p.devolucoes.length,
                contaReceber: cr ? {
                    origem: cr.origem, status: cr.status, valorTotal: n2(cr.valorTotal),
                    parcelasEmAberto: emAberto.length, parcelasVencidas: vencidas,
                    valorEmAberto: n2(valorEmAberto)
                } : null
            };
        });

        // Só o que de fato ainda cobra o cliente
        const comTituloAberto = lista.filter(x => x.contaReceber && x.contaReceber.valorEmAberto > 0);

        const agrupa = (arr, chave) => arr.reduce((acc, x) => {
            const k = chave(x) || '—';
            acc[k] = acc[k] || { qtd: 0, valorEmAberto: 0 };
            acc[k].qtd++;
            acc[k].valorEmAberto = Math.round((acc[k].valorEmAberto + (x.contaReceber?.valorEmAberto || 0)) * 100) / 100;
            return acc;
        }, {});

        res.json({
            ok: true,
            filtro: { desde: req.query.desde || 'sem limite' },
            resumo: {
                entregasDevolvidasSemDevolucaoRegistrada: lista.length,
                comTituloAindaEmAberto: comTituloAberto.length,
                valorTotalEmAberto: n2(comTituloAberto.reduce((s, x) => s + x.contaReceber.valorEmAberto, 0)),
                semContaReceber: lista.filter(x => !x.contaReceber).length,
                naoConferidosNoCaixa: lista.filter(x => !x.conferidoNoCaixa).length
            },
            porResponsavelEntrega: agrupa(comTituloAberto, x => x.responsavelEntrega),
            porMesEntrega: agrupa(comTituloAberto, x => (x.dataEntrega || '').slice(0, 7)),
            comTituloAberto,
            semTituloAberto: lista.filter(x => !comTituloAberto.includes(x))
        });
    } catch (err) {
        console.error('[diag-devolucoes-pendentes]', err);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/devolucoes-registrar-retroativo[?confirmar=1][&pedidos=2320,2360][&semNota=1]
// Regulariza as devoluções que ficaram sem registro (ver diag acima) fazendo, por fora da tela,
// EXATAMENTE o que a conferência do Caixa faz: registra a devolução total (todos os itens do
// pedido), o que cancela as parcelas em aberto e os boletos/PIX, e emite a NF-e de devolução.
//
// Estoque: `creditarDevolucao` soma a mercadoria de volta. Como essa mercadoria voltou fisicamente
// há dias/semanas e o estoque do dia a dia já seguiu sem ela, creditar agora FURA o saldo — por
// isso, logo depois de registrar, esta rota lança um ajuste de SAÍDA da mesma quantidade
// (motivo AJUSTE_MANUAL, com o número do pedido na observação), deixando o saldo como estava.
// Use ?manterEstoque=1 para pular esse estorno (aí o crédito da devolução permanece).
//
// Sem ?confirmar=1 é simulação. Só mexe em pedido DEVOLVIDO (total) sem devolução registrada.
router.post('/devolucoes-registrar-retroativo', async (req, res) => {
    try {
        const devolucaoService = require('../services/devolucaoService');
        const estoqueService = require('../services/estoqueService');
        const filtroNumeros = (req.query.pedidos || '')
            .split(',').map(x => parseInt(x.trim(), 10)).filter(Boolean);
        const estornarEstoque = req.query.manterEstoque !== '1';
        const emitirNota = req.query.semNota !== '1';

        // A devolução precisa de um responsável de verdade (FK obrigatória) — quem aparece
        // como "registrado por" na aba Devoluções. Tem que ser dito explicitamente.
        const quem = (req.query.usuario || '').trim();
        let registradoPor = null;
        if (quem) {
            registradoPor = await prisma.vendedor.findFirst({
                where: { OR: [{ id: quem }, { nome: { contains: quem, mode: 'insensitive' } }], ativo: true },
                select: { id: true, nome: true }
            });
        }
        if (!registradoPor) {
            const candidatos = await prisma.vendedor.findMany({
                where: { ativo: true },
                select: { nome: true },
                orderBy: { nome: 'asc' }
            });
            return res.status(400).json({
                error: 'Informe ?usuario=<nome ou id> — é em nome dessa pessoa que a devolução fica registrada.',
                usuariosAtivos: candidatos.map(c => c.nome)
            });
        }

        const pedidos = await prisma.pedido.findMany({
            where: {
                statusEntrega: 'DEVOLVIDO',
                devolucaoFinalizada: false,
                cancelado: false,
                statusEnvio: { not: 'EXCLUIDO' },
                ...(filtroNumeros.length ? { numero: { in: filtroNumeros } } : {})
            },
            select: {
                id: true, numero: true, dataEntrega: true, motivoDevolucao: true,
                especial: true, bonificacao: true,
                cliente: { select: { Nome: true, NomeFantasia: true } },
                itens: { select: { produtoId: true, quantidade: true, valor: true } },
                contaReceber: { select: { parcelas: { select: { status: true, valor: true, valorPago: true } } } }
            },
            orderBy: { dataEntrega: 'asc' }
        });

        const resumo = (p) => ({
            pedido: p.numero,
            cliente: p.cliente?.NomeFantasia || p.cliente?.Nome || '—',
            entrega: p.dataEntrega?.toISOString().slice(0, 10) || null,
            itens: p.itens.length,
            valorEmAberto: Math.round((p.contaReceber?.parcelas || [])
                .filter(x => !['PAGO', 'CANCELADO'].includes(x.status))
                .reduce((s, x) => s + Number(x.valor) - Number(x.valorPago || 0), 0) * 100) / 100
        });

        if (req.query.confirmar !== '1') {
            return res.json({
                ok: true, dryRun: true,
                aviso: 'Adicione ?confirmar=1 para registrar de verdade (cancela parcelas/boletos e emite NF-e).',
                estornoDeEstoque: estornarEstoque ? 'sim — o crédito da devolução será desfeito por ajuste' : 'NÃO (manterEstoque=1)',
                emitirNota,
                registradoEmNomeDe: registradoPor.nome,
                seriamRegistrados: pedidos.map(resumo)
            });
        }

        const resultados = [];
        for (const p of pedidos) {
            const linha = { ...resumo(p), devolucao: null, nota: null, estoqueEstornado: 0, erros: [] };
            try {
                // 1. Registro da devolução — mesmo caminho do Caixa (total, todos os itens)
                const dev = await devolucaoService.criarContaAzul({
                    pedidoId: p.id,
                    itens: p.itens.map(i => ({ produtoId: i.produtoId, quantidade: Number(i.quantidade) })),
                    motivo: p.motivoDevolucao || 'Devolução total na entrega',
                    observacao: 'Registro retroativo (admin) — devolução que ficou sem lançamento no Caixa.',
                    registradoPorId: registradoPor.id
                });
                linha.devolucao = { numero: dev.numero, valor: Number(dev.valorTotal), escopo: dev.escopo };
                linha.boletosCancelados = dev.cobrancasCanceladas || 0;

                // 2. Estoque: desfaz o crédito, senão o saldo fura (mercadoria voltou semanas atrás)
                if (estornarEstoque) {
                    for (const i of p.itens) {
                        try {
                            await estoqueService.ajustar({
                                produtoId: i.produtoId,
                                pedidoId: p.id,
                                tipo: 'SAIDA',
                                quantidade: Number(i.quantidade),
                                motivo: 'AJUSTE_MANUAL',
                                observacao: `Estorno do crédito da devolução retroativa do pedido #${p.numero} (mercadoria já baixada do estoque na época).`
                            });
                            linha.estoqueEstornado++;
                        } catch (e) {
                            linha.erros.push(`estoque ${i.produtoId}: ${e.message}`);
                        }
                    }
                }

                // 3. NF-e de devolução — igual ao ModalDevolucao: falha aqui não desfaz o registro.
                // `!p.bonificacao` FICA (09/2026): este registro retroativo cria a devolução como
                // CONTA_AZUL; a BN# com nota tem caminho próprio (despacho em `emitirDevolucao`)
                // e fica fora daqui de propósito.
                if (emitirNota && !p.especial && !p.bonificacao) {
                    try {
                        const emissao = require('../services/focusNfeEmissaoService');
                        const nota = await emissao.emitirDevolucao(dev.id);
                        linha.nota = { numero: nota?.numero || null, status: nota?.status || null };
                    } catch (e) {
                        linha.erros.push(`NF-e: ${e.message}`);
                    }
                }
            } catch (err) {
                linha.erros.push(err.message);
            }
            resultados.push(linha);
        }

        res.json({
            ok: true,
            registrados: resultados.filter(r => r.devolucao).length,
            comErro: resultados.filter(r => r.erros.length > 0).length,
            notasEmitidas: resultados.filter(r => r.nota?.numero).length,
            boletosCancelados: resultados.reduce((s, r) => s + (r.boletosCancelados || 0), 0),
            resultados
        });
    } catch (err) {
        console.error('[devolucoes-registrar-retroativo]', err);
        res.status(500).json({ error: err.message });
    }
});

// ═══════════════════════════════════════════════════════════════════════════
// CANHOTO DA NOTA FISCAL — backfill e diagnóstico em produção
// (o mutirão também roda pela aba Canhotos; estas rotas existem para rodar o mês
//  inteiro de fora e para conferir se o gancho da emissão está registrando.)
// ═══════════════════════════════════════════════════════════════════════════

/** 'YYYY-MM' → { de: 'YYYY-MM-01', ate: último dia do mês }. Aceita de/ate direto. */
function periodoDoMes(body) {
    const de = String(body?.de || '').trim();
    const ate = String(body?.ate || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(de) && /^\d{4}-\d{2}-\d{2}$/.test(ate)) return { de, ate };
    const mes = String(body?.mes || '').trim();
    if (!/^\d{4}-\d{2}$/.test(mes)) return null;
    const [ano, m] = mes.split('-').map(Number);
    const ultimo = new Date(Date.UTC(ano, m, 0)).getUTCDate();
    return { de: `${mes}-01`, ate: `${mes}-${String(ultimo).padStart(2, '0')}` };
}

// POST /api/admin-exec/canhotos-backfill  { mes: '2026-08' }  ou  { de, ate }
// Idempotente: rodar de novo devolve criados: 0.
router.post('/canhotos-backfill', async (req, res) => {
    try {
        const periodo = periodoDoMes(req.body);
        if (!periodo) return res.status(400).json({ error: "Informe { mes: 'YYYY-MM' } ou { de, ate } em YYYY-MM-DD." });
        const canhotoService = require('../services/canhotoService');
        const r = await canhotoService.backfill(periodo);
        res.json({ ok: true, ...periodo, ...r });
    } catch (err) {
        console.error('[canhotos-backfill]', err);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/canhotos-diag?mes=2026-08
// Mostra a config, os contadores do mês e — o que importa — o BURACO: notas
// autorizadas no período que ainda não viraram canhoto (gancho da emissão falhando).
router.get('/canhotos-diag', async (req, res) => {
    try {
        const periodo = periodoDoMes(req.query);
        if (!periodo) return res.status(400).json({ error: "Informe ?mes=YYYY-MM (ou ?de=&ate= em YYYY-MM-DD)." });
        const canhotoService = require('../services/canhotoService');
        const canhotoConfig = require('../config/canhotoConfig');

        const ini = new Date(`${periodo.de}T00:00:00-03:00`);
        const fim = new Date(`${periodo.ate}T23:59:59.999-03:00`);

        const cfg = await canhotoConfig.get();
        // autocura: false de propósito — o diagnóstico mede o buraco, não o tapa.
        const lista = await canhotoService.listarPeriodo({ ...periodo, autocura: false });

        // Notas do app autorizadas no período que ainda não têm canhoto.
        // O filtro pelo PEDIDO é essencial: nota de pedido especial/cancelado nunca vira
        // canhoto por regra, e sem este filtro ela apareceria eternamente como "faltando
        // registrar" — mandando quem lê o diagnóstico caçar um buraco que não existe.
        // ⚠️ 09/2026: a BONIFICAÇÃO marcada "com nota" AGORA vira canhoto (ver
        // `canhotoService.pedidoElegivel`). Com o antigo `bonificacao: false` aqui, um
        // canhoto de BN# que não fosse registrado ficaria INVISÍVEL no diagnóstico — o
        // buraco existiria e não seria medido. Os dois OR vão dentro de um AND: dois `OR`
        // irmãos no mesmo objeto se atropelam em silêncio.
        const PEDIDO_ELEGIVEL_CANHOTO = {
            especial: false,
            cancelado: false,
            statusEnvio: { not: 'EXCLUIDO' },
            AND: [
                // situacaoCA é nullable e `notIn` do Prisma EXCLUI linhas null.
                { OR: [{ situacaoCA: null }, { situacaoCA: { notIn: ['CANCELADO', 'EXCLUIDO'] } }] },
                { OR: [{ bonificacao: false }, { bonificacao: true, nfBonificacao: true }] },
            ],
        };
        const notasApp = await prisma.notaFiscalApp.findMany({
            where: {
                status: 'AUTORIZADO',
                ambiente: 'producao',
                chave: { not: null },
                criadoEm: { gte: ini, lte: fim },
                pedido: PEDIDO_ELEGIVEL_CANHOTO,
            },
            select: { id: true, chave: true, numero: true, tipo: true, criadoEm: true },
            take: 5000,
        });
        // Notas antigas do Conta Azul (moram em Pedido.nfeChave) no período.
        // situacaoCA é nullable e `notIn` do Prisma EXCLUI linhas null — OR explícito.
        const pedidosCA = await prisma.pedido.findMany({
            where: {
                nfeChave: { not: null },
                dataVenda: { gte: ini, lte: fim },
                especial: false,
                bonificacao: false,
                cancelado: false,
                statusEnvio: { not: 'EXCLUIDO' },
                OR: [{ situacaoCA: null }, { situacaoCA: { notIn: ['CANCELADO', 'EXCLUIDO'] } }],
            },
            select: { id: true, numero: true, nfeChave: true, nfeNumero: true, dataVenda: true },
            take: 5000,
        });

        // Nota AUTORIZADA e SEM chave: não vira canhoto (a chave é a identidade do
        // módulo) e por isso escapava do diagnóstico — o buraco existia e não era medido.
        // Se este número não for zero, o problema é ANTES do canhoto: a Focus autorizou
        // e nós não gravamos a chave (webhook perdido / retorno incompleto).
        const autorizadasSemChave = await prisma.notaFiscalApp.findMany({
            where: {
                status: 'AUTORIZADO',
                ambiente: 'producao',
                chave: null,
                criadoEm: { gte: ini, lte: fim },
                pedido: PEDIDO_ELEGIVEL_CANHOTO, // inclui a BN# "com nota" (ver acima)
            },
            select: { id: true, ref: true, numero: true, tipo: true, criadoEm: true },
            take: 200,
        });

        const chaves = [...new Set([
            ...notasApp.map(n => String(n.chave).replace(/\D/g, '')),
            ...pedidosCA.map(p => String(p.nfeChave).replace(/\D/g, '')),
        ])].filter(c => c.length === 44);

        const controladas = new Set();
        for (let i = 0; i < chaves.length; i += 500) {
            const bloco = await prisma.canhotoNota.findMany({
                where: { chave: { in: chaves.slice(i, i + 500) } },
                select: { chave: true },
            });
            bloco.forEach(c => controladas.add(c.chave));
        }

        const semCanhotoApp = notasApp.filter(n => !controladas.has(String(n.chave).replace(/\D/g, '')));
        const semCanhotoCA = pedidosCA.filter(p => !controladas.has(String(p.nfeChave).replace(/\D/g, '')));

        res.json({
            ok: true,
            ...periodo,
            config: cfg,
            pastaFisica: lista.pastaFisica,
            contadores: lista.contadores,
            universo: { notasApp: notasApp.length, pedidosComNotaCA: pedidosCA.length, chavesDistintas: chaves.length },
            // Se estes números não forem zero, o gancho da emissão não registrou:
            // rode POST /canhotos-backfill do mesmo mês para tapar.
            faltandoRegistrar: {
                app: semCanhotoApp.length,
                ca: semCanhotoCA.length,
                exemplosApp: semCanhotoApp.slice(0, 5).map(n => ({ chave: n.chave, numero: n.numero, tipo: n.tipo, criadoEm: n.criadoEm })),
                exemplosCA: semCanhotoCA.slice(0, 5).map(p => ({ chave: p.nfeChave, nfeNumero: p.nfeNumero, pedido: p.numero, dataVenda: p.dataVenda })),
            },
            // Buraco ANTES do canhoto: a Focus autorizou e a chave não foi gravada.
            // O backfill NÃO resolve — é preciso reconsultar a nota na Focus.
            autorizadasSemChave: {
                total: autorizadasSemChave.length,
                exemplos: autorizadasSemChave.slice(0, 5).map(n => ({ ref: n.ref, numero: n.numero, tipo: n.tipo, criadoEm: n.criadoEm })),
            },
            alerta: lista.alerta.slice(0, 20),
        });
    } catch (err) {
        console.error('[canhotos-diag]', err);
        res.status(500).json({ error: err.message });
    }
});

// ── GET /diag-receber-saude?limiteAmostra=15 — raio-x SOMENTE LEITURA do Contas a Receber ──
// Mede em produção o tamanho de 7 problemas já confirmados na leitura do código.
// NÃO escreve nada: só findMany/$queryRaw de SELECT. Cada bloco é isolado —
// se um falhar, ele devolve { erro } e os outros continuam.
router.get('/diag-receber-saude', async (req, res) => {
    const t0 = Date.now();
    const LIM = Math.min(50, Math.max(1, parseInt(req.query.limiteAmostra, 10) || 15));
    const n2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
    const num = (v) => (v === null || v === undefined ? 0 : Number(v));
    const dia = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
    const bloco = async (nome, fn) => {
        try { return await fn(); }
        catch (e) { console.error(`[diag-receber-saude:${nome}]`, e); return { erro: e.message }; }
    };

    // Trechos de SQL reaproveitados (somente SELECT)
    const JOINS = `
        FROM parcelas p
        JOIN contas_receber cr ON cr.id = p.conta_receber_id
        LEFT JOIN pedidos ped ON ped.id = cr.pedido_id
        LEFT JOIN clientes c ON c."UUID" = cr.cliente_id`;
    const IDENT = `ped.numero AS pedido, COALESCE(NULLIF(c."NomeFantasia", ''), c."Nome") AS cliente`;

    // ────────────────────────────────────────────────────────────────────────
    // Base compartilhada dos blocos de devolução (1, 6 e 7b).
    // Duas consultas em lote (parcelas do snapshot + linhas de desconto) — sem N+1.
    // ────────────────────────────────────────────────────────────────────────
    let devBase = null, devBaseErro = null;
    try {
        const devolucoes = await prisma.devolucao.findMany({
            where: { status: 'ATIVA' },
            select: {
                numero: true, escopo: true, dataDevolucao: true,
                valorTotal: true, snapshotParcelas: true,
                pedidoOriginal: { select: { numero: true, especial: true } },
                cliente: { select: { Nome: true, NomeFantasia: true } }
            }
        });

        // Valor ATUAL das parcelas que estão no snapshot (lotes de 500 ids)
        const idsSnap = [];
        for (const d of devolucoes) {
            const snap = Array.isArray(d.snapshotParcelas) ? d.snapshotParcelas : [];
            for (const s of snap) if (s && s.id) idsSnap.push(s.id);
        }
        const idsUnicos = [...new Set(idsSnap)];
        const atual = new Map();
        for (let i = 0; i < idsUnicos.length; i += 500) {
            const lote = await prisma.parcela.findMany({
                where: { id: { in: idsUnicos.slice(i, i + 500) } },
                select: { id: true, valor: true, status: true }
            });
            for (const p of lote) atual.set(p.id, p);
        }

        // Descontos lançados por aplicarDevolucaoLocalApp (backend/routes/devolucaoRoutes.js:46).
        // O motivo é EXATAMENTE "Devolução TOTAL #<numero>" / "Devolução PARCIAL #<numero>".
        // O motivo do caixa ("Devolução de mercadoria (conferência do caixa)") não casa com o
        // regex abaixo — de propósito: aquele caminho não é o abatimento duplicado.
        const RX = /^Devolução (TOTAL|PARCIAL) #(\d+)$/;
        const porMotivo = new Map();
        // Restringe pelas parcelas do snapshot (parcela_id é indexado). Sem isso o filtro cai
        // só em estornado/origem/motivoDesconto — nenhum deles indexado — e vira seq scan da
        // tabela inteira. É seguro: aplicarDevolucaoLocalApp (devolucaoRoutes.js:36) só lança
        // desconto em parcela da MESMA conta a receber, e o snapshot guarda todas as parcelas
        // dessa conta (devolucaoService.js:191).
        for (let i = 0; i < idsUnicos.length; i += 500) {
            const linhas = await prisma.pagamentoParcela.findMany({
                where: {
                    parcelaId: { in: idsUnicos.slice(i, i + 500) },
                    estornado: false,
                    origem: 'DEVOLUCAO',
                    motivoDesconto: { startsWith: 'Devolução ' }
                },
                select: { valorDesconto: true, motivoDesconto: true }
            });
            for (const l of linhas) {
                const m = l.motivoDesconto || '';
                if (!RX.test(m)) continue;
                porMotivo.set(m, n2((porMotivo.get(m) || 0) + num(l.valorDesconto)));
            }
        }

        devBase = devolucoes.map(d => {
            const snap = Array.isArray(d.snapshotParcelas) ? d.snapshotParcelas : [];
            let reducao = 0, canceladas = 0, valorCancelado = 0;
            for (const s of snap) {
                const at = s && s.id ? atual.get(s.id) : null;
                if (!at) continue;                        // parcela apagada: não dá para medir
                const dif = num(s.valor) - num(at.valor);
                if (dif > 0) reducao += dif;              // só o que DIMINUIU conta como abatimento
                // Devolução TOTAL não reduz valor: _criar CANCELA as parcelas em aberto.
                // Contabilizado à parte para o relatório não parecer que "não abateu nada".
                if (at.status === 'CANCELADO' && s.status !== 'CANCELADO') {
                    canceladas += 1;
                    valorCancelado += num(s.valor);
                }
            }
            const desconto = porMotivo.get(`Devolução ${d.escopo} #${d.numero}`) || 0;
            return {
                numero: d.numero,
                escopo: d.escopo,
                data: dia(d.dataDevolucao),
                pedido: d.pedidoOriginal?.numero ?? null,
                especial: d.pedidoOriginal?.especial ?? null,
                cliente: d.cliente?.NomeFantasia || d.cliente?.Nome || null,
                valorTotal: n2(d.valorTotal),
                reducao: n2(reducao),
                desconto: n2(desconto),
                parcelasCanceladas: canceladas,
                valorCancelado: n2(valorCancelado),
                temSnapshot: snap.length > 0,
                // Motivo provável de não ter abatido nada: quando a devolução foi registrada
                // as parcelas já estavam todas pagas/canceladas (o snapshot é o "antes").
                parcelasJaPagas: snap.length > 0
                    ? snap.every(s => ['PAGO', 'CANCELADO'].includes(s?.status))
                    : null
            };
        });
    } catch (e) {
        console.error('[diag-receber-saude:baseDevolucoes]', e);
        devBaseErro = e.message;
    }
    const semBase = { erro: devBaseErro || 'base de devoluções indisponível' };

    // 1) Devolução abatida em DOBRO (redução da parcela + desconto no ledger)
    const devolucaoAbatidaEmDobro = devBaseErro ? semBase : await bloco('devolucaoAbatidaEmDobro', async () => {
        const casos = devBase
            .filter(d => d.temSnapshot && d.reducao > 0.01 && d.desconto > 0.01)
            .map(d => ({ ...d, duplicadoEstimado: n2(Math.min(d.reducao, d.desconto)) }))
            .sort((a, b) => b.duplicadoEstimado - a.duplicadoEstimado);
        return {
            quantidade: casos.length,
            valorTotal: n2(casos.reduce((s, x) => s + x.duplicadoEstimado, 0)),
            amostra: casos.slice(0, LIM).map(x => ({
                numero: x.numero, escopo: x.escopo, data: x.data, pedido: x.pedido,
                cliente: x.cliente, valorTotal: x.valorTotal,
                reducao: x.reducao, desconto: x.desconto, duplicadoEstimado: x.duplicadoEstimado
            }))
        };
    });

    // 2) Parcela QUITADA que recebeu menos do que valia
    const parcelaQuitadaRecebendoMenos = await bloco('parcelaQuitadaRecebendoMenos', async () => {
        const COND = `p.status = 'PAGO'
            AND (COALESCE(p.valor_pago,0) + COALESCE(p.valor_desconto_total,0)) < p.valor - 0.01`;
        const [tot] = await prisma.$queryRawUnsafe(`
            SELECT COUNT(*)::int AS quantidade,
                   COALESCE(SUM(p.valor - COALESCE(p.valor_pago,0) - COALESCE(p.valor_desconto_total,0)),0)::float8 AS valor_total
            FROM parcelas p WHERE ${COND}`);
        const linhas = await prisma.$queryRawUnsafe(`
            SELECT ${IDENT}, COALESCE(ped.especial, cr.origem = 'ESPECIAL') AS especial,
                   p.numero_parcela::int AS numero_parcela,
                   p.valor::float8 AS valor,
                   COALESCE(p.valor_pago,0)::float8 AS valor_pago,
                   COALESCE(p.valor_desconto_total,0)::float8 AS valor_desconto_total,
                   (p.valor - COALESCE(p.valor_pago,0) - COALESCE(p.valor_desconto_total,0))::float8 AS falta,
                   p.data_pagamento,
                   EXISTS (SELECT 1 FROM pagamentos_parcela pp
                            WHERE pp.parcela_id = p.id AND pp.estornado = false) AS tem_ledger
            ${JOINS}
            WHERE ${COND}
            ORDER BY falta DESC
            LIMIT $1`, LIM);
        return {
            quantidade: Number(tot?.quantidade || 0),
            valorTotal: n2(tot?.valor_total),
            amostra: linhas.map(l => ({
                pedido: l.pedido, cliente: l.cliente, numeroParcela: l.numero_parcela,
                valor: n2(l.valor), valorPago: n2(l.valor_pago),
                valorDescontoTotal: n2(l.valor_desconto_total), falta: n2(l.falta),
                dataPagamento: dia(l.data_pagamento), especial: !!l.especial, temLedger: !!l.tem_ledger
            }))
        };
    });

    // 3) Parcela PAGA sem nenhuma linha no ledger (pagamentos_parcela)
    const parcelaPagaSemLedger = await bloco('parcelaPagaSemLedger', async () => {
        const COND = `p.status = 'PAGO' AND COALESCE(p.valor_pago,0) > 0
            AND NOT EXISTS (SELECT 1 FROM pagamentos_parcela pp
                             WHERE pp.parcela_id = p.id AND pp.estornado = false)`;
        const grupos = await prisma.$queryRawUnsafe(`
            SELECT COALESCE(ped.especial, cr.origem = 'ESPECIAL') AS especial,
                   COUNT(*)::int AS quantidade,
                   COALESCE(SUM(p.valor_pago),0)::float8 AS valor_total
            ${JOINS}
            WHERE ${COND}
            GROUP BY 1`);
        const acha = (esp) => grupos.find(g => !!g.especial === esp) || { quantidade: 0, valor_total: 0 };
        const esp = acha(true), nesp = acha(false);
        const linhas = await prisma.$queryRawUnsafe(`
            SELECT ${IDENT}, COALESCE(ped.especial, cr.origem = 'ESPECIAL') AS especial,
                   p.numero_parcela::int AS numero_parcela,
                   p.valor::float8 AS valor,
                   COALESCE(p.valor_pago,0)::float8 AS valor_pago,
                   COALESCE(p.valor_desconto_total,0)::float8 AS valor_desconto_total,
                   p.data_pagamento, p.data_vencimento
            ${JOINS}
            WHERE ${COND}
            ORDER BY p.valor_pago DESC
            LIMIT $1`, LIM);
        return {
            quantidade: Number(esp.quantidade) + Number(nesp.quantidade),
            valorTotal: n2(Number(esp.valor_total) + Number(nesp.valor_total)),
            especiais: { quantidade: Number(esp.quantidade), valorTotal: n2(esp.valor_total) },
            naoEspeciais: { quantidade: Number(nesp.quantidade), valorTotal: n2(nesp.valor_total) },
            amostra: linhas.map(l => ({
                pedido: l.pedido, cliente: l.cliente, numeroParcela: l.numero_parcela,
                valor: n2(l.valor), valorPago: n2(l.valor_pago),
                valorDescontoTotal: n2(l.valor_desconto_total),
                dataVencimento: dia(l.data_vencimento), dataPagamento: dia(l.data_pagamento),
                especial: !!l.especial
            }))
        };
    });

    // 4) Parcela ZERADA ainda em aberto (cobrança de R$ 0,00 que nunca fecha)
    const parcelaZeradaEmAberto = await bloco('parcelaZeradaEmAberto', async () => {
        const COND = `p.status IN ('PENDENTE','PARCIAL','VENCIDO') AND p.valor <= 0.009`;
        const [tot] = await prisma.$queryRawUnsafe(`
            SELECT COUNT(*)::int AS quantidade, COALESCE(SUM(p.valor),0)::float8 AS valor_total
            FROM parcelas p WHERE ${COND}`);
        const linhas = await prisma.$queryRawUnsafe(`
            SELECT ${IDENT}, p.numero_parcela::int AS numero_parcela,
                   p.valor::float8 AS valor, p.data_vencimento, p.status
            ${JOINS}
            WHERE ${COND}
            ORDER BY p.data_vencimento DESC
            LIMIT $1`, LIM);
        return {
            quantidade: Number(tot?.quantidade || 0),
            valorTotal: n2(tot?.valor_total),
            amostra: linhas.map(l => ({
                pedido: l.pedido, cliente: l.cliente, numeroParcela: l.numero_parcela,
                valor: n2(l.valor), dataVencimento: dia(l.data_vencimento), status: l.status
            }))
        };
    });

    // 5) Régua CEGA: título em aberto que a cobrança automática nunca enxerga porque
    //    o pedido tem situacaoCA NULL e o filtro usa notIn (backend/services/cobrancaService.js:207)
    const reguaCega = await bloco('reguaCega', async () => {
        const COND = `p.status IN ('PENDENTE','PARCIAL','VENCIDO')
            AND (p.valor - COALESCE(p.valor_pago,0) - COALESCE(p.valor_desconto_total,0)) > 0.01
            AND cr.status IN ('ABERTO','PARCIAL')
            AND ped.id IS NOT NULL
            AND ped.situacao_ca IS NULL
            AND ped.status_envio <> 'EXCLUIDO'
            AND ped.bonificacao = false`;
        const [tot] = await prisma.$queryRawUnsafe(`
            SELECT COUNT(*)::int AS quantidade,
                   COALESCE(SUM(p.valor - COALESCE(p.valor_pago,0) - COALESCE(p.valor_desconto_total,0)),0)::float8 AS valor_total,
                   COUNT(*) FILTER (WHERE p.data_vencimento < CURRENT_DATE)::int AS vencidas,
                   COALESCE(SUM(p.valor - COALESCE(p.valor_pago,0) - COALESCE(p.valor_desconto_total,0))
                            FILTER (WHERE p.data_vencimento < CURRENT_DATE),0)::float8 AS valor_vencido
            ${JOINS}
            WHERE ${COND}`);
        const linhas = await prisma.$queryRawUnsafe(`
            SELECT ${IDENT}, p.numero_parcela::int AS numero_parcela,
                   p.data_vencimento, p.status,
                   (p.valor - COALESCE(p.valor_pago,0) - COALESCE(p.valor_desconto_total,0))::float8 AS devido,
                   (p.data_vencimento < CURRENT_DATE) AS vencida
            ${JOINS}
            WHERE ${COND}
            ORDER BY devido DESC
            LIMIT $1`, LIM);
        return {
            quantidade: Number(tot?.quantidade || 0),
            valorTotal: n2(tot?.valor_total),
            vencidasHoje: Number(tot?.vencidas || 0),
            valorVencido: n2(tot?.valor_vencido),
            amostra: linhas.map(l => ({
                pedido: l.pedido, cliente: l.cliente, numeroParcela: l.numero_parcela,
                vencimento: dia(l.data_vencimento), status: l.status,
                devido: n2(l.devido), vencida: !!l.vencida
            }))
        };
    });

    // 6) Devolução ATIVA que não abateu NADA (nem redução, nem desconto)
    const devolucaoSemAbatimento = devBaseErro ? semBase : await bloco('devolucaoSemAbatimento', async () => {
        const casos = devBase
            .filter(d => d.reducao <= 0.01 && d.desconto <= 0.01)
            .sort((a, b) => b.valorTotal - a.valorTotal);
        // Quantos desses, na verdade, foram abatidos por CANCELAMENTO da parcela (devolução TOTAL)
        const porCancelamento = casos.filter(d => d.parcelasCanceladas > 0);
        const resto = casos.filter(d => !(d.parcelasCanceladas > 0));
        // O que sobra são situações MUITO diferentes — juntar tudo num número só engana:
        //  (a) semContaReceber  → não existia snapshot/conta a receber: não havia o que abater. NÃO é perda.
        //  (b) parcelasJaPagas  → quando a devolução foi registrada as parcelas já estavam todas
        //                         pagas/canceladas: o cliente pagou e NÃO recebeu o valor de volta.
        //                         É o único bolo que representa dinheiro que ficou com a empresa.
        //  (c) semExplicacao    → snapshot existe, as parcelas não estavam todas pagas e mesmo assim
        //                         nada foi reduzido nem descontado. Conferir caso a caso.
        const semCR = resto.filter(d => !d.temSnapshot);
        const jaPagas = resto.filter(d => d.temSnapshot && d.parcelasJaPagas === true);
        const semExplicacao = resto.filter(d => d.temSnapshot && d.parcelasJaPagas !== true);
        const soma = (arr) => n2(arr.reduce((s, x) => s + x.valorTotal, 0));
        const resumoCaso = (x) => ({
            numero: x.numero, escopo: x.escopo, data: x.data, pedido: x.pedido,
            cliente: x.cliente, valorTotal: x.valorTotal, especial: x.especial
        });
        return {
            quantidade: casos.length,
            valorTotal: soma(casos),
            abatidosPorCancelamentoDeParcela: {
                quantidade: porCancelamento.length,
                valorTotal: soma(porCancelamento),
                observacao: 'devolução TOTAL cancela a parcela em vez de reduzir o valor — aqui NÃO houve perda, o abatimento existiu por outro caminho'
            },
            semContaReceber: {
                quantidade: semCR.length,
                valorTotal: soma(semCR),
                observacao: 'devolução sem snapshot de parcelas (pedido sem conta a receber) — não havia o que abater. NÃO é perda.'
            },
            parcelasJaPagas: {
                quantidade: jaPagas.length,
                valorTotal: soma(jaPagas),
                observacao: 'ESTE é o número que dói: as parcelas já estavam pagas/canceladas quando a devolução foi registrada — o cliente pagou, devolveu a mercadoria e não recebeu o valor de volta.',
                amostra: jaPagas.slice(0, LIM).map(resumoCaso)
            },
            semExplicacao: {
                quantidade: semExplicacao.length,
                valorTotal: soma(semExplicacao),
                observacao: 'snapshot existe, as parcelas não estavam todas pagas e ainda assim nada foi reduzido nem descontado — conferir caso a caso',
                amostra: semExplicacao.slice(0, LIM).map(resumoCaso)
            },
            amostra: casos.slice(0, LIM).map(x => ({
                numero: x.numero, escopo: x.escopo, data: x.data, pedido: x.pedido,
                cliente: x.cliente, valorTotal: x.valorTotal, especial: x.especial,
                temSnapshot: x.temSnapshot, parcelasJaPagas: x.parcelasJaPagas,
                parcelasCanceladas: x.parcelasCanceladas, valorCancelado: x.valorCancelado,
                classificacao: x.parcelasCanceladas > 0
                    ? 'abatidoPorCancelamentoDeParcela'
                    : (!x.temSnapshot ? 'semContaReceber'
                        : (x.parcelasJaPagas === true ? 'parcelasJaPagas' : 'semExplicacao')),
                motivoProvavel: x.parcelasCanceladas > 0
                    ? `abatido por CANCELAMENTO de ${x.parcelasCanceladas} parcela(s) (R$ ${x.valorCancelado.toFixed(2)}) — devolução TOTAL não reduz valor, cancela a parcela`
                    : x.parcelasJaPagas === true
                        ? 'parcelas já estavam pagas/canceladas quando a devolução foi registrada'
                        : (x.temSnapshot ? 'snapshot existe mas nenhuma parcela foi reduzida nem descontada'
                            : 'devolução sem snapshot de parcelas (pedido sem conta a receber?)')
            }))
        };
    });

    // 7) Outros
    const outros = await bloco('outros', async () => {
        const [ctd] = await prisma.$queryRawUnsafe(`
            SELECT COUNT(*)::int AS quantidade, COALESCE(SUM(cr.valor_total),0)::float8 AS valor_total
            FROM contas_receber cr WHERE cr.status = 'DEVOLVIDO'`);

        let sobraPerdida;
        if (devBaseErro) {
            sobraPerdida = semBase;
        } else {
            // Devolução TOTAL NÃO reduz o valor da parcela: ela CANCELA a parcela
            // (devolucaoService.js:243). Se a conta parasse em reducao+desconto, TODA devolução
            // TOTAL apareceria como "sobra = valor integral" — o número saía inflado sempre que
            // houvesse uma TOTAL na base. O cancelamento é abatimento de verdade e entra na soma.
            const casos = devBase
                .map(d => ({
                    ...d,
                    abatido: n2(d.reducao + d.desconto + d.valorCancelado),
                    sobra: n2(d.valorTotal - (d.reducao + d.desconto + d.valorCancelado))
                }))
                .filter(d => d.sobra > 0.01)
                .sort((a, b) => b.sobra - a.sobra);
            sobraPerdida = {
                quantidade: casos.length,
                valorTotal: n2(casos.reduce((s, x) => s + x.sobra, 0)),
                formula: 'sobra = valorTotal da devolução − (reducao de parcela + desconto no ledger + valor das parcelas CANCELADAS)',
                amostra: casos.slice(0, LIM).map(x => ({
                    numero: x.numero, escopo: x.escopo, data: x.data, pedido: x.pedido,
                    cliente: x.cliente, valorTotal: x.valorTotal,
                    reducao: x.reducao, desconto: x.desconto,
                    parcelasCanceladas: x.parcelasCanceladas, valorCancelado: x.valorCancelado,
                    abatido: x.abatido, sobra: x.sobra
                }))
            };
        }

        return {
            contasStatusDevolvido: {
                quantidade: Number(ctd?.quantidade || 0),
                valorTotal: n2(ctd?.valor_total),
                observacao: "status 'DEVOLVIDO' não existe na lista oficial da conta (ABERTO|PARCIAL|QUITADO|CANCELADO) — some dos filtros da tela"
            },
            devolucaoSobraPerdida: sobraPerdida
        };
    });

    // ── Resumo legível (é o que vai ser mostrado ao dono) ──
    // Envolvido em try/catch: se a montagem do resumo estourar (campo faltando num bloco que
    // devolveu { erro }, por ex.), o Express responderia o HTML da página de erro 500 e quem
    // chama a rota receberia algo que não é JSON. Aqui sempre sai JSON.
    try {
    const lin = (b, texto, extra) => (b && b.erro)
        ? { problema: texto, erro: b.erro }
        : { problema: texto, quantidade: b.quantidade, valorTotal: b.valorTotal, ...(extra || {}) };

    res.json({
        ok: true,
        geradoEm: new Date().toISOString(),
        limiteAmostra: LIM,
        tempoMs: Date.now() - t0,
        resumo: {
            devolucaoAbatidaEmDobro: lin(devolucaoAbatidaEmDobro,
                'Devoluções que abateram DUAS vezes (parcela reduzida + desconto no ledger). valorTotal = quanto o cliente deixou de dever a mais.'),
            parcelaQuitadaRecebendoMenos: lin(parcelaQuitadaRecebendoMenos,
                'Parcelas marcadas como PAGAS recebendo menos do que valiam. valorTotal = dinheiro que ficou faltando.'),
            parcelaPagaSemLedger: (parcelaPagaSemLedger && parcelaPagaSemLedger.erro)
                ? { problema: 'Parcelas pagas sem histórico de recebimento', erro: parcelaPagaSemLedger.erro }
                : {
                    problema: 'Parcelas PAGAS sem nenhuma linha de recebimento no histórico (não dá para saber quem baixou nem em que conta entrou).',
                    quantidade: parcelaPagaSemLedger.quantidade,
                    valorTotal: parcelaPagaSemLedger.valorTotal,
                    especiais: parcelaPagaSemLedger.especiais,
                    naoEspeciais: parcelaPagaSemLedger.naoEspeciais
                },
            parcelaZeradaEmAberto: lin(parcelaZeradaEmAberto,
                'Parcelas de R$ 0,00 ainda em aberto — aparecem como cobrança que nunca fecha.'),
            reguaCega: lin(reguaCega,
                'Títulos em aberto que a régua de cobrança NUNCA enxerga (pedido sem situação do CA). valorTotal = TODO o valor represado, inclusive o que ainda nem venceu — o número ACIONÁVEL hoje é vencidasHoje/valorVencido, porque a régua real só olha vencimento até o limite futuro dos lembretes (cobrancaService.js:193).',
                { vencidasHoje: reguaCega.vencidasHoje, valorVencido: reguaCega.valorVencido }),
            devolucaoSemAbatimento: lin(devolucaoSemAbatimento,
                'Devoluções ATIVAS sem redução de parcela nem desconto no ledger. O total NÃO é perda: parte foi abatida CANCELANDO a parcela (devolução TOTAL) e parte nem tinha conta a receber. O número que dói é "parcelasJaPagas" — cliente pagou, devolveu e não recebeu de volta.',
                {
                    abatidosPorCancelamentoDeParcela: devolucaoSemAbatimento.abatidosPorCancelamentoDeParcela,
                    semContaReceber: devolucaoSemAbatimento.semContaReceber,
                    parcelasJaPagas: devolucaoSemAbatimento.parcelasJaPagas,
                    semExplicacao: devolucaoSemAbatimento.semExplicacao
                }),
            outros: (outros && outros.erro) ? { erro: outros.erro } : {
                contasStatusDevolvido: outros.contasStatusDevolvido.quantidade,
                devolucaoSobraPerdidaQuantidade: outros.devolucaoSobraPerdida?.quantidade ?? null,
                devolucaoSobraPerdidaValor: outros.devolucaoSobraPerdida?.valorTotal ?? null,
                devolucaoSobraPerdidaFormula: outros.devolucaoSobraPerdida?.formula ?? null
            }
        },
        devolucaoAbatidaEmDobro,
        parcelaQuitadaRecebendoMenos,
        parcelaPagaSemLedger,
        parcelaZeradaEmAberto,
        reguaCega,
        devolucaoSemAbatimento,
        outros
    });
    } catch (err) {
        console.error('[diag-receber-saude:resumo]', err);
        if (!res.headersSent) res.status(500).json({ ok: false, erro: err.message });
    }
});

// =============================================================================
// POST /recalcular-custo-todos — recalcula o custo de TODOS os alvos pela regra nova
// (compras VÁLIDAS mais recentes que cobrem o estoqueAtual — custoCompraCalculo).
//
// MODO PADRÃO = SIMULAÇÃO (dryRun): NÃO grava nada, só devolve a prévia do que mudaria.
// Para APLICAR de verdade, chame com dryRun=0 (ou aplicar=1) EXPLICITAMENTE.
//
//   Simular (padrão, seguro):
//     curl -s -X POST 'https://<host>/api/admin-exec/recalcular-custo-todos' \
//          -H 'x-admin-secret: <ADMIN_SECRET>'
//   Simular só um produto:
//     curl -s -X POST 'https://<host>/api/admin-exec/recalcular-custo-todos?nome=palmito' \
//          -H 'x-admin-secret: <ADMIN_SECRET>'
//   APLICAR de verdade (grava custoManual/custoUnitario):
//     curl -s -X POST 'https://<host>/api/admin-exec/recalcular-custo-todos?dryRun=0' \
//          -H 'x-admin-secret: <ADMIN_SECRET>'
//
// Cada alvo é atualizado por conta própria (sem transação gigante — banco de produção
// é lento e cada update é pequeno e independente). Um alvo que falhar não derruba o
// resto: o erro entra em `falhas` e a rotina segue.
router.post('/recalcular-custo-todos', async (req, res) => {
    try {
        const custoCompraCalculo = require('../services/custoCompraCalculo');
        const num = (v) => Number(v || 0);
        // Simulação é o PADRÃO. Só grava com dryRun=0 (ou aplicar=1) explícito.
        const aplicar = String(req.query.dryRun) === '0' || String(req.query.aplicar) === '1';
        const nome = (req.query.nome || '').trim();
        const filtroNome = nome ? { nome: { contains: nome, mode: 'insensitive' } } : {};

        // Produtos que controlam estoque (flag explícita true).
        const produtos = await prisma.produto.findMany({
            where: { controlaEstoque: true, ...filtroNome },
            select: { id: true, nome: true }
        });

        // Insumos PCP: não têm flag de controle — todos rastreiam estoqueAtual. Só faz
        // sentido recalcular os que têm alguma compra válida no histórico.
        const gruposPcp = await prisma.compraItem.groupBy({
            by: ['itemPcpId'],
            where: { estornado: false, itemPcpId: { not: null } },
            _count: { _all: true }
        });
        const idsPcp = gruposPcp.map((g) => g.itemPcpId).filter(Boolean);
        const insumos = idsPcp.length
            ? await prisma.itemPcp.findMany({
                where: { id: { in: idsPcp }, ...filtroNome },
                select: { id: true, nome: true }
            })
            : [];

        const previa = [];
        const falhas = [];
        const resumo = { total: 0, mudam: 0, mantidos: 0, semCompra: 0, erros: 0 };

        const processar = async (alvo, tipo) => {
            resumo.total++;
            try {
                const r = await custoCompraCalculo.recalcularCustoAlvo(
                    tipo === 'produto' ? { produtoId: alvo.id } : { itemPcpId: alvo.id },
                    prisma,
                    { apenasCalcular: !aplicar }
                );
                if (r.motivo === 'ok') {
                    const custoAtual = r.custoAtual != null ? num(r.custoAtual) : null;
                    const delta = custoAtual != null ? num(r.custo) - custoAtual : null;
                    const mudou = custoAtual == null || Math.abs(delta) > (tipo === 'produto' ? 0.005 : 0.00005);
                    if (mudou) resumo.mudam++; else resumo.mantidos++;
                    previa.push({
                        id: alvo.id, nome: alvo.nome || r.nome || null, tipo,
                        custoAtual, custoNovo: num(r.custo), delta, motivo: r.motivo
                    });
                } else {
                    // sem-compras / custo-zero / sem-alvo — custo mantido.
                    resumo.semCompra++;
                    previa.push({
                        id: alvo.id, nome: alvo.nome || r.nome || null, tipo,
                        custoAtual: r.custoAtual != null ? num(r.custoAtual) : null,
                        custoNovo: null, delta: null, motivo: r.motivo
                    });
                }
            } catch (err) {
                resumo.erros++;
                falhas.push({ id: alvo.id, nome: alvo.nome || null, tipo, erro: err.message });
            }
        };

        for (const p of produtos) await processar(p, 'produto');
        for (const i of insumos) await processar(i, 'insumo');

        // Ordena pelos que mais mudam (|delta| desc), depois os informativos; limita a 300.
        const rank = (x) => (x.delta != null ? Math.abs(x.delta) : -1);
        previa.sort((a, b) => rank(b) - rank(a));
        const LIMITE = 300;
        const detalhe = previa.slice(0, LIMITE);

        res.json({
            ok: true,
            modo: aplicar ? 'APLICADO (gravou)' : 'SIMULACAO (nada gravado — use dryRun=0 para aplicar)',
            aplicado: aplicar,
            filtroNome: nome || null,
            resumo,
            itensListados: detalhe.length,
            itensOcultados: Math.max(0, previa.length - detalhe.length),
            itens: detalhe,
            falhas
        });
    } catch (err) {
        console.error('[recalcular-custo-todos]', err);
        if (!res.headersSent) res.status(500).json({ ok: false, erro: err.message });
    }
});

// ============================================================================
// GET /api/admin-exec/diag-cidades  — PADRONIZAÇÃO DE CIDADE, FASE 0
// ----------------------------------------------------------------------------
// SOMENTE LEITURA. Não grava, não altera, não cria coluna. Só olha.
//
// Por quê: cidade é string livre em todo o sistema e a mesma cidade convive no
// banco em várias grafias ("Joinville"/"JOINVILLE", "Itapoá"/"ITAPOA"). Quem casa
// cidade faz lookup EXATO — em `comissaoService` o realizado por cidade cai em 0
// quando a grafia da meta não bate com a do pedido, `bateu` fica false em silêncio
// e o vendedor perde bônus. Metas e dashboards duplicam a mesma cidade.
//
// Esta rota agrupa TODAS as grafias que existem hoje pela chave de comparação
// (`utils/cidade.js` -> chaveCidade) e propõe, para cada grupo, o nome final. É a
// lista que o dono aprova ANTES de a Fase 1 escrever qualquer coisa.
//
// Query:
//   ?tudo=1     -> lista todos os grupos (padrão: só os que precisam de ação —
//                  mais de uma grafia OU alguma grafia que muda no backfill)
//   ?limite=N   -> corta a lista de `grupos` em N (padrão 500)
//
// Onde varre:
//   clientes."End_Cidade" · leads.cidade · meta_cidades.cidade ·
//   fornecedores.cidade · kitfesta_bairros.cidade ·
//   catalogos_personalizados.cliente_cidade (campo COMPOSTO "Joinville · SC")
//
// Tudo é agregado com GROUP BY no Postgres — o Node recebe uma linha por grafia
// distinta, nunca a tabela inteira (clientes tem milhares de linhas).
router.get('/diag-cidades', async (req, res) => {
    try {
        const { chaveCidade, normalizarCidade } = require('../utils/cidade');
        const { porFrequencia, decidirNomeFinal } = require('../utils/cidadeNomeFinal');
        // A união dos dias mora em utils/metaCidadeMerge.js porque `services/metaService.js`
        // usa EXATAMENTE a mesma regra ao gravar. Se a proposta que o dono aprova aqui e o
        // que a gravação faz lá divergirem, o backfill da Fase 2 grava outra coisa.
        const { unirDiasSemana } = require('../utils/metaCidadeMerge');

        const tudo = req.query.tudo === '1' || req.query.tudo === 'true';
        const limite = Math.max(1, Math.min(5000, parseInt(req.query.limite, 10) || 500));

        const FONTES = ['clientes', 'leads', 'metaCidades', 'fornecedores', 'kitFestaBairros', 'catalogos'];
        const zerado = () => FONTES.reduce((o, f) => (o[f] = 0, o), {});

        // ---------------------------------------------------------------- 1) ambiente
        // Informativo apenas — NÃO usamos `unaccent` nesta entrega. A normalização é
        // feita em JavaScript para o backend e o frontend darem exatamente o mesmo
        // resultado (o espelho `frontend/src/utils/cidade.js` nasce na Fase 4).
        const ambiente = { postgres: null, unaccentDisponivel: false, unaccentInstalado: false };
        try {
            const [v] = await prisma.$queryRawUnsafe('SELECT version() AS v');
            // "PostgreSQL 15.6 (Debian ...) on x86_64..." — guarda só o começo
            ambiente.postgres = String(v?.v || '').split(' on ')[0].trim() || null;
        } catch (e) { ambiente.postgres = `erro: ${e.message}`; }
        try {
            const ext = await prisma.$queryRawUnsafe(
                "SELECT installed_version FROM pg_available_extensions WHERE name = 'unaccent'"
            );
            ambiente.unaccentDisponivel = ext.length > 0;
            ambiente.unaccentInstalado = !!(ext[0] && ext[0].installed_version);
        } catch { /* extensão é informativa; falha aqui não pode derrubar o diagnóstico */ }

        // ---------------------------------------------------------------- 2) coleta
        // Uma consulta agregada por fonte. `valor` = grafia crua, `n` = quantas linhas.
        // Uma fonte que falhe (tabela ausente num ambiente) devolve [] e o resto continua.
        const consulta = (sql) => prisma.$queryRawUnsafe(sql).catch((e) => {
            console.error('[diag-cidades] falha em fonte:', e.message);
            return [];
        });

        const [rClientes, rLeads, rMetas, rFornecedores, rBairros, rCatalogos] = await Promise.all([
            consulta(`SELECT "End_Cidade" AS valor, COUNT(*)::int AS n FROM clientes
                      WHERE "End_Cidade" IS NOT NULL AND btrim("End_Cidade") <> '' GROUP BY 1`),
            consulta(`SELECT cidade AS valor, COUNT(*)::int AS n FROM leads
                      WHERE cidade IS NOT NULL AND btrim(cidade) <> '' GROUP BY 1`),
            consulta(`SELECT cidade AS valor, COUNT(*)::int AS n FROM meta_cidades
                      WHERE cidade IS NOT NULL AND btrim(cidade) <> '' GROUP BY 1`),
            consulta(`SELECT cidade AS valor, COUNT(*)::int AS n FROM fornecedores
                      WHERE cidade IS NOT NULL AND btrim(cidade) <> '' GROUP BY 1`),
            consulta(`SELECT cidade AS valor, COUNT(*)::int AS n FROM kitfesta_bairros
                      WHERE cidade IS NOT NULL AND btrim(cidade) <> '' GROUP BY 1`),
            consulta(`SELECT cliente_cidade AS valor, COUNT(*)::int AS n FROM catalogos_personalizados
                      WHERE cliente_cidade IS NOT NULL AND btrim(cliente_cidade) <> '' GROUP BY 1`),
        ]);

        // `catalogos_personalizados.cliente_cidade` é COMPOSTO: o service monta
        // `[End_Cidade, End_Estado].filter(Boolean).join(' · ')` (catalogoPersonalizadoService.js:87),
        // ou seja "Joinville · SC". Sem estado vem só "Joinville"; e (raro) sem cidade
        // vem só "SC" — daí a guarda da UF sozinha, senão "SC"/"PR" viravam cidade aqui.
        const parteCidadeDoCatalogo = (composto) => {
            const bruto = String(composto == null ? '' : composto);
            const partes = bruto.split('·');
            if (partes.length > 1) return partes[0].trim();
            const unico = bruto.trim();
            return /^[A-Za-z]{2}$/.test(unico) ? '' : unico; // "SC" sozinho = estado, não cidade
        };

        // ---------------------------------------------------------------- 3) agrupamento
        // grupos: chave de comparação -> { variantes: grafia crua -> contagem por fonte }
        const grupos = new Map();
        const registrar = (valorBruto, fonte, n) => {
            const valor = String(valorBruto == null ? '' : valorBruto);
            const chave = chaveCidade(valor);
            // Cidade vazia NÃO entra como grupo: `routes/adminDashboard.js` e
            // `routes/dashboards.js` rotulam o vazio como 'Sem cidade' — deixar passar
            // criaria a cidade fantasma "Sem Cidade" nos dropdowns.
            if (!chave) return;
            let g = grupos.get(chave);
            if (!g) { g = { chave, variantes: new Map() }; grupos.set(chave, g); }
            let v = g.variantes.get(valor);
            if (!v) { v = { valor, total: 0, ...zerado() }; g.variantes.set(valor, v); }
            v[fonte] += n;
            v.total += n;
        };

        for (const r of rClientes) registrar(r.valor, 'clientes', r.n);
        for (const r of rLeads) registrar(r.valor, 'leads', r.n);
        for (const r of rMetas) registrar(r.valor, 'metaCidades', r.n);
        for (const r of rFornecedores) registrar(r.valor, 'fornecedores', r.n);
        for (const r of rBairros) registrar(r.valor, 'kitFestaBairros', r.n);
        for (const r of rCatalogos) registrar(parteCidadeDoCatalogo(r.valor), 'catalogos', r.n);

        // ---------------------------------------------------------------- 4) nome final
        // A regra que decide o nome final de cada grupo mora em `utils/cidadeNomeFinal.js`
        // (função pura, com teste próprio em `scripts/teste-cidade-nome-final.js`). Aqui a
        // rota só a aplica — é a MESMA função que o teste exercita, não uma cópia.

        const registrosQueMudam = zerado();
        const listaGrupos = [];
        const nomeFinalPorChave = new Map();
        let variantesDistintas = 0;
        let gruposComColisao = 0;
        let gruposQueMudam = 0;
        let foraDoDicionario = 0;

        for (const g of grupos.values()) {
            const variantes = [...g.variantes.values()].sort(porFrequencia);
            variantesDistintas += variantes.length;
            const { nomeFinal, origemNomeFinal, precisaAprovacao } = decidirNomeFinal(g.chave, variantes);
            nomeFinalPorChave.set(g.chave, nomeFinal);
            if (origemNomeFinal !== 'dicionario') foraDoDicionario++;

            let total = 0;
            let algumaMuda = false;
            const saidaVariantes = variantes.map((v) => {
                total += v.total;
                const muda = v.valor !== nomeFinal;
                if (muda) {
                    algumaMuda = true;
                    for (const f of FONTES) registrosQueMudam[f] += v[f];
                }
                return {
                    valor: v.valor,
                    mudaPara: muda ? nomeFinal : null,
                    ...FONTES.reduce((o, f) => (o[f] = v[f], o), {}),
                };
            });

            const colide = variantes.length > 1;
            if (colide) gruposComColisao++;
            if (algumaMuda) gruposQueMudam++;
            // Padrão: só o que dá trabalho. Um grupo de grafia única JÁ correta não
            // interessa ao dono — mas um de grafia única ERRADA ("SAO BENTO") interessa,
            // e por isso o filtro é "colide OU muda", não só "colide".
            if (!tudo && !colide && !algumaMuda) continue;

            listaGrupos.push({
                chave: g.chave, nomeFinal, origemNomeFinal, precisaAprovacao,
                colide, total, variantes: saidaVariantes,
            });
        }

        // ------------------------------------------------- 4b) FUSÃO DE CHAVES DIFERENTES
        // O agrupamento acima é por `chaveCidade`, e os APELIDOS de CIDADES_CANONICAS fundem
        // chaves DIFERENTES: `chaveCidade('Joiville')` é 'joiville', que nunca cai no mesmo
        // grupo de 'joinville' — mas as duas viram "Joinville" no `nomeFinal`.
        //
        // Sem este bloco o dono lê "Joiville" como uma cidade à parte no relatório e não vê
        // que ela vai desaparecer dentro de Joinville. Pior: some do radar a colisão NOVA que
        // isso pode criar em `meta_cidades` (@@unique[meta, cidade]) — meta em "Joiville" +
        // meta em "Joinville" viram a MESMA linha. (A seção 5, logo abaixo, já casa por
        // `nomeFinal` e por isso enxerga essas colisões novas; aqui é a leitura humana.)
        // A varredura é sobre TODAS as chaves (`nomeFinalPorChave`), não sobre `listaGrupos`:
        // a lista já passou pelo filtro "só o que precisa de ação" e a chave PRINCIPAL de uma
        // fusão costuma estar toda certa e ser filtrada fora. É o caso real de
        // "São Francisco do Sul" (65 registros, grafia única e correta) recebendo o apelido
        // "sao francisco" — montando a partir de `listaGrupos` a fusão passaria batida.
        const totalPorChave = new Map();
        for (const g of grupos.values()) {
            totalPorChave.set(g.chave, [...g.variantes.values()].reduce((t, v) => t + v.total, 0));
        }
        const porNomeFinal = new Map();
        for (const [chave, nome] of nomeFinalPorChave.entries()) {
            if (!porNomeFinal.has(nome)) porNomeFinal.set(nome, []);
            porNomeFinal.get(nome).push(chave);
        }
        const gruposListadosPorChave = new Map(listaGrupos.map(g => [g.chave, g]));
        const fusoesPorNomeFinal = [];
        for (const [nome, chaves] of porNomeFinal.entries()) {
            if (chaves.length < 2) continue;
            for (const chave of chaves) {
                // Marca cada grupo LISTADO com as OUTRAS chaves que terminam no mesmo nome.
                const grupo = gruposListadosPorChave.get(chave);
                if (grupo) grupo.fundeCom = chaves.filter(k => k !== chave);
            }
            fusoesPorNomeFinal.push({
                nomeFinal: nome,
                chaves,
                total: chaves.reduce((t, k) => t + (totalPorChave.get(k) || 0), 0),
                // Qual é a chave "dona" do nome (a que o próprio nome final produz) e quais
                // são apelidos vindos do dicionário — é o que o dono precisa ver.
                chavePrincipal: chaveCidade(nome),
                apelidos: chaves.filter(k => k !== chaveCidade(nome)),
            });
        }
        fusoesPorNomeFinal.sort((a, b) => (b.chaves.length - a.chaves.length) || (b.total - a.total)
            || a.nomeFinal.localeCompare(b.nomeFinal, 'pt-BR'));

        // Mais grafias primeiro (é onde está o estrago), depois volume.
        listaGrupos.sort((a, b) => (b.variantes.length - a.variantes.length) || (b.total - a.total)
            || a.chave.localeCompare(b.chave, 'pt-BR'));

        // ---------------------------------------------------------------- 5) colisões de meta
        // `meta_cidades` tem @@unique([meta_mensal_vendedor_id, cidade]) (schema.prisma:2007).
        // Se a MESMA meta tem "ITAPOA" e "Itapoá", o backfill tentaria deixar duas linhas
        // com o mesmo nome final e o UPDATE quebraria no meio. Aqui só LISTAMOS e propomos.
        const colisoesMetaCidade = [];
        try {
            const linhasMeta = await prisma.$queryRawUnsafe(`
                SELECT mc.id, mc.meta_mensal_vendedor_id AS meta_id, mc.cidade,
                       mc.valor::float8 AS valor, mc.dias_semana,
                       mmv.mes_referencia AS mes, v.nome AS vendedor
                FROM meta_cidades mc
                JOIN meta_mensal_vendedor mmv ON mmv.id = mc.meta_mensal_vendedor_id
                LEFT JOIN vendedores v ON v.id = mmv.vendedor_id
                WHERE mc.cidade IS NOT NULL AND btrim(mc.cidade) <> ''
            `);

            const porMetaENome = new Map();
            for (const l of linhasMeta) {
                const chave = chaveCidade(l.cidade);
                if (!chave) continue;
                const nomeFinal = nomeFinalPorChave.get(chave) || normalizarCidade(l.cidade);
                const k = `${l.meta_id} ${nomeFinal}`;
                if (!porMetaENome.has(k)) {
                    porMetaENome.set(k, {
                        metaMensalVendedorId: l.meta_id, vendedor: l.vendedor || null,
                        mes: l.mes || null, nomeFinal, linhas: [],
                    });
                }
                porMetaENome.get(k).linhas.push({
                    id: l.id, cidade: l.cidade,
                    valor: Number(l.valor) || 0,
                    diasSemana: l.dias_semana || null,
                });
            }

            // A ordem canônica dos dias (e o tratamento do dia desconhecido, tipo o "N/D" que
            // existe em duas linhas reais) vive em `unirDiasSemana`, compartilhada com a gravação.
            for (const grupo of porMetaENome.values()) {
                if (grupo.linhas.length < 2) continue;
                grupo.linhas.sort((a, b) => a.cidade.localeCompare(b.cidade, 'pt-BR'));
                const soma = grupo.linhas.reduce((t, l) => t + l.valor, 0);
                colisoesMetaCidade.push({
                    metaMensalVendedorId: grupo.metaMensalVendedorId,
                    vendedor: grupo.vendedor,
                    mes: grupo.mes,
                    nomeFinal: grupo.nomeFinal,
                    linhas: grupo.linhas,
                    proposta: {
                        // SOMAR, não escolher a maior: a meta da cidade é UMA só; ficar com
                        // a maior apagaria meta de verdade e mudaria o bônus do vendedor.
                        valor: Math.round(soma * 100) / 100,
                        diasSemana: unirDiasSemana(grupo.linhas.map(l => l.diasSemana)),
                        regra: 'soma + união dos dias',
                    },
                });
            }
            colisoesMetaCidade.sort((a, b) => b.linhas.length - a.linhas.length);
        } catch (e) {
            console.error('[diag-cidades] colisoesMetaCidade:', e.message);
        }

        // ---------------------------------------------------------------- 6) erro de digitação
        // Levenshtein entre as chaves. É SUGESTÃO, NUNCA aplicada sozinha: existem
        // cidades legitimamente parecidas (Bela Vista x Boa Vista, Jacareí x Jacaré).
        // Só o dono decide se "Jonville" é erro de digitação de "Joinville".
        const distancia = (a, b, teto) => {
            if (Math.abs(a.length - b.length) > teto) return teto + 1;
            let anterior = Array.from({ length: b.length + 1 }, (_, i) => i);
            for (let i = 1; i <= a.length; i++) {
                const atual = [i];
                let menor = i;
                for (let j = 1; j <= b.length; j++) {
                    atual[j] = Math.min(
                        anterior[j] + 1,
                        atual[j - 1] + 1,
                        anterior[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
                    );
                    if (atual[j] < menor) menor = atual[j];
                }
                if (menor > teto) return teto + 1; // corta cedo: nem vale terminar a matriz
                anterior = atual;
            }
            return anterior[b.length];
        };

        const suspeitosDeErroDigitacao = [];
        const resumoChaves = [...grupos.values()]
            .map(g => {
                const variantes = [...g.variantes.values()].sort(porFrequencia);
                return {
                    chave: g.chave,
                    valor: variantes[0].valor,
                    total: variantes.reduce((s, v) => s + v.total, 0),
                    clientes: variantes.reduce((s, v) => s + v.clientes, 0),
                };
            })
            .filter(c => c.chave.length >= 4); // chave curta com distância 2 é ruído puro

        // n^2 sobre as CHAVES distintas (dezenas/centenas), não sobre as linhas.
        //
        // O CUSTO É SÍNCRONO E BLOQUEIA O BACKEND INTEIRO. Node é single-thread: enquanto
        // este laço roda, vendedor em campo, motorista e escritório ficam esperando. Por
        // isso o teto é baixo. Medido nesta máquina (pares = n*(n-1)/2, teto de distância 2):
        //     n=200 -> 10 ms · n=500 -> 38 ms · n=600 -> 56 ms
        //     n=800 -> 93 ms · n=1000 -> 149 ms · n=3000 -> 1435 ms (teto antigo, inaceitável)
        // 600 mantém o pior caso em ~56 ms e cobre com folga a base real (~1.157 clientes,
        // 200-500 cidades distintas somando as 6 fontes).
        //
        // Passar do teto NÃO derruba nada: esta seção é SUGESTÃO auxiliar de erro de
        // digitação, não o núcleo do diagnóstico. A resposta avisa em
        // `resumo.comparacaoDeErroDigitacao` que a comparação foi pulada, e o agrupamento
        // por chave (que é o que importa) continua completo.
        const TETO_CHAVES = 600;
        let comparacaoDeErroDigitacao = 'completa';
        if (resumoChaves.length > TETO_CHAVES) {
            comparacaoDeErroDigitacao = `pulada (${resumoChaves.length} chaves distintas, teto ${TETO_CHAVES})`;
        } else {
            for (let i = 0; i < resumoChaves.length; i++) {
                for (let j = i + 1; j < resumoChaves.length; j++) {
                    const a = resumoChaves[i];
                    const b = resumoChaves[j];
                    const d = distancia(a.chave, b.chave, 2);
                    if (d === 0 || d > 2) continue;
                    // O menos frequente é o "suspeito"; o mais frequente é o "parecidoCom".
                    const [suspeito, referencia] = a.total <= b.total ? [a, b] : [b, a];
                    suspeitosDeErroDigitacao.push({
                        valor: suspeito.valor,
                        chave: suspeito.chave,
                        parecidoCom: referencia.valor,
                        distancia: d,
                        clientes: suspeito.clientes,
                        total: suspeito.total,
                        acao: 'PRECISA_DECISAO_DO_DONO',
                    });
                }
            }
            suspeitosDeErroDigitacao.sort((a, b) => (a.distancia - b.distancia) || (a.total - b.total));
        }

        // ---------------------------------------------------------------- 7) resposta
        res.json({
            ok: true,
            geradoEm: new Date().toISOString(),
            somenteLeitura: true,
            ambiente,
            resumo: {
                variantesDistintas,
                cidadesFinais: grupos.size,
                gruposComColisao,      // grupos com MAIS DE UMA grafia
                gruposQueMudam,        // grupos em que alguma grafia é reescrita no backfill
                registrosQueMudam,
                colisoesMetaCidade: colisoesMetaCidade.length,
                foraDoDicionario,      // grupos sem entrada em CIDADES_CANONICAS (pedem aprovação)
                // Quantos nomes finais recebem MAIS DE UMA chave (apelido do dicionário:
                // erro de digitação, nome incompleto). Zero = nenhum apelido em uso.
                nomesFinaisComFusaoDeChave: fusoesPorNomeFinal.length,
                comparacaoDeErroDigitacao,
            },
            filtro: tudo ? 'todos os grupos' : 'só os grupos que precisam de ação (use ?tudo=1 para ver todos)',
            gruposListados: Math.min(listaGrupos.length, limite),
            gruposOcultados: Math.max(0, listaGrupos.length - limite),
            grupos: listaGrupos.slice(0, limite),
            fusoesPorNomeFinal,
            colisoesMetaCidade,
            suspeitosDeErroDigitacao: suspeitosDeErroDigitacao.slice(0, limite),
        });
    } catch (err) {
        console.error('[diag-cidades]', err);
        if (!res.headersSent) res.status(500).json({ ok: false, erro: err.message });
    }
});

// ============================================================================
// BACKFILL DE CIDADES — FASE 2 (ALTERA DADO DE PRODUÇÃO)
// ----------------------------------------------------------------------------
// A Fase 1 (já no ar) fechou a torneira: cidade que ENTRA no sistema passa por
// `normalizarCidade()`. Ela não mexeu no que já estava gravado. Estas rotas mexem.
//
// A lógica toda mora em `services/backfillCidadesService.js` (com o porquê de cada
// decisão). Aqui é só a casca HTTP.
//
//   POST /api/admin-exec/backfill-cidades                  -> DRY-RUN (não escreve nada)
//   POST /api/admin-exec/backfill-cidades { confirmar:true} -> aplica
//   POST /api/admin-exec/backfill-cidades-reverter { confirmar:true } -> desfaz pelo snapshot
//   GET  /api/admin-exec/backfill-cidades-snapshots          -> o que existe no volume
//
// O dry-run é o PADRÃO, como nas outras rotas destrutivas deste arquivo
// (`limpar-pedidos-abertos-antigos`, `backfill-contas-receber`, `asaas-quitar-residuo-ca`).
//
// COMO SABER SE O DEPLOY DESTA FASE JÁ SUBIU
// ------------------------------------------
// `GET /backfill-cidades-snapshots` é a sonda: devolve 404 antes do deploy e 200 depois.
// É somente leitura e idempotente, então pode ser chamada à vontade. Em 09/2026 (corpo
// estendido dryRun/aprovado/apelidos/regraMeta + rota /backfill-cidades/reverter) o
// `deployMarker` do /ping passou a 'backfill-cidades-2026-09-13' — a entrega paralela
// que o usava (nf-bonificacao) já estava commitada.
// ============================================================================

// POST /api/admin-exec/backfill-cidades
// Body: { confirmar?: true, permitirForaDoDicionario?: true }
//
// SEM `confirmar` é DRY-RUN PURO: lê o banco e devolve, tabela por tabela, exatamente
// quais valores viram quais e quantas linhas, mais as fusões de `meta_cidades` com o
// antes/depois de cada uma. Nenhuma escrita — nem no banco, nem no snapshot.
//
// `permitirForaDoDicionario` libera as mudanças que NÃO vêm de `CIDADES_CANONICAS` e não
// são só espaço sobrando. Sem ele, essas ficam listadas em `mudancasSemAprovacao` e não são
// aplicadas. Em produção essa lista está VAZIA.
//
// ⚠️ LIGAR ISSO FURA UMA PROTEÇÃO ESTRUTURAL, não uma conveniência. A regra da GRAVAÇÃO
// (`normalizarCidade`, que este backfill usa) e a regra do DIAGNÓSTICO (`decidirNomeFinal`,
// que montou a lista aprovada pelo dono) divergem fora do dicionário: uma dá Title Case sem
// acento, a outra dá a grafia acentuada mais frequente do grupo. O que hoje mantém o
// backfill fiel à lista aprovada é justamente que esses casos caem em `tituloAutomatico` e
// a trava os bloqueia. Com a permissão ligada, o backfill pode gravar nome que a tela nunca
// mostrou ao dono ("SAO BENTO DO SUL" -> "Sao Bento do Sul"). Por isso a resposta passa a
// trazer `avisoForaDoDicionario`. O caminho certo continua sendo acrescentar a linha em
// CIDADES_CANONICAS, com aprovação.
//
// (09/2026) Corpo estendido — todos opcionais:
//   dryRun:   true (padrão) | false. `confirmar: true` continua valendo como dryRun:false.
//   aprovado: [ { chave, nomeFinal } ]  — libera grupos FORA do dicionário, um a um. O
//             nomeFinal tem que ser o que `normalizarCidade` produz; se divergir, o grupo
//             NÃO é aplicado e sai em `aprovadoDivergente` (senão a Fase 1 re-sujaria).
//   apelidos: { "joinvile": "joinville" } — erro de digitação -> chave/nome certo. Só
//             vale nesta chamada; o permanente é a linha em CIDADES_CANONICAS.
//   regraMeta: "somar" — funde colisões de meta_cidades (soma valor + união dos dias).
//             SEM isso as colisões NÃO são tocadas e saem em `metaCidades.pendentes`.
// Dicionário + "só espaço" continuam aprovados por padrão (é a lista que o dono aprovou).
router.post('/backfill-cidades', async (req, res) => {
    try {
        const backfill = require('../services/backfillCidadesService');
        const b = req.body || {};
        const opcoes = {
            permitirForaDoDicionario: b.permitirForaDoDicionario === true,
            aprovado: b.aprovado,
            apelidos: b.apelidos,
            regraMeta: b.regraMeta,
        };
        const dryRun = b.confirmar === true ? false : b.dryRun !== false;

        if (dryRun) {
            const plano = await backfill.montarPlano(opcoes);
            return res.json({
                ok: true,
                dryRun: true,
                escreveu: false,
                comoAplicar: 'POST /api/admin-exec/backfill-cidades { "dryRun": false, "regraMeta": "somar", ... }',
                geradoEm: new Date().toISOString(),
                ...backfill.planoParaResposta(plano),
            });
        }

        const r = await backfill.aplicar(opcoes);
        res.json({ dryRun: false, ...r });
    } catch (err) {
        console.error('[backfill-cidades]', err);
        if (!res.headersSent) res.status(500).json({ ok: false, erro: err.message });
    }
});

// ============================================================================
// POST /api/admin-exec/cidades-semente  { "dryRun": true }  — CADASTRO OFICIAL DE CIDADES
// (09/2026, docs/cidades/PLANO-CADASTRO.md item 7)
//
// Popula a tabela `cidades` a partir do que JÁ existe nas 6 tabelas (clientes, leads,
// meta_cidades, fornecedores, kitfesta_bairros, catalogos_personalizados) + os nomes oficiais
// do dicionário CIDADES_CANONICAS. O nome de cada grupo sai de `decidirNomeFinal` — a MESMA
// regra do diag-cidades (o que o dono já viu na lista). UF por `utils/ufPorCidade.js`; nome
// ambíguo ("Bom Jesus" existe em várias UFs) ou fora da lista fica SEM UF, e o dono completa
// na tela Configurações → Cidades (`semUf[]` na resposta).
// Exclui a sentinela "Sem cidade" e valores que são só UF ("SC"). Idempotente: 2ª chamada
// devolve tudo em `jaExistiam` e cria 0.
// Sequência de publicação: deploy backend → semente dry-run → real → dono completa UFs →
// só então publicar o frontend que tira o "Usar 'X'" do campo Cidade.
// ============================================================================
router.post('/cidades-semente', async (req, res) => {
    try {
        const { chaveCidade, normalizarCidade, CIDADES_CANONICAS } = require('../utils/cidade');
        const { decidirNomeFinal } = require('../utils/cidadeNomeFinal');
        const { ufDe, ehAmbiguo } = require('../utils/ufPorCidade');
        const cidadeService = require('../services/cidadeService');
        const dryRun = req.body?.dryRun !== false;

        const consulta = (sql) => prisma.$queryRawUnsafe(sql).catch((e) => {
            console.error('[cidades-semente] falha em fonte:', e.message);
            return [];
        });
        const [rClientes, rLeads, rMetas, rFornecedores, rBairros, rCatalogos] = await Promise.all([
            consulta(`SELECT "End_Cidade" AS valor, COUNT(*)::int AS n FROM clientes WHERE "End_Cidade" IS NOT NULL AND btrim("End_Cidade") <> '' GROUP BY 1`),
            consulta(`SELECT cidade AS valor, COUNT(*)::int AS n FROM leads WHERE cidade IS NOT NULL AND btrim(cidade) <> '' GROUP BY 1`),
            consulta(`SELECT cidade AS valor, COUNT(*)::int AS n FROM meta_cidades WHERE cidade IS NOT NULL AND btrim(cidade) <> '' GROUP BY 1`),
            consulta(`SELECT cidade AS valor, COUNT(*)::int AS n FROM fornecedores WHERE cidade IS NOT NULL AND btrim(cidade) <> '' GROUP BY 1`),
            consulta(`SELECT cidade AS valor, COUNT(*)::int AS n FROM kitfesta_bairros WHERE cidade IS NOT NULL AND btrim(cidade) <> '' GROUP BY 1`),
            consulta(`SELECT cliente_cidade AS valor, COUNT(*)::int AS n FROM catalogos_personalizados WHERE cliente_cidade IS NOT NULL AND btrim(cliente_cidade) <> '' GROUP BY 1`),
        ]);
        const parteCidadeDoCatalogo = (composto) => {
            const bruto = String(composto == null ? '' : composto);
            const partes = bruto.split('·');
            if (partes.length > 1) return partes[0].trim();
            const unico = bruto.trim();
            return /^[A-Za-z]{2}$/.test(unico) ? '' : unico;
        };

        // grupos por chave crua (igual ao diag): chave -> { variantes: valor -> total, fontes }
        const grupos = new Map();
        const registrar = (valorBruto, fonte, n) => {
            const valor = String(valorBruto == null ? '' : valorBruto);
            const chave = chaveCidade(valor);
            if (!chave) return;
            let g = grupos.get(chave);
            if (!g) { g = { chave, variantes: new Map(), total: 0, fontes: new Set() }; grupos.set(chave, g); }
            g.variantes.set(valor, (g.variantes.get(valor) || 0) + n);
            g.total += n;
            g.fontes.add(fonte);
        };
        for (const r of rClientes) registrar(r.valor, 'clientes', r.n);
        for (const r of rLeads) registrar(r.valor, 'leads', r.n);
        for (const r of rMetas) registrar(r.valor, 'metaCidades', r.n);
        for (const r of rFornecedores) registrar(r.valor, 'fornecedores', r.n);
        for (const r of rBairros) registrar(r.valor, 'kitFestaBairros', r.n);
        for (const r of rCatalogos) registrar(parteCidadeDoCatalogo(r.valor), 'catalogos', r.n);

        // candidatas: chave FINAL -> { nome, registros, origem, grafias }
        const candidatas = new Map();
        const excluidas = [];
        const propor = (nomeFinal, info) => {
            const nome = normalizarCidade(nomeFinal);
            if (!nome) return;
            const chave = chaveCidade(nome);
            if (chave === 'sem cidade') { excluidas.push({ valor: nome, motivo: 'sentinela "Sem cidade" não é cidade' }); return; }
            if (/^[a-z]{2}$/.test(chave)) { excluidas.push({ valor: nome, motivo: 'só UF, não é cidade' }); return; }
            const atual = candidatas.get(chave);
            if (atual) {
                atual.registros += info.registros || 0;
                for (const g of (info.grafias || [])) atual.grafias.add(g);
                if (info.precisaAprovacao) atual.precisaAprovacao = true;
            } else {
                candidatas.set(chave, {
                    chave, nome, registros: info.registros || 0, origem: info.origem,
                    origemNomeFinal: info.origemNomeFinal || null, precisaAprovacao: !!info.precisaAprovacao,
                    grafias: new Set(info.grafias || []),
                });
            }
        };
        for (const g of grupos.values()) {
            const variantes = [...g.variantes.entries()].map(([valor, total]) => ({ valor, total }));
            const d = decidirNomeFinal(g.chave, variantes);
            propor(d.nomeFinal, {
                registros: g.total, origem: 'banco', origemNomeFinal: d.origemNomeFinal,
                precisaAprovacao: d.precisaAprovacao, grafias: variantes.map(v => v.valor),
            });
        }
        for (const [chave, nome] of Object.entries(CIDADES_CANONICAS)) {
            if (chave === 'sem cidade') continue;
            propor(nome, { registros: 0, origem: 'dicionario', origemNomeFinal: 'dicionario' });
        }

        // o que já existe
        const existentes = await prisma.cidade.findMany({ select: { id: true, chave: true, nome: true, uf: true, ativo: true } });
        const porChave = new Map(existentes.map(c => [c.chave, c]));

        const criadas = [], jaExistiam = [], semUf = [], aCriar = [];
        for (const c of [...candidatas.values()].sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))) {
            const uf = ufDe(c.chave);
            const item = {
                nome: c.nome, uf, registros: c.registros, origem: c.origem, origemNomeFinal: c.origemNomeFinal,
                precisaAprovacao: c.precisaAprovacao, grafias: [...c.grafias],
                ...(uf ? {} : { motivoSemUf: ehAmbiguo(c.chave) ? 'nome existe em mais de uma UF' : 'fora da lista embutida (utils/ufPorCidade.js)' }),
            };
            const ex = porChave.get(c.chave);
            if (ex) { jaExistiam.push({ ...item, id: ex.id, ufAtual: ex.uf, ativo: ex.ativo }); continue; }
            aCriar.push({ ...item, chave: c.chave });
            if (!uf) semUf.push(item);
        }

        if (!dryRun && aCriar.length) {
            // createMany com skipDuplicates: idempotente mesmo se duas chamadas correrem juntas
            // (a @unique em `chave` segura). Sem transação: são inserts independentes, sem "tudo ou nada".
            await prisma.cidade.createMany({
                data: aCriar.map(c => ({ nome: c.nome, uf: c.uf, chave: c.chave, criadoPor: null })),
                skipDuplicates: true,
            });
            cidadeService.invalidarCache();
            const depois = await prisma.cidade.findMany({ where: { chave: { in: aCriar.map(c => c.chave) } }, select: { id: true, chave: true } });
            const idPorChave = new Map(depois.map(c => [c.chave, c.id]));
            for (const c of aCriar) criadas.push({ ...c, id: idPorChave.get(c.chave) || null });
        }

        res.json({
            ok: true,
            dryRun,
            escreveu: !dryRun && aCriar.length > 0,
            resumo: {
                candidatas: candidatas.size,
                grafiasNoBanco: grupos.size,
                jaExistiam: jaExistiam.length,
                criadas: dryRun ? 0 : criadas.length,
                seriamCriadas: dryRun ? aCriar.length : undefined,
                semUf: semUf.length,
                excluidas: excluidas.length,
                totalNaTabelaDepois: existentes.length + (dryRun ? 0 : criadas.length),
            },
            criadas: dryRun ? aCriar : criadas,
            jaExistiam,
            semUf,
            excluidas,
            comoAplicar: dryRun ? 'POST /api/admin-exec/cidades-semente { "dryRun": false }' : undefined,
            proximoPasso: 'Completar a UF das cidades em `semUf` em Configurações → Cidades; só então publicar o frontend.',
        });
    } catch (err) {
        console.error('[cidades-semente]', err);
        if (!res.headersSent) res.status(500).json({ ok: false, erro: err.message });
    }
});

// POST /api/admin-exec/backfill-cidades/reverter { "arquivo": "backfill-cidades-....json" }
// Mesma reversão da rota abaixo, no formato pedido em 09/2026: o `arquivo` é OBRIGATÓRIO
// (reverter "o último" sem dizer qual é caminho da rota antiga, com `confirmar`).
router.post('/backfill-cidades/reverter', async (req, res) => {
    try {
        const arquivo = String(req.body?.arquivo || '').trim();
        if (!arquivo || arquivo.includes('/') || arquivo.includes('..')) {
            return res.status(400).json({ ok: false, error: 'Envie { "arquivo": "<nome do snapshot .json>" } (ver GET /backfill-cidades-snapshots).' });
        }
        const backfill = require('../services/backfillCidadesService');
        res.json(await backfill.reverter({ arquivo }));
    } catch (err) {
        console.error('[backfill-cidades/reverter]', err);
        if (!res.headersSent) res.status(500).json({ ok: false, erro: err.message });
    }
});

// POST /api/admin-exec/backfill-cidades-reverter { "confirmar": true, "arquivo"?: "..." }
// Lê o snapshot gravado pelo backfill e desfaz: `updateMany` de volta, valor/dias da meta
// que ficou restaurados e as linhas de meta apagadas na fusão recriadas com o MESMO id.
// Sem `arquivo`, usa o snapshot mais recente que ainda não foi revertido.
// Linha que alguém editou depois do backfill NÃO é sobrescrita — sai em `pulados`.
router.post('/backfill-cidades-reverter', async (req, res) => {
    try {
        if (req.body?.confirmar !== true) {
            return res.status(400).json({ error: 'Envie { "confirmar": true } para reverter.' });
        }
        const backfill = require('../services/backfillCidadesService');
        res.json(await backfill.reverter({ arquivo: req.body?.arquivo }));
    } catch (err) {
        console.error('[backfill-cidades-reverter]', err);
        if (!res.headersSent) res.status(500).json({ ok: false, erro: err.message });
    }
});

// GET /api/admin-exec/backfill-cidades-snapshots — SOMENTE LEITURA.
// Lista o que está em `backend/uploads/backfill-cidades/`. É também o jeito de PROVAR,
// depois de uma publicação, que o snapshot sobreviveu ao deploy (o volume é o único
// caminho persistente; qualquer outro some sem erro nenhum).
router.get('/backfill-cidades-snapshots', async (req, res) => {
    try {
        const backfill = require('../services/backfillCidadesService');
        res.json({ ok: true, ...(await backfill.listarSnapshots()) });
    } catch (err) {
        console.error('[backfill-cidades-snapshots]', err);
        if (!res.headersSent) res.status(500).json({ ok: false, erro: err.message });
    }
});

// GET /api/admin-exec/diag-manifestacao-sefaz — SOMENTE LEITURA (do certificado).
//
// Prova, EM PRODUÇÃO, a única parte da Manifestação do Destinatário que a máquina
// local não consegue provar: que o certificado A1 REAL abre com a senha guardada,
// assina o evento e que a SEFAZ responde de verdade. Não há shell no container do
// EasyPanel — por isso o `scripts/manifestacao-homologacao.js` virou este endpoint.
//
// ⚠️ TRAVAS (não afrouxar):
//  - tpAmb é a CONSTANTE '2' (HOMOLOGAÇÃO) dentro do serviço. NÃO existe parâmetro
//    de ambiente aqui e não deve passar a existir: com tpAmb=1 isto manifestaria uma
//    nota de verdade, e manifestação é IRREVERSÍVEL (nSeqEvento fixo em "1").
//  - A chave de acesso é FICTÍCIA, gerada pelo serviço com DV válido e o CNPJ de
//    teste 00000000000191. Não vem de query string e nunca é a chave de uma nota real.
//  - NÃO grava nada: nem NotaEntrada, nem NotaEntradaManifestacao. A única ida ao
//    banco é a leitura do certificado ativo.
//  - Não reaproveita `sefazDfeService.manifestar` (aquela é tpAmb=1 e escreve histórico).
//
// RESULTADO ESPERADO: a SEFAZ REJEITA (a nota fictícia não consta na base dela).
// É a rejeição que prova assinatura + transporte. Um "aceito" aqui seria o alarme.
router.get('/diag-manifestacao-sefaz', async (req, res) => {
    try {
        const homolog = require('../services/manifestacaoHomologacaoService');
        // Teto curto de propósito (15s por evento): é diagnóstico dentro de um HTTP.
        const relatorio = await homolog.diagnosticar({ timeoutMs: homolog.TIMEOUT_PADRAO_MS });
        res.json(relatorio);
    } catch (err) {
        // `diagnosticar` já é blindado; este catch é a rede de segurança para que a
        // rota NUNCA fique sem resposta (o pedido era: nunca um 500 sem corpo).
        console.error('[diag-manifestacao-sefaz]', err);
        if (!res.headersSent) {
            res.status(500).json({
                ok: false,
                veredito: 'NÃO PROVADO — erro inesperado no diagnóstico.',
                erro: String(err?.message || err).substring(0, 500)
            });
        }
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// NF-e de devolução — referência da nota de origem POR ITEM (NT 2025.002 v1.51,
// regras VC02-14 / VC03-20). Produção passa a exigir em 05/10/2026.
// NENHUMA DAS DUAS ROTAS ABAIXO EMITE NOTA. Mas só a de SIMULAÇÃO EM MASSA é
// realmente somente leitura: a individual pode buscar o XML da nota de origem na API
// do Conta Azul e gravá-lo no volume (cache de `xmlNfeService`). Cada rota declara
// isso na própria resposta — não trocar por um `somenteLeitura: true` genérico.
// ─────────────────────────────────────────────────────────────────────────────

// GET /api/admin-exec/diag-devolucao-ref-item?numero=<nº da devolução>
// Mostra, para UMA devolução: de onde vieram os itens da nota de origem
// (payload / xml-local / xml-ca), a lista de itens dessa nota e o nItem casado
// com cada item devolvido. NÃO EMITE NOTA.
// É UMA devolução, sob demanda: aqui a busca do XML no Conta Azul CONTINUA ligada
// (é justamente o que se quer conferir quando a nota é antiga do CA).
router.get('/diag-devolucao-ref-item', async (req, res) => {
    try {
        const numero = parseInt(req.query.numero, 10);
        if (!Number.isFinite(numero)) return res.status(400).json({ error: 'Informe ?numero=<nº da devolução>.' });

        const emissao = require('../services/focusNfeEmissaoService');
        const { normalizarChaveNFe, normalizarChaveNFeTolerante } = require('../utils/documento');

        const dev = await prisma.devolucao.findFirst({
            where: { numero },
            include: {
                itens: { include: { produto: true } },
                pedidoOriginal: true,
                // o cliente entra só para conferir as travas de cadastro da emissão
                // (endereço/CPF-CNPJ) — são elas que hoje falham SEM deixar motivo gravado.
                cliente: true,
            },
        });
        if (!dev) return res.status(404).json({ error: `Devolução nº ${numero} não encontrada.` });

        const pedido = dev.pedidoOriginal;
        const notaVendaApp = pedido ? await emissao.notaAutorizadaDoPedido(pedido.id) : null;
        // Mesma normalização TOLERANTE que a emissão usa (`pedidos.nfe_chave` vem crua do CA).
        // A estrita é calculada junto só para expor quando a chave está fora do padrão.
        const chaveBruta = notaVendaApp?.chave || pedido?.nfeChave || '';
        const chaveOriginal = normalizarChaveNFeTolerante(chaveBruta);
        const chaveEstrita = normalizarChaveNFe(chaveBruta);
        const numeroOriginal = notaVendaApp?.numero || pedido?.nfeNumero || null;

        const interruptor = await emissao.refItemLigada();
        const origem = chaveOriginal || notaVendaApp
            ? await emissao.itensDaNotaOriginal({ notaVendaApp, chaveOriginal })
            : { fonte: null, itens: [] };

        const rotuloNota = numeroOriginal ? `nº ${numeroOriginal}` : chaveOriginal;
        const itensValidos = (dev.itens || []).filter(i => Number(i.quantidade) > 0);
        const usados = new Set(); // mesmo consumo de linha que a emissão faz
        const casamento = itensValidos.map((item) => {
            // 5º argumento: recebe o motivo quando NÃO resolve. Espelha a emissão, que
            // RECUSA (não reaproveita nItem) quando as linhas daquele produto na nota de
            // origem acabaram — o diagnóstico tem que dizer o mesmo que a emissão faria.
            const detalhe = {};
            const achado = emissao.acharItemOrigem(item, origem.itens, rotuloNota, usados, detalhe);
            return {
                produto: item.produto?.nome || null,
                codigo: item.produto?.codigo || null,
                produtoId: item.produtoId,
                quantidadeDevolvida: Number(item.quantidade),
                nItemOrigem: achado?.nItem ?? null,
                casouCom: achado ? { codigo: achado.codigo, descricao: achado.descricao, quantidade: achado.quantidade } : null,
                resolvido: !!achado,
                motivo: achado ? null : (detalhe.motivo === 'linhas-esgotadas'
                    ? `O produto aparece menos vezes na NF-e ${rotuloNota} do que nas linhas desta devolução — todas as linhas dele na nota de origem já foram apontadas por outro item devolvido. A emissão RECUSA (não aponta o mesmo item de origem duas vezes).`
                    : `Produto não consta na NF-e ${rotuloNota} da venda.`),
            };
        });

        // ── Travas reais de `emitirDevolucao`, na MESMA ordem em que ela as aplica ──
        // Existe para não presumir nada: a maioria destas travas falha ANTES de a
        // NotaFiscalApp ser criada, ou seja, sem gravar motivo nenhum — a aba Devoluções
        // não mostra vermelho e o único aviso é o toast do momento. Aqui elas ficam
        // visíveis. Desde 09/2026 `pedidoOriginal.bonificacao` DESPACHA (logo após a trava
        // ATIVA) para `emitirDevolucaoBonificacao` — caminho próprio (CFOP 1949/2949), com
        // travas próprias: ver `diag-nf-devolucao-bonificacao`. Esta lista é a do caminho
        // da VENDA; para devolução de BN# ela só vale até a linha do despacho.
        const cli = dev.cliente;
        const docCli = String(cli?.Documento || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
        const faltandoCad = [];
        if (cli && !cli.End_Logradouro) faltandoCad.push('endereço (rua)');
        if (cli && !cli.End_Numero) faltandoCad.push('número');
        if (cli && !cli.End_Bairro) faltandoCad.push('bairro');
        if (cli && !cli.End_Cidade) faltandoCad.push('cidade');
        if (cli && !cli.End_Estado) faltandoCad.push('UF');
        if (cli && !cli.End_CEP) faltandoCad.push('CEP');
        const focusNfeSvc = require('../services/focusNfeService');
        const refNota = `nfd-${focusNfeSvc.ambiente() === 'producao' ? 'p' : 'h'}-${dev.id}`;
        const notaDev = await prisma.notaFiscalApp.findUnique({ where: { ref: refNota } });
        const travasDaEmissao = [
            { trava: 'status ATIVA', bloqueia: dev.status !== 'ATIVA', gravaMotivo: false, detalhe: dev.status },
            // Não é trava: é DESPACHO. Devolução de BN# sai desta lista aqui e segue as travas
            // de `emitirDevolucaoBonificacao` (conferir em diag-nf-devolucao-bonificacao?numero=).
            { trava: 'despacho: pedidoOriginal.bonificacao → caminho da devolução de BONIFICAÇÃO (as travas abaixo NÃO se aplicam)', bloqueia: !!pedido?.bonificacao, gravaMotivo: false, detalhe: pedido?.bonificacao ? `BN# — ver diag-nf-devolucao-bonificacao?numero=${dev.numero}` : 'não é bonificação' },
            { trava: 'pedido especial (dev.tipo ESPECIAL ou pedidoOriginal.especial)', bloqueia: dev.tipo === 'ESPECIAL' || !!pedido?.especial, gravaMotivo: false, detalhe: `tipo=${dev.tipo} especial=${!!pedido?.especial}` },
            { trava: 'já tem NF de devolução do Conta Azul', bloqueia: !!dev.notaDevolucaoCA, gravaMotivo: false, detalhe: dev.notaDevolucaoCA || null },
            { trava: 'NF-e original da venda encontrada', bloqueia: !chaveOriginal, gravaMotivo: false, detalhe: chaveOriginal || 'sem chave' },
            { trava: 'idempotência (nota já AUTORIZADO/PROCESSANDO)', bloqueia: !!notaDev && ['AUTORIZADO', 'PROCESSANDO'].includes(notaDev.status), gravaMotivo: false, detalhe: notaDev?.status || 'sem registro' },
            { trava: 'cliente com CPF/CNPJ', bloqueia: !docCli, gravaMotivo: false, detalhe: docCli ? 'ok' : 'sem documento' },
            { trava: 'cadastro do cliente completo (endereço/CEP)', bloqueia: faltandoCad.length > 0, gravaMotivo: false, detalhe: faltandoCad.length ? `falta ${faltandoCad.join(', ')}` : 'ok' },
            { trava: 'devolução com itens (quantidade > 0)', bloqueia: itensValidos.length === 0, gravaMotivo: false, detalhe: `${itensValidos.length} item(ns)` },
            { trava: 'referência por item resolve (só com o interruptor ligado)', bloqueia: interruptor && casamento.some(c => !c.resolvido), gravaMotivo: true, detalhe: interruptor ? `${casamento.filter(c => !c.resolvido).length} sem casar` : 'interruptor desligado' },
        ];
        // `bonificacao` aparece como DESPACHO (não trava): a BN# tem caminho próprio desde 09/2026.

        res.json({
            ok: true,
            emiteNota: false,
            somenteLeitura: false,
            observacao: 'Não emite nota nenhuma. Mas pode BAIXAR o XML da nota de origem no Conta Azul e guardá-lo em uploads/xml-nfe (cache) — por isso não é 100% somente leitura.',
            // gravaMotivo=false → se essa trava barrar, NADA fica gravado: a aba Devoluções
            // não mostra texto vermelho e o motivo só aparece no aviso do momento do clique.
            travasDaEmissao,
            // A emissão para na PRIMEIRA trava — as de baixo nem chegam a ser avaliadas.
            // É esta que determina o que o usuário vê (e se sobra motivo gravado ou não).
            primeiraQueBloqueia: travasDaEmissao.find(t => t.bloqueia) || null,
            emitiriaHoje: !travasDaEmissao.some(t => t.bloqueia),
            notaDevolucaoNoApp: notaDev ? { ref: notaDev.ref, status: notaDev.status, numero: notaDev.numero, mensagemSefaz: notaDev.mensagemSefaz } : null,
            devolucao: { numero: dev.numero, id: dev.id, status: dev.status, tipo: dev.tipo },
            pedido: { numero: pedido?.numero ?? null, especial: !!pedido?.especial, bonificacao: !!pedido?.bonificacao },
            notaOrigem: {
                numero: numeroOriginal,
                chave: chaveOriginal || null,
                chaveBruta: chaveBruta || null,
                // true = a chave só é aceita pela regra tolerante (prefixo "NFe"/pontuação na
                // chave gravada crua do CA). A regra estrita a recusaria e a nota não sairia.
                chaveSoPelaRegraTolerante: !!chaveOriginal && !chaveEstrita,
                temNotaDoApp: !!notaVendaApp,
            },
            interruptor: { chave: 'nfe_devolucao_ref_item', ligado: interruptor, obrigatorioEm: emissao.DATA_OBRIGATORIA_REF_ITEM },
            fonte: origem.fonte,
            itensDaNotaOrigem: origem.itens,
            casamento,
            resumo: {
                itensDevolvidos: casamento.length,
                resolvidos: casamento.filter(c => c.resolvido).length,
                naoResolvidos: casamento.filter(c => !c.resolvido).length,
            },
        });
    } catch (err) {
        console.error('[diag-devolucao-ref-item]', err);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/diag-devolucoes-ref-item-simulacao?dias=90&limite=300
// Roda a resolução do nItem para as devoluções ATIVAS do período e diz quantas
// resolveriam e quais falhariam (com motivo). É a prova, ANTES de 05/10/2026, de que
// virar o interruptor não vai travar o Caixa. NÃO EMITE NOTA.
// SOMENTE LEITURA DE VERDADE: a fonte `xml-ca` fica DESLIGADA aqui (`permitirRede: false`).
// Sem isso, `?dias=730` viraria centenas de GETs sequenciais na API do Conta Azul — cada um
// ainda gravando o XML no volume — e estouraria o tempo da requisição. Devolução que só
// resolveria com o XML do CA sai num balde próprio, para ser conferida uma a uma na rota
// individual. Por isso também existe `limite` (teto de linhas por chamada).
router.get('/diag-devolucoes-ref-item-simulacao', async (req, res) => {
    try {
        const dias = Math.min(Math.max(parseInt(req.query.dias, 10) || 90, 1), 730);
        const limite = Math.min(Math.max(parseInt(req.query.limite, 10) || 300, 1), 2000);
        const desde = new Date(Date.now() - dias * 24 * 3600 * 1000);

        const emissao = require('../services/focusNfeEmissaoService');
        const { normalizarChaveNFe, normalizarChaveNFeTolerante } = require('../utils/documento');

        // ⚠️ O filtro espelha AS TRAVAS REAIS do caminho de VENDA de `emitirDevolucao`, não a
        // convenção do resto deste arquivo. As travas são três — `status === 'ATIVA'`, especial
        // (`dev.tipo === 'ESPECIAL' || pedidoOriginal.especial`) e `notaDevolucaoCA`.
        // Desde 09/2026 `pedidoOriginal.bonificacao` é DESPACHO para o caminho próprio da
        // devolução de bonificação (`emitirDevolucaoBonificacao`: referencia a NF-e da
        // BONIFICAÇÃO emitida pelo app, nunca `pedido.nfeChave`). Por isso a BN# fica FORA
        // desta simulação (`bonificacao: false`): a resolução dela é outra (payload da nota de
        // bonificação) e se confere em `diag-nf-devolucao-bonificacao`. Antes de 09/2026 a
        // BN# entrava aqui porque não havia trava nem despacho — e teria saído como
        // "devolução de venda" CFOP 1201 (documento errado); o despacho fecha isso.
        // `notaDevolucaoCA` continua sendo tratado dentro do laço (balde `naoAplicaveis`).
        // `tipo` é NOT NULL no schema, então o `not` aqui não esconde linha nenhuma
        // (ver a regra do `not`/`notIn` que exclui `null`).
        const filtro = {
            status: 'ATIVA',
            dataDevolucao: { gte: desde },
            tipo: { not: 'ESPECIAL' },
            pedidoOriginal: { especial: false, bonificacao: false },
        };
        const totalNoPeriodo = await prisma.devolucao.count({ where: filtro });
        const devolucoes = await prisma.devolucao.findMany({
            where: filtro,
            include: {
                itens: { include: { produto: true } },
                pedidoOriginal: true,
            },
            orderBy: { numero: 'desc' }, // as mais recentes primeiro — são as que importam para a virada
            take: limite,
        });

        const falhas = [];         // emitiriam hoje, mas a referência por item NÃO resolve → é o que a virada quebraria
        const naoAplicaveis = [];  // já não emitem hoje, com ou sem a virada (VERIFICADO, não presumido)
        const precisamXmlDoCA = []; // indeterminadas AQUI: só o XML do Conta Azul resolveria, e esta rota não busca
        // AVISO SOBREPOSTO (não é balde exclusivo — a mesma devolução também cai num dos de cima):
        // chave fora do padrão, que vale pela regra antiga/tolerante e NÃO valeria pela estrita.
        const chaveSoPelaRegraTolerante = [];
        const porFonte = {};
        let resolvidas = 0;

        for (const dev of devolucoes) {
            const pedido = dev.pedidoOriginal;
            const registro = { devolucao: dev.numero, pedido: pedido?.numero ?? null };
            try {
                // Estas duas já não geram NF hoje (travas antigas do serviço). Ficam num balde
                // separado de propósito: misturá-las com as falhas inflaria o número que o dono
                // vai usar para decidir se pode virar a chave.
                if (dev.notaDevolucaoCA) { naoAplicaveis.push({ ...registro, motivo: `Já tem NF de devolução do CA (nº ${dev.notaDevolucaoCA}) — não emite.` }); continue; }
                const notaVendaApp = pedido ? await emissao.notaAutorizadaDoPedido(pedido.id) : null;
                // As DUAS normalizações, lado a lado. A emissão usa a TOLERANTE; a estrita
                // recusaria chave com prefixo "NFe"/pontuação — e `pedidos.nfe_chave` é gravada
                // crua da API do Conta Azul. Só dá para dizer "já não emite hoje" quando
                // NENHUMA das duas devolve chave; caso contrário seria afirmação não verificada.
                const chaveBruta = notaVendaApp?.chave || pedido?.nfeChave || '';
                const chaveOriginal = normalizarChaveNFeTolerante(chaveBruta);
                const chaveEstrita = normalizarChaveNFe(chaveBruta);
                const numeroOriginal = notaVendaApp?.numero || pedido?.nfeNumero || null;
                if (!chaveOriginal) { naoAplicaveis.push({ ...registro, motivo: 'Sem chave da NF-e original da venda por nenhuma das duas regras (nem extraindo só os dígitos) — já não emite hoje.' }); continue; }
                if (!chaveEstrita) {
                    // Este balde é a prova do risco do dia: com a regra ESTRITA estas devoluções
                    // parariam de emitir. Depois da correção (emissão usa a tolerante) ele deve
                    // ficar VAZIO no relatório — é essa a evidência que interessa ao dono.
                    chaveSoPelaRegraTolerante.push({ ...registro, chaveBruta: String(chaveBruta).slice(0, 60), motivo: 'Chave da NF-e de venda gravada fora do padrão (prefixo/pontuação): resolve pela regra antiga/tolerante, NÃO resolveria pela regra estrita.' });
                }

                const origem = await emissao.itensDaNotaOriginal({ notaVendaApp, chaveOriginal, permitirRede: false });
                if (origem.redeNecessaria) {
                    precisamXmlDoCA.push({ ...registro, motivo: `Sem payload da nota no app e sem XML no volume — precisaria buscar o XML da NF-e nº ${numeroOriginal || '?'} no Conta Azul. Esta rota não busca (para não martelar a API do CA); confira com diag-devolucao-ref-item?numero=${dev.numero}.` });
                    continue;
                }
                if (!origem.itens.length) {
                    falhas.push({ ...registro, motivo: `Itens da NF-e nº ${numeroOriginal || '?'} não puderam ser lidos (nota sem itens no payload e XML local ilegível).` });
                    continue;
                }
                porFonte[origem.fonte] = (porFonte[origem.fonte] || 0) + 1;

                const rotuloNota = numeroOriginal ? `nº ${numeroOriginal}` : chaveOriginal;
                const usados = new Set(); // mesmo consumo de linha que a emissão faz
                // 5º argumento: motivo da recusa. A emissão RECUSA (não reaproveita nItem)
                // quando as linhas daquele produto na nota de origem acabaram; a simulação
                // precisa contar essa devolução como falha pelo mesmo motivo, senão o
                // relatório mente sobre o que a emissão faria.
                const semCasar = [];
                for (const i of (dev.itens || []).filter(x => Number(x.quantidade) > 0)) {
                    const detalhe = {};
                    if (emissao.acharItemOrigem(i, origem.itens, rotuloNota, usados, detalhe)) continue;
                    const rotuloItem = `${i.produto?.nome || i.produtoId} (código ${i.produto?.codigo || '—'})`;
                    semCasar.push(detalhe.motivo === 'linhas-esgotadas'
                        ? `${rotuloItem} — aparece menos vezes na nota de origem do que nas linhas da devolução; todas as linhas dele já foram apontadas por outro item devolvido`
                        : rotuloItem);
                }
                if (semCasar.length) {
                    falhas.push({ ...registro, fonte: origem.fonte, motivo: `Itens sem item próprio para referenciar na NF-e nº ${numeroOriginal || '?'}: ${semCasar.join('; ')}` });
                    continue;
                }
                resolvidas++;
            } catch (e) {
                falhas.push({ ...registro, motivo: `Erro ao simular: ${e.message}` });
            }
        }

        res.json({
            ok: true,
            emiteNota: false,
            somenteLeitura: true,
            observacao: 'Não emite nota, não grava arquivo e NÃO chama a API do Conta Azul (a fonte xml-ca fica desligada nesta rota). Só lê o banco e os XMLs já guardados no volume.',
            // Quem lê `falhariam` precisa saber exatamente que população foi medida — senão o
            // número decide a virada da chave sem que ninguém saiba o que ficou de fora.
            escopo: {
                travasDaEmissaoEspelhadas: [
                    "status === 'ATIVA' (devolução revertida não emite) — filtro SQL",
                    "especial: dev.tipo === 'ESPECIAL' OU pedidoOriginal.especial — filtro SQL",
                    'notaDevolucaoCA preenchida (já tem NF do Conta Azul) — balde naoAplicaveis',
                    'NF-e original da venda ausente (nenhuma das duas normalizações de chave resolve) — balde naoAplicaveis',
                ],
                foraDestaSimulacao: [
                    'bonificação: desde 09/2026 emitirDevolucao DESPACHA pedidoOriginal.bonificacao para emitirDevolucaoBonificacao (referencia a NF-e da BONIFICAÇÃO do app, CFOP 1949/2949). A BN# não usa pedido.nfeChave — confira-a em diag-nf-devolucao-bonificacao?numero=.',
                ],
                travasDaEmissaoNAOSimuladas: [
                    'cadastro do cliente incompleto (endereço, número, bairro, cidade, UF, CEP)',
                    'cliente sem CPF/CNPJ',
                    'devolução sem itens com quantidade > 0',
                    'idempotência: nota já AUTORIZADO/PROCESSANDO nesta ref',
                    'rejeição da SEFAZ / validação da Focus',
                ],
                porQue: 'As travas NÃO simuladas já barram a emissão HOJE, com ou sem a virada da chave — entrariam no número sem ser efeito da mudança. Uma devolução barrada por elas pode aparecer como "resolveria" aqui e mesmo assim não emitir.',
            },
            dias,
            limite,
            totalNoPeriodo,
            truncado: totalNoPeriodo > devolucoes.length,
            interruptor: { chave: 'nfe_devolucao_ref_item', ligado: await emissao.refItemLigada(), obrigatorioEm: emissao.DATA_OBRIGATORIA_REF_ITEM },
            analisadas: devolucoes.length,
            resolveriam: resolvidas,
            falhariam: falhas.length,
            precisariamXmlDoCA: precisamXmlDoCA.length,
            chaveSoPelaRegraTolerante: chaveSoPelaRegraTolerante.length,
            naoEmitemHoje: naoAplicaveis.length,
            porFonte,
            falhas,
            precisamXmlDoCA,
            listaChaveSoPelaRegraTolerante: chaveSoPelaRegraTolerante,
            naoAplicaveis,
        });
    } catch (err) {
        console.error('[diag-devolucoes-ref-item-simulacao]', err);
        res.status(500).json({ error: err.message });
    }
});

// ─────────────────────────────────────────────────────────────────────────────
// Caixa sem movimento presos na fila de conferência (docs/caixa-pilulas/plano.md)
//
// Antes da correção de 10/2026, a virada do dia (caixaConferenciaWorker) mandava
// TODO caixa ABERTO para "A conferir", mesmo caixa de R$ 0,00 (sem entrega,
// despesa, adiantamento ou cobrança). Essas duas rotas encontram e, se o dono
// pedir, limpam o que já ficou presos assim ANTES da correção. NÃO rodar a
// de limpeza sem o dono decidir — só diagnosticar primeiro.
// ─────────────────────────────────────────────────────────────────────────────

// GET /api/admin-exec/diag-caixa-sem-movimento
// Lista caixa ABERTO + enviadoConferenciaEm preenchido + dinheiroConferido=false
// que, recalculado agora, não tem NENHUM movimento no dia. Só leitura.
router.get('/diag-caixa-sem-movimento', async (req, res) => {
    try {
        const cfgConferencia = require('../config/caixaConferenciaConfig');
        const conf = require('../services/caixaConferenciaService');
        const cfg = await cfgConferencia.get();

        const candidatos = await prisma.caixaDiario.findMany({
            where: { status: 'ABERTO', enviadoConferenciaEm: { not: null }, dinheiroConferido: false },
            include: { vendedor: { select: { nome: true } } },
            orderBy: { dataReferencia: 'desc' },
            take: 500,
        });

        const semMovimento = [];
        for (const c of candidatos) {
            let calc;
            try { calc = await conf.calcularValorAPrestar(c.vendedorId, c.dataReferencia, cfg); }
            catch (e) { console.error(`[diag-caixa-sem-movimento] falha ao calcular ${c.id}:`, e.message); continue; }
            if (calc.temMovimento) continue;
            semMovimento.push({
                caixaId: c.id,
                vendedorId: c.vendedorId,
                vendedorNome: c.vendedor?.nome || 'Usuário',
                dataReferencia: c.dataReferencia,
                enviadoConferenciaEm: c.enviadoConferenciaEm,
                enviadoConferenciaOrigem: c.enviadoConferenciaOrigem,
                valorAPrestar: calc.valorAPrestar,
            });
        }

        res.json({
            analisados: candidatos.length,
            semMovimento: semMovimento.length,
            caixas: semMovimento,
            proximoPasso: semMovimento.length
                ? 'POST /api/admin-exec/caixa-limpar-fila-sem-movimento (zera só os 4 campos enviadoConferencia*; não toca status nem valores). Confirmar com o dono antes.'
                : null,
        });
    } catch (err) {
        console.error('[diag-caixa-sem-movimento]', err);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/caixa-limpar-fila-sem-movimento
// Recomputa cada caixa ABERTO + enviadoConferenciaEm + dinheiroConferido=false no
// servidor e, para o que realmente não tem movimento, zera SÓ os 4 campos
// enviadoConferencia* (volta pra ABERTO comum, fora da fila) — não toca status,
// valores nem dinheiroConferido. ⚠️ Ação do dono: não rodar sozinho em produção.
router.post('/caixa-limpar-fila-sem-movimento', async (req, res) => {
    try {
        const cfgConferencia = require('../config/caixaConferenciaConfig');
        const conf = require('../services/caixaConferenciaService');
        const cfg = await cfgConferencia.get();

        const candidatos = await prisma.caixaDiario.findMany({
            where: { status: 'ABERTO', enviadoConferenciaEm: { not: null }, dinheiroConferido: false },
            select: { id: true, vendedorId: true, dataReferencia: true },
            take: 500,
        });

        let limpos = 0;
        const detalhe = [];
        for (const c of candidatos) {
            let calc;
            try { calc = await conf.calcularValorAPrestar(c.vendedorId, c.dataReferencia, cfg); }
            catch (e) { console.error(`[caixa-limpar-fila-sem-movimento] falha ao calcular ${c.id}:`, e.message); continue; }
            if (calc.temMovimento) continue;
            await prisma.caixaDiario.update({
                where: { id: c.id },
                data: {
                    enviadoConferenciaEm: null,
                    enviadoConferenciaPorId: null,
                    enviadoConferenciaPorNome: null,
                    enviadoConferenciaOrigem: null,
                },
            });
            limpos++;
            detalhe.push({ caixaId: c.id, vendedorId: c.vendedorId, dataReferencia: c.dataReferencia });
        }

        res.json({ analisados: candidatos.length, limpos, detalhe });
    } catch (err) {
        console.error('[caixa-limpar-fila-sem-movimento]', err);
        res.status(500).json({ error: err.message });
    }
});

// ═════════════════════════════════════════════════════════════════
// INDICADORES DE GESTÃO — snapshot de custo no item do pedido (10/2026)
// ═════════════════════════════════════════════════════════════════

// POST /api/admin-exec/indicadores-backfill-snapshot?de=YYYY-MM-DD&ate=YYYY-MM-DD&dry=1&limite=500 (padrão 500; repetir até restantes = 0)
// Grava snapshot ESTIMADO (custoSnapshotEstimado=true) em itens de pedidos que contam como receita e
// ainda não têm snapshot. Idempotente. dry=1 (padrão) NÃO grava — é o diagnóstico de cobertura.
// Para gravar de verdade: dry=0. Rodar fora do horário de pico; repetir até restantes = 0.
router.post('/indicadores-backfill-snapshot', async (req, res) => {
    try {
        const YMD = /^\d{4}-\d{2}-\d{2}$/;
        const de = req.query.de ? String(req.query.de) : null;
        const ate = req.query.ate ? String(req.query.ate) : null;
        if ((de && !YMD.test(de)) || (ate && !YMD.test(ate))) return res.status(400).json({ error: 'de/ate no formato YYYY-MM-DD.' });
        const dry = String(req.query.dry ?? '1') !== '0';
        const svc = require('../services/custoSnapshotService');
        const r = await svc.backfillRetroativo({ de, ate, dry, limite: req.query.limite, reestimar: String(req.query.reestimar || '0') === '1', corte: req.query.corte || null });
        res.json(r);
    } catch (err) {
        console.error('[indicadores-backfill-snapshot]', err);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/diag-indicadores-snapshot — cobertura do snapshot por mês (real / estimado / sem)
router.get('/diag-indicadores-snapshot', async (req, res) => {
    try {
        const svc = require('../services/custoSnapshotService');
        const meses = await svc.diagCobertura();
        const marcadas = await prisma.categoriaDespesa.count({ where: { compraDeEstoque: true } });
        const cfg = await require('../services/indicadoresConfigService').getAliquota();
        res.json({ meses, categoriasMarcadasCompraDeEstoque: marcadas, aliquotaImpostoVenda: cfg });
    } catch (err) {
        console.error('[diag-indicadores-snapshot]', err);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/diag-indicadores-ordens — apuração de custo/perda das ordens de produção (só leitura)
router.get('/diag-indicadores-ordens', async (req, res) => {
    try {
        const [finalizadas, apuradas, estimadas, semProduzida] = await Promise.all([
            prisma.ordemProducao.count({ where: { status: 'FINALIZADA' } }),
            prisma.ordemProducao.count({ where: { status: 'FINALIZADA', custoApuradoEm: { not: null } } }),
            prisma.ordemProducao.count({ where: { status: 'FINALIZADA', custoApuradoEstimado: true } }),
            prisma.ordemProducao.count({ where: { status: 'FINALIZADA', quantidadeProduzida: { lte: 0 } } })
        ]);
        const ultimas = await prisma.ordemProducao.findMany({
            where: { status: 'FINALIZADA' }, orderBy: { dataFim: 'desc' }, take: 5,
            select: {
                numero: true, dataFim: true, quantidadePlanejada: true, quantidadeProduzida: true,
                custoPadraoTotal: true, custoRealizadoTotal: true, custoUnitarioPadrao: true, custoUnitarioReal: true,
                rendimentoRealPct: true, rendimentoFichaPct: true, perdaRealPct: true, quantidadePerdida: true,
                perdaValor: true, insumosSemPreco: true, custoApuradoEstimado: true, custoApuradoEm: true
            }
        });
        res.json({ finalizadas, apuradas, semApuracao: finalizadas - apuradas, estimadas, finalizadasSemQuantidadeProduzida: semProduzida, ultimas });
    } catch (err) {
        console.error('[diag-indicadores-ordens]', err);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/indicadores-backfill-ordens?dry=1&limite=200 — apura ordens antigas (dry=1 é o PADRÃO; dry=0 grava)
router.get('/indicadores-backfill-ordens', async (req, res) => {
    try {
        const dry = String(req.query.dry ?? '1') !== '0';
        const limite = Math.min(Math.max(parseInt(req.query.limite, 10) || 200, 1), 1000);
        res.json(await require('../services/ordemCustoService').backfill({ limite, dry }));
    } catch (err) {
        console.error('[indicadores-backfill-ordens]', err);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/indicadores-ajustes-dados?dry=1&passos=compra-estoque,agua,milheiro,referencias,reestimar-snapshots
// Ajustes de DADOS da análise de setembro/2026. dry=1 é o PADRÃO (não grava); dry=0 aplica. Idempotente; cada passo
// devolve antes/depois. `passos` (query ou body) aplica um por vez; sem `passos` roda todos na ordem segura.
router.post('/indicadores-ajustes-dados', async (req, res) => {
    try {
        const svc = require('../services/indicadoresAjustesService');
        const dry = String(req.query.dry ?? '1') !== '0';
        const bruto = req.query.passos ?? req.body?.passos;
        const lista = Array.isArray(bruto) ? bruto : (bruto ? String(bruto).split(',').map((x) => x.trim()).filter(Boolean) : svc.PASSOS);
        const invalidos = lista.filter((p) => !svc.PASSOS.includes(p));
        if (invalidos.length) return res.status(400).json({ error: `Passo(s) desconhecido(s): ${invalidos.join(', ')}. Válidos: ${svc.PASSOS.join(', ')}.` });
        const YMD = /^\d{4}-\d{2}-\d{2}$/;
        const de = req.query.de ? String(req.query.de) : null, ate = req.query.ate ? String(req.query.ate) : null;
        if ((de && !YMD.test(de)) || (ate && !YMD.test(ate))) return res.status(400).json({ error: 'de/ate no formato YYYY-MM-DD.' });
        res.json(await svc.executar({ passos: lista, dry, de, ate, limite: req.query.limite }));
    } catch (err) {
        console.error('[indicadores-ajustes-dados]', err);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/correcao-referencias-compras/baseline[?receitas=0] — retrato ANTES/DEPOIS (só leitura; salva em
// backend/uploads/correcao-referencias/baseline_*.json): estoque/custo/compras dos insumos e origens, custo de todas as
// receitas ativas, checksum dos snapshots de custo dos pedidos, do financeiro e das notas.
router.get('/correcao-referencias-compras/baseline', async (req, res) => {
    try {
        const svc = require('../services/correcaoReferenciasComprasService');
        res.json(await svc.baseline({ comReceitas: String(req.query.receitas ?? '1') !== '0', salvar: String(req.query.salvar ?? '1') !== '0' }));
    } catch (err) {
        console.error('[correcao-referencias-compras/baseline]', err);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/correcao-referencias-compras?dry=1&passo=notas&grupo=calabresa[&nota=252383][&reverter=1][&usuarioId=..]
// Plano de 06/12/2026 (docs/indicadores/PLANO-correcao-referencias-compras.md): move compras+estoque das referências erradas
// para o insumo da receita, pelo fluxo OFICIAL de "corrigir entrada" da nota (nunca UPDATE direto), e demais ajustes.
//   dry=1 é o PADRÃO (não grava). dry=0 EXIGE `passo` explícito e roda UM passo por vez (passo=todos com dry=0 → 400);
//   passo=notas exige UM grupo (grupo=todos → 400); nota=<número|id> exige o grupo dela (número repetido entre fornecedores → 400, informar o id).
//   passo: unidade-gordura | notas | vinculos | unidade-itempcp | espelho-custo | zerar-residuos | inativar-origens | recategorizar | todos(só dry/reverter)
//   grupo (só notas): calabresa | gordura | leite | empanar | tipo1   (ordem segura: nessa sequência)
//   reverter=1: só TUDO-OU-NADA (passo=todos&grupo=todos); parcial → 400. Usa o retrato "antes" de backend/uploads/correcao-referencias/.
// Idempotente. NUNCA roda reestimar-snapshots. Não toca financeiro nem chama API externa.
router.post('/correcao-referencias-compras', async (req, res) => {
    try {
        const svc = require('../services/correcaoReferenciasComprasService');
        const q = { ...(req.body || {}), ...req.query };
        const dry = String(q.dry ?? '1') !== '0';
        const reverter = ['1', 'true', 'sim'].includes(String(q.reverter ?? '0').toLowerCase());
        res.json(await svc.executar({
            passo: q.passo ? String(q.passo) : null,
            grupo: q.grupo ? String(q.grupo) : null,
            nota: q.nota ? String(q.nota) : null,
            usuarioId: q.usuarioId ? String(q.usuarioId) : null,
            dry, reverter
        }));
    } catch (err) {
        if (err.status) return res.status(err.status).json({ error: err.message });
        console.error('[correcao-referencias-compras]', err);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/contas-pagar-ajustar-competencia?categoria=Salários&vencimentoDe=2026-08-05&vencimentoAte=2026-08-05&novaCompetencia=2026-07-31[&descricaoContem=x][&dry=0]
// Move a COMPETÊNCIA de contas a pagar em lote (ex.: folha paga no dia 05 que é do mês anterior). dry=1 é o PADRÃO
// (só simula); dry=0 grava. Seleciona contas não canceladas da categoria cuja MENOR data de vencimento cai no intervalo
// (máx. 31 dias inclusivos); as que já estão na competência nova saem da lista e contam em `jaCertas`. Idempotente.
router.post('/contas-pagar-ajustar-competencia', async (req, res) => {
    try {
        const YMD = /^\d{4}-\d{2}-\d{2}$/;
        const q = req.query;
        const dry = String(q.dry ?? '1') !== '0';
        const categoria = q.categoria ? String(q.categoria) : '';
        const vencimentoDe = q.vencimentoDe ? String(q.vencimentoDe) : '';
        const vencimentoAte = q.vencimentoAte ? String(q.vencimentoAte) : '';
        const novaCompetencia = q.novaCompetencia ? String(q.novaCompetencia) : '';
        const descricaoContem = q.descricaoContem ? String(q.descricaoContem) : '';
        if (!categoria) return res.status(400).json({ error: 'Informe a categoria (nome exato).' });
        for (const [nome, v] of [['vencimentoDe', vencimentoDe], ['vencimentoAte', vencimentoAte], ['novaCompetencia', novaCompetencia]]) {
            if (!v) return res.status(400).json({ error: `Informe ${nome} no formato YYYY-MM-DD.` });
            if (!YMD.test(v) || Number.isNaN(new Date(`${v}T12:00:00Z`).getTime()) || new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) !== v) {
                return res.status(400).json({ error: `${nome} inválido: use uma data real no formato YYYY-MM-DD.` });
            }
        }
        const dDe = new Date(`${vencimentoDe}T12:00:00Z`), dAte = new Date(`${vencimentoAte}T12:00:00Z`);
        if (dAte < dDe) return res.status(400).json({ error: 'vencimentoAte não pode ser anterior a vencimentoDe.' });
        if ((dAte - dDe) / 86400000 >= 31) return res.status(400).json({ error: 'Intervalo de vencimento maior que 31 dias — reduza o período.' });

        const ymd = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
        // mesmo padrão do PUT /:id de contasPagar.js (parseVencimento): meio-dia em Brasília
        const novaData = new Date(`${novaCompetencia}T12:00:00-03:00`);

        const where = { status: { not: 'CANCELADO' }, categoria };
        if (descricaoContem) where.descricao = { contains: descricaoContem, mode: 'insensitive' };
        const candidatas = await prisma.contaPagar.findMany({
            where,
            select: { id: true, descricao: true, valorTotal: true, competencia: true, origem: true, notaEntrada: { select: { id: true } }, parcelas: { select: { dataVencimento: true } } },
        });

        const contas = [];
        let jaCertas = 0;
        for (const c of candidatas) {
            const venc = c.parcelas.map((p) => ymd(p.dataVencimento)).filter(Boolean).sort()[0];
            if (!venc || venc < vencimentoDe || venc > vencimentoAte) continue;
            if (ymd(c.competencia) === novaCompetencia) { jaCertas++; continue; }
            contas.push({
                id: c.id, descricao: c.descricao, valorTotal: Number(c.valorTotal), vencimento: venc,
                competenciaAntes: ymd(c.competencia), competenciaDepois: novaCompetencia,
                // mesma regra do PUT /:id de contasPagar.js: despesa de nota (NFE/NFSE ou com notaEntrada) mantém a dataEmissao da nota
                veioDeNota: ['NFE', 'NFSE'].includes(c.origem) || !!c.notaEntrada,
            });
        }
        const valorTotal = Math.round(contas.reduce((s, c) => s + c.valorTotal, 0) * 100) / 100;

        let alteradas = 0, dataEmissaoAtualizadas = 0;
        if (!dry && contas.length) {
            const r = await prisma.contaPagar.updateMany({ where: { id: { in: contas.map((c) => c.id) } }, data: { competencia: novaData } });
            alteradas = r.count;
            // despesa que NÃO veio de nota: a emissão acompanha a competência (como no PUT /:id); a contabilidade filtra por dataEmissao
            const idsSemNota = contas.filter((c) => !c.veioDeNota).map((c) => c.id);
            if (idsSemNota.length) {
                const re = await prisma.contaPagar.updateMany({ where: { id: { in: idsSemNota } }, data: { dataEmissao: novaData } });
                dataEmissaoAtualizadas = re.count;
            }
            const resumo = { filtro: { categoria, vencimentoDe, vencimentoAte, novaCompetencia, descricaoContem: descricaoContem || null }, total: contas.length, valorTotal, alteradas, dataEmissaoAtualizadas, contas: contas.map((c) => ({ id: c.id, veioDeNota: c.veioDeNota, antes: c.competenciaAntes, depois: c.competenciaDepois })) };
            console.log('[contas-pagar-ajustar-competencia]', JSON.stringify(resumo));
            try {
                await prisma.auditLog.create({
                    data: {
                        acao: 'AJUSTAR_COMPETENCIA_CONTAS_PAGAR', entidade: 'ContaPagar',
                        entidadeId: contas.map((c) => c.id).join(','), detalhes: JSON.stringify(resumo),
                        usuarioId: 'admin-exec', usuarioNome: 'Ajuste de competência (admin-exec)',
                    },
                });
            } catch (logErr) {
                console.error('[contas-pagar-ajustar-competencia] falha no audit log (ajuste já efetivado):', logErr.message);
            }
        }
        res.json({ dry, filtro: { categoria, vencimentoDe, vencimentoAte, novaCompetencia, descricaoContem: descricaoContem || null }, total: contas.length, valorTotal, jaCertas, contas, alteradas, dataEmissaoAtualizadas });
    } catch (err) {
        console.error('[contas-pagar-ajustar-competencia]', err);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/etiquetas-cozinha-classificar[?aplicar=1]
// POST /api/admin-exec/impressora-ajustes  { impressoraId, ajustes:{ gwInverter?, gfCompressao?, offsetX?, offsetY?, col1X?, col2X?, densidade?, velocidade? } }
// Atalho p/ calibrar a Zebra sem tela/deploy. MESCLA com os ajustes atuais (valor null remove a chave). Mesma validação do PUT.
router.post('/impressora-ajustes', async (req, res) => {
    try {
        const svcImp = require('../services/impressaoService');
        const { impressoraId, ajustes } = req.body || {};
        if (!impressoraId || typeof ajustes !== 'object' || ajustes === null || Array.isArray(ajustes)) return res.status(400).json({ error: 'Envie { impressoraId, ajustes:{...} }.' });
        const imp = await prisma.impressora.findUnique({ where: { id: String(impressoraId) } });
        if (!imp) return res.status(404).json({ error: 'Impressora não encontrada.' });
        const atual = (imp.ajustes && typeof imp.ajustes === 'object') ? imp.ajustes : {};
        const mesclado = { ...atual };
        for (const [k, v] of Object.entries(ajustes)) { if (v === null) delete mesclado[k]; else mesclado[k] = v; }
        const r = svcImp.validarAjustes(mesclado);
        if (r.erro) return res.status(400).json({ error: r.erro });
        const nova = await prisma.impressora.update({ where: { id: imp.id }, data: { ajustes: r.ajustes } });
        res.json({ ok: true, impressora: nova.nome, ajustesAntes: imp.ajustes, ajustesDepois: nova.ajustes });
    } catch (e) { console.error('[admin-exec] impressora-ajustes', e.message); res.status(500).json({ error: e.message }); }
});

// Etiquetas da Cozinha (E2): sugere o grupo (RECHEIO/MASSA) dos itens SUB ativos sem grupo, pelo começo do nome
// ("Recheio de frango" -> RECHEIO, "Massa de coxinha" -> MASSA). Sem ?aplicar=1 só SIMULA (dono confirma antes).
// Nunca sobrescreve grupo já definido. Itens sem padrão ficam como estão (aparecem em "Outros").
router.post('/etiquetas-cozinha-classificar', async (req, res) => {
    try {
        const aplicar = req.query.aplicar === '1';
        const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
        const itens = await prisma.itemPcp.findMany({
            where: { tipo: 'SUB', ativo: true, grupoCozinha: null },
            select: { id: true, codigo: true, nome: true },
            orderBy: { nome: 'asc' },
        });
        const alteradas = [], semPadrao = [];
        for (const it of itens) {
            const n = norm(it.nome);
            const grupo = /^recheios?\b/.test(n) ? 'RECHEIO' : /^massas?\b/.test(n) ? 'MASSA' : null;
            if (!grupo) { semPadrao.push({ id: it.id, codigo: it.codigo, nome: it.nome }); continue; }
            if (aplicar) await prisma.itemPcp.update({ where: { id: it.id }, data: { grupoCozinha: grupo } });
            alteradas.push({ id: it.id, codigo: it.codigo, nome: it.nome, grupoCozinha: grupo });
        }
        res.json({ simulacao: !aplicar, total: alteradas.length, alteradas, semPadraoTotal: semPadrao.length, semPadrao: semPadrao.slice(0, 200) });
    } catch (err) {
        console.error('[etiquetas-cozinha-classificar]', err);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/fornecedores-espelhar-de-clientes[?nome=...&aplicar=1]
// Pessoa marcada como FORNECEDOR em `clientes` (Perfis) mas sem cadastro em `fornecedores` não aparece
// no campo Fornecedor do Contas a Pagar. Esta rota cria o espelho em `fornecedores`. Sem aplicar=1
// só SIMULA. Idempotente (casa por documento; sem documento, por razão social sem acento/caixa).
// Não apaga nada. statusEnvioCA='NAO_ENVIAR' (CA somente leitura: não entra na fila de envio).
router.post('/fornecedores-espelhar-de-clientes', async (req, res) => {
    try {
        const { normalizarDoc } = require('../utils/documento');
        const q = { ...(req.body || {}), ...req.query };
        const aplicar = ['1', 'true', true].includes(q.aplicar);
        const nome = q.nome ? String(q.nome).trim() : '';
        const semAcento = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

        const where = { Perfis: { contains: 'FORNECEDOR', mode: 'insensitive' } };
        if (nome) where.OR = [
            { Nome: { contains: nome, mode: 'insensitive' } },
            { NomeFantasia: { contains: nome, mode: 'insensitive' } },
        ];
        const clientes = await prisma.cliente.findMany({
            where,
            select: { UUID: true, Nome: true, NomeFantasia: true, Documento: true, Email: true, Telefone: true, End_Cidade: true, End_Estado: true, Perfis: true },
        });
        const temPerfilFornecedor = (perfis) => {
            try {
                const arr = JSON.parse(perfis || '[]');
                return Array.isArray(arr) && arr.some(p => String(typeof p === 'string' ? p : p?.perfil || '').toUpperCase() === 'FORNECEDOR');
            } catch { return false; }
        };
        const candidatos = clientes.filter(c => temPerfilFornecedor(c.Perfis));

        const fornecedores = await prisma.fornecedor.findMany({ select: { id: true, cnpjCpf: true, razaoSocial: true } });
        const porDoc = new Map(), porNome = new Map();
        for (const f of fornecedores) {
            if (f.cnpjCpf) porDoc.set(normalizarDoc(f.cnpjCpf), f);
            porNome.set(semAcento(f.razaoSocial), f);
        }

        const criados = [], ignorados = [], aCriar = [];
        for (const c of candidatos) {
            const doc = c.Documento ? normalizarDoc(c.Documento) : '';
            const info = { clienteId: c.UUID, nome: c.Nome, documento: doc || null };
            const existente = doc ? porDoc.get(doc) : porNome.get(semAcento(c.Nome));
            if (existente) { ignorados.push({ ...info, motivo: 'JA_EXISTE_FORNECEDOR', fornecedorId: existente.id }); continue; }
            if (!c.Nome || !c.Nome.trim()) { ignorados.push({ ...info, motivo: 'SEM_NOME' }); continue; }
            aCriar.push({ c, doc, info });
        }
        for (const { c, doc, info } of aCriar) {
            if (!aplicar) { criados.push({ ...info, simulado: true }); continue; }
            const f = await prisma.fornecedor.create({
                data: require('../services/fornecedorPessoaService').dadosFornecedorDeCliente(c, doc),
            });
            criados.push({ ...info, fornecedorId: f.id });
            if (doc) porDoc.set(doc, f); else porNome.set(semAcento(c.Nome), f);
        }
        res.json({ simulacao: !aplicar, candidatos: candidatos.length, criados, ignorados });
    } catch (err) {
        console.error('[AdminExec] fornecedores-espelhar-de-clientes:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/backfill-codigo-produtos[?dry=1]
// Atribui código sequencial aos produtos com codigo '' (por createdAt) e corrige o ItemPcp
// espelho (codigo '' ou terminado em -MP/-PA/-EMB). ?dry=1 só lista o que faria.
// Retomável: grava produto a produto (cada um em sua transação); rodar de novo continua de onde parou.
// Backfill do regime tributário dos clientes PJ (Receita). Body { dryRun (padrão true), limite (padrão 50) }.
// dryRun só monta a fila (não chama a Receita, não grava). Real: ~1,1s por cliente — mantenha limite pequeno.
router.post('/clientes-backfill-regime', async (req, res) => {
    try {
        const b = req.body || {};
        const dryRun = b.dryRun !== false && b.dryRun !== 'false';
        const limite = Math.min(Math.max(parseInt(b.limite, 10) || 50, 1), 200);
        const r = await require('../services/regimeTributarioService').rodarLote({ limite, dryRun });
        res.json(r);
    } catch (e) {
        console.error('[admin-exec] clientes-backfill-regime:', e);
        res.status(500).json({ error: e.message });
    }
});

router.post('/backfill-codigo-produtos', async (req, res) => {
    try {
        const dry = req.query.dry === '1';
        const produtoService = require('../services/produtoService');
        // codigo vazio OU só espaços
        const vazios = (await prisma.$queryRaw`SELECT id, nome FROM produtos WHERE codigo ~ '^[[:space:]]*$' ORDER BY created_at ASC`);
        const resultado = [];
        const atribuidos = new Set();
        for (const p of vazios) {
            const codigoNovo = await produtoService.proximoCodigo(prisma, atribuidos);
            atribuidos.add(codigoNovo);
            const itens = await prisma.itemPcp.findMany({
                where: { produtoId: p.id, OR: [{ codigo: '' }, { codigo: { endsWith: '-MP' } }, { codigo: { endsWith: '-PA' } }, { codigo: { endsWith: '-EMB' } }] },
                select: { id: true, codigo: true, tipo: true }
            });
            const itensPlano = [];
            for (const it of itens) {
                const usado = async (c) => !!(await prisma.itemPcp.findFirst({ where: { codigo: c, id: { not: it.id } }, select: { id: true } }))
                    || itensPlano.some(x => x.para === c);
                let para = codigoNovo;
                if (await usado(para)) {
                    para = `${codigoNovo}-${it.tipo}`;
                    for (let n = 2; await usado(para); n++) para = `${codigoNovo}-${it.tipo}-${n}`;
                }
                itensPlano.push({ id: it.id, de: it.codigo, para });
            }
            if (!dry) {
                await prisma.$transaction(async (tx) => {
                    await tx.produto.update({ where: { id: p.id }, data: { codigo: codigoNovo } });
                    for (const it of itensPlano) await tx.itemPcp.update({ where: { id: it.id }, data: { codigo: it.para } });
                }, { timeout: 20000, maxWait: 10000 });
            }
            resultado.push({ id: p.id, nome: p.nome, codigoNovo, itemPcpCorrigido: itensPlano });
        }
        res.json({ dry, total: resultado.length, produtos: resultado });
    } catch (err) {
        console.error('[backfill-codigo-produtos]', err);
        res.status(500).json({ error: err.message });
    }
});

// ── Diagnóstico SOMENTE-LEITURA: NCM dos produtos ativos (11/2026) ──
// Lista produtos ativos com NCM vazio (a nota usa o ncmPadrao) e com NCM preenchido mas ≠ 8 dígitos
// (a NF-e de venda/bonificação RECUSA; a devolução cai no padrão). Não grava nada.
router.get('/diag-ncm-produtos', async (req, res) => {
    try {
        const { ncmValido } = require('../utils/ncm');
        const emissao = require('../services/focusNfeEmissaoService');
        const cfg = await emissao.getConfig();
        const produtos = await prisma.produto.findMany({
            where: { ativo: true },
            select: { id: true, codigo: true, nome: true, ncm: true, categoria: true },
            orderBy: { nome: 'asc' },
        });
        const vazios = [], invalidos = [];
        for (const p of produtos) {
            const bruto = String(p.ncm ?? '').trim();
            if (!bruto) vazios.push({ id: p.id, codigo: p.codigo, nome: p.nome, categoria: p.categoria });
            else if (!ncmValido(bruto)) invalidos.push({ id: p.id, codigo: p.codigo, nome: p.nome, categoria: p.categoria, ncm: p.ncm });
        }
        res.json({
            ncmPadrao: cfg.ncmPadrao,
            totalAtivos: produtos.length,
            usamNcmPadrao: vazios.length,
            semNcm: { total: vazios.length, produtos: vazios },
            ncmInvalido: { total: invalidos.length, produtos: invalidos },
        });
    } catch (err) {
        console.error('[diag-ncm-produtos]', err);
        res.status(500).json({ error: err.message });
    }
});

// GET /api/admin-exec/clientes-cadastro-a-corrigir — SIMULAÇÃO SOMENTE LEITURA (11/2026).
// "Se o dono ligar o bloqueio agora, quem para?" Não grava NADA. Entre clientes ATIVOS:
//   totais por tipo; quantos com pedido nos últimos 90 dias; recorrentes (>=3 pedidos em 6 meses);
//   com título em aberto; com pedido AGUARDANDO na fila (Kit Festa/Congelados); ranking top 100 por
//   movimento (pedidos em 6 meses) e contagem por vendedor. O que BLOQUEIA é só CPF_NOME_UNICO.
router.get('/clientes-cadastro-a-corrigir', async (req, res) => {
    try {
        const nomeSvc = require('../services/clienteNomeCadastroService');
        const mapa = await nomeSvc.mapaAfetados();
        const ativos = [...mapa.entries()].filter(([, s]) => s.Ativo === true);
        const ids = ativos.map(([id]) => id);
        const dias = (n) => new Date(Date.now() - n * 24 * 3600 * 1000);
        const base = { clienteId: { in: ids }, bonificacao: false, cancelado: false, statusEnvio: { not: 'EXCLUIDO' } };

        const [ped90, ped180, abertos, kfFila, cgFila, cfg] = ids.length ? await Promise.all([
            prisma.pedido.groupBy({ by: ['clienteId'], where: { ...base, dataVenda: { gte: dias(90) } }, _count: { _all: true } }),
            prisma.pedido.groupBy({ by: ['clienteId'], where: { ...base, dataVenda: { gte: dias(180) } }, _count: { _all: true } }),
            prisma.contaReceber.groupBy({ by: ['clienteId'], where: { clienteId: { in: ids }, status: { in: ['ABERTO', 'PARCIAL'] } }, _count: { _all: true } }),
            prisma.kitFestaPedido.findMany({ where: { status: 'AGUARDANDO' }, select: { cpfCliente: true, kitFestaCliente: { select: { clienteUuid: true } } } }),
            prisma.congeladosPedido.findMany({ where: { status: { in: ['AGUARDANDO', 'PENDENTE_CADASTRO'] } }, select: { documentoCliente: true, congeladosCliente: { select: { clienteUuid: true } } } }),
            nomeSvc.getConfig(),
        ]) : [[], [], [], [], [], await nomeSvc.getConfig()];

        const m90 = new Map(ped90.map(g => [g.clienteId, g._count._all]));
        const m180 = new Map(ped180.map(g => [g.clienteId, g._count._all]));
        const setAberto = new Set(abertos.map(g => g.clienteId));

        const docDe = new Map();
        if (ids.length) {
            const docs = await prisma.cliente.findMany({ where: { UUID: { in: ids } }, select: { UUID: true, Documento: true, NomeFantasia: true, Codigo: true } });
            docs.forEach(c => docDe.set(c.UUID, c));
        }
        const { normalizarDoc } = require('../utils/documento');
        const idPorDoc = new Map();
        for (const [id, c] of docDe) if (c.Documento) idPorDoc.set(normalizarDoc(c.Documento), id);
        const filaPorCliente = new Map(); // clienteId -> qtde de pedidos na fila
        const contaFila = (clienteUuid, doc) => {
            const id = (clienteUuid && mapa.has(clienteUuid)) ? clienteUuid : idPorDoc.get(normalizarDoc(doc || ''));
            if (id) filaPorCliente.set(id, (filaPorCliente.get(id) || 0) + 1);
        };
        kfFila.forEach(k => contaFila(k.kitFestaCliente?.clienteUuid, k.cpfCliente));
        cgFila.forEach(k => contaFila(k.congeladosCliente?.clienteUuid, k.documentoCliente));

        const vendedores = await prisma.vendedor.findMany({ select: { id: true, nome: true } });
        const nomeVend = new Map(vendedores.map(v => [v.id, v.nome]));

        const porTipo = {
            CPF_NOME_UNICO: { total: 0, comPedido90d: 0, recorrentes: 0, comTituloAberto: 0, comPedidoNaFila: 0 },
            CNPJ_SEM_FANTASIA: { total: 0, comPedido90d: 0, recorrentes: 0, comTituloAberto: 0, comPedidoNaFila: 0 },
        };
        const porVendedor = {};
        const linhas = [];
        for (const [id, s] of ativos) {
            const t = porTipo[s.tipo];
            t.total++;
            const p90 = m90.get(id) || 0, p180 = m180.get(id) || 0;
            if (p90 > 0) t.comPedido90d++;
            if (p180 >= 3) t.recorrentes++;
            if (setAberto.has(id)) t.comTituloAberto++;
            if (filaPorCliente.has(id)) t.comPedidoNaFila++;
            const vNome = s.idVendedor ? (nomeVend.get(s.idVendedor) || s.idVendedor) : '(sem vendedor)';
            const v = porVendedor[vNome] || (porVendedor[vNome] = { CPF_NOME_UNICO: 0, CNPJ_SEM_FANTASIA: 0 });
            v[s.tipo]++;
            linhas.push({
                UUID: id, Codigo: docDe.get(id)?.Codigo || null, Nome: s.Nome, NomeFantasia: docDe.get(id)?.NomeFantasia || null,
                tipo: s.tipo, vendedor: vNome, pedidos90d: p90, pedidos6m: p180,
                tituloAberto: setAberto.has(id), pedidosNaFila: filaPorCliente.get(id) || 0,
            });
        }
        const ranking = linhas
            .filter(l => l.pedidos6m > 0 || l.pedidosNaFila > 0 || l.tituloAberto)
            .sort((a, b) => (b.pedidos6m - a.pedidos6m) || (b.pedidos90d - a.pedidos90d) || a.Nome.localeCompare(b.Nome, 'pt-BR'))
            .slice(0, 100);

        res.json({
            somenteLeitura: true,
            bloqueioLigadoAgora: cfg.bloquearCpfNomeUnico,
            observacao: 'Só CPF_NOME_UNICO bloqueia (quando o dono liga a chave). CNPJ_SEM_FANTASIA é só aviso. Pedidos = não bonificação, não cancelados, por data de entrega.',
            totaisAtivos: { CPF_NOME_UNICO: porTipo.CPF_NOME_UNICO.total, CNPJ_SEM_FANTASIA: porTipo.CNPJ_SEM_FANTASIA.total },
            impactoSeLigarAgora: porTipo.CPF_NOME_UNICO,
            avisoSomente: porTipo.CNPJ_SEM_FANTASIA,
            porVendedor,
            rankingTop100PorMovimento: ranking,
        });
    } catch (err) {
        console.error('[clientes-cadastro-a-corrigir]', err);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/agente-criar[?confirmar=1]
// Cria (ou reaproveita) o usuário-agente "Luke (agente)", copia as permissões de um admin humano
// (sem `admin`/`Usuario_Externo`, com `Isento_Ponto`) e gera o token de API (cah_ag_...).
// Sem ?confirmar=1 é DRY-RUN (não grava nada, não devolve segredo). Idempotente.
// O token em claro aparece SÓ na resposta do confirmar — grave direto em arquivo (chmod 600), nunca em chat.
// Corpo: { copiarPermissoesDe (obrigatório), nome?, tokenNome?, validadeDias?, novoToken?, sobrescrever? }
// Ver backend/docs/agente-token.md.
router.post('/agente-criar', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const agenteCriarService = require('../services/agenteCriarService');
        res.json(await agenteCriarService.executar(req.body, { confirmar: req.query.confirmar === '1' }));
    } catch (err) {
        if (err && err.status) {
            return res.status(err.status).json({ error: err.message, ...(err.agenteId ? { agenteId: err.agenteId } : {}) });
        }
        console.error('[admin-exec] agente-criar:', err && err.message); // nunca loga corpo/token
        res.status(500).json({ error: 'Erro ao criar o agente.' });
    }
});

// POST /api/admin-exec/agente-matriz-seed[?confirmar=1][&agenteId=][&sobrescrever=1]
// Liga a MATRIZ de permissões da API (módulo × ação) para um agente: grava as células com a regra padrão do dono
// (ver = SIM; criar = SIM só no trabalho de lançamento; o resto = PEDE) e o marcador de ativação.
// Sem ?confirmar=1 (exatamente "1") é DRY-RUN: mostra a matriz que ficaria, as exceções por FUNÇÃO mantidas e as
// de FAMÍLIA que passam a ser ignoradas — e não grava nada. Célula que o dono já ajustou é mantida (sobrescrever=1 força).
// Sem agenteId: só funciona se existir exatamente um agente.
//
// POST /api/admin-exec/agente-matriz-desligar[?confirmar=1][&agenteId=]
// Rollback sem deploy: apaga só o marcador. O agente volta na hora à política antiga; as células ficam guardadas.
// Ver backend/docs/agente-token.md.
function tratarErroAgenteMatriz(res, err, rotulo) {
    if (err && err.status) return res.status(err.status).json({ error: err.message, ...(err.agentes ? { agentes: err.agentes } : {}), ...(err.extra || {}) });
    console.error(`[admin-exec] ${rotulo}:`, err && err.message);
    return res.status(500).json({ error: 'Erro na matriz do agente.' });
}

router.post('/agente-matriz-seed', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const seed = require('../services/agenteMatrizSeedService');
        res.json(await seed.semear(req.app, {
            agenteId: req.query.agenteId || (req.body && req.body.agenteId) || null,
            confirmar: req.query.confirmar === '1',
            sobrescrever: req.query.sobrescrever === '1',
        }));
    } catch (err) { tratarErroAgenteMatriz(res, err, 'agente-matriz-seed'); }
});

router.post('/agente-matriz-desligar', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const seed = require('../services/agenteMatrizSeedService');
        res.json(await seed.desligar({ agenteId: req.query.agenteId || (req.body && req.body.agenteId) || null, confirmar: req.query.confirmar === '1' }));
    } catch (err) { tratarErroAgenteMatriz(res, err, 'agente-matriz-desligar'); }
});

// POST /api/admin-exec/agente-token-revogar[?confirmar=1]   — "interruptor de emergência" do token do agente
// POST /api/admin-exec/agente-token-rotacionar[?confirmar=1] — revoga os anteriores e gera 1 token novo
// Sem ?confirmar=1 (o valor tem que ser exatamente "1") é DRY-RUN: não grava nada nem devolve segredo.
// O token novo em claro aparece SÓ na resposta do rotacionar com confirmar — grave direto em arquivo (0600), nunca em chat.
// Corpo revogar:    { agente (nome exato ou id), tokens: 'todos' | ['<prefixo de 8 chars>'], motivo? }
// Corpo rotacionar: { agente, revogarAnteriores? (padrão true), tokenNome?, validadeDias?, limitePorMinuto? }
// Ver backend/docs/agente-token.md.
function tratarErroAgenteToken(res, err, rotulo) {
    if (err && err.status) {
        return res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
    }
    console.error(`[admin-exec] ${rotulo}:`, require('../services/agenteCriarService').semSegredo(err && err.message).slice(0, 300)); // nunca loga corpo/token
    return res.status(500).json({ error: `Erro em ${rotulo}. Veja o log do servidor.` });
}

router.post('/agente-token-revogar', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const svc = require('../services/agenteTokenAdminService');
        res.json(await svc.revogar(req.body, { confirmar: req.query.confirmar === '1' }));
    } catch (err) { tratarErroAgenteToken(res, err, 'agente-token-revogar'); }
});

router.post('/agente-token-rotacionar', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const svc = require('../services/agenteTokenAdminService');
        res.json(await svc.rotacionar(req.body, { confirmar: req.query.confirmar === '1' }));
    } catch (err) { tratarErroAgenteToken(res, err, 'agente-token-rotacionar'); }
});

// POST /api/admin-exec/chat-luke-config[?confirmar=1] — liga/desliga o chat do Luke e escolhe o agente, sem login humano.
// Sem ?confirmar=1 (exatamente "1") é DRY-RUN: devolve { atual, novo, webhook } e não grava. Com confirmar, chama
// chatLukeService.salvarConfig (mesma validação/auditoria do PUT /api/chat-luke/config), ator "admin-exec".
// Corpo: { agenteId?, agenteNome? (nome exato de agente ativo), ativo? }. Nunca devolve segredo.
// Ver backend/docs/chat-luke-api.md.
router.post('/chat-luke-config', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const svc = require('../services/chatLukeAdminService');
        res.json(await svc.executar(req.body, { confirmar: req.query.confirmar === '1' }));
    } catch (err) {
        if (err && err.status) return res.status(err.status).json({ error: err.message, ...(err.codigo ? { codigo: err.codigo } : {}), ...(err.extra || {}) });
        console.error('[admin-exec] chat-luke-config:', err && err.message);
        res.status(500).json({ error: 'Erro ao configurar o chat do Luke.' });
    }
});

// Preço proporcional no reajuste de tabela (services/precoReajusteService.js). Nasce desligado.
// GET  /preco-reajuste                  -> { ativo }
// POST /preco-reajuste { ativo: bool }  -> liga/desliga e devolve { ativo }
// GET  /preco-reajuste/simular?meses=6  -> SOMENTE LEITURA (funciona desligado): o que mudaria por cliente/produto
router.get('/preco-reajuste', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const svc = require('../services/precoReajusteService');
        res.json({ ativo: await svc.ativo() });
    } catch (err) {
        console.error('[admin-exec] preco-reajuste:', err);
        res.status(500).json({ error: err.message });
    }
});

router.post('/preco-reajuste', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const ativo = req.body?.ativo;
        if (typeof ativo !== 'boolean') return res.status(400).json({ error: 'Informe { "ativo": true } ou { "ativo": false }.' });
        const svc = require('../services/precoReajusteService');
        res.json({ ativo: await svc.definirAtivo(ativo) });
    } catch (err) {
        console.error('[admin-exec] preco-reajuste (gravar):', err);
        res.status(500).json({ error: err.message });
    }
});

router.get('/preco-reajuste/simular', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const meses = Math.min(Math.max(parseInt(req.query.meses, 10) || 6, 1), 60);
        const svc = require('../services/precoReajusteService');
        res.json(await svc.simular({ meses }));
    } catch (err) {
        console.error('[admin-exec] preco-reajuste/simular:', err);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin-exec/pcp-ajuste-embalagens   body { aplicar?: boolean, reverter?: boolean }
// Ajuste pontual de cadastro (12/2026) para a "receita sugerida" parar de reduzir embalagem: 6 itens
// MP -> EMB e a unidade do subproduto "UN-ME-TRAVESSEIRO PIZZA 60GR" KG -> UN. Lista FIXA.
// Sem aplicar:true só SIMULA. reverter:true faz o caminho inverso com as mesmas travas. Idempotente:
// só mexe em item que está exatamente no estado de partida. Grava por pcpItemService.atualizar (mesma
// regra da tela, já limpa o cache). A resposta traz a prova de que nenhum custo de produto mudou.
const AJUSTE_EMBALAGENS = [
    ...[
        ['1c3826d8-ac4f-4a13-849a-44fe694cb0c6', 'SACO 27X38 HARDT UN'],
        ['0d97616f-7ae9-4064-ad53-cc4ca990f468', 'ETIQUETA ADESIVA BOPP CONGELADO 100X80'],
        ['e7dc10b9-af90-437d-b444-9e81d8ca5c78', 'CAIXA TORTINHAS GENERICA UN'],
        ['79d46080-ce60-4ab5-8f15-35fe43364768', 'Bolsa Kit Festa'],
        ['0328bd3a-d778-4e02-ad53-82726a03bc6d', 'SACO PLASTICO PE 17X25 - MERCADO'],
        ['71b9ccb4-b1fa-476f-8502-e0c6af8b5523', 'ETIQUETA COMESTIVEL 20x20mm']
    ].map(([id, nome]) => ({ id, nome, campo: 'tipo', de: 'MP', para: 'EMB' })),
    { id: 'fd12e2db-401c-4827-8cbe-8879796da313', nome: 'UN-ME-TRAVESSEIRO PIZZA 60GR', campo: 'unidade', de: 'KG', para: 'UN', subSemProduto: true }
];

// Trava da troca de unidade: com estoque, movimento ou ordem, o número gravado mudaria de significado.
async function travasUnidadeItemPcp(item) {
    const where = { itemPcpId: item.id };
    const [movimentos, consumos, ordens, notas, compras] = await Promise.all([
        prisma.movimentacaoPcp.count({ where }),
        prisma.ordemConsumo.count({ where }),
        prisma.ordemProducao.count({ where: { receita: { itemPcpId: item.id } } }),
        prisma.notaEntradaEstoqueMov.count({ where }),
        prisma.compraItem.count({ where })
    ]);
    const motivos = [];
    if (Number(item.estoqueAtual) !== 0) motivos.push(`estoque atual ${Number(item.estoqueAtual)}`);
    if (Number(item.estoqueReservado) !== 0) motivos.push(`estoque reservado ${Number(item.estoqueReservado)}`);
    if (movimentos) motivos.push(`${movimentos} movimentação(ões) no PCP`);
    if (consumos) motivos.push(`${consumos} consumo(s) em ordem`);
    if (ordens) motivos.push(`${ordens} ordem(ns) de produção dele`);
    if (notas) motivos.push(`${notas} entrada(s) por nota`);
    if (compras) motivos.push(`${compras} compra(s)`);
    return motivos;
}

// Retrato para a prova: custo de todo produto com ficha (mesmo serviço dos Indicadores de Gestão) e a
// ficha de margem do 4824. Só leitura; limpa o cache antes para não medir número guardado.
async function retratoCustosEmbalagens() {
    const custo = require('../services/indicadoresCustoService');
    const { fichaMargem } = require('../services/indicadoresMargemFichaService');
    custo.limparCache();
    const ctx = await custo.carregarFichasVigentes();
    const ids = [...new Set([...ctx.itemPcpPorProduto.keys(), ...ctx.referenciaPorProduto.keys()])];
    const mapa = await custo.custoAgora(ids, ctx);
    const produtos = await prisma.produto.findMany({ where: { id: { in: ids } }, select: { id: true, codigo: true, nome: true } });
    const custos = new Map(produtos.map((p) => {
        const c = mapa.get(p.id) || {};
        return [p.id, { codigo: p.codigo, nome: p.nome, custo: c.custo ?? null, fonte: c.fonte || null, temCustoFaltando: !!c.temCustoFaltando }];
    }));

    let ficha4824 = { erro: 'produto 4824 não encontrado' };
    const p = await prisma.produto.findFirst({ where: { codigo: '4824' }, select: { id: true } });
    if (p) {
        const r = await fichaMargem(p.id, { podeVerReceita: true });
        const linhas = (r.ficha?.grupos || []).flatMap((g) => g.linhas);
        // mesma regra da tela (frontend/src/utils/receitaSugerida.js, ehPecaForaDeUn)
        const pecasForaDeUn = [...new Set(linhas
            .filter((l) => l.tipo === 'SUB' && /^\s*UN-/i.test(String(l.nome || '')) && String(l.unidade || '').trim().toUpperCase() !== 'UN')
            .map((l) => l.nome))];
        ficha4824 = {
            nome: r.nome,
            receitaSugeridaBloqueada: pecasForaDeUn.length > 0,
            pecasForaDeUn,
            pecasNoPacote: r.ficha?.pecasNoPacote ?? null,
            custoFichaUn: r.ficha?.custoFichaUn ?? null,
            fecha: r.ficha?.fecha ?? null,
            embalagens: linhas.filter((l) => l.tipo === 'EMB').map((l) => l.nome)
        };
    }
    return { custos, ficha4824 };
}

router.post('/pcp-ajuste-embalagens', async (req, res) => {
    try {
        const { aplicar, reverter } = req.body || {};
        // "true" em texto não vale: um reverter:"true" ignorado aplicaria no sentido contrário ao pedido
        for (const [k, v] of Object.entries({ aplicar, reverter })) {
            if (v !== undefined && typeof v !== 'boolean') return res.status(400).json({ error: `"${k}" deve ser true ou false (sem aspas).` });
        }
        const gravar = aplicar === true;
        const pcpItemService = require('../services/pcpItemService');
        const antes = await retratoCustosEmbalagens();

        const itens = [];
        for (const alvo of AJUSTE_EMBALAGENS) {
            const de = reverter ? alvo.para : alvo.de;
            const para = reverter ? alvo.de : alvo.para;
            const linha = { id: alvo.id, nome: alvo.nome, campo: alvo.campo, antes: null, depois: null, resultado: null };
            itens.push(linha);
            try {
                const item = await prisma.itemPcp.findUnique({
                    where: { id: alvo.id },
                    select: { id: true, nome: true, tipo: true, unidade: true, produtoId: true, estoqueAtual: true, estoqueReservado: true }
                });
                if (!item) { linha.resultado = 'NAO_ENCONTRADO'; continue; }
                linha.nome = item.nome;
                linha.antes = item[alvo.campo];
                linha.depois = item[alvo.campo];
                if (alvo.subSemProduto && (item.tipo !== 'SUB' || item.produtoId)) {
                    linha.resultado = 'NAO_ALTERADO_ESTADO_DIFERENTE';
                    linha.motivo = `esperado subproduto sem produto; está tipo ${item.tipo}${item.produtoId ? ' ligado a produto' : ''}`;
                    continue;
                }
                if (item[alvo.campo] === para) { linha.resultado = 'JA_ESTAVA'; continue; }
                if (item[alvo.campo] !== de) {
                    linha.resultado = 'NAO_ALTERADO_ESTADO_DIFERENTE';
                    linha.motivo = `esperado ${alvo.campo} "${de}"; está "${item[alvo.campo]}"`;
                    continue;
                }
                if (alvo.campo === 'unidade') {
                    const motivos = await travasUnidadeItemPcp(item);
                    if (motivos.length) { linha.resultado = 'NAO_ALTERADO_TRAVADO'; linha.motivo = motivos.join('; '); continue; }
                }
                if (!gravar) { linha.depois = para; linha.resultado = 'SIMULADO_ALTERARIA'; continue; }
                const salvo = await pcpItemService.atualizar(item.id, { [alvo.campo]: para });
                linha.depois = salvo[alvo.campo];
                linha.resultado = salvo[alvo.campo] === para ? 'ALTERADO' : 'NAO_ALTERADO';
            } catch (e) {
                console.error('[pcp-ajuste-embalagens]', alvo.id, e);
                linha.resultado = 'ERRO';
                linha.motivo = e.message;
            }
        }
        if (gravar) console.log('[pcp-ajuste-embalagens]', reverter ? 'REVERTER' : 'APLICAR', itens.map((i) => `${i.nome}: ${i.resultado}`).join(' | '));

        // A prova do DEPOIS não pode esconder o que já foi gravado se falhar
        let depois = null;
        let erroProva = null;
        if (gravar) {
            try { depois = await retratoCustosEmbalagens(); }
            catch (e) { console.error('[pcp-ajuste-embalagens] prova', e); erroProva = e.message; }
        }

        const produtos = [];
        const mudaram = [];
        for (const id of new Set([...antes.custos.keys(), ...(depois ? depois.custos.keys() : [])])) {
            const a = antes.custos.get(id) || null;
            const d = depois ? depois.custos.get(id) || null : null;
            const ref = a || d;
            const resumo = (x) => (x ? { custo: x.custo, fonte: x.fonte, temCustoFaltando: x.temCustoFaltando } : null);
            const linha = { codigo: ref.codigo, nome: ref.nome, antes: resumo(a), depois: resumo(d) };
            produtos.push(linha);
            if (depois && JSON.stringify(linha.antes) !== JSON.stringify(linha.depois)) mudaram.push(linha);
        }

        res.json({
            simulacao: !gravar,
            sentido: reverter ? 'REVERTER' : 'APLICAR',
            itens,
            prova: {
                totalProdutosComFicha: { antes: antes.custos.size, depois: depois ? depois.custos.size : null },
                mudaram: depois ? mudaram : null,
                ficha4824: { antes: antes.ficha4824, depois: depois ? depois.ficha4824 : null },
                ...(erroProva ? { erro: erroProva } : {}),
                produtos
            }
        });
    } catch (err) {
        console.error('[pcp-ajuste-embalagens]', err);
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
