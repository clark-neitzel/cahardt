import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Store, Pencil, Trash2, Map as MapaIcon, MapPin, Lock, AlertTriangle, Loader2, Check, X, Plus, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import localEntregaService, { lojaVale, mensagemErroLocal } from '../../services/localEntregaService';
import CampoCidade from '../CampoCidade';
import SelectBusca from '../SelectBusca';
import ModalPontoLoja, { MiniMapaPonto } from './ModalPontoLoja';
import { nomeDaLoja, resumoLoja, centroDaCidade, dataCurta } from './lojaUtils';

// ─────────────────────────────────────────────────────────────────────────────
// Ficha do cliente → cartão "Outra loja para entrega" (uma por cliente).
//
// Só aparece com a flag `editor` ligada e para quem pode editar o cadastro (podeEditar).
// Só guarda ONDE ENTREGAR: a nota fiscal e a cobrança continuam no endereço do cadastro.
// Não mexe em nada do cadastro do cliente (nem no ponto GPS dele).
// ─────────────────────────────────────────────────────────────────────────────

const UFS = ['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA', 'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'];
const CLASSE_INPUT = 'block w-full min-h-[44px] border border-gray-300 rounded-md px-3 py-2 bg-white text-base md:text-sm text-gray-900 focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none';
const CLASSE_LABEL = 'block text-xs font-medium text-gray-600 mb-0.5';

const texto = (v) => (typeof v === 'string' ? v.trim() : '');
const FORM_VAZIO = { logradouro: '', numero: '', complemento: '', bairro: '', cidade: '', estado: 'SC', cep: '', referencia: '' };

const doForm = (loja) => (loja ? {
    logradouro: loja.logradouro || '', numero: loja.numero || '', complemento: loja.complemento || '',
    bairro: loja.bairro || '', cidade: loja.cidade || '', estado: loja.estado || 'SC',
    cep: String(loja.cep || '').replace(/\D/g, ''), referencia: loja.referencia || '',
} : { ...FORM_VAZIO });

// Moldura padrão de card do sistema (fora do componente: se fosse definida dentro, remontaria a cada letra digitada)
function Moldura({ children, badge }) {
    return (
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm" data-testid="cartao-outra-loja">
            <div className="flex items-center gap-2 px-4 md:px-5 py-3.5 border-b border-gray-100 rounded-t-xl">
                <Store className="h-4 w-4 text-primary shrink-0" />
                <span className="text-xs font-bold uppercase tracking-widest text-gray-600 min-w-0">Outra loja para entrega</span>
                {badge && <span className="ml-auto shrink-0">{badge}</span>}
            </div>
            <div className="p-4 md:p-5">{children}</div>
        </div>
    );
}

