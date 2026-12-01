// Cobrança em Rota — Entrega 2: "Receber de um cliente" (POST /api/cobrancas-rota/receber),
// caixa fechado, guardas de excluir/"não consegui cobrar" e as regras ENTREGA_DA_MINHA_CARGA / ENTREGA_EM_CARGA.
// Prisma falso em memória (nunca toca banco). As corridas REAIS (Postgres, FOR UPDATE) são provadas
// pelo script backend/scripts/teste-receber-cliente-rota.js, no banco de teste.
//
// O banco falso imita o que importa: transação com ROLLBACK quando o callback lança, transações
// uma de cada vez (efeito da trava FOR UPDATE da parcela), `where` com status em update/deleteMany.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const express = require('express');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-receber-cliente-0123456789';

const { stubModule } = require('./helpers/mockPrisma');
const { startTestServer } = require('./helpers/httpServer');

const R = (rel) => path.join(__dirname, '..', rel);
const hojeSP = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

// ── Banco falso ─────────────────────────────────────────────────────────────────────
let banco, escritas, opcoesTx, antesDaTransacao;

const USUARIOS = {
    mot: { permissoes: { Pode_Cobrar_Titulo_Rota: true } },
    mot2: { permissoes: { Pode_Cobrar_Titulo_Rota: true } },
    adm: { permissoes: { admin: true } },
    prod: { permissoes: { Pode_Ver_Receitas: true } },          // perfil Produção: sem permissão de cobrar
    escr: { permissoes: { Pode_Acessar_Embarque: true, Pode_Editar_Caixa: true } },
};

// Duas notas do mesmo cliente: a ANTIGA (410,88) e a nova (468,10) — o caso do aceite 1
function nota(id, { valor, venc, numero, numeroParcela = 1, conta = {}, pedido = {}, parcela = {} }) {
    return {
        parcela: { id, contaReceberId: `c-${id}`, numeroParcela, valor, valorPago: null, valorDescontoTotal: 0, status: 'PENDENTE', dataVencimento: new Date(`${venc}T12:00:00Z`), ...parcela },
        conta: {
            id: `c-${id}`, clienteId: 'cli1', pedidoId: `ped-${id}`, status: 'ABERTO',
            cliente: { UUID: 'cli1', Nome: 'Cliente Ficticio Teste', NomeFantasia: 'Cliente Ficticio Teste', idVendedor: null },
            pedido: {
                numero, especial: false, bonificacao: false, cancelado: false, statusEnvio: 'RECEBIDO', situacaoCA: null,
                statusEntrega: 'ENTREGUE', dataEntrega: new Date('2026-10-02T12:00:00Z'), dataVenda: new Date(`${venc}T12:00:00Z`),
                nomeCondicaoPagamento: '7 dias - Boleto', pagamentosReais: [], cobrancasAsaas: [], embarque: null, ...pedido,
            },
            ...conta,
        },
    };
}

function novoBanco({ notas, cobrancas = [], caixas = [], caixaConfig = {} } = {}) {
    banco = {
        notas: notas || [
            nota('pA', { valor: 410.88, venc: '2026-10-10', numero: 101 }),
            nota('pB', { valor: 468.10, venc: '2026-11-10', numero: 102 }),
        ],
        cobrancas: cobrancas.map((c, i) => ({
            id: `cob${i + 1}`, embarqueId: null, status: 'PENDENTE', cobradoPorId: null, cobradoEm: null, dataReferencia: null,
            valorCobrado: null, formaPagamentoNome: null, createdAt: new Date(2026, 10, 1, 0, 0, i), ...c,
        })),
        caixas,
        config: { caixa_conferencia: caixaConfig },
        atendimentos: [],
    };
    escritas = [];
    opcoesTx = [];
    antesDaTransacao = null;
}

const copia = (o) => (o ? { ...o } : o);
const ativa = (c) => ['PENDENTE', 'COBRADA'].includes(c.status);

function cobrancaCompleta(c) {
    const n = banco.notas.find((x) => x.parcela.id === c.parcelaId);
    const emb = c.embarqueId ? { id: c.embarqueId, numero: 7, responsavelId: c.responsavelCarga || 'mot' } : null;
    return {
        ...c, embarque: emb, cobradoPor: c.cobradoPorId ? { id: c.cobradoPorId, nome: 'Motorista' } : null,
        parcela: {
            ...n.parcela,
            contaReceber: { ...n.conta, cliente: n.conta.cliente, parcelas: [{ id: n.parcela.id }],
                pedido: { numero: n.conta.pedido.numero, especial: n.conta.pedido.especial, dataVenda: n.conta.pedido.dataVenda } },
        },
    };
}

const casaCampo = (valor, filtro) => {
    if (filtro && typeof filtro === 'object' && !(filtro instanceof Date)) {
        if ('in' in filtro) return filtro.in.includes(valor);
        if ('not' in filtro) return valor !== filtro.not;
        throw new Error(`filtro não imitado: ${JSON.stringify(filtro)}`);
    }
    return valor === filtro;
};
const casa = (linha, where = {}) => Object.entries(where).every(([campo, f]) => casaCampo(linha[campo], f));

