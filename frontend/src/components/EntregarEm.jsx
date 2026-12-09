import React from 'react';
import { MapPin, Store, AlertTriangle, Map as MapaIcon, Pencil, Link2 } from 'lucide-react';
import { FaixaOutraLoja } from './LocalEntrega/SeletorLocalEntrega';
import { FaixaFaltaEscolher } from './LocalEntrega/BlocoLocalEntrega';
import { faltaEscolherLocal, foraDoCadastro, rotuloDaFaixa, enderecoCompletoDoLocal, linkMapaDoLocal } from './LocalEntrega/lojaUtils';

/**
 * EntregarEm — bloco "Entregar em" (Delivery e Pedidos).
 *
 * Mostra ONDE entregar o pedido:
 *  - Pedido do Kit Festa para entrega com endereço próprio → verde, tag "Endereço do pedido".
 *  - Pedido do Kit Festa de retirada → cinza "Retirada na loja".
 *  - Pedido comum (sem Kit Festa) → endereço do CADASTRO, tag "Endereço do cadastro", sem aviso.
 *  - Aviso amarelo "Diferente do cadastro" SOMENTE quando divergeCadastro === true.
 *  - Sem endereço nenhum → "Endereço não informado" e sem botão de mapa.
 *
 * Props:
 *   modo             'entrega' | 'retirada' | null/undefined (null = pedido comum)
 *   enderecoPedido   texto do endereço digitado no pedido (Kit Festa) ou null
 *   divergeCadastro  true | false | null (só true mostra o aviso)
 *   enderecoCadastro texto do cadastro do cliente (ver enderecoDoCadastro)
 *   compacto         variante menor (lista de Pedidos)
 *   linkLocalizacao  (opcional) link da localização digitado no pedido. Com link http(s),
 *                    "Abrir no mapa" abre o link (selo "link informado"); sem link, pesquisa o texto.
 *   onEditar         (opcional) função: mostra o botão "Editar endereço" (só a equipe que pode editar).
 *  Sem as duas props novas o bloco sai exatamente como antes.
 *   localEntrega     (opcional) `pedido.localEntrega` JÁ filtrado por `localParaExibir` (lojaUtils). Só chega quando a entrega
 *                    NÃO vai ao cadastro ou quando falta escolher o local:
 *                      faltaEscolher → caixa vermelha "Falta escolher o local" + "Escolher local";
 *                      outra loja / outro endereço → faixa laranja fixa + endereço do local + "Abrir no mapa" + "Alterar local".
 *                    Sem ele (cliente sem outra loja ou recurso desligado) o bloco sai igual a hoje.
 *   onLocal          (opcional) abre a janela "Local de entrega" (botões "Escolher local" / "Alterar local").
 */

const limpar = (v) => (typeof v === 'string' ? v.trim() : '');

/** Texto do endereço do cadastro do cliente: "Rua X, 10 — Compl — Bairro — Cidade/UF — CEP 00000-000". */
export function enderecoDoCadastro(cliente) {
    if (!cliente) return '';
    const logradouro = limpar(cliente.End_Logradouro);
    const numero = limpar(cliente.End_Numero);
    const cidade = limpar(cliente.End_Cidade);
    const uf = limpar(cliente.End_Estado);
    const cep = limpar(cliente.End_CEP);
    return [
        logradouro && `${logradouro}${numero ? `, ${numero}` : ''}`,
        limpar(cliente.End_Complemento),
        limpar(cliente.End_Bairro),
        cidade && `${cidade}${uf ? `/${uf}` : ''}`,
        cep && `CEP ${cep}`
    ].filter(Boolean).join(' — ');
}

