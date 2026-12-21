// Regra do dono (21/12/2026): "não pode cadastrar um CNPJ sem IE — ou tem inscrição estadual ou é ISENTO".
// Cobre: regra pura (utils/cadastroFiscal), trava do CADASTRO (controller criar/atualizar), trava da NOTA
// (chave `cadastro_ie_config`, nasce DESLIGADA), alíquota do isento e as rotas novas de configuração.
// Prisma sempre mockado — nada toca banco.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-jwt-0123456789abcdef';

const R = (rel) => path.join(__dirname, '..', rel);
const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const { buildApp } = require('./helpers/testApp');
const { startTestServer } = require('./helpers/httpServer');
const cf = require('../utils/cadastroFiscal');
const trib = require('../services/nfeTributacaoService');

const CNPJ = '11.222.333/0001-81';
const CNPJ_ALFA = '12.ABC.345/01DE-35';
const CPF = '123.456.789-09';

// ── regra pura ───────────────────────────────────────────────────────────────────────────────────────────
test('normalizarIndicadorIe: sem acento, caixa alta, espaço/hífen vira _; ISENTO = CONTRIBUINTE_ISENTO; vazio = null', () => {
    assert.equal(cf.normalizarIndicadorIe('NAO CONTRIBUINTE'), 'NAO_CONTRIBUINTE');
    assert.equal(cf.normalizarIndicadorIe('Não contribuinte'), 'NAO_CONTRIBUINTE');
    assert.equal(cf.normalizarIndicadorIe('nao-contribuinte'), 'NAO_CONTRIBUINTE');
    assert.equal(cf.normalizarIndicadorIe('isento'), 'CONTRIBUINTE_ISENTO');
    assert.equal(cf.normalizarIndicadorIe('ISENTO'), 'CONTRIBUINTE_ISENTO');
    assert.equal(cf.normalizarIndicadorIe('Contribuinte Isento'), 'CONTRIBUINTE_ISENTO');
    assert.equal(cf.normalizarIndicadorIe('contribuinte-isento'), 'CONTRIBUINTE_ISENTO');
    assert.equal(cf.normalizarIndicadorIe('CONTRIBUINTE'), 'CONTRIBUINTE');
    for (const v of [null, undefined, '', '   ']) assert.equal(cf.normalizarIndicadorIe(v), null);
});

test('statusIeCliente: CPF / COM_IE / ISENTO / PENDENTE (IE numérica prevalece; CNPJ alfanumérico conta como CNPJ)', () => {
    assert.equal(cf.statusIeCliente({ Documento: CPF }), 'CPF');
    assert.equal(cf.statusIeCliente({ Documento: CPF, Indicador_Inscricao_Estadual: 'NAO_CONTRIBUINTE' }), 'CPF');
    assert.equal(cf.statusIeCliente({ Documento: CNPJ, fiscal: { inscricaoEstadual: '255372744' } }), 'COM_IE');
    assert.equal(cf.statusIeCliente({ Documento: CNPJ, fiscal: { inscricaoEstadual: '255.372.744' }, Indicador_Inscricao_Estadual: 'NAO_CONTRIBUINTE' }), 'COM_IE', 'a IE numérica prevalece sobre o indicador');
    assert.equal(cf.statusIeCliente({ Documento: CNPJ, Inscricao_Estadual: '255372744' }), 'COM_IE', 'forma achatada (Inscricao_Estadual) também vale');
    assert.equal(cf.statusIeCliente({ Documento: CNPJ, Indicador_Inscricao_Estadual: 'CONTRIBUINTE_ISENTO' }), 'ISENTO');
    assert.equal(cf.statusIeCliente({ Documento: CNPJ, Indicador_Inscricao_Estadual: 'Isento', fiscal: { inscricaoEstadual: '' } }), 'ISENTO');
    for (const ind of [null, '', 'NAO_CONTRIBUINTE', 'CONTRIBUINTE', 'lixo']) {
        assert.equal(cf.statusIeCliente({ Documento: CNPJ, Indicador_Inscricao_Estadual: ind, fiscal: { inscricaoEstadual: null } }), 'PENDENTE', `indicador ${JSON.stringify(ind)} sem IE`);
    }
    assert.equal(cf.statusIeCliente({ Documento: CNPJ, fiscal: null }), 'PENDENTE');
    assert.equal(cf.statusIeCliente({ Documento: CNPJ_ALFA }), 'PENDENTE', 'CNPJ alfanumérico sem IE também é pendente');
    assert.equal(cf.statusIeCliente({ Documento: CNPJ_ALFA, Indicador_Inscricao_Estadual: 'CONTRIBUINTE_ISENTO' }), 'ISENTO');
    assert.equal(cf.statusIeCliente({ Documento: null }), 'CPF', 'sem documento a regra de IE não se aplica (documento ausente tem mensagem própria)');
});

test('ieNota: { ok, motivo, status } — só PENDENTE tem ok:false e a mensagem', () => {
    assert.deepEqual(cf.ieNota({ Documento: CPF }), { ok: true, motivo: null, status: 'CPF' });
    assert.deepEqual(cf.ieNota({ Documento: CNPJ, fiscal: { inscricaoEstadual: '1234567' } }), { ok: true, motivo: null, status: 'COM_IE' });
    assert.deepEqual(cf.ieNota({ Documento: CNPJ, Indicador_Inscricao_Estadual: 'CONTRIBUINTE_ISENTO' }), { ok: true, motivo: null, status: 'ISENTO' });
    assert.deepEqual(cf.ieNota({ Documento: CNPJ, fiscal: null }), { ok: false, motivo: cf.MSG_CNPJ_SEM_IE, status: 'PENDENTE' });
    assert.equal(cf.MSG_CNPJ_SEM_IE, 'Cliente com CNPJ sem inscrição estadual: preencha a inscrição ou marque como isento no cadastro');
});

