// ─────────────────────────────────────────────────────────────────────────────
// Local de entrega (Entrega 2, 11/2026)
//
// ONDE entregar, quando é diferente do endereço do cadastro. O cadastro (clientes.End_*) continua sendo o
// endereço dos DOCUMENTOS (NF-e, boleto, cobrança) — NADA aqui escreve em `clientes` nem em `pedidos`.
// Tabelas laterais: clientes_local_entrega (1-1 com o cliente), clientes_local_entrega_log (trilha),
// pedidos_local_entrega (1-1 com o pedido: endereço avulso / cadastro forçado / carimbo do destino).
//
// Este serviço é a fonte única de gravação — a tela do cadastro, o "Novo pedido" e (Entrega 3) a Ana chamam
// as mesmas funções (ex.: gravarDoCliente({ clienteUuid, endereco, origem: 'ANA', autor })).
//
// A decisão de "qual endereço usar" é função PURA em utils/enderecoEntrega.js (resolverLocalEntrega).
// Flags (AppConfig 'local_entrega_config'): editor | exibir | operacao | mapa — TUDO desligado por padrão.
// `exibir`+`operacao`+`mapa` ligam juntas; `ligadoEm` guarda desde quando (corte do "falta escolher").
// Nenhuma listagem existente usa o resolvedor ainda (Fatias 3 a 5).
//
// Não geocodifica (aceita pontoGps já pronto "lat,lng"). Log/histórico ficam FORA de qualquer transação,
// em try/catch próprio: log lento ou com falha nunca derruba nem desfaz a gravação.
// ─────────────────────────────────────────────────────────────────────────────
const prisma = require('../config/database');
const {
    resolverLocalEntrega, pontoValido, montarTexto, enderecoDe, lojaAtiva, configLigada,
    validarTextoEndereco, validarLinkLocalizacao, divergeDoCadastro, pedidoAnteriorALoja,
} = require('../utils/enderecoEntrega');
const { normalizarCidade } = require('../utils/cidade');

const CONFIG_KEY = 'local_entrega_config';
const FLAGS = ['editor', 'exibir', 'operacao', 'mapa'];
const CACHE_MS = 30 * 1000;

const CAMPOS_ENDERECO = ['logradouro', 'numero', 'complemento', 'bairro', 'cidade', 'estado', 'cep', 'referencia'];
const LIMITES = { logradouro: 200, numero: 30, complemento: 100, bairro: 100, cidade: 100, estado: 2, cep: 9, referencia: 500 };

const erro = (status, mensagem, codigo) => Object.assign(new Error(mensagem), { status, codigo });

// Zera o "onde entregar" de uma linha de pedidos_local_entrega
const escolhaVazia = () => ({
    pontoGps: null, enderecoTexto: null, linkLocalizacao: null,
    ...Object.fromEntries(CAMPOS_ENDERECO.map((c) => [c, null])),
});

// ── Flags ────────────────────────────────────────────────────────────────────

const CONFIG_PADRAO = Object.freeze({ editor: false, exibir: false, operacao: false, mapa: false });
let _cacheConfig = null; // { em, valor }

// Leitura fresca e ESTRITA (propaga erro) — só para gravar. Quem consome flag usa lerConfig (que falha fechado).
const lerConfigEstrita = async () => {
    const cfg = await prisma.appConfig.findUnique({ where: { key: CONFIG_KEY } });
    const v = (cfg && typeof cfg.value === 'object' && cfg.value) || {};
    const valor = {};
    for (const f of FLAGS) valor[f] = v[f] === true;
    // `ligadoEm` = a PRIMEIRA vez em que as três ligaram juntas. Fica guardado mesmo com o recurso desligado
    // (religar não pode "renovar" a data e isentar, em silêncio, pedidos que estavam em "falta escolher").
    if (typeof v.ligadoEm === 'string' && Number.isFinite(Date.parse(v.ligadoEm))) valor.ligadoEm = v.ligadoEm;
    return valor;
};

// O que sai para quem consome: a chave só aparece com o recurso ligado (desligado, a resposta é a de sempre)
const publica = (valor) => {
    if (configLigada(valor) || !('ligadoEm' in valor)) return valor;
    const { ligadoEm, ...resto } = valor; // eslint-disable-line no-unused-vars
    return resto;
};

// INTERNA (inclui `ligadoEm`, mesmo com ligação parcial): é a que o resolvedor e o carregador usam, senão o corte
// `max(ativadoEm, ligadoEm)` degrada para só `ativadoEm` quando alguém desliga uma das três flags.
// Padrão (telas/listas): falha de leitura vira config desligada + log, e a falha NÃO vai para o cache.
// `{ estrito: true }` (travas: carga e Delivery): falha de leitura PROPAGA o erro — a trava recusa em vez de liberar
// ("falha fechada" de verdade; sem isto um solavanco no banco deixaria passar pedido "falta escolher").
// Carimbo preguiçoso: as três ligadas e sem `ligadoEm` (alguém ligou direto no banco) → carimba na 1ª leitura.
const lerConfigInterna = async ({ estrito = false } = {}) => {
    if (_cacheConfig && Date.now() - _cacheConfig.em < CACHE_MS) return { ..._cacheConfig.valor };
    try {
        let valor = await lerConfigEstrita();
        if (configLigada(valor) && !valor.ligadoEm) {
            try {
                await gravarConfig({}, { id: null, nome: 'Sistema' }); // só carimba (patch vazio) e zera o cache
                valor = await lerConfigEstrita();
            } catch (e) {
                console.error('[LocalEntrega] não consegui carimbar ligadoEm:', e.message); // falta o carimbo = ninguém trava (cinto em faltaEscolherLocal)
            }
        }
        _cacheConfig = { em: Date.now(), valor };
        return { ...valor };
    } catch (e) {
        console.error('[LocalEntrega] falha ao ler config:', e.message);
        if (estrito) throw e;
        return { ...CONFIG_PADRAO };
    }
};

// PÚBLICA (GET /config e quem só precisa das flags): a chave `ligadoEm` só aparece com o recurso ligado
const lerConfig = async () => publica(await lerConfigInterna());

// patch parcial: só chaves conhecidas, só boolean estrito; devolve a config completa gravada.
// Se a leitura do estado atual falhar, PROPAGA o erro (não regrava as outras flags como false).
const gravarConfig = async (patch, autor) => {
    const atual = await lerConfigEstrita();
    const novo = { ...atual };
    for (const f of FLAGS) {
        if (patch && Object.prototype.hasOwnProperty.call(patch, f)) {
            if (typeof patch[f] !== 'boolean') throw erro(400, `"${f}" deve ser true ou false.`);
            novo[f] = patch[f];
        }
    }
    // só carimba na 1ª vez que as três ficam ligadas; depois NUNCA sobrescreve (nem apaga ao desligar)
    if (configLigada(novo) && !novo.ligadoEm) novo.ligadoEm = new Date().toISOString();
    await prisma.appConfig.upsert({
        where: { key: CONFIG_KEY },
        update: { value: novo },
        create: { key: CONFIG_KEY, value: novo },
    });
    _cacheConfig = null;
    const a = autorDe(autor);
    for (const f of FLAGS) {
        if (atual[f] !== novo[f]) {
            console.log('[LocalEntrega] flag alterada ' + JSON.stringify({ flag: f, de: atual[f], para: novo[f], autorId: a.id, autorNome: a.nome, em: new Date().toISOString() }));
        }
    }
    return publica(novo);
};

