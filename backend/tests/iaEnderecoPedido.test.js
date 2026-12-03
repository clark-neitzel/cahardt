// POST /api/ia-consulta/v1/cliente/pedido/endereco-entrega (v1.9.0) — a Ana grava endereço/link de UM pedido.
// Identificação SÓ por telefone (+ número do pedido); sem o dono do pedido -> { encontrado:false } (sem vazar existência).
// Prisma simulado (nunca toca o banco). A gravação em si é a mesma do localEntregaService (testada à parte).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

process.env.JWT_SECRET = 'segredo-teste-jwt-0123456789abcdef';
process.env.IA_WHATSAPP_API_KEY = 'chave-teste-ia-whatsapp';

const prisma = require('../config/database');
const iaCliente = require('../services/iaClienteService');
const localEntrega = require('../services/localEntregaService');
const iaEndereco = require('../services/iaEnderecoPedidoService');
const { makeMockPrisma } = require('./helpers/mockPrisma');
const { buildApp } = require('./helpers/testApp');
const { startTestServer } = require('./helpers/httpServer');

const codigo = async (promessa) => { try { await promessa; return null; } catch (e) { return `${e.status}:${e.codigo}`; } };

// stubs das duas pontas (identificação e gravação) + o que o service consulta direto
function preparar({ cliente = null, pedido = null, kit = null } = {}) {
    const chamadas = { kit: [], pedido: [] };
    const orig = {
        cpt: iaCliente.clientePorTelefone, gk: localEntrega.gravarEnderecoDoKit, gp: localEntrega.gravarEnderecoDoPedido,
        pf: prisma.pedido.findFirst, kf: prisma.kitFestaPedido.findUnique,
    };
    iaCliente.clientePorTelefone = async () => cliente;
    prisma.pedido.findFirst = async (args) => { chamadas.pedidoWhere = args.where; return pedido; };
    prisma.kitFestaPedido.findUnique = async () => kit;
    localEntrega.gravarEnderecoDoKit = async (a) => { chamadas.kit.push(a); return { gravado: true, texto: a.texto === undefined ? 'Rua Antiga, 1' : a.texto, link: a.link === undefined ? null : a.link }; };
    localEntrega.gravarEnderecoDoPedido = async (a) => { chamadas.pedido.push(a); return { gravado: false, texto: a.texto === undefined ? null : a.texto, link: a.link === undefined ? null : a.link }; };
    chamadas.restaurar = () => {
        iaCliente.clientePorTelefone = orig.cpt; localEntrega.gravarEnderecoDoKit = orig.gk; localEntrega.gravarEnderecoDoPedido = orig.gp;
        prisma.pedido.findFirst = orig.pf; prisma.kitFestaPedido.findUnique = orig.kf;
    };
    return chamadas;
}

const base = { telefone: '5547999998888', numero: 1234, fonte: 'PEDIDO', enderecoEntrega: 'Rua das Flores, 120, Centro, Joinville' };

test('entrada inválida: códigos fechados, sem tocar no banco', async () => {
    const c = preparar();
    try {
        assert.equal(await codigo(iaEndereco.gravarEnderecoPedido({ ...base, telefone: '' })), '400:TELEFONE_OBRIGATORIO');
        assert.equal(await codigo(iaEndereco.gravarEnderecoPedido({ ...base, telefone: undefined })), '400:TELEFONE_OBRIGATORIO');
        assert.equal(await codigo(iaEndereco.gravarEnderecoPedido({ ...base, numero: 'abc' })), '400:NUMERO_INVALIDO');
        assert.equal(await codigo(iaEndereco.gravarEnderecoPedido({ ...base, numero: 0 })), '400:NUMERO_INVALIDO');
        assert.equal(await codigo(iaEndereco.gravarEnderecoPedido({ ...base, numero: -3 })), '400:NUMERO_INVALIDO');
        // teto INT4: acima disso o Prisma estouraria; limite exato ainda é aceito na validação
        assert.equal(await codigo(iaEndereco.gravarEnderecoPedido({ ...base, numero: 2147483648 })), '400:NUMERO_INVALIDO');
        assert.equal(await codigo(iaEndereco.gravarEnderecoPedido({ ...base, numero: '99999999999' })), '400:NUMERO_INVALIDO');
        assert.equal(await codigo(iaEndereco.gravarEnderecoPedido({ ...base, fonte: 'FILA' })), '400:FONTE_INVALIDA');
        assert.equal(await codigo(iaEndereco.gravarEnderecoPedido({ ...base, fonte: undefined })), '400:FONTE_INVALIDA');
        assert.equal(await codigo(iaEndereco.gravarEnderecoPedido({ telefone: base.telefone, numero: 1, fonte: 'PEDIDO' })), '400:NADA_PARA_GRAVAR');
        assert.equal(await codigo(iaEndereco.gravarEnderecoPedido(null)), '400:TELEFONE_OBRIGATORIO');
        assert.equal(await codigo(iaEndereco.gravarEnderecoPedido({ ...base, enderecoEntrega: '' })), '400:ENDERECO_VAZIO');
        assert.equal(await codigo(iaEndereco.gravarEnderecoPedido({ ...base, enderecoEntrega: null })), '400:ENDERECO_VAZIO');
        assert.equal(await codigo(iaEndereco.gravarEnderecoPedido({ ...base, enderecoEntrega: 'x'.repeat(501) })), '400:ENDERECO_LONGO');
        assert.equal(await codigo(iaEndereco.gravarEnderecoPedido({ ...base, linkLocalizacao: 'javascript:alert(1)' })), '400:LINK_INVALIDO');
        assert.equal(await codigo(iaEndereco.gravarEnderecoPedido({ ...base, linkLocalizacao: 'https://a b.com' })), '400:LINK_INVALIDO');
        assert.equal(c.kit.length + c.pedido.length, 0);
    } finally { c.restaurar(); }
});

