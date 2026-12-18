import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Undo2, Loader2, X, AlertTriangle, FileDown, FileCode2, RefreshCw, Send, Ban } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../contexts/AuthContext';
import notasEntradaService from '../../services/notasEntradaService';
import SelectBusca from '../../components/SelectBusca';
import CampoNumero from '../../components/CampoNumero';
import { formatarDoc } from '../../utils/documento';
import { baixarBlob } from '../../utils/baixarBlob';
import { lazyComRetry } from '../../utils/lazyComRetry';

/**
 * NF-e de DEVOLUÇÃO A FORNECEDOR, dentro da nota aberta em Notas Recebidas.
 * É uma nota de SAÍDA que NÓS emitimos com o fornecedor como destinatário. Todo cálculo fiscal
 * vem do backend (prévia) — a tela nunca calcula imposto. Não mexe em estoque nem em contas a pagar.
 */

// pdfjs pesa: só carrega quando alguém abre a DANFE (e funciona no iPad, sem window.open)
const VisualizadorPdf = lazyComRetry(() => import('../../components/VisualizadorPdf'));

const MOTIVO_MIN = 3;
const MOTIVO_MAX = 200;
const JUST_MIN = 15;
const JUST_MAX = 255;

const dinheiro = (v) => `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const qtd = (v) => Number(v || 0).toLocaleString('pt-BR', { maximumFractionDigits: 4 });
const unitario = (v) => `R$ ${Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
const pct = (v) => `${Number(v || 0).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`;
const data = (d) => d ? new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—';
const r4 = (v) => Math.round(Number(v || 0) * 10000) / 10000;
const lista = (v) => (Array.isArray(v) ? v : []);
const msgErro = (e, padrao) => e?.response?.data?.error || padrao;
// Download em blob: o erro do servidor também chega como blob — abre para ler a mensagem
const msgErroBlob = async (e, padrao) => {
    try { return JSON.parse(await e.response.data.text()).error || padrao; } catch { return padrao; }
};
const toastLongo = { duration: 10000, style: { maxWidth: '480px', whiteSpace: 'pre-line', overflowWrap: 'anywhere' } };

const btnBase = 'inline-flex items-center justify-center gap-1.5 px-4 py-2 min-h-[44px] md:min-h-[36px] rounded-full text-sm disabled:opacity-50';
const btnPrimario = `${btnBase} bg-primary hover:bg-primaryDark text-white shadow-sm font-semibold`;
const btnOutline = `${btnBase} bg-white border border-primary text-primary hover:bg-mint/40 font-medium`;
const btnNeutro = `${btnBase} bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 font-medium`;
const btnPerigo = `${btnBase} bg-red-600 hover:bg-red-700 text-white font-semibold`;
const btnPerigoOutline = `${btnBase} bg-white border border-red-300 text-red-700 hover:bg-red-50 font-medium`;
const campo = 'w-full border border-gray-300 rounded px-3 py-2 text-base md:text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none';
const tituloSecao = 'text-xs font-bold uppercase tracking-widest text-gray-600';

const STATUS = {
    PROCESSANDO: ['Processando', 'bg-blue-100 text-blue-800'],
    AUTORIZADO: ['Autorizada', 'bg-green-100 text-green-800'],
    ERRO: ['Rejeitada', 'bg-red-100 text-red-700'],
    CANCELADO: ['Cancelada', 'bg-red-100 text-red-700'],
    DENEGADO: ['Denegada', 'bg-red-100 text-red-700'],
};

// Qualquer coisa que não seja homologação é tratada como PRODUÇÃO (o lado seguro do aviso)
const ehTeste = (ambiente) => ambiente === 'homologacao';

const FaixaAmbiente = ({ ambiente }) => (
    ehTeste(ambiente) ? (
        <div className="bg-amber-100 border border-amber-300 text-amber-800 rounded-lg px-3 py-2 text-sm">
            Ambiente de <strong>HOMOLOGAÇÃO</strong> (teste): a nota não tem valor fiscal.
        </div>
    ) : (
        <div className="bg-red-50 border border-red-300 text-red-800 rounded-lg px-3 py-2 text-sm">
            Ambiente de <strong>PRODUÇÃO</strong>: é uma nota fiscal de verdade, enviada à SEFAZ.
        </div>
    )
);

const Avisos = ({ avisos }) => {
    const unicos = [...new Set(lista(avisos).filter(Boolean))];
    if (unicos.length === 0) return null;
    return (
        <div className="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2 text-sm space-y-1">
            {unicos.map((a, i) => (
                <div key={i} className="flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                    <span className="min-w-0 break-words">{a}</span>
                </div>
            ))}
        </div>
    );
};

// Janelinha de confirmação (folha que sobe de baixo no celular). Vai no body para não ser cortada.
const Dialogo = ({ titulo, children, rodape }) => createPortal(
    <div className="fixed inset-0 z-[60] flex items-end md:items-center justify-center bg-black/40 p-0 md:p-4">
        <div role="dialog" aria-modal="true" aria-label={titulo} className="bg-white rounded-t-2xl md:rounded-2xl w-full max-w-md max-h-[92vh] overflow-y-auto p-5 space-y-4">
            <h3 className="text-base font-bold text-gray-900">{titulo}</h3>
            {children}
            <div className="flex flex-col-reverse md:flex-row md:justify-end gap-2">{rodape}</div>
        </div>
    </div>,
    document.body
);

// ═══════════════════════════════════════════════════════════
// SEÇÃO NA NOTA DE ORIGEM (botão + lista das devoluções)
// ═══════════════════════════════════════════════════════════
const DevolucaoFornecedor = ({ nota }) => {
    const { hasPermission } = useAuth();
    const podeEmitir = hasPermission('Pode_Emitir_NF');
    const visivel = !!nota?.temXml && !String(nota?.tipo || '').toUpperCase().includes('NFS');

    const [info, setInfo] = useState(null);
    const [erroCarga, setErroCarga] = useState('');
    const [carregando, setCarregando] = useState(false);
    const [modalAberto, setModalAberto] = useState(false);
    const reqRef = useRef(0);

    const carregar = useCallback(async () => {
        const req = ++reqRef.current;
        setCarregando(true);
        try {
            const r = await notasEntradaService.devFornecedor(nota.id);
            if (req !== reqRef.current) return;
            setInfo(r);
            setErroCarga('');
        } catch (e) {
            if (req !== reqRef.current) return;
            setErroCarga(msgErro(e, 'Não foi possível consultar as devoluções desta nota.'));
        } finally {
            if (req === reqRef.current) setCarregando(false);
        }
    }, [nota.id]);

    useEffect(() => { if (visivel) carregar(); }, [visivel, carregar, nota.status]);

    const devolucoes = lista(info?.devolucoes);
    const temProcessando = !!info?.emAndamento || devolucoes.some(d => d.status === 'PROCESSANDO');

    useEffect(() => {
        if (!visivel || !temProcessando) return undefined;
        const t = setInterval(carregar, 10000);
        return () => clearInterval(t);
    }, [visivel, temProcessando, carregar]);

    if (!visivel) return null;
    // Quem não emite só vê a seção quando há o que ver
    if (!podeEmitir && devolucoes.length === 0 && !erroCarga) return null;

    const temSaldo = lista(info?.itens).some(i => r4(i.saldo) > 0);
    const podeAbrir = podeEmitir && !!info?.elegivel && !info?.emAndamento && temSaldo;
    const bloqueio = !info ? ''
        : !info.elegivel ? (info.motivoBloqueio || 'Esta nota não permite devolução.')
            : info.emAndamento ? 'Há uma devolução desta nota em processamento. Aguarde a resposta da SEFAZ.'
                : !temSaldo ? 'Tudo desta nota já foi devolvido.' : '';

    return (
        <div className="px-4 md:px-5 pb-4 md:pb-5">
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm">
                <div className="flex items-center gap-2 px-4 md:px-5 py-3.5 border-b border-gray-100">
                    <Undo2 className="h-4 w-4 text-amber-600 shrink-0" />
                    <span className={tituloSecao}>Devolução ao fornecedor</span>
                    {carregando && <Loader2 className="h-4 w-4 animate-spin text-gray-500 ml-auto" />}
                </div>
                <div className="p-4 md:p-5 space-y-3">
                    {erroCarga && (
                        <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-700 flex flex-col md:flex-row md:items-center md:justify-between gap-2">
                            <span className="break-words">{erroCarga}</span>
                            <button onClick={carregar} disabled={carregando} className={btnNeutro}>Tentar de novo</button>
                        </div>
                    )}

                    {podeEmitir && info && (
                        <div className="flex flex-col md:flex-row md:items-center gap-2">
                            <button onClick={() => { setModalAberto(true); carregar(); }} disabled={!podeAbrir} className={btnPrimario}>
                                <Undo2 className="h-4 w-4" /> Emitir devolução
                            </button>
                            {bloqueio && <span className="text-sm text-gray-600 break-words">{bloqueio}</span>}
                        </div>
                    )}

                    {devolucoes.length > 0 && (
                        <div className="space-y-2">
                            <div className="text-sm font-medium text-gray-700">Devoluções a fornecedor desta nota</div>
                            {devolucoes.map(d => (
                                <CartaoDevolucao key={d.id} d={d} notaEntradaId={nota.id} itensOrigem={info?.itens} podeEmitir={podeEmitir} onMudou={carregar} />
                            ))}
                        </div>
                    )}

                    {info && (
                        <p className="text-xs text-gray-600">
                            A devolução não ajusta o estoque nem o Contas a Pagar: faça esses dois acertos manualmente.
                        </p>
                    )}
                </div>
            </div>

            {modalAberto && info && podeEmitir && (
                <ModalDevolucaoFornecedor
                    notaEntradaId={nota.id}
                    info={info}
                    recarregar={carregar}
                    onClose={() => setModalAberto(false)}
                />
            )}
        </div>
    );
};

// ═══════════════════════════════════════════════════════════
// UMA DEVOLUÇÃO EMITIDA (status + DANFE, XML, Consultar, Cancelar)
// ═══════════════════════════════════════════════════════════
const CartaoDevolucao = ({ d, notaEntradaId, itensOrigem, podeEmitir, onMudou }) => {
    const [ocupado, setOcupado] = useState(''); // '' | 'danfe' | 'xml' | 'consultar' | 'cancelar'
    const ocupadoRef = useRef(false);
    const [pdf, setPdf] = useState(null);
    const [cancelarAberto, setCancelarAberto] = useState(false);
    const [justificativa, setJustificativa] = useState('');
    const [erroCancelar, setErroCancelar] = useState('');

    const comTrava = async (acao, fn) => {
        if (ocupadoRef.current) return;
        ocupadoRef.current = true;
        setOcupado(acao);
        try { await fn(); } finally {
            ocupadoRef.current = false;
            setOcupado('');
        }
    };

    const nomeArquivo = `devolucao-fornecedor-${d.numero || d.chave || d.id}`;

    const abrirDanfe = () => comTrava('danfe', async () => {
        try {
            const blob = await notasEntradaService.danfeDevFornecedor(d.id);
            setPdf(new Blob([blob], { type: 'application/pdf' }));
        } catch (e) {
            toast.error(await msgErroBlob(e, 'Não foi possível abrir a DANFE.'));
        }
    });

    const baixarXml = () => comTrava('xml', async () => {
        try {
            const blob = await notasEntradaService.xmlDevFornecedor(d.id);
            await baixarBlob(new Blob([blob], { type: 'application/xml' }), `${nomeArquivo}.xml`);
        } catch (e) {
            toast.error(await msgErroBlob(e, 'Não foi possível baixar o XML.'));
        }
    });

    const consultar = () => comTrava('consultar', async () => {
        try {
            const r = await notasEntradaService.consultarDevFornecedor(notaEntradaId, d.id);
            const rotulo = STATUS[r?.devolucao?.status]?.[0];
            toast.success(rotulo ? `Situação na SEFAZ: ${rotulo}.` : 'Situação atualizada.');
        } catch (e) {
            toast.error(msgErro(e, 'Não foi possível consultar a nota.'), toastLongo);
        }
        await onMudou();
    });

    const justLimpa = justificativa.replace(/\s+/g, ' ').trim();
    const cancelar = () => comTrava('cancelar', async () => {
        if (justLimpa.length < JUST_MIN) return;
        setErroCancelar('');
        try {
            await notasEntradaService.cancelarDevFornecedor(notaEntradaId, d.id, justLimpa);
            toast.success('NF-e de devolução cancelada.');
            setCancelarAberto(false);
            setJustificativa('');
        } catch (e) {
            setErroCancelar(msgErro(e, 'Não houve resposta do servidor. Toque em "Consultar" para ver se o cancelamento foi aceito.'));
        }
        await onMudou();
    });

    const [rotulo, cor] = STATUS[d.status] || [d.status || '—', 'bg-gray-100 text-gray-700'];
    const autorizada = d.status === 'AUTORIZADO';
    const recusada = d.status === 'ERRO' || d.status === 'DENEGADO';
    const icone = (acao, Icone) => ocupado === acao ? <Loader2 className="h-4 w-4 animate-spin" /> : <Icone className="h-4 w-4" />;
    const resumoItens = lista(d.itens).map(i => {
        const o = lista(itensOrigem).find(x => x.numeroItem === i.numeroItem);
        return o ? `${qtd(i.quantidade)} ${o.unidade || ''} de ${o.descricao || `item ${i.numeroItem}`}` : `${qtd(i.quantidade)} (item ${i.numeroItem})`;
    });

    return (
        <div className="border border-gray-200 rounded-lg p-3 space-y-2">
            <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap min-w-0">
                    <span className={`px-2 py-1 text-xs font-semibold rounded-full inline-flex items-center gap-1 ${cor}`}>
                        {d.status === 'PROCESSANDO' && <Loader2 className="h-3 w-3 animate-spin" />}
                        {rotulo}
                    </span>
                    {d.numero != null && (
                        <span className="text-sm font-semibold text-gray-900">
                            NF-e {d.numero}{d.serie != null && d.serie !== '' ? ` · série ${d.serie}` : ''}
                        </span>
                    )}
                    {ehTeste(d.ambiente) && <span className="px-2 py-1 text-xs font-semibold rounded-full bg-amber-100 text-amber-700">Teste</span>}
                </div>
                <span className="font-bold text-gray-900 whitespace-nowrap">{dinheiro(d.valorTotal)}</span>
            </div>

            <div className="text-xs text-gray-600 break-words">
                {data(d.criadoEm)}{d.criadoPorNome ? ` · por ${d.criadoPorNome}` : ''}{d.cfop ? ` · CFOP ${d.cfop}` : ''}
            </div>
            {resumoItens.length > 0 && <div className="text-sm text-gray-900 break-words">{resumoItens.join('; ')}</div>}
            {d.motivo && <div className="text-sm text-gray-600 break-words">Motivo: {d.motivo}</div>}
            {d.chave && <div className="text-xs text-gray-500 break-all">Chave {d.chave}</div>}

            {recusada && (
                <div className="text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2 break-words whitespace-pre-line">
                    <span className="font-semibold">Retorno do envio: </span>{d.mensagemSefaz || 'não informada.'}
                </div>
            )}
            {d.status === 'PROCESSANDO' && (
                <div className="text-sm text-blue-800 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2 break-words whitespace-pre-line">
                    {d.mensagemSefaz || 'Aguardando a resposta da SEFAZ. A tela atualiza sozinha.'}
                </div>
            )}

            {(autorizada || d.status === 'PROCESSANDO') && (
                <div className="grid grid-cols-2 md:flex md:flex-wrap gap-2 pt-1">
                    {autorizada && (
                        <>
                            <button onClick={abrirDanfe} disabled={!!ocupado} className={btnOutline}>{icone('danfe', FileDown)} DANFE</button>
                            <button onClick={baixarXml} disabled={!!ocupado} className={btnOutline}>{icone('xml', FileCode2)} XML</button>
                        </>
                    )}
                    {podeEmitir && <button onClick={consultar} disabled={!!ocupado} className={btnNeutro}>{icone('consultar', RefreshCw)} Consultar</button>}
                    {autorizada && podeEmitir && (
                        <button onClick={() => { setErroCancelar(''); setCancelarAberto(true); }} disabled={!!ocupado} className={btnPerigoOutline}>
                            {icone('cancelar', Ban)} Cancelar
                        </button>
                    )}
                </div>
            )}
            {autorizada && (
                <p className="text-xs text-gray-600">O app não envia e-mail ao fornecedor: se ele pedir o XML, baixe e envie você mesmo.</p>
            )}

            {pdf && (
                <Suspense fallback={<div className="fixed inset-0 z-[9500] bg-black/60 flex items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-white" /></div>}>
                    <VisualizadorPdf blob={pdf} nomeArquivo={`${nomeArquivo}.pdf`} titulo={`DANFE ${d.numero || ''}`.trim()} onFechar={() => setPdf(null)} />
                </Suspense>
            )}

            {cancelarAberto && (
                <Dialogo
                    titulo={`Cancelar a NF-e ${d.numero || ''}`.trim()}
                    rodape={(
                        <>
                            <button onClick={() => setCancelarAberto(false)} disabled={ocupado === 'cancelar'} className={btnNeutro}>Voltar</button>
                            <button onClick={cancelar} disabled={!!ocupado || justLimpa.length < JUST_MIN} className={btnPerigo}>
                                {ocupado === 'cancelar' ? <><Loader2 className="h-4 w-4 animate-spin" /> Cancelando…</> : 'Cancelar a NF-e'}
                            </button>
                        </>
                    )}
                >
                    <FaixaAmbiente ambiente={d.ambiente} />
                    <p className="text-sm text-gray-600">A SEFAZ só aceita o cancelamento dentro do prazo (em regra, 24 horas depois da autorização).</p>
                    <div>
                        <label className="text-sm font-medium text-gray-700">Justificativa *</label>
                        <textarea value={justificativa} onChange={e => setJustificativa(e.target.value)} rows={3} maxLength={JUST_MAX} className={`mt-1 ${campo}`} />
                        <div className={`text-xs ${justLimpa.length < JUST_MIN ? 'text-gray-500' : 'text-green-700'}`}>
                            {justLimpa.length} de {JUST_MIN} a {JUST_MAX} caracteres
                        </div>
                    </div>
                    {erroCancelar && (
                        <div role="alert" className="text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg px-3 py-2 break-words whitespace-pre-line">{erroCancelar}</div>
                    )}
                </Dialogo>
            )}
        </div>
    );
};

// ═══════════════════════════════════════════════════════════
// MODAL — escolher quantidades, ver a prévia calculada e emitir
// ═══════════════════════════════════════════════════════════
const ModalDevolucaoFornecedor = ({ notaEntradaId, info, recarregar, onClose }) => {
    const itens = lista(info.itens);
    const origem = info.nota || {};
    const fornecedor = origem.fornecedor || {};

    const [quantidades, setQuantidades] = useState({}); // { numeroItem: '1.5' }
    const [cfop, setCfop] = useState(info.cfop?.padrao || '');
    const [motivo, setMotivo] = useState('');
    const [previa, setPrevia] = useState(null); // { chave, dados, erro }
    const [calculando, setCalculando] = useState(false);
    const [versaoPrevia, setVersaoPrevia] = useState(0);
    const [confirmacao, setConfirmacao] = useState(null); // { corpo, previa } congelados
    const [emitindo, setEmitindo] = useState(false);
    // { titulo, texto, incerta } — incerta = a nota PODE ter saído (âmbar); senão, recusa (vermelho)
    const [falha, setFalha] = useState(null);
    // Trava de emissão: depois de "não se sabe se saiu" o botão só volta ao fechar e reabrir a janela
    // (o componente é desmontado ao fechar, então o estado nasce limpo na reabertura)
    const [emissaoIncerta, setEmissaoIncerta] = useState(false);
    const emitindoRef = useRef(false); // trava síncrona contra clique duplo
    const seqRef = useRef(0);
    const motivoRef = useRef(null);

    const escolhidos = itens
        .map(i => ({ numeroItem: i.numeroItem, quantidade: Math.min(r4(quantidades[i.numeroItem]), r4(i.saldo)) }))
        .filter(i => i.quantidade > 0);
    // O que muda VALOR. A prévia só vale para emitir se foi calculada exatamente para isto.
    const chave = JSON.stringify({ itens: escolhidos, cfop });
    const motivoLimpo = motivo.trim();
    const motivoPrevia = motivoLimpo.length >= MOTIVO_MIN ? motivoLimpo : '';

    useEffect(() => {
        const meu = ++seqRef.current;
        const corpo = JSON.parse(chave);
        if (corpo.itens.length === 0) { setPrevia(null); setCalculando(false); return undefined; }
        setCalculando(true);
        const t = setTimeout(async () => {
            try {
                const dados = await notasEntradaService.previaDevFornecedor(notaEntradaId, motivoPrevia ? { ...corpo, motivo: motivoPrevia } : corpo);
                if (meu === seqRef.current) setPrevia({ chave, dados, erro: '' });
            } catch (e) {
                if (meu === seqRef.current) setPrevia({ chave, dados: null, erro: msgErro(e, 'Não foi possível calcular a prévia. Confira a conexão.') });
            } finally {
                if (meu === seqRef.current) setCalculando(false);
            }
        }, 500);
        return () => clearTimeout(t);
    }, [notaEntradaId, chave, motivoPrevia, versaoPrevia]);

    const previaAtual = previa && previa.chave === chave ? previa : null;
    const dados = previaAtual?.dados || null;
    const podeEmitirAgora = !!dados && escolhidos.length > 0 && !emitindo && !emissaoIncerta && !info.emAndamento && !!info.elegivel;

    // Mexer no formulário apaga a recusa; o aviso de "pode ter saído" continua na tela
    const limparRecusa = () => setFalha(f => (f?.incerta ? f : null));
    const avisarIncerta = (texto) => { setEmissaoIncerta(true); setFalha({ incerta: true, titulo: 'Não se sabe se a nota foi emitida.', texto }); };

    const definir = (numeroItem, valor) => { limparRecusa(); setQuantidades(q => ({ ...q, [numeroItem]: valor })); };
    const devolverTudo = () => {
        limparRecusa();
        setQuantidades(Object.fromEntries(itens.filter(i => r4(i.saldo) > 0).map(i => [i.numeroItem, String(r4(i.saldo))])));
    };

    const pedirConfirmacao = () => {
        if (!podeEmitirAgora) return;
        if (motivoLimpo.length < MOTIVO_MIN) {
            toast.error('Informe o motivo da devolução.');
            motivoRef.current?.focus();
            return;
        }
        setConfirmacao({ corpo: { itens: escolhidos, cfop, motivo: motivoLimpo, ambienteEsperado: dados.ambiente }, previa: dados });
    };

    const emitir = async () => {
        if (emitindoRef.current || !confirmacao) return;
        emitindoRef.current = true;
        setEmitindo(true);
        setFalha(null);
        const conferirLista = 'Antes de emitir de novo, feche esta janela e confira a lista de devoluções desta nota (se ela aparecer, toque em "Consultar").';
        try {
            const r = await notasEntradaService.emitirDevFornecedor(notaEntradaId, confirmacao.corpo);
            const dev = r?.devolucao;
            if (dev?.status === 'ERRO' || dev?.status === 'DENEGADO') {
                setFalha({ titulo: 'A nota não foi emitida.', texto: dev.mensagemSefaz || 'Motivo não informado.' });
                await recarregar();
            } else if (!dev?.status) {
                avisarIncerta(conferirLista);
                await recarregar();
            } else if (dev.status === 'PROCESSANDO' && dev.mensagemSefaz) {
                // 200 com recado em PROCESSANDO = a Focus não confirmou o envio
                avisarIncerta('Não emita de novo: feche esta janela e toque em "Consultar" na devolução para saber se ela saiu.');
                await recarregar();
            } else {
                toast.success(dev.status === 'AUTORIZADO' ? 'NF-e de devolução autorizada!' : 'NF-e enviada. Aguardando a SEFAZ.');
                await recarregar();
                onClose();
                return;
            }
        } catch (e) {
            const http = e?.response?.status;
            if (http >= 400 && http < 500) {
                // 409: este clique foi barrado, mas pode existir outro envio em andamento
                setFalha({ titulo: http === 409 ? 'Este envio não foi feito.' : 'A nota não foi emitida.', texto: msgErro(e, 'O servidor recusou o envio.') });
            } else {
                avisarIncerta(`${http ? 'O servidor deu erro durante o envio.' : 'A resposta do servidor não chegou.'} ${conferirLista}`);
            }
            await recarregar();
            // 409 = nada novo foi emitido / envio não feito: zera as quantidades para ninguém emitir
            // uma segunda devolução sem olhar a lista já atualizada
            if (http === 409) setQuantidades({});
            setVersaoPrevia(v => v + 1); // saldo ou ambiente podem ter mudado
        } finally {
            emitindoRef.current = false;
            setEmitindo(false);
            setConfirmacao(null);
        }
    };

    const campoQuantidade = (i) => (
        <CampoNumero
            value={quantidades[i.numeroItem] || ''}
            onChange={e => definir(i.numeroItem, e.target.value)}
            step="any"
            min="0"
            max={r4(i.saldo)}
            permiteNegativo={false}
            disabled={emitindo || r4(i.saldo) <= 0}
            placeholder="0"
            aria-label={`Quantidade a devolver de ${i.descricao || `item ${i.numeroItem}`}`}
            className={`${campo} min-h-[44px] md:min-h-[36px] text-right disabled:bg-gray-100`}
        />
    );
    const botaoTudo = (i) => r4(i.saldo) > 0 && (
        <button type="button" onClick={() => definir(i.numeroItem, String(r4(i.saldo)))} disabled={emitindo}
            className="text-xs font-semibold text-primary underline min-h-[44px] lg:min-h-0 whitespace-nowrap">
            tudo ({qtd(i.saldo)})
        </button>
    );
    const cstDe = (i) => i.icms?.csosn ? `CSOSN ${i.icms.csosn}` : i.icms?.cst != null ? `CST ${i.icms.cst}` : '—';
    const selos = (i) => (
        <>
            {i.temSt && <span className="ml-1 px-1.5 py-0.5 text-[11px] font-semibold rounded-full bg-amber-100 text-amber-700">com ST</span>}
            {i.temIpi && <span className="ml-1 px-1.5 py-0.5 text-[11px] font-semibold rounded-full bg-gray-100 text-gray-700">com IPI</span>}
        </>
    );

    const t = dados?.totais || {};
    const cartoesTotais = [
        ['Produtos', t.valorProdutos],
        ['Base de ICMS', t.baseIcms],
        ['ICMS', t.valorIcms],
        ...(Number(t.baseIcmsSt) > 0 ? [['Base ICMS-ST', t.baseIcmsSt]] : []),
        ...(Number(t.valorIcmsSt) > 0 ? [['ICMS-ST', t.valorIcmsSt]] : []),
        ...(Number(t.valorIpiDevolvido) > 0 ? [['IPI devolvido', t.valorIpiDevolvido]] : []),
        ['Valor da nota', t.valorNota],
    ];

    return createPortal(
        <div className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/40 p-0 md:p-4">
            <div role="dialog" aria-modal="true" aria-label="Emitir devolução ao fornecedor"
                className="bg-white rounded-t-2xl md:rounded-2xl shadow-xl w-full max-w-5xl max-h-[92vh] flex flex-col">
                <div className="flex items-center justify-between gap-2 px-4 md:px-5 py-3 border-b border-gray-100">
                    <div className="flex items-center gap-2 min-w-0">
                        <div className="bg-amber-100 p-2 rounded-lg shrink-0"><Undo2 className="h-5 w-5 text-amber-600" /></div>
                        <h2 className="text-base md:text-lg font-bold text-gray-900">Devolução ao fornecedor</h2>
                    </div>
                    <button onClick={onClose} disabled={emitindo} aria-label="Fechar" className="p-2 min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-gray-500 hover:text-gray-700 rounded-full hover:bg-gray-100 shrink-0 disabled:opacity-50">
                        <X className="h-5 w-5" />
                    </button>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-4 md:p-5 space-y-4">
                    <FaixaAmbiente ambiente={info.ambiente} />

                    {/* Nota de origem */}
                    <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 text-sm">
                        <div className="font-semibold text-gray-900 break-words">{fornecedor.nome || 'Fornecedor'}</div>
                        <div className="text-gray-600 break-words">
                            {fornecedor.documento ? formatarDoc(fornecedor.documento) : ''}
                            {fornecedor.ie ? ` · IE ${fornecedor.ie}` : ''}
                            {fornecedor.municipio ? ` · ${fornecedor.municipio}${fornecedor.uf ? `/${fornecedor.uf}` : ''}` : ''}
                        </div>
                        <div className="text-gray-600 mt-1">
                            NF-e de origem {origem.numero || '—'}{origem.serie != null && origem.serie !== '' ? ` · série ${origem.serie}` : ''} · {data(origem.emissao)}
                        </div>
                        {origem.chave && <div className="text-xs text-gray-500 break-all">Chave {origem.chave}</div>}
                    </div>

                    <Avisos avisos={[...lista(info.avisos), ...lista(dados?.avisos)]} />

                    {/* Itens */}
                    <div>
                        <div className="flex items-center justify-between gap-2 mb-2">
                            <span className={tituloSecao}>O que vai voltar</span>
                            <div className="flex gap-2">
                                <button type="button" onClick={() => { setQuantidades({}); limparRecusa(); }} disabled={emitindo} className={btnNeutro}>Zerar</button>
                                <button type="button" onClick={devolverTudo} disabled={emitindo} className={btnOutline}>Devolver tudo</button>
                            </div>
                        </div>

                        {/* Celular e iPad em pé: cards */}
                        <div className="lg:hidden space-y-3">
                            {itens.map(i => (
                                <div key={i.numeroItem} className="border border-gray-200 rounded-xl shadow-sm p-3 space-y-2">
                                    <div className="text-sm font-semibold text-gray-900 break-words">{i.descricao || `Item ${i.numeroItem}`}{selos(i)}</div>
                                    <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-gray-600">
                                        <span>Na nota: <strong className="text-gray-900">{qtd(i.quantidade)} {i.unidade || ''}</strong></span>
                                        <span>Já devolvida: <strong className="text-gray-900">{qtd(i.quantidadeDevolvida)}</strong></span>
                                        <span>Unitário: <strong className="text-gray-900">{unitario(i.valorUnitario)}</strong></span>
                                        <span>{cstDe(i)}</span>
                                        <span>Base: {dinheiro(i.icms?.base)}</span>
                                        <span>ICMS {pct(i.icms?.aliquota)}: {dinheiro(i.icms?.valor)}</span>
                                    </div>
                                    <div>
                                        <label className="text-sm font-medium text-gray-700">Quantidade a devolver{i.unidade ? ` (${i.unidade})` : ''}</label>
                                        <div className="mt-1 flex items-center gap-3">
                                            <div className="flex-1 min-w-0">{campoQuantidade(i)}</div>
                                            {r4(i.saldo) > 0 ? botaoTudo(i) : <span className="text-xs text-gray-600">já devolvido</span>}
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>

                        {/* Computador: tabela */}
                        <div className="hidden lg:block overflow-x-auto border border-gray-200 rounded-lg">
                            <table className="min-w-full divide-y divide-gray-200">
                                <thead className="bg-gray-50">
                                    <tr>
                                        {['Item', 'Na nota', 'Já devolvida', 'A devolver', 'Unitário', 'CST', 'Base', 'Alíq.', 'ICMS'].map((h, n) => (
                                            <th key={h} className={`px-2 py-2 text-xs font-semibold text-gray-500 uppercase tracking-wide ${n === 0 ? 'text-left' : 'text-right'}`}>{h}</th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody className="bg-white divide-y divide-gray-200 text-sm">
                                    {itens.map(i => (
                                        <tr key={i.numeroItem} className="hover:bg-gray-50">
                                            <td className="px-2 py-2 text-gray-900 break-words">
                                                {i.descricao || `Item ${i.numeroItem}`}{selos(i)}
                                                {i.codigo && <div className="text-xs text-gray-500">cód. {i.codigo}</div>}
                                            </td>
                                            <td className="px-2 py-2 text-right whitespace-nowrap">{qtd(i.quantidade)} {i.unidade || ''}</td>
                                            <td className="px-2 py-2 text-right">{qtd(i.quantidadeDevolvida)}</td>
                                            <td className="px-2 py-2 text-right">
                                                <div className="w-24 ml-auto">{campoQuantidade(i)}</div>
                                                {botaoTudo(i)}
                                            </td>
                                            <td className="px-2 py-2 text-right whitespace-nowrap">{unitario(i.valorUnitario)}</td>
                                            <td className="px-2 py-2 text-right whitespace-nowrap">{cstDe(i)}</td>
                                            <td className="px-2 py-2 text-right whitespace-nowrap">{dinheiro(i.icms?.base)}</td>
                                            <td className="px-2 py-2 text-right">{pct(i.icms?.aliquota)}</td>
                                            <td className="px-2 py-2 text-right whitespace-nowrap">{dinheiro(i.icms?.valor)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div>
                            <label className="text-sm font-medium text-gray-700">CFOP</label>
                            <SelectBusca value={cfop} onChange={e => { limparRecusa(); setCfop(e.target.value); }} disabled={emitindo} className="mt-1 w-full">
                                {lista(info.cfop?.opcoes).map(o => <option key={o.valor} value={o.valor}>{o.rotulo || o.valor}</option>)}
                            </SelectBusca>
                        </div>
                        <div>
                            <label className="text-sm font-medium text-gray-700">Motivo da devolução *</label>
                            <textarea
                                ref={motivoRef}
                                value={motivo}
                                onChange={e => setMotivo(e.target.value)}
                                rows={2}
                                maxLength={MOTIVO_MAX}
                                disabled={emitindo}
                                placeholder="Ex.: mercadoria faltante na entrega"
                                className={`mt-1 ${campo}`}
                            />
                            <div className="text-xs text-gray-500">Vai escrito na nota · {motivo.length}/{MOTIVO_MAX}</div>
                        </div>
                    </div>

                    {/* Prévia calculada pelo servidor */}
                    <div>
                        <div className="flex items-center gap-2 mb-2">
                            <span className={tituloSecao}>Prévia da nota</span>
                            {calculando && <span className="inline-flex items-center gap-1 text-xs text-gray-500"><Loader2 className="h-3.5 w-3.5 animate-spin" /> calculando…</span>}
                        </div>
                        {escolhidos.length === 0 ? (
                            <div className="text-sm text-gray-600 border border-dashed border-gray-300 rounded-lg p-3">Informe a quantidade a devolver para ver os valores.</div>
                        ) : previaAtual?.erro ? (
                            <div role="alert" className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-700 space-y-2">
                                <div className="break-words whitespace-pre-line">{previaAtual.erro}</div>
                                <button type="button" onClick={() => setVersaoPrevia(v => v + 1)} className={btnNeutro}>Calcular de novo</button>
                            </div>
                        ) : dados ? (
                            <div className="space-y-3">
                                <div className="space-y-2">
                                    {lista(dados.itens).map(i => (
                                        <div key={i.numeroItem} className="border border-gray-200 rounded-lg px-3 py-2 text-sm">
                                            <div className="font-medium text-gray-900 break-words">{i.descricao || `Item ${i.numeroItem}`}</div>
                                            <div className="text-xs text-gray-600 break-words">
                                                {qtd(i.quantidade)} {i.unidade || ''}
                                                {i.quantidadeTributavel != null && i.unidadeTributavel && i.unidadeTributavel !== i.unidade ? ` (${qtd(i.quantidadeTributavel)} ${i.unidadeTributavel})` : ''}
                                                {` × ${unitario(i.valorUnitario)} = ${dinheiro(i.valorProdutos)}`}
                                            </div>
                                            <div className="text-xs text-gray-600">
                                                {i.csosn ? `CSOSN ${i.csosn} · ` : ''}base {dinheiro(i.baseIcms)} · {pct(i.aliquotaIcms)} · ICMS <strong className="text-gray-900">{dinheiro(i.valorIcms)}</strong>
                                                {Number(i.valorIcmsSt) > 0 ? ` · ST base ${dinheiro(i.baseIcmsSt)}, ${dinheiro(i.valorIcmsSt)}` : ''}
                                                {Number(i.valorIpiDevolvido) > 0 ? ` · IPI devolvido ${dinheiro(i.valorIpiDevolvido)}` : ''}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                                <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                                    {cartoesTotais.map(([rotulo, valor]) => (
                                        <div key={rotulo} className={`rounded-lg border p-3 ${rotulo === 'Valor da nota' ? 'bg-mint/50 border-primary/30' : 'bg-white border-gray-200'}`}>
                                            <div className="text-xs text-gray-600">{rotulo}</div>
                                            <div className="text-base font-bold text-gray-900 break-words">{dinheiro(valor)}</div>
                                        </div>
                                    ))}
                                </div>
                                {lista(dados.informacoesComplementares).length > 0 && (
                                    <div className="bg-gray-50 border border-gray-200 rounded-lg p-3">
                                        <div className={`${tituloSecao} mb-1.5`}>Texto que vai na nota</div>
                                        {lista(dados.informacoesComplementares).map((l, n) => <div key={n} className="text-xs text-gray-600 break-words">{l}</div>)}
                                    </div>
                                )}
                            </div>
                        ) : (
                            <div className="text-sm text-gray-600 flex items-center gap-2 p-3"><Loader2 className="h-4 w-4 animate-spin" /> Calculando os valores…</div>
                        )}
                    </div>

                    <p className="text-xs text-gray-600">A devolução não ajusta o estoque nem o Contas a Pagar: faça esses dois acertos manualmente.</p>
                </div>

                <div className="border-t border-gray-200 px-4 md:px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-2">
                    {falha && (
                        <div role="alert" className={`max-h-40 overflow-y-auto text-sm border rounded-lg px-3 py-2 break-words whitespace-pre-line ${falha.incerta ? 'text-amber-800 bg-amber-50 border-amber-300' : 'text-red-800 bg-red-50 border-red-200'}`}>
                            <span className="font-semibold">{falha.titulo} </span>{falha.texto}
                        </div>
                    )}
                    {info.emAndamento && !falha?.incerta && <div className="text-sm text-blue-800">Há uma devolução desta nota em processamento. Feche e aguarde a resposta.</div>}
                    <div className="flex flex-col-reverse md:flex-row md:justify-end gap-2">
                        <button onClick={onClose} disabled={emitindo} className={btnNeutro}>Fechar</button>
                        <button onClick={pedirConfirmacao} disabled={!podeEmitirAgora} className={btnPrimario}>
                            <Send className="h-4 w-4" /> Emitir NF-e de devolução
                        </button>
                    </div>
                </div>
            </div>

            {confirmacao && (
                <Dialogo
                    titulo="Emitir esta NF-e de devolução?"
                    rodape={(
                        <>
                            <button onClick={() => setConfirmacao(null)} disabled={emitindo} className={btnNeutro}>Voltar</button>
                            <button onClick={emitir} disabled={emitindo} className={ehTeste(confirmacao.previa.ambiente) ? btnPrimario : btnPerigo}>
                                {emitindo
                                    ? <><Loader2 className="h-4 w-4 animate-spin" /> Enviando…</>
                                    : ehTeste(confirmacao.previa.ambiente) ? 'Emitir em homologação' : 'Emitir em PRODUÇÃO'}
                            </button>
                        </>
                    )}
                >
                    <FaixaAmbiente ambiente={confirmacao.previa.ambiente} />
                    <div className="text-sm text-gray-700 space-y-1 break-words">
                        <div>Para <strong>{fornecedor.nome || 'o fornecedor'}</strong>, CFOP {confirmacao.previa.cfop || confirmacao.corpo.cfop}.</div>
                        {lista(confirmacao.previa.itens).map(i => (
                            <div key={i.numeroItem}>{qtd(i.quantidade)} {i.unidade || ''} de {i.descricao || `item ${i.numeroItem}`}</div>
                        ))}
                        <div className="pt-1">
                            Valor da nota <strong>{dinheiro(confirmacao.previa.totais?.valorNota)}</strong> · ICMS <strong>{dinheiro(confirmacao.previa.totais?.valorIcms)}</strong>
                        </div>
                        <div className="text-gray-600">Motivo: {confirmacao.corpo.motivo}</div>
                    </div>
                </Dialogo>
            )}
        </div>,
        document.body
    );
};

export default DevolucaoFornecedor;
