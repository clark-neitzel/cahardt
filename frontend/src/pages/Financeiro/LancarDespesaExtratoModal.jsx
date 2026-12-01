import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, Loader2, Check, AlertTriangle } from 'lucide-react';
import toast from 'react-hot-toast';
import conciliacaoService from '../../services/conciliacaoBancariaService';
import { useAuth } from '../../contexts/AuthContext';
import SelectBusca from '../../components/SelectBusca';
import CampoNumero from '../../components/CampoNumero';
import ComprovanteLink from './ComprovanteLink';
import { nomeSugeridoDaLinha } from '../../utils/nomeSugeridoExtrato';
import { formatarDoc, mascaraDoc, normalizarDoc, validarDoc } from '../../utils/documento';

/**
 * Lançar a despesa que faltava, direto da linha do extrato — e já conciliar (E6).
 *
 * O dinheiro já saiu do banco: a despesa nasce PAGA (data, valor e banco vêm da linha) e a linha
 * fica Conciliada na mesma operação. Por isso categoria e competência são obrigatórias aqui.
 *
 * Regras de tela (reclamações do dono): botão principal no TOPO (nunca coberto nem fora da tela),
 * só o corpo rola (sem barra de rolagem dupla), clicar fora NÃO fecha nem perde o que foi digitado,
 * erro de servidor não limpa o formulário, Enter envia, clique repetido não envia duas vezes.
 */

const fmt = (v) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtData = (ymd) => (ymd ? `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}` : '');
const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

