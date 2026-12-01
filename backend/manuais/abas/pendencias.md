# Central de Pendências

**Rota:** `/pendencias`

## O que é

Um painel único que reúne tudo que está esperando um clique do escritório/gerência — em vez de abrir
Pedidos, Notas Fiscais, Caixa, Notas Recebidas, PCP e Tarefas separadamente para descobrir o que falta
fazer hoje.

## Quem acessa

Precisa de uma destas permissões (qualquer uma libera):
- `admin` (Administrador Global)
- `Pode_Acessar_Financeiro_Gerencial` (Fluxo de Caixa e DRE)
- `Pode_Ver_Pendencias` (nova — dá acesso só a esta tela, para quem não deveria ver os painéis
  financeiros gerenciais completos)

Sem nenhuma das três, a tela nem aparece no menu e a URL direta devolve acesso negado (a API devolve
`403`).

## Onde fica

Item **"Central de Pendências"** no topo do grupo **Financeiro** do menu (ícone de alerta âmbar).

## A tela

No topo, 4 números (KPIs): **Total de pendências**, **Dinheiro parado**, **Vencidas** e **Avisos**
(mesmo cálculo do contrato da API, ver abaixo). Um botão **"Atualizar"** recarrega tudo sem sair da
tela. Se não houver nenhuma pendência, aparece "Nada pendente 🎉" no lugar dos blocos.

Os blocos aparecem em ordem de severidade — **vermelho primeiro, depois âmbar, depois cinza** — e um
bloco sem nenhuma pendência simplesmente **some** (não aparece "0" na tela). Se algum bloco falhar ao
carregar, ele mostra um aviso discreto no lugar da lista (os outros blocos continuam normais — um erro
não derruba a tela toda).

## Os blocos (o que cada um mostra e o que fazer com ele)

