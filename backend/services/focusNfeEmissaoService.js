// Emissão de NF-e de venda pelo próprio app via Focus NFe.
// Perfis fiscais extraídos das notas reais do Conta Azul (backend/docs/focus-nfe-api.md, seção 12):
//   - destinatário CNPJ  → natOp "Venda de Mercadorias / Produtos", CSOSN 101 + crédito Simples
//   - destinatário CPF   → natOp "Venda a Nao Contribuinte", consumidor final, CSOSN 102
//   - produto de revenda → CFOP 5102 (+CEST); produção própria → CFOP 5101
//   - cliente em OUTRA UF (interestadual) → CFOP 6102/6101 e local_destino 2 (idDest interestadual);
//     sem isso a SEFAZ rejeita (idDest incompatível com a UF de destino). Ref.: nota real 84501 do CA (SC→PR, CFOP 6101).
const prisma = require('../config/database');
const { ordenarItensPorNome } = require('../utils/ordenarItens');
const { obsParaCliente } = require('../utils/obsInterna'); // infCpl da NF-e vai ao cliente
const { higienizarTexto, montarInfoComplementar } = require('../utils/infoComplementarNfe');
const focusNfe = require('./focusNfeService');
const { assertNaoAgente } = require('../utils/agenteContexto');
const { gerarParcelasData, ehPedidoAPrazo } = require('./pedidoCalculos');
const { normalizarChaveNFeTolerante } = require('../utils/documento');
const { ncmDoItem } = require('../utils/ncm');
const { mensagemCadastroIncompleto, documentoNormalizado, ehCPFDoc, mensagemIePendenteNaNota } = require('../utils/cadastroFiscal');
const cadastroIeConfig = require('./cadastroIeConfigService'); // chave `cadastro_ie_config` (CNPJ sem IE não emite) — nasce DESLIGADA
const tributacao = require('./nfeTributacaoService');

const EMITENTE = {
    cnpj_emitente: '08766459000102',
    nome_emitente: 'HARDT DOCES E SALGADOS LTDA',
    nome_fantasia_emitente: 'HARDT DOCES E SALGADOS LTDA',
    logradouro_emitente: 'R 15 DE OUTUBRO',
    numero_emitente: '170',
    bairro_emitente: 'RIO BONITO',
    municipio_emitente: 'Joinville',
    uf_emitente: 'SC',
    cep_emitente: '89239700',
    inscricao_estadual_emitente: '255372744',
    regime_tributario_emitente: 1, // Simples Nacional (CRT=1 nas notas do CA) — VALE ATÉ 31/12/2026; ver `emitenteDoRegime`
};

// Emitente com o CRT do regime da nota. Simples devolve o próprio EMITENTE (payload idêntico ao de sempre).
function emitenteDoRegime(regime) {
    return regime === 'normal' ? { ...EMITENTE, regime_tributario_emitente: 3 } : EMITENTE;
}

/**
 * Resolve o NCM de cada item da nota (regra única — ver utils/ncm.js).
 *  - estrito=true (VENDA e BONIFICAÇÃO): NCM preenchido porém inválido -> lança Error listando
 *    TODOS os produtos ruins, ANTES de qualquer ref/registro. A Focus/SEFAZ recusaria a nota.
 *  - estrito=false (DEVOLUÇÃO): NUNCA lança; inválido ou vazio cai no ncmPadrao + aviso
 *    (a devolução já está registrada, estoque e cobrança ajustados — nota não pode travar por NCM).
 *  - NCM vazio: segue com o ncmPadrao + console.warn + aviso.
 * Devolve { ncmPorItem: Map(item -> ncm), avisos: [string] }.
 */
function resolverNcmItens(itens, cfg, { estrito, rotulo }) {
    const ncmPorItem = new Map();
    const avisos = [];
    const ruins = [];
    for (const item of itens) {
        const r = ncmDoItem(item, cfg);
        ncmPorItem.set(item, r.ncm);
        const nome = item.produto?.nome || item.descricao || item.produtoId;
        const cod = item.produto?.codigo || item.produtoId;
        if (r.origem === 'invalido') {
            if (estrito) ruins.push(`Produto ${nome} (cód. ${cod}) tem NCM inválido "${r.bruto}" — corrija em Produtos (precisa de 8 dígitos)`);
            else avisos.push(`Produto ${nome} (cód. ${cod}): NCM inválido "${r.bruto}" no cadastro — usado o NCM padrão ${cfg.ncmPadrao}`);
        } else if (r.origem === 'padrao') {
            avisos.push(`Produto ${nome} (cód. ${cod}): sem NCM no cadastro — usado o NCM padrão ${cfg.ncmPadrao}`);
        }
    }
    if (ruins.length) throw new Error(ruins.join('. ') + '.');
    for (const a of avisos) console.warn(`[NCM] ${rotulo}: ${a}`);
    return { ncmPorItem, avisos };
}

const CONFIG_PADRAO = {
    aliquotaCreditoSimples: 3.82, // pCredSN das notas reais — muda com a faixa do Simples
    ncmPadrao: '19022000',
    textosLegais: [
        'DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL.',
        'NAO GERA DIREITO A CREDITO FISCAL DE IPI.',
    ],
};

// Configuração fiscal da emissão. O padrão acima vale sempre; a chave `focus_nfe_config`
// (editável em Configurações → Emissão de NF-e) sobrescreve campo a campo.
// Sanitizado aqui de propósito: um valor torto no banco NÃO pode derrubar a emissão da nota.
async function getConfig() {
    const reg = await prisma.appConfig.findUnique({ where: { key: 'focus_nfe_config' } }).catch(() => null);
    const salvo = (reg?.value && typeof reg.value === 'object' && !Array.isArray(reg.value)) ? reg.value : {};
    const cfg = { ...CONFIG_PADRAO };

    // Atenção: Number('') é 0 — sem este teste de vazio, a AUSÊNCIA de configuração
    // zeraria o crédito de ICMS de todas as notas.
    const aliqTexto = String(salvo.aliquotaCreditoSimples ?? '').replace(',', '.').trim();
    const aliq = Number(aliqTexto);
    if (aliqTexto !== '' && Number.isFinite(aliq) && aliq >= 0 && aliq <= 15) cfg.aliquotaCreditoSimples = aliq;

    const ncm = String(salvo.ncmPadrao || '').replace(/\D/g, '');
    if (ncm.length === 8) cfg.ncmPadrao = ncm;

    if (Array.isArray(salvo.textosLegais)) {
        const textos = salvo.textosLegais.map(t => String(t ?? '').trim()).filter(Boolean).slice(0, 10);
        cfg.textosLegais = textos;
    }
    return cfg;
}

// ── Regime tributário do emitente (virada Simples → regime normal em 01/01/2027) ─────────────
// Chaves SEPARADAS em `app_configs` (mesmo motivo de `nfe_devolucao_ref_item`): o
// PUT /api/config-notas/emissao REESCREVE `focus_nfe_config` inteira — nada novo pode morar nela.
//   nfe_regime_emitente   → { modo: 'auto'|'simples'|'normal', dataVirada: '2027-01-01' }
//   nfe_reforma_aliquotas → alíquotas/CST de ICMS/IBS/CBS (ver nfeTributacaoService.REFORMA_PADRAO)
// Leitura segura: valor torto/ausente cai no padrão do código, nunca derruba a emissão.
async function lerChaveConfig(key) {
    try {
        const reg = await prisma.appConfig.findUnique({ where: { key } });
        return reg ? reg.value : null;
    } catch (e) {
        console.error(`[NFe] falha ao ler ${key} (usando o padrão):`, e.message);
        return null;
    }
}

let _avisouAliquotaPadrao = false; // aviso de alíquota padrão: UMA vez por processo (não por nota nem por item)
const _resetarAvisoAliquotaPadrao = () => { _avisouAliquotaPadrao = false; }; // só para teste

/**
 * Regime e tabelas fiscais para UMA nota, decididos pela data de emissão DELA (`agora` = data_emissao).
 * `forcar` ('normal'|'simples') só é honrado em HOMOLOGAÇÃO (rotas de teste do adminExec).
 * Produção: a data da virada é sempre a oficial (2027-01-01), a `dataVirada` da config é ignorada (com log).
 */
async function resolverRegimeNota(agora, { forcar = null } = {}) {
    const [valRegime, valReforma] = await Promise.all([lerChaveConfig('nfe_regime_emitente'), lerChaveConfig('nfe_reforma_aliquotas')]);
    const homologacao = focusNfe.ambiente() === 'homologacao';
    const r = tributacao.regimeParaData(agora.slice(0, 10), valRegime, { homologacao, forcar });
    if (r.ignorado) console.warn(`[NFe] ${r.ignorado}`);
    if (r.viradaIgnorada) console.warn(`[NFe] ${r.viradaIgnorada}`);
    if (r.regime === 'normal' && !_avisouAliquotaPadrao && (!valReforma || typeof valReforma !== 'object' || Array.isArray(valReforma))) {
        _avisouAliquotaPadrao = true;
        console.warn('[NFe] ATENÇÃO: nota de regime normal montada SEM a chave `nfe_reforma_aliquotas` gravada em app_configs — '
            + 'estão valendo os PADRÕES DO CÓDIGO (ICMS 12%/17%, CBS 10,4%, IBS 0,05%+0,05%, redução 60%, CST 200/200034, PIS/Cofins 49 na venda e 99 na devolução). '
            + 'Confirme com a contabilidade e grave a chave se algum número precisar mudar. (Aviso emitido uma vez por processo.)');
    }
    // `regimeCfg.dataVirada` já é a EFETIVA (produção = constante oficial) — é o que `regimeDaNotaOrigem` deve usar.
    return { ...r, reforma: tributacao.sanearReformaConfig(valReforma), regimeCfg: { ...tributacao.sanearRegimeConfig(valRegime), dataVirada: r.dataVirada } };
}

const round2 = (n) => Math.round(n * 100) / 100;
const fmtBR = (n) => n.toFixed(2).replace('.', ',');

// ── Informações complementares da DANFE ──────────────────────────────────────
// Formato (dez/2026, pedido do dono): UMA informação por LINHA ('\n'), com os textos legais separados
// por uma linha em branco no fim — ver utils/infoComplementarNfe.js (montagem, higiene e leitura).
// O DANFE oficial da Focus só quebra linha com '\n'; o '#' dos documentos antigos saía literal no PDF.
// Texto livre (fantasia, observação, nome de produto) passa por `higienizarTexto`: sem '#', CR/LF ou barra+n.
const _semAcentoMin = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
// Nome fantasia em MAIÚSCULAS (1ª linha das informações) — null se CPF, vazio ou igual à razão social.
function linhaNomeFantasia(cliente, ehCPF) {
    if (ehCPF || !cliente) return null;
    const fant = higienizarTexto(cliente.NomeFantasia);
    if (!fant) return null;
    if (_semAcentoMin(fant) === _semAcentoMin(cliente.Nome)) return null;
    return fant.toUpperCase();
}
// Texto livre numa linha só (quebras, '#' e barra+n viram espaço).
function obsEmUmaLinha(obs) {
    return higienizarTexto(obs);
}
// Linha "Obs: ..." do pedido (a nota vai ao CLIENTE: sem anotação interna) — null se não houver.
function linhaObs(obs) {
    const o = obsEmUmaLinha(obsParaCliente(obs));
    return o ? `Obs: ${o}` : null;
}

// Data/hora de Brasília REAL etiquetada -03:00 (UTC puro etiquetado dá rejeição 703).
function agoraBrasilia() {
    return new Date(Date.now() - 3 * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, '-03:00');
}

// tPag da NF-e a partir do tipo de pagamento/condição do pedido (padrão das notas do CA: 01/15).
function formaPagamento(pedido) {
    const tipo = (pedido.tipoPagamento || '').toUpperCase();
    const cond = (pedido.nomeCondicaoPagamento || '').toLowerCase();
    if (tipo === 'PIX') return '17';
    if (tipo === 'CARTAO') return '03';
    if (cond.includes('boleto')) return '15';
    return '01'; // dinheiro/prazo — igual à maioria das notas do CA
}

