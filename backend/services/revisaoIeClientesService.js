// Revisão dos clientes CNPJ ATIVOS sem inscrição estadual (IE) no app — preparação da virada para o regime normal (01/01/2027).
//
// REGRA DO DONO (21/12/2026): CNPJ ou tem IE ou é ISENTO (indicador CONTRIBUINTE_ISENTO) — o resto é PENDENTE.
// Esta tela lista os PENDENTES e os já marcados ISENTO; resolver = gravar a IE (`gravar`) ou marcar isento (`marcarIsento`).
// `NAO_CONTRIBUINTE` em CNPJ sem IE conta como PENDENTE (continua sendo lido; só não vale mais como "confirmado").
//
// Por quê: em regime normal o ICMS depende de o destinatário ter IE (CNPJ com IE = 12%; CPF ou CNPJ sem IE = 17%) e a
// SEFAZ rejeita (232) a nota para cliente que TEM IE ativa mas foi emitida como "sem IE". Esta tela lista quem está sem
// IE no app para a equipe conferir e, se a SEFAZ confirmar uma IE habilitada, gravar.
//
// Fonte da IE (a única que o projeto já usa e é confiável): `consultaCnpjService.consultarIeSefaz` — webservice
// CadConsultaCadastro4 da SEFAZ da UF do cliente, autenticado com o certificado A1 já instalado (gratuito/já contratado).
// BrasilAPI/CNPJá (Receita) NÃO trazem IE; a Focus não tem consulta de IE por CNPJ neste contrato.
//
// REGRAS:
//   - `consultar` SÓ SUGERE: nunca grava nada.
//   - `gravar` é uma 2ª chamada explícita, POR CLIENTE; re-consulta a SEFAZ e só aceita IE HABILITADA igual à sugerida
//     (ou IE digitada à mão, `origem: 'MANUAL'`, com validação de formato). Sempre registra AuditLog.
//   - Limite de requisições: as consultas à SEFAZ passam por UMA fila no processo, com intervalo mínimo entre elas
//     (clicar várias vezes / abrir em duas telas não martela o webservice).
const prisma = require('../config/database');
const { Prisma } = require('@prisma/client');
const { normalizarIndicadorIe } = require('../utils/cadastroFiscal');
const historico = require('./clienteHistoricoService');

const INTERVALO_MIN_MS = 700;      // pausa entre duas consultas à SEFAZ (o diagnóstico em lote usa 500ms)
const JANELA_PADRAO_DIAS = 90;

let _consultor = null;             // injetável em teste
const consultarIeSefaz = (...a) => (_consultor || require('./consultaCnpjService').consultarIeSefaz)(...a);
const _injetarConsultor = (fn) => { _consultor = fn; };

// ── fila de consultas (uma por vez, com intervalo mínimo) ────────────────────────────────────────────────────
let _fila = Promise.resolve();
let _ultimaConsultaEm = 0;
function naFila(fn) {
    const exec = async () => {
        const espera = _ultimaConsultaEm + INTERVALO_MIN_MS - Date.now();
        if (espera > 0) await new Promise(r => setTimeout(r, espera));
        try { return await fn(); } finally { _ultimaConsultaEm = Date.now(); }
    };
    const p = _fila.then(exec, exec);
    _fila = p.catch(() => {});
    return p;
}

const soAlfanumerico = (s) => String(s || '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
const ehCnpj = (doc) => soAlfanumerico(doc).length === 14;
const diaBrasilia = (d) => (d ? new Date(d).toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }) : null);
const fmtCnpj = (c) => (/^\d{14}$/.test(c) ? c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : c);
const IE_NAO_CONTRIBUINTE = ['NAO_CONTRIBUINTE', 'CONTRIBUINTE_ISENTO'];   // legado: campo `naoContribuinteConfirmado` (mantido na resposta)
const ehIsento = (c) => normalizarIndicadorIe(c.Indicador_Inscricao_Estadual) === 'CONTRIBUINTE_ISENTO';
const situacaoIeDe = (c) => (ehIsento(c) ? 'ISENTO' : 'PENDENTE');

/**
 * Lista os clientes ATIVOS com CNPJ e SEM IE, ordenados por faturamento recente (maior primeiro).
 * @param {{ dias?: number, uf?: string, busca?: string, ocultarConfirmados?: boolean }} opcoes
 */
