import { useState, useEffect, useCallback } from 'react';
import pedidoService from '../services/pedidoService';

/**
 * Histórico do pedido vindo do servidor (GET /api/pedidos/:id/historico).
 *
 * - Falha nunca derruba a tela: devolve `erro` e quem chama mostra "Tentar novamente".
 * - `chave` (opcional): mude o valor para buscar de novo (ex.: depois de cancelar um QR).
 * - Ao recarregar, mantém o que já estava na tela até a resposta nova chegar (sem piscar).
 */
export default function usePedidoHistorico(pedidoId, chave = 0) {
    const [estado, setEstado] = useState({ dados: null, carregando: !!pedidoId, erro: null });
    const [tentativa, setTentativa] = useState(0);

    useEffect(() => {
        if (!pedidoId) {
            setEstado({ dados: null, carregando: false, erro: null });
            return undefined;
        }
        let ativo = true;
        setEstado(e => ({ dados: e.dados && e.pedidoId === pedidoId ? e.dados : null, pedidoId, carregando: true, erro: null }));
        pedidoService.historico(pedidoId)
            .then(dados => {
                if (!ativo) return;
                if (!dados || !Array.isArray(dados.eventos)) {
                    setEstado({ dados: null, pedidoId, carregando: false, erro: 'FORMATO' });
                    return;
                }
                setEstado({ dados, pedidoId, carregando: false, erro: null });
            })
            .catch(err => {
                if (!ativo) return;
                setEstado({ dados: null, pedidoId, carregando: false, erro: err?.response?.status === 403 ? 'SEM_PERMISSAO' : 'REDE' });
            });
        return () => { ativo = false; };
    }, [pedidoId, chave, tentativa]);

    const recarregar = useCallback(() => setTentativa(t => t + 1), []);
    return { dados: estado.dados, carregando: estado.carregando, erro: estado.erro, recarregar };
}
