/**
 * Validação dos PAGAMENTOS de uma entrega — PONTO ÚNICO (12/2026).
 * Saiu de routes/entregas.js sem mudar o comportamento do motorista: agora o mesmo
 * critério vale para a entrega de carga (POST /entregas/:id/concluir), a correção da
 * Auditoria (PATCH /entregas/:id/editar) e a entrega SEM carga do Delivery/balcão
 * (services/entregaDiretaService).
 *
 * Só LÊ o banco. Nenhuma escrita e nenhuma chamada de rede aqui.
 */
const prisma = require('../config/database');
const { PAPEIS_RESPONSAVEL } = require('./recebimentoEntregaService');
const { carregarMapaFormas, formaPermitida, nomesFormasPermitidas } = require('./condicaoRecebimentoService');

// ─────────────────────────────────────────────────────────────────────────────
// RESPONSÁVEL PELA COBRANÇA — quem o SERVIDOR aceita, e de quem
// ─────────────────────────────────────────────────────────────────────────────
// Até 08/2026 o servidor copiava o que o app mandasse: o checkout gravava o usuário
// logado (o MOTORISTA) numa coluna chamada `vendedorResponsavelId`, e um POST feito à
// mão podia pendurar a dívida em QUALQUER pessoa. Agora:
//   • o motorista pode marcar os TRÊS papéis no checkout, INCLUSIVE o dele mesmo
//     (decisão do dono, 08/2026 — "sim, inclusive a dele"). Quem controla isso é a
//     APROVAÇÃO de quem confere o caixa, não uma trava na hora de marcar;
//   • MOTORISTA  → a pessoa é SEMPRE quem está logado (id do payload é IGNORADO);
//   • ESCRITORIO → sem pessoa;
//   • VENDEDOR   → a pessoa VEM DO PAYLOAD (o motorista escolhe da lista);
//   • em qualquer caso a pessoa tem que EXISTIR e estar ATIVA, e papel fora da lista
//     é recusado com 400.
// O papel vai para `responsavelPapel`; a PESSOA continua em `vendedorResponsavelId`
// (uma coluna só de pessoa — ver comentário do schema).

/**
 * Lê a marcação de responsável de UMA linha de pagamento do payload e devolve os três
 * campos já normalizados, ou `{ erro }` com a mensagem para o cliente.
 *
 * `contexto`:
 *   'CHECKOUT'  → POST /:id/concluir (motorista em campo)
 *   'AUDITORIA' → PATCH /:id/editar  (escritório)
 *
 * Compatibilidade: payload antigo, sem `responsavelPapel`, continua funcionando —
 * `vendedorResponsavelId` preenchido vira MOTORISTA no checkout e VENDEDOR na Auditoria
 * (é o que cada tela realmente quer dizer), `escritorioResponsavel` vira ESCRITORIO.
 */
const lerResponsavel = (pgto, { contexto, usuarioLogadoId }) => {
    const vazio = { responsavelPapel: null, vendedorResponsavelId: null, escritorioResponsavel: false };

    let papel = String(pgto?.responsavelPapel || '').trim().toUpperCase();
    if (!papel) {
        // Payload legado (frontend ainda não atualizado)
        if (pgto?.vendedorResponsavelId) papel = contexto === 'CHECKOUT' ? 'MOTORISTA' : 'VENDEDOR';
        else if (pgto?.escritorioResponsavel) papel = 'ESCRITORIO';
        else return vazio;
    }
    if (!PAPEIS_RESPONSAVEL.includes(papel)) {
        return { erro: `Papel de responsável inválido: "${pgto?.responsavelPapel}". Use ${PAPEIS_RESPONSAVEL.join(', ')}.` };
    }

    if (papel === 'ESCRITORIO') {
        return { responsavelPapel: 'ESCRITORIO', vendedorResponsavelId: null, escritorioResponsavel: true };
    }

    // MOTORISTA no checkout: a pessoa é SEMPRE quem está logado. O que vier no payload
    // é descartado de propósito — é o buraco que permitia pendurar a dívida em terceiro.
    // VENDEDOR no checkout é PERMITIDO e a pessoa vem do payload (o motorista escolhe da
    // lista) — ela ainda passa por `validarPessoasResponsaveis` (existe? está ativa?).
    const pessoaId = (papel === 'MOTORISTA' && contexto === 'CHECKOUT')
        ? usuarioLogadoId
        : (pgto?.vendedorResponsavelId || null);

    if (!pessoaId) {
        return { erro: `Marque quem é o ${papel === 'MOTORISTA' ? 'motorista' : 'vendedor'} responsável por este valor.` };
    }
    return { responsavelPapel: papel, vendedorResponsavelId: pessoaId, escritorioResponsavel: false };
};

