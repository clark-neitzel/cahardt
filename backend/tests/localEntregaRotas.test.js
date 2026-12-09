// Rotas de local de entrega: quem pode escolher (Embarque entra só na ESCOLHA do local, não no endereço digitado),
// e o que acontece com a escolha quando o pedido troca de cliente / é repetido.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-de-teste-local-entrega';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const prisma = require('../config/database');
const rotas = require('../routes/localEntrega');
const pedidoRepetirService = require('../services/pedidoRepetirService');

// Sobe o app SÓ no loopback (127.0.0.1). `app.listen(0)` ouve em todas as interfaces e, no macOS, pode receber uma porta que
// OUTRO programa da máquina já usa em 127.0.0.1 — o fetch cai nesse programa e volta HTML/texto em vez do JSON do teste
// (era o "flake" desta suíte: ~1 falha a cada 20 execuções, mais frequente com a máquina carregada).
const ouvir = (app) => new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });

const usuarios = {
    embarque: { Pode_Acessar_Embarque: true },
    ninguem: { pedidos: { view: true } },
    admin: { admin: true },
};

function simular() {
    const orig = {
        v: prisma.vendedor.findUnique, d: prisma.deliveryPermissao.findUnique, p: prisma.pedido.findUnique,
        lf: prisma.pedidoLocalEntrega.findUnique, lm: prisma.pedidoLocalEntrega.findMany, lc: prisma.pedidoLocalEntrega.create,
        cf: prisma.clienteLocalEntrega.findUnique, cm: prisma.clienteLocalEntrega.findMany, cl: prisma.cliente.findMany,
        al: prisma.auditLog.create, ac: prisma.appConfig.findUnique, lu: prisma.pedidoLocalEntrega.updateMany,
    };
    prisma.vendedor.findUnique = async ({ where }) => ({ id: where.id, nome: where.id, ativo: true, permissoes: usuarios[where.id] });
    prisma.deliveryPermissao.findUnique = async () => null;
    prisma.pedido.findUnique = async () => ({
        id: 'p1', clienteId: 'c1', vendedorId: 'outro', usuarioLancamentoId: null, embarqueId: 'emb-1', cancelado: false,
        statusEntrega: 'PENDENTE', statusEnvio: 'RECEBIDO', devolucaoFinalizada: false, createdAt: new Date(), kitFestaPedido: null,
    });
    prisma.pedidoLocalEntrega.findUnique = async () => null;
    prisma.pedidoLocalEntrega.findMany = async () => [];
    prisma.pedidoLocalEntrega.create = async ({ data }) => data;
    prisma.clienteLocalEntrega.findUnique = async () => ({ ativo: true, logradouro: 'Rua L', cidade: 'Joinville' });
    prisma.clienteLocalEntrega.findMany = async () => [];
    prisma.cliente.findMany = async () => [];
    prisma.auditLog.create = async () => ({});
    prisma.appConfig.findUnique = async () => null;
    return () => {
        prisma.vendedor.findUnique = orig.v; prisma.deliveryPermissao.findUnique = orig.d; prisma.pedido.findUnique = orig.p;
        prisma.pedidoLocalEntrega.findUnique = orig.lf; prisma.pedidoLocalEntrega.findMany = orig.lm; prisma.pedidoLocalEntrega.create = orig.lc;
        prisma.clienteLocalEntrega.findUnique = orig.cf; prisma.clienteLocalEntrega.findMany = orig.cm; prisma.cliente.findMany = orig.cl;
        prisma.auditLog.create = orig.al; prisma.appConfig.findUnique = orig.ac; prisma.pedidoLocalEntrega.updateMany = orig.lu;
    };
}

test('Embarque escolhe o local mesmo com o pedido em carga; endereço digitado segue com a régua de antes', async () => {
    const restaurar = simular();
    const app = express();
    app.use(express.json());
    app.use('/api/pedidos', rotas.pedidos);
    const srv = await ouvir(app);
    const chamar = async (quem, metodo, caminho, body) => {
        const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/pedidos/p1/${caminho}`, {
            method: metodo,
            headers: { Authorization: `Bearer ${jwt.sign({ id: quem }, process.env.JWT_SECRET)}`, 'Content-Type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined,
        });
        return { status: r.status, json: await r.json() };
    };
    try {
        let r = await chamar('embarque', 'GET', 'local-entrega');
        assert.deepEqual([r.status, r.json], [200, { localEntrega: null, podeEditar: true, motivoBloqueio: null, faltaEscolher: false, kitFesta: null }]);
        r = await chamar('embarque', 'PUT', 'local-entrega', { modo: 'LOJA' });
        assert.deepEqual([r.status, r.json.gravado, r.json.local.modo], [200, true, 'LOJA']);

        r = await chamar('ninguem', 'GET', 'local-entrega');
        assert.deepEqual([r.status, r.json.podeEditar], [200, false]);
        assert.equal((await chamar('ninguem', 'PUT', 'local-entrega', { modo: 'LOJA' })).status, 403);

        r = await chamar('embarque', 'PUT', 'endereco-entrega', { enderecoEntrega: 'Rua A, 1', linkLocalizacao: null });
        assert.equal(r.status, 403);
    } finally { srv.close(); restaurar(); }
});

test('GET /local-entrega de pedido do Kit Festa devolve o texto de endereço do Kit (campo aditivo kitFesta)', async () => {
    const restaurar = simular();
    const base = prisma.pedido.findUnique;
    prisma.pedido.findUnique = async (args) => ({
        ...(await base(args)),
        kitFestaPedido: { modo: 'entrega', enderecoEntrega: 'Rua do Kit, 10', linkLocalizacao: null },
    });
    const app = express();
    app.use(express.json());
    app.use('/api/pedidos', rotas.pedidos);
    const srv = await ouvir(app);
    try {
        const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/pedidos/p1/local-entrega`, {
            headers: { Authorization: `Bearer ${jwt.sign({ id: 'embarque' }, process.env.JWT_SECRET)}` },
        });
        const j = await r.json();
        assert.equal(r.status, 200);
        assert.deepEqual(j.kitFesta, { modo: 'entrega', enderecoEntrega: 'Rua do Kit, 10', linkLocalizacao: null });
        assert.equal('localEntrega' in j && 'podeEditar' in j && 'faltaEscolher' in j, true); // campos antigos intactos
    } finally { srv.close(); restaurar(); }
});

