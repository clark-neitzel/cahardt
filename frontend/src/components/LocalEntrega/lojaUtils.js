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
