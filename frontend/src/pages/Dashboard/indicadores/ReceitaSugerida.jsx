import React, { useCallback, useEffect, useState } from 'react';
import { ChefHat, Loader2, RefreshCw, AlertTriangle, Check, Lock } from 'lucide-react';
import { buscarFichaMargem } from '../../../services/indicadoresGestaoApi';
import { fmtRS, temValor } from './formatos';
import { avisosReceita, fraseCorte, mensagemPecaForaDeUn, textosDaLinha, textoPecas, textoPeso } from '../../../utils/receitaSugerida';

// Seção "Receita sugerida" do painel "Como chegar". SÓ SIMULA: nada é gravado na ficha.

/** Ficha do produto, carregada só quando o painel precisa dela. */
export function useFichaMargem(produtoId, ativo) {
    const [estado, setEstado] = useState({ dados: null, erro: null, carregando: ativo });
    const [tentativa, setTentativa] = useState(0);
    useEffect(() => {
        if (!ativo) { setEstado({ dados: null, erro: null, carregando: false }); return undefined; }
        let vivo = true;
        setEstado({ dados: null, erro: null, carregando: true });
        buscarFichaMargem(produtoId)
            .then((dados) => { if (vivo) setEstado({ dados, erro: null, carregando: false }); })
            .catch((e) => {
                if (!vivo) return;
                const msg = e?.response?.status === 404 ? null : e?.response?.data?.error;
                setEstado({ dados: null, erro: msg || 'Não foi possível carregar a receita.', carregando: false });
            });
        return () => { vivo = false; };
    }, [produtoId, ativo, tentativa]);
    const recarregar = useCallback(() => setTentativa((t) => t + 1), []);
    return { ...estado, recarregar };
}

const Caixa = ({ tom = 'amber', icon: Ic = AlertTriangle, children }) => (
    <div className={`flex items-start gap-2 rounded-xl px-3 py-2.5 text-[13px] font-semibold ${tom === 'amber' ? 'bg-amber-50 border border-amber-200 text-amber-900' : tom === 'cinza' ? 'bg-gray-100 text-gray-800' : 'bg-mint text-primaryDark'}`}>
        <Ic className="h-4 w-4 flex-none mt-0.5" aria-hidden="true" /><div className="min-w-0 break-words">{children}</div>
    </div>
);

const COLUNAS = 'md:grid md:grid-cols-[minmax(0,1fr)_6.5rem_6.5rem_6rem] md:gap-3 md:items-center';

function Grupo({ g }) {
    const pecas = textoPecas(g.pecasPorProduto);
    return (
        <div className="rounded-xl border border-gray-200 overflow-hidden">
            <div className="px-3 py-2 bg-gray-50 border-b border-gray-200 flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="text-sm font-extrabold text-gray-900 break-words min-w-0">{g.peca != null ? g.peca : 'Direto no pacote'}</span>
                <span className="text-xs font-semibold text-gray-600">
                    {g.peca != null ? `quantidades para 1 peça${pecas ? ` · ${pecas} no pacote` : ''}` : 'quantidades por pacote'}
                </span>
            </div>
            <div className={`hidden px-3 py-1.5 text-[11px] font-bold uppercase tracking-wide text-gray-500 border-b border-gray-100 ${COLUNAS}`}>
                <span>Ingrediente</span><span className="text-right">Hoje</span><span className="text-right">Sugerido</span><span className="text-right">Diferença</span>
            </div>
            <ul className="divide-y divide-gray-100">
                {g.linhas.map((l) => {
                    const t = textosDaLinha(l);
                    return (
                        <li key={l.id} className={`px-3 py-2 text-sm ${COLUNAS}`}>
                            <div className="font-semibold text-gray-900 break-words min-w-0">
                                {l.nome}
                                {l.semPreco && <span className="ml-1.5 inline-flex px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-700">sem preço</span>}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 tabular-nums md:contents">
                                <span className="text-gray-600 md:text-right"><span className="md:hidden">hoje </span>{t.hoje}</span>
                                <span className={`md:text-right ${l.fixo ? 'text-gray-600 font-semibold' : 'text-gray-900 font-extrabold'}`}>
                                    <span className="md:hidden text-gray-500 font-normal">{l.fixo ? '· ' : '→ '}</span>{t.sugerido}
                                </span>
                                <span className="ml-auto md:ml-0 md:text-right text-red-700 font-semibold">{t.diferenca}</span>
                            </div>
                        </li>
                    );
                })}
            </ul>
            {g.peso && (
                <div className="px-3 py-2 bg-mint/50 text-xs font-bold text-primaryDark tabular-nums">
                    Peso por peça: {textoPeso(g.peso.hoje, g.peso.rotulo)} hoje → {textoPeso(g.peso.sugerido, g.peso.rotulo)} sugerido
                </div>
            )}
        </div>
    );
}

