// ─────────────────────────────────────────────────────────────────────────────
// OBSERVAÇÕES ACRESCENTADAS AO PEDIDO (até a entrega) — 12/2026
//
// São registros novos e imutáveis (app e Ana), separados de `Pedido.observacoes`:
// NÃO saem na nota, no recibo, na etiqueta nem no WhatsApp do cliente.
//
// REGRA: a tela NUNCA decide sozinha se pode adicionar. Quem decide é o servidor
// (`GET /pedidos/:id/observacoes` → `podeAdicionar` + `bloqueio`). Não recalcular aqui.
//
// Exporta:
//   • default `ObservacoesPedido`  — bloco do detalhe (aba Pedidos: incluir; consulta: só leitura)
//   • `SeloObservacoes`            — selo do cartão na lista (quantas + a última)
//   • `FaixaObservacoes`           — faixa âmbar só leitura (motorista, delivery, carga, fila do site)
// ─────────────────────────────────────────────────────────────────────────────
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MessageSquarePlus, Plus, Loader2, Lock, AlertTriangle, Bot } from 'lucide-react';
import toast from 'react-hot-toast';
import pedidoService from '../services/pedidoService';

const LIMITE_PADRAO = 500;

export const fmtQuandoObs = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export const autorObs = (o) => (o?.origem === 'ANA' ? 'Ana (WhatsApp)' : (o?.autorNome || 'Autor não registrado'));

export const rotuloQtdObs = (n) => `${n} ${n === 1 ? 'informação' : 'informações'}`;

const MSG_CHAVE_REUTILIZADA = 'Não foi salvo: este envio se confundiu com um anterior. Seu texto continua aqui — confira a lista acima e toque em Salvar de novo.';

// Frase quando o servidor bloqueia. A mensagem dele manda; o mapa é só reserva.
const FRASE_BLOQUEIO = {
    PEDIDO_ENTREGUE: 'Pedido entregue: não aceita mais informações.',
    PEDIDO_DEVOLVIDO: 'Pedido devolvido: não aceita mais informações.',
    PEDIDO_CANCELADO: 'Pedido cancelado: não aceita mais informações.',
    PEDIDO_ENCERRADO: 'Pedido encerrado: não aceita mais informações.',
    LIMITE_OBSERVACOES: 'Este pedido chegou ao limite de informações.',
};
const fraseBloqueio = (b) => (b ? (b.mensagem || FRASE_BLOQUEIO[b.code] || 'Este pedido não aceita mais informações.') : null);

