import React, { useEffect, useRef } from 'react';
import { X, Loader, Package, Lock, Ban, FileText, AlertTriangle, CircleDollarSign, Receipt, Info, CheckCircle } from 'lucide-react';
import CampoNumero from '../../components/CampoNumero';
import { saldoACobrarAposDevolucao } from '../../utils/devolucaoPeloPedido';

/**
 * Aparência da janela de devolução quando aberta pelo botão "Devolver" de Pedidos.
 * Só desenha a tela: quem registra a devolução e emite a nota é o ModalDevolucao
 * (um caminho só de gravação para o Caixa e para Pedidos).
 */

const brl = (v) => `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const CLASSES_QUADRO = {
    verde: 'bg-mint/60 border-primary/30 text-primaryDark',
    amarelo: 'bg-amber-50 border-amber-300 text-amber-900',
    roxo: 'bg-purple-50 border-purple-200 text-purple-900',
    cinza: 'bg-gray-100 border-gray-300 text-gray-700',
};

const Quadro = ({ cor, icon: Icon, children, ...resto }) => (
    <div className={`flex items-start gap-2 rounded-xl border px-3 py-2.5 text-[13px] leading-snug ${CLASSES_QUADRO[cor]}`} {...resto}>
        <Icon className="h-4 w-4 mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1 break-words">{children}</div>
    </div>
);

const estiloDoAviso = (tipo, elegibilidade) => {
    if (tipo === 'NOTA') {
        if (elegibilidade?.geraNota) return { cor: 'verde', icon: FileText };
        if (elegibilidade?.pedido?.especial) return { cor: 'roxo', icon: FileText };
        return { cor: 'amarelo', icon: AlertTriangle };
    }
    if (tipo === 'CREDITO') return { cor: 'amarelo', icon: CircleDollarSign };
    if (tipo === 'COBRANCA') return { cor: 'amarelo', icon: Receipt };
    return { cor: 'cinza', icon: Info };
};

export default function ModalDevolucaoPeloPedido({
    entrega, pedido, elegibilidade, carregando, erro, onTentarDeNovo, salvando,
    itensQtd, onQtd, qtdDaLinha, itensParaDevolver, valorTotal,
    motivo, onMotivo, observacao, onObservacao, onConfirmar, onClose,
}) {
    const motivoRef = useRef(null);
    const camposQtd = useRef([]);

    const pronto = !carregando && !erro && !!elegibilidade;
    const bloqueado = pronto && !elegibilidade.pode;
    const formulario = pronto && elegibilidade.pode;
    const travado = !!elegibilidade?.somenteTotal;
    const bonificacao = !!(elegibilidade?.pedido?.bonificacao ?? entrega.bonificacao);

    // Enquanto grava, a janela não fecha (a resposta ainda vai chegar)
    const fechar = () => { if (!salvando) onClose(); };

    useEffect(() => {
        const aoTeclar = (e) => { if (e.key === 'Escape' && !salvando) onClose(); };
        window.addEventListener('keydown', aoTeclar);
        return () => window.removeEventListener('keydown', aoTeclar);
    }, [salvando, onClose]);

    // Computador: cursor já no primeiro campo. No celular/iPad não, para o teclado
    // não cobrir os avisos antes de a pessoa ler.
    useEffect(() => {
        if (!formulario) return;
        if (!window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) return;
        (travado ? motivoRef.current : camposQtd.current[0])?.focus();
    }, [formulario, travado]);

    const enterAvanca = (indice) => (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        (camposQtd.current[indice + 1] || motivoRef.current)?.focus();
    };

    const voltouDaEntrega = elegibilidade?.pedido?.statusEntrega === 'DEVOLVIDO';
    // O quadro travado do topo já diz "só o pedido inteiro": o mesmo recado não se repete na coluna dos avisos
    const avisos = (elegibilidade?.avisos || []).filter(a => !(travado && a.tipo === 'INFO'
        && /ainda não (foi )?entregue.*pedido inteiro/i.test(a.texto || '')));
    const semAvisoDeNota = !avisos.some(a => a.tipo === 'NOTA');

    // "A conta passa de X para Y" só quando é exato: parcial, com conta a receber e nada pago
    const conta = pedido?.contaReceber;
    const mostraContaNova = !travado && !bonificacao && !!conta
        && (conta.parcelas || []).every(p => !(Number(p.valorPago) > 0) && p.status !== 'PAGO')
        && Number(conta.valorTotal) >= valorTotal - 0.01;
    const textoEfeito = bonificacao
        ? 'sem cobrança'
        : mostraContaNova
            ? `a conta passa de ${brl(conta.valorTotal)} para ${brl(Math.max(0, Number(conta.valorTotal) - valorTotal))}`
            : 'a conta a receber é ajustada';

    // Devolução de uma parte com boleto/PIX em aberto: o antigo é cancelado e o resto fica sem cobrança
    const sobraACobrar = !travado && !bonificacao && itensParaDevolver.length > 0
        ? saldoACobrarAposDevolucao(pedido, valorTotal)
        : 0;

    const geraNota = !!elegibilidade?.geraNota;
    const numeroPedido = entrega.rotulo || (entrega.numero ? `#${entrega.numero}` : String(entrega.pedidoId).slice(0, 8));

    return (
        <div
            className="fixed inset-0 z-[60] bg-black/50 backdrop-blur-sm flex items-end md:items-center justify-center md:p-6"
            onClick={fechar}
        >
            <div
                role="dialog"
                aria-modal="true"
                aria-label={bloqueado ? 'Não dá para devolver agora' : 'Registrar devolução'}
                data-modal-devolucao-pedido
                className={`bg-white w-full ${formulario ? 'md:max-w-4xl' : 'md:max-w-lg'} rounded-t-2xl md:rounded-2xl shadow-xl flex flex-col max-h-[92vh] supports-[height:100dvh]:max-h-[92dvh] overflow-hidden`}
                onClick={e => e.stopPropagation()}
            >
                {/* Cabeçalho */}
                <div className="shrink-0 flex items-start justify-between gap-2 px-4 md:px-5 py-3 border-b border-gray-200">
                    <div className="flex items-center gap-3 min-w-0">
                        <div className="bg-red-100 p-1.5 rounded-lg shrink-0">
                            {bloqueado ? <Ban className="h-4 w-4 text-red-600" /> : <Package className="h-4 w-4 text-red-600" />}
                        </div>
                        <div className="min-w-0">
                            <h2 className="text-sm md:text-base font-bold text-gray-900">
                                {bloqueado ? 'Não dá para devolver agora' : 'Registrar Devolução'}
                            </h2>
                            <p className="text-xs text-gray-500 break-words">
                                Pedido {numeroPedido}{entrega.clienteNome ? ` · ${entrega.clienteNome}` : ''}
                                {formulario && geraNota && (
                                    <span className="ml-1 text-primary font-medium">
                                        {bonificacao ? '(bonificação com nota fiscal)' : '(com nota fiscal)'}
                                    </span>
                                )}
                            </p>
                        </div>
                    </div>
                    <button type="button" onClick={fechar} disabled={salvando} aria-label="Fechar"
                        className="h-11 w-11 -m-1.5 shrink-0 flex items-center justify-center rounded-full text-gray-500 hover:bg-gray-100 disabled:opacity-40">
                        <X className="h-5 w-5" />
                    </button>
                </div>

                {/* Corpo */}
                <div className="flex-1 min-h-0 overflow-y-auto px-4 md:px-5 py-4">
                    {carregando && (
                        <div className="flex flex-col items-center justify-center gap-2 py-12">
                            <Loader className="h-6 w-6 animate-spin text-gray-400" />
                            <p className="text-sm text-gray-500">Conferindo o pedido...</p>
                        </div>
                    )}

                    {!carregando && erro && (
                        <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800 break-words" data-erro-devolucao>
                            {erro}
                        </div>
                    )}

                    {bloqueado && (
                        <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5" data-bloqueio-devolucao>
                            <Ban className="h-4 w-4 text-red-700 mt-0.5 shrink-0" />
                            <p className="text-sm text-red-800 font-medium min-w-0 break-words">
                                {elegibilidade.motivo || 'Este pedido não pode ser devolvido agora.'}
                            </p>
                        </div>
                    )}

                    {formulario && (
                        <div className="grid grid-cols-1 md:grid-cols-2 md:grid-rows-[auto_1fr] gap-x-4 gap-y-3 items-start">
                            {/* Itens */}
                            <div className="space-y-3 min-w-0 md:col-start-1 md:row-start-1">
                                {travado ? (
                                    <Quadro cor="amarelo" icon={Lock} data-aviso-so-total>
                                        <b>
                                            {voltouDaEntrega
                                                ? 'A entrega foi marcada como devolvida: a devolução é do pedido inteiro.'
                                                : !elegibilidade.entregue
                                                    ? 'Ainda não foi entregue: a devolução é do pedido inteiro.'
                                                    : 'A devolução é do pedido inteiro.'}
                                        </b>
                                    </Quadro>
                                ) : elegibilidade.entregue && (
                                    <Quadro cor="verde" icon={CheckCircle}>
                                        <b>
                                            Já foi entregue{elegibilidade.pedido?.valorTotal != null ? ` (${brl(elegibilidade.pedido.valorTotal)})` : ''}:
                                        </b>{' '}
                                        informe só o que voltou, tudo ou uma parte.
                                    </Quadro>
                                )}

                                <p className="text-sm font-semibold text-gray-700">{travado ? 'Itens' : 'Itens para devolução'}</p>

                                {(pedido?.itens || []).map((item, indice) => {
                                    const max = Number(item.quantidade);
                                    const qtd = qtdDaLinha(item);
                                    const nome = item.produto?.nome || item.descricao || 'Produto';
                                    return (
                                        <div key={item.id} data-item-devolucao
                                            className={`flex flex-col md:flex-row md:items-center gap-2 p-2.5 rounded-lg border ${qtd > 0 ? 'bg-red-50 border-red-200' : 'bg-gray-50 border-gray-200'}`}>
                                            <div className="flex-1 min-w-0">
                                                <p className="text-sm font-medium text-gray-900 break-words">{nome}</p>
                                                <p className="text-xs text-gray-500">
                                                    {max.toLocaleString('pt-BR')} {item.produto?.unidade || 'un'} × {brl(item.valor)}
                                                </p>
                                            </div>
                                            <div className="flex flex-wrap items-center justify-between md:justify-end gap-x-2 gap-y-1">
                                                <span className="md:hidden text-xs text-gray-500 whitespace-nowrap">Quantidade que volta</span>
                                                <div className="flex items-center gap-2">
                                                    {travado ? (
                                                        <div className="w-20 min-h-[44px] flex items-center justify-center gap-1 border rounded-lg text-sm font-bold bg-gray-200 border-gray-300 text-gray-600"
                                                            title="Quantidade travada: só dá para devolver o pedido inteiro" data-qtd-travada>
                                                            <Lock className="h-3 w-3" />{max.toLocaleString('pt-BR')}
                                                        </div>
                                                    ) : (
                                                        <CampoNumero
                                                            ref={el => { camposQtd.current[indice] = el; }}
                                                            min={0}
                                                            max={max}
                                                            step="any"
                                                            value={itensQtd[item.id] || ''}
                                                            onChange={e => onQtd(item.id, e.target.value, max)}
                                                            onKeyDown={enterAvanca(indice)}
                                                            onFocus={e => e.target.select()}
                                                            disabled={salvando}
                                                            placeholder="0"
                                                            aria-label={`Quantidade que volta de ${nome}`}
                                                            className="w-20 min-h-[44px] text-center border border-gray-300 rounded-lg py-1.5 text-sm font-bold bg-white focus:ring-1 focus:ring-primary focus:border-primary focus:outline-none"
                                                        />
                                                    )}
                                                    <span className="text-xs font-semibold whitespace-nowrap min-w-[5rem] text-right text-red-700">
                                                        {qtd > 0 ? `-${brl(qtd * Number(item.valor))}` : ''}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>

                            {/* Valor e avisos */}
                            <div className="space-y-3 min-w-0 md:col-start-2 md:row-start-1 md:row-span-2">
                                <div className="p-3 bg-red-100 rounded-lg border border-red-300">
                                    <div className="flex justify-between items-center gap-2">
                                        <span className="text-sm font-semibold text-red-800">Valor da devolução</span>
                                        <span className="text-lg font-bold text-red-900 whitespace-nowrap" data-valor-devolucao>{brl(valorTotal)}</span>
                                    </div>
                                    <p className="text-xs text-red-700 mt-1">
                                        {itensParaDevolver.length > 0
                                            ? `${itensParaDevolver.length} ${itensParaDevolver.length === 1 ? 'item' : 'itens'} · o estoque volta · ${textoEfeito}`
                                            : 'Informe a quantidade que voltou.'}
                                    </p>
                                </div>
                                {geraNota && semAvisoDeNota && (
                                    <Quadro cor="verde" icon={FileText}>
                                        <b>Nota de devolução automática.</b> Ao confirmar, o app emite a nota de devolução na SEFAZ.
                                    </Quadro>
                                )}
                                {avisos.map((aviso, i) => {
                                    const { cor, icon } = estiloDoAviso(aviso.tipo, elegibilidade);
                                    return (
                                        <Quadro key={`${aviso.tipo}-${i}`} cor={cor} icon={icon} data-aviso-devolucao={aviso.tipo}>
                                            {aviso.texto}
                                            {aviso.tipo === 'COBRANCA' && sobraACobrar > 0.009 && (
                                                <b className="block mt-1" data-sobra-cobrar>
                                                    Sobram {brl(sobraACobrar)} a cobrar: gere um novo boleto.
                                                </b>
                                            )}
                                        </Quadro>
                                    );
                                })}
                            </div>

                            {/* Motivo e observação */}
                            <div className="space-y-3 min-w-0 md:col-start-1 md:row-start-2">
                                <div>
                                    <label htmlFor="dev-motivo" className="text-sm font-semibold text-gray-700">Motivo da devolução *</label>
                                    <textarea
                                        id="dev-motivo"
                                        ref={motivoRef}
                                        value={motivo}
                                        onChange={e => onMotivo(e.target.value)}
                                        disabled={salvando}
                                        placeholder="Descreva o motivo da devolução..."
                                        className="w-full mt-1 border border-gray-300 rounded-lg p-2.5 text-sm focus:ring-1 focus:ring-primary focus:border-primary focus:outline-none resize-none"
                                        rows={2}
                                    />
                                </div>
                                <div>
                                    <label htmlFor="dev-observacao" className="text-sm font-semibold text-gray-700">Observação (opcional)</label>
                                    <textarea
                                        id="dev-observacao"
                                        value={observacao}
                                        onChange={e => onObservacao(e.target.value)}
                                        disabled={salvando}
                                        placeholder="Observações adicionais..."
                                        className="w-full mt-1 border border-gray-300 rounded-lg p-2.5 text-sm focus:ring-1 focus:ring-primary focus:border-primary focus:outline-none resize-none"
                                        rows={2}
                                    />
                                </div>
                            </div>
                        </div>
                    )}
                </div>

                {/* Rodapé preso: sempre à vista */}
                <div className="shrink-0 border-t border-gray-200 bg-gray-50 px-4 md:px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex flex-col-reverse md:flex-row md:justify-end md:items-center gap-2">
                    <button type="button" onClick={fechar} disabled={salvando}
                        className="min-h-[44px] px-5 py-2 rounded-full text-sm font-semibold bg-white border border-gray-300 text-gray-700 hover:bg-gray-100 disabled:opacity-50">
                        {formulario ? 'Cancelar' : 'Fechar'}
                    </button>
                    {!carregando && erro && (
                        <button type="button" onClick={onTentarDeNovo}
                            className="min-h-[44px] px-5 py-2 rounded-full text-sm font-bold bg-primary hover:bg-primaryDark text-white">
                            Tentar de novo
                        </button>
                    )}
                    {formulario && (
                        <button type="button" onClick={onConfirmar} data-confirmar-devolucao
                            disabled={salvando || itensParaDevolver.length === 0 || !motivo.trim()}
                            className="min-h-[44px] px-5 py-2 rounded-full text-sm font-bold bg-red-600 hover:bg-red-700 text-white shadow-sm flex items-center justify-center gap-2 text-center disabled:opacity-50">
                            {salvando && <Loader className="h-4 w-4 animate-spin" />}
                            {salvando
                                ? 'Registrando...'
                                : `${travado ? 'Devolver pedido inteiro' : 'Registrar devolução'} · ${brl(valorTotal)}`}
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}
