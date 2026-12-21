// Informações complementares (infCpl) da NF-e — UM lugar só para montar e para ler.
//
// FORMATO (dez/2026, pedido do dono): uma informação por LINHA, texto legal separado embaixo:
//
//     NOME FANTASIA
//     Pedido #4772
//     Obs: entregar na porta dos fundos          (só se houver)
//     PROMO - ... / Cobrança: ...                (demais linhas próprias do documento)
//                                                (linha em branco)
//     PERMITE O APROVEITAMENTO DO CREDITO ...    (textos legais, um por linha)
//     DOCUMENTO EMITIDO POR ME OU EPP ...
//
// POR QUE '\n': o DANFE oficial da Focus só quebra linha com '\n' (provado em homologação, 12/2026:
// LF real e a sequência barra+n geram o MESMO XML — a Focus grava a barra+n literal no infCpl; '\n\n'
// dá linha em branco; '#', '|', ';' e '<br>' saem literais no PDF). Antes (até 12/2026) o separador
// era '#' — notas antigas continuam com '#' no XML, por isso os leitores aceitam os dois formatos.

const LF = '\n';

// Texto LIVRE vindo de gente (nome fantasia, observação, motivo, nome de produto): tira '#', CR/LF,
// a sequência barra+n/barra+r e quebras Unicode — ninguém consegue injetar quebra de linha na nota.
function higienizarTexto(texto) {
    return String(texto == null ? '' : texto)
        .replace(/\\[rn]/g, ' ')
        .replace(/[\r\n\u0085\u2028\u2029#]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

// Uma linha do documento nunca pode carregar quebra escondida (o '#' de 'Pedido #N' é legítimo aqui).
function linhaSegura(linha) {
    return String(linha == null ? '' : linha)
        .replace(/\\[rn]/g, ' ')
        .replace(/[\r\n\u0085\u2028\u2029]+/g, ' ')
        .replace(/[ \t]+/g, ' ')
        .trim();
}

/**
 * Monta o texto final: `proprias` (linhas do documento, na ordem) + linha em branco + `legais`.
 * Linhas vazias/nulas somem; sem legais não há linha em branco no fim; sem próprias não há no começo.
 */
function montarInfoComplementar({ proprias = [], legais = [] } = {}) {
    const p = proprias.map(linhaSegura).filter(Boolean);
    const l = legais.map(linhaSegura).filter(Boolean);
    return [p.join(LF), l.join(LF)].filter(Boolean).join(LF + LF);
}

// ── leitura ──────────────────────────────────────────────────────────────────
// "Pedido #N" (notas antigas: "Referente ao pedido #N") logo no INÍCIO do infCpl ou depois de um
// separador: '#' (formato até 12/2026), '>' (abertura da tag <infCpl>), LF real ou a sequência
// barra+n (como a Focus grava o '\n' no XML). Ancorado de propósito: "pedido #12" escrito dentro de uma
// observação ("Obs: igual ao pedido #12") NÃO casa — senão a nota seria vinculada ao pedido errado.
const RE_PEDIDO_NO_INFCPL = /(?:^|[#>\n]|\\n)\s*(?:Referente ao )?pedido\s*#?(\d+)/i;

/** Aceita o XML inteiro ou só o texto do infCpl. Devolve o número do pedido (inteiro) ou null. */
function numeroPedidoDoInfCpl(xmlOuTexto) {
    const m = String(xmlOuTexto || '').match(RE_PEDIDO_NO_INFCPL);
    return m ? parseInt(m[1], 10) : null;
}

/** Texto do infCpl lido de um XML/DANFE: a sequência barra+n (como a Focus grava) vira quebra real. */
function quebrasReaisDoInfCpl(texto) {
    return String(texto == null ? '' : texto).replace(/\\r\\n|\\n|\\r/g, LF);
}

module.exports = { higienizarTexto, montarInfoComplementar, numeroPedidoDoInfCpl, quebrasReaisDoInfCpl, RE_PEDIDO_NO_INFCPL };