test('validarIeCnpjNoCadastro — cadastro novo: bloqueia CNPJ sem IE e sem isento; libera CPF, CNPJ com IE e isento', () => {
    const v = (estado) => cf.validarIeCnpjNoCadastro(estado, null);
    assert.equal(v({ Documento: CNPJ }), cf.MSG_CNPJ_SEM_IE);
    assert.equal(v({ Documento: CNPJ, Indicador_Inscricao_Estadual: 'NAO_CONTRIBUINTE' }), cf.MSG_CNPJ_SEM_IE);
    assert.equal(v({ Documento: CNPJ, Indicador_Inscricao_Estadual: 'CONTRIBUINTE' }), cf.MSG_CNPJ_SEM_IE, 'contribuinte SEM número é incoerente');
    assert.equal(v({ Documento: CNPJ_ALFA }), cf.MSG_CNPJ_SEM_IE);
    assert.equal(v({ Documento: CPF }), null);
    assert.equal(v({ Documento: CNPJ, Inscricao_Estadual: '255372744' }), null);
    assert.equal(v({ Documento: CNPJ, Indicador_Inscricao_Estadual: 'CONTRIBUINTE_ISENTO' }), null);
});

test('validarIeCnpjNoCadastro — edição: legado sem IE segue salvando; só bloqueia quando documento/IE/indicador MUDAM e fica pendente', () => {
    const salvo = { Documento: CNPJ, Indicador_Inscricao_Estadual: 'NAO_CONTRIBUINTE', Inscricao_Estadual: '' };
    // a ficha manda o formulário inteiro — nada mudou nos 3 campos → passa
    assert.equal(cf.validarIeCnpjNoCadastro({ ...salvo }, salvo), null);
    assert.equal(cf.validarIeCnpjNoCadastro({ ...salvo, Indicador_Inscricao_Estadual: '' }, { ...salvo, Indicador_Inscricao_Estadual: null }), null, '"" e null são o mesmo estado');
    // mudou o indicador e continua pendente → bloqueia
    assert.equal(cf.validarIeCnpjNoCadastro({ ...salvo, Indicador_Inscricao_Estadual: 'CONTRIBUINTE' }, salvo), cf.MSG_CNPJ_SEM_IE);
    // limpou a IE de quem tinha → bloqueia
    const comIe = { Documento: CNPJ, Indicador_Inscricao_Estadual: 'CONTRIBUINTE', Inscricao_Estadual: '255372744' };
    assert.equal(cf.validarIeCnpjNoCadastro({ ...comIe, Inscricao_Estadual: '' }, comIe), cf.MSG_CNPJ_SEM_IE);
    // trocou o documento de CPF para CNPJ sem IE → bloqueia
    assert.equal(cf.validarIeCnpjNoCadastro({ Documento: CNPJ }, { Documento: CPF }), cf.MSG_CNPJ_SEM_IE);
    // resolveu: passou a isento / ganhou IE → passa
    assert.equal(cf.validarIeCnpjNoCadastro({ ...salvo, Indicador_Inscricao_Estadual: 'CONTRIBUINTE_ISENTO' }, salvo), null);
    assert.equal(cf.validarIeCnpjNoCadastro({ ...salvo, Inscricao_Estadual: '255372744' }, salvo), null);
});

test('camposFaltandoParaNota: IE só entra com { comIe: true } (default intocado — os callers não carregam `fiscal`)', () => {
    const cli = { Documento: CNPJ, End_Logradouro: 'R', End_Numero: '1', End_Bairro: 'B', End_Cidade: 'C', End_Estado: 'SC', End_CEP: '89200000' };
    assert.deepEqual(cf.camposFaltandoParaNota(cli), []);
    assert.deepEqual(cf.camposFaltandoParaNota(cli, { comIe: true }), ['inscrição estadual (ou isento)']);
    assert.deepEqual(cf.camposFaltandoParaNota({ ...cli, fiscal: { inscricaoEstadual: '255372744' } }, { comIe: true }), []);
    assert.deepEqual(cf.fiscalApto(cli), { ok: true, faltando: [] });
});

// ── trava do CADASTRO: controller criar / atualizar ──────────────────────────────────────────────────────
function res() {
    const r = { statusCode: 200, body: null };
    r.status = (c) => { r.statusCode = c; return r; };
    r.json = (b) => { r.body = b; return r; };
    return r;
}
const ADMIN = { id: 'u1', nome: 'Admin', permissoes: { admin: true } };

function carregarController(prismaFake) {
    const restaurar = stubModule(R('config/database.js'), prismaFake);
    limparCacheContendo('controllers/clienteController.js', 'services/whatsappClienteService.js', 'services/clienteHistoricoService.js',
        'services/clienteNomeCadastroService.js', 'services/clienteEnderecoHistoricoService.js', 'services/cidadeService.js');
    const ctrl = require(R('controllers/clienteController.js'));
    restaurar();
    return ctrl;
}

const corpoBase = (extra = {}) => ({ Nome: 'Padaria Sol LTDA', NomeFantasia: 'Padaria Sol', Documento: CNPJ, End_Estado: 'SC', Telefone_Celular: '47999998888', ...extra });

