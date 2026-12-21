import React, { useEffect, useMemo, useState } from 'react';
import { Landmark, Loader2, Save, RotateCcw, CalendarClock, AlertTriangle } from 'lucide-react';
import toast from 'react-hot-toast';
import configNotasService from '../../../services/configNotasService';
import SelectBusca from '../../../components/SelectBusca';

// ── Card "NF-e a partir de 2027 — regime normal" (Configurações → Notas) ──
// Parâmetros fiscais lidos a CADA emissão pelo backend (chave `nfe_reforma_aliquotas`): mexer aqui muda o imposto das
// notas de 2027 sem publicar nada. O REGIME (Simples × normal) NÃO é editável: a virada é por data, só leitura.
// Permissão (espelha o backend): admin ou configuracoes.edit — quem monta o componente já passou por esse teste.

const CAMPOS_NUM = ['icmsContribuinte', 'icmsConsumidorFinal', 'icmsIsento', 'cbs', 'ibsUf', 'ibsMun', 'reducao'];
const CAMPOS_COD = ['cst', 'cClassTrib', 'pisCofinsCst', 'pisCofinsCstDevolucao'];

const fmtDataSimples = (iso) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ''));
    return m ? `${m[3]}/${m[2]}/${m[1]}` : null;
};
const fmtDataHora = (d) => d
    ? new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : null;

// 10.4 → "10,4" ; 0.05 → "0,05"
const numParaTexto = (n) => (n == null || n === '' ? '' : String(n).replace('.', ','));
// "10,4" → 10.4 ; vazio/ inválido → NaN
const textoParaNum = (t) => {
    const s = String(t ?? '').replace(',', '.').trim();
    return s === '' ? NaN : Number(s);
};
// 4,16 (sem zeros sobrando, até 4 casas) → "4,16"
const fmtPct = (n) => (Number.isFinite(n) ? `${(Math.round(n * 10000) / 10000).toLocaleString('pt-BR', { maximumFractionDigits: 4 })}%` : '—');

const efetivoParaForm = (ef) => ({
    ...Object.fromEntries(CAMPOS_NUM.map(c => [c, numParaTexto(ef?.[c])])),
    ...Object.fromEntries(CAMPOS_COD.map(c => [c, String(ef?.[c] ?? '')])),
    ncms: (ef?.ncmsComReducao || []).join('\n'),
    baseExcluiIcms: !!ef?.baseIbsCbsExcluiIcms,
});

const ncmsDoTexto = (t) => String(t || '').split(/[\n,;]+/).map(s => s.trim()).filter(Boolean);

// Monta o corpo do PUT só com o que mudou em relação ao valor efetivo (o backend também aceita parcial).
function diffParaEnvio(form, ef) {
    const out = {};
    for (const c of CAMPOS_NUM) {
        if (ef[c] === undefined) continue;   // servidor sem este campo (ex.: `icmsIsento` em versão antiga): não envia
        const n = textoParaNum(form[c]);
        // inválido vai como veio (texto) para o servidor devolver o erro do campo; válido só se mudou
        if (!Number.isFinite(n)) out[c] = form[c];
        else if (n !== Number(ef[c])) out[c] = n;
    }
    for (const c of CAMPOS_COD) if (String(form[c]).trim() !== String(ef[c])) out[c] = String(form[c]).trim();
    const ncms = ncmsDoTexto(form.ncms);
    const atuais = (ef.ncmsComReducao || []);
    const normal = ncms.map(n => n.replace(/\D/g, ''));
    if (ncms.length !== atuais.length || normal.some((n, i) => n !== atuais[i])) out.ncmsComReducao = ncms;
    if (form.baseExcluiIcms !== !!ef.baseIbsCbsExcluiIcms) out.baseIbsCbsExcluiIcms = form.baseExcluiIcms;
    return out;
}

const inputCls = (erro) => `w-full border rounded px-3 py-2 text-sm focus:ring-1 focus:outline-none ${erro ? 'border-red-400 focus:border-red-500 focus:ring-red-500' : 'border-gray-300 focus:border-primary focus:ring-primary'}`;

