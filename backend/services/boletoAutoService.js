// =====================================================================
// BOLETO AUTOMÁTICO (pedido do dono, 12/2026): faturou → o app já faz o boleto Asaas e
// deixa o PDF original baixado, 1 por vez com 3s de pausa.
//
// Chave: app_configs `boleto_auto` = { ativo, desde }. Sem a chave (ou ativo=false) NÃO
// emite nem baixa nada. Liga/desliga em POST /api/admin-exec/boleto-pdf/config.
//
// Totalmente separado da emissão da NF-e: só LÊ as notas autorizadas. Nada aqui pode
// atrasar, bloquear ou desfazer uma nota.
//
// Regras de segurança (NÃO afrouxar — o risco é cobrar o cliente em dobro):
//  - parcela com QUALQUER boleto (inclusive cancelado) nunca é emitida pelo robô;
//  - tudo é conferido de novo imediatamente antes de emitir;
//  - a linha é reservada com updateMany condicional (no deploy há 2 containers);
//  - antes de TODA emissão (e portanto de toda repetição), pergunta ao Asaas se a cobrança já existe lá.
// =====================================================================
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const prisma = require('../config/database');
const asaasService = require('./asaasService');
const asaasRitmo = require('./asaasRitmo');
const impressaoLoteService = require('./impressaoLoteService');

const CHAVE_CONFIG = 'boleto_auto';
const JANELA_DIAS = 7;
const MAX_POR_CICLO = 10;
const ESCADA_MIN = [1, 5, 15, 60, 180, 360];
const ESPERA_1O_DOWNLOAD_MS = 30 * 1000;
const RESERVA_EMISSAO_MS = 10 * 60 * 1000;
const RESERVA_DOWNLOAD_MS = 5 * 60 * 1000;
const PAUSA_403_MIN = 10;

const depois = (ms) => new Date(Date.now() + ms);
const corteJanela = () => new Date(Date.now() - JANELA_DIAS * 24 * 3600 * 1000);
const curto = (t) => String(t || 'erro').slice(0, 300);

// Erro que vai para o log ou para `ultimoErro`: sem nome, e-mail nem documento do cliente.
function semDadosDoCliente(e) {
    if (String(e?.name || '').startsWith('Prisma')) return `erro de banco (${e.code || e.name})`; // a mensagem repete os dados
    return curto(String(e?.message || 'erro')
        .replace(/"[\s\S]*"/g, '"(omitido)"') // da 1ª à última aspa: nome com aspas também some
        .replace(/\S+@\S+/g, '(e-mail)')
        .replace(/\b\d{11,14}\b/g, '(documento)'));
}

// ── Chave liga/desliga ──────────────────────────────────────────────
async function lerConfig() {
    const cfg = await prisma.appConfig.findUnique({ where: { key: CHAVE_CONFIG } });
    const v = cfg?.value && typeof cfg.value === 'object' ? cfg.value : {};
    const desde = v.desde ? new Date(v.desde) : null;
    const valida = !!desde && !Number.isNaN(desde.getTime());
    // sem marco válido não há como saber a partir de quando emitir → desligado
    return { ativo: v.ativo === true && valida, desde: valida ? desde : null };
}

// Ao LIGAR grava desde=agora (nada do que foi faturado antes ganha boleto sozinho).
async function definirAtivo(ativo) {
    const atual = await lerConfig();
    const desde = ativo && !atual.ativo ? new Date() : atual.desde;
    const value = { ativo: !!ativo, desde: desde ? desde.toISOString() : null };
    await prisma.appConfig.upsert({
        where: { key: CHAVE_CONFIG },
        create: { key: CHAVE_CONFIG, value },
        update: { value }
    });
    return value;
}

