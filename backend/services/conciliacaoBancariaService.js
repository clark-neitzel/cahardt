/**
 * Conciliação bancária — extrato OFX × lançamentos do app.
 *
 * Fluxo:
 *   1. O usuário exporta o extrato do banco em OFX e importa aqui, escolhendo a
 *      conta financeira (banco/caixa do CA) correspondente.
 *   2. Cada linha do extrato vira um ExtratoLancamento. O FITID (identidade do
 *      lançamento no banco) tem unique por conta → importar o mesmo arquivo de
 *      novo NÃO duplica nada (idempotente).
 *   3. O matching sugere, para cada lançamento PENDENTE, as baixas do app na
 *      MESMA conta com o MESMO valor (±R$ 0,01) e data próxima (±3 dias):
 *      CRÉDITO → PagamentoParcela (contas a receber); DÉBITO → PagamentoParcelaPagar.
 *   4. "Conciliar automático" fecha sozinho os casos com exatamente UM candidato;
 *      o resto o usuário confirma na tela (ou marca IGNORADO — tarifa, transferência).
 *
 * O parser de OFX é próprio (função pura, testável offline) — OFX é SGML simples
 * e uma dependência nova não se justifica.
 */

const crypto = require('crypto');
const prisma = require('../config/database');
const contasPagarCaSyncService = require('./contasPagarCaSyncService');
const contaAzulService = require('./contaAzulService');
const categoriaDespesaService = require('./categoriaDespesaService');
const categoriaReceitaService = require('./categoriaReceitaService');
const { ORIGEM_RECEITA_AVULSA, ehReceitaAvulsa, cancelarReceitaAvulsaTx } = require('./receitaAvulsaService');

const BASE = 'https://api-v2.contaazul.com';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// CNPJ ALFANUMÉRICO: validar candidato extraído do extrato (evita falso-positivo em texto livre).
const { validarCnpj, validarDoc, normalizarDoc } = require('../utils/documento');
const { montarFiltroMetodo } = require('../utils/filtroMetodoPagamento');
const { CONTA_SEM_PEDIDO_CANCELADO } = require('../utils/pedidoCancelado');
const { Prisma } = require('@prisma/client');

