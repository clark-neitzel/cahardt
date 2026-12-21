/**
 * Teste (sem banco, sem Focus — prisma e Focus STUBADOS) da virada Simples -> regime normal da NF-e.
 * Uso: cd backend && node scripts/teste-nf-regime-normal.js            (resumo)
 *      cd backend && node scripts/teste-nf-regime-normal.js --payloads (imprime os payloads completos)
 */
const prisma = require('../config/database');
const focus = require('../services/focusNfeService');
require('../services/canhotoService').registrarDeNotaApp = async () => {};
const svc = require('../services/focusNfeEmissaoService');
const trib = require('../services/nfeTributacaoService');
const MOSTRAR = process.argv.includes('--payloads');

process.env.FOCUS_NFE_AMBIENTE = 'producao';
const CHAVE_V = '42' + '2701' + '08766459000102' + '55001' + '000000321' + '1' + '12345678' + '0';
// textosLegais do banco REAL carrega a frase do Simples — no regime normal NÃO pode sair.
const CFG_FOCUS = { aliquotaCreditoSimples: 3.82, ncmPadrao: '19022000', textosLegais: ['DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL.', 'NAO GERA DIREITO A CREDITO FISCAL DE IPI.'] };
let cfgIe = null, cfgRegime = null, cfgReforma = null, notaOrigem = null, notaBonif = null, DEV = null, capturado = null, refItemModo = 'sempre';
prisma.appConfig.findUnique = async ({ where }) => {
    if (where.key === 'focus_nfe_config') return { value: CFG_FOCUS };
    if (where.key === 'nfe_devolucao_ref_item') return { value: refItemModo };
    if (where.key === 'nfe_regime_emitente') return cfgRegime === undefined ? null : (cfgRegime === null ? null : { value: cfgRegime });
    if (where.key === 'nfe_reforma_aliquotas') return cfgReforma === null ? null : { value: cfgReforma };
    if (where.key === 'cadastro_ie_config') return cfgIe === null ? null : { value: cfgIe };
    return null;
};
prisma.devolucao.findUnique = async () => DEV;
prisma.notaFiscalApp.findUnique = async ({ where }) => where.ref.startsWith('nf-') ? notaOrigem : null;
prisma.notaFiscalApp.findMany = async () => notaBonif ? [notaBonif] : [];
prisma.notaFiscalApp.create = async ({ data }) => { capturado = data.payloadEnviado; return { id: 'x', ...data }; };
prisma.notaFiscalApp.update = async ({ data }) => ({ id: 'x', ...data });
let ultimoErroGravado = null;
prisma.notaFiscalApp.upsert = async ({ create }) => { ultimoErroGravado = create.mensagemSefaz; return create; };
focus.emitir = async () => ({ httpStatus: 200, data: { status: 'processando_autorizacao' } });

// Captura os console.warn do serviço (aviso de alíquota padrão, dataVirada ignorada...) sem poluir a saída.
const avisos = [];
console.warn = (...a) => { avisos.push(a.join(' ')); };
const avisosDe = (re) => avisos.filter(a => re.test(a));

let falhas = 0;
const ok = (c, m) => { if (!c) { falhas++; console.log('  X FALHOU: ' + m); } else console.log('  ok ' + m); };
const t = (iso) => { Date.now = () => Date.parse(iso); };
const r2 = (n) => Math.round(n * 100) / 100;

const prod = (n, extra = {}) => ({ id: 'p' + n, codigo: String(100 + n), nome: 'Produto ' + n, ncm: '19022000', unidade: 'PT', nfeRevenda: false, ...extra });
const cliBase = { Nome: 'CLIENTE TESTE LTDA', NomeFantasia: 'Fantasia Teste', End_Logradouro: 'Rua A', End_Numero: '10', End_Bairro: 'Centro', End_Cidade: 'Joinville', End_Estado: 'SC', End_CEP: '89200000' };
const CLI = {
    cnpjIE: { ...cliBase, Documento: '11222333000181', fiscal: { inscricaoEstadual: '255372744' } },
    cpf: { ...cliBase, Nome: 'JOAO DA SILVA', NomeFantasia: null, Documento: '12345678909', fiscal: null },
    cnpjSemIE: { ...cliBase, Documento: '11222333000181', fiscal: { inscricaoEstadual: '' } },
    cnpjIsento: { ...cliBase, Documento: '11222333000181', Indicador_Inscricao_Estadual: 'CONTRIBUINTE_ISENTO', fiscal: null },
    cnpjNaoContr: { ...cliBase, Documento: '11222333000181', Indicador_Inscricao_Estadual: 'NAO_CONTRIBUINTE', fiscal: { inscricaoEstadual: '' } },
    cnpjPR: { ...cliBase, Documento: '45111222000133', End_Estado: 'PR', End_Cidade: 'Curitiba', fiscal: { inscricaoEstadual: '9012345678' } },
};
const itens3 = (ncm3 = '19022000') => [
    { id: 'i1', produtoId: 'p1', quantidade: 3, valor: 12.34, produto: prod(1) },
    { id: 'i2', produtoId: 'p2', quantidade: 7, valor: 8.9, produto: prod(2) },
    { id: 'i3', produtoId: 'p3', quantidade: 1.5, valor: 33.333, produto: prod(3, { ncm: ncm3 }) },
];
const ped = (cli, extra = {}) => ({ id: 'ped1', numero: 4821, observacoes: 'Entregar cedo', cliente: CLI[cli], itens: itens3(), nomeCondicaoPagamento: 'Boleto 15 dias', tipoPagamento: 'BOLETO', qtdParcelas: 2, intervaloDias: 15, dataVenda: new Date('2027-01-01T15:00:00Z'), ...extra });
const erroDe = async (fn) => { try { await fn(); return null; } catch (e) { return e.message; } };