// ── Elegibilidade ───────────────────────────────────────────────────
const selectParcela = (corteNota) => ({
    id: true, status: true, valor: true, valorPago: true, valorDescontoTotal: true,
    pagamentos: { where: { estornado: false }, select: { id: true }, take: 1 },
    cobrancasRota: { where: { status: { in: ['COBRADA', 'BAIXADA'] } }, select: { id: true }, take: 1 },
    cobrancasAsaas: { where: { tipo: 'BOLETO' }, select: { id: true, status: true }, orderBy: { createdAt: 'desc' } },
    contaReceber: {
        select: {
            status: true,
            pedido: {
                select: {
                    id: true, numero: true, especial: true, bonificacao: true, cancelado: true,
                    statusEnvio: true, situacaoCA: true, tipoPagamento: true, nomeCondicaoPagamento: true,
                    idVendaContaAzul: true, caBoletos: true, statusEntrega: true,
                    // o que o motorista/Delivery/Auditoria lançou na entrega (ainda sem conferência do Caixa)
                    pagamentosReais: { where: { valor: { gt: 0 } }, select: { formaPagamentoNome: true, cobrancaAsaasId: true } },
                    entregasDiretas: { where: { desfeitaEm: null, valorJaPago: { gt: 0 } }, select: { id: true }, take: 1 },
                    devolucoes: { where: { status: 'ATIVA' }, select: { id: true }, take: 1 },
                    // EXPIRADO entra: o asaasService trata PIX expirado como ainda pagável
                    cobrancasAsaas: { where: { tipo: 'PIX', status: { in: ['PENDENTE', 'RECEBIDO', 'EXPIRADO'] } }, select: { id: true }, take: 1 },
                    notasFiscaisApp: {
                        where: { tipo: 'VENDA', status: 'AUTORIZADO', ambiente: 'producao', criadoEm: { gte: corteNota } },
                        select: { id: true }, take: 1
                    }
                }
            }
        }
    }
});

// Em pedido de boleto o próprio checkout grava uma linha em pagamentosReais com o nome da
// condição ("7 dias - Boleto") — isso NÃO é dinheiro recebido. Qualquer outra forma
// (dinheiro, Pix, cartão, "Vendedor/Escritório responsável"...) significa que a cobrança
// tomou outro caminho: o robô não emite.
function ehLancamentoDoProprioBoleto(pg, pedido) {
    const norm = (t) => String(t || '').trim().toLowerCase();
    if (pg.cobrancaAsaasId) return false; // PIX Asaas pago na entrega
    const nome = norm(pg.formaPagamentoNome);
    return /boleto/.test(nome) || (!!nome && nome === norm(pedido.nomeCondicaoPagamento));
}

/** Devolve null se a parcela PODE ganhar boleto automático; senão o motivo. */
function motivoInelegivel(parcela) {
    if (!parcela) return 'parcela não existe mais';
    const conta = parcela.contaReceber;
    const p = conta?.pedido;
    if (!p) return 'sem pedido';
    if (p.especial) return 'pedido especial';
    if (p.bonificacao) return 'bonificação';
    if (p.cancelado) return 'pedido cancelado';
    if (p.statusEnvio === 'EXCLUIDO') return 'pedido excluído';
    if (p.situacaoCA !== 'FATURADO') return 'pedido não está faturado';
    if (!impressaoLoteService.A_PRAZO(p)) return 'condição não é boleto';
    if (!p.notasFiscaisApp.length) return 'sem NF-e de venda autorizada dentro do período';
    if (p.idVendaContaAzul || (Array.isArray(p.caBoletos) && p.caBoletos.length > 0)) return 'venda do Conta Azul (pode já ter boleto lá)';
    if (p.devolucoes.length) return 'tem devolução';
    // PENDENTE (ainda não saiu) e ENTREGUE são normais; só devolução na entrega bloqueia
    if (['DEVOLVIDO', 'ENTREGUE_PARCIAL'].includes(p.statusEntrega)) return `entrega ${p.statusEntrega}`;
    if (p.pagamentosReais.some(pg => !ehLancamentoDoProprioBoleto(pg, p))) return 'pagamento ou outra forma de cobrança lançada na entrega';
    if (p.entregasDiretas.length) return 'valor pago antes da entrega';
    if (parcela.cobrancasRota.length) return 'parcela já cobrada na rota';
    if (p.cobrancasAsaas.length) return 'já tem PIX no pedido';
    if (['QUITADO', 'CANCELADO'].includes(conta.status)) return `conta ${conta.status}`;
    if (parcela.status !== 'PENDENTE') return `parcela ${parcela.status}`;
    if (Number(parcela.valorPago || 0) > 0 || parcela.pagamentos.length) return 'parcela com pagamento lançado';
    if (Number(parcela.valor) - Number(parcela.valorDescontoTotal || 0) <= 0) return 'parcela sem saldo';
    if (parcela.cobrancasAsaas.length) return 'parcela já teve boleto';
    return null;
}

