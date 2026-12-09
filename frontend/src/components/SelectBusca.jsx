import React, { Children, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Search, Check } from 'lucide-react';
import { chaveBusca } from '../utils/cidade';

// Drop-in para o <select> nativo (menu escuro do sistema, sem busca).
// Uso idêntico ao <select>: value, onChange({target:{value}}), <option>/<optgroup> como filhos.
//   <SelectBusca value={x} onChange={e => setX(e.target.value)} className="...">
//     <option value="todos">Todos</option>
//     {lista.map(i => <option key={i.id} value={i.id}>{i.nome}</option>)}
//   </SelectBusca>
// Menu no tema (branco) com busca no topo quando há muitas opções. O menu é renderizado
// num portal (position:fixed) para NUNCA ser cortado por modais/containers com overflow,
// e abre para cima quando não há espaço abaixo.

// Extrai texto legível de qualquer children de <option> (string, número, array de nós).
function textoDoNo(node) {
    if (node == null || node === false) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textoDoNo).join('');
    if (node.props && node.props.children != null) return textoDoNo(node.props.children);
    return '';
}

function coletarOpcoes(children) {
    const out = [];
    Children.forEach(children, (child) => {
        if (!child || typeof child !== 'object') return;
        if (child.type === 'optgroup') {
            out.push({ grupo: child.props.label });
            Children.forEach(child.props.children, (o) => {
                if (o && o.type === 'option') {
                    const label = textoDoNo(o.props.children);
                    // Igual ao <select> nativo: sem value, o texto da <option> vira o value.
                    out.push({ value: o.props.value != null ? o.props.value : label, label, disabled: !!o.props.disabled });
                }
            });
        } else if (child.type === 'option') {
            const label = textoDoNo(child.props.children);
            // Igual ao <select> nativo: sem value, o texto da <option> vira o value.
            out.push({ value: child.props.value != null ? child.props.value : label, label, disabled: !!child.props.disabled });
        }
    });
    return out;
}

// Limiar para exibir o campo de busca (menus curtos não precisam).
const LIMIAR_BUSCA = 6;
const ALTURA_MENU = 288; // estimativa p/ decidir abrir p/ cima