test('criar: CNPJ sem IE e sem isento → 400 com campo e código; indicador NAO_CONTRIBUINTE também', async () => {
    // duplicidade devolve cliente existente: se a validação passar, o fluxo chega aqui (409) — prova que NÃO barrou
    const fake = makeMockPrisma({
        appConfig: { findUnique: async () => null },
        cliente: { findUnique: async () => ({ UUID: 'x', Nome: 'Já existe' }) },
    });
    const ctrl = carregarController(fake);
    for (const ind of [undefined, '', 'NAO_CONTRIBUINTE', 'CONTRIBUINTE']) {
        const r = res();
        await ctrl.criar({ user: ADMIN, body: corpoBase({ Indicador_Inscricao_Estadual: ind }) }, r);
        assert.equal(r.statusCode, 400, `indicador ${JSON.stringify(ind)}`);
        assert.equal(r.body.error, cf.MSG_CNPJ_SEM_IE);
        assert.equal(r.body.campo, 'Inscricao_Estadual');
        assert.equal(r.body.codigo, 'CNPJ_SEM_IE');
    }
    // CNPJ alfanumérico sem IE também
    const r2 = res();
    await ctrl.criar({ user: ADMIN, body: corpoBase({ Documento: CNPJ_ALFA }) }, r2);
    assert.equal(r2.statusCode, 400);
    assert.equal(r2.body.codigo, 'CNPJ_SEM_IE');
});

test('criar: CNPJ isento, CNPJ com IE e CPF passam da trava (chegam à checagem de duplicidade = 409)', async () => {
    const fake = makeMockPrisma({
        appConfig: { findUnique: async () => null },
        cliente: { findUnique: async () => ({ UUID: 'x', Nome: 'Já existe' }) },
    });
    const ctrl = carregarController(fake);
    const casos = [
        corpoBase({ Indicador_Inscricao_Estadual: 'CONTRIBUINTE_ISENTO' }),
        corpoBase({ Inscricao_Estadual: '255372744' }),           // SC: 9 dígitos
        { Nome: 'João da Silva', Documento: CPF, End_Estado: 'SC', Telefone_Celular: '47999998888' },
    ];
    for (const body of casos) {
        const r = res();
        await ctrl.criar({ user: ADMIN, body }, r);
        assert.equal(r.statusCode, 409, `esperava passar a trava e cair na duplicidade: ${JSON.stringify(r.body)}`);
    }
});

test('criar: perfil FORNECEDOR puro NÃO passa pela trava de IE (fornecedor fica fora da regra)', async () => {
    const fake = makeMockPrisma({
        appConfig: { findUnique: async () => null },
        cliente: { findUnique: async () => null },
        fornecedor: { findFirst: async () => ({ razaoSocial: 'Já existe forn.' }) },
    });
    const ctrl = carregarController(fake);
    const r = res();
    await ctrl.criar({ user: ADMIN, body: corpoBase({ perfil: 'FORNECEDOR' }) }, r);
    assert.equal(r.statusCode, 409, JSON.stringify(r.body));   // chegou à duplicidade de fornecedor
});

const ATUAL = (extra = {}) => ({
    Documento: '11222333000181', End_Estado: 'SC', Telefone_Celular: null, fiscal: null,
    Nome: 'Padaria Sol LTDA', NomeFantasia: 'Padaria Sol', Ativo: true, Indicador_Inscricao_Estadual: 'NAO_CONTRIBUINTE', whatsapp: null, ...extra,
});

function fakeAtualizar(atual) {
    const gravado = { update: null, fiscal: null };
    const prismaFake = makeMockPrisma({
        appConfig: { findUnique: async () => null },
        cliente: {
            findUnique: async ({ where }) => (where.UUID ? atual : null),   // busca por Documento (duplicidade) não acha outro
            update: async ({ data }) => { gravado.update = data; return { UUID: 'c1', ...atual, ...Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined)) }; },
        },
        clienteFiscal: { upsert: async ({ update }) => { gravado.fiscal = update; return update; } },
        clienteAlteracao: { createMany: async () => ({ count: 0 }) },
        clienteEnderecoLog: { findFirst: async () => null, create: async () => ({}) },
        vendedor: { findUnique: async () => ({ nome: 'Admin' }) },
        auditLog: { create: async () => ({}) },
        regimeTributario: {},
    });
    return { prismaFake, gravado };
}

test('atualizar: legado (NAO_CONTRIBUINTE sem IE) continua salvando observação — a ficha manda o formulário inteiro e nada mudou', async () => {
    const { prismaFake, gravado } = fakeAtualizar(ATUAL());
    const ctrl = carregarController(prismaFake);
    const r = res();
    await ctrl.atualizar({
        user: ADMIN, params: { uuid: 'c1' },
        body: { Observacoes_Gerais: 'Entregar cedo', Documento: CNPJ, Indicador_Inscricao_Estadual: 'NAO_CONTRIBUINTE', Inscricao_Estadual: '' },
    }, r);
    assert.notEqual(r.statusCode, 400, JSON.stringify(r.body));
    assert.equal(gravado.update?.Observacoes_Gerais, 'Entregar cedo');
});

test('atualizar: mudar o indicador de legado sem IE para outro não-isento → 400; para ISENTO ou com IE → salva', async () => {
    const { prismaFake, gravado } = fakeAtualizar(ATUAL());
    const ctrl = carregarController(prismaFake);
    let r = res();
    await ctrl.atualizar({ user: ADMIN, params: { uuid: 'c1' }, body: { Indicador_Inscricao_Estadual: 'CONTRIBUINTE' } }, r);
    assert.equal(r.statusCode, 400);
    assert.equal(r.body.codigo, 'CNPJ_SEM_IE');
    assert.equal(r.body.campo, 'Inscricao_Estadual');
    assert.equal(gravado.update, null, 'nada gravado no 400');

    r = res();
    await ctrl.atualizar({ user: ADMIN, params: { uuid: 'c1' }, body: { Indicador_Inscricao_Estadual: 'CONTRIBUINTE_ISENTO' } }, r);
    assert.notEqual(r.statusCode, 400, JSON.stringify(r.body));
    assert.equal(gravado.update.Indicador_Inscricao_Estadual, 'CONTRIBUINTE_ISENTO');

    r = res();
    await ctrl.atualizar({ user: ADMIN, params: { uuid: 'c1' }, body: { Inscricao_Estadual: '255372744', Indicador_Inscricao_Estadual: 'CONTRIBUINTE' } }, r);
    assert.notEqual(r.statusCode, 400, JSON.stringify(r.body));
    assert.equal(gravado.fiscal.inscricaoEstadual, '255372744');
});

