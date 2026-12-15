import React, { useMemo, useRef, useState } from 'react';
import { X, MapPin, AlertTriangle, Loader2, ChevronLeft } from 'lucide-react';
import toast from 'react-hot-toast';
import SelectBusca from '../../components/SelectBusca';
import caixaService from '../../services/caixaService';

// Motivos aceitos pelo backend (chave -> rótulo). Ordem = ordem do menu.
export const MOTIVOS_FINALIZACAO = [
    { value: 'NAO_ATENDEU', label: 'Vendedor não atendeu' },
    { value: 'NAO_FOI_ATRAS', label: 'Não foi atrás do cliente' },
    { value: 'JA_ATENDIDO_SEM_REGISTRO', label: 'Já foi atendido, mas sem registro' },
    { value: 'CLIENTE_SEM_RESPOSTA', label: 'Cliente sem resposta ou fechado' },
    { value: 'ROTA_NAO_RODOU', label: 'Rota não rodou neste dia' },
    { value: 'OUTRO', label: 'Outro' },
];

const fmtDataBR = (iso) => {
    const m = typeof iso === 'string' ? iso.match(/^(\d{4})-(\d{2})-(\d{2})/) : null;
    return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
};

// Traduz o motivo devolvido pelo backend em "ignorados" para linguagem simples.
const razaoSimples = (razao) => {
    const r = typeof razao === 'string' ? razao.trim() : '';
    if (!r) return 'não pôde ser finalizado';
    // o backend já mandou frase pronta — tira a pontuação final (quem monta a frase põe o ponto)
    if (r.includes(' ')) return r.replace(/[\s.!?;:,]+$/, '') || 'não pôde ser finalizado';
    return 'não pôde ser finalizado';
};

/**
 * Modal "Clientes sem atendimento" — o caixa finaliza em lote os clientes da rota
 * que não tiveram atendimento no dia. Isso NÃO cria atendimento: só marca "não atendido".
 *
 * Props: clientes [{clienteId, clienteNome, diaVenda}], data 'YYYY-MM-DD', vendedorId, vendedorNome,
 *        hoje 'YYYY-MM-DD' (dia de hoje no fuso de SP), onClose(), onFinalizado() (recarrega o resumo)
 */
