// Correções da revisão da "rodada 2 da NF-e 2027" (DANFE oficial da Focus):
//  1. XML guardado: gravação atômica (tmp + rename) e arquivo cortado é tratado como inexistente (e regravado);
//  2. rota do DANFE serve o PDF em cache SEM precisar do XML (Focus fora + XML não guardado);
//  3. PDF corrompido (cabeçalho ok, mas o pdf-lib não abre) não é cacheado;
//  4. dois textos de aviso no lote: Focus indisponível × Focus sem o PDF da nota.
// Prisma/Focus/gerador SIMULADOS; arquivos gravados DE VERDADE em uploads/ com chaves de teste que a suite apaga.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { EventEmitter } = require('events');

const R = (rel) => path.join(__dirname, '..', rel);
const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const { startTestServer } = require('./helpers/httpServer');
const { pdfReal } = require('./helpers/pdfReal');

const PDF = pdfReal('da focus');
const XML = '<?xml version="1.0"?><nfeProc><NFe><infNFe/></NFe></nfeProc>\n';
const chaveDe = (n) => `42269999999999999999550010000${String(n).padStart(5, '0')}2999900000`.slice(0, 44);
let seq = 0;
const chaves = [];
const novaChave = () => { const c = chaveDe(++seq); chaves.push(c); return c; };

const focus = { ambiente: 'homologacao', consultar: async () => ({ httpStatus: 200, data: {} }), baixar: async () => { throw new TypeError('fetch failed'); }, baixou: 0 };
const notas = new Map();
const xmlBaixadoDaFocus = { n: 0 };
const fakePrisma = makeMockPrisma({
    notaFiscalApp: {
        findUnique: async ({ where }) => notas.get(where.id) || null,
        findFirst: async ({ where }) => [...notas.values()].find((n) => n.chave === where.chave) || null,
    },
    vendedor: { findUnique: async () => ({ permissoes: { admin: true } }) },
});
const fakeFocus = {
    ambiente: () => focus.ambiente,
    consultar: async (ref) => focus.consultar(ref),
    baixarArquivo: async (c, o) => { focus.baixou++; return focus.baixar(c, o); },
};
const fakeGerador = {
    gerarPDF: async () => {
        const doc = new EventEmitter();
        setImmediate(() => { doc.emit('data', Buffer.from('%PDF-1.4\n' + 'layout antigo '.repeat(20) + '\n%%EOF')); doc.emit('end'); });
        return doc;
    },
};
const fakeEmissao = { consultarAtualizar: async () => { throw new Error('Focus fora do ar (consultarAtualizar)'); } };
const fakePedidoController = { _localizarNotaFiscal: async (pedido) => pedido._nota };

const restaurar = [
    stubModule(R('config/database.js'), fakePrisma),
    stubModule(R('services/focusNfeService.js'), fakeFocus),
    stubModule(R('services/focusNfeEmissaoService.js'), fakeEmissao),
    stubModule(R('services/devolucaoElegibilidadeService.js'), {}),
    stubModule(R('services/notaEmailService.js'), { ErroNotaEmail: class extends Error {} }),
    stubModule(path.join(__dirname, '../node_modules/@alexssmusica/node-pdf-nfe'), fakeGerador),
    stubModule(R('controllers/pedidoController.js'), fakePedidoController),
];
limparCacheContendo(R('services/danfePdfService.js'), R('services/xmlNfeService.js'), R('services/impressaoLoteService.js'), R('routes/notasFiscaisRoutes.js'));
const xmlSvc = require(R('services/xmlNfeService'));
const danfe = require(R('services/danfePdfService'));
const lote = require(R('services/impressaoLoteService'));

const DIR_XML = R('uploads/xml-nfe');
const arqXml = (c) => path.join(DIR_XML, `${c}.xml`);
const cacheFocus = (c) => path.join(danfe.DIR_CACHE, `danfe-focus-${c}.pdf`);
const apagar = (...a) => a.forEach((f) => { try { fs.unlinkSync(f); } catch (_) { /* não existia */ } });
test.after(() => {
    chaves.forEach((c) => apagar(arqXml(c), cacheFocus(c), path.join(danfe.DIR_CACHE, `danfe-${c}.pdf`)));
    restaurar.forEach((f) => f());
    limparCacheContendo(R('services/danfePdfService.js'), R('services/xmlNfeService.js'), R('services/impressaoLoteService.js'), R('routes/notasFiscaisRoutes.js'));
});
const novaNota = (extra = {}) => {
    const chave = novaChave();
    const nota = { id: `n-r2-${seq}`, ref: `nf-h-r2-${seq}`, ambiente: 'homologacao', chave, status: 'AUTORIZADO', tipo: 'VENDA', caminhoDanfe: '/arq/danfe.pdf', caminhoXml: '/arq/nota.xml', payloadEnviado: {}, ...extra };
    notas.set(nota.id, nota);
    return nota;
};