const flagLigada = async (nome) => (await lerConfig())[nome] === true;

// ── Validação ────────────────────────────────────────────────────────────────

// Aceita só os campos conhecidos; strings aparadas; '' vira null; respeita tamanhos.
// Devolve { ...8 campos, pontoGps } — campos AUSENTES no input ficam `undefined` (= não alterar).
function validarEndereco(input, { exigirConteudo = false } = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw erro(400, 'Informe o endereço do local de entrega.');
    const out = {};
    for (const c of CAMPOS_ENDERECO) {
        if (!Object.prototype.hasOwnProperty.call(input, c) || input[c] === undefined) { out[c] = undefined; continue; }
        const bruto = input[c];
        if (bruto === null) { out[c] = null; continue; }
        if (typeof bruto !== 'string' && typeof bruto !== 'number') throw erro(400, `Campo "${c}" inválido.`);
        if (String(bruto).includes('\u0000')) throw erro(400, `Campo "${c}" contém caractere inválido.`);
        let t = String(bruto).trim();
        if (c === 'estado') t = t.toUpperCase();
        if (c === 'cep' && t) {
            const dig = t.replace(/\D/g, '');
            if (dig.length !== 8) throw erro(400, 'CEP inválido (use 8 dígitos).');
            t = `${dig.slice(0, 5)}-${dig.slice(5)}`;
        }
        if (c === 'estado' && t && !/^[A-Z]{2}$/.test(t)) throw erro(400, 'Estado inválido (use a sigla com 2 letras, ex.: SC).');
        if (c === 'cidade' && t) t = normalizarCidade(t) || '';
        if (t.length > LIMITES[c]) throw erro(400, `Campo "${c}" muito longo (máx. ${LIMITES[c]} caracteres).`);
        out[c] = t === '' ? null : t;
    }
    if (Object.prototype.hasOwnProperty.call(input, 'pontoGps') && input.pontoGps !== undefined) {
        if (input.pontoGps === null || input.pontoGps === '') out.pontoGps = null;
        else {
            if (String(input.pontoGps).includes('\u0000')) throw erro(400, 'Campo "pontoGps" contém caractere inválido.');
            const p = pontoValido(input.pontoGps);
            if (!p) throw erro(400, 'Ponto GPS inválido. Use "lat,lng" (latitude -90 a 90, longitude -180 a 180).');
            out.pontoGps = p;
        }
    } else out.pontoGps = undefined;

    if (exigirConteudo) {
        const tem = montarTexto(enderecoDe(out)) || out.pontoGps;
        if (!tem) throw erro(400, 'Informe ao menos o endereço (rua, bairro, cidade ou CEP) ou o ponto GPS.');
    }
    return out;
}

const autorDe = (autor) => ({
    id: (autor && autor.id) || null,
    nome: (autor && autor.nome) || null,
});

// ── Log (SEMPRE fora de transação, nunca derruba a operação) ─────────────────

const snapshotLocal = (l) => (l ? {
    ativo: l.ativo,
    ...Object.fromEntries(CAMPOS_ENDERECO.map((c) => [c, l[c] == null ? null : l[c]])),
    pontoGps: l.pontoGps == null ? null : l.pontoGps,
} : null);

const diffCampos = (antes, depois) => {
    const n = (v) => (v == null ? null : v);
    return ['ativo', ...CAMPOS_ENDERECO, 'pontoGps'].filter((c) => n(antes && antes[c]) !== n(depois && depois[c]));
};

async function gravarLog({ clienteUuid, tipo, origem, antes, depois, camposAlterados, autor, posicaoAutor, motivo }) {
    try {
        const a = autorDe(autor);
        await prisma.clienteLocalEntregaLog.create({
            data: {
                clienteUuid, tipo, origem: origem || null,
                antes: antes || undefined, depois,
                camposAlterados: camposAlterados || [],
                autorId: a.id, autorNome: a.nome,
                posicaoAutor: posicaoAutor || null, motivo: motivo || null,
            },
        });
    } catch (e) {
        console.error('[LocalEntrega] falha ao gravar log (operação já efetivada):', e.message);
    }
}

// ── Local de entrega do CLIENTE ──────────────────────────────────────────────

async function exigirCliente(clienteUuid) {
    const c = await prisma.cliente.findUnique({ where: { UUID: String(clienteUuid || '') }, select: { UUID: true } });
    if (!c) throw erro(404, 'Cliente não encontrado.');
    return c;
}

const obterDoCliente = async (clienteUuid) => prisma.clienteLocalEntrega.findUnique({ where: { clienteUuid } });

// Histórico (mais recente primeiro) — usado pelo card do cadastro
const historicoDoCliente = async (clienteUuid, limite = 50) => prisma.clienteLocalEntregaLog.findMany({
    where: { clienteUuid }, orderBy: { createdAt: 'desc' }, take: Math.min(Math.max(parseInt(limite) || 50, 1), 200),
});

const violouUnico = (e) => !!(e && e.code === 'P2002');

/**
 * PURA (testável sem banco): dado o local `existente` (ou null) e o endereço já validado (`novo`), decide o que gravar.
 *  - campos AUSENTES no input (undefined) mantêm o que já existia (PUT parcial não apaga);
 *  - texto alterado (rua, número, bairro, cidade, UF, CEP — referência e complemento NÃO movem o ponto) sem ponto novo APAGA o ponto antigo (ele era do texto antigo) → pontoPendente;
 *  - ponto novo zera selo/sugestão (o voto do ponto antigo não vale para o novo);
 *  - rua e cidade são exigidas sobre o resultado MESCLADO (PUT só com `referencia` num local existente funciona);
 *  - sempre reativa (ativo=true); criar ou reativar carimba `ativadoEm` (pedidos abertos antes seguem no cadastro).
 * → { dados, antes, depois, campos, tipo, pontoPendente } — `campos` vazio e existente = nada a gravar.
 */
function prepararGravacaoCliente(existente, novo) {
    const base = existente || {};
    const merged = {};
    for (const c of CAMPOS_ENDERECO) merged[c] = novo[c] !== undefined ? novo[c] : (base[c] == null ? null : base[c]);
    if (merged.cidade) merged.cidade = normalizarCidade(merged.cidade);
    // cidade compara já padronizada: só acertar a grafia não move o ponto
    const antigo = (c) => (base[c] == null ? null : (c === 'cidade' ? normalizarCidade(base[c]) : base[c]));
    const textoMudou = CAMPOS_ENDERECO.filter((c) => c !== 'referencia' && c !== 'complemento').some((c) => antigo(c) !== merged[c]);

    let pontoGps;
    if (novo.pontoGps !== undefined) pontoGps = novo.pontoGps;                  // veio ponto (ou null explícito)
    else if (existente && !textoMudou) pontoGps = existente.pontoGps || null;   // texto igual: mantém o ponto
    else pontoGps = null;                                                       // texto novo sem ponto novo: o antigo era de outro lugar

    if (!merged.logradouro || !merged.cidade) {
        throw erro(400, 'Informe a rua e a cidade da outra loja.', 'ENDERECO_INCOMPLETO');
    }

    const dados = { ...merged, pontoGps, ativo: true };
    if (!existente || existente.ativo === false) dados.ativadoEm = new Date();
    const pontoMudou = (existente ? existente.pontoGps || null : null) !== pontoGps;
    if (existente && pontoMudou) { dados.selo = null; dados.sugestao = null; dados.seloEm = null; }

    const antes = snapshotLocal(existente);
    const depois = snapshotLocal(dados);
    const campos = diffCampos(antes, depois);
    // CRIACAO | ALTERACAO | REATIVACAO (local desativado que volta a valer)
    const tipo = !existente ? 'CRIACAO' : (existente.ativo === false ? 'REATIVACAO' : 'ALTERACAO');
    return { dados, antes, depois, campos, tipo, pontoPendente: !pontoGps };
}

