import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

// Âncora de rolagem: ao ligar/desligar um filtro que muda o tamanho da lista ("Só o que falta"), a tela NÃO pode
// pular — o separador continua vendo a mesma linha, no mesmo lugar, e a lista só cresce/encolhe em volta.
//
// Uso: const [capturarAncora, espacadorRef] = useAncoraRolagem(raizRef, soFalta, `${modo}|${aberto}`);
//      → chame `capturarAncora()` ANTES de mudar o estado; depois do render (useLayoutEffect, antes de pintar) a
//        tela é reposicionada. Sem `capturarAncora()` antes, nada é mexido (trocar de modo / abrir pedido seguem como antes).
//      → renderize `<div ref={espacadorRef} className="sepc-esp" aria-hidden="true" />` no FIM da página.
//
// REGRAS (a âncora é SEMPRE algo que o separador estava vendo):
//  - Só vira âncora um elemento (linha `data-chave`, cartão de pedido ou "rodapé" `data-ancora="fim…"`) que estava VISÍVEL
//    na tela antes do toque E continua existindo depois. Linhas têm preferência sobre rodapé; entre elas, a mais perto do
//    meio da área útil. Se nenhuma sobreviveu, NÃO ancora e NÃO cria espaçador: vale o comportamento natural do navegador.
//  - ESPAÇADOR (div vazia no fim da página): existe só ao LIGAR o filtro, só quando a rolagem desejada passa do máximo
//    possível (a lista encolheu), e com a altura MEDIDA no DOM (não calculada por fórmula — o `min-h-screen` da página não
//    engana). Teto: 1 altura de tela; se não couber no teto, a medição não fechar, ou se com ele a tela ficaria com menos
//    de 35% de conteúdo real (quase em branco), desiste: o navegador clampa o scroll.
//  - Ao DESLIGAR o filtro o espaçador vai a 0 e fica 0. Também zera ao trocar de modo/pedido e quando rola para fora da tela.
const SEL = '[data-chave],[data-ancora]';
// Conteúdo real mínimo na tela quando se usa o espaçador: abaixo de 35% da área útil a tela ficaria quase toda em branco
// (o separador acharia que a lista acabou/travou), então desiste do espaçador e deixa o navegador clampar o scroll.
// Valor medido pelo QA — não mexer sem refazer a medição.
const MIN_CONTEUDO_REAL = 0.35;
// Teto do espaçador = 1 altura de tela (multiplicador de window.innerHeight): mais que isso viraria um "buraco" de rolagem
// enorme depois dos botões de concluir.
const TETO_ESPACADOR_TELAS = 1;
const chaveDe = (el) => (el.dataset.chave ? `c:${el.dataset.chave}` : `a:${el.dataset.ancora}`);
const ehRodape = (el) => !el.dataset.chave && String(el.dataset.ancora || '').startsWith('fim');
const altoDoc = () => document.documentElement.scrollHeight;