const TZ_OFFSET = '-03:00';
const round2 = (v) => Math.round(Number(v) * 100) / 100;
const num = (v) => Number(v || 0);
const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const _ROTULO_FORMA = {
    PIX: 'Pix', PIX_PAGAMENTO_INSTANTANEO: 'Pix', DINHEIRO: 'Dinheiro', BOLETO: 'Boleto', BOLETO_BANCARIO: 'Boleto',
    CARTAO: 'Cartão', CARTAO_CREDITO: 'Cartão de crédito', CARTAO_DEBITO: 'Cartão de débito',
    CARTAO_CREDITO_VIA_LINK: 'Cartão de crédito', TRANSFERENCIA_BANCARIA: 'Transferência', DEPOSITO_BANCARIO: 'Depósito',
    CHEQUE: 'Cheque', CARTEIRA_DIGITAL: 'Carteira digital', OUTRO: 'Outro', OUTROS: 'Outro'
};
/** Rótulo legível da forma de pagamento (nunca mostra o código cru). */
const rotuloForma = (f) => {
    if (!f) return '';
    const k = String(f).toUpperCase();
    if (_ROTULO_FORMA[k]) return _ROTULO_FORMA[k];
    const t = k.replace(/_/g, ' ').toLowerCase();
    return t.charAt(0).toUpperCase() + t.slice(1);
};
const dataSP = (ymd) => new Date(`${ymd}T12:00:00${TZ_OFFSET}`); // meio-dia SP: imune a virada de fuso
const ymd = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const somaDias = (s, n) => {
    const d = new Date(`${s}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};

// ─────────────────────────────────────────────────────────────
// Parser OFX (função PURA)
// ─────────────────────────────────────────────────────────────

/**
 * Decodifica o BUFFER do arquivo OFX respeitando o charset.
 *
 * Os bancos brasileiros exportam OFX em Latin1/Windows-1252 (o header traz
 * `CHARSET:1252` ou `ENCODING:USASCII`). Ler como UTF-8 corrompe os acentos —
 * era isso que fazia "DÉB.TIT.COMPE" virar "D�B.TIT.COMPE" na tela (o caractere
 * inválido U+FFFD ia gravado no banco). Regra: obedecer o header; sem header
 * confiável, tentar UTF-8 e cair para cp1252 se aparecer lixo.
 */
function decodificarOfx(buffer) {
    if (!Buffer.isBuffer(buffer)) return String(buffer || '');
    // O header do OFX 1.x é ASCII puro — ler os primeiros bytes é sempre seguro.
    const header = buffer.slice(0, 512).toString('latin1').toUpperCase();
    const declaraUtf8 = /CHARSET:\s*(UTF-?8)/.test(header) || /ENCODING:\s*UTF-?8/.test(header);
    const declaraLatin = /CHARSET:\s*(1252|8859-1|LATIN1)/.test(header) || /ENCODING:\s*USASCII/.test(header);

    const comoUtf8 = buffer.toString('utf8');
    const sujo = comoUtf8.includes('�'); // byte inválido em UTF-8 → não era UTF-8

    if (declaraUtf8 && !sujo) return comoUtf8;
    if (declaraLatin || sujo) {
        // 'latin1' no Node cobre cp1252 nos acentos (difere só em 0x80–0x9F, que não
        // aparecem em descrição de extrato).
        const comoLatin = buffer.toString('latin1');
        if (!comoLatin.includes('�')) return comoLatin;
    }
    return comoUtf8;
}

/** Valor de uma tag OFX dentro de um bloco (SGML: fecha na quebra de linha ou na próxima tag). */
function tagOfx(bloco, tag) {
    const m = bloco.match(new RegExp(`<${tag}>([^<\\r\\n]*)`, 'i'));
    const v = m ? m[1].trim() : null;
    return v || null; // string vazia = ausente
}

/** Nome dentro do bloco <PAYEE> (alguns bancos põem o beneficiário só aí). */
function payeeOfx(bloco) {
    const m = bloco.match(/<PAYEE>([\s\S]*?)(?:<\/PAYEE>|<BANKACCTTO>|$)/i);
    return m ? tagOfx(m[1], 'NAME') : null;
}

/**
 * Lê o texto de um arquivo OFX e devolve os lançamentos normalizados.
 * @returns {{ lancamentos: [{ fitId, data:'YYYY-MM-DD', valor, tipo:'CREDITO'|'DEBITO', descricao }], avisos: string[] }}
 */
function parseOfx(texto) {
    const avisos = [];
    const lancamentos = [];
    if (!texto || !/<OFX>|<STMTTRN>/i.test(texto)) {
        return { lancamentos, avisos: ['O arquivo não parece ser um OFX (não encontrei <OFX>/<STMTTRN>).'] };
    }

    // Blocos <STMTTRN> ... (com ou sem </STMTTRN> — bancos variam)
    const blocos = texto.split(/<STMTTRN>/i).slice(1).map((b) => b.split(/<\/STMTTRN>/i)[0]);
    const vistosNoArquivo = new Map(); // fitId → contagem (p/ FITID sintético estável)

    for (const bloco of blocos) {
        const dt = tagOfx(bloco, 'DTPOSTED');
        const amt = tagOfx(bloco, 'TRNAMT');
        if (!dt || !amt) { avisos.push('Lançamento sem data ou valor foi pulado.'); continue; }

        const data = `${dt.slice(0, 4)}-${dt.slice(4, 6)}-${dt.slice(6, 8)}`;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) { avisos.push(`Data inválida "${dt}" — lançamento pulado.`); continue; }

        // TRNAMT: "-150.00", "150,00", "1.234,56"…
        let bruto = amt.replace(/\s/g, '');
        if (/,\d{1,2}$/.test(bruto)) bruto = bruto.replace(/\./g, '').replace(',', '.');
        const valorAssinado = parseFloat(bruto);
        if (!Number.isFinite(valorAssinado) || valorAssinado === 0) { avisos.push(`Valor inválido "${amt}" — lançamento pulado.`); continue; }

        // Campos crus: o MEMO costuma ser genérico ("DÉB.TIT.COMPE EFETIVADO"); o beneficiário,
        // quando o banco manda, vem no NAME ou no PAYEE. Guardamos todos.
        const memo = tagOfx(bloco, 'MEMO');
        const nome = tagOfx(bloco, 'NAME');
        const payee = payeeOfx(bloco);
        const checkNum = tagOfx(bloco, 'CHECKNUM');
        const refNum = tagOfx(bloco, 'REFNUM');
        const trnType = tagOfx(bloco, 'TRNTYPE');
        const descricao = memo || nome || payee || null;

        // FITID: identidade no banco. Sem FITID → sintetiza um estável (hash de data+valor+descrição+ocorrência).
        let fitId = tagOfx(bloco, 'FITID');
        if (!fitId) {
            const base = `${data}|${valorAssinado}|${descricao || ''}`;
            const n = (vistosNoArquivo.get(base) || 0) + 1;
            vistosNoArquivo.set(base, n);
            fitId = 'GEN-' + crypto.createHash('md5').update(`${base}|${n}`).digest('hex').slice(0, 20);
        }

        lancamentos.push({
            fitId,
            data,
            valor: round2(Math.abs(valorAssinado)),
            tipo: valorAssinado < 0 ? 'DEBITO' : 'CREDITO',
            descricao,
            memo, nome, payee, checkNum, refNum, trnType
        });
    }

    return { lancamentos, avisos };
}

// ─────────────────────────────────────────────────────────────
// IDENTIDADE DO ARQUIVO — "de qual conta é este extrato?"
// ─────────────────────────────────────────────────────────────

/**
 * Todo OFX de banco diz de qual conta ele é, no bloco <BANKACCTFROM> (ou
 * <CCACCTFROM>, cartão): banco (<BANKID>), agência (<BRANCHID>) e conta
 * (<ACCTID>). O cabeçalho <FI> traz ainda quem gerou o arquivo (<ORG>/<FID>).
 *
 * É com isso que se trava a importação na conta errada — sem depender de o
 * usuário ler o nome do arquivo. Devolve null quando o arquivo não identifica
 * conta nenhuma (PDF do CA, OFX capado): aí a trava cai nas outras conferências.
 */
function identidadeOfx(texto) {
    if (!texto) return null;
    const s = String(texto);
    const acct = (s.match(/<(?:BANK|CC)ACCTFROM>([\s\S]*?)(?:<\/(?:BANK|CC)ACCTFROM>|<BANKTRANLIST>|<STMTTRN>)/i) || [])[1] || '';
    const fi = (s.match(/<FI>([\s\S]*?)(?:<\/FI>|<\/SONRS>)/i) || [])[1] || '';
    const norm = (v) => (v ? String(v).trim().replace(/\s+/g, ' ').toUpperCase() : null);
    const id = {
        bankId: norm(tagOfx(acct, 'BANKID')),
        branchId: norm(tagOfx(acct, 'BRANCHID')),
        acctId: norm(tagOfx(acct, 'ACCTID')),
        acctType: norm(tagOfx(acct, 'ACCTTYPE')),
        org: norm(tagOfx(fi, 'ORG')),
        fid: norm(tagOfx(fi, 'FID'))
    };
    return id.bankId || id.acctId || id.org ? id : null;
}

/**
 * Chave de comparação de duas identidades. O MESMO banco escreve a conta de
 * formas diferentes entre exportações ("12345-6", "0012345 6"), então compara-se
 * só os dígitos, sem zeros à esquerda. Sem banco NEM conta não dá para comparar
 * (devolve null → a conferência de identidade não opina).
 */
function chaveIdentidade(id) {
    if (!id) return null;
    const so = (v) => String(v || '').replace(/\D/g, '').replace(/^0+/, '');
    const banco = so(id.bankId);
    const conta = so(id.acctId);
    if (!banco && !conta) return null;
    return `${banco || '?'}/${conta || '?'}`;
}

/** Rótulo humano da identidade, para a mensagem de erro ("banco 756 · conta 12345-6"). */
function rotuloIdentidade(id) {
    if (!id) return null;
    const partes = [];
    if (id.bankId) partes.push(`banco ${id.bankId}`);
    if (id.branchId) partes.push(`ag. ${id.branchId}`);
    if (id.acctId) partes.push(`conta ${id.acctId}`);
    if (!partes.length && id.org) partes.push(id.org);
    else if (id.org) partes.push(`(${id.org})`);
    return partes.join(' · ') || null;
}

const nomeDaConta = async (id) => {
    if (!id) return null;
    const c = await prisma.contaFinanceira.findUnique({ where: { id }, select: { nomeBanco: true } }).catch(() => null);
    return c?.nomeBanco || null;
};

/**
 * TRAVA DE CONTA ERRADA — roda antes de gravar qualquer importação.
 *
 * Três conferências independentes, da mais forte para a mais fraca:
 *   1. IDENTIDADE — a conta já recebeu extrato de outra conta bancária? Cada conta
 *      aprende sua identidade na primeira importação que trouxer as tags do OFX.
 *   2. ARQUIVO REPETIDO — o mesmo arquivo (byte a byte) já entrou em outra conta.
 *   3. LANÇAMENTOS REPETIDOS — boa parte dos FITIDs do arquivo já existe em outra
 *      conta. Pega o caso do OFX sem identidade (PDF do CA) reimportado no lugar errado.
 *
 * Devolve `{ bloqueios: [{codigo, mensagem}], contaSugerida }`. Lista vazia = pode gravar.
 * NUNCA decide sozinho o que apagar: só recusa a gravação (o usuário pode forçar).
 */
async function conferirArquivoDaConta({ contaFinanceiraCaId, identidade, hashArquivo, fitIds = [] }) {
    const bloqueios = [];
    let contaSugerida = null;

    // 1) Identidade do arquivo × identidade já conhecida da conta
    const chaveArq = chaveIdentidade(identidade);
    if (chaveArq) {
        const anteriores = await prisma.extratoImportacao.findMany({
            where: { contaFinanceiraCaId, OR: [{ bankId: { not: null } }, { acctId: { not: null } }] },
            select: { bankId: true, acctId: true, orgArquivo: true, nomeArquivo: true },
            orderBy: { criadoEm: 'desc' },
            take: 30
        });
        const conhecidas = new Map();
        for (const a of anteriores) {
            const k = chaveIdentidade(a);
            if (k) conhecidas.set(k, a);
        }
        if (conhecidas.size > 0 && !conhecidas.has(chaveArq)) {
            const daConta = rotuloIdentidade([...conhecidas.values()][0]) || 'outra conta';
            bloqueios.push({
                codigo: 'IDENTIDADE_DIFERENTE',
                mensagem: `Este arquivo é de outra conta bancária (${rotuloIdentidade(identidade)}). ` +
                    `Os extratos já importados aqui são da ${daConta}.`
            });
        }
        // De qual conta do sistema esse arquivo parece ser? (ajuda a apontar a certa)
        const outras = await prisma.extratoImportacao.findMany({
            where: { contaFinanceiraCaId: { not: contaFinanceiraCaId }, OR: [{ bankId: { not: null } }, { acctId: { not: null } }] },
            select: { contaFinanceiraCaId: true, bankId: true, acctId: true },
            orderBy: { criadoEm: 'desc' },
            take: 200
        });
        const casa = outras.find((o) => chaveIdentidade(o) === chaveArq);
        if (casa) {
            contaSugerida = { id: casa.contaFinanceiraCaId, nome: await nomeDaConta(casa.contaFinanceiraCaId) };
            if (bloqueios.length === 0) {
                bloqueios.push({
                    codigo: 'ARQUIVO_DE_OUTRA_CONTA',
                    mensagem: `Este arquivo (${rotuloIdentidade(identidade)}) já foi importado na conta ` +
                        `"${contaSugerida.nome || 'outra conta'}" — é o extrato dela, não desta.`
                });
            }
        }
    }

    // 2) Mesmo arquivo, byte a byte, já importado em outra conta
    if (hashArquivo) {
        const igual = await prisma.extratoImportacao.findFirst({
            where: { hashArquivo, contaFinanceiraCaId: { not: contaFinanceiraCaId } },
            select: { contaFinanceiraCaId: true, nomeArquivo: true, criadoEm: true },
            orderBy: { criadoEm: 'desc' }
        });
        if (igual) {
            const nome = await nomeDaConta(igual.contaFinanceiraCaId);
            if (!contaSugerida) contaSugerida = { id: igual.contaFinanceiraCaId, nome };
            bloqueios.push({
                codigo: 'ARQUIVO_JA_IMPORTADO_EM_OUTRA',
                mensagem: `Este mesmo arquivo já foi importado na conta "${nome || 'outra conta'}" ` +
                    `em ${new Date(igual.criadoEm).toLocaleDateString('pt-BR')}.`
            });
        }
    }

    // 3) Os lançamentos do arquivo já existem em OUTRA conta
    const amostra = fitIds.slice(0, 500);
    if (amostra.length >= 5) {
        const repetidos = await prisma.extratoLancamento.groupBy({
            by: ['contaFinanceiraCaId'],
            where: { fitId: { in: amostra }, contaFinanceiraCaId: { not: contaFinanceiraCaId } },
            _count: { _all: true }
        });
        const limite = Math.max(3, Math.ceil(amostra.length * 0.2));
        const forte = repetidos.filter((r) => r._count._all >= limite).sort((a, b) => b._count._all - a._count._all)[0];
        if (forte) {
            const nome = await nomeDaConta(forte.contaFinanceiraCaId);
            if (!contaSugerida) contaSugerida = { id: forte.contaFinanceiraCaId, nome };
            bloqueios.push({
                codigo: 'LANCAMENTOS_DE_OUTRA_CONTA',
                mensagem: `${forte._count._all} dos ${amostra.length} lançamentos deste arquivo já estão na conta ` +
                    `"${nome || 'outra conta'}" — o extrato parece ser de lá.`
            });
        }
    }

    return { bloqueios, contaSugerida };
}

// ─────────────────────────────────────────────────────────────
// Matching (função PURA sobre pools já carregados)
// ─────────────────────────────────────────────────────────────

const valorBate = (a, b) => Math.abs(num(a) - num(b)) <= 0.01;

// Tarifa fixa que o Conta Azul desconta do CRÉDITO de cada boleto recebido na
// Conta PJ: a baixa no app é o valor cheio (ex.: R$ 789,99) e o crédito no
// extrato vem líquido (R$ 788,49) — diferença SEMPRE de R$ 1,50 (conferido no
// extrato real de 07/2026). O matching aceita essa diferença e a conciliação
// registra a tarifa como motivo automaticamente.
const TARIFA_BOLETO_CA = 1.5;

/**
 * Candidatos do app para UM lançamento do extrato.
 * @param lanc   { data:'YYYY-MM-DD', valor, tipo }
 * @param pools  { entradas: [{id, valor, data, label}], saidas: [...] } — já na mesma conta
 * @param usados Set de ids de pagamentos já conciliados com outro lançamento
 * @returns candidatos; os casados pela tarifa do boleto CA vêm com `tarifa: 1.5`.
 */
function candidatosPara(lanc, pools, usados, janelaDias = 3) {
    const pool = lanc.tipo === 'CREDITO' ? pools.entradas : pools.saidas;
    const de = somaDias(lanc.data, -janelaDias);
    const ate = somaDias(lanc.data, janelaDias);
    const distDias = (d) => Math.abs((new Date(`${d}T12:00:00Z`) - new Date(`${lanc.data}T12:00:00Z`)) / 86400000);
    return pool
        .filter((p) => !usados.has(p.id) && p.data >= de && p.data <= ate &&
            (valorBate(p.valor, lanc.valor) ||
                (lanc.tipo === 'CREDITO' && valorBate(p.valor, round2(lanc.valor + TARIFA_BOLETO_CA)))))
        .map((p) => (valorBate(p.valor, lanc.valor) ? p : { ...p, tarifa: TARIFA_BOLETO_CA }))
        .sort((a, b) => ((a.tarifa ? 1 : 0) - (b.tarifa ? 1 : 0)) || (distDias(a.data) - distDias(b.data)))
        .slice(0, 5);
}

/** O que identifica um recebível nas listas: o pedido; na receita avulsa (sem pedido), o histórico. */
const _descricaoDoRecebivel = (conta) => {
    if (conta?.pedido?.numero) return `Pedido ${conta.pedido.numero}`;
    return ehReceitaAvulsa(conta) ? conta.descricao || null : null;
};

// ─────────────────────────────────────────────────────────────
// Pools de baixas do app (mesma conta, período ± janela)
// ─────────────────────────────────────────────────────────────

async function carregarPools(contaFinanceiraCaId, deYmd, ateYmd) {
    const gte = dataSP(somaDias(deYmd, -3));
    const lte = dataSP(somaDias(ateYmd, 3));

    const [recebimentos, pagamentos] = await Promise.all([
        prisma.pagamentoParcela.findMany({
            where: { estornado: false, contaFinanceiraCaId, dataPagamento: { gte, lte } },
            select: {
                id: true, valorRecebido: true, dataPagamento: true, formaPagamento: true, parcelaId: true,
                parcela: {
                    select: {
                        numeroParcela: true, valor: true, dataVencimento: true,
                        // ContaReceber NÃO tem numeroNota (só ContaPagar) — não adicionar aqui
                        contaReceber: { select: { origem: true, descricao: true, pedidoId: true, pedido: { select: { numero: true, nfeNumero: true } }, cliente: { select: { Nome: true, NomeFantasia: true } } } }
                    }
                }
            }
        }),
        prisma.pagamentoParcelaPagar.findMany({
            where: { estornado: false, contaFinanceiraCaId, dataPagamento: { gte, lte } },
            select: {
                id: true, valorPago: true, juros: true, multa: true, desconto: true, dataPagamento: true, formaPagamento: true,
                parcelaPagar: {
                    select: {
                        numeroParcela: true, valor: true, dataVencimento: true,
                        contaPagar: { select: { descricao: true, numeroNota: true, fornecedor: { select: { razaoSocial: true, nomeFantasia: true } } } }
                    }
                }
            }
        })
    ]);

    const entradas = recebimentos.map((r) => {
        const cli = r.parcela?.contaReceber?.cliente;
        const nome = cli?.NomeFantasia || cli?.Nome || 'Cliente';
        return {
            id: r.id,
            valor: round2(r.valorRecebido),
            data: ymd(r.dataPagamento),
            label: `${nome} — parcela ${r.parcela?.numeroParcela ?? '?'}${r.formaPagamento ? ` (${rotuloForma(r.formaPagamento)})` : ''}`,
            // Dados para o usuário conferir "no que estou mexendo" antes de conciliar:
            detalhe: {
                nome,
                descricao: _descricaoDoRecebivel(r.parcela?.contaReceber),
                nf: r.parcela?.contaReceber?.pedido?.nfeNumero || null,
                parcela: r.parcela?.numeroParcela ?? null,
                vencimento: r.parcela?.dataVencimento ? ymd(r.parcela.dataVencimento) : null,
                valorParcela: num(r.parcela?.valor),
                formaPagamento: r.formaPagamento || null,
                // p/ não sugerir a baixa de OUTRO título a um crédito de cobrança Asaas conhecida
                parcelaId: r.parcelaId || null,
                pedidoId: r.parcela?.contaReceber?.pedidoId || null
            }
        };
    });
    const saidas = pagamentos.map((p) => {
        const pp = p.parcelaPagar;
        const cp = pp?.contaPagar;
        const forn = cp?.fornecedor;
        const nome = forn?.nomeFantasia || forn?.razaoSocial || cp?.descricao || 'Despesa';
        // O débito no banco inclui juros/multa quando houve — comparar pelo total que saiu.
        const total = round2(num(p.valorPago) + num(p.juros) + num(p.multa));
        return {
            id: p.id,
            valor: total,
            data: ymd(p.dataPagamento),
            label: `${nome}${p.formaPagamento ? ` (${rotuloForma(p.formaPagamento)})` : ''}`,
            detalhe: {
                nome,
                descricao: cp?.descricao || null,
                numeroNota: cp?.numeroNota || null,
                parcela: pp?.numeroParcela ?? null,
                vencimento: pp?.dataVencimento ? ymd(pp.dataVencimento) : null,
                valorParcela: num(pp?.valor),
                valorPago: num(p.valorPago),
                juros: num(p.juros),
                multa: num(p.multa),
                desconto: num(p.desconto),
                formaPagamento: p.formaPagamento || null
            }
        };
    });
    return { entradas, saidas };
}

/** Ids de pagamentos já vinculados (link 1↔1 legado OU item de grupo) na conta. */
async function idsUsados(contaFinanceiraCaId) {
    const [diretos, grupos] = await Promise.all([
        prisma.extratoLancamento.findMany({
            where: { contaFinanceiraCaId, status: 'CONCILIADO' },
            select: { pagamentoParcelaId: true, pagamentoParcelaPagarId: true }
        }),
        prisma.conciliacaoGrupo.findMany({
            where: { contaFinanceiraCaId },
            select: { itens: { select: { pagamentoParcelaId: true, pagamentoParcelaPagarId: true } } }
        })
    ]);
    return new Set([
        ...diretos.flatMap((u) => [u.pagamentoParcelaId, u.pagamentoParcelaPagarId]),
        ...grupos.flatMap((g) => g.itens.flatMap((i) => [i.pagamentoParcelaId, i.pagamentoParcelaPagarId]))
    ].filter(Boolean));
}

/**
 * Confere as somas de um grupo. Função PURA.
 * @returns { ok, somaExtrato, somaBaixas, diferenca }
 */
function validarSomaGrupo(valoresExtrato, valoresBaixas) {
    const somaExtrato = round2(valoresExtrato.reduce((s, v) => s + num(v), 0));
    const somaBaixas = round2(valoresBaixas.reduce((s, v) => s + num(v), 0));
    const diferenca = round2(somaExtrato - somaBaixas);
    return { ok: Math.abs(diferenca) <= 0.01 && somaExtrato > 0, somaExtrato, somaBaixas, diferenca };
}

// ─────────────────────────────────────────────────────────────
// Importação (idempotente por FITID)
// ─────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────
// Extrato em PDF do Conta Azul (a Conta PJ do CA não exporta OFX
// e a API não expõe o extrato — confirmado em 07/2026, tudo 404).
// Lê o texto do PDF com coordenadas (pdfjs), remonta as LINHAS da
// tabela pela posição vertical e extrai data + descrição + valor.
// ─────────────────────────────────────────────────────────────

/**
 * Parser do extrato em PDF gerado pelo Conta Azul ("Extrato Conta Azul…").
 * Formato das linhas: `dd/mm/aaaa  DESCRIÇÃO  [Conciliado|Não conciliado]  [- ]R$ 9.999,99`.
 * Linhas de "Saldo do dia/anterior/final", cabeçalhos e rodapés são ignorados.
 *
 * FITID sintético e ESTÁVEL: hash de (data|descrição|tipo|valor|nº da repetição).
 * Reimportar o mesmo período não duplica (mesmas linhas → mesmos hashes); duas
 * cobranças idênticas no mesmo dia ganham nº de repetição 1, 2… na ordem do PDF.
 *
 * Limitação: o PDF do CA trunca descrições compridas ("NF 1/842…") — a descrição
 * fica como aparece no papel. O status "Conciliado" é a conciliação DO CA, não
 * a nossa — é descartado.
 */
async function parsePdfExtratoCA(buffer) {
    let pdfjsLib;
    try {
        pdfjsLib = require('pdfjs-dist/legacy/build/pdf.js');
    } catch (e) {
        throw erro('Leitura de PDF indisponível no servidor (dependência pdfjs-dist não instalada).', 500);
    }

    const avisos = [];
    let doc;
    try {
        doc = await pdfjsLib.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, useSystemFonts: true }).promise;
    } catch (e) {
        throw erro('Não consegui abrir o PDF — o arquivo está corrompido ou protegido por senha.');
    }

    // 1) Texto por LINHA visual. O PDF do CA é gerado ROTACIONADO (as coordenadas
    //    cruas agrupam por COLUNA: todas as datas juntas, todos os valores juntos —
    //    visto no diag do arquivo real). Convertendo cada item para o espaço VISUAL
    //    da página (viewport, que aplica a rotação), o y volta a ser a linha de
    //    verdade. Agrupa por y visual (tolerância 4pt) e ordena da esquerda p/ direita.
    const linhas = [];
    const debugPaginas = []; // p/ diagnóstico quando nada é reconhecido
    for (let p = 1; p <= doc.numPages; p++) {
        const page = await doc.getPage(p);
        const viewport = page.getViewport({ scale: 1 });
        const tc = await page.getTextContent();
        if (p === 1) {
            debugPaginas.push({
                rotate: page.rotate,
                viewport: { w: Math.round(viewport.width), h: Math.round(viewport.height), transform: viewport.transform },
                itens: tc.items
                    .filter((it) => String(it.str || '').trim() !== '')
                    .slice(0, 80)
                    .map((it) => ({ str: String(it.str).slice(0, 40), t: (it.transform || []).map((v) => Math.round(v * 10) / 10) }))
            });
        }
        const itens = tc.items
            .filter((it) => String(it.str || '').trim() !== '')
            .map((it) => {
                const t = pdfjsLib.Util.transform(viewport.transform, it.transform);
                return { x: t[4], y: t[5], str: String(it.str) }; // y visual cresce para BAIXO
            })
            .sort((a, b) => (a.y - b.y) || (a.x - b.x));
        let atual = null;
        for (const it of itens) {
            if (!atual || Math.abs(atual.y - it.y) > 4) {
                if (atual) linhas.push(atual.pedacos.sort((a, b) => a.x - b.x).map((i) => i.str).join(' '));
                atual = { y: it.y, pedacos: [] };
            } else {
                atual.y = (atual.y + it.y) / 2; // acompanha a média da linha
            }
            atual.pedacos.push(it);
        }
        if (atual) linhas.push(atual.pedacos.sort((a, b) => a.x - b.x).map((i) => i.str).join(' '));
    }
    try { await doc.destroy(); } catch (_) { /* liberar memória; falha aqui não importa */ }

    // 2) Linha de movimento = começa com data e tem UM valor; resto é ruído.
    //    Valor: "R$ 1.234,56" com sinal opcional (hífen, en/em-dash ou U+2212) antes
    //    do R$ — e tolera o "R$" faltando na extração (só o número decimal).
    const RE_DATA = /^(\d{2})\/(\d{2})\/(\d{4})\s+(.+)$/;
    const RE_VALOR_RS = /([-−–—]\s*)?R\$\s*([\d.]+,\d{2})/;
    const RE_VALOR_NU = /([-−–—]\s*)?((?:\d{1,3}(?:\.\d{3})*|\d+),\d{2})(?!\d)/;
    const RE_STATUS_CA = /\s*(Não\s+conciliado|Conciliado)\s*/i;
    const lancamentos = [];
    const repeticoes = new Map(); // chave data|desc|tipo|valor → nº da repetição

    for (const bruta of linhas) {
        // \s cobre NBSP; normaliza também espaços estreitos que alguns PDFs usam
        const linha = bruta.replace(/[   ]/g, ' ').replace(/\s+/g, ' ').trim();
        const m = linha.match(RE_DATA);
        if (!m) continue;
        const resto = m[4];
        if (/^Saldo\s+(do dia|anterior|final)/i.test(resto)) continue; // linha de saldo, não é movimento
        if (/^a\s+\d{2}\/\d{2}\/\d{4}/.test(resto)) continue;          // "01/07/2026 a 31/07/2026" (período do cabeçalho)

        // Procura o valor DEPOIS do status do CA (a coluna Valor fica à direita);
        // sem status na linha, procura no texto todo. Primeiro com R$, depois número puro.
        const mStatus = resto.match(RE_STATUS_CA);
        const cauda = mStatus ? resto.slice(mStatus.index + mStatus[0].length) : resto;
        const baseIdx = mStatus ? mStatus.index + mStatus[0].length : 0;
        let mv = cauda.match(RE_VALOR_RS);
        if (!mv) mv = cauda.match(RE_VALOR_NU);
        if (!mv) continue; // linha com data mas sem valor — cabeçalho/ruído (fica no diagnóstico)

        const negativo = !!mv[1];
        const valor = round2(Number(mv[2].replace(/\./g, '').replace(',', '.')));
        if (!(valor > 0)) continue;

        const descricao = resto.slice(0, baseIdx + mv.index).replace(RE_STATUS_CA, ' ').replace(/\s+/g, ' ').trim();
        if (!descricao) { avisos.push(`Linha sem descrição ignorada (${m[1]}/${m[2]}/${m[3]}, R$ ${mv[2]}).`); continue; }

        const data = `${m[3]}-${m[2]}-${m[1]}`;
        const tipo = negativo ? 'DEBITO' : 'CREDITO';
        const chave = `${data}|${descricao}|${tipo}|${valor.toFixed(2)}`;
        const n = (repeticoes.get(chave) || 0) + 1;
        repeticoes.set(chave, n);
        const fitId = 'PDF' + crypto.createHash('sha1').update(`${chave}|${n}`).digest('hex').slice(0, 30);

        // IDENTIFICAÇÃO DETERMINÍSTICA: "Venda 1557 - 1/1" na descrição = pedido 1557,
        // parcela 1 no app (a numeração de vendas é COMPARTILHADA com o CA — o app pega
        // o próximo número lá). Guardamos o nº da venda em checkNum e a parcela em
        // refNum; o status da conciliação DO CA vai para memo (contexto na tela).
        const mVenda = descricao.match(/Venda\s+(\d+)\s*-\s*(\d+)\/(\d+)/i);
        const statusCa = mStatus ? (/n[ãa]o/i.test(mStatus[0]) ? 'Não conciliado' : 'Conciliado') : null;

        lancamentos.push({
            fitId, data, valor, tipo, descricao,
            memo: statusCa, nome: null, payee: null,
            checkNum: mVenda ? mVenda[1] : null,
            refNum: mVenda ? `${mVenda[2]}/${mVenda[3]}` : null,
            trnType: null
        });
    }

    if (lancamentos.length === 0) {
        avisos.unshift('Nenhum lançamento reconhecido no PDF — confira se é o extrato em PDF original do banco (não um scan/foto).');
        // DIAGNÓSTICO: guarda o que o servidor extraiu (primeiras linhas) para inspecionar
        // via admin-exec/diag-pdf-ultimo — sem isso, impossível saber o que veio do PDF real.
        try {
            const valor = {
                em: new Date().toISOString(),
                totalLinhas: linhas.length,
                amostra: linhas.slice(0, 120),
                // Dados CRUS da 1ª página (texto + matriz de posição de cada item):
                // é o que permite descobrir a transformação certa do PDF real.
                pagina1: debugPaginas[0] || null
            };
            await prisma.appConfig.upsert({
                where: { key: 'diag_pdf_extrato_ultimo' },
                update: { value: valor },
                create: { key: 'diag_pdf_extrato_ultimo', value: valor }
            });
        } catch (_) { /* diagnóstico é melhor-esforço */ }
    }
    return { lancamentos, avisos };
}

async function importarOfx({ contaFinanceiraCaId, nomeArquivo, conteudo, criadoPorId, hashArquivo = null, forcar = false }) {
    const { lancamentos, avisos } = parseOfx(conteudo);
    const identidade = identidadeOfx(conteudo);
    return _gravarImportacao({ contaFinanceiraCaId, nomeArquivo, criadoPorId, lancamentos, avisos, identidade, hashArquivo, forcar });
}

/** Importa o extrato em PDF do Conta Azul (mesma persistência/idempotência do OFX). */
async function importarPdf({ contaFinanceiraCaId, nomeArquivo, buffer, criadoPorId, hashArquivo = null, forcar = false }) {
    const { lancamentos, avisos } = await parsePdfExtratoCA(buffer);
    // PDF não traz identidade de conta — a trava fica por conta do hash e dos FITIDs repetidos.
    return _gravarImportacao({ contaFinanceiraCaId, nomeArquivo, criadoPorId, lancamentos, avisos, identidade: null, hashArquivo, forcar });
}

// Persistência comum (OFX e PDF): dedupe por fitId, atualização de descrição e registro da importação.
async function _gravarImportacao({ contaFinanceiraCaId, nomeArquivo, criadoPorId, lancamentos, avisos, identidade = null, hashArquivo = null, forcar = false }) {
    if (lancamentos.length === 0) {
        const motivo = avisos[0] || 'Nenhum lançamento encontrado no arquivo.';
        const err = new Error(motivo);
        err.status = 400;
        throw err;
    }

    const fitIds = lancamentos.map((l) => l.fitId);

    // TRAVA: o arquivo é mesmo desta conta? (só recusa — nunca apaga nada)
    const conferencia = await conferirArquivoDaConta({ contaFinanceiraCaId, identidade, hashArquivo, fitIds });
    if (conferencia.bloqueios.length > 0 && !forcar) {
        const nomeEscolhida = await nomeDaConta(contaFinanceiraCaId);
        const err = new Error(
            `Este extrato não parece ser da conta "${nomeEscolhida || 'selecionada'}". ` +
            conferencia.bloqueios.map((b) => b.mensagem).join(' ')
        );
        err.status = 409;
        err.bloqueios = conferencia.bloqueios;
        err.contaSugerida = conferencia.contaSugerida;
        err.contaEscolhida = { id: contaFinanceiraCaId, nome: nomeEscolhida };
        throw err;
    }

    const existentes = await prisma.extratoLancamento.findMany({
        where: { contaFinanceiraCaId, fitId: { in: fitIds } },
        select: { id: true, fitId: true, descricao: true, memo: true }
    });
    const porFitId = new Map(existentes.map((e) => [e.fitId, e]));
    let novos = lancamentos.filter((l) => !porFitId.has(l.fitId));

    // Conta com extrato AUTOMÁTICO (linhas ca-* geradas dos movimentos do CA — caso da
    // Conta PJ Conta Azul): o OFX/PDF traz os MESMOS movimentos com FITID próprio, o que
    // duplicava tudo. Linha do arquivo que já existe como linha derivada (mesmo sentido e
    // valor ±0,01 em ±2 dias; crédito de boleto também casa o LÍQUIDO = bruto − R$1,50 da
    // tarifa do CA) é pulada e contada como duplicada. Linha sem par (tarifa, crédito
    // ainda sem baixa) entra normalmente — é justamente a informação nova do arquivo.
    if (novos.length > 0) {
        const datasNovos = novos.map((l) => new Date(`${l.data}T12:00:00-03:00`).getTime());
        const derivadas = await prisma.extratoLancamento.findMany({
            where: {
                contaFinanceiraCaId,
                fitId: { startsWith: 'ca-' },
                data: {
                    gte: new Date(Math.min(...datasNovos) - 3 * 86400000),
                    lte: new Date(Math.max(...datasNovos) + 3 * 86400000)
                }
            },
            select: { data: true, valor: true, tipo: true }
        });
        if (derivadas.length > 0) {
            const pool = derivadas.map((d) => ({ t: new Date(d.data).getTime(), valor: Number(d.valor), tipo: d.tipo, usada: false }));
            novos = novos.filter((l) => {
                const t = new Date(`${l.data}T12:00:00-03:00`).getTime();
                const v = Number(l.valor);
                let p = pool.find((x) => !x.usada && x.tipo === l.tipo && Math.abs(x.valor - v) <= 0.01 && Math.abs(x.t - t) <= 2 * 86400000);
                if (!p && l.tipo === 'CREDITO') {
                    p = pool.find((x) => !x.usada && x.tipo === 'CREDITO' && (x.valor - v) >= 1.49 && (x.valor - v) <= 1.51 && Math.abs(x.t - t) <= 2 * 86400000);
                }
                if (p) { p.usada = true; return false; }
                return true;
            });
        }
    }

    // Reimportar o mesmo arquivo NÃO duplica (unique por FITID) — e aproveita para
    // ATUALIZAR o texto das linhas que já estavam lá. É assim que a descrição de quem
    // foi importado antes da correção de charset ("D�B.TIT.COMPE") se conserta, e que
    // os campos novos (NAME/PAYEE/CHECKNUM) chegam ao histórico. Status e vínculo de
    // conciliação NÃO são tocados.
    const paraAtualizar = lancamentos.filter((l) => {
        const atual = porFitId.get(l.fitId);
        if (!atual) return false;
        return atual.descricao !== l.descricao || atual.memo !== l.memo;
    });

    const datas = lancamentos.map((l) => l.data).sort();
    let importacao;
    await prisma.$transaction(async (tx) => {
        importacao = await tx.extratoImportacao.create({
            data: {
                contaFinanceiraCaId,
                nomeArquivo,
                dataInicio: dataSP(datas[0]),
                dataFim: dataSP(datas[datas.length - 1]),
                totalArquivo: lancamentos.length,
                novos: novos.length,
                duplicados: lancamentos.length - novos.length,
                criadoPorId: criadoPorId || null,
                // A conta APRENDE aqui de qual banco/conta ela recebe extrato — é o que
                // permite recusar o arquivo errado na próxima importação.
                bankId: identidade?.bankId || null,
                acctId: identidade?.acctId || null,
                orgArquivo: identidade?.org || null,
                hashArquivo: hashArquivo || null
            }
        });
        if (novos.length > 0) {
            await tx.extratoLancamento.createMany({
                data: novos.map((l) => ({
                    importacaoId: importacao.id,
                    contaFinanceiraCaId,
                    fitId: l.fitId,
                    data: dataSP(l.data),
                    valor: l.valor,
                    tipo: l.tipo,
                    descricao: l.descricao,
                    memo: l.memo,
                    nome: l.nome,
                    payee: l.payee,
                    checkNum: l.checkNum,
                    refNum: l.refNum,
                    trnType: l.trnType
                })),
                skipDuplicates: true
            });
        }
        for (const l of paraAtualizar) {
            await tx.extratoLancamento.update({
                where: { id: porFitId.get(l.fitId).id },
                data: {
                    descricao: l.descricao,
                    memo: l.memo,
                    nome: l.nome,
                    payee: l.payee,
                    checkNum: l.checkNum,
                    refNum: l.refNum,
                    trnType: l.trnType
                }
            });
        }
    }, { timeout: 30000, maxWait: 10000 });

    return {
        importacaoId: importacao.id,
        totalArquivo: lancamentos.length,
        novos: novos.length,
        duplicados: lancamentos.length - novos.length,
        atualizados: paraAtualizar.length,
        periodo: { de: datas[0], ate: datas[datas.length - 1] },
        contaNome: await nomeDaConta(contaFinanceiraCaId),
        identidade: rotuloIdentidade(identidade),
        forcado: conferencia.bloqueios.length > 0,
        avisos
    };
}

/**
 * Apaga uma importação inteira — o conserto de "importei o arquivo errado".
 *
 * Só remove o que ELA trouxe (lançamentos com este importacaoId) e SÓ se nenhum
 * deles tiver sido conciliado/ignorado/marcado como transferência: mexer em linha
 * já conciliada apagaria o trabalho do usuário e deixaria baixa órfã. Nesse caso
 * recusa e diz para desfazer a conciliação antes.
 */
async function removerImportacao({ importacaoId }) {
    const imp = await prisma.extratoImportacao.findUnique({ where: { id: importacaoId } });
    if (!imp) throw erro('Importação não encontrada.', 404);

    const lancs = await prisma.extratoLancamento.findMany({
        where: { importacaoId }, select: { id: true, status: true }
    });
    const presos = lancs.filter((l) => l.status !== 'PENDENTE');
    if (presos.length > 0) {
        throw erro(
            `Esta importação tem ${presos.length} lançamento(s) já conciliado(s) ou ignorado(s). ` +
            `Desfaça a conciliação deles primeiro (botão "Desfazer" em cada linha) e tente de novo.`
        );
    }
    // PENDENTE mas dentro de um grupo não deveria existir; se existir, para tudo.
    const ids = lancs.map((l) => l.id);
    if (ids.length > 0) {
        const emGrupo = await prisma.conciliacaoGrupoItem.count({ where: { extratoLancamentoId: { in: ids } } });
        if (emGrupo > 0) throw erro(`${emGrupo} lançamento(s) fazem parte de uma conciliação em grupo. Desfaça o grupo primeiro.`);
    }

    let apagados = 0;
    await prisma.$transaction(async (tx) => {
        const del = await tx.extratoLancamento.deleteMany({ where: { importacaoId } });
        apagados = del.count;
        await tx.extratoImportacao.delete({ where: { id: importacaoId } });
    }, { timeout: 20000, maxWait: 10000 });

    return {
        message: apagados > 0
            ? `Importação removida — ${apagados} lançamento(s) saíram do extrato.`
            : 'Importação removida (ela não tinha trazido nenhum lançamento novo).',
        apagados
    };
}

// ─────────────────────────────────────────────────────────────
// Listagem com sugestões + resumo
// ─────────────────────────────────────────────────────────────

/**
 * CNPJ/CPF escondido no texto do banco (Sicoob confirmado no OFX real).
 *
 * O boleto ("DÉB.TIT.COMPE EFETIVADO") NÃO traz beneficiário — só CHECKNUM. Mas o
 * PIX traz o documento na tag <NAME>, em duas formas:
 *    <NAME>Pagamento Pix 02.118.562 0001-60      → CNPJ completo
 *    <NAME>Pagamento Pix ***.851.799-**          → CPF MASCARADO (LGPD)
 * Por isso o texto pesquisado é memo + name + payee, não só a descrição.
 *
 * @returns { completo: '02118562000160' } | { parcial: '851799' } | null
 *          `parcial` são os 6 dígitos do meio do CPF — únicos que o banco revela.
 */
function extrairDocumento(texto) {
    if (!texto) return null;
    const s = String(texto);
    const cnpj = s.match(/(\d{2})[.\s]?(\d{3})[.\s]?(\d{3})[/\s]?(\d{4})[-\s]?(\d{2})/);
    if (cnpj) return { completo: cnpj.slice(1).join('') };
    // CNPJ ALFANUMÉRICO (12 posições podem ter letras; DV numérico). Como o extrato é texto
    // livre, só aceita se o dígito verificador bater — senão é falso-positivo (pega parte de palavra).
    const cnpjAlfa = s.match(/(?<![0-9A-Za-z])([0-9A-Za-z]{2})[.\s]?([0-9A-Za-z]{3})[.\s]?([0-9A-Za-z]{3})[/\s]?([0-9A-Za-z]{4})[-\s]?(\d{2})(?![0-9A-Za-z])/);
    if (cnpjAlfa) {
        const cand = cnpjAlfa.slice(1).join('').toUpperCase();
        if (validarCnpj(cand)) return { completo: cand };
    }
    const cpf = s.match(/(?<!\d)(\d{3})[.\s]?(\d{3})[.\s]?(\d{3})[-\s]?(\d{2})(?!\d)/);
    if (cpf) return { completo: cpf.slice(1).join('') };
    // CPF mascarado: ***.851.799-**  (só o miolo vem)
    const mascarado = s.match(/\*{2,3}[.\s]?(\d{3})[.\s]?(\d{3})[-\s]?\*{2,3}/);
    if (mascarado) return { parcial: mascarado.slice(1).join('') };
    return null;
}

/** Todo o texto que o banco mandou nessa linha (o documento pode estar em qualquer tag). */
const textoDoBanco = (l) => [l.descricao, l.memo, l.nome, l.payee].filter(Boolean).join(' | ');

/**
 * FONTE ÚNICA da "forma de pagamento sugerida" por um débito do extrato (E6/G3).
 * Lê o texto do banco (+ tipo do OFX) e devolve um dos valores de METODOS_PAGAMENTO_BAIXA,
 * ou `null` quando o banco não diz nada útil — aí a forma fica VAZIA e o usuário escolhe
 * (nunca chutar boleto: PIX já foi lançado como boleto e foi o defeito G3).
 * Ordem importa: "Transferência Pix" é PIX; só depois TED/DOC/transferência; só depois boleto
 * (título/tit./compe/boleto/BILL_PAYMENT/pagamento de conta). "Cobrança" sozinho = sem pista (null).
 */
function sugerirFormaPagamento(textoBanco, trnType = null) {
    const t = `${textoBanco || ''} ${trnType || ''}`
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (!t.trim()) return null;
    // PIX só quando o texto/tipo diz "pix". "Cobrança" sozinho NÃO é pix: "DÉB.TÍTULO COBRANÇA" é boleto.
    if (/pix/.test(t)) return 'PIX_PAGAMENTO_INSTANTANEO';
    if (/\bted\b|\bdoc\b|transfer|\bxfer\b/.test(t)) return 'TRANSFERENCIA_BANCARIA';
    if (/\btit(ulo)?s?\b|\bcompe\b|boleto|bill_?payment|pagamento\s+de\s+conta/.test(t)) return 'BOLETO_BANCARIO';
    return null;
}

/**
 * "De quem é esse débito?" — quando o banco não diz (o boleto vem só como
 * "DÉB.TIT.COMPE EFETIVADO"), as únicas pistas possíveis são:
 *   1. o CNPJ/CPF que às vezes aparece no texto (PIX) → cruzado com o cadastro;
 *   2. contas a pagar EM ABERTO com o mesmo valor → provavelmente é uma delas.
 * Devolve Map(lancamentoId → { documento, fornecedorDoDocumento, parcelasAbertas }).
 */
async function pistasDeDebito(linhasDebito) {
    const pistas = new Map();
    if (linhasDebito.length === 0) return pistas;

    const docsPorLinha = new Map(linhasDebito.map((l) => [l.id, extrairDocumento(textoDoBanco(l))]));
    const docs = [...docsPorLinha.values()];
    const completos = [...new Set(docs.filter((d) => d?.completo).map((d) => d.completo))];
    const parciais = [...new Set(docs.filter((d) => d?.parcial).map((d) => d.parcial))];

    const selFornecedor = { id: true, cnpjCpf: true, razaoSocial: true, nomeFantasia: true };
    const [abertas, fornecedores, porParcial] = await Promise.all([
        prisma.parcelaPagar.findMany({
            where: { status: { in: ['PENDENTE', 'PARCIAL'] } },
            include: {
                pagamentos: { where: { estornado: false }, select: { valorPago: true, desconto: true, estornado: true } },
                contaPagar: { select: { descricao: true, numeroNota: true, statusEnvioCA: true, fornecedor: { select: { razaoSocial: true, nomeFantasia: true } } } }
            },
            take: 1000
        }),
        completos.length > 0
            ? prisma.fornecedor.findMany({ where: { cnpjCpf: { in: completos } }, select: selFornecedor, orderBy: { criadoEm: 'asc' } })
            : [],
        // CPF mascarado: o banco só revela o miolo (***.851.799-**). Buscamos por ele — pode
        // dar mais de um acerto, então isso entra na tela como PROVÁVEL, nunca como certeza.
        parciais.length > 0
            ? prisma.fornecedor.findMany({
                where: { OR: parciais.map((p) => ({ cnpjCpf: { contains: p } })) },
                select: selFornecedor
            })
            : []
    ]);

    // Índice por saldo (em centavos) — casar valor do extrato com o que falta pagar.
    const porSaldo = new Map();
    for (const p of abertas) {
        const saldo = saldoParcelaPagar(p);
        if (saldo <= 0) continue;
        const chave = Math.round(saldo * 100);
        if (!porSaldo.has(chave)) porSaldo.set(chave, []);
        porSaldo.get(chave).push({
            id: p.id,
            fornecedor: p.contaPagar?.fornecedor?.nomeFantasia || p.contaPagar?.fornecedor?.razaoSocial || null,
            descricao: p.contaPagar?.descricao || null,
            numeroNota: p.contaPagar?.numeroNota || null,
            numeroParcela: p.numeroParcela,
            vencimento: ymd(p.dataVencimento),
            valorParcela: num(p.valor),
            vaiAoCA: !!(p.contaPagar?.statusEnvioCA && p.contaPagar.statusEnvioCA !== 'NAO_ENVIAR'),
            saldo
        });
    }
    const nomeF = (f) => f.nomeFantasia || f.razaoSocial;
    // Mais antigo primeiro e vale o primeiro (mesmo critério de quem procura fornecedor por documento).
    const porDoc = new Map();
    const idPorDoc = new Map();
    for (const f of fornecedores) {
        if (!porDoc.has(f.cnpjCpf)) { porDoc.set(f.cnpjCpf, nomeF(f)); idPorDoc.set(f.cnpjCpf, f.id); }
    }

    for (const l of linhasDebito) {
        const doc = docsPorLinha.get(l.id);
        const centavos = Math.round(num(l.valor) * 100);
        // ±R$ 0,01 (mesma tolerância do matching)
        const todas = [centavos - 1, centavos, centavos + 1].flatMap((c) => porSaldo.get(c) || []);
        // Regra do usuário: boleto em aberto com VALOR e DATA batendo vira SUGESTÃO
        // (um clique concilia dando a baixa); só o valor batendo fica como dica.
        const dataLanc = ymd(l.data);
        const abertasExatas = todas.filter((c) => c.vencimento === dataLanc);
        const candidatas = todas.filter((c) => c.vencimento !== dataLanc);

        // Só é "o fornecedor" quando o documento veio inteiro. No CPF mascarado, o
        // acerto pelo miolo é palpite — e se casar com mais de um, não afirmamos nada.
        let fornecedorDoDocumento = null;
        let fornecedorDoDocumentoId = null;
        let provavel = null;
        if (doc?.completo) {
            fornecedorDoDocumento = porDoc.get(doc.completo) || null;
            fornecedorDoDocumentoId = idPorDoc.get(doc.completo) || null;
        } else if (doc?.parcial) {
            const achados = porParcial.filter((f) => (f.cnpjCpf || '').includes(doc.parcial));
            if (achados.length === 1) provavel = nomeF(achados[0]);
        }

        pistas.set(l.id, {
            documento: doc?.completo || null,
            documentoParcial: doc?.parcial || null,
            fornecedorDoDocumento,
            // E6: o id do cadastro (a tela pré-seleciona o fornecedor), a forma sugerida pelo texto do
            // banco e se o documento tem dígito verificador certo (14 dígitos do código do PIX parecem
            // CNPJ mas não são — `extrairDocumento` aceita qualquer 14 dígitos).
            fornecedorDoDocumentoId,
            formaSugerida: sugerirFormaPagamento(textoDoBanco(l), l.trnType),
            documentoValido: doc?.completo ? validarDoc(doc.completo) : false,
            fornecedorProvavel: provavel,
            // O que o banco escreveu de útil além do MEMO ("ITPU", "DARE ICMS DeSTDA",
            // "MARIANA ... RESCISAO") — é nome de verdade, só não é do cadastro.
            textoBeneficiario: l.nome || l.payee || null,
            abertasExatas: abertasExatas.slice(0, 5),
            parcelasAbertas: candidatas.slice(0, 3)
        });
    }
    return pistas;
}

/**
 * Identificação DETERMINÍSTICA dos pendentes de CRÉDITO que trazem "Venda NNNN"
 * (checkNum, vindo do PDF do CA): a numeração de vendas é compartilhada, então
 * Venda NNNN = pedido NNNN do app. Não é sugestão por valor — é o próprio pedido.
 * Devolve Map lancamentoId → { venda, parcela, cliente, statusCA, pagamentoId,
 * valorBaixa, tarifa, fecha, motivo }.
 */
async function _identificarPendentes(linhas, usados) {
    // pedido.numero é INT4 no Postgres (máx 2.147.483.647). Extratos de banco (OFX) trazem no
    // CHECKNUM o nº do documento do próprio banco, que pode ser bem maior que isso (ex.: 9901020002)
    // — não é "Venda NNNN". Passar um valor fora da faixa do INT4 no `in` derruba a query inteira
    // (ConversionError) e some com o extrato. Só considera CHECKNUM que caiba como número de pedido.
    const MAX_INT4 = 2147483647;
    const alvo = linhas.filter((l) => {
        if (!(l.status === 'PENDENTE' && l.tipo === 'CREDITO' && l.checkNum && /^\d+$/.test(String(l.checkNum)))) return false;
        const n = Number(l.checkNum);
        return Number.isSafeInteger(n) && n >= 1 && n <= MAX_INT4;
    });
    if (alvo.length === 0) return new Map();
    const numeros = [...new Set(alvo.map((l) => Number(l.checkNum)))];
    const pedidos = await prisma.pedido.findMany({
        where: { numero: { in: numeros } },
        select: {
            numero: true,
            cliente: { select: { Nome: true, NomeFantasia: true } },
            contaReceber: {
                select: {
                    parcelas: {
                        select: {
                            id: true, numeroParcela: true, valor: true, status: true,
                            pagamentos: { where: { estornado: false }, select: { id: true, valorRecebido: true, contaFinanceiraCaId: true } }
                        }
                    }
                }
            }
        }
    });
    const porNumero = new Map(pedidos.map((p) => [p.numero, p]));
    const mapa = new Map();
    for (const l of alvo) {
        const ped = porNumero.get(Number(l.checkNum));
        if (!ped) continue; // venda do CA sem pedido no app (ex.: lançada direto lá) — segue como sugestão comum
        const nParc = Number(String(l.refNum || '1/1').split('/')[0]) || 1;
        const parcela = (ped.contaReceber?.parcelas || []).find((p) => p.numeroParcela === nParc) || null;
        const ident = {
            venda: Number(l.checkNum),
            parcela: l.refNum || null,
            cliente: ped.cliente?.NomeFantasia || ped.cliente?.Nome || 'Cliente',
            statusCA: l.memo || null,
            parcelaStatus: parcela?.status || null,
            pagamentoId: null, valorBaixa: null, tarifa: false, fecha: false, motivo: null
        };
        if (!parcela) {
            ident.motivo = 'parcela não encontrada no app';
        } else {
            const pg = parcela.pagamentos.find((x) => x.contaFinanceiraCaId === l.contaFinanceiraCaId && !usados.has(x.id));
            if (!pg) {
                ident.motivo = parcela.status === 'PAGO'
                    ? 'baixa paga mas sem registro nesta conta (aguarde o backfill) ou já conciliada'
                    : 'parcela em aberto no app';
            } else {
                ident.pagamentoId = pg.id;
                ident.valorBaixa = round2(num(pg.valorRecebido));
                if (valorBate(ident.valorBaixa, num(l.valor))) {
                    ident.fecha = true;
                } else if (valorBate(ident.valorBaixa, round2(num(l.valor) + TARIFA_BOLETO_CA))) {
                    ident.fecha = true;
                    ident.tarifa = true;
                } else {
                    ident.motivo = `valor não bate (baixa R$ ${ident.valorBaixa.toFixed(2)} × crédito R$ ${num(l.valor).toFixed(2)})`;
                }
            }
        }
        mapa.set(l.id, ident);
    }
    return mapa;
}

/**
 * A baixa (pela parcela dela) pertence à cobrança Asaas? Função PURA.
 * Pertence = parcela da baixa é a parcela da cobrança OU está na conta a receber do pedido
 * da cobrança. `parcelasDoPedido` aceita Array (ids das parcelas da conta do pedido) ou um
 * pedidoId string (quando só se conhece o pedido da baixa, como nas sugestões da tela).
 */
function baixaPertenceACobranca(parcelaIdDaBaixa, cob, parcelasDoPedido = []) {
    if (!parcelaIdDaBaixa || !cob) return false;
    if (cob.parcelaId && cob.parcelaId === parcelaIdDaBaixa) return true;
    if (!cob.pedidoId) return false;
    if (typeof parcelasDoPedido === 'string') return parcelasDoPedido === cob.pedidoId;
    return (parcelasDoPedido || []).includes(parcelaIdDaBaixa);
}

/** Cobranças Asaas (por pay_) dos créditos PENDENTES da lista que têm destino (parcela ou pedido). */
async function _cobrancasDosCreditosPendentes(linhas) {
    const pays = [...new Set(linhas
        .filter((l) => l.status === 'PENDENTE' && l.tipo === 'CREDITO' && /^pay_/.test(String(l.refNum || '')))
        .map((l) => l.refNum))];
    if (pays.length === 0) return new Map();
    try {
        const cobs = await prisma.cobrancaAsaas.findMany({
            where: { asaasPaymentId: { in: pays } },
            select: { asaasPaymentId: true, parcelaId: true, pedidoId: true }
        });
        return new Map(cobs.filter((c) => c.parcelaId || c.pedidoId).map((c) => [c.asaasPaymentId, c]));
    } catch (e) {
        console.error('[Conciliação] cobranças dos créditos pendentes (sugestões sem filtro):', e.message);
        return new Map();
    }
}

async function listar({ contaFinanceiraCaId, de, ate, status }) {
    const where = {
        contaFinanceiraCaId,
        data: { gte: dataSP(de), lte: dataSP(ate) },
        ...(status && status !== 'todos' ? { status } : {})
    };
    const linhas = await prisma.extratoLancamento.findMany({ where, orderBy: [{ data: 'desc' }, { valor: 'desc' }] });

    const [pools, usados, pistas, cobrancaPorPay] = await Promise.all([
        carregarPools(contaFinanceiraCaId, de, ate),
        idsUsados(contaFinanceiraCaId),
        pistasDeDebito(linhas.filter((l) => l.status === 'PENDENTE' && l.tipo === 'DEBITO')),
        _cobrancasDosCreditosPendentes(linhas)
    ]);
    const labelPorId = new Map([...pools.entradas, ...pools.saidas].map((p) => [p.id, p.label]));

    // Lançamentos conciliados via GRUPO (sem link 1↔1): montar o rótulo com as baixas do grupo
    const idsSemLink = linhas.filter((l) => l.status === 'CONCILIADO' && !l.pagamentoParcelaId && !l.pagamentoParcelaPagarId).map((l) => l.id);
    const grupoDoLancamento = new Map(); // lancamentoId → { qtd, labels }
    if (idsSemLink.length > 0) {
        const itensLanc = await prisma.conciliacaoGrupoItem.findMany({
            where: { extratoLancamentoId: { in: idsSemLink } },
            select: { grupoId: true, extratoLancamentoId: true }
        });
        const grupoIds = [...new Set(itensLanc.map((i) => i.grupoId))];
        const [itensTodos, gruposInfo] = grupoIds.length > 0
            ? await Promise.all([
                prisma.conciliacaoGrupoItem.findMany({ where: { grupoId: { in: grupoIds } } }),
                prisma.conciliacaoGrupo.findMany({
                    where: { id: { in: grupoIds } },
                    select: { id: true, diferenca: true, motivoDiferenca: true }
                })
            ])
            : [[], []];
        const infoPorGrupo = new Map(gruposInfo.map((g) => [g.id, g]));
        const baixasPorGrupo = new Map();
        for (const it of itensTodos) {
            const pagId = it.pagamentoParcelaId || it.pagamentoParcelaPagarId;
            if (!pagId) continue;
            if (!baixasPorGrupo.has(it.grupoId)) baixasPorGrupo.set(it.grupoId, []);
            baixasPorGrupo.get(it.grupoId).push(labelPorId.get(pagId) || 'Baixa do app');
        }
        for (const it of itensLanc) {
            const labels = baixasPorGrupo.get(it.grupoId) || [];
            const info = infoPorGrupo.get(it.grupoId);
            grupoDoLancamento.set(it.extratoLancamentoId, {
                qtd: labels.length,
                labels,
                diferenca: num(info?.diferenca),
                motivoDiferenca: info?.motivoDiferenca || null
            });
        }
    }

    // Linhas conciliadas por rodadas "vários títulos" (PARCIAL, ou CONCILIADO fechado por rodadas):
    // os grupos apontam para a linha por extratoParcialId (a linha não tem item no grupo).
    const idsParciais = linhas
        .filter((l) => l.tipo === 'DEBITO' && (l.status === 'PARCIAL' || (l.status === 'CONCILIADO' && !l.pagamentoParcelaId && !l.pagamentoParcelaPagarId)))
        .map((l) => l.id);
    const parcialDaLinha = new Map(); // lancamentoId → { qtd, labels }
    if (idsParciais.length > 0) {
        const gruposParciais = await prisma.conciliacaoGrupo.findMany({
            where: { extratoParcialId: { in: idsParciais } },
            select: { extratoParcialId: true, itens: { select: { pagamentoParcelaPagarId: true } } }
        });
        for (const g of gruposParciais) {
            const atual = parcialDaLinha.get(g.extratoParcialId) || { qtd: 0, labels: [] };
            for (const it of g.itens) {
                if (!it.pagamentoParcelaPagarId) continue;
                atual.qtd++;
                atual.labels.push(labelPorId.get(it.pagamentoParcelaPagarId) || 'Baixa do app');
            }
            parcialDaLinha.set(g.extratoParcialId, atual);
        }
    }

    // Identificação determinística (Venda NNNN do PDF do CA = pedido NNNN)
    const identMapa = await _identificarPendentes(linhas, usados);

    // Transferências entre contas (status TRANSFERENCIA): de/para qual conta foi
    const idsTransf = linhas.filter((l) => l.status === 'TRANSFERENCIA').map((l) => l.id);
    const [transfs, contasNomes] = idsTransf.length > 0
        ? await Promise.all([
            prisma.transferenciaConta.findMany({
                where: { extratoLancamentoId: { in: idsTransf } },
                select: { extratoLancamentoId: true, contaOrigemId: true, contaDestinoId: true }
            }),
            prisma.contaFinanceira.findMany({ select: { id: true, nomeBanco: true } })
        ])
        : [[], []];
    const transferenciaPorLancamento = new Map(transfs.map((t) => [t.extratoLancamentoId, t]));
    const nomeContaPorId = new Map(contasNomes.map((c) => [c.id, c.nomeBanco]));

    const lancamentos = linhas.map((l) => {
        const base = {
            id: l.id,
            data: ymd(l.data),
            valor: num(l.valor),
            tipo: l.tipo,
            descricao: l.descricao,
            status: l.status,
            obs: l.obs,
            conciliadoAuto: l.conciliadoAuto,
            // Link do comprovante do Asaas (PIX/pagamento) — null quando ainda não buscado/indisponível
            comprovanteUrl: l.comprovanteUrl || null,
            // Rodadas "vários títulos": quanto já foi conciliado e quanto falta (0 em PENDENTE/outros)
            valorConciliado: num(l.valorConciliado),
            falta: l.status === 'PARCIAL' ? Math.max(0, round2(num(l.valor) - num(l.valorConciliado))) : 0,
            qtdTitulos: parcialDaLinha.get(l.id)?.qtd || 0,
            // Detalhes crus do banco (o que existir): beneficiário, nº do documento, tipo.
            // O MEMO só repete a descrição quando não há mais nada — some da tela nesse caso.
            detalhes: {
                nome: l.nome || l.payee || null,
                documento: l.checkNum || l.refNum || null,
                trnType: l.trnType || null,
                memo: l.memo && l.memo !== l.descricao ? l.memo : null
            }
        };
        if (l.status === 'PARCIAL') {
            const par = parcialDaLinha.get(l.id);
            return {
                ...base,
                conciliadoCom: `Vários títulos: ${par?.qtd || 0} baixa(s)`,
                grupoBaixas: par?.labels || []
            };
        }
        if (l.status === 'CONCILIADO') {
            const pagId = l.pagamentoParcelaId || l.pagamentoParcelaPagarId;
            if (pagId) return { ...base, conciliadoCom: labelPorId.get(pagId) || 'Baixa do app' };
            const parc = parcialDaLinha.get(l.id);
            if (parc) {
                return { ...base, conciliadoCom: `Vários títulos: ${parc.qtd} baixa(s)`, grupoBaixas: parc.labels, grupoDiferenca: 0, grupoMotivoDiferenca: null };
            }
            const grupo = grupoDoLancamento.get(l.id);
            return {
                ...base,
                conciliadoCom: grupo ? `Grupo: ${grupo.qtd} baixa(s)` : 'Grupo',
                grupoBaixas: grupo?.labels || [],
                grupoDiferenca: grupo?.diferenca || 0,
                grupoMotivoDiferenca: grupo?.motivoDiferenca || null
            };
        }
        if (l.status === 'TRANSFERENCIA') {
            const t = transferenciaPorLancamento.get(l.id);
            const outraId = t ? (l.tipo === 'CREDITO' ? t.contaOrigemId : t.contaDestinoId) : null;
            const outraNome = outraId ? (nomeContaPorId.get(outraId) || 'outra conta') : 'conta fora do sistema';
            return { ...base, transferencia: { outraConta: outraNome, sentido: l.tipo === 'CREDITO' ? 'veio de' : 'foi para' } };
        }
        if (l.status === 'PENDENTE') {
            const p = pistas.get(l.id) || null;
            // Sugestões: baixas já registradas (valor ±0,01, data ±3d) E boletos em aberto
            // com valor E vencimento EXATOS (regra do usuário: só o que bate dos dois lados
            // vira sugestão; o resto ele escolhe na busca). Conciliar num item ABERTO dá a
            // baixa na hora, com a data e o banco do extrato.
            const cobReservada = l.tipo === 'CREDITO' ? cobrancaPorPay.get(String(l.refNum || '')) : null;
            const sugBaixas = candidatosPara({ data: ymd(l.data), valor: num(l.valor), tipo: l.tipo }, pools, usados)
                // crédito de cobrança Asaas conhecida: só sugere baixa da PRÓPRIA cobrança
                .filter((s) => !cobReservada || baixaPertenceACobranca(s.detalhe?.parcelaId, cobReservada, s.detalhe?.pedidoId))
                .map((s) => ({ ...s, origem: 'BAIXA' }));
            const sugAbertas = (p?.abertasExatas || []).map((a) => ({
                id: a.id,
                origem: 'ABERTO',
                valor: a.saldo,
                data: a.vencimento,
                label: `${a.fornecedor || a.descricao || 'Despesa'} — boleto em aberto`,
                detalhe: {
                    nome: a.fornecedor || a.descricao,
                    descricao: a.descricao,
                    numeroNota: a.numeroNota,
                    parcela: a.numeroParcela,
                    vencimento: a.vencimento,
                    valorParcela: a.valorParcela,
                    vaiAoCA: a.vaiAoCA
                }
            }));
            return {
                ...base,
                sugestoes: [...sugBaixas, ...sugAbertas],
                // Identificado com CERTEZA (Venda NNNN = pedido NNNN) — não é palpite
                identificado: identMapa.get(l.id) || null,
                // "De quem é?" — CNPJ no texto e/ou contas a pagar em aberto com o mesmo valor
                pistas: p
            };
        }
        return base;
    });

    // Lado do app: baixas da conta no período que NÃO estão vinculadas a nenhum extrato
    const dentro = (p) => p.data >= de && p.data <= ate;
    const soNoApp = {
        entradas: pools.entradas.filter((p) => dentro(p) && !usados.has(p.id)),
        saidas: pools.saidas.filter((p) => dentro(p) && !usados.has(p.id))
    };

    const soma = (arr, f) => round2(arr.filter(f).reduce((s, l) => s + l.valor, 0));
    const conta = (f) => lancamentos.filter(f).length;
    const resumo = {
        total: lancamentos.length,
        pendentes: conta((l) => l.status === 'PENDENTE'),
        conciliados: conta((l) => l.status === 'CONCILIADO'),
        ignorados: conta((l) => l.status === 'IGNORADO'),
        parciais: conta((l) => l.status === 'PARCIAL'),
        valorParcialFalta: round2(lancamentos.filter((l) => l.status === 'PARCIAL').reduce((s, l) => s + l.falta, 0)),
        transferencias: conta((l) => l.status === 'TRANSFERENCIA'),
        valorPendente: soma(lancamentos, (l) => l.status === 'PENDENTE'),
        valorConciliado: soma(lancamentos, (l) => l.status === 'CONCILIADO'),
        soNoApp: { entradas: soNoApp.entradas.length, saidas: soNoApp.saidas.length }
    };

    return { de, ate, resumo, lancamentos, soNoApp };
}

// ─────────────────────────────────────────────────────────────
// Ações
// ─────────────────────────────────────────────────────────────

/**
 * Fornecedor "Conta Azul" + categoria "Tarifas de Boletos" para a despesa da tarifa.
 * Resolvidos FORA da transação (categoria consulta a API do CA; regra do projeto:
 * nada de rede dentro de $transaction). Cache de 1h.
 */
let _refTarifaCache = { em: 0, fornecedorId: null, categoria: null };
async function _referenciasTarifaCA() {
    if (_refTarifaCache.fornecedorId && Date.now() - _refTarifaCache.em < 3600000) return _refTarifaCache;
    let fornecedor = await prisma.fornecedor.findFirst({
        where: { OR: [{ razaoSocial: { contains: 'conta azul', mode: 'insensitive' } }, { razaoSocial: 'Tarifas bancárias' }] }, // 'conta azul' = fornecedor antigo já existente
        orderBy: { criadoEm: 'asc' },
        select: { id: true }
    });
    if (!fornecedor) {
        fornecedor = await prisma.fornecedor.create({
            data: { razaoSocial: 'Tarifas bancárias', ativo: true, origem: 'APP', statusEnvioCA: 'NAO_ENVIAR' },
            select: { id: true }
        });
    }
    // Categoria da tarifa: procura na tabela LOCAL (categorias_despesa) — não depende do CA.
    // O id devolvido aqui é o id LOCAL (vai para categoriaDespesaId, nunca para categoriaCaId).
    let categoria = null;
    try {
        const cats = await prisma.categoriaDespesa.findMany({ select: { id: true, nome: true } });
        categoria = cats.find((c) => /tarifas?\s+de\s+boletos?/i.test(c.nome || '')) ||
            cats.find((c) => /tarifa/i.test(c.nome || '')) || null;
    } catch (_) { /* sem categoria — a despesa usa o nome padrão e cria a linha na hora */ }
    _refTarifaCache = { em: Date.now(), fornecedorId: fornecedor.id, categoria };
    return _refTarifaCache;
}

/**
 * Vincula um CRÉDITO a uma baixa que difere exatamente pela tarifa do boleto CA:
 * vira um GRUPO com a diferença registrada como "Tarifa/taxa do banco" E gera a
 * DESPESA da tarifa (R$ 1,50, fornecedor Conta Azul, categoria Tarifas de Boletos),
 * já paga na conta do extrato — assim a DRE registra o custo e o saldo por conta
 * fecha com o crédito líquido. A despesa fica SÓ NO APP (NAO_ENVIAR): no CA o
 * crédito já entra líquido, empurrar a tarifa para lá subtrairia duas vezes.
 * Desfazer a conciliação cancela a despesa junto (vínculo [tarifa-grupo:id] na observação).
 */
async function _vincularComTarifaCA(lanc, pagamentoId, valorBaixa, userId, auto) {
    const refs = await _referenciasTarifaCA(); // fora da transação (pode bater na API do CA)
    await prisma.$transaction(async (tx) => {
        const grupo = await tx.conciliacaoGrupo.create({
            data: {
                contaFinanceiraCaId: lanc.contaFinanceiraCaId,
                tipo: 'CREDITO',
                valor: round2(num(lanc.valor)),
                valorBaixas: round2(num(valorBaixa)),
                diferenca: round2(num(lanc.valor) - num(valorBaixa)), // negativa: entrou menos que a baixa
                motivoDiferenca: `Tarifa/taxa do banco — boleto (R$ ${TARIFA_BOLETO_CA.toFixed(2)})`,
                criadoPorId: userId || null
            }
        });
        await tx.conciliacaoGrupoItem.createMany({
            data: [
                { grupoId: grupo.id, extratoLancamentoId: lanc.id },
                { grupoId: grupo.id, pagamentoParcelaId: pagamentoId }
            ]
        });
        const r = await tx.extratoLancamento.updateMany({
            where: { id: lanc.id, status: 'PENDENTE' },
            data: { status: 'CONCILIADO', conciliadoAuto: !!auto, conciliadoPorId: userId || null, conciliadoEm: new Date() }
        });
        if (r.count === 0) throw erro('O lançamento deixou de estar pendente — recarregue a tela.');

        // Despesa da tarifa, já paga na conta do extrato (só no app)
        await _criarDespesaTarifaTx(tx, lanc, TARIFA_BOLETO_CA, grupo.id, userId, refs);
    }, { timeout: 20000, maxWait: 10000 });
}

/** Cria a despesa da tarifa do boleto CA dentro de uma transação já aberta. */
async function _criarDespesaTarifaTx(tx, lanc, valorTarifa, grupoId, userId, refs) {
    const conta = await tx.contaPagar.create({
        data: {
            fornecedorId: refs.fornecedorId,
            descricao: `Tarifa de boleto — ${String(lanc.descricao || 'recebimento').slice(0, 180)}`,
            categoria: refs.categoria?.nome || 'Tarifas de Boletos',
            categoriaCaId: null, // refs.categoria agora é da tabela local — id local não entra aqui
            categoriaDespesaId: refs.categoria?.id || await categoriaDespesaService.idPorNome('Tarifas de Boletos', tx),
            origem: 'MANUAL',
            valorTotal: valorTarifa,
            status: 'ABERTO',
            competencia: lanc.data,
            dataEmissao: lanc.data,
            statusEnvioCA: 'NAO_ENVIAR', // no CA o crédito já entra líquido — não duplicar lá
            contaFinanceiraCaId: lanc.contaFinanceiraCaId,
            criadoPorId: userId || null,
            observacoes: `Gerada na conciliação bancária (tarifa descontada do crédito). [tarifa-grupo:${grupoId}]`,
            parcelas: { create: [{ numeroParcela: 1, valor: valorTarifa, dataVencimento: lanc.data }] }
        },
        include: { parcelas: true }
    });
    await tx.pagamentoParcelaPagar.create({
        data: {
            parcelaPagarId: conta.parcelas[0].id,
            valorPago: valorTarifa,
            dataPagamento: lanc.data,
            formaPagamento: 'OUTRO',
            contaFinanceiraCaId: lanc.contaFinanceiraCaId,
            statusEnvioCA: 'NAO_ENVIAR',
            origem: 'MANUAL',
            observacao: 'Tarifa do boleto (descontada do crédito no extrato).',
            registradoPorId: userId || null
        }
    });
    await contasPagarCaSyncService.recalcularParcelaEConta(tx, conta.parcelas[0].id);
}

/**
 * Rede de conversão: pedido ESPECIAL cuja baixa acabou de ser amarrada a um crédito do extrato
 * vira pedido normal (entra na fila de NF-e; a NF-e NÃO sai sozinha). NUNCA lança — a conciliação
 * já foi efetivada. Devolve só os convertidos.
 */
async function converterEspeciaisDasBaixas(pagamentoIds, userId = null) {
    try {
        return await require('./pedidoConversaoService').converterEspeciaisDasBaixas(pagamentoIds, { userId });
    } catch (e) {
        console.error('[Conciliação] conversão de especiais (conciliação já efetivada):', e.message);
        return [];
    }
}

/**
 * Conciliação DETERMINÍSTICA dos créditos do extrato Asaas: o refNum do lançamento
 * guarda o pay_... da cobrança, que aponta exatamente a parcela (boleto) ou o
 * pedido (PIX) no app — sem depender de data e valor baterem. Resolve os três
 * casos que o matching por valor não fecha:
 *   - boleto pago com JUROS/MULTA (crédito maior que a baixa) → grupo com o motivo;
 *   - crédito que caiu >3 dias depois da baixa (fim de semana na compensação);
 *   - dois boletos de mesmo valor no mesmo dia (ambiguidade some: cada pay_ é único).
 * Conservador: só fecha quando a cobrança leva a EXATAMENTE UMA baixa livre na
 * conta, e diferença só é aceita como juros até 10% do crédito (mín. R$ 5) —
 * acima disso, ou crédito MENOR que a baixa, fica para análise manual.
 * Devolve { conciliados, ids, reservados }:
 *   ids        = lançamentos fechados aqui;
 *   reservados = créditos cuja cobrança JÁ É CONHECIDA e tem destino (parcela ou pedido),
 *                fechados ou não. O casamento por valor ±0,01 NÃO pode mexer neles: o
 *                dinheiro é daquela cobrança, e a baixa dela pode só não ter nascido
 *                ainda (PIX de entrega: a baixa do pedido só existe depois do Caixa).
 *                Caso real 23/10: crédito do PIX do Jerry (234,45) caiu na baixa do
 *                boleto do Auto Posto (234,44) por 1 centavo e trocou os dois vínculos.
 */
async function _conciliarPorRefAsaas(pendentes, contaFinanceiraCaId, usados, userId) {
    const feitos = new Set();
    const reservados = new Set();
    const creditos = pendentes.filter((l) => l.tipo === 'CREDITO' && /^pay_/.test(String(l.refNum || '')));
    if (creditos.length === 0) return { conciliados: 0, ids: feitos, reservados };

    const cobrancas = await prisma.cobrancaAsaas.findMany({
        where: { asaasPaymentId: { in: creditos.map((l) => l.refNum) } },
        select: { asaasPaymentId: true, parcelaId: true, pedidoId: true }
    });
    const porPay = new Map(cobrancas.map((c) => [c.asaasPaymentId, c]));
    // PIX de pedido (sem parcela vinculada): as parcelas vêm da conta a receber do pedido
    const pedidosIds = [...new Set(cobrancas.filter((c) => !c.parcelaId && c.pedidoId).map((c) => c.pedidoId))];
    const contasPed = pedidosIds.length > 0
        ? await prisma.contaReceber.findMany({
            where: { pedidoId: { in: pedidosIds } },
            select: { pedidoId: true, parcelas: { select: { id: true } } }
        })
        : [];
    const parcelasPorPedido = new Map(contasPed.map((c) => [c.pedidoId, c.parcelas.map((p) => p.id)]));

    let conciliados = 0;
    const baixasConciliadas = [];
    for (const l of creditos) {
        const cob = porPay.get(l.refNum);
        if (!cob) continue;
        // Cobrança conhecida COM destino: reserva o crédito ANTES de qualquer `continue`
        // (sem baixa livre, 2+ livres, dif negativa, juros acima do teto…). Sem destino
        // (parcelaId e pedidoId nulos) não reserva — segue casando por valor como antes.
        if (cob.parcelaId || cob.pedidoId) reservados.add(l.id);
        const parcelaIds = cob.parcelaId ? [cob.parcelaId] : (parcelasPorPedido.get(cob.pedidoId) || []);
        if (parcelaIds.length === 0) continue;

        const baixas = await prisma.pagamentoParcela.findMany({
            where: { estornado: false, contaFinanceiraCaId, parcelaId: { in: parcelaIds } },
            select: { id: true, valorRecebido: true }
        });
        const livres = baixas.filter((b) => !usados.has(b.id));
        if (livres.length !== 1) continue; // nada ou mais de uma baixa livre — deixa para o matching/manual

        const baixa = livres[0];
        const dif = round2(num(l.valor) - num(baixa.valorRecebido));
        const tetoJuros = Math.max(5, round2(num(l.valor) * 0.10));
        try {
            if (Math.abs(dif) <= 0.01) {
                const r = await prisma.extratoLancamento.updateMany({
                    where: { id: l.id, status: 'PENDENTE' }, // guarda contra corrida/duplo clique
                    data: {
                        status: 'CONCILIADO', conciliadoAuto: true, conciliadoPorId: userId || null,
                        conciliadoEm: new Date(), pagamentoParcelaId: baixa.id
                    }
                });
                if (r.count > 0) { usados.add(baixa.id); feitos.add(l.id); conciliados++; baixasConciliadas.push(baixa.id); }
            } else if (dif > 0.01 && dif <= tetoJuros) {
                // Crédito MAIOR que a baixa: juros/multa do atraso. A baixa do app fica
                // como está (nominal); a diferença entra registrada no grupo — mesmo
                // formato do "Juros/multa recebidos" da conciliação manual.
                await prisma.$transaction(async (tx) => {
                    const grupo = await tx.conciliacaoGrupo.create({
                        data: {
                            contaFinanceiraCaId,
                            tipo: 'CREDITO',
                            valor: round2(num(l.valor)),
                            valorBaixas: round2(num(baixa.valorRecebido)),
                            diferenca: dif,
                            motivoDiferenca: `Juros/multa recebidos R$ ${dif.toFixed(2)} — cobrança Asaas paga em atraso`,
                            criadoPorId: userId || null
                        }
                    });
                    await tx.conciliacaoGrupoItem.createMany({
                        data: [
                            { grupoId: grupo.id, extratoLancamentoId: l.id },
                            { grupoId: grupo.id, pagamentoParcelaId: baixa.id }
                        ]
                    });
                    const r = await tx.extratoLancamento.updateMany({
                        where: { id: l.id, status: 'PENDENTE' },
                        data: { status: 'CONCILIADO', conciliadoAuto: true, conciliadoPorId: userId || null, conciliadoEm: new Date() }
                    });
                    if (r.count === 0) throw erro('O lançamento deixou de estar pendente.');
                }, { timeout: 20000, maxWait: 10000 });
                usados.add(baixa.id); feitos.add(l.id); conciliados++; baixasConciliadas.push(baixa.id);
            }
            // dif negativa (crédito MENOR que a baixa) ou juros acima do teto: análise manual.
        } catch (_) { /* corrida/duplo clique — segue para o próximo */ }
    }
    if (baixasConciliadas.length > 0) await converterEspeciaisDasBaixas(baixasConciliadas, userId);
    return { conciliados, ids: feitos, reservados };
}

/** Concilia sozinho os PENDENTES com exatamente 1 candidato (exato ou tarifa do boleto CA). */
async function conciliarAutomatico({ contaFinanceiraCaId, de, ate, userId }) {
    const pendentes = await prisma.extratoLancamento.findMany({
        where: { contaFinanceiraCaId, status: 'PENDENTE', data: { gte: dataSP(de), lte: dataSP(ate) } }
    });
    if (pendentes.length === 0) return { conciliados: 0, restantes: 0 };

    const [pools, usados] = await Promise.all([carregarPools(contaFinanceiraCaId, de, ate), idsUsados(contaFinanceiraCaId)]);

    // 1º passo: fechamento determinístico pelo pay_ do Asaas (independe de data/valor)
    const porRef = await _conciliarPorRefAsaas(pendentes, contaFinanceiraCaId, usados, userId);

    let conciliados = porRef.conciliados;
    const baixasAuto = [];
    for (const l of pendentes) {
        if (porRef.ids.has(l.id)) continue;
        // Crédito de cobrança Asaas conhecida: só fecha pelo pay_ exato (próxima rodada,
        // quando a baixa do pedido existir) — nunca pela baixa de OUTRO título por valor.
        if (porRef.reservados.has(l.id)) continue;
        const cands = candidatosPara({ data: ymd(l.data), valor: num(l.valor), tipo: l.tipo }, pools, usados);
        if (cands.length !== 1) continue;
        const alvo = cands[0];
        if (alvo.tarifa) {
            // Boleto CA com tarifa: fecha como grupo com o motivo registrado
            try {
                await _vincularComTarifaCA(l, alvo.id, alvo.valor, userId, true);
                usados.add(alvo.id); conciliados++;
                if (l.tipo === 'CREDITO') baixasAuto.push(alvo.id);
            } catch (_) { /* corrida/duplo clique — segue para o próximo */ }
            continue;
        }
        const r = await prisma.extratoLancamento.updateMany({
            where: { id: l.id, status: 'PENDENTE' }, // guarda contra corrida/duplo clique
            data: {
                status: 'CONCILIADO',
                conciliadoAuto: true,
                conciliadoPorId: userId || null,
                conciliadoEm: new Date(),
                ...(l.tipo === 'CREDITO' ? { pagamentoParcelaId: alvo.id } : { pagamentoParcelaPagarId: alvo.id })
            }
        });
        if (r.count > 0) { usados.add(alvo.id); conciliados++; if (l.tipo === 'CREDITO') baixasAuto.push(alvo.id); }
    }
    if (baixasAuto.length > 0) await converterEspeciaisDasBaixas(baixasAuto, userId);
    return { conciliados, restantes: pendentes.length - conciliados };
}

// ─────────────────────────────────────────────────────────────
// Vínculos CRUZADOS (crédito Asaas ligado à baixa de OUTRO título) — corretor + diagnóstico
// Caso real 23/10: PIX de entrega do Jerry (pedido 3818, 234,45) e boleto do Auto Posto
// (pedido 3641, 234,44) trocaram de baixa por 1 centavo. Prevenção: `reservados` em
// _conciliarPorRefAsaas. Aqui: achar (diag) e consertar (troca) o que já está gravado.
// ─────────────────────────────────────────────────────────────

/** Cobranças Asaas por pay_ (com pedido/cliente p/ mostrar na tela) + parcelas da conta de cada pedido. */
async function _cobrancasEParcelas(pays) {
    const cobs = pays.length === 0 ? [] : await prisma.cobrancaAsaas.findMany({
        where: { asaasPaymentId: { in: pays } },
        select: {
            asaasPaymentId: true, parcelaId: true, pedidoId: true,
            pedido: { select: { numero: true } },
            cliente: { select: { Nome: true, NomeFantasia: true } },
            parcela: { select: { contaReceber: { select: { pedidoId: true, pedido: { select: { numero: true } } } } } }
        }
    });
    const pedidosIds = [...new Set(cobs.map((c) => c.pedidoId || c.parcela?.contaReceber?.pedidoId).filter(Boolean))];
    const contas = pedidosIds.length === 0 ? [] : await prisma.contaReceber.findMany({
        where: { pedidoId: { in: pedidosIds } },
        select: { pedidoId: true, parcelas: { select: { id: true } } }
    });
    return {
        porPay: new Map(cobs.map((c) => [c.asaasPaymentId, c])),
        parcelasPorPedido: new Map(contas.map((c) => [c.pedidoId, c.parcelas.map((p) => p.id)]))
    };
}

/** Baixas (PagamentoParcela) com pedido/cliente, por id. */
async function _baixasComPedido(ids) {
    const lista = ids.length === 0 ? [] : await prisma.pagamentoParcela.findMany({
        where: { id: { in: ids } },
        select: {
            id: true, parcelaId: true, valorRecebido: true, estornado: true, contaFinanceiraCaId: true,
            parcela: {
                select: {
                    contaReceber: {
                        select: {
                            pedidoId: true,
                            pedido: { select: { numero: true } },
                            cliente: { select: { Nome: true, NomeFantasia: true } }
                        }
                    }
                }
            }
        }
    });
    return new Map(lista.map((b) => [b.id, b]));
}

/** Parcelas que a cobrança "possui": a própria + as da conta do pedido. */
function _parcelasDaCobranca(cob, parcelasPorPedido) {
    if (!cob) return [];
    const pedidoId = cob.pedidoId || cob.parcela?.contaReceber?.pedidoId || null;
    return [...new Set([cob.parcelaId, ...(pedidoId ? (parcelasPorPedido.get(pedidoId) || []) : [])].filter(Boolean))];
}

/** O pedido "cobrado" por uma cobrança (para exibir). */
function _descCobranca(cob) {
    if (!cob) return null;
    return {
        pedido: cob.pedido?.numero ?? cob.parcela?.contaReceber?.pedido?.numero ?? null,
        cliente: cob.cliente?.NomeFantasia || cob.cliente?.Nome || null
    };
}
function _descBaixa(b) {
    if (!b) return null;
    const cr = b.parcela?.contaReceber;
    return {
        baixa: b.id,
        valorBaixa: round2(b.valorRecebido),
        pedido: cr?.pedido?.numero ?? null,
        cliente: cr?.cliente?.NomeFantasia || cr?.cliente?.Nome || null
    };
}

/**
 * Corretor de dados: TROCA os vínculos de 2 créditos do extrato que ficaram cada um na baixa
 * do outro (cruzados). Mexe SÓ em extrato_lancamentos.pagamentoParcelaId — não toca baixas,
 * parcelas, contas, conciliadoAuto/conciliadoEm nem converte especiais.
 *
 * @param trocas  [{ lancamentoA, lancamentoB }] — IDs vêm do chamador (nunca fixos no código)
 * @param dryRun  padrão TRUE: só simula. Só grava com `dryRun === false` explícito.
 * Por par: { ok, jaCorrigido?, aplicado?, status, erro?, antes, depois }.
 * Recusa (sem gravar) qualquer par que não passe em TODAS as validações.
 */
async function trocarVinculosCruzados({ trocas, dryRun = true, user = null } = {}) {
    if (!Array.isArray(trocas) || trocas.length === 0) throw erro('Informe trocas: [{ "lancamentoA": "...", "lancamentoB": "..." }].');
    if (trocas.length > 20) throw erro('No máximo 20 trocas por chamada.');
    const simular = dryRun !== false;
    const resultados = [];
    for (const t of trocas) resultados.push(await _trocarUmPar(t || {}, simular, user));
    return {
        ok: resultados.every((r) => r.ok),
        dryRun: simular,
        gravadas: resultados.filter((r) => r.aplicado).length,
        resultados
    };
}

async function _trocarUmPar({ lancamentoA, lancamentoB }, simular, user) {
    const base = { lancamentoA: lancamentoA || null, lancamentoB: lancamentoB || null };
    const recusa = (status, msg, extra = {}) => ({ ...base, ok: false, status, erro: msg, ...extra });
    if (!lancamentoA || !lancamentoB || lancamentoA === lancamentoB) return recusa(400, 'Informe dois lançamentos diferentes (lancamentoA e lancamentoB).');

    const lancs = await prisma.extratoLancamento.findMany({
        where: { id: { in: [lancamentoA, lancamentoB] } },
        select: { id: true, tipo: true, status: true, valor: true, data: true, refNum: true, contaFinanceiraCaId: true, pagamentoParcelaId: true }
    });
    const A = lancs.find((l) => l.id === lancamentoA);
    const B = lancs.find((l) => l.id === lancamentoB);
    if (!A || !B) return recusa(404, `Lançamento não encontrado: ${!A ? lancamentoA : lancamentoB}.`);
    for (const [rot, l] of [['A', A], ['B', B]]) {
        if (l.tipo !== 'CREDITO') return recusa(422, `O lançamento ${rot} não é um crédito.`);
        if (l.status !== 'CONCILIADO') return recusa(422, `O lançamento ${rot} não está CONCILIADO (está ${l.status}).`);
        if (!l.pagamentoParcelaId) return recusa(422, `O lançamento ${rot} não tem vínculo direto com uma baixa (pagamentoParcelaId vazio).`);
        if (!/^pay_/.test(String(l.refNum || ''))) return recusa(422, `O lançamento ${rot} não tem referência de cobrança Asaas (pay_).`);
    }
    if (A.contaFinanceiraCaId !== B.contaFinanceiraCaId) return recusa(422, 'Os lançamentos são de contas financeiras diferentes.');

    const baixaIdA = A.pagamentoParcelaId;
    const baixaIdB = B.pagamentoParcelaId;
    if (baixaIdA === baixaIdB) return recusa(422, 'Os dois lançamentos apontam para a MESMA baixa — não é um cruzamento.');

    // Lançamento ou baixa dentro de um GRUPO (juros/vários títulos) não se troca por aqui.
    const emGrupo = await prisma.conciliacaoGrupoItem.findMany({
        where: { OR: [{ extratoLancamentoId: { in: [A.id, B.id] } }, { pagamentoParcelaId: { in: [baixaIdA, baixaIdB] } }] },
        select: { id: true }
    });
    if (emGrupo.length > 0) return recusa(422, 'Lançamento ou baixa faz parte de um grupo de conciliação (juros/vários títulos) — troca recusada.');

    const [baixas, { porPay, parcelasPorPedido }] = await Promise.all([
        _baixasComPedido([baixaIdA, baixaIdB]),
        _cobrancasEParcelas([A.refNum, B.refNum])
    ]);
    const bA = baixas.get(baixaIdA);
    const bB = baixas.get(baixaIdB);
    if (!bA || !bB) return recusa(422, 'Baixa vinculada não encontrada.');
    if (bA.estornado || bB.estornado) return recusa(422, 'Uma das baixas está estornada.');
    if (bA.contaFinanceiraCaId !== A.contaFinanceiraCaId || bB.contaFinanceiraCaId !== A.contaFinanceiraCaId) {
        return recusa(422, 'As baixas não estão na mesma conta financeira do extrato.');
    }
    const cobA = porPay.get(A.refNum);
    const cobB = porPay.get(B.refNum);
    if (!cobA || !cobB) return recusa(422, 'Cobrança Asaas (pay_) de um dos créditos não existe no app — não dá para provar o cruzamento.');

    const pA = _parcelasDaCobranca(cobA, parcelasPorPedido);
    const pB = _parcelasDaCobranca(cobB, parcelasPorPedido);
    const resumo = (l, b, cob) => ({ lancamento: l.id, valor: round2(l.valor), ..._descBaixa(b), cobrancaDe: _descCobranca(cob) });
    const antes = [resumo(A, bA, cobA), resumo(B, bB, cobB)];

    const a_naA = pA.includes(bA.parcelaId), a_naB = pB.includes(bA.parcelaId);
    const b_naA = pA.includes(bB.parcelaId), b_naB = pB.includes(bB.parcelaId);
    const valoresAntes = valorBate(A.valor, bA.valorRecebido) && valorBate(B.valor, bB.valorRecebido);

    // Já está certo: cada crédito na baixa da PRÓPRIA cobrança
    if (a_naA && b_naB) {
        return { ...base, ok: true, jaCorrigido: true, aplicado: false, status: 200, dryRun: simular, antes, depois: antes };
    }
    // Cruzamento: a baixa de A é da cobrança de B e a de B é da cobrança de A (e de mais nenhuma outra)
    const cruzado = a_naB && !a_naA && b_naA && !b_naB;
    if (!cruzado) {
        return recusa(409, 'Estado diferente do esperado: os vínculos não estão cruzados nem já corrigidos (baixa de A não é só da cobrança de B, ou baixa de B não é só da cobrança de A). Nada foi gravado.', { antes });
    }
    // Depois da troca A fica na baixa de B e vice-versa: os valores têm que fechar (±0,01) nos dois
    if (!valorBate(A.valor, bB.valorRecebido) || !valorBate(B.valor, bA.valorRecebido)) {
        return recusa(422, `Depois da troca os valores não fecham (A ${brl(A.valor)} × baixa ${brl(bB.valorRecebido)}; B ${brl(B.valor)} × baixa ${brl(bA.valorRecebido)}). Troca recusada.`, { antes });
    }
    const depois = [resumo(A, bB, cobA), resumo(B, bA, cobB)];
    const saida = { ...base, ok: true, jaCorrigido: false, status: 200, dryRun: simular, valoresAntesBatiam: valoresAntes, antes, depois };
    if (simular) return { ...saida, aplicado: false };

    try {
        await prisma.$transaction(async (tx) => {
            // Guardado: só troca se cada linha ainda estiver CONCILIADA e na baixa esperada
            const rA = await tx.extratoLancamento.updateMany({
                where: { id: A.id, status: 'CONCILIADO', pagamentoParcelaId: baixaIdA },
                data: { pagamentoParcelaId: baixaIdB }
            });
            if (rA.count !== 1) throw erro('O lançamento A mudou durante a troca — nada foi gravado.', 409);
            const rB = await tx.extratoLancamento.updateMany({
                where: { id: B.id, status: 'CONCILIADO', pagamentoParcelaId: baixaIdB },
                data: { pagamentoParcelaId: baixaIdA }
            });
            if (rB.count !== 1) throw erro('O lançamento B mudou durante a troca — nada foi gravado.', 409);
        }, { timeout: 20000, maxWait: 10000 });
    } catch (e) {
        return recusa(e.status || 500, e.message, { antes });
    }
    await _audit('TROCAR_VINCULOS_EXTRATO', 'ExtratoLancamento', A.id, {
        lancamentoA: A.id, lancamentoB: B.id,
        antes: { [A.id]: baixaIdA, [B.id]: baixaIdB },
        depois: { [A.id]: baixaIdB, [B.id]: baixaIdA },
        resumoAntes: antes, resumoDepois: depois
    }, user || { id: 'admin-exec', nome: 'admin-exec' });
    return { ...saida, aplicado: true };
}

/**
 * Diagnóstico (SOMENTE LEITURA): créditos CONCILIADOS do Asaas (pay_) cuja baixa ligada NÃO é
 * da própria cobrança. Cobre vínculo direto e itens de grupo. Baixa em OUTRA parcela do mesmo
 * pedido não é cruzada; grupo com juros é legítimo (só conta como cruzado se a baixa do grupo
 * estiver fora do conjunto esperado). Pares simétricos saem com `trocaSugerida`.
 */
async function diagnosticarVinculosCruzados({ contaFinanceiraCaId, de, ate, limite = 500 } = {}) {
    const hoje = ymd(new Date());
    const ateYmd = ate || hoje;
    const deYmd = de || somaDias(ateYmd, -60);
    const teto = Math.min(Math.max(parseInt(limite, 10) || 500, 1), 500);

    const lancs = await prisma.extratoLancamento.findMany({
        where: {
            contaFinanceiraCaId, tipo: 'CREDITO', status: 'CONCILIADO',
            refNum: { startsWith: 'pay_' },
            data: { gte: dataSP(deYmd), lte: dataSP(ateYmd) }
        },
        select: { id: true, data: true, valor: true, refNum: true, pagamentoParcelaId: true },
        orderBy: { data: 'desc' },
        take: teto
    });

    // Baixas ligadas: direto, ou pelos itens do grupo do lançamento
    const itensDosLancs = lancs.length === 0 ? [] : await prisma.conciliacaoGrupoItem.findMany({
        where: { extratoLancamentoId: { in: lancs.map((l) => l.id) } },
        select: { grupoId: true, extratoLancamentoId: true }
    });
    const grupoIds = [...new Set(itensDosLancs.map((i) => i.grupoId))];
    const itensDosGrupos = grupoIds.length === 0 ? [] : await prisma.conciliacaoGrupoItem.findMany({
        where: { grupoId: { in: grupoIds }, pagamentoParcelaId: { not: null } },
        select: { grupoId: true, pagamentoParcelaId: true }
    });
    const baixasDoGrupo = new Map();
    for (const it of itensDosGrupos) {
        if (!baixasDoGrupo.has(it.grupoId)) baixasDoGrupo.set(it.grupoId, []);
        baixasDoGrupo.get(it.grupoId).push(it.pagamentoParcelaId);
    }
    const grupoDoLanc = new Map(itensDosLancs.map((i) => [i.extratoLancamentoId, i.grupoId]));

    const ligadas = new Map(); // lancamentoId → { baixaIds, viaGrupo }
    for (const l of lancs) {
        if (l.pagamentoParcelaId) { ligadas.set(l.id, { baixaIds: [l.pagamentoParcelaId], viaGrupo: false }); continue; }
        const g = grupoDoLanc.get(l.id);
        const ids = g ? (baixasDoGrupo.get(g) || []) : [];
        if (ids.length > 0) ligadas.set(l.id, { baixaIds: ids, viaGrupo: true });
    }
    const candidatos = lancs.filter((l) => ligadas.has(l.id));
    const todasBaixas = [...new Set(candidatos.flatMap((l) => ligadas.get(l.id).baixaIds))];
    const [baixas, { porPay, parcelasPorPedido }] = await Promise.all([
        _baixasComPedido(todasBaixas),
        _cobrancasEParcelas([...new Set(candidatos.map((l) => l.refNum))])
    ]);

    let semCobrancaLocal = 0, semDestino = 0, ok = 0;
    const cruzados = [];
    for (const l of candidatos) {
        const cob = porPay.get(l.refNum);
        if (!cob) { semCobrancaLocal++; continue; }
        const esperadas = _parcelasDaCobranca(cob, parcelasPorPedido);
        // Cobrança conhecida SEM destino (sem parcela e sem pedido/conta com parcelas): não há como
        // dizer qual baixa seria a certa — mesma regra do _conciliarPorRefAsaas. Não é "cruzado".
        if (esperadas.length === 0) { semDestino++; continue; }
        const lig = ligadas.get(l.id);
        const bs = lig.baixaIds.map((id) => baixas.get(id)).filter(Boolean);
        const fora = bs.filter((b) => !esperadas.includes(b.parcelaId));
        if (fora.length === 0) { ok++; continue; }
        cruzados.push({
            lancamentoId: l.id,
            data: ymd(l.data),
            valor: round2(l.valor),
            refNum: l.refNum,
            viaGrupo: lig.viaGrupo,
            esperado: _descCobranca(cob),
            ligado: fora.map(_descBaixa),
            _parcelasLigadas: bs.map((b) => b.parcelaId),
            _esperadas: esperadas
        });
    }
    // Pares simétricos: a baixa ligada de A é da cobrança de B e a de B é da cobrança de A
    const sugestoes = new Set();
    for (const x of cruzados) {
        for (const y of cruzados) {
            if (x.lancamentoId >= y.lancamentoId) continue;
            if (x.viaGrupo || y.viaGrupo) continue;
            const xNaY = x._parcelasLigadas.some((p) => y._esperadas.includes(p));
            const yNaX = y._parcelasLigadas.some((p) => x._esperadas.includes(p));
            if (xNaY && yNaX) {
                x.trocaSugerida = { lancamentoA: x.lancamentoId, lancamentoB: y.lancamentoId };
                y.trocaSugerida = { lancamentoA: x.lancamentoId, lancamentoB: y.lancamentoId };
                sugestoes.add(`${x.lancamentoId}|${y.lancamentoId}`);
            }
        }
    }
    cruzados.forEach((c) => { delete c._parcelasLigadas; delete c._esperadas; });
    return {
        contaFinanceiraCaId,
        periodo: { de: deYmd, ate: ateYmd },
        limite: teto,
        analisados: candidatos.length,
        contadores: { semCobrancaLocal, semDestino, ok, cruzados: cruzados.length },
        paresSugeridos: sugestoes.size,
        cruzados
    };
}

/** Concilia UM lançamento com a baixa escolhida pelo usuário. */
async function conciliar({ lancamentoId, pagamentoParcelaId, pagamentoParcelaPagarId, userId }) {
    const l = await prisma.extratoLancamento.findUnique({ where: { id: lancamentoId } });
    if (!l) { const e = new Error('Lançamento do extrato não encontrado.'); e.status = 404; throw e; }
    if (l.status === 'PARCIAL') { const e = new Error('Este lançamento está conciliado em parte (vários títulos). Continue por "Conciliar vários" ou desfaça antes.'); e.status = 400; throw e; }
    if (l.status !== 'PENDENTE') { const e = new Error('Este lançamento já foi conciliado, ignorado ou transferido — recarregue a tela.'); e.status = 400; throw e; }

    const pagId = l.tipo === 'CREDITO' ? pagamentoParcelaId : pagamentoParcelaPagarId;
    if (!pagId) {
        const e = new Error(l.tipo === 'CREDITO' ? 'Escolha o recebimento do app (entrada).' : 'Escolha o pagamento do app (saída).');
        e.status = 400;
        throw e;
    }

    // O pagamento existe e ainda não está vinculado a outro lançamento?
    const [pagamento, emUso] = await Promise.all([
        l.tipo === 'CREDITO'
            ? prisma.pagamentoParcela.findUnique({ where: { id: pagId }, select: { id: true, estornado: true, valorRecebido: true } })
            : prisma.pagamentoParcelaPagar.findUnique({ where: { id: pagId }, select: { id: true, estornado: true } }),
        prisma.extratoLancamento.findFirst({
            where: {
                status: 'CONCILIADO',
                ...(l.tipo === 'CREDITO' ? { pagamentoParcelaId: pagId } : { pagamentoParcelaPagarId: pagId })
            },
            select: { id: true }
        })
    ]);
    if (!pagamento || pagamento.estornado) { const e = new Error('Baixa do app não encontrada (ou estornada).'); e.status = 400; throw e; }
    if (emUso) { const e = new Error('Essa baixa do app já está conciliada com outro lançamento do extrato.'); e.status = 400; throw e; }

    // Boleto CA: a baixa é R$ 1,50 maior que o crédito (tarifa descontada na conta).
    // Nesse caso o vínculo vira GRUPO com a tarifa registrada como motivo.
    if (l.tipo === 'CREDITO' &&
        !valorBate(num(pagamento.valorRecebido), num(l.valor)) &&
        valorBate(num(pagamento.valorRecebido), round2(num(l.valor) + TARIFA_BOLETO_CA))) {
        await _vincularComTarifaCA(l, pagId, num(pagamento.valorRecebido), userId, false);
        await converterEspeciaisDasBaixas([pagId], userId);
        return { message: `Conciliado! Tarifa de R$ ${TARIFA_BOLETO_CA.toFixed(2)} registrada e despesa da tarifa gerada (paga, só no app).` };
    }

    await prisma.extratoLancamento.update({
        where: { id: lancamentoId },
        data: {
            status: 'CONCILIADO',
            conciliadoAuto: false,
            conciliadoPorId: userId || null,
            conciliadoEm: new Date(),
            pagamentoParcelaId: l.tipo === 'CREDITO' ? pagId : null,
            pagamentoParcelaPagarId: l.tipo === 'CREDITO' ? null : pagId
        }
    });
    if (l.tipo === 'CREDITO') await converterEspeciaisDasBaixas([pagId], userId);
    return { message: 'Lançamento conciliado!' };
}

/**
 * Confirma DE UMA VEZ os pendentes IDENTIFICADOS que fecham (Venda NNNN = pedido
 * NNNN, valor exato ou exato+tarifa do boleto CA). Disparado pelo botão da tela —
 * nada roda sozinho. Os que não fecham ficam para análise, com o motivo.
 */
async function confirmarIdentificadas({ contaFinanceiraCaId, de, ate, userId }) {
    const linhas = await prisma.extratoLancamento.findMany({
        where: {
            contaFinanceiraCaId, status: 'PENDENTE', tipo: 'CREDITO',
            checkNum: { not: null },
            data: { gte: dataSP(de), lte: dataSP(ate) }
        }
    });
    const usados = await idsUsados(contaFinanceiraCaId);
    const mapa = await _identificarPendentes(linhas, usados);

    let confirmadas = 0, comTarifa = 0;
    const baixasConfirmadas = [];
    const naoFecham = [];
    for (const l of linhas) {
        const ident = mapa.get(l.id);
        if (!ident) continue;
        if (!ident.fecha) { naoFecham.push({ venda: ident.venda, motivo: ident.motivo }); continue; }
        if (ident.tarifa) {
            try {
                await _vincularComTarifaCA(l, ident.pagamentoId, ident.valorBaixa, userId, false);
                usados.add(ident.pagamentoId); confirmadas++; comTarifa++; baixasConfirmadas.push(ident.pagamentoId);
            } catch (_) { /* corrida — segue */ }
        } else {
            const r = await prisma.extratoLancamento.updateMany({
                where: { id: l.id, status: 'PENDENTE' },
                data: {
                    status: 'CONCILIADO', conciliadoAuto: false,
                    conciliadoPorId: userId || null, conciliadoEm: new Date(),
                    pagamentoParcelaId: ident.pagamentoId
                }
            });
            if (r.count > 0) { usados.add(ident.pagamentoId); confirmadas++; baixasConfirmadas.push(ident.pagamentoId); }
        }
    }
    if (baixasConfirmadas.length > 0) await converterEspeciaisDasBaixas(baixasConfirmadas, userId);
    const partes = [`${confirmadas} identificada(s) confirmada(s)`];
    if (comTarifa) partes.push(`${comTarifa} com tarifa de R$ ${TARIFA_BOLETO_CA.toFixed(2)} (despesas geradas)`);
    if (naoFecham.length) partes.push(`${naoFecham.length} identificada(s) ficaram para análise`);
    return { message: `${partes.join(' · ')}.`, confirmadas, comTarifa, naoFecham: naoFecham.slice(0, 20) };
}

// ─────────────────────────────────────────────────────────────
// Identificar DÉBITOS "sem nome" consultando o Conta Azul
// ─────────────────────────────────────────────────────────────

let _identDebitos = { rodando: false, progresso: null };

/**
 * Os débitos de boleto no extrato da Conta PJ vêm como "Pagamento de Boleto para
 * Nome não encontrado (Do…" — sem NADA para buscar. Mas no CA esses pagamentos já
 * estão conciliados com a despesa. Este job varre as parcelas de contas a pagar do
 * CA no período, lê as baixas feitas NESTA conta e casa cada débito por
 * (data do pagamento, valor total). No match, grava no lançamento: nome do
 * FORNECEDOR (nome), descrição da despesa (payee), nº da nota (refNum) e
 * memo 'Identificado' — aí a busca por fornecedor/nota funciona.
 * Ambíguo (dois candidatos no mesmo dia/valor) fica de fora, sem chute.
 * Roda em segundo plano (consulta o CA parcela a parcela, com throttle).
 */
async function identificarDebitosViaCA({ contaFinanceiraCaId, de, ate }) {
    if (_identDebitos.rodando) return { ok: true, jaRodando: true, progresso: _identDebitos.progresso };
    const debitos = await prisma.extratoLancamento.findMany({
        where: {
            contaFinanceiraCaId, status: 'PENDENTE', tipo: 'DEBITO', nome: null,
            data: { gte: dataSP(de), lte: dataSP(ate) }
        },
        select: { id: true, data: true, valor: true }
    });
    if (debitos.length === 0) return { ok: true, iniciado: false, motivo: 'Nenhum débito pendente sem nome no período.' };

    _identDebitos.rodando = true;
    _identDebitos.progresso = { totalDebitos: debitos.length, candidatasLidas: 0, identificados: 0, iniciadoEm: new Date().toISOString() };
    (async () => {
        try {
            // Janela de VENCIMENTO ampla em torno do período dos débitos (boleto pago
            // costuma vencer perto do pagamento; ±45 dias cobre atrasos e antecipações)
            const datas = debitos.map((d) => ymd(d.data)).sort();
            const deV = somaDias(datas[0], -45);
            const ateV = somaDias(datas[datas.length - 1], 45);
            const statusQS = ['RECEBIDO', 'EM_ABERTO', 'ATRASADO', 'RECEBIDO_PARCIAL', 'RENEGOCIADO', 'PERDIDO']
                .map((s) => `&status=${s}`).join('');
            const valoresAlvo = debitos.map((d) => round2(num(d.valor)));
            const maxAlvo = Math.max(...valoresAlvo);

            // 1) Varre a lista de parcelas de contas a pagar do CA na janela
            const candidatas = [];
            let pagina = 1;
            while (pagina <= 15) {
                const resp = await contaAzulService._axiosGet(
                    `${BASE}/v1/financeiro/eventos-financeiros/contas-a-pagar/buscar?pagina=${pagina}&tamanho_pagina=100&data_vencimento_de=${deV}&data_vencimento_ate=${ateV}${statusQS}`,
                    'CONTA_PAGAR_IDENT_DEBITO'
                );
                const itens = resp.data?.itens || resp.data?.items || [];
                for (const it of itens) {
                    if (!it?.id) continue;
                    const total = round2(Number(it.total ?? 0));
                    // pré-filtro: perto de ALGUM débito (juros/multa fazem o pago passar do total da parcela)
                    if (valoresAlvo.some((v) => total <= v + 0.01 && total >= v - 300) || total <= maxAlvo + 0.01) {
                        candidatas.push({ id: it.id, fornecedor: it.fornecedor?.nome || null, descricao: it.descricao || null });
                    }
                }
                const totais = Number(resp.data?.itens_totais || 0);
                if (itens.length < 100 || (totais && pagina * 100 >= totais)) break;
                pagina++;
                await sleep(300);
            }

            // 2) Lê o detalhe (baixas) de cada candidata e indexa por data|valor pago nesta conta
            const porChave = new Map(); // 'YYYY-MM-DD|123.45' → [{fornecedor, descricao, nota}]
            for (const c of candidatas) {
                try {
                    const det = await contaAzulService.buscarParcelaDetalhe(c.id);
                    for (const b of (det?.baixas || [])) {
                        const contaB = b?.conta_financeira?.id || b?.conta_financeira || null;
                        if (contaB !== contaFinanceiraCaId) continue;
                        const comp = b?.valor_composicao || {};
                        const total = round2(num(comp.valor_bruto) + num(comp.juros) + num(comp.multa));
                        const chave = `${String(b.data_pagamento || '').slice(0, 10)}|${total.toFixed(2)}`;
                        if (!porChave.has(chave)) porChave.set(chave, []);
                        porChave.get(chave).push({
                            fornecedor: c.fornecedor || det?.evento?.descricao || null,
                            descricao: det?.descricao || c.descricao || null,
                            nota: det?.nota || null
                        });
                    }
                } catch (_) { /* uma candidata que falha não derruba o job */ }
                _identDebitos.progresso.candidatasLidas++;
                await sleep(250);
            }

            // 3) Casa cada débito por (data, valor) — só quando o match é ÚNICO
            for (const d of debitos) {
                const chave = `${ymd(d.data)}|${round2(num(d.valor)).toFixed(2)}`;
                const achados = porChave.get(chave) || [];
                if (achados.length !== 1) continue; // 0 = não achou; 2+ = ambíguo, não chutar
                const a = achados[0];
                await prisma.extratoLancamento.update({
                    where: { id: d.id },
                    data: {
                        nome: a.fornecedor ? String(a.fornecedor).slice(0, 200) : null,
                        payee: a.descricao ? String(a.descricao).slice(0, 200) : null,
                        refNum: a.nota ? String(a.nota).slice(0, 60) : null,
                        memo: 'Identificado'
                    }
                });
                _identDebitos.progresso.identificados++;
            }
            console.log('[Conciliação] Identificação de débitos via CA concluída:', _identDebitos.progresso);
        } catch (e) {
            console.error('[Conciliação] Identificação de débitos via CA falhou:', e.message);
        } finally {
            _identDebitos.rodando = false;
        }
    })();
    return { ok: true, iniciado: true, totalDebitos: debitos.length, aviso: 'Identificando em segundo plano — recarregue a tela em 1–2 minutos.' };
}

async function ignorar({ lancamentoId, obs, userId }) {
    const r = await prisma.extratoLancamento.updateMany({
        where: { id: lancamentoId, status: 'PENDENTE' },
        data: { status: 'IGNORADO', obs: obs?.trim() || null, conciliadoPorId: userId || null, conciliadoEm: new Date() }
    });
    if (r.count === 0) { const e = new Error('Só é possível ignorar um lançamento pendente.'); e.status = 400; throw e; }
    return { message: 'Lançamento marcado como ignorado.' };
}

/**
 * Marca um lançamento do extrato como TRANSFERÊNCIA entre contas da empresa
 * (mesma titularidade — "PIX OUTRA IF - MESMA TIT.", TED entre os bancos da casa).
 * Não é receita nem despesa: cria um registro TransferenciaConta (aparece nos
 * relatórios por conta) e tira o lançamento dos pendentes.
 *
 * A conta do próprio extrato é um lado; `outraContaId` é o outro:
 *   CRÉDITO (entrou aqui)  → origem = outraConta, destino = conta do extrato
 *   DÉBITO  (saiu daqui)   → origem = conta do extrato, destino = outraConta
 * `outraContaId` vazio = conta fora do sistema (ex.: banco pessoal não cadastrado).
 */
async function transferir({ lancamentoId, outraContaId, obs, userId }) {
    const l = await prisma.extratoLancamento.findUnique({ where: { id: lancamentoId } });
    if (!l) { const e = new Error('Lançamento do extrato não encontrado.'); e.status = 404; throw e; }
    if (l.status !== 'PENDENTE') { const e = new Error('Só é possível marcar transferência num lançamento pendente.'); e.status = 400; throw e; }

    const outra = String(outraContaId || '').trim() || null;
    if (outra && outra === l.contaFinanceiraCaId) {
        const e = new Error('A outra conta precisa ser diferente da conta do extrato.'); e.status = 400; throw e;
    }
    if (outra) {
        const existe = await prisma.contaFinanceira.findUnique({ where: { id: outra }, select: { id: true } });
        if (!existe) { const e = new Error('Conta de contrapartida não encontrada.'); e.status = 400; throw e; }
    }

    const ehCredito = l.tipo === 'CREDITO';
    await prisma.$transaction(async (tx) => {
        await tx.transferenciaConta.create({
            data: {
                data: l.data,
                valor: l.valor,
                contaOrigemId: ehCredito ? outra : l.contaFinanceiraCaId,
                contaDestinoId: ehCredito ? l.contaFinanceiraCaId : outra,
                descricao: obs?.trim() || l.descricao || 'Transferência entre contas',
                extratoLancamentoId: l.id,
                criadoPorId: userId || null
            }
        });
        const r = await tx.extratoLancamento.updateMany({
            where: { id: l.id, status: 'PENDENTE' }, // guarda contra corrida/duplo clique
            data: { status: 'TRANSFERENCIA', obs: obs?.trim() || null, conciliadoPorId: userId || null, conciliadoEm: new Date() }
        });
        if (r.count === 0) { const e = new Error('Este lançamento acabou de ser tratado por outra pessoa.'); e.status = 400; throw e; }
    }, { timeout: 20000, maxWait: 10000 });

    return { message: 'Transferência entre contas registrada!' };
}

/**
 * Volta um lançamento (conciliado ou ignorado) para PENDENTE.
 * Se ele estiver num GRUPO, o grupo inteiro é dissolvido (todos os lançamentos
 * do grupo voltam a pendente e as baixas ficam livres de novo).
 */
async function desfazer({ lancamentoId, user = null, acao = null, motivo = null }) {
    // E6 (G4): em DÉBITO conciliado a tela pergunta "manter a baixa" ou "estornar também" e exige motivo.
    // `acao` ausente = quem chama é o app antigo/agente: o efeito de sempre (só solta a linha), com
    // registro "sem escolha". Crédito/ignorado/transferência ignoram `acao` (processo protegido).
    const acaoNorm = acao ? String(acao).toUpperCase() : null;
    if (acaoNorm && !ACOES_DESFAZER.includes(acaoNorm)) throw erro('Ação inválida: use MANTER_BAIXA ou ESTORNAR_BAIXA.');
    const motivoTxt = String(motivo || '').trim().slice(0, 500);

    // Linha conciliada por rodadas "vários títulos" (PARCIAL ou fechada por rodadas): desfaz tudo.
    const gruposParciais = await prisma.conciliacaoGrupo.findMany({
        where: { extratoParcialId: lancamentoId },
        select: { id: true, itens: { select: { pagamentoParcelaPagarId: true } } }
    });
    if (gruposParciais.length > 0) {
        if (acaoNorm === 'MANTER_BAIXA') throw erro('Numa linha conciliada por vários títulos só dá para estornar as baixas (cada uma foi criada pela conciliação).');
        if (acaoNorm && !motivoTxt) throw erro('Informe o motivo para desfazer a conciliação.');
        return _desfazerParciais({ lancamentoId, gruposParciais, user, motivo: motivoTxt || null });
    }
    const linhaAtual = await prisma.extratoLancamento.findUnique({
        where: { id: lancamentoId },
        select: {
            status: true, tipo: true, pagamentoParcelaPagarId: true,
            // só para o registro (quem tinha conciliado, o que era) — lidos ANTES de apagar
            data: true, valor: true, pagamentoParcelaId: true, conciliadoPorId: true
        }
    });
    if (linhaAtual?.status === 'PARCIAL') {
        // PARCIAL sem grupos (já foram todos desfeitos por estorno): só volta para pendente
        await prisma.extratoLancamento.updateMany({
            where: { id: lancamentoId, status: 'PARCIAL' },
            data: { status: 'PENDENTE', valorConciliado: 0, conciliadoAuto: false, conciliadoPorId: null, conciliadoEm: null }
        });
        await _auditDesfazerLinha(lancamentoId, linhaAtual, 'parcial', {}, user, motivoTxt);
        return { message: 'Lançamento voltou para pendente.' };
    }

    const item = await prisma.conciliacaoGrupoItem.findUnique({ where: { extratoLancamentoId: lancamentoId } });
    if (item) {
        const irmaos = await prisma.conciliacaoGrupoItem.findMany({
            where: { grupoId: item.grupoId, extratoLancamentoId: { not: null } },
            select: { extratoLancamentoId: true }
        });
        const idsLanc = irmaos.map((i) => i.extratoLancamentoId);
        // Grupo de tarifa do boleto CA gerou uma DESPESA da tarifa — cancela junto
        const despesaTarifa = await prisma.contaPagar.findFirst({
            where: { observacoes: { contains: `[tarifa-grupo:${item.grupoId}]` }, status: { not: 'CANCELADO' } },
            select: { id: true, parcelas: { select: { id: true } } }
        });
        // só para o registro: quem tinha conciliado cada linha do grupo (antes de apagar)
        let linhasDoGrupo = null;
        try {
            linhasDoGrupo = await prisma.extratoLancamento.findMany({
                where: { id: { in: idsLanc } }, select: { id: true, conciliadoPorId: true }
            });
        } catch (e) { console.error('[Conciliação] não leu quem conciliou o grupo (segue o desfazer):', e.message); }
        await prisma.$transaction(async (tx) => {
            await tx.conciliacaoGrupo.delete({ where: { id: item.grupoId } }); // itens caem em cascata
            await tx.extratoLancamento.updateMany({
                where: { id: { in: idsLanc } },
                data: { status: 'PENDENTE', conciliadoAuto: false, conciliadoPorId: null, conciliadoEm: null, obs: null }
            });
            if (despesaTarifa) {
                const idsParc = despesaTarifa.parcelas.map((p) => p.id);
                await tx.pagamentoParcelaPagar.updateMany({
                    where: { parcelaPagarId: { in: idsParc }, estornado: false },
                    data: { estornado: true, estornadoEm: new Date() }
                });
                await tx.parcelaPagar.updateMany({ where: { id: { in: idsParc } }, data: { status: 'CANCELADO' } });
                await tx.contaPagar.update({ where: { id: despesaTarifa.id }, data: { status: 'CANCELADO' } });
            }
        }, { timeout: 20000, maxWait: 10000 });
        const partes = [idsLanc.length > 1 ? `Grupo desfeito — ${idsLanc.length} lançamentos voltaram para pendente.` : 'Grupo desfeito — lançamento voltou para pendente.'];
        if (despesaTarifa) partes.push('A despesa da tarifa foi cancelada junto.');
        await _auditDesfazerLinha(lancamentoId, linhaAtual, 'grupo', {
            grupoId: item.grupoId,
            linhasDoGrupo: idsLanc,
            conciliadoPorLinhas: Array.isArray(linhasDoGrupo) ? linhasDoGrupo.map((x) => ({ id: x.id, conciliadoPorId: x.conciliadoPorId || null })) : null,
            despesaTarifaCancelada: despesaTarifa ? despesaTarifa.id : null,
            parcelasTarifaCanceladas: despesaTarifa ? despesaTarifa.parcelas.map((p) => p.id) : []
        }, user, motivoTxt);
        return { message: partes.join(' ') };
    }

    // E6 (G4): saída (débito) conciliada 1↔1 com uma baixa do Contas a Pagar → uma regra só, com
    // pergunta e registro. Fica ANTES do updateMany genérico; os demais ramos seguem intocados.
    if (linhaAtual?.status === 'CONCILIADO' && linhaAtual.tipo === 'DEBITO' && linhaAtual.pagamentoParcelaPagarId) {
        if (acaoNorm && !motivoTxt) throw erro('Informe o motivo para desfazer a conciliação.');
        return _desfazerDebitoSimples({
            lancamentoId, pagamentoId: linhaAtual.pagamentoParcelaPagarId, acao: acaoNorm, motivo: motivoTxt || null, user
        });
    }

    // Entrada conciliada com uma RECEITA AVULSA (nascida na conciliação): mesma pergunta do débito
    // (manter ou estornar), só que estornar CANCELA a receita. Os demais créditos seguem intocados.
    if (linhaAtual?.status === 'CONCILIADO' && linhaAtual.tipo === 'CREDITO' && linhaAtual.pagamentoParcelaId) {
        const baixa = await _baixaDeReceitaAvulsa(linhaAtual.pagamentoParcelaId);
        if (baixa) {
            if (acaoNorm && !motivoTxt) throw erro('Informe o motivo para desfazer a conciliação.');
            return _desfazerReceitaAvulsa({ lancamentoId, baixa, acao: acaoNorm, motivo: motivoTxt || null, user });
        }
    }

    // Transferência entre contas: apaga o registro da transferência junto
    const transfs = await prisma.transferenciaConta.deleteMany({ where: { extratoLancamentoId: lancamentoId } });

    const r = await prisma.extratoLancamento.updateMany({
        where: { id: lancamentoId, status: { in: ['CONCILIADO', 'IGNORADO', 'TRANSFERENCIA'] } },
        data: {
            status: 'PENDENTE',
            pagamentoParcelaId: null,
            pagamentoParcelaPagarId: null,
            conciliadoAuto: false,
            conciliadoPorId: null,
            conciliadoEm: null,
            obs: null
        }
    });
    if (r.count === 0) { const e = new Error('Nada para desfazer neste lançamento.'); e.status = 400; throw e; }
    const tipoAntes = linhaAtual?.status === 'IGNORADO' ? 'ignorada'
        : (linhaAtual?.status === 'TRANSFERENCIA' || (transfs && transfs.count > 0)) ? 'transferencia'
            : 'recebimento';
    await _auditDesfazerLinha(lancamentoId, linhaAtual, tipoAntes, {
        transferenciaApagada: !!(transfs && transfs.count > 0)
    }, user, motivoTxt);
    return { message: 'Lançamento voltou para pendente.' };
}

/**
 * Registro de quem desfez (ramos que antes não gravavam nada): usuário, linha, o que era, quem tinha
 * conciliado e o que foi afetado. Chamado SEMPRE fora de transação, depois do efeito; nunca derruba
 * o desfazer (o _audit já engole o erro; aqui blindamos também a montagem do texto).
 */
async function _auditDesfazerLinha(lancamentoId, linha, oQueEra, extra, user, motivo) {
    try {
        await _audit('CONCILIACAO_DESFEITA', 'ExtratoLancamento', lancamentoId, {
            origem: 'conciliacao-bancaria',
            oQueEra,
            statusAntes: linha?.status || null,
            linha: {
                id: lancamentoId,
                data: linha?.data || null,
                valor: linha?.valor != null ? num(linha.valor) : null,
                tipo: linha?.tipo || null
            },
            conciliadoPorId: linha?.conciliadoPorId || null,
            pagamentoParcelaId: linha?.pagamentoParcelaId || null,
            pagamentoParcelaPagarId: linha?.pagamentoParcelaPagarId || null,
            motivo: motivo || null,
            ...(extra || {})
        }, user);
    } catch (e) { console.error('[Conciliação] falha ao montar o registro do desfazer (operação já efetivada):', e.message); }
}

const ACOES_DESFAZER = ['MANTER_BAIXA', 'ESTORNAR_BAIXA'];
const _ehBaixaDaConciliacao = (obs) => /pela concilia[cç][aã]o banc[aá]ria/i.test(String(obs || ''));
const MOTIVO_BAIXA_NAO_ENCONTRADA = 'A baixa ligada a esta linha não foi encontrada (pode ter sido apagada ou estornada). Aqui só dá para soltar a linha do extrato.';
const MOTIVO_BAIXA_IMPORTADA = 'Esta baixa veio do Conta Azul (importada) — para estornar, use o Contas a Pagar. Aqui só dá para manter a baixa e soltar a linha do extrato.';

/**
 * Desfaz a conciliação de uma SAÍDA conciliada 1↔1 com uma baixa (E6/G4).
 *  - MANTER_BAIXA (ou `acao` ausente — app antigo/agente): a linha volta para PENDENTE e a baixa
 *    continua paga (o efeito de sempre), agora COM registro de quem/quando/motivo;
 *  - ESTORNAR_BAIXA: além de soltar a linha, estorna a baixa e o título volta a "em aberto".
 *    A despesa NÃO é cancelada (decisão padrão do plano) e baixa importada do CA é recusada.
 * Ordem de locks igual à do conciliarVarios/desfazerTitulo: parcela primeiro, depois a linha.
 */
async function _desfazerDebitoSimples({ lancamentoId, pagamentoId, acao, motivo, user }) {
    const pag = await prisma.pagamentoParcelaPagar.findUnique({
        where: { id: pagamentoId },
        select: { id: true, parcelaPagarId: true, valorPago: true, juros: true, multa: true, origem: true, estornado: true }
    });
    const valorBaixa = pag ? round2(num(pag.valorPago) + num(pag.juros) + num(pag.multa)) : null;
    const soltar = { status: 'PENDENTE', pagamentoParcelaId: null, pagamentoParcelaPagarId: null, conciliadoAuto: false, conciliadoPorId: null, conciliadoEm: null, obs: null };

    if (acao !== 'ESTORNAR_BAIXA') {
        const r = await prisma.extratoLancamento.updateMany({
            where: { id: lancamentoId, status: 'CONCILIADO', pagamentoParcelaPagarId: pagamentoId },
            data: soltar
        });
        if (r.count === 0) throw erro('Nada para desfazer neste lançamento (ele mudou — recarregue a tela).');
        await _audit('CONCILIACAO_DESFEITA', 'ExtratoLancamento', lancamentoId, {
            acao: 'MANTER_BAIXA', semEscolha: !acao, motivo: motivo || (acao ? null : 'sem escolha (app antigo ou agente)'),
            pagamentoId, parcelaPagarId: pag?.parcelaPagarId || null, valor: valorBaixa, baixaEstornada: false
        }, user);
        return {
            ok: true,
            message: acao ? 'Lançamento voltou para pendente; a baixa continua paga.' : 'Lançamento voltou para pendente.',
            estornadas: 0
        };
    }

    // ESTORNAR_BAIXA
    if (!pag) throw erro('A baixa ligada a esta linha não foi encontrada — recarregue a tela.', 409);
    if (pag.origem !== 'MANUAL') throw erro(MOTIVO_BAIXA_IMPORTADA);
    let estornou = false;
    await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM parcelas_pagar WHERE id = ${pag.parcelaPagarId} FOR UPDATE`; // 1º a parcela…
        await _travarLinha(tx, lancamentoId);                                                          // …depois a linha
        const l = await tx.extratoLancamento.findUnique({ where: { id: lancamentoId }, select: { status: true, pagamentoParcelaPagarId: true } });
        if (!l || l.status !== 'CONCILIADO' || l.pagamentoParcelaPagarId !== pagamentoId) {
            throw erro('Esta linha mudou enquanto você decidia (outra pessoa desfez?) — recarregue a tela e confira.', 409);
        }
        await tx.extratoLancamento.update({ where: { id: lancamentoId }, data: soltar });
        const est = await tx.pagamentoParcelaPagar.updateMany({
            where: { id: pagamentoId, estornado: false },
            data: { estornado: true, estornadoEm: new Date(), estornadoPorId: user?.id || null }
        });
        // count 0 = a baixa já estava estornada (só soltamos a linha); não estorna duas vezes
        if (est.count > 0) {
            estornou = true;
            await contasPagarCaSyncService.recalcularParcelaEConta(tx, pag.parcelaPagarId);
        }
    }, { timeout: 20000, maxWait: 10000 });

    await _audit('CONCILIACAO_DESFEITA', 'ExtratoLancamento', lancamentoId, {
        acao: 'ESTORNAR_BAIXA', motivo, pagamentoId, parcelaPagarId: pag.parcelaPagarId, valor: valorBaixa, baixaEstornada: estornou
    }, user);
    return {
        ok: true,
        message: estornou
            ? `Conciliação desfeita: a baixa de R$ ${brl(valorBaixa)} foi estornada e o título voltou para "em aberto".`
            : 'Conciliação desfeita: a baixa já estava estornada; o lançamento voltou para pendente.',
        estornadas: estornou ? 1 : 0
    };
}

