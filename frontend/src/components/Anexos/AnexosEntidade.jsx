import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, FileCode, ImageOff, Loader2, Paperclip, Trash2, X, Download, AlertTriangle, Plus } from 'lucide-react';
import toast from 'react-hot-toast';
import SelectBusca from '../SelectBusca';
import VisualizadorFotos from '../ChecklistVeiculo/VisualizadorFotos';
import { anexosService } from '../../services/contasPagarService';
import comprimirFoto from '../../utils/comprimirFoto';
import { baixarBlob } from '../../utils/baixarBlob';

/**
 * Anexos múltiplos de uma entidade: CONTA_PAGAR (despesa) ou CONTA_RECEBER (título; o anexo
 * é do título inteiro, não da parcela). As rotas de cada tipo ficam em anexosService.
 * Props: entidadeTipo, entidadeId, podeEscrever (anexar/remover/mudar tipo), onMudou?(lista),
 * botaoSecundario ("Adicionar arquivos" em contorno, quando a janela já tem a sua ação principal),
 * layout ('grade' = padrão, cartões com miniatura | 'lista' = linhas compactas + zona tracejada
 * "Adicionar arquivos", usada no detalhe da despesa; neste modo o cartão/título fica por conta de quem chama)
 * Arquivos sempre buscados como blob pela instância autenticada (nada de URL pública).
 */

const TIPOS = [
    { v: 'COMPROVANTE', t: 'Comprovante' },
    { v: 'NF', t: 'Nota fiscal' },
    { v: 'BOLETO', t: 'Boleto' },
    { v: 'CONTRATO', t: 'Contrato' },
    { v: 'OUTRO', t: 'Outro' },
];
const rotuloTipo = (v) => TIPOS.find((x) => x.v === v)?.t || 'Outro';
const MSG_PERDIDO = 'Arquivo não encontrado no servidor. Anexe novamente.';
const MAX_BYTES = 30 * 1024 * 1024;
const ACCEPT = '.pdf,.xml,.jpg,.jpeg,.png,.webp,application/pdf,text/xml,application/xml,image/jpeg,image/png,image/webp';

const ehImagem = (a) => (a.mime || '').startsWith('image/');
const ehPdf = (a) => a.mime === 'application/pdf' || /\.pdf$/i.test(a.nomeOriginal || '');
const fmtTam = (n) => {
    if (n == null || !Number.isFinite(Number(n))) return '';
    const v = Number(n);
    return v >= 1048576 ? `${(v / 1048576).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(v / 1024))} KB`;
};
// Nome longo cortado NO MEIO preservando o final (extensão): [início que encolhe, final fixo].
// Corta por caractere visível (Array.from), nunca no meio de um emoji/par substituto.
const partirNome = (nome) => {
    const letras = Array.from(String(nome || 'arquivo'));
    // A extensão (ex.: ".pdf") fica SEMPRE no final fixo, mesmo em nome curto numa coluna estreita
    const pt = letras.lastIndexOf('.');
    const ext = pt > 0 && letras.length - pt <= 6 ? letras.length - pt : 0;
    const fimLen = letras.length > 28 ? Math.max(12, ext) : ext;
    return fimLen ? [letras.slice(0, -fimLen).join(''), letras.slice(-fimLen).join('')] : [letras.join(''), ''];
};
const fmtQuando = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
};

// Altura livre acima e abaixo de `el` dentro da área que rola, descontando o que está preso
// no topo e no pé dela (cabeçalho e rodapé da janela) e a barra "Site agora" (--topo-extra).
const espacoVisivel = (el) => {
    let area = el.parentElement;
    while (area && !(/(auto|scroll)/.test(getComputedStyle(area).overflowY) && area.scrollHeight > area.clientHeight)) area = area.parentElement;
    const eu = el.getBoundingClientRect();
    const a = area?.getBoundingClientRect();
    const barraDoApp = parseFloat(getComputedStyle(el).getPropertyValue('--topo-extra')) || 0;
    const limiteTopo = Math.max(a?.top ?? 0, barraDoApp);
    const limitePe = Math.min(a?.bottom ?? window.innerHeight, window.innerHeight);
    let topo = limiteTopo;
    let pe = limitePe;
    area?.querySelectorAll('*').forEach((x) => {
        const s = getComputedStyle(x);
        if (s.position !== 'sticky') return;
        const r = x.getBoundingClientRect();
        if (r.right <= eu.left || r.left >= eu.right) return;
        if (s.top !== 'auto' && r.top <= limiteTopo + parseFloat(s.top) + 1) topo = Math.max(topo, r.bottom);
        if (s.bottom !== 'auto' && r.bottom >= limitePe - parseFloat(s.bottom) - 1) pe = Math.min(pe, r.top);
    });
    return { acima: eu.top - topo, abaixo: pe - eu.bottom };
};

