import React, { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Gauge, Settings, Target, Scale, LineChart, PackageCheck, Factory, Siren, Users, Package, AlertTriangle, Landmark } from 'lucide-react';
import PageHeader from '../../components/PageHeader';
import FiltroPeriodo, { usePeriodoSalvo } from '../../components/FiltroPeriodo';
import SelectBusca from '../../components/SelectBusca';
import MultiSelect from '../../components/MultiSelect';
import EstadoVazio from '../../components/EstadoVazio';
import { useAuth } from '../../contexts/AuthContext';
import { useFiltrosSalvos } from '../../hooks/useFiltrosSalvos';
import toast from 'react-hot-toast';
import { useIndicador } from './indicadores/useIndicador';
import Bloco, { Chip } from './indicadores/Bloco';
import KpiCard from './indicadores/KpiCard';
import Cascata from './indicadores/Cascata';
import Equilibrio from './indicadores/Equilibrio';
import CurvaInsumos from './indicadores/CurvaInsumos';
import EntradasSemana from './indicadores/EntradasSemana';
import TabelaProdutos, { ORDENS_DONO, ORDENS_PROD, ORDEM_DONO_PADRAO, ordemDonoValida } from './indicadores/TabelaProdutos';
import ProducaoEstoque from './indicadores/ProducaoEstoque';
import Alertas, { contarAlertas } from './indicadores/Alertas';
import TabelaClientes from './indicadores/TabelaClientes';
import GuiaLeitura from './indicadores/GuiaLeitura';
import ConfigImpostoModal from './indicadores/ConfigImpostoModal';
import ResumoFrase from './indicadores/ResumoFrase';
import AlvoMargem from './indicadores/AlvoMargem';
import ComoChegarModal from './indicadores/ComoChegarModal';
import { blocoAlvo, margemDe, resumirAbaixo } from './indicadores/margemAlvo';
import MetasModal from './indicadores/MetasModal';
import { AJUDA } from './indicadores/guia';
import { fmtNum, fmtPct, fmtPctSinal, fmtRS, fmtRSk, temValor, MESES } from './indicadores/formatos';

// Tela "Indicadores de Gestão" (Etapa 2 do plano). Duas visões:
//  - Dono: tudo (cascata, equilíbrio, clientes, produtos com revenda marcada).
//  - Gerente de produção: FOCO em produção — só fabricados e insumos de receita, nada financeiro.
// O SERVIDOR decide o que entra em cada visão (?foco=producao); o front só escolhe o layout.
// Permissão: completo = Pode_Ver_Indicadores_Gestao (hasPermission já trata admin e booleano);
// produção-only = só Pode_Ver_Indicadores_Producao (visão fixa, sem alternância).

const sinal = (v, casas = 1) => (temValor(v) ? `${Number(v) > 0 ? '▲' : Number(v) < 0 ? '▼' : '='} ${fmtNum(Math.abs(v), casas)}` : null);
const tomMaisEBom = (v) => (!temValor(v) || Number(v) === 0 ? 'neutro' : Number(v) > 0 ? 'bom' : 'ruim');
const mesRot = (mes) => (typeof mes === 'string' && /^\d{4}-\d{2}/.test(mes) ? `${MESES[Number(mes.slice(5, 7)) - 1]}/${mes.slice(2, 4)}` : '');

// Curva do cartão "custo dos insumos" (visão produção): média por semana IGNORANDO semanas sem preço
// (null não vira 0). Só desenho — o número e o semáforo vêm do SERVIDOR (insumos.dados.kpi).
function sparkInsumos(ins) {
    const l = Array.isArray(ins?.insumos) ? ins.insumos : [];
    const n = Math.max(0, ...l.map((i) => (Array.isArray(i.indice) ? i.indice.length : 0)));
    const spark = [];
    for (let k = 0; k < n; k++) {
        const vs = l.map((i) => i.indice?.[k]).filter((v) => temValor(v)).map(Number);
        if (vs.length) spark.push(vs.reduce((a, b) => a + b, 0) / vs.length);
    }
    return spark;
}