test('PEDIDO: telefone que não bate / pedido de outro cliente / inexistente -> { encontrado:false } e NADA gravado', async () => {
    let c = preparar({ cliente: null });
    try {
        assert.deepEqual(await iaEndereco.gravarEnderecoPedido(base), { encontrado: false });
        assert.equal(c.pedidoWhere, undefined); // nem procurou o pedido sem reconhecer o telefone
    } finally { c.restaurar(); }
    c = preparar({ cliente: { UUID: 'cli-1' }, pedido: null });
    try {
        assert.deepEqual(await iaEndereco.gravarEnderecoPedido(base), { encontrado: false });
        // o pedido é procurado SEMPRE preso ao cliente do telefone (Pedido.numero não é único)
        assert.equal(c.pedidoWhere.clienteId, 'cli-1');
        assert.equal(c.pedidoWhere.numero, 1234);
        assert.deepEqual(c.pedidoWhere.statusEnvio, { not: 'EXCLUIDO' });
        assert.equal(c.kit.length + c.pedido.length, 0);
    } finally { c.restaurar(); }
});

test('PEDIDO comum: grava pelo service com origem ANA; devolve gravado/jaGravado e visivelParaMotorista:false; CPF no body é ignorado', async () => {
    const c = preparar({ cliente: { UUID: 'cli-1' }, pedido: { id: 'ped-1', embarqueId: null, kitFestaPedido: null } });
    try {
        const r = await iaEndereco.gravarEnderecoPedido({ ...base, numero: '1234', fonte: 'pedido', linkLocalizacao: 'maps.app.goo.gl/abc', cpf: '12345678909', documento: '12345678909' });
        assert.deepEqual(r, {
            encontrado: true, gravado: false, jaGravado: true, fonte: 'PEDIDO', numero: 1234,
            enderecoEntrega: 'Rua das Flores, 120, Centro, Joinville', linkLocalizacao: 'https://maps.app.goo.gl/abc', visivelParaMotorista: false,
        });
        assert.equal(c.pedido.length, 1);
        assert.equal(c.pedido[0].pedidoId, 'ped-1');
        assert.equal(c.pedido[0].origem, 'ANA');
        assert.equal(c.pedido[0].extra.telefone, '***8888'); // telefone mascarado no log
        assert.equal(JSON.stringify(c.pedido[0]).includes('12345678909'), false);
        assert.equal(c.kit.length, 0);
    } finally { c.restaurar(); }
});

test('PEDIDO comum já numa carga -> 409 PEDIDO_EM_CARGA (nada gravado)', async () => {
    const c = preparar({ cliente: { UUID: 'cli-1' }, pedido: { id: 'ped-1', embarqueId: 'emb-1', kitFestaPedido: null } });
    try {
        assert.equal(await codigo(iaEndereco.gravarEnderecoPedido(base)), '409:PEDIDO_EM_CARGA');
        assert.equal(c.pedido.length, 0);
    } finally { c.restaurar(); }
});

test('PEDIDO que veio do Kit Festa: grava no Kit (origem ANA), mesmo com carga; semântica parcial (só o link)', async () => {
    const c = preparar({ cliente: { UUID: 'cli-1' }, pedido: { id: 'ped-1', embarqueId: 'emb-1', kitFestaPedido: { id: 'kit-9' } } });
    try {
        const r = await iaEndereco.gravarEnderecoPedido({ telefone: base.telefone, numero: 1234, fonte: 'PEDIDO', linkLocalizacao: null });
        assert.equal(c.kit.length, 1);
        assert.equal(c.kit[0].kitId, 'kit-9');
        assert.equal(c.kit[0].texto, undefined);   // endereço não mexe
        assert.equal(c.kit[0].link, null);          // só apaga o link
        assert.equal(c.kit[0].origem, 'ANA');
        assert.equal(r.encontrado, true);
        assert.equal(r.gravado, true);
        assert.equal(r.jaGravado, false);
        assert.equal(r.enderecoEntrega, 'Rua Antiga, 1');
        assert.equal(r.linkLocalizacao, null);
        assert.equal(c.pedido.length, 0);
    } finally { c.restaurar(); }
});

