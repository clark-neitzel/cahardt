// Folha A4 da receita sugerida — vai para a COZINHA: NENHUM preço, R$ ou margem aqui.
// Só monta o texto; quem imprime é `imprimirNaPagina` (ver docs/regras/impressao.md).
import { escaparHtml } from './imprimirNaPagina.js';
import { avisosReceita, fraseCorte, textosDaLinha, textoPecas, textoPeso } from './receitaSugerida.js';

const ESTILOS = `
    @page { size: A4 portrait; margin: 12mm; }
    #area-impressao .folha { font-family: Manrope, -apple-system, Arial, sans-serif; color: #000; font-size: 12px; }
    #area-impressao h1 { font-size: 19px; font-weight: 800; margin: 0 0 6px; }
    #area-impressao .simulacao { border: 2px solid #000; background: #000; color: #fff; font-weight: 800; font-size: 13px; padding: 7px 10px; }
    #area-impressao .frase { font-size: 14px; font-weight: 700; margin: 10px 0 2px; }
    #area-impressao .data { margin: 0 0 4px; }
    #area-impressao h2 { font-size: 13px; font-weight: 800; margin: 14px 0 4px; break-after: avoid; page-break-after: avoid; }
    #area-impressao table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    #area-impressao th, #area-impressao td { border: 1px solid #777; padding: 4px 6px; text-align: right; overflow-wrap: anywhere; }
    #area-impressao th { background: #e6e6e6; font-size: 11px; }
    #area-impressao th:first-child, #area-impressao td:first-child { text-align: left; }
    #area-impressao tr { break-inside: avoid; page-break-inside: avoid; }
    #area-impressao td.novo { font-weight: 800; }
    #area-impressao .peso { margin: 4px 0 0; font-weight: 700; }
    #area-impressao .avisos { margin: 16px 0 0; padding: 8px 10px 8px 26px; border: 1px solid #000; list-style: disc; }
    #area-impressao .avisos li { margin: 2px 0; }
`;

export function montarFolhaReceita({ nome, receita, ficha, data = new Date() }) {
    const e = escaparHtml;
    const blocos = receita.grupos.map((g) => {
        const pecas = textoPecas(g.pecasPorProduto);
        const titulo = g.peca != null
            ? `${g.peca} — quantidades para 1 peça${pecas ? ` (${pecas} no pacote)` : ''}`
            : 'Direto no pacote — quantidades por pacote';
        const linhas = g.linhas.map((l) => {
            const t = textosDaLinha(l);
            return `<tr><td>${e(l.nome)}</td><td>${e(t.hoje)}</td><td class="novo">${e(t.sugerido)}</td><td>${e(t.diferenca || '—')}</td></tr>`;
        }).join('');
        const peso = g.peso ? `<p class="peso">Peso por peça: ${e(textoPeso(g.peso.hoje, g.peso.rotulo))} hoje → ${e(textoPeso(g.peso.sugerido, g.peso.rotulo))} sugerido</p>` : '';
        return `<h2>${e(titulo)}</h2>
            <table>
                <colgroup><col style="width:46%"><col style="width:18%"><col style="width:18%"><col style="width:18%"></colgroup>
                <thead><tr><th>Ingrediente</th><th>Hoje</th><th>Sugerido</th><th>Diferença</th></tr></thead>
                <tbody>${linhas}</tbody>
            </table>${peso}`;
    }).join('');
    const avisos = avisosReceita(receita, ficha).map((a) => `<li>${e(a.texto)}</li>`).join('');
    const corpo = `<div class="folha">
        <h1>Receita sugerida — ${e(nome)}</h1>
        <div class="simulacao">SIMULAÇÃO — não é a ficha oficial. Testar em lote pequeno.</div>
        <p class="frase">${e(fraseCorte(receita))}</p>
        <p class="data">Impresso em ${e(data.toLocaleDateString('pt-BR'))}</p>
        ${blocos}
        ${avisos ? `<ul class="avisos">${avisos}</ul>` : ''}
    </div>`;
    return { estilos: ESTILOS, corpo };
}