// `destacar` (opcional, padrão false = visual de sempre): pinta o campo de verde (borda + fundo mint
// claro + texto em negrito) para sinalizar "filtro ligado" — a tela decide quando (valor ≠ padrão).
const SelectBusca = ({ value, onChange, children, className = '', disabled = false, placeholder = 'Selecionar…', buscaPlaceholder = 'Buscar…', destacar = false }) => {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [hi, setHi] = useState(0);
    const [coords, setCoords] = useState(null);
    const btnRef = useRef(null);
    const menuRef = useRef(null);
    const inputRef = useRef(null);
    const listaRef = useRef(null);

    const opcoes = useMemo(() => coletarOpcoes(children), [children]);
    const selecionavel = opcoes.filter(o => !o.grupo);
    const selecionado = selecionavel.find(o => String(o.value) === String(value));
    const mostrarBusca = selecionavel.length > LIMIAR_BUSCA;

    const filtrados = useMemo(() => {
        // Busca sem acento e sem caixa: "itapoa" acha "Itapoá", "sao" acha "São".
        const q = chaveBusca(query);
        if (!q) return opcoes;
        const termos = q.split(' ');
        return opcoes.filter(o => o.grupo || termos.every(t => chaveBusca(o.label).includes(t)));
    }, [opcoes, query]);
    const navegaveis = filtrados.map((o, i) => (!o.grupo && !o.disabled ? i : -1)).filter(i => i >= 0);

    const posicionar = useCallback(() => {
        const el = btnRef.current;
        if (!el) return;
        const r = el.getBoundingClientRect();
        const vw = window.innerWidth, vh = window.innerHeight;
        const espacoAbaixo = vh - r.bottom, espacoAcima = r.top;
        const abrirCima = espacoAbaixo < ALTURA_MENU && espacoAcima > espacoAbaixo;
        const maxH = Math.max(160, Math.min(ALTURA_MENU, (abrirCima ? espacoAcima : espacoAbaixo) - 12));
        const width = Math.min(Math.max(r.width, 224), vw - 16);
        let left = r.left;
        if (left + width > vw - 8) left = Math.max(8, vw - 8 - width);
        if (left < 8) left = 8;
        setCoords({ left, top: r.bottom + 4, bottom: vh - r.top + 4, width, abrirCima, maxH });
    }, []);

    // Rola só a lista (nunca a página nem a janela de trás) até a opção i
    const rolarAte = (i, centralizar = false) => {
        const lista = listaRef.current;
        const item = lista?.querySelector(`[data-i="${i}"]`);
        if (!item) return;
        const topo = item.offsetTop, base = topo + item.offsetHeight;
        if (centralizar) lista.scrollTop = topo - (lista.clientHeight - item.offsetHeight) / 2;
        else if (topo < lista.scrollTop) lista.scrollTop = topo;
        else if (base > lista.scrollTop + lista.clientHeight) lista.scrollTop = base - lista.clientHeight;
    };

    // Destaque: ao abrir, a opção que já está escolhida (Enter, Enter não troca o valor);
    // com busca digitada ou sem escolha, o primeiro resultado.
    // `assinatura` refaz a conta se a lista chegar ou mudar com o menu aberto.
    const assinatura = opcoes.map(o => (o.grupo ? `#${o.grupo}` : String(o.value))).join('|');
    useLayoutEffect(() => {
        if (!open) return;
        const marcada = chaveBusca(query) ? -1 : filtrados.findIndex(o => !o.grupo && String(o.value) === String(value));
        // "Selecione…" desabilitado e sem valor conta como sem escolha
        const usarMarcada = marcada >= 0 && !(filtrados[marcada].disabled && String(value) === '');
        const alvo = usarMarcada ? marcada : (navegaveis[0] ?? 0);
        setHi(alvo);
        if (listaRef.current) listaRef.current.scrollTop = 0;
        rolarAte(alvo, usarMarcada);
    }, [query, open, value, assinatura]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (!open) return;
        posicionar();
        const onScrollResize = () => posicionar();
        window.addEventListener('scroll', onScrollResize, true);
        window.addEventListener('resize', onScrollResize);
        const onDoc = (e) => {
            if (btnRef.current && btnRef.current.contains(e.target)) return;
            if (menuRef.current && menuRef.current.contains(e.target)) return;
            setOpen(false);
        };
        document.addEventListener('mousedown', onDoc);
        return () => {
            window.removeEventListener('scroll', onScrollResize, true);
            window.removeEventListener('resize', onScrollResize);
            document.removeEventListener('mousedown', onDoc);
        };
    }, [open, posicionar]);

    useEffect(() => { if (open && mostrarBusca && inputRef.current) inputRef.current.focus(); }, [open, mostrarBusca]);

    // O cursor nunca some: ao fechar o menu, quem estava dentro dele volta para o botão
    // (o campo de busca sai da tela e o foco cairia no vazio da página).
    const voltarAoBotao = () => {
        const ativo = document.activeElement;
        if (!ativo || ativo === document.body || menuRef.current?.contains(ativo)) {
            btnRef.current?.focus({ preventScroll: true });
        }
    };

    // Esc com o menu aberto fecha SÓ o menu — a janela que estiver atrás não pode fechar junto
    // (perderia o que foi digitado). Ouvido na captura para valer com o foco em qualquer lugar.
    useEffect(() => {
        if (!open) return undefined;
        const escMenu = (e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            voltarAoBotao();
            setOpen(false);
        };
        document.addEventListener('keydown', escMenu, true);
        return () => document.removeEventListener('keydown', escMenu, true);
    }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

    const abrir = () => {
        if (disabled) return;
        if (!open) { posicionar(); setQuery(''); }
        setOpen(o => !o);
    };

    const escolher = (o) => {
        if (o.disabled || o.grupo) return;
        // Antes do onChange: se a tela quiser levar o cursor para outro campo, a vontade dela vence
        voltarAoBotao();
        onChange?.({ target: { value: o.value } });
        setOpen(false);
        setQuery('');
    };

    const moverHi = (dir) => {
        // Parte de onde o destaque está, mesmo que seja uma opção desabilitada
        const prox = dir > 0 ? navegaveis.find(i => i > hi) : [...navegaveis].reverse().find(i => i < hi);
        if (prox === undefined) return;
        setHi(prox);
        // Na primeira opção, volta ao topo para o título do grupo aparecer
        if (prox === navegaveis[0] && listaRef.current) listaRef.current.scrollTop = 0;
        rolarAte(prox);
    };
    // Enter/espaço no destaque. Se ele é a opção já escolhida, mas desabilitada, só fecha.
    const confirmarDestaque = () => {
        const o = filtrados[hi];
        if (!o) return;
        if (o.disabled && String(o.value) === String(value)) { voltarAoBotao(); setOpen(false); return; }
        escolher(o);
    };
    const onKey = (e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); moverHi(1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); moverHi(-1); }
        else if (e.key === 'Enter') { e.preventDefault(); confirmarDestaque(); }
        // Tab sai do menu: o cursor volta ao botão e segue dali para o próximo campo
        else if (e.key === 'Tab') { btnRef.current?.focus({ preventScroll: true }); setOpen(false); }
    };
    // Menu curto (sem campo de busca): o cursor fica no botão, então as teclas são tratadas aqui
    const onKeyBotao = (e) => {
        if (!open) {
            if (!disabled && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); abrir(); }
            return;
        }
        if (e.key === 'Tab') setOpen(false);
        else if (e.key === ' ') { e.preventDefault(); confirmarDestaque(); }
        else onKey(e);
    };

    const menu = open && coords ? createPortal(
        <div
            ref={menuRef}
            data-menu-select
            style={{
                position: 'fixed',
                left: coords.left,
                width: coords.width,
                ...(coords.abrirCima ? { bottom: coords.bottom } : { top: coords.top }),
            }}
            className="z-[9999] bg-white border border-gray-200 rounded-xl shadow-xl overflow-hidden"
        >
            {mostrarBusca && (
                <div className="p-2 border-b border-gray-100">
                    <div className="relative">
                        <Search className="absolute left-2 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
                        <input
                            ref={inputRef}
                            value={query}
                            onChange={e => setQuery(e.target.value)}
                            onKeyDown={onKey}
                            placeholder={buscaPlaceholder}
                            className="w-full border border-gray-300 rounded-lg pl-8 pr-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                        />
                    </div>
                </div>
            )}
            <div ref={listaRef} className="relative overflow-y-auto py-1" style={{ maxHeight: coords.maxH }}>
                {filtrados.length === 0 && <div className="px-3 py-3 text-sm text-gray-400">Nada encontrado.</div>}
                {filtrados.map((o, i) => (
                    o.grupo ? (
                        <div key={`g${i}`} className="px-3 pt-2 pb-1 text-[11px] font-bold uppercase tracking-wide text-gray-400">{o.grupo}</div>
                    ) : (
                        <button
                            key={`${String(o.value)}-${i}`}
                            type="button"
                            data-i={i}
                            disabled={o.disabled}
                            // Só mouse que se mexe: a lista rolando sob o cursor parado não rouba o destaque
                            onMouseMove={() => setHi(i)}
                            onClick={() => escolher(o)}
                            className={`w-full text-left px-3 py-2 text-sm flex items-center justify-between gap-2 disabled:text-gray-300 disabled:cursor-not-allowed ${i === hi && !o.disabled ? 'bg-mint/50' : 'hover:bg-gray-50'} ${String(o.value) === String(value) ? 'font-semibold text-primary' : 'text-gray-800'}`}
                        >
                            <span className="break-words">{o.label || ' '}</span>
                            {String(o.value) === String(value) && <Check className="h-4 w-4 text-primary shrink-0" />}
                        </button>
                    )
                ))}
            </div>
        </div>,
        document.body
    ) : null;

    return (
        <div className={`relative ${className}`} data-menu-select>
            <button
                ref={btnRef}
                type="button"
                disabled={disabled}
                onClick={abrir}
                onKeyDown={onKeyBotao}
                aria-haspopup="listbox"
                aria-expanded={open}
                className={`w-full h-full flex items-center justify-between gap-1.5 border rounded-lg px-2.5 py-1.5 text-sm text-left focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none disabled:bg-gray-100 disabled:text-gray-400 ${destacar && !disabled ? 'border-primary bg-mint/35' : 'border-gray-300 bg-white'} ${open ? 'border-primary ring-1 ring-primary' : ''}`}
            >
                <span className={`truncate ${selecionado ? (destacar ? 'text-primaryDark font-semibold' : 'text-gray-800') : 'text-gray-400'}`}>{selecionado ? selecionado.label : placeholder}</span>
                <ChevronDown className={`h-4 w-4 text-gray-400 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
            </button>
            {menu}
        </div>
    );
};

export default SelectBusca;