function resumo(nota) {
    console.log(`  CRT=${nota.regime_tributario_emitente} data_emissao=${nota.data_emissao} natOp="${nota.natureza_operacao}" consumidor_final=${nota.consumidor_final} ind_IE=${nota.indicador_inscricao_estadual_destinatario}`);
    console.log(`  valor_produtos=${nota.valor_produtos} valor_total=${nota.valor_total}`);
    console.log(`  infCpl: ${nota.informacoes_adicionais_contribuinte}`);
    for (const i of nota.items) {
        console.log(`  item ${i.numero_item} bruto=${i.valor_bruto} ICMS ${i.icms_situacao_tributaria} ${i.icms_aliquota}% vICMS=${i.icms_valor} | PIS/COF ${i.pis_situacao_tributaria} | IBS/CBS CST ${i.ibs_cbs_situacao_tributaria}/${i.ibs_cbs_classificacao_tributaria} vBC=${i.ibs_cbs_base_calculo} IBSuf=${i.ibs_uf_valor} IBSmun=${i.ibs_mun_valor} IBS=${i.ibs_valor_total} CBS=${i.cbs_valor}`);
    }
    const s = (k) => r2(nota.items.reduce((a, i) => a + (i[k] || 0), 0));
    console.log(`  SOMAS: bruto=${s('valor_bruto')} ICMS=${s('icms_valor')} IBS=${s('ibs_valor_total')} CBS=${s('cbs_valor')}`);
    return { bruto: s('valor_bruto'), icms: s('icms_valor'), ibs: s('ibs_valor_total'), cbs: s('cbs_valor') };
}