/** A baixa, quando ela pertence a uma receita avulsa; senão null (recebimento de venda: segue o fluxo antigo). */
async function _baixaDeReceitaAvulsa(pagamentoId) {
    const p = await prisma.pagamentoParcela.findUnique({
        where: { id: pagamentoId },
        select: {
            id: true, parcelaId: true, valorRecebido: true,
            parcela: {
                select: {
                    contaReceberId: true,
                    contaReceber: {
                        select: {
                            origem: true, descricao: true,
                            cliente: { select: { Nome: true, NomeFantasia: true } },
                            categoriaReceita: { select: { nome: true } }
                        }
                    }
                }
            }
        }
    });
    return ehReceitaAvulsa(p?.parcela?.contaReceber) ? p : null;
}

/**
 * Desfaz a conciliação de uma ENTRADA ligada a uma receita avulsa.
 *  - MANTER_BAIXA (ou `acao` ausente — app antigo/agente): só solta a linha; a receita continua recebida;
 *  - ESTORNAR_BAIXA: solta a linha, estorna a baixa e CANCELA parcela e conta (nunca reabre:
 *    receita avulsa em aberto viraria inadimplência/cobrança de quem não deve).
 * Ordem de locks igual à do débito: parcela primeiro, depois a linha.
 */
async function _desfazerReceitaAvulsa({ lancamentoId, baixa, acao, motivo, user }) {
    const pagamentoId = baixa.id;
    const contaReceberId = baixa.parcela.contaReceberId;
    const valor = round2(num(baixa.valorRecebido));
    const soltar = { status: 'PENDENTE', pagamentoParcelaId: null, pagamentoParcelaPagarId: null, conciliadoAuto: false, conciliadoPorId: null, conciliadoEm: null, obs: null };
    const registro = { tipoBaixa: ORIGEM_RECEITA_AVULSA, pagamentoId, parcelaId: baixa.parcelaId, contaReceberId, valor };

    if (acao !== 'ESTORNAR_BAIXA') {
        const r = await prisma.extratoLancamento.updateMany({
            where: { id: lancamentoId, status: 'CONCILIADO', pagamentoParcelaId: pagamentoId },
            data: soltar
        });
        if (r.count === 0) throw erro('Nada para desfazer neste lançamento (ele mudou — recarregue a tela).');
        await _audit('CONCILIACAO_DESFEITA', 'ExtratoLancamento', lancamentoId, {
            acao: 'MANTER_BAIXA', semEscolha: !acao, motivo: motivo || (acao ? null : 'sem escolha (app antigo ou agente)'),
            ...registro, baixaEstornada: false
        }, user);
        return {
            ok: true,
            message: acao ? 'Lançamento voltou para pendente; a receita continua lançada como recebida.' : 'Lançamento voltou para pendente.',
            estornadas: 0
        };
    }

    let estornadas = [];
    await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM parcelas WHERE conta_receber_id = ${contaReceberId} FOR UPDATE`; // 1º a parcela…
        await _travarLinha(tx, lancamentoId);                                                              // …depois a linha
        const l = await tx.extratoLancamento.findUnique({ where: { id: lancamentoId }, select: { status: true, pagamentoParcelaId: true } });
        if (!l || l.status !== 'CONCILIADO' || l.pagamentoParcelaId !== pagamentoId) {
            throw erro('Esta linha mudou enquanto você decidia (outra pessoa desfez?) — recarregue a tela e confira.', 409);
        }
        await tx.extratoLancamento.update({ where: { id: lancamentoId }, data: soltar });
        estornadas = await cancelarReceitaAvulsaTx(tx, contaReceberId, user?.id || null);
    }, { timeout: 20000, maxWait: 10000 });

    await _audit('CONCILIACAO_DESFEITA', 'ExtratoLancamento', lancamentoId, {
        acao: 'ESTORNAR_BAIXA', motivo, ...registro, baixaEstornada: estornadas.length > 0, receitaCancelada: true
    }, user);
    return {
        ok: true,
        message: `Conciliação desfeita: a receita de R$ ${brl(valor)} foi estornada e cancelada; o lançamento voltou para pendente.`,
        estornadas: estornadas.length
    };
}

/**
 * O que a janela "Desfazer" precisa saber antes de perguntar (E6/G4).
 *  regra ESCOLHER   = saída conciliada 1↔1 com uma baixa (manter ou estornar);
 *  regra SO_ESTORNAR = saída conciliada por rodadas "vários títulos" (sempre estorna as baixas criadas);
 *  regra SIMPLES    = o resto (entrada, ignorada, transferência, grupo): desfaz como sempre.
 */
async function desfazerInfo(lancamentoId) {
    const l = await prisma.extratoLancamento.findUnique({
        where: { id: lancamentoId },
        select: { id: true, tipo: true, status: true, pagamentoParcelaPagarId: true, pagamentoParcelaId: true }
    });
    if (!l) throw erro('Lançamento do extrato não encontrado.', 404);

    const grupos = l.tipo === 'DEBITO'
        ? await prisma.conciliacaoGrupo.findMany({ where: { extratoParcialId: lancamentoId }, select: { itens: { select: { pagamentoParcelaPagarId: true } } } })
        : [];
    const idsParciais = grupos.flatMap((g) => g.itens.map((i) => i.pagamentoParcelaPagarId)).filter(Boolean);
    // Item de grupo vale para QUALQUER tipo (o desfazer dissolve o grupo inteiro, crédito ou débito).
    const itemGrupo = grupos.length === 0
        ? await prisma.conciliacaoGrupoItem.findUnique({ where: { extratoLancamentoId: lancamentoId }, select: { id: true, grupoId: true } })
        : null;

    // Entrada ligada a uma receita avulsa: também pergunta "manter ou estornar" (estornar = cancelar).
    if (l.tipo === 'CREDITO' && l.status === 'CONCILIADO' && l.pagamentoParcelaId && !itemGrupo) {
        const b = await _baixaDeReceitaAvulsa(l.pagamentoParcelaId);
        if (b) {
            const conta = b.parcela.contaReceber;
            return {
                lancamentoId: l.id, tipo: l.tipo, status: l.status, regra: 'ESCOLHER', tipoBaixa: ORIGEM_RECEITA_AVULSA,
                emGrupo: false,
                efeito: 'Manter a baixa: a linha volta a pendente e a receita continua recebida. Estornar a baixa: a receita é cancelada (não fica em aberto nem vira cobrança) e a linha volta a pendente.',
                motivoBloqueio: null,
                baixas: [{
                    pagamentoId: b.id,
                    contaReceberId: b.parcela.contaReceberId,
                    parcelaId: b.parcelaId,
                    valor: num(b.valorRecebido),
                    juros: 0,
                    multa: 0,
                    cliente: conta.cliente?.NomeFantasia || conta.cliente?.Nome || null,
                    descricao: conta.descricao || null,
                    categoria: conta.categoriaReceita?.nome || null,
                    criadaPelaConciliacao: true,
                    podeEstornar: true,
                    motivoBloqueio: null
                }]
            };
        }
    }

    let regra = 'SIMPLES';
    let ids = [];
    if (l.tipo === 'DEBITO' && (grupos.length > 0 || l.status === 'PARCIAL')) {
        regra = 'SO_ESTORNAR';
        ids = idsParciais;
    } else if (l.tipo === 'DEBITO' && l.status === 'CONCILIADO' && l.pagamentoParcelaPagarId && !itemGrupo) {
        regra = 'ESCOLHER';
        ids = [l.pagamentoParcelaPagarId];
    }

    const pags = ids.length ? await prisma.pagamentoParcelaPagar.findMany({
        where: { id: { in: ids }, ...(regra === 'SO_ESTORNAR' ? { estornado: false } : {}) },
        select: {
            id: true, parcelaPagarId: true, valorPago: true, juros: true, multa: true, origem: true, observacao: true, estornado: true,
            parcelaPagar: {
                select: {
                    numeroParcela: true,
                    contaPagar: {
                        select: {
                            id: true, descricao: true, numeroNota: true,
                            fornecedor: { select: { razaoSocial: true, nomeFantasia: true } },
                            _count: { select: { parcelas: true } }
                        }
                    }
                }
            }
        }
    }) : [];

    const baixas = pags.map((p) => {
        const cp = p.parcelaPagar?.contaPagar;
        const importada = regra === 'ESCOLHER' && p.origem !== 'MANUAL';
        return {
            pagamentoId: p.id,
            contaPagarId: cp?.id || null,
            parcelaPagarId: p.parcelaPagarId,
            valor: num(p.valorPago),
            juros: num(p.juros),
            multa: num(p.multa),
            fornecedor: cp?.fornecedor?.nomeFantasia || cp?.fornecedor?.razaoSocial || null,
            descricao: cp?.descricao || null,
            numeroNota: cp?.numeroNota || null,
            parcela: p.parcelaPagar ? `${p.parcelaPagar.numeroParcela}/${cp?._count?.parcelas || 1}` : null,
            criadaPelaConciliacao: _ehBaixaDaConciliacao(p.observacao),
            origem: p.origem,
            podeEstornar: !importada,
            motivoBloqueio: importada ? MOTIVO_BAIXA_IMPORTADA : null
        };
    });

    // ESCOLHER sem a baixa no banco: não é "importada do CA" — é baixa não encontrada (motivo próprio)
    const baixaNaoEncontrada = regra === 'ESCOLHER' && baixas.length === 0;

    // Frase VERDADEIRA do que o desfazer vai fazer nesta linha (espelha os ramos reais de desfazer()).
    const emGrupo = !!itemGrupo;
    let efeito;
    if (emGrupo) {
        const irmaos = await prisma.conciliacaoGrupoItem.findMany({
            where: { grupoId: itemGrupo.grupoId, extratoLancamentoId: { not: null } }, select: { extratoLancamentoId: true }
        });
        const despesaTarifa = await prisma.contaPagar.findFirst({
            where: { observacoes: { contains: `[tarifa-grupo:${itemGrupo.grupoId}]` }, status: { not: 'CANCELADO' } },
            select: { id: true }
        });
        const n = irmaos.length;
        efeito = n > 1
            ? `O grupo inteiro será desfeito: as ${n} linhas do grupo voltam a pendente e nenhuma baixa de título é estornada.`
            : 'O grupo será desfeito e a linha volta a pendente; nenhuma baixa de título é estornada.';
        if (despesaTarifa) efeito += ' A despesa da tarifa criada por este lançamento será cancelada.';
    } else if (regra === 'SO_ESTORNAR') {
        efeito = baixas.length > 0
            ? `${baixas.length === 1 ? 'A baixa criada' : `As ${baixas.length} baixas criadas`} por esta conciliação ${baixas.length === 1 ? 'será estornada' : 'serão estornadas'}, o${baixas.length === 1 ? '' : 's'} título${baixas.length === 1 ? '' : 's'} volta${baixas.length === 1 ? '' : 'm'} para "em aberto" e a linha volta a pendente.`
            : 'A linha volta a pendente; não há baixa ativa para estornar.';
    } else if (regra === 'ESCOLHER') {
        efeito = baixaNaoEncontrada
            ? 'A linha volta a pendente. A baixa ligada a ela não foi encontrada, então não há pagamento para estornar.'
            : baixas[0]?.podeEstornar === false
            ? 'A linha volta a pendente e a baixa continua paga (esta baixa veio do Conta Azul e só pode ser mantida).'
            : 'Manter a baixa: a linha volta a pendente e a baixa continua paga. Estornar a baixa: ela é estornada, o título volta para "em aberto" e a linha volta a pendente (a despesa não é cancelada).';
    } else if (l.status === 'IGNORADO') {
        efeito = 'A linha deixa de ser ignorada e volta a pendente; nenhum pagamento é estornado.';
    } else if (l.status === 'TRANSFERENCIA') {
        efeito = 'A transferência entre contas registrada é apagada e a linha volta a pendente; nenhum pagamento é estornado.';
    } else if (l.status === 'PENDENTE') {
        efeito = 'A linha já está pendente; não há nada para desfazer.';
    } else {
        efeito = 'A linha volta a pendente; nenhum pagamento é estornado.';
    }
    return { lancamentoId: l.id, tipo: l.tipo, status: l.status, regra, emGrupo, efeito, baixas,
        // motivo do servidor para a opção "estornar" estar travada quando não há baixa listada
        motivoBloqueio: baixaNaoEncontrada ? MOTIVO_BAIXA_NAO_ENCONTRADA : null };
}

/**
 * ESTORNARAM uma baixa: solta a conciliação bancária que dependia dela — senão a
 * linha do extrato fica "Conciliado" apontando para uma baixa morta (foi o caso
 * SEGALAS/LCA/Emerson descoberto na auditoria de 28/07). Vínculo 1↔1 → a linha
 * volta para PENDENTE; item de GRUPO → o grupo inteiro é desfeito (a soma deixou
 * de fechar). Chamar DEPOIS do estorno, fora da transação dele (o desfazer de
 * grupo tem transação própria); falha aqui não desfaz o estorno — a auditoria
 * diag-conciliados-sem-baixa pega o que sobrar.
 */
async function desconciliarPorBaixa({ pagamentoParcelaId = null, pagamentoParcelaPagarId = null }) {
    const chave = pagamentoParcelaId ? { pagamentoParcelaId } : { pagamentoParcelaPagarId };
    // Baixa criada por rodada "vários títulos": tira SÓ esse título da rodada e recalcula a
    // linha (PARCIAL/PENDENTE). Não desfaz as outras baixas da mesma linha.
    if (pagamentoParcelaPagarId) {
        const itemParcial = await prisma.conciliacaoGrupoItem.findFirst({
            where: { pagamentoParcelaPagarId, grupo: { extratoParcialId: { not: null } } },
            select: { id: true, grupo: { select: { id: true, extratoParcialId: true } } }
        });
        if (itemParcial) {
            const lancId = itemParcial.grupo.extratoParcialId;
            let novo = null;
            const pagRef = await prisma.pagamentoParcelaPagar.findUnique({ where: { id: pagamentoParcelaPagarId }, select: { parcelaPagarId: true } });
            await prisma.$transaction(async (tx) => {
                if (pagRef?.parcelaPagarId) await tx.$queryRaw`SELECT id FROM parcelas_pagar WHERE id = ${pagRef.parcelaPagarId} FOR UPDATE`;
                await _travarLinha(tx, lancId);
                await tx.conciliacaoGrupoItem.deleteMany({ where: { id: itemParcial.id } });
                novo = await _recalcularLinhaParcialTx(tx, lancId);
            }, { timeout: 20000, maxWait: 10000 });
            console.log(`🏦 [Conciliação] Estorno de baixa tirou 1 título da conciliação parcial da linha ${lancId} (agora ${novo?.status}).`);
            await _audit('CONCILIACAO_TITULO_DESFEITO', 'ExtratoLancamento', lancId, {
                motivo: 'estorno da baixa em Contas a Pagar', pagamentoId: pagamentoParcelaPagarId, novoStatus: novo?.status, valorConciliado: novo?.valorConciliado
            }, null);
            return { linhasSoltas: 0, parcial: true };
        }
    }
    const r = await prisma.extratoLancamento.updateMany({
        where: { ...chave, status: 'CONCILIADO' },
        data: {
            status: 'PENDENTE', pagamentoParcelaId: null, pagamentoParcelaPagarId: null,
            conciliadoAuto: false, conciliadoPorId: null, conciliadoEm: null
        }
    });
    let linhasSoltas = r.count;
    const item = await prisma.conciliacaoGrupoItem.findFirst({ where: chave, select: { grupoId: true } });
    if (item) {
        const lanc = await prisma.conciliacaoGrupoItem.findFirst({
            where: { grupoId: item.grupoId, extratoLancamentoId: { not: null } },
            select: { extratoLancamentoId: true }
        });
        if (lanc) {
            await desfazer({ lancamentoId: lanc.extratoLancamentoId }); // desfaz o grupo inteiro
            linhasSoltas++;
        } else {
            await prisma.conciliacaoGrupo.delete({ where: { id: item.grupoId } }).catch(() => { });
        }
    }
    if (linhasSoltas > 0) console.log(`🏦 [Conciliação] Estorno de baixa soltou ${linhasSoltas} vínculo(s) do extrato (voltaram para pendente).`);
    return { linhasSoltas };
}

// ─────────────────────────────────────────────────────────────
// Conciliar VÁRIOS títulos / PARCIAL (só DÉBITO ↔ Contas a Pagar)
// ─────────────────────────────────────────────────────────────

/** Registro de auditoria — SEMPRE fora da transação; falha aqui nunca derruba a operação. */
async function _audit(acao, entidade, entidadeId, detalhes, user) {
    try {
        await prisma.auditLog.create({
            data: {
                acao, entidade, entidadeId: String(entidadeId),
                detalhes: JSON.stringify(detalhes || {}),
                usuarioId: String(user?.id || 'sistema'),
                usuarioNome: String(user?.nome || user?.login || 'sistema')
            }
        });
    } catch (e) { console.error('[Conciliação] falha no audit log (operação já efetivada):', e.message); }
}

/** SELECT ... FOR UPDATE na linha do extrato. Ordem global de locks: títulos (id asc) -> linha. */
async function _travarLinha(tx, lancamentoId) {
    await tx.$queryRaw`SELECT id FROM extrato_lancamentos WHERE id = ${lancamentoId} FOR UPDATE`;
}

/**
 * Recalcula, DENTRO da transação, a linha do extrato conciliada por rodadas: soma as baixas
 * vivas dos grupos `extratoParcialId`, acerta valor/valorBaixas de cada grupo (apaga o vazio)
 * e põe a linha em PENDENTE (0), PARCIAL (>0) ou CONCILIADO (fechou).
 */
async function _recalcularLinhaParcialTx(tx, lancamentoId) {
    // Trava a linha ANTES de ler grupos/soma (serializa com conciliarVarios e outros desfazeres).
    // Reentrante na mesma transação: quem já travou só repete sem custo.
    await _travarLinha(tx, lancamentoId);
    const linha = await tx.extratoLancamento.findUnique({ where: { id: lancamentoId } });
    if (!linha) return null;
    const grupos = await tx.conciliacaoGrupo.findMany({
        where: { extratoParcialId: lancamentoId },
        select: { id: true, itens: { select: { id: true, pagamentoParcelaPagarId: true } } }
    });
    const idsPag = grupos.flatMap((g) => g.itens.map((i) => i.pagamentoParcelaPagarId)).filter(Boolean);
    const pags = idsPag.length
        ? await tx.pagamentoParcelaPagar.findMany({ where: { id: { in: idsPag }, estornado: false }, select: { id: true, valorPago: true, juros: true, multa: true } })
        : [];
    const valorPag = new Map(pags.map((p) => [p.id, round2(num(p.valorPago) + num(p.juros) + num(p.multa))]));
    let total = 0;
    for (const g of grupos) {
        // item cuja baixa foi estornada não conta mais — sai do grupo
        const mortos = g.itens.filter((i) => !valorPag.has(i.pagamentoParcelaPagarId)).map((i) => i.id);
        if (mortos.length) await tx.conciliacaoGrupoItem.deleteMany({ where: { id: { in: mortos } } });
        const vivos = g.itens.filter((i) => valorPag.has(i.pagamentoParcelaPagarId));
        if (vivos.length === 0) { await tx.conciliacaoGrupo.delete({ where: { id: g.id } }); continue; }
        const soma = round2(vivos.reduce((s, i) => s + valorPag.get(i.pagamentoParcelaPagarId), 0));
        await tx.conciliacaoGrupo.update({ where: { id: g.id }, data: { valor: soma, valorBaixas: soma, diferenca: 0 } });
        total = round2(total + soma);
    }
    const valorLinha = num(linha.valor);
    let status = 'PARCIAL';
    if (total <= 0.009) status = 'PENDENTE';
    else if (round2(valorLinha - total) < 0.01) status = 'CONCILIADO';
    const limpa = status === 'PENDENTE'
        ? { conciliadoAuto: false, conciliadoPorId: null, conciliadoEm: null }
        : {};
    await tx.extratoLancamento.update({
        where: { id: lancamentoId },
        data: { status, valorConciliado: status === 'PENDENTE' ? 0 : total, ...limpa }
    });
    return { status, valorConciliado: status === 'PENDENTE' ? 0 : total, falta: Math.max(0, round2(valorLinha - total)) };
}

/** Desfaz TODAS as rodadas de uma linha: estorna as baixas criadas e volta a linha para PENDENTE. */
async function _desfazerParciais({ lancamentoId, gruposParciais, user, motivo = null }) {
    // Pré-leitura só para travar os títulos na ordem global (títulos -> linha); a leitura
    // valendo é a refeita DENTRO da transação, com a linha travada.
    const idsPre = gruposParciais.flatMap((g) => g.itens.map((i) => i.pagamentoParcelaPagarId)).filter(Boolean);
    const pagsPre = idsPre.length
        ? await prisma.pagamentoParcelaPagar.findMany({ where: { id: { in: idsPre } }, select: { parcelaPagarId: true } })
        : [];
    const parcelasPre = [...new Set(pagsPre.map((p) => p.parcelaPagarId))].sort();
    let pagamentos = [];
    await prisma.$transaction(async (tx) => {
        if (parcelasPre.length) await tx.$queryRaw`SELECT id FROM parcelas_pagar WHERE id IN (${Prisma.join(parcelasPre)}) ORDER BY id FOR UPDATE`;
        await _travarLinha(tx, lancamentoId);
        const grupos = await tx.conciliacaoGrupo.findMany({
            where: { extratoParcialId: lancamentoId },
            select: { id: true, itens: { select: { pagamentoParcelaPagarId: true } } }
        });
        const idsPag = grupos.flatMap((g) => g.itens.map((i) => i.pagamentoParcelaPagarId)).filter(Boolean);
        pagamentos = idsPag.length
            ? await tx.pagamentoParcelaPagar.findMany({ where: { id: { in: idsPag }, estornado: false }, select: { id: true, parcelaPagarId: true, valorPago: true, juros: true, multa: true } })
            : [];
        const parcelaIds = [...new Set(pagamentos.map((p) => p.parcelaPagarId))];
        if (pagamentos.length) {
            await tx.pagamentoParcelaPagar.updateMany({
                where: { id: { in: pagamentos.map((p) => p.id) }, estornado: false },
                data: { estornado: true, estornadoEm: new Date(), estornadoPorId: user?.id || null }
            });
        }
        for (const pid of parcelaIds) await contasPagarCaSyncService.recalcularParcelaEConta(tx, pid);
        await tx.conciliacaoGrupo.deleteMany({ where: { extratoParcialId: lancamentoId } }); // itens caem em cascata
        await tx.extratoLancamento.updateMany({
            where: { id: lancamentoId },
            data: { status: 'PENDENTE', valorConciliado: 0, conciliadoAuto: false, conciliadoPorId: null, conciliadoEm: null, obs: null }
        });
    }, { timeout: 20000, maxWait: 10000 });
    await _audit('CONCILIACAO_PARCIAL_DESFEITA', 'ExtratoLancamento', lancamentoId, {
        motivo,
        baixasEstornadas: pagamentos.map((p) => ({ pagamentoId: p.id, valor: round2(num(p.valorPago) + num(p.juros) + num(p.multa)) }))
    }, user);
    return { message: `Conciliação desfeita — ${pagamentos.length} baixa(s) estornada(s) e o lançamento voltou para pendente.` };
}

/**
 * Títulos a pagar EM ABERTO para a conciliação "vários títulos".
 * Filtros: de/ate (VENCIMENTO), condicoes (CSV; aceita NAO_INFORMADO/OUTROS), q (fornecedor/
 * descrição/nº nota/categoria), valor + tol (0|5|10|25 %, aplicado no servidor sobre o saldo),
 * referencia (YYYY-MM-DD, opcional: data da linha do extrato; só vale no modo sem `de`).
 */
async function titulosPagarAbertos({ de, ate, condicoes, q, valor, tol, referencia } = {}) {
    const LIMITE = 500;
    const termo = String(q || '').trim();
    const contaWhere = [];
    const fm = montarFiltroMetodo(condicoes);
    if (fm) contaWhere.push(fm);
    if (termo) {
        contaWhere.push({
            OR: [
                { descricao: { contains: termo, mode: 'insensitive' } },
                { numeroNota: { contains: termo, mode: 'insensitive' } },
                { categoria: { contains: termo, mode: 'insensitive' } },
                { categoriaDespesa: { nome: { contains: termo, mode: 'insensitive' } } },
                { fornecedor: { razaoSocial: { contains: termo, mode: 'insensitive' } } },
                { fornecedor: { nomeFantasia: { contains: termo, mode: 'insensitive' } } }
            ]
        });
    }
    const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
    const temReferencia = referencia !== undefined && referencia !== null && String(referencia).trim() !== '';
    if (temReferencia) {
        const r = String(referencia);
        const dt = new Date(`${r}T12:00:00Z`);
        if (!YMD_RE.test(r) || Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== r) {
            throw erro('Data de referência inválida (use AAAA-MM-DD).');
        }
    }
    const venc = {};
    if (de && YMD_RE.test(String(de))) venc.gte = dataSP(String(de));
    if (ate && YMD_RE.test(String(ate))) venc.lte = dataSP(String(ate));

    // Filtro de valor/tolerância já na consulta: saldo <= valor da parcela, então o valor da parcela
    // tem que ser >= (alvo - margem). O corte exato pelo saldo continua abaixo (precisão do centavo).
    const alvo = valor != null && String(valor).trim() !== '' ? round2(Number(String(valor).replace(',', '.'))) : null;
    const tolPct = [0, 5, 10, 25].includes(Number(tol)) ? Number(tol) : 0;
    const filtraValor = alvo != null && Number.isFinite(alvo) && alvo > 0;
    const margem = filtraValor ? round2(alvo * tolPct / 100) + 0.01 : 0;
    const TETO_LEITURA = 20000; // trava de sanidade; totais abaixo valem sobre tudo que foi lido

    const parcelas = await prisma.parcelaPagar.findMany({
        where: {
            status: { in: ['PENDENTE', 'PARCIAL'] },
            ...(filtraValor ? { valor: { gte: Math.max(0, round2(alvo - margem)) } } : {}),
            ...(Object.keys(venc).length ? { dataVencimento: venc } : {}),
            ...(contaWhere.length ? { contaPagar: { AND: contaWhere } } : {})
        },
        include: {
            pagamentos: { where: { estornado: false }, select: { valorPago: true, desconto: true, estornado: true } },
            contaPagar: {
                select: {
                    descricao: true, numeroNota: true, categoria: true, origem: true, metodoPagamentoCA: true, statusEnvioCA: true,
                    categoriaDespesa: { select: { nome: true } },
                    fornecedor: { select: { razaoSocial: true, nomeFantasia: true } }
                }
            }
        },
        orderBy: [{ dataVencimento: 'asc' }, { numeroParcela: 'asc' }],
        take: TETO_LEITURA
    });
    const totalParcelasPorConta = new Map();
    const contaIds = [...new Set(parcelas.map((p) => p.contaPagarId))];
    if (contaIds.length) {
        const cont = await prisma.parcelaPagar.groupBy({ by: ['contaPagarId'], where: { contaPagarId: { in: contaIds } }, _count: { _all: true } });
        cont.forEach((c) => totalParcelasPorConta.set(c.contaPagarId, c._count._all));
    }

    let titulos = parcelas.map((p) => {
        const cp = p.contaPagar;
        return {
            parcelaPagarId: p.id,
            saldo: saldoParcelaPagar(p),
            valorParcela: num(p.valor),
            numeroParcela: p.numeroParcela,
            totalParcelas: totalParcelasPorConta.get(p.contaPagarId) || 1,
            vencimento: ymd(p.dataVencimento),
            fornecedor: cp?.fornecedor?.nomeFantasia || cp?.fornecedor?.razaoSocial || null,
            descricao: cp?.descricao || null,
            numeroNota: cp?.numeroNota || null,
            categoria: cp?.categoriaDespesa?.nome ?? cp?.categoria ?? null,
            metodoPagamentoCA: cp?.metodoPagamentoCA || null,
            origem: cp?.origem || null,
            vaiAoCA: !!(cp?.statusEnvioCA && cp.statusEnvioCA !== 'NAO_ENVIAR')
        };
    }).filter((t) => t.saldo > 0);
    if (filtraValor) {
        titulos = titulos.filter((t) => Math.abs(t.saldo - alvo) <= margem);
    }
    // Sem `de` (janela aberta no passado) a lista pode passar de LIMITE: o corte tem que preservar os
    // títulos MAIS PRÓXIMOS da data de referência, não os mais antigos por vencimento.
    // Referência = `referencia` (data da linha do extrato) se vier; senão `ate`; senão hoje.
    // Empate de distância: vencidos (antes da referência) vêm antes dos futuros; depois vencimento asc.
    // Com `de`, a janela é fechada pelo usuário e a ordem por vencimento (asc) continua.
    if (!venc.gte) {
        const refStr = temReferencia ? String(referencia) : (YMD_RE.test(String(ate)) ? String(ate) : ymd(new Date()));
        const ref = Date.parse(`${refStr}T12:00:00Z`);
        const venc_ms = (t) => Date.parse(`${t.vencimento}T12:00:00Z`);
        titulos = titulos.map((t, i) => ({ t, i, v: venc_ms(t), d: Math.abs(venc_ms(t) - ref) }))
            .sort((a, b) => (a.d - b.d)
                || ((a.v < ref ? 0 : 1) - (b.v < ref ? 0 : 1))
                || (a.v - b.v) || (a.i - b.i))
            .map((x) => x.t);
    }
    const total = titulos.length;
    const somaTotal = round2(titulos.reduce((s, t) => s + t.saldo, 0));
    return { titulos: titulos.slice(0, LIMITE), total, somaTotal, truncado: total > LIMITE || parcelas.length >= TETO_LEITURA };
}

/** Opções dos filtros da tela "vários títulos": condições (com "Não informado"/"Outros") e categorias. */
async function opcoesVarios() {
    // Leve: só tabela local (sem fornecedores nem API do CA).
    const categorias = await prisma.categoriaDespesa.findMany({ select: { id: true, nome: true }, orderBy: { nome: 'asc' } });
    return {
        condicoes: [
            { value: 'BOLETO', label: 'Boleto' },
            { value: 'PIX', label: 'Pix' },
            { value: 'CARTAO', label: 'Cartão' },
            { value: 'OUTROS', label: 'Outros' },
            { value: 'NAO_INFORMADO', label: 'Não informado' }
        ],
        categorias,
        metodosPagamento: contasPagarCaSyncService.METODOS_PAGAMENTO_BAIXA
    };
}

/**
 * Concilia uma linha de DÉBITO com VÁRIOS títulos de uma vez (cada um baixado pelo SALDO
 * inteiro). Se a soma não cobre a linha, ela vira PARCIAL e aceita novas rodadas.
 * Concorrência: títulos travados com FOR UPDATE + updateMany condicionado ao valorConciliado
 * esperado → duplo clique/2 abas geram no máximo 1 baixa por título.
 */
async function conciliarVarios({ lancamentoId, parcelaPagarIds, metodoPagamento, valorConciliadoEsperado, juros = 0, multa = 0, userId, user = null }) {
    const ids = [...new Set((parcelaPagarIds || []).filter(Boolean))].sort();
    if (ids.length === 0) throw erro('Marque ao menos um título.');
    if (ids.length > 300) throw erro('Muitos títulos de uma vez (máximo 300).');
    const esperado = round2(num(valorConciliadoEsperado));
    // juros/multa opcionais (fecham a diferença extrato × boletos); só vão na baixa do ÚLTIMO título
    for (const v of [juros, multa]) {
        if (v !== undefined && v !== null && v !== '' && !Number.isFinite(Number(v))) throw erro('Juros/multa inválido.');
    }
    const jur = round2(Math.max(0, num(juros)));
    const mul = round2(Math.max(0, num(multa)));
    const extras = round2(jur + mul);
    const metodoBody = String(metodoPagamento || '').toUpperCase();
    if (metodoBody && !contasPagarCaSyncService.METODOS_BAIXA_VALIDOS.has(metodoBody)) throw erro('Forma de pagamento inválida.');

    let resultado;
    const criadas = [];
    await prisma.$transaction(async (tx) => {
        // 1) trava os títulos (ordem fixa) — quem chegar depois relê o saldo já baixado
        await tx.$queryRaw`SELECT id FROM parcelas_pagar WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
        await _travarLinha(tx, lancamentoId); // depois dos títulos: mesma ordem dos desfazeres

        const l = await tx.extratoLancamento.findUnique({ where: { id: lancamentoId } });
        if (!l) throw erro('Lançamento do extrato não encontrado.', 404);
        if (l.tipo !== 'DEBITO') throw erro('Vários títulos só vale para saída (débito) do extrato.');
        if (!['PENDENTE', 'PARCIAL'].includes(l.status)) throw erro('Este lançamento já foi conciliado, ignorado ou transferido — recarregue a tela.');
        const jaConciliado = round2(num(l.valorConciliado));
        if (Math.abs(jaConciliado - esperado) > 0.009) throw erro('Este lançamento mudou desde que você abriu a tela (outra pessoa conciliou?). Recarregue e confira.');
        const falta = round2(num(l.valor) - jaConciliado);
        if (falta < 0.01) throw erro('Este lançamento já está totalmente conciliado.');

        const parcelas = await tx.parcelaPagar.findMany({
            where: { id: { in: ids } },
            include: {
                pagamentos: { where: { estornado: false }, select: { valorPago: true, desconto: true, estornado: true } },
                contaPagar: { select: { statusEnvioCA: true, metodoPagamentoCA: true, descricao: true } }
            }
        });
        if (parcelas.length !== ids.length) throw erro('Um dos títulos não foi encontrado.', 404);
        const ruim = parcelas.find((p) => !['PENDENTE', 'PARCIAL'].includes(p.status));
        if (ruim) throw erro('Um dos títulos já foi pago ou cancelado — recarregue a lista.');
        const aloc = parcelas.map((p) => ({ p, saldo: saldoParcelaPagar(p) }));
        if (aloc.some((a) => a.saldo <= 0)) throw erro('Um dos títulos já não tem saldo em aberto — recarregue a lista.');
        const soma = round2(aloc.reduce((s, a) => s + a.saldo, 0));
        if (round2(soma + extras) > falta + 0.01) {
            throw erro(`Passou do valor: os títulos marcados somam R$ ${brl(soma)}${extras > 0 ? ` + juros/multa R$ ${brl(extras)}` : ''} e faltam só R$ ${brl(falta)} neste lançamento.`);
        }
        if (extras > 0 && Math.abs(round2(soma + extras) - falta) > 0.01) {
            throw erro(`Com juros/multa o total precisa fechar a linha: títulos R$ ${brl(soma)} + juros/multa R$ ${brl(extras)} = R$ ${brl(round2(soma + extras))}, mas faltam R$ ${brl(falta)}. Ajuste os valores de juros/multa.`);
        }
        // juros/multa vão no título de maior vencimento (padrão do conciliarUnificado)
        const ultimoId = [...aloc].sort((x, y) => ymd(x.p.dataVencimento).localeCompare(ymd(y.p.dataVencimento)) || String(x.p.id).localeCompare(String(y.p.id))).pop().p.id;
        // forma de pagamento: a do próprio título; se não tiver, a escolhida na tela
        const formas = new Map();
        for (const a of aloc) {
            const doTitulo = a.p.contaPagar?.metodoPagamentoCA;
            const forma = (doTitulo && contasPagarCaSyncService.METODOS_BAIXA_VALIDOS.has(doTitulo)) ? doTitulo : (metodoBody || null);
            if (!forma) throw erro('Há título sem condição de pagamento cadastrada: escolha a forma de pagamento para a baixa.');
            formas.set(a.p.id, forma);
        }

        // 2) reserva a linha (guarda contra duplo clique): só passa quem viu o mesmo valorConciliado
        const novoTotal = round2(jaConciliado + soma + extras);
        const fechou = round2(num(l.valor) - novoTotal) < 0.01;
        const novoStatus = fechou ? 'CONCILIADO' : 'PARCIAL';
        const r = await tx.extratoLancamento.updateMany({
            where: { id: lancamentoId, status: { in: ['PENDENTE', 'PARCIAL'] }, valorConciliado: jaConciliado },
            data: { status: novoStatus, valorConciliado: novoTotal, conciliadoAuto: false, conciliadoPorId: userId || null, conciliadoEm: new Date() }
        });
        if (r.count === 0) throw erro('O lançamento mudou enquanto você conciliava — recarregue a tela e confira.');

        // 3) baixas (saldo inteiro de cada título)
        for (const a of aloc) {
            const naCA = !!(a.p.contaPagar?.statusEnvioCA && a.p.contaPagar.statusEnvioCA !== 'NAO_ENVIAR');
            const pag = await tx.pagamentoParcelaPagar.create({
                data: {
                    parcelaPagarId: a.p.id,
                    valorPago: a.saldo,
                    juros: a.p.id === ultimoId ? jur : 0,
                    multa: a.p.id === ultimoId ? mul : 0,
                    desconto: 0,
                    dataPagamento: new Date(l.data),
                    formaPagamento: formas.get(a.p.id),
                    contaFinanceiraCaId: l.contaFinanceiraCaId, // o banco do extrato é a verdade
                    statusEnvioCA: naCA ? 'ENVIAR' : 'NAO_ENVIAR',
                    origem: 'MANUAL',
                    observacao: 'Baixa dada pela conciliação bancária.',
                    registradoPorId: userId || null
                }
            });
            criadas.push({ pagamentoId: pag.id, parcelaPagarId: a.p.id, valor: a.saldo, juros: a.p.id === ultimoId ? jur : 0, multa: a.p.id === ultimoId ? mul : 0 });
            await contasPagarCaSyncService.recalcularParcelaEConta(tx, a.p.id);
        }
        const grupo = await tx.conciliacaoGrupo.create({
            data: {
                contaFinanceiraCaId: l.contaFinanceiraCaId,
                tipo: 'DEBITO',
                valor: round2(soma + extras),
                valorBaixas: round2(soma + extras),
                diferenca: 0,
                extratoParcialId: lancamentoId,
                criadoPorId: userId || null
            }
        });
        await tx.conciliacaoGrupoItem.createMany({
            data: criadas.map((c) => ({ grupoId: grupo.id, pagamentoParcelaPagarId: c.pagamentoId }))
        });
        resultado = { status: novoStatus, valorConciliado: novoTotal, falta: Math.max(0, round2(num(l.valor) - novoTotal)), soma: round2(soma + extras), juros: jur, multa: mul, grupoId: grupo.id };
    }, { timeout: 20000, maxWait: 10000 });

    await _audit('CONCILIACAO_VARIOS', 'ExtratoLancamento', lancamentoId, {
        grupoId: resultado.grupoId, titulos: criadas, somaRodada: resultado.soma, juros: resultado.juros, multa: resultado.multa, statusResultante: resultado.status
    }, user || (userId ? { id: userId } : null));

    return {
        ok: true,
        status: resultado.status,
        valorConciliado: resultado.valorConciliado,
        falta: resultado.falta,
        message: resultado.status === 'CONCILIADO'
            ? `Conciliado! ${criadas.length} título(s) baixado(s).`
            : `Conciliado em parte: ${criadas.length} título(s) baixado(s). Ainda faltam R$ ${brl(resultado.falta)}.`
    };
}