const Campo = ({ rotulo, ajuda, erro, children }) => (
    <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">{rotulo}</label>
        {children}
        {erro ? <p className="text-xs text-red-600 mt-1" role="alert">{erro}</p>
            : ajuda ? <p className="text-xs text-gray-500 mt-1">{ajuda}</p> : null}
    </div>
);

const ReformaAliquotasCard = () => {
    const [dados, setDados] = useState(null);        // resposta do GET
    const [erroCarga, setErroCarga] = useState(false);
    const [form, setForm] = useState(null);
    const [errosCampo, setErrosCampo] = useState({}); // { campo: mensagem } (cliente + servidor)
    const [erroGeral, setErroGeral] = useState('');
    const [salvando, setSalvando] = useState(false);
    const [confirmaRestaurar, setConfirmaRestaurar] = useState(false);
    // O isento "herdado" do CPF só deixa de espelhar o CPF quando o usuário mexe no próprio campo (e só aí ele é enviado).
    const [isentoMexido, setIsentoMexido] = useState(false);

    // `aposSalvar`: o PUT já deu certo — se reler falhar, NÃO trocar o card pelo estado de erro (os valores salvos continuam na tela)
    const carregar = async ({ aposSalvar = false } = {}) => {
        try {
            const d = await configNotasService.getReformaAliquotas();
            setDados(d || {});
            setForm(efetivoParaForm(d?.efetivo));
            setIsentoMexido(false);
            setErroCarga(false);
            return true;
        } catch {
            if (!aposSalvar) setErroCarga(true);
            return false;
        }
    };
    useEffect(() => { carregar(); }, []);

    const mudar = (campo, valor) => {
        setForm(f => ({ ...f, [campo]: valor }));
        setErrosCampo(e => { if (!e[campo]) return e; const n = { ...e }; delete n[campo]; return n; });
        setErroGeral('');
        setConfirmaRestaurar(false);
    };

    // Alíquotas efetivas (já com a redução) em tempo real — mesma conta do servidor: aliquota × (1 − redução/100)
    const efetivas = useMemo(() => {
        if (!form) return null;
        const red = textoParaNum(form.reducao);
        const f = (c) => {
            const a = textoParaNum(form[c]);
            return Number.isFinite(a) && Number.isFinite(red) ? Math.round(a * (1 - red / 100) * 10000) / 10000 : NaN;
        };
        const cbs = f('cbs'), uf = f('ibsUf'), mun = f('ibsMun');
        return { cbs, uf, mun, total: cbs + uf + mun };
    }, [form]);

    const validarLocal = () => {
        const erros = {};
        const lim = dados?.limites || {};
        for (const c of CAMPOS_NUM) {
            if (dados?.efetivo?.[c] === undefined) continue;   // campo que o servidor não conhece: não valida
            const n = textoParaNum(form[c]);
            // limites vêm do servidor (ICMS mínimo 1, por exemplo); sem limites carregados, quem decide é o servidor
            const { min, max, rotulo = c } = lim[c] || {};
            const fmtLim = (v) => String(v).replace('.', ',');
            if (!Number.isFinite(n)) erros[c] = `${rotulo}: informe um número (ex.: 12 ou 10,4).`;
            else if ((min != null && n < min) || (max != null && n > max)) {
                erros[c] = `${rotulo}: deve ficar entre ${min != null ? fmtLim(min) : '0'} e ${max != null ? fmtLim(max) : '100'}.`;
            }
        }
        if (!/^\d{3}$/.test(form.cst.trim())) erros.cst = 'CST do IBS/CBS: deve ter exatamente 3 dígitos.';
        if (!/^\d{6}$/.test(form.cClassTrib.trim())) erros.cClassTrib = 'Classificação tributária: deve ter exatamente 6 dígitos.';
        if (!ncmsDoTexto(form.ncms).length) erros.ncmsComReducao = 'Informe ao menos um NCM.';
        return erros;
    };

    // Aplica o erro do servidor: `erros: [{ campo, mensagem }]` → por campo; sem campo conhecido → mensagem geral
    const aplicarErroServidor = (e) => {
        const lista = e.response?.data?.erros;
        const porCampo = {};
        let geral = '';
        if (Array.isArray(lista) && lista.length) {
            for (const it of lista) {
                if (it?.campo && it.campo !== '(corpo)') porCampo[it.campo] = it.mensagem;
                else geral += `${it?.mensagem || ''} `;
            }
        } else {
            geral = e.response?.data?.error || 'Não foi possível salvar. Tente de novo.';
        }
        setErrosCampo(porCampo);
        setErroGeral(geral.trim());
    };

    const enviar = async (corpo, msgSucesso) => {
        setSalvando(true);
        setErroGeral('');
        try {
            const res = await configNotasService.setReformaAliquotas(corpo);
            toast.success(msgSucesso(res));
            setErrosCampo({});
            const releu = await carregar({ aposSalvar: true });
            if (!releu) {
                // Salvou, mas não deu para reler: o que foi enviado vira o valor de referência (evita mostrar "alterado" à toa)
                setDados(d => (d ? { ...d, efetivo: { ...d.efetivo, ...corpo, ...(corpo.ncmsComReducao ? { ncmsComReducao: corpo.ncmsComReducao.map(n => String(n).replace(/\D/g, '')) } : {}) } } : d));
                toast('Os valores foram salvos, mas não consegui reler agora. Recarregue a página para conferir.', { duration: 7000 });
            }
        } catch (e) {
            aplicarErroServidor(e);
            toast.error('Não salvou — confira os campos em vermelho.');
        } finally {
            setSalvando(false);
            setConfirmaRestaurar(false);
        }
    };

    const salvar = async () => {
        if (salvando || !dados) return;
        const erros = validarLocal();
        if (Object.keys(erros).length) { setErrosCampo(erros); setErroGeral(''); toast.error('Corrija os campos em vermelho.'); return; }
        const corpo = diffParaEnvio(form, dados.efetivo);
        if (!Object.keys(corpo).length) { toast('Nada mudou — não há o que salvar.'); return; }
        await enviar(corpo, () => 'Salvo! Vale para as próximas notas de regime normal.');
    };

    const restaurarPadrao = async () => {
        if (salvando || !dados?.padrao) return;
        const p = dados.padrao;
        await enviar({
            ...Object.fromEntries(CAMPOS_NUM.filter(c => p[c] !== undefined).map(c => [c, p[c]])),
            ...Object.fromEntries(CAMPOS_COD.map(c => [c, p[c]])),
            ncmsComReducao: p.ncmsComReducao,
            baseIbsCbsExcluiIcms: p.baseIbsCbsExcluiIcms,
        }, () => 'Valores padrão restaurados.');
    };

    const regime = dados?.regime;
    const cstOpcoes = dados?.pisCofinsCstValidos || [];
    const alterado = useMemo(() => (dados && form ? Object.keys(diffParaEnvio(form, dados.efetivo)).length > 0 : false), [dados, form]);

    return (
        <div id="nfe-2027-regime-normal" className="bg-white rounded-xl border border-gray-200 shadow-sm scroll-mt-4">
            <div className="flex items-center gap-2 px-5 py-3.5 border-b border-gray-100">
                <Landmark className="h-4 w-4 text-primary" />
                <span className="text-xs font-bold uppercase tracking-widest text-gray-600">NF-E A PARTIR DE 2027 — REGIME NORMAL</span>
            </div>
            <div className="p-4 md:p-5 space-y-4">
                {erroCarga ? (
                    <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800">
                        Não foi possível consultar os parâmetros fiscais de 2027 agora. Recarregue a página para tentar de novo.
                    </div>
                ) : !dados || !form ? (
                    <div className="text-sm text-gray-500 flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Carregando…</div>
                ) : (
                    <>
                        <p className="text-sm text-gray-600 leading-snug">
                            A partir de <span className="font-semibold">01/01/2027</span> a empresa deixa o Simples Nacional e a nota passa a destacar ICMS, IBS e CBS.
                            Os valores abaixo são usados pelo sistema <span className="font-semibold">na hora de emitir cada nota</span> — dá para ajustar aqui sem esperar uma atualização do app.
                        </p>

                        {/* Regime em vigor (somente leitura) */}
                        <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 grid grid-cols-1 md:grid-cols-2 gap-3">
                            <div className="min-w-0">
                                <div className="text-xs text-gray-500">Regime em vigor hoje (somente leitura)</div>
                                <div className="flex items-center gap-2 flex-wrap mt-1">
                                    <span className={`px-2.5 py-1 text-sm font-bold rounded-full ${regime?.vigenteHoje === 'normal' ? 'bg-purple-100 text-purple-700' : 'bg-green-100 text-green-800'}`}>
                                        {regime?.vigenteHoje === 'normal' ? 'Regime normal' : 'Simples Nacional'}
                                    </span>
                                    {regime?.crt != null && <span className="text-xs text-gray-500">código de regime (CRT) {regime.crt}</span>}
                                </div>
                            </div>
                            <div className="flex items-start gap-2 min-w-0">
                                <CalendarClock className="h-4 w-4 text-gray-500 mt-1 shrink-0" />
                                <div>
                                    <div className="text-xs text-gray-500">A nota muda sozinha de regime em</div>
                                    <div className="text-base font-bold text-gray-900">{fmtDataSimples(regime?.dataVirada) || '—'}</div>
                                    <div className="text-xs text-gray-500">Não é preciso fazer nada nessa data.</div>
                                </div>
                            </div>
                        </div>

                        <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-800 leading-snug flex gap-2">
                            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                            <span>
                                <span className="font-semibold">Cuidado:</span> mexer nestes números muda o imposto que sai nas notas.
                                Só altere seguindo a orientação da contabilidade. Vale a partir da próxima nota emitida em regime normal — notas já autorizadas não mudam e o valor cobrado do cliente não muda.
                            </span>
                        </div>

                        {erroGeral && (
                            <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-700" role="alert">{erroGeral}</div>
                        )}

                        {/* ICMS */}
                        <div>
                            <div className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-2">ICMS</div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <Campo rotulo="Cliente CNPJ com inscrição estadual (%)" erro={errosCampo.icmsContribuinte} ajuda="Padrão 12%.">
                                    <input type="text" inputMode="decimal" value={form.icmsContribuinte} onChange={e => mudar('icmsContribuinte', e.target.value)} className={inputCls(errosCampo.icmsContribuinte)} />
                                </Campo>
                                <Campo rotulo="Cliente CPF (%)" erro={errosCampo.icmsConsumidorFinal} ajuda="Padrão 17%.">
                                    <input type="text" inputMode="decimal" value={form.icmsConsumidorFinal} onChange={e => mudar('icmsConsumidorFinal', e.target.value)} className={inputCls(errosCampo.icmsConsumidorFinal)} />
                                </Campo>
                                {dados.efetivo?.icmsIsento !== undefined && (
                                    <Campo rotulo="CNPJ isento de inscrição (%)" erro={errosCampo.icmsIsento}
                                        ajuda={dados.efetivo.icmsIsentoHerdado
                                            ? 'Hoje igual ao do CPF (nunca foi definido à parte). Padrão 17%. Se a contabilidade confirmar 12%, troque aqui — o CPF não muda.'
                                            : 'Padrão 17%. Se a contabilidade confirmar 12%, troque aqui — o CPF não muda.'}>
                                        <input type="text" inputMode="decimal" value={dados.efetivo.icmsIsentoHerdado && !isentoMexido ? form.icmsConsumidorFinal : form.icmsIsento} onChange={e => { setIsentoMexido(true); mudar('icmsIsento', e.target.value); }} className={inputCls(errosCampo.icmsIsento)} />
                                    </Campo>
                                )}
                            </div>
                        </div>

                        {/* IBS / CBS */}
                        <div>
                            <div className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-2">IBS e CBS (reforma tributária)</div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <Campo rotulo="CBS (%)" erro={errosCampo.cbs}>
                                    <input type="text" inputMode="decimal" value={form.cbs} onChange={e => mudar('cbs', e.target.value)} className={inputCls(errosCampo.cbs)} />
                                </Campo>
                                <Campo rotulo="Redução de alíquota (%)" erro={errosCampo.reducao} ajuda="Desconto sobre as três alíquotas (CBS, IBS estadual e municipal).">
                                    <input type="text" inputMode="decimal" value={form.reducao} onChange={e => mudar('reducao', e.target.value)} className={inputCls(errosCampo.reducao)} />
                                </Campo>
                                <Campo rotulo="IBS estadual (%)" erro={errosCampo.ibsUf}>
                                    <input type="text" inputMode="decimal" value={form.ibsUf} onChange={e => mudar('ibsUf', e.target.value)} className={inputCls(errosCampo.ibsUf)} />
                                </Campo>
                                <Campo rotulo="IBS municipal (%)" erro={errosCampo.ibsMun}>
                                    <input type="text" inputMode="decimal" value={form.ibsMun} onChange={e => mudar('ibsMun', e.target.value)} className={inputCls(errosCampo.ibsMun)} />
                                </Campo>
                                <Campo rotulo="CST do IBS/CBS" erro={errosCampo.cst} ajuda="3 dígitos. Padrão 200 (alíquota reduzida).">
                                    <input type="text" inputMode="numeric" maxLength={3} value={form.cst} onChange={e => mudar('cst', e.target.value)} className={inputCls(errosCampo.cst)} />
                                </Campo>
                                <Campo rotulo="Classificação tributária (cClassTrib)" erro={errosCampo.cClassTrib} ajuda="6 dígitos. Padrão 200034.">
                                    <input type="text" inputMode="numeric" maxLength={6} value={form.cClassTrib} onChange={e => mudar('cClassTrib', e.target.value)} className={inputCls(errosCampo.cClassTrib)} />
                                </Campo>
                            </div>

                            {/* Alíquotas efetivas, em tempo real */}
                            <div className="mt-3 rounded-lg border border-mint bg-mint/30 p-3">
                                <div className="text-xs font-bold uppercase tracking-widest text-primaryDark mb-2">Como fica na nota (já com a redução)</div>
                                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                                    {[
                                        ['CBS', efetivas.cbs, form.cbs],
                                        ['IBS estadual', efetivas.uf, form.ibsUf],
                                        ['IBS municipal', efetivas.mun, form.ibsMun],
                                        ['Total IBS + CBS', efetivas.total, null],
                                    ].map(([nome, ef, cheia]) => (
                                        <div key={nome} className="min-w-0">
                                            <div className="text-xs text-gray-600">{nome}</div>
                                            <div className="text-base font-bold text-gray-900" data-testid={`ef-${nome}`}>{fmtPct(ef)}</div>
                                            {cheia != null && <div className="text-xs text-gray-500">cheia {fmtPct(textoParaNum(cheia))}</div>}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        </div>

                        {/* NCMs com redução */}
                        <Campo rotulo="NCMs com redução de alíquota" erro={errosCampo.ncmsComReducao} ajuda="Um NCM por linha (8 dígitos, com ou sem pontos). Produto com NCM fora desta lista não recebe a redução.">
                            <textarea rows={3} value={form.ncms} onChange={e => mudar('ncms', e.target.value)} className={`${inputCls(errosCampo.ncmsComReducao)} font-mono`} />
                        </Campo>

                        {/* PIS/Cofins */}
                        <div>
                            <div className="text-xs font-bold uppercase tracking-widest text-gray-600 mb-2">PIS/Cofins</div>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                <Campo rotulo="CST na venda" erro={errosCampo.pisCofinsCst} ajuda="Padrão 49 (outras operações de saída).">
                                    <SelectBusca value={form.pisCofinsCst} onChange={e => mudar('pisCofinsCst', e.target.value)} className="w-full">
                                        {cstOpcoes.map(c => <option key={c} value={c}>{c}</option>)}
                                    </SelectBusca>
                                </Campo>
                                <Campo rotulo="CST na devolução" erro={errosCampo.pisCofinsCstDevolucao} ajuda="Padrão 99 (outras operações).">
                                    <SelectBusca value={form.pisCofinsCstDevolucao} onChange={e => mudar('pisCofinsCstDevolucao', e.target.value)} className="w-full">
                                        {cstOpcoes.map(c => <option key={c} value={c}>{c}</option>)}
                                    </SelectBusca>
                                </Campo>
                            </div>
                        </div>

                        {/* Base exclui ICMS */}
                        <div className="flex items-center justify-between gap-3 min-h-[44px] border-t border-gray-100 pt-4">
                            <div className="min-w-0">
                                <div className="text-sm font-medium text-gray-900">Base do IBS/CBS exclui o ICMS</div>
                                <div className="text-xs text-gray-500">
                                    Ligado: o IBS/CBS é calculado sobre o valor do item <span className="font-semibold">menos o ICMS</span> (LC 214/2025, art. 12, §2º). Desligado: sobre o valor cheio do item.
                                </div>
                                {errosCampo.baseIbsCbsExcluiIcms && <p className="text-xs text-red-600 mt-1">{errosCampo.baseIbsCbsExcluiIcms}</p>}
                            </div>
                            <button
                                type="button"
                                role="switch"
                                aria-checked={form.baseExcluiIcms}
                                aria-label="Base do IBS e CBS exclui o ICMS"
                                onClick={() => mudar('baseExcluiIcms', !form.baseExcluiIcms)}
                                className="shrink-0 p-2.5 -m-2.5"
                            >
                                <span className={`block w-11 h-6 rounded-full relative transition-colors ${form.baseExcluiIcms ? 'bg-green-500' : 'bg-gray-300'}`}>
                                    <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${form.baseExcluiIcms ? 'translate-x-[22px]' : 'translate-x-0.5'}`}></span>
                                </span>
                            </button>
                        </div>

                        {/* Ações */}
                        <div className="flex flex-col md:flex-row md:items-center gap-3">
                            <button
                                onClick={salvar}
                                disabled={salvando || !alterado}
                                className="px-4 py-3 md:py-2 min-h-[44px] bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm disabled:opacity-50 inline-flex items-center justify-center gap-2"
                            >
                                {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                                {salvando ? 'Salvando…' : 'Salvar'}
                            </button>
                            {!confirmaRestaurar ? (
                                <button
                                    onClick={() => setConfirmaRestaurar(true)}
                                    disabled={salvando}
                                    className="px-4 py-3 md:py-2 min-h-[44px] bg-white border border-primary text-primary hover:bg-mint/40 rounded-full font-medium text-sm disabled:opacity-50 inline-flex items-center justify-center gap-2"
                                >
                                    <RotateCcw className="h-4 w-4" />
                                    Restaurar padrão
                                </button>
                            ) : (
                                <div className="flex flex-col md:flex-row md:items-center gap-2 bg-amber-50 border border-amber-200 rounded-lg p-2">
                                    <span className="text-xs text-amber-800 px-1">Voltar tudo aos valores padrão e salvar agora?</span>
                                    <div className="flex gap-2">
                                        <button onClick={restaurarPadrao} disabled={salvando} className="flex-1 md:flex-none px-4 py-2.5 min-h-[44px] bg-primary hover:bg-primaryDark text-white rounded-full font-semibold text-sm disabled:opacity-50">Sim, restaurar</button>
                                        <button onClick={() => setConfirmaRestaurar(false)} disabled={salvando} className="flex-1 md:flex-none px-4 py-2.5 min-h-[44px] bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm">Cancelar</button>
                                    </div>
                                </div>
                            )}
                        </div>
                        <div className="text-xs text-gray-500">
                            {dados.personalizado
                                ? (dados.atualizadoEm
                                    ? `Última alteração: ${fmtDataHora(dados.atualizadoEm)}${dados.atualizadoPorNome ? ` por ${dados.atualizadoPorNome}` : ''}.`
                                    : 'Valores personalizados em uso.')
                                : 'Ninguém alterou ainda — estão valendo os valores padrão do sistema.'}
                        </div>
                    </>
                )}
            </div>
        </div>
    );
};

export default ReformaAliquotasCard;
