import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

const TONS = {
    amber: 'bg-amber-100 text-amber-600',
    mint: 'bg-mint text-primary',
    red: 'bg-red-100 text-red-600'
};

/**
 * Casca das janelas de entrega × caixa: por cima de tudo (portal, z-[60]), celular sobe de
 * baixo e computador centraliza. Cabeçalho e rodapé fixos — só o miolo rola, então os botões
 * nunca saem da tela nem ficam debaixo de outra coisa.
 *
 * `travada` = enviando ou com outra janela por cima (QR PIX): Esc, fundo e X não fecham.
 * `fora` é renderizado ao lado da janela (fora do fundo clicável) — usado pelo QR PIX.
 */
export default function JanelaCaixa({
    titulo, subtitulo, Icone, tom = 'amber', larga = false, travada = false, onFechar, rodape, fora, children, ...resto
}) {
    const painelRef = useRef(null);
    const abridorRef = useRef(document.activeElement); // quem estava com o cursor antes de abrir

    useEffect(() => {
        const tecla = (e) => {
            // Esc no menu (ou no botão do menu) é do menu: a janela fica, com o que foi digitado
            if (e.key !== 'Escape' || e.defaultPrevented || travada) return;
            if (e.target?.closest?.('[data-menu-select]')) return;
            onFechar();
        };
        document.addEventListener('keydown', tecla);
        return () => document.removeEventListener('keydown', tecla);
    }, [onFechar, travada]);

    // O foco entra na janela ao abrir (sem abrir o teclado do celular) e, ao fechar, volta para
    // quem abriu. Se o botão que abriu não existe mais, quem chamou a janela decide o destino.
    useEffect(() => {
        if (painelRef.current && !painelRef.current.contains(document.activeElement)) painelRef.current.focus();
        const abridor = abridorRef.current;
        return () => {
            requestAnimationFrame(() => {
                const solto = !document.activeElement || document.activeElement === document.body;
                if (solto && abridor && abridor !== document.body && abridor.isConnected && !abridor.disabled
                    && !document.querySelector('[data-janela-caixa]')) {
                    abridor.focus({ preventScroll: true });
                }
            });
        };
    }, []);

    return createPortal(
        <>
            <div
                onClick={() => { if (!travada) onFechar(); }}
                className="fixed inset-0 z-[60] flex items-end md:items-center justify-center bg-black/50 pt-6 md:p-6"
            >
                <div
                    ref={painelRef}
                    tabIndex={-1}
                    role="dialog"
                    aria-modal="true"
                    aria-label={titulo}
                    data-janela-caixa
                    onClick={(e) => e.stopPropagation()}
                    className={`bg-white w-full ${larga ? 'md:max-w-4xl' : 'md:max-w-lg'} max-h-full rounded-t-2xl md:rounded-2xl shadow-xl flex flex-col overflow-hidden focus:outline-none`}
                    {...resto}
                >
                    <div className="shrink-0 flex items-start justify-between gap-2 px-4 md:px-5 py-3 border-b border-gray-200">
                        <div className="flex items-center gap-3 min-w-0">
                            {Icone && (
                                <div className={`p-1.5 rounded-lg shrink-0 ${TONS[tom] || TONS.amber}`}>
                                    <Icone className="h-4 w-4" />
                                </div>
                            )}
                            <div className="min-w-0">
                                <h2 className="text-sm md:text-base font-bold text-gray-900 leading-tight">{titulo}</h2>
                                {subtitulo && <p className="text-xs text-gray-500 break-words">{subtitulo}</p>}
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={onFechar}
                            disabled={travada}
                            aria-label="Fechar"
                            className="h-11 w-11 -m-1.5 rounded-full text-gray-500 hover:bg-gray-100 inline-flex items-center justify-center shrink-0 disabled:opacity-40"
                        >
                            <X className="h-5 w-5" />
                        </button>
                    </div>

                    <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 md:px-5 py-4">{children}</div>

                    {rodape && (
                        <div className="shrink-0 border-t border-gray-200 bg-gray-50 px-4 md:px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex flex-col-reverse md:flex-row md:justify-end md:items-center gap-2">
                            {rodape}
                        </div>
                    )}
                </div>
            </div>
            {fora}
        </>,
        document.body
    );
}

// Botões do rodapé (pílula, 44px) — mesmos pesos em todas as janelas
export const BOTAO_SECUNDARIO = 'shrink-0 md:whitespace-nowrap min-h-[44px] px-5 py-2 rounded-full text-sm font-semibold bg-white border border-gray-300 text-gray-700 hover:bg-gray-100 disabled:opacity-40';
export const BOTAO_PRINCIPAL = 'shrink-0 md:whitespace-nowrap min-h-[44px] px-5 py-2 rounded-full text-sm font-bold inline-flex items-center justify-center gap-2 bg-primary hover:bg-primaryDark text-white shadow-sm disabled:bg-gray-200 disabled:text-gray-500 disabled:shadow-none disabled:cursor-not-allowed';
export const BOTAO_PERIGO = 'shrink-0 md:whitespace-nowrap min-h-[44px] px-5 py-2 rounded-full text-sm font-bold inline-flex items-center justify-center gap-2 bg-red-600 hover:bg-red-700 text-white shadow-sm disabled:bg-gray-200 disabled:text-gray-500 disabled:shadow-none disabled:cursor-not-allowed';
