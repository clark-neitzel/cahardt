// DANFE oficial da Focus (NT 2026.010) — `danfePdfService.danfeOficialFocus` e o curto-circuito/orçamento do lote
// (`impressaoLoteService.pdfDanfe`). Prisma, Focus e gerador próprio SIMULADOS: nenhuma rede, nenhum banco.
// O cache em disco é o real (`uploads/cache-fiscal`), com chaves de teste que a própria suite apaga.
//
// Regra (dono, 19/12/2026): TODA nota emitida pelo app (qualquer NotaFiscalApp do ambiente do servidor, Simples ou
// regime normal) usa o PDF da Focus; falhou → gerador próprio SEM cache; nota cancelada nunca usa cache.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const R = (rel) => path.join(__dirname, '..', rel);
const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');

const { pdfReal } = require('./helpers/pdfReal'); // PDF que o pdf-lib de fato abre (o serviço confere antes de cachear)
const PDF = pdfReal('conteudo da focus');
const HTML = Buffer.from('<html><body>' + 'erro '.repeat(60) + '</body></html>');
const chaveDe = (n) => `42261208766459000102550010000${String(n).padStart(5, '0')}1999900000`.slice(0, 44);

// ── estado controlável pelos testes ──
const focus = { chamadasConsultar: 0, chamadasBaixar: 0, consultar: null, baixar: null, ambiente: 'homologacao' };
const notas = new Map(); // id -> nota
const fakeFocus = {
    ambiente: () => focus.ambiente,
    consultar: async (ref) => { focus.chamadasConsultar++; return focus.consultar(ref); },
    baixarArquivo: async (caminho, opts) => { focus.chamadasBaixar++; return focus.baixar(caminho, opts); },
};
const fakePrisma = makeMockPrisma({
    notaFiscalApp: {
        findUnique: async ({ where }) => notas.get(where.id) || null,
        findFirst: async ({ where }) => [...notas.values()].find((n) => n.chave === where.chave) || null,
    },
});
let geradorChamadas = 0;
const fakeGerador = {
    gerarPDF: async () => {
        geradorChamadas++;
        const doc = new EventEmitter();
        setImmediate(() => { doc.emit('data', Buffer.from('%PDF-1.4\n' + 'layout antigo '.repeat(20) + '\n%%EOF')); doc.emit('end'); });
        return doc;
    },
};
const fakePedidoController = { _localizarNotaFiscal: async (pedido) => pedido._nota };
const xmlGuardado = new Set();           // chaves cujo XML "está no servidor"
let xmlBaixadoDaFocus = 0;
const fakeXml = {
    lerXmlLocal: (chave) => (xmlGuardado.has(chave) ? '<xml/>' : null),
    obterXmlNotaApp: async () => { xmlBaixadoDaFocus++; return '<xml/>'; },
    obterXmlNotaCA: async () => '<xml/>',
};

const restaurar = [
    stubModule(R('config/database.js'), fakePrisma),
    stubModule(R('services/focusNfeService.js'), fakeFocus),
    stubModule(path.join(__dirname, '../node_modules/@alexssmusica/node-pdf-nfe'), fakeGerador),
    stubModule(R('controllers/pedidoController.js'), fakePedidoController),
    stubModule(R('services/xmlNfeService.js'), fakeXml),
];
limparCacheContendo(R('services/danfePdfService.js'), R('services/impressaoLoteService.js'));
const danfe = require(R('services/danfePdfService'));
const lote = require(R('services/impressaoLoteService'));
test.after(() => { restaurar.forEach((f) => f()); limparCacheContendo(R('services/danfePdfService.js'), R('services/impressaoLoteService.js')); });

const cacheFocus = (chave) => path.join(danfe.DIR_CACHE, `danfe-focus-${chave}.pdf`);
const cachePadrao = (chave) => path.join(danfe.DIR_CACHE, `danfe-${chave}.pdf`);
const apagar = (...arqs) => arqs.forEach((a) => { try { fs.unlinkSync(a); } catch (_) { /* não existia */ } });
const gravar = (arq, buf) => { fs.mkdirSync(danfe.DIR_CACHE, { recursive: true }); fs.writeFileSync(arq, buf); };
const ANTIGO = Buffer.from('%PDF-1.4\n' + 'layout antigo em cache '.repeat(20) + '\n%%EOF');

