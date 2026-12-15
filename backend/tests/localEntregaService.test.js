// Funções PURAS do service de local de entrega (sem banco) + carregador em lote com o prisma simulado.
const test = require('node:test');
const assert = require('node:assert/strict');
const prisma = require('../config/database');
const svc = require('../services/localEntregaService');
const { resolverLocalEntrega } = require('../utils/enderecoEntrega');

const { validarEndereco, prepararGravacaoCliente, prepararGravacaoPedido } = svc;
const status = (fn) => { try { fn(); return null; } catch (e) { return e.status || 'sem-status'; } };

test('validarEndereco: CEP vira 12345-678; CEP curto -> 400', () => {
    assert.equal(validarEndereco({ cep: '89203000' }).cep, '89203-000');
    assert.equal(validarEndereco({ cep: '89203-000' }).cep, '89203-000');
    assert.equal(status(() => validarEndereco({ cep: '123' })), 400);
    assert.equal(validarEndereco({ cep: '' }).cep, null);
});

test('validarEndereco: UF em maiúsculas, 2 letras', () => {
    assert.equal(validarEndereco({ estado: 'sc' }).estado, 'SC');
    assert.equal(status(() => validarEndereco({ estado: 'Santa Catarina' })), 400);
    assert.equal(status(() => validarEndereco({ estado: 'S1' })), 400);
});

test('validarEndereco: limites de tamanho e tipos', () => {
    assert.equal(status(() => validarEndereco({ logradouro: 'x'.repeat(201) })), 400);
    assert.equal(validarEndereco({ logradouro: 'x'.repeat(200) }).logradouro.length, 200);
    assert.equal(status(() => validarEndereco({ referencia: 'x'.repeat(501) })), 400);
    assert.equal(status(() => validarEndereco({ logradouro: { a: 1 } })), 400);
    assert.equal(status(() => validarEndereco([])), 400);
    assert.equal(status(() => validarEndereco(null)), 400);
});

test('validarEndereco: strings aparadas; vazio vira null; ausente fica undefined', () => {
    const e = validarEndereco({ logradouro: '  Rua X  ', numero: '   ' });
    assert.equal(e.logradouro, 'Rua X');
    assert.equal(e.numero, null);
    assert.equal(e.bairro, undefined);
    assert.equal(e.pontoGps, undefined);
});

test('validarEndereco: ponto GPS válido/ inválido / fora de faixa', () => {
    assert.equal(validarEndereco({ pontoGps: ' -26.3, -48.8 ' }).pontoGps, '-26.3,-48.8');
    assert.equal(validarEndereco({ pontoGps: null }).pontoGps, null);
    assert.equal(validarEndereco({ pontoGps: '' }).pontoGps, null);
    assert.equal(status(() => validarEndereco({ pontoGps: '99,500' })), 400);
    assert.equal(status(() => validarEndereco({ pontoGps: 'abc' })), 400);
});

test('validarEndereco: caractere nulo (\\u0000) em qualquer campo -> 400', () => {
    for (const c of ['logradouro', 'numero', 'complemento', 'bairro', 'cidade', 'estado', 'cep', 'referencia']) {
        assert.equal(status(() => validarEndereco({ [c]: 'a\u0000b' })), 400, c);
    }
    assert.equal(status(() => validarEndereco({ pontoGps: '1,2\u0000' })), 400);
    assert.equal(status(() => prepararGravacaoPedido('AVULSO', { logradouro: 'a\u0000' })), 400);
});

test('validarEndereco: exigirConteudo (avulso) recusa só referência', () => {
    assert.equal(status(() => validarEndereco({ referencia: 'portão azul' }, { exigirConteudo: true })), 400);
    assert.equal(status(() => validarEndereco({ pontoGps: '-26.3,-48.8' }, { exigirConteudo: true })), null);
});

// ── regras de gravação do cliente (função pura) ──
const existente = {
    ativo: true, logradouro: 'Rua Dona Francisca', numero: '500', complemento: null, bairro: 'Atiradores',
    cidade: 'Joinville', estado: 'SC', cep: '89203-000', referencia: null, pontoGps: '-26.3,-48.8', selo: 'CONFIRMADO', sugestao: null, seloEm: null,
};

test('gravação do cliente: criação exige conteúdo; tipo CRIACAO; sem ponto = pontoPendente', () => {
    assert.equal(status(() => prepararGravacaoCliente(null, validarEndereco({ referencia: 'só ref' }))), 400);
    const r = prepararGravacaoCliente(null, validarEndereco({ logradouro: 'Rua A', cidade: 'Joinville' }));
    assert.equal(r.tipo, 'CRIACAO');
    assert.equal(r.pontoPendente, true);
    assert.equal(r.dados.ativo, true);
    assert.equal(r.dados.pontoGps, null);
});

test('gravação do cliente: PUT só com referência num local existente funciona (conteúdo vem do mesclado) e mantém o ponto', () => {
    const r = prepararGravacaoCliente(existente, validarEndereco({ referencia: 'portão azul' }));
    assert.deepEqual(r.campos, ['referencia']);
    assert.equal(r.dados.pontoGps, '-26.3,-48.8');
    assert.equal(r.pontoPendente, false);
    assert.equal(r.tipo, 'ALTERACAO');
    assert.equal(r.dados.selo, undefined); // voto do ponto preservado
});

test('gravação do cliente: só complemento também funciona', () => {
    const r = prepararGravacaoCliente(existente, validarEndereco({ complemento: 'Sala 3' }));
    assert.deepEqual(r.campos, ['complemento']);
    assert.equal(r.dados.pontoGps, '-26.3,-48.8');
});

test('gravação do cliente: texto mudou sem ponto novo APAGA o ponto e zera o voto', () => {
    const r = prepararGravacaoCliente(existente, validarEndereco({ numero: '510' }));
    assert.deepEqual(r.campos.sort(), ['numero', 'pontoGps']);
    assert.equal(r.dados.pontoGps, null);
    assert.equal(r.pontoPendente, true);
    assert.equal(r.dados.selo, null);
});

test('gravação do cliente: texto mudou COM ponto novo guarda o ponto novo', () => {
    const r = prepararGravacaoCliente(existente, validarEndereco({ numero: '510', pontoGps: '-26.31,-48.81' }));
    assert.equal(r.dados.pontoGps, '-26.31,-48.81');
    assert.equal(r.pontoPendente, false);
});