test('KITFESTA: dono pelo telefone do pedido, pelo telefone da conta do site ou pelo cliente vinculado; outro telefone -> encontrado:false', async () => {
    const kit = (over) => ({ id: 'kit-1', telefoneCliente: '(47) 99999-8888', kitFestaCliente: { telefone: null, clienteUuid: null }, ...over });
    const chamar = (tel) => iaEndereco.gravarEnderecoPedido({ telefone: tel, numero: 56, fonte: 'KITFESTA', enderecoEntrega: 'Rua K, 5' });

    let c = preparar({ kit: kit() });
    try {
        assert.equal((await chamar('5547999998888')).encontrado, true);          // telefone do pedido (com DDI)
        assert.equal(c.kit[0].kitId, 'kit-1');
        assert.deepEqual(await chamar('47999997777'), { encontrado: false });    // outro número
        assert.equal(c.kit.length, 1);
    } finally { c.restaurar(); }

    c = preparar({ kit: kit({ telefoneCliente: null, kitFestaCliente: { telefone: '47 3333-4444', clienteUuid: null } }) });
    try { assert.equal((await chamar('4733334444')).encontrado, true); } finally { c.restaurar(); }

    // visitante sem telefone batendo, mas conta vinculada ao cliente cadastrado do telefone
    c = preparar({ cliente: { UUID: 'cli-7' }, kit: kit({ telefoneCliente: '47911110000', kitFestaCliente: { telefone: null, clienteUuid: 'cli-7' } }) });
    try { assert.equal((await chamar('47999998888')).encontrado, true); } finally { c.restaurar(); }
    c = preparar({ cliente: { UUID: 'outro' }, kit: kit({ telefoneCliente: '47911110000', kitFestaCliente: { telefone: null, clienteUuid: 'cli-7' } }) });
    try { assert.deepEqual(await chamar('47999998888'), { encontrado: false }); } finally { c.restaurar(); }

    // Kit inexistente
    c = preparar({ kit: null });
    try { assert.deepEqual(await chamar('47999998888'), { encontrado: false }); } finally { c.restaurar(); }
});

// ── Rota: envelope de sucesso {meta,dados} e erros no formato simples { error, code } ──
const ROUTER = path.join(__dirname, '../routes/iaConsultaRoutes.js');
const CACHE = [
    'controllers/kitFestaController.js', 'controllers/congeladosController.js', 'controllers/iaClienteController.js', 'controllers/iaCatalogoController.js',
    'services/kitFestaService.js', 'services/congeladosService.js', 'services/iaClienteService.js', 'services/iaCatalogoService.js',
    'services/iaEnderecoPedidoService.js', 'services/localEntregaService.js',
];

test('rota: 401 sem chave; erro 400 com { error, code }; telefone desconhecido = 200 { encontrado:false } dentro do envelope; versão atual com o aviso da 1.9.0', async () => {
    const app = buildApp('/api/ia-consulta', ROUTER, makeMockPrisma({ cliente: { findMany: async () => [] } }), CACHE);
    const { close, request } = await startTestServer(app);
    const url = '/api/ia-consulta/v1/cliente/pedido/endereco-entrega';
    const headers = { 'x-ia-api-key': 'chave-teste-ia-whatsapp' };
    try {
        assert.equal((await request('POST', url, { body: base })).status, 401);
        const ruim = await request('POST', url, { headers, body: { ...base, telefone: '' } });
        assert.equal(ruim.status, 400);
        assert.deepEqual(ruim.body, { error: 'Informe o telefone do cliente.', code: 'TELEFONE_OBRIGATORIO' });
        const link = await request('POST', url, { headers, body: { ...base, linkLocalizacao: 'javascript:alert(1)' } });
        assert.equal(link.status, 400);
        assert.equal(link.body.code, 'LINK_INVALIDO');
        const ok = await request('POST', url, { headers, body: base });
        assert.equal(ok.status, 200);
        assert.deepEqual(ok.body.dados, { encontrado: false });
        assert.equal(ok.body.meta.versaoApi, require('../config/iaConsultaVersao').VERSAO_API);
        assert.ok(ok.body.meta.avisos.some((a) => a.desde === '2026-12-02' && /enderecoMantido/.test(a.mensagem)));
    } finally { await close(); }
});
