import React, { useState, useRef, useMemo } from 'react';
import { X, Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import SelectBusca from '../../components/SelectBusca';
import contaFinanceiraService from '../../services/contaFinanceiraService';
import { TIPOS_USO, rotuloTipoUso } from './contaFinanceiraTipos';

const inputCls = 'w-full border border-gray-300 rounded px-3 py-2 text-sm focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none';

// Criar (conta == null) ou editar (conta = linha de GET /contas-financeiras) uma conta financeira.
// Na edição o tipo de uso aparece só para leitura (o servidor não deixa trocar).
const semAcento = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// Tipos que o servidor não aceita mais na criação: Caixinha é a única conta de dinheiro
// e só pode existir uma conta do sócio.
const ContaFinanceiraModal = ({ conta, contas = [], onClose, onSalvo }) => {
    const editando = !!conta;
    const jaTemContaSocio = contas.some(c => c.tipoUso === 'CONTA_SOCIO');
    const tiposCriacao = useMemo(
        () => TIPOS_USO.filter(t => t.value !== 'DINHEIRO' && !(t.value === 'CONTA_SOCIO' && jaTemContaSocio)),
        [jaTemContaSocio]
    );
    const nomeNormalizado = semAcento(conta?.nomeBanco);
    const contaProtegida = editando && (nomeNormalizado.includes('caixinha') || nomeNormalizado.includes('conta azul'));
    // Protegida e ATIVA: o servidor recusa inativar. Se já está inativa, pode reativar.
    const travaAtivo = contaProtegida && conta?.ativo === true;
    const enviandoRef = useRef(false);
    const [nome, setNome] = useState(conta?.nomeBanco || '');
    const [tipoUso, setTipoUso] = useState(conta?.tipoUso || 'CONTA_CORRENTE');
    const [obs, setObs] = useState(conta?.obs || '');
    const [ativo, setAtivo] = useState(conta ? !!conta.ativo : true);
    const [salvando, setSalvando] = useState(false);

    const salvar = async () => {
        if (enviandoRef.current || salvando) return;
        const colapsar = v => String(v || '').trim().replace(/\s+/g, ' '); // o servidor colapsa espaços repetidos
        const nomeLimpo = colapsar(nome);
        if (!nomeLimpo) return toast.error('Informe o nome da conta.');
        // Edição: só envia o que mudou; sem mudança, fecha sem chamar a API
        let mudancas = null;
        if (editando) {
            mudancas = {};
            if (nomeLimpo !== colapsar(conta.nomeBanco)) mudancas.nomeBanco = nomeLimpo;
            if (obs.trim() !== String(conta.obs || '').trim()) mudancas.obs = obs.trim();
            if (ativo !== !!conta.ativo) mudancas.ativo = ativo;
            if (Object.keys(mudancas).length === 0) return onClose();
        }
        enviandoRef.current = true; // trava síncrona (dois cliques no mesmo tick)
        setSalvando(true);
        try {
            if (editando) {
                await contaFinanceiraService.atualizar(conta.id, mudancas);
                toast.success('Conta atualizada!');
            } else {
                await contaFinanceiraService.criar({ nomeBanco: nomeLimpo, tipoUso, obs: obs.trim(), ativo });
                toast.success('Conta criada!');
            }
            await onSalvo();
            onClose();
        } catch (e) {
            toast.error(e.response?.data?.error || (editando ? 'Erro ao atualizar a conta' : 'Erro ao criar a conta'));
            enviandoRef.current = false;
            setSalvando(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-end md:items-center justify-center p-0 md:p-4" onClick={() => !salvando && onClose()}>
            <div className="bg-white w-full md:max-w-lg rounded-t-2xl md:rounded-2xl shadow-xl max-h-[90vh] flex flex-col" onClick={e => e.stopPropagation()}>
                <div className="flex items-center justify-between gap-2 px-4 md:px-5 py-3.5 border-b border-gray-100">
                    <div className="min-w-0">
                        <div className="text-xs font-bold uppercase tracking-widest text-gray-500">{editando ? 'Editar conta' : 'Nova conta'}</div>
                        <div className="text-base font-bold text-gray-900 truncate">{editando ? (conta.nomeBanco || 'Conta') : 'Conta financeira'}</div>
                    </div>
                    <button onClick={onClose} disabled={salvando} className="p-2.5 text-gray-400 hover:text-gray-600 rounded-full hover:bg-gray-100 shrink-0" aria-label="Fechar">
                        <X className="h-5 w-5" />
                    </button>
                </div>

                <div className="p-4 md:p-5 space-y-4 overflow-y-auto flex-1 [&_button]:min-h-[44px] md:[&_button]:min-h-0">
                    <div>
                        <label className="text-sm font-medium text-gray-700 block mb-1">Nome da conta</label>
                        <input value={nome} onChange={e => setNome(e.target.value)} placeholder="ex.: Banco Clarkson" maxLength={80} className={inputCls} />
                        {contaProtegida && (
                            <p className="text-xs text-amber-700 mt-1">
                                {travaAtivo
                                    ? 'Conta usada pelo sistema: não pode ser inativada nem perder este nome.'
                                    : 'Conta usada pelo sistema: reative para o sistema voltar a usá-la; o nome não pode perder a palavra.'}
                            </p>
                        )}
                    </div>

                    <div>
                        <label className="text-sm font-medium text-gray-700 block mb-1">Tipo de uso</label>
                        {editando ? (
                            <div className="px-3 py-2 text-sm bg-gray-50 border border-gray-200 rounded text-gray-700">
                                {rotuloTipoUso(conta.tipoUso)}
                                <span className="block text-xs text-gray-500 mt-0.5">O tipo não pode ser trocado depois de criada.</span>
                            </div>
                        ) : (
                            <SelectBusca value={tipoUso} onChange={e => setTipoUso(e.target.value)} className="w-full">
                                {tiposCriacao.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                            </SelectBusca>
                        )}
                    </div>

                    <div>
                        <label className="text-sm font-medium text-gray-700 block mb-1">Observação (opcional)</label>
                        <textarea value={obs} onChange={e => setObs(e.target.value)} rows={3} placeholder="ex.: conta pessoal usada para pagar despesas da empresa" className={inputCls} />
                    </div>

                    <label className={`flex items-center gap-3 min-h-[44px] select-none ${travaAtivo ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}`}>
                        <input type="checkbox" checked={ativo} disabled={travaAtivo} onChange={e => setAtivo(e.target.checked)} className="h-5 w-5 rounded border-gray-300 text-primary focus:ring-primary" />
                        <span className="text-sm text-gray-700">
                            <span className="font-medium">Conta ativa</span>
                            <span className="block text-xs text-gray-500">Conta inativa deixa de aparecer para escolha, mas o histórico continua.</span>
                        </span>
                    </label>
                </div>

                <div className="px-4 md:px-5 py-3.5 border-t border-gray-100 flex justify-end gap-2">
                    <button onClick={onClose} disabled={salvando} className="px-4 py-2 min-h-[44px] md:min-h-0 bg-white border border-gray-300 text-gray-700 hover:bg-gray-50 rounded-full font-medium text-sm disabled:opacity-50">Cancelar</button>
                    <button onClick={salvar} disabled={salvando} className="px-5 py-2 min-h-[44px] md:min-h-0 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm inline-flex items-center justify-center gap-1.5 disabled:opacity-50">
                        {salvando && <Loader2 className="h-4 w-4 animate-spin" />} {editando ? 'Salvar' : 'Criar conta'}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default ContaFinanceiraModal;
