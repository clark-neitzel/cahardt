const prisma = require('../config/database');
const cadastroService = require('../services/contaFinanceiraCadastroService');

// Erro estruturado do service ({ status, codigo, message }) vira { error, codigo }; o resto é 500 genérico.
function responderErro(res, error, msgGenerica) {
    if (error && error.status) {
        return res.status(error.status).json({ error: error.message, ...(error.codigo ? { codigo: error.codigo } : {}) });
    }
    console.error(msgGenerica, error);
    return res.status(500).json({ error: msgGenerica });
}

const contaFinanceiraController = {
    listar: async (req, res) => {
        try {
            const contas = await prisma.contaFinanceira.findMany({
                orderBy: {
                    nomeBanco: 'asc'
                }
            });
            res.json(contas);
        } catch (error) {
            console.error('Erro ao listar contas financeiras:', error);
            res.status(500).json({ error: 'Erro ao listar contas financeiras' });
        }
    },

    // POST / — cadastra uma conta nova (só admin; ver exigirAdmin na rota)
    criar: async (req, res) => {
        try {
            const conta = await cadastroService.criar(req.body || {});
            res.status(201).json(conta);
        } catch (error) {
            responderErro(res, error, 'Erro ao cadastrar a conta financeira.');
        }
    },

    // PUT /:id — edita nome / ativa / observação (só admin). Tipo não muda.
    atualizar: async (req, res) => {
        try {
            const conta = await cadastroService.atualizar(req.params.id, req.body || {});
            res.json(conta);
        } catch (error) {
            responderErro(res, error, 'Erro ao atualizar a conta financeira.');
        }
    }
};

module.exports = contaFinanceiraController;
