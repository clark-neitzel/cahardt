// API da Ana (/api/ia-consulta/v1, v1.11.0) — LOCAL DE ENTREGA: tradução de vocabulário, validação da escolha e montagem dos
// objetos de resposta (`locaisEntrega` nos reconhecimentos e `localEntrega` nos pedidos).
//
// Este módulo NÃO importa iaClienteService nem congeladosService (os dois dependem dele, via iaPedidoService): importar um deles
// aqui criaria ciclo de `require` e derrubaria o boot. Só importa banco, localEntregaService e utils.
//
// Regras (docs/plano-fatia7-local-de-entrega.md):
//   • recurso DESLIGADO = nenhum objeto novo (a chave simplesmente não existe) e nenhuma consulta nova além da config (cache 30s);
//   • a montagem de `localEntrega`/`locaisEntrega` de RESPOSTA usa o MESMO resolvedor das telas (`resolverLocalEntrega`), para a
//     Ana nunca dizer uma coisa e o app outra;
//   • tudo que é de RESPOSTA roda em try/catch de quem chama: falhou → a chave não vai (resposta de hoje), nunca derruba a venda;
//   • nunca devolve nem loga endereço de OUTRO cliente.
const prisma = require('../config/database');
const localEntrega = require('./localEntregaService');
const { resolverLocalEntrega, lojaAtiva, configLigada, enderecoDe, pontoValido, validarTextoEndereco } = require('../utils/enderecoEntrega');

const STATUS_FILA_ABERTA = ['AGUARDANDO', 'PENDENTE_CADASTRO'];

// Vocabulário da API ↔ vocabulário interno (só aqui; nunca espalhar)
const MODO_DA_API = { OUTRA_LOJA: 'LOJA', CADASTRO: 'CADASTRO', OUTRO_ENDERECO: 'AVULSO' };
const MODO_PARA_API = { LOJA: 'OUTRA_LOJA', CADASTRO: 'CADASTRO', AVULSO: 'OUTRO_ENDERECO' };

// Erro de regra da escolha: `erroLocalEntrega` deixa o handler do POST /congelados/pedido responder o status certo (sem mexer no
// `erro()` global do controller); os endpoints novos usam `status` + `codigo`.
const erroLE = (status, mensagem, code) => Object.assign(new Error(mensagem), { status, code, codigo: code, erroLocalEntrega: true });

const limpo = (v) => (v == null ? null : (String(v).trim() === '' ? null : String(v).trim()));

// "<logradouro>, <número>, <bairro>" (sem complemento/CEP/UF); null quando não sobra nada
function resumoCurto(endereco) {
    const e = endereco || {};
    const partes = [e.logradouro, e.numero, e.bairro].map(limpo).filter(Boolean);
    return partes.length ? partes.join(', ') : null;
}

// ── leitura da config/contexto (NÃO estrita: falha = desligado = resposta de hoje) ───────────────────────────────────────────
// → { ligado:false } | { ligado:true, editor, config, loja }   (`loja` só se estiver ativa)
async function carregarContexto(cliente) {
    try {
        const config = await localEntrega.lerConfigInterna();
        if (!configLigada(config)) return { ligado: false };
        if (!cliente || !cliente.UUID) return { ligado: false };
        const linha = await localEntrega.obterDoCliente(cliente.UUID);
        return { ligado: true, editor: config.editor === true, config, loja: lojaAtiva(linha) ? linha : null };
    } catch (e) {
        console.error('[IaLocalEntrega] contexto do local de entrega não carregou (resposta segue sem o campo):', e.message);
        return { ligado: false };
    }
}

// ── escolha guardada ↔ forma canônica ───────────────────────────────────────────────────────────────────────────────────────
// Json guardado na fila (o que `localEntregaService.gravarDaFila` lê). Chaves SEMPRE na mesma ordem.
function filaJsonDe(modoInterno, dados) {
    if (modoInterno !== 'AVULSO') return { modo: modoInterno };
    return { modo: 'AVULSO', endereco: { texto: dados.enderecoTexto == null ? null : dados.enderecoTexto, cidade: dados.cidade == null ? null : dados.cidade, linkLocalizacao: dados.linkLocalizacao == null ? null : dados.linkLocalizacao } };
}
// Comparação de "mesma escolha" independente da ordem de chaves que o Postgres (jsonb) devolve
const canonico = (j) => {
    if (!j || typeof j !== 'object') return null;
    const modo = String(j.modo || '').toUpperCase();
    if (!modo) return null;
    if (modo !== 'AVULSO') return JSON.stringify({ modo });
    const e = (j.endereco && typeof j.endereco === 'object') ? j.endereco : {};
    return JSON.stringify({ modo, endereco: { texto: limpo(e.texto), cidade: limpo(e.cidade), linkLocalizacao: limpo(e.linkLocalizacao) } });
};

