import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, FileSearch, Search, Loader2, RefreshCw, CheckCircle2, AlertTriangle, Square, Play, Pencil } from 'lucide-react';
import toast from 'react-hot-toast';
import configNotasService from '../../../services/configNotasService';
import { useAuth } from '../../../contexts/AuthContext';
import { useFiltrosSalvos } from '../../../hooks/useFiltrosSalvos';
import SelectBusca from '../../../components/SelectBusca';

// ── Configurações → Notas → "Clientes sem inscrição estadual" (SÓ admin — espelha `checkAdmin` do backend) ──
// Em regime normal (01/01/2027) o ICMS de CNPJ COM inscrição estadual (IE) é 12% e sem IE é 17%; nota emitida como
// "sem IE" para quem tem IE ativa pode ser rejeitada pela SEFAZ. Esta tela lista os CNPJs ativos sem IE no app para
// conferir. A consulta à SEFAZ só SUGERE; gravar é sempre um clique do admin, por cliente.

const UFS = ['AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA', 'PB', 'PE', 'PI', 'PR', 'RJ', 'RN', 'RO', 'RR', 'RS', 'SC', 'SE', 'SP', 'TO'];
const JANELAS = [30, 60, 90, 180, 365];

const fmtMoeda = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtDataIso = (iso) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''));
    return m ? `${m[3]}/${m[2]}/${m[1]}` : null;
};
const nomeRegime = (r) => ({ SIMPLES: 'Simples', MEI: 'MEI', NORMAL: 'Regime normal', DESCONHECIDO: 'Regime desconhecido' }[r] || null);
const soDigitos = (s) => String(s || '').replace(/\D/g, '');
const msgErro = (e, padrao) => e?.response?.data?.error || padrao;
// Cliente sem estado (UF) no cadastro: o servidor nem tenta a SEFAZ e devolve consultaOk:false com este motivo.
// Não é "SEFAZ fora do ar" — só dá para gravar a inscrição digitada à mão.
const semUf = (r) => !!r && !r.consultaOk && /sem UF/i.test(String(r.sugestao?.motivo || ''));

const BadgeRegime = ({ regime }) => {
    const nome = nomeRegime(regime);
    if (!nome) return null;
    return <span className="px-2 py-1 text-xs font-semibold rounded-full bg-gray-100 text-gray-700">{nome}</span>;
};

