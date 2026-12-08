import React, { useMemo, useState } from 'react';
import { Chip, Selo } from './Bloco';
import { fmtNum, fmtPct, fmtInt, fmtRS, fmtRSk, temValor, SEMAFORO, PALAVRA_TENDENCIA } from './formatos';
import { margemDe, temCaminho, ehFabricado, fichaJaNoIdeal, fichaDifere, MOTIVO_CURTO } from './margemAlvo';
import EstadoVazio from '../../../components/EstadoVazio';
import { Package } from 'lucide-react';
import PorQueSituacao from './PorQueSituacao';
import CausasCusto from './CausasCusto';

// rótulo de apoio sob o nome — some quando só repete a palavra do selo ("no alvo" duas vezes)
const rotuloExtra = (l) => {
    const r = l.situacao?.rotulo;
    if (!r) return null;
    const pal = SEMAFORO[l.situacao.status]?.palavra;
    return String(r).trim().toLowerCase() === String(pal || '').toLowerCase() ? null : r;
};

// Selo "Tendência" (compara com o período anterior). Clicável quando o backend manda o detalhe do porquê.
const SeloTendencia = ({ l, onAbrir }) => {
    const palavra = PALAVRA_TENDENCIA[l.situacao.status] || PALAVRA_TENDENCIA.sem_dado;
    if (!l.situacao?.detalhe) return <Selo status={l.situacao.status} palavra={palavra} />;
    return (
        <button type="button" onClick={() => onAbrir(l)} title="Ver por quê" aria-label={`Ver por que a tendência de ${l.nome} é "${palavra}"`}
            className="inline-flex items-center min-h-[44px] -my-2 px-1 cursor-pointer rounded-full hover:opacity-80 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
            <Selo status={l.situacao.status} palavra={palavra} className="underline decoration-dotted underline-offset-2" />
        </button>
    );
};

const LIMITE = 12;

export const ORDENS_DONO = [
    { v: 'faltaMargemPeriodo', t: 'Falta para o alvo (R$)' }, { v: 'mcContribPct', t: 'MC % (menor primeiro)' }, { v: 'mcTotal', t: 'MC total' },
    { v: 'quantidadeVendida', t: 'Qtde vendida' }, { v: 'variacaoCusto4sPct', t: 'Δ custo 4 sem.' }, { v: 'nome', t: 'Nome' },
];
export const ORDENS_PROD = [
    { v: 'quantidadeVendida', t: 'Qtde vendida' }, { v: 'variacaoCusto4sPct', t: 'Δ custo 4 sem.' }, { v: 'custoFichaUn', t: 'Custo da ficha' }, { v: 'nome', t: 'Nome' },
];
export const ORDEM_DONO_PADRAO = 'faltaMargemPeriodo';
export const ordemDonoValida = (v) => ORDENS_DONO.some((o) => o.v === v);

// valor que a ordenação usa (o MESMO que a coluna mostra); ausente vai sempre para o fim
const VALOR_ORDEM = {
    faltaMargemPeriodo: (l) => margemDe(l)?.faltaMargemPeriodo,
    mcContribPct: (l) => margemDe(l)?.mcContribPct,
    // com `margem` no servidor, a coluna mostra `mcContribTotal` (nulo = "—" = vai para o FIM, não cai no `mcTotal` antigo);
    // `mcTotal` só vale em servidor antigo (sem o bloco `margem`)
    mcTotal: (l) => { const m = margemDe(l); return m ? m.mcContribTotal : l.mcTotal; },
};
const MENOR_PRIMEIRO = new Set(['mcContribPct']);

