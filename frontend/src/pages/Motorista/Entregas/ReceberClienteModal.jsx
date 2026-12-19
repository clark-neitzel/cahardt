import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Search, ChevronLeft, ChevronRight, CheckCircle2, AlertTriangle, AlertCircle, HandCoins } from 'lucide-react';
import cobrancasRotaService from '../../../services/cobrancasRotaService';
import CampoNumero from '../../../components/CampoNumero';
import ListaTitulosPorCliente from '../../../components/cobranca/ListaTitulosPorCliente';
import useBuscaTitulos from '../../../components/cobranca/useBuscaTitulos';
import NomeClienteSaida, { textoNomeSaida } from '../../../components/NomeClienteSaida';
import { fmtMoeda, nomeDoTitulo, textoParcela, tituloTravado, valorDoTitulo } from '../../../components/cobranca/formatos';

// "Receber de um cliente" — tela do MOTORISTA na rua (celular, uma mão).
// 4 passos: 1 cliente · 2 notas · 3 quanto e como · 4 pronto ("Entrou no seu caixa de hoje").
// Contrato: docs/cobranca-rota/PLANO-ENTREGA-2.md. A baixa continua SÓ no Caixa.

const MAX_NOTAS = 30; // limite do servidor por recebimento
const FORMAS = [
    { nome: 'Dinheiro', icone: '💵' },
    { nome: 'Pix', icone: '📱' },
    { nome: 'Cartão', icone: '💳' },
    { nome: 'Outro', icone: '' }
];
const TITULOS = {
    cliente: 'Quem pagou?',
    notas: 'Quais notas?',
    valor: 'Quanto e como?',
    sucesso: 'Recebido'
};
const NUMERO_DO_PASSO = { cliente: 1, notas: 2, valor: 3 };

const centavos = (v) => Math.round((Number(v) || 0) * 100);
const deCentavos = (c) => c / 100;
const noPlural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

// Mesma ordem que o servidor usa para abater: vencimento, data da compra, nº da parcela, id.
// Aqui é só PRÉVIA para o motorista; quem manda é a resposta do servidor.
const ordemDeAbatimento = (a, b) => {
    const d = (x) => (x ? new Date(x).getTime() : 0);
    return (d(a.dataVencimento) - d(b.dataVencimento))
        || (d(a.dataCompra) - d(b.dataCompra))
        || ((a.numeroParcela || 0) - (b.numeroParcela || 0))
        || String(a.parcelaId).localeCompare(String(b.parcelaId));
};

const distribuir = (notas, valorEmCentavos) => {
    let sobra = valorEmCentavos;
    return [...notas].sort(ordemDeAbatimento).map(t => {
        const saldo = centavos(valorDoTitulo(t));
        const aplicado = Math.max(0, Math.min(sobra, saldo));
        sobra -= aplicado;
        return { t, aplicado, resta: saldo - aplicado };
    });
};

const resumoDoCliente = (titulos) => {
    const livres = titulos.filter(t => !tituloTravado(t));
    return {
        clienteId: titulos[0].clienteId,
        nome: titulos[0].clienteNome || 'Cliente',
        razao: titulos[0].clienteRazao,       // novos (opcionais) — a chave de agrupamento continua `nome`
        fantasia: titulos[0].clienteFantasia,
        livres: livres.length,
        travadas: titulos.length - livres.length,
        vencidas: livres.filter(t => t.vencida).length,
        total: livres.reduce((s, t) => s + valorDoTitulo(t), 0)
    };
};

const agruparClientes = (titulos) => {
    const mapa = new Map();
    for (const t of titulos) {
        const chave = t.clienteId || t.clienteNome;
        if (!mapa.has(chave)) mapa.set(chave, []);
        mapa.get(chave).push(t);
    }
    return Array.from(mapa.values()).map(resumoDoCliente);
};

const Alerta = ({ tom = 'amber', icone: Icone = AlertTriangle, children, role }) => {
    const cores = {
        amber: 'bg-amber-50 border-amber-200 text-amber-800',
        red: 'bg-red-50 border-red-200 text-red-700',
        blue: 'bg-blue-50 border-blue-200 text-blue-800'
    }[tom];
    return (
        <div role={role} className={`flex items-start gap-2 border rounded-xl px-3 py-2.5 text-sm ${cores}`}>
            <Icone className="h-4 w-4 mt-0.5 flex-shrink-0" aria-hidden="true" />
            <div className="min-w-0 break-words">{children}</div>
        </div>
    );
};

