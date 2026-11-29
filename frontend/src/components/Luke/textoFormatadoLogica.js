// Lógica PURA (sem React) do renderizador de texto leve do Luke. Fica separada para poder ser testada no Node.
// NUNCA gera HTML: só devolve uma árvore de blocos/pedaços que o componente transforma em elementos do React
// (o React escapa todo texto). Links NÃO viram clicáveis: URL é texto puro.

// ── Valores em reais: "R$ 2.669,00", "R$ 7000", "R$ 12,5" ──
const RE_DINHEIRO = /R\$\s?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?/g;

function dividirDinheiro(texto) {
    const saida = [];
    let ultimo = 0;
    RE_DINHEIRO.lastIndex = 0;
    let m;
    while ((m = RE_DINHEIRO.exec(texto)) !== null) {
        if (m.index > ultimo) saida.push({ t: 'txt', v: texto.slice(ultimo, m.index) });
        saida.push({ t: 'rs', v: m[0] });
        ultimo = m.index + m[0].length;
    }
    if (ultimo < texto.length) saida.push({ t: 'txt', v: texto.slice(ultimo) });
    return saida;
}

const ehPalavra = (c) => !!c && /[\p{L}\p{N}_]/u.test(c);

// Pedaços de uma linha: txt | rs (dinheiro) | b (negrito) | i (itálico) | code. Marcação sem par fica como texto.
export function parseInline(str, { semNegrito = false, semItalico = false } = {}) {
    const saida = [];
    let buf = '';
    const soltar = () => { if (buf) { saida.push(...dividirDinheiro(buf)); buf = ''; } };
    let i = 0;
    // LINEAR: se a procura pelo fechamento falhou a partir de um ponto, falha para todo ponto posterior (o conjunto de
    // candidatos só encolhe) — então desiste daquela marcação no resto da linha. Evita o custo quadrático ("a *" × milhares).
    let semCodigo = false; let semTriplo = false; let semDuplo = false; let semSimples = false;
    while (i < str.length) {
        const c = str[i];
        if (c === '`' && !semCodigo) {
            const j = str.indexOf('`', i + 1);
            if (j === -1) semCodigo = true;
            else if (j > i + 1 && !str.slice(i + 1, j).includes('\n')) { soltar(); saida.push({ t: 'code', v: str.slice(i + 1, j) }); i = j + 1; continue; }
        }
        if (c === '*' && str[i + 1] === '*' && str[i + 2] === '*' && !semNegrito && !semItalico && !semTriplo) {
            const j = str.indexOf('***', i + 3);
            if (j === -1) semTriplo = true;
            else if (j > i + 3 && str.slice(i + 3, j).trim()) {
                soltar();
                saida.push({ t: 'b', filhos: [{ t: 'i', filhos: parseInline(str.slice(i + 3, j), { semNegrito: true, semItalico: true }) }] });
                i = j + 3; continue;
            }
        }
        if (c === '*' && str[i + 1] === '*' && !semNegrito && !semDuplo) {
            const j = str.indexOf('**', i + 2);
            if (j === -1) semDuplo = true;
            else if (j > i + 2 && str.slice(i + 2, j).trim()) {
                soltar();
                saida.push({ t: 'b', filhos: parseInline(str.slice(i + 2, j), { semNegrito: true, semItalico }) });
                i = j + 2; continue;
            }
        }
        if (c === '*' && str[i + 1] !== '*' && str[i + 1] !== undefined && !/\s/.test(str[i + 1]) && !semItalico && !semSimples && !ehPalavra(str[i - 1])) {
            let j = i + 1;
            let achou = -1;
            while ((j = str.indexOf('*', j)) !== -1) {
                if (str[j + 1] === '*') { j += 2; continue; }
                if (!/\s/.test(str[j - 1]) && !ehPalavra(str[j + 1])) { achou = j; break; }
                j += 1;
            }
            if (achou === -1) semSimples = true;
            if (achou > i + 1) {
                soltar();
                saida.push({ t: 'i', filhos: parseInline(str.slice(i + 1, achou), { semNegrito, semItalico: true }) });
                i = achou + 1; continue;
            }
        }
        buf += c;
        i += 1;
    }
    soltar();
    return saida;
}

// ── Blocos: parágrafos (linha em branco separa), listas "- ", "• ", "* " e "1. " ──
const RE_MARCADOR = /^\s*[-•*–]\s+(.*)$/;
const RE_NUMERADO = /^\s*(\d{1,2})[.)]\s+(.*)$/;

