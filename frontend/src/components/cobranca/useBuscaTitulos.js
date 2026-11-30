import { useEffect, useRef, useState } from 'react';
import cobrancasRotaService from '../../services/cobrancasRotaService';

const VAZIO = { termo: '', titulos: [], erro: null };

/**
 * Busca de títulos para cobrar, por nome do cliente (a partir de 2 letras).
 * @param {string} q - texto digitado
 * @param {'carga'|'cobrar'} para - contexto: o servidor trava notas diferentes em cada um
 */
export default function useBuscaTitulos(q, para) {
    const termo = q.trim();
    const valido = termo.length >= 2;
    const [estado, setEstado] = useState(VAZIO);
    const [buscando, setBuscando] = useState(false);
    const [versao, setVersao] = useState(0);
    // Resposta atrasada de um termo antigo não pode sobrescrever a do termo atual
    const pedidoRef = useRef(0);

    useEffect(() => {
        const pedido = ++pedidoRef.current;
        if (!valido) {
            setEstado(VAZIO);
            setBuscando(false);
            return undefined;
        }
        const timer = setTimeout(async () => {
            setBuscando(true);
            try {
                const data = await cobrancasRotaService.buscarParcelasAbertas(termo, { para });
                if (pedido !== pedidoRef.current) return;
                setEstado({ termo, titulos: Array.isArray(data) ? data : [], erro: null });
            } catch (error) {
                if (pedido !== pedidoRef.current) return;
                setEstado({ termo, titulos: [], erro: error.response?.data?.error || 'Não foi possível buscar. Confira a internet.' });
            } finally {
                if (pedido === pedidoRef.current) setBuscando(false);
            }
        }, 350);
        return () => clearTimeout(timer);
    }, [termo, valido, para, versao]);

    const atual = valido && estado.termo === termo; // o que está na tela é deste termo?

    return {
        titulos: atual ? estado.titulos : [],
        erro: atual ? estado.erro : null,
        carregando: valido && (!atual || (buscando && estado.titulos.length === 0)),
        semResultado: atual && !buscando && !estado.erro && estado.titulos.length === 0,
        recarregar: () => setVersao(v => v + 1)
    };
}
