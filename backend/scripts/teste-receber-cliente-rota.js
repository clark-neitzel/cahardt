/**
 * Prova da Entrega 2 da cobrança na rota ("Receber de um cliente") com Postgres de VERDADE,
 * chamando as rotas reais (cobrancasRota + caixa) montadas num express de teste.
 *
 * Prova (aceites do docs/cobranca-rota/PLANO-ENTREGA-2.md):
 *   1. 410,88 (antiga) + 468,10 recebendo 500 → 410,88 e 89,12; recebendo 300 → só a antiga;
 *   2. toque repetido e duas requisições SIMULTÂNEAS → um só registro;
 *   3. uma nota indisponível no lote → nada gravado, a resposta diz qual;
 *   4. caixa FECHADO/CONFERIDO (chave caixa_conferencia desligada e ligada) recusa registrar e
 *      desfazer; reaberto funciona; sábado com soDiasUteis olha a segunda;
 *   5. Dinheiro soma no "a prestar", Pix/Cartão não; baixa só no Caixa (cada nota para baixar);
 *   6. boleto ativo vira aviso; 8. pedido em carga com entrega pendente fica travado para todos (própria carga, alheia, admin, inserir);
 *   9. excluir da carga / "não consegui cobrar" disputando com o registro nunca apagam nem
 *      sobrescrevem um recebimento (corrida real, FOR UPDATE);
 *  10. usuário sem Pode_Cobrar_Titulo_Rota leva 403.
 *
 * Cria e APAGA os próprios dados (prefixo TESTE-RCLI) e restaura a chave caixa_conferencia.
 * ⛔ SÓ RODA NO BANCO LOCAL/DE TESTE (trava em exigir-banco-local.js).
 *
 * Rodar (banco de teste próprio, conexões baixas):
 *   DATABASE_URL="postgresql://USUARIO@localhost:5432/hardt_receber_teste?connection_limit=5" \
 *   ADMIN_SECRET=x node backend/scripts/teste-receber-cliente-rota.js
 */
require('dotenv').config();
require('./exigir-banco-local')('teste-receber-cliente-rota.js');

const express = require('express');
const jwt = require('jsonwebtoken');
const { mock } = require('node:test');
const prisma = require('../config/database');
const JWT_SECRET = require('../config/jwtSecret');
const cfgCaixa = require('../config/caixaConferenciaConfig');

const MARCA = `TESTE-RCLI-${Date.now()}`;
const num = (v) => Number(v || 0);
const round2 = (v) => Math.round(num(v) * 100) / 100;
let falhas = 0;
const ok = (rotulo, cond, extra = '') => {
    console.log(`  ${cond ? '✅' : '❌'} ${rotulo}${extra ? ` — ${extra}` : ''}`);
    if (!cond) falhas++;
};
const hojeSP = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const dia = (offset) => { const d = new Date(`${hojeSP()}T12:00:00-03:00`); d.setDate(d.getDate() + offset); return d; };

let servidor, base;
const tokens = {};
const usuarios = {};
const criados = { clientes: [], pedidos: [], contas: [], embarques: [], vendedores: [] };
let chaveOriginal;

async function subirServidor() {
    const app = express();
    app.use(express.json());
    app.use('/api/caixa', require('../routes/caixa'));
    app.use('/api/cobrancas-rota', require('../routes/cobrancasRota'));
    await new Promise((r) => { servidor = app.listen(0, r); });
    base = `http://127.0.0.1:${servidor.address().port}`;
}

