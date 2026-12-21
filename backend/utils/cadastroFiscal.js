// Cadastro fiscal do cliente — o que a NF-e exige para o destinatário.
//
// Fonte única da regra que antes vivia SÓ dentro de `montarNotaVenda`
// (focusNfeEmissaoService.js). Extraída em 09/2026 porque a bonificação COM NOTA
// precisa saber ANTES (na criação do pedido e na lista de clientes) se o cadastro
// dá para emitir — em vez de o vendedor descobrir dias depois, com a nota travada
// no Financeiro.
//
// ⚠️ As mensagens de erro da emissão NÃO mudaram: `mensagemCadastroIncompleto`
// devolve exatamente o texto que o usuário já conhece desde 07/2026.
//
// Dois vocabulários de propósito:
//   - ROTULOS_EMISSAO  → texto da emissão de NF-e ("endereço (rua)", "número"…)
//   - camposFaltandoParaNota → rótulos curtos para tela/API ("CNPJ/CPF", "bairro"…)

/** CPF/CNPJ do cadastro sem pontuação, em maiúsculas (CNPJ alfanumérico — NT 2026.004). */
function documentoNormalizado(cliente) {
    return String(cliente?.Documento || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
}

/** Documento de 11 dígitos = CPF (pessoa física). */
function ehCPFDoc(doc) {
    return /^\d{11}$/.test(String(doc || ''));
}

// Campos de endereço exigidos, na ordem em que sempre apareceram na mensagem da emissão.
const CAMPOS_ENDERECO = [
    { campo: 'End_Logradouro', emissao: 'endereço (rua)', curto: 'endereço' },
    { campo: 'End_Numero', emissao: 'número', curto: 'número' },
    { campo: 'End_Bairro', emissao: 'bairro', curto: 'bairro' },
    { campo: 'End_Cidade', emissao: 'cidade', curto: 'cidade' },
    { campo: 'End_Estado', emissao: 'UF', curto: 'UF' },
    { campo: 'End_CEP', emissao: 'CEP', curto: 'CEP' },
];

/** Endereço: rótulos NA LINGUAGEM DA EMISSÃO (usado por `montarNotaVenda`). */
function camposEnderecoFaltando(cliente) {
    return CAMPOS_ENDERECO.filter(c => !cliente?.[c.campo]).map(c => c.emissao);
}

// ── Inscrição estadual (IE) do destinatário — regra do dono, 21/12/2026 ─────────────────────────────
// "Não pode cadastrar um CNPJ sem IE: ou tem inscrição estadual ou é ISENTO." CPF não muda.
//   CPF      → não tem IE (não se aplica).
//   COM_IE   → CNPJ com inscrição estadual numérica (ela PREVALECE sobre o indicador gravado).
//   ISENTO   → CNPJ sem IE e indicador CONTRIBUINTE_ISENTO (escolha explícita e válida).
//   PENDENTE → CNPJ sem IE e SEM indicador de isento (vazio, NAO_CONTRIBUINTE, CONTRIBUINTE sem número…).
// `NAO_CONTRIBUINTE` em CNPJ sem IE passa a ser "pendente" — continua LIDO como sempre (não é reclassificado em lote).
const MSG_CNPJ_SEM_IE = 'Cliente com CNPJ sem inscrição estadual: preencha a inscrição ou marque como isento no cadastro';

/**
 * Indicador de IE como vem do cadastro (dropdown, Conta Azul, digitação) → valor canônico
 * ('CONTRIBUINTE' | 'CONTRIBUINTE_ISENTO' | 'NAO_CONTRIBUINTE') ou, se não reconhecido, o texto normalizado
 * (nunca lança). Sem acento, caixa alta, espaço/hífen → `_`; `ISENTO` vira `CONTRIBUINTE_ISENTO`.
 * Vazio/nulo → null.
 */
function normalizarIndicadorIe(v) {
    const t = String(v == null ? '' : v).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .trim().toUpperCase().replace(/[\s-]+/g, '_').replace(/_+/g, '_');
    if (!t) return null;
    if (t === 'ISENTO' || t === 'CONTRIBUINTE_ISENTO') return 'CONTRIBUINTE_ISENTO';
    return t;
}

/** Só os dígitos da IE do cliente: `fiscal.inscricaoEstadual` (relação carregada) ou `Inscricao_Estadual` (achatada). */
function ieDigitos(cliente) {
    const bruto = cliente?.fiscal?.inscricaoEstadual ?? cliente?.Inscricao_Estadual ?? '';
    return String(bruto).replace(/\D/g, '');
}

/**
 * Situação de IE do cliente para a regra "CNPJ sem IE" → 'CPF' | 'COM_IE' | 'ISENTO' | 'PENDENTE'.
 * Espelha a emissão: documento de 11 dígitos = CPF; qualquer outro (CNPJ numérico OU alfanumérico) segue a regra de CNPJ.
 * Documento vazio devolve 'CPF' (a regra de IE não se aplica — documento ausente tem a própria mensagem).
 */
function statusIeCliente(cliente) {
    const doc = documentoNormalizado(cliente);
    if (!doc || ehCPFDoc(doc)) return 'CPF';
    if (ieDigitos(cliente)) return 'COM_IE';
    return normalizarIndicadorIe(cliente?.Indicador_Inscricao_Estadual) === 'CONTRIBUINTE_ISENTO' ? 'ISENTO' : 'PENDENTE';
}

/** `{ ok, motivo, status }` — formato ADITIVO que /clientes e /notas-fiscais/fila devolvem por cliente (`ieNota`). */
function ieNota(cliente) {
    const status = statusIeCliente(cliente);
    return { ok: status !== 'PENDENTE', motivo: status === 'PENDENTE' ? MSG_CNPJ_SEM_IE : null, status };
}

/**
 * Trava do CADASTRO (criar/editar). `estadoFinal` = como o cliente FICARÁ; `estadoSalvo` = como está salvo (null = cadastro novo).
 * Devolve a mensagem de bloqueio ou null. Na edição só bloqueia quando documento, IE ou indicador MUDAM e o estado final é
 * PENDENTE — a ficha manda o formulário inteiro a cada Salvar, e cadastro legado sem IE tem de continuar salvando
 * observação/vendedor/etc.
 */
function validarIeCnpjNoCadastro(estadoFinal, estadoSalvo) {
    if (statusIeCliente(estadoFinal) !== 'PENDENTE') return null;
    if (estadoSalvo) {
        const mudou = documentoNormalizado(estadoFinal) !== documentoNormalizado(estadoSalvo)
            || ieDigitos(estadoFinal) !== ieDigitos(estadoSalvo)
            || normalizarIndicadorIe(estadoFinal?.Indicador_Inscricao_Estadual) !== normalizarIndicadorIe(estadoSalvo?.Indicador_Inscricao_Estadual);
        if (!mudou) return null;
    }
    return MSG_CNPJ_SEM_IE;
}

/** Mensagem da NOTA quando o destinatário CNPJ está sem IE e sem isento (com o nome do cliente) — null se ok. */
function mensagemIePendenteNaNota(cliente) {
    if (statusIeCliente(cliente) !== 'PENDENTE') return null;
    return `Cliente "${cliente?.Nome}" com CNPJ sem inscrição estadual: preencha a inscrição ou marque como isento no cadastro para emitir a nota.`;
}

/**
 * O que falta no cadastro para este cliente poder RECEBER nota.
 * `[]` = apto. Rótulos curtos, prontos para a tela ("CNPJ/CPF", "bairro", "CEP").
 * `{ comIe: true }` (opt-in) acrescenta "inscrição estadual" quando CNPJ sem IE e sem isento — SÓ passar quando o
 * cliente vier com `fiscal` carregado (sem ele, todo CNPJ pareceria sem IE: falso positivo).
 */
function camposFaltandoParaNota(cliente, { comIe = false } = {}) {
    const faltando = [];
    if (!documentoNormalizado(cliente)) faltando.push('CNPJ/CPF');
    faltando.push(...CAMPOS_ENDERECO.filter(c => !cliente?.[c.campo]).map(c => c.curto));
    if (comIe && statusIeCliente(cliente) === 'PENDENTE') faltando.push('inscrição estadual (ou isento)');
    return faltando;
}

/** Atalho booleano. */
function aptoParaNota(cliente) {
    return camposFaltandoParaNota(cliente).length === 0;
}

/** `{ ok, faltando }` — formato que a API de clientes devolve por cliente. */
function fiscalApto(cliente, opcoes) {
    const faltando = camposFaltandoParaNota(cliente, opcoes);
    return { ok: faltando.length === 0, faltando };
}

/**
 * Mensagem AMIGÁVEL da emissão de NF-e — `null` quando o cadastro está completo.
 * TEXTO IDÊNTICO ao que a emissão devolve desde 07/2026: não mudar sem avisar o
 * usuário, ele já conhece essas duas frases.
 */
function mensagemCadastroIncompleto(cliente) {
    if (!documentoNormalizado(cliente)) {
        return `Cliente "${cliente?.Nome}" sem CPF/CNPJ no cadastro — preencha para emitir a nota.`;
    }
    const faltando = camposEnderecoFaltando(cliente);
    if (faltando.length) {
        return `Cliente "${cliente?.Nome}" com cadastro incompleto para a nota: falta ${faltando.join(', ')}.`;
    }
    return null;
}

module.exports = {
    documentoNormalizado,
    ehCPFDoc,
    camposEnderecoFaltando,
    camposFaltandoParaNota,
    aptoParaNota,
    fiscalApto,
    mensagemCadastroIncompleto,
    MSG_CNPJ_SEM_IE,
    normalizarIndicadorIe,
    statusIeCliente,
    ieNota,
    validarIeCnpjNoCadastro,
    mensagemIePendenteNaNota,
};
