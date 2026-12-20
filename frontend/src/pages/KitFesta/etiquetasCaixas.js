// Etiquetas das caixas do Kit Festa — rolo 40 × 25 mm (Zebra TLP 2844, 2 colunas).
//
// Para cada caixa do pedido sai 1 etiqueta com o nome do sabor (o mesmo do site, em uma
// linha), o número do pedido e o QR da página do Kit Festa (SVG inline: imagem data: não
// dava tempo de decodificar antes do print() síncrono e saía um quadrado vazio); a cada N caixas (padrão 4) sai 1 etiqueta do pedido com
// número, cliente e data/horário da entrega. Impressão na própria página
// (utils/imprimirNaPagina) — nunca window.open nem iframe (regra do iPad).
import { escaparHtml } from '../../utils/imprimirNaPagina';
import { nomeSaida } from '../../utils/nomeCliente';

export const LINK_KIT_FESTA = 'https://hardtsalgados.com.br/kit-festa';

// Frase de agradecimento: gira caixa a caixa (caixa 1 → frase 1, caixa 2 → frase 2…).
// O conjunto é escolhido no painel de etiquetas (opção `frases`, lembrada por usuário).
export const CONJUNTOS_FRASES = {
    carinho: { nome: 'Carinho', frases: [
        'Feito com carinho pra você', 'Obrigado por escolher a Hardt', 'Que a sua festa seja linda!', 'Preparado hoje, com amor',
        'Bom apetite, e boa festa!', 'Sabor de casa na sua mesa', 'A gente ama fazer parte', 'Compartilhe, é feito pra isso',
    ] },
    festa: { nome: 'Clima de festa', frases: [
        'Hora da festa!', 'Salgadinho bom junta gente', 'Parabéns pra quem faz a festa', 'Serve quente, que fica melhor',
        'Guarde um pra você', 'Que venham os convidados!', 'Feito pra alegrar a mesa', 'Brinde, sorria, aproveite',
    ] },
    casa: { nome: 'Casa e família', frases: [
        'Receita da família Hardt', 'Feito à mão, como em casa', 'Com o cuidado de sempre', 'Da nossa cozinha pra sua festa',
        'Massa fininha, recheio farto', 'Tradição desde o primeiro lote', 'Obrigado pela confiança', 'Sabor que a gente conhece',
    ] },
    nenhuma: { nome: 'Sem frase', frases: [] },
};
export const FRASES_CAIXA = CONJUNTOS_FRASES.carinho.frases;

// Fontes das etiquetas (self-host: @font-face em index.css, arquivos em public/fonts/etiquetas). Pré-carregar ao abrir a tela: o print()
// é síncrono no clique e uma fonte ainda não baixada sairia no fallback.
export const FONTES_ETIQUETA = ['700 12pt Fredoka', '600 12pt Fredoka', '700 12pt Caveat', '600 12pt Lora', 'italic 600 12pt Lora'];
export function precarregarFontesEtiqueta() {
    try { FONTES_ETIQUETA.forEach((f) => document.fonts?.load(f).catch(() => {})); } catch { /* sem Font Loading API */ }
}

// Fonte que encolhe para o texto caber em UMA linha (40mm úteis ≈ 26 caracteres a 7pt).
function tamanhoPt(texto, base) {
    const n = String(texto || '').length;
    const k = n <= 14 ? 1 : n <= 19 ? 0.86 : n <= 24 ? 0.74 : n <= 29 ? 0.63 : 0.55;
    return (base * k).toFixed(1) + 'pt';
}
// Pilhas de fonte (as mesmas do CSS da etiqueta): se a Caveat/Fredoka não carregar, o navegador
// cai na próxima da lista — e a medição abaixo usa a MESMA pilha, então o texto sempre cabe.
const PILHA_CURSIVA = "Caveat, 'Segoe Script', 'Bradley Hand', cursive";
const PILHA_NOME = "Fredoka, Manrope, Arial, sans-serif";
const MM_PX = 96 / 25.4; // 1 mm = 3,7795 px (96 dpi)

// Fórmula antiga (calibrada só p/ Caveat) — usada apenas se não houver canvas (teste em node).
function tamanhoFrasePtFormula(texto, teto) {
    const n = Math.max(1, String(texto || '').length);
    return Math.min(teto, 273 / n);
}

