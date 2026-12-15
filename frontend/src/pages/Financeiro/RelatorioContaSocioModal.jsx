import React, { useEffect, useState } from 'react';
import { X, Loader2, Download, ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import toast from 'react-hot-toast';
import financeiroGerencialService from '../../services/financeiroGerencialService';

const fmt = (v) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dataCurta = (iso) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    const s = d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    return `${s.slice(8)}/${s.slice(5, 7)}/${s.slice(2, 4)}`;
};
const ymdBr = (ymd) => (ymd && ymd.length >= 10 ? `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}` : '');

const SALDO_TEXTO = {
    A_FAVOR_DO_SOCIO: 'a favor do sócio',
    A_FAVOR_DA_EMPRESA: 'a favor da empresa',
    ZERADO: 'zerado'
};
const SALDO_COR = {
    A_FAVOR_DO_SOCIO: 'text-amber-700',
    A_FAVOR_DA_EMPRESA: 'text-blue-700',
    ZERADO: 'text-gray-700'
};

const Kpi = ({ titulo, valor, cor = 'text-gray-900', sub }) => (
    <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-3 md:p-4">
        <div className="text-[11px] md:text-xs font-semibold text-gray-500 uppercase tracking-wide">{titulo}</div>
        <div className={`text-base md:text-xl font-bold mt-1 ${cor}`}>{valor}</div>
        {sub && <div className="text-xs mt-0.5 text-gray-500">{sub}</div>}
    </div>
);

const Secao = ({ titulo, qtd, children }) => (
    <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-4 md:px-5 py-3 border-b border-gray-100">
            <span className="text-xs font-bold uppercase tracking-widest text-gray-600">{titulo}</span>
            <span className="text-xs text-gray-500">{qtd} lançamento(s)</span>
        </div>
        {children}
    </div>
);

const BadgeNota = ({ d }) => {
    const anexada = d.notaStatus === 'ANEXADA' || (d.notaStatus == null && d.notaAnexada);
    return anexada
        ? <span className="px-2 py-1 text-xs font-semibold rounded-full bg-green-100 text-green-800 whitespace-nowrap">Nota anexada</span>
        : <span className="px-2 py-1 text-xs font-semibold rounded-full bg-amber-100 text-amber-700 whitespace-nowrap">Nota pendente</span>;
};

const BadgeSentido = ({ t }) => (
    t.sentido === 'ENTROU'
        ? <span className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold rounded-full bg-green-100 text-green-800"><ArrowDownLeft className="h-3 w-3" /> Entrou</span>
        : <span className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold rounded-full bg-red-100 text-red-700"><ArrowUpRight className="h-3 w-3" /> Saiu</span>
);