const mesDe = (ymd) => String(ymd || '').slice(0, 7); // 'YYYY-MM'
const somaMeses = (ym, n) => {
    const [a, m] = ym.split('-').map(Number);
    const d = new Date(Date.UTC(a, m - 1 + n, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const rotuloMes = (ym) => `${MESES[Number(ym.slice(5, 7)) - 1]}/${ym.slice(0, 4)}`;

// ---- Fornecedor parecido (comparação no navegador, só para avisar) ----
const STOP = new Set(['ltda', 'me', 'epp', 'eireli', 'sa', 's', 'a', 'de', 'da', 'do', 'dos', 'das', 'e', 'cia', 'comercio', 'industria', 'servicos', 'com', 'ind']);
const tokens = (txt) => String(txt || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((t) => t.length >= 2 && !STOP.has(t));

function parecidos(nome, documento, fornecedores) {
    const doc = normalizarDoc(documento);
    const mesmoDoc = doc.length >= 11 ? (fornecedores.find((f) => normalizarDoc(f.cnpjCpf) === doc) || null) : null;
    const tn = tokens(nome);
    if (tn.length === 0 || String(nome).trim().length < 4) return { mesmoDoc, lista: [] };
    const juntoN = tn.join('');
    const lista = [];
    for (const f of fornecedores) {
        if (mesmoDoc && f.id === mesmoDoc.id) continue;
        let achou = false;
        for (const cand of [f.razaoSocial, f.nomeFantasia]) {
            const tc = tokens(cand);
            if (tc.length === 0) continue;
            const juntoC = tc.join('');
            if (juntoC === juntoN) { achou = true; break; }
            if (Math.min(juntoC.length, juntoN.length) >= 5 && (juntoC.includes(juntoN) || juntoN.includes(juntoC))) { achou = true; break; }
            const comuns = tn.filter((t) => tc.includes(t));
            const uniao = new Set([...tn, ...tc]).size;
            if (comuns.some((t) => t.length >= 4) && comuns.length / uniao >= 0.6) { achou = true; break; }
        }
        if (achou) lista.push(f);
        if (lista.length >= 3) break;
    }
    return { mesmoDoc, lista };
}

// Nome sugerido para o fornecedor novo: texto do banco sem os termos de operação (ver utils/nomeSugeridoExtrato.js).
// Vazio quando não dá para ter certeza — o usuário digita.
const nomeSugerido = nomeSugeridoDaLinha;

const INPUT = 'w-full border border-gray-300 rounded px-3 py-2 text-sm min-h-[44px] md:min-h-0 focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none';
const INPUT_ERRO = 'w-full border border-red-400 rounded px-3 py-2 text-sm min-h-[44px] md:min-h-0 focus:border-red-500 focus:ring-1 focus:ring-red-500 focus:outline-none';

const Campo = ({ rotulo, obrigatorio, erro, ajuda, children, className = '' }) => (
    <div className={`min-w-0 ${className}`} data-erro={erro ? 'true' : undefined}>
        <label className="text-sm font-medium text-gray-700 block mb-1">
            {rotulo}{obrigatorio && <span className="text-red-600"> *</span>}
        </label>
        {children}
        {erro && <p className="text-xs font-medium text-red-700 mt-1" role="alert">{erro}</p>}
        {!erro && ajuda && <p className="text-xs text-gray-500 mt-1">{ajuda}</p>}
    </div>
);

const LancarDespesaExtratoModal = ({ lancamento, contaNome, onClose, onSuccess, onConciliarComSugestao }) => {
    const { user } = useAuth();
    const pistas = lancamento.pistas || {};
    const total = Number(lancamento.valor || 0);
    const mesPagamento = mesDe(lancamento.data);

    const [opcoes, setOpcoes] = useState(null); // { fornecedores, categorias, metodosPagamento }
    const [erroCarga, setErroCarga] = useState(false);
    const [novo, setNovo] = useState(false);
    const [achadoPeloCnpj, setAchadoPeloCnpj] = useState(false);
    const [jurosAberto, setJurosAberto] = useState(false);
    const [form, setForm] = useState({
        fornecedorId: '',
        fornecedorNovo: '',
        fornecedorNovoDoc: '',
        descricao: '', // vazio de propósito: o nome do beneficiário já aparece acima; aqui é o que foi pago
        categoriaCaId: '',
        competencia: '',
        metodoPagamento: pistas.formaSugerida || '',
        dataVencimento: lancamento.data || '',
        numeroNota: '',
        juros: '',
        multa: ''
    });
    const [formaDoBanco, setFormaDoBanco] = useState(!!pistas.formaSugerida);
    const [tocou, setTocou] = useState(false);
    const [descartar, setDescartar] = useState(false);
    const [perguntaSemCnpj, setPerguntaSemCnpj] = useState(false);
    const [mesmoAssim, setMesmoAssim] = useState(false);
    const [tentou, setTentou] = useState(false);
    const [salvando, setSalvando] = useState(false);
    const [erroServidor, setErroServidor] = useState('');
    const enviando = useRef(false);
    const formRef = useRef(null);
    const descricaoRef = useRef(null);

    const set = (campo) => (e) => { setTocou(true); setForm((f) => ({ ...f, [campo]: e.target.value })); };

    const carregarOpcoes = useCallback(() => {
        setErroCarga(false);
        conciliacaoService.opcoesDespesa()
            .then((o) => setOpcoes({
                fornecedores: o.fornecedores || [],
                categorias: o.categorias || [],
                metodosPagamento: o.metodosPagamento || []
            }))
            .catch(() => setErroCarga(true));
    }, []);
    useEffect(() => { carregarOpcoes(); }, [carregarOpcoes]);

    // Documento que o banco mostrou (só vale se o dígito verificador conferir — o código do PIX
    // também tem 14 dígitos e viraria um CNPJ falso).
    const docBanco = pistas.documento ? normalizarDoc(pistas.documento) : '';
    const docBancoValido = !!docBanco && (pistas.documentoValido != null ? !!pistas.documentoValido : validarDoc(docBanco));

    // Quando as opções chegam: o CNPJ do banco escolhe o fornecedor
    useEffect(() => {
        if (!opcoes) return;
        let id = pistas.fornecedorDoDocumentoId || '';
        if (!id && docBancoValido) id = (opcoes.fornecedores.find((f) => normalizarDoc(f.cnpjCpf) === docBanco) || {}).id || '';
        if (id && opcoes.fornecedores.some((f) => f.id === id)) {
            setForm((f) => (f.fornecedorId ? f : { ...f, fornecedorId: id }));
            setAchadoPeloCnpj(true);
            setTimeout(() => descricaoRef.current?.focus(), 50);
        }
    }, [opcoes]); // eslint-disable-line react-hooks/exhaustive-deps

    // Esc fecha (ou pergunta, se já digitou algo). Não briga com o Esc do menu de seleção.
    const pedirFechar = useCallback(() => {
        if (salvando) return;
        if (tocou) setDescartar(true); else onClose();
    }, [salvando, tocou, onClose]);
    useEffect(() => {
        const tecla = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); pedirFechar(); } };
        window.addEventListener('keydown', tecla);
        return () => window.removeEventListener('keydown', tecla);
    }, [pedirFechar]);

    // ---- Derivados ----
    const jur = Math.max(0, Number(form.juros) || 0);
    const mul = Math.max(0, Number(form.multa) || 0);
    const valorBase = Math.round((total - jur - mul) * 100) / 100;
    const valorValido = valorBase > 0;
    const similares = useMemo(
        () => (novo && opcoes ? parecidos(form.fornecedorNovo, form.fornecedorNovoDoc, opcoes.fornecedores) : { mesmoDoc: null, lista: [] }),
        [novo, opcoes, form.fornecedorNovo, form.fornecedorNovoDoc]
    );
    const meses = useMemo(() => {
        const base = mesPagamento || mesDe(new Date().toISOString());
        const arr = [];
        for (let i = -12; i <= 1; i++) { const ym = somaMeses(base, i); arr.push({ value: ym, label: rotuloMes(ym) }); }
        return arr.reverse();
    }, [mesPagamento]);
    const docNovo = normalizarDoc(form.fornecedorNovoDoc);
    // Conta que já parece ser esta linha (o que a lista já trouxe: baixa idêntica ou título em aberto de mesmo valor)
    const parecida = (lancamento.sugestoes || [])[0] || null;

    const erros = {};
    if (novo) {
        if (!form.fornecedorNovo.trim()) erros.fornecedor = 'Escreva o nome do fornecedor.';
        else if (docNovo && !validarDoc(docNovo)) erros.fornecedor = 'O CNPJ/CPF digitado não confere. Corrija ou apague.';
    } else if (!form.fornecedorId) erros.fornecedor = 'Escolha o fornecedor.';
    if (!form.descricao.trim()) erros.descricao = 'Escreva o que foi pago.';
    if (!form.categoriaCaId) erros.categoria = 'Escolha a categoria — é ela que põe a despesa no DRE.';
    if (!form.competencia) erros.competencia = 'Diga de que mês é a conta.';
    if (!form.metodoPagamento) erros.forma = 'Escolha a forma de pagamento.';
    if (!valorValido) erros.juros = 'Juros + multa não podem chegar ao valor total que saiu do banco.';
    if (parecida && !mesmoAssim) erros.mesmoAssim = 'Marque a caixa se é outra despesa, ou use “Conciliar com ela”.';
    const mostra = (k) => (tentou ? erros[k] : undefined);

    const salvar = async (e, semCnpjConfirmado = false) => {
        e?.preventDefault?.();
        if (enviando.current || salvando) return;
        setTentou(true);
        setErroServidor('');
        if (Object.keys(erros).length > 0) {
            if (erros.juros) setJurosAberto(true);
            setTimeout(() => formRef.current?.querySelector('[data-erro="true"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 30);
            return;
        }
        // O banco informou um CNPJ válido e a pessoa apagou: avisar antes (senão o próximo PIX duplica o fornecedor)
        if (novo && docBancoValido && !docNovo && !semCnpjConfirmado) {
            setPerguntaSemCnpj(true);
            return;
        }
        setPerguntaSemCnpj(false);
        enviando.current = true;
        setSalvando(true);
        try {
            const cat = opcoes.categorias.find((c) => c.id === form.categoriaCaId);
            const dados = {
                fornecedorId: novo ? null : form.fornecedorId,
                fornecedorNovo: novo ? form.fornecedorNovo.trim() : null,
                descricao: form.descricao.trim(),
                categoria: cat?.nome || null,
                categoriaCaId: form.categoriaCaId,
                competencia: `${form.competencia}-01`,
                metodoPagamento: form.metodoPagamento,
                dataVencimento: form.dataVencimento || null,
                juros: jur,
                multa: mul
            };
            if (novo && docNovo) dados.fornecedorNovoDocumento = docNovo;
            const nota = form.numeroNota.trim();
            if (nota) dados.numeroNota = nota;
            const r = await conciliacaoService.criarDespesa(lancamento.id, dados);
            toast.success(r.message || 'Despesa lançada e conciliada.');
            onSuccess();
        } catch (err) {
            const d = err.response?.data;
            if (d?.codigo === 'ATUALIZE_O_APP') {
                setErroServidor('Atualize o app (ícone de atualizar) e tente de novo.');
                return;
            }
            if (err.response?.status === 409 && d?.codigo === 'LINHA_JA_TRATADA') {
                toast.error('Esta linha do extrato já foi tratada (por outra pessoa ou por outro clique). Nada foi lançado agora.');
                onSuccess(); // fecha e recarrega a lista
                return;
            }
            setErroServidor(d?.error || 'Não deu certo — nada foi lançado. O que você digitou continua aqui; tente de novo.');
            setTimeout(() => formRef.current?.parentElement?.querySelector('[data-erro-servidor]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 30);
        } finally {
            enviando.current = false;
            setSalvando(false);
        }
    };

    const escolherParecido = (f) => {
        setTocou(true);
        setNovo(false);
        setAchadoPeloCnpj(false);
        setForm((x) => ({ ...x, fornecedorId: f.id }));
    };
    // Qualquer caminho que abre "cadastrar novo" entra aqui: já vem com o CNPJ do banco (se válido) e um nome sugerido
    const abrirNovo = () => {
        setTocou(true);
        setNovo(true);
        setAchadoPeloCnpj(false);
        setPerguntaSemCnpj(false);
        setForm((x) => ({
            ...x,
            fornecedorId: '',
            fornecedorNovo: x.fornecedorNovo || nomeSugerido(lancamento),
            fornecedorNovoDoc: x.fornecedorNovoDoc || (docBancoValido ? mascaraDoc(docBanco) : '')
        }));
    };
    const cadastrarComCnpjDoBanco = abrirNovo;

    const docMostrado = docBancoValido ? formatarDoc(docBanco) : '';
    const semCadastroDoBanco = docBancoValido && opcoes && !opcoes.fornecedores.some((f) => normalizarDoc(f.cnpjCpf) === docBanco);

    return (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end md:items-center justify-center md:p-4" role="dialog" aria-modal="true" aria-label="Lançar a despesa">
            {/* Clicar fora NÃO fecha: o que foi digitado não se perde. Fecha pelo X, por Cancelar ou por Esc. */}
            <div className="bg-white rounded-t-2xl md:rounded-2xl shadow-xl w-full max-w-full md:max-w-4xl max-h-[94dvh] md:max-h-[90dvh] flex flex-col min-h-0">
                <div className="px-4 md:px-5 py-3 border-b border-gray-100 flex items-center justify-between gap-2 shrink-0">
                    <div className="min-w-0">
                        <p className="text-xs text-gray-500 truncate">Conciliação Bancária · saída sem despesa lançada</p>
                        <h2 className="font-bold text-gray-900 text-base md:text-lg">Lançar a despesa</h2>
                    </div>
                    <button type="button" onClick={pedirFechar} className="w-11 h-11 -mr-2 inline-flex items-center justify-center text-gray-500 hover:text-gray-700 rounded-full hover:bg-gray-100 shrink-0" title="Fechar" aria-label="Fechar">
                        <X className="w-5 h-5" />
                    </button>
                </div>

                <form ref={formRef} onSubmit={salvar} noValidate onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) salvar(e); }} className="flex flex-col min-h-0 flex-1">
                    {/* Ações no TOPO: nunca cobertas por teclado, Luke ou borda da janela */}
                    <div className="px-4 md:px-5 py-3 bg-[#f7faf8] border-b border-[#e3ece8] shrink-0">
                        {descartar ? (
                            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                                <p className="text-sm font-semibold text-gray-800 flex-1">Descartar o que foi digitado?</p>
                                <div className="flex gap-2">
                                    <button type="button" onClick={() => setDescartar(false)} className="flex-1 sm:flex-none px-4 py-2 min-h-[44px] md:min-h-0 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-semibold text-sm">Continuar editando</button>
                                    <button type="button" onClick={onClose} className="flex-1 sm:flex-none px-4 py-2 min-h-[44px] md:min-h-0 bg-red-600 hover:bg-red-700 text-white rounded-full font-semibold text-sm">Descartar</button>
                                </div>
                            </div>
                        ) : perguntaSemCnpj ? (
                            <div className="flex flex-col sm:flex-row sm:items-center gap-2" role="alert">
                                <p className="text-sm font-semibold text-gray-800 flex-1 break-words">O banco informou o CNPJ/CPF {docMostrado}. Cadastrar o fornecedor sem ele?</p>
                                <div className="flex gap-2">
                                    <button type="button" onClick={() => { setPerguntaSemCnpj(false); setForm((f) => ({ ...f, fornecedorNovoDoc: mascaraDoc(docBanco) })); }} className="flex-1 sm:flex-none px-4 py-2 min-h-[44px] md:min-h-0 bg-primary hover:bg-primaryDark text-white rounded-full font-semibold text-sm">Voltar e usar o CNPJ</button>
                                    <button type="button" onClick={() => salvar(null, true)} className="flex-1 sm:flex-none px-4 py-2 min-h-[44px] md:min-h-0 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm">Cadastrar sem CNPJ</button>
                                </div>
                            </div>
                        ) : (
                            <div className="flex flex-wrap items-center gap-2">
                                <button
                                    type="submit"
                                    disabled={salvando || !opcoes}
                                    className="flex-1 sm:flex-none px-5 py-2 min-h-[44px] md:min-h-0 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                                >
                                    {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                                    {salvando ? 'Lançando…' : 'Lançar e conciliar'}
                                </button>
                                <button type="button" onClick={pedirFechar} disabled={salvando} className="px-4 py-2 min-h-[44px] md:min-h-0 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm disabled:opacity-60">Cancelar</button>
                                <p className="basis-full md:basis-auto md:flex-1 text-xs text-gray-600">Cria a despesa já paga e liga à linha do extrato, de uma vez.</p>
                            </div>
                        )}
                    </div>

                    <div className="p-4 md:p-5 space-y-4 overflow-y-auto overscroll-contain min-h-0 flex-1">
                        {erroServidor && (
                            <div data-erro-servidor className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 flex gap-2" role="alert">
                                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                                <span className="min-w-0 break-words">{erroServidor}</span>
                            </div>
                        )}

                        {parecida && (
                            <div data-erro={mostra('mesmoAssim') ? 'true' : undefined} className={`rounded-xl border p-3 text-sm ${mostra('mesmoAssim') ? 'border-red-300 bg-red-50 text-red-900' : 'border-amber-300 bg-amber-50 text-amber-900'}`} role="status">
                                <p className="flex items-start gap-2"><AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" /> <span className="min-w-0 break-words font-semibold">Já existe uma conta que parece ser esta: {parecida.label || 'conta'} · R$ {fmt(parecida.valor)}{parecida.data ? ` · ${parecida.origem === 'ABERTO' ? 'vence' : 'paga'} ${fmtData(parecida.data)}` : ''}</span></p>
                                <p className="text-xs mt-1 pl-6">Lançar de novo cria a despesa em dobro no DRE.</p>
                                <div className="flex flex-wrap items-center gap-2 mt-2 pl-6">
                                    {onConciliarComSugestao && (
                                        <button type="button" onClick={() => onConciliarComSugestao(parecida.id)} disabled={salvando} className="px-4 py-2 min-h-[44px] md:min-h-0 bg-white border border-amber-400 text-amber-900 hover:bg-amber-100 rounded-full font-semibold text-xs disabled:opacity-60">Conciliar com ela</button>
                                    )}
                                    <label className="inline-flex items-center gap-2 min-h-[44px] md:min-h-0 text-xs font-semibold cursor-pointer">
                                        <input type="checkbox" checked={mesmoAssim} onChange={(e) => { setTocou(true); setMesmoAssim(e.target.checked); }} className="h-4 w-4 accent-[#00754A]" />
                                        É outra despesa — lançar mesmo assim
                                    </label>
                                </div>
                                {mostra('mesmoAssim') && <p className="text-xs font-medium text-red-700 mt-1 pl-6" role="alert">{erros.mesmoAssim}</p>}
                            </div>
                        )}

                        {/* O que o banco disse */}
                        <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 text-sm space-y-1">
                            <div className="flex items-start justify-between gap-3">
                                <span className="text-gray-700 min-w-0 break-words">{fmtData(lancamento.data)}{contaNome ? ` · ${contaNome}` : ''}</span>
                                <span className="font-bold text-red-700 whitespace-nowrap">− R$ {fmt(total)}</span>
                            </div>
                            <div className="text-gray-800 break-words">{lancamento.descricao || '(sem descrição)'}</div>
                            {lancamento.detalhes?.nome && <div className="text-xs text-gray-600 break-words">Beneficiário no banco: <strong>{lancamento.detalhes.nome}</strong></div>}
                            {(lancamento.detalhes?.documento || docMostrado) && (
                                <div className="text-xs text-gray-600 break-words">
                                    {lancamento.detalhes?.documento && <>Documento do banco: <strong>{lancamento.detalhes.documento}</strong></>}
                                    {lancamento.detalhes?.documento && docMostrado && ' · '}
                                    {docMostrado && <>CNPJ/CPF lido do texto: <strong>{docMostrado}</strong></>}
                                </div>
                            )}
                            <ComprovanteLink url={lancamento.comprovanteUrl} />
                        </div>

                        {opcoes === null ? (
                            erroCarga ? (
                                <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 flex flex-wrap items-center gap-3" role="alert">
                                    <AlertTriangle className="h-4 w-4 shrink-0" />
                                    <span className="flex-1 min-w-[10rem]">Não consegui carregar fornecedores e categorias.</span>
                                    <button type="button" onClick={carregarOpcoes} className="px-4 py-2 min-h-[44px] md:min-h-0 bg-white border border-red-300 text-red-700 rounded-full font-semibold text-sm">Tentar de novo</button>
                                </div>
                            ) : (
                                <div className="text-center text-gray-500 text-sm py-6 flex items-center justify-center gap-2">
                                    <Loader2 className="h-4 w-4 animate-spin" /> Carregando…
                                </div>
                            )
                        ) : (
                            <>
                                {/* Fornecedor */}
                                <div data-erro={mostra('fornecedor') ? 'true' : undefined}>
                                    <div className="flex items-center justify-between gap-2 mb-1">
                                        <label className="text-sm font-medium text-gray-700">Fornecedor <span className="text-red-600">*</span></label>
                                        <button
                                            type="button"
                                            onClick={() => { if (novo) { setTocou(true); setNovo(false); setPerguntaSemCnpj(false); } else abrirNovo(); }}
                                            className="text-xs font-bold text-primary hover:text-primaryDark min-h-[44px] md:min-h-0 px-1"
                                        >
                                            {novo ? 'Escolher um já cadastrado' : '+ Cadastrar novo'}
                                        </button>
                                    </div>
                                    {novo ? (
                                        <div className="grid grid-cols-[minmax(0,1fr)] sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-3">
                                            <input
                                                value={form.fornecedorNovo}
                                                onChange={set('fornecedorNovo')}
                                                placeholder="Nome / razão social"
                                                autoFocus
                                                className={mostra('fornecedor') && !form.fornecedorNovo.trim() ? INPUT_ERRO : INPUT}
                                            />
                                            <input
                                                value={form.fornecedorNovoDoc}
                                                onChange={(e) => { setTocou(true); setForm((f) => ({ ...f, fornecedorNovoDoc: mascaraDoc(e.target.value) })); }}
                                                placeholder="CNPJ ou CPF (opcional)"
                                                inputMode="text"
                                                className={mostra('fornecedor') && docNovo && !validarDoc(docNovo) ? INPUT_ERRO : INPUT}
                                            />
                                        </div>
                                    ) : (
                                        <SelectBusca value={form.fornecedorId} onChange={(e) => { setTocou(true); setAchadoPeloCnpj(false); setForm((f) => ({ ...f, fornecedorId: e.target.value })); }} className="w-full h-11 md:h-auto">
                                            <option value="">Escolha o fornecedor…</option>
                                            {opcoes.fornecedores.map((f) => (
                                                <option key={f.id} value={f.id}>{f.nomeFantasia || f.razaoSocial}</option>
                                            ))}
                                        </SelectBusca>
                                    )}
                                    {mostra('fornecedor') && <p className="text-xs font-medium text-red-700 mt-1" role="alert">{erros.fornecedor}</p>}
                                    {!novo && achadoPeloCnpj && form.fornecedorId && (
                                        <p className="text-xs mt-1.5"><span className="inline-block px-2 py-0.5 rounded-full bg-mint text-primaryDark font-semibold">✓ achado pelo CNPJ do banco ({docMostrado})</span></p>
                                    )}
                                    {!novo && !form.fornecedorId && semCadastroDoBanco && (
                                        <p className="text-xs text-gray-600 mt-1.5 flex flex-wrap items-center gap-x-2">
                                            O CNPJ {docMostrado} do banco não está cadastrado.
                                            <button type="button" onClick={cadastrarComCnpjDoBanco} className="font-bold text-primary hover:text-primaryDark min-h-[44px] md:min-h-0">Cadastrar com este CNPJ</button>
                                        </p>
                                    )}
                                    {novo && (
                                        <p className="text-xs text-gray-500 mt-1">
                                            {docNovo ? `O fornecedor novo nasce com este CNPJ/CPF.${form.fornecedorNovo.trim() && form.fornecedorNovo.trim() === nomeSugerido(lancamento) ? ' O nome veio do texto do banco — confira e corrija se precisar.' : ''}` : 'Sem CNPJ/CPF o fornecedor nasce sem documento; o aviso de “já existe” só compara o nome.'}
                                        </p>
                                    )}
                                    {novo && similares.mesmoDoc && (
                                        <div className="mt-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 flex flex-wrap items-center gap-2" role="status">
                                            <AlertTriangle className="h-4 w-4 shrink-0" />
                                            <span className="flex-1 min-w-[12rem] break-words">Este CNPJ/CPF já é de <strong>{similares.mesmoDoc.nomeFantasia || similares.mesmoDoc.razaoSocial}</strong>.</span>
                                            <button type="button" onClick={() => escolherParecido(similares.mesmoDoc)} className="px-4 py-2 min-h-[44px] md:min-h-0 bg-white border border-amber-400 text-amber-900 hover:bg-amber-100 rounded-full font-semibold text-xs">Usar este</button>
                                        </div>
                                    )}
                                    {novo && similares.lista.length > 0 && (
                                        <div className="mt-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 space-y-2" role="status">
                                            <p className="flex items-start gap-2"><AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" /> Já existe um parecido. Use o que já está cadastrado para não duplicar:</p>
                                            {similares.lista.map((f) => (
                                                <div key={f.id} className="flex flex-wrap items-center gap-2 pl-6">
                                                    <span className="flex-1 min-w-[12rem] break-words font-semibold">{f.nomeFantasia || f.razaoSocial}{f.cnpjCpf ? <span className="font-normal"> · {formatarDoc(f.cnpjCpf)}</span> : null}</span>
                                                    <button type="button" onClick={() => escolherParecido(f)} className="px-4 py-2 min-h-[44px] md:min-h-0 bg-white border border-amber-400 text-amber-900 hover:bg-amber-100 rounded-full font-semibold text-xs">Usar este</button>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>

                                <Campo rotulo="Descrição" obrigatorio erro={mostra('descricao')}>
                                    <input
                                        ref={descricaoRef}
                                        value={form.descricao}
                                        onChange={set('descricao')}
                                        placeholder="Ex.: Energia elétrica — outubro"
                                        className={mostra('descricao') ? INPUT_ERRO : INPUT}
                                    />
                                </Campo>

                                <div className="grid grid-cols-[minmax(0,1fr)] sm:grid-cols-2 lg:grid-cols-3 gap-4">
                                    <Campo rotulo="Categoria (DRE)" obrigatorio erro={mostra('categoria')}>
                                        <SelectBusca value={form.categoriaCaId} onChange={set('categoriaCaId')} className="w-full h-11 md:h-auto">
                                            <option value="">Escolha a categoria…</option>
                                            {opcoes.categorias.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                                        </SelectBusca>
                                    </Campo>
                                    <Campo rotulo="Forma de pagamento" obrigatorio erro={mostra('forma')}>
                                        <SelectBusca value={form.metodoPagamento} onChange={(e) => { setFormaDoBanco(false); set('metodoPagamento')(e); }} className="w-full h-11 md:h-auto">
                                            <option value="">Escolha a forma…</option>
                                            {opcoes.metodosPagamento.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                                        </SelectBusca>
                                        {formaDoBanco && form.metodoPagamento && <p className="text-xs mt-1"><span className="inline-block px-2 py-0.5 rounded-full bg-mint text-primaryDark font-semibold">sugerido pelo texto do banco</span></p>}
                                    </Campo>
                                    <Campo rotulo="Competência (mês da conta)" obrigatorio erro={mostra('competencia')}>
                                        <SelectBusca value={form.competencia} onChange={set('competencia')} className="w-full h-11 md:h-auto">
                                            <option value="">Escolha o mês…</option>
                                            {meses.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                                        </SelectBusca>
                                        <div className="flex flex-wrap gap-2 mt-2">
                                            {[['Mês do pagamento', mesPagamento], ['Mês anterior', somaMeses(mesPagamento, -1)]].map(([nome, ym]) => (
                                                <button
                                                    key={nome}
                                                    type="button"
                                                    onClick={() => { setTocou(true); setForm((f) => ({ ...f, competencia: ym })); }}
                                                    className={`px-3 min-h-[44px] md:min-h-[36px] rounded-full text-xs font-semibold border ${form.competencia === ym ? 'bg-primary text-white border-primary' : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'}`}
                                                >
                                                    {nome} · {rotuloMes(ym).slice(0, 3)}/{ym.slice(2, 4)}
                                                </button>
                                            ))}
                                        </div>
                                    </Campo>
                                    <Campo rotulo="Vencimento" ajuda="Já vem com a data do pagamento. Mude se o boleto venceu em outro dia.">
                                        <input type="date" value={form.dataVencimento} onChange={set('dataVencimento')} className={INPUT} />
                                    </Campo>
                                    <Campo rotulo="Nº da nota (opcional)" ajuda="Deixe vazio se não souber. O código do banco fica em “Documento do banco”.">
                                        <input value={form.numeroNota} onChange={set('numeroNota')} className={INPUT} />
                                    </Campo>
                                </div>

                                {/* Juros/multa: o extrato traz o TOTAL que saiu; aqui separa */}
                                <div data-erro={mostra('juros') ? 'true' : undefined}>
                                    {!jurosAberto ? (
                                        <button type="button" onClick={() => setJurosAberto(true)} className="text-sm font-bold text-primary hover:text-primaryDark min-h-[44px] md:min-h-0">Pagou juros ou multa?</button>
                                    ) : (
                                        <div className="rounded-xl border border-gray-200 p-3">
                                            <div className="flex items-center justify-between gap-2 mb-2">
                                                <span className="text-xs font-bold uppercase tracking-widest text-gray-600">Pagou juros ou multa?</span>
                                                <button type="button" onClick={() => { setJurosAberto(false); setForm((f) => ({ ...f, juros: '', multa: '' })); }} className="text-xs font-bold text-gray-600 hover:text-gray-900 min-h-[44px] md:min-h-0 px-2">Não pagou</button>
                                            </div>
                                            <div className="grid grid-cols-2 gap-3">
                                                <label className="text-sm font-medium text-gray-700 min-w-0">Juros (R$)
                                                    <CampoNumero value={form.juros} onChange={set('juros')} decimal casas={2} placeholder="0,00" className={`mt-1 ${INPUT}`} />
                                                </label>
                                                <label className="text-sm font-medium text-gray-700 min-w-0">Multa (R$)
                                                    <CampoNumero value={form.multa} onChange={set('multa')} decimal casas={2} placeholder="0,00" className={`mt-1 ${INPUT}`} />
                                                </label>
                                            </div>
                                        </div>
                                    )}
                                    {mostra('juros') && <p className="text-xs font-medium text-red-700 mt-1" role="alert">{erros.juros}</p>}
                                </div>

                                <div className={`rounded-xl border p-3 text-sm ${valorValido ? 'border-primary/30 bg-mint/40 text-gray-800' : 'border-red-200 bg-red-50 text-red-700'}`}>
                                    {valorValido ? (
                                        <>
                                            {(jur > 0 || mul > 0)
                                                ? <>Despesa de <strong>R$ {fmt(valorBase)}</strong> + juros/multa <strong>R$ {fmt(jur + mul)}</strong> = <strong>R$ {fmt(total)}</strong> que saiu do banco</>
                                                : <>Despesa de <strong>R$ {fmt(total)}</strong>, o valor que saiu do banco</>}
                                            {' '}· fica <strong>paga em {fmtData(lancamento.data)}{contaNome ? ` no ${contaNome}` : ''}</strong> e <strong>conciliada</strong> com esta linha.
                                        </>
                                    ) : 'Juros + multa não podem chegar ao valor total que saiu do banco.'}
                                </div>

                                <p className="text-xs text-gray-600 break-words">
                                    Vai ficar registrado: <strong>{user?.nome || 'você'}</strong> · agora · pela Conciliação Bancária · linha{contaNome ? ` do ${contaNome}` : ''} de {fmtData(lancamento.data)}, R$ {fmt(total)}.
                                </p>
                            </>
                        )}
                    </div>
                </form>
            </div>
        </div>
    );
};

export default LancarDespesaExtratoModal;
