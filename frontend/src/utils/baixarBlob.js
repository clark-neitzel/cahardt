// Entrega um arquivo (Blob) ao usuário. Mesmo caminho do "Salvar" do VisualizadorPdf:
//  - iPad/iPhone/Android: folha de compartilhar (navigator.share com arquivo) quando o aparelho suporta;
//  - senão (e no computador): download pelo <a download>, soltando o blob depois de 30s.
// Devolve 'compartilhado' | 'baixado' | 'cancelado' (usuário fechou a folha de compartilhar).
const ehAparelhoMovel = () => {
    if (typeof navigator === 'undefined') return false;
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    return ios || /Android/i.test(navigator.userAgent || '');
};

export async function baixarBlob(blob, nomeArquivo, titulo) {
    const nome = nomeArquivo || 'arquivo';
    if (ehAparelhoMovel() && typeof navigator.canShare === 'function' && typeof navigator.share === 'function' && typeof File === 'function') {
        try {
            const arquivo = new File([blob], nome, { type: blob.type || 'application/octet-stream' });
            if (navigator.canShare({ files: [arquivo] })) {
                await navigator.share({ files: [arquivo], title: titulo || nome });
                return 'compartilhado';
            }
        } catch (e) {
            if (e?.name === 'AbortError') return 'cancelado';
            /* outro erro: cai no download */
        }
    }
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = u; a.download = nome; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 30000);
    return 'baixado';
}
