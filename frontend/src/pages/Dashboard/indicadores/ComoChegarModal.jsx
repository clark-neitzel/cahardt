import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Tag, ChefHat, PackageCheck, Info, AlertTriangle, Check, Printer } from 'lucide-react';
import { Chip } from './Bloco';
import { fmtNum, fmtPct, fmtRS, fmtRSk, fmtInt, temValor } from './formatos';
import { margemDe, temCaminho, caminhoConfiavel, ehFabricado, misturar, fichaJaNoIdeal, fichaDifere, MOTIVO_LONGO } from './margemAlvo';
import ReceitaSugerida, { useFichaMargem } from './ReceitaSugerida';
import { useAuth } from '../../../contexts/AuthContext';
import { calcularReceitaSugerida } from '../../../utils/receitaSugerida';
import { montarFolhaReceita } from '../../../utils/receitaSugeridaFolha';
import { imprimirNaPagina } from '../../../utils/imprimirNaPagina';

// Painel "Como chegar": a conta de hoje + a régua preço × custo + a receita sugerida. SÓ SIMULA — nada grava preço nem ficha.
// Os números vêm do servidor (`linha.margem`); aqui só a interpolação linear da régua (ver margemAlvo.js).
const ATALHOS = [[0, 'Só custo'], [25, '25% preço'], [50, 'Meio a meio'], [75, '75% preço'], [100, 'Só preço']];
const ceil2 = (v) => Math.ceil(v * 100 - 1e-6) / 100;
const sinalR = (v) => `${Number(v) > 0 ? '+' : Number(v) < 0 ? '−' : ''}${fmtNum(Math.abs(v))}`;
const sinalP = (v) => `${Number(v) > 0 ? '+' : Number(v) < 0 ? '−' : ''}${fmtNum(Math.abs(v), 1)}%`;
// diferença de até 1 centavo é arredondamento (ex.: custo −0,01 na ponta "Só preço"), não mudança real
const MUDANCA_MIN = 0.0105;
const pctAlvo = (a) => fmtPct(a, Number.isInteger(Number(a)) ? 0 : 1);

const Aviso = ({ tom = 'info', icon: Ic = Info, children }) => (
    <div className={`flex items-start gap-2 rounded-xl px-3 py-2.5 text-[13px] font-semibold ${tom === 'amber' ? 'bg-amber-50 border border-amber-200 text-amber-900' : 'bg-mint text-primaryDark'}`}>
        <Ic className="h-4 w-4 flex-none mt-0.5" aria-hidden="true" /><div className="min-w-0">{children}</div>
    </div>
);

const Celula = ({ rot, children, dest }) => (
    <div className={`rounded-xl px-3 py-2.5 min-w-0 ${dest ? 'bg-red-50' : 'bg-gray-50'}`}>
        <dt className="text-[11px] font-semibold text-gray-600">{rot}</dt>
        <dd className={`mt-0.5 text-base md:text-[17px] font-extrabold tabular-nums break-words ${dest ? 'text-red-700' : 'text-gray-900'}`}>{children}</dd>
    </div>
);

