/**
 * Congela o RELÓGIO só dentro dos montadores/emissores de NF-e, para os scripts de teste do Simples
 * (dezembro/2026) continuarem verificando o regime Simples depois da virada de 01/01/2027
 * (o regime é decidido pela data de emissão = Date.now() na hora de montar a nota).
 *
 * Uso:  const { congelarRelogioNf } = require('./_relogioNf');  congelarRelogioNf(emissao);
 * Só as funções de montagem/emissão ficam com a data congelada; o resto do script (canhoto, prazos,
 * criação de pedidos) segue com o relógio real. Fora de teste, nada disso é usado.
 */
const DATA_PADRAO = '2026-12-15T15:00:00Z'; // 12:00 em Brasília, antes da virada

const FUNCOES = ['montarNotaVenda', 'montarNotaBonificacao', 'montarNotaDevolucaoBonificacao',
    'emitirVenda', 'emitirDevolucao', 'emitirDevolucaoBonificacao'];

function congelarRelogioNf(servico, iso = DATA_PADRAO) {
    const alvo = Date.parse(iso);
    for (const nome of FUNCOES) {
        const original = servico[nome];
        if (typeof original !== 'function' || original.__relogioCongelado) continue;
        const envolvida = async function (...args) {
            const realNow = Date.now;
            Date.now = () => alvo;
            try { return await original.apply(this, args); }
            finally { Date.now = realNow; }
        };
        envolvida.__relogioCongelado = true;
        servico[nome] = envolvida;
    }
    return servico;
}

module.exports = { congelarRelogioNf, DATA_PADRAO };
