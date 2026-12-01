/**
 * Recebimento nascido na ENTREGA (pedido especial) — sempre com ledger.
 *
 * Antes desta correção, três caminhos gravavam a parcela direto (status PAGO,
 * valorPago cheio) sem criar linha em `pagamentos_parcela`:
 *   - Caixa → baixa em lote, ramo dos pedidos ESPECIAIS (routes/caixa.js)
 *   - Entrega finalizada com pagamento em caixa (routes/entregas.js)
 *   - Correção retroativa "pagamento já registrado na entrega" (routes/adminExec.js)
 * Resultado medido em produção: 638 parcelas / R$ 203.718,88 pagas sem histórico,
 * e parcela virando PAGO mesmo recebendo menos do que vale.
 *
 * Regras deste módulo (decisões do dono):
 *  1. Todo recebimento vira UMA linha de ledger por forma/parcela, com valor,
 *     forma, conta financeira, data, quem recebeu e origem.
 *  2. Parcela só vira PAGO quando recebido + desconto cobre o valor (tolerância
 *     de 1 centavo). Recebeu menos → PARCIAL, saldo continua em aberto para cobrança.
 *  3. Idempotência POR FILA, por colunas de verdade — não por marca no texto da
 *     observação: conta a receber do pedido + `origem` + `formaPagamento` +
 *     `contaFinanceiraCaId`. Rodar de novo só registra o que ainda falta daquela fila,
 *     e nada "vaza" de uma conta financeira para outra (ver `totalJaRegistradoPorFila`).
 *  4. Estorno: é o estorno normal do ledger em Financeiro → Contas a Receber
 *     (`DELETE /contas-receber/:parcelaId/baixa`), que já recalcula parcela e conta pelo
 *     ledger que sobrou. Não existe (nem precisa) estorno próprio "da entrega".
 */
const prisma = require('../config/database');
const { garantirContaFinanceira } = require('./contaFinanceiraGuardService');

const round2 = (v) => Math.round(Number(v || 0) * 100) / 100;

const statusParcelaPos = (valor, valorPago, valorDescontoTotal) => {
    const recebidoTotal = Number(valorPago || 0) + Number(valorDescontoTotal || 0);
    if (recebidoTotal <= 0) return 'PENDENTE';
    if (recebidoTotal >= Number(valor) - 0.01) return 'PAGO';
    return 'PARCIAL';
};

/** Status da conta pela lista oficial: ABERTO | PARCIAL | QUITADO | CANCELADO. */
const statusContaPos = (parcelas) => {
    const total = parcelas.length;
    const pagas = parcelas.filter((p) => p.status === 'PAGO').length;
    const parciais = parcelas.filter((p) => p.status === 'PARCIAL').length;
    const canceladas = parcelas.filter((p) => p.status === 'CANCELADO').length;
    if (total === 0) return 'ABERTO';
    if (canceladas >= total) return 'CANCELADO';
    if (pagas + canceladas >= total) return 'QUITADO';
    if (pagas > 0 || parciais > 0) return 'PARCIAL';
    return 'ABERTO';
};

/**
 * Conta financeira do DINHEIRO — a "Caixinha". Pedido especial recebido em espécie
 * é sempre baixado nela (decisão do dono). Fonte única: a conta ativa com
 * tipoUso 'DINHEIRO' (mesmo critério do `contaEspeciePadrao` da tela de Contas a
 * Receber). Null só se não houver conta em espécie cadastrada.
 */
async function contaEspecieId(client = prisma) {
    try {
        const c = await client.contaFinanceira.findFirst({
            where: { tipoUso: 'DINHEIRO', ativo: true },
            select: { id: true },
            orderBy: { nomeBanco: 'asc' }
        });
        return c?.id || null;
    } catch (_) {
        return null;
    }
}

