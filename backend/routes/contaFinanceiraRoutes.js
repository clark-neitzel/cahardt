const express = require('express');
const router = express.Router();
const contaFinanceiraController = require('../controllers/contaFinanceiraController');

// Criar/editar conta: SÓ admin humano (agente com token nunca passa). Não existe DELETE de propósito:
// a conta fica ligada a baixas, transferências e extratos — para tirar de uso, inativa-se (PUT ativo:false).
function exigirAdmin(req, res, next) {
    if (req.user?.agente === true || req.user?.permissoes?.admin !== true) {
        return res.status(403).json({ error: 'Apenas administradores podem cadastrar ou editar contas.', codigo: 'SEM_PERMISSAO' });
    }
    next();
}

router.get('/', contaFinanceiraController.listar);
router.post('/', exigirAdmin, contaFinanceiraController.criar);
router.put('/:id', exigirAdmin, contaFinanceiraController.atualizar);

module.exports = router;