/**
 * Valida a escolha enviada pela Ana (`localEntrega` do corpo) — a MESMA validação do app (`prepararGravacaoPedido`).
 * Aceita `modo` sem diferenciar caixa/espaços. `documento` (ou qualquer chave a mais) é ignorado.
 * → { modoInterno: 'LOJA'|'CADASTRO'|'AVULSO', endereco: {texto,cidade,linkLocalizacao}|undefined, filaJson }
 * Lança `erroLE` 400 MODO_INVALIDO | ENDERECO_VAZIO | ENDERECO_LONGO | ENDERECO_INVALIDO | CIDADE_OBRIGATORIA | LINK_INVALIDO.
 */
function validarEscolha(entrada) {
    if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada)) {
        throw erroLE(400, 'localEntrega deve ser um objeto com "modo" (OUTRA_LOJA, CADASTRO ou OUTRO_ENDERECO).', 'MODO_INVALIDO');
    }
    const bruto = typeof entrada.modo === 'string' ? entrada.modo.trim().toUpperCase() : '';
    const modoInterno = MODO_DA_API[bruto];
    if (!modoInterno) {
        throw erroLE(400, 'modo inválido: use OUTRA_LOJA, CADASTRO ou OUTRO_ENDERECO.', 'MODO_INVALIDO');
    }
    if (modoInterno !== 'AVULSO') return { modoInterno, endereco: undefined, filaJson: filaJsonDe(modoInterno) };

    const endereco = { texto: entrada.endereco, cidade: entrada.cidade, linkLocalizacao: entrada.linkLocalizacao };
    try {
        // ordem dos erros: texto (vazio/longo/inválido) → cidade → link — igual ao app
        validarTextoEndereco(endereco.texto, { obrigatorio: true });
        const dados = localEntrega.prepararGravacaoPedido('AVULSO', endereco);
        return {
            modoInterno,
            endereco: { texto: dados.enderecoTexto, cidade: dados.cidade, linkLocalizacao: dados.linkLocalizacao },
            filaJson: filaJsonDe('AVULSO', dados),
        };
    } catch (e) {
        if (e && e.erroLocalEntrega) throw e;
        // erro de validação do app: ganha o `code` fechado; sem código (cidade/campo inválido, caractere nulo...) = ENDERECO_INVALIDO
        const codigo = e && e.codigo ? e.codigo : (e && e.status === 400 ? 'ENDERECO_INVALIDO' : null);
        if (!codigo) throw e;
        throw erroLE(400, e.message, codigo);
    }
}

// ── cálculo do objeto de resposta (PURO: recebe tudo pronto) ────────────────────────────────────────────────────────────────
/**
 * LocalEntregaIA = { modo: 'OUTRA_LOJA'|'CADASTRO'|'OUTRO_ENDERECO'|null, cidade, resumo, faltaEscolher } | null
 *   cliente     — linha do cliente (End_* e Ponto_GPS) ou null (visitante)
 *   loja        — outra loja ATIVA do cliente ou null
 *   pedidoLocal — linha de pedidos_local_entrega, ou { modo, enderecoTexto, cidade, linkLocalizacao } montado do Json da fila, ou null
 *   pedido      — { createdAt, statusEntrega, cancelado, statusEnvio? }
 *   config      — config INTERNA (tem `ligadoEm`)
 * `null` = não se aplica (retirada, sem escolha e sem "falta escolher").
 */
function calcularLocalIA({ cliente, loja, pedidoLocal, pedido, config }) {
    const r = resolverLocalEntrega({ cliente, clienteLocal: loja, pedidoLocal, pedido, config });
    if (r.origem === 'RETIRADA') return null;
    const modoGuardado = pedidoLocal ? String(pedidoLocal.modo || '').toUpperCase() : '';
    const sai = (modo, resumo) => ({ modo, cidade: limpo(r.cidade), resumo, faltaEscolher: false });
    if (modoGuardado === 'LOJA' && r.origem === 'LOCAL_CLIENTE') return sai('OUTRA_LOJA', resumoCurto(r.endereco));
    if (modoGuardado === 'LOJA' && r.origem === 'CADASTRO') return sai('CADASTRO', resumoCurto(r.endereco)); // loja removida: o resolvedor já volta ao cadastro
    if (modoGuardado === 'CADASTRO' && r.origem === 'CADASTRO') return sai('CADASTRO', resumoCurto(r.endereco));
    if (modoGuardado === 'AVULSO' && r.origem === 'PEDIDO') {
        return sai('OUTRO_ENDERECO', limpo(pedidoLocal.enderecoTexto) || limpo(r.texto) || resumoCurto(r.endereco));
    }
    if (r.faltaEscolher === true) return { modo: null, cidade: null, resumo: null, faltaEscolher: true };
    return null;
}