let seq = 0;
const todasChaves = [];
function novaNota({ crt = 3, status = 'AUTORIZADO', caminhoDanfe = '/arq/danfe.pdf', ambiente = 'homologacao', tipo = 'VENDA' } = {}) {
    seq++;
    const chave = chaveDe(seq);
    todasChaves.push(chave);
    xmlGuardado.add(chave); // por padrão o XML está no servidor (o gerador próprio funciona sem rede)
    const nota = { id: `nota-teste-${seq}`, ref: `nf-h-teste-${seq}`, ambiente, chave, status, tipo, caminhoDanfe, payloadEnviado: { regime_tributario_emitente: crt } };
    notas.set(nota.id, nota);
    return nota;
}
function zerar() {
    focus.chamadasConsultar = 0; focus.chamadasBaixar = 0; geradorChamadas = 0; xmlBaixadoDaFocus = 0; xmlGuardado.clear(); focus.ambiente = 'homologacao';
    focus.consultar = async () => ({ httpStatus: 200, data: { caminho_danfe: '/arq/danfe.pdf' } });
    focus.baixar = async () => PDF;
}
test.afterEach(() => { for (const c of todasChaves) apagar(cacheFocus(c), cachePadrao(c)); });

// ───────────────────────── danfeOficialFocus ─────────────────────────
test('nota do Simples (CRT 1) do app TAMBÉM usa o PDF da Focus (regra nova: todas as notas do app)', async () => {
    zerar();
    const n = novaNota({ crt: 1 });
    const r = await danfe.danfeOficialFocus({ notaAppId: n.id });
    assert.equal(r.aplica, true);
    assert.ok(r.pdf.equals(PDF));
    assert.ok(fs.existsSync(cacheFocus(n.chave)));
});

test('devolução e bonificação do app também (não só venda)', async () => {
    for (const tipo of ['DEVOLUCAO', 'BONIFICACAO']) {
        zerar();
        const n = novaNota({ tipo, crt: 1 });
        const r = await danfe.danfeOficialFocus({ notaAppId: n.id });
        assert.equal(r.aplica, true, tipo);
        assert.ok(r.pdf.equals(PDF), tipo);
    }
});

test('nota que NÃO está em notas_fiscais_app (compra recebida / era Conta Azul) não aplica: nem toca na Focus', async () => {
    zerar();
    const r = await danfe.danfeOficialFocus({ chave: '99999999999999999999999999999999999999999999' });
    assert.deepEqual(r, { aplica: false, pdf: null });
    assert.equal(focus.chamadasBaixar + focus.chamadasConsultar, 0);
});

test('nota de OUTRO ambiente (homologação x produção): não aplica — gerador próprio como sempre', async () => {
    zerar();
    focus.ambiente = 'producao';
    const n = novaNota({ ambiente: 'homologacao' });
    const r = await danfe.danfeOficialFocus({ notaAppId: n.id });
    assert.deepEqual(r, { aplica: false, pdf: null });
    assert.equal(focus.chamadasBaixar, 0);
});

test('nota que ainda não tem DANFE (PROCESSANDO/ERRO): nem tenta a rede', async () => {
    zerar();
    for (const status of ['PROCESSANDO', 'ERRO', 'DENEGADO']) {
        const n = novaNota({ status });
        const r = await danfe.danfeOficialFocus({ notaAppId: n.id });
        assert.equal(r.pdf, null, status);
        assert.equal(r.aplica, true, status);
    }
    assert.equal(focus.chamadasBaixar + focus.chamadasConsultar, 0);
});

test('PDF válido: devolve o da Focus e grava danfe-focus-<chave>.pdf; 2ª chamada vem do cache', async () => {
    zerar();
    const n = novaNota();
    const r1 = await danfe.danfeOficialFocus({ notaAppId: n.id });
    assert.ok(r1.pdf.equals(PDF));
    assert.ok(fs.existsSync(cacheFocus(n.chave)), 'gravou o cache da Focus');
    assert.equal(focus.chamadasBaixar, 1);
    const r2 = await danfe.danfeOficialFocus({ notaAppId: n.id });
    assert.ok(r2.pdf.equals(PDF));
    assert.equal(focus.chamadasBaixar, 1, '2ª vez não baixa de novo');
});

