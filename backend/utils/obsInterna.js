/**
 * Anotações INTERNAS dentro de Pedido.observacoes.
 *
 * O servidor acrescenta uma linha entre colchetes na observação do pedido quando alguém
 * libera a venda para cliente em atraso (inadimplenciaService.exigirResponsavel):
 *   [Fulano se responsabiliza pela venda — cliente com R$ 170,00 em atraso]
 *   [Fulano se responsabiliza pela aprovação — cliente com R$ 170,00 em atraso]
 *   [Fulano responsável — venda à vista para cliente com R$ 170,00 em atraso]
 *
 * Isso é assunto da EMPRESA: continua gravado e aparece nas telas internas, mas NUNCA pode
 * chegar ao cliente (WhatsApp, recibo, informações da NF-e...). Toda saída ao cliente passa
 * por obsParaCliente().
 *
 * Fonte ÚNICA do padrão: pedidoReenvioService (comparação do reenvio) deriva daqui também.
 * Se o texto gerado em inadimplenciaService mudar, mudar AQUI junto.
 */

const FRASES = ['se responsabiliza', 'responsável — venda à vista'];
const FIM = 'em atraso]';
const JANELA_NOME = 200;   // quanto o nome (com possíveis colchetes) pode ocupar antes da frase
const JANELA_VALOR = 200;  // da frase até "em atraso]" (só valor/texto fixo, sem colchetes)

/**
 * Acha, numa linha só, os trechos "[... <frase> ... em atraso]" e devolve [[ini, fim), ...].
 * Varredura LINEAR (sem regex com backtracking): cada frase custa no máximo ~400 caracteres.
 * O colchete de abertura é o que fica sem par ao voltar da frase — assim nome com colchetes
 * ("[João [Gerente] se responsabiliza ...]") funciona e "[portão 2] ... [Fulano se resp...]" não
 * engole o texto do vendedor.
 */
function trechosInternos(linha) {
    const achados = [];
    let pos = 0;
    let fimAchado = -2; // cache do próximo "em atraso]" (-2 = ainda não procurado)
    while (pos < linha.length) {
        let g = -1;
        for (const f of FRASES) {
            const i = linha.indexOf(f, pos);
            if (i !== -1 && (g === -1 || i < g)) g = i;
        }
        if (g === -1) break;
        if (fimAchado !== -1 && fimAchado < g) fimAchado = linha.indexOf(FIM, g);
        if (fimAchado === -1) break; // não há mais "em atraso]" daqui para frente
        // frase -> "em atraso]": curto e sem colchetes no meio
        const fraseLen = FRASES.find(f => linha.startsWith(f, g)).length;
        const meio = linha.slice(g + fraseLen, fimAchado);
        if (fimAchado - g > JANELA_VALOR || meio.includes('[') || meio.includes(']')) { pos = g + 1; continue; }
        // volta da frase até o "[" sem par
        let prof = 0, ini = -1;
        const limite = Math.max(pos, g - JANELA_NOME);
        for (let k = g - 1; k >= limite; k--) {
            const c = linha[k];
            if (c === ']') prof++;
            else if (c === '[') { if (prof === 0) { ini = k; break; } prof--; }
        }
        if (ini === -1) { pos = g + 1; continue; }
        const fim = fimAchado + FIM.length;
        achados.push([ini, fim]);
        pos = fim;
    }
    return achados;
}

function semTrechos(linha, trechos) {
    let out = '', cursor = 0;
    for (const [ini, fim] of trechos) { out += linha.slice(cursor, ini); cursor = fim; }
    return out + linha.slice(cursor);
}

/**
 * Tira da observação as anotações internas, em QUALQUER posição. Texto sem anotação interna volta
 * IDÊNTICO (byte a byte). Se algo foi removido: a linha que só tinha a anotação some, o texto
 * restante fica, no máximo uma linha em branco separa os trechos e as pontas são aparadas.
 * Devolve '' para null/undefined/vazio ou quando não sobra nada.
 */
function obsParaCliente(texto) {
    if (texto === null || texto === undefined) return '';
    const original = String(texto);
    if (!original.includes(FIM)) return original; // caminho rápido: nada a tirar
    const saida = [];
    let mexeu = false, aposRemocao = false;
    for (const linha of original.split('\n')) {
        const trechos = linha.includes(FIM) ? trechosInternos(linha) : [];
        if (trechos.length === 0) {
            if (aposRemocao && linha.trim() === '' && (saida.length === 0 || saida[saida.length - 1].trim() === '')) continue;
            saida.push(linha); aposRemocao = false; continue;
        }
        mexeu = true; aposRemocao = true;
        const resto = semTrechos(linha, trechos);
        if (resto.trim() === '') continue; // linha só da anotação: some inteira
        const cr = linha.endsWith('\r') ? '\r' : '';
        saida.push(resto.trimEnd() + cr); aposRemocao = false;
    }
    return mexeu ? saida.join('\n').trim() : original;
}

/** Tira só as anotações internas que estão no FIM do texto (uma linha inteira cada) — usado na comparação do reenvio. */
function tirarLinhasInternasDoFim(texto) {
    const linhas = String(texto || '').split('\n');
    while (linhas.length) {
        const ult = linhas[linhas.length - 1];
        if (ult.trim() === '') { linhas.pop(); continue; }
        const trechos = ult.includes(FIM) ? trechosInternos(ult) : [];
        if (trechos.length && semTrechos(ult, trechos).trim() === '') { linhas.pop(); continue; }
        break;
    }
    return linhas.join('\n');
}

module.exports = { obsParaCliente, tirarLinhasInternasDoFim };
