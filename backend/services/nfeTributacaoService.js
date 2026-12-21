// Tributação da NF-e por REGIME do emitente — funções PURAS (sem banco, sem rede).
//
// A Hardt sai do Simples Nacional em 01/01/2027 (resposta da contabilidade, 18/12/2026):
//   - regime normal (CRT 3) a partir de 01/01/2027;
//   - ICMS origem 0 + CST 00; cliente CNPJ com IE = 12%; CPF = 17%; CNPJ sem IE (isento) = 17% (alíquota própria `icmsIsento`); sem ST;
//   - PIS/Cofins "não existe em 2027" (o schema da NF-e ainda exige o grupo → CST configurável, valores zero);
//   - IBS/CBS: CST 200 + cClassTrib 200034 (alíquota reduzida), redução de 60%, só NCM 1902.20.00;
//   - sem frases do Simples nas informações complementares.
//
// O regime é decidido pela data de emissão DA PRÓPRIA NOTA (`data_emissao`), nunca por Date.now()
// solto: a nota emitida em 31/12/2026 23:59 sai Simples e a de 01/01/2027 00:00 sai normal,
// sem deploy na virada.
//
// Quem LÊ as chaves de configuração (`app_configs`) é o focusNfeEmissaoService — aqui só se
// sanitiza o valor (valor torto no banco nunca derruba a emissão: cai no padrão do código).

// Data da virada Simples -> regime normal. EM PRODUÇÃO ela é SEMPRE esta constante (resposta da contabilidade,
// 18/12/2026): `dataVirada` gravada em `nfe_regime_emitente` só vale em HOMOLOGAÇÃO (para testar). Assim ninguém
// antecipa nem adia o regime de uma nota fiscal real mexendo na configuração.
const DATA_VIRADA_OFICIAL = '2027-01-01';
const REGIME_PADRAO = Object.freeze({ modo: 'auto', dataVirada: DATA_VIRADA_OFICIAL });

// Números de IBS/CBS e o CST de PIS/Cofins AINDA AGUARDAM confirmação do contador — por isso
// vivem em configuração (`nfe_reforma_aliquotas`), não em constante espalhada pelo código.
const REFORMA_PADRAO = Object.freeze({
    icmsContribuinte: 12,
    icmsConsumidorFinal: 17,       // CPF (pessoa física, não contribuinte)
    icmsIsento: 17,                // CNPJ SEM IE (contribuinte isento). Ausente na config gravada → herda `icmsConsumidorFinal`
    cbs: 10.4,
    ibsUf: 0.05,
    ibsMun: 0.05,
    reducao: 60,
    cst: '200',
    cClassTrib: '200034',
    ncmsComReducao: Object.freeze(['19022000']),
    pisCofinsCst: '49',            // PIS/Cofins na VENDA (saída)
    pisCofinsCstDevolucao: '99',   // PIS/Cofins na DEVOLUÇÃO (nota de ENTRADA) — o Simples também usa 99 na devolução
    // Base de cálculo do IBS/CBS = valor do item MENOS o ICMS do item (LC 214/2025, art. 12, §2º — decisão do dono, 19/12/2026).
    // `false` volta a base = valor do item (mesma base do ICMS) sem deploy. Só vale no regime normal.
    baseIbsCbsExcluiIcms: true,
});

const round2 = (n) => Math.round(n * 100) / 100;
const round4 = (n) => Math.round(n * 10000) / 10000;
const fmtBR = (n) => n.toFixed(2).replace('.', ',');

const ehYMD = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)
    && !Number.isNaN(Date.parse(`${s}T12:00:00Z`));

// ── Sanitização das chaves de configuração ───────────────────────────────────

/** `nfe_regime_emitente` → { modo: 'auto'|'simples'|'normal', dataVirada: 'YYYY-MM-DD' }. Nunca lança. */
function sanearRegimeConfig(valor) {
    const cfg = { ...REGIME_PADRAO };
    try {
        let modo = valor;
        let data = null;
        if (valor && typeof valor === 'object' && !Array.isArray(valor)) { modo = valor.modo; data = valor.dataVirada; }
        const m = String(modo ?? '').trim().toLowerCase();
        if (['auto', 'simples', 'normal'].includes(m)) cfg.modo = m;
        if (ehYMD(data)) cfg.dataVirada = data;
    } catch { /* mantém o padrão */ }
    return cfg;
}