// Cria as linhas EMITIR das parcelas elegíveis das notas autorizadas desde o marco.
async function descobrirEmissoes(desde) {
    const corte = new Date(Math.max(desde.getTime(), corteJanela().getTime()));
    const notas = await prisma.notaFiscalApp.findMany({
        where: {
            tipo: 'VENDA', status: 'AUTORIZADO', ambiente: 'producao', criadoEm: { gte: corte },
            pedido: { especial: false, bonificacao: false, cancelado: false, situacaoCA: 'FATURADO' }
        },
        select: { pedidoId: true }
    });
    if (!notas.length) return 0;
    const parcelas = await prisma.parcela.findMany({
        where: {
            status: 'PENDENTE',
            contaReceber: { pedidoId: { in: [...new Set(notas.map(n => n.pedidoId))] }, status: { notIn: ['QUITADO', 'CANCELADO'] } },
            cobrancasAsaas: { none: { tipo: 'BOLETO' } }
        },
        select: selectParcela(corte)
    });
    if (!parcelas.length) return 0;
    const naFila = new Set((await prisma.boletoFila.findMany({
        where: { parcelaId: { in: parcelas.map(p => p.id) } }, select: { parcelaId: true }
    })).map(l => l.parcelaId));
    const novas = parcelas.filter(p => !naFila.has(p.id) && !motivoInelegivel(p));
    if (!novas.length) return 0;
    const r = await prisma.boletoFila.createMany({
        data: novas.map(p => ({ parcelaId: p.id, pedidoId: p.contaReceber.pedido.id, estado: 'EMITIR' })),
        skipDuplicates: true
    });
    return r.count;
}

// Só confere se o arquivo existe (a varredura roda a cada 60s: não vale ler o PDF inteiro)
const temPdf = (c) => fs.existsSync(path.join(impressaoLoteService.DIR_CACHE, impressaoLoteService.nomeCacheBoletoAsaas(c)));

