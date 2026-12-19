// Nome do cliente em telas de SAÍDA (entrega, caixa, cobrança, embarque): razão social em destaque
// (é o que a nota fiscal imprime) e fantasia logo abaixo, legível, só quando existe e é diferente.
//
// Dois jeitos de alimentar:
//   <NomeClienteSaida dados={c} antigo={c.clienteNome} />   → payload com clienteRazao/clienteFantasia
//                                                              (antigo = campo velho, fallback p/ cache/payload antigo)
//   <NomeClienteSaida cliente={entrega.cliente} />           → objeto cliente { Nome, NomeFantasia }
import { nomesSaida } from '../utils/nomeNotaSaida';
import { nomeSaida } from '../utils/nomeCliente';

export default function NomeClienteSaida({
    dados,
    antigo,
    cliente,
    fallback = '',
    as: Tag = 'p',
    className = 'text-sm font-semibold text-gray-900',
    fantasiaClassName = 'text-xs font-semibold text-gray-600',
    truncar = false,
    sufixo = '', // texto colado no fim da razão (ex.: " · Cidade")
    emBotao = false, // dentro de <button>/<span>: só elementos de texto (sem div/p)
    id,
}) {
    let principal;
    let fantasia;
    if (cliente !== undefined) {
        const n = nomeSaida(cliente, fallback);
        principal = n.principal;
        fantasia = n.secundario || '';
    } else {
        const n = nomesSaida({ ...(dados || {}), cliente: antigo ?? dados?.cliente });
        principal = n.principal || fallback;
        fantasia = n.fantasia;
    }
    const quebra = truncar ? 'truncate' : 'break-words';
    const Wrap = emBotao ? 'span' : 'div';
    const TagP = emBotao ? 'span' : Tag;
    const TagF = emBotao ? 'span' : 'p';
    return (
        <Wrap className="block min-w-0">
            <TagP id={id} className={`${emBotao ? 'block ' : ''}${className} ${quebra}`} title={truncar ? principal : undefined}>{principal}{sufixo}</TagP>
            {fantasia ? (
                <TagF className={`${emBotao ? 'block ' : ''}${fantasiaClassName} ${quebra}`} title={truncar ? fantasia : undefined}>{fantasia}</TagF>
            ) : null}
        </Wrap>
    );
}

/** "RAZÃO (Fantasia)" em uma linha — confirm(), toast, título de modal. Aceita payload ou objeto cliente. */
export function textoNomeSaida({ dados, antigo, cliente, fallback = '' }) {
    let principal;
    let fantasia;
    if (cliente !== undefined) {
        const n = nomeSaida(cliente, fallback);
        principal = n.principal;
        fantasia = n.secundario || '';
    } else {
        const n = nomesSaida({ ...(dados || {}), cliente: antigo ?? dados?.cliente });
        principal = n.principal || fallback;
        fantasia = n.fantasia;
    }
    return fantasia ? `${principal} (${fantasia})` : principal;
}
