/**
 * Prova da entrega do Delivery no Caixa (Fases 2 e 3) contra o banco LOCAL.
 *
 *   node scripts/teste-delivery-no-caixa.js
 *
 * Sobe só as rotas envolvidas num servidor local (NÃO sobe o index.js: nenhum worker,
 * nenhum backup, nenhum envio). Toda saída de rede para fora da máquina é BLOQUEADA;
 * Asaas, SEFAZ (Focus), agenda Google e o aviso de WhatsApp são simulados. Cria os próprios
 * dados com a marca TESTE-DELCX, apaga tudo no final e devolve as configurações que mexeu.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
require('./exigir-banco-local')('teste da entrega do Delivery no Caixa');
// Este teste cria, altera e APAGA linhas: só o banco local `hardt_local`
if (new URL(process.env.DATABASE_URL).pathname !== '/hardt_local') {
    console.error('⛔ ABORTADO: só roda no banco LOCAL hardt_local.');
    process.exit(1);
}

for (const k of ['ASAAS_API_KEY', 'BOT_WHATSAPP_URL', 'BOT_WHATSAPP_API_KEY', 'FOCUS_NFE_TOKEN_HOMOLOGACAO', 'FOCUS_NFE_TOKEN_PRODUCAO', 'OPENAI_API_KEY']) delete process.env[k];
// Chave FALSA de sandbox: só para o app se considerar configurado (a rede é bloqueada abaixo)
process.env.ASAAS_API_KEY = '$aact_hmlg_chave_falsa_de_teste_local';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-local-de-teste-0123456789abcdef';

// ── Trava de rede: nada sai desta máquina ──
const LOCAIS = new Set(['localhost', '127.0.0.1', '::1']);
const redeBloqueada = [];
for (const nome of ['http', 'https']) {
    const mod = require(nome);
    for (const fn of ['request', 'get']) {
        const original = mod[fn];
        mod[fn] = function (...args) {
            const a = args[0];
            const host = typeof a === 'string' ? new URL(a).hostname : (a?.hostname || a?.host || 'localhost');
            if (!LOCAIS.has(String(host).split(':')[0])) {
                redeBloqueada.push(host);
                throw new Error(`[teste] rede externa bloqueada: ${host}`);
            }
            return original.apply(this, args);
        };
    }
}
const fetchOriginal = global.fetch;
global.fetch = (url, opts) => {
    const host = new URL(typeof url === 'string' ? url : url.url).hostname;
    if (!LOCAIS.has(host)) { redeBloqueada.push(host); return Promise.reject(new Error(`[teste] rede externa bloqueada: ${host}`)); }
    return fetchOriginal(url, opts);
};

const crypto = require('crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const prisma = require('../config/database');

// ── Simuladores ──
const chamadas = { gcal: [], whats: [], asaas: [] };
const gcal = require('../services/googleCalendarService');
gcal.disparar = (fn, id) => { chamadas.gcal.push(id); };
const webhookService = require('../services/webhookService');
webhookService.notificarDelivery = async (pedidoId, etapa, opcoes = {}) => {
    // Guarda como o pedido estava NA HORA do aviso: prova que ele só sai com tudo gravado
    const p = await prisma.pedido.findUnique({ where: { id: pedidoId }, select: { statusEntrega: true, _count: { select: { pagamentosReais: true } } } });
    chamadas.whats.push({ pedidoId, etapa, skip: !!opcoes.skipWhatsapp, status: p?.statusEntrega, pagamentos: p?._count.pagamentosReais });
    return { ok: true };
};
const asaas = require('../services/asaasService');
asaas.cancelarCobrancasDaParcela = async (id) => { chamadas.asaas.push(['parcela', id]); return { canceladas: 0, erros: [] }; };
asaas.cancelarCobrancasDoPedido = async (id) => { chamadas.asaas.push(['pedido', id]); return { canceladas: 0, erros: [] }; };
const focus = require('../services/focusNfeService');
focus.emitir = async () => { throw new Error('SEFAZ fora do ar (simulado)'); };
require('../services/xmlNfeService').obterXmlNotaCA = async () => { throw new Error('XML do faturamento antigo indisponível no teste'); };

const JWT_SECRET = require('../config/jwtSecret');
const auth = require('../middlewares/authMiddleware');
const cfgCaixa = require('../config/caixaConferenciaConfig');
const entregaDireta = require('../services/entregaDiretaService');
const confService = require('../services/caixaConferenciaService');
const { travarParcelas } = require('../services/tituloCobravelService');
const elegibilidade = require('../services/devolucaoElegibilidadeService');
const agenteTokens = require('../services/agenteTokenService');

const MARCA = 'TESTE-DELCX';
const HOJE = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const meioDiaUTC = (d) => new Date(`${d}T12:00:00.000Z`);
const diasAtras = (n) => new Date(Date.parse(`${HOJE}T12:00:00.000Z`) - n * 86400000);
const pausa = (ms) => new Promise(r => setTimeout(r, ms));

let ok = 0;
const falhas = [];
function conferir(nome, condicao, evidencia) {
    if (condicao) { ok++; console.log(`  OK    ${nome}${evidencia !== undefined ? `  -> ${typeof evidencia === 'string' ? evidencia : JSON.stringify(evidencia)}` : ''}`); }
    else { falhas.push(nome); console.log(`  FALHA ${nome}  -> ${JSON.stringify(evidencia)}`); }
}
const secao = (t) => console.log(`\n== ${t} ==`);
const exemplo = (nome, r) => console.log(`  EXEMPLO ${nome} [HTTP ${r.status}] ${JSON.stringify(r.body)}`);

const ids = { vendedores: [], pedidos: [], produtos: [], clientes: [], embarques: [], condicoes: [], formas: [], categorias: [] };
let base; let seqNumero = 960000;

async function chamar(metodo, url, usuario, corpo, { form = false } = {}) {
    const headers = usuario ? { Authorization: `Bearer ${jwt.sign({ id: usuario.id, nome: usuario.nome }, JWT_SECRET)}` } : {};
    let body;
    if (corpo && form) {
        body = new FormData();
        for (const [k, v] of Object.entries(corpo)) body.append(k, typeof v === 'string' ? v : JSON.stringify(v));
    } else if (corpo) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(corpo); }
    const r = await fetch(base + url, { method: metodo, headers, body });
    const texto = await r.text();
    let dados; try { dados = JSON.parse(texto); } catch { dados = texto.slice(0, 200); }
    return { status: r.status, body: dados };
}

const verRecebimento = (u, p, q = '') => chamar('GET', `/api/delivery/pedidos/${p.id}/recebimento${q}`, u);
const entregar = (u, p, pagamentos, extra = {}) => chamar('PATCH', `/api/delivery/pedidos/${p.id}/etapa`, u,
    { novaEtapa: 'ENTREGUE', avisar: false, recebimento: { pagamentos }, ...extra });
const mover = (u, p, novaEtapa, extra = {}) => chamar('PATCH', `/api/delivery/pedidos/${p.id}/etapa`, u, { novaEtapa, avisar: false, ...extra });
const lancar = (u, p, usuarioId, pagamentos = []) => chamar('POST', `/api/delivery/pedidos/${p.id}/lancar-no-caixa`, u, { usuarioId, pagamentos });
const desfazer = (u, p, motivo = `${MARCA} marquei errado`) => chamar('POST', `/api/delivery/pedidos/${p.id}/desfazer-entrega`, u, { motivo });
const resumo = (u, dono = u, data = HOJE) => chamar('GET', `/api/caixa/resumo?data=${data}&vendedorId=${dono.id}`, u);
const baixar = (u, ...pedidos) => chamar('POST', '/api/caixa/quitar-ca', u, { pedidoIds: pedidos.map(p => p.id), dataPagamento: HOJE });
const fechar = (u, dono) => chamar('POST', '/api/caixa/fechar', u, { vendedorId: dono.id, data: HOJE });
const reabrir = async (dono) => prisma.caixaDiario.updateMany({ where: { vendedorId: dono.id }, data: { status: 'ABERTO' } });

const lerPedido = (p) => prisma.pedido.findUnique({
    where: { id: p.id },
    include: { pagamentosReais: true, entregasDiretas: { orderBy: { createdAt: 'asc' } }, contaReceber: { include: { parcelas: { orderBy: { numeroParcela: 'asc' }, include: { pagamentos: true } } } } }
});
const etapaDe = async (p) => (await prisma.deliveryStatus.findUnique({ where: { pedidoId: p.id } }))?.etapa;
const linhas = (ped) => ped.pagamentosReais.map(x => `${x.formaPagamentoNome}:${Number(x.valor)}`).sort();
const intacto = async (p) => {
    const ped = await lerPedido(p);
    return ped.statusEntrega === 'PENDENTE' && !ped.dataEntrega && ped.pagamentosReais.length === 0
        && ped.entregasDiretas.filter(e => !e.desfeitaEm).length === 0;
};
const doCaixa = (r, p) => r.body.entregas?.find(e => e.pedidoId === p.id);

async function criarVendedor(rotulo, permissoes, delivery = null) {
    const v = await prisma.vendedor.create({ data: { id: crypto.randomUUID(), nome: `${MARCA} ${rotulo}`, ativo: true, permissoes } });
    ids.vendedores.push(v.id);
    if (delivery) await prisma.deliveryPermissao.create({ data: { vendedorId: v.id, podeVer: true, etapasPermitidas: delivery } });
    return { ...v, permissoes };
}

async function criarPedido(ctx, extra = {}) {
    const {
        itens = [[ctx.prod, 1, 135]], parcelas, especial = false, bonificacao = false, etapa = 'SAINDO',
        condicao = ctx.cond.dinheiro, etapaAt, ...campos
    } = extra;
    const total = Math.round(itens.reduce((s, [, q, v]) => s + q * v, 0) * 100) / 100;
    const numero = seqNumero++;
    const p = await prisma.pedido.create({
        data: {
            numero, dataVenda: meioDiaUTC(HOJE), clienteId: ctx.cliente.UUID, vendedorId: ctx.escritorio.id,
            especial, bonificacao, statusEnvio: 'RECEBIDO', situacaoCA: 'FATURADO',
            nomeCondicaoPagamento: condicao.nomeCondicao, tipoPagamento: condicao.tipoPagamento, opcaoCondicaoPagamento: condicao.opcaoCondicao,
            observacoes: MARCA, nfeChave: especial || bonificacao ? null : `4226${String(numero).padStart(40, '1')}`,
            ...campos,
            itens: { create: itens.map(([prod, quantidade, valor]) => ({ produtoId: prod.id, quantidade, valor, valorBase: valor })) }
        },
        include: { itens: true }
    });
    ids.pedidos.push(p.id);
    const defs = parcelas || (bonificacao ? [] : [{ valor: total }]);
    if (defs.length) {
        const conta = await prisma.contaReceber.create({
            data: {
                pedidoId: p.id, clienteId: ctx.cliente.UUID, origem: especial ? 'ESPECIAL' : 'FATURADO_CA', valorTotal: total,
                status: defs.every(d => d.pago >= d.valor) ? 'QUITADO' : defs.some(d => d.pago > 0) ? 'PARCIAL' : 'ABERTO'
            }
        });
        for (let i = 0; i < defs.length; i++) {
            const d = defs[i];
            const par = await prisma.parcela.create({
                data: {
                    contaReceberId: conta.id, numeroParcela: i + 1, valor: d.valor, dataVencimento: meioDiaUTC(HOJE),
                    valorPago: d.pago || null, status: d.pago >= d.valor ? 'PAGO' : d.pago > 0 ? 'PARCIAL' : 'PENDENTE'
                }
            });
            if (d.pago > 0) await prisma.pagamentoParcela.create({ data: { parcelaId: par.id, valorRecebido: d.pago, formaPagamento: d.forma || 'Boleto Asaas', dataPagamento: new Date(), origem: d.origem || 'ASAAS', registradoPorId: ctx.escritorio.id } });
        }
    }
    if (etapa) await prisma.deliveryStatus.create({ data: { pedidoId: p.id, etapa, ...(etapaAt ? { etapaAt } : {}) } });
    return p;
}

const parcelaDe = async (p, n = 1) => prisma.parcela.findFirst({ where: { contaReceber: { pedidoId: p.id }, numeroParcela: n } });
const cobrar = async (ctx, p, dados = {}) => prisma.cobrancaAsaas.create({
    data: {
        asaasPaymentId: `${MARCA}-${crypto.randomUUID()}`, tipo: 'PIX', status: 'RECEBIDO', valor: 135, valorRecebido: 135,
        recebidoEm: new Date(), clienteId: ctx.cliente.UUID, pedidoId: p.id, ambiente: asaas.AMBIENTE, ...dados
    }
});

// Linhas de pagamento como a tela manda
const L = (forma, valor, extra = {}) => ({ formaPagamentoNome: forma.nomeCondicao || forma.nome, formaPagamentoEntregaId: forma.nomeCondicao ? null : forma.id, valor, ...extra });

async function preparar() {
    const ctx = {};
    const cond = async (chave, nome, debitaCaixa, extra = {}) => {
        const id = `${MARCA}-${chave}`;
        const c = await prisma.tabelaPreco.create({ data: { id, idCondicao: id, nomeCondicao: `${MARCA} ${nome}`, tipoPagamento: `${MARCA}-${chave}`, opcaoCondicao: `${MARCA}-${chave}`, debitaCaixa, ativo: true, permiteEspecial: true, permiteBonificacao: true, ...extra } });
        ids.condicoes.push(id);
        return c;
    };
    ctx.cond = {
        dinheiro: await cond('din', 'Dinheiro', true),
        pix: await cond('pix', 'Pix', false),
        boleto: await cond('bol', 'Boleto 7 dias', false)
    };
    ctx.cond.soDinheiro = await cond('sodin', 'Dinheiro apenas', true, { formasRecebimentoPermitidas: [`tabela_${MARCA}-din`] });
    const forma = async (nome, extra = {}) => {
        const f = await prisma.formaPagamentoEntrega.create({ data: { nome: `${MARCA} ${nome}`, ...extra } });
        ids.formas.push(f.id);
        return f;
    };
    ctx.forma = {
        escritorio: await forma('Escritorio responsavel', { permiteEscritorioResponsavel: true }),
        vendedor: await forma('Vendedor responsavel', { permiteVendedorResponsavel: true }),
        avulsa: await forma('Dinheiro avulso')
    };
    ctx.atendente = await criarVendedor('Atendente', { Pode_Acessar_Caixa: true }, ['SAINDO', 'ENTREGUE', 'PRODUCAO']);
    ctx.atendente2 = await criarVendedor('Atendente2', { Pode_Acessar_Caixa: true }, ['SAINDO', 'ENTREGUE']);
    ctx.semCaixa = await criarVendedor('SemCaixa', {}, ['SAINDO', 'ENTREGUE']);
    ctx.semEtapa = await criarVendedor('SemEtapa', { Pode_Acessar_Caixa: true }, ['SAINDO']);
    ctx.semDelivery = await criarVendedor('SemDelivery', { Pode_Acessar_Caixa: true });
    ctx.gerente = await criarVendedor('Gerente', { Pode_Editar_Caixa: true, Pode_Fechar_Caixa: true });
    ctx.motorista = await criarVendedor('Motorista', { Pode_Executar_Entregas: true, Pode_Acessar_Caixa: true });
    ctx.escritorio = await criarVendedor('Escritorio', {
        admin: true, Pode_Fazer_Devolucao: true, Pode_Devolver_Pelo_Pedido: true, Pode_Reverter_Devolucao: true
    });
    ctx.auditor = await criarVendedor('Auditor', { Pode_Ajustar_Entregas: true, Pode_Ver_Todas_Entregas: true });
    ctx.cliente = await prisma.cliente.create({ data: {
        UUID: crypto.randomUUID(), Nome: `${MARCA} Cliente`, Telefone_Celular: '47900011224', Documento: '52998224725',
        End_Logradouro: 'Rua de Teste', End_Numero: '1', End_Bairro: 'Centro', End_Cidade: 'Joinville', End_Estado: 'SC', End_CEP: '89200000'
    } });
    ids.clientes.push(ctx.cliente.UUID);
    const categoria = `${MARCA}-categoria`;
    await prisma.deliveryCategoria.create({ data: { nome: categoria, ativo: true } });
    ids.categorias.push(categoria);
    ctx.prod = await prisma.produto.create({ data: { contaAzulId: crypto.randomUUID(), codigo: `${MARCA}-prod`, nome: `${MARCA} Kit`, valorVenda: 135, unidade: 'PT', controlaEstoque: true, estoqueTotal: 500, categoria } });
    ids.produtos.push(ctx.prod.id);
    ctx.embarque = await prisma.embarque.create({ data: { dataSaida: meioDiaUTC(HOJE), responsavelId: ctx.motorista.id } });
    ids.embarques.push(ctx.embarque.id);
    return ctx;
}

async function limpar() {
    const w = { pedidoId: { in: ids.pedidos } };
    const donos = { in: ids.vendedores };
    const passos = [
        () => prisma.movimentacaoEstoque.deleteMany({ where: { produtoId: { in: ids.produtos } } }),
        () => prisma.devolucaoItem.deleteMany({ where: { devolucao: { pedidoOriginalId: { in: ids.pedidos } } } }),
        () => prisma.devolucao.deleteMany({ where: { pedidoOriginalId: { in: ids.pedidos } } }),
        () => prisma.atendimento.deleteMany({ where: { clienteId: { in: ids.clientes } } }),
        () => prisma.auditLog.deleteMany({ where: { usuarioId: donos } }),
        () => prisma.cobrancaAsaas.deleteMany({ where: { clienteId: { in: ids.clientes } } }),
        () => prisma.pedidoConvertidoAviso.deleteMany({ where: w }),
        () => prisma.notaFiscalApp.deleteMany({ where: w }),
        () => prisma.cobrancaRota.deleteMany({ where: { parcela: { contaReceber: { clienteId: { in: ids.clientes } } } } }),
        () => prisma.pagamentoParcela.deleteMany({ where: { parcela: { contaReceber: { clienteId: { in: ids.clientes } } } } }),
        () => prisma.parcela.deleteMany({ where: { contaReceber: { clienteId: { in: ids.clientes } } } }),
        () => prisma.contaReceber.deleteMany({ where: { clienteId: { in: ids.clientes } } }),
        () => prisma.deliveryStatus.deleteMany({ where: w }),
        () => prisma.deliveryWebhookLog.deleteMany({ where: w }),
        () => prisma.caixaEntregaConferida.deleteMany({ where: w }),
        () => prisma.caixaDiario.deleteMany({ where: { vendedorId: donos } }),
        () => prisma.pedidoPagamentoReal.deleteMany({ where: w }),
        () => prisma.pedidoEntregaDireta.deleteMany({ where: w }),
        () => prisma.pedidoItem.deleteMany({ where: w }),
        () => prisma.pedido.deleteMany({ where: { id: { in: ids.pedidos } } }),
        () => prisma.embarque.deleteMany({ where: { responsavelId: donos } }),
        () => prisma.deliveryPermissao.deleteMany({ where: { vendedorId: donos } }),
        () => prisma.formaPagamentoEntrega.deleteMany({ where: { id: { in: ids.formas } } }),
        () => prisma.tabelaPreco.deleteMany({ where: { id: { in: ids.condicoes } } }),
        () => prisma.deliveryCategoria.deleteMany({ where: { nome: { in: ids.categorias } } }),
        () => prisma.produto.deleteMany({ where: { id: { in: ids.produtos } } }),
        () => prisma.cliente.deleteMany({ where: { UUID: { in: ids.clientes } } }),
        () => prisma.agentePolitica.deleteMany({ where: { vendedorId: donos } }),
        () => prisma.agenteToken.deleteMany({ where: { vendedorId: donos } }),
        () => prisma.vendedor.deleteMany({ where: { id: donos } }),
    ];
    const erros = [];
    for (const p of passos) { try { await p(); } catch (e) { erros.push(e.message.split('\n').pop()); } }
    const sobrou = {
        pedidos: await prisma.pedido.count({ where: { id: { in: ids.pedidos } } }),
        vendedores: await prisma.vendedor.count({ where: { id: donos } }),
        produtos: await prisma.produto.count({ where: { id: { in: ids.produtos } } }),
        entregasDiretas: await prisma.pedidoEntregaDireta.count({ where: w })
    };
    console.log(`\nLimpeza: sobraram ${JSON.stringify(sobrou)}${erros.length ? ` · avisos: ${erros.join(' | ')}` : ''}`);
}

// ════════════════════════════════════════════════════════════════════════════════════
async function testarPermissoesEValidacoes(ctx) {
    const A = ctx.atendente;
    secao('Datas: depois das 21h continua no dia; sábado cai no caixa de segunda');
    const noite = entregaDireta.dataEntregaAgora(new Date('2026-11-30T23:40:00-03:00'));
    conferir('23:40 de Brasília → 23:59:59 UTC do mesmo dia', noite.toISOString() === '2026-11-30T23:59:59.000Z', noite.toISOString());
    const tarde = entregaDireta.dataEntregaAgora(new Date('2026-11-30T14:10:00-03:00'));
    conferir('14:10 não muda', tarde.toISOString() === '2026-11-30T17:10:00.000Z', tarde.toISOString());
    conferir('regra desligada: sábado é o próprio dia', await entregaDireta.caixaDaEntrega('2026-11-28T15:00:00Z') === '2026-11-28');
    await cfgCaixa.salvar({ soDiasUteis: true });
    conferir('só dias úteis: sábado entra no caixa de segunda', await entregaDireta.caixaDaEntrega('2026-11-28T15:00:00Z') === '2026-11-30');
    await cfgCaixa.salvar({ soDiasUteis: false });

    secao('Permissões');
    const p = await criarPedido(ctx);
    let r = await verRecebimento(null, p);
    conferir('GET recebimento sem token: 401', r.status === 401, r.status);
    r = await verRecebimento(ctx.semDelivery, p);
    conferir('GET sem permissão de Delivery: 403', r.status === 403 && r.body.codigo === 'SEM_PERMISSAO', r.body);
    r = await verRecebimento(ctx.semEtapa, p);
    conferir('GET sem a etapa Entregue: 403', r.status === 403, r.body);
    r = await entregar(ctx.semEtapa, p, [L(ctx.cond.dinheiro, 135)]);
    conferir('PATCH sem a etapa Entregue: recusado', r.status === 400 && /Sem permissão/.test(r.body.error), r.body);
    r = await entregar(ctx.semDelivery, p, [L(ctx.cond.dinheiro, 135)]);
    conferir('PATCH sem Delivery: recusado', r.status === 400, r.body);
    r = await verRecebimento(ctx.semCaixa, p);
    conferir('GET sem acesso ao Caixa: bloqueio SEM_ACESSO_CAIXA', r.status === 200 && r.body.podeConfirmar === false && r.body.bloqueios[0].codigo === 'SEM_ACESSO_CAIXA', r.body.bloqueios);
    r = await entregar(ctx.semCaixa, p, [L(ctx.cond.dinheiro, 135)]);
    exemplo('sem acesso ao Caixa', r);
    conferir('PATCH sem acesso ao Caixa com valor: 409', r.status === 409 && r.body.codigo === 'SEM_ACESSO_CAIXA', r.body);
    r = await verRecebimento(A, p, '?modo=ACERTO');
    conferir('GET acerto sem editar Caixa: 403', r.status === 403, r.body);
    r = await lancar(A, p, A.id, [L(ctx.cond.dinheiro, 135)]);
    conferir('POST lançar no caixa sem editar Caixa: 403', r.status === 403, r.body);
    conferir('negados não mexeram em nada', await intacto(p) && await etapaDe(p) === 'SAINDO');
    const pago = await criarPedido(ctx, { parcelas: [{ valor: 135, pago: 135 }] });
    r = await entregar(ctx.semCaixa, pago, []);
    conferir('sem acesso ao Caixa, pedido já pago: pode marcar', r.status === 200 && r.body.entrega?.valorLancado === 0, { status: r.status, erro: r.body.error });

    secao('App antigo (PATCH sem recebimento)');
    await pausa(300); // aviso da entrega anterior sai depois da resposta
    chamadas.whats.length = 0;
    r = await mover(A, p, 'ENTREGUE', { avisar: true });
    exemplo('app antigo', r);
    conferir('409 RECEBIMENTO_NECESSARIO', r.status === 409 && r.body.codigo === 'RECEBIMENTO_NECESSARIO' && /Atualize o app/.test(r.body.error), r.body);
    await pausa(150);
    conferir('cartão não andou e nenhum aviso saiu', await etapaDe(p) === 'SAINDO' && await intacto(p) && chamadas.whats.length === 0, chamadas.whats);

    secao('Validações do recebimento (nada grava, nada avisa)');
    r = await verRecebimento(A, p);
    exemplo('recebimento (falta tudo)', { status: r.status, body: { ...r.body, formas: r.body.formas?.slice(0, 2), vendedores: r.body.vendedores?.slice(0, 1) } });
    conferir('GET: falta 135, exige recebimento, caixa aberto, pode confirmar',
        r.body.falta === 135 && r.body.saldoAReceber === 135 && r.body.exigeRecebimento && r.body.podeConfirmar && r.body.caixa.status === 'ABERTO',
        { falta: r.body.falta, caixa: r.body.caixa });
    conferir('GET: forma prevista é a condição do pedido', r.body.formaPrevistaId === `tabela_${MARCA}-din`, r.body.formaPrevistaId);
    conferir('GET: pedido não-boleto não oferece condição de boleto', !r.body.formas.some(f => f.selectId === `tabela_${MARCA}-bol`) && r.body.formas.some(f => f.selectId === ctx.forma.escritorio.id));
    const casos = [
        ['sem linha', [], /Falta registrar/],
        ['soma menor', [L(ctx.cond.dinheiro, 100)], /não fecha/],
        ['soma maior', [L(ctx.cond.dinheiro, 200)], /não fecha/],
        ['valor zero', [L(ctx.cond.dinheiro, 0)], /maior que R\$ 0,00/],
        ['valor texto', [L(ctx.cond.dinheiro, 'abc')], /maior que R\$ 0,00/],
        ['sem forma', [{ valor: 135 }], /Escolha como/],
        ['forma inexistente', [{ formaPagamentoNome: 'x', formaPagamentoEntregaId: 'nao-existe', valor: 135 }], /não encontrada/],
        ['vendedor sem pessoa', [L(ctx.forma.vendedor, 135, { responsavelPapel: 'VENDEDOR' })], /Marque quem/],
        ['papel inválido', [L(ctx.forma.vendedor, 135, { responsavelPapel: 'CHEFE' })], /inválido/],
        ['forma de cobrança sem dizer quem cobra', [L(ctx.forma.escritorio, 135)], /quem vai cobrar/],
    ];
    for (const [nome, pags, msg] of casos) {
        r = await entregar(A, p, pags, { avisar: true });
        conferir(`${nome}: 400`, r.status === 400 && msg.test(r.body.error || ''), r.body.error);
    }
    r = await entregar(A, p, [{ formaPagamentoNome: 'PIX Asaas', valor: 135, cobrancaAsaasId: crypto.randomUUID() }]);
    conferir('PIX Asaas inventado: 409', r.status === 409 && r.body.codigo === 'VALOR_MUDOU', r.body);
    r = await chamar('PATCH', `/api/delivery/pedidos/${p.id}/etapa`, A, { novaEtapa: 'ENTREGUE', recebimento: { pagamentos: 'x' } });
    conferir('recebimento mal formado: 400', r.status === 400, r.body);
    const so = await criarPedido(ctx, { condicao: ctx.cond.soDinheiro });
    r = await entregar(A, so, [L(ctx.cond.pix, 135)]);
    conferir('forma não permitida pela condição: 400', r.status === 400 && /não é permitida/.test(r.body.error), r.body.error);
    r = await verRecebimento(A, so);
    conferir('GET lista só a forma liberada', r.body.formas.length === 1 && r.body.formas[0].selectId === `tabela_${MARCA}-din`, r.body.formas.map(f => f.nome));
    await pausa(150);
    conferir('depois de todas as recusas: intacto e sem aviso', await intacto(p) && await intacto(so) && await etapaDe(p) === 'SAINDO' && chamadas.whats.length === 0);
}

async function testarEntregaECaixa(ctx) {
    const A = ctx.atendente; const D = ctx.cond.dinheiro; const X = ctx.cond.pix;
    await prisma.caixaDiario.deleteMany({ where: { vendedorId: A.id } });

    secao('Dinheiro + Pix comum: entra no caixa de quem marcou');
    const p = await criarPedido(ctx, { valorFrete: 15 });
    let r = await verRecebimento(A, p);
    conferir('taxa mostrada à parte (fora da conta)', r.body.valorFrete === 15 && r.body.falta === 135, { frete: r.body.valorFrete, falta: r.body.falta });
    chamadas.whats.length = 0;
    r = await entregar(A, p, [L(D, 100), L(X, 35)], { avisar: true });
    exemplo('entregar', r);
    conferir('200 com entrega registrada', r.status === 200 && r.body.etapa === 'ENTREGUE' && r.body.entrega.registrada && r.body.entrega.valorLancado === 135, r.body.error);
    await pausa(300);
    let ped = await lerPedido(p);
    conferir('pedido ENTREGUE com data de hoje', ped.statusEntrega === 'ENTREGUE' && ped.dataEntrega.toISOString().slice(0, 10) === HOJE, ped.dataEntrega);
    conferir('pagamentos gravados', JSON.stringify(linhas(ped)) === JSON.stringify([`${D.nomeCondicao}:100`, `${X.nomeCondicao}:35`].sort()), linhas(ped));
    conferir('registro DELIVERY no nome de quem marcou', ped.entregasDiretas.length === 1 && ped.entregasDiretas[0].usuarioId === A.id && ped.entregasDiretas[0].origem === 'DELIVERY');
    conferir('título NÃO foi baixado ao entregar', ped.contaReceber.status === 'ABERTO' && ped.contaReceber.parcelas[0].pagamentos.length === 0);
    conferir('WhatsApp só saiu depois de gravado (1 aviso)', chamadas.whats.length === 1 && chamadas.whats[0].status === 'ENTREGUE' && chamadas.whats[0].pagamentos === 2 && chamadas.whats[0].skip === false, chamadas.whats);

    r = await entregar(A, p, [L(D, 135)], { avisar: true });
    await pausa(150);
    conferir('2º clique: semMudanca, nada duplica', r.status === 200 && r.body.semMudanca === true && (await lerPedido(p)).pagamentosReais.length === 2 && chamadas.whats.length === 1, r.body);

    r = await resumo(A);
    const linha = doCaixa(r, p);
    exemplo('linha do /caixa/resumo', { status: r.status, body: linha });
    conferir('aparece no caixa com selo', linha && linha.origemEntrega === 'DELIVERY' && linha.seloEntrega === 'DELIVERY / BALCÃO' && linha.entregaDireta.usuarioNome === A.nome && linha.embarqueNumero === undefined);
    conferir('valor a prestar soma só o dinheiro (Pix não debita)', r.body.valorAPrestar === 100 && r.body.totalRecebidoOutros === 35, { prestar: r.body.valorAPrestar, outros: r.body.totalRecebidoOutros });
    conferir('pede 1 baixa para fechar', r.body.pendencias.quitacoesNaoFeitas === 1 && linha.pendenteBaixaCaixa === true && r.body.pendencias.podeFechar === false, r.body.pendencias);
    conferir('não cria conferência de devolução', r.body.conferenciaDevolucao.temDevolucoes === false);
    conferir('motorista não vê no caixa dele', !doCaixa(await resumo(ctx.motorista), p));
    const calc = await confService.calcularValorAPrestar(A.id, HOJE);
    conferir('calcularValorAPrestar (conferência/virada) = /resumo', calc.valorAPrestar === 100 && calc.entregasCount === 1 && calc.temMovimento, { v: calc.valorAPrestar, n: calc.entregasCount });
    r = await chamar('GET', `/api/caixa/relatorio?data=${HOJE}&vendedorId=${A.id}`, A);
    const rel = r.body.entregas?.find(e => e.numero === p.numero);
    conferir('relatório impresso traz a entrega com selo', rel && rel.seloEntrega === 'DELIVERY / BALCÃO' && rel.pagamentos.length === 2, rel);
    r = await chamar('GET', `/api/caixa/resumo-dia?data=${HOJE}`, ctx.gerente);
    const pil = r.body.caixas?.find(c => c.vendedorId === A.id);
    conferir('pílula do dia para quem marcou', pil && pil.valorAPrestar === 100 && pil.entregasCount === 1, pil);
    r = await chamar('GET', `/api/caixa/vendedores-do-dia?data=${HOJE}`, ctx.gerente);
    conferir('seletor de vendedores inclui', r.body.some(v => v.id === A.id), r.status);
    r = await fechar(ctx.gerente, A);
    conferir('não fecha com baixa pendente', r.status === 400 && /baixa/.test(r.body.error), r.body.pendencias);

    secao('Baixa no Caixa: dinheiro quita, Pix comum fica aguardando, sem desconto falso');
    r = await baixar(ctx.gerente, p);
    conferir('baixa OK', r.status === 200 && r.body.resultados[0].status === 'OK' && r.body.resultados[0].aguardandoConciliacao === 35, r.body.resultados?.[0]);
    ped = await lerPedido(p);
    const led = ped.contaReceber.parcelas[0].pagamentos;
    conferir('ledger: dinheiro confirmado, Pix não confirmado', led.length === 2 && led.some(l => Number(l.valorRecebido) === 100 && l.confirmado) && led.some(l => Number(l.valorRecebido) === 35 && !l.confirmado && !l.contaFinanceiraCaId), led.map(l => [Number(l.valorRecebido), l.confirmado, l.origem]));
    conferir('observação diz quem recebeu no Delivery', led[0].observacao.startsWith(`Quem recebeu (Delivery/Balcão): ${A.nome}`), led[0].observacao.slice(0, 60));
    r = await baixar(ctx.gerente, p);
    conferir('baixar de novo não duplica', (await lerPedido(p)).contaReceber.parcelas[0].pagamentos.length === 2 && r.body.resultados[0].status === 'JA_QUITADO', r.body.resultados?.[0].erro);
    r = await resumo(A);
    conferir('sem pendência (Pix aguardando não trava)', r.body.pendencias.quitacoesNaoFeitas === 0 && r.body.pendencias.podeFechar === true, r.body.pendencias);
    r = await fechar(ctx.gerente, A);
    conferir('fecha o dia só com Pix aguardando', r.status === 200 && r.body.status === 'FECHADO' && Number(r.body.valorAPrestar) === 100, r.body);

    secao('Caixa fechado');
    const q = await criarPedido(ctx);
    r = await verRecebimento(A, q);
    exemplo('caixa fechado', { status: r.status, body: { podeConfirmar: r.body.podeConfirmar, bloqueios: r.body.bloqueios, caixa: r.body.caixa } });
    conferir('GET avisa CAIXA_FECHADO', r.body.podeConfirmar === false && r.body.bloqueios[0].codigo === 'CAIXA_FECHADO' && /Saindo Entrega/.test(r.body.bloqueios[0].texto));
    r = await entregar(A, q, [L(D, 135)], { avisar: true });
    conferir('PATCH recusado e nada grava', r.status === 409 && r.body.codigo === 'CAIXA_FECHADO' && await intacto(q) && await etapaDe(q) === 'SAINDO', r.body);
    const qp = await criarPedido(ctx, { parcelas: [{ valor: 135, pago: 135 }] });
    r = await entregar(A, qp, []);
    conferir('já pago marca mesmo com caixa fechado', r.status === 200, r.body.error);
    await reabrir(A);

    secao('Boleto: sem baixa; forma fora da tabela cai na condição; responsável fica em aberto');
    const b = await criarPedido(ctx, { condicao: ctx.cond.boleto });
    r = await verRecebimento(A, b);
    conferir('pedido boleto só oferece boleto + formas de entrega', r.body.formas.filter(f => f.grupo === 'Condições de Pagamento').every(f => /boleto/i.test(f.nome)), r.body.formas.map(f => f.nome).slice(0, 4));
    r = await entregar(A, b, [L(ctx.cond.boleto, 135)]);
    const av = await criarPedido(ctx); // condição dinheiro (debita)
    await entregar(A, av, [L(ctx.forma.avulsa, 135)]);
    const av2 = await criarPedido(ctx, { condicao: ctx.cond.pix }); // condição que não debita
    await entregar(A, av2, [L(ctx.forma.avulsa, 135)]);
    const resp = await criarPedido(ctx);
    r = await entregar(A, resp, [L(ctx.forma.escritorio, 135, { responsavelPapel: 'ESCRITORIO' })]);
    const resp2 = await criarPedido(ctx);
    const r2 = await entregar(A, resp2, [L(ctx.forma.escritorio, 135, { responsavelPapel: 'MOTORISTA', vendedorResponsavelId: ctx.motorista.id })]);
    conferir('"eu mesmo" vira quem marcou, nunca o id da tela', r2.status === 200 && (await lerPedido(resp2)).pagamentosReais[0].vendedorResponsavelId === A.id);
    r = await resumo(A);
    conferir('boleto não pede baixa', doCaixa(r, b).pendenteBaixaCaixa === false && doCaixa(r, b).pagamentos[0].debitaCaixa === false);
    conferir('forma sem cadastro: condição dinheiro debita', doCaixa(r, av).pagamentos[0].debitaCaixa === true);
    conferir('forma sem cadastro: condição pix não debita', doCaixa(r, av2).pagamentos[0].debitaCaixa === false);
    conferir('responsável não debita nem pede baixa', doCaixa(r, resp).pagamentos[0].debitaCaixa === false && doCaixa(r, resp).pendenteBaixaCaixa === false && (await lerPedido(resp)).contaReceber.status === 'ABERTO');
    conferir('valor a prestar = 100 + 135 (avulsa em dinheiro)', r.body.valorAPrestar === 235, r.body.valorAPrestar);

    secao('Dinheiro + boleto: baixa não vira desconto de devolução');
    const m = await criarPedido(ctx, { condicao: ctx.cond.soDinheiro });
    await prisma.pedido.update({ where: { id: m.id }, data: { nomeCondicaoPagamento: ctx.cond.dinheiro.nomeCondicao, tipoPagamento: ctx.cond.dinheiro.tipoPagamento, opcaoCondicaoPagamento: ctx.cond.dinheiro.opcaoCondicao } });
    r = await entregar(A, m, [L(D, 100), L(ctx.forma.escritorio, 35, { responsavelPapel: 'ESCRITORIO' })]);
    await prisma.pedidoPagamentoReal.updateMany({ where: { pedidoId: m.id, formaPagamentoNome: ctx.forma.escritorio.nome }, data: { formaPagamentoNome: ctx.cond.boleto.nomeCondicao, escritorioResponsavel: false, responsavelPapel: null } });
    await baixar(ctx.gerente, m);
    ped = await lerPedido(m);
    conferir('boleto de R$ 35 segue em aberto, sem desconto', ped.contaReceber.status === 'PARCIAL' && Number(ped.contaReceber.parcelas[0].valorDescontoTotal) === 0 && !ped.contaReceber.parcelas[0].pagamentos.some(l => l.origem === 'DEVOLUCAO'),
        { status: ped.contaReceber.status, desconto: Number(ped.contaReceber.parcelas[0].valorDescontoTotal) });

    secao('Especial pago em dinheiro e em Pix');
    const e1 = await criarPedido(ctx, { especial: true });
    r = await entregar(A, e1, [L(D, 135)]);
    await baixar(ctx.gerente, e1);
    ped = await lerPedido(e1);
    conferir('especial em dinheiro: baixa quita', r.status === 200 && ped.contaReceber.status === 'QUITADO' && ped.especial === true, ped.contaReceber.status);
    const e2 = await criarPedido(ctx, { especial: true });
    r = await verRecebimento(A, e2);
    conferir('GET avisa que especial no Pix vira nota', /NOTA FISCAL/.test(r.body.pix.avisoEspecial || ''));
    r = await entregar(A, e2, [L(X, 135)]);
    ped = await lerPedido(e2);
    conferir('especial no Pix vira pedido normal (número novo)', r.status === 200 && r.body.entrega.convertido?.numeroNovo && ped.especial === false && ped.numero !== e2.numero, r.body.entrega?.convertido);

    secao('Bonificação');
    const bn = await criarPedido(ctx, { bonificacao: true });
    r = await verRecebimento(ctx.semCaixa, bn);
    conferir('bonificação: nada a receber', r.body.saldoAReceber === 0 && r.body.podeConfirmar === true, r.body.bloqueios);
    r = await entregar(ctx.semCaixa, bn, []);
    conferir('entrega sem valor', r.status === 200 && (await lerPedido(bn)).pagamentosReais.length === 0, r.body.error);
    r = await chamar('PUT', `/api/pedidos/${bn.id}/reverter-bonificacao`, ctx.escritorio, {});
    conferir('reverter bonificação entregue: bloqueado', r.status === 409 && /Desfazer entrega/.test(r.body.error) && (await lerPedido(bn)).statusEnvio === 'RECEBIDO', r.body);
}

async function testarJaPago(ctx) {
    const A = ctx.atendente2; const D = ctx.cond.dinheiro;
    secao('Já pago antes não cobra de novo');
    const p = await criarPedido(ctx, { parcelas: [{ valor: 135, pago: 135 }] });
    let r = await verRecebimento(A, p);
    exemplo('já pago', { status: r.status, body: { saldoAReceber: r.body.saldoAReceber, falta: r.body.falta, jaPago: r.body.jaPago, pagoAntes: r.body.pagoAntes, linhasTravadas: r.body.linhasTravadas, podeConfirmar: r.body.podeConfirmar } });
    conferir('falta 0, já pago 135, confirmado pelo banco', r.body.falta === 0 && r.body.jaPago === 135 && r.body.pagoAntes[0].confirmadoPeloBanco === true);
    r = await entregar(A, p, [L(D, 135)]);
    conferir('cobrar de novo: 400 JA_PAGO', r.status === 400 && r.body.codigo === 'JA_PAGO' && await intacto(p), r.body);
    r = await entregar(A, p, []);
    conferir('só confirmar', r.status === 200 && r.body.entrega.valorLancado === 0);
    r = await resumo(A);
    conferir('caixa: sem linha, sem pendência, QUITADO', doCaixa(r, p).pagamentos.length === 0 && doCaixa(r, p).quitado === 'QUITADO' && doCaixa(r, p).pendenteBaixaCaixa === false && doCaixa(r, p).entregaDireta.valorJaPago === 135);

    secao('Pago em parte: Pix aguardando, Asaas sem baixa, cobrança de rota recebida');
    const q = await criarPedido(ctx, { itens: [[ctx.prod, 1, 200]], parcelas: [{ valor: 50 }, { valor: 60 }, { valor: 90 }] });
    const par = [await parcelaDe(q, 1), await parcelaDe(q, 2), await parcelaDe(q, 3)];
    await prisma.pagamentoParcela.create({ data: { parcelaId: par[0].id, valorRecebido: 20, formaPagamento: 'Pix', dataPagamento: new Date(), origem: 'CAIXA_ROTA', confirmado: false, registradoPorId: ctx.gerente.id, createdAt: diasAtras(2) } });
    await cobrar(ctx, q, { tipo: 'BOLETO', parcelaId: par[1].id, valor: 60, valorRecebido: 60, baixaAppOk: false });
    await prisma.cobrancaRota.create({ data: { parcelaId: par[2].id, embarqueId: ctx.embarque.id, status: 'COBRADA', cobradoPorId: ctx.motorista.id, cobradoEm: new Date(), dataReferencia: HOJE, valorCobrado: 40, formaPagamentoNome: 'Dinheiro' } });
    r = await verRecebimento(A, q);
    conferir('falta = 200 - 20 - 60 - 40 = 80', r.body.falta === 80 && r.body.jaPago === 120, { falta: r.body.falta, antes: r.body.pagoAntes });
    r = await entregar(A, q, [L(D, 200)]);
    conferir('cobrar o total: 400', r.status === 400 && await intacto(q), r.body.error);
    r = await entregar(A, q, [L(D, 80)]);
    conferir('recebe só o que falta', r.status === 200 && r.body.entrega.valorLancado === 80, r.body.error);

    secao('Título já PARCIAL antes: o dinheiro novo continua pedindo baixa');
    const s = await criarPedido(ctx, { parcelas: [{ valor: 135, pago: 35 }] });
    await entregar(A, s, [L(D, 100)]);
    r = await resumo(A);
    conferir('pendente de baixa mesmo com título PARCIAL', doCaixa(r, s).pendenteBaixaCaixa === true, doCaixa(r, s).quitado);
    await baixar(ctx.gerente, s);
    r = await resumo(A);
    conferir('depois da baixa: sem pendência e título QUITADO', doCaixa(r, s).pendenteBaixaCaixa === false && (await lerPedido(s)).contaReceber.status === 'QUITADO');

    secao('PIX do QR do pedido (sem parcela): linha travada');
    const t = await criarPedido(ctx, { condicao: ctx.cond.pix });
    const cob = await cobrar(ctx, t, { valor: 80, valorRecebido: 80 });
    r = await verRecebimento(A, t);
    exemplo('QR pago', { status: r.status, body: { saldoAReceber: r.body.saldoAReceber, falta: r.body.falta, linhasTravadas: r.body.linhasTravadas, pix: r.body.pix } });
    conferir('travada 80, falta 55', r.body.linhasTravadas.length === 1 && r.body.linhasTravadas[0].cobrancaAsaasId === cob.id && r.body.falta === 55 && r.body.saldoAReceber === 135);
    conferir('PIX: quem não pode cobrar não vê o botão', r.body.pix.podeGerar === false);
    r = await verRecebimento(ctx.escritorio, t);
    conferir('PIX: quem pode cobrar vê', r.body.pix.podeGerar === true && r.body.pix.valorSugerido === 55);
    r = await entregar(A, t, [L(D, 135)]);
    conferir('não aceita ignorar o PIX já pago', r.status === 400 && await intacto(t), r.body.error);
    r = await entregar(A, t, [L(D, 55)]);
    let ped = await lerPedido(t);
    conferir('grava PIX Asaas vinculado + dinheiro', r.status === 200 && ped.pagamentosReais.some(x => x.cobrancaAsaasId === cob.id && x.formaPagamentoNome === 'PIX Asaas' && Number(x.valor) === 80) && ped.pagamentosReais.length === 2, linhas(ped));
    r = await resumo(A);
    conferir('PIX Asaas não debita e pede baixa', doCaixa(r, t).pagamentos.find(x => x.formaNome === 'PIX Asaas').debitaCaixa === false && doCaixa(r, t).pendenteBaixaCaixa === true);
    await baixar(ctx.gerente, t);
    ped = await lerPedido(t);
    conferir('baixa quita (PIX na conta Asaas, dinheiro na caixinha)', ped.contaReceber.status === 'QUITADO' && ped.contaReceber.parcelas[0].pagamentos.some(l => l.formaPagamento === 'PIX Asaas' && l.contaFinanceiraCaId === 'qa-teste-asaas-conta' || (l.formaPagamento === 'PIX Asaas' && l.confirmado)), ped.contaReceber.parcelas[0].pagamentos.map(l => [l.formaPagamento, Number(l.valorRecebido), l.confirmado]));
    const u = await criarPedido(ctx, { condicao: ctx.cond.pix });
    await cobrar(ctx, u);
    r = await entregar(A, u, []);
    conferir('PIX cobre tudo: confirma sem linhas da tela', r.status === 200 && r.body.entrega.valorLancado === 135, r.body.error);

    secao('Dinheiro que chega no meio: reconferência dentro da transação');
    const v = await criarPedido(ctx);
    const parV = await parcelaDe(v);
    let emVoo;
    await prisma.$transaction(async (tx) => {
        await travarParcelas(tx, [parV.id]);
        emVoo = entregar(A, v, [L(D, 135)]);
        await pausa(800);
        await tx.parcela.update({ where: { id: parV.id }, data: { valorPago: 135, status: 'PAGO' } });
    }, { timeout: 20000, maxWait: 10000 });
    r = await emVoo;
    conferir('recusada (VALOR_MUDOU), nada gravado', r.status === 409 && r.body.codigo === 'VALOR_MUDOU' && await intacto(v) && await etapaDe(v) === 'SAINDO', r.body);
}

async function testarCorridas(ctx) {
    const A = ctx.atendente2; const D = ctx.cond.dinheiro;
    secao('Chamadas simultâneas');
    for (let i = 0; i < 3; i++) {
        const p = await criarPedido(ctx);
        chamadas.whats.length = 0;
        const rs = await Promise.all([entregar(A, p, [L(D, 135)]), entregar(A, p, [L(D, 135)]), entregar(ctx.atendente, p, [L(D, 135)])]);
        await pausa(200);
        const ped = await lerPedido(p);
        conferir(`3 cliques juntos (${i + 1}): 1 grava`, ped.pagamentosReais.length === 1 && ped.entregasDiretas.length === 1 && rs.filter(x => x.status === 200 && x.body.entrega?.registrada).length === 1 && chamadas.whats.length === 1,
            rs.map(x => `${x.status}:${x.body.codigo || (x.body.semMudanca ? 'semMudanca' : 'ok')}`));
    }
    for (const [atrasoEntrega, atrasoCarga] of [[0, 0], [0, 10], [0, 25], [0, 40], [0, 200], [20, 0]]) {
        const p = await criarPedido(ctx);
        const [a, b] = await Promise.all([
            (async () => { await pausa(atrasoEntrega); return entregar(A, p, [L(D, 135)]); })(),
            (async () => { await pausa(atrasoCarga); return chamar('POST', `/api/embarques/${ctx.embarque.id}/pedidos`, ctx.escritorio, { pedidosIds: [p.id] }); })()
        ]);
        const ped = await lerPedido(p);
        // Ou a carga ganha (nada lançado e a entrega responde erro) ou a entrega ganha (carga recusada)
        const coerente = (ped.embarqueId && a.status !== 200 && b.status === 200 && ped.statusEntrega === 'PENDENTE' && ped.pagamentosReais.length === 0 && ped.entregasDiretas.length === 0)
            || (!ped.embarqueId && a.status === 200 && b.status !== 200 && ped.statusEntrega === 'ENTREGUE' && ped.pagamentosReais.length === 1 && ped.entregasDiretas.length === 1);
        conferir(`entregar × pôr em carga (${atrasoEntrega}/${atrasoCarga} ms): estado coerente`, coerente, { entrega: `${a.status} ${a.body.codigo || ''}`, carga: b.status, embarque: !!ped.embarqueId, status: ped.statusEntrega });
    }
    for (const [atrasoEntrega, atrasoOutro] of [[0, 0], [0, 15], [0, 80], [25, 0]]) {
        const p = await criarPedido(ctx);
        const [a, b] = await Promise.all([
            (async () => { await pausa(atrasoEntrega); return entregar(A, p, [L(D, 135)]); })(),
            (async () => { await pausa(atrasoOutro); return chamar('PUT', `/api/pedidos/${p.id}/cancelar`, ctx.escritorio, { motivo: 'x' }); })()
        ]);
        const ped = await lerPedido(p);
        const coerente = (ped.cancelado && a.status !== 200 && ped.statusEntrega === 'PENDENTE' && ped.pagamentosReais.length === 0)
            || (!ped.cancelado && a.status === 200 && b.status !== 200 && ped.statusEntrega === 'ENTREGUE' && ped.contaReceber.status === 'ABERTO');
        conferir(`entregar × cancelar (${atrasoEntrega}/${atrasoOutro} ms): estado coerente`, coerente, { entrega: `${a.status} ${a.body.codigo || ''}`, cancelar: b.status, cancelado: ped.cancelado, status: ped.statusEntrega });

        const q = await criarPedido(ctx);
        const [c, d] = await Promise.all([
            (async () => { await pausa(atrasoEntrega); return entregar(A, q, [L(D, 135)]); })(),
            (async () => { await pausa(atrasoOutro); return chamar('POST', '/api/devolucoes/conta-azul', ctx.escritorio, { pedidoId: q.id, itens: [{ produtoId: ctx.prod.id, quantidade: 1 }], motivo: MARCA }, { form: true }); })()
        ]);
        const f = await lerPedido(q);
        const ok2 = (d.status === 201 && c.status !== 200 && f.statusEntrega === 'PENDENTE' && f.pagamentosReais.length === 0)
            || (c.status === 200 && d.status !== 201 && f.statusEntrega === 'ENTREGUE' && !f.devolucaoFinalizada && f.contaReceber.status === 'ABERTO');
        conferir(`entregar × devolver (${atrasoEntrega}/${atrasoOutro} ms): estado coerente`, ok2, { entrega: `${c.status} ${c.body.codigo || ''}`, devolver: d.status, status: f.statusEntrega, devolvido: f.devolucaoFinalizada });
    }
    for (const [i, [atrasoEntrega, atrasoFechar]] of [[0, 0], [0, 10], [0, 30], [0, 250], [25, 0]].entries()) {
        await prisma.caixaDiario.deleteMany({ where: { vendedorId: ctx.atendente.id, status: 'FECHADO' } });
        await prisma.pedidoPagamentoReal.deleteMany({ where: { pedido: { entregasDiretas: { some: { usuarioId: ctx.atendente.id } } } } });
        await prisma.pedido.updateMany({ where: { entregasDiretas: { some: { usuarioId: ctx.atendente.id } } }, data: { statusEntrega: 'PENDENTE', dataEntrega: null } });
        await prisma.pedidoEntregaDireta.deleteMany({ where: { usuarioId: ctx.atendente.id } });
        await prisma.caixaDiario.upsert({ where: { vendedorId_dataReferencia: { vendedorId: ctx.atendente.id, dataReferencia: HOJE } }, update: { status: 'ABERTO' }, create: { vendedorId: ctx.atendente.id, dataReferencia: HOJE } });
        const p = await criarPedido(ctx, { condicao: ctx.cond.boleto });
        const [a, b] = await Promise.all([
            (async () => { await pausa(atrasoEntrega); return entregar(ctx.atendente, p, [L(ctx.cond.boleto, 135)]); })(),
            (async () => { await pausa(atrasoFechar); return fechar(ctx.gerente, ctx.atendente); })()
        ]);
        const cx = await prisma.caixaDiario.findFirst({ where: { vendedorId: ctx.atendente.id, dataReferencia: HOJE } });
        const ped = await lerPedido(p);
        // Caixa fechado NUNCA pode ter valor diferente do que está gravado nele
        const calc = await confService.calcularValorAPrestar(ctx.atendente.id, HOJE);
        const bate = cx.status !== 'FECHADO' || Number(cx.totalRecebidoOutros) === calc.totalRecebidoOutros;
        const coerente = bate && ((a.status === 200 && ped.statusEntrega === 'ENTREGUE') || (a.status === 409 && await intacto(p) && cx.status === 'FECHADO'));
        conferir(`entregar × fechar caixa (${i + 1}): estado coerente`, coerente, { entrega: `${a.status} ${a.body.codigo || ''}`, fechar: `${b.status}`, caixa: cx.status });
    }
    await reabrir(ctx.atendente);
}

async function testarBloqueiosDepois(ctx) {
    const A = ctx.atendente2; const D = ctx.cond.dinheiro;
    secao('Depois da entrega: cancelar, excluir, reverter, carga, motorista, quadro');
    const p = await criarPedido(ctx);
    await entregar(A, p, [L(D, 135)]);
    let r = await chamar('PUT', `/api/pedidos/${p.id}/cancelar`, ctx.escritorio, { motivo: 'x' });
    conferir('cancelar bloqueado', r.status === 400 && /entregue/i.test(r.body.error), r.body.error);
    r = await chamar('DELETE', `/api/pedidos/${p.id}`, ctx.escritorio);
    conferir('excluir bloqueado', r.status === 400, r.body.error);
    const esp = await criarPedido(ctx, { especial: true });
    await entregar(A, esp, [L(D, 135)]);
    r = await chamar('PUT', `/api/pedidos/${esp.id}/reverter-especial`, ctx.escritorio, {});
    conferir('reverter especial bloqueado', r.status === 400 && /Desfazer entrega/.test(r.body.error), r.body.error);
    r = await chamar('POST', `/api/embarques/${ctx.embarque.id}/pedidos`, ctx.escritorio, { pedidosIds: [p.id] });
    conferir('não entra em carga', r.status === 400 && /já entregue/.test(r.body.error), r.body.error);
    r = await chamar('POST', `/api/entregas/${p.id}/concluir`, ctx.motorista, { statusEntrega: 'ENTREGUE', pagamentos: [L(D, 135)] });
    conferir('motorista não conclui o que já foi entregue', r.status === 400 && /finalizado/.test(r.body.error), r.body.error);
    const conta = await prisma.contaReceber.findUnique({ where: { pedidoId: p.id } });
    r = await chamar('PATCH', `/api/contas-receber/${conta.id}/cancelar`, ctx.escritorio, {});
    conferir('cancelar o título no Contas a Receber: bloqueado', r.status === 400 && /Delivery/.test(r.body.error) && (await prisma.contaReceber.findUnique({ where: { id: conta.id } })).status === 'ABERTO', r.body);
    const livre = await criarPedido(ctx);
    const contaLivre = await prisma.contaReceber.findUnique({ where: { pedidoId: livre.id } });
    r = await chamar('PATCH', `/api/contas-receber/${contaLivre.id}/cancelar`, ctx.escritorio, {});
    const r3 = await chamar('PATCH', `/api/contas-receber/${contaLivre.id}/reverter-cancelamento`, ctx.escritorio, {});
    conferir('título de pedido não entregue: cancela e reverte como antes', r.status === 200 && r3.status === 200 && (await prisma.contaReceber.findUnique({ where: { id: contaLivre.id } })).status === 'ABERTO', [r.status, r3.status]);
    const semCarga = await criarPedido(ctx);
    r = await chamar('POST', `/api/entregas/${semCarga.id}/concluir`, ctx.motorista, { statusEntrega: 'ENTREGUE', pagamentos: [L(D, 135)] });
    conferir('concluir pedido sem carga: 400 claro (antes quebrava)', r.status === 400 && /não está em uma carga/.test(r.body.error), r.body);
    r = await mover(ctx.escritorio, p, 'SAINDO');
    exemplo('voltar cartão', r);
    conferir('voltar o cartão: 409 USE_DESFAZER', r.status === 409 && r.body.codigo === 'USE_DESFAZER' && await etapaDe(p) === 'ENTREGUE', r.body);
    conferir('continua tudo no lugar', (await lerPedido(p)).statusEntrega === 'ENTREGUE' && (await lerPedido(p)).pagamentosReais.length === 1);

    secao('Em carga: o quadro só anda (motorista recebe)');
    const c = await criarPedido(ctx, { embarqueId: ctx.embarque.id });
    r = await verRecebimento(A, c);
    conferir('GET: não exige recebimento', r.body.exigeRecebimento === false && r.body.bloqueios[0].codigo === 'EM_CARGA', r.body.bloqueios);
    r = await entregar(A, c, [L(D, 135)]);
    conferir('recebimento mandado para pedido em carga: 409, cartão parado', r.status === 409 && r.body.codigo === 'RECEBIMENTO_NAO_SE_APLICA' && await etapaDe(c) === 'SAINDO' && await intacto(c), r.body);
    r = await mover(A, c, 'ENTREGUE');
    conferir('PATCH só move o cartão', r.status === 200 && r.body.entrega === null && await etapaDe(c) === 'ENTREGUE' && await intacto(c), r.body);
    r = await mover(A, c, 'SAINDO');
    conferir('e volta como antes', r.status === 200 && await etapaDe(c) === 'SAINDO', r.body);
    r = await lancar(ctx.gerente, c, ctx.gerente.id, [L(D, 135)]);
    conferir('lançar no caixa pedido em carga: 409', r.status === 409 && r.body.codigo === 'EM_CARGA', r.body);

    secao('Motorista: mesmo comportamento');
    const mot = await criarPedido(ctx, { embarqueId: ctx.embarque.id, etapa: null });
    r = await chamar('POST', `/api/entregas/${mot.id}/concluir`, ctx.motorista, { statusEntrega: 'ENTREGUE', pagamentos: [L(D, 135)], gpsEntrega: '0,0' });
    conferir('concluir carga OK', r.status === 200, r.body);
    r = await resumo(ctx.motorista);
    const lm = doCaixa(r, mot);
    // 135 da entrega + 40 da cobrança de rota recebida por ele na seção "Pago em parte"
    conferir('caixa do motorista: origem CARGA sem selo', lm && lm.origemEntrega === 'CARGA' && lm.seloEntrega === null && lm.entregaDireta === null && lm.embarqueNumero === ctx.embarque.numero && r.body.valorAPrestar === 175, { v: r.body.valorAPrestar });
    conferir('não aparece no caixa do atendente', !doCaixa(await resumo(A), mot));
    await baixar(ctx.gerente, mot);
    conferir('observação do motorista igual', (await lerPedido(mot)).contaReceber.parcelas[0].pagamentos[0].observacao.startsWith(`Motorista: ${ctx.motorista.nome} |`));
    const mot2 = await criarPedido(ctx, { embarqueId: ctx.embarque.id, etapa: null });
    r = await chamar('POST', `/api/entregas/${mot2.id}/concluir`, ctx.motorista, { statusEntrega: 'ENTREGUE', pagamentos: [L(D, 100)] });
    conferir('motorista: mesma mensagem de conta que não fecha', r.status === 400 && r.body.error === 'A conta não fecha: Saldo do Pedido (R$ 135.00) e Pagamentos Apontados (R$ 100.00).', r.body.error);
    r = await chamar('POST', `/api/entregas/${mot2.id}/concluir`, ctx.motorista, { statusEntrega: 'ENTREGUE', pagamentos: [] });
    conferir('motorista: mesma mensagem sem pagamento', r.status === 400 && r.body.error === 'Falta registrar R$ 135.00 em pagamentos para esta entrega.', r.body.error);
    r = await chamar('DELETE', `/api/entregas/${mot.id}/estorno`, ctx.auditor);
    conferir('estorno do motorista com baixa: 409 como antes', r.status === 409, r.body.error);

    secao('Auditoria de Entregas e detalhe do pedido');
    r = await chamar('GET', `/api/entregas/auditoria?data=${HOJE}&motorista=${encodeURIComponent(A.nome)}`, ctx.auditor);
    const au = r.body.find?.(x => x.id === p.id);
    conferir('auditoria: filtro por quem recebeu + selo, sem carga', au && au.embarque === null && au.seloEntrega === 'DELIVERY / BALCÃO' && au.entregaDireta.usuarioNome === A.nome && au.entregasDiretas === undefined, r.status);
    r = await chamar('GET', `/api/entregas/gerencial?entregadorId=${A.id}&limit=100`, ctx.auditor);
    conferir('gerencial: filtro por entregador inclui', r.status === 200 && r.body.data.some(x => x.id === p.id) && !r.body.data.some(x => x.id === mot.id), r.body.meta);
    r = await chamar('GET', `/api/entregas/gerencial?entregadorId=${ctx.motorista.id}&limit=100`, ctx.auditor);
    conferir('gerencial do motorista: só a carga', r.body.data.some(x => x.id === mot.id && x.origemEntrega === 'CARGA') && !r.body.data.some(x => x.id === p.id), r.body.meta);
    r = await chamar('GET', `/api/entregas/${p.id}`, ctx.auditor);
    conferir('detalhe da entrega traz o registro', r.body.origemEntrega === 'DELIVERY' && r.body.entregaDireta.usuarioNome === A.nome, r.body.error);
    r = await chamar('GET', `/api/pedidos/${p.id}`, A);
    exemplo('pedido.entregaCaixa', { status: r.status, body: r.body.entregaCaixa });
    conferir('detalhe do pedido: pode desfazer (quem marcou)', r.body.entregaCaixa.podeDesfazer === true && r.body.entregaCaixa.foraDoCaixa === false);
    r = await chamar('GET', `/api/pedidos/${p.id}`, ctx.atendente);
    conferir('outro usuário sem editar Caixa: não pode', r.body.entregaCaixa.podeDesfazer === false);
    r = await chamar('GET', '/api/delivery/pedidos', A);
    const card = r.body.ENTREGUE?.find(x => x.id === p.id);
    exemplo('cartão do quadro (campo entrega)', { status: r.status, body: card?.entrega });
    conferir('quadro: cartão com o caixa e botão desfazer', card && card.entrega.entregaDireta.usuarioNome === A.nome && card.entrega.podeDesfazer === true && card.entrega.exigeRecebimento === false);
    const saindo = r.body.SAINDO?.find(x => x.id === semCarga.id);
    conferir('quadro: cartão sem carga exige recebimento', saindo && saindo.entrega.exigeRecebimento === true, saindo?.entrega);
    const emCarga = r.body.SAINDO?.find(x => x.id === c.id);
    conferir('quadro: cartão em carga não exige', emCarga && emCarga.entrega.exigeRecebimento === false && emCarga.entrega.emCarga === true);
}

async function testarDesfazer(ctx) {
    const A = ctx.atendente2; const D = ctx.cond.dinheiro; const X = ctx.cond.pix;
    await reabrir(A);
    secao('Desfazer');
    const p = await criarPedido(ctx);
    await entregar(A, p, [L(D, 100), L(X, 35)]);
    const antes = (await resumo(A)).body.valorAPrestar;
    const cx = await prisma.caixaDiario.findFirst({ where: { vendedorId: A.id, dataReferencia: HOJE } });
    await chamar('PATCH', '/api/caixa/entrega-conferir', ctx.gerente, { caixaId: cx.id, pedidoId: p.id, conferido: true });
    let r = await chamar('GET', `/api/delivery/pedidos/${p.id}/entrega-direta`, A);
    exemplo('janela desfazer', r);
    conferir('prévia: o que sai e para onde volta', r.body.podeDesfazer && r.body.pagamentos.length === 2 && r.body.etapaDepois === 'SAINDO');
    r = await chamar('GET', `/api/delivery/pedidos/${p.id}/entrega-direta`, ctx.atendente);
    conferir('GET de outro usuário: 403', r.status === 403, r.body);
    r = await desfazer(ctx.atendente, p);
    conferir('outro usuário: 403', r.status === 403 && r.body.codigo === 'SEM_PERMISSAO', r.body);
    r = await desfazer(A, p, '   ');
    conferir('sem motivo: 400', r.status === 400 && r.body.codigo === 'MOTIVO_OBRIGATORIO', r.body);
    await prisma.caixaDiario.update({ where: { id: cx.id }, data: { status: 'FECHADO' } });
    r = await chamar('GET', `/api/delivery/pedidos/${p.id}/entrega-direta`, A);
    exemplo('desfazer bloqueado', { status: r.status, body: { podeDesfazer: r.body.podeDesfazer, bloqueios: r.body.bloqueios } });
    r = await desfazer(A, p);
    conferir('caixa fechado: 409', r.status === 409 && r.body.codigo === 'CAIXA_FECHADO' && (await lerPedido(p)).pagamentosReais.length === 2, r.body);
    await reabrir(A);
    r = await desfazer(A, p);
    exemplo('desfazer', r);
    conferir('200 volta para Saindo', r.status === 200 && r.body.etapa === 'SAINDO', r.body);
    let ped = await lerPedido(p);
    conferir('pedido PENDENTE, sem pagamentos, registro com motivo', ped.statusEntrega === 'PENDENTE' && !ped.dataEntrega && ped.pagamentosReais.length === 0 && ped.entregasDiretas[0].desfeitaEm && ped.entregasDiretas[0].motivoDesfazer.includes('marquei errado') && ped.entregasDiretas[0].desfeitaPorId === A.id);
    conferir('conferido apagado e valor a prestar voltou', await prisma.caixaEntregaConferida.count({ where: { pedidoId: p.id } }) === 0 && (await resumo(A)).body.valorAPrestar === antes - 100);
    const log = await prisma.auditLog.findFirst({ where: { entidadeId: p.id, acao: 'DESFAZER_ENTREGA_SEM_CARGA' } });
    conferir('histórico guarda o que foi apagado', log && JSON.parse(log.detalhes).pagamentosApagados.length === 2);
    r = await desfazer(A, p);
    conferir('de novo: 404', r.status === 404 && r.body.codigo === 'SEM_ENTREGA', r.body);
    r = await entregar(A, p, [L(D, 135)]);
    conferir('dá para marcar de novo', r.status === 200 && (await lerPedido(p)).entregasDiretas.length === 2, r.body.error);

    secao('Desfazer × baixa');
    await baixar(ctx.gerente, p);
    r = await desfazer(ctx.gerente, p);
    conferir('com baixa viva: 409', r.status === 409 && r.body.codigo === 'BAIXA_VIVA', r.body);
    const par = await parcelaDe(p);
    r = await chamar('DELETE', `/api/contas-receber/${par.id}/baixa`, ctx.escritorio, { motivo: MARCA });
    conferir('estorna a baixa no Contas a Receber', r.status === 200, r.body.error || r.status);
    r = await desfazer(ctx.gerente, p);
    ped = await lerPedido(p);
    conferir('quem edita o Caixa desfaz; baixaCaRealizada limpa', r.status === 200 && ped.baixaCaRealizada === false && ped.statusEntrega === 'PENDENTE', r.body);
    for (let i = 0; i < 4; i++) {
        const q = await criarPedido(ctx);
        await entregar(A, q, [L(D, 135)]);
        const [b, d] = await Promise.all([
            (async () => { await pausa(i % 2 ? 15 : 0); return baixar(ctx.gerente, q); })(),
            (async () => { await pausa(i % 2 ? 0 : 15); return desfazer(A, q); })()
        ]);
        const f = await lerPedido(q);
        const vivos = f.contaReceber.parcelas.flatMap(x => x.pagamentos).filter(l => !l.estornado).length;
        const coerente = (f.statusEntrega === 'PENDENTE' && vivos === 0 && f.pagamentosReais.length === 0 && !f.baixaCaRealizada)
            || (f.statusEntrega === 'ENTREGUE' && vivos === 1 && f.pagamentosReais.length === 1);
        conferir(`baixa × desfazer juntos (${i + 1}): nunca baixa em pedido pendente`, coerente, { status: f.statusEntrega, ledger: vivos, desfazer: d.status, baixa: b.body.resultados?.[0]?.status });
    }
    for (let i = 0; i < 3; i++) {
        const q = await criarPedido(ctx);
        await entregar(A, q, [L(D, 135)]);
        const rs2 = await Promise.all([baixar(ctx.gerente, q), baixar(ctx.gerente, q), baixar(ctx.gerente, q)]);
        const f = await lerPedido(q);
        conferir(`3 baixas juntas (${i + 1}): uma linha no financeiro`, f.contaReceber.parcelas[0].pagamentos.length === 1 && Number(f.contaReceber.parcelas[0].valorPago) === 135,
            rs2.map(x => x.body.resultados?.[0]?.status));
    }
    for (const atraso of [0, 5, 15, 30]) {
        const q = await criarPedido(ctx, { etapa: 'ENTREGUE' });
        const [a, b] = await Promise.all([
            lancar(ctx.gerente, q, A.id, [L(D, 135)]),
            (async () => { await pausa(atraso); return mover(ctx.escritorio, q, 'SAINDO'); })()
        ]);
        const f = await lerPedido(q);
        const etapa = await etapaDe(q);
        const coerente = f.statusEntrega === 'ENTREGUE' ? etapa === 'ENTREGUE' : f.pagamentosReais.length === 0;
        conferir(`lançar × voltar cartão (${atraso} ms): nunca entrega no caixa fora de "Entregue"`, coerente, { lancar: `${a.status} ${a.body.codigo || ''}`, mover: `${b.status} ${b.body.codigo || ''}`, etapa, status: f.statusEntrega });
    }

    const qr = await criarPedido(ctx, { especial: true });
    const cobQr = await cobrar(ctx, qr, { status: 'PENDENTE', valorRecebido: null, recebidoEm: null });
    await asaas.marcarRecebida(cobQr.id, { valorRecebido: 135 });
    let rq = await verRecebimento(A, qr);
    conferir('QR pago em especial: já convertido, linha travada, falta 0', rq.body.pedido.especial === false && rq.body.pedido.numero !== qr.numero && rq.body.falta === 0 && rq.body.linhasTravadas.length === 1 && rq.body.podeConfirmar === true, { numero: rq.body.pedido.numero, falta: rq.body.falta, bloqueios: rq.body.bloqueios });
    rq = await entregar(A, qr, []);
    conferir('confirma a entrega depois do QR', rq.status === 200 && (await lerPedido(qr)).pagamentosReais[0].cobrancaAsaasId === cobQr.id, rq.body.error);
    const conv = await criarPedido(ctx, { especial: true });
    await entregar(A, conv, [L(X, 135)]);
    rq = await chamar('GET', `/api/delivery/pedidos/${conv.id}/entrega-direta`, A);
    conferir('desfazer avisa que o pedido virou nota', rq.body.avisos.some(a => /virou pedido com nota/.test(a)), rq.body.avisos);

    const dois = await criarPedido(ctx);
    await entregar(A, dois, [L(D, 135)]);
    const rs = await Promise.all([desfazer(A, dois), desfazer(A, dois), desfazer(ctx.gerente, dois)]);
    conferir('3 desfazer juntos: um só', rs.filter(x => x.status === 200).length === 1 && (await lerPedido(dois)).entregasDiretas.filter(e => e.desfeitaEm).length === 1, rs.map(x => x.status));

    secao('Auditoria de Entregas: editar e estornar a entrega sem carga');
    const e = await criarPedido(ctx);
    await entregar(A, e, [L(D, 135)]);
    r = await chamar('PATCH', `/api/entregas/${e.id}/editar`, ctx.auditor, { statusEntrega: 'DEVOLVIDO' });
    conferir('mudar status: 409', r.status === 409 && (await lerPedido(e)).statusEntrega === 'ENTREGUE', r.body.error);
    r = await chamar('PATCH', `/api/entregas/${e.id}/editar`, ctx.auditor, { itensDevolvidos: [{ produtoId: ctx.prod.id, quantidade: 1, valorBaseItem: 135 }] });
    conferir('itens devolvidos: 409', r.status === 409, r.body.error);
    r = await chamar('PATCH', `/api/entregas/${e.id}/editar`, ctx.auditor, { statusEntrega: 'ENTREGUE', pagamentos: [L(X, 135)], itensDevolvidos: [] });
    conferir('corrigir a forma: OK', r.status === 200 && linhas(await lerPedido(e))[0] === `${X.nomeCondicao}:135`, r.body.error);
    await prisma.caixaDiario.updateMany({ where: { vendedorId: A.id }, data: { status: 'FECHADO' } });
    r = await chamar('PATCH', `/api/entregas/${e.id}/editar`, ctx.auditor, { pagamentos: [L(D, 135)] });
    conferir('editar com caixa fechado: 409', r.status === 409 && /fechado/.test(r.body.error), r.body.error);
    r = await chamar('DELETE', `/api/entregas/${e.id}/estorno`, ctx.auditor, { motivo: 'x' });
    conferir('estornar com caixa fechado: 409', r.status === 409 && r.body.codigo === 'CAIXA_FECHADO', r.body);
    await reabrir(A);
    r = await chamar('DELETE', `/api/entregas/${e.id}/estorno`, ctx.atendente);
    conferir('estorno sem a permissão de ajuste: 403', r.status === 403, r.status);
    r = await chamar('DELETE', `/api/entregas/${e.id}/estorno`, ctx.auditor);
    conferir('estorno sem motivo: 400', r.status === 400 && r.body.codigo === 'MOTIVO_OBRIGATORIO', r.body);
    r = await chamar('DELETE', `/api/entregas/${e.id}/estorno`, ctx.auditor, { motivo: `${MARCA} pela auditoria` });
    conferir('estorno com motivo: 204, cartão volta para Saindo', r.status === 204 && await intacto(e) && await etapaDe(e) === 'SAINDO', r.body);

    secao('Auditoria: quem só tem Pode_Ajustar_Entregas lê a janela do estorno');
    const ajustador = await criarVendedor('Ajustador', { Pode_Ajustar_Entregas: true });
    const soVer = await criarVendedor('SoVer', { Pode_Ver_Todas_Entregas: true });
    const janela = (u, q) => chamar('GET', `/api/delivery/pedidos/${q.id}/entrega-direta`, u);
    const estornar = (u, q) => chamar('DELETE', `/api/entregas/${q.id}/estorno`, u, { motivo: `${MARCA} auditoria` });
    const codigos = (x) => (x.body.bloqueios || []).map(b => b.codigo).join();
    // O DELETE recusa pelo 1º bloqueio da lista, com o mesmo texto
    const mesmoDoDelete = (g, d) => d.status === 409 && d.body.codigo === g.body.bloqueios[0].codigo && d.body.error === g.body.bloqueios[0].texto;

    const t = await criarPedido(ctx, { itens: [[ctx.prod, 2, 50]] });
    await entregar(A, t, [L(D, 100)]);
    await baixar(ctx.gerente, t);
    const dev = await chamar('POST', '/api/devolucoes/conta-azul', ctx.escritorio, { pedidoId: t.id, itens: [{ produtoId: ctx.prod.id, quantidade: 1 }], motivo: MARCA }, { form: true });
    await prisma.caixaDiario.updateMany({ where: { vendedorId: A.id }, data: { status: 'FECHADO' } });
    r = await janela(ajustador, t);
    exemplo('janela do ajustador bloqueada', { status: r.status, body: { podeDesfazer: r.body.podeDesfazer, bloqueios: r.body.bloqueios } });
    conferir('ajustador lê os TRÊS bloqueios', dev.status === 201 && r.status === 200 && r.body.podeDesfazer === false && codigos(r) === 'CAIXA_FECHADO,BAIXA_VIVA,DEVOLUCAO_ATIVA', { devolucao: dev.status, status: r.status, codigos: codigos(r) });
    const rg = await janela(ctx.gerente, t);
    conferir('mesmos bloqueios de quem edita o Caixa', JSON.stringify(rg.body.bloqueios) === JSON.stringify(r.body.bloqueios), codigos(rg));
    let d = await estornar(ajustador, t);
    conferir('DELETE do ajustador: mesmo 1º bloqueio (caixa fechado)', mesmoDoDelete(r, d), d.body);
    await reabrir(A);
    r = await janela(ajustador, t);
    d = await estornar(ajustador, t);
    conferir('caixa reaberto: janela e DELETE seguem iguais (baixa)', codigos(r) === 'BAIXA_VIVA,DEVOLUCAO_ATIVA' && mesmoDoDelete(r, d), { codigos: codigos(r), delete: d.body.codigo });

    const livreAj = await criarPedido(ctx);
    await entregar(A, livreAj, [L(D, 135)]);
    r = await janela(ajustador, livreAj);
    conferir('ajustador sem bloqueio: 200 podeDesfazer', r.status === 200 && r.body.podeDesfazer === true && r.body.bloqueios.length === 0, { status: r.status, bloqueios: r.body.bloqueios });
    r = await desfazer(ajustador, livreAj);
    conferir('ajustador no POST desfazer-entrega: continua 403', r.status === 403 && r.body.codigo === 'SEM_PERMISSAO' && (await lerPedido(livreAj)).statusEntrega === 'ENTREGUE' && (await lerPedido(livreAj)).pagamentosReais.length === 1, r.body);
    r = await janela(soVer, livreAj);
    conferir('só "ver todas as entregas": GET 403', r.status === 403 && r.body.codigo === 'SEM_PERMISSAO', r.body);

    // Usuário-agente: mesmo com a permissão (e a matriz ativa), a política barra /api/delivery
    const robo = await criarVendedor('AgenteAjustador', { Pode_Ajustar_Entregas: true });
    await prisma.vendedor.update({ where: { id: robo.id }, data: { acessoExterno: true, agente: true } });
    const tk = agenteTokens.gerarToken();
    await prisma.agenteToken.create({ data: { vendedorId: robo.id, nome: MARCA, prefixo: tk.prefixo, hash: tk.hash, criadoPorId: ctx.escritorio.id } });
    const doRobo = async (metodo, url, corpo) => {
        const resp = await fetch(base + url, { method: metodo, headers: { Authorization: `Bearer ${tk.token}`, 'Content-Type': 'application/json' }, body: corpo ? JSON.stringify(corpo) : undefined });
        return { status: resp.status, body: await resp.json() };
    };
    for (const matriz of [false, true]) {
        if (matriz) {
            await prisma.agentePolitica.create({ data: { vendedorId: robo.id, escopo: 'MATRIZ', chave: 'ativa', nivel: 'LIBERADO', atualizadoPorId: ctx.escritorio.id, atualizadoPorNome: MARCA } });
            require('../services/agentePoliticaService').invalidar(robo.id);
        }
        const g = await doRobo('GET', `/api/delivery/pedidos/${livreAj.id}/entrega-direta`);
        const po = await doRobo('POST', `/api/delivery/pedidos/${livreAj.id}/desfazer-entrega`, { motivo: MARCA });
        conferir(`agente${matriz ? ' com matriz' : ''}: GET e POST 403 AGENTE_BLOQUEADO`, [g, po].every(x => x.status === 403 && x.body.nivel === 'BLOQUEADO' && /^AGENTE_/.test(x.body.codigo)), [g.body.codigo, g.body.chave, po.body.codigo]);
    }
    r = await estornar(ajustador, livreAj);
    conferir('ajustador estorna pela Auditoria: 204', r.status === 204 && await intacto(livreAj), r.body);
}

async function testarDevolucaoSobreLancado(ctx) {
    const A = ctx.atendente2; const D = ctx.cond.dinheiro;
    await reabrir(A);
    secao('Botão Devolver sobre pedido já no caixa');
    const p = await criarPedido(ctx, { itens: [[ctx.prod, 2, 50]] });
    await entregar(A, p, [L(D, 100)]);
    const devolver = (q) => chamar('POST', '/api/devolucoes/conta-azul', ctx.escritorio, { pedidoId: p.id, itens: [{ produtoId: ctx.prod.id, quantidade: q }], motivo: `${MARCA} devolveu` }, { form: true });
    let r = await devolver(1);
    conferir('dinheiro sem baixa: devolução travada', r.status === 400 && /baixa no Caixa/i.test(r.body.error), r.body.error);
    await baixar(ctx.gerente, p);
    const antes = (await resumo(A)).body;
    r = await devolver(1);
    conferir('depois da baixa: parcial aceita, crédito 50', r.status === 201 && r.body.creditoAoCliente === 50, { status: r.status, erro: r.body.error, credito: r.body.creditoAoCliente });
    const depois = (await resumo(A)).body;
    const l = depois.entregas.find(x => x.pedidoId === p.id);
    conferir('valor a prestar não muda, sem conferência nem falta', depois.valorAPrestar === antes.valorAPrestar && depois.faltasDevolucao === 0 && depois.conferenciaDevolucao.temDevolucoes === false, { antes: antes.valorAPrestar, depois: depois.valorAPrestar });
    conferir('selo de devolução na linha', l.temDevolucao === true && l.valorDevolvidoRegistrado === 50 && l.notaDevolucao && l.statusEntrega === 'ENTREGUE' && l.pendenteBaixaCaixa === false);
    r = await desfazer(ctx.gerente, p);
    conferir('desfazer bloqueado (baixa/devolução)', r.status === 409 && ['BAIXA_VIVA', 'DEVOLUCAO_ATIVA'].includes(r.body.codigo), r.body);
    const q = await criarPedido(ctx, { condicao: ctx.cond.boleto, itens: [[ctx.prod, 2, 50]] });
    await entregar(A, q, [L(ctx.cond.boleto, 100)]);
    await chamar('POST', '/api/devolucoes/conta-azul', ctx.escritorio, { pedidoId: q.id, itens: [{ produtoId: ctx.prod.id, quantidade: 1 }], motivo: MARCA }, { form: true });
    r = await desfazer(ctx.gerente, q);
    conferir('devolução depois da entrega (sem baixa) trava o desfazer', r.status === 409 && r.body.codigo === 'DEVOLUCAO_ATIVA', r.body);
}

async function testarAcerto(ctx) {
    const G = ctx.gerente; const D = ctx.cond.dinheiro; const R = ctx.atendente;
    await reabrir(R);
    secao('Lançar no caixa (entregas antigas)');
    const antiga = diasAtras(16);
    const p = await criarPedido(ctx, { etapa: 'ENTREGUE', etapaAt: antiga, itens: [[ctx.prod, 4, 60]] });
    let r = await chamar('GET', '/api/delivery/pedidos', ctx.escritorio);
    let card = r.body.ENTREGUE.find(x => x.id === p.id);
    conferir('quadro: "fora do caixa" com botão para quem edita', card?.entrega.foraDoCaixa === true && card.entrega.podeLancarNoCaixa === true, card?.entrega);
    await prisma.deliveryPermissao.upsert({ where: { vendedorId: G.id }, update: {}, create: { vendedorId: G.id, podeVer: true, etapasPermitidas: [] } });
    r = await chamar('GET', '/api/delivery/pedidos', R);
    conferir('quem não edita o Caixa vê o aviso sem o botão', r.body.ENTREGUE.find(x => x.id === p.id)?.entrega.podeLancarNoCaixa === false);
    r = await chamar('GET', `/api/pedidos/${p.id}`, G);
    conferir('detalhe do pedido oferece o botão', r.body.entregaCaixa.podeLancarNoCaixa === true, r.body.entregaCaixa);
    const dev = await chamar('POST', '/api/devolucoes/conta-azul', ctx.escritorio, { pedidoId: p.id, itens: [{ produtoId: ctx.prod.id, quantidade: 1 }], motivo: MARCA }, { form: true });
    conferir('devolução parcial antes do acerto', dev.status === 201, dev.body.error);
    r = await verRecebimento(G, p, '?modo=ACERTO');
    exemplo('acerto sem escolher quem', { status: r.status, body: { modo: r.body.modo, podeConfirmar: r.body.podeConfirmar, bloqueios: r.body.bloqueios, falta: r.body.falta, valorPedido: r.body.valorPedido, valorDevolvido: r.body.valorDevolvido, pedido: r.body.pedido, recebedores: r.body.recebedores?.filter(x => x.nome.startsWith(MARCA)).slice(0, 2) } });
    conferir('falta 180 = 240 − 60 devolvido; sem recebedor não confirma', r.body.falta === 180 && r.body.valorDevolvido === 60 && r.body.podeConfirmar === false && r.body.recebedores.length > 0);
    r = await verRecebimento(G, p, `?modo=ACERTO&usuarioId=${ctx.semCaixa.id}`);
    conferir('recebedor sem Caixa: bloqueio', r.body.bloqueios[0]?.codigo === 'SEM_ACESSO_CAIXA', r.body.bloqueios);
    r = await lancar(G, p, ctx.semCaixa.id, [L(D, 180)]);
    conferir('lançar para quem não tem Caixa: 409', r.status === 409 && r.body.codigo === 'SEM_ACESSO_CAIXA', r.body);
    r = await lancar(G, p, 'nao-existe', [L(D, 180)]);
    conferir('recebedor inexistente: 400', r.status === 400 && r.body.codigo === 'RECEBEDOR_INVALIDO', r.body);
    r = await lancar(G, p, '', [L(D, 180)]);
    conferir('sem recebedor: 400', r.status === 400, r.body);
    await prisma.caixaDiario.upsert({ where: { vendedorId_dataReferencia: { vendedorId: R.id, dataReferencia: HOJE } }, update: { status: 'FECHADO' }, create: { vendedorId: R.id, dataReferencia: HOJE, status: 'FECHADO' } });
    r = await lancar(G, p, R.id, [L(D, 180)]);
    exemplo('acerto caixa fechado', r);
    conferir('caixa do escolhido fechado: 409', r.status === 409 && r.body.codigo === 'CAIXA_FECHADO' && await intacto(p), r.body);
    await reabrir(R);
    chamadas.whats.length = 0;
    r = await lancar(G, p, R.id, [L(D, 240)]);
    conferir('cobrar sem descontar a devolução: 400', r.status === 400 && await intacto(p), r.body.error);
    const rs = await Promise.all([lancar(G, p, R.id, [L(D, 180)]), lancar(G, p, R.id, [L(D, 180)])]);
    exemplo('lançar no caixa', rs.find(x => x.status === 200) || rs[0]);
    await pausa(200);
    let ped = await lerPedido(p);
    conferir('clique duplo: um só lançamento', rs.filter(x => x.status === 200).length === 1 && ped.pagamentosReais.length === 1 && ped.entregasDiretas.length === 1, rs.map(x => `${x.status} ${x.body.codigo || ''}`));
    const reg = ped.entregasDiretas[0];
    conferir('entra hoje no caixa do escolhido; guarda a data antiga e quem lançou', ped.dataEntrega.toISOString().slice(0, 10) === HOJE && reg.origem === 'ACERTO' && reg.usuarioId === R.id && reg.lancadoPorId === G.id && Math.abs(reg.entregueEm - antiga) < 1000 && await etapaDe(p) === 'ENTREGUE');
    conferir('acerto não manda WhatsApp', chamadas.whats.length === 0);
    r = await resumo(R);
    const l = doCaixa(r, p);
    conferir('caixa: selo ACERTO + lançado por', l?.origemEntrega === 'ACERTO' && l.entregaDireta.lancadoPorNome === G.nome && l.temDevolucao === true && l.pendenteBaixaCaixa === true, l?.entregaDireta);
    r = await desfazer(R, p);
    conferir('quem só recebeu (não marcou) não desfaz', r.status === 403, r.body);
    r = await desfazer(G, p);
    conferir('desfazer acerto: cartão continua em Entregue (devolução anterior não trava)', r.status === 200 && r.body.etapa === 'ENTREGUE' && await etapaDe(p) === 'ENTREGUE' && await intacto(p), r.body);
    r = await lancar(G, p, G.id, [L(D, 180)]);
    conferir('lança de novo para outra pessoa', r.status === 200, r.body.error);

    const pago = await criarPedido(ctx, { etapa: 'ENTREGUE', etapaAt: antiga, parcelas: [{ valor: 135, pago: 135 }] });
    await prisma.caixaDiario.updateMany({ where: { vendedorId: R.id }, data: { status: 'FECHADO' } });
    r = await lancar(G, pago, R.id, []);
    conferir('já pago: só marca entregue, mesmo com caixa fechado', r.status === 200 && r.body.valorLancado === 0, r.body);
    await reabrir(R);
    const naoEnt = await criarPedido(ctx);
    r = await lancar(G, naoEnt, R.id, [L(D, 135)]);
    conferir('fora da etapa Entregue: 409', r.status === 409 && r.body.codigo === 'FORA_DA_ETAPA', r.body);

    secao('Fase 1: um critério só para "entregue" (quadro Delivery)');
    const noQuadro = await criarPedido(ctx, { etapa: 'ENTREGUE', nfeChave: null });
    const naoSaiu = await criarPedido(ctx, { etapa: 'SAINDO', nfeChave: null });
    const normal = await criarPedido(ctx, { etapa: 'SAINDO', nfeChave: null });
    for (const q of [noQuadro, naoSaiu]) {
        const d = await chamar('POST', '/api/devolucoes/conta-azul', ctx.escritorio, { pedidoId: q.id, itens: [{ produtoId: ctx.prod.id, quantidade: 1 }], motivo: MARCA }, { form: true });
        conferir('devolução total registrada', d.status === 201 && d.body.escopo === 'TOTAL', d.body.error);
    }
    r = await lancar(G, noQuadro, R.id, []);
    conferir('devolvido por inteiro não é lançado', r.status === 409 && r.body.codigo === 'DEVOLVIDO', r.body);
    r = await chamar('POST', `/api/notas-fiscais/emitir/${noQuadro.id}`, ctx.escritorio);
    conferir('entregue no quadro: emitir venda NÃO é barrado por "devolvido por inteiro"', !/devolvido por inteiro/i.test(r.body.error || ''), r.body.error || r.status);
    r = await chamar('POST', `/api/notas-fiscais/emitir/${naoSaiu.id}`, ctx.escritorio);
    conferir('não saiu: emitir venda barrado', r.status === 400 && /devolvido por inteiro/i.test(r.body.error), r.body.error);
    const alvo = [noQuadro.id, naoSaiu.id, normal.id];
    const ficam = (await prisma.pedido.findMany({ where: { id: { in: alvo }, NOT: await elegibilidade.whereDevolvidoAntesDaEntrega() }, select: { id: true } })).map(x => x.id);
    conferir('filtro das filas: só o que não saiu fica de fora (normal continua)', ficam.includes(noQuadro.id) && ficam.includes(normal.id) && !ficam.includes(naoSaiu.id), ficam.length);
    r = await chamar('GET', `/api/notas-fiscais/fila?de=${HOJE}&ate=${HOJE}`, ctx.escritorio);
    const fila = JSON.stringify(r.body);
    conferir('fila de NF: mesmo resultado', r.status === 200 && fila.includes(noQuadro.id) && fila.includes(normal.id) && !fila.includes(naoSaiu.id), r.status);
    r = await chamar('GET', '/api/pendencias', ctx.escritorio);
    const blocos = r.body.blocos || r.body.itens || [];
    const notas = blocos.filter(b => /^nfe_/.test(b.chave));
    conferir('central de pendências: blocos de nota calculados sem erro', r.status === 200 && notas.length >= 2 && notas.every(b => !b.erro) && notas.find(b => b.chave === 'nfe_emitir').contador >= 1,
        notas.map(b => ({ chave: b.chave, contador: b.contador, erro: b.erro })));
}

async function testarRotinas(ctx) {
    secao('Virada do dia e reabrir pendentes');
    const V = await criarVendedor('Virada', { Pode_Acessar_Caixa: true }, ['SAINDO', 'ENTREGUE']);
    const p = await criarPedido(ctx);
    await entregar(V, p, [L(ctx.cond.dinheiro, 135)]);
    const ontem = diasAtras(1);
    const ontemStr = ontem.toISOString().slice(0, 10);
    await prisma.pedido.update({ where: { id: p.id }, data: { dataEntrega: ontem } });
    await prisma.caixaDiario.updateMany({ where: { vendedorId: V.id }, data: { dataReferencia: ontemStr } });
    const outrosAbertos = (await prisma.caixaDiario.findMany({ where: { status: 'ABERTO', enviadoConferenciaEm: null, vendedorId: { notIn: ids.vendedores } }, select: { id: true } })).map(x => x.id);
    await require('../services/caixaConferenciaWorker').enviarCaixasDaVirada();
    await prisma.caixaDiario.updateMany({ where: { id: { in: outrosAbertos } }, data: { enviadoConferenciaEm: null, enviadoConferenciaOrigem: null } });
    let cx = await prisma.caixaDiario.findFirst({ where: { vendedorId: V.id } });
    conferir('virada manda o caixa com entrega sem carga para conferência', cx.enviadoConferenciaOrigem === 'VIRADA_DIA', cx.enviadoConferenciaOrigem);
    await prisma.caixaDiario.update({ where: { id: cx.id }, data: { status: 'FECHADO' } });
    const outrosFechados = (await prisma.caixaDiario.findMany({ where: { status: 'FECHADO', vendedorId: { notIn: ids.vendedores } }, select: { id: true } })).map(x => x.id);
    const r = await chamar('POST', '/api/caixa/reabrir-pendentes', ctx.escritorio, {});
    await prisma.caixaDiario.updateMany({ where: { id: { in: outrosFechados } }, data: { status: 'FECHADO' } });
    cx = await prisma.caixaDiario.findUnique({ where: { id: cx.id } });
    conferir('reabrir pendentes enxerga a baixa que falta', r.status === 200 && cx.status === 'ABERTO' && r.body.detalhes.some(d => d.vendedor === V.nome && d.quitacoesP === 1), r.body.detalhes?.filter(d => d.vendedor === V.nome));

    secao('Conferência do dinheiro ligada');
    await cfgCaixa.salvar({ ativo: true, desde: ontemStr });
    const C = await criarVendedor('Conferido', { Pode_Acessar_Caixa: true }, ['SAINDO', 'ENTREGUE']);
    const q = await criarPedido(ctx, { condicao: ctx.cond.boleto });
    await entregar(C, q, [L(ctx.cond.boleto, 135)]);
    let f = await fechar(ctx.gerente, C);
    conferir('com a chave ligada, o fechar exige conferência (mesma regra)', f.status === 400 && /não conferido/i.test(f.body.error), f.body.pendencias);
    await cfgCaixa.salvar({ ativo: false });
}

// ════════════════════════════════════════════════════════════════════════════════════
// Rodada 2 (QA + revisor + decisão do dono)
async function testarRodada2(ctx) {
    const D = ctx.cond.dinheiro; const X = ctx.cond.pix; const G = ctx.gerente;
    const { contaEspecieId, rotuloResponsavel } = require('../services/recebimentoEntregaService');
    const pago135 = () => criarPedido(ctx, { parcelas: [{ valor: 135, pago: 135 }] });
    const devolverPedido = (p, quantidade) => chamar('POST', '/api/devolucoes/conta-azul', ctx.escritorio,
        { pedidoId: p.id, itens: [{ produtoId: ctx.prod.id, quantidade }], motivo: `${MARCA} rodada 2` }, { form: true });
    const pendente = async (dono, p) => doCaixa(await resumo(dono), p)?.pendenteBaixaCaixa;

    secao('R2.1 Já pago (sem linha de pagamento) não é movimento do dia');
    await cfgCaixa.salvar({ ativo: false });
    const Y = await criarVendedor('SoJaPago', { Pode_Acessar_Caixa: true }, ['SAINDO', 'ENTREGUE']);
    const a = await pago135();
    let r = await entregar(Y, a, []);
    conferir('entrega já paga registrada', r.status === 200 && r.body.entrega.valorLancado === 0, r.body.error);
    let calc = await confService.calcularValorAPrestar(Y.id, HOJE);
    conferir('conta como informativa, não como movimento', calc.entregasCount === 1 && calc.temMovimento === false && calc.valorAPrestar === 0, { n: calc.entregasCount, mov: calc.temMovimento });
    r = await chamar('GET', `/api/caixa/resumo-dia?data=${HOJE}`, G);
    conferir('sem pílula "Aberto R$ 0,00" para os outros', !r.body.caixas.some(c => c.vendedorId === Y.id), r.body.caixas.filter(c => c.vendedorId === Y.id));
    await prisma.vendedor.update({ where: { id: Y.id }, data: { ativo: false } });
    r = await chamar('GET', `/api/caixa/vendedores-do-dia?data=${HOJE}`, G);
    conferir('"caixas do dia" não puxa inativo só com entrega já paga', !r.body.some(v => v.id === Y.id), r.status);
    await prisma.vendedor.update({ where: { id: Y.id }, data: { ativo: true } });
    await cfgCaixa.salvar({ ativo: true, desde: diasAtras(2).toISOString().slice(0, 10) });
    r = await resumo(Y);
    conferir('caixa dele mostra a linha, sem movimento e sem exigir conferência',
        !!doCaixa(r, a) && r.body.temMovimento === false && r.body.pendencias.conferenciaDinheiroPendente === false && r.body.pendencias.podeFechar === true,
        { temMovimento: r.body.temMovimento, pendencias: r.body.pendencias });
    r = await chamar('POST', '/api/caixa/conferencia-dinheiro/enviar', G, { vendedorId: Y.id, data: HOJE });
    conferir('não entra na fila de conferência', r.body.motivo === 'SEM_MOVIMENTO', { status: r.status, body: r.body.motivo || r.body.error });
    const ontem = diasAtras(1); const ontemStr = ontem.toISOString().slice(0, 10);
    await prisma.pedido.update({ where: { id: a.id }, data: { dataEntrega: ontem } });
    await prisma.caixaDiario.updateMany({ where: { vendedorId: Y.id }, data: { dataReferencia: ontemStr, enviadoConferenciaEm: null } });
    const outrosAbertos = (await prisma.caixaDiario.findMany({ where: { status: 'ABERTO', enviadoConferenciaEm: null, vendedorId: { notIn: ids.vendedores } }, select: { id: true } })).map(x => x.id);
    await require('../services/caixaConferenciaWorker').enviarCaixasDaVirada();
    await prisma.caixaDiario.updateMany({ where: { id: { in: outrosAbertos } }, data: { enviadoConferenciaEm: null, enviadoConferenciaOrigem: null } });
    let cx = await prisma.caixaDiario.findFirst({ where: { vendedorId: Y.id, dataReferencia: ontemStr } });
    conferir('virada do dia deixa o caixa fora da fila', cx && !cx.enviadoConferenciaEm, cx?.enviadoConferenciaOrigem);
    await prisma.pedido.update({ where: { id: a.id }, data: { dataEntrega: new Date(`${HOJE}T10:00:00Z`) } });
    await prisma.caixaDiario.deleteMany({ where: { vendedorId: Y.id } });
    r = await fechar(G, Y);
    conferir('fecha direto, sem conferência (chave ligada)', r.status === 200, r.body.pendencias || r.body.error);
    await cfgCaixa.salvar({ ativo: false });
    await reabrir(Y);
    const a2 = await criarPedido(ctx);
    await entregar(Y, a2, [L(D, 135)]);
    r = await chamar('GET', `/api/caixa/resumo-dia?data=${HOJE}`, G);
    const pil = r.body.caixas.find(c => c.vendedorId === Y.id);
    r = await resumo(Y);
    conferir('com outro movimento: pílula aparece e a já paga continua visível', pil?.valorAPrestar === 135 && !!doCaixa(r, a) && !!doCaixa(r, a2) && r.body.contagens.totalEntregas === 2, pil);

    secao('R2.2 Painel do motorista só traz carga');
    const emCarga = await criarPedido(ctx, { embarqueId: ctx.embarque.id, statusEntrega: 'ENTREGUE', dataEntrega: new Date() });
    r = await chamar('GET', '/api/entregas/concluidas', ctx.escritorio);
    const pedidosPainel = (Array.isArray(r.body) ? r.body : r.body.pedidos || r.body.entregas || []).filter(x => x._tipoEntrega !== 'amostra');
    conferir('concluídas: tem a de carga, nenhuma sem carga',
        r.status === 200 && pedidosPainel.some(x => x.id === emCarga.id) && pedidosPainel.every(x => !!x.embarqueId) && !pedidosPainel.some(x => [a.id, a2.id].includes(x.id)),
        { status: r.status, total: pedidosPainel.length, semCarga: pedidosPainel.filter(x => !x.embarqueId).length });

    secao('R2.3 R$ 100 de rota baixados antes + R$ 100 em dinheiro no balcão');
    const V = await criarVendedor('Balcao', { Pode_Acessar_Caixa: true }, ['SAINDO', 'ENTREGUE']);
    const rota = await criarPedido(ctx, { itens: [[ctx.prod, 2, 100]], parcelas: [{ valor: 200, pago: 100, forma: D.nomeCondicao, origem: 'CAIXA_ROTA' }] });
    r = await entregar(V, rota, [L(D, 100)]);
    conferir('entrega com R$ 100 novos', r.status === 200 && r.body.entrega.valorLancado === 100, r.body.error);
    r = await chamar('GET', `/api/devolucoes/elegibilidade/${rota.id}`, ctx.escritorio);
    conferir('elegibilidade exige a baixa do dinheiro novo', r.body.pode === false && /ainda não teve baixa/.test(r.body.motivo) && /100,00/.test(r.body.motivo), r.body.motivo || r.body);
    r = await devolverPedido(rota, 1);
    conferir('registrar devolução também é recusado', r.status === 400 && /ainda não teve baixa/.test(r.body.error), r.body.error);
    conferir('caixa pede a baixa', await pendente(V, rota) === true);
    r = await baixar(G, rota);
    conferir('baixa quita', (await lerPedido(rota)).contaReceber.status === 'QUITADO' && await pendente(V, rota) === false, r.body.resultados);
    r = await devolverPedido(rota, 1);
    conferir('depois da baixa a devolução passa', r.status === 201, r.body.error);

    secao('R2.3 Regra estrita (sem pagamento anterior) e nenhuma entrega fica sem saída');
    const S = await criarVendedor('Saida', { Pode_Acessar_Caixa: true }, ['SAINDO', 'ENTREGUE']);
    const semPendencias = async (p) => {
        const x = await resumo(S);
        return doCaixa(x, p)?.pendenteBaixaCaixa === false;
    };
    const comDesconto = async (especial) => {
        const p = await criarPedido(ctx, { especial });
        const par = await parcelaDe(p);
        await prisma.parcela.update({ where: { id: par.id }, data: { valorDescontoTotal: 35, status: 'PARCIAL' } });
        await prisma.contaReceber.update({ where: { pedidoId: p.id }, data: { status: 'PARCIAL' } });
        await entregar(S, p, [L(D, 100)]);
        return p;
    };
    for (const especial of [false, true]) {
        const nome = especial ? 'especial' : 'normal';
        const p = await comDesconto(especial);
        conferir(`${nome}: título PARCIAL só por desconto antigo pede baixa`, await pendente(S, p) === true);
        r = await baixar(G, p);
        conferir(`${nome}: saída pela baixa`, await semPendencias(p) && (await lerPedido(p)).contaReceber.status === 'QUITADO', r.body.resultados?.[0]?.status);
    }
    const caixinha = await prisma.contaFinanceira.findFirst({ where: { nomeBanco: { contains: 'caixinha', mode: 'insensitive' }, ativo: true } });
    for (const especial of [false, true]) {
        const nome = especial ? 'especial' : 'normal';
        const conta = especial ? await contaEspecieId() : (caixinha?.id || null);
        const p = await criarPedido(ctx, { especial });
        const par = await parcelaDe(p);
        // baixa do Caixa ANTIGA, mesma forma e mesma conta do dinheiro que vai entrar agora
        await prisma.pagamentoParcela.create({ data: { parcelaId: par.id, valorRecebido: 100, formaPagamento: D.nomeCondicao, contaFinanceiraCaId: conta, dataPagamento: diasAtras(3), createdAt: diasAtras(3), origem: 'CAIXA_BAIXA_CA', registradoPorId: ctx.escritorio.id } });
        await prisma.parcela.update({ where: { id: par.id }, data: { valorPago: 100, status: 'PARCIAL' } });
        await prisma.contaReceber.update({ where: { pedidoId: p.id }, data: { status: 'PARCIAL' } });
        await entregar(S, p, [L(D, 35)]);
        conferir(`${nome} com baixa antiga igual: pede baixa`, await pendente(S, p) === true);
        r = await baixar(G, p);
        const depois = await lerPedido(p);
        conferir(`${nome} com baixa antiga igual: o dinheiro novo é lançado e não fica preso`,
            await semPendencias(p) && depois.contaReceber.status === 'QUITADO' && depois.contaReceber.parcelas[0].pagamentos.length === 2,
            { resultado: r.body.resultados?.[0], status: depois.contaReceber.status });
        await baixar(G, p);
        conferir(`${nome}: 2º clique não duplica`, (await lerPedido(p)).contaReceber.parcelas[0].pagamentos.length === 2);
    }
    const pixAg = await comDesconto(false);
    await desfazer(G, pixAg);
    await entregar(S, pixAg, [L(X, 100)]);
    await baixar(G, pixAg);
    conferir('Pix comum aguardando o banco: baixa informada libera o caixa', await semPendencias(pixAg) && (await lerPedido(pixAg)).contaReceber.aguardandoConciliacao === true);
    const semConta = await criarPedido(ctx, { especial: true, parcelas: [] });
    await entregar(S, semConta, [L(D, 135)]);
    conferir('especial sem conta a receber: pede baixa', await pendente(S, semConta) === true);
    await baixar(G, semConta);
    conferir('especial sem conta a receber: saída pela baixa', await semPendencias(semConta));
    const outroCaminho = await criarPedido(ctx, { especial: true });
    await entregar(S, outroCaminho, [L(D, 135)]);
    await prisma.parcela.updateMany({ where: { contaReceber: { pedidoId: outroCaminho.id } }, data: { status: 'PAGO', valorPago: 135 } });
    await prisma.contaReceber.update({ where: { pedidoId: outroCaminho.id }, data: { status: 'PARCIAL' } });
    conferir('sem parcela com saldo: não pede baixa que a rota não daria', await semPendencias(outroCaminho));
    const parcialFora = await criarPedido(ctx, { especial: true });
    await entregar(S, parcialFora, [L(D, 135)]);
    const parFora = await parcelaDe(parcialFora);
    await prisma.pagamentoParcela.create({ data: { parcelaId: parFora.id, valorRecebido: 50, formaPagamento: 'Transferência', dataPagamento: new Date(), origem: 'MANUAL', registradoPorId: ctx.escritorio.id } });
    await prisma.parcela.update({ where: { id: parFora.id }, data: { valorPago: 50, status: 'PARCIAL' } });
    await prisma.contaReceber.update({ where: { pedidoId: parcialFora.id }, data: { status: 'PARCIAL' } });
    conferir('baixa parcial por fora não libera sozinha', await pendente(S, parcialFora) === true);
    await baixar(G, parcialFora);
    conferir('baixa do Caixa no restante libera', await semPendencias(parcialFora) && (await lerPedido(parcialFora)).contaReceber.status === 'QUITADO');
    const estornado = await criarPedido(ctx);
    const cob = await cobrar(ctx, estornado);
    await entregar(S, estornado, []);
    await prisma.cobrancaAsaas.update({ where: { id: cob.id }, data: { status: 'ESTORNADO' } });
    r = await baixar(G, estornado);
    conferir('PIX estornado depois: a baixa recusa e a pendência fica', r.body.resultados?.[0]?.status === 'ERRO' && await pendente(S, estornado) === true, r.body.resultados?.[0]?.erro);
    r = await desfazer(G, estornado);
    conferir('PIX estornado: saída pelo "Desfazer entrega"', r.status === 200, r.body.error);
    r = await resumo(S);
    conferir('nenhuma pendência de baixa sobrou', r.body.pendencias.quitacoesNaoFeitas === 0 && r.body.pendencias.podeFechar === true, r.body.pendencias);
    r = await fechar(G, S);
    conferir('o caixa fecha', r.status === 200, r.body.pendencias || r.body.error);

    secao('R2.4 Flex: devolução total sai, parcial continua');
    const F = await criarVendedor('Flex', {});
    await prisma.vendedor.update({ where: { id: F.id }, data: { percentualFlex: 10 } });
    const { calcularFlexDinamico, calcularFlexBulk } = require('../services/flexService');
    const venda = (extra = {}) => criarPedido(ctx, { vendedorId: F.id, condicao: ctx.cond.boleto, itens: [[ctx.prod, 2, 50]], ...extra });
    const totalEntregue = await venda({ statusEntrega: 'ENTREGUE', dataEntrega: new Date(), etapa: 'ENTREGUE' });
    const totalAntes = await venda();
    const parcialEntregue = await venda({ statusEntrega: 'ENTREGUE', dataEntrega: new Date(), etapa: 'ENTREGUE' });
    await venda();
    const vendas = async () => (await calcularFlexDinamico(F.id)).vendasLiquidas;
    conferir('4 vendas de R$ 100 no flex', await vendas() === 400, await vendas());
    for (const [p, q] of [[totalEntregue, 2], [totalAntes, 2], [parcialEntregue, 1]]) {
        r = await devolverPedido(p, q);
        conferir(`devolução ${q === 2 ? 'total' : 'parcial'} registrada`, r.status === 201, r.body.error);
    }
    conferir('totais (entregue ou não) saem; parcial conta como antes', await vendas() === 200, await vendas());
    conferir('cálculo em lote igual', (await calcularFlexBulk([F.id])).get(F.id).vendasLiquidas === 200);
    await prisma.devolucao.updateMany({ where: { pedidoOriginalId: totalEntregue.id }, data: { status: 'REVERTIDA' } });
    conferir('devolução revertida volta para o flex', await vendas() === 300, await vendas());

    secao('R2.5 Cartão antigo "fora do caixa": só admin ou quem edita o Caixa volta');
    // etapa de agora: o quadro só devolve os 50 "Entregue" mais recentes
    const antigo = await criarPedido(ctx, { etapa: 'ENTREGUE' });
    await prisma.deliveryPermissao.upsert({ where: { vendedorId: G.id }, update: { podeVer: true, etapasPermitidas: ['SAINDO', 'ENTREGUE'] }, create: { vendedorId: G.id, podeVer: true, etapasPermitidas: ['SAINDO', 'ENTREGUE'] } });
    const cartao = async (u, p) => (await chamar('GET', '/api/delivery/pedidos', u)).body.ENTREGUE.find(x => x.id === p.id)?.entrega;
    conferir('cartão: podeVoltar false para quem não edita o Caixa', (await cartao(ctx.atendente, antigo))?.podeVoltar === false);
    conferir('cartão: podeVoltar true para admin e editor', (await cartao(ctx.escritorio, antigo))?.podeVoltar === true && (await cartao(G, antigo))?.podeVoltar === true);
    r = await chamar('GET', `/api/pedidos/${antigo.id}`, ctx.atendente);
    conferir('detalhe do pedido traz o mesmo campo', r.body.entregaCaixa?.podeVoltar === false, r.body.entregaCaixa);
    r = await mover(ctx.atendente, antigo, 'SAINDO');
    exemplo('voltar cartão antigo sem permissão', r);
    conferir('403 com texto apontando o "Lançar no caixa"', r.status === 403 && /Lançar no caixa/.test(r.body.error) && await etapaDe(antigo) === 'ENTREGUE' && await intacto(antigo), r.body);
    r = await mover(G, antigo, 'SAINDO');
    conferir('quem edita o Caixa volta', r.status === 200 && await etapaDe(antigo) === 'SAINDO', r.body.error);
    const antigo2 = await criarPedido(ctx, { etapa: 'ENTREGUE' });
    r = await mover(ctx.escritorio, antigo2, 'SAINDO');
    conferir('admin volta', r.status === 200, r.body.error);
    const daCarga = await criarPedido(ctx, { etapa: 'ENTREGUE', embarqueId: ctx.embarque.id });
    r = await mover(ctx.atendente, daCarga, 'SAINDO');
    conferir('pedido em carga volta como sempre', r.status === 200, r.body.error);
    const motoristaEntregou = await criarPedido(ctx, { etapa: 'ENTREGUE', embarqueId: ctx.embarque.id, statusEntrega: 'ENTREGUE', dataEntrega: new Date() });
    r = await mover(ctx.atendente, motoristaEntregou, 'SAINDO');
    conferir('entregue pelo motorista volta como sempre', r.status === 200, r.body.error);

    secao('R2.6 "PIX Asaas" sem confirmação do banco é recusado');
    const formaAsaas = await prisma.formaPagamentoEntrega.create({ data: { nome: `${MARCA} PIX Asaas` } });
    ids.formas.push(formaAsaas.id);
    const alvo = await criarPedido(ctx);
    const ruins = [
        ['nome digitado', { formaPagamentoNome: 'PIX Asaas', valor: 135 }],
        ['minúsculas e sem espaço', { formaPagamentoNome: 'pix-asaas', valor: 135 }],
        ['forma cadastrada com outro nome na linha', { formaPagamentoNome: 'Dinheiro', formaPagamentoEntregaId: formaAsaas.id, valor: 135 }],
    ];
    for (const [nome, linha] of ruins) {
        r = await entregar(ctx.atendente, alvo, [linha]);
        conferir(`PATCH ${nome}: 400`, r.status === 400 && r.body.codigo === 'PAGAMENTO_INVALIDO' && /banco confirma/.test(r.body.error), r.body.error);
    }
    r = await verRecebimento(ctx.atendente, alvo);
    conferir('lista de formas não oferece "PIX Asaas"', !r.body.formas.some(f => /asaas/i.test(f.nome) && /pix/i.test(f.nome)), r.body.formas.length);
    conferir('nada gravado', await intacto(alvo) && await etapaDe(alvo) === 'SAINDO');
    const alvoAntigo = await criarPedido(ctx, { etapa: 'ENTREGUE' });
    r = await lancar(G, alvoAntigo, ctx.atendente.id, [{ formaPagamentoNome: 'PIX Asaas', valor: 135 }]);
    conferir('lançar no caixa: 400', r.status === 400 && /banco confirma/.test(r.body.error) && await intacto(alvoAntigo), r.body.error);
    const confirmado = await criarPedido(ctx);
    await cobrar(ctx, confirmado);
    r = await entregar(ctx.atendente, confirmado, []);
    conferir('PIX confirmado pelo banco continua entrando sozinho', r.status === 200 && linhas(await lerPedido(confirmado)).join() === 'PIX Asaas:135', r.body.error);

    secao('R2.7 Rótulo "Quem recebeu"');
    const Q = await criarVendedor('Rotulo', { Pode_Acessar_Caixa: true }, ['SAINDO', 'ENTREGUE']);
    for (const especial of [false, true]) {
        const p = await criarPedido(ctx, { especial });
        r = await entregar(Q, p, [L(D, 35), L(ctx.forma.vendedor, 100, { responsavelPapel: 'MOTORISTA' })]);
        conferir('entrega com "eu mesmo vou cobrar"', r.status === 200, r.body.error);
        const linhaResp = doCaixa(await resumo(Q), p).pagamentos.find(x => x.responsavelRotulo);
        conferir('caixa: "Quem recebeu"', linhaResp.responsavelRotulo === 'Quem recebeu', linhaResp.responsavelRotulo);
        r = await baixar(G, p);
        const obs = (await lerPedido(p)).contaReceber.parcelas[0].pagamentos[0]?.observacao || '';
        conferir(`observação da baixa (${especial ? 'especial' : 'normal'}) sem "motorista"`,
            obs.includes(`Quem recebeu (Delivery/Balcão): ${Q.nome}`) && !/motorista(?! )/i.test(obs.replace(new RegExp(MARCA, 'g'), '')) && !/Motorista responsável/.test(obs + JSON.stringify(r.body)),
            obs);
    }
    const lm = { responsavelPapel: 'MOTORISTA', vendedorResponsavelId: 'x' };
    conferir('entrega de carga continua "Motorista responsável"', rotuloResponsavel(lm) === 'Motorista responsável' && rotuloResponsavel(lm, { curto: true }) === 'motorista' && rotuloResponsavel(lm, { semCarga: true, curto: true }) === 'quem recebeu');

    secao('R2.8 Lista de vendedores sem externo nem agente');
    const externo = await criarVendedor('Externo', {});
    await prisma.vendedor.update({ where: { id: externo.id }, data: { acessoExterno: true } });
    const agente = await criarVendedor('Agente', {});
    await prisma.vendedor.update({ where: { id: agente.id }, data: { acessoExterno: true, agente: true } });
    const contador = await criarVendedor('Contador', { Usuario_Externo: true });
    const base8 = await criarPedido(ctx);
    r = await verRecebimento(ctx.atendente, base8);
    conferir('lista sem externo, agente e contador', r.body.permiteEscolherVendedor === true && r.body.vendedores.length > 0 && !r.body.vendedores.some(v => [externo.id, agente.id, contador.id].includes(v.id)) && Object.keys(r.body.vendedores[0]).join() === 'id,nome', { n: r.body.vendedores.length });
    r = await entregar(ctx.atendente, base8, [L(ctx.forma.vendedor, 135, { responsavelPapel: 'VENDEDOR', vendedorResponsavelId: contador.id })]);
    conferir('servidor recusa externo como responsável', r.status === 400 && /não pode ficar como responsável/.test(r.body.error) && await intacto(base8), r.body.error);
    const semResp = await criarPedido(ctx, { condicao: ctx.cond.soDinheiro });
    r = await verRecebimento(ctx.atendente, semResp);
    conferir('sem forma de vendedor: lista vazia e permiteEscolherVendedor false', r.body.permiteEscolherVendedor === false && r.body.vendedores.length === 0, { v: r.body.vendedores, p: r.body.permiteEscolherVendedor });
}

(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/delivery', auth, require('../routes/deliveryRoutes'));
    app.use('/api/devolucoes', auth, require('../routes/devolucaoRoutes'));
    app.use('/api/pedidos', auth, require('../routes/pedidoRoutes'));
    app.use('/api/notas-fiscais', auth, require('../routes/notasFiscaisRoutes'));
    app.use('/api/embarques', require('../routes/embarques'));
    app.use('/api/caixa', require('../routes/caixa'));
    app.use('/api/entregas', require('../routes/entregas'));
    app.use('/api/contas-receber', require('../routes/contasReceber'));
    app.use('/api/pendencias', auth, require('../routes/pendenciasRoutes'));
    const server = await new Promise(res => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
    base = `http://127.0.0.1:${server.address().port}`;

    const cfgOriginal = await prisma.appConfig.findUnique({ where: { key: 'caixa_conferencia' } });
    try {
        await cfgCaixa.salvar({ ativo: false, soDiasUteis: false });
        const ctx = await preparar();
        await testarPermissoesEValidacoes(ctx);
        await testarEntregaECaixa(ctx);
        await testarJaPago(ctx);
        await testarCorridas(ctx);
        await testarBloqueiosDepois(ctx);
        await testarDesfazer(ctx);
        await testarDevolucaoSobreLancado(ctx);
        await testarAcerto(ctx);
        await testarRotinas(ctx);
        await testarRodada2(ctx);
    } catch (e) {
        falhas.push(`erro inesperado: ${e.message}`);
        console.log(e);
    } finally {
        await pausa(1500); // ganchos assíncronos antes de apagar
        await limpar();
        if (cfgOriginal) await prisma.appConfig.update({ where: { key: 'caixa_conferencia' }, data: { value: cfgOriginal.value } });
        else await prisma.appConfig.deleteMany({ where: { key: 'caixa_conferencia' } });
        console.log(`Rede externa tentada (e bloqueada): ${redeBloqueada.length ? [...new Set(redeBloqueada)].join(', ') : 'nenhuma'}`);
        console.log(`\nRESULTADO: ${ok} OK, ${falhas.length} falha(s)`);
        falhas.forEach(f => console.log('  - ' + f));
        server.close();
        await prisma.$disconnect();
        process.exit(falhas.length ? 1 : 0);
    }
})();
