import React, { useMemo } from 'react';
import { blocosDoTexto, parseBlocos, parseInline } from './textoFormatadoLogica';

// Texto leve do Luke (parágrafos, listas, **negrito**, *itálico*, `código`, valores em R$ em destaque).
// SEGURO: nunca usa dangerouslySetInnerHTML — tudo vira elemento do React (que escapa o texto). Links NÃO são
// clicáveis: o que parece link fica como texto puro (rotas internas têm os botões "Ir para…" próprios).
// `semHeuristica`: só interpreta a marcação que o autor escreveu (sem reorganizar mensagem longa corrida).

function Pedacos({ itens }) {
    return itens.map((p, i) => {
        switch (p.t) {
            case 'b': return <strong key={i} className="font-bold"><Pedacos itens={p.filhos} /></strong>;
            case 'i': return <em key={i}><Pedacos itens={p.filhos} /></em>;
            case 'code': return <code key={i} className="lk-cod">{p.v}</code>;
            case 'rs': return <span key={i} className="lk-rs">{p.v}</span>;
            default: return <React.Fragment key={i}>{p.v}</React.Fragment>;
        }
    });
}

const Linha = ({ toks }) => <Pedacos itens={toks} />;

// O parse é memoizado (por texto): digitar no campo do chat re-renderiza a lista inteira, e não deve re-parsear cada mensagem.
function TextoFormatado({ texto, semHeuristica = false, className = '' }) {
    const blocos = useMemo(() => {
        const bs = semHeuristica ? parseBlocos(texto) : blocosDoTexto(texto);
        return bs.map((b) => (b.tipo === 'p'
            ? { ...b, linhasToks: b.linhas.map((l) => parseInline(l)) }
            : { ...b, itensToks: b.itens.map((it) => parseInline(it)) }));
    }, [texto, semHeuristica]);
    if (!blocos.length) return null;
    return (
        <div className={`lk-fmt ${className}`} data-testid="texto-formatado">
            {blocos.map((b, i) => {
                if (b.tipo === 'ul') return <ul key={i}>{b.itensToks.map((t, j) => <li key={j}><Linha toks={t} /></li>)}</ul>;
                if (b.tipo === 'ol') return <ol key={i} start={b.inicio}>{b.itensToks.map((t, j) => <li key={j}><Linha toks={t} /></li>)}</ol>;
                return (
                    <p key={i}>
                        {b.linhasToks.map((t, j) => <React.Fragment key={j}>{j > 0 && <br />}<Linha toks={t} /></React.Fragment>)}
                    </p>
                );
            })}
        </div>
    );
}

export default React.memo(TextoFormatado);