1. **Pedidos aguardando aprovação** — pedidos Especial (ZZ#) e Bonificação (BN#) que ainda não foram
   aprovados. Botão "Aprovar" na própria linha faz o mesmo que aprovar na tela Pedidos.
2. **NF-e a emitir** — pedidos faturados que ainda não têm nenhuma tentativa de nota fiscal emitida (pedido devolvido por inteiro antes da entrega não entra).
   Botão "Emitir NF-e" dispara a emissão, igual à fila de Notas Fiscais.
   Os **convertidos de especial sem nota aparecem primeiro** na lista (com o subtítulo "Era ZZ#… · convertido, falta emitir a NF-e"), ordenados pela **data da conversão** (o convertido mais recentemente vem primeiro), depois os demais por data da venda; o contador não mudou de critério. Inclui o pedido que era especial e foi convertido automaticamente (Pix na entrega ou crédito confirmado no extrato do banco, 10/2026): confira o Pix no extrato antes de emitir.
3. **NF-e rejeitada pela SEFAZ** — notas que tentaram emitir e voltaram com erro/rejeição. Mostra o
   motivo resumido. Botão "Tentar de novo" reemite. A nota de venda ou bonificação de pedido devolvido
   por inteiro antes da entrega não aparece aqui (não há venda para faturar); a NF-e de **devolução**
   rejeitada continua aparecendo.
4. **Caixas para conferir** — caixas diários de vendedores esperando alguém contar o dinheiro (a partir
   do dia seguinte ao caixa). Não tem botão de 1 clique — precisa abrir o Caixa e contar de verdade.
5. **Notas recebidas sem conta a pagar** — notas de fornecedor já capturadas (XML baixado) há mais de 2
   dias que ainda não viraram conta a pagar. Sem ação automática — precisa revisar e gerar a conta.
6. **Faturados sem cobrança gerada** — pedidos faturados a prazo, há mais de 24h, sem boleto/PIX
   gerado ainda. Botão "Gerar boleto" cria a cobrança Asaas do pedido.
7. **Ordens de produção sugeridas** — sugestões do PCP (estoque abaixo do mínimo ou demanda de
   pedidos) que ainda não foram aceitas nem rejeitadas. Botão "Aceitar" vira ordem de produção.
8. **Tarefas atrasadas (minhas)** — só as tarefas do próprio usuário logado que já passaram do horário
   hoje e não foram concluídas. Sem ação de 1 clique — precisa abrir Tarefas e concluir de lá.
9. **Pedidos aguardando liberação (cliente em atraso)** — pedidos Especial (ZZ#) pendentes de aprovação e
   pedidos da fila do site/WhatsApp (Ana) cujo cliente está com a venda travada por atraso. Cada linha
   mostra o cliente, quanto ele deve e há quantos dias. **Não tem botão de aprovar de 1 clique**: só quem
   tem `Pode_Vender_Inadimplente` (ou é admin) pode liberar, e isso é feito abrindo o pedido (em Pedidos
   para o especial, em Pedidos Online → Site para os da fila). Esses pedidos **saem** do bloco "Pedidos
   aguardando aprovação" (não contam em dobro) e o contador do topo soma este bloco.

10. **Amostras sem carga** — toda amostra aberta (solicitada, em preparação ou liberada) que ainda não está em nenhuma carga. Cada linha mostra a urgência pela data de entrega (**vermelho** = entrega hoje ou atrasada, **âmbar** = amanhã, **cinza** = resto ou sem data) e a cor do bloco é a **pior** entre todas as amostras. Botão **"Liberar"** (1 clique; não aparece se a amostra já está liberada) e botão **"Abrir"**, que leva a Pedidos → Amostras já filtrada em "Sem carga" com a amostra em destaque. Quem libera: admin, `Pode_Acessar_Embarque`, `Pode_Ver_Pendencias` ou `Pode_Acessar_Financeiro_Gerencial`.

## Como os números são calculados

Cada bloco mostra um **contador real** (o total que existe, não só o que aparece na lista) e até 5
linhas de exemplo (as mais antigas/urgentes primeiro, salvo indicação contrária). Clicar em "Ver
todos" de um bloco leva para a tela original com o mesmo filtro.

Os totais do topo:
- **Total** — soma de todos os contadores.
- **Dinheiro parado** — soma do valor esperado nos Caixas a conferir + valor dos pedidos faturados
  sem cobrança.
- **Vencidas** — tarefas atrasadas + notas recebidas paradas há mais de 2 dias + amostras sem carga com entrega hoje/atrasada (pendências com prazo
  já estourado).
- **Avisos** — NF-e rejeitada + pedidos aguardando liberação (cliente em atraso) + faturados sem cobrança + sugestões de produção + veículos sem foto de volta + amostras sem carga que não são vermelhas (precisa de atenção,
  mas sem um prazo específico estourado).

## Limitações conhecidas (ver contrato completo em `backend/docs/pendencias-api.md`)

- O bloco "Faturados sem cobrança gerada" usa um critério simples (sem função pronta reaproveitada) e
  pode superestimar em produção — vale conferir com o financeiro antes de tratar como alarme vermelho.
- Os números batidos até agora foram só no banco local, com dados de teste distorcidos — os volumes
  reais de produção ainda não foram conferidos.

## Bloco "Veículos: volta sem foto" (Dia 3 do checklist de veículo)
Mostra os dias em que o motorista saiu de carro e não mandou as fotos da volta (nem recebeu OK). Clicar abre `/veiculos/pendencias`, onde administrador ou quem está em "Quem libera e dá OK" dá o OK com motivo. Detalhes em *Veículos*.

## Bloco "Solicitações do Luke" (só administrador)
Mostra os pedidos do agente de IA (o "Luke") que estão **aguardando a sua autorização** — coisas que ele quer fazer no sistema (por exemplo, lançar uma conta a pagar) mas que só acontecem se o dono autorizar. **Só o administrador vê este bloco**; para os demais usuários ele nem aparece. Cada linha mostra o resumo do pedido (o que ele quer fazer) e o nome do agente; clicar (ou "Ver todos") leva para `/admin/agentes/solicitacoes`, onde você confere, **autoriza** (o sistema executa na hora, como o Luke) ou **recusa** (nada é feito). O contador do bloco entra no **Total** do topo — ou seja, para o administrador o número do selo passa a incluir as solicitações pendentes do Luke. Pedido que ninguém decide em 72 horas expira sozinho e some do bloco.
