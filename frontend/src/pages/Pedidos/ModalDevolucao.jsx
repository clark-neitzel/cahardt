import React, { useState, useEffect, useRef } from 'react';
import { X, Loader, Package, Upload, FileText, AlertTriangle } from 'lucide-react';
import devolucaoService from '../../services/devolucaoService';
import api from '../../services/api';
import toast from 'react-hot-toast';
import CampoNumero from '../../components/CampoNumero';
import ModalDevolucaoPeloPedido from './ModalDevolucaoPeloPedido';
import { distribuirDevolvidosNasLinhas, arredondar2 } from '../../utils/devolucaoPeloPedido';

// Avisos do servidor sobre o dinheiro do cliente (boleto/PIX que não cancelou, saldo que
// ficou sem cobrança): cada um fica na tela até a pessoa tocar em "Entendi".
const mostrarAlertas = (devolucao) => {
    (devolucao?.alertas || []).filter(Boolean).forEach((texto, i) => {
        toast((t) => (
            <div className="flex flex-col items-end gap-2 min-w-0" data-alerta-devolucao>
                <span className="self-stretch whitespace-pre-line break-words">{texto}</span>
                <button type="button" onClick={() => toast.dismiss(t.id)}
                    className="min-h-[44px] md:min-h-[32px] px-4 rounded-full bg-white border border-amber-400 text-amber-900 text-sm font-bold hover:bg-amber-100">
                    Entendi
                </button>
            </div>
        ), {
            id: `alerta-devolucao-${devolucao.id}-${i}`,
            duration: Infinity,
            icon: <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" />,
            style: { maxWidth: '480px', borderRadius: '16px', background: '#fffbeb', color: '#78350f', border: '1px solid #fcd34d', overflowWrap: 'anywhere' }
        });
    });
};

