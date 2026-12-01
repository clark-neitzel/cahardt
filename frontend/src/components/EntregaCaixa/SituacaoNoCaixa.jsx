import React from 'react';
import { diaMes, diaMesHora } from '../../utils/entregaCaixa';

/**
 * Onde a entrega sem carga está em relação ao caixa — campo `entrega` do cartão do Delivery
 * e `entregaCaixa` do detalhe do pedido (mesmo formato). Não desenha nada nos demais casos.
 */
export default function SituacaoNoCaixa({ entrega, className = 'text-[11px]' }) {
    const registro = entrega?.entregaDireta;
    if (registro) {
        return (
            <div className={`rounded-lg bg-mint/60 px-2 py-1.5 text-primaryDark break-words ${className}`} data-situacao-caixa="no-caixa">
                No caixa de <b>{registro.usuarioNome || 'quem marcou'}</b>
                {registro.marcadaEm ? ` · ${diaMesHora(registro.marcadaEm)}` : ''}
                {registro.origem === 'ACERTO' && registro.lancadoPorNome ? (
                    <span className="block">
                        Lançado depois por {registro.lancadoPorNome}{registro.entregueEm ? ` · entregue em ${diaMes(registro.entregueEm)}` : ''}
                    </span>
                ) : null}
            </div>
        );
    }
    if (entrega?.foraDoCaixa) {
        return (
            <div className={`rounded-lg bg-amber-50 border border-amber-300 px-2 py-1.5 text-amber-900 font-semibold break-words ${className}`} data-situacao-caixa="fora">
                Entregue no quadro, mas fora do caixa
            </div>
        );
    }
    return null;
}