function cliente() {
    const grava = (nome) => escritas.push(nome);
    return {
        vendedor: {
            findUnique: async ({ where }) => USUARIOS[where.id] ? { ...USUARIOS[where.id], nome: where.id, ativo: true, agente: false } : null,
        },
        appConfig: {
            findUnique: async ({ where }) => ({ value: banco.config[where.key] || {} }),
            upsert: async () => ({}),
        },
        caixaDiario: {
            findUnique: async ({ where }) => {
                const { vendedorId, dataReferencia } = where.vendedorId_dataReferencia;
                return copia(banco.caixas.find((c) => c.vendedorId === vendedorId && c.dataReferencia === dataReferencia)) || null;
            },
        },
        atendimento: { create: async ({ data }) => { banco.atendimentos.push(data); return data; } },
        embarque: { findUnique: async () => ({ versao: 1 }) },
        embarqueVersaoLog: { create: async () => ({}) },
        $queryRaw: async () => { grava('trava'); return []; },
        cobrancaRota: {
            findMany: async ({ where }) => banco.cobrancas.filter((c) => casa(c, where)).map(copia),
            findFirst: async ({ where }) => {
                const c = banco.cobrancas.find((x) => casa(x, where));
                return c ? { status: c.status, embarque: c.embarqueId ? { numero: 7 } : null } : null;
            },
            findUnique: async ({ where }) => {
                const c = banco.cobrancas.find((x) => x.id === where.id);
                return c ? cobrancaCompleta(c) : null;
            },
            create: async ({ data }) => {
                grava('cobrancaRota.create');
                const linha = { id: `cob${banco.cobrancas.length + 1}`, embarqueId: null, createdAt: new Date(), ...data };
                banco.cobrancas.push(linha);
                return copia(linha);
            },
            update: async ({ where, data }) => {
                grava('cobrancaRota.update');
                const alvo = banco.cobrancas.find((x) => casa(x, where));
                if (!alvo) throw Object.assign(new Error('Record to update not found.'), { code: 'P2025' });
                Object.assign(alvo, data);
                return cobrancaCompleta(alvo);
            },
            updateMany: async ({ where, data }) => {
                grava('cobrancaRota.updateMany');
                const alvos = banco.cobrancas.filter((x) => casa(x, where));
                alvos.forEach((a) => Object.assign(a, data));
                return { count: alvos.length };
            },
            deleteMany: async ({ where }) => {
                grava('cobrancaRota.deleteMany');
                const antes = banco.cobrancas.length;
                banco.cobrancas = banco.cobrancas.filter((x) => !casa(x, where));
                return { count: antes - banco.cobrancas.length };
            },
        },
    };
}

let fila = Promise.resolve();
const prismaFalso = {
    ...cliente(),
    $transaction: (callback, opcoes) => {
        const rodar = async () => {
            opcoesTx.push(opcoes);
            if (antesDaTransacao) { const mexer = antesDaTransacao; antesDaTransacao = null; mexer(); }
            const foto = structuredClone(banco);
            escritas.push('INICIO');
            try {
                const r = await callback(cliente());
                escritas.push('COMMIT');
                return r;
            } catch (e) {
                banco = foto;
                escritas.push('ROLLBACK');
                throw e;
            }
        };
        const vez = fila.then(rodar);
        fila = vez.catch(() => {});
        return vez;
    },
};

// carregarTitulos do falso: monta { parcela, conta } a partir do banco (a regra real, avaliarTitulo, é a de produção)
const servico = require(R('services/tituloCobravelService.js'));
const carregarTitulosFalso = async (_db, { parcelaIds = null, clienteIds = null } = {}) => banco.notas
    .filter((n) => (parcelaIds ? parcelaIds.includes(n.parcela.id) : clienteIds.includes(n.conta.clienteId)))
    .map((n) => ({
        parcela: {
            ...n.parcela, pagamentos: [], cobrancasAsaas: [],
            cobrancasRota: banco.cobrancas.filter((c) => c.parcelaId === n.parcela.id && ativa(c)).map((c) => ({
                id: c.id, status: c.status, embarque: c.embarqueId ? { numero: 7, responsavelId: c.responsavelCarga || 'mot' } : null,
            })),
        },
        conta: { ...n.conta, parcelas: [n.parcela] },
    }));

stubModule(R('config/database.js'), prismaFalso);
stubModule(R('services/tituloCobravelService.js'), { ...servico, carregarTitulos: carregarTitulosFalso });

const app = express();
app.use(express.json());
app.use('/api/cobrancas-rota', require(R('routes/cobrancasRota.js')));

let http;
test.before(async () => { http = await startTestServer(app); });
test.after(async () => { await http.close(); });

const authDe = (id) => ({ Authorization: `Bearer ${jwt.sign({ id, nome: id }, process.env.JWT_SECRET)}` });
const receber = (corpo, usuario = 'mot') => http.request('POST', '/api/cobrancas-rota/receber', {
    headers: authDe(usuario),
    body: { clienteId: 'cli1', parcelaIds: ['pA', 'pB'], valor: 500, formaPagamentoNome: 'Dinheiro', ...corpo },
});
const desfazer = (id, usuario = 'mot') => http.request('POST', `/api/cobrancas-rota/${id}/desfazer`, { headers: authDe(usuario), body: {} });
const excluir = (id, usuario = 'escr') => http.request('DELETE', `/api/cobrancas-rota/${id}`, { headers: authDe(usuario) });
const naoCobrada = (id, usuario = 'mot') => http.request('POST', `/api/cobrancas-rota/${id}/nao-cobrada`, {
    headers: authDe(usuario), body: { responsavelTipo: 'ESCRITORIO' },
});
const cobrar = (id, usuario = 'mot') => http.request('POST', `/api/cobrancas-rota/${id}/cobrar`, {
    headers: authDe(usuario), body: { valor: 100, formaPagamentoNome: 'Dinheiro' },
});
const gravouAlgo = () => escritas.some((e) => e.startsWith('cobrancaRota.') && e !== 'cobrancaRota.findMany');
const valoresPorNota = () => Object.fromEntries(banco.cobrancas.map((c) => [c.parcelaId, c.valorCobrado]));

