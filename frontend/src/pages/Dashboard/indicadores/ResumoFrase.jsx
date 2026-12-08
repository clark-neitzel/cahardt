import React from 'react';
import { ArrowRight } from 'lucide-react';
import { fmtNum, fmtPct, fmtRSk, fmtData, temValor } from './formatos';

// Faixa verde-escura do topo: o resultado do período em UMA frase (resultado, margem e distância ao alvo)
// + atalho para os produtos abaixo do alvo. Tudo vem do servidor; sem o campo, a parte some (nunca "undefined"/NaN).
const verde = 'text-[#9fe0c4]';

export default function ResumoFrase({ kpis, margemAlvo, abaixoInfo, periodo, onVerAbaixo, ehAdmin }) {
    const res = kpis?.resultadoOperacional;
    const mc = kpis?.margemContribuicao;
    if (!res && !mc) return null;

    const alvo = margemAlvo?.definido === true && temValor(margemAlvo.alvoPct) ? Number(margemAlvo.alvoPct)
        : (temValor(mc?.meta?.alvo) ? Number(mc.meta.alvo) : null);
    const mcPct = mc?.pct;
    const dif = alvo != null && temValor(mcPct) ? Number(mcPct) - alvo : null;

    const prejuizo = temValor(res?.valor) && Number(res.valor) < 0;
    const resultado = temValor(res?.valor)
        ? <span className={verde}>{prejuizo ? 'prejuízo de ' : ''}{fmtRSk(Math.abs(res.valor))}{prejuizo ? '' : ' de resultado'}{temValor(res.pct) ? ` (${fmtPct(res.pct)})` : ''}</span>
        : null;

    // `abaixoInfo` = soma sobre TODAS as linhas da tela (resumirAbaixo); sem ela cai no resumo do servidor
    const abaixo = margemAlvo?.resumo?.abaixo;
    const qtdAbaixo = abaixoInfo ? abaixoInfo.qtd : (temValor(abaixo?.qtd) ? Number(abaixo.qtd) : 0);
    const inviaveis = abaixoInfo ? abaixoInfo.inviaveis : 0;
    const viaveis = qtdAbaixo - inviaveis;
    const falta = abaixoInfo ? abaixoInfo.faltaViavel : (temValor(abaixo?.faltaMargemPeriodo) ? Number(abaixo.faltaMargemPeriodo) : 0);
    // sem preço / sem custo / sem taxas: fora da conta. Custo incompleto que passaria do alvo: SEM classificação (só em "Todos"),
    // fora do "a recuperar"; a margem entra só na soma de conferência do rodapé. Já abaixo do alvo: continua "abaixo" (R$ real pode ser maior).
    const motivos = margemAlvo?.resumo?.semDado?.motivos || {};
    const n = (v) => (temValor(v) ? Number(v) : 0);
    const fora = n(motivos.sem_preco) + n(motivos.sem_custo) + n(motivos.sem_taxas);
    const semCusto = n(motivos.sem_custo);
    const incompleto = n(motivos.custo_incompleto);
    const abaixoIncompleto = abaixoInfo ? n(abaixoInfo.incompletos) : 0;
    const intervalo = periodo?.de && periodo?.ate ? `${fmtData(periodo.de)} – ${fmtData(periodo.ate)}` : '';

    const fatos = [];
    if (margemAlvo?.definido === true && qtdAbaixo > 0) {
        fatos.push(
            <button key="abaixo" type="button" onClick={onVerAbaixo}
                className="w-full flex items-center gap-3 text-left min-h-[44px] rounded-xl px-3 py-2 text-sm border border-[#cba258] bg-[#cba258]/15 hover:bg-[#cba258]/25 text-white">
                <b className="text-lg font-extrabold min-w-[2rem] tabular-nums">{qtdAbaixo}</b>
                <span className="flex-1">{qtdAbaixo === 1 ? 'produto abaixo da margem alvo' : 'produtos abaixo da margem alvo'} — ver o que fazer em cada um</span>
                <ArrowRight className="h-4 w-4 flex-none" />
            </button>
        );
        if (inviaveis > 0 && viaveis === 0) {
            // ninguém tem caminho: não promete R$
            fatos.push(
                <div key="inviavel" className="flex items-center gap-3 rounded-xl px-3 py-2 text-sm bg-white/10 min-h-[44px]">
                    <b className="text-lg font-extrabold min-w-[2rem] tabular-nums">{inviaveis}</b>
                    <span>{inviaveis === 1 ? 'tem alvo inviável' : 'têm alvo inviável'} com as despesas de hoje — nenhum preço resolve; reveja o alvo ou as despesas variáveis</span>
                </div>
            );
        } else if (falta > 0) {
            fatos.push(
                <div key="falta" className="flex items-center gap-3 rounded-xl px-3 py-2 text-sm bg-white/10 min-h-[44px]">
                    <b className="text-lg font-extrabold min-w-[2rem] flex-none tabular-nums whitespace-nowrap">{fmtRSk(falta)}</b>
                    <span>de margem a recuperar no período se {inviaveis > 0 ? (viaveis === 1 ? 'o 1 que tem caminho' : `os ${viaveis} que têm caminho`) : (viaveis === 1 ? 'ele' : 'todos')} {viaveis === 1 ? 'chegar' : 'chegarem'} no alvo{inviaveis > 0 ? ` (${inviaveis} ${inviaveis === 1 ? 'tem alvo inviável' : 'têm alvo inviável'} com as despesas de hoje)` : ''}</span>
                </div>
            );
        }
    } else if (margemAlvo?.definido === true && margemAlvo?.resumo) {
        fatos.push(
            <div key="ok" className="flex items-center gap-3 rounded-xl px-3 py-2 text-sm bg-white/10 min-h-[44px]">
                <span>Nenhum produto abaixo da margem alvo neste período.</span>
            </div>
        );
    }
    if (margemAlvo?.definido === true && (fora > 0 || incompleto > 0 || abaixoIncompleto > 0)) {
        fatos.push(
            <div key="semdado" className="rounded-xl px-3 py-2 text-xs bg-white/5 text-white/80">
                {fora > 0 && <>{fora} {fora === 1 ? 'produto sem' : 'produtos sem'} preço, custo ou taxas do período {fora === 1 ? 'fica' : 'ficam'} fora da conta{semCusto > 0 ? ` (${semCusto} sem custo)` : ''}. </>}
                {incompleto > 0 && <>{incompleto} {incompleto === 1 ? 'produto com custo incompleto fica' : 'produtos com custo incompleto ficam'} sem classificação (só {incompleto === 1 ? 'aparece' : 'aparecem'} em “Todos”) e fora do valor a recuperar: a margem mostrada pode estar acima da real. A margem {incompleto === 1 ? 'dele entra' : 'deles entra'} só na soma de conferência do rodapé. </>}
                {abaixoIncompleto > 0 && <>{abaixoIncompleto} {abaixoIncompleto === 1 ? 'já está abaixo do alvo, mesmo com custo incompleto: o valor a recuperar dele pode ser maior que o mostrado.' : 'já estão abaixo do alvo, mesmo com custo incompleto: o valor a recuperar deles pode ser maior que o mostrado.'}</>}
            </div>
        );
    }

    return (
        <section aria-label="Resumo do período" className="bg-house text-white rounded-2xl px-4 py-4 md:px-6 md:py-5 grid grid-cols-1 lg:grid-cols-[1.5fr_1fr] gap-3 lg:gap-6 items-center">
            <div className="min-w-0">
                <div className="text-[11px] font-extrabold tracking-[0.12em] uppercase text-[#cba258]">Resumo do período{intervalo ? ` · ${intervalo}` : ''}</div>
                <h2 className="mt-1.5 text-[17px] md:text-xl leading-snug font-extrabold">
                    {resultado ? <>A empresa fechou com {resultado}.</> : <>Resultado do período ainda sem dados.</>}
                    {temValor(mcPct) && (
                        <> A margem de contribuição ficou em {fmtPct(mcPct)}
                            {dif != null && Math.abs(dif) >= 0.05
                                ? <> — <span className={verde}>{fmtNum(Math.abs(dif), 1)} pt {dif < 0 ? 'abaixo' : 'acima'} do alvo de {fmtPct(alvo, Number.isInteger(alvo) ? 0 : 1)}</span></>
                                : dif != null ? <> — <span className={verde}>no alvo de {fmtPct(alvo, Number.isInteger(alvo) ? 0 : 1)}</span></> : ''}.
                        </>
                    )}
                    {alvo == null && margemAlvo && margemAlvo.definido !== true && <> <span className="text-white/80 font-semibold text-sm">{ehAdmin ? 'Defina a margem alvo (campo no topo) para ver quem está abaixo dela.' : 'Ainda não há margem alvo definida — peça ao administrador.'}</span></>}
                </h2>
            </div>
            {fatos.length > 0 && <div className="grid gap-2 min-w-0">{fatos}</div>}
        </section>
    );
}