const linkMapa = (endereco) => {
    const consulta = endereco.replace(/\s+—\s+/g, ', ').replace(/CEP\s+/g, '');
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(consulta)}`;
};

export default function EntregarEm({ modo, enderecoPedido, divergeCadastro, enderecoCadastro, compacto = false, linkLocalizacao = null, onEditar = null, localEntrega = null, onLocal = null }) {
    // Local de entrega fora do cadastro / faltando escolher: bloco próprio (o resto abaixo fica como sempre)
    if (localEntrega && String(modo || '').toLowerCase() !== 'retirada') {
        if (faltaEscolherLocal(localEntrega)) return <FaixaFaltaEscolher className="mt-2 md:max-w-md" compacto={compacto} onEscolher={onLocal} />;
        if (foraDoCadastro(localEntrega)) return <LocalForaDoCadastro le={localEntrega} compacto={compacto} onLocal={onLocal} temLink={/^https?:\/\//i.test(limpar(linkLocalizacao))} />;
    }

    const doPedido = limpar(enderecoPedido);
    const doCadastro = limpar(enderecoCadastro);
    const retirada = modo === 'retirada';

    // Qual endereço aparece e de onde ele vem
    const endereco = retirada ? '' : (doPedido || doCadastro);
    const origemPedido = !retirada && !!doPedido;
    const divergente = origemPedido && divergeCadastro === true;
    // Link digitado: só vira href se for http(s) de verdade (nunca javascript:/data:)
    const linkInformado = !retirada && typeof linkLocalizacao === 'string' && /^https?:\/\//i.test(linkLocalizacao.trim()) ? linkLocalizacao.trim() : '';
    const classeBotao = 'inline-flex items-center gap-1 min-h-[44px] md:min-h-[32px] px-3 text-[11px] font-bold text-primary border border-primary rounded-full bg-white hover:bg-mint/40';

    const pad = compacto ? 'px-2 py-1.5' : 'px-3 py-2';
    const txtEndereco = compacto ? 'text-xs' : 'text-[13px]';

    if (retirada) {
        return (
            <div className={`mt-2 border-2 border-gray-400 bg-gray-100 rounded-xl ${pad}`}>
                <div className="flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-widest text-gray-700">
                    <Store className="h-3.5 w-3.5 shrink-0" />
                    Retirada na loja
                </div>
            </div>
        );
    }

    return (
        <div className="mt-2">
            <div className={`border-2 border-primary bg-[#ecf7f2] rounded-xl ${pad}`}>
                <div className="flex items-center gap-1.5 flex-wrap text-[10px] font-extrabold uppercase tracking-widest text-primaryDark">
                    <MapPin className="h-3.5 w-3.5 shrink-0" />
                    Entregar em
                    {endereco && (
                        <span className={`ml-auto normal-case tracking-normal px-2 py-0.5 rounded-full text-[10px] font-bold ${origemPedido ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-700'}`}>
                            {origemPedido ? 'Endereço do pedido' : 'Endereço do cadastro'}
                        </span>
                    )}
                </div>
                {endereco || linkInformado ? (
                    <>
                        {endereco ? (
                            <p className={`${txtEndereco} font-bold text-gray-900 leading-snug mt-1 break-words ${compacto ? 'line-clamp-2' : ''}`}>
                                {endereco}
                            </p>
                        ) : (
                            <p className={`${txtEndereco} font-semibold text-gray-600 mt-1`}>Endereço não informado</p>
                        )}
                        <div className={onEditar || linkInformado ? 'mt-1.5 flex flex-wrap items-center gap-2' : ''}>
                            <a
                                href={linkInformado || linkMapa(endereco)}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className={`${onEditar || linkInformado ? '' : 'mt-1.5 '}${classeBotao}`}
                            >
                                <MapaIcon className="h-3.5 w-3.5" /> Abrir no mapa
                            </a>
                            {linkInformado && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-green-100 text-green-800">
                                    <Link2 className="h-3 w-3" /> link informado
                                </span>
                            )}
                            {onEditar && (
                                <button
                                    type="button"
                                    onClick={(e) => { e.stopPropagation(); onEditar(); }}
                                    className={classeBotao}
                                >
                                    <Pencil className="h-3.5 w-3.5" /> Editar endereço
                                </button>
                            )}
                        </div>
                    </>
                ) : (
                    <>
                        <p className={`${txtEndereco} font-semibold text-gray-600 mt-1`}>Endereço não informado</p>
                        {onEditar && (
                            <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); onEditar(); }}
                                className={`mt-1.5 ${classeBotao}`}
                            >
                                <Pencil className="h-3.5 w-3.5" /> Editar endereço
                            </button>
                        )}
                    </>
                )}
            </div>
            {divergente && (
                <div className="mt-1.5 flex items-start gap-1.5 text-[11px] leading-snug bg-amber-100 border border-amber-300 text-amber-800 rounded-lg px-2 py-1">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-px" />
                    <span>
                        <b>Diferente do cadastro</b>{doCadastro ? `: ${doCadastro}` : ''}
                    </span>
                </div>
            )}
        </div>
    );
}

// Entrega fora do cadastro: faixa laranja (outra loja / outro endereço) + endereço do local + mapa + "Alterar local"
function LocalForaDoCadastro({ le, compacto, onLocal, temLink = false }) {
    const endereco = enderecoCompletoDoLocal(le);
    const mapa = linkMapaDoLocal(le);
    const classeBotao = 'inline-flex items-center gap-1 min-h-[44px] md:min-h-[32px] px-3 text-[11px] font-bold text-primary border border-primary rounded-full bg-white hover:bg-mint/40';
    return (
        <div className="mt-2 md:max-w-md" data-testid="entregar-em-fora">
            <FaixaOutraLoja cidade={le.cidade} rotulo={rotuloDaFaixa(le)} semCidade />
            {endereco ? (
                <p className={`${compacto ? 'text-xs' : 'text-[13px]'} font-bold text-gray-900 leading-snug mt-1.5 break-words ${compacto ? 'line-clamp-2' : ''}`}>{endereco}</p>
            ) : (
                <p className={`${compacto ? 'text-xs' : 'text-[13px]'} font-semibold text-gray-600 mt-1.5`}>Endereço não informado</p>
            )}
            {(mapa || onLocal || temLink) && (
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    {mapa && (
                        <a href={mapa} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className={classeBotao}>
                            <MapaIcon className="h-3.5 w-3.5" /> Abrir no mapa
                        </a>
                    )}
                    {temLink && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-green-100 text-green-800">
                            <Link2 className="h-3 w-3" /> link informado
                        </span>
                    )}
                    {onLocal && (
                        <button type="button" onClick={(e) => { e.stopPropagation(); onLocal(); }} className={classeBotao} data-testid="botao-alterar-local">
                            <Pencil className="h-3.5 w-3.5" /> Alterar local
                        </button>
                    )}
                </div>
            )}
        </div>
    );
}