function ordenar(linhas, ordem) {
    const l = [...linhas];
    if (ordem === 'nome') return l.sort((a, b) => String(a.nome).localeCompare(String(b.nome), 'pt-BR'));
    const asc = MENOR_PRIMEIRO.has(ordem);
    const valor = VALOR_ORDEM[ordem] || ((x) => x[ordem]);
    return l.sort((a, b) => {
        const x = valor(a), y = valor(b);
        if (!temValor(x) && !temValor(y)) return 0;
        if (!temValor(x)) return 1;
        if (!temValor(y)) return -1;
        if (Number(x) === Number(y) && ordem === 'faltaMargemPeriodo') return Number(VALOR_ORDEM.mcTotal(b) ?? 0) - Number(VALOR_ORDEM.mcTotal(a) ?? 0); // empate: quem rende mais primeiro
        return asc ? x - y : y - x;
    });
}

const Delta = ({ v }) => {
    if (!temValor(v)) return <span className="text-gray-600">—</span>;
    const n = Number(v);
    return <span className={n > 3 ? 'font-bold text-red-700' : n < 0 ? 'font-bold text-green-700' : 'text-gray-700'}>{n > 0 ? '▲ ' : n < 0 ? '▼ ' : ''}{fmtNum(Math.abs(n), 1)}%</span>;
};

const Etiquetas = ({ l, completa }) => {
    const m = completa ? margemDe(l) : null;
    return (
        <>
            {l.classe === 'REVENDA' && <Chip cls="bg-purple-100 text-purple-700" className="ml-1.5">revenda</Chip>}
            {l.classe === 'SEM_CLASSE' && <Chip cls="bg-gray-100 text-gray-700" className="ml-1.5">sem ficha</Chip>}
            {l.custoFonte === 'FICHA_REF' && <Chip cls="bg-blue-100 text-blue-800" className="ml-1.5">ficha de referência</Chip>}
            {l.temCustoFaltando && <Chip cls="bg-red-100 text-red-700" className="ml-1.5">custo faltando</Chip>}
            {m?.custoIncompleto && !l.temCustoFaltando && <Chip cls="bg-amber-100 text-amber-700" className="ml-1.5">custo incompleto</Chip>}
            {l.fichaDesatualizada && <Chip cls="bg-amber-100 text-amber-700" className="ml-1.5">ficha desatualizada</Chip>}
        </>
    );
};

// Visão produção: custo e variação viram botão que abre o painel de insumos.
const BotaoCusto = ({ l, onAbrir, children }) => (
    <button type="button" onClick={() => onAbrir(l)} title="Ver insumos" aria-label={`Ver insumos de ${l.nome}`}
        className="inline-flex items-center justify-end min-h-[44px] -my-2 px-1 cursor-pointer rounded-full hover:opacity-80 underline decoration-dotted underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
        {children}
    </button>
);

const sinalR = (v) => `${Number(v) > 0 ? '+' : Number(v) < 0 ? '−' : ''}${fmtNum(Math.abs(v))}`;
const sinalP = (v) => `${Number(v) > 0 ? '+' : Number(v) < 0 ? '−' : ''}${fmtNum(Math.abs(v), 1)}%`;

// MC % com barra e risco do alvo. Linha vermelha/verde pela palavra do servidor (`margem.status`) — nunca só pela cor.
function MargemBarra({ l, escala }) {
    const m = margemDe(l);
    if (!m) return <span className="tabular-nums">{fmtPct(l.mcPct)}</span>;
    if (!temValor(m.mcContribPct)) return <span className="text-gray-600">—</span>;
    const v = Number(m.mcContribPct), abaixo = m.status === 'abaixo', alvo = temValor(m.alvoPct) ? Number(m.alvoPct) : null;
    const cor = m.status === 'abaixo' ? 'bg-red-500' : m.status === 'no_alvo' ? 'bg-green-600' : 'bg-gray-400';
    const pct = (x) => `${Math.min(100, Math.max(0, (x / escala) * 100))}%`;
    return (
        <div className="flex items-center gap-2 justify-start xl:justify-end">
            <div className="relative w-20 xl:w-[72px] h-3 flex-none" title={alvo != null ? `Alvo ${fmtPct(alvo, Number.isInteger(alvo) ? 0 : 1)}` : undefined}>
                <div className="absolute inset-x-0 top-1/2 -translate-y-1/2 h-2 rounded-full bg-gray-100 overflow-hidden"><i className={`block h-full rounded-full ${cor}`} style={{ width: pct(Math.max(0, v)) }} /></div>
                {alvo != null && <u className="absolute top-0 bottom-0 w-0.5 bg-gray-900 no-underline" style={{ left: pct(alvo) }} aria-hidden="true" />}
            </div>
            <b className={`tabular-nums min-w-[3rem] text-right ${abaixo ? 'text-red-700' : ''}`}>{fmtPct(v)}</b>
        </div>
    );
}

