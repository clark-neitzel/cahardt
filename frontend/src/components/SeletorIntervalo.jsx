import React, { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarRange, ChevronDown, X } from 'lucide-react';
import { CalendarioIntervalo, useCalendarioIntervalo, usePopoverPeriodo, dmy } from './CalendarioIntervalo';

/**
 * SeletorIntervalo — escolhe um INTERVALO de datas no calendário (clica no dia inicial,
 * clica no dia final) dentro de um FORMULÁRIO. Mesmo calendário do FiltroPeriodo, mas
 * sem presets, sem setas, sem persistência: é um campo, não um filtro de listagem.
 *
 *   <SeletorIntervalo value={{ de, ate }} onChange={({ de, ate }) => ...} rotulo="Período" />
 *
 *  - value/onChange: datas texto 'YYYY-MM-DD' (fuso local); '' = não escolhido.
 *  - min / max (opcionais, 'YYYY-MM-DD'): dias fora do limite ficam desabilitados.
 *  - placeholder: texto do campo quando ainda não há período.
 *  - rotulo: título do painel no celular e do aria-label.
 *  - className: só largura/margem (o campo já vem no padrão dos inputs do formulário).
 * Desktop: menu em portal com 2 meses. Celular: painel na base da tela com 1 mês.
 */

const dmCurto = (s) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(2, 4)}`;

const SeletorIntervalo = ({ value, onChange, min, max, placeholder = 'Escolha o período', rotulo = 'Período', className = '', disabled = false }) => {
    const de = value?.de || '';
    const ate = value?.ate || '';
    const [aberto, setAberto] = useState(false);
    const raiz = useRef(null);
    const menuRef = useRef(null);
    const { coords } = usePopoverPeriodo({ aberto, setAberto, raiz, menuRef, largura: 600 });
    const cal = useCalendarioIntervalo({
        aberto, de, ate,
        onEscolher: (d1, d2) => { onChange?.({ de: d1, ate: d2 }); setAberto(false); },
    });

    const duplo = !!coords?.duplo;
    const temPeriodo = !!de && !!ate;
    const completo = temPeriodo ? (de === ate ? dmy(de) : `${dmy(de)} até ${dmy(ate)}`) : placeholder;
    const calendario = <CalendarioIntervalo cal={cal} duplo={duplo} min={min} max={max} vazio="Toque no dia inicial e depois no dia final" />;

    const menu = aberto && coords ? createPortal(
        duplo ? (
            <div
                ref={menuRef}
                style={{ position: 'fixed', left: coords.left, width: coords.width, maxHeight: coords.maxH, ...(coords.abrirCima ? { bottom: coords.bottom } : { top: coords.top }) }}
                className="z-[9999] bg-white border border-gray-200 rounded-xl shadow-xl overflow-y-auto p-3"
            >
                {calendario}
            </div>
        ) : (
            <>
                <div className="fixed inset-0 z-[9998] bg-black/40" onClick={() => setAberto(false)} />
                <div
                    ref={menuRef}
                    className="painel-periodo-mobile fixed bottom-0 left-0 right-0 z-[9999] bg-white rounded-t-2xl shadow-xl overflow-y-auto overflow-x-hidden pb-[env(safe-area-inset-bottom)]"
                >
                    <div className="sticky top-0 z-10 bg-white rounded-t-2xl flex items-center justify-between pl-4 pr-1 h-12 border-b border-gray-100">
                        <span className="text-xs font-bold uppercase tracking-widest text-gray-600">{rotulo}</span>
                        <button type="button" onClick={() => setAberto(false)} aria-label="Fechar" className="w-11 h-11 flex items-center justify-center rounded-full text-gray-500 hover:bg-gray-100">
                            <X className="h-5 w-5" />
                        </button>
                    </div>
                    <div className="px-3 pb-4 pt-1">{calendario}</div>
                </div>
            </>
        ),
        document.body
    ) : null;

    return (
        <div ref={raiz} className={`relative ${className}`}>
            <button
                type="button"
                disabled={disabled}
                onClick={() => setAberto(a => !a)}
                aria-expanded={aberto}
                aria-label={`${rotulo}: ${completo}`}
                title={`${rotulo}: ${completo}`}
                className={`w-full min-h-[44px] md:min-h-[38px] flex items-center gap-2 border rounded-lg px-3 py-2 text-sm bg-white text-left focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none disabled:opacity-50 ${aberto ? 'border-primary ring-1 ring-primary' : 'border-gray-300'}`}
            >
                <CalendarRange className="h-4 w-4 text-primary shrink-0" />
                {temPeriodo ? (
                    <span className="flex-1 min-w-0 whitespace-nowrap text-gray-900 font-medium">
                        <span className="md:hidden">{dmCurto(de)} → {dmCurto(ate)}</span>
                        <span className="hidden md:inline">{dmy(de)} → {dmy(ate)}</span>
                    </span>
                ) : (
                    <span className="flex-1 min-w-0 truncate text-gray-500">{placeholder}</span>
                )}
                <ChevronDown className="h-3.5 w-3.5 text-gray-400 shrink-0" />
            </button>
            {menu}
        </div>
    );
};

export default SeletorIntervalo;
