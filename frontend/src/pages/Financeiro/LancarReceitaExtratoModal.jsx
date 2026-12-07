import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, Loader2, Check, AlertTriangle } from 'lucide-react';
import toast from 'react-hot-toast';
import conciliacaoService from '../../services/conciliacaoBancariaService';
import { useAuth } from '../../contexts/AuthContext';
import SelectBusca from '../../components/SelectBusca';
import ComboBusca from '../../components/ComboBusca';
import ComprovanteLink from './ComprovanteLink';
import { formatarDoc } from '../../utils/documento';

/**
 * Cadastrar a receita que não veio de venda, direto da linha do extrato — e já conciliar.
 * Ex.: ressarcimento, indenização, saldo recebido do sistema antigo.
 *
 * O dinheiro já entrou no banco: a conta a receber nasce QUITADA (data, valor e conta vêm da linha),
 * sem pedido e sem nota, e a linha fica Conciliada na mesma operação.
 *
 * Regras de tela: botões presos no RODAPÉ (docs/regras/telas.md), só o corpo rola, clicar fora NÃO
 * fecha, erro de servidor não limpa o formulário, Enter envia, clique repetido não envia duas vezes.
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

const INPUT = 'w-full border border-gray-300 rounded px-3 py-2 text-sm min-h-[44px] md:min-h-0 focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none';
const INPUT_ERRO = 'w-full border border-red-400 rounded px-3 py-2 text-sm min-h-[44px] md:min-h-0 focus:border-red-500 focus:ring-1 focus:ring-red-500 focus:outline-none';
const BTN_NEUTRO = 'px-4 py-2 min-h-[44px] md:min-h-0 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm disabled:opacity-60';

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

const LancarReceitaExtratoModal = ({ lancamento, contaNome, onClose, onSuccess, onConciliarComPagamento }) => {
    const { user } = useAuth();
    const total = Number(lancamento.valor || 0);
    const mesRecebimento = mesDe(lancamento.data);
    // Só o PIX é sugerido: é o único que o texto do banco diz sem ambiguidade.
    const parecePix = /\bpix\b/i.test(`${lancamento.descricao || ''} ${lancamento.detalhes?.nome || ''}`);

    const [opcoes, setOpcoes] = useState(null); // { clientes, categorias, metodosPagamento }
    const [erroCarga, setErroCarga] = useState(false);
    const [form, setForm] = useState({
        clienteId: '',
        descricao: '',
        categoriaReceitaId: '',
        competencia: '',
        metodoPagamento: parecePix ? 'PIX_PAGAMENTO_INSTANTANEO' : '',
        observacoes: ''
    });
    const [formaDoBanco, setFormaDoBanco] = useState(parecePix);
    const [tocou, setTocou] = useState(false);
    const [descartar, setDescartar] = useState(false);
    const [mesmoAssim, setMesmoAssim] = useState(false);
    const [tentou, setTentou] = useState(false);
    const [salvando, setSalvando] = useState(false);
    const [erroServidor, setErroServidor] = useState('');
    const enviando = useRef(false);
    const formRef = useRef(null);
    const clienteRef = useRef(null);
    const descricaoRef = useRef(null);
    const botaoSalvarRef = useRef(null);

    const set =(campo) => (e) => { setTocou(true); setForm((f) => ({ ...f, [campo]: e.target.value })); };

    const carregarOpcoes = useCallback(() => {
        setErroCarga(false);
        conciliacaoService.opcoesReceita()
            .then((o) => setOpcoes({
                clientes: o.clientes || [],
                categorias: o.categorias || [],
                metodosPagamento: o.metodosPagamento || []
            }))
            .catch(() => setErroCarga(true));
    }, []);
    useEffect(() => { carregarOpcoes(); }, [carregarOpcoes]);

    // Abre com o cursor no primeiro campo (Cliente)
    useEffect(() => {
        if (!opcoes) return;
        // preventScroll: o aviso de recebimento já existente, no topo, não pode sair da vista
        const t = setTimeout(() => clienteRef.current?.querySelector('button')?.focus({ preventScroll: true }), 50);
        return () => clearTimeout(t);
    }, [opcoes]);

    // O botão focado perde o cursor ao ser desabilitado no envio. Deu erro: devolve a ele (já reabilitado).
    // Se o cursor está num campo (Enter no Histórico), fica onde está.
    useEffect(() => {
        if (salvando || !erroServidor) return;
        const foco = document.activeElement;
        if (!foco || foco === document.body) botaoSalvarRef.current?.focus({ preventScroll: true });
    }, [salvando, erroServidor]);

    const opcoesCliente =useMemo(() => (opcoes?.clientes || [])
        .map((c) => {
            const principal = c.nomeFantasia || c.nome || 'Sem nome';
            const sub = [
                c.nome && c.nome !== principal ? c.nome : null,
                c.documento ? formatarDoc(c.documento) : null
            ].filter(Boolean).join(' · ');
            return { value: c.id, label: principal, sub: sub || undefined, desativado: c.ativo === false };
        })
        .sort((a, b) => Number(a.desativado) - Number(b.desativado) || a.label.localeCompare(b.label, 'pt-BR')),
    [opcoes]);

    const escolherCliente = (id) => {
        setTocou(true);
        setForm((f) => ({ ...f, clienteId: id }));
        if (id) setTimeout(() => descricaoRef.current?.focus(), 50);
    };

    // O cursor nunca some: guarda o último campo do formulário para o "Continuar editando" voltar a ele
    const ultimoCampo = useRef(null);
    const guardarCampo = (e) => { if (e.currentTarget.contains(e.target)) ultimoCampo.current = e.target; }; // menus em portal ficam de fora
    const continuarEditando = () => {
        setDescartar(false);
        setTimeout(() => {
            const campo = ultimoCampo.current?.isConnected ? ultimoCampo.current : clienteRef.current?.querySelector('button');
            campo?.focus();
        }, 0);
    };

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
    const meses = useMemo(() => {
        const base = mesRecebimento || mesDe(new Date().toISOString());
        const arr = [];
        // 3 anos para trás: saldo do sistema antigo costuma ser de bem antes
        for (let i = -36; i <= 1; i++) { const ym = somaMeses(base, i); arr.push({ value: ym, label: rotuloMes(ym) }); }
        return arr.reverse();
    }, [mesRecebimento]);

    // Recebimento que já existe (ou venda que o banco aponta): criar receita contaria o dinheiro em dobro
    const ident = lancamento.identificado || null;
    const sugestao = (lancamento.sugestoes || [])[0] || null;
    const jaExiste = (texto, pagamentoId) => ({
        pagamentoId,
        titulo: `Já existe um recebimento que parece ser este: ${texto}`,
        detalhe: 'Cadastrar de novo conta o mesmo dinheiro duas vezes.',
        erro: 'Marque a caixa se é outra receita, ou use o recebimento que já existe.'
    });
    // Só a venda identificada, sem recebimento achado nesta conta: não dá para afirmar que ele existe
    const soVenda = (venda) => ({
        pagamentoId: null,
        titulo: ident.parcelaStatus === 'PAGO'
            ? `O banco aponta a ${venda}, que já consta como paga no app.`
            : `O banco aponta a ${venda}. Não há recebimento dela lançado nesta conta.`,
        detalhe: 'Se o dinheiro é dessa venda, cancele aqui e confira o título dela em “Buscar…” em vez de cadastrar uma receita avulsa.',
        erro: 'Marque a caixa se é outra receita, e não o pagamento dessa venda.'
    });
    const parecida = ident
        ? ident.pagamentoId
            ? jaExiste([`Venda ${ident.venda}`, ident.cliente, ident.valorBaixa != null ? `R$ ${fmt(ident.valorBaixa)}` : null].filter(Boolean).join(' · '), ident.fecha ? ident.pagamentoId : null)
            : soVenda([`Venda ${ident.venda}`, ident.cliente].filter(Boolean).join(' · '))
        : sugestao
            ? jaExiste([sugestao.label || 'recebimento', `R$ ${fmt(sugestao.valor)}`, sugestao.data ? fmtData(sugestao.data) : null].filter(Boolean).join(' · '), sugestao.id)
            : null;

    const categoria = opcoes?.categorias.find((c) => c.id === form.categoriaReceitaId) || null;
    const cliente = opcoesCliente.find((c) => c.value === form.clienteId) || null;
    const formaValida = !!opcoes?.metodosPagamento.some((m) => m.value === form.metodoPagamento);

    const erros = {};
    if (!form.clienteId) erros.cliente = 'Escolha o cliente que pagou.';
    if (!form.descricao.trim()) erros.descricao = 'Escreva o que foi recebido.';
    if (!form.categoriaReceitaId) erros.categoria = 'Escolha a categoria da receita.';
    if (!formaValida) erros.forma = 'Escolha a forma de recebimento.';
    if (!form.competencia) erros.competencia = 'Diga de que mês é a receita.';
    if (parecida && !mesmoAssim) erros.mesmoAssim = parecida.erro;
    const mostra = (k) => (tentou ? erros[k] : undefined);

    const salvar = async (e) => {
        e?.preventDefault?.();
        if (enviando.current || salvando || !opcoes) return;
        setTentou(true);
        setErroServidor('');
        if (Object.keys(erros).length > 0) {
            setTimeout(() => formRef.current?.querySelector('[data-erro="true"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 30);
            return;
        }
        enviando.current = true;
        setSalvando(true);
        try {
            const dados = {
                clienteId: form.clienteId,
                descricao: form.descricao.trim(),
                categoriaReceitaId: form.categoriaReceitaId,
                competencia: `${form.competencia}-01`,
                metodoPagamento: form.metodoPagamento
            };
            const obs = form.observacoes.trim();
            if (obs) dados.observacoes = obs;
            const r = await conciliacaoService.criarReceita(lancamento.id, dados);
            toast.success(r.message || 'Receita cadastrada e conciliada.');
            onSuccess();
        } catch (err) {
            const d = err.response?.data;
            if (err.response?.status === 409 && d?.codigo === 'LINHA_JA_TRATADA') {
                toast.error('Esta linha do extrato já foi tratada (por outra pessoa ou por outro clique). Nada foi cadastrado agora.');
                onSuccess(); // fecha e recarrega a lista
                return;
            }
            setErroServidor(d?.error || 'Não deu certo — nada foi cadastrado. O que você digitou continua aqui; tente de novo.');
        } finally {
            enviando.current = false;
            setSalvando(false);
        }
    };

    return (
        // z-[60]: fica acima do Luke (z-50), que no celular moraria em cima do rodapé
        <div className="fixed inset-0 bg-black/40 z-[60] flex items-end md:items-center justify-center md:p-4" role="dialog" aria-modal="true" aria-label="Cadastrar receita">
            {/* Clicar fora NÃO fecha: o que foi digitado não se perde. Fecha pelo X, por Cancelar ou por Esc. */}
            <div className="bg-white rounded-t-2xl md:rounded-2xl shadow-xl w-full max-w-full md:max-w-4xl max-h-[94dvh] md:max-h-[90dvh] flex flex-col min-h-0 overflow-hidden">
                <div className="px-4 md:px-5 py-3 border-b border-gray-100 flex items-center justify-between gap-2 shrink-0">
                    <div className="min-w-0">
                        <p className="text-xs text-gray-500">Conciliação Bancária · entrada que não é venda</p>
                        <h2 className="font-bold text-gray-900 text-base md:text-lg">Cadastrar receita</h2>
                    </div>
                    <button type="button" onClick={pedirFechar} className="w-11 h-11 -mr-2 inline-flex items-center justify-center text-gray-500 hover:text-gray-700 rounded-full hover:bg-gray-100 shrink-0" title="Fechar" aria-label="Fechar">
                        <X className="w-5 h-5" />
                    </button>
                </div>

                <form ref={formRef} onSubmit={salvar} noValidate onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) salvar(e); }} className="flex flex-col min-h-0 flex-1">
                    <div onFocus={guardarCampo} className="p-4 md:px-5 space-y-4 md:space-y-3 overflow-y-auto overscroll-contain min-h-0 flex-1">
                        {parecida && (
                            <div data-erro={mostra('mesmoAssim') ? 'true' : undefined} className={`rounded-xl border p-3 text-sm ${mostra('mesmoAssim') ? 'border-red-300 bg-red-50 text-red-900' : 'border-amber-300 bg-amber-50 text-amber-900'}`} role="status">
                                <p className="flex items-start gap-2"><AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" /> <span className="min-w-0 break-words font-semibold">{parecida.titulo}</span></p>
                                <p className="text-xs mt-1 pl-6">{parecida.detalhe}</p>
                                <div className="flex flex-wrap items-center gap-2 mt-2 pl-6">
                                    {onConciliarComPagamento && parecida.pagamentoId && (
                                        <button type="button" onClick={() => onConciliarComPagamento(parecida.pagamentoId)} disabled={salvando} className="px-4 py-2 min-h-[44px] md:min-h-0 bg-white border border-amber-400 text-amber-900 hover:bg-amber-100 rounded-full font-semibold text-xs disabled:opacity-60">Conciliar com ela</button>
                                    )}
                                    <label className="inline-flex items-center gap-2 min-h-[44px] md:min-h-0 text-xs font-semibold cursor-pointer">
                                        <input type="checkbox" checked={mesmoAssim} onChange={(e) => { setTocou(true); setMesmoAssim(e.target.checked); }} className="h-4 w-4 shrink-0 accent-[#00754A]" />
                                        É outra receita — cadastrar mesmo assim
                                    </label>
                                </div>
                                {mostra('mesmoAssim') && <p className="text-xs font-medium text-red-700 mt-1 pl-6" role="alert">{erros.mesmoAssim}</p>}
                            </div>
                        )}

                        {/* O que o banco disse — data, valor e conta vêm daqui e não se editam */}
                        <div className="rounded-xl border border-gray-200 bg-gray-50 p-3 text-sm space-y-1">
                            <div className="flex items-start justify-between gap-3">
                                <span className="text-gray-700 min-w-0 break-words">{fmtData(lancamento.data)}{contaNome ? ` · ${contaNome}` : ''}</span>
                                <span className="font-bold text-green-700 whitespace-nowrap">+ R$ {fmt(total)}</span>
                            </div>
                            <div className="text-gray-800 break-words">{lancamento.descricao || '(sem descrição)'}</div>
                            {(lancamento.detalhes?.nome || lancamento.detalhes?.documento) && (
                                <div className="flex flex-col md:flex-row md:flex-wrap md:gap-x-4 text-xs text-gray-600 break-words">
                                    {lancamento.detalhes.nome && <span>Pagador no banco: <strong>{lancamento.detalhes.nome}</strong></span>}
                                    {lancamento.detalhes.documento && <span>Documento do banco: <strong>{lancamento.detalhes.documento}</strong></span>}
                                </div>
                            )}
                            <ComprovanteLink url={lancamento.comprovanteUrl} />
                        </div>

                        {opcoes === null ? (
                            erroCarga ? (
                                <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 flex flex-wrap items-center gap-3" role="alert">
                                    <AlertTriangle className="h-4 w-4 shrink-0" />
                                    <span className="flex-1 min-w-[10rem]">Não consegui carregar clientes e categorias.</span>
                                    <button type="button" onClick={carregarOpcoes} className="px-4 py-2 min-h-[44px] md:min-h-0 bg-white border border-red-300 text-red-700 rounded-full font-semibold text-sm">Tentar de novo</button>
                                </div>
                            ) : (
                                <div className="text-center text-gray-500 text-sm py-6 flex items-center justify-center gap-2">
                                    <Loader2 className="h-4 w-4 animate-spin" /> Carregando…
                                </div>
                            )
                        ) : (
                            <>
                                <p className="text-sm text-gray-600">
                                    Use para dinheiro que <strong>não veio de uma venda do app</strong>. Se o cliente pagou um título em aberto, cancele aqui e marque o título em “Buscar…”.
                                </p>

                                <div className="grid grid-cols-[minmax(0,1fr)] md:grid-cols-2 gap-4 items-start">
                                    <div ref={clienteRef} className="min-w-0">
                                        <Campo rotulo="Cliente" obrigatorio erro={mostra('cliente')}>
                                            <ComboBusca
                                                value={form.clienteId}
                                                options={opcoesCliente}
                                                onChange={escolherCliente}
                                                placeholder="Escolha o cliente…"
                                                buscaPlaceholder="Nome ou CNPJ/CPF…"
                                                vazioTexto="Cliente não encontrado. Cadastre em Clientes antes."
                                                invalido={!!mostra('cliente')}
                                                quebraTexto
                                            />
                                        </Campo>
                                    </div>

                                    <Campo rotulo="Histórico (o que foi recebido)" obrigatorio erro={mostra('descricao')}>
                                        <input
                                            ref={descricaoRef}
                                            value={form.descricao}
                                            onChange={set('descricao')}
                                            placeholder="Ex.: Ressarcimento de avaria no transporte"
                                            className={mostra('descricao') ? INPUT_ERRO : INPUT}
                                        />
                                    </Campo>
                                </div>

                                <div className="grid grid-cols-[minmax(0,1fr)] sm:grid-cols-2 md:grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,1.3fr)] gap-4 items-start">
                                    <Campo
                                        className="sm:col-span-2 md:col-span-1"
                                        rotulo="Categoria da receita"
                                        obrigatorio
                                        erro={mostra('categoria')}
                                        ajuda={!categoria ? null : categoria.entraNoResultado
                                            ? 'Vai para “Outras receitas” na DRE e soma no resultado. Não conta como venda.'
                                            : 'Aparece em “Outras receitas” na DRE só como informação: não soma no resultado nem conta como venda.'}
                                    >
                                        {/* o nome da categoria é comprido: quebra em duas linhas em vez de cortar */}
                                        <SelectBusca value={form.categoriaReceitaId} onChange={set('categoriaReceitaId')} className="w-full [&>button]:min-h-[44px] md:[&>button]:min-h-[36px] [&>button>span]:whitespace-normal">
                                            <option value="">Escolha a categoria…</option>
                                            {opcoes.categorias.map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                                        </SelectBusca>
                                    </Campo>

                                    <Campo rotulo="Forma de recebimento" obrigatorio erro={mostra('forma')}>
                                        <SelectBusca value={form.metodoPagamento} onChange={(e) => { setFormaDoBanco(false); set('metodoPagamento')(e); }} className="w-full h-11 md:h-auto">
                                            <option value="">Escolha a forma…</option>
                                            {opcoes.metodosPagamento.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                                        </SelectBusca>
                                        {formaDoBanco && formaValida && <p className="text-xs mt-1"><span className="inline-block px-2 py-0.5 rounded-full bg-mint text-primaryDark font-semibold">sugerido pelo texto do banco</span></p>}
                                    </Campo>
                                    <Campo rotulo="Competência (mês da receita)" obrigatorio erro={mostra('competencia')}>
                                        <SelectBusca value={form.competencia} onChange={set('competencia')} className="w-full h-11 md:h-auto">
                                            <option value="">Escolha o mês…</option>
                                            {meses.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                                        </SelectBusca>
                                        <div className="flex flex-wrap gap-2 mt-2">
                                            {[['Mês do recebimento', mesRecebimento], ['Mês anterior', somaMeses(mesRecebimento, -1)]].map(([nome, ym]) => (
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
                                </div>

                                <Campo rotulo="Observações (opcional)">
                                    <input value={form.observacoes} onChange={set('observacoes')} className={INPUT} />
                                </Campo>

                                <div className="rounded-xl border border-primary/30 bg-mint/40 p-3 text-sm text-gray-800 break-words">
                                    Receita de <strong>R$ {fmt(total)}</strong>{cliente ? <> de <strong>{cliente.label}</strong></> : null} · fica <strong>recebida em {fmtData(lancamento.data)}{contaNome ? ` no ${contaNome}` : ''}</strong> e <strong>conciliada</strong> com esta linha. Não cria pedido nem nota fiscal.
                                </div>

                                <p className="md:hidden text-xs text-gray-600 break-words">
                                    Vai ficar registrado: <strong>{user?.nome || 'você'}</strong> · agora · pela Conciliação Bancária.
                                </p>
                            </>
                        )}
                    </div>

                    {/* Ações presas no rodapé: só o corpo acima rola */}
                    <div className="px-4 md:px-5 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] bg-white border-t border-gray-200 shrink-0 space-y-2">
                        {erroServidor && (
                            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 flex gap-2" role="alert">
                                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                                <span className="min-w-0 break-words">{erroServidor}</span>
                            </div>
                        )}
                        {descartar ? (
                            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                                <p className="text-sm font-semibold text-gray-800 flex-1">Descartar o que foi digitado?</p>
                                <div className="flex gap-2">
                                    <button type="button" autoFocus onClick={continuarEditando} className="flex-1 sm:flex-none px-4 py-2 min-h-[44px] md:min-h-0 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-semibold text-sm">Continuar editando</button>
                                    <button type="button" onClick={onClose} className="flex-1 sm:flex-none px-4 py-2 min-h-[44px] md:min-h-0 bg-red-600 hover:bg-red-700 text-white rounded-full font-semibold text-sm">Descartar</button>
                                </div>
                            </div>
                        ) : (
                            <div className="flex items-center justify-end gap-2">
                                <p className="hidden md:block flex-1 min-w-0 text-xs text-gray-600 break-words">
                                    Vai ficar registrado: <strong>{user?.nome || 'você'}</strong> · agora · pela Conciliação Bancária.
                                </p>
                                <button type="button" onClick={pedirFechar} disabled={salvando} className={BTN_NEUTRO}>Cancelar</button>
                                <button
                                    ref={botaoSalvarRef}
                                    type="submit"
                                    disabled={salvando || !opcoes}
                                    className="flex-1 sm:flex-none px-5 py-2 min-h-[44px] md:min-h-0 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                                >
                                    {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                                    {salvando ? 'Cadastrando…' : 'Cadastrar e conciliar'}
                                </button>
                            </div>
                        )}
                    </div>
                </form>
            </div>
        </div>
    );
};

export default LancarReceitaExtratoModal;