async function listar({ dias = JANELA_PADRAO_DIAS, uf = '', busca = '', ocultarConfirmados = false } = {}) {
    const janela = Math.min(Math.max(parseInt(dias, 10) || JANELA_PADRAO_DIAS, 7), 730);
    const candidatos = await prisma.cliente.findMany({
        where: {
            Ativo: true,
            Documento: { not: null },
            OR: [{ fiscal: null }, { fiscal: { inscricaoEstadual: null } }, { fiscal: { inscricaoEstadual: '' } }],
        },
        select: {
            UUID: true, Codigo: true, Nome: true, NomeFantasia: true, Documento: true, End_Cidade: true, End_Estado: true,
            Indicador_Inscricao_Estadual: true, idVendedor: true,
            vendedor: { select: { nome: true } },
            fiscal: { select: { regimeTributario: true, regimeConsultadoEm: true, regimeFonte: true, dataExclusaoSimples: true, porte: true } },
        },
    });
    const todos = candidatos.filter(c => ehCnpj(c.Documento));
    const total = todos.length;
    let clientes = todos;
    const ufFiltro = String(uf || '').trim().toUpperCase();
    if (ufFiltro) clientes = clientes.filter(c => String(c.End_Estado || '').toUpperCase() === ufFiltro);
    const q = String(busca || '').trim().toLowerCase();
    if (q) {
        const qDoc = soAlfanumerico(q);
        clientes = clientes.filter(c => [c.Nome, c.NomeFantasia, c.End_Cidade, c.Codigo].some(v => String(v || '').toLowerCase().includes(q))
            || (qDoc.length >= 4 && soAlfanumerico(c.Documento).includes(qDoc)));
    }
    // "Ocultar confirmados" esconde só o ISENTO (decisão tomada). NAO_CONTRIBUINTE em CNPJ sem IE continua PENDENTE.
    if (ocultarConfirmados) clientes = clientes.filter(c => !ehIsento(c));

    // Faturamento por cliente, em UMA consulta agregada (pedidos COM NOTA: chave do CA gravada OU nota do app autorizada).
    // Calculado para TODOS os candidatos (não só os da página/filtro) porque os totais do topo — `pendentesComCompra` — contam
    // sobre o universo inteiro, antes dos filtros da tela.
    const uuids = todos.map(c => c.UUID);
    const desde = new Date(Date.now() - janela * 24 * 3600 * 1000);
    const mapa = new Map();
    if (uuids.length) {
        const linhas = await prisma.$queryRaw(Prisma.sql`
            WITH ped AS (
                SELECT p.cliente_id, p.numero, p.data_venda, SUM(i.quantidade * i.valor) AS total
                  FROM pedidos p
                  JOIN pedido_itens i ON i.pedido_id = p.id
                 WHERE p.cliente_id = ANY(${uuids}::text[])
                   AND p.cancelado = false AND p.especial = false AND p.bonificacao = false
                   AND (p.nfe_chave IS NOT NULL OR EXISTS (
                         SELECT 1 FROM notas_fiscais_app n WHERE n.pedido_id = p.id AND n.tipo = 'VENDA' AND n.status = 'AUTORIZADO'))
                 GROUP BY p.id, p.cliente_id, p.numero, p.data_venda
            )
            SELECT cliente_id AS "clienteUuid",
                   COALESCE(SUM(total) FILTER (WHERE data_venda >= ${desde}), 0) AS "faturamento",
                   COUNT(*) FILTER (WHERE data_venda >= ${desde})::int AS "pedidosJanela",
                   (array_agg(data_venda ORDER BY data_venda DESC))[1] AS "ultimaData",
                   (array_agg(numero ORDER BY data_venda DESC))[1] AS "ultimoNumero",
                   (array_agg(total ORDER BY data_venda DESC))[1] AS "ultimoValor"
              FROM ped GROUP BY cliente_id`);
        for (const l of linhas) mapa.set(l.clienteUuid, l);
    }
    const pendentesTodos = todos.filter(c => !ehIsento(c));
    const compraNaJanela = (c) => Number(mapa.get(c.UUID)?.pedidosJanela || 0) > 0;

    const itens = clientes.map(c => {
        const m = mapa.get(c.UUID);
        const cnpj = soAlfanumerico(c.Documento);
        return {
            clienteUuid: c.UUID,
            codigo: c.Codigo || null,
            nome: c.Nome,
            nomeFantasia: c.NomeFantasia || null,
            cnpj,
            cnpjFormatado: fmtCnpj(cnpj),
            cidade: c.End_Cidade || null,
            uf: c.End_Estado || null,
            vendedorId: c.idVendedor || null,
            vendedorNome: c.vendedor?.nome || null,
            ultimoPedido: m && m.ultimaData ? { numero: m.ultimoNumero ?? null, data: diaBrasilia(m.ultimaData), valor: Number(m.ultimoValor) } : null,
            faturamentoRecente: m ? Math.round(Number(m.faturamento) * 100) / 100 : 0,
            pedidosRecentes: m ? Number(m.pedidosJanela) : 0,
            regimeTributario: c.fiscal?.regimeTributario || null,        // SIMPLES | MEI | NORMAL | DESCONHECIDO | null (nunca consultado)
            regimeConsultadoEm: c.fiscal?.regimeConsultadoEm || null,
            regimeFonte: c.fiscal?.regimeFonte || null,
            porte: c.fiscal?.porte || null,
            dataExclusaoSimples: c.fiscal?.dataExclusaoSimples || null,
            indicadorIe: c.Indicador_Inscricao_Estadual || null,
            naoContribuinteConfirmado: IE_NAO_CONTRIBUINTE.includes(c.Indicador_Inscricao_Estadual),   // legado — prefira `situacaoIe`
            situacaoIe: situacaoIeDe(c),                // 'PENDENTE' (precisa de IE ou isento) | 'ISENTO' (decidido)
        };
    });
    itens.sort((a, b) => (b.faturamentoRecente - a.faturamentoRecente)
        || String(b.ultimoPedido?.data || '').localeCompare(String(a.ultimoPedido?.data || ''))
        || a.nome.localeCompare(b.nome, 'pt-BR'));
    return {
        janelaDias: janela,
        totalSemIe: total,                         // todos os ativos CNPJ sem IE (antes dos filtros da tela) = pendentes + isentos
        pendentes: pendentesTodos.length,          // sem IE e SEM isento — falta decidir (antes dos filtros)
        isentos: total - pendentesTodos.length,    // sem IE e marcados Contribuinte Isento (antes dos filtros)
        pendentesComCompra: pendentesTodos.filter(compraNaJanela).length,   // pendentes que compraram (com nota) na janela
        total: itens.length,                       // depois dos filtros
        comFaturamentoNaJanela: itens.filter(i => i.faturamentoRecente > 0).length,
        faturamentoNaJanela: Math.round(itens.reduce((s, i) => s + i.faturamentoRecente, 0) * 100) / 100,
        clientes: itens,
    };
}