// ── Puras: alocação em centavos ─────────────────────────────────────────────────────
const { alocarEmCentavos, ordenarMaisAntigoPrimeiro, centavos } = servico;

test('alocação (aceite 1): 410,88 + 468,10 recebendo 500 → 410,88 e 89,12; sobram 378,98', () => {
    const { aplicados, sobra } = alocarEmCentavos(centavos(500), [centavos(410.88), centavos(468.10)]);
    assert.deepEqual(aplicados, [41088, 8912]);
    assert.equal(sobra, 0);
    assert.equal((centavos(468.10) - aplicados[1]) / 100, 378.98);
});

test('alocação (aceite 1): recebendo 300 só abate a antiga (parcial); a nova fica de fora', () => {
    const { aplicados, sobra } = alocarEmCentavos(centavos(300), [centavos(410.88), centavos(468.10)]);
    assert.deepEqual(aplicados, [30000, 0]);
    assert.equal(sobra, 0);
});

test('alocação: total exato, 1 centavo a mais sobra, e ruído de ponto flutuante não vaza', () => {
    assert.deepEqual(alocarEmCentavos(87898, [41088, 46810]), { aplicados: [41088, 46810], sobra: 0 });
    assert.deepEqual(alocarEmCentavos(87899, [41088, 46810]), { aplicados: [41088, 46810], sobra: 1 });
    // 0,1 + 0,2 e 410,88 não são exatos em ponto flutuante — em centavos fecham certinho
    assert.equal(centavos(0.1 + 0.2), 30);
    assert.equal(centavos(410.88), 41088);
    assert.equal(centavos('468.10'), 46810);
    const tres = alocarEmCentavos(centavos(0.3), [centavos(0.1), centavos(0.1), centavos(0.1)]);
    assert.deepEqual(tres, { aplicados: [10, 10, 10], sobra: 0 });
});

test('ordem: vencimento, depois data da compra, depois parcela, depois id', () => {
    const t = (id, venc, compra, numeroParcela = 1) => ({
        parcela: { id, dataVencimento: new Date(venc), numeroParcela },
        conta: { pedido: { dataVenda: new Date(compra) } },
    });
    const ordem = ordenarMaisAntigoPrimeiro([
        t('z', '2026-11-10', '2026-11-01'),
        t('d', '2026-10-10', '2026-10-05', 2),
        t('c', '2026-10-10', '2026-10-05', 1),
        t('b', '2026-10-10', '2026-09-01', 3),
        t('a', '2026-10-10', '2026-10-05', 1),
    ]).map((x) => x.parcela.id);
    assert.deepEqual(ordem, ['b', 'a', 'c', 'd', 'z']);
});

// ── Puras: ENTREGA_DA_MINHA_CARGA ───────────────────────────────────────────────────
const { avaliarTitulo } = servico;
const avaliarComEntrega = (pedido, extra = {}) => {
    const n = nota('p1', { valor: 300, venc: '2026-11-10', numero: 100, pedido });
    return avaliarTitulo({ parcela: { ...n.parcela, pagamentos: [], cobrancasRota: [], cobrancasAsaas: [] },
        conta: { ...n.conta, parcelas: [n.parcela] }, hojeSP: '2026-11-30', contexto: 'COBRAR', usuarioId: 'mot', ...extra });
};

test('ENTREGA_DA_MINHA_CARGA: pedido pendente na carga de quem cobra fica travado (inclusive admin)', () => {
    const minha = { statusEntrega: 'PENDENTE', embarque: { numero: 7, responsavelId: 'mot' } };
    const r = avaliarComEntrega(minha);
    assert.deepEqual([r.situacao, r.codigo], ['TRAVADO', 'ENTREGA_DA_MINHA_CARGA']);
    assert.match(r.motivo, /entregue por você/);
    assert.equal(avaliarComEntrega(minha, { admin: true }).codigo, 'ENTREGA_DA_MINHA_CARGA');
});

test('ENTREGA_EM_CARGA: pedido pendente na carga de OUTRO motorista fica travado, com o nome e o número', () => {
    const alheia = { statusEntrega: 'PENDENTE', embarque: { numero: 8, responsavelId: 'mot2', responsavel: { nome: 'Motorista Fulano' } } };
    const r = avaliarComEntrega(alheia);
    assert.deepEqual([r.situacao, r.codigo], ['TRAVADO', 'ENTREGA_EM_CARGA']);
    assert.equal(r.motivo, 'Este pedido está na carga #8 de Motorista Fulano e ainda não foi entregue. O pagamento entra na entrega; '
        + 'a nota libera quando a entrega for finalizada ou o pedido sair da carga.');
    // admin também não passa
    assert.equal(avaliarComEntrega(alheia, { admin: true }).codigo, 'ENTREGA_EM_CARGA');
    // fallback sem nome/número
    const sem = avaliarComEntrega({ statusEntrega: 'PENDENTE', embarque: { responsavelId: 'mot2' } });
    assert.equal(sem.codigo, 'ENTREGA_EM_CARGA');
    assert.match(sem.motivo, /^Este pedido está na carga e ainda não foi entregue\./);
});

test('ENTREGA_EM_CARGA: no contexto INSERIR (escritório) trava a carga de qualquer um, inclusive a própria e admin', () => {
    for (const resp of ['mot', 'mot2']) {
        const pedido = { statusEntrega: 'PENDENTE', embarque: { numero: 7, responsavelId: resp, responsavel: { nome: 'Fulano' } } };
        const r = avaliarComEntrega(pedido, { contexto: 'INSERIR', usuarioId: null });
        assert.deepEqual([r.situacao, r.codigo], ['TRAVADO', 'ENTREGA_EM_CARGA']);
        assert.equal(avaliarComEntrega(pedido, { contexto: 'INSERIR', usuarioId: null, admin: true }).codigo, 'ENTREGA_EM_CARGA');
    }
});