// Boletos PENDENTE sem PDF em cache (inclusive os emitidos à mão) entram na fila de download.
async function descobrirDownloads(desde) {
    const corte = new Date(Math.min(desde.getTime(), corteJanela().getTime()));
    const cobrancas = await prisma.cobrancaAsaas.findMany({
        where: {
            tipo: 'BOLETO', status: 'PENDENTE', ambiente: asaasService.AMBIENTE,
            parcelaId: { not: null }, boletoUrl: { not: null }, createdAt: { gte: corte }
        },
        select: { id: true, asaasPaymentId: true, vencimento: true, valor: true, parcelaId: true, pedidoId: true, createdAt: true },
        orderBy: { createdAt: 'asc' }
    });
    const semPdf = new Map(); // parcelaId → cobrança mais nova
    for (const c of cobrancas) {
        if (!temPdf(c)) semPdf.set(c.parcelaId, c);
    }
    if (!semPdf.size) return 0;
    const linhas = new Map((await prisma.boletoFila.findMany({ where: { parcelaId: { in: [...semPdf.keys()] } } }))
        .map(l => [l.parcelaId, l]));

    let enfileiradas = 0;
    const novas = [];
    for (const [parcelaId, c] of semPdf) {
        const quando = new Date(Math.max(Date.now(), new Date(c.createdAt).getTime() + ESPERA_1O_DOWNLOAD_MS));
        const linha = linhas.get(parcelaId);
        if (!linha) {
            novas.push({ parcelaId, pedidoId: c.pedidoId, cobrancaId: c.id, estado: 'BAIXAR', proximaEm: quando });
            continue;
        }
        // Já na fila (ou desistido) para ESTA cobrança → não mexe. OK sem PDF = vencimento/valor mudou.
        if (linha.cobrancaId === c.id && ['BAIXAR', 'ERRO'].includes(linha.estado)) continue;
        const r = await prisma.boletoFila.updateMany({
            where: { id: linha.id, estado: linha.estado, atualizadoEm: linha.atualizadoEm },
            data: { estado: 'BAIXAR', cobrancaId: c.id, tentativas: 0, proximaEm: quando, ultimoErro: null, httpStatus: null }
        });
        enfileiradas += r.count;
    }
    if (novas.length) enfileiradas += (await prisma.boletoFila.createMany({ data: novas, skipDuplicates: true })).count;
    return enfileiradas;
}

// ── Emissão ─────────────────────────────────────────────────────────
// Cobranças que o Asaas já tem para esta parcela (externalReference = parcelaId,
// o mesmo que asaasService.criarBoletoParcela grava).
async function consultarNoAsaas(parcelaId) {
    let chave = process.env.ASAAS_API_KEY || '';
    if (chave.startsWith('aact_')) chave = '$' + chave; // EasyPanel engole o "$"
    const base = chave.includes('hmlg') ? 'https://api-sandbox.asaas.com/v3' : 'https://api.asaas.com/v3';
    const resp = await axios.get(`${base}/payments`, {
        params: { externalReference: parcelaId, limit: 10 },
        headers: { access_token: chave, 'User-Agent': 'CA-Hardt-App' },
        timeout: 20000
    });
    if (!Array.isArray(resp.data?.data)) throw new Error('Asaas: resposta inesperada ao procurar a cobrança.');
    return resp.data.data.filter(p => !p.deleted);
}

// Parcela que deixou de ser elegível: se alguém já fez o boleto à mão, segue para o download.
async function encerrarInelegivel(linha, parcela, motivo) {
    const vivo = parcela?.cobrancasAsaas?.find(c => c.status === 'PENDENTE');
    await prisma.boletoFila.updateMany({
        where: { id: linha.id, estado: 'EMITIR' },
        data: vivo
            ? { estado: 'BAIXAR', cobrancaId: vivo.id, tentativas: 0, proximaEm: depois(ESPERA_1O_DOWNLOAD_MS), ultimoErro: null }
            : { estado: 'IGNORADO', ultimoErro: curto(motivo) }
    });
    return vivo ? 'ja_tinha_boleto' : 'ignorado';
}

async function registrarFalhaEmissao({ id: linhaId, parcelaId }, tentativa, e) {
    const definitivo = e.statusCode === 400;
    const acabou = definitivo || tentativa > ESCADA_MIN.length;
    await prisma.boletoFila.updateMany({
        where: { id: linhaId, estado: 'EMITIR' },
        data: {
            estado: acabou ? 'ERRO' : 'EMITIR',
            tentativas: tentativa,
            ...(acabou ? {} : { proximaEm: depois(ESCADA_MIN[tentativa - 1] * 60000) }),
            ultimoErro: semDadosDoCliente(e),
            httpStatus: e.response?.status || e.statusCode || null
        }
    });
    console.error(`[BoletoAuto] Falha ao emitir parcela ${parcelaId} (tentativa ${tentativa}${acabou ? ', desisti' : ''}): ${semDadosDoCliente(e)}`);
    return acabou ? 'erro' : 'reagendado';
}

