import React, { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import useConfirmarCustoForaDaCurva, { gravarComAvisoDeCusto } from '../../hooks/useConfirmarCustoForaDaCurva';
import notasEntradaService from '../../services/notasEntradaService';
import produtoService from '../../services/produtoService';
import contasPagarService from '../../services/contasPagarService';
import categoriaProdutoService from '../../services/categoriaProdutoService';
import api from '../../services/api';
import { Inbox, Trash2, Loader2, RefreshCw, X, FileDown, Printer, Search, Upload, Calendar, FilePlus, UploadCloud, Clock, Link2, Unlink, PackageCheck, Undo2, Wrench, ArrowRight, ShieldCheck, ShieldAlert, Plus } from 'lucide-react';
import toast from 'react-hot-toast';
import { normalizarNcm, ncmValido, erroNcm, MSG_NCM_INVALIDO } from '../../utils/ncm';
import ComboBusca from '../../components/ComboBusca';
import SelectBusca from '../../components/SelectBusca';
import { useFiltrosSalvos } from '../../hooks/useFiltrosSalvos';
import FiltroPeriodo, { usePeriodoSalvo } from '../../components/FiltroPeriodo';
// CPF/CNPJ (inclui CNPJ ALFANUMÉRICO) — módulo único do projeto.
import { mascaraDoc, formatarDoc, normalizarDoc } from '../../utils/documento';
import CampoNumero from '../../components/CampoNumero';
import DevolucaoFornecedor from './DevolucaoFornecedor';

// ── Helpers ──
const fmt = (v) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 });
const fmtQtd = (v) => Number(v || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
const fmtCusto = (v) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const fmtData = (d) => d ? new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—';
const fmtDataHora = (d) => d
    ? new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    : '—';
const fmtHora = (d) => d ? new Date(d).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }) : '';
// Data + hora COM o ano (DD/MM/AAAA HH:MM) — usada em registros permanentes (ex.: entrada sem pagamento)
const fmtDataHoraAno = (d) => d
    ? new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '—';
const toYMD = (d) => d ? new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) : '';
const hojeYMD = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
// Dinheiro pt-BR ("2.425,00") → número
const parseNum = (v) => parseFloat(String(v ?? '').replace(/\./g, '').replace(',', '.')) || 0;
// Fator de conversão → número. SÓ aceita formato claro; qualquer ambiguidade NÃO vira número em silêncio:
//  - inteiro ("50"); decimal com UM separador, vírgula ou ponto ("12,5", "12.5", "0,333", ",5");
//  - milhar com ponto + decimal com vírgula ("1.000,5") ou milhar com vírgula + decimal com ponto ("1,000.5");
//  - só milhar bem formado, grupos de 3 dígitos ("1.000.000", "1,000,000", "1 000").
// AMBÍGUO ("1.000", "1,000", "2.500": um separador + exatamente 3 dígitos, sem zero na frente): pode ser mil ou um
// decimal — quem digita "1.000" quase sempre quer mil; ler como 1 gravaria estoque 1000x menor. Pede para digitar
// 1000 (mil) ou 1,0 (um). Fora do limite do banco (Decimal(12,4)): arredondado a 4 casas <= 0 ou > 99999999,9999.
// Inválidos: "1.5.0", "1.2.3", "1,2,3", "0,5.", "1,5.", "1e3", "-3", "12kg"…
const FATOR_MAX = 99999999.9999;
const FATOR_PADROES = [
    { re: /^\d+$/, conv: s => s },
    { re: /^\d*[.,]\d+$/, conv: s => s.replace(',', '.') },
    { re: /^\d{1,3}(\.\d{3})+,\d+$/, conv: s => s.replace(/\./g, '').replace(',', '.') },
    { re: /^\d{1,3}(,\d{3})+\.\d+$/, conv: s => s.replace(/,/g, '') },
    { re: /^\d{1,3}( \d{3})+([.,]\d+)?$/, conv: s => s.replace(/ /g, '').replace(',', '.') },
    { re: /^\d{1,3}(\.\d{3}){2,}$/, conv: s => s.replace(/\./g, '') },
    { re: /^\d{1,3}(,\d{3}){2,}$/, conv: s => s.replace(/,/g, '') }
];
const FATOR_AMBIGUO = /^[1-9]\d{0,2}[.,]\d{3}$/;
// → { estado: 'vazio' | 'ok' | 'invalido' | 'ambiguo' | 'limite', valor }  (valor 0 quando não for 'ok')
const analisarFator = (v) => {
    const s = String(v ?? '').replace(/\u00a0/g, ' ').trim();
    if (!s) return { estado: 'vazio', valor: 0 };
    if (FATOR_AMBIGUO.test(s)) return { estado: 'ambiguo', valor: 0 };
    for (const { re, conv } of FATOR_PADROES) {
        if (re.test(s)) {
            const n = parseFloat(conv(s));
            if (!Number.isFinite(n)) return { estado: 'invalido', valor: 0 };
            if (Math.round(n * 10000) / 10000 <= 0 || n > FATOR_MAX) return { estado: 'limite', valor: 0 };
            return { estado: 'ok', valor: n };
        }
    }
    return { estado: 'invalido', valor: 0 };
};
const parseFator = (v) => analisarFator(v).valor;
// Mensagem de cada problema (null = sem problema / campo vazio)
const MSG_FATOR = {
    invalido: 'Número não entendido — use por exemplo 12,5 ou 1.000,5.',
    ambiguo: 'Número ambíguo — digite 1000 para mil ou 1,0 para um (use vírgula para decimais).',
    limite: 'Valor fora do limite (mínimo 0,0001; máximo 99.999.999,9999).'
};
const problemaFator = (v) => MSG_FATOR[analisarFator(v).estado] || null;
// Como o sistema ENTENDEU o que foi digitado (pt-BR): "1.5" → "= 1,5"; "1.000,5" → "= 1.000,5".
const fmtFator = (n) => n.toLocaleString('pt-BR', { maximumFractionDigits: 4 });
// Mostra abaixo do campo como o número foi entendido, ou avisa quando não dá para entender.
// `discreto`: nas tabelas só aparece quando o texto digitado difere do entendido (ex.: "12.5" → "= 12,5") ou é problema.
const FatorEntendido = ({ texto, discreto = false }) => {
    const { estado, valor } = analisarFator(texto);
    if (estado === 'vazio') return null;
    if (estado !== 'ok') {
        return <p className="text-[11px] text-amber-700 mt-1 break-words" role="alert">{MSG_FATOR[estado]}</p>;
    }
    const entendido = fmtFator(valor);
    if (discreto && entendido === String(texto).trim()) return null;
    return <p className="text-[11px] text-gray-600 mt-1 break-words">= {entendido}</p>;
};
const round2 = (v) => Math.round(Number(v || 0) * 100) / 100;
// 4 casas — precisão do fator de conversão gravado no banco (Decimal(12,4))
const round4 = (v) => Math.round(Number(v || 0) * 10000) / 10000;
// Soma `dias` a uma data 'YYYY-MM-DD' preservando o dia local (sem salto de fuso) → 'YYYY-MM-DD'
const addDiasYMD = (ymd, dias) => {
    const [y, m, d] = String(ymd || '').split('-').map(Number);
    if (!y || !m || !d) return ymd || '';
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + Number(dias || 0));
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
};
// Divide um total em `n` parcelas que somam EXATO o total (a 1ª absorve os centavos). → [Number]
const dividirValores = (n, total) => {
    const q = Math.max(1, Number(n) || 1);
    const t = round2(total);
    const base = Math.floor((t / q) * 100) / 100;
    const arr = Array(q).fill(base);
    arr[0] = round2(base + (t - base * q));
    return arr;
};

const fmtCnpj = (c) => {
    const d = normalizarDoc(c); // preserva letras do CNPJ alfanumérico
    if (d.length !== 14) return c || '';
    return formatarDoc(d);
};

const fimChave = (chave) => {
    const d = String(chave || '').replace(/\D/g, '');
    if (d.length < 8) return '';
    const f = d.slice(-8);
    return `…${f.slice(0, 4)} ${f.slice(4)}`;
};

const tipoNotaLabel = (tipo) => String(tipo || '').toUpperCase().includes('NFS') ? 'NFS-e' : 'NF-e';

const STATUS_NOTA = {
    AGUARDANDO_XML: {
        label: 'Aguardando XML', cls: 'bg-gray-100 text-gray-700',
        title: 'Resumo recebido, XML completo chega na próxima consulta'
    },
    NOVA: { label: 'Nova', cls: 'bg-blue-100 text-blue-800' },
    CONFERIDA: { label: 'Despesa gerada ✓', cls: 'bg-green-100 text-green-800' },
    VINCULADA: {
        label: 'Vinculada ✓', cls: 'bg-green-100 text-green-800',
        title: 'Anexada a despesa(s) que já estavam lançadas — não gerou despesa nova'
    },
    ENTRADA_REGISTRADA: {
        label: 'Entrada registrada ✓', cls: 'bg-purple-100 text-purple-700',
        title: 'Entrou no CNPJ sem gerar pagamento (bonificação, amostra, troca, comodato) — não criou despesa'
    },
    IGNORADA: { label: 'Ignorada', cls: 'bg-gray-100 text-gray-700' },
    CANCELADA_EMITENTE: { label: 'Cancelada pelo emitente', cls: 'bg-red-100 text-red-700' },
    RECUSADA: {
        label: 'Recusada', cls: 'bg-red-100 text-red-700',
        title: 'Recusada na Receita pela Manifestação do Destinatário — não gera despesa nem estoque'
    }
};

// ── Manifestação do Destinatário (evento fiscal na SEFAZ) ──
// `value` é o que o FRONT ENVIA no POST /manifestar (contrato: CONFIRMACAO | DESCONHECIMENTO | NAO_REALIZADA).
// `manifestacao` é o que o BACKEND DEVOLVE gravado no campo `manifestacaoTipo`
// (CONFIRMADA | DESCONHECIDA | NAO_REALIZADA). São vocabulários DIFERENTES de propósito — não unificar.
const TIPOS_RECUSA = [
    {
        value: 'NAO_REALIZADA',
        manifestacao: 'NAO_REALIZADA',
        label: 'Operação não realizada',
        curto: 'Não recebi a mercadoria',
        explica: 'A compra existiu, mas a mercadoria não chegou ou foi recusada na entrega (carga avariada, pedido cancelado, produto devolvido ao motorista).',
        exemplo: 'Ex.: carga chegou avariada e foi devolvida ao motorista no dia 26/08.'
    },
    {
        value: 'DESCONHECIMENTO',
        manifestacao: 'DESCONHECIDA',
        label: 'Desconhecimento',
        curto: 'Não reconheço esta nota',
        explica: 'A nota foi emitida contra o nosso CNPJ sem nenhuma compra nossa — não houve pedido, nem entrega, nem combinação com este fornecedor.',
        exemplo: 'Ex.: nota emitida contra o nosso CNPJ sem nenhum pedido feito a este fornecedor.'
    }
];
// manifestacaoTipo (o que vem do backend) → rótulo na tela
const manifestacaoLabel = (m) => m === 'CONFIRMADA'
    ? 'Confirmada'
    : (TIPOS_RECUSA.find(t => t.manifestacao === m)?.label || null);
// A nota foi RECUSADA por nós na Receita? Pergunta ao `manifestacaoTipo`, NUNCA ao `status`:
// se o emitente cancelar a nota depois da nossa recusa, o status vira CANCELADA_EMITENTE e
// levaria junto a prova do ato (justificativa, protocolo, autor e data). O registro fiscal
// da recusa não pode sumir da tela por causa de um evento posterior do fornecedor.
const ehManifestacaoRecusa = (m) => TIPOS_RECUSA.some(t => t.manifestacao === m);