class ErroRevisaoIe extends Error {
    constructor(status, mensagem) { super(mensagem); this.status = status; }
}

async function carregarClienteSemIe(uuid) {
    const c = await prisma.cliente.findUnique({
        where: { UUID: String(uuid || '') },
        select: { UUID: true, Nome: true, Documento: true, End_Estado: true, Ativo: true, Indicador_Inscricao_Estadual: true, fiscal: { select: { inscricaoEstadual: true } } },
    });
    if (!c) throw new ErroRevisaoIe(404, 'Cliente não encontrado.');
    const cnpj = soAlfanumerico(c.Documento);
    if (cnpj.length !== 14) throw new ErroRevisaoIe(400, 'Este cliente não é CNPJ (CPF não tem inscrição estadual).');
    return {
        c, cnpj,
        ieAtual: String(c.fiscal?.inscricaoEstadual || '').replace(/\D/g, ''),
        temLinhaFiscal: !!c.fiscal,
        ieBruta: c.fiscal?.inscricaoEstadual ?? null,    // valor exatamente como está no banco (base da gravação condicional)
        indicadorBruto: c.Indicador_Inscricao_Estadual ?? null,
    };
}

// UF do cadastro (2 letras). Sem UF NÃO se adivinha: assumir 'SC' consultaria a SEFAZ errada e poderia gravar IE de outro estado.
const ufDoCliente = (c) => {
    const uf = String(c.End_Estado || '').trim().toUpperCase();
    return /^[A-Z]{2}$/.test(uf) ? uf : null;
};
const MSG_SEM_UF = 'cliente sem UF no cadastro';

/**
 * Consulta a IE do cliente na SEFAZ e SUGERE — não grava nada.
 * Devolve { consultaOk, sugestao: { ie, situacao: 'HABILITADO'|'NAO_HABILITADO'|null, razaoSocial, motivo }, podeGravar, ... }.
 */
