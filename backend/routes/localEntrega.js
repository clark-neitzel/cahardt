// Local de entrega (Entrega 2, 11/2026) — rotas NOVAS, todas atrás do authMiddleware (montadas em index.js).
// Regras e gravação: services/localEntregaService.js. Decisão de endereço: utils/enderecoEntrega.js.
//
//   /api/clientes/:uuid/local-entrega          GET | PUT | DELETE
//        GET ?pendentes=1 → pedidosAfetados (confirmação de remoção) · DELETE devolve a mesma lista
//   /api/clientes/:uuid/local-entrega/ponto    PUT
//   /api/pedidos/:id/local-entrega             GET | PUT | DELETE
//        GET → { localEntrega, podeEditar, motivoBloqueio, faltaEscolher }
//        PUT { modo: 'LOJA'|'CADASTRO'|'AVULSO', endereco?: { texto, cidade, linkLocalizacao } }
//   /api/pedidos/:id/endereco-entrega          GET | PUT   (endereço digitado + link da localização, 12/2026)
//   /api/local-entrega/config                  GET (autenticado) | POST (só admin)
//
// authMiddleware vai POR ROTA (não no mount): requisições que não casam aqui seguem para os routers antigos
// sem pagar autenticação em dobro.
// Usuário externo (contador) fica bloqueado pelo authMiddleware (nega por padrão — esta rota NÃO está em CAMINHOS_EXTERNO).
// As flags (editor/exibir/operacao/mapa) NÃO bloqueiam estas rotas: governam o que as telas/consumidores mostram.
const express = require('express');
const prisma = require('../config/database');
const auth = require('../middlewares/authMiddleware');
const svc = require('../services/localEntregaService');
const { pontoValido } = require('../utils/enderecoEntrega');

const clientes = express.Router();
const pedidos = express.Router();
const config = express.Router();

const permsDe = (req) => {
    const p = req.user && req.user.permissoes;
    try { return (typeof p === 'string' ? JSON.parse(p) : p) || {}; } catch { return {}; }
};

// Mesma régua do cadastro do cliente (PATCH /clientes/:uuid): admin, clientes.edit ou Pode_Editar_GPS
const podeEditarTexto = (perms) => !!(perms.admin || perms.Pode_Editar_GPS || perms.clientes?.edit);
// Ponto da loja: quem edita o cadastro + motorista (Pode_Executar_Entregas) + expedição (marca o ponto pelo mapa)
const podeEditarPonto = (perms) => !!(podeEditarTexto(perms) || perms.Pode_Executar_Entregas || perms.Pode_Acessar_Embarque);

async function autorDe(req) {
    let nome = req.user && req.user.nome;
    if (!nome) {
        try {
            const v = await prisma.vendedor.findUnique({ where: { id: req.user.id }, select: { nome: true } });
            nome = v && v.nome;
        } catch { /* nome é só rótulo de auditoria */ }
    }
    return { id: req.user.id, nome: nome || null };
}

const trata = (res, e, contexto) => {
    if (!e.status) console.error(`[LocalEntrega] ${contexto}:`, e);
    res.status(e.status || 500).json({ error: e.status ? e.message : 'Erro interno.', codigo: e.codigo || undefined });
};

const nega = (res, msg) => res.status(403).json({ error: msg, codigo: 'SEM_PERMISSAO' });

const corpo = (req) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});

// posicaoAutor opcional ("lat,lng" de onde a pessoa estava); inválida é ignorada, não derruba a gravação
// motivo livre (vai só para o log): aparado, 500 caracteres, sem caractere nulo (o Postgres recusa \u0000)
const motivoDe = (b) => (typeof b.motivo === 'string' ? b.motivo.replace(/\u0000/g, '').trim().slice(0, 500) || null : null);

const posicaoDe = (req) => pontoValido(corpo(req).posicaoAutor);

// ── Cliente ──────────────────────────────────────────────────────────────────

clientes.get('/:uuid/local-entrega', auth, async (req, res) => {
    try {
        const c = await prisma.cliente.findUnique({ where: { UUID: req.params.uuid }, select: { UUID: true } });
        if (!c) return res.status(404).json({ error: 'Cliente não encontrado.' });
        const localEntrega = await svc.obterDoCliente(req.params.uuid);
        const out = { localEntrega };
        if ((req.query.pendentes === '1' || req.query.pendentes === 'true') && podeEditarTexto(permsDe(req))) {
            out.pedidosAfetados = await svc.pedidosAfetadosPelaLoja(req.params.uuid);
        }
        if (req.query.historico === '1' || req.query.historico === 'true') {
            const hist = await svc.historicoDoCliente(req.params.uuid, req.query.limite);
            // onde a pessoa estava ao gravar (GPS dela) só aparece para quem edita (admin / Pode_Editar_GPS / clientes.edit)
            out.historico = podeEditarTexto(permsDe(req)) ? hist : hist.map((h) => ({ ...h, posicaoAutor: null }));
        }
        res.json(out);
    } catch (e) { trata(res, e, 'cliente-get'); }
});