/** Títulos já conciliados (rodadas) de uma linha — alimenta o bloco "Já conciliado" da tela. */
async function parciaisDaLinha({ lancamentoId }) {
    const l = await prisma.extratoLancamento.findUnique({ where: { id: lancamentoId } });
    if (!l) throw erro('Lançamento do extrato não encontrado.', 404);
    const grupos = await prisma.conciliacaoGrupo.findMany({
        where: { extratoParcialId: lancamentoId },
        orderBy: { criadoEm: 'asc' },
        select: { id: true, criadoEm: true, criadoPorId: true, itens: { select: { pagamentoParcelaPagarId: true } } }
    });
    const idsPag = grupos.flatMap((g) => g.itens.map((i) => i.pagamentoParcelaPagarId)).filter(Boolean);
    const [pags, usuarios] = await Promise.all([
        idsPag.length ? prisma.pagamentoParcelaPagar.findMany({
            where: { id: { in: idsPag } },
            select: {
                id: true, valorPago: true, juros: true, multa: true, estornado: true, parcelaPagarId: true,
                parcelaPagar: {
                    select: { contaPagar: { select: { descricao: true, fornecedor: { select: { razaoSocial: true, nomeFantasia: true } } } } }
                }
            }
        }) : [],
        prisma.vendedor.findMany({ where: { id: { in: [...new Set(grupos.map((g) => g.criadoPorId).filter(Boolean))] } }, select: { id: true, nome: true } })
    ]);
    const pagPorId = new Map(pags.map((p) => [p.id, p]));
    const nomePorId = new Map(usuarios.map((u) => [u.id, u.nome]));
    const titulos = [];
    for (const g of grupos) {
        for (const it of g.itens) {
            const p = pagPorId.get(it.pagamentoParcelaPagarId);
            if (!p || p.estornado) continue;
            const cp = p.parcelaPagar?.contaPagar;
            titulos.push({
                pagamentoId: p.id,
                grupoId: g.id,
                parcelaPagarId: p.parcelaPagarId,
                fornecedor: cp?.fornecedor?.nomeFantasia || cp?.fornecedor?.razaoSocial || null,
                descricao: cp?.descricao || null,
                valor: round2(num(p.valorPago) + num(p.juros) + num(p.multa)),
                conciliadoEm: g.criadoEm,
                conciliadoPor: nomePorId.get(g.criadoPorId) || null
            });
        }
    }
    const jaConc = round2(num(l.valorConciliado));
    return { valor: num(l.valor), valorConciliado: jaConc, falta: Math.max(0, round2(num(l.valor) - jaConc)), status: l.status, titulos };
}

