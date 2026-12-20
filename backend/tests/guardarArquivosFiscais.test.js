// Guarda XML + DANFE oficial da nota logo que fica AUTORIZADA (`focusNfeEmissaoService.guardarArquivosFiscais`).
// Prisma e Focus SIMULADOS (nenhuma rede/banco); os arquivos são gravados DE VERDADE em `uploads/xml-nfe` e
// `uploads/cache-fiscal` com chaves de teste que a própria suite apaga.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const R = (rel) => path.join(__dirname, '..', rel);
const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');

const PDF = require('./helpers/pdfReal').pdfReal('conteudo da focus');
const XML = '<?xml version="1.0"?><nfeProc><NFe><infNFe/></NFe></nfeProc>';
const chaveDe = (n) => `42269999999999999999550010000${String(n).padStart(5, '0')}1999900000`.slice(0, 44);

const focus = { ambiente: 'homologacao', consultar: 0, baixar: 0, baixarFn: null, consultarFn: null };
const fakeFocus = {
    ambiente: () => focus.ambiente,
    consultar: async (ref) => { focus.consultar++; return focus.consultarFn(ref); },
    baixarArquivo: async (caminho, o) => { focus.baixar++; return focus.baixarFn(caminho, o); },
};
const restaurar = [
    stubModule(R('config/database.js'), makeMockPrisma({})),
    stubModule(R('services/focusNfeService.js'), fakeFocus),
];
limparCacheContendo(R('services/focusNfeEmissaoService.js'), R('services/xmlNfeService.js'), R('services/danfePdfService.js'));
const emissao = require(R('services/focusNfeEmissaoService'));
const xmlSvc = require(R('services/xmlNfeService'));
const danfe = require(R('services/danfePdfService'));

const chaves = [];
const arqXml = (c) => path.join(R('uploads/xml-nfe'), `${c}.xml`);
const arqPdf = (c) => path.join(danfe.DIR_CACHE, `danfe-focus-${c}.pdf`);
const apagar = (...a) => a.forEach((f) => { try { fs.unlinkSync(f); } catch (_) { /* não existia */ } });
test.after(() => {
    chaves.forEach((c) => apagar(arqXml(c), arqPdf(c)));
    restaurar.forEach((f) => f());
    limparCacheContendo(R('services/focusNfeEmissaoService.js'), R('services/xmlNfeService.js'), R('services/danfePdfService.js'));
});

let seq = 0;
function nota(extra = {}) {
    seq++;
    const chave = chaveDe(seq);
    chaves.push(chave);
    return { id: `n-${seq}`, ref: `nf-h-t${seq}`, ambiente: 'homologacao', chave, status: 'AUTORIZADO', tipo: 'VENDA',
        caminhoXml: '/arq/nota.xml', caminhoDanfe: '/arq/danfe.pdf', payloadEnviado: {}, ...extra };
}
function focusOk() {
    focus.consultar = 0; focus.baixar = 0;
    focus.consultarFn = async () => ({ httpStatus: 200, data: { caminho_xml_nota_fiscal: '/arq/nota.xml', caminho_danfe: '/arq/danfe.pdf' } });
    focus.baixarFn = async (cam) => (cam.endsWith('.xml') ? Buffer.from(XML) : PDF);
}

test('autorizou: guarda o XML e o DANFE oficial (tipos venda, devolução e bonificação)', async () => {
    for (const tipo of ['VENDA', 'DEVOLUCAO', 'BONIFICACAO']) {
        focusOk();
        const n = nota({ tipo });
        await emissao.guardarArquivosFiscais(n);
        assert.equal(fs.readFileSync(arqXml(n.chave), 'utf8'), XML, `${tipo}: XML gravado`);
        assert.ok(fs.readFileSync(arqPdf(n.chave)).equals(PDF), `${tipo}: PDF oficial em cache`);
    }
});

test('sem caminhoXml no registro: consulta a Focus para achar o caminho e guarda', async () => {
    focusOk();
    const n = nota({ caminhoXml: null });
    await emissao.guardarArquivosFiscais(n);
    assert.equal(focus.consultar, 1);
    assert.ok(fs.existsSync(arqXml(n.chave)));
});

