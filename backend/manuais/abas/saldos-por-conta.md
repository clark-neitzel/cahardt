---
aba: Saldos por Conta
rota: /financeiro/por-conta
permissao: Pode_Acessar_Financeiro_Gerencial
---

# Saldos por Conta

## O que é

Visão gerencial de **por qual banco/caixa o dinheiro entrou e saiu**. Mostra, no período escolhido, quanto **entrou** (recebimentos) e quanto **saiu** (pagamentos) em cada conta financeira (Sicoob, Caixinha, conta PJ, etc.) e o **resultado** (entradas − saídas). O saldo é sempre calculado pelo próprio app (ledger do app).

É montada automaticamente a partir das baixas de Contas a Receber e Contas a Pagar. As únicas coisas editáveis aqui são as **correções**: mover um lançamento para a conta certa e registrar **ajustes manuais de saldo**.

## O que dá pra fazer aqui

- Escolher o período pelos chips: **Este mês**, **Últimos 30 dias**, **Últimos 90 dias**, **Este ano**
- Ver os 4 indicadores do topo: **Entradas**, **Saídas**, **Transferências** (entre contas da empresa) e **Resultado** do período (somando todas as contas)
- Ver a **tabela por banco/caixa** (no celular, cards): entradas, saídas, a coluna **"Transf. ±"** (transferências entre as contas da empresa — não são receita nem despesa, mas entram no Resultado da conta) e resultado
- **Clicar numa conta** para abrir o **extrato**: a lista de todas as entradas e saídas daquela conta no período, com quem (cliente/fornecedor), a origem e a data
- **Mover um lançamento para outra conta** (dentro do extrato): clique no ícone de **setas (⇄)** na linha do lançamento e escolha a conta certa — útil para corrigir lançamentos que caíram em "Não informado" ou no banco errado. Só muda a conta; valor, data e baixa ficam intactos
- **Cadastrar uma conta nova** (botão **"Nova conta"**, só **administrador**): informe o **nome**, o **tipo** (conta corrente, banco/boleto, Asaas, cartão de crédito, aplicação, poupança, outros ou **Conta do sócio**) e, se quiser, uma observação. O **tipo não muda depois de criada**. Nomes repetidos são recusados (não conta acento nem maiúscula) e os nomes com "Caixinha" ou "Conta Azul" são reservados do sistema. **Não dá para criar outra conta de "Dinheiro"**: a Caixinha é a única e recebe todo o dinheiro vivo. **Só existe uma "Conta do sócio"** (o sistema recusa uma segunda, mesmo que a primeira esteja inativa). **Contas não são excluídas** — para tirar de uso, inative a conta (exceto a Caixinha e a Conta Azul, veja abaixo).
- **Caixinha e Conta Azul são protegidas**: não podem ser inativadas nem perder "Caixinha" / "Conta Azul" do nome pela tela (a palavra tem que continuar escrita igual, sem acento trocado — "Caixínha" não vale), porque o sistema encontra essas contas pelo nome (a Caixinha recebe o dinheiro vivo do Caixa e a Conta Azul fica ativa para consulta). Você ainda pode ajustar a observação e acrescentar texto ao nome (ex.: "Caixinha da loja"). Se tentar, aparece um aviso explicando
- **Contas cadastradas** (seção abaixo da tabela, todas, inclusive as inativas): o administrador pode **editar o nome, marcar como ativa/inativa e mexer na observação** de cada conta (a Caixinha e a Conta Azul não podem ser inativadas nem perder o nome). Conta inativa some dos seletores de banco (baixa, conciliação), mas o histórico dela continua nos relatórios
- **Conta do sócio ("Banco Clarkson")**: conta corrente pessoal do sócio, criada automaticamente. As **transferências** da Hardt para ela entram na Conciliação Bancária como "Transferência entre contas" e as **despesas da empresa pagas no cartão/conta do sócio** são lançadas no Contas a Pagar escolhendo essa conta como banco da baixa. Nada disso entra na DRE nem no Fluxo de Caixa como receita/despesa nova (transferência é só troca de conta). Ela aparece com a etiqueta roxa **"Conta do sócio"**
- **Relatório para a contabilidade** (botão no extrato da conta do sócio, ou o atalho "Relatório" na lista de contas): mostra no período as **transferências recebidas e enviadas**, as **despesas da empresa pagas pela conta** (fornecedor, categoria, valor, IOF em destaque e se a **nota está anexada ou PENDENTE**), os ajustes e o **saldo** em português claro — "a empresa deve R$ X ao sócio", "o sócio está com R$ X da empresa" ou "contas acertadas". **Baixar CSV** gera a planilha (Excel, separador ";"; a 3ª coluna é "Origem / Destino / Fornecedor" — nas transferências enviadas mostra para onde foi) com uma linha por movimento e o resumo no fim; despesas sem nota saem marcadas **NOTA PENDENTE**
- **Registrar um ajuste manual de saldo** (botão **"Ajustar saldo"** no topo do extrato): cria uma entrada ou saída avulsa na conta, com valor, data e motivo — para acertar diferenças (ex.: dinheiro contado na caixinha não bate). O ajuste aparece no extrato com a etiqueta **"ajuste"** e pode ser **excluído** pelo ícone de lixeira. Ajustes existem só no app