// ───────────────────────── 1. XML: gravação atômica e arquivo cortado ─────────────────────────
test('XML completo gravado: lerXmlLocal devolve; não sobra .tmp na pasta', () => {
    const c = novaChave();
    xmlSvc.salvarLocal(c, XML);
    assert.equal(xmlSvc.lerXmlLocal(c), XML);
    assert.deepEqual(fs.readdirSync(DIR_XML).filter((n) => n.startsWith(c) && n.endsWith('.tmp')), []);
});

test('gravação atômica: falha no meio não deixa arquivo parcial nem .tmp, e o arquivo anterior segue intacto', () => {
    const c = novaChave();
    xmlSvc.salvarLocal(c, XML);
    const original = fs.renameSync;
    fs.renameSync = () => { throw new Error('disco cheio (simulado)'); };
    try { xmlSvc.salvarLocal(c, '<nfeProc>outro conteúdo</nfeProc>'); } finally { fs.renameSync = original; }
    assert.equal(fs.readFileSync(arqXml(c), 'utf8'), XML, 'o destino nunca foi tocado');
    assert.deepEqual(fs.readdirSync(DIR_XML).filter((n) => n.startsWith(c) && n.endsWith('.tmp')), [], 'tmp limpo na falha');
});

test('XML truncado no disco é tratado como inexistente e REGRAVADO por guardarXmlNotaApp', async () => {
    const n = novaNota();
    fs.mkdirSync(DIR_XML, { recursive: true });
    fs.writeFileSync(arqXml(n.chave), XML.slice(0, 30), 'utf8'); // cortado no meio
    assert.equal(xmlSvc.lerXmlLocal(n.chave), null, 'cortado = inexistente');
    focus.baixou = 0;
    focus.baixar = async () => Buffer.from(XML);
    assert.equal(await xmlSvc.guardarXmlNotaApp(n), 'guardado', 'baixou de novo (não disse "ja-existia")');
    assert.equal(fs.readFileSync(arqXml(n.chave), 'utf8'), XML, 'sobrescreveu o arquivo cortado');
    assert.equal(xmlSvc.lerXmlLocal(n.chave), XML);
});

test('download cortado da Focus NÃO é guardado (nem sobrescreve um arquivo bom)', async () => {
    const n = novaNota();
    xmlSvc.salvarLocal(n.chave, XML);
    const bom = fs.readFileSync(arqXml(n.chave), 'utf8');
    const n2 = novaNota();
    focus.baixar = async () => Buffer.from(XML.slice(0, 40));
    await assert.rejects(() => xmlSvc.guardarXmlNotaApp(n2), /incompleto/);
    assert.ok(!fs.existsSync(arqXml(n2.chave)));
    assert.equal(fs.readFileSync(arqXml(n.chave), 'utf8'), bom);
});

test('fechamentos legítimos continuam aceitos: nfeProc, NFe sem protocolo, evento, CT-e; espaços/quebras no fim são ignorados', () => {
    const casos = ['<nfeProc><x/></nfeProc>', '<NFe><x/></NFe>\r\n', '<procEventoNFe><x/></procEventoNFe>  \n', '<cteProc><x/></cteProc>', '<CTe><x/></CTe>'];
    for (const xml of casos) {
        const c = novaChave();
        xmlSvc.salvarLocal(c, xml);
        assert.equal(xmlSvc.lerXmlLocal(c), xml, xml);
    }
    const vazio = novaChave(); xmlSvc.salvarLocal(vazio, '   ');
    assert.equal(xmlSvc.lerXmlLocal(vazio), null);
});

// ───────────────────────── 3. PDF corrompido não é cacheado ─────────────────────────
test('PDF da Focus com cabeçalho %PDF- mas corrompido: não cacheia, devolve pdf:null (semPdf) e nunca lança', async () => {
    const n = novaNota();
    const corrompido = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from('lixo sem estrutura de pdf '.repeat(20))]);
    focus.baixar = async () => corrompido;
    const r = await danfe.danfeOficialFocus({ nota: n, chave: n.chave });
    assert.equal(r.pdf, null);
    assert.equal(r.aplica, true);
    assert.equal(r.semPdf, true, 'falha DA NOTA (a Focus não tem PDF utilizável)');
    assert.ok(!r.falhaGeral);
    assert.ok(!fs.existsSync(cacheFocus(n.chave)), 'nada gravado no cache');
    // Focus devolve um PDF de verdade na tentativa seguinte → passa a valer e é cacheado
    focus.baixar = async () => PDF;
    const r2 = await danfe.danfeOficialFocus({ nota: n, chave: n.chave });
    assert.ok(r2.pdf.equals(PDF));
    assert.ok(fs.existsSync(cacheFocus(n.chave)));
});

test('PDF válido continua sendo cacheado (regressão do item 3)', async () => {
    const n = novaNota();
    focus.baixar = async () => PDF;
    const r = await danfe.danfeOficialFocus({ nota: n, chave: n.chave });
    assert.ok(r.pdf.equals(PDF));
    assert.ok(fs.readFileSync(cacheFocus(n.chave)).equals(PDF));
});