/**
 * Cria/atualiza o local de entrega do cliente (e o reativa). Não toca em `clientes`. Não geocodifica.
 * Atômico o bastante para não duplicar log sob PUTs paralelos, SEM $transaction:
 *   - criar = `create` (PK = cliente); quem perde a corrida (P2002) relê e trata como atualização;
 *   - atualizar = `updateMany` com guarda em `updatedAt` (otimista); quem perde relê e reavalia.
 * Só quem de fato gravou grava o log; quem não mudou nada responde gravado:false.
 * → { gravado, pontoPendente, local }
 */
async function gravarDoCliente({ clienteUuid, endereco, origem, autor, posicaoAutor, motivo }) {
    await exigirCliente(clienteUuid);
    const novo = validarEndereco(endereco);
    const a = autorDe(autor);

    for (let tentativa = 0; tentativa < 5; tentativa++) {
        const existente = await obterDoCliente(clienteUuid);
        const prep = prepararGravacaoCliente(existente, novo);

        if (existente && prep.campos.length === 0) {
            return { gravado: false, pontoPendente: !existente.pontoGps, local: existente };
        }

        let local;
        if (!existente) {
            try {
                local = await prisma.clienteLocalEntrega.create({
                    data: { clienteUuid, ...prep.dados, criadoPorId: a.id, criadoPorNome: a.nome, atualizadoPorNome: a.nome },
                });
            } catch (e) {
                if (violouUnico(e)) continue; // outro PUT criou primeiro: relê e trata como atualização
                throw e;
            }
        } else {
            const r = await prisma.clienteLocalEntrega.updateMany({
                where: { clienteUuid, updatedAt: existente.updatedAt },
                data: { ...prep.dados, atualizadoPorNome: a.nome },
            });
            if (r.count === 0) continue; // alguém mexeu entre a leitura e a gravação: relê
            local = await obterDoCliente(clienteUuid);
        }

        await gravarLog({
            clienteUuid, tipo: prep.tipo, origem,
            antes: prep.antes, depois: prep.depois, camposAlterados: prep.campos, autor: a, posicaoAutor, motivo,
        });
        return { gravado: true, pontoPendente: !local.pontoGps, local };
    }
    throw erro(409, 'O local de entrega foi alterado por outra pessoa ao mesmo tempo. Tente de novo.', 'CONFLITO');
}

/**
 * Pedidos ainda não entregues cujo destino VOLTA ao cadastro se a loja for removida (inclusive os já em carga).
 * É a lista da confirmação de remoção. Só leitura.
 * → [{ id, numero, especial, bonificacao, dataVenda, modo, embarqueNumero }]  (modo: 'LOJA' | 'AVULSO' | 'KIT')
 */
async function pedidosAfetadosPelaLoja(clienteUuid, lojaInformada) {
    const loja = lojaInformada || await obterDoCliente(clienteUuid);
    if (!lojaAtiva(loja)) return [];
    const candidatos = await prisma.pedido.findMany({
        where: {
            clienteId: clienteUuid, statusEntrega: 'PENDENTE', cancelado: false,
            statusEnvio: { not: 'EXCLUIDO' }, devolucaoFinalizada: false,
            OR: [{ localEntrega: { is: { modo: { in: ['LOJA', 'AVULSO'] } } } }, { kitFestaPedido: { isNot: null } }],
        },
        select: {
            id: true, numero: true, especial: true, bonificacao: true, dataVenda: true, createdAt: true,
            embarque: { select: { numero: true } },
            localEntrega: true,
            kitFestaPedido: { select: { modo: true, enderecoEntrega: true, linkLocalizacao: true } },
        },
        orderBy: { dataVenda: 'asc' },
    });
    if (!candidatos.length) return [];
    const cliente = await prisma.cliente.findUnique({
        where: { UUID: clienteUuid },
        select: { End_Logradouro: true, End_Numero: true, End_Complemento: true, End_Bairro: true, End_Cidade: true, End_Estado: true, End_CEP: true, Ponto_GPS: true },
    });

    // Nota: `lerConfigInterna` mantém o `ligadoEm` mesmo com as flags desligadas; então o corte do resolvedor é
    // max(ativadoEm da loja, ligadoEm) — o mesmo critério de quando o recurso está ligado (comportamento intencional).
    const config = await lerConfigInterna();
    return candidatos.filter((p) => {
        // `pedido`+`config`: pedido anterior à loja já está no cadastro (não é "afetado" pela remoção)
        const base = { cliente, kitFesta: p.kitFestaPedido, pedido: { createdAt: p.createdAt }, config };
        const hoje = resolverLocalEntrega({ ...base, clienteLocal: loja, pedidoLocal: p.localEntrega });
        if (hoje.origem === 'CADASTRO' || hoje.origem === 'RETIRADA') return false;
        return resolverLocalEntrega({ ...base, clienteLocal: null, pedidoLocal: p.localEntrega }).origem === 'CADASTRO';
    }).map((p) => ({
        id: p.id, numero: p.numero, especial: p.especial, bonificacao: p.bonificacao, dataVenda: p.dataVenda,
        modo: String((p.localEntrega && p.localEntrega.modo) || 'KIT').toUpperCase(),
        embarqueNumero: p.embarque ? p.embarque.numero : null,
    }));
}

/**
 * Desativa o local (a linha fica). Os pedidos pendentes que apontavam para a loja viram CADASTRO — junto, na
 * mesma transação: senão uma loja cadastrada depois herdaria a escolha antiga.
 * → { desativado, local, pedidosAfetados }
 */
async function desativar({ clienteUuid, origem, autor, posicaoAutor, motivo }) {
    await exigirCliente(clienteUuid);
    const existente = await obterDoCliente(clienteUuid);
    if (!existente || existente.ativo === false) return { desativado: false, local: existente || null, pedidosAfetados: [] };
    const a = autorDe(autor);
    const afetados = await pedidosAfetadosPelaLoja(clienteUuid, existente);

    // guarda `ativo: true` no WHERE: de dois DELETEs paralelos só um desativa (e só ele loga)
    const voltaram = await prisma.$transaction(async (tx) => {
        const r = await tx.clienteLocalEntrega.updateMany({
            where: { clienteUuid, ativo: true }, data: { ativo: false, atualizadoPorNome: a.nome },
        });
        if (r.count === 0) return null;
        const linhas = await tx.pedidoLocalEntrega.findMany({
            where: { modo: 'LOJA', pedido: { is: { clienteId: clienteUuid, statusEntrega: 'PENDENTE' } } },
            select: { pedidoId: true },
        });
        const ids = linhas.map((l) => l.pedidoId);
        if (ids.length) {
            await tx.pedidoLocalEntrega.updateMany({
                where: { pedidoId: { in: ids }, modo: 'LOJA' },
                data: { ...escolhaVazia(), modo: 'CADASTRO', atualizadoPorId: a.id, atualizadoPorNome: a.nome },
            });
        }
        return ids;
    }, { timeout: 20000, maxWait: 10000 });

    const local = await obterDoCliente(clienteUuid);
    if (voltaram === null) return { desativado: false, local, pedidosAfetados: [] };
    await gravarLog({
        clienteUuid, tipo: 'DESATIVACAO', origem, antes: snapshotLocal(existente),
        depois: { ...snapshotLocal(local), pedidosVoltaramAoCadastro: voltaram },
        camposAlterados: ['ativo'], autor: a, posicaoAutor, motivo,
    });
    return { desativado: true, local, pedidosAfetados: afetados };
}