// Identifica o ENVIO (não o pedido): repetir o mesmo texto depois de um erro de rede usa a
// mesma chave (o servidor não grava em dobro); texto alterado ganha chave nova — a mesma chave
// com outro texto é recusada pelo servidor (409 CHAVE_REUTILIZADA).
const novaChaveEnvio = () => globalThis.crypto?.randomUUID?.()
    || `obs-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

const Autor = ({ obs }) => (
    <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5 min-w-0">
        {obs.origem === 'ANA' ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-mint text-primaryDark text-[11px] font-bold">
                <Bot className="h-3 w-3 shrink-0" aria-hidden="true" /> Ana
            </span>
        ) : (
            <span className="font-semibold text-gray-800 break-words min-w-0">{autorObs(obs)}</span>
        )}
        {fmtQuandoObs(obs.criadoEm) && <span className="text-gray-600 tabular-nums">{fmtQuandoObs(obs.criadoEm)}</span>}
    </span>
);

const Lista = ({ itens }) => (
    <ul className="divide-y divide-gray-100">
        {itens.map((o, i) => (
            <li key={o.id || i} className="py-2.5 first:pt-0 last:pb-0" data-observacao-item>
                <p className="text-sm text-gray-900 whitespace-pre-wrap [overflow-wrap:anywhere]">{o.texto}</p>
                <p className="mt-1 text-xs"><Autor obs={o} /></p>
            </li>
        ))}
    </ul>
);

/** Selo do cartão da lista: quantas informações + a última. Tocar abre o detalhe. */
export const SeloObservacoes = ({ observacoes, onClick, className = '' }) => {
    const itens = Array.isArray(observacoes) ? observacoes : [];
    if (itens.length === 0) return null;
    const ultima = itens[itens.length - 1]; // o servidor manda em ordem crescente
    return (
        <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onClick?.(); }}
            className={`raio-proprio block w-full text-left min-h-[44px] rounded-lg border border-amber-200 bg-amber-50 hover:bg-amber-100 px-2.5 py-2 ${className}`}
            data-selo-observacoes
        >
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300 text-[11px] font-bold">
                    <MessageSquarePlus className="h-3 w-3 shrink-0" aria-hidden="true" />
                    {rotuloQtdObs(itens.length)}
                </span>
                <span className="text-[11px] text-gray-600 break-words min-w-0">
                    {autorObs(ultima)}{fmtQuandoObs(ultima.criadoEm) ? ` · ${fmtQuandoObs(ultima.criadoEm)}` : ''}
                </span>
            </span>
            <span className="mt-1 text-xs text-gray-900 line-clamp-2 whitespace-pre-line [overflow-wrap:anywhere]">{ultima.texto}</span>
        </button>
    );
};

/** Faixa âmbar SOMENTE LEITURA com todas as informações, sem cortar texto. */
export const FaixaObservacoes = ({ observacoes, className = '' }) => {
    const itens = Array.isArray(observacoes) ? observacoes : [];
    if (itens.length === 0) return null;
    return (
        <div className={`rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-left ${className}`} data-faixa-observacoes>
            <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-amber-800">
                <MessageSquarePlus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {itens.length === 1 ? 'Informação acrescentada' : `${itens.length} informações acrescentadas`}
            </p>
            <ul className="mt-1 divide-y divide-amber-200">
                {itens.map((o, i) => (
                    <li key={o.id || i} className="py-1.5 first:pt-0 last:pb-0">
                        <p className="text-sm font-medium not-italic text-gray-900 leading-snug whitespace-pre-wrap [overflow-wrap:anywhere]">{o.texto}</p>
                        <p className="text-[11px] not-italic font-normal text-gray-600 break-words">
                            {autorObs(o)}{fmtQuandoObs(o.criadoEm) ? ` · ${fmtQuandoObs(o.criadoEm)}` : ''}
                        </p>
                    </li>
                ))}
            </ul>
        </div>
    );
};

const Cabecalho = ({ qtd }) => (
    <div className="flex items-center gap-2 px-3 sm:px-4 py-3 border-b border-gray-100">
        <MessageSquarePlus className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
        <span className="text-xs font-bold uppercase tracking-widest text-gray-600 min-w-0">Informações acrescentadas</span>
        {qtd > 0 && <span className="ml-auto px-2 py-0.5 rounded-full bg-amber-100 text-amber-700 text-xs font-semibold tabular-nums">{qtd}</span>}
    </div>
);

const AvisoInterno = () => (
    <p className="text-xs text-gray-600">Uso interno: não sai na nota nem vai ao cliente.</p>
);

/**
 * Props:
 *  - pedidoId          (modo com inclusão) busca no servidor ao abrir
 *  - observacoes       lista que a tela dona já tem (aparece enquanto o servidor responde)
 *  - somenteLeitura    só mostra a lista recebida; some quando não há nenhuma
 *  - chaveAtualizacao  mude para perguntar de novo ao servidor (ex.: o pedido foi entregue)
 *  - onMudou(lista, houveGravacao)  mantém a lista/histórico da tela dona em dia
 * Quem usa deve passar `key={pedidoId}` para o rascunho não vazar entre pedidos.
 */
const ObservacoesPedido = ({ pedidoId, observacoes, somenteLeitura = false, chaveAtualizacao, onMudou }) => {
    const [dados, setDados] = useState(null);
    const [carregando, setCarregando] = useState(!somenteLeitura);
    const [falhaCarga, setFalhaCarga] = useState(false);
    const [aberto, setAberto] = useState(false);
    const [texto, setTexto] = useState('');
    const [salvando, setSalvando] = useState(false);
    const [erro, setErro] = useState(null);

    const sequencia = useRef(0);
    const chaves = useRef(new Map());    // texto enviado → chave daquele envio (até gravar ou cancelar)
    const gravando = useRef(false);      // trava do clique duplo (o estado do React chega tarde)
    const avisarDona = useRef(onMudou);
    avisarDona.current = onMudou;
    const formRef = useRef(null);
    const botaoAbrirRef = useRef(null);
    const focarBotao = useRef(false);
    const avisoRef = useRef(null);       // frase de bloqueio (recebe o cursor quando o botão some)
    const acabouDeGravar = useRef(false);

    const carregar = useCallback(async ({ houveGravacao = false } = {}) => {
        if (somenteLeitura || !pedidoId) return;
        const minha = ++sequencia.current;
        setCarregando(true);
        try {
            const d = await pedidoService.listarObservacoes(pedidoId);
            if (minha !== sequencia.current) return;
            if (!Array.isArray(d?.observacoesAdicionais)) throw new Error('formato');
            setDados(d);
            setFalhaCarga(false);
            avisarDona.current?.(d.observacoesAdicionais, houveGravacao);
        } catch {
            if (minha !== sequencia.current) return;
            // Sem resposta do servidor a tela não oferece o botão (não decide sozinha)
            setDados(prev => (prev ? { ...prev, podeAdicionar: false, bloqueio: null } : null));
            setFalhaCarga(true);
        } finally {
            if (minha === sequencia.current) setCarregando(false);
        }
    }, [pedidoId, somenteLeitura]);

    useEffect(() => { carregar(); }, [carregar, chaveAtualizacao]);

    // Formulário aberto ou com erro: mensagem e botões à vista (celular). `dados` entra porque a
    // lista recarregada depois de uma recusa empurra o formulário para trás do rodapé.
    useEffect(() => {
        if (aberto) formRef.current?.scrollIntoView({ block: 'nearest' });
    }, [aberto, erro, dados]);

    // Fechou/gravou: o cursor volta para o botão de adicionar (foco nunca some)
    useEffect(() => {
        if (!aberto && focarBotao.current && botaoAbrirRef.current) {
            focarBotao.current = false;
            botaoAbrirRef.current.focus({ preventScroll: true });
        }
        // Gravou a última que cabia (ou o pedido deixou de aceitar): quando o servidor responde,
        // o botão some — o cursor vai para o aviso em vez de se perder na página
        if (acabouDeGravar.current && !carregando) {
            acabouDeGravar.current = false;
            const comFoco = document.activeElement;
            if (!comFoco || comFoco === document.body) avisoRef.current?.focus();
        }
    });

    const itens = dados?.observacoesAdicionais || (Array.isArray(observacoes) ? observacoes : []);

    if (somenteLeitura) {
        if (itens.length === 0) return null;
        return (
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm" data-observacoes-pedido="leitura">
                <Cabecalho qtd={itens.length} />
                <div className="p-3 sm:p-4 space-y-3">
                    <Lista itens={itens} />
                    <AvisoInterno />
                </div>
            </div>
        );
    }

    const podeAdicionar = dados?.podeAdicionar === true;
    const bloqueio = dados?.bloqueio || null;
    const limite = Number(dados?.limiteCaracteres) || LIMITE_PADRAO;
    const limpo = texto.replace(/\r\n/g, '\n').trim();
    const passou = limpo.length > limite;
    const rascunhoPreso = aberto && !podeAdicionar && !!limpo; // bloqueou com texto digitado

    const fechar = () => {
        if (gravando.current) return;
        setAberto(false);
        setTexto('');
        setErro(null);
        chaves.current.clear();
        focarBotao.current = true;
    };

    const salvar = async () => {
        if (gravando.current) return;
        if (!limpo) { setErro('Escreva a informação antes de salvar.'); return; }
        if (passou) { setErro(`O texto passou de ${limite} caracteres.`); return; }
        if (!chaves.current.has(limpo)) chaves.current.set(limpo, novaChaveEnvio());
        gravando.current = true;
        setSalvando(true);
        setErro(null);
        try {
            const r = await pedidoService.adicionarObservacao(pedidoId, { texto: limpo, idempotencyKey: chaves.current.get(limpo) });
            if (r?.gravado === false) throw new Error('nao-gravado');
            const nova = Array.isArray(r?.observacoesAdicionais)
                ? r.observacoesAdicionais
                : [...itens.filter(o => o.id !== r?.observacao?.id), ...(r?.observacao ? [r.observacao] : [])];
            setDados(prev => ({ ...(prev || {}), observacoesAdicionais: nova }));
            avisarDona.current?.(nova, true);
            gravando.current = false;
            acabouDeGravar.current = true;
            fechar();
            toast.success('Informação adicionada.');
            carregar(); // o servidor diz se ainda aceita (ex.: limite)
        } catch (e) {
            const status = e?.response?.status;
            const msg = e?.response?.data?.error;
            if (status === 409 && e.response.data?.code === 'CHAVE_REUTILIZADA') {
                chaves.current.delete(limpo);          // o próximo Salvar vai com chave nova
                setErro(MSG_CHAVE_REUTILIZADA);        // o texto continua no campo
                carregar({ houveGravacao: true });     // mostra o que o servidor já tem
            } else if (status === 409) {
                setErro(msg || FRASE_BLOQUEIO[e.response.data?.code] || 'Este pedido não aceita mais informações.');
                carregar({ houveGravacao: true }); // recarrega: o texto digitado continua na tela
            } else if (status === 403) {
                setErro(msg || 'Você não tem permissão para adicionar informação neste pedido.');
                carregar();
            } else if (status === 400 || status === 404) {
                setErro(msg || 'Não foi possível salvar esta informação.');
            } else {
                setErro('Não deu para salvar. Confira a internet e toque em Salvar de novo — seu texto continua aqui.');
            }
        } finally {
            gravando.current = false;
            setSalvando(false);
        }
    };

    const aoTeclar = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); fechar(); }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); salvar(); }
    };

    // Pedido sem nada, sem permissão e sem bloqueio: não ocupa espaço à toa
    if (dados && !falhaCarga && itens.length === 0 && !podeAdicionar && !bloqueio && !aberto) return null;

    return (
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm" data-observacoes-pedido="edicao">
            <Cabecalho qtd={itens.length} />
            <div className="p-3 sm:p-4 space-y-3">
                {itens.length > 0
                    ? <Lista itens={itens} />
                    : !carregando && !falhaCarga && <p className="text-sm text-gray-600">Nenhuma informação acrescentada.</p>}

                {carregando && !dados && (
                    <p className="flex items-center gap-2 text-xs text-gray-600" role="status">
                        <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" /> Conferindo…
                    </p>
                )}

                {falhaCarga && !carregando && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2" role="alert">
                        <p className="flex items-start gap-2 text-xs text-amber-900 min-w-0 flex-1 basis-48">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                            <span>Não deu para conferir as informações deste pedido agora.</span>
                        </p>
                        <button type="button" onClick={() => carregar()}
                            className="min-h-[44px] px-4 py-2 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full text-xs font-semibold">
                            Tentar de novo
                        </button>
                    </div>
                )}

                {bloqueio && (
                    <p ref={avisoRef} tabIndex={-1} className="flex items-start gap-2 rounded-lg bg-gray-100 border border-gray-200 px-3 py-2 text-sm text-gray-700 focus:outline-none focus:ring-2 focus:ring-primary" role="status" data-observacoes-bloqueio>
                        <Lock className="h-4 w-4 shrink-0 mt-0.5 text-gray-500" aria-hidden="true" />
                        <span className="min-w-0 break-words">{fraseBloqueio(bloqueio)}</span>
                    </p>
                )}

                {/* Botões alinhados à ESQUERDA: no celular o canto direito é do Luke */}
                {podeAdicionar && !aberto && (
                    <button
                        ref={botaoAbrirRef}
                        type="button"
                        onClick={() => { setErro(null); setAberto(true); }}
                        className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full text-sm font-semibold"
                        data-adicionar-observacao
                    >
                        <Plus className="h-4 w-4" aria-hidden="true" /> Adicionar observação
                    </button>
                )}

                {aberto && (podeAdicionar || rascunhoPreso) && (
                    <div ref={formRef} className="space-y-2" data-form-observacao>
                        <textarea
                            autoFocus
                            rows={4}
                            value={texto}
                            readOnly={!podeAdicionar || salvando}
                            onChange={e => { setTexto(e.target.value); if (erro) setErro(null); }}
                            onKeyDown={aoTeclar}
                            placeholder="Ex.: entregar pela porta dos fundos; falar com a Maria."
                            aria-label="Nova informação do pedido"
                            className={`w-full border rounded-md px-3 py-2 text-base md:text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none ${passou ? 'border-red-400' : 'border-gray-300'} ${!podeAdicionar ? 'bg-gray-50' : 'bg-white'}`}
                        />
                        <p className={`text-xs tabular-nums ${passou ? 'font-bold text-red-700' : 'text-gray-600'}`}>
                            {limpo.length}/{limite} caracteres{passou ? ' — encurte o texto para salvar' : ''}
                        </p>
                        {rascunhoPreso && (
                            <p className="text-xs font-semibold text-amber-800">Seu texto não foi salvo. Copie se precisar passar a informação por outro caminho.</p>
                        )}
                        {erro && erro !== fraseBloqueio(bloqueio) && <p className="text-sm font-semibold text-red-700 break-words" role="alert">{erro}</p>}
                        <div className="flex flex-wrap gap-2">
                            {podeAdicionar && (
                                <button type="button" onClick={salvar} disabled={salvando || !limpo || passou}
                                    className="inline-flex items-center gap-1.5 min-h-[44px] px-5 py-2 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm text-sm font-semibold disabled:opacity-50"
                                    data-salvar-observacao>
                                    {salvando && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                                    {salvando ? 'Salvando…' : 'Salvar'}
                                </button>
                            )}
                            <button type="button" onClick={fechar} disabled={salvando}
                                className="min-h-[44px] px-4 py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full text-sm font-medium disabled:opacity-50">
                                {podeAdicionar ? 'Cancelar' : 'Descartar texto'}
                            </button>
                        </div>
                    </div>
                )}

                <AvisoInterno />
            </div>
        </div>
    );
};

export default ObservacoesPedido;