const JUSTIFICATIVA_MIN = 15;
const JUSTIFICATIVA_MAX = 255;
// ESPELHO EXATO de `normalizarJustificativa` (backend/services/sefazDfeService.js).
// O backend valida o mínimo de 15 caracteres DEPOIS de normalizar — e a normalização
// APAGA caracteres (aspas, & e < >, acentos viram a letra base, não-ASCII e espaços
// repetidos viram um espaço só). Contar o texto cru aqui deixaria o contador dizer
// "tamanho aceito ✓" numa justificativa que o backend recusa com 400
// (ex.: "Nao veio o 'kit'" = 16 cruas → 14 normalizadas). O contador tem que medir
// exatamente o texto que a SEFAZ vai receber.
//
// ⚠️ AS DUAS CÓPIAS ANDAM JUNTAS: mexeu aqui, mexa em
// `normalizarJustificativa` de backend/services/sefazDfeService.js — e vice-versa.
// Se elas divergirem o defeito é MUDO: a tela libera o botão e o backend
// responde 400, ou pior, o contador trava um texto que passaria.
const normalizarJustificativa = (texto) => String(texto || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')   // tira acento
    .replace(/[^\x20-\x7E]/g, ' ')                      // só ASCII imprimível
    .replace(/["&'<>]/g, ' ')                           // proibidos no texto da NF-e
    .replace(/\s+/g, ' ')
    .trim()
    .substring(0, JUSTIFICATIVA_MAX)
    .trim();

// Motivos da entrada sem pagamento (labels centralizados — badge, painel e detalhes usam daqui)
const MOTIVOS_ENTRADA = [
    { value: 'BONIFICACAO', label: 'Bonificação' },
    { value: 'AMOSTRA', label: 'Amostra grátis' },
    { value: 'REMESSA_TROCA', label: 'Remessa / Troca' },
    { value: 'COMODATO', label: 'Comodato' },
    { value: 'OUTRO', label: 'Outro' }
];
const motivoEntradaLabel = (m) => MOTIVOS_ENTRADA.find(x => x.value === m)?.label || null;

// Motivos do escape "Este item não é estoque" — todo item da nota precisa de um DESTINO:
// produto/insumo vinculado, produto novo, ou marcado aqui com um motivo (OUTRO exige observação).
const MOTIVOS_SEM_ESTOQUE = [
    { value: 'SERVICO', label: 'Serviço' },
    { value: 'FRETE', label: 'Frete' },
    { value: 'IMPOSTO', label: 'Imposto / taxa' },
    { value: 'CONSUMO_IMEDIATO', label: 'Consumo imediato' },
    { value: 'IMOBILIZADO', label: 'Imobilizado' },
    { value: 'OUTRO', label: 'Outro' }
];
const motivoSemEstoqueLabel = (m) => MOTIVOS_SEM_ESTOQUE.find(x => x.value === m)?.label || m || '';

// Toast "Estoque atualizado" após gerar-conta / registrar-entrada.
// resp.estoque = [{ nome, unidade, quantidade, destino, semEstoque? }] — item com `semEstoque:
// true` é produto de categoria que NÃO controla estoque (compra virou só despesa, nada somou);
// mostra até 3 itens de cada lista e resume o resto.
const toastEstoque = (estoque) => {
    const lista = Array.isArray(estoque) ? estoque : [];
    if (lista.length === 0) return; // nada somado — sem alarme
    const somaram = lista.filter(e => !e.semEstoque);
    const soDespesa = lista.filter(e => e.semEstoque);
    const MAX_ITENS = 3;
    const resumir = (arr) => {
        const partes = arr.slice(0, MAX_ITENS).map(e =>
            `+${fmtQtd(e.quantidade)} ${e.unidade || 'un'} ${e.nome || 'item'}`
        );
        const resto = arr.length - MAX_ITENS;
        return `${partes.join(' · ')}${resto > 0 ? ` e mais ${resto}` : ''}`;
    };
    if (somaram.length > 0) {
        toast(`Estoque atualizado: ${resumir(somaram)}`, { icon: '📦', duration: 7000 });
    }
    if (soDespesa.length > 0) {
        toast(`Registrados só como despesa (categoria não controla estoque): ${resumir(soDespesa)}`, { icon: '🧾', duration: 7000 });
    }
};

// Toast "N produto(s) criado(s)" — resp.produtosCriados = [{ id, nome, codigo, categoria, itemPcpId }]
const toastProdutosCriados = (produtosCriados) => {
    const lista = Array.isArray(produtosCriados) ? produtosCriados : [];
    if (lista.length === 0) return;
    const nomes = lista.map(p => p?.nome).filter(Boolean);
    toast.success(
        `${lista.length} ${lista.length === 1 ? 'produto criado' : 'produtos criados'}: ${nomes.join(', ')}`,
        { icon: '➕', duration: 8000 }
    );
};

// Badge da nota: STATUS_NOTA é estático — aqui o label vira dinâmico pelo motivo
// da entrada sem pagamento (ex.: "Bonificação ✓" no lugar de "Entrada registrada ✓").
const badgeNota = (nota) => {
    const cfg = STATUS_NOTA[nota?.status] || { label: nota?.status || '—', cls: 'bg-gray-100 text-gray-700' };
    if (nota?.status === 'ENTRADA_REGISTRADA') {
        const rotulo = motivoEntradaLabel(nota.motivoEntrada);
        if (rotulo) return { ...cfg, label: `${rotulo} ✓` };
    }
    // Recusa NÃO entra aqui de propósito: o badge diz o STATUS ("Recusada", ou "Cancelada pelo
    // emitente" quando o fornecedor cancelou depois) e quem diz QUAL recusa foi é o selo separado
    // (SeloManifestacaoRecusa). Assim os dois nunca repetem a mesma informação, e o selo aparece
    // mesmo quando o status deixou de ser RECUSADA.
    return cfg;
};

// Tentativas de manifestação que a SEFAZ RECUSOU (`aceito: false` no histórico
// `manifestacoes[]` do GET /:id). Quando a SEFAZ nega o evento, a nota fica INTACTA —
// sem isto o usuário não teria como saber depois que tentou e por que não foi
// (só olhando o banco). Nota sem tentativa falha não mostra nada.
// Aparece na conferência E no detalhe: a recusa negada deixa a nota em NOVA,
// que é justamente a tela de conferência.
const ManifestacoesRecusadas = ({ nota }) => {
    const falhas = (Array.isArray(nota?.manifestacoes) ? nota.manifestacoes : [])
        .filter(m => m && m.aceito === false);
    if (falhas.length === 0) return null;
    return (
        <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            <div className="font-semibold">
                {falhas.length === 1
                    ? '1 tentativa recusada pela SEFAZ'
                    : `${falhas.length} tentativas recusadas pela SEFAZ`}
                {' '}— a nota continua como está.
            </div>
            {falhas.map((m, idx) => {
                // campos opcionais: guardar antes de montar o texto (senão vira "undefined")
                const quando = m.criadoEm ? fmtData(m.criadoEm) : null;
                const rotulo = String(m.rotulo || '').trim() || 'Manifestação';
                // `aceito:false` cobre DOIS casos: a SEFAZ respondeu negando (xMotivo/cStat)
                // ou nem respondeu (erro de transporte). Cada linha diz qual foi.
                const xMotivo = String(m.xMotivo || '').trim();
                const erro = String(m.erro || '').trim();
                return (
                    <div key={m.id || idx} className="mt-0.5 break-words">
                        {rotulo}
                        {quando ? ` em ${quando}` : ''}
                        {xMotivo
                            ? <> — {xMotivo}{m.cStat ? ` (cStat ${m.cStat})` : ''}</>
                            : erro
                                ? <> — a SEFAZ não respondeu: {erro}</>
                                : ''}
                    </div>
                );
            })}
        </div>
    );
};

// Selo SEPARADO do badge de status: a confirmação da operação convive com
// "Despesa gerada ✓", "Vinculada ✓" etc. — são duas informações diferentes.
const SeloManifestacaoConfirmada = ({ nota }) => {
    if (nota?.manifestacaoTipo !== 'CONFIRMADA') return null;
    return (
        <span
            className="px-2 py-1 text-xs font-semibold rounded-full whitespace-nowrap bg-mint text-primaryDark cursor-help"
            title="Confirmação da Operação enviada à SEFAZ — o recebimento da mercadoria está declarado na Receita"
        >
            Confirmada ✓
        </span>
    );
};

// Selo da RECUSA — mesma ideia do "Confirmada ✓", e pelo mesmo motivo do detalhe:
// depende do `manifestacaoTipo`, NUNCA do status. Se o fornecedor cancelar a nota depois
// da nossa recusa, o status vira CANCELADA_EMITENTE e o card passaria a contradizer a aba
// "Recusadas" — o dono abriria a aba procurando o que recusou e leria "Cancelada pelo
// emitente", tendo que abrir nota por nota. Com o selo ao lado, o card mostra os DOIS fatos.
const SeloManifestacaoRecusa = ({ nota }) => {
    if (!ehManifestacaoRecusa(nota?.manifestacaoTipo)) return null;
    const rotulo = manifestacaoLabel(nota.manifestacaoTipo);
    if (!rotulo) return null;
    return (
        <span
            className="px-2 py-1 text-xs font-semibold rounded-full whitespace-nowrap bg-red-100 text-red-700 cursor-help"
            title="Recusada por nós na Receita (Manifestação do Destinatário) — esta nota não gera despesa nem entrada de estoque"
        >
            {rotulo}
        </span>
    );
};

const BadgeStatusNota = ({ nota }) => {
    const cfg = badgeNota(nota);
    return (
        <span
            className={`px-2 py-1 text-xs font-semibold rounded-full whitespace-nowrap ${cfg.cls} ${cfg.title ? 'cursor-help' : ''}`}
            title={cfg.title || undefined}
        >
            {cfg.label}
        </span>
    );
};

const TIPOS_ITEM_PCP = [
    { value: 'MP', label: 'Matéria-prima' },
    { value: 'EMB', label: 'Embalagem' },
    { value: 'SUB', label: 'Subproduto' },
    { value: 'PA', label: 'Produto acabado' }
];
const tipoItemLabel = (t) => TIPOS_ITEM_PCP.find(x => x.value === t)?.label || t || '';

const CHIPS = [
    { key: 'NOVAS', label: (n) => `Novas${n != null ? ` (${n})` : ''}` },
    { key: 'GERADAS', label: () => 'Despesa gerada / vinculada' },
    { key: 'SEM_PAGAMENTO', label: () => 'Sem pagamento' },
    { key: 'IGNORADAS', label: () => 'Ignoradas' },
    // chave IDÊNTICA à do backend — o filtro do chip é resolvido no servidor
    { key: 'RECUSADAS', label: () => 'Recusadas' },
    { key: 'TODAS', label: () => 'Todas' }
];

// NÃO existe filtro de chip no cliente — quem resolve a situação é o SERVIDOR
// (GET /notas-entrada?chip=…), junto de busca, tipo e período. Havia aqui uma cópia
// `notaPassaChip` já sem chamador, removida em 08/2026: além de morta, ela tinha
// divergido do backend (respondia pelo `status`, e por isso escondia a nota recusada
// que o fornecedor cancelou depois). Se algum dia precisar filtrar no cliente, leia
// a regra do backend antes de reescrever — não ressuscite uma segunda fonte da verdade.

// Filtro por tipo de nota (segmentado)
const TIPOS_NOTA = [
    { key: 'TODAS', label: 'Todas' },
    { key: 'NFE', label: 'NF-e (produto)' },
    { key: 'NFSE', label: 'NFS-e (serviço)' }
];

// Nota criada pela opção "Lançar manualmente" (chave sintética, sem XML fiscal)
const ehNotaManual = (nota) => String(nota?.chave || '').startsWith('MANUAL-');

// Baixa o XML autenticado e dispara o download (sem window.open — PWA/iPad)
const baixarXmlNota = async (nota) => {
    try {
        const blob = await notasEntradaService.baixarXml(nota.id);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `nota-${nota.numero || nota.id}.xml`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (e) {
        toast.error(e.response?.data?.error || 'Não foi possível baixar o XML.');
    }
};

// ── Impressão na PRÓPRIA página (@media print) — NUNCA window.open nem iframe (PWA/iPad) ──
function imprimirConteudo(estilos, corpoHtml) {
    const ID_AREA = 'area-impressao';
    const ID_ESTILO = 'estilo-impressao';
    document.getElementById(ID_AREA)?.remove();
    document.getElementById(ID_ESTILO)?.remove();

    // @page precisa ficar no nível raiz (iOS não lida bem com @page dentro de @media)
    const estilosSemPage = (estilos || '').replace(/@page\s*{[^}]*}/g, '');

    const style = document.createElement('style');
    style.id = ID_ESTILO;
    style.textContent = `
        @page { size: A4 portrait; margin: 10mm; }
        #${ID_AREA} { display: none; }
        @media print {
            html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; height: auto !important; }
            body > *:not(#${ID_AREA}) { display: none !important; }
            #root { display: none !important; }
            #${ID_AREA} { display: block !important; }
            #${ID_AREA} * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
            ${estilosSemPage}
        }
    `;
    document.head.appendChild(style);

    const area = document.createElement('div');
    area.id = ID_AREA;
    area.innerHTML = corpoHtml;
    document.body.appendChild(area);

    const limpar = () => {
        area.remove();
        style.remove();
        window.removeEventListener('afterprint', limpar);
    };
    window.addEventListener('afterprint', limpar);
    setTimeout(limpar, 60000); // fallback se afterprint não disparar

    void area.offsetHeight; // força o layout antes de imprimir
    try { window.print(); } catch { limpar(); }
}

// Extrai estilos + corpo de um HTML completo e imprime na própria página (sem aba/iframe).
function imprimirHtml(htmlCompleto) {
    try {
        const doc = new DOMParser().parseFromString(htmlCompleto, 'text/html');
        const estilos = [...doc.querySelectorAll('style')].map(s => s.textContent).join('\n');
        doc.querySelectorAll('script').forEach(s => s.remove()); // scripts não rodam via innerHTML
        imprimirConteudo(estilos, doc.body.innerHTML);
    } catch {
        imprimirConteudo('', htmlCompleto);
    }
}

// ═══════════════════════════════════════════════════════════
// PÁGINA
// ═══════════════════════════════════════════════════════════
const NotasRecebidasPage = () => {
    const { hasPermission } = useAuth();
    const podeOperar = hasPermission('Pode_Baixar_Contas_Pagar');

    const [statusCaptura, setStatusCaptura] = useState(null);
    const [statusNfse, setStatusNfse] = useState(null);
    const [notas, setNotas] = useState([]);
    const [total, setTotal] = useState(0);
    const [pagina, setPagina] = useState(1);
    const [loadingMais, setLoadingMais] = useState(false);
    const TAM_PAGINA = 50;
    const [loading, setLoading] = useState(false);
    const [consultando, setConsultando] = useState(false);

    const [busca, setBusca] = useState('');
    const [buscaAplicada, setBuscaAplicada] = useState('');
    // espera o usuário parar de digitar antes de consultar o servidor
    useEffect(() => {
        const t = setTimeout(() => setBuscaAplicada(busca.trim()), 400);
        return () => clearTimeout(t);
    }, [busca]);

    // Filtros LEMBRADOS por usuário (padrão do sistema — useFiltrosSalvos):
    // situação (chip) e tipo de nota; período de emissão via FiltroPeriodo (persiste o preset).
    const FILTROS_PADRAO = { chip: 'NOVAS', tipo: 'TODAS' };
    const [filtros, setFiltros] = useFiltrosSalvos('notas-recebidas', FILTROS_PADRAO);
    const { chip, tipo: tipoNota } = filtros;
    const [periodo, periodoCtl] = usePeriodoSalvo('notas-recebidas', 'todo');
    const dataInicio = periodo.de;
    const dataFim = periodo.ate;
    const [importarAberto, setImportarAberto] = useState(false);

    const setChip = (v) => setFiltros(f => ({ ...f, chip: v }));
    const setTipoNota = (v) => setFiltros(f => ({ ...f, tipo: v }));
    const limparFiltros = () => { setFiltros(FILTROS_PADRAO); periodoCtl.limpar(); setBusca(''); };
    const filtrosAtivos = tipoNota !== 'TODAS' || !periodo.padrao || !!buscaAplicada;

    const [expandedId, setExpandedId] = useState(null);
    const [detalhe, setDetalhe] = useState(null);
    const [loadingDetalhe, setLoadingDetalhe] = useState(false);

    const [itensPcp, setItensPcp] = useState([]);
    const [itensPcpAtualizando, setItensPcpAtualizando] = useState(false);
    const [categorias, setCategorias] = useState([]);
    const [categoriasErro, setCategoriasErro] = useState(false);

    // Carrega uma página. pg === 1 reinicia a lista; pg > 1 acrescenta ("Carregar mais").
    // A situação (chip) agora é filtrada no SERVIDOR (junto de busca/tipo/período).
    const fetchData = useCallback(async (pg = 1) => {
        const primeira = pg === 1;
        if (primeira) setLoading(true); else setLoadingMais(true);
        try {
            const params = { pagina: pg, tamanhoPagina: TAM_PAGINA, chip };
            if (buscaAplicada) params.busca = buscaAplicada;
            if (tipoNota && tipoNota !== 'TODAS') params.tipo = tipoNota;
            if (dataInicio) params.dataInicio = dataInicio;
            if (dataFim) params.dataFim = dataFim;
            const data = await notasEntradaService.listar(params);
            setStatusCaptura(data?.statusCaptura || null);
            setStatusNfse(data?.statusCapturaNfse || null);
            setTotal(Number(data?.total || 0));
            const lista = Array.isArray(data?.notas) ? data.notas : [];
            if (primeira) setNotas(lista);
            else setNotas(prev => [...prev, ...lista]);
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao carregar notas recebidas');
        } finally {
            setLoading(false);
            setLoadingMais(false);
        }
    }, [chip, buscaAplicada, tipoNota, dataInicio, dataFim]);

    useEffect(() => { setPagina(1); fetchData(1); }, [fetchData]);

    const carregarMais = () => {
        const nova = pagina + 1;
        setPagina(nova);
        fetchData(nova);
    };

    useEffect(() => {
        contasPagarService.categorias()
            .then(cats => { setCategorias(Array.isArray(cats) ? cats : []); setCategoriasErro(false); })
            .catch(() => setCategoriasErro(true));
    }, []);

    // Lista de produtos/insumos do combo "Nosso produto". Recarregada TODA vez que o combo é aberto
    // (e ao abrir a nota) — produto criado em outra nota/tela aparece sem recarregar a página.
    // Corrida: `reqRef` numera cada pedido e só a ÚLTIMA resposta vale; `vooRef` guarda a promise em
    // andamento para não duplicar chamada quando o usuário abre o combo várias vezes seguidas.
    const itensPcpReqRef = useRef(0);
    const itensPcpVooRef = useRef(null);
    const recarregarItensPcp = useCallback(() => {
        if (itensPcpVooRef.current) return itensPcpVooRef.current;
        const meu = ++itensPcpReqRef.current;
        setItensPcpAtualizando(true);
        const promessa = notasEntradaService.itensPcp()
            .then(itens => {
                if (meu !== itensPcpReqRef.current) return; // resposta velha (um produto foi adicionado no meio)
                setItensPcp(Array.isArray(itens) ? itens : []);
            })
            .catch(() => {
                if (meu !== itensPcpReqRef.current) return;
                // Falha de recarga mantém a lista que já está na tela — só avisa, sem travar nada.
                toast.error('Não consegui atualizar a lista de produtos. Mostrando a anterior.', { id: 'itens-pcp-erro' });
            })
            .finally(() => {
                if (meu !== itensPcpReqRef.current) return;
                itensPcpVooRef.current = null;
                setItensPcpAtualizando(false);
            });
        itensPcpVooRef.current = promessa;
        return promessa;
    }, []);
    // Insere o produto recém-criado (e o espelho PCP, se houver) sem duplicar por `value`, e
    // INVALIDA qualquer recarga em andamento (ela pode ter sido pedida antes do produto existir).
    const adicionarOpcaoItensPcp = useCallback((opcao, opcaoPcp) => {
        itensPcpReqRef.current += 1;
        itensPcpVooRef.current = null;
        setItensPcpAtualizando(false);
        const novas = [opcao, opcaoPcp].filter(o => o && o.value);
        if (novas.length === 0) return;
        setItensPcp(prev => {
            const ja = new Set(prev.map(p => String(p.value)));
            const faltam = novas.filter(o => !ja.has(String(o.value)));
            return faltam.length ? [...prev, ...faltam] : prev;
        });
    }, []);
    // Produto acabou de ser ATIVADO por aqui: a opção na lista passa a vir como ativa já, sem esperar
    // o próximo reload (e invalida recarga em voo — ela pode ter sido pedida antes da ativação).
    const marcarOpcaoAtiva = useCallback((value) => {
        itensPcpReqRef.current += 1;
        itensPcpVooRef.current = null;
        setItensPcpAtualizando(false);
        setItensPcp(prev => prev.map(p => (String(p.value) === String(value) ? { ...p, ativo: true } : p)));
    }, []);
    const itensPcpCtl = useMemo(
        () => ({ recarregar: recarregarItensPcp, adicionar: adicionarOpcaoItensPcp, marcarAtivo: marcarOpcaoAtiva, carregando: itensPcpAtualizando }),
        [recarregarItensPcp, adicionarOpcaoItensPcp, marcarOpcaoAtiva, itensPcpAtualizando]
    );

    const abrirNota = async (nota) => {
        setExpandedId(nota.id);
        setDetalhe(null);
        setLoadingDetalhe(true);
        recarregarItensPcp();
        try {
            const d = await notasEntradaService.detalhe(nota.id);
            setDetalhe(d);
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao carregar a nota');
            setExpandedId(null);
        } finally {
            setLoadingDetalhe(false);
        }
    };

    const fecharNota = () => { setExpandedId(null); setDetalhe(null); };

    // Recarrega a nota ABERTA sem fechá-la. Usado no caminho de ERRO da manifestação:
    // a SEFAZ recusou (422) ou não respondeu (502) e a nota ficou intacta — fechar
    // esconderia a tarja com o motivo, que é justamente o que o usuário precisa ler.
    // (`onChanged` continua fechando; ele é o caminho de SUCESSO.)
    const recarregarNota = useCallback(async () => {
        const id = expandedId;
        if (!id) return;
        try {
            const d = await notasEntradaService.detalhe(id);
            // a nota pode ter sido fechada/trocada durante o await
            setExpandedId(atual => {
                if (atual === id) setDetalhe(d);
                return atual;
            });
        } catch {
            // sem toast: o erro da manifestação já foi mostrado; a tela fica como está
        }
    }, [expandedId]);

    const consultarAgora = async () => {
        setConsultando(true);
        try {
            const res = await notasEntradaService.consultarAgora();
            if (res?.ok === false) {
                // SEFAZ ainda no intervalo de espera — não é erro, só informa quando libera.
                toast(res.motivo || 'A SEFAZ ainda está no intervalo entre consultas.', { icon: '⏳', duration: 6000 });
            } else {
                toast.success('Consulta à SEFAZ solicitada!');
            }
            fetchData();
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao consultar a SEFAZ agora');
        } finally {
            setConsultando(false);
        }
    };

    // Situação (chip) agora vem filtrada do servidor — a lista já chega pronta.
    const notasFiltradas = notas;

    const qtdNovas = statusCaptura?.novas != null
        ? Number(statusCaptura.novas)
        : notas.filter(n => n.status === 'NOVA').length;
    const qtdAguardando = Number(statusCaptura?.aguardandoXml || 0);

    const bloqueadoAte = statusCaptura?.bloqueadoAte ? new Date(statusCaptura.bloqueadoAte) : null;
    const emPausaSefaz = bloqueadoAte && bloqueadoAte.getTime() > Date.now();

    return (
        <div className="max-w-full overflow-x-hidden -mx-4 sm:-mx-6 lg:-mx-8">
            {/* Topbar */}
            <div className="flex items-center justify-between p-3 md:p-6 bg-white border-b border-gray-200">
                <div className="flex items-center gap-2">
                    <div className="bg-indigo-100 p-1.5 md:p-2 rounded-lg">
                        <Inbox className="h-4 w-4 md:h-5 md:w-5 text-indigo-600" />
                    </div>
                    <h1 className="text-base md:text-2xl font-bold text-gray-900">Notas Recebidas</h1>
                </div>
                {podeOperar && (
                    <div className="flex items-center gap-2">
                        <button
                            onClick={() => setImportarAberto(true)}
                            className="px-3 py-1.5 md:px-4 md:py-2 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full text-xs md:text-sm font-medium inline-flex items-center gap-1.5"
                            title="Importar o XML de uma nota que não chegou sozinha, ou lançar manualmente"
                        >
                            <Upload className="h-3.5 w-3.5" />
                            <span className="hidden sm:inline">Importar XML</span>
                            <span className="sm:hidden">Importar</span>
                        </button>
                        <button
                            onClick={consultarAgora}
                            disabled={consultando}
                            className="px-3 py-1.5 md:px-4 md:py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-md text-xs md:text-sm font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                        >
                            <RefreshCw className={`h-3.5 w-3.5 ${consultando ? 'animate-spin' : ''}`} />
                            <span className="hidden sm:inline">{consultando ? 'Consultando…' : 'Consultar agora'}</span>
                            <span className="sm:hidden">{consultando ? '…' : 'Consultar'}</span>
                        </button>
                    </div>
                )}
            </div>

            <div className="p-3 md:p-6 space-y-4">
                {/* Status do robô */}
                <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-3 flex flex-col md:flex-row md:items-center gap-2 md:gap-6 text-sm">
                    <div className="flex items-center gap-2">
                        <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${statusCaptura?.ativa ? 'bg-green-500' : 'bg-gray-400'}`}></span>
                        <span className="text-gray-700">
                            Captura automática{' '}
                            {statusCaptura?.ativa
                                ? <span className="font-semibold text-green-700">ativa</span>
                                : <span className="font-semibold text-gray-500">desligada</span>}
                        </span>
                    </div>
                    <div className="text-gray-500">
                        Última consulta à SEFAZ:{' '}
                        <span className="font-medium text-gray-700">
                            {statusCaptura?.ultimaConsulta ? fmtDataHora(statusCaptura.ultimaConsulta) : 'ainda não realizada'}
                        </span>
                    </div>
                    <div className="text-gray-500">
                        NFS-e (serviços):{' '}
                        <span className="font-medium text-gray-700">
                            {statusNfse == null
                                ? '—'
                                : !statusNfse.ativa
                                    ? 'captura desligada'
                                    : statusNfse.ultimaConsulta
                                        ? `consultada ${fmtDataHora(statusNfse.ultimaConsulta)}`
                                        : 'ainda não consultada'}
                        </span>
                    </div>
                    <div className="text-gray-500">
                        {qtdNovas === 1 ? '1 nota nova aguardando conferência' : `${qtdNovas} notas novas aguardando conferência`}
                        {qtdAguardando > 0 ? ` · ${qtdAguardando} aguardando XML completo` : ''}
                    </div>
                    {statusCaptura?.proximaConsultaEm && !emPausaSefaz && new Date(statusCaptura.proximaConsultaEm) > new Date() && (
                        <div className="text-gray-500">
                            Próxima consulta automática:{' '}
                            <span className="font-medium text-gray-700">{fmtHora(statusCaptura.proximaConsultaEm)}</span>
                        </div>
                    )}
                </div>

                {/* Pausa pedida pela SEFAZ */}
                {emPausaSefaz && (
                    <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm text-amber-800">
                        <span className="font-semibold">SEFAZ pediu pausa nas consultas</span> — o sistema retoma sozinho às{' '}
                        <span className="font-semibold">{fmtHora(statusCaptura.bloqueadoAte)}</span>
                        {toYMD(statusCaptura.bloqueadoAte) !== hojeYMD() ? ` de ${fmtData(statusCaptura.bloqueadoAte)}` : ''}.
                    </div>
                )}

                {/* Busca (vale para todas as abas — consulta o servidor) */}
                <div className="relative md:max-w-md">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
                    <input
                        type="text"
                        value={busca}
                        onChange={e => setBusca(e.target.value)}
                        placeholder="Buscar fornecedor, CNPJ, produto ou nº da nota…"
                        className="w-full bg-white border border-gray-300 rounded-full pl-9 pr-9 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                    />
                    {busca && (
                        <button
                            onClick={() => setBusca('')}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1.5 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100"
                            title="Limpar busca"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    )}
                </div>

                {/* Filtros: tipo de nota + período de emissão */}
                <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-3 md:p-4 flex flex-col md:flex-row md:items-end gap-3 md:gap-6">
                    <div>
                        <div className="text-[11px] font-bold uppercase tracking-widest text-gray-500 mb-1.5">Tipo de nota</div>
                        <div className="inline-flex bg-gray-100 rounded-full p-0.5 gap-0.5">
                            {TIPOS_NOTA.map(t => (
                                <button
                                    key={t.key}
                                    onClick={() => { setTipoNota(t.key); fecharNota(); }}
                                    className={`px-3 py-1.5 min-h-[36px] rounded-full text-xs font-semibold transition-colors ${
                                        tipoNota === t.key ? 'bg-white text-primaryDark shadow-sm' : 'text-gray-600 hover:text-gray-800'
                                    }`}
                                >
                                    {t.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div>
                        <div className="text-[11px] font-bold uppercase tracking-widest text-gray-500 mb-1.5">Período de emissão</div>
                        <FiltroPeriodo periodo={periodo} controle={periodoCtl} className="w-full md:w-auto" />
                    </div>

                    {filtrosAtivos && (
                        <button
                            onClick={limparFiltros}
                            className="text-xs text-gray-500 hover:text-gray-700 underline self-start md:self-end md:ml-auto"
                        >
                            limpar filtros
                        </button>
                    )}
                </div>

                {/* Chips de situação */}
                <div className="flex gap-2 overflow-x-auto hide-scrollbar">
                    {CHIPS.map(c => (
                        <button
                            key={c.key}
                            onClick={() => { setChip(c.key); fecharNota(); }}
                            className={`shrink-0 px-3 py-1.5 min-h-[36px] rounded-full text-xs transition-colors ${
                                chip === c.key
                                    ? 'bg-primary text-white font-semibold'
                                    : 'bg-white border border-gray-300 text-gray-700 font-medium hover:bg-gray-50'
                            }`}
                        >
                            {c.label(c.key === 'NOVAS' ? qtdNovas : null)}
                        </button>
                    ))}
                </div>

                {loading && (
                    <div className="text-center text-gray-400 text-sm py-2 flex items-center justify-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin" /> Carregando…
                    </div>
                )}

                {/* Lista de notas */}
                <div className="space-y-3">
                    {notasFiltradas.length === 0 && !loading && (
                        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-6 text-center text-sm text-gray-400">
                            {buscaAplicada
                                ? <>Nenhuma nota encontrada para <span className="font-semibold text-gray-500">"{buscaAplicada}"</span> nesta aba.</>
                                : <>Nenhuma nota {chip === 'NOVAS' ? 'nova' : 'encontrada'} por aqui.</>}
                        </div>
                    )}

                    {notasFiltradas.map(nota => (
                        expandedId === nota.id ? (
                            <div key={nota.id} className="bg-white rounded-xl border-2 border-primary shadow-sm overflow-hidden">
                                {loadingDetalhe || !detalhe ? (
                                    <div className="p-6 text-center text-sm text-gray-400 flex items-center justify-center gap-2">
                                        <Loader2 className="h-4 w-4 animate-spin" /> Carregando nota…
                                    </div>
                                ) : (
                                    <NotaExpandida
                                        nota={detalhe}
                                        podeOperar={podeOperar}
                                        itensPcp={itensPcp}
                                        itensPcpCtl={itensPcpCtl}
                                        categorias={categorias}
                                        categoriasErro={categoriasErro}
                                        onClose={fecharNota}
                                        onChanged={() => { fecharNota(); fetchData(); }}
                                        onRecarregar={recarregarNota}
                                    />
                                )}
                            </div>
                        ) : (
                            <NotaCard
                                key={nota.id}
                                nota={nota}
                                podeOperar={podeOperar}
                                onAbrir={() => abrirNota(nota)}
                            />
                        )
                    ))}

                    {/* Carregar mais (paginação no servidor) */}
                    {!loading && notasFiltradas.length > 0 && (
                        <div className="flex flex-col items-center gap-2 pt-1">
                            <span className="text-[11px] text-gray-400">Mostrando {notasFiltradas.length} de {total}</span>
                            {notasFiltradas.length < total && (
                                <button
                                    onClick={carregarMais}
                                    disabled={loadingMais}
                                    className="w-full sm:w-auto px-6 py-2.5 rounded-full border border-gray-300 text-sm text-gray-600 font-semibold hover:bg-gray-50 inline-flex items-center justify-center gap-2 disabled:opacity-60"
                                >
                                    {loadingMais && <Loader2 className="h-4 w-4 animate-spin" />}
                                    Carregar mais {Math.min(TAM_PAGINA, total - notasFiltradas.length)}
                                </button>
                            )}
                        </div>
                    )}
                </div>

                {/* Banner da memorização de vínculos */}
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 text-sm text-blue-900">
                    <span className="font-semibold">Vínculos memorizados:</span>{' '}
                    o vínculo e a conversão ficam <span className="font-semibold">salvos por fornecedor + código do produto na nota</span> (e código de barras, quando houver). Na próxima nota deste fornecedor, tudo já entra preenchido — mesmo que o trigo venha de 3 empresas diferentes, aqui vira sempre o nosso "Farinha de trigo (kg)".
                </div>
            </div>

            {importarAberto && podeOperar && (
                <ImportarXmlModal
                    onClose={() => setImportarAberto(false)}
                    onChanged={() => fetchData()}
                />
            )}
        </div>
    );
};

// ═══════════════════════════════════════════════════════════
// CARD RESUMIDO DA NOTA
// ═══════════════════════════════════════════════════════════
const NotaCard = ({ nota, podeOperar, onAbrir }) => {
    const aguardandoXml = nota.status === 'AGUARDANDO_XML';
    const conferivel = nota.status === 'NOVA' && podeOperar;
    const finalizada = nota.status === 'CONFERIDA' || nota.status === 'IGNORADA' || nota.status === 'VINCULADA' || nota.status === 'ENTRADA_REGISTRADA' || nota.status === 'RECUSADA';

    return (
        <div className={`bg-white rounded-xl border border-gray-200 shadow-sm p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-2 ${finalizada ? 'opacity-75' : ''}`}>
            <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-gray-900 truncate">{nota.fornecedorNome || 'Fornecedor não identificado'}</span>
                    <BadgeStatusNota nota={nota} />
                    <SeloManifestacaoRecusa nota={nota} />
                    <SeloManifestacaoConfirmada nota={nota} />
                    <span className={`px-2 py-1 text-xs font-semibold rounded-full whitespace-nowrap ${
                        String(nota.tipo || '').toUpperCase().includes('NFS') ? 'bg-purple-100 text-purple-700' : 'bg-gray-100 text-gray-700'
                    }`}>
                        {tipoNotaLabel(nota.tipo)}{nota.numero ? ` ${nota.numero}` : ''}
                    </span>
                    {ehNotaManual(nota) && (
                        <span className="px-2 py-1 text-xs font-semibold rounded-full bg-amber-100 text-amber-700 whitespace-nowrap">lançada manual</span>
                    )}
                </div>
                <div className="flex items-center gap-2 flex-wrap mt-1.5">
                    <span className="inline-flex items-center gap-1 bg-mint text-primaryDark rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap">
                        <Calendar className="h-3 w-3" /> Emitida {fmtData(nota.emissao)}
                    </span>
                    {nota.fornecedorCnpj && <span className="text-xs text-gray-500">CNPJ {fmtCnpj(nota.fornecedorCnpj)}</span>}
                    {nota.status === 'CONFERIDA' && nota.contaPagarId && <span className="text-xs text-gray-500">· despesa gerada em Contas a Pagar</span>}
                    {nota.status === 'VINCULADA' && <span className="text-xs text-gray-500">· anexada a despesa já lançada</span>}
                    {nota.status === 'ENTRADA_REGISTRADA' && <span className="text-xs text-gray-500">· entrada sem pagamento (não gerou despesa)</span>}
                </div>
            </div>
            <div className="flex items-center justify-between md:justify-end gap-4 shrink-0">
                <span className="font-bold text-gray-900">R$ {fmt(nota.valorTotal)}</span>
                {!aguardandoXml && (
                    <button
                        onClick={onAbrir}
                        className="px-3 py-2 min-h-[44px] md:min-h-0 md:py-1.5 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-md font-medium text-xs"
                    >
                        {conferivel ? 'Conferir' : 'Detalhes'}
                    </button>
                )}
            </div>
        </div>
    );
};

// ═══════════════════════════════════════════════════════════
// MODAL — IMPORTAR XML  /  LANÇAR NOTA MANUALMENTE
// ═══════════════════════════════════════════════════════════
const ImportarXmlModal = ({ onClose, onChanged }) => {
    const [modo, setModo] = useState('xml'); // 'xml' | 'chave' | 'manual'
    const [enviando, setEnviando] = useState(false);
    const [resultados, setResultados] = useState([]);
    const [dragOver, setDragOver] = useState(false);
    const inputRef = useRef(null);
    const [chave, setChave] = useState(''); // busca pela chave de acesso (44 dígitos)

    // Lançamento manual
    const [mTipo, setMTipo] = useState('NFSE');
    const [mNome, setMNome] = useState('');
    const [mCnpj, setMCnpj] = useState('');
    const [mNumero, setMNumero] = useState('');
    const [mEmissao, setMEmissao] = useState(hojeYMD());
    const [mValor, setMValor] = useState('');

    const pill = (on) => `px-3 py-1.5 rounded-full text-xs font-semibold transition-colors ${on ? 'bg-white text-primaryDark shadow-sm' : 'text-gray-600 hover:text-gray-800'}`;
    const inputCls = 'w-full mt-1 border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none';

    const processarArquivos = async (files) => {
        const lista = Array.from(files || []).filter(f => /\.xml$/i.test(f.name) || String(f.type).includes('xml'));
        if (lista.length === 0) { toast.error('Selecione arquivo(s) .xml'); return; }
        setEnviando(true);
        const res = [];
        let algumOk = false;
        for (const f of lista) {
            try {
                const texto = await f.text();
                const r = await notasEntradaService.importarXml(texto);
                algumOk = true;
                res.push({
                    nome: f.name, ok: true,
                    msg: r.jaExistia
                        ? `já estava na lista (${STATUS_NOTA[r.statusAnterior]?.label || r.statusAnterior || 'existente'}) — XML atualizado`
                        : `importada: ${r.nota?.fornecedorNome || 'nota'} · ${tipoNotaLabel(r.nota?.tipo)}${r.nota?.numero ? ' ' + r.nota.numero : ''}`
                });
            } catch (e) {
                res.push({ nome: f.name, ok: false, msg: e.response?.data?.error || 'não foi possível importar' });
            }
        }
        setResultados(res);
        setEnviando(false);
        if (inputRef.current) inputRef.current.value = ''; // permite reescolher o mesmo arquivo
        if (algumOk) { toast.success('Nota(s) importada(s)!'); onChanged(); } // recarrega a lista; modal fica aberto p/ ver o resultado
    };

    const soDigitosChave = String(chave).replace(/\D/g, '');
    const buscarChave = async () => {
        if (soDigitosChave.length !== 44) { toast.error('A chave de acesso precisa ter 44 dígitos.'); return; }
        setEnviando(true);
        setResultados([]);
        try {
            const r = await notasEntradaService.buscarPorChave(soDigitosChave);
            // SEFAZ no intervalo de espera → oferece agendar (busca sozinho ao liberar).
            if (r.ok === false && r.emEspera) {
                setResultados([{ emEspera: true, proximaConsultaEm: r.proximaConsultaEm, msg: r.motivo }]);
                return;
            }
            onChanged(); // recarrega a lista
            const nome = r.nota?.fornecedorNome || 'nota';
            const num = r.nota?.numero ? ' ' + r.nota.numero : '';
            setResultados([{
                ok: true,
                nome: `NF-e${num}`,
                msg: r.aguardandoXml
                    ? `encontrada: ${nome}. Já aparece na lista; o XML completo (itens/parcelas) chega na próxima consulta — clique em "Consultar agora" daqui a pouco.`
                    : `${r.jaExistia ? 'já estava na lista' : 'importada'}: ${nome} — pronta para conferir.`
            }]);
            toast.success('Nota encontrada na SEFAZ!');
        } catch (e) {
            setResultados([{ ok: false, nome: 'Busca', msg: e.response?.data?.error || 'não foi possível buscar a nota' }]);
        } finally {
            setEnviando(false);
        }
    };

    const agendarChave = async () => {
        setEnviando(true);
        try {
            const r = await notasEntradaService.agendarBuscaChave(soDigitosChave);
            if (r.jaExistia) { toast.success('Essa nota já está na lista!'); onChanged(); onClose(); return; }
            const quando = r.proximaConsultaEm ? fmtDataHora(r.proximaConsultaEm) : 'em breve';
            toast.success(`Agendado! A nota aparece sozinha assim que a SEFAZ liberar (${quando}).`, { duration: 8000 });
            setResultados([{ ok: true, nome: 'Agendado ✓', msg: `vou buscar sozinho por volta de ${quando} — a nota aparece na lista automaticamente, sem você precisar voltar aqui.` }]);
        } catch (e) {
            toast.error(e.response?.data?.error || 'Não foi possível agendar a busca.');
        } finally {
            setEnviando(false);
        }
    };

    const enviarManual = async () => {
        if (!mNome.trim()) { toast.error('Informe o nome do fornecedor.'); return; }
        const valorNum = parseNum(mValor);
        if (valorNum <= 0) { toast.error('Informe o valor total da nota (maior que zero).'); return; }
        if (!mEmissao) { toast.error('Informe a data de emissão.'); return; }
        setEnviando(true);
        try {
            await notasEntradaService.lancarManual({
                tipo: mTipo,
                fornecedorNome: mNome.trim(),
                fornecedorCnpj: normalizarDoc(mCnpj) || undefined,
                numero: mNumero.trim() || undefined,
                emissao: mEmissao,
                valorTotal: valorNum
            });
            toast.success('Nota lançada! Já aparece na lista para conferir.');
            onChanged();
            onClose();
        } catch (e) {
            toast.error(e.response?.data?.error || 'Não foi possível lançar a nota.');
        } finally {
            setEnviando(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-3 md:p-4" onClick={onClose}>
            <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
                {/* Cabeçalho */}
                <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100 sticky top-0 bg-white rounded-t-2xl">
                    <div className="flex items-center gap-2">
                        <div className="bg-mint p-2 rounded-lg"><Upload className="h-5 w-5 text-primaryDark" /></div>
                        <h2 className="text-lg font-bold text-gray-900">Importar nota</h2>
                    </div>
                    <button onClick={onClose} className="p-1.5 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100"><X className="h-5 w-5" /></button>
                </div>

                {/* Alternador de modo */}
                <div className="px-5 pt-4">
                    <div className="flex flex-wrap bg-gray-100 rounded-2xl p-0.5 gap-0.5">
                        <button onClick={() => setModo('xml')} className={pill(modo === 'xml')}>Tenho o XML</button>
                        <button onClick={() => setModo('chave')} className={pill(modo === 'chave')}>Buscar pela chave</button>
                        <button onClick={() => setModo('manual')} className={pill(modo === 'manual')}>Lançar manualmente</button>
                    </div>
                </div>

                <div className="p-5">
                    {modo === 'xml' && (
                        <>
                            <p className="text-sm text-gray-600 mb-3">
                                Anexe o arquivo <b>.xml</b> da nota (NF-e ou NFS-e). Serve para notas que não chegaram sozinhas na captura automática.
                            </p>
                            <label
                                onDragOver={e => { e.preventDefault(); setDragOver(true); }}
                                onDragLeave={() => setDragOver(false)}
                                onDrop={e => { e.preventDefault(); setDragOver(false); processarArquivos(e.dataTransfer.files); }}
                                className={`block border-2 border-dashed rounded-xl p-6 text-center cursor-pointer transition-colors ${dragOver ? 'border-primary bg-mint/30' : 'border-gray-300 bg-gray-50 hover:border-primary hover:bg-mint/20'}`}
                            >
                                <input
                                    ref={inputRef}
                                    type="file"
                                    accept=".xml,text/xml,application/xml"
                                    multiple
                                    className="hidden"
                                    onChange={e => processarArquivos(e.target.files)}
                                />
                                <UploadCloud className="h-9 w-9 text-gray-400 mx-auto mb-2" />
                                <div className="text-sm font-semibold text-gray-700">Arraste o XML aqui ou clique para escolher</div>
                                <div className="text-xs text-gray-400 mt-0.5">pode selecionar vários arquivos .xml</div>
                            </label>

                            {enviando && (
                                <div className="mt-3 text-sm text-gray-500 flex items-center gap-2">
                                    <Loader2 className="h-4 w-4 animate-spin" /> Importando…
                                </div>
                            )}

                            {resultados.length > 0 && (
                                <div className="mt-4 space-y-1.5">
                                    {resultados.map((r, i) => (
                                        <div key={i} className={`text-xs rounded-lg px-3 py-2 border ${r.ok ? 'bg-green-50 border-green-200 text-green-800' : 'bg-red-50 border-red-200 text-red-700'}`}>
                                            <span className="font-semibold break-all">{r.nome}</span> — {r.msg}
                                        </div>
                                    ))}
                                </div>
                            )}

                            <div className="mt-4 bg-blue-50 border border-blue-200 rounded-lg p-3 text-xs text-blue-900 leading-relaxed">
                                <b>Onde consigo o XML?</b> No e-mail que o fornecedor manda com a nota, ou no site da prefeitura (NFS-e). A nota entra como <b>"Nova"</b>, pronta para conferir. Se já existir, o sistema não duplica.
                            </div>
                        </>
                    )}

                    {modo === 'chave' && (
                        <>
                            <p className="text-sm text-gray-600 mb-3">
                                Não tem o arquivo? Cole a <b>chave de acesso</b> (44 dígitos) da <b>NF-e</b> e o sistema busca a nota direto na SEFAZ.
                            </p>
                            <label className="text-xs font-medium text-gray-500">Chave de acesso (44 dígitos)</label>
                            <input
                                value={chave}
                                onChange={e => setChave(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter' && !enviando) buscarChave(); }}
                                placeholder="0000 0000 0000 0000 0000 0000 0000 0000 0000 0000 0000"
                                inputMode="numeric"
                                className="w-full mt-1 border border-gray-300 rounded px-3 py-2 text-sm font-mono tracking-tight focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                            />
                            <div className={`mt-1 text-xs ${soDigitosChave.length === 44 ? 'text-green-600' : 'text-gray-400'}`}>
                                {soDigitosChave.length}/44 dígitos
                            </div>

                            <button
                                onClick={buscarChave}
                                disabled={enviando || soDigitosChave.length !== 44}
                                className="mt-3 w-full px-4 py-2.5 bg-primary hover:bg-primaryDark text-white rounded-full text-sm font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                            >
                                {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />} Buscar na SEFAZ
                            </button>

                            {resultados.length > 0 && (
                                <div className="mt-4 space-y-2">
                                    {resultados.map((r, i) => (
                                        r.emEspera ? (
                                            <div key={i} className="rounded-lg px-3 py-3 border bg-amber-50 border-amber-200 text-amber-800 text-xs">
                                                <div className="font-semibold mb-1">⏳ A SEFAZ está no intervalo entre consultas</div>
                                                <div className="mb-2">{r.msg}</div>
                                                <button
                                                    onClick={agendarChave}
                                                    disabled={enviando}
                                                    className="px-3 py-2 bg-primary hover:bg-primaryDark text-white rounded-full text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                                                >
                                                    {enviando ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Clock className="h-3.5 w-3.5" />} Agendar — buscar sozinho ao liberar
                                                </button>
                                            </div>
                                        ) : (
                                            <div key={i} className={`text-xs rounded-lg px-3 py-2 border ${r.ok ? 'bg-green-50 border-green-200 text-green-800' : 'bg-red-50 border-red-200 text-red-700'}`}>
                                                <span className="font-semibold">{r.nome}</span> — {r.msg}
                                            </div>
                                        )
                                    ))}
                                </div>
                            )}

                            <div className="mt-4 bg-blue-50 border border-blue-200 rounded-lg p-3 text-xs text-blue-900 leading-relaxed">
                                A chave está na <b>DANFE</b>, no <b>boleto</b> ou no <b>e-mail</b> da nota (44 números seguidos). Vale só para <b>NF-e</b> em que a sua empresa é a <b>destinatária</b>. Para NFS-e, use "Tenho o XML" ou "Lançar manualmente".
                            </div>
                        </>
                    )}

                    {modo === 'manual' && (
                        <>
                            <p className="text-sm text-gray-600 mb-3">
                                Não tem o XML (ex.: NFS-e de prefeitura que não vem sozinha)? Lance os dados da nota — ela entra como <b>"Nova"</b> para conferir e gerar a despesa.
                            </p>
                            <div className="space-y-3">
                                <div>
                                    <label className="text-xs font-medium text-gray-500">Tipo</label>
                                    <SelectBusca value={mTipo} onChange={e => setMTipo(e.target.value)} className="w-full mt-1">
                                        <option value="NFSE">NFS-e (serviço)</option>
                                        <option value="NFE">NF-e (produto)</option>
                                    </SelectBusca>
                                </div>
                                <div>
                                    <label className="text-xs font-medium text-gray-500">Fornecedor *</label>
                                    <input value={mNome} onChange={e => setMNome(e.target.value)} placeholder="Nome do fornecedor" className={inputCls} />
                                </div>
                                <div className="grid grid-cols-2 gap-3">
                                    <div>
                                        <label className="text-xs font-medium text-gray-500">CNPJ (opcional)</label>
                                        <input value={mCnpj} onChange={e => setMCnpj(mascaraDoc(e.target.value))} placeholder="CNPJ do fornecedor" autoCapitalize="characters" className={inputCls} />
                                    </div>
                                    <div>
                                        <label className="text-xs font-medium text-gray-500">Nº da nota</label>
                                        <input value={mNumero} onChange={e => setMNumero(e.target.value)} placeholder="Ex.: 57454" className={inputCls} />
                                    </div>
                                </div>
                                <div className="grid grid-cols-2 gap-3">
                                    <div>
                                        <label className="text-xs font-medium text-gray-500">Emissão *</label>
                                        <input type="date" value={mEmissao} onChange={e => setMEmissao(e.target.value)} className={inputCls} />
                                    </div>
                                    <div>
                                        <label className="text-xs font-medium text-gray-500">Valor total *</label>
                                        <div className="mt-1 flex items-center gap-1">
                                            <span className="text-sm text-gray-500">R$</span>
                                            <input value={mValor} onChange={e => setMValor(e.target.value)} placeholder="0,00" inputMode="decimal" className="w-full border border-gray-300 rounded px-3 py-2 text-sm text-right focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none" />
                                        </div>
                                    </div>
                                </div>
                            </div>
                            <div className="mt-5 flex justify-end gap-2">
                                <button onClick={onClose} className="px-4 py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full text-sm font-medium">Cancelar</button>
                                <button
                                    onClick={enviarManual}
                                    disabled={enviando}
                                    className="px-4 py-2 bg-primary hover:bg-primaryDark text-white rounded-full text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                                >
                                    {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <FilePlus className="h-4 w-4" />} Lançar nota
                                </button>
                            </div>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
};

// ═══════════════════════════════════════════════════════════
// NOTA EXPANDIDA (conferência editável ou detalhes)
// ═══════════════════════════════════════════════════════════
const NotaExpandida = ({ nota, podeOperar, itensPcp, itensPcpCtl, categorias, categoriasErro, onClose, onChanged, onRecarregar }) => {
    const emConferencia = nota.status === 'NOVA' && podeOperar;

    return (
        <>
            {/* Cabeçalho da nota */}
            <div className="px-4 md:px-5 py-3.5 border-b border-gray-100 flex flex-col md:flex-row md:items-center md:justify-between gap-2">
                <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-gray-900">{nota.fornecedorNome || 'Fornecedor não identificado'}</span>
                        <BadgeStatusNota nota={nota} />
                        <SeloManifestacaoRecusa nota={nota} />
                        <SeloManifestacaoConfirmada nota={nota} />
                        <span className="px-2 py-1 text-xs font-semibold rounded-full bg-gray-100 text-gray-700 whitespace-nowrap">
                            {tipoNotaLabel(nota.tipo)}{nota.numero ? ` ${nota.numero}` : ''}
                        </span>
                    </div>
                    <div className="text-xs text-gray-500 mt-1">
                        Emitida em {fmtData(nota.emissao)}
                        {nota.fornecedorCnpj ? ` · CNPJ ${fmtCnpj(nota.fornecedorCnpj)}` : ''}
                        {fimChave(nota.chave) ? ` · Chave ${fimChave(nota.chave)}` : ''}
                    </div>
                </div>
                <div className="flex items-start justify-between md:justify-end gap-3 shrink-0">
                    <div className="text-left md:text-right">
                        <div className="text-xs text-gray-500">Valor da nota</div>
                        <div className="text-xl font-bold text-gray-900">R$ {fmt(nota.valorTotal)}</div>
                    </div>
                    <button onClick={onClose} title="Fechar" className="p-1.5 text-gray-400 hover:text-gray-600 rounded hover:bg-gray-100">
                        <X className="h-5 w-5" />
                    </button>
                </div>
            </div>

            {emConferencia ? (
                <ConferenciaNota
                    nota={nota}
                    itensPcp={itensPcp}
                    itensPcpCtl={itensPcpCtl}
                    categorias={categorias}
                    categoriasErro={categoriasErro}
                    onChanged={onChanged}
                    onRecarregar={onRecarregar}
                />
            ) : (
                <DetalheNota nota={nota} podeOperar={podeOperar} itensPcp={itensPcp} itensPcpCtl={itensPcpCtl} onChanged={onChanged} onRecarregar={onRecarregar} />
            )}

            {/* NF-e de devolução ao fornecedor — UMA vez só, fora dos dois blocos acima, para
                aparecer tanto na conferência quanto no detalhe. O componente decide se desenha. */}
            <DevolucaoFornecedor key={nota.id} nota={nota} />
        </>
    );
};

// ── Bloco "Observações da nota" (infCpl) — só quando houver ──
const ObservacoesNota = ({ observacoes }) => {
    const txt = String(observacoes || '').trim();
    if (!txt) return null;
    return (
        <div className="bg-gray-50 border border-gray-200 rounded-lg p-3">
            <div className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-1.5">Observações da nota</div>
            <div className="text-sm text-gray-600 whitespace-pre-wrap break-words">{txt}</div>
        </div>
    );
};

// ── Botão "Imprimir DANFE / DANFSE" (busca o HTML autenticado e imprime na própria página) ──
const BotaoImprimirDanfe = ({ id, rotulo = 'Imprimir DANFE' }) => {
    const [carregando, setCarregando] = useState(false);
    const imprimir = async () => {
        setCarregando(true);
        try {
            const html = await notasEntradaService.danfe(id);
            imprimirHtml(String(html || ''));
        } catch (e) {
            if (e.response?.status === 404) {
                toast.error('XML da nota ainda não disponível.');
            } else {
                toast.error(e.response?.data?.error || 'Não foi possível gerar a impressão da nota.');
            }
        } finally {
            setCarregando(false);
        }
    };
    return (
        <button
            onClick={imprimir}
            disabled={carregando}
            className="w-full md:w-auto px-4 py-3 md:py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-md font-medium text-sm inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
        >
            {carregando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />} {rotulo}
        </button>
    );
};

// Select de categoria de custo (lista do CA + texto livre como fallback se a API falhar)
// O combobox de busca reutilizável do projeto fica em components/ComboBusca.jsx.

// Busca de produto — combobox genérico com opções UNIFICADAS (Produto do catálogo + Item PCP).
// `itens`: [{ value:'PROD:<id>'|'PCP:<id>', nome, unidade, sub }]. O valor selecionado é a string `value`.
// A opção é um insumo do PCP? Ordem de confiança: marcador de tipo do backend
// ('PRODUTO' | 'ITEM_PCP') → rótulo `grupo` → prefixo do `value`. O último ramo é
// rede de segurança, não o caminho normal — não remover.
const ehInsumoPcp = (p) => {
    const t = String(p?.tipo || '').toUpperCase();
    if (t === 'ITEM_PCP' || t === 'PCP' || t === 'INSUMO') return true;
    if (t === 'PRODUTO' || t === 'PROD') return false;
    const g = String(p?.grupo || '').trim();
    if (g) return /insumo|pcp/i.test(g);
    return String(p?.value || '').startsWith('PCP:');
};

// Rótulo do cabeçalho de grupo: o backend já manda pronto em `grupo`
// ('Produtos' / 'Insumos (PCP)'); só montamos um se ele faltar.
const grupoDaOpcao = (p) => {
    // Rótulo claro para não confundir insumo do PCP (subproduto/espelho) com produto de
    // verdade — mesmo quando o backend já manda um `grupo` mais curto.
    if (ehInsumoPcp(p)) return 'Insumo do PCP (subproduto/espelho)';
    const g = String(p?.grupo || '').trim();
    return g || 'Produtos';
};

const ComboProduto = ({ value, itens, onSelect, onCriarNovo, invalido, onAbrir, carregando }) => {
    const options = useMemo(() => {
        const mapeadas = itens.map(p => ({
            value: p.value,
            label: `${p.nome}${p.unidade ? ` (${p.unidade})` : ''}`,
            sub: p.sub || (p.tipo && tipoItemLabel(p.tipo) !== p.tipo ? tipoItemLabel(p.tipo) : ''),
            grupo: grupoDaOpcao(p),
            insumo: ehInsumoPcp(p),
            desativado: p.ativo === false // só PRODUTO traz `ativo`; insumo do PCP (sem o campo) = ativo
        }));
        // Produtos primeiro, insumos do PCP depois — o ComboBusca desenha o cabeçalho de
        // cada grupo. O sort é estável, então a ordem alfabética do backend é preservada
        // dentro de cada grupo.
        return mapeadas.sort((a, b) => (a.insumo ? 1 : 0) - (b.insumo ? 1 : 0));
    }, [itens]);
    return (
        <ComboBusca
            className="mt-1"
            value={value}
            options={options}
            onChange={(v) => onSelect(v)}
            placeholder="Buscar produto…"
            buscaPlaceholder="Digite: espetinho, óleo, caixa…"
            vazioTexto="Nenhum produto encontrado."
            invalido={invalido}
            onAbrir={onAbrir}
            carregando={carregando}
            extraAction={{ label: '+ Criar produto novo…', onClick: onCriarNovo }}
        />
    );
};

// ─── Escolha de produto JÁ existente (combo "Nosso produto" e "usar existente") ───────────────────────
// Duas regras num lugar só (vale na Conferência e no painel Corrigir/Lançar entrada):
//  1) Produto DESATIVADO não vincula direto: quem tem Produtos → editar confirma "Ativar e usar"; quem não
//     tem recebe o aviso para pedir a quem pode. (Permissão é OBJETO — `hasPermission('produtos','edit')`,
//     igual ao backend `exigeEdicaoProdutos`; `perms.produtos` sozinho é sempre verdadeiro.)
//  2) FATOR DE CONVERSÃO nunca é herdado: trocou de produto e a unidade da nota difere da do produto →
//     pergunta "1 {unidade da nota} = ? {unidade do produto}" na hora. Unidades iguais → fator 1 sem perguntar.
// `aplicar(idx, opcao, fator)`: `fator == null` = só trocar o vínculo (manter o que já está na coluna Conversão).
// `lembrado(idx)`: vínculo lembrado pelo backend (de-para fornecedor+código) — só pré-preenche o campo.
// Servidor recusou vincular a produto DESATIVADO (400 PRODUTO_INATIVO) — ex.: ativado/desativado por outra
// pessoa depois que a lista foi carregada. Mensagem clara; a lista é recarregada pelo combo ao abrir.
// Devolve o Set de itemId (itens da nota) que o servidor recusou — quem chama destaca as linhas e rola até a 1ª.
const avisarProdutoInativo = (dados) => {
    toast.error(
        dados?.error || 'Um dos produtos escolhidos está desativado. Ative-o em Produtos (ou escolha outro) e tente de novo.',
        { duration: 9000, id: 'produto-inativo' }
    );
    const lista = Array.isArray(dados?.itensPendentes) ? dados.itensPendentes : [];
    return new Set(lista.map(p => p?.id).filter(Boolean));
};

// Unidades equivalentes por apelido (caixa/acento/ponto não importam): "UN" = "UND" = "UNID." = "Unidade".
// Só apelidos óbvios da MESMA grandeza — CX×UN, PC×UN, PCT×PC, LT×L, M²×M continuam diferentes (perguntam o fator).
const GRUPOS_UNIDADE = [
    ['UN', 'UND', 'UNID', 'UNIDADE', 'UNIDADES', 'UNIT', 'UNT'],
    ['KG', 'QUILO', 'QUILOS', 'QUILOGRAMA', 'QUILOGRAMAS'],
    ['G', 'GR', 'GRAMA', 'GRAMAS'],
    ['L', 'LITRO', 'LITROS'], // LT/LTS ficam de fora de propósito: em NF-e de alimento LT costuma ser "lata"
    ['ML', 'MILILITRO', 'MILILITROS'],
    ['M', 'MT', 'MTS', 'METRO', 'METROS'],
    ['CX', 'CAIXA', 'CAIXAS'],
    ['PC', 'PCA', 'PECA', 'PECAS'],
    ['PCT', 'PACOTE', 'PACOTES', 'PCTE']
];
const normalizarUnidade = (u) => {
    // ² e ³ viram 2 e 3 ANTES de limpar: M² e M³ são unidades DIFERENTES de M (e entre si)
    const x = String(u ?? '').replace(/²/g, '2').replace(/³/g, '3')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!x) return '';
    const idx = GRUPOS_UNIDADE.findIndex(g => g.includes(x));
    return idx >= 0 ? `#${idx}` : x;
};
const mesmaUnidade = (a, b) => {
    const x = normalizarUnidade(a);
    const y = normalizarUnidade(b);
    return !!x && !!y && x === y;
};

// ── Produto desativado × "já gravado nesta nota" (o SERVIDOR é a fonte da verdade) ──
// GET /notas-entrada/:id devolve `produtosJaGravadosIds` = ids de Produto que ele já considera gravados nesta
// nota (mesma regra da trava 400 PRODUTO_INATIVO). Produto desativado nessa lista é vínculo VÁLIDO (nota
// antiga, produto desativado depois): reconferir/corrigir mantendo o mesmo produto passa. Vincular um
// desativado NOVO continua exigindo ativar (com permissão) ou escolher outro. Campo ausente = lista vazia.
const gravadosDaNota = (nota) => new Set((Array.isArray(nota?.produtosJaGravadosIds) ? nota.produtosJaGravadosIds : []).map(String));
const idProdutoDaOpcao = (o) => {
    const m = /^PROD:(.+)$/.exec(String(o?.value ?? ''));
    return m ? m[1] : (o?.id != null && o?.tipo === 'PRODUTO' ? String(o.id) : null);
};
const inativoBloqueante = (opcao, gravados) => opcao?.ativo === false && !(gravados && gravados.has(idProdutoDaOpcao(opcao)));

const useEscolhaProduto = ({ itensPcp, ctl, aplicar, lembrado, gravados }) => {
    const { hasPermission } = useAuth();
    const podeEditarProdutos = hasPermission('produtos', 'edit');
    // { etapa: 'ativar'|'bloqueio'|'fator', idx, itemNota, opcao, atualValue, ativarAntes?, aviso? }
    // `ativarAntes` = o usuário já aceitou ativar, mas o PATCH SÓ sai ao concluir (nada muda no banco antes).
    const [pedido, setPedido] = useState(null);
    const [fatorTxt, setFatorTxt] = useState('');
    const [ativando, setAtivando] = useState(false);
    const ativandoRef = useRef(false);

    // Último passo: (se foi aceito) ativa o produto, vincula e só então avisa. Falha ao ativar = NÃO vincula
    // e o diálogo continua aberto. Trava de reentrância contra clique duplo.
    const efetivar = async (p, opcao, fator) => {
        if (ativandoRef.current) return;
        let opcaoFinal = opcao;
        if (p.ativarAntes) {
            ativandoRef.current = true;
            setAtivando(true);
            try {
                await produtoService.alterarStatus(opcao.id, true);
                ctl?.marcarAtivo?.(opcao.value); // a lista local já passa a vir como ativa
                toast.success(`Produto "${opcao.nome}" ativado`);
                opcaoFinal = { ...opcao, ativo: true };
            } catch (e) {
                toast.error(e?.response?.data?.error || 'Não consegui ativar o produto. Tente de novo.');
                return;
            } finally {
                ativandoRef.current = false;
                setAtivando(false);
            }
        }
        aplicar(p.idx, opcaoFinal, fator);
        setPedido(null);
        if (p.aviso) toast.success(p.aviso); // só agora o vínculo foi de fato feito
    };

    // Já escolhido o produto: decide entre vincular direto ou perguntar o fator.
    const seguir = (p, opcao) => {
        if (String(opcao.value) === String(p.atualValue)) { efetivar(p, opcao, null); return; }
        const lemb = lembrado?.(p.idx);
        const fatorLembrado = lemb && String(lemb.value) === String(opcao.value) && Number(lemb.fatorConversao) > 0
            ? String(lemb.fatorConversao).replace('.', ',')
            : '';
        if (mesmaUnidade(p.itemNota?.unidade, opcao.unidade)) {
            efetivar(p, opcao, fatorLembrado || '1');
        } else {
            setFatorTxt(fatorLembrado);
            setPedido({ ...p, opcao, etapa: 'fator' });
        }
    };

    const escolher = (idx, itemNota, valorOuOpcao, atualValue, extra) => {
        const valor = typeof valorOuOpcao === 'object' && valorOuOpcao ? valorOuOpcao.value : valorOuOpcao;
        if (!valor) { aplicar(idx, { value: '' }, null); return; } // "Limpar seleção"
        const opcao = itensPcp.find(o => String(o.value) === String(valor))
            || (typeof valorOuOpcao === 'object' ? valorOuOpcao : null);
        if (!opcao) { aplicar(idx, { value: valor }, null); return; }
        const p = { idx, itemNota, atualValue, aviso: extra?.aviso || '' };
        if (inativoBloqueante(opcao, gravados)) {
            // "Ativar para usar?" só REGISTRA a intenção; o PATCH sai ao concluir (vinculo feito ou fator confirmado).
            setPedido(podeEditarProdutos ? { ...p, opcao, etapa: 'ativar', ativarAntes: true } : { ...p, opcao, etapa: 'bloqueio' });
            return;
        }
        seguir(p, opcao);
    };

    const ativarEUsar = () => {
        if (ativandoRef.current || !pedido) return;
        seguir(pedido, pedido.opcao);
    };

    const confirmarFator = () => {
        if (!pedido || ativandoRef.current) return;
        { const pf = problemaFator(fatorTxt); if (pf) { toast.error(pf); return; } }
        if (parseFator(fatorTxt) <= 0) { toast.error('Informe a conversão de quantidade (maior que zero).'); return; }
        efetivar(pedido, pedido.opcao, fatorTxt.trim());
    };

    const fechar = () => { if (!ativandoRef.current) setPedido(null); };
    const botaoSec = 'w-full md:w-auto px-4 py-3 md:py-2 min-h-[44px] bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm disabled:opacity-50';
    const botaoPri = 'w-full md:w-auto px-4 py-3 md:py-2 min-h-[44px] bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm inline-flex items-center justify-center gap-1.5 disabled:opacity-60';

    const dialogo = pedido && (
        <div className="fixed inset-0 z-[60] flex items-end md:items-center justify-center bg-black/40 p-0 md:p-4" onClick={fechar}>
            <div className="bg-white rounded-t-2xl md:rounded-2xl w-full max-w-md p-5 space-y-4" onClick={e => e.stopPropagation()}>
                {pedido.etapa === 'ativar' && (
                    <>
                        <h3 className="text-base font-bold text-gray-900">Ativar para usar?</h3>
                        <p className="text-sm text-gray-700">Este produto está desativado. Ativar para usar?</p>
                        <p className="text-sm text-gray-900 break-words">
                            <strong>{pedido.opcao.nome}</strong>
                            <span className="ml-2 px-2 py-0.5 text-[10px] font-semibold rounded-full bg-gray-100 text-gray-700 align-middle">desativado</span>
                        </p>
                        <p className="text-xs text-gray-600">Ele volta a aparecer ativo no cadastro de Produtos. Se você cancelar, nada muda.</p>
                        <div className="flex flex-col-reverse md:flex-row md:justify-end gap-2">
                            <button onClick={fechar} disabled={ativando} className={botaoSec}>Cancelar</button>
                            <button onClick={ativarEUsar} disabled={ativando} className={botaoPri}>
                                {ativando ? (<><Loader2 className="h-4 w-4 animate-spin" /> Ativando…</>) : 'Ativar e usar'}
                            </button>
                        </div>
                    </>
                )}
                {pedido.etapa === 'bloqueio' && (
                    <>
                        <h3 className="text-base font-bold text-gray-900">Produto desativado</h3>
                        <p className="text-sm text-gray-700 break-words">
                            Este produto está desativado. Peça a quem tem a permissão de Produtos (editar) para ativá-lo.
                        </p>
                        <p className="text-xs text-gray-600 break-words">Produto: <strong>{pedido.opcao.nome}</strong></p>
                        <div className="flex md:justify-end">
                            <button onClick={fechar} className={botaoPri}>Entendi</button>
                        </div>
                    </>
                )}
                {pedido.etapa === 'fator' && (
                    <>
                        <h3 className="text-base font-bold text-gray-900">Conversão de quantidade</h3>
                        <p className="text-sm text-gray-700 break-words">
                            Na nota a unidade é <strong>{pedido.itemNota?.unidade || '?'}</strong> e no produto <strong>{pedido.opcao.nome}</strong> é <strong>{pedido.opcao.unidade || '?'}</strong>. Quanto vale cada unidade da nota?
                        </p>
                        <div className="flex items-center gap-2 text-sm text-gray-700 min-h-[44px]">
                            <span className="whitespace-nowrap">1 {pedido.itemNota?.unidade || 'un'} =</span>
                            <input
                                value={fatorTxt}
                                onChange={e => setFatorTxt(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); confirmarFator(); } }}
                                inputMode="decimal"
                                placeholder="?"
                                autoFocus
                                disabled={ativando}
                                aria-label="Conversão de quantidade"
                                className={`w-24 border rounded px-2 py-2 text-sm text-right focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none ${parseFator(fatorTxt) > 0 ? 'border-gray-300' : 'border-amber-300'}`}
                            />
                            <span className="truncate">{pedido.opcao.unidade || '?'}</span>
                        </div>
                        <FatorEntendido texto={fatorTxt} />
                        {pedido.ativarAntes && (
                            <p className="text-xs text-gray-600">O produto está desativado: ele só é ativado ao confirmar aqui. Se você cancelar, nada muda.</p>
                        )}
                        <div className="flex flex-col-reverse md:flex-row md:justify-end gap-2">
                            <button onClick={fechar} disabled={ativando} className={botaoSec}>Cancelar</button>
                            <button onClick={confirmarFator} disabled={ativando} className={botaoPri}>
                                {ativando
                                    ? (<><Loader2 className="h-4 w-4 animate-spin" /> Ativando…</>)
                                    : (pedido.ativarAntes ? 'Ativar e usar este produto' : 'Usar este produto')}
                            </button>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
    return [escolher, dialogo];
};

// Controle de estoque do produto novo: 'segue' (omitido/null = segue a categoria),
// 'true' (controlar sempre) ou 'false' (nunca controlar) — mesmas 3 opções em todo lugar
// que cria produto a partir de um item (conferência, correção, promover órfão do PCP).
const CONTROLE_ESTOQUE_OPCOES = [
    { value: 'segue', label: 'Segue a categoria' },
    { value: 'true', label: 'Controlar sempre' },
    { value: 'false', label: 'Nunca controlar' }
];

// Modal "Criar produto a partir da nota" — usado tanto na conferência quanto na correção/lançamento
// de entrada. O produto é criado NA HORA no cadastro (POST /notas-entrada/:id/criar-produto), depois
// de um diálogo de confirmação simples (Confirmar/Cancelar — sem senha nem aprovação de terceiro).
// Fica no cadastro mesmo que a nota não seja salva. Em qualquer erro o modal PERMANECE aberto com
// tudo o que foi digitado. Ao terminar chama `onCriado(opcao, fator)`: quem usa só precisa
// vincular o item a `opcao.value` ('PROD:<id>') e guardar o fator na coluna Conversão.
// `ctl` = { recarregar, adicionar, carregando } da lista do combo "Nosso produto".
const ModalCriarProdutoNota = ({ aberto, notaId, itemNota, ctl, onCancelar, onCriado }) => {
    const [nome, setNome] = useState('');
    const [categoria, setCategoria] = useState('');
    const [categoriaProdutoId, setCategoriaProdutoId] = useState('');
    const [ean, setEan] = useState('');
    const [ncm, setNcm] = useState('');
    const [unidade, setUnidade] = useState('');
    const [fator, setFator] = useState('1');
    const [controle, setControle] = useState('segue');
    const [categoriasEstoque, setCategoriasEstoque] = useState([]);
    const [categoriasProduto, setCategoriasProduto] = useState([]);
    const [carregando, setCarregando] = useState(false);
    // Confirmação ("Vai criar X em Produtos…") e produto já existente (409) — diálogos por cima do modal
    const [confirmando, setConfirmando] = useState(null); // null | payload pronto p/ a API
    const [duplicado, setDuplicado] = useState(null);     // null | opcao do produto que já existe
    const [criando, setCriando] = useState(false);
    const criandoRef = useRef(false); // trava de reentrância: clique duplo = 1 chamada só

    // Só ao ABRIR: preenche com o que veio na nota. Erro de API NÃO reabre nem limpa (aberto não muda).
    useEffect(() => {
        if (!aberto) return;
        setNome(itemNota?.descricao || '');
        setCategoria('');
        setCategoriaProdutoId('');
        setEan(itemNota?.ean || '');
        { const n0 = itemNota?.ncm || ''; setNcm(ncmValido(n0) ? normalizarNcm(n0) : ''); }
        setUnidade(itemNota?.unidade || '');
        setFator('1');
        setControle('segue');
        setConfirmando(null);
        setDuplicado(null);
        setCriando(false);
        criandoRef.current = false;
        setCarregando(true);
        Promise.all([
            api.get('/categorias-estoque').then(r => (Array.isArray(r?.data) ? r.data : [])).catch(() => []),
            categoriaProdutoService.listar().catch(() => [])
        ]).then(([ce, cp]) => {
            setCategoriasEstoque(ce);
            setCategoriasProduto(Array.isArray(cp) ? cp : []);
        }).finally(() => setCarregando(false));
    }, [aberto, itemNota]);

    if (!aberto) return null;

    const categoriaEscolhida = categoriasEstoque.find(c => c.nome === categoria);
    const dicaCategoria = !categoria
        ? ''
        : categoriaEscolhida
            ? (categoriaEscolhida.controlaEstoque === false
                ? 'Esta categoria não controla estoque: a compra vira só despesa.'
                : 'Esta categoria controla estoque.')
            : ''; // categoria digitada/legada que não está na lista carregada — sem dica

    // Valida como sempre e ABRE o diálogo de confirmação — a API só é chamada depois do "Criar produto" dele.
    const confirmar = () => {
        if (criandoRef.current) return;
        if (!nome.trim()) { toast.error('Informe o nome do produto.'); return; }
        if (!categoria.trim()) { toast.error('Escolha a categoria do produto — é obrigatória.'); return; }
        if (!unidade.trim()) { toast.error('Informe a unidade do produto.'); return; }
        if (!ncmValido(ncm)) { toast.error(MSG_NCM_INVALIDO); return; }
        const fatorNum = parseFator(fator);
        { const pf = problemaFator(fator); if (pf) { toast.error(pf); return; } }
        if (fatorNum <= 0) { toast.error('Informe a conversão de quantidade (maior que zero).'); return; }
        setConfirmando({
            itemId: itemNota?.id || undefined,
            nome: nome.trim(),
            categoria: categoria.trim(),
            categoriaProdutoId: categoriaProdutoId || undefined,
            controlaEstoque: controle === 'segue' ? null : controle === 'true',
            unidade: unidade.trim(),
            ean: ean.trim() || undefined,
            ncm: normalizarNcm(ncm) || undefined
        });
    };

    // `existente` = o produto JÁ existia (409 "usar existente" ou jaExistia): o fator digitado aqui vale para o
    // produto NOVO que seria criado, nunca para o antigo — quem recebe pergunta o fator na hora (e trata
    // produto desativado). Produto recém-criado: o fator digitado vai para a coluna Conversão.
    const finalizar = (opcao, opcaoPcp, mensagem, existente = false) => {
        ctl?.adicionar?.(opcao, opcaoPcp || null); // entra no combo sem recarregar a página
        // Produto novo: o vínculo é imediato → avisa já. Produto que JÁ existia passa pelo fluxo de escolha
        // (pode abrir "Ativar para usar?" / fator): o aviso vai junto e só aparece quando o vínculo for feito.
        if (!existente) toast.success(mensagem);
        setConfirmando(null);
        setDuplicado(null);
        onCriado(opcao, existente ? null : fator, { existente, mensagem });
    };

    const criarAgora = async () => {
        if (criandoRef.current || !confirmando) return;
        criandoRef.current = true;
        setCriando(true);
        const payload = confirmando;
        try {
            const resp = await notasEntradaService.criarProduto(notaId, payload);
            const opcao = resp?.opcao; // LER `opcao`/`opcaoPcp` — nunca `produto`
            if (!opcao?.value) {
                toast.error('O produto foi criado, mas a resposta veio incompleta. Abra a lista de produtos e escolha-o.');
                setConfirmando(null);
                ctl?.recarregar?.();
                return;
            }
            const nomeOk = opcao.nome || payload.nome;
            finalizar(opcao, resp?.opcaoPcp, resp?.jaExistia
                ? `Produto "${nomeOk}" já estava no cadastro`
                : `Produto "${nomeOk}" criado no cadastro${resp?.opcaoPcp ? ' (e no PCP)' : ''}`, !!resp?.jaExistia);
        } catch (e) {
            const d = e?.response?.data;
            setConfirmando(null); // volta para o formulário, que continua com tudo digitado
            if (e?.response?.status === 409 && d?.codigo === 'PRODUTO_DUPLICADO' && d?.existente?.value) {
                setDuplicado(d.existente);
            } else {
                toast.error(d?.error || 'Não consegui criar o produto. Confira a conexão e tente de novo.');
            }
        } finally {
            criandoRef.current = false;
            setCriando(false);
        }
    };

    const usarExistente = () => {
        if (!duplicado) return;
        finalizar(duplicado, null, `Usando o produto "${duplicado.nome || 'existente'}"`, true);
    };

    return (
        <div className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/40 p-0 md:p-4" onClick={() => { if (!criando) onCancelar(); }}>
            <div className="bg-white rounded-t-2xl md:rounded-2xl w-full max-w-lg max-h-[92vh] overflow-y-auto p-5 space-y-4" onClick={e => e.stopPropagation()}>
                <div className="flex items-center justify-between">
                    <div>
                        <h2 className="text-lg font-bold text-gray-900">Criar produto a partir da nota</h2>
                        <p className="text-xs text-gray-500 mt-0.5">O produto é criado na hora no cadastro de Produtos, igual a um produto criado à mão.</p>
                    </div>
                    <button onClick={onCancelar} disabled={criando} aria-label="Fechar" className="p-2 min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-gray-500 hover:text-gray-700 rounded-full hover:bg-gray-100 shrink-0 disabled:opacity-50">
                        <X className="h-5 w-5" />
                    </button>
                </div>

                <div>
                    <label className="text-sm font-medium text-gray-700">Nome do produto *</label>
                    <input
                        value={nome}
                        onChange={e => setNome(e.target.value)}
                        className="mt-1 w-full min-h-[44px] border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                    />
                    {String(itemNota?.descricao || '').trim() && (
                        <small className="text-xs text-gray-500">
                            Na nota veio como: <i>{itemNota.descricao}</i> (fica guardado no produto)
                        </small>
                    )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                        <label className="text-sm font-medium text-gray-700">Categoria *</label>
                        <SelectBusca
                            value={categoria}
                            onChange={e => setCategoria(e.target.value)}
                            className="mt-1 w-full"
                        >
                            <option value="">{carregando ? 'Carregando…' : 'Escolher categoria…'}</option>
                            {categoriasEstoque.map(c => <option key={c.nome} value={c.nome}>{c.nome}</option>)}
                        </SelectBusca>
                        {dicaCategoria && (
                            <small className={`text-xs ${dicaCategoria.includes('não controla') ? 'text-amber-700' : 'text-green-700'}`}>{dicaCategoria}</small>
                        )}
                    </div>
                    <div>
                        <label className="text-sm font-medium text-gray-700">Categoria comercial</label>
                        <SelectBusca
                            value={categoriaProdutoId}
                            onChange={e => setCategoriaProdutoId(e.target.value)}
                            className="mt-1 w-full"
                        >
                            <option value="">— nenhuma —</option>
                            {categoriasProduto.map(c => <option key={c.id} value={c.id}>{c.nome}</option>)}
                        </SelectBusca>
                        <small className="text-xs text-gray-500">Só para produto que se vende (Tortinhas, Kit festa…).</small>
                    </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                        <label className="text-sm font-medium text-gray-700">Código de barras (EAN)</label>
                        <input
                            value={ean}
                            onChange={e => setEan(e.target.value)}
                            placeholder="da nota"
                            className="mt-1 w-full min-h-[44px] border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                        />
                    </div>
                    <div>
                        <label className="text-sm font-medium text-gray-700">NCM</label>
                        <input
                            value={ncm}
                            onChange={e => setNcm(e.target.value)}
                            inputMode="numeric"
                            maxLength={10}
                            placeholder="19022000"
                            className={`mt-1 w-full min-h-[44px] border rounded px-3 py-2 text-sm focus:ring-1 focus:outline-none ${ncmValido(ncm) ? 'border-gray-300 focus:border-primary focus:ring-primary' : 'border-red-400 focus:border-red-500 focus:ring-red-500'}`}
                        />
                        {erroNcm(ncm) && <p className="text-xs text-red-600 mt-1">{erroNcm(ncm)}</p>}
                    </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                        <label className="text-sm font-medium text-gray-700">Unidade nossa *</label>
                        <input
                            value={unidade}
                            onChange={e => setUnidade(e.target.value.toUpperCase())}
                            placeholder="UN, KG, PCT…"
                            className="mt-1 w-full min-h-[44px] border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                        />
                    </div>
                    <div>
                        <label className="text-sm font-medium text-gray-700">Conversão *</label>
                        <div className="mt-1 flex items-center gap-2 text-sm text-gray-700 min-h-[44px]">
                            <span className="whitespace-nowrap">1 {itemNota?.unidade || 'un'} da nota =</span>
                            <input
                                value={fator}
                                onChange={e => setFator(e.target.value)}
                                inputMode="decimal"
                                className="w-16 border border-gray-300 rounded px-2 py-2 text-sm text-right focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                            />
                            <span className="truncate">{unidade || '?'}</span>
                        </div>
                        <FatorEntendido texto={fator} />
                    </div>
                </div>

                <div>
                    <label className="text-sm font-medium text-gray-700">Controle de estoque</label>
                    <div className="mt-1 flex flex-wrap gap-2">
                        {CONTROLE_ESTOQUE_OPCOES.map(o => (
                            <button
                                key={o.value}
                                type="button"
                                onClick={() => setControle(o.value)}
                                className={`px-3 py-2 min-h-[44px] rounded-full text-xs font-semibold border ${controle === o.value ? 'bg-primary border-primary text-white' : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'}`}
                            >
                                {o.label}
                            </button>
                        ))}
                    </div>
                    <small className="text-xs text-gray-500">Exceção por produto — o padrão é seguir a categoria.</small>
                </div>

                <div className="flex flex-col md:flex-row md:justify-end gap-2 pt-1">
                    <button
                        onClick={onCancelar}
                        className="w-full md:w-auto px-4 py-3 md:py-2 min-h-[44px] bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm"
                    >
                        Cancelar
                    </button>
                    <button
                        onClick={confirmar}
                        disabled={criando}
                        className="w-full md:w-auto px-4 py-3 md:py-2 min-h-[44px] bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm disabled:opacity-50"
                    >
                        Criar produto
                    </button>
                </div>
            </div>

            {/* Confirmação — por cima do modal (bottom-sheet no celular) */}
            {confirmando && (
                <div className="fixed inset-0 z-[60] flex items-end md:items-center justify-center bg-black/40 p-0 md:p-4" onClick={e => e.stopPropagation()}>
                    <div className="bg-white rounded-t-2xl md:rounded-2xl w-full max-w-md p-5 space-y-4" onClick={e => e.stopPropagation()}>
                        <h3 className="text-base font-bold text-gray-900">Criar este produto?</h3>
                        <p className="text-sm text-gray-700 break-words">
                            Vai criar <strong>{confirmando.nome}</strong> em Produtos, categoria <strong>{confirmando.categoria}</strong>, unidade {confirmando.unidade}.
                        </p>
                        <p className="text-xs text-gray-600">Fica no cadastro mesmo que você não salve a nota. Confirmar?</p>
                        <div className="flex flex-col-reverse md:flex-row md:justify-end gap-2">
                            <button
                                onClick={() => setConfirmando(null)}
                                disabled={criando}
                                className="w-full md:w-auto px-4 py-3 md:py-2 min-h-[44px] bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm disabled:opacity-50"
                            >
                                Cancelar
                            </button>
                            <button
                                onClick={criarAgora}
                                disabled={criando}
                                className="w-full md:w-auto px-4 py-3 md:py-2 min-h-[44px] bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                            >
                                {criando ? (<><Loader2 className="h-4 w-4 animate-spin" /> Criando…</>) : 'Criar produto'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Produto com o mesmo nome já existe (409 PRODUTO_DUPLICADO) */}
            {duplicado && (
                <div className="fixed inset-0 z-[60] flex items-end md:items-center justify-center bg-black/40 p-0 md:p-4" onClick={e => e.stopPropagation()}>
                    <div className="bg-white rounded-t-2xl md:rounded-2xl w-full max-w-md p-5 space-y-4" onClick={e => e.stopPropagation()}>
                        <h3 className="text-base font-bold text-gray-900">Esse produto já existe</h3>
                        <p className="text-sm text-gray-700 break-words">
                            Já existe o produto <strong>{duplicado.nome || 'com esse nome'}</strong>{duplicado.unidade ? ` (${duplicado.unidade})` : ''}. Usar o existente neste item?
                        </p>
                        <div className="flex flex-col-reverse md:flex-row md:justify-end gap-2">
                            <button
                                onClick={() => setDuplicado(null)}
                                className="w-full md:w-auto px-4 py-3 md:py-2 min-h-[44px] bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm"
                            >
                                Voltar
                            </button>
                            <button
                                onClick={usarExistente}
                                className="w-full md:w-auto px-4 py-3 md:py-2 min-h-[44px] bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm"
                            >
                                Usar existente
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

// Busca de categoria — mesmo combobox (texto livre só quando a lista do CA falha).
const SelectCategoria = ({ value, onChange, categorias, categoriasErro, placeholder = 'Selecionar…', className = '' }) => {
    if (categoriasErro) {
        return (
            <input
                value={value}
                onChange={e => onChange(e.target.value)}
                placeholder="Ex.: Matéria-prima"
                className={`w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none ${className}`}
            />
        );
    }
    const options = categorias.map(c => ({ value: c.nome, label: c.nome }));
    if (value && !categorias.some(c => c.nome === value)) options.unshift({ value, label: value });
    return (
        <ComboBusca
            className={className}
            value={value}
            options={options}
            onChange={onChange}
            placeholder={placeholder}
            buscaPlaceholder="Digite a categoria…"
            vazioTexto="Nenhuma categoria encontrada."
        />
    );
};

// Rateio proporcional ao valor da nota, agrupado por categoria efetiva — espelha o backend.
// itensCat: [{ vProd:Number, categoria:String|'' }]  → Map<categoria, valor>
const calcularRateio = (itensCat, valorNota, categoriaPadrao) => {
    const total = Number(valorNota || 0);
    // categoria efetiva de cada item
    const efetivos = itensCat.map(it => ({
        vProd: Number(it.vProd || 0),
        categoria: (it.categoria && it.categoria.trim()) || (categoriaPadrao || '').trim() || ''
    }));
    const semCategoria = efetivos.some(e => !e.categoria);
    // agrupar por categoria (preserva ordem de aparição)
    const ordem = [];
    const grupos = new Map();
    let somaTodos = 0;
    for (const e of efetivos) {
        somaTodos += e.vProd;
        const key = e.categoria || '__SEM__';
        if (!grupos.has(key)) { grupos.set(key, 0); ordem.push(key); }
        grupos.set(key, grupos.get(key) + e.vProd);
    }
    const rateio = [];
    let acumulado = 0;
    ordem.forEach((key, i) => {
        const somaGrupo = grupos.get(key);
        let valor;
        if (i === ordem.length - 1) {
            valor = Math.round((total - acumulado) * 100) / 100; // último absorve o resto
        } else {
            valor = somaTodos > 0 ? Math.round((total * somaGrupo / somaTodos) * 100) / 100 : 0;
            acumulado += valor;
        }
        rateio.push({ categoria: key === '__SEM__' ? '' : key, valor });
    });
    return { rateio, semCategoria, temItens: efetivos.length > 0 };
};

// ═══════════════════════════════════════════════════════════
// VÍNCULO COM DESPESA JÁ LANÇADA (contrato de serviço: NF chega DEPOIS do pagamento)
// Anexa os dados fiscais na(s) parcela(s) existente(s) — NÃO cria despesa nova, não vai ao CA.
// ═══════════════════════════════════════════════════════════
const STATUS_PARCELA_PAGAR = {
    ABERTO: { label: 'Aberto', cls: 'bg-blue-100 text-blue-800' },
    PAGO: { label: 'Pago', cls: 'bg-green-100 text-green-800' },
    PARCIAL: { label: 'Parcial', cls: 'bg-yellow-100 text-yellow-800' },
    VENCIDO: { label: 'Vencido', cls: 'bg-red-100 text-red-700' },
    CANCELADO: { label: 'Cancelado', cls: 'bg-red-100 text-red-700' }
};

const BadgeStatusParcelaPagar = ({ status }) => {
    const cfg = STATUS_PARCELA_PAGAR[String(status || '').toUpperCase()]
        || { label: status || '—', cls: 'bg-gray-100 text-gray-700' };
    return <span className={`px-2 py-1 text-xs font-semibold rounded-full whitespace-nowrap ${cfg.cls}`}>{cfg.label}</span>;
};

const ACOES_DIFERENCA = [
    { value: 'NENHUMA', label: 'Deixar como está (vínculo parcial)', ajuda: 'A nota fica anexada e a diferença fica registrada. Use quando a nota cobre só parte da parcela (ex.: parte serviço, parte peça).' },
    { value: 'AJUSTAR_PARCELA', label: 'Ajustar o valor da parcela', ajuda: 'O valor das parcelas ainda NÃO pagas é ajustado para bater com a nota. Parcelas já pagas não são alteradas.' },
    { value: 'DESCONTO', label: 'Registrar como desconto', ajuda: 'A diferença é registrada como desconto concedido pelo fornecedor.' },
    { value: 'ACRESCIMO', label: 'Registrar como acréscimo', ajuda: 'A diferença é registrada como acréscimo (juros, multa, serviço extra).' }
];

const PainelVincularParcelas = ({ nota, onCancelar, onChanged }) => {
    const notaValorProp = Number(nota.valorTotal || 0);

    const [busca, setBusca] = useState('');
    const [buscaAplicada, setBuscaAplicada] = useState('');
    useEffect(() => {
        const t = setTimeout(() => setBuscaAplicada(busca.trim()), 400);
        return () => clearTimeout(t);
    }, [busca]);

    const [dados, setDados] = useState(null);
    const [carregando, setCarregando] = useState(true);
    const [erro, setErro] = useState('');
    // { [parcelaPagarId]: valorDigitado } — presença da chave = selecionada
    const [selecao, setSelecao] = useState({});
    const [acaoDiferenca, setAcaoDiferenca] = useState('NENHUMA');
    const [observacao, setObservacao] = useState('');
    const [salvando, setSalvando] = useState(false);

    useEffect(() => {
        let vivo = true;
        setCarregando(true);
        setErro('');
        notasEntradaService.parcelasCompativeis(nota.id, buscaAplicada)
            .then(d => { if (vivo) setDados(d || null); })
            .catch(e => { if (vivo) setErro(e.response?.data?.error || 'Não foi possível carregar as despesas já lançadas.'); })
            .finally(() => { if (vivo) setCarregando(false); });
        return () => { vivo = false; };
    }, [nota.id, buscaAplicada]);

    const parcelas = Array.isArray(dados?.parcelas) ? dados.parcelas : [];
    const notaValor = dados?.notaValor != null ? Number(dados.notaValor) : notaValorProp;
    const jaVinculadoTotal = Number(dados?.jaVinculadoTotal || 0);
    // Quanto da nota ainda pode ser distribuído (descontando o que já foi vinculado antes)
    const restanteDaNota = round2(Math.max(0, notaValor - jaVinculadoTotal));

    const idsSelecionados = Object.keys(selecao);
    const somaVinculada = idsSelecionados.reduce((s, id) => s + parseNum(selecao[id]), 0);
    const diferenca = round2(restanteDaNota - somaVinculada);
    const diferencaZero = Math.abs(diferenca) < 0.01;

    const saldoDe = (p) => {
        const s = p.saldoDisponivel != null ? Number(p.saldoDisponivel) : Number(p.valor || 0);
        return round2(Math.max(0, s));
    };

    const alternar = (p) => {
        const id = String(p.parcelaPagarId);
        setSelecao(prev => {
            if (Object.prototype.hasOwnProperty.call(prev, id)) {
                const { [id]: _fora, ...resto } = prev;
                return resto;
            }
            // pré-preenche com o menor entre o saldo da parcela e o que falta da nota
            const jaUsado = Object.keys(prev).reduce((s, k) => s + parseNum(prev[k]), 0);
            const falta = round2(Math.max(0, restanteDaNota - jaUsado));
            const sugerido = round2(Math.min(saldoDe(p), falta || saldoDe(p)));
            return { ...prev, [id]: fmt(sugerido) };
        });
    };

    const setValor = (id, v) => setSelecao(prev => ({ ...prev, [String(id)]: v }));

    // Motivo de bloqueio do botão (mensagem clara em cada caso)
    const motivoBloqueio = useMemo(() => {
        if (idsSelecionados.length === 0) return 'Escolha ao menos uma parcela para receber esta nota.';
        for (const id of idsSelecionados) {
            const p = parcelas.find(x => String(x.parcelaPagarId) === String(id));
            const v = parseNum(selecao[id]);
            const rotulo = p ? `"${p.descricao || 'parcela'}"` : 'a parcela selecionada';
            if (v <= 0) return `Informe um valor maior que zero para ${rotulo}.`;
            if (p && v > saldoDe(p) + 0.01) {
                return `O valor de ${rotulo} (R$ ${fmt(v)}) passa do saldo disponível dessa parcela (R$ ${fmt(saldoDe(p))}).`;
            }
        }
        if (somaVinculada > restanteDaNota + 0.01) {
            return `A soma vinculada (R$ ${fmt(somaVinculada)}) passa do valor da nota (R$ ${fmt(restanteDaNota)}).`;
        }
        return '';
    }, [idsSelecionados, selecao, parcelas, somaVinculada, restanteDaNota]);

    const vincular = async () => {
        if (motivoBloqueio) { toast.error(motivoBloqueio); return; }
        setSalvando(true);
        try {
            const resp = await notasEntradaService.vincularParcelas(nota.id, {
                vinculos: idsSelecionados.map(id => ({
                    parcelaPagarId: id,
                    valorVinculado: parseNum(selecao[id])
                })),
                acaoDiferenca: diferencaZero ? 'NENHUMA' : acaoDiferenca,
                observacao: observacao.trim() || undefined
            });
            toast.success(
                <span>
                    {resp?.message || 'Nota vinculada à despesa já lançada!'}{' '}
                    <a href="/contas-pagar" className="font-semibold underline">Abrir Contas a Pagar</a>
                </span>,
                { duration: 8000 }
            );
            for (const aviso of resp?.avisos || []) toast(aviso, { icon: '⚠️', duration: 9000 });
            // A confirmação automática na SEFAZ não saiu — dá para confirmar na mão pelo botão do detalhe
            if (resp?.manifestacaoAviso) toast(resp.manifestacaoAviso, { icon: '⚠️', duration: 10000 });
            onChanged();
        } catch (e) {
            toast.error(e.response?.data?.error || 'Não foi possível vincular a nota.');
        } finally {
            setSalvando(false);
        }
    };

    const acaoAtual = ACOES_DIFERENCA.find(a => a.value === acaoDiferenca);

    return (
        <div className="border-2 border-primary rounded-xl overflow-hidden bg-white">
            {/* Cabeçalho */}
            <div className="px-4 md:px-5 py-3.5 border-b border-gray-100 flex items-start justify-between gap-2">
                <div className="min-w-0">
                    <div className="flex items-center gap-2">
                        <Link2 className="h-4 w-4 text-primary shrink-0" />
                        <span className="text-xs font-bold uppercase tracking-widest text-gray-600">Vincular a despesa já lançada</span>
                    </div>
                    <div className="text-sm text-gray-700 mt-1 break-words">
                        {tipoNotaLabel(nota.tipo)}{nota.numero ? ` ${nota.numero}` : ''} · <span className="font-semibold">R$ {fmt(notaValor)}</span>
                        {nota.fornecedorNome ? ` · ${nota.fornecedorNome}` : ''}
                    </div>
                </div>
                <button onClick={onCancelar} title="Fechar" className="p-2 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100 shrink-0">
                    <X className="h-4 w-4" />
                </button>
            </div>

            <div className="p-4 md:p-5 space-y-4">
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-xs text-blue-900 leading-relaxed">
                    Use quando a despesa <b>já está lançada</b> no Contas a Pagar (ex.: contrato parcelado) e a nota chegou depois.
                    A nota é <b>anexada</b> à(s) parcela(s) — <b>não gera despesa nova</b>.
                </div>

                {/* Busca de parcelas */}
                <div className="relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400 pointer-events-none" />
                    <input
                        type="text"
                        value={busca}
                        onChange={e => setBusca(e.target.value)}
                        placeholder="Buscar por descrição, fornecedor ou valor…"
                        className="w-full min-h-[44px] bg-white border border-gray-300 rounded-full pl-9 pr-9 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                    />
                    {busca && (
                        <button
                            onClick={() => setBusca('')}
                            className="absolute right-1.5 top-1/2 -translate-y-1/2 p-2 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100"
                            title="Limpar busca"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    )}
                    <p className="text-xs text-gray-500 mt-1">
                        Sem busca, aparecem as parcelas do <span className="font-medium text-gray-700">mesmo fornecedor</span> (inclusive as já pagas). Busque para achar de outro fornecedor.
                    </p>
                </div>

                {/* Lista de parcelas candidatas */}
                {carregando ? (
                    <div className="text-center text-gray-400 text-sm py-4 flex items-center justify-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin" /> Carregando despesas…
                    </div>
                ) : erro ? (
                    <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-700">{erro}</div>
                ) : parcelas.length === 0 ? (
                    <div className="border border-gray-200 rounded-lg p-4 text-center text-sm text-gray-500">
                        {buscaAplicada
                            ? <>Nenhuma parcela encontrada para <span className="font-semibold text-gray-600">"{buscaAplicada}"</span>.</>
                            : <>Nenhuma despesa já lançada deste fornecedor. Use a busca para procurar em outro fornecedor.</>}
                    </div>
                ) : (
                    <div className="space-y-2">
                        {parcelas.map(p => {
                            const id = String(p.parcelaPagarId);
                            const marcada = Object.prototype.hasOwnProperty.call(selecao, id);
                            const saldo = saldoDe(p);
                            const confere = Math.abs(Number(p.valor || 0) - notaValor) < 0.01;
                            const vinculadas = Array.isArray(p.notasVinculadas) ? p.notasVinculadas : [];
                            const totalParc = Number(p.totalParcelas || 0);
                            const valorDigitado = parseNum(selecao[id]);
                            const excede = marcada && valorDigitado > saldo + 0.01;
                            return (
                                <div
                                    key={id}
                                    className={`rounded-lg border p-3 ${marcada ? 'border-primary bg-mint/20' : 'border-gray-200 hover:bg-gray-50'}`}
                                >
                                    <label className="flex items-start gap-3 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={marcada}
                                            onChange={() => alternar(p)}
                                            className="rounded h-4 w-4 mt-1 shrink-0"
                                        />
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <span className="text-sm font-semibold text-gray-900 break-words">
                                                    {p.descricao || 'Despesa sem descrição'}
                                                </span>
                                                <BadgeStatusParcelaPagar status={p.status} />
                                                {confere && (
                                                    <span className="px-2 py-1 text-xs font-semibold rounded-full bg-green-100 text-green-800 whitespace-nowrap">
                                                        valor confere
                                                    </span>
                                                )}
                                            </div>
                                            <div className="text-xs text-gray-500 mt-0.5 break-words">
                                                {p.fornecedorNome ? `${p.fornecedorNome} · ` : ''}
                                                {p.categoria ? `${p.categoria} · ` : ''}
                                                {p.numeroParcela != null ? `parcela ${p.numeroParcela}${totalParc ? `/${totalParc}` : ''} · ` : ''}
                                                vence {fmtData(p.dataVencimento)}
                                            </div>
                                            <div className="text-sm text-gray-900 font-semibold mt-0.5">
                                                R$ {fmt(p.valor)}
                                                <span className="text-xs font-normal text-gray-500 ml-2">
                                                    saldo p/ vincular R$ {fmt(saldo)}
                                                </span>
                                            </div>
                                            {vinculadas.length > 0 && (
                                                <div className="text-xs text-gray-400 mt-0.5">
                                                    já tem {vinculadas.map((v, i) => (
                                                        <span key={v.notaEntradaId || i}>
                                                            {i > 0 ? ', ' : ''}NF {v.numero || '—'} · R$ {fmt(v.valorVinculado)}
                                                        </span>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    </label>

                                    {marcada && (
                                        <div className="mt-3 ml-7 flex flex-wrap items-center gap-2">
                                            <label className="text-xs font-medium text-gray-500">Valor desta nota nesta parcela</label>
                                            <div className="flex items-center gap-1">
                                                <span className="text-sm text-gray-500">R$</span>
                                                <input
                                                    value={selecao[id]}
                                                    onChange={e => setValor(id, e.target.value)}
                                                    placeholder="0,00"
                                                    inputMode="decimal"
                                                    className={`w-28 border rounded px-2 py-2 text-sm text-right bg-white focus:ring-1 focus:ring-primary focus:outline-none ${excede || valorDigitado <= 0 ? 'border-red-300 focus:border-red-400' : 'border-gray-300 focus:border-primary'}`}
                                                />
                                            </div>
                                            {excede && (
                                                <span className="text-xs text-red-600">passa do saldo (R$ {fmt(saldo)})</span>
                                            )}
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}

                {/* Resumo ao vivo */}
                <div className={`text-sm rounded-lg px-3 py-2.5 border ${
                    diferencaZero ? 'bg-green-50 border-green-200 text-green-800' : 'bg-amber-50 border-amber-200 text-amber-800'
                }`}>
                    <span className="font-medium">Valor da nota R$ {fmt(notaValor)}</span>
                    {jaVinculadoTotal > 0 && <span> · já vinculado antes R$ {fmt(jaVinculadoTotal)}</span>}
                    <span> · Vinculado agora <span className="font-semibold">R$ {fmt(somaVinculada)}</span></span>
                    <span> · Diferença <span className="font-semibold">R$ {fmt(diferenca)}</span></span>
                    {diferencaZero && <span className="font-semibold"> ✓</span>}
                </div>

                {/* O que fazer com a diferença (só quando houver) */}
                {!diferencaZero && idsSelecionados.length > 0 && (
                    <div className="border border-gray-200 rounded-lg p-3 space-y-2">
                        <label className="text-sm font-medium text-gray-700">O que fazer com a diferença?</label>
                        <SelectBusca value={acaoDiferenca} onChange={e => setAcaoDiferenca(e.target.value)} className="w-full md:max-w-md">
                            {ACOES_DIFERENCA.map(a => <option key={a.value} value={a.value}>{a.label}</option>)}
                        </SelectBusca>
                        {acaoAtual?.ajuda && <p className="text-xs text-gray-500">{acaoAtual.ajuda}</p>}
                        {acaoDiferenca === 'AJUSTAR_PARCELA' && (
                            <p className="text-xs text-amber-700">
                                Atenção: parcelas <span className="font-semibold">já pagas não são ajustadas</span> — só as que ainda estão em aberto.
                            </p>
                        )}
                        <div>
                            <label className="text-sm font-medium text-gray-700">Observação (opcional)</label>
                            <textarea
                                rows={2}
                                value={observacao}
                                onChange={e => setObservacao(e.target.value)}
                                placeholder="Ex.: nota cobre só a mão de obra; a peça veio em outra NF."
                                className="mt-1 w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                            />
                        </div>
                    </div>
                )}

                {motivoBloqueio && idsSelecionados.length > 0 && (
                    <div className="text-xs text-red-600">{motivoBloqueio}</div>
                )}

                {/* Ações */}
                <div className="flex flex-col md:flex-row gap-3">
                    <button
                        onClick={vincular}
                        disabled={salvando || !!motivoBloqueio}
                        title={motivoBloqueio || undefined}
                        className="w-full md:w-auto px-4 py-3 md:py-2 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm disabled:opacity-50 inline-flex items-center justify-center gap-2"
                    >
                        {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
                        {salvando
                            ? 'Vinculando…'
                            : `Vincular (${idsSelecionados.length} parcela${idsSelecionados.length !== 1 ? 's' : ''})`}
                    </button>
                    <button
                        onClick={onCancelar}
                        disabled={salvando}
                        className="w-full md:w-auto px-4 py-3 md:py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm disabled:opacity-50"
                    >
                        Cancelar
                    </button>
                </div>
            </div>
        </div>
    );
};

// ═══════════════════════════════════════════════════════════
// ENTRADA SEM PAGAMENTO (bonificação, amostra, remessa/troca, comodato, outro)
// A nota entra no CNPJ e fica arquivada — NÃO cria despesa no Contas a Pagar.
// ═══════════════════════════════════════════════════════════
// `obterItens` (opcional, só NF-e de produto): função da conferência que valida os vínculos da
// seção de itens (visível acima do painel) e devolve { itens } no formato do gerar-conta —
// itens vinculados são SOMADOS NO ESTOQUE mesmo sem pagamento (decisão do dono, 07/2026).
// `bloqueio` (string): motivo pelo qual o registro está travado (ex.: "3 itens sem destino") —
// desabilita o botão. `onIrParaPendencia` rola até o primeiro item pendente.
// `onErroDestino(e)`: trata o 400 `itensPendentes` do backend destacando as linhas. → true se tratou.
const PainelRegistrarEntrada = ({ nota, obterItens, onCancelar, onChanged, bloqueio = '', onIrParaPendencia, onErroDestino }) => {
    const [motivo, setMotivo] = useState(nota.motivoSugerido || '');
    const [observacao, setObservacao] = useState('');
    const [salvando, setSalvando] = useState(false);
    const [modalCusto, confirmarCusto] = useConfirmarCustoForaDaCurva();

    const registrar = async () => {
        if (!motivo) { toast.error('Escolha o motivo da entrada.'); return; }
        // Vínculos atuais da seção "Itens da nota → nossos produtos" (mesma montagem do gerar-conta)
        let itens;
        if (obterItens) {
            const r = obterItens();
            if (r?.erro) { toast.error(r.erro); return; }
            itens = r?.itens;
        }
        setSalvando(true);
        try {
            const r = await gravarComAvisoDeCusto({
                confirmar: confirmarCusto,
                avaliar: itens && itens.length > 0
                    ? () => notasEntradaService.avaliarCusto(nota.id, { itens, modo: 'ENTRADA_SEM_PAGAMENTO' })
                    : null,
                gravar: (confirmado) => notasEntradaService.registrarEntrada(nota.id, {
                    motivo,
                    observacao: observacao.trim() || undefined,
                    itens,
                    ...(confirmado ? { confirmarCustoForaDaCurva: true } : {})
                })
            });
            if (r.cancelado) return;   // "Voltar e corrigir": nada foi gravado, formulário intacto
            const resp = r.resposta;
            toast.success(resp?.message || 'Entrada registrada sem pagamento!');
            toastEstoque(resp?.estoque);
            toastProdutosCriados(resp?.produtosCriados);
            for (const aviso of [...(resp?.avisos || []), ...(resp?.estoqueAvisos || [])]) {
                toast(aviso, { icon: '⚠️', duration: 8000 });
            }
            // A confirmação automática na SEFAZ não saiu — dá para confirmar na mão pelo botão do detalhe
            if (resp?.manifestacaoAviso) toast(resp.manifestacaoAviso, { icon: '⚠️', duration: 10000 });
            onChanged();
        } catch (e) {
            if (!(onErroDestino && onErroDestino(e))) {
                toast.error(e.response?.data?.error || 'Não foi possível registrar a entrada.');
            }
        } finally {
            setSalvando(false);
        }
    };

    return (
        <div className="border-2 border-primary rounded-xl overflow-hidden bg-white">
            {modalCusto}
            {/* Cabeçalho */}
            <div className="px-4 md:px-5 py-3.5 border-b border-gray-100 flex items-start justify-between gap-2">
                <div className="min-w-0">
                    <div className="flex items-center gap-2">
                        <PackageCheck className="h-4 w-4 text-purple-600 shrink-0" />
                        <span className="text-xs font-bold uppercase tracking-widest text-gray-600">Registrar entrada sem pagamento</span>
                    </div>
                    <div className="text-sm text-gray-700 mt-1 break-words">
                        {tipoNotaLabel(nota.tipo)}{nota.numero ? ` ${nota.numero}` : ''}
                        {nota.fornecedorNome ? ` · ${nota.fornecedorNome}` : ''}
                    </div>
                </div>
                <button onClick={onCancelar} title="Fechar" className="p-2 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100 shrink-0">
                    <X className="h-4 w-4" />
                </button>
            </div>

            <div className="p-4 md:p-5 space-y-4">
                <div className="bg-purple-50 border border-purple-200 rounded-lg p-3 text-xs text-purple-900 leading-relaxed">
                    A nota fica <b>arquivada como recebida</b> (com XML e DANFE), <b>sem criar despesa</b> no Contas a Pagar.
                    Use para bonificação, amostra grátis, remessa/troca, comodato — notas que entram no CNPJ mas não geram pagamento.
                    {obterItens && (
                        <> <b>Todo item acima precisa de um destino</b>: vinculado a um produto nosso (é <b>somado no estoque</b>, sem alterar o custo — mercadoria sem pagamento) ou marcado como <b>"não é estoque"</b> com o motivo.</>
                    )}
                </div>

                {/* Motivo (pílulas — comportamento de radio) */}
                <div>
                    <div className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-2">Motivo da entrada</div>
                    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Motivo da entrada">
                        {MOTIVOS_ENTRADA.map(m => {
                            const ativo = motivo === m.value;
                            const sugerido = nota.motivoSugerido === m.value;
                            return (
                                <button
                                    key={m.value}
                                    type="button"
                                    role="radio"
                                    aria-checked={ativo}
                                    onClick={() => setMotivo(m.value)}
                                    className={`px-4 py-2 min-h-[44px] rounded-full text-sm transition-colors inline-flex items-center gap-1.5 ${
                                        ativo
                                            ? 'bg-primary text-white font-semibold'
                                            : 'bg-white border border-gray-300 text-gray-700 font-medium hover:bg-gray-50'
                                    }`}
                                >
                                    {m.label}
                                    {sugerido && (
                                        <span className={`px-1.5 py-0.5 text-[10px] font-semibold rounded-full whitespace-nowrap ${
                                            ativo ? 'bg-white/25 text-white' : 'bg-purple-100 text-purple-700'
                                        }`}>
                                            detectado pela nota
                                        </span>
                                    )}
                                </button>
                            );
                        })}
                    </div>
                </div>

                {/* Observação */}
                <div>
                    <label className="text-sm font-medium text-gray-700">Observação (opcional)</label>
                    <input
                        value={observacao}
                        onChange={e => setObservacao(e.target.value)}
                        placeholder="Ex.: troca da carga avariada NF 43.980"
                        className="mt-1 w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                    />
                </div>

                {!motivo && (
                    <div className="text-xs text-amber-700">Escolha o motivo da entrada para liberar o registro.</div>
                )}
                {bloqueio && (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                        <span><span className="font-semibold">{bloqueio}</span> — defina o destino de cada item acima para liberar o registro.</span>
                        {onIrParaPendencia && (
                            <button
                                type="button"
                                onClick={onIrParaPendencia}
                                className="ml-auto shrink-0 px-3 py-2 min-h-[44px] sm:min-h-0 sm:py-1 bg-white border border-amber-300 text-amber-800 hover:bg-amber-100/60 rounded-full font-semibold"
                            >
                                Ir para o 1º item
                            </button>
                        )}
                    </div>
                )}

                {/* Ações */}
                <div className="flex flex-col md:flex-row gap-3">
                    <button
                        onClick={registrar}
                        disabled={salvando || !motivo || !!bloqueio}
                        title={bloqueio || (!motivo ? 'Escolha o motivo da entrada' : undefined)}
                        className="w-full md:w-auto px-4 py-3 md:py-2 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm disabled:opacity-50 inline-flex items-center justify-center gap-2"
                    >
                        {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <PackageCheck className="h-4 w-4" />}
                        {salvando ? 'Registrando…' : bloqueio ? `Registrar entrada (${bloqueio})` : 'Registrar entrada'}
                    </button>
                    <button
                        onClick={onCancelar}
                        disabled={salvando}
                        className="w-full md:w-auto px-4 py-3 md:py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm disabled:opacity-50"
                    >
                        Cancelar
                    </button>
                </div>
            </div>
        </div>
    );
};

// ═══════════════════════════════════════════════════════════
// MANIFESTAÇÃO DO DESTINATÁRIO (evento na SEFAZ — ATO FISCAL IRREVERSÍVEL)
//
// Dois modos, mesmo painel e mesma rota (POST /notas-entrada/:id/manifestar):
//   'CONFIRMAR' → Confirmação da Operação: declara à Receita que a mercadoria chegou.
//   'RECUSAR'   → escolhe entre "Operação não realizada" e "Desconhecimento", com justificativa.
//
// O front NUNCA manda código SEFAZ — só o `tipo` do contrato. E só o 200 com `aceito:true`
// muda alguma coisa na tela (`onChanged`: fecha a nota e recarrega a lista). Se a SEFAZ
// recusar o evento (422) ou a comunicação falhar (502), é erro visível e a nota é
// RECARREGADA CONTINUANDO ABERTA (`onFalha`), sem nada ser marcado localmente — é assim
// que o usuário lê na hora a tarja com o motivo devolvido pela SEFAZ.
//
// Painel INLINE (nunca window.confirm): a confirmação é um passo visível dentro da tela,
// porque depois de enviado não há como desfazer.
// ═══════════════════════════════════════════════════════════
const PainelManifestacao = ({ nota, modo, onCancelar, onChanged, onFalha }) => {
    const recusando = modo === 'RECUSAR';
    const [tipoRecusa, setTipoRecusa] = useState('');
    const [justificativa, setJustificativa] = useState('');
    const [confirmando, setConfirmando] = useState(false);
    const [enviando, setEnviando] = useState(false);

    // Conta (e envia) o texto JÁ NORMALIZADO — é exatamente ele que o backend valida
    // no mínimo de 15 e manda para a SEFAZ. Ver normalizarJustificativa acima.
    const texto = normalizarJustificativa(justificativa);
    const tamanho = texto.length;
    const faltam = JUSTIFICATIVA_MIN - tamanho;
    const escolhido = TIPOS_RECUSA.find(t => t.value === tipoRecusa) || null;
    // Só libera com o tipo escolhido E a justificativa no tamanho que a SEFAZ exige
    const liberado = recusando ? (!!tipoRecusa && tamanho >= JUSTIFICATIVA_MIN) : true;

    // Caminho de ERRO: a nota não mudou nada no servidor. Fecha só o PAINEL e recarrega a
    // nota — que continua ABERTA — para a tarja âmbar com o motivo da SEFAZ aparecer na hora.
    // (Sem `onFalha` cai no comportamento antigo, que fecha a nota: nunca deixa a tela travada.)
    const falhou = () => { if (onFalha) onFalha(); else onChanged(); };

    const enviar = async () => {
        if (!liberado) return;
        setEnviando(true);
        try {
            const resp = await notasEntradaService.manifestar(nota.id, {
                tipo: recusando ? tipoRecusa : 'CONFIRMACAO',
                // ignorada pelo backend na CONFIRMACAO — mandada só na recusa
                justificativa: recusando ? texto : undefined
            });
            // Defensivo: só o `aceito:true` autoriza mexer na lista/badge
            if (resp?.aceito !== true) {
                toast.error(
                    resp?.error || resp?.xMotivo || 'A SEFAZ não aceitou o evento. Nada foi alterado nesta nota.',
                    { duration: 10000 }
                );
                falhou();
                return;
            }
            toast.success(resp?.message || (recusando ? 'Recusa enviada à Receita.' : 'Operação confirmada na Receita.'), { duration: 8000 });
            onChanged(); // SUCESSO: fecha a nota e recarrega a lista (badge/chip novos)
        } catch (e) {
            // Em TODO erro a nota fica INTACTA e o motivo aparece em vermelho — a tela nunca
            // marca recusa sozinha. O que muda é o destino do painel:
            //   502 (SEFAZ fora do ar / rede) → o painel FICA ABERTO com a justificativa digitada,
            //       porque o ato natural é tentar de novo e o texto tem 15-255 caracteres escritos
            //       à mão. Volta para o passo de edição (não para o "Sim, recusar"), para o reenvio
            //       de um ato irreversível passar de novo pela confirmação.
            //   demais (422 etc.) → fecha o painel e mantém a NOTA aberta, com a tarja âmbar do
            //       motivo: reenviar o mesmo texto não mudaria a resposta da SEFAZ.
            const semResposta = e.response?.status === 502;
            toast.error(
                e.response?.data?.error || 'Não foi possível enviar a manifestação à SEFAZ. Nada foi alterado nesta nota.',
                { duration: 10000 }
            );
            if (semResposta) { setConfirmando(false); return; }
            falhou();
        } finally {
            setEnviando(false);
        }
    };

    return (
        <div className={`border-2 rounded-xl overflow-hidden bg-white ${recusando ? 'border-red-500' : 'border-primary'}`}>
            {/* Cabeçalho */}
            <div className="px-4 md:px-5 py-3.5 border-b border-gray-100 flex items-start justify-between gap-2">
                <div className="min-w-0">
                    <div className="flex items-center gap-2">
                        {recusando
                            ? <ShieldAlert className="h-4 w-4 text-red-600 shrink-0" />
                            : <ShieldCheck className="h-4 w-4 text-primary shrink-0" />}
                        <span className="text-xs font-bold uppercase tracking-widest text-gray-600">
                            {recusando ? 'Recusar a nota na Receita' : 'Confirmar a operação na Receita'}
                        </span>
                    </div>
                    <div className="text-sm text-gray-700 mt-1 break-words">
                        {tipoNotaLabel(nota.tipo)}{nota.numero ? ` ${nota.numero}` : ''}
                        {nota.fornecedorNome ? ` · ${nota.fornecedorNome}` : ''}
                        {' · '}R$ {fmt(nota.valorTotal)}
                    </div>
                </div>
                {/* alvo de toque de 44px (regra do CLAUDE.md) — o ícone continua com 16px */}
                <button
                    onClick={onCancelar}
                    title="Fechar"
                    aria-label="Fechar"
                    className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100 shrink-0"
                >
                    <X className="h-4 w-4" />
                </button>
            </div>

            <div className="p-4 md:p-5 space-y-4">
                {/* Explicação do que o envio significa */}
                {recusando ? (
                    <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-900 leading-relaxed">
                        Isto envia um <b>evento oficial à Receita Federal</b> dizendo que esta nota não deve ser
                        cobrada de nós. O fornecedor é avisado, e o registro fica no histórico fiscal do nosso CNPJ.
                        <br />
                        <b>Não dá para desfazer pelo app.</b> Só recuse quando tiver certeza — se for só um erro de
                        conferência, use "Ignorar nota", que não fala nada com a Receita.
                    </div>
                ) : (
                    <div className="bg-mint/50 border border-primary/30 rounded-lg p-3 text-xs text-primaryDark leading-relaxed">
                        Isto envia a <b>Confirmação da Operação</b> à Receita Federal: declaramos que a mercadoria
                        desta nota <b>chegou e foi aceita</b>. É o que o fornecedor precisa para encerrar a operação.
                        <br />
                        É um <b>ato fiscal definitivo</b> — depois de confirmada, a nota não pode mais ser recusada.
                    </div>
                )}

                {recusando && (
                    <>
                        {/* Tipo de recusa (pílulas — comportamento de radio) */}
                        <div>
                            <div className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-2">O que aconteceu</div>
                            <div className="flex flex-col sm:flex-row flex-wrap gap-2" role="radiogroup" aria-label="Motivo da recusa">
                                {TIPOS_RECUSA.map(t => {
                                    const ativo = tipoRecusa === t.value;
                                    return (
                                        <button
                                            key={t.value}
                                            type="button"
                                            role="radio"
                                            aria-checked={ativo}
                                            onClick={() => { setTipoRecusa(t.value); setConfirmando(false); }}
                                            className={`w-full sm:w-auto px-4 py-2 min-h-[44px] rounded-full text-sm transition-colors ${
                                                ativo
                                                    ? 'bg-red-600 text-white font-semibold'
                                                    : 'bg-white border border-gray-300 text-gray-700 font-medium hover:bg-gray-50'
                                            }`}
                                        >
                                            {t.curto}
                                        </button>
                                    );
                                })}
                            </div>
                            {escolhido && (
                                <div className="mt-2 text-xs text-gray-600 leading-relaxed">
                                    <span className="font-semibold text-gray-700">{escolhido.label}</span> — {escolhido.explica}
                                </div>
                            )}
                        </div>

                        {/* Justificativa (a SEFAZ exige de 15 a 255 caracteres) */}
                        <div>
                            <label htmlFor="justificativa-manifestacao" className="text-sm font-medium text-gray-700">
                                Justificativa (vai para a Receita)
                            </label>
                            <textarea
                                id="justificativa-manifestacao"
                                value={justificativa}
                                onChange={e => { setJustificativa(e.target.value.slice(0, JUSTIFICATIVA_MAX)); setConfirmando(false); }}
                                rows={3}
                                maxLength={JUSTIFICATIVA_MAX}
                                placeholder={escolhido?.exemplo || 'Escreva o que aconteceu, com data e detalhe.'}
                                className="mt-1 w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                            />
                            <div className="mt-1 flex items-center justify-between gap-2 text-xs">
                                <span className={faltam > 0 ? 'text-amber-700' : 'text-gray-500'}>
                                    {faltam > 0
                                        ? `Faltam ${faltam} ${faltam === 1 ? 'caractere' : 'caracteres'} (mínimo ${JUSTIFICATIVA_MIN})`
                                        : 'Tamanho aceito pela SEFAZ ✓'}
                                </span>
                                <span className={tamanho >= JUSTIFICATIVA_MAX ? 'text-amber-700 font-semibold' : 'text-gray-500'}>
                                    {tamanho}/{JUSTIFICATIVA_MAX}
                                </span>
                            </div>
                        </div>

                        {!tipoRecusa && (
                            <div className="text-xs text-amber-700">Escolha o que aconteceu para liberar a recusa.</div>
                        )}
                    </>
                )}

                {/* Ações — confirmação em 2 passos, sempre dentro da tela */}
                {confirmando ? (
                    <div className={`bg-white border-2 rounded-lg p-3 ${recusando ? 'border-red-400' : 'border-primary'}`}>
                        <div className="text-sm text-gray-800">
                            {recusando ? (
                                <>
                                    Enviar <b>{escolhido?.label}</b> da nota {tipoNotaLabel(nota.tipo)}
                                    {nota.numero ? ` ${nota.numero}` : ''} para a Receita Federal?{' '}
                                    A nota fica marcada como <b>Recusada</b> e <b>não pode ser desfeita pelo app</b>.
                                </>
                            ) : (
                                <>
                                    Confirmar na Receita que recebemos a mercadoria da nota {tipoNotaLabel(nota.tipo)}
                                    {nota.numero ? ` ${nota.numero}` : ''}?{' '}
                                    Depois de enviada, a confirmação <b>não pode ser desfeita</b>.
                                </>
                            )}
                        </div>
                        <div className="flex flex-col md:flex-row gap-3 mt-3">
                            <button
                                onClick={enviar}
                                disabled={enviando || !liberado}
                                className={`w-full md:w-auto px-4 py-3 md:py-2 text-white rounded-full shadow-sm font-semibold text-sm disabled:opacity-50 inline-flex items-center justify-center gap-2 ${
                                    recusando ? 'bg-red-600 hover:bg-red-700' : 'bg-primary hover:bg-primaryDark'
                                }`}
                            >
                                {enviando
                                    ? <Loader2 className="h-4 w-4 animate-spin" />
                                    : (recusando ? <ShieldAlert className="h-4 w-4" /> : <ShieldCheck className="h-4 w-4" />)}
                                {enviando
                                    ? 'Enviando à SEFAZ…'
                                    : (recusando ? 'Sim, recusar na Receita' : 'Sim, confirmar operação')}
                            </button>
                            <button
                                onClick={() => setConfirmando(false)}
                                disabled={enviando}
                                className="w-full md:w-auto px-4 py-3 md:py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm disabled:opacity-50"
                            >
                                Voltar
                            </button>
                        </div>
                    </div>
                ) : (
                    <div className="flex flex-col md:flex-row gap-3">
                        <button
                            onClick={() => setConfirmando(true)}
                            disabled={!liberado}
                            title={!liberado
                                ? (!tipoRecusa ? 'Escolha o que aconteceu' : `Escreva pelo menos ${JUSTIFICATIVA_MIN} caracteres na justificativa`)
                                : undefined}
                            className={`w-full md:w-auto px-4 py-3 md:py-2 text-white rounded-full shadow-sm font-semibold text-sm disabled:opacity-50 inline-flex items-center justify-center gap-2 ${
                                recusando ? 'bg-red-600 hover:bg-red-700' : 'bg-primary hover:bg-primaryDark'
                            }`}
                        >
                            {recusando ? <ShieldAlert className="h-4 w-4" /> : <ShieldCheck className="h-4 w-4" />}
                            {recusando ? 'Revisar e recusar' : 'Revisar e confirmar'}
                        </button>
                        <button
                            onClick={onCancelar}
                            className="w-full md:w-auto px-4 py-3 md:py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm"
                        >
                            Cancelar
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
};

// ═══════════════════════════════════════════════════════════
// CONFERÊNCIA (nota NOVA, com permissão)
// ═══════════════════════════════════════════════════════════
const ConferenciaNota = ({ nota, itensPcp, itensPcpCtl, categorias, categoriasErro, onChanged, onRecarregar }) => {
    const { hasPermission } = useAuth();
    // Recusar é ato fiscal irreversível — permissão própria, espelhando o backend (nome idêntico)
    const podeRecusar = hasPermission('Pode_Recusar_Nota_Fiscal');
    // '' | 'CONFIRMAR' | 'RECUSAR' — o painel de manifestação substitui a conferência enquanto aberto
    const [manifestarAberto, setManifestarAberto] = useState('');
    const jaManifestada = !!nota.manifestacaoTipo;
    const itensNota = useMemo(() => Array.isArray(nota.itens) ? nota.itens : [], [nota]);
    // NFS-e (serviço tomado): não tem vínculo com produto nem entrada no estoque —
    // a conferência vira só "categoria + parcelas + enviar ao CA".
    const ehServico = String(nota.tipo || '').toUpperCase().includes('NFS');

    // Vínculo por item: pré-preenchido quando o backend lembrou
    // vinculoValue = "PROD:<id>" | "PCP:<id>" | '' (string unificada usada pelo combo)
    const [vinculos, setVinculos] = useState(() => itensNota.map(it => ({
        itemId: it.id,
        vinculoValue: it.vinculo?.value || '',
        fator: it.vinculo?.fatorConversao != null ? String(it.vinculo.fatorConversao).replace('.', ',') : '',
        categoria: it.vinculo?.categoria || '', // categoria de custo por item (lembrada quando houver)
        // Escape "Este item não é estoque" — mutuamente exclusivo com o vínculo.
        // Vem preenchido quando a nota já foi conferida assim (backend devolve no GET).
        // `semEstoqueAtivo` separa "marcado" de "motivo escolhido": o botão marca o item,
        // mas o motivo nasce VAZIO — sem ele o item segue pendente (gravar frete como
        // "Serviço" sem querer tirava o valor do registro de motivo).
        semEstoqueAtivo: !!it.semEstoqueMotivo,
        semEstoqueMotivo: it.semEstoqueMotivo || '',
        semEstoqueObs: it.semEstoqueObs || ''
    })));

    // Itens que o BACKEND recusou por falta de destino (HTTP 400 com `itensPendentes`) — Set de itemId.
    const [pendentesBackend, setPendentesBackend] = useState(() => new Set());
    // Itens que o servidor recusou por produto DESATIVADO (400 PRODUTO_INATIVO + `itensPendentes`) — Set de itemId.
    const [inativosBackend, setInativosBackend] = useState(() => new Set());
    // Produtos que o servidor JÁ considera gravados nesta nota (desativado nessa lista = vínculo válido)
    const gravados = useMemo(() => gravadosDaNota(nota), [nota]);
    // Ação em massa: motivo escolhido para marcar todos os itens ainda pendentes
    const [motivoEmMassa, setMotivoEmMassa] = useState('');
    const [obsEmMassa, setObsEmMassa] = useState('');
    // Índice do item com o modal "Criar produto a partir da nota" aberto ('' = fechado)
    const [modalProdutoIdx, setModalProdutoIdx] = useState('');
    // Refs das linhas de item — usados pelo atalho "ir para o primeiro item pendente"
    const refsItens = useRef([]);

    // Parcelas: pré-preenchidas das duplicatas do XML
    const [parcelas, setParcelas] = useState(() => {
        const dups = Array.isArray(nota.duplicatas) ? nota.duplicatas : [];
        if (dups.length > 0) {
            return dups.map(d => ({ dataVencimento: toYMD(d.vencimento), valor: fmt(d.valor), doXml: true }));
        }
        // Sem boleto no XML (compra à vista): usa a data de EMISSÃO da NF (não "hoje"),
        // para a despesa aparecer no Conta Azul com a data da nota.
        return [{ dataVencimento: toYMD(nota.emissao) || hojeYMD(), valor: fmt(nota.valorTotal), doXml: false }];
    });
    // Nota com boleto no XML: mantém as parcelas do XML (não redivide/re-sequencia).
    const temDuplicatasXml = (Array.isArray(nota.duplicatas) ? nota.duplicatas : []).length > 0;
    // Intervalo (dias) entre parcelas geradas manualmente — sequencia as datas.
    const [intervaloDias, setIntervaloDias] = useState(30);

    const [categoriaPadrao, setCategoriaPadrao] = useState('');
    const [observacoes, setObservacoes] = useState('');
    const [enviarCA, setEnviarCA] = useState(true);
    const [gerando, setGerando] = useState(false);
    const [modalCusto, confirmarCusto] = useConfirmarCustoForaDaCurva();
    const [ignorando, setIgnorando] = useState(false);
    // Caminho alternativo: a despesa JÁ está lançada — só anexar a nota nela (não gera despesa)
    const [vincularAberto, setVincularAberto] = useState(false);
    // Caminho alternativo 2: entrada SEM pagamento (bonificação/amostra/troca/comodato — não gera despesa)
    const [entradaAberta, setEntradaAberta] = useState(false);

    // Condição de pagamento (forma + banco) — obrigatória ao enviar ao CA.
    // "Já paguei" (compra à vista) marca a despesa como QUITADA no Conta Azul.
    const [modoPagamento, setModoPagamento] = useState('DDA'); // 'DDA' (ainda vou pagar) | 'PAGO' (já paguei)
    const [dataPagamento, setDataPagamento] = useState(() => toYMD(nota.emissao) || hojeYMD());
    const [metodoPagamento, setMetodoPagamento] = useState(''); // vazio = força escolha consciente
    const [contaFinanceiraCaId, setContaFinanceiraCaId] = useState('');
    const [opcoesBaixa, setOpcoesBaixa] = useState({ contasFinanceiras: [], metodosPagamento: [] });
    const [loadingOpcoes, setLoadingOpcoes] = useState(false);
    const [opcoesCarregadas, setOpcoesCarregadas] = useState(false);
    // Falha ao buscar bancos/formas do CA. É estado próprio (e não "ausência de carregadas")
    // porque é ELE que encerra a tentativa — ver o laço descrito abaixo.
    const [opcoesErro, setOpcoesErro] = useState(false);
    // Tentativa em andamento num REF, não em estado: `loadingOpcoes` nas dependências era
    // metade do laço (voltar para false re-disparava o effect).
    const buscandoOpcoesRef = useRef(false);
    const pago = enviarCA && modoPagamento === 'PAGO';

    // Carrega bancos + formas do CA quando a despesa vai ao CA (forma+banco são obrigatórios).
    //
    // ⚠️ LAÇO INFINITO CORRIGIDO (08/2026): antes o `catch` só mostrava o toast — não marcava
    // a tentativa como concluída. Como o `finally` devolvia `loadingOpcoes` a false e essa
    // variável estava nas dependências, o effect re-disparava sem parar: com o token do CA
    // inválido o QA registrou 1022 chamadas a GET /api/contas-pagar e uma PILHA de toasts que
    // cobria a tela inteira no celular. Agora a falha encerra a tentativa (`opcoesErro`), o
    // toast tem `id` fixo (react-hot-toast não empilha o mesmo id) e o usuário reexecuta
    // pelo botão "Tentar de novo".
    useEffect(() => {
        if (!enviarCA || opcoesCarregadas || opcoesErro || buscandoOpcoesRef.current) return;
        buscandoOpcoesRef.current = true;
        setLoadingOpcoes(true);
        contasPagarService.opcoesBaixa()
            .then(op => {
                const cf = Array.isArray(op?.contasFinanceiras) ? op.contasFinanceiras : [];
                const mp = Array.isArray(op?.metodosPagamento) ? op.metodosPagamento : [];
                setOpcoesBaixa({ contasFinanceiras: cf, metodosPagamento: mp });
                const padrao = cf.find(c => c.padrao) || cf[0];
                setContaFinanceiraCaId(prev => prev || padrao?.id || ''); // banco padrão pré-selecionado
                setOpcoesCarregadas(true);
                setOpcoesErro(false);
            })
            .catch(() => {
                setOpcoesErro(true); // ENCERRA a tentativa — sem isto o effect re-dispara para sempre
                toast.error('Não consegui carregar os bancos e formas de pagamento.', { id: 'opcoes-baixa-erro' });
            })
            .finally(() => {
                buscandoOpcoesRef.current = false;
                setLoadingOpcoes(false);
            });
    }, [enviarCA, opcoesCarregadas, opcoesErro]);

    // "Tentar de novo" — única forma de repetir a busca depois de uma falha
    const recarregarOpcoesBaixa = () => { setOpcoesErro(false); };

    const setVinculo = (idx, patch) => {
        setVinculos(prev => prev.map((v, i) => (i === idx ? { ...v, ...patch } : v)));
        // Qualquer edição na linha limpa a marcação de pendência que veio do backend
        const id = vinculos[idx]?.itemId;
        const sem = (prev) => {
            if (!id || !prev.has(id)) return prev;
            const n = new Set(prev); n.delete(id); return n;
        };
        setPendentesBackend(sem);
        setInativosBackend(sem);
    };

    // ── Destino do item: vincular produto e "não é estoque" são MUTUAMENTE EXCLUSIVOS ──
    // Vincular (ou criar produto novo) apaga a marcação; marcar "não é estoque" apaga o vínculo.
    const escolherProduto = (idx, val) =>
        setVinculo(idx, { vinculoValue: val, semEstoqueAtivo: false, semEstoqueMotivo: '', semEstoqueObs: '' });

    // O produto novo JÁ foi criado no cadastro pelo ModalCriarProdutoNota (POST criar-produto):
    // aqui só vinculamos o item a ele. O fator digitado no modal vai para a coluna "Conversão".
    const produtoCriado = (idx, opcao, fator) =>
        setVinculo(idx, { vinculoValue: opcao.value, fator: fator || '1', semEstoqueAtivo: false, semEstoqueMotivo: '', semEstoqueObs: '' });

    // Escolha de produto JÁ existente (combo ou "usar existente"): trata produto desativado e pergunta o
    // fator quando a unidade da nota difere da do produto. `fator == null` = só trocou o vínculo.
    const [escolherProdutoExistente, dialogoEscolhaProduto] = useEscolhaProduto({
        itensPcp,
        ctl: itensPcpCtl,
        lembrado: (idx) => itensNota[idx]?.vinculo,
        gravados,
        aplicar: (idx, opcao, fator) => (fator == null ? escolherProduto(idx, opcao.value) : produtoCriado(idx, opcao, fator))
    });

    // Marca o item SEM escolher motivo — ele fica pendente até a pessoa escolher.
    const marcarSemEstoque = (idx) =>
        setVinculo(idx, { semEstoqueAtivo: true, semEstoqueMotivo: '', semEstoqueObs: '', vinculoValue: '', fator: '' });

    // Trocar para OUTRO preserva o texto já digitado; sair de OUTRO limpa (o campo some).
    const definirMotivoSemEstoque = (idx, motivo) =>
        setVinculo(idx, motivo === 'OUTRO'
            ? { semEstoqueAtivo: true, semEstoqueMotivo: motivo }
            : { semEstoqueAtivo: true, semEstoqueMotivo: motivo, semEstoqueObs: '' });

    const desmarcarSemEstoque = (idx) =>
        setVinculo(idx, { semEstoqueAtivo: false, semEstoqueMotivo: '', semEstoqueObs: '' });

    const setParcela = (idx, campo, valor) =>
        setParcelas(prev => prev.map((p, i) => (i === idx ? { ...p, [campo]: valor } : p)));

    const totalNota = Number(nota.valorTotal || 0);

    // Gera `qtd` parcelas iguais (somando o total da nota), com datas em sequência a partir de `base`.
    const gerarParcelasSeq = (qtd, base) => {
        const valores = dividirValores(qtd, totalNota);
        return Array.from({ length: qtd }, (_, i) => ({
            dataVencimento: i === 0 ? base : addDiasYMD(base, intervaloDias * i),
            valor: fmt(valores[i]),
            doXml: false
        }));
    };

    // + parcela: nota do XML só acrescenta uma vazia; nas demais, redivide igual e sequencia as datas.
    const addParcela = () => setParcelas(prev => {
        if (temDuplicatasXml) return [...prev, { dataVencimento: hojeYMD(), valor: '', doXml: false }];
        const base = prev[0]?.dataVencimento || toYMD(nota.emissao) || hojeYMD();
        return gerarParcelasSeq(prev.length + 1, base);
    });

    const removeParcela = (idx) => setParcelas(prev => {
        const rest = prev.filter((_, i) => i !== idx);
        if (temDuplicatasXml || rest.length === 0) return rest;
        const base = rest[0]?.dataVencimento || toYMD(nota.emissao) || hojeYMD();
        return gerarParcelasSeq(rest.length, base);
    });

    // Ao terminar de digitar o valor de uma parcela, o SALDO restante se divide nas parcelas SEGUINTES.
    const redistribuirSaldo = (idx) => {
        if (temDuplicatasXml) return;
        setParcelas(prev => {
            const restantes = prev.length - (idx + 1);
            if (restantes <= 0) return prev;
            const usado = prev.slice(0, idx + 1).reduce((s, p) => s + parseNum(p.valor), 0);
            const valores = dividirValores(restantes, Math.max(0, round2(totalNota - usado)));
            return prev.map((p, i) => (i > idx ? { ...p, valor: fmt(valores[i - idx - 1]) } : p));
        });
    };

    // Muda o intervalo (dias) e re-sequencia as datas a partir da 1ª parcela (mantém os valores).
    const aplicarIntervalo = (dias) => {
        const n = Math.max(0, parseInt(dias, 10) || 0);
        setIntervaloDias(n);
        if (temDuplicatasXml) return;
        setParcelas(prev => prev.map((p, i) => (
            i === 0 ? p : { ...p, dataVencimento: addDiasYMD(prev[0]?.dataVencimento || toYMD(nota.emissao) || hojeYMD(), n * i) }
        )));
    };

    const somaParcelas = parcelas.reduce((s, p) => s + parseNum(p.valor), 0);
    const somaDiverge = Math.abs(somaParcelas - totalNota) > 0.01;

    // categoriaCaId a partir do nome da categoria (null se for texto livre fora da lista do CA)
    const caIdDaCategoria = useCallback(
        (nome) => (nome ? (categorias.find(c => c.nome === nome)?.id ?? null) : null),
        [categorias]
    );

    // Rateio ao vivo, agrupado por categoria efetiva (item.categoria || padrão)
    const { rateio, semCategoria } = useMemo(
        () => calcularRateio(
            itensNota.map((it, i) => ({ vProd: Number(it.valorTotal || 0), categoria: vinculos[i]?.categoria || '' })),
            totalNota,
            categoriaPadrao
        ),
        [itensNota, vinculos, totalNota, categoriaPadrao]
    );

    const infoItem = (idx) => {
        const it = itensNota[idx];
        const v = vinculos[idx];
        const opcao = itensPcp.find(p => String(p.value) === String(v.vinculoValue));
        const unidadeNossa = opcao?.unidade || '?';
        const vinculado = !!v.vinculoValue;
        const semEstoque = !!v.semEstoqueAtivo || !!v.semEstoqueMotivo;
        const fator = parseFator(v.fator);
        const entrada = fator > 0 ? Number(it.quantidade || 0) * fator : 0;
        const custo = entrada > 0 ? Number(it.valorTotal || 0) / entrada : 0;
        // Esse item vai mesmo somar estoque? A opção do combo traz `controlaEstoque` (o produto recém-criado
        // já vem com o valor efetivo). Opção sem o campo = desconhecido (null) e o texto continua otimista.
        const controlaEstoqueItem = opcao?.controlaEstoque ?? null;
        // O que falta neste item para ele ter um DESTINO válido ('' = está resolvido)
        let pendencia = '';
        if (semEstoque) {
            if (!v.semEstoqueMotivo) {
                pendencia = 'Escolha o motivo: o que é este item, se não é estoque?';
            } else if (v.semEstoqueMotivo === 'OUTRO' && !String(v.semEstoqueObs || '').trim()) {
                pendencia = 'Explique em poucas palavras o que é este item.';
            }
        } else if (v.vinculoValue) {
            // Produto DESATIVADO (ex.: sugestão lembrada do de-para): o servidor recusa vínculo novo a ele.
            // Escolher o mesmo produto de novo no combo abre o "Ativar para usar?"; ou escolher outro.
            // Exceto se o servidor já tem este produto gravado nesta nota (aí o desativado é vínculo válido).
            if (inativoBloqueante(opcao, gravados)) pendencia = 'Produto desativado: escolha-o de novo para ativar (quem tem a permissão de Produtos) ou escolha outro.';
            else if (fator <= 0) pendencia = problemaFator(v.fator) || 'Informe a conversão de quantidade.';
        } else {
            pendencia = 'Escolha o nosso produto ou marque "Este item não é estoque".';
        }
        return { it, v, opcao, unidadeNossa, vinculado, semEstoque, fator, entrada, custo, pendencia, controlaEstoqueItem };
    };

    // Itens sem destino definido (só NF-e de produto — NFS-e não tem vínculo/estoque)
    const pendentes = useMemo(() => {
        if (ehServico) return [];
        return itensNota
            .map((_, i) => i)
            .filter(i => !!infoItem(i).pendencia);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [itensNota, vinculos, itensPcp, ehServico]);

    const temPendencia = pendentes.length > 0;
    const rotuloPendencia = `${pendentes.length} ${pendentes.length === 1 ? 'item sem destino' : 'itens sem destino'}`;

    const irParaPrimeiroPendente = () => {
        const el = refsItens.current[pendentes[0]];
        if (el?.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };

    // Validação dos destinos — comum aos DOIS fluxos que somam estoque (gerar conta e registrar entrada)
    const validarVinculos = () => {
        if (ehServico) return '';
        for (let i = 0; i < vinculos.length; i++) {
            const { it, pendencia } = infoItem(i);
            if (pendencia) return `Item "${it.descricao || i + 1}": ${pendencia}`;
        }
        return '';
    };

    // Payload de itens (destino + conversão) — MESMO formato no gerar-conta e no registrar-entrada
    const montarItensBase = () => vinculos.map(v => ({
        itemId: v.itemId,
        // Produto novo já foi criado no cadastro pelo modal — chega aqui como vínculo comum ('PROD:<id>').
        vinculo: v.semEstoqueMotivo ? null : (v.vinculoValue || null),
        fatorConversao: !v.semEstoqueMotivo && parseFator(v.fator) > 0 ? parseFator(v.fator) : null,
        semEstoqueMotivo: v.semEstoqueMotivo || null,
        semEstoqueObs: v.semEstoqueMotivo === 'OUTRO' ? (String(v.semEstoqueObs || '').trim() || null) : null
    }));

    // Ação em massa — marca TODOS os itens ainda pendentes com o mesmo motivo (resolvido no payload).
    const marcarRestantesSemEstoque = () => {
        if (!motivoEmMassa) { toast.error('Escolha o motivo antes de marcar os itens.'); return; }
        if (motivoEmMassa === 'OUTRO' && !obsEmMassa.trim()) {
            toast.error('O motivo "Outro" precisa de uma explicação curta.');
            return;
        }
        const alvos = pendentes;
        if (alvos.length === 0) return;
        const rotulo = motivoSemEstoqueLabel(motivoEmMassa);
        const ok = window.confirm(
            `Marcar ${alvos.length} ${alvos.length === 1 ? 'item' : 'itens'} como "não é estoque" (${rotulo})?\n\n` +
            'Esses itens NÃO vão somar estoque nem gerar custo de produto — só entram na despesa.'
        );
        if (!ok) return;
        const set = new Set(alvos);
        setVinculos(prev => prev.map((v, i) => (set.has(i)
            ? { ...v, semEstoqueAtivo: true, semEstoqueMotivo: motivoEmMassa, semEstoqueObs: motivoEmMassa === 'OUTRO' ? obsEmMassa.trim() : '', vinculoValue: '', fator: '' }
            : v)));
        setPendentesBackend(new Set());
        setInativosBackend(new Set());
        toast.success(`${alvos.length} ${alvos.length === 1 ? 'item marcado' : 'itens marcados'} como "não é estoque" (${rotulo}).`);
    };

    // Backend recusou por falta de destino (HTTP 400 + `itensPendentes`): destaca EXATAMENTE
    // as linhas que ele apontou, rola até a primeira e avisa. → true se tratou o erro aqui.
    const tratarErroDestino = (e) => {
        const dados = e?.response?.data;
        if (dados?.codigo === 'PRODUTO_INATIVO') {
            const ids = avisarProdutoInativo(dados);
            setInativosBackend(ids);
            setPendentesBackend(new Set());
            const primeiro = itensNota.findIndex(it => ids.has(it.id));
            const el = primeiro >= 0 ? refsItens.current[primeiro] : null;
            if (el?.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            return true;
        }
        const lista = Array.isArray(dados?.itensPendentes) ? dados.itensPendentes : [];
        if (lista.length === 0) return false;
        const ids = new Set(lista.map(p => p?.id).filter(Boolean));
        setPendentesBackend(ids);
        setInativosBackend(new Set());
        const nomes = lista
            .slice(0, 3)
            .map(p => String(p?.descricao || p?.codigoFornecedor || '').trim() || 'item sem descrição');
        const resto = lista.length - nomes.length;
        toast.error(
            `${dados?.error || 'Há itens sem destino definido.'} (${lista.length}): ${nomes.join(' · ')}${resto > 0 ? ` e mais ${resto}` : ''}`,
            { duration: 9000 }
        );
        const primeiro = itensNota.findIndex(it => ids.has(it.id));
        const el = primeiro >= 0 ? refsItens.current[primeiro] : null;
        if (el?.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return true;
    };

    // Usado pelo painel "Registrar entrada (sem pagamento)": valida e devolve os itens p/ somar no estoque
    const obterItensEntrada = () => {
        const erro = validarVinculos();
        if (erro) { irParaPrimeiroPendente(); return { erro }; }
        return { itens: montarItensBase() };
    };

    const gerar = async () => {
        if (parcelas.length === 0 || parcelas.some(p => !p.dataVencimento || parseNum(p.valor) <= 0)) {
            toast.error('Preencha data e valor de todas as parcelas.');
            return;
        }
        if (somaDiverge) {
            toast.error(`A soma das parcelas (R$ ${fmt(somaParcelas)}) não bate com o valor da nota (R$ ${fmt(totalNota)}).`);
            return;
        }
        // Todo item precisa de um DESTINO (produto vinculado, produto novo, ou "não é estoque")
        const erroVinculos = validarVinculos();
        if (erroVinculos) {
            toast.error(erroVinculos);
            irParaPrimeiroPendente();
            return;
        }
        // Se vai registrar forma de pagamento e banco, todo grupo do rateio precisa ter categoria da lista (com id)
        if (enviarCA) {
            if (semCategoria) {
                toast.error('Defina a categoria de custo dos itens (ou a categoria padrão) antes de registrar a forma de pagamento.');
                return;
            }
            const semCa = rateio.find(g => caIdDaCategoria(g.categoria) == null);
            if (semCa) {
                toast.error(`A categoria "${semCa.categoria || 'sem categoria'}" não está na lista de categorias. Escolha uma categoria da lista ou desmarque "Registrar forma de pagamento e banco".`);
                return;
            }
        }
        // Forma + banco são obrigatórios quando "Registrar forma de pagamento e banco" está marcado
        if (enviarCA) {
            if (!metodoPagamento) { toast.error('Escolha a forma de pagamento.'); return; }
            if (!contaFinanceiraCaId) { toast.error('Escolha o banco/caixa da despesa.'); return; }
            if (pago && !dataPagamento) { toast.error('Informe a data do pagamento.'); return; }
        }
        setGerando(true);
        try {
            const itensPayload = montarItensBase().map((base, i) => ({
                ...base,
                categoria: vinculos[i]?.categoria || null,
                categoriaCaId: caIdDaCategoria(vinculos[i]?.categoria)
            }));
            const r = await gravarComAvisoDeCusto({
                confirmar: confirmarCusto,
                avaliar: () => notasEntradaService.avaliarCusto(nota.id, { itens: itensPayload, modo: 'GERAR_CONTA' }),
                gravar: (confirmado) => notasEntradaService.gerarConta(nota.id, {
                categoriaPadrao: categoriaPadrao || undefined,
                categoriaPadraoCaId: caIdDaCategoria(categoriaPadrao),
                enviarCA,
                observacoes: observacoes.trim() || undefined,
                metodoPagamento: enviarCA ? metodoPagamento : undefined,
                contaFinanceiraCaId: enviarCA ? contaFinanceiraCaId : undefined,
                pago: pago || undefined,
                dataPagamento: pago ? dataPagamento : undefined,
                parcelas: parcelas.map(p => ({ valor: parseNum(p.valor), dataVencimento: p.dataVencimento })),
                itens: itensPayload,
                ...(confirmado ? { confirmarCustoForaDaCurva: true } : {})
                })
            });
            if (r.cancelado) return;   // "Voltar e corrigir": nada foi gravado
            const resp = r.resposta;
            toast.success(
                <span>
                    {pago ? 'Conta a Pagar gerada como PAGA!' : 'Conta a Pagar gerada!'}{' '}
                    <a href="/contas-pagar" className="font-semibold underline">Abrir Contas a Pagar</a>
                </span>,
                { duration: 8000 }
            );
            // Itens somados no estoque — resp.estoque = [{ nome, unidade, quantidade, destino }]
            toastEstoque(resp?.estoque);
            toastProdutosCriados(resp?.produtosCriados);
            for (const aviso of [...(resp?.avisos || []), ...(resp?.estoqueAvisos || [])]) {
                toast(aviso, { icon: '⚠️', duration: 8000 });
            }
            // A confirmação automática na SEFAZ não saiu — dá para confirmar na mão pelo botão do detalhe
            if (resp?.manifestacaoAviso) toast(resp.manifestacaoAviso, { icon: '⚠️', duration: 10000 });
            onChanged();
        } catch (e) {
            if (!tratarErroDestino(e)) toast.error(e.response?.data?.error || 'Erro ao gerar a Conta a Pagar');
        } finally {
            setGerando(false);
        }
    };

    const ignorar = async () => {
        if (!window.confirm('Ignorar esta nota? Ela não vai gerar despesa (dá para reativar depois na aba Ignoradas).')) return;
        setIgnorando(true);
        try {
            await notasEntradaService.ignorar(nota.id);
            toast.success('Nota ignorada.');
            onChanged();
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao ignorar a nota');
        } finally {
            setIgnorando(false);
        }
    };

    // Caminho 2: a despesa já existe no Contas a Pagar — o painel substitui a conferência.
    if (vincularAberto) {
        return (
            <div className="p-4 md:p-5">
                <PainelVincularParcelas
                    nota={nota}
                    onCancelar={() => setVincularAberto(false)}
                    onChanged={onChanged}
                />
            </div>
        );
    }

    // Caminho 2b: manifestação do destinatário (confirmar / recusar na Receita) — ato fiscal,
    // não depende de item nem de parcela, então o painel substitui a conferência inteira.
    if (manifestarAberto) {
        return (
            <div className="p-4 md:p-5">
                <PainelManifestacao
                    nota={nota}
                    modo={manifestarAberto}
                    onCancelar={() => setManifestarAberto('')}
                    onChanged={onChanged}
                    // A SEFAZ não aceitou: fecha o painel (para a conferência e a tarja âmbar
                    // voltarem à tela) e recarrega a nota, que continua ABERTA.
                    onFalha={() => { setManifestarAberto(''); onRecarregar?.(); }}
                />
            </div>
        );
    }

    // Caminho 3: entrada sem pagamento — o painel abre ABAIXO da seção de itens, que CONTINUA
    // visível e editável (os vínculos definem o que soma no estoque). Só parcelas/categoria/
    // forma de pagamento somem — ver o return principal (`entradaAberta`).

    return (
        <div className="p-4 md:p-5 space-y-4">
            {modalCusto}
            {dialogoEscolhaProduto}
            {/* Tentativa de manifestação recusada pela SEFAZ deixa a nota em NOVA — ou seja,
                nesta tela. É aqui que o usuário precisa ver o que aconteceu. */}
            {!entradaAberta && <ManifestacoesRecusadas nota={nota} />}

            {/* Sugestão: a natureza da operação indica nota sem pagamento (bonificação, troca…) */}
            {!entradaAberta && nota.motivoSugerido && (
                <div className="bg-purple-50 border border-purple-200 rounded-lg p-3 text-sm text-purple-900 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <span>
                        Esta nota parece ser <span className="font-semibold">{motivoEntradaLabel(nota.motivoSugerido) || 'entrada sem pagamento'}</span>
                        {nota.naturezaOperacao ? ` (${nota.naturezaOperacao})` : ''} — ela não deveria gerar pagamento.
                    </span>
                    <button
                        onClick={() => setEntradaAberta(true)}
                        className="shrink-0 self-start sm:self-auto px-3 py-2 min-h-[44px] sm:min-h-0 sm:py-1.5 bg-white border border-purple-300 text-purple-700 hover:bg-purple-100/60 rounded-full font-semibold text-xs inline-flex items-center gap-1.5"
                    >
                        <PackageCheck className="h-3.5 w-3.5" /> Registrar entrada sem pagamento
                    </button>
                </div>
            )}

            {/* Observações da nota (infCpl) */}
            <ObservacoesNota observacoes={nota.observacoes} />

            {/* Itens da nota → nossos produtos (NFS-e: só o serviço + categoria).
                Fica visível também com o painel "Registrar entrada" aberto — os vínculos definem
                o que soma no estoque (NFS-e não tem estoque, então some nesse caso). */}
            {!(entradaAberta && ehServico) && (
            <div>
                <div className="flex flex-wrap items-center gap-2 mb-2">
                    <div className="text-xs font-bold uppercase tracking-widest text-gray-600">
                        {ehServico ? 'Serviço da nota' : 'Itens da nota → destino de cada item'}
                    </div>
                    {!ehServico && itensNota.length > 0 && (
                        temPendencia
                            ? <span className="px-2 py-1 text-xs font-semibold rounded-full bg-amber-100 text-amber-700">{rotuloPendencia}</span>
                            : <span className="px-2 py-1 text-xs font-semibold rounded-full bg-green-100 text-green-800">todos os itens com destino ✓</span>
                    )}
                </div>

                {/* Ação em massa — evita travar a conferência de nota "sem estoque" (combustível, frete…) */}
                {!ehServico && temPendencia && itensNota.length > 0 && (
                    <div className="mb-3 bg-white border border-amber-300 rounded-xl shadow-sm p-3 space-y-2">
                        <div className="text-sm text-gray-700">
                            <span className="font-semibold">{rotuloPendencia}.</span>{' '}
                            Se esta nota não é de mercadoria (combustível, frete, serviço…), resolva tudo de uma vez:
                        </div>
                        <div className="flex flex-col md:flex-row md:items-end gap-2">
                            <div className="flex-1 min-w-0">
                                <label className="text-xs font-medium text-gray-500">Motivo aplicado a todos</label>
                                <SelectBusca
                                    value={motivoEmMassa}
                                    onChange={e => setMotivoEmMassa(e.target.value)}
                                    className="mt-1 w-full md:max-w-xs"
                                >
                                    <option value="">Selecionar…</option>
                                    {MOTIVOS_SEM_ESTOQUE.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
                                </SelectBusca>
                            </div>
                            {motivoEmMassa === 'OUTRO' && (
                                <div className="flex-1 min-w-0">
                                    <label className="text-xs font-medium text-gray-500">O que são estes itens?</label>
                                    <input
                                        value={obsEmMassa}
                                        onChange={e => setObsEmMassa(e.target.value)}
                                        placeholder="Ex.: material de escritório"
                                        maxLength={120}
                                        className="mt-1 w-full min-h-[44px] border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                                    />
                                </div>
                            )}
                            <button
                                type="button"
                                onClick={marcarRestantesSemEstoque}
                                disabled={!motivoEmMassa || (motivoEmMassa === 'OUTRO' && !obsEmMassa.trim())}
                                className="w-full md:w-auto shrink-0 px-4 py-3 md:py-2 min-h-[44px] bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-semibold text-sm disabled:opacity-50"
                            >
                                Marcar os {pendentes.length} restantes como "não é estoque"
                            </button>
                        </div>
                    </div>
                )}

                <div className="space-y-3">
                    {itensNota.length === 0 && (
                        <div className="text-sm text-gray-400 border border-gray-200 rounded-lg p-3">Nenhum item encontrado no XML desta nota.</div>
                    )}
                    {itensNota.map((it, idx) => {
                        const { v, vinculado, semEstoque, unidadeNossa, fator, entrada, custo, pendencia, controlaEstoqueItem } = infoItem(idx);
                        const lembrado = !!it.vinculo?.lembrado;
                        const inativoRecusado = inativosBackend.has(it.id);
                        const apontadoPeloBackend = pendentesBackend.has(it.id) || inativoRecusado;
                        if (ehServico) {
                            return (
                                <div key={it.id} className="rounded-lg p-3 md:p-4 border border-gray-200">
                                    <div className="text-sm font-medium text-gray-900 whitespace-pre-wrap break-words">
                                        {it.descricao || `Serviço ${it.numeroItem || idx + 1}`}
                                    </div>
                                    <div className="text-xs text-gray-500 mt-0.5">Valor: R$ {fmt(it.valorTotal)}</div>
                                    <div className="mt-3">
                                        <div className="flex items-center gap-2">
                                            <label className="text-xs font-medium text-gray-500">Categoria de custo</label>
                                            {String(it.vinculo?.categoria || '').trim() && (
                                                <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded-full bg-green-100 text-green-800">lembrado ✓</span>
                                            )}
                                        </div>
                                        <SelectCategoria
                                            value={v.categoria}
                                            onChange={val => setVinculo(idx, { categoria: val })}
                                            categorias={categorias}
                                            categoriasErro={categoriasErro}
                                            placeholder="Usar categoria padrão…"
                                            className="mt-1 md:max-w-md"
                                        />
                                    </div>
                                </div>
                            );
                        }
                        return (
                            <div
                                key={it.id}
                                ref={el => { refsItens.current[idx] = el; }}
                                className={`rounded-lg p-3 md:p-4 border ${
                                    apontadoPeloBackend
                                        ? 'border-red-300 bg-red-50 ring-1 ring-red-300'
                                        : pendencia
                                            ? 'border-amber-300 bg-amber-50'
                                            : 'border-gray-200'
                                }`}
                            >
                                <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-1">
                                    <div className="min-w-0">
                                        <div className="text-sm font-medium text-gray-900">{it.descricao || `Item ${it.numeroItem || idx + 1}`}</div>
                                        <div className="text-xs text-gray-500">
                                            {it.codigoFornecedor ? `cód. do fornecedor ${it.codigoFornecedor} · ` : ''}
                                            {it.cfop ? `CFOP ${it.cfop} · ` : ''}
                                            {fmtQtd(it.quantidade)} {it.unidade || 'un'} × R$ {fmt(it.valorUnitario)} = R$ {fmt(it.valorTotal)}
                                        </div>
                                        {String(it.infAdProd || '').trim() && (
                                            <div className="text-xs text-gray-400 mt-0.5 whitespace-pre-wrap break-words">{String(it.infAdProd).trim()}</div>
                                        )}
                                    </div>
                                    {pendencia ? (
                                        <span className="shrink-0 self-start px-2 py-1 text-xs font-semibold rounded-full bg-amber-100 text-amber-700 whitespace-nowrap">sem destino</span>
                                    ) : semEstoque ? (
                                        <span className="shrink-0 self-start px-2 py-1 text-xs font-semibold rounded-full bg-gray-100 text-gray-700 whitespace-nowrap">não é estoque</span>
                                    ) : lembrado ? (
                                        <span className="shrink-0 self-start px-2 py-1 text-xs font-semibold rounded-full bg-green-100 text-green-800 whitespace-nowrap">vínculo lembrado ✓</span>
                                    ) : (
                                        <span className="shrink-0 self-start px-2 py-1 text-xs font-semibold rounded-full bg-green-100 text-green-800 whitespace-nowrap">destino definido ✓</span>
                                    )}
                                </div>

                                {/* O que falta neste item — o aviso do backend aparece mesmo que
                                    a tela ache que está tudo certo (ele é a palavra final). */}
                                {apontadoPeloBackend ? (
                                    <div className="mt-2 text-xs font-medium text-red-700">
                                        {inativoRecusado
                                            ? 'O sistema recusou este item: o produto escolhido está desativado. Ative-o em Produtos (ou escolha outro) e envie de novo.'
                                            : 'O sistema recusou este item por falta de destino.'}
                                        {inativoRecusado ? '' : (pendencia ? ` ${pendencia}` : ' Confira o destino e envie de novo.')}
                                    </div>
                                ) : pendencia ? (
                                    <div className="mt-2 text-xs font-medium text-amber-800">{pendencia}</div>
                                ) : null}

                                {/* Como esta nota foi conferida antes (backend devolve ao reabrir) */}
                                {semEstoque && it.semEstoqueMarcadoEm && (
                                    <div className="mt-2 text-xs text-gray-500">
                                        marcado como "não é estoque"
                                        {it.semEstoqueMarcadoPorNome ? ` por ${it.semEstoqueMarcadoPorNome}` : ''}
                                        {` em ${fmtDataHoraAno(it.semEstoqueMarcadoEm)}`}
                                    </div>
                                )}

                                {/* ── DESTINO DO ITEM (mock aprovado: 3 destinos, só 3) ──
                                    Vincular a um produto / Criar produto novo / Não é estoque. */}
                                <div className="mt-3 text-xs font-semibold text-gray-700">O que fazer com este item?</div>
                                <div className="mt-1.5 flex flex-wrap gap-1.5">
                                    <button
                                        type="button"
                                        onClick={() => { if (semEstoque) desmarcarSemEstoque(idx); }}
                                        className={`px-3 py-2 min-h-[44px] rounded-full text-xs font-semibold border inline-flex items-center gap-1.5 ${!semEstoque ? 'bg-primary border-primary text-white' : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'}`}
                                    >
                                        <Link2 className="h-3.5 w-3.5" /> Vincular a um produto
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setModalProdutoIdx(idx)}
                                        className="px-3 py-2 min-h-[44px] rounded-full text-xs font-semibold border inline-flex items-center gap-1.5 bg-white border-gray-300 text-gray-700 hover:bg-gray-50"
                                    >
                                        <Plus className="h-3.5 w-3.5" /> Criar produto novo
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => marcarSemEstoque(idx)}
                                        className={`px-3 py-2 min-h-[44px] rounded-full text-xs font-semibold border inline-flex items-center gap-1.5 ${semEstoque ? 'bg-gray-700 border-gray-700 text-white' : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-50'}`}
                                    >
                                        <Unlink className="h-3.5 w-3.5" /> Não é estoque
                                    </button>
                                </div>

                                {semEstoque ? (
                                    <div className="mt-2 bg-gray-50 border border-gray-200 rounded-lg p-3">
                                        <div className="flex flex-col md:flex-row md:items-end gap-2">
                                            <div className="flex-1 min-w-0">
                                                <label className="text-xs font-medium text-gray-500">Este item não é estoque — por quê?</label>
                                                <SelectBusca
                                                    value={v.semEstoqueMotivo}
                                                    onChange={e => definirMotivoSemEstoque(idx, e.target.value)}
                                                    className="mt-1 w-full md:max-w-xs"
                                                >
                                                    <option value="">Escolher o motivo…</option>
                                                    {MOTIVOS_SEM_ESTOQUE.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
                                                </SelectBusca>
                                            </div>
                                            {v.semEstoqueMotivo === 'OUTRO' && (
                                                <div className="flex-1 min-w-0">
                                                    <label className="text-xs font-medium text-gray-500">O que é este item?</label>
                                                    <input
                                                        value={v.semEstoqueObs || ''}
                                                        onChange={e => setVinculo(idx, { semEstoqueObs: e.target.value })}
                                                        placeholder="Ex.: material de escritório"
                                                        maxLength={120}
                                                        className={`mt-1 w-full min-h-[44px] border rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none ${String(v.semEstoqueObs || '').trim() ? 'border-gray-300' : 'border-amber-300'}`}
                                                    />
                                                </div>
                                            )}
                                        </div>
                                        <div className="mt-2 text-xs text-gray-600">
                                            Não soma estoque nem gera custo de produto — só entra na despesa.
                                        </div>
                                    </div>
                                ) : (
                                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mt-2">
                                    {/* Nosso produto */}
                                    <div>
                                        <label className="text-xs font-medium text-gray-500">Nosso produto</label>
                                        <ComboProduto
                                            value={v.vinculoValue || ''}
                                            itens={itensPcp}
                                            invalido={!vinculado}
                                            onSelect={val => escolherProdutoExistente(idx, it, val, v.vinculoValue)}
                                            onCriarNovo={() => setModalProdutoIdx(idx)}
                                            onAbrir={itensPcpCtl?.recarregar}
                                            carregando={!!itensPcpCtl?.carregando}
                                        />
                                    </div>

                                    {/* Conversão — só pede quando a unidade da nota difere da nossa */}
                                    <div>
                                        <label className="text-xs font-medium text-gray-500">Conversão de quantidade</label>
                                        <div className="mt-1 flex items-center gap-2 text-sm text-gray-700 min-h-[38px]">
                                            <span className="whitespace-nowrap">1 {it.unidade || 'un'} =</span>
                                            <input
                                                value={v.fator}
                                                onChange={e => setVinculo(idx, { fator: e.target.value })}
                                                placeholder="?"
                                                inputMode="decimal"
                                                disabled={!vinculado}
                                                className={`w-20 border rounded px-2 py-2 text-sm text-right bg-white focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none disabled:bg-gray-50 disabled:text-gray-400 ${vinculado ? 'border-gray-300' : 'border-amber-300'}`}
                                            />
                                            <span className="truncate">{unidadeNossa}</span>
                                        </div>
                                        <FatorEntendido texto={v.fator} discreto />
                                    </div>

                                    {/* Entrada convertida */}
                                    <div>
                                        <label className="text-xs font-medium text-gray-500">Entrada convertida</label>
                                        <div className="mt-1 text-sm min-h-[38px] flex items-center flex-wrap">
                                            {!vinculado ? (
                                                <span className="text-amber-800">— falta escolher o destino deste item</span>
                                            ) : fator <= 0 ? (
                                                <span className="text-amber-800">— informe a conversão</span>
                                            ) : (
                                                <>
                                                    <span className="font-semibold text-gray-900">{fmtQtd(entrada)} {unidadeNossa}</span>
                                                    {controlaEstoqueItem === false ? (
                                                        <span className="text-gray-500 font-medium ml-1.5">→ só despesa, não soma estoque</span>
                                                    ) : (
                                                        <span className="text-green-700 font-medium ml-1.5">→ soma no estoque</span>
                                                    )}
                                                    {/* Entrada sem pagamento NÃO altera o custo — só mostra o custo no fluxo de gerar conta */}
                                                    {!entradaAberta && (
                                                        <span className="text-gray-500 ml-1.5">· custo R$ {fmtCusto(custo)}/{unidadeNossa}</span>
                                                    )}
                                                </>
                                            )}
                                        </div>
                                    </div>
                                </div>
                                )}

                                <ModalCriarProdutoNota
                                    aberto={modalProdutoIdx === idx}
                                    notaId={nota.id}
                                    itemNota={it}
                                    ctl={itensPcpCtl}
                                    onCancelar={() => setModalProdutoIdx('')}
                                    onCriado={(opcao, fator, info) => {
                                        setModalProdutoIdx('');
                                        if (info?.existente) escolherProdutoExistente(idx, it, opcao, v.vinculoValue, { aviso: info.mensagem });
                                        else produtoCriado(idx, opcao, fator);
                                    }}
                                />

                                {/* Categoria da DESPESA (Contas a Pagar / DRE) — não confundir com a categoria
                                    do PRODUTO (essa fica dentro do modal "Criar produto novo"). */}
                                {!entradaAberta && (
                                    <div className="mt-3">
                                        <div className="flex items-center gap-2">
                                            <label className="text-xs font-medium text-gray-500">Categoria da despesa (Contas a Pagar / DRE)</label>
                                            {String(it.vinculo?.categoria || '').trim() && (
                                                <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded-full bg-green-100 text-green-800">lembrado ✓</span>
                                            )}
                                        </div>
                                        <SelectCategoria
                                            value={v.categoria}
                                            onChange={val => setVinculo(idx, { categoria: val })}
                                            categorias={categorias}
                                            categoriasErro={categoriasErro}
                                            placeholder="Usar categoria padrão…"
                                            className="mt-1 md:max-w-md"
                                        />
                                        <small className="text-xs text-gray-500">Segue a categoria padrão da nota. Troque só se este item for de outra natureza.</small>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
                <div className="mt-2 text-xs text-gray-500">
                    {ehServico
                        ? <>A categoria fica <span className="font-semibold text-gray-700">memorizada por prestador</span> — na próxima nota de serviço deste fornecedor ela já vem preenchida.</>
                        : entradaAberta
                            ? <><span className="font-semibold text-gray-700">Todo item precisa de um destino</span>: vinculado a um produto nosso (soma no estoque ao registrar a entrada) ou marcado como <span className="font-semibold text-gray-700">"não é estoque"</span> com o motivo. Nada mais passa em branco.</>
                            : <><span className="font-semibold text-gray-700">Todo item precisa de um destino</span> — ou ele vira mercadoria nossa, ou você diz o que ele é. Item vinculado <span className="font-semibold text-gray-700">soma no estoque e atualiza o custo</span> do produto ao gerar a conta; item marcado como <span className="font-semibold text-gray-700">"não é estoque"</span> (serviço, frete, imposto, consumo imediato) só entra na despesa, com o motivo registrado. O vínculo e a conversão ficam <span className="font-semibold text-gray-700">salvos por fornecedor + código do produto na nota</span> (e código de barras, quando houver) — <span className="font-semibold text-gray-700">a partir da 2ª nota deste fornecedor tudo já vem preenchido</span>, é só conferir.</>}
                </div>
            </div>
            )}

            {/* Painel "Registrar entrada (sem pagamento)" abaixo dos itens — parcelas/categoria/
                forma de pagamento e ações da conferência somem enquanto ele está aberto */}
            {entradaAberta ? (
                <PainelRegistrarEntrada
                    nota={nota}
                    obterItens={ehServico ? undefined : obterItensEntrada}
                    bloqueio={temPendencia ? rotuloPendencia : ''}
                    onIrParaPendencia={irParaPrimeiroPendente}
                    onErroDestino={tratarErroDestino}
                    onCancelar={() => setEntradaAberta(false)}
                    onChanged={onChanged}
                />
            ) : (
            <>
            {/* Parcelas da despesa */}
            <div>
                <div className="flex items-center justify-between mb-2 gap-2 flex-wrap">
                    <div className="text-xs font-bold uppercase tracking-widest text-gray-600">Parcelas da despesa</div>
                    <div className="flex items-center gap-2">
                        {!temDuplicatasXml && parcelas.length > 1 && (
                            <div className="flex items-center gap-1.5 text-xs text-gray-600" title="Dias entre uma parcela e a próxima (sequencia as datas)">
                                <span>a cada</span>
                                <CampoNumero
                                    min="0"
                                    value={intervaloDias}
                                    onChange={e => aplicarIntervalo(e.target.value)}
                                    className="w-14 border border-gray-300 rounded px-2 py-1.5 text-sm text-right focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                                />
                                <span>dias</span>
                            </div>
                        )}
                        <button
                            onClick={addParcela}
                            className="px-3 py-1.5 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-md font-medium text-xs whitespace-nowrap"
                        >
                            + Adicionar parcela
                        </button>
                    </div>
                </div>
                <div className="space-y-2">
                    {parcelas.map((p, idx) => (
                        <div key={idx} className="border border-gray-200 rounded-lg px-3 py-2.5 flex flex-wrap items-center gap-2 md:gap-3">
                            <span className="text-sm font-medium text-gray-900 w-20">Parcela {idx + 1}</span>
                            <input
                                type="date"
                                value={p.dataVencimento}
                                onChange={e => setParcela(idx, 'dataVencimento', e.target.value)}
                                className="border border-gray-300 rounded px-2 py-2 text-sm text-gray-700 focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                            />
                            <div className="flex items-center gap-1">
                                <span className="text-sm text-gray-500">R$</span>
                                <input
                                    value={p.valor}
                                    onChange={e => setParcela(idx, 'valor', e.target.value)}
                                    onBlur={() => redistribuirSaldo(idx)}
                                    placeholder="0,00"
                                    inputMode="decimal"
                                    className="w-28 border border-gray-300 rounded px-2 py-2 text-sm text-right focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                                />
                            </div>
                            {p.doXml && (
                                <span className="px-2 py-1 text-xs font-semibold rounded-full bg-gray-100 text-gray-700">do XML</span>
                            )}
                            <button
                                onClick={() => removeParcela(idx)}
                                disabled={parcelas.length <= 1}
                                title="Excluir parcela"
                                className="ml-auto p-2 text-gray-400 hover:text-red-600 rounded hover:bg-gray-100 disabled:opacity-30"
                            >
                                <Trash2 className="h-4 w-4" />
                            </button>
                        </div>
                    ))}
                </div>
                <div className={`mt-2 text-sm rounded-lg px-3 py-2 border ${somaDiverge ? 'bg-red-50 border-red-200 text-red-700 font-medium' : 'bg-gray-50 border-gray-200 text-gray-600'}`}>
                    Soma das parcelas: <span className="font-semibold">R$ {fmt(somaParcelas)}</span>
                    {somaDiverge
                        ? <span> — precisa bater com o valor da nota (R$ {fmt(totalNota)}) para gerar a conta.</span>
                        : <span className="text-green-700"> — confere com o valor da nota ✓</span>}
                </div>
                <div className="mt-2 text-xs text-gray-500">
                    {temDuplicatasXml
                        ? <>As parcelas vieram do <span className="font-semibold text-gray-700">boleto no XML</span> — você pode corrigir datas e valores antes de gerar a conta.</>
                        : <>Ao <span className="font-semibold text-gray-700">adicionar parcela</span>, o valor é dividido igualmente e as datas entram na sequência do intervalo. Ao <span className="font-semibold text-gray-700">digitar um valor</span> numa parcela, o saldo se ajusta nas seguintes. Você pode editar qualquer <span className="font-semibold text-gray-700">data</span> manualmente.</>}
                </div>
            </div>

            {/* Classificação */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                    <label className="text-sm font-medium text-gray-700">Categoria padrão</label>
                    <p className="text-xs text-gray-500 mb-1">Usada nos itens sem categoria própria.</p>
                    <SelectCategoria
                        value={categoriaPadrao}
                        onChange={setCategoriaPadrao}
                        categorias={categorias}
                        categoriasErro={categoriasErro}
                    />
                </div>
                <div>
                    <label className="text-sm font-medium text-gray-700">Observações</label>
                    <textarea
                        rows={2}
                        value={observacoes}
                        onChange={e => setObservacoes(e.target.value)}
                        className="mt-1 w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                    />
                </div>
            </div>

            {/* Resumo do rateio ao vivo */}
            <div className="text-sm rounded-lg px-3 py-2 border bg-gray-50 border-gray-200 text-gray-600">
                {semCategoria && rateio.some(g => !g.categoria) && !categoriaPadrao ? (
                    <span className="text-amber-700">Defina ao menos a categoria padrão (ou a categoria de cada item) para ratear a despesa.</span>
                ) : (
                    <span>
                        <span className="font-semibold text-gray-700">Rateio:</span>{' '}
                        {rateio.map((g, i) => (
                            <span key={i}>
                                {i > 0 ? ' · ' : ''}
                                {g.categoria || 'sem categoria'} R$ {fmt(g.valor)}
                            </span>
                        ))}
                    </span>
                )}
            </div>

            {/* Forma de pagamento e banco (registro local) + situação do pagamento */}
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 space-y-3">
                <label className="flex items-start gap-2 text-sm text-gray-700 cursor-pointer">
                    <input type="checkbox" checked={enviarCA} onChange={e => setEnviarCA(e.target.checked)} className="rounded mt-0.5" />
                    <span><span className="font-semibold">Registrar forma de pagamento e banco</span></span>
                </label>

                {enviarCA && (
                    <div className="bg-white border border-gray-200 rounded-lg p-3 space-y-3">
                        {loadingOpcoes ? (
                            <div className="flex items-center gap-2 text-sm text-gray-500 py-2">
                                <Loader2 className="h-4 w-4 animate-spin" /> Carregando bancos/caixas…
                            </div>
                        ) : opcoesErro ? (
                            /* A busca falhou: o app NÃO tenta de novo sozinho (era o laço infinito).
                               Quem decide repetir é o usuário, por este botão. */
                            <div className="flex flex-col sm:flex-row sm:items-center gap-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2.5 text-sm text-amber-900">
                                <span>
                                    <span className="font-semibold">Não consegui carregar os bancos e formas de pagamento.</span>{' '}
                                    Sem eles não dá para registrar a forma de pagamento — desmarque a opção acima para gerar a despesa mesmo assim.
                                </span>
                                <button
                                    type="button"
                                    onClick={recarregarOpcoesBaixa}
                                    className="sm:ml-auto shrink-0 w-full sm:w-auto px-4 py-3 sm:py-1.5 min-h-[44px] sm:min-h-0 bg-white border border-amber-300 text-amber-800 hover:bg-amber-100/60 rounded-full font-semibold text-xs inline-flex items-center justify-center gap-1.5"
                                >
                                    <RefreshCw className="h-3.5 w-3.5" /> Tentar de novo
                                </button>
                            </div>
                        ) : (
                            <>
                                {/* Condição (forma + banco) — obrigatória */}
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                    <div>
                                        <label className="text-sm font-medium text-gray-700">Forma de pagamento</label>
                                        <SelectBusca
                                            value={metodoPagamento}
                                            onChange={e => setMetodoPagamento(e.target.value)}
                                            className="mt-1 w-full"
                                        >
                                            <option value="">Selecionar…</option>
                                            {opcoesBaixa.metodosPagamento.map(m => (
                                                <option key={m.value} value={m.value}>{m.label}</option>
                                            ))}
                                        </SelectBusca>
                                    </div>
                                    <div>
                                        <label className="text-sm font-medium text-gray-700">Banco / caixa</label>
                                        <SelectBusca
                                            value={contaFinanceiraCaId}
                                            onChange={e => setContaFinanceiraCaId(e.target.value)}
                                            className="mt-1 w-full"
                                        >
                                            <option value="">Selecionar…</option>
                                            {opcoesBaixa.contasFinanceiras.map(c => (
                                                <option key={c.id} value={c.id}>{c.nome}{c.padrao ? ' (padrão)' : ''}</option>
                                            ))}
                                        </SelectBusca>
                                        {opcoesCarregadas && opcoesBaixa.contasFinanceiras.length === 0 && (
                                            <p className="text-xs text-amber-700 mt-1">Nenhum banco/caixa cadastrado.</p>
                                        )}
                                    </div>
                                </div>

                                {/* Situação: ainda vou pagar vs já paguei */}
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                    <button
                                        type="button"
                                        onClick={() => setModoPagamento('DDA')}
                                        className={`text-left rounded-lg border p-3 min-h-[44px] transition-colors ${modoPagamento === 'DDA' ? 'border-primary bg-blue-50 ring-1 ring-primary' : 'border-gray-300 bg-white hover:bg-gray-50'}`}
                                    >
                                        <div className="text-sm font-semibold text-gray-900">Ainda vou pagar</div>
                                        <div className="text-xs text-gray-500">Entra em aberto (paga depois via DDA/boleto).</div>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setModoPagamento('PAGO')}
                                        className={`text-left rounded-lg border p-3 min-h-[44px] transition-colors ${modoPagamento === 'PAGO' ? 'border-primary bg-blue-50 ring-1 ring-primary' : 'border-gray-300 bg-white hover:bg-gray-50'}`}
                                    >
                                        <div className="text-sm font-semibold text-gray-900">Já paguei</div>
                                        <div className="text-xs text-gray-500">Entra quitada, só para conciliar com o extrato.</div>
                                    </button>
                                </div>

                                {/* Data do pagamento (só no "já paguei") */}
                                {pago && (
                                    <div className="md:w-1/2">
                                        <label className="text-sm font-medium text-gray-700">Data do pagamento</label>
                                        <input
                                            type="date"
                                            value={dataPagamento}
                                            onChange={e => setDataPagamento(e.target.value)}
                                            className="mt-1 w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                                        />
                                    </div>
                                )}
                            </>
                        )}
                    </div>
                )}
            </div>

            {/* Backend recusou por destino (400) e a tela não vê nada errado — avisa mesmo assim */}
            {!temPendencia && pendentesBackend.size > 0 && (
                <div className="flex flex-wrap items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-3 py-2.5 text-sm text-red-800">
                    <span>
                        <span className="font-semibold">O sistema recusou {pendentesBackend.size} {pendentesBackend.size === 1 ? 'item' : 'itens'}</span> por falta de destino
                        (marcados em vermelho acima). Confira e envie de novo.
                    </span>
                </div>
            )}
            {inativosBackend.size > 0 && (
                <div className="flex flex-wrap items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-3 py-2.5 text-sm text-red-800">
                    <span>
                        <span className="font-semibold">O sistema recusou {inativosBackend.size} {inativosBackend.size === 1 ? 'item' : 'itens'}</span> porque o produto está desativado
                        (marcados em vermelho acima). Escolha o produto de novo para ativá-lo (quem tem a permissão de Produtos) ou escolha outro.
                    </span>
                </div>
            )}

            {/* Trava: nenhum item pode ficar sem destino */}
            {temPendencia && (
                <div className="flex flex-wrap items-center gap-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2.5 text-sm text-amber-900">
                    <span>
                        <span className="font-semibold">{rotuloPendencia}.</span>{' '}
                        Escolha o nosso produto ou marque "Este item não é estoque" para liberar a conta.
                    </span>
                    <button
                        type="button"
                        onClick={irParaPrimeiroPendente}
                        className="ml-auto shrink-0 px-4 py-3 sm:py-1.5 min-h-[44px] sm:min-h-0 bg-white border border-amber-300 text-amber-800 hover:bg-amber-100/60 rounded-full font-semibold text-xs"
                    >
                        Ir para o 1º item pendente
                    </button>
                </div>
            )}

            {/* Ações */}
            <div className="flex flex-col md:flex-row gap-3 pt-1">
                <button
                    onClick={gerar}
                    disabled={gerando || somaDiverge || temPendencia}
                    title={temPendencia ? `${rotuloPendencia} — defina o destino de cada item` : undefined}
                    className="w-full md:w-auto px-4 py-3 md:py-2 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm disabled:opacity-50 inline-flex items-center justify-center gap-2"
                >
                    {gerando && <Loader2 className="h-4 w-4 animate-spin" />}
                    {gerando
                        ? 'Gerando…'
                        : temPendencia
                            ? `${pago ? 'Gerar Conta PAGA' : 'Gerar Conta a Pagar'} — ${rotuloPendencia}`
                            : `${pago ? 'Gerar Conta PAGA' : 'Gerar Conta a Pagar'} (${parcelas.length} parcela${parcelas.length !== 1 ? 's' : ''})`}
                </button>
                <button
                    onClick={() => setVincularAberto(true)}
                    title="A despesa já está lançada no Contas a Pagar? Anexe esta nota nela, sem gerar despesa nova."
                    className="w-full md:w-auto px-4 py-3 md:py-2 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-sm inline-flex items-center justify-center gap-1.5"
                >
                    <Link2 className="h-4 w-4" /> Vincular a despesa já lançada
                </button>
                <button
                    onClick={() => setEntradaAberta(true)}
                    title="Nota que não deve gerar pagamento (bonificação, amostra, troca, comodato)? Registre só a entrada, sem criar despesa."
                    className="w-full md:w-auto px-4 py-3 md:py-2 bg-white border border-purple-300 text-purple-700 hover:bg-purple-50 rounded-full font-medium text-sm inline-flex items-center justify-center gap-1.5"
                >
                    <PackageCheck className="h-4 w-4" /> Registrar entrada (sem pagamento)
                </button>
                {/* Manifestação do destinatário — só na nota NOVA e ainda não manifestada */}
                {nota.status === 'NOVA' && !jaManifestada && (
                    <button
                        onClick={() => setManifestarAberto('CONFIRMAR')}
                        title="Recebemos a mercadoria? Declare a Confirmação da Operação para a Receita Federal."
                        className="w-full md:w-auto px-4 py-3 md:py-2 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-sm inline-flex items-center justify-center gap-1.5"
                    >
                        <ShieldCheck className="h-4 w-4" /> Confirmar operação
                    </button>
                )}
                {nota.status === 'NOVA' && !jaManifestada && podeRecusar && (
                    <button
                        onClick={() => setManifestarAberto('RECUSAR')}
                        title="A mercadoria não chegou, ou a nota veio contra o nosso CNPJ sem compra nenhuma? Recuse na Receita."
                        className="w-full md:w-auto px-4 py-3 md:py-2 bg-white border border-red-300 text-red-700 hover:bg-red-50 rounded-full font-medium text-sm inline-flex items-center justify-center gap-1.5"
                    >
                        <ShieldAlert className="h-4 w-4" /> Não recebi / Não reconheço
                    </button>
                )}
                <BotaoImprimirDanfe id={nota.id} rotulo={ehServico ? 'Imprimir DANFSE' : 'Imprimir DANFE'} />
                <button
                    onClick={() => baixarXmlNota(nota)}
                    className="w-full md:w-auto px-4 py-3 md:py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-md font-medium text-sm inline-flex items-center justify-center gap-1.5"
                >
                    <FileDown className="h-4 w-4" /> Ver XML
                </button>
                <button
                    onClick={ignorar}
                    disabled={ignorando}
                    className="w-full md:w-auto px-4 py-3 md:py-2 bg-white border border-gray-300 text-gray-500 hover:bg-gray-50 rounded-md font-medium text-sm disabled:opacity-50"
                >
                    {ignorando ? 'Ignorando…' : 'Ignorar nota'}
                </button>
            </div>
            </>
            )}
        </div>
    );
};

// ═══════════════════════════════════════════════════════════
// DETALHES (somente leitura: gerada / ignorada / cancelada / sem permissão)
// ═══════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════
// CORRIGIR A ENTRADA DE ESTOQUE (nota já lançada)
//
// Conserta produto vinculado e conversão de uma nota que JÁ virou despesa, sem
// estornar baixa nem cancelar a conta a pagar. O valor da nota é intocável: o custo
// é sempre valor do item ÷ quantidade convertida — corrigir a conversão só espalha
// o MESMO dinheiro pela quantidade certa (por isso o custo pode cair ou subir).
//
// Dois modos, mesma tela e mesma rota:
//   'corrigir' → a nota já somou estoque e algo saiu errado;
//   'lancar'   → a nota nunca somou nada (conferência só financeira, sem item
//                vinculado) e a entrada vai ser lançada agora.
// ═══════════════════════════════════════════════════════════
const PainelCorrigirEntrada = ({ nota, itensPcp, itensPcpCtl, modo = 'corrigir', onCancelar, onChanged }) => {
    const lancando = modo === 'lancar';
    const itensNota = useMemo(() => Array.isArray(nota.itens) ? nota.itens : [], [nota]);
    // O que está somado HOJE no estoque por esta nota (ledger), por item da nota.
    const aplicadoPorItem = useMemo(() => {
        const m = new Map();
        for (const l of (Array.isArray(nota.entradaEstoque) ? nota.entradaEstoque : [])) {
            if (l.notaEntradaItemId) m.set(l.notaEntradaItemId, l);
        }
        return m;
    }, [nota]);
    // Entrada lançada no formato antigo (nota conferida antes de 27/07/2026): dá para
    // corrigir do mesmo jeito — a correção já grava no formato novo.
    const entradaAntiga = useMemo(
        () => (Array.isArray(nota.entradaEstoque) ? nota.entradaEstoque : []).some(l => l.legado),
        [nota]
    );

    // Pré-preenche com o que foi REALMENTE aplicado (não com a memória do fornecedor,
    // que pode ter mudado numa nota posterior). Fator = quantidade aplicada ÷ quantidade da nota.
    // Item que nunca entrou no estoque não tem de onde tirar isso: aí sim vale a memória
    // do de-para do fornecedor, que é o palpite que a conferência usaria.
    const [vinculos, setVinculos] = useState(() => itensNota.map(it => {
        const ap = aplicadoPorItem.get(it.id);
        const qtdNota = Number(it.quantidade || 0);
        const fator = ap && qtdNota > 0
            ? ap.quantidade / qtdNota
            : (ap ? 0 : Number(it.vinculo?.fatorConversao || 0));
        return {
            itemId: it.id,
            vinculoValue: ap?.vinculo || it.vinculo?.value || '',
            fator: fator > 0 ? String(round4(fator)).replace('.', ',') : ''
        };
    }));
    const [salvando, setSalvando] = useState(false);
    const [confirmando, setConfirmando] = useState(false);
    const [modalCusto, confirmarCusto] = useConfirmarCustoForaDaCurva();
    // Índice do item com o modal "Criar produto a partir da nota" aberto ('' = fechado)
    const [modalProdutoIdx, setModalProdutoIdx] = useState('');
    // Itens que o servidor recusou por produto DESATIVADO (400 PRODUTO_INATIVO + `itensPendentes`) — Set de itemId
    const [inativosBackend, setInativosBackend] = useState(() => new Set());
    const refsLinhas = useRef([]);
    // Produtos que o servidor JÁ considera gravados nesta nota (desativado nessa lista = vínculo válido)
    const gravados = useMemo(() => gravadosDaNota(nota), [nota]);

    const setVinculo = (idx, patch) => {
        setVinculos(prev => prev.map((v, i) => (i === idx ? { ...v, ...patch } : v)));
        const id = vinculos[idx]?.itemId;
        setInativosBackend(prev => {
            if (!id || !prev.has(id)) return prev;
            const n = new Set(prev); n.delete(id); return n;
        });
    };
    // O produto novo JÁ foi criado no cadastro pelo ModalCriarProdutoNota — aqui só vincula o item a ele.
    const produtoCriado = (idx, opcao, fator) => setVinculo(idx, { vinculoValue: opcao.value, fator: fator || '1' });
    // Escolha de produto JÁ existente (combo ou "usar existente"): desativado só vincula depois de ativar
    // e o fator é perguntado na hora quando as unidades diferem.
    const [escolherProdutoExistente, dialogoEscolhaProduto] = useEscolhaProduto({
        itensPcp,
        ctl: itensPcpCtl,
        lembrado: (idx) => itensNota[idx]?.vinculo,
        gravados,
        aplicar: (idx, opcao, fator) => setVinculo(idx, fator == null ? { vinculoValue: opcao.value } : { vinculoValue: opcao.value, fator })
    });

    // Situação de cada item: como está hoje × como vai ficar.
    const linhas = useMemo(() => itensNota.map((it, idx) => {
        const v = vinculos[idx];
        const ap = aplicadoPorItem.get(it.id) || null;
        const opcao = itensPcp.find(p => String(p.value) === String(v.vinculoValue));
        const unidadeNova = opcao?.unidade || ap?.unidade || '?';
        const vinculado = !!v.vinculoValue;
        const fator = parseFator(v.fator);
        const qtdNova = vinculado && fator > 0 ? Number(it.quantidade || 0) * fator : 0;
        const custoNovo = qtdNova > 0 ? Number(it.valorTotal || 0) / qtdNova : 0;
        // Mudou de produto? (comparado com o que está aplicado hoje)
        const trocouProduto = !!ap && String(v.vinculoValue || '') !== String(ap.vinculo || '');
        const mudou = !ap
            ? vinculado
            : (trocouProduto || Math.abs(qtdNova - Number(ap.quantidade || 0)) > 0.0005);
        // Diferença que entra/sai do estoque HOJE (só faz sentido no mesmo produto)
        const difEstoque = ap && !trocouProduto ? qtdNova - Number(ap.quantidade || 0) : null;
        return { it, v, ap, opcao, unidadeNova, vinculado, fator, qtdNova, custoNovo, trocouProduto, mudou, difEstoque };
    }), [itensNota, vinculos, aplicadoPorItem, itensPcp]);

    const algoMudou = linhas.some(l => l.mudou);

    const validar = () => {
        for (let i = 0; i < linhas.length; i++) {
            const { it, vinculado, fator, opcao } = linhas[i];
            // Produto desativado só passa se o SERVIDOR já o tem gravado nesta nota (`produtosJaGravadosIds`);
            // vínculo NOVO a desativado ele recusa.
            if (vinculado && inativoBloqueante(opcao, gravados)) {
                return `O produto do item "${it.descricao || i + 1}" está desativado. Escolha-o de novo para ativar (quem tem a permissão de Produtos) ou escolha outro.`;
            }
            if (vinculado && fator <= 0) {
                { const pf = problemaFator(linhas[i].v.fator); if (pf) return `Conversão do item "${it.descricao || i + 1}": ${pf}`; }
                return `Informe a conversão de quantidade do item "${it.descricao || i + 1}" (ou desfaça o vínculo).`;
            }
        }
        if (!algoMudou) {
            return lancando
                ? 'Vincule pelo menos um item a um produto ou insumo para lançar a entrada.'
                : 'Nada mudou — ajuste o produto ou a conversão de algum item.';
        }
        return '';
    };

    const corrigir = async () => {
        const erro = validar();
        if (erro) { toast.error(erro); return; }
        setSalvando(true);
        try {
            const itensCorrecao = vinculos.map(v => ({
                    itemId: v.itemId,
                    vinculo: v.vinculoValue || null,
                    fatorConversao: parseFator(v.fator) > 0 ? parseFator(v.fator) : null
                }));
            const r = await gravarComAvisoDeCusto({
                confirmar: confirmarCusto,
                avaliar: () => notasEntradaService.avaliarCusto(nota.id, { itens: itensCorrecao, modo: 'CORRECAO' }),
                gravar: (confirmado) => notasEntradaService.corrigirEntradaEstoque(nota.id, {
                    itens: itensCorrecao,
                    ...(confirmado ? { confirmarCustoForaDaCurva: true } : {})
                })
            });
            if (r.cancelado) return;   // "Voltar e corrigir": nada foi gravado
            const resp = r.resposta;
            toast.success(resp?.message || (lancando ? 'Entrada lançada!' : 'Entrada corrigida!'));
            toastEstoque(resp?.depois);
            toastProdutosCriados(resp?.produtosCriados);
            for (const aviso of (resp?.avisos || [])) toast(aviso, { icon: '⚠️', duration: 8000 });
            onChanged();
        } catch (e) {
            if (e.response?.data?.codigo === 'PRODUTO_INATIVO') {
                const ids = avisarProdutoInativo(e.response.data);
                setInativosBackend(ids);
                const primeiro = itensNota.findIndex(it => ids.has(it.id));
                const el = primeiro >= 0 ? refsLinhas.current[primeiro] : null;
                if (el?.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            } else toast.error(e.response?.data?.error || 'Não foi possível corrigir a entrada.');
        } finally {
            setSalvando(false);
            setConfirmando(false);
        }
    };

    return (
        <div className="border-2 border-amber-400 rounded-xl overflow-hidden bg-white">
            {modalCusto}
            {dialogoEscolhaProduto}
            <div className="px-4 md:px-5 py-3.5 border-b border-gray-100 flex items-start justify-between gap-2">
                <div className="min-w-0">
                    <div className="flex items-center gap-2">
                        <Wrench className="h-4 w-4 text-amber-600 shrink-0" />
                        <span className="text-xs font-bold uppercase tracking-widest text-gray-600">
                            {lancando ? 'Lançar entrada de estoque' : 'Corrigir entrada de estoque'}
                        </span>
                    </div>
                    <div className="text-sm text-gray-700 mt-1 break-words">
                        {tipoNotaLabel(nota.tipo)}{nota.numero ? ` ${nota.numero}` : ''}
                        {nota.fornecedorNome ? ` · ${nota.fornecedorNome}` : ''}
                    </div>
                </div>
                <button onClick={onCancelar} title="Fechar" className="p-2 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100 shrink-0">
                    <X className="h-4 w-4" />
                </button>
            </div>

            <div className="p-4 md:p-5 space-y-4">
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-900 leading-relaxed">
                    {lancando ? (
                        <>
                            Esta nota <b>nunca somou nada no estoque</b>: na conferência nenhum item foi vinculado a produto ou insumo,
                            então ela virou só despesa. Aqui você vincula os itens e lança a entrada agora. A despesa de{' '}
                            <b>R$ {fmt(nota.valorTotal)}</b>, as parcelas e as baixas <b>não mudam</b> — a quantidade entra no estoque
                            de <b>hoje</b> e o custo do produto passa a considerar essa compra.
                        </>
                    ) : (
                        <>
                            Arruma o <b>produto</b> e a <b>conversão</b> de uma entrada já lançada, sem estornar pagamento nem cancelar a despesa.
                            A despesa de <b>R$ {fmt(nota.valorTotal)}</b>, as parcelas e as baixas <b>não mudam</b> — o app só espalha esse mesmo
                            valor pela quantidade certa, então o <b>custo cai</b> se faltou quantidade e <b>sobe</b> se entrou quantidade demais.
                            A diferença de quantidade entra (ou sai) do estoque <b>hoje</b>, com movimentação registrada.
                        </>
                    )}
                </div>

                {entradaAntiga && (
                    <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 text-xs text-gray-600 leading-relaxed">
                        Esta entrada foi lançada por um registro <b>antigo</b> do app (nota conferida antes de 27/07/2026).
                        A correção funciona igual — a conversão que aparece abaixo foi reconstituída pela quantidade que
                        está somada hoje no estoque. Confira item por item antes de confirmar.
                    </div>
                )}

                <div className="space-y-3">
                    {linhas.map((l, idx) => {
                        const { it, v, ap, opcao, unidadeNova, vinculado, fator, qtdNova, custoNovo, trocouProduto, mudou, difEstoque } = l;
                        const inativoRecusado = inativosBackend.has(it.id);
                        const inativoNovo = vinculado && inativoBloqueante(opcao, gravados);
                        return (
                            <div
                                key={it.id}
                                ref={el => { refsLinhas.current[idx] = el; }}
                                className={`rounded-lg p-3 md:p-4 border ${inativoRecusado ? 'border-red-300 bg-red-50 ring-1 ring-red-300' : mudou ? 'border-amber-300 bg-amber-50/40' : 'border-gray-200'}`}
                            >
                                <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-1">
                                    <div className="min-w-0">
                                        <div className="text-sm font-medium text-gray-900 whitespace-pre-wrap break-words">
                                            {it.descricao || `Item ${it.numeroItem || idx + 1}`}
                                        </div>
                                        <div className="text-xs text-gray-500">
                                            {fmtQtd(it.quantidade)} {it.unidade || 'un'} · valor do item R$ {fmt(it.valorTotal)}
                                            <span className="text-gray-400"> (não muda)</span>
                                        </div>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1.5 shrink-0 self-start">
                                        {it.semEstoqueMotivo && !ap && (
                                            <span className="px-2 py-1 text-xs font-semibold rounded-full bg-gray-100 text-gray-700 whitespace-nowrap">
                                                não é estoque
                                            </span>
                                        )}
                                        {mudou && (
                                            <span className="px-2 py-1 text-xs font-semibold rounded-full bg-amber-100 text-amber-700 whitespace-nowrap">
                                                vai mudar
                                            </span>
                                        )}
                                    </div>
                                </div>

                                {inativoRecusado ? (
                                    <div className="mt-2 text-xs font-medium text-red-700">
                                        O sistema recusou este item: o produto escolhido está desativado. Escolha-o de novo para ativar (quem tem a permissão de Produtos) ou escolha outro.
                                    </div>
                                ) : inativoNovo ? (
                                    <div className="mt-2 text-xs font-medium text-amber-800">
                                        Produto desativado: escolha-o de novo para ativar (quem tem a permissão de Produtos) ou escolha outro.
                                    </div>
                                ) : null}

                                {/* Como está hoje no estoque */}
                                <div className="mt-2 text-xs text-gray-600">
                                    {ap ? (
                                        <>Hoje: <span className="font-semibold text-gray-800">{ap.nome || 'produto removido'}</span>
                                            {' · '}{fmtQtd(ap.quantidade)} {ap.unidade || 'un'}
                                            {ap.custoUnitario != null ? ` · custo R$ ${fmtCusto(ap.custoUnitario)}/${ap.unidade || 'un'}` : ' · sem custo (entrada sem pagamento)'}
                                        </>
                                    ) : it.semEstoqueMotivo ? (
                                        /* Item conferido como "não é estoque": aqui era lido como
                                           "ficou pendente/errado" — justamente na tela de consertar erro. */
                                        <span className="text-gray-600">
                                            Hoje: <span className="font-semibold text-gray-800">não é estoque</span>
                                            {` · ${motivoSemEstoqueLabel(it.semEstoqueMotivo)}`}
                                            {String(it.semEstoqueObs || '').trim() ? ` — ${String(it.semEstoqueObs).trim()}` : ''}
                                            {(it.semEstoqueMarcadoPorNome || it.semEstoqueMarcadoEm) && (
                                                <span className="text-gray-500">
                                                    {it.semEstoqueMarcadoPorNome ? ` (marcado por ${it.semEstoqueMarcadoPorNome}` : ' ('}
                                                    {it.semEstoqueMarcadoEm ? `${it.semEstoqueMarcadoPorNome ? ' em ' : 'marcado em '}${fmtDataHoraAno(it.semEstoqueMarcadoEm)}` : ''}
                                                    {')'}
                                                </span>
                                            )}
                                        </span>
                                    ) : (
                                        <span className="text-gray-500">Hoje: este item não entrou no estoque.</span>
                                    )}
                                </div>

                                <div className="flex flex-wrap gap-1.5 mt-1">
                                    <button
                                        type="button"
                                        onClick={() => setModalProdutoIdx(idx)}
                                        className="px-3 py-2 min-h-[44px] rounded-full text-xs font-semibold border inline-flex items-center gap-1.5 bg-white border-gray-300 text-gray-700 hover:bg-gray-50"
                                    >
                                        <Plus className="h-3.5 w-3.5" /> Criar produto novo
                                    </button>
                                </div>
                                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mt-2">
                                    {/* Nosso produto */}
                                    <div>
                                        <label className="text-xs font-medium text-gray-500">Nosso produto</label>
                                        <ComboProduto
                                            value={v.vinculoValue || ''}
                                            itens={itensPcp}
                                            invalido={!vinculado}
                                            onSelect={val => escolherProdutoExistente(idx, it, val, v.vinculoValue)}
                                            onCriarNovo={() => setModalProdutoIdx(idx)}
                                            onAbrir={itensPcpCtl?.recarregar}
                                            carregando={!!itensPcpCtl?.carregando}
                                        />
                                    </div>

                                    <ModalCriarProdutoNota
                                        aberto={modalProdutoIdx === idx}
                                        notaId={nota.id}
                                        itemNota={it}
                                        ctl={itensPcpCtl}
                                        onCancelar={() => setModalProdutoIdx('')}
                                        onCriado={(opcao, fator, info) => {
                                            setModalProdutoIdx('');
                                            if (info?.existente) escolherProdutoExistente(idx, it, opcao, v.vinculoValue, { aviso: info.mensagem });
                                            else produtoCriado(idx, opcao, fator);
                                        }}
                                    />

                                    {/* Conversão */}
                                    <div>
                                        <label className="text-xs font-medium text-gray-500">Conversão de quantidade</label>
                                        <div className="mt-1 flex items-center gap-2 text-sm text-gray-700 min-h-[38px]">
                                            <span className="whitespace-nowrap">1 {it.unidade || 'un'} =</span>
                                            <input
                                                value={v.fator}
                                                onChange={e => setVinculo(idx, { fator: e.target.value })}
                                                placeholder="?"
                                                inputMode="decimal"
                                                disabled={!vinculado}
                                                className={`w-20 border rounded px-2 py-2 text-sm text-right bg-white focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none disabled:bg-gray-50 disabled:text-gray-400 ${vinculado ? 'border-gray-300' : 'border-amber-300'}`}
                                            />
                                            <span className="truncate">{unidadeNova}</span>
                                        </div>
                                        <FatorEntendido texto={v.fator} discreto />
                                    </div>

                                    {/* Vai ficar */}
                                    <div>
                                        <label className="text-xs font-medium text-gray-500">Vai ficar</label>
                                        <div className="mt-1 text-sm min-h-[38px] flex items-center flex-wrap gap-x-1.5">
                                            {!vinculado ? (
                                                <span className="text-gray-500">
                                                    {it.semEstoqueMotivo
                                                        ? `— segue como "não é estoque" (${motivoSemEstoqueLabel(it.semEstoqueMotivo)})`
                                                        : '— sem vínculo (sai do estoque)'}
                                                </span>
                                            ) : fator <= 0 ? (
                                                <span className="text-gray-400">— informe a conversão</span>
                                            ) : (
                                                <>
                                                    <span className="font-semibold text-gray-900">{fmtQtd(qtdNova)} {unidadeNova}</span>
                                                    {ap?.custoUnitario != null || nota.status === 'CONFERIDA' ? (
                                                        <span className="text-gray-600">· custo R$ {fmtCusto(custoNovo)}/{unidadeNova}</span>
                                                    ) : null}
                                                </>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                {/* Impacto no estoque de hoje */}
                                {mudou && (
                                    <div className="mt-2 text-xs">
                                        {trocouProduto ? (
                                            <span className="text-amber-800 inline-flex items-center gap-1 flex-wrap">
                                                <ArrowRight className="h-3.5 w-3.5 shrink-0" />
                                                sai {fmtQtd(ap.quantidade)} {ap.unidade || 'un'} de <b>{ap.nome}</b> e entra {fmtQtd(qtdNova)} {unidadeNova} no produto novo
                                            </span>
                                        ) : difEstoque != null && Math.abs(difEstoque) > 0.0005 ? (
                                            <span className={difEstoque > 0 ? 'text-green-700' : 'text-red-700'}>
                                                {difEstoque > 0 ? 'entram' : 'saem'} <b>{fmtQtd(Math.abs(difEstoque))} {unidadeNova}</b> no estoque de hoje
                                            </span>
                                        ) : !ap && vinculado ? (
                                            <span className="text-green-700">entram <b>{fmtQtd(qtdNova)} {unidadeNova}</b> no estoque de hoje</span>
                                        ) : ap && !vinculado ? (
                                            <span className="text-red-700">saem <b>{fmtQtd(ap.quantidade)} {ap.unidade || 'un'}</b> do estoque de hoje</span>
                                        ) : null}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>

                {confirmando ? (
                    <div className="bg-white border-2 border-amber-400 rounded-lg p-3">
                        <div className="text-sm text-gray-800">
                            {lancando ? <>Confirmar o lançamento? A quantidade dos itens vinculados <b>entra no estoque agora</b> e o <b>custo</b> desses produtos será atualizado.</>
                                : <>Confirmar a correção? O <b>estoque</b> e o <b>custo</b> dos produtos acima serão ajustados agora.</>}
                            {' '}A despesa de R$ {fmt(nota.valorTotal)} em Contas a Pagar <b>não será alterada</b>.
                        </div>
                        <div className="flex flex-col md:flex-row gap-3 mt-3">
                            <button
                                onClick={corrigir}
                                disabled={salvando}
                                className="w-full md:w-auto px-4 py-3 md:py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-full shadow-sm font-semibold text-sm disabled:opacity-50 inline-flex items-center justify-center gap-2"
                            >
                                {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wrench className="h-4 w-4" />}
                                {salvando
                                    ? (lancando ? 'Lançando…' : 'Corrigindo…')
                                    : (lancando ? 'Sim, lançar agora' : 'Sim, corrigir agora')}
                            </button>
                            <button
                                onClick={() => setConfirmando(false)}
                                disabled={salvando}
                                className="w-full md:w-auto px-4 py-3 md:py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm disabled:opacity-50"
                            >
                                Voltar
                            </button>
                        </div>
                    </div>
                ) : (
                    <div className="flex flex-col md:flex-row gap-3">
                        <button
                            onClick={() => { const e = validar(); if (e) { toast.error(e); return; } setConfirmando(true); }}
                            disabled={salvando || !algoMudou}
                            title={!algoMudou ? (lancando ? 'Vincule pelo menos um item a um produto ou insumo' : 'Ajuste o produto ou a conversão de algum item') : undefined}
                            className="w-full md:w-auto px-4 py-3 md:py-2 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm disabled:opacity-50 inline-flex items-center justify-center gap-2"
                        >
                            <Wrench className="h-4 w-4" /> {lancando ? 'Revisar e lançar' : 'Revisar e corrigir'}
                        </button>
                        <button
                            onClick={onCancelar}
                            disabled={salvando}
                            className="w-full md:w-auto px-4 py-3 md:py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm disabled:opacity-50"
                        >
                            Cancelar
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
};

const DetalheNota = ({ nota, podeOperar, itensPcp = [], itensPcpCtl, onChanged, onRecarregar }) => {
    const { hasPermission } = useAuth();
    const [reativando, setReativando] = useState(false);
    const [cancelando, setCancelando] = useState(false);
    const [desfazendoEntrada, setDesfazendoEntrada] = useState(false);
    const [desvinculando, setDesvinculando] = useState(''); // '' | 'TODAS' | id da parcela
    // Corrigir só o estoque/custo (produto ou conversão errados), sem mexer na despesa.
    // Vale para nota que virou despesa E para entrada sem pagamento.
    //   • com estoque aplicado  → "Corrigir produto/conversão"
    //   • sem nada aplicado     → "Lançar entrada de estoque" (conferência que saiu só
    //     financeira, sem item vinculado — nunca somou nada no estoque)
    const [corrigirAberto, setCorrigirAberto] = useState(false);
    const notaDeServico = String(nota.tipo || '').toUpperCase().includes('NFS');
    const podeMexerEstoque = hasPermission('Pode_Corrigir_Entrada_Estoque')
        && !notaDeServico
        && ['CONFERIDA', 'ENTRADA_REGISTRADA'].includes(nota.status);
    const podeCorrigirEstoque = podeMexerEstoque && nota.estoqueAplicado === true;
    const podeLancarEstoque = podeMexerEstoque && nota.estoqueAplicado !== true;
    const itensNota = Array.isArray(nota.itens) ? nota.itens : [];
    // O que cada item desta nota somou no estoque de verdade (ledger), por id do item da nota.
    const aplicadoPorItem = useMemo(() => {
        const m = new Map();
        for (const l of (Array.isArray(nota.entradaEstoque) ? nota.entradaEstoque : [])) {
            if (l.notaEntradaItemId) m.set(l.notaEntradaItemId, l);
        }
        return m;
    }, [nota]);
    const parcelasVinculadas = Array.isArray(nota.parcelasVinculadas) ? nota.parcelasVinculadas : [];
    const somaVinculada = nota.somaVinculada != null
        ? Number(nota.somaVinculada)
        : parcelasVinculadas.reduce((s, p) => s + Number(p.valorVinculado || 0), 0);

    const desvincular = async (parcelaPagarId) => {
        const tudo = !parcelaPagarId;
        const msg = tudo
            ? 'Desfazer o vínculo desta nota com TODAS as parcelas? Os dados fiscais saem das despesas e a nota volta para conferência.'
            : 'Desfazer o vínculo desta nota com esta parcela?';
        if (!window.confirm(msg)) return;
        setDesvinculando(tudo ? 'TODAS' : String(parcelaPagarId));
        try {
            const r = await notasEntradaService.desvincularParcelas(nota.id, parcelaPagarId);
            toast.success(r?.message || 'Vínculo desfeito.');
            if (r?.aviso) toast(r.aviso, { icon: '⚠️', duration: 9000 });
            onChanged();
        } catch (e) {
            toast.error(e.response?.data?.error || 'Não foi possível desfazer o vínculo.');
        } finally {
            setDesvinculando('');
        }
    };

    const duplicatas = Array.isArray(nota.duplicatas) ? nota.duplicatas : [];
    const ehServico = String(nota.tipo || '').toUpperCase().includes('NFS');

    // Quem registrou a entrada sem pagamento (campo opcional — pode vir string ou objeto)
    const quemRegistrouEntrada = typeof nota.entradaRegistradaPor === 'string'
        ? nota.entradaRegistradaPor
        : (nota.entradaRegistradaPor?.nome || null);

    // ── Manifestação do destinatário ──
    // Recusar não aparece aqui: recusa só na nota NOVA (na conferência). Aqui fica o FALLBACK
    // de confirmação, para quando a confirmação automática da SEFAZ tiver falhado.
    const [manifestarAberto, setManifestarAberto] = useState(false);
    const jaManifestada = !!nota.manifestacaoTipo;
    const podeConfirmarOperacao = podeOperar
        && !jaManifestada
        && ['CONFERIDA', 'VINCULADA', 'ENTRADA_REGISTRADA'].includes(nota.status);
    // Campos opcionais do GET /:id — guardados antes de entrar em texto (senão vira "undefined" na tela)
    const manifestacaoRotulo = manifestacaoLabel(nota.manifestacaoTipo);
    const manifestacaoJustificativa = String(nota.manifestacaoJustificativa || '').trim();
    const manifestacaoProtocolo = String(nota.manifestacaoProtocolo || '').trim();
    const quemManifestou = typeof nota.manifestacaoPorNome === 'string'
        ? nota.manifestacaoPorNome.trim()
        : (nota.manifestacaoPorNome?.nome || '');

    const desfazerEntrada = async () => {
        if (!window.confirm('Desfazer o registro de entrada sem pagamento? A nota volta para conferência, como Nova. Itens somados no estoque são estornados.')) return;
        setDesfazendoEntrada(true);
        try {
            const r = await notasEntradaService.desfazerEntrada(nota.id);
            toast.success(r?.message || 'Registro desfeito. A nota voltou para conferência.');
            // Avisos do estorno de estoque (ex.: quantidade já consumida)
            for (const aviso of [...(r?.avisos || []), ...(r?.estoque?.avisos || [])]) {
                toast(aviso, { icon: '⚠️', duration: 8000 });
            }
            onChanged();
        } catch (e) {
            toast.error(e.response?.data?.error || 'Não foi possível desfazer o registro.');
        } finally {
            setDesfazendoEntrada(false);
        }
    };

    const reativar = async () => {
        setReativando(true);
        try {
            await notasEntradaService.reativar(nota.id);
            toast.success('Nota reativada! Ela voltou para as novas.');
            onChanged();
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao reativar a nota');
        } finally {
            setReativando(false);
        }
    };

    const cancelarEntrada = async () => {
        const dica = podeCorrigirEstoque
            ? '\n\nSe o erro foi SÓ o produto ou a conversão, use "Corrigir produto/conversão" — arruma o estoque e o custo sem mexer na despesa nem nos pagamentos.'
            : '';
        if (!window.confirm(`Cancelar a entrada desta nota? A despesa gerada em Contas a Pagar será cancelada e a nota volta para conferência, para você refazer com o produto/categoria/parcelas corretos.${dica}`)) return;
        setCancelando(true);
        try {
            const r = await notasEntradaService.cancelarConferencia(nota.id);
            toast.success(r?.message || 'Entrada cancelada. A nota voltou para conferência.');
            // Avisos do estorno de estoque (raiz ou dentro de `estoque`, conforme a rota)
            for (const aviso of [...(r?.avisos || []), ...(r?.estoque?.avisos || [])]) {
                toast(aviso, { icon: '⚠️', duration: 8000 });
            }
            onChanged();
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao cancelar a entrada');
        } finally {
            setCancelando(false);
        }
    };

    return (
        <div className="p-4 md:p-5 space-y-4">
            {/* Itens desta nota já somados no estoque (GET /:id → estoqueAplicado) */}
            {nota.estoqueAplicado === true && (
                <div className="flex items-center gap-2 flex-wrap">
                    <span className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold rounded-full bg-green-100 text-green-800 whitespace-nowrap">
                        <PackageCheck className="h-3.5 w-3.5" /> Estoque somado ✓
                    </span>
                    {podeCorrigirEstoque && !corrigirAberto && (
                        <button
                            onClick={() => setCorrigirAberto(true)}
                            title="Arruma o produto/conversão desta entrada sem estornar pagamento nem cancelar a despesa"
                            className="px-3 py-2 min-h-[44px] md:min-h-0 md:py-1.5 bg-white border border-amber-300 text-amber-700 hover:bg-amber-50 rounded-full font-semibold text-xs inline-flex items-center gap-1.5"
                        >
                            <Wrench className="h-3.5 w-3.5" /> Corrigir produto/conversão
                        </button>
                    )}
                </div>
            )}

            {/* Conferência que saiu só financeira: nenhum item foi vinculado, então a nota
                nunca somou estoque. Dá para lançar a entrada depois, sem refazer a despesa. */}
            {podeLancarEstoque && !corrigirAberto && (
                <div className="flex items-center gap-2 flex-wrap">
                    <span
                        title="Nenhum item desta nota virou mercadoria nossa — ou porque todos foram marcados como 'não é estoque', ou porque a nota foi conferida antes da trava de destino por item."
                        className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold rounded-full bg-gray-100 text-gray-700 whitespace-nowrap cursor-help"
                    >
                        <PackageCheck className="h-3.5 w-3.5" /> Sem entrada no estoque
                    </span>
                    <button
                        onClick={() => setCorrigirAberto(true)}
                        title="Vincula os itens a produtos/insumos e lança a entrada agora, sem mexer na despesa"
                        className="px-3 py-2 min-h-[44px] md:min-h-0 md:py-1.5 bg-white border border-amber-300 text-amber-700 hover:bg-amber-50 rounded-full font-semibold text-xs inline-flex items-center gap-1.5"
                    >
                        <Wrench className="h-3.5 w-3.5" /> Lançar entrada de estoque
                    </button>
                </div>
            )}

            {/* Correção só do estoque/custo — a despesa e os pagamentos ficam intactos */}
            {corrigirAberto && (podeCorrigirEstoque || podeLancarEstoque) && (
                <PainelCorrigirEntrada
                    nota={nota}
                    itensPcp={itensPcp}
                    itensPcpCtl={itensPcpCtl}
                    modo={podeCorrigirEstoque ? 'corrigir' : 'lancar'}
                    onCancelar={() => setCorrigirAberto(false)}
                    onChanged={onChanged}
                />
            )}
            {nota.status === 'CONFERIDA' && (
                <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-sm text-green-800">
                    Despesa gerada a partir desta nota.{' '}
                    <Link to="/contas-pagar" className="font-semibold underline">Ver em Contas a Pagar</Link>
                </div>
            )}
            {nota.status === 'VINCULADA' && (
                <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-sm text-green-800">
                    Nota anexada a despesa(s) que já estavam lançadas — <span className="font-semibold">não gerou despesa nova</span>.{' '}
                    <Link to="/contas-pagar" className="font-semibold underline">Ver em Contas a Pagar</Link>
                </div>
            )}
            {nota.status === 'ENTRADA_REGISTRADA' && (
                <div className="bg-purple-50 border border-purple-200 rounded-lg p-3 text-sm text-purple-900">
                    <div>
                        <span className="font-semibold">Entrada registrada sem pagamento</span>
                        {motivoEntradaLabel(nota.motivoEntrada) ? <> — <span className="font-semibold">{motivoEntradaLabel(nota.motivoEntrada)}</span></> : null}
                        . A nota está arquivada como recebida (com XML e DANFE) e <span className="font-semibold">não gerou despesa</span> no Contas a Pagar.
                    </div>
                    {String(nota.observacaoEntrada || '').trim() && (
                        <div className="mt-1 whitespace-pre-wrap break-words">obs.: {String(nota.observacaoEntrada).trim()}</div>
                    )}
                    {(nota.entradaRegistradaEm || quemRegistrouEntrada) && (
                        <div className="text-xs text-purple-700 mt-1">
                            {nota.entradaRegistradaEm ? `registrada em ${fmtDataHoraAno(nota.entradaRegistradaEm)}` : 'registrada'}
                            {quemRegistrouEntrada ? ` por ${quemRegistrouEntrada}` : ''}
                        </div>
                    )}
                </div>
            )}
            {nota.status === 'CANCELADA_EMITENTE' && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-700">
                    O emitente cancelou esta nota na SEFAZ — ela não deve gerar despesa.
                </div>
            )}

            {/* Faixa da manifestação — RECUSADA (bloco vermelho, com tudo que foi para a Receita).
                Condicionada ao `manifestacaoTipo`, NÃO ao status: cancelamento posterior do
                emitente troca o status e apagaria a prova da nossa recusa. */}
            {ehManifestacaoRecusa(nota.manifestacaoTipo) && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-sm text-red-800">
                    <div className="flex items-start gap-2">
                        <ShieldAlert className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
                        <div className="min-w-0">
                            <span className="font-semibold">Nota recusada na Receita</span>
                            {manifestacaoRotulo ? <> — <span className="font-semibold">{manifestacaoRotulo}</span></> : null}
                            . A manifestação do destinatário foi aceita pela SEFAZ: esta nota{' '}
                            <span className="font-semibold">não gera despesa nem entrada de estoque</span>.
                        </div>
                    </div>
                    {/* Os DOIS fatos na tela quando o emitente cancelou depois da nossa recusa */}
                    {nota.status === 'CANCELADA_EMITENTE' && (
                        <div className="mt-1.5">
                            O emitente <span className="font-semibold">também cancelou</span> esta nota na SEFAZ (aviso acima).
                            Os dois registros valem: <span className="font-semibold">nós recusamos</span> e{' '}
                            <span className="font-semibold">o emitente cancelou</span>.
                        </div>
                    )}
                    {manifestacaoJustificativa && (
                        <div className="mt-1.5 whitespace-pre-wrap break-words">
                            justificativa enviada: {manifestacaoJustificativa}
                        </div>
                    )}
                    <div className="text-xs text-red-700 mt-1">
                        {nota.manifestacaoEm ? `enviada em ${fmtDataHoraAno(nota.manifestacaoEm)}` : 'enviada'}
                        {quemManifestou ? ` por ${quemManifestou}` : ''}
                        {manifestacaoProtocolo ? ` · protocolo ${manifestacaoProtocolo}` : ''}
                    </div>
                </div>
            )}

            {/* Faixa da manifestação — CONFIRMADA (bloco verde discreto, convive com o status da nota) */}
            {nota.manifestacaoTipo === 'CONFIRMADA' && (
                <div className="bg-mint/50 border border-primary/30 rounded-lg p-3 text-sm text-primaryDark">
                    <div className="flex items-start gap-2">
                        <ShieldCheck className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                        <div className="min-w-0">
                            <span className="font-semibold">Operação confirmada na Receita</span> — declaramos à SEFAZ que
                            a mercadoria desta nota chegou e foi aceita.
                        </div>
                    </div>
                    <div className="text-xs text-primaryDark/80 mt-1">
                        {nota.manifestacaoEm ? `confirmada em ${fmtDataHoraAno(nota.manifestacaoEm)}` : 'confirmada'}
                        {quemManifestou ? ` por ${quemManifestou}` : ''}
                        {manifestacaoProtocolo ? ` · protocolo ${manifestacaoProtocolo}` : ''}
                    </div>
                </div>
            )}

            {/* Tentativas que a SEFAZ recusou (a nota ficou intacta) */}
            <ManifestacoesRecusadas nota={nota} />

            {/* Fallback: confirmar a operação na mão (a confirmação automática pode ter falhado) */}
            {manifestarAberto && (
                <PainelManifestacao
                    nota={nota}
                    modo="CONFIRMAR"
                    onCancelar={() => setManifestarAberto(false)}
                    onChanged={onChanged}
                    // A SEFAZ não aceitou: fecha o painel e recarrega a nota, que continua
                    // ABERTA — a tarja âmbar logo acima mostra o motivo devolvido.
                    onFalha={() => { setManifestarAberto(false); onRecarregar?.(); }}
                />
            )}

            {/* Observações da nota (infCpl) */}
            <ObservacoesNota observacoes={nota.observacoes} />

            {/* Despesas já lançadas que receberam esta nota */}
            {parcelasVinculadas.length > 0 && (
                <div>
                    <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
                        <div className="text-xs font-bold uppercase tracking-widest text-gray-600">Vinculada a</div>
                        {podeOperar && parcelasVinculadas.length > 1 && (
                            <button
                                onClick={() => desvincular()}
                                disabled={!!desvinculando}
                                className="px-3 py-2 min-h-[44px] md:min-h-0 md:py-1.5 bg-white border border-red-300 text-red-700 hover:bg-red-50 rounded-full font-medium text-xs inline-flex items-center gap-1.5 disabled:opacity-50"
                            >
                                <Unlink className="h-3.5 w-3.5" />
                                {desvinculando === 'TODAS' ? 'Desvinculando…' : 'Desvincular tudo'}
                            </button>
                        )}
                    </div>
                    <div className="space-y-2">
                        {parcelasVinculadas.map((p, idx) => {
                            const id = String(p.parcelaPagarId ?? idx);
                            const totalParc = Number(p.totalParcelas || 0);
                            return (
                                <div key={id} className="border border-gray-200 rounded-lg p-3">
                                    <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-2">
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <span className="text-sm font-medium text-gray-900 break-words">
                                                    {p.descricao || 'Despesa sem descrição'}
                                                </span>
                                                <BadgeStatusParcelaPagar status={p.statusParcela} />
                                            </div>
                                            <div className="text-xs text-gray-500 mt-0.5">
                                                {p.numeroParcela != null ? `parcela ${p.numeroParcela}${totalParc ? `/${totalParc}` : ''} · ` : ''}
                                                vence {fmtData(p.dataVencimento)} · parcela de R$ {fmt(p.valorParcela)}
                                            </div>
                                            <div className="text-sm text-gray-900 mt-0.5">
                                                Valor desta nota nesta parcela: <span className="font-semibold">R$ {fmt(p.valorVinculado)}</span>
                                            </div>
                                            {p.tipoDiferenca && p.tipoDiferenca !== 'NENHUMA' && (
                                                <div className="text-xs text-amber-700 mt-0.5">
                                                    diferença tratada como{' '}
                                                    <span className="font-semibold">
                                                        {ACOES_DIFERENCA.find(a => a.value === p.tipoDiferenca)?.label || p.tipoDiferenca}
                                                    </span>
                                                </div>
                                            )}
                                            {String(p.observacao || '').trim() && (
                                                <div className="text-xs text-gray-500 mt-0.5 whitespace-pre-wrap break-words">
                                                    obs.: {String(p.observacao).trim()}
                                                </div>
                                            )}
                                        </div>
                                        {podeOperar && p.parcelaPagarId != null && (
                                            <button
                                                onClick={() => desvincular(p.parcelaPagarId)}
                                                disabled={!!desvinculando}
                                                className="shrink-0 px-3 py-2 min-h-[44px] md:min-h-0 md:py-1.5 bg-white border border-gray-300 text-gray-600 hover:bg-gray-50 rounded-full font-medium text-xs inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                                            >
                                                <Unlink className="h-3.5 w-3.5" />
                                                {desvinculando === id ? 'Desvinculando…' : 'Desvincular'}
                                            </button>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                    <div className="mt-2 text-xs text-gray-500">
                        Total vinculado: <span className="font-semibold text-gray-700">R$ {fmt(somaVinculada)}</span>
                        {' '}de R$ {fmt(nota.valorTotal)} da nota.{' '}
                        <Link to="/contas-pagar" className="font-semibold underline">Abrir Contas a Pagar</Link>
                    </div>
                </div>
            )}

            {/* Itens */}
            <div>
                <div className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-2">{ehServico ? 'Serviço da nota' : 'Itens da nota'}</div>
                <div className="space-y-2">
                    {itensNota.length === 0 && (
                        <div className="text-sm text-gray-400 border border-gray-200 rounded-lg p-3">Nenhum item encontrado no XML desta nota.</div>
                    )}
                    {itensNota.map((it, idx) => (
                        <div key={it.id || idx} className="border border-gray-200 rounded-lg p-3">
                            <div className="text-sm font-medium text-gray-900 whitespace-pre-wrap break-words">{it.descricao || `Item ${it.numeroItem || idx + 1}`}</div>
                            <div className="text-xs text-gray-500">
                                {ehServico
                                    ? <>Valor: R$ {fmt(it.valorTotal)}</>
                                    : <>
                                        {it.codigoFornecedor ? `cód. do fornecedor ${it.codigoFornecedor} · ` : ''}
                                        {it.cfop ? `CFOP ${it.cfop} · ` : ''}
                                        {fmtQtd(it.quantidade)} {it.unidade || 'un'} × R$ {fmt(it.valorUnitario)} = R$ {fmt(it.valorTotal)}
                                    </>}
                            </div>
                            {String(it.infAdProd || '').trim() && (
                                <div className="text-xs text-gray-400 mt-0.5 whitespace-pre-wrap break-words">{String(it.infAdProd).trim()}</div>
                            )}
                            {/* O que ESTA nota somou no estoque (ledger) tem prioridade sobre a memória
                                do de-para — a memória pode ter mudado numa nota posterior do fornecedor. */}
                            {aplicadoPorItem.get(it.id) ? (
                                <div className="text-xs text-gray-600 mt-1">
                                    → entrou como <span className="font-semibold">{aplicadoPorItem.get(it.id).nome || 'produto removido'}</span>
                                    {' · '}{fmtQtd(aplicadoPorItem.get(it.id).quantidade)} {aplicadoPorItem.get(it.id).unidade || 'un'}
                                    {aplicadoPorItem.get(it.id).custoUnitario != null
                                        ? ` · custo R$ ${fmtCusto(aplicadoPorItem.get(it.id).custoUnitario)}/${aplicadoPorItem.get(it.id).unidade || 'un'}`
                                        : ''}
                                </div>
                            ) : it.semEstoqueMotivo ? (
                                /* Item conferido como "não é estoque" — nada de item mudo:
                                   mostra o motivo, quem marcou e quando (campos do GET /:id). */
                                <div className="text-xs text-gray-600 mt-1">
                                    → <span className="font-semibold">não é estoque</span>
                                    {` · ${motivoSemEstoqueLabel(it.semEstoqueMotivo)}`}
                                    {String(it.semEstoqueObs || '').trim() ? ` — ${String(it.semEstoqueObs).trim()}` : ''}
                                    {(it.semEstoqueMarcadoPorNome || it.semEstoqueMarcadoEm) && (
                                        <span className="text-gray-500">
                                            {it.semEstoqueMarcadoPorNome ? ` (marcado por ${it.semEstoqueMarcadoPorNome}` : ' ('}
                                            {it.semEstoqueMarcadoEm ? `${it.semEstoqueMarcadoPorNome ? ' em ' : 'marcado em '}${fmtDataHoraAno(it.semEstoqueMarcadoEm)}` : ''}
                                            {')'}
                                        </span>
                                    )}
                                </div>
                            ) : it.vinculo?.nome ? (
                                <div className="text-xs text-gray-600 mt-1">
                                    → vinculado a <span className="font-semibold">{it.vinculo.nome}</span>
                                    {it.vinculo.fatorConversao != null
                                        ? ` (1 ${it.unidade || 'un'} = ${fmtQtd(it.vinculo.fatorConversao)} ${it.vinculo.unidade || 'un'})`
                                        : ''}
                                </div>
                            ) : null}
                            {String(it.vinculo?.categoria || '').trim() && (
                                <div className="text-xs text-gray-500 mt-1">categoria: <span className="font-medium text-gray-700">{it.vinculo.categoria}</span></div>
                            )}
                        </div>
                    ))}
                </div>
            </div>

            {/* Duplicatas do XML */}
            {duplicatas.length > 0 && (
                <div>
                    <div className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-2">Parcelas (duplicatas do XML)</div>
                    <div className="space-y-2">
                        {duplicatas.map((d, idx) => (
                            <div key={idx} className="border border-gray-200 rounded-lg px-3 py-2.5 flex items-center justify-between gap-2 text-sm">
                                <span className="text-gray-700">
                                    Parcela {d.numero || idx + 1} · vence {fmtData(d.vencimento)}
                                </span>
                                <span className="font-semibold text-gray-900">R$ {fmt(d.valor)}</span>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* Ações */}
            <div className="flex flex-col md:flex-row gap-3 pt-1">
                <BotaoImprimirDanfe id={nota.id} rotulo={ehServico ? 'Imprimir DANFSE' : 'Imprimir DANFE'} />
                <button
                    onClick={() => baixarXmlNota(nota)}
                    className="w-full md:w-auto px-4 py-3 md:py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-md font-medium text-sm inline-flex items-center justify-center gap-1.5"
                >
                    <FileDown className="h-4 w-4" /> Ver XML
                </button>
                {podeConfirmarOperacao && !manifestarAberto && (
                    <button
                        onClick={() => setManifestarAberto(true)}
                        title="Declara à Receita Federal que a mercadoria desta nota chegou (Confirmação da Operação)."
                        className="w-full md:w-auto px-4 py-3 md:py-2 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-sm inline-flex items-center justify-center gap-1.5"
                    >
                        <ShieldCheck className="h-4 w-4" /> Confirmar operação
                    </button>
                )}
                {nota.status === 'IGNORADA' && podeOperar && (
                    <button
                        onClick={reativar}
                        disabled={reativando}
                        className="w-full md:w-auto px-4 py-3 md:py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-md font-medium text-sm disabled:opacity-50"
                    >
                        {reativando ? 'Reativando…' : 'Reativar nota'}
                    </button>
                )}
                {nota.status === 'CONFERIDA' && podeOperar && (
                    <button
                        onClick={cancelarEntrada}
                        disabled={cancelando}
                        className="w-full md:w-auto px-4 py-3 md:py-2 bg-white border border-red-300 text-red-700 hover:bg-red-50 rounded-md font-medium text-sm disabled:opacity-50"
                    >
                        {cancelando ? 'Cancelando…' : 'Cancelar entrada e refazer'}
                    </button>
                )}
                {nota.status === 'ENTRADA_REGISTRADA' && podeOperar && (
                    <button
                        onClick={desfazerEntrada}
                        disabled={desfazendoEntrada}
                        title="Desfaz o registro de entrada sem pagamento — a nota volta para conferência."
                        className="w-full md:w-auto px-4 py-3 md:py-2 bg-white border border-red-300 text-red-700 hover:bg-red-50 rounded-md font-medium text-sm disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
                    >
                        <Undo2 className="h-4 w-4" />
                        {desfazendoEntrada ? 'Desfazendo…' : 'Desfazer registro'}
                    </button>
                )}
            </div>
        </div>
    );
};

export default NotasRecebidasPage;