export default function useAncoraRolagem(raizRef, gatilho, reinicio) {
    const pendente = useRef(null);
    const espacadorRef = useRef(null);

    const zerarEspacador = useCallback(() => {
        const esp = espacadorRef.current;
        if (esp && esp.style.height && esp.style.height !== '0px') esp.style.height = '0px';
    }, []);

    // fotografa as linhas/rodapés VISÍVEIS agora, em ordem de preferência (a primeira que sobreviver vira a âncora)
    const capturar = useCallback(() => {
        pendente.current = null;
        const raiz = raizRef.current;
        if (!raiz) return;
        const fixo = raiz.querySelector('.fixo');
        const topoUtil = fixo ? fixo.getBoundingClientRect().bottom : 0;   // a barra fixa cobre o alto da tela
        const base = window.innerHeight;
        const centro = (topoUtil + base) / 2;
        const linhas = []; const rodapes = []; const vistos = new Set();
        raiz.querySelectorAll(SEL).forEach((el) => {
            const k = chaveDe(el);
            if (vistos.has(k)) return;
            vistos.add(k);
            const r = el.getBoundingClientRect();
            if (r.bottom <= topoUtil || r.top >= base) return;             // fora da tela: nunca vira âncora
            const item = { k, top: r.top, dist: Math.abs((r.top + r.bottom) / 2 - centro) };
            (ehRodape(el) ? rodapes : linhas).push(item);
        });
        const porDist = (a, b) => a.dist - b.dist;
        const candidatos = [...linhas.sort(porDist), ...rodapes.sort(porDist)];
        if (candidatos.length) pendente.current = { candidatos, topoUtil };
    }, [raizRef]);

    useLayoutEffect(() => {
        const a = pendente.current;
        pendente.current = null;
        const raiz = raizRef.current;
        // espaçador SEMPRE recomeça em 0, antes de qualquer return — senão, sem âncora pendente (ex.: tocar no botão do
        // modo em que já está, ou captura sem candidato visível), ele sobrava como faixa em branco com o filtro desligado
        zerarEspacador();
        if (!a || !raiz) return;
        const atuais = new Map();
        raiz.querySelectorAll(SEL).forEach((el) => { const k = chaveDe(el); if (!atuais.has(k)) atuais.set(k, el); });
        const alvo = a.candidatos.find((c) => atuais.has(c.k));
        if (!alvo) return;   // nada do que o separador via sobreviveu: sem âncora, sem espaçador (natural do navegador)
        const el = atuais.get(alvo.k);
        // posição da âncora no documento (independe de o navegador ter limitado o scroll ao encolher a página)
        const docTop = el.getBoundingClientRect().top + window.scrollY;
        const desejado = Math.max(0, Math.round(docTop - alvo.top));   // scrollY que devolve a âncora ao lugar de antes
        const maximo = altoDoc() - window.innerHeight;
        const ligando = !!gatilho;
        let usouEspacador = false;
        if (desejado > maximo + 1) {
            const esp = espacadorRef.current;
            if (!ligando || !esp) return;   // desligando não cria altura; sem espaçador o navegador já clampou
            // MEDIR: com o teto de 1 tela no espaçador, o quanto o documento realmente cresce?
            const teto = window.innerHeight * TETO_ESPACADOR_TELAS;
            const antes = altoDoc();
            esp.style.height = `${teto}px`;
            const comTeto = altoDoc();
            const alvoAlto = desejado + window.innerHeight;     // altura de documento que permite rolar até `desejado`
            if (comTeto <= antes + 0.5) { zerarEspacador(); return; }   // cresceu nada: um piso (min-h-screen) engoliu o teto
            const natural = comTeto - teto;                      // altura do documento SEM espaçador, sem piso
            const h = Math.ceil(alvoAlto - natural);
            if (h <= 0 || h > teto) { zerarEspacador(); return; }       // não precisa / não cabe no teto: natural
            esp.style.height = `${h}px`;
            if (altoDoc() < alvoAlto - 1) { zerarEspacador(); return; } // a medição não fechou: desiste
            usouEspacador = true;
        }
        if (Math.abs(desejado - window.scrollY) > 1) window.scrollTo(0, desejado);
        // rede de segurança: com espaçador, a âncora TEM que estar à vista E a tela não pode ficar quase toda em branco
        // (conteúdo real visível ≥ MIN_CONTEUDO_REAL da área útil); senão desfaz e deixa o navegador clampar o scroll
        if (usouEspacador) {
            const fixo = raiz.querySelector('.fixo');
            const topoUtil = fixo ? fixo.getBoundingClientRect().bottom : 0;
            const area = window.innerHeight - topoUtil;
            const r = el.getBoundingClientRect();
            const ancoraVisivel = r.bottom > topoUtil && r.top < window.innerHeight;
            const conteudo = Math.min(Math.max(espacadorRef.current.getBoundingClientRect().top - topoUtil, 0), area);
            if (!ancoraVisivel || conteudo < area * MIN_CONTEUDO_REAL) zerarEspacador();
        }
    }, [gatilho]); // eslint-disable-line react-hooks/exhaustive-deps

    // trocar de modo / abrir outro pedido: o espaçador de uma alternância anterior não faz mais sentido
    useLayoutEffect(() => { zerarEspacador(); }, [reinicio]); // eslint-disable-line react-hooks/exhaustive-deps

    // quando o separador rola para longe do fim (o espaçador saiu da tela) ele é removido — sem nada visível mudar
    useEffect(() => {
        const aoMudar = () => {
            const esp = espacadorRef.current;
            if (!esp || !esp.style.height || esp.style.height === '0px') return;
            if (esp.getBoundingClientRect().top >= window.innerHeight) esp.style.height = '0px';
        };
        window.addEventListener('scroll', aoMudar, { passive: true });
        window.addEventListener('resize', aoMudar);
        return () => { window.removeEventListener('scroll', aoMudar); window.removeEventListener('resize', aoMudar); };
    }, []);

    return [capturar, espacadorRef];
}