// Resultado da consulta + ações de gravar (usado igual na tabela e no cartão)
const PainelCliente = ({ c, st, onGravarSefaz, onGravarManual, onAbrirManual, onFecharManual, onMudarManual, gravando }) => {
    if (!st) return null;
    if (st.fase === 'gravado') {
        return (
            <div className="flex items-start gap-2 bg-green-50 border border-green-200 rounded-lg p-3 text-xs text-green-800">
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                <span>Inscrição <span className="font-semibold">{st.ie}</span> gravada{st.origem === 'MANUAL' ? ' (digitada à mão)' : ' (confirmada na SEFAZ)'}. Este cliente já sai com ICMS de contribuinte nas próximas notas.</span>
            </div>
        );
    }
    const r = st.resultado;
    return (
        <div className="space-y-2">
            {st.fase === 'consultando' && (
                <div className="flex items-center gap-2 text-xs text-gray-600"><Loader2 className="h-4 w-4 animate-spin" /> Consultando a SEFAZ…</div>
            )}
            {st.erro && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-700 break-words" role="alert">{st.erro}</div>
            )}
            {semUf(r) && (
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800 break-words">
                    <span className="font-semibold">Cliente sem estado no cadastro.</span> Complete o endereço do cliente ou digite a inscrição à mão. A consulta na SEFAZ não foi feita.
                </div>
            )}
            {r && !r.consultaOk && !semUf(r) && (
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800 break-words">
                    <span className="font-semibold">SEFAZ indisponível agora, tente depois.</span>
                    {r.sugestao?.motivo ? ` Motivo: ${r.sugestao.motivo}.` : ''} Isso <span className="font-semibold">não</span> quer dizer que o cliente não tem inscrição.
                </div>
            )}
            {r && r.consultaOk && r.ieAtual && (
                <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-xs text-blue-800">
                    Alguém já preencheu a inscrição deste cliente ({r.ieAtual}). Atualize a lista.
                </div>
            )}
            {r && r.consultaOk && !r.ieAtual && !r.sugestao?.ie && (
                <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 text-xs text-gray-700">
                    A SEFAZ não encontrou inscrição estadual para este CNPJ{r.sugestao?.motivo ? ` (${r.sugestao.motivo})` : ''}. Pode seguir como cliente sem inscrição (17%).
                </div>
            )}
            {r && r.consultaOk && !r.ieAtual && r.sugestao?.ie && (
                <div className={`border rounded-lg p-3 text-xs ${r.podeGravar ? 'bg-mint/40 border-mint text-gray-800' : 'bg-amber-50 border-amber-200 text-amber-800'}`}>
                    <div>
                        A SEFAZ informa a inscrição <span className="font-bold">{r.sugestao.ie}</span>
                        {r.sugestao.situacao === 'HABILITADO' ? ' — situação: habilitada.' : r.sugestao.situacao === 'NAO_HABILITADO' ? ' — situação: NÃO habilitada.' : '.'}
                        {r.sugestao.razaoSocial ? ` Razão social: ${r.sugestao.razaoSocial}.` : ''}
                    </div>
                    {!r.podeGravar && <div className="mt-1">Inscrição não habilitada: gravar causaria rejeição da nota, por isso não dá para gravar por aqui.</div>}
                    {r.podeGravar && (
                        <button
                            onClick={() => onGravarSefaz(c, r.sugestao.ie)}
                            disabled={gravando}
                            className="mt-2 w-full md:w-auto px-4 py-2.5 min-h-[44px] bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm disabled:opacity-50 inline-flex items-center justify-center gap-2"
                        >
                            {gravando ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                            Gravar inscrição {r.sugestao.ie}
                        </button>
                    )}
                </div>
            )}

            {/* Digitar à mão */}
            {!st.manual ? (
                <button onClick={() => onAbrirManual(c)} className="text-xs font-medium text-primary hover:text-primaryDark inline-flex items-center gap-1 min-h-[44px] md:min-h-0 py-2 md:py-0">
                    <Pencil className="h-3.5 w-3.5" /> Digitar a inscrição à mão
                </button>
            ) : (
                <div className="border border-gray-200 rounded-lg p-3 space-y-2 bg-white">
                    <label className="block text-xs font-medium text-gray-700">Inscrição estadual (só números)</label>
                    <input
                        type="text"
                        inputMode="numeric"
                        value={st.manual.valor}
                        onChange={e => onMudarManual(c, soDigitos(e.target.value).slice(0, 14))}
                        placeholder="Ex.: 255123456"
                        className="w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none"
                    />
                    <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-2">
                        Digitada à mão <span className="font-semibold">não é confirmada na SEFAZ</span>. Se estiver errada, a nota deste cliente pode ser rejeitada.
                    </p>
                    {!st.manual.confirmando ? (
                        <div className="flex gap-2">
                            <button
                                onClick={() => onGravarManual(c, false)}
                                disabled={!/^\d{5,14}$/.test(st.manual.valor)}
                                className="flex-1 md:flex-none px-4 py-2.5 min-h-[44px] bg-primary hover:bg-primaryDark text-white rounded-full font-semibold text-sm disabled:opacity-50"
                            >Gravar à mão</button>
                            <button onClick={() => onFecharManual(c)} className="flex-1 md:flex-none px-4 py-2.5 min-h-[44px] bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm">Cancelar</button>
                        </div>
                    ) : (
                        <div className="space-y-2">
                            <div className="text-xs font-semibold text-gray-800">Confirma gravar a inscrição {st.manual.valor} para {c.nome}, sem conferência da SEFAZ?</div>
                            <div className="flex gap-2">
                                <button onClick={() => onGravarManual(c, true)} disabled={gravando} className="flex-1 md:flex-none px-4 py-2.5 min-h-[44px] bg-primary hover:bg-primaryDark text-white rounded-full font-semibold text-sm disabled:opacity-50 inline-flex items-center justify-center gap-2">
                                    {gravando && <Loader2 className="h-4 w-4 animate-spin" />} Sim, gravar
                                </button>
                                <button onClick={() => onMudarManual(c, st.manual.valor, false)} disabled={gravando} className="flex-1 md:flex-none px-4 py-2.5 min-h-[44px] bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm">Voltar</button>
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

const ClientesSemIe = () => {
    const { user } = useAuth();
    const ehAdmin = !!user?.permissoes?.admin;

    // Filtros que a pessoa quer ver de novo ao reabrir. Busca por texto NÃO é salva.
    const [filtros, setFiltros] = useFiltrosSalvos('clientes-sem-ie', { uf: '', dias: 90, ocultarConfirmados: false });
    const [busca, setBusca] = useState('');
    const [buscaAplicada, setBuscaAplicada] = useState('');

    const [dados, setDados] = useState(null);
    const [carregando, setCarregando] = useState(true);
    const [erroLista, setErroLista] = useState('');
    const reqId = useRef(0);

    // uuid → { fase: 'consultando'|'resultado'|'gravando'|'gravado', resultado, erro, manual: {valor, confirmando}, ie, origem }
    const [estado, setEstado] = useState({});
    const patch = (uuid, p) => setEstado(e => ({ ...e, [uuid]: { ...(e[uuid] || {}), ...p } }));

    // Consultar todos
    const [lote, setLote] = useState(null);       // { atual, total } | null
    const parar = useRef(false);
    const montado = useRef(true);
    // Espelho do estado para o laço da rodada ler o valor ATUAL (a closure do laço fica velha)
    const estadoRef = useRef({});
    estadoRef.current = estado;

    // Saiu da tela: a rodada "Consultar todos" para (no máximo termina a consulta que já estava a caminho)
    useEffect(() => {
        montado.current = true;
        return () => { montado.current = false; parar.current = true; };
    }, []);

    useEffect(() => {
        const t = setTimeout(() => setBuscaAplicada(busca.trim()), 350);
        return () => clearTimeout(t);
    }, [busca]);

    const carregar = useCallback(async () => {
        const id = ++reqId.current;
        setCarregando(true);
        setErroLista('');
        try {
            const d = await configNotasService.listarClientesSemIe({
                dias: filtros.dias, uf: filtros.uf || undefined, busca: buscaAplicada || undefined,
                ocultarConfirmados: filtros.ocultarConfirmados ? 1 : undefined,
            });
            if (id !== reqId.current) return;
            setDados(d);
        } catch (e) {
            if (id !== reqId.current) return;
            setErroLista(msgErro(e, 'Não foi possível carregar a lista agora.'));
        } finally {
            if (id === reqId.current) setCarregando(false);
        }
    }, [filtros.dias, filtros.uf, filtros.ocultarConfirmados, buscaAplicada]);

    useEffect(() => { if (ehAdmin) carregar(); }, [carregar, ehAdmin]);

    // Devolve a resposta do servidor; em falha devolve { falhou: true, status } (status 0 = sem resposta/rede);
    // se o cliente já foi gravado, devolve { ignorado: true } e não mexe na linha ("Resolvido ✓" nunca é sobrescrito).
    const consultar = async (c, { silencioso = false } = {}) => {
        if (estadoRef.current[c.clienteUuid]?.fase === 'gravado') return { ignorado: true };
        patch(c.clienteUuid, { fase: 'consultando', erro: '', resultado: null });
        try {
            const r = await configNotasService.consultarIeCliente(c.clienteUuid);
            if (estadoRef.current[c.clienteUuid]?.fase === 'gravado') return { ignorado: true };
            patch(c.clienteUuid, { fase: 'resultado', resultado: r, erro: '' });
            return r;
        } catch (e) {
            if (estadoRef.current[c.clienteUuid]?.fase === 'gravado') return { ignorado: true };
            patch(c.clienteUuid, { fase: 'resultado', erro: msgErro(e, 'Não foi possível consultar agora. Tente de novo.') });
            if (!silencioso) toast.error(msgErro(e, 'Não foi possível consultar agora.'));
            return { falhou: true, status: e?.response?.status || 0 };
        }
    };

    const gravar = async (c, ie, origem) => {
        patch(c.clienteUuid, { gravando: true, erro: '' });
        try {
            const r = await configNotasService.gravarIeCliente(c.clienteUuid, ie, origem);
            patch(c.clienteUuid, { fase: 'gravado', gravando: false, ie: r?.inscricaoEstadual || ie, origem, manual: null });
            toast.success(`Inscrição gravada para ${c.nome}.`);
        } catch (e) {
            // 409 (SEFAZ não confirma / já tem IE / outra pessoa gravou antes), 400 (ex.: origem SEFAZ sem UF) e
            // 502 (SEFAZ fora): mensagem do servidor, sem gravar nada
            const msg = msgErro(e, 'Não foi possível gravar agora.');
            patch(c.clienteUuid, { gravando: false, erro: msg });
            toast.error(msg, { duration: 7000 });
            // Corrida: outra pessoa gravou antes — a lista está velha, recarrega para o cliente sair dela
            if (e?.response?.status === 409 && /Outra pessoa/i.test(msg)) carregar();
        }
    };

    const gravarSefaz = (c, ie) => gravar(c, ie, 'SEFAZ');
    const gravarManual = (c, confirmado) => {
        const st = estado[c.clienteUuid];
        if (!st?.manual) return;
        if (!confirmado) { patch(c.clienteUuid, { manual: { ...st.manual, confirmando: true } }); return; }
        gravar(c, st.manual.valor, 'MANUAL');
    };

    const consultarTodos = async () => {
        const lista = (dados?.clientes || []).filter(c => estado[c.clienteUuid]?.fase !== 'gravado');
        if (!lista.length) return;
        parar.current = false;
        let falhasSeguidas = 0, comIe = 0, indisponiveis = 0, semEstado = 0, pulados = 0, feitos = 0;
        setLote({ atual: 0, total: lista.length });
        for (const c of lista) {
            if (parar.current) break;
            // gravado pelo admin durante a rodada: não consulta de novo
            if (estadoRef.current[c.clienteUuid]?.fase === 'gravado') continue;
            setLote({ atual: feitos + 1, total: lista.length });
            const r = await consultar(c, { silencioso: true });
            if (r?.ignorado) continue;
            feitos++;
            if (r?.falhou && r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) {
                // o servidor recusou ESTE cliente (ex.: CNPJ alfanumérico): problema do cadastro, não da SEFAZ.
                // Mensagem já está na linha; não conta para as 3 falhas seguidas.
                pulados++;
            } else if (semUf(r)) {
                // cadastro incompleto não é falha da SEFAZ: não conta para a regra das 3 falhas seguidas
                semEstado++;
            } else if (!r || r.falhou || !r.consultaOk) {
                indisponiveis++; falhasSeguidas++;
                if (falhasSeguidas >= 3) { toast.error('A SEFAZ não está respondendo — parei por aqui. Tente de novo mais tarde.'); break; }
            } else {
                falhasSeguidas = 0;
                if (r.podeGravar) comIe++;
            }
        }
        if (!montado.current) return;   // admin saiu da tela: sem aviso solto em outra página
        setLote(null);
        toast(`Consulta concluída: ${feitos} consultado(s), ${comIe} com inscrição habilitada para gravar${indisponiveis ? `, ${indisponiveis} sem resposta da SEFAZ` : ''}${semEstado ? `, ${semEstado} sem estado no cadastro` : ''}${pulados ? `, ${pulados} não puderam ser consultados automaticamente (veja o aviso em cada cliente; confira à mão)` : ''}. Nada foi gravado.`, { duration: 9000 });
    };

    if (!ehAdmin) {
        return <div className="p-8 text-center text-red-600 font-bold">Acesso Negado a esta tela.</div>;
    }

    const clientes = dados?.clientes || [];
    const rodando = !!lote;
    const painelProps = {
        onGravarSefaz: gravarSefaz,
        onGravarManual: gravarManual,
        onAbrirManual: (c) => patch(c.clienteUuid, { manual: { valor: '', confirmando: false } }),
        onFecharManual: (c) => patch(c.clienteUuid, { manual: null }),
        onMudarManual: (c, valor, confirmando = false) => patch(c.clienteUuid, { manual: { valor, confirmando } }),
    };

    const botaoConsultar = (c) => {
        const st = estado[c.clienteUuid];
        const ocupado = st?.fase === 'consultando';
        if (st?.fase === 'gravado') return <span className="px-2 py-1 text-xs font-semibold rounded-full bg-green-100 text-green-800">Resolvido ✓</span>;
        return (
            <button
                onClick={() => consultar(c)}
                disabled={ocupado || rodando}
                className="w-full md:w-auto px-4 py-2.5 md:py-1.5 min-h-[44px] md:min-h-0 bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-sm disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
                {ocupado ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                {st?.resultado ? 'Consultar de novo' : 'Consultar na SEFAZ'}
            </button>
        );
    };

    const temPainel = (c) => {
        const st = estado[c.clienteUuid];
        return !!st && (st.fase === 'consultando' || st.fase === 'gravado' || st.resultado || st.erro || st.manual);
    };

    return (
        <div className="p-3 md:p-6 max-w-full overflow-x-hidden space-y-4">
            {/* Topo */}
            <div className="flex items-center gap-2">
                <Link to="/admin/config" className="p-2 -ml-2 rounded-full text-gray-500 hover:bg-gray-100 min-h-[44px] min-w-[44px] inline-flex items-center justify-center" aria-label="Voltar para Configurações">
                    <ArrowLeft className="h-5 w-5" />
                </Link>
                <div className="bg-mint p-1.5 md:p-2 rounded-lg"><FileSearch className="h-4 w-4 md:h-5 md:w-5 text-primary" /></div>
                <h1 className="text-lg md:text-2xl font-bold text-gray-900 truncate">Clientes sem inscrição estadual</h1>
            </div>

            <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4 text-sm text-gray-600 leading-snug">
                A partir de 01/01/2027 o ICMS da nota depende da inscrição estadual do cliente:
                <span className="font-semibold"> CNPJ com inscrição ativa paga 12%</span> e <span className="font-semibold">sem inscrição paga 17%</span>.
                Hoje, nota emitida como "sem inscrição" para quem tem inscrição ativa pode ser <span className="font-semibold">rejeitada pela SEFAZ</span>.
                Consulte cada cliente abaixo; o sistema só <span className="font-semibold">sugere</span> — nada é gravado sem o seu clique.
            </div>

            {/* KPIs */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {[
                    ['Sem inscrição (CNPJ ativos)', dados?.totalSemIe],
                    ['Na lista, com os filtros', dados?.total],
                    [`Compraram nos últimos ${dados?.janelaDias ?? filtros.dias} dias`, dados?.comFaturamentoNaJanela],
                    ['Faturamento desses clientes', dados ? fmtMoeda(dados.faturamentoNaJanela) : null],
                ].map(([rotulo, valor]) => (
                    <div key={rotulo} className="bg-white rounded-xl border border-gray-200 shadow-sm p-3 md:p-4 min-w-0">
                        <div className="text-xs text-gray-500 leading-tight">{rotulo}</div>
                        <div className="text-lg md:text-2xl font-bold text-gray-900 mt-1 break-words">{valor ?? '—'}</div>
                    </div>
                ))}
            </div>

            {/* Filtros */}
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-3 md:p-4 space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                    <div className="md:col-span-2">
                        <label className="block text-xs font-medium text-gray-600 mb-1">Buscar (nome, CNPJ, cidade)</label>
                        <input
                            type="text"
                            value={busca}
                            onChange={e => setBusca(e.target.value)}
                            disabled={rodando}
                            placeholder="Digite para buscar"
                            className="w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none disabled:bg-gray-100 disabled:opacity-60"
                        />
                    </div>
                    <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">Estado (UF)</label>
                        <SelectBusca value={filtros.uf} onChange={e => setFiltros(f => ({ ...f, uf: e.target.value }))} disabled={rodando} className="w-full">
                            <option value="">Todos</option>
                            {UFS.map(u => <option key={u} value={u}>{u}</option>)}
                        </SelectBusca>
                    </div>
                    <div>
                        <label className="block text-xs font-medium text-gray-600 mb-1">Compras dos últimos</label>
                        <SelectBusca value={String(filtros.dias)} onChange={e => setFiltros(f => ({ ...f, dias: Number(e.target.value) }))} disabled={rodando} className="w-full">
                            {JANELAS.map(d => <option key={d} value={String(d)}>{d} dias</option>)}
                        </SelectBusca>
                    </div>
                </div>
                <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                    <label className="flex items-center gap-2 text-sm text-gray-700 min-h-[44px] md:min-h-0 cursor-pointer">
                        <input
                            type="checkbox"
                            checked={!!filtros.ocultarConfirmados}
                            onChange={e => setFiltros(f => ({ ...f, ocultarConfirmados: e.target.checked }))}
                            disabled={rodando}
                            className="h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
                        />
                        Ocultar quem já foi confirmado como sem inscrição
                    </label>
                    <div className="flex flex-col md:flex-row gap-2">
                        <button
                            onClick={carregar}
                            disabled={carregando || rodando}
                            className="px-4 py-2.5 md:py-2 min-h-[44px] bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm disabled:opacity-50 inline-flex items-center justify-center gap-2"
                        >
                            <RefreshCw className={`h-4 w-4 ${carregando ? 'animate-spin' : ''}`} /> Atualizar lista
                        </button>
                        {!rodando ? (
                            <button
                                onClick={consultarTodos}
                                disabled={carregando || !clientes.length}
                                className="px-4 py-2.5 md:py-2 min-h-[44px] bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm disabled:opacity-50 inline-flex items-center justify-center gap-2"
                            >
                                <Play className="h-4 w-4" /> Consultar todos da tela ({clientes.filter(c => estado[c.clienteUuid]?.fase !== 'gravado').length})
                            </button>
                        ) : (
                            <button
                                onClick={() => { parar.current = true; }}
                                className="px-4 py-2.5 md:py-2 min-h-[44px] bg-red-600 hover:bg-red-700 text-white rounded-full font-semibold text-sm inline-flex items-center justify-center gap-2"
                            >
                                <Square className="h-4 w-4" /> Parar ({lote.atual} de {lote.total})
                            </button>
                        )}
                    </div>
                </div>
                {rodando && (
                    <div>
                        <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                            <div className="h-full bg-primary origin-left transition-transform" style={{ width: '100%', transform: `scaleX(${lote.total ? lote.atual / lote.total : 0})` }} />
                        </div>
                        <div className="text-xs text-gray-500 mt-1">Consultando um por vez, com pausa entre eles para não sobrecarregar a SEFAZ. Nada é gravado sozinho.</div>
                    </div>
                )}
            </div>

            {/* Lista */}
            {erroLista ? (
                <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-sm text-red-700" role="alert">{erroLista}</div>
            ) : carregando && !dados ? (
                <div className="text-sm text-gray-500 flex items-center gap-2 p-4"><Loader2 className="h-4 w-4 animate-spin" /> Carregando…</div>
            ) : !clientes.length ? (
                <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-8 text-center text-sm text-gray-500">
                    Nenhum cliente encontrado com esses filtros.
                </div>
            ) : (
                <div className={`bg-white rounded-xl border border-gray-200 shadow-sm ${carregando ? 'opacity-60' : ''}`}>
                    <div className="flex items-center gap-2 px-4 md:px-5 py-3.5 border-b border-gray-100">
                        <AlertTriangle className="h-4 w-4 text-primary" />
                        <span className="text-xs font-bold uppercase tracking-widest text-gray-600">{clientes.length} CLIENTE(S) — MAIOR FATURAMENTO PRIMEIRO</span>
                    </div>

                    {/* Mobile: cartões */}
                    <div className="md:hidden space-y-3 p-3">
                        {clientes.map(c => (
                            <div key={c.clienteUuid} className="bg-white rounded-xl border border-gray-200 shadow-sm p-4 space-y-2">
                                <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                        <div className="font-semibold text-gray-900 break-words">{c.nome}</div>
                                        {c.nomeFantasia && c.nomeFantasia !== c.nome && <div className="text-xs text-gray-500 break-words">{c.nomeFantasia}</div>}
                                    </div>
                                    <BadgeRegime regime={c.regimeTributario} />
                                </div>
                                <div className="text-xs text-gray-500">CNPJ {c.cnpjFormatado}{c.cidade ? ` · ${c.cidade}` : ''}{c.uf ? `/${c.uf}` : ''}</div>
                                <div className="grid grid-cols-2 gap-2 text-xs">
                                    <div><div className="text-gray-500">Faturamento ({dados.janelaDias}d)</div><div className="font-semibold text-gray-900">{fmtMoeda(c.faturamentoRecente)}</div></div>
                                    <div><div className="text-gray-500">Último pedido</div><div className="font-semibold text-gray-900">{c.ultimoPedido ? `${fmtDataIso(c.ultimoPedido.data) || '—'}${c.ultimoPedido.numero != null ? ` · #${c.ultimoPedido.numero}` : ''}` : 'sem compra'}</div></div>
                                </div>
                                {c.vendedorNome && <div className="text-xs text-gray-500">Vendedor: {c.vendedorNome}</div>}
                                {c.naoContribuinteConfirmado && <span className="inline-block px-2 py-1 text-xs font-semibold rounded-full bg-blue-100 text-blue-800">Já confirmado como sem inscrição</span>}
                                {botaoConsultar(c)}
                                {temPainel(c) && <PainelCliente c={c} st={estado[c.clienteUuid]} gravando={!!estado[c.clienteUuid]?.gravando} {...painelProps} />}
                            </div>
                        ))}
                    </div>

                    {/* Desktop: tabela */}
                    <div className="hidden md:block overflow-x-auto">
                        <table className="min-w-full divide-y divide-gray-200">
                            <thead className="bg-gray-50">
                                <tr>
                                    {['Cliente', 'Vendedor', 'Último pedido', `Faturamento (${dados.janelaDias}d)`, 'Regime', 'Ação'].map(h => (
                                        <th key={h} className="px-5 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wide">{h}</th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody className="bg-white divide-y divide-gray-200 text-sm">
                                {clientes.map(c => (
                                    <React.Fragment key={c.clienteUuid}>
                                        <tr className="hover:bg-gray-50 align-top">
                                            <td className="px-5 py-3 text-gray-900 max-w-xs">
                                                <div className="font-semibold break-words">{c.nome}</div>
                                                {c.nomeFantasia && c.nomeFantasia !== c.nome && <div className="text-xs text-gray-500 break-words">{c.nomeFantasia}</div>}
                                                <div className="text-xs text-gray-500">CNPJ {c.cnpjFormatado}{c.cidade ? ` · ${c.cidade}` : ''}{c.uf ? `/${c.uf}` : ''}</div>
                                                {c.naoContribuinteConfirmado && <span className="inline-block mt-1 px-2 py-1 text-xs font-semibold rounded-full bg-blue-100 text-blue-800">Já confirmado como sem inscrição</span>}
                                            </td>
                                            <td className="px-5 py-3 text-gray-700">{c.vendedorNome || '—'}</td>
                                            <td className="px-5 py-3 text-gray-700 whitespace-nowrap">{c.ultimoPedido ? `${fmtDataIso(c.ultimoPedido.data) || '—'}${c.ultimoPedido.numero != null ? ` · #${c.ultimoPedido.numero}` : ''}` : 'sem compra'}</td>
                                            <td className="px-5 py-3 text-gray-900 font-semibold whitespace-nowrap">{fmtMoeda(c.faturamentoRecente)}</td>
                                            <td className="px-5 py-3"><BadgeRegime regime={c.regimeTributario} /></td>
                                            <td className="px-5 py-3">{botaoConsultar(c)}</td>
                                        </tr>
                                        {temPainel(c) && (
                                            <tr className="bg-gray-50/50">
                                                <td colSpan={6} className="px-5 pb-4 pt-1">
                                                    <div className="max-w-2xl"><PainelCliente c={c} st={estado[c.clienteUuid]} gravando={!!estado[c.clienteUuid]?.gravando} {...painelProps} /></div>
                                                </td>
                                            </tr>
                                        )}
                                    </React.Fragment>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </div>
    );
};

export default ClientesSemIe;