/**
 * Grava só o ponto GPS do local (o texto precisa existir). Ponto novo zera selo/sugestão (voto recomeça).
 * `pontoGps` null limpa o ponto. → { gravado, local }
 */
async function gravarPontoDoCliente({ clienteUuid, pontoGps, origem, autor, posicaoAutor, motivo }) {
    await exigirCliente(clienteUuid);
    let ponto = null;
    if (pontoGps !== null && pontoGps !== '' && pontoGps !== undefined) {
        if (String(pontoGps).includes('\u0000')) throw erro(400, 'Campo "pontoGps" contém caractere inválido.');
        ponto = pontoValido(pontoGps);
        if (!ponto) throw erro(400, 'Ponto GPS inválido. Use "lat,lng" (latitude -90 a 90, longitude -180 a 180).');
    } else if (pontoGps === undefined) {
        throw erro(400, 'Informe o ponto GPS ("lat,lng") ou null para limpar.');
    }
    const a = autorDe(autor);
    for (let tentativa = 0; tentativa < 5; tentativa++) {
        const existente = await obterDoCliente(clienteUuid);
        if (!existente) throw erro(404, 'Este cliente ainda não tem local de entrega. Cadastre o endereço do local primeiro.', 'SEM_LOCAL');
        if (existente.ativo === false) throw erro(409, 'O local de entrega está desativado. Reative-o antes de mexer no ponto.', 'LOCAL_INATIVO');
        if ((existente.pontoGps || null) === ponto) return { gravado: false, local: existente };

        const r = await prisma.clienteLocalEntrega.updateMany({
            where: { clienteUuid, updatedAt: existente.updatedAt },
            data: { pontoGps: ponto, selo: null, sugestao: null, seloEm: null, atualizadoPorNome: a.nome },
        });
        if (r.count === 0) continue;
        const local = await obterDoCliente(clienteUuid);
        await gravarLog({
            clienteUuid, tipo: 'PONTO', origem, antes: snapshotLocal(existente), depois: snapshotLocal(local),
            camposAlterados: ['pontoGps'], autor: a, posicaoAutor, motivo,
        });
        return { gravado: true, local };
    }
    throw erro(409, 'O local de entrega foi alterado por outra pessoa ao mesmo tempo. Tente de novo.', 'CONFLITO');
}

// ── Local de entrega do PEDIDO ───────────────────────────────────────────────

// Só mexe enquanto o pedido não saiu para entrega, não foi cancelado/excluído nem devolvido por completo
async function exigirPedidoEditavel(pedidoId) {
    const p = await prisma.pedido.findUnique({
        where: { id: String(pedidoId || '') },
        select: { id: true, clienteId: true, cancelado: true, statusEntrega: true, statusEnvio: true, devolucaoFinalizada: true },
    });
    if (!p) throw erro(404, 'Pedido não encontrado.');
    if (p.cancelado) throw erro(409, 'Pedido cancelado não pode ter o local de entrega alterado.', 'PEDIDO_CANCELADO');
    if (p.statusEnvio === 'EXCLUIDO') throw erro(409, 'Pedido excluído não pode ter o local de entrega alterado.', 'PEDIDO_EXCLUIDO');
    if (p.devolucaoFinalizada) throw erro(409, 'Pedido com devolução finalizada não pode ter o local de entrega alterado.', 'PEDIDO_DEVOLVIDO');
    if (p.statusEntrega !== 'PENDENTE') {
        throw erro(409, 'O local de entrega só pode ser alterado enquanto a entrega está pendente.', 'ENTREGA_NAO_PENDENTE');
    }
    return p;
}

const obterDoPedido = async (pedidoId) => prisma.pedidoLocalEntrega.findUnique({ where: { pedidoId } });

// PURA: dados a gravar para o modo/endereço do pedido (valida; lança 400).
// Cada escolha SUBSTITUI a anterior por inteiro (texto, cidade, ponto e link).
function prepararGravacaoPedido(modo, endereco) {
    const m = String(modo || '').toUpperCase();
    if (!['AVULSO', 'CADASTRO', 'LOJA'].includes(m)) throw erro(400, 'modo deve ser AVULSO, CADASTRO ou LOJA.', 'MODO_INVALIDO');
    const dados = { modo: m, ...escolhaVazia() };
    if (m !== 'AVULSO') return dados; // LOJA é referência (editar a loja atualiza os pendentes); CADASTRO idem

    if (!endereco || typeof endereco !== 'object' || Array.isArray(endereco)) throw erro(400, 'Informe o endereço de entrega.', 'ENDERECO_VAZIO');
    const e = validarEndereco(endereco);
    const texto = validarTextoEndereco(endereco.texto !== undefined ? endereco.texto : endereco.enderecoTexto);
    const link = validarLinkLocalizacao(endereco.linkLocalizacao);
    if (!texto && !e.logradouro) throw erro(400, 'Informe o endereço de entrega.', 'ENDERECO_VAZIO');
    if (!e.cidade) throw erro(400, 'Informe a cidade da entrega.', 'CIDADE_OBRIGATORIA');
    for (const c of CAMPOS_ENDERECO) dados[c] = e[c] === undefined ? null : e[c];
    dados.pontoGps = e.pontoGps === undefined ? null : e.pontoGps;
    dados.enderecoTexto = texto;
    dados.linkLocalizacao = link;
    return dados;
}

const iguaisPedido = (linha, dados) => !!linha && ['modo', ...CAMPOS_ENDERECO, 'pontoGps', 'enderecoTexto', 'linkLocalizacao'].every((c) => (linha[c] == null ? null : linha[c]) === (dados[c] == null ? null : dados[c]));

// O que o histórico guarda de cada troca de local do pedido (antes/depois)
// Inclui TODOS os campos estruturados do endereço + o ponto: trocar só a rua, o número, o CEP ou o ponto também é uma troca.
const resumoEscolha = (l) => {
    const r = { modo: (l && l.modo) || null };
    for (const c of CAMPOS_ENDERECO) r[c] = nz(l && l[c]);
    r.ponto = nz(l && l.pontoGps);
    r.texto = nz(l && l.enderecoTexto);
    r.link = nz(l && l.linkLocalizacao);
    return r;
};

// 1 linha de AuditLog por troca de local (`LOCAL_ENTREGA_PEDIDO`). Fora de qualquer transação; falha só vai pro log.
async function auditarTrocaDeLocal({ pedidoId, antes, depois, autor, origem, extra }) {
    if (JSON.stringify(antes) === JSON.stringify(depois)) return;
    await auditarEndereco({
        entidade: 'Pedido', entidadeId: pedidoId, autor, origem, antes, depois,
        extra: { via: 'local-entrega', ...(extra || {}) }, acao: 'LOCAL_ENTREGA_PEDIDO',
    });
}