/**
 * PONTO ÚNICO — "esta forma quita sozinha no Caixa, ou só fica INFORMADA aguardando
 * a Conciliação Bancária?" (regra do dono, 09/2026). Antes, PIX comum e cartão
 * baixavam com `contaFinanceiraCaId: null` e isso já contava como pago — o próprio
 * código chamava isso de baixa "SEM banco". Agora só Dinheiro (Caixinha) e PIX Asaas
 * (a conta do Asaas) têm banco de verdade no momento do caixa; qualquer outra forma
 * (Pix comum, cartão, e qualquer forma nova que apareça amanhã) nasce **informada**,
 * sem conta e sem quitar — só vira baixa de verdade quando a Conciliação Bancária
 * casar o valor com o extrato (ver conciliacaoBancariaService.corrigirContaBaixa).
 *
 * @param formaNome nome livre da forma (ex.: "Dinheiro", "Pix", "Cartão de Crédito")
 *                  OU a chave já mapeada em caixa.js (`DINHEIRO`, `PIX_ASAAS`,
 *                  `CARTAO_CREDITO`...) — só o prefixo "dinheiro"/"especie" importa.
 * @param ehPixAsaas true quando o dinheiro já está confirmado na conta do Asaas
 *                  (cobrancaAsaasId setado) — não dá para adivinhar isso pelo nome.
 * @returns { contaCaId, confirmado }
 */
function classificarBaixaPorForma({ formaNome, ehPixAsaas = false, contaEspecieId: contaEspecie = null, contaAsaasCaId = null }) {
    if (ehPixAsaas) return { contaCaId: contaAsaasCaId || null, confirmado: true };
    const nome = String(formaNome || '').toLowerCase();
    if (nome.includes('dinheiro') || nome.includes('espécie') || nome.includes('especie')) {
        return { contaCaId: contaEspecie || null, confirmado: true };
    }
    // Pix comum, cartão ou qualquer outra forma própria: só INFORMADO, sem banco —
    // a Conciliação Bancária é quem confirma (contaCaId sempre null aqui de propósito,
    // nunca "chutado").
    return { contaCaId: null, confirmado: false };
}

/**
 * Quanto JÁ virou ledger vivo nesta conta, POR FILA (forma + conta financeira + origem
 * + confirmado). A idempotência é por CHAVE ESTRUTURADA, não por total: deduzir do
 * total faria a 2ª passada descontar de uma fila e sobrar em outra — o valor total
 * ficaria certo e a QUEBRA POR CONTA errada (ex.: R$ 50 do PIX Asaas descontados do
 * dinheiro), o que envenena Saldos por Conta, conciliação e DRE. Cada linha de ledger
 * já carrega a chave em colunas de verdade: `parcela.contaReceberId` (= o pedido, 1:1),
 * `origem`, `formaPagamento`, `contaFinanceiraCaId` e `confirmado` — este último entrou
 * para que uma fila CONFIRMADA (dinheiro) e uma fila AGUARDANDO (pix comum, mesma
 * forma/conta null) nunca sejam tratadas como a mesma fila.
 */
async function totalJaRegistradoPorFila(tx, { contaReceberId, origem, forma, contaCaId, confirmado = true, desde = null }) {
    const linhas = await tx.pagamentoParcela.findMany({
        where: {
            // `desde` (entrega sem carga): só conta o que foi lançado depois de a entrega ser gravada
            ...(desde ? { createdAt: { gte: desde } } : {}),
            estornado: false,
            parcela: { contaReceberId },
            origem,
            formaPagamento: forma,
            // contaFinanceiraCaId null é valor legítimo ("não informado") — comparação direta
            contaFinanceiraCaId: contaCaId || null,
            confirmado
        },
        select: { valorRecebido: true }
    });
    return round2(linhas.reduce((s, l) => s + Number(l.valorRecebido), 0));
}