const _num = (v, min, max) => {
    const t = String(v ?? '').replace(',', '.').trim();
    if (t === '') return null; // Number('') é 0 — ausência NÃO pode virar zero
    const n = Number(t);
    return Number.isFinite(n) && n >= min && n <= max ? n : null;
};
const _bool = (v) => {
    if (v === true || v === false) return v;
    const t = String(v ?? '').trim().toLowerCase();
    if (t === 'true') return true;
    if (t === 'false') return false;
    return null; // ausente/torto → padrão do código
};
const _cod = (v, tam) => {
    const s = String(v ?? '').replace(/\D/g, '');
    return s.length === tam ? s : null;
};

/** `nfe_reforma_aliquotas` → config completa (campo ausente/torto cai no padrão). Nunca lança. */
function sanearReformaConfig(valor) {
    const cfg = { ...REFORMA_PADRAO, ncmsComReducao: [...REFORMA_PADRAO.ncmsComReducao] };
    try {
        const s = (valor && typeof valor === 'object' && !Array.isArray(valor)) ? valor : {};
        // ICMS nunca zero em silêncio (zero = nota sem imposto): mínimo 1 — igual ao LIMITES_REFORMA da tela.
        for (const [campo, max, min] of [['icmsContribuinte', 40, 1], ['icmsConsumidorFinal', 40, 1], ['cbs', 100, 0], ['ibsUf', 100, 0], ['ibsMun', 100, 0], ['reducao', 100, 0]]) {
            const n = _num(s[campo], min, max);
            if (n !== null) cfg[campo] = n;
        }
        // `icmsIsento` (CNPJ sem IE): ausente/torto na config gravada → HERDA `icmsConsumidorFinal` (comportamento de antes
        // desta chave existir: CNPJ sem IE sempre saiu com a alíquota do CPF). `icmsIsentoHerdado` diz isso à tela e ao PUT.
        const isento = _num(s.icmsIsento, 1, 40);
        cfg.icmsIsento = isento !== null ? isento : cfg.icmsConsumidorFinal;
        cfg.icmsIsentoHerdado = isento === null;
        const cst = _cod(s.cst, 3); if (cst) cfg.cst = cst;
        const cc = _cod(s.cClassTrib, 6); if (cc) cfg.cClassTrib = cc;
        const pc = _cod(s.pisCofinsCst, 2); if (pc) cfg.pisCofinsCst = pc;
        const pcd = _cod(s.pisCofinsCstDevolucao, 2); if (pcd) cfg.pisCofinsCstDevolucao = pcd;
        const bx = _bool(s.baseIbsCbsExcluiIcms); if (bx !== null) cfg.baseIbsCbsExcluiIcms = bx;
        if (Array.isArray(s.ncmsComReducao)) {
            const ncms = s.ncmsComReducao.map(n => String(n ?? '').replace(/\D/g, '')).filter(n => n.length === 8);
            if (ncms.length) cfg.ncmsComReducao = [...new Set(ncms)];
        }
    } catch { /* mantém o padrão */ }
    return cfg;
}