(async () => {
    cfgRegime = null; cfgReforma = null; // padrões do código

    console.log('\n=== 1. Venda em 2027-01-02, regime normal (default auto) ===');
    t('2027-01-02T15:00:00Z');
    for (const [nome, cli, aliq] of [['CNPJ com IE (contribuinte)', 'cnpjIE', 12], ['CPF', 'cpf', 17], ['CNPJ sem IE', 'cnpjSemIE', 17]]) {
        console.log(`\n-- ${nome}, 3 itens`);
        const n = await svc.montarNotaVenda(ped(cli));
        const s = resumo(n);
        if (MOSTRAR) console.log(JSON.stringify(n, null, 1));
        ok(n.regime_tributario_emitente === 3, 'CRT 3');
        ok(n.items.every(i => i.icms_aliquota === aliq && i.icms_situacao_tributaria === '00' && i.icms_origem === 0), `ICMS CST 00, origem 0, alíquota ${aliq}%`);
        ok(n.items.every(i => i.ibs_cbs_situacao_tributaria === '200' && i.ibs_cbs_classificacao_tributaria === '200034'), 'IBS/CBS CST 200 / cClassTrib 200034');
        ok(s.bruto === n.valor_produtos && n.valor_produtos === n.valor_total, 'soma dos itens == valor_produtos == valor_total');
        ok(!/SIMPLES|LC 123|CREDITO/i.test(n.informacoes_adicionais_contribuinte), 'sem frases do Simples nas informações complementares');
        ok(n.items.every(i => i.ibs_valor_total === r2(i.ibs_uf_valor + i.ibs_mun_valor)), 'ibs_valor_total = uf + mun por item');
        ok(!('icms_valor_credito_simples' in n.items[0]), 'sem campos de crédito do Simples');
        ok(!Object.keys(n).some(k => /^(ibs|cbs)/.test(k)), 'sem totais de IBS/CBS no cabeçalho (a Focus soma)');
        ok(n.items.every(i => i.pis_situacao_tributaria === '49' && i.cofins_situacao_tributaria === '49'), 'VENDA: PIS/Cofins CST 49 (saída)');
    }
    // Aviso de alíquota padrão: 3 notas x 3 itens montadas sem a chave nfe_reforma_aliquotas -> UM aviso só (por processo), claro, sem travar a emissão
    ok(avisosDe(/nfe_reforma_aliquotas/).length === 1 && /\[NFe\]/.test(avisosDe(/nfe_reforma_aliquotas/)[0]), 'AVISO de alíquota padrão: exatamente 1 console.warn "[NFe] ..." para 3 notas / 9 itens');

    console.log('\n=== 2. Virada: 2026-12-31 23:59 BRT x 2027-01-01 00:00 BRT ===');
    t('2027-01-01T02:59:00Z'); // 23:59 de 31/12 em Brasília
    let n = await svc.montarNotaVenda(ped('cnpjIE'));
    console.log(`  data_emissao=${n.data_emissao} CRT=${n.regime_tributario_emitente} ICMS CST=${n.items[0].icms_situacao_tributaria}`);
    ok(n.regime_tributario_emitente === 1 && n.items[0].icms_situacao_tributaria === '101', '31/12 23:59 sai SIMPLES');
    t('2027-01-01T03:00:00Z'); // 00:00 de 01/01
    n = await svc.montarNotaVenda(ped('cnpjIE'));
    console.log(`  data_emissao=${n.data_emissao} CRT=${n.regime_tributario_emitente} ICMS CST=${n.items[0].icms_situacao_tributaria}`);
    ok(n.regime_tributario_emitente === 3 && n.items[0].icms_situacao_tributaria === '00', '01/01 00:00 sai NORMAL');

    console.log('\n=== 3. Falhas fechadas (regime normal, 2027-01-02) ===');
    t('2027-01-02T15:00:00Z');
    let e;
    e = await erroDe(() => svc.montarNotaBonificacao(ped('cnpjIE', { bonificacao: true }))); console.log('  bonificação: ' + e); ok(/aguardando orienta/.test(e || ''), 'bonificação falha fechada');
    e = await erroDe(() => svc.montarNotaVenda(ped('cnpjPR'))); console.log('  venda interestadual: ' + e); ok(/outro estado/.test(e || ''), 'venda interestadual falha fechada');
    e = await erroDe(() => svc.montarNotaVenda({ ...ped('cnpjIE'), itens: itens3('21069090') })); console.log('  NCM fora: ' + e); ok(/Produto 3 \(cód\. 103, NCM 2106\.90\.90\)/.test(e || '') && !/Produto 1 /.test(e), 'NCM fora da redução falha fechada e lista só o produto errado');
    // devolução de bonificação
    const pedBonif = ped('cnpjIE', { bonificacao: true });
    notaBonif = { id: 'nb1', pedidoId: 'ped1', status: 'AUTORIZADO', tipo: 'BONIFICACAO', chave: CHAVE_V, numero: 322, serie: 1, criadoEm: new Date('2026-12-14T15:00:00Z'), payloadEnviado: { items: [] } };
    DEV = { id: 'dev2', numero: 8, status: 'ATIVA', tipo: 'ESPECIAL', notaDevolucaoCA: null, cliente: CLI.cnpjIE, itens: itens3().map(i => ({ id: 'd' + i.id, produtoId: i.produtoId, quantidade: 1, valorUnitario: i.valor, produto: i.produto })), pedidoOriginal: { ...pedBonif, especial: false } };
    ultimoErroGravado = null;
    e = await erroDe(() => svc.emitirDevolucao('dev2')); console.log('  devolução de bonificação: ' + e); ok(/aguardando orienta/.test(e || ''), 'devolução de bonificação falha fechada');
    ok(ultimoErroGravado === e, 'motivo gravado na NotaFiscalApp (aba Devoluções mostra)');
    notaBonif = null;

    console.log('\n=== 4. Devolução de venda ===');
    const devDe = (cli, extraPed = {}) => ({ id: 'dev1', numero: 7, status: 'ATIVA', tipo: 'CONTA_AZUL', notaDevolucaoCA: null, cliente: CLI[cli], itens: itens3().map(i => ({ id: 'd' + i.id, produtoId: i.produtoId, quantidade: 1, valorUnitario: i.valor, produto: i.produto })), pedidoOriginal: { ...ped(cli), especial: false, bonificacao: false, nfeChave: null, nfeNumero: null, ...extraPed } });
    // 4a: origem Simples (venda de dezembro), devolução em 2027 -> falha fechada
    t('2026-12-20T15:00:00Z');
    const vendaDez = await svc.montarNotaVenda(ped('cnpjIE'));
    ok(vendaDez.regime_tributario_emitente === 1, 'venda de 20/12 foi Simples');
    notaOrigem = { status: 'AUTORIZADO', chave: CHAVE_V, numero: 321, serie: 1, criadoEm: new Date('2026-12-20T15:00:00Z'), payloadEnviado: vendaDez };
    t('2027-01-05T15:00:00Z');
    DEV = devDe('cnpjIE'); ultimoErroGravado = null;
    e = await erroDe(() => svc.emitirDevolucao('dev1')); console.log('  origem Simples + devolução 2027: ' + e);
    ok(/Devolução de nota emitida no Simples: aguardando orientação da contabilidade/.test(e || ''), 'devolução de nota do Simples em regime normal falha fechada');
    ok(ultimoErroGravado === e, 'motivo gravado na NotaFiscalApp (botão de fallback mostra)');
    // 4a2: nota antiga do CA (sem NotaFiscalApp): decide pela data da venda
    notaOrigem = null; DEV = devDe('cnpjIE', { nfeChave: CHAVE_V, nfeNumero: 321, dataVenda: new Date('2026-11-10T15:00:00Z') });
    e = await erroDe(() => svc.emitirDevolucao('dev1')); console.log('  origem nota antiga do CA (nov/2026): ' + e);
    ok(/emitida no Simples/.test(e || ''), 'nota antiga do CA (anterior à virada) também falha fechada');
    // 4b: origem NORMAL (venda de janeiro) -> espelha
    for (const [cli, aliq] of [['cnpjIE', 12], ['cpf', 17], ['cnpjSemIE', 17]]) {
        t('2027-01-05T15:00:00Z');
        const vendaJan = await svc.montarNotaVenda(ped(cli));
        notaOrigem = { status: 'AUTORIZADO', chave: CHAVE_V, numero: 330, serie: 1, criadoEm: new Date('2027-01-05T15:00:00Z'), payloadEnviado: vendaJan };
        t('2027-01-09T15:00:00Z');
        DEV = devDe(cli); capturado = null;
        await svc.emitirDevolucao('dev1');
        console.log(`\n-- devolução espelhada (${cli})`);
        const s = resumo(capturado);
        if (MOSTRAR) console.log(JSON.stringify(capturado, null, 1));
        ok(capturado.regime_tributario_emitente === 3 && capturado.natureza_operacao === 'Devolucao de venda' && capturado.finalidade_emissao === 4, 'CRT 3, natOp/finalidade de devolução');
        ok(capturado.items.every(i => i.icms_aliquota === aliq && i.ibs_cbs_classificacao_tributaria === '200034' && i.cfop === '1201'), `espelha: ICMS ${aliq}%, IBS/CBS, CFOP 1201`);
        ok(!/SIMPLES|LC 123/i.test(capturado.informacoes_adicionais_contribuinte), 'sem frases do Simples');
        ok(capturado.items.every(i => i.pis_situacao_tributaria === '99' && i.cofins_situacao_tributaria === '99'), 'DEVOLUÇÃO normal: PIS/Cofins CST 99 (nota de ENTRADA — não o 49 de saída)');
        ok(/Pedido #4821/.test(capturado.informacoes_adicionais_contribuinte), 'mantém "Pedido #N"');
        ok(s.bruto === capturado.valor_total, 'soma dos itens fecha com valor_total');
    }
    // 4c: devolução com NCM fora da redução
    t('2027-01-05T15:00:00Z');
    const vendaJan2 = await svc.montarNotaVenda(ped('cnpjIE'));
    notaOrigem = { status: 'AUTORIZADO', chave: CHAVE_V, numero: 330, serie: 1, criadoEm: new Date('2027-01-05T15:00:00Z'), payloadEnviado: vendaJan2 };
    DEV = devDe('cnpjIE'); DEV.itens[2].produto = prod(3, { ncm: '21069090' });
    e = await erroDe(() => svc.emitirDevolucao('dev1')); console.log('  devolução NCM fora: ' + e); ok(/Produto 3/.test(e || ''), 'devolução com NCM fora da redução falha fechada');
    // 4d: travas intactas no regime normal
    DEV = devDe('cnpjIE'); DEV.status = 'REVERTIDA'; ok(/revertida/i.test(await erroDe(() => svc.emitirDevolucao('dev1'))), 'trava: só ATIVA');
    DEV = devDe('cnpjIE', { especial: true }); ok(/especial/i.test(await erroDe(() => svc.emitirDevolucao('dev1'))), 'trava: especial nunca emite');
    DEV = devDe('cnpjIE'); DEV.notaDevolucaoCA = '999'; ok(/antiga/i.test(await erroDe(() => svc.emitirDevolucao('dev1'))), 'trava: notaDevolucaoCA');
    notaOrigem = null; DEV = devDe('cnpjIE', { dataVenda: new Date('2027-01-05T12:00:00Z') }); ok(/original da venda não encontrada/.test(await erroDe(() => svc.emitirDevolucao('dev1')) || ''), 'trava: exige NF original');
    notaOrigem = { status: 'AUTORIZADO', chave: CHAVE_V, numero: 330, criadoEm: new Date(), payloadEnviado: vendaJan2 };
    const refAnt = prisma.notaFiscalApp.findUnique;
    prisma.notaFiscalApp.findUnique = async ({ where }) => where.ref.startsWith('nfd-') ? { status: 'AUTORIZADO' } : notaOrigem;
    DEV = devDe('cnpjIE'); ok(/já está "AUTORIZADO"/.test(await erroDe(() => svc.emitirDevolucao('dev1')) || ''), 'trava: idempotência pela ref nfd-');
    prisma.notaFiscalApp.findUnique = refAnt;

    console.log('\n=== 5. Configuração: leitura segura e regras de forçar ===');
    t('2027-01-02T15:00:00Z');
    cfgRegime = { modo: 'simples', dataVirada: '2027-01-01' };
    n = await svc.montarNotaVenda(ped('cnpjIE')); ok(n.regime_tributario_emitente === 3, 'PRODUÇÃO: forçar "simples" com data >= virada é IGNORADO (sai normal)');
    cfgRegime = { modo: 'normal' }; t('2026-12-15T15:00:00Z');
    n = await svc.montarNotaVenda(ped('cnpjIE')); ok(n.regime_tributario_emitente === 1, 'PRODUÇÃO: forçar "normal" antes da virada é IGNORADO (sai Simples)');
    process.env.FOCUS_NFE_AMBIENTE = 'homologacao';
    n = await svc.montarNotaVenda(ped('cnpjIE')); ok(n.regime_tributario_emitente === 3, 'HOMOLOGAÇÃO: modo "normal" antes da virada é aceito');
    cfgRegime = null;
    n = await svc.montarNotaVenda(ped('cnpjIE'), { regimeForcado: 'normal' }); ok(n.regime_tributario_emitente === 3, 'HOMOLOGAÇÃO: regimeForcado "normal" (rotas de teste) aceito');
    process.env.FOCUS_NFE_AMBIENTE = 'producao';
    n = await svc.montarNotaVenda(ped('cnpjIE'), { regimeForcado: 'normal' }); ok(n.regime_tributario_emitente === 1, 'PRODUÇÃO: regimeForcado "normal" ignorado');
    for (const torto of ['lixo', 123, [], { modo: 'xyz', dataVirada: 'ontem' }, { dataVirada: '2027-13-45' }]) {
        cfgRegime = torto; t('2027-01-02T15:00:00Z');
        n = await svc.montarNotaVenda(ped('cnpjIE')); if (n.regime_tributario_emitente !== 3) ok(false, 'config torta ' + JSON.stringify(torto));
    }
    ok(true, 'regime: valores tortos (lixo/número/array/data inválida) caem no padrão e a nota sai');
    cfgRegime = null;
    cfgReforma = { icmsContribuinte: 'abc', cbs: '', ibsUf: -4, reducao: 500, cst: '99', ncmsComReducao: 'x', pisCofinsCst: null };
    n = await svc.montarNotaVenda(ped('cnpjIE'));
    ok(n.items[0].icms_aliquota === 12 && n.items[0].cbs_aliquota === 10.4 && n.items[0].ibs_uf_aliquota === 0.05 && n.items[0].ibs_uf_percentual_reducao_aliquota === 60, 'reforma: valores tortos caem no padrão (ausência NÃO vira zero)');
    cfgReforma = { icmsContribuinte: 12.5, cbs: 8.8, ibsUf: 0.1, ibsMun: 0, reducao: 60, pisCofinsCst: '08', ncmsComReducao: ['1902.20.00', '21069090'] };
    n = await svc.montarNotaVenda({ ...ped('cnpjIE'), itens: itens3('21069090') });
    ok(n.items[0].icms_aliquota === 12.5 && n.items[0].cbs_aliquota === 8.8 && n.items[0].pis_situacao_tributaria === '08' && n.items[0].ibs_mun_valor === 0, 'reforma configurável: valores novos valem e NCM extra liberado');
    cfgReforma = null;

    console.log('\n=== 6. PIS/Cofins da devolução configurável; venda não muda ===');
    t('2027-01-09T15:00:00Z');
    cfgReforma = { pisCofinsCstDevolucao: '98' };
    const vendaJan3 = await svc.montarNotaVenda(ped('cnpjIE'));
    notaOrigem = { status: 'AUTORIZADO', chave: CHAVE_V, numero: 330, serie: 1, criadoEm: new Date('2027-01-05T15:00:00Z'), payloadEnviado: vendaJan3 };
    DEV = devDe('cnpjIE'); capturado = null; await svc.emitirDevolucao('dev1');
    ok(capturado.items.every(i => i.pis_situacao_tributaria === '98' && i.cofins_situacao_tributaria === '98'), 'devolução usa pisCofinsCstDevolucao da config (98)');
    ok(vendaJan3.items.every(i => i.pis_situacao_tributaria === '49'), 'venda segue com pisCofinsCst (49) — a chave da devolução não a afeta');
    cfgReforma = { pisCofinsCstDevolucao: 'xx' };
    DEV = devDe('cnpjIE'); capturado = null; await svc.emitirDevolucao('dev1');
    ok(capturado.items.every(i => i.pis_situacao_tributaria === '99'), 'pisCofinsCstDevolucao torto cai no padrão 99');
    cfgReforma = null;
    ok(trib.sanearReformaConfig(null).pisCofinsCstDevolucao === '99' && trib.sanearReformaConfig(null).pisCofinsCst === '49', 'padrões do código: venda 49 / devolução 99');

    console.log('\n=== 7. dataVirada: em PRODUÇÃO é sempre 2027-01-01; a da config só vale em HOMOLOGAÇÃO ===');
    process.env.FOCUS_NFE_AMBIENTE = 'producao';
    avisos.length = 0;
    cfgRegime = { modo: 'auto', dataVirada: '2027-03-01' }; t('2027-01-02T15:00:00Z');   // admin tentou ADIAR a virada
    n = await svc.montarNotaVenda(ped('cnpjIE')); ok(n.regime_tributario_emitente === 3, 'PRODUÇÃO: dataVirada adiada na config é IGNORADA (02/01/2027 sai normal)');
    ok(avisosDe(/dataVirada.*ignorada em produ/).length >= 1, 'PRODUÇÃO: ignorar a dataVirada da config é LOGADO (console.warn)');
    cfgRegime = { modo: 'auto', dataVirada: '2026-12-01' }; t('2026-12-15T15:00:00Z');   // admin tentou ANTECIPAR a virada
    n = await svc.montarNotaVenda(ped('cnpjIE')); ok(n.regime_tributario_emitente === 1 && n.items[0].icms_situacao_tributaria === '101', 'PRODUÇÃO: dataVirada antecipada na config é IGNORADA (15/12/2026 sai Simples)');
    cfgRegime = { modo: 'auto', dataVirada: '2027-01-01' }; avisos.length = 0; t('2026-12-15T15:00:00Z');
    n = await svc.montarNotaVenda(ped('cnpjIE')); ok(avisosDe(/dataVirada/).length === 0, 'PRODUÇÃO: dataVirada igual à oficial NÃO gera aviso');
    // a origem (devolução) também usa a data oficial: venda de 15/01/2027 em prod com config "2027-03-01" ainda é NORMAL
    cfgRegime = { modo: 'auto', dataVirada: '2027-03-01' }; t('2027-01-09T15:00:00Z');
    notaOrigem = { status: 'AUTORIZADO', chave: CHAVE_V, numero: 331, serie: 1, criadoEm: new Date('2027-01-05T15:00:00Z'), payloadEnviado: { ...vendaJan3, regime_tributario_emitente: undefined, data_emissao: '2027-01-05T12:00:00-03:00' } };
    DEV = devDe('cnpjIE'); capturado = null; e = await erroDe(() => svc.emitirDevolucao('dev1'));
    ok(e === null && capturado && capturado.regime_tributario_emitente === 3, 'PRODUÇÃO: regime da nota de ORIGEM (sem CRT no payload) também usa a data oficial, não a da config');
    ok(trib.dataViradaEfetiva({ dataVirada: '2027-03-01' }, { homologacao: false }).data === '2027-01-01', 'dataViradaEfetiva: produção -> constante');
    process.env.FOCUS_NFE_AMBIENTE = 'homologacao';
    cfgRegime = { modo: 'auto', dataVirada: '2027-03-01' }; t('2027-01-02T15:00:00Z'); avisos.length = 0;
    n = await svc.montarNotaVenda(ped('cnpjIE')); ok(n.regime_tributario_emitente === 1, 'HOMOLOGAÇÃO: dataVirada da config VALE (02/01/2027 com virada 01/03 sai Simples)');
    ok(avisosDe(/dataVirada/).length === 0, 'HOMOLOGAÇÃO: sem aviso (a config vale)');
    process.env.FOCUS_NFE_AMBIENTE = 'producao'; cfgRegime = null;

    console.log('\n=== 8. Aviso de alíquota padrão: com a chave gravada NÃO avisa; reinício do processo avisa de novo ===');
    svc._resetarAvisoAliquotaPadrao(); avisos.length = 0; t('2027-01-02T15:00:00Z');
    cfgReforma = { cbs: 10.4 };
    await svc.montarNotaVenda(ped('cnpjIE')); ok(avisosDe(/nfe_reforma_aliquotas/).length === 0, 'chave nfe_reforma_aliquotas gravada: sem aviso');
    cfgReforma = null;
    await svc.montarNotaVenda(ped('cnpjIE')); await svc.montarNotaVenda(ped('cpf'));
    ok(avisosDe(/nfe_reforma_aliquotas/).length === 1, 'sem a chave: 1 aviso (e não 1 por nota)');
    t('2026-12-15T15:00:00Z'); svc._resetarAvisoAliquotaPadrao(); avisos.length = 0;
    await svc.montarNotaVenda(ped('cnpjIE')); ok(avisosDe(/nfe_reforma_aliquotas/).length === 0, 'nota de SIMPLES não gera o aviso (alíquotas de IBS/CBS não se aplicam)');


    // ═════════════ RODADA 2 (19/12/2026) ═════════════
    process.env.FOCUS_NFE_AMBIENTE = 'producao'; cfgRegime = null; cfgReforma = null;
    const itensRev = () => [
        { id: 'r1', produtoId: 'p1', quantidade: 3, valor: 12.34, produto: prod(1) },                                              // produção própria -> 5101
        { id: 'r2', produtoId: 'p2', quantidade: 7, valor: 8.9, produto: prod(2, { nfeRevenda: true, nfeCest: '1707900' }) },    // revenda com CEST cadastrado -> 5102, SEM cest em 2027
    ];
    const pedRev = (cli) => ({ ...ped(cli), itens: itensRev() });

    console.log('\n=== 9. Base do IBS/CBS EXCLUI o ICMS (LC 214/2025 art. 12 §2º) ===');
    t('2027-01-02T15:00:00Z');
    for (const [nome, cli, aliq] of [['CNPJ com IE (12%)', 'cnpjIE', 12], ['CPF (17%)', 'cpf', 17], ['CNPJ sem IE (17%)', 'cnpjSemIE', 17]]) {
        n = await svc.montarNotaVenda(pedRev(cli));
        console.log(`  ${nome}: ` + n.items.map(i => `bruto ${i.valor_bruto} | vBC ICMS ${i.icms_base_calculo} vICMS ${i.icms_valor} | vBC IBS/CBS ${i.ibs_cbs_base_calculo} CBS ${i.cbs_valor} IBS ${i.ibs_valor_total}`).join(' || '));
        ok(n.items.every(i => i.icms_base_calculo === i.valor_bruto), `${nome}: base do ICMS = valor do item`);
        ok(n.items.every(i => i.ibs_cbs_base_calculo === r2(i.valor_bruto - i.icms_valor)), `${nome}: base do IBS/CBS = valor do item - ICMS do item`);
        ok(n.items.every(i => i.cbs_valor === r2(i.ibs_cbs_base_calculo * 4.16 / 100)), `${nome}: CBS calculada sobre a base SEM ICMS (efetiva 4,16%)`);
        ok(n.items.every(i => i.ibs_uf_valor === r2(i.ibs_cbs_base_calculo * 0.02 / 100) && i.ibs_mun_valor === r2(i.ibs_cbs_base_calculo * 0.02 / 100)), `${nome}: IBS UF/Mun sobre a base SEM ICMS`);
    }
    // interruptor: baixa a base volta ao valor do item, sem deploy
    cfgReforma = { baseIbsCbsExcluiIcms: false };
    n = await svc.montarNotaVenda(pedRev('cnpjIE'));
    ok(n.items.every(i => i.ibs_cbs_base_calculo === i.valor_bruto && i.icms_base_calculo === i.valor_bruto), 'baseIbsCbsExcluiIcms=false: base do IBS/CBS volta a ser o valor do item');
    cfgReforma = { baseIbsCbsExcluiIcms: 'talvez' };
    n = await svc.montarNotaVenda(pedRev('cnpjIE'));
    ok(n.items.every(i => i.ibs_cbs_base_calculo === r2(i.valor_bruto - i.icms_valor)), 'baseIbsCbsExcluiIcms torto cai no padrão (true: exclui o ICMS)');
    cfgReforma = null;
    // devolução espelhada também exclui o ICMS
    t('2027-01-05T15:00:00Z');
    const vendaB = await svc.montarNotaVenda(ped('cnpjIE'));
    notaOrigem = { status: 'AUTORIZADO', chave: CHAVE_V, numero: 340, serie: 1, criadoEm: new Date('2027-01-05T15:00:00Z'), payloadEnviado: vendaB };
    t('2027-01-09T15:00:00Z');
    DEV = devDe('cnpjIE'); capturado = null; await svc.emitirDevolucao('dev1');
    ok(capturado.items.every(i => i.ibs_cbs_base_calculo === r2(i.valor_bruto - i.icms_valor) && i.icms_base_calculo === i.valor_bruto), 'DEVOLUÇÃO espelhada: base do IBS/CBS = valor do item - ICMS');

    console.log('\n=== 10. CFOP e CEST no regime normal ===');
    t('2027-01-02T15:00:00Z');
    n = await svc.montarNotaVenda(pedRev('cnpjIE'));
    ok(n.items[0].cfop === '5101' && n.items[1].cfop === '5102', 'venda: produção própria 5101 / revenda 5102');
    ok(n.items.every(i => !('cest' in i)), 'regime normal: NENHUM item leva cest (sem ICMS-ST), mesmo com nfeCest no produto');
    notaOrigem = { status: 'AUTORIZADO', chave: CHAVE_V, numero: 341, serie: 1, criadoEm: new Date('2027-01-02T15:00:00Z'), payloadEnviado: n };
    t('2027-01-09T15:00:00Z');
    DEV = { ...devDe('cnpjIE'), itens: itensRev().map(i => ({ id: 'd' + i.id, produtoId: i.produtoId, quantidade: 1, valorUnitario: i.valor, produto: i.produto })) };
    capturado = null; await svc.emitirDevolucao('dev1');
    ok(capturado.items[0].cfop === '1201' && capturado.items[1].cfop === '1202', 'devolução: produção própria 1201 / revenda 1202');
    ok(capturado.items.every(i => !('cest' in i)), 'devolução em regime normal: sem cest');
    // interestadual (6101/6102 e 2201/2202) segue em FALHA FECHADA
    t('2027-01-02T15:00:00Z');
    e = await erroDe(() => svc.montarNotaVenda(pedRev('cnpjPR'))); ok(/outro estado/.test(e || ''), 'venda interestadual (6101/6102) segue em falha fechada');
    // Simples: CEST continua saindo como sempre
    t('2026-12-15T15:00:00Z');
    n = await svc.montarNotaVenda(pedRev('cnpjIE'));
    ok(!('cest' in n.items[0]) && n.items[1].cest === '1707900' && n.items[1].cfop === '5102', 'SIMPLES (dez/2026): revenda 5102 continua com cest 1707900');

    console.log('\n=== 11. PIS/Cofins 07/08 aceitos pela configuração (venda e devolução) ===');
    t('2027-01-02T15:00:00Z');
    for (const cst of ['07', '08', '49']) {
        cfgReforma = { pisCofinsCst: cst };
        n = await svc.montarNotaVenda(pedRev('cnpjIE'));
        ok(n.items.every(i => i.pis_situacao_tributaria === cst && i.cofins_situacao_tributaria === cst), `venda: config pisCofinsCst "${cst}" vale`);
    }
    cfgReforma = { pisCofinsCstDevolucao: '08' };
    notaOrigem = { status: 'AUTORIZADO', chave: CHAVE_V, numero: 340, serie: 1, criadoEm: new Date('2027-01-05T15:00:00Z'), payloadEnviado: vendaB };
    t('2027-01-09T15:00:00Z');
    DEV = devDe('cnpjIE'); capturado = null; await svc.emitirDevolucao('dev1');
    ok(capturado.items.every(i => i.pis_situacao_tributaria === '08' && i.cofins_situacao_tributaria === '08'), 'devolução: config pisCofinsCstDevolucao "08" vale');
    cfgReforma = null;

    console.log('\n=== 12. Validação estrita da tela de ajuste (validarReformaConfig) ===');
    const atual = trib.sanearReformaConfig(null);
    const v = (b) => trib.validarReformaConfig(b, atual);
    ok(v({ icmsContribuinte: 0 }).ok === false && v({ icmsConsumidorFinal: '0' }).ok === false && v({ icmsContribuinte: 1 }).ok === true, 'ICMS zero (nota sem imposto) é RECUSADO; mínimo 1');
    ok(['1e1', '0x10', '1e-1', '.5', '+12', '1_0'].every(x => v({ cbs: x }).ok === false), 'notação científica / hexadecimal / formatos esquisitos são RECUSADOS nos numéricos');
    ok(v({ cbs: '10,4' }).valor.cbs === 10.4 && v({ cbs: 10.4 }).valor.cbs === 10.4, 'vírgula e ponto decimais continuam valendo');
    ok(trib.sanearReformaConfig({ icmsContribuinte: 0 }).icmsContribuinte === trib.REFORMA_PADRAO.icmsContribuinte, 'leitura: ICMS 0 gravado antes cai no padrão (nunca emite sem ICMS)');
    ok(v({ cbs: 'abc' }).ok === false && v({ cbs: '' }).ok === false && v({ cbs: -1 }).ok === false && v({ cbs: 31 }).ok === false, 'número torto / vazio / fora da faixa é RECUSADO (nunca vira zero nem padrão)');
    ok(v({ cst: '20' }).ok === false && v({ cClassTrib: '2000' }).ok === false && v({ pisCofinsCst: '4' }).ok === false && v({ pisCofinsCst: '10' }).ok === false, 'CST/cClassTrib com tamanho errado e CST de PIS inexistente são recusados');
    ok(v({ ncmsComReducao: ['1902.20.00', '123'] }).ok === false && v({ ncmsComReducao: [] }).ok === false && v({ ncmsComReducao: 'abc' }).ok === false, 'NCM com menos de 8 dígitos / lista vazia / lixo são recusados');
    ok(v({ baseIbsCbsExcluiIcms: 'sim' }).ok === false && v({ foo: 1 }).ok === false && v({}).ok === false, 'booleano torto, campo desconhecido e corpo vazio são recusados');
    const bom = v({ cbs: '8,8', ncmsComReducao: '1902.20.00\n2106.90.90', pisCofinsCst: '07', baseIbsCbsExcluiIcms: false });
    ok(bom.ok && bom.valor.cbs === 8.8 && bom.valor.ncmsComReducao.join() === '19022000,21069090' && bom.valor.pisCofinsCst === '07' && bom.valor.baseIbsCbsExcluiIcms === false && bom.valor.reducao === 60, 'corpo válido: só os campos enviados mudam; os demais mantêm o valor atual');

    console.log('\n=== 13. regimeDaNotaOrigem respeita homologação (dataVirada da config) ===');
    // homologação com virada em 01/03/2027; devolução emitida em 10/03/2027 (normal) de nota de 05/01/2027 SEM CRT no payload => origem Simples
    process.env.FOCUS_NFE_AMBIENTE = 'homologacao';
    cfgRegime = { modo: 'auto', dataVirada: '2027-03-01' }; t('2027-03-10T15:00:00Z');
    notaOrigem = { status: 'AUTORIZADO', chave: CHAVE_V, numero: 342, serie: 1, criadoEm: new Date('2027-01-05T15:00:00Z'), payloadEnviado: { data_emissao: '2027-01-05T12:00:00-03:00' } };
    DEV = devDe('cnpjIE'); ultimoErroGravado = null;
    e = await erroDe(() => svc.emitirDevolucao('dev1'));
    ok(/emitida no Simples/.test(e || ''), 'HOMOLOGAÇÃO: a data de virada da config vale também para classificar a nota de ORIGEM (nota de jan/2027 = Simples)');
    process.env.FOCUS_NFE_AMBIENTE = 'producao'; cfgRegime = null;

    console.log('\n=== 14. CNPJ sem IE: isento (alíquota própria) e trava da nota (chave cadastro_ie_config) ===');
    cfgRegime = null; cfgReforma = null; cfgIe = null;
    t('2027-01-05T15:00:00Z');
    // 14a: isento = 17% por padrão (herda o do CPF); com `icmsIsento` gravado vale o novo; CPF e CNPJ com IE não mudam
    n = await svc.montarNotaVenda(ped('cnpjIsento'));
    ok(n.items.every(i => i.icms_aliquota === 17), 'ISENTO: ICMS 17% por padrão');
    ok(n.indicador_inscricao_estadual_destinatario === 2 && !('inscricao_estadual_destinatario' in n), 'ISENTO: payload do destinatário intocado (indicador 2, sem tag de IE)');
    cfgReforma = { icmsConsumidorFinal: 18 };
    n = await svc.montarNotaVenda(ped('cnpjIsento')); ok(n.items.every(i => i.icms_aliquota === 18), 'ISENTO sem `icmsIsento` gravado HERDA o ICMS do CPF (18%) — igual a hoje');
    cfgReforma = { icmsIsento: 12 };
    n = await svc.montarNotaVenda(ped('cnpjIsento')); ok(n.items.every(i => i.icms_aliquota === 12), 'ISENTO com `icmsIsento` = 12 sai a 12%');
    n = await svc.montarNotaVenda(ped('cnpjNaoContr')); ok(n.items.every(i => i.icms_aliquota === 12), 'CNPJ sem IE (NAO_CONTRIBUINTE, pendente) usa a MESMA alíquota do isento');
    n = await svc.montarNotaVenda(ped('cpf')); ok(n.items.every(i => i.icms_aliquota === 17), 'CPF NÃO é afetado por `icmsIsento` (17%)');
    n = await svc.montarNotaVenda(ped('cnpjIE')); ok(n.items.every(i => i.icms_aliquota === 12), 'CNPJ com IE NÃO é afetado por `icmsIsento` (12%)');
    // devolução espelha a nota original do isento (12%) mesmo depois de a config mudar
    const vendaIsento = await svc.montarNotaVenda(ped('cnpjIsento'));
    notaOrigem = { status: 'AUTORIZADO', chave: CHAVE_V, numero: 350, serie: 1, criadoEm: new Date('2027-01-05T15:00:00Z'), payloadEnviado: vendaIsento };
    cfgReforma = { icmsIsento: 20 }; t('2027-01-09T15:00:00Z');
    DEV = devDe('cnpjIsento'); capturado = null; await svc.emitirDevolucao('dev1');
    ok(capturado.items.every(i => i.icms_aliquota === 12), 'devolução do ISENTO espelha a alíquota da nota original (12%), não a da config atual (20%)');
    cfgReforma = null;

    // 14b: chave DESLIGADA (padrão) — CNPJ pendente emite exatamente como hoje (venda e devolução)
    t('2027-01-05T15:00:00Z'); cfgIe = null;
    n = await svc.montarNotaVenda(ped('cnpjSemIE'));
    ok(n.indicador_inscricao_estadual_destinatario === 2 && n.items.every(i => i.icms_aliquota === 17), 'chave DESLIGADA: CNPJ sem IE emite como sempre (indicador 2, 17%)');
    cfgIe = { exigirNaNota: false };
    n = await svc.montarNotaVenda(ped('cnpjNaoContr')); ok(!!n.items.length, 'chave explicitamente false: também emite');
    const vendaPend = await svc.montarNotaVenda(ped('cnpjSemIE'));
    notaOrigem = { status: 'AUTORIZADO', chave: CHAVE_V, numero: 351, serie: 1, criadoEm: new Date('2027-01-05T15:00:00Z'), payloadEnviado: vendaPend };
    t('2027-01-09T15:00:00Z');
    DEV = devDe('cnpjSemIE'); capturado = null; await svc.emitirDevolucao('dev1');
    ok(capturado && capturado.items.every(i => i.icms_aliquota === 17), 'chave DESLIGADA: devolução de CNPJ sem IE sai como sempre');

    // 14c: chave LIGADA — pendente é recusado; IE, isento e CPF seguem
    cfgIe = { exigirNaNota: true }; t('2027-01-05T15:00:00Z');
    const MSG = /Cliente "CLIENTE TESTE LTDA" com CNPJ sem inscrição estadual: preencha a inscrição ou marque como isento no cadastro/;
    for (const cli of ['cnpjSemIE', 'cnpjNaoContr']) {
        e = await erroDe(() => svc.montarNotaVenda(ped(cli))); console.log(`  venda ${cli}: ${e}`);
        ok(MSG.test(e || ''), `chave LIGADA: venda de ${cli} é recusada com a mensagem`);
    }
    // bonificação: em regime normal ela já falha fechada (aguardando a contabilidade); a trava da IE é provada em dezembro (Simples)
    t('2026-12-20T15:00:00Z');
    e = await erroDe(() => svc.montarNotaBonificacao(ped('cnpjSemIE', { bonificacao: true }))); ok(MSG.test(e || ''), 'chave LIGADA: bonificação de CNPJ sem IE é recusada com a mensagem (dezembro/Simples)');
    cfgIe = null; n = await svc.montarNotaBonificacao(ped('cnpjSemIE', { bonificacao: true })); ok(n.indicador_inscricao_estadual_destinatario === 2, 'chave desligada: a mesma bonificação emite como sempre');
    cfgIe = { exigirNaNota: true }; t('2027-01-05T15:00:00Z');
    for (const [cli, ind] of [['cnpjIE', 1], ['cnpjIsento', 2], ['cpf', 9]]) {
        n = await svc.montarNotaVenda(ped(cli)); ok(n.indicador_inscricao_estadual_destinatario === ind, `chave LIGADA: ${cli} segue emitindo (indicador ${ind})`);
    }
    // devolução de venda: recusa, motivo gravado na NotaFiscalApp (aba Devoluções), travas do processo sensível intactas
    t('2027-01-09T15:00:00Z');
    DEV = devDe('cnpjSemIE'); ultimoErroGravado = null; capturado = null;
    e = await erroDe(() => svc.emitirDevolucao('dev1')); console.log('  devolução cnpjSemIE: ' + e);
    ok(MSG.test(e || ''), 'chave LIGADA: devolução de CNPJ sem IE é recusada com a mensagem');
    ok(ultimoErroGravado === e, 'chave LIGADA: motivo GRAVADO na NotaFiscalApp (aba Devoluções mostra "Rejeitada: …" e oferece reemitir)');
    ok(capturado === null, 'chave LIGADA: nada foi enviado/gravado como payload');
    DEV = devDe('cnpjIsento'); notaOrigem = { ...notaOrigem, payloadEnviado: vendaIsento }; capturado = null; await svc.emitirDevolucao('dev1');
    ok(capturado && capturado.indicador_inscricao_estadual_destinatario === 2, 'chave LIGADA: devolução do ISENTO emite normalmente');
    DEV = devDe('cnpjIE'); notaOrigem = { ...notaOrigem, payloadEnviado: await (async () => { t('2027-01-05T15:00:00Z'); const v = await svc.montarNotaVenda(ped('cnpjIE')); t('2027-01-09T15:00:00Z'); return v; })() }; capturado = null; await svc.emitirDevolucao('dev1');
    ok(capturado && capturado.indicador_inscricao_estadual_destinatario === 1, 'chave LIGADA: devolução de CNPJ com IE emite normalmente');
    DEV = devDe('cnpjSemIE', { especial: true }); ok(/especial/i.test(await erroDe(() => svc.emitirDevolucao('dev1')) || ''), 'chave LIGADA: trava "especial nunca emite" segue valendo (vem antes da IE)');
    DEV = devDe('cnpjSemIE'); DEV.status = 'REVERTIDA'; ok(/revertida/i.test(await erroDe(() => svc.emitirDevolucao('dev1')) || ''), 'chave LIGADA: trava "só ATIVA" segue valendo');
    // devolução de bonificação com a chave ligada: o motivo também fica gravado
    t('2026-12-20T15:00:00Z'); process.env.FOCUS_NFE_AMBIENTE = 'homologacao';
    const bonSimples = { id: 'nb2', pedidoId: 'ped1', status: 'AUTORIZADO', tipo: 'BONIFICACAO', chave: CHAVE_V, numero: 360, serie: 1, criadoEm: new Date('2026-12-14T15:00:00Z'), payloadEnviado: { items: [] } };
    notaBonif = bonSimples;
    DEV = { id: 'dev3', numero: 9, status: 'ATIVA', tipo: 'ESPECIAL', notaDevolucaoCA: null, cliente: CLI.cnpjSemIE, itens: itens3().map(i => ({ id: 'd' + i.id, produtoId: i.produtoId, quantidade: 1, valorUnitario: i.valor, produto: i.produto })), pedidoOriginal: { ...ped('cnpjSemIE', { bonificacao: true }), especial: false } };
    ultimoErroGravado = null;
    e = await erroDe(() => svc.emitirDevolucao('dev3')); console.log('  devolução de bonificação cnpjSemIE: ' + e);
    ok(MSG.test(e || '') && ultimoErroGravado === e, 'chave LIGADA: devolução de BONIFICAÇÃO de CNPJ sem IE recusada e motivo gravado');
    notaBonif = null; process.env.FOCUS_NFE_AMBIENTE = 'producao'; cfgIe = null; cfgReforma = null;
    // chave ilegível = desligada (fail-open): erro ao ler NÃO derruba a emissão
    const lerOrig = prisma.appConfig.findUnique;
    prisma.appConfig.findUnique = async (a) => { if (a.where.key === 'cadastro_ie_config') throw new Error('banco fora'); return lerOrig(a); };
    const errOrig = console.error; console.error = () => {};
    t('2027-01-05T15:00:00Z');
    n = await svc.montarNotaVenda(ped('cnpjSemIE'));
    console.error = errOrig; prisma.appConfig.findUnique = lerOrig;
    ok(n.items.length === 3, 'chave ilegível = DESLIGADA (fail-open): a nota sai');

    console.log(falhas ? `\nRESULTADO: ${falhas} FALHA(S)` : '\nRESULTADO: tudo certo');
    process.exit(falhas ? 1 : 0);
})().catch(err => { console.error('ERRO NO TESTE:', err); process.exit(2); });