test('atualizar: apagar a IE de quem tinha → 400; trocar CPF por CNPJ sem IE → 400', async () => {
    const comIe = ATUAL({ Indicador_Inscricao_Estadual: 'CONTRIBUINTE', fiscal: { inscricaoEstadual: '255372744' } });
    let ctrl = carregarController(fakeAtualizar(comIe).prismaFake);
    let r = res();
    await ctrl.atualizar({ user: ADMIN, params: { uuid: 'c1' }, body: { Inscricao_Estadual: '' } }, r);
    assert.equal(r.statusCode, 400);
    assert.equal(r.body.codigo, 'CNPJ_SEM_IE');

    const cpf = ATUAL({ Documento: '12345678909', Indicador_Inscricao_Estadual: null, NomeFantasia: null, Nome: 'João da Silva' });
    ctrl = carregarController(fakeAtualizar(cpf).prismaFake);
    r = res();
    await ctrl.atualizar({ user: ADMIN, params: { uuid: 'c1' }, body: { Documento: CNPJ, Nome: 'Padaria Sol LTDA', NomeFantasia: 'Padaria Sol' } }, r);
    assert.equal(r.statusCode, 400);
    assert.equal(r.body.codigo, 'CNPJ_SEM_IE');
});

test('atualizar: CPF segue livre (não tem IE) — editar o CPF não pede nada', async () => {
    const cpf = ATUAL({ Documento: '12345678909', Indicador_Inscricao_Estadual: null, NomeFantasia: null, Nome: 'João da Silva' });
    const { prismaFake, gravado } = fakeAtualizar(cpf);
    const ctrl = carregarController(prismaFake);
    const r = res();
    await ctrl.atualizar({ user: ADMIN, params: { uuid: 'c1' }, body: { Indicador_Inscricao_Estadual: 'NAO_CONTRIBUINTE', Observacoes_Gerais: 'x' } }, r);
    assert.notEqual(r.statusCode, 400, JSON.stringify(r.body));
    assert.equal(gravado.update.Indicador_Inscricao_Estadual, 'NAO_CONTRIBUINTE');
});

// ── chave da NOTA (nasce DESLIGADA) ──────────────────────────────────────────────────────────────────────
test('chave cadastro_ie_config: nasce desligada; só `exigirNaNota === true` liga; erro ao ler = desligada (fail-open)', async () => {
    const cfgSvc = require('../services/cadastroIeConfigService');
    assert.equal(cfgSvc.CHAVE, 'cadastro_ie_config');
    assert.deepEqual(cfgSvc.normalizarCfg(null), { exigirNaNota: false });
    assert.deepEqual(cfgSvc.normalizarCfg({ exigirNaNota: 'true' }), { exigirNaNota: false }, 'texto "true" não liga');
    assert.deepEqual(cfgSvc.normalizarCfg({ exigirNaNota: true }), { exigirNaNota: true });
    assert.deepEqual(cfgSvc.normalizarCfg([true]), { exigirNaNota: false });

    let valor = null; let falha = false;
    const restaurar = stubModule(R('config/database.js'), makeMockPrisma({
        appConfig: { findUnique: async () => { if (falha) throw new Error('banco fora'); return valor === null ? null : { value: valor }; } },
    }));
    limparCacheContendo('services/cadastroIeConfigService.js');
    const svc = require(R('services/cadastroIeConfigService.js'));
    restaurar();
    assert.deepEqual(await svc.lerConfigFresca(), { exigirNaNota: false });
    valor = { exigirNaNota: true };
    assert.deepEqual(await svc.lerConfigFresca(), { exigirNaNota: true });
    falha = true;
    const logOrig = console.error; console.error = () => {};
    try { assert.deepEqual(await svc.lerConfigFresca(), { exigirNaNota: false }, 'fail-open'); } finally { console.error = logOrig; }
});

// ── trava da NOTA: venda / bonificação (montarNota*) com a chave ligada/desligada ────────────────────────
function carregarEmissao(estado) {
    const fake = makeMockPrisma({
        appConfig: {
            findUnique: async ({ where }) => {
                if (where.key === 'cadastro_ie_config') return estado.chave === undefined ? null : { value: estado.chave };
                if (where.key === 'focus_nfe_config') return { value: { aliquotaCreditoSimples: 3.82, ncmPadrao: '19022000', textosLegais: [] } };
                return null;
            },
        },
    });
    const restaurar = stubModule(R('config/database.js'), fake);
    limparCacheContendo('services/focusNfeEmissaoService.js', 'services/cadastroIeConfigService.js');
    const svc = require(R('services/focusNfeEmissaoService.js'));
    restaurar();
    return svc;
}
const cliBase = { Nome: 'CLIENTE TESTE LTDA', NomeFantasia: 'Fantasia', End_Logradouro: 'Rua A', End_Numero: '10', End_Bairro: 'Centro', End_Cidade: 'Joinville', End_Estado: 'SC', End_CEP: '89200000' };
const prod = { id: 'p1', codigo: '101', nome: 'Produto 1', ncm: '19022000', unidade: 'PT', nfeRevenda: false };
const pedido = (cliente, extra = {}) => ({ id: 'ped1', numero: 1, observacoes: null, cliente, itens: [{ id: 'i1', produtoId: 'p1', quantidade: 2, valor: 10, produto: prod }], tipoPagamento: 'DINHEIRO', qtdParcelas: 1, intervaloDias: 0, dataVenda: new Date('2026-12-20T15:00:00Z'), ...extra });
const CLI = {
    comIe: { ...cliBase, Documento: '11222333000181', fiscal: { inscricaoEstadual: '255372744' } },
    semIe: { ...cliBase, Documento: '11222333000181', Indicador_Inscricao_Estadual: 'NAO_CONTRIBUINTE', fiscal: { inscricaoEstadual: '' } },
    isento: { ...cliBase, Documento: '11222333000181', Indicador_Inscricao_Estadual: 'CONTRIBUINTE_ISENTO', fiscal: null },
    cpf: { ...cliBase, Nome: 'JOAO', NomeFantasia: null, Documento: '12345678909', fiscal: null },
};
const erroDe = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };

