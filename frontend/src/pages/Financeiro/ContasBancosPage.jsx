import React, { useEffect, useMemo, useState, useCallback } from 'react';
import financeiroGerencialService from '../../services/financeiroGerencialService';
import { Landmark, Loader2, RefreshCw, ArrowDownLeft, ArrowUpRight, X, ChevronRight, ChevronDown, ArrowLeftRight, Trash2, SlidersHorizontal, Plus, Pencil, FileText } from 'lucide-react';
import SelectBusca from '../../components/SelectBusca';
import toast from 'react-hot-toast';
import CampoNumero from '../../components/CampoNumero';
import { useAuth } from '../../contexts/AuthContext';
import contaFinanceiraService from '../../services/contaFinanceiraService';
import ContaFinanceiraModal from './ContaFinanceiraModal';
import RelatorioContaSocioModal from './RelatorioContaSocioModal';
import { rotuloTipoUso } from './contaFinanceiraTipos';

// ── Helpers ──
const fmt = (v) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const hojeYMD = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const somaDiasYMD = (ymd, n) => {
    const d = new Date(`${ymd}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};
const fimDoMes = (ym) => {
    const [a, m] = ym.split('-').map(Number);
    const prox = m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, '0')}`;
    return somaDiasYMD(`${prox}-01`, -1);
};
const dataCurta = (iso) => {
    if (!iso) return '—';
    const s = new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    return `${s.slice(8)}/${s.slice(5, 7)}/${s.slice(2, 4)}`;
};

const periodos = () => {
    const hoje = hojeYMD();
    const mes = hoje.slice(0, 7);
    const ano = hoje.slice(0, 4);
    return [
        { key: 'MES', label: 'Este mês', de: `${mes}-01`, ate: fimDoMes(mes) },
        { key: 'ULT30', label: 'Últimos 30 dias', de: somaDiasYMD(hoje, -29), ate: hoje },
        { key: 'ULT90', label: 'Últimos 90 dias', de: somaDiasYMD(hoje, -89), ate: hoje },
        { key: 'ANO', label: 'Este ano', de: `${ano}-01-01`, ate: `${ano}-12-31` }
    ];
};

const KpiCard = ({ titulo, valor, cor = 'text-gray-900', sub }) => (
    <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4">
        <div className="text-xs font-semibold text-gray-500 uppercase tracking-wide">{titulo}</div>
        <div className={`text-lg md:text-2xl font-bold mt-1 ${cor}`}>{valor}</div>
        {sub && <div className="text-xs mt-0.5 text-gray-400">{sub}</div>}
    </div>
);

const BadgeAtiva = ({ ativo }) => (
    ativo
        ? <span className="px-2 py-1 text-xs font-semibold rounded-full bg-green-100 text-green-800">Ativa</span>
        : <span className="px-2 py-1 text-xs font-semibold rounded-full bg-red-100 text-red-700">Inativa</span>
);

const SeloSocio = () => (
    <span className="px-2 py-1 text-xs font-semibold rounded-full bg-purple-100 text-purple-700 whitespace-nowrap">Conta do sócio</span>
);

const ContasBancosPage = () => {
    const { user } = useAuth();
    // Mesma regra do backend: só admin cria/edita conta (permissoes.admin === true)
    const isAdmin = user?.permissoes?.admin === true;
    const opcoesPeriodo = useMemo(periodos, []);
    const [periodo, setPeriodo] = useState(opcoesPeriodo[0]);
    const [dados, setDados] = useState(null);
    const [loading, setLoading] = useState(false);

    // Contas cadastradas (todas, inclusive inativas) + modais de cadastro e do relatório do sócio
    const [contasCad, setContasCad] = useState([]);
    const [loadingCad, setLoadingCad] = useState(false);
    const [cadAberto, setCadAberto] = useState(true);
    const [modalConta, setModalConta] = useState(null); // null = fechado | { conta: null } = nova | { conta } = editar
    const [relatorioSocio, setRelatorioSocio] = useState(null); // { id, nome } da conta do sócio

    // Extrato (drill-down) da conta selecionada
    const [contaSel, setContaSel] = useState(null); // { id, nome }
    const [extrato, setExtrato] = useState(null);
    const [loadingExtrato, setLoadingExtrato] = useState(false);

    // Mover lançamento de conta / ajuste manual
    const [movendoKey, setMovendoKey] = useState(null); // `${origem}-${id}` do lançamento com o seletor aberto
    const [salvandoAcao, setSalvandoAcao] = useState(false);
    const [showAjuste, setShowAjuste] = useState(false);
    const [ajuste, setAjuste] = useState({ tipo: 'SAIDA', valor: '', data: hojeYMD(), descricao: '' });

    const carregar = useCallback(async (p) => {
        setLoading(true);
        try {
            const d = await financeiroGerencialService.porConta(p.de, p.ate);
            setDados(d);
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao carregar o resumo por conta');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { carregar(periodo); }, [periodo, carregar]);

    const carregarContasCad = useCallback(async () => {
        setLoadingCad(true);
        try {
            const lista = await contaFinanceiraService.listar();
            setContasCad(Array.isArray(lista) ? lista : []);
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao carregar as contas cadastradas');
        } finally {
            setLoadingCad(false);
        }
    }, []);

    useEffect(() => { carregarContasCad(); }, [carregarContasCad]);

    // Depois de criar/editar uma conta: recarrega a lista e os saldos do período atual
    const aoSalvarConta = useCallback(async () => {
        await Promise.all([carregarContasCad(), carregar(periodo)]);
    }, [carregarContasCad, carregar, periodo]);

    // O extrato só traz { id, nome }: o tipo vem de cruzar o id com a lista cadastrada
    const ehContaSocio = useCallback((id) => !!id && contasCad.some(c => c.id === id && c.tipoUso === 'CONTA_SOCIO'), [contasCad]);

    const abrirExtrato = useCallback(async (conta) => {
        setContaSel(conta);
        setExtrato(null);
        setMovendoKey(null);
        setShowAjuste(false);
        setAjuste({ tipo: 'SAIDA', valor: '', data: hojeYMD(), descricao: '' });
        setLoadingExtrato(true);
        try {
            const d = await financeiroGerencialService.extratoPorConta(conta.id, periodo.de, periodo.ate);
            setExtrato(d);
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao carregar o extrato');
            setContaSel(null);
        } finally {
            setLoadingExtrato(false);
        }
    }, [periodo]);

    // Recarrega o extrato aberto e o resumo da página (após mover/ajustar/excluir)
    const recarregarTudo = useCallback(async (conta) => {
        setLoadingExtrato(true);
        try {
            const [d] = await Promise.all([
                financeiroGerencialService.extratoPorConta(conta.id, periodo.de, periodo.ate),
                carregar(periodo)
            ]);
            setExtrato(d);
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao recarregar o extrato');
        } finally {
            setLoadingExtrato(false);
        }
    }, [periodo, carregar]);

    const moverLancamento = useCallback(async (lanc, novaContaId) => {
        const destinoAtual = contaSel?.id || 'sem';
        if (novaContaId === destinoAtual) { setMovendoKey(null); return; }
        setSalvandoAcao(true);
        try {
            await financeiroGerencialService.moverLancamentoBanco(lanc.origem, lanc.id, novaContaId);
            toast.success('Lançamento movido de conta!');
            setMovendoKey(null);
            await recarregarTudo(contaSel);
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao mover o lançamento');
        } finally {
            setSalvandoAcao(false);
        }
    }, [contaSel, recarregarTudo]);

    const salvarAjuste = useCallback(async () => {
        const valor = Number(String(ajuste.valor).replace(',', '.'));
        if (!Number.isFinite(valor) || valor <= 0) return toast.error('Informe um valor maior que zero.');
        if (!ajuste.descricao.trim()) return toast.error('Descreva o motivo do ajuste.');
        setSalvandoAcao(true);
        try {
            await financeiroGerencialService.criarAjusteSaldo({
                contaId: contaSel?.id || 'sem',
                tipo: ajuste.tipo,
                valor,
                data: ajuste.data,
                descricao: ajuste.descricao.trim()
            });
            toast.success('Ajuste registrado!');
            setShowAjuste(false);
            setAjuste({ tipo: 'SAIDA', valor: '', data: hojeYMD(), descricao: '' });
            await recarregarTudo(contaSel);
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao registrar o ajuste');
        } finally {
            setSalvandoAcao(false);
        }
    }, [ajuste, contaSel, recarregarTudo]);

    const excluirAjuste = useCallback(async (lanc) => {
        if (!window.confirm(`Excluir o ajuste "${lanc.descricao}" de R$ ${fmt(lanc.valor)}?`)) return;
        setSalvandoAcao(true);
        try {
            await financeiroGerencialService.excluirAjusteSaldo(lanc.id);
            toast.success('Ajuste excluído!');
            await recarregarTudo(contaSel);
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao excluir o ajuste');
        } finally {
            setSalvandoAcao(false);
        }
    }, [contaSel, recarregarTudo]);

    const contas = dados?.contas || [];
    const totais = dados?.totais;
    const contasCadastradas = dados?.contasCadastradas || [];

    return (
        <div className="max-w-full overflow-x-hidden -mx-4 sm:-mx-6 lg:-mx-8">
            {/* Topbar */}
            <div className="flex items-center justify-between p-3 md:p-6 bg-white border-b border-gray-200">
                <div className="flex items-center gap-2 min-w-0">
                    <div className="bg-amber-100 p-1.5 md:p-2 rounded-lg shrink-0">
                        <Landmark className="h-4 w-4 md:h-5 md:w-5 text-amber-600" />
                    </div>
                    <h1 className="text-base md:text-2xl font-bold text-gray-900 truncate">Saldos por Conta</h1>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                    <button
                        onClick={() => { carregar(periodo); carregarContasCad(); }}
                        disabled={loading}
                        aria-label="Atualizar"
                        className="px-3 py-1.5 min-h-[44px] md:min-h-0 md:px-4 md:py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-md text-xs md:text-sm font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                        <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> <span className="hidden sm:inline">Atualizar</span>
                    </button>
                    {isAdmin && (
                        <button
                            onClick={() => setModalConta({ conta: null })}
                            aria-label="Nova conta"
                            className="px-3 py-1.5 min-h-[44px] md:min-h-0 md:px-4 md:py-2 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm text-xs md:text-sm font-semibold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                        >
                            <Plus className="h-4 w-4" /> <span className="md:hidden">Nova</span><span className="hidden md:inline">Nova conta</span>
                        </button>
                    )}
                </div>
            </div>

            <div className="p-3 md:p-6 space-y-4">
                {/* Chips de período */}
                <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex gap-2 overflow-x-auto hide-scrollbar">
                        {opcoesPeriodo.map(p => (
                            <button
                                key={p.key}
                                onClick={() => setPeriodo(p)}
                                className={`shrink-0 px-3 py-1.5 min-h-[36px] rounded-full text-xs transition-colors ${
                                    periodo.key === p.key
                                        ? 'bg-primary text-white font-semibold'
                                        : 'bg-white border border-gray-300 text-gray-700 font-medium hover:bg-gray-50'
                                }`}
                            >
                                {p.label}
                            </button>
                        ))}
                    </div>
                </div>

                {/* KPIs */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <KpiCard titulo="Entradas" valor={`R$ ${fmt(totais?.entradas)}`} cor="text-green-700" sub="recebimentos no período" />
                    <KpiCard titulo="Saídas" valor={`R$ ${fmt(totais?.saidas)}`} cor="text-red-700" sub="pagamentos no período" />
                    <KpiCard
                        titulo="Transferências"
                        valor={`R$ ${fmt(Math.max(totais?.transfEntrada || 0, totais?.transfSaida || 0))}`}
                        cor="text-purple-700"
                        sub="entre contas da empresa"
                    />
                    <KpiCard
                        titulo="Resultado"
                        valor={`${Number(totais?.resultado) < 0 ? '−' : '+'} R$ ${fmt(Math.abs(totais?.resultado || 0))}`}
                        cor={Number(totais?.resultado) < 0 ? 'text-red-700' : 'text-green-700'}
                        sub="entradas − saídas ± transferências"
                    />
                </div>

                {loading && (
                    <div className="text-center text-gray-400 text-sm py-2 flex items-center justify-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin" /> Carregando…
                    </div>
                )}

                {!loading && contas.length === 0 && (
                    <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-8 text-center text-gray-500 text-sm">
                        Nenhuma movimentação por conta neste período.
                    </div>
                )}

                {/* Tabela desktop */}
                {contas.length > 0 && (
                    <div className="hidden md:block bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                        <div className="flex items-center gap-2 px-5 py-3.5 border-b border-gray-100">
                            <span className="text-xs font-bold uppercase tracking-widest text-gray-600">Por banco / caixa</span>
                        </div>
                        <div className="overflow-x-auto">
                            <table className="min-w-full divide-y divide-gray-200">
                                <thead className="bg-gray-50">
                                    <tr>
                                        <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Conta</th>
                                        <th className="px-5 py-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wide">Entradas</th>
                                        <th className="px-5 py-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wide">Saídas</th>
                                        <th className="px-5 py-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wide" title="Transferências entre contas da empresa (não é receita nem despesa)">Transf. ±</th>
                                        <th className="px-5 py-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wide">Resultado</th>
                                        <th className="px-5 py-3"></th>
                                    </tr>
                                </thead>
                                <tbody className="bg-white divide-y divide-gray-200 text-sm">
                                    {contas.map(c => (
                                        <tr key={c.id || 'sem'} className="hover:bg-gray-50 cursor-pointer" onClick={() => abrirExtrato({ id: c.id, nome: c.nome })}>
                                            <td className="px-5 py-3 text-gray-900 font-medium">
                                                {c.nome}
                                                {!c.id && <span className="ml-2 px-2 py-0.5 text-[10px] font-semibold rounded-full bg-gray-100 text-gray-600">sem banco</span>}
                                                <div className="text-xs text-gray-400 font-normal">{c.qtdEntradas + c.qtdSaidas} lançamento(s)</div>
                                            </td>
                                            <td className="px-5 py-3 text-right font-medium text-green-700">{c.entradas ? fmt(c.entradas) : <span className="text-gray-300 font-normal">—</span>}</td>
                                            <td className="px-5 py-3 text-right font-medium text-red-700">{c.saidas ? fmt(c.saidas) : <span className="text-gray-300 font-normal">—</span>}</td>
                                            <td className="px-5 py-3 text-right font-medium text-purple-700">
                                                {(c.transfEntrada || c.transfSaida)
                                                    ? `${(c.transfEntrada - c.transfSaida) < 0 ? '−' : '+'}${fmt(Math.abs(c.transfEntrada - c.transfSaida))}`
                                                    : <span className="text-gray-300 font-normal">—</span>}
                                            </td>
                                            <td className={`px-5 py-3 text-right font-semibold ${c.resultado < 0 ? 'text-red-700' : 'text-gray-900'}`}>
                                                {c.resultado < 0 ? '−' : '+'}{fmt(Math.abs(c.resultado))}
                                            </td>
                                            <td className="px-5 py-3 text-right text-gray-300"><ChevronRight className="h-4 w-4 inline" /></td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}

                {/* Cards mobile */}
                {contas.length > 0 && (
                    <div className="md:hidden space-y-3">
                        {contas.map(c => (
                            <button key={c.id || 'sem'} onClick={() => abrirExtrato({ id: c.id, nome: c.nome })} className="w-full text-left bg-white rounded-xl raio-proprio border border-gray-200 shadow-sm p-4 active:bg-gray-50">
                                <div className="flex items-center justify-between mb-2">
                                    <span className="font-semibold text-gray-900">{c.nome}{!c.id && <span className="ml-2 px-2 py-0.5 text-[10px] font-semibold rounded-full bg-gray-100 text-gray-600">sem banco</span>}</span>
                                    <ChevronRight className="h-4 w-4 text-gray-300" />
                                </div>
                                <div className="grid grid-cols-3 gap-2 text-sm">
                                    <div>
                                        <div className="text-xs text-gray-500">Entradas</div>
                                        <div className="font-medium text-green-700">{fmt(c.entradas)}</div>
                                    </div>
                                    <div>
                                        <div className="text-xs text-gray-500">Saídas</div>
                                        <div className="font-medium text-red-700">{fmt(c.saidas)}</div>
                                    </div>
                                    <div>
                                        <div className="text-xs text-gray-500">Resultado</div>
                                        <div className={`font-semibold ${c.resultado < 0 ? 'text-red-700' : 'text-gray-900'}`}>{c.resultado < 0 ? '−' : '+'}{fmt(Math.abs(c.resultado))}</div>
                                    </div>
                                </div>
                                {(c.transfEntrada > 0 || c.transfSaida > 0) && (
                                    <div className="mt-2 pt-2 border-t border-gray-100 text-sm flex items-center justify-between">
                                        <span className="text-xs text-gray-500">Transferências entre contas</span>
                                        <span className="font-semibold text-purple-700">
                                            {(c.transfEntrada - c.transfSaida) < 0 ? '−' : '+'}{fmt(Math.abs(c.transfEntrada - c.transfSaida))}
                                        </span>
                                    </div>
                                )}
                            </button>
                        ))}
                    </div>
                )}

                {/* Contas cadastradas (todas, inclusive inativas) */}
                <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                    <button
                        onClick={() => setCadAberto(v => !v)}
                        className="w-full flex items-center justify-between gap-2 px-4 md:px-5 py-3.5 min-h-[48px] text-left hover:bg-gray-50"
                        aria-expanded={cadAberto}
                    >
                        <span className="flex items-center gap-2 min-w-0">
                            <Landmark className="h-4 w-4 text-primary shrink-0" />
                            <span className="text-xs font-bold uppercase tracking-widest text-gray-600">Contas cadastradas</span>
                            <span className="text-xs text-gray-500">({contasCad.length})</span>
                        </span>
                        <ChevronDown className={`h-4 w-4 text-gray-400 shrink-0 transition-transform ${cadAberto ? 'rotate-180' : ''}`} />
                    </button>

                    {cadAberto && (
                        <div className="border-t border-gray-100">
                            {loadingCad && contasCad.length === 0 && (
                                <div className="text-center text-gray-500 text-sm py-6 flex items-center justify-center gap-2">
                                    <Loader2 className="h-4 w-4 animate-spin" /> Carregando…
                                </div>
                            )}
                            {!loadingCad && contasCad.length === 0 && (
                                <div className="text-center text-gray-500 text-sm py-6">Nenhuma conta cadastrada.</div>
                            )}

                            {contasCad.length > 0 && (
                                <>
                                    {/* Mobile: cards */}
                                    <div className="md:hidden divide-y divide-gray-100">
                                        {contasCad.map(c => (
                                            <div key={c.id} className="p-4">
                                                <div className="flex items-start justify-between gap-2">
                                                    <div className="min-w-0">
                                                        <div className="font-semibold text-gray-900 break-words">{c.nomeBanco || 'Sem nome'}</div>
                                                        <div className="text-xs text-gray-500 mt-0.5">{rotuloTipoUso(c.tipoUso)}</div>
                                                    </div>
                                                    <BadgeAtiva ativo={c.ativo} />
                                                </div>
                                                {c.tipoUso === 'CONTA_SOCIO' && (
                                                    <div className="mt-2"><SeloSocio /></div>
                                                )}
                                                {c.obs && <div className="text-xs text-gray-600 mt-2 break-words">{c.obs}</div>}
                                                {(c.tipoUso === 'CONTA_SOCIO' || isAdmin) && (
                                                    <div className="flex flex-wrap gap-2 mt-3">
                                                        {c.tipoUso === 'CONTA_SOCIO' && (
                                                            <button onClick={() => setRelatorioSocio({ id: c.id, nome: c.nomeBanco })}
                                                                className="px-3 py-2 min-h-[44px] bg-white border border-primary text-primary hover:bg-mint/40 rounded-full text-xs font-medium inline-flex items-center gap-1.5">
                                                                <FileText className="h-4 w-4" /> Relatório para a contabilidade
                                                            </button>
                                                        )}
                                                        {isAdmin && (
                                                            <button onClick={() => setModalConta({ conta: c })}
                                                                className="px-3 py-2 min-h-[44px] bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full text-xs font-medium inline-flex items-center gap-1.5">
                                                                <Pencil className="h-4 w-4" /> Editar
                                                            </button>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        ))}
                                    </div>

                                    {/* Desktop: tabela */}
                                    <div className="hidden md:block overflow-x-auto">
                                        <table className="min-w-full divide-y divide-gray-200">
                                            <thead className="bg-gray-50">
                                                <tr>
                                                    <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Conta</th>
                                                    <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Tipo</th>
                                                    <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Situação</th>
                                                    <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Observação</th>
                                                    <th className="px-5 py-3"></th>
                                                </tr>
                                            </thead>
                                            <tbody className="bg-white divide-y divide-gray-200 text-sm">
                                                {contasCad.map(c => (
                                                    <tr key={c.id} className="hover:bg-gray-50">
                                                        <td className="px-5 py-3 text-gray-900 font-medium">
                                                            {c.nomeBanco || 'Sem nome'}
                                                            {c.tipoUso === 'CONTA_SOCIO' && <span className="ml-2"><SeloSocio /></span>}
                                                        </td>
                                                        <td className="px-5 py-3 text-gray-600">{rotuloTipoUso(c.tipoUso)}</td>
                                                        <td className="px-5 py-3"><BadgeAtiva ativo={c.ativo} /></td>
                                                        <td className="px-5 py-3 text-gray-600 max-w-xs break-words">{c.obs || <span className="text-gray-300">—</span>}</td>
                                                        <td className="px-5 py-3 text-right whitespace-nowrap">
                                                            {c.tipoUso === 'CONTA_SOCIO' && (
                                                                <button onClick={() => setRelatorioSocio({ id: c.id, nome: c.nomeBanco })}
                                                                    className="px-3 py-1.5 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full text-xs font-medium inline-flex items-center gap-1.5 mr-2">
                                                                    <FileText className="h-3.5 w-3.5" /> Relatório
                                                                </button>
                                                            )}
                                                            {isAdmin && (
                                                                <button onClick={() => setModalConta({ conta: c })} title="Editar conta"
                                                                    className="p-2 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100 inline-flex">
                                                                    <Pencil className="h-4 w-4" />
                                                                </button>
                                                            )}
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                </>
                            )}
                        </div>
                    )}
                </div>

                <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 text-sm text-blue-900">
                    <span className="font-semibold">Como ler:</span>{' '}
                    <span className="font-semibold text-green-700">Entradas</span> = recebimentos,{' '}
                    <span className="font-semibold text-red-700">Saídas</span> = pagamentos e{' '}
                    <span className="font-semibold text-purple-700">Transf. ±</span> = transferências entre as contas da empresa
                    (marcadas na Conciliação Bancária — não são receita nem despesa), agrupados pela conta (banco/caixa) usada, no período.
                    Lançamentos antigos importados podem aparecer em <span className="font-semibold">“Não informado”</span>. Clique numa conta para ver o extrato — lá dá para <span className="font-semibold">mover um lançamento para a conta certa</span> (ícone de setas) e <span className="font-semibold">registrar ajuste manual de saldo</span>.
                </div>
            </div>

            {/* Modal de extrato */}
            {contaSel && (
                <div className="fixed inset-0 z-50 bg-black/40 flex items-end md:items-center justify-center p-0 md:p-4" onClick={() => setContaSel(null)}>
                    <div className="bg-white w-full md:max-w-2xl md:rounded-2xl rounded-t-2xl shadow-xl max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center justify-between gap-2 px-4 md:px-5 py-3.5 border-b border-gray-100">
                            <div className="min-w-0">
                                <div className="text-xs font-bold uppercase tracking-widest text-gray-500">Extrato · {periodo.label}</div>
                                <div className="text-base font-bold text-gray-900 truncate">{contaSel.nome}</div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                                <button
                                    onClick={() => setShowAjuste(v => !v)}
                                    className={`px-3 py-1.5 min-h-[36px] rounded-full text-xs font-medium border inline-flex items-center gap-1.5 ${
                                        showAjuste ? 'bg-mint/50 border-primary text-primaryDark' : 'bg-white border-primary text-primary hover:bg-mint/40'
                                    }`}
                                >
                                    <SlidersHorizontal className="h-3.5 w-3.5" /> Ajustar saldo
                                </button>
                                <button onClick={() => setContaSel(null)} className="p-1.5 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100">
                                    <X className="h-5 w-5" />
                                </button>
                            </div>
                        </div>

                        {ehContaSocio(contaSel.id) && (
                            <div className="px-4 md:px-5 py-2.5 border-b border-gray-100 bg-mint/20 flex items-center justify-between gap-2 flex-wrap">
                                <span className="text-xs text-gray-600">Conta do sócio: veja o que a contabilidade precisa.</span>
                                <button
                                    onClick={() => setRelatorioSocio({ id: contaSel.id, nome: contaSel.nome })}
                                    className="px-3 py-2 min-h-[44px] md:min-h-0 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full text-xs font-medium inline-flex items-center gap-1.5"
                                >
                                    <FileText className="h-4 w-4" /> Relatório para a contabilidade
                                </button>
                            </div>
                        )}

                        {/* Formulário de ajuste manual */}
                        {showAjuste && (
                            <div className="px-4 md:px-5 py-3 border-b border-gray-100 bg-gray-50 space-y-2">
                                <div className="text-xs font-bold uppercase tracking-widest text-gray-600">Ajuste manual em {contaSel.nome}</div>
                                <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                                    <div className="flex rounded-full border border-gray-300 bg-white overflow-hidden text-xs font-semibold">
                                        <button
                                            onClick={() => setAjuste(a => ({ ...a, tipo: 'ENTRADA' }))}
                                            className={`flex-1 px-2 py-2 min-h-[40px] ${ajuste.tipo === 'ENTRADA' ? 'bg-green-600 text-white' : 'text-gray-600'}`}
                                        >+ Entrada</button>
                                        <button
                                            onClick={() => setAjuste(a => ({ ...a, tipo: 'SAIDA' }))}
                                            className={`flex-1 px-2 py-2 min-h-[40px] ${ajuste.tipo === 'SAIDA' ? 'bg-red-600 text-white' : 'text-gray-600'}`}
                                        >− Saída</button>
                                    </div>
                                    <CampoNumero
 min="0.01" step="0.01" placeholder="Valor (R$)"
                                        value={ajuste.valor}
                                        onChange={e => setAjuste(a => ({ ...a, valor: e.target.value }))}
                                        className="w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                                    />
                                    <input
                                        type="date"
                                        value={ajuste.data}
                                        onChange={e => setAjuste(a => ({ ...a, data: e.target.value }))}
                                        className="w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                                    />
                                    <input
                                        type="text" placeholder="Motivo do ajuste"
                                        value={ajuste.descricao}
                                        onChange={e => setAjuste(a => ({ ...a, descricao: e.target.value }))}
                                        className="w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                                    />
                                </div>
                                <div className="flex items-center justify-end gap-2">
                                    <button onClick={() => setShowAjuste(false)} className="px-3 py-1.5 text-xs font-medium text-gray-600 hover:text-gray-800">Cancelar</button>
                                    <button
                                        onClick={salvarAjuste}
                                        disabled={salvandoAcao}
                                        className="px-4 py-2 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-xs disabled:opacity-50 inline-flex items-center gap-1.5"
                                    >
                                        {salvandoAcao && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Salvar ajuste
                                    </button>
                                </div>
                            </div>
                        )}

                        {extrato && (
                            <div className="grid grid-cols-3 gap-2 px-4 md:px-5 py-3 border-b border-gray-100 text-center">
                                <div><div className="text-[11px] text-gray-500 uppercase tracking-wide">Entradas</div><div className="font-bold text-green-700">{fmt(extrato.totalEntradas)}</div></div>
                                <div><div className="text-[11px] text-gray-500 uppercase tracking-wide">Saídas</div><div className="font-bold text-red-700">{fmt(extrato.totalSaidas)}</div></div>
                                <div><div className="text-[11px] text-gray-500 uppercase tracking-wide">Resultado</div><div className={`font-bold ${extrato.resultado < 0 ? 'text-red-700' : 'text-gray-900'}`}>{extrato.resultado < 0 ? '−' : '+'}{fmt(Math.abs(extrato.resultado))}</div></div>
                            </div>
                        )}

                        <div className="overflow-y-auto flex-1">
                            {loadingExtrato && (
                                <div className="text-center text-gray-400 text-sm py-10 flex items-center justify-center gap-2">
                                    <Loader2 className="h-4 w-4 animate-spin" /> Carregando extrato…
                                </div>
                            )}
                            {extrato && extrato.lancamentos.length === 0 && !loadingExtrato && (
                                <div className="text-center text-gray-500 text-sm py-10">Nenhum lançamento no período.</div>
                            )}
                            {extrato && extrato.lancamentos.length > 0 && (
                                <div className="divide-y divide-gray-100">
                                    {extrato.lancamentos.map((l) => {
                                        const key = `${l.origem}-${l.id}`;
                                        const ehAjuste = l.origem === 'AJUSTE';
                                        const ehTransf = l.origem === 'TRANSFERENCIA';
                                        return (
                                            <div key={key} className="px-4 md:px-5 py-3">
                                                <div className="flex items-center gap-3">
                                                    <div className={`shrink-0 h-8 w-8 rounded-full flex items-center justify-center ${ehTransf ? 'bg-purple-100 text-purple-700' : l.tipo === 'ENTRADA' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                                                        {ehTransf ? <ArrowLeftRight className="h-4 w-4" /> : l.tipo === 'ENTRADA' ? <ArrowDownLeft className="h-4 w-4" /> : <ArrowUpRight className="h-4 w-4" />}
                                                    </div>
                                                    <div className="min-w-0 flex-1">
                                                        <div className="text-sm font-medium text-gray-900 truncate">
                                                            {l.quem}
                                                            {ehAjuste && <span className="ml-2 px-2 py-0.5 text-[10px] font-semibold rounded-full bg-amber-100 text-amber-700">ajuste</span>}
                                                            {ehTransf && <span className="ml-2 px-2 py-0.5 text-[10px] font-semibold rounded-full bg-purple-100 text-purple-700">transferência</span>}
                                                        </div>
                                                        <div className="text-xs text-gray-500 truncate">{l.descricao}{l.formaPagamento ? ` · ${l.formaPagamento}` : ''}</div>
                                                    </div>
                                                    <div className="text-right shrink-0">
                                                        <div className={`text-sm font-semibold ${ehTransf ? 'text-purple-700' : l.tipo === 'ENTRADA' ? 'text-green-700' : 'text-red-700'}`}>
                                                            {l.tipo === 'ENTRADA' ? '+' : '−'} {fmt(l.valor)}
                                                        </div>
                                                        <div className="text-[11px] text-gray-400">{dataCurta(l.data)}</div>
                                                    </div>
                                                    <div className="flex items-center shrink-0 -mr-1">
                                                        {/* Transferência não se move de conta aqui — desfaz-se na Conciliação Bancária */}
                                                        {!ehTransf && (
                                                        <button
                                                            onClick={() => setMovendoKey(k => (k === key ? null : key))}
                                                            title="Mover para outra conta"
                                                            className={`p-2 rounded-full ${movendoKey === key ? 'text-primary bg-mint/50' : 'text-gray-400 hover:text-gray-600 hover:bg-gray-100'}`}
                                                        >
                                                            <ArrowLeftRight className="h-4 w-4" />
                                                        </button>
                                                        )}
                                                        {ehAjuste && (
                                                            <button
                                                                onClick={() => excluirAjuste(l)}
                                                                disabled={salvandoAcao}
                                                                title="Excluir ajuste"
                                                                className="p-2 rounded-full text-gray-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-50"
                                                            >
                                                                <Trash2 className="h-4 w-4" />
                                                            </button>
                                                        )}
                                                    </div>
                                                </div>
                                                {movendoKey === key && (
                                                    <div className="mt-2 flex items-center gap-2 pl-11">
                                                        <span className="text-xs text-gray-500 shrink-0">Mover para:</span>
                                                        <SelectBusca
                                                            value={contaSel.id || 'sem'}
                                                            onChange={e => moverLancamento(l, e.target.value)}
                                                            disabled={salvandoAcao}
                                                            className="flex-1"
                                                        >
                                                            <option value="sem">Não informado (sem banco)</option>
                                                            {contasCadastradas.map(c => (
                                                                <option key={c.id} value={c.id}>{c.nome}</option>
                                                            ))}
                                                        </SelectBusca>
                                                        {salvandoAcao && <Loader2 className="h-4 w-4 animate-spin text-gray-400 shrink-0" />}
                                                    </div>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}

            {modalConta && (
                <ContaFinanceiraModal
                    conta={modalConta.conta}
                    contas={contasCad}
                    onClose={() => setModalConta(null)}
                    onSalvo={aoSalvarConta}
                />
            )}

            {relatorioSocio && (
                <RelatorioContaSocioModal
                    conta={relatorioSocio}
                    periodo={periodo}
                    onClose={() => setRelatorioSocio(null)}
                />
            )}
        </div>
    );
};

export default ContasBancosPage;
