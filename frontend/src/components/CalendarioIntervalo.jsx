import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

/**
 * CalendarioIntervalo — miolo COMPARTILHADO do calendário de intervalo (estilo Asaas).
 * Usado por FiltroPeriodo (filtros de tela) e SeletorIntervalo (campos de formulário).
 *
 *  - 1º toque = dia inicial, 2º toque = dia final; o intervalo fica pintado.
 *  - 2º toque anterior ao 1º: as pontas são invertidas.
 *  - Datas sempre texto 'YYYY-MM-DD' no fuso local (nunca toISOString).
 *
 * Peças exportadas:
 *  - useCalendarioIntervalo(...)  estado do calendário (mês exibido, 1º clique, hover, faixa pintada)
 *  - CalendarioIntervalo          o desenho (1 ou 2 meses + linha de resumo)
 *  - usePopoverPeriodo(...)       posicionamento do menu em portal (desktop) / painel na base (celular),
 *                                 fechar ao clicar fora, Esc, reposicionar em scroll/resize
 */

export const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
    'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
export const BREAKPOINT_MD = 768;

export const hoje = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
export const ymd = (d) => d.toLocaleDateString('en-CA');
export const parseYMD = (s) => (s ? new Date(`${s}T00:00:00`) : null);
export const dmy = (s) => (s ? s.split('-').reverse().join('/') : '');
// 'YYYY-MM-DD' montado à mão (fuso local) — nunca toISOString(), que vira o dia anterior/seguinte
const pad2 = (n) => String(n).padStart(2, '0');
const fmtDia = (ano, mes0, dia) => `${ano}-${pad2(mes0 + 1)}-${pad2(dia)}`;
const SEMANA = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const somaMes = (m, n) => { const t = m.ano * 12 + m.mes + n; return { ano: Math.floor(t / 12), mes: ((t % 12) + 12) % 12 }; };

const COR_MEIO = '#d4e9e2'; // = token `mint` (faixa do intervalo pintado)