// ── Validação ESTRITA do que a tela de ajuste grava (PUT /api/config-notas/reforma-aliquotas) ─────
// `sanearReformaConfig` é a leitura tolerante (valor torto cai no padrão); esta é a porta de ENTRADA: valor torto
// é RECUSADO com a lista de erros — nunca vira padrão em silêncio nem zero.
const LIMITES_REFORMA = Object.freeze({
    icmsContribuinte: { min: 1, max: 30, rotulo: 'ICMS para cliente CNPJ com IE (%)' },
    icmsConsumidorFinal: { min: 1, max: 30, rotulo: 'ICMS para CPF (%)' },
    icmsIsento: { min: 1, max: 30, rotulo: 'ICMS para CNPJ sem IE — isento (%)' },
    cbs: { min: 0, max: 30, rotulo: 'Alíquota da CBS (%)' },
    ibsUf: { min: 0, max: 30, rotulo: 'Alíquota do IBS estadual (%)' },
    ibsMun: { min: 0, max: 30, rotulo: 'Alíquota do IBS municipal (%)' },
    reducao: { min: 0, max: 100, rotulo: 'Redução de alíquota (%)' },
});
const MAX_NCMS_REDUCAO = 50;
// CSTs de PIS/Cofins existentes no leiaute da NF-e (01-09, 49, 50-56, 60-67, 70-75, 98, 99).
const PIS_COFINS_CST_VALIDOS = Object.freeze(['01', '02', '03', '04', '05', '06', '07', '08', '09', '49', '50', '51', '52', '53', '54', '55', '56', '60', '61', '62', '63', '64', '65', '66', '67', '70', '71', '72', '73', '74', '75', '98', '99']);

/**
 * Valida o corpo do PUT. Só os campos ENVIADOS são validados/alterados; os ausentes mantêm o valor atual (`atual` = config
 * efetiva). Devolve { ok:true, valor:<config completa> } ou { ok:false, erros:[{campo,mensagem}] }.
 */
function validarReformaConfig(body, atual) {
    const erros = [];
    const b = (body && typeof body === 'object' && !Array.isArray(body)) ? body : null;
    if (!b) return { ok: false, erros: [{ campo: '(corpo)', mensagem: 'Envie um objeto JSON com os campos a alterar.' }] };
    const novo = { ...atual, ncmsComReducao: [...atual.ncmsComReducao] };
    // `icmsIsento` HERDADO (nunca gravado) continua herdado: só vira número gravado se o PUT o enviar. Senão, mexer só
    // no ICMS do CPF "congelaria" o do isento no valor antigo e mudaria a nota do CNPJ sem IE sem ninguém pedir.
    const icmsIsentoHerdado = atual.icmsIsentoHerdado === true;
    delete novo.icmsIsentoHerdado;
    const conhecidos = new Set([...Object.keys(LIMITES_REFORMA), 'cst', 'cClassTrib', 'ncmsComReducao', 'pisCofinsCst', 'pisCofinsCstDevolucao', 'baseIbsCbsExcluiIcms']);
    const enviados = Object.keys(b).filter(k => b[k] !== undefined);
    for (const k of enviados) if (!conhecidos.has(k)) erros.push({ campo: k, mensagem: 'Campo desconhecido.' });
    if (!enviados.some(k => conhecidos.has(k))) erros.push({ campo: '(corpo)', mensagem: 'Nenhum campo para alterar.' });

    for (const [campo, { min, max, rotulo }] of Object.entries(LIMITES_REFORMA)) {
        if (b[campo] === undefined) continue;
        const v = b[campo];
        const texto = String(v ?? '').replace(',', '.').trim();
        // Só decimal simples ("12", "10,4", "-1"): recusa notação científica ("1e1") e hexadecimal ("0x10"), que o
        // Number() aceitaria e virariam 10 / 16 sem o usuário perceber. Número já em JSON passa pelo mesmo crivo.
        const n = /^-?\d+(\.\d+)?$/.test(texto) ? Number(texto) : NaN;
        if (typeof v === 'boolean' || texto === '' || !Number.isFinite(n)) { erros.push({ campo, mensagem: `${rotulo}: informe um número (ex.: 12 ou 10,4).` }); continue; }
        if (n < min || n > max) { erros.push({ campo, mensagem: `${rotulo}: deve ficar entre ${min} e ${max}.` }); continue; }
        novo[campo] = Math.round(n * 10000) / 10000;
    }
    const codigo = (campo, tam, rotulo) => {
        if (b[campo] === undefined) return;
        const bruto = String(b[campo] ?? '').trim();
        if (!new RegExp(`^\\d{${tam}}$`).test(bruto)) { erros.push({ campo, mensagem: `${rotulo}: deve ter exatamente ${tam} dígitos (só números).` }); return; }
        novo[campo] = bruto;
    };
    codigo('cst', 3, 'CST do IBS/CBS');
    codigo('cClassTrib', 6, 'Classificação tributária (cClassTrib)');
    for (const [campo, rotulo] of [['pisCofinsCst', 'CST do PIS/Cofins na venda'], ['pisCofinsCstDevolucao', 'CST do PIS/Cofins na devolução']]) {
        if (b[campo] === undefined) continue;
        const bruto = String(b[campo] ?? '').trim();
        if (!/^\d{2}$/.test(bruto)) { erros.push({ campo, mensagem: `${rotulo}: deve ter exatamente 2 dígitos (ex.: 49).` }); continue; }
        if (!PIS_COFINS_CST_VALIDOS.includes(bruto)) { erros.push({ campo, mensagem: `${rotulo}: "${bruto}" não é um CST de PIS/Cofins válido.` }); continue; }
        novo[campo] = bruto;
    }
    if (b.baseIbsCbsExcluiIcms !== undefined) {
        if (typeof b.baseIbsCbsExcluiIcms !== 'boolean') erros.push({ campo: 'baseIbsCbsExcluiIcms', mensagem: 'Base do IBS/CBS exclui o ICMS: use true ou false.' });
        else novo.baseIbsCbsExcluiIcms = b.baseIbsCbsExcluiIcms;
    }
    if (b.ncmsComReducao !== undefined) {
        let lista = b.ncmsComReducao;
        if (typeof lista === 'string') lista = lista.split(/[\n,;]+/);
        if (!Array.isArray(lista)) erros.push({ campo: 'ncmsComReducao', mensagem: 'NCMs com redução: envie uma lista (ou um texto, um NCM por linha).' });
        else {
            const vistos = [];
            let torto = false;
            for (const bruto of lista) {
                const t = String(bruto ?? '').trim();
                if (t === '') continue;
                const dig = t.replace(/\D/g, '');
                if (!/^[\d.\s]+$/.test(t) || dig.length !== 8) { erros.push({ campo: 'ncmsComReducao', mensagem: `NCM "${t}" inválido: deve ter 8 dígitos (ex.: 1902.20.00).` }); torto = true; continue; }
                if (!vistos.includes(dig)) vistos.push(dig);
            }
            if (!torto) {
                if (!vistos.length) erros.push({ campo: 'ncmsComReducao', mensagem: 'Informe ao menos um NCM (sem NCM, nenhuma venda de 2027 sairia).' });
                else if (vistos.length > MAX_NCMS_REDUCAO) erros.push({ campo: 'ncmsComReducao', mensagem: `No máximo ${MAX_NCMS_REDUCAO} NCMs.` });
                else novo.ncmsComReducao = vistos;
            }
        }
    }
    if (icmsIsentoHerdado && b.icmsIsento === undefined) delete novo.icmsIsento;
    return erros.length ? { ok: false, erros } : { ok: true, valor: novo };
}

