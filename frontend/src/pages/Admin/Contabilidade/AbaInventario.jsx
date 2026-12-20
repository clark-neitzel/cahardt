// Contabilidade — aba INVENTÁRIO 31/12 (Bloco H do SPED Fiscal).
// Só leitura: nada é gravado (nem estoque, nem cadastro). O servidor recalcula a cada consulta/exportação.
// Decisão do dono (12/2026): o inventário é o da CONTAGEM FÍSICA lançada no app — NADA a ver com o PCP.
// Por isso a tela SEMPRE manda incluirPcp=0 (caixa escondida em "opções avançadas", nunca persistida).
// O contador é usuário EXTERNO: esta aba só chama /api/contabilidade/* (nenhuma outra rota).
import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
    Loader2, RefreshCw, Download, FileSpreadsheet, Search, AlertTriangle, ChevronDown, ChevronUp, X, Info
} from 'lucide-react';
import api from '../../../services/api';
import MultiSelect from '../../../components/MultiSelect';
import { useFiltrosSalvos } from '../../../hooks/useFiltrosSalvos';
import { chaveBusca } from '../../../utils/cidade';
import { baixarArquivoApi, fmtVal } from './comum';

const DATA_PADRAO = '2026-12-31';
const POR_PAGINA = 50;
const ENDPOINT = '/contabilidade/inventario-bloco-h';

// Selo curto de cada pendência (o texto completo vem do servidor em `pendencias[].rotulo`)
const SELO = {
    SEM_CUSTO: 'Sem custo',
    SEM_NCM: 'Sem NCM',
    SALDO_NEGATIVO: 'Saldo negativo',
    UNIDADE_FORA_PADRAO: 'UN fora do padrão',
    INATIVO_COM_SALDO: 'Inativo',
    PCP_SEM_PRODUTO: 'PCP',
    HISTORICO_NAO_FECHA: 'Histórico não fecha',
    SEM_MOVIMENTACAO: 'Sem movimentação',
    AJUSTE_POSTERIOR: 'Ajuste depois da data',
    PCP_SALDO_PRESO: 'PCP: saldo preso',
    PCP_DIVERGE_PRODUTO: 'PCP: difere do produto',
};
const CLASSE_SEVERIDADE = {
    vermelha: 'bg-red-100 text-red-700',
    amarela: 'bg-amber-100 text-amber-700',
    informativa: 'bg-gray-100 text-gray-700',
};
const TITULO_SEVERIDADE = { vermelha: 'Vermelhas — resolver antes de mandar', amarela: 'Amarelas — conferir', informativa: 'Informativas' };
const FONTE_CUSTO = {
    FICHA: 'ficha técnica', FICHA_REF: 'ficha de referência', COMPRA: 'custo de compra',
    CA: 'custo do cadastro', PCP: 'custo do PCP', SEM_CUSTO: 'sem custo',
};

const fmtQtd = (v) => (v == null ? '—' : Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 3 }));
const fmtUnit = (v) => (v == null ? '—' : Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 4 }));
const fmtDataBr = (ymd) => (/^\d{4}-\d{2}-\d{2}$/.test(String(ymd || '')) ? ymd.split('-').reverse().join('/') : '');
const fmtGerado = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }) : '');
const plural = (n, s, p) => `${n} ${n === 1 ? s : p}`;

// Erro de uma rota que devolve arquivo (blob): a mensagem do servidor vem dentro do blob
async function mensagemDeErro(e, padrao) {
    const d = e?.response?.data;
    try {
        if (d && typeof Blob !== 'undefined' && d instanceof Blob) {
            const j = JSON.parse(await d.text());
            if (j?.error) return j.error;
        } else if (d?.error) return d.error;
    } catch { /* cai no padrão */ }
    return padrao;
}

function Selos({ flags, severidades }) {
    if (!flags?.length) return null;
    return (
        <div className="flex flex-wrap gap-1">
            {flags.map((f) => (
                <span key={f} className={`px-2 py-0.5 text-[11px] font-semibold rounded-full whitespace-nowrap ${CLASSE_SEVERIDADE[severidades[f]] || CLASSE_SEVERIDADE.informativa}`}>
                    {SELO[f] || f}
                </span>
            ))}
        </div>
    );
}