/**
 * Desfaz UM título de uma conciliação parcial: estorna a baixa que a conciliação criou
 * (idempotente), tira o item da rodada e recalcula a linha (PENDENTE/PARCIAL).
 * NÃO chama desconciliarPorBaixa (aqui o vínculo é tratado por inteiro).
 */
async function desfazerTitulo({ lancamentoId, pagamentoId, user = null }) {
    if (!pagamentoId) throw erro('Informe o título (pagamentoId) a desfazer.');
    let info = null;
    let novo = null;
    const pagPre = await prisma.pagamentoParcelaPagar.findUnique({ where: { id: pagamentoId }, select: { parcelaPagarId: true } });
    await prisma.$transaction(async (tx) => {
        // ordem de locks igual à do conciliarVarios: título primeiro, depois a linha
        if (pagPre?.parcelaPagarId) await tx.$queryRaw`SELECT id FROM parcelas_pagar WHERE id = ${pagPre.parcelaPagarId} FOR UPDATE`;
        await _travarLinha(tx, lancamentoId);
        const item = await tx.conciliacaoGrupoItem.findFirst({
            where: { pagamentoParcelaPagarId: pagamentoId, grupo: { extratoParcialId: lancamentoId } },
            select: { id: true }
        });
        if (!item) throw erro('Este título não faz parte da conciliação deste lançamento (talvez já tenha sido desfeito) — recarregue.');
        const del = await tx.conciliacaoGrupoItem.deleteMany({ where: { id: item.id } });
        if (del.count === 0) throw erro('Este título já foi desfeito — recarregue.');
        const pag = await tx.pagamentoParcelaPagar.findUnique({ where: { id: pagamentoId }, select: { id: true, parcelaPagarId: true, valorPago: true, juros: true, multa: true, estornado: true } });
        info = pag;
        if (pag && !pag.estornado) {
            await tx.pagamentoParcelaPagar.updateMany({
                where: { id: pagamentoId, estornado: false },
                data: { estornado: true, estornadoEm: new Date(), estornadoPorId: user?.id || null }
            });
            await contasPagarCaSyncService.recalcularParcelaEConta(tx, pag.parcelaPagarId);
        }
        novo = await _recalcularLinhaParcialTx(tx, lancamentoId);
    }, { timeout: 20000, maxWait: 10000 });

    await _audit('CONCILIACAO_TITULO_DESFEITO', 'ExtratoLancamento', lancamentoId, {
        pagamentoId, parcelaPagarId: info?.parcelaPagarId, valor: round2(num(info?.valorPago) + num(info?.juros) + num(info?.multa)), novoStatus: novo?.status
    }, user);
    return {
        ok: true,
        status: novo?.status,
        valorConciliado: novo?.valorConciliado,
        falta: novo?.falta,
        message: novo?.status === 'PENDENTE'
            ? 'Título desfeito: a baixa foi estornada e o lançamento voltou para pendente.'
            : 'Título desfeito: a baixa foi estornada e o título voltou para "em aberto".'
    };
}