test('repetir último pedido não traz a escolha de local', async () => {
    const orig = prisma.pedido.findFirst;
    const origCfg = prisma.appConfig.findUnique;
    let pedido;
    prisma.appConfig.findUnique = async () => null;
    prisma.pedido.findFirst = async (args) => { pedido = args; return { id: 'p1', itens: [], localEntrega: { modo: 'LOJA' } }; };
    try {
        const r = await pedidoRepetirService.ultimoPedido('c1');
        assert.equal('localEntrega' in r, false);
        assert.equal('localEntrega' in pedido.select, false);
    } finally { prisma.pedido.findFirst = orig; prisma.appConfig.findUnique = origCfg; }
});

test('PUT /local-entrega que apaga o endereço/link digitados exige a permissão do /endereco-entrega e registra o valor anterior', async () => {
    const restaurar = simular();
    const digitado = { pedidoId: 'p1', modo: 'AVULSO', cidade: 'Joinville', enderecoTexto: 'Rua XV, 80', linkLocalizacao: 'https://maps.app.goo.gl/x', updatedAt: new Date(1), destinoConcluido: null };
    let linha = digitado;
    const logs = [];
    let updates = 0;
    prisma.pedidoLocalEntrega.findUnique = async () => linha;
    prisma.pedidoLocalEntrega.updateMany = async ({ data }) => { updates++; linha = { ...linha, ...data }; return { count: 1 }; };
    prisma.auditLog.create = async ({ data }) => { logs.push(data); return {}; };
    const app = express();
    app.use(express.json());
    app.use('/api/pedidos', rotas.pedidos);
    const srv = await ouvir(app);
    const chamar = async (quem, metodo, caminho, body) => {
        const r = await fetch(`http://127.0.0.1:${srv.address().port}/api/pedidos/p1/${caminho}`, {
            method: metodo,
            headers: { Authorization: `Bearer ${jwt.sign({ id: quem }, process.env.JWT_SECRET)}`, 'Content-Type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined,
        });
        return { status: r.status, json: await r.json() };
    };
    try {
        // Embarque (sem permissão do endereço digitado): CADASTRO e LOJA apagariam o texto/link -> 403, nada gravado
        for (const modo of ['CADASTRO', 'LOJA']) {
            const r = await chamar('embarque', 'PUT', 'local-entrega', { modo });
            assert.deepEqual([r.status, r.json.codigo], [403, 'SEM_PERMISSAO'], modo);
        }
        // trocar o texto digitado por outro também é mexer no que o escritório digitou
        let r = await chamar('embarque', 'PUT', 'local-entrega', { modo: 'AVULSO', endereco: { texto: 'Rua Outra, 1', cidade: 'Joinville' } });
        assert.equal(r.status, 403);
        assert.deepEqual([updates, logs.length], [0, 0]);
        assert.equal(linha.enderecoTexto, 'Rua XV, 80');

        // Embarque reenviando o MESMO endereço (não apaga nada) continua podendo
        r = await chamar('embarque', 'PUT', 'local-entrega', { modo: 'AVULSO', endereco: { texto: 'Rua XV, 80', cidade: 'Joinville', linkLocalizacao: 'https://maps.app.goo.gl/x' } });
        assert.deepEqual([r.status, r.json.gravado], [200, false]);

        // Admin (mesma permissão do /endereco-entrega) apaga -> grava e registra o valor ANTERIOR
        r = await chamar('admin', 'PUT', 'local-entrega', { modo: 'CADASTRO' });
        assert.deepEqual([r.status, r.json.gravado, r.json.local.enderecoTexto], [200, true, null]);
        // 2 linhas: o valor digitado que foi apagado + a troca de local (histórico de cada troca)
        assert.deepEqual(logs.map((l) => l.acao).sort(), ['ENDERECO_ENTREGA_EDITADO', 'LOCAL_ENTREGA_PEDIDO']);
        const det = JSON.parse(logs.find((l) => l.acao === 'ENDERECO_ENTREGA_EDITADO').detalhes);
        assert.deepEqual(det.antes, { texto: 'Rua XV, 80', link: 'https://maps.app.goo.gl/x' });
        assert.deepEqual(det.depois, { texto: null, link: null });
        assert.equal(det.via, 'local-entrega');

        // Sem nada digitado, Embarque escolhe o local normalmente e nenhum log de endereço é gerado
        linha = { ...digitado, modo: 'AVULSO', enderecoTexto: null, linkLocalizacao: null };
        r = await chamar('embarque', 'PUT', 'local-entrega', { modo: 'CADASTRO' });
        assert.deepEqual([r.status, r.json.gravado], [200, true]);
        // nenhum log de ENDERECO (nada digitado foi apagado); a troca de local gera só o LOCAL_ENTREGA_PEDIDO
        assert.equal(logs.filter((l) => l.acao === 'ENDERECO_ENTREGA_EDITADO').length, 1); // o de antes; este não gerou outro
        assert.equal(logs.filter((l) => l.acao === 'LOCAL_ENTREGA_PEDIDO').length, 2);
    } finally { srv.close(); restaurar(); }
});
