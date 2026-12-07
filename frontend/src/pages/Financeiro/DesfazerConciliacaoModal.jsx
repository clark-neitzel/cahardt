import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X, Loader2, Undo2, AlertTriangle } from 'lucide-react';
import toast from 'react-hot-toast';
import conciliacaoService from '../../services/conciliacaoBancariaService';
import { useAuth } from '../../contexts/AuthContext';

/**
 * Desfazer a conciliação de uma saída (E6) — uma regra só, com pergunta e motivo.
 *  - Saída simples: "manter o pagamento e só soltar do extrato" OU "estornar também e reabrir".
 *  - Saída parcial / em vários títulos: só estornar (as baixas dadas pela conciliação voltam a ficar em aberto).
 *  - Qualquer outro caso (o backend diz "SIMPLES": entrada, ignorada, transferência, grupo): mostra o que
 *    vai acontecer (frase do servidor) e pede só a confirmação — nada é desfeito sem a pessoa saber.
 *  - Entrada que virou "receita avulsa" (tipoBaixa RECEITA_AVULSA): mesma pergunta, mas estornar CANCELA
 *    a receita — ela nunca volta a ficar em aberto.
 * O que o desfazer mexe vem de GET /:id/desfazer-info — a tela não adivinha.
 * Clicar fora NÃO fecha (o motivo digitado não se perde).
 */

const fmt = (v) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtData = (ymd) => (ymd ? `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}` : '');
const MOTIVOS_RAPIDOS = ['Linha escolhida errada', 'Valor errado', 'Lançado em duplicidade'];