// ── Decisão do regime ────────────────────────────────────────────────────────

/**
 * Data de virada que VALE para o ambiente. Produção: sempre `DATA_VIRADA_OFICIAL`; a `dataVirada` da config só vale
 * em homologação. Devolve { data, ignorada: string|null } — `ignorada` explica quando a config foi descartada.
 */
function dataViradaEfetiva(regimeCfg, { homologacao = false } = {}) {
    const cfg = sanearRegimeConfig(regimeCfg);
    if (homologacao || cfg.dataVirada === DATA_VIRADA_OFICIAL) return { data: cfg.dataVirada, ignorada: null };
    return {
        data: DATA_VIRADA_OFICIAL,
        ignorada: `dataVirada "${cfg.dataVirada}" da configuração nfe_regime_emitente ignorada em produção — a virada é sempre ${DATA_VIRADA_OFICIAL}`,
    };
}

/**
 * Regime do emitente para uma data de emissão ('YYYY-MM-DD' de Brasília, a MESMA da `data_emissao`).
 *  - modo 'auto' (padrão): data >= dataVirada → normal; antes → simples.
 *  - dataVirada: em produção é SEMPRE a constante oficial (ver `dataViradaEfetiva`); a da config só vale em homologação.
 *  - modo 'simples'/'normal' (ou `forcar`, vindo das rotas de teste): só vale em HOMOLOGAÇÃO.
 *    Em produção, forçar um regime que contradiz a data é IGNORADO (volta ao auto) — impede
 *    emitir nota fiscal real com regime errado por engano de configuração.
 * Devolve { regime: 'simples'|'normal', crt: 1|3, forcado: boolean, ignorado: string|null, dataVirada, viradaIgnorada: string|null }.
 */