## De onde vêm os números

| Número | Fonte |
|--------|-------|
| Entradas por conta | Recebimentos (parcelas de **Contas a Receber** pagas) agrupados pelo banco em que o dinheiro entrou |
| Saídas por conta | Pagamentos (baixas de **Contas a Pagar**, não estornadas) agrupados pelo banco de onde o dinheiro saiu |
| Ajustes manuais | Ajustes de saldo criados nesta tela: valor positivo soma nas entradas, negativo nas saídas da conta |
| Conta do sócio (relatório) | Mesmas fontes acima, só da conta escolhida: transferências, baixas de Contas a Pagar e ajustes. Saldo = recebidas − enviadas − despesas + ajustes (negativo = a empresa deve ao sócio) e **sempre bate** com o Resultado da conta nesta tela |
| Transferências (Transf. ±) | Marcadas na **Conciliação Bancária** (Buscar… → "Transferência entre contas"). Saem da conta de origem e entram na de destino; no extrato aparecem com etiqueta roxa **"transferência"**. (Transferências antigas importadas continuam no histórico.) |

A conta (banco/caixa) de cada baixa é capturada automaticamente:
- **Recebimentos:** vêm das baixas feitas no app, no Caixa e na Conciliação Bancária.
- **Pagamentos:** vêm das baixas feitas no app — ao dar baixa você escolhe o banco.

> **Limitação:** lançamentos **antigos importados** podem aparecer em **"Não informado"** — na época a importação não trouxe o banco. Os novos já vêm com a conta certa. Para corrigir um antigo, abra o extrato de "Não informado" e **mova o lançamento** para a conta certa (ícone ⇄).

## Permissões necessárias

| Permissão | Efeito |
|-----------|--------|
| `Pode_Acessar_Financeiro_Gerencial` | Ver Saldos por Conta (e Fluxo de Caixa e DRE); também vê e baixa o **Relatório para a contabilidade** da conta do sócio |
| `admin` | Sempre vê. **Só o administrador** cadastra/edita contas (Nova conta, editar nome/ativa/observação) |

## Depende de / Interfere em

- **Contas a Receber** e **Contas a Pagar** — são a fonte de todas as entradas e saídas
- **Fluxo de Caixa** e **DRE** — visões complementares (por período e por categoria)

## Arquivos no código

| Caminho | Papel |
|---------|-------|
| `backend/services/financeiroGerencialService.js` | Agregação por conta (saldosPorConta, extratoPorConta, inclui ajustes) |
| `backend/services/caExtratoService.js` | Legado/importação antiga desligada (worker removido do scheduler); arquivo continua no repo sem consumidor ativo |
| `backend/routes/financeiroGerencial.js` | Rotas GET /por-conta, /por-conta/extrato e /conta-socio (relatório, json/csv); PUT lancamento-banco; POST/DELETE ajuste |
| `backend/routes/contaFinanceiraRoutes.js` + `controllers/contaFinanceiraController.js` | GET / (lista), POST / (criar) e PUT /:id (editar) — criar/editar só admin; sem DELETE |
| `backend/services/contaFinanceiraCadastroService.js` | Regras do cadastro de conta (tipos, nome único/reservado) e criação da conta do sócio no boot |
| `backend/services/contaSocioRelatorioService.js` | Monta o relatório da conta do sócio (JSON e CSV) |
| `backend/prisma/schema.prisma` | Modelos `AjusteSaldoConta` (tabela `ajustes_saldo_conta`) e `TransferenciaConta` (tabela `transferencias_conta`) |
| `frontend/src/pages/Financeiro/ContasBancosPage.jsx` | Tela (inclui contas cadastradas) |
| `frontend/src/pages/Financeiro/ContaFinanceiraModal.jsx` | Janela Nova conta / Editar conta |
| `frontend/src/pages/Financeiro/RelatorioContaSocioModal.jsx` | Relatório para a contabilidade (Baixar CSV) |
