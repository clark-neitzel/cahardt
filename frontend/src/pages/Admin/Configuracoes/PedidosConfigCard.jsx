import React, { useEffect, useRef, useState } from 'react';
import { ClipboardList, Loader2, Save } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../../../services/api';
import CampoNumero from '../../../components/CampoNumero';

/**
 * Configurações → Pedidos — tolerância do aviso de preço.
 * Define quanto o preço de um item pode fugir do preço de tabela do cliente antes de a equipe
 * ver o aviso "acima/abaixo da tabela" (fila do Site/Ana e tela de Pedidos).
 *
 * Permissões (espelham o servidor — `permissoes` é OBJETO, não booleano):
 *   ver    = admin | configuracoes === true | configuracoes.view | configuracoes.edit
 *   editar = admin | configuracoes === true | configuracoes.edit === true
 * Quem só vê, vê o valor mas o campo e o botão ficam desabilitados.
 */
export const podeEditarConfig = (perms) => !!(
    perms?.admin === true || perms?.configuracoes === true
    || (perms?.configuracoes && typeof perms.configuracoes === 'object' && perms.configuracoes.edit === true)
);
export const podeVerConfig = (perms) => podeEditarConfig(perms)
    || !!(perms?.configuracoes && typeof perms.configuracoes === 'object' && perms.configuracoes.view === true);

const paraNumero = (txt) => {
    const t = String(txt ?? '').trim().replace(',', '.');
    if (t === '') return NaN;
    return Number(t);
};

const PedidosConfigCard = ({ podeEditar }) => {
    const [atual, setAtual] = useState(null);      // valor que está valendo no servidor
    const [digitado, setDigitado] = useState('');  // texto do campo
    const [erroCarga, setErroCarga] = useState(false);
    const [salvando, setSalvando] = useState(false);
    const salvandoRef = useRef(false); // trava síncrona: o 2º clique do duplo clique chega antes do re-render

    useEffect(() => {
        let ativo = true;
        api.get('/config/pedidos')
            .then(r => {
                if (!ativo) return;
                const v = Number(r.data?.avisoPrecoToleranciaPct);
                const val = Number.isFinite(v) ? v : 1;
                setAtual(val);
                setDigitado(String(val));
            })
            .catch(() => { if (ativo) setErroCarga(true); });
        return () => { ativo = false; };
    }, []);

    if (erroCarga) return null;
    if (atual === null) return null;

    const valor = paraNumero(digitado);
    const valido = Number.isFinite(valor) && valor >= 0 && valor <= 100;
    const mudou = valido && valor !== atual;

    const salvar = async () => {
        if (!podeEditar || salvandoRef.current) return;
        if (!valido) { toast.error('Informe um número entre 0 e 100.'); return; }
        salvandoRef.current = true;
        setSalvando(true);
        try {
            const r = await api.put('/config/pedidos', { avisoPrecoToleranciaPct: valor });
            const novo = Number(r.data?.avisoPrecoToleranciaPct);
            const val = Number.isFinite(novo) ? novo : valor;
            setAtual(val);
            setDigitado(String(val));
            toast.success('Tolerância do aviso de preço salva.');
        } catch (e) {
            const d = e.response?.data;
            toast.error(d?.erro || d?.error || 'Erro ao salvar a tolerância.');
        } finally {
            salvandoRef.current = false;
            setSalvando(false);
        }
    };

    return (
        <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden" data-card-pedidos-config>
            <div className="p-4 md:p-6 border-b border-gray-100 bg-mint/40">
                <h2 className="text-lg font-semibold text-gray-700 flex items-center gap-2">
                    <ClipboardList className="h-5 w-5 text-primary" />
                    Pedidos
                </h2>
                <p className="text-sm text-gray-600 mt-0.5">
                    Aviso interno de preço: a equipe vê uma tarja quando o preço do pedido está acima ou abaixo do preço de tabela do cliente.
                </p>
            </div>

            <div className="p-4 md:p-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-lg border border-gray-200 bg-gray-50">
                    <div className="min-w-0">
                        <p className="text-sm font-semibold text-gray-700">Tolerância do aviso de preço (%)</p>
                        <p className="text-xs text-gray-600">
                            Só avisa quando o preço do pedido diferir da tabela do cliente por mais que isso. Padrão 1%.
                        </p>
                        {!podeEditar && (
                            <p className="text-[11px] text-gray-500 mt-0.5">Você pode ver, mas não alterar esta configuração.</p>
                        )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                        <CampoNumero
                            decimal
                            min="0" max="100" step="0.01"
                            value={digitado}
                            disabled={!podeEditar || salvando}
                            onChange={(e) => setDigitado(e.target.value)}
                            aria-label="Tolerância do aviso de preço em porcentagem"
                            className="w-24 min-h-[44px] border border-gray-300 rounded px-3 py-2 text-sm text-right font-semibold focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none disabled:bg-gray-100"
                        />
                        <span className="text-sm text-gray-600 w-5">%</span>
                        <button
                            type="button"
                            onClick={salvar}
                            disabled={!podeEditar || salvando || !mudou}
                            className="min-h-[44px] px-4 py-2 bg-primary hover:bg-primaryDark text-white rounded-full shadow-sm font-semibold text-sm inline-flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {salvando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                            Salvar
                        </button>
                    </div>
                </div>
                {digitado !== '' && !valido && (
                    <p className="text-xs text-red-700 mt-2">Use um valor entre 0 e 100.</p>
                )}
            </div>
        </div>
    );
};

export default PedidosConfigCard;
