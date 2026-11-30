import React from 'react';
import { useAbaVisivel, useMovimentoReduzido } from './lukeHooks';

// O Luke (salsicha) — animações do dono em WebP animado com fundo transparente, em /luke/*.webp (240×194, ~10 quadros/s).
// A sombra no chão é feita por CSS (`.lk-sombra`); o desenho não traz sombra nem fundo.
// Estados: idle (tranquilo) · olhando (curioso) · preguica (espreguiçando) · dormindo · novidade (sininho) · pensando · feliz
//          · acordando (sai do sono) · brincalhao (variação do ocioso) · chamando_atencao (autorização pendente para o admin).
// Acessibilidade/economia: com prefers-reduced-motion OU aba oculta mostra o PNG parado (a animação pausa).
const ARQ = {
    idle: 'luke_tranquilo', olhando: 'luke_curioso', preguica: 'luke_espreguicando', dormindo: 'luke_dormindo',
    novidade: 'luke_novidade', pensando: 'luke_pensando', feliz: 'luke_feliz',
    acordando: 'luke_acordando', brincalhao: 'luke_brincalhao', chamando_atencao: 'luke_chamando_atencao',
};
const PARADO = '/luke/luke_tranquilo.png?v=2'; // ?v=2: a imagem parada mudou de enquadramento (não reaproveitar a antiga do cache)
export const ESTADOS = Object.keys(ARQ);
export const LUKE_W = 240; // tamanho da tela das animações (a proporção manda no tamanho do botão e no recorte do avatar)
export const LUKE_H = 194;

let precarregado = false;
// Baixa as 10 animações (~1,3 MB no total, 60–200 KB cada) UMA POR VEZ, para a troca de estado não piscar sem disputar a
// rede com o app. NUNCA compete com a abertura: só depois da carga da página e num momento ocioso do navegador
// (ou, no máximo, uns segundos depois). Com "economizar dados" ligado no aparelho não baixa nada antes da hora.
export function precarregarLuke() {
    if (precarregado || typeof window === 'undefined') return;
    precarregado = true;
    if (navigator.connection?.saveData) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;   // só o PNG parado é exibido: não baixa as animações
    const fila = Object.values(ARQ).map((a) => `/luke/${a}.webp`);
    const proxima = () => {
        const url = fila.shift();
        if (!url) return;
        const i = new Image();
        i.onload = proxima; i.onerror = proxima;
        i.src = url;
    };
    const quandoOcioso = () => {
        if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(proxima, { timeout: 8000 });
        else setTimeout(proxima, 3000);
    };
    if (document.readyState === 'complete') quandoOcioso();
    else window.addEventListener('load', quandoOcioso, { once: true });
}

/** O recorte do rosto em círculo (avatar) é feito pelo CSS `.lk-avatar`, que envolve este componente.
 *  `parado`: usa o PNG (avatares pequenos das bolhas e do cabeçalho não gastam animação). */
export default function LukeMascote({ estado = 'idle', sombra = false, parado = false, className = '' }) {
    const visivel = useAbaVisivel();
    const reduzido = useMovimentoReduzido();
    // o avatar (cabeca) também anima (pensando/feliz mostram o humor); para só com aba oculta ou movimento reduzido
    const src = (parado || !visivel || reduzido) ? PARADO : `/luke/${ARQ[estado] || ARQ.idle}.webp`;
    return (
        <span className={`lk-dog ${sombra ? 'lk-sombra' : ''} ${className}`} aria-hidden="true">
            <img alt="" draggable="false" width={LUKE_W} height={LUKE_H} src={src} />
        </span>
    );
}
