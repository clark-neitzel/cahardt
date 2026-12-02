// kitFestaService.atualizarDadosCadastro — endereço mantido pelo carimbo da equipe NÃO manda a chave
// `enderecoEntrega` no update (evita regravar texto velho numa corrida). Prisma simulado.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-jwt-0123456789abcdef';

const prisma = require('../config/database');
const kitFesta = require('../services/kitFestaService');

function simular(kp) {
    const orig = { f: prisma.kitFestaPedido.findUnique, u: prisma.kitFestaPedido.update };
    const reg = { data: null };
    prisma.kitFestaPedido.findUnique = async () => ({ ...kp });
    prisma.kitFestaPedido.update = async ({ data }) => { reg.data = data; return { ...kp, ...data }; };
    reg.restaurar = () => { prisma.kitFestaPedido.findUnique = orig.f; prisma.kitFestaPedido.update = orig.u; };
    return reg;
}

const kpBase = { id: 'k1', numero: 7, status: 'APROVADO', observacoes: null, nomeCliente: 'Maria', cpfCliente: null, telefoneCliente: '47999998888', enderecoEntrega: 'Rua A, 1', enderecoEditadoEquipeEm: null };
const dados = { logradouro: 'Rua Nova', numero: '20', bairro: 'Centro', cidade: 'Joinville', uf: 'SC' };

test('atualizarDadosCadastro: sem carimbo reescreve o endereço (resposta sem enderecoMantido)', async () => {
    const reg = simular(kpBase);
    try {
        const r = await kitFesta.atualizarDadosCadastro('k1', dados);
        assert.ok('enderecoEntrega' in reg.data);
        assert.equal(reg.data.enderecoEntrega, 'Rua Nova, nº 20, Centro, Joinville/SC');
        assert.equal(r.ok, true);
        assert.equal(r.enderecoEntrega, 'Rua Nova, nº 20, Centro, Joinville/SC');
        assert.equal('enderecoMantido' in r, false);
        assert.deepEqual(Object.keys(r).sort(), ['enderecoEntrega', 'id', 'numero', 'observacoes', 'ok']);
    } finally { reg.restaurar(); }
});

test('atualizarDadosCadastro: com carimbo da equipe NÃO envia enderecoEntrega no update e devolve enderecoMantido', async () => {
    const reg = simular({ ...kpBase, enderecoEditadoEquipeEm: new Date() });
    try {
        const r = await kitFesta.atualizarDadosCadastro('k1', dados);
        assert.equal('enderecoEntrega' in reg.data, false);
        assert.ok('observacoes' in reg.data);
        assert.equal(r.enderecoMantido, true);
        assert.equal(r.enderecoEntrega, 'Rua A, 1'); // valor que está no banco
    } finally { reg.restaurar(); }
});
