// API da Ana (/api/ia-consulta/v1) — acrescenta uma INFORMAÇÃO a UM pedido que ainda não foi entregue (v1.10.0).
//
// POST /cliente/pedido/observacao  { telefone, fonte: 'PEDIDO'|'FILA'|'KITFESTA', numero, pedidoId?, tipo?, texto, idempotencyKey? }
//
// Regras (docs/regras/api-ia.md):
//   • identificação SÓ por telefone (chaveTelefone estrita). CPF/CNPJ no body é ignorado;
//   • número/id inexistente, de outro cliente ou telefone que não bate → { encontrado: false } (sem revelar existência);
//   • `Pedido.numero` NÃO é único (#, ZZ# e BN# têm sequências próprias): `pedidoId` tem preferência; só com `numero`
//     e mais de um candidato aberto → 409 PEDIDO_AMBIGUO + candidatos. Nunca "o mais recente" para gravar;
//   • NÃO envia WhatsApp, NÃO toca Pedido.observacoes (NF-e/recibo), não recalcula nada;
//   • leitura e contagem devolvidas à Ana: só as de origem ANA (o que a equipe escreve é interno).
// Regra de bloqueio, dedupe, limite e travas: services/pedidoObservacaoService.js (a MESMA da tela).
const prisma = require('../config/database');
const iaCliente = require('./iaClienteService');
const obs = require('./pedidoObservacaoService');
const { chaveTelefone } = require('../utils/telefoneChave');

const FONTES = ['PEDIDO', 'FILA', 'KITFESTA'];
const TIPOS = ['NORMAL', 'ESPECIAL', 'BONIFICACAO'];
const INT4_MAX = 2147483647; // numero acima disso estoura a coluna INT4 no Prisma
const MAX_CANDIDATOS = 20;

const erro = (status, mensagem, codigo, extra = {}) => Object.assign(new Error(mensagem), { status, codigo, ...extra });
const mascarar = (tel) => { const d = String(tel || '').replace(/\D/g, ''); return d ? `***${d.slice(-4)}` : null; };
const naoEncontrado = () => ({ encontrado: false });
const tipoDe = (p) => (p.bonificacao ? 'BONIFICACAO' : (p.especial ? 'ESPECIAL' : 'NORMAL'));
const whereTipo = (tipo) => {
    if (tipo === 'BONIFICACAO') return { bonificacao: true };
    if (tipo === 'ESPECIAL') return { especial: true, bonificacao: false };
    if (tipo === 'NORMAL') return { especial: false, bonificacao: false };
    return {};
};

function lerEntrada(body) {
    const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const telefone = String(b.telefone == null ? '' : b.telefone).trim();
    if (!chaveTelefone(telefone)) throw erro(400, 'Informe o telefone do cliente.', 'TELEFONE_OBRIGATORIO');

    const pedidoId = typeof b.pedidoId === 'string' && b.pedidoId.trim() ? b.pedidoId.trim().slice(0, 64).replace(/\u0000/g, '') : null;
    let numero = typeof b.numero === 'string' && /^\d+$/.test(b.numero.trim()) ? parseInt(b.numero, 10) : b.numero;
    const semNumero = numero === undefined || numero === null || numero === '';
    if (semNumero && pedidoId) numero = null;
    else if (!Number.isInteger(numero) || numero <= 0 || numero > INT4_MAX) throw erro(400, 'Número do pedido inválido.', 'NUMERO_INVALIDO');

    const fonte = String(b.fonte == null ? '' : b.fonte).trim().toUpperCase();
    if (!FONTES.includes(fonte)) throw erro(400, 'fonte deve ser PEDIDO, FILA ou KITFESTA.', 'FONTE_INVALIDA');

    const tipo = b.tipo == null || b.tipo === '' ? null : String(b.tipo).trim().toUpperCase();
    if (tipo && !TIPOS.includes(tipo)) throw erro(400, 'tipo deve ser NORMAL, ESPECIAL ou BONIFICACAO.', 'TIPO_INVALIDO');

    return { telefone, numero, pedidoId, fonte, tipo, texto: obs.validarTexto(b.texto), idempotencyKey: obs.normalizarChave(b.idempotencyKey) };
}