const rotuloNota = (t) => [nomeDoTitulo(t), textoParcela(t)].filter(Boolean).join(' · ');

// clienteInicial ({ clienteId, nome }): vem do botão "Receber" no cartão da entrega — pula a busca
export default function ReceberClienteModal({ onClose, onRegistrado, clienteInicial = null }) {
    const [passo, setPasso] = useState(clienteInicial ? 'notas' : 'cliente');
    const [q, setQ] = useState('');
    const [cliente, setCliente] = useState(clienteInicial); // { clienteId, nome }
    const [notas, setNotas] = useState([]);              // todas as notas do cliente escolhido (livres e travadas)
    const [marcadas, setMarcadas] = useState(() => new Set());
    const [tipoValor, setTipoValor] = useState('total'); // 'total' | 'outro'
    const [valorTexto, setValorTexto] = useState('');
    const [digitando, setDigitando] = useState(false);
    const [forma, setForma] = useState('Dinheiro');
    const [observacao, setObservacao] = useState('');
    const [salvando, setSalvando] = useState(false);
    const [erro, setErro] = useState(null);              // { texto, tom }
    const [mudaram, setMudaram] = useState([]);          // notas que saíram da lista no meio do caminho (409)
    const [resultado, setResultado] = useState(null);
    const [recarregando, setRecarregando] = useState(!!clienteInicial);
    const [falhaInicial, setFalhaInicial] = useState(false);

    const salvandoRef = useRef(false);   // trava de toque: o state só atualiza no próximo render
    const corpoRef = useRef(null);
    const tituloRef = useRef(null);
    const campoValorRef = useRef(null);

    // Fundo parado enquanto a tela está aberta (no iPhone o fundo rolava junto)
    useEffect(() => {
        const anterior = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { document.body.style.overflow = anterior; };
    }, []);

    // Cada passo começa no topo; o teclado do passo anterior fecha
    useEffect(() => {
        corpoRef.current?.scrollTo?.({ top: 0 });
        // O botão tocado some da tela: o foco vai para o título do novo passo (teclado fecha, leitor de tela anuncia)
        if (passo !== 'cliente') tituloRef.current?.focus({ preventScroll: true });
    }, [passo]);

    const busca = useBuscaTitulos(passo === 'cliente' ? q : '', 'cobrar');
    const clientes = useMemo(() => agruparClientes(busca.titulos), [busca.titulos]);

    const livres = useMemo(() => notas.filter(t => !tituloTravado(t)), [notas]);
    const selecionadas = useMemo(() => livres.filter(t => marcadas.has(t.parcelaId)), [livres, marcadas]);
    const totalCent = selecionadas.reduce((s, t) => s + centavos(valorDoTitulo(t)), 0);

    const valorDigitado = Number(String(valorTexto).replace(',', '.')) || 0;
    const valorCent = tipoValor === 'total' ? totalCent : centavos(valorDigitado);
    const valorMaiorQueTotal = valorCent > totalCent;
    const valorOk = valorCent > 0 && !valorMaiorQueTotal;

    const partilha = useMemo(
        () => (valorOk ? distribuir(selecionadas, valorCent) : []),
        [selecionadas, valorCent, valorOk]
    );
    const mostrarPartilha = tipoValor === 'outro' && partilha.length > 0;

    // Avisos das notas marcadas (boleto ativo primeiro: é o que evita o cliente pagar duas vezes)
    const avisosMarcados = useMemo(() => {
        const vistos = new Map();
        for (const t of selecionadas) {
            for (const a of (t.avisos || [])) {
                if (!a?.texto) continue;
                const chave = a.codigo || a.texto;
                if (!vistos.has(chave)) vistos.set(chave, { ...a, notas: [] });
                vistos.get(chave).notas.push(nomeDoTitulo(t));
            }
        }
        return Array.from(vistos.values())
            .sort((a, b) => Number(b.codigo === 'BOLETO_ATIVO') - Number(a.codigo === 'BOLETO_ATIVO'));
    }, [selecionadas]);

    const fechar = () => { if (!salvandoRef.current) onClose(); };

    // ── Passo 1 → 2 ──
    const escolherCliente = (c) => {
        const titulos = busca.titulos.filter(t => (t.clienteId || t.clienteNome) === (c.clienteId || c.nome));
        const soLivres = titulos.filter(t => !tituloTravado(t));
        setCliente({ clienteId: c.clienteId, nome: c.nome, razao: c.razao, fantasia: c.fantasia });
        setNotas(titulos);
        // Uma nota só: já vem marcada (um toque a menos na rua)
        setMarcadas(soLivres.length === 1 ? new Set([soLivres[0].parcelaId]) : new Set());
        setMudaram([]);
        setErro(null);
        setTipoValor('total');
        setValorTexto('');
        setPasso('notas');
    };

    const alternar = (t) => {
        setErro(null);
        setMarcadas(anterior => {
            const novo = new Set(anterior);
            if (novo.has(t.parcelaId)) {
                novo.delete(t.parcelaId);
            } else if (novo.size >= MAX_NOTAS) {
                setErro({ tom: 'amber', texto: `No máximo ${MAX_NOTAS} notas por recebimento. Receba estas e depois faça outro.` });
            } else {
                novo.add(t.parcelaId);
            }
            return novo;
        });
    };

    const todasMarcadas = livres.length > 0 && livres.every(t => marcadas.has(t.parcelaId));
    const alternarTodas = () => {
        setErro(null);
        setMarcadas(todasMarcadas ? new Set() : new Set(livres.slice(0, MAX_NOTAS).map(t => t.parcelaId)));
    };

    // Relê as notas do cliente depois de um 409 (alguma mudou no servidor)
    const recarregarNotas = async () => {
        if (!cliente?.clienteId) return;
        setRecarregando(true);
        try {
            const novas = await cobrancasRotaService.buscarParcelasAbertas('', { para: 'cobrar', clienteId: cliente.clienteId });
            const lista = Array.isArray(novas) ? novas : [];
            setNotas(lista);
            const aindaLivres = new Set(lista.filter(t => !tituloTravado(t)).map(t => t.parcelaId));
            setMarcadas(anterior => new Set([...anterior].filter(id => aindaLivres.has(id))));
        } catch { /* sem rede: mantém a lista que já está na tela */ }
        finally { setRecarregando(false); }
    };

    // Veio do cartão da entrega: busca as notas do cliente já escolhido
    const carregarInicial = async () => {
        setFalhaInicial(false);
        setRecarregando(true);
        try {
            const dados = await cobrancasRotaService.buscarParcelasAbertas('', { para: 'cobrar', clienteId: clienteInicial.clienteId });
            const lista = Array.isArray(dados) ? dados : [];
            const soLivres = lista.filter(t => !tituloTravado(t));
            setNotas(lista);
            setMarcadas(soLivres.length === 1 ? new Set([soLivres[0].parcelaId]) : new Set());
        } catch {
            setFalhaInicial(true);
        } finally {
            setRecarregando(false);
        }
    };
    useEffect(() => { if (clienteInicial) carregarInicial(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

    // ── Passo 3: confirmar ──
    const confirmar = async () => {
        if (salvandoRef.current) return;
        if (!valorOk || selecionadas.length === 0) return;
        salvandoRef.current = true;
        setSalvando(true);
        setErro(null);
        try {
            const dados = {
                clienteId: cliente.clienteId,
                parcelaIds: selecionadas.map(t => t.parcelaId),
                valor: deCentavos(valorCent),
                formaPagamentoNome: forma
            };
            if (observacao.trim()) dados.observacao = observacao.trim();
            const r = await cobrancasRotaService.receber(dados);
            setResultado(r);
            setPasso('sucesso');
            onRegistrado?.();
        } catch (error) {
            tratarErro(error);
        } finally {
            salvandoRef.current = false;
            setSalvando(false);
        }
    };

    function tratarErro(error) {
        const resp = error.response;
        // Sem resposta do servidor: pode ter chegado ou não. Tudo que foi digitado continua aqui.
        if (!resp) {
            setErro({
                tom: 'red',
                texto: 'Sem conexão. Nada do que você digitou foi perdido. Toque em Confirmar de novo: se já tiver sido registrado, o app avisa e não duplica.'
            });
            return;
        }
        const { codigo, itens } = resp.data || {};
        const mensagem = resp.data?.error || resp.data?.message;
        if (resp.status === 409 && codigo === 'TITULO_INDISPONIVEL') {
            const lista = Array.isArray(itens) ? itens : [];
            setMudaram(lista.map(i => ({
                id: i.parcelaId,
                nome: i.numeroExibicao ? `Pedido ${i.numeroExibicao}` : (nomeDoTitulo(notas.find(n => n.parcelaId === i.parcelaId) || {})),
                motivo: i.motivo || i.motivoBloqueio || i.texto || i.error || 'Esta nota não está mais disponível.'
            })));
            setPasso('notas');
            recarregarNotas();
            return;
        }
        if (resp.status === 409 && codigo === 'CAIXA_FECHADO') {
            setErro({ tom: 'red', texto: mensagem || 'Seu caixa de hoje já foi fechado. Peça a reabertura para registrar.' });
            onRegistrado?.(); // recarrega a aba por trás: o botão "Receber" já aparece desabilitado
            return;
        }
        if (resp.status === 409 && codigo === 'JA_REGISTRADO') {
            const quais = (Array.isArray(itens) ? itens : []).map(i => i.numeroExibicao && `Pedido ${i.numeroExibicao}`).filter(Boolean);
            setErro({
                tom: 'amber',
                texto: `${mensagem || 'Alguma dessas notas já tem um recebimento registrado.'}${quais.length ? ` (${quais.join(', ')})` : ''} Confira em "Registradas hoje".`
            });
            onRegistrado?.(); // a lista da rota atualiza por trás
            return;
        }
        if (resp.status === 403) {
            setErro({ tom: 'red', texto: mensagem || 'Você não tem permissão para receber em rota.' });
            return;
        }
        setErro({ tom: 'red', texto: mensagem || 'Não foi possível registrar. Tente de novo.' });
    }

    const novoRecebimento = () => {
        setQ('');
        setCliente(null);
        setNotas([]);
        setMarcadas(new Set());
        setTipoValor('total');
        setValorTexto('');
        setForma('Dinheiro');
        setObservacao('');
        setErro(null);
        setMudaram([]);
        setResultado(null);
        setPasso('cliente');
    };

    const voltar = () => {
        if (salvandoRef.current) return;
        setErro(null);
        setPasso(passo === 'valor' ? 'notas' : 'cliente');
    };

    const passoNum = NUMERO_DO_PASSO[passo];

    // ─────────────────────────── corpo de cada passo ───────────────────────────
    const corpoCliente = (
        <div className="space-y-3">
            <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-gray-400" aria-hidden="true" />
                <input
                    autoFocus
                    value={q}
                    onChange={e => setQ(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); }}
                    enterKeyHint="search"
                    placeholder="Nome do cliente"
                    aria-label="Buscar cliente pelo nome"
                    className="w-full border border-gray-300 rounded-xl px-3 pl-10 min-h-[52px] text-base focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                />
            </div>
            {q.trim().length < 2 && (
                <p className="text-sm text-gray-600">Digite pelo menos 2 letras do nome do cliente.</p>
            )}
            {busca.carregando && <p className="text-sm text-gray-600">Buscando…</p>}
            {busca.erro && (
                <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold text-red-700">{busca.erro}</p>
                    <button type="button" onClick={busca.recarregar} className="px-4 min-h-[44px] text-sm font-bold text-primary">Tentar novamente</button>
                </div>
            )}
            {busca.semResultado && (
                <p className="text-sm text-gray-600">Nenhuma nota em aberto para esse nome. Pedido cancelado e nota já quitada não aparecem.</p>
            )}
            {clientes.length > 0 && (
                <ul className="space-y-2">
                    {clientes.map(c => (
                        <li key={c.clienteId || c.nome}>
                            <button
                                type="button"
                                onClick={() => escolherCliente(c)}
                                className="raio-proprio w-full text-left bg-white border border-gray-200 rounded-xl px-3.5 py-3 min-h-[64px] flex items-center gap-3 active:bg-mint/40"
                            >
                                <span className="min-w-0 flex-1">
                                    <NomeClienteSaida dados={{ clienteRazao: c.razao, clienteFantasia: c.fantasia }} antigo={c.nome} emBotao className="text-sm font-extrabold text-gray-900" fantasiaClassName="text-xs font-semibold text-gray-700" />
                                    <span className="block text-xs text-gray-600 mt-0.5">
                                        {c.livres > 0 ? (
                                            <>
                                                {noPlural(c.livres, 'nota em aberto', 'notas em aberto')}
                                                {c.vencidas > 0 && <> · <span className="font-bold text-red-700">{noPlural(c.vencidas, 'vencida', 'vencidas')}</span></>}
                                            </>
                                        ) : 'Nada para receber agora'}
                                        {c.travadas > 0 && ` · ${noPlural(c.travadas, 'travada', 'travadas')}`}
                                    </span>
                                </span>
                                {c.livres > 0 && <span className="text-sm font-extrabold text-gray-900 whitespace-nowrap">{fmtMoeda(c.total)}</span>}
                                <ChevronRight className="h-5 w-5 text-gray-400 flex-shrink-0" aria-hidden="true" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {clientes.length >= 20 && (
                <p className="text-xs text-gray-500 text-center">Mostrando os primeiros 20 clientes. Digite mais letras do nome para achar outro.</p>
            )}
        </div>
    );

    const corpoNotas = (
        <div className="space-y-3">
            {mudaram.length > 0 && (
                <Alerta tom="red" icone={AlertCircle} role="alert">
                    <p className="font-bold">Nada foi registrado. Estas notas mudaram:</p>
                    <ul className="mt-1 space-y-1">
                        {mudaram.map(m => <li key={m.id || m.nome}><b>{m.nome}</b>: {m.motivo}</li>)}
                    </ul>
                    <p className="mt-1.5">As outras continuam marcadas. Confira e toque em Continuar.</p>
                </Alerta>
            )}
            {recarregando && <p className="text-sm text-gray-600">Atualizando as notas…</p>}
            {livres.length > 1 && (
                <button
                    type="button"
                    onClick={alternarTodas}
                    className="px-4 min-h-[44px] bg-white border border-primary text-primary text-sm font-bold rounded-full"
                >
                    {todasMarcadas ? 'Desmarcar todas' : 'Marcar todas'}
                </button>
            )}
            {falhaInicial && (
                <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold text-red-700">Não foi possível buscar as notas. Confira a internet.</p>
                    <button type="button" onClick={carregarInicial} className="px-4 min-h-[44px] text-sm font-bold text-primary">Tentar novamente</button>
                </div>
            )}
            {livres.length === 0 && !recarregando && !falhaInicial && (
                <Alerta tom="amber">Nenhuma nota liberada para receber deste cliente agora. O motivo aparece em cada nota abaixo.</Alerta>
            )}
            {notas.length > 0 && (
                <ListaTitulosPorCliente titulos={notas} selecionadas={marcadas} onToggle={alternar} />
            )}
        </div>
    );

    const corpoValor = (
        <div className="space-y-5">
            <div className="bg-mint/40 border border-primary/30 rounded-xl px-3.5 py-3">
                <NomeClienteSaida dados={{ clienteRazao: cliente?.razao, clienteFantasia: cliente?.fantasia }} antigo={cliente?.nome} className="text-sm font-extrabold text-gray-900" fantasiaClassName="text-xs font-semibold text-gray-700" />
                <p className="text-xs text-gray-700 mt-0.5">
                    {noPlural(selecionadas.length, 'nota marcada', 'notas marcadas')} · total {fmtMoeda(deCentavos(totalCent))}
                </p>
            </div>

            {avisosMarcados.length > 0 && (
                <Alerta tom="amber">
                    <ul className="space-y-1">
                        {avisosMarcados.map(a => (
                            <li key={a.codigo || a.texto}>
                                {a.texto}
                                {selecionadas.length > 1 && a.notas.length < selecionadas.length && (
                                    <span className="text-xs"> ({a.notas.join(', ')})</span>
                                )}
                            </li>
                        ))}
                    </ul>
                </Alerta>
            )}

            <div>
                <p className="text-sm font-medium text-gray-700 mb-2">Quanto recebeu?</p>
                <div className="grid grid-cols-2 gap-2">
                    <button
                        type="button"
                        onClick={() => { setTipoValor('total'); setErro(null); }}
                        aria-pressed={tipoValor === 'total'}
                        className={`min-h-[52px] px-2 rounded-full text-sm font-bold ${tipoValor === 'total' ? 'bg-primary text-white' : 'bg-white border border-gray-300 text-gray-700'}`}
                    >
                        Total {fmtMoeda(deCentavos(totalCent))}
                    </button>
                    <button
                        type="button"
                        onClick={() => { setTipoValor('outro'); setErro(null); setTimeout(() => campoValorRef.current?.focus(), 0); }}
                        aria-pressed={tipoValor === 'outro'}
                        className={`min-h-[52px] px-2 rounded-full text-sm font-bold ${tipoValor === 'outro' ? 'bg-primary text-white' : 'bg-white border border-gray-300 text-gray-700'}`}
                    >
                        Outro valor
                    </button>
                </div>
                {tipoValor === 'outro' && (
                    <div className="mt-3">
                        <label htmlFor="valor-recebido" className="sr-only">Valor recebido em reais</label>
                        <div className="flex items-center gap-2">
                            <span className="text-base font-bold text-gray-600">R$</span>
                            <CampoNumero
                                id="valor-recebido"
                                ref={campoValorRef}
                                step="0.01"
                                min="0"
                                value={valorTexto}
                                onChange={e => { setValorTexto(e.target.value); setErro(null); }}
                                onFocus={() => setDigitando(true)}
                                onBlur={() => setDigitando(false)}
                                onKeyDown={e => { if (e.key === 'Enter') e.target.blur(); }}
                                placeholder="0,00"
                                aria-invalid={valorMaiorQueTotal}
                                className={`flex-1 min-w-0 border rounded-xl px-3 min-h-[56px] text-xl font-extrabold focus:ring-1 focus:outline-none ${valorMaiorQueTotal ? 'border-red-400 focus:border-red-500 focus:ring-red-500' : 'border-gray-300 focus:border-primary focus:ring-primary'}`}
                            />
                            {digitando && (
                                <button
                                    type="button"
                                    onMouseDown={e => e.preventDefault()}
                                    onClick={() => campoValorRef.current?.blur()}
                                    className="px-4 min-h-[56px] bg-primary text-white rounded-full text-sm font-bold"
                                >
                                    Pronto
                                </button>
                            )}
                        </div>
                        {valorMaiorQueTotal && (
                            <p role="alert" className="text-sm font-semibold text-red-700 mt-1.5">
                                Maior que o total das notas marcadas ({fmtMoeda(deCentavos(totalCent))}). Marque mais notas ou diminua o valor.
                            </p>
                        )}
                    </div>
                )}
            </div>

            {mostrarPartilha && (
                <div className="bg-white border border-gray-200 rounded-xl">
                    <p className="px-3.5 pt-3 pb-1 text-xs font-bold uppercase tracking-widest text-gray-600">Como o valor é aplicado</p>
                    <p className="px-3.5 text-xs text-gray-600">Começa pela nota mais antiga.</p>
                    <ul className="divide-y divide-gray-100 mt-1">
                        {partilha.map(({ t, aplicado, resta }) => (
                            <li key={t.parcelaId} className="px-3.5 py-2.5 flex items-start justify-between gap-3">
                                <span className="min-w-0 text-sm font-bold text-gray-900 break-words">{rotuloNota(t)}</span>
                                <span className="text-right flex-shrink-0">
                                    <span className="block text-sm font-extrabold text-gray-900 whitespace-nowrap">
                                        {aplicado > 0 ? fmtMoeda(deCentavos(aplicado)) : 'sem valor'}
                                    </span>
                                    <span className={`block text-xs whitespace-nowrap ${resta > 0 ? 'text-amber-700 font-semibold' : 'text-gray-600'}`}>
                                        {resta > 0 ? `sobra ${fmtMoeda(deCentavos(resta))} em aberto` : 'quita a nota'}
                                    </span>
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            <div>
                <p className="text-sm font-medium text-gray-700 mb-2">Como recebeu?</p>
                <div className="grid grid-cols-2 gap-2">
                    {FORMAS.map(f => (
                        <button
                            key={f.nome}
                            type="button"
                            onClick={() => setForma(f.nome)}
                            aria-pressed={forma === f.nome}
                            className={`min-h-[52px] px-2 rounded-full text-sm font-bold ${forma === f.nome ? 'bg-primary text-white' : 'bg-white border border-gray-300 text-gray-700'}`}
                        >
                            {f.icone ? `${f.icone} ` : ''}{f.nome}
                        </button>
                    ))}
                </div>
                <p className="text-xs text-gray-700 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 mt-2">
                    {forma === 'Dinheiro'
                        ? 'O dinheiro entra no seu caixa de hoje (valor a prestar).'
                        : 'Entra no seu caixa de hoje, mas a nota só quita quando o banco confirmar o pagamento.'}
                </p>
            </div>

            <div>
                <label htmlFor="obs-recebimento" className="block text-sm font-medium text-gray-700 mb-2">Observação (opcional)</label>
                <textarea
                    id="obs-recebimento"
                    value={observacao}
                    onChange={e => setObservacao(e.target.value)}
                    rows={2}
                    className="w-full border border-gray-300 rounded-xl px-3 py-2 text-base focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                />
            </div>
        </div>
    );

    const itensResultado = Array.isArray(resultado?.itens) ? resultado.itens : [];
    const naoAplicadas = Array.isArray(resultado?.naoAplicadas) ? resultado.naoAplicadas : [];
    const avisosResultado = Array.isArray(resultado?.avisos) ? resultado.avisos.filter(a => a?.texto) : [];
    const totalRegistrado = resultado?.total != null ? Number(resultado.total) : deCentavos(valorCent);

    const corpoSucesso = (
        <div className="space-y-4">
            <div className="text-center pt-2">
                <div className="mx-auto h-16 w-16 rounded-full bg-mint flex items-center justify-center">
                    <CheckCircle2 className="h-9 w-9 text-primaryDark" aria-hidden="true" />
                </div>
                <h3 className="text-xl font-extrabold text-gray-900 mt-3">
                    {resultado?.repetido ? 'Já estava registrado' : 'Entrou no seu caixa de hoje'}
                </h3>
                <p className="text-2xl font-extrabold text-primaryDark mt-1">{fmtMoeda(totalRegistrado)}</p>
                <p className="text-sm text-gray-600">{textoNomeSaida({ dados: { clienteRazao: cliente?.razao, clienteFantasia: cliente?.fantasia }, antigo: cliente?.nome })} · {forma}</p>
            </div>

            {resultado?.repetido && (
                <Alerta tom="blue" icone={AlertCircle}>Este recebimento já tinha sido registrado agora há pouco. Nada foi duplicado.</Alerta>
            )}

            {forma !== 'Dinheiro' && (
                <Alerta tom="blue" icone={AlertCircle}>Pix e cartão só quitam a nota quando o banco confirmar o pagamento.</Alerta>
            )}

            {avisosResultado.length > 0 && (
                <Alerta tom="amber">
                    <ul className="space-y-1">{avisosResultado.map(a => <li key={a.codigo || a.texto}>{a.texto}</li>)}</ul>
                </Alerta>
            )}

            {itensResultado.length > 0 && (
                <div className="bg-white border border-gray-200 rounded-xl">
                    <p className="px-3.5 pt-3 pb-1 text-xs font-bold uppercase tracking-widest text-gray-600">Notas atendidas</p>
                    <ul className="divide-y divide-gray-100">
                        {itensResultado.map(i => {
                            const nota = notas.find(n => n.parcelaId === i.parcelaId);
                            const nome = i.numeroExibicao ? `Pedido ${i.numeroExibicao}` : (nota ? nomeDoTitulo(nota) : 'Título sem pedido');
                            const parcela = nota ? textoParcela(nota) : (i.numeroParcela != null && Number(i.numeroParcela) > 1 ? `parcela ${i.numeroParcela}` : null);
                            const resta = Number(i.saldoRestante) || 0;
                            return (
                                <li key={i.cobrancaId || i.parcelaId} className="px-3.5 py-2.5 flex items-start justify-between gap-3">
                                    <span className="min-w-0 text-sm font-bold text-gray-900 break-words">{[nome, parcela].filter(Boolean).join(' · ')}</span>
                                    <span className="text-right flex-shrink-0">
                                        <span className="block text-sm font-extrabold text-gray-900 whitespace-nowrap">{fmtMoeda(i.valorAplicado)}</span>
                                        <span className={`block text-xs whitespace-nowrap ${resta > 0.009 ? 'text-amber-700 font-semibold' : 'text-gray-600'}`}>
                                            {resta > 0.009 ? `restam ${fmtMoeda(resta)}` : 'quita a nota'}
                                        </span>
                                    </span>
                                </li>
                            );
                        })}
                    </ul>
                </div>
            )}

            {naoAplicadas.length > 0 && (
                <Alerta tom="amber">
                    Sem valor para {naoAplicadas.map(n => (n.numeroExibicao ? `Pedido ${n.numeroExibicao}` : 'uma nota')).join(', ')}: continua em aberto.
                </Alerta>
            )}

            <p className="text-xs text-gray-600 text-center">
                Errou? Em "Registradas hoje" dá para desfazer até a baixa no Caixa.
            </p>
        </div>
    );

    // ─────────────────────────── rodapé preso de cada passo ───────────────────────────
    const botaoPrimario = 'w-full min-h-[52px] bg-primary active:bg-primaryDark hover:bg-primaryDark text-white rounded-full font-bold text-base shadow-sm disabled:opacity-50 disabled:cursor-not-allowed';
    const botaoSecundario = 'w-full min-h-[48px] bg-white border border-primary text-primary rounded-full font-bold text-sm';

    let rodape = null;
    if (passo === 'notas') {
        rodape = (
            <>
                <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="text-gray-700">{noPlural(selecionadas.length, 'nota marcada', 'notas marcadas')}</span>
                    <span className="font-extrabold text-gray-900 text-base">Total {fmtMoeda(deCentavos(totalCent))}</span>
                </div>
                <button type="button" onClick={() => { setErro(null); setMudaram([]); setPasso('valor'); }} disabled={selecionadas.length === 0 || recarregando} className={botaoPrimario}>
                    Continuar
                </button>
            </>
        );
    } else if (passo === 'valor') {
        rodape = (
            <button type="button" onClick={confirmar} disabled={salvando || !valorOk || selecionadas.length === 0} className={botaoPrimario}>
                {salvando ? 'Registrando…' : `Confirmar ${fmtMoeda(deCentavos(valorCent))}`}
            </button>
        );
    } else if (passo === 'sucesso') {
        rodape = (
            <>
                <button type="button" onClick={onClose} className={botaoPrimario}>Pronto</button>
                <button type="button" onClick={novoRecebimento} className={botaoSecundario}>Receber de outro cliente</button>
            </>
        );
    }

    // Portal + z-[60]: acima do Luke (z-50); o rodapé nunca fica coberto pelo cachorro
    return createPortal(
        <div
            className="fixed inset-0 z-[60] bg-black/60 flex sm:items-center sm:justify-center"
            onKeyDown={e => { if (e.key === 'Escape') fechar(); }}
        >
            <div
                role="dialog"
                aria-modal="true"
                aria-labelledby="titulo-receber"
                className="bg-secondary w-full h-full sm:h-auto sm:max-h-[92vh] sm:max-w-lg sm:rounded-2xl flex flex-col overflow-hidden outline-none"
            >
                <div className="bg-white border-b border-gray-200 flex-shrink-0 pt-[env(safe-area-inset-top)]">
                    <div className="flex items-center gap-1 px-2 py-1.5">
                        {passo === 'notas' || passo === 'valor' ? (
                            <button type="button" onClick={voltar} aria-label="Voltar um passo" className="h-12 w-12 flex items-center justify-center text-gray-700 rounded-full active:bg-gray-100 flex-shrink-0">
                                <ChevronLeft className="h-6 w-6" />
                            </button>
                        ) : (
                            <span className="h-12 w-3 flex-shrink-0" aria-hidden="true" />
                        )}
                        <div className="min-w-0 flex-1">
                            <h2 id="titulo-receber" ref={tituloRef} tabIndex={-1} className="outline-none text-base font-extrabold text-gray-900 flex items-center gap-1.5">
                                <HandCoins className="h-4 w-4 text-primaryDark flex-shrink-0" aria-hidden="true" />
                                <span className="truncate">{TITULOS[passo]}</span>
                            </h2>
                            <p className="text-xs text-gray-600 truncate">
                                {passoNum ? `Receber de um cliente · passo ${passoNum} de 3` : 'Receber de um cliente'}
                            </p>
                        </div>
                        <button type="button" onClick={fechar} disabled={salvando} aria-label="Fechar" className="h-12 w-12 flex items-center justify-center text-gray-600 rounded-full active:bg-gray-100 flex-shrink-0 disabled:opacity-40">
                            <X className="h-6 w-6" />
                        </button>
                    </div>
                    {passoNum && (
                        <div className="flex gap-1 px-4 pb-2" aria-hidden="true">
                            {[1, 2, 3].map(n => <span key={n} className={`h-1 flex-1 rounded-full ${n <= passoNum ? 'bg-primary' : 'bg-gray-200'}`} />)}
                        </div>
                    )}
                </div>

                <div ref={corpoRef} className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-3 sm:p-4" style={{ overscrollBehavior: 'contain' }}>
                    {passo === 'cliente' && corpoCliente}
                    {passo === 'notas' && corpoNotas}
                    {passo === 'valor' && corpoValor}
                    {passo === 'sucesso' && corpoSucesso}
                </div>

                {(rodape || erro) && (
                    <div className="bg-white border-t border-gray-200 flex-shrink-0 px-3 sm:px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] space-y-2.5">
                        {erro && (
                            <Alerta tom={erro.tom} icone={erro.tom === 'red' ? AlertCircle : AlertTriangle} role="alert">{erro.texto}</Alerta>
                        )}
                        {rodape}
                    </div>
                )}
            </div>
        </div>,
        document.body
    );
}