test('gravação do cliente: reenvio idêntico = nenhum campo alterado', () => {
    const r = prepararGravacaoCliente(existente, validarEndereco({ logradouro: 'Rua Dona Francisca', numero: '500', cep: '89203000', estado: 'sc' }));
    assert.deepEqual(r.campos, []);
});

test('gravação do cliente: reativar local desativado = tipo REATIVACAO com campo ativo', () => {
    const r = prepararGravacaoCliente({ ...existente, ativo: false }, validarEndereco({ logradouro: 'Rua Dona Francisca' }));
    assert.equal(r.tipo, 'REATIVACAO');
    assert.deepEqual(r.campos, ['ativo']);
});

test('gravação do cliente: apagar todo o conteúdo do mesclado -> 400', () => {
    const e = validarEndereco({ logradouro: null, numero: null, complemento: null, bairro: null, cidade: null, estado: null, cep: null, pontoGps: null });
    assert.equal(status(() => prepararGravacaoCliente(existente, e)), 400);
});

test('gravação da loja: exige rua E cidade (400 ENDERECO_INCOMPLETO); cidade sai padronizada', () => {
    const codigo = (end) => { try { prepararGravacaoCliente(null, validarEndereco(end)); return null; } catch (e) { return e.codigo; } };
    assert.equal(codigo({ logradouro: 'Rua A' }), 'ENDERECO_INCOMPLETO');
    assert.equal(codigo({ cidade: 'Joinville' }), 'ENDERECO_INCOMPLETO');
    assert.equal(codigo({ pontoGps: '-26.3,-48.8' }), 'ENDERECO_INCOMPLETO');
    assert.equal(validarEndereco({ cidade: '  JARAGUA DO SUL ' }).cidade, 'Jaraguá do Sul');
});

test('gravação da loja: só acertar a grafia da cidade NÃO apaga o ponto', () => {
    const r = prepararGravacaoCliente({ ...existente, cidade: 'JOINVILLE' }, validarEndereco({ referencia: 'x' }));
    assert.equal(r.dados.cidade, 'Joinville');
    assert.equal(r.dados.pontoGps, '-26.3,-48.8');
});

test('gravação da loja: ativadoEm só em criação e reativação (edição não muda o corte)', () => {
    assert.ok(prepararGravacaoCliente(null, validarEndereco({ logradouro: 'Rua A', cidade: 'Joinville' })).dados.ativadoEm instanceof Date);
    assert.ok(prepararGravacaoCliente({ ...existente, ativo: false }, validarEndereco({})).dados.ativadoEm instanceof Date);
    assert.equal('ativadoEm' in prepararGravacaoCliente(existente, validarEndereco({ numero: '501' })).dados, false);
});

test('gravação do pedido: LOJA e CADASTRO limpam endereço, ponto, texto e link; modo inválido -> 400', () => {
    for (const modo of ['loja', 'CADASTRO']) {
        const d = prepararGravacaoPedido(modo, { logradouro: 'ignorado', linkLocalizacao: 'https://a.com/x' });
        assert.equal(d.modo, modo.toUpperCase());
        for (const c of ['logradouro', 'cidade', 'pontoGps', 'enderecoTexto', 'linkLocalizacao']) assert.equal(d[c], null, `${modo} ${c}`);
    }
    assert.equal(status(() => prepararGravacaoPedido('xpto', {})), 400);
    assert.equal(status(() => prepararGravacaoPedido(undefined)), 400);
});

test('gravação do pedido AVULSO: texto + Cidade obrigatória + link', () => {
    const d = prepararGravacaoPedido('avulso', { texto: ' Rua XV, 80, Centro ', cidade: 'joinville', linkLocalizacao: 'maps.app.goo.gl/x' });
    assert.deepEqual([d.modo, d.enderecoTexto, d.cidade, d.linkLocalizacao, d.logradouro], ['AVULSO', 'Rua XV, 80, Centro', 'Joinville', 'https://maps.app.goo.gl/x', null]);
    const codigo = (end) => { try { prepararGravacaoPedido('AVULSO', end); return null; } catch (e) { return e.codigo; } };
    assert.equal(codigo(undefined), 'ENDERECO_VAZIO');
    assert.equal(codigo({ cidade: 'Joinville' }), 'ENDERECO_VAZIO');
    assert.equal(codigo({ texto: 'Rua XV' }), 'CIDADE_OBRIGATORIA');
    assert.equal(codigo({ texto: 'x'.repeat(501), cidade: 'J' }), 'ENDERECO_LONGO');
    assert.equal(codigo({ texto: 'Rua', cidade: 'J', linkLocalizacao: 'javascript:alert(1)' }), 'LINK_INVALIDO');
});

test('resolverLocalEntrega: modo do pedido em minúsculas também vale', () => {
    const cliente = { End_Logradouro: 'Rua A', End_Numero: '1', Ponto_GPS: '1,2' };
    assert.equal(resolverLocalEntrega({ cliente, pedidoLocal: { modo: 'avulso', logradouro: 'Rua Y', cidade: 'C' } }).origem, 'PEDIDO');
    assert.equal(resolverLocalEntrega({ cliente, clienteLocal: { ativo: true, logradouro: 'Rua L' }, pedidoLocal: { modo: 'cadastro' } }).origem, 'CADASTRO');
});

// ── anexarLocalEntrega com o prisma simulado ──
const LIGADO = { editor: true, exibir: true, operacao: true, mapa: true, ligadoEm: '2026-12-01T00:00:00Z' };
const DESLIGADO = { editor: false, exibir: false, operacao: false, mapa: false };

async function comPrismaDe({ pedLocais = [], cliLocais = [], situacao = [] }, fn) {
    const orig = { a: prisma.pedidoLocalEntrega.findMany, b: prisma.clienteLocalEntrega.findMany, c: prisma.pedido.findMany };
    const chamadas = { pedido: 0 };
    prisma.pedidoLocalEntrega.findMany = async () => pedLocais;
    prisma.clienteLocalEntrega.findMany = async () => cliLocais;
    prisma.pedido.findMany = async () => { chamadas.pedido++; return situacao; };
    try { await fn(chamadas); }
    finally { prisma.pedidoLocalEntrega.findMany = orig.a; prisma.clienteLocalEntrega.findMany = orig.b; prisma.pedido.findMany = orig.c; }
}

