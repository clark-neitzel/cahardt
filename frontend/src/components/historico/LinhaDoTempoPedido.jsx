// ─────────────────────────────────────────────────────────────────────────────
// LINHA DO TEMPO DO PEDIDO — componente ÚNICO (Fase 1 do histórico do pedido, 12/2026)
//
// Usado pelas DUAS telas de detalhe do pedido:
//   • Pedidos → popup de detalhes  (`pages/Pedidos/ListaPedidos.jsx`)
//   • Atendimentos → consulta      (`pages/Atendimentos/ModalPedidoConsulta.jsx`)
// Mudou aqui, mudou nas duas — era exatamente o que as duas cópias antigas impediam.
//
// De onde vêm as linhas:
//   1. SERVIDOR: `GET /api/pedidos/:id/historico` (hook `usePedidoHistorico`) — hoje a
//      cadeia financeira (boleto, QR, cobrança na rota, baixa, desconto, estorno, quitação).
//   2. LOCAL (provisório até a Fase 2): o resto (criação, carga, entrega, devolução...),
//      montado de `GET /api/pedidos/:id` por `montarLinhaDoTempo(..., { semFinanceiro })`.
// As duas listas são mescladas por data sem reembaralhar a ordem do servidor.
//
// Leitura de relance (pedido do dono: "bater o olho e saber o que aconteceu, quem fez, por
// onde, com o documento à mão"): cada linha tem o FATO em destaque (título), logo abaixo
// QUEM e ONDE sempre visíveis, e o documento que prova o fato como botão — sem rolagem
// interna e sem texto cortado (tudo quebra linha).
//
// Falha da rota: a tela continua com as linhas locais + aviso com "Tentar novamente".
// Nunca tela quebrada.
// ─────────────────────────────────────────────────────────────────────────────
import React, { useMemo } from 'react';
import {
    Clock, FileText, Truck, PackageCheck, CircleDollarSign, Receipt, MessageCircle,
    User, Bot, Compass, QrCode, ExternalLink, AlertTriangle, RefreshCw, Loader2, Info, ChevronDown,
} from 'lucide-react';
import usePedidoHistorico from '../../hooks/usePedidoHistorico';
import {
    fmtMoeda, montarLinhaDoTempo, avisosDaLinhaDoTempo, mesclarEventos, partesDataEvento,
} from '../../pages/Atendimentos/linhaDoTempoPedido';

// Categoria → rótulo curto + ícone (catálogo fechado do backend: historicoCatalogo.js)
const CATEGORIAS = {
    PEDIDO: { rotulo: 'Pedido', Icone: FileText },
    LOGISTICA: { rotulo: 'Logística', Icone: Truck },
    ENTREGA: { rotulo: 'Entrega', Icone: PackageCheck },
    FINANCEIRO: { rotulo: 'Financeiro', Icone: CircleDollarSign },
    FISCAL: { rotulo: 'Fiscal', Icone: Receipt },
    COMUNICACAO: { rotulo: 'Comunicação', Icone: MessageCircle },
};
const CATEGORIA_PADRAO = { rotulo: 'Outro', Icone: FileText };

// Tom do evento → cor do marcador. Nunca muda as cores semânticas de status.
const TOM_MARCADOR = {
    normal: 'bg-mint text-primaryDark',
    ouro: 'bg-[#f3e9cf] text-[#7a5c17]',
    vermelho: 'bg-red-100 text-red-700',
    aviso: 'bg-amber-100 text-amber-700',
};

const ROTULO_DOCUMENTO = { BOLETO: 'Boleto', COMPROVANTE: 'Comprovante', NFE_PDF: 'Nota fiscal (PDF)', NFE_XML: 'Nota fiscal (XML)', LINK_PAGAMENTO: 'Link de pagamento' };

