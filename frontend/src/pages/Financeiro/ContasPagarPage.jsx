import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import contasPagarService from '../../services/contasPagarService';
import fornecedorService from '../../services/fornecedorService';
import {
    Wallet, X, Trash2, FileText, RefreshCw, MoreVertical, Loader2, Undo2, Filter, Package, Printer, Copy, Pencil
} from 'lucide-react';
import toast from 'react-hot-toast';
import ComboBusca from '../../components/ComboBusca';
import SelectBusca from '../../components/SelectBusca';
import MultiSelect from '../../components/MultiSelect';
import AnexosEntidade, { AbrirAnexos } from '../../components/Anexos/AnexosEntidade';
import FiltroPeriodo, { usePeriodoSalvo } from '../../components/FiltroPeriodo';
import { useFiltrosSalvos } from '../../hooks/useFiltrosSalvos';
import useConfirmarCustoForaDaCurva, { gravarComAvisoDeCusto } from '../../hooks/useConfirmarCustoForaDaCurva';
import { formatarDoc } from '../../utils/documento';
import CampoNumero from '../../components/CampoNumero'; // CNPJ/CPF (inclui alfanumérico)

const mesAtual = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }).slice(0, 7);
// Período por DATA (YYYY-MM-DD). Default: do 1º ao último dia do mês corrente.
const primeiroDiaMesAtual = () => `${mesAtual()}-01`;
const ultimoDiaDoMes = (ym) => { const [a, m] = ym.split('-').map(Number); return `${ym}-${String(new Date(a, m, 0).getDate()).padStart(2, '0')}`; };
const ultimoDiaMesAtual = () => ultimoDiaDoMes(mesAtual());

// ── Helpers ──
const fmt = (v) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 });
// Valor unitário: até 4 casas para não perder precisão em itens baratos (ex.: R$ 0,3333)
const fmtUnit = (v) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const fmtData = (d) => d ? new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '—';
const toYMD = (d) => d ? new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) : '';
const hojeYMD = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const parseNum = (v) => parseFloat(String(v ?? '').replace(/\./g, '').replace(',', '.')) || 0;
// Quantidade: sem casas forçadas (20 → "20", 2,5 → "2,5") e no formato que o parseNum lê de volta
const fmtQtd = (v) => Number(v || 0).toLocaleString('pt-BR', { maximumFractionDigits: 3 });

// Assinatura da lista de produtos da despesa — serve para saber se o usuário REALMENTE
// mexeu nos produtos antes de chamar a rota que estorna e relança o estoque. Só o que
// importa para o estoque entra (vínculo + quantidade + valor total); a ordem é ignorada.
const assinaturaItens = (lista) => JSON.stringify(
    (lista || [])
        .map((it) => [
            it.vinculo,
            Math.round(parseNum(it.quantidade) * 1000) / 1000,
            Math.round(parseNum(it.valorTotal) * 100) / 100
        ])
        // Ordena pela TUPLA inteira (não só pelo vínculo): duas linhas do mesmo produto
        // não deixam a ordenação ambígua, então a assinatura de uma mesma lista é sempre
        // igual a ela mesma — nada de falso "mudou"/"não mudou".
        .sort((a, b) => String(a).localeCompare(String(b)))
);

// Estoque: AVISO × INFORMATIVO.
// `avisos` = o que EXIGE ação do usuário (estoque ficou negativo, insumo do PCP travou em
// zero, custo que NÃO deu para recalcular) → ⚠️. `infos` = recado, nada a fazer ("custo de
// X recalculado", "custo devolvido ao valor de antes desta compra") → ℹ️ neutro.
// Tolerante de propósito: backend antigo manda só `avisos`, backend novo manda os dois —
// e se algum vier vazio/ausente a tela não pisca nada nem quebra.
const mostrarAvisosEstoque = (...fontes) => {
    const avisos = [];
    const infos = [];
    for (const f of fontes) {
        if (!f || typeof f !== 'object') continue;
        if (Array.isArray(f.avisos)) avisos.push(...f.avisos);
        if (Array.isArray(f.infos)) infos.push(...f.infos);
    }
    const limpar = (arr) => [...new Set(arr.map(x => String(x || '').trim()).filter(Boolean))];
    limpar(avisos).forEach(a => toast(a, { icon: '⚠️', duration: 6000 }));
    limpar(infos).forEach(i => toast(i, { icon: 'ℹ️', duration: 5000 }));
};

// Descrição que vai para o backend em cada produto (CompraItem.descricaoFornecedor).
// Linha que JÁ existia na despesa devolve a descrição do FORNECEDOR: a rota estorna e
// relança a lista INTEIRA, então mandar o nome do catálogo reescrevia a descrição de todas
// as linhas — inclusive as que o usuário nem tocou ("PALMITO PUPUNHA" virava "Palmito
// pupunha [QA]"). Linha nova não tem descrição de fornecedor: vai o nome do catálogo.
const descricaoEnvio = (it) => String(it?.descOriginal || '').trim() || it?.nome;

// "a", "a e b", "a, b e c" — para dizer ao usuário exatamente o que salvou e o que não salvou
const listaPt = (arr) => (arr.length <= 1 ? (arr[0] || '') : `${arr.slice(0, -1).join(', ')} e ${arr[arr.length - 1]}`);
const PARTE_ITENS = 'os produtos (estoque e custo)';

const STATUS_PARCELA = {
    ABERTO: { label: 'Aberto', cls: 'bg-blue-100 text-blue-800' },
    PENDENTE: { label: 'Aberto', cls: 'bg-blue-100 text-blue-800' },
    VENCIDO: { label: 'Vencido', cls: 'bg-red-100 text-red-700' },
    PARCIAL: { label: 'Parcial', cls: 'bg-yellow-100 text-yellow-800' },
    PAGO: { label: 'Pago', cls: 'bg-green-100 text-green-800' },
    CANCELADO: { label: 'Cancelado', cls: 'bg-gray-100 text-gray-700' }
};

const FORMAS_PGTO = ['PIX', 'Boleto', 'Transferência', 'Dinheiro', 'Cartão'];

// Forma de pagamento legível: baixas gravam o enum do CA (BOLETO_BANCARIO...);
// baixas antigas/manuais podem já vir como texto livre ("Boleto") — passa direto.
const FORMA_PGTO_LABEL = {
    DINHEIRO: 'Dinheiro', BOLETO_BANCARIO: 'Boleto bancário', PIX_PAGAMENTO_INSTANTANEO: 'PIX',
    CARTAO_CREDITO: 'Cartão de crédito', CARTAO_DEBITO: 'Cartão de débito',
    TRANSFERENCIA_BANCARIA: 'Transferência', DEPOSITO_BANCARIO: 'Depósito',
    CHEQUE: 'Cheque', DEBITO_AUTOMATICO: 'Débito automático', OUTRO: 'Outro'
};
const labelFormaPgto = (f) => (f ? (FORMA_PGTO_LABEL[String(f).toUpperCase()] || f) : null);

// "Status: Todos" (padrão) NÃO mostra cancelados — para vê-los junto das demais
// há a opção "Todos (com cancelados)"; "Cancelado" mostra só eles.
const STATUS_OPCOES = [
    { value: '', label: 'Status: Todos' },
    { value: 'ABERTO', label: 'Aberto' },
    { value: 'VENCIDO', label: 'Vencido' },
    { value: 'PARCIAL', label: 'Parcial' },
    { value: 'PAGO', label: 'Pago' },
    { value: 'CANCELADO', label: 'Cancelado' },
    { value: 'TODOS', label: 'Todos (com cancelados)' }
];

// Nome do fornecedor com fallback seguro (nunca "undefined")
const nomeFornecedor = (f) => f?.nomeFantasia || f?.razaoSocial || 'Sem fornecedor';

// Números das notas ANEXADAS a esta parcela em Notas Recebidas ("vincular NF a parcela já lançada").
// O backend pode ainda não mandar esse campo na listagem — nesse caso volta [] e nada muda na tela.
const notasVinculadasDaParcela = (parcela) => (Array.isArray(parcela?.notasVinculadas) ? parcela.notasVinculadas : [])
    .map(n => String(n?.numero || '').trim())
    .filter(Boolean);

// Texto da coluna/linha NOTA: número do lançamento + notas vinculadas depois (sem repetir).
const textoNota = (conta, parcela) => {
    const nums = [];
    const doLancamento = String(conta?.numeroNota || '').trim();
    if (doLancamento) nums.push(doLancamento);
    for (const n of notasVinculadasDaParcela(parcela)) if (!nums.includes(n)) nums.push(n);
    return nums.join(' · ');
};

// ── Recibo A4 ─────────────────────────────────────────────
const EMPRESA = {
    nome: 'HARDT DOCES E SALGADOS LTDA',
    cnpj: '08.766.459/0001-02',
    ie: '255372744',
    endereco: 'R 15 DE OUTUBRO, 170, Joinville - SC',
    cep: '89239-700',
    cidadeUf: 'Joinville (SC)'
};

// Valor por extenso em pt-BR (até centenas de milhões), com centavos
const extensoAte999 = (n) => {
    const U = ['', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez', 'onze', 'doze', 'treze', 'quatorze', 'quinze', 'dezesseis', 'dezessete', 'dezoito', 'dezenove'];
    const D = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa'];
    const C = ['', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos', 'seiscentos', 'setecentos', 'oitocentos', 'novecentos'];
    if (n === 0) return '';
    if (n === 100) return 'cem';
    const c = Math.floor(n / 100), r = n % 100;
    const dezenas = r < 20 ? U[r] : `${D[Math.floor(r / 10)]}${r % 10 ? ` e ${U[r % 10]}` : ''}`;
    return [c ? C[c] : '', r ? dezenas : ''].filter(Boolean).join(' e ');
};
const valorPorExtenso = (valor) => {
    const cents = Math.round(Number(valor || 0) * 100);
    const inteiro = Math.floor(cents / 100);
    const centavos = cents % 100;
    const partes = [];
    const milhoes = Math.floor(inteiro / 1000000);
    const milhares = Math.floor((inteiro % 1000000) / 1000);
    const resto = inteiro % 1000;
    if (milhoes) partes.push(milhoes === 1 ? 'um milhão' : `${extensoAte999(milhoes)} milhões`);
    if (milhares) partes.push(milhares === 1 ? 'mil' : `${extensoAte999(milhares)} mil`);
    if (resto) partes.push(extensoAte999(resto));
    const reais = inteiro > 0 ? `${partes.join(' e ')} ${inteiro === 1 ? 'real' : 'reais'}` : '';
    const centTxt = centavos > 0 ? `${extensoAte999(centavos)} ${centavos === 1 ? 'centavo' : 'centavos'}` : '';
    const texto = [reais, centTxt].filter(Boolean).join(' e ') || 'zero real';
    return texto.charAt(0).toUpperCase() + texto.slice(1);
};

const escapeHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Monta o HTML de UM recibo (bloco .rc). Reutilizado no recibo único e no lote.
const montarReciboHtml = (conta, parcela, totalParcelas) => {
    const pagamentos = (parcela.pagamentos || []).filter(pg => !pg.estornado);
    const totalPago = pagamentos.reduce((s, pg) => s + Number(pg.valorPago || 0) + Number(pg.juros || 0) + Number(pg.multa || 0), 0);
    const pago = totalPago > 0.009;
    const valor = pago ? totalPago : Number(parcela.valor || 0);
    const forn = conta.fornecedor || {};
    const nomeForn = forn.razaoSocial || forn.nomeFantasia || 'FORNECEDOR';

    // Referência: O QUE está sendo pago (descrição + nota + categoria + parcela)
    const refPartes = [];
    if (conta.descricao) refPartes.push(`"${conta.descricao}"`);
    if (conta.numeroNota) refPartes.push(`nota ${conta.numeroNota}`);
    if (conta.categoria) refPartes.push(conta.categoria);
    const refTexto = refPartes.length ? refPartes.join(' · ') : 'despesa sem descrição';
    const parcTexto = totalParcelas > 1 ? `da parcela ${parcela.numeroParcela}/${totalParcelas}` : 'da parcela única';
    const vencTexto = parcela.dataVencimento ? `, com vencimento em ${fmtData(parcela.dataVencimento)}` : '';

    const dataExtenso = new Date().toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'America/Sao_Paulo' });

    const corpoHtml = `
        <div class="rc">
            <div class="rc-rule"></div>
            <div class="rc-header">
                <img src="/logo-hardt.png" alt="Hardt" class="rc-logo" />
                <div class="rc-emp">
                    <div>${escapeHtml(EMPRESA.nome)}</div>
                    <div>CNPJ/CPF: ${EMPRESA.cnpj} &nbsp;IE: ${EMPRESA.ie}</div>
                    <div>${escapeHtml(EMPRESA.endereco)}</div>
                    <div>CEP: ${EMPRESA.cep}</div>
                </div>
            </div>
            <div class="rc-rule"></div>
            <div class="rc-titulo">
                <h1>Recibo</h1>
                <div class="rc-valor"><span>R$</span>${fmt(valor)}</div>
            </div>
            <div class="rc-dash"></div>
            <p class="rc-texto">
                Recebi de <b>${escapeHtml(EMPRESA.nome)}</b> a importância de <b>${escapeHtml(valorPorExtenso(valor))}</b>
                referente ao pagamento ${pago ? 'total ' : ''}${parcTexto} de ${escapeHtml(refTexto)}${vencTexto}.
            </p>
            <p class="rc-texto">
                Para confirmar a veracidade deste documento e da quantia paga, assino neste documento
                firmando o presente recibo nesta data.
            </p>
            <p class="rc-data">${EMPRESA.cidadeUf}, ${dataExtenso}</p>
            <div class="rc-assinatura">
                <div class="rc-linha"></div>
                <div class="rc-nome">${escapeHtml(String(nomeForn).toUpperCase())}</div>
                ${forn.cnpjCpf ? `<div class="rc-doc">CNPJ/CPF: ${escapeHtml(formatarDoc(forn.cnpjCpf))}</div>` : ''}
            </div>
        </div>`;

    return corpoHtml;
};

const RECIBO_ESTILOS = `
    .rc { font-family: 'Manrope', -apple-system, sans-serif; color: rgba(0,0,0,0.87); max-width: 180mm; margin: 0 auto; padding-top: 6mm; }
    .rc-rule { border-top: 2.5pt solid #111; margin: 6mm 0; }
    .rc-header { display: flex; align-items: center; gap: 8mm; padding: 2mm 0; }
    .rc-logo { height: 22mm; width: auto; }
    .rc-emp { font-size: 11pt; color: #666; line-height: 1.65; }
    .rc-titulo { display: flex; align-items: baseline; justify-content: space-between; margin: 4mm 0 2mm; }
    .rc-titulo h1 { font-size: 26pt; font-weight: 800; margin: 0; color: #111; }
    .rc-valor { font-size: 24pt; font-weight: 500; color: #777; }
    .rc-valor span { font-size: 13pt; margin-right: 1mm; }
    .rc-dash { border-top: 1.5pt dashed #999; margin: 3mm 0 10mm; }
    .rc-texto { font-size: 12.5pt; line-height: 1.6; margin: 0 0 8mm; }
    .rc-data { text-align: center; font-size: 12.5pt; margin: 14mm 0 18mm; }
    .rc-assinatura { text-align: center; }
    .rc-linha { border-top: 1pt solid #111; width: 70%; margin: 0 auto 3mm; }
    .rc-nome { font-size: 12.5pt; letter-spacing: 0.03em; }
    .rc-doc { font-size: 12pt; margin-top: 2mm; }
    /* Um recibo por folha (lote) */
    .rc-folha { break-after: page; page-break-after: always; }
    .rc-folha:last-child { break-after: auto; page-break-after: auto; }`;

// Imprime 1+ recibos NA PRÓPRIA PÁGINA (@media print) — nunca window.open/iframe (regra do PWA/iPad)
const imprimirReciboNaPagina = (corpoHtml) => {
    document.getElementById('area-impressao')?.remove();
    document.getElementById('estilo-impressao')?.remove();
    const style = document.createElement('style');
    style.id = 'estilo-impressao';
    style.textContent = `
        @page { size: A4 portrait; margin: 12mm; }
        #area-impressao { display: none; }
        @media print {
            html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; height: auto !important; }
            body > *:not(#area-impressao) { display: none !important; }
            #root { display: none !important; }
            #area-impressao { display: block !important; }
            #area-impressao * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
            ${RECIBO_ESTILOS}
        }`;
    document.head.appendChild(style);
    const area = document.createElement('div');
    area.id = 'area-impressao';
    area.innerHTML = corpoHtml;
    document.body.appendChild(area);
    const limpar = () => { area.remove(); style.remove(); window.removeEventListener('afterprint', limpar); };
    window.addEventListener('afterprint', limpar);
    setTimeout(limpar, 60000);
    void area.offsetHeight;
    window.print(); // síncrono no clique (senão o iOS bloqueia)
};

// Recibo de UMA parcela
const imprimirRecibo = (conta, parcela, totalParcelas) =>
    imprimirReciboNaPagina(montarReciboHtml(conta, parcela, totalParcelas));

// Vários recibos de uma vez — um por folha
const imprimirRecibosLote = (itens) => {
    const corpo = itens
        .map(({ conta, parcela, totalParcelas }) => `<div class="rc-folha">${montarReciboHtml(conta, parcela, totalParcelas)}</div>`)
        .join('');
    imprimirReciboNaPagina(corpo);
};

// Parcela vencida e ainda em aberto?
const parcelaVencida = (p) => {
    if (!p) return false;
    if (p.status === 'VENCIDO') return true;
    const emAberto = p.status === 'ABERTO' || p.status === 'PENDENTE' || p.status === 'PARCIAL';
    return emAberto && toYMD(p.dataVencimento) !== '' && toYMD(p.dataVencimento) < hojeYMD();
};

const BadgeStatusParcela = ({ parcela }) => {
    const status = parcelaVencida(parcela) ? 'VENCIDO' : (parcela?.status || 'ABERTO');
    const cfg = STATUS_PARCELA[status] || STATUS_PARCELA.ABERTO;
    return <span className={`px-2 py-1 text-xs font-semibold rounded-full ${cfg.cls}`}>{cfg.label}</span>;
};

// Opções de mês (12 últimos meses, mais recente primeiro)
const labelMesAno = (mesYM) => {
    const [ano, mes] = mesYM.split('-');
    const d = new Date(Number(ano), Number(mes) - 1, 1);
    const l = d.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
    return (l.charAt(0).toUpperCase() + l.slice(1)).replace(' de ', '/');
};

// Últimos 24 meses (mais recente primeiro) — cobre o histórico importado do Conta Azul
const mesesOpcoes = () => {
    const ops = [];
    const agora = new Date();
    for (let i = 0; i < 24; i++) {
        const d = new Date(agora.getFullYear(), agora.getMonth() - i, 1);
        const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        ops.push({ value, label: labelMesAno(value) });
    }
    return ops;
};

const nomeMes = (mesYM) => {
    if (!mesYM) return 'no mês';
    const [ano, mes] = mesYM.split('-');
    const d = new Date(Number(ano), Number(mes) - 1, 1);
    return d.toLocaleDateString('pt-BR', { month: 'long' });
};

// 'YYYY-MM-DD' → 'DD/MM/YYYY' (sem virar dia anterior por fuso)
const dmy = (ymd) => (ymd ? ymd.split('-').reverse().join('/') : '');

// Rótulo do período (datas) escolhido — para cabeçalho e KPIs
const rotuloPeriodo = (de, ate) => {
    if (!de && !ate) return 'Todas as datas';
    if (de && ate && de === ate) return dmy(de);
    if (de && ate) return `${dmy(de)} → ${dmy(ate)}`;
    if (de) return `A partir de ${dmy(de)}`;
    return `Até ${dmy(ate)}`;
};

// ═══════════════════════════════════════════════════════════
// PÁGINA
// ═══════════════════════════════════════════════════════════
const METODO_OPCOES = [
    { value: 'BOLETO', label: 'Boleto' },
    { value: 'CARTAO', label: 'Cartão' },
    { value: 'PIX', label: 'Pix' },
    { value: 'NAO_INFORMADO', label: 'Não informado' },
    { value: 'OUTROS', label: 'Outros' },
];
// Etiqueta só para os três tipos principais (cores do design system)
const tipoPagamento = (conta) => {
    const m = String(conta?.metodoPagamentoCA || '').toUpperCase();
    if (m.startsWith('BOLETO')) return { rotulo: 'Boleto', cls: 'bg-amber-100 text-amber-700' };
    if (m.includes('CARTAO')) return { rotulo: 'Cartão', cls: 'bg-purple-100 text-purple-700' };
    if (m.startsWith('PIX')) return { rotulo: 'Pix', cls: 'bg-green-100 text-green-800' };
    return null;
};
const BadgeMetodo = ({ conta }) => {
    const t = tipoPagamento(conta);
    return t ? <span className={`px-2 py-1 text-xs font-semibold rounded-full whitespace-nowrap ${t.cls}`}>{t.rotulo}</span> : null;
};