test('resposta que NÃO é PDF (HTML de erro): não cacheia e cai no gerador próprio, sem gravar o layout antigo', async () => {
    zerar();
    const n = novaNota();
    focus.baixar = async () => HTML;
    const r = await danfe.danfeOficialFocus({ notaAppId: n.id });
    assert.equal(r.aplica, true);
    assert.equal(r.pdf, null);
    assert.ok(!fs.existsSync(cacheFocus(n.chave)), 'HTML não pode ser cacheado');
    assert.notEqual(r.falhaGeral, true, 'conteúdo errado é falha DA NOTA, não da Focus inteira');
    const buf = await danfe.gerarDanfePdf('<xml/>', n.chave, { notaAppId: n.id });
    assert.match(buf.toString('latin1'), /layout antigo/);
    assert.ok(!fs.existsSync(cachePadrao(n.chave)), 'nota do app sem PDF oficial não grava o cache do layout antigo');
});

test('PRECEDÊNCIA: nota do app com danfe-<chave>.pdf ANTIGO em cache → serve o da Focus, nunca o antigo (rota e e-mail)', async () => {
    zerar();
    const n = novaNota({ crt: 1 });
    gravar(cachePadrao(n.chave), ANTIGO);
    const viaRota = await danfe.danfeOficialFocus({ notaAppId: n.id });
    assert.ok(viaRota.pdf.equals(PDF));
    const viaEmail = await danfe.gerarDanfePdf('<xml/>', n.chave, { notaAppId: n.id });
    assert.ok(viaEmail.equals(PDF), 'gerarDanfePdf (anexo do e-mail) também serve a Focus');
    // Focus fora do ar: cai no gerador NOVO (layout antigo "fresco"), nunca lê o PDF antigo do cache
    zerar();
    const n2 = novaNota({ crt: 1 });
    gravar(cachePadrao(n2.chave), ANTIGO);
    focus.baixar = async () => { throw new TypeError('fetch failed'); };
    const buf = await danfe.gerarDanfePdf('<xml/>', n2.chave, { notaAppId: n2.id });
    assert.ok(!buf.equals(ANTIGO), 'não serviu o cache antigo');
    assert.equal(geradorChamadas, 1);
    assert.ok(fs.readFileSync(cachePadrao(n2.chave)).equals(ANTIGO), 'e não mexeu nele');
});

test('Focus fora do ar (rede / 5xx / timeout): cai no gerador, marca falhaGeral e não cacheia', async () => {
    const casos = [
        ['fetch failed', () => { const e = new TypeError('fetch failed'); e.cause = { code: 'ECONNREFUSED' }; return e; }],
        ['HTTP 503', () => new Error('Download /arq/danfe.pdf falhou: HTTP 503')],
        ['timeout', () => { const e = new Error('The operation was aborted due to timeout'); e.name = 'TimeoutError'; return e; }],
    ];
    for (const [rotulo, fazerErro] of casos) {
        zerar();
        const n = novaNota();
        focus.baixar = async () => { throw fazerErro(); };
        const r = await danfe.danfeOficialFocus({ notaAppId: n.id });
        assert.equal(r.pdf, null, rotulo);
        assert.equal(r.aplica, true, rotulo);
        assert.equal(r.falhaGeral, true, `${rotulo}: é falha geral da Focus`);
        assert.ok(!fs.existsSync(cacheFocus(n.chave)), rotulo);
    }
});

test('nota ANTIGA: Focus não tem mais o PDF (404) ou caminhoDanfe vazio sem caminho na consulta → gerador próprio, sem erro e sem falha geral', async () => {
    zerar();
    const n = novaNota();
    focus.baixar = async () => { throw new Error('Download /arq/danfe.pdf falhou: HTTP 404'); };
    const r = await danfe.danfeOficialFocus({ notaAppId: n.id });
    assert.equal(r.pdf, null);
    assert.equal(r.aplica, true);
    assert.notEqual(r.falhaGeral, true);
    // caminhoDanfe vazio e a Focus não devolve caminho
    zerar();
    const n2 = novaNota({ caminhoDanfe: null });
    focus.consultar = async () => ({ httpStatus: 200, data: { status: 'autorizado' } });
    const r2 = await danfe.danfeOficialFocus({ notaAppId: n2.id });
    assert.equal(r2.pdf, null);
    assert.notEqual(r2.falhaGeral, true);
    assert.equal(focus.chamadasBaixar, 0);
    // e gerarDanfePdf entrega mesmo assim um PDF (nunca lança por causa da Focus)
    const buf = await danfe.gerarDanfePdf('<xml/>', n2.chave, { notaAppId: n2.id });
    assert.equal(buf.slice(0, 5).toString(), '%PDF-');
});