/**
 * Recalcula, dentro da transação: status da conta (ABERTO|PARCIAL|QUITADO|CANCELADO)
 * E `aguardandoConciliacao` — true quando sobra ao menos uma linha de ledger viva com
 * `confirmado:false` (Pix comum/cartão informado, ainda esperando o extrato bater).
 * `aguardandoConciliacao` é o que impede o Caixa de travar no fechamento sem precisar
 * mexer em `pedido.baixaCaRealizada` (campo com outro significado em outros lugares —
 * ver `kitFestaService.sincronizarPagamentos`) — ver `caixa.js:contaSemPendenciaDeCaixa`.
 */
async function recalcularStatusConta(tx, contaReceberId) {
    const todas = await tx.parcela.findMany({
        where: { contaReceberId },
        select: { id: true, status: true }
    });
    const novoStatus = statusContaPos(todas);
    const pendenteAguardando = await tx.pagamentoParcela.count({
        where: { estornado: false, confirmado: false, parcela: { contaReceberId } }
    });
    await tx.contaReceber.update({
        where: { id: contaReceberId },
        data: { status: novoStatus, aguardandoConciliacao: pendenteAguardando > 0 }
    });
    return novoStatus;
}

/**
 * Aplica o dinheiro recebido na entrega nas parcelas abertas da conta.
 *
 * Cada fila carrega `confirmado` (ver `classificarBaixaPorForma`): fila CONFIRMADA
 * (Dinheiro, PIX Asaas) soma em `parcela.valorPago`/`status`, exatamente como sempre
 * foi. Fila NÃO confirmada (Pix comum, cartão) também vira linha de ledger — a
 * informação nunca se perde — e também "usa" o saldo aberto da parcela na hora de
 * distribuir entre parcelas (para saber quanto foi informado em qual título), mas
 * NÃO muda `parcela.valorPago`/`status`/`baixadoPorId`: o título continua em aberto
 * até a Conciliação Bancária confirmar (regra do dono, 09/2026).
 *
 * @param tx            client da transação (obrigatório — sempre dentro de $transaction)
 * @param contaReceberId conta a receber do pedido (a idempotência é por ela + fila,
 *                       não por marca no texto — ver `totalJaRegistradoPorFila`)
 * @param filas         [{ nome, valor, contaCaId, confirmado }] — dinheiro real, por forma
 * @param dataPagamento data do recebimento
 * @param origem        CAIXA_ROTA (nasceu na entrega) | CAIXA_BAIXA_CA (conferência do caixa)
 * @param registradoPorId quem recebeu (entrega: o motorista; caixa: o operador)
 * @param observacao    texto do histórico (a marca é acrescentada aqui)
 */
