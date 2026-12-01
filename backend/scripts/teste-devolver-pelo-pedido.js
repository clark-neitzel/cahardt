/**
 * Prova da devolução pelo pedido (Fase 0 + 1) contra o banco LOCAL.
 *
 *   node scripts/teste-devolver-pelo-pedido.js
 *
 * Sobe só as rotas envolvidas num servidor local (NÃO sobe o index.js: nenhum worker,
 * nenhum backup, nenhum envio). Toda saída de rede para fora da máquina é BLOQUEADA;
 * Asaas, SEFAZ (Focus) e agenda Google são simulados. Cria os próprios dados com a marca
 * TESTE-DEVPED e apaga tudo no final.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
require('./exigir-banco-local')('teste da devolução pelo pedido');
// Este teste cria e APAGA linhas: só o banco local `hardt_local` (como o teste de bonificação)
if (new URL(process.env.DATABASE_URL).pathname !== '/hardt_local') {
    console.error('⛔ ABORTADO: só roda no banco LOCAL hardt_local.');
    process.exit(1);
}

for (const k of ['ASAAS_API_KEY', 'BOT_WHATSAPP_URL', 'BOT_WHATSAPP_API_KEY', 'FOCUS_NFE_TOKEN_HOMOLOGACAO', 'FOCUS_NFE_TOKEN_PRODUCAO', 'OPENAI_API_KEY']) delete process.env[k];
process.env.IA_WHATSAPP_API_KEY = 'chave-teste-local';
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
                if (process.env.TESTE_VER_REDE) console.log(new Error(host).stack);
                throw new Error(`[teste] rede externa bloqueada: ${host}`);
            }
            return original.apply(this, args);
        };
    }
}
const fetchOriginal = global.fetch;
global.fetch = (url, opts) => {
    const host = new URL(typeof url === 'string' ? url : url.url).hostname;
    if (!LOCAIS.has(host)) { redeBloqueada.push(host); if (process.env.TESTE_VER_REDE) console.log(new Error(host).stack); return Promise.reject(new Error(`[teste] rede externa bloqueada: ${host}`)); }
    return fetchOriginal(url, opts);
};

const crypto = require('crypto');
const { execFile } = require('child_process');
const express = require('express');
const jwt = require('jsonwebtoken');
const prisma = require('../config/database');

// ── Simuladores ──
const chamadas = { gcal: [], asaasParcela: [], asaasPedido: [], focus: [] };
const gcal = require('../services/googleCalendarService');
gcal.disparar = (fn, id) => { chamadas.gcal.push([fn?.name || '?', id]); };
const asaas = require('../services/asaasService');
// Cobrança com "FALHA" no código: o Asaas simulado recusa o cancelamento
const cancelarSimulado = async (where, motivo) => {
    const abertas = await prisma.cobrancaAsaas.findMany({ where: { ...where, status: { in: ['PENDENTE', 'EXPIRADO'] } } });
    const falham = abertas.filter(c => c.asaasPaymentId.includes('FALHA'));
    const r = await prisma.cobrancaAsaas.updateMany({
        where: { id: { in: abertas.filter(c => !falham.includes(c)).map(c => c.id) } },
        data: { status: 'CANCELADO', canceladoEm: new Date(), canceladoMotivo: /devolu/i.test(motivo) ? 'DEVOLUCAO' : 'OUTRO' }
    });
    return { canceladas: r.count, erros: falham.map(c => ({ paymentId: c.asaasPaymentId, erro: 'Asaas fora do ar (simulado)' })) };
};
asaas.cancelarCobrancasDaParcela = async (id, motivo) => { chamadas.asaasParcela.push(id); return cancelarSimulado({ parcelaId: id }, motivo); };
asaas.cancelarCobrancasDoPedido = async (id, motivo) => { chamadas.asaasPedido.push(id); return cancelarSimulado({ pedidoId: id }, motivo); };
const focus = require('../services/focusNfeService');
focus.emitir = async (ref) => { chamadas.focus.push(ref); throw new Error('SEFAZ fora do ar (simulado)'); };
// XML de nota antiga viria do Conta Azul (com o token guardado no banco local): nunca no teste
require('../services/xmlNfeService').obterXmlNotaCA = async () => { throw new Error('XML do faturamento antigo indisponível no teste'); };

const JWT_SECRET = require('../config/jwtSecret');
const auth = require('../middlewares/authMiddleware');

const MARCA = 'TESTE-DEVPED';
const HOJE = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const meioDiaUTC = (d) => new Date(`${d}T12:00:00.000Z`);

let ok = 0;
const falhas = [];
function conferir(nome, condicao, evidencia) {
    if (condicao) { ok++; console.log(`  OK    ${nome}${evidencia !== undefined ? `  -> ${typeof evidencia === 'string' ? evidencia : JSON.stringify(evidencia)}` : ''}`); }
    else { falhas.push(nome); console.log(`  FALHA ${nome}  -> ${JSON.stringify(evidencia)}`); }
}
const secao = (t) => console.log(`\n== ${t} ==`);

const ids = { vendedores: [], pedidos: [], produtos: [], clientes: [], embarques: [], kits: [], kitClientes: [] };
let base; let seqNumero = 970000;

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
const elegib = (u, p) => chamar('GET', `/api/devolucoes/elegibilidade/${p.id}`, u);
const todos = (p) => p.itens.map(i => ({ produtoId: i.produtoId, quantidade: Number(i.quantidade) }));
const devolver = (u, p, itens = todos(p), motivo = `${MARCA} motivo`) => (p.especial || p.bonificacao)
    ? chamar('POST', '/api/devolucoes/especial', u, { pedidoId: p.id, itens, motivo })
    : chamar('POST', '/api/devolucoes/conta-azul', u, { pedidoId: p.id, itens, motivo }, { form: true });

const estoque = async (prod) => Number((await prisma.produto.findUnique({ where: { id: prod.id } })).estoqueTotal);
const titulo = async (p) => prisma.contaReceber.findUnique({ where: { pedidoId: p.id }, include: { parcelas: { orderBy: { numeroParcela: 'asc' }, include: { pagamentos: true } } } });
const resumoTitulo = (c) => c && ({ status: c.status, valor: Number(c.valorTotal), parcelas: c.parcelas.map(x => `${x.numeroParcela}:${x.status}:${Number(x.valor)}:pago=${Number(x.valorPago || 0)}:desc=${Number(x.valorDescontoTotal)}`) });

async function criarVendedor(rotulo, permissoes) {
    const v = await prisma.vendedor.create({ data: { id: crypto.randomUUID(), nome: `${MARCA} ${rotulo}`, ativo: true, permissoes, percentualFlex: 10 } });
    ids.vendedores.push(v.id);
    return { ...v, permissoes };
}

async function criarPedido(ctx, extra = {}) {
    const {
        itens = [[ctx.prodA, 5, 20]], parcelas, especial = false, bonificacao = false, vendedor = ctx.escritorio,
        nfeChave, pagamentos, ...campos
    } = extra;
    const total = itens.reduce((s, [, q, v]) => s + q * v, 0);
    const p = await prisma.pedido.create({
        data: {
            numero: seqNumero++, dataVenda: meioDiaUTC(HOJE), clienteId: ctx.cliente.UUID, vendedorId: vendedor.id,
            especial, bonificacao, statusEnvio: 'RECEBIDO', situacaoCA: 'FATURADO',
            nomeCondicaoPagamento: 'À vista - Dinheiro', observacoes: MARCA,
            nfeChave: nfeChave !== undefined ? nfeChave : (especial || bonificacao ? null : `4226${String(seqNumero).padStart(40, '1')}`),
            ...campos,
            itens: { create: itens.map(([prod, quantidade, valor]) => ({ produtoId: prod.id, quantidade, valor, valorBase: valor })) },
            ...(pagamentos ? { pagamentosReais: { create: pagamentos.map(([formaPagamentoNome, valor]) => ({ formaPagamentoNome, valor })) } } : {})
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
            if (d.pago > 0) await prisma.pagamentoParcela.create({ data: { parcelaId: par.id, valorRecebido: d.pago, formaPagamento: d.forma || 'Boleto', dataPagamento: new Date(), origem: 'MANUAL', registradoPorId: ctx.escritorio.id } });
        }
    }
    return p;
}

async function preparar() {
    const ctx = {};
    ctx.escritorio = await criarVendedor('Escritorio', {
        Pode_Fazer_Devolucao: true, Pode_Devolver_Pelo_Pedido: true, Pode_Reverter_Devolucao: true,
        pedidos: { view: true, edit: true, clientes: 'todos' }, Pode_Excluir_Pedido: true, Pode_Excluir_Especial: true,
        Pode_Excluir_Bonificacao: true, Pode_Reverter_Especial: true, Pode_Reverter_Bonificacao: true, Pode_Aprovar_Especial: true,
        Pode_Acessar_Embarque: true, Pode_Acessar_Caixa: true, Pode_Editar_Caixa: true, Pode_Emitir_NF: true,
        Pode_Ajustar_Entregas: true, Pode_Acessar_Notas_Fiscais: true, Pode_Baixar_Contas_Receber: true
    });
    ctx.caixa = await criarVendedor('SoCaixa', { Pode_Fazer_Devolucao: true, pedidos: { view: true, clientes: 'todos' } });
    ctx.semChave = await criarVendedor('SemChave', { pedidos: { view: true } });
    ctx.soNova = await criarVendedor('SoChaveNova', { Pode_Devolver_Pelo_Pedido: true, pedidos: { view: true, clientes: 'todos' } });
    ctx.proprio = await criarVendedor('SoProprios', { Pode_Fazer_Devolucao: true, Pode_Devolver_Pelo_Pedido: true, pedidos: { view: true } });
    ctx.motorista = await criarVendedor('Motorista', {});
    ctx.cliente = await prisma.cliente.create({ data: {
        UUID: crypto.randomUUID(), Nome: `${MARCA} Cliente Silva`, Telefone_Celular: '47900011223', Documento: '52998224725',
        End_Logradouro: 'Rua de Teste', End_Numero: '1', End_Bairro: 'Centro', End_Cidade: 'Joinville', End_Estado: 'SC', End_CEP: '89200000'
    } });
    ids.clientes.push(ctx.cliente.UUID);
    for (const [chave, nome] of [['prodA', 'Coxinha'], ['prodB', 'Quibe']]) {
        const prod = await prisma.produto.create({ data: { contaAzulId: crypto.randomUUID(), codigo: `${MARCA}-${chave}`, nome: `${MARCA} ${nome}`, valorVenda: 20, unidade: 'PT', controlaEstoque: true, estoqueTotal: 100 } });
        ids.produtos.push(prod.id);
        ctx[chave] = prod;
    }
    ctx.embarque = await prisma.embarque.create({ data: { dataSaida: meioDiaUTC(HOJE), responsavelId: ctx.motorista.id } });
    ids.embarques.push(ctx.embarque.id);
    return ctx;
}

async function limpar() {
    const w = { pedidoId: { in: ids.pedidos } };
    const passos = [
        () => prisma.movimentacaoEstoque.deleteMany({ where: { produtoId: { in: ids.produtos } } }),
        () => prisma.devolucaoItem.deleteMany({ where: { devolucao: { pedidoOriginalId: { in: ids.pedidos } } } }),
        () => prisma.devolucao.deleteMany({ where: { pedidoOriginalId: { in: ids.pedidos } } }),
        () => prisma.atendimento.deleteMany({ where: { clienteId: { in: ids.clientes } } }),
        () => prisma.auditLog.deleteMany({ where: { usuarioId: { in: ids.vendedores } } }),
        () => prisma.cobrancaAsaas.deleteMany({ where: { clienteId: { in: ids.clientes } } }),
        () => prisma.notaFiscalApp.deleteMany({ where: w }),
        () => prisma.cobrancaRota.deleteMany({ where: { parcela: { contaReceber: { clienteId: { in: ids.clientes } } } } }),
        () => prisma.pagamentoParcela.deleteMany({ where: { parcela: { contaReceber: { clienteId: { in: ids.clientes } } } } }),
        () => prisma.parcela.deleteMany({ where: { contaReceber: { clienteId: { in: ids.clientes } } } }),
        () => prisma.contaReceber.deleteMany({ where: { clienteId: { in: ids.clientes } } }),
        () => prisma.kitFestaPedido.deleteMany({ where: { id: { in: ids.kits } } }),
        () => prisma.kitFestaCliente.deleteMany({ where: { id: { in: ids.kitClientes } } }),
        () => prisma.deliveryStatus.deleteMany({ where: w }),
        () => prisma.caixaEntregaConferida.deleteMany({ where: w }),
        () => prisma.caixaDiario.deleteMany({ where: { vendedorId: { in: ids.vendedores } } }),
        () => prisma.pedidoPagamentoReal.deleteMany({ where: w }),
        () => prisma.pedidoItem.deleteMany({ where: w }),
        () => prisma.pedido.deleteMany({ where: { id: { in: ids.pedidos } } }),
        () => prisma.embarque.deleteMany({ where: { responsavelId: { in: ids.vendedores } } }),
        () => prisma.produto.deleteMany({ where: { id: { in: ids.produtos } } }),
        () => prisma.cliente.deleteMany({ where: { UUID: { in: ids.clientes } } }),
        () => prisma.vendedor.deleteMany({ where: { id: { in: ids.vendedores } } }),
    ];
    const erros = [];
    for (const p of passos) { try { await p(); } catch (e) { erros.push(e.message.split('\n').pop()); } }
    const sobrou = {
        pedidos: await prisma.pedido.count({ where: { id: { in: ids.pedidos } } }),
        vendedores: await prisma.vendedor.count({ where: { id: { in: ids.vendedores } } }),
        produtos: await prisma.produto.count({ where: { id: { in: ids.produtos } } })
    };
    console.log(`\nLimpeza: sobraram ${JSON.stringify(sobrou)}${erros.length ? ` · avisos: ${erros.join(' | ')}` : ''}`);
}

async function testar(ctx) {
    const E = ctx.escritorio;

    secao('Permissão (quem pode)');
    const p0 = await criarPedido(ctx);
    let r = await elegib(null, p0);
    conferir('sem token: 401', r.status === 401, r.status);
    r = await elegib(ctx.semChave, p0);
    conferir('GET sem chave nenhuma: 403', r.status === 403, r.body);
    r = await devolver(ctx.semChave, p0);
    conferir('POST sem chave nenhuma: 403', r.status === 403, r.body);
    r = await elegib(ctx.soNova, p0);
    conferir('GET só com a chave nova (sem Pode_Fazer_Devolucao): 403', r.status === 403, r.status);
    r = await elegib(ctx.caixa, p0);
    conferir('GET só Pode_Fazer_Devolucao em pedido não entregue: 200 pode=false', r.status === 200 && r.body.pode === false, r.body.motivo);
    r = await devolver(ctx.caixa, p0);
    conferir('POST só Pode_Fazer_Devolucao em pedido não entregue: 403', r.status === 403, r.body);
    r = await elegib(ctx.proprio, p0);
    conferir('GET pedido de outro vendedor (sem clientes=todos): 403', r.status === 403, r.body);
    r = await devolver(ctx.proprio, p0);
    conferir('POST pedido de outro vendedor: 403', r.status === 403, r.body);
    const pMeu = await criarPedido(ctx, { vendedor: ctx.proprio });
    r = await elegib(ctx.proprio, pMeu);
    conferir('GET pedido próprio: pode=true', r.body.pode === true, r.status);
    r = await chamar('GET', '/api/devolucoes/elegibilidade/nao-existe', E);
    conferir('pedido inexistente: 404', r.status === 404, r.body);
    conferir('nenhuma devolução criada pelos negados', await prisma.devolucao.count({ where: { pedidoOriginalId: p0.id } }) === 0);

    secao('Não entregue (produto repetido em duas linhas, com taxa de entrega)');
    const p1 = await criarPedido(ctx, { itens: [[ctx.prodA, 2, 20], [ctx.prodA, 3, 20], [ctx.prodB, 1, 10]], valorFrete: 15 });
    await prisma.cobrancaAsaas.create({ data: { asaasPaymentId: `${MARCA}-bol-${p1.id}`, tipo: 'BOLETO', status: 'PENDENTE', valor: 110, clienteId: ctx.cliente.UUID, pedidoId: p1.id, parcelaId: (await titulo(p1)).parcelas[0].id, ambiente: asaas.AMBIENTE } });
    r = await elegib(E, p1);
    console.log('  resposta GET elegibilidade:', JSON.stringify(r.body));
    conferir('elegibilidade: pode, somenteTotal, não entregue, gera nota', r.body.pode && r.body.somenteTotal === true && r.body.entregue === false && r.body.geraNota === true);
    const a0 = await estoque(ctx.prodA); const b0 = await estoque(ctx.prodB);
    r = await devolver(E, p1, [{ produtoId: ctx.prodA.id, quantidade: 2 }, { produtoId: ctx.prodB.id, quantidade: 1 }]);
    conferir('parcial recusada: 400', r.status === 400, r.body);
    r = await devolver(E, p1, [{ produtoId: ctx.prodA.id, quantidade: 5 }, { produtoId: ctx.prodB.id, quantidade: 0.5 }]);
    conferir('parcial (meio quibe) recusada: 400', r.status === 400, r.body);
    r = await devolver(E, p1, [{ produtoId: crypto.randomUUID(), quantidade: 1 }, ...todos(p1)]);
    conferir('produto de fora recusado: 400', r.status === 400, r.body);
    conferir('recusas não mexeram em nada', await estoque(ctx.prodA) === a0 && (await titulo(p1)).status === 'ABERTO');
    r = await devolver(E, p1);
    conferir('total aceita: 201 TOTAL', r.status === 201 && r.body.escopo === 'TOTAL', { status: r.status, escopo: r.body.escopo, valor: r.body.valorTotal, itens: r.body.itens?.length, canceladas: r.body.cobrancasCanceladas, erro: r.body.error });
    const dev1 = r.body;
    conferir('3 linhas (produto repetido preservado), valor 110 sem a taxa', dev1.itens?.length === 3 && Number(dev1.valorTotal) === 110);
    conferir('estoque creditado uma vez (A +5, B +1)', await estoque(ctx.prodA) === a0 + 5 && await estoque(ctx.prodB) === b0 + 1, { A: await estoque(ctx.prodA) - a0, B: await estoque(ctx.prodB) - b0 });
    let c = await titulo(p1);
    conferir('título DEVOLVIDO e parcela CANCELADO', c.status === 'DEVOLVIDO' && c.parcelas[0].status === 'CANCELADO', resumoTitulo(c));
    let ped = await prisma.pedido.findUnique({ where: { id: p1.id } });
    conferir('statusEntrega continua PENDENTE; devolucaoFinalizada', ped.statusEntrega === 'PENDENTE' && ped.devolucaoFinalizada === true);
    conferir('boleto aberto cancelado', dev1.cobrancasCanceladas === 1, dev1.cobrancasCanceladas);
    r = await chamar('POST', `/api/notas-fiscais/emitir-devolucao/${dev1.id}`, E);
    conferir('NF falha (sem rede/SEFAZ no teste): 400', r.status === 400, r.body);
    const dv = await prisma.devolucao.findUnique({ where: { id: dev1.id } });
    conferir('falha da NF mantém devolução ATIVA e estoque', dv.status === 'ATIVA' && await estoque(ctx.prodA) === a0 + 5, dv.status);
    r = await devolver(E, p1);
    conferir('2º clique: 400 e estoque igual', r.status === 400 && await estoque(ctx.prodA) === a0 + 5, r.body);
    r = await elegib(E, p1);
    conferir('elegibilidade depois: pode=false', r.body.pode === false, r.body.motivo);

    secao('Bloqueios depois da devolução');
    r = await chamar('PUT', `/api/pedidos/${p1.id}/cancelar`, E, { motivo: 'x' });
    conferir('cancelar bloqueado', r.status === 400 && /devolu/i.test(r.body.error), r.body);
    r = await chamar('DELETE', `/api/pedidos/${p1.id}`, E);
    conferir('excluir bloqueado', r.status === 400 && /devolu/i.test(r.body.error), r.body);
    r = await chamar('POST', `/api/notas-fiscais/emitir/${p1.id}`, E);
    conferir('emitir NF de VENDA bloqueado', r.status === 400 && /devolvido/i.test(r.body.error), r.body);
    r = await chamar('POST', '/api/embarques', E, { dataSaida: HOJE, responsavelId: ctx.motorista.id, pedidosIds: [p1.id] });
    conferir('não entra em carga', r.status === 400, r.body.error);
    conferir('estoque não mudou com as tentativas', await estoque(ctx.prodA) === a0 + 5);

    secao('Entregue sem carga não volta para carga (defeito 7)');
    const pBal = await criarPedido(ctx, { statusEntrega: 'ENTREGUE', dataEntrega: new Date() });
    const pLivre = await criarPedido(ctx);
    r = await chamar('POST', '/api/embarques', E, { dataSaida: HOJE, responsavelId: ctx.motorista.id, pedidosIds: [pBal.id] });
    conferir('entregue sem carga recusado', r.status === 400 && /já entregue/.test(r.body.error), r.body.error);
    r = await chamar('POST', `/api/embarques/${ctx.embarque.id}/pedidos`, E, { pedidosIds: [pBal.id] });
    conferir('adicionar em carga existente também recusado', r.status === 400, r.body.error);
    r = await chamar('GET', '/api/embarques/pedidos-disponiveis', E);
    const lista = JSON.stringify(r.body);
    conferir('lista de disponíveis: tem o pendente, não tem o entregue nem o devolvido', r.status === 200 && lista.includes(pLivre.id) && !lista.includes(pBal.id) && !lista.includes(p1.id), r.status);
    conferir('entregue continua ENTREGUE', (await prisma.pedido.findUnique({ where: { id: pBal.id } })).statusEntrega === 'ENTREGUE');

    secao('Em carga com entrega pendente');
    const p2 = await criarPedido(ctx, { embarqueId: ctx.embarque.id });
    r = await elegib(E, p2);
    conferir('bloqueado com motivo', r.body.pode === false && /carga/.test(r.body.motivo), r.body.motivo);
    r = await devolver(E, p2);
    conferir('POST recusado: 400', r.status === 400, r.body);

    secao('Entregue pelo motorista: dinheiro sem baixa bloqueia; depois da baixa libera; Caixa não muda');
    const p3 = await criarPedido(ctx, { embarqueId: ctx.embarque.id, statusEntrega: 'ENTREGUE', dataEntrega: meioDiaUTC(HOJE), pagamentos: [['Dinheiro', 100]] });
    r = await elegib(E, p3);
    conferir('sem baixa: pode=false', r.body.pode === false && /baixa no Caixa/.test(r.body.motivo), r.body.motivo);
    r = await devolver(E, p3, [{ produtoId: ctx.prodA.id, quantidade: 1 }]);
    conferir('POST sem baixa: 400', r.status === 400, r.body);
    r = await chamar('POST', '/api/caixa/quitar-ca', E, { pedidoIds: [p3.id], dataPagamento: HOJE });
    conferir('baixa pelo Caixa (rota real)', r.status === 200 && (await titulo(p3)).status === 'QUITADO', r.body.resultados?.map(x => `${x.status}:${x.valor ?? x.erro}`) || r.body);
    const resumo = () => chamar('GET', `/api/caixa/resumo?data=${HOJE}&vendedorId=${ctx.motorista.id}`, E);
    const antes = await resumo();
    r = await elegib(E, p3);
    conferir('com baixa: pode, parcial liberada, aviso de crédito', r.body.pode && r.body.somenteTotal === false && r.body.entregue === true && r.body.avisos.some(a => a.tipo === 'CREDITO'), r.body.avisos.map(a => a.tipo));
    const a1 = await estoque(ctx.prodA);
    r = await devolver(E, p3, [{ produtoId: ctx.prodA.id, quantidade: 1 }]);
    conferir('parcial entregue: 201, crédito 20 (título já pago — defeito 2)', r.status === 201 && r.body.escopo === 'PARCIAL' && r.body.creditoAoCliente === 20, { escopo: r.body.escopo, credito: r.body.creditoAoCliente, erro: r.body.error });
    c = await titulo(p3);
    conferir('pedido antigo/novo: sem desconto em dobro; título segue QUITADO', c.status === 'QUITADO' && Number(c.parcelas[0].valorDescontoTotal) === 0, resumoTitulo(c));
    conferir('estoque +1', await estoque(ctx.prodA) === a1 + 1);
    const depois = await resumo();
    const campos = (x) => ({ valorAPrestar: x.body.totais?.valorAPrestar ?? x.body.valorAPrestar, faltas: x.body.faltasDevolucao, devNaoFeitas: x.body.pendencias?.devolucoesNaoFeitas, confPend: x.body.pendencias?.conferenciaDevolucaoPendente });
    conferir('Caixa: valor a prestar igual, sem falta e sem conferência pendente', antes.status === 200 && JSON.stringify(campos(antes)) === JSON.stringify(campos(depois)) && !campos(depois).faltas && !campos(depois).confPend, { antes: campos(antes), depois: campos(depois) });
    const conf = await chamar('GET', `/api/caixa/conferencia-devolucao?data=${HOJE}&vendedorId=${ctx.motorista.id}`, E);
    conferir('motorista não tem mercadoria a prestar conta', conf.body.temDevolucoes === false, { temDevolucoes: conf.body.temDevolucoes });

    secao('Título com 1 parcela paga e 1 aberta (defeito 2) + reversão');
    const p4 = await criarPedido(ctx, { statusEntrega: 'ENTREGUE', dataEntrega: new Date(), parcelas: [{ valor: 50, pago: 50 }, { valor: 50 }] });
    r = await devolver(E, p4, [{ produtoId: ctx.prodA.id, quantidade: 3.5 }]);
    conferir('devolve 70: parcela aberta zera e 20 viram crédito', r.status === 201 && r.body.creditoAoCliente === 20, { credito: r.body.creditoAoCliente, erro: r.body.error });
    conferir('observação avisa o crédito', /CRÉDITO A DEVOLVER AO CLIENTE: R\$ 20\.00/.test(r.body.observacao || ''), r.body.observacao?.slice(0, 80));
    c = await titulo(p4);
    conferir('parcela paga intacta, aberta 0', Number(c.parcelas[0].valor) === 50 && Number(c.parcelas[1].valor) === 0, resumoTitulo(c));
    const a2 = await estoque(ctx.prodA);
    const rev4 = r.body.id;
    const [x1, x2] = await Promise.all([chamar('POST', `/api/devolucoes/${rev4}/reverter`, E, {}), chamar('POST', `/api/devolucoes/${rev4}/reverter`, E, {})]);
    conferir('reverter duas vezes ao mesmo tempo: uma só passa', [x1.status, x2.status].sort().join() === '200,400', [x1.status, x2.status]);
    conferir('estoque debitado uma vez', await estoque(ctx.prodA) === a2 - 3.5, await estoque(ctx.prodA) - a2);
    conferir('resposta avisa que boleto/PIX não é recriado', /não é recriado/.test((x1.body.aviso || x2.body.aviso || '')));
    c = await titulo(p4);
    conferir('revertido: PARCIAL, 50+50', c.status === 'PARCIAL' && Number(c.valorTotal) === 100, resumoTitulo(c));

    secao('Título todo pago: reverter volta QUITADO (defeito 4)');
    const p5 = await criarPedido(ctx, { statusEntrega: 'ENTREGUE', dataEntrega: new Date(), parcelas: [{ valor: 100, pago: 100 }] });
    r = await devolver(E, p5);
    conferir('total entregue e pago: crédito 100', r.status === 201 && r.body.creditoAoCliente === 100, r.body.creditoAoCliente ?? r.body);
    await chamar('POST', `/api/devolucoes/${r.body.id}/reverter`, E, {});
    c = await titulo(p5);
    conferir('revertido volta QUITADO', c.status === 'QUITADO', resumoTitulo(c));

    secao('Dois cliques simultâneos (defeito 5)');
    const p6 = await criarPedido(ctx);
    const a3 = await estoque(ctx.prodA);
    const dois = await Promise.all([devolver(E, p6), devolver(E, p6)]);
    conferir('um 201 e um 400', dois.map(x => x.status).sort().join() === '201,400', dois.map(x => `${x.status} ${x.body.error || ''}`));
    conferir('uma devolução só e estoque +5 uma vez', await prisma.devolucao.count({ where: { pedidoOriginalId: p6.id } }) === 1 && await estoque(ctx.prodA) === a3 + 5);

    secao('PIX do QR da entrega sem parcela (defeito 3)');
    const p7 = await criarPedido(ctx);
    await prisma.cobrancaAsaas.create({ data: { asaasPaymentId: `${MARCA}-qr1-${p7.id}`, status: 'RECEBIDO', valor: 40, valorRecebido: 40, clienteId: ctx.cliente.UUID, pedidoId: p7.id, ambiente: asaas.AMBIENTE } });
    const qrAberto = await prisma.cobrancaAsaas.create({ data: { asaasPaymentId: `${MARCA}-qr2-${p7.id}`, status: 'PENDENTE', valor: 60, clienteId: ctx.cliente.UUID, pedidoId: p7.id, ambiente: asaas.AMBIENTE } });
    r = await elegib(E, p7);
    conferir('avisos de crédito e cobrança', ['CREDITO', 'COBRANCA'].every(t => r.body.avisos.some(a => a.tipo === t)), r.body.avisos.map(a => a.texto));
    r = await devolver(E, p7);
    conferir('crédito inclui o PIX recebido (40)', r.body.creditoAoCliente === 40, r.body.creditoAoCliente ?? r.body);
    conferir('QR aberto cancelado', (await prisma.cobrancaAsaas.findUnique({ where: { id: qrAberto.id } })).status === 'CANCELADO' && r.body.cobrancasCanceladas === 1, r.body.cobrancasCanceladas);
    const p8 = await criarPedido(ctx, { statusEntrega: 'ENTREGUE', dataEntrega: new Date(), parcelas: [{ valor: 100, pago: 40, forma: 'PIX Asaas' }] });
    await prisma.cobrancaAsaas.create({ data: { asaasPaymentId: `${MARCA}-qr3-${p8.id}`, status: 'RECEBIDO', valor: 40, valorRecebido: 40, clienteId: ctx.cliente.UUID, pedidoId: p8.id, ambiente: asaas.AMBIENTE } });
    r = await devolver(E, p8);
    conferir('PIX já lançado no título não conta em dobro (crédito 40)', r.body.creditoAoCliente === 40, r.body.creditoAoCliente ?? r.body);

    secao('Aguardando conciliação');
    const p9 = await criarPedido(ctx, { statusEntrega: 'ENTREGUE', dataEntrega: new Date() });
    await prisma.contaReceber.update({ where: { pedidoId: p9.id }, data: { aguardandoConciliacao: true } });
    r = await elegib(E, p9);
    conferir('caminho novo bloqueado', r.body.pode === false && /Concilia/.test(r.body.motivo), r.body.motivo);
    r = await devolver(E, p9);
    conferir('POST: 400', r.status === 400, r.body.error);

    secao('Delivery marcado Entregue (sem statusEntrega)');
    const p10 = await criarPedido(ctx);
    await prisma.deliveryStatus.create({ data: { pedidoId: p10.id, etapa: 'ENTREGUE' } });
    r = await elegib(E, p10);
    conferir('conta como entregue: parcial permitida', r.body.entregue === true && r.body.somenteTotal === false, { entregue: r.body.entregue, somenteTotal: r.body.somenteTotal });
    r = await devolver(E, p10, [{ produtoId: ctx.prodA.id, quantidade: 1 }]);
    conferir('parcial: 201, título 80', r.status === 201 && Number((await titulo(p10)).valorTotal) === 80, resumoTitulo(await titulo(p10)));

    secao('Pedido especial');
    const pe = await criarPedido(ctx, { especial: true });
    r = await chamar('GET', `/api/pedidos/${pe.id}/nota-fiscal`, E);
    conferir('DANFE especial: mensagem nova (400)', r.status === 400 && r.body.error === 'Pedido especial não tem nota fiscal.', r.body);
    r = await chamar('POST', '/api/devolucoes/conta-azul', E, { pedidoId: pe.id, itens: todos(pe), motivo: 'x' }, { form: true });
    conferir('especial pela rota com nota: 400', r.status === 400, r.body.error);
    r = await elegib(E, pe);
    conferir('especial: não gera nota', r.body.geraNota === false && r.body.pode, r.body.avisos.find(a => a.tipo === 'NOTA')?.texto);
    r = await devolver(E, pe);
    conferir('especial devolvido: 201 ESPECIAL', r.status === 201 && r.body.tipo === 'ESPECIAL', r.body.error || r.body.tipo);
    r = await chamar('POST', `/api/notas-fiscais/emitir-devolucao/${r.body.id}`, E);
    conferir('especial nunca emite NF', r.status === 400 && /especial/i.test(r.body.error), r.body.error);
    r = await chamar('PUT', `/api/pedidos/${pe.id}/reverter-especial`, E, {});
    conferir('reverter especial bloqueado', r.status === 400 && /devolu/i.test(r.body.error), r.body.error);
    r = await chamar('POST', `/api/pedidos/${pe.id}/converter-especial`, E, {});
    conferir('converter especial bloqueado (409)', r.status === 409 && /devolvido/i.test(r.body.error), r.body.error);
    const conv = await require('../services/pedidoConversaoService').converterPorPedidoId(pe.id);
    conferir('conversão automática também bloqueada', conv.convertido === false && conv.bloqueado === true, conv);
    conferir('continua especial', (await prisma.pedido.findUnique({ where: { id: pe.id } })).especial === true);

    secao('Bonificação sem nota');
    const bn = await criarPedido(ctx, { bonificacao: true, itens: [[ctx.prodB, 2, 10]] });
    r = await elegib(E, bn);
    conferir('BN sem NF autorizada: geraNota false', r.body.pode && r.body.geraNota === false, r.body.avisos.find(a => a.tipo === 'NOTA')?.texto);
    r = await devolver(E, bn);
    conferir('BN devolvida: 201', r.status === 201, r.body.error);
    r = await chamar('PUT', `/api/pedidos/${bn.id}/reverter-bonificacao`, E, {});
    conferir('reverter bonificação bloqueado', r.status === 400 && /devolu/i.test(r.body.error), r.body.error);

    secao('DANFE de pedido sem nota (Fase 0)');
    const ps = await criarPedido(ctx, { nfeChave: null });
    r = await chamar('GET', `/api/pedidos/${ps.id}/danfe`, E);
    conferir('sem nota', r.status === 400 && r.body.error === 'Este pedido ainda não tem nota fiscal emitida.', r.body);
    r = await elegib(E, ps);
    conferir('normal sem chave: geraNota false com aviso', r.body.geraNota === false && /sem nota/.test(r.body.avisos.find(a => a.tipo === 'NOTA')?.texto), r.body.avisos.find(a => a.tipo === 'NOTA')?.texto);
    const ref = `nf-${focus.ambiente() === 'producao' ? 'p' : 'h'}-${ps.id}`;
    await prisma.notaFiscalApp.create({ data: { ref, ambiente: focus.ambiente(), pedidoId: ps.id, status: 'PROCESSANDO' } });
    r = await chamar('GET', `/api/pedidos/${ps.id}/danfe`, E);
    conferir('processando', r.status === 400 && /em processamento na SEFAZ/.test(r.body.error), r.body.error);
    await prisma.notaFiscalApp.update({ where: { ref }, data: { status: 'ERRO', mensagemSefaz: 'Rejeição 539: duplicidade' } });
    r = await chamar('GET', `/api/pedidos/${ps.id}/danfe`, E);
    conferir('rejeitada com motivo', r.status === 400 && /rejeitada: Rejeição 539/.test(r.body.error), r.body.error);

    secao('Kit Festa antes da entrega');
    const pk = await criarPedido(ctx, { canalOrigem: 'KIT_FESTA' });
    const kc = await prisma.kitFestaCliente.create({ data: { cpf: `99${Date.now()}`.slice(0, 11), nome: `${MARCA} kit` } });
    ids.kitClientes.push(kc.id);
    const kit = await prisma.kitFestaPedido.create({ data: { kitFestaClienteId: kc.id, nomeCliente: MARCA, cpfCliente: kc.cpf, modo: 'retirada', data: meioDiaUTC(HOJE), horario: '15:00', subtotal: 100, total: 100, totalCaixas: 1, status: 'CONVERTIDO', pedidoId: pk.id } });
    ids.kits.push(kit.id);
    chamadas.gcal.length = 0;
    r = await devolver(E, pk);
    let kp = await prisma.kitFestaPedido.findUnique({ where: { id: kit.id } });
    conferir('reserva CANCELADO e agenda avisada', r.status === 201 && kp.status === 'CANCELADO' && chamadas.gcal.some(g => g[1] === kit.id), { kit: kp.status, obs: r.body.observacao });
    await prisma.pedido.update({ where: { id: pk.id }, data: { baixaCaRealizada: true } });
    await require('../services/kitFestaService').sincronizarPagamentos();
    kp = await prisma.kitFestaPedido.findUnique({ where: { id: kit.id } });
    conferir('reserva cancelada não vira paga (sem crédito de indicação)', kp.pago === false, kp.pago);
    await prisma.pedido.update({ where: { id: pk.id }, data: { baixaCaRealizada: false } });
    await chamar('POST', `/api/devolucoes/${r.body.id}/reverter`, E, {});
    kp = await prisma.kitFestaPedido.findUnique({ where: { id: kit.id } });
    conferir('reverter devolve a reserva para CONVERTIDO', kp.status === 'CONVERTIDO', kp.status);

    secao('Pedido era Conta Azul: sem desconto em dobro (defeito 1)');
    const pca = await criarPedido(ctx, { idVendaContaAzul: `${MARCA}-ca`, statusEntrega: 'ENTREGUE_PARCIAL', dataEntrega: new Date() });
    r = await devolver(ctx.caixa, pca, [{ produtoId: ctx.prodA.id, quantidade: 1 }]);
    c = await titulo(pca);
    conferir('à vista: processada, parcela 80, sem desconto extra', r.status === 201 && r.body.processadoCA === true && Number(c.parcelas[0].valor) === 80 && Number(c.parcelas[0].valorDescontoTotal) === 0 && c.parcelas[0].pagamentos.length === 0, { processadoCA: r.body.processadoCA, aviso: r.body.avisoCA, ...resumoTitulo(c) });
    const pcb = await criarPedido(ctx, { idVendaContaAzul: `${MARCA}-cab`, nomeCondicaoPagamento: 'Boleto 7 dias', statusEntrega: 'ENTREGUE_PARCIAL', dataEntrega: new Date() });
    r = await devolver(ctx.caixa, pcb, [{ produtoId: ctx.prodA.id, quantidade: 1 }]);
    const w = await chamar('POST', `/api/devolucoes/${r.body.id}/processar-ca`, ctx.caixa, { etapa: 'aplicar-desconto' });
    c = await titulo(pcb);
    conferir('boleto pelo assistente: concluído sem aplicar de novo', w.status === 200 && w.body.etapa === 'concluido' && Number(c.parcelas[0].valor) === 80 && Number(c.parcelas[0].valorDescontoTotal) === 0, { resp: w.body, ...resumoTitulo(c) });

    secao('Fluxo antigo do Caixa (PARCIAL/DEVOLVIDO) continua igual');
    const pc1 = await criarPedido(ctx, { embarqueId: ctx.embarque.id, statusEntrega: 'ENTREGUE_PARCIAL', dataEntrega: meioDiaUTC(HOJE), pagamentos: [['Dinheiro', 80]], vendedor: ctx.proprio });
    r = await devolver(ctx.caixa, pc1, [{ produtoId: ctx.prodA.id, quantidade: 1 }]);
    conferir('só Pode_Fazer_Devolucao, com dinheiro sem baixa: 201 como antes', r.status === 201 && r.body.escopo === 'PARCIAL', r.body.error || r.body.escopo);
    const pc2 = await criarPedido(ctx, { embarqueId: ctx.embarque.id, statusEntrega: 'DEVOLVIDO', dataEntrega: meioDiaUTC(HOJE) });
    r = await devolver(ctx.caixa, pc2, [{ produtoId: ctx.prodA.id, quantidade: 2 }]);
    conferir('DEVOLVIDO pelo Caixa aceita o que foi enviado (inalterado)', r.status === 201 && r.body.escopo === 'PARCIAL', r.body.error || r.body.escopo);
    r = await devolver(ctx.caixa, pc2);
    conferir('2ª devolução continua recusada', r.status === 400 && /já possui/.test(r.body.error), r.body.error);

    secao('Parcelas: distribuição do que se abate');
    const q1 = await criarPedido(ctx, { statusEntrega: 'ENTREGUE', dataEntrega: new Date(), itens: [[ctx.prodA, 99, 1]], parcelas: [{ valor: 33, pago: 33 }, { valor: 33 }, { valor: 33 }] });
    r = await devolver(E, q1, [{ produtoId: ctx.prodA.id, quantidade: 60 }]);
    c = await titulo(q1);
    conferir('3x33 (1 paga), devolve 60: sobra 6 em aberto, sem crédito, conta 39', r.body.creditoAoCliente === 0 && Number(c.valorTotal) === 39, resumoTitulo(c));
    const q2 = await criarPedido(ctx, { statusEntrega: 'ENTREGUE', dataEntrega: new Date(), itens: [[ctx.prodA, 108, 1]], parcelas: [{ valor: 108, pago: 50 }] });
    r = await devolver(E, q2, [{ produtoId: ctx.prodA.id, quantidade: 63 }]);
    c = await titulo(q2);
    conferir('108 com 50 pagos, devolve 63: parcela 50, crédito 5 (igual a antes)', r.body.creditoAoCliente === 5 && Number(c.valorTotal) === 50 && c.status === 'QUITADO', { credito: r.body.creditoAoCliente, ...resumoTitulo(c) });
    const q3 = await criarPedido(ctx, { statusEntrega: 'ENTREGUE', dataEntrega: new Date(), parcelas: [{ valor: 50 }, { valor: 50 }] });
    r = await devolver(E, q3, [{ produtoId: ctx.prodA.id, quantidade: 1 }]);
    c = await titulo(q3);
    conferir('sem nada pago: redução proporcional 40+40, sem crédito', r.body.creditoAoCliente === 0 && c.parcelas.map(x => Number(x.valor)).join() === '40,40', resumoTitulo(c));

    secao('Especial entregue: sem baixa bloqueia, baixa parcial do Caixa libera, parcial converte como antes');
    const es = await criarPedido(ctx, { especial: true, embarqueId: ctx.embarque.id, statusEntrega: 'ENTREGUE', dataEntrega: meioDiaUTC(HOJE), pagamentos: [['À vista - Dinheiro', 60]] });
    r = await elegib(E, es);
    conferir('sem baixa: bloqueado', r.body.pode === false && /R\$ 60,00/.test(r.body.motivo), r.body.motivo);
    r = await chamar('POST', '/api/caixa/quitar-ca', E, { pedidoIds: [es.id], dataPagamento: HOJE });
    conferir('baixa parcial no Caixa (60 de 100)', (await titulo(es)).status === 'PARCIAL', r.body.resultados?.map(x => `${x.status}:${x.valor ?? x.erro}`) || r.body);
    r = await devolver(E, es, [{ produtoId: ctx.prodA.id, quantidade: 1 }]);
    conferir('depois da baixa devolve parcial', r.status === 201 && r.body.escopo === 'PARCIAL', r.body.error || resumoTitulo(await titulo(es)));
    const es2 = await criarPedido(ctx, { especial: true, statusEntrega: 'ENTREGUE', dataEntrega: new Date(), nomeCondicaoPagamento: 'Condição de teste' });
    await devolver(E, es2, [{ produtoId: ctx.prodA.id, quantidade: 1 }]);
    r = await chamar('POST', `/api/pedidos/${es2.id}/converter-especial`, E, {});
    conferir('especial entregue com devolução PARCIAL continua convertendo (regra antiga)', r.status === 200, r.body.message || r.body.error);

    secao('Emissão da NF de venda continua liberada quando houve só devolução parcial / no fluxo do Caixa');
    const nv1 = await criarPedido(ctx, { statusEntrega: 'ENTREGUE_PARCIAL', dataEntrega: new Date(), nfeChave: null });
    await devolver(ctx.caixa, nv1, [{ produtoId: ctx.prodA.id, quantidade: 1 }]);
    r = await chamar('POST', `/api/notas-fiscais/emitir/${nv1.id}`, E);
    conferir('PARCIAL: não cai na trava de devolvido', !/devolvido por inteiro/.test(r.body.error || ''), r.body.error?.slice(0, 90));
    const nv2 = await criarPedido(ctx, { statusEntrega: 'DEVOLVIDO', dataEntrega: new Date(), nfeChave: null });
    await devolver(ctx.caixa, nv2);
    r = await chamar('POST', `/api/notas-fiscais/emitir/${nv2.id}`, E);
    conferir('DEVOLVIDO pelo motorista: não cai na trava nova', !/devolvido por inteiro/.test(r.body.error || ''), r.body.error?.slice(0, 90));

    secao('Flex: devolução total antes da entrega sai da conta');
    const vf = await criarVendedor('Flex', {});
    const flex = require('../services/flexService');
    const pf = await criarPedido(ctx, { vendedor: vf });
    const f0 = await flex.calcularFlexDinamico(vf.id);
    await devolver(E, pf);
    const f1 = await flex.calcularFlexDinamico(vf.id);
    const fb = (await flex.calcularFlexBulk([vf.id])).get(vf.id);
    conferir('vendas do flex: 100 -> 0 (individual e em lote)', f0.vendasLiquidas === 100 && f1.vendasLiquidas === 0 && fb.vendasLiquidas === 0, { antes: f0.vendasLiquidas, depois: f1.vendasLiquidas, lote: fb.vendasLiquidas });

    secao('API da IA (curl): emAberto');
    const curl = (rota, corpo) => new Promise((resolve, reject) => execFile('curl', ['-s', '-X', 'POST', `${base}/api/ia-consulta/v1${rota}`, '-H', 'x-ia-api-key: chave-teste-local', '-H', 'Content-Type: application/json', '-d', JSON.stringify(corpo)], (e, out) => e ? reject(e) : resolve(JSON.parse(out))));
    const h = await curl('/cliente/historico-pedidos', { telefone: '5547900011223', limite: 30 });
    const doDevolvido = h.dados?.pedidos?.find(x => x.id === p1.id);
    const doLivre = h.dados?.pedidos?.find(x => x.id === pLivre.id);
    console.log('  curl historico-pedidos (devolvido):', JSON.stringify(doDevolvido));
    conferir('devolvido: emAberto=false; pendente normal: true', doDevolvido?.emAberto === false && doLivre?.emAberto === true, { devolvido: doDevolvido?.emAberto, livre: doLivre?.emAberto });
    const rec = await curl('/cliente/reconhecer-telefone', { telefone: '5547900011223' });
    const abertos = (rec.dados?.pedidosEmAberto || []).map(x => x.id);
    conferir('reconhecer-telefone: devolvido fora de pedidosEmAberto', rec.dados?.reconhecido === true && !abertos.includes(p1.id) && abertos.length > 0, { abertos: abertos.length });
}

// Rodada 2 (QA + revisor)
async function testarRodada2(ctx) {
    const E = ctx.escritorio;
    const parc = async (p) => (await titulo(p)).parcelas[0];
    const linha = (x) => ({ status: x.status, valor: Number(x.valor), pago: Number(x.valorPago || 0), desc: Number(x.valorDescontoTotal) });
    const igual = (x, esperado) => JSON.stringify(linha(x)) === JSON.stringify(esperado);
    const semCredito = (r) => r.status === 201 && r.body.creditoAoCliente === 0 && !/CRÉDITO A DEVOLVER/.test(r.body.observacao || '');
    const parcialCaixa = (pagamentos) => criarPedido(ctx, {
        itens: [[ctx.prodA, 10, 10]], embarqueId: ctx.embarque.id, statusEntrega: 'ENTREGUE_PARCIAL',
        dataEntrega: meioDiaUTC(HOJE), pagamentos
    });
    const baixar = (p) => chamar('POST', '/api/caixa/quitar-ca', E, { pedidoIds: [p.id], dataPagamento: HOJE });
    const dev = (p, qtd) => devolver(ctx.caixa, p, [{ produtoId: ctx.prodA.id, quantidade: qtd }]);
    const banco = await prisma.contaFinanceira.findFirst({ select: { id: true } });
    const conciliar = async (p) => {
        const pendentes = (await parc(p)).pagamentos.filter(l => !l.estornado && l.confirmado === false);
        for (const l of pendentes) {
            await require('../services/conciliacaoBancariaService').corrigirContaBaixa({ tipo: 'RECEBER', pagamentoId: l.id, novaContaId: banco.id, userId: E.id });
        }
        return pendentes.length;
    };

    secao('R2-1 Crédito: baixa do Caixa ANTES de registrar a devolução (R$100, recebeu 70)');
    const a = await parcialCaixa([['Dinheiro', 70]]);
    await baixar(a);
    conferir('preparo: 70 pagos + 30 de desconto (origem DEVOLUCAO)', igual(await parc(a), { status: 'PAGO', valor: 100, pago: 70, desc: 30 }), linha(await parc(a)));
    let r = await dev(a, 3);
    conferir('sem crédito falso', semCredito(r), { credito: r.body.creditoAoCliente, erro: r.body.error });
    conferir('título intacto', igual(await parc(a), { status: 'PAGO', valor: 100, pago: 70, desc: 30 }), linha(await parc(a)));
    conferir('observação diz que já tinha sido abatido', /já tinham sido abatidos/.test(r.body.observacao || ''), r.body.observacao);
    const a2p = await parcialCaixa([['Dinheiro', 70]]);
    await baixar(a2p);
    r = await dev(a2p, 4);
    conferir('devolveu 40 com 30 já abatidos: crédito só dos 10', r.status === 201 && r.body.creditoAoCliente === 10, r.body.creditoAoCliente ?? r.body);
    const a3p = await parcialCaixa([['Dinheiro', 70]]);
    await baixar(a3p);
    r = await dev(a3p, 10);
    conferir('devolução TOTAL depois da baixa: crédito = dinheiro pago (70), não 100', r.status === 201 && r.body.escopo === 'TOTAL' && r.body.creditoAoCliente === 70, r.body.creditoAoCliente ?? r.body);

    // Baixa antiga (07/2026): o desconto da devolução foi gravado sem `origem`
    const a4 = await parcialCaixa([['Dinheiro', 70]]);
    await baixar(a4);
    await prisma.pagamentoParcela.updateMany({ where: { parcelaId: (await parc(a4)).id, origem: 'DEVOLUCAO' }, data: { origem: null } });
    r = await dev(a4, 3);
    conferir('baixa antiga sem origem (só o texto do sistema): sem crédito falso', semCredito(r), r.body.creditoAoCliente ?? r.body);
    // Desconto comercial não é dinheiro: não vira crédito
    const a5 = await criarPedido(ctx, { statusEntrega: 'ENTREGUE', dataEntrega: new Date() });
    const pa5 = await parc(a5);
    await prisma.parcela.update({ where: { id: pa5.id }, data: { valorDescontoTotal: 100, status: 'PAGO' } });
    await prisma.pagamentoParcela.create({ data: { parcelaId: pa5.id, valorDesconto: 100, motivoDesconto: 'Cortesia', dataPagamento: new Date(), origem: 'MANUAL', registradoPorId: E.id } });
    r = await devolver(E, a5, [{ produtoId: ctx.prodA.id, quantidade: 1 }]);
    conferir('título 100% desconto, nada pago: crédito 0', r.status === 201 && r.body.creditoAoCliente === 0, r.body.creditoAoCliente ?? r.body);

    secao('R2-1 Crédito: devolução ANTES da baixa do Caixa');
    const b = await parcialCaixa([['Dinheiro', 70]]);
    r = await dev(b, 3);
    conferir('sem crédito', semCredito(r), r.body.creditoAoCliente ?? r.body);
    await baixar(b);
    conferir('baixa depois: 70 de 70, sem desconto', igual(await parc(b), { status: 'PAGO', valor: 70, pago: 70, desc: 0 }), linha(await parc(b)));

    secao('R2-1 Crédito: Pix aguardando no meio');
    const c1 = await parcialCaixa([['Pix', 70]]);
    await baixar(c1);
    r = await dev(c1, 3);
    conferir('baixa→devolução com Pix: sem crédito, sem alerta', semCredito(r) && r.body.alertas.length === 0, { credito: r.body.creditoAoCliente, alertas: r.body.alertas, erro: r.body.error });
    conferir('desconto não é aplicado 2×', igual(await parc(c1), { status: 'PARCIAL', valor: 100, pago: 0, desc: 30 }), linha(await parc(c1)));
    conferir('conciliação confirma e fecha exato', await conciliar(c1) === 1 && igual(await parc(c1), { status: 'PAGO', valor: 100, pago: 70, desc: 30 }), linha(await parc(c1)));
    const c2 = await parcialCaixa([['Pix', 70]]);
    r = await dev(c2, 3);
    await baixar(c2);
    await conciliar(c2);
    conferir('devolução→baixa→conciliação: 70 de 70', semCredito(r) && igual(await parc(c2), { status: 'PAGO', valor: 70, pago: 70, desc: 0 }), linha(await parc(c2)));
    const c3 = await parcialCaixa([['Pix', 70]]);
    await baixar(c3);
    r = await dev(c3, 4);
    conferir('devolve 40 com 70 a caminho: sem crédito agora, alerta dos 10', r.status === 201 && r.body.creditoAoCliente === 0 && r.body.alertas.some(t => /R\$\s10,00 em Pix\/cartão/.test(t)), { alertas: r.body.alertas, parcela: linha(await parc(c3)) });

    secao('R2-1 Parcela PARCIAL: 50 pago + 30 desconto + 20 aguardando');
    const d1 = await parcialCaixa([['Dinheiro', 50], ['Pix', 20]]);
    await baixar(d1);
    conferir('preparo', igual(await parc(d1), { status: 'PARCIAL', valor: 100, pago: 50, desc: 30 }), linha(await parc(d1)));
    r = await dev(d1, 3);
    conferir('sem crédito e parcela intacta', semCredito(r) && igual(await parc(d1), { status: 'PARCIAL', valor: 100, pago: 50, desc: 30 }), { credito: r.body.creditoAoCliente, ...linha(await parc(d1)) });
    await conciliar(d1);
    conferir('Pix confirmado: PAGO 70+30', igual(await parc(d1), { status: 'PAGO', valor: 100, pago: 70, desc: 30 }), linha(await parc(d1)));
    const d2 = await parcialCaixa([['Dinheiro', 50], ['Pix', 20]]);
    r = await dev(d2, 3);
    await baixar(d2);
    await conciliar(d2);
    conferir('ordem inversa: PAGO 70 de 70, sem crédito', semCredito(r) && igual(await parc(d2), { status: 'PAGO', valor: 70, pago: 70, desc: 0 }), linha(await parc(d2)));

    secao('R2-2 Produto em duas linhas');
    const duasLinhas = async (extra = {}) => {
        const p = await criarPedido(ctx, { statusEntrega: 'ENTREGUE', dataEntrega: new Date(), itens: [[ctx.prodA, 2, 20], [ctx.prodA, 3, 18], [ctx.prodB, 1, 10]], nfeChave: null, ...extra });
        const [l1, l2] = [2, 3].map(q => p.itens.find(i => i.produtoId === ctx.prodA.id && Number(i.quantidade) === q));
        const lb = p.itens.find(i => i.produtoId === ctx.prodB.id);
        return { p, l1, l2, lb };
    };
    const A = ctx.prodA.id;
    let { p, l1, l2, lb } = await duasLinhas();
    let e0 = await estoque(ctx.prodA);
    for (const [nome, itens] of [
        ['itemId acima da linha', [{ itemId: l1.id, produtoId: A, quantidade: 2.5 }]],
        ['itemId repetido somando acima', [{ itemId: l1.id, produtoId: A, quantidade: 2 }, { itemId: l1.id, produtoId: A, quantidade: 1 }]],
        ['sem itemId acima da soma', [{ produtoId: A, quantidade: 6 }]],
        ['sem itemId em duas entradas acima da soma', [{ produtoId: A, quantidade: 3 }, { produtoId: A, quantidade: 3 }]],
        ['itemId de outro produto', [{ itemId: lb.id, produtoId: A, quantidade: 1 }]],
        ['itemId inexistente', [{ itemId: crypto.randomUUID(), produtoId: A, quantidade: 1 }]],
        ['quantidade inválida', [{ produtoId: A, quantidade: 'abc' }]],
        ['quantidade negativa', [{ produtoId: A, quantidade: -1 }]],
    ]) {
        r = await devolver(E, p, itens);
        conferir(`recusa ${nome}`, r.status === 400, r.body.error);
    }
    conferir('recusas não mexeram', await estoque(ctx.prodA) === e0 && Number((await titulo(p)).valorTotal) === 104);

    const emitirCapturando = async (devolucaoId) => {
        const original = focus.emitir;
        let nota = null;
        focus.emitir = async (ref, n) => { nota = n; return { httpStatus: 400, data: { mensagem: 'simulado' } }; };
        const resp = await chamar('POST', `/api/notas-fiscais/emitir-devolucao/${devolucaoId}`, E);
        focus.emitir = original;
        return { resp, itens: (nota?.items || []).map(i => `nItem=${i.numero_item_dfe_referenciado}:q=${i.quantidade_comercial}:v=${i.valor_unitario_comercial}`) };
    };
    const comNotaDeVenda = async (ped, linhas) => {
        const chave = `4226${String(ped.numero).padStart(40, '2')}`;
        await prisma.notaFiscalApp.create({ data: {
            ref: `nf-${focus.ambiente() === 'producao' ? 'p' : 'h'}-${ped.id}`, ambiente: focus.ambiente(), pedidoId: ped.id, status: 'AUTORIZADO', chave, numero: 123,
            payloadEnviado: { items: linhas.map(([prod, q, v], i) => ({ numero_item: i + 1, codigo_produto: prod.codigo, descricao: prod.nome, quantidade_comercial: q, valor_unitario_comercial: v })) }
        } });
    };
    const NOTA = [[ctx.prodA, 2, 20], [ctx.prodA, 3, 18], [ctx.prodB, 1, 10]];
    await comNotaDeVenda(p, NOTA);

    r = await devolver(E, p, [{ itemId: l2.id, produtoId: A, quantidade: 2 }]);
    conferir('2 da 2ª linha: preço DA LINHA (36), PARCIAL', r.status === 201 && r.body.escopo === 'PARCIAL' && Number(r.body.valorTotal) === 36, { valor: r.body.valorTotal, escopo: r.body.escopo, erro: r.body.error });
    conferir('estoque +2', await estoque(ctx.prodA) === e0 + 2, await estoque(ctx.prodA) - e0);
    conferir('título 104 → 68', Number((await titulo(p)).valorTotal) === 68, resumoTitulo(await titulo(p)));
    let nf = await emitirCapturando(r.body.id);
    conferir('NF referencia o item 2 da venda (mesmo preço)', nf.itens.join() === 'nItem=2:q=2:v=18', nf.itens.length ? nf.itens : nf.resp.body);
    await chamar('POST', `/api/devolucoes/${r.body.id}/reverter`, E, {});
    conferir('reversão debita o mesmo', await estoque(ctx.prodA) === e0 && Number((await titulo(p)).valorTotal) === 104);

    ({ p, l1, l2 } = await duasLinhas());
    await comNotaDeVenda(p, NOTA);
    e0 = await estoque(ctx.prodA);
    r = await devolver(E, p, [{ produtoId: A, quantidade: 4 }]);
    conferir('sem itemId, 4 un: distribui 2×20 + 2×18 = 76', r.status === 201 && Number(r.body.valorTotal) === 76 && r.body.escopo === 'PARCIAL' && r.body.itens.map(i => `${Number(i.quantidade)}x${Number(i.valorUnitario)}`).sort().join() === '2x18,2x20', r.body.itens?.map(i => `${i.quantidade}x${i.valorUnitario}`) || r.body);
    conferir('estoque +4', await estoque(ctx.prodA) === e0 + 4);
    nf = await emitirCapturando(r.body.id);
    conferir('NF: cada linha no seu item', nf.itens.sort().join() === 'nItem=1:q=2:v=20,nItem=2:q=2:v=18', nf.itens);

    p = await criarPedido(ctx, { statusEntrega: 'ENTREGUE', dataEntrega: new Date(), itens: [[ctx.prodA, 5, 20], [ctx.prodA, 2, 20]], nfeChave: null });
    [l1, l2] = [5, 2].map(q => p.itens.find(i => Number(i.quantidade) === q));
    await comNotaDeVenda(p, [[ctx.prodA, 5, 20], [ctx.prodA, 2, 20]]);
    r = await devolver(E, p, [{ itemId: l2.id, produtoId: A, quantidade: 2 }, { itemId: l1.id, produtoId: A, quantidade: 5 }]);
    nf = await emitirCapturando(r.body.id);
    conferir('mesmo preço: a linha de 5 não cai no item de 2', r.body.escopo === 'TOTAL' && nf.itens.sort().join() === 'nItem=1:q=5:v=20,nItem=2:q=2:v=20', nf.itens);

    ({ p, l1, l2, lb } = await duasLinhas({ statusEntrega: 'PENDENTE', dataEntrega: null }));
    r = await devolver(E, p, [{ produtoId: A, quantidade: 3 }, { produtoId: ctx.prodB.id, quantidade: 1 }]);
    conferir('não entregue: 3 de 5 não é total', r.status === 400, r.body.error);
    r = await devolver(E, p, [{ itemId: l1.id, produtoId: A, quantidade: 2 }, { itemId: l2.id, produtoId: A, quantidade: 3 }, { itemId: lb.id, produtoId: ctx.prodB.id, quantidade: 1 }]);
    conferir('não entregue: todas as linhas por itemId = TOTAL 104', r.status === 201 && r.body.escopo === 'TOTAL' && Number(r.body.valorTotal) === 104, r.body.error || r.body.valorTotal);

    secao('R2-3 e R2-9 Devolvido antes da entrega: fora do "Sem nota" e sem cobrança nova');
    const s1 = await criarPedido(ctx, { nfeChave: null });
    const s2 = await criarPedido(ctx, { nfeChave: null });
    const fila = async () => (await chamar('GET', '/api/notas-fiscais/fila', E)).body.pedidos?.map(x => x.id) || [];
    const semNota = async () => {
        const r2 = await require('../services/pendenciasService').listarPendencias({ usuario: { id: E.id, permissoes: { admin: true } }, limitePorBloco: 20 });
        const bloco = r2.blocos.find(b => b.chave === 'nfe_emitir');
        return bloco.erro ? 'erro' : bloco.contador;
    };
    const antesContador = await semNota();
    let f = await fila();
    conferir('antes: os dois na fila', f.includes(s1.id) && f.includes(s2.id), f.length);
    r = await devolver(E, s1);
    f = await fila();
    conferir('depois: devolvido sai, o outro fica', r.status === 201 && !f.includes(s1.id) && f.includes(s2.id), { dev: f.includes(s1.id), normal: f.includes(s2.id) });
    const depoisContador = await semNota();
    conferir('contador "NF-e a emitir" da Central de Pendências cai 1', depoisContador === antesContador - 1, { antes: antesContador, depois: depoisContador });
    const asaasRotas = require('../services/asaasService');
    const tentar = async (fn) => { try { await fn(); return 'passou'; } catch (e) { return `${e.statusCode || '-'} ${e.message}`; } };
    let msg = await tentar(() => asaasRotas.criarPixPedido({ pedidoId: s1.id, valor: 10 }));
    conferir('PIX recusado (400)', /^400 .*devolvido por inteiro/.test(msg), msg);
    msg = await tentar(async () => asaasRotas.criarBoletoParcela({ parcelaId: (await parc(s1)).id }));
    conferir('boleto recusado (400)', /^400 .*devolvido por inteiro/.test(msg), msg);
    r = await chamar('POST', '/api/asaas/pix', E, { pedidoId: s1.id });
    conferir('rota POST /asaas/pix: 400', r.status === 400 && /devolvido por inteiro/.test(r.body.error), r.body);
    await prisma.notaFiscalApp.create({ data: { ref: `nf-${focus.ambiente() === 'producao' ? 'p' : 'h'}-${s1.id}`, ambiente: focus.ambiente(), pedidoId: s1.id, status: 'CANCELADO' } });
    conferir('com nota cancelada continua listado (histórico fiscal)', (await fila()).includes(s1.id));

    secao('R2-4 NF de venda em processamento');
    const n1 = await criarPedido(ctx, { nfeChave: null });
    await prisma.notaFiscalApp.create({ data: { ref: `nf-${focus.ambiente() === 'producao' ? 'p' : 'h'}-${n1.id}`, ambiente: focus.ambiente(), pedidoId: n1.id, status: 'PROCESSANDO' } });
    r = await elegib(E, n1);
    conferir('elegibilidade: pode=false', r.body.pode === false && /SEFAZ/.test(r.body.motivo), r.body.motivo);
    r = await devolver(E, n1);
    conferir('POST: 400', r.status === 400 && await prisma.devolucao.count({ where: { pedidoOriginalId: n1.id } }) === 0, r.body.error);

    secao('R2-5 Corrida: devolução registrada entre a checagem e a gravação');
    const comDevolucaoNoMeio = async (pedidoId, fn) => {
        const original = prisma.$transaction;
        prisma.$transaction = async function (...args) {
            prisma.$transaction = original;
            await prisma.pedido.update({ where: { id: pedidoId }, data: { devolucaoFinalizada: true } });
            return original.apply(prisma, args);
        };
        try { return await fn(); } finally { prisma.$transaction = original; }
    };
    const ped = (p) => prisma.pedido.findUnique({ where: { id: p.id } });
    const k1 = await criarPedido(ctx, { nfeChave: null });
    let ek = await estoque(ctx.prodA);
    r = await comDevolucaoNoMeio(k1.id, () => chamar('PUT', `/api/pedidos/${k1.id}/cancelar`, E, { motivo: 'x' }));
    conferir('cancelar: recusado e nada muda', r.status === 400 && /devolução/.test(r.body.error) && (await ped(k1)).cancelado === false && (await titulo(k1)).status === 'ABERTO' && await estoque(ctx.prodA) === ek, r.body.error);
    const k2 = await criarPedido(ctx, { situacaoCA: null, parcelas: [{ valor: 100 }], nfeChave: null });
    r = await comDevolucaoNoMeio(k2.id, () => chamar('DELETE', `/api/pedidos/${k2.id}`, E));
    conferir('excluir: recusado e pedido continua', r.status === 400 && /devolução/.test(r.body.error) && !!(await ped(k2)) && !!(await titulo(k2)), r.body.error);
    const k3 = await criarPedido(ctx);
    r = await comDevolucaoNoMeio(k3.id, () => chamar('POST', `/api/embarques/${ctx.embarque.id}/pedidos`, E, { pedidosIds: [k3.id] }));
    conferir('adicionar na carga: 409 e fica fora', r.status === 409 && (await ped(k3)).embarqueId === null, r.body);
    const k4 = await criarPedido(ctx);
    const k5 = await criarPedido(ctx);
    const cargas = await prisma.embarque.count({ where: { responsavelId: ctx.motorista.id } });
    r = await comDevolucaoNoMeio(k4.id, () => chamar('POST', '/api/embarques', E, { dataSaida: HOJE, responsavelId: ctx.motorista.id, pedidosIds: [k5.id, k4.id] }));
    conferir('criar carga: 409, nenhuma carga criada, lote inteiro fora', r.status === 409 && await prisma.embarque.count({ where: { responsavelId: ctx.motorista.id } }) === cargas && (await ped(k5)).embarqueId === null, r.body);
    r = await chamar('POST', '/api/embarques', E, { dataSaida: HOJE, responsavelId: ctx.motorista.id, pedidosIds: [k5.id] });
    conferir('caminho normal: cria a carga com o pedido (201)', r.status === 201 && (await ped(k5)).embarqueId === r.body.id && !!r.body.responsavel?.nome, { status: r.status, numero: r.body.numero });
    const k6 = await criarPedido(ctx);
    r = await chamar('POST', `/api/embarques/${ctx.embarque.id}/pedidos`, E, { pedidosIds: [k6.id] });
    conferir('caminho normal: adiciona (200)', r.status === 200 && (await ped(k6)).embarqueId === ctx.embarque.id, r.body);
    const k7 = await criarPedido(ctx, { nfeChave: null });
    r = await chamar('PUT', `/api/pedidos/${k7.id}/cancelar`, E, { motivo: 'teste' });
    conferir('caminho normal: cancela (200)', r.status === 200 && (await ped(k7)).cancelado === true && (await titulo(k7)).status === 'CANCELADO', r.body.error || r.status);
    const k8 = await criarPedido(ctx, { situacaoCA: null, nfeChave: null });
    r = await chamar('DELETE', `/api/pedidos/${k8.id}`, E);
    conferir('caminho normal: exclui', r.status < 300 && !(await ped(k8)), r.body.error || r.status);
    const k9 = await criarPedido(ctx, { nfeChave: null });
    const corrida = await Promise.all([devolver(E, k9), chamar('PUT', `/api/pedidos/${k9.id}/cancelar`, E, { motivo: 'corrida' })]);
    const fim = await ped(k9);
    conferir('devolver × cancelar ao mesmo tempo: só um vence', corrida.filter(x => x.status < 300).length === 1 && !(fim.cancelado && fim.devolucaoFinalizada), corrida.map(x => `${x.status} ${x.body.error || ''}`));

    secao('R2-6 Estorno e edição de entrega com devolução');
    const g = await parcialCaixa([['Dinheiro', 70]]);
    r = await dev(g, 3);
    r = await chamar('DELETE', `/api/entregas/${g.id}/estorno`, E);
    conferir('estorno recusado (409)', r.status === 409 && /devolução/.test(r.body.error), r.body.error);
    r = await chamar('PATCH', `/api/entregas/${g.id}/editar`, E, { statusEntrega: 'ENTREGUE' });
    conferir('mudar status recusado (409)', r.status === 409, r.body.error);
    conferir('entrega e pagamentos intactos', (await ped(g)).statusEntrega === 'ENTREGUE_PARCIAL' && await prisma.pedidoPagamentoReal.count({ where: { pedidoId: g.id } }) === 1);
    r = await chamar('PATCH', `/api/entregas/${g.id}/editar`, E, { pagamentos: [{ formaPagamentoNome: 'Dinheiro', valor: 65 }] });
    conferir('corrigir pagamento continua (200)', r.status === 200 && Number((await prisma.pedidoPagamentoReal.findFirst({ where: { pedidoId: g.id } })).valor) === 65, r.body);
    r = await chamar('PATCH', `/api/entregas/${g.id}/editar`, E, { statusEntrega: 'ENTREGUE_PARCIAL', pagamentos: [{ formaPagamentoNome: 'Dinheiro', valor: 70 }] });
    conferir('mesmo status junto do pagamento: 200', r.status === 200, r.body);
    r = await baixar(g);
    conferir('baixa do Caixa segue funcionando', (await parc(g)).status === 'PAGO', linha(await parc(g)));
    const g2 = await parcialCaixa([['Dinheiro', 70]]);
    const rd = await dev(g2, 3);
    await chamar('POST', `/api/devolucoes/${rd.body.id}/reverter`, E, {});
    r = await chamar('DELETE', `/api/entregas/${g2.id}/estorno`, E);
    conferir('com a devolução revertida o estorno volta (204)', r.status === 204 && (await ped(g2)).statusEntrega === 'PENDENTE', r.status);

    secao('R2-8 Alertas na resposta');
    const cobrar = async (pd, sufixo, tipo = 'BOLETO', semParcela = false) => prisma.cobrancaAsaas.create({ data: {
        asaasPaymentId: `${MARCA}-${sufixo}-${pd.id}`, tipo, status: 'PENDENTE', valor: 100, clienteId: ctx.cliente.UUID, pedidoId: pd.id,
        parcelaId: semParcela ? null : (await parc(pd)).id, ambiente: asaas.AMBIENTE } });
    const al1 = await criarPedido(ctx, { statusEntrega: 'ENTREGUE', dataEntrega: new Date() });
    await cobrar(al1, 'FALHA');
    r = await devolver(E, al1, [{ produtoId: A, quantidade: 1 }]);
    conferir('falha no Asaas vira alerta "cancele manualmente"', r.status === 201 && r.body.alertas.length === 1 && /cancele manualmente/.test(r.body.alertas[0]) && /Asaas fora do ar/.test(r.body.alertas[0]), r.body.alertas);
    const al2 = await criarPedido(ctx, { statusEntrega: 'ENTREGUE', dataEntrega: new Date() });
    await cobrar(al2, 'ok');
    r = await devolver(E, al2, [{ produtoId: A, quantidade: 1 }]);
    conferir('boleto cancelado e sobra saldo: alerta de 80', r.body.alertas?.length === 1 && /^Sobram R\$\s80,00 a cobrar: gere um novo boleto\/PIX\.$/.test(r.body.alertas[0]), r.body.alertas);
    const al3 = await criarPedido(ctx, { statusEntrega: 'ENTREGUE', dataEntrega: new Date() });
    await cobrar(al3, 'qr', 'PIX', true);
    r = await devolver(E, al3, [{ produtoId: A, quantidade: 2 }]);
    conferir('QR do pedido cancelado e sobra saldo: alerta de 60', /Sobram R\$\s60,00/.test(r.body.alertas?.join() || ''), r.body.alertas);
    const al4 = await criarPedido(ctx);
    await cobrar(al4, 'total');
    r = await devolver(E, al4);
    conferir('total sem falha: alertas vazio', Array.isArray(r.body.alertas) && r.body.alertas.length === 0, r.body.alertas);
    const al5 = await criarPedido(ctx, { statusEntrega: 'ENTREGUE', dataEntrega: new Date() });
    r = await devolver(E, al5, [{ produtoId: A, quantidade: 1 }]);
    conferir('sem cobrança nenhuma: alertas vazio', Array.isArray(r.body.alertas) && r.body.alertas.length === 0, r.body.alertas);

    secao('QA-D1 "Sobram": todo saldo em aberto que ficou sem cobrança ativa');
    // 2 parcelas de R$120 (12 x R$20); devolução de R$60. boletos = [parcela (0/1) ou null = QR do pedido, sufixo, status]
    const cenarioSobram = async (parcelas, boletos) => {
        const pd = await criarPedido(ctx, { statusEntrega: 'ENTREGUE', dataEntrega: new Date(), itens: [[ctx.prodA, 12, 20]], parcelas });
        const ps = (await titulo(pd)).parcelas;
        for (const [i, sufixo, status = 'PENDENTE'] of boletos) {
            await prisma.cobrancaAsaas.create({ data: {
                asaasPaymentId: `${MARCA}-${sufixo}-${pd.id}`, tipo: i === null ? 'PIX' : 'BOLETO', status, valor: i === null ? 240 : 120,
                clienteId: ctx.cliente.UUID, pedidoId: pd.id, parcelaId: i === null ? null : ps[i].id, ambiente: asaas.AMBIENTE
            } });
        }
        const resp = await devolver(E, pd, [{ produtoId: A, quantidade: 3 }]);
        return { status: resp.status, alertas: resp.body.alertas || [], parcelas: resumoTitulo(await titulo(pd))?.parcelas };
    };
    const sobram = (x) => x.alertas.filter(a => /^Sobram /.test(a));
    const duas = [{ valor: 120 }, { valor: 120 }];
    let s1d = await cenarioSobram(duas, [[1, 'so2']]);
    conferir('boleto só na 2ª: Sobram 180', s1d.status === 201 && s1d.alertas.length === 1 && /^Sobram R\$\s180,00 a cobrar/.test(s1d.alertas[0]), s1d);
    s1d = await cenarioSobram(duas, [[0, 'a'], [1, 'b']]);
    conferir('2 boletos cancelados: Sobram 180', s1d.status === 201 && s1d.alertas.length === 1 && /^Sobram R\$\s180,00 a cobrar/.test(s1d.alertas[0]), s1d);
    s1d = await cenarioSobram([{ valor: 120, pago: 120 }, { valor: 120 }], [[1, 'venc', 'EXPIRADO']]);
    conferir('1ª paga e 2ª vencida: Sobram 60', s1d.status === 201 && s1d.alertas.length === 1 && /^Sobram R\$\s60,00 a cobrar/.test(s1d.alertas[0]), s1d);
    s1d = await cenarioSobram(duas, [[0, 'FALHA'], [1, 'ok']]);
    conferir('1 de 2 falha: "cancele manualmente" + Sobram 90 (só a que perdeu a cobrança)', s1d.status === 201 && s1d.alertas.length === 2 && s1d.alertas.some(a => /FALHA.*cancele manualmente/.test(a)) && /^Sobram R\$\s90,00 a cobrar/.test(sobram(s1d)[0] || ''), s1d);
    s1d = await cenarioSobram([{ valor: 80 }, { valor: 80 }, { valor: 80 }], [[1, 'FALHA'], [2, 'ok']]);
    conferir('3 parcelas (sem boleto, falha, cancelada): Sobram 120', /^Sobram R\$\s120,00 a cobrar/.test(sobram(s1d)[0] || ''), s1d);
    s1d = await cenarioSobram(duas, [[null, 'FALHAqr'], [1, 'ok']]);
    conferir('QR do pedido segue ativo (falha) cobrindo o saldo: sem "Sobram", só o manual', s1d.status === 201 && sobram(s1d).length === 0 && s1d.alertas.some(a => /FALHAqr.*cancele manualmente/.test(a)), s1d);

    secao('Central de Pendências: NF-e rejeitada de pedido devolvido antes da entrega');
    const rejeitadas = async () => {
        const r3 = await require('../services/pendenciasService').listarPendencias({ usuario: { id: E.id, permissoes: { admin: true } }, limitePorBloco: 50 });
        const bloco = r3.blocos.find(b => b.chave === 'nfe_rejeitada');
        return bloco.erro ? { erro: true, contador: 'erro', ids: [] } : { contador: bloco.contador, ids: bloco.itens.map(i => i.id) };
    };
    const amb = focus.ambiente();
    const letra = amb === 'producao' ? 'p' : 'h';
    const notaRuim = (pd, tipo, status = 'ERRO') => prisma.notaFiscalApp.create({ data: {
        ref: `${tipo === 'DEVOLUCAO' ? 'nfd' : 'nf'}-${letra}-${tipo === 'DEVOLUCAO' ? crypto.randomUUID() : pd.id}`, ambiente: amb, tipo, pedidoId: pd.id, status } });
    const rj1 = await criarPedido(ctx, { nfeChave: null });
    const rj2 = await criarPedido(ctx, { nfeChave: null });
    const rj3 = await criarPedido(ctx, { nfeChave: null, bonificacao: true, nfBonificacao: true });
    const rj4 = await criarPedido(ctx, { statusEntrega: 'ENTREGUE', dataEntrega: new Date(), nfeChave: null });
    const base0 = await rejeitadas();
    await notaRuim(rj1, 'VENDA'); await notaRuim(rj2, 'VENDA', 'DENEGADO'); await notaRuim(rj3, 'BONIFICACAO'); await notaRuim(rj4, 'VENDA');
    const base1 = await rejeitadas();
    conferir('antes da devolução: as 4 aparecem', base1.contador === base0.contador + 4 && [rj1, rj2, rj3, rj4].every(x => base1.ids.includes(x.id)), { antes: base0.contador, depois: base1.contador });
    const rds = [await devolver(E, rj1), await devolver(E, rj3), await devolver(E, rj4)];
    const base2 = await rejeitadas();
    conferir('devolvidos antes da entrega (venda e bonificação) saem; o não devolvido e o devolvido depois de entregue ficam',
        rds.every(x => x.status === 201) && base2.contador === base1.contador - 2 && !base2.ids.includes(rj1.id) && !base2.ids.includes(rj3.id) && base2.ids.includes(rj2.id) && base2.ids.includes(rj4.id),
        { status: rds.map(x => `${x.status} ${x.body.error || ''}`), antes: base1.contador, depois: base2.contador });
    await notaRuim(rj1, 'DEVOLUCAO');
    const base3 = await rejeitadas();
    conferir('NF de DEVOLUÇÃO rejeitada do mesmo pedido continua aparecendo', base3.contador === base2.contador + 1 && base3.ids.includes(rj1.id), { antes: base2.contador, depois: base3.contador });
    await chamar('POST', `/api/devolucoes/${rds[0].body.id}/reverter`, E, { motivoReversao: 'teste' });
    const base4 = await rejeitadas();
    conferir('devolução revertida: a NF de venda rejeitada volta', base4.contador === base3.contador + 1, { antes: base3.contador, depois: base4.contador });

    secao('Reverter com motivo em branco');
    const rv = await criarPedido(ctx, { statusEntrega: 'ENTREGUE', dataEntrega: new Date() });
    const dvr = await devolver(E, rv, [{ produtoId: A, quantidade: 1 }]);
    const estoqueAntes = await estoque(ctx.prodA);
    for (const [rotulo, motivoReversao] of [['só espaços', '     '], ['quebra de linha e tab', ' \n\t '], ['vazio', '']]) {
        r = await chamar('POST', `/api/devolucoes/${dvr.body.id}/reverter`, E, { motivoReversao });
        conferir(`motivo ${rotulo}: 400`, r.status === 400 && /motivo/i.test(r.body.error), r.body);
    }
    conferir('recusas não mexeram: devolução ATIVA e estoque igual', (await prisma.devolucao.findUnique({ where: { id: dvr.body.id } })).status === 'ATIVA' && await estoque(ctx.prodA) === estoqueAntes);
    r = await chamar('POST', `/api/devolucoes/${dvr.body.id}/reverter`, E, { motivoReversao: '  lançada errada  ' });
    const revertida = await prisma.devolucao.findUnique({ where: { id: dvr.body.id } });
    conferir('motivo preenchido: 200 e gravado sem espaços nas pontas', r.status === 200 && revertida.status === 'REVERTIDA' && revertida.motivoReversao === 'lançada errada', { status: r.status, motivo: revertida.motivoReversao });

    secao('R2-10 e R2-11 Motivo em branco e texto da permissão');
    const m = await criarPedido(ctx);
    r = await devolver(E, m, todos(m), '    ');
    conferir('especial/nota com motivo só de espaços: 400', r.status === 400 && await prisma.devolucao.count({ where: { pedidoOriginalId: m.id } }) === 0, r.body);
    const m2 = await criarPedido(ctx, { especial: true });
    r = await devolver(E, m2, todos(m2), ' \n ');
    conferir('rota especial também: 400', r.status === 400, r.body);
    r = await elegib(ctx.caixa, m);
    conferir('mensagem cita "Devolver pela Tela de Pedidos"', /"Devolver pela Tela de Pedidos"/.test(r.body.motivo || ''), r.body.motivo);
}

// Cobrança em rota: dinheiro cobrado na rua e ainda sem baixa no Caixa trava a devolução
async function testarCobrancaDeRota(ctx) {
    const E = ctx.escritorio;
    const cobrador = await criarVendedor('Cobrador', { Pode_Cobrar_Titulo_Rota: true });
    const { travarParcelas } = require('../services/tituloCobravelService');
    const banco = await prisma.contaFinanceira.findFirst({ select: { id: true } });

    const entregue = (statusEntrega = 'ENTREGUE') => criarPedido(ctx, { statusEntrega, dataEntrega: new Date() });
    const parc = async (p) => (await titulo(p)).parcelas[0];
    const foto = (x) => ({ status: x.status, valor: Number(x.valor), pago: Number(x.valorPago || 0), linhas: x.pagamentos.length });
    const igualA = (x, e) => Object.entries(e).every(([k, v]) => foto(x)[k] === v);
    const qtd = (n) => [{ produtoId: ctx.prodA.id, quantidade: n }];
    // Caixa = rota da conferência (usuário só com Pode_Fazer_Devolucao); Pedidos = tela de Pedidos
    const devCaixa = (p, n = 5) => devolver(ctx.caixa, p, qtd(n));
    const devPedidos = (p, n = 5) => devolver(E, p, qtd(n));
    const cobrar = async (p, valor, forma = 'Dinheiro') => {
        const r = await chamar('POST', '/api/cobrancas-rota/avulsa/cobrar', cobrador, { parcelaId: (await parc(p)).id, valor, formaPagamentoNome: forma });
        if (r.status !== 200) throw new Error(`cobrar na rua falhou: ${JSON.stringify(r.body)}`);
        return r.body.cobranca.id;
    };
    const pendente = async (p) => (await prisma.cobrancaRota.create({
        data: { parcelaId: (await parc(p)).id, embarqueId: ctx.embarque.id, status: 'PENDENTE', criadoPorId: E.id, destinadoParaId: cobrador.id }
    })).id;
    const baixar = async (id) => (await chamar('POST', '/api/caixa/cobrancas-rota/baixar', E, { ids: [id] })).body.resultados?.[0];
    const cobranca = (id) => prisma.cobrancaRota.findUnique({ where: { id } });
    const intacto = async (p) => ({
        devolucoes: await prisma.devolucao.count({ where: { pedidoOriginalId: p.id } }),
        flag: (await prisma.pedido.findUnique({ where: { id: p.id } })).devolucaoFinalizada,
        parcela: foto(await parc(p))
    });
    const nadaMudou = (i) => i.devolucoes === 0 && i.flag === false && i.parcela.status === 'PENDENTE' && i.parcela.valor === 100 && i.parcela.pago === 0;
    const MSG = /cobrança de rota.*Dê a baixa da cobrança no Caixa antes de devolver/i;

    secao('R3 Cobrada na rua, sem baixa: TOTAL e PARCIAL recusadas nos dois caminhos');
    for (const [nome, status, dev, n] of [
        ['Pedidos TOTAL', 'ENTREGUE', devPedidos, 5], ['Pedidos PARCIAL', 'ENTREGUE', devPedidos, 2],
        ['Caixa TOTAL', 'DEVOLVIDO', devCaixa, 5], ['Caixa PARCIAL', 'ENTREGUE_PARCIAL', devCaixa, 2]
    ]) {
        const p = await entregue(status);
        const id = await cobrar(p, 100);
        const est = await estoque(ctx.prodA);
        const el = await elegib(E, p);
        conferir(`${nome}: elegibilidade pode=false com o motivo`, el.status === 200 && el.body.pode === false && MSG.test(el.body.motivo || ''), el.body.motivo);
        const r = await dev(p, n);
        conferir(`${nome}: POST 400 com o mesmo motivo`, r.status === 400 && r.body.error === el.body.motivo, { status: r.status, erro: r.body.error, escopo: r.body.escopo });
        const i = await intacto(p);
        conferir(`${nome}: nada mudou (título, flag, estoque, cobrança)`, nadaMudou(i) && await estoque(ctx.prodA) === est && (await cobranca(id)).status === 'COBRADA', i);

        // Sem beco sem saída: a baixa sai e a devolução passa depois, com o crédito certo
        const b = await baixar(id);
        conferir(`${nome}: baixa no Caixa sai`, b?.status === 'OK' && igualA(await parc(p), { status: 'PAGO', pago: 100 }), { b: b?.status, motivo: b?.motivo, ...foto(await parc(p)) });
        const r2 = await dev(p, n);
        const credito = n * 20;
        conferir(`${nome}: depois da baixa devolve (crédito ${credito})`, r2.status === 201 && r2.body.creditoAoCliente === credito && igualA(await parc(p), { status: 'PAGO', pago: 100 }), { status: r2.status, credito: r2.body.creditoAoCliente, erro: r2.body.error, ...foto(await parc(p)) });
    }

    secao('R3 Cobrança PARCIAL na rua (60 de 100): trava, baixa, devolve');
    const q = await entregue('ENTREGUE_PARCIAL');
    const idQ = await cobrar(q, 60);
    let r = await devCaixa(q, 3);
    conferir('recusada enquanto cobrada', r.status === 400 && /R\$\s60,00/.test(r.body.error || ''), r.body.error);
    await baixar(idQ);
    r = await devCaixa(q, 3);
    conferir('devolve 60 com 60 pagos: título 60 PAGO e crédito 20', r.status === 201 && r.body.creditoAoCliente === 20 && igualA(await parc(q), { status: 'PAGO', valor: 60, pago: 60 }), { credito: r.body.creditoAoCliente, erro: r.body.error, ...foto(await parc(q)) });

    secao('R3 Pix cobrado na rua: baixa informa, Pedidos espera a Conciliação');
    const x = await entregue();
    const idX = await cobrar(x, 100, 'Pix');
    r = await devPedidos(x);
    conferir('cobrada em Pix também trava', r.status === 400 && MSG.test(r.body.error || ''), r.body.error);
    await baixar(idX);
    r = await devPedidos(x);
    conferir('depois da baixa: espera a Conciliação (regra existente)', r.status === 400 && /Conciliação/.test(r.body.error || ''), r.body.error);
    const linhaPix = (await parc(x)).pagamentos.find(l => l.confirmado === false);
    await require('../services/conciliacaoBancariaService').corrigirContaBaixa({ tipo: 'RECEBER', pagamentoId: linhaPix.id, novaContaId: banco.id, userId: E.id });
    r = await devPedidos(x);
    conferir('conciliado: devolve com crédito 100', r.status === 201 && r.body.creditoAoCliente === 100, { status: r.status, credito: r.body.creditoAoCliente, erro: r.body.error });

    secao('R3 Cobrança PENDENTE (ninguém recebeu) não bloqueia');
    for (const [nome, status, dev, n] of [['Pedidos TOTAL', 'ENTREGUE', devPedidos, 5], ['Caixa PARCIAL', 'ENTREGUE_PARCIAL', devCaixa, 2]]) {
        const p = await entregue(status);
        const id = await pendente(p);
        const el = await elegib(E, p);
        r = await dev(p, n);
        conferir(`${nome}: pode e devolve 201`, el.body.pode === true && r.status === 201, { pode: el.body.pode, status: r.status, erro: r.body.error });
        if (n === 5) {
            const b = await baixar(id);
            conferir('PENDENTE de título cancelado não é baixável', b?.status === 'ERRO' && igualA(await parc(p), { status: 'CANCELADO', pago: 0 }), b);
        }
    }

    secao('R3 Defesa: baixa de rota recusa parcela CANCELADO (registro anterior a esta trava)');
    for (const forma of ['Dinheiro', 'Pix']) {
        const p = await entregue();
        const id = await cobrar(p, 100, forma);
        await prisma.parcela.update({ where: { id: (await parc(p)).id }, data: { status: 'CANCELADO' } });
        const b = await baixar(id);
        conferir(`${forma}: recusada, sem lançamento, cobrança segue COBRADA`, b?.status === 'ERRO' && /cancelado/i.test(b.motivo || '') && igualA(await parc(p), { status: 'CANCELADO', pago: 0, linhas: 0 }) && (await cobranca(id)).status === 'COBRADA', { b, ...foto(await parc(p)) });
        const d = await chamar('POST', `/api/cobrancas-rota/${id}/desfazer`, cobrador);
        conferir(`${forma}: saída = desfazer o registro`, d.status === 200 && await cobranca(id) === null, d.body);
    }

    secao('R3 Simultâneo com ordem forçada (parcela presa por outra transação)');
    const pausa = (ms) => new Promise(res => setTimeout(res, ms));
    // Segura a linha da parcela, enfileira as chamadas na ordem pedida e solta
    const naFila = async (parcelaId, chamadasEmOrdem, antesDeSoltar) => {
        const emVoo = [];
        await prisma.$transaction(async (tx) => {
            await travarParcelas(tx, [parcelaId]);
            for (const c of chamadasEmOrdem) { emVoo.push(c()); await pausa(700); }
            if (antesDeSoltar) await antesDeSoltar(tx);
        }, { timeout: 20000, maxWait: 10000 });
        return Promise.all(emVoo);
    };
    for (const [nome, status, n] of [['TOTAL', 'DEVOLVIDO', 5], ['PARCIAL', 'ENTREGUE_PARCIAL', 2]]) {
        const p = await entregue(status);
        const id = await cobrar(p, 100);
        const [rd, b] = await naFila((await parc(p)).id, [() => devCaixa(p, n), () => baixar(id)]);
        conferir(`${nome} devolução primeiro: recusada; baixa sai; título PAGO 100`, rd.status === 400 && MSG.test(rd.body.error || '') && b?.status === 'OK' && igualA(await parc(p), { status: 'PAGO', valor: 100, pago: 100 }), { dev: rd.status, erro: rd.body.error, baixa: b?.status, motivo: b?.motivo, ...foto(await parc(p)) });

        const p2 = await entregue(status);
        const id2 = await cobrar(p2, 100);
        const [b2, rd2] = await naFila((await parc(p2)).id, [() => baixar(id2), () => devCaixa(p2, n)]);
        conferir(`${nome} baixa primeiro: as duas saem; PAGO 100 e crédito ${n * 20}`, b2?.status === 'OK' && rd2.status === 201 && rd2.body.creditoAoCliente === n * 20 && igualA(await parc(p2), { status: 'PAGO', valor: 100, pago: 100 }), { baixa: b2?.status, dev: rd2.status, credito: rd2.body.creditoAoCliente, erro: rd2.body.error, ...foto(await parc(p2)) });
    }

    // Tela de Pedidos: a checagem de fora passa (PENDENTE) e o registro na rua acontece no meio
    const m = await entregue();
    const idM = await pendente(m);
    const [rm] = await naFila((await parc(m)).id, [() => devPedidos(m)], (tx) => tx.cobrancaRota.update({
        where: { id: idM }, data: { status: 'COBRADA', cobradoPorId: cobrador.id, cobradoEm: new Date(), dataReferencia: HOJE, valorCobrado: 100, formaPagamentoNome: 'Dinheiro' }
    }));
    const im = await intacto(m);
    conferir('registro na rua no meio: a reconferência dentro da transação recusa', rm.status === 400 && MSG.test(rm.body.error || '') && nadaMudou(im), { status: rm.status, erro: rm.body.error, ...im });

    // Ordem inversa: a devolução entra primeiro e o registro na rua já encontra o título cancelado
    const w = await entregue();
    const wParcela = (await parc(w)).id;
    const [rw, rcw] = await naFila(wParcela, [
        () => devPedidos(w),
        () => chamar('POST', '/api/cobrancas-rota/avulsa/cobrar', cobrador, { parcelaId: wParcela, valor: 100, formaPagamentoNome: 'Dinheiro' })
    ]);
    conferir('devolução antes do registro na rua: devolve 201 e a rua recusa (409)', rw.status === 201 && rcw.status === 409 && await prisma.cobrancaRota.count({ where: { parcelaId: wParcela } }) === 0, { dev: rw.status, erro: rw.body.error, rua: rcw.status, motivoRua: rcw.body.error });

    secao('R3 Simultâneo solto (10 rodadas de cada par)');
    const ruins = [];
    const placar = {};
    for (let i = 0; i < 10; i++) {
        // devolução × baixa
        const n = i % 2 ? 2 : 5;
        const p = await entregue(i % 2 ? 'ENTREGUE_PARCIAL' : 'DEVOLVIDO');
        const id = await cobrar(p, 100);
        const [rd, b] = await Promise.all([devCaixa(p, n), pausa(i * 4).then(() => baixar(id))]);
        const x1 = await parc(p);
        const bom = b?.status === 'OK' && igualA(x1, { status: 'PAGO', valor: 100, pago: 100, linhas: 1 })
            && ((rd.status === 400 && MSG.test(rd.body.error || '')) || (rd.status === 201 && rd.body.creditoAoCliente === n * 20));
        placar[`baixa x devolução ${rd.status}`] = (placar[`baixa x devolução ${rd.status}`] || 0) + 1;
        if (!bom) ruins.push({ i, dev: rd.status, credito: rd.body.creditoAoCliente, erro: rd.body.error, baixa: b, ...foto(x1) });

        // devolução (Pedidos) × registro na rua pela rota real
        const p2 = await entregue();
        const parcelaId = (await parc(p2)).id;
        const [rd2, rc] = await Promise.all([
            pausa((i % 5) * 4).then(() => devPedidos(p2)),
            chamar('POST', '/api/cobrancas-rota/avulsa/cobrar', cobrador, { parcelaId, valor: 100, formaPagamentoNome: 'Dinheiro' })
        ]);
        const x2 = await parc(p2);
        const bom2 = (rd2.status === 201 && rc.status === 409 && x2.status === 'CANCELADO')
            || (rd2.status === 400 && rc.status === 200 && x2.status === 'PENDENTE');
        placar[`rua ${rc.status} x devolução ${rd2.status}`] = (placar[`rua ${rc.status} x devolução ${rd2.status}`] || 0) + 1;
        if (!bom2) ruins.push({ i, dev: rd2.status, erro: rd2.body.error, rua: rc.status, ...foto(x2) });
    }
    conferir('nenhuma combinação inconsistente', ruins.length === 0, ruins.length ? ruins : placar);
}

// Boleto/PIX Asaas de parcela pago e com a baixa automática ainda por entrar trava a devolução
async function testarAsaasPagoSemBaixa(ctx) {
    const E = ctx.escritorio;
    const baixaAsaas = require('../services/asaasBaixaService');
    const { travarParcelas } = require('../services/tituloCobravelService');
    const pausa = (ms) => new Promise(res => setTimeout(res, ms));

    const entregue = (statusEntrega = 'ENTREGUE', extra = {}) => criarPedido(ctx, { statusEntrega, dataEntrega: new Date(), ...extra });
    const parc = async (p) => (await titulo(p)).parcelas[0];
    const foto = (x) => ({ status: x.status, valor: Number(x.valor), pago: Number(x.valorPago || 0), linhas: x.pagamentos.length });
    const igualA = (x, e) => Object.entries(e).every(([k, v]) => foto(x)[k] === v);
    const qtd = (n) => [{ produtoId: ctx.prodA.id, quantidade: n }];
    const devCaixa = (p, n = 5) => devolver(ctx.caixa, p, qtd(n));
    const devPedidos = (p, n = 5) => devolver(E, p, qtd(n));
    const cobrar = async (p, dados = {}) => prisma.cobrancaAsaas.create({ data: {
        asaasPaymentId: `${MARCA}-pg-${crypto.randomUUID()}`, tipo: 'BOLETO', status: 'RECEBIDO', ambiente: asaas.AMBIENTE,
        valor: 100, valorRecebido: 100, recebidoEm: new Date(), baixaAppOk: false, parcelaId: (await parc(p)).id,
        pedidoId: p.id, clienteId: ctx.cliente.UUID, criadoPorId: E.id, ...dados
    } });
    const intacto = async (p) => ({
        devolucoes: await prisma.devolucao.count({ where: { pedidoOriginalId: p.id } }),
        flag: (await prisma.pedido.findUnique({ where: { id: p.id } })).devolucaoFinalizada,
        parcela: foto(await parc(p))
    });
    const nadaMudou = (i, pago = 0, status = 'PENDENTE') => i.devolucoes === 0 && i.flag === false
        && i.parcela.status === status && i.parcela.valor === 100 && i.parcela.pago === pago;
    const MSG = /boleto\/PIX deste pedido foi pago.*baixa ainda não entrou.*Aguarde alguns minutos ou avise o administrador/i;

    secao('R4 Boleto/PIX Asaas pago sem baixa: TOTAL e PARCIAL recusadas nos dois caminhos');
    for (const [nome, status, dev, n, tipo] of [
        ['Pedidos TOTAL', 'ENTREGUE', devPedidos, 5, 'BOLETO'], ['Pedidos PARCIAL', 'ENTREGUE', devPedidos, 2, 'PIX'],
        ['Caixa TOTAL', 'DEVOLVIDO', devCaixa, 5, 'PIX'], ['Caixa PARCIAL', 'ENTREGUE_PARCIAL', devCaixa, 2, 'BOLETO']
    ]) {
        const p = await entregue(status);
        const cob = await cobrar(p, { tipo });
        const est = await estoque(ctx.prodA);
        const el = await elegib(E, p);
        conferir(`${nome}: elegibilidade pode=false com o motivo`, el.status === 200 && el.body.pode === false && MSG.test(el.body.motivo || ''), el.body.motivo);
        const r = await dev(p, n);
        conferir(`${nome}: POST 400 com o mesmo motivo`, r.status === 400 && r.body.error === el.body.motivo, { status: r.status, erro: r.body.error, escopo: r.body.escopo });
        const i = await intacto(p);
        conferir(`${nome}: nada mudou (título, flag, estoque)`, nadaMudou(i) && await estoque(ctx.prodA) === est, i);

        // Sem beco sem saída: a baixa automática entra e a devolução passa, com o crédito certo
        const b = await baixaAsaas.registrarBaixa(cob.id);
        conferir(`${nome}: baixa Asaas entra`, b.baixaApp === true && b.erros.length === 0 && igualA(await parc(p), { status: 'PAGO', pago: 100, linhas: 1 }), { b, ...foto(await parc(p)) });
        const r2 = await dev(p, n);
        const credito = n * 20;
        conferir(`${nome}: depois da baixa devolve (crédito ${credito})`, r2.status === 201 && r2.body.creditoAoCliente === credito && igualA(await parc(p), { status: 'PAGO', pago: 100 }), { status: r2.status, credito: r2.body.creditoAoCliente, erro: r2.body.error, ...foto(await parc(p)) });
    }

    secao('R4 Parcela PARCIAL (30 já pagos) com boleto de 70 sem baixa: trava até entrar');
    const q = await entregue('ENTREGUE', { parcelas: [{ valor: 100, pago: 30 }] });
    const cobQ = await cobrar(q, { valor: 70, valorRecebido: 70 });
    let r = await devPedidos(q);
    conferir('recusada com o valor do boleto', r.status === 400 && MSG.test(r.body.error || '') && /R\$\s70,00/.test(r.body.error || '') && nadaMudou(await intacto(q), 30, 'PARCIAL'), r.body.error);
    await baixaAsaas.registrarBaixa(cobQ.id);
    r = await devPedidos(q);
    conferir('depois da baixa: devolve com crédito 100', r.status === 201 && r.body.creditoAoCliente === 100, { status: r.status, credito: r.body.creditoAoCliente, erro: r.body.error });

    secao('R4 Não bloqueia: baixada, cancelada, estornada, pendente, outro ambiente');
    const outroAmbiente = asaas.AMBIENTE === 'PRODUCAO' ? 'SANDBOX' : 'PRODUCAO';
    for (const [nome, dados, parcela] of [
        ['já baixada (baixaAppOk=true), parcela ainda PARCIAL', { baixaAppOk: true, valor: 60, valorRecebido: 60 }, { valor: 100, pago: 60 }],
        ['cobrança CANCELADO', { status: 'CANCELADO', valorRecebido: null, recebidoEm: null }],
        ['cobrança ESTORNADO', { status: 'ESTORNADO' }],
        ['cobrança PENDENTE', { status: 'PENDENTE', valorRecebido: null, recebidoEm: null }],
        ['de outro ambiente', { ambiente: outroAmbiente }]
    ]) {
        for (const [caminho, status, dev] of [['Pedidos', 'ENTREGUE', devPedidos], ['Caixa', 'DEVOLVIDO', devCaixa]]) {
            const p = await entregue(status, parcela ? { parcelas: [parcela] } : {});
            await cobrar(p, dados);
            const el = await elegib(E, p);
            r = await dev(p);
            conferir(`${nome} (${caminho}): pode e devolve 201`, el.body.pode === true && r.status === 201, { pode: el.body.pode, motivo: el.body.motivo, status: r.status, erro: r.body.error });
        }
    }

    secao('R4 PIX da entrega (sem parcela) continua como antes');
    const s = await entregue();
    await cobrar(s, { tipo: 'PIX', parcelaId: null, valor: 40, valorRecebido: 40 });
    const elS = await elegib(E, s);
    r = await devPedidos(s);
    conferir('QR sem parcela não trava e vira crédito 40', elS.body.pode === true && r.status === 201 && r.body.creditoAoCliente === 40, { pode: elS.body.pode, status: r.status, credito: r.body.creditoAoCliente, erro: r.body.error });

    secao('R4 Parcela já PAGA por outro caminho ou CANCELADO não fica presa para sempre');
    for (const [caminho, status, dev] of [['Pedidos', 'ENTREGUE', devPedidos], ['Caixa', 'ENTREGUE_PARCIAL', devCaixa]]) {
        const p = await entregue(status, { parcelas: [{ valor: 100, pago: 100 }] });
        await cobrar(p);
        const el = await elegib(E, p);
        r = await dev(p, 2);
        conferir(`PAGA com cobrança antiga (${caminho}): devolve, crédito 40`, el.body.pode === true && r.status === 201 && r.body.creditoAoCliente === 40, { pode: el.body.pode, status: r.status, credito: r.body.creditoAoCliente, erro: r.body.error });
    }
    const c = await entregue();
    await cobrar(c);
    await prisma.parcela.update({ where: { id: (await parc(c)).id }, data: { status: 'CANCELADO' } });
    const elC = await elegib(E, c);
    r = await devPedidos(c);
    conferir('parcela CANCELADO (baixa nunca entraria): não trava', elC.body.pode === true && r.status === 201, { pode: elC.body.pode, status: r.status, erro: r.body.error });

    secao('R4 Pagamento chega no meio: a reconferência dentro da transação recusa');
    for (const [nome, status, dev] of [['Pedidos', 'ENTREGUE', devPedidos], ['Caixa', 'DEVOLVIDO', devCaixa]]) {
        const p = await entregue(status);
        const cob = await cobrar(p, { status: 'PENDENTE', valorRecebido: null, recebidoEm: null });
        const parcelaId = (await parc(p)).id;
        let emVoo;
        // A parcela fica presa: a devolução passa a checagem de fora e espera; o aviso de pago chega
        await prisma.$transaction(async (tx) => {
            await travarParcelas(tx, [parcelaId]);
            emVoo = dev(p);
            await pausa(700);
            await tx.cobrancaAsaas.update({ where: { id: cob.id }, data: { status: 'RECEBIDO', valorRecebido: 100, recebidoEm: new Date() } });
        }, { timeout: 20000, maxWait: 10000 });
        const rm = await emVoo;
        const i = await intacto(p);
        conferir(`${nome}: recusada, nada mudou`, rm.status === 400 && MSG.test(rm.body.error || '') && nadaMudou(i), { status: rm.status, erro: rm.body.error, ...i });
    }
}

(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/ia-consulta', require('../routes/iaConsultaRoutes'));
    app.use('/api/devolucoes', auth, require('../routes/devolucaoRoutes'));
    app.use('/api/pedidos', auth, require('../routes/pedidoRoutes'));
    app.use('/api/notas-fiscais', auth, require('../routes/notasFiscaisRoutes'));
    app.use('/api/embarques', require('../routes/embarques'));
    app.use('/api/caixa', require('../routes/caixa'));
    app.use('/api/cobrancas-rota', require('../routes/cobrancasRota'));
    app.use('/api/entregas', require('../routes/entregas'));
    app.use('/api/asaas', require('../routes/asaasRoutes'));
    const server = await new Promise(res => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
    // Os logs de erro das rotas (esperados nos caminhos de recusa) vão para o stderr
    try {
        const ctx = await preparar();
        await testar(ctx);
        await testarRodada2(ctx);
        await testarCobrancaDeRota(ctx);
        await testarAsaasPagoSemBaixa(ctx);
    } catch (e) {
        falhas.push(`erro inesperado: ${e.message}`);
        console.log(e);
    } finally {
        await new Promise(r => setTimeout(r, 1500)); // ganchos assíncronos antes de apagar
        await limpar();
        console.log(`Rede externa tentada (e bloqueada): ${redeBloqueada.length ? [...new Set(redeBloqueada)].join(', ') : 'nenhuma'}`);
        console.log(`\nRESULTADO: ${ok} OK, ${falhas.length} falha(s)`);
        falhas.forEach(f => console.log('  - ' + f));
        server.close();
        await prisma.$disconnect();
        process.exit(falhas.length ? 1 : 0);
    }
})();