const ModalDevolucao = ({ entrega, onClose, onSalvo, peloPedido = false }) => {
    // entrega: { pedidoId, clienteNome, numero, especial, statusEntrega, valorPedido, itensDevolvidos, idVendaContaAzul }
    // peloPedido: aberto pelo botão "Devolver" da tela de Pedidos — as regras (pode ou não,
    // só inteiro, gera nota, avisos) vêm do servidor. Sem ele (Caixa), nada muda.
    const [elegibilidade, setElegibilidade] = useState(null);
    const [erroCarga, setErroCarga] = useState('');
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const salvandoRef = useRef(false);   // trava síncrona: 2º clique no mesmo tick não dispara request
    const [pedido, setPedido] = useState(null);
    const [itensQtd, setItensQtd] = useState({}); // id da LINHA do pedido → quantidade devolvida
    const [motivo, setMotivo] = useState('');
    const [observacao, setObservacao] = useState('');
    // Devolução COM nota = pedido não-especial (e não-bonificação). Desde o faturamento
    // local (23/07/2026) pedido novo NÃO tem idVendaContaAzul — usar isso como critério
    // mandava pedido normal pro caminho ESPECIAL, que nunca emite a NF de devolução.
    // Pelo botão de Pedidos vale o pedido recém-buscado (a lista pode estar velha).
    const tipoDoPedido = peloPedido && pedido ? pedido : entrega;
    const isCA = !tipoDoPedido.especial && !tipoDoPedido.bonificacao;
    // Não existe mais assistente de boleto: o boleto/PIX do Asaas é cancelado pelo próprio
    // backend ao registrar a devolução (isBoleto era sempre falso na prática; removido).
    // Bonificação COM NOTA (09/2026): BN# cuja NF-e de bonificação está AUTORIZADA ganha
    // NF-e de devolução automática (espelho da venda, sem cobrança). `nfBonificacaoAutorizada`
    // vem do GET /pedidos/:id — null/undefined = sem nota ou nota ainda não autorizada →
    // comportamento de sempre (só estoque, sem tentar emitir). NÃO altera `isCA`.
    const nfBonif = !!tipoDoPedido.bonificacao && !!pedido?.nfBonificacaoAutorizada;
    const numeroNfBonif = pedido?.nfBonificacaoAutorizada?.numero ?? null;
    const [notaDevolucaoCA, setNotaDevolucaoCA] = useState('');
    const [pdfFile, setPdfFile] = useState(null);

    useEffect(() => {
        carregarPedido();
    }, []);

    const carregarPedido = async () => {
        try {
            setLoading(true);
            setErroCarga('');
            const [res, eleg] = await Promise.all([
                api.get(`/pedidos/${entrega.pedidoId}`),
                peloPedido ? devolucaoService.elegibilidade(entrega.pedidoId) : Promise.resolve(null)
            ]);
            const ped = res.data;
            setPedido(ped);
            setElegibilidade(eleg);

            // Pré-preencher quantidades com itensDevolvidos existentes (da entrega)
            let qtdMap = {};
            if (ped.itensDevolvidos?.length > 0) {
                qtdMap = distribuirDevolvidosNasLinhas(ped.itens, ped.itensDevolvidos);
            } else if (entrega.statusEntrega === 'DEVOLVIDO') {
                // Se foi devolvido total, preencher com quantidade original
                ped.itens?.forEach(item => {
                    qtdMap[item.id] = Number(item.quantidade);
                });
            }
            setItensQtd(qtdMap);

            // Pré-preencher motivo se houver
            if (ped.motivoDevolucao) setMotivo(ped.motivoDevolucao);
        } catch (error) {
            if (peloPedido) {
                // A janela fica aberta com "Tentar de novo" (sem isso o botão parece não fazer nada)
                setErroCarga(error.response?.data?.error || 'Erro ao carregar dados do pedido.');
                return;
            }
            toast.error('Erro ao carregar dados do pedido.');
            onClose();
        } finally {
            setLoading(false);
        }
    };

    const handleQtdChange = (itemId, valor, max) => {
        const v = Math.max(0, Math.min(Number(valor) || 0, max));
        setItensQtd(prev => ({ ...prev, [itemId]: v }));
    };

    // Só o pedido inteiro (ainda não entregue, ou entrega marcada "Devolvido"): cada LINHA
    // volta com a própria quantidade — o mesmo produto pode aparecer em duas linhas.
    const travado = peloPedido && !!elegibilidade?.somenteTotal;
    const qtdDaLinha = (i) => (travado ? Number(i.quantidade) : (itensQtd[i.id] || 0));

    const itensParaDevolver = pedido?.itens?.filter(i => qtdDaLinha(i) > 0) || [];
    // Arredonda linha a linha, como o servidor faz
    const valorTotalDevolucao = arredondar2(itensParaDevolver.reduce((sum, i) => {
        return sum + arredondar2(qtdDaLinha(i) * Number(i.valor));
    }, 0));

    const handleSalvar = async () => {
        if (peloPedido && !elegibilidade?.pode) return;
        if (!motivo.trim()) {
            toast.error('Informe o motivo da devolução.');
            return;
        }
        if (itensParaDevolver.length === 0) {
            toast.error('Selecione ao menos um item para devolver.');
            return;
        }

        if (salvandoRef.current) return;   // já está salvando: ignora o clique repetido
        salvandoRef.current = true;

        try {
            setSaving(true);
            const itens = itensParaDevolver.map(i => ({
                itemId: i.id,
                produtoId: i.produtoId,
                quantidade: qtdDaLinha(i)
            }));
            let devolucaoCriada = null;

            if (isCA) {
                const formData = new FormData();
                formData.append('pedidoId', entrega.pedidoId);
                formData.append('itens', JSON.stringify(itens));
                formData.append('motivo', motivo.trim());
                formData.append('observacao', observacao.trim());
                if (notaDevolucaoCA.trim()) formData.append('notaDevolucaoCA', notaDevolucaoCA.trim());
                if (pdfFile) formData.append('pdf', pdfFile);

                const devCriada = await devolucaoService.criarContaAzul(formData);
                devolucaoCriada = devCriada;
                mostrarAlertas(devCriada);

                // NF-e de devolução: o APP emite sozinho (Focus NFe) — não é mais digitada do CA.
                // No Caixa emite sempre; pelo botão de Pedidos, quando o servidor diz que há
                // nota de venda para devolver (geraNota).
                if (!peloPedido || elegibilidade?.geraNota) {
                    try {
                        await api.post(`/notas-fiscais/emitir-devolucao/${devCriada.id}`);
                        toast.success('NF de devolução enviada à SEFAZ — acompanhe na aba Devoluções.');
                    } catch (eNf) {
                        // A mensagem do backend pode ou não terminar com pontuação — não duplicar o ponto.
                        const motivoNf = String(eNf.response?.data?.error || 'erro').trim();
                        const motivoNfPontuado = /[.!?…:]$/.test(motivoNf) ? motivoNf : `${motivoNf}.`;
                        // "Aguardando orientação da contabilidade" falha de novo até a contabilidade responder — não sugerir reemitir.
                        const sugestaoDepois = /aguardando orienta[cç][aã]o da contabilidade/i.test(motivoNf) ? '' : '\nDá para emitir depois na aba Pedidos → Devoluções.';
                        toast(`Devolução registrada, mas a NF não saiu: ${motivoNfPontuado}${sugestaoDepois}`,
                            { icon: '⚠️', duration: 10000, style: { maxWidth: '480px', whiteSpace: 'pre-line', overflowWrap: 'anywhere', wordBreak: 'break-word' } });
                    }
                }

                // Avisar resultado do processamento da cobrança.
                if (devCriada?.processadoCA) {
                    toast.success('Devolução registrada e processada.');
                } else if (devCriada?.avisoCA) {
                    const { status, mensagem, sugestao } = devCriada.avisoCA;
                    const titulo = status === 'PARCELA_PAGA'
                        ? '⚠️ Parcela já estava paga'
                        : status === 'PARCELA_NAO_ENCONTRADA'
                            ? '⚠️ Parcela não encontrada'
                            : '⚠️ Processamento automático falhou';
                    toast(
                        `${titulo}\n\n${mensagem}${sugestao ? `\n\n${sugestao}` : ''}`,
                        { icon: '⚠️', duration: 12000, style: { maxWidth: '480px', whiteSpace: 'pre-line', overflowWrap: 'anywhere', wordBreak: 'break-word' } }
                    );
                } else {
                    toast.success('Devolução registrada.');
                }
            } else {
                const devCriada = await devolucaoService.criarEspecial({
                    pedidoId: entrega.pedidoId,
                    itens,
                    motivo: motivo.trim(),
                    observacao: observacao.trim()
                });

                devolucaoCriada = devCriada;
                mostrarAlertas(devCriada);

                // Bonificação COM NOTA: emite a NF-e de devolução da bonificação no mesmo clique.
                // Erro na NF NUNCA desfaz nem bloqueia a devolução (estoque já ajustado) —
                // dá para emitir depois na aba Pedidos → Devoluções.
                // Pedido especial NUNCA gera nota.
                const emitirDaBonificacao = peloPedido
                    ? !!elegibilidade?.geraNota && !tipoDoPedido.especial
                    : nfBonif;
                if (emitirDaBonificacao && devCriada?.id) {
                    try {
                        await api.post(`/notas-fiscais/emitir-devolucao/${devCriada.id}`);
                        toast.success('Devolução registrada e NF-e de devolução da bonificação emitida.');
                    } catch (eNf) {
                        const motivoNf = String(eNf.response?.data?.error || 'erro').trim();
                        const motivoNfPontuado = /[.!?…:]$/.test(motivoNf) ? motivoNf : `${motivoNf}.`;
                        // "Aguardando orientação da contabilidade" falha de novo até a contabilidade responder — não sugerir reemitir.
                        const sugestaoDepois = /aguardando orienta[cç][aã]o da contabilidade/i.test(motivoNf) ? '' : '\nDá para emitir depois na aba Pedidos → Devoluções.';
                        toast(`Devolução registrada, mas a NF não saiu: ${motivoNfPontuado}${sugestaoDepois}`,
                            { icon: '⚠️', duration: 10000, style: { maxWidth: '480px', whiteSpace: 'pre-line', overflowWrap: 'anywhere', wordBreak: 'break-word' } });
                    }
                } else if (peloPedido) {
                    toast.success('Devolução registrada.');
                }
            }

            // Pelo botão de Pedidos: o que o servidor fez com o dinheiro do cliente
            if (peloPedido) {
                const credito = Number(devolucaoCriada?.creditoAoCliente || 0);
                if (credito > 0.01) {
                    toast(`Crédito a devolver ao cliente: R$ ${credito.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}. O acerto é feito por vocês.`,
                        { icon: '⚠️', duration: 12000, style: { maxWidth: '480px' } });
                }
                const canceladas = Number(devolucaoCriada?.cobrancasCanceladas || 0);
                if (canceladas > 0) {
                    toast(`${canceladas === 1 ? '1 boleto/PIX antigo cancelado' : `${canceladas} boletos/PIX antigos cancelados`} no banco.`,
                        { icon: 'ℹ️', duration: 8000, style: { maxWidth: '480px' } });
                }
            }

            onSalvo(devolucaoCriada);
        } catch (error) {
            toast.error(error.response?.data?.error || error.message || 'Erro ao registrar devolução.');
        } finally {
            salvandoRef.current = false;
            setSaving(false);
        }
    };

    if (peloPedido) {
        return (
            <ModalDevolucaoPeloPedido
                entrega={entrega}
                pedido={pedido}
                elegibilidade={elegibilidade}
                carregando={loading}
                erro={erroCarga}
                onTentarDeNovo={carregarPedido}
                salvando={saving}
                itensQtd={itensQtd}
                onQtd={handleQtdChange}
                qtdDaLinha={qtdDaLinha}
                itensParaDevolver={itensParaDevolver}
                valorTotal={valorTotalDevolucao}
                motivo={motivo}
                onMotivo={setMotivo}
                observacao={observacao}
                onObservacao={setObservacao}
                onConfirmar={handleSalvar}
                onClose={onClose}
            />
        );
    }

    return (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-end sm:items-center justify-center" onClick={onClose}>
            <div
                className="bg-white w-full sm:max-w-lg sm:rounded-2xl rounded-t-2xl max-h-[90vh] overflow-y-auto shadow-2xl"
                onClick={e => e.stopPropagation()}
            >
                {/* Header */}
                <div className="sticky top-0 bg-white border-b border-gray-200 px-5 py-3 flex items-center justify-between z-10 rounded-t-2xl">
                    <div className="flex items-center gap-3">
                        <div className="bg-red-100 p-1.5 rounded-lg">
                            <Package className="h-4 w-4 text-red-600" />
                        </div>
                        <div>
                            <h2 className="text-sm font-bold text-gray-900">Registrar Devolução</h2>
                            <p className="text-xs text-gray-500">
                                {entrega.numero ? `Pedido #${entrega.numero}` : entrega.pedidoId.slice(0, 8)} · {entrega.clienteNome}
                                {isCA && <span className="ml-1 text-blue-600 font-medium">(com nota fiscal)</span>}
                                {nfBonif && <span className="ml-1 text-primary font-medium">(bonificação com nota fiscal)</span>}
                            </p>
                        </div>
                    </div>
                    <button onClick={onClose} className="p-1.5 hover:bg-gray-100 rounded-lg transition-colors">
                        <X className="h-5 w-5 text-gray-400" />
                    </button>
                </div>

                {loading ? (
                    <div className="flex items-center justify-center py-16">
                        <Loader className="h-6 w-6 animate-spin text-gray-400" />
                    </div>
                ) : (
                    <div className="px-5 py-4 space-y-4">
                        {/* Status da entrega */}
                        <div className="flex items-center gap-2 p-2.5 bg-red-50 rounded-lg border border-red-200">
                            <Package className="h-4 w-4 text-red-500" />
                            <span className="text-sm text-red-700 font-medium">
                                Entrega: {entrega.statusEntrega} · Valor: R$ {Number(entrega.valorPedido || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                            </span>
                        </div>

                        {/* Itens do pedido */}
                        <div>
                            <p className="text-sm font-semibold text-gray-700 mb-2">Itens para devolução</p>
                            <div className="space-y-2">
                                {pedido?.itens?.map(item => {
                                    const max = Number(item.quantidade);
                                    const qtd = itensQtd[item.id] || 0;
                                    const valorItem = qtd * Number(item.valor);
                                    return (
                                        <div key={item.id} className={`flex items-center gap-3 p-2.5 rounded-lg border ${qtd > 0 ? 'bg-red-50 border-red-200' : 'bg-gray-50 border-gray-200'}`}>
                                            <div className="flex-1 min-w-0">
                                                <p className="text-sm font-medium text-gray-900 truncate">{item.produto?.nome || item.produtoId}</p>
                                                <p className="text-xs text-gray-500">
                                                    {max} {item.produto?.unidade || 'un'} × R$ {Number(item.valor).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                                                </p>
                                            </div>
                                            <div className="flex items-center gap-2">
                                                <CampoNumero
                                                    min={0}
                                                    max={max}
                                                    step="any"
                                                    value={qtd || ''}
                                                    onChange={e => handleQtdChange(item.id, e.target.value, max)}
                                                    placeholder="0"
                                                    className="w-20 text-center border rounded-lg py-1.5 text-sm focus:ring-2 focus:ring-primary focus:border-primary"
                                                />
                                                {qtd > 0 && (
                                                    <span className="text-xs text-red-600 font-medium whitespace-nowrap">
                                                        -R$ {valorItem.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Resumo financeiro */}
                        {itensParaDevolver.length > 0 && (
                            <div className="p-3 bg-red-100 rounded-lg border border-red-300">
                                <div className="flex justify-between items-center">
                                    <span className="text-sm font-semibold text-red-800">Valor total da devolução:</span>
                                    <span className="text-lg font-bold text-red-900">
                                        R$ {valorTotalDevolucao.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}
                                    </span>
                                </div>
                                <p className="text-xs text-red-600 mt-1">
                                    {itensParaDevolver.length} item(s) · Estoque será creditado · Conta a receber será ajustada
                                </p>
                            </div>
                        )}

                        {/* Motivo */}
                        <div>
                            <label className="text-sm font-semibold text-gray-700">Motivo da Devolução *</label>
                            <textarea
                                value={motivo}
                                onChange={e => setMotivo(e.target.value)}
                                placeholder="Descreva o motivo da devolução..."
                                className="w-full mt-1 border rounded-lg p-2.5 text-sm focus:ring-2 focus:ring-primary focus:border-primary resize-none"
                                rows={3}
                            />
                        </div>

                        {/* Observação */}
                        <div>
                            <label className="text-sm font-semibold text-gray-700">Observação (opcional)</label>
                            <textarea
                                value={observacao}
                                onChange={e => setObservacao(e.target.value)}
                                placeholder="Observações adicionais..."
                                className="w-full mt-1 border rounded-lg p-2.5 text-sm focus:ring-2 focus:ring-gray-300 resize-none"
                                rows={2}
                            />
                        </div>

                        {/* NF de devolução: emitida automaticamente pelo app (Focus NFe) */}
                        {isCA && (
                            <div className="p-3 bg-emerald-50 rounded-lg border border-emerald-200 text-sm text-emerald-800">
                                🧾 <b>NF de devolução automática:</b> ao confirmar, o app emite a nota de devolução
                                na SEFAZ referenciando a nota original — sem digitar nada. Acompanhe e imprima a
                                DANFE na aba <b>Pedidos → Devoluções</b>.
                            </div>
                        )}
                        {/* Bonificação COM NOTA autorizada: NF-e de devolução da bonificação (sem cobrança) */}
                        {nfBonif && (
                            <div className="p-3 bg-mint rounded-lg border border-emerald-200 text-sm text-primaryDark">
                                🧾 <b>NF de devolução automática:</b> ao salvar, o app emite a NF-e de devolução da
                                bonificação referenciando a NF-e nº <b>{numeroNfBonif != null ? numeroNfBonif : '—'}</b> — sem cobrança.
                                Acompanhe e imprima a DANFE na aba <b>Pedidos → Devoluções</b>.
                            </div>
                        )}
                        {false && (
                            <div className="space-y-3 p-3 bg-blue-50 rounded-lg border border-blue-200">
                                <p className="text-xs font-bold text-blue-700 uppercase">Dados da Nota de Devolução</p>
                                <div>
                                    <label className="text-sm font-medium text-gray-700">Número da Nota *</label>
                                    <input
                                        type="text"
                                        value={notaDevolucaoCA}
                                        onChange={e => setNotaDevolucaoCA(e.target.value)}
                                        placeholder="Ex: 12345"
                                        className="w-full mt-1 border rounded-lg p-2 text-sm focus:ring-2 focus:ring-blue-300"
                                    />
                                </div>
                                <div>
                                    <label className="text-sm font-medium text-gray-700">PDF da Nota (opcional)</label>
                                    <div className="mt-1">
                                        <label className="flex items-center gap-2 cursor-pointer border-2 border-dashed border-blue-300 rounded-lg p-3 hover:bg-blue-100 transition">
                                            {pdfFile ? (
                                                <>
                                                    <FileText className="h-5 w-5 text-blue-600" />
                                                    <span className="text-sm text-blue-700 font-medium truncate">{pdfFile.name}</span>
                                                    <button onClick={(ev) => { ev.preventDefault(); setPdfFile(null); }} className="ml-auto text-red-500 hover:text-red-700">
                                                        <X className="h-4 w-4" />
                                                    </button>
                                                </>
                                            ) : (
                                                <>
                                                    <Upload className="h-5 w-5 text-blue-400" />
                                                    <span className="text-sm text-blue-500">Selecionar arquivo PDF ou imagem</span>
                                                </>
                                            )}
                                            <input
                                                type="file"
                                                accept=".pdf,image/*"
                                                onChange={e => setPdfFile(e.target.files[0] || null)}
                                                className="hidden"
                                            />
                                        </label>
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* Botão confirmar */}
                        <button
                            onClick={handleSalvar}
                            disabled={saving || itensParaDevolver.length === 0 || !motivo.trim()}
                            className="w-full bg-red-600 text-white font-bold py-3.5 rounded-xl text-[15px] flex items-center justify-center gap-2 disabled:opacity-50 hover:bg-red-700 transition"
                        >
                            {saving ? <Loader className="h-5 w-5 animate-spin" /> : null}
                            {saving ? 'Registrando...' : `Registrar devolução · R$ ${valorTotalDevolucao.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`}
                        </button>

                        <div className="h-4" />
                    </div>
                )}

            </div>
        </div>
    );
};

export default ModalDevolucao;