function regimeParaData(dataYMD, regimeCfg, { homologacao = false, forcar = null } = {}) {
    if (!ehYMD(String(dataYMD || '').slice(0, 10))) throw new Error(`Data de emissão inválida para decidir o regime tributário: "${dataYMD}".`);
    const dia = String(dataYMD).slice(0, 10);
    const cfg = sanearRegimeConfig(regimeCfg);
    const virada = dataViradaEfetiva(cfg, { homologacao });
    const porData = dia >= virada.data ? 'normal' : 'simples';
    const pedido = ['simples', 'normal'].includes(forcar) ? forcar : (cfg.modo !== 'auto' ? cfg.modo : null);
    let regime = porData;
    let forcado = false;
    let ignorado = null;
    if (pedido && pedido !== porData) {
        if (homologacao) { regime = pedido; forcado = true; }
        else ignorado = `regime "${pedido}" forçado ignorado em produção (data ${dia}, virada ${virada.data}) — vale o regime por data: ${porData}`;
    }
    return { regime, crt: regime === 'normal' ? 3 : 1, forcado, ignorado, dataVirada: virada.data, viradaIgnorada: virada.ignorada };
}

/**
 * Regime em que a nota de ORIGEM foi emitida (para a devolução espelhar).
 * 1º `payloadEnviado.regime_tributario_emitente` (1 = Simples, 3 = normal); sem payload
 * (nota antiga/importada), pela data de emissão da original contra a data de virada.
 * Devolve 'simples' | 'normal'.
 */
function regimeDaNotaOrigem(payloadEnviado, dataOrigemYMD, regimeCfg, { homologacao = false } = {}) {
    const crt = Number(payloadEnviado?.regime_tributario_emitente);
    if (crt === 1) return 'simples';
    if (crt === 3) return 'normal';
    const virada = dataViradaEfetiva(regimeCfg, { homologacao }); // produção: sempre a data oficial
    const dia = String(payloadEnviado?.data_emissao || dataOrigemYMD || '').slice(0, 10);
    if (!ehYMD(dia)) return 'simples'; // sem data: nota anterior à virada (era tudo Simples)
    return dia >= virada.data ? 'normal' : 'simples';
}

// ── Cálculo por item ─────────────────────────────────────────────────────────

/** Base de cálculo do ICMS = valor bruto do item (o ICMS vai "por dentro" do preço). */
const baseCalculoItem = (bruto) => round2(bruto);

/**
 * Base de cálculo do IBS/CBS do item. Decisão do dono (19/12/2026, LC 214/2025 art. 12 §2º): exclui o ICMS —
 * base = valor do item − ICMS do item. Com `reforma.baseIbsCbsExcluiIcms === false` volta ao valor do item.
 * Ponto único: venda e devolução espelhada passam por aqui (via `tributosItem`).
 */
const baseIbsCbsItem = (bruto, icmsValor, reforma) =>
    (reforma && reforma.baseIbsCbsExcluiIcms === false) ? round2(bruto) : round2(round2(bruto) - icmsValor);

/**
 * Alíquota de ICMS: CPF = `icmsConsumidorFinal` (17%); CNPJ com IE (contribuinte) = `icmsContribuinte` (12%);
 * CNPJ SEM IE (isento) = `icmsIsento` (17% — e, se a config não o traz, herda o do CPF, como sempre foi).
 */
function aliquotaIcms({ ehCPF, temIE }, reforma) {
    if (ehCPF) return reforma.icmsConsumidorFinal;
    if (temIE) return reforma.icmsContribuinte;
    return reforma.icmsIsento ?? reforma.icmsConsumidorFinal;
}

