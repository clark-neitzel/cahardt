import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X, HandCoins, CheckCircle, Undo2, AlertCircle, AlertTriangle, Lock } from 'lucide-react';
import toast from 'react-hot-toast';
import cobrancasRotaService from '../../../services/cobrancasRotaService';
import CampoNumero from '../../../components/CampoNumero';
import ReceberClienteModal from './ReceberClienteModal';
import NomeClienteSaida, { textoNomeSaida } from '../../../components/NomeClienteSaida';
import {
    fmtMoeda, fmtData, nomeDoTitulo, numeroDoPedido, textoParcela, textoVencimento,
    seloVencimento, corDoAviso, corDoBloqueio
} from '../../../components/cobranca/formatos';

// 403/404/409: o título mudou de situação no servidor; a lista na tela está velha
const ERROS_DE_LISTA_VELHA = [403, 404, 409];

const FORMAS = ['Dinheiro', 'Pix', 'Cartão', 'Outro'];

// Modal fullscreen mobile: registrar a cobrança (total/parcial) ou "não consegui cobrar"
const CobrarTituloModal = ({ alvo, onClose, onSuccess, onDesatualizado }) => {
    // alvo: { cobrancaId?, parcelaId, clienteNome, pedidoNumero/numeroExibicao, dataCompra,
    //         numeroParcela, totalParcelas, dataVencimento, saldo (o que dá para cobrar), avisos }
    const [modo, setModo] = useState('cobrar'); // 'cobrar' | 'nao-cobrada'
    const [tipoValor, setTipoValor] = useState('total'); // 'total' | 'parcial'
    const [valorParcial, setValorParcial] = useState('');
    const [forma, setForma] = useState('Dinheiro');
    const [observacao, setObservacao] = useState('');
    const [respTipo, setRespTipo] = useState('ESCRITORIO');
    const [salvando, setSalvando] = useState(false);
    // Foco entra no modal (sem abrir teclado): Esc fecha e o leitor de tela anuncia o diálogo
    const dialogoRef = useRef(null);
    useEffect(() => { dialogoRef.current?.focus(); }, []);

    const valor = tipoValor === 'total' ? Number(alvo.saldo) : Number(String(valorParcial).replace(',', '.')) || 0;

    const handleCobrar = async () => {
        if (salvando) return;
        if (!(valor > 0)) { toast.error('Informe o valor recebido.'); return; }
        if (valor > Number(alvo.saldo) + 0.01) { toast.error(`Valor maior que o que dá para cobrar (${fmtMoeda(alvo.saldo)}).`); return; }
        try {
            setSalvando(true);
            const dados = { valor, formaPagamentoNome: forma, observacao: observacao.trim() || undefined };
            const r = alvo.cobrancaId
                ? await cobrancasRotaService.cobrar(alvo.cobrancaId, dados)
                : await cobrancasRotaService.cobrarAvulsa({ parcelaId: alvo.parcelaId, ...dados });
            toast.success(r.message || 'Cobrança registrada!');
            onSuccess();
        } catch (error) {
            // Erro de rede mantém o formulário preenchido; título que mudou volta para a lista atualizada
            toast.error(error.response?.data?.error || 'Erro ao registrar a cobrança. Confira a internet e tente de novo.', { duration: 6000 });
            if (ERROS_DE_LISTA_VELHA.includes(error.response?.status)) onDesatualizado();
        } finally {
            setSalvando(false);
        }
    };

    const handleNaoCobrada = async () => {
        if (!alvo.cobrancaId) { toast.error('"Não consegui cobrar" só vale para cobranças da carga.'); return; }
        try {
            setSalvando(true);
            const r = await cobrancasRotaService.naoCobrada(alvo.cobrancaId, {
                responsavelTipo: respTipo,
                observacao: observacao.trim() || undefined
            });
            toast.success(r.message || 'Registrado.');
            onSuccess();
        } catch (error) {
            toast.error(error.response?.data?.error || 'Erro ao registrar. Confira a internet e tente de novo.', { duration: 6000 });
            if (ERROS_DE_LISTA_VELHA.includes(error.response?.status)) onDesatualizado();
        } finally {
            setSalvando(false);
        }
    };

    const parcela = textoParcela(alvo);
    const compra = fmtData(alvo.dataCompra);
    const vencimento = textoVencimento(alvo.dataVencimento);
    // Boleto ativo vem primeiro: é o que evita o cliente pagar duas vezes
    const avisos = (alvo.avisos || [])
        .filter(a => a?.texto)
        .sort((a, b) => Number(b.codigo === 'BOLETO_ATIVO') - Number(a.codigo === 'BOLETO_ATIVO'));

    // Portal + z-[60]: sem isso o Luke (z-50) fica por cima do botão de confirmar
    return createPortal(
        <div
            className="fixed inset-0 z-[60] bg-black/60 flex items-end sm:items-center sm:justify-center"
            onKeyDown={e => { if (e.key === 'Escape' && !salvando) onClose(); }}
        >
            <div
                ref={dialogoRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby="titulo-cobrar"
                tabIndex={-1}
                className="bg-white w-full sm:max-w-md sm:rounded-2xl rounded-t-2xl max-h-[92vh] flex flex-col overflow-hidden outline-none"
            >
                <div className="px-4 py-3 border-b border-gray-100 flex items-start justify-between gap-2 flex-shrink-0">
                    <div className="flex items-start gap-2 min-w-0">
                        <div className="bg-mint p-1.5 rounded-lg flex-shrink-0"><HandCoins className="h-4 w-4 text-primaryDark" /></div>
                        <div className="min-w-0">
                            <NomeClienteSaida as="h3" id="titulo-cobrar" dados={alvo} antigo={alvo.clienteNome} className="text-sm font-bold text-gray-900" fantasiaClassName="text-xs font-semibold text-gray-700" />
                            <p className="text-xs font-semibold text-gray-700">
                                {[nomeDoTitulo(alvo), parcela, compra ? `compra ${compra}` : null].filter(Boolean).join(' · ')}
                            </p>
                            <p className="text-xs text-gray-500">
                                {[vencimento, `${fmtMoeda(alvo.saldo)} para cobrar`].filter(Boolean).join(' · ')}
                            </p>
                        </div>
                    </div>
                    <button type="button" onClick={onClose} aria-label="Fechar" className="h-11 w-11 flex items-center justify-center text-gray-500 active:text-gray-700 rounded-full flex-shrink-0"><X className="h-5 w-5" /></button>
                </div>

                <div className="flex-1 overflow-y-auto p-4 space-y-4">
                    {modo === 'cobrar' ? (
                        <>
                            {avisos.length > 0 && (
                                <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5 text-sm text-amber-800">
                                    <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" />
                                    <ul className="space-y-1 min-w-0">
                                        {avisos.map(a => <li key={a.codigo || a.texto}>{a.texto}</li>)}
                                    </ul>
                                </div>
                            )}

                            <div>
                                <p className="text-sm font-medium text-gray-700 mb-2">Quanto recebeu?</p>
                                <div className="flex gap-2">
                                    <button
                                        onClick={() => setTipoValor('total')}
                                        aria-pressed={tipoValor === 'total'}
                                        className={`flex-1 py-3 rounded-full text-sm font-bold min-h-[44px] ${tipoValor === 'total' ? 'bg-primary text-white' : 'bg-white border border-gray-300 text-gray-600'}`}
                                    >
                                        Total · {fmtMoeda(alvo.saldo)}
                                    </button>
                                    <button
                                        onClick={() => setTipoValor('parcial')}
                                        aria-pressed={tipoValor === 'parcial'}
                                        className={`flex-1 py-3 rounded-full text-sm font-bold min-h-[44px] ${tipoValor === 'parcial' ? 'bg-primary text-white' : 'bg-white border border-gray-300 text-gray-600'}`}
                                    >
                                        Parcial…
                                    </button>
                                </div>
                                {tipoValor === 'parcial' && (
                                    <CampoNumero
                                        step="0.01"
                                        min="0"
                                        autoFocus
                                        value={valorParcial}
                                        onChange={e => setValorParcial(e.target.value)}
                                        onKeyDown={e => { if (e.key === 'Enter') handleCobrar(); }}
                                        placeholder="Valor recebido (R$)"
                                        className="mt-2 w-full border border-gray-300 rounded px-3 py-3 text-base focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                                    />
                                )}
                                {tipoValor === 'parcial' && valor > 0 && valor <= Number(alvo.saldo) + 0.01 && (
                                    <p className="text-xs text-gray-500 mt-1">Restante em aberto: {fmtMoeda(Number(alvo.saldo) - valor)}</p>
                                )}
                                {tipoValor === 'parcial' && valor > Number(alvo.saldo) + 0.01 && (
                                    <p className="text-xs font-semibold text-red-700 mt-1">Maior que o que dá para cobrar: {fmtMoeda(alvo.saldo)}</p>
                                )}
                            </div>

                            <div>
                                <p className="text-sm font-medium text-gray-700 mb-2">Forma de pagamento</p>
                                <div className="grid grid-cols-2 gap-2">
                                    {FORMAS.map(f => (
                                        <button
                                            key={f}
                                            onClick={() => setForma(f)}
                                            aria-pressed={forma === f}
                                            className={`py-3 rounded-full text-sm font-bold min-h-[44px] ${forma === f ? 'bg-primary text-white' : 'bg-white border border-gray-300 text-gray-600'}`}
                                        >
                                            {f === 'Dinheiro' ? '💵 ' : f === 'Pix' ? '📱 ' : f === 'Cartão' ? '💳 ' : ''}{f}
                                        </button>
                                    ))}
                                </div>
                                {forma === 'Dinheiro' && (
                                    <p className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2 mt-2">
                                        O dinheiro entra no seu caixa de hoje (valor a prestar).
                                    </p>
                                )}
                            </div>

                            <div>
                                <p className="text-sm font-medium text-gray-700 mb-2">Observação (opcional)</p>
                                <textarea
                                    value={observacao}
                                    onChange={e => setObservacao(e.target.value)}
                                    rows={2}
                                    className="w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                                />
                            </div>
                        </>
                    ) : (
                        <>
                            <div className="flex items-start gap-2 bg-gray-50 border border-gray-200 rounded-xl px-3 py-2.5 text-sm text-gray-600">
                                <AlertCircle className="h-4 w-4 mt-0.5 flex-shrink-0 text-gray-500" />
                                <span>Só registro: o título <b>continua em aberto</b> e nada entra no seu caixa. Marque quem fica responsável por resolver.</span>
                            </div>
                            <div className="flex gap-2">
                                <button
                                    onClick={() => setRespTipo('ESCRITORIO')}
                                    aria-pressed={respTipo === 'ESCRITORIO'}
                                    className={`flex-1 py-3 rounded-full text-sm font-bold min-h-[44px] ${respTipo === 'ESCRITORIO' ? 'bg-primary text-white' : 'bg-white border border-gray-300 text-gray-600'}`}
                                >
                                    Escritório responsável
                                </button>
                                <button
                                    onClick={() => setRespTipo('VENDEDOR')}
                                    aria-pressed={respTipo === 'VENDEDOR'}
                                    className={`flex-1 py-3 rounded-full text-sm font-bold min-h-[44px] ${respTipo === 'VENDEDOR' ? 'bg-primary text-white' : 'bg-white border border-gray-300 text-gray-600'}`}
                                >
                                    Vendedor responsável
                                </button>
                            </div>
                            <div>
                                <p className="text-sm font-medium text-gray-700 mb-2">O que aconteceu? (opcional)</p>
                                <textarea
                                    value={observacao}
                                    onChange={e => setObservacao(e.target.value)}
                                    rows={2}
                                    placeholder="Ex.: cliente fechado, pediu para voltar semana que vem…"
                                    className="w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                                />
                            </div>
                        </>
                    )}
                </div>

                <div className="px-4 pt-4 pb-[calc(1rem+env(safe-area-inset-bottom))] border-t border-gray-100 space-y-2 flex-shrink-0">
                    {modo === 'cobrar' ? (
                        <>
                            <button
                                onClick={handleCobrar}
                                disabled={salvando}
                                className="w-full py-3 bg-primary active:bg-primaryDark text-white rounded-full font-bold text-sm shadow-sm disabled:opacity-50 min-h-[44px]"
                            >
                                {salvando ? 'Registrando…' : `Confirmar cobrança de ${fmtMoeda(valor)}`}
                            </button>
                            {alvo.cobrancaId && (
                                <button
                                    onClick={() => setModo('nao-cobrada')}
                                    disabled={salvando}
                                    className="w-full py-3 bg-white border border-gray-300 text-gray-600 rounded-full font-medium text-sm min-h-[44px]"
                                >
                                    😕 Não consegui cobrar
                                </button>
                            )}
                        </>
                    ) : (
                        <>
                            <button
                                onClick={handleNaoCobrada}
                                disabled={salvando}
                                className="w-full py-3 bg-primary active:bg-primaryDark text-white rounded-full font-bold text-sm shadow-sm disabled:opacity-50 min-h-[44px]"
                            >
                                {salvando ? 'Registrando…' : 'Registrar: não consegui cobrar'}
                            </button>
                            <button
                                onClick={() => setModo('cobrar')}
                                className="w-full py-3 bg-white border border-gray-300 text-gray-600 rounded-full font-medium text-sm min-h-[44px]"
                            >
                                Voltar
                            </button>
                        </>
                    )}
                </div>
            </div>
        </div>,
        document.body
    );
};

// Número do pedido e data da compra, numa linha (o que o cliente reconhece)
const identificacao = (c) => [
    nomeDoTitulo(c),
    textoParcela(c),
    c.dataCompra ? `compra ${fmtData(c.dataCompra)}` : null
].filter(Boolean).join(' · ');

// Cobranças em rota. Dois usos:
//  - `embutido` (padrão de uso real): seção dentro da aba Entregas da tela Rota
//  - solto: aba própria no painel do motorista (/minhas-entregas)
const CobrancasRotaAba = ({ embutido = false, vendedorId, somenteLeitura = false, onCaixa, recarregar = 0 }) => {
    const [dados, setDados] = useState({ pendentes: [], trabalhadasHoje: [], indisponiveis: [], souEu: true });
    const [loading, setLoading] = useState(true);
    const [alvoCobranca, setAlvoCobranca] = useState(null);
    const [receberAberto, setReceberAberto] = useState(false);

    // silencioso: atualiza por trás (a tela "Receber" está aberta por cima; a lista não pisca)
    const fetchMinhas = async (silencioso = false) => {
        try {
            if (silencioso !== true) setLoading(true);
            const data = await cobrancasRotaService.minhas(vendedorId);
            setDados(data);
            onCaixa?.(data?.caixa || null);
        } catch {
            toast.error('Erro ao carregar cobranças. Verifique seu 4G.');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => { fetchMinhas(); }, [vendedorId]);
    // O pai (Rota) registrou um recebimento pelo cartão da entrega: atualiza por trás
    useEffect(() => { if (recarregar > 0) fetchMinhas(true); }, [recarregar]);

    // Só quem está vendo a PRÓPRIA lista cobra (o escritório olhando a rota alheia não registra por ele)
    const podeRegistrar = !somenteLeitura && dados.souEu !== false;
    const indisponiveis = dados.indisponiveis || [];
    // Caixa de hoje já fechado: o servidor recusa registrar; aqui só evita o toque em vão
    const caixaFechado = !!dados.caixa?.fechado;
    const msgCaixaFechado = dados.caixa?.mensagem || 'Seu caixa de hoje já foi fechado. Peça a reabertura para registrar.';

    const handleDesfazer = async (c) => {
        const num = numeroDoPedido(c);
        const msg = c.status === 'NAO_COBRADA'
            ? `Desfazer o registro de "não cobrada"${num ? ` da nota ${num}` : ''} (${textoNomeSaida({ dados: c, antigo: c.clienteNome })})?`
            : `Desfazer o recebimento de ${fmtMoeda(c.valorCobrado)}${num ? ` da nota ${num}` : ''} (${textoNomeSaida({ dados: c, antigo: c.clienteNome })})? As outras notas desse recebimento continuam registradas.`;
        if (!window.confirm(msg)) return;
        try {
            await cobrancasRotaService.desfazer(c.id);
            toast.success('Registro desfeito.');
            fetchMinhas();
        } catch (error) {
            toast.error(error.response?.data?.error || 'Erro ao desfazer.');
        }
    };

    // Pendente da carga: o que dá para cobrar já desconta o que foi informado no Caixa
    const abrirCobranca = (c) => setAlvoCobranca({
        ...c,
        cobrancaId: c.id,
        saldo: c.saldoCobravel ?? c.saldoParcela
    });

    // Embutido na aba Entregas: o cabeçalho "Cobranças a fazer" aparece SEMPRE
    // (senão ninguém descobre a função); só a lista é que ocupa espaço quando existe.
    const vazio = !loading && dados.pendentes.length === 0 && dados.trabalhadasHoje.length === 0 && indisponiveis.length === 0;

    // Botão grande: o caminho mais curto para "o cliente pagou aqui na rua"
    const botaoReceber = podeRegistrar && (
        <div className={embutido ? 'mb-3' : ''}>
            <button
                type="button"
                onClick={() => setReceberAberto(true)}
                disabled={caixaFechado}
                className="w-full md:w-auto md:min-w-[320px] min-h-[60px] px-6 flex items-center justify-center gap-2 bg-primary hover:bg-primaryDark active:bg-primaryDark text-white text-base font-extrabold rounded-full shadow-sm disabled:bg-gray-200 disabled:text-gray-500 disabled:shadow-none disabled:cursor-not-allowed"
            >
                <HandCoins className="h-6 w-6 flex-shrink-0" aria-hidden="true" />
                <span>Receber de um cliente</span>
            </button>
            {caixaFechado && (
                <div role="status" className="mt-2 flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5 text-sm text-amber-800">
                    <Lock className="h-4 w-4 mt-0.5 flex-shrink-0" aria-hidden="true" />
                    <span className="min-w-0 break-words">{msgCaixaFechado}</span>
                </div>
            )}
        </div>
    );

    return (
        <div className={embutido ? 'mb-4' : 'px-4 space-y-4'}>
            {embutido && (
                <div className="flex items-center gap-2 mb-2 flex-wrap">
                    <h3 className="text-[13px] font-bold text-primaryDark flex items-center gap-1.5">
                        <HandCoins className="h-4 w-4" /> Cobranças a fazer
                    </h3>
                    <span className="bg-mint text-primaryDark text-xs font-bold px-2 py-0.5 rounded-full">{dados.pendentes.length}</span>
                    {vazio && (
                        <span className="text-xs text-gray-500">
                            {podeRegistrar ? 'nenhum título pendurado na carga' : 'nenhuma cobrança deste motorista hoje'}
                        </span>
                    )}
                    {!podeRegistrar && (
                        <span className="ml-auto text-xs text-gray-500">somente visualização</span>
                    )}
                </div>
            )}

            {botaoReceber}

            {loading ? (
                <div className={embutido ? 'text-[12px] text-gray-500 py-2' : 'text-center py-10 opacity-60'}>
                    {embutido ? 'Carregando cobranças…' : (
                        <>
                            <HandCoins className="h-10 w-10 text-primary animate-pulse mb-3 mx-auto" />
                            <p className="font-semibold text-gray-600">Carregando cobranças…</p>
                        </>
                    )}
                </div>
            ) : (
                <>
                    {/* Pendentes das minhas cargas */}
                    {vazio && !embutido && (
                        <div className="text-center py-10 bg-white rounded-xl shadow-sm border border-gray-100">
                            <CheckCircle className="h-12 w-12 text-green-400 mx-auto mb-2" />
                            <p className="text-lg font-bold text-gray-800">Nenhuma cobrança na carga</p>
                            <p className="text-sm text-gray-500 mt-1 px-6">Se um cliente pagar na rua, toque em Receber de um cliente.</p>
                        </div>
                    )}

                    <div className={embutido ? 'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2' : 'space-y-4'}>
                    {dados.pendentes.map(c => {
                        const atraso = seloVencimento(c.dataVencimento);
                        return (
                        <div key={c.id} className="bg-white rounded-xl shadow-sm border border-gray-200 p-4 flex flex-col">
                            <div className="flex items-start justify-between gap-2">
                                <NomeClienteSaida as="h3" dados={c} antigo={c.clienteNome} className="text-base font-bold text-gray-900" fantasiaClassName="text-sm font-semibold text-gray-700" />
                                <span className="text-base font-bold text-gray-900 whitespace-nowrap">{fmtMoeda(c.saldoCobravel ?? c.saldoParcela)}</span>
                            </div>
                            <p className="text-sm font-semibold text-gray-700 mt-0.5">{identificacao(c)}</p>
                            <p className="text-xs text-gray-500">
                                {[textoVencimento(c.dataVencimento), c.embarqueNumero ? `Carga #${c.embarqueNumero}` : null].filter(Boolean).join(' · ')}
                            </p>
                            {(atraso || c.avisos?.length > 0) && (
                                <div className="flex flex-wrap gap-1 mt-2">
                                    {atraso && <span className={`px-2 py-1 text-xs font-semibold rounded-xl ${atraso.cls}`}>{atraso.texto}</span>}
                                    {(c.avisos || []).filter(a => a?.texto).map(a => (
                                        <span key={a.codigo || a.texto} className={`px-2 py-1 text-xs font-semibold leading-snug rounded-xl ${corDoAviso(a.codigo)}`}>{a.texto}</span>
                                    ))}
                                </div>
                            )}
                            {podeRegistrar && (
                                <div className="mt-auto pt-3">
                                    <button
                                        type="button"
                                        onClick={() => abrirCobranca(c)}
                                        disabled={caixaFechado}
                                        className="w-full py-2.5 bg-primary active:bg-primaryDark text-white rounded-full text-sm font-bold shadow-sm min-h-[44px] disabled:bg-gray-200 disabled:text-gray-500 disabled:shadow-none"
                                    >
                                        <HandCoins className="inline h-4 w-4 mr-1 -mt-0.5" /> Cobrar
                                    </button>
                                </div>
                            )}
                        </div>
                        );
                    })}
                    </div>

                    {/* Saíram da lista de cobrar (pagas, canceladas, aguardando banco) */}
                    {indisponiveis.length > 0 && (
                        <div className={embutido ? 'mt-3' : ''}>
                            <p className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-2 px-1">Não precisa cobrar</p>
                            <div className={embutido ? 'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2' : 'space-y-2'}>
                                {indisponiveis.map(c => (
                                    <div key={c.id} className="bg-gray-50 rounded-xl border border-gray-200 p-3">
                                        <NomeClienteSaida dados={c} antigo={c.clienteNome} className="text-sm font-semibold text-gray-700" fantasiaClassName="text-xs font-semibold text-gray-600" />
                                        <p className="text-xs text-gray-600">{identificacao(c)}</p>
                                        <span className={`inline-block mt-1.5 px-2 py-1 text-xs font-semibold leading-snug rounded-xl ${corDoBloqueio(c.codigoBloqueio)}`}>
                                            {c.motivoBloqueio || 'Fale com o escritório'}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Trabalhadas hoje */}
                    {dados.trabalhadasHoje.length > 0 && (
                        <div className={embutido ? 'mt-3' : ''}>
                            <p className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-2 px-1">Registradas hoje</p>
                            <div className={embutido ? 'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2' : 'space-y-2'}>
                                {dados.trabalhadasHoje.map(c => (
                                    <div key={c.id} className="bg-white rounded-xl shadow-sm border border-gray-200 p-3">
                                        <div className="flex items-start justify-between gap-2">
                                            <NomeClienteSaida dados={c} antigo={c.clienteNome} className="text-sm font-semibold text-gray-900" fantasiaClassName="text-xs font-semibold text-gray-700" />
                                            {c.status === 'NAO_COBRADA' ? (
                                                <span className="px-2 py-1 text-xs font-semibold rounded-full bg-amber-100 text-amber-800 whitespace-nowrap">Não cobrada</span>
                                            ) : c.status === 'BAIXADA' ? (
                                                <span className="px-2 py-1 text-xs font-semibold rounded-full bg-green-100 text-green-800 whitespace-nowrap">Baixada ✓</span>
                                            ) : (
                                                <span className="px-2 py-1 text-xs font-semibold rounded-full bg-blue-100 text-blue-800 whitespace-nowrap">Cobrada ✓</span>
                                            )}
                                        </div>
                                        <div className="flex items-center justify-between gap-2">
                                            <div className="min-w-0">
                                                <p className="text-xs text-gray-700">{identificacao(c)}</p>
                                                <p className="text-xs text-gray-500">
                                                    {c.status === 'NAO_COBRADA'
                                                        ? `${c.responsavelTipo === 'VENDEDOR' ? 'Vendedor responsável' : 'Escritório responsável'}`
                                                        : `${fmtMoeda(c.valorCobrado)}${c.formaPagamentoNome ? ` · ${c.formaPagamentoNome}` : ''}${c.status === 'BAIXADA' ? ' · baixada no caixa' : ' · aguarda caixa'}`}
                                                </p>
                                            </div>
                                            {c.status !== 'BAIXADA' && podeRegistrar && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleDesfazer(c)}
                                                    className="h-11 w-11 flex items-center justify-center flex-shrink-0 text-gray-500 active:text-gray-700 rounded-full active:bg-gray-100"
                                                    title="Desfazer registro"
                                                    aria-label={`Desfazer registro de ${textoNomeSaida({ dados: c, antigo: c.clienteNome })}`}
                                                >
                                                    <Undo2 className="h-4 w-4" />
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </>
            )}

            {alvoCobranca && (
                <CobrarTituloModal
                    alvo={alvoCobranca}
                    onClose={() => setAlvoCobranca(null)}
                    onSuccess={() => { setAlvoCobranca(null); fetchMinhas(); }}
                    onDesatualizado={() => { setAlvoCobranca(null); fetchMinhas(); }}
                />
            )}

            {receberAberto && (
                <ReceberClienteModal
                    onClose={() => setReceberAberto(false)}
                    onRegistrado={() => fetchMinhas(true)}
                />
            )}
        </div>
    );
};

export default CobrancasRotaAba;
