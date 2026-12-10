import { validarLinkLocalizacao } from '../CamposEnderecoEntrega';

// Textos da "outra loja" do cliente (usados na ficha, no pedido e na janela de local)
const texto = (v) => (typeof v === 'string' ? v.trim() : '');

export const nomeDaLoja = (loja) => {
    const c = texto(loja && loja.cidade);
    return c ? `Outra loja (${c})` : 'Outra loja';
};

// "Rua dos Ipês, 450 · América · Joinville/SC · CEP 89200-000"
export function resumoLoja(loja, { comCidade = true } = {}) {
    if (!loja) return '';
    const rua = texto(loja.logradouro);
    const num = texto(loja.numero);
    const cidade = texto(loja.cidade);
    const uf = texto(loja.estado);
    const cep = texto(loja.cep);
    return [
        rua && `${rua}${num ? `, ${num}` : ''}`,
        texto(loja.bairro),
        comCidade && cidade && `${cidade}${uf ? `/${uf}` : ''}`,
        comCidade && cep && `CEP ${cep}`,
    ].filter(Boolean).join(' · ');
}


// ── Escolha do local de entrega de um pedido (o que a tela guarda enquanto a pessoa decide) ──
export const ESCOLHA_VAZIA = Object.freeze({ modo: null, texto: '', cidade: '', link: '' });

/** Texto de endereço do Kit Festa do pedido (ou ''): só vale Kit de ENTREGA com texto. */
export function enderecoDoKit(kitFesta) {
    if (!kitFesta || String(kitFesta.modo || '').toLowerCase() === 'retirada') return '';
    return texto(kitFesta.enderecoEntrega);
}

/**
 * Converte o que o servidor guardou (GET /pedidos/:id/local-entrega) na escolha mostrada na tela.
 *  - modo LOJA / CADASTRO / AVULSO: o que está salvo;
 *  - sem modo e SEM "falta escolher": o pedido já valia o cadastro (anterior à loja) → CADASTRO marcado;
 *      EXCETO pedido de Kit Festa com texto de endereço próprio: vale o texto do Kit, então nada é marcado
 *      (marcar "Cadastro" mentiria — e salvar sem querer trocaria o destino);
 *  - sem modo e COM "falta escolher": nada marcado.
 */
export function escolhaDoServidor(local, faltaEscolher, kitFesta = null) {
    const modo = String((local && local.modo) || '').toUpperCase();
    if (modo === 'LOJA' || modo === 'CADASTRO') return { ...ESCOLHA_VAZIA, modo };
    if (modo === 'AVULSO') {
        const doEstruturado = local ? [
            [texto(local.logradouro), texto(local.numero)].filter(Boolean).join(', '),
            texto(local.bairro),
        ].filter(Boolean).join(' - ') : '';
        return {
            modo: 'AVULSO',
            texto: texto(local && local.enderecoTexto) || doEstruturado,
            cidade: texto(local && local.cidade),
            link: texto(local && local.linkLocalizacao),
        };
    }
    // Kit Festa de RETIRADA na loja: não tem local de entrega — o bloco fica travado e SEM nenhuma opção marcada
    if (!faltaEscolher && kitFesta && String(kitFesta.modo || '').toLowerCase() === 'retirada') return { ...ESCOLHA_VAZIA, modo: null };
    if (!faltaEscolher && enderecoDoKit(kitFesta)) return { ...ESCOLHA_VAZIA, modo: null };
    return { ...ESCOLHA_VAZIA, modo: faltaEscolher ? null : 'CADASTRO' };
}

// Duas escolhas iguais? (só o que importa para o modo escolhido)
export function mesmaEscolha(a, b) {
    const x = a || ESCOLHA_VAZIA;
    const y = b || ESCOLHA_VAZIA;
    if ((x.modo || null) !== (y.modo || null)) return false;
    if (x.modo !== 'AVULSO') return true;
    return texto(x.texto) === texto(y.texto) && texto(x.cidade) === texto(y.cidade) && texto(x.link) === texto(y.link);
}

// Corpo do PUT /pedidos/:id/local-entrega para a escolha (o link já validado vai pelo chamador)
export function corpoDaEscolha(escolha, linkValidado) {
    if (escolha.modo !== 'AVULSO') return { modo: escolha.modo };
    return {
        modo: 'AVULSO',
        endereco: { texto: texto(escolha.texto), cidade: texto(escolha.cidade), linkLocalizacao: linkValidado ? linkValidado : null },
    };
}

