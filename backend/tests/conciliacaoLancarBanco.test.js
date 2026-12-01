// E6 — prova contra o POSTGRES de verdade (rota real + service real + Prisma real).
// SÓ roda com E6_TEST_DATABASE_URL apontando para um banco descartável terminado em `_teste`
// (ex.: postgresql://usuario@localhost:5432/hardt_e6_teste). Sem a variável, é PULADO — a suite
// normal (`npm test`) nunca encosta em banco.
//   E6_TEST_DATABASE_URL=postgresql://localhost:5432/hardt_e6_teste node --test tests/conciliacaoLancarBanco.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers/e6Banco');

const opt = { skip: h.MOTIVO_SKIP };
const CNPJ_OK = '11222333000181';
/** CNPJ numérico VÁLIDO (com DV) e inédito a cada execução. */
function cnpjNovo() {
    const base = String(Math.floor(Math.random() * 1e12)).padStart(12, '0');
    const dv = (b) => { let soma = 0; let peso = 2; for (let i = b.length - 1; i >= 0; i--) { soma += Number(b[i]) * peso; peso = peso === 9 ? 2 : peso + 1; } const r = soma % 11; return r < 2 ? 0 : 11 - r; };
    const d1 = dv(base); const d2 = dv(base + d1);
    return base + d1 + d2;
}
const marca = () => `E6T${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
const corpo = (m, over = {}) => ({
    fornecedorNovo: m, descricao: m, categoria: `Cat ${m}`, competencia: '2026-11-01', metodoPagamento: 'PIX_PAGAMENTO_INSTANTANEO', ...over
});

let prisma;
test.before(async () => { if (h.BANCO_OK) ({ prisma } = await h.iniciar()); });
test.after(async () => { if (h.BANCO_OK) await h.encerrar(); });

const contagens = async (m) => ({
    contas: await prisma.contaPagar.count({ where: { descricao: m } }),
    baixas: await prisma.pagamentoParcelaPagar.count({ where: { parcelaPagar: { contaPagar: { descricao: m } }, estornado: false } }),
    fornecedores: await prisma.fornecedor.count({ where: { razaoSocial: m } })
});

test('G1 (banco real): 3 chamadas simultâneas, CATEGORIA NOVA → 1×201 e 2×409; 1 conta, 1 baixa, 1 fornecedor; linha CONCILIADA', opt, async () => {
    const m = marca();
    const l = await h.criarLinha({ valor: 1.5 });
    const rs = await Promise.all([1, 2, 3].map(() => h.chamar('POST', `/${l.id}/criar-despesa`, corpo(m))));
    assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409, 409], JSON.stringify(rs.map((r) => r.json)));
    for (const r of rs.filter((x) => x.status === 409)) assert.equal(r.json.codigo, 'LINHA_JA_TRATADA');
    const ok = rs.find((r) => r.status === 201).json;
    assert.equal(ok.status, 'CONCILIADO');
    assert.deepEqual(await contagens(m), { contas: 1, baixas: 1, fornecedores: 1 });
    const linha = await prisma.extratoLancamento.findUnique({ where: { id: l.id } });
    assert.equal(linha.status, 'CONCILIADO');
    assert.equal(linha.pagamentoParcelaPagarId, ok.pagamentoParcelaPagarId);
    assert.equal(linha.conciliadoPorId, h.ADMIN_ID);
    const audit = await prisma.auditLog.findMany({ where: { acao: 'LANCAR_E_CONCILIAR', entidadeId: l.id } });
    assert.equal(audit.length, 1);
});

test('forma/nota (banco real): PIX → nota vazia, "Doc. do banco" na observação da baixa; competência dia 1; NAO_ENVIAR', opt, async () => {
    const m = marca();
    const l = await h.criarLinha({ valor: 3480.72, checkNum: 'E1234567890' });
    const r = await h.chamar('POST', `/${l.id}/criar-despesa`, corpo(m, { competencia: '2026-10-17' }));
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const conta = await prisma.contaPagar.findUnique({ where: { id: r.json.contaPagarId }, include: { parcelas: { include: { pagamentos: true } } } });
    const pag = conta.parcelas[0].pagamentos[0];
    assert.equal(conta.numeroNota, null);
    assert.equal(conta.statusEnvioCA, 'NAO_ENVIAR');
    assert.equal(pag.statusEnvioCA, 'NAO_ENVIAR');
    assert.equal(pag.formaPagamento, 'PIX_PAGAMENTO_INSTANTANEO');
    assert.match(pag.observacao, /Doc\. do banco: E1234567890/);
    assert.equal(conta.competencia.toISOString().slice(0, 10), '2026-10-01');
    assert.equal(conta.parcelas[0].status, 'PAGO');
    assert.equal(conta.status, 'QUITADO');
});

test('validação (banco real): sem categoria/competência = 400; CNPJ sem DV = 400; nada é criado', opt, async () => {
    const m = marca();
    const l = await h.criarLinha();
    assert.equal((await h.chamar('POST', `/${l.id}/criar-despesa`, corpo(m, { categoria: '' }))).status, 400);
    assert.equal((await h.chamar('POST', `/${l.id}/criar-despesa`, corpo(m, { competencia: '' }))).status, 400);
    assert.equal((await h.chamar('POST', `/${l.id}/criar-despesa`, corpo(m, { fornecedorNovoDocumento: '12345678901234' }))).status, 400);
    assert.deepEqual(await contagens(m), { contas: 0, baixas: 0, fornecedores: 0 });
    assert.equal((await prisma.extratoLancamento.findUnique({ where: { id: l.id } })).status, 'PENDENTE');
});

test('fornecedor por CNPJ (banco real): nasce com CNPJ; 3 linhas simultâneas do MESMO CNPJ → 1 fornecedor; pistas pré-selecionam', opt, async () => {
    const m = marca();
    // CNPJ válido único por execução (alfanumérico/numérico de teste): usa o fixo e limpa antes
    const doc = CNPJ_OK;
    await prisma.fornecedor.deleteMany({ where: { cnpjCpf: doc, contasPagar: { none: {} } } });
    const existente = await prisma.fornecedor.findFirst({ where: { cnpjCpf: doc } });
    const linhas = await Promise.all([1, 2, 3].map(() => h.criarLinha({ valor: 10, descricao: `Pagamento Pix 11.222.333/0001-81 ${m}` })));
    const rs = await Promise.all(linhas.map((l, i) => h.chamar('POST', `/${l.id}/criar-despesa`, corpo(`${m}-${i}`, { fornecedorNovo: `Nome ${i}`, fornecedorNovoDocumento: '11.222.333/0001-81' }))));
    assert.deepEqual(rs.map((r) => r.status), [201, 201, 201], JSON.stringify(rs.map((r) => r.json)));
    const ids = new Set(rs.map((r) => r.json.fornecedorId));
    assert.equal(ids.size, 1, 'um fornecedor só');
    const total = await prisma.fornecedor.count({ where: { cnpjCpf: doc } });
    assert.equal(total, existente ? 1 : 1);
    assert.equal(rs.filter((r) => r.json.fornecedorReaproveitado).length, existente ? 3 : 2);

    // pistas: o próximo PIX do mesmo CNPJ já vem com o fornecedor escolhido
    const nova = await h.criarLinha({ valor: 77, descricao: 'Pagamento Pix 11.222.333/0001-81 CELESC', data: new Date('2026-11-29T15:00:00Z') });
    const ruim = await h.criarLinha({ valor: 78, descricao: 'Pagamento Pix 12345678901234', data: new Date('2026-11-29T15:00:00Z') });
    const lista = await h.chamar('GET', `/lancamentos?contaId=${h.CONTA_ID}&de=2026-11-29&ate=2026-11-29`);
    assert.equal(lista.status, 200, JSON.stringify(lista.json).slice(0, 300));
    const dados = (lista.json.lancamentos || lista.json.itens || lista.json.linhas || []);
    const pn = dados.find((x) => x.id === nova.id)?.pistas;
    const pr = dados.find((x) => x.id === ruim.id)?.pistas;
    assert.equal(pn.fornecedorDoDocumentoId, [...ids][0]);
    assert.equal(pn.documentoValido, true);
    assert.equal(pn.formaSugerida, 'PIX_PAGAMENTO_INSTANTANEO');
    assert.equal(pr.documentoValido, false);
    assert.equal(pr.fornecedorDoDocumentoId, null);
});

test('fornecedor NÃO cadastrado (banco real): nasce COM o CNPJ; o 2º PIX do mesmo CNPJ reaproveita (mesmo com outro nome)', opt, async () => {
    const m = marca();
    const doc = cnpjNovo();
    const l1 = await h.criarLinha({ valor: 11 }); const l2 = await h.criarLinha({ valor: 12 });
    const a = await h.chamar('POST', `/${l1.id}/criar-despesa`, corpo(`${m}-1`, { fornecedorNovo: `Novo ${m}`, fornecedorNovoDocumento: doc }));
    assert.equal(a.status, 201, JSON.stringify(a.json));
    assert.equal(a.json.fornecedorReaproveitado, false);
    assert.equal((await prisma.fornecedor.findUnique({ where: { id: a.json.fornecedorId } })).cnpjCpf, doc);
    const b = await h.chamar('POST', `/${l2.id}/criar-despesa`, corpo(`${m}-2`, { fornecedorNovo: 'Outro nome', fornecedorNovoDocumento: doc }));
    assert.equal(b.status, 201);
    assert.equal(b.json.fornecedorReaproveitado, true);
    assert.equal(b.json.fornecedorId, a.json.fornecedorId);
    assert.equal(await prisma.fornecedor.count({ where: { cnpjCpf: doc } }), 1);
});

test('desfazer (banco real): informação, MANTER, ESTORNAR e simultâneo — registros em audit_logs', opt, async () => {
    // lança 2 despesas (uma para manter, outra para estornar)
    const mM = marca(); const mE = marca();
    const lM = await h.criarLinha({ valor: 50 });
    const lE = await h.criarLinha({ valor: 60 });
    const aM = await h.chamar('POST', `/${lM.id}/criar-despesa`, corpo(mM));
    const aE = await h.chamar('POST', `/${lE.id}/criar-despesa`, corpo(mE));
    assert.equal(aM.status, 201); assert.equal(aE.status, 201);

    const info = await h.chamar('GET', `/${lM.id}/desfazer-info`);
    assert.equal(info.status, 200);
    assert.equal(info.json.regra, 'ESCOLHER');
    assert.equal(info.json.baixas[0].podeEstornar, true);
    assert.equal(info.json.baixas[0].criadaPelaConciliacao, true);

    // sem motivo = 400
    assert.equal((await h.chamar('POST', `/${lM.id}/desfazer`, { acao: 'MANTER_BAIXA' })).status, 400);

    // MANTER: continua paga
    const man = await h.chamar('POST', `/${lM.id}/desfazer`, { acao: 'MANTER_BAIXA', motivo: 'linha errada' });
    assert.equal(man.status, 200, JSON.stringify(man.json));
    assert.equal((await prisma.extratoLancamento.findUnique({ where: { id: lM.id } })).status, 'PENDENTE');
    const parcM = await prisma.parcelaPagar.findFirst({ where: { contaPagarId: aM.json.contaPagarId } });
    assert.equal(parcM.status, 'PAGO');

    // ESTORNAR x3 simultâneo
    const rs = await Promise.all([1, 2, 3].map(() => h.chamar('POST', `/${lE.id}/desfazer`, { acao: 'ESTORNAR_BAIXA', motivo: 'duplicidade' })));
    assert.equal(rs.filter((r) => r.status === 200).length, 1, JSON.stringify(rs.map((r) => [r.status, r.json?.error])));
    for (const r of rs.filter((x) => x.status !== 200)) assert.ok([400, 409].includes(r.status));
    assert.equal((await prisma.extratoLancamento.findUnique({ where: { id: lE.id } })).status, 'PENDENTE');
    const parcE = await prisma.parcelaPagar.findFirst({ where: { contaPagarId: aE.json.contaPagarId } });
    assert.equal(parcE.status, 'PENDENTE', 'título volta a em aberto');
    const contaE = await prisma.contaPagar.findUnique({ where: { id: aE.json.contaPagarId } });
    assert.notEqual(contaE.status, 'CANCELADO');
    const pagE = await prisma.pagamentoParcelaPagar.findUnique({ where: { id: aE.json.pagamentoParcelaPagarId } });
    assert.equal(pagE.estornado, true);
    assert.equal(pagE.estornadoPorId, h.ADMIN_ID);

    const reg = await prisma.auditLog.findMany({ where: { acao: 'CONCILIACAO_DESFEITA', entidadeId: { in: [lM.id, lE.id] } } });
    assert.equal(reg.length, 2, 'um registro por desfazer que valeu');
    const dm = JSON.parse(reg.find((x) => x.entidadeId === lM.id).detalhes);
    assert.equal(dm.motivo, 'linha errada');
    assert.equal(dm.baixaEstornada, false);
});

test('desfazer (banco real): baixa importada do Conta Azul não estorna; crédito segue o fluxo antigo', opt, async () => {
    const m = marca();
    const l = await h.criarLinha({ valor: 33 });
    const a = await h.chamar('POST', `/${l.id}/criar-despesa`, corpo(m));
    assert.equal(a.status, 201);
    await prisma.pagamentoParcelaPagar.update({ where: { id: a.json.pagamentoParcelaPagarId }, data: { origem: 'IMPORTADO_CA' } });
    const info = await h.chamar('GET', `/${l.id}/desfazer-info`);
    assert.equal(info.json.baixas[0].podeEstornar, false);
    assert.ok(info.json.baixas[0].motivoBloqueio);
    const est = await h.chamar('POST', `/${l.id}/desfazer`, { acao: 'ESTORNAR_BAIXA', motivo: 'tentativa' });
    assert.equal(est.status, 400);
    assert.equal((await prisma.pagamentoParcelaPagar.findUnique({ where: { id: a.json.pagamentoParcelaPagarId } })).estornado, false);
    assert.equal((await prisma.extratoLancamento.findUnique({ where: { id: l.id } })).status, 'CONCILIADO');

    // crédito ignorado → desfazer simples
    const cred = await h.criarLinha({ tipo: 'CREDITO', status: 'IGNORADO', obs: 'teste' });
    const infoC = await h.chamar('GET', `/${cred.id}/desfazer-info`);
    assert.equal(infoC.json.regra, 'SIMPLES');
    const d = await h.chamar('POST', `/${cred.id}/desfazer`, {});
    assert.equal(d.status, 200);
    assert.equal(d.json.message, 'Lançamento voltou para pendente.');
});
