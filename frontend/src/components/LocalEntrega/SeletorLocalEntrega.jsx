import React from 'react';
import { Store, AlertTriangle, Info } from 'lucide-react';
import CampoCidade from '../CampoCidade';
import { MAX_ENDERECO, validarLinkLocalizacao } from '../CamposEnderecoEntrega';
import { nomeDaLoja, resumoLoja } from './lojaUtils';

// ─────────────────────────────────────────────────────────────────────────────
// "Entregar em": as três opções de local de entrega do pedido — NENHUMA vem marcada de fábrica.
//   LOJA     → a outra loja guardada na ficha do cliente
//   CADASTRO → o endereço do cadastro
//   AVULSO   → "Outro endereço" (vale só para este pedido): endereço + cidade (obrigatória) + link opcional
//
// Componente 100% controlado: quem usa (NovoPedido, janela "Local de entrega") guarda o estado.
// Só é montado quando o cliente TEM outra loja; cliente sem loja nunca vê isto.
// ─────────────────────────────────────────────────────────────────────────────

const CLASSE_CAMPO = 'w-full border border-gray-300 rounded-md px-3 py-2 bg-white text-base md:text-sm text-gray-900 placeholder-gray-500 focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none disabled:bg-gray-50 disabled:text-gray-600';

const texto = (v) => (typeof v === 'string' ? v.trim() : '');
const maiuscula = (v) => texto(v).toLocaleUpperCase('pt-BR');

/**
 * Faixa laranja fixa (sem piscar): "OUTRA LOJA: JOINVILLE". Igual em todo lugar do app.
 * `rotulo` troca o texto antes da cidade (ex.: "OUTRO ENDEREÇO"); sem cidade a faixa some, a não ser que
 * `semCidade` esteja ligado (aí mostra só o rótulo).
 */
export function FaixaOutraLoja({ cidade, className = '', rotulo = 'OUTRA LOJA', semCidade = false }) {
    const c = maiuscula(cidade);
    if (!c && !semCidade) return null;
    return (
        <div className={`flex items-center gap-2 bg-orange-500 text-orange-950 rounded-lg px-2.5 py-2 text-[13px] font-black tracking-wide ${className}`} data-testid="faixa-outra-loja">
            <Store className="h-4 w-4 shrink-0" />
            <span className="min-w-0 break-words">{c ? `${rotulo}: ${c}` : rotulo}</span>
        </div>
    );
}

// Uma opção (cartão de rádio) — alvo de toque grande
function Opcao({ marcada, onClick, disabled, titulo, detalhe, children }) {
    return (
        <button
            type="button" role="radio" aria-checked={marcada} disabled={disabled} onClick={onClick}
            className={`w-full text-left flex items-start gap-2.5 rounded-xl border-2 px-3 py-2.5 min-h-[60px] transition-colors disabled:opacity-60 ${marcada ? 'border-primary bg-[#ecf7f2]' : 'border-gray-200 bg-white hover:border-gray-300'}`}
        >
            <span className={`mt-0.5 h-5 w-5 rounded-full shrink-0 border-2 ${marcada ? 'border-[6px] border-primary' : 'border-gray-300'}`} aria-hidden="true" />
            <span className="min-w-0 flex-1">
                <span className="block text-[13.5px] font-bold text-gray-900 break-words">{titulo}</span>
                {detalhe && <span className="block text-[11.5px] text-gray-600 leading-snug break-words">{detalhe}</span>}
                {children}
            </span>
        </button>
    );
}

/**
 * Props:
 *   loja       linha da outra loja (ativa)
 *   cadastro   { cidade, resumo } do endereço do cadastro (para o rótulo da opção)
 *   modo       null | 'LOJA' | 'CADASTRO' | 'AVULSO'   (null = nada marcado)
 *   onModo(m)
 *   texto/onTexto, cidade/onCidade, link/onLink   (campos do "Outro endereço")
 *   erro       true → destaca em vermelho "Escolha onde entregar…" (tentou salvar sem escolher)
 *   erroCidade true → destaca a cidade vazia do "Outro endereço"
 *   enderecoKit texto de endereço do pedido de Kit Festa (só informa; escolher algo aqui passa na frente dele)
 *   disabled   somente leitura
 *   idBase     prefixo dos ids dos campos
 */