export default function AbaInventario() {
    // ── Controles ──
    const [data, setData] = useState(DATA_PADRAO);              // data do inventário: NÃO persiste
    const [contagemAte, setContagemAte] = useState('');         // opcional, avançado: NÃO persiste
    const [incluirPcp, setIncluirPcp] = useState(false);        // avançado: NÃO persiste (padrão sempre desmarcado)
    const [avancado, setAvancado] = useState(false);
    // Só a seleção de categorias persiste. null = "usar o padrão do servidor"
    const [filtros, setFiltros] = useFiltrosSalvos('contabilidade-inventario', { categorias: null });

    // ── Resultado ──
    const [dadosApi, setDados] = useState(null);
    // Data apagada: some tudo (tabela, KPIs, pendências) em vez de mostrar o resultado da data anterior
    const dados = data ? dadosApi : null;
    const [loading, setLoading] = useState(false);
    const [erro, setErro] = useState('');
    const reqRef = useRef(0);
    const vooRef = useRef(null); // consulta em andamento ({ chave, meu }): evita pedir de novo a MESMA consulta (ex.: efeito rodando 2× em dev)

    // ── Tela ──
    const [busca, setBusca] = useState('');                     // busca livre: NÃO persiste
    const [pendSel, setPendSel] = useState(null);               // tipo de pendência filtrando a tabela
    const [qtdVisivel, setQtdVisivel] = useState(POR_PAGINA);
    const [baixando, setBaixando] = useState('');
    const [confirmar, setConfirmar] = useState('');             // formato aguardando o "baixar mesmo assim"
    const [erroExport, setErroExport] = useState('');
    const avisoRef = useRef(null);

    // ── Parâmetros da CONSULTA (o que de fato vai ao servidor) ──
    // Digitar o ano no campo de data gera datas intermediárias válidas (0002-12-31, 0020-12-31…) e cada uma
    // dispararia o cálculo completo no servidor. Por isso a consulta só acompanha o que foi digitado quando a data
    // é plausível (ano 2000–2100) e depois de uma pausa: 350 ms quando mexeu numa data (digitação segmento a
    // segmento: dia, mês, ano) e 60 ms nos demais (junta a leitura da seleção salva de categorias numa consulta só).
    // Data vazia limpa na hora.
    const anoPlausivel = (d) => !d || (/^\d{4,}-/.test(d) && Number(d.split('-')[0]) >= 2000 && Number(d.split('-')[0]) <= 2100);
    const [consulta, setConsulta] = useState(() => ({ data: DATA_PADRAO, contagemAte: '', incluirPcp: false, categorias: filtros.categorias }));
    useEffect(() => {
        if (!anoPlausivel(data) || !anoPlausivel(contagemAte)) return undefined; // ainda digitando o ano
        const t = setTimeout(() => setConsulta((c) => (
            c.data === data && c.contagemAte === contagemAte && c.incluirPcp === incluirPcp && c.categorias === filtros.categorias
                ? c : { data, contagemAte, incluirPcp, categorias: filtros.categorias }
        )), !data ? 0 : (consulta.data !== data || consulta.contagemAte !== contagemAte) ? 350 : 60);
        return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [data, contagemAte, incluirPcp, filtros.categorias]);
    const sincronizado = consulta.data === data && consulta.contagemAte === contagemAte
        && consulta.incluirPcp === incluirPcp && consulta.categorias === filtros.categorias;

    const erroContagem = consulta.contagemAte && consulta.data && consulta.contagemAte < consulta.data
        ? 'A data limite da contagem não pode ser anterior à data do inventário.' : '';

    const paramsBase = useMemo(() => {
        const p = { data: consulta.data, incluirPcp: consulta.incluirPcp ? 1 : 0 };
        if (Array.isArray(consulta.categorias)) p.categorias = consulta.categorias.join(',');
        if (consulta.contagemAte) p.contagemAte = consulta.contagemAte;
        return p;
    }, [consulta]);

    const buscar = useCallback(async (forcar = false) => {
        if (!consulta.data) { reqRef.current++; vooRef.current = null; setLoading(false); setErro(''); return; } // descarta resposta em andamento
        if (erroContagem) { // período inválido: descarta a resposta em andamento e não deixa dado antigo na tela
            reqRef.current++; vooRef.current = null; setLoading(false); setErro(''); setDados(null); return;
        }
        const chave = JSON.stringify(paramsBase);
        if (!forcar && vooRef.current?.chave === chave) return; // mesma consulta já a caminho
        const meu = ++reqRef.current;
        vooRef.current = { chave, meu };
        setLoading(true); setErro('');
        try {
            const resp = await api.get(ENDPOINT, { params: paramsBase });
            if (meu !== reqRef.current) return; // resposta velha (o usuário já mudou o filtro)
            setDados(resp.data);
        } catch (e) {
            if (meu !== reqRef.current) return;
            setDados(null); // falhou: não deixa KPIs/tabela da consulta anterior parecendo atuais
            setErro(e.response?.data?.error || 'Não deu para gerar o inventário — tente de novo.');
        } finally {
            if (meu === reqRef.current) setLoading(false);
            if (vooRef.current?.meu === meu) vooRef.current = null;
        }
    }, [paramsBase, consulta.data, erroContagem]);

    useEffect(() => { buscar(); }, [buscar]);
    useEffect(() => { setQtdVisivel(POR_PAGINA); }, [dados, busca, pendSel]);
    useEffect(() => { setConfirmar(''); }, [paramsBase]);
    // No celular o aviso abre abaixo da dobra: traz para a vista
    useEffect(() => { if (confirmar) avisoRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [confirmar]);

    // ── Derivados ──
    const mostraPcp = incluirPcp;
    const pendencias = useMemo(() => (dados?.pendencias || []).filter((p) => mostraPcp || !p.tipo.startsWith('PCP_')), [dados, mostraPcp]);
    const linhas = useMemo(() => (dados?.linhas || []).filter((l) => mostraPcp || l.origem !== 'PCP'), [dados, mostraPcp]);
    const severidades = useMemo(() => Object.fromEntries(pendencias.map((p) => [p.tipo, p.severidade])), [pendencias]);
    const tipoSelValido = pendSel && pendencias.some((p) => p.tipo === pendSel) ? pendSel : null;

    const vermelhasItens = useMemo(() => {
        const s = new Set();
        pendencias.filter((p) => p.severidade === 'vermelha').forEach((p) => p.chaves.forEach((c) => s.add(c)));
        return s.size;
    }, [pendencias]);

    const detalhePorChave = useMemo(() => {
        const p = pendencias.find((x) => x.tipo === tipoSelValido);
        return new Map((p?.itens || []).filter((i) => i.detalhe).map((i) => [i.chave, i.detalhe]));
    }, [pendencias, tipoSelValido]);

    const linhasFiltradas = useMemo(() => {
        let arr = linhas;
        if (tipoSelValido) {
            const chaves = new Set(pendencias.find((p) => p.tipo === tipoSelValido)?.chaves || []);
            arr = arr.filter((l) => chaves.has(l.chave));
        }
        const q = chaveBusca(busca);
        if (q) arr = arr.filter((l) => chaveBusca(`${l.codigo || ''} ${l.produto || ''} ${l.ncm || ''} ${l.categoria || ''}`).includes(q));
        return arr;
    }, [linhas, pendencias, tipoSelValido, busca]);

    const categorias = dados?.categorias?.disponiveis || [];
    const marcadas = Array.isArray(filtros.categorias) ? filtros.categorias : (dados?.categorias?.selecionadas || []);
    const opcoesCat = useMemo(() => categorias.map((c) => ({ nome: c.nome, itensComSaldo: c.itensComSaldo })), [categorias]);
    const resumo = dados?.resumo;

    const motivoFora = (l) => {
        if (l.noArquivo) return '';
        if (l.origem === 'PCP') return 'Só informativo do PCP — não entra no arquivo';
        if (Number(l.quantidade) < 0) return 'Saldo negativo na data — fica fora do arquivo';
        return 'Não entra no arquivo';
    };

    // ── Exportação ──
    const baixar = async (formato) => {
        setConfirmar(''); setErroExport(''); setBaixando(formato);
        try {
            await baixarArquivoApi(`${ENDPOINT}/exportar`, { ...paramsBase, formato }, `inventario-bloco-h-${consulta.data}.${formato}`);
        } catch (e) {
            setErroExport(await mensagemDeErro(e, 'Não deu para gerar o arquivo — tente de novo.'));
        } finally { setBaixando(''); }
    };
    const pedirExportar = (formato) => {
        if (vermelhasItens > 0) { setConfirmar(formato); return; }
        baixar(formato);
    };

    const podeExportar = !!dados && sincronizado && !loading && !erro && !erroContagem && !baixando;
    const nenhumaCategoria = Array.isArray(filtros.categorias) && filtros.categorias.length === 0;
    const semItens = !!dados && !erro && linhas.filter((l) => l.noArquivo).length === 0;

    return (
        <div className="space-y-4">
            {/* Orientação */}
            <div className="bg-mint/40 border border-mint rounded-xl p-3 md:p-4 text-sm text-gray-700 flex gap-3">
                <Info className="h-4 w-4 text-primaryDark flex-shrink-0 mt-0.5" />
                <div className="space-y-1">
                    <p>O saldo vem do <strong>estoque do sistema na data escolhida</strong>. Para o inventário sair certo, lance a
                        <strong> contagem física no Inventário do app</strong> antes de gerar o arquivo.</p>
                    <p className="text-xs text-gray-600">
                        O preço unitário é o custo <strong>vigente no momento em que o arquivo é gerado</strong>
                        {dados?.geradoEm ? <> (gerado em {fmtGerado(dados.geradoEm)})</> : null}. Esta tela só consulta: não altera estoque nem cadastro.
                    </p>
                </div>
            </div>

            {/* Controles */}
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm">
                <div className="flex items-center gap-2 px-5 py-3.5 border-b border-gray-100">
                    <span className="text-xs font-bold uppercase tracking-widest text-gray-600">Inventário</span>
                    <button onClick={() => buscar(true)} title="Atualizar" aria-label="Atualizar"
                        className="ml-auto p-2 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100 min-h-[44px] min-w-[44px] flex items-center justify-center">
                        <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                    </button>
                </div>
                <div className="p-4 md:p-5 space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">Data do inventário</label>
                            <input type="date" value={data} onChange={(e) => setData(e.target.value)}
                                className="w-full border border-gray-300 rounded px-3 py-2 text-sm min-h-[44px] md:min-h-[38px] focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none" />
                        </div>
                        <div className="md:col-span-2">
                            <label className="block text-sm font-medium text-gray-700 mb-1">Categorias que entram</label>
                            <MultiSelect
                                variante="filtro" searchable
                                options={opcoesCat} valueKey="nome" labelKey="nome" countKey="itensComSaldo"
                                selected={marcadas}
                                onChange={(v) => setFiltros({ ...filtros, categorias: v })}
                                placeholder={dados ? 'Nenhuma categoria marcada' : !data ? 'Escolha a data primeiro' : (erro || erroContagem) ? 'Categorias indisponíveis agora' : 'Carregando categorias…'}
                                marcadaNoun="marcada" placeholderBusca="Buscar categoria…"
                            />
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5">
                                <span className="text-xs text-gray-500">O número ao lado é a quantidade de itens com saldo.</span>
                                {Array.isArray(filtros.categorias) && (
                                    <button type="button" onClick={() => setFiltros({ ...filtros, categorias: null })}
                                        className="text-xs font-semibold text-primary hover:text-primaryDark min-h-[44px] md:min-h-[32px] inline-flex items-center">
                                        Voltar ao padrão
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>

                    {categorias.length > 0 && (
                        <details className="text-sm">
                            <summary className="cursor-pointer list-none text-xs font-semibold text-gray-600 hover:text-gray-900 min-h-[36px] flex items-center gap-1">
                                <ChevronDown className="h-3.5 w-3.5" /> Ver quanto vale cada categoria
                            </summary>
                            <ul className="mt-2 divide-y divide-gray-100 border border-gray-100 rounded-lg">
                                {categorias.map((c) => (
                                    <li key={c.nome} className={`px-3 py-2 flex items-center gap-2 ${c.selecionada ? '' : 'text-gray-500'}`}>
                                        <span className={`w-2 h-2 rounded-full flex-shrink-0 ${c.selecionada ? 'bg-primary' : 'bg-gray-300'}`} />
                                        <span className="flex-1 min-w-0 truncate">{c.nome}</span>
                                        <span className="text-xs text-gray-500 whitespace-nowrap">{plural(c.itensComSaldo, 'item', 'itens')}</span>
                                        <span className="text-xs font-semibold whitespace-nowrap w-24 text-right">{fmtVal(c.valor)}</span>
                                    </li>
                                ))}
                            </ul>
                        </details>
                    )}

                    {/* Opções avançadas */}
                    <div>
                        <button type="button" onClick={() => setAvancado((v) => !v)}
                            className="text-xs font-semibold text-gray-600 hover:text-gray-900 inline-flex items-center gap-1 min-h-[44px] md:min-h-[36px]">
                            {avancado ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />} Opções avançadas
                        </button>
                        {avancado && (
                            <div className="mt-2 border border-gray-200 rounded-lg p-3 md:p-4 space-y-4 bg-gray-50">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-1">Contagem lançada até (opcional)</label>
                                    <div className="flex items-center gap-2">
                                        <input type="date" value={contagemAte} onChange={(e) => setContagemAte(e.target.value)}
                                            className="w-full md:w-56 border border-gray-300 rounded px-3 py-2 text-sm min-h-[44px] md:min-h-[38px] bg-white focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none" />
                                        {contagemAte && (
                                            <button type="button" onClick={() => setContagemAte('')} aria-label="Limpar data"
                                                className="p-2 text-gray-500 hover:text-gray-700 rounded-full hover:bg-gray-100 min-h-[44px] min-w-[44px] flex items-center justify-center">
                                                <X className="h-4 w-4" />
                                            </button>
                                        )}
                                    </div>
                                    <p className="text-xs text-gray-500 mt-1">
                                        Use só se a contagem física de {fmtDataBr(data) || '31/12'} foi digitada no sistema <strong>depois</strong> dessa data.
                                        Informe até que dia ela foi lançada: o valor contado passa a valer como saldo da data do inventário.
                                    </p>
                                    {erroContagem && <p className="text-xs font-semibold text-red-700 mt-1">{erroContagem}</p>}
                                </div>
                                <label className="flex items-start gap-3 cursor-pointer min-h-[44px]">
                                    <input type="checkbox" checked={incluirPcp} onChange={(e) => setIncluirPcp(e.target.checked)}
                                        className="h-4 w-4 mt-0.5 rounded border-gray-300 text-primary focus:ring-primary flex-shrink-0" />
                                    <span>
                                        <span className="block text-sm font-medium text-gray-700">Incluir itens do PCP que não têm produto no cadastro</span>
                                        <span className="block text-xs text-gray-500">
                                            Normalmente deixe desmarcado: o inventário é o da contagem física, sem relação com o PCP.
                                            {incluirPcp && resumo?.pcp && resumo.pcp.calculado !== false && ` Há ${plural(resumo.pcp.itens, 'item', 'itens')} do PCP com saldo (${fmtVal(resumo.pcp.valor)}).`}
                                        </span>
                                    </span>
                                </label>
                            </div>
                        )}
                    </div>

                    {/* Exportar */}
                    <div className="flex flex-col sm:flex-row gap-2">
                        <button onClick={() => pedirExportar('xlsx')} disabled={!podeExportar}
                            className="px-5 py-2.5 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-50 min-h-[44px]">
                            {baixando === 'xlsx' ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileSpreadsheet className="h-4 w-4" />} Exportar Excel
                        </button>
                        <button onClick={() => pedirExportar('csv')} disabled={!podeExportar}
                            className="px-5 py-2.5 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-sm inline-flex items-center justify-center gap-2 disabled:opacity-50 min-h-[44px]">
                            {baixando === 'csv' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Exportar CSV
                        </button>
                    </div>
                    <p className="text-xs text-gray-600">
                        Para enviar à contabilidade ou abrir no Excel, use o <strong>Excel</strong>. O CSV é para importação por sistema (aberto direto no Excel, ele perde os zeros à esquerda de código e NCM).
                    </p>
                    {confirmar && (
                        <div ref={avisoRef} className="bg-amber-100 text-amber-800 rounded-xl p-3 text-sm space-y-2">
                            <div className="flex gap-2 items-start">
                                <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5" />
                                <span>Ainda há <strong>{plural(vermelhasItens, 'item com pendência vermelha', 'itens com pendência vermelha')}</strong> (sem custo, sem NCM ou com saldo negativo).
                                    Dá para baixar assim mesmo — o arquivo sai com o que está cadastrado hoje.</span>
                            </div>
                            <div className="flex flex-wrap gap-2">
                                <button onClick={() => baixar(confirmar)}
                                    className="px-4 py-2 bg-primary hover:bg-primaryDark text-white rounded-full font-semibold text-sm min-h-[44px]">Baixar mesmo assim</button>
                                <button onClick={() => setConfirmar('')}
                                    className="px-4 py-2 bg-white border border-gray-300 text-gray-700 rounded-full font-medium text-sm min-h-[44px]">Cancelar</button>
                            </div>
                        </div>
                    )}
                    {erroExport && <div className="bg-red-100 text-red-700 rounded-xl p-3 text-sm font-medium">{erroExport}</div>}
                </div>
            </div>

            {!data && (
                <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-8 text-center text-sm text-gray-600">
                    Escolha a data do inventário para ver os itens e exportar o arquivo.
                </div>
            )}

            {/* Erro */}
            {erro && (
                <div className="bg-red-100 text-red-700 rounded-xl p-3 text-sm font-medium flex flex-wrap items-center gap-2">
                    <span className="flex-1 min-w-0">{erro}</span>
                    <button onClick={() => buscar(true)} className="px-4 py-2 bg-white border border-red-300 text-red-700 rounded-full text-sm font-semibold min-h-[44px]">Tentar de novo</button>
                </div>
            )}

            {/* Carregando pela primeira vez */}
            {!dados && loading && !erro && (
                <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-8 flex items-center justify-center gap-2 text-sm text-gray-500">
                    <Loader2 className="h-4 w-4 animate-spin" /> Calculando o estoque na data…
                </div>
            )}

            {dados && (
                <div className={`space-y-4 ${loading ? 'opacity-60 transition-opacity' : ''}`}>
                    {/* Avisos do servidor */}
                    {(dados.avisos || []).length > 0 && (
                        <div className="space-y-2">
                            {dados.avisos.map((a) => (
                                <div key={a.codigo} className={`rounded-xl p-3 text-sm flex gap-2 items-start ${a.codigo === 'DATA_FUTURA' ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-700'}`}>
                                    {a.codigo === 'DATA_FUTURA' ? <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5" /> : <Info className="h-4 w-4 flex-shrink-0 mt-0.5" />}
                                    <span>{a.mensagem}</span>
                                </div>
                            ))}
                        </div>
                    )}
                    {nenhumaCategoria && (
                        <div className="bg-amber-100 text-amber-800 rounded-xl p-3 text-sm flex gap-2 items-start">
                            <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5" />
                            <span>Nenhuma categoria marcada: só entram os produtos cadastrados como revenda. Marque as categorias acima ou clique em “Voltar ao padrão”.</span>
                        </div>
                    )}

                    {/* KPIs */}
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-2 md:gap-3">
                        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-3 md:p-4">
                            <div className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Itens no arquivo</div>
                            <div className="text-lg md:text-xl font-bold text-gray-900">{resumo ? resumo.linhas : '—'}</div>
                        </div>
                        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-3 md:p-4">
                            <div className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Valor total</div>
                            <div className="text-lg md:text-xl font-bold text-primaryDark truncate">{resumo ? fmtVal(resumo.valorTotal) : '—'}</div>
                        </div>
                        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-3 md:p-4">
                            <div className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Pendências vermelhas</div>
                            <div className={`text-lg md:text-xl font-bold ${vermelhasItens > 0 ? 'text-red-700' : 'text-gray-900'}`}>{vermelhasItens}</div>
                            <div className="text-[11px] text-gray-500">{vermelhasItens === 1 ? 'item' : 'itens'}</div>
                        </div>
                        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-3 md:p-4">
                            <div className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Ficam de fora</div>
                            <div className="text-lg md:text-xl font-bold text-gray-900">{resumo?.foraDoArquivo ? plural(resumo.foraDoArquivo.itens, 'item', 'itens') : '—'}</div>
                            <div className="text-[11px] text-gray-500 break-words">{resumo?.foraDoArquivo ? `${fmtVal(resumo.foraDoArquivo.valor)} · categorias não marcadas` : ''}</div>
                        </div>
                    </div>

                    {/* Pendências */}
                    <div className="bg-white rounded-xl border border-gray-200 shadow-sm">
                        <div className="flex items-center gap-2 px-5 py-3.5 border-b border-gray-100 flex-wrap">
                            <AlertTriangle className="h-4 w-4 text-amber-600" />
                            <span className="text-xs font-bold uppercase tracking-widest text-gray-600">Pendências</span>
                            {tipoSelValido && (
                                <button onClick={() => setPendSel(null)}
                                    className="ml-auto px-3 py-1.5 rounded-full text-xs font-semibold bg-white border border-gray-300 text-gray-700 inline-flex items-center gap-1 min-h-[44px] md:min-h-[36px]">
                                    <X className="h-3.5 w-3.5" /> Limpar filtro
                                </button>
                            )}
                        </div>
                        <div className="p-4 md:p-5">
                            {pendencias.length === 0 ? (
                                <p className="text-sm text-gray-600">Nenhuma pendência nos itens listados.</p>
                            ) : (
                                <div className="space-y-4">
                                    {['vermelha', 'amarela', 'informativa'].map((sev) => {
                                        const lista = pendencias.filter((p) => p.severidade === sev);
                                        if (!lista.length) return null;
                                        return (
                                            <div key={sev}>
                                                <div className="text-[11px] font-extrabold uppercase tracking-wider text-gray-500 mb-1.5">{TITULO_SEVERIDADE[sev]}</div>
                                                <div className="flex flex-col gap-1.5">
                                                    {lista.map((p) => {
                                                        const ativa = tipoSelValido === p.tipo;
                                                        return (
                                                            <button key={p.tipo} type="button" onClick={() => setPendSel(ativa ? null : p.tipo)}
                                                                aria-pressed={ativa}
                                                                className={`w-full text-left flex items-center gap-2 rounded-lg border px-3 py-2 min-h-[44px] text-sm ${ativa ? 'border-primary bg-mint/40' : 'border-gray-200 hover:bg-gray-50'}`}>
                                                                <span className={`px-2 py-0.5 text-xs font-semibold rounded-full flex-shrink-0 ${CLASSE_SEVERIDADE[sev]}`}>{p.chaves.length}</span>
                                                                <span className="flex-1 min-w-0 text-gray-800">{p.rotulo}</span>
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Itens */}
                    <div className="bg-white rounded-xl border border-gray-200 shadow-sm">
                        <div className="flex items-center gap-2 px-5 py-3.5 border-b border-gray-100 flex-wrap">
                            <span className="text-xs font-bold uppercase tracking-widest text-gray-600">Itens do inventário de {fmtDataBr(dados.data)}</span>
                            <span className="text-xs text-gray-500">
                                {linhasFiltradas.length !== linhas.length ? `${linhasFiltradas.length} de ${linhas.length}` : plural(linhas.length, 'linha', 'linhas')}
                            </span>
                        </div>
                        <div className="p-3 md:p-4 border-b border-gray-100">
                            <div className="relative md:w-80">
                                <Search className="h-4 w-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
                                <input type="text" value={busca} onChange={(e) => setBusca(e.target.value)} placeholder="Buscar código, produto, NCM…"
                                    className="w-full border border-gray-300 rounded-full pl-9 pr-3 py-2 text-sm min-h-[44px] md:min-h-[38px] focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none" />
                            </div>
                        </div>

                        {linhasFiltradas.length === 0 ? (
                            <div className="p-8 text-center text-sm text-gray-500">
                                {semItens && linhas.length === 0
                                    ? 'Nenhum item com saldo nas categorias marcadas nessa data.'
                                    : 'Nenhum item encontrado com esse filtro.'}
                            </div>
                        ) : (
                            <>
                                {/* Mobile: cards */}
                                <div className="md:hidden space-y-3 p-3">
                                    {linhasFiltradas.slice(0, qtdVisivel).map((l) => (
                                        <div key={l.chave} className={`bg-white rounded-xl border border-gray-200 shadow-sm p-4 ${l.noArquivo ? '' : 'opacity-60'}`}>
                                            <div className="flex items-start justify-between gap-2">
                                                <div className="min-w-0">
                                                    <div className="text-xs font-semibold text-gray-500">{l.codigo || 'sem código'}</div>
                                                    <div className="font-semibold text-gray-900 break-words">{l.produto}</div>
                                                    <div className="text-xs text-gray-500">{l.categoria}</div>
                                                </div>
                                                <div className="text-right flex-shrink-0">
                                                    <div className="text-sm font-bold text-gray-900">{fmtVal(l.total)}</div>
                                                </div>
                                            </div>
                                            <div className="grid grid-cols-2 gap-x-3 gap-y-1 mt-2 text-sm text-gray-600">
                                                <div><span className="text-xs text-gray-500">Estoque</span><br />{fmtQtd(l.quantidade)} {l.unidade || ''}</div>
                                                <div><span className="text-xs text-gray-500">Preço unitário</span><br />{fmtUnit(l.custoUnitario)}
                                                    {l.fonteCusto && <span className="block text-[11px] text-gray-500">{FONTE_CUSTO[l.fonteCusto] || l.fonteCusto}</span>}</div>
                                                <div className="col-span-2"><span className="text-xs text-gray-500">NCM</span> {l.ncm || '—'}</div>
                                            </div>
                                            {l.flags?.length > 0 && <div className="mt-2"><Selos flags={l.flags} severidades={severidades} /></div>}
                                            {detalhePorChave.get(l.chave) && <div className="mt-1 text-xs text-gray-600">Detalhe: {detalhePorChave.get(l.chave)}</div>}
                                            {!l.noArquivo && <div className="mt-1 text-xs font-semibold text-gray-600">{motivoFora(l)}</div>}
                                        </div>
                                    ))}
                                </div>

                                {/* Desktop: tabela */}
                                <div className="hidden md:block overflow-x-auto">
                                    <table className="min-w-full divide-y divide-gray-200">
                                        <thead className="bg-gray-50">
                                            <tr>
                                                {['Código', 'Produto', 'Estoque', 'UN', 'Preço unitário', 'Total', 'NCM'].map((c, i) => (
                                                    <th key={c} className={`px-3 py-3 text-xs font-semibold text-gray-500 uppercase tracking-wide ${[2, 4, 5].includes(i) ? 'text-right' : 'text-left'}`}>{c}</th>
                                                ))}
                                                <th className="hidden lg:table-cell px-3 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Categoria</th>
                                                <th className="px-3 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">Pendências</th>
                                            </tr>
                                        </thead>
                                        <tbody className="bg-white divide-y divide-gray-200 text-sm">
                                            {linhasFiltradas.slice(0, qtdVisivel).map((l) => (
                                                <tr key={l.chave} className={`hover:bg-gray-50 ${l.noArquivo ? '' : 'opacity-60'}`}>
                                                    <td className="px-3 py-2.5 text-gray-900 whitespace-nowrap">{l.codigo || '—'}</td>
                                                    <td className="px-3 py-2.5 text-gray-900 min-w-[200px]">
                                                        {l.produto}
                                                        <div className="lg:hidden text-xs text-gray-500">{l.categoria}</div>
                                                        {detalhePorChave.get(l.chave) && <div className="text-xs text-gray-600">Detalhe: {detalhePorChave.get(l.chave)}</div>}
                                                        {!l.noArquivo && <div className="text-xs font-semibold text-gray-600">{motivoFora(l)}</div>}
                                                    </td>
                                                    <td className="px-3 py-2.5 text-right whitespace-nowrap">{fmtQtd(l.quantidade)}</td>
                                                    <td className="px-3 py-2.5 whitespace-nowrap">{l.unidade || '—'}</td>
                                                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                                                        {fmtUnit(l.custoUnitario)}
                                                        {l.fonteCusto && <div className="text-[11px] text-gray-500">{FONTE_CUSTO[l.fonteCusto] || l.fonteCusto}</div>}
                                                    </td>
                                                    <td className="px-3 py-2.5 text-right font-semibold whitespace-nowrap">{fmtVal(l.total)}</td>
                                                    <td className="px-3 py-2.5 whitespace-nowrap">{l.ncm || '—'}</td>
                                                    <td className="hidden lg:table-cell px-3 py-2.5 text-gray-600">{l.categoria}</td>
                                                    <td className="px-3 py-2.5"><Selos flags={l.flags} severidades={severidades} /></td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>

                                {linhasFiltradas.length > qtdVisivel && (
                                    <div className="p-3 border-t border-gray-100 text-center">
                                        <button onClick={() => setQtdVisivel((q) => q + POR_PAGINA)}
                                            className="px-5 py-2.5 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-sm min-h-[44px]">
                                            Carregar mais ({linhasFiltradas.length - qtdVisivel} restantes)
                                        </button>
                                    </div>
                                )}
                            </>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
