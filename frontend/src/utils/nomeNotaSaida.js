// Nome do cliente em tudo que é SAÍDA (separação, conferência, carga, etiqueta):
// principal = razão social (igual à nota fiscal), secundário = fantasia, e o nº da NF-e quando existir.
//
// Payload novo traz { clienteRazao, clienteFantasia, nfNumero } além do antigo `cliente`
// (fantasia || razão). Aparelho offline com a carga baixada ANTES da mudança só tem `cliente` —
// por isso o fallback: principal = clienteRazao ?? cliente; fantasia e NF só se existirem.
// Nunca devolve "undefined"/"null": ausente vira '' (principal/fantasia) ou null (nf).

const limpa = (v) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim());

const norm = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR');

export function nomesSaida(o) {
    const principal = limpa(o?.clienteRazao) || limpa(o?.cliente);
    let fantasia = limpa(o?.clienteFantasia);
    if (fantasia && norm(fantasia) === norm(principal)) fantasia = '';
    const n = o?.nfNumero;
    const nf = n != null && n !== '' && String(n).trim() !== '' ? String(n).trim() : null;
    return { principal, fantasia, nf };
}

/** "RAZÃO SOCIAL (Fantasia)" em uma linha — para textos corridos, avisos e confirmações. */
export function textoClienteSaida(o) {
    const { principal, fantasia } = nomesSaida(o);
    return fantasia ? `${principal} (${fantasia})` : principal;
}

/** "NF 12345" ou '' — para anexar em textos corridos. */
export function textoNfSaida(o) {
    const { nf } = nomesSaida(o);
    return nf ? `NF ${nf}` : '';
}