const DesfazerConciliacaoModal = ({ lancamento, onClose, onSuccess }) => {
    const { user } = useAuth();
    const [info, setInfo] = useState(null);
    const [erroInfo, setErroInfo] = useState('');
    const [acao, setAcao] = useState(''); // 'MANTER_BAIXA' | 'ESTORNAR_BAIXA'
    const [motivo, setMotivo] = useState('');
    const [tentou, setTentou] = useState(false);
    const [salvando, setSalvando] = useState(false);
    const [erroServidor, setErroServidor] = useState('');
    const [descartar, setDescartar] = useState(false);
    const enviando = useRef(false);
    const corpoRef = useRef(null);

    const carregar = useCallback(() => {
        setErroInfo('');
        setInfo(null);
        conciliacaoService.desfazerInfo(lancamento.id)
            .then(setInfo)
            .catch((e) => setErroInfo(e.response?.data?.error || 'Não consegui ver o que esta conciliação mexeu.'));
    }, [lancamento.id]);
    useEffect(() => { carregar(); }, [carregar]);

    const pedirFechar = useCallback(() => {
        if (salvando) return;
        if (motivo.trim() || acao) setDescartar(true); else onClose();
    }, [salvando, motivo, acao, onClose]);
    useEffect(() => {
        const tecla = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); pedirFechar(); } };
        window.addEventListener('keydown', tecla);
        return () => window.removeEventListener('keydown', tecla);
    }, [pedirFechar]);

    // Se o servidor não respondeu e a linha NÃO é saída conciliada/parcial, ainda dá para confirmar o
    // desfazer simples (texto neutro). Saída conciliada precisa da resposta (tem escolha e motivo).
    const saidaConciliada = lancamento.tipo === 'DEBITO' && (lancamento.status === 'CONCILIADO' || lancamento.status === 'PARCIAL');
    const modoNeutro = !!erroInfo && !info && !saidaConciliada;
    const regra = info?.regra || (modoNeutro ? 'SIMPLES' : null);
    const efeitoDoServidor = typeof info?.efeito === 'string' ? info.efeito : '';
    const destaqueAmbar = !!info?.emGrupo || /cancelad/i.test(efeitoDoServidor);
    const baixas = info?.baixas || [];
    const receitaAvulsa = info?.tipoBaixa === 'RECEITA_AVULSA';
    const podeEstornarTodas = baixas.length > 0 && baixas.every((b) => b.podeEstornar);
    const bloqueio = baixas.find((b) => !b.podeEstornar);
    const precisaMotivo = regra === 'ESCOLHER' || regra === 'SO_ESTORNAR';
    const estorna = regra === 'SO_ESTORNAR' || (regra === 'ESCOLHER' && acao === 'ESTORNAR_BAIXA');

    const erros = {};
    if (regra === 'ESCOLHER' && !acao) erros.acao = 'Escolha uma das duas opções.';
    if (precisaMotivo && motivo.trim().length < 3) erros.motivo = 'Escreva o motivo — ele fica registrado.';

    const confirmar = async (e) => {
        e?.preventDefault();
        if (enviando.current || salvando || (!info && !modoNeutro)) return;
        setTentou(true);
        setErroServidor('');
        if (Object.keys(erros).length > 0) {
            setTimeout(() => corpoRef.current?.querySelector('[data-erro="true"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 30);
            return;
        }
        enviando.current = true;
        setSalvando(true);
        try {
            const dados = {};
            if (regra === 'ESCOLHER') { dados.acao = acao; dados.motivo = motivo.trim(); }
            else if (regra === 'SO_ESTORNAR') dados.motivo = motivo.trim();
            const r = await conciliacaoService.desfazer(lancamento.id, dados);
            toast.success(r.message || 'Conciliação desfeita.');
            onSuccess();
        } catch (err) {
            const msg = err.response?.data?.error || 'Não deu certo — nada foi desfeito. Tente de novo.';
            setErroServidor(msg);
            // A linha mudou enquanto a janela estava aberta: o que está na tela não vale mais
            if (err.response?.status === 409 || /recarregue/i.test(msg)) setInfo(null);
        } finally {
            enviando.current = false;
            setSalvando(false);
        }
    };

    const opcao = (valor, titulo, texto, { desabilitada = false, motivoBloqueio = '', perigo = false } = {}) => {
        const marcada = acao === valor;
        return (
            <label
                className={`block rounded-xl border p-3 md:p-4 min-h-[44px] ${desabilitada ? 'border-gray-200 bg-gray-50 cursor-not-allowed' : marcada ? (perigo ? 'border-red-400 bg-red-50 ring-1 ring-red-300 cursor-pointer' : 'border-primary bg-mint/40 ring-1 ring-primary cursor-pointer') : 'border-gray-300 hover:bg-gray-50 cursor-pointer'}`}
            >
                <div className="flex items-start gap-3">
                    <input
                        type="radio"
                        name="acao-desfazer"
                        value={valor}
                        checked={marcada}
                        disabled={desabilitada}
                        onChange={() => setAcao(valor)}
                        className="mt-1 h-4 w-4 shrink-0 accent-[#00754A]"
                    />
                    <div className="min-w-0">
                        <div className={`text-sm font-bold ${desabilitada ? 'text-gray-500' : 'text-gray-900'}`}>{titulo}</div>
                        <div className="text-sm text-gray-600 mt-0.5 break-words">{texto}</div>
                        {desabilitada && motivoBloqueio && <div className="text-xs font-semibold text-amber-800 mt-1.5 break-words">{motivoBloqueio}</div>}
                    </div>
                </div>
            </label>
        );
    };

    const rotuloBotao = regra === 'ESCOLHER'
        ? (acao === 'ESTORNAR_BAIXA' ? (receitaAvulsa ? 'Cancelar a receita' : 'Estornar e reabrir')
            : acao === 'MANTER_BAIXA' ? (receitaAvulsa ? 'Manter a receita e soltar' : 'Manter o pagamento e soltar') : 'Desfazer conciliação')
        : regra === 'SO_ESTORNAR' ? 'Estornar e desfazer' : 'Desfazer conciliação';
    const botaoPerigo = estorna;

    return (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end md:items-center justify-center md:p-4" role="dialog" aria-modal="true" aria-label="Desfazer conciliação">
            <div className="bg-white rounded-t-2xl md:rounded-2xl shadow-xl w-full max-w-full md:max-w-2xl max-h-[94dvh] md:max-h-[90dvh] flex flex-col min-h-0">
                <div className="px-4 md:px-5 py-3 border-b border-gray-100 flex items-start justify-between gap-2 shrink-0">
                    <div className="min-w-0">
                        <p className="text-xs text-gray-500 break-words">{fmtData(lancamento.data)} · <span className={`font-semibold ${lancamento.tipo === 'CREDITO' ? 'text-green-700' : 'text-red-700'}`}>{lancamento.tipo === 'CREDITO' ? '+' : '−'} R$ {fmt(lancamento.valor)}</span> · {lancamento.descricao || 'sem descrição'}</p>
                        <h2 className="font-bold text-gray-900 text-base md:text-lg">Desfazer a conciliação</h2>
                    </div>
                    <button type="button" onClick={pedirFechar} className="w-11 h-11 -mr-2 -mt-1 inline-flex items-center justify-center text-gray-500 hover:text-gray-700 rounded-full hover:bg-gray-100 shrink-0" title="Fechar" aria-label="Fechar">
                        <X className="w-5 h-5" />
                    </button>
                </div>

                <form onSubmit={confirmar} noValidate className="flex flex-col min-h-0 flex-1">
                    <div className="px-4 md:px-5 py-3 bg-[#f7faf8] border-b border-[#e3ece8] shrink-0">
                        {descartar ? (
                            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                                <p className="text-sm font-semibold text-gray-800 flex-1">Sair sem desfazer? O que você escolheu será descartado.</p>
                                <div className="flex gap-2">
                                    <button type="button" onClick={() => setDescartar(false)} className="flex-1 sm:flex-none px-4 py-2 min-h-[44px] md:min-h-0 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-semibold text-sm">Continuar</button>
                                    <button type="button" onClick={onClose} className="flex-1 sm:flex-none px-4 py-2 min-h-[44px] md:min-h-0 bg-red-600 hover:bg-red-700 text-white rounded-full font-semibold text-sm">Sair</button>
                                </div>
                            </div>
                        ) : (
                            <div className="flex flex-wrap items-center gap-2">
                                <button
                                    type="submit"
                                    disabled={salvando || (!info && !modoNeutro) || Object.keys(erros).length > 0}
                                    className={`flex-1 sm:flex-none px-5 py-2 min-h-[44px] md:min-h-0 text-white rounded-full shadow-sm font-semibold text-sm inline-flex items-center justify-center gap-1.5 disabled:opacity-60 ${botaoPerigo ? 'bg-red-600 hover:bg-red-700' : destaqueAmbar ? 'bg-amber-600 hover:bg-amber-700' : 'bg-primary hover:bg-primaryDark'}`}
                                >
                                    {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Undo2 className="h-4 w-4" />}
                                    {salvando ? 'Desfazendo…' : rotuloBotao}
                                </button>
                                <button type="button" onClick={pedirFechar} disabled={salvando} className="px-4 py-2 min-h-[44px] md:min-h-0 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm disabled:opacity-60">Voltar</button>
                                {info && Object.keys(erros).length > 0 && (
                                    <p className="basis-full md:basis-auto md:flex-1 text-xs text-gray-600">
                                        {erros.acao ? 'Escolha uma opção' : ''}{erros.acao && erros.motivo ? ' e ' : ''}{erros.motivo ? (erros.acao ? 'escreva o motivo' : 'Escreva o motivo') : ''} para continuar.
                                    </p>
                                )}
                            </div>
                        )}
                    </div>

                    <div ref={corpoRef} className="p-4 md:p-5 space-y-4 overflow-y-auto overscroll-contain min-h-0 flex-1">
                        {erroServidor && (
                            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 flex gap-2" role="alert">
                                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                                <span className="min-w-0 break-words flex-1">{erroServidor}</span>
                                {!info && <button type="button" onClick={() => { setErroServidor(''); carregar(); }} className="shrink-0 font-bold text-red-800 underline min-h-[44px] md:min-h-0">Recarregar</button>}
                            </div>
                        )}

                        {erroInfo && !modoNeutro ? (
                            <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 flex flex-wrap items-center gap-3" role="alert">
                                <AlertTriangle className="h-4 w-4 shrink-0" />
                                <span className="flex-1 min-w-[10rem]">{erroInfo}</span>
                                <button type="button" onClick={carregar} className="px-4 py-2 min-h-[44px] md:min-h-0 bg-white border border-red-300 text-red-700 rounded-full font-semibold text-sm">Tentar de novo</button>
                            </div>
                        ) : !info && !modoNeutro ? (
                            !erroServidor && <div className="text-center text-gray-500 text-sm py-6 flex items-center justify-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Conferindo o que esta conciliação mexeu…</div>
                        ) : (
                            <>
                                {modoNeutro && (
                                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 flex flex-wrap items-center gap-2" role="alert">
                                        <AlertTriangle className="h-4 w-4 shrink-0" />
                                        <span className="flex-1 min-w-[10rem] break-words">{erroInfo}</span>
                                        <button type="button" onClick={carregar} className="shrink-0 font-bold underline min-h-[44px] md:min-h-0">Tentar de novo</button>
                                    </div>
                                )}
                                {baixas.length > 0 && (
                                    <div>
                                        <p className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-2">Esta linha está ligada a</p>
                                        <ul className="space-y-2">
                                            {baixas.map((b) => (
                                                <li key={b.pagamentoId} className="rounded-xl border border-gray-200 bg-gray-50 p-3 text-sm flex items-start justify-between gap-3">
                                                    <div className="min-w-0">
                                                        <div className="font-semibold text-gray-900 break-words">{receitaAvulsa ? (b.cliente || 'Receita avulsa') : (b.fornecedor || b.descricao || 'Despesa')}</div>
                                                        <div className="text-xs text-gray-600 break-words">
                                                            {(receitaAvulsa
                                                                ? [b.descricao, b.categoria]
                                                                : [b.fornecedor && b.descricao ? b.descricao : null, b.numeroNota ? `NF ${b.numeroNota}` : null, b.parcela ? `parcela ${b.parcela}` : null]
                                                            ).filter(Boolean).join(' · ') || ' '}
                                                        </div>
                                                        {b.criadaPelaConciliacao && <div className="text-xs text-primaryDark font-semibold mt-0.5">Lançada por esta conciliação</div>}
                                                    </div>
                                                    <div className="text-right whitespace-nowrap font-semibold text-gray-900">
                                                        R$ {fmt(b.valor)}
                                                        {(Number(b.juros) > 0 || Number(b.multa) > 0) && <div className="text-xs font-normal text-gray-500">+ R$ {fmt(Number(b.juros || 0) + Number(b.multa || 0))} juros/multa</div>}
                                                    </div>
                                                </li>
                                            ))}
                                        </ul>
                                    </div>
                                )}

                                {regra === 'ESCOLHER' && (
                                    <div data-erro={tentou && erros.acao ? 'true' : undefined}>
                                        <p className="text-sm font-semibold text-gray-800 mb-2">O que fazer com {receitaAvulsa ? 'a receita' : 'o pagamento'}?</p>
                                        <div className="space-y-2">
                                            {opcao('MANTER_BAIXA', receitaAvulsa ? 'Manter a receita, só soltar do extrato' : 'Manter o pagamento, só soltar do extrato',
                                                receitaAvulsa
                                                    ? 'A receita continua recebida no Contas a Receber. Só desliga esta linha do extrato — depois você liga de novo à linha certa.'
                                                    : 'A conta continua Paga no Contas a Pagar. Só desliga esta linha do extrato — depois você liga de novo à linha certa.')}
                                            {opcao('ESTORNAR_BAIXA', receitaAvulsa ? 'Estornar e cancelar a receita' : 'Estornar também o pagamento e reabrir a conta',
                                                receitaAvulsa
                                                    ? 'A receita é cancelada e sai de Outras receitas na DRE. Ela não volta a ficar em aberto e a linha volta para Pendente.'
                                                    : baixas.some((b) => b.criadaPelaConciliacao)
                                                        ? 'O pagamento é desfeito e a conta volta a ficar em aberto no Contas a Pagar. A despesa continua cadastrada.'
                                                        : 'O pagamento é desfeito e a conta volta a ficar em aberto no Contas a Pagar.',
                                                {
                                                    desabilitada: !podeEstornarTodas,
                                                    perigo: true,
                                                    motivoBloqueio: !podeEstornarTodas ? (bloqueio?.motivoBloqueio || info?.motivoBloqueio || 'Este pagamento não pode ser estornado por aqui.') : ''
                                                })}
                                        </div>
                                        {tentou && erros.acao && <p className="text-xs font-medium text-red-700 mt-1.5" role="alert">{erros.acao}</p>}
                                    </div>
                                )}

                                {regra === 'SO_ESTORNAR' && (
                                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                                        Esta linha foi conciliada com {baixas.length > 1 ? `${baixas.length} títulos` : 'um título'} (parcial ou vários de uma vez). Desfazer <strong>estorna os pagamentos</strong> dados por ela: {baixas.length > 1 ? 'todos voltam' : 'ele volta'} a ficar em aberto no Contas a Pagar e a linha volta para Pendente.
                                    </div>
                                )}

                                {regra === 'SIMPLES' && (
                                    <div className={`rounded-xl border p-3 text-sm ${destaqueAmbar ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-gray-200 bg-gray-50 text-gray-700'}`} role={destaqueAmbar ? 'alert' : undefined}>
                                        {destaqueAmbar && <div className="flex items-center gap-1.5 font-bold mb-1"><AlertTriangle className="h-4 w-4 shrink-0" /> Atenção: isto desfaz mais de uma coisa</div>}
                                        {modoNeutro
                                            ? <>Não consegui conferir o que esta linha mexeu. Ao confirmar, ela volta para <strong>Pendente</strong>; se fizer parte de um grupo, o grupo é desfeito por inteiro; se o grupo tiver tarifa, a despesa da tarifa é cancelada junto.</>
                                            : efeitoDoServidor
                                                ? efeitoDoServidor
                                                : <>A linha volta para <strong>Pendente</strong>.</>}
                                    </div>
                                )}

                                {precisaMotivo && (
                                    <div data-erro={tentou && erros.motivo ? 'true' : undefined}>
                                        <label htmlFor="motivo-desfazer" className="text-sm font-medium text-gray-700 block mb-1">Motivo <span className="text-red-600">*</span></label>
                                        <textarea
                                            id="motivo-desfazer"
                                            value={motivo}
                                            onChange={(e) => setMotivo(e.target.value)}
                                            rows={2}
                                            placeholder="Por que está desfazendo?"
                                            className={`w-full border rounded px-3 py-2 text-sm focus:ring-1 focus:outline-none ${tentou && erros.motivo ? 'border-red-400 focus:border-red-500 focus:ring-red-500' : 'border-gray-300 focus:border-primary focus:ring-primary'}`}
                                        />
                                        <div className="flex flex-wrap gap-2 mt-2">
                                            {MOTIVOS_RAPIDOS.map((m) => (
                                                <button key={m} type="button" onClick={() => setMotivo(m)} className={`px-3 min-h-[44px] md:min-h-[36px] rounded-full text-xs font-semibold border ${motivo === m ? 'bg-primary text-white border-primary' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}>{m}</button>
                                            ))}
                                        </div>
                                        {tentou && erros.motivo && <p className="text-xs font-medium text-red-700 mt-1.5" role="alert">{erros.motivo}</p>}
                                    </div>
                                )}

                                <p className="text-xs text-gray-600 break-words">
                                    Vai ficar registrado: <strong>{user?.nome || 'você'}</strong> · agora · pela Conciliação Bancária{precisaMotivo ? ' · com o motivo acima' : ''}.
                                </p>
                            </>
                        )}
                    </div>
                </form>
            </div>
        </div>
    );
};

export default DesfazerConciliacaoModal;