// Coluna "Para chegar no alvo": preço +R$/% → novo preço; receita/compra −R$/% → custo ideal.
function ParaChegar({ l }) {
    const m = margemDe(l);
    if (!m) return <span className="text-gray-600">—</span>;
    if (m.status === 'sem_dado') {
        return <Chip cls="bg-gray-100 text-gray-700">{MOTIVO_CURTO[m.motivoSemDado] || 'sem dado'}</Chip>;
    }
    if (m.status === 'sem_alvo') return <span className="text-xs text-gray-600">defina a margem alvo</span>;
    if (m.status === 'no_alvo') {
        // menos de 0,05 pt aparece como "0,0": diz só que está no alvo
        const folga = Math.abs(Number(m.diferencaAlvoPt));
        return <span className="inline-flex items-center gap-1 text-green-700 font-bold text-xs">✓ {folga >= 0.05 ? `folga de ${fmtNum(folga, 1)} pt` : 'no alvo'}</span>;
    }
    // abaixo
    if (m.custoIncompleto) return <span className="text-xs font-semibold text-amber-800">Custo incompleto — acerte o custo antes de ver o caminho</span>;
    if (!temCaminho(m)) return <span className="text-xs font-semibold text-amber-800">Alvo inviável com as despesas de hoje</span>;
    const dp = Number(m.precoNecessario) - Number(l.precoMedio);
    const dc = Number(m.custoIdeal) - Number(l.custoVariavelUn);
    const rotCusto = ehFabricado(l) ? 'Receita' : 'Compra';
    const linha = 'flex flex-wrap items-baseline gap-x-1.5 text-xs';
    const em = 'text-[10px] font-extrabold uppercase tracking-wider text-gray-600 w-14 flex-none';
    return (
        <div className="space-y-1">
            {fichaJaNoIdeal(l) && <AvisoFichaNoIdeal l={l} m={m} />}
            <div className={linha}><em className={`${em} not-italic`}>Preço</em>
                {temValor(l.precoMedio) && <b>{sinalR(dp)}</b>}
                {temValor(m.aumentoPrecoPct) && <span className="text-gray-600">({sinalP(m.aumentoPrecoPct)})</span>}
                <span className="text-gray-600">→ {fmtRS(m.precoNecessario)}</span></div>
            <div className={linha}><em className={`${em} not-italic`}>{rotCusto}</em>
                {temValor(l.custoVariavelUn) && <b>{sinalR(dc)}</b>}
                {temValor(m.reducaoCustoPct) && <span className="text-gray-600">({sinalP(-Number(m.reducaoCustoPct))})</span>}
                <span className="text-gray-600">→ {fmtRS(m.custoIdeal)}</span></div>
        </div>
    );
}

// Texto da "ficha de hoje" (fabricado) ou "compra de hoje" (revenda / sem ficha)
const rotHoje = (l) => (ehFabricado(l) ? 'ficha hoje' : 'compra hoje');
const rotHojeCap = (l) => (ehFabricado(l) ? 'A ficha de hoje' : 'A compra de hoje');