async function aplicarRecebimentoEntrega(tx, {
    contaReceberId, filas, dataPagamento, origem, registradoPorId, observacao, registradoDesde = null
}) {
    const obs = observacao || null;
    // Fila sem `confirmado` explícito é tratada como confirmada (compatibilidade com
    // quem ainda não foi atualizado para passar o campo — nunca fica "aguardando" à toa).
    const filasNormalizadas = (filas || []).map(f => ({ ...f, confirmado: f.confirmado !== false }));

    // Idempotência POR FILA (forma + conta + origem + confirmado): o que já virou ledger
    // daquela forma/conta/confirmação não é registrado de novo, e o desconto nunca
    // "vaza" de uma conta para outra. `filas` vem do total acumulado dos pagamentos do
    // pedido, então um recebimento NOVO na mesma forma entra como diferença, sem
    // duplicar o anterior.
    let jaRegistrado = 0;
    const pendentes = [];
    for (const f of filasNormalizadas) {
        const registradoFila = await totalJaRegistradoPorFila(tx, {
            contaReceberId, origem, forma: f.nome, contaCaId: f.contaCaId, confirmado: f.confirmado,
            desde: registradoDesde
        });
        jaRegistrado = round2(jaRegistrado + registradoFila);
        const disponivel = round2(Number(f.valor) - registradoFila);
        if (disponivel > 0.001) pendentes.push({ ...f, restante: disponivel });
    }

    const resultado = {
        jaRegistrado,
        // registrado = só o CONFIRMADO (o que realmente quitou agora)
        registrado: 0,
        // formas que entraram no ledger SEM conta financeira definida mas CONFIRMADAS
        // (config faltando — caso raro, diferente de "aguardando conciliação")
        semConta: [],
        // linhas NÃO confirmadas criadas agora — Pix comum/cartão informado, aguardando
        // a Conciliação Bancária. Quem chama PRECISA mostrar isto ao operador.
        aguardandoConciliacao: [],
        aguardandoTotal: 0,
        parcelasTocadas: [],
        // dinheiro que sobrou das filas e não coube em parcela nenhuma (cliente pagou mais
        // do que o título) — quem chama TEM que mostrar isto ao operador, nunca engolir
        sobra: 0,
        statusConta: null
    };

    if (pendentes.length === 0) {
        resultado.statusConta = await recalcularStatusConta(tx, contaReceberId);
        return resultado;
    }

    const parcelas = await tx.parcela.findMany({
        where: { contaReceberId, status: { in: ['PENDENTE', 'VENCIDO', 'PARCIAL'] } },
        orderBy: [{ numeroParcela: 'asc' }, { dataVencimento: 'asc' }]
    });

    for (const parcela of parcelas) {
        let saldo = round2(Number(parcela.valor) - Number(parcela.valorPago || 0) - Number(parcela.valorDescontoTotal || 0));
        if (saldo <= 0.001) continue;

        let recebidoConfirmado = 0;
        let recebidoAguardando = 0;
        let ultimaConta = null;
        const formasParcela = [];

        for (const fila of pendentes) {
            if (saldo <= 0.001) break;
            const usa = round2(Math.min(saldo, fila.restante));
            if (usa <= 0) continue;

            if (fila.confirmado) await garantirContaFinanceira(fila.contaCaId, tx); // conta pode não existir no cadastro local (FK)
            await tx.pagamentoParcela.create({
                data: {
                    parcelaId: parcela.id,
                    valorRecebido: usa,
                    valorDesconto: 0,
                    formaPagamento: fila.nome,
                    // Fila aguardando NUNCA leva conta — não existe ainda, não se chuta.
                    contaFinanceiraCaId: fila.confirmado ? (fila.contaCaId || null) : null,
                    confirmado: fila.confirmado,
                    dataPagamento,
                    observacao: obs,
                    origem,
                    // caixaDiarioId fica null de propósito: este dinheiro é prestado pela
                    // conferência da tabela do motorista no Caixa, não pelo "a prestar" de
                    // uma baixa manual (mesmo critério do ramo dos pedidos do CA).
                    registradoPorId
                }
            });

            saldo = round2(saldo - usa);
            fila.restante = round2(fila.restante - usa);
            if (fila.confirmado) {
                if (!fila.contaCaId) resultado.semConta.push({ forma: fila.nome, valor: usa });
                recebidoConfirmado = round2(recebidoConfirmado + usa);
                ultimaConta = fila.contaCaId || ultimaConta;
                if (!formasParcela.includes(fila.nome)) formasParcela.push(fila.nome);
            } else {
                resultado.aguardandoConciliacao.push({
                    forma: fila.nome, valor: usa, parcelaId: parcela.id, numeroParcela: parcela.numeroParcela
                });
                recebidoAguardando = round2(recebidoAguardando + usa);
            }
        }

        if (recebidoConfirmado <= 0 && recebidoAguardando <= 0) continue;

        if (recebidoConfirmado > 0) {
            const novoPago = round2(Number(parcela.valorPago || 0) + recebidoConfirmado);
            const novoStatus = statusParcelaPos(parcela.valor, novoPago, parcela.valorDescontoTotal);
            await tx.parcela.update({
                where: { id: parcela.id },
                data: {
                    status: novoStatus,
                    valorPago: novoPago,
                    formaPagamento: formasParcela.join(', ') || parcela.formaPagamento,
                    contaFinanceiraCaId: ultimaConta || parcela.contaFinanceiraCaId,
                    dataPagamento: novoStatus === 'PAGO' ? dataPagamento : parcela.dataPagamento,
                    baixadoPorId: registradoPorId,
                    observacao: obs
                }
            });
            resultado.parcelasTocadas.push({ id: parcela.id, numero: parcela.numeroParcela, recebido: recebidoConfirmado, status: novoStatus });
        }

        resultado.registrado = round2(resultado.registrado + recebidoConfirmado);
        resultado.aguardandoTotal = round2(resultado.aguardandoTotal + recebidoAguardando);
    }

    resultado.sobra = round2(pendentes.reduce((s, f) => s + f.restante, 0));
    resultado.statusConta = await recalcularStatusConta(tx, contaReceberId);
    return resultado;
}

