// Nome do cliente — regra única do sistema (cadastro: Nome = razão social, NomeFantasia = fantasia opcional).
//   SAÍDA (faturamento, carga, papel que acompanha a mercadoria): principal = RAZÃO (é o que a NF-e imprime),
//                                                                   secundário = fantasia (só se for distinta).
//   VENDA (vendedor escolhendo cliente): principal = FANTASIA (ou razão), secundário = razão (só se a fantasia for distinta).
// Funções puras — sem React, sem rede.

// Sem acento, sem caixa, sem espaço duplo
export const normNome = (t) =>
    String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

// Fantasia só quando existe e é diferente da razão social. Devolve a fantasia (texto) ou null.
export const fantasiaDistinta = (cliente) => {
    const f = cliente?.NomeFantasia;
    if (!f || !String(f).trim()) return null;
    if (cliente?.Nome && normNome(f) === normNome(cliente.Nome)) return null;
    return String(f).trim();
};

// Saída: razão em destaque, fantasia por baixo. `fallback` cobre cliente ausente (ex.: lead da amostra).
export const nomeSaida = (cliente, fallback = '-') => {
    const razao = cliente?.Nome && String(cliente.Nome).trim() ? String(cliente.Nome).trim() : null;
    const fant = fantasiaDistinta(cliente);
    if (razao) return { principal: razao, secundario: fant };
    // Sem razão cadastrada: usa a fantasia como principal; senão o fallback
    if (fant) return { principal: fant, secundario: null };
    return { principal: fallback, secundario: null };
};

// Venda: fantasia em destaque (ou razão se não houver), razão por baixo quando a fantasia é distinta.
export const nomeVenda = (cliente, fallback = '-') => {
    const razao = cliente?.Nome && String(cliente.Nome).trim() ? String(cliente.Nome).trim() : null;
    const fant = fantasiaDistinta(cliente);
    if (fant) return { principal: fant, secundario: razao };
    return { principal: razao || fallback, secundario: null };
};

// true se o texto (já normalizado com normNome) aparece na razão OU na fantasia.
export const clienteCasaBusca = (cliente, textoNormalizado) => {
    const t = normNome(textoNormalizado);
    if (!t) return true;
    return normNome(cliente?.Nome).includes(t) || normNome(cliente?.NomeFantasia).includes(t);
};

// Lista de Pedidos (tela de VENDA): mesma regra do `nomeVenda` — fantasia em destaque, razão por baixo
// só quando a fantasia existe e é diferente. `fallback` entra como principal se não houver nenhum dos dois
// nomes (nunca devolve "undefined"; sem fallback devolve texto vazio).
export const nomeClienteVenda = (cliente, fallback = '') => nomeVenda(cliente, fallback == null ? '' : String(fallback));