/**
 * Maior tamanho (pt) em que o texto cabe em `larguraMm`, medido de verdade com canvas
 * (síncrono — o print() do clique não pode esperar nada). Teto e mínimo em pt.
 */
let _ctx;
function medirPt(texto, { pilha, peso, teto, minimo = 6, larguraMm = 37, folga = 0.96 }) {
    const t = String(texto || '');
    if (!t) return teto;
    try {
        if (_ctx === undefined) _ctx = (typeof document !== 'undefined' && document.createElement('canvas').getContext('2d')) || null;
        if (!_ctx) throw new Error('sem canvas');
        _ctx.font = `${peso} 100px ${pilha}`;
        const w100 = _ctx.measureText(t).width; // largura em px a 100px de fonte
        if (!(w100 > 0)) throw new Error('largura zero');
        const px = (larguraMm * MM_PX * folga) / (w100 / 100);
        return Math.max(minimo, Math.min(teto, px * 0.75));
    } catch {
        return Math.max(minimo, pilha === PILHA_CURSIVA ? tamanhoFrasePtFormula(t, teto) : Number(tamanhoPt(t, teto).replace('pt', '')));
    }
}
function tamanhoFrasePt(texto, teto = 13) {
    // document.fonts.check só informa; a pilha com fallback cursivo cobre o caso "não carregou"
    return medirPt(texto, { pilha: PILHA_CURSIVA, peso: 700, teto }).toFixed(1) + 'pt';
}
const PILHA_SERIFA = "Lora, Georgia, 'Times New Roman', serif";
function tamanhoOlaPt(texto) {
    return medirPt(texto, { pilha: PILHA_CURSIVA, peso: 700, teto: 11.5, minimo: 7, larguraMm: 36 }).toFixed(1) + 'pt';
}
// ─── Nome do cliente na etiqueta "pedido" (40 × 25 mm) ─────────────────────────────────────────────
// Regra: a RAZÃO SOCIAL (o nome da nota) é a prioridade e deve caber inteira sempre que possível; a FANTASIA
// vai numa linha só, por baixo. Nada é cortado "no seco": o que não couber termina com "…" (reticências).
//   • razão: 1 linha quando cabe com letra >= 7,5pt (como sempre foi); senão 2 linhas equilibradas (até 9pt,
//     ou 8,2pt quando há fantasia, para sobrar altura para ela);
//     piso de 6pt — o mesmo piso que a etiqueta já imprimia na Zebra (≈2,1mm de corpo, x-height ≈1mm = 8 pontos
//     a 203 dpi). Abaixo disso não reduz: a 2ª linha termina em "…".
//   • fantasia: 7,5pt no máximo (e nunca maior que a razão), piso 5,5pt (o mesmo de antes); se nem a 5,5pt couber, termina em "…".
//     Se a razão ocupar a altura e não sobrar espaço seguro, a fantasia é omitida (razão nunca é cortada por ela).
// Conta de altura (mm) — a área útil da etiqueta é 25 − 1,4 (topo) − 1,2 (base) = 22,4 mm:
//   fixos: "Feito com carinho para" (pt × 1; cede a 9,5pt se o nome tem 2 linhas/fantasia) + entrega (7pt × 1,1) + ornamento (5,5pt × 1) + rodapé (6,3pt × ≈1,19 = line-height normal da Lora, medido)
//   nome:  linhas × pt × line-height   (line-height 1,3 quando há 2 linhas ou fantasia: a caixa da linha contém
//          as hastes de g/p/q/y/j e as vírgulas — sem overflow:hidden no nome, nada é cortado)
//   sobra para o nome = 22,4 − fixos − folga de segurança.
const PT_MM = 25.4 / 72;            // 1 pt = 0,3528 mm
const ETQ_UTIL_MM = 22.4;           // 25 − padding 1,4 + 1,2
const FOLGA_ALTURA_MM = 0.8;        // respiro entre os blocos + segurança (medida no DOM × calculada, fonte reserva)
const PT_OLA_APERTADO = 9.5;        // "Feito com carinho para" quando o nome ocupa 2 linhas ou tem fantasia
const LH_NOME_1 = 1.1;              // linha única sem fantasia: idêntico ao original
const LH_NOME_N = 1.3;              // 2 linhas ou com fantasia: caixa da linha contém as hastes
const PT_RAZAO_MIN = 6;
const PT_FANT_MIN = 5.5;
const PT_FANT_MAX = 7.5;
const LARG_NOME_MM = 36;            // 40 − 2 × 2 de padding horizontal
const ESTILO_RAZAO = { pilha: PILHA_SERIFA, peso: 600 };

