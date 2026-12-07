import React, { useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { Target } from 'lucide-react';
import { salvarMetas } from '../../../services/indicadoresGestaoApi';
import { fmtNum, temValor } from './formatos';

// Controle "Margem alvo (MC)" da tela inteira. O valor vem do SERVIDOR (meta MC_PCT = a mesma do botão Metas).
// Só o administrador edita; grava só ao clicar em "Salvar" / Enter (cada gravação cria uma versão da meta).
const aTxt = (v) => (temValor(v) ? String(v).replace('.', ',') : '');
const paraNumero = (t) => {
    const x = String(t ?? '').trim().replace(',', '.');
    if (x === '') return null;
    const n = Number(x);
    return Number.isFinite(n) ? n : NaN;
};

export default function AlvoMargem({ margemAlvo, ehAdmin, onSalvo }) {
    const definido = margemAlvo?.definido === true && temValor(margemAlvo?.alvoPct);
    const alvoAtual = definido ? Number(margemAlvo.alvoPct) : null;
    const [texto, setTexto] = useState(aTxt(alvoAtual));
    const [salvando, setSalvando] = useState(false);
    const campo = useRef(null);

    useEffect(() => { setTexto(aTxt(alvoAtual)); }, [alvoAtual]);

    if (!margemAlvo) return null; // servidor antigo ou ainda carregando: sem controle

    const n = paraNumero(texto);
    const valido = n !== null && !Number.isNaN(n) && n > 0 && n < 100;
    const mudou = valido && n !== alvoAtual;

    const salvar = async () => {
        if (salvando) return;
        if (!valido) { toast.error('Digite a margem alvo em porcentagem, por exemplo 35 ou 32,5.'); return; }
        if (!mudou) return;
        setSalvando(true);
        try {
            await salvarMetas([{ indicador: 'MC_PCT', alvo: n }]);
            toast.success(`Margem alvo de ${fmtNum(n, Number.isInteger(n) ? 0 : 1)}% salva. A tela toda já usa o novo alvo.`);
            onSalvo?.();
            // o campo NÃO fica `disabled` durante o envio (campo desabilitado perde o foco e o focus() não pega):
            // só `readOnly`; o foco volta para ele para dar para ajustar de novo pelo teclado
            setTimeout(() => campo.current?.focus(), 0);
        } catch (e) {
            const st = e?.response?.status;
            toast.error(st === 403 ? 'Só o administrador pode mudar a margem alvo.' : (e?.response?.data?.error || e?.response?.data?.message || 'Não foi possível salvar a margem alvo.'));
        } finally { setSalvando(false); }
    };

    const caixa = 'inline-flex items-center gap-2 min-h-[44px] md:min-h-[40px] px-4 text-sm font-bold w-full md:w-auto md:ml-auto';

    if (!ehAdmin) {
        return definido ? (
            <div className={`${caixa} rounded-full bg-white border border-primary text-primaryDark`} title="A margem alvo vale para a tela toda: tabela, alertas e o cálculo de preço e custo.">
                <Target className="h-4 w-4 flex-none" />
                <span>Margem alvo (MC): {fmtNum(alvoAtual, Number.isInteger(alvoAtual) ? 0 : 1)}%</span>
            </div>
        ) : (
            <div className={`${caixa} rounded-full bg-amber-50 border border-amber-200 text-amber-800 font-semibold`}>
                <Target className="h-4 w-4 flex-none" />
                <span>Sem margem alvo definida — peça ao administrador</span>
            </div>
        );
    }

    return (
        <div className={`${caixa} flex-wrap md:flex-nowrap rounded-3xl md:rounded-full bg-white border ${definido ? 'border-primary text-primaryDark' : 'border-amber-300 text-amber-800'} py-1.5 md:py-1 pr-1.5`} title="A margem alvo vale para a tela toda: tabela, alertas e o cálculo de preço e custo.">
            <Target className="h-4 w-4 flex-none" />
            <label htmlFor="alvo-margem" className={`whitespace-nowrap ${definido ? '' : 'flex-1 md:flex-none'}`}>{definido ? 'Margem alvo (MC)' : 'Defina a margem alvo (MC)'}</label>
            <span className={`inline-flex items-center gap-1 ml-auto md:ml-0 ${definido ? '' : 'w-full md:w-auto'}`}>
                <input ref={campo} id="alvo-margem" type="text" inputMode="decimal" value={texto} readOnly={salvando} aria-busy={salvando} placeholder="35"
                    onChange={(e) => setTexto(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); salvar(); } if (e.key === 'Escape') setTexto(aTxt(alvoAtual)); }}
                    aria-label="Margem alvo de contribuição em porcentagem"
                    className="w-16 h-11 md:h-8 border border-gray-300 rounded-full px-2 text-center tabular-nums font-extrabold text-gray-900 focus:border-primary focus:ring-1 focus:ring-primary focus:outline-none read-only:bg-gray-50" />
                <span>%</span>
                {(mudou || !definido) && (
                    <button type="button" onClick={salvar} disabled={salvando || !valido}
                        className="ml-1 px-4 h-11 md:h-8 bg-primary hover:bg-primaryDark disabled:opacity-50 text-white rounded-full text-xs font-bold">
                        {salvando ? 'Salvando…' : definido ? 'Salvar' : 'Definir'}
                    </button>
                )}
            </span>
        </div>
    );
}