const cli = (id) => ({ UUID: id, End_Logradouro: 'Rua A', End_Numero: '1', End_Cidade: 'Jaraguá', Ponto_GPS: '1,2' });
const lojaDe = (id) => ({ clienteUuid: id, ativo: true, logradouro: 'Rua L', cidade: 'Joinville', pontoGps: '-26.3,-48.8', ativadoEm: new Date('2026-12-05T00:00:00Z') });
const aberto = (id, c, extra = {}) => ({
    id, clienteId: c, cliente: cli(c), kitFestaPedido: null,
    statusEntrega: 'PENDENTE', statusEnvio: 'RECEBIDO', cancelado: false, createdAt: new Date('2026-12-10T00:00:00Z'), ...extra,
});

test('anexarLocalEntrega: anexa só quando muda o destino ou falta escolher; sem loja sai idêntico', async () => {
    await comPrismaDe({
        pedLocais: [{ pedidoId: 'p2', modo: 'AVULSO', logradouro: 'Rua Y', numero: '9', cidade: 'C', pontoGps: null }, { pedidoId: 'p5', modo: 'LOJA' }, { pedidoId: 'p6', modo: 'CADASTRO' }],
        cliLocais: [lojaDe('c3')],
    }, async (chamadas) => {
        const pedidos = [
            aberto('p1', 'c1'),                                                       // sem loja
            aberto('p2', 'c2'),                                                       // outro endereço
            aberto('p3', 'c3'),                                                       // com loja, sem escolha
            aberto('p4', 'c4', { kitFestaPedido: { modo: 'retirada' } }),             // retirada
            aberto('p5', 'c3'),                                                       // escolheu a loja
            aberto('p6', 'c3'),                                                       // escolheu o cadastro
            aberto('p7', 'c3', { createdAt: new Date('2026-12-02T00:00:00Z') }),      // aberto antes da loja
        ];
        const copia = structuredClone(pedidos);
        const r = await svc.anexarLocalEntrega(pedidos, { config: LIGADO });
        assert.equal(r, pedidos); // muta e devolve o mesmo array
        for (const i of [0, 5, 6]) assert.deepEqual(pedidos[i], copia[i], `p${i + 1} idêntico`);
        assert.equal(pedidos[1].localEntrega.origem, 'PEDIDO');
        assert.deepEqual([pedidos[2].localEntrega.origem, pedidos[2].localEntrega.faltaEscolher], ['CADASTRO', true]);
        assert.equal(pedidos[3].localEntrega.origem, 'RETIRADA');
        assert.deepEqual([pedidos[4].localEntrega.origem, pedidos[4].localEntrega.ponto], ['LOCAL_CLIENTE', '-26.3,-48.8']);
        assert.equal(chamadas.pedido, 0); // os campos já vieram
        assert.deepEqual(await svc.anexarLocalEntrega([]), []);
    });
});

test('anexarLocalEntrega: sem os campos do pedido, busca em lote uma vez; flags desligadas não busca nem marca', async () => {
    const magro = () => [{ id: 'p3', clienteId: 'c3', cliente: cli('c3'), kitFestaPedido: null }, { id: 'p1', clienteId: 'c1', cliente: cli('c1'), kitFestaPedido: null }];
    const situacao = [{ id: 'p3', statusEntrega: 'PENDENTE', statusEnvio: 'ABERTO', cancelado: false, createdAt: new Date('2026-12-10T00:00:00Z') }];
    await comPrismaDe({ cliLocais: [lojaDe('c3')], situacao }, async (chamadas) => {
        const l = magro();
        await svc.anexarLocalEntrega(l, { config: LIGADO });
        assert.equal(l[0].localEntrega.faltaEscolher, true);
        assert.equal('localEntrega' in l[1], false);
        assert.equal(chamadas.pedido, 1);

        const d = magro();
        await svc.anexarLocalEntrega(d, { config: DESLIGADO });
        assert.deepEqual(d, magro());
        assert.equal(chamadas.pedido, 1); // não consultou de novo
    });
});

// ── config: falha de leitura NÃO regrava as outras flags ──
test('gravarConfig: se a leitura do estado atual falhar, propaga o erro e não grava nada', async () => {
    const orig = { f: prisma.appConfig.findUnique, u: prisma.appConfig.upsert };
    let upserts = 0;
    prisma.appConfig.findUnique = async () => { throw new Error('banco fora'); };
    prisma.appConfig.upsert = async () => { upserts++; return {}; };
    try {
        await assert.rejects(() => svc.gravarConfig({ editor: true }, { id: 'u1', nome: 'Admin' }), /banco fora/);
        assert.equal(upserts, 0);
        // consumidores falham FECHADO: tudo desligado
        const cfg = await svc.lerConfig();
        assert.deepEqual(cfg, { editor: false, exibir: false, operacao: false, mapa: false });
    } finally {
        prisma.appConfig.findUnique = orig.f;
        prisma.appConfig.upsert = orig.u;
    }
});

test('gravarConfig: só aceita boolean estrito e ignora chaves desconhecidas', async () => {
    const orig = { f: prisma.appConfig.findUnique, u: prisma.appConfig.upsert };
    let gravado = null;
    prisma.appConfig.findUnique = async () => ({ value: { editor: false, exibir: true } });
    prisma.appConfig.upsert = async ({ update }) => { gravado = update.value; return {}; };
    try {
        await assert.rejects(() => svc.gravarConfig({ editor: 'sim' }), (e) => e.status === 400);
        const r = await svc.gravarConfig({ mapa: true, foo: true }, { id: 'u1', nome: 'Admin' });
        assert.deepEqual(r, { editor: false, exibir: true, operacao: false, mapa: true });
        assert.deepEqual(gravado, r);
    } finally {
        prisma.appConfig.findUnique = orig.f;
        prisma.appConfig.upsert = orig.u;
    }
});