test('entrega em carga: o que continua LIVRE (entregue sem pagar, retirado da carga, sem carga, devolvido)', () => {
    const livre = (r) => assert.deepEqual([r.situacao, r.codigo], ['LIVRE', null]);
    // sem carga (Delivery/balcão/retirado da carga): livre, só avisa "Ainda não entregue"
    const semCarga = avaliarComEntrega({ statusEntrega: 'PENDENTE', embarque: null });
    livre(semCarga);
    assert.deepEqual(semCarga.avisos.map((a) => a.codigo), ['NAO_ENTREGUE']);
    // entrega finalizada (ENTREGUE / PARCIAL) com saldo em aberto: livre, na carga de qualquer um, nos dois contextos
    for (const status of ['ENTREGUE', 'ENTREGUE_PARCIAL']) {
        for (const resp of ['mot', 'mot2']) {
            livre(avaliarComEntrega({ statusEntrega: status, embarque: { numero: 7, responsavelId: resp } }));
            livre(avaliarComEntrega({ statusEntrega: status, embarque: { numero: 7, responsavelId: resp } }, { contexto: 'INSERIR', usuarioId: null }));
        }
    }
    // devolvido na carga: comportamento antigo (livre com aviso)
    const dev = avaliarComEntrega({ statusEntrega: 'DEVOLVIDO', embarque: { numero: 7, responsavelId: 'mot2' } });
    livre(dev);
    assert.deepEqual(dev.avisos.map((a) => a.codigo), ['DEVOLVIDO_NA_ENTREGA']);
});

// ── Puras: caixa fechado ────────────────────────────────────────────────────────────
const { situacaoDoCaixaParaLancar } = require(R('services/caixaConferenciaService.js'));
const dbCaixa = (linhas) => ({ caixaDiario: { findUnique: async ({ where }) => {
    const { vendedorId, dataReferencia } = where.vendedorId_dataReferencia;
    return linhas.find((l) => l.vendedorId === vendedorId && l.dataReferencia === dataReferencia) || null;
} } });

test('caixa: sem linha = aberto; FECHADO e CONFERIDO = fechado; ABERTO com dinheiro conferido = aberto + marca', async () => {
    const db = dbCaixa([
        { vendedorId: 'a', dataReferencia: '2026-12-01', status: 'FECHADO' },
        { vendedorId: 'b', dataReferencia: '2026-12-01', status: 'CONFERIDO' },
        { vendedorId: 'c', dataReferencia: '2026-12-01', status: 'ABERTO', dinheiroConferido: true },
    ]);
    const cfg = { soDiasUteis: false };
    const sit = (v) => situacaoDoCaixaParaLancar(v, '2026-12-01', { db, cfg });
    assert.equal((await sit('zzz')).fechado, false);
    assert.equal((await sit('zzz')).status, 'ABERTO');
    assert.equal((await sit('a')).fechado, true);
    assert.equal((await sit('b')).fechado, true);
    assert.deepEqual(await sit('c'), { fechado: false, status: 'ABERTO', dinheiroConferido: true, dataCaixa: '2026-12-01' });
});

test('caixa: com soDiasUteis, sábado e domingo olham o caixa da segunda; sem a chave, o próprio dia', async () => {
    const db = dbCaixa([{ vendedorId: 'a', dataReferencia: '2026-11-30', status: 'FECHADO' }]); // segunda
    const ligado = { soDiasUteis: true };
    assert.equal((await situacaoDoCaixaParaLancar('a', '2026-11-28', { db, cfg: ligado })).fechado, true);   // sábado
    assert.equal((await situacaoDoCaixaParaLancar('a', '2026-11-29', { db, cfg: ligado })).fechado, true);   // domingo
    assert.equal((await situacaoDoCaixaParaLancar('a', '2026-11-28', { db, cfg: ligado })).dataCaixa, '2026-11-30');
    assert.equal((await situacaoDoCaixaParaLancar('a', '2026-11-28', { db, cfg: { soDiasUteis: false } })).fechado, false);
    assert.equal((await situacaoDoCaixaParaLancar('a', '2026-12-01', { db, cfg: ligado })).fechado, false);  // terça: outro caixa
});

