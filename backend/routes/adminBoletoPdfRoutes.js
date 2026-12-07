// =====================================================================
// Diagnóstico e chave do boleto automático — /api/admin-exec/boleto-pdf
// Header obrigatório: x-admin-secret: <ADMIN_SECRET> (mesma trava do admin-exec).
//   GET  /testar?cobrancaId=  1 download real do PDF no Asaas, ignorando o cache
//   GET  /fila                chave, contagem por estado, últimos erros, avisos do Asaas
//   POST /config {ativo}      liga/desliga (ao ligar grava desde=agora)
// =====================================================================
const express = require('express');
const router = express.Router();
const prisma = require('../config/database');
const { segredoConfere } = require('../utils/segredoConfere');
const asaasService = require('../services/asaasService');
const asaasRitmo = require('../services/asaasRitmo');
const impressaoLoteService = require('../services/impressaoLoteService');
const boletoAuto = require('../services/boletoAutoService');

router.use((req, res, next) => {
    const esperado = process.env.ADMIN_SECRET;
    // Fail-closed: sem segredo configurado no ambiente, ninguém entra.
    if (!esperado) {
        console.error('[admin-exec/boleto-pdf] ADMIN_SECRET não configurado no ambiente — acesso bloqueado.');
        return res.status(503).json({ error: 'Servidor sem ADMIN_SECRET configurado.' });
    }
    const secret = req.headers['x-admin-secret'];
    if (!secret || !segredoConfere(String(secret), esperado)) {
        return res.status(401).json({ error: 'Não autorizado.' });
    }
    next();
});

router.get('/testar', async (req, res) => {
    try {
        const id = req.query.cobrancaId ? String(req.query.cobrancaId) : null;
        const cob = await prisma.cobrancaAsaas.findFirst({
            where: id ? { id, tipo: 'BOLETO' } : { tipo: 'BOLETO', boletoUrl: { not: null }, status: 'PENDENTE' },
            orderBy: { createdAt: 'desc' },
            select: { id: true, asaasPaymentId: true, status: true, vencimento: true, valor: true, boletoUrl: true }
        });
        if (!cob) return res.status(404).json({ error: 'Nenhum boleto encontrado para testar.' });
        if (!cob.boletoUrl) return res.status(400).json({ error: 'Esse boleto está sem link.' });

        const saida = {
            cobrancaId: cob.id,
            asaasPaymentId: cob.asaasPaymentId,
            statusBoleto: cob.status,
            jaEmCache: !!impressaoLoteService.boletoEmCache(cob),
            downloadsPausadosAte: asaasRitmo.download.pausadaAte() ? new Date(asaasRitmo.download.pausadaAte()).toISOString() : null
        };
        // Respeita a fila (1 por vez / 3s), mas ignora a pausa: é um teste pedido à mão
        await asaasRitmo.download.rodar(async () => {
            const inicio = Date.now();
            try {
                const resp = await impressaoLoteService.requisitarPdfBoleto(cob.boletoUrl, { validateStatus: () => true });
                const buf = Buffer.from(resp.data || '');
                saida.httpStatus = resp.status;
                saida.contentType = resp.headers?.['content-type'] || null;
                saida.ehPdf = buf.slice(0, 5).toString() === '%PDF-';
                saida.tamanhoBytes = buf.length;
                saida.server = resp.headers?.server || null;
                saida.cfRay = resp.headers?.['cf-ray'] || null;
                if (!saida.ehPdf) saida.inicioDaResposta = buf.slice(0, 800).toString('utf8').slice(0, 200);
            } catch (e) {
                saida.httpStatus = null;
                saida.erroRede = `${e.code || ''} ${e.message}`.trim();
            }
            saida.tempoMs = Date.now() - inicio;
        }, { prazoAte: Date.now() + 60000 });
        res.json(saida);
    } catch (e) {
        console.error('[admin-exec/boleto-pdf] testar:', e.message);
        res.status(500).json({ error: e.message });
    }
});

router.get('/fila', async (req, res) => {
    try {
        const [config, grupos, erros, cfgAsaas] = await Promise.all([
            boletoAuto.lerConfig(),
            prisma.boletoFila.groupBy({ by: ['estado'], _count: { _all: true } }),
            prisma.boletoFila.findMany({
                where: { ultimoErro: { not: null } },
                orderBy: { atualizadoEm: 'desc' },
                take: 20,
                select: { parcelaId: true, pedidoId: true, cobrancaId: true, estado: true, tentativas: true, proximaEm: true, ultimoErro: true, httpStatus: true, atualizadoEm: true }
            }),
            asaasService.obterConfig()
        ]);
        res.json({
            chave: { ativo: config.ativo, desde: config.desde },
            porEstado: Object.fromEntries(grupos.map(g => [g.estado, g._count._all])),
            ultimosErros: erros,
            avisosAsaas: !!cfgAsaas.avisosAsaas,
            downloadsPausadosAte: asaasRitmo.download.pausadaAte() ? new Date(asaasRitmo.download.pausadaAte()).toISOString() : null,
            asaasConfigurado: asaasService.configurado()
        });
    } catch (e) {
        console.error('[admin-exec/boleto-pdf] fila:', e.message);
        res.status(500).json({ error: e.message });
    }
});

router.post('/config', async (req, res) => {
    try {
        const ativo = req.body?.ativo;
        if (typeof ativo !== 'boolean') return res.status(400).json({ error: 'Informe { "ativo": true } ou { "ativo": false }.' });
        const chave = await boletoAuto.definirAtivo(ativo);
        console.log(`[BoletoAuto] Chave ${ativo ? 'LIGADA' : 'desligada'} via admin-exec (desde ${chave.desde}).`);
        res.json({ ok: true, chave });
    } catch (e) {
        console.error('[admin-exec/boleto-pdf] config:', e.message);
        res.status(500).json({ error: e.message });
    }
});

module.exports = router;