async function processarEmissao(linha, corte) {
    const carregar = () => prisma.parcela.findUnique({ where: { id: linha.parcelaId }, select: selectParcela(corte) });

    // 1ª conferência fora da fila: quem não vai ser emitido não gasta a vez
    const previa = await carregar();
    const motivoPrevio = motivoInelegivel(previa);
    if (motivoPrevio) return encerrarInelegivel(linha, previa, motivoPrevio);

    return asaasRitmo.emissao.rodar(async ({ semChamada }) => {
        const tentativa = linha.tentativas + 1;
        // Reserva: só um processo consegue (o outro vê `tentativas` já alterado)
        const reserva = await prisma.boletoFila.updateMany({
            where: { id: linha.id, estado: 'EMITIR', tentativas: linha.tentativas, proximaEm: { lte: new Date() } },
            data: { tentativas: tentativa, proximaEm: depois(RESERVA_EMISSAO_MS) }
        });
        if (!reserva.count) { semChamada(); return 'reservado_por_outro'; }

        try {
            // Revalida TUDO agora: um clique no app pode ter emitido enquanto esperávamos
            const parcela = await carregar();
            const motivo = motivoInelegivel(parcela);
            if (motivo) { semChamada(); return await encerrarInelegivel(linha, parcela, motivo); }

            // SEMPRE pergunta antes (repetição do robô OU um clique que caiu depois de criar lá)
            const noAsaas = await consultarNoAsaas(linha.parcelaId);
            if (noAsaas.length) {
                await prisma.boletoFila.updateMany({
                    where: { id: linha.id, estado: 'EMITIR' },
                    data: { estado: 'ERRO', ultimoErro: curto(`conferir no Asaas: já existe ${noAsaas.map(p => p.id).join(', ')} para esta parcela, sem registro no app`) }
                });
                console.error(`[BoletoAuto] Parcela ${linha.parcelaId} já tem cobrança no Asaas sem registro local — NÃO emiti.`);
                return 'erro';
            }

            const cobranca = await asaasService.criarBoletoParcela({ parcelaId: linha.parcelaId, criadoPorId: null });
            await prisma.boletoFila.update({
                where: { id: linha.id },
                data: { estado: 'BAIXAR', cobrancaId: cobranca.id, tentativas: 0, proximaEm: depois(ESPERA_1O_DOWNLOAD_MS), ultimoErro: null, httpStatus: null }
            });
            console.log(`[BoletoAuto] Boleto emitido — pedido #${parcela.contaReceber.pedido.numero ?? '?'} (${cobranca.asaasPaymentId}).`);
            return 'emitido';
        } catch (e) {
            if (e.statusCode === 400) semChamada(); // recusa do próprio app, nem chegou ao Asaas
            return registrarFalhaEmissao(linha, tentativa, e);
        }
    });
}