// ── Endereço de entrega DIGITADO + link da localização (12/2026) — prisma simulado ──
// Simula pedido + pedidos_local_entrega em memória
function simularPedidoComum(pedidoOverrides = {}, linhaInicial = null) {
    const estado = { linha: linhaInicial, criados: 0, apagados: 0, audits: [] };
    const orig = {
        pf: prisma.pedido.findUnique, lf: prisma.pedidoLocalEntrega.findUnique, lc: prisma.pedidoLocalEntrega.create,
        lu: prisma.pedidoLocalEntrega.updateMany, ld: prisma.pedidoLocalEntrega.deleteMany, al: prisma.auditLog.create,
    };
    prisma.pedido.findUnique = async () => ({ id: 'p1', cancelado: false, statusEntrega: 'PENDENTE', statusEnvio: 'RECEBIDO', devolucaoFinalizada: false, ...pedidoOverrides });
    prisma.pedidoLocalEntrega.findUnique = async () => estado.linha;
    prisma.pedidoLocalEntrega.create = async ({ data }) => { estado.criados++; estado.linha = { ...data, updatedAt: new Date() }; return estado.linha; };
    prisma.pedidoLocalEntrega.updateMany = async ({ data }) => { estado.linha = { ...estado.linha, ...data, updatedAt: new Date(Date.now() + 1) }; return { count: 1 }; };
    prisma.pedidoLocalEntrega.deleteMany = async () => { estado.apagados++; estado.linha = null; return { count: 1 }; };
    prisma.auditLog.create = async ({ data }) => { estado.audits.push(data); return data; };
    estado.restaurar = () => {
        prisma.pedido.findUnique = orig.pf; prisma.pedidoLocalEntrega.findUnique = orig.lf; prisma.pedidoLocalEntrega.create = orig.lc;
        prisma.pedidoLocalEntrega.updateMany = orig.lu; prisma.pedidoLocalEntrega.deleteMany = orig.ld; prisma.auditLog.create = orig.al;
    };
    return estado;
}

test('gravarEnderecoDoPedido: grava texto+link (AVULSO), repetir = gravado:false, só link não mexe no texto, apagar tudo apaga a linha', async () => {
    const st = simularPedidoComum();
    try {
        const a = { id: 'u1', nome: 'Escritório' };
        let r = await svc.gravarEnderecoDoPedido({ pedidoId: 'p1', texto: '  Rua A, 1  ', link: 'maps.app.goo.gl/x', autor: a });
        assert.deepEqual([r.gravado, r.texto, r.link], [true, 'Rua A, 1', 'https://maps.app.goo.gl/x']);
        assert.equal(st.linha.modo, 'AVULSO');
        assert.equal(st.linha.logradouro, null);
        assert.equal(st.linha.pontoGps, null);
        assert.equal(st.linha.atualizadoPorNome, 'Escritório');
        assert.equal(st.audits.length, 1);

        r = await svc.gravarEnderecoDoPedido({ pedidoId: 'p1', texto: 'Rua A, 1', link: 'https://maps.app.goo.gl/x', autor: a });
        assert.equal(r.gravado, false);
        assert.equal(st.audits.length, 1); // idempotente: não loga de novo

        r = await svc.gravarEnderecoDoPedido({ pedidoId: 'p1', texto: undefined, link: null, autor: a });
        assert.deepEqual([r.gravado, r.texto, r.link], [true, 'Rua A, 1', null]); // texto intacto

        r = await svc.gravarEnderecoDoPedido({ pedidoId: 'p1', texto: null, link: undefined, autor: a });
        assert.equal(r.gravado, true);
        assert.equal(st.apagados, 1); // AVULSO só tinha o texto digitado e nenhum link: linha apagada
        assert.equal(st.linha, null);
    } finally { st.restaurar(); }
});

test('gravarEnderecoDoPedido: texto livre zera o estruturado/ponto antigo; limpar não apaga linha que ainda tem estruturado nem a que tem carimbo de entrega', async () => {
    const st = simularPedidoComum({}, { pedidoId: 'p1', modo: 'AVULSO', logradouro: 'Rua Velha', numero: '5', pontoGps: '-26.3,-48.8', enderecoTexto: null, linkLocalizacao: null, destinoConcluido: null, updatedAt: new Date() });
    try {
        await svc.gravarEnderecoDoPedido({ pedidoId: 'p1', texto: 'Texto novo', link: undefined, autor: null, origem: 'ANA' });
        assert.deepEqual([st.linha.logradouro, st.linha.numero, st.linha.pontoGps, st.linha.enderecoTexto], [null, null, null, 'Texto novo']);
        assert.equal(st.linha.atualizadoPorNome, 'Ana (WhatsApp)');
    } finally { st.restaurar(); }

    const st2 = simularPedidoComum({}, { pedidoId: 'p1', modo: 'AVULSO', logradouro: 'Rua Velha', enderecoTexto: 'x', linkLocalizacao: 'https://a.com/x', destinoConcluido: null, updatedAt: new Date() });
    try {
        await svc.gravarEnderecoDoPedido({ pedidoId: 'p1', texto: null, link: null, autor: null });
        assert.equal(st2.apagados, 0);               // sobrou o estruturado: não apaga
        assert.equal(st2.linha.logradouro, 'Rua Velha');
        assert.equal(st2.linha.enderecoTexto, null);
    } finally { st2.restaurar(); }

    const st3 = simularPedidoComum({}, { pedidoId: 'p1', modo: null, enderecoTexto: 'x', linkLocalizacao: null, destinoConcluido: 'PEDIDO', updatedAt: new Date() });
    try {
        await svc.gravarEnderecoDoPedido({ pedidoId: 'p1', texto: null, link: null, autor: null });
        assert.equal(st3.apagados, 0);               // carimbo de entrega preserva a linha
        assert.equal(st3.linha.enderecoTexto, null);
    } finally { st3.restaurar(); }
});