// Situação financeira → badge (cores do design system; desconhecida = cinza)
function badgeSituacao(txt) {
    const t = String(txt || '').toUpperCase();
    if (/CANCEL|VENCID|ATRAS/.test(t)) return 'bg-red-100 text-red-700';
    if (/PARCIAL/.test(t)) return 'bg-yellow-100 text-yellow-800';
    if (/QUIT|PAGO|PAGA/.test(t)) return 'bg-green-100 text-green-800';
    if (/ABERT|PENDENT/.test(t)) return 'bg-blue-100 text-blue-800';
    return 'bg-gray-100 text-gray-700';
}
function rotuloSituacao(txt) {
    const t = String(txt || '').replace(/_/g, ' ').trim().toLowerCase();
    return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}

// O valor do evento já aparece no título quando o servidor o escreve na frase — não repetir.
function tituloJaTemValor(e) {
    if (e.valor == null) return true;
    const n = Number(e.valor);
    if (Number.isNaN(n)) return true;
    const txt = n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return String(e.titulo || '').includes(txt);
}

// "Entrega" na categoria e "Entrega" no onde = a mesma informação duas vezes: mostra só uma.
const semAcento = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const mesmoRotulo = (a, b) => !!b && (semAcento(a) === semAcento(b) || semAcento(b) === `${semAcento(a)}s`);

const Quem = ({ quem }) => {
    if (!quem) return null;
    const tipo = quem.tipo;
    if (tipo === 'DESCONHECIDO' || (!quem.nome && tipo === 'USUARIO')) {
        return <span className="text-xs italic text-gray-500">autor não registrado</span>;
    }
    const automatico = tipo === 'SISTEMA' || tipo === 'WEBHOOK';
    const Icone = automatico ? Bot : User;
    const nome = quem.nome || (automatico ? 'Automático' : tipo === 'CLIENTE' ? 'Cliente' : '—');
    return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-gray-800 min-w-0">
            <Icone className="h-3.5 w-3.5 shrink-0 text-gray-500" aria-hidden="true" />
            <span className="break-words min-w-0">{nome}</span>
        </span>
    );
};

const Evento = ({ e, ultimo, onVerQr }) => {
    const cat = CATEGORIAS[e.categoria] || CATEGORIA_PADRAO;
    const Icone = cat.Icone;
    const tom = TOM_MARCADOR[e.tom] ? e.tom : 'normal';
    const { dia, hora } = partesDataEvento(e);
    const docs = (e.documentos || []).filter(d => d?.url);
    const podeVerQr = e.acao?.tipo === 'VER_QR' && e.acao.cobrancaId && typeof onVerQr === 'function';
    // Caixa amarela só para o aviso montado aqui (divergência de PIX). Evento do servidor com tom
    // "aviso" (ex.: boleto cancelado) é um fato normal da cadeia: só o marcador fica âmbar.
    const aviso = !!e.local && e.tom === 'aviso';

    const corpo = (<>
        <div className="flex items-start justify-between gap-3">
            <p className={`text-sm font-bold leading-snug break-words min-w-0 ${aviso ? 'text-amber-900' : 'text-gray-900'}`}>{e.titulo}</p>
            {!tituloJaTemValor(e) && (
                <span className="shrink-0 text-sm font-bold tabular-nums text-gray-900 whitespace-nowrap">{fmtMoeda(e.valor)}</span>
            )}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1">
            {/* Celular: data aqui (a coluna da data só existe a partir de sm) */}
            <span className="sm:hidden text-xs font-semibold text-gray-700 tabular-nums">
                {dia}{hora ? ` · ${hora}` : ' · sem hora registrada'}
            </span>
            <Quem quem={e.quem} />
            {e.onde?.rotulo && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-mint/70 text-primaryDark text-xs font-semibold">
                    <Compass className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="break-words min-w-0">{e.onde.rotulo}</span>
                </span>
            )}
            {!mesmoRotulo(cat.rotulo, e.onde?.rotulo) && (
                <span className="text-[11px] font-bold uppercase tracking-wide text-gray-600">{cat.rotulo}</span>
            )}
            {e.origemDado === 'DEDUZIDO' && (
                <span className="px-1.5 py-0.5 rounded border border-dashed border-gray-400 text-gray-700 text-[11px] font-semibold">deduzido</span>
            )}
        </div>
        {e.detalhe && <p className="mt-1.5 text-xs text-gray-600 leading-relaxed break-words whitespace-pre-line">{e.detalhe}</p>}
        {(docs.length > 0 || podeVerQr) && (
            <div className="mt-2 flex flex-wrap gap-2">
                {docs.map((d, i) => (
                    <a key={`${d.tipo || 'doc'}-${i}`} href={d.url} target="_blank" rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full text-xs font-semibold max-w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1">
                        <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span className="break-words min-w-0">{d.rotulo || ROTULO_DOCUMENTO[d.tipo] || 'Documento'}</span>
                        <ExternalLink className="h-3 w-3 shrink-0 opacity-70" aria-hidden="true" />
                    </a>
                ))}
                {podeVerQr && (
                    <button type="button" onClick={() => onVerQr(e.acao.cobrancaId)}
                        className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1">
                        <QrCode className="h-3.5 w-3.5" aria-hidden="true" /> Ver QR novamente
                    </button>
                )}
            </div>
        )}
    </>);

    return (
        <li className="flex gap-3">
            {/* Data/hora — coluna à esquerda do trilho (a partir de sm) */}
            <div className="hidden sm:block w-[5.5rem] shrink-0 text-right pt-1">
                <p className="text-xs font-semibold text-gray-800 tabular-nums">{dia}</p>
                <p className="text-xs text-gray-600 tabular-nums">{hora || 'sem hora'}</p>
            </div>
            {/* Trilho: marcador + linha até o próximo evento (no fluxo normal, sem posição absoluta) */}
            <div className="flex flex-col items-center shrink-0">
                <span className={`flex h-7 w-7 items-center justify-center rounded-full ${TOM_MARCADOR[tom]}`} role="img" aria-label={cat.rotulo}>
                    <Icone className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
                {!ultimo && <span className="mt-1 w-px flex-1 bg-gray-200" aria-hidden="true" />}
            </div>
            <div className={`min-w-0 flex-1 ${ultimo ? '' : 'pb-4'}`}>
                {aviso
                    ? <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">{corpo}</div>
                    : corpo}
            </div>
        </li>
    );
};