const ContasPagarPage = () => {
    const { hasPermission } = useAuth();
    const podeBaixar = hasPermission('Pode_Baixar_Contas_Pagar');

    const [kpis, setKpis] = useState({});
    const [contas, setContas] = useState([]);
    const [loading, setLoading] = useState(false);
    const [categorias, setCategorias] = useState([]);
    const [categoriasErro, setCategoriasErro] = useState(false);
    const [fornecedores, setFornecedores] = useState([]);

    // Filtros persistem POR USUÁRIO (padrão do sistema): status/categoria salvos
    // direto; o período pelo PRESET via usePeriodoSalvo ("Este mês" é recalculado
    // a cada abertura — só o personalizado salva datas exatas). Busca não persiste.
    const [filtrosSalvos, setFiltrosSalvos] = useFiltrosSalvos('contas-pagar', { status: '', categoria: '', metodos: [] });
    const [periodo, periodoCtl] = usePeriodoSalvo('contas-pagar'); // preset padrão: 'mes'
    const [filtros, setFiltros] = useState({
        busca: '',
        descricao: '',
        status: filtrosSalvos.status,
        categoria: filtrosSalvos.categoria,
        metodos: Array.isArray(filtrosSalvos.metodos) ? filtrosSalvos.metodos : [],
        dataDe: periodo.de,  // '' = sem início (mais antigo)
        dataAte: periodo.ate // '' = sem fim (mais novo). Ambos '' = todas as datas
    });
    const [buscaInput, setBuscaInput] = useState('');
    const [descricaoInput, setDescricaoInput] = useState('');

    // Espelha no armazenamento só a parte persistível dos filtros
    useEffect(() => {
        setFiltrosSalvos({ status: filtros.status, categoria: filtros.categoria, metodos: filtros.metodos });
    }, [filtros.status, filtros.categoria, filtros.metodos]); // eslint-disable-line react-hooks/exhaustive-deps

    // O período resolvido do FiltroPeriodo alimenta dataDe/dataAte — o resto da
    // tela (fetch, linhas, rótulos) continua olhando só filtros.dataDe/dataAte.
    useEffect(() => {
        setFiltros(f => (f.dataDe === periodo.de && f.dataAte === periodo.ate
            ? f : { ...f, dataDe: periodo.de, dataAte: periodo.ate }));
    }, [periodo.de, periodo.ate]);

    // Quantos filtros estão ativos (para sinalizar na tela)
    const filtrosAtivos = useMemo(() => {
        let n = 0;
        if (filtros.busca) n++;
        if (filtros.descricao) n++;
        if (filtros.status) n++;
        if (filtros.categoria) n++;
        if (filtros.metodos.length > 0) n++;
        if (!periodo.padrao) n++; // período diferente do padrão ("Este mês")
        return n;
    }, [filtros, periodo.padrao]);

    // Rótulo curto do período para os KPIs ("Em aberto (…)")
    const kpiPeriodo = useMemo(() => {
        if (!filtros.dataDe && !filtros.dataAte) return 'total';
        return 'período';
    }, [filtros.dataDe, filtros.dataAte]);

    const limparFiltros = () => {
        periodoCtl.limpar();
        setFiltros({ busca: '', descricao: '', status: '', categoria: '', metodos: [], dataDe: primeiroDiaMesAtual(), dataAte: ultimoDiaMesAtual() });
        setBuscaInput('');
        setDescricaoInput('');
    };

    // Modais
    const [despesaModal, setDespesaModal] = useState(null); // { conta: null } = nova | { conta } = editar
    const [baixaModal, setBaixaModal] = useState(null);     // { conta, parcela }
    const [detalheConta, setDetalheConta] = useState(null); // conta
    // Conta cujo modal de detalhes foi fechado para abrir uma ação (editar/baixar/duplicar).
    // Se o usuário cancelar a ação, os detalhes voltam sozinhos — nunca ficam dois modais empilhados.
    const [voltarDetalhe, setVoltarDetalhe] = useState(null);
    const abrirAcaoDoDetalhe = (conta, abrir) => { setVoltarDetalhe(conta); setDetalheConta(null); abrir(); };
    const fecharAcao = (fechar) => { fechar(); if (voltarDetalhe) { setDetalheConta(voltarDetalhe); setVoltarDetalhe(null); } };
    const concluirAcao = (fechar) => { fechar(); setVoltarDetalhe(null); setDetalheConta(null); fetchData(); };


    // Debounce da busca
    useEffect(() => {
        const t = setTimeout(() => setFiltros(f => (f.busca === buscaInput.trim() ? f : { ...f, busca: buscaInput.trim() })), 400);
        return () => clearTimeout(t);
    }, [buscaInput]);

    useEffect(() => {
        const t = setTimeout(() => setFiltros(f => (f.descricao === descricaoInput.trim() ? f : { ...f, descricao: descricaoInput.trim() })), 400);
        return () => clearTimeout(t);
    }, [descricaoInput]);

    const fetchData = useCallback(async () => {
        setLoading(true);
        try {
            const params = {};
            if (filtros.busca) params.busca = filtros.busca;
            if (filtros.descricao) params.descricao = filtros.descricao;
            if (filtros.status) params.status = filtros.status;
            if (filtros.categoria) params.categoria = filtros.categoria;
            if (filtros.metodos.length > 0) {
                params.metodo = filtros.metodos.join(',');
            }
            if (filtros.dataDe) params.de = filtros.dataDe;
            if (filtros.dataAte) params.ate = filtros.dataAte;
            const data = await contasPagarService.listar(params);
            setKpis(data?.kpis || {});
            setContas(data?.contas || []);
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao carregar contas a pagar');
        } finally {
            setLoading(false);
        }
    }, [filtros]);

    useEffect(() => { fetchData(); }, [fetchData]);

    useEffect(() => {
        contasPagarService.categorias()
            .then(cats => { setCategorias(Array.isArray(cats) ? cats : []); setCategoriasErro(false); })
            .catch(() => setCategoriasErro(true));
        fornecedorService.listar().then(f => setFornecedores(Array.isArray(f) ? f : [])).catch(() => {});
    }, []);

    // Uma linha por parcela
    const linhas = useMemo(() => {
        const flat = [];
        contas.forEach(c => {
            const totalParcelas = (c.parcelas || []).length;
            (c.parcelas || []).forEach(p => flat.push({ conta: c, parcela: p, totalParcelas }));
        });
        let rows = flat;
        // Período por VENCIMENTO da parcela: o backend devolve a conta inteira se
        // qualquer parcela cair no período — aqui filtramos as LINHAS para mostrar
        // só as parcelas que vencem dentro dele (ex.: seguro 12x não inunda o mês).
        if (filtros.dataDe || filtros.dataAte) {
            rows = rows.filter(({ parcela }) => {
                const v = toYMD(parcela.dataVencimento);
                if (!v) return true;
                if (filtros.dataDe && v < filtros.dataDe) return false;
                if (filtros.dataAte && v > filtros.dataAte) return false;
                return true;
            });
        }
        if (filtros.status !== 'TODOS') {
            rows = rows.filter(({ parcela }) => {
                const s = parcela.status;
                const emAberto = s === 'ABERTO' || s === 'PENDENTE' || s === 'PARCIAL';
                switch (filtros.status) {
                    // Padrão ("Status: Todos"): tudo MENOS cancelados — quem quiser
                    // vê-los usa "Todos (com cancelados)" ou "Cancelado".
                    case '': return s !== 'CANCELADO';
                    // "Aberto" = toda parcela não paga (vencida ou não) — bate com o KPI "Em aberto"
                    case 'ABERTO': return emAberto;
                    case 'VENCIDO': return parcelaVencida(parcela);
                    case 'PARCIAL': return s === 'PARCIAL';
                    case 'PAGO': return s === 'PAGO';
                    case 'CANCELADO': return s === 'CANCELADO';
                    default: return true;
                }
            });
        }
        return rows.sort((a, b) => String(a.parcela.dataVencimento || '').localeCompare(String(b.parcela.dataVencimento || '')));
    }, [contas, filtros.status, filtros.dataDe, filtros.dataAte]);

    const abrirBaixa = (conta, parcela) => setBaixaModal({ conta, parcela });

    const podeBaixarParcela = (conta, parcela) =>
        podeBaixar && conta.status !== 'CANCELADO' &&
        parcela.status !== 'PAGO' && parcela.status !== 'CANCELADO';

    // Parcela com pagamento (paga/parcial) → tem recibo para imprimir
    const parcelaTemRecibo = (parcela) =>
        (parcela.pagamentos || []).some(pg => !pg.estornado) || parcela.status === 'PAGO' || Number(parcela.valorPago || 0) > 0;
    // Qualquer parcela não cancelada pode ser marcada (para quitar em lote OU imprimir recibos)
    const selecionavelParcela = (conta, parcela) => conta.status !== 'CANCELADO' && parcela.status !== 'CANCELADO';

    // Seleção múltipla: quitar várias em aberto OU imprimir vários recibos de pagas (um por folha)
    const [selecionadas, setSelecionadas] = useState(() => new Set());
    const [baixaLoteModal, setBaixaLoteModal] = useState(false);
    const idsSelecionaveis = useMemo(
        () => linhas.filter(({ conta, parcela }) => selecionavelParcela(conta, parcela)).map(({ parcela }) => parcela.id),
        [linhas] // eslint-disable-line react-hooks/exhaustive-deps
    );
    const toggleSel = (id) => setSelecionadas(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
    const limparSel = () => setSelecionadas(new Set());
    const todasMarcadas = idsSelecionaveis.length > 0 && idsSelecionaveis.every(id => selecionadas.has(id));
    const toggleTodas = () => setSelecionadas(todasMarcadas ? new Set() : new Set(idsSelecionaveis));

    const itensSelecionados = useMemo(() => linhas.filter(({ parcela }) => selecionadas.has(parcela.id)), [linhas, selecionadas]);
    // Recibos: parcelas selecionadas que estão pagas (na ordem da lista)
    const itensRecibo = useMemo(() => itensSelecionados.filter(({ parcela }) => parcelaTemRecibo(parcela)), [itensSelecionados]); // eslint-disable-line react-hooks/exhaustive-deps
    // Quitáveis: parcelas selecionadas ainda em aberto (respeita permissão)
    const itensQuitaveis = useMemo(() => itensSelecionados.filter(({ conta, parcela }) => podeBaixarParcela(conta, parcela)), [itensSelecionados]); // eslint-disable-line react-hooks/exhaustive-deps
    const valorQuitaveis = useMemo(
        () => itensQuitaveis.reduce((s, { parcela }) => s + Math.max(0, Number(parcela.valor || 0) - Number(parcela.valorPago || 0)), 0),
        [itensQuitaveis]
    );
    // Soma do valor de TODAS as parcelas marcadas (pagas ou não) — mostrado na barra de seleção
    const valorSelecionadas = useMemo(
        () => itensSelecionados.reduce((s, { parcela }) => s + Number(parcela.valor || 0), 0),
        [itensSelecionados]
    );

    const recarregarFornecedores = () =>
        fornecedorService.listar().then(f => setFornecedores(Array.isArray(f) ? f : [])).catch(() => {});

    return (
    <div className="max-w-full overflow-x-hidden -mx-4 sm:-mx-6 lg:-mx-8">
            {/* Topbar */}
            <div className="flex items-center justify-between p-3 md:p-6 bg-white border-b border-gray-200">
                <div className="flex items-center gap-2">
                    <div className="bg-amber-100 p-1.5 md:p-2 rounded-lg">
                        <Wallet className="h-4 w-4 md:h-5 md:w-5 text-amber-600" />
                    </div>
                    <h1 className="text-base md:text-2xl font-bold text-gray-900">Contas a Pagar</h1>
                </div>
                {podeBaixar && (
                    <div className="flex items-center gap-2">
                        <button
                            onClick={() => setDespesaModal({ conta: null })}
                            className="px-3 py-1.5 md:px-4 md:py-2 bg-primary hover:bg-blue-700 text-white rounded-md shadow-sm text-xs md:text-sm font-semibold"
                        >
                            + Nova Despesa
                        </button>
                    </div>
                )}
            </div>

            <div className="p-3 md:p-6 space-y-4">
                {/* KPIs */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-4">
                        <div className="text-xs font-semibold text-red-600 uppercase tracking-wide">Vencidas</div>
                        <div className="text-lg md:text-2xl font-bold text-red-600 mt-1">R$ {fmt(kpis?.vencidas?.valor)}</div>
                        <div className="text-xs text-gray-500">{Number(kpis?.vencidas?.qtd || 0)} parcela(s)</div>
                    </div>
                    <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-4">
                        <div className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Próximos 7 dias</div>
                        <div className="text-lg md:text-2xl font-bold text-gray-900 mt-1">R$ {fmt(kpis?.proximos7?.valor)}</div>
                        <div className="text-xs text-gray-500">{Number(kpis?.proximos7?.qtd || 0)} parcela(s)</div>
                    </div>
                    <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-4">
                        <div className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Em aberto ({kpiPeriodo})</div>
                        <div className="text-lg md:text-2xl font-bold text-gray-900 mt-1">R$ {fmt(kpis?.abertoMes?.valor)}</div>
                        <div className="text-xs text-gray-500">{Number(kpis?.abertoMes?.qtd || 0)} parcela(s)</div>
                    </div>
                    <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-4">
                        <div className="text-xs font-semibold text-green-600 uppercase tracking-wide">Pago no mês</div>
                        <div className="text-lg md:text-2xl font-bold text-green-600 mt-1">R$ {fmt(kpis?.pagoMes?.valor)}</div>
                        <div className="text-xs text-gray-500">{Number(kpis?.pagoMes?.qtd || 0)} parcela(s)</div>
                    </div>
                </div>

                {/* Filtros */}
                <div className="bg-white rounded-lg border border-gray-200 shadow-sm p-3 space-y-2">
                    {/* md:flex-wrap: sem ele o campo "Descrição" empurrava o período para fora entre 768 e 1280px */}
                    <div className="flex flex-col md:flex-row md:flex-wrap gap-2">
                        <input
                            value={buscaInput}
                            onChange={e => setBuscaInput(e.target.value)}
                            placeholder="Fornecedor ou nota…"
                            className={`w-full md:w-64 border rounded px-3 py-2 text-sm focus:ring-1 focus:ring-primary focus:outline-none ${filtros.busca ? '!border-primary bg-blue-50/60' : 'border-gray-300 focus:border-primary'}`}
                        />
                        <input
                            value={descricaoInput}
                            onChange={e => setDescricaoInput(e.target.value)}
                            placeholder="Descrição (vale, salário…)"
                            className={`w-full md:w-64 border rounded px-3 py-2 text-sm focus:ring-1 focus:ring-primary focus:outline-none ${filtros.descricao ? '!border-primary bg-blue-50/60' : 'border-gray-300 focus:border-primary'}`}
                        />
                        <SelectBusca
                            value={filtros.status}
                            onChange={e => setFiltros(f => ({ ...f, status: e.target.value }))}
                            className="w-full md:w-44"
                        >
                            {STATUS_OPCOES.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </SelectBusca>
                        <SelectBusca
                            value={filtros.categoria}
                            onChange={e => setFiltros(f => ({ ...f, categoria: e.target.value }))}
                            className="w-full md:w-44"
                        >
                            <option value="">Categoria: Todas</option>
                            {categorias.map(c => <option key={c.id} value={c.nome}>{c.nome}</option>)}
                        </SelectBusca>
                        <div className="w-full md:w-52">
                            <MultiSelect
                                options={METODO_OPCOES}
                                valueKey="value"
                                labelKey="label"
                                selected={filtros.metodos}
                                onChange={v => setFiltros(f => ({ ...f, metodos: v }))}
                                placeholder="Tipo de pagamento"
                                summary
                                summaryNoun="tipo"
                            />
                        </div>
                        {/* Período por vencimento — FiltroPeriodo (padrão do sistema, estilo CA) */}
                        <FiltroPeriodo periodo={periodo} controle={periodoCtl} className="w-full md:w-auto" />
                    </div>
                    {filtros.metodos.length > 0 && !filtros.metodos.includes('NAO_INFORMADO') && (
                        <p className="text-xs text-gray-500">
                            Contas antigas sem tipo ficam de fora — marque "Não informado" para vê-las.
                        </p>
                    )}
                    {filtrosAtivos > 0 && (
                        <div className="flex items-center gap-2 pt-0.5">
                            <span className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold rounded-full bg-blue-100 text-blue-800">
                                <Filter className="h-3 w-3" /> {filtrosAtivos} filtro{filtrosAtivos > 1 ? 's' : ''} ativo{filtrosAtivos > 1 ? 's' : ''}
                            </span>
                            <button
                                onClick={limparFiltros}
                                className="text-xs text-gray-500 hover:text-gray-700 px-2 py-1 rounded hover:bg-gray-100 min-h-[32px]"
                            >
                                Limpar filtros
                            </button>
                        </div>
                    )}
                </div>

                {loading && (
                    <div className="text-center text-gray-500 text-sm py-2 flex items-center justify-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin" /> Carregando…
                    </div>
                )}

                {/* Barra de ações em lote */}
                {selecionadas.size > 0 && (
                    <div className="sticky top-2 z-20 bg-primary text-white rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 shadow-md">
                        <span className="text-sm font-medium">
                            {selecionadas.size} selecionada(s) · <span className="font-bold">R$ {fmt(valorSelecionadas)}</span>
                            {itensRecibo.length > 0 ? ` · ${itensRecibo.length} paga(s)` : ''}
                        </span>
                        <div className="flex items-center gap-2">
                            <button onClick={limparSel} className="text-xs px-3 py-1.5 rounded bg-white/15 hover:bg-white/25">Limpar</button>
                            {itensRecibo.length > 0 && (
                                <button
                                    onClick={() => imprimirRecibosLote(itensRecibo)}
                                    className="text-xs font-semibold px-3 py-1.5 rounded bg-white text-primary hover:bg-gray-100 inline-flex items-center gap-1.5"
                                    title="Imprime um recibo por folha (A4) de cada parcela paga selecionada"
                                >
                                    <Printer className="h-3.5 w-3.5" /> Imprimir {itensRecibo.length} recibo{itensRecibo.length !== 1 ? 's' : ''}
                                </button>
                            )}
                            {podeBaixar && itensQuitaveis.length > 0 && (
                                <button onClick={() => setBaixaLoteModal(true)} className="text-xs font-semibold px-3 py-1.5 rounded bg-white text-primary hover:bg-gray-100">
                                    Quitar {itensQuitaveis.length} selecionada{itensQuitaveis.length !== 1 ? 's' : ''}
                                </button>
                            )}
                        </div>
                    </div>
                )}

                {/* Mobile: cards */}
                <div className="md:hidden space-y-3">
                    {linhas.length === 0 && !loading && (
                        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-6 text-center text-sm text-gray-500">
                            Nenhuma parcela encontrada.
                        </div>
                    )}
                    {linhas.map(({ conta, parcela, totalParcelas }) => (
                        <div key={parcela.id} className={`bg-white rounded-xl border shadow-sm p-4 ${selecionadas.has(parcela.id) ? 'border-primary ring-1 ring-primary' : 'border-gray-200'}`} onClick={() => setDetalheConta(conta)}>
                            <div className="flex items-center justify-between mb-1 gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                    {selecionavelParcela(conta, parcela) && (
                                        <input
                                            type="checkbox"
                                            checked={selecionadas.has(parcela.id)}
                                            onClick={e => e.stopPropagation()}
                                            onChange={() => toggleSel(parcela.id)}
                                            className="rounded shrink-0 h-4 w-4"
                                        />
                                    )}
                                    <span className="font-semibold text-gray-900 truncate">{nomeFornecedor(conta.fornecedor)}</span>
                                </div>
                                <BadgeStatusParcela parcela={parcela} />
                            </div>
                            <div className="text-sm text-gray-500 truncate">
                                {conta.descricao || 'Sem descrição'}
                                {textoNota(conta, parcela) ? ` · Nota ${textoNota(conta, parcela)}` : ''}
                                {` · parc. ${parcela.numeroParcela}/${totalParcelas}`}
                            </div>
                            {tipoPagamento(conta) && (
                                <div className="mt-1.5"><BadgeMetodo conta={conta} /></div>
                            )}
                            <div className="flex items-center justify-between mt-2">
                                <div>
                                    <div className={`text-xs ${parcelaVencida(parcela) ? 'text-red-600 font-medium' : 'text-gray-500'}`}>
                                        {parcela.status === 'PAGO'
                                            ? `Pago ${fmtData(parcela.dataPagamento)}`
                                            : `${parcelaVencida(parcela) ? 'Venceu' : 'Vence'} ${fmtData(parcela.dataVencimento)}`}
                                    </div>
                                    <div className="font-bold text-gray-900">R$ {fmt(parcela.valor)}</div>
                                </div>
                                <div className="flex items-center gap-2" onClick={e => e.stopPropagation()}>
                                    {(conta.qtdAnexos > 0 || conta.temPdf) && (
                                        <span title="Anexos" className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded bg-green-50 border border-green-200 text-green-700 font-semibold">
                                            <FileText className="h-3 w-3" />{conta.qtdAnexos > 0 ? conta.qtdAnexos : 'PDF'}
                                        </span>
                                    )}
                                    {podeBaixarParcela(conta, parcela) && (
                                        <button
                                            onClick={() => abrirBaixa(conta, parcela)}
                                            className="px-3 py-2 min-h-[44px] bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-md font-medium text-xs"
                                        >
                                            Baixar
                                        </button>
                                    )}
                                </div>
                            </div>
                        </div>
                    ))}
                </div>

                {/* Desktop: tabela */}
                <div className="hidden md:block bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                    <div className="flex items-center gap-2 px-5 py-3.5 border-b border-gray-100">
                        <FileText className="h-4 w-4 text-blue-600" />
                        <span className="text-xs font-bold uppercase tracking-widest text-gray-600">
                            {`DESPESAS · ${rotuloPeriodo(filtros.dataDe, filtros.dataAte).toUpperCase()}`}
                        </span>
                    </div>
                    <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
                            <thead className="bg-gray-50">
                                <tr>
                                    <th className="pl-5 pr-1 py-3 w-8">
                                        {idsSelecionaveis.length > 0 && (
                                            <input type="checkbox" checked={todasMarcadas} onChange={toggleTodas} className="rounded h-4 w-4" title="Selecionar todas" />
                                        )}
                                    </th>
                                    <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Fornecedor</th>
                                    <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Descrição</th>
                                    <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Nota</th>
                                    <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Parcela</th>
                                    <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Vencimento</th>
                                    <th className="px-5 py-3 text-right text-xs font-semibold text-gray-500 uppercase tracking-wide">Valor</th>
                                    <th className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Status</th>
                                    <th className="px-5 py-3"></th>
                                </tr>
                            </thead>
                            <tbody className="bg-white divide-y divide-gray-200 text-sm">
                                {linhas.length === 0 && !loading && (
                                    <tr><td colSpan={9} className="px-5 py-8 text-center text-gray-500">Nenhuma parcela encontrada.</td></tr>
                                )}
                                {linhas.map(({ conta, parcela, totalParcelas }) => (
                                    <tr
                                        key={parcela.id}
                                        onClick={() => setDetalheConta(conta)}
                                        title="Ver detalhes desta despesa"
                                        className={`hover:bg-gray-50 cursor-pointer ${selecionadas.has(parcela.id) ? 'bg-blue-50/60' : parcela.status === 'PAGO' ? 'bg-green-50/40' : ''}`}
                                    >
                                        <td className="pl-5 pr-1 py-3 w-8" onClick={e => e.stopPropagation()}>
                                            {selecionavelParcela(conta, parcela) && (
                                                <input
                                                    type="checkbox"
                                                    checked={selecionadas.has(parcela.id)}
                                                    onChange={() => toggleSel(parcela.id)}
                                                    className="rounded h-4 w-4"
                                                />
                                            )}
                                        </td>
                                        <td className="px-5 py-3 text-gray-900 font-medium">{nomeFornecedor(conta.fornecedor)}</td>
                                        <td className="px-5 py-3 text-gray-600">
                                            {conta.descricao || '—'}
                                            {conta.categoria ? <span className="text-gray-500"> · {conta.categoria}</span> : null}
                                            {tipoPagamento(conta) && <span className="ml-2 align-middle"><BadgeMetodo conta={conta} /></span>}
                                        </td>
                                        <td className="px-5 py-3 text-gray-600">{textoNota(conta, parcela) || <span className="text-gray-500">—</span>}</td>
                                        <td className="px-5 py-3 text-gray-600">{parcela.numeroParcela}/{totalParcelas}</td>
                                        <td className={`px-5 py-3 ${parcelaVencida(parcela) ? 'text-red-600 font-medium' : 'text-gray-600'}`}>
                                            {fmtData(parcela.dataVencimento)}
                                        </td>
                                        <td className="px-5 py-3 text-right font-semibold text-gray-900">R$ {fmt(parcela.valor)}</td>
                                        <td className="px-5 py-3"><BadgeStatusParcela parcela={parcela} /></td>
                                        <td className="px-5 py-3 text-right whitespace-nowrap" onClick={e => e.stopPropagation()}>
                                            {podeBaixarParcela(conta, parcela) && (
                                                <button
                                                    onClick={() => abrirBaixa(conta, parcela)}
                                                    className="px-3 py-1.5 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-md font-medium text-xs"
                                                >
                                                    Baixar
                                                </button>
                                            )}
                                            {/* Ícone PDF quando a conta tem documento anexado */}
                                            {(conta.qtdAnexos > 0 || conta.temPdf) && (
                                                <span
                                                    title={conta.qtdAnexos > 0 ? `${conta.qtdAnexos} anexo(s)` : `PDF: ${conta.pdfNome || ''}`}
                                                    className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded bg-green-50 border border-green-200 text-green-700 font-semibold"
                                                >
                                                    <FileText className="h-3 w-3" />{conta.qtdAnexos > 0 ? conta.qtdAnexos : 'PDF'}
                                                </span>
                                            )}
                                            <button
                                                onClick={() => setDetalheConta(conta)}
                                                title="Detalhes e ações"
                                                className="ml-1 p-1.5 text-gray-400 hover:text-gray-600 rounded hover:bg-gray-100"
                                            >
                                                <MoreVertical className="h-4 w-4" />
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>

                {/* Banner explicativo */}
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 text-sm text-blue-900">
                    <span className="font-semibold">Contas a pagar é tudo no app:</span>{' '}
                    lance a despesa (manual ou da nota fiscal) e dê a <span className="font-semibold">baixa</span> aqui quando pagar — uma parcela ou várias em lote. Marque as pagas para <span className="font-semibold">imprimir os recibos</span> (um por folha).
                </div>
            </div>

            {/* Modal Nova/Editar Despesa */}
            {despesaModal && (
                <DespesaModal
                    conta={despesaModal.conta}
                    base={despesaModal.base}
                    categorias={categorias}
                    categoriasErro={categoriasErro}
                    fornecedores={fornecedores}
                    onFornecedoresChanged={recarregarFornecedores}
                    onClose={() => fecharAcao(() => setDespesaModal(null))}
                    onSuccess={() => concluirAcao(() => setDespesaModal(null))}
                />
            )}

            {/* Modal Baixar parcela */}
            {baixaModal && (
                <BaixaParcelaModal
                    conta={baixaModal.conta}
                    parcela={baixaModal.parcela}
                    onClose={() => fecharAcao(() => setBaixaModal(null))}
                    onSuccess={() => concluirAcao(() => setBaixaModal(null))}
                />
            )}

            {/* Modal Quitar em lote */}
            {baixaLoteModal && (
                <BaixaLoteModal
                    parcelaIds={itensQuitaveis.map(({ parcela }) => parcela.id)}
                    valorTotal={valorQuitaveis}
                    onClose={() => setBaixaLoteModal(false)}
                    onSuccess={() => { setBaixaLoteModal(false); limparSel(); fetchData(); }}
                />
            )}

            {/* Modal detalhes da conta (ações secundárias) */}
            {detalheConta && (
                <DetalheContaModal
                    conta={detalheConta}
                    podeBaixar={podeBaixar}
                    onAnexosMudaram={() => fetchData()}
                    onClose={() => { setVoltarDetalhe(null); setDetalheConta(null); }}
                    onEditar={(c) => abrirAcaoDoDetalhe(c, () => setDespesaModal({ conta: c }))}
                    onDuplicar={(c) => abrirAcaoDoDetalhe(c, () => setDespesaModal({ conta: null, base: c }))}
                    onBaixar={(c, p) => abrirAcaoDoDetalhe(c, () => setBaixaModal({ conta: c, parcela: p }))}
                    onChanged={() => { setVoltarDetalhe(null); setDetalheConta(null); fetchData(); }}
                />
            )}
        </div>
    );
};

// ── Apoio visual do modal Nova/Editar Despesa (layout de 3 colunas) ──
const INPUT_DESPESA = 'w-full min-w-0 border border-gray-300 rounded-lg px-3 py-2 min-h-[44px] md:min-h-[38px] text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none disabled:bg-gray-100 disabled:text-gray-500';
const MESES_PT = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
// 'YYYY-MM' → 'Setembro/2026'
const rotuloMes = (ym) => (ym && ym.length >= 7 && MESES_PT[Number(ym.slice(5, 7)) - 1]) ? `${MESES_PT[Number(ym.slice(5, 7)) - 1]}/${ym.slice(0, 4)}` : '';
// 'YYYY-MM' deslocado n meses (n negativo = passado)
const mesDeslocado = (ym, n) => {
    const d = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
// Dentro desta janela o nome escolhido no menu (banco, forma) quebra a linha em vez de cortar com "…"
const SELECT_DESPESA = 'w-full [&>button]:min-h-[44px] md:[&>button]:min-h-0 [&>button>span]:whitespace-normal [&>button>span]:break-words';
const CartaoDespesa = ({ titulo, acao, children, className = '' }) => (
    <section className={`bg-white rounded-xl border border-gray-200 shadow-sm min-w-0 ${className}`}>
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-gray-100">
            <span className="text-xs font-bold uppercase tracking-widest text-gray-600">{titulo}</span>
            {acao || null}
        </div>
        <div className="p-4">{children}</div>
    </section>
);

// ── Card "Origem e registro" (só consulta) do modal Editar Despesa ──
// Data "de dia" (emissão, pagamento): 00:00Z exato é data pura — não pode recuar um dia no fuso do Brasil.
const fmtDia = (d) => {
    if (!d) return null;
    const s = String(d);
    if (/T00:00:00(\.0+)?Z$/.test(s)) return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
    return fmtData(d);
};
// Instante (criação, alteração, captura): data + hora no fuso de São Paulo.
const fmtInstante = (d) => {
    if (!d) return null;
    const dt = new Date(d);
    if (Number.isNaN(dt.getTime())) return null;
    return dt.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const ORIGEM_DESPESA_LABEL = {
    NFE: 'Nota fiscal (NF-e)', NFSE: 'NFS-e', MANUAL: 'Lançamento manual', IMPORTADO_CA: 'Importada do Conta Azul'
};
const ENVIO_CA_LABEL = {
    NAO_ENVIAR: 'Não enviada ao Conta Azul', ENVIAR: 'Na fila para enviar ao Conta Azul',
    ENVIANDO: 'Enviando ao Conta Azul…', AGUARDANDO_PROTOCOLO: 'Aguardando confirmação do Conta Azul',
    ENVIADO: 'Enviada ao Conta Azul', SINCRONIZADO: 'Sincronizada com o Conta Azul', ERRO: 'Erro no envio ao Conta Azul'
};
const STATUS_NOTA_ORIGEM = {
    AGUARDANDO_XML: { label: 'Aguardando XML', cls: 'bg-gray-100 text-gray-700' },
    NOVA: { label: 'Nova', cls: 'bg-blue-100 text-blue-800' },
    CONFERIDA: { label: 'Despesa gerada', cls: 'bg-green-100 text-green-800' },
    VINCULADA: { label: 'Vinculada a despesa existente', cls: 'bg-green-100 text-green-800' },
    ENTRADA_REGISTRADA: { label: 'Entrada registrada', cls: 'bg-purple-100 text-purple-700' },
    IGNORADA: { label: 'Ignorada', cls: 'bg-gray-100 text-gray-700' },
    CANCELADA_EMITENTE: { label: 'Cancelada pelo emitente', cls: 'bg-red-100 text-red-700' },
    RECUSADA: { label: 'Recusada', cls: 'bg-red-100 text-red-700' }
};
const MANIFESTACAO_LABEL = { CONFIRMADA: 'Confirmada', DESCONHECIDA: 'Desconhecimento', NAO_REALIZADA: 'Operação não realizada' };

const LinhaOrigem = ({ rotulo, destaque = false, children }) => (
    <div className="min-w-0">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">{rotulo}</div>
        <div className={`text-sm break-words ${destaque ? 'font-bold text-gray-900' : 'text-gray-800'}`}>{children}</div>
    </div>
);

// Chave de acesso + botão Copiar. Cada instância tem o seu próprio "Copiado"
// (várias notas na mesma tela) e limpa o temporizador ao sair da tela.
const ChaveAcesso = ({ chave }) => {
    const [copiou, setCopiou] = useState(false);
    const timerRef = useRef(null);
    useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
    const copiarChave = async () => {
        try {
            await navigator.clipboard.writeText(chave);
            setCopiou(true);
            if (timerRef.current) clearTimeout(timerRef.current);
            timerRef.current = setTimeout(() => setCopiou(false), 2000);
        } catch {
            toast.error('Não consegui copiar. Selecione a chave e copie manualmente.');
        }
    };
    if (!chave) return null;
    return (
        <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Chave de acesso</div>
            <div className="flex items-start gap-2">
                <span className="min-w-0 flex-1 text-xs font-mono text-gray-800 break-all select-all">{chave}</span>
                <button
                    type="button"
                    onClick={copiarChave}
                    title="Copiar chave de acesso"
                    aria-label="Copiar chave de acesso"
                    className="shrink-0 inline-flex items-center justify-center gap-1 px-3 min-h-[44px] md:min-h-[32px] bg-white border border-primary text-primary hover:bg-mint/40 rounded-full text-xs font-medium"
                >
                    <Copy className="h-3.5 w-3.5" /> {copiou ? 'Copiado' : 'Copiar'}
                </button>
            </div>
        </div>
    );
};

// Bloco com os dados de UMA nota (a ligada à despesa e cada nota vinculada a parcelas).
// `chaveDentro`: mostra a chave (com Copiar) no fim do bloco. `vinculo` = texto extra
// "Vinculada às parcelas…" (só nas notas vinculadas).
const BlocoNota = ({ nota, chaveDentro = false, vinculo = null }) => {
    const stNota = nota?.status ? (STATUS_NOTA_ORIGEM[String(nota.status).toUpperCase()] || { label: String(nota.status), cls: 'bg-gray-100 text-gray-700' }) : null;
    const manifTxt = nota?.manifestacaoTipo ? (MANIFESTACAO_LABEL[String(nota.manifestacaoTipo).toUpperCase()] || String(nota.manifestacaoTipo)) : null;
    const manifQuando = fmtInstante(nota?.manifestacaoEm);
    const numeroSerie = nota?.numero ? `${nota.numero}${nota.serie ? ` · série ${nota.serie}` : ''}` : null;
    const fornecedor = nota?.fornecedorNome || null;
    const cnpj = nota?.fornecedorCnpj ? formatarDoc(nota.fornecedorCnpj) : null;
    const entradaQuando = fmtInstante(nota?.entradaRegistradaEm);
    const chaveNota = String(nota?.chave || '').trim();
    return (
        <div className="space-y-3 rounded-lg border border-gray-200 bg-gray-50 p-3">
            {fmtDia(nota.emissao) && <LinhaOrigem rotulo="Data de emissão da nota" destaque>{fmtDia(nota.emissao)}</LinhaOrigem>}
            {numeroSerie && <LinhaOrigem rotulo="Nota nº">{numeroSerie}</LinhaOrigem>}
            {vinculo && <LinhaOrigem rotulo="Vínculo">{vinculo}</LinhaOrigem>}
            {nota.naturezaOperacao && <LinhaOrigem rotulo="Natureza da operação">{nota.naturezaOperacao}</LinhaOrigem>}
            {(fornecedor || cnpj) && (
                <LinhaOrigem rotulo="Fornecedor">
                    {fornecedor}
                    {cnpj && <span className="block text-xs text-gray-600">{cnpj}</span>}
                </LinhaOrigem>
            )}
            {fmtInstante(nota.capturadaEm) && <LinhaOrigem rotulo="Nota capturada no sistema em">{fmtInstante(nota.capturadaEm)}</LinhaOrigem>}
            {stNota && (
                <LinhaOrigem rotulo="Situação da nota">
                    <span className={`inline-block px-2 py-1 text-xs font-semibold rounded-full ${stNota.cls}`}>{stNota.label}</span>
                </LinhaOrigem>
            )}
            {(entradaQuando || nota.entradaRegistradaPor?.nome || nota.motivoEntrada) && (
                <LinhaOrigem rotulo="Entrada registrada">
                    {[entradaQuando, nota.entradaRegistradaPor?.nome ? `por ${nota.entradaRegistradaPor.nome}` : null].filter(Boolean).join(' · ')}
                    {nota.motivoEntrada && <span className="block text-xs text-gray-600">Motivo: {nota.motivoEntrada}</span>}
                </LinhaOrigem>
            )}
            {manifTxt && (
                <LinhaOrigem rotulo="Manifestação do destinatário">
                    {manifTxt}{manifQuando ? ` · ${manifQuando}` : ''}
                </LinhaOrigem>
            )}
            {chaveDentro && chaveNota && <ChaveAcesso chave={chaveNota} />}
        </div>
    );
};

// "Vinculada às parcelas 1, 2 · R$ 150,15" — sem "undefined" quando falta algum dado
const textoVinculo = (n) => {
    const parcelas = (Array.isArray(n?.parcelas) ? n.parcelas : []).filter(x => x != null && x !== '');
    const partes = [];
    if (parcelas.length > 0) partes.push(`Vinculada ${parcelas.length > 1 ? 'às parcelas' : 'à parcela'} ${parcelas.join(', ')}`);
    if (n?.valorVinculado != null && n.valorVinculado !== '' && Number.isFinite(Number(n.valorVinculado))) partes.push(`R$ ${fmt(n.valorVinculado)}`);
    return partes.length > 0 ? partes.join(' · ') : null;
};

// estado: 'carregando' | 'erro' | 'ok' — dados: { registro, chaveNfe }
const OrigemRegistroCard = ({ estado, dados, className = '' }) => {
    const r = dados?.registro || null;
    const nota = r?.nota || null;
    const chave = String(nota?.chave || dados?.chaveNfe || '').trim();
    // Resposta antiga (backend sem o campo) = nenhuma nota vinculada
    const notasVinculadas = Array.isArray(r?.notasVinculadas) ? r.notasVinculadas.filter(Boolean) : [];

    let corpo;
    if (estado === 'carregando') {
        corpo = (
            <div className="space-y-3" aria-busy="true">
                {[0, 1, 2].map(i => <div key={i} className="h-8 rounded bg-gray-100 animate-pulse" />)}
                <p className="text-xs text-gray-500">Carregando origem da despesa…</p>
            </div>
        );
    } else if (estado === 'erro' || !r) {
        corpo = <p className="text-sm text-gray-600">Não foi possível carregar a origem desta despesa.</p>;
    } else {
        const origem = String(r.origem || '').toUpperCase();
        const origemTxt = ORIGEM_DESPESA_LABEL[origem] || (r.origem ? String(r.origem) : null);
        const envioTxt = r.statusEnvioCA ? (ENVIO_CA_LABEL[String(r.statusEnvioCA).toUpperCase()] || String(r.statusEnvioCA)) : null;
        const criado = fmtInstante(r.criadoEm);
        const atualizado = fmtInstante(r.atualizadoEm);
        const mudouDepois = r.criadoEm && r.atualizadoEm
            && Math.abs(new Date(r.atualizadoEm) - new Date(r.criadoEm)) > 60000;
        const quem = r.criadoPor?.nome || null;
        const pagamentos = Array.isArray(r.pagamentos) ? r.pagamentos : [];

        corpo = (
            <div className="space-y-3">
                {origemTxt && <LinhaOrigem rotulo="Origem">{origemTxt}</LinhaOrigem>}

                {nota && <BlocoNota nota={nota} />}

                <ChaveAcesso chave={chave} />

                {notasVinculadas.length > 0 && (
                    <div className="space-y-3">
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Notas vinculadas às parcelas</div>
                        {notasVinculadas.map((n, i) => (
                            <BlocoNota
                                key={n.chave || n.numero || i}
                                nota={n}
                                chaveDentro
                                vinculo={textoVinculo(n)}
                            />
                        ))}
                    </div>
                )}

                <LinhaOrigem rotulo="Lançada em" destaque={!nota}>
                    {criado || 'Data não registrada'}
                    {quem
                        ? <span className="block text-xs font-normal text-gray-600">por {quem}</span>
                        : <span className="block text-xs font-normal text-gray-600">Não registrado (lançamento antigo ou importado)</span>}
                </LinhaOrigem>
                {mudouDepois && atualizado && <LinhaOrigem rotulo="Última alteração">{atualizado}</LinhaOrigem>}
                {envioTxt && <LinhaOrigem rotulo="Conta Azul">{envioTxt}</LinhaOrigem>}

                {pagamentos.length > 0 && (
                    <div className="pt-3 border-t border-gray-100 space-y-2">
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Pagamentos registrados</div>
                        <ul className="space-y-2">
                            {pagamentos.map((p, i) => {
                                const forma = labelFormaPgto(p.formaPagamento);
                                const pagoEm = fmtDia(p.dataPagamento);
                                const por = p.registradoPor?.nome || null;
                                const estEm = fmtInstante(p.estornadoEm);
                                return (
                                    <li key={i} className="text-sm text-gray-800 break-words">
                                        Parcela {p.numeroParcela ?? '—'} · R$ {fmt(p.valorPago)}
                                        {forma ? ` · ${forma}` : ''}
                                        {pagoEm ? ` · pago em ${pagoEm}` : ''}
                                        {por ? ` · por ${por}` : ''}
                                        {p.estornado && (
                                            <span className="ml-2 inline-block px-2 py-1 text-xs font-semibold rounded-full bg-red-100 text-red-700">
                                                Estornado{estEm ? ` em ${estEm}` : ''}
                                            </span>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                    </div>
                )}
            </div>
        );
    }

    return (
        <CartaoDespesa titulo="Origem e registro" className={className}>
            {corpo}
        </CartaoDespesa>
    );
};

// ═══════════════════════════════════════════════════════════
// MODAL NOVA / EDITAR DESPESA
// ═══════════════════════════════════════════════════════════
const DespesaModal = ({ conta, base, categorias, categoriasErro, fornecedores, onFornecedoresChanged, onClose, onSuccess }) => {
    const editando = !!conta;
    // `base` = despesa usada como MOLDE ao Duplicar
    const molde = !editando && base ? base : null;

    // ── O que o backend aceita alterar nesta despesa ──
    // O `PUT /:id` RECUSA despesa QUITADA ou CANCELADA (backend/routes/contasPagar.js) —
    // então nem adianta chamá-lo: a resposta 400 derrubava o salvamento inteiro e a
    // correção dos PRODUTOS (rota separada, que aceita quitada) nunca era chamada.
    // Numa despesa quitada, portanto: cabeçalho e parcelas viram somente leitura e o
    // Salvar manda SÓ o `PUT /:id/itens`.
    const statusConta = String(conta?.status || '').toUpperCase();
    const contaQuitada = editando && statusConta === 'QUITADO';
    const contaCancelada = editando && statusConta === 'CANCELADO';
    // Permissão idêntica à do backend (checkEscrita + checkEditarPagamento): permissão é
    // objeto — hasPermission já devolve true para admin e exige `=== true` no booleano.
    const { hasPermission } = useAuth();
    const podeEditarPagamento = hasPermission('Pode_Baixar_Contas_Pagar')
        && hasPermission('Pode_Editar_Pagamento_Pagar');
    // Cabeçalho (fornecedor, descrição, categoria, nº nota, competência, obs, forma, banco):
    // só CANCELADA trava; QUITADA edita se tiver a permissão própria.
    const cabecalhoTravado = contaCancelada || (contaQuitada && !podeEditarPagamento);
    // Valor total e parcelas: travados em QUITADA/CANCELADA, sempre (já foram pagos).
    const valorParcelasTravados = contaQuitada || contaCancelada;

    const [fornecedorId, setFornecedorId] = useState(conta?.fornecedor?.id || molde?.fornecedor?.id || '');
    // Escolheu o fornecedor e a descrição está vazia: o cursor segue para ela (senão o foco se perde com o menu).
    const descricaoRef = useRef(null);
    const seguirParaDescricao = () => setTimeout(() => { if (!descricaoRef.current?.value) descricaoRef.current?.focus(); }, 0);
    const [descricao, setDescricao] = useState(conta?.descricao || molde?.descricao || '');
    const [categoria, setCategoria] = useState(conta?.categoria || molde?.categoria || '');
    const [numeroNota, setNumeroNota] = useState(conta?.numeroNota || '');
    // Input "month" quer YYYY-MM; o backend devolve a data completa.
    const competenciaOriginal = conta?.competencia ? toYMD(conta.competencia).slice(0, 7) : '';
    const [competencia, setCompetencia] = useState(competenciaOriginal);
    const [observacoes, setObservacoes] = useState(conta?.observacoes || molde?.observacoes || '');
    const [enviarCA, setEnviarCA] = useState(true);
    const [valorTotal, setValorTotal] = useState(conta?.valorTotal != null ? fmt(conta.valorTotal) : (molde?.valorTotal != null ? fmt(molde.valorTotal) : ''));
    const [salvando, setSalvando] = useState(false);
    // Guarda SÍNCRONA contra dois cliques rápidos em "Criar despesa"/"Salvar alterações":
    // `salvando` é estado e só reflete no próximo render — dois cliques no mesmo tique
    // liam o mesmo valor antigo e disparavam duas despesas. Um `ref` barra o 2º clique
    // antes de virar rede (mesmo ajuste feito no Ajuste de Estoque).
    const salvandoRef = useRef(false);
    // A despesa já foi gravada nesta abertura do modal? (caso típico: os dados salvaram e a
    // correção dos produtos falhou). Fechar no X depois disso tem que recarregar a lista,
    // senão a tela continua mostrando o valor antigo.
    const despesaSalvaRef = useRef(false);
    // PDF opcional: arquivo selecionado pelo usuário será enviado após salvar a despesa
    const [pdfArquivo, setPdfArquivo] = useState(null);
    const pdfInputRef = useState(null);

    // Condição de pagamento (forma + banco) — obrigatória ao enviar ao CA (só na criação).
    // "Já paguei" (ex.: dinheiro do caixinha) marca a despesa como quitada no Conta Azul.
    const [modoPagamento, setModoPagamento] = useState('DDA'); // 'DDA' (ainda vou pagar) | 'PAGO' (já paguei)
    const [metodoPagamento, setMetodoPagamento] = useState(conta?.metodoPagamentoCA || '');
    const [contaFinanceiraCaId, setContaFinanceiraCaId] = useState(conta?.contaFinanceiraCaId || '');
    const [dataPagamento, setDataPagamento] = useState(hojeYMD());
    const [opcoesBaixa, setOpcoesBaixa] = useState({ contasFinanceiras: [], metodosPagamento: [] });
    const [opcoesCarregadas, setOpcoesCarregadas] = useState(false);
    const [loadingOpcoes, setLoadingOpcoes] = useState(false);
    const pago = !editando && enviarCA && modoPagamento === 'PAGO';

    // Carrega bancos + formas do CA quando a despesa vai ao CA (forma+banco são obrigatórios).
    useEffect(() => {
        // Criação (enviando ao CA) e edição com cabeçalho liberado precisam das opções.
        const precisa = editando ? !cabecalhoTravado : enviarCA;
        if (!precisa || opcoesCarregadas || loadingOpcoes) return;
        setLoadingOpcoes(true);
        contasPagarService.opcoesBaixa()
            .then(op => {
                const cf = Array.isArray(op?.contasFinanceiras) ? op.contasFinanceiras : [];
                const mp = Array.isArray(op?.metodosPagamento) ? op.metodosPagamento : [];
                setOpcoesBaixa({ contasFinanceiras: cf, metodosPagamento: mp });
                const padrao = cf.find(c => c.padrao) || cf[0];
                if (!editando) setContaFinanceiraCaId(prev => prev || padrao?.id || '');
                setOpcoesCarregadas(true);
            })
            .catch(() => toast.error('Não consegui carregar os bancos.'))
            .finally(() => setLoadingOpcoes(false));
    }, [editando, enviarCA, opcoesCarregadas, loadingOpcoes, cabecalhoTravado]);

    // Parcelas: em edição, parcelas pagas ficam travadas
    const [parcelas, setParcelas] = useState(() => {
        if (conta?.parcelas?.length) {
            return conta.parcelas.map(p => ({
                id: p.id,
                dataVencimento: toYMD(p.dataVencimento),
                valor: fmt(p.valor),
                paga: p.status === 'PAGO' || p.status === 'PARCIAL',
                situacao: p.status // só para o selo na tela; não vai no salvamento
            }));
        }
        // Duplicando: copia datas e valores do molde, todas em aberto e sem ids
        if (molde?.parcelas?.length) {
            return molde.parcelas
                .filter(p => p.status !== 'CANCELADO')
                .map(p => ({ dataVencimento: toYMD(p.dataVencimento), valor: fmt(p.valor), paga: false }));
        }
        return [{ dataVencimento: hojeYMD(), valor: '', paga: false }];
    });

    // Opções do combobox de fornecedor (nome + fantasia/CNPJ na linha de baixo, tudo buscável)
    // O fornecedor atual da despesa entra sempre nas opções (a lista pode não trazê-lo,
    // e o campo apareceria vazio mesmo com fornecedor gravado).
    // Fonte: busca nova (inclui pessoas marcadas como Fornecedor em Clientes, `existe:false`);
    // se o servidor negar (403), cai para a lista antiga de fornecedores.
    const [opcoesApi, setOpcoesApi] = useState(null);
    const [criandoPessoa, setCriandoPessoa] = useState(false);
    const criandoPessoaRef = useRef(false);
    // Mesma regra do backend (POST /fornecedores/da-pessoa): só quem pode criar vê "cadastra ao escolher".
    const podeCriarDaPessoa = hasPermission('clientes') || hasPermission('Pode_Baixar_Contas_Pagar');
    const carregarOpcoes = () =>
        fornecedorService.opcoesDespesa()
            .then(l => { setOpcoesApi(Array.isArray(l) ? l : []); return l; })
            .catch(() => fornecedorService.listar()
                .then(l => setOpcoesApi((Array.isArray(l) ? l : []).map(f => ({ ...f, clienteId: null, existe: true }))))
                .catch(() => {}));
    useEffect(() => { carregarOpcoes(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

    const opcoesFornecedor = useMemo(() => {
        const lista = (opcoesApi || fornecedores || [])
            .map(f => ({ ...f, existe: f.existe !== false }))
            .filter(f => f.existe || podeCriarDaPessoa);
        const atual = conta?.fornecedor;
        if (atual?.id && !lista.some(f => f.existe && String(f.id) === String(atual.id))) lista.unshift({ ...atual, existe: true });
        return lista.map(f => ({
            value: f.existe ? f.id : `pessoa:${f.clienteId}`,
            label: f.razaoSocial || f.nomeFantasia || 'Sem nome',
            sub: [
                f.existe ? null : 'Pessoa de Clientes (cadastra ao escolher)',
                f.razaoSocial && f.nomeFantasia ? f.nomeFantasia : null,
                f.cnpjCpf
            ].filter(Boolean).join(' · ')
        }));
    }, [opcoesApi, fornecedores, conta, podeCriarDaPessoa]);

    // Escolha no combo: pessoa sem linha em fornecedores é cadastrada na hora (idempotente no servidor).
    const escolherFornecedor = async (valor) => {
        if (!String(valor || '').startsWith('pessoa:')) { setFornecedorId(valor || ''); if (valor) seguirParaDescricao(); return; }
        if (criandoPessoaRef.current) return;
        criandoPessoaRef.current = true; setCriandoPessoa(true);
        try {
            const { fornecedor } = await fornecedorService.daPessoa(String(valor).slice(7));
            if (!fornecedor?.id) throw new Error('Resposta sem fornecedor.');
            setFornecedorId(fornecedor.id);
            seguirParaDescricao();
            await carregarOpcoes();
            if (onFornecedoresChanged) onFornecedoresChanged();
        } catch (err) {
            toast.error(err?.response?.data?.error || 'Não foi possível cadastrar o fornecedor a partir desta pessoa.');
        } finally {
            criandoPessoaRef.current = false; setCriandoPessoa(false);
        }
    };

    // ── Produtos comprados: dão entrada no estoque e atualizam o custo ──
    // Ao CRIAR, entram junto com a despesa (POST /). Na EDIÇÃO (08/2026) podem ser
    // corrigidos pela rota separada PUT /:id/itens — o caso real foi uma despesa lançada
    // com a quantidade errada, que deixava estoque e custo torto sem conserto.
    const [mostraProdutos, setMostraProdutos] = useState(false);
    const [modalCusto, confirmarCusto] = useConfirmarCustoForaDaCurva();
    const [itensCompra, setItensCompra] = useState([]); // { uid, vinculo, nome, unidade, sub, quantidade, valorUnitario, valorTotal }
    // `uid` = chave estável de cada linha na lista do React. NUNCA usar `vinculo` como key:
    // a despesa pode ter o mesmo produto em duas CompraItem (o backend grava uma por
    // descrição do fornecedor) e chave repetida faz o React embaralhar/perder edição.
    const uidRef = useRef(0);
    const novoUid = () => `linha-${++uidRef.current}`;
    // Foco no campo Quantidade da linha recém-adicionada — depois de escolher o produto
    // no combobox, o vendedor digita a quantidade direto, sem precisar clicar de novo
    // (mesmo pedido feito para o Ajuste de Estoque).
    const qtdRefs = useRef(new Map());
    const [opcoesProd, setOpcoesProd] = useState(null); // null = ainda não carregado
    const [carregandoProds, setCarregandoProds] = useState(false);

    // Mexer nos produtos de uma despesa JÁ lançada mexe em estoque e custo (às vezes de mês
    // fechado): mesma permissão da correção de entrada de nota. Chave IDÊNTICA à do backend
    // (contasPagar.js → checkEditarItens) — se divergir, o botão aparece e a API devolve 403.
    // A rota PUT /:id/itens exige as DUAS chaves (contasPagar.js → checkEscrita +
    // checkEditarItens). O gate da tela tem que ser o mesmo "e": faltando qualquer uma,
    // o botão apareceria e a API devolveria 403.
    const podeEditarProdutos = hasPermission('Pode_Baixar_Contas_Pagar')
        && hasPermission('Pode_Corrigir_Entrada_Estoque');
    // Despesa CANCELADA já teve as compras estornadas — o `PUT /:id/itens` também recusa.
    // Aqui a lista fica só para consulta, mesmo com a permissão.
    const podeCorrigirItens = podeEditarProdutos && !contaCancelada;

    // Produtos já lançados nesta despesa (só na edição)
    const [carregandoItens, setCarregandoItens] = useState(editando);
    const [erroItens, setErroItens] = useState(false);
    const [itensDeNota, setItensDeNota] = useState(null); // ≠ null → veio de NF-e/NFS-e: não edita aqui
    const [snapshotItens, setSnapshotItens] = useState(null); // como os produtos estavam ao abrir
    // Card "Origem e registro" (só consulta): vem do mesmo GET /:id/detalhe
    const [origemEstado, setOrigemEstado] = useState(editando ? 'carregando' : 'ok');
    const [origemDados, setOrigemDados] = useState(null); // { registro, chaveNfe }

    const abrirProdutos = () => {
        setMostraProdutos(true);
        if (opcoesProd !== null) return;
        setCarregandoProds(true);
        contasPagarService.produtosOpcoes()
            .then(o => setOpcoesProd(Array.isArray(o) ? o : []))
            .catch(() => { setOpcoesProd([]); toast.error('Não consegui carregar a lista de produtos.'); })
            .finally(() => setCarregandoProds(false));
    };

    // Opções do combobox de produto (sem os que já estão na lista da despesa)
    const opcoesProdCombo = useMemo(() => (opcoesProd || [])
        .filter(o => !itensCompra.some(it => it.vinculo === o.value))
        .map(o => ({
            value: o.value,
            label: `${o.nome}${o.unidade ? ` (${o.unidade})` : ''}`,
            sub: o.sub
        })), [opcoesProd, itensCompra]);

    const addItemCompra = (value) => {
        const op = (opcoesProd || []).find(o => o.value === value);
        if (!op) return;
        if (itensCompra.some(it => it.vinculo === op.value)) {
            toast.error('Este produto já está na lista.');
            return;
        }
        const uid = novoUid();
        setItensCompra(prev => [...prev, { uid, vinculo: op.value, nome: op.nome, unidade: op.unidade, sub: op.sub, descOriginal: '', quantidade: '', valorUnitario: '', valorTotal: '', derivado: null }]);
        setTimeout(() => qtdRefs.current.get(uid)?.focus(), 0);
    };
    // Cálculo automático entre quantidade × unitário × total. Digitar o unitário sempre
    // recalcula o total, e digitar o total sempre recalcula o unitário. O que muda é a
    // QUANTIDADE:
    //   • CRIAÇÃO — a verdade é o custo unitário (ainda estou montando a compra):
    //     20 × R$ 47,50 → mudar para 2 dá R$ 95,00 de total. Comportamento antigo, mantido.
    //   • EDIÇÃO/CORREÇÃO — a verdade é o valor TOTAL: a nota do fornecedor foi de R$ 950 e
    //     já está paga; quem foi digitado errado é a quantidade. Trocar 20 por 2 mantém os
    //     R$ 950 e recalcula o custo unitário (R$ 475,00) — antes o total caía sozinho para
    //     R$ 95,00 e o usuário tinha que digitar 950 de volta toda vez.
    // `derivado` guarda qual dos dois campos o sistema acabou de calcular, só para a tela
    // poder dizer isso ao usuário (não vai para o backend, não entra na assinatura).
    const setItemCompra = (idx, campo, valor) =>
        setItensCompra(prev => prev.map((it, i) => {
            if (i !== idx) return it;
            const n = { ...it, [campo]: valor };
            const qtd = parseNum(n.quantidade);      // 0 quando vazio/inválido
            const unit = parseNum(n.valorUnitario);
            const tot = parseNum(n.valorTotal);
            const porUnitario = () => { n.valorTotal = fmt(qtd * unit); n.derivado = 'valorTotal'; };
            const porTotal = () => { n.valorUnitario = fmtUnit(tot / qtd); n.derivado = 'valorUnitario'; };
            if (campo === 'valorUnitario') {
                if (qtd > 0 && unit > 0) porUnitario();
            } else if (campo === 'valorTotal') {
                if (qtd > 0 && tot > 0) porTotal();
            } else if (campo === 'quantidade' && qtd > 0) {
                // qtd 0/vazia (usuário apagando para redigitar): não divide por zero e não
                // apaga nada do que já estava preenchido — o cálculo volta ao digitar o número.
                if (editando) {
                    if (tot > 0) porTotal();
                    else if (unit > 0) porUnitario();   // linha nova, ainda sem total
                } else {
                    if (unit > 0) porUnitario();
                    else if (tot > 0) porTotal();
                }
            }
            return n;
        }));
    const removeItemCompra = (idx) => {
        setItensCompra(prev => prev.filter((_, i) => i !== idx));
        setTimeout(() => comboProdutoRef.current?.querySelector('button')?.focus(), 0);
    };

    // Edição: carrega os produtos que já estão lançados na despesa (GET /:id/detalhe).
    // Enquanto isso o snapshot fica null — sem saber como estava, NÃO se mexe no estoque.
    useEffect(() => {
        if (!editando || !conta?.id) return;
        let vivo = true;
        setCarregandoItens(true);
        setErroItens(false);
        setOrigemEstado('carregando');
        setOrigemDados(null);
        contasPagarService.detalhe(conta.id)
            .then(d => {
                if (!vivo) return;
                // Guarda a origem ANTES dos `return` abaixo (despesa de nota sai cedo)
                setOrigemDados({ registro: d?.registro || null, chaveNfe: d?.chaveNfe || null });
                setOrigemEstado(d?.registro ? 'ok' : 'erro');
                const origem = String(d?.origem || '').toUpperCase();
                const veioDeNota = !!d?.nota || origem === 'NFE' || origem === 'NFSE';
                const brutos = Array.isArray(d?.itens) ? d.itens : [];
                // Despesa de nota fiscal: quem manda é o XML — aqui é só leitura.
                if (veioDeNota) { setItensDeNota(brutos); return; }
                // A despesa pode ter o MESMO produto em mais de uma CompraItem — o
                // GET /:id/detalhe devolve uma linha por CompraItem, sem agrupar, e a
                // idempotência do backend usa a descrição do fornecedor (duas descrições
                // → duas linhas do mesmo produtoId). Aqui elas viram UMA linha somada:
                //   • chave de React única (linha repetida embaralha a edição);
                //   • comparação de assinatura sem ambiguidade;
                //   • e, principalmente, o salvamento não perde uma delas — enviaríamos
                //     duas linhas com a mesma descrição e o backend colapsaria as duas.
                // O efeito no estoque/custo é idêntico: mesmo produto, quantidade e valor somados.
                const agrupado = [];
                const porVinculo = new Map();
                let repetidos = 0;
                for (const i of brutos) {
                    if (!i.vinculo) continue;
                    const ja = porVinculo.get(i.vinculo);
                    if (ja) {
                        ja.quantidade += Number(i.quantidade) || 0;
                        ja.valorTotal += Number(i.valorTotal) || 0;
                        repetidos++;
                        continue; // `descOriginal` fica a da PRIMEIRA linha (ver abaixo)
                    }
                    const linha = {
                        uid: i.compraItemId || novoUid(),
                        vinculo: i.vinculo,
                        nome: i.produtoVinculado || i.descricao || 'Produto',
                        unidade: i.unidade || '',
                        // Descrição QUE O FORNECEDOR USOU — é ela que volta no salvamento
                        // (ver `descricaoEnvio`). Quando duas CompraItem do mesmo produto
                        // viram uma linha só, fica a descrição da primeira: as duas somem
                        // numa única CompraItem, e a palavra do fornecedor informa mais que
                        // o nome do catálogo. A linha de baixo na tela mostra qual é.
                        descOriginal: String(i.descricao || '').trim(),
                        quantidade: Number(i.quantidade) || 0,
                        valorTotal: Number(i.valorTotal) || 0
                    };
                    porVinculo.set(i.vinculo, linha);
                    agrupado.push(linha);
                }
                const lista = agrupado.map(it => ({
                    ...it,
                    // Linha de baixo: a descrição do fornecedor, quando ela diz algo além do nome do catálogo
                    sub: it.descOriginal && it.descOriginal !== it.nome ? it.descOriginal : '',
                    quantidade: fmtQtd(it.quantidade),
                    // Linha somada: o unitário vira a média ponderada das linhas originais
                    valorUnitario: fmtUnit(it.quantidade > 0 ? it.valorTotal / it.quantidade : 0),
                    valorTotal: fmt(it.valorTotal),
                    // O unitário aqui é sempre conta feita (valor total ÷ quantidade)
                    derivado: 'valorUnitario'
                }));
                if (repetidos > 0 && podeCorrigirItens) {
                    toast(
                        `Esta despesa tinha o mesmo produto lançado em mais de uma linha (${repetidos} repetida${repetidos > 1 ? 's' : ''}) — juntei tudo numa linha por produto para você corrigir de uma vez só. Ao salvar, cada produto fica com a descrição mostrada na linha.`,
                        { icon: 'ℹ️', duration: 8000 }
                    );
                }
                setItensCompra(lista);
                setSnapshotItens(assinaturaItens(lista));
                if (lista.length > 0 && podeCorrigirItens) abrirProdutos(); // já expandida
            })
            .catch(() => { if (vivo) { setErroItens(true); setOrigemEstado('erro'); } })
            .finally(() => { if (vivo) setCarregandoItens(false); });
        return () => { vivo = false; };
    }, [editando, conta?.id]); // eslint-disable-line react-hooks/exhaustive-deps

    // Só chama a rota que estorna e relança o estoque se a lista REALMENTE mudou.
    const assinaturaAtual = assinaturaItens(itensCompra);
    const itensMudaram = editando && podeCorrigirItens && !itensDeNota
        && snapshotItens !== null && assinaturaAtual !== snapshotItens;

    // A seção de produtos aparece sempre na criação; na edição, só quando há o que mostrar
    // (produtos lançados, produtos da nota) ou quando o usuário pode corrigi-los.
    const mostrarSecaoProdutos = (() => {
        if (!editando) return true;
        if (carregandoItens) return true;
        if (itensDeNota) return itensDeNota.length > 0; // veio de NF: só informa, não edita
        if (erroItens) return podeCorrigirItens;
        return podeCorrigirItens || itensCompra.length > 0;
    })();

    // Dá para mexer nos produtos DE VERDADE? (permissão + despesa não cancelada + não veio
    // de nota fiscal + a lista carregou). Enquanto carrega, assume que sim para o rodapé não
    // piscar de "Fechar" para "Salvar".
    const produtosEditaveis = podeCorrigirItens && !itensDeNota && !erroItens;
    // Despesa quitada/cancelada SEM nada editável = modal de consulta. Antes o rodapé
    // continuava oferecendo "Salvar correção dos produtos" e o clique só respondia
    // "Nada foi alterado…" — botão que não faz nada é armadilha, some.
    const modalSomenteLeitura = editando && cabecalhoTravado && !produtosEditaveis;
    // ...com uma exceção: anexar o comprovante em PDF continua valendo numa despesa quitada.
    // O botão volta assim que o usuário escolhe o arquivo. Cancelada não salva nada (o
    // `salvar` recusa de saída), por isso nem o campo de PDF aparece.
    const podeSalvar = !modalSomenteLeitura || (!contaCancelada && !!pdfArquivo);

    // Já enviada ao Conta Azul: edição restrita (só vencimento/valor das parcelas em aberto).
    const statusEnvioModal = String(conta?.statusEnvioCA || '').toUpperCase();
    const enviadaCA = editando && (statusEnvioModal === 'ENVIADO' || statusEnvioModal === 'SINCRONIZADO');
    const emEnvioCA = editando && (statusEnvioModal === 'ENVIANDO' || statusEnvioModal === 'AGUARDANDO_PROTOCOLO');
    // Não pode adicionar/remover parcela (já foi ao CA, está em trânsito, ou a despesa
    // está quitada/cancelada — nesses dois últimos o backend recusa qualquer edição)
    const parcelasTravadas = enviadaCA || emEnvioCA || valorParcelasTravados;

    const somaParcelas = parcelas.reduce((s, p) => s + parseNum(p.valor), 0);
    const totalInformado = parseNum(valorTotal);
    const somaDiverge = totalInformado > 0 && Math.abs(somaParcelas - totalInformado) > 0.01;

    const setParcela = (idx, campo, valor) =>
        setParcelas(prev => prev.map((p, i) => (i === idx ? { ...p, [campo]: valor } : p)));

    // ── Foco: depois de cada ação o cursor vai para o próximo passo (nunca fica num botão que sumiu) ──
    const dadosRef = useRef(null);
    const btnFecharRef = useRef(null);
    const btnAddParcelaRef = useRef(null);
    const btnGerarRef = useRef(null);
    const gerNRef = useRef(null);
    const comboProdutoRef = useRef(null);
    const vencRefs = useRef([]);
    const focarDepois = (fn) => setTimeout(() => fn()?.focus(), 0);
    // Abre com o cursor no primeiro campo que dá para alterar (Fornecedor; se vier de nota, o seguinte).
    // Tudo travado: o foco fica no X. No celular o botão do combo não abre o teclado.
    useEffect(() => {
        const primeiro = dadosRef.current?.querySelector('input:not([disabled]), button:not([disabled]), textarea:not([disabled])');
        (primeiro || btnFecharRef.current)?.focus({ preventScroll: true });
    }, []);

    const addParcela = () => {
        const novaPosicao = parcelas.length;
        setParcelas(prev => [...prev, { dataVencimento: hojeYMD(), valor: '', paga: false }]);
        focarDepois(() => vencRefs.current[novaPosicao]);
    };
    const removeParcela = (idx) => {
        setParcelas(prev => prev.filter((_, i) => i !== idx));
        focarDepois(() => btnAddParcelaRef.current);
    };

    // ── Gerador de parcelas (assinatura/seguro): nº, valor, 1ª data + recorrência ──
    const [gerAberto, setGerAberto] = useState(false);
    const [gerN, setGerN] = useState('12');
    const [gerValor, setGerValor] = useState('');
    const [gerData, setGerData] = useState(hojeYMD());
    const [gerModo, setGerModo] = useState('mensal'); // 'mensal' (dia fixo) | 'dias' (a cada N dias)
    const [gerDias, setGerDias] = useState('30');

    const addMesesYMD = (ymd, n) => {
        const [a, m, d] = ymd.split('-').map(Number);
        const base = new Date(Date.UTC(a, m - 1, 1));
        base.setUTCMonth(base.getUTCMonth() + n);
        const ano = base.getUTCFullYear(), mes = base.getUTCMonth();
        const ultimoDia = new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate(); // clampa dia 31 → último do mês
        const dia = Math.min(d, ultimoDia);
        return `${ano}-${String(mes + 1).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
    };
    const addDiasYMD = (ymd, n) => {
        const dt = new Date(`${ymd}T12:00:00Z`);
        dt.setUTCDate(dt.getUTCDate() + n);
        return dt.toISOString().slice(0, 10);
    };
    const gerN_int = Math.max(1, Math.min(360, parseInt(gerN, 10) || 0));
    const gerValor_num = parseNum(gerValor);
    const gerarParcelas = () => {
        if (!gerData) { toast.error('Informe a data da 1ª parcela.'); return; }
        if (gerValor_num <= 0) { toast.error('Informe o valor de cada parcela.'); return; }
        const dias = Math.max(1, parseInt(gerDias, 10) || 30);
        const novas = [];
        for (let i = 0; i < gerN_int; i++) {
            const venc = gerModo === 'dias' ? addDiasYMD(gerData, i * dias) : addMesesYMD(gerData, i);
            novas.push({ dataVencimento: venc, valor: fmt(gerValor_num), paga: false });
        }
        setParcelas(prev => [...prev.filter(p => p.paga), ...novas]);
        setGerAberto(false);
        toast.success(`${gerN_int} parcela(s) geradas.`);
        focarDepois(() => btnGerarRef.current);
    };
    const alternarGerador = () => {
        const abrindo = !gerAberto;
        setGerAberto(abrindo);
        if (abrindo) setTimeout(() => { gerNRef.current?.focus(); gerNRef.current?.select(); }, 0);
    };
    const enterGera = (e) => { if (e.key === 'Enter') { e.preventDefault(); gerarParcelas(); } };

    const salvar = async () => {
        if (salvandoRef.current) return; // 2º clique no mesmo tique — barrado antes da rede
        if (contaCancelada) { toast.error('Despesa cancelada — não é possível alterar nada por aqui.'); return; }
        const parcelasValidas = parcelas.filter(p => !p.paga);
        // Numa despesa quitada nada disso é enviado (o backend recusa) — validar seria
        // impedir o usuário de corrigir os produtos por causa de um campo que nem vai.
        if (!cabecalhoTravado) {
            if (criandoPessoaRef.current) { toast.error('Aguarde: cadastrando o fornecedor…'); return; }
            if (!fornecedorId || String(fornecedorId).startsWith('pessoa:')) { toast.error('Selecione o fornecedor.'); return; }
            if (!descricao.trim()) { toast.error('Informe a descrição.'); return; }
        }
        if (!valorParcelasTravados) {
            if (parcelas.length === 0 || parcelas.some(p => !p.paga && (!p.dataVencimento || parseNum(p.valor) <= 0))) {
                toast.error('Preencha data e valor de todas as parcelas.');
                return;
            }
            if (somaDiverge) { toast.error('A soma das parcelas não bate com o valor total informado.'); return; }
        }
        for (const it of itensCompra) {
            if (parseNum(it.quantidade) <= 0 || parseNum(it.valorTotal) <= 0) {
                toast.error(`Preencha a quantidade e o valor do produto "${it.nome}" (ou remova-o da lista).`);
                return;
            }
        }
        if (!editando && enviarCA) {
            if (!metodoPagamento) { toast.error('Escolha a forma de pagamento.'); return; }
            if (!contaFinanceiraCaId) { toast.error('Escolha o banco/caixa.'); return; }
            if (pago && !dataPagamento) { toast.error('Informe a data do pagamento.'); return; }
        }
        salvandoRef.current = true;
        setSalvando(true);
        try {
            // Aviso de "custo fora da curva": prévia ANTES de gravar qualquer coisa (inclusive o passo 1
            // da edição). Falha da prévia nunca bloqueia — a gravação tem a trava dela (409).
            let custoConfirmado = false;
            if (((!editando && itensCompra.length > 0) || itensMudaram) && itensCompra.length > 0) {
                try {
                    const previa = await contasPagarService.avaliarCusto({
                        ...(editando ? { contaId: conta.id } : {}),
                        itens: itensCompra.map(it => ({
                            vinculo: it.vinculo,
                            quantidade: parseNum(it.quantidade),
                            valorTotal: parseNum(it.valorTotal)
                        }))
                    });
                    if (previa?.temAlerta && Array.isArray(previa.alertas) && previa.alertas.length > 0) {
                        if (!(await confirmarCusto(previa.alertas))) return;   // "Voltar e corrigir": nada gravado, modal segue aberto
                        custoConfirmado = true;
                    }
                } catch { /* prévia fora do ar: segue para a gravação */ }
            }
            const payload = {
                fornecedorId,
                descricao: descricao.trim(),
                // vazio só vai como '' se o usuário esvaziou de fato (tinha categoria); senão não envia
                ...(categoria ? { categoria } : (editando && conta?.categoria ? { categoria: '' } : {})),
                numeroNota: numeroNota.trim() || undefined,
                competencia: competencia || undefined,
                observacoes: observacoes.trim() || undefined,
                enviarCA,
                parcelas: parcelasValidas.map(p => ({ ...(p.id ? { id: p.id } : {}), valor: parseNum(p.valor), dataVencimento: p.dataVencimento }))
            };
            if (!editando && enviarCA) {
                payload.metodoPagamento = metodoPagamento;
                payload.contaFinanceiraCaId = contaFinanceiraCaId;
                if (pago) { payload.pago = true; payload.dataPagamento = dataPagamento; }
            }
            if (!editando && itensCompra.length > 0) {
                payload.itens = itensCompra.map(it => ({
                    vinculo: it.vinculo,
                    descricao: descricaoEnvio(it), // criando: sempre o nome do catálogo
                    quantidade: parseNum(it.quantidade),
                    valorTotal: parseNum(it.valorTotal)
                }));
            }
            if (editando) {
                // Competência: só vai se o usuário mexeu (o backend regrava a data de emissão com ela).
                if (competencia === competenciaOriginal) delete payload.competencia;
                else payload.competencia = competencia ? `${competencia}-01` : null;
                // Vazio de propósito = limpar o campo
                payload.numeroNota = numeroNota.trim();
                payload.observacoes = observacoes.trim();
                if (metodoPagamento) payload.metodoPagamentoCA = metodoPagamento;
                if (contaFinanceiraCaId) payload.contaFinanceiraCaId = contaFinanceiraCaId;
                // Categoria: só vai se o usuário mexeu; '' = limpou de propósito
                if (categoria !== (conta?.categoria || '')) payload.categoria = categoria;
                else delete payload.categoria;
                if (conta?.fornecedorTravado) delete payload.fornecedorId;
                // Quitada: valor e parcelas não vão (o backend recusa com 400)
                if (valorParcelasTravados) { delete payload.parcelas; delete payload.enviarCA; }
            }
            let contaId = conta?.id;
            if (editando) {
                // Cada parte é salva por uma rota diferente. O usuário TEM que sair sabendo
                // o que foi salvo e o que não foi — por isso cada uma tem try/catch próprio
                // e o relatório é montado no fim, em qualquer combinação de falha.
                const salvos = [];
                const naoSalvos = [];
                let motivo = '';
                let msgItens = '';

                // 1) Dados + parcelas (PUT /:id) — pulado em despesa quitada/cancelada,
                //    que o backend recusa de saída (400).
                if (!cabecalhoTravado) {
                    try {
                        const ra = await contasPagarService.atualizar(conta.id, payload);
                        if (ra?.alterado !== false) {
                            despesaSalvaRef.current = true; // fechar o modal agora recarrega a lista
                            salvos.push(valorParcelasTravados ? 'os dados' : 'os dados e as parcelas');
                        }
                    } catch (e) {
                        naoSalvos.push(valorParcelasTravados ? 'os dados' : 'os dados e as parcelas');
                        motivo = e.response?.data?.error || 'não consegui falar com o servidor.';
                    }
                }

                // 2) Produtos (PUT /:id/itens) — rota SEPARADA: estorna as compras antigas e
                //    relança a lista nova numa transação só. Funciona com a despesa quitada e
                //    nunca toca em valor, parcelas ou pagamentos.
                if (itensMudaram) {
                    if (motivo) {
                        // O passo anterior falhou: não mexer no estoque de uma edição pela metade.
                        naoSalvos.push('os produtos (o estoque e o custo continuam como estavam)');
                    } else {
                        try {
                            const itensEnvio = itensCompra.map(it => ({
                                vinculo: it.vinculo,
                                // Preserva a descrição do fornecedor das linhas que já existiam
                                descricao: descricaoEnvio(it),
                                quantidade: parseNum(it.quantidade),
                                valorTotal: parseNum(it.valorTotal)
                            }));
                            // 409 CUSTO_FORA_DA_CURVA (prévia fora do ar): abre o modal e repete 1x com a flag
                            const ri = await gravarComAvisoDeCusto({
                                confirmar: confirmarCusto,
                                gravar: (c) => contasPagarService.atualizarItens(conta.id, {
                                    itens: itensEnvio,
                                    ...((c || custoConfirmado) ? { confirmarCustoForaDaCurva: true } : {})
                                })
                            });
                            if (ri.cancelado) throw Object.assign(new Error('cancelado'), { response: { data: { error: 'você voltou no aviso de custo; o estoque e o custo continuam como estavam.' } } });
                            const r = ri.resposta;
                            setSnapshotItens(assinaturaAtual);
                            despesaSalvaRef.current = true;
                            salvos.push(PARTE_ITENS);
                            msgItens = r?.message || 'Produtos da despesa atualizados.';
                            mostrarAvisosEstoque(r, r?.estoque);
                        } catch (e) {
                            naoSalvos.push('os produtos (o estoque e o custo continuam como estavam)');
                            motivo = e.response?.data?.error || 'não consegui falar com o servidor.';
                        }
                    }
                }

                // 3) PDF anexado
                if (pdfArquivo) {
                    if (motivo) {
                        naoSalvos.push('o PDF');
                    } else {
                        try {
                            await contasPagarService.uploadPdf(conta.id, pdfArquivo);
                            despesaSalvaRef.current = true;
                            salvos.push('o PDF');
                        } catch (e) {
                            naoSalvos.push('o PDF');
                            motivo = e.response?.data?.error || 'não consegui enviar o arquivo.';
                        }
                    }
                }

                if (!salvos.length && !naoSalvos.length) {
                    toast(
                        cabecalhoTravado
                            ? 'Nada foi alterado. Nesta despesa quitada só dá para corrigir os produtos.'
                            : 'Nada foi alterado.',
                        { icon: 'ℹ️', duration: 5000 }
                    );
                    return; // modal segue aberto (o finally libera o botão)
                }
                if (naoSalvos.length) {
                    toast.error(
                        `${salvos.length ? `Salvei ${listaPt(salvos)}. ` : 'NADA foi salvo. '}`
                        + `NÃO consegui salvar ${listaPt(naoSalvos)}. Motivo: ${motivo}`,
                        { duration: 10000 }
                    );
                    return; // modal segue aberto para tentar de novo
                }
                if (msgItens) toast.success(msgItens, { duration: 6000 });
                if (salvos.some(s => s !== PARTE_ITENS)) toast.success('Despesa atualizada!');
            } else {
                const rc = await gravarComAvisoDeCusto({
                    confirmar: confirmarCusto,
                    gravar: (c) => contasPagarService.criar(
                        (c || custoConfirmado) ? { ...payload, confirmarCustoForaDaCurva: true } : payload
                    )
                });
                if (rc.cancelado) return;
                const r = rc.resposta;
                contaId = r?.conta?.id || r?.id;
                const entradas = Number(r?.estoque?.entradas || 0);
                mostrarAvisosEstoque(r?.estoque, r);
                // Após criar, faz upload do PDF se o usuário selecionou um arquivo
                if (pdfArquivo && contaId) {
                    try { await contasPagarService.uploadPdf(contaId, pdfArquivo); } catch { /* não bloqueia */ }
                }
                toast.success(entradas > 0
                    ? `Despesa criada! ${entradas} produto(s) deram entrada no estoque.`
                    : 'Despesa criada!');
            }
            if (onFornecedoresChanged) onFornecedoresChanged();
            onSuccess();
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao salvar despesa');
        } finally {
            salvandoRef.current = false;
            setSalvando(false);
        }
    };

    const fecharModal = () => (despesaSalvaRef.current ? onSuccess() : onClose());

    // ── Apresentação (layout de 3 colunas, publicado em 12/2026) — só visual, nenhuma regra muda ──
    const situacao = !editando ? 'nova'
        : contaCancelada ? 'cancelada'
            : contaQuitada ? (cabecalhoTravado ? 'quitadaTravada' : 'quitada')
                : 'aberta';
    const seloSituacao = {
        nova: { t: 'Nova', c: 'bg-mint text-primaryDark' },
        aberta: { t: 'Em aberto', c: 'bg-blue-100 text-blue-800' },
        quitada: { t: 'Quitada', c: 'bg-green-100 text-green-800' },
        quitadaTravada: { t: 'Quitada', c: 'bg-green-100 text-green-800' },
        cancelada: { t: 'Cancelada', c: 'bg-red-100 text-red-700' }
    }[situacao];
    // Paga em parte continua editável como "em aberto", mas o selo diz "Parcial" (mesmo rótulo da lista).
    const selo = (situacao === 'aberta' && statusConta === 'PARCIAL')
        ? { t: 'Parcial', c: 'bg-yellow-100 text-yellow-800' }
        : seloSituacao;
    // Selo de cada parcela (null = parcela nova, ainda sem situação)
    const seloParcela = (p) => {
        if (p.situacao === 'CANCELADO' || contaCancelada) return { t: 'cancelada', c: 'bg-red-100 text-red-700' };
        if (p.situacao === 'PARCIAL') return { t: 'em parte', c: 'bg-yellow-100 text-yellow-800' };
        if (p.paga) return { t: 'paga', c: 'bg-green-100 text-green-800' };
        return editando && p.id ? { t: 'aberta', c: 'bg-blue-100 text-blue-800' } : null;
    };
    const botaoExcluirParcela = (idx, classes) => (
        <button
            type="button"
            onClick={() => removeParcela(idx)}
            disabled={parcelas.length <= 1}
            title="Excluir parcela"
            aria-label={`Excluir parcela ${idx + 1}`}
            className={`${classes} flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-[32px] md:min-w-[32px] text-gray-400 hover:text-red-600 rounded-full hover:bg-gray-100 disabled:opacity-30`}
        >
            <Trash2 className="h-4 w-4" />
        </button>
    );
    // No computador a 4ª coluna alarga quando alguma parcela precisa mostrar selo no lugar da lixeira; a do
    // número alarga a partir de 100 parcelas. Medido em 1280px: o valor "999.999,99" tem que caber inteiro.
    const temSeloNaColuna = parcelas.some(p => p.paga || contaCancelada);
    const colunasParcela = parcelas.length >= 100
        ? 'md:grid-cols-[60px_minmax(0,1.05fr)_minmax(0,1fr)_64px]'
        : temSeloNaColuna
            ? 'md:grid-cols-[40px_minmax(0,1.05fr)_minmax(0,1fr)_64px]'
            : 'md:grid-cols-[40px_minmax(0,1.05fr)_minmax(0,1fr)_32px]';
    const primeiroVenc = parcelas.map(p => p.dataVencimento).filter(Boolean).sort()[0];
    const rotuloPrimeiroVenc = primeiroVenc ? primeiroVenc.split('-').reverse().join('/') : '—';
    const mesHoje = hojeYMD().slice(0, 7);
    // O Safari do Mac não tem o seletor de mês: o campo vira texto livre, então confere o formato.
    const competenciaValida = /^\d{4}-(0[1-9]|1[0-2])$/.test(competencia);
    const retroativo = competenciaValida && competencia < mesHoje;
    // Servidor: ao criar, a emissão é o dia 01 da competência (sem competência, hoje). Ao editar, a
    // emissão só muda se a competência mudar — e nunca em despesa que veio de nota fiscal.
    const competenciaMudou = competencia !== competenciaOriginal;
    const emissaoAcompanha = !editando || (competenciaMudou && !conta?.fornecedorTravado);
    const emissaoDia1 = competencia ? `01/${competencia.slice(5, 7)}/${competencia.slice(0, 4)}` : '';
    const rotuloSalvar = salvando
        ? 'Salvando…'
        : !editando
            ? 'Criar despesa'
            : modalSomenteLeitura
                ? 'Salvar PDF'
                : (contaQuitada && cabecalhoTravado) ? 'Salvar correção dos produtos' : 'Salvar alterações';
    const rotuloSalvarCurto = salvando
        ? 'Salvando…'
        : !editando ? 'Criar' : modalSomenteLeitura ? 'Salvar PDF' : 'Salvar';

    // Nome do botão como aparece na tela (no celular é mais curto)
    const nomeBotao = (completo, curto) => <><b className="hidden md:inline">{completo}</b><b className="md:hidden">{curto}</b></>;

    const comoFazer = {
        nova: [
            <>Escolha o <b>fornecedor</b> e escreva a <b>descrição</b>.</>,
            <>Em <b>Competência</b>, ponha o mês da despesa. Para lançar algo antigo, volte o mês.</>,
            <>Em <b>Parcelas</b>, ponha vencimento e valor de cada uma.</>,
            <>Em <b>Pagamento</b>, escolha a forma e o banco/caixa. Já foi paga? Escolha <b>Já paguei</b> e ponha a data real.</>,
            <>Confira o total no topo da janela e clique em {nomeBotao('Criar despesa', 'Criar')}.</>
        ],
        aberta: [
            <>Corrija o que precisar: quase tudo pode mudar enquanto a despesa está em aberto (parcela já paga e despesa vinda de nota têm travas).</>,
            <>Mudou o mês? Ajuste a <b>Competência</b>.</>,
            ...(produtosEditaveis ? [<>Mexeu nos produtos? O estoque é corrigido ao salvar.</>] : []),
            <>Para pagar, use <b>Baixar</b> na lista de despesas.</>,
            <>Clique em {nomeBotao('Salvar alterações', 'Salvar')}.</>
        ],
        quitada: [
            <>Corrija fornecedor, descrição, categoria, nota ou <b>competência</b>.</>,
            ...(produtosEditaveis ? [<>Corrija os <b>produtos</b> se a quantidade ou o valor estavam errados.</>] : []),
            <>Para mudar data, forma ou banco de um pagamento, use <b>Editar</b> ao lado dele nos detalhes da despesa.</>,
            <>Quer trocar o PDF? Escolha outro arquivo no quadro Documento.</>,
            <>Clique em {nomeBotao('Salvar alterações', 'Salvar')}.</>
        ],
        quitadaTravada: [
            <>Esta despesa está quitada: os dados e as parcelas ficam só para consulta.</>,
            ...(produtosEditaveis ? [<>Dá para corrigir os <b>produtos</b> se a quantidade ou o valor estavam errados.</>] : []),
            <>Dá para anexar ou trocar o <b>PDF</b> no quadro Documento.</>,
            modalSomenteLeitura
                ? <>Para salvar, escolha um <b>PDF</b>: o botão <b>Salvar PDF</b> aparece no topo.</>
                : <>Para salvar, use o botão no topo da janela.</>
        ],
        cancelada: [
            <>Esta despesa foi cancelada: não dá mais para alterar nada por aqui.</>,
            <>Feche a janela para voltar à lista.</>
        ]
    }[situacao];

    const avisos = {
        nova: [
            <><b>Competência é só o mês.</b> Define a emissão e o mês nos relatórios e na DRE.</>,
            <><b>A data de cadastro é sempre hoje.</b> Não muda, nem em lançamento retroativo.</>,
            <><b>Vencimento antigo é aceito.</b> Se a despesa já foi paga, registre a data real do pagamento.</>,
            <><b>Produtos</b> entram no estoque e atualizam o custo. O valor da despesa é a soma das <b>parcelas</b>, não a dos produtos.</>
        ],
        aberta: [
            <><b>Competência é só o mês.</b> Mudar o mês muda o relatório.</>,
            <><b>A data de cadastro não muda.</b></>,
            ...(produtosEditaveis ? [<><b>Produtos alterados mexem no estoque:</b> aparece “Estoque será corrigido”.</>] : [])
        ],
        quitada: [
            <><b>Valor e parcelas travados:</b> já foram pagos. Para refazer, estorne o pagamento.</>,
            <><b>A data de cadastro não muda.</b></>
        ],
        quitadaTravada: [
            <><b>Valor e parcelas travados:</b> já foram pagos. Para refazer, estorne o pagamento.</>,
            <><b>A data de cadastro não muda.</b></>
        ],
        cancelada: [
            ...(itensCompra.length > 0 || itensDeNota?.length ? [<><b>Os produtos já voltaram do estoque.</b></>] : []),
            <><b>A data de cadastro não muda.</b></>
        ]
    }[situacao];
    if (editando && conta?.fornecedorTravado) {
        avisos.push(<><b>Fornecedor de nota fiscal não troca;</b> quem manda é o XML.</>);
    }
    if (editando && itensDeNota && itensDeNota.length > 0) {
        avisos.push(<><b>Produtos de nota:</b> corrija em Notas Recebidas → Corrigir entrada.</>);
    }

    // Os avisos (toasts) do app saem no canto superior direito, justamente onde ficam Cancelar/Salvar/X.
    // Com esta janela aberta, o quadro dos avisos passa a começar logo abaixo da barra de ações; a altura é
    // medida (muda com a largura, o conteúdo e a barra "Site agora").
    const barraRef = useRef(null);
    const [topoAvisos, setTopoAvisos] = useState(null);
    useLayoutEffect(() => {
        const barra = barraRef.current;
        const janela = barra.parentElement;
        const fundo = janela.parentElement; // cobre a tela inteira, a mesma referência do quadro dos avisos
        const medir = () => setTopoAvisos(Math.ceil(barra.getBoundingClientRect().bottom - fundo.getBoundingClientRect().top) + 8);
        medir();
        const observador = new ResizeObserver(medir);
        [barra, janela, fundo].forEach(el => observador.observe(el));
        return () => observador.disconnect();
    }, []);

    // No computador a janela começa ABAIXO da barra "Site agora" (--topo-extra, definida no App.jsx),
    // senão a barra ficaria por cima de Total/Cancelar/Salvar.
    // Altura: o valor em vh é a reserva para navegador sem dvh (sem ela a janela cresceria sem limite).
    return (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end md:items-center justify-center md:px-4 md:pb-3 md:pt-[calc(var(--topo-extra,0px)+0.75rem)]" onClick={fecharModal}>
            <div role="dialog" aria-modal="true" aria-labelledby="titulo-despesa" className="bg-white rounded-t-2xl md:rounded-2xl shadow-xl max-w-[1560px] w-full max-h-[92vh] supports-[height:100dvh]:max-h-[96dvh] md:max-h-[calc(92vh-var(--topo-extra,0px))] md:supports-[height:100dvh]:max-h-[calc(100dvh-var(--topo-extra,0px)-1.5rem)] overflow-y-auto overflow-x-hidden" onClick={e => e.stopPropagation()}>
                {modalCusto}
                {/* Vale só enquanto a janela existe: fechou, os avisos voltam ao lugar de sempre. O clip-path
                    impede a animação de entrada/saída de passar por cima da barra. Com o aviso de custo aberto
                    (botões embaixo, barra já escondida por ele) os avisos também ficam no lugar de sempre. */}
                {topoAvisos != null && !modalCusto && (
                    <style>{`[data-rht-toaster]{top:${topoAvisos}px!important;clip-path:inset(-6px -100vw -100vh -100vw)}`}</style>
                )}

                {/* Barra de ações NO TOPO e fixa (decisão do dono: o rodapé é o canto do Luke).
                    Mobile: linha 1 = título + selo + X; linha 2 = total + Cancelar/Salvar. */}
                <div ref={barraRef} className="sticky top-0 z-20 bg-white border-b border-gray-200 px-3 md:px-5 py-2 grid grid-cols-[minmax(0,1fr)_auto] md:flex md:flex-wrap md:items-center gap-x-2 gap-y-1 md:gap-x-5">
                    <div className="col-start-1 row-start-1 min-w-0 md:shrink-0 flex items-center gap-2 md:gap-3">
                        <h2 id="titulo-despesa" className="font-bold text-gray-900 text-base md:text-lg whitespace-nowrap">{editando ? 'Editar Despesa' : 'Nova Despesa'}</h2>
                        <span className={`px-2 py-1 text-xs font-semibold rounded-full whitespace-nowrap ${selo.c}`}>{selo.t}</span>
                    </div>

                    <div className="col-start-1 row-start-2 md:ml-auto md:shrink-0 flex items-end gap-6 min-w-0">
                        <div className="leading-tight">
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Total</div>
                            <div className="text-lg md:text-xl font-extrabold text-primaryDark whitespace-nowrap">R$ {fmt(somaParcelas)}</div>
                        </div>
                        <div className="hidden xl:block leading-tight">
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Parcelas</div>
                            <div className="text-sm font-bold text-gray-900">{parcelas.length}</div>
                        </div>
                        <div className="hidden xl:block leading-tight">
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">1º vencimento</div>
                            <div className="text-sm font-bold text-gray-900 whitespace-nowrap">{rotuloPrimeiroVenc}</div>
                        </div>
                        <div className="hidden xl:block leading-tight">
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">Competência</div>
                            <div className="text-sm font-bold text-gray-900 whitespace-nowrap">{competencia ? (rotuloMes(competencia) || '—') : (editando ? '—' : 'Hoje')}</div>
                        </div>
                    </div>

                    <div className="col-start-2 row-start-2 md:shrink-0 flex items-center gap-2">
                        <button
                            onClick={fecharModal}
                            className="px-3 md:px-4 py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm min-h-[44px] md:min-h-[40px]"
                        >
                            {podeSalvar ? 'Cancelar' : 'Fechar'}
                        </button>
                        {podeSalvar && (
                            <button
                                onClick={salvar}
                                disabled={salvando || contaCancelada || (!valorParcelasTravados && somaDiverge)}
                                className="px-3 md:px-5 py-2 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm min-h-[44px] md:min-h-[40px] disabled:opacity-50 whitespace-nowrap"
                            >
                                <span className="md:hidden">{rotuloSalvarCurto}</span>
                                <span className="hidden md:inline">{rotuloSalvar}</span>
                            </button>
                        )}
                    </div>

                    <button
                        ref={btnFecharRef}
                        onClick={fecharModal}
                        aria-label="Fechar"
                        className="col-start-2 row-start-1 justify-self-end md:shrink-0 flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-[40px] md:min-w-[40px] text-gray-500 hover:text-gray-700 rounded-full hover:bg-gray-100"
                    >
                        <X className="w-5 h-5" />
                    </button>
                </div>

                <div className="p-3 md:p-5 space-y-4 bg-gray-50">
                    {/* Despesa quitada/cancelada: o backend não deixa mais mexer nos dados nem
                        nas parcelas — mas a CORREÇÃO DOS PRODUTOS continua possível (rota
                        separada). Sem esta explicação o usuário acha que a tela travou. */}
                    {(contaQuitada || contaCancelada) && (
                        <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                            {contaCancelada ? (
                                <><b>Despesa cancelada</b> — não é mais possível alterar nada por aqui. Os produtos já voltaram do estoque.</>
                            ) : modalSomenteLeitura ? (
                                // Quitada, mas sem nada editável (sem a permissão, ou os produtos vieram
                                // de nota fiscal): dizer isso na cara, senão o usuário procura o que salvar.
                                <><b>Despesa quitada</b> — esta tela está só para consulta: os dados, as parcelas e os produtos não podem mais ser alterados aqui. Você ainda pode anexar um PDF.</>
                            ) : cabecalhoTravado ? (
                                <><b>Despesa quitada</b> — dá para corrigir os produtos, mas os dados e as parcelas não podem mais ser alterados.</>
                            ) : (
                                <><b>Despesa quitada</b> — você pode corrigir fornecedor, descrição, categoria, nota, competência, forma/banco e os produtos <b>sem estornar</b>. O valor e as parcelas ficam travados (já foram pagos). Para mudar data, forma ou banco de um pagamento, use <b>Editar</b> ao lado dele nos detalhes da despesa.</>
                            )}
                        </div>
                    )}

                    <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4 items-start">

                        {/* ───────── Coluna 1 — Dados da despesa ───────── */}
                        <div className="contents lg:flex lg:flex-col lg:gap-4 lg:min-w-0">
                            <CartaoDespesa titulo="Dados da despesa" className="order-1 lg:order-none">
                                <div className="grid grid-cols-6 gap-3" ref={dadosRef}>
                                    {/* Fornecedor com busca */}
                                    <div className="col-span-6 min-w-0">
                                        <label className="block text-sm font-medium text-gray-700 mb-1">Fornecedor *</label>
                                        {(cabecalhoTravado || conta?.fornecedorTravado) ? (
                                            <div aria-disabled="true" className="w-full min-w-0 border border-gray-300 rounded-lg px-3 py-2 min-h-[44px] md:min-h-[38px] text-sm bg-gray-100 text-gray-600 break-words">
                                                {opcoesFornecedor.find(o => String(o.value) === String(fornecedorId))?.label
                                                    || conta?.fornecedor?.razaoSocial || conta?.fornecedor?.nomeFantasia || '—'}
                                            </div>
                                        ) : (
                                            <ComboBusca
                                                quebraTexto
                                                value={fornecedorId}
                                                options={opcoesFornecedor}
                                                onChange={escolherFornecedor}
                                                placeholder={criandoPessoa ? 'Cadastrando fornecedor…' : 'Selecionar fornecedor…'}
                                                buscaPlaceholder="Digite o nome ou CNPJ…"
                                                vazioTexto="Nenhum fornecedor encontrado — cadastre na tela Fornecedores."
                                            />
                                        )}
                                        {conta?.fornecedorTravado && !cabecalhoTravado && (
                                            <p className="text-xs text-gray-500 mt-1">O fornecedor vem da nota fiscal e não pode ser trocado.</p>
                                        )}
                                    </div>

                                    <div className="col-span-6 min-w-0">
                                        <label className="block text-sm font-medium text-gray-700 mb-1">Descrição *</label>
                                        <input
                                            ref={descricaoRef}
                                            value={descricao}
                                            onChange={e => setDescricao(e.target.value)}
                                            disabled={cabecalhoTravado}
                                            placeholder="Ex.: Farinha de trigo"
                                            className={INPUT_DESPESA}
                                        />
                                    </div>
                                    <div className="col-span-6 min-w-0">
                                        <label className="block text-sm font-medium text-gray-700 mb-1">Categoria</label>
                                        {cabecalhoTravado ? (
                                            <input
                                                value={categoria || '—'}
                                                disabled
                                                className={INPUT_DESPESA}
                                            />
                                        ) : categoriasErro ? (
                                            <input
                                                value={categoria}
                                                onChange={e => setCategoria(e.target.value)}
                                                placeholder="Ex.: Matéria-prima"
                                                className={INPUT_DESPESA}
                                            />
                                        ) : (
                                            <ComboBusca
                                                quebraTexto
                                                value={categoria}
                                                options={[
                                                    ...(categoria && !categorias.some(c => c.nome === categoria) ? [{ value: categoria, label: categoria }] : []),
                                                    ...categorias.map(c => ({ value: c.nome, label: c.nome }))
                                                ]}
                                                onChange={setCategoria}
                                                placeholder="Selecionar…"
                                                buscaPlaceholder="Digite a categoria…"
                                                vazioTexto="Nenhuma categoria encontrada."
                                            />
                                        )}
                                    </div>
                                    <div className="col-span-6 md:col-span-3 min-w-0">
                                        <label className="block text-sm font-medium text-gray-700 mb-1">Nº da nota</label>
                                        <input
                                            value={numeroNota}
                                            onChange={e => setNumeroNota(e.target.value)}
                                            disabled={cabecalhoTravado}
                                            placeholder="Opcional"
                                            className={INPUT_DESPESA}
                                        />
                                    </div>

                                    <div className="col-span-6 md:col-span-3 min-w-0">
                                        <label className="block text-sm font-medium text-gray-700 mb-1">Competência (mês)</label>
                                        <input
                                            type="month"
                                            value={competencia}
                                            onChange={e => setCompetencia(e.target.value)}
                                            disabled={cabecalhoTravado}
                                            className={INPUT_DESPESA}
                                        />
                                    </div>

                                    <div className="col-span-6">
                                        <div className="flex flex-wrap gap-2" role="group" aria-label="Atalhos de competência">
                                            {[[0, 'Este mês'], [-1, 'Mês passado'], [-2, 'Há 2 meses']].map(([n, rotulo]) => {
                                                const ym = mesDeslocado(mesHoje, n);
                                                const ativo = competencia === ym;
                                                return (
                                                    <button
                                                        key={n}
                                                        type="button"
                                                        disabled={cabecalhoTravado}
                                                        onClick={() => setCompetencia(ym)}
                                                        aria-pressed={ativo}
                                                        className={`px-3 py-1.5 min-h-[44px] md:min-h-[32px] rounded-full border text-xs font-semibold disabled:opacity-50 ${ativo ? 'bg-mint border-primary text-primaryDark' : 'bg-white border-gray-300 text-gray-700 hover:border-primary hover:text-primaryDark'}`}
                                                    >
                                                        {rotulo}
                                                    </button>
                                                );
                                            })}
                                        </div>
                                        <p className="text-xs text-gray-600 mt-2">
                                            {!competencia
                                                ? (editando ? 'Sem competência informada. A data de emissão não muda.' : 'Sem competência: vale a data de hoje.')
                                                : !competenciaValida
                                                    ? <b className="text-amber-700">Escreva o mês como AAAA-MM (ex.: {mesHoje}) ou use os atalhos.</b>
                                                    : (
                                                    <>
                                                        {retroativo && <b className="text-amber-700">Retroativo: </b>}
                                                        {retroativo ? 'entra' : 'Entra'} nos relatórios de {rotuloMes(competencia)}
                                                        {emissaoAcompanha ? `, emissão ${emissaoDia1}.` : '.'}
                                                        {conta?.fornecedorTravado && competenciaMudou ? ' A emissão continua a da nota fiscal.' : ''}
                                                    </>
                                                )}
                                        </p>
                                    </div>

                                    <div className="col-span-6">
                                        <label className="block text-sm font-medium text-gray-700 mb-1">Observações</label>
                                        <textarea
                                            rows={2}
                                            value={observacoes}
                                            onChange={e => setObservacoes(e.target.value)}
                                            disabled={cabecalhoTravado}
                                            placeholder="Algo que a equipe precise saber"
                                            className={INPUT_DESPESA}
                                        />
                                    </div>
                                </div>
                            </CartaoDespesa>
                        </div>

                        {/* ───────── Coluna 2 — Parcelas + Documento (PDF) ───────── */}
                        <div className="contents lg:flex lg:flex-col lg:gap-4 lg:min-w-0">
                            <CartaoDespesa
                                className="order-2 lg:order-none"
                                titulo="Parcelas"
                                acao={!parcelasTravadas && (
                                    <div className="flex flex-wrap items-center gap-2">
                                        <button
                                            ref={btnGerarRef}
                                            onClick={alternarGerador}
                                            aria-expanded={gerAberto}
                                            className={`px-3 py-1.5 min-h-[44px] md:min-h-[32px] rounded-full font-semibold text-xs border ${gerAberto ? 'bg-mint/50 border-primary text-primaryDark' : 'bg-white border-primary text-primary hover:bg-mint/40'}`}
                                        >
                                            ⚡ Gerar várias
                                        </button>
                                        <button
                                            ref={btnAddParcelaRef}
                                            onClick={addParcela}
                                            className="px-3 py-1.5 min-h-[44px] md:min-h-[32px] bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-semibold text-xs"
                                        >
                                            + Adicionar parcela
                                        </button>
                                    </div>
                                )}
                            >
                                {/* Gerador de parcelas (assinatura / seguro) */}
                                {gerAberto && !parcelasTravadas && (
                                    <div className="mb-3 rounded-xl border border-primary/30 bg-mint/20 p-3">
                                        <div className="text-xs font-semibold text-primaryDark mb-3">Gerar várias parcelas de uma vez (ex.: seguro, assinatura)</div>
                                        <div className="grid grid-cols-2 gap-3">
                                            <div className="min-w-0">
                                                <label className="block text-xs font-medium text-gray-600 mb-1">Nº de parcelas</label>
                                                <CampoNumero ref={gerNRef} onKeyDown={enterGera} min="1" max="360" value={gerN} onChange={e => setGerN(e.target.value)} className="w-full border border-gray-300 rounded px-2 py-2 min-h-[44px] md:min-h-0 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none" />
                                            </div>
                                            <div className="min-w-0">
                                                <label className="block text-xs font-medium text-gray-600 mb-1">Valor de cada</label>
                                                <div className="flex items-center border border-gray-300 rounded overflow-hidden focus-within:border-primary focus-within:ring-1 focus-within:ring-primary bg-white">
                                                    <span className="px-2 py-2 bg-gray-50 border-r border-gray-300 text-xs text-gray-500">R$</span>
                                                    <input value={gerValor} onChange={e => setGerValor(e.target.value)} onKeyDown={enterGera} inputMode="decimal" placeholder="0,00" className="w-full min-w-0 px-2 py-2 min-h-[44px] md:min-h-0 text-sm text-right outline-none" />
                                                </div>
                                            </div>
                                            <div className="min-w-0 col-span-2">
                                                <label className="block text-xs font-medium text-gray-600 mb-1">Data da 1ª</label>
                                                <input type="date" value={gerData} onChange={e => setGerData(e.target.value)} onKeyDown={enterGera} className="w-full border border-gray-300 rounded px-2 py-2 min-h-[44px] md:min-h-0 text-sm text-gray-700 focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none" />
                                            </div>
                                            <div className="min-w-0 col-span-2">
                                                <label className="block text-xs font-medium text-gray-600 mb-1">Repetir</label>
                                                <SelectBusca value={gerModo} onChange={e => setGerModo(e.target.value)} className={SELECT_DESPESA}>
                                                    <option value="mensal">Todo mês (dia fixo)</option>
                                                    <option value="dias">A cada N dias</option>
                                                </SelectBusca>
                                            </div>
                                        </div>
                                        <div className="flex flex-wrap items-center justify-between gap-3 mt-3">
                                            <div className="flex items-center gap-2">
                                                {gerModo === 'dias' && (
                                                    <label className="text-xs text-gray-600 flex items-center gap-1.5">
                                                        Intervalo:
                                                        <CampoNumero min="1" value={gerDias} onChange={e => setGerDias(e.target.value)} className="w-16 border border-gray-300 rounded px-2 py-1.5 text-sm text-right focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none" />
                                                        dias
                                                    </label>
                                                )}
                                                {gerModo === 'mensal' && (
                                                    <span className="text-xs text-gray-500">Vence sempre no dia <b>{gerData ? gerData.slice(8) : '—'}</b> de cada mês.</span>
                                                )}
                                            </div>
                                            <div className="flex flex-wrap items-center gap-3">
                                                <span className="text-xs text-gray-600">Total: <b>R$ {fmt(gerN_int * gerValor_num)}</b></span>
                                                <button onClick={gerarParcelas} className="px-4 py-2 min-h-[44px] md:min-h-0 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm">
                                                    Gerar {gerN_int} parcelas
                                                </button>
                                            </div>
                                        </div>
                                        <p className="text-[11px] text-gray-500 mt-2">Isso substitui as parcelas em aberto da lista abaixo. Depois você ainda pode ajustar cada uma individualmente.</p>
                                    </div>
                                )}
                                {enviadaCA && (
                                    <div className="mb-2 text-xs text-blue-800 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
                                        Despesa antiga (importada): dá para ajustar o <b>vencimento</b> e o <b>valor</b> das parcelas em aberto. Não é possível adicionar, excluir ou mexer em parcela já paga.
                                    </div>
                                )}

                                {/* Cabeçalho das colunas (só desktop; no celular cada parcela tem 2 linhas) */}
                                <div className={`hidden md:grid ${colunasParcela} gap-1.5 pb-1.5 text-[11px] font-bold uppercase tracking-wider text-gray-500`}>
                                    <span>Nº</span><span>Vencimento</span><span>Valor</span><span />
                                </div>
                                <div>
                                    {parcelas.map((p, idx) => (
                                        <div
                                            key={p.id || `nova-${idx}`}
                                            // celular: 1ª linha = nº + selo + excluir; 2ª = vencimento | valor (largura para o número inteiro)
                                            className={`grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] ${colunasParcela} gap-1.5 items-center py-2 border-t border-gray-100`}
                                        >
                                            <div className="col-span-2 md:col-span-1 flex items-center gap-2 min-w-0">
                                                <span className="text-sm font-bold text-gray-900 whitespace-nowrap">{idx + 1}/{parcelas.length}</span>
                                                {seloParcela(p) && (
                                                    <span className={`px-2 py-1 text-xs font-semibold rounded-full whitespace-nowrap md:hidden ${seloParcela(p).c}`}>{seloParcela(p).t}</span>
                                                )}
                                                {!p.paga && !parcelasTravadas && botaoExcluirParcela(idx, 'ml-auto md:hidden')}
                                            </div>
                                            <input
                                                ref={el => { vencRefs.current[idx] = el; }}
                                                type="date"
                                                aria-label={`Vencimento da parcela ${idx + 1}`}
                                                value={p.dataVencimento}
                                                disabled={p.paga || emEnvioCA || valorParcelasTravados}
                                                onChange={e => setParcela(idx, 'dataVencimento', e.target.value)}
                                                className="w-full min-w-0 border border-gray-300 rounded-lg px-2 py-2 min-h-[44px] md:min-h-[36px] text-sm text-gray-700 focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none disabled:bg-gray-100 disabled:text-gray-500"
                                            />
                                            <div className={`flex items-center min-w-0 border border-gray-300 rounded-lg overflow-hidden focus-within:border-primary focus-within:ring-1 focus-within:ring-primary ${(p.paga || emEnvioCA || valorParcelasTravados) ? 'bg-gray-100' : 'bg-white'}`}>
                                                <span className="px-1.5 self-stretch flex items-center bg-gray-50 border-r border-gray-300 text-xs text-gray-500">R$</span>
                                                <input
                                                    aria-label={`Valor da parcela ${idx + 1}`}
                                                    value={p.valor}
                                                    disabled={p.paga || emEnvioCA || valorParcelasTravados}
                                                    onChange={e => setParcela(idx, 'valor', e.target.value)}
                                                    inputMode="decimal"
                                                    placeholder="0,00"
                                                    className="w-full min-w-0 px-1.5 py-2 min-h-[44px] md:min-h-[34px] bg-transparent text-sm text-right font-semibold outline-none disabled:text-gray-500"
                                                />
                                            </div>
                                            {(p.paga || contaCancelada) ? (
                                                <span className={`hidden md:inline-flex px-2 py-1 text-xs font-semibold rounded-full whitespace-nowrap justify-self-end ${seloParcela(p).c}`}>{seloParcela(p).t}</span>
                                            ) : !parcelasTravadas ? botaoExcluirParcela(idx, 'hidden md:flex') : <span className="hidden md:block" />}
                                        </div>
                                    ))}
                                </div>

                                <div className="mt-3 space-y-3">
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 mb-1">Valor total da despesa (opcional, para conferência)</label>
                                        <div className="flex items-center border border-gray-300 rounded-lg overflow-hidden focus-within:border-primary focus-within:ring-1 focus-within:ring-primary bg-white">
                                            <span className="px-3 py-2 bg-gray-50 border-r border-gray-300 text-sm text-gray-500">R$</span>
                                            <input value={valorTotal} onChange={e => setValorTotal(e.target.value)} disabled={valorParcelasTravados} inputMode="decimal" placeholder="0,00" className="flex-1 min-w-0 px-3 py-2 min-h-[44px] md:min-h-[36px] text-sm outline-none disabled:bg-gray-100 disabled:text-gray-500" />
                                        </div>
                                    </div>
                                    <div className={`text-sm rounded-lg px-3 py-2 border ${somaDiverge ? 'bg-red-50 border-red-200 text-red-700 font-medium' : 'bg-gray-50 border-gray-200 text-gray-600'}`}>
                                        Soma das parcelas: <span className="font-semibold">R$ {fmt(somaParcelas)}</span>
                                        {somaDiverge && <span> — não bate com o total informado (R$ {fmt(totalInformado)})</span>}
                                    </div>
                                </div>
                            </CartaoDespesa>

                            {/* Campo PDF opcional (nova despesa e edição). Em despesa CANCELADA o
                                salvar recusa tudo de saída — oferecer o campo seria só frustração. */}
                            {!contaCancelada && (
                                <CartaoDespesa titulo="Documento (PDF opcional)" className="order-5 lg:order-none">
                                    {pdfArquivo ? (
                                        <div className="flex items-center justify-between bg-green-50 border border-green-200 rounded-lg px-3 py-2.5 gap-3">
                                            <div className="flex items-center gap-2 min-w-0">
                                                <FileText className="h-4 w-4 text-red-500 shrink-0" />
                                                <span className="text-sm font-medium text-gray-800 truncate">{pdfArquivo.name}</span>
                                                <span className="text-xs text-gray-500 shrink-0">({(pdfArquivo.size / 1024 / 1024).toFixed(1)} MB)</span>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => setPdfArquivo(null)}
                                                className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 min-h-[44px] md:min-h-[32px] bg-white border border-red-200 text-red-600 hover:bg-red-50 rounded-full text-xs font-medium"
                                                title="Remover seleção"
                                            >
                                                <Trash2 className="h-3.5 w-3.5" /> Remover
                                            </button>
                                        </div>
                                    ) : (
                                        <label className="relative flex items-center gap-3 border border-dashed border-gray-300 rounded-lg px-3 py-3 min-h-[44px] cursor-pointer hover:border-primary hover:bg-mint/20 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary transition-colors">
                                            <FileText className="h-5 w-5 text-gray-400 shrink-0" />
                                            <div className="min-w-0">
                                                <p className="text-sm font-medium text-gray-600">Clique para selecionar PDF</p>
                                                <p className="text-xs text-gray-500">Boleto, NF, contrato… Máx. 30 MB. O arquivo será salvo junto com a despesa.</p>
                                            </div>
                                            {/* scroll-m*: ao chegar pelo teclado, o quadro não pode parar atrás da barra do topo */}
                                            <input
                                                type="file"
                                                accept=".pdf,application/pdf"
                                                className="sr-only scroll-mt-40 scroll-mb-12"
                                                onChange={e => { const f = e.target.files?.[0]; if (f) setPdfArquivo(f); e.target.value = ''; }}
                                            />
                                        </label>
                                    )}
                                </CartaoDespesa>
                            )}
                        </div>

                        {/* ───────── Coluna 3 — Produtos comprados + Pagamento ───────── */}
                        <div className="contents lg:flex lg:flex-col lg:gap-4 lg:min-w-0 lg:col-span-2 xl:col-span-1">
                            {/* Produtos comprados — entrada de estoque + custo, como na conferência de nota.
                                Ao CRIAR: opcional, entram junto com a despesa.
                                Ao EDITAR (08/2026): correção — ao salvar, os produtos antigos voltam do
                                estoque e a lista nova entra no lugar. Nunca mexe em valor/parcelas/pagamentos. */}
                            {mostrarSecaoProdutos && (
                                <CartaoDespesa
                                    className="order-4 lg:order-none"
                                    titulo={editando ? 'Produtos desta despesa' : 'Produtos comprados (opcional)'}
                                    acao={itensMudaram && (
                                        <span className="px-2 py-1 text-xs font-semibold rounded-full bg-amber-100 text-amber-700 shrink-0">
                                            Estoque será corrigido
                                        </span>
                                    )}
                                >
                                    {editando && carregandoItens ? (
                                        <div className="flex items-center gap-2 text-sm text-gray-500 py-2">
                                            <Loader2 className="h-4 w-4 animate-spin" /> Carregando os produtos desta despesa…
                                        </div>
                                    ) : editando && erroItens ? (
                                        <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                                            Não consegui carregar os produtos desta despesa. Os outros dados podem ser salvos
                                            normalmente — para corrigir os produtos, feche e abra a despesa de novo.
                                        </p>
                                    ) : editando && itensDeNota ? (
                                        <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                                            {itensDeNota.length === 1
                                                ? 'O produto desta despesa veio da '
                                                : `Os ${itensDeNota.length} produtos desta despesa vieram da `}
                                            <b>nota fiscal</b> — quem manda ali é o XML. Para corrigir quantidade, valor ou o
                                            produto vinculado, use <b>Notas Recebidas → Corrigir entrada</b>.
                                        </p>
                                    ) : editando && !podeCorrigirItens ? (
                                        <div className="space-y-2">
                                            {itensCompra.map(it => (
                                                <div key={it.uid} className="border border-gray-200 rounded-lg px-3 py-2.5">
                                                    <div className="text-sm font-medium text-gray-900 break-words">{it.nome}</div>
                                                    <div className="text-xs text-gray-500">
                                                        {it.quantidade} {it.unidade || ''} × R$ {it.valorUnitario} = <b>R$ {it.valorTotal}</b>
                                                    </div>
                                                </div>
                                            ))}
                                            <p className="text-xs text-gray-500">
                                                {contaCancelada
                                                    ? 'Esta despesa foi cancelada — estes produtos já voltaram do estoque e não podem mais ser corrigidos aqui.'
                                                    : <>Estes produtos já deram entrada no estoque. Para corrigir quantidade, valor ou trocar de
                                                        produto é preciso a permissão <b>“Pode corrigir entrada de estoque”</b> — fale com o gerente.</>}
                                            </p>
                                        </div>
                                    ) : !mostraProdutos ? (
                                        <button
                                            onClick={abrirProdutos}
                                            className="w-full flex items-center justify-center gap-2 px-4 py-3 border border-dashed border-gray-300 text-gray-600 hover:border-primary hover:text-primary rounded-lg text-sm font-medium min-h-[44px]"
                                        >
                                            <Package className="h-4 w-4 shrink-0" />
                                            <span className="text-left">
                                                {editando
                                                    ? 'Lançar os produtos desta despesa (dá entrada no estoque e atualiza o custo)'
                                                    : 'Lançar os produtos desta compra (dá entrada no estoque e atualiza o custo)'}
                                            </span>
                                        </button>
                                    ) : (
                                        <div className="space-y-2">
                                            {carregandoProds ? (
                                                <div className="flex items-center gap-2 text-sm text-gray-500 py-2">
                                                    <Loader2 className="h-4 w-4 animate-spin" /> Carregando produtos…
                                                </div>
                                            ) : (
                                                <div ref={comboProdutoRef}>
                                                    <ComboBusca
                                                        value=""
                                                        options={opcoesProdCombo}
                                                        onChange={(v) => { if (v) addItemCompra(v); }}
                                                        placeholder="+ Adicionar produto…"
                                                        buscaPlaceholder="Digite: espetinho, coxinha, risole…"
                                                        vazioTexto="Nenhum produto encontrado."
                                                        allowClear={false}
                                                    />
                                                </div>
                                            )}

                                            {itensCompra.map((it, idx) => (
                                                <div key={it.uid} className="border border-gray-200 rounded-lg px-3 py-2.5">
                                                    {/* Nome do produto em linha própria */}
                                                    <div className="flex items-start justify-between gap-2">
                                                        <div className="min-w-0">
                                                            <div className="text-sm font-medium text-gray-900 break-words">{it.nome}</div>
                                                            {it.sub ? <div className="text-xs text-gray-500 break-words">{it.sub}</div> : null}
                                                        </div>
                                                        <button
                                                            onClick={() => removeItemCompra(idx)}
                                                            title="Remover produto"
                                                            aria-label={`Remover ${it.nome}`}
                                                            className="flex items-center justify-center min-h-[44px] min-w-[44px] md:min-h-[36px] md:min-w-[36px] -mt-1 text-gray-400 hover:text-red-600 rounded-full hover:bg-gray-100 shrink-0"
                                                        >
                                                            <Trash2 className="h-4 w-4" />
                                                        </button>
                                                    </div>
                                                    {/* Qtd | Valor unitário | Total do item. `justify-end` em cada campo: se o rótulo
                                                        com o selo "calculado" quebrar em duas linhas, os campos continuam alinhados por baixo. */}
                                                    <div className="grid grid-cols-2 md:grid-cols-3 gap-2 mt-2">
                                                        <div className="flex flex-col justify-end min-w-0">
                                                            <label className="block text-[11px] font-medium text-gray-500 mb-0.5">Qtd{it.unidade ? ` (${it.unidade})` : ''}</label>
                                                            <input
                                                                ref={el => { if (el) qtdRefs.current.set(it.uid, el); else qtdRefs.current.delete(it.uid); }}
                                                                value={it.quantidade}
                                                                onChange={e => setItemCompra(idx, 'quantidade', e.target.value)}
                                                                inputMode="decimal"
                                                                placeholder="0"
                                                                className="w-full min-w-0 border border-gray-300 rounded px-2 py-3 md:py-2 text-sm text-right focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                                                            />
                                                        </div>
                                                        <div className="flex flex-col justify-end min-w-0">
                                                            <label className="block text-[11px] font-medium text-gray-500 mb-0.5">
                                                                Valor unitário{it.derivado === 'valorUnitario' ? <span className="ml-1 text-primary font-semibold">calculado</span> : null}
                                                            </label>
                                                            <div className="flex items-center gap-1 min-w-0">
                                                                <span className="text-sm text-gray-500">R$</span>
                                                                <input
                                                                    value={it.valorUnitario}
                                                                    onChange={e => setItemCompra(idx, 'valorUnitario', e.target.value)}
                                                                    inputMode="decimal"
                                                                    placeholder="0,00"
                                                                    className="w-full min-w-0 border border-gray-300 rounded px-2 py-3 md:py-2 text-sm text-right focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                                                                />
                                                            </div>
                                                        </div>
                                                        <div className="col-span-2 md:col-span-1 flex flex-col justify-end min-w-0">
                                                            <label className="block text-[11px] font-medium text-gray-500 mb-0.5">
                                                                Total do item{it.derivado === 'valorTotal' ? <span className="ml-1 text-primary font-semibold">calculado</span> : null}
                                                            </label>
                                                            <div className="flex items-center gap-1 min-w-0">
                                                                <span className="text-sm text-gray-500">R$</span>
                                                                <input
                                                                    value={it.valorTotal}
                                                                    onChange={e => setItemCompra(idx, 'valorTotal', e.target.value)}
                                                                    inputMode="decimal"
                                                                    placeholder="0,00"
                                                                    className="w-full min-w-0 border border-gray-300 rounded px-2 py-3 md:py-2 text-sm text-right font-semibold focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                                                                />
                                                            </div>
                                                        </div>
                                                    </div>
                                                </div>
                                            ))}

                                            {editando ? (
                                                <p className="text-xs text-gray-500">
                                                    Corrigindo a <b>quantidade</b>, o <b>valor total</b> fica como está (é o que o fornecedor
                                                    cobrou e você já pagou) e o <b>valor unitário</b> é recalculado — o campo recalculado
                                                    aparece marcado como <span className="text-primary font-semibold">calculado</span>.
                                                    Se o errado for o valor, digite o <b>total</b> ou o <b>unitário</b> e o outro se ajusta.
                                                    Ao salvar, os produtos que estavam aqui <b>voltam do estoque</b> e a lista acima entra no lugar;
                                                    o estoque e o custo médio são recalculados. O <b>valor da despesa, as parcelas e os pagamentos não mudam</b>.
                                                    {itensCompra.length === 0 && itensMudaram
                                                        ? ' Salvando assim (lista vazia), a despesa fica sem nenhum produto e todo o estoque lançado é devolvido.'
                                                        : ''}
                                                </p>
                                            ) : itensCompra.length > 0 ? (
                                                <p className="text-xs text-gray-500">
                                                    Preencha a quantidade e o valor <b>unitário</b> OU o <b>total</b> — o outro é calculado sozinho. Ao criar a despesa, cada produto dá entrada no estoque, atualiza o custo médio e entra no histórico de compras.
                                                </p>
                                            ) : null}
                                        </div>
                                    )}
                                </CartaoDespesa>
                            )}

                            {/* Pagamento: ao criar (registrar forma/banco) ou, ao editar, forma e banco da despesa.
                                Despesa de cabeçalho travado não tem o que editar aqui (como antes). */}
                            {(!editando || !cabecalhoTravado) && (
                                <CartaoDespesa titulo="Pagamento" className="order-3 lg:order-none">
                                    {!editando && (
                                        <div className="bg-mint/40 border border-mint rounded-lg p-3 space-y-3">
                                            <label className="flex items-start gap-2 text-sm text-gray-700 cursor-pointer min-h-[44px] md:min-h-0">
                                                <input type="checkbox" checked={enviarCA} onChange={e => setEnviarCA(e.target.checked)} className="rounded mt-0.5 h-4 w-4 accent-primary" />
                                                <span>
                                                    <span className="font-semibold">Registrar forma de pagamento e banco</span>
                                                    <span className="block text-xs text-gray-600">Já vem marcado. Para despesa paga, inclusive antiga, escolha “Já paguei”.</span>
                                                </span>
                                            </label>

                                            {enviarCA && (
                                                <div className="space-y-3">
                                                    <div className="grid grid-cols-1 gap-3">
                                                        <div className="min-w-0">
                                                            <label className="block text-xs font-medium text-gray-600 mb-1">Forma de pagamento *</label>
                                                            <SelectBusca value={metodoPagamento} onChange={e => setMetodoPagamento(e.target.value)} className={SELECT_DESPESA}>
                                                                <option value="">Selecionar…</option>
                                                                {opcoesBaixa.metodosPagamento.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
                                                            </SelectBusca>
                                                        </div>
                                                        <div className="min-w-0">
                                                            <label className="block text-xs font-medium text-gray-600 mb-1">Banco / caixa *</label>
                                                            <SelectBusca value={contaFinanceiraCaId} onChange={e => setContaFinanceiraCaId(e.target.value)} className={SELECT_DESPESA}>
                                                                <option value="">Selecionar…</option>
                                                                {opcoesBaixa.contasFinanceiras.map(c => <option key={c.id} value={c.id}>{c.nome}{c.padrao ? ' (padrão)' : ''}</option>)}
                                                            </SelectBusca>
                                                        </div>
                                                    </div>
                                                    <div className="flex gap-2">
                                                        <button
                                                            type="button"
                                                            onClick={() => setModoPagamento('DDA')}
                                                            className={`flex-1 px-3 py-2 min-h-[44px] rounded-lg border text-sm font-medium ${modoPagamento === 'DDA' ? 'border-primary bg-white text-primaryDark ring-1 ring-primary' : 'border-gray-300 bg-white text-gray-600 hover:bg-gray-50'}`}
                                                        >
                                                            Ainda vou pagar
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => setModoPagamento('PAGO')}
                                                            className={`flex-1 px-3 py-2 min-h-[44px] rounded-lg border text-sm font-medium ${modoPagamento === 'PAGO' ? 'border-primary bg-white text-primaryDark ring-1 ring-primary' : 'border-gray-300 bg-white text-gray-600 hover:bg-gray-50'}`}
                                                        >
                                                            Já paguei
                                                        </button>
                                                    </div>
                                                    {pago && (
                                                        <div>
                                                            <label className="block text-xs font-medium text-gray-600 mb-1">Data do pagamento *</label>
                                                            <input
                                                                type="date"
                                                                value={dataPagamento}
                                                                onChange={e => setDataPagamento(e.target.value)}
                                                                className={INPUT_DESPESA}
                                                            />
                                                        </div>
                                                    )}
                                                    <div className="text-xs text-gray-600">
                                                        {pago
                                                            ? 'A despesa entra já quitada — o app registra a baixa no banco/caixa escolhido.'
                                                            : 'A despesa entra em aberto, já com a forma e o banco/caixa definidos.'}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    )}

                                    {/* Edição: forma de pagamento e banco/caixa da despesa (aberta, ou quitada com permissão) */}
                                    {editando && !cabecalhoTravado && (
                                        <div className="space-y-3">
                                            <div className="grid grid-cols-1 gap-3">
                                                <div className="min-w-0">
                                                    <label className="block text-xs font-medium text-gray-600 mb-1">Forma de pagamento</label>
                                                    <SelectBusca value={metodoPagamento} onChange={e => setMetodoPagamento(e.target.value)} className={SELECT_DESPESA}>
                                                        <option value="">{loadingOpcoes ? 'Carregando…' : 'Selecionar…'}</option>
                                                        {opcoesBaixa.metodosPagamento.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
                                                    </SelectBusca>
                                                </div>
                                                <div className="min-w-0">
                                                    <label className="block text-xs font-medium text-gray-600 mb-1">Banco / caixa</label>
                                                    <SelectBusca value={contaFinanceiraCaId} onChange={e => setContaFinanceiraCaId(e.target.value)} className={SELECT_DESPESA}>
                                                        <option value="">{loadingOpcoes ? 'Carregando…' : 'Selecionar…'}</option>
                                                        {opcoesBaixa.contasFinanceiras.map(c => <option key={c.id} value={c.id}>{c.nome}</option>)}
                                                    </SelectBusca>
                                                </div>
                                            </div>
                                            {contaQuitada && (
                                                <p className="text-xs text-gray-600">
                                                    Para mudar a data, a forma ou o banco de um pagamento já feito, use <b>Editar</b> ao lado dele nos detalhes da despesa.
                                                </p>
                                            )}
                                        </div>
                                    )}
                                </CartaoDespesa>
                            )}

                            {/* Origem e registro: só consulta, só na edição (de onde a despesa veio) */}
                            {editando && (
                                <OrigemRegistroCard estado={origemEstado} dados={origemDados} className="order-6 lg:order-none" />
                            )}
                        </div>
                    </div>

                    {/* Como fazer + Avisos: no FIM da página, lado a lado no desktop */}
                    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,380px),1fr))] gap-4 items-start">
                        <details open className="bg-white rounded-xl border border-gray-200 shadow-sm min-w-0">
                            <summary className="flex items-center justify-between gap-2 px-4 py-3 cursor-pointer min-h-[44px] list-none [&::-webkit-details-marker]:hidden">
                                <span className="text-xs font-bold uppercase tracking-widest text-gray-600">Como fazer</span>
                                <span className="text-xs text-gray-500">abrir / recolher</span>
                            </summary>
                            <ol className="list-decimal marker:font-bold marker:text-primary pl-9 pr-4 pb-4 space-y-2 text-sm text-gray-700 border-t border-gray-100 pt-3">
                                {comoFazer.map((t, i) => <li key={i}>{t}</li>)}
                            </ol>
                        </details>

                        <section className="bg-amber-50 rounded-xl border border-amber-200 shadow-sm min-w-0" aria-label="Avisos">
                            <div className="px-4 py-3 border-b border-amber-200">
                                <span className="text-xs font-bold uppercase tracking-widest text-amber-800">Avisos</span>
                            </div>
                            <ul className="list-disc pl-9 pr-4 py-3 space-y-2 text-sm text-amber-900">
                                {avisos.map((t, i) => <li key={i}>{t}</li>)}
                            </ul>
                        </section>
                    </div>
                </div>
            </div>
        </div>
    );
};

// ═══════════════════════════════════════════════════════════
// MODAL BAIXAR PARCELA
// ═══════════════════════════════════════════════════════════
const BaixaParcelaModal = ({ conta, parcela, onClose, onSuccess }) => {
    const saldo = Math.max(0, Number(parcela.valor || 0) - Number(parcela.valorPago || 0));
    const [dataPagamento, setDataPagamento] = useState(hojeYMD());
    // "Valor pago" = o total que saiu do banco (já com juros/multa, já com o desconto abatido).
    // O backend espera o principal separado dos acréscimos — a conta é feita aqui embaixo.
    const [valorPago, setValorPago] = useState(saldo.toFixed(2).replace('.', ','));
    const [juros, setJuros] = useState('');
    const [multa, setMulta] = useState('');
    const [desconto, setDesconto] = useState('');
    const [escolhaAcrescimo, setEscolhaAcrescimo] = useState(null); // 'juros' | 'multa'
    const [escolhaFalta, setEscolhaFalta] = useState(null);         // 'desconto' | 'parcial'
    const [formaPagamento, setFormaPagamento] = useState('PIX');
    const [observacao, setObservacao] = useState('');
    const [salvando, setSalvando] = useState(false);
    // Guarda síncrona contra clique duplo — mesmo risco do "Criar despesa": um clique
    // repetido criaria duas baixas da mesma parcela antes do re-render desabilitar o botão.
    const salvandoRef = useRef(false);
    const [verAnexos, setVerAnexos] = useState(false);
    const fecharAnexos = useCallback(() => setVerAnexos(false), []);
    const [contaFinanceiraCaId, setContaFinanceiraCaId] = useState('');
    const [contasFinanceiras, setContasFinanceiras] = useState([]);
    // Se a despesa vai ao Conta Azul, o banco é obrigatório (a baixa é empurrada nesse banco).
    const vaiAoCA = conta.statusEnvioCA && conta.statusEnvioCA !== 'NAO_ENVIAR';

    const round2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
    const total = parseNum(valorPago);
    const vJuros = parseNum(juros);
    const vMulta = parseNum(multa);
    const vDesconto = parseNum(desconto);
    const acrescimos = round2(vJuros + vMulta);
    const principal = round2(total - acrescimos);            // o que realmente abate a parcela
    const excedente = round2(total - saldo);                 // > 0 → pagou a mais que o saldo
    const falta = round2(saldo - principal - vDesconto);     // > 0 → ainda sobra saldo aberto
    const precisaClassificarExcedente = excedente > 0.005 && acrescimos <= 0;
    const precisaClassificarFalta = !precisaClassificarExcedente && falta > 0.005 && !escolhaFalta && vDesconto <= 0;
    const saldoApos = Math.max(0, falta);

    // Quem escolheu "é juros/multa" ou "é desconto" tem o campo recalculado se mudar o valor pago.
    useEffect(() => {
        if (escolhaAcrescimo && excedente > 0) {
            const v = excedente.toFixed(2).replace('.', ',');
            if (escolhaAcrescimo === 'juros') setJuros(v); else setMulta(v);
        }
        if (escolhaFalta === 'desconto') {
            const f = round2(saldo - round2(total - acrescimos));
            setDesconto(f > 0 ? f.toFixed(2).replace('.', ',') : '');
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [valorPago, escolhaAcrescimo, escolhaFalta]);

    useEffect(() => {
        contasPagarService.opcoesBaixa()
            .then(op => {
                const cf = Array.isArray(op?.contasFinanceiras) ? op.contasFinanceiras : [];
                setContasFinanceiras(cf);
                const padrao = cf.find(c => c.padrao);
                if (padrao) setContaFinanceiraCaId(padrao.id);
            })
            .catch(() => {});
    }, []);

    const escolherAcrescimo = (tipo) => {
        setEscolhaAcrescimo(tipo);
        setEscolhaFalta(null);
        const v = excedente.toFixed(2).replace('.', ',');
        if (tipo === 'juros') { setJuros(v); setMulta(''); }
        else { setMulta(v); setJuros(''); }
    };

    const escolherFalta = (tipo) => {
        setEscolhaFalta(tipo);
        setEscolhaAcrescimo(null);
        if (tipo === 'desconto') {
            const f = round2(saldo - principal);
            setDesconto(f > 0 ? f.toFixed(2).replace('.', ',') : '');
        } else {
            setDesconto('');
        }
    };

    const confirmar = async () => {
        if (salvandoRef.current) return; // 2º clique no mesmo tique — barrado antes da rede
        if (total <= 0 && vDesconto <= 0) { toast.error('Informe o valor pago.'); return; }
        if (principal < -0.005) { toast.error('Juros + multa não podem ser maiores que o valor pago.'); return; }
        if (precisaClassificarExcedente) { toast.error('Diga se o valor a mais é juros ou multa.'); return; }
        if (precisaClassificarFalta) { toast.error('Diga se a diferença é desconto ou pagamento parcial.'); return; }
        if (vaiAoCA && !contaFinanceiraCaId) { toast.error('Escolha o banco/caixa de onde saiu o pagamento.'); return; }
        salvandoRef.current = true;
        setSalvando(true);
        try {
            await contasPagarService.baixarParcela(conta.id, parcela.id, {
                dataPagamento,
                valorPago: Math.max(0, principal),
                juros: vJuros,
                multa: vMulta,
                desconto: vDesconto,
                formaPagamento,
                contaFinanceiraCaId: contaFinanceiraCaId || undefined,
                observacao: observacao.trim() || undefined
            });
            toast.success('Baixa registrada!');
            onSuccess();
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao dar baixa');
        } finally {
            salvandoRef.current = false;
            setSalvando(false);
        }
    };

    return (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end md:items-center justify-center md:p-4" onClick={onClose}>
      <div className="bg-white rounded-t-2xl md:rounded-2xl shadow-xl max-w-md w-full max-h-[92vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
                <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
                    <div>
                        <p className="text-xs text-gray-500">Baixar parcela {parcela.numeroParcela}{conta.parcelas?.length ? `/${conta.parcelas.length}` : ''}</p>
                        <h2 className="font-bold text-gray-900">{nomeFornecedor(conta.fornecedor)}{conta.descricao ? ` · ${conta.descricao}` : ''}</h2>
                    </div>
                    <button onClick={onClose} className="p-1.5 text-gray-400 hover:text-gray-600 rounded hover:bg-gray-100"><X className="w-5 h-5" /></button>
                </div>

                {verAnexos && <AbrirAnexos entidadeTipo="CONTA_PAGAR" entidadeId={conta.id} onClose={fecharAnexos} />}
                <div className="p-5 space-y-4">
                    {/* Botão "Ver documento" — aparece somente quando há PDF (caso de uso principal: ver o boleto na hora de pagar) */}
                    {(conta.qtdAnexos > 0 || conta.temPdf) && (
                        <div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-2.5 flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2 text-sm text-amber-900 min-w-0">
                                <FileText className="h-4 w-4 text-amber-600 shrink-0" />
                                <span className="font-medium shrink-0">Documento:</span>
                                <span className="text-amber-700 truncate text-xs">{conta.qtdAnexos > 1 ? `${conta.qtdAnexos} anexos` : (conta.pdfNome || '1 anexo')}</span>
                            </div>
                            <button
                                onClick={() => setVerAnexos(true)}
                                className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] bg-amber-600 hover:bg-amber-700 text-white rounded-md text-xs font-semibold"
                            >
                                Ver documento
                            </button>
                        </div>
                    )}
                    <div className="grid grid-cols-2 gap-3">
                        <div className="rounded-xl border border-gray-200 bg-gray-50 p-3">
                            <p className="text-xs text-gray-500 mb-1">Valor da parcela</p>
                            <p className="font-bold text-base text-gray-900">R$ {fmt(parcela.valor)}</p>
                        </div>
                        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
                            <p className="text-xs text-gray-500 mb-1">Saldo restante</p>
                            <p className="font-bold text-base text-amber-700">R$ {fmt(saldo)}</p>
                        </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">Data do pagamento</label>
              <input type="date" value={dataPagamento} onChange={e => setDataPagamento(e.target.value)} className="w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none" />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">Valor pago</label>
                            <div className="flex items-center border border-gray-300 rounded overflow-hidden focus-within:border-primary focus-within:ring-1 focus-within:ring-primary bg-white">
                                <span className="px-3 py-2 bg-gray-50 border-r border-gray-300 text-sm text-gray-500">R$</span>
                                <input inputMode="decimal" value={valorPago} onChange={e => setValorPago(e.target.value)} className="flex-1 min-w-0 px-3 py-2 text-sm outline-none" />
                            </div>
                            <p className="text-xs text-gray-400 mt-1">Total que saiu do banco.</p>
                        </div>
                    </div>

                    {/* Pagou a MAIS que o saldo → o excedente é juros ou multa? */}
                    {precisaClassificarExcedente && (
                        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3">
                            <p className="text-sm text-amber-900">
                                Você pagou <span className="font-bold">R$ {fmt(excedente)}</span> a mais que o saldo. O que é essa diferença?
                            </p>
                            <div className="flex gap-2 mt-2">
                                <button onClick={() => escolherAcrescimo('juros')} className="flex-1 min-h-[44px] px-4 py-2 bg-white border border-amber-400 text-amber-800 hover:bg-amber-100 rounded-full font-semibold text-sm">Juros</button>
                                <button onClick={() => escolherAcrescimo('multa')} className="flex-1 min-h-[44px] px-4 py-2 bg-white border border-amber-400 text-amber-800 hover:bg-amber-100 rounded-full font-semibold text-sm">Multa</button>
                            </div>
                            <p className="text-xs text-amber-700 mt-2">Precisa dividir entre os dois? Preencha os campos abaixo na mão.</p>
                        </div>
                    )}

                    {/* Pagou a MENOS que o saldo → é desconto (quita) ou pagamento parcial (fica saldo)? */}
                    {precisaClassificarFalta && (
                        <div className="rounded-xl border border-blue-300 bg-blue-50 p-3">
                            <p className="text-sm text-blue-900">
                                Faltam <span className="font-bold">R$ {fmt(falta)}</span> para quitar a parcela. O que é essa diferença?
                            </p>
                            <div className="flex gap-2 mt-2">
                                <button onClick={() => escolherFalta('desconto')} className="flex-1 min-h-[44px] px-4 py-2 bg-white border border-blue-400 text-blue-800 hover:bg-blue-100 rounded-full font-semibold text-sm">Desconto <span className="font-normal">(quita)</span></button>
                                <button onClick={() => escolherFalta('parcial')} className="flex-1 min-h-[44px] px-4 py-2 bg-white border border-blue-400 text-blue-800 hover:bg-blue-100 rounded-full font-semibold text-sm">Pagamento parcial</button>
                            </div>
                        </div>
                    )}

                    <div className="grid grid-cols-3 gap-3">
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">Juros</label>
              <input inputMode="decimal" value={juros} onChange={e => { setJuros(e.target.value); setEscolhaAcrescimo(null); }} placeholder="0,00" className="w-full border border-gray-300 rounded px-3 py-2 text-sm text-right focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none" />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">Multa</label>
              <input inputMode="decimal" value={multa} onChange={e => { setMulta(e.target.value); setEscolhaAcrescimo(null); }} placeholder="0,00" className="w-full border border-gray-300 rounded px-3 py-2 text-sm text-right focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none" />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">Desconto</label>
              <input inputMode="decimal" value={desconto} onChange={e => { setDesconto(e.target.value); setEscolhaFalta(null); }} placeholder="0,00" className="w-full border border-gray-300 rounded px-3 py-2 text-sm text-right focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none" />
                        </div>
                    </div>

                    {/* Resumo: o que essa baixa faz com a parcela */}
                    {total > 0 && !precisaClassificarExcedente && !precisaClassificarFalta && principal >= -0.005 && (
                        <div className="rounded-lg bg-gray-50 border border-gray-200 px-3 py-2 text-xs text-gray-600 space-y-0.5">
                            <div>Abate da parcela: <span className="font-semibold text-gray-900">R$ {fmt(Math.max(0, principal))}</span>{acrescimos > 0 ? <> + acréscimos R$ {fmt(acrescimos)}</> : null}{vDesconto > 0 ? <> + desconto R$ {fmt(vDesconto)}</> : null}</div>
                            <div>
                                {saldoApos > 0.005
                                    ? <>Fica <span className="font-semibold text-blue-700">parcial</span> — saldo restante R$ {fmt(saldoApos)}</>
                                    : <>Parcela fica <span className="font-semibold text-green-700">quitada</span></>}
                            </div>
                        </div>
                    )}

                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                            Banco / caixa {vaiAoCA ? <span className="text-red-500">*</span> : <span className="text-gray-400 font-normal">(opcional)</span>}
                        </label>
                        <SelectBusca value={contaFinanceiraCaId} onChange={e => setContaFinanceiraCaId(e.target.value)} className="w-full">
                            <option value="">{vaiAoCA ? 'Escolha o banco/caixa…' : 'Não informar'}</option>
                            {contasFinanceiras.map(c => <option key={c.id} value={c.id}>{c.nome}{c.padrao ? ' (padrão)' : ''}</option>)}
                        </SelectBusca>
                        <p className="text-xs text-gray-400 mt-1">De onde saiu o dinheiro (aparece no relatório por conta).</p>
                    </div>

                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Forma de pagamento</label>
            <SelectBusca value={formaPagamento} onChange={e => setFormaPagamento(e.target.value)} className="w-full">
                            {FORMAS_PGTO.map(f => <option key={f}>{f}</option>)}
                        </SelectBusca>
                    </div>

                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Observação (opcional)</label>
            <textarea rows={2} value={observacao} onChange={e => setObservacao(e.target.value)} className="w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none" />
                    </div>
                </div>

                <div className="px-5 py-4 border-t border-gray-100 flex gap-3">
                    <button onClick={onClose} className="flex-1 px-4 py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-md font-medium text-sm">Cancelar</button>
                    <button onClick={confirmar} disabled={salvando} className="flex-1 px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-md shadow-sm font-semibold text-sm disabled:opacity-50">
                        {salvando ? 'Salvando…' : 'Confirmar baixa'}
                    </button>
                </div>
            </div>
        </div>
    );
};

// ═══════════════════════════════════════════════════════════
// MODAL QUITAR EM LOTE (várias parcelas — mesma data/forma/banco)
// ═══════════════════════════════════════════════════════════
const BaixaLoteModal = ({ parcelaIds, valorTotal, onClose, onSuccess }) => {
    const [dataPagamento, setDataPagamento] = useState(hojeYMD());
    const [metodoPagamento, setMetodoPagamento] = useState('');
    const [contaFinanceiraCaId, setContaFinanceiraCaId] = useState('');
    const [opcoes, setOpcoes] = useState({ contasFinanceiras: [], metodosPagamento: [] });
    const [carregando, setCarregando] = useState(true);
    const [salvando, setSalvando] = useState(false);
    // Guarda síncrona contra clique duplo — mesmo risco das outras baixas: sem isso, dois
    // cliques rápidos quitariam o lote duas vezes antes do re-render desabilitar o botão.
    const salvandoRef = useRef(false);

    useEffect(() => {
        contasPagarService.opcoesBaixa()
            .then(op => {
                const cf = Array.isArray(op?.contasFinanceiras) ? op.contasFinanceiras : [];
                const mp = Array.isArray(op?.metodosPagamento) ? op.metodosPagamento : [];
                setOpcoes({ contasFinanceiras: cf, metodosPagamento: mp });
                const padrao = cf.find(c => c.padrao) || cf[0];
                if (padrao) setContaFinanceiraCaId(padrao.id);
            })
            .catch(() => toast.error('Não consegui carregar os bancos.'))
            .finally(() => setCarregando(false));
    }, []);

    const confirmar = async () => {
        if (salvandoRef.current) return; // 2º clique no mesmo tique — barrado antes da rede
        if (!metodoPagamento) { toast.error('Escolha a forma de pagamento.'); return; }
        if (!contaFinanceiraCaId) { toast.error('Escolha o banco/caixa.'); return; }
        salvandoRef.current = true;
        setSalvando(true);
        try {
            const r = await contasPagarService.baixarLote({ parcelaIds, dataPagamento, metodoPagamento, contaFinanceiraCaId });
            toast.success(r?.message || 'Parcelas quitadas!');
            onSuccess();
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao quitar as parcelas');
        } finally {
            salvandoRef.current = false;
            setSalvando(false);
        }
    };

    return (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end md:items-center justify-center md:p-4" onClick={onClose}>
            <div className="bg-white rounded-t-2xl md:rounded-2xl shadow-xl max-w-md w-full max-h-[92vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
                <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
                    <div>
                        <p className="text-xs text-gray-500">Quitar em lote</p>
                        <h2 className="font-bold text-gray-900">{parcelaIds.length} parcela(s) · R$ {fmt(valorTotal)}</h2>
                    </div>
                    <button onClick={onClose} className="p-1.5 text-gray-400 hover:text-gray-600 rounded hover:bg-gray-100"><X className="w-5 h-5" /></button>
                </div>

                <div className="p-5 space-y-4">
                    {carregando ? (
                        <div className="flex items-center gap-2 text-sm text-gray-500 py-4"><Loader2 className="h-4 w-4 animate-spin" /> Carregando bancos…</div>
                    ) : (
                        <>
                            <p className="text-sm text-gray-600">
                                Cada parcela é quitada pelo <span className="font-medium">saldo restante</span>, na mesma data, forma e banco.
                            </p>
                            <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">Data do pagamento</label>
                                <input type="date" value={dataPagamento} onChange={e => setDataPagamento(e.target.value)} className="w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none" />
                            </div>
                            <div className="grid grid-cols-1 gap-3">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Forma de pagamento</label>
                                    <SelectBusca value={metodoPagamento} onChange={e => setMetodoPagamento(e.target.value)} className="w-full">
                                        <option value="">Selecionar…</option>
                                        {opcoes.metodosPagamento.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
                                    </SelectBusca>
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Banco / caixa</label>
                                    <SelectBusca value={contaFinanceiraCaId} onChange={e => setContaFinanceiraCaId(e.target.value)} className="w-full">
                                        <option value="">Selecionar…</option>
                                        {opcoes.contasFinanceiras.map(c => <option key={c.id} value={c.id}>{c.nome}{c.padrao ? ' (padrão)' : ''}</option>)}
                                    </SelectBusca>
                                </div>
                            </div>
                        </>
                    )}
                </div>

                <div className="px-5 py-4 border-t border-gray-100 flex gap-3">
                    <button onClick={onClose} className="flex-1 px-4 py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-md font-medium text-sm">Cancelar</button>
                    <button onClick={confirmar} disabled={salvando || carregando} className="flex-1 px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-md shadow-sm font-semibold text-sm disabled:opacity-50">
                        {salvando ? 'Quitando…' : 'Confirmar quitação'}
                    </button>
                </div>
            </div>
        </div>
    );
};

// ═══════════════════════════════════════════════════════════
// MODAL EDITAR PAGAMENTO (corrige data/forma/banco/observação sem estornar)
// ═══════════════════════════════════════════════════════════
const EditarPagamentoModal = ({ conta, parcela, pagamento, onClose, onSuccess }) => {
    // Baixa travada (veio do Conta Azul/DDA/importada, tem baixa lá ou já foi enviada): o backend
    // devolve `baixaTravada`; banco e data não mudam aqui — só forma e observação.
    const veioDoCA = !!pagamento.baixaTravada || !!pagamento.temBaixaCA;
    const dataOriginal = toYMD(pagamento.dataPagamento);
    const [data, setData] = useState(dataOriginal);
    const [forma, setForma] = useState(String(pagamento.formaPagamento || '').toUpperCase());
    const [banco, setBanco] = useState(pagamento.contaFinanceiraCaId || '');
    const [obs, setObs] = useState(pagamento.observacao || '');
    const [opcoes, setOpcoes] = useState({ contasFinanceiras: [], metodosPagamento: [] });
    const [carregando, setCarregando] = useState(true);
    const [salvando, setSalvando] = useState(false);
    const [erro, setErro] = useState('');
    const salvandoRef = useRef(false);

    useEffect(() => {
        let vivo = true;
        contasPagarService.opcoesBaixa()
            .then(op => {
                if (!vivo) return;
                setOpcoes({
                    contasFinanceiras: Array.isArray(op?.contasFinanceiras) ? op.contasFinanceiras : [],
                    metodosPagamento: Array.isArray(op?.metodosPagamento) ? op.metodosPagamento : []
                });
            })
            .catch(() => { if (vivo) setErro('Não consegui carregar os bancos e formas de pagamento.'); })
            .finally(() => { if (vivo) setCarregando(false); });
        return () => { vivo = false; };
    }, []);

    // Banco atual fora da lista carregada: mostra o nome que o servidor mandou (pagamento.banco)
    const bancoForaDaLista = !!banco && !carregando && !opcoes.contasFinanceiras.some(c => String(c.id) === String(banco));
    // Aviso (não bloqueia): data nova em mês anterior ao atual pode mexer em caixa/relatório já fechado.
    const mesAtual = hojeYMD().slice(0, 7);
    const avisoMesAnterior = !veioDoCA && data && data !== dataOriginal && data.slice(0, 7) < mesAtual;

    const salvar = async () => {
        if (salvandoRef.current) return;
        const dados = {};
        if (!veioDoCA) {
            if (!data) { setErro('Informe a data do pagamento.'); return; }
            if (data !== dataOriginal) dados.dataPagamento = data;
            if (banco && banco !== (pagamento.contaFinanceiraCaId || '')) dados.contaFinanceiraCaId = banco;
        }
        if (forma && forma !== String(pagamento.formaPagamento || '').toUpperCase()) dados.formaPagamento = forma;
        if ((obs.trim() || '') !== (pagamento.observacao || '')) dados.observacao = obs.trim();
        if (Object.keys(dados).length === 0) {
            toast('Nada foi alterado.', { icon: 'ℹ️' });
            return;
        }
        salvandoRef.current = true;
        setSalvando(true);
        setErro('');
        try {
            const r = await contasPagarService.editarPagamento(conta.id, parcela.id, pagamento.id, dados);
            if (r?.alterado === false) toast('Nada foi alterado.', { icon: 'ℹ️' });
            else toast.success(r?.message || 'Pagamento atualizado.');
            onSuccess();
        } catch (e) {
            // 409 PAGAMENTO_CONCILIADO / 400: mostra o aviso do servidor, modal segue aberto
            setErro(e.response?.data?.error || 'Não consegui falar com o servidor.');
        } finally {
            salvandoRef.current = false;
            setSalvando(false);
        }
    };

    return (
        <div className="fixed inset-0 bg-black/40 z-[60] flex items-end md:items-center justify-center md:p-4" onClick={onClose}>
            <div className="bg-white rounded-t-2xl md:rounded-2xl shadow-xl max-w-md w-full max-h-[92vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
                <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between sticky top-0 bg-white z-10">
                    <h2 className="font-bold text-gray-900">Editar pagamento</h2>
                    <button onClick={onClose} className="p-2 text-gray-500 hover:text-gray-700 rounded-full hover:bg-gray-100" aria-label="Fechar"><X className="w-5 h-5" /></button>
                </div>
                <div className="p-5 space-y-4">
                    <p className="text-xs text-gray-600">
                        Parcela {parcela.numeroParcela} · pago R$ {fmt(pagamento.valorPago)}. A parcela continua paga — nada é estornado.
                    </p>
                    {veioDoCA && (
                        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                            Esta baixa é antiga (importada) — só dá para mudar a <b>forma de pagamento</b> e a <b>observação</b>.
                        </p>
                    )}
                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Data do pagamento</label>
                        <input
                            type="date"
                            value={data}
                            max={hojeYMD()}
                            disabled={veioDoCA}
                            onChange={e => setData(e.target.value)}
                            className="w-full border border-gray-300 rounded px-3 py-2 text-sm min-h-[44px] focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none disabled:bg-gray-100 disabled:text-gray-500"
                        />
                        {avisoMesAnterior && (
                            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mt-2">
                                Atenção: esta data é de um mês anterior ao atual. Isso muda o mês em que o pagamento aparece nos relatórios e no caixa.
                            </p>
                        )}
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Forma de pagamento</label>
                        <SelectBusca value={forma} onChange={e => setForma(e.target.value)} className="w-full">
                            <option value="">{carregando ? 'Carregando…' : 'Selecionar…'}</option>
                            {opcoes.metodosPagamento.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
                        </SelectBusca>
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Banco / caixa</label>
                        <SelectBusca value={banco} onChange={e => setBanco(e.target.value)} className="w-full" disabled={veioDoCA}>
                            <option value="">{carregando ? 'Carregando…' : 'Selecionar…'}</option>
                            {bancoForaDaLista && <option value={banco}>{pagamento.banco || 'Banco atual'}</option>}
                            {opcoes.contasFinanceiras.map(c => <option key={c.id} value={c.id}>{c.nome}</option>)}
                        </SelectBusca>
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">Observação</label>
                        <textarea
                            rows={2}
                            value={obs}
                            onChange={e => setObs(e.target.value)}
                            className="w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                        />
                    </div>
                    {erro && (
                        <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{erro}</p>
                    )}
                </div>
                <div className="px-5 py-4 border-t border-gray-100 flex gap-3 sticky bottom-0 bg-white">
                    <button onClick={onClose} className="flex-1 px-4 py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm min-h-[44px]">Cancelar</button>
                    <button onClick={salvar} disabled={salvando || carregando} className="flex-1 px-4 py-2 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm min-h-[44px] disabled:opacity-50">
                        {salvando ? 'Salvando…' : 'Salvar'}
                    </button>
                </div>
            </div>
        </div>
    );
};

// ═══════════════════════════════════════════════════════════
// MODAL DETALHES DA CONTA (cancelar / reenviar CA / estornar)
// ═══════════════════════════════════════════════════════════
const DetalheContaModal = ({ conta: contaInicial, podeBaixar, onClose, onEditar, onDuplicar, onBaixar, onChanged, onAnexosMudaram }) => {
    // Anexos mudaram dentro do modal -> recarrega a lista (selo e aviso da baixa); a 1ª carga só fixa a base
    const qtdAnexosRef = useRef(null);
    const aoMudarAnexos = useCallback((l) => {
        if (qtdAnexosRef.current !== null && qtdAnexosRef.current !== l.length) onAnexosMudaram?.();
        qtdAnexosRef.current = l.length;
    }, [onAnexosMudaram]);
    const [executando, setExecutando] = useState(null); // 'cancelar' | 'reenviar' | pagamentoId
    const { hasPermission } = useAuth();
    // Espelha o backend (checkEscrita + checkEditarPagamento)
    const podeEditarPagamento = hasPermission('Pode_Baixar_Contas_Pagar') && hasPermission('Pode_Editar_Pagamento_Pagar');
    const [editandoPag, setEditandoPag] = useState(null); // { parcela, pagamento }
    // Estado local do PDF — atualizado sem recarregar toda a lista
    const [temPdf] = useState(contaInicial.temPdf);
    const [pdfNome] = useState(contaInicial.pdfNome);
    // Objeto conta local (PDF legado ainda espelhado no estado)
    const conta = { ...contaInicial, temPdf, pdfNome };

    // Detalhe completo (nota fiscal + itens/produtos) — carregado sob demanda ao abrir
    const [detalhe, setDetalhe] = useState(null);
    const [carregandoDet, setCarregandoDet] = useState(true);
    useEffect(() => {
        let vivo = true;
        setCarregandoDet(true);
        contasPagarService.detalhe(conta.id)
            .then(d => { if (vivo) setDetalhe(d); })
            .catch(() => { if (vivo) setDetalhe(null); })
            .finally(() => { if (vivo) setCarregandoDet(false); });
        return () => { vivo = false; };
    }, [conta.id]);

    const totalParcelas = (conta.parcelas || []).length;
    const statusEnvio = String(conta.statusEnvioCA || '').toUpperCase();
    const nota = detalhe?.nota;
    const itens = detalhe?.itens || [];

    // Produtos lançados NA PRÓPRIA despesa (não os que vieram de nota fiscal): são estes
    // que voltam do estoque no cancelamento — por isso o aviso do confirm muda.
    const temProdutosManuais = itens.some(i => i.vinculo);

    const cancelarConta = async () => {
        const pergunta = temProdutosManuais
            ? 'Cancelar esta despesa? As parcelas em aberto serão canceladas e os produtos lançados nela VOLTAM do estoque (o custo também é recalculado).'
            : 'Cancelar esta despesa? As parcelas em aberto serão canceladas.';
        if (!window.confirm(pergunta)) return;
        setExecutando('cancelar');
        try {
            const r = await contasPagarService.cancelar(conta.id);
            toast.success(r?.message || 'Despesa cancelada.', { duration: 6000 });
            // `avisos` (⚠️ exige ação) e `infos` (ℹ️ só recado) — nos dois formatos que o
            // backend pode devolver: dentro de `estoque` ou na raiz.
            mostrarAvisosEstoque(r?.estoque, r);
            onChanged();
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao cancelar');
        } finally {
            setExecutando(null);
        }
    };

    const estornar = async (parcela, pagamento) => {
        const msg = 'Estornar este pagamento? A parcela volta a ficar em aberto.';
        if (!window.confirm(msg)) return;
        setExecutando(pagamento.id);
        try {
            await contasPagarService.estornarPagamento(conta.id, parcela.id, pagamento.id);
            toast.success('Pagamento estornado.');
            onChanged();
        } catch (e) {
            toast.error(e.response?.data?.error || 'Erro ao estornar');
        } finally {
            setExecutando(null);
        }
    };

    // Baixa manual estorna direto; baixa vinda do CA/DDA estorna quando tem o vínculo
    // (idBaixaCA) — o backend exclui a baixa lá no CA primeiro e só então estorna aqui.
    const podeEstornarPag = (p) => {
        if (p.estornado) return false;
        const origem = String(p.origem || '').toUpperCase();
        if (origem === 'CA' || origem === 'DDA' || origem === 'CONTA_AZUL') return !!p.temBaixaCA;
        return true;
    };

    return (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end md:items-center justify-center md:p-4" onClick={onClose}>
      <div className="bg-white rounded-t-2xl md:rounded-2xl shadow-xl max-w-lg w-full max-h-[92vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
                <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
                    <div className="min-w-0">
                        <p className="text-xs text-gray-500">Despesa{conta.numeroNota ? ` · Nota ${conta.numeroNota}` : ''}</p>
                        <h2 className="font-bold text-gray-900 truncate">{nomeFornecedor(conta.fornecedor)}</h2>
                    </div>
                    <button onClick={onClose} className="p-1.5 text-gray-400 hover:text-gray-600 rounded hover:bg-gray-100 shrink-0"><X className="w-5 h-5" /></button>
                </div>

                <div className="p-5 space-y-4">
                    <div className="text-sm text-gray-600">
                        {conta.descricao || 'Sem descrição'}
                        {conta.categoria ? <span className="text-gray-500"> · {conta.categoria}</span> : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="text-gray-500">Total:</span>
                        <span className="font-bold text-gray-900">R$ {fmt(conta.valorTotal)}</span>
                        {conta.status === 'CANCELADO' && (
                            <span className="px-2 py-1 text-xs font-semibold rounded-full bg-gray-100 text-gray-700">Cancelado</span>
                        )}
                    </div>
                    {conta.observacoes && (
                        <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 text-xs text-gray-600">
                            <span className="font-semibold text-gray-500">Observação: </span>{conta.observacoes}
                        </div>
                    )}

                    {/* O que é esta despesa — nota fiscal + itens/produtos comprados */}
                    {carregandoDet ? (
                        <div className="flex items-center gap-2 text-sm text-gray-500 py-1">
                            <Loader2 className="h-4 w-4 animate-spin" /> Carregando itens da nota…
                        </div>
                    ) : (nota || itens.length > 0) ? (
                        <div>
                            <div className="flex items-center gap-2 mb-2">
                                <Package className="h-4 w-4 text-blue-600" />
                                <span className="text-xs font-bold uppercase tracking-widest text-gray-600">{nota ? 'Itens da nota' : 'Produtos da despesa'}</span>
                            </div>

                            {nota && (
                                <div className="text-xs text-gray-500 mb-2">
                                    {nota.tipo || 'NF-e'}{nota.numero ? ` ${nota.numero}` : ''}{nota.serie ? ` · série ${nota.serie}` : ''}
                                    {nota.emissao ? ` · emitida ${fmtData(nota.emissao)}` : ''}
                                    {nota.valorTotal != null ? ` · total R$ ${fmt(nota.valorTotal)}` : ''}
                                </div>
                            )}

                            {itens.length > 0 ? (
                                <div className="border border-gray-200 rounded-lg divide-y divide-gray-100 overflow-hidden">
                                    {itens.map((it, idx) => (
                                        <div key={idx} className="p-3">
                                            <div className="flex items-start justify-between gap-3">
                                                <div className="min-w-0">
                                                    <div className="text-sm font-medium text-gray-900">{it.descricao}</div>
                                                    <div className="text-xs text-gray-500 mt-0.5">
                                                        {fmt(it.quantidade)} {it.unidade} × R$ {fmt(it.valorUnitario)}
                                                        {it.codigo ? ` · cód. ${it.codigo}` : ''}
                                                        {it.categoria ? ` · ${it.categoria}` : ''}
                                                    </div>
                                                    {it.produtoVinculado && (
                                                        <div className="text-xs text-green-700 mt-0.5">→ entrou como “{it.produtoVinculado}” no estoque</div>
                                                    )}
                                                    {it.infAdProd && (
                                                        <div className="text-xs text-gray-500 mt-0.5 whitespace-pre-wrap">{it.infAdProd}</div>
                                                    )}
                                                </div>
                                                <div className="text-sm font-semibold text-gray-900 whitespace-nowrap">R$ {fmt(it.valorTotal)}</div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            ) : (
                                <p className="text-xs text-gray-500">Esta nota não tem itens detalhados guardados.</p>
                            )}

                            {nota?.observacoes && (
                                <div className="mt-2 bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800 whitespace-pre-wrap">
                                    <span className="font-semibold">Observações da nota: </span>{nota.observacoes}
                                </div>
                            )}
                        </div>
                    ) : (
                        <p className="text-xs text-gray-500">
                            Despesa lançada manualmente — sem nota fiscal vinculada com itens.
                        </p>
                    )}

                    {/* ── Anexos múltiplos (PDF, fotos, XML) ── */}
                    <div>
                        <div className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-2 flex items-center gap-2">
                            <FileText className="h-3.5 w-3.5 text-gray-400" />Anexos
                        </div>
                        <AnexosEntidade entidadeTipo="CONTA_PAGAR" entidadeId={conta.id} podeEscrever={!!podeBaixar} onMudou={aoMudarAnexos} />
                    </div>

                    {/* Parcelas + pagamentos */}
                    <div>
                        <div className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-2">Parcelas</div>
                        <div className="space-y-2">
                            {(conta.parcelas || []).map(p => (
                                <div key={p.id} className="border border-gray-200 rounded-lg p-3">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div className="text-sm text-gray-700">
                                            <span className="font-medium text-gray-900">Parcela {p.numeroParcela}/{totalParcelas}</span>
                                            <span className="text-gray-500"> · vence {fmtData(p.dataVencimento)}</span>
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <span className="font-semibold text-gray-900 text-sm">R$ {fmt(p.valor)}</span>
                                            <BadgeStatusParcela parcela={p} />
                                            <button
                                                onClick={() => imprimirRecibo(conta, p, totalParcelas)}
                                                title="Imprimir recibo desta parcela (folha A4)"
                                                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-gray-600 border border-gray-300 rounded-full hover:bg-gray-50"
                                            >
                                                <Printer className="h-3 w-3" /> Recibo
                                            </button>
                                        </div>
                                    </div>
                                    {(p.pagamentos || []).filter(pg => !pg.estornado).length > 0 && (
                                        <div className="mt-2 space-y-1.5 border-t border-gray-100 pt-2">
                                            {(p.pagamentos || []).filter(pg => !pg.estornado).map(pg => (
                                                <div key={pg.id} className="flex items-start justify-between text-xs text-gray-600 gap-2">
                                                    <span className="min-w-0">
                                                        Pago R$ {fmt(pg.valorPago)} em {fmtData(pg.dataPagamento)}
                                                        {pg.formaPagamento ? ` · ${labelFormaPgto(pg.formaPagamento)}` : ''}
                                                        {pg.banco ? ` · ${pg.banco}` : ''}
                                                    </span>
                                                    <div className="shrink-0 flex flex-wrap justify-end gap-1.5">
                                                    {podeEditarPagamento && !pg.estornado && conta.status !== 'CANCELADO' && (
                                                        <button
                                                            onClick={() => setEditandoPag({ parcela: p, pagamento: pg })}
                                                            className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[44px] md:min-h-[36px] text-xs text-primaryDark border border-primary rounded-full hover:bg-mint/40"
                                                        >
                                                            <Pencil className="h-3 w-3" /> Editar
                                                        </button>
                                                    )}
                                                    {podeBaixar && podeEstornarPag(pg) && (
                                                        <button
                                                            onClick={() => estornar(p, pg)}
                                                            disabled={executando === pg.id}
                                                            className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[44px] md:min-h-0 text-xs text-amber-700 border border-amber-300 rounded-full hover:bg-amber-50 disabled:opacity-50"
                                                        >
                                                            <Undo2 className="h-3 w-3" /> Estornar
                                                        </button>
                                                    )}
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                    {podeBaixar && conta.status !== 'CANCELADO' && p.status !== 'PAGO' && p.status !== 'CANCELADO' && (
                                        <div className="mt-2">
                                            <button
                                                onClick={() => onBaixar(conta, p)}
                                                className="px-3 py-1.5 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-md font-medium text-xs"
                                            >
                                                Baixar parcela
                                            </button>
                                        </div>
                                    )}
                                </div>
                            ))}
                        </div>
                    </div>
                </div>

                {editandoPag && (
                    <EditarPagamentoModal
                        conta={conta}
                        parcela={editandoPag.parcela}
                        pagamento={editandoPag.pagamento}
                        onClose={() => setEditandoPag(null)}
                        onSuccess={() => { setEditandoPag(null); onChanged(); }}
                    />
                )}

                {podeBaixar && (
                    <div className="px-5 py-4 border-t border-gray-100 flex flex-col md:flex-row gap-2">
                        {conta.status !== 'CANCELADO' && (
                            <button
                                onClick={() => onEditar(conta)}
                className="w-full md:w-auto px-4 py-2 min-h-[44px] md:min-h-0 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-md font-medium text-sm"
                            >
                                Editar
                            </button>
                        )}
                        <button
                            onClick={() => onDuplicar(conta)}
                            title="Criar uma nova despesa já preenchida com os dados desta"
                className="w-full md:w-auto px-4 py-2 min-h-[44px] md:min-h-0 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-md font-medium text-sm inline-flex items-center justify-center gap-1.5"
                        >
                            <Copy className="h-4 w-4" /> Duplicar
                        </button>
                        {conta.status !== 'CANCELADO' && (
                            <button
                                onClick={cancelarConta}
                                disabled={executando === 'cancelar'}
                className="w-full md:w-auto md:ml-auto px-4 py-2 min-h-[44px] md:min-h-0 bg-red-600 hover:bg-red-700 text-white rounded-md font-semibold text-sm disabled:opacity-50"
                            >
                                {executando === 'cancelar' ? 'Cancelando…' : 'Cancelar despesa'}
                            </button>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
};

export default ContasPagarPage;
