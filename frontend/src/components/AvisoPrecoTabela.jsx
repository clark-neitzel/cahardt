import React from 'react';
import { ArrowUp, ArrowDown, Tag } from 'lucide-react';

/**
 * AVISO INTERNO DE PREÇO — "o preço do pedido está acima/abaixo da tabela do cliente?"
 *
 * SÓ INTERNO: aparece para quem aprova/consulta o pedido (fila do Site e tela de Pedidos).
 * Nunca entra em impressão, recibo, NF, WhatsApp nem no site público — por isso tudo aqui
 * leva `print:hidden` e nenhum texto daqui é gravado em campo algum.
 *
 *  - <TarjaAvisoPreco aviso={pedido.avisoPreco} />            → faixa do pedido (completa)
 *  - <TarjaAvisoPreco aviso={pedido.avisoPreco} compacto />   → uma linha de chips (cards de lista)
 *  - <SeloPrecoItem aviso={item.avisoPreco} />                → chip por item
 *
 * `aviso` null/undefined (sem como comparar) → não renderiza nada.
 */

const moeda = (n) => {
    const v = Number(n);
    if (!Number.isFinite(v)) return '';
    return 'R$ ' + v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
const pct = (n) => Math.abs(Number(n) || 0).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
const itensTxt = (q) => `${q} ${q === 1 ? 'item' : 'itens'}`;

// Monta a lista de avisos do pedido (só o que tem a avisar).
function avisosDoPedido(aviso) {
    if (!aviso) return [];
    const lista = [];
    const qA = Number(aviso.qtdAcima) || 0;
    const qB = Number(aviso.qtdAbaixo) || 0;
    const qP = Number(aviso.qtdPromocao) || 0;
    if (aviso.temAcima || qA > 0) {
        lista.push({
            tipo: 'ACIMA', qtd: qA, Icone: ArrowUp,
            texto: 'Preço ACIMA da tabela do cliente', curto: 'acima da tabela',
            caixa: 'bg-amber-50 border-amber-200 text-amber-800', chip: 'bg-amber-100 text-amber-800',
        });
    }
    if (aviso.temAbaixo || qB > 0) {
        lista.push({
            tipo: 'ABAIXO', qtd: qB, Icone: ArrowDown,
            texto: 'Preço ABAIXO da tabela do cliente', curto: 'abaixo da tabela',
            caixa: 'bg-red-50 border-red-200 text-red-700', chip: 'bg-red-100 text-red-700',
        });
    }
    if (aviso.temPromocao || qP > 0) {
        lista.push({
            tipo: 'PROMOCAO', qtd: qP, Icone: Tag,
            texto: 'Item em promoção', curto: 'em promoção',
            caixa: 'bg-purple-50 border-purple-200 text-purple-700', chip: 'bg-purple-100 text-purple-700',
        });
    }
    return lista;
}

/** true se há algo a avisar (aviso != null mas tudo zerado = nada a mostrar). */
export const temAvisoPreco = (aviso) => avisosDoPedido(aviso).length > 0;

const textoTolerancia = (aviso) => (
    aviso?.toleranciaPct != null && Number.isFinite(Number(aviso.toleranciaPct))
        ? `Tolerância de ${pct(aviso.toleranciaPct)}%`
        : ''
);

export function TarjaAvisoPreco({ aviso, compacto = false, className = '' }) {
    const lista = avisosDoPedido(aviso);
    if (lista.length === 0) return null;
    const tol = textoTolerancia(aviso);

    if (compacto) {
        return (
            <div data-aviso-preco="compacto" className={`flex flex-wrap items-center gap-1 print:hidden ${className}`}
                title={`Aviso interno de preço${tol ? ` · ${tol.toLowerCase()}` : ''}`}>
                {lista.map(a => (
                    <span key={a.tipo}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 text-[10px] leading-tight font-semibold rounded-full ${a.chip}`}>
                        <a.Icone className="h-3 w-3 flex-none" />
                        {`${a.qtd > 0 ? `${itensTxt(a.qtd)} ` : ''}${a.curto}`}
                    </span>
                ))}
            </div>
        );
    }

    return (
        <div data-aviso-preco="completo" className={`space-y-1.5 print:hidden ${className}`}>
            {lista.map(a => (
                <div key={a.tipo} className={`rounded-lg border px-3 py-2 flex items-start gap-2 text-sm font-semibold ${a.caixa}`}>
                    <a.Icone className="h-4 w-4 flex-none mt-0.5" />
                    <span className="min-w-0 break-words">
                        {a.texto}{a.qtd > 0 ? ` (${itensTxt(a.qtd)})` : ''}
                    </span>
                </div>
            ))}
            {tol && (
                <p className="text-[11px] text-gray-500 px-1">
                    {tol} — só avisa quando a diferença passa disso. Aviso interno: o cliente não vê.
                </p>
            )}
        </div>
    );
}

/**
 * Chip por item. `ocultarPromocao`: a tela já mostra o próprio chip de promoção do item
 * (ex.: fila do Site) — então o selo não repete "Promoção", só a diferença de preço.
 */
export function SeloPrecoItem({ aviso, ocultarPromocao = false, className = '' }) {
    if (!aviso) return null;
    const promo = aviso.emPromocao === true;
    const sit = aviso.situacao;
    const temDif = sit === 'ACIMA' || sit === 'ABAIXO';
    if (!temDif && !(promo && !ocultarPromocao)) return null;

    const seta = sit === 'ACIMA' ? '▲' : '▼';
    const difNum = Number(aviso.diferenca);
    const difReais = aviso.diferenca != null && Number.isFinite(difNum)
        ? ` (${sit === 'ACIMA' ? '+' : '−'}${moeda(Math.abs(difNum))})`
        : '';
    const dif = temDif
        ? `${seta} ${pct(aviso.diferencaPct)}%${difReais} ${sit === 'ACIMA' ? 'acima' : 'abaixo'}${aviso.precoTabela != null ? ` · tabela ${moeda(aviso.precoTabela)}` : ''}`
        : '';
    const nomePromo = aviso.nomePromocao ? String(aviso.nomePromocao).trim() : '';
    const base = 'inline-flex items-center gap-1 px-2 py-0.5 text-[11px] leading-tight font-semibold rounded-full max-w-full';

    return (
        <span data-selo-preco className={`inline-flex flex-wrap items-center gap-1 print:hidden ${className}`}>
            {promo && !ocultarPromocao && (
                <span className={`${base} bg-purple-100 text-purple-700`} title={nomePromo ? `Promoção: ${nomePromo}` : 'Item em promoção'}>
                    <Tag className="h-3 w-3 flex-none" />
                    <span className="min-w-0 break-words">Promoção{nomePromo ? `: ${nomePromo}` : ''}{dif ? ` · ${dif}` : ''}</span>
                </span>
            )}
            {temDif && !(promo && !ocultarPromocao) && (
                <span className={`${base} ${promo ? 'bg-purple-100 text-purple-700' : sit === 'ACIMA' ? 'bg-amber-100 text-amber-800' : 'bg-red-100 text-red-700'}`}
                    title={promo ? 'Item em promoção — diferença esperada' : 'Preço diferente da tabela do cliente'}>
                    <span className="min-w-0 break-words">{dif}</span>
                </span>
            )}
        </span>
    );
}

export default TarjaAvisoPreco;