test('idempotente: 2ª chamada não baixa nada de novo', async () => {
    focusOk();
    const n = nota();
    await emissao.guardarArquivosFiscais(n);
    const baixou = focus.baixar;
    assert.equal(baixou, 2, '1ª vez: 1 XML + 1 PDF');
    await emissao.guardarArquivosFiscais(n);
    assert.equal(focus.baixar, baixou, '2ª vez: nenhum download');
    assert.equal(focus.consultar, 0);
});

test('falha do download NÃO lança, não mexe na nota e nada fica gravado; depois que a Focus volta, guarda', async () => {
    focusOk();
    focus.baixarFn = async () => { throw new Error('fetch failed'); };
    const n = nota();
    const copia = JSON.stringify(n);
    const antes = console.warn; console.warn = () => {};
    try { await assert.doesNotReject(emissao.guardarArquivosFiscais(n)); } finally { console.warn = antes; }
    assert.equal(JSON.stringify(n), copia, 'objeto da nota intacto (status continua AUTORIZADO)');
    assert.equal(n.status, 'AUTORIZADO');
    assert.ok(!fs.existsSync(arqXml(n.chave)) && !fs.existsSync(arqPdf(n.chave)));
    focusOk();
    await emissao.guardarArquivosFiscais(n);
    assert.ok(fs.existsSync(arqXml(n.chave)) && fs.existsSync(arqPdf(n.chave)));
});

test('resposta que não é XML (HTML de erro) não é guardada', async () => {
    focusOk();
    focus.baixarFn = async (cam) => (cam.endsWith('.xml') ? Buffer.from('<html>erro</html>') : PDF);
    const n = nota();
    const antes = console.warn; console.warn = () => {};
    try { await emissao.guardarArquivosFiscais(n); } finally { console.warn = antes; }
    assert.ok(!fs.existsSync(arqXml(n.chave)));
});

test('nota CANCELADA / PROCESSANDO / ERRO: não baixa nem cacheia nada (nem PDF)', async () => {
    for (const status of ['CANCELADO', 'PROCESSANDO', 'ERRO', 'DENEGADO']) {
        focusOk();
        const n = nota({ status });
        await emissao.guardarArquivosFiscais(n);
        assert.equal(focus.baixar, 0, status);
        assert.ok(!fs.existsSync(arqXml(n.chave)) && !fs.existsSync(arqPdf(n.chave)), status);
    }
});

test('nota cancelada na camada do DANFE: danfeOficialFocus baixa o PDF atual mas NUNCA grava cache', async () => {
    focusOk();
    const n = nota({ status: 'CANCELADO' });
    const r = await danfe.danfeOficialFocus({ nota: n });
    assert.ok(r.pdf);
    assert.ok(!fs.existsSync(arqPdf(n.chave)));
});

test('nota de outro ambiente ou sem chave: ignora sem erro', async () => {
    focusOk();
    await emissao.guardarArquivosFiscais(nota({ ambiente: 'producao' }));
    await emissao.guardarArquivosFiscais(nota({ chave: null }));
    await emissao.guardarArquivosFiscais(null);
    assert.equal(focus.baixar, 0);
});

test('duas chamadas simultâneas da mesma nota baixam uma vez só', async () => {
    focusOk();
    const n = nota();
    await Promise.all([emissao.guardarArquivosFiscais(n), emissao.guardarArquivosFiscais(n)]);
    assert.equal(focus.baixar, 2);
});

test('disparo sem await: retorna na hora mesmo com a Focus lenta (não atrasa quem chamou)', async () => {
    focusOk();
    focus.baixarFn = async (cam) => { await new Promise((r) => setTimeout(r, 300)); return cam.endsWith('.xml') ? Buffer.from(XML) : PDF; };
    const n = nota();
    const t0 = Date.now();
    const p = emissao.guardarArquivosFiscais(n);
    assert.ok(Date.now() - t0 < 50, 'a chamada em si é instantânea');
    await p;
    assert.ok(fs.existsSync(arqXml(n.chave)));
});

test('guardarXmlNotaApp: arquivo existente → "ja-existia" sem rede', async () => {
    focusOk();
    const n = nota();
    xmlSvc.salvarLocal(n.chave, XML);
    assert.equal(await xmlSvc.guardarXmlNotaApp(n), 'ja-existia');
    assert.equal(focus.baixar, 0);
});