/**
 * Campos de TRIBUTAÇÃO de um item da NF-e (ICMS, PIS/Cofins e, no regime normal, IBS/CBS).
 *  perfil 'venda' → PIS/Cofins 49 no Simples; 'devolucao' → 99 (como sempre foi).
 *  No regime normal: venda → `reforma.pisCofinsCst` (49); devolução → `reforma.pisCofinsCstDevolucao` (99).
 * No ramo SIMPLES devolve EXATAMENTE o que o código gerava (mesmos campos, mesma ordem).
 * `aliquotaIcmsOrigem` (devolução): espelha a alíquota da nota de venda original.
 */
function tributosItem({ regime, perfil = 'venda', bruto, ehCPF, temIE, aliquotaCreditoSimples, reforma, aliquotaIcmsOrigem = null }) {
    if (regime !== 'normal') {
        const pisCofins = perfil === 'devolucao' ? '99' : '49';
        return {
            icms_origem: 0,
            // IPI omitido de propósito: mandar só o CST 99 gera IPITrib inválido no schema
            // da SEFAZ (testado 23/07); sem IPI a nota autoriza igual (valores todos zero).
            pis_situacao_tributaria: pisCofins,
            cofins_situacao_tributaria: pisCofins,
            ...(ehCPF
                ? { icms_situacao_tributaria: '102' }
                : {
                    icms_situacao_tributaria: '101',
                    icms_aliquota_credito_simples: aliquotaCreditoSimples,
                    icms_valor_credito_simples: round2(bruto * aliquotaCreditoSimples / 100),
                }),
        };
    }

    const base = baseCalculoItem(bruto);                   // base do ICMS
    const pisCofins = perfil === 'devolucao' ? reforma.pisCofinsCstDevolucao : reforma.pisCofinsCst;
    const pIcms = aliquotaIcmsOrigem != null ? Number(aliquotaIcmsOrigem) : aliquotaIcms({ ehCPF, temIE }, reforma);
    const icmsValor = round2(base * pIcms / 100);
    const baseIbs = baseIbsCbsItem(bruto, icmsValor, reforma); // base do IBS/CBS (exclui o ICMS por padrão)
    const efetiva = (aliq) => round4(aliq * (1 - reforma.reducao / 100));
    const ibsUfEf = efetiva(reforma.ibsUf);
    const ibsMunEf = efetiva(reforma.ibsMun);
    const cbsEf = efetiva(reforma.cbs);
    const ibsUfValor = round2(baseIbs * ibsUfEf / 100);
    const ibsMunValor = round2(baseIbs * ibsMunEf / 100);
    return {
        icms_origem: 0,
        // PIS/Cofins não existe mais em 2027, mas o schema ainda exige o grupo: CST configurável, sem valores.
        // Venda (saída) = pisCofinsCst (49); devolução (nota de ENTRADA) = pisCofinsCstDevolucao (99, como no Simples).
        pis_situacao_tributaria: pisCofins,
        cofins_situacao_tributaria: pisCofins,
        icms_situacao_tributaria: '00',
        icms_modalidade_base_calculo: 3, // valor da operação
        icms_base_calculo: base,
        icms_aliquota: pIcms,
        icms_valor: icmsValor,
        ibs_cbs_situacao_tributaria: reforma.cst,
        ibs_cbs_classificacao_tributaria: reforma.cClassTrib,
        ibs_cbs_base_calculo: baseIbs,
        ibs_uf_aliquota: reforma.ibsUf,
        ibs_uf_percentual_reducao_aliquota: reforma.reducao,
        ibs_uf_aliquota_efetiva: ibsUfEf,
        ibs_uf_valor: ibsUfValor,
        ibs_mun_aliquota: reforma.ibsMun,
        ibs_mun_percentual_reducao_aliquota: reforma.reducao,
        ibs_mun_aliquota_efetiva: ibsMunEf,
        ibs_mun_valor: ibsMunValor,
        ibs_valor_total: round2(ibsUfValor + ibsMunValor),
        cbs_aliquota: reforma.cbs,
        cbs_percentual_reducao_aliquota: reforma.reducao,
        cbs_aliquota_efetiva: cbsEf,
        cbs_valor: round2(baseIbs * cbsEf / 100),
    };
}