test('nota com a chave DESLIGADA (padrão): CNPJ sem IE sai como sempre (indicador 2, sem tag de IE) — nada muda', async () => {
    const svc = carregarEmissao({});
    const n = await svc.montarNotaVenda(pedido(CLI.semIe));
    assert.equal(n.indicador_inscricao_estadual_destinatario, 2);
    assert.ok(!('inscricao_estadual_destinatario' in n));
    const b = await svc.montarNotaBonificacao(pedido(CLI.semIe, { bonificacao: true }));
    assert.equal(b.indicador_inscricao_estadual_destinatario, 2);
});

test('nota com a chave LIGADA: CNPJ pendente é recusado (venda e bonificação) com a mensagem e o código IE_CNPJ', async () => {
    const svc = carregarEmissao({ chave: { exigirNaNota: true } });
    for (const montar of [() => svc.montarNotaVenda(pedido(CLI.semIe)), () => svc.montarNotaBonificacao(pedido(CLI.semIe, { bonificacao: true }))]) {
        const e = await erroDe(montar);
        assert.ok(e, 'deveria recusar');
        assert.equal(e.codigo, 'IE_CNPJ');
        assert.match(e.message, /Cliente "CLIENTE TESTE LTDA" com CNPJ sem inscrição estadual: preencha a inscrição ou marque como isento no cadastro/);
    }
});

test('nota com a chave LIGADA: CNPJ com IE, ISENTO e CPF seguem emitindo — payload do isento INTOCADO (indicador 2, sem IE)', async () => {
    const svc = carregarEmissao({ chave: { exigirNaNota: true } });
    const comIe = await svc.montarNotaVenda(pedido(CLI.comIe));
    assert.equal(comIe.indicador_inscricao_estadual_destinatario, 1);
    assert.equal(comIe.inscricao_estadual_destinatario, '255372744');
    const isento = await svc.montarNotaVenda(pedido(CLI.isento));
    assert.equal(isento.indicador_inscricao_estadual_destinatario, 2);
    assert.ok(!('inscricao_estadual_destinatario' in isento));
    const cpf = await svc.montarNotaVenda(pedido(CLI.cpf));
    assert.equal(cpf.indicador_inscricao_estadual_destinatario, 9);
});

test('nota com a chave LIGADA: a mensagem de endereço incompleto continua vindo ANTES da de IE (texto de sempre)', async () => {
    const svc = carregarEmissao({ chave: { exigirNaNota: true } });
    const e = await erroDe(() => svc.montarNotaVenda(pedido({ ...CLI.semIe, End_Bairro: null })));
    assert.match(e.message, /com cadastro incompleto para a nota: falta bairro/);
    assert.equal(e.codigo, undefined);
});

// ── alíquota do isento ───────────────────────────────────────────────────────────────────────────────────
test('alíquota: CPF = icmsConsumidorFinal; CNPJ com IE = icmsContribuinte; CNPJ sem IE = icmsIsento (herda o do CPF se ausente)', () => {
    const r = trib.sanearReformaConfig(null);
    assert.equal(r.icmsIsento, 17);
    assert.equal(trib.aliquotaIcms({ ehCPF: true, temIE: false }, r), 17);
    assert.equal(trib.aliquotaIcms({ ehCPF: false, temIE: true }, r), 12);
    assert.equal(trib.aliquotaIcms({ ehCPF: false, temIE: false }, r), 17);

    const herda = trib.sanearReformaConfig({ icmsConsumidorFinal: 18 });
    assert.equal(herda.icmsIsento, 18, 'ausente → herda o do CPF (comportamento de hoje)');
    assert.equal(herda.icmsIsentoHerdado, true);

    const proprio = trib.sanearReformaConfig({ icmsConsumidorFinal: 18, icmsIsento: 12 });
    assert.equal(proprio.icmsIsento, 12);
    assert.equal(proprio.icmsIsentoHerdado, false);
    assert.equal(trib.aliquotaIcms({ ehCPF: false, temIE: false }, proprio), 12);
    assert.equal(trib.aliquotaIcms({ ehCPF: true, temIE: false }, proprio), 18);

    // tortos/zero caem na herança — nunca zero em silêncio
    for (const torto of [0, '0', 'abc', '', null, 99]) {
        assert.equal(trib.sanearReformaConfig({ icmsConsumidorFinal: 18, icmsIsento: torto }).icmsIsento, 18, `icmsIsento=${JSON.stringify(torto)}`);
    }
    // reforma montada à mão (sem icmsIsento) cai no do CPF
    assert.equal(trib.aliquotaIcms({ ehCPF: false, temIE: false }, { icmsContribuinte: 12, icmsConsumidorFinal: 19 }), 19);
});