// Aviso da célula "Para chegar no alvo": o custo de HOJE já está no ideal, mas as vendas do período saíram mais caras
const AvisoFichaNoIdeal = ({ l, m }) => (
    <div className="rounded-lg bg-amber-50 border border-amber-200 text-amber-900 px-2 py-1.5 text-[11px] font-semibold leading-snug mb-1.5">
        {rotHojeCap(l)} ({fmtRS(l.custoFichaUn)}) já está no custo ideal ({fmtRS(m.custoIdeal)}); a margem ficou abaixo porque as vendas do período saíram com custo mais alto.
    </div>
);

const BotaoCaminho = ({ l, onAbrir, cheio }) => {
    const m = margemDe(l);
    if (!m || !onAbrir) return null;
    const abaixo = m.status === 'abaixo';
    return (
        <button type="button" onClick={() => onAbrir(l)} aria-label={`${abaixo ? 'Como chegar no alvo' : 'Ver a conta'} de ${l.nome}`}
            className={`${cheio ? 'w-full justify-center' : ''} inline-flex items-center px-4 min-h-[44px] md:min-h-[36px] rounded-full text-xs md:text-[13px] font-bold whitespace-nowrap ${abaixo ? 'bg-primary hover:bg-primaryDark text-white' : 'bg-white border border-primary text-primary hover:bg-mint/40'}`}>
            {abaixo ? 'Como chegar' : 'Ver conta'}
        </button>
    );
};

const classeLinha = (l) => (margemDe(l)?.status === 'abaixo');