/**
 * Define o local de entrega do pedido.
 *   modo 'LOJA'     → a outra loja do cliente (409 SEM_LOJA se não houver); link/endereço do pedido são limpos
 *   modo 'CADASTRO' → o endereço do cadastro; link/endereço do pedido são limpos
 *   modo 'AVULSO'   → outro endereço: { texto (ou logradouro...), cidade (obrigatória), linkLocalizacao?, pontoGps? }
 * Reenvio idêntico responde gravado:false (create/updateMany otimista, sem $transaction).
 * Se a escolha APAGA ou TROCA o endereço/link DIGITADOS (pedidos_local_entrega.endereco_texto / link_localizacao — dado
 * da tela "Endereço de entrega"), só passa com `podeApagarEndereco` (a MESMA permissão do /endereco-entrega; a rota
 * calcula). Sem ela → 403 SEM_PERMISSAO e nada é gravado. Quando apaga, o valor anterior vai para o AuditLog.
 * → { gravado, local }
 */
async function gravarDoPedido({ pedidoId, modo, endereco, autor, podeApagarEndereco = false, origem = 'EQUIPE' }) {
    const dados = prepararGravacaoPedido(modo, endereco);
    const pedido = await exigirPedidoEditavel(pedidoId);
    if (dados.modo === 'LOJA' && !lojaAtiva(await obterDoCliente(pedido.clienteId))) {
        throw erro(409, 'Este cliente não tem outra loja cadastrada.', 'SEM_LOJA');
    }
    const a = autorDe(autor);
    const auditoria = { atualizadoPorId: a.id, atualizadoPorNome: a.nome };

    for (let tentativa = 0; tentativa < 5; tentativa++) {
        const existente = await obterDoPedido(pedidoId);
        if (existente && iguaisPedido(existente, dados)) return { gravado: false, local: existente };
        const apagaDigitado = !!existente
            && !!(nz(existente.enderecoTexto) || nz(existente.linkLocalizacao))
            && (nz(existente.enderecoTexto) !== nz(dados.enderecoTexto) || nz(existente.linkLocalizacao) !== nz(dados.linkLocalizacao));
        if (apagaDigitado && !podeApagarEndereco) {
            throw erro(403, 'Este pedido tem endereço de entrega digitado. Só quem pode alterar o endereço do pedido pode trocar ou apagar esse texto.', 'SEM_PERMISSAO');
        }
        const registrar = () => (apagaDigitado ? auditarEndereco({
            entidade: 'Pedido', entidadeId: pedidoId, autor: a, origem,
            antes: { texto: nz(existente.enderecoTexto), link: nz(existente.linkLocalizacao) },
            depois: { texto: nz(dados.enderecoTexto), link: nz(dados.linkLocalizacao) },
            extra: { via: 'local-entrega', modo: dados.modo },
        }) : undefined);
        if (!existente) {
            try {
                const local = await prisma.pedidoLocalEntrega.create({ data: { pedidoId, ...dados, ...auditoria } });
                await auditarTrocaDeLocal({ pedidoId, antes: resumoEscolha(null), depois: resumoEscolha(local), autor: a, origem, extra: { modo: dados.modo } });
                return { gravado: true, local };
            } catch (e) {
                if (violouUnico(e)) continue;
                throw e;
            }
        }
        const r = await prisma.pedidoLocalEntrega.updateMany({
            where: { pedidoId, updatedAt: existente.updatedAt }, data: { ...dados, ...auditoria },
        });
        if (r.count === 0) continue;
        await registrar(); // fora de qualquer transação; falha de log nunca desfaz a gravação
        const local = await obterDoPedido(pedidoId);
        await auditarTrocaDeLocal({ pedidoId, antes: resumoEscolha(existente), depois: resumoEscolha(local), autor: a, origem, extra: { modo: dados.modo } });
        return { gravado: true, local };
    }
    throw erro(409, 'O local de entrega do pedido foi alterado ao mesmo tempo. Tente de novo.', 'CONFLITO');
}

/** Desfaz a escolha do pedido (volta a ficar "sem escolha"). → { limpo } */
async function limparDoPedido({ pedidoId, autor }) {
    await exigirPedidoEditavel(pedidoId);
    const existente = await obterDoPedido(pedidoId);
    if (!existente) return { limpo: false };
    const a = autorDe(autor);
    const antes = resumoEscolha(existente);
    if (existente.destinoConcluido || existente.enderecoTexto || existente.linkLocalizacao) {
        // já tem carimbo de entrega (ou endereço/link digitado, que é de outra tela): preserva a linha, só zera o "onde entregar"
        const nulos = { modo: null, pontoGps: null };
        for (const c of CAMPOS_ENDERECO) nulos[c] = null;
        await prisma.pedidoLocalEntrega.update({ where: { pedidoId }, data: { ...nulos, atualizadoPorId: a.id, atualizadoPorNome: a.nome } });
        await auditarTrocaDeLocal({ pedidoId, antes, depois: resumoEscolha({ ...existente, ...nulos }), autor: a, origem: 'EQUIPE', extra: { acao: 'limpar' } });
    } else {
        // deleteMany: dois DELETEs paralelos não estouram P2025
        const r = await prisma.pedidoLocalEntrega.deleteMany({ where: { pedidoId } });
        if (r.count > 0) await auditarTrocaDeLocal({ pedidoId, antes, depois: resumoEscolha(null), autor: a, origem: 'EQUIPE', extra: { acao: 'limpar' } });
        return { limpo: r.count > 0 };
    }
    return { limpo: true };
}

// ── Endereço de entrega DIGITADO + link da localização (12/2026) ─────────────
//
// O que a equipe (telas) e a Ana (API) digitam para UM pedido. Só aparece para o escritório/Delivery:
// motorista, mapa, roteirização, romaneio, etiqueta e NF-e continuam no cadastro do cliente.
//   • Kit Festa (convertido ou não) → kitfesta_pedidos.endereco_entrega + link_localizacao
//   • Pedido comum                  → pedidos_local_entrega.endereco_texto + link_localizacao (modo AVULSO)
// `undefined` = não mexer; `null`/'' = limpar (no Kit o texto nunca pode ficar vazio). Reenvio idêntico = gravado:false.
// AuditLog e agenda Google ficam FORA da gravação, em try/catch próprio. Sem $transaction.

const ORIGENS_ENDERECO = ['EQUIPE', 'ANA'];
const NOME_ANA = 'Ana (WhatsApp)';

const nz = (v) => (v == null ? null : v);

async function auditarEndereco({ entidade, entidadeId, antes, depois, autor, origem, extra, acao = 'ENDERECO_ENTREGA_EDITADO' }) {
    try {
        const a = autorDe(autor);
        await prisma.auditLog.create({
            data: {
                acao,
                entidade,
                entidadeId,
                usuarioId: a.id || (origem === 'ANA' ? 'ANA' : 'SISTEMA'),
                usuarioNome: a.nome || (origem === 'ANA' ? NOME_ANA : 'Sistema'),
                detalhes: JSON.stringify({ origem, antes, depois, ...(extra || {}) }),
            },
        });
    } catch (e) {
        console.error('[EnderecoEntrega] falha no log (gravação já efetivada):', e.message);
    }
}

/**
 * Pedido COMUM (sem Kit Festa). → { gravado, texto, link }
 *  - texto novo: modo AVULSO, enderecoTexto, e zera o endereço estruturado + pontoGps da linha (texto livre nunca vai em logradouro);
 *  - só o link (texto undefined ou igual ao já gravado): não mexe no resto da linha;
 *  - texto e link vazios e linha sem mais nada de útil: apaga a linha.
 */
