import React, { Suspense, useEffect, useRef, useState } from 'react';
import { Paperclip, Eye, Loader2, FileX } from 'lucide-react';
import { createPortal } from 'react-dom';
import toast from 'react-hot-toast';
import agenteService from '../../services/agenteService';
import { lazyComRetry } from '../../utils/lazyComRetry';
import { ModalBase, BtnSecundario } from '../../pages/Admin/Agentes/ModalBase';

// "Ver anexo" do cartão de solicitação (exame/atestado que o Luke pede com arquivo). SÓ aparece no cartão completo,
// que só o administrador vê (a versão reduzida do chat para usuário comum usa DescricaoSolicitacao, sem este bloco).
// O arquivo exige o Bearer, então NÃO dá para <img src>/<iframe src>/window.open: baixa como blob e mostra dentro do app.

// PDF: visualizador do projeto (pdf.js em canvas). <iframe> de PDF no iPad mostra só a 1ª página ou some no PWA.
const VisualizadorPdf = lazyComRetry(() => import('../VisualizadorPdf'));

const MIMES_OK = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

const tipoLegivel = (mime) => (mime === 'application/pdf' ? 'PDF' : String(mime || '').startsWith('image/') ? 'Imagem' : '');

const tamanhoLegivel = (bytes) => {
    const n = Number(bytes);
    if (bytes == null || bytes === '' || !Number.isFinite(n) || n < 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
};

function textoErro(e) {
    const st = e?.response?.status;
    if (st === 410 || st === 404) return 'O anexo foi descartado ou perdido.';
    if (st === 403) return 'Só administrador vê o anexo.';
    return 'Não foi possível abrir o anexo.';
}

export function AnexoSolicitacao({ item }) {
    const anexo = item?.anexo && typeof item.anexo === 'object' ? item.anexo : null;
    const [carregando, setCarregando] = useState(false);
    const [visor, setVisor] = useState(null); // { tipo: 'pdf', blob } | { tipo: 'imagem', url }
    const travado = useRef(false);
    const montado = useRef(true);
    const urlAtual = useRef(null);

    useEffect(() => {
        montado.current = true;
        return () => {
            montado.current = false;
            if (urlAtual.current) { URL.revokeObjectURL(urlAtual.current); urlAtual.current = null; }
        };
    }, []);

    // Esc com o visor aberto fecha SÓ o visor: captura no window e corta a propagação, para o painel do Luke
    // (listener no document) e a tela por trás não reagirem junto.
    const aberto = !!visor;
    useEffect(() => {
        if (!aberto) return undefined;
        const f = (e) => {
            if (e.key !== 'Escape') return;
            e.stopPropagation(); e.preventDefault();
            if (urlAtual.current) { URL.revokeObjectURL(urlAtual.current); urlAtual.current = null; }
            setVisor(null);
        };
        window.addEventListener('keydown', f, true);
        return () => window.removeEventListener('keydown', f, true);
    }, [aberto]);

    if (!anexo) return null;

    const nome = typeof anexo.nome === 'string' && anexo.nome.trim() ? anexo.nome.trim() : 'arquivo';
    const tipo = tipoLegivel(anexo.mime);
    const tam = tamanhoLegivel(anexo.tamanho);
    const resumo = [nome, tipo, tam].filter(Boolean).join(' · ');
    // O arquivo só existe enquanto o pedido está em análise (ou em "resultado incerto", que guarda 7 dias para o "Tentar de novo")
    const descartado = anexo.disponivel === false;
    const podeVer = anexo.disponivel === true && ['PENDENTE', 'ERRO_INDETERMINADO'].includes(item.status);

    const fechar = () => {
        if (urlAtual.current) { URL.revokeObjectURL(urlAtual.current); urlAtual.current = null; }
        setVisor(null);
    };

    const abrir = async () => {
        if (travado.current) return;
        travado.current = true;
        setCarregando(true);
        try {
            const dados = await agenteService.arquivoSolicitacao(item.id);
            if (!montado.current) return;
            const mime = MIMES_OK.includes(dados?.type) ? dados.type : (MIMES_OK.includes(anexo.mime) ? anexo.mime : '');
            if (!mime) { toast.error('Não foi possível abrir o anexo.'); return; }
            const blob = new Blob([dados], { type: mime });
            if (urlAtual.current) { URL.revokeObjectURL(urlAtual.current); urlAtual.current = null; }
            if (mime === 'application/pdf') { setVisor({ tipo: 'pdf', blob }); } else {
                const url = URL.createObjectURL(blob);
                urlAtual.current = url;
                setVisor({ tipo: 'imagem', url });
            }
        } catch (e) {
            if (montado.current) toast.error(textoErro(e));
        } finally {
            travado.current = false;
            if (montado.current) setCarregando(false);
        }
    };

    return (
        <div className="rounded-lg border border-gray-200 bg-gray-50 p-2.5 space-y-2" data-testid="anexo-solicitacao">
            <p className="flex items-start gap-2 text-sm text-gray-800 min-w-0">
                <Paperclip className="h-4 w-4 shrink-0 mt-0.5 text-gray-500" aria-hidden="true" />
                <span className="min-w-0 break-words"><span className="text-gray-500">Anexo: </span><span className="font-medium">{resumo}</span></span>
            </p>
            {podeVer ? (
                <BtnSecundario onClick={abrir} disabled={carregando} aria-busy={carregando} data-testid="btn-ver-anexo" className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5">
                    {carregando ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                    {carregando ? 'Abrindo…' : 'Ver anexo'}
                </BtnSecundario>
            ) : descartado && (
                <p className="flex items-center gap-1.5 text-xs text-gray-500" data-testid="anexo-descartado"><FileX className="h-4 w-4 shrink-0" aria-hidden="true" />Anexo descartado</p>
            )}
            {visor?.tipo === 'pdf' && (
                <Suspense fallback={<div className="fixed inset-0 z-[9500] bg-black/60 flex items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-white" /></div>}>
                    <VisualizadorPdf blob={visor.blob} nomeArquivo={nome} titulo={nome} onFechar={fechar} />
                </Suspense>
            )}
            {visor?.tipo === 'imagem' && createPortal(
                <ModalBase
                    titulo={nome}
                    onFechar={fechar}
                    largura="md:max-w-4xl"
                    rodape={<BtnSecundario onClick={fechar} autoFocus data-testid="btn-fechar-anexo">Fechar</BtnSecundario>}
                >
                    <div data-testid="visor-anexo">
                        <img src={visor.url} alt={`Anexo: ${nome}`} className="block max-w-full max-h-[65vh] mx-auto rounded-lg border border-gray-200 object-contain" />
                    </div>
                </ModalBase>,
                document.body,
            )}
        </div>
    );
}