const api = async (metodo, rota, corpo, quem = 'mot') => {
    const res = await fetch(base + rota, {
        method: metodo,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens[quem]}` },
        body: corpo ? JSON.stringify(corpo) : undefined
    });
    let json = null;
    try { json = await res.json(); } catch (_) { /* 204 */ }
    return { status: res.status, body: json };
};

async function criarUsuario(chave, permissoes) {
    const v = await prisma.vendedor.create({ data: { id: `${MARCA}-${chave}`, nome: `${MARCA} ${chave}`, permissoes } });
    usuarios[chave] = v;
    criados.vendedores.push(v.id);
    tokens[chave] = jwt.sign({ id: v.id, nome: v.nome }, JWT_SECRET, { expiresIn: '2h' });
}

async function criarCliente(sufixo) {
    const c = await prisma.cliente.create({
        data: { UUID: `${MARCA}-${sufixo}`, Nome: `${MARCA} ${sufixo}`, NomeFantasia: `${MARCA} ${sufixo}`, Condicao_de_pagamento: 'AVISTA_DIN' }
    });
    criados.clientes.push(c.UUID);
    return c;
}

let produto;
let seqPedido = Math.floor(Date.now() / 1000) % 90000 * 10;
/** Uma nota (pedido faturado + conta + 1 parcela). `entrega`: ENTREGUE | PENDENTE; `carga`: vendedor dono da carga do pedido. */
async function criarNota(cliente, { valor, vencOffset = -20, entrega = 'ENTREGUE', carga = null, cancelado = false, boleto = false }) {
    let embarqueId = null;
    if (carga) {
        const e = await prisma.embarque.create({ data: { dataSaida: new Date(), responsavelId: usuarios[carga].id } });
        criados.embarques.push(e.id);
        embarqueId = e.id;
    }
    const pedido = await prisma.pedido.create({
        data: {
            numero: 900000 + (++seqPedido),
            dataVenda: dia(vencOffset - 5), clienteId: cliente.UUID, vendedorId: usuarios.op.id,
            especial: false, statusEnvio: 'RECEBIDO', situacaoCA: 'FATURADO', cancelado,
            statusEntrega: entrega, dataEntrega: entrega === 'ENTREGUE' ? dia(vencOffset - 4) : null,
            embarqueId,
            tipoPagamento: 'BOLETO_BANCARIO', nomeCondicaoPagamento: '7 dias - Boleto', primeiroVencimento: dia(vencOffset),
            itens: { create: [{ produtoId: produto.id, quantidade: 1, valor, valorBase: valor }] }
        }
    });
    criados.pedidos.push(pedido.id);
    const conta = await prisma.contaReceber.create({
        data: {
            pedidoId: pedido.id, clienteId: cliente.UUID, origem: 'FATURADO_CA', valorTotal: valor, status: 'ABERTO',
            parcelas: { create: [{ numeroParcela: 1, valor, dataVencimento: dia(vencOffset), status: 'PENDENTE' }] }
        },
        include: { parcelas: true }
    });
    criados.contas.push(conta.id);
    if (boleto) {
        await prisma.cobrancaAsaas.create({
            data: { asaasPaymentId: `${MARCA}-bol-${conta.id}`, tipo: 'BOLETO', status: 'EXPIRADO', valor, clienteId: cliente.UUID, pedidoId: pedido.id, parcelaId: conta.parcelas[0].id }
        });
    }
    return { pedido, conta, parcela: conta.parcelas[0], parcelaId: conta.parcelas[0].id };
}

const cobrancasDe = (parcelaIds) => prisma.cobrancaRota.findMany({ where: { parcelaId: { in: parcelaIds } }, orderBy: { createdAt: 'asc' } });
const receber = (cliente, parcelaIds, valor, forma = 'Dinheiro', quem = 'mot') =>
    api('POST', '/api/cobrancas-rota/receber', { clienteId: cliente.UUID, parcelaIds, valor, formaPagamentoNome: forma }, quem);
const setCaixa = (quem, status, dinheiroConferido = false, data = hojeSP()) => prisma.caixaDiario.upsert({
    where: { vendedorId_dataReferencia: { vendedorId: usuarios[quem].id, dataReferencia: data } },
    update: { status, dinheiroConferido }, create: { vendedorId: usuarios[quem].id, dataReferencia: data, status, dinheiroConferido }
});
const setChave = async (valor) => {
    await prisma.appConfig.upsert({ where: { key: 'caixa_conferencia' }, update: { value: valor }, create: { key: 'caixa_conferencia', value: valor } });
    cfgCaixa.limparCache();
};

async function main() {
    console.log(`\n=== ${MARCA} ===`);
    produto = await prisma.produto.findFirst({ where: { ativo: true } });
    if (!produto) throw new Error('Nenhum produto no banco de teste.');
    chaveOriginal = await prisma.appConfig.findUnique({ where: { key: 'caixa_conferencia' } });
    await subirServidor();
    const COBRADOR = { Pode_Cobrar_Titulo_Rota: true };
    await criarUsuario('op', { admin: true });                                            // operador do Caixa (baixa)
    await criarUsuario('mot', COBRADOR);                                                   // motorista comum
    await criarUsuario('mot2', COBRADOR);
    await criarUsuario('mot3', COBRADOR);
    await criarUsuario('esc', { Pode_Acessar_Embarque: true, Pode_Editar_Caixa: true });   // escritório
    await criarUsuario('prod', { Pode_Ver_Receitas: true });                               // perfil Produção
    await setChave({});

    // ── [1] aceite 1: alocação ──────────────────────────────────────────────────────
    console.log('\n[1] 410,88 (antiga) + 468,10 recebendo 500 / recebendo 300');
    const cli1 = await criarCliente('C1');
    const antiga = await criarNota(cli1, { valor: 410.88, vencOffset: -40 });
    const nova = await criarNota(cli1, { valor: 468.10, vencOffset: -10 });
    // a ordem das notas na seleção NÃO manda: a mais antiga é abatida primeiro
    const r1 = await receber(cli1, [nova.parcelaId, antiga.parcelaId], 500);
    ok('500 aceito (200)', r1.status === 200, JSON.stringify(r1.body).slice(0, 300));
    ok('itens: 410,88 na antiga e 89,12 na nova',
        r1.body?.itens?.length === 2 && r1.body.itens[0].parcelaId === antiga.parcelaId && r1.body.itens[0].valorAplicado === 410.88
        && r1.body.itens[1].parcelaId === nova.parcelaId && r1.body.itens[1].valorAplicado === 89.12, JSON.stringify(r1.body?.itens?.map(i => i.valorAplicado)));
    ok('sobra em aberto da nova = 378,98 (saldoRestante); da antiga = 0',
        r1.body?.itens?.[1]?.saldoRestante === 378.98 && r1.body?.itens?.[0]?.saldoRestante === 0);
    ok('total 500, repetido false, sem naoAplicadas', r1.body?.total === 500 && r1.body?.repetido === false && r1.body?.naoAplicadas?.length === 0);
    const cobs1 = await cobrancasDe([antiga.parcelaId, nova.parcelaId]);
    ok('no banco: 2 cobranças COBRADA em Dinheiro, de hoje, do motorista, com o mesmo instante',
        cobs1.length === 2 && cobs1.every(c => c.status === 'COBRADA' && c.formaPagamentoNome === 'Dinheiro' && c.dataReferencia === hojeSP()
            && c.cobradoPorId === usuarios.mot.id && c.destinadoParaId === usuarios.mot.id && c.embarqueId === null)
        && cobs1[0].cobradoEm.getTime() === cobs1[1].cobradoEm.getTime(),
        cobs1.map(c => `${num(c.valorCobrado)}`).join(' + '));
    const pAntiga = await prisma.parcela.findUnique({ where: { id: antiga.parcelaId } });
    ok('NADA foi baixado: parcelas continuam PENDENTE sem valorPago (baixa só no Caixa)', pAntiga.status === 'PENDENTE' && pAntiga.valorPago === null);

    const cli1b = await criarCliente('C1B');
    const antigaB = await criarNota(cli1b, { valor: 410.88, vencOffset: -40 });
    const novaB = await criarNota(cli1b, { valor: 468.10, vencOffset: -10 });
    const r1b = await receber(cli1b, [antigaB.parcelaId, novaB.parcelaId], 300);
    ok('300: só a antiga, parcial (300 de 410,88; falta 110,88)',
        r1b.status === 200 && r1b.body.itens.length === 1 && r1b.body.itens[0].valorAplicado === 300 && r1b.body.itens[0].saldoRestante === 110.88,
        JSON.stringify(r1b.body?.itens));
    ok('a nota nova vai em naoAplicadas e NÃO é gravada',
        r1b.body.naoAplicadas.length === 1 && r1b.body.naoAplicadas[0].parcelaId === novaB.parcelaId
        && (await cobrancasDe([novaB.parcelaId])).length === 0);
    const cli1c = await criarCliente('C1C');
    const antigaC = await criarNota(cli1c, { valor: 410.88, vencOffset: -40 });
    const novaC = await criarNota(cli1c, { valor: 468.10, vencOffset: -10 });
    const rMais = await receber(cli1c, [antigaC.parcelaId, novaC.parcelaId], 878.99);
    ok('R$ 878,99 (1 centavo acima do total das duas) → 400 VALOR_INVALIDO e nada gravado',
        rMais.status === 400 && rMais.body.codigo === 'VALOR_INVALIDO' && (await cobrancasDe([antigaC.parcelaId, novaC.parcelaId])).length === 0, `${rMais.status} ${rMais.body?.codigo}`);
    const rTotal = await receber(cli1c, [antigaC.parcelaId, novaC.parcelaId], 878.98);
    ok('R$ 878,98 (o total exato) → quita as duas, sobra 0 em cada',
        rTotal.status === 200 && rTotal.body.itens.length === 2 && rTotal.body.itens.every(i => i.saldoRestante === 0), JSON.stringify(rTotal.body?.itens?.map(i => [i.valorAplicado, i.saldoRestante])));

    // ── [2] aceite 2: repetido e simultâneo ─────────────────────────────────────────
    console.log('\n[2] Toque repetido e requisições simultâneas');
    const rRep = await receber(cli1, [antiga.parcelaId, nova.parcelaId], 500);
    ok('mesmo recebimento de novo → 200 repetido:true', rRep.status === 200 && rRep.body.repetido === true, JSON.stringify(rRep.body).slice(0, 200));
    ok('repetido devolve os mesmos itens/cobrancaIds', JSON.stringify(rRep.body.itens.map(i => i.cobrancaId)) === JSON.stringify(r1.body.itens.map(i => i.cobrancaId)));
    ok('continuam 2 registros no banco', (await cobrancasDe([antiga.parcelaId, nova.parcelaId])).length === 2);
    const rOutroValor = await receber(cli1, [antiga.parcelaId, nova.parcelaId], 300);
    ok('mesmas notas com OUTRO valor → 409 JA_REGISTRADO', rOutroValor.status === 409 && rOutroValor.body.codigo === 'JA_REGISTRADO', `${rOutroValor.status} ${rOutroValor.body?.codigo}`);

    let corridasOk = true;
    for (let i = 0; i < 6; i++) {
        const cli = await criarCliente(`C2-${i}`);
        const a = await criarNota(cli, { valor: 100, vencOffset: -30 });
        const b = await criarNota(cli, { valor: 200, vencOffset: -5 });
        const [x, y] = await Promise.all([receber(cli, [a.parcelaId, b.parcelaId], 250), receber(cli, [a.parcelaId, b.parcelaId], 250)]);
        const feitas = await cobrancasDe([a.parcelaId, b.parcelaId]);
        const bom = x.status === 200 && y.status === 200 && [x.body.repetido, y.body.repetido].sort().join() === 'false,true'
            && feitas.length === 2 && num(feitas[0].valorCobrado) === 100 && num(feitas[1].valorCobrado) === 150;
        if (!bom) { corridasOk = false; console.log('     rodada', i, x.status, y.status, x.body?.repetido, y.body?.repetido, feitas.length); }
    }
    ok('6 rodadas de duas requisições simultâneas: sempre UM registro (uma grava, a outra é repetido:true)', corridasOk);

    // ── [3] aceite 3: nota indisponível no lote ─────────────────────────────────────
    console.log('\n[3] Uma nota indisponível no lote: nada é gravado');
    const cli3 = await criarCliente('C3');
    const n3a = await criarNota(cli3, { valor: 100, vencOffset: -30 });
    const n3b = await criarNota(cli3, { valor: 200, vencOffset: -20, cancelado: true });
    const n3c = await criarNota(cli3, { valor: 50, vencOffset: -10 });
    const r3 = await receber(cli3, [n3a.parcelaId, n3b.parcelaId, n3c.parcelaId], 120);
    ok('409 TITULO_INDISPONIVEL', r3.status === 409 && r3.body.codigo === 'TITULO_INDISPONIVEL', `${r3.status} ${r3.body?.codigo}`);
    ok('a lista diz QUAL nota e por quê', r3.body?.itens?.length === 1 && r3.body.itens[0].parcelaId === n3b.parcelaId
        && r3.body.itens[0].codigo === 'PEDIDO_CANCELADO' && !!r3.body.itens[0].motivo && !!r3.body.itens[0].numeroExibicao, JSON.stringify(r3.body?.itens));
    ok('NADA gravado nas outras notas do lote', (await cobrancasDe([n3a.parcelaId, n3b.parcelaId, n3c.parcelaId])).length === 0);
    const rAlheia = await receber(cli3, [n3a.parcelaId, antiga.parcelaId], 10);
    ok('nota de OUTRO cliente na seleção → 400 CLIENTE_DIVERGENTE', rAlheia.status === 400 && rAlheia.body.codigo === 'CLIENTE_DIVERGENTE', `${rAlheia.status} ${rAlheia.body?.codigo}`);

    // ── [4] aceite 4: caixa fechado/conferido ───────────────────────────────────────
    console.log('\n[4] Caixa FECHADO/CONFERIDO: recusa registrar e desfazer; reaberto funciona');
    for (const ligada of [false, true]) {
        await setChave(ligada ? { ativo: true, desde: '2020-01-01' } : {});
        for (const status of ['FECHADO', 'CONFERIDO']) {
            const rotulo = `chave ${ligada ? 'LIGADA' : 'DESLIGADA'}, caixa ${status}`;
            const cli = await criarCliente(`C4-${ligada}-${status}`);
            const n = await criarNota(cli, { valor: 80, vencOffset: -15 });
            // um recebimento feito ANTES de o caixa fechar, para tentar desfazer depois
            const cliD = await criarCliente(`C4D-${ligada}-${status}`);
            const nd = await criarNota(cliD, { valor: 60, vencOffset: -15 });
            await setCaixa('mot', 'ABERTO');
            const feito = await receber(cliD, [nd.parcelaId], 60);
            const idDesfazer = feito.body?.itens?.[0]?.cobrancaId;
            await setCaixa('mot', status);

            const r = await receber(cli, [n.parcelaId], 80);
            ok(`${rotulo}: registrar → 409 CAIXA_FECHADO`, r.status === 409 && r.body.codigo === 'CAIXA_FECHADO', `${r.status} ${r.body?.codigo} ${r.body?.error}`);
            ok(`${rotulo}: nada gravado`, (await cobrancasDe([n.parcelaId])).length === 0);
            const avulsa = await api('POST', '/api/cobrancas-rota/avulsa/cobrar', { parcelaId: n.parcelaId, valor: 80, formaPagamentoNome: 'Dinheiro' });
            ok(`${rotulo}: avulsa também recusa`, avulsa.status === 409 && avulsa.body.codigo === 'CAIXA_FECHADO', `${avulsa.status}`);
            const d = await api('POST', `/api/cobrancas-rota/${idDesfazer}/desfazer`, {});
            ok(`${rotulo}: desfazer COBRADA → 409 CAIXA_FECHADO`, d.status === 409 && d.body.codigo === 'CAIXA_FECHADO', `${d.status} ${d.body?.codigo}`);
            ok(`${rotulo}: o registro continua lá`, (await cobrancasDe([nd.parcelaId])).length === 1);
            const minhas = await api('GET', '/api/cobrancas-rota/minhas');
            ok(`${rotulo}: /minhas traz caixa.fechado=true com a mensagem`, minhas.body?.caixa?.fechado === true && minhas.body.caixa.status === status && /fechado/.test(minhas.body.caixa.mensagem || ''), JSON.stringify(minhas.body?.caixa));

            await setCaixa('mot', 'ABERTO');
            const aberto = await receber(cli, [n.parcelaId], 80);
            ok(`${rotulo}: reaberto → registra`, aberto.status === 200, `${aberto.status}`);
            const desf = await api('POST', `/api/cobrancas-rota/${idDesfazer}/desfazer`, {});
            ok(`${rotulo}: reaberto → desfaz`, desf.status === 200, `${desf.status} ${desf.body?.error || ''}`);
        }
    }
    // dinheiro já conferido com o caixa ainda ABERTO: permite e avisa
    await setChave({});
    const cli4c = await criarCliente('C4C');
    const n4c = await criarNota(cli4c, { valor: 70, vencOffset: -15 });
    await setCaixa('mot', 'ABERTO', true);
    const r4c = await receber(cli4c, [n4c.parcelaId], 70);
    ok('dinheiroConferido com caixa ABERTO: registra e devolve aviso CAIXA_CONFERIDO',
        r4c.status === 200 && r4c.body.avisos.some(a => a.codigo === 'CAIXA_CONFERIDO'), JSON.stringify(r4c.body?.avisos));
    await setCaixa('mot', 'ABERTO', false);

    // sábado + soDiasUteis: o registro olha o caixa da SEGUNDA
    console.log('\n[4b] Sábado com soDiasUteis olha o caixa da segunda');
    await setChave({ soDiasUteis: true });
    const cliS = await criarCliente('C4S');
    const nS1 = await criarNota(cliS, { valor: 90, vencOffset: -15 });
    const nS2 = await criarNota(cliS, { valor: 90, vencOffset: -14 });
    await setCaixa('mot', 'FECHADO', false, '2026-11-30');   // segunda fechada
    mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-28T15:00:00Z') });   // sábado
    try {
        const rS = await receber(cliS, [nS1.parcelaId], 90);
        ok('sábado, segunda FECHADA → 409 CAIXA_FECHADO', rS.status === 409 && rS.body.codigo === 'CAIXA_FECHADO', `${rS.status} ${rS.body?.codigo}`);
        await setCaixa('mot', 'ABERTO', false, '2026-11-30');
        await setCaixa('mot', 'FECHADO', false, '2026-11-28');     // só o sábado fechado (nem existe como caixa)
        const rS2 = await receber(cliS, [nS2.parcelaId], 90);
        ok('sábado, segunda ABERTA (sábado "fechado" é ignorado) → registra', rS2.status === 200, `${rS2.status} ${rS2.body?.codigo || ''}`);
        const cobS = await cobrancasDe([nS2.parcelaId]);
        ok('o registro guarda o dia real (sábado)', cobS[0]?.dataReferencia === '2026-11-28', cobS[0]?.dataReferencia);
    } finally {
        mock.timers.reset();
    }
    await prisma.caixaDiario.deleteMany({ where: { vendedorId: usuarios.mot.id, dataReferencia: { in: ['2026-11-30', '2026-11-28'] } } });
    await setChave({});

    // ── [5] aceite 5: a prestar e baixa só no Caixa ─────────────────────────────────
    console.log('\n[5] Dinheiro soma no "a prestar"; Pix/Cartão não; baixa só no Caixa');
    const cli5 = await criarCliente('C5');
    const n5a = await criarNota(cli5, { valor: 120, vencOffset: -30 });
    const n5b = await criarNota(cli5, { valor: 80, vencOffset: -20 });
    const n5c = await criarNota(cli5, { valor: 60, vencOffset: -10 });
    const aPrestar = async () => (await api('GET', `/api/caixa/resumo?data=${hojeSP()}&vendedorId=${usuarios.mot3.id}`, null, 'op')).body;
    const antes = await aPrestar();
    const rPix = await receber(cli5, [n5c.parcelaId], 60, 'Pix', 'mot3');
    const depoisPix = await aPrestar();
    ok('Pix registrado: a prestar NÃO muda', rPix.status === 200 && depoisPix.valorAPrestar === antes.valorAPrestar, `${antes.valorAPrestar} -> ${depoisPix.valorAPrestar}`);
    const rDin = await receber(cli5, [n5a.parcelaId, n5b.parcelaId], 150, 'Dinheiro', 'mot3');
    const depoisDin = await aPrestar();
    ok('Dinheiro 150: a prestar sobe exatamente 150', rDin.status === 200 && round2(depoisDin.valorAPrestar - antes.valorAPrestar) === 150, `${antes.valorAPrestar} -> ${depoisDin.valorAPrestar}`);
    ok('no Caixa cada nota aparece como linha para baixar (3 linhas, COBRADA)',
        depoisDin.cobrancasRota.itens.length === 3 && depoisDin.cobrancasRota.itens.every(i => i.status === 'COBRADA')
        && depoisDin.cobrancasRota.totalDinheiro === 150 && depoisDin.cobrancasRota.totalOutros === 60 && depoisDin.cobrancasRota.semBaixa === 3,
        JSON.stringify({ t: depoisDin.cobrancasRota.totalDinheiro, o: depoisDin.cobrancasRota.totalOutros, sb: depoisDin.cobrancasRota.semBaixa }));
    const idsCx = depoisDin.cobrancasRota.itens.map(i => i.id);
    const baixa = await api('POST', '/api/caixa/cobrancas-rota/baixar', { ids: idsCx }, 'op');
    const resultadosBaixa = baixa.body?.resultados || [];
    ok('baixa pelo Caixa: as 3 notas baixaram', baixa.status === 200 && resultadosBaixa.length === 3 && resultadosBaixa.every(r => r.status === 'OK'), JSON.stringify(resultadosBaixa.map(r => r.status)));
    const pa = await prisma.parcela.findUnique({ where: { id: n5a.parcelaId } });
    const pb = await prisma.parcela.findUnique({ where: { id: n5b.parcelaId } });
    const pc = await prisma.parcela.findUnique({ where: { id: n5c.parcelaId } });
    ok('Dinheiro quitou 120 e abateu 30 da de 80 (PARCIAL); Pix só informado (continua PENDENTE)',
        pa.status === 'PAGO' && pb.status === 'PARCIAL' && num(pb.valorPago) === 30 && pc.status === 'PENDENTE' && pc.valorPago === null,
        `${pa.status} / ${pb.status} ${num(pb.valorPago)} / ${pc.status}`);

    // ── [6] aceite 6: boleto ativo ──────────────────────────────────────────────────
    console.log('\n[6] Boleto ativo vira aviso (antes e depois)');
    const cli6 = await criarCliente('C6');
    const n6 = await criarNota(cli6, { valor: 100, vencOffset: -12, boleto: true });
    const busca6 = await api('GET', `/api/cobrancas-rota/parcelas-abertas?clienteId=${encodeURIComponent(cli6.UUID)}&para=cobrar`);
    ok('busca mostra o aviso BOLETO_ATIVO na nota', busca6.status === 200 && busca6.body[0]?.avisos?.some(a => a.codigo === 'BOLETO_ATIVO') && busca6.body[0].bloqueada === false, JSON.stringify(busca6.body[0]?.avisos));
    const r6 = await receber(cli6, [n6.parcelaId], 40);
    ok('o sucesso devolve o aviso BOLETO_ATIVO (e registra mesmo assim, é só aviso)', r6.status === 200 && r6.body.avisos.some(a => a.codigo === 'BOLETO_ATIVO'), JSON.stringify(r6.body?.avisos));

    // ── [8] aceite 8: pedido em carga com a entrega pendente fica travado para TODOS ─────────
    console.log('\n[8] Pedido em carga com entrega ainda pendente: travado (própria carga, carga alheia, admin, escritório)');
    const cli8 = await criarCliente('C8');
    const n8velha = await criarNota(cli8, { valor: 100, vencOffset: -30 });
    const n8entrega = await criarNota(cli8, { valor: 150, vencOffset: 0, entrega: 'PENDENTE', carga: 'mot' });
    const n8outro = await criarNota(cli8, { valor: 70, vencOffset: -3, entrega: 'PENDENTE', carga: 'mot2' });
    const n8entregue = await criarNota(cli8, { valor: 40, vencOffset: -5, entrega: 'ENTREGUE', carga: 'mot2' }); // entrega finalizada, sem pagar
    const n8semCarga = await criarNota(cli8, { valor: 30, vencOffset: -2, entrega: 'PENDENTE' });              // ainda não entrou em carga
    const busca8 = await api('GET', `/api/cobrancas-rota/parcelas-abertas?clienteId=${encodeURIComponent(cli8.UUID)}&para=cobrar`);
    const porId = Object.fromEntries((busca8.body || []).map(t => [t.parcelaId, t]));
    ok('busca: a entrega pendente da MINHA carga vem travada com o motivo',
        porId[n8entrega.parcelaId]?.bloqueada === true && porId[n8entrega.parcelaId].codigoBloqueio === 'ENTREGA_DA_MINHA_CARGA' && /entregue por você/.test(porId[n8entrega.parcelaId].motivoBloqueio),
        JSON.stringify(porId[n8entrega.parcelaId]?.codigoBloqueio));
    ok('busca: a pendente da carga de OUTRO motorista também vem TRAVADA (ENTREGA_EM_CARGA, com carga # e nome)',
        porId[n8outro.parcelaId]?.bloqueada === true && porId[n8outro.parcelaId].codigoBloqueio === 'ENTREGA_EM_CARGA'
        && /carga #\d+ de .*ainda não foi entregue/.test(porId[n8outro.parcelaId].motivoBloqueio), JSON.stringify(porId[n8outro.parcelaId]?.motivoBloqueio));
    ok('busca: entrega já finalizada (sem pagar) e pedido que ainda não entrou em carga seguem livres; este só com aviso',
        porId[n8entregue.parcelaId]?.bloqueada === false && porId[n8semCarga.parcelaId]?.bloqueada === false
        && porId[n8semCarga.parcelaId].avisos.some(a => a.codigo === 'NAO_ENTREGUE'));
    const buscaAdmin = await api('GET', `/api/cobrancas-rota/parcelas-abertas?clienteId=${encodeURIComponent(cli8.UUID)}&para=cobrar`, null, 'op');
    const porIdAdmin = Object.fromEntries((buscaAdmin.body || []).map(t => [t.parcelaId, t]));
    ok('admin também não passa (as duas pendentes em carga seguem travadas)',
        porIdAdmin[n8entrega.parcelaId]?.bloqueada === true && porIdAdmin[n8outro.parcelaId]?.codigoBloqueio === 'ENTREGA_EM_CARGA');
    const r8 = await receber(cli8, [n8velha.parcelaId, n8entrega.parcelaId], 100);
    ok('receber com a da própria carga marcada → 409 TITULO_INDISPONIVEL ENTREGA_DA_MINHA_CARGA, nada gravado',
        r8.status === 409 && r8.body.itens?.[0]?.codigo === 'ENTREGA_DA_MINHA_CARGA' && (await cobrancasDe([n8velha.parcelaId, n8entrega.parcelaId])).length === 0, `${r8.status}`);
    const r8b = await receber(cli8, [n8velha.parcelaId, n8outro.parcelaId], 100);
    ok('receber com a da carga de OUTRO motorista marcada → 409 ENTREGA_EM_CARGA, nada gravado',
        r8b.status === 409 && r8b.body.itens?.[0]?.codigo === 'ENTREGA_EM_CARGA' && (await cobrancasDe([n8velha.parcelaId, n8outro.parcelaId])).length === 0, `${r8b.status}`);
    const av8 = await api('POST', '/api/cobrancas-rota/avulsa/cobrar', { parcelaId: n8outro.parcelaId, valor: 70, formaPagamentoNome: 'Dinheiro' });
    ok('avulsa/cobrar da nota na carga de outro motorista → recusada (409) e nada gravado',
        av8.status >= 400 && (await cobrancasDe([n8outro.parcelaId])).length === 0, `${av8.status} ${JSON.stringify(av8.body).slice(0, 120)}`);
    const ins8 = await api('POST', `/api/cobrancas-rota/embarque/${n8entrega.pedido.embarqueId}`, { parcelaIds: [n8outro.parcelaId, n8entrega.parcelaId] }, 'esc');
    ok('escritório pendurar as duas notas em carga pendente → as duas recusadas com ENTREGA_EM_CARGA, nada criado',
        ins8.status === 200 && ins8.body.criadas === 0 && ins8.body.recusadas.length === 2 && ins8.body.recusadas.every(x => x.codigo === 'ENTREGA_EM_CARGA'), JSON.stringify(ins8.body));
    const dev8 = await api('GET', `/api/cobrancas-rota/clientes-devendo?ids=${encodeURIComponent(cli8.UUID)}`);
    ok('clientes-devendo só conta o que está livre: velha 100 + entregue 40 + sem carga 30 (nenhuma das duas em carga pendente)',
        dev8.status === 200 && dev8.body[cli8.UUID]?.quantidade === 3 && dev8.body[cli8.UUID].total === 170, JSON.stringify(dev8.body));
    const dev8b = await api('GET', `/api/cobrancas-rota/clientes-devendo?ids=${encodeURIComponent(cli8.UUID)}`, null, 'mot2');
    ok('para o OUTRO motorista é igual: a entrega do primeiro e a dele própria continuam fora',
        dev8b.body[cli8.UUID]?.quantidade === 3 && dev8b.body[cli8.UUID].total === 170, JSON.stringify(dev8b.body));
    // cobrança JÁ pendurada na carga de mot, cuja nota depois passou a estar em carga pendente de OUTRO motorista
    const cli8c = await criarCliente('C8c');
    const n8c = await criarNota(cli8c, { valor: 90, vencOffset: -10 });
    const carga8c = await prisma.embarque.create({ data: { dataSaida: new Date(), responsavelId: usuarios.mot.id } });
    criados.embarques.push(carga8c.id);
    const pend8c = await prisma.cobrancaRota.create({ data: { parcelaId: n8c.parcelaId, embarqueId: carga8c.id, criadoPorId: usuarios.esc.id } });
    const minhas8a = await api('GET', '/api/cobrancas-rota/minhas');
    ok('antes: a cobrança pendurada (nota entregue) está na lista de trabalho do motorista',
        minhas8a.status === 200 && JSON.stringify(minhas8a.body).includes(pend8c.id) && !(minhas8a.body.indisponiveis || []).some(i => i.id === pend8c.id), `${minhas8a.status}`);
    const cargaAlheia8c = await prisma.embarque.create({ data: { dataSaida: new Date(), responsavelId: usuarios.mot2.id } });
    criados.embarques.push(cargaAlheia8c.id);
    await prisma.pedido.update({ where: { id: n8c.pedido.id }, data: { statusEntrega: 'PENDENTE', dataEntrega: null, embarqueId: cargaAlheia8c.id } });
    const minhas8b = await api('GET', '/api/cobrancas-rota/minhas');
    const indisp8 = (minhas8b.body.indisponiveis || []).find(i => i.id === pend8c.id);
    ok('depois que o pedido entrou em carga pendente de outro motorista: /minhas põe em indisponiveis com ENTREGA_EM_CARGA e o motivo',
        indisp8?.codigoBloqueio === 'ENTREGA_EM_CARGA' && /ainda não foi entregue/.test(indisp8.motivoBloqueio), JSON.stringify(indisp8));
    const cob8c = await api('POST', `/api/cobrancas-rota/${pend8c.id}/cobrar`, { valor: 90, formaPagamentoNome: 'Dinheiro' });
    ok('/:id/cobrar da cobrança pendurada → recusada com o motivo, continua PENDENTE',
        cob8c.status === 409 && /ainda não foi entregue/.test(JSON.stringify(cob8c.body))
        && (await prisma.cobrancaRota.findUnique({ where: { id: pend8c.id } })).status === 'PENDENTE', `${cob8c.status} ${JSON.stringify(cob8c.body).slice(0, 100)}`);
    await prisma.pedido.update({ where: { id: n8c.pedido.id }, data: { statusEntrega: 'ENTREGUE', dataEntrega: new Date() } });
    const cob8d = await api('POST', `/api/cobrancas-rota/${pend8c.id}/cobrar`, { valor: 90, formaPagamentoNome: 'Dinheiro' });
    ok('entrega finalizada (sem pagar) → a mesma cobrança volta a poder ser cobrada (200)', cob8d.status === 200, `${cob8d.status} ${JSON.stringify(cob8d.body).slice(0, 100)}`);
    const devMuitos = await api('GET', `/api/cobrancas-rota/clientes-devendo?ids=${Array.from({ length: 101 }, (_, i) => `x${i}`).join(',')}`);
    ok('clientes-devendo com mais de 100 ids → 400', devMuitos.status === 400, `${devMuitos.status}`);

    // ── [9] aceite 9: excluir / não consegui cobrar disputando com o registro ────────
    console.log('\n[9] Excluir da carga e "não consegui cobrar" simultâneos a um registro nunca perdem o recebimento');
    const RODADAS = 24;
    for (const disputa of ['excluir', 'nao-cobrada']) {
        let invariantes = true;
        let ganhouRegistro = 0, ganhouOutro = 0;
        for (let i = 0; i < RODADAS; i++) {
            const cli = await criarCliente(`C9-${disputa}-${i}`);
            const n = await criarNota(cli, { valor: 100, vencOffset: -10 });
            const carga = await prisma.embarque.create({ data: { dataSaida: new Date(), responsavelId: usuarios.mot.id } });
            criados.embarques.push(carga.id);
            const pend = await prisma.cobrancaRota.create({ data: { parcelaId: n.parcelaId, embarqueId: carga.id, criadoPorId: usuarios.esc.id } });
            // o registro e a disputa saem juntos; o desencontro (de -9 a +9 ms) muda a cada rodada,
            // ora o registro sai na frente, ora a disputa — para as duas ordens acontecerem de verdade
            const desencontro = (i % 7 - 3) * 3;
            const atrasar = (ms, fn) => new Promise(r => setTimeout(r, Math.max(0, ms))).then(fn);
            const disputaPromessa = atrasar(desencontro, () => (disputa === 'excluir'
                ? api('DELETE', `/api/cobrancas-rota/${pend.id}`, null, 'esc')
                : api('POST', `/api/cobrancas-rota/${pend.id}/nao-cobrada`, { responsavelTipo: 'ESCRITORIO' }, 'mot')));
            const [rr, rd] = await Promise.all([atrasar(-desencontro, () => receber(cli, [n.parcelaId], 100)), disputaPromessa]);
            const linhas = await cobrancasDe([n.parcelaId]);
            const cobradas = linhas.filter(l => l.status === 'COBRADA');
            const bom = rr.status === 200 && cobradas.length === 1 && num(cobradas[0].valorCobrado) === 100
                && !linhas.some(l => l.status === 'NAO_COBRADA' && l.valorCobrado !== null)
                && (disputa === 'excluir' ? [204, 409, 404].includes(rd.status) : [200, 409].includes(rd.status));
            if (!bom) { invariantes = false; console.log('     rodada', i, 'receber', rr.status, disputa, rd.status, linhas.map(l => `${l.status}:${l.valorCobrado}`)); }
            if (rd.status === 409) ganhouRegistro++; else ganhouOutro++;
        }
        ok(`${disputa}: em ${RODADAS} rodadas o recebimento de R$ 100 NUNCA foi apagado/sobrescrito (registro ganhou ${ganhouRegistro}x, ${disputa} ganhou ${ganhouOutro}x)`, invariantes);
    }
    // Sequencial (a corrida "decidida"): depois do registro, excluir e não-cobrada recusam com 409
    const cli9s = await criarCliente('C9S');
    const n9s = await criarNota(cli9s, { valor: 100, vencOffset: -10 });
    const carga9 = await prisma.embarque.create({ data: { dataSaida: new Date(), responsavelId: usuarios.mot.id } });
    criados.embarques.push(carga9.id);
    const pend9 = await prisma.cobrancaRota.create({ data: { parcelaId: n9s.parcelaId, embarqueId: carga9.id, criadoPorId: usuarios.esc.id } });
    const r9 = await receber(cli9s, [n9s.parcelaId], 100);
    const exc9 = await api('DELETE', `/api/cobrancas-rota/${pend9.id}`, null, 'esc');
    const nc9 = await api('POST', `/api/cobrancas-rota/${pend9.id}/nao-cobrada`, { responsavelTipo: 'VENDEDOR' }, 'mot');
    const linha9 = await prisma.cobrancaRota.findUnique({ where: { id: pend9.id } });
    ok('depois do registro: excluir → 409, não consegui cobrar → 409, e a cobrança segue COBRADA com os R$ 100 (a da carga foi a usada)',
        r9.status === 200 && exc9.status === 409 && nc9.status === 409 && linha9?.status === 'COBRADA' && num(linha9.valorCobrado) === 100 && linha9.embarqueId === carga9.id,
        `${r9.status}/${exc9.status}/${nc9.status} ${linha9?.status}`);

    // ── [10] aceite 10: sem permissão ───────────────────────────────────────────────
    console.log('\n[10] Perfil sem Pode_Cobrar_Titulo_Rota (Produção) leva 403');
    const cli10 = await criarCliente('C10');
    const n10 = await criarNota(cli10, { valor: 50, vencOffset: -10 });
    const r10 = await receber(cli10, [n10.parcelaId], 50, 'Dinheiro', 'prod');
    ok('POST /receber → 403', r10.status === 403, `${r10.status}`);
    const d10 = await api('GET', `/api/cobrancas-rota/clientes-devendo?ids=${encodeURIComponent(cli10.UUID)}`, null, 'prod');
    ok('GET /clientes-devendo → 403', d10.status === 403, `${d10.status}`);
    const m10 = await api('GET', '/api/cobrancas-rota/minhas', null, 'prod');
    ok('GET /minhas → 403', m10.status === 403, `${m10.status}`);
    ok('nada gravado', (await cobrancasDe([n10.parcelaId])).length === 0);

    console.log(`\n=== ${falhas === 0 ? 'TODOS OS TESTES PASSARAM' : `${falhas} FALHA(S)`} ===\n`);
}

async function limpar() {
    try {
        mock.timers.reset();
        const ids = criados.clientes;
        const pids = [...new Set(criados.pedidos)];
        await prisma.cobrancaRota.deleteMany({ where: { parcela: { contaReceber: { clienteId: { in: ids } } } } });
        await prisma.cobrancaAsaas.deleteMany({ where: { clienteId: { in: ids } } });
        await prisma.pagamentoParcela.deleteMany({ where: { parcela: { contaReceber: { clienteId: { in: ids } } } } });
        await prisma.parcela.deleteMany({ where: { contaReceber: { clienteId: { in: ids } } } });
        await prisma.contaReceber.deleteMany({ where: { clienteId: { in: ids } } });
        await prisma.pedidoItem.deleteMany({ where: { pedidoId: { in: pids } } });
        await prisma.atendimento.deleteMany({ where: { clienteId: { in: ids } } });
        await prisma.pedido.deleteMany({ where: { id: { in: pids } } });
        await prisma.cliente.deleteMany({ where: { UUID: { in: ids } } });
        await prisma.caixaDiario.deleteMany({ where: { vendedorId: { in: criados.vendedores } } });
        await prisma.embarqueVersaoLog.deleteMany({ where: { embarqueId: { in: criados.embarques } } });
        await prisma.embarque.deleteMany({ where: { id: { in: criados.embarques } } });
        await prisma.vendedor.deleteMany({ where: { id: { in: criados.vendedores } } });
        if (chaveOriginal) {
            await prisma.appConfig.update({ where: { key: 'caixa_conferencia' }, data: { value: chaveOriginal.value } });
        } else {
            await prisma.appConfig.deleteMany({ where: { key: 'caixa_conferencia' } });
        }
        const sobrou = await prisma.cliente.count({ where: { Nome: { startsWith: 'TESTE-RCLI' } } });
        if (sobrou > 0) console.error(`ATENÇÃO: sobraram ${sobrou} cliente(s) de teste no banco.`);
    } catch (e) {
        console.error('Falha na limpeza:', e.message);
    }
}

main()
    .catch((e) => { console.error('ERRO NO TESTE:', e); falhas++; })
    .finally(async () => {
        await limpar();
        if (servidor) servidor.close();
        await prisma.$disconnect();
        process.exit(falhas === 0 ? 0 : 1);
    });