/**
 * Baixas do app DISPONÍVEIS (não conciliadas) na conta/período, para o modal
 * de conciliação em grupo. tipo CREDITO → recebimentos; DEBITO → pagamentos.
 *
 * Com `busca`, procura TAMBÉM nas OUTRAS contas: uma baixa lançada no banco
 * errado (ex.: despesa baixada "no Sicoob" mas o dinheiro saiu da Conta PJ)
 * fica invisível na conta certa — aqui ela aparece marcada com o banco em que
 * está (`outraConta`), para o usuário corrigir e conciliar.
 */
async function baixasDisponiveis({ contaFinanceiraCaId, de, ate, tipo, busca }) {
    const [pools, usados] = await Promise.all([carregarPools(contaFinanceiraCaId, de, ate), idsUsados(contaFinanceiraCaId)]);
    const pool = tipo === 'CREDITO' ? pools.entradas : pools.saidas;
    const daConta = pool
        .filter((p) => !usados.has(p.id))
        .sort((a, b) => b.data.localeCompare(a.data));

    const termo = String(busca || '').trim();
    if (!termo) return daConta;

    // Busca nas outras contas (só com termo — não carrega o histórico todo)
    const gte = dataSP(somaDias(de, -3));
    const lte = dataSP(somaDias(ate, 3));
    const q = _interpretarTermoBusca(termo, String(de || '').slice(0, 4));
    const nomesContas = new Map((await prisma.contaFinanceira.findMany({ select: { id: true, nomeBanco: true } })).map((c) => [c.id, c.nomeBanco]));

    let outras = [];
    if (tipo === 'DEBITO') {
        const orBusca = [
            { parcelaPagar: { contaPagar: { descricao: { contains: termo, mode: 'insensitive' } } } },
            { parcelaPagar: { contaPagar: { numeroNota: { contains: termo, mode: 'insensitive' } } } },
            { parcelaPagar: { contaPagar: { fornecedor: { razaoSocial: { contains: termo, mode: 'insensitive' } } } } },
            { parcelaPagar: { contaPagar: { fornecedor: { nomeFantasia: { contains: termo, mode: 'insensitive' } } } } }
        ];
        if (q.valor != null) orBusca.push({ valorPago: { gte: q.valor - 0.01, lte: q.valor + 0.01 } });
        const regs = await prisma.pagamentoParcelaPagar.findMany({
            where: {
                estornado: false,
                dataPagamento: { gte, lte },
                // 'not' do Prisma EXCLUI null — baixa SEM banco precisa do OR explícito
                AND: [
                    { OR: [{ contaFinanceiraCaId: null }, { contaFinanceiraCaId: { not: contaFinanceiraCaId } }] },
                    { OR: orBusca }
                ]
            },
            select: {
                id: true, valorPago: true, juros: true, multa: true, desconto: true, dataPagamento: true, formaPagamento: true, contaFinanceiraCaId: true,
                parcelaPagar: {
                    select: {
                        numeroParcela: true, valor: true, dataVencimento: true,
                        contaPagar: { select: { descricao: true, numeroNota: true, fornecedor: { select: { razaoSocial: true, nomeFantasia: true } } } }
                    }
                }
            },
            take: 30
        });
        outras = regs.map((p) => {
            const cp = p.parcelaPagar?.contaPagar;
            const nome = cp?.fornecedor?.nomeFantasia || cp?.fornecedor?.razaoSocial || cp?.descricao || 'Despesa';
            return {
                id: p.id,
                valor: round2(num(p.valorPago) + num(p.juros) + num(p.multa)),
                data: ymd(p.dataPagamento),
                label: `${nome}${p.formaPagamento ? ` (${rotuloForma(p.formaPagamento)})` : ''}`,
                outraConta: { id: p.contaFinanceiraCaId, nome: p.contaFinanceiraCaId ? (nomesContas.get(p.contaFinanceiraCaId) || 'conta desconhecida') : 'SEM banco', tipo: 'PAGAR' },
                detalhe: {
                    nome,
                    descricao: cp?.descricao || null,
                    numeroNota: cp?.numeroNota || null,
                    parcela: p.parcelaPagar?.numeroParcela ?? null,
                    vencimento: p.parcelaPagar?.dataVencimento ? ymd(p.parcelaPagar.dataVencimento) : null,
                    valorParcela: num(p.parcelaPagar?.valor),
                    formaPagamento: p.formaPagamento || null
                }
            };
        });
    } else {
        const orBusca = [
            { parcela: { contaReceber: { cliente: { Nome: { contains: termo, mode: 'insensitive' } } } } },
            { parcela: { contaReceber: { cliente: { NomeFantasia: { contains: termo, mode: 'insensitive' } } } } }
        ];
        if (q.inteiro != null) orBusca.push({ parcela: { contaReceber: { pedido: { numero: q.inteiro } } } });
        if (q.valor != null) orBusca.push({ valorRecebido: { gte: q.valor - 0.01, lte: q.valor + 0.01 } });
        const regs = await prisma.pagamentoParcela.findMany({
            where: {
                estornado: false,
                dataPagamento: { gte, lte },
                // 'not' do Prisma EXCLUI null — baixa SEM banco precisa do OR explícito
                AND: [
                    { OR: [{ contaFinanceiraCaId: null }, { contaFinanceiraCaId: { not: contaFinanceiraCaId } }] },
                    { OR: orBusca }
                ]
            },
            select: {
                id: true, valorRecebido: true, dataPagamento: true, formaPagamento: true, contaFinanceiraCaId: true,
                confirmado: true,
                parcela: {
                    select: {
                        numeroParcela: true, valor: true, dataVencimento: true,
                        contaReceber: { select: { origem: true, descricao: true, pedido: { select: { numero: true } }, cliente: { select: { Nome: true, NomeFantasia: true } } } }
                    }
                }
            },
            take: 30
        });
        outras = regs.map((r) => {
            const cli = r.parcela?.contaReceber?.cliente;
            const nome = cli?.NomeFantasia || cli?.Nome || 'Cliente';
            // "Aguardando conciliação" (confirmado:false) é o caso NORMAL desde 09/2026 —
            // Pix comum/cartão informado no Caixa, por design sem conta ainda. "SEM banco"
            // fica reservado ao caso raro: baixa CONFIRMADA mas sem conta financeira
            // configurada (config faltando) — os dois precisam de rótulo diferente para o
            // operador não achar que todo "sem conta" é a mesma coisa.
            const rotuloSemConta = r.confirmado === false ? 'Aguardando conciliação (Pix/cartão informado)' : 'SEM banco';
            return {
                id: r.id,
                valor: round2(num(r.valorRecebido)),
                data: ymd(r.dataPagamento),
                label: `${nome} — parcela ${r.parcela?.numeroParcela ?? '?'}${r.formaPagamento ? ` (${rotuloForma(r.formaPagamento)})` : ''}`,
                confirmado: r.confirmado !== false,
                outraConta: { id: r.contaFinanceiraCaId, nome: r.contaFinanceiraCaId ? (nomesContas.get(r.contaFinanceiraCaId) || 'conta desconhecida') : rotuloSemConta, tipo: 'RECEBER' },
                detalhe: {
                    nome,
                    descricao: _descricaoDoRecebivel(r.parcela?.contaReceber),
                    parcela: r.parcela?.numeroParcela ?? null,
                    vencimento: r.parcela?.dataVencimento ? ymd(r.parcela.dataVencimento) : null,
                    valorParcela: num(r.parcela?.valor),
                    formaPagamento: r.formaPagamento || null
                }
            };
        });
    }
    // Fora as que já estão conciliadas em QUALQUER conta — pelo link 1↔1 OU por grupo
    const idsOutras = outras.map((o) => o.id);
    const [usadasGeral, usadasGrupo] = await Promise.all([
        prisma.extratoLancamento.findMany({
            where: {
                status: 'CONCILIADO',
                ...(tipo === 'CREDITO'
                    ? { pagamentoParcelaId: { in: idsOutras } }
                    : { pagamentoParcelaPagarId: { in: idsOutras } })
            },
            select: { pagamentoParcelaId: true, pagamentoParcelaPagarId: true }
        }),
        prisma.conciliacaoGrupoItem.findMany({
            where: tipo === 'CREDITO'
                ? { pagamentoParcelaId: { in: idsOutras } }
                : { pagamentoParcelaPagarId: { in: idsOutras } },
            select: { pagamentoParcelaId: true, pagamentoParcelaPagarId: true }
        })
    ]);
    const bloqueadas = new Set([...usadasGeral, ...usadasGrupo].map((u) => u.pagamentoParcelaId || u.pagamentoParcelaPagarId));
    return [...daConta, ...outras.filter((o) => !bloqueadas.has(o.id))];
}

/**
 * Corrige a CONTA FINANCEIRA de uma baixa lançada no banco errado (ex.: despesa
 * baixada "no Sicoob" quando o dinheiro saiu da Conta PJ). Atualiza o app e,
 * quando a baixa existe no CA (idBaixaCA), atualiza TAMBÉM lá via PATCH — sem
 * precisar estornar na mão. Devolve aviso quando só o app pôde ser corrigido.
 */
async function corrigirContaBaixa({ tipo, pagamentoId, novaContaId, userId }) {
    if (!novaContaId) throw erro('Informe a conta de destino.');
    const conta = await prisma.contaFinanceira.findUnique({ where: { id: novaContaId }, select: { id: true, nomeBanco: true } });
    if (!conta) throw erro('Conta de destino não encontrada.');

    if (tipo === 'PAGAR') {
        const pg = await prisma.pagamentoParcelaPagar.findUnique({
            where: { id: pagamentoId },
            select: { id: true, estornado: true, idBaixaCA: true, contaFinanceiraCaId: true }
        });
        if (!pg || pg.estornado) throw erro('Baixa não encontrada (ou estornada).');
        let caOk = null;
        if (pg.idBaixaCA) {
            // CA primeiro: se falhar, nada muda (evita app e CA divergirem)
            const baixaCA = await contaAzulService.buscarBaixaFinanceira(pg.idBaixaCA);
            const comp = baixaCA?.valor_composicao || {};
            await contaAzulService.atualizarBaixaFinanceira(pg.idBaixaCA, {
                versao: baixaCA?.versao,
                composicao_valor: { valor_bruto: num(comp.valor_bruto) },
                conta_financeira: novaContaId
            });
            caOk = true;
        }
        await prisma.pagamentoParcelaPagar.update({ where: { id: pg.id }, data: { contaFinanceiraCaId: novaContaId } });
        return {
            message: `Baixa movida para ${conta.nomeBanco} no app.`,
            caAtualizado: !!caOk
        };
    }

    // RECEBER: o ledger não guarda o id da baixa no CA — corrige o app e avisa
    const pg = await prisma.pagamentoParcela.findUnique({
        where: { id: pagamentoId },
        select: {
            id: true, estornado: true, confirmado: true, parcelaId: true,
            parcela: { select: { contaReceber: { select: { origem: true } } } }
        }
    });
    if (!pg || pg.estornado) throw erro('Baixa não encontrada (ou estornada).');
    // Receita avulsa: o banco também está gravado na parcela (é dela que o saldo por conta lê) e só
    // existe esta baixa — move os dois. Nos demais recebimentos a parcela fica como sempre ficou.
    const moverParcela = ehReceitaAvulsa(pg.parcela?.contaReceber);

    // Linha "aguardando conciliação" (Pix comum/cartão informado no Caixa, confirmado:false,
    // sem conta): dar a ela a conta do extrato é a PRÓPRIA confirmação — a partir daqui ela
    // deixa de ser "informada" e vira baixa de verdade, quitando a parcela (regra do dono,
    // 09/2026). Baixa que já tinha conta (caso raro: config faltando) só move de banco, como
    // sempre foi.
    const eraAguardando = pg.confirmado === false;
    await prisma.$transaction(async (tx) => {
        await tx.pagamentoParcela.update({
            where: { id: pg.id },
            data: { contaFinanceiraCaId: novaContaId, ...(eraAguardando ? { confirmado: true } : {}) }
        });
        if (eraAguardando) await recalcularParcelaReceber(tx, pg.parcelaId);
        if (moverParcela) await tx.parcela.update({ where: { id: pg.parcelaId }, data: { contaFinanceiraCaId: novaContaId } });
    }, { timeout: 20000, maxWait: 10000 });

    // Confirmar o Pix/cartão informado pode QUITAR a parcela → cancela boleto/PIX aberto no
    // Asaas (senão o cliente paga em dobro). Fora da transação; nunca lança.
    let asaasCancelados = 0;
    if (eraAguardando) asaasCancelados = await _cancelarAsaasDasParcelasQuitadas([pg.parcelaId], userId);

    // Crédito de pedido ESPECIAL confirmado no extrato do banco: o pedido vira normal (fila de NF-e; NF-e NÃO automática).
    let avisoConversao = '';
    if (eraAguardando) {
        const conv = await converterEspeciaisDasBaixas([pg.id], userId);
        if (conv.length > 0) {
            avisoConversao = ' ' + conv.map((c) => `Pedido ZZ#${c.numeroAntigo ?? '?'} virou #${c.numeroNovo} — emitir NF-e.`).join(' ');
        }
    }

    return {
        message: (eraAguardando
            ? `Confirmado! O Pix/cartão informado no Caixa bateu com o extrato — vinculado a ${conta.nomeBanco} e a parcela foi atualizada.`
            : `Baixa movida para ${conta.nomeBanco} no app.`) + avisoConversao
            + (asaasCancelados > 0 ? ` · ${asaasCancelados} cobrança(s) Asaas cancelada(s)` : ''),
        caAtualizado: false,
        boletosAsaasCancelados: asaasCancelados
    };
}

/**
 * Concilia em GRUPO: N lançamentos do extrato ↔ M baixas do app, soma exata (±R$ 0,01).
 * Todos do mesmo tipo (crédito OU débito) e da mesma conta.
 */
// Motivos aceitos para uma diferença entre o extrato e as baixas do app.
// Não é lista solta: o motivo é auditoria — depois dá para somar quanto foi tarifa,
// quanto foi juros, quanto foi desconto no período.
const MOTIVOS_DIFERENCA = [
    { value: 'TARIFA_BANCARIA', label: 'Tarifa/taxa do banco' },
    { value: 'JUROS_MULTA', label: 'Juros/multa pagos a mais' },
    { value: 'DESCONTO', label: 'Desconto obtido' },
    { value: 'ARREDONDAMENTO', label: 'Arredondamento' },
    { value: 'ERRO_LANCAMENTO', label: 'Erro no lançamento do app' },
    { value: 'OUTRO', label: 'Outro (descrever)' }
];
const MOTIVOS_VALIDOS = new Set(MOTIVOS_DIFERENCA.map((m) => m.value));

// ─────────────────────────────────────────────────────────────
// Conciliar dando baixa numa parcela EM ABERTO (saída)
// ─────────────────────────────────────────────────────────────

const erro = (msg, status = 400) => Object.assign(new Error(msg), { status });

/** Saldo que falta pagar numa parcela a pagar (ledger não estornado: pago + desconto). */
const saldoParcelaPagar = (p) => {
    const quitado = (p.pagamentos || [])
        .filter((pg) => !pg.estornado)
        .reduce((s, pg) => s + num(pg.valorPago) + num(pg.desconto), 0);
    return round2(Math.max(0, num(p.valor) - quitado));
};

/**
 * Parcelas a pagar EM ABERTO, para conciliar uma saída do extrato dando baixa.
 *
 * Modelo do Conta Azul (pedido do usuário): a janela padrão é o VENCIMENTO até
 * ±15 dias da data do pagamento no banco (de/ate, ajustável na tela — pode ser
 * "todo período" omitindo as datas), trazendo TODOS os boletos não conciliados
 * do período, não só os que batem no valor. As que fecham exatamente com o valor
 * do extrato ganham a etiqueta `bate` e vêm primeiro.
 */
async function parcelasPagarEmAberto({ valor, busca, de, ate }) {
    const termo = String(busca || '').trim();
    const temJanela = de && ate && /^\d{4}-\d{2}-\d{2}$/.test(String(de)) && /^\d{4}-\d{2}-\d{2}$/.test(String(ate));
    const q = _interpretarTermoBusca(termo, String(de || '').slice(0, 4));
    const orBusca = [];
    if (termo) {
        orBusca.push({ contaPagar: { descricao: { contains: termo, mode: 'insensitive' } } });
        orBusca.push({ contaPagar: { numeroNota: { contains: termo, mode: 'insensitive' } } });
        orBusca.push({ contaPagar: { fornecedor: { razaoSocial: { contains: termo, mode: 'insensitive' } } } });
        orBusca.push({ contaPagar: { fornecedor: { nomeFantasia: { contains: termo, mode: 'insensitive' } } } });
        if (q.valor != null) orBusca.push({ valor: { gte: q.valor - 0.01, lte: q.valor + 0.01 } });
        if (q.venc) orBusca.push({ dataVencimento: q.venc });
    }
    const parcelas = await prisma.parcelaPagar.findMany({
        where: {
            status: { in: ['PENDENTE', 'PARCIAL'] },
            // Buscando por texto/nota/valor/venc, a janela não corta o resultado
            ...(temJanela && !termo ? { dataVencimento: { gte: dataSP(String(de)), lte: dataSP(String(ate)) } } : {}),
            ...(orBusca.length > 0 ? { OR: orBusca } : {})
        },
        include: {
            pagamentos: { where: { estornado: false }, select: { valorPago: true, desconto: true, estornado: true } },
            contaPagar: {
                select: {
                    descricao: true, numeroNota: true, statusEnvioCA: true,
                    fornecedor: { select: { razaoSocial: true, nomeFantasia: true } }
                }
            }
        },
        orderBy: { dataVencimento: 'desc' },
        take: 500
    });

    const alvo = round2(num(valor));
    return parcelas
        .map((p) => {
            const saldo = saldoParcelaPagar(p);
            const cp = p.contaPagar;
            return {
                id: p.id,
                saldo,
                valorParcela: num(p.valor),
                numeroParcela: p.numeroParcela,
                vencimento: ymd(p.dataVencimento),
                status: p.status,
                fornecedor: cp?.fornecedor?.nomeFantasia || cp?.fornecedor?.razaoSocial || null,
                descricao: cp?.descricao || null,
                numeroNota: cp?.numeroNota || null,
                // Despesa importada do CA (statusEnvioCA=NAO_ENVIAR) não tem para onde empurrar
                // a baixa — ela fica só no app. A tela avisa antes de o usuário confirmar.
                vaiAoCA: !!(cp?.statusEnvioCA && cp.statusEnvioCA !== 'NAO_ENVIAR'),
                bate: Math.abs(saldo - alvo) <= 0.01
            };
        })
        .filter((p) => p.saldo > 0)
        .sort((a, b) => (b.bate - a.bate) || b.vencimento.localeCompare(a.vencimento))
        .slice(0, 60);
}

