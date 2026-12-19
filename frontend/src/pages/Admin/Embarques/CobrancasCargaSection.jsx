import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, Plus, Trash2, Search, HandCoins } from 'lucide-react';
import toast from 'react-hot-toast';
import cobrancasRotaService from '../../../services/cobrancasRotaService';
import EstadoVazio from '../../../components/EstadoVazio';
import ListaTitulosPorCliente from '../../../components/cobranca/ListaTitulosPorCliente';
import useBuscaTitulos from '../../../components/cobranca/useBuscaTitulos';
import NomeClienteSaida, { textoNomeSaida } from '../../../components/NomeClienteSaida';
import {
    fmtMoeda, fmtData, numeroDoPedido, textoParcela, textoVencimento, tituloTravado, valorDoTitulo
} from '../../../components/cobranca/formatos';

const STATUS_BADGE = {
    PENDENTE: { label: 'A cobrar', cls: 'bg-gray-100 text-gray-700' },
    COBRADA: { label: 'Cobrada (aguarda caixa)', cls: 'bg-blue-100 text-blue-800' },
    NAO_COBRADA: { label: 'Não cobrada', cls: 'bg-amber-100 text-amber-700' },
    BAIXADA: { label: 'Baixada no caixa', cls: 'bg-green-100 text-green-800' }
};

// Sub-modal: busca títulos em aberto por cliente e pendura na carga
const AdicionarCobrancasModal = ({ embarqueId, onClose, onSuccess }) => {
    const [q, setQ] = useState('');
    // parcelaId -> valor: a marcação sobrevive quando se busca outro cliente
    const [selecionadas, setSelecionadas] = useState(new Map());
    const [salvando, setSalvando] = useState(false);
    const { titulos, erro, carregando, semResultado, recarregar } = useBuscaTitulos(q, 'carga');

    // Resultado novo: desmarca o que travou nesse meio-tempo e atualiza o valor do que continua livre
    useEffect(() => {
        if (titulos.length === 0) return;
        setSelecionadas(prev => {
            const next = new Map(prev);
            for (const t of titulos) {
                if (!next.has(t.parcelaId)) continue;
                if (tituloTravado(t)) next.delete(t.parcelaId);
                else next.set(t.parcelaId, valorDoTitulo(t));
            }
            return next;
        });
    }, [titulos]);

    const toggle = (t) => {
        setSelecionadas(prev => {
            const next = new Map(prev);
            if (next.has(t.parcelaId)) next.delete(t.parcelaId); else next.set(t.parcelaId, valorDoTitulo(t));
            return next;
        });
    };

    const quantidade = selecionadas.size;
    const total = Array.from(selecionadas.values()).reduce((soma, v) => soma + v, 0);

    const handleAdicionar = async () => {
        if (quantidade === 0 || salvando) return;
        try {
            setSalvando(true);
            const r = await cobrancasRotaService.inserirNaCarga(embarqueId, Array.from(selecionadas.keys()));
            const recusadas = r.recusadas || [];
            if (recusadas.length > 0) {
                const motivos = Array.from(new Set(recusadas.map(x => x.motivo).filter(Boolean))).join(' ');
                toast.error(
                    `${recusadas.length} ${recusadas.length === 1 ? 'nota não entrou' : 'notas não entraram'}${motivos ? `: ${motivos}` : '.'}`,
                    { duration: 7000 }
                );
            }
            if (r.criadas > 0) {
                toast.success(`${r.criadas} ${r.criadas === 1 ? 'cobrança adicionada' : 'cobranças adicionadas'} à carga.`);
                onSuccess();
                return;
            }
            // Nada entrou: continua na tela, com a lista atualizada mostrando o motivo de cada uma
            setSelecionadas(new Map());
            recarregar();
        } catch (error) {
            toast.error(error.response?.data?.error || 'Erro ao adicionar cobranças.');
        } finally {
            setSalvando(false);
        }
    };

    // Portal: o modal da carga cria a própria camada; fora dela este fica acima do Luke e o rodapé não é coberto
    return createPortal(
        <div
            className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/60 sm:px-4 sm:py-8"
            onKeyDown={e => { if (e.key === 'Escape' && !salvando) onClose(); }}
        >
            <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="titulo-inserir-cobranca"
                tabIndex={-1}
                className="bg-white rounded-t-2xl sm:rounded-2xl shadow-xl w-full max-w-4xl h-[92vh] sm:h-[85vh] flex flex-col overflow-hidden outline-none"
            >
                <div className="px-4 sm:px-5 py-3 border-b border-gray-100 flex items-center justify-between flex-shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                        <div className="bg-mint p-1.5 rounded-lg"><HandCoins className="h-4 w-4 text-primaryDark" /></div>
                        <h3 id="titulo-inserir-cobranca" className="text-sm font-bold text-gray-900">Inserir Cobrança na Carga</h3>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Fechar"
                        className="h-11 w-11 flex items-center justify-center text-gray-500 hover:text-gray-700 hover:bg-gray-100 rounded-full flex-shrink-0"
                    >
                        <X className="h-5 w-5" />
                    </button>
                </div>

                <div className="px-4 sm:px-5 pt-3 pb-2 flex-shrink-0">
                    <div className="relative">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                        <input
                            autoFocus
                            value={q}
                            onChange={e => setQ(e.target.value)}
                            placeholder="Buscar cliente com título em aberto…"
                            aria-label="Buscar cliente com título em aberto"
                            className="w-full border border-gray-300 rounded px-3 py-2.5 pl-9 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                        />
                    </div>
                    <p className="text-xs text-gray-500 mt-1.5">Digite ao menos 2 letras do nome do cliente.</p>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-5 pb-4">
                    {carregando && <p className="text-sm text-gray-500 text-center py-6">Buscando…</p>}
                    {erro && (
                        <EstadoVazio icon={Search} titulo={erro} acao={{ label: 'Tentar novamente', onClick: recarregar }} />
                    )}
                    {semResultado && (
                        <EstadoVazio
                            icon={Search}
                            titulo="Nenhum título em aberto para essa busca"
                            descricao="Confira o nome. Pedido cancelado e título já quitado não aparecem."
                        />
                    )}
                    {titulos.length > 0 && (
                        <ListaTitulosPorCliente titulos={titulos} selecionadas={selecionadas} onToggle={toggle} />
                    )}
                </div>

                <div className="px-4 sm:px-5 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] border-t border-gray-100 bg-white flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 flex-shrink-0">
                    <p className="text-sm font-bold text-gray-900" aria-live="polite">
                        {quantidade === 0
                            ? 'Nenhuma nota marcada'
                            : `${quantidade} ${quantidade === 1 ? 'marcada' : 'marcadas'} · ${fmtMoeda(total)}`}
                    </p>
                    <div className="flex gap-2">
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-4 min-h-[44px] bg-white border border-gray-300 text-gray-600 rounded-full font-medium text-sm hover:bg-gray-50"
                        >
                            Cancelar
                        </button>
                        <button
                            type="button"
                            onClick={handleAdicionar}
                            disabled={quantidade === 0 || salvando}
                            className="flex-1 sm:flex-none px-5 min-h-[44px] bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm disabled:opacity-50"
                        >
                            {salvando
                                ? 'Adicionando…'
                                : quantidade === 0
                                    ? 'Adicionar cobrança'
                                    : `Adicionar ${quantidade} ${quantidade === 1 ? 'cobrança' : 'cobranças'}`}
                        </button>
                    </div>
                </div>
            </div>
        </div>,
        document.body
    );
};

