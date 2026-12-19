import React from 'react';
import { Sparkles, RotateCcw, UserPlus } from 'lucide-react';

/**
 * AVISO INTERNO DE HÁBITO DE COMPRA — "esse produto é novo para o cliente? ele tinha parado de comprar?"
 *
 * Motivo: a Ana (bot do WhatsApp) às vezes lança produto errado. Quem aprova o pedido
 * precisa bater o olho e perceber na hora.
 *
 * SÓ INTERNO (igual ao aviso de preço): aparece na fila do Site e na tela de Pedidos.
 * Nunca entra em impressão, recibo, NF, WhatsApp nem no site público — por isso tudo aqui
 * leva `print:hidden` e nenhum texto daqui é gravado em campo algum.
 *
 *  - <TarjaAvisoCompra aviso={pedido.avisoCompra} />            → faixa do pedido (completa)
 *  - <TarjaAvisoCompra aviso={pedido.avisoCompra} compacto />   → uma linha de chips (cards de lista)
 *  - <SeloCompraItem aviso={item.avisoCompra} />                → chip por item
 *
 * Contrato do backend (sempre defensivo — qualquer campo pode vir null/undefined):
 *  item.avisoCompra   = null | { situacao: 'NOVO'|'VOLTOU', ultimaCompraEm: 'YYYY-MM-DD'|null, pedidosSemComprar: number|null }
 *  pedido.avisoCompra = null | { primeiroPedido: boolean, qtdNovo: number, qtdVoltou: number, janelaPedidos: number }
 *
 * Cores (distintas dos avisos de preço: âmbar=acima, vermelho=abaixo, roxo=promoção):
 *  NOVO = azul-céu (sky) · VOLTOU = teal · 1º pedido = cinza.
 */

const itensTxt = (q) => `${q} ${q === 1 ? 'item' : 'itens'}`;
const num = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : 0);

// 'YYYY-MM-DD' → 'DD/MM/YYYY' partindo a string (sem new Date, que muda o dia pelo fuso).
export function formatarDataISO(s) {
    if (typeof s !== 'string') return '';
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

const ESTILO = {
    NOVO: { Icone: Sparkles, caixa: 'bg-sky-50 border-sky-200 text-sky-800', chip: 'bg-sky-100 text-sky-800' },
    VOLTOU: { Icone: RotateCcw, caixa: 'bg-teal-50 border-teal-200 text-teal-800', chip: 'bg-teal-100 text-teal-800' },
    PRIMEIRO: { Icone: UserPlus, caixa: 'bg-gray-50 border-gray-300 text-gray-700', chip: 'bg-gray-200 text-gray-700' },
};

// Monta a lista de avisos do pedido (só o que tem a avisar).
function avisosDoPedido(aviso) {
    if (!aviso) return [];
    const lista = [];
    const qN = num(aviso.qtdNovo);
    const qV = num(aviso.qtdVoltou);
    if (aviso.primeiroPedido === true) {
        lista.push({
            tipo: 'PRIMEIRO', qtd: 0, ...ESTILO.PRIMEIRO,
            texto: 'Primeiro pedido deste cliente', curto: '1º pedido',
        });
    }
    if (qN > 0) {
        lista.push({
            tipo: 'NOVO', qtd: qN, ...ESTILO.NOVO,
            texto: 'Produto NOVO para este cliente',
            curto: qN === 1 ? 'item novo' : 'itens novos',
        });
    }
    if (qV > 0) {
        lista.push({
            tipo: 'VOLTOU', qtd: qV, ...ESTILO.VOLTOU,
            texto: 'Produto que o cliente tinha parado de comprar',
            curto: qV === 1 ? 'item voltou' : 'itens voltaram',
        });
    }
    return lista;
}

/** true se há algo a avisar (aviso != null mas tudo zerado = nada a mostrar). */
export const temAvisoCompra = (aviso) => avisosDoPedido(aviso).length > 0;

export function TarjaAvisoCompra({ aviso, compacto = false, className = '' }) {
    const lista = avisosDoPedido(aviso);
    if (lista.length === 0) return null;
    const janela = num(aviso?.janelaPedidos) > 0 ? num(aviso.janelaPedidos) : 3;

    if (compacto) {
        return (
            <div data-aviso-compra="compacto" className={`flex flex-wrap items-center gap-1 print:hidden ${className}`}
                title="Aviso interno de hábito de compra do cliente">
                {lista.map(a => (
                    <span key={a.tipo}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 text-[10px] leading-tight font-semibold rounded-full ${a.chip}`}>
                        <a.Icone className="h-3 w-3 flex-none" />
                        {a.tipo === 'PRIMEIRO' ? a.curto : `${a.qtd} ${a.curto}`}
                    </span>
                ))}
            </div>
        );
    }

    return (
        <div data-aviso-compra="completo" className={`space-y-1.5 print:hidden ${className}`}>
            {lista.map(a => (
                <div key={a.tipo} className={`rounded-lg border px-3 py-2 flex items-start gap-2 text-sm font-semibold ${a.caixa}`}>
                    <a.Icone className="h-4 w-4 flex-none mt-0.5" />
                    <span className="min-w-0 break-words">
                        {a.texto}{a.qtd > 0 ? ` (${itensTxt(a.qtd)})` : ''}
                    </span>
                </div>
            ))}
            <p className="text-[11px] text-gray-500 px-1">
                {lista.some(a => a.tipo !== 'PRIMEIRO') ? `Considera os últimos ${janela} pedidos do cliente. ` : ''}Aviso interno: o cliente não vê.
            </p>
        </div>
    );
}

/** Chip por item: "Produto novo" ou "Voltou a comprar" (+ última vez / pedidos sem comprar quando houver dado). */
export function SeloCompraItem({ aviso, className = '' }) {
    if (!aviso) return null;
    const sit = aviso.situacao;
    if (sit !== 'NOVO' && sit !== 'VOLTOU') return null;
    const est = ESTILO[sit];
    const base = 'inline-flex items-center gap-1 px-2 py-0.5 text-[11px] leading-tight font-semibold rounded-full max-w-full';

    let texto = 'Produto novo';
    let dica = 'O cliente nunca comprou este produto';
    if (sit === 'VOLTOU') {
        const data = formatarDataISO(aviso.ultimaCompraEm);
        const sem = num(aviso.pedidosSemComprar);
        texto = 'Voltou a comprar';
        if (data) texto += ` · última vez ${data}`;
        dica = sem > 0
            ? `O cliente comprava e ficou ${sem} ${sem === 1 ? 'pedido' : 'pedidos'} sem pedir`
            : 'O cliente comprava e tinha parado de pedir';
    }

    return (
        <span data-selo-compra={sit} className={`inline-flex flex-wrap items-center gap-1 print:hidden ${className}`}>
            <span className={`${base} ${est.chip}`} title={dica}>
                <est.Icone className="h-3 w-3 flex-none" />
                <span className="min-w-0 break-words">{texto}</span>
            </span>
        </span>
    );
}

export default TarjaAvisoCompra;