// ── Rota: /receber ──────────────────────────────────────────────────────────────────
test('receber (aceite 1): 500 → 410,88 na antiga e 89,12 na nova; sobra 378,98; mesmo instante e dia; tudo numa transação com timeout', async () => {
    novoBanco();
    const r = await receber();
    assert.equal(r.status, 200, r.texto);
    assert.equal(r.body.repetido, false);
    assert.equal(r.body.total, 500);
    assert.deepEqual(r.body.itens.map((i) => [i.numeroExibicao, i.valorAplicado, i.saldoRestante]),
        [['#101', 410.88, 0], ['#102', 89.12, 378.98]]);
    assert.deepEqual(r.body.naoAplicadas, []);
    assert.deepEqual(valoresPorNota(), { pA: 410.88, pB: 89.12 });
    assert.deepEqual(banco.cobrancas.map((c) => [c.status, c.cobradoPorId, c.destinadoParaId, c.formaPagamentoNome, c.dataReferencia]),
        [['COBRADA', 'mot', 'mot', 'Dinheiro', hojeSP()], ['COBRADA', 'mot', 'mot', 'Dinheiro', hojeSP()]]);
    assert.equal(banco.cobrancas[0].cobradoEm.getTime(), banco.cobrancas[1].cobradoEm.getTime());
    assert.deepEqual(opcoesTx, [{ timeout: 20000, maxWait: 10000 }]);
    assert.equal(escritas[escritas.indexOf('INICIO') + 1], 'trava');
    assert.equal(banco.atendimentos.length, 1);       // histórico do cliente: fora da transação, um só
    assert.match(banco.atendimentos[0].observacao, /#101.*#102/);
});

test('receber (aceite 1): 300 só abate a antiga (parcial) e a nova vai em naoAplicadas, sem registro', async () => {
    novoBanco();
    const r = await receber({ valor: 300 });
    assert.equal(r.status, 200, r.texto);
    assert.deepEqual(r.body.itens.map((i) => [i.numeroExibicao, i.valorAplicado, i.saldoRestante]), [['#101', 300, 110.88]]);
    assert.deepEqual(r.body.naoAplicadas.map((n) => [n.parcelaId, n.numeroExibicao]), [['pB', '#102']]);
    assert.deepEqual(valoresPorNota(), { pA: 300 });
});

test('receber: valor acima do que falta cobrar, zero ou inválido → 400 VALOR_INVALIDO e nada gravado', async () => {
    for (const valor of [878.99, 0, -5, 'abc', null, 0.004]) {
        novoBanco();
        const r = await receber({ valor });
        assert.equal(r.status, 400, `valor ${valor}: ${r.texto}`);
        assert.equal(r.body.codigo, 'VALOR_INVALIDO');
        assert.equal(banco.cobrancas.length, 0);
    }
    novoBanco();
    assert.equal((await receber({ valor: 878.98 })).status, 200);          // o total exato passa
    novoBanco();
    assert.equal((await receber({ valor: '300,50' })).status, 200);         // vírgula do teclado brasileiro
});

test('receber: validações de entrada (forma, cliente, lista de notas) e perfil sem permissão', async () => {
    novoBanco();
    for (const [corpo, codigo] of [
        [{ formaPagamentoNome: 'Fiado' }, 'FORMA_INVALIDA'],
        [{ formaPagamentoNome: undefined }, 'FORMA_INVALIDA'],
        [{ clienteId: undefined }, 'CLIENTE_DIVERGENTE'],
        [{ clienteId: 'outro-cliente' }, 'CLIENTE_DIVERGENTE'],
        [{ parcelaIds: [] }, 'PARCELAS_INVALIDAS'],
        [{ parcelaIds: ['pA', 'pA'] }, 'PARCELAS_INVALIDAS'],
        [{ parcelaIds: Array.from({ length: 31 }, (_, i) => `x${i}`) }, 'PARCELAS_INVALIDAS'],
    ]) {
        const r = await receber(corpo);
        assert.equal(r.status, 400, JSON.stringify(corpo));
        assert.equal(r.body.codigo, codigo, JSON.stringify(corpo));
    }
    for (const forma of ['Dinheiro', 'Pix', 'Cartão', 'Outro']) {
        novoBanco();
        assert.equal((await receber({ formaPagamentoNome: forma, valor: 100 })).status, 200, forma);
    }
    novoBanco();
    const semPerfil = await receber({}, 'prod');
    assert.equal(semPerfil.status, 403);
    assert.equal(banco.cobrancas.length, 0);
});

test('receber (aceite 3): UMA nota indisponível no lote → 409 TITULO_INDISPONIVEL com a lista e NADA gravado', async () => {
    for (const [defeito, codigo] of [
        [{ parcela: { status: 'PAGO', valorPago: 468.10 } }, 'TITULO_PAGO'],
        [{ pedido: { cancelado: true } }, 'PEDIDO_CANCELADO'],
    ]) {
        novoBanco({ notas: [
            nota('pA', { valor: 410.88, venc: '2026-10-10', numero: 101 }),
            nota('pB', { valor: 468.10, venc: '2026-11-10', numero: 102, ...defeito }),
        ] });
        const r = await receber();
        assert.equal(r.status, 409, r.texto);
        assert.equal(r.body.codigo, 'TITULO_INDISPONIVEL');
        assert.deepEqual(r.body.itens.map((i) => [i.parcelaId, i.numeroExibicao, i.codigo]), [['pB', '#102', codigo]]);
        assert.ok(r.body.itens[0].motivo);
        assert.equal(banco.cobrancas.length, 0);
        assert.equal(gravouAlgo(), false);
    }
    // nota que não existe também entra na lista
    novoBanco();
    const r = await receber({ parcelaIds: ['pA', 'fantasma'] });
    assert.equal(r.status, 409);
    assert.deepEqual(r.body.itens.map((i) => [i.parcelaId, i.codigo]), [['fantasma', 'PARCELA_NAO_ENCONTRADA']]);
    assert.equal(banco.cobrancas.length, 0);
});

test('receber: nota já pendurada na carga DO PRÓPRIO usuário usa a cobrança que existe (mantém a carga); sem cobrança nasce COBRADA', async () => {
    novoBanco({ cobrancas: [{ parcelaId: 'pA', embarqueId: 'emb1', responsavelCarga: 'mot', status: 'PENDENTE' }] });
    const r = await receber();
    assert.equal(r.status, 200, r.texto);
    assert.equal(banco.cobrancas.length, 2);                                   // atualizou 1 e criou 1 (nunca duas para a mesma nota)
    const daCarga = banco.cobrancas.find((c) => c.parcelaId === 'pA');
    assert.equal(daCarga.id, 'cob1');
    assert.equal(daCarga.embarqueId, 'emb1');
    assert.equal(daCarga.status, 'COBRADA');
    assert.equal(banco.cobrancas.find((c) => c.parcelaId === 'pB').embarqueId, null);
});

test('receber: nota na carga de OUTRO motorista fica travada para o motorista (EM_CARGA), não para o admin', async () => {
    novoBanco({ cobrancas: [{ parcelaId: 'pA', embarqueId: 'emb9', responsavelCarga: 'mot2', status: 'PENDENTE' }] });
    const r = await receber();
    assert.equal(r.status, 409);
    assert.deepEqual(r.body.itens.map((i) => i.codigo), ['EM_CARGA']);
    assert.equal(banco.cobrancas[0].status, 'PENDENTE');
});

test('receber (aceite 8): pedido pendente de entrega na carga do próprio motorista → travado ENTREGA_DA_MINHA_CARGA', async () => {
    novoBanco({ notas: [
        nota('pA', { valor: 410.88, venc: '2026-10-10', numero: 101 }),
        nota('pB', { valor: 468.10, venc: '2026-11-10', numero: 102, pedido: { statusEntrega: 'PENDENTE', embarque: { numero: 7, responsavelId: 'mot' } } }),
    ] });
    const r = await receber();
    assert.equal(r.status, 409);
    assert.equal(r.body.codigo, 'TITULO_INDISPONIVEL');
    assert.deepEqual(r.body.itens.map((i) => [i.numeroExibicao, i.codigo]), [['#102', 'ENTREGA_DA_MINHA_CARGA']]);
    assert.equal(banco.cobrancas.length, 0);
    // o mesmo pedido na carga de OUTRO motorista: também trava (ENTREGA_EM_CARGA, com o motivo do servidor)
    novoBanco({ notas: [
        nota('pA', { valor: 410.88, venc: '2026-10-10', numero: 101 }),
        nota('pB', { valor: 468.10, venc: '2026-11-10', numero: 102, pedido: { statusEntrega: 'PENDENTE', embarque: { numero: 8, responsavelId: 'mot2', responsavel: { nome: 'Motorista Fulano' } } } }),
    ] });
    const alheia = await receber();
    assert.equal(alheia.status, 409);
    assert.deepEqual(alheia.body.itens.map((i) => [i.numeroExibicao, i.codigo]), [['#102', 'ENTREGA_EM_CARGA']]);
    assert.match(alheia.body.itens[0].motivo, /carga #8 de Motorista Fulano/);
    assert.equal(banco.cobrancas.length, 0);
    // pedido que saiu da carga (embarque vazio) ou entrega já finalizada: passa
    novoBanco({ notas: [
        nota('pA', { valor: 410.88, venc: '2026-10-10', numero: 101 }),
        nota('pB', { valor: 468.10, venc: '2026-11-10', numero: 102, pedido: { statusEntrega: 'PENDENTE', embarque: null } }),
    ] });
    assert.equal((await receber()).status, 200);
    novoBanco({ notas: [
        nota('pA', { valor: 410.88, venc: '2026-10-10', numero: 101 }),
        nota('pB', { valor: 468.10, venc: '2026-11-10', numero: 102, pedido: { statusEntrega: 'ENTREGUE', embarque: { numero: 8, responsavelId: 'mot2' } } }),
    ] });
    assert.equal((await receber()).status, 200);
});

test('receber: boleto ativo gera aviso BOLETO_ATIVO só das notas que receberam valor', async () => {
    const comBoleto = { cobrancasAsaas: [{ tipo: 'BOLETO', status: 'EXPIRADO' }] };
    novoBanco({ notas: [
        nota('pA', { valor: 410.88, venc: '2026-10-10', numero: 101, pedido: comBoleto }),
        nota('pB', { valor: 468.10, venc: '2026-11-10', numero: 102, pedido: comBoleto }),
    ] });
    const r = await receber({ valor: 300 });                 // só #101 recebe
    assert.equal(r.status, 200, r.texto);
    const aviso = r.body.avisos.find((a) => a.codigo === 'BOLETO_ATIVO');
    assert.ok(aviso);
    assert.match(aviso.texto, /#101/);
    assert.doesNotMatch(aviso.texto, /#102/);
});

// ── Rota: repetido e simultâneo (aceite 2) ──────────────────────────────────────────
test('receber (aceite 2): toque repetido devolve 200 repetido:true com os mesmos itens e não grava de novo', async () => {
    novoBanco();
    const primeira = await receber();
    const segunda = await receber();
    assert.equal(primeira.body.repetido, false);
    assert.equal(segunda.status, 200, segunda.texto);
    assert.equal(segunda.body.repetido, true);
    assert.equal(segunda.body.total, 500);
    assert.deepEqual(segunda.body.itens.map((i) => [i.cobrancaId, i.valorAplicado, i.saldoRestante]),
        primeira.body.itens.map((i) => [i.cobrancaId, i.valorAplicado, i.saldoRestante]));
    assert.equal(banco.cobrancas.length, 2);
    assert.equal(banco.atendimentos.length, 1);
});

test('receber (aceite 2): duas requisições SIMULTÂNEAS iguais → um só registro (uma grava, a outra é repetido:true)', async () => {
    novoBanco();
    const respostas = await Promise.all([receber(), receber()]);
    assert.deepEqual(respostas.map((r) => r.status), [200, 200]);
    assert.deepEqual(respostas.map((r) => r.body.repetido).sort(), [false, true]);
    assert.equal(banco.cobrancas.length, 2);
    assert.deepEqual(valoresPorNota(), { pA: 410.88, pB: 89.12 });
});

test('receber: qualquer outra sobreposição com nota já cobrada → 409 JA_REGISTRADO (valor, forma, pessoa ou dia diferentes)', async () => {
    const jaFeito = async (alteracao) => {
        novoBanco();
        assert.equal((await receber()).status, 200);
        Object.assign(banco, alteracao(banco));
    };
    const casos = [
        ['outro valor', () => ({}), { valor: 300 }, 'mot'],
        ['outra forma', () => ({}), { formaPagamentoNome: 'Pix' }, 'mot'],
        ['outro usuário', () => ({}), {}, 'adm'],
        ['outro dia', (b) => { b.cobrancas.forEach((c) => { c.dataReferencia = '2020-01-01'; }); return {}; }, {}, 'mot'],
    ];
    for (const [rotulo, alteracao, corpo, usuario] of casos) {
        await jaFeito(alteracao);
        const r = await receber(corpo, usuario);
        assert.equal(r.status, 409, `${rotulo}: ${r.texto}`);
        assert.equal(r.body.codigo, 'JA_REGISTRADO', rotulo);
        assert.ok(Array.isArray(r.body.itens) && r.body.itens.length === 2, rotulo);
        assert.equal(banco.cobrancas.length, 2, rotulo);
    }
});

// ── Rota: caixa fechado/conferido (aceite 4) ────────────────────────────────────────
for (const chaveLigada of [false, true]) {
    for (const status of ['FECHADO', 'CONFERIDO']) {
        test(`caixa ${status} (chave caixa_conferencia ${chaveLigada ? 'LIGADA' : 'DESLIGADA'}): recusa registrar e desfazer; reaberto, funciona`, async () => {
            const config = chaveLigada ? { ativo: true, desde: '2020-01-01' } : {};
            novoBanco({ caixaConfig: config, caixas: [{ vendedorId: 'mot', dataReferencia: hojeSP(), status }] });

            const r = await receber();
            assert.equal(r.status, 409, r.texto);
            assert.equal(r.body.codigo, 'CAIXA_FECHADO');
            assert.match(r.body.error, /caixa de hoje já foi fechado/);
            assert.equal(banco.cobrancas.length, 0);
            assert.equal(gravouAlgo(), false);

            // as outras duas portas de registro seguem a mesma regra
            banco.cobrancas.push({ id: 'cobX', parcelaId: 'pA', embarqueId: 'emb1', responsavelCarga: 'mot', status: 'PENDENTE', createdAt: new Date() });
            const comId = await cobrar('cobX');
            assert.equal(comId.status, 409);
            assert.equal(comId.body.codigo, 'CAIXA_FECHADO');
            assert.equal(banco.cobrancas[0].status, 'PENDENTE');
            banco.cobrancas.length = 0;

            // desfazer uma COBRADA de hoje com o caixa fechado
            banco.cobrancas.push({ id: 'cobY', parcelaId: 'pA', embarqueId: null, status: 'COBRADA', cobradoPorId: 'mot', cobradoEm: new Date(),
                dataReferencia: hojeSP(), valorCobrado: 100, formaPagamentoNome: 'Dinheiro', createdAt: new Date() });
            const d = await desfazer('cobY');
            assert.equal(d.status, 409);
            assert.equal(d.body.codigo, 'CAIXA_FECHADO');
            assert.equal(banco.cobrancas.length, 1);
            // desfazer a NAO_COBRADA não bloqueia (não há dinheiro)
            banco.cobrancas[0] = { ...banco.cobrancas[0], id: 'cobZ', status: 'NAO_COBRADA', valorCobrado: null, formaPagamentoNome: null, embarqueId: 'emb1' };
            assert.equal((await desfazer('cobZ')).status, 200);
            banco.cobrancas.length = 0;

            // caixa reaberto: registra e desfaz normalmente
            banco.caixas[0].status = 'ABERTO';
            assert.equal((await receber()).status, 200);
            const cobradaId = banco.cobrancas[0].id;
            assert.equal((await desfazer(cobradaId)).status, 200);
        });
    }
}

test('caixa: dinheiro já conferido com o caixa ainda ABERTO → registra e avisa CAIXA_CONFERIDO (só quando é Dinheiro)', async () => {
    novoBanco({ caixas: [{ vendedorId: 'mot', dataReferencia: hojeSP(), status: 'ABERTO', dinheiroConferido: true }] });
    const dinheiro = await receber({ valor: 100 });
    assert.equal(dinheiro.status, 200, dinheiro.texto);
    assert.deepEqual(dinheiro.body.avisos.map((a) => a.codigo), ['CAIXA_CONFERIDO']);
    novoBanco({ caixas: [{ vendedorId: 'mot', dataReferencia: hojeSP(), status: 'ABERTO', dinheiroConferido: true }] });
    const pix = await receber({ valor: 100, formaPagamentoNome: 'Pix' });
    assert.equal(pix.status, 200);
    assert.deepEqual(pix.body.avisos, []);
});

test('caixa de OUTRA pessoa fechado não impede quem cobra (a regra é o caixa de quem registra)', async () => {
    novoBanco({ caixas: [{ vendedorId: 'mot2', dataReferencia: hojeSP(), status: 'FECHADO' }] });
    assert.equal((await receber()).status, 200);
});

test('caixa (aceite 4): sábado com soDiasUteis olha o caixa da SEGUNDA — fechado recusa; fechado só no sábado não impede', async () => {
    const { mock } = require('node:test');
    const tokenMot = authDe('mot');
    mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-28T15:00:00Z') });   // sábado
    try {
        const chamar = () => http.request('POST', '/api/cobrancas-rota/receber', {
            headers: tokenMot, body: { clienteId: 'cli1', parcelaIds: ['pA', 'pB'], valor: 500, formaPagamentoNome: 'Dinheiro' },
        });
        const config = { soDiasUteis: true };
        require(R('config/caixaConferenciaConfig.js')).limparCache();

        novoBanco({ caixaConfig: config, caixas: [{ vendedorId: 'mot', dataReferencia: '2026-11-30', status: 'FECHADO' }] });
        const fechadoNaSegunda = await chamar();
        assert.equal(fechadoNaSegunda.status, 409, fechadoNaSegunda.texto);
        assert.equal(fechadoNaSegunda.body.codigo, 'CAIXA_FECHADO');
        assert.equal(banco.cobrancas.length, 0);

        require(R('config/caixaConferenciaConfig.js')).limparCache();
        novoBanco({ caixaConfig: config, caixas: [{ vendedorId: 'mot', dataReferencia: '2026-11-28', status: 'FECHADO' }] });
        const fechadoSoNoSabado = await chamar();
        assert.equal(fechadoSoNoSabado.status, 200, fechadoSoNoSabado.texto);   // o caixa de sábado nem existe: vale o da segunda (aberto)
        assert.equal(banco.cobrancas[0].dataReferencia, '2026-11-28');          // o registro guarda o dia real

        // sem a chave soDiasUteis, o sábado tem caixa próprio: fechado recusa
        require(R('config/caixaConferenciaConfig.js')).limparCache();
        novoBanco({ caixaConfig: {}, caixas: [{ vendedorId: 'mot', dataReferencia: '2026-11-28', status: 'FECHADO' }] });
        assert.equal((await chamar()).status, 409);
    } finally {
        mock.timers.reset();
        require(R('config/caixaConferenciaConfig.js')).limparCache();
    }
});

// ── Guardas de excluir e "não consegui cobrar" (pendência da Entrega 1) ─────────────
const PENDENTE_NA_CARGA = { id: 'cobP', parcelaId: 'pA', embarqueId: 'emb1', responsavelCarga: 'mot', status: 'PENDENTE', createdAt: new Date() };
const REGISTRO_FEITO = (c) => Object.assign(c, { status: 'COBRADA', cobradoPorId: 'mot', cobradoEm: new Date(), dataReferencia: hojeSP(), valorCobrado: 410.88, formaPagamentoNome: 'Dinheiro' });

test('excluir da carga (aceite 9): cobrança ainda PENDENTE é apagada, dentro de transação com trava e timeout', async () => {
    novoBanco({ cobrancas: [PENDENTE_NA_CARGA] });
    const r = await excluir('cobP');
    assert.equal(r.status, 204);
    assert.equal(banco.cobrancas.length, 0);
    assert.equal(escritas[escritas.indexOf('INICIO') + 1], 'trava');
    assert.deepEqual(opcoesTx[0], { timeout: 20000, maxWait: 10000 });
});

test('excluir da carga (aceite 9): se o motorista registrou "cobrada" ENTRE a leitura e a gravação, NÃO apaga o recebimento', async () => {
    novoBanco({ cobrancas: [PENDENTE_NA_CARGA] });
    antesDaTransacao = () => REGISTRO_FEITO(banco.cobrancas[0]);
    const r = await excluir('cobP');
    assert.equal(r.status, 409, r.texto);
    assert.equal(r.body.codigo, 'JA_REGISTRADA');
    assert.equal(banco.cobrancas.length, 1);
    assert.equal(banco.cobrancas[0].status, 'COBRADA');
    assert.equal(banco.cobrancas[0].valorCobrado, 410.88);
    assert.ok(!escritas.includes('cobrancaRota.deleteMany'));   // nem tentou apagar
});

test('excluir da carga: cobrança já trabalhada (cobrada, não cobrada, baixada) continua recusada, agora com 409', async () => {
    for (const status of ['COBRADA', 'NAO_COBRADA', 'BAIXADA']) {
        novoBanco({ cobrancas: [{ ...PENDENTE_NA_CARGA, status }] });
        const r = await excluir('cobP');
        assert.equal(r.status, 409, status);
        assert.equal(banco.cobrancas.length, 1);
    }
    novoBanco();
    assert.equal((await excluir('naoexiste')).status, 404);
});

test('"não consegui cobrar" (aceite 9): grava só se continuar PENDENTE — um recebimento registrado no meio NÃO é sobrescrito', async () => {
    novoBanco({ cobrancas: [PENDENTE_NA_CARGA] });
    antesDaTransacao = () => REGISTRO_FEITO(banco.cobrancas[0]);
    const r = await naoCobrada('cobP');
    assert.equal(r.status, 409, r.texto);
    assert.equal(r.body.codigo, 'JA_REGISTRADA');
    assert.equal(banco.cobrancas[0].status, 'COBRADA');
    assert.equal(banco.cobrancas[0].valorCobrado, 410.88);
    assert.equal(banco.atendimentos.length, 0);                 // e não deixa histórico de "não cobrou"
});

test('"não consegui cobrar": caminho normal marca NAO_COBRADA, em transação com trava e timeout; carga de outro motorista é recusada', async () => {
    novoBanco({ cobrancas: [PENDENTE_NA_CARGA] });
    const r = await naoCobrada('cobP');
    assert.equal(r.status, 200, r.texto);
    assert.equal(r.body.cobranca.status, 'NAO_COBRADA');
    assert.equal(banco.cobrancas[0].responsavelTipo, 'ESCRITORIO');
    assert.equal(escritas[escritas.indexOf('INICIO') + 1], 'trava');
    assert.deepEqual(opcoesTx[0], { timeout: 20000, maxWait: 10000 });
    assert.equal(banco.atendimentos.length, 1);

    novoBanco({ cobrancas: [PENDENTE_NA_CARGA] });
    const outro = await naoCobrada('cobP', 'mot2');
    assert.equal(outro.status, 403);
    assert.equal(banco.cobrancas[0].status, 'PENDENTE');
});