// Endereço do cadastro do cliente → { cidade, resumo } para o rótulo "Endereço do cadastro (Araquari)"
export function cadastroDoCliente(c) {
    if (!c) return { cidade: '', resumo: '' };
    const rua = texto(c.End_Logradouro);
    const num = texto(c.End_Numero);
    return {
        cidade: texto(c.End_Cidade),
        resumo: [rua && `${rua}${num ? `, ${num}` : ''}`, texto(c.End_Bairro)].filter(Boolean).join(' · '),
    };
}

// Regra de "falta alguma coisa?" para quem usa o seletor: devolve a mensagem ou ''
export function problemaDaEscolha({ modo, texto: txt, cidade, link }) {
    if (!modo) return 'Escolha onde entregar para salvar o pedido.';
    if (modo !== 'AVULSO') return '';
    if (!texto(txt)) return 'Informe o endereço do outro local de entrega.';
    if (!texto(cidade)) return 'Escolha a cidade do outro endereço.';
    const lv = validarLinkLocalizacao(link);
    if (!lv.ok) return `Link da localização: ${lv.erro}`;
    return '';
}


// ── Local de entrega que o servidor devolve em cada pedido (`pedido.localEntrega`) ──
// Só existe quando a entrega NÃO vai ao cadastro ou quando falta escolher. Campo ausente = cadastro normal (tela de sempre).
// { origem: 'CADASTRO'|'PEDIDO'|'LOCAL_CLIENTE'|'RETIRADA', texto, endereco:{…}, ponto, cidade, divergeCadastro, linkLocalizacao?, faltaEscolher? }
// texto/cidade/ponto podem vir null — nunca imprimir "null".

/** Falta escolher o local? (cliente com outra loja e o pedido sem escolha) */
export const faltaEscolherLocal = (le) => !!(le && le.faltaEscolher === true);

/** A entrega vai para outro lugar que não o cadastro? (outra loja ou outro endereço; retirada e "falta" ficam de fora) */
export const foraDoCadastro = (le) => !!le && !le.faltaEscolher && (le.origem === 'LOCAL_CLIENTE' || le.origem === 'PEDIDO');

/**
 * O que a tela deve mostrar do `localEntrega` do pedido, ou null (= tela de sempre).
 * `kit` = Kit Festa do pedido ({ enderecoEntrega }): endereço de Kit sem cidade continua no bloco antigo
 * ("Endereço do pedido", aviso amarelo) — só vira faixa laranja quando é a outra loja ou um "outro endereço" com cidade.
 */
export function localParaExibir(le, kit = null) {
    if (!le || typeof le !== 'object') return null;
    if (faltaEscolherLocal(le)) return le;
    if (!foraDoCadastro(le)) return null;
    if (le.origem === 'PEDIDO' && !texto(le.cidade) && texto(kit && kit.enderecoEntrega)) return null;
    return le;
}

/** Rótulo da faixa laranja: outra loja × outro endereço (só deste pedido) */
export const rotuloDaFaixa = (le) => (le && le.origem === 'PEDIDO' ? 'OUTRO ENDEREÇO' : 'OUTRA LOJA');

/** Cidade onde a entrega acontece: a do local (loja/outro endereço) quando fora do cadastro; senão a do cliente. */
export function cidadeDaEntrega(pedido, kit = null) {
    const le = localParaExibir(pedido && pedido.localEntrega, kit);
    if (le && !faltaEscolherLocal(le) && texto(le.cidade)) return texto(le.cidade);
    return texto(pedido && pedido.cliente && pedido.cliente.End_Cidade);
}

/** Bairro da entrega (mesma regra da cidade) */
export function bairroDaEntrega(pedido, kit = null) {
    const le = localParaExibir(pedido && pedido.localEntrega, kit);
    if (le && !faltaEscolherLocal(le)) return texto(le.endereco && le.endereco.bairro);
    return texto(pedido && pedido.cliente && pedido.cliente.End_Bairro);
}

/** "Rua dos Ipês, 450 — América" do local fora do cadastro ('' quando não há) */
export function enderecoDoLocal(le) {
    if (!le) return '';
    const e = le.endereco || {};
    const rua = [texto(e.logradouro), texto(e.numero)].filter(Boolean).join(', ');
    const estruturado = [rua, texto(e.bairro)].filter(Boolean).join(' — ');
    return estruturado || texto(le.texto);
}

/** Endereço completo (linha única) do local fora do cadastro, para a janela de detalhe */
export const enderecoCompletoDoLocal = (le) => texto(le && le.texto) || enderecoDoLocal(le);