export function parseBlocos(texto) {
    const linhas = String(texto ?? '').replace(/\r\n?/g, '\n').split('\n');
    const blocos = [];
    let atual = null;
    const fechar = () => { atual = null; };
    for (const bruta of linhas) {
        const linha = bruta.replace(/\s+$/, '');
        if (!linha.trim()) { fechar(); continue; }
        let m = RE_MARCADOR.exec(linha);
        if (m) {
            if (atual?.tipo !== 'ul') { atual = { tipo: 'ul', itens: [] }; blocos.push(atual); }
            atual.itens.push(m[1].trim());
            continue;
        }
        m = RE_NUMERADO.exec(linha);
        if (m) {
            if (atual?.tipo !== 'ol') { atual = { tipo: 'ol', inicio: Number(m[1]), itens: [] }; blocos.push(atual); }
            atual.itens.push(m[2].trim());
            continue;
        }
        if ((atual?.tipo === 'ul' || atual?.tipo === 'ol') && /^\s/.test(bruta)) {
            atual.itens[atual.itens.length - 1] += ` ${linha.trim()}`; // continuação recuada do item
            continue;
        }
        if (atual?.tipo !== 'p') { atual = { tipo: 'p', linhas: [] }; blocos.push(atual); }
        atual.linhas.push(linha.trim());
    }
    return blocos;
}

// ── Heurística para mensagem LONGA e SEM marcação (o Luke às vezes manda tudo corrido) ──
export const LIMITE_LONGO = 280;
const PALAVRAS_GANCHO = ['Ainda', 'Agora', 'Me confirme', 'Fica pendente', 'Pronto', 'Próximo', 'Falta', 'Atenção'];
const RE_GANCHO = new RegExp(`([.!?])[ \\t]+(?=(?:${PALAVRAS_GANCHO.join('|')})\\b)`, 'g');
// item de enumeração: "R$ 2.669,00 (Auriverde, NF-e 729600 parc. 2)" — parênteses com um nível de aninhamento
const ITEM = String.raw`R\$\s?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?\s*\((?:[^()]|\([^()]*\))*\)`;
const SEP = String.raw`(?:,[ \t]+e[ \t]+|,[ \t]+|;[ \t]+|[ \t]+e[ \t]+)`;
const RE_ENUM = new RegExp(`${ITEM}(?:${SEP}${ITEM})+`, 'g');

// Tem marcação própria (o autor já formatou)? Então não mexemos.
export function temMarcacao(texto) {
    return /\n/.test(texto) || /\*\*|`/.test(texto) || /(^|\s)\*[^\s*]/.test(texto) || /^\s*(?:[-•*–]|\d{1,2}[.)])\s+/m.test(texto);
}

// Devolve { texto, cortes } — `cortes` lista [início, fim) do ORIGINAL que foram descartados (só vírgula/"e" que ligava
// os itens de uma lista). Tudo o mais é preservado na mesma ordem; só entram quebras de linha e "- ".
export function organizarTextoLongo(original) {
    const orig = String(original ?? '');
    const sem = { texto: orig, cortes: [] };
    if (orig.length <= LIMITE_LONGO || temMarcacao(orig)) return sem;

    // 1) enumerações com 3+ itens viram lista
    let saida = '';
    let pos = 0;
    const cortes = [];
    RE_ENUM.lastIndex = 0;
    let m;
    while ((m = RE_ENUM.exec(orig)) !== null) {
        const ini = m.index;
        const fim = ini + m[0].length;
        // depois da lista tem que vir fim do texto, ponto/dois-pontos/exclamação (senão a frase continua: não mexe)
        const resto = orig.slice(fim);
        if (!/^\s*$|^[.!?:]/.test(resto)) continue;
        const itens = [];
        const cortesRun = [];
        const reItem = new RegExp(ITEM, 'g');
        let mi; let fimAnt = -1;
        while ((mi = reItem.exec(m[0])) !== null) {
            if (fimAnt >= 0) cortesRun.push([ini + fimAnt, ini + mi.index]); // separador entre itens
            itens.push(mi[0]);
            fimAnt = mi.index + mi[0].length;
        }
        if (itens.length < 3) continue;
        cortes.push(...cortesRun);
        saida += orig.slice(pos, ini).replace(/[ \t]+$/, '') + '\n' + itens.map((t) => `- ${t}`).join('\n');
        pos = fim;
        // pontuação final da frase fica colada ao último item
        const fecho = /^[.!?:]/.exec(resto);
        if (fecho) { saida += fecho[0]; pos += 1; }
        const depois = orig.slice(pos);
        if (depois.trim()) saida += '\n\n';
        pos += depois.length - depois.replace(/^[ \t]+/, '').length;
    }
    saida += orig.slice(pos);

    // 2) parágrafos antes das palavras-gancho
    saida = saida.replace(RE_GANCHO, '$1\n\n');

    if (saida === orig) return sem;
    return { texto: saida, cortes };
}

// Conveniência: texto → blocos já com a heurística
export function blocosDoTexto(texto) {
    return parseBlocos(organizarTextoLongo(texto).texto);
}

// Concatena todo o texto visível dos blocos (para o teste de "nada se perde")
export function textoDosBlocos(blocos) {
    const fl = (ps) => ps.map((p) => (p.t === 'b' || p.t === 'i' ? fl(p.filhos) : p.v)).join('');
    return blocos.map((b) => (b.tipo === 'p' ? b.linhas.map((l) => fl(parseInline(l))).join('') : b.itens.map((it) => fl(parseInline(it))).join(''))).join('');
}