// Visualizador interno de PDF/XML (blob em iframe / texto) — sem abrir janela externa.
export const VisualizadorDocumento = ({ anexo, onClose }) => {
    const [url, setUrl] = useState(null);
    const [texto, setTexto] = useState(null);
    const [erro, setErro] = useState(false);
    const urlRef = useRef(null);

    useEffect(() => {
        let vivo = true;
        (async () => {
            try {
                const blob = await anexosService.arquivo(anexo.id);
                if (!vivo) return;
                if (ehPdf(anexo)) {
                    const u = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
                    urlRef.current = u; setUrl(u);
                } else {
                    setTexto(await blob.text());
                    const u = URL.createObjectURL(blob);
                    urlRef.current = u; setUrl(u);
                }
            } catch { if (vivo) setErro(true); }
        })();
        return () => { vivo = false; if (urlRef.current) URL.revokeObjectURL(urlRef.current); };
    }, [anexo]);

    useEffect(() => {
        const tecla = (e) => { if (e.key === 'Escape') onClose(); };
        window.addEventListener('keydown', tecla);
        const antes = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { window.removeEventListener('keydown', tecla); document.body.style.overflow = antes; };
    }, [onClose]);

    const baixar = () => {
        if (!url) return;
        const a = document.createElement('a');
        a.href = url; a.download = anexo.nomeOriginal || 'arquivo';
        document.body.appendChild(a); a.click(); a.remove();
    };

    return createPortal(
        <div className="fixed inset-0 z-[100] bg-black/70 flex items-stretch md:items-center justify-center md:p-6" role="dialog" aria-modal="true">
            <div className="bg-white w-full md:max-w-4xl md:rounded-2xl flex flex-col h-full md:h-[88vh] overflow-hidden">
                <div className="flex items-center gap-2 px-3 py-2 border-b border-gray-200">
                    <span className="flex-1 min-w-0 truncate text-sm font-semibold text-gray-900">{anexo.nomeOriginal}</span>
                    <button type="button" onClick={baixar} disabled={!url} aria-label="Baixar" title="Baixar"
                        className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-gray-600 hover:bg-gray-100 rounded-full disabled:opacity-40">
                        <Download className="h-5 w-5" />
                    </button>
                    <button type="button" onClick={onClose} aria-label="Fechar"
                        className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-gray-600 hover:bg-gray-100 rounded-full">
                        <X className="h-5 w-5" />
                    </button>
                </div>
                <div className="flex-1 min-h-0 bg-gray-100 overflow-auto">
                    {erro ? (
                        <div className="h-full flex flex-col items-center justify-center text-center text-sm text-gray-600 p-6">
                            <AlertTriangle className="h-8 w-8 text-amber-500 mb-2" />{MSG_PERDIDO}
                        </div>
                    ) : !url ? (
                        <div className="h-full flex items-center justify-center"><Loader2 className="h-7 w-7 animate-spin text-primary" /></div>
                    ) : texto != null ? (
                        <pre className="text-xs text-gray-800 p-3 whitespace-pre-wrap break-all">{texto}</pre>
                    ) : (
                        <iframe title={anexo.nomeOriginal} src={url} className="w-full h-full border-0 bg-white" />
                    )}
                </div>
            </div>
        </div>,
        document.body
    );
};