export default function ComoChegarModal({ linha, onFechar }) {
    const m = margemDe(linha);
    const fabricado = ehFabricado(linha);
    const [mix, setMix] = useState(50); // só na tela — não é salvo
    const fecharRef = useRef(onFechar);
    fecharRef.current = onFechar;

    useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape') fecharRef.current(); };
        document.addEventListener('keydown', onKey);
        const prev = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
    }, []);

    const P = temValor(linha.precoMedio) ? Number(linha.precoMedio) : null;
    const C = temValor(linha.custoVariavelUn) ? Number(linha.custoVariavelUn) : null;
    const caminho = temCaminho(m);
    const confiavel = caminhoConfiavel(m); // custo incompleto: preço/custo sugeridos NÃO são números confiáveis
    const abaixo = m?.status === 'abaixo';
    const alvo = temValor(m?.alvoPct) ? Number(m.alvoPct) : null;
    const tau = temValor(m?.tau) ? Number(m.tau) : null;
    const delta = temValor(m?.delta) ? Number(m.delta) : null;

    const pt = useMemo(() => (confiavel && abaixo ? misturar(linha, fabricado ? mix / 100 : 1) : null), [linha, confiavel, abaixo, fabricado, mix]);
    const soCusto = useMemo(() => (confiavel && abaixo ? misturar(linha, 0) : null), [linha, confiavel, abaixo]);

    // Receita sugerida: só para produto fabricado com caminho; mesma expressão de permissão do servidor.
    const { user } = useAuth();
    const podeVerReceita = !!user?.permissoes?.admin || !!user?.permissoes?.pcp?.receitas;
    const mostrarReceita = abaixo && fabricado && !!pt;
    const fichaEstado = useFichaMargem(linha.produtoId, mostrarReceita && podeVerReceita);
    const ficha = fichaEstado.dados?.fichaBloqueada ? null : (fichaEstado.dados?.ficha || null);
    const receita = useMemo(() => (mostrarReceita && ficha ? calcularReceitaSugerida(ficha, pt.custoIdeal) : null), [mostrarReceita, ficha, pt]);
    const podeImprimir = receita?.status === 'ok';
    // síncrono no clique (o iOS bloqueia impressão fora do toque)
    const imprimir = () => {
        if (!podeImprimir || !receita.fecha) return;
        const { estilos, corpo } = montarFolhaReceita({ nome: linha.nome, receita, ficha });
        imprimirNaPagina(estilos, corpo);
    };

    const titulo = alvo != null ? `Como chegar em ${pctAlvo(alvo)} de margem` : 'Conta do produto';
    const chipStatus = !m ? null
        : m.status === 'abaixo' ? <Chip cls="bg-red-100 text-red-700">{temValor(m.diferencaAlvoPt) ? `faltam ${fmtNum(Math.abs(m.diferencaAlvoPt), 1)} pt` : 'abaixo do alvo'}</Chip>
            : m.status === 'no_alvo' ? <Chip cls="bg-green-100 text-green-800">no alvo</Chip>
                : m.status === 'sem_alvo' ? <Chip cls="bg-gray-100 text-gray-700">sem margem alvo</Chip>
                    : <Chip cls="bg-gray-100 text-gray-700">sem dado</Chip>;

    // tabela do preço de tabela: supõe o mesmo desconto médio ("tabela × P_s ÷ P")
    const tabelaHoje = temValor(m?.precoTabela) ? Number(m.precoTabela) : null;
    const tabelaSug = pt && tabelaHoje != null && P > 0 ? ceil2(tabelaHoje * (pt.preco / P)) : null;

    // O custo da conta é o CUSTO MÉDIO DAS VENDAS DO PERÍODO (`custoVariavelUn`) — não o da ficha de hoje.
    const rotCusto = fabricado ? 'Custo médio no período' : 'Custo médio de compra';
    const rotFichaHoje = fabricado ? 'Custo da ficha hoje' : 'Custo de compra hoje';
    const mostrarFicha = fichaDifere(linha);
    const noIdeal = fichaJaNoIdeal(linha);
    const ganho = (v, sufixo) => (temValor(v) ? `+ ${fmtRSk(v)} ${sufixo}` : `ganho ${sufixo}: —`);
    const rotCaminhoCusto = fabricado ? 'Na receita' : 'Custo máximo de compra';
    const conta = P != null && C != null && m && temValor(m.mcContribUn);

    return createPortal(
        <div className="fixed inset-0 z-[1000] flex items-end md:items-center justify-center" role="dialog" aria-modal="true" aria-label={titulo}>
            <div className="absolute inset-0 bg-black/40" onClick={onFechar} />
            <div className="relative bg-white w-full md:max-w-3xl rounded-t-2xl md:rounded-2xl shadow-xl border border-gray-200 max-h-[92vh] flex flex-col overflow-hidden">
                <div className="flex items-start justify-between gap-3 px-4 py-3.5 border-b border-gray-100 flex-none bg-white">
                    <div className="min-w-0">
                        <div className="text-xs font-bold uppercase tracking-widest text-gray-600">{titulo}</div>
                        <div className="flex flex-wrap items-center gap-2 mt-1">
                            <span className="font-bold text-gray-900 text-sm md:text-base">{linha.nome}</span>
                            {chipStatus}
                            {linha.classe === 'REVENDA' && <Chip cls="bg-purple-100 text-purple-700">revenda</Chip>}
                            {linha.classe === 'SEM_CLASSE' && <Chip cls="bg-gray-100 text-gray-700">sem ficha</Chip>}
                        </div>
                    </div>
                    <button type="button" onClick={onFechar} aria-label="Fechar" className="p-2.5 -m-1 min-w-[44px] min-h-[44px] flex items-center justify-center text-gray-600 hover:bg-gray-100 rounded-full flex-none">
                        <X className="h-5 w-5" />
                    </button>
                </div>

                <div className="flex-1 overflow-y-auto overflow-x-hidden p-4 space-y-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
                    {!m && <Aviso tom="amber" icon={AlertTriangle}>O servidor ainda não mandou a conta de margem deste produto. Atualize a página; se continuar, avise o suporte.</Aviso>}

                    {/* 1. Conta de hoje */}
                    {conta && (
                        <div>
                            <div className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-2">A conta de hoje, por unidade</div>
                            <dl className="grid grid-cols-2 md:grid-cols-5 gap-2">
                                <Celula rot="Preço médio">{fmtRS(P)}</Celula>
                                {tau != null && tau > 0 ? <Celula rot={`− Imposto (${fmtPct(tau * 100, 1)})`}>{fmtRS(P * tau)}</Celula> : <Celula rot="− Imposto">{fmtRS(0)}</Celula>}
                                {delta != null ? <Celula rot={`− Desp. variáveis (${fmtPct(delta * 100, 1)})`}>{fmtRS(P * delta)}</Celula> : <Celula rot="− Desp. variáveis">—</Celula>}
                                <Celula rot={`− ${rotCusto}`}>{fmtRS(C)}</Celula>
                                <Celula rot="= Margem hoje" dest={abaixo}>{fmtRS(m.mcContribUn)}{temValor(m.mcContribPct) && <span className="block text-xs font-bold">{fmtPct(m.mcContribPct)} da receita líquida</span>}</Celula>
                            </dl>
                            {mostrarFicha && (
                                <p className="text-xs text-gray-600 mt-2">{rotFichaHoje}: <b className="text-gray-900">{fmtRS(linha.custoFichaUn)}</b>. A conta acima usa o custo médio das vendas do período ({fmtRS(C)}).</p>
                            )}
                            {linha.custoFonte === 'FICHA_REF' && (
                                <div className="mt-2"><Aviso><span>Esta ficha é a de <b>referência</b> (outro produto × um fator). Mexer nela mexe nos dois produtos.</span></Aviso></div>
                            )}
                        </div>
                    )}
                    {!conta && m && (
                        <dl className="grid grid-cols-2 gap-2">
                            <Celula rot="Preço médio">{P != null ? fmtRS(P) : '—'}</Celula>
                            <Celula rot={rotCusto}>{C != null ? fmtRS(C) : '—'}</Celula>
                        </dl>
                    )}

                    {/* 2. Avisos de estado */}
                    {m?.status === 'sem_dado' && (
                        <Aviso tom="amber" icon={AlertTriangle}><b>Sem caminho para este produto.</b> {MOTIVO_LONGO[m.motivoSemDado] || 'Não há dado suficiente para calcular a margem.'}</Aviso>
                    )}
                    {m?.status === 'sem_alvo' && (
                        <Aviso tom="amber" icon={AlertTriangle}><b>A margem alvo ainda não foi definida.</b> Peça ao administrador para definir no topo da tela; depois o painel mostra o caminho até ela.</Aviso>
                    )}
                    {m?.status === 'no_alvo' && alvo != null && (
                        <Aviso icon={Check}>
                            {temValor(m.diferencaAlvoPt) && Math.abs(Number(m.diferencaAlvoPt)) >= 0.05
                                ? <>Este produto já está <b>{fmtNum(Math.abs(m.diferencaAlvoPt), 1)} pt acima</b> do alvo de {pctAlvo(alvo)}.</>
                                : <>Este produto já está <b>no alvo</b> de {pctAlvo(alvo)}.</>} Nada a ajustar.
                        </Aviso>
                    )}
                    {abaixo && m.custoIncompleto && (
                        <Aviso tom="amber" icon={AlertTriangle}><b>Custo incompleto — sem sugestão de preço ou custo.</b> {MOTIVO_LONGO.custo_incompleto} Com o custo errado, o preço e o custo ideal calculados não seriam confiáveis: acerte o custo primeiro.</Aviso>
                    )}
                    {abaixo && !caminho && !m.custoIncompleto && (
                        <Aviso tom="amber" icon={AlertTriangle}><b>Alvo inviável com as despesas de hoje.</b> Com o imposto e as despesas variáveis atuais, sobra menos de 5% do preço para o custo — nenhum preço resolve. Reveja o alvo ou as despesas variáveis.</Aviso>
                    )}
                    {abaixo && confiavel && noIdeal && (
                        <Aviso tom="amber" icon={AlertTriangle}><b>{fabricado ? 'A ficha de hoje' : 'A compra de hoje'} ({fmtRS(linha.custoFichaUn)}) já está no custo ideal ({fmtRS(m.custoIdeal)}).</b> A margem do período ficou abaixo do alvo porque as vendas saíram com custo mais alto ({fmtRS(C)} em média).{linha.fichaDesatualizada && <> Atenção: a ficha pode estar desatualizada (o custo dela difere mais de 5% do custo médio gravado — confira se algum insumo está sem preço recente), então esse custo de hoje pode não ser o real.</>}</Aviso>
                    )}
                    {abaixo && confiavel && linha.classe === 'SEM_CLASSE' && (
                        <Aviso><b>Produto sem ficha técnica.</b> Mostro só o preço e o custo máximo de compra para negociar.</Aviso>
                    )}
                    {abaixo && confiavel && linha.classe === 'REVENDA' && (
                        <Aviso icon={PackageCheck}><b>Produto de revenda não tem receita.</b> O outro caminho é negociar a compra: o custo máximo para fechar o alvo sem mexer no preço.</Aviso>
                    )}

                    {/* 3. Régua preço × custo */}
                    {abaixo && caminho && pt && (
                        <>
                            {fabricado && (
                                <div className="bg-secondary rounded-2xl p-3.5">
                                    <div className="text-sm font-extrabold text-gray-900">Quanto resolver no preço e quanto no custo da receita?</div>
                                    <input type="range" min={0} max={100} step={5} value={mix} onChange={(e) => setMix(Number(e.target.value))}
                                        aria-label="Divisão entre preço e custo da receita" aria-valuetext={`${mix}% no preço`}
                                        className="w-full accent-primary h-11 mt-1" />
                                    <div className="flex justify-between text-xs font-bold text-gray-600"><span>Tudo no custo</span><span>Tudo no preço</span></div>
                                    <div className="flex flex-wrap gap-1.5 mt-2.5">
                                        {ATALHOS.map(([v, t]) => (
                                            <button key={v} type="button" onClick={() => setMix(v)} aria-pressed={mix === v}
                                                className={`px-3 min-h-[44px] md:min-h-[36px] rounded-full text-xs font-bold border ${mix === v ? 'bg-primary border-primary text-white' : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'}`}>{t}</button>
                                        ))}
                                    </div>
                                </div>
                            )}

                            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                                <div className="rounded-2xl border border-gray-200 p-3.5 min-w-0">
                                    <div className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-widest text-gray-600"><Tag className="h-3.5 w-3.5" /> No preço</div>
                                    <div className="text-2xl font-extrabold text-gray-900 mt-1.5 tabular-nums">{fmtRS(pt.preco)}</div>
                                    <div className={`text-[13px] font-bold mt-0.5 ${pt.preco - P > MUDANCA_MIN ? 'text-green-700' : 'text-gray-600'}`}>
                                        {pt.preco - P > MUDANCA_MIN ? `${sinalR(pt.preco - P)} (${sinalP((pt.preco / P - 1) * 100)})` : 'sem mudança'}
                                    </div>
                                    <div className="text-xs text-gray-600 mt-1.5">hoje {fmtRS(P)}</div>
                                    {tabelaSug != null && pt.preco - P > MUDANCA_MIN && (
                                        <div className="text-xs text-gray-600 mt-1">Preço de tabela hoje {fmtRS(tabelaHoje)}{temValor(m.descontoMedioPct) && Number(m.descontoMedioPct) > 0 ? ` (desconto médio ${fmtPct(m.descontoMedioPct, 1)})` : ''} → sugerido <b className="text-gray-900">{fmtRS(tabelaSug)}</b></div>
                                    )}
                                </div>
                                <div className="rounded-2xl border border-gray-200 p-3.5 min-w-0">
                                    <div className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-widest text-gray-600"><ChefHat className="h-3.5 w-3.5" /> {rotCaminhoCusto}</div>
                                    <div className="text-2xl font-extrabold text-gray-900 mt-1.5 tabular-nums">{fmtRS(fabricado ? pt.custoIdeal : soCusto?.custoIdeal)}</div>
                                    {(() => {
                                        const alvoC = fabricado ? pt.custoIdeal : soCusto?.custoIdeal;
                                        const mudou = alvoC != null && C - alvoC > MUDANCA_MIN;
                                        return (
                                            <div className={`text-[13px] font-bold mt-0.5 ${mudou ? 'text-red-700' : 'text-gray-600'}`}>
                                                {mudou ? `${sinalR(alvoC - C)} (${sinalP((alvoC / C - 1) * 100)})` : 'sem mudança'}
                                            </div>
                                        );
                                    })()}
                                    <div className="text-xs text-gray-600 mt-1.5">custo médio no período {fmtRS(C)} · {fabricado ? 'este é o custo ideal da receita' : 'sem mexer no preço'}</div>
                                </div>
                                <div className="rounded-2xl bg-house text-white p-3.5 min-w-0">
                                    <div className="text-[11px] font-extrabold uppercase tracking-widest text-[#cba258]">Resultado</div>
                                    <div className="text-2xl font-extrabold mt-1.5 tabular-nums">{pctAlvo(alvo)} de margem</div>
                                    {fabricado ? (
                                        <div className="text-[13px] font-bold mt-0.5 text-[#9fe0c4]">{ganho(pt.ganhoPeriodo, 'no período')}</div>
                                    ) : (
                                        <div className="text-[13px] font-bold mt-0.5 text-[#9fe0c4]">{ganho(pt.ganhoPeriodo, 'só no preço')}{soCusto && temValor(soCusto.ganhoPeriodo) ? ` · + ${fmtRSk(soCusto.ganhoPeriodo)} só na compra` : ''}</div>
                                    )}
                                    <div className="text-xs text-white/80 mt-1.5">{Number(linha.quantidadeVendida) === 1 ? 'mantendo a 1 unidade vendida no período' : `mantendo as ${fmtInt(linha.quantidadeVendida)} unidades vendidas no período`}</div>
                                </div>
                            </div>

                            <p className="text-xs text-gray-600 leading-relaxed">
                                <b>Como a conta é feita:</b> as despesas variáveis (comissão, frete, boleto){delta != null ? ` — hoje ${fmtPct(delta * 100, 1)} do preço —` : ''} são tratadas como uma porcentagem do preço, como o cartão de margem lá em cima faz. Na prática a comissão sobe junto com o preço, mas frete e boleto por unidade não; por isso o preço necessário real fica um pouco <b>abaixo</b> do mostrado. É a conta conservadora. Esta tela só simula: nada é gravado no preço nem na ficha.
                            </p>
                        </>
                    )}

                    {mostrarReceita && (
                        <ReceitaSugerida estado={fichaEstado} bloqueada={!podeVerReceita} receita={receita} custoPeriodo={C} />
                    )}

                    {/* 4. Conta antiga (as colunas que saíram da tabela) */}
                    {(temValor(linha.markup) || temValor(linha.mcUn) || temValor(linha.mcPct) || temValor(linha.custoVariavelUn)) && (
                        <div className="rounded-xl border border-gray-200 p-3">
                            <div className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-2">Margem do produto (preço − custo)</div>
                            <dl className="grid grid-cols-2 md:grid-cols-4 gap-x-3 gap-y-2 text-xs">
                                <div><dt className="text-gray-600">Custo médio/un (período)</dt><dd className="font-bold text-gray-900 text-sm">{fmtRS(linha.custoVariavelUn)}</dd></div>
                                <div><dt className="text-gray-600">Margem/un (preço − custo)</dt><dd className="font-bold text-gray-900 text-sm">{fmtRS(linha.mcUn)}</dd></div>
                                <div><dt className="text-gray-600">Margem % (preço − custo)</dt><dd className="font-bold text-gray-900 text-sm">{fmtPct(linha.mcPct)}</dd></div>
                                <div><dt className="text-gray-600">Markup</dt><dd className="font-bold text-gray-900 text-sm">{temValor(linha.markup) ? `${fmtNum(linha.markup)}×` : '—'}</dd></div>
                            </dl>
                            <p className="text-[11px] text-gray-500 mt-2">Esta é a conta simples, sem imposto e sem despesas variáveis. A margem comparada com o alvo é a de cima (a mesma do cartão “Margem de contribuição”).</p>
                        </div>
                    )}
                </div>

                {podeImprimir && (
                    <div className="flex-none border-t border-gray-200 bg-white px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex flex-col md:flex-row md:items-center md:justify-end gap-1.5 md:gap-3">
                        {!receita.fecha && <span className="text-xs font-semibold text-amber-800 text-center">Impressão bloqueada: a conta não bate com a ficha.</span>}
                        <button type="button" onClick={imprimir} disabled={!receita.fecha}
                            className="w-full md:w-auto inline-flex items-center justify-center gap-2 px-5 min-h-[44px] rounded-full bg-primary hover:bg-primaryDark text-white text-sm font-semibold shadow-sm disabled:opacity-50 disabled:cursor-not-allowed">
                            <Printer className="h-4 w-4" /> Imprimir receita sugerida
                        </button>
                    </div>
                )}
            </div>
        </div>,
        document.body
    );
}