/**
 * CRITÉRIO ÚNICO de "esta linha de pagamento é de RESPONSÁVEL pela cobrança".
 *
 * Linha marcada como "Escritório responsável" (`escritorioResponsavel`) ou "Vendedor
 * responsável" (`vendedorResponsavelId`) NÃO é recebimento: é o registro de QUEM ficou
 * encarregado de cobrar. Não tem banco — e SEM BANCO NÃO HÁ QUITAÇÃO (regra do dono,
 * 08/2026). Não gera ledger, não muda status de parcela, não entra em total de recebido.
 *
 * ⚠️ PONTO DE EXTENSÃO — papel novo NÃO ganha coluna de pessoa nova. Desde 08/2026 o
 * papel mora em `responsavelPapel` (VENDEDOR | ESCRITORIO | MOTORISTA) e a PESSOA continua
 * em `vendedorResponsavelId`, sempre. (O comentário antigo aqui mandava criar
 * `motoristaResponsavelId` — era o oposto: uma segunda coluna de pessoa obriga todo ponto
 * a virar "um ou outro" e multiplica os lugares onde dá para esquecer o campo.)
 * Para acrescentar um papel: entre em `PAPEIS_RESPONSAVEL` + `ROTULO_RESPONSAVEL` logo
 * abaixo, e mais nada. É de propósito que o teste não esteja espalhado: todo ponto
 * (agrupamento do caixa, "a prestar", totais, validação de baixa, contas a receber) deve
 * chamar `papelResponsavel` / `ehResponsavelPelaCobranca`, NUNCA ler os campos crus.
 *
 * ATENÇÃO — são coisas diferentes, não confundir:
 *   • `condicaoRecebimentoService.formaPermitida` diz se a forma PODE SER USADA naquele
 *     pedido (lista `formasRecebimentoPermitidas` da condição);
 *   • esta função diz se aquele valor QUITA ou não.
 * As duas convivem: "Vendedor responsável" costuma ser uma forma PERMITIDA pela condição
 * e mesmo assim NÃO quita. E cuidado: registrar responsável **não** altera a condição do
 * pedido (ele continua "À vista - Dinheiro", que tem banco) — por isso a trava tem que
 * olhar a LINHA DE PAGAMENTO, nunca o `bancoPadrao` da condição.
 */
const PAPEIS_RESPONSAVEL = ['VENDEDOR', 'ESCRITORIO', 'MOTORISTA'];

const ROTULO_RESPONSAVEL = {
    VENDEDOR: 'Vendedor responsável',
    ESCRITORIO: 'Escritório responsável',
    MOTORISTA: 'Motorista responsável'
};
// Versão curta, usada entre parênteses no texto que sai na observação da baixa.
const ROTULO_CURTO_RESPONSAVEL = {
    VENDEDOR: 'vendedor',
    ESCRITORIO: 'escritório',
    MOTORISTA: 'motorista'
};

