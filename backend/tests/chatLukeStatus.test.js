// Aviso de ANDAMENTO no chat do Luke (mensagem do SISTEMA quando a solicitação muda de estado): textos, idempotência, rede de segurança
// (a varredura que já existe — expiradas), janela, nunca gerar evento de webhook e exposição dos campos novos nas mensagens.
// Prisma é mock em memória. O fluxo autorizar/recusar de ponta a ponta está em tests/agenteSolicitacoes.test.js (blocos "CHAT:").
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const { makeMockPrisma, stubModule, limparCacheContendo } = require('./helpers/mockPrisma');
const { modeloSolicitacoes } = require('./helpers/memSolicitacoes');

const RAIZ = path.join(__dirname, '..');
const DATABASE_MODULE = path.join(RAIZ, 'config/database.js');
const CACHE = ['services/chatLukeStatusService.js', 'services/lukeWebhookService.js', 'services/chatLukeService.js', 'services/agenteDescricaoService.js',
    'config/agenteRotulos.js', 'services/anexoService.js'];

function cenario() {
    const db = { solicitacoes: [], mensagens: [], vinculos: [], eventos: [], conversas: [{ id: 'conv-1', ultimaMensagemEm: null }, { id: 'conv-2', ultimaMensagemEm: null }], falhar: false, tocadas: 0 };
    const sol = modeloSolicitacoes(db);
    const msg = {
        findFirst: async ({ where }) => db.mensagens.find((m) => m.conversaId === where.conversaId && m.chaveIdempotencia === where.chaveIdempotencia) || null,
        findMany: async ({ where }) => db.mensagens.filter((m) => where.chaveIdempotencia.in.includes(m.chaveIdempotencia) && where.conversaId.in.includes(m.conversaId)),
        create: async ({ data }) => {
            if (db.falhar) throw new Error('banco fora');
            if (db.mensagens.some((m) => m.conversaId === data.conversaId && m.chaveIdempotencia === data.chaveIdempotencia)) { const e = new Error('Unique'); e.code = 'P2002'; throw e; }
            const row = { id: `m${db.mensagens.length + 1}`, criadoEm: new Date(), atualizadoEm: new Date(), qtdAnexos: 0, ...data };
            db.mensagens.push(row); return { ...row };
        },
        updateMany: async () => { db.tocadas += 1; return { count: 1 }; },
    };
    const conv = { update: async ({ where, data }) => { Object.assign(db.conversas.find((c) => c.id === where.id), data); return {}; } };
    const prisma = makeMockPrisma({
        agenteSolicitacao: sol,
        chatLukeMensagem: msg,
        chatLukeConversa: conv,
        chatLukeMensagemSolicitacao: {
            findMany: async ({ where }) => db.vinculos.filter((v) => where.solicitacaoId.in.includes(v.solicitacaoId))
                .map((v) => ({ solicitacaoId: v.solicitacaoId, mensagemId: v.mensagemId || 'u1', origem: v.origem || 'HEADER', criadoEm: new Date(), mensagem: { conversaId: v.conversaId } })),
        },
        lukeWebhookEvento: { findMany: async () => [], createMany: async ({ data }) => { db.eventos.push(...data); return { count: data.length }; } },
        appConfig: { findUnique: async () => ({ value: new Date(Date.now() - 86400000).toISOString() }), upsert: async () => ({}) },
        $transaction: async (fn) => fn({ chatLukeMensagem: msg, chatLukeConversa: conv }),
    });
    const restaurar = stubModule(DATABASE_MODULE, prisma);
    limparCacheContendo(...CACHE);
    const chat = require('../services/chatLukeStatusService');
    const webhook = require('../services/lukeWebhookService');
    const chatSvc = require('../services/chatLukeService');
    restaurar();
    return { db, prisma, chat, webhook, chatSvc };
}