clientes.put('/:uuid/local-entrega', auth, async (req, res) => {
    try {
        if (!podeEditarTexto(permsDe(req))) return nega(res, 'Sem permissão para editar o local de entrega do cliente.');
        const b = corpo(req);
        const r = await svc.gravarDoCliente({
            clienteUuid: req.params.uuid,
            // aceita { endereco: {...}, pontoGps? } ou os campos direto no corpo
            endereco: (b.endereco && typeof b.endereco === 'object' && !Array.isArray(b.endereco))
                ? (Object.prototype.hasOwnProperty.call(b, 'pontoGps') ? { ...b.endereco, pontoGps: b.pontoGps } : b.endereco)
                : b,
            origem: 'CADASTRO',
            autor: await autorDe(req),
            posicaoAutor: posicaoDe(req),
            motivo: motivoDe(b),
        });
        res.json(r);
    } catch (e) { trata(res, e, 'cliente-put'); }
});

clientes.delete('/:uuid/local-entrega', auth, async (req, res) => {
    try {
        if (!podeEditarTexto(permsDe(req))) return nega(res, 'Sem permissão para desativar o local de entrega do cliente.');
        const b = corpo(req);
        const r = await svc.desativar({
            clienteUuid: req.params.uuid,
            origem: 'CADASTRO',
            autor: await autorDe(req),
            posicaoAutor: posicaoDe(req),
            motivo: motivoDe(b),
        });
        res.json(r);
    } catch (e) { trata(res, e, 'cliente-delete'); }
});

clientes.put('/:uuid/local-entrega/ponto', auth, async (req, res) => {
    try {
        if (!podeEditarPonto(permsDe(req))) return nega(res, 'Sem permissão para editar o ponto GPS do local de entrega.');
        const b = corpo(req);
        if (!Object.prototype.hasOwnProperty.call(b, 'pontoGps')) {
            return res.status(400).json({ error: 'Informe pontoGps ("lat,lng") ou null para limpar.' });
        }
        const origem = ['CADASTRO', 'MOTORISTA'].includes(String(b.origem || '').toUpperCase()) ? String(b.origem).toUpperCase() : 'CADASTRO';
        const r = await svc.gravarPontoDoCliente({
            clienteUuid: req.params.uuid,
            pontoGps: b.pontoGps,
            origem,
            autor: await autorDe(req),
            posicaoAutor: posicaoDe(req),
            motivo: motivoDe(b),
        });
        res.json(r);
    } catch (e) { trata(res, e, 'cliente-ponto'); }
});

// ── Pedido ───────────────────────────────────────────────────────────────────

// Mesmo guard do deliveryService.setHoraEntrega (permissão de Delivery) + admin + o "dono" do pedido: o vendedor
// (vendedorId) ou quem lançou em nome dele (usuarioLancamentoId — o escritório lança pelo vendedor). Quem monta o pedido
// precisa conseguir informar onde entregar mesmo sem acesso ao Delivery, MAS só até o pedido entrar numa carga/embarque
// (409 PEDIDO_EM_CARGA): depois disso só admin ou quem tem Delivery.
// `comEmbarque` (rotas de ESCOLHA do local): a expedição monta a carga e precisa escolher onde entregar.
// O endereço digitado (/endereco-entrega) segue com a régua de antes.
async function podeMexerNoPedido(req, pedidoId, { comEmbarque = false } = {}) {
    const perms = permsDe(req);
    if (perms.admin || (comEmbarque && perms.Pode_Acessar_Embarque)) return true;
    const deliveryService = require('../services/deliveryService');
    const perm = await deliveryService.permissaoDoUsuario(req.user);
    if (perm.podeVer) return true;
    const p = await prisma.pedido.findUnique({
        where: { id: String(pedidoId || '') },
        select: { vendedorId: true, usuarioLancamentoId: true, embarqueId: true },
    });
    const dono = !!(p && req.user.id && (p.vendedorId === req.user.id || p.usuarioLancamentoId === req.user.id));
    if (!dono) return false;
    if (p.embarqueId) {
        throw Object.assign(new Error('O pedido já está numa carga. Peça ao Delivery ou ao administrador para alterar o local de entrega.'), { status: 409, codigo: 'PEDIDO_EM_CARGA' });
    }
    return true;
}