/**
 * Props:
 *  - pedidoId   id do pedido (busca o histórico no servidor)
 *  - pedido     detalhe completo (`GET /pedidos/:id`) — fonte das linhas locais e dos avisos
 *  - atendimentos  (opcional) atendimentos ligados ao pedido
 *  - onVerQr(cobrancaId)  abre o QR PIX já gerado (a tela dona do modal decide como)
 *  - chaveAtualizacao  (opcional) mude para buscar o histórico de novo
 */
const LinhaDoTempoPedido = ({ pedidoId, pedido, atendimentos, onVerQr, chaveAtualizacao }) => {
    const { dados, carregando, erro, recarregar } = usePedidoHistorico(pedidoId, chaveAtualizacao);

    const eventos = useMemo(() => {
        const locais = montarLinhaDoTempo(pedido, atendimentos, { semFinanceiro: true });
        return mesclarEventos(dados?.eventos, locais);
    }, [pedido, atendimentos, dados]);

    const avisosLocais = useMemo(() => avisosDaLinhaDoTempo(pedido), [pedido]);
    const avisosServidor = dados?.avisos || [];
    // A lacuna "FASE_1_SO_FINANCEIRO" diz que criação/entrega/etc. "não estão aqui" — mas esta tela
    // junta esses fatos do detalhe do pedido, então o texto confundiria. Fora até a Fase 2.
    const lacunas = (dados?.lacunas || []).filter(l => l?.codigo !== 'FASE_1_SO_FINANCEIRO');
    const temDeduzido = eventos.some(e => e.origemDado === 'DEDUZIDO');
    const resumo = dados?.resumo;
    const itensResumo = resumo ? [
        ['Total', resumo.valorTotal], ['Pago', resumo.valorPago], ['Em aberto', resumo.saldoAberto],
    ].filter(([, v]) => v != null && !Number.isNaN(Number(v))) : [];
    const situacao = rotuloSituacao(resumo?.situacaoFinanceira);

    return (
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm">
            <div className="flex items-center gap-2 px-4 py-3 border-b border-gray-100">
                <Clock className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                <span className="text-xs font-bold uppercase tracking-widest text-gray-600">O que aconteceu com este pedido</span>
            </div>
            <div className="p-3 sm:p-4">

                {(situacao || itensResumo.length > 0) && (
                    <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg bg-gray-50 border border-gray-100 px-3 py-2">
                        {situacao && (
                            <span className={`px-2 py-0.5 text-xs font-semibold rounded-full ${badgeSituacao(resumo.situacaoFinanceira)}`}>{situacao}</span>
                        )}
                        {itensResumo.map(([rotulo, v]) => (
                            <span key={rotulo} className="text-xs text-gray-600">
                                {rotulo} <b className="text-gray-900 tabular-nums">{fmtMoeda(v)}</b>
                            </span>
                        ))}
                    </div>
                )}

                {carregando && (
                    <p className="mb-3 flex items-center gap-2 text-xs text-gray-600" role="status">
                        <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" />
                        Buscando boletos, cobranças e baixas…
                    </p>
                )}

                {erro && !carregando && (
                    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2" role="alert">
                        <p className="flex items-start gap-2 text-xs text-amber-900 min-w-0 flex-1 basis-56">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                            <span>
                                {erro === 'SEM_PERMISSAO'
                                    ? 'Você não tem permissão para ver o histórico financeiro deste pedido.'
                                    : 'Não foi possível carregar o histórico financeiro (boletos, cobranças e baixas). Os demais acontecimentos estão abaixo.'}
                            </span>
                        </p>
                        {erro !== 'SEM_PERMISSAO' && (
                            <button type="button" onClick={recarregar}
                                className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full text-xs font-semibold shrink-0">
                                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Tentar novamente
                            </button>
                        )}
                    </div>
                )}

                {avisosServidor.map((a, i) => (
                    <p key={`${a.codigo || 'aviso'}-${i}`} className="mb-3 flex items-start gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900 break-words">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" /><span className="min-w-0">{a.texto}</span>
                    </p>
                ))}

                {eventos.length === 0 ? (
                    <p className="text-sm text-gray-600">Nada registrado até agora além da criação do pedido.</p>
                ) : (
                    <ol>
                        {eventos.map((e, i) => (
                            <Evento key={e.id || i} e={e} ultimo={i === eventos.length - 1} onVerQr={onVerQr} />
                        ))}
                    </ol>
                )}

                {(lacunas.length > 0 || temDeduzido) && (
                    <div className="mt-4 space-y-1.5">
                        {lacunas.map((l, i) => (
                            <p key={`${l.codigo || 'lacuna'}-${i}`} className="flex items-start gap-2 text-xs text-gray-600 break-words">
                                <Info className="h-3.5 w-3.5 shrink-0 mt-0.5 text-gray-500" aria-hidden="true" /><span className="min-w-0">{l.texto}</span>
                            </p>
                        ))}
                        {temDeduzido && (
                            <p className="flex items-start gap-2 text-xs text-gray-600 break-words">
                                <Info className="h-3.5 w-3.5 shrink-0 mt-0.5 text-gray-500" aria-hidden="true" />
                                <span className="min-w-0"><b>Deduzido</b> = o sistema não guardou este fato na época; foi concluído pelos horários dos outros registros.</span>
                            </p>
                        )}
                    </div>
                )}

                {avisosLocais.length > 0 && (
                    <details className="group mt-3 border-t border-gray-100 pt-1">
                        <summary className="flex items-center gap-1.5 min-h-[44px] cursor-pointer list-none text-xs font-semibold text-primary [&::-webkit-details-marker]:hidden">
                            <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" aria-hidden="true" />
                            Como ler esta linha do tempo
                        </summary>
                        <div className="space-y-2 pb-1">
                            {avisosLocais.map((aviso, i) => (
                                <p key={i} className="text-xs text-gray-600 leading-relaxed break-words">{aviso}</p>
                            ))}
                        </div>
                    </details>
                )}
            </div>
        </div>
    );
};

export default LinhaDoTempoPedido;