/** Frase quando a ficha de hoje não é o mesmo número do custo médio usado na margem. */
function diferencaDeCusto(custoHoje, custoPeriodo) {
    if (custoHoje == null || !temValor(custoPeriodo)) return null;
    const c = Number(custoPeriodo);
    if (Math.abs(custoHoje - c) < 0.01 - 1e-9) return null;
    return custoHoje > c
        ? `A receita de hoje custa ${fmtRS(custoHoje)}, mais que o custo médio das vendas do período (${fmtRS(c)}); como a redução é feita sobre a receita de hoje, pode haver corte mesmo com a régua toda no preço.`
        : `A receita de hoje custa ${fmtRS(custoHoje)}, menos que o custo médio das vendas do período (${fmtRS(c)}); como a redução é feita sobre a receita de hoje, ela fica menor do que o cartão “Na receita” sugere.`;
}

export default function ReceitaSugerida({ estado, bloqueada, receita, custoPeriodo }) {
    const { dados, erro, carregando, recarregar } = estado;
    const semPermissao = bloqueada || dados?.fichaBloqueada === true;
    // sem ficha (revenda): o painel fica como antes, sem a seção
    if (!semPermissao && dados && !dados.ficha) return null;
    const ficha = dados?.ficha || null;
    const avisos = receita ? avisosReceita(receita, ficha) : [];
    // só quando há redução: sem corte a mensagem já diz tudo
    const nota = receita?.status === 'ok' ? diferencaDeCusto(receita.custoHoje, custoPeriodo) : null;

    return (
        <section aria-label="Receita sugerida" className="space-y-3">
            <div className="flex items-center gap-2">
                <ChefHat className="h-4 w-4 text-primary flex-none" aria-hidden="true" />
                <h3 className="text-xs font-bold uppercase tracking-widest text-gray-600">Receita sugerida</h3>
            </div>

            {semPermissao ? (
                <Caixa tom="cinza" icon={Lock}>Peça acesso às Receitas do PCP para ver a receita.</Caixa>
            ) : carregando ? (
                <div className="flex items-center justify-center gap-2 text-gray-600 text-sm py-6"><Loader2 className="h-4 w-4 animate-spin" /> Carregando a ficha…</div>
            ) : erro ? (
                <div className="flex flex-col items-center text-center gap-3 py-4">
                    <p className="text-sm text-gray-700">{erro}</p>
                    <button type="button" onClick={recarregar} className="inline-flex items-center gap-1.5 px-5 py-2.5 min-h-[44px] bg-white border border-primary text-primary hover:bg-mint/40 rounded-full text-sm font-semibold">
                        <RefreshCw className="h-4 w-4" /> Tentar de novo
                    </button>
                </div>
            ) : receita && (
                <>
                    {receita.status === 'peca_fora_de_un' && receita.pecasForaDeUn.map((p) => <Caixa key={p.nome}>{mensagemPecaForaDeUn(p)}</Caixa>)}
                    {receita.status === 'sem_dado' && <Caixa>Não deu para montar a receita sugerida: falta o custo da ficha ou a ficha está sem ingredientes.</Caixa>}
                    {receita.status === 'sem_corte' && (
                        <Caixa tom="mint" icon={Check}>
                            A ficha de hoje ({fmtRS(receita.custoHoje)}) já custa {receita.custoHoje < receita.custoIdeal - 0.005 ? 'menos que o ideal' : 'o ideal'} ({fmtRS(receita.custoIdeal)}) neste ponto da régua. Não precisa reduzir nenhum ingrediente.
                        </Caixa>
                    )}
                    {receita.status === 'inviavel' && <Caixa>Só cortando a receita não dá; leve a régua para o preço.</Caixa>}
                    {receita.status === 'ok' && <p className="text-base font-extrabold text-gray-900 leading-snug">{fraseCorte(receita)}</p>}
                    {nota && <p className="text-xs text-gray-600">{nota}</p>}
                    {avisos.map((a) => <Caixa key={a.id}>{a.texto}</Caixa>)}
                    {receita.status === 'ok' && receita.grupos.map((g) => <Grupo key={g.id} g={g} />)}
                </>
            )}
        </section>
    );
}