// ─────────────────────────────────────────────────────────────
// Conciliar dando baixa numa parcela EM ABERTO (entrada/recebimento)
// ─────────────────────────────────────────────────────────────

/** Saldo que falta receber numa parcela (usa os totais da própria parcela, como a baixa manual). */
const saldoParcelaReceber = (p) =>
    round2(Math.max(0, num(p.valor) - num(p.valorPago) - num(p.valorDescontoTotal)));

// Espelho de backend/routes/contasReceber.js (status por recebido+desconto)
const calcStatusParcelaReceber = (valor, valorPago, valorDescontoTotal) => {
    const recebido = num(valorPago) + num(valorDescontoTotal);
    if (recebido <= 0) return 'PENDENTE';
    if (recebido >= num(valor) - 0.01) return 'PAGO';
    return 'PARCIAL';
};
const calcStatusContaReceber = (parcelas) => {
    const total = parcelas.length;
    const pagas = parcelas.filter((p) => p.status === 'PAGO').length;
    const parciais = parcelas.filter((p) => p.status === 'PARCIAL').length;
    const canceladas = parcelas.filter((p) => p.status === 'CANCELADO').length;
    if (pagas + canceladas >= total) return 'QUITADO';
    if (pagas > 0 || parciais > 0) return 'PARCIAL';
    return 'ABERTO';
};

/**
 * Recalcula status da parcela a receber e da conta, dentro de uma transação.
 *
 * `valorPago` soma só `pagamentos` com `confirmado: true` — Pix comum/cartão INFORMADO
 * no Caixa (confirmado:false) fica visível no ledger, mas não quita sozinho (regra do
 * dono, 09/2026). `valorDesconto` não precisa do mesmo filtro: desconto (devolução)
 * nasce sempre confirmado por default, nunca é criado como "aguardando".
 * `aguardandoConciliacao` da conta é recalculada junto, sempre — é o que impede o Caixa
 * de travar no fechamento (ver caixa.js:contaSemPendenciaDeCaixa).
 */
async function recalcularParcelaReceber(tx, parcelaId) {
    const p = await tx.parcela.findUnique({
        where: { id: parcelaId },
        include: { pagamentos: { where: { estornado: false }, select: { valorRecebido: true, valorDesconto: true, confirmado: true } } }
    });
    if (!p) return;
    const confirmados = p.pagamentos.filter((x) => x.confirmado !== false);
    const valorPago = round2(confirmados.reduce((s, x) => s + num(x.valorRecebido), 0));
    const valorDescontoTotal = round2(p.pagamentos.reduce((s, x) => s + num(x.valorDesconto), 0));
    const status = p.status === 'CANCELADO' ? 'CANCELADO' : calcStatusParcelaReceber(p.valor, valorPago, valorDescontoTotal);
    const ultimo = p.pagamentos.length > 0;
    await tx.parcela.update({
        where: { id: parcelaId },
        data: {
            status, valorPago, valorDescontoTotal,
            dataPagamento: status === 'PAGO' ? new Date() : (status === 'PARCIAL' ? undefined : null)
        }
    });
    const todas = await tx.parcela.findMany({ where: { contaReceberId: p.contaReceberId }, select: { id: true, status: true } });
    const atualizadas = todas.map((x) => (x.id === parcelaId ? { ...x, status } : x));
    const pendenteAguardando = await tx.pagamentoParcela.count({
        where: { estornado: false, confirmado: false, parcela: { contaReceberId: p.contaReceberId } }
    });
    await tx.contaReceber.update({
        where: { id: p.contaReceberId },
        data: { status: calcStatusContaReceber(atualizadas), aguardandoConciliacao: pendenteAguardando > 0 }
    });
}

/**
 * Interpreta o termo de busca dos modais: texto (nome), número inteiro (pedido/NF),
 * valor em reais ("330,10" / "330.10" / "1.234,56") e data de vencimento
 * ("09/07" ou "09/07/2026"). Devolve as formas possíveis do termo.
 */
function _interpretarTermoBusca(termo, anoRef) {
    const t = String(termo || '').trim();
    const out = { texto: t || null, inteiro: null, valor: null, venc: null };
    if (!t) return out;
    if (/^\d+$/.test(t)) out.inteiro = Number(t);
    if (/^\d{1,3}(\.\d{3})*,\d{2}$/.test(t)) out.valor = Number(t.replace(/\./g, '').replace(',', '.'));
    else if (/^\d+[.,]\d{1,2}$/.test(t)) out.valor = Number(t.replace(',', '.'));
    const mData = t.match(/^(\d{2})\/(\d{2})(?:\/(\d{4}))?$/);
    if (mData) {
        const ano = mData[3] || String(anoRef || new Date().getFullYear());
        const ymdStr = `${ano}-${mData[2]}-${mData[1]}`;
        if (!isNaN(new Date(`${ymdStr}T12:00:00`).getTime())) {
            out.venc = { gte: dataSP(ymdStr), lte: new Date(dataSP(ymdStr).getTime() + 24 * 3600 * 1000) };
        }
    }
    return out;
}

/**
 * Contas a RECEBER em aberto, para conciliar uma ENTRADA do extrato (PIX/transferência
 * que caiu no banco/Asaas) dando a baixa ali mesmo — espelho de parcelasPagarEmAberto.
 * Janela de VENCIMENTO ±dias (ajustável na tela); as que fecham com o valor do extrato
 * ganham `bate` e vêm primeiro. Busca por: razão/fantasia do cliente, nº do PEDIDO,
 * nº da NF-e, VALOR ("330,10") e DATA de vencimento ("09/07" ou "09/07/2026").
 */
async function parcelasReceberEmAberto({ valor, busca, de, ate }) {
    const termo = String(busca || '').trim();
    const temJanela = de && ate && /^\d{4}-\d{2}-\d{2}$/.test(String(de)) && /^\d{4}-\d{2}-\d{2}$/.test(String(ate));
    const q = _interpretarTermoBusca(termo, String(de || '').slice(0, 4));
    const orBusca = [];
    if (termo) {
        orBusca.push({ contaReceber: { cliente: { Nome: { contains: termo, mode: 'insensitive' } } } });
        orBusca.push({ contaReceber: { cliente: { NomeFantasia: { contains: termo, mode: 'insensitive' } } } });
        if (q.inteiro != null) {
            orBusca.push({ contaReceber: { pedido: { numero: q.inteiro } } });
            orBusca.push({ contaReceber: { pedido: { nfeNumero: q.inteiro } } });
        }
        if (q.valor != null) orBusca.push({ valor: { gte: q.valor - 0.01, lte: q.valor + 0.01 } });
        if (q.venc) orBusca.push({ dataVencimento: q.venc });
    }
    const parcelas = await prisma.parcela.findMany({
        where: {
            status: { in: ['PENDENTE', 'PARCIAL', 'ABERTO'] },
            contaReceber: { status: { notIn: ['CANCELADO'] }, AND: [CONTA_SEM_PEDIDO_CANCELADO] },
            // Com busca por pedido/NF/valor/venc o usuário quer ACHAR — a janela não corta
            ...(temJanela && !termo ? { dataVencimento: { gte: dataSP(String(de)), lte: dataSP(String(ate)) } } : {}),
            ...(orBusca.length > 0 ? { OR: orBusca } : {})
        },
        select: {
            id: true, numeroParcela: true, valor: true, valorPago: true, valorDescontoTotal: true,
            status: true, dataVencimento: true,
            contaReceber: {
                select: {
                    aguardandoConciliacao: true,
                    cliente: { select: { Nome: true, NomeFantasia: true } },
                    pedido: { select: { numero: true, nfeNumero: true } }
                }
            }
        },
        orderBy: { dataVencimento: 'desc' },
        take: 500
    });

    const alvo = round2(num(valor));
    return parcelas
        .map((p) => {
            const saldo = saldoParcelaReceber(p);
            const cli = p.contaReceber?.cliente;
            return {
                id: p.id,
                saldo,
                valorParcela: num(p.valor),
                numeroParcela: p.numeroParcela,
                vencimento: ymd(p.dataVencimento),
                status: p.status,
                cliente: cli?.NomeFantasia || cli?.Nome || 'Cliente',
                pedido: p.contaReceber?.pedido?.numero || null,
                nf: p.contaReceber?.pedido?.nfeNumero || null,
                // Pix comum/cartão informado no Caixa aguardando a Conciliação confirmar
                // (09/2026) — a ConciliacaoBancariaPage usa isto para destacar/priorizar
                // a linha na seção "Contas a receber em aberto".
                aguardandoConciliacao: p.contaReceber?.aguardandoConciliacao === true,
                bate: Math.abs(saldo - alvo) <= 0.01
            };
        })
        .filter((p) => p.saldo > 0)
        .sort((a, b) => (b.bate - a.bate) || b.vencimento.localeCompare(a.vencimento))
        .slice(0, 60);
}

/**
 * Depois de dar baixa em contas a receber pela conciliação (PIX/transferência direto na
 * chave da empresa), o boleto/PIX que ficou em aberto no Asaas precisa morrer — senão o
 * cliente ainda pode pagá-lo (pagamento em dobro). Mesma regra do Caixa e do Contas a
 * Receber: só cancela se a parcela FICOU QUITADA (baixa parcial não cancela) e, se a conta
 * do pedido ficou QUITADA, varre também as cobranças do pedido (PIX de entrega nasce sem
 * parcela). `cancelarCobrancasDa*` só toca cobranças PENDENTE/EXPIRADO — a cobrança RECEBIDA
 * que originou o crédito (fluxo _conciliarPorRefAsaas) fica de fora pelo filtro de status.
 *
 * Roda FORA da transação (rede). Melhor esforço: NUNCA lança — falha do Asaas não desfaz a
 * conciliação. Devolve quantas cobranças foram canceladas.
 */
async function _cancelarAsaasDasParcelasQuitadas(parcelaIds, userId = null) {
    let canceladas = 0;
    try {
        const ids = [...new Set((parcelaIds || []).filter(Boolean))];
        if (ids.length === 0) return 0;
        const asaasService = require('./asaasService');
        // Quem acionou a conciliação/confirmação (vai para o histórico do pedido). Só o nome é buscado;
        // falha aqui nunca impede o cancelamento — segue sem autor.
        let usuario = null;
        if (userId) {
            try {
                const v = await prisma.vendedor.findUnique({ where: { id: userId }, select: { nome: true } });
                usuario = { id: userId, nome: v?.nome || null };
            } catch (_) { usuario = { id: userId, nome: null }; }
        }
        const parcelas = await prisma.parcela.findMany({
            where: { id: { in: ids } },
            select: { id: true, status: true, contaReceber: { select: { id: true, status: true, pedidoId: true } } }
        });
        const pedidosQuitados = new Set();
        const falhasParcela = new Set(); // paymentIds que o Asaas recusou na varredura da parcela
        for (const p of parcelas) {
            if (p.status !== 'PAGO') continue; // parcial/aguardando: o cliente ainda vai pagar o saldo
            try {
                const r = await asaasService.cancelarCobrancasDaParcela(p.id, 'baixa pela conciliação bancária', { usuario });
                canceladas += r?.canceladas || 0;
                if (r?.erros?.length) {
                    r.erros.forEach((x) => x.paymentId && falhasParcela.add(x.paymentId));
                    console.error(`[Conciliacao] Asaas não cancelou cobrança da parcela ${p.id} (baixa já efetivada):`, r.erros.map((x) => x.erro).join('; '));
                }
            } catch (e) {
                console.error(`[Conciliacao] Falha ao cancelar cobrança Asaas da parcela ${p.id} (baixa já efetivada):`, e.message);
            }
            if (p.contaReceber?.status === 'QUITADO' && p.contaReceber.pedidoId) pedidosQuitados.add(p.contaReceber.pedidoId);
        }
        for (const pedidoId of pedidosQuitados) {
            try {
                // Evita DELETE repetido: se a varredura da parcela já cancelou (status local virou
                // CANCELADO) ou já foi recusada pelo Asaas, não há nada novo para o pedido — só o
                // QR PIX de entrega (sem parcela) ainda aberto justifica a 2ª varredura.
                // Falha na consulta → segue e varre (a função do Asaas é idempotente).
                try {
                    const abertas = await prisma.cobrancaAsaas.findMany({
                        where: { pedidoId, status: { in: ['PENDENTE', 'EXPIRADO'] } },
                        select: { asaasPaymentId: true }
                    });
                    if (abertas.every((c) => falhasParcela.has(c.asaasPaymentId))) continue;
                } catch (_) { /* segue e varre */ }
                const r = await asaasService.cancelarCobrancasDoPedido(pedidoId, 'conta quitada pela conciliação bancária', { usuario });
                canceladas += r?.canceladas || 0;
                if (r?.erros?.length) {
                    console.error(`[Conciliacao] Asaas não cancelou cobrança do pedido ${pedidoId} (baixa já efetivada):`, r.erros.map((x) => x.erro).join('; '));
                }
            } catch (e) {
                console.error(`[Conciliacao] Falha ao cancelar cobrança Asaas do pedido ${pedidoId} (baixa já efetivada):`, e.message);
            }
        }
    } catch (e) {
        console.error('[Conciliacao] Falha na varredura de cancelamento Asaas (baixa já efetivada):', e.message);
    }
    return canceladas;
}

/**
 * A AÇÃO ÚNICA da conciliação: "este(s) lançamento(s) do banco é(são) ISTO no sistema".
 *
 * Aceita, em qualquer combinação:
 *   - `parcelaPagarIds`: boletos EM ABERTO do Contas a Pagar (só saída) → a baixa é
 *     criada aqui, com a data e o banco do extrato, e entra na fila do CA;
 *   - `pagamentoIds`: baixas JÁ registradas no app → só são amarradas;
 *   - `lancamentoIds`: um ou mais lançamentos do extrato (2 PIX pagando 1 boleto).
 *
 * Regras de valor:
 *   - disponível = extrato − baixas existentes − juros − multa;
 *   - os boletos são pagos por ordem de vencimento; todos menos o último devem ser
 *     cobertos por inteiro; o último pode ficar PARCIAL (sobra saldo) ou ser quitado
 *     com `desconto`;
 *   - sem boletos envolvidos, sobra/falta é `diferença` e exige motivo declarado
 *     (tarifa, juros, desconto…) — gravado no grupo, exibido na linha.
 *
 * Vínculo: 1 lançamento ↔ 1 pagamento sem diferença usa o link direto; qualquer
 * outra combinação vira ConciliacaoGrupo.
 */
async function conciliarUnificado({
    lancamentoIds, parcelaPagarIds, parcelaReceberIds, pagamentoIds, metodoPagamento,
    juros = 0, multa = 0, desconto = 0, motivoDiferenca, obsDiferenca,
    difTarifa = 0, difJuros = 0, difDesconto = 0, userId
}) {
    const idsLanc = [...new Set(lancamentoIds || [])];
    const idsParcPagar = [...new Set(parcelaPagarIds || [])];
    const idsParcReceber = [...new Set(parcelaReceberIds || [])];
    const idsPag = [...new Set(pagamentoIds || [])];
    if (idsLanc.length === 0) throw erro('Escolha ao menos um lançamento do extrato.');

    const lancs = await prisma.extratoLancamento.findMany({ where: { id: { in: idsLanc } } });
    if (lancs.length !== idsLanc.length) throw erro('Lançamento do extrato não encontrado.', 404);
    const contaFinanceiraCaId = lancs[0].contaFinanceiraCaId;
    const tipo = lancs[0].tipo;
    if (lancs.some((l) => l.contaFinanceiraCaId !== contaFinanceiraCaId)) throw erro('Todos os lançamentos precisam ser da mesma conta.');
    if (lancs.some((l) => l.status !== 'PENDENTE')) throw erro('Um dos lançamentos já foi conciliado ou ignorado — recarregue a tela.');
    if (lancs.some((l) => l.tipo !== tipo)) throw erro('Não misture entradas e saídas na mesma conciliação.');
    // Cada sentido só aceita a sua "conta em aberto": entrada → conta a receber; saída → boleto a pagar.
    if (tipo === 'CREDITO' && idsParcPagar.length > 0) throw erro('Boleto a pagar não entra numa entrada do extrato.');
    if (tipo === 'DEBITO' && idsParcReceber.length > 0) throw erro('Conta a receber não entra numa saída do extrato.');
    // idsParc = as parcelas em aberto do sentido certo (a pagar p/ saída, a receber p/ entrada).
    const idsParc = tipo === 'CREDITO' ? idsParcReceber : idsParcPagar;
    if (idsParc.length === 0 && idsPag.length === 0) throw erro('Escolha ao menos uma conta em aberto ou uma baixa já registrada.');

    const somaExtrato = round2(lancs.reduce((s, l) => s + num(l.valor), 0));
    if (somaExtrato <= 0) throw erro('A soma do extrato precisa ser maior que zero.');

    // ── Baixas JÁ registradas: existem, não estornadas, mesma conta, livres ──
    const usados = await idsUsados(contaFinanceiraCaId);
    let existentes = [];
    if (idsPag.length > 0) {
        existentes = tipo === 'CREDITO'
            ? await prisma.pagamentoParcela.findMany({
                where: { id: { in: idsPag } },
                select: { id: true, estornado: true, contaFinanceiraCaId: true, valorRecebido: true }
            })
            : await prisma.pagamentoParcelaPagar.findMany({
                where: { id: { in: idsPag } },
                select: { id: true, estornado: true, contaFinanceiraCaId: true, valorPago: true, juros: true, multa: true }
            });
        if (existentes.length !== idsPag.length) throw erro('Baixa do app não encontrada.');
        if (existentes.some((b) => b.estornado)) throw erro('Uma das baixas escolhidas foi estornada.');
        if (existentes.some((b) => b.contaFinanceiraCaId !== contaFinanceiraCaId)) throw erro('Todas as baixas precisam ser da mesma conta do extrato.');
        if (idsPag.some((id) => usados.has(id))) throw erro('Uma das baixas já está conciliada com outro lançamento.');
    }
    const somaExistentes = round2(existentes.reduce((s, b) =>
        s + (tipo === 'CREDITO' ? num(b.valorRecebido) : num(b.valorPago) + num(b.juros) + num(b.multa)), 0));

    // ── Boletos EM ABERTO: validação + rateio do dinheiro que saiu ──
    const jur = round2(Math.max(0, num(juros)));
    const mul = round2(Math.max(0, num(multa)));
    const desc = round2(Math.max(0, num(desconto)));
    let metodo = null;
    let alocacoes = []; // A PAGAR: { parcela, valorPago, juros, multa, desconto, naCA }
    let alocacoesReceber = []; // A RECEBER: { parcela, valorRecebido }
    let sobraUltima = 0;

    // ── ENTRADA: dar baixa em conta(s) a RECEBER em aberto (espelho do a pagar) ──
    if (idsParc.length > 0 && tipo === 'CREDITO') {
        metodo = String(metodoPagamento || '').toUpperCase();
        if (!contasPagarCaSyncService.METODOS_BAIXA_VALIDOS.has(metodo)) throw erro('Escolha a forma de pagamento.');
        if (jur > 0 || mul > 0 || desc > 0) throw erro('Juros/multa/desconto não se aplicam ao dar baixa num recebimento por aqui.');

        const parcelas = await prisma.parcela.findMany({
            where: { id: { in: idsParc } },
            select: { id: true, status: true, valor: true, valorPago: true, valorDescontoTotal: true, dataVencimento: true }
        });
        if (parcelas.length !== idsParc.length) throw erro('Conta a receber não encontrada.', 404);
        if (parcelas.some((p) => p.status === 'PAGO' || p.status === 'CANCELADO')) throw erro('Uma das contas escolhidas já foi paga ou cancelada — recarregue a lista.');

        const disponivel = round2(somaExtrato - somaExistentes);
        if (disponivel <= 0) throw erro('O valor do extrato (menos baixas já marcadas) não sobra nada para as contas escolhidas.');

        // Recebe por ordem de vencimento; só a última pode ficar parcial; excesso vira diferença.
        const ordenadas = parcelas
            .map((p) => ({ p, saldo: saldoParcelaReceber(p), venc: ymd(p.dataVencimento) }))
            .sort((a, b) => a.venc.localeCompare(b.venc));
        if (ordenadas.some((o) => o.saldo <= 0)) throw erro('Uma das contas escolhidas já não tem saldo em aberto.');

        let restante = disponivel;
        ordenadas.forEach((o, i) => {
            const ultima = i === ordenadas.length - 1;
            if (!ultima) {
                if (restante < o.saldo - 0.01) {
                    throw erro(`O valor não alcança todas as contas marcadas: sobram R$ ${restante.toFixed(2)} para uma conta de R$ ${o.saldo.toFixed(2)}. Desmarque alguma.`);
                }
                alocacoesReceber.push({ parcela: o.p, valorRecebido: o.saldo });
                restante = round2(restante - o.saldo);
            } else {
                const recebe = round2(Math.min(restante, o.saldo));
                alocacoesReceber.push({ parcela: o.p, valorRecebido: recebe });
                sobraUltima = round2(o.saldo - recebe);
                restante = round2(restante - recebe);
            }
        });
    } else if (idsParc.length > 0) {
        // ── SAÍDA: dar baixa em boleto(s) a PAGAR em aberto ──
        metodo = String(metodoPagamento || '').toUpperCase();
        if (!contasPagarCaSyncService.METODOS_BAIXA_VALIDOS.has(metodo)) throw erro('Escolha a forma de pagamento.');

        const parcelas = await prisma.parcelaPagar.findMany({
            where: { id: { in: idsParc } },
            include: {
                pagamentos: { where: { estornado: false }, select: { valorPago: true, desconto: true, estornado: true } },
                contaPagar: { select: { statusEnvioCA: true, descricao: true } }
            }
        });
        if (parcelas.length !== idsParc.length) throw erro('Boleto (parcela a pagar) não encontrado.', 404);
        if (parcelas.some((p) => p.status === 'PAGO' || p.status === 'CANCELADO')) throw erro('Um dos boletos escolhidos já foi pago ou cancelado — recarregue a lista.');

        const disponivel = round2(somaExtrato - somaExistentes - jur - mul);
        if (disponivel <= 0) throw erro('O valor do extrato (menos juros/multa e baixas já marcadas) não sobra nada para pagar os boletos escolhidos.');

        // Paga por ordem de vencimento; só o último pode ficar parcial.
        const ordenadas = parcelas
            .map((p) => ({ p, saldo: saldoParcelaPagar(p), venc: ymd(p.dataVencimento) }))
            .sort((a, b) => a.venc.localeCompare(b.venc));
        if (ordenadas.some((o) => o.saldo <= 0)) throw erro('Um dos boletos escolhidos já não tem saldo em aberto.');

        let restante = disponivel;
        ordenadas.forEach((o, i) => {
            const ultima = i === ordenadas.length - 1;
            const naCA = !!(o.p.contaPagar.statusEnvioCA && o.p.contaPagar.statusEnvioCA !== 'NAO_ENVIAR');
            if (!ultima) {
                if (restante < o.saldo - 0.01) {
                    throw erro(`O valor não alcança todos os boletos marcados: depois de pagar os primeiros, sobram R$ ${restante.toFixed(2)} para um boleto de R$ ${o.saldo.toFixed(2)}. Desmarque algum.`);
                }
                alocacoes.push({ parcela: o.p, valorPago: o.saldo, juros: 0, multa: 0, desconto: 0, naCA });
                restante = round2(restante - o.saldo);
            } else {
                if (restante > o.saldo - desc + 0.01) {
                    throw erro(`Saiu mais dinheiro (R$ ${restante.toFixed(2)}) do que o último boleto tem em aberto (R$ ${round2(o.saldo - desc).toFixed(2)}). O excedente é juros/multa? Informe nos campos.`);
                }
                // juros/multa/desconto ficam no pagamento do último boleto (é onde o valor fecha)
                alocacoes.push({ parcela: o.p, valorPago: restante, juros: jur, multa: mul, desconto: desc, naCA });
                sobraUltima = round2(o.saldo - desc - restante);
                restante = 0;
            }
        });
    } else if (jur > 0 || mul > 0 || desc > 0) {
        throw erro('Juros/multa/desconto só se aplicam quando há boleto em aberto sendo baixado.');
    }

    // ── Diferença (só existe no caso puro-existentes; com boletos o rateio fecha em 0) ──
    const somaCriadas = round2(
        alocacoes.reduce((s, a) => s + a.valorPago + a.juros + a.multa, 0) +
        alocacoesReceber.reduce((s, a) => s + a.valorRecebido, 0)
    );
    const diferenca = round2(somaExtrato - somaExistentes - somaCriadas);
    const temDiferenca = Math.abs(diferenca) > 0.01;
    const motivo = String(motivoDiferenca || '').toUpperCase();
    const obs = String(obsDiferenca || '').trim();

    // DECOMPOSIÇÃO da diferença (só entrada): banco = sistema + juros/multa − tarifa − desconto.
    // Cobre o caso real "boleto com juros E tarifa" (ex.: +16,64 de juros − 1,50 de tarifa
    // = diferença de +15,14). A tarifa decomposta também GERA a despesa da tarifa.
    const dec = {
        tarifa: round2(Math.max(0, num(difTarifa))),
        juros: round2(Math.max(0, num(difJuros))),
        desconto: round2(Math.max(0, num(difDesconto)))
    };
    const temDecomposicao = tipo === 'CREDITO' && (dec.tarifa > 0 || dec.juros > 0 || dec.desconto > 0);
    if (temDiferenca && temDecomposicao) {
        if (Math.abs(round2(dec.juros - dec.tarifa - dec.desconto) - diferenca) > 0.01) {
            throw erro(`A decomposição não fecha: juros R$ ${dec.juros.toFixed(2)} − tarifa R$ ${dec.tarifa.toFixed(2)} − desconto R$ ${dec.desconto.toFixed(2)} deveria dar a diferença de R$ ${diferenca.toFixed(2)}.`);
        }
    } else if (temDiferenca) {
        if (!MOTIVOS_VALIDOS.has(motivo)) {
            throw erro(`Banco R$ ${somaExtrato.toFixed(2)} × sistema R$ ${round2(somaExistentes + somaCriadas).toFixed(2)}: diga o que é a diferença de R$ ${Math.abs(diferenca).toFixed(2)} para conciliar.`);
        }
        if (motivo === 'OUTRO' && !obs) throw erro('Descreva a diferença (motivo "Outro").');
    }
    const rotuloMotivo = temDiferenca
        ? (temDecomposicao
            ? [
                dec.juros > 0 ? `Juros/multa recebidos R$ ${dec.juros.toFixed(2)}` : null,
                dec.tarifa > 0 ? `Tarifa do boleto R$ ${dec.tarifa.toFixed(2)}` : null,
                dec.desconto > 0 ? `Desconto R$ ${dec.desconto.toFixed(2)}` : null
            ].filter(Boolean).join(' · ')
            : [MOTIVOS_DIFERENCA.find((m) => m.value === motivo)?.label, obs].filter(Boolean).join(' — '))
        : null;
    // Referências da despesa da tarifa (fora da transação — pode consultar a API do CA)
    const refsTarifa = (temDiferenca && temDecomposicao && dec.tarifa > 0) ? await _referenciasTarifaCA() : null;

    const dataPagamento = new Date(lancs[0].data); // com 2 lançamentos, vale a data do primeiro
    let criadas = [];
    await prisma.$transaction(async (tx) => {
        for (const a of alocacoes) {
            const pag = await tx.pagamentoParcelaPagar.create({
                data: {
                    parcelaPagarId: a.parcela.id,
                    valorPago: a.valorPago,
                    juros: a.juros,
                    multa: a.multa,
                    desconto: a.desconto,
                    dataPagamento,
                    formaPagamento: metodo,
                    contaFinanceiraCaId, // o banco do extrato é a verdade
                    statusEnvioCA: a.naCA ? 'ENVIAR' : 'NAO_ENVIAR',
                    origem: 'MANUAL',
                    observacao: `Baixa dada pela conciliação bancária (${lancs[0].descricao || 'extrato'}).`,
                    registradoPorId: userId || null
                }
            });
            criadas.push(pag.id);
            await contasPagarCaSyncService.recalcularParcelaEConta(tx, a.parcela.id);
        }
        for (const a of alocacoesReceber) {
            const pag = await tx.pagamentoParcela.create({
                data: {
                    parcelaId: a.parcela.id,
                    valorRecebido: a.valorRecebido,
                    valorDesconto: 0,
                    origem: 'CONCILIACAO',
                    dataPagamento,
                    formaPagamento: metodo,
                    contaFinanceiraCaId, // o banco do extrato é a verdade
                    observacao: `Baixa dada pela conciliação bancária (${lancs[0].descricao || 'extrato'}).`,
                    registradoPorId: userId || null
                }
            });
            criadas.push(pag.id);
            await recalcularParcelaReceber(tx, a.parcela.id);
        }

        const todosPagIds = [...idsPag, ...criadas];
        if (idsLanc.length === 1 && todosPagIds.length === 1 && !temDiferenca) {
            // Caso simples: link direto 1↔1 (guarda contra duplo clique)
            const r = await tx.extratoLancamento.updateMany({
                where: { id: idsLanc[0], status: 'PENDENTE' },
                data: {
                    status: 'CONCILIADO',
                    conciliadoAuto: false,
                    conciliadoPorId: userId || null,
                    conciliadoEm: new Date(),
                    ...(tipo === 'CREDITO' ? { pagamentoParcelaId: todosPagIds[0] } : { pagamentoParcelaPagarId: todosPagIds[0] })
                }
            });
            if (r.count === 0) throw erro('O lançamento deixou de estar pendente — recarregue a tela.');
        } else {
            const grupo = await tx.conciliacaoGrupo.create({
                data: {
                    contaFinanceiraCaId,
                    tipo,
                    valor: somaExtrato,
                    valorBaixas: round2(somaExistentes + somaCriadas),
                    diferenca,
                    motivoDiferenca: rotuloMotivo,
                    criadoPorId: userId || null
                }
            });
            await tx.conciliacaoGrupoItem.createMany({
                data: [
                    ...idsLanc.map((id) => ({ grupoId: grupo.id, extratoLancamentoId: id })),
                    ...todosPagIds.map((id) => (tipo === 'CREDITO'
                        ? { grupoId: grupo.id, pagamentoParcelaId: id }
                        : { grupoId: grupo.id, pagamentoParcelaPagarId: id }))
                ]
            });
            const r = await tx.extratoLancamento.updateMany({
                where: { id: { in: idsLanc }, status: 'PENDENTE' },
                data: { status: 'CONCILIADO', conciliadoAuto: false, conciliadoPorId: userId || null, conciliadoEm: new Date() }
            });
            if (r.count !== idsLanc.length) throw erro('Um dos lançamentos deixou de estar pendente — recarregue e tente de novo.');
            // Tarifa vinda da DECOMPOSIÇÃO → gera a despesa da tarifa (cancelada se desfizer o grupo)
            if (refsTarifa) {
                await _criarDespesaTarifaTx(tx, lancs[0], dec.tarifa, grupo.id, userId, refsTarifa);
            }
        }
    }, { timeout: 30000, maxWait: 10000 });

    // Recebimento que quitou a conta a receber → boleto/PIX ainda aberto no Asaas é cancelado
    // (senão o cliente pode pagar em dobro). Fora da transação; nunca lança.
    let asaasCancelados = 0;
    if (alocacoesReceber.length > 0) {
        asaasCancelados = await _cancelarAsaasDasParcelasQuitadas(alocacoesReceber.map((a) => a.parcela.id), userId);
    }

    // Pedidos ESPECIAIS cujas baixas acabaram de casar com o crédito do extrato viram pedido normal.
    let convertidosEspeciais = [];
    if (tipo === 'CREDITO') convertidosEspeciais = await converterEspeciaisDasBaixas([...idsPag, ...criadas], userId);

    const partes = [];
    if (alocacoes.length > 0) {
        const quitadas = alocacoes.length - (sobraUltima > 0.01 ? 1 : 0);
        if (quitadas > 0) partes.push(`${quitadas} boleto(s) baixado(s)`);
        if (sobraUltima > 0.01) partes.push(`1 baixa parcial (faltam R$ ${sobraUltima.toFixed(2)})`);
        if (alocacoes.some((a) => !a.naCA)) partes.push('despesa importada (antiga)');
    }
    if (alocacoesReceber.length > 0) {
        const quitadas = alocacoesReceber.length - (sobraUltima > 0.01 ? 1 : 0);
        if (quitadas > 0) partes.push(`${quitadas} conta(s) a receber baixada(s)`);
        if (sobraUltima > 0.01) partes.push(`1 baixa parcial (faltam R$ ${sobraUltima.toFixed(2)})`);
    }
    if (idsPag.length > 0) partes.push(`${idsPag.length} baixa(s) já registrada(s) amarrada(s)`);
    if (convertidosEspeciais.length > 0) partes.push(`${convertidosEspeciais.length} pedido(s) especial(is) convertido(s) em pedido com NF (emitir NF-e)`);
    if (temDiferenca) partes.push(`diferença de R$ ${Math.abs(diferenca).toFixed(2)} registrada: ${rotuloMotivo}`);
    if (asaasCancelados > 0) partes.push(`${asaasCancelados} cobrança(s) Asaas cancelada(s)`);
    return { message: `Conciliado! ${partes.join(' · ')}.`, boletosAsaasCancelados: asaasCancelados };
}

