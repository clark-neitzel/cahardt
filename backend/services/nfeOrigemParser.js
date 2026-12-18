// Leitura COMPLETA da NF-e de ORIGEM (nota de compra) para a devolução a fornecedor.
// Função PURA: recebe a string do XML e devolve itens com impostos, emitente com endereço e
// totais. O `parseProcNFe` (sefazDfeService) continua sendo o leitor da captura/conferência —
// ele não lê impostos, CEST nem unidade tributável, e não foi alterado.
const { XMLParser } = require('fast-xml-parser');
const { normalizarDoc, soDigitos, normalizarChaveNFe } = require('../utils/documento');

const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    parseTagValue: false, // tudo string: CST "00", origem "0" e códigos com zero à esquerda
    trimValues: true,
});

const lista = (v) => (v == null ? [] : (Array.isArray(v) ? v : [v]));
const txt = (v) => (v == null || String(v).trim() === '' ? null : String(v).trim());
const num = (v) => {
    const t = txt(v);
    if (t == null) return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
};
const n0 = (v) => num(v) ?? 0;

// O grupo de ICMS é o PRIMEIRO filho de <ICMS> (ICMS00, ICMS10, ICMSSN101, ICMSSN900...).
function lerIcms(imposto) {
    const grupos = imposto?.ICMS;
    if (!grupos || typeof grupos !== 'object') return null;
    const [grupo, g] = Object.entries(grupos).find(([, v]) => v && typeof v === 'object') || [];
    if (!g) return null;
    return {
        grupo,
        orig: txt(g.orig),
        cst: txt(g.CST),
        csosn: txt(g.CSOSN),
        modBC: txt(g.modBC),
        vBC: n0(g.vBC),
        pRedBC: num(g.pRedBC),
        pICMS: n0(g.pICMS),
        vICMS: n0(g.vICMS),
        modBCST: txt(g.modBCST),
        pMVAST: num(g.pMVAST),
        pRedBCST: num(g.pRedBCST),
        vBCST: n0(g.vBCST),
        pICMSST: n0(g.pICMSST),
        vICMSST: n0(g.vICMSST),
        vFCP: n0(g.vFCP),
        vBCFCPST: n0(g.vBCFCPST),
        pFCPST: n0(g.pFCPST),
        vFCPST: n0(g.vFCPST),
    };
}

// IPITrib (com valor) ou IPINT (só o CST — ex.: 51 na Seara).
function lerIpi(imposto) {
    const ipi = imposto?.IPI;
    if (!ipi) return null;
    const g = ipi.IPITrib || ipi.IPINT || {};
    return { cst: txt(g.CST), vBC: n0(g.vBC), pIPI: n0(g.pIPI), vIPI: n0(g.vIPI) };
}

/**
 * @param {string} xml nfeProc/procNFe (ou NFe solta)
 * @returns {{chave, numero, serie, modelo, finNFe, naturezaOperacao, dataEmissao, emitente, destinatario, totais, itens}}
 */
function parseNfeOrigem(xml) {
    const doc = parser.parse(xml);
    const raiz = doc.nfeProc || doc.procNFe || doc;
    const inf = (raiz.NFe || doc.NFe)?.infNFe;
    if (!inf) throw new Error('XML não contém infNFe (não é uma NF-e válida).');

    const ide = inf.ide || {};
    const emit = inf.emit || {};
    const end = emit.enderEmit || {};
    const dest = inf.dest || {};
    const tot = inf.total?.ICMSTot || {};

    const chave = normalizarChaveNFe(raiz.protNFe?.infProt?.chNFe)
        || normalizarChaveNFe(String(inf['@_Id'] || '').replace(/^NFe/i, ''));

    const itens = lista(inf.det).map((det, idx) => {
        const p = det?.prod || {};
        return {
            numeroItem: Number(det?.['@_nItem']) || idx + 1,
            cProd: txt(p.cProd) || String(idx + 1),
            xProd: txt(p.xProd) || 'Item sem descrição',
            ncm: txt(p.NCM),
            cest: txt(p.CEST),
            cfop: txt(p.CFOP),
            uCom: txt(p.uCom) || 'UN',
            qCom: n0(p.qCom),
            vUnCom: n0(p.vUnCom),
            vProd: n0(p.vProd),
            uTrib: txt(p.uTrib) || txt(p.uCom) || 'UN',
            qTrib: num(p.qTrib) ?? n0(p.qCom),
            vUnTrib: num(p.vUnTrib) ?? n0(p.vUnCom),
            vDesc: n0(p.vDesc),
            vFrete: n0(p.vFrete),
            vSeg: n0(p.vSeg),
            vOutro: n0(p.vOutro),
            icms: lerIcms(det?.imposto),
            ipi: lerIpi(det?.imposto),
        };
    });

    return {
        chave,
        numero: txt(ide.nNF),
        serie: txt(ide.serie),
        modelo: txt(ide.mod),
        finNFe: txt(ide.finNFe),
        naturezaOperacao: txt(ide.natOp),
        dataEmissao: txt(ide.dhEmi) || txt(ide.dEmi), // string do XML (já no fuso do emitente)
        emitente: {
            cnpj: emit.CNPJ ? normalizarDoc(emit.CNPJ) : null,
            cpf: emit.CPF ? soDigitos(emit.CPF) : null,
            nome: txt(emit.xNome),
            ie: txt(emit.IE),
            crt: txt(emit.CRT),
            logradouro: txt(end.xLgr),
            numero: txt(end.nro),
            complemento: txt(end.xCpl),
            bairro: txt(end.xBairro),
            municipio: txt(end.xMun),
            uf: txt(end.UF),
            cep: end.CEP ? soDigitos(end.CEP) : null,
        },
        destinatario: {
            documento: normalizarDoc(dest.CNPJ || dest.CPF) || null,
        },
        totais: {
            vProd: n0(tot.vProd),
            vNF: n0(tot.vNF),
        },
        itens,
    };
}

module.exports = { parseNfeOrigem };
