// DESFECHO de uma execução que a rota respondeu 2xx: "2xx" não quer dizer "fez tudo". Rota de LOTE responde 201 mesmo quando
// só parte (ou nenhuma) das linhas deu certo — ex.: despesas-lote devolve `{ criadas: 16, falhas: [{...}] }`. Daqui sai
// `desfecho: { tipo: 'TOTAL' | 'PARCIAL' | 'NADA', feitos?, falhas? }` (só números; nunca nome/valor), usado pelo aviso do chat e pela API.
//
// Regra genérica e CONSERVADORA (lê o resultado já redigido, objeto ou lista):
//  - "feitos" = primeiro contador numérico conhecido (FEITOS) ou, em `resultados[]`, os itens com status OK/JA_*;
//  - "falhas" = tamanho das listas de falha (falhas, erros, ignoradas, naoFecham), contadores numéricos de não-feito (totalIgnoradas...) e itens de `resultados[]` com status ERRO/SEM_BAIXA/FALHA;
//  - sem falhas → TOTAL; falhas e 0 feitos → NADA; falhas e algum feito (ou feito desconhecido) → PARCIAL; `ok:false`/`sucesso:false` → NADA.
// Campos conferidos nas respostas reais: despesas-lote {criadas,falhas[]}; contas-pagar/baixar-lote {baixadas,ignoradas[]};
// contas-receber/baixa-lote {totalBaixadas,totalIgnoradas} (NÃO distingue o motivo das ignoradas: conservador, conta como não feita);
// pcp/itens/importar-lote [{sucesso,item|erro}]; clientes/lote {count} (count 0 sem falhas = TOTAL com 0 feitos); conciliar-auto {conciliados,restantes}; confirmar-identificadas
// {confirmadas,naoFecham[]}; caixa/cobrancas-rota/baixar e caixa/quitar-ca {resultados:[{status}]}; conciliar-unificado/importar
// são operação única (erro vira não-2xx) ou idempotentes (duplicados não são falha) → TOTAL.
const FEITOS = ['criadas', 'lancadas', 'baixadas', 'totalBaixadas', 'conciliadas', 'conciliados', 'confirmadas', 'quitadas', 'totalQuitadas', 'totalCriadas', 'sucesso', 'sucessos', 'count'];
const NAO_FEITOS_LISTA = ['falhas', 'erros', 'ignoradas', 'naoFecham'];
const NAO_FEITOS_NUM = ['falhas', 'erros', 'ignoradas', 'totalIgnoradas']; // `restantes` (conciliar-auto: o que não casou sozinho) é resultado NORMAL: informativo, não é falha
const STATUS_FALHA = new Set(['ERRO', 'SEM_BAIXA', 'FALHA']);
// `ignoradas[].motivo` que NÃO é falha: a parcela já estava resolvida (idempotente; repetir o lote não é erro). Qualquer outro motivo conta como falha.
const MOTIVOS_NEUTROS = new Set(['já paga', 'já baixada', 'sem saldo']);

const ehNum = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

function desfechoDe(resultado) {
    try {
        const r = Array.isArray(resultado) ? { resultados: resultado } : resultado;
        if (!r || typeof r !== 'object') return { tipo: 'TOTAL' };
        if (r.ok === false || r.sucesso === false) return { tipo: 'NADA', feitos: 0 };
        let feitos = null;
        for (const k of FEITOS) if (ehNum(r[k])) { feitos = r[k]; break; }
        let falhas = 0;
        const contou = new Set();
        for (const k of NAO_FEITOS_LISTA) {
            if (!Array.isArray(r[k])) continue;
            contou.add(k);
            // contas-pagar/baixar-lote distingue o motivo de cada ignorada: "já paga"/"sem saldo" é idempotência, não falha
            falhas += k === 'ignoradas' ? r[k].filter((x) => !(x && typeof x === 'object' && MOTIVOS_NEUTROS.has(String(x.motivo || '').toLowerCase()))).length : r[k].length;
        }
        for (const k of NAO_FEITOS_NUM) if (!contou.has(k) && ehNum(r[k])) falhas += r[k];
        if (Array.isArray(r.resultados)) {
            let ok = 0;
            for (const it of r.resultados) {
                const st = it && typeof it === 'object' ? String(it.status || '').toUpperCase() : '';
                // item com `sucesso`/`ok` booleano (ex.: pcp/itens/importar-lote responde uma lista de { sucesso, item | erro })
                const bool = it && typeof it === 'object' ? (typeof it.sucesso === 'boolean' ? it.sucesso : (typeof it.ok === 'boolean' ? it.ok : null)) : null;
                if (STATUS_FALHA.has(st) || bool === false) falhas += 1; else if (st === 'OK' || st.startsWith('JA_') || bool === true) ok += 1;
            }
            if (feitos === null) feitos = ok;
        }
        const base = ehNum(r.restantes) ? { restantes: r.restantes } : {}; // informativo (aditivo), nunca muda o tipo
        if (falhas === 0) return feitos === null ? { tipo: 'TOTAL', ...base } : { tipo: 'TOTAL', feitos, ...base };
        if (feitos === 0) return { tipo: 'NADA', feitos: 0, falhas, ...base };
        return feitos === null ? { tipo: 'PARCIAL', falhas, ...base } : { tipo: 'PARCIAL', feitos, falhas, ...base };
    } catch (_) {
        return { tipo: 'TOTAL' }; // na dúvida não alarma; o resultado completo continua nos detalhes do administrador
    }
}

module.exports = { desfechoDe, FEITOS };