const AnexosEntidade = ({ entidadeTipo, entidadeId, podeEscrever = false, onMudou, abrirPrimeiro = false, botaoSecundario = false, layout = 'grade' }) => {
    const [lista, setLista] = useState(null);       // null = carregando
    const [erroLista, setErroLista] = useState(false);
    const [thumbs, setThumbs] = useState({});       // { id: blobUrl | 'ERRO' }
    const [tipoNovo, setTipoNovo] = useState('COMPROVANTE');
    const [enviando, setEnviando] = useState(false);
    const [arrastando, setArrastando] = useState(false); // layout lista: arquivo sobre a zona tracejada
    const arrasteRef = useRef(0);                   // entradas/saídas de filhos durante o arrasto (evita piscar)
    const [baixando, setBaixando] = useState({});    // { anexoId: true } enquanto baixa
    const baixandoRef = useRef({});
    const [confirmando, setConfirmando] = useState(null);
    const [paraBaixo, setParaBaixo] = useState(false);  // lado em que o quadro de confirmação abre
    const quadroRef = useRef(null);
    const [avisos, setAvisos] = useState([]);
    const [permServidor, setPermServidor] = useState(null); // o servidor tem a palavra final
    const [verFoto, setVerFoto] = useState(null);   // índice nos slides
    const [verDoc, setVerDoc] = useState(null);
    const travaRef = useRef(false);
    const thumbsRef = useRef({});
    const inputRef = useRef(null);
    const onMudouRef = useRef(onMudou);
    onMudouRef.current = onMudou;
    const caixaRef = useRef(null);
    const botaoAddRef = useRef(null);
    const removendoRef = useRef(false);
    const abertoEmRef = useRef(0);                  // quando a confirmação de remover abriu
    const origemRef = useRef(null);                 // quem abriu o visualizador

    // O cursor nunca some: quando o botão focado vai sair da tela (confirmação abre/fecha, card
    // removido), marca-se o destino aqui e ele recebe o foco logo depois do próximo desenho.
    const focoRef = useRef(null);
    useLayoutEffect(() => {
        const destino = focoRef.current;
        if (!destino) return;
        focoRef.current = null;
        destino()?.focus({ preventScroll: true });
    });
    const marcado = (nome) => caixaRef.current?.querySelector(`[data-foco="${nome}"]`);

    // O quadro abre para cima; se não couber ali, para baixo (decidido antes de pintar).
    useLayoutEffect(() => {
        const quadro = quadroRef.current;
        if (!quadro) return;
        const { acima, abaixo } = espacoVisivel(quadro.parentElement);
        setParaBaixo(quadro.offsetHeight > acima && abaixo > acima);
    }, [confirmando]);

    const carregar = useCallback(async () => {
        setErroLista(false);
        try {
            const r = await anexosService.listar(entidadeTipo, entidadeId);
            if (typeof r.podeEscrever === 'boolean') setPermServidor(r.podeEscrever);
            setLista(r.anexos);
            onMudouRef.current?.(r.anexos);
        } catch { setErroLista(true); setLista((x) => x ?? []); }
    }, [entidadeTipo, entidadeId]);

    useEffect(() => { setLista(null); carregar(); }, [carregar]);

    // Miniaturas (blob) das imagens ainda não carregadas. O resultado SEMPRE vai pro state
    // (mesmo se a lista mudou no meio); só revoga o blob se o componente já desmontou.
    const montadoRef = useRef(true);
    useEffect(() => { montadoRef.current = true; return () => { montadoRef.current = false; }; }, []);
    useEffect(() => {
        if (!lista) return;
        lista.filter((a) => ehImagem(a) && a.arquivoDisponivel !== false).forEach(async (a) => {
            const atual = thumbsRef.current[a.id];
            if (atual === 'CARREGANDO' || (atual && atual !== 'ERRO')) return;
            thumbsRef.current[a.id] = 'CARREGANDO';
            try {
                const blob = await anexosService.arquivo(a.id);
                const u = URL.createObjectURL(blob);
                if (!montadoRef.current) { URL.revokeObjectURL(u); return; }
                thumbsRef.current[a.id] = u;
                setThumbs((t) => ({ ...t, [a.id]: u }));
            } catch {
                thumbsRef.current[a.id] = 'ERRO';
                if (montadoRef.current) setThumbs((t) => ({ ...t, [a.id]: 'ERRO' }));
            }
        });
    }, [lista]);

    useEffect(() => () => {
        Object.values(thumbsRef.current).forEach((u) => { if (typeof u === 'string' && u.startsWith('blob:')) URL.revokeObjectURL(u); });
    }, []);

    // abrirPrimeiro: lista com 1 só imagem abre direto no visualizador (usado no "Ver documento" da baixa)
    const jaAbriuRef = useRef(false);
    useEffect(() => {
        if (!abrirPrimeiro || jaAbriuRef.current || !lista || lista.length !== 1) return;
        const a = lista[0];
        if (ehImagem(a) && thumbs[a.id]?.startsWith?.('blob:')) { jaAbriuRef.current = true; setVerFoto(0); }
    }, [abrirPrimeiro, lista, thumbs]);

    const escolher = (e) => {
        const arquivos = Array.from(e.target.files || []);
        e.target.value = '';
        enviarArquivos(arquivos);
    };

    const enviarArquivos = async (arquivos) => {
        if (!arquivos.length || travaRef.current) return;
        if (arquivos.length > 10) { toast.error('Envie no máximo 10 arquivos por vez.'); return; }
        const grande = arquivos.find((a) => a.size > MAX_BYTES);
        if (grande) { toast.error(`"${grande.name}" passa de 30 MB.`); return; }
        travaRef.current = true;
        setEnviando(true);
        try {
            const prontos = await Promise.all(arquivos.map((a) => (a.type?.startsWith('image/') ? comprimirFoto(a) : a)));
            const r = await anexosService.enviar(entidadeTipo, entidadeId, prontos, tipoNovo);
            const n = r?.anexos?.length ?? arquivos.length;
            toast.success(n > 1 ? `${n} arquivos anexados.` : 'Arquivo anexado.');
            setAvisos((r?.avisos || []).map((x) => `${x.arquivo ? `${x.arquivo}: ` : ''}${x.mensagem || 'arquivo igual a outro já anexado.'}`));
            (r?.recusados || []).forEach((x) => toast.error(`${x.arquivo}: ${x.erro}`));
            await carregar();
        } catch (err) {
            toast.error(err.response?.data?.error || 'Não foi possível anexar. Tente de novo.');
        } finally {
            travaRef.current = false;
            setEnviando(false);
        }
    };

    const pedirConfirmacao = (a) => {
        focoRef.current = () => marcado(`nao-${a.id}`);   // começa no "Não": Enter repetido não apaga
        abertoEmRef.current = performance.now();
        setParaBaixo(false);
        setConfirmando(a.id);
    };

    // Sobra de duplo/triplo clique ou toque duplo não responde à confirmação (teclado: detail 0).
    const cliqueRepetido = (e) => e.detail !== 0 && (e.detail > 1 || performance.now() - abertoEmRef.current < 500);

    const cancelarConfirmacao = () => {
        if (removendoRef.current) return;
        const id = confirmando;
        focoRef.current = () => marcado(`lixo-${id}`);
        setConfirmando(null);
    };

    const remover = async (a) => {
        if (travaRef.current) return;
        travaRef.current = true;
        removendoRef.current = true;
        const posicao = lista.findIndex((x) => x.id === a.id);
        try {
            await anexosService.remover(a.id);
            // Cursor no arquivo que ocupou o lugar; sem nenhum, em "Adicionar arquivos".
            focoRef.current = () => {
                const cards = caixaRef.current?.querySelectorAll('[data-foco="abrir"]') || [];
                return cards[Math.min(posicao, cards.length - 1)] || botaoAddRef.current;
            };
            setLista((l) => l.filter((x) => x.id !== a.id));
            setConfirmando(null); setAvisos([]);
            toast.success('Anexo removido.');
            await carregar();
            // Se a recarga falhou, a grade saiu da tela junto com o foco.
            if (document.activeElement === document.body) botaoAddRef.current?.focus({ preventScroll: true });
        } catch (err) {
            toast.error(err.response?.data?.error || 'Não foi possível remover.');
        } finally { travaRef.current = false; removendoRef.current = false; }
    };

    // Com a confirmação "Remover / Não" aberta, o Esc é dela: cancela só a confirmação.
    // Ouvido na captura do `document` para chegar antes de quem fecha a janela. Visualizador
    // ou menu aberto por cima continuam donos do próprio Esc.
    useEffect(() => {
        if (confirmando == null || verFoto != null || verDoc) return undefined;
        const aoTeclar = (e) => {
            if (e.key !== 'Escape' || e.defaultPrevented) return;
            if (document.querySelector('[data-menu-select] [aria-expanded="true"]')) return;
            e.preventDefault();
            e.stopPropagation();
            cancelarConfirmacao();
        };
        document.addEventListener('keydown', aoTeclar, true);
        return () => document.removeEventListener('keydown', aoTeclar, true);
    });

    const mudarTipo = async (a, tipo) => {
        if (tipo === a.tipo) return;
        setLista((l) => l.map((x) => (x.id === a.id ? { ...x, tipo } : x)));
        try { await anexosService.mudarTipo(a.id, tipo); }
        catch (err) { toast.error(err.response?.data?.error || 'Não foi possível mudar o tipo.'); carregar(); }
    };

    // Baixa o arquivo (blob da instância autenticada). Trava de clique duplo por anexo; no
    // celular/iPad usa a folha de compartilhar (mesmo caminho do VisualizadorPdf).
    const baixarArquivo = async (a) => {
        if (baixandoRef.current[a.id]) return;
        baixandoRef.current[a.id] = true;
        setBaixando((b) => ({ ...b, [a.id]: true }));
        try {
            const blob = await anexosService.arquivo(a.id);
            await baixarBlob(blob, a.nomeOriginal || 'arquivo', a.nomeOriginal);
        } catch (err) {
            const st = err?.response?.status;
            if (st === 404) toast.error(MSG_PERDIDO);
            else if (st === 401 || st === 403) toast.error('Sem permissão para baixar este arquivo.');
            else toast.error('Não consegui baixar agora. Tente de novo.');
        } finally {
            baixandoRef.current[a.id] = false;
            if (montadoRef.current) setBaixando((b) => ({ ...b, [a.id]: false }));
        }
    };

    const escreve = podeEscrever && permServidor !== false;
    const imagens = (lista || []).filter(ehImagem);
    const slides = imagens.map((a) => ({
        chave: a.id, rotulo: `${a.nomeOriginal} · ${rotuloTipo(a.tipo)}`, url: thumbs[a.id]?.startsWith?.('blob:') ? thumbs[a.id] : '',
        parecer: null, perguntas: [], complemento: null, editavel: false, statusIa: 'NAO_ANALISADA',
    })).filter((s) => s.url);

    const fecharVisualizador = () => {
        origemRef.current?.focus?.({ preventScroll: true });
        setVerFoto(null);
        setVerDoc(null);
    };

    const abrir = (a) => {
        origemRef.current = document.activeElement;
        if (ehImagem(a) && thumbsRef.current[a.id] === 'ERRO') { delete thumbsRef.current[a.id]; setLista((l) => [...l]); return; }
        if (ehImagem(a)) {
            const i = slides.findIndex((s) => s.chave === a.id);
            if (i >= 0) setVerFoto(i); else toast.error(MSG_PERDIDO);
        } else setVerDoc(a);
    };

    if (layout === 'lista') {
        return (
            <div ref={caixaRef}>
                {verFoto != null && slides.length > 0 && (
                    <VisualizadorFotos slides={slides} indiceInicial={verFoto} modo="escritorio" semParecer titulo="Anexo" onClose={fecharVisualizador} />
                )}
                {verDoc && <VisualizadorDocumento anexo={verDoc} onClose={fecharVisualizador} />}

                {avisos.length > 0 && (
                    <div className="m-4 mb-0 flex items-start gap-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                        <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                        <div className="min-w-0 break-words">{avisos.map((m, i) => <div key={i}>{m}</div>)}</div>
                    </div>
                )}

                {lista === null ? (
                    <div className="flex justify-center py-6"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
                ) : erroLista ? (
                    <div className="text-sm text-gray-600 text-center py-4 px-4">
                        Não consegui carregar os anexos.
                        <button type="button" onClick={carregar} className="block mx-auto mt-2 min-h-[44px] px-4 border border-primary text-primary rounded-full font-medium">Tentar de novo</button>
                    </div>
                ) : lista.length === 0 ? (
                    <div className="flex items-center gap-2 text-sm text-gray-500 px-4 py-3.5"><Paperclip className="h-4 w-4" />Nenhum anexo ainda.</div>
                ) : (
                    <div className="divide-y divide-gray-100">
                        {lista.map((a) => {
                            const img = ehImagem(a);
                            const perdido = a.arquivoDisponivel === false;
                            const t = thumbs[a.id];
                            const [ini, fim] = partirNome(a.nomeOriginal);
                            const meta = [a.criadoPorNome || 'Enviado', a.criadoEm ? fmtQuando(a.criadoEm) : '', fmtTam(a.tamanho)].filter(Boolean).join(' · ');
                            return (
                                <div key={a.id}>
                                    <div className="px-4 py-3 flex items-start gap-3">
                                        <button type="button" tabIndex={-1} aria-hidden="true" onClick={() => abrir(a)}
                                            className="shrink-0 w-11 h-11 xl:[@media(hover:hover)_and_(pointer:fine)]:w-10 xl:[@media(hover:hover)_and_(pointer:fine)]:h-10 rounded-[10px] overflow-hidden flex flex-col items-center justify-center bg-gray-50">
                                            {perdido || (img && t === 'ERRO') ? (
                                                <ImageOff className="h-5 w-5 text-gray-400" />
                                            ) : img ? (
                                                t && t !== 'CARREGANDO'
                                                    ? <img src={t} alt="" className="w-full h-full object-cover" draggable={false} />
                                                    : <Loader2 className="h-4 w-4 animate-spin text-gray-400" />
                                            ) : ehPdf(a) ? (
                                                <span className="w-full h-full flex flex-col items-center justify-center gap-px bg-red-50 text-red-600"><FileText className="h-5 w-5" /><span className="text-[9px] font-extrabold leading-none">PDF</span></span>
                                            ) : (
                                                <span className="w-full h-full flex flex-col items-center justify-center gap-px bg-mint text-primaryDark"><FileCode className="h-5 w-5" /><span className="text-[9px] font-extrabold leading-none">XML</span></span>
                                            )}
                                        </button>
                                        <div className="min-w-0 flex-1">
                                            <button type="button" onClick={() => abrir(a)} data-foco="abrir" title={a.nomeOriginal} aria-label={`Abrir ${a.nomeOriginal}`}
                                                className="flex w-full min-w-0 items-center text-left text-sm font-bold text-gray-900 hover:text-primary min-h-[44px] xl:[@media(hover:hover)_and_(pointer:fine)]:min-h-[24px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary rounded">
                                                <span className="truncate min-w-0">{ini}</span>
                                                {fim && <span className="shrink-0 whitespace-pre">{fim}</span>}
                                            </button>
                                            <div className="text-xs text-gray-500 truncate">{meta}</div>
                                            {perdido && <div className="text-xs text-amber-700 mt-1">{MSG_PERDIDO}</div>}
                                            <div className="mt-1.5">
                                                {escreve ? (
                                                    <SelectBusca value={a.tipo || 'OUTRO'} onChange={(e) => mudarTipo(a, e.target.value)} className="w-full max-w-[220px] [&>button]:min-h-[44px] xl:[@media(hover:hover)_and_(pointer:fine)]:[&>button]:min-h-[34px]">
                                                        {TIPOS.map((x) => <option key={x.v} value={x.v}>{x.t}</option>)}
                                                    </SelectBusca>
                                                ) : (
                                                    <span className="inline-block px-2 py-1 text-xs font-semibold rounded-full bg-gray-100 text-gray-700">{rotuloTipo(a.tipo)}</span>
                                                )}
                                            </div>
                                            {a.avisoDuplicado && (
                                                <div className="mt-1.5 flex items-start gap-1 text-[11px] text-amber-700 bg-amber-50 rounded px-1.5 py-1">
                                                    <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />
                                                    <span>Igual a outro arquivo já anexado.</span>
                                                </div>
                                            )}
                                        </div>
                                        <div className="flex shrink-0 items-center">
                                            <button type="button" onClick={() => baixarArquivo(a)} aria-busy={!!baixando[a.id]} aria-disabled={!!baixando[a.id]} title="Baixar" aria-label={`Baixar ${a.nomeOriginal}`}
                                                className={`min-h-[44px] min-w-[44px] xl:[@media(hover:hover)_and_(pointer:fine)]:min-h-[36px] xl:[@media(hover:hover)_and_(pointer:fine)]:min-w-[36px] inline-flex items-center justify-center text-gray-500 hover:text-gray-800 hover:bg-gray-100 rounded-full ${baixando[a.id] ? 'cursor-wait' : ''}`}>
                                                {baixando[a.id] ? <Loader2 className="h-[18px] w-[18px] animate-spin" /> : <Download className="h-[18px] w-[18px]" />}
                                            </button>
                                            {escreve && a.podeRemover !== false && (
                                                <button type="button" data-foco={`lixo-${a.id}`} onClick={() => pedirConfirmacao(a)} title="Remover" aria-label={`Remover ${a.nomeOriginal}`}
                                                    className="min-h-[44px] min-w-[44px] xl:[@media(hover:hover)_and_(pointer:fine)]:min-h-[36px] xl:[@media(hover:hover)_and_(pointer:fine)]:min-w-[36px] inline-flex items-center justify-center text-gray-500 hover:text-red-700 hover:bg-red-50 rounded-full">
                                                    <Trash2 className="h-[18px] w-[18px]" />
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                    {escreve && a.podeRemover !== false && confirmando === a.id && (
                                        // "Não" vem primeiro e recebe o foco: Enter repetido nunca apaga.
                                        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-red-50 text-sm font-semibold text-red-800">
                                            <span>Apagar este arquivo?</span>
                                            <span className="flex gap-2">
                                                <button type="button" data-foco={`nao-${a.id}`} onClick={(e) => { if (!cliqueRepetido(e)) cancelarConfirmacao(); }}
                                                    className="min-h-[44px] xl:[@media(hover:hover)_and_(pointer:fine)]:min-h-[36px] px-4 bg-white border border-gray-300 text-gray-700 rounded-full text-xs font-semibold">Não</button>
                                                <button type="button" onClick={(e) => { if (!cliqueRepetido(e)) remover(a); }}
                                                    className="min-h-[44px] xl:[@media(hover:hover)_and_(pointer:fine)]:min-h-[36px] px-4 bg-red-600 hover:bg-red-700 text-white rounded-full text-xs font-semibold">Remover</button>
                                            </span>
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}

                {escreve && (
                    <div
                        onDragEnter={(e) => { e.preventDefault(); arrasteRef.current += 1; setArrastando(true); }}
                        onDragOver={(e) => { e.preventDefault(); }}
                        onDragLeave={() => { arrasteRef.current = Math.max(0, arrasteRef.current - 1); if (arrasteRef.current === 0) setArrastando(false); }}
                        onDrop={(e) => { e.preventDefault(); arrasteRef.current = 0; setArrastando(false); enviarArquivos(Array.from(e.dataTransfer?.files || [])); }}
                        className={`m-4 rounded-xl border-2 border-dashed p-3 ${arrastando ? 'border-primary bg-mint/40' : 'border-[#b9c9c2] bg-mint/10 hover:border-primary'}`}
                    >
                        {/* aria-disabled, não `disabled`: botão desabilitado perde o foco no meio do envio. */}
                        <button ref={botaoAddRef} type="button" aria-disabled={enviando} onClick={() => { if (!enviando) inputRef.current?.click(); }}
                            className={`flex w-full items-center gap-3 text-left min-h-[44px] ${enviando ? 'opacity-60 cursor-wait' : ''}`}>
                            <span className="shrink-0 w-9 h-9 rounded-full bg-mint text-primary flex items-center justify-center">
                                {enviando ? <Loader2 className="h-5 w-5 animate-spin" /> : <Plus className="h-5 w-5" />}
                            </span>
                            <span className="min-w-0">
                                <span className="block text-sm font-extrabold text-primaryDark">{enviando ? 'Enviando…' : 'Adicionar arquivos'}</span>
                                <span className="block text-xs text-gray-500">PDF, foto (JPG/PNG/WebP) ou XML · até 10 por vez · 30 MB cada</span>
                            </span>
                        </button>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                            <span className="text-xs font-semibold text-gray-600">Anexar como</span>
                            <SelectBusca value={tipoNovo} onChange={(e) => setTipoNovo(e.target.value)} className="w-full sm:w-48 [&>button]:min-h-[44px] xl:[@media(hover:hover)_and_(pointer:fine)]:[&>button]:min-h-[34px]">
                                {TIPOS.map((t) => <option key={t.v} value={t.v}>{t.t}</option>)}
                            </SelectBusca>
                        </div>
                        <input ref={inputRef} type="file" multiple accept={ACCEPT} className="hidden" onChange={escolher} />
                    </div>
                )}
            </div>
        );
    }

    return (
        <div ref={caixaRef} className="space-y-3">
            {verFoto != null && slides.length > 0 && (
                <VisualizadorFotos slides={slides} indiceInicial={verFoto} modo="escritorio" semParecer titulo="Anexo" onClose={fecharVisualizador} />
            )}
            {verDoc && <VisualizadorDocumento anexo={verDoc} onClose={fecharVisualizador} />}

            {escreve && (
                <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                    <div className="sm:w-48">
                        <label className="block text-xs font-medium text-gray-700 mb-1">Tipo do que vai anexar</label>
                        <SelectBusca value={tipoNovo} onChange={(e) => setTipoNovo(e.target.value)} className="w-full">
                            {TIPOS.map((t) => <option key={t.v} value={t.v}>{t.t}</option>)}
                        </SelectBusca>
                    </div>
                    {/* aria-disabled, não `disabled`: botão desabilitado perde o foco no meio do envio. */}
                    <button ref={botaoAddRef} type="button" aria-disabled={enviando} onClick={() => { if (!enviando) inputRef.current?.click(); }}
                        className={`min-h-[44px] inline-flex items-center justify-center gap-2 px-4 rounded-full text-sm font-semibold ${enviando ? 'opacity-60 cursor-wait ' : ''}${botaoSecundario
                            ? 'bg-white border border-primary text-primary hover:bg-mint/40'
                            : 'bg-primary hover:bg-primaryDark text-white shadow-sm'}`}>
                        {enviando ? <><Loader2 className="h-4 w-4 animate-spin" />Enviando…</> : <><Plus className="h-4 w-4" />Adicionar arquivos</>}
                    </button>
                    <input ref={inputRef} type="file" multiple accept={ACCEPT} className="hidden" onChange={escolher} />
                </div>
            )}
            {escreve && <p className="text-xs text-gray-500">PDF, foto (JPG/PNG/WebP) ou XML. Até 10 por vez, 30 MB cada.</p>}

            {avisos.length > 0 && (
                <div className="flex items-start gap-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                    <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                    <div className="min-w-0 break-words">{avisos.map((m, i) => <div key={i}>{m}</div>)}</div>
                </div>
            )}

            {lista === null ? (
                <div className="flex justify-center py-6"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
            ) : erroLista ? (
                <div className="text-sm text-gray-600 text-center py-4">
                    Não consegui carregar os anexos.
                    <button type="button" onClick={carregar} className="block mx-auto mt-2 min-h-[44px] px-4 border border-primary text-primary rounded-full font-medium">Tentar de novo</button>
                </div>
            ) : lista.length === 0 ? (
                <div className="flex items-center gap-2 text-sm text-gray-500 py-3"><Paperclip className="h-4 w-4" />Nenhum anexo ainda.</div>
            ) : (
                // z-0 prende o z-index do quadro aqui dentro: cabeçalho e rodapé continuam por cima.
                <div className={`grid grid-cols-2 md:grid-cols-3 gap-3 ${confirmando != null && paraBaixo ? 'relative z-0' : ''}`}>
                    {lista.map((a) => {
                        const img = ehImagem(a);
                        const perdido = a.arquivoDisponivel === false;
                        const t = thumbs[a.id];
                        return (
                            <div key={a.id} className={`bg-white rounded-xl border border-gray-200 shadow-sm flex flex-col min-w-0 ${confirmando === a.id && paraBaixo ? '' : 'overflow-hidden'}`}>
                                <button type="button" onClick={() => abrir(a)} aria-label={`Abrir ${a.nomeOriginal}`} data-foco="abrir"
                                    className="relative w-full rounded-t-xl aspect-[4/3] bg-gray-50 flex items-center justify-center overflow-hidden min-h-[44px] focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary">
                                    {perdido ? (
                                        <span className="flex flex-col items-center text-gray-500 text-center px-2">
                                            <ImageOff className="h-6 w-6 text-gray-400 mb-1" /><span className="text-[11px]">{MSG_PERDIDO}</span>
                                        </span>
                                    ) : img ? (
                                        t === 'ERRO' ? (
                                            <span className="flex flex-col items-center text-gray-500 text-center px-2">
                                                <ImageOff className="h-6 w-6 text-gray-400 mb-1" /><span className="text-[11px]">{MSG_PERDIDO}</span>
                                            </span>
                                        ) : t && t !== 'CARREGANDO' ? (
                                            <img src={t} alt={a.nomeOriginal} className="w-full h-full object-cover" draggable={false} />
                                        ) : <Loader2 className="h-5 w-5 animate-spin text-gray-400" />
                                    ) : ehPdf(a) ? (
                                        <span className="flex flex-col items-center text-red-600"><FileText className="h-9 w-9" /><span className="text-[11px] font-bold mt-1">PDF</span></span>
                                    ) : (
                                        <span className="flex flex-col items-center text-primaryDark"><FileCode className="h-9 w-9" /><span className="text-[11px] font-bold mt-1">XML</span></span>
                                    )}
                                </button>
                                <div className="p-2 space-y-1.5 min-w-0">
                                    <div className="text-xs font-semibold text-gray-900 line-clamp-2 break-all" title={a.nomeOriginal}>{a.nomeOriginal}</div>
                                    {escreve ? (
                                        <SelectBusca value={a.tipo || 'OUTRO'} onChange={(e) => mudarTipo(a, e.target.value)} className="w-full">
                                            {TIPOS.map((x) => <option key={x.v} value={x.v}>{x.t}</option>)}
                                        </SelectBusca>
                                    ) : (
                                        <span className="inline-block px-2 py-0.5 text-[11px] font-semibold rounded-full bg-gray-100 text-gray-700">{rotuloTipo(a.tipo)}</span>
                                    )}
                                    <div className="text-[11px] text-gray-500 leading-snug">
                                        {a.criadoPorNome ? `${a.criadoPorNome}` : 'Enviado'}
                                        {a.criadoEm ? ` · ${fmtQuando(a.criadoEm)}` : ''}
                                        {fmtTam(a.tamanho) ? ` · ${fmtTam(a.tamanho)}` : ''}
                                    </div>
                                    {a.avisoDuplicado && (
                                        <div className="flex items-start gap-1 text-[11px] text-amber-700 bg-amber-50 rounded px-1.5 py-1">
                                            <AlertTriangle className="h-3 w-3 mt-0.5 shrink-0" />
                                            <span>Igual a outro arquivo já anexado.</span>
                                        </div>
                                    )}
                                    {escreve && a.podeRemover !== false && (confirmando === a.id ? (
                                        // "Não" fica onde estava "Remover" e o vermelho abre ao lado (acima ou abaixo): clicar
                                        // de novo no mesmo ponto nunca apaga. Flutuante para nada mudar de lugar na janela.
                                        <div className="relative">
                                            <div ref={quadroRef} className={`absolute inset-x-0 bg-white ${paraBaixo ? 'top-full pt-2 z-[1]' : 'bottom-full pb-2'}`}>
                                                <div className="bg-white rounded-xl border border-red-200 shadow-md p-1.5 space-y-1.5">
                                                    <p className="text-xs font-semibold text-gray-700 text-center">Apagar o arquivo?</p>
                                                    <p className="text-[11px] text-gray-600 text-center leading-snug line-clamp-2 break-all">{a.nomeOriginal}</p>
                                                    <button type="button" onClick={(e) => { if (!cliqueRepetido(e)) remover(a); }} className="w-full min-h-[44px] bg-red-600 hover:bg-red-700 text-white rounded-full text-xs font-semibold">Remover</button>
                                                </div>
                                            </div>
                                            <button type="button" data-foco={`nao-${a.id}`} onClick={(e) => { if (!cliqueRepetido(e)) cancelarConfirmacao(); }} className="w-full min-h-[44px] border border-gray-300 text-gray-700 rounded-full text-xs font-medium">Não</button>
                                        </div>
                                    ) : (
                                        <button type="button" data-foco={`lixo-${a.id}`} onClick={() => pedirConfirmacao(a)}
                                            className="w-full min-h-[44px] inline-flex items-center justify-center gap-1 border border-red-200 text-red-600 hover:bg-red-50 rounded-full text-xs font-medium">
                                            <Trash2 className="h-3.5 w-3.5" />Remover
                                        </button>
                                    ))}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
};

/**
 * "Ver documento" (ex.: na baixa): 1 anexo abre direto; vários mostram a lista (somente leitura).
 */
export const AbrirAnexos = ({ entidadeTipo, entidadeId, onClose }) => {
    const [lista, setLista] = useState(null);
    useEffect(() => {
        let vivo = true;
        anexosService.listar(entidadeTipo, entidadeId)
            .then((r) => {
                if (!vivo) return;
                if (!r.anexos.length) { toast.error('Esta despesa não tem anexos.'); onClose(); return; }
                setLista(r.anexos);
            })
            .catch(() => { if (vivo) { toast.error('Não foi possível carregar os anexos.'); onClose(); } });
        return () => { vivo = false; };
    }, [entidadeTipo, entidadeId, onClose]);
    if (!lista) return null;
    if (lista.length === 1 && !ehImagem(lista[0])) return <VisualizadorDocumento anexo={lista[0]} onClose={onClose} />;
    return createPortal(
        <div className="fixed inset-0 z-[90] bg-black/50 flex items-end md:items-center justify-center md:p-4" onClick={onClose}>
            <div className="bg-white rounded-t-2xl md:rounded-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto p-4" onClick={(e) => e.stopPropagation()}>
                <div className="flex items-center justify-between mb-3">
                    <span className="text-xs font-bold uppercase tracking-widest text-gray-600">Anexos</span>
                    <button type="button" onClick={onClose} aria-label="Fechar" className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-gray-600 hover:bg-gray-100 rounded-full"><X className="h-5 w-5" /></button>
                </div>
                <AnexosEntidade entidadeTipo={entidadeTipo} entidadeId={entidadeId} podeEscrever={false} abrirPrimeiro />
            </div>
        </div>,
        document.body
    );
};

export default AnexosEntidade;