/** Link do mapa do local: link informado (http/https) > texto do endereço > ponto "lat,lng" > '' */
export function linkMapaDoLocal(le) {
    if (!le) return '';
    const l = texto(le.linkLocalizacao || le.link);
    if (/^https?:\/\//i.test(l)) return l;
    const t = texto(le.texto);
    if (t) return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(t)}`;
    const ponto = texto(le.ponto);
    if (ponto) return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(ponto)}`;
    return '';
}

// ── Motorista: janela de aviso ao abrir o mapa de uma entrega fora do cadastro (fatia 4) ──

/** Mesma cidade? (sem acento/maiúscula; vazio nunca é "igual") */
export function mesmaCidade(a, b) {
    const x = semAcento(a);
    const y = semAcento(b);
    return !!x && !!y && x === y;
}

/** "Rua dos Ipês, 450, América" do local fora do cadastro (cai no texto solto quando não há estrutura) */
export function enderecoLinhaDoLocal(le) {
    if (!le) return '';
    const e = le.endereco || {};
    const estruturado = [texto(e.logradouro), texto(e.numero), texto(e.bairro)].filter(Boolean).join(', ');
    return estruturado || texto(le.texto);
}

const pontoLatLng = (v) => {
    const [a, b] = String(v == null ? '' : v).split(',').map((x) => parseFloat(x));
    return Number.isFinite(a) && Number.isFinite(b) && !(a === 0 && b === 0) ? { lat: a, lng: b } : null;
};

/**
 * O texto é só o nome da cidade (ex.: "Joinville", "joinville - sc", "JOINVILLE/SC")? Então não localiza nada além da cidade.
 * Conservador: qualquer outra palavra ou número ("Rua XV, 100, Joinville", "Joinville Centro") NÃO é "só cidade".
 * A UF só é aceita sozinha (2 letras) logo depois do nome da cidade.
 */
function soCidade(busca, cidade) {
    const c = semAcento(cidade);
    if (!c) return false;
    const limpo = semAcento(busca).replace(/[,;\-–—/.()]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (limpo === c) return true;
    return limpo.startsWith(`${c} `) && /^[a-z]{2}$/.test(limpo.slice(c.length + 1));
}

/**
 * Para onde o MAPA DO MOTORISTA abre uma entrega fora do cadastro. Ordem: ponto → link informado → busca por texto + cidade.
 * Nunca devolve o ponto/endereço do cadastro. `null` = sem localização (o botão "Abrir mapa" fica desligado).
 * (Não confundir com `linkMapaDoLocal`, que é a ordem do escritório: link > texto > ponto.)
 */
export function destinoMapaMotorista(le) {
    if (!le) return null;
    const p = pontoLatLng(le.ponto);
    if (p) return { url: `https://maps.google.com/?q=${p.lat},${p.lng}`, tipo: 'PONTO' };
    const link = texto(le.linkLocalizacao || le.link);
    if (/^https?:\/\//i.test(link)) return { url: link, tipo: 'LINK' };
    const e = le.endereco || {};
    const cidade = texto(le.cidade) || texto(e.cidade);
    let busca = texto(le.texto);
    if (!busca) {
        busca = [
            [texto(e.logradouro), texto(e.numero)].filter(Boolean).join(' '),
            texto(e.bairro),
        ].filter(Boolean).join(', ');
    }
    if (!busca) return null;
    if (soCidade(busca, cidade)) return null; // só "Joinville": o mapa não acharia a porta
    if (cidade && !semAcento(busca).includes(semAcento(cidade))) busca = `${busca}, ${cidade}`;
    return { url: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(busca)}`, tipo: 'TEXTO' };
}

/**
 * Texto da janela do mapa: { caso: 'OUTRA_CIDADE'|'MESMA_CIDADE'|'SEM_CIDADE', titulo, endereco }.
 * `endereco` é a linha a mostrar abaixo do título ('' quando o título já traz o endereço).
 */
export function textoAvisoMapa(le, cidadeCadastro) {
    const cidade = texto(le && le.cidade) || texto(le && le.endereco && le.endereco.cidade);
    const completo = enderecoCompletoDoLocal(le);
    if (!cidade) {
        const cadSem = texto(cidadeCadastro);
        return { caso: 'SEM_CIDADE', titulo: `Atenção: esta entrega não é no endereço do cadastro${cadSem ? ` (${cadSem})` : ''}`, endereco: completo };
    }
    if (mesmaCidade(cidade, cidadeCadastro)) {
        const linha = enderecoLinhaDoLocal(le);
        return {
            caso: 'MESMA_CIDADE',
            titulo: `Atenção: esta entrega é em outro endereço de ${cidade}${linha ? `: ${linha}` : ''}`,
            endereco: '',
        };
    }
    const cad = texto(cidadeCadastro);
    return {
        caso: 'OUTRA_CIDADE',
        titulo: `Atenção: esta entrega é em ${cidade}${cad ? `, não em ${cad}` : ''}`,
        endereco: completo,
    };
}

/** Linha de endereço do local fora do cadastro para o cartão do motorista: "Rua X, 450 — Bairro (Joinville)" */
export function linhaEnderecoCartaoLocal(le) {
    const base = enderecoCompletoDoLocal(le);
    const cidade = texto(le && le.cidade);
    if (!cidade) return base;
    if (!base) return cidade;
    return semAcento(base).includes(semAcento(cidade)) ? base : `${base} (${cidade})`;
}

/** Dados que o modal "Local de entrega" precisa a partir de um pedido da lista/card/detalhe */
export function pedidoParaModalLocal(pedido) {
    const p = pedido || {};
    const cli = p.cliente || {};
    const nome = texto(cli.NomeFantasia) || texto(cli.Nome);
    const num = p.numero == null ? '' : `Pedido #${p.numero}`;
    return {
        pedidoId: p.id,
        clienteId: p.clienteId || cli.UUID || null,
        cliente: p.cliente || null,
        subtitulo: [num, nome].filter(Boolean).join(' · '),
    };
}

// ── "dd/mm" de uma data que o servidor manda como "2026-12-10" ou "2026-12-10T03:00:00.000Z" ──
export function dataCurta(v) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''));
    return m ? `${m[3]}/${m[2]}` : '';
}

