// =====================================================================
// Envelope e ordenação dos eventos de histórico (genérico por entidade — hoje o PEDIDO,
// depois conta a pagar/fornecedor). Aqui só se valida e organiza; as FRASES e os códigos
// moram no catálogo (config/historicoCatalogo.js).
// =====================================================================
const cat = require('../config/historicoCatalogo');

const VINCULOS_PADRAO = {
    parcelaId: null, numeroParcela: null, cobrancaRotaId: null, cobrancaAsaasId: null,
    pagamentoParcelaId: null, caixaDiarioId: null, caixaData: null, embarqueId: null, embarqueNumero: null
};

const QUEM = {
    usuario: (id, nome) => (id || nome)
        ? { tipo: 'USUARIO', id: id || null, nome: nome || null }
        : QUEM.desconhecido(),
    sistema: (nome = 'Sistema (automático)') => ({ tipo: 'SISTEMA', id: null, nome }),
    webhook: (nome = 'Asaas (automático)') => ({ tipo: 'WEBHOOK', id: null, nome }),
    cliente: (nome = null) => ({ tipo: 'CLIENTE', id: null, nome }),
    // Nunca inventar autor: o campo existe e diz que não foi registrado.
    desconhecido: () => ({ tipo: 'DESCONHECIDO', id: null, nome: cat.NOME_NAO_REGISTRADO })
};

const num2 = (v) => (v == null ? null : Math.round(Number(v) * 100) / 100);

function paraData(v) {
    const d = v instanceof Date ? v : new Date(v);
    if (Number.isNaN(d.getTime())) throw new Error(`Data inválida no evento: ${v}`);
    return d;
}

/**
 * Monta UM evento no formato do contrato. `dadosFrase` são os campos estruturados que a frase
 * do catálogo usa; `dados` (opcional) é o mesmo tipo de informação exposta ao consumidor.
 */
function criarEvento({
    id, codigo, quando, precisao = 'HORA', quem, onde, valor = null, vinculos = {}, documentos = [],
    origemDado = 'REGISTRADO', tom = null, acao = null, dados = null, dadosFrase = {}
}) {
    const def = cat.definicao(codigo);
    if (!id) throw new Error(`Evento ${codigo} sem id estável.`);
    if (!cat.PRECISOES.includes(precisao)) throw new Error(`Precisão inválida: ${precisao}`);
    if (!cat.ORIGENS_DADO.includes(origemDado)) throw new Error(`origemDado inválida: ${origemDado}`);
    if (!quem || !cat.TIPOS_QUEM.includes(quem.tipo)) throw new Error(`Evento ${id} sem "quem" válido.`);
    if (!onde || !cat.ONDE[onde]) throw new Error(`Evento ${id} com "onde" fora do catálogo: ${onde}`);
    const tomFinal = tom || def.tom || 'normal';
    if (!cat.TONS.includes(tomFinal)) throw new Error(`tom inválido: ${tomFinal}`);

    let data = paraData(quando);
    // Evento só com DIA: a hora é convenção (00:00 de Brasília = 03:00 UTC), nunca um fato — assim
    // o "dia" é o mesmo em UTC e em Brasília e o evento sorteia ANTES dos de hora do mesmo dia.
    if (precisao === 'DIA') {
        data = new Date(Date.UTC(data.getUTCFullYear(), data.getUTCMonth(), data.getUTCDate(), 3, 0, 0, 0));
    }
    const valorFinal = num2(valor);
    const frase = cat.montarFrase(codigo, { ...dadosFrase, quem, valor: valorFinal, ondeCodigo: onde });

    return {
        id,
        codigo,
        categoria: def.categoria,
        quando: data.toISOString(),
        precisao,
        titulo: frase.titulo,
        detalhe: frase.detalhe,
        quem,
        onde: { codigo: onde, rotulo: cat.ONDE[onde] },
        valor: valorFinal,
        vinculos: { ...VINCULOS_PADRAO, ...vinculos },
        documentos: documentos || [],
        origemDado,
        tom: tomFinal,
        acao: acao || null,
        dados: dados || null,
        _ordem: def.ordem // interno: removido depois de ordenar
    };
}

