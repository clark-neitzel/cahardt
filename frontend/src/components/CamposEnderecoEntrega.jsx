import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { MapPin, X, Check, Loader2, AlertTriangle, Info, Store, ExternalLink } from 'lucide-react';
import toast from 'react-hot-toast';
import pedidoService from '../services/pedidoService';
import kitFestaService from '../services/kitFestaService';

// ─────────────────────────────────────────────────────────────────────────────
// Endereço de entrega + link da localização do PEDIDO (Kit Festa e pedido comum).
//
//  - CamposEnderecoEntrega: os dois campos (usado no NovoPedido, logo abaixo do horário,
//    e dentro do modal).
//  - ModalEnderecoEntrega:  editar depois que o pedido existe (aba Pedidos do Kit Festa,
//    lista de Pedidos, Delivery). Pergunta ao servidor se pode editar (podeEditar).
//
// IMPORTANTE: isto aparece só para a equipe do escritório/Delivery. O motorista e o mapa
// continuam usando o endereço do CADASTRO do cliente — o aviso abaixo diz isso na tela.
// ─────────────────────────────────────────────────────────────────────────────

export const MAX_ENDERECO = 500;
export const AVISO_MOTORISTA = 'Esta informação aparece para a equipe do escritório/Delivery. O motorista e o mapa ainda usam o endereço do cadastro.';

/** true só para link http(s) — é a única condição para renderizar href. */
export const linkHttpSeguro = (l) => typeof l === 'string' && /^https?:\/\//i.test(l.trim());

/**
 * Valida o link digitado (mesma regra do servidor).
 * Devolve { ok, valor, erro }. valor = link pronto para gravar ('' = sem link).
 * Sem esquema, mas com cara de domínio (www.x.com, maps.app.goo.gl/abc) → prefixa https://
 */