export default function SeletorLocalEntrega({
    loja, cadastro, modo, onModo,
    texto: txt = '', onTexto, cidade = '', onCidade, link = '', onLink,
    erro = false, erroCidade = false, enderecoKit = '', disabled = false, idBase = 'local-entrega', rotulo = 'Entregar em',
}) {
    const cidadeCad = texto(cadastro && cadastro.cidade);
    const resumoCad = texto(cadastro && cadastro.resumo);
    const cidadeLoja = texto(loja && loja.cidade);
    const t = typeof txt === 'string' ? txt : '';
    const l = typeof link === 'string' ? link : '';
    const linkVal = validarLinkLocalizacao(l);

    const faixaCidade = modo === 'LOJA' ? cidadeLoja : (modo === 'AVULSO' ? cidade : '');

    return (
        <div className={erro ? 'border-2 border-red-500 bg-red-50 rounded-2xl p-2' : ''} data-testid="seletor-local-entrega">
            <span className={`block text-xs font-medium mb-1 ${erro ? 'text-red-700' : 'text-gray-600'}`} id={`${idBase}-rotulo`}>
                {rotulo} <span className="text-red-600">*</span>
            </span>
            {texto(enderecoKit) && (
                <div className="mb-2 flex items-start gap-2 text-[12.5px] text-gray-800 bg-gray-50 border border-gray-200 rounded-lg px-2.5 py-2" data-testid="endereco-do-kit">
                    <Info className="h-3.5 w-3.5 shrink-0 mt-px text-gray-500" />
                    <span className="min-w-0 break-words"><b>Endereço do Kit:</b> {texto(enderecoKit)}<br />
                        <span className="text-xs text-gray-600">{modo ? 'Ao salvar, o local escolhido abaixo passa a valer no lugar deste.' : 'Se você não escolher nada, o pedido continua como está.'}</span>
                    </span>
                </div>
            )}
            <div role="radiogroup" aria-labelledby={`${idBase}-rotulo`} className="space-y-1.5">
                <Opcao
                    marcada={modo === 'LOJA'} disabled={disabled} onClick={() => onModo('LOJA')}
                    titulo={nomeDaLoja(loja)} detalhe={resumoLoja(loja, { comCidade: false })}
                />
                <Opcao
                    marcada={modo === 'CADASTRO'} disabled={disabled} onClick={() => onModo('CADASTRO')}
                    titulo={cidadeCad ? `Endereço do cadastro (${cidadeCad})` : 'Endereço do cadastro'} detalhe={resumoCad}
                />
                <Opcao
                    marcada={modo === 'AVULSO'} disabled={disabled} onClick={() => onModo('AVULSO')}
                    titulo="Outro endereço" detalhe="Vale só para este pedido"
                />
            </div>

            {modo === 'AVULSO' && (
                <div className="mt-3 space-y-3">
                    <div>
                        <label htmlFor={`${idBase}-texto`} className="text-xs text-gray-600 font-medium">
                            Endereço de entrega <span className="text-red-600">*</span>
                        </label>
                        <textarea
                            id={`${idBase}-texto`} rows={2} maxLength={MAX_ENDERECO} value={t} disabled={disabled}
                            onChange={e => onTexto && onTexto(e.target.value)}
                            placeholder="Rua, número, bairro e referência"
                            className={`${CLASSE_CAMPO} mt-1 min-h-[64px] resize-none`}
                        />
                    </div>
                    <div>
                        <span className="text-xs text-gray-600 font-medium">Cidade <span className="text-red-600">*</span></span>
                        <div className="mt-1">
                            <CampoCidade value={cidade} onChange={v => onCidade && onCidade(v)} invalido={erroCidade} />
                        </div>
                        {erroCidade && <p className="text-xs text-red-600 mt-1 flex items-start gap-1"><AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" />Escolha a cidade da entrega.</p>}
                    </div>
                    <div>
                        <label htmlFor={`${idBase}-link`} className="text-xs text-gray-600 font-medium">
                            Link da localização <span className="text-gray-500">(opcional)</span>
                        </label>
                        <input
                            id={`${idBase}-link`} type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                            value={l} disabled={disabled} onChange={e => onLink && onLink(e.target.value)}
                            placeholder="Cole o link do Google Maps ou WhatsApp" aria-invalid={!linkVal.ok}
                            className={`${CLASSE_CAMPO} mt-1 min-h-[44px] ${!linkVal.ok ? 'border-red-400 bg-red-50' : ''}`}
                        />
                        {!linkVal.ok && <p className="text-xs text-red-600 mt-1 flex items-start gap-1"><AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" />{linkVal.erro}</p>}
                    </div>
                </div>
            )}

            {faixaCidade ? <FaixaOutraLoja cidade={faixaCidade} className="mt-3" /> : null}

            {modo === 'LOJA' && cidadeCad && (
                <p className="text-xs text-gray-600 mt-2">A nota fiscal sai com {cidadeCad}.</p>
            )}
            {modo === 'AVULSO' && (
                <p className="mt-2 flex items-start gap-1.5 text-xs text-gray-700 bg-gray-50 border border-gray-200 rounded-lg px-2.5 py-2">
                    <Info className="h-3.5 w-3.5 shrink-0 mt-px text-gray-500" />
                    <span>Se o mapa não achar o lugar, a entrega aparece como "sem localização". O app nunca usa o ponto do cadastro no lugar.</span>
                </p>
            )}

            {erro && (
                <div className="mt-2 flex items-start gap-2 text-[12.5px] font-bold text-red-700 bg-red-50 border border-red-200 rounded-lg px-2.5 py-2" role="alert">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-px" />
                    <span>Escolha onde entregar para salvar o pedido.</span>
                </div>
            )}
        </div>
    );
}