pedidos.get('/:id/local-entrega', auth, async (req, res) => {
    try {
        const p = await prisma.pedido.findUnique({
            where: { id: req.params.id },
            select: {
                id: true, clienteId: true, statusEntrega: true, statusEnvio: true, cancelado: true, createdAt: true,
                kitFestaPedido: { select: { modo: true, enderecoEntrega: true, linkLocalizacao: true } },
            },
        });
        if (!p) return res.status(404).json({ error: 'Pedido não encontrado.' });
        const localEntrega = await svc.obterDoPedido(p.id);

        // podeEditar/motivoBloqueio: o front só espelha o que o back responde (mesmas regras do PUT)
        let motivoBloqueio = null;
        try {
            if (!(await podeMexerNoPedido(req, p.id, { comEmbarque: true }))) motivoBloqueio = 'Sem permissão para alterar o local de entrega do pedido.';
            else if (String(p.kitFestaPedido?.modo || '').toLowerCase() === 'retirada') motivoBloqueio = 'Este Kit Festa é retirada na loja — não tem local de entrega.';
            else await svc.exigirPedidoEditavel(p.id);
        } catch (e) {
            if (!e.status) throw e;
            motivoBloqueio = e.message;
        }

        const alvo = { ...p };
        await svc.anexarLocalEntrega([alvo]);
        // `kitFesta` (aditivo): pedido de Kit Festa carrega o próprio texto de endereço — a tela mostra "Endereço do Kit"
        // e NÃO marca "Cadastro" quando o pedido vale o texto do Kit.
        const kit = p.kitFestaPedido
            ? { modo: p.kitFestaPedido.modo || null, enderecoEntrega: p.kitFestaPedido.enderecoEntrega || null, linkLocalizacao: p.kitFestaPedido.linkLocalizacao || null }
            : null;
        res.json({ localEntrega, podeEditar: !motivoBloqueio, motivoBloqueio, faltaEscolher: !!alvo.localEntrega?.faltaEscolher, kitFesta: kit });
    } catch (e) { trata(res, e, 'pedido-get'); }
});

pedidos.put('/:id/local-entrega', auth, async (req, res) => {
    try {
        if (!(await podeMexerNoPedido(req, req.params.id, { comEmbarque: true }))) return nega(res, 'Sem permissão para alterar o local de entrega do pedido.');
        const b = corpo(req);
        // Escolher o local pode APAGAR o endereço/link digitados do pedido: isso exige a mesma permissão do
        // PUT /endereco-entrega (Embarque sozinho escolhe o local, mas não apaga o que o escritório digitou).
        const p = await carregarPedidoEndereco(req.params.id);
        const podeApagarEndereco = !!p && !!((p.kitFestaPedido && podeKit(permsDe(req))) || (await podeMexerNoPedido(req, p.id)));
        const r = await svc.gravarDoPedido({
            pedidoId: req.params.id,
            modo: b.modo,
            endereco: b.endereco,
            autor: await autorDe(req),
            podeApagarEndereco,
        });
        res.json(r);
    } catch (e) { trata(res, e, 'pedido-put'); }
});

pedidos.delete('/:id/local-entrega', auth, async (req, res) => {
    try {
        if (!(await podeMexerNoPedido(req, req.params.id, { comEmbarque: true }))) return nega(res, 'Sem permissão para alterar o local de entrega do pedido.');
        res.json(await svc.limparDoPedido({ pedidoId: req.params.id, autor: await autorDe(req) }));
    } catch (e) { trata(res, e, 'pedido-delete'); }
});

// ── Endereço de entrega DIGITADO + link da localização (12/2026) ─────────────
// Pedido comum ou pedido do Kit Festa (convertido). Só aparece para o escritório/Delivery — o motorista e o mapa
// continuam no cadastro. Sem flag: o dado é do próprio pedido, digitado de propósito.
// Regras de gravação/validação: services/localEntregaService.js (gravarEnderecoDoPedido / gravarEnderecoDoKit).

const temChave = (b, k) => Object.prototype.hasOwnProperty.call(b, k) && b[k] !== undefined;
const podeKit = (perms) => !!(perms.admin || perms.kitFesta); // objeto de permissão: mesma régua do requerKitFesta