// ───────────────────────── 2. rota serve o cache sem precisar do XML ─────────────────────────
test('GET /:id/danfe (notasFiscaisRoutes): Focus fora + XML não guardado + PDF em cache → 200 com o PDF; sem cache → erro de antes', async () => {
    const n = novaNota({ caminhoXml: null });
    fs.mkdirSync(danfe.DIR_CACHE, { recursive: true });
    fs.writeFileSync(cacheFocus(n.chave), PDF);
    assert.ok(!fs.existsSync(arqXml(n.chave)), 'XML NÃO está guardado');
    focus.baixar = async () => { throw new TypeError('fetch failed'); };
    focus.baixou = 0;

    const router = require(R('routes/notasFiscaisRoutes'));
    const app = express();
    app.use((req, _res, next) => { req.user = { id: 'u1' }; next(); });
    app.use('/api/notas-fiscais', router);
    const srv = await startTestServer(app);
    try {
        const ok = await fetch(`${srv.baseUrl}/api/notas-fiscais/${n.id}/danfe`);
        assert.equal(ok.status, 200);
        assert.equal(ok.headers.get('content-type'), 'application/pdf');
        assert.ok(Buffer.from(await ok.arrayBuffer()).equals(PDF), 'serviu o PDF do cache');
        assert.equal(focus.baixou, 0, 'não falou com a Focus');

        const sem = novaNota({ caminhoXml: null }); // sem cache, Focus fora, sem XML: comportamento antigo (erro), não PDF
        const falha = await fetch(`${srv.baseUrl}/api/notas-fiscais/${sem.id}/danfe`);
        assert.equal(falha.status, 500);
    } finally { await srv.close(); }
});

test('lote (pdfDanfe): PDF em cache sai mesmo com a Focus fora e sem XML guardado', async () => {
    const n = novaNota();
    fs.mkdirSync(danfe.DIR_CACHE, { recursive: true });
    fs.writeFileSync(cacheFocus(n.chave), PDF);
    const ctx = { prazoAte: Date.now() + 60000, focusFora: true, layoutAntigo: [], layoutAntigoSemPdf: [] };
    const buf = await lote.pdfDanfe({ _nota: { origem: 'APP', notaAppId: n.id, chave_acesso: n.chave, numero_nota: 1 } }, ctx, '#1');
    assert.ok(buf.equals(PDF));
    assert.deepEqual(ctx.layoutAntigo, []);
});

// ───────────────────────── 4. avisos do lote ─────────────────────────
test('lote: marca "sem PDF na Focus" (404) × "Focus indisponível" (rede) em listas separadas', async () => {
    const ctx = { prazoAte: Date.now() + 60000, focusFora: false, layoutAntigo: [], layoutAntigoSemPdf: [] };
    const ped = (n) => ({ _nota: { origem: 'APP', notaAppId: n.id, chave_acesso: n.chave, numero_nota: n.id } });
    const a = novaNota(); const b = novaNota();
    xmlSvc.salvarLocal(a.chave, XML); xmlSvc.salvarLocal(b.chave, XML); // gerador próprio precisa do XML guardado
    focus.baixar = async () => { throw new Error('Download x falhou: HTTP 404'); };
    await lote.pdfDanfe(ped(a), ctx, '#A');
    assert.deepEqual(ctx.layoutAntigoSemPdf, ['#A']);
    assert.equal(ctx.focusFora, false);
    focus.baixar = async () => { throw new TypeError('fetch failed'); };
    await lote.pdfDanfe(ped(b), ctx, '#B');
    assert.deepEqual(ctx.layoutAntigo, ['#A', '#B']);
    assert.deepEqual(ctx.layoutAntigoSemPdf, ['#A'], '#B é Focus indisponível, não "sem PDF"');
    assert.equal(ctx.focusFora, true);
});

test('avisosLayoutAntigo: os dois textos, contagem por grupo, cabem em 140 caracteres e passam por compactarErros sem corte', () => {
    const ctx = { layoutAntigo: ['#1', '#2', '#3'], layoutAntigoSemPdf: ['#3'] };
    const avisos = lote.avisosLayoutAntigo(ctx);
    assert.deepEqual(avisos, [
        { numero: '#1', erro: '2 nota(s) saíram no layout antigo do DANFE (PDF da Focus indisponível) — reimprima depois' },
        { numero: '#2', erro: '2 nota(s) saíram no layout antigo do DANFE (PDF da Focus indisponível) — reimprima depois' },
        { numero: '#3', erro: '1 nota(s) saíram no layout antigo do DANFE (a Focus não tem o PDF novo dessas notas)' },
    ]);
    for (const a of lote.avisosLayoutAntigo({ layoutAntigo: Array.from({ length: 250 }, (_, i) => `#${i}`), layoutAntigoSemPdf: ['#7'] })) {
        assert.ok(a.erro.length <= 140, `${a.erro.length} chars`);
    }
    assert.deepEqual(lote.compactarErros(avisos), [
        { numero: '#1, #2', erro: avisos[0].erro },
        { numero: '#3', erro: avisos[2].erro },
    ]);
    assert.deepEqual(lote.avisosLayoutAntigo({ layoutAntigo: [] }), []);
    assert.deepEqual(lote.avisosLayoutAntigo(null), []);
});