// fonte PEDIDO → { alvo, numero } | null (não é do cliente / não existe)
async function alvoPedido({ telefone, numero, pedidoId, tipo, texto, idempotencyKey }) {
    const cliente = await iaCliente.clientePorTelefone(telefone);
    if (!cliente) return null;
    const candidatos = await prisma.pedido.findMany({
        where: {
            clienteId: cliente.UUID, // SEMPRE preso ao cliente do telefone
            statusEnvio: { not: 'EXCLUIDO' },
            ...(pedidoId ? { id: pedidoId } : { numero, ...whereTipo(tipo) }),
        },
        orderBy: { createdAt: 'desc' },
        take: MAX_CANDIDATOS,
        select: { ...obs.SELECT_PEDIDO_BLOQUEIO, numero: true, especial: true, bonificacao: true, dataVenda: true },
    });
    if (!candidatos.length) return null;
    const escolher = (p) => ({ alvo: { pedidoId: p.id }, numero: p.numero });
    if (candidatos.length === 1) return escolher(candidatos[0]);

    // Mesmo número em mais de um pedido do cliente: só vale escolher se houver UM só ainda aberto
    const ids = candidatos.map((p) => p.id);
    const quadro = await prisma.deliveryStatus.findMany({ where: { pedidoId: { in: ids } }, select: { pedidoId: true, etapa: true } });
    const etapa = new Map(quadro.map((d) => [d.pedidoId, d.etapa]));
    const abertos = candidatos.filter((p) => !obs.avaliarBloqueio({ pedido: p, etapaDelivery: etapa.get(p.id) || null }));
    // repetição do bot (o pedido pode ter sido entregue depois): a gravação original manda, em qualquer candidato.
    // Mesmo critério de `adicionar`: com chave, só chave E texto iguais (chave com outro texto não puxa o pedido
    // antigo); sem chave, o texto, e só quando não sobrou nenhum aberto
    const jaGravadas = await obs.buscarPorPedidos(ids, { origem: 'ANA' });
    const doRetry = candidatos.find((p) => (jaGravadas.get(p.id) || []).some((o) =>
        o.texto === texto && (idempotencyKey ? o.idempotencyKey === idempotencyKey : !abertos.length)));
    if (doRetry) return escolher(doRetry);
    if (abertos.length > 1) {
        throw erro(409, 'Há mais de um pedido aberto com esse número. Informe o pedidoId.', 'PEDIDO_AMBIGUO', {
            candidatos: abertos.map((p) => ({ pedidoId: p.id, tipo: tipoDe(p), numero: p.numero, dataPrevista: p.dataVenda })),
        });
    }
    return escolher(abertos[0] || candidatos[0]); // nenhum aberto: a gravação recusa com o motivo
}

// fonte FILA (site de congelados) / KITFESTA → { alvo, numero } | null. Dono = telefone do registro, da conta do
// site ou do cliente vinculado à conta (cobre visitante sem cadastro) — mesma checagem do endereço de entrega.
async function alvoFila({ telefone, numero, pedidoId, fonte }) {
    const kit = fonte === 'KITFESTA';
    const relConta = kit ? 'kitFestaCliente' : 'congeladosCliente';
    const reg = await (kit ? prisma.kitFestaPedido : prisma.congeladosPedido).findUnique({
        where: pedidoId ? { id: pedidoId } : { numero },
        select: { id: true, numero: true, telefoneCliente: true, [relConta]: { select: { telefone: true, clienteUuid: true } } },
    });
    if (!reg) return null;
    const alvo = chaveTelefone(telefone);
    const conta = reg[relConta] || null;
    let dono = chaveTelefone(reg.telefoneCliente) === alvo || chaveTelefone(conta?.telefone) === alvo;
    if (!dono && conta?.clienteUuid) {
        const cliente = await iaCliente.clientePorTelefone(telefone);
        dono = !!cliente && cliente.UUID === conta.clienteUuid;
    }
    if (!dono) return null;
    return { alvo: kit ? { kitFestaPedidoId: reg.id } : { congeladosPedidoId: reg.id }, numero: reg.numero };
}

async function acrescentarObservacao(body) {
    const e = lerEntrada(body);
    const achado = e.fonte === 'PEDIDO' ? await alvoPedido(e) : await alvoFila(e);
    if (!achado) return naoEncontrado();

    let r;
    try {
        r = await obs.adicionar({
            alvo: achado.alvo, texto: e.texto, origem: 'ANA', idempotencyKey: e.idempotencyKey, telefoneFinal: mascarar(e.telefone),
        });
    } catch (err) {
        if (err.codigo === 'PEDIDO_NAO_ENCONTRADO') return naoEncontrado(); // sumiu entre a busca e a gravação
        throw err;
    }
    return {
        encontrado: true,
        gravado: r.gravado,
        jaGravado: !r.gravado,
        fonte: e.fonte,
        numero: achado.numero,
        pedidoId: r.pedidoId,
        observacao: obs.serializar(r.observacao),
        total: r.observacoes.filter((o) => o.origem === 'ANA').length, // nunca conta o que é interno da equipe
    };
}

module.exports = { acrescentarObservacao, FONTES, TIPOS };