// ── Download do PDF ─────────────────────────────────────────────────
async function processarDownload(linha) {
    const reserva = await prisma.boletoFila.updateMany({
        where: { id: linha.id, estado: 'BAIXAR', tentativas: linha.tentativas, proximaEm: { lte: new Date() } },
        data: { proximaEm: depois(RESERVA_DOWNLOAD_MS) }
    });
    if (!reserva.count) return 'reservado_por_outro';
    const gravar = (data) => prisma.boletoFila.updateMany({ where: { id: linha.id, estado: 'BAIXAR' }, data });

    const cob = linha.cobrancaId ? await prisma.cobrancaAsaas.findUnique({
        where: { id: linha.cobrancaId },
        select: { id: true, asaasPaymentId: true, vencimento: true, valor: true, boletoUrl: true, status: true }
    }) : null;
    if (!cob || !['PENDENTE', 'EXPIRADO'].includes(cob.status)) {
        await gravar({ estado: 'IGNORADO', ultimoErro: curto(cob ? `boleto ${cob.status}` : 'boleto não encontrado') });
        return 'ignorado';
    }

    try {
        if (!cob.boletoUrl) throw new Error('boleto sem link no Asaas');
        await impressaoLoteService.pdfBoletoAsaas(cob);
        if (!impressaoLoteService.boletoEmCache(cob)) throw new Error('o PDF baixou mas não foi gravado no cache');
        await gravar({ estado: 'OK', ultimoErro: null, httpStatus: 200 });
        return 'baixado';
    } catch (e) {
        if (e.code === 'ASAAS_PAUSADO') { // não gasta tentativa
            await gravar({ proximaEm: new Date(asaasRitmo.download.pausadaAte() || Date.now() + 60000) });
            return 'pausado';
        }
        const st = e.response?.status || null;
        const tentativa = linha.tentativas + 1;
        const acabou = st === 404 || st === 410 || tentativa > ESCADA_MIN.length;
        const esperaMin = acabou ? 0 : Math.max(ESCADA_MIN[tentativa - 1], st === 403 ? PAUSA_403_MIN : 0);
        await gravar({
            estado: acabou ? 'ERRO' : 'BAIXAR',
            tentativas: tentativa,
            ...(acabou ? {} : { proximaEm: depois(esperaMin * 60000) }),
            ultimoErro: st ? `download recusado (HTTP ${st})` : semDadosDoCliente(e),
            httpStatus: st
        });
        return acabou ? 'erro' : 'reagendado';
    }
}

// ── Ciclo do worker ─────────────────────────────────────────────────
let _rodando = false;

/** Um ciclo: descobre, emite e baixa (no máximo MAX_POR_CICLO itens). Nunca lança. */
async function executar({ max = MAX_POR_CICLO } = {}) {
    if (_rodando) return { pulado: true, motivo: 'ciclo anterior ainda em andamento' };
    _rodando = true;
    try {
        if (!asaasService.configurado()) return { pulado: true, motivo: 'Asaas não configurado (sem ASAAS_API_KEY)' };
        if (require('./backupService').ambienteLocal()) return { pulado: true, motivo: 'ambiente local' };
        const config = await lerConfig();
        if (!config.ativo) return { pulado: true, motivo: 'desligado' };

        const resumo = { ok: true, novasEmissoes: 0, novosDownloads: 0, resultados: {} };
        const contar = (r) => { resumo.resultados[r] = (resumo.resultados[r] || 0) + 1; };
        resumo.novasEmissoes = await descobrirEmissoes(config.desde);
        resumo.novosDownloads = await descobrirDownloads(config.desde);

        const corte = new Date(Math.max(config.desde.getTime(), corteJanela().getTime()));
        const buscar = (estado, take) => prisma.boletoFila.findMany({
            where: { estado, proximaEm: { lte: new Date() } }, orderBy: { proximaEm: 'asc' }, take
        });

        let usados = 0;
        for (const linha of await buscar('EMITIR', max)) {
            if (!(await lerConfig()).ativo) break; // desligaram no meio do ciclo
            usados++;
            try { contar(await processarEmissao(linha, corte)); }
            catch (e) { console.error('[BoletoAuto] emissão:', semDadosDoCliente(e)); contar('falha_interna'); }
        }
        if (max > usados) {
            for (const linha of await buscar('BAIXAR', max - usados)) {
                if (asaasRitmo.download.pausadaAte()) break; // 403 recente: espera os 10 min
                try { contar(await processarDownload(linha)); }
                catch (e) { console.error('[BoletoAuto] download:', semDadosDoCliente(e)); contar('falha_interna'); }
            }
        }
        return resumo;
    } catch (e) {
        console.error('[BoletoAuto] erro no ciclo:', semDadosDoCliente(e));
        return { ok: false, erro: semDadosDoCliente(e) };
    } finally {
        _rodando = false;
    }
}

module.exports = {
    executar, lerConfig, definirAtivo, motivoInelegivel, consultarNoAsaas,
    CHAVE_CONFIG, ESCADA_MIN, MAX_POR_CICLO
};