export default function TabelaProdutos({ linhas, completa, ordem, periodo, onComoChegar, vazio }) {
    const [todos, setTodos] = useState(false);
    const [aberto, setAberto] = useState(null);
    const ord = useMemo(() => ordenar(Array.isArray(linhas) ? linhas : [], ordem), [linhas, ordem]);
    const vis = todos ? ord : ord.slice(0, LIMITE);
    // escala das barras: igual para todas as linhas (dá para comparar de longe) e sempre cabe o alvo
    const escala = useMemo(() => {
        const vs = ord.map((l) => margemDe(l)).filter(Boolean).flatMap((m) => [Number(m.mcContribPct), Number(m.alvoPct)]).filter(Number.isFinite);
        return Math.max(60, ...vs.map((v) => v * 1.15));
    }, [ord]);
    if (!ord.length) return vazio || <EstadoVazio icon={Package} titulo="Nenhum produto no período" descricao="Não há venda de produto com ficha neste período." />;

    const modal = aberto && (completa
        ? <PorQueSituacao linha={aberto} onFechar={() => setAberto(null)} />
        : <CausasCusto linha={aberto} periodo={periodo} onFechar={() => setAberto(null)} />);
    const rodape = ord.length > LIMITE && (
        <div className="p-3 border-t border-gray-100 text-center">
            <button type="button" onClick={() => setTodos((t) => !t)} className="px-5 py-2.5 min-h-[44px] bg-white border border-primary text-primary hover:bg-mint/40 rounded-full text-sm font-semibold">
                {todos ? 'Mostrar menos' : `Mostrar todos (${ord.length})`}
            </button>
        </div>
    );

    // ---------------- Visão produção: sem nenhum campo financeiro (igual a antes) ----------------
    if (!completa) {
        return (
            <div>
                <div className="md:hidden space-y-3 p-3">
                    {vis.map((l) => (
                        <div key={l.produtoId} className="rounded-xl border border-gray-200 p-3">
                            <div className="font-bold text-gray-900 text-sm min-w-0">{l.nome}<Etiquetas l={l} completa={false} /></div>
                            <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 mt-2 text-xs">
                                <div><dt className="text-gray-600">Qtde vendida</dt><dd className="font-bold text-gray-900">{fmtInt(l.quantidadeVendida)}</dd></div>
                                <div><dt className="text-gray-600">Custo ficha/un</dt><dd className="font-bold text-gray-900"><BotaoCusto l={l} onAbrir={setAberto}>{fmtNum(l.custoFichaUn)}</BotaoCusto></dd></div>
                                <div><dt className="text-gray-600">Δ custo 4 sem.</dt><dd className="font-bold"><BotaoCusto l={l} onAbrir={setAberto}><Delta v={l.variacaoCusto4sPct} /></BotaoCusto></dd></div>
                            </dl>
                        </div>
                    ))}
                </div>
                <div className="hidden md:block overflow-x-auto">
                    <table className="min-w-full divide-y divide-gray-200 text-sm">
                        <thead className="bg-gray-50">
                            <tr className="text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">
                                <th className="px-4 py-3">Produto</th><th className="px-3 py-3 text-right">Qtde vendida</th>
                                <th className="px-3 py-3 text-right">Custo ficha/un</th><th className="px-3 py-3 text-right">Δ custo 4 sem.</th>
                            </tr>
                        </thead>
                        <tbody className="bg-white divide-y divide-gray-100">
                            {vis.map((l) => (
                                <tr key={l.produtoId} className="hover:bg-gray-50">
                                    <td className="px-4 py-2.5 text-gray-900 font-bold">{l.nome}<Etiquetas l={l} completa={false} /></td>
                                    <td className="px-3 py-2.5 text-right tabular-nums">{fmtInt(l.quantidadeVendida)}</td>
                                    <td className="px-3 py-2.5 text-right tabular-nums font-bold"><BotaoCusto l={l} onAbrir={setAberto}>{fmtNum(l.custoFichaUn)}</BotaoCusto></td>
                                    <td className="px-3 py-2.5 text-right tabular-nums"><BotaoCusto l={l} onAbrir={setAberto}><Delta v={l.variacaoCusto4sPct} /></BotaoCusto></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                {modal}{rodape}
            </div>
        );
    }

    // ---------------- Visão Dono ----------------
    return (
        <div>
            {/* Celular / iPad (em pé ou deitado) / notebook pequeno: cards. A tabela de 9 colunas só cabe de 1280px para cima. */}
            <div className="xl:hidden grid grid-cols-1 md:grid-cols-2 gap-3 p-3">
                {vis.map((l) => {
                    const m = margemDe(l);
                    return (
                        <div key={l.produtoId} className={`rounded-xl border p-3 min-w-0 ${classeLinha(l) ? 'border-red-300 bg-red-50/60' : 'border-gray-200 bg-white'}`}>
                            <div className="min-w-0">
                                <div className="font-bold text-gray-900 text-sm">{l.nome}<Etiquetas l={l} completa /></div>
                                <div className="text-xs text-gray-600 mt-0.5">{[l.categoria, `${fmtInt(l.quantidadeVendida)} vendidos`].filter(Boolean).join(' · ')}</div>
                                {rotuloExtra(l) && <div className="text-xs text-gray-600">{rotuloExtra(l)}</div>}
                            </div>
                            <div className="mt-2.5"><div className="text-[11px] text-gray-600 mb-1">MC % · alvo{m && m.status === 'abaixo' ? ' · abaixo do alvo' : m && m.status === 'no_alvo' ? ' · no alvo' : ''}</div><MargemBarra l={l} escala={escala} /></div>
                            <dl className="grid grid-cols-2 gap-x-3 gap-y-2 mt-3 text-xs">
                                <div><dt className="text-gray-600">Preço médio</dt><dd className="font-bold text-gray-900">{fmtNum(l.precoMedio)}</dd></div>
                                <div><dt className="text-gray-600" title="Custo médio das vendas do período">Custo médio/un</dt><dd className="font-bold text-gray-900">{fmtNum(l.custoVariavelUn)}
                                    {fichaDifere(l) && <span className="block text-[11px] font-semibold text-gray-600">{rotHoje(l)} {fmtRS(l.custoFichaUn)}</span>}
                                    <span className="block text-[11px] font-semibold"><Delta v={l.variacaoCusto4sPct} /> <span className="text-gray-600">em 4 sem.</span></span></dd></div>
                                <div><dt className="text-gray-600">MC total</dt><dd className="font-bold text-gray-900">{fmtRSk(m ? m.mcContribTotal : l.mcTotal)}</dd></div>
                            </dl>
                            {m && (
                                <div className={`mt-3 rounded-xl px-3 py-2 ${m.status === 'abaixo' ? 'bg-white border border-dashed border-red-300' : ''}`}>
                                    {m.status !== 'no_alvo' && <div className="text-[11px] font-bold uppercase tracking-wider text-gray-600 mb-1">Para chegar no alvo</div>}
                                    <ParaChegar l={l} />
                                </div>
                            )}
                            <div className="flex items-center justify-between gap-2 mt-2.5">
                                <div className="text-[11px] text-gray-600 flex items-center gap-1.5">Tendência {l.situacao ? <SeloTendencia l={l} onAbrir={setAberto} /> : <span>—</span>}</div>
                            </div>
                            {m && <div className="mt-2"><BotaoCaminho l={l} onAbrir={onComoChegar} cheio /></div>}
                        </div>
                    );
                })}
            </div>

            {/* Computador: tabela */}
            <div className="hidden xl:block overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200 text-sm">
                    <thead className="bg-gray-50">
                        <tr className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                            <th className="pl-4 pr-2 py-3 text-left">Produto</th>
                            <th className="px-2 py-3 text-right">Qtde</th>
                            <th className="px-2 py-3 text-right">Preço médio</th>
                            <th className="px-2 py-3 text-right" title="Custo médio das vendas do período (é o custo que entra na margem)">Custo médio/un</th>
                            <th className="px-2 py-3 text-right">MC % · alvo</th>
                            <th className="px-2 py-3 text-right">MC total</th>
                            <th className="px-2 py-3 text-left">Para chegar no alvo</th>
                            <th className="px-2 py-3 text-left">Tendência</th>
                            <th scope="col" aria-label="Ação" className="pl-2 pr-4 py-3" />
                        </tr>
                    </thead>
                    <tbody className="bg-white divide-y divide-gray-100">
                        {vis.map((l) => {
                            const m = margemDe(l);
                            return (
                                <tr key={l.produtoId} className={classeLinha(l) ? 'bg-red-50/60 hover:bg-red-50' : 'hover:bg-gray-50'}>
                                    <td className="pl-4 pr-2 py-2.5 text-gray-900 font-bold min-w-[170px]">
                                        {l.nome}<Etiquetas l={l} completa />
                                        <span className="block text-xs font-semibold text-gray-600">{[l.categoria, rotuloExtra(l)].filter(Boolean).join(' · ')}</span>
                                    </td>
                                    <td className="px-2 py-2.5 text-right tabular-nums">{fmtInt(l.quantidadeVendida)}</td>
                                    <td className="px-2 py-2.5 text-right tabular-nums">{fmtNum(l.precoMedio)}</td>
                                    <td className="px-2 py-2.5 text-right tabular-nums"><b>{fmtNum(l.custoVariavelUn)}</b>
                                        {fichaDifere(l) && <span className="block text-[11px] text-gray-600 whitespace-nowrap">{rotHoje(l)} {fmtRS(l.custoFichaUn)}</span>}
                                        <span className="block text-xs"><Delta v={l.variacaoCusto4sPct} /> <span className="text-gray-600">em 4 sem.</span></span></td>
                                    <td className="px-2 py-2.5"><MargemBarra l={l} escala={escala} /></td>
                                    <td className="px-2 py-2.5 text-right tabular-nums font-bold whitespace-nowrap">{fmtRSk(m ? m.mcContribTotal : l.mcTotal)}</td>
                                    <td className="px-2 py-2.5 min-w-[200px]"><ParaChegar l={l} /></td>
                                    <td className="px-2 py-2.5">{l.situacao ? <SeloTendencia l={l} onAbrir={setAberto} /> : <span className="text-gray-600">—</span>}</td>
                                    <td className="pl-2 pr-4 py-2.5"><BotaoCaminho l={l} onAbrir={onComoChegar} /></td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
            {modal}{rodape}
        </div>
    );
}