const JANELA_CAUSAL_MS = 60 * 1000;

const ymdSP = (ms) => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit'
}).format(new Date(ms));

// Evento que só pode acontecer DEPOIS de outro (cancelar/pagar/estornar uma cobrança só existe depois de ela
// ser gerada; estornar uma baixa, depois da baixa). Devolve o id do evento de que ele depende.
function idDaDependencia(e) {
    const v = e.vinculos || {};
    if (['ASAAS_COBRANCA_CANCELADA', 'ASAAS_COBRANCA_PAGA', 'ASAAS_COBRANCA_ESTORNADA'].includes(e.codigo) && v.cobrancaAsaasId) {
        return `cobrancaAsaas:${v.cobrancaAsaasId}:gerada`;
    }
    if (e.codigo === 'PARCELA_BAIXA_ESTORNADA' && v.pagamentoParcelaId) return `pagamentoParcela:${v.pagamentoParcelaId}`;
    return null;
}

/**
 * Evento com precisão DIA vira 00:00 do dia e, sem ajuste, sorteia ANTES do evento de hora de que depende
 * (ex.: boleto cancelado "no dia 12" aparecia antes do boleto gerado às 14:00 desse mesmo dia). Regra: evento
 * só-dia que depende de outro do MESMO dia vai logo DEPOIS dele. Só a POSIÇÃO muda; `quando` e `precisao`
 * continuam os registrados (a hora nunca é inventada). Dia diferente = ordem cronológica normal.
 */
function chaveOrdem(eventos) {
    const porId = new Map(eventos.map((e) => [e.id, e]));
    return new Map(eventos.map((e) => {
        const ms = new Date(e.quando).getTime();
        const base = { ms, ordem: e._ordem, sub: 0 };
        if (e.precisao !== 'DIA') return [e.id, base];
        const dep = porId.get(idDaDependencia(e));
        if (!dep) return [e.id, base];
        const msDep = new Date(dep.quando).getTime();
        if (msDep > ms && ymdSP(msDep) === ymdSP(ms) && dep.precisao !== 'DIA') {
            return [e.id, { ms: msDep, ordem: dep._ordem, sub: 1 + e._ordem / 10 }];
        }
        return [e.id, base];
    }));
}

/**
 * Ordena no servidor (a tela só desenha). Cronológico; empate de instante desempata pela ordem
 * CAUSAL do catálogo. Um ajuste causal só: "parcela quitada" leva o carimbo da baixa, mas o
 * cancelamento do boleto que ela provoca roda alguns instantes DEPOIS (fora da transação, após
 * uma chamada de rede ao Asaas). Para a cadeia ficar na ordem em que as coisas aconteceram
 * (baixa → boleto cancelado → parcela quitada), a quitada passa a vir logo depois dos
 * cancelamentos ocorridos até 60 s após ela. Nenhum outro evento é reposicionado.
 */
function ordenarEventos(eventos) {
    const k = chaveOrdem(eventos);
    const lista = [...eventos].sort((a, b) => {
        const ka = k.get(a.id); const kb = k.get(b.id);
        return (ka.ms - kb.ms) || (ka.ordem - kb.ordem) || (ka.sub - kb.sub) || String(a.id).localeCompare(String(b.id));
    });
    for (const quitada of lista.filter((e) => e.codigo === 'PARCELA_QUITADA')) {
        const t = new Date(quitada.quando).getTime();
        let ultimo = -1;
        lista.forEach((e, i) => {
            const dt = new Date(e.quando).getTime() - t;
            if (e.codigo === 'ASAAS_COBRANCA_CANCELADA' && dt >= 0 && dt <= JANELA_CAUSAL_MS) ultimo = i;
        });
        const atual = lista.indexOf(quitada);
        if (ultimo > atual) {
            lista.splice(atual, 1);
            lista.splice(ultimo, 0, quitada); // após remover, o índice "ultimo" já aponta para logo depois do cancelamento
        }
    }
    return lista.map(({ _ordem, ...resto }) => resto);
}

module.exports = { criarEvento, ordenarEventos, QUEM, VINCULOS_PADRAO, JANELA_CAUSAL_MS };
