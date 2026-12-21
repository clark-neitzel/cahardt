/**
 * CHAVE da trava "CNPJ sem inscrição estadual NÃO emite nota" (pedido do dono, 21/12/2026).
 *
 * Regra de negócio (utils/cadastroFiscal.js): CNPJ ou tem IE ou é "Contribuinte Isento"; CPF não muda.
 *   - A trava do CADASTRO (criar/editar cliente) NÃO tem chave: vale sempre.
 *   - A trava da NOTA (emissão de venda / bonificação / devolução) tem esta chave, que NASCE DESLIGADA:
 *     existem ~200 CNPJs ativos sem IE em produção — ligar antes de revisá-los travaria o faturamento deles.
 *     Desligada = a nota sai EXATAMENTE como sempre saiu.
 *
 * Chave `cadastro_ie_config` em `app_configs`: `{ exigirNaNota: boolean }` — mesmo padrão de
 * `clienteNomeCadastroService.js`: leitura FRESCA na hora de decidir (sem cache), FAIL-OPEN (erro ao ler = desligado,
 * nunca derruba a emissão).
 */
const prisma = require('../config/database');

const CHAVE = 'cadastro_ie_config';
const PADRAO = Object.freeze({ exigirNaNota: false });

const normalizarCfg = (valor) => ({
    exigirNaNota: !!(valor && typeof valor === 'object' && !Array.isArray(valor) && valor.exigirNaNota === true),
});

/** Leitura FRESCA — usada na hora de decidir bloqueio. FAIL-OPEN: erro = desligado. */
const lerConfigFresca = async () => {
    try {
        const linha = await prisma.appConfig.findUnique({ where: { key: CHAVE } });
        return normalizarCfg(linha?.value);
    } catch (e) {
        console.error('[CadastroIe] Falha ao ler a chave (segue SEM bloquear):', e.message);
        return { ...PADRAO };
    }
};

/** Grava a chave (só o ADMIN chama — a rota confere). Devolve { anterior, atual }. */
const salvarConfig = async (parcial = {}, quem = {}) => {
    const anterior = await lerConfigFresca();
    const atual = { ...anterior };
    if (parcial.exigirNaNota !== undefined) atual.exigirNaNota = parcial.exigirNaNota === true;
    const value = { ...atual, atualizadoEm: new Date().toISOString(), atualizadoPorId: quem.id || null, atualizadoPorNome: quem.nome || null };
    await prisma.appConfig.upsert({ where: { key: CHAVE }, update: { value }, create: { key: CHAVE, value } });
    return { anterior, atual };
};

module.exports = { CHAVE, PADRAO, normalizarCfg, lerConfigFresca, salvarConfig };