async function gravarEnderecoDoPedido({ pedidoId, texto, link, autor, origem = 'EQUIPE', extra }) {
    const novoTexto = texto === undefined ? undefined : validarTextoEndereco(texto);
    const novoLink = link === undefined ? undefined : validarLinkLocalizacao(link);
    await exigirPedidoEditavel(pedidoId);
    const a = origem === 'ANA' ? { id: autorDe(autor).id, nome: NOME_ANA } : autorDe(autor);
    const auditoria = { atualizadoPorId: a.id, atualizadoPorNome: a.nome };

    for (let tentativa = 0; tentativa < 5; tentativa++) {
        const existente = await obterDoPedido(pedidoId);
        const textoAtual = existente ? nz(existente.enderecoTexto) : null;
        const linkAtual = existente ? nz(existente.linkLocalizacao) : null;
        const textoFinal = novoTexto === undefined ? textoAtual : novoTexto;
        const linkFinal = novoLink === undefined ? linkAtual : novoLink;

        if (textoFinal === textoAtual && linkFinal === linkAtual) {
            return { gravado: false, texto: textoAtual, link: linkAtual };
        }

        const dados = { enderecoTexto: textoFinal, linkLocalizacao: linkFinal, ...auditoria };
        if (textoFinal !== textoAtual && textoFinal) {
            // texto livre novo: este é o endereço do pedido (modo AVULSO) e o estruturado antigo deixa de valer
            dados.modo = 'AVULSO';
            dados.pontoGps = null;
            for (const c of CAMPOS_ENDERECO) dados[c] = null;
        } else if (textoFinal !== textoAtual && !textoFinal && existente && String(existente.modo || '').toUpperCase() === 'AVULSO'
            && !montarTexto(enderecoDe({ ...existente, cidade: null, estado: null })) && !pontoValido(existente.pontoGps)) {
            // o AVULSO só tinha o texto digitado (e a cidade dele) — sem o texto não sobra nada para valer
            dados.modo = null;
            dados.cidade = null;
            dados.estado = null;
        }

        // nada mais de útil na linha (sem texto, sem link, sem estruturado/ponto/modo/carimbo): apaga a linha
        if (!textoFinal && !linkFinal && existente && !existente.destinoConcluido) {
            const depois = { ...existente, ...dados };
            const resta = depois.modo || montarTexto(enderecoDe(depois)) || pontoValido(depois.pontoGps);
            if (!resta) {
                const r = await prisma.pedidoLocalEntrega.deleteMany({ where: { pedidoId, updatedAt: existente.updatedAt } });
                if (r.count === 0) continue;
                await auditarEndereco({
                    entidade: 'Pedido', entidadeId: pedidoId, autor: a, origem, extra,
                    antes: { texto: textoAtual, link: linkAtual }, depois: { texto: null, link: null },
                });
                return { gravado: true, texto: null, link: null };
            }
        }

        if (!existente) {
            try {
                await prisma.pedidoLocalEntrega.create({ data: { pedidoId, ...dados } });
            } catch (e) {
                if (violouUnico(e)) continue;
                throw e;
            }
        } else {
            const r = await prisma.pedidoLocalEntrega.updateMany({ where: { pedidoId, updatedAt: existente.updatedAt }, data: dados });
            if (r.count === 0) continue;
        }
        await auditarEndereco({
            entidade: 'Pedido', entidadeId: pedidoId, autor: a, origem, extra,
            antes: { texto: textoAtual, link: linkAtual }, depois: { texto: textoFinal, link: linkFinal },
        });
        return { gravado: true, texto: textoFinal, link: linkFinal };
    }
    throw erro(409, 'O endereço do pedido foi alterado ao mesmo tempo. Tente de novo.', 'CONFLITO');
}

/**
 * Pedido do KIT FESTA (convertido ou não). → { gravado, texto, link, kit }
 *  - exige Kit de ENTREGA ainda vivo (RECUSADO/CANCELADO = 409 KIT_ENCERRADO; retirada = 409 RETIRADA);
 *  - se já virou pedido, o pedido tem que estar PENDENTE e não cancelado/excluído/devolvido (exigirPedidoEditavel);
 *  - o texto NUNCA fica vazio (`null`/'' = 400 ENDERECO_VAZIO); só o link pode ser limpo;
 *  - origem EQUIPE carimba `enderecoEditadoEquipeEm` SÓ quando o texto muda (o dados-cadastro da Ana deixa de reescrever o endereço);
 *    origem ANA zera o carimbo quando ela muda o texto (a palavra mais recente do cliente vale).
 */
async function gravarEnderecoDoKit(args) {
    // Outros processos (agenda Google, quitação) também atualizam o Kit: se a guarda otimista perder, relê e tenta de novo.
    for (let tentativa = 0; ; tentativa++) {
        try { return await _gravarEnderecoDoKitUmaVez(args); }
        catch (e) { if (!(e && e.codigo === 'CONFLITO' && tentativa < 2)) throw e; }
    }
}

async function _gravarEnderecoDoKitUmaVez({ kitId, texto, link, autor, origem = 'EQUIPE', extra }) {
    const novoTexto = texto === undefined ? undefined : validarTextoEndereco(texto, { obrigatorio: true });
    const novoLink = link === undefined ? undefined : validarLinkLocalizacao(link);
    const kit = await prisma.kitFestaPedido.findUnique({
        where: { id: String(kitId || '') },
        select: {
            id: true, numero: true, status: true, modo: true, pedidoId: true, updatedAt: true,
            enderecoEntrega: true, linkLocalizacao: true, enderecoEditadoEquipeEm: true,
        },
    });
    if (!kit) throw erro(404, 'Pedido do Kit Festa não encontrado.');
    if (['RECUSADO', 'CANCELADO'].includes(kit.status)) throw erro(409, 'Este pedido do Kit Festa já foi encerrado e não aceita mais alteração de endereço.', 'KIT_ENCERRADO');
    if (String(kit.modo || '').toLowerCase() !== 'entrega') throw erro(409, 'Este Kit Festa é retirada na loja — não tem endereço de entrega.', 'RETIRADA');
    if (kit.pedidoId) await exigirPedidoEditavel(kit.pedidoId);

    const textoAtual = nz(kit.enderecoEntrega);
    const linkAtual = nz(kit.linkLocalizacao);
    const textoFinal = novoTexto === undefined ? textoAtual : novoTexto;
    const linkFinal = novoLink === undefined ? linkAtual : novoLink;
    if (textoFinal === textoAtual && linkFinal === linkAtual) {
        return { gravado: false, texto: textoAtual, link: linkAtual, kit };
    }
    const textoMudou = textoFinal !== textoAtual;
    const data = { enderecoEntrega: textoFinal, linkLocalizacao: linkFinal };
    // Só o TEXTO mexe no carimbo: alterar apenas o link não carimba (EQUIPE) e não apaga carimbo existente.
    if (textoMudou) data.enderecoEditadoEquipeEm = origem === 'EQUIPE' ? new Date() : null;

    // otimista: se outra pessoa mexeu no Kit entre a leitura e a gravação, quem perde recebe CONFLITO (o bot/tela repete)
    const gravarKit = async (db) => {
        const r = await db.kitFestaPedido.updateMany({ where: { id: kit.id, updatedAt: kit.updatedAt }, data });
        if (r.count === 0) throw erro(409, 'O pedido do Kit Festa foi alterado ao mesmo tempo. Tente de novo.', 'CONFLITO');
    };
    if (textoMudou && kit.pedidoId) {
        // Texto novo derruba a escolha de local feita no pedido — juntos: senão o motorista iria ao lugar antigo
        await prisma.$transaction(async (tx) => {
            await gravarKit(tx);
            await tx.pedidoLocalEntrega.updateMany({
                where: { pedidoId: kit.pedidoId, modo: { not: null } }, // `not: null` de propósito: só linha com escolha
                data: { ...escolhaVazia(), modo: null },
            });
        }, { timeout: 20000, maxWait: 10000 });
    } else {
        await gravarKit(prisma);
    }

    await auditarEndereco({
        entidade: 'KitFestaPedido', entidadeId: kit.id, autor: origem === 'ANA' ? { id: null, nome: NOME_ANA } : autor, origem,
        antes: { texto: textoAtual, link: linkAtual }, depois: { texto: textoFinal, link: linkFinal },
        extra: { kitNumero: kit.numero, ...(extra || {}) },
    });
    // Agenda Produção: a descrição do evento leva o endereço (só quando o TEXTO mudou). Best-effort, nunca falha a gravação.
    if (textoMudou) {
        try {
            const gcal = require('./googleCalendarService');
            gcal.disparar(gcal.sincronizarKitFesta, kit.id);
        } catch (gErr) { console.error('[EnderecoEntrega] agenda Produção:', gErr.message); }
    }
    return { gravado: true, texto: textoFinal, link: linkFinal, kit };
}

