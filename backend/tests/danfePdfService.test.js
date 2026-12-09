// DANFE em PDF anexada ao e-mail da nota (services/danfePdfService.js): mesma receita da DANFE do botão.
// Usa um XML FICTÍCIO (emitente e cliente inventados). Nenhum e-mail, Focus ou banco.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const R = (rel) => path.join(__dirname, '..', rel);
const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const { iniciarSmtpFalso } = require('./helpers/smtpFalso');

const CHAVE = '42261012345678000199550010000999991000999991';
const XML = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00">
 <NFe><infNFe Id="NFe42261012345678000199550010000999991000999991" versao="4.00">
  <ide><cUF>42</cUF><mod>55</mod><nNF>12345</nNF><serie>1</serie><natOp>VENDA DE MERCADORIA</natOp>
   <dhEmi>2026-08-05T09:15:00-03:00</dhEmi><tpNF>1</tpNF><idDest>1</idDest></ide>
  <emit><CNPJ>12345678000199</CNPJ><xNome>FORNECEDOR LUCRO REAL LTDA</xNome><xFant>FORNEC</xFant>
   <enderEmit><xLgr>RUA A</xLgr><nro>100</nro><xBairro>CENTRO</xBairro><xMun>JOINVILLE</xMun><UF>SC</UF><CEP>89200000</CEP></enderEmit>
   <IE>255000000</IE><CRT>3</CRT></emit>
  <dest><CNPJ>11222333000181</CNPJ><xNome>CLIENTE DE TESTE LTDA</xNome>
   <enderDest><xLgr>R 15 DE OUTUBRO</xLgr><nro>170</nro><xBairro>RIO BONITO</xBairro><xMun>JOINVILLE</xMun><UF>SC</UF><CEP>89239700</CEP></enderDest>
   <indIEDest>1</indIEDest><IE>255372744</IE></dest>
  <det nItem="1">
   <prod><cProd>7788</cProd><cEAN>SEM GTIN</cEAN><xProd>FARINHA DE TRIGO 25KG</xProd><NCM>11010010</NCM>
    <CFOP>5102</CFOP><uCom>SC</uCom><qCom>10.0000</qCom><vUnCom>100.0000000000</vUnCom><vProd>1000.00</vProd>
    <uTrib>SC</uTrib><qTrib>10.0000</qTrib><vUnTrib>100.0000000000</vUnTrib><indTot>1</indTot></prod>
   <imposto>
    <ICMS><ICMS00><orig>0</orig><CST>00</CST><modBC>3</modBC><vBC>1000.00</vBC><pICMS>17.00</pICMS><vICMS>170.00</vICMS></ICMS00></ICMS>
    <PIS><PISAliq><CST>01</CST><vBC>1000.00</vBC><pPIS>1.65</pPIS><vPIS>16.50</vPIS></PISAliq></PIS>
    <COFINS><COFINSAliq><CST>01</CST><vBC>1000.00</vBC><pCOFINS>7.60</pCOFINS><vCOFINS>76.00</vCOFINS></COFINSAliq></COFINS>
    <!-- ===== grupos novos da Reforma (regime regular, a partir de 03/08/2026) ===== -->
    <IS><CSTIS>000</CSTIS><cClassTribIS>000001</cClassTribIS><vBCIS>0.00</vBCIS><pIS>0.0000</pIS><vIS>0.00</vIS></IS>
    <IBSCBS><CST>000</CST><cClassTrib>000001</cClassTrib>
     <gIBSCBS><vBC>1000.00</vBC>
      <gIBSUF><pIBSUF>0.0000</pIBSUF><vIBSUF>0.00</vIBSUF></gIBSUF>
      <gIBSMun><pIBSMun>0.1000</pIBSMun><vIBSMun>1.00</vIBSMun></gIBSMun>
      <vIBS>1.00</vIBS>
      <gCBS><pCBS>0.9000</pCBS><vCBS>9.00</vCBS></gCBS>
     </gIBSCBS></IBSCBS>
   </imposto></det>
  <total>
   <ICMSTot><vBC>1000.00</vBC><vICMS>170.00</vICMS><vProd>1000.00</vProd><vFrete>0.00</vFrete>
    <vDesc>0.00</vDesc><vPIS>16.50</vPIS><vCOFINS>76.00</vCOFINS><vNF>1000.00</vNF><vTotTrib>262.50</vTotTrib></ICMSTot>
   <ISTot><vIS>0.00</vIS></ISTot>
   <IBSCBSTot><vBCIBSCBS>1000.00</vBCIBSCBS>
    <gIBS><gIBSUF><vIBSUF>0.00</vIBSUF></gIBSUF><gIBSMun><vIBSMun>1.00</vIBSMun></gIBSMun><vIBS>1.00</vIBS></gIBS>
    <gCBS><vCBS>9.00</vCBS></gCBS><vTotIBSCBS>10.00</vTotIBSCBS></IBSCBSTot>
  </total>
  <cobr><fat><nFat>12345</nFat><vOrig>1000.00</vOrig><vLiq>1000.00</vLiq></fat>
   <dup><nDup>001</nDup><dVenc>2026-09-04</dVenc><vDup>1000.00</vDup></dup></cobr>
  <transp><modFrete>9</modFrete></transp>
  <pag><detPag><tPag>15</tPag><vPag>1000.00</vPag></detPag></pag>
  <infAdic><infCpl>PEDIDO 998877 - TESTE REFORMA</infCpl></infAdic>
 </infNFe></NFe>
 <protNFe versao="4.00"><infProt><chNFe>42261012345678000199550010000999991000999991</chNFe><nProt>142260000000001</nProt><cStat>100</cStat><xMotivo>Autorizado o uso da NF-e</xMotivo></infProt></protNFe>