async function consultar(uuid) {
    const { c, cnpj, ieAtual } = await carregarClienteSemIe(uuid);
    if (!/^\d{14}$/.test(cnpj)) throw new ErroRevisaoIe(400, 'CNPJ alfanumérico: a consulta automática de IE ainda não é suportada. Confira à mão.');
    const uf = ufDoCliente(c);
    if (!uf) {
        // Sem UF não dá para escolher a SEFAZ: nada é consultado (a IE continua podendo ser digitada à mão).
        return {
            clienteUuid: c.UUID, cnpj, uf: null, ieAtual: ieAtual || null,
            consultaOk: false,
            sugestao: { ie: null, situacao: null, razaoSocial: null, motivo: MSG_SEM_UF },
            podeGravar: false,
            gravou: false,
        };
    }
    const r = await naFila(() => consultarIeSefaz(cnpj, uf));
    const sugestao = {
        ie: r.ok ? (r.ie || null) : null,
        situacao: r.ok ? (r.ie ? (r.situacaoIe || null) : null) : null,
        razaoSocial: r.razaoSocial || null,
        motivo: r.motivo || null,
    };
    return {
        clienteUuid: c.UUID, cnpj, uf,
        ieAtual: ieAtual || null,                       // se já tem IE gravada (alguém preencheu depois de abrir a lista)
        consultaOk: !!r.ok,                             // false = SEFAZ/certificado indisponível (não significa "sem IE")
        sugestao,
        // só dá para gravar IE que a SEFAZ diz HABILITADA e enquanto o cliente continuar sem IE
        podeGravar: !!(r.ok && r.ie && r.situacaoIe === 'HABILITADO' && !ieAtual),
        gravou: false,                                  // a consulta NUNCA grava
    };
}

/**
 * Grava a IE de UM cliente (2ª chamada explícita). `origem: 'SEFAZ'` (padrão) re-consulta e exige IE HABILITADA igual
 * à informada; `origem: 'MANUAL'` aceita IE digitada (só formato). Registra AuditLog (fora do caminho crítico).
 */