test('PUT: icmsIsento é validado (1–30); mexer só no ICMS do CPF NÃO congela o do isento (continua herdando)', () => {
    const atual = trib.sanearReformaConfig(null);
    for (const ruim of [0, 31, 'x', '1e1']) {
        const r = trib.validarReformaConfig({ icmsIsento: ruim }, atual);
        assert.equal(r.ok, false, `icmsIsento=${ruim}`);
        assert.match(r.erros[0].mensagem, /CNPJ sem IE/);
    }
    assert.equal(trib.validarReformaConfig({ icmsIsento: 12 }, atual).valor.icmsIsento, 12);
    assert.equal(trib.LIMITES_REFORMA.icmsConsumidorFinal.rotulo, 'ICMS para CPF (%)');

    const so = trib.validarReformaConfig({ icmsConsumidorFinal: 18 }, atual);
    assert.equal(so.ok, true);
    assert.ok(!('icmsIsento' in so.valor), 'herdado não é gravado');
    assert.ok(!('icmsIsentoHerdado' in so.valor));
    assert.equal(trib.sanearReformaConfig(so.valor).icmsIsento, 18, 'e continua acompanhando o CPF');

    // já gravado explicitamente: segue gravado quando se mexe em outro campo
    const explicito = trib.sanearReformaConfig({ icmsIsento: 12 });
    const outro = trib.validarReformaConfig({ cbs: 9 }, explicito);
    assert.equal(outro.valor.icmsIsento, 12);
    assert.ok(!('icmsIsentoHerdado' in outro.valor));
});

// ── rotas de /api/config-notas (admin) ───────────────────────────────────────────────────────────────────
const CACHE_ROTA = ['routes/configNotas.js', 'services/revisaoIeClientesService.js', 'services/cadastroIeConfigService.js', 'services/clienteHistoricoService.js', 'services/focusNfeEmissaoService.js'];

function montarRotas({ admin = true, extra = {} } = {}) {
    const mem = { appConfig: new Map(), audit: [], historico: [], indicador: null, cliente: null, ...extra };
    const prismaFake = makeMockPrisma({
        vendedor: { findUnique: async () => ({ permissoes: JSON.stringify({ admin }) }) },
        appConfig: {
            findUnique: async ({ where }) => (mem.appConfig.has(where.key) ? { value: mem.appConfig.get(where.key) } : null),
            upsert: async ({ where, create }) => { mem.appConfig.set(where.key, create.value); return create; },
        },
        auditLog: { create: async ({ data }) => { mem.audit.push(data); return data; } },
        clienteAlteracao: { createMany: async ({ data }) => { mem.historico.push(...data); return { count: data.length }; } },
        cliente: {
            findUnique: async () => mem.cliente && { ...mem.cliente },
            updateMany: async ({ where, data }) => {
                const c = mem.cliente;
                const fiscalOk = !c.fiscal || !c.fiscal.inscricaoEstadual;
                if (!fiscalOk || (c.Indicador_Inscricao_Estadual ?? null) !== where.Indicador_Inscricao_Estadual) return { count: 0 };
                Object.assign(c, data);
                return { count: 1 };
            },
            findMany: async () => (mem.cliente ? [{ ...mem.cliente, vendedor: null }] : []),
        },
        $queryRaw: async () => [],
    });
    const authFalso = (req, _res, next) => { req.user = { id: 'adm1', nome: 'Admin Teste' }; next(); };
    const restaurarAuth = stubModule(R('middlewares/authMiddleware.js'), authFalso);
    const app = buildApp('/api/config-notas', R('routes/configNotas.js'), prismaFake, CACHE_ROTA);
    restaurarAuth();
    return { app, mem };
}
async function comRotas(opts, fn) {
    const ctx = montarRotas(opts);
    const s = await startTestServer(ctx.app);
    try { await fn(s.request, ctx.mem, require(R('services/revisaoIeClientesService.js'))); } finally { await s.close(); }
}
const clienteBanco = (extra = {}) => ({ UUID: 'c1', Nome: 'Padaria Sol', Documento: '11222333000181', End_Estado: 'SC', Ativo: true, Indicador_Inscricao_Estadual: 'NAO_CONTRIBUINTE', fiscal: null, ...extra });

test('rota cadastro-ie: GET (nasce false), PUT liga com auditoria, valor não booleano → 400, não-admin → 403', async () => {
    await comRotas({}, async (request, mem) => {
        let r = await request('GET', '/api/config-notas/cadastro-ie');
        assert.equal(r.status, 200);
        assert.equal(r.body.exigirNaNota, false);
        assert.equal(r.body.chave, 'cadastro_ie_config');

        r = await request('PUT', '/api/config-notas/cadastro-ie', { body: { exigirNaNota: 'sim' } });
        assert.equal(r.status, 400);
        r = await request('PUT', '/api/config-notas/cadastro-ie', { body: {} });
        assert.equal(r.status, 400);

        r = await request('PUT', '/api/config-notas/cadastro-ie', { body: { exigirNaNota: true } });
        assert.equal(r.status, 200);
        assert.deepEqual([r.body.exigirNaNota, r.body.anterior], [true, false]);
        assert.equal(mem.appConfig.get('cadastro_ie_config').exigirNaNota, true);
        assert.equal(mem.audit[0].acao, 'ALTERAR_CADASTRO_IE_CONFIG');
        r = await request('GET', '/api/config-notas/cadastro-ie');
        assert.equal(r.body.exigirNaNota, true);
        assert.equal(r.body.atualizadoPorNome, 'Admin Teste');
    });
    await comRotas({ admin: false }, async (request) => {
        assert.equal((await request('GET', '/api/config-notas/cadastro-ie')).status, 403);
        assert.equal((await request('PUT', '/api/config-notas/cadastro-ie', { body: { exigirNaNota: true } })).status, 403);
        assert.equal((await request('POST', '/api/config-notas/clientes-sem-ie/c1/isento')).status, 403);
    });
});

