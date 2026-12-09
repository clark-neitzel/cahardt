import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, History, Loader2, Mail, RefreshCw, Send, X } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../../services/api';

// "Enviar nota por e-mail" — NF-e autorizada do pedido. O e-mail sai pelo remetente próprio da
// Hardt (via 'SMTP') ou, se ele não puder ser usado, pelo serviço de nota fiscal (via 'FOCUS').
// Aqui só pedimos o envio, por isso nenhum texto diz "entregue".
// O e-mail digitado vale só para este envio: não altera o cadastro do cliente.
// Contrato: docs/nota-por-email/PLANO.md (GET e POST /api/notas-fiscais/:id/email).

// Sem resposta clara do servidor (queda de rede, demora): o e-mail PODE ter saído.
const SEM_CONFIRMACAO = 'Não deu para confirmar o envio. Espere 1 minuto antes de tentar de novo.';

const fmtQuando = (d) => {
    const data = d ? new Date(d) : null;
    if (!data || Number.isNaN(data.getTime())) return '';
    return data.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

// Caminho do envio, em palavras curtas. Registro antigo (sem via) saiu pela Focus.
const rotuloVia = (via) => (via === 'SMTP' ? 'e-mail da Hardt' : 'serviço de nota fiscal (Focus)');

const EnviarNotaEmailModal = ({ notaId, numeroNota, subtitulo, onFechar, onEnviado }) => {
    const [emails, setEmails] = useState('');
    const [dados, setDados] = useState(null);       // resposta do GET
    const [carregando, setCarregando] = useState(true);
    const [erroCarga, setErroCarga] = useState(null);
    const [enviando, setEnviando] = useState(false);
    const [erro, setErro] = useState(null);
    const digitouRef = useRef(false);               // o que a pessoa digitou nunca é sobrescrito
    const enviandoRef = useRef(false);              // trava síncrona contra toque duplo
    const ativoRef = useRef(true);

    useEffect(() => {
        ativoRef.current = true;
        return () => { ativoRef.current = false; };
    }, []);

    const carregar = useCallback(async () => {
        setCarregando(true);
        setErroCarga(null);
        try {
            const { data } = await api.get(`/notas-fiscais/${notaId}/email`, { timeout: 30000 });
            if (!ativoRef.current) return;
            setDados(data);
            if (!digitouRef.current) setEmails(data?.emailCadastro || '');
        } catch (e) {
            if (!ativoRef.current) return;
            setErroCarga(e.response?.data?.error || 'Não deu para buscar o e-mail do cadastro.');
        } finally {
            if (ativoRef.current) setCarregando(false);
        }
    }, [notaId]);

    useEffect(() => { carregar(); }, [carregar]);

    // Enquanto envia, a janela não fecha: a pessoa precisa ver se deu certo.
    const fechar = useCallback(() => { if (!enviandoRef.current) onFechar(); }, [onFechar]);

    useEffect(() => {
        const aoTeclar = (e) => { if (e.key === 'Escape') fechar(); };
        window.addEventListener('keydown', aoTeclar);
        return () => window.removeEventListener('keydown', aoTeclar);
    }, [fechar]);

    const numero = dados?.nota?.numero ?? numeroNota;
    const rotuloNota = numero != null ? `NF-e nº ${numero}` : 'NF-e';

    const enviar = async (e) => {
        e.preventDefault();
        if (enviandoRef.current || carregando) return;
        if (!emails.trim()) { setErro('Digite pelo menos um e-mail.'); return; }
        enviandoRef.current = true;
        setEnviando(true);
        setErro(null);
        try {
            const { data } = await api.post(`/notas-fiscais/${notaId}/email`, { emails }, { timeout: 120000 });
            const lista = Array.isArray(data?.emails) && data.emails.length ? data.emails.join(', ') : emails.trim();
            const saiu = data?.via === 'SMTP'
                ? 'Saiu pelo e-mail da Hardt.'
                : 'Saiu pelo serviço de nota fiscal (Focus), em nome da Focus NFe.';
            toast.success(`Pedimos o envio da ${rotuloNota} para ${lista}. ${saiu}`, { duration: 7000 });
            const aviso = typeof data?.aviso === 'string' ? data.aviso.trim() : '';
            if (aviso) toast(aviso, { duration: 10000, icon: '⚠️' });
            enviandoRef.current = false;
            onEnviado();
        } catch (err) {
            enviandoRef.current = false;
            const msg = err.response?.data?.error || SEM_CONFIRMACAO;
            if (ativoRef.current) { setErro(msg); setEnviando(false); }
            else toast.error(msg, { duration: 7000 });
        }
    };

    const envios = Array.isArray(dados?.envios)
        ? [...dados.envios].sort((a, b) => new Date(b?.quando || 0) - new Date(a?.quando || 0))
        : [];
    const ultimo = envios[0] || null;
    const semEmailNoCadastro = !!dados && !dados.emailCadastro;
    const canal = dados?.canal || null;
    const remetente = canal?.proprio && typeof canal.remetente === 'string' ? canal.remetente.trim() : '';

    return (
        <div
            className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/60 sm:p-4"
            onClick={fechar}
            data-modal-nota-email
        >
            <form
                onSubmit={enviar}
                noValidate
                onClick={(e) => e.stopPropagation()}
                role="dialog"
                aria-modal="true"
                aria-labelledby="titulo-nota-email"
                className="bg-white w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[92vh] flex flex-col"
            >
                <div className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5 border-b border-gray-100">
                    <div className="flex items-center gap-2 min-w-0">
                        <div className="bg-mint p-2 rounded-lg shrink-0"><Mail className="h-5 w-5 text-primary" aria-hidden="true" /></div>
                        <div className="min-w-0">
                            <h3 id="titulo-nota-email" className="text-base font-bold text-gray-900 leading-tight">Enviar nota por e-mail</h3>
                            <p className="text-xs text-gray-500 truncate">{rotuloNota}{subtitulo ? ` · ${subtitulo}` : ''}</p>
                        </div>
                    </div>
                    <button type="button" onClick={fechar} disabled={enviando} aria-label="Fechar"
                        className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center shrink-0 rounded-full text-gray-500 hover:text-gray-700 hover:bg-gray-100 disabled:opacity-40">
                        <X className="h-5 w-5" />
                    </button>
                </div>

                <div className="px-4 py-4 sm:px-5 overflow-y-auto space-y-3">
                    <div>
                        <label htmlFor="campo-nota-email" className="block text-sm font-medium text-gray-700 mb-1">E-mail de quem vai receber</label>
                        <input
                            id="campo-nota-email"
                            type="text"
                            inputMode="email"
                            autoCapitalize="none"
                            autoCorrect="off"
                            autoComplete="off"
                            spellCheck={false}
                            value={emails}
                            onChange={(e) => { digitouRef.current = true; setEmails(e.target.value); setErro(null); }}
                            disabled={enviando}
                            placeholder={carregando ? 'Buscando no cadastro…' : 'nome@empresa.com.br'}
                            aria-invalid={!!erro}
                            aria-describedby="ajuda-nota-email"
                            className="w-full min-h-[44px] border border-gray-300 rounded px-3 py-2 text-base sm:text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none disabled:bg-gray-50 disabled:text-gray-500"
                        />
                        <p id="ajuda-nota-email" className="mt-1 text-xs text-gray-500">
                            Para mais de um, separe com vírgula ou espaço. Vale só para este envio: o cadastro do cliente não muda.
                        </p>
                    </div>

                    {!carregando && canal?.proprio && remetente && (
                        <p className="text-xs text-gray-500 break-all" data-canal-nota-email="proprio">
                            Sai de: <b className="text-gray-700">{remetente}</b>
                        </p>
                    )}

                    {!carregando && canal && !canal.proprio && (
                        <p className="flex items-start gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900" data-canal-nota-email="focus">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                            <span>Vai sair pelo e-mail padrão do serviço de nota fiscal (Focus), em nome da Focus NFe.</span>
                        </p>
                    )}

                    {carregando && (
                        <p className="flex items-center gap-2 text-xs text-gray-600" role="status">
                            <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" aria-hidden="true" /> Buscando o e-mail do cadastro…
                        </p>
                    )}

                    {erroCarga && !carregando && (
                        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2" role="alert">
                            <p className="text-xs text-amber-900 min-w-0 flex-1 basis-48 break-words">{erroCarga}</p>
                            <button type="button" onClick={carregar}
                                className="inline-flex items-center gap-1.5 min-h-[44px] px-4 py-2 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full text-xs font-semibold shrink-0">
                                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" /> Tentar de novo
                            </button>
                        </div>
                    )}

                    {semEmailNoCadastro && !carregando && (
                        <p className="flex items-start gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                            <span>Este cliente não tem e-mail no cadastro. Digite o e-mail para enviar.</span>
                        </p>
                    )}

                    {ultimo && (
                        <div className="flex items-start gap-2 rounded-lg bg-gray-50 border border-gray-200 px-3 py-2">
                            <History className="h-3.5 w-3.5 shrink-0 mt-0.5 text-gray-500" aria-hidden="true" />
                            <div className="min-w-0 text-xs text-gray-600">
                                <p>
                                    <b className="text-gray-800">Último envio</b>
                                    {fmtQuando(ultimo.quando) ? ` em ${fmtQuando(ultimo.quando)}` : ''}
                                    {ultimo.quemNome && ultimo.quemNome !== '-' ? ` por ${ultimo.quemNome}` : ''}
                                    {envios.length > 1 ? ` (${envios.length} envios ao todo)` : ''}
                                </p>
                                <p>Saiu pelo {rotuloVia(ultimo.via)}</p>
                                {ultimo.emails?.length > 0 && <p className="break-all">Para: {ultimo.emails.join(', ')}</p>}
                            </div>
                        </div>
                    )}

                    {erro && (
                        <p className="flex items-start gap-2 rounded-lg bg-red-50 border border-red-300 px-3 py-2 text-sm font-semibold text-red-800" role="alert" data-erro-nota-email>
                            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                            <span className="min-w-0 break-words">{erro}</span>
                        </p>
                    )}
                </div>

                <div className="px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:px-5 border-t border-gray-100 flex gap-2 sm:justify-end">
                    <button type="button" onClick={fechar} disabled={enviando}
                        className="flex-1 sm:flex-none min-h-[44px] px-5 py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-semibold text-sm disabled:opacity-50">
                        Cancelar
                    </button>
                    <button type="submit" disabled={enviando || carregando}
                        className="flex-1 sm:flex-none min-h-[44px] px-6 py-2 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-50"
                        data-confirmar-nota-email>
                        {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                        {enviando ? 'Enviando…' : 'Enviar'}
                    </button>
                </div>
            </form>
        </div>
    );
};

export default EnviarNotaEmailModal;