test('sem caminhoDanfe: consulta com 5xx vira falha geral; consulta que pendura passa do prazo e não trava', async () => {
    zerar();
    const n = novaNota({ caminhoDanfe: null });
    focus.consultar = async () => ({ httpStatus: 502, data: { erro_html: 'bad gateway' } });
    const r = await danfe.danfeOficialFocus({ notaAppId: n.id });
    assert.equal(r.pdf, null);
    assert.equal(r.falhaGeral, true);
    assert.equal(focus.chamadasBaixar, 0);

    zerar();
    const n2 = novaNota({ caminhoDanfe: null });
    focus.consultar = () => new Promise(() => {}); // pendura para sempre (antes: até 30 s por nota)
    const t0 = Date.now();
    const r2 = await danfe.danfeOficialFocus({ notaAppId: n2.id, prazoAte: Date.now() + 1500 });
    assert.ok(Date.now() - t0 < 4000, `não esperou os 30 s da consulta (levou ${Date.now() - t0} ms)`);
    assert.equal(r2.pdf, null);
    assert.equal(r2.falhaGeral, true);
});

test('semRede e orçamento esgotado: nem tenta a Focus (mas ainda usa o cache da Focus)', async () => {
    zerar();
    const n = novaNota();
    const a = await danfe.danfeOficialFocus({ notaAppId: n.id, semRede: true });
    assert.equal(a.pdf, null); assert.equal(a.pulouRede, true); assert.equal(a.aplica, true);
    const b = await danfe.danfeOficialFocus({ notaAppId: n.id, prazoAte: Date.now() - 1 });
    assert.equal(b.pdf, null); assert.equal(b.pulouRede, true);
    assert.equal(focus.chamadasBaixar + focus.chamadasConsultar, 0);
    gravar(cacheFocus(n.chave), PDF);
    const c = await danfe.danfeOficialFocus({ notaAppId: n.id, semRede: true });
    assert.ok(c.pdf && c.pdf.equals(PDF));
});

test('nota CANCELADA (qualquer regime): a Focus põe a marca "CANCELADA" — cache velho NÃO vale e nada é gravado', async () => {
    for (const crt of [1, 3]) {
        zerar();
        const n = novaNota({ status: 'CANCELADO', crt });
        const semMarca = Buffer.from('%PDF-1.4\n' + 'SEM MARCA '.repeat(30) + '\n%%EOF');
        gravar(cacheFocus(n.chave), semMarca); // sobra da época em que a nota estava autorizada
        const comMarca = pdfReal('COM MARCA CANCELADA');
        focus.baixar = async () => comMarca;
        const r = await danfe.danfeOficialFocus({ notaAppId: n.id });
        assert.ok(r.pdf.equals(comMarca), `CRT ${crt}: baixou o PDF atual da Focus, não o do cache velho`);
        assert.equal(focus.chamadasBaixar, 1);
        assert.ok(fs.readFileSync(cacheFocus(n.chave)).equals(semMarca), 'não sobrescreveu nem gravou cache para nota cancelada');
    }
});

test('ehFalhaGeralFocus: rede/timeout/5xx/token = geral; 404 e "não é PDF" não', () => {
    const f = danfe.ehFalhaGeralFocus;
    assert.equal(f(new Error('Download x falhou: HTTP 500')), true);
    assert.equal(f(new Error('Download x falhou: HTTP 429')), true);
    assert.equal(f(new Error('Token Focus NFe do ambiente homologacao não configurado (env).')), true);
    assert.equal(f(Object.assign(new Error('x'), { name: 'TimeoutError' })), true);
    assert.equal(f(new Error('Download x falhou: HTTP 404')), false);
    assert.equal(f(new Error('o arquivo baixado da Focus não é um PDF')), false);
    assert.equal(f(new Error('a Focus ainda não devolveu o caminho do DANFE')), false);
});