// Pedido (com o Kit, se houver) para as duas rotas
const carregarPedidoEndereco = (id) => prisma.pedido.findUnique({
    where: { id: String(id || '') },
    select: {
        id: true,
        kitFestaPedido: { select: { id: true, numero: true, modo: true, status: true, enderecoEntrega: true, linkLocalizacao: true } },
    },
});

pedidos.get('/:id/endereco-entrega', auth, async (req, res) => {
    try {
        const p = await carregarPedidoEndereco(req.params.id);
        if (!p) return res.status(404).json({ error: 'Pedido não encontrado.' });
        const kit = p.kitFestaPedido;
        const perms = permsDe(req);

        let origem, texto, link, retirada = false;
        if (kit) {
            origem = 'KIT';
            texto = kit.enderecoEntrega == null ? null : kit.enderecoEntrega;
            link = kit.linkLocalizacao == null ? null : kit.linkLocalizacao;
            retirada = String(kit.modo || '').toLowerCase() !== 'entrega';
        } else {
            origem = 'PEDIDO';
            const linha = await svc.obterDoPedido(p.id);
            texto = (linha && linha.enderecoTexto) || null;
            link = (linha && linha.linkLocalizacao) || null;
        }

        // podeEditar/motivoBloqueio: o front só espelha o que o back responde (mesmas regras do PUT)
        let motivoBloqueio = null;
        try {
            const autorizado = (kit && podeKit(perms)) || (await podeMexerNoPedido(req, p.id));
            if (!autorizado) motivoBloqueio = 'Sem permissão para alterar o endereço de entrega deste pedido.';
        } catch (e) {
            if (!e.status) throw e;
            motivoBloqueio = e.message;
        }
        if (!motivoBloqueio && kit) {
            if (['RECUSADO', 'CANCELADO'].includes(kit.status)) motivoBloqueio = 'Este pedido do Kit Festa já foi encerrado.';
            else if (retirada) motivoBloqueio = 'Este Kit Festa é retirada na loja — não tem endereço de entrega.';
        }
        if (!motivoBloqueio) {
            try { await svc.exigirPedidoEditavel(p.id); } catch (e) {
                if (!e.status) throw e;
                motivoBloqueio = e.message;
            }
        }
        res.json({ origem, texto, link, retirada, podeEditar: !motivoBloqueio, motivoBloqueio });
    } catch (e) { trata(res, e, 'endereco-get'); }
});

pedidos.put('/:id/endereco-entrega', auth, async (req, res) => {
    try {
        const b = corpo(req);
        if (!temChave(b, 'enderecoEntrega') || !temChave(b, 'linkLocalizacao')) {
            return res.status(400).json({ error: 'Envie enderecoEntrega e linkLocalizacao (use null para limpar o link).', codigo: 'CORPO_INVALIDO' });
        }
        const p = await carregarPedidoEndereco(req.params.id);
        if (!p) return res.status(404).json({ error: 'Pedido não encontrado.' });
        const kit = p.kitFestaPedido;
        const autorizado = (kit && podeKit(permsDe(req))) || (await podeMexerNoPedido(req, p.id));
        if (!autorizado) return nega(res, 'Sem permissão para alterar o endereço de entrega deste pedido.');
        const autor = await autorDe(req);
        const r = kit
            ? await svc.gravarEnderecoDoKit({ kitId: kit.id, texto: b.enderecoEntrega, link: b.linkLocalizacao, autor, origem: 'EQUIPE' })
            : await svc.gravarEnderecoDoPedido({ pedidoId: p.id, texto: b.enderecoEntrega, link: b.linkLocalizacao, autor, origem: 'EQUIPE' });
        res.json({ ok: true, gravado: r.gravado, enderecoEntrega: r.texto, linkLocalizacao: r.link });
    } catch (e) { trata(res, e, 'endereco-put'); }
});

// ── Config (flags) ───────────────────────────────────────────────────────────

config.get('/config', auth, async (req, res) => {
    try { res.json(await svc.lerConfig()); }
    catch (e) { trata(res, e, 'config-get'); }
});

config.post('/config', auth, async (req, res) => {
    try {
        if (!permsDe(req).admin) return nega(res, 'Só administrador liga ou desliga o local de entrega.');
        res.json(await svc.gravarConfig(corpo(req), await autorDe(req)));
    } catch (e) { trata(res, e, 'config-post'); }
});

module.exports = { clientes, pedidos, config, autorDe, trata };
