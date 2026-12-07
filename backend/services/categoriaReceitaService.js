/**
 * Categorias de RECEITA não operacional (12/2026) — o que entra no banco sem ser venda.
 * Não é a CategoriaDespesa, e não aceita nome digitado: a lista é fechada (nasce deste seed).
 *
 * `entraNoResultado`: soma no lucro/prejuízo da DRE (linha "Outras receitas")? As duas ficam
 * SEMPRE fora do faturamento (receita faturada/especial) e das estatísticas de venda.
 */
const prisma = require('../config/database');

const CATEGORIAS_PADRAO = Object.freeze([
    Object.freeze({ nome: 'Ressarcimentos e Indenizações', entraNoResultado: true }),
    // Dinheiro de venda feita no sistema antigo (já contada lá): informativo, não soma no resultado.
    Object.freeze({ nome: 'Recebimento de Saldo Anterior (sistema antigo)', entraNoResultado: false })
]);

/** Cria o que faltar. `skipDuplicates`: nunca sobrescreve o que alguém já ajustou no banco. */
async function garantirSeed(db = prisma) {
    return db.categoriaReceita.createMany({ data: CATEGORIAS_PADRAO.map((c) => ({ ...c })), skipDuplicates: true });
}

module.exports = { garantirSeed, CATEGORIAS_PADRAO };
