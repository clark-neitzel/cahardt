import React, { cloneElement, isValidElement, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// Botão + menu suspenso que NUNCA é cortado pelo cartão nem pela lista.
// O menu vai num portal (position:fixed, posição calculada a partir do botão) — mesma ideia do
// SelectBusca. Abre para cima quando cabe, senão para baixo, e se faltar espaço dos dois lados
// o próprio menu rola. Fica por cima de qualquer cartão vizinho (z alto).
// Estado aberto/fechado é do pai (`aberto` / `onFechar`) porque os handlers das ações já o fecham.
// Teclado/acessibilidade: o botão ganha aria-haspopup/aria-expanded (injetados no elemento `botao`);
// o contêiner tem role="menu". Os itens vêm como children, então QUEM USA marca cada item com
// role="menuitem" (o componente só localiza os itens por [role="menuitem"]). Abrir pelo teclado
// (Enter/Espaço/↓) leva o foco ao 1º item; ↑/↓ navegam; Esc ou Tab fecham e devolvem o foco ao botão.
const MARGEM = 8;

export default function MenuAcoesPortal({ aberto, onFechar, botao, children }) {
    const btnRef = useRef(null);
    const menuRef = useRef(null);
    const [pos, setPos] = useState(null);
    // guarda o handler num ref: o pai passa uma função nova a cada render e isso re-registrava os listeners
    const onFecharRef = useRef(onFechar);
    onFecharRef.current = onFechar;
    const abertoRef = useRef(aberto);
    abertoRef.current = aberto;
    const abriuPorTeclado = useRef(false);
    const eventoQueAbriu = useRef(null); // o mesmo ↓ que abre o menu não pode ser tratado de novo como navegação

    const botaoReal = () => btnRef.current?.querySelector('button, [role="button"], a') || null;
    const itens = () => (menuRef.current ? Array.from(menuRef.current.querySelectorAll('[role="menuitem"]:not([disabled])')) : []);

    const posicionar = useCallback(() => {
        const btn = btnRef.current;
        const menu = menuRef.current;
        if (!btn || !menu) return;
        const r = btn.getBoundingClientRect();
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        // botão sumiu (display:none no breakpoint, saiu do DOM) ou está totalmente fora da tela: fecha
        if (!btn.isConnected || (r.width === 0 && r.height === 0) || r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) {
            onFecharRef.current();
            return;
        }
        const largura = Math.min(Math.max(230, menu.scrollWidth), vw - 2 * MARGEM);
        // alinha pela direita do botão no computador e pela esquerda no celular (como era)
        let left = vw >= 768 ? r.right - largura : r.left;
        left = Math.max(MARGEM, Math.min(left, vw - MARGEM - largura));
        const alturaMenu = menu.scrollHeight;
        const acima = r.top - MARGEM - 4;
        const abaixo = vh - r.bottom - MARGEM - 4;
        const abrirCima = alturaMenu <= acima || acima >= abaixo;
        const maxH = Math.max(120, abrirCima ? acima : abaixo);
        const altura = Math.min(alturaMenu, maxH);
        const top = abrirCima ? r.top - 4 - altura : r.bottom + 4;
        setPos({ left, top, width: largura, maxH });
    }, []);

    // mede e posiciona antes de pintar (sem piscar no lugar errado)
    useLayoutEffect(() => {
        if (!aberto) { setPos(null); return undefined; }
        posicionar();
        return undefined;
    }, [aberto, posicionar]);

    useEffect(() => {
        if (!aberto) return undefined;
        const reposicionar = (e) => {
            // rolar a lista interna do menu não mexe na posição
            if (e?.target instanceof Node && menuRef.current && menuRef.current.contains(e.target)) return;
            posicionar();
        };
        const fora = (e) => {
            if (btnRef.current?.contains(e.target) || menuRef.current?.contains(e.target)) return;
            onFecharRef.current();
        };
        const fecharEDevolverFoco = () => {
            onFecharRef.current();
            botaoReal()?.focus();
        };
        const tecla = (e) => {
            if (e === eventoQueAbriu.current) return;
            if (e.key === 'Escape') { fecharEDevolverFoco(); return; }
            if (e.key === 'Tab') { fecharEDevolverFoco(); return; }
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
            const foco = document.activeElement;
            const dentro = menuRef.current?.contains(foco) || btnRef.current?.contains(foco);
            if (!dentro) return;
            const lista = itens();
            if (!lista.length) return;
            e.preventDefault();
            const i = lista.indexOf(foco);
            let alvo;
            if (e.key === 'Home') alvo = 0;
            else if (e.key === 'End') alvo = lista.length - 1;
            else if (e.key === 'ArrowDown') alvo = i < 0 ? 0 : (i + 1) % lista.length;
            else alvo = i < 0 ? lista.length - 1 : (i - 1 + lista.length) % lista.length;
            lista[alvo].focus();
        };
        window.addEventListener('scroll', reposicionar, true);
        window.addEventListener('resize', reposicionar);
        document.addEventListener('pointerdown', fora);
        document.addEventListener('keydown', tecla);
        return () => {
            window.removeEventListener('scroll', reposicionar, true);
            window.removeEventListener('resize', reposicionar);
            document.removeEventListener('pointerdown', fora);
            document.removeEventListener('keydown', tecla);
        };
    }, [aberto, posicionar]);

    // abriu pelo teclado: depois de posicionado (visibility:hidden não aceita foco), foco no 1º item
    useEffect(() => {
        if (!aberto || !pos || !abriuPorTeclado.current) return;
        abriuPorTeclado.current = false;
        itens()[0]?.focus();
    }, [aberto, pos]);
    useEffect(() => { if (!aberto) abriuPorTeclado.current = false; }, [aberto]);

    // se o componente sair da tela (ex.: cartão remontado ao cruzar 768px) com o menu aberto,
    // limpa o estado do pai — senão o menu reapareceria aberto na próxima montagem
    useEffect(() => () => { if (abertoRef.current) onFecharRef.current(); }, []);

    // Enter / Espaço / ↓ no botão = abertura "pelo teclado" (clique de mouse não passa por aqui)
    const aoTecladoNoBotao = (e) => {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
            if (!abertoRef.current) abriuPorTeclado.current = true;
            if (e.key === 'ArrowDown' && !abertoRef.current) { e.preventDefault(); eventoQueAbriu.current = e.nativeEvent; botaoReal()?.click(); }
        }
    };

    const menu = aberto ? createPortal(
        <div
            ref={menuRef}
            data-menu-acoes-portal
            role="menu"
            style={{
                position: 'fixed',
                left: pos ? pos.left : -9999,
                top: pos ? pos.top : 0,
                minWidth: 230,
                maxWidth: 'calc(100vw - 16px)',
                width: pos ? pos.width : undefined,
                maxHeight: pos ? pos.maxH : undefined,
                overflowY: 'auto',
                visibility: pos ? 'visible' : 'hidden',
            }}
            className="z-[9999] bg-white border border-gray-200 rounded-xl shadow-lg"
        >
            {children}
        </div>,
        document.body
    ) : null;

    return (
        <div className="relative">
            <span ref={btnRef} className="inline-flex" onKeyDown={aoTecladoNoBotao}>
                {isValidElement(botao) ? cloneElement(botao, { 'aria-haspopup': 'menu', 'aria-expanded': !!aberto }) : botao}
            </span>
            {menu}
        </div>
    );
}