function garantirCtx() {
    if (_ctx === undefined) _ctx = (typeof document !== 'undefined' && document.createElement('canvas').getContext('2d')) || null;
    return _ctx;
}
// largura (mm) do texto num corpo de `pt` — canvas quando há; senão estimativa por nº de caracteres (testes em node)
function larguraMm(texto, { pilha, peso }, pt) {
    const t = String(texto || '');
    if (!t) return 0;
    try {
        const c = garantirCtx();
        if (!c) throw new Error('sem canvas');
        c.font = `${peso} 100px ${pilha}`;
        const w100 = c.measureText(t).width;
        if (!(w100 > 0)) throw new Error('largura zero');
        return (w100 / 100) * (pt / 0.75) / MM_PX;
    } catch {
        return t.length * 0.56 * pt * PT_MM;
    }
}
const USO_MM = LARG_NOME_MM * 0.96; // mesma folga de 4% do resto da etiqueta
// maior corpo (pt) em que o texto cabe em 1 linha, sem teto nem piso
const ptQueCabe = (texto, estilo) => {
    const L = larguraMm(texto, estilo, 100);
    return L > 0 ? (100 * USO_MM) / L : 100;
};
// termina com "…": corta em fim de palavra quando dá; só corta letra se a 1ª palavra sozinha não couber
function comReticencias(texto, estilo, pt) {
    if (larguraMm(texto, estilo, pt) <= USO_MM) return texto;
    const pal = texto.split(' ');
    for (let n = pal.length - 1; n >= 1; n--) {
        const c = `${pal.slice(0, n).join(' ')}…`;
        if (larguraMm(c, estilo, pt) <= USO_MM) return c;
    }
    for (let n = texto.length - 1; n >= 1; n--) {
        const c = `${texto.slice(0, n).trimEnd()}…`;
        if (larguraMm(c, estilo, pt) <= USO_MM) return c;
    }
    return '…';
}
// Devolve { razao: { linhas, pt, lh }, fant: { texto, pt, lh } | null, truncou } — tudo já medido.
export function layoutNomeCliente(razaoBruta, fantasiaBruta, ptOla = 11.5) {
    const razao = String(razaoBruta || '').replace(/\s+/g, ' ').trim();
    let fantTxt = String(fantasiaBruta || '').replace(/\s+/g, ' ').trim();
    let truncou = false;

    // ── razão ──
    let linhas; let pt; let n;
    const uma = ptQueCabe(razao, ESTILO_RAZAO);
    if (uma >= 7.5 || !razao.includes(' ')) {
        // 1 linha (como sempre foi); palavra única que não cabe nem no piso termina em "…"
        pt = Math.max(PT_RAZAO_MIN, Math.min(10.5, uma));
        const l = comReticencias(razao, ESTILO_RAZAO, pt);
        if (l !== razao) truncou = true;
        linhas = [l]; n = 1;
    } else {
        // 2 linhas: quebra no espaço que deixa as duas metades mais equilibradas (largura medida)
        let melhor = null;
        for (let i = 0; i < razao.length; i++) {
            if (razao[i] !== ' ') continue;
            const a = razao.slice(0, i); const b = razao.slice(i + 1);
            const pior = Math.max(larguraMm(a, ESTILO_RAZAO, 100), larguraMm(b, ESTILO_RAZAO, 100));
            if (!melhor || pior < melhor.pior) melhor = { a, b, pior };
        }
        const ptDuas = Math.min(9, (100 * USO_MM) / melhor.pior);
        if (ptDuas >= PT_RAZAO_MIN) {
            pt = ptDuas; linhas = [melhor.a, melhor.b];
        } else {
            // não cabe nem no piso: 1ª linha enche com palavras inteiras; a 2ª termina em "…"
            pt = PT_RAZAO_MIN;
            const pal = razao.split(' ');
            let k = 1;
            while (k < pal.length && larguraMm(pal.slice(0, k + 1).join(' '), ESTILO_RAZAO, pt) <= USO_MM) k++;
            const l1 = comReticencias(pal.slice(0, k).join(' '), ESTILO_RAZAO, pt);
            const resto = pal.slice(k).join(' ');
            if (l1 !== pal.slice(0, k).join(' ')) { linhas = [l1]; } // 1ª palavra já estourou: só 1 linha com "…"
            else linhas = resto ? [l1, comReticencias(resto, ESTILO_RAZAO, pt)] : [l1];
            truncou = true;
        }
        n = linhas.length;
    }
    // altura. Com 2 linhas ou fantasia, "Feito com carinho para" cede até 9,5pt (nome curto sem fantasia: intacto)
    const ptOlaFinal = (n > 1 || fantTxt) ? Math.min(ptOla, PT_OLA_APERTADO) : ptOla;
    const fixosMm = ptOlaFinal * PT_MM + 7 * 1.1 * PT_MM + 5.5 * PT_MM + 6.3 * 1.19 * PT_MM;
    const sobraMm = ETQ_UTIL_MM - fixosMm - FOLGA_ALTURA_MM;
    // com fantasia, o corpo da razão é limitado para sobrar o mínimo seguro dela
    const lh = (n === 1 && !fantTxt) ? LH_NOME_1 : LH_NOME_N;
    const fantMinMm = PT_FANT_MIN * LH_NOME_N * PT_MM;
    const ptMaxAltura = (sobraMm - (fantTxt ? fantMinMm : 0)) / (n * lh * PT_MM);
    // com fantasia, a razão em 2 linhas fica em até 8,2pt: sobram ≈2,9mm para a fantasia (≈6,4pt) e as linhas respiram
    pt = Math.min(pt, ptMaxAltura, (n > 1 && fantTxt) ? 8.2 : 99);
    const razaoMm = n * pt * lh * PT_MM;

    // ── fantasia: 1 linha; reduz/omite antes de cortar a razão ──
    let fant = null;
    if (fantTxt) {
        const ptAltura = (sobraMm - razaoMm) / (LH_NOME_N * PT_MM);
        // a fantasia nunca é maior que a razão (hierarquia: razão = nome da nota)
        const ptTeto = Math.min(PT_FANT_MAX, Math.max(PT_FANT_MIN, pt - 1));
        const ptF = Math.min(ptTeto, Math.max(PT_FANT_MIN, ptQueCabe(fantTxt, ESTILO_RAZAO)), ptAltura);
        if (ptF >= PT_FANT_MIN) {
            const f = comReticencias(fantTxt, ESTILO_RAZAO, ptF);
            if (f !== fantTxt) truncou = true;
            fant = { texto: f, pt: ptF, lh: LH_NOME_N };
        } else { truncou = true; } // sem altura segura: omitida
    }
    return { razao: { linhas, pt, lh }, fant, truncou, ptOla: ptOlaFinal };
}
function tamanhoNomePt(texto, teto = 9.5) {
    return medirPt(texto, { pilha: PILHA_NOME, peso: 700, teto, larguraMm: 36.8, folga: 0.98 }).toFixed(1) + 'pt';
}

