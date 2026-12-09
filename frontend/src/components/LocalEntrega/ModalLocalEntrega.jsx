import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MapPin, X, Check, Loader2, AlertTriangle, Store } from 'lucide-react';
import toast from 'react-hot-toast';
import localEntregaService, { lojaVale, mensagemErroLocal } from '../../services/localEntregaService';
import { validarLinkLocalizacao } from '../CamposEnderecoEntrega';
import SeletorLocalEntrega from './SeletorLocalEntrega';
import { ESCOLHA_VAZIA, escolhaDoServidor, enderecoDoKit, mesmaEscolha, corpoDaEscolha, cadastroDoCliente, problemaDaEscolha } from './lojaUtils';

// ─────────────────────────────────────────────────────────────────────────────
// Janela "Local de entrega" de um pedido que JÁ EXISTE ("Escolher local" / "Alterar local").
//
//  - abre com o que está salvo (GET /pedidos/:id/local-entrega); pedido "falta escolher" abre sem nada marcado;
//  - "Salvar" só acende depois de escolher algo diferente do que já estava;
//  - o servidor responde se pode mexer (podeEditar/motivoBloqueio): sem permissão, em carga ou já entregue = leitura;
//  - quem mudou e quando fica registrado no servidor.
//
// Props: aberto, onFechar, pedidoId, clienteId, titulo?, subtitulo? ("Pedido #1235 · Jeff Café"),
//        cliente? (objeto com End_* para escrever "Endereço do cadastro (Araquari)"), onSalvo?(resposta)
// ─────────────────────────────────────────────────────────────────────────────