/**
 * Anexa `enderecoEntregaPedido = { texto, link, divergeCadastro }` aos pedidos COMUNS (sem Kit) que têm algo digitado.
 * MUTA e devolve o mesmo array. 1 query só em pedidos_local_entrega. Pedido sem texto nem link digitado sai IDÊNTICO
 * a hoje (campo ausente). Pedido de Kit não entra: o endereço dele vai em `kitFestaPedido` (enderecoEntrega + linkLocalizacao).
 * Precisa de `p.cliente.End_Logradouro/End_Numero` para o aviso de divergência (sem eles, divergeCadastro = null).
 */
async function anexarEnderecoDigitado(pedidos) {
    const lista = (Array.isArray(pedidos) ? pedidos : [pedidos]).filter((p) => p && p.id && !p.kitFestaPedido);
    if (!lista.length) return pedidos;
    const ids = lista.map((p) => p.id);
    const linhas = await prisma.pedidoLocalEntrega.findMany({
        where: { pedidoId: { in: ids }, OR: [{ enderecoTexto: { not: null } }, { linkLocalizacao: { not: null } }] },
        select: { pedidoId: true, enderecoTexto: true, linkLocalizacao: true },
    });
    const porPedido = new Map(linhas.map((l) => [l.pedidoId, l]));
    for (const p of lista) {
        const l = porPedido.get(p.id);
        if (!l) continue;
        const texto = l.enderecoTexto && l.enderecoTexto.trim() ? l.enderecoTexto : null;
        const link = l.linkLocalizacao && l.linkLocalizacao.trim() ? l.linkLocalizacao : null;
        if (!texto && !link) continue;
        const cli = p.cliente;
        p.enderecoEntregaPedido = {
            texto, link,
            divergeCadastro: texto && cli && cli.End_Logradouro !== undefined ? divergeDoCadastro(texto, cli) : null,
        };
    }
    return pedidos;
}

// ── Carregador em lote ───────────────────────────────────────────────────────

/**
 * ⚠️ AVISOS PARA QUEM CONSOME (F2 em diante):
 *  (a) NÃO chame isto direto: use `anexarSeLigado` (abaixo), que consulta a flag ANTES. Com a flag desligada a resposta do
 *      consumidor tem que ficar BYTE A BYTE igual a hoje — esta função não olha flag. (Exceção: `GET /pedidos/:id/local-entrega`.)
 *  (b) `resolverLocalEntrega` pode devolver origem LOCAL_CLIENTE com `texto: null` quando o local só tem ponto GPS
 *      (e PEDIDO com `ponto: null`). O consumidor TEM que tratar texto nulo (não imprimir "null", não quebrar o mapa).
 *  (c) F2 (OBRIGATÓRIO, antes de qualquer sinal 'LOCAL' ser gravado): `gpsClientesService.coletarSinais`
 *      (`clienteGpsSinal.findMany`, ~:246) deve filtrar `alvo: 'CADASTRO'` — senão o voto do local entra no ponto do cadastro.
 *
 * Anexa `localEntrega` aos pedidos (MUTA os objetos e devolve o mesmo array) — SÓ quando a origem
 * resolvida é diferente de CADASTRO ou quando falta escolher. Os demais saem idênticos a hoje (campo ausente).
 * NÃO selecione a relação `localEntrega` do Prisma no mesmo objeto: o nome é o mesmo.
 * 1 query em pedidos_local_entrega + 1 em clientes_local_entrega (sem N+1). Extras só se faltar dado:
 *   - cliente sem End_* no objeto → +1 query em clientes
 *   - kitFestaPedido não carregado (undefined) → +1 query em kitfesta_pedidos
 * Para o "falta escolher", só quando algum cliente tem loja E o recurso está ligado:
 *   - config (cache de 30s) e, se faltar statusEntrega/statusEnvio/cancelado/createdAt, +1 query em pedidos
 * Quem chama decide pela flag (`exibir`/`operacao`/`mapa`) se usa o resultado.
 */