/**
 * DERIVAÇÃO DO PAPEL — ponto único. Devolve 'VENDEDOR' | 'ESCRITORIO' | 'MOTORISTA',
 * ou `null` quando a linha não é de responsável (é recebimento de verdade).
 *
 * ⚠️ NUNCA leia `responsavelPapel` cru numa tela/relatório. As 44 marcações gravadas antes
 * de 08/2026 têm o campo VAZIO — quem ler cru simplesmente não as enxerga, e o histórico
 * some da tela sem erro nenhum (a tela só fica "mais limpa", ninguém percebe).
 *
 * Fallback do legado (campo vazio):
 *   pessoa preenchida → VENDEDOR;   senão `escritorioResponsavel` → ESCRITORIO.
 * (É a leitura correta do dado antigo: até 08/2026 só existiam esses dois estados.)
 */
const papelResponsavel = (p) => {
    if (!p) return null;
    const papel = String(p.responsavelPapel || '').trim().toUpperCase();
    if (PAPEIS_RESPONSAVEL.includes(papel)) return papel;
    if (p.vendedorResponsavelId) return 'VENDEDOR';
    if (p.escritorioResponsavel) return 'ESCRITORIO';
    return null;
};

/**
 * RÓTULO PRONTO da linha — 'Vendedor responsável' / 'Escritório responsável' /
 * 'Motorista responsável'. `null` quando não é linha de responsável.
 * Use sempre este, nunca monte o texto na mão com `if`: rótulo errado aqui vira dívida de
 * motorista escrita como "vendedor" na observação da baixa, que sai do app.
 * `curto: true` devolve a forma entre parênteses ('motorista').
 * `semCarga: true` (entrega do Delivery/balcão): 'Quem recebeu' no lugar de 'Motorista responsável'.
 */
const rotuloResponsavel = (p, { curto = false, semCarga = false } = {}) => {
    const papel = papelResponsavel(p);
    if (!papel) return null;
    // Entrega sem carga (Delivery/balcão) não tem motorista: o papel MOTORISTA é quem recebeu
    if (semCarga && papel === 'MOTORISTA') return curto ? 'quem recebeu' : 'Quem recebeu';
    return (curto ? ROTULO_CURTO_RESPONSAVEL : ROTULO_RESPONSAVEL)[papel];
};

const ehResponsavelPelaCobranca = (p) => papelResponsavel(p) !== null;

/** Recebimento de verdade = o que NÃO é responsável pela cobrança. */
const ehRecebimentoProprio = (p) => !ehResponsavelPelaCobranca(p);

// Formas de pagamento que representam valor a prestar/baixar no caixa.
// (boleto/prazo não entram: não há baixa a fazer aqui)
// PONTO ÚNICO — usado pelo Caixa (pendência de baixa) e pela devolução feita pelo pedido
// (recebimento da entrega ainda sem baixa trava a devolução).
const FORMAS_QUE_EXIGEM_BAIXA_CAIXA = ['dinheiro', 'pix', 'cartão', 'cartao'];
const formaExigeBaixaNoCaixa = (p) => {
    // aceita o pagamento CRU (formaPagamentoNome) e o formatado do /resumo (formaNome)
    const n = (p?.formaPagamentoNome || p?.formaNome || '').toLowerCase();
    return FORMAS_QUE_EXIGEM_BAIXA_CAIXA.some(f => n.includes(f));
};

/**
 * Este pedido tem BAIXA NASCIDA DA CONFERÊNCIA DO CAIXA ainda viva?
 *
 * Só conta ledger com origem CAIXA_BAIXA_CA — a baixa que veio do dinheiro daquela
 * entrega. Baixa de outra procedência (CONCILIACAO, SYNC_CA, ASAAS, MANUAL,
 * CAIXA_ROTA) NÃO entra: um título do CA quitado pelo extrato não pode impedir o
 * escritório de corrigir a forma de pagamento lançada na entrega, e ninguém deve
 * estornar uma conciliação bancária por causa disso.
 */
async function baixaDeEntregaViva(pedidoId, client = prisma) {
    const conta = await client.contaReceber.findFirst({
        where: { pedidoId },
        select: { id: true, parcelas: { select: { id: true } } }
    });
    if (!conta) return { temBaixa: false };
    const ledgerVivo = await client.pagamentoParcela.count({
        where: {
            parcelaId: { in: conta.parcelas.map(p => p.id) },
            estornado: false,
            origem: 'CAIXA_BAIXA_CA'
        }
    });
    return { temBaixa: ledgerVivo > 0, contaId: conta.id, ledgerVivo };
}