/**
 * Todas as pessoas apontadas existem? E as pessoas NOVAS estão ativas?
 * Devolve a mensagem de erro ou null.
 *
 * `idsJaMarcados`: pessoas que JÁ constavam como responsáveis neste pedido antes da
 * edição. Elas passam mesmo INATIVAS.
 *
 * ⚠️ Por que a exceção existe: a Auditoria manda `responsavelPapel` em toda linha, então
 * toda linha conta como "declarada" e cai nesta validação — inclusive quando o escritório
 * só quis corrigir o VALOR e nem tocou no responsável. Sem a exceção, bastava a pessoa ter
 * saído da empresa para o PATCH devolver 400, e a única saída do usuário seria reatribuir
 * a dívida a outra pessoa ou tirar o responsável — as duas coisas que esta fatia existe
 * para impedir. E é exatamente quando alguém sai que essas dívidas são auditadas.
 * A tela, aliás, OFERECE a pessoa inativa de propósito ("Fulano (inativo)"); recusar aqui
 * seria o frontend e o backend discordando.
 *
 * Continua barrado: MUDAR o responsável para alguém inativo (id que não estava no pedido).
 * No checkout não se passa `idsJaMarcados` — lá a pessoa é sempre nova e precisa estar ativa.
 */
const validarPessoasResponsaveis = async (linhas, { idsJaMarcados = [] } = {}) => {
    const ids = [...new Set((linhas || []).map(l => l.vendedorResponsavelId).filter(Boolean))];
    if (ids.length === 0) return null;
    const jaMarcados = new Set(idsJaMarcados.filter(Boolean));
    const pessoas = await prisma.vendedor.findMany({
        where: { id: { in: ids } },
        select: { id: true, nome: true, ativo: true }
    });
    for (const id of ids) {
        const pessoa = pessoas.find(p => p.id === id);
        if (!pessoa) return 'Responsável pela cobrança não encontrado no cadastro de usuários.';
        // Manter quem já estava nunca é recusado — só a atribuição NOVA exige pessoa ativa.
        if (!pessoa.ativo && !jaMarcados.has(id)) {
            return `${pessoa.nome} está inativo e não pode ficar como responsável pela cobrança.`;
        }
    }
    return null;
};

/**
 * Linhas de pagamento × saldo que a entrega precisa cobrir (saldo > 0).
 * @param pedidoId           para conferir que o PIX Asaas informado é deste pedido
 * @param pagamentos         linhas vindas da tela
 * @param valorSaldoDevedor  quanto as linhas precisam somar (tolerância de R$ 0,05)
 * @param usuarioLogadoId    quem vira o responsável quando o papel é MOTORISTA ("eu mesmo")
 * @param regrasCondicao     condição de pagamento do pedido (formas permitidas)
 * @returns {{ erro: string } | { operacoesPgto: Array }}
 */
