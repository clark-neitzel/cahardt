import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, ChevronDown, Check, X } from 'lucide-react';
import { useFiltrosSalvos } from '../hooks/useFiltrosSalvos';
import {
    CalendarioIntervalo, useCalendarioIntervalo, usePopoverPeriodo,
    MESES, hoje, ymd, parseYMD, dmy,
} from './CalendarioIntervalo';

/**
 * FiltroPeriodo — PADRÃO DO SISTEMA para todo filtro de data (estilo Conta Azul).
 *
 * Um controle só, em pílula: [‹] [ Este mês · 01/07 – 31/07 ▾ ] [›]
 *  - Presets: Hoje · Últimos 7 dias · Últimos 30 dias · Este mês · Este ano ·
 *    Todo o período — e, no mesmo menu, um CALENDÁRIO DE INTERVALO (estilo Asaas):
 *    1º toque = dia inicial, 2º toque = dia final; o intervalo fica pintado e o
 *    período personalizado é aplicado na hora (sem campos De/Até, sem botão Aplicar).
 *    Desktop: dois meses lado a lado; celular: painel na base da tela com um mês.
 *  - As setas pulam o período inteiro (dia, 7d, 30d, mês, ano, ou o tamanho do
 *    intervalo personalizado). Em "Todo o período" ficam desligadas.
 *  - Persistência POR USUÁRIO (via useFiltrosSalvos): o que fica salvo é o
 *    PRESET — recalculado a cada abertura, ninguém fica preso numa data velha.
 *    Só o personalizado salva as datas exatas. A navegação com as setas (off)
 *    NÃO é salva: ao reabrir, volta ao preset.
 *
 * Uso (a página não precisa saber de nada além das datas resolvidas):
 *   const [periodo, periodoCtl] = usePeriodoSalvo('contas-pagar');   // preset padrão: 'mes'
 *   ... params.de = periodo.de; params.ate = periodo.ate;            // 'YYYY-MM-DD' ('' = sem limite)
 *   <FiltroPeriodo periodo={periodo} controle={periodoCtl} rotulo="Vencimento" />
 */