/** Mensagem única para os pontos que recusam mexer numa entrega já baixada. */
const MSG_TITULO_JA_BAIXADO = 'Este pedido já teve o título baixado no Caixa. '
    + 'Desfaça a baixa primeiro em Financeiro → Contas a Receber (estornar a baixa) '
    + 'e só então estorne/edite a entrega.';

/**
 * Contas (ESPECIAL ou normal/Faturado CA) que estão só AGUARDANDO A CONFERÊNCIA DO
 * CAIXA OU A CONCILIAÇÃO BANCÁRIA: entrega concluída e o dinheiro real recebido na
 * rua (fora "escritório/vendedor responsável", que não são recebimento) cobre o saldo
 * em aberto do título — mesmo que ainda apareça ABERTO/PARCIAL porque o Pix comum/
 * cartão informado no caixa ainda não foi confirmado pela Conciliação Bancária.
 * Quem está nessa janela NÃO é devedor — não bloqueia venda nem vai para cobrança
 * em rota. Fiado de verdade (nada recebido, ou só responsável) continua fora desta
 * lista e segue cobrável normalmente.
 *
 * Até 09/2026 esta função só considerava pedido especial (Pix comum de especial
 * quitava "SEM banco" na hora, então o normal nunca precisava desta proteção — o
 * saldo já baixava de verdade no caixa). Agora que Pix comum/cartão passam a só
 * INFORMAR (não quitar) em QUALQUER pedido — especial, normal local e Cobrança em
 * Rota —, a restrição `especial` foi removida: o critério abaixo (recebido próprio
 * cobrindo o saldo aberto) já era agnóstico a especial/normal, só a condição de
 * entrada mudou.
 *
 * @param contas lista com { id, parcelas[{valor,valorPago,valorDescontoTotal,status}],
 *                           pedido: { especial, statusEntrega, pagamentosReais[] } }
 * @returns Set com os ids das contas na janela
 *
 * @deprecated desde 10/2026 — NÃO USE para inadimplência/cobrança/selo. Esta janela trata QUALQUER
 * recebimento apontado (inclusive boleto) como dinheiro recebido, e por isso escondia cliente com
 * boleto vencido de todas as telas. A fonte única agora é `services/inadimplenciaService`
 * (`idsContasForaDaInadimplencia` / `situacaoPorClientes`). Mantida só para o diag-inadimplencia
 * (comparação "antigo × novo") e para scripts/teste-baixa-especial-ledger.js; remover depois de
 * validar em produção.
 *
 */
function contasAguardandoConferencia(contas) {
    const ids = new Set();
    for (const conta of contas || []) {
        const pedido = conta.pedido;
        if (!pedido) continue;
        if (!['ENTREGUE', 'ENTREGUE_PARCIAL'].includes(pedido.statusEntrega)) continue;

        const recebidoReal = round2((pedido.pagamentosReais || [])
            .filter(p => Number(p.valor) > 0 && ehRecebimentoProprio(p))
            .reduce((s, p) => s + Number(p.valor), 0));
        if (recebidoReal <= 0) continue; // fiado puro: continua cobrável

        const saldoAberto = round2((conta.parcelas || [])
            .filter(p => ['PENDENTE', 'VENCIDO', 'PARCIAL'].includes(p.status))
            .reduce((s, p) => s + Number(p.valor) - Number(p.valorPago || 0) - Number(p.valorDescontoTotal || 0), 0));
        if (saldoAberto <= 0.01) continue;

        // Só sai da cobrança quem pagou o saldo INTEIRO. Pagou parte? o resto é dívida real.
        if (recebidoReal >= saldoAberto - 0.01) ids.add(conta.id);
    }
    return ids;
}

