// pedidoController.baixarDanfe (GET /api/pedidos/:id/danfe): nota do app com o PDF oficial JÁ em cache é servida
// SEM buscar o XML (Focus fora do ar + XML não guardado não pode mais dar 500). Prisma/Focus simulados.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const R = (rel) => path.join(__dirname, '..', rel);
const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const { pdfReal } = require('./helpers/pdfReal');

const PDF = pdfReal('controller');
const CHAVE = '42269999999999999999550010000777771999900000';
const nota = { id: 'n-ctrl-1', ref: 'nf-h-ctrl', ambiente: 'homologacao', chave: CHAVE, status: 'AUTORIZADO', caminhoDanfe: '/a.pdf' };
const pedidoFalso = { id: 'p1', numero: 77 };
let xmlPedido = 0;

const restaurar = [
    stubModule(R('config/database.js'), makeMockPrisma({
        pedido: { findUnique: async () => pedidoFalso },
        notaFiscalApp: { findUnique: async () => nota, findFirst: async () => nota },
    })),
    stubModule(R('services/focusNfeService.js'), {
        ambiente: () => 'homologacao',
        consultar: async () => { throw new TypeError('fetch failed'); },
        baixarArquivo: async () => { throw new TypeError('fetch failed'); },
    }),
];
limparCacheContendo(R('controllers/pedidoController.js'), R('services/danfePdfService.js'), R('services/xmlNfeService.js'));
const xmlSvc = require(R('services/xmlNfeService'));
const antes = xmlSvc.obterXmlNotaApp;
xmlSvc.obterXmlNotaApp = async () => { xmlPedido++; throw new Error('XML não deveria ser buscado'); };
const pedidoController = require(R('controllers/pedidoController'));
const danfe = require(R('services/danfePdfService'));
const arq = path.join(danfe.DIR_CACHE, `danfe-focus-${CHAVE}.pdf`);

test.after(() => {
    xmlSvc.obterXmlNotaApp = antes;
    try { fs.unlinkSync(arq); } catch (_) { /* ok */ }
    restaurar.forEach((f) => f());
    limparCacheContendo(R('controllers/pedidoController.js'), R('services/danfePdfService.js'), R('services/xmlNfeService.js'));
});

test('baixarDanfe: PDF oficial em cache é servido sem tocar no XML nem na Focus', async () => {
    fs.mkdirSync(danfe.DIR_CACHE, { recursive: true });
    fs.writeFileSync(arq, PDF);
    pedidoController._respostaDanfeFiscal = async () => null;
    pedidoController._localizarNotaFiscal = async () => ({ origem: 'APP', notaAppId: nota.id, chave_acesso: CHAVE, numero_nota: 5 });
    const res = {
        headers: {}, statusCode: 200, corpo: null,
        setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; },
        send(b) { this.corpo = b; return this; }, json(o) { this.corpo = o; return this; },
    };
    await pedidoController.baixarDanfe({ params: { id: 'p1' } }, res);
    assert.equal(res.statusCode, 200, JSON.stringify(res.corpo));
    assert.equal(res.headers['Content-Type'], 'application/pdf');
    assert.ok(Buffer.isBuffer(res.corpo) && res.corpo.equals(PDF));
    assert.equal(xmlPedido, 0, 'não buscou o XML');
});
