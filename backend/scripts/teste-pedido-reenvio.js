/**
 * Teste do "envio repetido não grava pedido em dobro" (services/pedidoReenvioService.js).
 * Plano: docs/pedido-reenvio/PLANO.md (critérios A, B, E, F, G, H, I).
 *
 * Parte 1: comparação pura (sem banco). Parte 2: POST /api/pedidos de verdade (rota + controller
 * + service) contra o banco LOCAL, com usuário falso no lugar do token. Não liga scheduler,
 * não manda WhatsApp (a notificação é substituída por um contador) e apaga o que criar.
 *
 * Uso:  cd backend && node scripts/teste-pedido-reenvio.js
 */
require('dotenv').config();
require('./exigir-banco-local')('teste do reenvio de pedido');
delete process.env.BOT_WHATSAPP_URL;
delete process.env.BOT_WHATSAPP_API_KEY;

const { randomUUID } = require('crypto');
const express = require('express');
const prisma = require('../config/database');
const webhookService = require('../services/webhookService');
const reenvioSvc = require('../services/pedidoReenvioService');
const pedidoService = require('../services/pedidoService');

let avisosWhats = 0;
webhookService.notificarPedido = async () => { avisosWhats++; };

let ok = 0;
const falhas = [];
function conferir(nome, condicao, detalhe) {
    if (condicao) { ok++; console.log(`  ok    ${nome}`); }
    else { falhas.push(nome); console.log(`  FALHA ${nome}${detalhe !== undefined ? ` -> ${JSON.stringify(detalhe)}` : ''}`); }
}
const espera = (ms) => new Promise(r => setTimeout(r, ms));

// ── Parte 1: comparação pura ─────────────────────────────────────────────────
function testarComparacao() {
    console.log('\n[1] Comparação (sem banco)');
    const corpo = {
        clienteId: 'c', vendedorId: 'v', dataVenda: '2030-01-10T12:00:00.000Z', horaEntrega: null,
        observacoes: 'Portão azul', nomeCondicaoPagamento: 'Boleto', opcaoCondicaoPagamento: 'X',
        tipoPagamento: 'BOLETO', qtdParcelas: 1, intervaloDias: 7, especial: false, bonificacao: false,
        nfBonificacao: false, valorFrete: null, canalOrigem: 'VISITA',
        itens: [{ produtoId: 'p1', quantidade: 2, valor: 10.005 }, { produtoId: 'p2', quantidade: 1.5, valor: 3 }],
    };
    const D = (v) => ({ toString: () => v }); // imita o Decimal do banco
    const gravado = {
        ...corpo, dataVenda: new Date(corpo.dataVenda), primeiroVencimento: null,
        itens: [{ produtoId: 'p2', quantidade: D('1.5'), valor: D('3') }, { produtoId: 'p1', quantidade: D('2'), valor: D('10.01') }],
    };
    const igual = (c) => reenvioSvc.mesmoConteudo(c, gravado);
    conferir('igual com itens em outra ordem e na precisão do banco', igual(corpo));
    conferir('linha "se responsabiliza" do servidor é ignorada', reenvioSvc.mesmoConteudo(corpo,
        { ...gravado, observacoes: 'Portão azul\n[João se responsabiliza pela venda — cliente com R$ 150,00 em atraso]' }));
    conferir('linha "venda à vista" ignorada dos dois lados (valor diferente)', reenvioSvc.mesmoConteudo(
        { ...corpo, observacoes: '\n[Ana responsável — venda à vista para cliente com R$ 1,00 em atraso]' },
        { ...gravado, observacoes: '\n[Ana responsável — venda à vista para cliente com R$ 2,00 em atraso]' }));
    conferir('linha do servidor sem quebra (observação vazia na aprovação)', reenvioSvc.mesmoConteudo(
        { ...corpo, observacoes: '' },
        { ...gravado, observacoes: '[Ana se responsabiliza pela aprovação — cliente com R$ 2,00 em atraso]' }));
    const diferencas = {
        quantidade: { itens: [{ ...corpo.itens[0], quantidade: 3 }, corpo.itens[1]] },
        'quantidade na 3ª casa': { itens: [corpo.itens[0], { ...corpo.itens[1], quantidade: 1.501 }] },
        valor: { itens: [{ ...corpo.itens[0], valor: 10.02 }, corpo.itens[1]] },
        'item a mais': { itens: [...corpo.itens, { produtoId: 'p3', quantidade: 1, valor: 1 }] },
        'item a menos': { itens: [corpo.itens[0]] },
        'item trocado': { itens: [corpo.itens[0], { ...corpo.itens[1], produtoId: 'p9' }] },
        'linha repetida': { itens: [...corpo.itens, corpo.itens[1]] },
        data: { dataVenda: '2030-01-11T12:00:00.000Z' },
        hora: { horaEntrega: '14:00' },
        observação: { observacoes: 'Portão verde' },
        'observação vazia': { observacoes: '' },
        'texto depois da observação': { observacoes: 'Portão azul\nligar antes' },
        condição: { nomeCondicaoPagamento: 'À vista' },
        parcelas: { qtdParcelas: 2 },
        intervalo: { intervaloDias: 14 },
        frete: { valorFrete: 10 },
        canal: { canalOrigem: 'WHATSAPP' },
        vendedor: { vendedorId: 'outro' },
        especial: { especial: true },
        bonificação: { bonificacao: true },
    };
    for (const [nome, d] of Object.entries(diferencas)) conferir(`diferença de ${nome} é outro pedido`, !igual({ ...corpo, ...d }));
    conferir('"com nota" diferente na bonificação é outro pedido', !reenvioSvc.mesmoConteudo(
        { ...corpo, bonificacao: true, nfBonificacao: true }, { ...gravado, bonificacao: true, nfBonificacao: false }));
}