/**
 * PONTO ÚNICO de consulta da janela: ids das contas (especial OU normal/Faturado CA)
 * entregues e já pagas de verdade (dinheiro/PIX Asaas, ou Pix comum/cartão informado
 * cobrindo o saldo) que só esperam a conferência do Caixa ou a Conciliação Bancária.
 * Quem está aqui NÃO é devedor e não pode aparecer como inadimplente em tela nenhuma
 * (selo do cliente, rota do vendedor, dashboards, aging) nem bloquear venda.
 *
 * Até 09/2026 só cobria pedido especial (`pedido.especial: true`) — restrição removida
 * junto com `contasAguardandoConferencia` (ver comentário lá): Pix comum/cartão deixou
 * de quitar sozinho também no pedido normal/Faturado CA, então ele passa a precisar
 * exatamente da mesma proteção.
 *
 * Uma consulta só e estreita (entregue + conta aberta), por isso barata; o resultado é
 * um Set pequeno, seguro de usar em `notIn` ou em filtro no JS.
 *
 * @param desdeDias  recorte OPCIONAL pela data de entrega (ex.: 90 = últimos 90 dias).
 *   Use SÓ em painel/dashboard/aging, onde o efeito de perder um caso antigo é um número
 *   um pouco maior na tela. NUNCA use nos pontos que PROTEGEM o cliente — bloqueio de
 *   venda, selo de inadimplente, painel de cobrança e "cobrar agora" — que continuam
 *   varrendo tudo, sem recorte. Pedido sem data de entrega entra sempre (o `gte` do
 *   Prisma exclui linha null; por isso o OR explícito com `{ dataEntrega: null }`).
 *
 * @deprecated desde 10/2026 — NÃO USE para inadimplência/cobrança/selo. Esta janela trata QUALQUER
 * recebimento apontado (inclusive boleto) como dinheiro recebido, e por isso escondia cliente com
 * boleto vencido de todas as telas. A fonte única agora é `services/inadimplenciaService`
 * (`idsContasForaDaInadimplencia` / `situacaoPorClientes`). Mantida só para o diag-inadimplencia
 * (comparação "antigo × novo") e para scripts/teste-baixa-especial-ledger.js; remover depois de
 * validar em produção.
 *
 */
async function idsContasEmEsperaDeConferencia({ clienteIds = null, desdeDias = null, client = prisma } = {}) {
    const recorteEntrega = desdeDias > 0
        ? { OR: [{ dataEntrega: null }, { dataEntrega: { gte: new Date(Date.now() - desdeDias * 24 * 60 * 60 * 1000) } }] }
        : {};
    const contas = await client.contaReceber.findMany({
        where: {
            status: { in: ['ABERTO', 'PARCIAL'] },
            ...(clienteIds ? { clienteId: { in: clienteIds } } : {}),
            pedido: { statusEntrega: { in: ['ENTREGUE', 'ENTREGUE_PARCIAL'] }, ...recorteEntrega }
        },
        select: {
            id: true,
            parcelas: { select: { valor: true, valorPago: true, valorDescontoTotal: true, status: true } },
            pedido: {
                select: {
                    especial: true, statusEntrega: true,
                    pagamentosReais: { select: { valor: true, responsavelPapel: true, escritorioResponsavel: true, vendedorResponsavelId: true } }
                }
            }
        }
    });
    return contasAguardandoConferencia(contas);
}

module.exports = {
    idsContasEmEsperaDeConferencia,
    PAPEIS_RESPONSAVEL,
    papelResponsavel,
    rotuloResponsavel,
    ehResponsavelPelaCobranca,
    ehRecebimentoProprio,
    formaExigeBaixaNoCaixa,
    baixaDeEntregaViva,
    MSG_TITULO_JA_BAIXADO,
    contasAguardandoConferencia,
    round2,
    statusParcelaPos,
    statusContaPos,
    contaEspecieId,
    classificarBaixaPorForma,
    totalJaRegistradoPorFila,
    recalcularStatusConta,
    aplicarRecebimentoEntrega
};
