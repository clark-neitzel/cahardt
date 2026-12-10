// API da Ana (/api/ia-consulta/v1, v1.11.0) — LOCAL DE ENTREGA: os dois endpoints de escrita.
//
// POST /cliente/local-entrega          { telefone, logradouro, cidade, ..., confirmadoPeloCliente } → cadastra a "outra loja"
// POST /cliente/pedido/local-entrega   { telefone, fonte:'PEDIDO'|'FILA', numero?, pedidoId?, tipo?, localEntrega:{...} }
//                                      → muda o local de entrega de UM pedido que ainda não saiu
//
// Regras (CLAUDE.md, API de IA — docs/plano-fatia7-local-de-entrega.md):
//   • identificação SÓ por telefone (chaveTelefone estrita). CPF/CNPJ no corpo é ignorado;
//   • número/id inexistente, de outro cliente ou telefone que não bate → { encontrado: false } (mesma resposta; não vaza existência);
//   • erro NUNCA devolve o endereço da loja e o log NUNCA leva endereço (só o telefone mascarado e o código do erro);
//   • "outra loja" só é CRIADA pela Ana — nunca troca a que existe (JA_TEM_OUTRA_LOJA); quem troca é a equipe;
//   • nada aqui manda WhatsApp, nada grava arquivo; `visivelParaMotorista` continua false (o motorista segue no cadastro);
//   • a validação e a gravação são as MESMAS do app (localEntregaService / utils/enderecoEntrega).
const prisma = require('../config/database');
const iaCliente = require('./iaClienteService');
const localEntrega = require('./localEntregaService');
const obs = require('./pedidoObservacaoService');
const serializer = require('./iaLocalEntregaSerializer');
const { configLigada, lojaAtiva, divergeDoCadastro, montarTexto, enderecoDe, pontoValido, dentroDoBrasil, coordenadaDoLink, validarLinkLocalizacao } = require('../utils/enderecoEntrega');
const { normalizarCidade } = require('../utils/cidade');
const { chaveTelefone } = require('../utils/telefoneChave');

const { erroLE, validarEscolha, resumoCurto, STATUS_FILA_ABERTA } = serializer;

const FONTES = ['PEDIDO', 'FILA'];
const TIPOS = ['NORMAL', 'ESPECIAL', 'BONIFICACAO'];
const INT4_MAX = 2147483647; // numero acima disso estoura a coluna INT4 no Prisma
const MAX_CANDIDATOS = 20;
const AUTOR_ANA = Object.freeze({ id: null, nome: 'Ana (WhatsApp)' });
// campos de texto da outra loja que a Ana pode mandar (o ponto vem de latitude/longitude ou do link)
const CAMPOS_LOJA = ['logradouro', 'numero', 'complemento', 'bairro', 'cidade', 'estado', 'cep', 'referencia'];

const erro = (status, mensagem, codigo, extra = {}) => Object.assign(new Error(mensagem), { status, codigo, code: codigo, ...extra });
const naoEncontrado = () => ({ encontrado: false });
const objetoOuVazio = (b) => (b && typeof b === 'object' && !Array.isArray(b) ? b : {});
const tem = (b, k) => Object.prototype.hasOwnProperty.call(b, k) && b[k] !== undefined;
const tipoDe = (p) => (p.bonificacao ? 'BONIFICACAO' : (p.especial ? 'ESPECIAL' : 'NORMAL'));
const whereTipo = (tipo) => {
    if (tipo === 'BONIFICACAO') return { bonificacao: true };
    if (tipo === 'ESPECIAL') return { especial: true, bonificacao: false };
    if (tipo === 'NORMAL') return { especial: false, bonificacao: false };
    return {};
};
const nz = (v) => (v == null || String(v).trim() === '' ? null : String(v).trim());

// Leitura ESTRITA da config nas escritas: banco falhando = erro 500 claro (o bot repete), nunca "desligado" por engano.
async function configParaEscrita() {
    try { return await localEntrega.lerConfigInterna({ estrito: true }); } catch (e) {
        console.error('[IaLocalEntrega] não consegui ler a configuração do local de entrega (nada foi gravado):', e.message);
        throw erroLE(500, 'Não deu para ler o local de entrega agora. Tente de novo.', 'LOCAL_ENTREGA_INDISPONIVEL');
    }
}
const exigirLigado = (config, { editor = false } = {}) => {
    if (!configLigada(config) || (editor && config.editor !== true)) {
        throw erroLE(409, 'O local de entrega ainda não está ligado no sistema. Anote o combinado em observacaoInterna e avise a equipe.', 'LOCAL_ENTREGA_DESLIGADO');
    }
};