// ── Parte 2: rota de verdade no banco local ──────────────────────────────────
const marca = `TESTE-REENVIO-${Date.now()}`;
const criados = { vendedores: [], clientes: [], produtos: [], condicoes: [] };
const usuarios = new Map();
let base;

async function criarUsuario(apelido, permissoes) {
    const v = await prisma.vendedor.create({ data: { id: randomUUID(), nome: `${marca} ${apelido}`, ativo: true, permissoes } });
    criados.vendedores.push(v.id);
    const u = { id: v.id, nome: v.nome, permissoes };
    usuarios.set(v.id, u);
    return u;
}
async function criarCondicao(apelido, extra = {}) {
    const id = `${marca}-${apelido}`;
    const c = await prisma.tabelaPreco.create({ data: { id, idCondicao: id, nomeCondicao: `${marca} ${apelido}`, ...extra } });
    criados.condicoes.push(c.id);
    return c;
}
async function criarCliente(apelido, condicoes) {
    const c = await prisma.cliente.create({
        data: {
            UUID: randomUUID(), Nome: `${marca} ${apelido} Ltda`, Ativo: true,
            Ponto_GPS: '-26.9000,-49.0700', Telefone_Celular: '47999990000',
            condicoes_pagamento_permitidas: condicoes.map(x => x.id),
        },
    });
    criados.clientes.push(c.UUID);
    return c;
}
async function criarProduto(apelido, estoque) {
    const id = randomUUID();
    await prisma.produto.create({
        data: {
            id, contaAzulId: id, codigo: `${marca}-${apelido}`, nome: `${marca} ${apelido}`, unidade: 'UN', valorVenda: 10,
            controlaEstoque: true, estoqueTotal: estoque, estoqueDisponivel: estoque,
        },
    });
    criados.produtos.push(id);
    return id;
}