// ───────────────────────── impressão em lote ─────────────────────────
const pedidoDe = (nota) => ({ _nota: { origem: 'APP', notaAppId: nota.id, chave_acesso: nota.chave, numero_nota: nota.id } });
const novoCtx = (ms = lote.DANFE_ORCAMENTO_LOTE_MS) => ({ prazoAte: Date.now() + ms, focusFora: false, layoutAntigo: [] });

test('LOTE de 25 notas do Simples, Focus FORA DO AR: só a 1ª tenta a rede; as outras 24 vão direto ao gerador; o lote nunca falha', async () => {
    zerar();
    let tentativas = 0;
    focus.baixar = async () => { tentativas++; throw new TypeError('fetch failed'); };
    const ctx = novoCtx();
    const ns = Array.from({ length: 25 }, () => novaNota({ crt: 1 }));
    const t0 = Date.now();
    for (let i = 0; i < ns.length; i++) {
        const buf = await lote.pdfDanfe(pedidoDe(ns[i]), ctx, `#${i + 1}`);
        assert.match(buf.toString('latin1'), /layout antigo/, `nota ${i + 1} saiu pelo gerador próprio`);
    }
    assert.equal(tentativas, 1, 'só UMA tentativa de download em 25 notas');
    assert.equal(ctx.focusFora, true);
    assert.equal(ctx.layoutAntigo.length, 25, 'as 25 ficam registradas como layout antigo (vira aviso X-Lote-Erros)');
    assert.ok(Date.now() - t0 < 5000);
    for (const n of ns) assert.ok(!fs.existsSync(cachePadrao(n.chave)), 'layout antigo de nota do app não vai para o cache');
});

test('LOTE com a Focus PENDURADA (nunca responde): a 1ª nota estoura o prazo curto, as outras 24 nem esperam', async () => {
    zerar();
    focus.baixar = () => new Promise(() => {});
    const ctx = novoCtx(1200); // orçamento curto só para o teste
    const ns = Array.from({ length: 25 }, () => novaNota({ crt: 1 }));
    const t0 = Date.now();
    for (let i = 0; i < ns.length; i++) await lote.pdfDanfe(pedidoDe(ns[i]), ctx, `#${i + 1}`);
    assert.ok(Date.now() - t0 < 6000, `lote inteiro em ${Date.now() - t0} ms (sem o curto-circuito seriam 25 esperas)`);
    assert.equal(focus.chamadasBaixar, 1);
    assert.equal(ctx.layoutAntigo.length, 25);
});

test('LOTE com a Focus LENTA (400 ms por nota, funciona): usa o PDF oficial enquanto há orçamento; esgotou → resto no gerador, sem estourar', async () => {
    zerar();
    focus.baixar = async () => { await new Promise((r) => setTimeout(r, 400)); return PDF; };
    const ctx = novoCtx(1500);
    const ns = Array.from({ length: 25 }, () => novaNota({ crt: 1 }));
    const t0 = Date.now();
    const saidas = [];
    for (let i = 0; i < ns.length; i++) saidas.push(await lote.pdfDanfe(pedidoDe(ns[i]), ctx, `#${i + 1}`));
    const oficiais = saidas.filter((b) => b.equals(PDF)).length;
    const antigos = saidas.filter((b) => /layout antigo/.test(b.toString('latin1'))).length;
    assert.ok(oficiais >= 2 && oficiais < 25, `algumas oficiais (${oficiais})`);
    assert.equal(oficiais + antigos, 25, 'toda nota saiu com algum PDF — o lote não falha');
    assert.equal(ctx.layoutAntigo.length, antigos);
    assert.equal(ctx.focusFora, false, 'lentidão sem falha não liga o curto-circuito, só o orçamento');
    assert.ok(Date.now() - t0 < 5000, `levou ${Date.now() - t0} ms`);
});