// Uma entrada do lote [{ fonte, reg }] → LocalEntregaIA | null
function localDaEntrada({ fonte, reg }, ctx, linhasPedido) {
    if (fonte === 'FILA') {
        if (!STATUS_FILA_ABERTA.includes(reg.status)) return null;                  // convertida/recusada: o pedido real carrega a escolha
        if (String(reg.modo || '').toLowerCase() === 'retirada') return null;
        const j = reg.localEntrega && typeof reg.localEntrega === 'object' ? reg.localEntrega : null;
        const e = j && j.endereco && typeof j.endereco === 'object' ? j.endereco : {};
        const pedidoLocal = j && j.modo ? { modo: j.modo, enderecoTexto: e.texto || null, cidade: e.cidade || null, linkLocalizacao: e.linkLocalizacao || null } : null;
        return calcularLocalIA({ cliente: ctx.cliente, loja: ctx.loja, pedidoLocal, pedido: { createdAt: reg.createdAt, statusEntrega: 'PENDENTE', cancelado: false }, config: ctx.config });
    }
    if (reg.canalOrigem === 'KIT_FESTA' || reg.kitFestaPedido) return null;          // Kit Festa tem fluxo próprio (texto livre)
    if (reg.congeladosPedido && String(reg.congeladosPedido.modo || '').toLowerCase() === 'retirada') return null;
    return calcularLocalIA({
        cliente: ctx.cliente, loja: ctx.loja, pedidoLocal: linhasPedido.get(reg.id) || null,
        pedido: { createdAt: reg.createdAt, statusEntrega: reg.statusEntrega, cancelado: reg.cancelado }, config: ctx.config,
    });
}

/**
 * Lote de entradas → Map `fonte:id` → LocalEntregaIA|null, ou null (recurso desligado/sem cliente: NENHUMA chave nova e nenhuma
 * consulta além da config). `contextoLocal` já carregado pelo chamador (reconhecimento) evita repetir config/loja.
 * 1 consulta em pedidos_local_entrega para todos os pedidos do lote (sem N+1).
 */
async function locaisDoLote(entradas, cliente, contextoLocal) {
    const ctxBase = contextoLocal !== undefined ? contextoLocal : await carregarContexto(cliente);
    if (!ctxBase || !ctxBase.ligado || !cliente) return null;
    const ids = entradas.filter((x) => x.fonte === 'PEDIDO').map((x) => x.reg.id);
    const linhas = ids.length ? await prisma.pedidoLocalEntrega.findMany({ where: { pedidoId: { in: ids } } }) : [];
    const porPedido = new Map(linhas.map((l) => [l.pedidoId, l]));
    const ctx = { cliente, loja: ctxBase.loja, config: ctxBase.config };
    const mapa = new Map();
    for (const x of entradas) mapa.set(`${x.fonte}:${x.reg.id}`, localDaEntrada(x, ctx, porPedido));
    return mapa;
}

/**
 * `locaisEntrega` do reconhecimento (só com o recurso ligado). `telefoneEmVariosCadastros`: o telefone bate com mais de um cliente
 * (a Ana não cadastra loja nesse caso — não dá para saber de qual cliente seria).
 */
function blocoLocaisEntrega(ctx, cliente, { telefoneEmVariosCadastros = false } = {}) {
    const cad = enderecoDe({ logradouro: cliente.End_Logradouro, numero: cliente.End_Numero, bairro: cliente.End_Bairro });
    const loja = ctx.loja;
    return {
        perguntar: !!loja,
        cadastro: { cidade: limpo(cliente.End_Cidade), resumo: resumoCurto(cad) },
        outraLoja: loja ? {
            cidade: limpo(loja.cidade), resumo: resumoCurto(loja), referencia: limpo(loja.referencia), temPontoNoMapa: !!pontoValido(loja.pontoGps),
        } : null,
        podeCadastrarOutraLoja: ctx.editor === true && !loja && !telefoneEmVariosCadastros,
    };
}

/**
 * `localEntrega` do pedido que ACABOU de entrar na fila (resposta do POST /congelados/pedido, inclusive no retry idempotente) —
 * lê o Json gravado na fila. → { incluir: boolean, valor } (`incluir:false` = recurso desligado: a chave não existe).
 */
async function localDaFilaGravada(reg) {
    const config = await localEntrega.lerConfigInterna();
    if (!configLigada(config)) return { incluir: false };
    let cliente = null;
    let loja = null;
    const conta = reg.congeladosClienteId
        ? await prisma.congeladosCliente.findUnique({ where: { id: reg.congeladosClienteId }, select: { clienteUuid: true } })
        : null;
    if (conta && conta.clienteUuid) {
        cliente = await prisma.cliente.findUnique({ where: { UUID: conta.clienteUuid }, select: localEntrega.SELECT_ENTRADA_CLIENTE });
        const linha = await localEntrega.obterDoCliente(conta.clienteUuid);
        loja = lojaAtiva(linha) ? linha : null;
    }
    return { incluir: true, valor: localDaEntrada({ fonte: 'FILA', reg }, { cliente, loja, config }, new Map()) };
}

module.exports = {
    STATUS_FILA_ABERTA, MODO_DA_API, MODO_PARA_API, erroLE,
    resumoCurto, carregarContexto, filaJsonDe, canonico, validarEscolha,
    calcularLocalIA, localDaEntrada, locaisDoLote, blocoLocaisEntrega, localDaFilaGravada,
};
