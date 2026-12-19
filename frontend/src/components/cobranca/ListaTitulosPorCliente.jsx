import React from 'react';
import { Check } from 'lucide-react';
import './ListaTitulosPorCliente.css';
import NomeClienteSaida from '../NomeClienteSaida';
import {
    fmtMoeda, fmtData, nomeDoTitulo, textoParcela, textoVencimento,
    seloVencimento, corDoAviso, corDoBloqueio, tituloTravado, valorDoTitulo
} from './formatos';

const agruparPorCliente = (titulos) => {
    const grupos = new Map();
    for (const t of titulos) {
        const chave = t.clienteId || t.clienteNome;
        if (!grupos.has(chave)) grupos.set(chave, { chave, nome: t.clienteNome || 'Cliente', primeiro: t, titulos: [] }); // a chave NÃO muda; `primeiro` só alimenta razão/fantasia do cabeçalho
        grupos.get(chave).titulos.push(t);
    }
    return Array.from(grupos.values());
};

const resumoDoGrupo = (titulos) => {
    const livres = titulos.filter(t => !tituloTravado(t));
    const travadas = titulos.length - livres.length;
    const total = livres.reduce((soma, t) => soma + valorDoTitulo(t), 0);
    const partes = [];
    if (livres.length > 0) {
        partes.push(`${livres.length} ${livres.length === 1 ? 'nota' : 'notas'} para cobrar · ${fmtMoeda(total)}`);
    } else {
        partes.push('Nada para cobrar agora');
    }
    if (travadas > 0) partes.push(`${travadas} ${travadas === 1 ? 'travada' : 'travadas'}`);
    return partes.join(' · ');
};

const Selo = ({ cls, children }) => (
    <span className={`inline-block max-w-full px-2 py-1 text-xs font-semibold leading-snug rounded-xl ${cls}`}>{children}</span>
);

const Conteudo = ({ t, travado }) => {
    const compra = fmtData(t.dataCompra);
    const vencimento = textoVencimento(t.dataVencimento);
    const parcela = textoParcela(t);
    const atraso = travado ? null : seloVencimento(t.dataVencimento);
    const informado = Number(t.valorInformado || 0);
    const carga = travado && t.codigoBloqueio === 'EM_CARGA' && t.jaEmRotaEmbarque
        && !String(t.motivoBloqueio || '').includes(`#${t.jaEmRotaEmbarque}`)
        ? ` (carga #${t.jaEmRotaEmbarque})` : '';

    return (
        <>
            <span className="lt-numero">
                <span className={`block text-sm font-bold ${travado ? 'text-gray-600' : 'text-gray-900'}`}>{nomeDoTitulo(t)}</span>
                {parcela && <span className="block text-xs text-gray-600">{parcela}</span>}
            </span>
            <span className="lt-datas text-xs text-gray-600">
                <span className="lt-compra">{compra ? `Compra ${compra}` : ''}</span>
                <span className="lt-venc">{vencimento || 'Sem vencimento'}</span>
            </span>
            <span className="lt-selos">
                {travado ? (
                    <Selo cls={corDoBloqueio(t.codigoBloqueio)}>
                        {t.motivoBloqueio || 'Já em rota'}{carga}
                    </Selo>
                ) : (
                    <>
                        {atraso && <Selo cls={atraso.cls}>{atraso.texto}</Selo>}
                        {(t.avisos || []).filter(a => a?.texto).map(a => (
                            <Selo key={a.codigo || a.texto} cls={corDoAviso(a.codigo)}>{a.texto}</Selo>
                        ))}
                    </>
                )}
            </span>
            <span className="lt-valor">
                <span className={`block text-sm font-extrabold whitespace-nowrap ${travado ? 'text-gray-600' : 'text-gray-900'}`}>
                    {fmtMoeda(valorDoTitulo(t))}
                </span>
                {!travado && informado > 0 && t.saldoAberto != null && (
                    <span className="block text-xs text-gray-500 whitespace-nowrap">de {fmtMoeda(t.saldoAberto)}</span>
                )}
            </span>
        </>
    );
};

/**
 * Títulos em aberto agrupados por cliente.
 * Dois modos: marcar várias (passe `selecionadas` e `onToggle`) ou cobrar uma (`onCobrar`).
 *
 * @param {object} props
 * @param {Array} props.titulos - resposta de /cobrancas-rota/parcelas-abertas
 * @param {{has: (id: string) => boolean}} [props.selecionadas]
 * @param {(titulo: object) => void} [props.onToggle]
 * @param {(titulo: object) => void} [props.onCobrar]
 */
export default function ListaTitulosPorCliente({ titulos, selecionadas, onToggle, onCobrar }) {
    const marcar = !!onToggle;
    const grupos = agruparPorCliente(titulos);

    return (
        <div className="lt-lista space-y-4">
            {grupos.map(g => (
                <section key={g.chave}>
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 mb-1.5">
                        <NomeClienteSaida as="h4" dados={g.primeiro} antigo={g.nome} fallback="Cliente" className="text-sm font-extrabold text-gray-900" />
                        <span className="text-xs text-gray-600">{resumoDoGrupo(g.titulos)}</span>
                    </div>
                    <div className="space-y-1.5">
                        {g.titulos.map(t => {
                            const travado = tituloTravado(t);
                            const classeBase = `lt-linha ${marcar ? 'lt-linha--marcar' : 'lt-linha--cobrar'} w-full text-left border rounded-xl px-3 py-2.5`;

                            if (marcar && !travado) {
                                const marcada = !!selecionadas?.has(t.parcelaId);
                                return (
                                    <button
                                        key={t.parcelaId}
                                        type="button"
                                        role="checkbox"
                                        aria-checked={marcada}
                                        onClick={() => onToggle(t)}
                                        className={`raio-proprio ${classeBase} ${marcada ? 'border-primary bg-mint/40' : 'border-gray-200 bg-white hover:bg-gray-50'}`}
                                    >
                                        <span aria-hidden="true" className={`lt-marca h-5 w-5 rounded border-2 flex items-center justify-center ${marcada ? 'bg-primary border-primary text-white' : 'border-gray-300 bg-white'}`}>
                                            {marcada && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
                                        </span>
                                        <Conteudo t={t} travado={false} />
                                    </button>
                                );
                            }

                            return (
                                <div
                                    key={t.parcelaId}
                                    className={`${classeBase} ${travado ? 'border-gray-200 bg-gray-50' : 'border-gray-200 bg-white'}`}
                                >
                                    {marcar && (
                                        <span aria-hidden="true" className="lt-marca h-5 w-5 rounded border-2 border-gray-200 bg-gray-200" />
                                    )}
                                    <Conteudo t={t} travado={travado} />
                                    {!marcar && (
                                        <span className="lt-acao">
                                            {!travado && onCobrar && (
                                                <button
                                                    type="button"
                                                    onClick={() => onCobrar(t)}
                                                    aria-label={`Cobrar ${nomeDoTitulo(t)} de ${g.nome}`}
                                                    className="w-full px-4 min-h-[44px] bg-primary hover:bg-primaryDark text-white rounded-full text-sm font-bold"
                                                >
                                                    Cobrar
                                                </button>
                                            )}
                                        </span>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </section>
            ))}
            {/* O servidor devolve no máximo 20 clientes por busca */}
            {grupos.length >= 20 && (
                <p className="text-xs text-gray-500 text-center">
                    Mostrando os primeiros 20 clientes. Digite mais letras do nome para achar outro.
                </p>
            )}
        </div>
    );
}