test('gravarEnderecoDoPedido: validações e travas do pedido (400 link/texto, 409 cancelado/entregue/excluído/devolvido)', async () => {
    const st = simularPedidoComum();
    try {
        await assert.rejects(() => svc.gravarEnderecoDoPedido({ pedidoId: 'p1', texto: 'x', link: 'javascript:alert(1)' }), (e) => e.status === 400 && e.codigo === 'LINK_INVALIDO');
        await assert.rejects(() => svc.gravarEnderecoDoPedido({ pedidoId: 'p1', texto: 'x'.repeat(501), link: null }), (e) => e.status === 400 && e.codigo === 'ENDERECO_LONGO');
        assert.equal(st.criados, 0); // nada gravado nas recusas
    } finally { st.restaurar(); }
    const casos = [[{ cancelado: true }, 'PEDIDO_CANCELADO'], [{ statusEntrega: 'ENTREGUE' }, 'ENTREGA_NAO_PENDENTE'], [{ statusEnvio: 'EXCLUIDO' }, 'PEDIDO_EXCLUIDO'], [{ devolucaoFinalizada: true }, 'PEDIDO_DEVOLVIDO']];
    for (const [ov, codigo] of casos) {
        const s = simularPedidoComum(ov);
        try { await assert.rejects(() => svc.gravarEnderecoDoPedido({ pedidoId: 'p1', texto: 'x', link: null }), (e) => e.status === 409 && e.codigo === codigo); }
        finally { s.restaurar(); }
    }
});

// Simula kitfesta_pedidos em memória
function simularKit(kitOverrides = {}, pedidoOverrides = {}) {
    const estado = { kit: { id: 'k1', numero: 7, status: 'APROVADO', modo: 'entrega', pedidoId: null, updatedAt: new Date(), enderecoEntrega: 'Rua A, 1', linkLocalizacao: null, enderecoEditadoEquipeEm: null, ...kitOverrides }, audits: [], conflitos: 0 };
    const orig = { kf: prisma.kitFestaPedido.findUnique, ku: prisma.kitFestaPedido.updateMany, pf: prisma.pedido.findUnique, al: prisma.auditLog.create, tx: prisma.$transaction, lu: prisma.pedidoLocalEntrega.updateMany };
    estado.escolhasLimpas = [];
    estado.opcoesTx = [];
    prisma.$transaction = async (fn, opcoes) => { estado.opcoesTx.push(opcoes); return fn(prisma); };
    prisma.pedidoLocalEntrega.updateMany = async (args) => { estado.escolhasLimpas.push(args); return { count: 1 }; };
    prisma.kitFestaPedido.findUnique = async () => ({ ...estado.kit });
    prisma.kitFestaPedido.updateMany = async ({ data }) => {
        if (estado.conflitos > 0) { estado.conflitos--; return { count: 0 }; }
        estado.kit = { ...estado.kit, ...data, updatedAt: new Date(Date.now() + 1) }; return { count: 1 };
    };
    prisma.pedido.findUnique = async () => ({ id: 'p1', cancelado: false, statusEntrega: 'PENDENTE', statusEnvio: 'RECEBIDO', devolucaoFinalizada: false, ...pedidoOverrides });
    prisma.auditLog.create = async ({ data }) => { estado.audits.push(data); return data; };
    estado.restaurar = () => { prisma.$transaction = orig.tx; prisma.pedidoLocalEntrega.updateMany = orig.lu; prisma.kitFestaPedido.findUnique = orig.kf; prisma.kitFestaPedido.updateMany = orig.ku; prisma.pedido.findUnique = orig.pf; prisma.auditLog.create = orig.al; };
    return estado;
}

test('gravarEnderecoDoKit: equipe carimba; ANA zera o carimbo só quando muda o texto; idempotente; texto nunca vazio; só o link pode ser limpo', async () => {
    const st = simularKit();
    try {
        let r = await svc.gravarEnderecoDoKit({ kitId: 'k1', texto: 'Rua B, 2', link: 'https://maps.app.goo.gl/k', autor: { id: 'u1', nome: 'Letícia' }, origem: 'EQUIPE' });
        assert.deepEqual([r.gravado, r.texto, r.link], [true, 'Rua B, 2', 'https://maps.app.goo.gl/k']);
        assert.ok(st.kit.enderecoEditadoEquipeEm instanceof Date);
        assert.equal(st.audits[0].acao, 'ENDERECO_ENTREGA_EDITADO');

        r = await svc.gravarEnderecoDoKit({ kitId: 'k1', texto: 'Rua B, 2', link: 'https://maps.app.goo.gl/k', autor: null, origem: 'EQUIPE' });
        assert.equal(r.gravado, false);
        assert.equal(st.audits.length, 1);

        // ANA muda só o link: o carimbo da equipe FICA (o endereço da equipe continua protegido)
        r = await svc.gravarEnderecoDoKit({ kitId: 'k1', texto: undefined, link: null, autor: null, origem: 'ANA' });
        assert.deepEqual([r.gravado, r.texto, r.link], [true, 'Rua B, 2', null]);
        assert.ok(st.kit.enderecoEditadoEquipeEm instanceof Date);
        // ANA muda o texto: carimbo zera
        r = await svc.gravarEnderecoDoKit({ kitId: 'k1', texto: 'Rua C, 3', link: undefined, autor: null, origem: 'ANA' });
        assert.equal(r.gravado, true);
        assert.equal(st.kit.enderecoEditadoEquipeEm, null);

        await assert.rejects(() => svc.gravarEnderecoDoKit({ kitId: 'k1', texto: '  ', link: null, origem: 'EQUIPE' }), (e) => e.status === 400 && e.codigo === 'ENDERECO_VAZIO');
        await assert.rejects(() => svc.gravarEnderecoDoKit({ kitId: 'k1', texto: null, link: null, origem: 'EQUIPE' }), (e) => e.status === 400 && e.codigo === 'ENDERECO_VAZIO');
        assert.equal(st.kit.enderecoEntrega, 'Rua C, 3'); // recusa não apaga nada
    } finally { st.restaurar(); }
});

test('gravarEnderecoDoKit: equipe mexendo SÓ no link não carimba nem apaga carimbo existente', async () => {
    // sem carimbo: muda só o link -> continua sem carimbo
    let st = simularKit();
    try {
        const r = await svc.gravarEnderecoDoKit({ kitId: 'k1', texto: undefined, link: 'https://maps.app.goo.gl/x', autor: null, origem: 'EQUIPE' });
        assert.equal(r.gravado, true);
        assert.equal(st.kit.enderecoEditadoEquipeEm, null);
    } finally { st.restaurar(); }
    // com carimbo: muda só o link -> carimbo permanece o mesmo
    const antes = new Date('2026-12-01T10:00:00Z');
    st = simularKit({ enderecoEditadoEquipeEm: antes });
    try {
        await svc.gravarEnderecoDoKit({ kitId: 'k1', texto: undefined, link: 'https://maps.app.goo.gl/y', autor: null, origem: 'EQUIPE' });
        assert.equal(st.kit.enderecoEditadoEquipeEm, antes);
        // mudando o TEXTO, carimba de novo
        await svc.gravarEnderecoDoKit({ kitId: 'k1', texto: 'Rua Nova, 5', link: undefined, autor: null, origem: 'EQUIPE' });
        assert.ok(st.kit.enderecoEditadoEquipeEm instanceof Date && st.kit.enderecoEditadoEquipeEm !== antes);
    } finally { st.restaurar(); }
});