test('rota reforma-aliquotas: GET expõe icmsIsento (efetivo, padrão, limites); PUT grava e devolve', async () => {
    await comRotas({}, async (request, mem) => {
        let r = await request('GET', '/api/config-notas/reforma-aliquotas');
        assert.equal(r.status, 200);
        assert.equal(r.body.efetivo.icmsIsento, 17);
        assert.equal(r.body.efetivo.icmsIsentoHerdado, true);
        assert.equal(r.body.padrao.icmsIsento, 17);
        assert.deepEqual([r.body.limites.icmsIsento.min, r.body.limites.icmsIsento.max], [1, 30]);
        assert.equal(r.body.limites.icmsConsumidorFinal.rotulo, 'ICMS para CPF (%)');

        r = await request('PUT', '/api/config-notas/reforma-aliquotas', { body: { icmsIsento: 12 } });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.efetivo.icmsIsento, 12);
        assert.equal(mem.appConfig.get('nfe_reforma_aliquotas').icmsIsento, 12);
        r = await request('GET', '/api/config-notas/reforma-aliquotas');
        assert.equal(r.body.efetivo.icmsIsento, 12);
        assert.equal(r.body.efetivo.icmsIsentoHerdado, false);
    });
});

test('rota isento: SEFAZ sem IE → marca CONTRIBUINTE_ISENTO (origem SEFAZ) com AuditLog e histórico; repetir é idempotente', async () => {
    await comRotas({ extra: { cliente: clienteBanco() } }, async (request, mem, svc) => {
        svc._injetarConsultor(async () => ({ ok: true, ie: null, situacaoIe: null }));
        let r = await request('POST', '/api/config-notas/clientes-sem-ie/c1/isento');
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.indicador, 'CONTRIBUINTE_ISENTO');
        assert.equal(r.body.origem, 'SEFAZ');
        assert.equal(r.body.jaEstava, false);
        assert.equal(mem.cliente.Indicador_Inscricao_Estadual, 'CONTRIBUINTE_ISENTO');
        assert.equal(mem.audit.length, 1);
        assert.equal(mem.audit[0].acao, 'REVISAO_IE_CLIENTE_ISENTO');
        const h = mem.historico.find((x) => x.campo === 'Indicador_Inscricao_Estadual');
        assert.ok(h, 'histórico do cliente registrado');
        assert.equal(h.valorAntigo, 'NAO_CONTRIBUINTE');
        assert.equal(h.valorNovo, 'CONTRIBUINTE_ISENTO');
        assert.equal(h.autorNome, 'Admin Teste');

        r = await request('POST', '/api/config-notas/clientes-sem-ie/c1/isento');   // clique repetido
        assert.equal(r.status, 200);
        assert.equal(r.body.jaEstava, true);
        assert.equal(mem.audit.length, 1, 'idempotente: sem novo log');
    });
});

test('rota isento: SEFAZ diz que TEM IE habilitada → 409 mandando gravar a IE (nada muda)', async () => {
    await comRotas({ extra: { cliente: clienteBanco() } }, async (request, mem, svc) => {
        svc._injetarConsultor(async () => ({ ok: true, ie: '255372744', situacaoIe: 'HABILITADO' }));
        const r = await request('POST', '/api/config-notas/clientes-sem-ie/c1/isento');
        assert.equal(r.status, 409);
        assert.match(r.body.error, /TEM inscrição estadual habilitada \(255372744\).*Grave a inscrição estadual/);
        assert.equal(mem.cliente.Indicador_Inscricao_Estadual, 'NAO_CONTRIBUINTE');
        assert.equal(mem.audit.length, 0);
    });
});

test('rota isento: IE existe mas NÃO habilitada → aceita; SEFAZ fora do ar / sem UF / CNPJ alfanumérico → aceita com origem MANUAL', async () => {
    const casos = [
        [{ ok: true, ie: '255372744', situacaoIe: 'NAO_HABILITADO' }, {}, 'SEFAZ'],
        [{ ok: false, motivo: 'SEFAZ indisponível' }, {}, 'MANUAL'],
        [{ ok: true, ie: null }, { End_Estado: null }, 'MANUAL'],
        [{ ok: true, ie: null }, { Documento: '12ABC34501DE35' }, 'MANUAL'],
    ];
    for (const [sefaz, extra, origem] of casos) {
        await comRotas({ extra: { cliente: clienteBanco(extra) } }, async (request, mem, svc) => {
            let chamou = 0;
            svc._injetarConsultor(async () => { chamou++; return sefaz; });
            const r = await request('POST', '/api/config-notas/clientes-sem-ie/c1/isento');
            assert.equal(r.status, 200, JSON.stringify(r.body));
            assert.equal(r.body.origem, origem, JSON.stringify(sefaz));
            assert.equal(mem.cliente.Indicador_Inscricao_Estadual, 'CONTRIBUINTE_ISENTO');
            if (extra.End_Estado === null || extra.Documento) assert.equal(chamou, 0, 'sem UF / alfanumérico a SEFAZ nem é chamada');
        });
    }
});

test('rota isento: cliente que já tem IE → 409; CPF → 400; inexistente → 404; mudou no meio (corrida) → 409 sem sobrescrever', async () => {
    await comRotas({ extra: { cliente: clienteBanco({ fiscal: { inscricaoEstadual: '255372744' } }) } }, async (request, mem, svc) => {
        svc._injetarConsultor(async () => ({ ok: true, ie: null }));
        const r = await request('POST', '/api/config-notas/clientes-sem-ie/c1/isento');
        assert.equal(r.status, 409);
        assert.match(r.body.error, /já tem inscrição estadual/);
        assert.equal(mem.cliente.Indicador_Inscricao_Estadual, 'NAO_CONTRIBUINTE');
    });
    await comRotas({ extra: { cliente: clienteBanco({ Documento: '12345678909' }) } }, async (request) => {
        assert.equal((await request('POST', '/api/config-notas/clientes-sem-ie/c1/isento')).status, 400);
    });
    await comRotas({ extra: { cliente: null } }, async (request) => {
        assert.equal((await request('POST', '/api/config-notas/clientes-sem-ie/zzz/isento')).status, 404);
    });
    await comRotas({ extra: { cliente: clienteBanco() } }, async (request, mem, svc) => {
        // enquanto a SEFAZ responde, outra pessoa grava a IE
        svc._injetarConsultor(async () => { mem.cliente.fiscal = { inscricaoEstadual: '255372744' }; return { ok: true, ie: null }; });
        const r = await request('POST', '/api/config-notas/clientes-sem-ie/c1/isento');
        assert.equal(r.status, 409);
        assert.match(r.body.error, /Outra pessoa acabou de gravar a inscrição estadual/);
        assert.equal(mem.cliente.Indicador_Inscricao_Estadual, 'NAO_CONTRIBUINTE');
        assert.equal(mem.audit.length, 0);
    });
});