// Relatório da conta do sócio para a contabilidade, no período já escolhido na tela.
const RelatorioContaSocioModal = ({ conta, periodo, onClose }) => {
    const [rel, setRel] = useState(null);
    const [loading, setLoading] = useState(true);
    const [erro, setErro] = useState(null); // { semConta: bool, mensagem }
    const [baixando, setBaixando] = useState(false);

    useEffect(() => {
        let cancelado = false;
        setLoading(true);
        setErro(null);
        setRel(null);
        financeiroGerencialService.contaSocio(periodo.de, periodo.ate, conta?.id)
            .then(d => { if (!cancelado) setRel(d); })
            .catch(e => {
                if (cancelado) return;
                if (e.response?.status === 404) {
                    setErro({ semConta: true, mensagem: 'Ainda não existe uma conta do sócio cadastrada. Crie uma conta com o tipo “Conta do sócio” em “Contas cadastradas”.' });
                } else {
                    setErro({ semConta: false, mensagem: e.response?.data?.error || 'Não consegui carregar o relatório. Tente novamente.' });
                }
            })
            .finally(() => { if (!cancelado) setLoading(false); });
        return () => { cancelado = true; };
    }, [periodo.de, periodo.ate, conta?.id]);

    const baixarCsv = async () => {
        if (baixando) return;
        setBaixando(true);
        try {
            await financeiroGerencialService.baixarContaSocioCsv(periodo.de, periodo.ate, conta?.id);
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao baixar o CSV');
        } finally {
            setBaixando(false);
        }
    };

    const transferencias = rel?.transferencias || [];
    const despesas = rel?.despesas || [];
    const ajustes = rel?.ajustes || [];
    const totais = rel?.totais || {};
    const saldo = rel?.saldo || {};
    const situacao = saldo.situacao;
    const textoSaldo = saldo.descricao || SALDO_TEXTO[situacao] || '';
    const semMovimento = rel && transferencias.length === 0 && despesas.length === 0 && ajustes.length === 0;
    const nomeConta = rel?.conta?.nome || conta?.nome || 'Conta do sócio';

    return (
        <div className="fixed inset-0 z-[60] bg-black/40 flex items-end md:items-center justify-center p-0 md:p-4" onClick={onClose}>
            <div className="bg-gray-50 w-full md:max-w-4xl md:rounded-2xl rounded-t-2xl shadow-xl max-h-[92vh] flex flex-col" onClick={e => e.stopPropagation()}>
                <div className="flex items-center justify-between gap-2 px-4 md:px-5 py-3.5 bg-white border-b border-gray-100 md:rounded-t-2xl rounded-t-2xl">
                    <div className="min-w-0">
                        <div className="text-xs font-bold uppercase tracking-widest text-gray-500">Relatório para a contabilidade</div>
                        <div className="text-base font-bold text-gray-900 truncate">{nomeConta}</div>
                        <div className="text-xs text-gray-500">{periodo.label} · {ymdBr(periodo.de)} a {ymdBr(periodo.ate)}</div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                        {rel && (
                            <button onClick={baixarCsv} disabled={baixando}
                                className="px-3 py-2 min-h-[44px] md:min-h-0 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-xs md:text-sm inline-flex items-center gap-1.5 disabled:opacity-50">
                                {baixando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                                <span>Baixar CSV</span>
                            </button>
                        )}
                        <button onClick={onClose} className="p-2.5 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100" aria-label="Fechar">
                            <X className="h-5 w-5" />
                        </button>
                    </div>
                </div>

                <div className="overflow-y-auto flex-1 p-3 md:p-5 space-y-4">
                    {loading && (
                        <div className="text-center text-gray-500 text-sm py-12 flex items-center justify-center gap-2">
                            <Loader2 className="h-4 w-4 animate-spin" /> Carregando relatório…
                        </div>
                    )}

                    {erro && (
                        <div className={`rounded-xl border p-5 text-sm ${erro.semConta ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-red-50 border-red-200 text-red-800'}`}>
                            {erro.mensagem}
                        </div>
                    )}

                    {rel && (
                        <>
                            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                                <Kpi titulo="Recebido da Hardt" valor={`R$ ${fmt(totais.transferenciasRecebidas)}`} cor="text-green-700"
                                    sub={Number(totais.transferenciasEnviadas) > 0 ? `devolvido: R$ ${fmt(totais.transferenciasEnviadas)}` : 'transferências que entraram'} />
                                <Kpi titulo="Despesas pagas" valor={`R$ ${fmt(totais.despesas)}`} cor="text-red-700"
                                    sub={Number(totais.iof) > 0 ? `inclui IOF R$ ${fmt(totais.iof)}` : 'pagas com a conta'} />
                                <Kpi titulo="Notas pendentes" valor={String(totais.qtdNotaPendente ?? 0)}
                                    cor={Number(totais.qtdNotaPendente) > 0 ? 'text-amber-700' : 'text-gray-900'}
                                    sub={Number(totais.qtdNotaPendente) > 0 ? `R$ ${fmt(totais.valorNotaPendente)} sem nota` : 'tudo com nota'} />
                                <Kpi titulo="Saldo" valor={`R$ ${fmt(Math.abs(Number(saldo.valor) || 0))}`} cor={SALDO_COR[situacao] || 'text-gray-900'}
                                    sub={textoSaldo || undefined} />
                            </div>

                            {semMovimento && (
                                <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-8 text-center text-gray-500 text-sm">
                                    Nenhuma movimentação da conta do sócio neste período.
                                </div>
                            )}

                            {transferencias.length > 0 && (
                                <Secao titulo="Transferências" qtd={transferencias.length}>
                                    <div className="md:hidden divide-y divide-gray-100">
                                        {transferencias.map(t => (
                                            <div key={t.id} className="p-4">
                                                <div className="flex items-center justify-between gap-2 mb-1">
                                                    <BadgeSentido t={t} />
                                                    <span className={`font-semibold text-sm ${t.sentido === 'ENTROU' ? 'text-green-700' : 'text-red-700'}`}>R$ {fmt(t.valor)}</span>
                                                </div>
                                                <div className="text-sm text-gray-900">{t.origemNome || '—'} → {t.destinoNome || '—'}</div>
                                                {t.descricao && <div className="text-xs text-gray-500 mt-0.5">{t.descricao}</div>}
                                                <div className="text-xs text-gray-500 mt-0.5">{dataCurta(t.data)}</div>
                                            </div>
                                        ))}
                                    </div>
                                    <div className="hidden md:block overflow-x-auto">
                                        <table className="min-w-full divide-y divide-gray-200">
                                            <thead className="bg-gray-50">
                                                <tr>
                                                    <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Data</th>
                                                    <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Sentido</th>
                                                    <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">De → Para</th>
                                                    <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Descrição</th>
                                                    <th className="px-5 py-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wide">Valor</th>
                                                </tr>
                                            </thead>
                                            <tbody className="bg-white divide-y divide-gray-200 text-sm">
                                                {transferencias.map(t => (
                                                    <tr key={t.id} className="hover:bg-gray-50">
                                                        <td className="px-5 py-3 text-gray-900 whitespace-nowrap">{dataCurta(t.data)}</td>
                                                        <td className="px-5 py-3"><BadgeSentido t={t} /></td>
                                                        <td className="px-5 py-3 text-gray-900">{t.origemNome || '—'} → {t.destinoNome || '—'}</td>
                                                        <td className="px-5 py-3 text-gray-600">{t.descricao || '—'}</td>
                                                        <td className={`px-5 py-3 text-right font-semibold ${t.sentido === 'ENTROU' ? 'text-green-700' : 'text-red-700'}`}>{fmt(t.valor)}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                </Secao>
                            )}

                            {despesas.length > 0 && (
                                <Secao titulo="Despesas pagas" qtd={despesas.length}>
                                    <div className="md:hidden divide-y divide-gray-100">
                                        {despesas.map(d => (
                                            <div key={d.pagamentoId ?? `${d.contaPagarId}-${d.data}`} className="p-4">
                                                <div className="flex items-start justify-between gap-2 mb-1">
                                                    <span className="font-semibold text-sm text-gray-900 min-w-0 break-words">{d.fornecedor || 'Sem fornecedor'}</span>
                                                    <span className="font-semibold text-sm text-red-700 shrink-0">R$ {fmt(d.valor)}</span>
                                                </div>
                                                {d.descricao && <div className="text-xs text-gray-600 break-words">{d.descricao}</div>}
                                                <div className="text-xs text-gray-500 mt-0.5">
                                                    {dataCurta(d.data)}{d.categoria ? ` · ${d.categoria}` : ''}{d.formaPagamento ? ` · ${d.formaPagamento}` : ''}
                                                </div>
                                                <div className="flex items-center flex-wrap gap-2 mt-2">
                                                    <BadgeNota d={d} />
                                                    {d.numeroNota && <span className="text-xs text-gray-500">NF {d.numeroNota}</span>}
                                                    {Number(d.iof) > 0 && <span className="text-xs text-gray-600">IOF R$ {fmt(d.iof)}</span>}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                    <div className="hidden md:block overflow-x-auto">
                                        <table className="min-w-full divide-y divide-gray-200">
                                            <thead className="bg-gray-50">
                                                <tr>
                                                    <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Data</th>
                                                    <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Fornecedor / descrição</th>
                                                    <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Categoria</th>
                                                    <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Nota</th>
                                                    <th className="px-5 py-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wide">IOF</th>
                                                    <th className="px-5 py-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wide">Valor</th>
                                                </tr>
                                            </thead>
                                            <tbody className="bg-white divide-y divide-gray-200 text-sm">
                                                {despesas.map(d => (
                                                    <tr key={d.pagamentoId ?? `${d.contaPagarId}-${d.data}`} className="hover:bg-gray-50">
                                                        <td className="px-5 py-3 text-gray-900 whitespace-nowrap">{dataCurta(d.data)}</td>
                                                        <td className="px-5 py-3 text-gray-900">
                                                            <div className="font-medium">{d.fornecedor || 'Sem fornecedor'}</div>
                                                            {(d.descricao || d.formaPagamento) && (
                                                                <div className="text-xs text-gray-500">{d.descricao || ''}{d.descricao && d.formaPagamento ? ' · ' : ''}{d.formaPagamento || ''}</div>
                                                            )}
                                                        </td>
                                                        <td className="px-5 py-3 text-gray-600">{d.categoria || '—'}</td>
                                                        <td className="px-5 py-3">
                                                            <BadgeNota d={d} />
                                                            {d.numeroNota && <div className="text-xs text-gray-500 mt-1">NF {d.numeroNota}</div>}
                                                        </td>
                                                        <td className="px-5 py-3 text-right text-gray-600">{Number(d.iof) > 0 ? fmt(d.iof) : <span className="text-gray-300">—</span>}</td>
                                                        <td className="px-5 py-3 text-right font-semibold text-red-700">{fmt(d.valor)}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                </Secao>
                            )}

                            {ajustes.length > 0 && (
                                <Secao titulo="Ajustes de saldo" qtd={ajustes.length}>
                                    <div className="divide-y divide-gray-100">
                                        {ajustes.map(a => (
                                            <div key={a.id} className="px-4 md:px-5 py-3 flex items-center justify-between gap-3">
                                                <div className="min-w-0">
                                                    <div className="text-sm text-gray-900 break-words">{a.descricao || 'Ajuste manual'}</div>
                                                    <div className="text-xs text-gray-500">{dataCurta(a.data)}</div>
                                                </div>
                                                <span className={`font-semibold text-sm shrink-0 ${Number(a.valor) < 0 ? 'text-red-700' : 'text-green-700'}`}>
                                                    {Number(a.valor) < 0 ? '−' : '+'} R$ {fmt(Math.abs(Number(a.valor) || 0))}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                </Secao>
                            )}
                        </>
                    )}
                </div>
            </div>
        </div>
    );
};

export default RelatorioContaSocioModal;