test('gravarEnderecoDoKit: retirada, encerrado, pedido não pendente, inexistente e conflito', async () => {
    const quero = async (kitOv, pedOv, codigoEsperado, status = 409) => {
        const st = simularKit(kitOv, pedOv);
        try { await assert.rejects(() => svc.gravarEnderecoDoKit({ kitId: 'k1', texto: 'Rua N, 9', link: null, origem: 'EQUIPE' }), (e) => e.status === status && (e.codigo || null) === codigoEsperado); }
        finally { st.restaurar(); }
    };
    await quero({ modo: 'retirada' }, {}, 'RETIRADA');
    await quero({ status: 'RECUSADO' }, {}, 'KIT_ENCERRADO');
    await quero({ status: 'CANCELADO' }, {}, 'KIT_ENCERRADO');
    await quero({ status: 'CONVERTIDO', pedidoId: 'p1' }, { statusEntrega: 'ENTREGUE' }, 'ENTREGA_NAO_PENDENTE');
    await quero({ status: 'CONVERTIDO', pedidoId: 'p1' }, { cancelado: true }, 'PEDIDO_CANCELADO');

    // convertido com pedido pendente edita
    const ok = simularKit({ status: 'CONVERTIDO', pedidoId: 'p1' });
    try { assert.equal((await svc.gravarEnderecoDoKit({ kitId: 'k1', texto: 'Rua N, 9', link: null, origem: 'EQUIPE' })).gravado, true); } finally { ok.restaurar(); }

    // inexistente
    const orig = prisma.kitFestaPedido.findUnique;
    prisma.kitFestaPedido.findUnique = async () => null;
    try { await assert.rejects(() => svc.gravarEnderecoDoKit({ kitId: 'x', texto: 'a', link: null }), (e) => e.status === 404); } finally { prisma.kitFestaPedido.findUnique = orig; }

    // conflito: perde a corrida 1x, relê e grava; perde 3x, devolve 409 CONFLITO
    const c1 = simularKit(); c1.conflitos = 1;
    try { assert.equal((await svc.gravarEnderecoDoKit({ kitId: 'k1', texto: 'Rua N, 9', link: null, origem: 'EQUIPE' })).gravado, true); } finally { c1.restaurar(); }
    const c3 = simularKit(); c3.conflitos = 5;
    try { await assert.rejects(() => svc.gravarEnderecoDoKit({ kitId: 'k1', texto: 'Rua N, 9', link: null, origem: 'EQUIPE' }), (e) => e.status === 409 && e.codigo === 'CONFLITO'); } finally { c3.restaurar(); }
});

test('anexarEnderecoDigitado: só pedido comum com algo digitado ganha enderecoEntregaPedido; pedido de Kit e pedido sem dado ficam idênticos', async () => {
    const orig = prisma.pedidoLocalEntrega.findMany;
    let consultados = null;
    prisma.pedidoLocalEntrega.findMany = async ({ where }) => {
        consultados = where.pedidoId.in;
        return [
            { pedidoId: 'a', enderecoTexto: 'Rua Flores, 12, Centro', linkLocalizacao: 'https://maps.app.goo.gl/a' },
            { pedidoId: 'b', enderecoTexto: null, linkLocalizacao: 'https://maps.app.goo.gl/b' },
            { pedidoId: 'c', enderecoTexto: '  ', linkLocalizacao: null }, // vazio: não anexa
        ];
    };
    try {
        const cli = { End_Logradouro: 'Rua das Flores', End_Numero: '12' };
        const pedidos = [
            { id: 'a', cliente: cli, kitFestaPedido: null }, { id: 'b', cliente: cli, kitFestaPedido: null }, { id: 'c', cliente: cli, kitFestaPedido: null },
            { id: 'd', cliente: cli, kitFestaPedido: null }, { id: 'k', cliente: cli, kitFestaPedido: { numero: 1 } },
        ];
        const r = await svc.anexarEnderecoDigitado(pedidos);
        assert.equal(r, pedidos);
        assert.deepEqual(consultados, ['a', 'b', 'c', 'd']); // pedido de Kit nem é consultado
        assert.deepEqual(pedidos[0].enderecoEntregaPedido, { texto: 'Rua Flores, 12, Centro', link: 'https://maps.app.goo.gl/a', divergeCadastro: true });
        assert.deepEqual(pedidos[1].enderecoEntregaPedido, { texto: null, link: 'https://maps.app.goo.gl/b', divergeCadastro: null });
        for (const i of [2, 3, 4]) assert.equal('enderecoEntregaPedido' in pedidos[i], false);
        // lista sem candidatos: nem consulta o banco
        consultados = undefined;
        await svc.anexarEnderecoDigitado([{ id: 'k', kitFestaPedido: { numero: 1 } }]);
        assert.equal(consultados, undefined);
    } finally { prisma.pedidoLocalEntrega.findMany = orig; }
});

test('Kit: texto NOVO limpa a escolha de local do pedido (na mesma transação); só o link ou Kit sem pedido não limpam', async () => {
    let st = simularKit({ status: 'CONVERTIDO', pedidoId: 'p1' });
    try {
        await svc.gravarEnderecoDoKit({ kitId: 'k1', texto: undefined, link: 'https://maps.app.goo.gl/z', origem: 'EQUIPE' });
        assert.equal(st.escolhasLimpas.length, 0);
        await svc.gravarEnderecoDoKit({ kitId: 'k1', texto: 'Rua Nova, 5', link: undefined, origem: 'ANA' });
        assert.equal(st.escolhasLimpas.length, 1);
        assert.deepEqual(st.escolhasLimpas[0].where, { pedidoId: 'p1', modo: { not: null } });
        assert.deepEqual([st.escolhasLimpas[0].data.modo, st.escolhasLimpas[0].data.pontoGps, st.escolhasLimpas[0].data.cidade], [null, null, null]);
        assert.deepEqual(st.opcoesTx, [{ timeout: 20000, maxWait: 10000 }]);
    } finally { st.restaurar(); }
    st = simularKit();
    try {
        await svc.gravarEnderecoDoKit({ kitId: 'k1', texto: 'Rua Nova, 5', link: undefined, origem: 'EQUIPE' });
        assert.equal(st.escolhasLimpas.length, 0);
    } finally { st.restaurar(); }
});