// ─────────────────────────────────────────────────────────────
// Criar a despesa que faltava, direto do extrato
// ─────────────────────────────────────────────────────────────

/** 409 que a tela entende: a linha do extrato já não está pendente (duplo clique, outra pessoa, etc.). */
const erroLinhaJaTratada = (msg) => Object.assign(erro(msg, 409), { codigo: 'LINHA_JA_TRATADA' });

/** Competência 'YYYY-MM' ou 'YYYY-MM-DD' → 'YYYY-MM-01' (sempre dia 1); inválida → null. */
function _competenciaDia1(v) {
    const m = String(v || '').trim().match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/);
    if (!m) return null;
    const mes = Number(m[2]);
    if (mes < 1 || mes > 12) return null;
    return `${m[1]}-${m[2]}-01`;
}

/**
 * Acha o fornecedor MAIS ANTIGO com esse documento (compara normalizado — o cadastro antigo
 * pode ter pontuação). Mesmo critério de fornecedorPessoaService.acharFornecedorPorDoc; fica
 * duplicado aqui de propósito (aquele service não exporta o helper e é de outra frente).
 */
async function _acharFornecedorPorDoc(db, doc) {
    const candidatos = await db.fornecedor.findMany({
        where: { cnpjCpf: { contains: doc, mode: 'insensitive' } },
        orderBy: { criadoEm: 'asc' }
    });
    const achado = candidatos.find((f) => normalizarDoc(f.cnpjCpf) === doc);
    if (achado) return achado;
    const todos = await db.fornecedor.findMany({
        where: { cnpjCpf: { not: null } }, orderBy: { criadoEm: 'asc' }, select: { id: true, cnpjCpf: true }
    });
    const hit = todos.find((f) => normalizarDoc(f.cnpjCpf) === doc);
    return hit ? db.fornecedor.findUnique({ where: { id: hit.id } }) : null;
}

/**
 * LANÇAR E CONCILIAR (E6) — cria a despesa correspondente a um DÉBITO do extrato que não
 * tem par no app ("o boleto/PIX foi pago no banco, mas ninguém lançou") E já concilia a
 * linha, num único passo e numa única transação.
 *
 * O dinheiro JÁ saiu do banco: a despesa nasce **paga**, com a data, o valor e o banco da
 * própria linha do extrato, e a linha fica CONCILIADA apontando para essa baixa.
 *
 * Anti-duplicidade (G1): a linha é travada (SELECT … FOR UPDATE) e RELIDA dentro da
 * transação; só passa quem a encontra PENDENTE. Duplo clique / duas pessoas → o 2º recebe
 * 409 LINHA_JA_TRATADA e nada é criado. O `updateMany where status='PENDENTE'` no fim é o
 * cinto de segurança (count 0 desfaz tudo).
 *
 * Juros/multa: o extrato traz o TOTAL que saiu. O valor da parcela (o boleto) é
 * `valor do extrato − juros − multa`; juros/multa vão nos campos próprios da baixa.
 *
 * Categoria e competência são obrigatórias aqui (o lote de tarifas continua opcional).
 * `numeroNota` é SÓ o que o usuário digitar; o código do banco (PIX/boleto) vai na observação
 * da baixa ("Doc. do banco: …") — antes ele ia para "Nº da nota" e virava lixo na busca.
 *
 * statusEnvioCA = NAO_ENVIAR (o Conta Azul é somente leitura); nada de rede aqui dentro.
 */
async function criarDespesaDoLancamento({
    lancamentoId, fornecedorId, fornecedorNovo, fornecedorNovoDocumento, descricao, categoria, categoriaCaId,
    numeroNota, competencia, observacoes, metodoPagamento, dataVencimento,
    juros = 0, multa = 0, documentoBanco, userId, user = null
}) {
    // ── validações que não dependem do banco (400) ──
    // Tela antiga em cache: não manda `competencia` e ainda preenche "Nº da nota" com o documento do banco.
    if (!String(competencia ?? '').trim() && String(numeroNota || '').trim()) {
        const lAntiga = await prisma.extratoLancamento.findUnique({ where: { id: lancamentoId }, select: { checkNum: true, refNum: true } });
        const nn = String(numeroNota).trim();
        if (lAntiga && [lAntiga.checkNum, lAntiga.refNum].some((d) => d && String(d).trim() === nn)) {
            throw Object.assign(erro('Esta tela está desatualizada. Atualize o app (ícone de atualizar) e tente de novo.'), { codigo: 'ATUALIZE_O_APP' });
        }
    }
    const desc = String(descricao || '').trim();
    if (!desc) throw erro('Informe a descrição da despesa.');
    const nomeCategoria = categoriaDespesaService.limparNome(categoria);
    if (!nomeCategoria) throw erro('Escolha a categoria da despesa (ela é obrigatória ao lançar pelo extrato).');
    const compYmd = _competenciaDia1(competencia);
    if (!compYmd) throw erro('Informe a competência: o mês a que a despesa pertence (ex.: 2026-11).');

    const metodo = String(metodoPagamento || '').toUpperCase();
    if (!metodo) throw erro('Escolha a forma de pagamento.');
    if (!contasPagarCaSyncService.METODOS_BAIXA_VALIDOS.has(metodo)) throw erro('Forma de pagamento inválida.');

    const nomeNovo = String(fornecedorNovo || '').trim();
    if (!fornecedorId && !nomeNovo) throw erro('Informe o fornecedor (a despesa precisa de fornecedor).');
    let docNovo = null;
    if (!fornecedorId && String(fornecedorNovoDocumento || '').trim()) {
        docNovo = normalizarDoc(fornecedorNovoDocumento);
        if (!validarDoc(docNovo)) throw erro('O CPF/CNPJ informado para o fornecedor novo é inválido (o dígito verificador não confere).');
    }

    for (const v of [juros, multa]) {
        if (v !== undefined && v !== null && v !== '' && (!Number.isFinite(Number(v)) || Number(v) < 0)) throw erro('Juros/multa inválido.');
    }
    const jur = round2(Math.max(0, num(juros)));
    const mul = round2(Math.max(0, num(multa)));
    if (dataVencimento && !/^\d{4}-\d{2}-\d{2}$/.test(String(dataVencimento))) throw erro('Data de vencimento inválida.');
    const docBanco = String(documentoBanco || '').trim().slice(0, 120) || null; // (default checkNum||refNum vem da linha, dentro da tx)

    // Resolvidos ANTES da transação: criar categoria pode colidir com outra requisição, e um erro de
    // banco dentro da transação a aborta (Postgres 25P02) — fora dela a corrida é absorvida.
    const categoriaDespesaId = await categoriaDespesaService.idPorNome(nomeCategoria);
    const categoriaCaIdReal = await _categoriaCaIdSeguro(categoriaCaId);
    const labelMetodo = contasPagarCaSyncService.METODOS_PAGAMENTO_BAIXA.find((m) => m.value === metodo)?.label || metodo;
    const competenciaData = dataSP(compYmd);

    let r = null;
    await prisma.$transaction(async (tx) => {
        // a) trava a linha; b) relê DENTRO da transação — a leitura que vale é esta
        await _travarLinha(tx, lancamentoId);
        const l = await tx.extratoLancamento.findUnique({ where: { id: lancamentoId } });
        if (!l) throw erro('Lançamento do extrato não encontrado.', 404);
        if (l.tipo !== 'DEBITO') throw erroLinhaJaTratada('Só dá para lançar despesa a partir de uma SAÍDA do extrato.');
        if (l.status !== 'PENDENTE') throw erroLinhaJaTratada('Esta linha do extrato já foi conciliada, ignorada ou transferida (talvez outra pessoa, ou um clique repetido) — recarregue a tela.');

        const total = round2(num(l.valor));
        const valorParcela = round2(total - jur - mul);
        if (valorParcela <= 0) throw erro('Juros + multa não podem ser maiores ou iguais ao valor que saiu do banco.');
        const dataPagamento = new Date(l.data);
        const venc = dataVencimento ? dataSP(String(dataVencimento)) : dataPagamento;
        const docDoBanco = docBanco || String(l.checkNum || l.refNum || '').trim() || null;

        // c) fornecedor
        let idFornecedor = fornecedorId || null;
        let reaproveitado = false;
        if (idFornecedor) {
            const existe = await tx.fornecedor.findUnique({ where: { id: idFornecedor }, select: { id: true } });
            if (!existe) throw erro('Fornecedor não encontrado — escolha outro ou cadastre um novo.');
        } else {
            let achado = null;
            if (docNovo) {
                // MESMA chave de fornecedorPessoaService: serializa quem cadastra o mesmo documento
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'fornecedor-doc:' + docNovo}))`;
                achado = await _acharFornecedorPorDoc(tx, docNovo);
            }
            if (achado) {
                idFornecedor = achado.id;
                reaproveitado = true;
            } else {
                const novo = await tx.fornecedor.create({
                    data: { razaoSocial: nomeNovo, cnpjCpf: docNovo, ativo: true, origem: 'APP', statusEnvioCA: 'NAO_ENVIAR' }
                });
                idFornecedor = novo.id;
            }
        }

        // d) conta + parcela + baixa
        const conta = await tx.contaPagar.create({
            data: {
                fornecedorId: idFornecedor,
                descricao: desc,
                categoria: nomeCategoria,
                categoriaCaId: categoriaCaIdReal,
                categoriaDespesaId,
                numeroNota: String(numeroNota || '').trim() || null, // só o que o usuário digitou
                competencia: competenciaData,
                dataEmissao: competenciaData,
                observacoes: [String(observacoes || '').trim(), `Lançada pela conciliação bancária (extrato: ${l.descricao || 'sem descrição'}).`]
                    .filter(Boolean).join(' · '),
                origem: 'MANUAL',
                valorTotal: valorParcela,
                status: 'ABERTO',
                statusEnvioCA: 'NAO_ENVIAR',
                metodoPagamentoCA: metodo,
                contaFinanceiraCaId: l.contaFinanceiraCaId,
                criadoPorId: userId || null,
                parcelas: { create: [{ numeroParcela: 1, valor: valorParcela, dataVencimento: venc }] }
            },
            include: { parcelas: true }
        });
        const parcela = conta.parcelas[0];
        const pag = await tx.pagamentoParcelaPagar.create({
            data: {
                parcelaPagarId: parcela.id,
                valorPago: valorParcela,
                juros: jur,
                multa: mul,
                dataPagamento,
                formaPagamento: metodo,
                contaFinanceiraCaId: l.contaFinanceiraCaId,
                statusEnvioCA: 'NAO_ENVIAR',
                origem: 'MANUAL',
                observacao: `Baixa criada pela conciliação bancária (${labelMetodo}).${docDoBanco ? ` Doc. do banco: ${docDoBanco}.` : ''}`,
                registradoPorId: userId || null
            }
        });
        await contasPagarCaSyncService.recalcularParcelaEConta(tx, parcela.id);

        // e) concilia a linha (cinto de segurança contra corrida: só se ainda estiver PENDENTE)
        const upd = await tx.extratoLancamento.updateMany({
            where: { id: l.id, status: 'PENDENTE' },
            data: {
                status: 'CONCILIADO', conciliadoAuto: false, conciliadoPorId: userId || null,
                conciliadoEm: new Date(), pagamentoParcelaPagarId: pag.id
            }
        });
        if (upd.count === 0) throw erroLinhaJaTratada('A linha do extrato mudou durante o lançamento — recarregue a tela.');

        r = {
            contaPagarId: conta.id, pagamentoId: pag.id, fornecedorId: idFornecedor, reaproveitado,
            total, juros: jur, multa: mul, documentoBanco: docDoBanco
        };
    }, { timeout: 20000, maxWait: 10000 });

    // Registro (quem/quando/o quê) FORA da transação: falha aqui nunca desfaz o lançamento.
    await _audit('LANCAR_E_CONCILIAR', 'ExtratoLancamento', lancamentoId, {
        contaPagarId: r.contaPagarId, pagamentoId: r.pagamentoId, fornecedorId: r.fornecedorId,
        fornecedorReaproveitado: r.reaproveitado, valor: r.total, juros: r.juros, multa: r.multa,
        formaPagamento: metodo, categoria: nomeCategoria, competencia: compYmd, documentoBanco: r.documentoBanco
    }, user || (userId ? { id: userId } : null));

    return {
        message: `Despesa lançada e conciliada (R$ ${brl(r.total)}).`,
        contaPagarId: r.contaPagarId,
        pagamentoParcelaPagarId: r.pagamentoId,
        lancamentoId,
        status: 'CONCILIADO',
        fornecedorId: r.fornecedorId,
        fornecedorReaproveitado: r.reaproveitado
    };
}

/**
 * LOTE — cria uma despesa (já paga) para CADA lançamento de SAÍDA selecionado e
 * JÁ CONCILIA na hora. Feito para tarifas repetidas (boleto/PIX do Asaas), onde o
 * usuário escolhe UMA vez o fornecedor, a categoria da DRE e a forma de pagamento,
 * e cada linha vira sua própria despesa (mantém a descrição e o nº de documento do
 * banco — cada tarifa tem seu identificador).
 *
 * Cada lançamento é atômico e independente: cria conta + parcela + baixa, recalcula
 * e concilia o lançamento (1:1 com a baixa recém-criada), tudo numa transação sua.
 * Se um falhar, os outros seguem — devolve o total criado e a lista de falhas.
 * O envio ao CA (despesa + baixa) acontece depois, pelos workers, como no fluxo unitário.
 */
async function criarDespesasLoteEConciliar({
    lancamentoIds, fornecedorId, fornecedorNovo, categoria, categoriaCaId, metodoPagamento, userId
}) {
    const ids = [...new Set((lancamentoIds || []).filter(Boolean))];
    if (ids.length === 0) throw erro('Selecione ao menos um lançamento.');
    if (ids.length > 200) throw erro('Máximo de 200 lançamentos por vez — faça em partes.');

    const metodo = String(metodoPagamento || '').toUpperCase();
    if (!contasPagarCaSyncService.METODOS_BAIXA_VALIDOS.has(metodo)) throw erro('Escolha a forma de pagamento.');

    const nomeNovo = String(fornecedorNovo || '').trim();
    if (!fornecedorId && !nomeNovo) throw erro('Informe o fornecedor (as despesas precisam de fornecedor).');

    // Resolve/cria o fornecedor UMA vez (fora do loop) — todas as tarifas usam o mesmo.
    let idFornecedor = fornecedorId || null;
    if (!idFornecedor) {
        const novo = await prisma.fornecedor.create({
            data: { razaoSocial: nomeNovo, ativo: true, origem: 'APP', statusEnvioCA: 'ENVIAR' }
        });
        idFornecedor = novo.id;
    }

    const labelMetodo = contasPagarCaSyncService.METODOS_PAGAMENTO_BAIXA.find((m) => m.value === metodo)?.label || metodo;

    const lancamentos = await prisma.extratoLancamento.findMany({ where: { id: { in: ids } } });
    const porId = new Map(lancamentos.map((l) => [l.id, l]));

    let criadas = 0;
    let totalValor = 0;
    const falhas = [];
    const categoriaDespesaIdLote = await categoriaDespesaService.idPorNome(categoria?.trim());
    const categoriaCaIdReal = await _categoriaCaIdSeguro(categoriaCaId); // id local não vai p/ categoriaCaId

    // Sequencial de propósito: cada item é uma transação curta; o banco compartilhado
    // não gosta de 50 transações simultâneas. Falha de um não derruba os demais.
    for (const id of ids) {
        const l = porId.get(id);
        try {
            if (!l) throw erro('Lançamento não encontrado.');
            if (l.tipo !== 'DEBITO') throw erro('Não é uma saída do banco — só saídas viram despesa.');
            if (l.status !== 'PENDENTE') throw erro('Já conciliado, ignorado ou marcado como transferência.');
            const valor = round2(num(l.valor));
            if (valor <= 0) throw erro('Valor inválido.');

            const descricao = String(l.descricao || 'Tarifa bancária').trim().substring(0, 255);
            const numeroNota = String(l.checkNum || l.refNum || '').trim() || null;
            const dataPagamento = new Date(l.data);

            await prisma.$transaction(async (tx) => {
                const conta = await tx.contaPagar.create({
                    data: {
                        fornecedorId: idFornecedor,
                        descricao,
                        categoria: categoria?.trim() || null,
                        categoriaCaId: categoriaCaIdReal,
                        categoriaDespesaId: categoriaDespesaIdLote,
                        numeroNota,
                        competencia: dataPagamento,
                        dataEmissao: dataPagamento,
                        observacoes: `Lançada em lote pela conciliação bancária (extrato: ${l.descricao || 'sem descrição'}).`,
                        origem: 'MANUAL',
                        valorTotal: valor,
                        status: 'ABERTO',
                        statusEnvioCA: 'ENVIAR',
                        metodoPagamentoCA: metodo,
                        contaFinanceiraCaId: l.contaFinanceiraCaId,
                        criadoPorId: userId || null,
                        parcelas: { create: [{ numeroParcela: 1, valor, dataVencimento: dataPagamento }] }
                    },
                    include: { parcelas: true }
                });
                const parcela = conta.parcelas[0];
                const pag = await tx.pagamentoParcelaPagar.create({
                    data: {
                        parcelaPagarId: parcela.id,
                        valorPago: valor,
                        juros: 0,
                        multa: 0,
                        dataPagamento,
                        formaPagamento: metodo,
                        contaFinanceiraCaId: l.contaFinanceiraCaId,
                        statusEnvioCA: 'ENVIAR',
                        origem: 'MANUAL',
                        observacao: `Baixa em lote pela conciliação bancária (${labelMetodo}).`,
                        registradoPorId: userId || null
                    }
                });
                await contasPagarCaSyncService.recalcularParcelaEConta(tx, parcela.id);
                // Concilia o lançamento na hora — a baixa recém-criada é o par 1:1.
                const upd = await tx.extratoLancamento.updateMany({
                    where: { id: l.id, status: 'PENDENTE' }, // guarda contra corrida
                    data: {
                        status: 'CONCILIADO',
                        conciliadoAuto: false,
                        conciliadoPorId: userId || null,
                        conciliadoEm: new Date(),
                        pagamentoParcelaPagarId: pag.id
                    }
                });
                if (upd.count === 0) throw erro('O lançamento mudou de status durante o processo.');
            }, { timeout: 20000, maxWait: 10000 });

            criadas++;
            totalValor = round2(totalValor + valor);
        } catch (e) {
            falhas.push({ id, descricao: l?.descricao || id, erro: e.message });
        }
    }

    const msg = falhas.length === 0
        ? `${criadas} despesa(s) lançada(s) e conciliada(s) — R$ ${totalValor.toFixed(2)}.`
        : `${criadas} lançada(s) (R$ ${totalValor.toFixed(2)}); ${falhas.length} não deu(deram) certo.`;
    return { message: msg, criadas, totalValor, falhas };
}

/** Fornecedores + categorias + formas de pagamento para o modal de "criar despesa". */
async function opcoesDespesa() {
    // Categorias saem da tabela LOCAL (categorias_despesa, a mesma da DRE) — não dependem
    // mais do token do CA. O CA entra só como complemento quando estiver conectado
    // (mesmo padrão do GET /contas-pagar/categorias).
    const [fornecedores, categoriasLocais] = await Promise.all([
        prisma.fornecedor.findMany({
            where: { ativo: true },
            select: { id: true, razaoSocial: true, nomeFantasia: true, cnpjCpf: true },
            orderBy: { razaoSocial: 'asc' }
        }),
        prisma.categoriaDespesa.findMany({ select: { id: true, nome: true }, orderBy: { nome: 'asc' } })
    ]);
    let doCA = [];
    try {
        doCA = await contasPagarCaSyncService.listarCategoriasDespesaSeguro();
    } catch (_) {
        doCA = [];
    }
    const nomesLocais = new Set(categoriasLocais.map((c) => c.nome));
    const categorias = [...categoriasLocais, ...doCA.filter((c) => c?.nome && !nomesLocais.has(c.nome))]
        .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    return { fornecedores, categorias, metodosPagamento: contasPagarCaSyncService.METODOS_PAGAMENTO_BAIXA };
}

/**
 * O modal manda de volta o id escolhido na lista de opcoesDespesa — que agora vem da
 * tabela LOCAL. Esse id NÃO pode ser gravado em contaPagar.categoriaCaId, campo
 * reservado ao UUID da categoria NO CONTA AZUL (o envio ao CA usa esse valor no
 * rateio; um id local lá viraria rateio inválido se o envio voltar um dia).
 * Devolve o id só quando ele não pertence à tabela local (ou seja, veio do CA).
 */
async function _categoriaCaIdSeguro(categoriaCaId) {
    if (!categoriaCaId) return null;
    const local = await prisma.categoriaDespesa.findUnique({ where: { id: categoriaCaId }, select: { id: true } });
    return local ? null : categoriaCaId;
}

// ─────────────────────────────────────────────────────────────
// Cadastrar RECEITA direto do extrato (entrada sem venda no app)
// ─────────────────────────────────────────────────────────────

const _semAcento = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();

const _APELIDOS_METODO = {
    'pix': 'PIX_PAGAMENTO_INSTANTANEO',
    'boleto': 'BOLETO_BANCARIO',
    'transferencia': 'TRANSFERENCIA_BANCARIA',
    'ted': 'TRANSFERENCIA_BANCARIA',
    'doc': 'TRANSFERENCIA_BANCARIA',
    'transferencia/ted': 'TRANSFERENCIA_BANCARIA',
    'deposito': 'DEPOSITO_BANCARIO',
    'cartao credito': 'CARTAO_CREDITO',
    'cartao debito': 'CARTAO_DEBITO'
};

/**
 * Forma de pagamento da receita → código canônico (o mesmo vocabulário de criar-despesa), aceitando
 * o código, o rótulo da tela ("Pix", "Boleto bancário") ou o apelido do dia a dia. Desconhecida = null.
 */
function normalizarMetodoReceita(valor) {
    const bruto = String(valor || '').trim();
    if (!bruto) return null;
    const codigo = bruto.toUpperCase();
    if (contasPagarCaSyncService.METODOS_BAIXA_VALIDOS.has(codigo)) return codigo;
    const chave = _semAcento(bruto);
    const peloRotulo = contasPagarCaSyncService.METODOS_PAGAMENTO_BAIXA.find((m) => _semAcento(m.label) === chave);
    if (peloRotulo) return peloRotulo.value;
    return Object.prototype.hasOwnProperty.call(_APELIDOS_METODO, chave) ? _APELIDOS_METODO[chave] : null;
}

/** Clientes (inclusive inativos) + categorias de receita + formas de pagamento para "Cadastrar receita". */
async function opcoesReceita() {
    await categoriaReceitaService.garantirSeed();
    const [clientes, categorias] = await Promise.all([
        prisma.cliente.findMany({
            select: { UUID: true, Nome: true, NomeFantasia: true, Documento: true, Ativo: true },
            orderBy: { Nome: 'asc' }
        }),
        prisma.categoriaReceita.findMany({
            where: { ativo: true },
            select: { id: true, nome: true, entraNoResultado: true },
            orderBy: { nome: 'asc' }
        })
    ]);
    return {
        clientes: clientes.map((c) => ({ id: c.UUID, nome: c.Nome, nomeFantasia: c.NomeFantasia, documento: c.Documento, ativo: c.Ativo })),
        categorias,
        metodosPagamento: contasPagarCaSyncService.METODOS_PAGAMENTO_BAIXA
    };
}

/**
 * CADASTRAR RECEITA E CONCILIAR — espelho de criarDespesaDoLancamento para uma ENTRADA do extrato que
 * não é venda do app (ressarcimento, recebimento de saldo do sistema antigo). Numa transação: conta a
 * receber AVULSA (sem pedido, sem venda, sem NF) já QUITADA, com data/valor/banco da linha, e a linha
 * conciliada com a baixa. Não entra no Caixa de ninguém (`caixaDiarioId` vazio: o dinheiro já está no
 * banco) e não chama nada externo.
 *
 * Anti-duplicidade igual à da despesa: linha travada e RELIDA dentro da transação + `updateMany where
 * status='PENDENTE'` no fim. Duplo clique / duas pessoas → 1× cria, os demais 409 LINHA_JA_TRATADA.
 */
async function criarReceitaDoLancamento({
    lancamentoId, clienteId, descricao, categoriaReceitaId, competencia, metodoPagamento,
    observacoes, documentoBanco, userId, user = null
}) {
    const desc = String(descricao || '').trim().slice(0, 500);
    if (!desc) throw erro('Informe o histórico (a descrição da receita).');
    const idCliente = String(clienteId || '').trim();
    if (!idCliente) throw erro('Escolha o cliente da receita.');
    const idCategoria = String(categoriaReceitaId || '').trim();
    if (!idCategoria) throw erro('Escolha a categoria da receita.');
    const compYmd = _competenciaDia1(competencia);
    if (!compYmd) throw erro('Informe a competência: o mês a que a receita pertence (ex.: 2026-11).');
    if (!String(metodoPagamento || '').trim()) throw erro('Escolha a forma de pagamento.');
    const metodo = normalizarMetodoReceita(metodoPagamento);
    if (!metodo) throw erro('Forma de pagamento inválida.');
    const docBanco = String(documentoBanco || '').trim().slice(0, 120) || null;

    const [cliente, categoria] = await Promise.all([
        prisma.cliente.findUnique({ where: { UUID: idCliente }, select: { UUID: true } }),
        prisma.categoriaReceita.findUnique({ where: { id: idCategoria }, select: { id: true, nome: true, ativo: true } })
    ]);
    if (!cliente) throw erro('Cliente não encontrado — escolha outro.');
    if (!categoria || !categoria.ativo) throw erro('Categoria de receita inválida — escolha uma da lista.');
    const labelMetodo = contasPagarCaSyncService.METODOS_PAGAMENTO_BAIXA.find((m) => m.value === metodo)?.label || metodo;

    let r = null;
    await prisma.$transaction(async (tx) => {
        await _travarLinha(tx, lancamentoId);
        const l = await tx.extratoLancamento.findUnique({ where: { id: lancamentoId } });
        if (!l) throw erro('Lançamento do extrato não encontrado.', 404);
        if (l.tipo !== 'CREDITO') {
            throw Object.assign(erro('Só dá para cadastrar receita a partir de uma ENTRADA do extrato.'), { codigo: 'LINHA_NAO_E_CREDITO' });
        }
        if (l.status !== 'PENDENTE') throw erroLinhaJaTratada('Esta linha do extrato já foi conciliada, ignorada ou transferida (talvez outra pessoa, ou um clique repetido) — recarregue a tela.');

        const total = round2(num(l.valor));
        if (total <= 0) throw erro('O valor desta linha do extrato é inválido.');
        const data = new Date(l.data);
        const docDoBanco = docBanco || String(l.checkNum || l.refNum || '').trim() || null;

        const conta = await tx.contaReceber.create({
            data: {
                clienteId: cliente.UUID,
                origem: ORIGEM_RECEITA_AVULSA,
                descricao: desc,
                competencia: dataSP(compYmd),
                categoriaReceitaId: categoria.id,
                valorTotal: total,
                status: 'ABERTO',
                observacao: [String(observacoes || '').trim(), `Cadastrada pela conciliação bancária (extrato: ${l.descricao || 'sem descrição'}).`]
                    .filter(Boolean).join(' · '),
                parcelas: { create: [{ numeroParcela: 1, valor: total, dataVencimento: data }] }
            },
            include: { parcelas: true }
        });
        const parcela = conta.parcelas[0];
        const pag = await tx.pagamentoParcela.create({
            data: {
                parcelaId: parcela.id,
                valorRecebido: total,
                formaPagamento: metodo,
                contaFinanceiraCaId: l.contaFinanceiraCaId,
                dataPagamento: data,
                origem: 'CONCILIACAO',
                observacao: `Baixa criada pela conciliação bancária (${labelMetodo}).${docDoBanco ? ` Doc. do banco: ${docDoBanco}.` : ''}`,
                registradoPorId: userId
            }
        });
        await recalcularParcelaReceber(tx, parcela.id);
        // recalcularParcelaReceber grava a data de AGORA e não grava a conta — o saldo por banco lê da
        // parcela, então vale a data e o banco da linha do extrato.
        await tx.parcela.update({
            where: { id: parcela.id },
            data: { dataPagamento: data, formaPagamento: metodo, contaFinanceiraCaId: l.contaFinanceiraCaId, baixadoPorId: userId }
        });

        const upd = await tx.extratoLancamento.updateMany({
            where: { id: l.id, status: 'PENDENTE' },
            data: {
                status: 'CONCILIADO', conciliadoAuto: false, conciliadoPorId: userId || null,
                conciliadoEm: new Date(), pagamentoParcelaId: pag.id
            }
        });
        if (upd.count === 0) throw erroLinhaJaTratada('A linha do extrato mudou durante o cadastro — recarregue a tela.');

        r = { contaReceberId: conta.id, parcelaId: parcela.id, pagamentoId: pag.id, total, documentoBanco: docDoBanco };
    }, { timeout: 20000, maxWait: 10000 });

    await _audit('CADASTRAR_RECEITA_E_CONCILIAR', 'ExtratoLancamento', lancamentoId, {
        contaReceberId: r.contaReceberId, parcelaId: r.parcelaId, pagamentoId: r.pagamentoId, clienteId: cliente.UUID,
        valor: r.total, formaPagamento: metodo, categoria: categoria.nome, competencia: compYmd, documentoBanco: r.documentoBanco
    }, user || (userId ? { id: userId } : null));

    return {
        message: `Receita cadastrada e conciliada (R$ ${brl(r.total)}).`,
        contaReceberId: r.contaReceberId,
        parcelaId: r.parcelaId,
        pagamentoParcelaId: r.pagamentoId,
        lancamentoId,
        status: 'CONCILIADO',
        clienteId: cliente.UUID
    };
}

async function listarImportacoes(contaFinanceiraCaId) {
    const imps = await prisma.extratoImportacao.findMany({
        where: { contaFinanceiraCaId },
        orderBy: { criadoEm: 'desc' },
        take: 20
    });
    // Quantos lançamentos de cada importação ainda estão pendentes: se TODOS estiverem,
    // dá para remover a importação pela tela (conserto de "importei o arquivo errado").
    const ids = imps.map((i) => i.id);
    const porImportacao = new Map();
    if (ids.length > 0) {
        const grupos = await prisma.extratoLancamento.groupBy({
            by: ['importacaoId', 'status'],
            where: { importacaoId: { in: ids } },
            _count: { _all: true }
        });
        for (const g of grupos) {
            const atual = porImportacao.get(g.importacaoId) || { total: 0, presos: 0 };
            atual.total += g._count._all;
            if (g.status !== 'PENDENTE') atual.presos += g._count._all;
            porImportacao.set(g.importacaoId, atual);
        }
    }
    return imps.map((i) => {
        const c = porImportacao.get(i.id) || { total: 0, presos: 0 };
        return {
            id: i.id,
            nomeArquivo: i.nomeArquivo,
            periodo: { de: i.dataInicio ? ymd(i.dataInicio) : null, ate: i.dataFim ? ymd(i.dataFim) : null },
            totalArquivo: i.totalArquivo,
            novos: i.novos,
            duplicados: i.duplicados,
            criadoEm: i.criadoEm,
            identidade: rotuloIdentidade({ bankId: i.bankId, acctId: i.acctId, org: i.orgArquivo }),
            lancamentosNoExtrato: c.total,
            conciliados: c.presos,
            podeRemover: c.presos === 0
        };
    });
}

module.exports = {
    importarOfx,
    importarPdf,
    parsePdfExtratoCA,
    listar,
    conciliarAutomatico,
    conciliar,
    baixasDisponiveis,
    ignorar,
    transferir,
    confirmarIdentificadas,
    identificarDebitosViaCA,
    corrigirContaBaixa,
    // Exportado p/ o retroativo "reverter-baixas-sem-banco" (adminExec.js, 09/2026) —
    // mesma função que confirma um Pix aguardando, usada aqui pra fazer o caminho
    // inverso: tirar `confirmado` de uma baixa que ANTES quitava "SEM banco" e recompor
    // a parcela como se a linha tivesse nascido `confirmado:false` desde sempre.
    recalcularParcelaReceber,
    desfazer,
    desfazerInfo,
    desconciliarPorBaixa,
    listarImportacoes,
    removerImportacao,
    conferirArquivoDaConta,
    criarDespesaDoLancamento,
    criarDespesasLoteEConciliar,
    opcoesDespesa,
    criarReceitaDoLancamento,
    opcoesReceita,
    normalizarMetodoReceita,
    parcelasPagarEmAberto,
    parcelasReceberEmAberto,
    conciliarUnificado,
    titulosPagarAbertos,
    opcoesVarios,
    conciliarVarios,
    parciaisDaLinha,
    desfazerTitulo,
    MOTIVOS_DIFERENCA,
    // puras (testáveis offline)
    sugerirFormaPagamento,
    pistasDeDebito,
    decodificarOfx,
    parseOfx,
    identidadeOfx,
    chaveIdentidade,
    rotuloIdentidade,
    candidatosPara,
    validarSomaGrupo,
    baixaPertenceACobranca,
    trocarVinculosCruzados,
    diagnosticarVinculosCruzados
};