// Data de vencimento → 'YYYY-MM-DD' no fuso de Brasília (sem cair no dia anterior).
// Aceita Date (parcelas geradas) ou string (caBoletos já vêm 'YYYY-MM-DD' do CA).
function fmtDataVenc(v) {
    if (!v) return null;
    if (v instanceof Date) return v.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const s = String(v);
    const m = s.match(/^\d{4}-\d{2}-\d{2}/);
    if (m) return m[0];
    return new Date(s).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

/**
 * Quadro FATURA/DUPLICATA das notas a prazo/boleto (campos-raiz `cobr`/`fat`/`dup` da Focus).
 * Fonte das parcelas, nesta ordem: (1) boletos reais do CA em `pedido.caBoletos`;
 * (2) senão, geradas pelas condições do pedido (`gerarParcelasData`).
 * A última duplicata absorve o arredondamento para que a soma das `dup` bata EXATO
 * com `valor_total` e com `valor_liquido_fatura` (senão a SEFAZ rejeita — erro 851).
 * Devolve {} quando não há parcela válida (nota sai sem o quadro, como à vista).
 *
 * Vencimento nunca <= data de emissão (`emissaoYMD`, 'YYYY-MM-DD' de Brasília). A SEFAZ rejeita:
 *  - venc == emissão → "Dados de cobranca nao devem ser informados para pagamento a vista";
 *  - venc <  emissão → "Data de vencimento da parcela nao informada ou menor que a Data de Emissao".
 * Isso acontece quando a nota sai num dia >= vencimento calculado (ex.: à vista = venda+1).
 * Então a duplicata vai para emissão+1 dia. Muda SÓ a nota: a parcela do Contas a Receber
 * e o boleto não são tocados. Sem `emissaoYMD` (chamada antiga) nada muda.
 */
function montarCobranca(pedido, total, emissaoYMD) {
    let parcelas;
    if (Array.isArray(pedido.caBoletos) && pedido.caBoletos.length > 0) {
        parcelas = pedido.caBoletos
            .slice()
            .sort((a, b) => (a.numeroParcela || 0) - (b.numeroParcela || 0))
            .map(b => ({ vencimento: fmtDataVenc(b.vencimento), valor: round2(Number(b.valor) || 0) }));
    } else {
        parcelas = gerarParcelasData({
            valorTotal: total,
            qtdParcelas: pedido.qtdParcelas,
            intervaloDias: pedido.intervaloDias,
            primeiroVencimento: pedido.primeiroVencimento,
            dataVenda: pedido.dataVenda,
        }).map(p => ({ vencimento: fmtDataVenc(p.dataVencimento), valor: round2(Number(p.valor) || 0) }));
    }
    if (!parcelas.length) return {};

    if (emissaoYMD) {
        const [y, m, d] = emissaoYMD.split('-').map(Number);
        const proxDia = new Date(Date.UTC(y, m - 1, d + 1, 12)).toISOString().slice(0, 10); // sem depender do fuso
        let anterior = null;
        parcelas = parcelas.map(p => {
            let venc = p.vencimento;
            if (!venc || venc <= emissaoYMD) venc = proxDia;
            if (anterior && venc < anterior) venc = anterior; // ordem não-decrescente
            anterior = venc;
            return { ...p, vencimento: venc };
        });
    }

    // Garante soma(duplicatas) === total: a última parcela absorve qualquer diferença
    // (arredondamento do rateio, ou caBoletos que não fecham o total exato).
    const soma = round2(parcelas.reduce((s, p) => s + p.valor, 0));
    const dif = round2(total - soma);
    if (dif !== 0) {
        const ult = parcelas[parcelas.length - 1];
        ult.valor = round2(ult.valor + dif);
    }

    const duplicatas = parcelas.map((p, i) => ({
        numero: String(i + 1).padStart(3, '0'), // sequencial e consecutivo (001, 002, ...)
        data_vencimento: p.vencimento,
        valor: p.valor,
    }));
    const valorLiquido = round2(duplicatas.reduce((s, d) => s + d.valor, 0));

    return {
        numero_fatura: String(pedido.numero || pedido.id),
        valor_original_fatura: valorLiquido, // sem desconto → original == líquido == total
        valor_desconto_fatura: 0,
        valor_liquido_fatura: valorLiquido,
        duplicatas,
    };
}

/**
 * Trava da IE (21/12/2026): destinatário CNPJ sem inscrição estadual e sem "Contribuinte Isento" NÃO emite nota.
 * Devolve a mensagem de bloqueio, ou null quando pode seguir. Só consulta a chave `cadastro_ie_config` quando o
 * cliente está pendente (cliente em ordem nunca gera leitura); chave DESLIGADA (padrão) ou ilegível = null, ou seja, a
 * nota sai exatamente como sempre saiu. Exige `cliente.fiscal` carregado (toda emissão já o carrega).
 */
async function bloqueioIeDoDestinatario(cliente) {
    const msg = mensagemIePendenteNaNota(cliente);
    if (!msg) return null;
    const cfg = await cadastroIeConfig.lerConfigFresca();
    return cfg.exigirNaNota ? msg : null;
}

/**
 * Cadastro fiscal do destinatário — cliente presente, CPF/CNPJ e endereço completos.
 * Extraída de `montarNotaVenda` em 09/2026 (a bonificação com nota usa a MESMA regra).
 * As mensagens vêm de `utils/cadastroFiscal.js` e são IDÊNTICAS às de sempre.
 * Devolve { doc, ehCPF, interestadual } — `interestadual` = cliente em UF != SC, que
 * troca o CFOP (5xxx → 6xxx) e o local_destino (1 → 2); sem o idDest=2 a SEFAZ rejeita
 * ("idDest incompatível com a UF de destino").
 */
async function validarCadastroFiscal(cliente) {
    if (!cliente) throw new Error('Pedido sem cliente.');
    const msg = mensagemCadastroIncompleto(cliente);
    if (msg) throw new Error(msg);
    const msgIe = await bloqueioIeDoDestinatario(cliente);
    if (msgIe) { const e = new Error(msgIe); e.codigo = 'IE_CNPJ'; throw e; }
    const doc = documentoNormalizado(cliente);
    return {
        doc,
        ehCPF: ehCPFDoc(doc),
        interestadual: String(cliente.End_Estado || '').trim().toUpperCase() !== EMITENTE.uf_emitente,
    };
}

/** Bloco do destinatário (nome + documento + indicador de IE). Extraído de `montarNotaVenda`. */
function montarDestinatario(cliente, doc, ehCPF) {
    if (ehCPF) {
        return {
            nome_destinatario: cliente.Nome,
            cpf_destinatario: doc,
            indicador_inscricao_estadual_destinatario: 9, // não contribuinte
        };
    }
    const ie = String(cliente.fiscal?.inscricaoEstadual || '').replace(/\D/g, '');
    return {
        nome_destinatario: cliente.Nome,
        cnpj_destinatario: doc,
        // Com IE → contribuinte (1). Sem IE → isento (2), como as notas de MEI do CA.
        ...(ie
            ? { indicador_inscricao_estadual_destinatario: 1, inscricao_estadual_destinatario: ie }
            : { indicador_inscricao_estadual_destinatario: 2 }),
    };
}

/** Bloco de endereço do destinatário — igual na venda e na bonificação. */
function montarEnderecoDestinatario(cliente) {
    return {
        logradouro_destinatario: cliente.End_Logradouro,
        numero_destinatario: String(cliente.End_Numero),
        ...(cliente.End_Complemento ? { complemento_destinatario: cliente.End_Complemento } : {}),
        bairro_destinatario: cliente.End_Bairro,
        municipio_destinatario: cliente.End_Cidade,
        uf_destinatario: cliente.End_Estado,
        cep_destinatario: String(cliente.End_CEP).replace(/\D/g, ''),
        pais_destinatario: 'Brasil',
        ...(cliente.Telefone ? { telefone_destinatario: String(cliente.Telefone).replace(/\D/g, '') } : {}),
    };
}

/**
 * Monta o JSON da NF-e de venda a partir do pedido (com cliente.fiscal e itens.produto carregados).
 * Lança Error com mensagem AMIGÁVEL quando falta cadastro (a UI mostra ao usuário o que corrigir).
 */
async function montarNotaVenda(pedido, opts = {}) {
    const cfg = await getConfig();
    const cliente = pedido.cliente;
    const { doc, ehCPF, interestadual } = await validarCadastroFiscal(cliente);
    const destinatario = montarDestinatario(cliente, doc, ehCPF);
    const temIE = !ehCPF && !!String(cliente.fiscal?.inscricaoEstadual || '').replace(/\D/g, '');

    const itensValidos = ordenarItensPorNome((pedido.itens || []).filter(i => Number(i.quantidade) > 0)); // ordem alfabética (numero_item segue)
    if (!itensValidos.length) throw new Error('Pedido sem itens com quantidade.');

    // Regime pela data de emissão DESTA nota (virada Simples → normal em 01/01/2027). `opts.regimeForcado`
    // só é honrado em homologação (rotas de teste do adminExec).
    const agora = agoraBrasilia(); // mesma constante na emissão, no regime e na cobrança (vencimento > emissão)
    const rg = await resolverRegimeNota(agora, { forcar: opts.regimeForcado });

    const { ncmPorItem, avisos: avisosNcm } = resolverNcmItens(itensValidos, cfg, { estrito: true, rotulo: `venda #${pedido.numero}` });
    if (rg.regime === 'normal') {
        // FALHA FECHADA até o contador responder (cliente de outra UF; NCM sem classificação de IBS/CBS).
        if (interestadual) throw new Error(tributacao.msgRegimeNormal.interestadual());
        const fora = tributacao.produtosForaDaReducao(
            itensValidos.map(i => ({ nome: i.produto?.nome || i.descricao || i.produtoId, codigo: i.produto?.codigo || i.produtoId, ncm: ncmPorItem.get(i) })), rg.reforma);
        if (fora.length) throw new Error(tributacao.msgRegimeNormal.ncmSemReducao(fora, rg.reforma.ncmsComReducao));
    }
    let total = 0;
    const items = itensValidos.map((item, idx) => {
        const q = Number(item.quantidade);
        const v = Number(item.valor);
        const bruto = round2(q * v);
        total = round2(total + bruto);
        const revenda = !!item.produto?.nfeRevenda;
        const ncm = ncmPorItem.get(item);
        return {
            numero_item: idx + 1,
            codigo_produto: item.produto?.codigo || item.produtoId,
            descricao: item.produto?.nome || item.descricao || 'PRODUTO',
            cfop: revenda ? (interestadual ? '6102' : '5102') : (interestadual ? '6101' : '5101'),
            codigo_ncm: ncm,
            // CEST só no Simples (substituição tributária). No regime normal não há ICMS-ST: NÃO se envia `cest`
            // mesmo que o produto tenha `nfeCest` cadastrado (decisão do dono, 19/12/2026).
            ...(revenda && rg.regime !== 'normal' && item.produto?.nfeCest ? { cest: item.produto.nfeCest } : {}),
            unidade_comercial: item.produto?.unidade || 'PT',
            unidade_tributavel: item.produto?.unidade || 'PT',
            quantidade_comercial: q,
            quantidade_tributavel: q,
            valor_unitario_comercial: v,
            valor_unitario_tributavel: v,
            valor_bruto: bruto,
            inclui_no_total: 1,
            // ICMS + PIS/Cofins (+ IBS/CBS no regime normal) — ver nfeTributacaoService.tributosItem.
            // No Simples: CST 101 + crédito (CNPJ) / 102 (CPF), PIS/Cofins 49, IPI omitido de propósito.
            ...tributacao.tributosItem({
                regime: rg.regime, perfil: 'venda', bruto, ehCPF, temIE,
                aliquotaCreditoSimples: cfg.aliquotaCreditoSimples, reforma: rg.reforma,
            }),
        };
    });

    // Dados adicionais — mesmas partes de hoje (app) + textos legais (que o CA acrescentava).
    // Informações complementares: fantasia, pedido e observação em linhas próprias; textos legais embaixo.
    const proprias = [linhaNomeFantasia(cliente, ehCPF), `Pedido #${pedido.numero}`, linhaObs(pedido.observacoes)];
    const promos = itensValidos.filter(i => i.emPromocao && i.nomePromocao);
    if (promos.length) proprias.push(`PROMO - ${promos.map(i => higienizarTexto(i.produto?.nome)).filter(Boolean).join('; ')}`);
    const cond = (pedido.nomeCondicaoPagamento || '').toLowerCase();
    if (cond.includes('vendedor respons')) proprias.push('Cobrança: Vendedor responsável');
    if (cond.includes('escrit') && cond.includes('respons')) proprias.push('Cobrança: Escritório responsável');
    // Frase do crédito + textos legais: só no Simples (no regime normal não há informações complementares legais).
    const legais = tributacao.linhasLegais({ regime: rg.regime, ehCPF, items, aliquotaCreditoSimples: cfg.aliquotaCreditoSimples, textosLegais: cfg.textosLegais });

    // Cobrança (quadro FATURA/DUPLICATA) — só nas notas a prazo/boleto.
    // À vista (1 parcela, sem intervalo, sem boleto) → aPrazo=false → nota SEM esses
    // campos, idêntica ao comportamento de hoje. `indicador_pagamento: 1` (a prazo)
    // vai na forma de pagamento das notas a prazo; à vista não o inclui.
    const aPrazo = ehPedidoAPrazo(pedido);
    const cobranca = aPrazo ? montarCobranca(pedido, total, agora.slice(0, 10)) : {};
    const formaPag = {
        forma_pagamento: formaPagamento(pedido),
        valor_pagamento: total,
        ...(aPrazo ? { indicador_pagamento: 1 } : {}),
    };

    const notaMontada = {
        natureza_operacao: ehCPF ? 'Venda a Nao Contribuinte' : 'Venda de Mercadorias / Produtos',
        data_emissao: agora,
        data_entrada_saida: agora,
        tipo_documento: 1,
        finalidade_emissao: 1,
        local_destino: interestadual ? 2 : 1,
        consumidor_final: ehCPF ? 1 : 0,
        presenca_comprador: 1,
        ...emitenteDoRegime(rg.regime),
        ...destinatario,
        ...montarEnderecoDestinatario(cliente),
        modalidade_frete: 0, // por conta do emitente, como todas as notas do CA
        valor_frete: 0,
        valor_seguro: 0,
        valor_desconto: 0,
        valor_outras_despesas: 0,
        valor_produtos: total,
        valor_total: total,
        formas_pagamento: [formaPag],
        ...cobranca, // numero_fatura/valor_*_fatura/duplicatas — só quando a prazo/boleto
        informacoes_adicionais_contribuinte: montarInfoComplementar({ proprias, legais }),
        items,
    };
    // Avisos de NCM fora do JSON (não enumerável: não vai à Focus nem ao payloadEnviado).
    Object.defineProperty(notaMontada, 'avisosNcm', { value: avisosNcm, enumerable: false });
    return notaMontada;
}

/**
 * NF-e de BONIFICAÇÃO (remessa em bonificação — BN# marcada "com nota"), 09/2026.
 *
 * Função SEPARADA da nota de venda de propósito: o perfil fiscal é outro e o payload
 * da venda não pode mudar em nada por causa dela.
 *
 * Perfil (CFOP confirmado pelo dono em 09/2026):
 *   - natOp "Remessa em bonificacao", finalidade 1 (normal), tipo 1 (saída)
 *   - CFOP 5910 dentro de SC / 6910 para outra UF. IGNORA `nfeRevenda`: ao contrário
 *     de 5101/5102, o par 5910/6910 não tem versão "revenda" e "produção própria".
 *   - CSOSN 102 (sem permissão de crédito) para CNPJ **e** CPF. Por isso a nota NÃO
 *     leva a frase "PERMITE O APROVEITAMENTO DO CREDITO DE ICMS…", que é do CSOSN 101 —
 *     com 102 seria informação FALSA num documento fiscal.
 *   - PIS/COFINS CST 49; IPI omitido (mesmo motivo da venda: só o CST 99 gera IPITrib
 *     inválido no schema da SEFAZ).
 *   - Pagamento "90 - sem pagamento", valor 0, SEM `indicador_pagamento`.
 *   - SEM fatura/duplicatas em nenhuma hipótese: bonificação não gera cobrança
 *     (por isso `montarCobranca` NÃO é chamada aqui).
 *
 * Valor: preço de tabela já gravado em cada `pedido_itens.valor` (decisão do dono —
 * nota zerada a SEFAZ não aceita). O cliente continua não pagando nada: bonificação
 * não vira conta a receber, boleto, PIX, comissão, meta nem receita.
 */
async function montarNotaBonificacao(pedido, opts = {}) {
    const cfg = await getConfig();
    // Regime normal (a partir de 01/01/2027): FALHA FECHADA até a contabilidade definir a tributação da bonificação.
    const agora = agoraBrasilia();
    const rg = await resolverRegimeNota(agora, { forcar: opts.regimeForcado });
    if (rg.regime === 'normal') throw new Error(tributacao.msgRegimeNormal.bonificacao());
    const cliente = pedido.cliente;
    const { doc, ehCPF, interestadual } = await validarCadastroFiscal(cliente);
    const destinatario = montarDestinatario(cliente, doc, ehCPF);

    const itensValidos = ordenarItensPorNome((pedido.itens || []).filter(i => Number(i.quantidade) > 0)); // ordem alfabética (numero_item segue)
    if (!itensValidos.length) throw new Error('Bonificação sem itens com quantidade.');

    const { ncmPorItem, avisos: avisosNcm } = resolverNcmItens(itensValidos, cfg, { estrito: true, rotulo: `bonificação #${pedido.numero}` });
    let total = 0;
    const items = itensValidos.map((item, idx) => {
        const q = Number(item.quantidade);
        const v = Number(item.valor); // preço de tabela gravado no item
        const bruto = round2(q * v);
        total = round2(total + bruto);
        const revenda = !!item.produto?.nfeRevenda;
        const ncm = ncmPorItem.get(item);
        return {
            numero_item: idx + 1,
            codigo_produto: item.produto?.codigo || item.produtoId,
            descricao: item.produto?.nome || item.descricao || 'PRODUTO',
            // 5910/6910 — bonificação/brinde. Sem par revenda/produção (ver cabeçalho).
            cfop: interestadual ? '6910' : '5910',
            codigo_ncm: ncm,
            // CEST segue a mesma regra da venda (só produto de revenda que tem CEST cadastrado)
            ...(revenda && item.produto?.nfeCest ? { cest: item.produto.nfeCest } : {}),
            unidade_comercial: item.produto?.unidade || 'PT',
            unidade_tributavel: item.produto?.unidade || 'PT',
            quantidade_comercial: q,
            quantidade_tributavel: q,
            valor_unitario_comercial: v,
            valor_unitario_tributavel: v,
            valor_bruto: bruto,
            inclui_no_total: 1,
            icms_origem: 0,
            // IPI omitido de propósito (idem venda — CST 99 sozinho gera IPITrib inválido)
            pis_situacao_tributaria: '49',
            cofins_situacao_tributaria: '49',
            icms_situacao_tributaria: '102', // sem permissão de crédito — CNPJ e CPF
        };
    });

    // Dados adicionais: fantasia, identificação da bonificação e observação em linhas próprias; textos legais embaixo.
    const proprias = [
        linhaNomeFantasia(cliente, ehCPF),
        `Bonificação BN#${pedido.numero}`,
        linhaObs(pedido.observacoes),
        'MERCADORIA ENTREGUE EM BONIFICACAO - SEM COBRANCA AO DESTINATARIO.',
    ];
    const legais = [...cfg.textosLegais];
    // ⚠️ NÃO acrescentar a frase "PERMITE O APROVEITAMENTO DO CREDITO DE ICMS…": ela é do
    // CSOSN 101 e aqui o CSOSN é 102 (sem crédito) — seria informação falsa na nota.

    const notaMontada = {
        natureza_operacao: 'Remessa em bonificacao',
        data_emissao: agora,
        data_entrada_saida: agora,
        tipo_documento: 1, // saída
        finalidade_emissao: 1, // normal
        local_destino: interestadual ? 2 : 1,
        consumidor_final: ehCPF ? 1 : 0,
        presenca_comprador: 1,
        ...EMITENTE,
        ...destinatario,
        ...montarEnderecoDestinatario(cliente),
        modalidade_frete: 0,
        valor_frete: 0,
        valor_seguro: 0,
        valor_desconto: 0,
        valor_outras_despesas: 0,
        valor_produtos: total,
        valor_total: total,
        // Sem pagamento — e SEM numero_fatura/duplicatas/valor_*_fatura (não há o que cobrar).
        formas_pagamento: [{ forma_pagamento: '90', valor_pagamento: 0 }],
        informacoes_adicionais_contribuinte: montarInfoComplementar({ proprias, legais }),
        items,
    };
    // Avisos de NCM fora do JSON (não enumerável: não vai à Focus nem ao payloadEnviado).
    Object.defineProperty(notaMontada, 'avisosNcm', { value: avisosNcm, enumerable: false });
    return notaMontada;
}

/**
 * NF-e de DEVOLUÇÃO de BONIFICAÇÃO (09/2026) — função PURA: só monta o JSON. Não grava,
 * não chama a Focus. Quem emite é `emitirDevolucaoBonificacao`; `diag-nf-devolucao-bonificacao`
 * (adminExec) usa esta mesma função para a contabilidade conferir o payload em produção.
 *
 * Perfil fechado pelo dono com a contabilidade (09/2026). Nossa nota é de ENTRADA:
 *   - natOp "Devolucao de mercadoria remetida a titulo de bonificacao"
 *   - finalidade 4 (devolução), tipo 0 (entrada)
 *   - CFOP 1949 (cliente em SC) / 2949 (outra UF) — "outra entrada não especificada";
 *     NÃO é 1201/1202 (esses são devolução de VENDA e abatem faturamento).
 *   - CSOSN 102 para CNPJ **e** CPF, SEM `icms_*_credito_simples` — a remessa (5910/6910)
 *     saiu com 102, sem crédito; a volta também não pode gerar. Por isso NUNCA a frase
 *     "PERMITE O APROVEITAMENTO DO CREDITO DE ICMS…" (é do CSOSN 101).
 *   - PIS/COFINS CST 99; IPI omitido (só o CST 99 sozinho gera IPITrib inválido).
 *   - tPag 90 valor 0; SEM fatura/duplicata: bonificação não tem conta a receber e a
 *     devolução dela NÃO tem NENHUM efeito financeiro.
 *   - Referencia a NF-e da bonificação POR ITEM (`chave_acesso_dfe_referenciado` +
 *     `numero_item_dfe_referenciado`, NT 2025.002) quando `usarRefItem`; senão SÓ no
 *     cabeçalho (`notas_referenciadas`). Nunca os dois (SEFAZ rejeita) — ver focus-nfe-api.md.
 *
 * Entradas: `dev` (Devolucao com `itens.produto`), `pedido` (a BN#), `cliente` (com
 * `fiscal`), `notaBonif` (NotaFiscalApp tipo BONIFICACAO AUTORIZADA — é dela que saem a
 * chave, o nº/série/data e os itens/nItem, via `payloadEnviado`), `usarRefItem` (bool).
 * Devolve { nota, refItem: { usado, fonte, casamento: [{ produtoId, codigo, nItemOrigem }] } }.
 * Erros são amigáveis (a tela mostra `e.message`); os de referência por item levam
 * `err.codigo = 'REF_ITEM'` para o emissor gravar o motivo na NotaFiscalApp antes de subir.
 */
async function montarNotaDevolucaoBonificacao({ dev, pedido, cliente, notaBonif, usarRefItem, regimeForcado = null }) {
    const cfg = await getConfig();
    // Regime normal (a partir de 01/01/2027): FALHA FECHADA até a contabilidade definir a tributação.
    const agora = agoraBrasilia();
    const rg = await resolverRegimeNota(agora, { forcar: regimeForcado });
    if (rg.regime === 'normal') {
        const err = new Error(tributacao.msgRegimeNormal.devolucaoBonificacao());
        err.codigo = 'REGIME_NORMAL'; // o emissor grava o motivo na NotaFiscalApp (aba Devoluções mostra)
        throw err;
    }
    if (!notaBonif) throw new Error('Esta bonificação não tem NF-e autorizada — a devolução fica registrada só no estoque, sem nota fiscal.');
    const { doc, ehCPF, interestadual } = await validarCadastroFiscal(cliente);
    const destinatario = montarDestinatario(cliente, doc, ehCPF);

    // Chave da NF-e da bonificação (emitida pelo app: já vem só com os 44 caracteres, mas a
    // normalização tolerante é a mesma da venda, por segurança).
    const chaveOriginal = normalizarChaveNFeTolerante(notaBonif.chave || '');
    if (!chaveOriginal) throw new Error('NF-e da bonificação sem chave de acesso válida — não é possível referenciá-la na devolução.');
    const numeroOriginal = notaBonif.numero || null;
    const serieOriginal = notaBonif.serie ?? 1;

    const itensValidos = (dev.itens || []).filter(i => Number(i.quantidade) > 0);
    if (!itensValidos.length) throw new Error('Devolução sem itens com quantidade.');

    // ── Referência POR ITEM (mesma regra da devolução de venda) ─────────────────────
    const refItem = { usado: !!usarRefItem, fonte: null, casamento: [] };
    const nItemPorItemDev = new Map();
    if (usarRefItem) {
        // Fonte: `payloadEnviado.items` da própria nota de bonificação (banco, sem rede).
        // `permitirRede: false` de propósito: a nota de bonificação NUNCA existiu no Conta Azul,
        // então a fonte `xml-ca` não teria o que achar — e esta função é pura (a rota de
        // diagnóstico promete "não grava nada"; a busca no CA gravaria XML no volume).
        const origem = await itensDaNotaOriginal({ notaVendaApp: notaBonif, chaveOriginal, permitirRede: false });
        refItem.fonte = origem.fonte;
        if (!origem.itens.length) {
            const err = new Error(`NF-e nº ${numeroOriginal || '?'} da bonificação sem itens gravados — não é possível montar a devolução por item. Confira a nota da bonificação ou emita a devolução manualmente.`);
            err.codigo = 'REF_ITEM';
            throw err;
        }
        const rotuloNota = numeroOriginal ? `nº ${numeroOriginal}` : chaveOriginal;
        const usados = new Set(); // linhas da nota de origem já referenciadas nesta devolução
        for (const item of maioresPrimeiro(itensValidos)) {
            const detalhe = {};
            const achado = acharItemOrigem(item, origem.itens, rotuloNota, usados, detalhe);
            if (!achado) {
                const nomeProd = item.produto?.nome || item.produtoId;
                const codProd = item.produto?.codigo || item.produtoId;
                const err = new Error(detalhe.motivo === 'linhas-esgotadas'
                    ? `Produto "${nomeProd}" (código ${codProd}) aparece MENOS vezes na NF-e nº ${numeroOriginal || '?'} da bonificação do que nas linhas desta devolução — todas as linhas desse produto na nota de origem já foram apontadas por outro item devolvido. A SEFAZ exige que cada item devolvido aponte um item próprio da nota de origem, e a nota não pode apontar o mesmo item duas vezes. Junte as linhas repetidas desse produto na devolução, confira a nota original ou emita a devolução manualmente.`
                    : `Produto "${nomeProd}" (código ${codProd}) não consta na NF-e nº ${numeroOriginal || '?'} da bonificação — a SEFAZ exige que cada item devolvido aponte o item da nota de origem. Confira a nota original ou emita a devolução manualmente.`);
                err.codigo = 'REF_ITEM';
                throw err;
            }
            nItemPorItemDev.set(item.id, achado.nItem);
            refItem.casamento.push({ produtoId: item.produtoId, codigo: item.produto?.codigo || null, nItemOrigem: achado.nItem });
        }
    }

    const { ncmPorItem, avisos: avisosNcm } = resolverNcmItens(itensValidos, cfg, { estrito: false, rotulo: `devolução DEV#${dev.numero}` });
    let total = 0;
    const items = itensValidos.map((item, idx) => {
        const q = Number(item.quantidade);
        const v = Number(item.valorUnitario); // valor gravado na DevolucaoItem (= preço de tabela da BN#)
        const bruto = round2(q * v);
        total = round2(total + bruto);
        const revenda = !!item.produto?.nfeRevenda;
        return {
            numero_item: idx + 1,
            codigo_produto: item.produto?.codigo || item.produtoId,
            descricao: item.produto?.nome || 'PRODUTO',
            // Documento de origem NO ITEM (NT 2025.002 v1.51). `numero_item_dfe_referenciado`
            // é o nItem na nota da BONIFICAÇÃO — não confundir com `numero_item` acima.
            ...(usarRefItem ? {
                chave_acesso_dfe_referenciado: chaveOriginal,
                numero_item_dfe_referenciado: String(nItemPorItemDev.get(item.id)),
            } : {}),
            // 1949/2949: entrada por devolução de bonificação (espelho de 5910/6910). Sem par
            // revenda/produção — `nfeRevenda` só decide o CEST, como na remessa.
            cfop: interestadual ? '2949' : '1949',
            codigo_ncm: ncmPorItem.get(item),
            ...(revenda && item.produto?.nfeCest ? { cest: item.produto.nfeCest } : {}),
            unidade_comercial: item.produto?.unidade || 'PT',
            unidade_tributavel: item.produto?.unidade || 'PT',
            quantidade_comercial: q,
            quantidade_tributavel: q,
            valor_unitario_comercial: v,
            valor_unitario_tributavel: v,
            valor_bruto: bruto,
            inclui_no_total: 1,
            icms_origem: 0,
            // IPI omitido de propósito (idem venda/bonificação)
            pis_situacao_tributaria: '99',
            cofins_situacao_tributaria: '99',
            icms_situacao_tributaria: '102', // sem crédito — CNPJ e CPF, SEM icms_*_credito_simples
        };
    });

    // CFOP com que a mercadoria SAIU (5910 dentro de SC / 6910 outra UF) — lido do payload
    // da própria nota de bonificação; se faltar, deduzido pela UF do cliente.
    const cfopRemessa = String(notaBonif.payloadEnviado?.items?.[0]?.cfop || (interestadual ? '6910' : '5910'));
    const dataOrig = notaBonif.criadoEm || pedido.dataVenda;
    const dataOrigBR = dataOrig ? new Date(dataOrig).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : null;
    // Fantasia e identificação (BN#/DEV#) em linhas próprias; o resto do documento depois; textos legais embaixo.
    const proprias = [
        linhaNomeFantasia(cliente, ehCPF),
        `Bonificação BN#${pedido.numero} - Devolução DEV#${dev.numero}`,
        `DEVOLUCAO DE MERCADORIA RECEBIDA EM BONIFICACAO (REMESSA CFOP ${cfopRemessa}) - REFERENTE A NF-e N ${serieOriginal}-${numeroOriginal || ''}${dataOrigBR ? ` DE ${dataOrigBR}` : ''}`.trim(),
        'SEM COBRANCA E SEM EFEITO FINANCEIRO - MERCADORIA HAVIA SIDO REMETIDA SEM ONUS AO DESTINATARIO.',
    ];
    const legais = [...cfg.textosLegais];
    // ⚠️ NUNCA acrescentar a frase "PERMITE O APROVEITAMENTO DO CREDITO DE ICMS…" (CSOSN 101).

    const nota = {
        natureza_operacao: 'Devolucao de mercadoria remetida a titulo de bonificacao',
        data_emissao: agora,
        data_entrada_saida: agora,
        tipo_documento: 0, // ENTRADA
        finalidade_emissao: 4, // devolução
        local_destino: interestadual ? 2 : 1,
        consumidor_final: ehCPF ? 1 : 0,
        presenca_comprador: 1,
        ...EMITENTE,
        ...destinatario,
        ...montarEnderecoDestinatario(cliente),
        modalidade_frete: 0,
        valor_frete: 0,
        valor_seguro: 0,
        valor_desconto: 0,
        valor_outras_despesas: 0,
        valor_produtos: total,
        valor_total: total,
        // Sem pagamento — e SEM numero_fatura/duplicatas (não há cobrança em bonificação).
        formas_pagamento: [{ forma_pagamento: '90', valor_pagamento: 0 }],
        // REFERÊNCIA DA ORIGEM: ou POR ITEM (usarRefItem) ou no CABEÇALHO — NUNCA os dois.
        // PROVA (homologação Focus, 17/11/2026): a SEFAZ REJEITA a nota com as duas referências
        // ("Rejeicao: NF-e com referenciamento de documento a nivel de nota e a nivel de item").
        // Autoriza só por item ou só no cabeçalho (NT 2025.002 v1.53).
        ...(usarRefItem ? {} : { notas_referenciadas: [{ chave_nfe: chaveOriginal }] }),
        informacoes_adicionais_contribuinte: montarInfoComplementar({ proprias, legais }),
        items,
    };
    return { nota, refItem, avisosNcm };
}

const MAPA_STATUS = {
    autorizado: 'AUTORIZADO',
    processando_autorizacao: 'PROCESSANDO',
    erro_autorizacao: 'ERRO',
    cancelado: 'CANCELADO',
    denegado: 'DENEGADO',
};

// Nota AUTORIZADA em PRODUÇÃO → pedido vira FATURADO na tela de pedidos (o app é o
// emissor agora; antes quem marcava era o retorno do Conta Azul). Homologação não marca.
// Só nota de VENDA fatura — devolução não mexe no status do pedido.
async function marcarPedidoFaturado(nota) {
    if (nota.status !== 'AUTORIZADO' || nota.ambiente !== 'producao') return;
    if (nota.tipo && nota.tipo !== 'VENDA') return;
    try {
        // `updateMany` com `bonificacao: false` no WHERE (09/2026): a NF-e de bonificação
        // NÃO pode mexer no situacaoCA da BN#. Quem manda no status da bonificação é
        // aprovar/reverter (aprovarBonificacao já grava FATURADO; reverter volta a null) —
        // se a nota também mexesse, reverter uma bonificação já com nota deixaria o
        // status "consertado" de volta para FATURADO na reconciliação seguinte.
        await prisma.pedido.updateMany({
            where: { id: nota.pedidoId, bonificacao: false },
            data: { situacaoCA: 'FATURADO', nfeConsultadoEm: new Date() },
        });
    } catch (e) {
        console.error('[FocusNFe] Falha ao marcar pedido faturado:', e.message);
    }
    // Agenda Google Produção: ao faturar o pedido pode entrar no quadro Delivery (best-effort; sem DeliveryStatus
    // ainda, ele entra pelo backfill da próxima listagem do quadro)
    try {
        const gcal = require('./googleCalendarService');
        gcal.disparar(gcal.sincronizarPedidoDelivery, nota.pedidoId);
    } catch (gErr) { console.error('[FocusNFe] agenda Produção:', gErr.message); }
}

/**
 * Canhoto da nota (módulo Canhoto da NF — 08/2026): toda NF-e autorizada em produção
 * nasce esperando o papel assinado voltar.
 *
 * ⚠️ BEST-EFFORT E NUNCA LANÇA. A emissão de NF-e roda em produção o dia inteiro e não
 * pode quebrar por causa de um controle acessório. Fica FORA de qualquer `$transaction`,
 * é chamado sempre DEPOIS de `marcarPedidoFaturado`, e qualquer erro só vira log — o
 * registro é recuperado depois pelo backfill/auto-cura da aba Canhotos.
 * `require` preguiçoso de propósito (evita ciclo de import).
 */
async function registrarCanhoto(nota) {
    try {
        await require('./canhotoService').registrarDeNotaApp(nota);
    } catch (e) {
        console.error('[Canhoto] Falha ao registrar canhoto da nota (emissão não afetada):', e.message);
    }
}

/**
 * Guarda no servidor o XML (e o DANFE oficial da Focus, em cache) da nota logo que ela fica AUTORIZADA, sem esperar
 * alguém abrir a nota. Motivo: a impressão em lote usa o PDF da Focus e, se a Focus estiver fora, o gerador próprio —
 * que PRECISA do XML; sem isto, nota recém-emitida que ninguém abriu não imprime durante uma queda da Focus.
 *
 * ⚠️ BEST-EFFORT, NUNCA LANÇA e NUNCA é aguardado pelo chamador (dispare sem `await`): roda DEPOIS do status já gravado,
 * fora de qualquer `$transaction`, e falha só vira log — não muda o status da nota nem atrasa emissão/devolução/faturamento.
 * Idempotente (arquivo já guardado → não baixa de novo). Vale para venda, devolução e bonificação, qualquer regime.
 * Notas serializadas numa fila (sem rajada de downloads) e sem duplicar o trabalho da mesma chave em andamento.
 * Devolve uma Promise que nunca rejeita (os testes a aguardam). Arquivos: `uploads/xml-nfe` e `uploads/cache-fiscal`
 * (mesmas pastas e funções que a impressão já usa).
 */
const _guardando = new Set();
let _filaGuardar = Promise.resolve();
function guardarArquivosFiscais(nota) {
    try {
        if (!nota || nota.status !== 'AUTORIZADO') return Promise.resolve(); // cancelada/erro/processando: nada a guardar
        const chave = String(nota.chave || '').replace(/\D/g, '');
        if (chave.length !== 44 || _guardando.has(chave)) return Promise.resolve();
        if (nota.ambiente && nota.ambiente !== focusNfe.ambiente()) return Promise.resolve(); // a Focus deste ambiente não a conhece
        _guardando.add(chave);
        const trabalho = async () => {
            try {
                await require('./xmlNfeService').guardarXmlNotaApp(nota);
            } catch (e) {
                console.warn(`[FocusNFe] XML da nota ${nota.ref} não guardado agora (status intacto; guarda quando alguém abrir/imprimir):`, e.message);
            }
            try {
                // danfeOficialFocus nunca lança, só baixa se não houver cache e grava `danfe-focus-<chave>.pdf` (nunca nota cancelada)
                await require('./danfePdfService').danfeOficialFocus({ nota, chave });
            } catch (e) {
                console.warn(`[FocusNFe] DANFE da nota ${nota.ref} não guardado agora:`, e.message);
            }
        };
        const p = _filaGuardar.then(trabalho).catch(() => {}).finally(() => _guardando.delete(chave));
        _filaGuardar = p;
        return p;
    } catch (e) {
        console.warn('[FocusNFe] guardarArquivosFiscais:', e.message);
        return Promise.resolve();
    }
}

function aplicarRetornoFocus(dadosFocus) {
    return {
        status: MAPA_STATUS[dadosFocus.status] || 'PROCESSANDO',
        numero: dadosFocus.numero ? parseInt(dadosFocus.numero, 10) : undefined,
        serie: dadosFocus.serie ? parseInt(dadosFocus.serie, 10) : undefined,
        // webhook manda a chave com prefixo "NFe..." — guardar só os 44 dígitos
        chave: (dadosFocus.chave_nfe || dadosFocus.chave || '').replace(/\D/g, '') || undefined,
        mensagemSefaz: dadosFocus.mensagem_sefaz || undefined,
        caminhoXml: dadosFocus.caminho_xml_nota_fiscal || undefined,
        caminhoDanfe: dadosFocus.caminho_danfe || undefined,
    };
}

/**
 * Emite (ou reemite após rejeição) a NF-e de venda de um pedido.
 * ref por ambiente ('nf-h-...' / 'nf-p-...') para o teste de homologação nunca
 * prender a ref que a produção vai usar.
 */
async function emitirVenda(pedidoId, opts = {}) {
    assertNaoAgente('NFE'); // agente de IA nunca dispara isto (utils/agenteContexto.js)
    const pedido = await prisma.pedido.findUnique({
        where: { id: pedidoId },
        include: { cliente: { include: { fiscal: true } }, itens: { include: { produto: true } } },
    });
    if (!pedido) throw new Error('Pedido não encontrado.');
    if (pedido.cancelado) throw new Error('Pedido cancelado — não é possível emitir NF-e.');
    if (pedido.statusEnvio === 'EXCLUIDO' || ['CANCELADO', 'EXCLUIDO'].includes(pedido.situacaoCA)) {
        throw new Error('Pedido cancelado/excluído (faturamento antigo) — não é possível emitir NF-e.');
    }
    if (pedido.especial) throw new Error('Pedido especial não gera nota fiscal.');
    // Devolvido por inteiro sem ter sido entregue (nem pelo motorista, nem marcado Entregue no
    // Delivery): não há venda para documentar. Devolução de pedido ENTREGUE não entra aqui — lá
    // a nota de venda pode ser emitida para referenciar a de devolução.
    if (await require('./devolucaoElegibilidadeService').devolvidoSemTerSidoEntregue(pedido)) {
        throw new Error('Este pedido foi devolvido por inteiro — não há venda para emitir nota fiscal.');
    }
    // Bonificação COM NOTA (09/2026): só emite a BN# que quem criou marcou "com nota"
    // E que já foi aprovada (a aprovação é o que baixa o estoque da bonificação).
    if (pedido.bonificacao) {
        if (!pedido.nfBonificacao) throw new Error('Esta bonificação foi registrada como "sem nota" — mude a escolha na aba Bonificações antes de emitir.');
        if (pedido.statusEnvio !== 'RECEBIDO') throw new Error('Bonificação ainda não aprovada — aprove a bonificação antes de emitir a nota.');
    }
    if (!pedido.numero) throw new Error('Pedido ainda sem número de venda.');
    if (pedido.nfeChave) throw new Error(`Este pedido já tem NF-e antiga emitida (nº ${pedido.nfeNumero || '—'}).`);

    // Cadastro a corrigir (11/2026): a NF-e de VENDA não sai com CPF sem sobrenome (chave ligada; fail-open).
    // SÓ a venda — emitirDevolucao NÃO tem esta trava (devolução/NF de devolução nunca bloqueiam). Roda antes
    // de qualquer escrita em NotaFiscalApp e antes de qualquer chamada à Focus.
    await require('./clienteNomeCadastroService').exigirCadastroOk(pedido.clienteId, { acao: 'emitir NF-e de venda' });

    // Pedido da era Conta Azul (anterior a hoje) sem chave em cache: conferir no CA antes de
    // emitir — o app só guardava a chave quando alguém imprimia a DANFE, então "sem nota" aqui
    // pode ser nota que o CA emitiu e nós não sabemos. Fecha o risco de nota em DOBRO enquanto
    // o backup dos XMLs não termina de vincular tudo.
    const ontem = new Date(Date.now() - 24 * 3600 * 1000);
    if (pedido.idVendaContaAzul && pedido.dataVenda < ontem) {
        try {
            const pedidoController = require('../controllers/pedidoController');
            const notaCA = await pedidoController._localizarNotaFiscal(pedido);
            if (notaCA?.chave_acesso) {
                throw new Error(`Este pedido já tem NF-e antiga emitida (nº ${notaCA.numero_nota || '—'}) — encontrada agora na conferência.`);
            }
        } catch (e) {
            if (!e.statusCode || (e.statusCode !== 404 && e.statusCode !== 400)) throw e;
            // 404 = CA confirma que não há nota → pode emitir; 400 = sem venda no CA → pode emitir
        }
    }

    const ambiente = focusNfe.ambiente();
    const ref = `nf-${ambiente === 'producao' ? 'p' : 'h'}-${pedido.id}`;

    const existente = await prisma.notaFiscalApp.findUnique({ where: { ref } });
    if (existente && ['AUTORIZADO', 'PROCESSANDO'].includes(existente.status)) {
        throw new Error(`Nota deste pedido já está "${existente.status}" — não é preciso emitir de novo.`);
    }

    // Mesma ref (`nf-<p|h>-<pedidoId>`) para venda e bonificação — DANFE, canhoto, ZIP de
    // XMLs e a coluna da fila dependem dela. O que muda é o montador e o `tipo`.
    const tipoNota = pedido.bonificacao ? 'BONIFICACAO' : 'VENDA';
    const nota = pedido.bonificacao ? await montarNotaBonificacao(pedido, opts) : await montarNotaVenda(pedido, opts);
    const registro = existente
        ? await prisma.notaFiscalApp.update({ where: { ref }, data: { tipo: tipoNota, status: 'PROCESSANDO', mensagemSefaz: null, payloadEnviado: nota } })
        : await prisma.notaFiscalApp.create({ data: { ref, ambiente, tipo: tipoNota, pedidoId: pedido.id, payloadEnviado: nota } });

    const { httpStatus, data } = await focusNfe.emitir(ref, nota);
    if (httpStatus >= 400) {
        // 422 de validação da Focus (não chegou na SEFAZ) — guardar o motivo e devolver amigável
        const msg = data?.mensagem || data?.erros?.map?.(e => e.mensagem).join('; ') || JSON.stringify(data).slice(0, 300);
        await prisma.notaFiscalApp.update({ where: { ref }, data: { status: 'ERRO', mensagemSefaz: `Validação Focus: ${msg}` } });
        throw new Error(`Nota recusada na validação: ${msg}`);
    }
    const atualizada = await prisma.notaFiscalApp.update({ where: { ref }, data: aplicarRetornoFocus(data) });
    await marcarPedidoFaturado(atualizada);
    await registrarCanhoto(atualizada); // best-effort — nunca lança
    guardarArquivosFiscais(atualizada); // sem await: XML + DANFE oficial guardados em segundo plano (best-effort)
    if (nota.avisosNcm?.length) atualizada.avisosNcm = nota.avisosNcm; // campo extra (só aviso; nada quebra)
    return atualizada;
}

/** Consome eventos do webhook ainda não processados, atualizando as notas correspondentes. */
async function sincronizarEventos() {
    const eventos = await prisma.focusNfeEvento.findMany({ where: { processado: false }, orderBy: { id: 'asc' }, take: 100 });
    for (const ev of eventos) {
        try {
            if (ev.ref) {
                const nota = await prisma.notaFiscalApp.findUnique({ where: { ref: ev.ref } });
                if (nota) {
                    const payload = typeof ev.payload === 'object' ? ev.payload : {};
                    const atualizada = await prisma.notaFiscalApp.update({ where: { ref: ev.ref }, data: aplicarRetornoFocus({ ...payload, status: ev.status || payload.status }) });
                    await marcarPedidoFaturado(atualizada);
                    await registrarCanhoto(atualizada); // best-effort — nunca lança
                    guardarArquivosFiscais(atualizada); // sem await: XML + DANFE oficial guardados em segundo plano (best-effort)
                }
            }
            await prisma.focusNfeEvento.update({ where: { id: ev.id }, data: { processado: true } });
        } catch (e) {
            console.error(`[FocusNFe] Falha ao processar evento ${ev.id}:`, e.message);
        }
    }
    // Reconciliação (auto-cura): nota de PRODUÇÃO autorizada cujo pedido não está FATURADO
    // (ex.: evento consumido por réplica com código antigo durante um deploy) — corrige aqui.
    // `not` do Prisma exclui null — por isso o OR explícito.
    try {
        // higiene: chaves gravadas com o prefixo "NFe" (webhooks antigos) → só dígitos
        const comPrefixo = await prisma.notaFiscalApp.findMany({ where: { chave: { startsWith: 'NFe' } } });
        for (const n of comPrefixo) {
            await prisma.notaFiscalApp.update({ where: { id: n.id }, data: { chave: n.chave.replace(/\D/g, '') } });
        }
        const desalinhadas = await prisma.notaFiscalApp.findMany({
            where: {
                status: 'AUTORIZADO',
                ambiente: 'producao',
                // `bonificacao: false`: a nota de bonificação nunca fatura o pedido (ver
                // `marcarPedidoFaturado`). Sem este filtro, TODA bonificação com nota
                // apareceria aqui como "desalinhada" e a auto-cura tentaria consertá-la
                // a cada 5 minutos, para sempre.
                pedido: { bonificacao: false, OR: [{ situacaoCA: null }, { situacaoCA: { not: 'FATURADO' } }] },
            },
        });
        for (const n of desalinhadas) {
            await marcarPedidoFaturado(n);
            await registrarCanhoto(n); // best-effort — nunca lança
            guardarArquivosFiscais(n); // sem await: XML + DANFE oficial guardados em segundo plano (best-effort)
        }
    } catch (e) {
        console.error('[FocusNFe] Falha na reconciliação de faturados:', e.message);
    }
    return eventos.length;
}

/** Consulta a Focus e atualiza o registro (fallback quando o webhook não chegou). */
async function consultarAtualizar(notaId) {
    const nota = await prisma.notaFiscalApp.findUnique({ where: { id: notaId } });
    if (!nota) throw new Error('Nota não encontrada.');
    const { httpStatus, data } = await focusNfe.consultar(nota.ref);
    if (httpStatus === 404) return nota; // ainda não conhecida na Focus
    const atualizada = await prisma.notaFiscalApp.update({ where: { id: nota.id }, data: aplicarRetornoFocus(data) });
    await marcarPedidoFaturado(atualizada);
    await registrarCanhoto(atualizada); // best-effort — nunca lança (caminho do `consultarPresas`)
    guardarArquivosFiscais(atualizada); // sem await: XML + DANFE oficial guardados em segundo plano (best-effort)
    return atualizada;
}

/**
 * Fallback de consulta ativa: notas presas em PROCESSANDO há mais de `minutos`.
 *
 * O webhook da Focus é a via normal, mas ele pode se perder — a Focus tenta
 * 1min → 30min → 1h → 3h → 24h e depois DESISTE daquele evento. Sem isto, uma
 * nota já autorizada na SEFAZ ficava "Processando" na tela até alguém clicar
 * "Atualizar" na mão (e o pedido não virava FATURADO).
 *
 * Só LÊ da Focus (`GET /v2/nfe/REF`) e grava o retorno — nunca reemite, então
 * não há risco de nota em dobro. Isolada por nota: uma falha não para as outras.
 */
async function consultarPresas({ minutos = 3, maxNotas = 20, diasMax = 7 } = {}) {
    const agora = Date.now();
    const presas = await prisma.notaFiscalApp.findMany({
        where: {
            status: 'PROCESSANDO',
            criadoEm: {
                lte: new Date(agora - minutos * 60 * 1000),
                gte: new Date(agora - diasMax * 24 * 3600 * 1000),
            },
        },
        orderBy: { criadoEm: 'asc' },
        take: maxNotas,
        select: { id: true, ref: true },
    });
    let resolvidas = 0;
    const erros = [];
    for (const n of presas) {
        try {
            const atualizada = await consultarAtualizar(n.id);
            if (atualizada.status !== 'PROCESSANDO') {
                resolvidas++;
                console.log(`[FocusNFe] Nota ${n.ref} destravada pela consulta ativa: ${atualizada.status}${atualizada.numero ? ` (nº ${atualizada.numero})` : ''}.`);
            }
        } catch (e) {
            erros.push(`${n.ref}: ${e.message}`);
        }
    }
    return { consultadas: presas.length, resolvidas, erros };
}

// ─────────────────────────────────────────────────────────────────────────────
// REFERÊNCIA DA NOTA DE ORIGEM **POR ITEM** na NF-e de devolução
// NT 2025.002 v1.51, regras VC02-14 / VC03-20: nota com finalidade_emissao = 4
// (devolução) precisa apontar, DENTRO DE CADA ITEM, o documento de origem
// (DFeReferenciado/chaveAcesso) e o número daquele item na nota ORIGINAL (nItem).
// Sem isso a SEFAZ rejeita com 321. Homologação já valida desde 01/09/2026;
// PRODUÇÃO passa a exigir em 05/10/2026.
// Campos correspondentes na API da Focus, dentro de cada objeto de `items`:
//   chave_acesso_dfe_referenciado (chaveAcesso, 44)  |  numero_item_dfe_referenciado (nItem, 3)
// ⚠️ `numero_item_dfe_referenciado` NÃO é `numero_item` (esse é o índice do item na
//    nota que estamos emitindo agora).
// ─────────────────────────────────────────────────────────────────────────────

const DATA_OBRIGATORIA_REF_ITEM = '2026-10-05'; // produção passa a exigir nesta data

/**
 * O interruptor da referência por item.
 * Chave `nfe_devolucao_ref_item` em `app_configs`: 'auto' (padrão) | 'sempre' | 'nunca'.
 *  - auto   → ligado em homologação (que já valida) OU quando a data de Brasília ≥ 05/10/2026
 *  - sempre / nunca → força, para o dono virar a chave sem precisar de deploy
 * ⚠️ Chave SEPARADA de propósito, NUNCA dentro de `focus_nfe_config`: o
 * `PUT /api/config-notas/emissao` (backend/routes/configNotas.js) reescreve aquele
 * objeto inteiro com só três campos — qualquer campo extra ali seria apagado em
 * silêncio na primeira vez que alguém salvasse a tela de Configurações.
 */
async function refItemLigada() {
    let modo = 'auto';
    try {
        const reg = await prisma.appConfig.findUnique({ where: { key: 'nfe_devolucao_ref_item' } });
        // aceita tanto o valor solto ("auto") quanto { modo: "auto" }
        const bruto = (reg && reg.value && typeof reg.value === 'object' && !Array.isArray(reg.value))
            ? reg.value.modo
            : reg?.value;
        const s = String(bruto ?? '').trim().toLowerCase();
        if (['auto', 'sempre', 'nunca'].includes(s)) modo = s;
    } catch (e) {
        console.error('[NFDevolucao] falha ao ler nfe_devolucao_ref_item (assumindo auto):', e.message);
    }
    if (modo === 'sempre') return true;
    if (modo === 'nunca') return false;
    if (focusNfe.ambiente() === 'homologacao') return true;
    const hojeBR = new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
    return hojeBR >= DATA_OBRIGATORIA_REF_ITEM;
}

/**
 * Itens da NF-e ORIGINAL da venda, com o nItem de cada um.
 * Cascata — a primeira fonte que responder ganha:
 *   1. `payloadEnviado.items` da NotaFiscalApp da venda ('payload') — PRIMÁRIA.
 *      É banco, síncrono, sem rede, e existe para toda nota emitida pelo app.
 *      Esta função roda dentro do clique que registra a devolução no Caixa: trocar
 *      leitura de banco por download meteria uma falha de rede num caminho que hoje
 *      não tem nenhuma.
 *   2. XML já gravado no volume local ('xml-local') — também sem rede.
 *   3. XML do Conta Azul ('xml-ca') — chama a API do CA (rede/token) E GRAVA o XML no
 *      volume; por isso vai dentro de try/catch, só como último recurso (nota antiga do
 *      CA), e pode ser DESLIGADA com `permitirRede: false`.
 * `permitirRede: false` faz a função parar nas duas fontes locais e devolver
 * `redeNecessaria: true` quando só o CA resolveria — é o que a simulação em massa usa
 * para não martelar a API do Conta Azul com centenas de chamadas seguidas.
 * Devolve { fonte, itens: [{ nItem, codigo, descricao, quantidade }], redeNecessaria };
 * itens vazio quando nenhuma fonte resolveu (o chamador decide o que fazer).
 */
async function itensDaNotaOriginal({ notaVendaApp, chaveOriginal, permitirRede = true }) {
    // 1) payload da própria nota emitida pelo app
    const itensPayload = notaVendaApp?.payloadEnviado?.items;
    if (Array.isArray(itensPayload) && itensPayload.length) {
        return {
            fonte: 'payload',
            itens: itensPayload.map((it, idx) => ({
                nItem: Number(it?.numero_item) || (idx + 1),
                codigo: String(it?.codigo_produto ?? '').trim(),
                descricao: String(it?.descricao ?? '').trim(),
                quantidade: Number(it?.quantidade_comercial ?? it?.quantidade_tributavel ?? 0) || 0,
                valorUnitario: Number(it?.valor_unitario_comercial ?? it?.valor_unitario_tributavel ?? 0) || 0,
            })),
        };
    }

    const doXml = (xml) => {
        const { parseProcNFe } = require('./sefazDfeService');
        const nota = parseProcNFe(xml);
        if (!Array.isArray(nota?.itens) || !nota.itens.length) return null;
        return nota.itens.map((it, idx) => ({
            nItem: Number(it?.numeroItem) || (idx + 1),
            codigo: String(it?.codigoFornecedor ?? '').trim(),
            descricao: String(it?.descricao ?? '').trim(),
            quantidade: Number(it?.quantidade ?? 0) || 0,
            valorUnitario: Number(it?.valorUnitario ?? 0) || 0,
        }));
    };

    if (chaveOriginal) {
        // 2) XML local (volume) — sem rede
        try {
            const xml = require('./xmlNfeService').lerXmlLocal(chaveOriginal);
            if (xml) {
                const itens = doXml(xml);
                if (itens) return { fonte: 'xml-local', itens };
            }
        } catch (e) {
            console.error('[NFDevolucao] XML local ilegível:', e.message);
        }
        // 3) XML do Conta Azul — REDE (e grava o XML no volume). Último recurso, nunca
        // pode explodir aqui. Desligada quando o chamador pede `permitirRede: false`.
        if (!permitirRede) return { fonte: null, itens: [], redeNecessaria: true };
        try {
            const xml = await require('./xmlNfeService').obterXmlNotaCA(chaveOriginal);
            if (xml) {
                const itens = doXml(xml);
                if (itens) return { fonte: 'xml-ca', itens };
            }
        } catch (e) {
            console.error('[NFDevolucao] XML do CA indisponível:', e.message);
        }
    }

    return { fonte: null, itens: [], redeNecessaria: false };
}

const _semAcento = (s) => String(s ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase().replace(/\s+/g, ' ').trim();
// zeros à esquerda: o cProd do XML preserva ("0012"), o cadastro pode não ("12")
const _semZeros = (s) => String(s ?? '').trim().replace(/^0+/, '');

/**
 * Casa um item DEVOLVIDO com o item correspondente da nota de origem.
 * SEMPRE compara como STRING — `Number()` perderia o zero à esquerda do código.
 * Ordem: código exato → código exato contra o UUID do produto (cobre produto que não
 * tinha `codigo` na época: `montarNotaVenda` usa `item.produto?.codigo || item.produtoId`)
 * → código ignorando zeros à esquerda → descrição normalizada.
 *
 * `usados` (Set de nItem, criado pelo chamador e compartilhado entre os itens da MESMA
 * devolução) marca a linha escolhida como CONSUMIDA: duas linhas devolvidas do mesmo
 * produto apontam linhas DIFERENTES da nota de origem, em vez de repetirem o mesmo nItem.
 * Entre as linhas ainda livres, ficam primeiro as de MESMO VALOR UNITÁRIO do item devolvido
 * (o mesmo produto pode ter sido vendido em duas linhas com preços diferentes); dentre elas,
 * a primeira cuja quantidade comporte a devolvida; se nenhuma comportar, a primeira. O
 * chamador processa as maiores quantidades antes (ver `maioresPrimeiro`). Se TODAS as linhas candidatas já foram
 * consumidas (a devolução tem mais linhas daquele produto do que a nota original),
 * devolve `null` — FALHA FECHADA: cai no mesmo caminho de erro do "não consta na NF-e",
 * a nota não sai e a devolução continua registrada. NÃO se reaproveita o nItem: não se
 * sabe como a SEFAZ trata duas linhas apontando o mesmo item de origem — se rejeitar,
 * reaproveitar não ganharia nada (só uma mensagem pior); se aceitar, o app teria
 * autorizado documento fiscal errado (duas devoluções creditando a mesma linha,
 * possivelmente mais quantidade do que aquele item tinha), e desfazer isso é
 * cancelamento em 24h ou carta de correção, que não corrige valor. Sem `usados`, o
 * comportamento é o de antes (sem consumo).
 *
 * `saida` (opcional, objeto) recebe `motivo: 'linhas-esgotadas'` nesse caso, para o
 * chamador escrever uma mensagem específica em vez do genérico "não consta na nota".
 *
 * A devolução grava UMA linha por linha do pedido (`devolucaoService.montarItensDevolvidos`),
 * então produto repetido em duas linhas chega aqui como dois itens.
 */
// A linha grande escolhe o item da nota antes que uma pequena ocupe o lugar dela
const maioresPrimeiro = (itens) => [...itens].sort((a, b) => Number(b.quantidade) - Number(a.quantidade));

function acharItemOrigem(itemDev, itensOrigem, rotuloNota, usados, saida) {
    if (!Array.isArray(itensOrigem) || !itensOrigem.length) return null;
    const jaUsados = usados instanceof Set ? usados : new Set();
    const cod = String(itemDev?.produto?.codigo ?? '').trim();
    const uuid = String(itemDev?.produtoId ?? '').trim();
    const nome = _semAcento(itemDev?.produto?.nome);
    const qtdDev = Number(itemDev?.quantidade) || 0;
    let jaAvisouEsgotado = false; // as 4 tentativas caem nas MESMAS linhas: 1 aviso basta

    const escolher = (cands) => {
        if (!cands.length) return null;
        const livres = cands.filter(c => !jaUsados.has(c.nItem));
        if (!livres.length) {
            // Todas as linhas desse produto na nota de origem já foram apontadas por outra
            // linha desta devolução. Recusa (ver cabeçalho): documento fiscal com incerteza
            // declarada falha fechado.
            if (!jaAvisouEsgotado) {
                jaAvisouEsgotado = true;
                console.warn(`[NFDevolucao] produto ${cod || uuid}: a NF ${rotuloNota || '?'} tem ${cands.length} linha(s) desse produto e todas já foram referenciadas nesta devolução — emissão recusada (não se reaproveita nItem)`);
            }
            if (saida && typeof saida === 'object') saida.motivo = 'linhas-esgotadas';
            return null;
        }
        const preco = Number(itemDev?.valorUnitario);
        const mesmoPreco = livres.filter(c => Math.abs(Number(c.valorUnitario) - preco) < 0.005);
        const pool = mesmoPreco.length ? mesmoPreco : livres;
        const alvo = (pool.length > 1 ? pool.find(c => Number(c.quantidade) >= qtdDev) : null) || pool[0];
        if (cands.length > 1) {
            console.warn(`[NFDevolucao] produto ${cod || uuid} com ${cands.length} linhas na NF ${rotuloNota || '?'} — referenciado o item ${alvo.nItem}`);
        }
        jaUsados.add(alvo.nItem);
        return alvo;
    };

    let achado = null;
    if (cod) achado = escolher(itensOrigem.filter(c => String(c.codigo).trim() === cod));
    if (!achado && uuid) achado = escolher(itensOrigem.filter(c => String(c.codigo).trim() === uuid));
    if (!achado && _semZeros(cod)) achado = escolher(itensOrigem.filter(c => _semZeros(c.codigo) === _semZeros(cod)));
    if (!achado && nome) achado = escolher(itensOrigem.filter(c => _semAcento(c.descricao) === nome));
    return achado;
}

/**
 * Grava o motivo da recusa na NotaFiscalApp da devolução ANTES de lançar o erro.
 * `ListaDevolucoes.jsx` já mostra "✕ Rejeitada: {mensagemSefaz}" e troca o botão para
 * "Emitir novamente" — sem isso o motivo viveria só no toast, que some.
 * Status ERRO NÃO afeta a idempotência (a trava só barra AUTORIZADO/PROCESSANDO) nem a
 * rotina `contabilidade-emitir-devolucoes-pendentes`.
 */
async function registrarErroNotaDevolucao({ ref, ambiente, pedidoId, mensagem }) {
    try {
        const msg = String(mensagem || '').slice(0, 900);
        await prisma.notaFiscalApp.upsert({
            where: { ref },
            update: { status: 'ERRO', mensagemSefaz: msg },
            create: { ref, ambiente, tipo: 'DEVOLUCAO', pedidoId, status: 'ERRO', mensagemSefaz: msg },
        });
    } catch (e) {
        console.error('[NFDevolucao] falha ao registrar o motivo da recusa:', e.message);
    }
}

/**
 * Emite a NF-e de DEVOLUÇÃO de BONIFICAÇÃO (09/2026). Chamada SÓ por `emitirDevolucao`,
 * pelo despacho `dev.pedidoOriginal.bonificacao` — a rota, o Caixa, a aba Devoluções, o
 * canhoto e o ZIP continuam falando só com `emitirDevolucao` e com a ref `nfd-<amb>-<devId>`.
 * `dev` já vem carregado com `itens.produto`, `cliente.fiscal` e `pedidoOriginal`.
 *
 * Travas, nesta ordem (as duas primeiras espelham a devolução de venda):
 *   1. pedido especial → recusa (mensagem de sempre);
 *   2. `notaDevolucaoCA` → recusa (já tem nota do CA);
 *   3. BN# SEM NF-e de bonificação AUTORIZADA no ambiente atual → recusa SEM gravar
 *      motivo (não há o que reemitir: a devolução fica só no estoque, como sempre foi);
 *   4. idempotência pela ref (AUTORIZADO/PROCESSANDO recusa — mesma mensagem da venda);
 *   5. sem itens com quantidade → recusa;
 *   6. referência por item não resolve → grava o motivo (`registrarErroNotaDevolucao`) e sobe.
 * NÃO chama `marcarPedidoFaturado` (a BN# não fatura, e a devolução dela não mexe em
 * status nenhum). Sem `$transaction` — o arquivo não tem nenhuma.
 */
async function emitirDevolucaoBonificacao(dev, opts = {}) {
    assertNaoAgente('NFE'); // agente de IA nunca dispara isto (utils/agenteContexto.js)
    const pedido = dev.pedidoOriginal;
    if (!pedido) throw new Error('Devolução sem pedido de origem.');
    if (pedido.especial) throw new Error('Devolução de pedido especial não gera nota fiscal (pedido sem nota).');
    if (dev.notaDevolucaoCA) {
        throw new Error(`Esta devolução já tem NF de devolução antiga (nº ${dev.notaDevolucaoCA}).`);
    }

    // NF-e da BONIFICAÇÃO (tipo BONIFICACAO, AUTORIZADO, ambiente atual) — obrigatória
    // como referência. Nota em PROCESSANDO/ERRO/CANCELADO conta como "sem nota".
    const notaBonif = await notaBonificacaoAutorizada(pedido.id);
    if (!notaBonif) {
        throw new Error('Esta bonificação não tem NF-e autorizada — a devolução fica registrada só no estoque, sem nota fiscal.');
    }

    const ambiente = focusNfe.ambiente();
    const ref = `nfd-${ambiente === 'producao' ? 'p' : 'h'}-${dev.id}`;
    const existente = await prisma.notaFiscalApp.findUnique({ where: { ref } });
    if (existente && ['AUTORIZADO', 'PROCESSANDO'].includes(existente.status)) {
        throw new Error(`Nota de devolução deste registro já está "${existente.status}".`);
    }

    const itensValidos = (dev.itens || []).filter(i => Number(i.quantidade) > 0);
    if (!itensValidos.length) throw new Error('Devolução sem itens com quantidade.');

    const usarRefItem = await refItemLigada();
    let montada;
    try {
        montada = await montarNotaDevolucaoBonificacao({ dev, pedido, cliente: dev.cliente, notaBonif, usarRefItem, regimeForcado: opts.regimeForcado || null });
    } catch (err) {
        // Só o erro de referência por item deixa motivo gravado (a aba Devoluções mostra
        // "Rejeitada: …" e oferece "Emitir novamente"). Cadastro incompleto etc. sobem
        // sem registro, exatamente como na devolução de venda.
        if (err && (err.codigo === 'REF_ITEM' || err.codigo === 'REGIME_NORMAL' || err.codigo === 'IE_CNPJ')) {
            await registrarErroNotaDevolucao({ ref, ambiente, pedidoId: pedido.id, mensagem: err.message });
        }
        throw err;
    }
    const { nota, refItem, avisosNcm } = montada;
    if (refItem.usado) {
        console.log(`[NFDevolucao] BN#${pedido.numero} DEV#${dev.numero} ref por item: fonte=${refItem.fonte} itens=${itensValidos.length} nf=nº ${notaBonif.numero || '?'}`);
    }

    // Persistência IDÊNTICA à devolução de venda: mesma ref, mesmo tipo 'DEVOLUCAO'.
    const registro = existente
        ? await prisma.notaFiscalApp.update({ where: { ref }, data: { status: 'PROCESSANDO', mensagemSefaz: null, payloadEnviado: nota } })
        : await prisma.notaFiscalApp.create({ data: { ref, ambiente, tipo: 'DEVOLUCAO', pedidoId: pedido.id, payloadEnviado: nota } });

    const { httpStatus, data } = await focusNfe.emitir(ref, nota);
    if (httpStatus >= 400) {
        const msg = data?.mensagem || data?.erros?.map?.(e => e.mensagem).join('; ') || JSON.stringify(data).slice(0, 300);
        await prisma.notaFiscalApp.update({ where: { ref }, data: { status: 'ERRO', mensagemSefaz: `Validação Focus: ${msg}` } });
        throw new Error(`Nota de devolução recusada na validação: ${msg}`);
    }
    const atualizada = await prisma.notaFiscalApp.update({ where: { ref }, data: aplicarRetornoFocus(data) });
    // Canhoto: best-effort, nunca lança (ver comentário na devolução de venda). Como a
    // nota é de ENTRADA, `registrarDeNotaApp` a classifica como DESCONHECIDO, igual à
    // devolução de venda.
    await registrarCanhoto(atualizada);
    guardarArquivosFiscais(atualizada); // sem await: XML + DANFE oficial guardados em segundo plano (best-effort)
    if (avisosNcm?.length) atualizada.avisosNcm = avisosNcm; // campo extra (só aviso)
    return atualizada;
}

/**
 * Emite a NF-e de DEVOLUÇÃO a partir de uma Devolucao registrada no app.
 * Devolução de VENDA — perfil espelhado da nota real 84808 do CA: natOp "Devolucao de
 * venda", finalidade 4, tipo entrada (0), CFOP 1201 (produção própria) / 1202 (revenda),
 * PIS/COFINS CST 99, pagamento "90 - sem pagamento", referenciando a chave da NF-e
 * original da venda. SÓ para devolução de pedido COM nota — pedido especial não tem NF.
 * Devolução de BONIFICAÇÃO (09/2026) — despachada logo após a trava ATIVA para
 * `emitirDevolucaoBonificacao` (CFOP 1949/2949, sem efeito financeiro). Ela precisa vir
 * ANTES da trava `dev.tipo === 'ESPECIAL'`: toda devolução de BN# é gravada como
 * tipo ESPECIAL pelo ModalDevolucao (é assim que o Caixa a trata: sem cobrança). O que
 * barra a BN# sem nota é a trava própria de lá ("não tem NF-e autorizada").
 */
async function emitirDevolucao(devolucaoId, opts = {}) {
    assertNaoAgente('NFE'); // agente de IA nunca dispara isto (utils/agenteContexto.js)
    const dev = await prisma.devolucao.findUnique({
        where: { id: devolucaoId },
        include: {
            itens: { include: { produto: true } },
            cliente: { include: { fiscal: true } },
            pedidoOriginal: true,
        },
    });
    if (!dev) throw new Error('Devolução não encontrada.');
    if (dev.status !== 'ATIVA') throw new Error('Devolução revertida não gera nota fiscal.');
    // Devolução de BONIFICAÇÃO (09/2026): caminho próprio. Antes da trava ESPECIAL de propósito (ver cabeçalho).
    if (dev.pedidoOriginal?.bonificacao) return emitirDevolucaoBonificacao(dev, opts);
    if (dev.tipo === 'ESPECIAL' || dev.pedidoOriginal?.especial) {
        throw new Error('Devolução de pedido especial não gera nota fiscal (pedido sem nota).');
    }
    if (dev.notaDevolucaoCA) {
        throw new Error(`Esta devolução já tem NF de devolução antiga (nº ${dev.notaDevolucaoCA}).`);
    }
    const pedido = dev.pedidoOriginal;

    // Nota ORIGINAL da venda (obrigatória como referência na devolução)
    const notaVendaApp = await notaAutorizadaDoPedido(pedido.id);
    // TOLERANTE de propósito. `pedido.nfeChave` é gravada CRUA da API do Conta Azul
    // (`pedidoController` → `nfeChave: nota.chave_acesso`), então pode vir com o prefixo
    // "NFe" ou com pontuação. A regra estrita devolveria '' nesses casos e passaria a
    // recusar uma devolução que HOJE emite. A tolerante preserva letras (NT 2026.004 —
    // chave alfanumérica) e, se não fechar 44 posições, cai no comportamento antigo
    // (`.replace(/\D/g,'')`) antes de desistir. Ver `utils/documento.js`.
    const chaveOriginal = normalizarChaveNFeTolerante(notaVendaApp?.chave || pedido.nfeChave || '');
    const numeroOriginal = notaVendaApp?.numero || pedido.nfeNumero;
    if (!chaveOriginal) {
        throw new Error('NF-e original da venda não encontrada — a nota da venda precisa existir antes da devolução.');
    }

    const ambiente = focusNfe.ambiente();
    const ref = `nfd-${ambiente === 'producao' ? 'p' : 'h'}-${dev.id}`;
    const existente = await prisma.notaFiscalApp.findUnique({ where: { ref } });
    if (existente && ['AUTORIZADO', 'PROCESSANDO'].includes(existente.status)) {
        throw new Error(`Nota de devolução deste registro já está "${existente.status}".`);
    }

    const cfg = await getConfig();

    // ── Regime tributário (virada Simples → normal em 01/01/2027) ────────────────────
    // Decidido pela data de emissão DESTA nota. Devolução de nota emitida no Simples, saindo já
    // no regime normal, FALHA FECHADA até a contabilidade orientar — e o motivo é gravado na
    // NotaFiscalApp (botão "Emitir NF de devolução" da aba Devoluções mostra "Rejeitada: motivo").
    // A DEVOLUÇÃO continua registrada (estoque/cobrança já ajustados): só a nota não sai.
    const agora = agoraBrasilia();
    const rg = await resolverRegimeNota(agora, { forcar: opts.regimeForcado });
    const dataOrigem = notaVendaApp?.criadoEm || pedido.dataVenda;
    const dataOrigemYMD = dataOrigem ? new Date(dataOrigem).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) : null;
    const regimeOrigem = tributacao.regimeDaNotaOrigem(notaVendaApp?.payloadEnviado, dataOrigemYMD, rg.regimeCfg, { homologacao: focusNfe.ambiente() === 'homologacao' });
    if (rg.regime === 'normal' && regimeOrigem === 'simples') {
        const msg = tributacao.msgRegimeNormal.devolucaoDeNotaSimples();
        await registrarErroNotaDevolucao({ ref, ambiente, pedidoId: pedido.id, mensagem: msg });
        throw new Error(msg);
    }
    // Devolução ESPELHA a venda: alíquota de ICMS da nota original (todos os itens têm a mesma).
    const aliqOrigem = rg.regime === 'normal'
        ? ((notaVendaApp?.payloadEnviado?.items || []).map(i => Number(i?.icms_aliquota)).find(n => Number.isFinite(n)) ?? null)
        : null;

    const cliente = dev.cliente;
    const doc = String(cliente?.Documento || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
    if (!doc) throw new Error(`Cliente "${cliente?.Nome}" sem CPF/CNPJ no cadastro.`);
    const ehCPF = /^\d{11}$/.test(doc);
    const ie = String(cliente.fiscal?.inscricaoEstadual || '').replace(/\D/g, '');
    const faltando = [];
    if (!cliente.End_Logradouro) faltando.push('endereço (rua)');
    if (!cliente.End_Numero) faltando.push('número');
    if (!cliente.End_Bairro) faltando.push('bairro');
    if (!cliente.End_Cidade) faltando.push('cidade');
    if (!cliente.End_Estado) faltando.push('UF');
    if (!cliente.End_CEP) faltando.push('CEP');
    if (faltando.length) throw new Error(`Cliente "${cliente.Nome}" com cadastro incompleto: falta ${faltando.join(', ')}.`);
    // CNPJ sem IE e sem "isento" (chave `cadastro_ie_config`, DESLIGADA por padrão): o motivo fica gravado na nota para a
    // aba Devoluções mostrar "Rejeitada: …" (a devolução continua registrada — só a nota não sai).
    const msgIe = await bloqueioIeDoDestinatario(cliente);
    if (msgIe) {
        await registrarErroNotaDevolucao({ ref, ambiente, pedidoId: pedido.id, mensagem: msgIe });
        throw new Error(msgIe);
    }

    // Devolução interestadual (entrada de UF diferente de SC): CFOP 2xxx e local_destino 2.
    const interestadual = String(cliente.End_Estado || '').trim().toUpperCase() !== EMITENTE.uf_emitente;

    const itensValidos = (dev.itens || []).filter(i => Number(i.quantidade) > 0);
    if (!itensValidos.length) throw new Error('Devolução sem itens com quantidade.');

    // ── Referência da nota de origem POR ITEM (VC02-14 / VC03-20 da NT 2025.002 v1.51) ──
    // Com o interruptor ligado, cada item devolvido PRECISA apontar o item correspondente
    // da NF-e de venda. Não se inventa nItem e não se emite sem a referência: seria
    // rejeição 321 na SEFAZ. Quando não dá para resolver, o motivo é gravado na
    // NotaFiscalApp (para a aba Devoluções mostrar) e o erro sobe — a DEVOLUÇÃO
    // continua registrada, o estoque creditado e a cobrança cancelada, exatamente
    // como hoje (a rota devolve 400 e o ModalDevolucao já trata como "NF não saiu").
    const usarRefItem = await refItemLigada();
    const nItemPorItemDev = new Map();
    if (usarRefItem) {
        const origem = await itensDaNotaOriginal({ notaVendaApp, chaveOriginal });
        if (!origem.itens.length) {
            const msg = `Não foi possível ler os itens da NF-e nº ${numeroOriginal || '?'} (chave ${chaveOriginal}) para referenciar a devolução por item. XML indisponível.`;
            await registrarErroNotaDevolucao({ ref, ambiente, pedidoId: pedido.id, mensagem: msg });
            throw new Error(msg);
        }
        const rotuloNota = numeroOriginal ? `nº ${numeroOriginal}` : chaveOriginal;
        const usados = new Set(); // linhas da nota de origem já referenciadas nesta devolução
        for (const item of maioresPrimeiro(itensValidos)) {
            const detalhe = {};
            const achado = acharItemOrigem(item, origem.itens, rotuloNota, usados, detalhe);
            if (!achado) {
                const nomeProd = item.produto?.nome || item.produtoId;
                const codProd = item.produto?.codigo || item.produtoId;
                const msg = detalhe.motivo === 'linhas-esgotadas'
                    ? `Produto "${nomeProd}" (código ${codProd}) aparece MENOS vezes na NF-e nº ${numeroOriginal || '?'} da venda do que nas linhas desta devolução — todas as linhas desse produto na nota de origem já foram apontadas por outro item devolvido. A SEFAZ exige que cada item devolvido aponte um item próprio da nota de origem, e a nota não pode apontar o mesmo item duas vezes. Junte as linhas repetidas desse produto na devolução, confira a nota original ou emita a devolução manualmente.`
                    : `Produto "${nomeProd}" (código ${codProd}) não consta na NF-e nº ${numeroOriginal || '?'} da venda — a SEFAZ exige que cada item devolvido aponte o item da nota de origem. Confira a nota original ou emita a devolução manualmente.`;
                await registrarErroNotaDevolucao({ ref, ambiente, pedidoId: pedido.id, mensagem: msg });
                throw new Error(msg);
            }
            nItemPorItemDev.set(item.id, achado.nItem);
        }
        console.log(`[NFDevolucao] ref por item: fonte=${origem.fonte} itens=${itensValidos.length} nf=${rotuloNota}`);
    }

    const { ncmPorItem, avisos: avisosNcm } = resolverNcmItens(itensValidos, cfg, { estrito: false, rotulo: `devolução DEV#${dev.numero}` });
    if (rg.regime === 'normal') {
        // Mesmas falhas fechadas da venda (a devolução espelha a venda). O motivo fica gravado na nota.
        let msgFechada = null;
        if (interestadual) msgFechada = tributacao.msgRegimeNormal.interestadual();
        else {
            const fora = tributacao.produtosForaDaReducao(
                itensValidos.map(i => ({ nome: i.produto?.nome || i.produtoId, codigo: i.produto?.codigo || i.produtoId, ncm: ncmPorItem.get(i) })), rg.reforma);
            if (fora.length) msgFechada = tributacao.msgRegimeNormal.ncmSemReducao(fora, rg.reforma.ncmsComReducao);
        }
        if (msgFechada) {
            await registrarErroNotaDevolucao({ ref, ambiente, pedidoId: pedido.id, mensagem: msgFechada });
            throw new Error(msgFechada);
        }
    }
    let total = 0;
    const items = itensValidos.map((item, idx) => {
        const q = Number(item.quantidade);
        const v = Number(item.valorUnitario);
        const bruto = round2(q * v);
        total = round2(total + bruto);
        const revenda = !!item.produto?.nfeRevenda;
        return {
            numero_item: idx + 1,
            codigo_produto: item.produto?.codigo || item.produtoId,
            descricao: item.produto?.nome || 'PRODUTO',
            // Documento de origem NO ITEM (NT 2025.002 v1.51). `numero_item_dfe_referenciado`
            // é o nItem na nota ORIGINAL — não confundir com `numero_item` acima.
            ...(usarRefItem ? {
                chave_acesso_dfe_referenciado: chaveOriginal,
                numero_item_dfe_referenciado: String(nItemPorItemDev.get(item.id)),
            } : {}),
            cfop: revenda ? (interestadual ? '2202' : '1202') : (interestadual ? '2201' : '1201'), // entrada por devolução (espelho de 6102/6101/5102/5101)
            codigo_ncm: ncmPorItem.get(item),
            // Regime normal: sem CEST (não há ICMS-ST) — ver a venda.
            ...(revenda && rg.regime !== 'normal' && item.produto?.nfeCest ? { cest: item.produto.nfeCest } : {}),
            unidade_comercial: item.produto?.unidade || 'PT',
            unidade_tributavel: item.produto?.unidade || 'PT',
            quantidade_comercial: q,
            quantidade_tributavel: q,
            valor_unitario_comercial: v,
            valor_unitario_tributavel: v,
            valor_bruto: bruto,
            inclui_no_total: 1,
            // Simples: PIS/Cofins 99 (na devolução o CA usava 99; venda usa 49) + CST 101/102.
            // Normal: espelha a venda (ICMS 00 com a alíquota da nota original + IBS/CBS).
            ...tributacao.tributosItem({
                regime: rg.regime, perfil: 'devolucao', bruto, ehCPF, temIE: !ehCPF && !!ie,
                aliquotaCreditoSimples: cfg.aliquotaCreditoSimples, reforma: rg.reforma, aliquotaIcmsOrigem: aliqOrigem,
            }),
        };
    });

    const dataOrig = notaVendaApp?.criadoEm || pedido.dataVenda;
    const dataOrigBR = dataOrig ? new Date(dataOrig).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : null;
    // Fantasia e pedido em linhas próprias; a referência à NF de origem depois; textos legais embaixo.
    const proprias = [
        linhaNomeFantasia(cliente, ehCPF),
        `Pedido #${pedido.numero}`,
        `DEVOLUCAO REFERENTE SUA NF N 1-${numeroOriginal || ''}${dataOrigBR ? ` DE ${dataOrigBR}` : ''}`.trim(),
    ];
    // Frase do crédito + textos legais: só no Simples (no regime normal não há informações complementares legais).
    const legais = tributacao.linhasLegais({ regime: rg.regime, ehCPF, items, aliquotaCreditoSimples: cfg.aliquotaCreditoSimples, textosLegais: cfg.textosLegais });

    const nota = {
        natureza_operacao: 'Devolucao de venda',
        data_emissao: agora,
        data_entrada_saida: agora,
        tipo_documento: 0, // ENTRADA
        finalidade_emissao: 4, // devolução
        local_destino: interestadual ? 2 : 1,
        consumidor_final: ehCPF ? 1 : 0,
        presenca_comprador: 1,
        ...emitenteDoRegime(rg.regime),
        nome_destinatario: cliente.Nome,
        ...(ehCPF
            ? { cpf_destinatario: doc, indicador_inscricao_estadual_destinatario: 9 }
            : {
                cnpj_destinatario: doc,
                ...(ie
                    ? { indicador_inscricao_estadual_destinatario: 1, inscricao_estadual_destinatario: ie }
                    : { indicador_inscricao_estadual_destinatario: 2 }),
            }),
        logradouro_destinatario: cliente.End_Logradouro,
        numero_destinatario: String(cliente.End_Numero),
        ...(cliente.End_Complemento ? { complemento_destinatario: cliente.End_Complemento } : {}),
        bairro_destinatario: cliente.End_Bairro,
        municipio_destinatario: cliente.End_Cidade,
        uf_destinatario: cliente.End_Estado,
        cep_destinatario: String(cliente.End_CEP).replace(/\D/g, ''),
        pais_destinatario: 'Brasil',
        modalidade_frete: 0,
        valor_frete: 0,
        valor_seguro: 0,
        valor_desconto: 0,
        valor_outras_despesas: 0,
        valor_produtos: total,
        valor_total: total,
        formas_pagamento: [{ forma_pagamento: '90', valor_pagamento: 0 }], // sem pagamento (devolução)
        // REFERÊNCIA DA ORIGEM: ou POR ITEM (usarRefItem) ou no CABEÇALHO — NUNCA os dois.
        // PROVA (homologação Focus, 17/11/2026): a SEFAZ REJEITA a nota com as duas referências
        // ("Rejeicao: NF-e com referenciamento de documento a nivel de nota e a nivel de item").
        // Autoriza só por item ou só no cabeçalho (NT 2025.002 v1.53).
        ...(usarRefItem ? {} : { notas_referenciadas: [{ chave_nfe: chaveOriginal }] }),
        informacoes_adicionais_contribuinte: montarInfoComplementar({ proprias, legais }),
        items,
    };

    const registro = existente
        ? await prisma.notaFiscalApp.update({ where: { ref }, data: { status: 'PROCESSANDO', mensagemSefaz: null, payloadEnviado: nota } })
        : await prisma.notaFiscalApp.create({ data: { ref, ambiente, tipo: 'DEVOLUCAO', pedidoId: pedido.id, payloadEnviado: nota } });

    const { httpStatus, data } = await focusNfe.emitir(ref, nota);
    if (httpStatus >= 400) {
        const msg = data?.mensagem || data?.erros?.map?.(e => e.mensagem).join('; ') || JSON.stringify(data).slice(0, 300);
        await prisma.notaFiscalApp.update({ where: { ref }, data: { status: 'ERRO', mensagemSefaz: `Validação Focus: ${msg}` } });
        throw new Error(`Nota de devolução recusada na validação: ${msg}`);
    }
    const atualizada = await prisma.notaFiscalApp.update({ where: { ref }, data: aplicarRetornoFocus(data) });
    // Canhoto da nota de DEVOLUÇÃO: o papel dela também precisa ir para a pasta do mês,
    // e quem registra a devolução espera ver a nota na aba Canhotos na hora.
    // Best-effort, igual aos outros 4 pontos — e aqui o cuidado é ainda MAIOR: esta
    // função é chamada automaticamente no mesmo clique que registra a devolução no Caixa
    // (fluxo protegido no CLAUDE.md). Erro de canhoto não pode, em hipótese alguma, fazer
    // a emissão parecer que falhou nem desfazer a devolução. `registrarCanhoto` engole
    // qualquer exceção e só loga; não há `$transaction` nenhuma neste arquivo.
    await registrarCanhoto(atualizada); // best-effort — nunca lança
    guardarArquivosFiscais(atualizada); // sem await: XML + DANFE oficial guardados em segundo plano (best-effort)
    if (avisosNcm?.length) atualizada.avisosNcm = avisosNcm; // campo extra (só aviso)
    return atualizada;
}

/** Nota do app (ambiente atual) AUTORIZADA de um pedido — usada pela DANFE da tela de pedidos. */
async function notaAutorizadaDoPedido(pedidoId) {
    const focusNfeSvc = require('./focusNfeService');
    const ref = `nf-${focusNfeSvc.ambiente() === 'producao' ? 'p' : 'h'}-${pedidoId}`;
    const nota = await prisma.notaFiscalApp.findUnique({ where: { ref } });
    return nota && nota.status === 'AUTORIZADO' ? nota : null;
}

// ── NF-e de BONIFICAÇÃO autorizada (BN# "com nota") — descoberta em lote e unitária ──
// Diferente de `notaAutorizadaDoPedido` (que NÃO filtra `tipo` e continua assim: a DANFE
// do pedido e `_localizarNotaFiscal` dependem dela), estas duas só enxergam nota
// `tipo: 'BONIFICACAO'` + `status: 'AUTORIZADO'` no ambiente atual. São a fonte de
// `nfBonificacaoAutorizada` (pedido detalhado e aba Devoluções) e da trava 3 de
// `emitirDevolucaoBonificacao`.

/** Map<pedidoId, NotaFiscalApp> — um único findMany pelas refs `nf-<amb>-<id>`. */
async function mapaNotasBonificacaoAutorizadas(pedidoIds) {
    const mapa = new Map();
    const ids = [...new Set((pedidoIds || []).filter(Boolean).map(String))];
    if (!ids.length) return mapa;
    const prefixo = `nf-${focusNfe.ambiente() === 'producao' ? 'p' : 'h'}-`;
    const notas = await prisma.notaFiscalApp.findMany({
        where: { ref: { in: ids.map(id => `${prefixo}${id}`) }, tipo: 'BONIFICACAO', status: 'AUTORIZADO' },
    });
    for (const n of notas) mapa.set(n.pedidoId, n);
    return mapa;
}

/** NotaFiscalApp da bonificação AUTORIZADA de UM pedido, ou null (delega ao mapa). */
async function notaBonificacaoAutorizada(pedidoId) {
    if (!pedidoId) return null;
    const mapa = await mapaNotasBonificacaoAutorizadas([pedidoId]);
    return mapa.get(String(pedidoId)) || null;
}

/**
 * Contrato do front (09/2026): `nfBonificacaoAutorizada: null | { id, numero, serie, chave }`.
 * Consumido em GET /api/pedidos/:id (raiz) e GET /api/devolucoes (items[].pedidoOriginal).
 * Só ADICIONAR campos aqui — nunca renomear.
 */
function resumoNotaParaFront(nota) {
    if (!nota) return null;
    return { id: nota.id, numero: nota.numero ?? null, serie: nota.serie ?? null, chave: nota.chave ?? null };
}

module.exports = { emitenteDoRegime, resolverRegimeNota, bloqueioIeDoDestinatario, _resetarAvisoAliquotaPadrao, montarCobranca, linhaNomeFantasia, linhaObs, montarNotaVenda, montarNotaBonificacao, emitirVenda, emitirDevolucao, sincronizarEventos, consultarAtualizar, consultarPresas, guardarArquivosFiscais, getConfig, notaAutorizadaDoPedido,
    // devolução de BONIFICAÇÃO (09/2026)
    montarNotaDevolucaoBonificacao, emitirDevolucaoBonificacao,
    mapaNotasBonificacaoAutorizadas, notaBonificacaoAutorizada, resumoNotaParaFront,
    // referência da nota de origem por item (usados pelas rotas de diagnóstico em adminExec)
    refItemLigada, itensDaNotaOriginal, acharItemOrigem, DATA_OBRIGATORIA_REF_ITEM,
    // reaproveitados pela devolução a fornecedor (devolucaoFornecedorNfeService)
    EMITENTE, agoraBrasilia, obsEmUmaLinha, aplicarRetornoFocus, MAPA_STATUS };