export function validarLinkLocalizacao(bruto) {
    const v = typeof bruto === 'string' ? bruto.trim() : '';
    if (!v) return { ok: true, valor: '', erro: null };
    const falha = (erro) => ({ ok: false, valor: v, erro });
    if (v.length > MAX_ENDERECO) return falha(`O link passa de ${MAX_ENDERECO} caracteres.`);
    if (/\s/.test(v) || v.includes('\u0000')) return falha('O link não pode ter espaços nem quebra de linha. Cole só o endereço do link.');
    let candidato = v;
    if (!/^https?:\/\//i.test(v)) {
        // "javascript:", "data:", "file:"… (mas "dominio.com:8080" é domínio com porta, passa)
        if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(v)) return falha('O link precisa começar com http:// ou https://.');
        if (/^www\./i.test(v) || /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?([/?#]|$)/i.test(v)) candidato = `https://${v}`;
        else return falha('Link inválido. Cole o endereço completo (ex.: https://maps.app.goo.gl/abc123).');
    }
    try {
        const u = new URL(candidato);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return falha('O link precisa começar com http:// ou https://.');
        if (u.username || u.password) return falha('Link com usuário e senha não é aceito.');
        if (!u.hostname.includes('.') && u.hostname !== 'localhost') return falha('Link inválido. Cole o endereço completo (ex.: https://maps.app.goo.gl/abc123).');
    } catch {
        return falha('Link inválido. Cole o endereço completo (ex.: https://maps.app.goo.gl/abc123).');
    }
    return { ok: true, valor: candidato, erro: null };
}

const CLASSE_CAMPO = 'w-full border border-gray-300 rounded-md px-3 py-2 bg-white text-base md:text-sm text-gray-900 placeholder-gray-400 focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none disabled:bg-gray-50 disabled:text-gray-600';

/** Aviso fixo: o motorista não vê. `discreto` = só uma linha de texto (NovoPedido). */
export function AvisoMotorista({ discreto = false }) {
    if (discreto) {
        return (
            <p className="flex items-start gap-1.5 text-[11px] leading-snug text-gray-600">
                <Info className="h-3.5 w-3.5 shrink-0 mt-px text-gray-500" />
                <span>{AVISO_MOTORISTA}</span>
            </p>
        );
    }
    return (
        <div className="flex items-start gap-2 text-xs leading-snug bg-amber-50 border border-amber-200 text-amber-900 rounded-lg px-3 py-2">
            <Info className="h-4 w-4 shrink-0 mt-px text-amber-700" />
            <span>{AVISO_MOTORISTA}</span>
        </div>
    );
}

/**
 * Os dois campos. Controlado pelo pai (texto/link + onTexto/onLink).
 *   obrigatorio  marca o endereço com * (Kit Festa de entrega)
 *   compacto     rótulos pequenos e aviso em uma linha (formulário do NovoPedido)
 */
export default function CamposEnderecoEntrega({
    texto = '', link = '', onTexto, onLink,
    obrigatorio = false, disabled = false, compacto = false,
    idBase = 'endereco-entrega', autoFocus = false, mostrarAviso = true, className = ''
}) {
    const t = typeof texto === 'string' ? texto : '';
    const l = typeof link === 'string' ? link : '';
    const val = validarLinkLocalizacao(l);
    const rotulo = compacto ? 'text-xs text-gray-500 font-medium' : 'block text-sm font-medium text-gray-700 mb-1';

    return (
        <div className={`space-y-3 ${className}`}>
            <div>
                <label htmlFor={`${idBase}-texto`} className={rotulo}>
                    Endereço de entrega {obrigatorio ? <span className="text-red-600">*</span> : <span className="text-gray-500">(opcional)</span>}
                </label>
                <textarea
                    id={`${idBase}-texto`}
                    rows={2}
                    maxLength={MAX_ENDERECO}
                    value={t}
                    disabled={disabled}
                    autoFocus={autoFocus}
                    onChange={e => onTexto && onTexto(e.target.value)}
                    placeholder="Rua, número, bairro, cidade e referência"
                    className={`${CLASSE_CAMPO} min-h-[64px] resize-none ${compacto ? 'mt-1' : ''}`}
                />
                {t.length >= 400 && (
                    <p className="text-[11px] text-gray-500 mt-0.5 text-right tabular-nums">{t.length}/{MAX_ENDERECO}</p>
                )}
            </div>
            <div>
                <label htmlFor={`${idBase}-link`} className={rotulo}>
                    Link da localização <span className="text-gray-500">(opcional)</span>
                </label>
                <input
                    id={`${idBase}-link`}
                    type="text"
                    inputMode="url"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    value={l}
                    disabled={disabled}
                    onChange={e => onLink && onLink(e.target.value)}
                    placeholder="Cole o link do Google Maps ou WhatsApp"
                    aria-invalid={!val.ok}
                    className={`${CLASSE_CAMPO} min-h-[44px] ${compacto ? 'mt-1' : ''} ${!val.ok ? 'border-red-400 bg-red-50 focus:border-red-500 focus:ring-red-400' : ''}`}
                />
                {!val.ok ? (
                    <p className="text-xs text-red-600 mt-1 flex items-start gap-1"><AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" />{val.erro}</p>
                ) : val.valor ? (
                    <p className="text-xs text-gray-600 mt-1 flex items-center gap-1.5 flex-wrap">
                        <Check className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span>Link aceito.</span>
                        <a href={val.valor} target="_blank" rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 min-h-[44px] md:min-h-0 text-primary font-semibold underline underline-offset-2">
                            Testar <ExternalLink className="h-3 w-3" />
                        </a>
                    </p>
                ) : null}
            </div>
            {mostrarAviso && <AvisoMotorista discreto={compacto} />}
        </div>
    );
}

// ─────────────────────────────────────────────────────────────────────────────
// Modal de edição.
//   modo 'pedido': pedidoId → GET ao abrir (texto, link, podeEditar, motivoBloqueio) e PUT em /pedidos.
//   modo 'kit':    kitId + inicial {texto, link} → PUT em /kitfesta (Kit ainda sem pedido, ou da aba do Kit).
// onSalvo(resposta) é chamado depois de gravar; quem chamou recarrega o que mostra.
// ─────────────────────────────────────────────────────────────────────────────
const podeFocarAuto = () => {
    try { return window.matchMedia('(pointer: fine)').matches; } catch { return false; }
};

export function ModalEnderecoEntrega({ aberto, onFechar, modo = 'pedido', pedidoId = null, kitId = null, inicial = null, titulo = 'Endereço de entrega', subtitulo = '', onSalvo = null }) {
    const [carregando, setCarregando] = useState(false);
    const [dados, setDados] = useState(null);       // resposta do GET (modo pedido)
    const [texto, setTexto] = useState('');
    const [link, setLink] = useState('');
    const [salvando, setSalvando] = useState(false);
    const [erro, setErro] = useState(null);

    useEffect(() => {
        if (!aberto) return undefined;
        setErro(null); setSalvando(false); setDados(null);
        if (modo === 'kit') {
            setTexto(inicial?.texto || ''); setLink(inicial?.link || '');
            setCarregando(false);
            return undefined;
        }
        setTexto(''); setLink(''); setCarregando(true);
        let ativo = true;
        pedidoService.obterEnderecoEntrega(pedidoId)
            .then(d => {
                if (!ativo) return;
                setDados(d || {});
                setTexto(d?.texto || ''); setLink(d?.link || '');
            })
            .catch(e => {
                if (!ativo) return;
                setErro(!e.response ? 'Sem internet agora. Tente de novo quando o sinal voltar.' : (e.response?.data?.error || 'Não foi possível carregar o endereço deste pedido.'));
            })
            .finally(() => { if (ativo) setCarregando(false); });
        return () => { ativo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [aberto, modo, pedidoId, kitId]);

    if (!aberto) return null;

    const ehKit = modo === 'kit' || dados?.origem === 'KIT';
    const retirada = modo === 'pedido' && dados?.retirada === true;
    const bloqueado = modo === 'pedido' && !!dados && dados.podeEditar === false;
    const falhouAoCarregar = modo === 'pedido' && !carregando && !dados;
    const podeMexer = !carregando && !retirada && !bloqueado && !falhouAoCarregar;

    const salvar = async () => {
        const t = texto.trim();
        const lv = validarLinkLocalizacao(link);
        if (!lv.ok) { setErro(lv.erro); return; }
        if (ehKit && !t) { setErro('Informe o endereço de entrega. Só o link pode ficar vazio.'); return; }
        setSalvando(true); setErro(null);
        try {
            const corpo = { enderecoEntrega: t || null, linkLocalizacao: lv.valor || null };
            const resp = modo === 'kit'
                ? await kitFestaService.salvarEnderecoEntrega(kitId, corpo)
                : await pedidoService.salvarEnderecoEntrega(pedidoId, corpo);
            toast.success(resp?.gravado === false ? 'Nada mudou: o endereço já estava assim.' : 'Endereço de entrega salvo.');
            if (onSalvo) onSalvo(resp);
            onFechar();
        } catch (e) {
            setErro(!e.response
                ? 'Sem internet agora. O endereço não foi salvo; tente de novo quando o sinal voltar.'
                : (e.response?.data?.error || 'Não foi possível salvar o endereço.'));
        } finally {
            setSalvando(false);
        }
    };

    return createPortal(
        <div className="fixed inset-0 z-[9999] flex items-end md:items-center justify-center bg-black/50 p-0 md:p-4"
            onClick={(e) => e.stopPropagation() /* portal: sem isto o clique fecharia a janela de baixo */}>
            <div className="bg-white w-full md:max-w-lg rounded-t-2xl md:rounded-2xl shadow-xl max-h-[95vh] flex flex-col" role="dialog" aria-modal="true" aria-label={titulo}>
                <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                        <div className="bg-mint p-1.5 rounded-lg shrink-0"><MapPin className="h-4 w-4 text-primary" /></div>
                        <div className="min-w-0">
                            <p className="text-sm font-bold text-gray-900 truncate">{titulo}</p>
                            {subtitulo && <p className="text-[11px] text-gray-500 truncate">{subtitulo}</p>}
                        </div>
                    </div>
                    <button type="button" onClick={onFechar} aria-label="Fechar"
                        className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-gray-500 hover:text-gray-700 rounded-full hover:bg-gray-100 shrink-0">
                        <X className="h-5 w-5" />
                    </button>
                </div>

                {/* Botões ficam DENTRO da área rolável: com o teclado aberto no iPhone é só rolar */}
                <div className="p-4 space-y-3 overflow-y-auto">
                    {carregando && (
                        <div className="flex items-center justify-center gap-2 py-8 text-sm text-gray-600">
                            <Loader2 className="h-4 w-4 animate-spin" /> Carregando…
                        </div>
                    )}

                    {retirada && (
                        <div className="flex items-start gap-2 text-sm bg-gray-100 border border-gray-300 text-gray-800 rounded-lg px-3 py-3">
                            <Store className="h-4 w-4 mt-0.5 shrink-0" />
                            <span>Este pedido é <b>retirada na loja</b>. Não tem endereço de entrega.</span>
                        </div>
                    )}

                    {bloqueado && (
                        <div className="flex items-start gap-2 text-[13px] bg-amber-50 border border-amber-300 text-amber-900 rounded-lg px-3 py-2.5">
                            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                            <span>{dados?.motivoBloqueio || 'Este pedido não pode mais ser alterado.'}</span>
                        </div>
                    )}

                    {(podeMexer || bloqueado) && !retirada && (
                        <CamposEnderecoEntrega
                            texto={texto} link={link} onTexto={t => { setTexto(t); setErro(null); }} onLink={l => { setLink(l); setErro(null); }}
                            obrigatorio={ehKit} disabled={bloqueado || salvando}
                            idBase={`modal-endereco-${modo}-${pedidoId || kitId || 'x'}`}
                            autoFocus={podeMexer && podeFocarAuto()}
                        />
                    )}

                    {podeMexer && !ehKit && (
                        <p className="text-xs text-gray-500">Para remover o endereço digitado, deixe os dois campos vazios e salve.</p>
                    )}

                    {erro && (
                        <div className="text-[13px] bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2.5 flex items-start gap-2">
                            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                            <span>{erro}</span>
                        </div>
                    )}

                    <div className="flex flex-col-reverse md:flex-row gap-2 pt-1">
                        <button type="button" onClick={onFechar} disabled={salvando}
                            className="flex-1 min-h-[44px] px-4 py-2.5 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm">
                            {podeMexer ? 'Cancelar' : 'Fechar'}
                        </button>
                        {podeMexer && (
                            <button type="button" onClick={salvar} disabled={salvando}
                                className="flex-1 min-h-[44px] px-4 py-2.5 bg-primary hover:bg-primaryDark text-white rounded-full font-semibold text-sm shadow-sm flex items-center justify-center gap-2 disabled:opacity-50">
                                {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                                {salvando ? 'Salvando…' : 'Salvar endereço'}
                            </button>
                        )}
                    </div>
                </div>
            </div>
        </div>,
        document.body
    );
}