test('gravarDoPedido: LOJA sem loja (ou removida) -> 409 SEM_LOJA sem gravar; com loja grava e repetir é idempotente', async () => {
    const st = simularPedidoComum({ clienteId: 'c1' });
    const orig = prisma.clienteLocalEntrega.findUnique;
    try {
        for (const loja of [null, { ativo: false, logradouro: 'Rua L', cidade: 'J' }]) {
            prisma.clienteLocalEntrega.findUnique = async () => loja;
            await assert.rejects(() => svc.gravarDoPedido({ pedidoId: 'p1', modo: 'LOJA' }), (e) => e.status === 409 && e.codigo === 'SEM_LOJA');
        }
        assert.equal(st.criados, 0);
        prisma.clienteLocalEntrega.findUnique = async () => ({ ativo: true, logradouro: 'Rua L', cidade: 'Joinville' });
        assert.equal((await svc.gravarDoPedido({ pedidoId: 'p1', modo: 'LOJA' })).gravado, true);
        assert.equal(st.linha.modo, 'LOJA');
        assert.equal((await svc.gravarDoPedido({ pedidoId: 'p1', modo: 'LOJA' })).gravado, false);
        // trocar para cadastro limpa link que estivesse na linha
        // link digitado na linha: sem a permissão do endereço digitado NÃO apaga (403, linha intacta)
        st.linha.linkLocalizacao = 'https://a.com/x';
        await assert.rejects(() => svc.gravarDoPedido({ pedidoId: 'p1', modo: 'CADASTRO' }), (e) => e.status === 403 && e.codigo === 'SEM_PERMISSAO');
        assert.deepEqual([st.linha.modo, st.linha.linkLocalizacao], ['LOJA', 'https://a.com/x']);
        // com a permissão apaga e registra o valor anterior no AuditLog
        const logs = [];
        const origLog = prisma.auditLog.create;
        prisma.auditLog.create = async ({ data }) => { logs.push(data); return {}; };
        try {
            assert.equal((await svc.gravarDoPedido({ pedidoId: 'p1', modo: 'CADASTRO', podeApagarEndereco: true })).gravado, true);
        } finally { prisma.auditLog.create = origLog; }
        assert.deepEqual([st.linha.modo, st.linha.linkLocalizacao], ['CADASTRO', null]);
        // valor digitado apagado (ENDERECO_ENTREGA_EDITADO) + a troca de local (LOCAL_ENTREGA_PEDIDO)
        assert.deepEqual(logs.map((l) => l.acao).sort(), ['ENDERECO_ENTREGA_EDITADO', 'LOCAL_ENTREGA_PEDIDO']);
        assert.deepEqual(JSON.parse(logs.find((l) => l.acao === 'ENDERECO_ENTREGA_EDITADO').detalhes).antes, { texto: null, link: 'https://a.com/x' });
        const troca = JSON.parse(logs.find((l) => l.acao === 'LOCAL_ENTREGA_PEDIDO').detalhes);
        assert.deepEqual([troca.antes.modo, troca.depois.modo, troca.via], ['LOJA', 'CADASTRO', 'local-entrega']);
    } finally { prisma.clienteLocalEntrega.findUnique = orig; st.restaurar(); }
});

test('gravarEnderecoDoPedido: apagar o texto de um "outro endereço" com cidade não deixa a cidade solta para trás', async () => {
    const st = simularPedidoComum({}, { pedidoId: 'p1', modo: 'AVULSO', cidade: 'Joinville', enderecoTexto: 'Rua XV, 80', linkLocalizacao: null, destinoConcluido: null, updatedAt: new Date() });
    try {
        await svc.gravarEnderecoDoPedido({ pedidoId: 'p1', texto: null, link: undefined, autor: null });
        assert.equal(st.apagados, 1);
        assert.equal(st.linha, null);
    } finally { st.restaurar(); }
});