// ── GET /api/notas-fiscais/fila: campos aditivos `cliente.uuid` e `exigirIeNaNota` (21/12/2026) ──────────
// Só a rota é real; a Focus/elegibilidade são stubadas (a fila não depende delas para este contrato).
async function comFila({ chave, falharChave = false, pedidos }, fn) {
    const consultasPedido = [];
    const fake = makeMockPrisma({
        vendedor: { findUnique: async () => ({ permissoes: { Pode_Acessar_Notas_Fiscais: true } }) },
        appConfig: {
            findUnique: async ({ where }) => {
                if (where.key !== 'cadastro_ie_config') return null;
                if (falharChave) throw new Error('banco fora');
                return chave === undefined ? null : { value: chave };
            },
        },
        pedido: { findMany: async (args) => { consultasPedido.push(args); return args.where.avisosConversao ? [] : pedidos; } },
    });
    const restauraBanco = stubModule(R('config/database.js'), fake);
    const restauraEmissao = stubModule(R('services/focusNfeEmissaoService.js'), { sincronizarEventos: async () => {} });
    const restauraElegib = stubModule(R('services/devolucaoElegibilidadeService.js'), { whereDevolvidoAntesDaEntrega: async () => ({ devolucaoFinalizada: true }) });
    limparCacheContendo('routes/notasFiscaisRoutes.js', 'services/cadastroIeConfigService.js');
    const router = require(R('routes/notasFiscaisRoutes.js'));
    restauraBanco(); restauraEmissao(); restauraElegib();
    const express = require('express');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.user = { id: 'u1', nome: 'Teste' }; next(); });
    app.use('/api/notas-fiscais', router);
    const s = await startTestServer(app);
    try { await fn(s.request, consultasPedido); } finally { await s.close(); limparCacheContendo('routes/notasFiscaisRoutes.js', 'services/cadastroIeConfigService.js'); }
}
const pedidoFila = (id, cliente) => ({
    id, numero: Number(id.slice(1)), dataVenda: new Date('2026-12-20T15:00:00Z'), tipoPagamento: 'DINHEIRO', bonificacao: false, nfBonificacao: false,
    statusEnvio: 'RECEBIDO', nfeChave: null, nfeNumero: null, nfBonificacaoDefinidaPorNome: null, nfBonificacaoDefinidaEm: null,
    itens: [{ quantidade: 1, valor: 10 }], notasFiscaisApp: [], avisosConversao: [], cliente,
});

test('fila: cada pedido traz cliente.uuid (id da ficha) e a raiz traz exigirIeNaNota (chave desligada = false); ieNota e campos antigos intactos', async () => {
    const pedidos = [
        pedidoFila('p1', { UUID: 'uuid-sem-ie', Nome: 'Padaria Sol', Documento: '11222333000181', Indicador_Inscricao_Estadual: 'NAO_CONTRIBUINTE', fiscal: null }),
        pedidoFila('p2', { UUID: 'uuid-cpf', Nome: 'Joao', Documento: '12345678909', Indicador_Inscricao_Estadual: null, fiscal: null }),
    ];
    await comFila({ chave: undefined, pedidos }, async (request, consultas) => {
        const r = await request('GET', '/api/notas-fiscais/fila');
        assert.equal(r.status, 200);
        assert.strictEqual(r.body.exigirIeNaNota, false);
        assert.equal(typeof r.body.ambiente, 'string');
        assert.equal(r.body.truncado, false);
        const [a, b] = r.body.pedidos;
        assert.equal(a.cliente.uuid, 'uuid-sem-ie');
        assert.equal(a.cliente.nome, 'Padaria Sol');
        assert.equal(a.cliente.tipoDoc, 'CNPJ');
        assert.equal(a.cliente.ieNota.ok, false);
        assert.equal(a.cliente.ieNota.status, 'PENDENTE');
        assert.equal(b.cliente.uuid, 'uuid-cpf');
        assert.equal(b.cliente.ieNota.ok, true);
        assert.ok(consultas.every((c) => c.include.cliente.select.UUID === true), 'o select pede o UUID (campo real do schema)');
    });
});

test('fila: exigirIeNaNota espelha a chave — ligada = true; ausente/erro ao ler = false (fail-open, a fila nunca cai)', async () => {
    const pedidos = [pedidoFila('p1', { UUID: 'u1', Nome: 'X', Documento: '11222333000181', Indicador_Inscricao_Estadual: null, fiscal: null })];
    await comFila({ chave: { exigirNaNota: true }, pedidos }, async (request) => {
        const r = await request('GET', '/api/notas-fiscais/fila');
        assert.equal(r.status, 200);
        assert.strictEqual(r.body.exigirIeNaNota, true);
    });
    await comFila({ chave: { exigirNaNota: 'true' }, pedidos }, async (request) => {
        assert.strictEqual((await request('GET', '/api/notas-fiscais/fila')).body.exigirIeNaNota, false, 'só boolean true liga');
    });
    const logOrig = console.error; console.error = () => {};
    try {
        await comFila({ falharChave: true, pedidos }, async (request) => {
            const r = await request('GET', '/api/notas-fiscais/fila');
            assert.equal(r.status, 200);
            assert.strictEqual(r.body.exigirIeNaNota, false);
            assert.equal(r.body.pedidos.length, 1);
        });
    } finally { console.error = logOrig; }
});