async function gravar(uuid, { ie, origem = 'SEFAZ' } = {}, usuario = {}) {
    const ieNova = String(ie ?? '').replace(/\D/g, '');
    if (!/^\d{5,14}$/.test(ieNova)) throw new ErroRevisaoIe(400, 'Informe a inscrição estadual só com números (de 5 a 14 dígitos).');
    const modo = String(origem).toUpperCase() === 'MANUAL' ? 'MANUAL' : 'SEFAZ';
    const { c, cnpj, ieAtual, ieBruta, temLinhaFiscal } = await carregarClienteSemIe(uuid);
    if (ieAtual) throw new ErroRevisaoIe(409, `Este cliente já tem inscrição estadual gravada (${ieAtual}). Nada foi alterado.`);
    let situacao = null;
    if (modo === 'SEFAZ') {
        const uf = ufDoCliente(c);
        if (!uf) throw new ErroRevisaoIe(400, `Não dá para confirmar na SEFAZ: ${MSG_SEM_UF}. Complete o endereço do cliente ou grave a IE como informada à mão.`);
        const r = await naFila(() => consultarIeSefaz(cnpj, uf));
        if (!r.ok) throw new ErroRevisaoIe(502, `Não consegui confirmar na SEFAZ agora (${r.motivo || 'indisponível'}). Tente de novo ou grave como informada à mão.`);
        if (!r.ie || r.ie !== ieNova) throw new ErroRevisaoIe(409, `A SEFAZ não confirma esta IE para o CNPJ (devolveu ${r.ie || 'nenhuma inscrição'}). Nada foi gravado.`);
        if (r.situacaoIe !== 'HABILITADO') throw new ErroRevisaoIe(409, 'A IE existe, mas NÃO está habilitada na SEFAZ — gravar causaria rejeição da nota. Nada foi gravado.');
        situacao = r.situacaoIe;
    }
    // Gravação CONDICIONAL (compare-and-swap): só grava se a IE continua exatamente como lida no início — a consulta à SEFAZ
    // leva segundos e outro administrador pode ter gravado nesse intervalo. Nunca sobrescreve silenciosamente.
    const conflito = async () => {
        const agora = await prisma.clienteFiscal.findUnique({ where: { clienteUuid: c.UUID }, select: { inscricaoEstadual: true } });
        const x = String(agora?.inscricaoEstadual || '').replace(/\D/g, '');
        return new ErroRevisaoIe(409, x
            ? `Outra pessoa acabou de gravar a inscrição estadual deste cliente (${x}). Nada foi alterado — atualize a lista.`
            : 'O cadastro fiscal deste cliente mudou enquanto a SEFAZ era consultada. Nada foi alterado — atualize a lista e tente de novo.');
    };
    if (temLinhaFiscal) {
        const r = await prisma.clienteFiscal.updateMany({
            where: { clienteUuid: c.UUID, inscricaoEstadual: ieBruta },
            data: { inscricaoEstadual: ieNova },
        });
        if (r.count !== 1) throw await conflito();
    } else {
        try {
            await prisma.clienteFiscal.create({ data: { clienteUuid: c.UUID, inscricaoEstadual: ieNova } });
        } catch (e) {
            if (e && e.code === 'P2002') throw await conflito();   // alguém criou a linha fiscal no intervalo
            throw e;
        }
    }
    // Mesmo efeito do diagnóstico em lote (`clientes-preencher-ie-sefaz`): o cadastro passa a ser contribuinte. Falha aqui não desfaz a IE.
    try { await prisma.cliente.update({ where: { UUID: c.UUID }, data: { Indicador_Inscricao_Estadual: 'CONTRIBUINTE' } }); }
    catch (e) { console.error('[RevisaoIe] IE gravada, mas o indicador não atualizou:', e.message); }
    try {
        await prisma.auditLog.create({
            data: {
                acao: 'REVISAO_IE_CLIENTE',
                entidade: 'Cliente',
                entidadeId: c.UUID,
                detalhes: `IE gravada pela revisão de clientes sem IE: ${c.Nome} (CNPJ ${cnpj}) · IE nova ${ieNova} (antes: vazia; indicador antes: ${c.Indicador_Inscricao_Estadual || 'vazio'}) · origem ${modo}${situacao ? ` (SEFAZ: ${situacao})` : ' (digitada, sem confirmação da SEFAZ)'}`.slice(0, 1900),
                usuarioId: usuario.id || 'desconhecido',
                usuarioNome: usuario.nome || '(sem nome)',
            },
        });
    } catch (e) { console.error('[RevisaoIe] falha no audit log (a IE JÁ foi gravada):', e.message); }
    // Histórico de alterações do cliente (quem/quando/antes→depois) — best-effort: `registrarDiff` nunca lança.
    await historico.registrarDiff({
        clienteId: c.UUID, ator: { id: usuario.id || null, nome: usuario.nome || null }, tela: 'Revisão de clientes sem IE',
        antes: { Inscricao_Estadual: ieBruta ?? null, Indicador_Inscricao_Estadual: c.Indicador_Inscricao_Estadual ?? null },
        depois: { Inscricao_Estadual: ieNova, Indicador_Inscricao_Estadual: 'CONTRIBUINTE' },
        campos: ['Inscricao_Estadual', 'Indicador_Inscricao_Estadual'],
    });
    try { console.log(`[RevisaoIe] IE ${ieNova} gravada no cliente ${c.Nome} (${cnpj}) por ${usuario.nome || usuario.id} · origem ${modo}`); } catch { /* log não bloqueia */ }
    return { ok: true, clienteUuid: c.UUID, cnpj, inscricaoEstadual: ieNova, origem: modo, situacao };
}

/**
 * Marca UM cliente CNPJ sem IE como CONTRIBUINTE ISENTO (indicador `CONTRIBUINTE_ISENTO`) — a outra saída da regra do dono
 * ("ou tem inscrição estadual ou é ISENTO"). Antes de gravar consulta a SEFAZ: se ela devolver uma IE HABILITADA para o CNPJ,
 * RECUSA (409) mandando gravar a IE — marcar isento quem tem IE geraria nota errada (rejeição 232). SEFAZ fora do ar, CNPJ
 * alfanumérico ou cliente sem UF: aceita e registra `origem: 'MANUAL'` (decisão da equipe, sem confirmação).
 * Idempotente (já isento → `jaEstava: true`, nada gravado, sem AuditLog) e com gravação CONDICIONAL (só grava se o indicador e
 * a IE continuam como lidos — a consulta à SEFAZ leva segundos e outro admin pode ter mexido). Nunca mexe no que já tem IE.
 */