const AtendimentosPendentesCaixa = ({ clientes = [], data, vendedorId, vendedorNome, hoje, onClose, onFinalizado }) => {
    const [selecionados, setSelecionados] = useState(() => new Set());
    const [motivo, setMotivo] = useState('');
    const [observacao, setObservacao] = useState('');
    const [etapa, setEtapa] = useState('selecao'); // 'selecao' | 'confirmar'
    const [enviando, setEnviando] = useState(false);
    const enviandoRef = useRef(false); // trava síncrona: o state só atualiza no próximo render

    const total = clientes.length;
    const qtd = selecionados.size;
    const todos = total > 0 && qtd === total;
    const ehHoje = !!data && data === hoje;
    const motivoObj = MOTIVOS_FINALIZACAO.find(m => m.value === motivo);
    const obsLimpa = (observacao || '').trim();
    const precisaObs = motivo === 'OUTRO';
    const podeAvancar = qtd > 0 && !!motivo && (!precisaObs || obsLimpa.length > 0);

    const nomesSelecionados = useMemo(
        () => clientes.filter(c => selecionados.has(c.clienteId)),
        [clientes, selecionados]
    );

    const alternar = (id) => {
        setSelecionados(prev => {
            const novo = new Set(prev);
            if (novo.has(id)) novo.delete(id); else novo.add(id);
            return novo;
        });
    };
    const alternarTodos = () => {
        setSelecionados(todos ? new Set() : new Set(clientes.map(c => c.clienteId)));
    };

    const fechar = () => { if (!enviando) onClose(); };

    const finalizar = async () => {
        if (enviandoRef.current || !podeAvancar) return; // trava contra clique duplo (no mesmo tick)
        enviandoRef.current = true;
        setEnviando(true);
        try {
            const res = await caixaService.finalizarAtendimentos({
                vendedorId,
                data,
                clienteIds: Array.from(selecionados),
                motivo,
                ...(obsLimpa ? { observacao: obsLimpa } : {}),
            });
            const finalizados = Number(res?.finalizados) || 0;
            const jaFinalizados = Number(res?.jaFinalizados) || 0;
            const ignorados = Array.isArray(res?.ignorados) ? res.ignorados : [];

            if (finalizados > 0) {
                toast.success(`${finalizados} cliente${finalizados > 1 ? 's' : ''} finalizado${finalizados > 1 ? 's' : ''} sem atendimento.`);
            } else if (jaFinalizados > 0 && ignorados.length === 0) {
                toast('Esses clientes já estavam finalizados.', { icon: 'ℹ️' });
            }
            if (ignorados.length > 0) {
                const primeiro = ignorados[0] || {};
                const nome = primeiro.clienteNome || 'Um cliente';
                const detalhe = ignorados.length === 1
                    ? `${nome}: ${razaoSimples(primeiro.razao)}.`
                    : `${ignorados.length} clientes não foram finalizados (ex.: ${nome} — ${razaoSimples(primeiro.razao)}).`;
                toast(detalhe, { icon: '⚠️', duration: 8000 });
            }
            onFinalizado?.();
            onClose();
        } catch (error) {
            const msg = error?.response?.data?.error;
            toast.error(msg || 'Não foi possível finalizar. Tente de novo.');
            enviandoRef.current = false;
            setEnviando(false);
        }
    };

    return (
        <div
            className="fixed inset-0 z-50 bg-black/50 md:flex md:items-center md:justify-center md:p-4"
            onClick={fechar}
        >
            <div
                className="bg-white w-full h-full md:h-auto md:max-h-[90vh] md:max-w-lg md:rounded-2xl md:shadow-xl flex flex-col overflow-hidden"
                onClick={(e) => e.stopPropagation()}
                role="dialog"
                aria-modal="true"
                aria-label="Clientes sem atendimento"
            >
                {/* Cabeçalho */}
                <div className="flex items-start justify-between gap-3 px-4 md:px-5 py-3.5 bg-house text-white shrink-0">
                    <div className="min-w-0">
                        <div className="flex items-center gap-2 font-bold text-sm md:text-base">
                            <MapPin className="h-4 w-4 shrink-0" />
                            <span className="truncate">Clientes sem atendimento</span>
                        </div>
                        <p className="text-xs text-white/80 mt-0.5 truncate">
                            {fmtDataBR(data)}{vendedorNome ? ` · ${vendedorNome}` : ''}
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={fechar}
                        disabled={enviando}
                        aria-label="Fechar"
                        className="p-2.5 -m-1 rounded-full hover:bg-white/10 shrink-0 min-h-[44px] min-w-[44px] flex items-center justify-center"
                    >
                        <X className="h-5 w-5" />
                    </button>
                </div>

                {etapa === 'selecao' ? (
                    <>
                        {/* Selecionar todos (fixo no topo da área rolável) */}
                        <label className="flex items-center gap-3 px-4 md:px-5 min-h-[48px] bg-gray-50 border-b border-gray-200 cursor-pointer shrink-0">
                            <input
                                type="checkbox"
                                checked={todos}
                                onChange={alternarTodos}
                                className="h-5 w-5 rounded border-gray-300 accent-primary shrink-0"
                            />
                            <span className="text-sm font-semibold text-gray-800">Selecionar todos ({total})</span>
                            {qtd > 0 && !todos && (
                                <span className="ml-auto text-xs text-gray-500 whitespace-nowrap">{qtd} marcado{qtd > 1 ? 's' : ''}</span>
                            )}
                        </label>

                        <div className="flex-1 overflow-y-auto min-h-0">
                            {total === 0 ? (
                                <p className="p-6 text-center text-sm text-gray-500">Nenhum cliente pendente.</p>
                            ) : (
                                <ul className="divide-y divide-gray-100">
                                    {clientes.map((c) => {
                                        const marcado = selecionados.has(c.clienteId);
                                        return (
                                            <li key={c.clienteId}>
                                                <label className={`flex items-center gap-3 px-4 md:px-5 min-h-[48px] py-2 cursor-pointer ${marcado ? 'bg-mint/40' : 'hover:bg-gray-50'}`}>
                                                    <input
                                                        type="checkbox"
                                                        checked={marcado}
                                                        onChange={() => alternar(c.clienteId)}
                                                        className="h-5 w-5 rounded border-gray-300 accent-primary shrink-0"
                                                    />
                                                    <span className="flex-1 min-w-0 text-sm font-medium text-gray-900 truncate">
                                                        {c.clienteNome || 'Cliente sem nome'}
                                                    </span>
                                                    {c.diaVenda && (
                                                        <span className="text-[11px] text-gray-500 font-semibold whitespace-nowrap">{c.diaVenda}</span>
                                                    )}
                                                </label>
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}

                            {/* Motivo + observação */}
                            <div className="px-4 md:px-5 py-4 space-y-3 border-t border-gray-200">
                                <div>
                                    <label className="text-sm font-medium text-gray-700 block mb-1">Motivo</label>
                                    <SelectBusca
                                        value={motivo}
                                        onChange={(e) => setMotivo(e.target.value)}
                                        placeholder="Escolha o motivo…"
                                        className="w-full"
                                    >
                                        {MOTIVOS_FINALIZACAO.map(m => (
                                            <option key={m.value} value={m.value}>{m.label}</option>
                                        ))}
                                    </SelectBusca>
                                </div>
                                <div>
                                    <label className="text-sm font-medium text-gray-700 block mb-1">
                                        Observação {precisaObs ? <span className="text-red-600">(obrigatória)</span> : <span className="text-gray-500 font-normal">(opcional)</span>}
                                    </label>
                                    <textarea
                                        value={observacao}
                                        onChange={(e) => setObservacao(e.target.value)}
                                        rows={2}
                                        maxLength={500}
                                        placeholder={precisaObs ? 'Explique o motivo' : 'Se quiser, acrescente um detalhe'}
                                        className="w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                                    />
                                </div>
                            </div>
                        </div>

                        {/* Rodapé fixo */}
                        <div className="px-4 md:px-5 py-3 border-t border-gray-200 bg-white shrink-0">
                            <button
                                type="button"
                                onClick={() => setEtapa('confirmar')}
                                disabled={!podeAvancar}
                                className="w-full min-h-[44px] px-4 py-2 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                {qtd > 0 ? `Finalizar ${qtd} cliente${qtd > 1 ? 's' : ''}` : 'Finalizar clientes'}
                            </button>
                            {qtd > 0 && !motivo && (
                                <p className="text-xs text-gray-500 text-center mt-1.5">Escolha o motivo para continuar.</p>
                            )}
                            {qtd > 0 && precisaObs && obsLimpa.length === 0 && (
                                <p className="text-xs text-gray-500 text-center mt-1.5">Escreva a observação para continuar.</p>
                            )}
                        </div>
                    </>
                ) : (
                    <>
                        {/* Confirmação */}
                        <div className="flex-1 overflow-y-auto min-h-0 px-4 md:px-5 py-4 space-y-3">
                            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-sm text-amber-900">
                                <div className="flex items-start gap-2">
                                    <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0 text-amber-600" />
                                    <p>
                                        <b>Isso NÃO registra atendimento.</b> Marca que estes clientes não foram atendidos neste dia.
                                    </p>
                                </div>
                                {ehHoje && (
                                    <p className="mt-2 pl-6">O dia ainda não acabou — o vendedor ainda pode atender.</p>
                                )}
                            </div>

                            <div className="text-sm text-gray-700">
                                <p>
                                    <b>{qtd}</b> cliente{qtd > 1 ? 's' : ''} · motivo: <b>{motivoObj ? motivoObj.label : '—'}</b>
                                </p>
                                {obsLimpa && <p className="text-gray-600 mt-1 break-words">Observação: {obsLimpa}</p>}
                            </div>

                            <ul className="border border-gray-200 rounded-xl divide-y divide-gray-100 max-h-56 overflow-y-auto">
                                {nomesSelecionados.map(c => (
                                    <li key={c.clienteId} className="px-3 py-2 text-sm text-gray-800 truncate">{c.clienteNome || 'Cliente sem nome'}</li>
                                ))}
                            </ul>
                        </div>

                        <div className="px-4 md:px-5 py-3 border-t border-gray-200 bg-white shrink-0 flex gap-3">
                            <button
                                type="button"
                                onClick={() => setEtapa('selecao')}
                                disabled={enviando}
                                className="min-h-[44px] px-4 py-2 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-sm inline-flex items-center justify-center gap-1 disabled:opacity-50"
                            >
                                <ChevronLeft className="h-4 w-4" /> Voltar
                            </button>
                            <button
                                type="button"
                                onClick={finalizar}
                                disabled={enviando}
                                className="flex-1 min-h-[44px] px-4 py-2 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
                            >
                                {enviando && <Loader2 className="h-4 w-4 animate-spin" />}
                                {enviando ? 'Finalizando…' : `Confirmar e finalizar ${qtd}`}
                            </button>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
};

export default AtendimentosPendentesCaixa;