test('LOTE: falha DA NOTA (404) não liga o curto-circuito — a próxima nota ainda usa o PDF oficial', async () => {
    zerar();
    const [a, b] = [novaNota(), novaNota()];
    let n = 0;
    focus.baixar = async () => { n++; if (n === 1) throw new Error('Download x falhou: HTTP 404'); return PDF; };
    const ctx = novoCtx();
    const r1 = await lote.pdfDanfe(pedidoDe(a), ctx, '#1');
    assert.match(r1.toString('latin1'), /layout antigo/);
    assert.equal(ctx.focusFora, false);
    const r2 = await lote.pdfDanfe(pedidoDe(b), ctx, '#2');
    assert.ok(r2.equals(PDF));
    assert.deepEqual(ctx.layoutAntigo, ['#1']);
});

test('LOTE: com cache da Focus gravado, as notas saem do cache mesmo com a Focus fora (curto-circuito não perde o que já temos)', async () => {
    zerar();
    const [a, b] = [novaNota({ crt: 1 }), novaNota({ crt: 1 })];
    gravar(cacheFocus(b.chave), PDF);
    focus.baixar = async () => { throw new TypeError('fetch failed'); };
    const ctx = novoCtx();
    await lote.pdfDanfe(pedidoDe(a), ctx, '#1');
    assert.equal(ctx.focusFora, true);
    const r = await lote.pdfDanfe(pedidoDe(b), ctx, '#2');
    assert.ok(r.equals(PDF));
    assert.deepEqual(ctx.layoutAntigo, ['#1']);
});

test('LOTE: nota do app com danfe-<chave>.pdf ANTIGO em cache e Focus fora → NÃO serve o cache antigo (gera de novo) e avisa', async () => {
    zerar();
    const n = novaNota({ crt: 1 });
    gravar(cachePadrao(n.chave), ANTIGO);
    focus.baixar = async () => { throw new TypeError('fetch failed'); };
    const ctx = novoCtx();
    const buf = await lote.pdfDanfe(pedidoDe(n), ctx, '#1');
    assert.ok(!buf.equals(ANTIGO));
    assert.deepEqual(ctx.layoutAntigo, ['#1']);
});

test('LOTE: nota da era Conta Azul (origem != APP) segue o caminho de sempre (cache danfe-<chave>) e não conta como layout antigo', async () => {
    zerar();
    const chave = chaveDe(7777);
    todasChaves.push(chave);
    const ctx = novoCtx();
    const pedido = { _nota: { origem: 'CA', chave_acesso: chave, numero_nota: '1' } };
    const buf = await lote.pdfDanfe(pedido, ctx, '#1');
    assert.match(buf.toString('latin1'), /layout antigo/);
    assert.equal(ctx.layoutAntigo.length, 0);
    assert.equal(focus.chamadasBaixar + focus.chamadasConsultar, 0);
    assert.ok(fs.existsSync(cachePadrao(chave)), 'nota do CA cacheia como antes');
});

test('LOTE: orçamento esgotado → nem tenta a Focus e registra como layout antigo', async () => {
    zerar();
    const n1 = novaNota();
    const ctx = novoCtx(-1);
    const buf = await lote.pdfDanfe(pedidoDe(n1), ctx, '#9');
    assert.match(buf.toString('latin1'), /layout antigo/);
    assert.equal(focus.chamadasBaixar + focus.chamadasConsultar, 0);
    assert.deepEqual(ctx.layoutAntigo, ['#9']);
});

test('LOTE com a Focus fora e XML NÃO guardado no servidor: a nota falha NA HORA (sem esperar 30 s) com mensagem clara e o lote segue', async () => {
    zerar();
    const [a, b] = [novaNota({ crt: 1 }), novaNota({ crt: 1 })];
    xmlGuardado.delete(a.chave); // só a 1ª NÃO tem XML guardado; a 2ª sai no gerador próprio
    focus.baixar = async () => { throw new TypeError('fetch failed'); };
    const ctx = novoCtx();
    const e = await lote.pdfDanfe(pedidoDe(a), ctx, '#1').then(() => null, (x) => x);
    assert.match(e.message, /Focus indisponível e o XML desta nota não está guardado/);
    assert.equal(xmlBaixadoDaFocus, 0, 'não tentou baixar o XML pela rede com a Focus já marcada como fora');
    assert.deepEqual(ctx.layoutAntigo, [], 'nota que falhou não conta como layout antigo');
    const buf = await lote.pdfDanfe(pedidoDe(b), ctx, '#2');
    assert.match(buf.toString('latin1'), /layout antigo/);
    assert.deepEqual(ctx.layoutAntigo, ['#2']);
});
