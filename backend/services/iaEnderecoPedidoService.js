// API da Ana (/api/ia-consulta/v1) — grava o ENDEREÇO DE ENTREGA e o LINK DA LOCALIZAÇÃO de UM pedido (v1.9.0).
//
// POST /cliente/pedido/endereco-entrega  { telefone, numero, fonte: 'PEDIDO'|'KITFESTA', enderecoEntrega?, linkLocalizacao? }
//
// Regras (CLAUDE.md, API de IA):
//   • identificação SÓ por telefone (chaveTelefone estrita, igual a pedidoPorNumero). CPF/CNPJ no body é ignorado;
//   • número inexistente, de outro cliente ou telefone que não bate → { encontrado: false } (mesma resposta, sem vazar existência);
//   • NÃO grava no cadastro do cliente, NÃO cria local de entrega do cliente, NÃO envia WhatsApp;
//   • semântica parcial: chave ausente = não mexe; precisa de ao menos uma; enderecoEntrega vazio/null é RECUSADO
//     (a Ana corrige, não apaga); linkLocalizacao null/"" apaga só o link;
//   • idempotente: repetir o mesmo conteúdo devolve gravado:false / jaGravado:true (retry do bot é seguro);
//   • o endereço fica só para o escritório/Delivery: o motorista e o mapa continuam no cadastro (visivelParaMotorista:false).
// Validação do texto/link e gravação: utils/enderecoEntrega.js + services/localEntregaService.js (as MESMAS da tela da equipe).
const prisma = require('../config/database');
const iaCliente = require('./iaClienteService');
const localEntrega = require('./localEntregaService');
const { validarTextoEndereco, validarLinkLocalizacao } = require('../utils/enderecoEntrega');
const { chaveTelefone } = require('../utils/telefoneChave');

const FONTES = ['PEDIDO', 'KITFESTA'];
const INT4_MAX = 2147483647; // numero acima disso estoura a coluna INT4 no Prisma

const erro = (status, mensagem, codigo) => Object.assign(new Error(mensagem), { status, codigo });
const tem = (b, k) => Object.prototype.hasOwnProperty.call(b, k) && b[k] !== undefined;
const mascarar = (tel) => { const d = String(tel || '').replace(/\D/g, ''); return d ? `***${d.slice(-4)}` : null; };

async function gravarEnderecoPedido(body) {
    const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};

    // ── entrada ──
    const telefone = String(b.telefone == null ? '' : b.telefone).trim();
    if (!chaveTelefone(telefone)) throw erro(400, 'Informe o telefone do cliente.', 'TELEFONE_OBRIGATORIO');
    const numero = typeof b.numero === 'string' && /^\d+$/.test(b.numero.trim()) ? parseInt(b.numero, 10) : b.numero;
    if (!Number.isInteger(numero) || numero <= 0 || numero > INT4_MAX) throw erro(400, 'Número do pedido inválido.', 'NUMERO_INVALIDO');
    const fonte = String(b.fonte == null ? '' : b.fonte).trim().toUpperCase();
    if (!FONTES.includes(fonte)) throw erro(400, 'fonte deve ser PEDIDO ou KITFESTA.', 'FONTE_INVALIDA');
    if (!tem(b, 'enderecoEntrega') && !tem(b, 'linkLocalizacao')) {
        throw erro(400, 'Informe enderecoEntrega e/ou linkLocalizacao.', 'NADA_PARA_GRAVAR');
    }
    const texto = tem(b, 'enderecoEntrega') ? validarTextoEndereco(b.enderecoEntrega, { obrigatorio: true }) : undefined;
    const link = tem(b, 'linkLocalizacao') ? validarLinkLocalizacao(b.linkLocalizacao) : undefined;

    // ── identificação (telefone) ──
    const naoEncontrado = { encontrado: false };
    const alvo = chaveTelefone(telefone);
    let alvoDoPedido = null; // { tipo: 'KIT', kitId } | { tipo: 'PEDIDO', pedidoId }

    if (fonte === 'PEDIDO') {
        const cliente = await iaCliente.clientePorTelefone(telefone);
        if (!cliente) return naoEncontrado;
        const pedido = await prisma.pedido.findFirst({
            where: { numero, clienteId: cliente.UUID, statusEnvio: { not: 'EXCLUIDO' } },
            orderBy: { createdAt: 'desc' },
            select: { id: true, embarqueId: true, kitFestaPedido: { select: { id: true } } },
        });
        if (!pedido) return naoEncontrado;
        if (pedido.kitFestaPedido) alvoDoPedido = { tipo: 'KIT', kitId: pedido.kitFestaPedido.id };
        else {
            if (pedido.embarqueId) {
                throw erro(409, 'O pedido já está numa carga — a equipe confere o endereço.', 'PEDIDO_EM_CARGA');
            }
            alvoDoPedido = { tipo: 'PEDIDO', pedidoId: pedido.id };
        }
    } else {
        const kp = await prisma.kitFestaPedido.findUnique({
            where: { numero },
            select: { id: true, telefoneCliente: true, kitFestaCliente: { select: { telefone: true, clienteUuid: true } } },
        });
        if (!kp) return naoEncontrado;
        let dono = chaveTelefone(kp.telefoneCliente) === alvo
            || chaveTelefone(kp.kitFestaCliente && kp.kitFestaCliente.telefone) === alvo;
        if (!dono && kp.kitFestaCliente && kp.kitFestaCliente.clienteUuid) {
            const cliente = await iaCliente.clientePorTelefone(telefone);
            dono = !!cliente && cliente.UUID === kp.kitFestaCliente.clienteUuid;
        }
        if (!dono) return naoEncontrado;
        alvoDoPedido = { tipo: 'KIT', kitId: kp.id };
    }

    // ── gravação (mesmas funções da tela da equipe; origem ANA) ──
    const extra = { telefone: mascarar(telefone), fonte, numeroInformado: numero };
    const r = alvoDoPedido.tipo === 'KIT'
        ? await localEntrega.gravarEnderecoDoKit({ kitId: alvoDoPedido.kitId, texto, link, autor: null, origem: 'ANA', extra })
        : await localEntrega.gravarEnderecoDoPedido({ pedidoId: alvoDoPedido.pedidoId, texto, link, autor: null, origem: 'ANA', extra });

    return {
        encontrado: true,
        gravado: r.gravado,
        jaGravado: !r.gravado,
        fonte,
        numero,
        enderecoEntrega: r.texto == null ? null : r.texto,
        linkLocalizacao: r.link == null ? null : r.link,
        visivelParaMotorista: false,
    };
}

module.exports = { gravarEnderecoPedido, FONTES };