const validarPagamentosDaEntrega = async ({
    pedidoId, pagamentos, valorSaldoDevedor, usuarioLogadoId, regrasCondicao
}) => {
    let somaRecebida = 0;
    const operacoesPgto = [];

    if (!pagamentos || !pagamentos.length) {
        return { erro: `Falta registrar R$ ${valorSaldoDevedor.toFixed(2)} em pagamentos para esta entrega.` };
    }
    for (const pgto of pagamentos) {
        // `!(x > 0)` também barra valor que não é número (NaN passava pela conta e fechava qualquer saldo)
        if (!(Number(pgto?.valor) > 0)) {
            return { erro: 'Cada pagamento deve ter valor maior que R$ 0,00.' };
        }
        somaRecebida += Number(pgto.valor);
        // O servidor NÃO copia mais a marcação do app: decide o papel e, no caso do
        // motorista, quem é a pessoa (o usuário logado).
        const resp = lerResponsavel(pgto, { contexto: 'CHECKOUT', usuarioLogadoId });
        if (resp.erro) return { erro: resp.erro };
        operacoesPgto.push({
            formaPagamentoEntregaId: pgto.formaPagamentoEntregaId,
            formaPagamentoNome: pgto.formaPagamentoNome,
            valor: Number(pgto.valor),
            responsavelPapel: resp.responsavelPapel,
            vendedorResponsavelId: resp.vendedorResponsavelId,
            escritorioResponsavel: resp.escritorioResponsavel,
            cobrancaAsaasId: pgto.cobrancaAsaasId || null
        });
    }

    const erroPessoa = await validarPessoasResponsaveis(operacoesPgto);
    if (erroPessoa) return { erro: erroPessoa };

    // PIX Asaas: pagamento cujo dinheiro o banco JÁ confirmou (QR pago na frente do motorista).
    // Valida que a cobrança é deste pedido, está RECEBIDA, bate o valor e nunca foi usada.
    const idsCobrancaAsaas = operacoesPgto.map(p => p.cobrancaAsaasId).filter(Boolean);
    if (idsCobrancaAsaas.length > 0) {
        const cobrancas = await prisma.cobrancaAsaas.findMany({ where: { id: { in: idsCobrancaAsaas } } });
        for (const op of operacoesPgto.filter(p => p.cobrancaAsaasId)) {
            const cob = cobrancas.find(c => c.id === op.cobrancaAsaasId);
            if (!cob || cob.pedidoId !== pedidoId) {
                return { erro: 'Cobrança PIX não pertence a este pedido.' };
            }
            if (cob.status !== 'RECEBIDO') {
                return { erro: 'O PIX ainda não foi confirmado como pago. Aguarde a confirmação ou remova a linha.' };
            }
            if (Math.abs(Number(cob.valorRecebido ?? cob.valor) - op.valor) > 0.05) {
                return { erro: `Valor do pagamento PIX (R$ ${op.valor.toFixed(2)}) não bate com o PIX recebido (R$ ${Number(cob.valorRecebido ?? cob.valor).toFixed(2)}).` };
            }
            // Padroniza: dinheiro confirmado, sem responsável de dívida
            op.formaPagamentoNome = 'PIX Asaas';
            op.responsavelPapel = null;
            op.escritorioResponsavel = false;
            op.vendedorResponsavelId = null;
        }
        const jaUsada = await prisma.pedidoPagamentoReal.findFirst({
            where: { cobrancaAsaasId: { in: idsCobrancaAsaas } },
            select: { id: true }
        });
        if (jaUsada) {
            return { erro: 'Este PIX já foi registrado em outra entrega.' };
        }
    }

    // Validar formas de recebimento permitidas pela condição
    if (regrasCondicao?.formasRecebimentoPermitidas?.length > 0) {
        // Mesmo critério usado na baixa do caixa (condicaoRecebimentoService)
        const mapaNomes = await carregarMapaFormas(prisma);
        for (const op of operacoesPgto) {
            if (formaPermitida({ regrasCondicao, mapaNomes, ...op })) continue;
            const liberadas = nomesFormasPermitidas({ regrasCondicao, mapaNomes });
            return {
                erro: `Forma de pagamento "${op.formaPagamentoNome}" não é permitida para esta condição.`
                    + (liberadas.length ? ` Use uma das liberadas: ${liberadas.join(', ')}.` : '')
            };
        }
    }

    // Tolerância de centavos
    if (Math.abs(somaRecebida - valorSaldoDevedor) > 0.05) {
        return {
            erro: `A conta não fecha: Saldo do Pedido (R$ ${valorSaldoDevedor.toFixed(2)}) e Pagamentos Apontados (R$ ${somaRecebida.toFixed(2)}).`
        };
    }

    return { operacoesPgto };
};

module.exports = { lerResponsavel, validarPessoasResponsaveis, validarPagamentosDaEntrega };