export default function ModalLocalEntrega({ aberto, onFechar, pedidoId, clienteId, titulo = 'Local de entrega', subtitulo = '', cliente = null, onSalvo = null }) {
    const [carregando, setCarregando] = useState(false);
    const [falhou, setFalhou] = useState('');
    const [dados, setDados] = useState(null);          // { podeEditar, motivoBloqueio, faltaEscolher }
    const [loja, setLoja] = useState(null);
    const [original, setOriginal] = useState(ESCOLHA_VAZIA);
    const [escolha, setEscolha] = useState(ESCOLHA_VAZIA);
    const [tentou, setTentou] = useState(false);
    const [salvando, setSalvando] = useState(false);
    const [erro, setErro] = useState('');
    const salvandoRef = useRef(false); // clique repetido antes do re-render

    useEffect(() => {
        if (!aberto) return undefined;
        setFalhou(''); setErro(''); setTentou(false); setSalvando(false); setDados(null); setLoja(null);
        setCarregando(true);
        let ativo = true;
        (async () => {
            try {
                const [d, l] = await Promise.all([
                    localEntregaService.obterDoPedido(pedidoId),
                    clienteId ? localEntregaService.obterLoja(clienteId) : Promise.resolve({ localEntrega: null }),
                ]);
                if (!ativo) return;
                const e = escolhaDoServidor(d.localEntrega, d.faltaEscolher, d.kitFesta);
                setDados(d); setLoja(l && l.localEntrega ? l.localEntrega : null);
                setOriginal(e); setEscolha(e);
            } catch (e) {
                if (ativo) setFalhou(mensagemErroLocal(e, 'Não foi possível carregar o local de entrega deste pedido.'));
            } finally {
                if (ativo) setCarregando(false);
            }
        })();
        return () => { ativo = false; };
    }, [aberto, pedidoId, clienteId]);

    if (!aberto) return null;

    const temLoja = lojaVale(loja);
    const bloqueado = !!dados && dados.podeEditar === false;
    const podeMexer = !carregando && !falhou && !!dados && !bloqueado && temLoja;
    const mudou = !mesmaEscolha(escolha, original);
    const problema = problemaDaEscolha(escolha);
    // "Marina, 09/12 14:32" — a linha do pedido guarda quem mexeu por último e quando (nunca imprimir "null")
    const ultimaAlteracao = (() => {
        const l = dados && dados.localEntrega;
        if (!l) return '';
        const quem = typeof l.atualizadoPorNome === 'string' ? l.atualizadoPorNome.trim() : '';
        const d = l.updatedAt ? new Date(l.updatedAt) : null;
        const quando = d && !isNaN(d)
            ? `${d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' })} ${d.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })}`
            : '';
        return [quem, quando].filter(Boolean).join(', ');
    })();
    const set = (parte) => { setEscolha(e => ({ ...e, ...parte })); setErro(''); };

    const salvar = async () => {
        if (salvando || salvandoRef.current) return;
        setTentou(true);
        if (problema) { setErro(problema); return; }
        const lv = validarLinkLocalizacao(escolha.link);
        salvandoRef.current = true;
        setSalvando(true); setErro('');
        try {
            const resp = await localEntregaService.salvarDoPedido(pedidoId, corpoDaEscolha(escolha, lv.valor));
            toast.success(resp && resp.gravado === false ? 'Nada mudou: o local já estava assim.' : 'Local de entrega salvo.');
            if (onSalvo) onSalvo(resp);
            onFechar();
        } catch (e) {
            setErro(mensagemErroLocal(e, 'Não foi possível salvar o local de entrega.'));
        } finally {
            salvandoRef.current = false;
            setSalvando(false);
        }
    };

    return createPortal(
        <div className="fixed inset-0 z-[9999] flex items-end md:items-center justify-center bg-black/50 p-0 md:p-4" onClick={(e) => e.stopPropagation()}>
            <div className="bg-white w-full md:max-w-md rounded-t-2xl md:rounded-2xl shadow-xl max-h-[95vh] flex flex-col" role="dialog" aria-modal="true" aria-label={titulo}>
                <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                        <div className="bg-mint p-1.5 rounded-lg shrink-0"><MapPin className="h-4 w-4 text-primary" /></div>
                        <div className="min-w-0">
                            <p className="text-sm font-bold text-gray-900 truncate">{titulo}</p>
                            {subtitulo && <p className="text-[11px] text-gray-600 truncate">{subtitulo}</p>}
                        </div>
                    </div>
                    <button type="button" onClick={onFechar} aria-label="Fechar"
                        className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-gray-500 hover:text-gray-700 rounded-full hover:bg-gray-100 shrink-0">
                        <X className="h-5 w-5" />
                    </button>
                </div>

                <div className="p-4 space-y-3 overflow-y-auto">
                    {carregando && (
                        <div className="flex items-center justify-center gap-2 py-8 text-sm text-gray-600"><Loader2 className="h-4 w-4 animate-spin" /> Carregando…</div>
                    )}

                    {falhou && (
                        <div className="text-[13px] bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2.5 flex items-start gap-2" role="alert">
                            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" /><span>{falhou}</span>
                        </div>
                    )}

                    {!carregando && !falhou && dados && !temLoja && (
                        <div className="flex items-start gap-2 text-sm bg-gray-100 border border-gray-300 text-gray-800 rounded-lg px-3 py-3">
                            <Store className="h-4 w-4 mt-0.5 shrink-0" />
                            <span>Este cliente não tem outra loja cadastrada. A entrega vai para o endereço do cadastro.</span>
                        </div>
                    )}

                    {bloqueado && (
                        <div className="flex items-start gap-2 text-[13px] bg-amber-50 border border-amber-300 text-amber-900 rounded-lg px-3 py-2.5">
                            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                            <span>{dados.motivoBloqueio || 'O local de entrega deste pedido não pode mais ser alterado.'}</span>
                        </div>
                    )}

                    {!carregando && !falhou && dados && temLoja && (
                        <SeletorLocalEntrega
                            idBase={`modal-local-${pedidoId}`}
                            loja={loja} cadastro={cadastroDoCliente(cliente)}
                            modo={escolha.modo} onModo={(modo) => set({ modo })}
                            texto={escolha.texto} onTexto={(texto) => set({ texto })}
                            cidade={escolha.cidade} onCidade={(cidade) => set({ cidade })}
                            link={escolha.link} onLink={(link) => set({ link })}
                            enderecoKit={enderecoDoKit(dados.kitFesta)}
                            erro={tentou && !escolha.modo}
                            erroCidade={tentou && escolha.modo === 'AVULSO' && !String(escolha.cidade || '').trim()}
                            disabled={!podeMexer || salvando}
                            rotulo="Entregar em"
                        />
                    )}

                    {erro && (
                        <div className="text-[13px] bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2.5 flex items-start gap-2" role="alert">
                            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" /><span>{erro}</span>
                        </div>
                    )}

                    <div className="grid grid-cols-2 gap-2 pt-1">
                        <button type="button" onClick={onFechar} disabled={salvando}
                            className="min-h-[44px] px-4 py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm">
                            {podeMexer ? 'Cancelar' : 'Fechar'}
                        </button>
                        {podeMexer && (
                            <button type="button" onClick={salvar} disabled={salvando || !escolha.modo || !mudou}
                                className="min-h-[44px] px-4 py-2 bg-primary hover:bg-primaryDark text-white rounded-full font-semibold text-sm shadow-sm inline-flex items-center justify-center gap-2 disabled:bg-gray-200 disabled:text-gray-500 disabled:shadow-none">
                                {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                                {salvando ? 'Salvando…' : 'Salvar'}
                            </button>
                        )}
                    </div>
                    {ultimaAlteracao
                        ? <p className="text-xs text-gray-600" data-testid="ultima-alteracao">Última alteração: {ultimaAlteracao}</p>
                        : (podeMexer && <p className="text-xs text-gray-600">Quem mudou e quando fica registrado.</p>)}
                </div>
            </div>
        </div>,
        document.body
    );
}