// ── Remover a loja ──
function simularRemocao() {
    const lojaRow = { clienteUuid: 'c1', ativo: true, logradouro: 'Rua Dona Francisca', numero: '500', cidade: 'Joinville', pontoGps: null };
    const base = (id, extra) => ({ id, numero: Number(id.slice(1)), especial: false, bonificacao: false, dataVenda: new Date('2026-12-20'), embarque: null, localEntrega: null, kitFestaPedido: null, ...extra });
    const estado = { loja: lojaRow, logs: [], atualizados: null, where: null, wheres: [], opcoesTx: null };
    const candidatos = [
        base('p1', { localEntrega: { modo: 'LOJA' }, embarque: { numero: 123 } }),                       // volta (em carga)
        base('p2', { localEntrega: { modo: 'AVULSO', cidade: 'Blumenau', enderecoTexto: 'Rua Z' } }),   // tem cidade: continua
        base('p3', { localEntrega: { modo: 'AVULSO', enderecoTexto: 'Rua sem cidade, 1' } }),           // volta
        base('p4', { kitFestaPedido: { modo: 'entrega', enderecoEntrega: 'Rua Dona Francisca, 500, Joinville' } }), // volta
        base('p5', { kitFestaPedido: { modo: 'entrega', enderecoEntrega: 'Rua das Flores, 12' } }),     // já era cadastro
        base('p6', { kitFestaPedido: { modo: 'retirada', enderecoEntrega: null } }),
    ];
    const orig = {
        cf: prisma.cliente.findUnique, lf: prisma.clienteLocalEntrega.findUnique, lu: prisma.clienteLocalEntrega.updateMany,
        pm: prisma.pedido.findMany, plm: prisma.pedidoLocalEntrega.findMany, plu: prisma.pedidoLocalEntrega.updateMany,
        log: prisma.clienteLocalEntregaLog.create, tx: prisma.$transaction,
    };
    prisma.cliente.findUnique = async () => ({ UUID: 'c1', End_Logradouro: 'Rua das Flores', End_Numero: '12', End_Cidade: 'Araquari' });
    prisma.clienteLocalEntrega.findUnique = async () => ({ ...estado.loja });
    prisma.clienteLocalEntrega.updateMany = async ({ data }) => {
        if (!estado.loja.ativo) return { count: 0 };
        estado.loja = { ...estado.loja, ...data }; return { count: 1 };
    };
    // `estado.where` = o where de pedidosAfetadosPelaLoja (1ª consulta), de onde quer que venham as chamadas seguintes.
    // Com o recurso de rotas ligado, `desativar` ainda consulta os pedidos em carga do cliente para marcar as rotas salvas
    // (rotaSalva.marcarRecalcularPorClientes, where com `embarqueId`): essa NÃO é a consulta conferida e devolve [] (sem
    // pedidos → nenhuma rota é tocada, nada bate no banco real).
    prisma.pedido.findMany = async ({ where }) => {
        estado.wheres.push(where);
        if (where && Object.prototype.hasOwnProperty.call(where, 'embarqueId')) return [];
        if (!estado.where) estado.where = where;
        return candidatos;
    };
    prisma.pedidoLocalEntrega.findMany = async () => [{ pedidoId: 'p1' }];
    prisma.pedidoLocalEntrega.updateMany = async (args) => { estado.atualizados = args; return { count: 1 }; };
    prisma.clienteLocalEntregaLog.create = async ({ data }) => { estado.logs.push(data); return data; };
    prisma.$transaction = async (fn, opcoes) => { estado.opcoesTx = opcoes; return fn(prisma); };
    estado.restaurar = () => {
        prisma.cliente.findUnique = orig.cf; prisma.clienteLocalEntrega.findUnique = orig.lf; prisma.clienteLocalEntrega.updateMany = orig.lu;
        prisma.pedido.findMany = orig.pm; prisma.pedidoLocalEntrega.findMany = orig.plm; prisma.pedidoLocalEntrega.updateMany = orig.plu;
        prisma.clienteLocalEntregaLog.create = orig.log; prisma.$transaction = orig.tx;
    };
    return estado;
}

test('remover a loja: lista quem volta ao cadastro (inclusive em carga), converte os LOJA em CADASTRO e registra no log', async () => {
    const st = simularRemocao();
    try {
        const r = await svc.desativar({ clienteUuid: 'c1', origem: 'CADASTRO', autor: { id: 'u1', nome: 'Escritório' } });
        assert.equal(r.desativado, true);
        assert.deepEqual(r.pedidosAfetados.map((p) => [p.id, p.modo, p.embarqueNumero]), [['p1', 'LOJA', 123], ['p3', 'AVULSO', null], ['p4', 'KIT', null]]);
        assert.deepEqual([st.atualizados.data.modo, st.atualizados.data.linkLocalizacao], ['CADASTRO', null]);
        assert.deepEqual(st.atualizados.where, { pedidoId: { in: ['p1'] }, modo: 'LOJA' });
        assert.deepEqual(st.logs[0].depois.pedidosVoltaramAoCadastro, ['p1']);
        assert.deepEqual(st.opcoesTx, { timeout: 20000, maxWait: 10000 });
        assert.deepEqual([st.where.statusEntrega, st.where.cancelado], ['PENDENTE', false]);

        // 2º clique: nada a fazer, sem log novo
        const de_novo = await svc.desativar({ clienteUuid: 'c1' });
        assert.deepEqual([de_novo.desativado, de_novo.pedidosAfetados], [false, []]);
        assert.equal(st.logs.length, 1);
        assert.deepEqual(await svc.pedidosAfetadosPelaLoja('c1'), []); // sem loja ativa não há afetados
    } finally { st.restaurar(); }
});

// ── Config: ligadoEm ──
test('gravarConfig: ligadoEm nasce na 1ª vez que as três ligam, NUNCA é regravado (desligar e religar mantém a data)', async () => {
    const orig = { f: prisma.appConfig.findUnique, u: prisma.appConfig.upsert };
    let value = {};
    prisma.appConfig.findUnique = async () => ({ value });
    prisma.appConfig.upsert = async ({ update }) => { value = update.value; return {}; };
    try {
        assert.equal('ligadoEm' in await svc.gravarConfig({ editor: true }), false);
        assert.equal('ligadoEm' in await svc.gravarConfig({ exibir: true, operacao: true }), false);
        const ligado = await svc.gravarConfig({ mapa: true });
        assert.ok(!Number.isNaN(Date.parse(ligado.ligadoEm)));
        const primeira = ligado.ligadoEm;
        assert.equal((await svc.gravarConfig({ editor: false })).ligadoEm, primeira);
        // desliga: a resposta é a de sempre (sem a chave), mas o banco GUARDA a data da 1ª vez
        assert.equal('ligadoEm' in await svc.gravarConfig({ operacao: false }), false);
        assert.equal(value.ligadoEm, primeira);
        // consumidores (lerConfig) com o recurso desligado também não enxergam a chave
        assert.equal('ligadoEm' in await svc.lerConfig(), false);
        // religa bem depois: a data NÃO é renovada
        await new Promise((r) => setTimeout(r, 15));
        const religado = await svc.gravarConfig({ operacao: true });
        assert.equal(religado.ligadoEm, primeira);
        assert.equal(value.ligadoEm, primeira);
        // ligar em etapas depois da 1ª vez também não mexe
        await svc.gravarConfig({ mapa: false });
        assert.equal((await svc.gravarConfig({ mapa: true })).ligadoEm, primeira);
        // valor inválido guardado é ignorado e a próxima ligação carimba de novo
        value = { editor: false, exibir: false, operacao: false, mapa: false, ligadoEm: 'lixo' };
        const novo = await svc.gravarConfig({ exibir: true, operacao: true, mapa: true });
        assert.ok(novo.ligadoEm !== 'lixo' && !Number.isNaN(Date.parse(novo.ligadoEm)));
    } finally { prisma.appConfig.findUnique = orig.f; prisma.appConfig.upsert = orig.u; }
});