async function anexarLocalEntrega(pedidos, { config, marcarOutraLoja = false } = {}) {
    const lista = (Array.isArray(pedidos) ? pedidos : [pedidos]).filter(Boolean);
    if (!lista.length) return pedidos;

    const ids = [...new Set(lista.map((p) => p.id).filter(Boolean))];
    const clienteIdDe = (p) => p.clienteId || (p.cliente && p.cliente.UUID) || null;
    const clienteIds = [...new Set(lista.map(clienteIdDe).filter(Boolean))];

    const precisaCliente = clienteIds.filter((id) => !lista.some((p) => clienteIdDe(p) === id && p.cliente && p.cliente.End_Logradouro !== undefined));
    const semKit = lista.filter((p) => p.kitFestaPedido === undefined).map((p) => p.id);

    const [pedLocais, cliLocais, clientesExtra, kits] = await Promise.all([
        ids.length ? prisma.pedidoLocalEntrega.findMany({ where: { pedidoId: { in: ids } } }) : [],
        clienteIds.length ? prisma.clienteLocalEntrega.findMany({ where: { clienteUuid: { in: clienteIds }, ativo: true } }) : [],
        precisaCliente.length ? prisma.cliente.findMany({
            where: { UUID: { in: precisaCliente } },
            select: { UUID: true, End_Logradouro: true, End_Numero: true, End_Complemento: true, End_Bairro: true, End_Cidade: true, End_Estado: true, End_CEP: true, Ponto_GPS: true },
        }) : [],
        semKit.length ? prisma.kitFestaPedido.findMany({ where: { pedidoId: { in: semKit } }, select: { pedidoId: true, modo: true, enderecoEntrega: true, linkLocalizacao: true } }) : [],
    ]);

    const pedLocalPorId = new Map(pedLocais.map((l) => [l.pedidoId, l]));
    const cliLocalPorId = new Map(cliLocais.map((l) => [l.clienteUuid, l]));
    const clientePorId = new Map(clientesExtra.map((c) => [c.UUID, c]));
    const kitPorPedido = new Map(kits.map((k) => [k.pedidoId, k]));

    const cfg = cliLocais.length ? (config || await lerConfigInterna()) : null;
    const incompleto = (p) => ['statusEntrega', 'statusEnvio', 'cancelado', 'createdAt'].some((c) => p[c] === undefined);
    const buscar = configLigada(cfg) ? lista.filter((p) => p.id && cliLocalPorId.has(clienteIdDe(p)) && incompleto(p)).map((p) => p.id) : [];
    const situacao = buscar.length ? new Map((await prisma.pedido.findMany({
        where: { id: { in: buscar } },
        select: { id: true, statusEntrega: true, statusEnvio: true, cancelado: true, createdAt: true },
    })).map((x) => [x.id, x])) : new Map();

    for (const p of lista) {
        const cid = clienteIdDe(p);
        const cliente = (p.cliente && p.cliente.End_Logradouro !== undefined) ? p.cliente : (clientePorId.get(cid) || p.cliente || null);
        const kitFesta = p.kitFestaPedido !== undefined ? p.kitFestaPedido : (kitPorPedido.get(p.id) || null);
        const r = resolverLocalEntrega({
            cliente,
            clienteLocal: cliLocalPorId.get(cid) || null,
            pedidoLocal: pedLocalPorId.get(p.id) || null,
            kitFesta,
            pedido: situacao.get(p.id) || p,
            config: cfg,
        });
        if (r.origem !== 'CADASTRO' || r.faltaEscolher) p.localEntrega = r;
        // Detalhe do pedido: o cliente tem outra loja ativa? (botão "Alterar local" mesmo com o Cadastro escolhido). Só aparece quando true.
        if (marcarOutraLoja && lojaAtiva(cliLocalPorId.get(cid))) p.clienteTemOutraLoja = true;
    }
    return pedidos;
}

/**
 * ÚNICA porta dos consumidores (lista de pedidos, Delivery, carga, trava de carga).
 * Flag desligada (`exibir`+`operacao`+`mapa` juntas) → devolve `pedidos` SEM nenhuma consulta além da config (cache 30s):
 * a resposta fica byte a byte a de hoje. Ligada → `anexarLocalEntrega` (lotes, sem N+1) com a config INTERNA (tem `ligadoEm`).
 * `marcarOutraLoja:true` (só o detalhe do pedido) acrescenta `clienteTemOutraLoja: true` quando o cliente tem loja ativa.
 * `propagar:false` (telas): erro de leitura vira log `[LocalEntrega]` e a resposta sai sem o campo (a tela não cai).
 * `propagar:true` (trava de carga): erro propaga — falha FECHADA, melhor recusar o embarque do que deixar passar "falta".
 */
async function anexarSeLigado(pedidos, { propagar = false, marcarOutraLoja = false } = {}) {
    const lista = (Array.isArray(pedidos) ? pedidos : [pedidos]).filter(Boolean);
    if (!lista.length) return pedidos;
    try {
        const config = await lerConfigInterna({ estrito: propagar }); // trava: leitura ESTRITA (erro propaga, não libera)
        if (!configLigada(config)) return pedidos;
        return await anexarLocalEntrega(pedidos, { config, marcarOutraLoja });
    } catch (e) {
        if (propagar) throw e;
        console.error('[LocalEntrega] falha ao anexar o local de entrega (resposta segue sem o campo):', e.message);
        return pedidos;
    }
}

/** O pedido está em "Falta escolher o local"? false com a flag desligada. Erro de leitura propaga (uso em trava). */
async function faltaEscolherDoPedido(pedidoId, clienteId) {
    // `clienteId` opcional: quem já leu o pedido passa e evita a consulta extra
    const p = clienteId
        ? { id: String(pedidoId || ''), clienteId }
        : await prisma.pedido.findUnique({ where: { id: String(pedidoId || '') }, select: { id: true, clienteId: true } });
    if (!p) return false;
    await anexarSeLigado([p], { propagar: true });
    return !!(p.localEntrega && p.localEntrega.faltaEscolher);
}

/**
 * Aprovação de pedido da FILA de congelados (adminAprovarPedido): grava o local do Pedido recém-criado.
 *   fila = { createdAt, modo ('entrega'|'retirada'), localEntrega ({ modo, endereco? } ou null) }
 * Regras (só atua com as flags ligadas, ou quando a fila trouxe `localEntrega`):
 *   • traz `localEntrega` → grava o que veio; 'LOJA' sem loja ativa (loja removida) → CADASTRO;
 *   • sem escolha e cliente SEM loja → nada;
 *   • retirada → CADASTRO (senão o pedido de retirada viraria "falta escolher");
 *   • sem escolha e fila ANTERIOR ao corte da loja → CADASTRO (o createdAt do Pedido novo é de agora, não serve);
 *   • sem escolha e fila posterior ao corte → não grava: vira "falta escolher" (escritório escolhe).
 * → { gravou, modo }  — quem chama põe em try/catch: falha aqui nunca desfaz a aprovação.
 */
async function gravarDaFila({ pedidoId, clienteUuid, fila, autor }) {
    const f = fila || {};
    const escolha = f.localEntrega && typeof f.localEntrega === 'object' ? f.localEntrega : null;
    const config = await lerConfigInterna();
    if (!escolha && !configLigada(config)) return { gravou: false };

    const loja = await obterDoCliente(clienteUuid);
    const temLoja = lojaAtiva(loja);
    const cadastro = async () => {
        await gravarDoPedido({ pedidoId, modo: 'CADASTRO', autor, origem: 'FILA', podeApagarEndereco: true });
        return { gravou: true, modo: 'CADASTRO' };
    };

    if (escolha) {
        const modo = String(escolha.modo || '').toUpperCase();
        if (modo === 'LOJA' && !temLoja) return cadastro();
        await gravarDoPedido({ pedidoId, modo, endereco: escolha.endereco, autor, origem: 'FILA', podeApagarEndereco: true });
        return { gravou: true, modo };
    }
    if (!temLoja) return { gravou: false };
    if (String(f.modo || '').toLowerCase() === 'retirada') return cadastro();
    if (pedidoAnteriorALoja({ pedido: { createdAt: f.createdAt }, clienteLocal: loja, config }) === true) return cadastro();
    return { gravou: false };
}

module.exports = {
    // config
    lerConfig, lerConfigInterna, gravarConfig, flagLigada, FLAGS,
    // cliente
    obterDoCliente, historicoDoCliente, gravarDoCliente, desativar, gravarPontoDoCliente, pedidosAfetadosPelaLoja,
    // pedido
    obterDoPedido, gravarDoPedido, limparDoPedido, exigirPedidoEditavel,
    // endereço digitado + link da localização (12/2026)
    gravarEnderecoDoPedido, gravarEnderecoDoKit, anexarEnderecoDigitado, ORIGENS_ENDERECO,
    // lote
    anexarLocalEntrega, anexarSeLigado, faltaEscolherDoPedido, gravarDaFila,
    // utilitários / funções puras (testadas sem banco)
    _limparCacheConfig: () => { _cacheConfig = null; }, // só para testes
    validarEndereco, prepararGravacaoCliente, prepararGravacaoPedido,
};
