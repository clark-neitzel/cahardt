// Etiqueta da BOLSA (uma por bolsa) — 100 × 120 mm, só preto no branco. Layout do mock aprovado:
// faixa do topo "Hardt Salgados · Carga #482", "BOLSA", "1 de 3" bem grande, cliente grande, cidade e rodapé
// "Pedido … · Entrega dd/mm · Motorista …". SEM lista de produtos e SEM área preta cheia (gruda o ribbon da
// Zebra) — só bordas/linhas. Mesmo caminho de rasterização da etiqueta do pedido (800×960 dots).
import { escaparHtml } from '../../../utils/imprimirNaPagina';
import { ajustarTexto, carregarFontesFuncionario } from '../../RH/etiquetasFuncionario';
import { normNome } from '../../../utils/nomeCliente';

const PILHA = "Manrope, 'SF Pro Text', Arial, Helvetica, sans-serif";
export const MAX_BOLSAS = 20; // = teto da fila (PLANO 2.3 item 4)

const limpo = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const dataBr = (v) => {
    const s = String(v || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s.slice(8, 10)}/${s.slice(5, 7)}` : '';
};

/**
 * dados = { etiqueta:'#904512', cliente (= RAZÃO SOCIAL, igual à nota), fantasia?, nf?, cidade, rotuloLocal?, cargaNumero, dataSaida:'YYYY-MM-DD', motorista }
 * Devolve { estilos, etiquetas:[html × total], corpo }.
 */
export function montarEtiquetaBolsa(dados = {}, total = 1) {
    const n = Math.max(1, Math.min(MAX_BOLSAS, parseInt(total, 10) || 1));
    const cliente = limpo(dados.cliente).toLocaleUpperCase('pt-BR') || 'CLIENTE';
    const cidade = limpo(dados.cidade);
    const rotuloLocal = limpo(dados.rotuloLocal); // só quando a entrega NÃO vai ao cadastro (OUTRA LOJA / OUTRO ENDEREÇO)
    const entrega = dataBr(dados.dataSaida);
    let fantasia = limpo(dados.fantasia).toLocaleUpperCase('pt-BR');
    if (normNome(fantasia) === normNome(cliente)) fantasia = ''; // mesma normalização do resto do sistema (sem acento/caixa/espaço duplo)
    const nf = limpo(dados.nf);

    // ── Orçamento de altura (mm) — o rodapé NUNCA pode ser cortado ──
    // Etiqueta 120mm − borda 2×0,6 − padding-inferior 4 = 114,8mm de conteúdo. Blocos fixos (pior caso = com tudo):
    //   faixa 11 + filete 0,9 = 11,9 | "BOLSA"/NF: 4 + 16pt(5,64) = 9,64 (sem NF: 4 + 13pt(4,59) = 8,59)
    //   número 78pt = 27,52 | cliente: margem 4 + filete 0,9 + respiro 3 = 7,9 | cidade: 2 + 17pt×1,1(6,6) = 8,6
    //   rótulo do local: 1 + 12pt×1,1(4,66) = 5,66 | rodapé: filete 0,4 + respiro 2 + 2 linhas 10pt×1,25(8,82) = 11,22
    // Pior caso (NF + cidade + rótulo + rodapé 2 linhas) = 82,44 → sobram 32,36mm; descontada a folga de 0,8 = 31,56mm
    // para razão + 1,5 de vão + fantasia. Sem rótulo de local sobram 37,2 (cabe o teto de 24 + 1,5 + 10,5).
    const MM_PT = 25.4 / 72;
    const fixos = 11.9 + (nf ? 9.64 : 8.59) + 27.52 + 7.9 + (cidade ? 8.6 : 0) + (rotuloLocal ? 5.66 : 0) + 11.22;
    const disponivel = 114.8 - fixos - 0.8;
    const altReal = (aj, entrelinhaCss) => Math.max(1, aj.linhas.length) * aj.pt * entrelinhaCss * MM_PT; // altura real (CSS: razão 1,08 · fantasia 1,1)
    // nome do cliente: o maior corpo (pt) em que cabe em até 3 linhas.
    // Fantasia (só quando existe e é diferente) logo abaixo, menor mas legível. Se razão + fantasia passarem do espaço
    // (ex.: razão 3 linhas + fantasia 2 linhas + rótulo de local), a razão cede altura 1mm por vez até fechar a conta.
    let altNome = fantasia ? 24 : 30;
    let nome = ajustarTexto(cliente, { larguraMm: 90, alturaMm: altNome, maxLinhas: 3, tetoPt: 26, minPt: 12 });
    let fan = null;
    if (fantasia) {
        fan = ajustarTexto(fantasia, { larguraMm: 90, alturaMm: 9, maxLinhas: 2, tetoPt: 15, minPt: 10, peso: 700 });
        while (altNome > 8 && altReal(nome, 1.08) + 1.5 + altReal(fan, 1.1) > disponivel) {
            altNome -= 1;
            nome = ajustarTexto(cliente, { larguraMm: 90, alturaMm: altNome, maxLinhas: 3, tetoPt: 26, minPt: 12 });
        }
    }
    // nome cortado no mínimo (nome gigante): reticências na última linha, para ninguém achar que é o nome inteiro
    const linhasDe = (aj, bruto) => {
        const ls = aj.linhas.length ? [...aj.linhas] : [bruto];
        if (aj.cortou) ls[ls.length - 1] = `${ls[ls.length - 1]}…`;
        return ls;
    };
    const rodape = [
        dados.etiqueta ? `Pedido ${limpo(dados.etiqueta)}` : '',
        entrega ? `Entrega ${entrega}` : '',
        limpo(dados.motorista) ? `Motorista ${limpo(dados.motorista)}` : '',
    ].filter(Boolean).join(' · ');
    const carga = dados.cargaNumero != null && dados.cargaNumero !== '' ? `Carga #${escaparHtml(dados.cargaNumero)}` : 'Carga';

    const etiquetas = [];
    for (let i = 1; i <= n; i++) {
        etiquetas.push(`<div class="etq bolsa">
        <div class="faixa"><span>HARDT SALGADOS</span><span>${carga}</span></div>
        <div class="rot"><span>BOLSA</span>${nf ? `<span class="nf">NF ${escaparHtml(nf)}</span>` : ''}</div>
        <div class="num">${i}<small> de ${n}</small></div>
        <div class="cli" style="font-size:${nome.pt}pt">${linhasDe(nome, cliente).map((l) => `<div class="ln">${escaparHtml(l)}</div>`).join('')}${fan ? `<div class="fan" style="font-size:${fan.pt}pt">${linhasDe(fan, fantasia).map((l) => `<div class="ln">${escaparHtml(l)}</div>`).join('')}</div>` : ''}</div>
        ${cidade ? `<div class="cid">${escaparHtml(cidade)}</div>` : ''}
        ${rotuloLocal ? `<div class="cid2">${escaparHtml(rotuloLocal)}</div>` : ''}
        <div class="rod">${escaparHtml(rodape)}</div>
    </div>`);
    }

    const estilos = `
        #area-impressao { color: #000; }
        #area-impressao .etq.bolsa { width: 100mm; height: 120mm; box-sizing: border-box; background: #fff; color: #000; overflow: hidden;
            font-family: ${PILHA}; display: flex; flex-direction: column; border: 0.6mm solid #000; padding: 0 5mm 4mm; }
        #area-impressao .bolsa .faixa { flex: none; height: 11mm; display: flex; align-items: center; justify-content: space-between; gap: 3mm;
            border-bottom: 0.9mm solid #000; font-size: 10pt; font-weight: 800; letter-spacing: 0.14em; white-space: nowrap; }
        #area-impressao .bolsa .rot { flex: none; margin-top: 4mm; font-size: 13pt; font-weight: 800; letter-spacing: 0.2em; line-height: 1; display: flex; align-items: flex-end; justify-content: space-between; gap: 3mm; }
        #area-impressao .bolsa .rot .nf { font-size: 16pt; letter-spacing: 0; white-space: nowrap; }
        #area-impressao .bolsa .num { flex: none; font-size: 78pt; font-weight: 800; line-height: 1; white-space: nowrap; }
        #area-impressao .bolsa .num small { font-size: 28pt; font-weight: 800; }
        #area-impressao .bolsa .cli { margin-top: 4mm; border-top: 0.9mm solid #000; padding-top: 3mm; font-weight: 800; line-height: 1.08; letter-spacing: -0.01em; flex: 0 1 auto; overflow: hidden; /* rede de segurança: se algum dia faltar espaço, é o nome que encolhe/corta — o rodapé (flex:none) nunca */ }
        #area-impressao .bolsa .cli .ln { white-space: nowrap; }
        #area-impressao .bolsa .cli .fan { margin-top: 1.5mm; font-weight: 700; line-height: 1.1; letter-spacing: 0; }
        #area-impressao .bolsa .cid { flex: none; margin-top: 2mm; font-size: 17pt; font-weight: 700; line-height: 1.1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        #area-impressao .bolsa .cid2 { flex: none; margin-top: 1mm; font-size: 12pt; font-weight: 800; letter-spacing: 0.12em; line-height: 1.1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        #area-impressao .bolsa .rod { margin-top: auto; flex: none; border-top: 0.4mm solid #000; padding-top: 2mm; font-size: 10pt; font-weight: 700; line-height: 1.25; overflow-wrap: anywhere; }
    `;
    return { estilos, etiquetas, corpo: etiquetas.join(''), paginas: n };
}

const erroLocal = (msg) => Object.assign(new Error(msg), { semRetentativa: true });

/** Rasteriza as N bolsas → { bitmaps, sequencia } (cada "i de N" é um bitmap diferente; sequencia = 0..N-1). */
export async function prepararEtiquetasBolsas(dados, total) {
    await carregarFontesFuncionario();
    const montada = montarEtiquetaBolsa(dados, total);
    const R = await import('../../PCP/etiquetaRaster');
    const itens = montada.etiquetas.map((html) => ({ html, estilos: montada.estilos, seletorCelula: '.etq', larguraMm: 100, alturaMm: 120 }));
    const r = await R.rasterizarEtiquetas({ itens });
    if (r.indices.length !== montada.paginas) throw erroLocal('A imagem da etiqueta saiu incompleta.');
    for (const bm of r.bitmaps) {
        if (!bm || bm.larguraDots !== 800 || bm.alturaDots !== 960) throw erroLocal('A imagem da etiqueta saiu com tamanho inesperado.');
    }
    const bitmaps = [];
    for (const bm of r.bitmaps) bitmaps.push(await R.empacotarParaEnvio(bm));
    return { bitmaps, sequencia: [...r.indices] };
}