export default function IndicadoresGestao() {
    const { user, hasPermission } = useAuth();
    const completo = hasPermission('Pode_Ver_Indicadores_Gestao');
    const soProducao = !completo && hasPermission('Pode_Ver_Indicadores_Producao');
    const ehAdmin = !!user?.permissoes?.admin;

    const [periodo, periodoCtl] = usePeriodoSalvo('indicadores-gestao');
    // statusMargem: 'abaixo' | 'no_alvo' | 'todos' — a escolha volta ao reabrir a tela (a margem alvo em si vem do servidor)
    const [filtros, setFiltros] = useFiltrosSalvos('indicadores-gestao', { visao: 'dono', ordemDono: ORDEM_DONO_PADRAO, ordemProd: 'quantidadeVendida', categorias: [], statusMargem: 'abaixo' });
    const [semanaOffset, setSemanaOffset] = useState(0); // navegação pontual, não persiste
    const [modalImposto, setModalImposto] = useState(false);
    const [modalMetas, setModalMetas] = useState(false);
    const [produtoAberto, setProdutoAberto] = useState(null); // produtoId do painel "Como chegar" (não persiste)
    const blocoProdutosRef = useRef(null);

    const visao = completo ? (filtros.visao === 'producao' ? 'producao' : 'dono') : 'producao';
    const dono = visao === 'dono';
    const foco = dono ? 'todos' : 'producao';
    const ordemSalva = dono ? filtros.ordemDono : filtros.ordemProd;
    const opcoesOrdem = dono ? ORDENS_DONO : ORDENS_PROD;

    const base = { de: periodo.de, ate: periodo.ate, foco };
    const pode = completo || soProducao;
    const resumo = useIndicador('resumo', base, pode && dono);
    const cascata = useIndicador('cascata', base, pode && dono);
    // equilíbrio é do MÊS: nunca de um mês futuro (ex.: "Este ano" termina em dezembro)
    const hoje = new Date(); const hojeIso = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, '0')}-${String(hoje.getDate()).padStart(2, '0')}`;
    const mesEq = (periodo.ate && periodo.ate < hojeIso ? periodo.ate : hojeIso).slice(0, 7);
    const equilibrio = useIndicador('equilibrio', { mes: mesEq }, pode && dono);
    const clientes = useIndicador('clientes', { ...base, limite: 6 }, pode && dono);
    const insumos = useIndicador('insumos-semanal', { foco, semanas: 8 }, pode);
    const entradas = useIndicador('entradas-semana', { foco, semanaOffset }, pode);
    const produtos = useIndicador('produtos', base, pode);
    const producao = useIndicador('producao', base, pode);
    const alertas = useIndicador('alertas', { ...base }, pode);

    const algumExemplo = [resumo, cascata, equilibrio, clientes, insumos, entradas, produtos, producao, alertas].some((r) => r.exemplo);
    const contagem = useMemo(() => contarAlertas(alertas.dados?.itens), [alertas.dados]);
    const sparkIns = useMemo(() => sparkInsumos(insumos.dados), [insumos.dados]);
    // Filtro por categoria do cadastro (multi-seleção, a escolha fica salva por usuário)
    const SEM_CAT = 'Sem categoria';
    const catsSel = Array.isArray(filtros.categorias) ? filtros.categorias : [];
    const linhasProdutos = produtos.dados?.linhas;
    const opcoesCategoria = useMemo(() => {
        const set = new Set(catsSel);
        (Array.isArray(linhasProdutos) ? linhasProdutos : []).forEach((l) => set.add(l.categoria || SEM_CAT));
        return [...set].sort((a, b) => a.localeCompare(b, 'pt-BR'));
    }, [linhasProdutos, catsSel]);
    const linhasFiltradas = useMemo(() => {
        const l = Array.isArray(linhasProdutos) ? linhasProdutos : [];
        return catsSel.length ? l.filter((x) => catsSel.includes(x.categoria || SEM_CAT)) : l;
    }, [linhasProdutos, catsSel]);

    // ---- margem alvo (servidor decide; o front tolera servidor antigo = sem `margem`/`margemAlvo`) ----
    const alvoBloco = blocoAlvo(produtos.dados);
    const temMargem = useMemo(() => linhasFiltradas.some((l) => margemDe(l)), [linhasFiltradas]);
    const alvoDefinido = dono && temMargem && alvoBloco?.definido === true;
    const statusEf = alvoDefinido ? (['abaixo', 'no_alvo', 'todos'].includes(filtros.statusMargem) ? filtros.statusMargem : 'abaixo') : 'todos';
    const contStatus = useMemo(() => {
        const c = { abaixo: 0, no_alvo: 0, todos: linhasFiltradas.length };
        linhasFiltradas.forEach((l) => { const st = margemDe(l)?.status; if (st === 'abaixo') c.abaixo++; else if (st === 'no_alvo') c.no_alvo++; });
        return c;
    }, [linhasFiltradas]);
    // faixa vermelha do bloco = a lista que a tela mostra (depois do filtro de categoria); a frase do topo é da empresa toda
    const abaixoFiltrado = useMemo(() => resumirAbaixo(linhasFiltradas), [linhasFiltradas]);
    const abaixoGlobal = useMemo(() => (Array.isArray(linhasProdutos) && linhasProdutos.some((l) => margemDe(l)) ? resumirAbaixo(linhasProdutos) : null), [linhasProdutos]);
    // "sem dado" nunca entra em Abaixo nem em No alvo: só aparece em Todos
    const linhasVisiveis = useMemo(() => (statusEf === 'todos' ? linhasFiltradas : linhasFiltradas.filter((l) => margemDe(l)?.status === statusEf)), [linhasFiltradas, statusEf]);
    const ordemAtual = !dono ? ordemSalva
        : (ordemDonoValida(ordemSalva) && (temMargem || !['faltaMargemPeriodo', 'mcContribPct'].includes(ordemSalva)) ? ordemSalva : (temMargem ? ORDEM_DONO_PADRAO : 'mcTotal'));
    const recarregarMargem = () => { resumo.recarregar(); produtos.recarregar(); alertas.recarregar(); };
    const abrirProduto = (produtoId) => {
        if ((produtos.dados?.linhas || []).some((l) => l.produtoId === produtoId)) setProdutoAberto(produtoId);
        else toast('Esse produto não aparece na lista deste período.');
    };
    const verAbaixo = () => {
        setFiltros((f) => ({ ...f, statusMargem: 'abaixo' }));
        setTimeout(() => blocoProdutosRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
    };

    if (!pode) {
        return <EstadoVazio icon={Gauge} titulo="Você não tem acesso aos Indicadores de Gestão" descricao="Peça ao administrador para liberar a permissão." />;
    }

    // ---------- KPIs ----------
    const kr = resumo.dados?.kpis;
    const sp = resumo.dados?.sparks || {};
    const sem = (s) => (s && s.status !== 'sem_dado' ? s : null);
    const insResumo = kr?.custoInsumos;
    const destaquesTxt = (lista) => (Array.isArray(lista) && lista.length ? lista.map((d) => `${d.nome} ${fmtPctSinal(d.variacaoPct, 0)}`).join(' · ') : null);
    const cartaoInsumos = (insResumo && dono)
        ? { variacaoPct: insResumo.variacaoPct, semanas: insResumo.semanas, semaforo: sem(insResumo.semaforo), spark: sp.custoInsumosIdx, destaque: destaquesTxt(insResumo.destaques) }
        : insumos.dados?.kpi ? { variacaoPct: insumos.dados.kpi.variacaoPct, semanas: insumos.dados.kpi.semanas, semaforo: sem(insumos.dados.kpi.semaforo), spark: sparkIns, destaque: destaquesTxt(insumos.dados.kpi.destaques) }
            : { variacaoPct: null, semanas: 8, semaforo: null, spark: null, destaque: null }; // sem compras (ou servidor antigo): cartão com "—", sem selo

    const cardInsumos = cartaoInsumos && (
        <KpiCard
            rotulo="Custo médio dos insumos" ajuda={AJUDA.custoInsumos} semaforo={cartaoInsumos.semaforo}
            valor={fmtPctSinal(cartaoInsumos.variacaoPct)} unidade={temValor(cartaoInsumos.variacaoPct) ? `em ${cartaoInsumos.semanas || 8} sem.` : null}
            detalhe={temValor(cartaoInsumos.variacaoPct) ? null : 'sem compras suficientes para comparar'}
            variacao={cartaoInsumos.destaque || null} tom={temValor(cartaoInsumos.variacaoPct) && cartaoInsumos.variacaoPct > 0 ? 'ruim' : 'bom'}
            spark={cartaoInsumos.spark}
        />
    );

    const fabricadosQtd = produtos.dados?.resumo?.qtdProdutos;
    const linhasProd = Array.isArray(produtos.dados?.linhas) ? produtos.dados.linhas : [];
    // só afirma "0 / no alvo" quando o dado chegou E tem conteúdo; senão "—" sem selo
    const produtosOk = !!produtos.dados && !produtos.erro && linhasProd.length > 0;
    const insumosLista = Array.isArray(insumos.dados?.insumos) ? insumos.dados.insumos : [];
    const insumosOk = !!insumos.dados && !insumos.erro && insumosLista.length > 0;
    const fichasAtencao = linhasProd.filter((l) => l.fichaDesatualizada || l.temCustoFaltando).length;
    const insAlta = insumosLista.filter((i) => Number(i.altasSeguidas) >= 3);

    const blocoKpisDono = (resumo.carregando && !resumo.dados) || resumo.erro ? (
        <Bloco titulo="Indicadores do período" icon={Gauge} estado={resumo}>{null}</Bloco>
    ) : kr ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <KpiCard rotulo="Receita líquida" ajuda={AJUDA.receitaLiquida} semaforo={sem(kr.receitaLiquida?.semaforo)}
                valor={fmtRSk(kr.receitaLiquida?.valor)} variacao={temValor(kr.receitaLiquida?.variacaoPct) ? `${sinal(kr.receitaLiquida.variacaoPct)}%` : null}
                tom={tomMaisEBom(kr.receitaLiquida?.variacaoPct)} variacaoRef="vs período anterior" detalhe={temValor(kr.receitaLiquida?.anterior) ? `antes ${fmtRSk(kr.receitaLiquida.anterior)}` : null} spark={sp.receitaLiquida} />
            <KpiCard rotulo="Margem de contribuição" ajuda={AJUDA.margemContribuicao} semaforo={sem(kr.margemContribuicao?.semaforo)}
                valor={fmtNum(kr.margemContribuicao?.pct, 1)} unidade="%" variacao={temValor(kr.margemContribuicao?.deltaPt) ? `${sinal(kr.margemContribuicao.deltaPt)} pt` : null}
                deltaMedia={kr.margemContribuicao?.deltaMedia3mPt} tom={tomMaisEBom(kr.margemContribuicao?.deltaPt)} variacaoRef="vs período anterior"
                detalhe={[fmtRSk(kr.margemContribuicao?.valor), temValor(kr.margemContribuicao?.pctAnterior) ? `antes ${fmtPct(kr.margemContribuicao.pctAnterior)}` : null].filter((x) => x && x !== '—').join(' · ')} spark={sp.mcPct} />
            <KpiCard rotulo="Resultado operacional" ajuda={AJUDA.resultadoOperacional} semaforo={sem(kr.resultadoOperacional?.semaforo)}
                valor={fmtNum(kr.resultadoOperacional?.pct, 1)} unidade="%" variacao={temValor(kr.resultadoOperacional?.deltaPt) ? `${sinal(kr.resultadoOperacional.deltaPt)} pt` : null}
                deltaMedia={kr.resultadoOperacional?.deltaMedia3mPt} tom={tomMaisEBom(kr.resultadoOperacional?.deltaPt)} variacaoRef="vs período anterior"
                detalhe={[fmtRSk(kr.resultadoOperacional?.valor), temValor(kr.resultadoOperacional?.pctAnterior) ? `antes ${fmtPct(kr.resultadoOperacional.pctAnterior)}` : null].filter((x) => x && x !== '—').join(' · ')} spark={sp.resultadoPct} />
            {cardInsumos || <div />}
        </div>
    ) : null;

    const blocoKpisProducao = ((insumos.carregando && !insumos.dados) || insumos.erro) ? (
        <Bloco titulo="Indicadores do período" icon={Gauge} estado={insumos}>{null}</Bloco>
    ) : (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {cardInsumos}
            <KpiCard rotulo="Insumos em alta" ajuda="Insumos com 3 ou mais altas de preço seguidas nas compras conferidas." valor={insumosOk ? String(insAlta.length) : '—'}
                semaforo={!insumosOk ? null : insAlta.length >= 2 ? { status: 'agir', palavra: 'agir' } : insAlta.length === 1 ? { status: 'atencao', palavra: 'atenção' } : { status: 'ok', palavra: 'no alvo' }}
                detalhe={!insumosOk ? 'sem compras para avaliar' : insAlta.length ? insAlta.slice(0, 2).map((i) => i.nome).join(' · ') : 'nenhum com 3 altas seguidas'} />
            <KpiCard rotulo="Produtos fabricados vendidos" valor={temValor(fabricadosQtd) ? String(fabricadosQtd) : '—'} detalhe="só produtos com ficha técnica" />
            <KpiCard rotulo="Fichas pedindo atenção" ajuda={AJUDA.custoFicha} valor={produtosOk ? String(fichasAtencao) : '—'}
                semaforo={!produtosOk ? null : fichasAtencao > 0 ? { status: 'atencao', palavra: 'atenção' } : { status: 'ok', palavra: 'no alvo' }}
                detalhe={!produtosOk ? 'sem produtos fabricados no período' : fichasAtencao > 0 ? 'desatualizada ou com custo faltando' : 'todas em dia'} />
        </div>
    );

    // ---------- faixa de avisos (dono) ----------
    const avisos = [];
    if (dono) {
        const vistos = new Set();
        [...(resumo.dados?.cobertura?.avisos || []), ...(cascata.dados?.cobertura?.avisos || [])].forEach((a) => {
            if (!a || vistos.has(a)) return;
            vistos.add(a);
            avisos.push({ k: `cob-${a}`, txt: a, link: /categoria/i.test(a) });
        });
    }

    const categoriaSelect = (
        <div className="w-full md:w-64">
            <MultiSelect options={opcoesCategoria} selected={catsSel} summary searchable summaryNoun="categoria"
                placeholder="Todas as categorias" onChange={(v) => setFiltros((f) => ({ ...f, categorias: v }))} />
        </div>
    );

    const ordemSelect = (
        <div className="w-56">
            <SelectBusca value={ordemAtual} onChange={(e) => setFiltros((f) => ({ ...f, [dono ? 'ordemDono' : 'ordemProd']: e.target.value }))} className="w-full h-11 md:h-auto">
                {opcoesOrdem.map((o) => <option key={o.v} value={o.v}>Ordenar: {o.t}</option>)}
            </SelectBusca>
        </div>
    );

    const segBtn = (ativo) => `px-4 min-h-[44px] rounded-full text-sm font-bold transition-colors ${ativo ? 'bg-primary text-white' : 'text-gray-600 hover:bg-white'}`;

    // ---------- bloco "Custo e margem por produto" ----------
    // [chave, nome completo, contagem, nome curto no celular] — em 320px o nome completo não cabe nos 3 botões
    const FILTROS_STATUS = [['abaixo', 'Abaixo do alvo', contStatus.abaixo, 'Abaixo'], ['no_alvo', 'No alvo', contStatus.no_alvo, 'No alvo'], ['todos', 'Todos', contStatus.todos, 'Todos']];
    const alvoTxt = alvoBloco && temValor(alvoBloco.alvoPct) ? fmtPct(alvoBloco.alvoPct, Number.isInteger(Number(alvoBloco.alvoPct)) ? 0 : 1) : null;
    const conc = alvoBloco?.conciliacao;
    const semCustoQtd = Number(alvoBloco?.resumo?.semDado?.motivos?.sem_custo) || 0;
    const semAlvoAviso = dono && temMargem && alvoBloco && alvoBloco.definido !== true;

    const vazioProdutos = dono && temMargem && statusEf !== 'todos' && linhasFiltradas.length > 0 ? (
        <EstadoVazio icon={Package}
            titulo={statusEf === 'abaixo' ? 'Nenhum produto abaixo da margem alvo' : 'Nenhum produto no alvo neste período'}
            descricao={statusEf === 'abaixo' ? 'Todos os produtos com dado suficiente estão no alvo ou acima dele.' : 'Nenhum produto com dado suficiente chegou na margem alvo.'}
            acao={{ label: `Ver todos (${contStatus.todos})`, onClick: () => setFiltros((f) => ({ ...f, statusMargem: 'todos' })) }} />
    ) : undefined;

    const toolbarDono = (
        <div className="flex flex-col md:flex-row md:flex-wrap md:items-center gap-2 px-4 md:px-5 py-3 border-b border-gray-100">
            {temMargem && (
                <div role="group" aria-label="Filtrar produtos pela margem alvo" className={`flex md:inline-flex md:self-start bg-gray-100 rounded-full p-0.5 max-w-full ${alvoDefinido ? '' : 'opacity-60'}`}>
                    {FILTROS_STATUS.map(([k, t, q, curto]) => {
                        const ativo = statusEf === k;
                        return (
                            <button key={k} type="button" aria-pressed={ativo} aria-label={`${t} (${q})`} disabled={!alvoDefinido && k !== 'todos'}
                                onClick={() => setFiltros((f) => ({ ...f, statusMargem: k }))}
                                className={`flex-auto md:flex-none min-w-0 px-1.5 md:px-3 min-h-[44px] md:min-h-[36px] rounded-full text-xs md:text-[13px] font-bold whitespace-nowrap disabled:cursor-not-allowed ${ativo ? 'bg-primary text-white' : 'text-gray-600 hover:bg-white'}`}>
                                <span className="md:hidden">{curto}</span><span className="hidden md:inline">{t}</span><span className="ml-1 opacity-80">{q}</span>
                            </button>
                        );
                    })}
                </div>
            )}
            <div className="md:ml-auto flex flex-col md:flex-row gap-2">{categoriaSelect}{ordemSelect}</div>
        </div>
    );

    const blocoProdutos = (
        <div ref={blocoProdutosRef} className="scroll-mt-4">
            <Bloco titulo={dono ? 'Custo e margem por produto' : 'Custo dos produtos fabricados'} icon={Package} estado={produtos} semPadding
                direita={dono ? <Chip cls="bg-gray-100 text-gray-700">custo-base = ficha técnica</Chip> : <><Chip cls="bg-gray-100 text-gray-700">custo-base = ficha técnica</Chip>{categoriaSelect}{ordemSelect}</>}>
                {dono && toolbarDono}
                {semAlvoAviso && (
                    <div className="flex items-start gap-2 px-4 md:px-5 py-3 bg-amber-50 border-b border-amber-200 text-amber-900 text-sm font-semibold">
                        <AlertTriangle className="h-4 w-4 flex-none mt-0.5" />
                        <span>{ehAdmin ? 'Defina a margem alvo (campo no topo da tela) para saber quais produtos estão abaixo dela.' : 'Ainda não há margem alvo definida — peça ao administrador. Enquanto isso, nenhum produto é classificado como abaixo ou no alvo.'}</span>
                    </div>
                )}
                {alvoDefinido && abaixoFiltrado.qtd > 0 && (
                    <div className="flex flex-wrap gap-x-4 gap-y-1 px-4 md:px-5 py-2.5 bg-red-50 border-b border-red-100 text-[13px] text-red-900">
                        <span><b>{abaixoFiltrado.qtd} {abaixoFiltrado.qtd === 1 ? 'produto está' : 'produtos estão'}</b> abaixo de {alvoTxt} de margem{catsSel.length ? ' (nas categorias escolhidas)' : ''}.</span>
                        {abaixoFiltrado.viaveis > 0 && abaixoFiltrado.faltaViavel > 0 && <span>Chegando no alvo{abaixoFiltrado.inviaveis > 0 ? (abaixoFiltrado.viaveis === 1 ? ', o 1 que tem caminho' : `, os ${abaixoFiltrado.viaveis} que têm caminho`) : ''}, a empresa ganha <b>{fmtRSk(abaixoFiltrado.faltaViavel)} a mais no período</b> com o mesmo volume.</span>}
                        {abaixoFiltrado.inviaveis > 0 && <span className="font-semibold">{abaixoFiltrado.inviaveis === 1 ? '1 tem' : `${abaixoFiltrado.inviaveis} têm`} alvo inviável com as despesas de hoje{abaixoFiltrado.viaveis === 0 ? ' — nenhum preço resolve; reveja o alvo ou as despesas variáveis' : ''}.</span>}
                    </div>
                )}
                <TabelaProdutos linhas={linhasVisiveis} completa={dono} ordem={ordemAtual} periodo={{ de: periodo.de, ate: periodo.ate }} onComoChegar={(l) => setProdutoAberto(l.produtoId)} vazio={vazioProdutos} />
                <div className="px-4 md:px-5 py-3 text-xs text-gray-600 border-t border-gray-100 space-y-1.5">
                    {dono ? (
                        <>
                            <p><b>MC %</b> é a margem do produto na mesma régua do cartão de margem de contribuição (descontados imposto e despesas variáveis); o risco na barra é a margem alvo. <b>MC total</b> diz quem mais paga a empresa. <b>Para chegar no alvo</b> mostra os dois caminhos: subir o preço ou baixar o custo. Itens de <Chip cls="bg-purple-100 text-purple-700">revenda</Chip> usam custo de compra (CMV), não ficha (CPV); <Chip cls="bg-gray-100 text-gray-700">sem ficha</Chip> ainda precisa ser classificado.</p>
                            {conc && temValor(conc.somaProdutos) && temValor(conc.mcCartao) && (
                                <p>Soma da MC dos produtos <b>{fmtRS(conc.somaProdutos, 0)}</b> · cartão de margem de contribuição <b>{fmtRS(conc.mcCartao, 0)}</b>{temValor(conc.diferencaPct) ? ` (diferença de ${fmtPct(Math.abs(conc.diferencaPct), 1)})` : ''}. A diferença vem de devoluções, produtos inativos (ficam fora da lista) e vendas sem custo informado.{semCustoQtd > 0 ? ` ${semCustoQtd} ${semCustoQtd === 1 ? 'produto sem custo fica' : 'produtos sem custo ficam'} fora da conta.` : ''}</p>
                            )}
                        </>
                    ) : (
                        <p>Só produtos fabricados (com ficha técnica vigente). <b>Δ custo 4 sem.</b> mostra se o custo da ficha subiu nas últimas 4 semanas.</p>
                    )}
                </div>
            </Bloco>
        </div>
    );

    const blocoAlertas = (
        <Bloco className={dono ? 'lg:col-span-3' : ''} titulo="Onde agir primeiro" icon={Siren} estado={alertas}
            direita={<>{contagem.urgente > 0 && <Chip cls="bg-red-100 text-red-700">{contagem.urgente} urgente{contagem.urgente > 1 ? 's' : ''}</Chip>}{contagem.atencao > 0 && <Chip cls="bg-amber-100 text-amber-700">{contagem.atencao} atenção</Chip>}</>}>
            <Alertas itens={alertas.dados?.itens} onAbrirProduto={dono ? abrirProduto : undefined} />
        </Bloco>
    );
    const blocoMetaMes = (
        <Bloco className="lg:col-span-2 lg:self-start" titulo={`Meta do mês${equilibrio.dados?.mes ? ` — ${mesRot(equilibrio.dados.mes)}` : ''}`} icon={Scale} estado={equilibrio}>
            {equilibrio.dados && equilibrio.dados.pontoEquilibrio == null && !Number(equilibrio.dados.acumulado)
                ? <EstadoVazio icon={Scale} titulo="Sem dados para o ponto de equilíbrio" descricao="Faltam despesas fixas classificadas ou vendas no mês." />
                : <Equilibrio d={equilibrio.dados} />}
        </Bloco>
    );
    const blocoCascata = (
        <Bloco titulo="Custos e resultado — de onde o dinheiro vem e para onde vai" icon={Landmark} estado={cascata}
            direita={<><Chip cls="bg-gray-100 text-gray-700">R$ mil</Chip>
                {cascata.dados?.impostoOrigem && <Chip cls="bg-gray-100 text-gray-700">{cascata.dados.impostoOrigem === 'ALIQUOTA' ? 'imposto por alíquota' : 'imposto real pago'}</Chip>}
                {cascata.dados?.despesasProporcionais && <Chip cls="bg-gray-100 text-gray-700">despesas proporcionais aos dias</Chip>}</>}>
            {(cascata.dados?.linhas || []).some((l) => Number(l.valor) !== 0)
                ? <Cascata linhas={cascata.dados?.linhas} />
                : <EstadoVazio icon={Landmark} titulo="Sem vendas nem despesas neste período" descricao="Escolha outro período no filtro acima." />}
        </Bloco>
    );
    const blocoInsumos = (
        <Bloco titulo="Evolução do custo dos insumos — últimas 8 semanas" icon={LineChart} estado={insumos}
            direita={<><Chip>base 100 = 1ª semana</Chip><Chip cls="bg-gray-100 text-gray-700">R$ no detalhe</Chip></>}>
            {insumos.dados?.insumos?.length ? <CurvaInsumos d={insumos.dados} /> : <EstadoVazio icon={LineChart} titulo="Sem compras de insumos para mostrar" descricao="A curva aparece quando há entradas de mercadoria conferidas nas últimas semanas." />}
        </Bloco>
    );
    const blocoEntradas = (
        <Bloco titulo={semanaOffset === 0 ? 'Entradas desta semana' : 'Entradas da semana passada'} icon={PackageCheck} estado={entradas} semPadding
            direita={<div role="group" aria-label="Semana" className="inline-flex bg-gray-100 rounded-full p-0.5">
                <button type="button" aria-pressed={semanaOffset === 0} onClick={() => setSemanaOffset(0)} className={`px-3 min-h-[44px] md:min-h-[32px] rounded-full text-xs font-bold ${semanaOffset === 0 ? 'bg-primary text-white' : 'text-gray-600'}`}>Esta</button>
                <button type="button" aria-pressed={semanaOffset === -1} onClick={() => setSemanaOffset(-1)} className={`px-3 min-h-[44px] md:min-h-[32px] rounded-full text-xs font-bold ${semanaOffset === -1 ? 'bg-primary text-white' : 'text-gray-600'}`}>Passada</button>
            </div>}>
            <EntradasSemana d={entradas.dados} />
        </Bloco>
    );
    const blocoProducao = (
        <Bloco titulo="Produção e estoque" icon={Factory} estado={producao}>
            <ProducaoEstoque d={producao.dados} />
        </Bloco>
    );
    const blocoClientes = (
        <Bloco titulo="Clientes e pedidos — quem vende muito e deixa pouco" icon={Users} estado={clientes} semPadding direita={<Chip cls="bg-gray-100 text-gray-700">top 6 por receita</Chip>}>
            <TabelaClientes d={clientes.dados} />
        </Bloco>
    );

    const linhaAberta = produtoAberto ? (produtos.dados?.linhas || []).find((l) => l.produtoId === produtoAberto) : null;

    return (
        <div className="max-w-full overflow-x-hidden -mx-4 sm:-mx-6 lg:-mx-8">
            <PageHeader
                icon={Gauge} cor="red" titulo="Indicadores de Gestão"
                subtitulo={dono ? 'Estamos ganhando dinheiro? O custo está subindo? Onde agir primeiro?' : 'Custos de produção: insumos, fichas técnicas e entradas de mercadoria'}
                acoes={<>
                    {algumExemplo && <Chip cls="bg-gray-100 text-gray-700">dados de exemplo</Chip>}
                    {ehAdmin && (
                        <button type="button" onClick={() => setModalMetas(true)} aria-label="Metas dos indicadores" title="Metas dos indicadores"
                            className="w-11 h-11 flex items-center justify-center rounded-full border border-gray-200 text-gray-600 hover:bg-gray-100">
                            <Target className="h-4 w-4" />
                        </button>
                    )}
                    {ehAdmin && dono && (
                        <button type="button" onClick={() => setModalImposto(true)} aria-label="Configurar imposto sobre a venda" title="Imposto sobre a venda"
                            className="w-11 h-11 flex items-center justify-center rounded-full border border-gray-200 text-gray-600 hover:bg-gray-100">
                            <Settings className="h-4 w-4" />
                        </button>
                    )}
                </>}
            />

            <div className="px-3 md:px-6 pb-8 space-y-3 md:space-y-4">
                {/* Controles */}
                <div className="flex flex-col md:flex-row md:flex-wrap md:items-center gap-2">
                    {/* "Todo o período" fica de fora: o backend só calcula até 13 meses e o preset mandaria um intervalo vazio */}
                    <FiltroPeriodo periodo={periodo} controle={periodoCtl} ocultarPresets={['todo']} className="w-full md:w-auto" />
                    {completo && (
                        <div role="group" aria-label="Visão da tela" className="inline-flex self-start bg-gray-100 rounded-full p-1">
                            <button type="button" aria-pressed={dono} onClick={() => setFiltros((f) => ({ ...f, visao: 'dono' }))} className={segBtn(dono)}>Dono</button>
                            <button type="button" aria-pressed={!dono} onClick={() => setFiltros((f) => ({ ...f, visao: 'producao' }))} className={segBtn(!dono)}>Gerente de produção</button>
                        </div>
                    )}
                    {dono && <AlvoMargem margemAlvo={alvoBloco} ehAdmin={ehAdmin} onSalvo={recarregarMargem} />}
                </div>

                {!dono && (
                    <div className="flex items-start gap-2 bg-mint text-primaryDark text-xs font-semibold rounded-xl px-3 py-2.5">
                        <Factory className="h-4 w-4 flex-none mt-0.5" />
                        <span>Visão da gerente de produção: só produtos fabricados (com ficha técnica) e os insumos das receitas. Resultado financeiro, vendas por cliente e revenda não aparecem aqui.</span>
                    </div>
                )}

                {avisos.length > 0 && (
                    <div className="space-y-2">
                        {avisos.map((a) => (
                            <div key={a.k} className="flex items-start gap-2 bg-amber-50 border border-amber-200 text-amber-800 rounded-xl px-3 py-2.5 text-sm">
                                <AlertTriangle className="h-4 w-4 flex-none mt-0.5" />
                                <span className="flex-1">{a.txt}{a.link && <> <Link to="/financeiro/categorias-despesa" className="inline-flex items-center min-h-[44px] md:min-h-0 font-bold underline">Classificar agora</Link></>}</span>
                            </div>
                        ))}
                    </div>
                )}

                {dono && <ResumoFrase kpis={kr} margemAlvo={alvoBloco} abaixoInfo={abaixoGlobal} periodo={periodo} onVerAbaixo={verAbaixo} ehAdmin={ehAdmin} />}

                {dono ? blocoKpisDono : blocoKpisProducao}

                {dono ? (
                    <>
                        {/* Onde agir primeiro sobe para logo abaixo dos KPIs, ao lado da meta do mês */}
                        <div className="grid grid-cols-1 lg:grid-cols-5 gap-3 md:gap-4">{blocoAlertas}{blocoMetaMes}</div>
                        {blocoProdutos}
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 md:gap-4">{blocoCascata}{blocoInsumos}</div>
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 md:gap-4">{blocoEntradas}{blocoProducao}</div>
                        {blocoClientes}
                    </>
                ) : (
                    <>
                        <div className="grid grid-cols-1 lg:grid-cols-5 gap-3 md:gap-4">
                            <div className="lg:col-span-3 min-w-0 flex flex-col [&>section]:flex-1">{blocoInsumos}</div>
                            <div className="lg:col-span-2 min-w-0 flex flex-col [&>section]:flex-1">{blocoEntradas}</div>
                        </div>
                        {blocoProdutos}
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 md:gap-4">{blocoProducao}{blocoAlertas}</div>
                    </>
                )}

                <GuiaLeitura visao={visao} />
            </div>

            {modalMetas && <MetasModal visaoDono={dono} onFechar={() => setModalMetas(false)} onSalvou={() => { resumo.recarregar(); insumos.recarregar(); producao.recarregar(); alertas.recarregar(); produtos.recarregar(); }} />}
            {modalImposto && <ConfigImpostoModal onFechar={() => setModalImposto(false)} onSalvou={() => { resumo.recarregar(); cascata.recarregar(); equilibrio.recarregar(); clientes.recarregar(); produtos.recarregar(); alertas.recarregar(); }} />}
            {linhaAberta && dono && <ComoChegarModal linha={linhaAberta} onFechar={() => setProdutoAberto(null)} />}
        </div>
    );
}
