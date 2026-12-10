// Compara o endereço de entrega de um pedido (texto livre) com o endereço do cadastro do cliente.
//
// `enderecoEntrega` do Kit Festa chega em 3 formatos (site, cadastro "completo"
// `Rua X, nº 12, Bairro, Cidade`, bot Ana) — a comparação exata não serve. Aqui só se
// pergunta: o texto cita o logradouro e o número do cadastro?
// Falso positivo vira SÓ aviso na tela, nunca bloqueio.
//
// Retorno de divergeDoCadastro:
//   true  = o endereço do pedido NÃO contém logradouro+número do cadastro
//   false = bate
//   null  = não dá para comparar (pedido sem endereço, ou cadastro sem logradouro)

const PREFIXOS_TIPO = '(?:rua|r|av|avenida|tv|travessa|al|alameda|rod|rodovia|estrada)';
const RE_PREFIXO = new RegExp(`^${PREFIXOS_TIPO}\\s+`);

// minúsculas, sem acento, só [a-z0-9 ], espaços colapsados
function normalizar(txt) {
    return String(txt == null ? '' : txt)
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/[^a-z0-9 ]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function normalizarLogradouro(txt) {
    return normalizar(txt).replace(RE_PREFIXO, '').trim();
}

function divergeDoCadastro(enderecoEntrega, cliente) {
    const endereco = normalizar(enderecoEntrega);
    if (!endereco) return null;

    const logradouro = normalizarLogradouro(cliente && cliente.End_Logradouro);
    if (!logradouro) return null;

    // logradouro como sequência de palavras inteiras (evita "rua 1" casar dentro de "rua 10")
    if (!(` ${endereco} `).includes(` ${logradouro} `)) return true;

    // número: só dígitos do cadastro. Sem dígitos ("S/N", vazio) não há o que comparar.
    const numero = String((cliente && cliente.End_Numero) == null ? '' : cliente.End_Numero).replace(/\D/g, '');
    if (numero) {
        // número como sequência inteira de dígitos (aceita "12A"; "12" não casa dentro de "120" nem de um CEP)
        const re = new RegExp(`(?:^|[^0-9])${numero}(?![0-9])`);
        if (!re.test(endereco)) return true;
    }
    return false;
}

// Objeto `kitFestaPedido` exposto nas listagens/detalhe do pedido.
// kf = linha de KitFestaPedido (numero, modo, enderecoEntrega); cliente = Cliente do pedido.
function resumoKitFesta(kf, cliente) {
    if (!kf) return null;
    const retirada = String(kf.modo || '').toLowerCase() === 'retirada';
    const resumo = {
        numero: kf.numero,
        modo: kf.modo,
        enderecoEntrega: kf.enderecoEntrega == null ? null : kf.enderecoEntrega,
        divergeCadastro: retirada ? null : divergeDoCadastro(kf.enderecoEntrega, cliente),
    };
    // Link da localização (12/2026): SÓ quando preenchido — pedido sem link sai com o mesmo formato de sempre.
    if (typeof kf.linkLocalizacao === 'string' && kf.linkLocalizacao.trim()) resumo.linkLocalizacao = kf.linkLocalizacao;
    return resumo;
}

// ─────────────────────────────────────────────────────────────────────────────
// Validação do endereço de entrega digitado (texto livre) e do link da localização (12/2026).
// A MESMA regra vale na tela da equipe, no pedido comum, no Kit e na API da Ana.
// Erros: Error com { status: 400, codigo } — quem chama devolve `codigo` ao cliente.

const MAX_ENDERECO_TEXTO = 500;
const MAX_LINK = 500;

const erroValidacao = (mensagem, codigo) => Object.assign(new Error(mensagem), { status: 400, codigo });

/**
 * Texto do endereço de entrega: aparado, até 500 caracteres, sem caractere nulo.
 * Vazio/null: devolve null (limpa) — a menos que `obrigatorio` (aí 400 ENDERECO_VAZIO).
 */
function validarTextoEndereco(valor, { obrigatorio = false } = {}) {
    if (valor === undefined || valor === null) {
        if (obrigatorio) throw erroValidacao('Informe o endereço de entrega.', 'ENDERECO_VAZIO');
        return null;
    }
    if (typeof valor !== 'string') throw erroValidacao('Endereço de entrega inválido (envie um texto).', 'ENDERECO_INVALIDO');
    if (valor.includes('\u0000')) throw erroValidacao('O endereço contém caractere inválido.', 'ENDERECO_INVALIDO');
    const t = valor.trim();
    if (!t) {
        if (obrigatorio) throw erroValidacao('Informe o endereço de entrega.', 'ENDERECO_VAZIO');
        return null;
    }
    if (t.length > MAX_ENDERECO_TEXTO) throw erroValidacao(`Endereço muito longo (máx. ${MAX_ENDERECO_TEXTO} caracteres).`, 'ENDERECO_LONGO');
    return t;
}

/**
 * Link da localização: aparado, até 500 caracteres, sem espaço/quebra de linha/caractere de controle.
 * Só http/https (javascript:, data:, file: etc. → 400 LINK_INVALIDO); sem usuario:senha@.
 * Sem esquema mas parecendo domínio (www.x.com, maps.app.goo.gl/abc) ganha https://.
 * Não fixa lista de hosts (Google Maps, Waze, encurtadores...). Vazio/null: devolve null (limpa).
 * Devolve o texto como foi digitado (só com o https:// acrescentado quando faltava).
 */
function validarLinkLocalizacao(valor) {
    if (valor === undefined || valor === null) return null;
    if (typeof valor !== 'string') throw erroValidacao('Link da localização inválido.', 'LINK_INVALIDO');
    const t = valor.trim();
    if (!t) return null;
    if (t.length > MAX_LINK) throw erroValidacao(`Link muito longo (máx. ${MAX_LINK} caracteres).`, 'LINK_INVALIDO');
    if (/[\s\u0000-\u001f\u007f]/.test(t)) throw erroValidacao('O link não pode ter espaços nem quebras de linha.', 'LINK_INVALIDO');

    let candidato = t;
    if (!/^https?:\/\//i.test(t)) {
        // "localhost:8080/x" / "meusite.com:443/x" têm ':' mas são host:porta, não um esquema
        const temEsquema = /^[a-z][a-z0-9+.-]*:/i.test(t) && !/^[^/?#:]+:\d+(?:[/?#]|$)/.test(t);
        if (temEsquema) throw erroValidacao('O link precisa começar com http:// ou https://.', 'LINK_INVALIDO');
        if (!/^(?:www\.|[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?(?:[/?#]|$))/i.test(t)) {
            throw erroValidacao('Link da localização inválido. Cole o endereço do mapa (ex.: https://maps.app.goo.gl/...).', 'LINK_INVALIDO');
        }
        candidato = `https://${t}`;
    }
    let url;
    try { url = new URL(candidato); } catch { throw erroValidacao('Link da localização inválido.', 'LINK_INVALIDO'); }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw erroValidacao('O link precisa começar com http:// ou https://.', 'LINK_INVALIDO');
    if (url.username || url.password) throw erroValidacao('O link não pode ter usuário e senha.', 'LINK_INVALIDO');
    if (!url.hostname || !url.hostname.includes('.')) throw erroValidacao('Link da localização inválido.', 'LINK_INVALIDO');
    return candidato;
}

// ─────────────────────────────────────────────────────────────────────────────
// Local de entrega (Entrega 2, 11/2026; regra revista em 12/2026) — ONDE entregar este pedido.
//
// Função PURA (sem banco): quem chama carrega as linhas laterais
// (clientes_local_entrega / pedidos_local_entrega / KitFestaPedido) e passa aqui.
// O carregador em lote está em services/localEntregaService.js (anexarLocalEntrega).
//
// A outra loja do cliente NUNCA é escolhida sozinha: só vale quando o pedido disse (modo LOJA) ou quando o
// texto do Kit Festa é o endereço dela.
//
// Ordem de decisão:
//   1. Kit Festa modo=retirada                        → RETIRADA
//   2. pedidoLocal.modo = 'AVULSO' (outro endereço)   → PEDIDO — só conta se tiver Cidade OU o cliente tiver loja ativa
//   3. pedidoLocal.modo = 'CADASTRO'                  → CADASTRO
//   4. pedidoLocal.modo = 'LOJA'                      → LOCAL_CLIENTE (referência à loja atual; entrega concluída usa a
//                                                       foto gravada na linha). Loja removida → CADASTRO
//   5. Kit Festa com texto, cliente COM loja          → texto = loja (rua+número+cidade) → LOCAL_CLIENTE;
//                                                       texto = cadastro → CADASTRO; resto → PEDIDO. Kit nunca fica "falta".
//      Cliente SEM loja: texto digitado solto não muda motorista nem mapa (decisão do dono, 08/12/2026).
//   6. Sem escolha                                    → CADASTRO (+ faltaEscolher quando for o caso)
//
// REGRA DE OURO DO PONTO: o GPS vem SEMPRE do mesmo lugar do endereço.
//   PEDIDO → ponto do avulso ou null · LOCAL_CLIENTE → ponto da loja ou null ·
//   só a origem CADASTRO usa Cliente.Ponto_GPS. NUNCA cai no cadastro quando o texto é de outro lugar.
//
// faltaEscolher (só quando exibir+operacao+mapa estão ligadas): entrega PENDENTE, não cancelado/excluído,
// cliente com loja ativa, sem escolha, e pedido criado DEPOIS de max(loja ativada, recurso ligado).
// Sem `pedido`/`config` nos argumentos, nunca é "falta". Nada aqui recusa criar pedido.
//
// Retorno: { origem, texto, endereco, ponto, cidade, divergeCadastro, linkLocalizacao?, faltaEscolher? }
//   origem: 'RETIRADA' | 'PEDIDO' | 'LOCAL_CLIENTE' | 'CADASTRO'
//   texto: endereço em uma linha (null na retirada / sem endereço)
//   endereco: { logradouro, numero, complemento, bairro, cidade, estado, cep, referencia } (null na retirada)
//   ponto: "lat,lng" | null
//   cidade: string | null
//   divergeCadastro: true | false | null (mesma semântica de divergeDoCadastro; false quando origem = CADASTRO)
//   linkLocalizacao / faltaEscolher: a chave só existe quando há link / quando falta

const CAMPOS_ENDERECO = ['logradouro', 'numero', 'complemento', 'bairro', 'cidade', 'estado', 'cep', 'referencia'];

const limpo = (v) => {
    if (v == null) return null;
    const t = String(v).trim();
    return t === '' ? null : t;
};

// "lat,lng" válido (faixa -90..90 / -180..180) → string normalizada; senão null
function pontoValido(v) {
    const t = limpo(v);
    if (!t) return null;
    const partes = t.split(',');
    if (partes.length !== 2) return null;
    if (!partes[0].trim() || !partes[1].trim()) return null;
    const lat = Number(partes[0].trim());
    const lng = Number(partes[1].trim());
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return `${lat},${lng}`;
}

// { logradouro, numero, ... } (qualquer lacuna vira null)
function enderecoDe(origem) {
    const o = origem || {};
    const e = {};
    for (const c of CAMPOS_ENDERECO) e[c] = limpo(o[c]);
    return e;
}

// Texto em uma linha: "Rua X, 12, Apto 3, Bairro, Cidade - SC, 89200-000"
function montarTexto(e) {
    if (!e) return null;
    const rua = [e.logradouro, e.numero].filter(Boolean).join(', ');
    const cidadeUf = [e.cidade, e.estado].filter(Boolean).join(' - ');
    const partes = [rua, e.complemento, e.bairro, cidadeUf, e.cep].filter(Boolean);
    return partes.length ? partes.join(', ') : null;
}

// Endereço do cadastro do cliente (clientes.End_*) no mesmo formato
function enderecoDoCadastro(cliente) {
    const c = cliente || {};
    return enderecoDe({
        logradouro: c.End_Logradouro, numero: c.End_Numero, complemento: c.End_Complemento,
        bairro: c.End_Bairro, cidade: c.End_Cidade, estado: c.End_Estado, cep: c.End_CEP, referencia: null,
    });
}

// Uma linha lateral "tem conteúdo" se traz algum texto de endereço ou ponto válido
const temConteudo = (linha) => !!(linha && (montarTexto(enderecoDe(linha)) || limpo(linha.enderecoTexto) || pontoValido(linha.pontoGps)));

// `linkLocalizacao` (12/2026): só entra no retorno quando há link — origem sem link mantém o formato de sempre.
const comLink = (linha) => {
    const l = limpo(linha && linha.linkLocalizacao);
    return l ? { linkLocalizacao: l } : {};
};

// A outra loja existe e está valendo
const lojaAtiva = (clienteLocal) => !!(clienteLocal && clienteLocal.ativo !== false && temConteudo(clienteLocal));

// As três flags de quem consome ligam JUNTAS: meio ligado deixaria tela, carga e mapa dizendo coisas diferentes
const configLigada = (config) => !!(config && config.exibir === true && config.operacao === true && config.mapa === true);

const tempo = (v) => {
    if (v == null || v === '') return null;
    const t = new Date(v).getTime();
    return Number.isFinite(t) ? t : null;
};

// O pedido já estava aberto quando a loja foi cadastrada (ou o recurso ligado)? true | false | null (sem dados = não sabe)
function pedidoAnteriorALoja({ pedido, clienteLocal, config }) {
    if (!pedido || !clienteLocal) return null;
    const criado = tempo(pedido.createdAt);
    const lojaDesde = tempo(clienteLocal.ativadoEm) ?? tempo(clienteLocal.createdAt);
    if (criado === null || lojaDesde === null) return null;
    return criado < Math.max(lojaDesde, tempo(config && config.ligadoEm) ?? lojaDesde);
}

// Pedido de cliente com outra loja que ainda não disse onde entregar. Na dúvida (dado faltando) = NÃO falta.
function faltaEscolherLocal({ pedido, clienteLocal, config }) {
    if (!configLigada(config) || !lojaAtiva(clienteLocal) || !pedido) return false;
    // sem a data da ligação (`ligadoEm` válido) o corte é desconhecido: "não sei" = não falta (pior caso: nada trava)
    if (tempo(config.ligadoEm) === null) return false;
    if (pedido.statusEntrega !== 'PENDENTE' || pedido.cancelado || pedido.statusEnvio === 'EXCLUIDO') return false;
    // pedido já aberto quando a loja foi cadastrada (ou o recurso ligado) continua no cadastro
    return pedidoAnteriorALoja({ pedido, clienteLocal, config }) === false;
}

// O texto cita a cidade? O logradouro sai antes da procura ("Rua Joinville, 10, Araquari" não é Joinville)
function citaCidade(textoNormalizado, cidade, logradouros) {
    const alvo = normalizar(cidade);
    if (!alvo) return false;
    let t = ` ${textoNormalizado} `;
    for (const l of logradouros) {
        const rua = normalizarLogradouro(l);
        if (rua) t = t.split(` ${rua} `).join(' ');
    }
    return t.includes(` ${alvo} `);
}

// Texto livre do Kit Festa de cliente COM outra loja → 'LOJA' | 'CADASTRO' | 'OUTRO'
function classificarTextoKit(texto, cliente, loja) {
    const t = normalizar(texto);
    const cidadeLoja = limpo(loja && loja.cidade);
    const cidadeCad = limpo(cliente && cliente.End_Cidade);
    const ruas = [loja && loja.logradouro, cliente && cliente.End_Logradouro];
    const comoLoja = { End_Logradouro: loja && loja.logradouro, End_Numero: loja && loja.numero };
    if (cidadeLoja && divergeDoCadastro(texto, comoLoja) === false && citaCidade(t, cidadeLoja, ruas)) return 'LOJA';
    const citaSoALoja = cidadeLoja && normalizar(cidadeLoja) !== normalizar(cidadeCad)
        && citaCidade(t, cidadeLoja, ruas) && !citaCidade(t, cidadeCad, ruas);
    if (divergeDoCadastro(texto, cliente) === false && !citaSoALoja) return 'CADASTRO';
    return 'OUTRO';
}

// Endereço estruturado (da loja ou da foto gravada no pedido) → retorno LOCAL_CLIENTE
function resultadoLoja(linha, cliente) {
    const endereco = enderecoDe(linha);
    const texto = montarTexto(endereco) || limpo(linha.enderecoTexto);
    return {
        origem: 'LOCAL_CLIENTE', texto, endereco,
        ponto: pontoValido(linha.pontoGps), // loja sem ponto = null (NUNCA o do cadastro)
        cidade: endereco.cidade,
        divergeCadastro: divergeDoCadastro(texto, cliente),
    };
}

function resolverLocalEntrega({ cliente, clienteLocal, pedidoLocal, kitFesta, pedido, config } = {}) {
    // 1. Retirada (Kit Festa): ninguém entrega
    if (kitFesta && String(kitFesta.modo || '').toLowerCase() === 'retirada') {
        return { origem: 'RETIRADA', texto: null, endereco: null, ponto: null, cidade: null, divergeCadastro: null };
    }

    const modo = pedidoLocal ? String(pedidoLocal.modo || '').toUpperCase() : '';
    const loja = lojaAtiva(clienteLocal) ? clienteLocal : null;
    // Pedido JÁ ABERTO quando a loja nasceu continua no CADASTRO: o texto digitado (avulso sem cidade, Kit) vira só
    // informação para o escritório. Escolha explícita (modo LOJA/CADASTRO, avulso COM cidade) vale sempre.
    const anterior = !!loja && pedidoAnteriorALoja({ pedido, clienteLocal: loja, config }) === true;

    const cadastro = () => {
        const endereco = enderecoDoCadastro(cliente);
        return {
            origem: 'CADASTRO', texto: montarTexto(endereco), endereco,
            ponto: limpo(cliente && cliente.Ponto_GPS),
            cidade: endereco.cidade,
            divergeCadastro: false,
        };
    };

    // 2. Outro endereço, só deste pedido (sem conteúdo = como se não existisse)
    if (modo === 'AVULSO' && temConteudo(pedidoLocal)
        && (limpo(pedidoLocal.cidade) || (loja && !anterior) || pedidoLocal.destinoConcluido === 'PEDIDO')) {
        const endereco = enderecoDe(pedidoLocal);
        const temRua = ['logradouro', 'numero', 'complemento', 'bairro', 'cep'].some((c) => endereco[c]);
        // Estruturado vale mais que o texto livre; mas o texto digitado vence a cidade solta
        const texto = (temRua ? montarTexto(endereco) : null) || limpo(pedidoLocal.enderecoTexto) || montarTexto(endereco);
        return {
            origem: 'PEDIDO', texto, endereco,
            ponto: pontoValido(pedidoLocal.pontoGps), // avulso sem ponto = null (NUNCA o do cadastro)
            cidade: endereco.cidade,
            divergeCadastro: divergeDoCadastro(texto, cliente),
            ...comLink(pedidoLocal),
        };
    }

    // 3. Cadastro escolhido neste pedido
    if (modo === 'CADASTRO') return cadastro();

    // 4. Outra loja escolhida. Entregue: vale a foto gravada na linha. Loja removida: cadastro.
    if (modo === 'LOJA') {
        if (pedidoLocal.destinoConcluido && temConteudo(pedidoLocal)) return resultadoLoja(pedidoLocal, cliente);
        return loja ? resultadoLoja(loja, cliente) : cadastro();
    }

    // 5. Kit Festa com endereço digitado — só importa para cliente com outra loja
    const textoKit = limpo(kitFesta && kitFesta.enderecoEntrega);
    if (textoKit && loja && !anterior) {
        const qual = classificarTextoKit(textoKit, cliente, loja);
        if (qual === 'CADASTRO') return cadastro();
        if (qual === 'LOJA') return { ...resultadoLoja(loja, cliente), ...comLink(kitFesta) };
        return {
            origem: 'PEDIDO', texto: textoKit, endereco: enderecoDe({}),
            ponto: null, cidade: null,
            divergeCadastro: divergeDoCadastro(textoKit, cliente) === null ? null : true,
            ...comLink(kitFesta),
        };
    }

    // 6. Sem escolha: cadastro (comportamento de sempre)
    const r = cadastro();
    if (!textoKit && faltaEscolherLocal({ pedido, clienteLocal: loja, config })) r.faltaEscolher = true;
    return r;
}

/**
 * A entrega vai para um local DIFERENTE do cadastro do cliente (outra loja ou outro endereço)?
 * Mesma definição do frontend (`foraDoCadastro` em lojaUtils.js): origem LOCAL_CLIENTE/PEDIDO e sem "falta escolher".
 * Retirada e "falta escolher" contam como cadastro para o motorista.
 */
const entregaForaDoCadastro = (le) => !!le && !le.faltaEscolher && (le.origem === 'PEDIDO' || le.origem === 'LOCAL_CLIENTE');

// ─────────────────────────────────────────────────────────────────────────────
// Fatia 5 (mapa, divisão de cargas e rota): a PARADA e o PONTO da entrega. Funções PURAS, usadas pelas duas rotas que
// decidem (mapa da expedição e roteirização do motorista) — uma regra só, nunca duas cópias.
//
// Caixa do Brasil (com folga) — a mesma do frontend (`dentroDoBrasil`): fora disso o "ponto" é erro de digitação.
const dentroDoBrasil = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && lat >= -34 && lat <= 6 && lng >= -74 && lng <= -28;

// Chave da PARADA. É o que mantém pedido+amostra+cobrança do mesmo lugar numa parada só.
//   • sem `le` (flag desligada, cliente sem outra loja) ou origem CADASTRO/RETIRADA/"falta escolher" → a chave de SEMPRE
//     (`c:<clienteId>` / `l:<leadId>` / `i:<id>`);
//   • outra loja → `c:<clienteId>:loja` (dois pedidos para a mesma loja = uma parada);
//   • outro endereço → `p:<pedidoId>` (um por pedido: não se normaliza endereço digitado para juntar paradas).
// Amostra e cobrança (`item.tipo` ≠ pedido) ficam SEMPRE no cadastro (decisão do dono).
function chaveLocalDaEntrega(item, le) {
    const i = item || {};
    const id = i.pedidoId || i.amostraId || i.cobrancaRotaId || i.id;
    const base = i.clienteId ? `c:${i.clienteId}` : (i.leadId ? `l:${i.leadId}` : `i:${id}`);
    if (i.tipo && i.tipo !== 'pedido') return base;
    if (!entregaForaDoCadastro(le)) return base;
    if (le.origem === 'LOCAL_CLIENTE') return `${base}:loja`;
    return `p:${i.pedidoId || i.id}`;
}

// "lat,lng" de um link de mapa SEM rede (Google Maps, WhatsApp, Waze, Apple). Link curto (maps.app.goo.gl, goo.gl) → null:
// seguir o redirecionamento é chamada de rede dentro da requisição, fora de escopo. Coordenada fora do Brasil → null.
// Ordem: o pino (`!3d..!4d..`), parâmetros (`q`, `query`, `ll`...), o centro do mapa (`@lat,lng`), o caminho (`/place/lat,lng`).
const NUM = '(-?\\d{1,3}\\.\\d+)';
const SEP = '\\s*,[+\\s]*';
const PADROES_LINK = [
    new RegExp(`!3d${NUM}!4d${NUM}`),
    new RegExp(`[?&](?:q|query|ll|sll|destination|daddr|center|saddr)=[+\\s]*${NUM}${SEP}${NUM}`, 'i'),
    new RegExp(`@${NUM},${NUM}`),
    new RegExp(`/(?:place|search|dir)/${NUM}${SEP}${NUM}`, 'i'),
];
function coordenadaDoLink(link) {
    const bruto = limpo(link);
    if (!bruto || !/^https?:\/\//i.test(bruto)) return null;
    let texto = bruto;
    try { texto = decodeURIComponent(bruto); } catch { /* % solto: usa o texto como veio */ }
    for (const re of PADROES_LINK) {
        const m = re.exec(texto);
        if (!m) continue;
        const lat = Number(m[1]);
        const lng = Number(m[2]);
        if (dentroDoBrasil(lat, lng)) return `${lat},${lng}`;
    }
    return null;
}

// Onde fica a entrega QUANDO ELA NÃO É NO CADASTRO: o ponto da loja/avulso → a coordenada do link → nada.
// NUNCA devolve o ponto do cadastro (quem chama usa o do cadastro só para origem CADASTRO).
// → { ponto: "lat,lng" | null, origem: 'ponto' | 'link' | null }
function pontoDaEntrega(le) {
    if (!entregaForaDoCadastro(le)) return { ponto: null, origem: null };
    const direto = pontoValido(le.ponto);
    if (direto) return { ponto: direto, origem: 'ponto' };
    const doLink = coordenadaDoLink(le.linkLocalizacao);
    if (doLink) return { ponto: doLink, origem: 'link' };
    return { ponto: null, origem: null };
}

// ─────────────────────────────────────────────────────────────────────────────
// Fatia 6 (cidades do resto do sistema): a CIDADE da entrega. Função PURA, única no backend — separação, conferências,
// "cidades" da rota do entregador e o ponto de B7 usam só ela (espelha `cidadeDaEntrega` do frontend, lojaUtils.js).
//   • entrega FORA do cadastro (outra loja / outro endereço) COM cidade preenchida → a cidade do local;
//   • qualquer outro caso (sem `le`, CADASTRO, RETIRADA, "falta escolher", local sem cidade) → a cidade do cadastro;
//   • cadastro vazio → null (quem chama decide o texto de fallback: `|| ''`, `|| null`).
// A cidade do cadastro sai EXATAMENTE como veio (sem aparar): com a flag desligada a resposta tem que ser a de hoje, byte a byte.
// ─────────────────────────────────────────────────────────────────────────────
function cidadeDaEntrega(le, cidadeCadastro) {
    if (entregaForaDoCadastro(le)) {
        const doLocal = limpo(le.cidade);
        if (doLocal) return doLocal;
    }
    return cidadeCadastro == null ? null : cidadeCadastro;
}

module.exports = {
    chaveLocalDaEntrega, coordenadaDoLink, pontoDaEntrega, dentroDoBrasil, cidadeDaEntrega,
    entregaForaDoCadastro,
    divergeDoCadastro, resumoKitFesta, normalizar,
    resolverLocalEntrega, pontoValido, montarTexto, enderecoDe, lojaAtiva, configLigada, pedidoAnteriorALoja,
    validarLinkLocalizacao, validarTextoEndereco, MAX_ENDERECO_TEXTO, MAX_LINK,
};