async function enviar(usuario, corpo) {
    const r = await fetch(`${base}/api/pedidos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-teste-usuario': usuario.id },
        body: JSON.stringify(corpo),
    });
    return { status: r.status, body: await r.json() };
}
const contar = (clienteId) => prisma.pedido.count({ where: { clienteId } });
const contas = (clienteId) => prisma.contaReceber.count({ where: { clienteId, pedidoId: { not: null } } });
const resumo = (r) => ({ status: r.status, jaExistia: r.body.jaExistia, numero: r.body.numero, error: r.body.error });

function diaUtilFuturo(somar) {
    const d = new Date(Date.now() + somar * 86400000);
    while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1);
    return `${d.toISOString().slice(0, 10)}T12:00:00.000Z`;
}

async function testarRota() {
    const permsPadrao = {
        Pode_Criar_Especial: true, Pode_Criar_Bonificacao: true, Pode_Entregar_Fim_Semana: true,
    };
    const vend = await criarUsuario('vendedor', permsPadrao);
    const outro = await criarUsuario('outro', permsPadrao);
    const travado = await criarUsuario('estoque', { ...permsPadrao, Bloqueio_Venda_Sem_Estoque: true });
    const responsavel = await criarUsuario('responsavel', { ...permsPadrao, Pode_Vender_Inadimplente: true });

    const boleto = await criarCondicao('7 dias Boleto');
    const vista = await criarCondicao('À vista');
    const condEsp = await criarCondicao('Especial', { permiteEspecial: true });
    const condBon = await criarCondicao('Brinde', { permiteBonificacao: true });
    const todas = [boleto, vista, condEsp, condBon];

    const p1 = await criarProduto('p1', 100000);
    const p2 = await criarProduto('p2', 100000);

    const dia = diaUtilFuturo(7);
    const corpo = (cliente, extra = {}) => ({
        clienteId: cliente.UUID, vendedorId: vend.id, dataVenda: dia, horaEntrega: null, observacoes: 'Portão azul',
        tipoPagamento: 'BOLETO', opcaoCondicaoPagamento: null, nomeCondicaoPagamento: boleto.nomeCondicao,
        qtdParcelas: 1, primeiroVencimento: null, intervaloDias: 7, latLng: '-26.9,-49.07', statusEnvio: 'ENVIAR',
        canalOrigem: 'VISITA', especial: false, bonificacao: false, nfBonificacao: false, valorFrete: null,
        itens: [
            { produtoId: p1, quantidade: 1.5005, valor: 10.005, valorBase: 10.005 },
            { produtoId: p2, quantidade: 3, valor: 7.5, valorBase: 7.5 },
        ],
        ...extra,
    });

    console.log('\n[A] Mesmo corpo 2x em sequência');
    const cA = await criarCliente('A', todas);
    avisosWhats = 0;
    const a1 = await enviar(vend, corpo(cA));
    await espera(300);
    const a2 = await enviar(vend, corpo(cA, { latLng: '-26.91,-49.08' })); // GPS outro, como no caso real
    conferir('1º envio 201', a1.status === 201 && !a1.body.jaExistia, resumo(a1));
    conferir('2º envio 200 jaExistia com o mesmo id', a2.status === 200 && a2.body.jaExistia === true && a2.body.id === a1.body.id, resumo(a2));
    conferir('resposta traz numero/statusEnvio/especial/bonificacao',
        ['id', 'numero', 'statusEnvio', 'especial', 'bonificacao'].every(k => k in a2.body), Object.keys(a2.body));
    conferir('1 pedido e 1 conta a receber', await contar(cA.UUID) === 1 && await contas(cA.UUID) === 1, [await contar(cA.UUID), await contas(cA.UUID)]);
    conferir('WhatsApp só no 1º', avisosWhats === 1, avisosWhats);
    const a3 = await enviar(vend, corpo(cA, { itens: corpo(cA).itens.slice().reverse() }));
    conferir('itens em outra ordem: reconhecido', a3.status === 200 && a3.body.id === a1.body.id, resumo(a3));
    await prisma.pedido.update({ where: { id: a1.body.id }, data: { statusEnvio: 'RECEBIDO', situacaoCA: 'FATURADO' } });
    const a4 = await enviar(vend, corpo(cA));
    conferir('1º já faturado (RECEBIDO): reconhecido', a4.status === 200 && a4.body.id === a1.body.id, resumo(a4));
    const a5 = await enviar(outro, corpo(cA));
    conferir('outro usuário lançando o mesmo: grava', a5.status === 201 && a5.body.id !== a1.body.id, resumo(a5));
    const a6 = await enviar(outro, corpo(cA, { usuarioLancamentoId: vend.id }));
    conferir('usuarioLancamentoId do corpo é ignorado (vale req.user)', a6.status === 200 && a6.body.id === a5.body.id, resumo(a6));
    await prisma.pedido.updateMany({ where: { clienteId: cA.UUID }, data: { createdAt: new Date(Date.now() - 11 * 60000) } });
    const a7 = await enviar(vend, corpo(cA));
    conferir('mais de 10 minutos depois: grava', a7.status === 201, resumo(a7));

    console.log('\n[B] Envios simultâneos');
    for (const n of [2, 5]) {
        const c = await criarCliente(`B${n}`, todas);
        avisosWhats = 0;
        const rs = await Promise.all(Array.from({ length: n }, () => enviar(vend, corpo(c))));
        const st = rs.map(r => r.status).sort();
        conferir(`${n} simultâneos: um 201 e o resto 200`, st.filter(s => s === 201).length === 1 && st.filter(s => s === 200).length === n - 1, rs.map(resumo));
        conferir(`${n} simultâneos: 1 pedido, 1 conta, 1 WhatsApp`, await contar(c.UUID) === 1 && await contas(c.UUID) === 1 && avisosWhats === 1,
            [await contar(c.UUID), await contas(c.UUID), avisosWhats]);
        conferir(`${n} simultâneos: todos com o mesmo id`, new Set(rs.map(r => r.body.id)).size === 1);
    }

    console.log('\n[B2] Só a checagem DENTRO da transação (a de fora desligada)');
    {
        const c = await criarCliente('B-tx', todas);
        const original = reenvioSvc.buscarPedidoRepetido;
        reenvioSvc.buscarPedidoRepetido = async () => null; // afeta só o controller; travarEProcurar usa a referência interna
        const rs = await Promise.all([enviar(vend, corpo(c)), enviar(vend, corpo(c))]);
        reenvioSvc.buscarPedidoRepetido = original;
        conferir('trava na transação segura sozinha', rs.map(r => r.status).sort().join() === '200,201' && await contar(c.UUID) === 1, rs.map(resumo));
    }

    console.log('\n[E] Qualquer diferença grava novo');
    const cE = await criarCliente('E', todas);
    await enviar(vend, corpo(cE));
    const itens = corpo(cE).itens;
    const variacoes = {
        quantidade: { itens: [itens[0], { ...itens[1], quantidade: 4 }] },
        item: { itens: [itens[0]] },
        valor: { itens: [itens[0], { ...itens[1], valor: 7.51 }] },
        data: { dataVenda: diaUtilFuturo(14) },
        condição: { nomeCondicaoPagamento: vista.nomeCondicao },
        observação: { observacoes: 'Portão verde' },
        hora: { horaEntrega: '14:00' },
        frete: { valorFrete: 15 },
        canal: { canalOrigem: 'WHATSAPP' },
    };
    let esperado = 1;
    for (const [nome, v] of Object.entries(variacoes)) {
        const r = await enviar(vend, corpo(cE, v));
        esperado++;
        conferir(`diferença de ${nome}: 201`, r.status === 201 && !r.body.jaExistia, resumo(r));
        const rr = await enviar(vend, corpo(cE, v));
        conferir(`   reenvio dessa variação: 200 do próprio`, rr.status === 200 && rr.body.id === r.body.id, resumo(rr));
    }
    conferir(`total de pedidos = ${esperado}`, await contar(cE.UUID) === esperado, await contar(cE.UUID));

    console.log('\n[D] Repetição consciente (duplicatasVistas) e rascunho');
    const cD = await criarCliente('D', todas);
    const d1 = await enviar(vend, corpo(cD));
    const d2 = await enviar(vend, corpo(cD, { duplicatasVistas: [d1.body.id] }));
    conferir('confirmado no aviso: grava o 2º', d2.status === 201 && d2.body.id !== d1.body.id, resumo(d2));
    const d3 = await enviar(vend, corpo(cD, { duplicatasVistas: [d1.body.id] }));
    conferir('reenvio do 2º: 200 do 2º', d3.status === 200 && d3.body.id === d2.body.id, resumo(d3));
    const d4 = await enviar(vend, corpo(cD, { duplicatasVistas: 'lixo' }));
    conferir('duplicatasVistas inválida não quebra', d4.status === 200 && d4.body.jaExistia, resumo(d4));
    const cR = await criarCliente('R', todas);
    const r1 = await enviar(vend, corpo(cR, { statusEnvio: 'ABERTO' }));
    const r2 = await enviar(vend, corpo(cR, { statusEnvio: 'ABERTO' }));
    conferir('rascunho repetido: 200', r1.status === 201 && r2.status === 200 && r2.body.id === r1.body.id, [resumo(r1), resumo(r2)]);
    const r3 = await enviar(vend, corpo(cR));
    conferir('rascunho salvo e depois ENVIAR: grava', r3.status === 201, resumo(r3));
    const r4 = await enviar(vend, corpo(cR, { statusEnvio: 'ABERTO' }));
    conferir('novo ABERTO só casa com ABERTO', r4.status === 200 && r4.body.id === r1.body.id, resumo(r4));

    console.log('\n[F] Cliente em atraso (servidor acrescenta linha na observação)');
    for (const [rotulo, usuario, extra, trecho] of [
        ['com permissão', responsavel, {}, 'se responsabiliza'],
        ['à vista sem permissão', vend, { nomeCondicaoPagamento: vista.nomeCondicao }, 'venda à vista'],
    ]) {
        for (const obs of ['Portão azul', '']) {
            const c = await criarCliente(`F ${rotulo} ${obs.length}`, todas);
            await prisma.contaReceber.create({
                data: {
                    clienteId: c.UUID, valorTotal: 900, status: 'ABERTO',
                    parcelas: { create: [{ numeroParcela: 1, valor: 900, status: 'PENDENTE', dataVencimento: new Date(Date.now() - 40 * 86400000) }] },
                },
            });
            const f1 = await enviar(usuario, corpo(c, { ...extra, observacoes: obs }));
            const f2 = await enviar(usuario, corpo(c, { ...extra, observacoes: obs }));
            conferir(`${rotulo} (obs "${obs}"): linha gravada pelo servidor`, f1.status === 201 && String(f1.body.observacoes).includes(trecho), [resumo(f1), f1.body.observacoes]);
            conferir(`${rotulo} (obs "${obs}"): reenvio reconhecido`, f2.status === 200 && f2.body.id === f1.body.id && await contar(c.UUID) === 1, resumo(f2));
            const rs = await Promise.all([1, 2].map(() => enviar(usuario, corpo(c, { ...extra, observacoes: `${obs} novo` }))));
            conferir(`${rotulo} (obs "${obs}"): simultâneos em atraso gravam 1`, rs.map(r => r.status).sort().join() === '200,201' && await contar(c.UUID) === 2, rs.map(resumo));
        }
    }

    console.log('\n[G] Primeiro cancelado / excluído');
    const cG = await criarCliente('G', todas);
    const g1 = await enviar(vend, corpo(cG));
    await pedidoService.cancelar(g1.body.id, { motivo: 'teste', usuarioId: vend.id, usuarioNome: vend.nome });
    const g2 = await enviar(vend, corpo(cG));
    conferir('cancelado: grava novo', g2.status === 201 && g2.body.id !== g1.body.id, resumo(g2));
    await prisma.pedido.update({ where: { id: g2.body.id }, data: { statusEnvio: 'EXCLUIDO' } });
    const g3 = await enviar(vend, corpo(cG));
    conferir('EXCLUIDO: grava novo', g3.status === 201, resumo(g3));
    await prisma.pedido.update({ where: { id: g3.body.id }, data: { situacaoCA: 'CANCELADO' } });
    const g4 = await enviar(vend, corpo(cG));
    conferir('situacaoCA CANCELADO (legado): grava novo', g4.status === 201, resumo(g4));

    console.log('\n[H] Bloqueio de venda sem estoque');
    const cH = await criarCliente('H', todas);
    const pEst = await criarProduto('estoque10', 10);
    const corpoH = (extra = {}) => corpo(cH, { vendedorId: travado.id, itens: [{ produtoId: pEst, quantidade: 10, valor: 5, valorBase: 5 }], ...extra });
    const h1 = await enviar(travado, corpoH());
    await espera(1500); // a reserva de estoque é recalculada em segundo plano
    // O recálculo em segundo plano é disparado dentro da transação e pode rodar antes do commit
    // (aí não enxerga o pedido). Chamado de novo aqui para o cenário não depender dessa corrida.
    await require('../services/estoqueService').recalcularPedido(h1.body.id);
    const disp = Number((await prisma.produto.findUnique({ where: { id: pEst }, select: { estoqueDisponivel: true } })).estoqueDisponivel);
    conferir('1º consumiu o estoque', h1.status === 201 && disp <= 0, [resumo(h1), disp]);
    const h2 = await enviar(travado, corpoH());
    conferir('reenvio: 200, sem "Estoque insuficiente"', h2.status === 200 && h2.body.id === h1.body.id, resumo(h2));
    const h3 = await enviar(travado, corpoH({ observacoes: 'outro pedido' }));
    conferir('pedido DIFERENTE continua barrado por estoque', h3.status === 403 && String(h3.body.error).startsWith('Estoque insuficiente'), resumo(h3));
    {
        // 1º envio termina entre a checagem de cima e a validação de estoque do 2º
        const original = reenvioSvc.buscarPedidoRepetido;
        let chamadas = 0;
        reenvioSvc.buscarPedidoRepetido = (...args) => (++chamadas === 1 ? Promise.resolve(null) : original(...args));
        const h4 = await enviar(travado, corpoH());
        reenvioSvc.buscarPedidoRepetido = original;
        conferir('gravado no meio do caminho: rechecagem responde 200 em vez de estoque', h4.status === 200 && h4.body.id === h1.body.id && chamadas === 2, [resumo(h4), chamadas]);
    }

    console.log('\n[I] Numeração de especial e bonificação');
    for (const [rotulo, extra] of [
        ['especial', { especial: true, nomeCondicaoPagamento: condEsp.nomeCondicao, tipoPagamento: 'DINHEIRO' }],
        ['bonificação', { bonificacao: true, nomeCondicaoPagamento: condBon.nomeCondicao, tipoPagamento: 'DINHEIRO' }],
    ]) {
        const c = await criarCliente(`I ${rotulo}`, todas);
        const i1 = await enviar(vend, corpo(c, extra));
        const i2 = await enviar(vend, corpo(c, extra));
        conferir(`${rotulo}: reenvio devolve o mesmo número`, i1.status === 201 && i2.status === 200 && i2.body.numero === i1.body.numero && i1.body.numero > 0, [resumo(i1), resumo(i2)]);
        const par = await Promise.all([1, 2].map(() => enviar(vend, corpo(c, { ...extra, observacoes: 'segundo' }))));
        conferir(`${rotulo}: próximo diferente (simultâneo) = número + 1, sem pular`, par.every(r => r.body.numero === i1.body.numero + 1) && new Set(par.map(r => r.body.id)).size === 1, par.map(resumo));
        const i3 = await enviar(vend, corpo(c, { ...extra, observacoes: 'terceiro' }));
        conferir(`${rotulo}: o seguinte = número + 2`, i3.body.numero === i1.body.numero + 2, resumo(i3));
        conferir(`${rotulo}: 3 pedidos`, await contar(c.UUID) === 3, await contar(c.UUID));
    }

    console.log('\n[Outros] Sem o sinal do controller e falha da própria checagem');
    {
        const c = await criarCliente('KF', todas);
        const dados = { ...corpo(c), usuarioLancamentoId: vend.id };
        const k1 = await pedidoService.criar({ ...dados });
        const k2 = await pedidoService.criar({ ...dados });
        conferir('pedidoService.criar sem opção (Kit Festa/Congelados): grava os 2, como antes', k1.id !== k2.id && !k2.jaExistia && await contar(c.UUID) === 2);

        const c1 = await criarCliente('falha-fora', todas);
        const original = reenvioSvc.buscarPedidoRepetido;
        reenvioSvc.buscarPedidoRepetido = async () => { throw new Error('falha simulada fora da transação'); };
        const s1 = await enviar(vend, corpo(c1));
        reenvioSvc.buscarPedidoRepetido = original;
        conferir('checagem de fora falha: venda grava', s1.status === 201, resumo(s1));

        const c2 = await criarCliente('falha-dentro', todas);
        const originalTx = reenvioSvc.travarEProcurar;
        reenvioSvc.travarEProcurar = async (tx) => { await tx.$queryRawUnsafe('SELECT * FROM tabela_que_nao_existe_reenvio'); };
        const s2 = await enviar(vend, corpo(c2, { especial: true, nomeCondicaoPagamento: condEsp.nomeCondicao }));
        reenvioSvc.travarEProcurar = originalTx;
        conferir('erro de SQL dentro da transação: venda grava (1 pedido, 1 conta)', s2.status === 201 && await contar(c2.UUID) === 1 && await contas(c2.UUID) === 1, resumo(s2));

        // Pedido igual JÁ gravado e a checagem de dentro da transação falha
        const c3 = await criarCliente('falha-dentro-repetido', todas);
        const t1 = await enviar(vend, corpo(c3));
        await espera(300);
        avisosWhats = 0;
        let falhouDentro = 0;
        let buscas = 0;
        reenvioSvc.travarEProcurar = async (tx) => { falhouDentro++; await tx.$queryRawUnsafe('SELECT * FROM tabela_que_nao_existe_reenvio'); };
        // a 1ª busca (controller) não acha, para o envio chegar até a transação
        reenvioSvc.buscarPedidoRepetido = (...args) => (++buscas === 1 ? Promise.resolve(null) : original(...args));
        const t2 = await enviar(vend, corpo(c3));
        conferir('falha na transação com pedido igual gravado: 200 jaExistia com o mesmo id',
            t1.status === 201 && t2.status === 200 && t2.body.jaExistia === true && t2.body.id === t1.body.id && falhouDentro === 1 && buscas === 2,
            [resumo(t1), resumo(t2), falhouDentro, buscas]);
        conferir('   sem 2º pedido, sem 2ª conta, sem WhatsApp', await contar(c3.UUID) === 1 && await contas(c3.UUID) === 1 && avisosWhats === 0,
            [await contar(c3.UUID), await contas(c3.UUID), avisosWhats]);

        // A checagem de dentro E a procura de fora falham: não bloquear a venda
        buscas = 0;
        reenvioSvc.buscarPedidoRepetido = async () => { if (++buscas === 1) return null; throw new Error('falha simulada na procura depois da transação'); };
        const t3 = await enviar(vend, corpo(c3));
        reenvioSvc.travarEProcurar = originalTx;
        reenvioSvc.buscarPedidoRepetido = original;
        conferir('falha dentro E na procura de fora: grava', t3.status === 201 && t3.body.id !== t1.body.id && buscas === 2 && await contar(c3.UUID) === 2,
            [resumo(t3), buscas, await contar(c3.UUID)]);
    }
}

async function limpar() {
    await espera(2500); // deixa os efeitos em segundo plano terminarem
    const pedidos = await prisma.pedido.findMany({ where: { clienteId: { in: criados.clientes } }, select: { id: true } });
    const ids = pedidos.map(p => p.id);
    await prisma.movimentacaoEstoque.deleteMany({ where: { OR: [{ pedidoId: { in: ids } }, { produtoId: { in: criados.produtos } }] } });
    await prisma.parcela.deleteMany({ where: { contaReceber: { clienteId: { in: criados.clientes } } } });
    await prisma.contaReceber.deleteMany({ where: { clienteId: { in: criados.clientes } } });
    await prisma.deliveryStatus.deleteMany({ where: { pedidoId: { in: ids } } });
    await prisma.pedidoItem.deleteMany({ where: { pedidoId: { in: ids } } });
    await prisma.pedido.deleteMany({ where: { id: { in: ids } } });
    await prisma.clienteInsight.deleteMany({ where: { clienteId: { in: criados.clientes } } });
    await prisma.cliente.deleteMany({ where: { UUID: { in: criados.clientes } } });
    await prisma.produto.deleteMany({ where: { id: { in: criados.produtos } } });
    await prisma.tabelaPreco.deleteMany({ where: { id: { in: criados.condicoes } } });
    await prisma.vendedor.deleteMany({ where: { id: { in: criados.vendedores } } });
    const sobra = {
        pedidos: await prisma.pedido.count({ where: { id: { in: ids } } }),
        clientes: await prisma.cliente.count({ where: { Nome: { startsWith: 'TESTE-REENVIO-' } } }),
        vendedores: await prisma.vendedor.count({ where: { nome: { startsWith: 'TESTE-REENVIO-' } } }),
        produtos: await prisma.produto.count({ where: { nome: { startsWith: 'TESTE-REENVIO-' } } }),
        condicoes: await prisma.tabelaPreco.count({ where: { id: { startsWith: 'TESTE-REENVIO-' } } }),
    };
    console.log(`\nLimpeza: ${ids.length} pedidos de teste apagados. Sobras:`, JSON.stringify(sobra));
}

(async () => {
    testarComparacao();
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => { req.user = usuarios.get(req.headers['x-teste-usuario']); next(); });
    app.use('/api/pedidos', require('../routes/pedidoRoutes'));
    const servidor = app.listen(0, '127.0.0.1');
    await new Promise(r => servidor.once('listening', r));
    base = `http://127.0.0.1:${servidor.address().port}`;
    try {
        await testarRota();
    } catch (e) {
        falhas.push(`erro no teste: ${e.message}`);
        console.error(e);
    } finally {
        try { await limpar(); } catch (e) { falhas.push(`limpeza: ${e.message}`); console.error(e); }
        servidor.close();
        await prisma.$disconnect();
    }
    console.log(`\n${ok} ok, ${falhas.length} falha(s)`);
    if (falhas.length) console.log(falhas.map(f => ` - ${f}`).join('\n'));
    process.exit(falhas.length ? 1 : 0);
})();