// cadastroCidade / cadastroPonto: cidade e ponto GPS do CADASTRO do cliente — só ajudam o mapa a abrir perto (nunca são gravados na loja)
export default function CartaoOutraLoja({ clienteUuid, clienteNome = '', podeEditar = false, cadastroCidade = '', cadastroPonto = '' }) {
    const [flags, setFlags] = useState(null);       // null = ainda lendo
    const [loja, setLoja] = useState(null);         // linha da outra loja (ou null)
    const [carregando, setCarregando] = useState(true);
    const [erroCarga, setErroCarga] = useState(false);
    const [modo, setModo] = useState('ver');        // 'ver' | 'form'
    const [form, setForm] = useState(FORM_VAZIO);
    const [pontoForm, setPontoForm] = useState(null);       // ponto marcado dentro do formulário ("lat,lng")
    const [pontoFormMudou, setPontoFormMudou] = useState(false);
    const [erroForm, setErroForm] = useState('');
    const [salvando, setSalvando] = useState(false);
    const [mapaAberto, setMapaAberto] = useState(false);
    const [remover, setRemover] = useState(null);   // null | { carregando, afetados, erro, removendo }

    // Guardas contra clique repetido (o estado do React só atualiza no próximo render; o ref é síncrono)
    const salvandoRef = useRef(false);
    const removendoRef = useRef(false);
    const cargaRef = useRef(0); // resposta de uma carga antiga (outro cliente / outra tentativa) é descartada

    const carregar = useCallback(async () => {
        const minha = ++cargaRef.current;
        const vivo = () => cargaRef.current === minha;
        setCarregando(true); setErroCarga(false);
        try {
            const cfg = await localEntregaService.config();
            if (!vivo()) return;
            setFlags(cfg);
            if (!cfg.editor || !podeEditar) { setCarregando(false); return; }
            const r = await localEntregaService.obterLoja(clienteUuid);
            if (!vivo()) return;
            setLoja(r && r.localEntrega ? r.localEntrega : null);
        } catch {
            if (vivo()) setErroCarga(true);
        } finally {
            if (vivo()) setCarregando(false);
        }
    }, [clienteUuid, podeEditar]);

    useEffect(() => {
        // trocou de cliente: nada do anterior (formulário aberto, loja, janela de remover) pode sobrar na tela
        setLoja(null); setModo('ver'); setForm(FORM_VAZIO); setPontoForm(null); setPontoFormMudou(false);
        setErroForm(''); setMapaAberto(false); setRemover(null); setSalvando(false);
        salvandoRef.current = false; removendoRef.current = false;
    }, [clienteUuid]);

    useEffect(() => {
        if (clienteUuid) carregar();
        return () => { cargaRef.current++; };
    }, [clienteUuid, carregar]);

    // Não pode editar, flag desligada ou ainda lendo a flag: o cartão não existe na tela
    if (!podeEditar || !flags || !flags.editor) return null;

    const ativa = lojaVale(loja);
    const temPonto = ativa && !!loja.pontoGps;

    const abrirForm = (editando) => {
        setForm(editando ? doForm(loja) : { ...FORM_VAZIO });
        setPontoForm(editando && loja ? (loja.pontoGps || null) : null);
        setPontoFormMudou(false);
        setErroForm('');
        setModo('form');
    };
    const set = (campo, valor) => { setForm(f => ({ ...f, [campo]: valor })); setErroForm(''); };

    // Onde o mapa abre quando ainda não há ponto: a cidade da loja (ponto do cadastro se for a mesma cidade, ou tabela de SC)
    const centroMapa = (cidade, estado) => centroDaCidade({ cidade, estado, pontoCadastro: cadastroPonto, cidadeCadastro: cadastroCidade });

    const salvarLoja = async () => {
        if (salvando || salvandoRef.current) return;
        if (!texto(form.logradouro)) { setErroForm('Informe a rua da outra loja.'); return; }
        if (!texto(form.cidade)) { setErroForm('Escolha a cidade da outra loja.'); return; }
        salvandoRef.current = true;
        setSalvando(true); setErroForm('');
        try {
            const endereco = {
                logradouro: texto(form.logradouro), numero: texto(form.numero), complemento: texto(form.complemento),
                bairro: texto(form.bairro), cidade: texto(form.cidade), estado: texto(form.estado),
                cep: form.cep, referencia: texto(form.referencia),
            };
            if (pontoFormMudou) endereco.pontoGps = pontoForm; // sem mexer no ponto: o servidor decide (texto novo apaga o antigo)
            const r = await localEntregaService.salvarLoja(clienteUuid, endereco);
            setLoja(r.local || null);
            setModo('ver');
            if (r.gravado === false) toast('Nada mudou: a outra loja já estava assim.', { duration: 4000 });
            else toast.success(r.pontoPendente ? 'Outra loja salva. Falta marcar o ponto no mapa.' : 'Outra loja salva.');
        } catch (e) {
            setErroForm(mensagemErroLocal(e, 'Não foi possível salvar a outra loja.'));
        } finally {
            salvandoRef.current = false;
            setSalvando(false);
        }
    };

    // Ponto marcado direto no cartão (loja já guardada): grava na hora
    const gravarPonto = async (ponto) => {
        try {
            const r = await localEntregaService.salvarPontoLoja(clienteUuid, ponto);
            setLoja(r.local || loja);
            toast.success('Ponto da outra loja salvo.');
        } catch (e) {
            throw new Error(mensagemErroLocal(e, 'Não foi possível salvar o ponto.'));
        }
    };

    const pedirRemocao = async () => {
        setRemover({ carregando: true, afetados: [], erro: '', removendo: false, listaFalhou: false });
        try {
            const r = await localEntregaService.obterLoja(clienteUuid, { pendentes: true });
            setRemover({ carregando: false, afetados: Array.isArray(r.pedidosAfetados) ? r.pedidosAfetados : [], erro: '', removendo: false, listaFalhou: false });
        } catch (e) {
            setRemover({ carregando: false, afetados: [], erro: mensagemErroLocal(e, 'Não consegui listar os pedidos que serão afetados.'), removendo: false, listaFalhou: true });
        }
    };

    const confirmarRemocao = async () => {
        if (!remover || remover.removendo || removendoRef.current) return;
        removendoRef.current = true;
        setRemover(r => ({ ...r, removendo: true, erro: '' }));
        try {
            await localEntregaService.removerLoja(clienteUuid);
            setLoja(null);
            setRemover(null);
            setModo('ver');
            toast.success('Outra loja removida. Os pedidos voltaram para o endereço do cadastro.');
        } catch (e) {
            setRemover(r => ({ ...r, removendo: false, erro: mensagemErroLocal(e, 'Não foi possível remover a outra loja.') }));
        } finally {
            removendoRef.current = false;
        }
    };

    if (carregando) {
        return <Moldura><div className="flex items-center justify-center gap-2 py-4 text-sm text-gray-600"><Loader2 className="h-4 w-4 animate-spin" /> Carregando…</div></Moldura>;
    }
    if (erroCarga) {
        return (
            <Moldura>
                <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2.5 flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" /><span>Não foi possível carregar a outra loja deste cliente.</span>
                </div>
                <button type="button" onClick={carregar} className="mt-3 min-h-[44px] px-4 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-sm inline-flex items-center gap-2">
                    <RefreshCw className="h-4 w-4" /> Tentar de novo
                </button>
            </Moldura>
        );
    }

    // ── Formulário (cadastrar / editar) ──
    if (modo === 'form') {
        const editando = ativa;
        return (
            <>
                <Moldura>
                    <div className="flex items-start gap-2 text-xs text-gray-700 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 mb-3">
                        <Lock className="h-4 w-4 shrink-0 mt-px text-gray-500" />
                        <span>Só para entrega. A nota fiscal não é alterada.</span>
                    </div>
                    <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
                        <div className="col-span-2 md:col-span-4">
                            <label className={CLASSE_LABEL} htmlFor="ol-rua">Rua <span className="text-red-600">*</span></label>
                            <input id="ol-rua" type="text" maxLength={200} className={CLASSE_INPUT} value={form.logradouro} onChange={e => set('logradouro', e.target.value)} />
                        </div>
                        <div className="col-span-1 md:col-span-2">
                            <label className={CLASSE_LABEL} htmlFor="ol-num">Número</label>
                            <input id="ol-num" type="text" maxLength={30} className={CLASSE_INPUT} value={form.numero} onChange={e => set('numero', e.target.value)} />
                        </div>
                        <div className="col-span-1 md:col-span-3">
                            <label className={CLASSE_LABEL} htmlFor="ol-comp">Complemento</label>
                            <input id="ol-comp" type="text" maxLength={100} className={CLASSE_INPUT} value={form.complemento} onChange={e => set('complemento', e.target.value)} />
                        </div>
                        <div className="col-span-2 md:col-span-3">
                            <label className={CLASSE_LABEL} htmlFor="ol-bairro">Bairro</label>
                            <input id="ol-bairro" type="text" maxLength={100} className={CLASSE_INPUT} value={form.bairro} onChange={e => set('bairro', e.target.value)} />
                        </div>
                        <div className="col-span-2 md:col-span-3">
                            <label className={CLASSE_LABEL}>Cidade <span className="text-red-600">*</span></label>
                            <CampoCidade value={form.cidade} onChange={(v) => set('cidade', v)} ufSugerida={form.estado || 'SC'} />
                        </div>
                        <div className="col-span-1 md:col-span-1">
                            <label className={CLASSE_LABEL}>UF</label>
                            <SelectBusca className="w-full h-11 md:h-auto" value={form.estado} onChange={e => set('estado', e.target.value)}>
                                <option value="">—</option>
                                {UFS.map(uf => <option key={uf} value={uf}>{uf}</option>)}
                            </SelectBusca>
                        </div>
                        <div className="col-span-1 md:col-span-2">
                            <label className={CLASSE_LABEL} htmlFor="ol-cep">CEP</label>
                            <input id="ol-cep" type="text" inputMode="numeric" maxLength={8} className={CLASSE_INPUT} value={form.cep} onChange={e => set('cep', e.target.value.replace(/\D/g, ''))} />
                        </div>
                        <div className="col-span-2 md:col-span-6">
                            <label className={CLASSE_LABEL} htmlFor="ol-ref">Ponto de referência</label>
                            <input id="ol-ref" type="text" maxLength={500} className={CLASSE_INPUT} value={form.referencia} onChange={e => set('referencia', e.target.value)} placeholder="Ex.: ao lado da farmácia" />
                        </div>
                    </div>

                    <div className="mt-4">
                        <button type="button" onClick={() => setMapaAberto(true)}
                            className="w-full min-h-[44px] px-4 py-2 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-sm inline-flex items-center justify-center gap-2">
                            <MapaIcon className="h-4 w-4" />
                            {pontoForm ? 'Ponto marcado — trocar no mapa' : 'Marcar o ponto no mapa (recomendado)'}
                        </button>
                        <p className="text-xs text-gray-600 mt-1.5">
                            {pontoForm
                                ? (pontoFormMudou ? 'O ponto novo vale quando você salvar a loja.' : 'Já tem ponto marcado.')
                                : 'Com o ponto, o mapa e o motorista vão no lugar certo.'}
                            {editando && !pontoFormMudou && pontoForm ? ' Se mudar a rua ou a cidade e não marcar de novo, o ponto antigo é apagado.' : ''}
                        </p>
                    </div>

                    {erroForm && (
                        <div className="mt-3 text-[13px] bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2.5 flex items-start gap-2" role="alert">
                            <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" /><span>{erroForm}</span>
                        </div>
                    )}

                    <div className="mt-4 flex flex-col-reverse md:flex-row md:justify-end gap-2">
                        <button type="button" onClick={() => setModo('ver')} disabled={salvando}
                            className="min-h-[44px] px-5 py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm">
                            Cancelar
                        </button>
                        <button type="button" onClick={salvarLoja} disabled={salvando}
                            className="min-h-[44px] px-5 py-2 bg-primary hover:bg-primaryDark text-white rounded-full font-semibold text-sm shadow-sm inline-flex items-center justify-center gap-2 disabled:opacity-50">
                            {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                            {salvando ? 'Salvando…' : 'Salvar loja'}
                        </button>
                    </div>
                    <p className="mt-2 text-xs text-gray-600 md:text-right">"Salvar loja" grava na hora e não depende do botão "Salvar Alterações" do cadastro.</p>
                </Moldura>
                <ModalPontoLoja
                    aberto={mapaAberto} onFechar={() => setMapaAberto(false)}
                    titulo={form.cidade ? `Outra loja (${form.cidade})` : 'Outra loja'}
                    pontoAtual={pontoForm} centro={centroMapa(form.cidade, form.estado)}
                    onEscolher={async (p) => { setPontoForm(p); setPontoFormMudou(true); }}
                />
            </>
        );
    }

    // ── Sem loja ──
    if (!ativa) {
        return (
            <Moldura>
                <div className="text-center">
                    <p className="text-sm text-gray-600 mb-3">Nenhuma outra loja cadastrada.</p>
                    <button type="button" onClick={() => abrirForm(false)}
                        className="min-h-[44px] px-5 py-2 bg-primary hover:bg-primaryDark text-white rounded-full font-semibold text-sm shadow-sm inline-flex items-center justify-center gap-2">
                        <Plus className="h-4 w-4" /> Adicionar outra loja
                    </button>
                </div>
            </Moldura>
        );
    }

    // ── Loja guardada ──
    const badge = temPonto
        ? <span className="px-2 py-1 text-xs font-semibold rounded-full bg-green-100 text-green-800 whitespace-nowrap">Ponto marcado</span>
        : <span className="px-2 py-1 text-xs font-semibold rounded-full bg-red-100 text-red-700 whitespace-nowrap">Sem ponto no mapa</span>;

    return (
        <>
            <Moldura badge={badge}>
                <div className="grid grid-cols-1 md:grid-cols-[1.2fr_1fr] gap-4">
                    <div className="min-w-0">
                        <p className="text-[15px] font-extrabold text-gray-900 break-words">{nomeDaLoja(loja)}</p>
                        <p className="text-sm text-gray-900 break-words">{resumoLoja(loja) || '-'}</p>
                        {texto(loja.referencia) && <p className="text-xs text-gray-600 mt-0.5 break-words">Referência: {loja.referencia}</p>}
                        {!temPonto && (
                            <div className="mt-3 flex items-start gap-2 text-xs text-gray-700 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
                                <AlertTriangle className="h-4 w-4 shrink-0 mt-px text-amber-600" />
                                <span>Sem o ponto, a entrega aparece como <b>"sem localização"</b> no mapa.</span>
                            </div>
                        )}
                        <div className="mt-3 flex flex-wrap gap-2">
                            <button type="button" onClick={() => abrirForm(true)}
                                className="min-h-[44px] px-4 py-2 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-sm inline-flex items-center gap-1.5">
                                <Pencil className="h-4 w-4" /> Editar
                            </button>
                            <button type="button" onClick={pedirRemocao}
                                className="min-h-[44px] px-4 py-2 bg-white border border-red-300 text-red-700 hover:bg-red-50 rounded-full font-medium text-sm inline-flex items-center gap-1.5">
                                <Trash2 className="h-4 w-4" /> Remover
                            </button>
                        </div>
                    </div>
                    <div className="min-w-0">
                        {temPonto ? (
                            <>
                                <MiniMapaPonto ponto={loja.pontoGps} />
                                <button type="button" onClick={() => setMapaAberto(true)}
                                    className="mt-2 w-full min-h-[44px] px-4 py-2 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-sm inline-flex items-center justify-center gap-1.5">
                                    <MapaIcon className="h-4 w-4" /> Ajustar ponto no mapa
                                </button>
                            </>
                        ) : (
                            <button type="button" onClick={() => setMapaAberto(true)}
                                className="w-full min-h-[44px] px-4 py-2.5 bg-primary hover:bg-primaryDark text-white rounded-full font-semibold text-sm shadow-sm inline-flex items-center justify-center gap-2">
                                <MapPin className="h-4 w-4" /> Marcar o ponto agora
                            </button>
                        )}
                    </div>
                </div>
            </Moldura>

            <ModalPontoLoja
                aberto={mapaAberto} onFechar={() => setMapaAberto(false)}
                titulo={nomeDaLoja(loja)} pontoAtual={loja.pontoGps || null} centro={centroMapa(loja.cidade, loja.estado)}
                onEscolher={gravarPonto}
            />

            {remover && createPortal(
                <div className="fixed inset-0 z-[9999] flex items-end md:items-center justify-center bg-black/50 p-0 md:p-4" onClick={(e) => e.stopPropagation()}>
                    <div className="bg-white w-full md:max-w-md rounded-t-2xl md:rounded-2xl shadow-xl max-h-[95vh] flex flex-col" role="dialog" aria-modal="true" aria-label="Remover outra loja">
                        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 shrink-0">
                            <p className="text-sm font-bold text-gray-900">Remover a outra loja?</p>
                            <button type="button" onClick={() => setRemover(null)} aria-label="Fechar"
                                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-gray-500 hover:text-gray-700 rounded-full hover:bg-gray-100">
                                <X className="h-5 w-5" />
                            </button>
                        </div>
                        <div className="p-4 space-y-3 overflow-y-auto">
                            <p className="text-sm text-gray-700">
                                <b>{nomeDaLoja(loja)}</b>{clienteNome ? ` de ${clienteNome}` : ''} deixa de valer. Os pedidos ainda não entregues passam a ir para o <b>endereço do cadastro</b>.
                            </p>
                            {remover.carregando ? (
                                <div className="flex items-center gap-2 text-sm text-gray-600 py-2"><Loader2 className="h-4 w-4 animate-spin" /> Conferindo os pedidos…</div>
                            ) : remover.afetados.length > 0 ? (
                                <div className="bg-amber-50 border border-amber-300 rounded-lg px-3 py-2.5">
                                    <p className="text-xs font-bold uppercase tracking-wide text-amber-900 mb-1.5">
                                        {remover.afetados.length === 1 ? '1 pedido vai voltar para o cadastro' : `${remover.afetados.length} pedidos vão voltar para o cadastro`}
                                    </p>
                                    <ul className="space-y-1 max-h-48 overflow-y-auto">
                                        {remover.afetados.map(p => (
                                            <li key={p.id} className="text-sm text-amber-950 flex flex-wrap items-center gap-x-2">
                                                <b>{p.numero != null ? `#${p.numero}` : 'Rascunho (sem número)'}</b>
                                {dataCurta(p.dataVenda) && <span className="text-xs text-amber-900">entrega {dataCurta(p.dataVenda)}</span>}
                                                {p.especial && <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-purple-100 text-purple-700">Especial</span>}
                                                {p.bonificacao && <span className="px-2 py-0.5 text-[11px] font-semibold rounded-full bg-purple-100 text-purple-700">Bonificação</span>}
                                                {p.embarqueNumero != null && <span className="text-xs">já está na carga #{p.embarqueNumero}</span>}
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            ) : !remover.erro ? (
                                <p className="text-sm text-gray-600">Nenhum pedido pendente aponta para esta loja.</p>
                            ) : null}
                            {remover.erro && (
                                <div className="text-[13px] bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2.5 flex items-start gap-2" role="alert">
                                    <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" /><span>{remover.erro}</span>
                                </div>
                            )}
                            <div className="flex flex-col-reverse md:flex-row gap-2 pt-1">
                                <button type="button" onClick={() => setRemover(null)} disabled={remover.removendo}
                                    className="flex-1 min-h-[44px] px-4 py-2 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm">
                                    Cancelar
                                </button>
                                {remover.listaFalhou && !remover.carregando ? (
                                    <button type="button" onClick={pedirRemocao}
                                        className="flex-1 min-h-[44px] px-4 py-2 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-sm">
                                        Conferir de novo
                                    </button>
                                ) : (
                                    <button type="button" onClick={confirmarRemocao} disabled={remover.carregando || remover.removendo}
                                        className="flex-1 min-h-[44px] px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-full font-semibold text-sm inline-flex items-center justify-center gap-2 disabled:opacity-50">
                                        {remover.removendo ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                                        {remover.removendo ? 'Removendo…' : 'Remover loja'}
                                    </button>
                                )}
                            </div>
                        </div>
                    </div>
                </div>,
                document.body
            )}
        </>
    );
}