export const OPCOES_PADRAO = { cada: 4, nomeLimpo: true, colunas: 2, frases: 'carinho' };

// "COXINHA FRANGO C/25-HF" ou "COXINHA FRANGO C/25 - KIT FESTA" → "COXINHA FRANGO"
// (sufixos do cadastro; a quantidade sai na linha de baixo)
export function nomeDaEtiqueta(nome, limpo) {
    const n = String(nome || '').trim();
    return limpo ? n.replace(/\s*C\/\d+\s*-\s*(HF|KIT\s*FESTA)\s*$/i, '').trim() || n : n;
}

// dataVenda do Delivery vem como yyyy-mm-ddT00:00:00Z: o slice(0,10) dá o mesmo dia que o kanban mostra (toLocaleDateString em UTC).
function dataBr(d) {
    const s = String(d || '').slice(0, 10).split('-');
    return s.length === 3 ? `${s[2]}/${s[1]}` : '';
}

/** Lista de caixas na ordem de impressão: [{ tipo:'sabor', nome, un } | { tipo:'pedido', de, ate }] */
export function sequenciaEtiquetas(pedido, opcoes = {}) {
    const cada = Math.max(1, Number(opcoes.cada) || OPCOES_PADRAO.cada);
    const caixas = [];
    (pedido?.itens || []).forEach((it) => {
        // fração (2,5) ou unidades (100) viram caixas inteiras: arredonda para cima (o painel avisa se passar de 60)
        const q = Math.ceil(Math.max(0, Number(it.quantidade) || 0));
        const nome = `${it.nomeProduto || ''}${it.opcao ? ` (${it.opcao})` : ''}`;
        for (let i = 0; i < q && caixas.length < 500; i++) caixas.push({ tipo: 'sabor', nome, un: it.unidadesPorCaixa });
    });
    const seq = [];
    caixas.forEach((c, i) => {
        seq.push(c);
        const fim = (i + 1) % cada === 0 || i === caixas.length - 1;
        if (fim) seq.push({ tipo: 'pedido', de: i + 1 - (i % cada), ate: i + 1, total: caixas.length });
    });
    return seq;
}