// ── Onde abrir o mapa para marcar o ponto da loja ──
const semAcento = (v) => texto(v).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ');

// Cidades de SC mais comuns na operação (centro aproximado). Só serve para o mapa abrir perto — não é geocodificação.
const CIDADES_SC = {
    'joinville': [-26.3045, -48.8487], 'araquari': [-26.3722, -48.7217], 'itajai': [-26.9078, -48.6619],
    'balneario camboriu': [-26.9906, -48.6348], 'blumenau': [-26.9194, -49.0661], 'jaragua do sul': [-26.4851, -49.0664],
    'sao francisco do sul': [-26.2433, -48.6383], 'barra velha': [-26.6370, -48.6931], 'florianopolis': [-27.5954, -48.5480],
    'itapoa': [-26.1176, -48.6169], 'navegantes': [-26.8989, -48.6544], 'penha': [-26.7694, -48.6469],
    'picarras': [-26.7637, -48.6717], 'balneario picarras': [-26.7637, -48.6717], 'garuva': [-26.0286, -48.8497],
    'schroeder': [-26.4117, -49.0733], 'guaramirim': [-26.4731, -49.0028],
};

/**
 * Centro para o mapa abrir já na cidade da loja. Ordem:
 *  1) o ponto do cadastro do cliente, se o cadastro é da MESMA cidade (zoom 15);
 *  2) tabela de cidades de SC (zoom 13);
 *  3) null → o mapa abre como sempre.
 */
export function centroDaCidade({ cidade, estado, pontoCadastro, cidadeCadastro } = {}) {
    const c = semAcento(cidade);
    if (!c) return null;
    const lat = (v) => { const [a, b] = String(v || '').split(',').map(x => parseFloat(x)); return Number.isFinite(a) && Number.isFinite(b) ? { lat: a, lng: b } : null; };
    const pc0 = lat(pontoCadastro);
    const pc = pc0 && dentroDoBrasil(pc0.lat, pc0.lng) ? pc0 : null; // ponto do cadastro fora do Brasil (erro de digitação) não serve de centro
    if (pc && semAcento(cidadeCadastro) === c) return { ...pc, zoom: 15 };
    const uf = texto(estado).toUpperCase();
    if (uf && uf !== 'SC') return null;
    const t = CIDADES_SC[c];
    return t ? { lat: t[0], lng: t[1], zoom: 13 } : null;
}

// Caixa do Brasil (com folga): fora disso o ponto é erro de arrastar o mapa, não uma loja
export const dentroDoBrasil = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && lat >= -34 && lat <= 6 && lng >= -74 && lng <= -28;