const addDias = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const dm = (s) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}` : '');

export const PRESETS_PERIODO = [
    { id: 'hoje', rotulo: 'Hoje' },
    { id: '7d', rotulo: 'Últimos 7 dias' },
    { id: '30d', rotulo: 'Últimos 30 dias' },
    { id: 'mes', rotulo: 'Este mês' },
    { id: 'ano', rotulo: 'Este ano' },
    { id: 'todo', rotulo: 'Todo o período' },
    { id: 'perso', rotulo: 'Período personalizado' },
];

// Presets "para frente" (opt-in via prop `presets`; ex.: Delivery). NÃO entram no menu padrão.
export const PRESETS_FUTURO = [
    { id: 'amanha', rotulo: 'Amanhã' },
    { id: 'prox7', rotulo: 'Próximos 7 dias' },
    { id: 'prox30', rotulo: 'Próximos 30 dias' },
];
const TODOS_PRESETS = [...PRESETS_PERIODO, ...PRESETS_FUTURO];

/** Resolve o preset (+ navegação das setas) em datas concretas 'YYYY-MM-DD'. */
export function resolverPeriodo(preset, off = 0, deBase = '', ateBase = '') {
    const h = hoje();
    switch (preset) {
        case 'hoje': { const d = addDias(h, off); return { de: ymd(d), ate: ymd(d) }; }
        case '7d': { const fim = addDias(h, off * 7); return { de: ymd(addDias(fim, -6)), ate: ymd(fim) }; }
        case '30d': { const fim = addDias(h, off * 30); return { de: ymd(addDias(fim, -29)), ate: ymd(fim) }; }
        case 'amanha': { const d = addDias(h, 1 + off); return { de: ymd(d), ate: ymd(d) }; }
        case 'prox7': { const ini = addDias(h, off * 7); return { de: ymd(ini), ate: ymd(addDias(ini, 6)) }; }
        case 'prox30': { const ini = addDias(h, off * 30); return { de: ymd(ini), ate: ymd(addDias(ini, 29)) }; }
        case 'ano': { const a = h.getFullYear() + off; return { de: `${a}-01-01`, ate: `${a}-12-31` }; }
        case 'todo': return { de: '', ate: '' };
        case 'perso': {
            const de = parseYMD(deBase), ate = parseYMD(ateBase);
            if (!de || !ate) return { de: '', ate: '' };
            const len = Math.round((ate - de) / 86400000) + 1;
            return { de: ymd(addDias(de, off * len)), ate: ymd(addDias(ate, off * len)) };
        }
        case 'mes':
        default: {
            const d = new Date(h.getFullYear(), h.getMonth() + off, 1);
            return { de: ymd(d), ate: ymd(new Date(d.getFullYear(), d.getMonth() + 1, 0)) };
        }
    }
}

// Intervalo curto para o celular: mesmo ano → "18/12 – 28/12/26"; anos diferentes → "18/12/26 – 05/01/27".
// Devolve as DUAS pontas separadas (cada uma é um bloco que não quebra): quando a pílula for estreita
// o texto desce para a 2ª linha entre elas, nunca corta a data final.
const aa = (s) => s.slice(2, 4);
function intervaloCurto(de, ate) {
    if (!de || !ate) return null;
    if (de === ate) return [dmy(de)];
    if (de.slice(0, 4) === ate.slice(0, 4)) return [`${dm(de)} –`, `${dm(ate)}/${aa(ate)}`];
    return [`${dm(de)}/${aa(de)} –`, `${dm(ate)}/${aa(ate)}`];
}

/**
 * Rótulo humano do período atual.
 *  nome   = texto completo (desktop)
 *  curto  = pontas do intervalo para o celular (null quando o nome já é curto: "Este mês", "Hoje"...)
 *  datas  = complemento só do desktop ("01/12 – 31/12")
 *  completo = frase com o período inteiro, para title/aria-label (sempre sem cortes)
 */
function rotuloPeriodo(preset, off, de, ate) {
    const intervaloLongo = de ? (de === ate ? dmy(de) : `${dmy(de)} até ${dmy(ate)}`) : '';
    const comDatas = (nome, datas, curto = null) => ({ nome, datas, curto, completo: intervaloLongo && nome !== intervaloLongo ? `${nome} (${intervaloLongo})` : (nome || intervaloLongo) });
    if (preset === 'todo') return comDatas('Todo o período', '');
    if (preset === 'hoje') return off === 0 ? comDatas('Hoje', dmy(de)) : comDatas(dmy(de), '');
    if (preset === 'amanha') return off === 0 ? comDatas('Amanhã', dmy(de)) : comDatas(dmy(de), '');
    if (preset === 'prox7' || preset === 'prox30') {
        const nome = off === 0 ? `Próximos ${preset === 'prox7' ? 7 : 30} dias` : intervaloLongo;
        return comDatas(nome, off === 0 ? `${dm(de)} – ${dm(ate)}` : '', off === 0 ? null : intervaloCurto(de, ate));
    }
    if (preset === 'mes') {
        const d = parseYMD(de);
        const nome = off === 0 ? 'Este mês' : `${MESES[d.getMonth()]}/${d.getFullYear()}`;
        return comDatas(nome, `${dm(de)} – ${dm(ate)}`);
    }
    if (preset === 'ano') return comDatas(off === 0 ? 'Este ano' : de.slice(0, 4), `${dm(de)} – ${dm(ate)}`);
    if (preset === '7d' || preset === '30d') {
        const nome = off === 0 ? `Últimos ${preset === '7d' ? 7 : 30} dias` : intervaloLongo;
        return comDatas(nome, off === 0 ? `${dm(de)} – ${dm(ate)}` : '', off === 0 ? null : intervaloCurto(de, ate));
    }
    return comDatas(de ? intervaloLongo : 'Período personalizado', '', de ? intervaloCurto(de, ate) : null);
}

/**
 * Estado do período com persistência por usuário/tela.
 * Devolve [periodo, controle]:
 *   periodo  = { preset, off, de, ate, padrao: bool }  (de/ate já resolvidos)
 *   controle = { escolher(preset, de?, ate?), navegar(delta), limpar() }
 */
export function usePeriodoSalvo(chave, presetPadrao = 'mes', opcoes = {}) {
    // opcoes.virarDia (opt-in): para telas que ficam abertas de um dia para o outro —
    // recalcula "hoje" na virada do dia. Sem a opção, nada muda.
    const virarDia = !!opcoes?.virarDia;
    const [diaRef, setDiaRef] = useState(() => ymd(hoje()));
    useEffect(() => {
        if (!virarDia) return undefined;
        const checar = () => setDiaRef((atual) => { const n = ymd(hoje()); return n === atual ? atual : n; });
        const id = setInterval(checar, 60000);
        document.addEventListener('visibilitychange', checar);
        return () => { clearInterval(id); document.removeEventListener('visibilitychange', checar); };
    }, [virarDia]);
    const [salvo, setSalvo] = useFiltrosSalvos(`${chave}:periodo`, { preset: presetPadrao, de: '', ate: '' });
    // Preset salvo que não existe (tela antiga / chave digitada errada no código) volta
    // ao padrão — senão resolveria como "mes" para sempre e o Limpar parecia não limpar.
    const preset = TODOS_PRESETS.some((p) => p.id === salvo.preset) ? salvo.preset : presetPadrao;
    const deBase = salvo.de || '';
    const ateBase = salvo.ate || '';

    // `off` (navegação das setas) é PURAMENTE local — nunca persistido (regra
    // do sistema) — e nunca precisa "readotar" nada vindo de fora. Preset/
    // de/ate, ao contrário, vêm direto de `salvo` (useFiltrosSalvos): antes
    // este hook copiava esses três campos para um `estado` próprio no
    // primeiro render e só empurrava mudanças para o armazenamento (nunca o
    // contrário) — quando a correção do bug de `useFiltrosSalvos` (chave
    // 'anon' transitória → id real do usuário) atualizava `salvo` depois do
    // primeiro render, esse `estado` desatualizado era reescrito por cima do
    // valor certo. Ler `preset`/`deBase`/`ateBase` direto de `salvo` a cada
    // render elimina essa 2ª cópia — não tem o que ficar dessincronizado.
    const [off, setOff] = useState(0);

    const periodo = useMemo(() => {
        const { de, ate } = resolverPeriodo(preset, off, deBase, ateBase);
        return {
            preset, off, de, ate,
            padrao: preset === presetPadrao && off === 0,
        };
    }, [preset, off, deBase, ateBase, presetPadrao, diaRef]); // diaRef só muda com virarDia

    const controle = useMemo(() => ({
        escolher: (novoPreset, de = '', ate = '') => {
            setOff(0);
            setSalvo({ preset: novoPreset, de: novoPreset === 'perso' ? de : '', ate: novoPreset === 'perso' ? ate : '' });
        },
        navegar: (delta) => setOff((o) => (preset === 'todo' ? o : o + delta)),
        limpar: () => {
            setOff(0);
            setSalvo({ preset: presetPadrao, de: '', ate: '' });
        },
    }), [preset, presetPadrao, setSalvo]);

    return [periodo, controle];
}


// `ocultarPresets`: ids de PRESETS_PERIODO a esconder do menu (ex.: ['todo'] quando
// o backend da tela exige um intervalo de datas obrigatório).
// `presets` (opcional): ids, em ordem, dos presets a mostrar (PRESETS_PERIODO + PRESETS_FUTURO).
// Sem a prop o menu é exatamente o padrão de sempre. O id 'perso' é ignorado na lista:
// o calendário do menu JÁ é o período personalizado.
const FiltroPeriodo = ({ periodo, controle, rotulo, className = '', ocultarPresets = [], presets }) => {
    const [aberto, setAberto] = useState(false);
    const raiz = useRef(null);
    const menuRef = useRef(null);
    const { coords } = usePopoverPeriodo({ aberto, setAberto, raiz, menuRef, largura: 744 });
    const cal = useCalendarioIntervalo({
        aberto, de: periodo.de, ate: periodo.ate,
        onEscolher: (de, ate) => { controle.escolher('perso', de, ate); setAberto(false); },
    });

    const r = rotuloPeriodo(periodo.preset, periodo.off, periodo.de, periodo.ate);
    const setasDesligadas = periodo.preset === 'todo';
    const destacado = !periodo.padrao;

    const escolherPreset = (id) => {
        controle.escolher(id);
        setAberto(false);
    };

    const duplo = !!coords?.duplo;
    const listaPresets = (presets ? presets.map(id => TODOS_PRESETS.find(p => p.id === id)) : PRESETS_PERIODO)
        .filter(p => p && p.id !== 'perso' && !ocultarPresets.includes(p.id));

    const calendario = <CalendarioIntervalo cal={cal} duplo={duplo} vazio="Todo o período (sem limite de datas)" />;

    const botoesPreset = listaPresets.map(p => {
        const ativo = periodo.preset === p.id;
        return (
            <button
                key={p.id}
                type="button"
                onClick={() => escolherPreset(p.id)}
                className={duplo
                    ? `w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm text-left ${ativo ? 'bg-mint text-primaryDark font-bold' : 'text-gray-700 hover:bg-gray-100'}`
                    : `min-h-[44px] flex items-center justify-center gap-1 px-2 rounded-full border text-[13px] ${ativo ? 'bg-mint border-primary text-primaryDark font-bold' : 'bg-white border-gray-300 text-gray-700 font-medium'}`}
            >
                {p.rotulo}
                {ativo && <Check className="h-4 w-4 text-primary shrink-0" />}
            </button>
        );
    });

    const menu = aberto && coords ? createPortal(
        duplo ? (
            <div
                ref={menuRef}
                style={{ position: 'fixed', left: coords.left, width: coords.width, maxHeight: coords.maxH, ...(coords.abrirCima ? { bottom: coords.bottom } : { top: coords.top }) }}
                className="z-[9999] bg-white border border-gray-200 rounded-xl shadow-xl flex overflow-y-auto"
            >
                <div className="w-[170px] shrink-0 border-r border-gray-100 p-1.5 space-y-0.5">{botoesPreset}</div>
                <div className="flex-1 min-w-0 p-3">{calendario}</div>
            </div>
        ) : (
            <>
                <div className="fixed inset-0 z-[9998] bg-black/40" onClick={() => setAberto(false)} />
                <div
                    ref={menuRef}
                    className="painel-periodo-mobile fixed bottom-0 left-0 right-0 z-[9999] bg-white rounded-t-2xl shadow-xl overflow-y-auto overflow-x-hidden pb-[env(safe-area-inset-bottom)]"
                >
                    <div className="sticky top-0 z-10 bg-white rounded-t-2xl flex items-center justify-between pl-4 pr-1 h-12 border-b border-gray-100">
                        <span className="text-xs font-bold uppercase tracking-widest text-gray-600">{rotulo || 'Período'}</span>
                        <button type="button" onClick={() => setAberto(false)} aria-label="Fechar" className="w-11 h-11 flex items-center justify-center rounded-full text-gray-500 hover:bg-gray-100">
                            <X className="h-5 w-5" />
                        </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2 p-3">{botoesPreset}</div>
                    <div className="px-3 pb-4 pt-1 border-t border-gray-100">
                        <p className="text-xs font-bold uppercase tracking-widest text-gray-600 pt-3 pb-1">Ou escolha os dias</p>
                        {calendario}
                    </div>
                </div>
            </>
        ),
        document.body
    ) : null;

    return (
        <div ref={raiz} className={`relative inline-flex items-stretch h-[46px] md:h-[40px] bg-white border rounded-full ${destacado ? 'border-primary' : 'border-gray-300'} ${className}`}>
            <button
                type="button"
                onClick={() => controle.navegar(-1)}
                disabled={setasDesligadas}
                title="Período anterior"
                className="w-11 md:w-9 flex items-center justify-center rounded-l-full text-primary hover:bg-mint disabled:text-gray-300 disabled:hover:bg-transparent"
            >
                <ChevronLeft className="h-4 w-4" />
            </button>
            <button
                type="button"
                onClick={() => setAberto(a => !a)}
                aria-expanded={aberto}
                aria-label={`${rotulo ? `${rotulo}: ` : ''}${r.completo}`}
                title={`${rotulo ? `${rotulo}: ` : ''}${r.completo}`}
                className="flex-1 md:flex-none flex items-center justify-center gap-2 px-2.5 min-w-0 md:min-w-[190px] border-x border-gray-200 hover:bg-gray-50"
            >
                {/* Celular: intervalo curto ("18/12/26 – 05/01/27"); se faltar espaço, o texto (data final ou nome
                    do atalho) desce para a 2ª linha em vez de ser cortado. Desktop: texto completo, como sempre. */}
                <span className={`min-w-0 text-[13px] font-bold md:hidden text-center leading-[1.15] ${destacado ? 'text-primaryDark' : 'text-house'}`}>
                    {rotulo ? <><span className="whitespace-nowrap">{rotulo}:</span>{' '}</> : null}
                    {r.curto
                        ? r.curto.map((p, i) => <React.Fragment key={i}>{i > 0 ? ' ' : ''}<span className="whitespace-nowrap">{p}</span></React.Fragment>)
                        : r.nome}
                </span>
                <span className={`hidden md:inline text-[13px] font-bold whitespace-nowrap truncate ${destacado ? 'text-primaryDark' : 'text-house'}`}>
                    {rotulo ? `${rotulo}: ` : ''}{r.nome}
                </span>
                {r.datas && <span className="hidden md:inline text-xs text-gray-500 whitespace-nowrap">{r.datas}</span>}
                <ChevronDown className="h-3.5 w-3.5 text-gray-400 shrink-0" />
            </button>
            <button
                type="button"
                onClick={() => controle.navegar(1)}
                disabled={setasDesligadas}
                title="Próximo período"
                className="w-11 md:w-9 flex items-center justify-center rounded-r-full text-primary hover:bg-mint disabled:text-gray-300 disabled:hover:bg-transparent"
            >
                <ChevronRight className="h-4 w-4" />
            </button>
            {menu}
        </div>
    );
};

export default FiltroPeriodo;