// Selo da situação. Cobrança ainda não feita cujo título deixou de ser cobrável avisa para não cobrar.
const SeloSituacao = ({ cobranca }) => {
    const { status, situacaoTitulo, motivoBloqueio } = cobranca;
    if (status === 'PENDENTE' && situacaoTitulo && situacaoTitulo !== 'LIVRE') {
        return (
            <span className="inline-block max-w-full px-2 py-1 text-xs font-semibold leading-snug rounded-xl bg-red-100 text-red-700">
                {motivoBloqueio ? `Não cobrar: ${motivoBloqueio}` : 'Não cobrar'}
            </span>
        );
    }
    const badge = STATUS_BADGE[cobranca.status] || STATUS_BADGE.PENDENTE;
    return <span className={`inline-block px-2 py-1 text-xs font-semibold rounded-full ${badge.cls}`}>{badge.label}</span>;
};

// O que mostrar de um item da carga: cobrada mostra o recebido; a cobrar, o que dá para cobrar
const valorNaCarga = (c) => {
    if (c.status === 'COBRADA' || c.status === 'BAIXADA') return c.valorCobrado;
    if (c.situacaoTitulo === 'LIVRE' && c.saldoCobravel != null) return c.saldoCobravel;
    return c.saldoParcela;
};

// "parcela 2/3 · Compra 03/06/26 · Venceu 10/06/26", só com o que existir
const detalhes = (c) => [
    textoParcela(c),
    c.dataCompra ? `Compra ${fmtData(c.dataCompra)}` : null,
    textoVencimento(c.dataVencimento)
].filter(Boolean).join(' · ');

