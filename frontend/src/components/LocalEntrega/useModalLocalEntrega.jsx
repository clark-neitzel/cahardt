import React, { useCallback, useState } from 'react';
import ModalLocalEntrega from './ModalLocalEntrega';
import { pedidoParaModalLocal } from './lojaUtils';

// Abre a janela "Local de entrega" ("Escolher local" / "Alterar local") de um pedido.
// Quem pode mexer é decidido pelo servidor (a janela vira só leitura sem permissão, em carga ou já entregue).
/**
 * Janela "Local de entrega" de um pedido.
 *   const { abrir, modal } = useModalLocalEntrega((pedidoId, resposta) => recarregar());
 *   <button onClick={() => abrir(pedido)}>…</button>   …   {modal}
 * `pedido` = qualquer objeto de pedido/card com `id`, `numero` e `cliente` (e `clienteId` ou `cliente.UUID`).
 */
export function useModalLocalEntrega(aoSalvar = null) {
    const [alvo, setAlvo] = useState(null);
    const abrir = useCallback((pedido) => {
        const a = pedidoParaModalLocal(pedido);
        if (a.pedidoId) setAlvo(a);
    }, []);
    const modal = alvo ? (
        <ModalLocalEntrega
            aberto
            onFechar={() => setAlvo(null)}
            pedidoId={alvo.pedidoId}
            clienteId={alvo.clienteId}
            cliente={alvo.cliente}
            subtitulo={alvo.subtitulo}
            onSalvo={(resp) => { if (aoSalvar) aoSalvar(alvo.pedidoId, resp); }}
        />
    ) : null;
    return { abrir, modal };
}