/**
 * Card do kanban do Delivery → objeto no formato que montarEtiquetas espera.
 * Pedido vindo do site do Kit Festa usa horário e caixas do site; os demais usam os itens
 * do próprio pedido (quantidade = caixas) e a data de entrega, sem horário.
 */
export function pedidoDoDelivery(card) {
    const kf = card?.kitFesta;
    // Etiqueta é papel de SAÍDA: razão social (igual à NF) como nome principal e a fantasia na linha de baixo
    // (só se existir e for distinta). Sem cliente cadastrado, segue o nome digitado no site (kf.nomeCliente).
    const n = nomeSaida(card?.cliente, '');
    const nomeCliente = n.principal || kf?.nomeCliente || '';
    const nomeClienteSub = n.principal ? (n.secundario || '') : '';
    if (kf) return { numero: card.numero, nomeCliente, nomeClienteSub, modo: kf.modo, data: kf.data, horario: kf.horario, itens: kf.itens || [] };
    return {
        numero: card?.numero, nomeCliente, nomeClienteSub, modo: 'entrega', data: card?.dataVenda, horario: '',
        itens: (card?.itens || []).map((i) => ({ nomeProduto: i.produto?.nome, quantidade: i.quantidade, unidadesPorCaixa: null })),
    };
}

/** Monta { estilos, corpo } prontos para imprimirNaPagina(estilos, corpo). */
export function montarEtiquetas(pedido, { qrSvg, cada, nomeLimpo, colunas, frases } = {}) {
    const op = { ...OPCOES_PADRAO, cada, nomeLimpo, colunas, frases };
    const listaFrases = (CONJUNTOS_FRASES[op.frases] || CONJUNTOS_FRASES.carinho).frases;
    if (op.cada == null) op.cada = OPCOES_PADRAO.cada;
    if (op.nomeLimpo == null) op.nomeLimpo = OPCOES_PADRAO.nomeLimpo;
    const cols = Number(op.colunas) === 1 ? 1 : 2;
    const seq = sequenciaEtiquetas(pedido, op);
    const entrega = pedido.modo === 'entrega';

    let nCaixa = 0;
    const etq = (e) => {
        if (e.tipo === 'pedido') {
            // "Clássica": serifa, centralizada, sem borda
            const nc = layoutNomeCliente(pedido.nomeCliente, pedido.nomeClienteSub, parseFloat(tamanhoOlaPt('Feito com carinho para')));
            return `<div class="etq pedido">
                <div class="ola" style="font-size:${nc.ptOla.toFixed(1)}pt">Feito com carinho para</div>
                <div class="cli" style="font-size:${nc.razao.pt.toFixed(1)}pt;line-height:${nc.razao.lh}">${nc.razao.linhas.map(escaparHtml).join('<br>')}</div>
                ${nc.fant ? `<div class="fant" style="font-size:${nc.fant.pt.toFixed(1)}pt;line-height:${nc.fant.lh}">${escaparHtml(nc.fant.texto)}</div>` : ''}
                <div class="ent">${entrega ? 'entrega' : 'retirada'} ${dataBr(pedido.data)}${pedido.horario ? ` às ${escaparHtml(pedido.horario)}` : ''}</div>
                <div class="orn">✿ ❧ ✿</div>
                <div class="rod">Pedido #${escaparHtml(pedido.numero)} · caixas ${e.de}–${e.ate} de ${e.total}</div>
            </div>`;
        }
        // "Caseira": fonte arredondada, QR, pedido e frase manuscrita que muda a cada caixa
        const nome = nomeDaEtiqueta(e.nome, op.nomeLimpo);
        const frase = listaFrases.length ? listaFrases[nCaixa++ % listaFrases.length] : '';
        return `<div class="etq sabor">
            <div class="nome" style="font-size:${tamanhoNomePt(nome)}">${escaparHtml(nome)}</div>
            <div class="linha">
                ${qrSvg ? `<div class="qr">${qrSvg}</div>` : ''}
                <div class="txt">
                    <div class="ped">Pedido<b>#${escaparHtml(pedido.numero)}</b></div>
                    ${e.un ? `<div class="un">${escaparHtml(e.un)} unidades</div>` : ''}
                </div>
            </div>
            ${frase ? `<div class="frase" style="font-size:${tamanhoFrasePt(frase)}">${escaparHtml(frase)}</div>` : ''}
        </div>`;
    };

    const paginas = [];
    for (let i = 0; i < seq.length; i += cols) {
        paginas.push(`<div class="pag">${seq.slice(i, i + cols).map(etq).join('')}</div>`);
    }

    const largPag = cols === 2 ? '84mm' : '40mm';
    const estilos = `
        @page { size: ${largPag} 25mm; margin: 0; }
        html.modo-impressao #area-impressao { width: ${largPag} !important; max-width: none !important; margin: 0 !important; }
        #area-impressao { color: #000; }
        #area-impressao .pag { width: ${largPag}; height: 25mm; display: flex; overflow: hidden;
            ${cols === 2 ? 'padding-left: 2mm; gap: 2mm;' : ''} page-break-after: always; break-after: page; }
        #area-impressao .etq { width: 40mm; height: 25mm; flex: none; overflow: hidden; background: #fff; box-sizing: border-box; }
        #area-impressao .pag:last-child { page-break-after: auto; break-after: auto; }
        /* caixa — "Caseira" */
        #area-impressao .etq.sabor { font-family: Fredoka, Manrope, Arial, sans-serif; padding: 1.2mm 1.6mm 0.8mm; display: flex; flex-direction: column; }
        #area-impressao .nome { font-weight: 700; line-height: 1; white-space: nowrap; overflow: hidden; letter-spacing: -.01em; }
        #area-impressao .linha { display: flex; gap: 1.5mm; flex: 1; min-height: 0; margin-top: 0.8mm; }
        #area-impressao .qr { width: 12.5mm; height: 12.5mm; flex: none; }
        #area-impressao .qr svg { width: 12.5mm; height: 12.5mm; display: block; }
        #area-impressao .txt { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: space-between; }
        #area-impressao .ped { font-weight: 600; font-size: 7pt; line-height: 1; }
        #area-impressao .ped b { display: block; font-weight: 700; font-size: 10.5pt; line-height: 1; margin-top: 0.4mm; white-space: nowrap; }
        #area-impressao .un { font-weight: 600; font-size: 6.5pt; white-space: nowrap; }
        #area-impressao .frase { font-family: ${PILHA_CURSIVA}; font-weight: 700; line-height: 1; margin-top: 0.6mm; white-space: nowrap; overflow: hidden; text-align: center; }
        /* pedido — "Clássica", sem borda */
        #area-impressao .etq.pedido { font-family: Lora, Georgia, 'Times New Roman', serif; padding: 1.4mm 2mm 1.2mm; display: flex; flex-direction: column; justify-content: space-between; text-align: center; }
        #area-impressao .etq.pedido .ola { font-family: ${PILHA_CURSIVA}; font-weight: 700; line-height: 1; white-space: nowrap; overflow: hidden; }
        #area-impressao .etq.pedido .cli { font-weight: 600; line-height: 1.1; white-space: nowrap; }
        #area-impressao .etq.pedido .fant { font-weight: 600; line-height: 1.3; white-space: nowrap; }
        #area-impressao .etq.pedido .ent { font-style: italic; font-weight: 600; font-size: 7pt; line-height: 1.1; white-space: nowrap; }
        #area-impressao .etq.pedido .orn { font-size: 5.5pt; letter-spacing: .3em; line-height: 1; }
        #area-impressao .etq.pedido .rod { font-size: 6.3pt; white-space: nowrap; }
    `;
    return { estilos, corpo: paginas.join(''), total: seq.length, caixas: seq.filter((e) => e.tipo === 'sabor').length };
}