// Seção "Cobranças na Carga" do modal de detalhes do embarque
const CobrancasCargaSection = ({ embarqueId }) => {
    const [cobrancas, setCobrancas] = useState([]);
    const [modalAberto, setModalAberto] = useState(false);
    const [removendo, setRemovendo] = useState(null);

    const fetchCobrancas = async () => {
        try {
            const data = await cobrancasRotaService.listarDaCarga(embarqueId);
            setCobrancas(data);
        } catch {
            // silencioso: seção é acessória, a carga continua funcionando sem ela
        }
    };

    useEffect(() => { fetchCobrancas(); }, [embarqueId]);

    const handleRemover = async (c) => {
        if (!window.confirm(`Tirar a cobrança de ${textoNomeSaida({ dados: c, antigo: c.clienteNome })} da carga?`)) return;
        try {
            setRemovendo(c.id);
            await cobrancasRotaService.remover(c.id);
            toast.success('Cobrança removida da carga.');
            fetchCobrancas();
        } catch (error) {
            toast.error(error.response?.data?.error || 'Erro ao remover cobrança.');
        } finally {
            setRemovendo(null);
        }
    };

    const botaoRetirar = (c) => (c.status === 'PENDENTE' ? (
        <button
            type="button"
            onClick={() => handleRemover(c)}
            disabled={removendo === c.id}
            className="h-11 w-11 inline-flex items-center justify-center text-red-600 hover:text-red-700 disabled:opacity-50 rounded-full hover:bg-red-50 flex-shrink-0"
            title="Tirar cobrança da carga"
            aria-label={`Tirar cobrança de ${textoNomeSaida({ dados: c, antigo: c.clienteNome })} da carga`}
        >
            {removendo === c.id ? '…' : <Trash2 className="h-4 w-4" />}
        </button>
    ) : null);

    return (
        <div className="mt-6">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <h4 className="text-sm font-bold text-primaryDark uppercase flex items-center gap-2">
                    <HandCoins className="h-4 w-4" />
                    Cobranças na Carga ({cobrancas.length})
                </h4>
                <button
                    type="button"
                    onClick={() => setModalAberto(true)}
                    className="inline-flex items-center px-3 min-h-[44px] bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-xs"
                >
                    <Plus className="h-3.5 w-3.5 mr-1" /> Inserir Cobrança
                </button>
            </div>

            {cobrancas.length > 0 && (
                <>
                    {/* Celular: cartões */}
                    <div className="md:hidden space-y-2">
                        {cobrancas.map(c => (
                            <div key={c.id} className="bg-white border border-gray-200 rounded-xl shadow-sm p-3">
                                <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                        <NomeClienteSaida dados={c} antigo={c.clienteNome} className="text-sm font-semibold text-gray-900" fantasiaClassName="text-xs font-semibold text-gray-700" />
                                        <p className="text-sm text-gray-700">{numeroDoPedido(c) ? `Pedido ${numeroDoPedido(c)}` : 'Título sem pedido'}</p>
                                    </div>
                                    <span className="text-sm font-bold text-gray-900 whitespace-nowrap">{fmtMoeda(valorNaCarga(c))}</span>
                                </div>
                                <p className="text-xs text-gray-500 mt-0.5">{detalhes(c)}</p>
                                <div className="flex items-center justify-between gap-2 mt-1">
                                    <div className="min-w-0"><SeloSituacao cobranca={c} /></div>
                                    {botaoRetirar(c)}
                                </div>
                            </div>
                        ))}
                    </div>

                    {/* iPad e computador: tabela */}
                    <div className="hidden md:block border border-gray-200 rounded-xl overflow-hidden">
                        <table className="min-w-full divide-y divide-gray-200">
                            <thead className="bg-gray-50">
                                <tr>
                                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Cliente</th>
                                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Pedido</th>
                                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wide">Valor</th>
                                    <th className="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Situação</th>
                                    <th className="px-4 py-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wide">Retirar</th>
                                </tr>
                            </thead>
                            <tbody className="bg-white divide-y divide-gray-200 text-sm">
                                {cobrancas.map(c => (
                                    <tr key={c.id} className="hover:bg-gray-50">
                                        <td className="px-4 py-3"><NomeClienteSaida dados={c} antigo={c.clienteNome} className="font-semibold text-gray-900" fantasiaClassName="text-xs font-semibold text-gray-700" /></td>
                                        <td className="px-4 py-3">
                                            <span className="block text-gray-900">{numeroDoPedido(c) || 'Sem pedido'}</span>
                                            <span className="block text-xs text-gray-500">{detalhes(c)}</span>
                                        </td>
                                        <td className="px-4 py-3 text-right font-bold text-gray-900 whitespace-nowrap">{fmtMoeda(valorNaCarga(c))}</td>
                                        <td className="px-4 py-3"><SeloSituacao cobranca={c} /></td>
                                        <td className="px-4 py-1 text-right">
                                            {botaoRetirar(c) || <span className="text-xs text-gray-500">—</span>}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </>
            )}

            {modalAberto && (
                <AdicionarCobrancasModal
                    embarqueId={embarqueId}
                    onClose={() => setModalAberto(false)}
                    onSuccess={() => { setModalAberto(false); fetchCobrancas(); }}
                />
            )}
        </div>
    );
};

export default CobrancasCargaSection;