/**
 * Linhas "legais" das informações complementares, por regime.
 *  - simples: frase do crédito de ICMS (só CNPJ, na ordem de sempre) + `textosLegais` configurados;
 *  - normal: NADA (a contabilidade: "não há informações complementares a informar") — e
 *    `textosLegais` não é lido, porque no banco ele carrega "OPTANTE PELO SIMPLES NACIONAL".
 */
function linhasLegais({ regime, ehCPF, items, aliquotaCreditoSimples, textosLegais }) {
    if (regime === 'normal') return [];
    const linhas = [];
    if (!ehCPF) {
        const credTotal = round2(items.reduce((s, it) => s + (it.icms_valor_credito_simples || 0), 0));
        linhas.push(`PERMITE O APROVEITAMENTO DO CREDITO DE ICMS NO VALOR DE R$ ${fmtBR(credTotal)}, CORRESPONDENTE A ALIQUOTA DE ${String(aliquotaCreditoSimples).replace('.', ',')}%, NOS TERMOS DO ART. 23 DA LC 123/2006.`);
    }
    linhas.push(...textosLegais); // textos legais DEPOIS da frase do crédito (ordem pedida pelo dono)
    return linhas;
}

// ── Falhas fechadas do regime normal (até o contador responder) ──────────────

const AGUARDANDO = 'aguardando orientação da contabilidade';

const msgRegimeNormal = {
    interestadual: () => `Venda para cliente de outro estado: ${AGUARDANDO} (regime normal, a partir de 01/01/2027). A nota não foi emitida.`,
    bonificacao: () => `Bonificação com nota fiscal: ${AGUARDANDO} (regime normal, a partir de 01/01/2027). A nota não foi emitida.`,
    devolucaoBonificacao: () => `Devolução de bonificação com nota fiscal: ${AGUARDANDO} (regime normal, a partir de 01/01/2027). A devolução continua registrada; a nota não foi emitida.`,
    devolucaoDeNotaSimples: () => `Devolução de nota emitida no Simples: ${AGUARDANDO} (regime normal, a partir de 01/01/2027). A devolução continua registrada; a nota não foi emitida.`,
    ncmSemReducao: (lista, ncmsOk) => `Regime normal: a classificação de IBS/CBS só está definida para o NCM ${ncmsOk.map(formatarNcm).join(', ')} — ${AGUARDANDO} para os demais. Produtos fora da regra: ${lista.join('; ')}. A nota não foi emitida.`,
};

function formatarNcm(n) {
    const s = String(n || '').replace(/\D/g, '');
    return s.length === 8 ? `${s.slice(0, 4)}.${s.slice(4, 6)}.${s.slice(6)}` : s;
}

/** Itens cujo NCM não tem classificação IBS/CBS definida. `itens`: [{ nome, codigo, ncm }]. Devolve lista de textos. */
function produtosForaDaReducao(itens, reforma) {
    const fora = [];
    const vistos = new Set();
    for (const it of itens) {
        const ncm = String(it.ncm || '').replace(/\D/g, '');
        if (reforma.ncmsComReducao.includes(ncm)) continue;
        const txt = `${it.nome} (cód. ${it.codigo}, NCM ${formatarNcm(ncm) || 'vazio'})`;
        if (!vistos.has(txt)) { vistos.add(txt); fora.push(txt); }
    }
    return fora;
}

module.exports = {
    REGIME_PADRAO, REFORMA_PADRAO, DATA_VIRADA_OFICIAL,
    sanearRegimeConfig, sanearReformaConfig, validarReformaConfig, LIMITES_REFORMA, PIS_COFINS_CST_VALIDOS,
    dataViradaEfetiva, regimeParaData, regimeDaNotaOrigem,
    baseCalculoItem, baseIbsCbsItem, aliquotaIcms, tributosItem, linhasLegais,
    produtosForaDaReducao, msgRegimeNormal, formatarNcm,
};
