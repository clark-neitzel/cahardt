// Leitura tolerante do campo `detalhes` do AuditLog.
// Algumas ações gravam JSON (ex.: REVERTER_CONFERENCIA) e outras gravam TEXTO PURO
// (ex.: ALTERAR_CADASTRO_IE_CONFIG, REVISAO_IE_CLIENTE). Um JSON.parse cru derrubava a rota inteira
// (500) assim que existia um único log em texto — e o Log de Auditoria ficava vazio.
// Regras: vazio -> null; JSON objeto/array válido -> parseado; qualquer outra coisa -> a própria string.
function lerDetalhesAudit(detalhes) {
    if (detalhes === null || detalhes === undefined || detalhes === '') return null;
    if (typeof detalhes !== 'string') return detalhes;
    const t = detalhes.trim();
    if (t[0] !== '{' && t[0] !== '[') return detalhes; // só objeto/array é JSON; "123"/"true" são texto
    try {
        return JSON.parse(t);
    } catch (_) {
        return detalhes; // texto puro
    }
}

module.exports = { lerDetalhesAudit };
