import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Navigation, AlertTriangle } from 'lucide-react';
import { FaixaOutraLoja } from './SeletorLocalEntrega';
import { abrirLinkExterno } from '../../utils/linkExterno';
import { foraDoCadastro, rotuloDaFaixa, destinoMapaMotorista, textoAvisoMapa } from './lojaUtils';

/**
 * Janela UMA VEZ por toque no botão do mapa, só quando a entrega NÃO vai ao endereço do cadastro (outra loja / outro endereço).
 * Vai em portal (document.body): o cartão do motorista tem `transform`, e `fixed` dentro dele não é relativo à tela.
 * "Abrir mapa" chama abrirLinkExterno no MESMO toque (síncrono — iOS bloqueia depois de qualquer espera).
 */
export function AvisoMapaEntrega({ aberto, localEntrega, cidadeCadastro, onFechar, onAbrir }) {
    useEffect(() => {
        if (!aberto) return undefined;
        const tecla = (e) => { if (e.key === 'Escape') onFechar(); };
        window.addEventListener('keydown', tecla);
        return () => window.removeEventListener('keydown', tecla);
    }, [aberto, onFechar]);

    if (!aberto || !localEntrega) return null;
    const aviso = textoAvisoMapa(localEntrega, cidadeCadastro);
    const destino = destinoMapaMotorista(localEntrega);
    const semCidade = aviso.caso === 'SEM_CIDADE';

    const abrir = () => {
        if (!destino) return;
        abrirLinkExterno(destino.url); // síncrono no toque
        if (onAbrir) onAbrir(destino);
        onFechar();
    };

    return createPortal(
        <div
            className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/50 p-3"
            onClick={onFechar}
            data-testid="aviso-mapa-entrega"
        >
            <div
                role="dialog"
                aria-modal="true"
                aria-label="Aviso do local de entrega"
                className="bg-white rounded-2xl shadow-xl w-full max-w-sm max-h-[85vh] overflow-y-auto overflow-x-hidden p-4"
                onClick={(e) => e.stopPropagation()}
            >
                <FaixaOutraLoja cidade={localEntrega.cidade} rotulo={rotuloDaFaixa(localEntrega)} semCidade={semCidade} />
                <div className="flex items-start gap-2 mt-3">
                    <AlertTriangle className="h-5 w-5 text-orange-600 shrink-0 mt-0.5" />
                    <p className="text-[15px] font-extrabold text-gray-900 leading-snug break-words min-w-0" data-testid="aviso-mapa-titulo">{aviso.titulo}</p>
                </div>
                {aviso.endereco ? (
                    <p className="text-sm font-semibold text-gray-700 leading-snug mt-2 break-words">{aviso.endereco}</p>
                ) : null}
                {!destino && (
                    <p className="text-sm font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-3">
                        Esta entrega ainda não tem localização no mapa. Confirme com o escritório.
                    </p>
                )}
                <div className="flex flex-col-reverse sm:flex-row gap-2 mt-4">
                    <button
                        type="button"
                        onClick={onFechar}
                        className="flex-1 min-h-[44px] px-4 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full text-sm font-semibold"
                    >
                        Voltar
                    </button>
                    <button
                        type="button"
                        onClick={abrir}
                        disabled={!destino}
                        className="flex-1 min-h-[44px] px-4 bg-primary hover:bg-primaryDark text-white rounded-full text-sm font-semibold shadow-sm inline-flex items-center justify-center gap-1.5 disabled:bg-gray-300 disabled:text-gray-600 disabled:shadow-none"
                    >
                        <Navigation className="h-4 w-4 shrink-0" /> Abrir mapa
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
}

/**
 * const { abrirMapaDaEntrega, modalAviso } = useAvisoMapaEntrega();
 * onClick={() => abrirMapaDaEntrega({ localEntrega: p.localEntrega, cidadeCadastro: p.cliente?.End_Cidade, abrirCadastro: () => abrirDoCadastro(p.cliente) })}
 * ... {modalAviso}
 * Fora do cadastro → abre a janela; senão chama `abrirCadastro` (o código de sempre, DOM e comportamento idênticos).
 */
export function useAvisoMapaEntrega() {
    const [alvo, setAlvo] = useState(null);
    const fechar = useCallback(() => setAlvo(null), []);
    const abrirMapaDaEntrega = useCallback(({ localEntrega, cidadeCadastro, abrirCadastro }) => {
        if (foraDoCadastro(localEntrega)) {
            setAlvo({ localEntrega, cidadeCadastro: cidadeCadastro || '' });
            return;
        }
        if (abrirCadastro) abrirCadastro();
    }, []);
    const modalAviso = alvo ? (
        <AvisoMapaEntrega aberto localEntrega={alvo.localEntrega} cidadeCadastro={alvo.cidadeCadastro} onFechar={fechar} />
    ) : null;
    return { abrirMapaDaEntrega, modalAviso };
}

export default AvisoMapaEntrega;