async function marcarIsento(uuid, usuario = {}) {
    const { c, cnpj, ieAtual, indicadorBruto } = await carregarClienteSemIe(uuid);
    if (ieAtual) throw new ErroRevisaoIe(409, `Este cliente já tem inscrição estadual gravada (${ieAtual}) — não precisa ser marcado como isento. Nada foi alterado.`);
    if (normalizarIndicadorIe(indicadorBruto) === 'CONTRIBUINTE_ISENTO') {
        return { ok: true, jaEstava: true, clienteUuid: c.UUID, cnpj, indicador: 'CONTRIBUINTE_ISENTO', origem: null, situacao: null };
    }
    let origem = 'MANUAL';
    let situacao = null;
    const uf = ufDoCliente(c);
    if (/^\d{14}$/.test(cnpj) && uf) {
        const r = await naFila(() => consultarIeSefaz(cnpj, uf));
        if (r.ok && r.ie && r.situacaoIe === 'HABILITADO') {
            throw new ErroRevisaoIe(409, `A SEFAZ informa que este CNPJ TEM inscrição estadual habilitada (${r.ie}). Grave a inscrição estadual em vez de marcar como isento. Nada foi alterado.`);
        }
        if (r.ok) { origem = 'SEFAZ'; situacao = r.ie ? (r.situacaoIe || null) : 'SEM_IE'; }
    }
    // Gravação condicional (compare-and-swap): indicador e IE ainda como lidos.
    const r = await prisma.cliente.updateMany({
        where: {
            UUID: c.UUID,
            Indicador_Inscricao_Estadual: indicadorBruto,
            OR: [{ fiscal: null }, { fiscal: { inscricaoEstadual: null } }, { fiscal: { inscricaoEstadual: '' } }],
        },
        data: { Indicador_Inscricao_Estadual: 'CONTRIBUINTE_ISENTO' },
    });
    if (r.count !== 1) {
        const agora = await prisma.cliente.findUnique({ where: { UUID: c.UUID }, select: { Indicador_Inscricao_Estadual: true, fiscal: { select: { inscricaoEstadual: true } } } });
        const x = String(agora?.fiscal?.inscricaoEstadual || '').replace(/\D/g, '');
        if (!x && normalizarIndicadorIe(agora?.Indicador_Inscricao_Estadual) === 'CONTRIBUINTE_ISENTO') {
            return { ok: true, jaEstava: true, clienteUuid: c.UUID, cnpj, indicador: 'CONTRIBUINTE_ISENTO', origem: null, situacao: null };   // outra pessoa marcou no mesmo instante
        }
        throw new ErroRevisaoIe(409, x
            ? `Outra pessoa acabou de gravar a inscrição estadual deste cliente (${x}). Nada foi alterado — atualize a lista.`
            : 'O cadastro deste cliente mudou enquanto a SEFAZ era consultada. Nada foi alterado — atualize a lista e tente de novo.');
    }
    try {
        await prisma.auditLog.create({
            data: {
                acao: 'REVISAO_IE_CLIENTE_ISENTO',
                entidade: 'Cliente',
                entidadeId: c.UUID,
                detalhes: `Cliente marcado como Contribuinte Isento pela revisão de clientes sem IE: ${c.Nome} (CNPJ ${cnpj}) · indicador antes: ${indicadorBruto || 'vazio'} · origem ${origem}${origem === 'SEFAZ' ? ` (SEFAZ: ${situacao === 'SEM_IE' ? 'sem inscrição estadual' : `IE não habilitada (${situacao})`})` : ' (decisão manual, sem confirmação da SEFAZ)'}`.slice(0, 1900),
                usuarioId: usuario.id || 'desconhecido',
                usuarioNome: usuario.nome || '(sem nome)',
            },
        });
    } catch (e) { console.error('[RevisaoIe] falha no audit log (o cliente JÁ foi marcado isento):', e.message); }
    await historico.registrarDiff({
        clienteId: c.UUID, ator: { id: usuario.id || null, nome: usuario.nome || null }, tela: 'Revisão de clientes sem IE',
        antes: { Indicador_Inscricao_Estadual: indicadorBruto }, depois: { Indicador_Inscricao_Estadual: 'CONTRIBUINTE_ISENTO' },
        campos: ['Indicador_Inscricao_Estadual'],
    });
    try { console.log(`[RevisaoIe] ${c.Nome} (${cnpj}) marcado CONTRIBUINTE_ISENTO por ${usuario.nome || usuario.id} · origem ${origem}`); } catch { /* log não bloqueia */ }
    return { ok: true, jaEstava: false, clienteUuid: c.UUID, cnpj, indicador: 'CONTRIBUINTE_ISENTO', origem, situacao };
}

module.exports = { listar, consultar, gravar, marcarIsento, ErroRevisaoIe, INTERVALO_MIN_MS, _injetarConsultor };