/** Um mês do calendário de intervalo. `faixa` = { ini, fim } em 'YYYY-MM-DD' (ou null). */
const CalendarioMes = ({ ano, mes, faixa, hojeStr, min, max, onDia, onHover, onAnterior, onProximo }) => {
    const primeiroDow = new Date(ano, mes, 1).getDay(); // 0 = domingo
    const total = new Date(ano, mes + 1, 0).getDate();
    const celulas = [];
    for (let i = 0; i < primeiroDow; i++) celulas.push(null);
    for (let d = 1; d <= total; d++) celulas.push(d);

    return (
        <div className="min-w-0">
            <div className="flex items-center justify-between mb-2 h-11 md:h-8">
                {onAnterior ? (
                    <button type="button" onClick={onAnterior} aria-label="Mês anterior" className="w-11 h-11 md:w-8 md:h-8 flex items-center justify-center rounded-full text-primary hover:bg-mint">
                        <ChevronLeft className="h-4 w-4" />
                    </button>
                ) : <span className="w-11 md:w-8" />}
                <span className="text-sm font-bold text-house capitalize">{MESES[mes]} {ano}</span>
                {onProximo ? (
                    <button type="button" onClick={onProximo} aria-label="Próximo mês" className="w-11 h-11 md:w-8 md:h-8 flex items-center justify-center rounded-full text-primary hover:bg-mint">
                        <ChevronRight className="h-4 w-4" />
                    </button>
                ) : <span className="w-11 md:w-8" />}
            </div>
            <div className="grid grid-cols-7 mb-1">
                {SEMANA.map(s => <div key={s} className="text-center text-[11px] font-bold uppercase tracking-wide text-gray-500 py-1">{s}</div>)}
            </div>
            <div className="grid grid-cols-7 gap-y-0.5">
                {celulas.map((d, i) => {
                    if (d == null) return <div key={`v${i}`} className="h-11 md:h-9" />;
                    const s = fmtDia(ano, mes, d);
                    const col = i % 7;
                    const temFaixa = faixa && faixa.ini !== faixa.fim;
                    const isIni = !!faixa && s === faixa.ini;
                    const isFim = !!faixa && s === faixa.fim;
                    const dentro = temFaixa && s > faixa.ini && s < faixa.fim;
                    const ponta = isIni || isFim;
                    const bloqueado = (!!min && s < min) || (!!max && s > max);
                    let estiloBanda;
                    if (temFaixa && isIni) estiloBanda = { background: `linear-gradient(to right, transparent 50%, ${COR_MEIO} 50%)` };
                    else if (temFaixa && isFim) estiloBanda = { background: `linear-gradient(to left, transparent 50%, ${COR_MEIO} 50%)` };
                    const arred = dentro
                        ? `${col === 0 || d === 1 ? 'rounded-l-full' : ''} ${col === 6 || d === total ? 'rounded-r-full' : ''}`
                        : '';
                    return (
                        <div
                            key={s}
                            style={estiloBanda}
                            className={`h-11 md:h-9 flex items-center justify-center ${dentro ? 'bg-mint' : ''} ${arred}`}
                            onMouseEnter={() => { if (!bloqueado) onHover(s); }}
                        >
                            <button
                                type="button"
                                onClick={() => onDia(s)}
                                disabled={bloqueado}
                                aria-label={dmy(s)}
                                aria-pressed={ponta}
                                className={`h-11 w-11 max-w-full md:h-9 md:w-9 rounded-full text-sm flex items-center justify-center ${bloqueado ? 'text-gray-300 cursor-not-allowed' : ponta ? 'bg-primary text-white font-bold' : `text-gray-800 ${dentro ? 'hover:bg-white/70' : 'hover:bg-gray-100'}`} ${s === hojeStr && !ponta && !bloqueado ? 'ring-1 ring-inset ring-primary/50 font-semibold' : ''}`}
                            >
                                {d}
                            </button>
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

/**
 * Estado do calendário de intervalo.
 *   aberto      = menu aberto (ao abrir: mostra o período em uso e zera o 1º clique)
 *   de, ate     = período em uso ('YYYY-MM-DD' ou '')
 *   onEscolher  = chamado no 2º toque com (de, ate) já em ordem; quem chama decide fechar o menu
 */
export function useCalendarioIntervalo({ aberto, de, ate, onEscolher }) {
    const [mesBase, setMesBase] = useState(() => ({ ano: hoje().getFullYear(), mes: hoje().getMonth() }));
    const [inicio, setInicio] = useState(null);          // 1º clique já dado; aguardando o dia final
    const [hover, setHover] = useState(null);

    // Ao abrir: calendário já mostra o período em uso, no mês do início
    useEffect(() => {
        if (!aberto) return;
        setInicio(null);
        setHover(null);
        const base = parseYMD(de) || hoje();
        setMesBase({ ano: base.getFullYear(), mes: base.getMonth() });
    }, [aberto]); // eslint-disable-line react-hooks/exhaustive-deps

    const clicarDia = (s) => {
        if (!inicio) { setInicio(s); setHover(s); return; }
        const [d1, d2] = inicio <= s ? [inicio, s] : [s, inicio]; // 2º clique anterior ao 1º: inverte
        setInicio(null);
        onEscolher(d1, d2);
    };

    // Faixa pintada: pré-visualização enquanto só o início foi escolhido; senão o período em uso
    const faixa = useMemo(() => {
        if (inicio) {
            const outro = hover || inicio;
            return inicio <= outro ? { ini: inicio, fim: outro } : { ini: outro, fim: inicio };
        }
        if (de && ate) return { ini: de, fim: ate };
        return null;
    }, [inicio, hover, de, ate]);

    return { mesBase, setMesBase, inicio, hover, setHover, clicarDia, faixa, de, ate };
}

/**
 * Desenho do calendário. `cal` = retorno de useCalendarioIntervalo; `duplo` = 2 meses (desktop).
 * `min`/`max` ('YYYY-MM-DD', opcionais) desabilitam os dias fora do limite.
 * `vazio` = texto do resumo quando não há período.
 */
export const CalendarioIntervalo = ({ cal, duplo, min, max, vazio = 'Nenhum período escolhido' }) => {
    const { mesBase, setMesBase, inicio, setHover, clicarDia, faixa, de, ate } = cal;
    const hojeStr = ymd(hoje());
    const resumo = inicio
        ? `Início ${dmy(inicio)} — toque no dia final`
        : (de && ate ? `${dmy(de)} → ${dmy(ate)}` : vazio);
    const meses = duplo ? [mesBase, somaMes(mesBase, 1)] : [mesBase];
    return (
        <div>
            <div className={duplo ? 'grid grid-cols-2 gap-6' : ''} onMouseLeave={() => setHover(null)}>
                {meses.map((m, idx) => (
                    <CalendarioMes
                        key={`${m.ano}-${m.mes}`}
                        ano={m.ano} mes={m.mes}
                        faixa={faixa} hojeStr={hojeStr} min={min} max={max}
                        onDia={clicarDia} onHover={(s) => { if (inicio) setHover(s); }}
                        onAnterior={idx === 0 ? () => setMesBase(b => somaMes(b, -1)) : null}
                        onProximo={idx === meses.length - 1 ? () => setMesBase(b => somaMes(b, 1)) : null}
                    />
                ))}
            </div>
            <p className={`mt-3 pt-2 border-t border-gray-100 text-xs text-center ${inicio ? 'text-primaryDark font-bold' : 'text-gray-600'}`}>{resumo}</p>
        </div>
    );
};

/**
 * Posicionamento do menu do período.
 *   raiz / menuRef = refs do controle e do menu (portal)
 *   largura        = largura do menu no desktop (padrão 744 = atalhos + 2 meses)
 * Devolve { coords }: { duplo:false } no celular (painel na base da tela) ou
 * { duplo:true, left, width, top|bottom, abrirCima, maxH } no desktop (fixed, em portal).
 */
export function usePopoverPeriodo({ aberto, setAberto, raiz, menuRef, largura = 744 }) {
    const [coords, setCoords] = useState(null);

    const posicionar = useCallback(() => {
        const el = raiz.current;
        if (!el) return;
        const r = el.getBoundingClientRect();
        const vw = window.innerWidth, vh = window.innerHeight;
        const duplo = vw >= BREAKPOINT_MD;
        if (!duplo) { setCoords(prev => (prev && !prev.duplo ? prev : { duplo: false })); return; } // celular: painel na base da tela
        const width = Math.min(largura, vw - 16); // 2 meses (7×36px cada) + miolo (+ lista de atalhos), sem transbordar
        // alinhado à esquerda do controle; se não couber à direita, encosta na borda da janela
        const left = Math.max(8, Math.min(r.left, vw - 8 - width));
        const ALTURA = 380;
        const espacoAbaixo = vh - r.bottom - 10, espacoAcima = r.top - 10;
        const abrirCima = espacoAbaixo < ALTURA && espacoAcima > espacoAbaixo;
        const disponivel = abrirCima ? espacoAcima : espacoAbaixo;
        if (disponivel < 220) {
            // janela muito baixa: usa a altura toda da janela (com rolagem interna) em vez de passar do rodapé
            setCoords({ duplo: true, left, width, top: 8, bottom: 8, abrirCima: false, maxH: Math.max(120, vh - 16) });
            return;
        }
        setCoords({ duplo: true, left, width, top: r.bottom + 6, bottom: vh - r.top + 6, abrirCima, maxH: disponivel - 6 });
    }, [largura, raiz]);

    useEffect(() => { if (aberto) posicionar(); }, [aberto]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (!aberto) return;
        const fora = (e) => {
            if (window.innerWidth < BREAKPOINT_MD) return; // celular: quem fecha é o fundo escuro (evita "clique fantasma" na tela de trás)
            if (raiz.current && raiz.current.contains(e.target)) return;
            if (menuRef.current && menuRef.current.contains(e.target)) return;
            setAberto(false);
        };
        const reposicionar = (e) => { if (e?.target instanceof Node && menuRef.current?.contains(e.target)) return; posicionar(); };
        // Esc fecha SÓ o menu (a janela de trás não pode fechar junto)
        const esc = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setAberto(false); } };
        document.addEventListener('mousedown', fora);
        document.addEventListener('keydown', esc, true);
        window.addEventListener('scroll', reposicionar, true);
        window.addEventListener('resize', reposicionar);
        return () => {
            document.removeEventListener('mousedown', fora);
            document.removeEventListener('keydown', esc, true);
            window.removeEventListener('scroll', reposicionar, true);
            window.removeEventListener('resize', reposicionar);
        };
    }, [aberto, posicionar]); // eslint-disable-line react-hooks/exhaustive-deps

    return { coords };
}