// Erros do localEntregaService → códigos da API (SEM_LOJA vira SEM_OUTRA_LOJA)
function traduzir(e) {
    if (e && e.codigo === 'SEM_LOJA') return erro(409, 'Este cliente não tem outra loja cadastrada.', 'SEM_OUTRA_LOJA');
    return e;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// POST /cliente/local-entrega — cadastra a outra loja (só CRIA)
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

// latitude/longitude juntos (números ou texto numérico) → "lat,lng"; os dois ausentes → undefined; qualquer outra coisa → PONTO_INVALIDO
function pontoDoCorpo(b) {
    const falta = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
    const temLat = !falta(b.latitude);
    const temLng = !falta(b.longitude);
    if (!temLat && !temLng) return undefined;
    const invalido = () => erro(400, 'Ponto no mapa inválido: informe latitude e longitude juntas, dentro do Brasil.', 'PONTO_INVALIDO');
    if (!temLat || !temLng) throw invalido();
    const num = (v) => (typeof v === 'number' || (typeof v === 'string' && /^\s*-?\d+(?:\.\d+)?\s*$/.test(v)) ? Number(v) : NaN);
    const lat = num(b.latitude);
    const lng = num(b.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !pontoValido(`${lat},${lng}`) || !dentroDoBrasil(lat, lng)) throw invalido();
    return `${lat},${lng}`;
}

async function cadastrarOutraLoja(body) {
    const b = objetoOuVazio(body);

    // 1) telefone → 2) confirmação do cliente → 3) recurso ligado (com o cadastro pela Ana liberado) → 4) quem é → 5) validação → 6) grava
    const telefone = String(b.telefone == null ? '' : b.telefone).trim();
    if (!chaveTelefone(telefone)) throw erro(400, 'Informe o telefone do cliente.', 'TELEFONE_OBRIGATORIO');
    if (b.confirmadoPeloCliente !== true) {
        throw erro(400, 'Só cadastre a outra loja depois que o cliente confirmar o endereço: envie confirmadoPeloCliente: true.', 'CONFIRMACAO_OBRIGATORIA');
    }
    const config = await configParaEscrita();
    exigirLigado(config, { editor: true });

    const clientes = await iaCliente.clientesPorTelefone(telefone);
    if (!clientes.length) return naoEncontrado();
    if (clientes.length > 1) {
        throw erro(409, 'Este telefone está em mais de um cadastro. A equipe precisa cadastrar a outra loja.', 'TELEFONE_EM_VARIOS_CADASTROS');
    }
    const cliente = clientes[0];

    // endereço: só os campos que vieram (o resto fica como o cadastro da loja já tem). Erro sem `codigo` = ENDERECO_INVALIDO.
    const bruto = {};
    for (const c of CAMPOS_LOJA) if (tem(b, c)) bruto[c] = b[c];
    let pontoGps = pontoDoCorpo(b);
    let link;
    if (tem(b, 'linkLocalizacao')) link = validarLinkLocalizacao(b.linkLocalizacao); // LINK_INVALIDO; a tabela da loja não guarda link
    if (pontoGps === undefined && link) { const doLink = coordenadaDoLink(link); if (doLink) pontoGps = doLink; }
    const endereco = { ...bruto, ...(pontoGps !== undefined ? { pontoGps } : {}) };

    let novo;
    try {
        novo = localEntrega.validarEndereco(endereco);
        localEntrega.prepararGravacaoCliente(null, novo); // ENDERECO_INCOMPLETO (rua + cidade) — a mesma regra do cadastro
    } catch (e) {
        if (e && e.codigo) throw e;
        if (e && e.status === 400) throw erro(400, e.message, 'ENDERECO_INVALIDO');
        throw e;
    }

    // a "outra loja" não pode ser o próprio endereço do cadastro (não é outra loja)
    const texto = montarTexto(enderecoDe(novo));
    if (divergeDoCadastro(texto, cliente) === false && normalizarCidade(novo.cidade) === normalizarCidade(cliente.End_Cidade)) {
        throw erro(409, 'Esse endereço é o mesmo do cadastro do cliente. Para entregar no cadastro, escolha CADASTRO no pedido.', 'ENDERECO_IGUAL_CADASTRO');
    }

    let r;
    try {
        r = await localEntrega.gravarDoCliente({
            clienteUuid: cliente.UUID, endereco, origem: 'ANA', autor: AUTOR_ANA, somenteSeNaoTem: true,
            motivo: 'Cadastrada pela Ana (WhatsApp) com a confirmação do cliente',
        });
    } catch (e) { throw traduzir(e); }

    const loja = r.local || {};
    return {
        encontrado: true,
        gravado: r.gravado,
        jaGravado: !r.gravado,
        outraLoja: { cidade: nz(loja.cidade), resumo: resumoCurto(loja), referencia: nz(loja.referencia), temPontoNoMapa: !!pontoValido(loja.pontoGps) },
    };
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// POST /cliente/pedido/local-entrega — muda o local de UM pedido (pedido real ou fila do site)
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

function lerEntradaPedido(body) {
    const b = objetoOuVazio(body);
    const telefone = String(b.telefone == null ? '' : b.telefone).trim();
    if (!chaveTelefone(telefone)) throw erro(400, 'Informe o telefone do cliente.', 'TELEFONE_OBRIGATORIO');

    const pedidoId = typeof b.pedidoId === 'string' && b.pedidoId.trim() ? b.pedidoId.trim().slice(0, 64).replace(/\u0000/g, '') : null;
    let numero = typeof b.numero === 'string' && /^\d+$/.test(b.numero.trim()) ? parseInt(b.numero, 10) : b.numero;
    const semNumero = numero === undefined || numero === null || numero === '';
    if (semNumero && pedidoId) numero = null;
    else if (!Number.isInteger(numero) || numero <= 0 || numero > INT4_MAX) throw erro(400, 'Número do pedido inválido.', 'NUMERO_INVALIDO');

    const fonte = String(b.fonte == null ? '' : b.fonte).trim().toUpperCase();
    if (!FONTES.includes(fonte)) throw erro(400, 'fonte deve ser PEDIDO ou FILA.', 'FONTE_INVALIDA');
    const tipo = b.tipo == null || b.tipo === '' ? null : String(b.tipo).trim().toUpperCase();
    if (tipo && !TIPOS.includes(tipo)) throw erro(400, 'tipo deve ser NORMAL, ESPECIAL ou BONIFICACAO.', 'TIPO_INVALIDO');
    return { telefone, numero, pedidoId, fonte, tipo, localEntrega: b.localEntrega };
}

// A escolha guardada na linha do pedido já é a que a Ana mandou? (retry do bot = jaGravado, nunca erro)
function mesmaEscolhaNoPedido(linha, escolha) {
    if (!linha || String(linha.modo || '').toUpperCase() !== escolha.modoInterno) return false;
    if (escolha.modoInterno !== 'AVULSO') return true;
    const e = escolha.endereco || {};
    return nz(linha.enderecoTexto) === nz(e.texto) && nz(linha.cidade) === nz(e.cidade) && nz(linha.linkLocalizacao) === nz(e.linkLocalizacao);
}

// `localEntrega` (LocalEntregaIA) da resposta — a mesma conta das telas. Falhou → null (a gravação já foi feita; nunca vira erro).
async function localDoPedidoParaResposta({ cliente, pedidoId, config }) {
    try {
        const [ped, linha, loja] = await Promise.all([
            prisma.pedido.findUnique({ where: { id: pedidoId }, select: { createdAt: true, statusEntrega: true, cancelado: true, statusEnvio: true } }),
            localEntrega.obterDoPedido(pedidoId),
            localEntrega.obterDoCliente(cliente.UUID),
        ]);
        if (!ped) return null;
        return serializer.calcularLocalIA({ cliente, loja: lojaAtiva(loja) ? loja : null, pedidoLocal: linha, pedido: ped, config });
    } catch (e) {
        console.error('[IaLocalEntrega] local gravado, mas não consegui montar a resposta completa:', e.message);
        return null;
    }
}

// Grava no PEDIDO REAL (já validado como do cliente e editável). → resposta final
async function gravarNoPedidoReal({ cliente, pedidoId, numero, fonte, escolha, config }) {
    let r;
    try {
        r = await localEntrega.gravarDoPedido({
            pedidoId, modo: escolha.modoInterno, endereco: escolha.endereco, autor: AUTOR_ANA, podeApagarEndereco: true, origem: 'ANA',
        });
    } catch (e) {
        if (e && e.status === 404 && !e.codigo) return naoEncontrado(); // sumiu entre a leitura e a gravação
        throw traduzir(e);
    }
    return {
        encontrado: true, gravado: r.gravado, jaGravado: !r.gravado, fonte, numero, pedidoId,
        localEntrega: await localDoPedidoParaResposta({ cliente, pedidoId, config }),
    };
}

// Travas do pedido REAL que valem para as duas fontes (PEDIDO e FILA já aprovada): em carga ou com a entrega já andando no quadro.
function travasDoPedido({ embarqueId, etapaDelivery }) {
    if (embarqueId) throw erro(409, 'O pedido já está numa carga — a equipe confere o local de entrega.', 'PEDIDO_EM_CARGA');
    if (etapaDelivery === 'ENTREGUE') throw erro(409, 'O local de entrega só pode ser alterado enquanto a entrega está pendente.', 'ENTREGA_NAO_PENDENTE');
}

// Fila JÁ APROVADA → o pedido real que ela gerou. O pedido TEM que ser do dono da fila (clienteId) e passa pelas mesmas travas do
// fonte PEDIDO; repetir a escolha que já está gravada continua jaGravado (retry nunca vira erro, mesmo com o pedido já em carga).
async function aplicarFilaNoPedidoReal({ cliente, clienteUuid, pedidoId, numero, escolha, config }) {
    const encerrado = () => erro(409, 'Este pedido já foi aprovado. A equipe confere o local de entrega.', 'PEDIDO_ENCERRADO');
    if (!cliente) throw encerrado(); // a conversão exige cliente; sem ele não há onde aplicar
    const ped = await prisma.pedido.findUnique({ where: { id: pedidoId }, select: { id: true, clienteId: true, embarqueId: true } });
    if (!ped || ped.clienteId !== clienteUuid) throw encerrado(); // pedido de outro cliente nunca é tocado
    const linha = await localEntrega.obterDoPedido(ped.id);
    if (mesmaEscolhaNoPedido(linha, escolha)) {
        return {
            encontrado: true, gravado: false, jaGravado: true, fonte: 'FILA', numero, pedidoId: ped.id,
            localEntrega: await localDoPedidoParaResposta({ cliente, pedidoId: ped.id, config }),
        };
    }
    const quadro = await prisma.deliveryStatus.findMany({ where: { pedidoId: { in: [ped.id] } }, select: { pedidoId: true, etapa: true } });
    travasDoPedido({ embarqueId: ped.embarqueId, etapaDelivery: quadro[0] ? quadro[0].etapa : null });
    return gravarNoPedidoReal({ cliente, pedidoId: ped.id, numero, fonte: 'FILA', escolha, config });
}

// fonte PEDIDO → resposta | lança
async function alterarNoPedido({ cliente, telefone, numero, pedidoId, tipo, escolha, config }) {
    const candidatos = await prisma.pedido.findMany({
        where: {
            clienteId: cliente.UUID, // SEMPRE preso ao cliente do telefone (também a lista de candidatos do PEDIDO_AMBIGUO)
            statusEnvio: { not: 'EXCLUIDO' },
            ...(pedidoId ? { id: pedidoId } : { numero, ...whereTipo(tipo) }),
        },
        orderBy: { createdAt: 'desc' },
        take: MAX_CANDIDATOS,
        select: {
            ...obs.SELECT_PEDIDO_BLOQUEIO, numero: true, especial: true, bonificacao: true, dataVenda: true, embarqueId: true,
            kitFestaPedido: { select: { id: true } }, congeladosPedido: { select: { modo: true } },
        },
    });
    if (!candidatos.length) return naoEncontrado();

    const ids = candidatos.map((p) => p.id);
    const [quadro, linhas] = await Promise.all([
        prisma.deliveryStatus.findMany({ where: { pedidoId: { in: ids } }, select: { pedidoId: true, etapa: true } }),
        prisma.pedidoLocalEntrega.findMany({ where: { pedidoId: { in: ids } } }),
    ]);
    const etapa = new Map(quadro.map((d) => [d.pedidoId, d.etapa]));
    const linhaDe = new Map(linhas.map((l) => [l.pedidoId, l]));

    let alvo;
    if (candidatos.length === 1) alvo = candidatos[0];
    else {
        // Mesmo número em mais de um pedido do cliente (#, ZZ#, BN# têm sequências próprias): só vale escolher se houver UM só aberto.
        // Sem nenhum aberto, o retry do bot (que já gravou) acha o pedido pela escolha igual; senão a gravação recusa com o motivo.
        const abertos = candidatos.filter((p) => !obs.avaliarBloqueio({ pedido: p, etapaDelivery: etapa.get(p.id) || null }));
        if (abertos.length > 1) {
            throw erro(409, 'Há mais de um pedido aberto com esse número. Informe o pedidoId.', 'PEDIDO_AMBIGUO', {
                candidatos: abertos.map((p) => ({ pedidoId: p.id, tipo: tipoDe(p), numero: p.numero, dataPrevista: p.dataVenda })),
            });
        }
        alvo = abertos[0] || candidatos.find((p) => mesmaEscolhaNoPedido(linhaDe.get(p.id), escolha)) || candidatos[0];
    }

    if (alvo.kitFestaPedido) {
        throw erro(409, 'Pedido de Kit Festa: o endereço é combinado em /cliente/pedido/endereco-entrega, não por aqui.', 'PEDIDO_KITFESTA');
    }
    if (alvo.congeladosPedido && String(alvo.congeladosPedido.modo || '').toLowerCase() === 'retirada') {
        throw erro(409, 'Este pedido é para retirada na loja: não tem local de entrega.', 'RETIRADA');
    }
    // retry do bot: já está gravado assim → jaGravado, mesmo que o pedido tenha entrado em carga depois
    if (mesmaEscolhaNoPedido(linhaDe.get(alvo.id), escolha)) {
        return {
            encontrado: true, gravado: false, jaGravado: true, fonte: 'PEDIDO', numero: alvo.numero, pedidoId: alvo.id,
            localEntrega: await localDoPedidoParaResposta({ cliente, pedidoId: alvo.id, config }),
        };
    }
    travasDoPedido({ embarqueId: alvo.embarqueId, etapaDelivery: etapa.get(alvo.id) });

    return gravarNoPedidoReal({ cliente, pedidoId: alvo.id, numero: alvo.numero, fonte: 'PEDIDO', escolha, config });
}

// 1 linha de AuditLog por troca da escolha na FILA (fora de qualquer transação; falha só vai para o log). Guarda só o MODO — nunca endereço.
async function auditarTrocaNaFila({ filaId, antes, depois }) {
    try {
        const modo = (j) => (j && typeof j === 'object' && j.modo ? String(j.modo).toUpperCase() : null);
        await prisma.auditLog.create({
            data: {
                acao: 'LOCAL_ENTREGA_FILA', entidade: 'CongeladosPedido', entidadeId: filaId, usuarioId: 'ANA', usuarioNome: AUTOR_ANA.nome,
                detalhes: JSON.stringify({ origem: 'ANA', antes: { modo: modo(antes) }, depois: { modo: modo(depois) } }),
            },
        });
    } catch (e) {
        console.error('[IaLocalEntrega] falha no log da troca na fila (gravação já efetivada):', e.message);
    }
}

// fonte FILA → resposta | lança. Dono = telefone do registro, da conta do site ou do cliente vinculado à conta (igual ao endereço de entrega).
async function alterarNaFila({ telefone, numero, pedidoId, escolha, config }) {
    const reg = await prisma.congeladosPedido.findUnique({
        where: pedidoId ? { id: pedidoId } : { numero },
        select: {
            id: true, numero: true, status: true, pedidoId: true, modo: true, localEntrega: true, createdAt: true, telefoneCliente: true,
            congeladosCliente: { select: { telefone: true, clienteUuid: true } },
        },
    });
    if (!reg) return naoEncontrado();
    const alvo = chaveTelefone(telefone);
    const conta = reg.congeladosCliente || null;
    let dono = chaveTelefone(reg.telefoneCliente) === alvo || chaveTelefone(conta && conta.telefone) === alvo;
    if (!dono && conta && conta.clienteUuid) {
        const c = await iaCliente.clientePorTelefone(telefone);
        dono = !!c && c.UUID === conta.clienteUuid;
    }
    if (!dono) return naoEncontrado();

    const clienteUuid = conta && conta.clienteUuid ? conta.clienteUuid : null;
    const resposta = async (gravado, pedidoReal) => {
        let local = null;
        try {
            if (pedidoReal) {
                const cliente = clienteUuid ? await prisma.cliente.findUnique({ where: { UUID: clienteUuid } }) : null;
                local = cliente ? await localDoPedidoParaResposta({ cliente, pedidoId: pedidoReal, config }) : null;
            } else {
                const fresco = await prisma.congeladosPedido.findUnique({
                    where: { id: reg.id }, select: { id: true, status: true, modo: true, localEntrega: true, createdAt: true, congeladosClienteId: true },
                });
                const v = fresco ? await serializer.localDaFilaGravada(fresco) : { incluir: false };
                local = v.incluir ? (v.valor == null ? null : v.valor) : null;
            }
        } catch (e) { console.error('[IaLocalEntrega] local da fila gravado, mas não consegui montar a resposta completa:', e.message); }
        return {
            encontrado: true, gravado, jaGravado: !gravado, fonte: 'FILA', numero: reg.numero,
            pedidoId: pedidoReal || reg.id, localEntrega: local,
        };
    };
    const aplicarNoPedidoReal = async (idReal) => {
        const cliente = clienteUuid ? await prisma.cliente.findUnique({ where: { UUID: clienteUuid } }) : null;
        return aplicarFilaNoPedidoReal({ cliente, clienteUuid, pedidoId: idReal, numero: reg.numero, escolha, config });
    };

    if (reg.status === 'RECUSADO' || reg.status === 'CANCELADO') {
        throw erro(409, 'Este pedido foi recusado/cancelado: não dá para mudar o local de entrega.', 'PEDIDO_ENCERRADO');
    }
    if (String(reg.modo || '').toLowerCase() === 'retirada') throw erro(409, 'Este pedido é para retirada na loja: não tem local de entrega.', 'RETIRADA');
    if (reg.status === 'CONVERTIDO') {
        if (!reg.pedidoId) throw erro(409, 'Este pedido já foi aprovado. A equipe confere o local de entrega.', 'PEDIDO_ENCERRADO');
        return aplicarNoPedidoReal(reg.pedidoId);
    }
    if (!STATUS_FILA_ABERTA.includes(reg.status)) throw erro(409, 'Este pedido não está mais na fila de aprovação.', 'PEDIDO_ENCERRADO');

    if (escolha.modoInterno === 'LOJA') {
        const loja = clienteUuid ? await localEntrega.obterDoCliente(clienteUuid) : null;
        if (!lojaAtiva(loja)) throw erro(409, 'Este cliente não tem outra loja cadastrada.', 'SEM_OUTRA_LOJA');
    }
    // retry do bot: a fila já tem exatamente esta escolha
    if (serializer.canonico(reg.localEntrega) === serializer.canonico(escolha.filaJson)) return resposta(false, null);

    // Corrida aprovar × mudar: só mexe se a fila ainda está aberta. A aprovação que já leu a fila e ainda não marcou CONVERTIDO
    // faz o pedido nascer com a escolha antiga (lado seguro: aparece como "falta escolher" para a equipe).
    const r = await prisma.congeladosPedido.updateMany({
        where: { id: reg.id, status: { in: STATUS_FILA_ABERTA } },
        data: { localEntrega: escolha.filaJson },
    });
    if (r.count > 0) {
        await auditarTrocaNaFila({ filaId: reg.id, antes: reg.localEntrega, depois: escolha.filaJson });
        return resposta(true, null);
    }

    const depois = await prisma.congeladosPedido.findUnique({ where: { id: reg.id }, select: { status: true, pedidoId: true } });
    if (depois && depois.status === 'CONVERTIDO' && depois.pedidoId) return aplicarNoPedidoReal(depois.pedidoId);
    throw erro(409, 'Este pedido já não está mais na fila de aprovação.', 'PEDIDO_ENCERRADO');
}

async function alterarLocalPedido(body) {
    const e = lerEntradaPedido(body);
    const config = await configParaEscrita();
    exigirLigado(config);
    const escolha = validarEscolha(e.localEntrega); // 400 com `code` fechado (a MESMA validação do app)

    if (e.fonte === 'FILA') return alterarNaFila({ telefone: e.telefone, numero: e.numero, pedidoId: e.pedidoId, escolha, config });

    const cliente = await iaCliente.clientePorTelefone(e.telefone);
    if (!cliente) return naoEncontrado();
    return alterarNoPedido({ cliente, telefone: e.telefone, numero: e.numero, pedidoId: e.pedidoId, tipo: e.tipo, escolha, config });
}

module.exports = { cadastrarOutraLoja, alterarLocalPedido, FONTES, TIPOS };