</nfeProc>`;

const restaurarDb = stubModule(R('config/database.js'), makeMockPrisma({}));
limparCacheContendo(R('services/danfePdfService.js'));
const danfe = require(R('services/danfePdfService'));
restaurarDb();

const arquivoCache = path.join(danfe.DIR_CACHE, `danfe-${CHAVE}.pdf`);
const limpar = () => { try { fs.unlinkSync(arquivoCache); } catch (_) { /* não existia */ } };

test('gerarDanfePdf: devolve um PDF de verdade e grava no cache da impressão em lote', async () => {
    limpar();
    try {
        const pdf = await danfe.gerarDanfePdf(XML, CHAVE);
        assert.ok(Buffer.isBuffer(pdf));
        assert.equal(pdf.slice(0, 5).toString(), '%PDF-');
        assert.match(pdf.slice(-16).toString('latin1'), /%%EOF/);
        assert.ok(pdf.length > 5000 && pdf.length < 2 * 1024 * 1024, `tamanho do PDF: ${pdf.length} bytes`);
        console.log(`[teste] tamanho da DANFE gerada: ${pdf.length} bytes`);
        assert.ok(fs.existsSync(arquivoCache), 'gravou em uploads/cache-fiscal/danfe-<chave>.pdf (o mesmo nome da impressão em lote)');
        // 2ª chamada: vem do cache, byte a byte igual (mesma DANFE que o botão entrega)
        const de2 = await danfe.gerarDanfePdf(XML, CHAVE);
        assert.ok(de2.equals(pdf));
    } finally { limpar(); }
});

test('gerarDanfePdf: sem chave não usa cache; XML quebrado lança erro (quem chama cai para a Focus)', async () => {
    const pdf = await danfe.gerarDanfePdf(XML, '');
    assert.equal(pdf.slice(0, 5).toString(), '%PDF-');
    assert.ok(!fs.existsSync(path.join(danfe.DIR_CACHE, 'danfe-.pdf')));
    await assert.rejects(() => danfe.gerarDanfePdf('<isto não é uma nota>', ''));
});

test('de ponta a ponta: o e-mail da nota leva a DANFE em PDF gerada pelo app + o XML (SMTP falso, Focus nunca chamada)', async () => {
    limpar();
    const db = { logs: [], cfg: {} };
    const mock = makeMockPrisma({
        appConfig: { findUnique: async () => ({ value: db.cfg }) },
        notaFiscalApp: { findUnique: async () => ({ id: 'n1', ref: 'nf-h-p1', status: 'AUTORIZADO', numero: 99999, serie: 1, pedidoId: 'p1', chave: CHAVE, pedido: { especial: false, cliente: { Email: 'x@example.com' } } }) },
        auditLog: { create: async ({ data }) => { db.logs.push(data); return data; } },
    });
    process.env.FOCUS_NFE_AMBIENTE = 'homologacao';
    const restaurar = stubModule(R('config/database.js'), mock);
    const restauraXml = stubModule(R('services/xmlNfeService.js'), { obterXmlNotaApp: async () => XML });
    limparCacheContendo(R('services/notaEmailService.js'), R('services/emailService.js'), R('services/danfePdfService.js'));
    const focus = require(R('services/focusNfeService'));
    let focusChamada = false;
    const original = focus.enviarEmail; focus.enviarEmail = () => { focusChamada = true; throw new Error('Focus não pode ser chamada'); };
    const svc = require(R('services/notaEmailService'));
    const emailService = require(R('services/emailService'));
    restaurar();
    const srv = await iniciarSmtpFalso('normal');
    db.cfg = { ativo: true, host: '127.0.0.1', port: srv.porta, secure: false, user: 'atendimento@example.com', pass: 'segredo', from: 'atendimento@example.com', fromName: 'Hardt Doces e Salgados' };
    emailService.limparCacheConfig();
    const log = console.log; console.log = () => {};
    try {
        const r = await svc.enviar('n1', 'cliente-final@example.com', { id: 'u1', nome: 'Teste' });
        console.log = log;
        assert.equal(r.via, 'SMTP');
        assert.equal(focusChamada, false);
        const [m] = srv.mensagens();
        const pdf = m.anexos.find((a) => a.nome === 'DANFE-NFe-12345.pdf' || /^DANFE-NFe-/.test(a.nome));
        assert.ok(pdf, `anexos: ${m.anexos.map((a) => a.nome)}`);
        assert.equal(pdf.conteudo.slice(0, 5).toString(), '%PDF-');
        assert.ok(pdf.conteudo.equals(fs.readFileSync(arquivoCache)), 'anexo = o PDF do cache da DANFE (o mesmo que o botão/lote entrega)');
        assert.ok(m.anexos.find((a) => /\.xml$/.test(a.nome)).conteudo.toString('utf8').includes(`<chNFe>${CHAVE}</chNFe>`));
        console.log(`[teste] e-mail com ${m.anexos.map((a) => `${a.nome} (${a.conteudo.length} bytes)`).join(' + ')}; bruto ${m.bruto.length} bytes`);
    } finally {
        console.log = log; focus.enviarEmail = original; restauraXml(); limpar(); await srv.fechar();
    }
});
