import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-hot-toast';
import { AlertTriangle, Ban, Loader2, RotateCcw } from 'lucide-react';
import JanelaCaixa, { BOTAO_PERIGO, BOTAO_SECUNDARIO } from './JanelaCaixa';
import deliveryService from '../../services/deliveryService';
import { fmtNumero } from '../../utils/numeroPedido';
import { textoClienteSaida } from '../../utils/nomeNotaSaida';
import { reais, diaMesDeDia, mensagemDoErro, CODIGOS_FECHAR_E_RECARREGAR } from '../../utils/entregaCaixa';

/**
 * "Desfazer a entrega?" — entrega marcada no Delivery/balcão. O servidor diz se pode
 * (e por quê não), o que sai do caixa e para onde o cartão volta. Motivo obrigatório.
 *
 * onDesfeito() gravou · onFechar() fechar · onPedidoMudou() recarregar o que está atrás
 * `buscar` e `executar` têm o padrão do Delivery; o estorno da Auditoria passa os seus
 * (lá a permissão é outra e o servidor só responde na hora de gravar).
 */
export default function JanelaDesfazerEntrega({
    pedidoId, onDesfeito, onFechar, onPedidoMudou,
    buscar = deliveryService.entregaDireta, executar = deliveryService.desfazerEntrega
}) {
    const [dados, setDados] = useState(null);
    const [carregando, setCarregando] = useState(true);
    const [erroCarga, setErroCarga] = useState('');
    const [motivo, setMotivo] = useState('');
    const [erro, setErro] = useState('');
    const [enviando, setEnviando] = useState(false);
    const travaRef = useRef(false);

    const carregar = useCallback(async () => {
        setCarregando(true);
        setErroCarga('');
        try {
            setDados(await buscar(pedidoId));
        } catch (e) {
            const codigo = e.response?.data?.codigo;
            const texto = mensagemDoErro(e, 'Não deu para buscar a entrega. Confira a internet e tente de novo.');
            if (CODIGOS_FECHAR_E_RECARREGAR.has(codigo)) {
                toast.error(texto, { duration: 9000 });
                onPedidoMudou?.();
                onFechar();
                return;
            }
            setErroCarga(texto);
        } finally {
            setCarregando(false);
        }
    }, [pedidoId]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => { carregar(); }, [carregar]);

    const pode = dados?.podeDesfazer === true;

    const confirmar = async () => {
        if (travaRef.current || !pode || !motivo.trim()) return;
        travaRef.current = true;
        setEnviando(true);
        setErro('');
        try {
            const r = await executar(pedidoId, motivo.trim());
            toast.success(r?.etapa === 'ENTREGUE'
                ? 'Lançamento desfeito: o pedido voltou a ficar fora do caixa'
                : `Entrega desfeita: o cartão voltou para ${r?.etapaRotulo || 'a etapa anterior'}`, { duration: 6000 });
            onDesfeito(r);
        } catch (e) {
            const codigo = e.response?.data?.codigo;
            const texto = mensagemDoErro(e);
            if (CODIGOS_FECHAR_E_RECARREGAR.has(codigo)) {
                toast.error(texto, { duration: 9000 });
                onPedidoMudou?.();
                onFechar();
                return;
            }
            setErro(texto);
            travaRef.current = false;
            setEnviando(false);
            if (e.response?.status === 409) carregar(); // vira "Não dá para desfazer", com o motivo
        }
    };

    const bloqueado = !!dados && !pode;
    const pedido = dados?.pedido;
    const dono = dados?.caixa?.usuarioNome;
    const subtitulo = pedido
        ? [`Pedido ${fmtNumero(pedido)}`, textoClienteSaida({ ...pedido, cliente: pedido.clienteNome })].filter(Boolean).join(' · ')
        : (carregando ? 'Buscando a entrega…' : null);

    const rodape = (
        <>
            <button type="button" onClick={onFechar} disabled={enviando} className={BOTAO_SECUNDARIO}>
                {bloqueado || erroCarga ? 'Fechar' : 'Cancelar'}
            </button>
            {pode && (
                <button type="button" onClick={confirmar} disabled={!motivo.trim() || enviando || carregando} className={BOTAO_PERIGO} data-confirmar-desfazer>
                    {enviando && <Loader2 className="h-4 w-4 animate-spin" />}
                    {enviando ? 'Desfazendo…' : 'Desfazer entrega'}
                </button>
            )}
            {pode && (erro || !motivo.trim()) && (
                <p role={erro ? 'alert' : undefined} className={`md:order-first md:mr-auto md:max-w-[55%] text-[13px] font-semibold leading-snug break-words ${erro ? 'text-red-700' : 'text-gray-500'}`}>
                    {erro || 'Escreva o motivo para liberar o botão.'}
                </p>
            )}
        </>
    );

    return (
        <JanelaCaixa
            titulo={bloqueado ? 'Não dá para desfazer' : 'Desfazer a entrega?'}
            subtitulo={subtitulo}
            Icone={bloqueado ? Ban : RotateCcw}
            tom="red"
            travada={enviando}
            onFechar={onFechar}
            rodape={rodape}
            data-janela-desfazer
        >
            {!dados && carregando && (
                <div className="flex items-center justify-center gap-2 py-10 text-sm text-gray-500">
                    <Loader2 className="h-5 w-5 animate-spin" /> Buscando a entrega…
                </div>
            )}
            {erroCarga && (
                <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-[13px] text-red-800">
                    {erroCarga}
                    <button type="button" onClick={carregar} className="block min-h-[44px] font-bold underline">Tentar de novo</button>
                </div>
            )}

            {bloqueado && (
                <div className="space-y-3">
                    {(dados.bloqueios || []).map(b => (
                        <div key={b.codigo} role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5">
                            <Ban className="h-4 w-4 text-red-700 shrink-0 mt-0.5" />
                            <div className="min-w-0">
                                <p className="text-[13px] font-bold text-red-800">{b.titulo || b.texto}</p>
                                {b.titulo && <p className="text-xs text-gray-700 mt-0.5 break-words">{b.texto}</p>}
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {pode && (
                <div className="space-y-3">
                    <div className="rounded-xl border border-gray-200 p-3">
                        <p className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-2">
                            {`Sai do caixa${dono ? ` de ${dono}` : ''}${dados.caixa?.data ? ` (${diaMesDeDia(dados.caixa.data)})` : ''}`}
                        </p>
                        {(dados.pagamentos || []).length ? (
                            dados.pagamentos.map((p, i) => (
                                <div key={i} className="flex justify-between gap-3 text-sm">
                                    <span className="min-w-0 break-words text-gray-700">{p.forma || 'Pagamento'}</span>
                                    <b className="whitespace-nowrap">{reais(p.valor)}</b>
                                </div>
                            ))
                        ) : (
                            <p className="text-sm text-gray-600">Nenhum valor: só a marca de entregue.</p>
                        )}
                    </div>
                    <div className="flex items-start gap-2 rounded-xl border px-3 py-2.5 text-[13px] leading-snug bg-amber-50 border-amber-300 text-amber-900">
                        <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                        <div className="min-w-0 flex-1 break-words">
                            {dados.etapaDepois === 'ENTREGUE'
                                ? <>O pedido volta para <b>fora do caixa</b>: o cartão continua em <b>Entregue</b> e dá para lançar de novo.</>
                                : <>O pedido volta para <b>não entregue</b> e o cartão volta para <b>{dados.etapaDepoisRotulo || 'Saindo Entrega'}</b>.</>}
                            {' '}A marcação de conferido também é apagada.
                            {(dados.avisos || []).map((a, i) => <p key={i} className="mt-1">{a}</p>)}
                        </div>
                    </div>
                    <label className="block text-sm font-semibold text-gray-700">
                        Por que está desfazendo? *
                        <textarea
                            autoFocus
                            rows={3}
                            value={motivo}
                            disabled={enviando}
                            onChange={e => { setMotivo(e.target.value); setErro(''); }}
                            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); confirmar(); } }}
                            placeholder="Ex.: marquei o pedido errado"
                            maxLength={500}
                            className="mt-1 w-full border border-gray-300 rounded-lg p-2.5 text-base md:text-sm font-normal focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                        />
                    </label>
                </div>
            )}
        </JanelaCaixa>
    );
}
