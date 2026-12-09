import React from 'react';
import { AlertTriangle, MapPin } from 'lucide-react';

// ─────────────────────────────────────────────────────────────────────────────
// Peças do "Local de entrega" usadas nas telas do escritório (Pedidos, Delivery, Carga).
//
//  - FaixaFaltaEscolher: caixa vermelha para pedido de cliente com outra loja que chegou SEM escolha.
//    Esse pedido não entra na carga nem sai da etapa "Pedido" do Delivery até alguém escolher.
//  (O hook que abre a janela "Escolher local" / "Alterar local" fica em useModalLocalEntrega.jsx.)
// ─────────────────────────────────────────────────────────────────────────────

/** Caixa vermelha "Falta escolher o local" + botão "Escolher local" (alvo de toque de 44px). */
export function FaixaFaltaEscolher({ onEscolher = null, compacto = false, className = '', texto = 'Não entra na carga até escolher.' }) {
    return (
        <div className={`border-2 border-red-600 bg-red-50 rounded-xl text-red-800 ${compacto ? 'px-2.5 py-2' : 'px-3 py-2.5'} ${className}`} role="alert" data-testid="faixa-falta-escolher">
            <div className="flex items-center gap-1.5 text-[13px] font-black">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span className="min-w-0 break-words">Falta escolher o local</span>
            </div>
            {texto && <p className="text-xs mt-0.5 leading-snug">{texto}</p>}
            {onEscolher && (
                <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onEscolher(); }}
                    className="mt-2 w-full md:w-auto min-h-[44px] md:min-h-[36px] px-4 md:px-5 rounded-full bg-primary hover:bg-primaryDark text-white text-sm font-semibold shadow-sm inline-flex items-center justify-center gap-1.5"
                    data-testid="botao-escolher-local"
                >
                    <MapPin className="h-4 w-4" /> Escolher local
                </button>
            )}
        </div>
    );
}