const linha = (over) => ({
    id: 'sol-1', chave: 'POST /api/conciliacao-bancaria/despesas-lote', status: 'PENDENTE', descricao: { titulo: 'Lançar despesas em lote pela conciliação' },
    decididoPorId: 'adm', decididoPorNome: 'Clarkson', observacaoDecisao: null, resultado: null, repetidoEm: null, repetidoPorNome: null, execComecouEm: null,
    updatedAt: new Date(), ...over,
});

test('textos de cada estado (usam o título da descrição e o nome de quem decidiu)', () => {
    const { chat } = cenario();
    const t = (over) => chat.montarAviso(linha(over), over.status, '2026-11-28T14:03:22.000Z');
    assert.equal(t({ status: 'EXECUTANDO' }).texto, '✅ Clarkson autorizou: Lançar despesas em lote pela conciliação. O Luke está executando…');
    assert.equal(t({ status: 'AUTORIZADA' }).texto, '✔️ Feito: Lançar despesas em lote pela conciliação.');
    assert.equal(t({ status: 'RECUSADA', observacaoDecisao: 'valores errados' }).texto, '🚫 Clarkson recusou: Lançar despesas em lote pela conciliação. Motivo: valores errados');
    assert.equal(t({ status: 'RECUSADA' }).texto, '🚫 Clarkson recusou: Lançar despesas em lote pela conciliação.');
    assert.equal(t({ status: 'RECUSADA', decididoPorId: 'sistema', decididoPorNome: 'Sistema (token revogado/rotacionado)', observacaoDecisao: 'Token do agente revogado' }).texto,
        '🚫 O pedido foi recusado automaticamente: Lançar despesas em lote pela conciliação. Motivo: Token do agente revogado');
    // o erro da rota NÃO vai ao chat (poderia trazer nome/valor do banco para o usuário comum)
    const erro = t({ status: 'ERRO', resultado: { error: 'Fornecedor Posto Primavera LTDA não encontrado (R$ 5.000,00).' } });
    assert.equal(erro.texto, '⚠️ Deu erro ao executar: Lançar despesas em lote pela conciliação. A administração vai conferir.');
    assert.ok(!JSON.stringify(erro).includes('Primavera') && !JSON.stringify(erro).includes('5.000'), 'texto e dados sem valor/nome do banco');
    assert.equal(t({ status: 'ERRO_INDETERMINADO' }).texto, '❓ Resultado incerto: Lançar despesas em lote pela conciliação. A administração vai conferir.');
    assert.equal(t({ status: 'EXPIRADA', decididoPorNome: null }).texto, '⌛ O pedido expirou sem decisão: Lançar despesas em lote pela conciliação.');
    const d = t({ status: 'EXECUTANDO' }).dados;
    assert.deepEqual(d, { solicitacaoId: 'sol-1', status: 'EXECUTANDO', titulo: 'Lançar despesas em lote pela conciliação', quando: '2026-11-28T14:03:22.000Z', porNome: 'Clarkson' });
    assert.equal(t({ status: 'EXPIRADA' }).dados.porNome, undefined, 'expirada não tem quem decidiu');
    // sem descrição gravada (pedido antigo): usa o rótulo da função
    assert.match(chat.montarAviso(linha({ descricao: null, status: 'AUTORIZADA' }), 'AUTORIZADA').texto, /Feito: Lançar despesas em lote pela conciliação\./);
    assert.ok(!/\/api\//.test(chat.montarAviso(linha({ descricao: null, chave: 'POST /api/x/:p', status: 'AUTORIZADA' }), 'AUTORIZADA').texto));
});

test('avisar (com o db do cenário): uma mensagem por estado, 2ª chamada não duplica, conversa tocada, SISTEMA, zero evento', async () => {
    const c = cenario();
    c.db.vinculos.push({ solicitacaoId: 'sol-1', conversaId: 'conv-1' });
    const r1 = await c.chat.avisar(c.prisma, linha({ status: 'EXECUTANDO' }));
    const r2 = await c.chat.avisar(c.prisma, linha({ status: 'EXECUTANDO' }));
    const r3 = await c.chat.avisar(c.prisma, linha({ status: 'AUTORIZADA' }));
    const r4 = await c.chat.avisar(c.prisma, linha({ status: 'AUTORIZADA' }));
    assert.deepEqual([r1.avisos, r2.avisos, r3.avisos, r4.avisos], [1, 0, 1, 0]);
    assert.equal(c.db.mensagens.length, 2);
    assert.deepEqual(c.db.mensagens.map((m) => m.chaveIdempotencia), ['sol:sol-1:EXECUTANDO', 'sol:sol-1:AUTORIZADA']);
    const m = c.db.mensagens[0];
    assert.equal(m.autor, 'SISTEMA'); assert.equal(m.tipo, 'STATUS_SOLICITACAO'); assert.equal(m.status, 'RESPONDIDO'); assert.equal(m.usuarioId, null);
    assert.ok(c.db.conversas[0].ultimaMensagemEm instanceof Date); assert.equal(c.db.conversas[1].ultimaMensagemEm, null);
    assert.equal(c.db.eventos.length, 0, 'nenhum evento chat.mensagem');
    // repetir (ERRO_INDETERMINADO → repetir → EXECUTANDO de novo) é outro ciclo, com chave própria
    const rep = await c.chat.avisar(c.prisma, linha({ status: 'EXECUTANDO', repetidoEm: new Date('2026-11-28T15:00:00Z'), repetidoPorNome: 'Clarkson' }));
    assert.equal(rep.avisos, 1);
    assert.match(c.db.mensagens[2].texto, /^🔁 Clarkson mandou repetir:/);
    // sem conversa vinculada: nada
    const sem = await c.chat.avisar(c.prisma, linha({ id: 'sol-9', status: 'AUTORIZADA' }));
    assert.equal(sem.avisos, 0); assert.equal(c.db.mensagens.length, 3);
    // estado que não avisa
    assert.equal((await c.chat.avisar(c.prisma, linha({ status: 'PENDENTE' }))).avisos, 0);
});

test('avisar nunca lança: banco do chat fora devolve { erro } e mais nada', async () => {
    const c = cenario();
    c.db.vinculos.push({ solicitacaoId: 'sol-1', conversaId: 'conv-1' });
    c.db.falhar = true;
    const r = await c.chat.avisar(c.prisma, linha({ status: 'AUTORIZADA' }));
    assert.equal(r.avisos, 0); assert.equal(r.erro, true); assert.equal(c.db.mensagens.length, 0);
    assert.deepEqual(await c.chat.avisar(null, linha({ status: 'AUTORIZADA' })), { avisos: 0, erro: true });
});

test('VARREDURA (a mesma do webhook): solicitação que EXPIROU gera o aviso; repetir a varredura não duplica; histórico antigo é ignorado', async () => {
    const c = cenario();
    const agora = Date.now();
    const base = { agenteId: 'ag', agenteNome: 'Luke', metodo: 'POST', caminho: '/api/estoque/ajuste', query: '', chave: 'POST /api/estoque/ajuste', corpoHash: 'h', resumo: 'r', body: null, createdAt: new Date(agora - 8e7), expiraEm: new Date(agora - 1000) };
    c.db.solicitacoes.push(
        { ...base, id: 'sol-exp', status: 'EXPIRADA', updatedAt: new Date(agora - 60 * 1000), descricao: { titulo: 'Ajustar o estoque de um produto' } },
        { ...base, id: 'sol-velha', status: 'EXPIRADA', updatedAt: new Date(agora - 3 * 3600 * 1000) },
        { ...base, id: 'sol-solta', status: 'EXPIRADA', updatedAt: new Date(agora - 60 * 1000) },
    );
    c.db.vinculos.push({ solicitacaoId: 'sol-exp', conversaId: 'conv-1' }, { solicitacaoId: 'sol-velha', conversaId: 'conv-1' });
    await c.webhook.varrerSolicitacoes(new Date(agora));
    const ms = c.db.mensagens;
    assert.equal(ms.length, 1, JSON.stringify(ms.map((m) => m.texto)));
    assert.equal(ms[0].texto, '⌛ O pedido expirou sem decisão: Ajustar o estoque de um produto.'); assert.equal(ms[0].dados.status, 'EXPIRADA');
    assert.equal(ms[0].chaveIdempotencia, 'sol:sol-exp:EXPIRADA');
    // 2ª varredura (o cursor interno já avançou; força a releitura da janela): não duplica
    c.webhook._resetarParaTeste();
    await c.webhook.varrerSolicitacoes(new Date(agora + 15000));
    assert.equal(c.db.mensagens.length, 1, 'repetir a varredura não duplica');
    // o evento do webhook (solicitacao.atualizada) segue sendo criado e NENHUM evento de chat nasce do aviso
    assert.ok(c.db.eventos.every((e) => e.tipo === 'solicitacao.atualizada'));
});

test('VARREDURA: falha ao gravar o aviso não atrapalha o webhook (eventos continuam sendo criados)', async () => {
    const c = cenario();
    const agora = Date.now();
    c.db.solicitacoes.push({ id: 'sol-x', agenteId: 'ag', agenteNome: 'Luke', metodo: 'POST', caminho: '/x', query: '', chave: 'POST /api/estoque/ajuste', corpoHash: 'h', resumo: 'r', body: null, status: 'RECUSADA',
        createdAt: new Date(agora), updatedAt: new Date(agora), expiraEm: new Date(agora + 1e6), decididoPorId: 'adm', decididoPorNome: 'Dono' });
    c.db.vinculos.push({ solicitacaoId: 'sol-x', conversaId: 'conv-1' });
    c.db.falhar = true;
    const r = await c.webhook.varrerSolicitacoes(new Date(agora));
    assert.equal(r.novos, 1, 'o evento do webhook foi criado mesmo com o chat fora');
    assert.equal(c.db.mensagens.length, 0);
});

test('mensagem SISTEMA nunca gera evento: o serviço de aviso não referencia o webhook (nem importa)', () => {
    const fonte = fs.readFileSync(path.join(RAIZ, 'services/chatLukeStatusService.js'), 'utf8');
    assert.ok(!/lukeWebhookService|enfileirarChat|enfileirar\(|lukeWebhookEvento/.test(fonte.replace(/\/\/.*$/gm, '')), 'sem referência ao webhook no código');
    assert.ok(!/require\(['"]\.\.\/config\/database['"]\)/.test(fonte), 'recebe o db de fora (não importa o prisma)');
});

const LANC = [{ id: 'a', data: new Date('2026-11-03T15:00:00Z'), valor: { toNumber: () => 310 }, tipo: 'DEBITO', descricao: 'POSTO PRIMAVERA LTDA', contaFinanceiraCaId: 'c1' }];
const SOL_ROW = () => ({ id: 'sol-1', status: 'PENDENTE', resumo: 'POST /api/conciliacao-bancaria/despesas-lote [Pede por segurança: lote de despesas]', expiraEm: new Date(Date.now() + 1e6),
    chave: 'POST /api/conciliacao-bancaria/despesas-lote', metodo: 'POST', caminho: '/api/conciliacao-bancaria/despesas-lote', body: { lancamentoIds: ['a'], categoria: 'Tarifas', fornecedorId: 'f1' }, descricao: null, motivoPede: null });
const MSG_U = () => ({ id: 'u1', conversaId: 'conv-1', autor: 'USUARIO', texto: 'lança as tarifas', assunto: null, tipo: 'TEXTO', status: 'ENVIADO', respondeA: null, qtdAnexos: 0, criadoEm: new Date(), atualizadoEm: new Date() });
const BANCO_CHAT = {
    extratoLancamento: { findMany: async () => LANC },
    fornecedor: { findUnique: async () => ({ razaoSocial: 'Posto Primavera LTDA' }) },
    contaFinanceira: { findUnique: async () => ({ nomeBanco: 'Sicredi Conta Corrente' }) },
};

test('mensagens expõem `tipo` e `dados` (aditivos); o cartão traz rotulo/motivoPede/descricao conforme QUEM lê (admin × usuário comum × agente)', async () => {
    const stub = makeStubEnriquecer(SOL_ROW(), BANCO_CHAT);
    const sis = { id: 's1', conversaId: 'conv-1', autor: 'SISTEMA', texto: '✔️ Feito: X.', assunto: null, tipo: 'STATUS_SOLICITACAO', dados: { solicitacaoId: 'sol-1', status: 'AUTORIZADA', titulo: 'X', quando: 'q' }, status: 'RESPONDIDO', respondeA: null, qtdAnexos: 0, criadoEm: new Date(), atualizadoEm: new Date() };
    // ADMIN: descrição completa (nomes e valores do banco, calculada na hora)
    const adm = await stub.enriquecer([MSG_U(), sis], { visao: 'usuario', admin: true });
    assert.equal(adm[0].dados, null); assert.equal(adm[0].tipo, 'TEXTO');
    assert.equal(adm[1].tipo, 'STATUS_SOLICITACAO'); assert.equal(adm[1].dados.status, 'AUTORIZADA'); assert.equal(adm[1].autor, 'SISTEMA');
    const card = adm[0].solicitacoes[0];
    assert.equal(card.rotulo, 'Lançar despesas em lote pela conciliação'); assert.equal(card.rota, '/admin/agentes/solicitacoes');
    assert.equal(card.motivoPede, 'Pede autorização por segurança: lote de despesas.');
    assert.equal(card.descricao.origem, 'especifica'); assert.equal(card.descricao.total.valor, 'R$ 310,00');
    assert.match(card.resumo, /^Lançar despesas em lote pela conciliação — 1 lançamento, R\$ 310,00, Posto Primavera LTDA/);
    // USUÁRIO COMUM: só id, status, rótulo, motivo e título — nada de valor, nome, total, itens nem resumoCurto
    const com = await stub.enriquecer([MSG_U()], { visao: 'usuario', admin: false });
    const c = com[0].solicitacoes[0];
    assert.deepEqual(c.descricao, { versao: 1, titulo: 'Lançar despesas em lote pela conciliação', origem: 'reduzida' });
    assert.equal(c.resumo, 'Lançar despesas em lote pela conciliação'); assert.equal(c.rotulo, c.resumo); assert.equal(c.rota, null);
    assert.equal(c.motivoPede, 'Pede autorização por segurança: lote de despesas.');
    const txt = JSON.stringify(c);
    assert.ok(!/Primavera|310|Sicredi|linhas|total|itens/.test(txt), `vazou: ${txt}`);
    // AGENTE: o que foi guardado (aqui, sem `descricao` gravada: genérica a partir do corpo, sem ler o banco)
    const ag = await stub.enriquecer([MSG_U()], { visao: 'agente' });
    assert.equal(ag[0].solicitacoes[0].consultaUrl, '/api/agente/v1/solicitacoes/sol-1');
    assert.equal(ag[0].solicitacoes[0].descricao.titulo, 'Lançar despesas em lote pela conciliação');
    assert.ok(!/Primavera|Sicredi/.test(JSON.stringify(ag[0].solicitacoes[0])), 'o agente não recebe nome vindo do banco que a `ver` dele não cobre');
});

function makeStubEnriquecer(solRow, extra = {}) {
    const prisma = makeMockPrisma({
        anexo: { findMany: async () => [] },
        chatLukeMensagemSolicitacao: { findMany: async () => [{ mensagemId: 'u1', solicitacaoId: 'sol-1', origem: 'HEADER' }] },
        agenteSolicitacao: { findMany: async () => [solRow] },
        ...extra,
    });
    const restaurar = stubModule(DATABASE_MODULE, prisma);
    limparCacheContendo(...CACHE);
    const chatSvc = require('../services/chatLukeService');
    restaurar();
    return chatSvc;
}

test('Idempotency-Key de usuário/agente nunca colide com a chave do aviso do sistema (`sol:`): o chat sempre prefixa `u:`/`l:`', () => {
    const { chatSvc } = cenario();
    assert.equal(chatSvc.lerChave('sol:abc:EXECUTANDO', 'u'), 'u:sol:abc:EXECUTANDO');
    assert.equal(chatSvc.lerChave('sol:abc:EXECUTANDO', 'l'), 'l:sol:abc:EXECUTANDO');
    assert.ok(!chatSvc.lerChave('sol:abc:EXECUTANDO', 'u').startsWith('sol:'));
});

test('cartão do chat expõe `desfecho` (só números) ao usuário comum, ao admin e ao agente', async () => {
    const row = { ...SOL_ROW(), status: 'AUTORIZADA', desfecho: { tipo: 'PARCIAL', feitos: 16, falhas: 1 } };
    const stub = makeStubEnriquecer(row, BANCO_CHAT);
    for (const ctx of [{ visao: 'usuario', admin: false }, { visao: 'usuario', admin: true }, { visao: 'agente' }]) {
        const r = await stub.enriquecer([MSG_U()], ctx);
        assert.deepEqual(r[0].solicitacoes[0].desfecho, { tipo: 'PARCIAL', feitos: 16, falhas: 1 }, JSON.stringify(ctx));
    }
    const sem = await makeStubEnriquecer({ ...SOL_ROW(), desfecho: undefined }, BANCO_CHAT).enriquecer([MSG_U()], { visao: 'usuario', admin: false });
    assert.equal(sem[0].solicitacoes[0].desfecho, null);
});

test('cartão do chat: AUTORIZADA ANTIGA (sem coluna `desfecho`) deriva do resultado; só inteiros passam (lixo é descartado)', async () => {
    const antiga = { ...SOL_ROW(), status: 'AUTORIZADA', desfecho: null };
    const prisma = makeMockPrisma({
        anexo: { findMany: async () => [] },
        chatLukeMensagemSolicitacao: { findMany: async () => [{ mensagemId: 'u1', solicitacaoId: 'sol-1', origem: 'HEADER' }] },
        agenteSolicitacao: { findMany: async ({ select }) => (select.resultado ? [{ id: 'sol-1', resultado: { criadas: 0, falhas: [{ descricao: 'POSTO' }, {}, {}] } }] : [antiga]) },
        ...BANCO_CHAT,
    });
    const restaurar = stubModule(DATABASE_MODULE, prisma);
    limparCacheContendo(...CACHE);
    const svc = require('../services/chatLukeService');
    restaurar();
    const r = await svc.enriquecer([MSG_U()], { visao: 'usuario', admin: false });
    assert.deepEqual(r[0].solicitacoes[0].desfecho, { tipo: 'NADA', feitos: 0, falhas: 3 });
    // gravado com lixo: só inteiros e tipo válido
    const sujo = makeStubEnriquecer({ ...SOL_ROW(), status: 'AUTORIZADA', desfecho: { tipo: 'PARCIAL', feitos: 4, falhas: 'POSTO PRIMAVERA', nome: 'Maria', restantes: 9 } }, BANCO_CHAT);
    const s = await sujo.enriquecer([MSG_U()], { visao: 'usuario', admin: false });
    assert.deepEqual(s[0].solicitacoes[0].desfecho, { tipo: 'PARCIAL', feitos: 4 });
});
