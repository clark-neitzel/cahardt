---
aba: Embarque
rota: /admin/embarques
permissao: Pode_Acessar_Embarque
---

# Embarque

## O que é

Painel de expedição logística. Aqui são criados os "embarques" (cargas), que são romaneios de entrega: um conjunto de pedidos faturados que serão entregues juntos por um motorista em uma data. Após criar o embarque, o motorista acessa sua lista de entregas pelo celular e registra a baixa de cada entrega.

---

## O que dá pra fazer aqui

- Ver todos os embarques criados (número, data, motorista, quantidade de pedidos e de amostras)
- Ver, no topo da lista, a **faixa "Amostras sem carga"**: toda amostra aberta (solicitada, em preparação ou liberada) que ainda não está em nenhuma carga, com cor de urgência pela data de entrega (vermelho = hoje/atrasada, âmbar = amanhã, cinza = resto/sem data), e os botões **Etiqueta**, **Liberar**, **Embarcar** (escolhe a carga; se a amostra não estava liberada, libera e embarca de uma vez) e **Cancelar** (vermelho: amostra que não vai mais — cliente não aceitou, foi esquecida; abre a janela "Cancelar amostra AM#N" com **motivo obrigatório**, 3 a 500 caracteres; a amostra some da faixa na hora, o contador diminui, e ela continua em Pedidos → Amostras como **Cancelada** com o motivo, quem cancelou e quando; quem pode: quem libera amostra, quem tem `Pode_Excluir_Amostra`, admin ou quem solicitou a amostra). A faixa só aparece quando há alguma amostra nessa situação. **Nome do destinatário (12/2026):** na faixa (cartão, janela **"Em qual carga?"**, janela **Cancelar amostra** e **etiqueta da amostra**) o nome em destaque é a **razão social** do cliente, com a **fantasia** logo abaixo (na janela, entre parênteses), só quando existe e é diferente; **amostra de lead** mostra o **nome do estabelecimento** informado no lead. Quem está marcado em Administração → Usuários também recebe um aviso no WhatsApp quando a amostra nasce. O modal "Adicionar pedidos" continua listando só amostras já **liberadas**
- Montar uma nova carga: escolher data de saída e motorista responsável
- Abrir o **Mapa das entregas** (botão no topo): dividir entre as cargas **tudo que vai para a rua no dia** — pedidos, bonificações (BN#), especiais (ZZ#) já aprovados, amostras (inclusive as ainda não liberadas, que podem ser liberadas e embarcadas ali mesmo) e as cobranças penduradas nas cargas — vendo os pinos no mapa (um pino por cliente; mover leva tudo junto) e podendo **trocar rotas inteiras** entre duas cargas. As **amostras já entregues** que estão nas cargas do dia também aparecem lá, só que **travadas** (não saem mais da carga). Ver o manual próprio da aba "Mapa das Entregas" (`/admin/embarques/mapa`)
- Abrir o detalhe de uma carga para:
  - Ver os pedidos e amostras incluídos
  - Adicionar mais pedidos à carga (modal `AdicionarPedidosModal`)
  - Ver o **valor de cada pedido** (coluna Valor, antes da lixeira; bonificação aparece como "BONIFICAÇÃO"), a **condição de pagamento** (letra discreta embaixo do valor), a **razão social** (letra discreta embaixo do nome fantasia, só quando for diferente) e a **linha de total da carga** (nº de pedidos, volumes e valor somado — bonificação conta zero). No celular a lista vira cartões
  - Remover pedidos ou amostras da carga (desde que a entrega ainda não foi realizada). Uma amostra **cancelada com motivo** (em Pedidos → Amostras ou na faixa "Amostras sem carga") **sai da carga sozinha**: a carga sobe de versão e o histórico registra "Amostra removida" com o motivo do cancelamento
  - Editar data e motorista do embarque (quem tem `Pode_Editar_Embarque`)
  - Ver o status de entrega de cada pedido (PENDENTE, ENTREGUE, ENTREGUE_PARCIAL, DEVOLVIDO)
  - Ver **onde cada pedido será entregue** quando o cliente tem **outra loja para entrega** (12/2026): faixa laranja `OUTRA LOJA: JOINVILLE` / `OUTRO ENDEREÇO`, a cidade e o endereço **da entrega** (não os do cadastro) e o botão **Alterar local**. Pedido **sem local escolhido** aparece com a faixa vermelha "Falta escolher o local" e o botão **Escolher local** (veja "Local de entrega na carga")
  - Ler as **informações acrescentadas ao pedido** depois da venda (equipe ou Ana): faixa amarela junto do pedido, e no **romaneio impresso** elas saem na coluna de observação, com autor e hora. Só leitura aqui (quem acrescenta usa a aba Pedidos). Informação acrescentada **não sobe a versão da carga** nem acende o aviso de "folha desatualizada": se chegar depois da impressão, só aparece na tela
  - Imprimir o romaneio completo (roteiro de entrega + consolidado de produtos + rastreabilidade)
  - Ver a **versão atual da carga** (badge `vN` no cabeçalho do modal) e o **Histórico da carga** (toda alteração registrada: quem fez, quando e o quê)
  - Ver o aviso amarelo **"A folha impressa ficou para trás"** quando a carga mudou depois da última impressão — sinal de reimprimir o romaneio
  - **Inserir cobranças na carga** (seção "Cobranças na Carga"): pendurar títulos em aberto para o motorista cobrar na rua
  - **Conferir a carga por bipagem** (painel de conferência): bipar cada volume ao colocar no caminhão, com contador "conferidas / total / faltam" e fecho da conferência

---

## Como fazer (passo a passo real)

### Montar uma nova carga
1. Clique em **Montar Nova Carga** (botão verde no canto superior)
2. O modal abre com dois campos:
   - **Data Programada de Saída** — padrão é hoje
   - **Motorista / Responsável** — lista apenas usuários com `Pode_Executar_Entregas` ou `admin`
3. Clique em **Montar Carga** — o embarque é criado com número sequencial
4. O embarque aparece na lista; clique nele para abrir o detalhe e adicionar pedidos

### Adicionar pedidos ao embarque
1. Clique no embarque desejado (desktop: botão "Analisar / Imprimir"; mobile: toque no card)
2. No modal de detalhes, clique em **+ Adicionar Pedidos** (ou equivalente)
3. O modal `AdicionarPedidosModal` abre com a lista de pedidos FATURADOS disponíveis
4. Selecione os pedidos e confirme — eles entram na carga. Como é a janela:
   - **Barra no topo** (verde-escura): "N pedidos [+ M amostras] selecionados · R$ soma" (bonificação conta zero), com **Cancelar** e **Atrelar N à carga**. Fica sempre à vista; não há mais botão no rodapé
   - **Filtros numa linha**: busca (cliente, nº, cidade, vendedor, condição), Tipo, **Vendedores (vários ao mesmo tempo)**, **Período** (pílula `FiltroPeriodo`; padrão "Todo o período", filtra pela data de entrega) e **Agrupar por cidade**. Tipo, vendedores e agrupar por cidade são **lembrados** por usuário; a busca não. **Limpar** volta aos padrões
   - **A cidade é a da ENTREGA** (12/2026): pedido de cliente com outra loja para entrega entra no grupo da cidade onde será entregue (ex.: Joinville), não da cidade do cadastro; a busca acha pelas duas. Vem com a faixa laranja `OUTRA LOJA: …` e o endereço do local
   - **Agrupar por cidade** (ligado por padrão): um cabeçalho por cidade com "N pedidos · R$ subtotal" e uma **caixinha que marca/desmarca todos os pedidos da cidade** (fica "pela metade" quando só alguns estão marcados). Pedido sem cidade cai em "Sem cidade", no fim. Desligado, a lista vem corrida, ordenada por cidade e nº
   - No computador a lista é uma tabela (caixa, nº, cliente com razão social discreta, valor, entrega, condição, vendedor) e a caixa do cabeçalho seleciona todos os filtrados; no celular são cartões por cidade
   - Aba **Amostras**: tabela no computador (caixa, nº, destinatário, cidade, solicitante, itens) e cartões no celular; sem agrupamento
5. **Carga já separada na câmara fria não recebe mais pedido.** Depois que alguém aperta **Concluir separação** (tela Separação de Carga), o botão de adicionar pedidos para essa carga é recusado com o aviso: *"Esta carga já foi separada na câmara fria, então não dá mais para incluir pedidos nela. Crie uma nova carga para este pedido."* Vale para o botão de adicionar e também para mover pedido de outra carga para ela pelo Mapa das Entregas (nesse caso nada do lote é aplicado). Se a separação só foi **iniciada** (ninguém concluiu), a carga continua aceitando pedido. Tirar pedido, trocar data/motorista, cancelar, conferir e entregar seguem normais; **criar uma carga nova** com o pedido também. (Amostras e cobranças em rota não passam por essa trava.)
6. **Não aparecem na lista como selecionáveis** (e o sistema recusa se alguém tentar atrelar): pedido de cliente com outra loja **sem local de entrega escolhido** (aparece na lista, mas **travado** — veja "Local de entrega na carga"), pedido **cancelado**, pedido excluído, pedido que já está em outra carga, pedido que está no Kanban do Delivery (esse é entregue por outro fluxo) e **pedido especial (ZZ#) ou bonificação (BN#) ainda pendente de aprovação** — para especial/bonificação, a aprovação é o equivalente do faturamento: só depois de clicar **Aprovar agora** (na tela de Pedidos) o pedido pode entrar em carga. Se alguém tentar atrelar um pendente, o sistema recusa com o motivo ("especial pendente de aprovação" / "bonificação pendente de aprovação")
   - Pedido **com devolução registrada** (no Caixa ou pelo botão Devolver em Pedidos) **não entra nessa conta**, e pedido **já entregue sem carga** (balcão) também não: entrar numa carga voltaria a entrega para "pendente". Pedido numa carga com entrega ainda não registrada **não pode ser devolvido** — registre a entrega ou tire-o da carga. Reenvio de mercadoria devolvida é **pedido novo**, nunca o mesmo

### Remover pedido da carga
1. Abra o detalhe do embarque
2. Localize o pedido na lista
3. Clique no ícone de remover (lixeira) ao lado do pedido
4. Confirme — o pedido é retirado da carga
5. **Bloqueio:** pedidos com statusEntrega diferente de PENDENTE (já foram entregues, parciais ou devolvidos) não podem ser removidos; é necessário primeiro desfazer a entrega no sistema

### Editar data ou motorista do embarque
1. Abra o detalhe do embarque
2. Clique no botão de edição (lápis) — visível apenas para `Pode_Editar_Embarque` ou `admin`
3. Altere a data de saída e/ou o motorista responsável
4. Clique em Salvar

### Inserir uma cobrança na carga (Cobrança em Rota)
Serve para mandar um título em aberto junto com o motorista, para ele cobrar do cliente na rua.

1. Abra o detalhe da carga e vá até a seção **Cobranças na Carga** (embaixo dos pedidos/amostras)
2. Clique em **Inserir Cobrança** e **busque o cliente pelo nome** (mínimo 2 letras)
3. A busca mostra as notas **agrupadas por cliente** (até 20 clientes por busca; se não achar, digite mais letras do nome), cada uma com **número do pedido** (#123, ou ZZ#123 no especial), parcela quando houver, **data da compra**, vencimento (com "Vencida há N dias") e o valor. A lista **não é limitada aos clientes da carga** — dá para mandar qualquer cobrança
4. Marque uma ou várias (o rodapé mostra quantas e o total) e clique em **Adicionar** — elas aparecem na carga com a situação **"A cobrar"**
5. Nota que **não pode** ser cobrada agora aparece em **cinza, com o motivo, e não dá para marcar** (ver "Quais notas aparecem para cobrar", logo abaixo)
6. **Tirar da carga:** clique na lixeira da linha. Só sai enquanto estiver "A cobrar" — depois que o motorista registrou algo na rua (cobrou / não conseguiu cobrar) **ou o caixa já baixou a cobrança**, fica travado. Se o motorista registrar o recebimento **no mesmo instante** em que você clica na lixeira, o recebimento vence: o app avisa que a cobrança já foi registrada e **nada é apagado**. **Tirar apaga o registro** (não existe cobrança "a cobrar" fora de carga): para recolocar, é só inserir de novo pelo mesmo botão
   - O **Mapa das entregas** também move cobrança de uma carga para outra (junto com o resto do cliente) e também **apaga** quando a opção escolhida é "Tirar da carga" — lá ele pede uma confirmação extra antes
7. Inserir/tirar cobrança **não sobe a versão da carga** (não muda o romaneio impresso), mas fica registrado no Histórico da carga
8. **Trocar o motorista** da carga leva as cobranças pendentes junto — o novo motorista passa a vê-las na aba Cobranças dele
9. O motorista cobra na tela **Rota → Entregas** (seção "Cobranças a fazer", junto do roteiro do dia) e a **baixa oficial sai no Caixa Diário**, no cartão "Cobranças da Rota"
10. **Nota que deixou de ser cobrável depois de entrar na carga** (foi paga, o pedido foi cancelado, o pagamento foi informado no Caixa…) aparece na tabela da carga com o selo vermelho **"Não cobrar: motivo"**. Ela sai sozinha da lista de cobrar do motorista (vai para "Não precisa cobrar"). O registro continua na carga até alguém tirar pela lixeira

### Quais notas aparecem para cobrar (Cobrança em Rota)
O app confere a nota **na busca e de novo na hora de gravar** (se alguém pagou ou pendurou a mesma nota nesse meio-tempo, a gravação é recusada com o motivo; dois toques ao mesmo tempo não criam cobrança em dobro).

- **Não aparecem na busca:** pedido cancelado ou excluído, bonificação, título já pago ou cancelado, saldo de até R$ 1, compra de funcionário, pedido especial ainda não entregue e nota com dinheiro/Pix/cartão apontado na entrega cobrindo o saldo, ainda esperando a conferência do Caixa
- **Aparecem em cinza (travadas), com o motivo:** pagamento já informado no Caixa **aguardando o banco**; paga pelo Asaas aguardando a baixa no app; já cobrada na rua aguardando o Caixa; já pendurada numa carga
- **Aparecem em cinza, com o motivo, para todo mundo (inclusive admin e o escritório ao pendurar na carga):** pedido **pendente de entrega em qualquer carga** ("Este pedido está na carga #N de <motorista> e ainda não foi entregue…"; para o próprio motorista: "Este pedido ainda vai ser entregue por você"). O pagamento entra na entrega; a nota libera quando a entrega for finalizada ou o pedido sair da carga. Entrega já finalizada com saldo em aberto fica livre
- **Aparecem livres, com aviso:** **"Ainda não entregue"** (pedido que ainda não entrou em nenhuma carga); entrega marcada como **devolvida** (confira antes de cobrar); **parte já informada** (só dá para cobrar o restante); **boleto ativo** (confirme que o cliente não pagou por ele)

### Imprimir romaneio
1. Abra o detalhe do embarque
2. Clique em **Imprimir / Pré-visualizar** (ícone de impressora)
3. Uma tela de pré-visualização abre em tela cheia com formato A4
4. O romaneio é dividido em páginas automáticas com 55 itens por página:
   - **Roteiro de Entrega**: lista de pedidos com cliente, cidade e status (e as informações acrescentadas ao pedido, quando houver; pedidos com muita informação ocupam mais altura e a paginação se ajusta)
   - **Amostras na Carga** (se houver)
   - **Consolidado de Produtos**: quantidade total de cada produto somado de todos os pedidos
   - **Rastreabilidade**: produto → quantidade → quais pedidos o contém
5. Clique em **Imprimir** para enviar para impressora
6. A folha do Roteiro sai com um **QR code no cabeçalho** e o carimbo da versão (ex.: `v3`). Ao clicar em Imprimir, o sistema registra qual versão foi impressa — é essa marca que dispara o aviso de "reimprimir" se alguém mexer na carga depois

### Versões da carga e conferência pelo motorista (como funciona)
1. Toda carga nasce na **versão 1**. Qualquer alteração (mudar data, trocar motorista, adicionar/remover pedido ou amostra) **sobe a versão** e entra no **Histórico da carga** (parte de baixo do modal de detalhes), com quem fez, quando e o quê
2. A folha impressa carrega o QR com a versão daquele momento. Se a carga mudar depois, o modal mostra o aviso amarelo pedindo para **reimprimir**
3. Antes de sair, o motorista escaneia o QR da folha pelo botão **Folha** na tela Minhas Entregas: o app compara a versão da folha com a atual — verde se confere, amarelo mostrando o que mudou, e aviso se a folha for de outro motorista
4. Registrar a versão nunca trava a operação: se o histórico falhar, o salvamento da carga acontece normalmente

---

### Local de entrega na carga (novo — 12/2026)

Vale para cliente com **outra loja para entrega** (Clientes → "Outra loja para entrega"). Cliente sem outra loja: nada muda.

- **Pedido sem local escolhido não entra na carga.** Na janela de adicionar pedidos ele aparece **travado**: caixa cinza que não marca, faixa vermelha **"Falta escolher o local"**, botão **Escolher local**, e fica **fora** do "Selecionar todos" e da caixinha da cidade (o cabeçalho do grupo diz "N pedidos (2 travados)"). A trava é do servidor e vale nos **quatro caminhos**: montar carga nova, adicionar pedidos, aplicar a divisão do Mapa das Entregas e a doca ao bipar ("Quer adicionar?"). Quem tenta recebe **"Não dá para embarcar: #1235 (falta escolher o local de entrega)"** e a lista é recarregada. Escolhido o local, o pedido entra normalmente.
- **Pedido que já estava aberto antes da loja ser cadastrada** continua no endereço do cadastro e **entra na carga normal** (não fica travado).
- **No detalhe da carga** (tabela no computador e cartões no celular): cada pedido de outra loja/outro endereço mostra a **cidade e o endereço da entrega** (não os do cadastro), a faixa laranja e o botão **Alterar local**. Pedido que ficou "sem local" **dentro** da carga (alguém desfez a escolha) mostra a faixa vermelha "Escolha para onde vai antes de seguir viagem." com **Escolher local** — ele não é expulso da carga, mas não pode ser movido para outra pelo mapa.
- **Romaneio impresso:** no Roteiro de Entrega a cidade sai como **`JOINVILLE · OUTRA LOJA`** (texto, funciona em impressão preto e branco) e o endereço é o da entrega.
- **Trocou o local de um pedido que já está na carga?** A carga **sobe de versão**, o **Histórico da carga** registra **"Local de entrega mudou"** (com o número e o cliente) e aparece o aviso amarelo para **reimprimir** o romaneio. Na tela do motorista (botão **Folha**), a conferência da folha mostra **"Local de entrega mudou: Pedido N — cliente"**. A rota já organizada do motorista fica marcada como desatualizada (ele organiza de novo) e o evento da agenda Google se atualiza.
- **Na conferência por bipagem (doca)** a cidade de cada volume é a da entrega, e quando não é o cadastro aparece o chip laranja **`OUTRA LOJA`** / **`OUTRO ENDEREÇO`** ao lado — é a cidade que a doca usa para decidir em qual caminhão o volume sobe. O aviso que aparece depois de cada bipe ("Cliente · Cidade · OUTRA LOJA") e a lista "Ainda não entraram no caminhão" também trazem o rótulo. Amostra e cobrança continuam sempre com a cidade do cadastro.
- **Escolher/alterar o local** aqui exige o mesmo acesso de sempre ao Embarque (`Pode_Acessar_Embarque`), administrador ou Delivery; só enquanto a entrega está pendente.

### Conferir a carga por bipagem (doca)

Serve para garantir que **o que está no romaneio é o que subiu no caminhão**. Cada volume é bipado na hora de carregar.

1. Abra o detalhe da carga e entre no **painel de conferência**
2. Bipe (ou digite) o código de cada volume. O campo aceita:
   - a **chave da NF-e** — o código de barras grande da DANFE (44 dígitos);
   - o **código do recibo de conferência** — `ZZ#` (especial), `BN#` (bonificação) e `AM#` (amostra), impresso no próprio recibo. Pode digitar com ou sem o `#`;
   - o **número puro**, digitado na mão quando o código está rasgado — mas só resolve se aquele número existir **dentro desta carga**
3. A cada bipe o contador **conferidas / total / faltam** é recalculado no servidor — duas pessoas podem bipar a mesma carga em aparelhos diferentes sem o número embaralhar
4. Bipou errado? **Desmarque** o item na lista; ele volta a contar como faltando
5. Cada item conferido guarda **quem bipou, a hora** e se o código entrou **pelo leitor** ou foi **digitado à mão** (o app diferencia pelo ritmo da digitação: o leitor "digita" o código inteiro numa rajada; na dúvida, registra como digitado)
6. No fim, clique em **Concluir conferência**. Se ainda faltar item, o sistema mostra a lista do que falta e pede confirmação; confirmando, a carga fica registrada como conferida **com o que faltou anotado** (quem concluiu, quando e quantos itens ficaram de fora, no Histórico da carga)

**O que cada resposta do bipe quer dizer:**

| Resposta | O que aconteceu | O que fazer |
|---|---|---|
| **Conferido** | O item é desta carga e acabou de ser marcado | Seguir para o próximo volume |
| **Já conferido** | Alguém (ou você) já tinha bipado esse volume | Nada — o contador não muda, não conta em dobro |
| **Não está nesta carga** | O item existe, está livre (sem carga) | Se for para ir junto, adicione o pedido à carga pelo botão normal de adicionar. O sistema já avisa se aquele pedido **não pode** entrar (cancelado, devolvido, especial ainda não aprovado…) |
| **Já está em outra carga** | O volume pertence ao romaneio de outro motorista | Não pode ir em duas cargas: devolva o volume ou mova o pedido pelo Mapa das Entregas |
| **Não encontrei / código inválido** | Código não existe no sistema, ou o leitor leu torto (dígito verificador não bate) | Passar o leitor de novo; se persistir, digitar o número com o prefixo |
| **Preciso do prefixo** | Foi digitado só o número, e ele bate com mais de um item da carga (ou com nenhum) | Digitar com o prefixo — `ZZ`, `BN` ou `AM`. Isso existe porque `ZZ#100`, `BN#100`, `AM#100` e o pedido comum `#100` são numerações **diferentes** e podem coexistir |

**Duas regras importantes:**

- **Conferir NÃO pede reimpressão do romaneio.** Bipar não altera a carga, então a versão não sobe e o aviso amarelo de "reimprimir" não aparece.
- **Adicionar um item PEDE reimpressão.** Se, durante a conferência, um pedido for adicionado à carga, aí sim a carga muda: a versão sobe e o romaneio precisa ser reimpresso.
- **Se o item mudar de carga** (removido, adicionado a outra, ou movido pelo Mapa das Entregas), a conferência dele é **apagada** — ele chega na carga nova como "ainda não conferido".
- **Cobranças em rota não entram na conferência** — não são mercadoria física, não sobem no caminhão.
- **Especial que virou pedido com nota:** quando um especial é convertido, ele **deixa de ser `ZZ#` e ganha número novo**. O recibo `ZZ#` que já saiu impresso passa a dar **"não encontrei no sistema"** no bipe — isso não é defeito. Nesse caso, **bipe a DANFE** do pedido convertido (ou digite o número novo).

---

## Quem aparece como motorista

Apenas usuários com a permissão `Pode_Executar_Entregas` ou `admin` e com status ativo aparecem na lista de motoristas ao montar ou editar uma carga.

---

## Permissões necessárias

| Ação | Permissão necessária |
|------|----------------------|
| Ver a tela | `Pode_Acessar_Embarque` |
| Criar embarque | `Pode_Acessar_Embarque` (acesso à tela implica criação) |
| Editar data/motorista do embarque | `Pode_Editar_Embarque` ou `admin` |
| Adicionar/remover pedidos da carga | `Pode_Acessar_Embarque` (acesso à tela implica gestão da carga) |
| Inserir/tirar cobranças da carga | `Pode_Acessar_Embarque` ou `admin` |
| Conferir a carga por bipagem (bipar, desmarcar, concluir) | `Pode_Acessar_Embarque` ou `admin` |
| Aparecer como motorista disponível | `Pode_Executar_Entregas` ou `admin` |
| Cobrar os títulos na rua | `Pode_Cobrar_Titulo_Rota` (do motorista/vendedor, na tela Minhas Entregas) |

---

## Depende de / Interfere em

- **Pedidos** — só entram no embarque pedidos FATURADOS (ou especial/bonificação **já aprovados** — pendente de aprovação não embarca; a aprovação é o "faturamento" do especial/bonificação). Pedido **cancelado** fica fora da lista de disponíveis e é recusado se alguém tentar atrelar
- **Devoluções** — as de entrega parcial/devolvida são registradas no Caixa e o pedido não pode mais ser removido do romaneio. Pela tela de Pedidos (botão **Devolver**) dá para devolver pedido ainda **sem carga** ou já **entregue**; o que está numa carga com entrega pendente fica bloqueado
- **Entregas (Rota e Minhas Entregas)** — após criado, cada pedido do embarque se torna uma entrega pendente para o motorista
- **Caixa Diário** — as baixas de entrega (pagamentos recebidos) registradas pelo motorista alimentam o caixa do dia; as **cobranças da rota** cobradas em dinheiro somam no valor a prestar e são baixadas no cartão "Cobranças da Rota"
- **Contas a Receber** — as cobranças inseridas na carga são parcelas em aberto; a baixa acontece no Caixa, não aqui
- **Auditoria de Entregas** — permite revisar e corrigir pagamentos registrados pelo motorista
- **Separação de Carga** (`/separacao-carga`) — tela própria para separar a mercadoria da carga na câmara fria (funciona sem internet); só registra o que foi separado e **não altera** a carga nem a versão da folha. Ver o manual "Separação de Carga"
- **Veículos** — o veículo não é selecionado no formulário atual de criação (apenas motorista e data); veículo pode estar vinculado via backend

---

## Arquivos no código

| Caminho | Papel |
|---------|-------|
| `frontend/src/pages/Admin/Embarques/PainelEmbarque.jsx` | Lista de embarques e botão de nova carga |
| `frontend/src/pages/Admin/Embarques/NovaCargaModal.jsx` | Modal de criação (data + motorista) |
| `frontend/src/pages/Admin/Embarques/DetalhesCargaModal.jsx` | Modal de detalhes, edição, remoção e impressão do romaneio |
| `frontend/src/pages/Admin/Embarques/AdicionarPedidosModal.jsx` | Modal de seleção de pedidos FATURADOS para adicionar à carga |
| `frontend/src/pages/Admin/Embarques/CobrancasCargaSection.jsx` | Seção "Cobranças na Carga" + modal de busca de títulos em aberto |
| `backend/services/tituloCobravelService.js` | Regra única "esta nota pode ser cobrada?" (some, trava ou libera com aviso) |
| `backend/routes/cobrancasRota.js` | Rotas da Cobrança em Rota (inserir/tirar da carga, cobrar, não-cobrada) |
| `frontend/src/services/embarqueService.js` | Chamadas de API para embarques |
| `backend/routes/embarques.js` | Rotas do backend (inclui a conferência por bipagem) |
| `backend/services/conferenciaCargaService.js` | Regra da conferência por bipagem (o que cada código significa, contador, idempotência) |
| `backend/utils/codigoCarga.js` | Leitura do código bipado (chave da NF-e, `ZZ`/`BN`/`AM`, número solto) |

## Cliente em atraso na carga
Na janela da carga (tabela Caminhão), um selo ao lado do nome do cliente avisa se ele está em atraso ou com valor a confirmar. É só aviso: não impede carregar.

### Comprovante da conferência do motorista (card e detalhe da carga)
Quando o motorista conclui a **Conferir Carga (Motorista)** no celular, o card da carga e o detalhe passam a mostrar o selo verde **"Conferida por <nome> HH:MM · N faltas"** (nos cards e no cabeçalho do detalhe; só o selo, sem a lista de produtos). Enquanto o motorista ainda está conferindo, aparece o selo azul **"Conferência em andamento"**. A lista de produtos que faltaram (com o motivo: Não veio / Vem depois) e as bolsas por pedido aparecem no **cartão da entrega do motorista** (Minhas Entregas / Rota → Entregas), quando a conferência é feita por pedido. Se a carga **não foi conferida** e já saiu (algum pedido já foi entregue ou a data de saída é anterior a hoje), aparece o selo âmbar **"Saiu sem conferência"**. É só informativo: nada bloqueia a carga nem a entrega, e a conferência do motorista **não muda** a conferência por bipagem da doca nem a versão da carga.


## Nome do cliente e número da nota na carga (novo — 12/2026)
Em tudo que é **saída** da carga o nome em destaque é a **razão social** (o mesmo nome da nota fiscal); a **fantasia** aparece logo abaixo, só quando existe e é diferente da razão. Vale para: **detalhe da carga** (lista de pedidos, tabela e cards no celular), **romaneio impresso** (coluna Cliente com a razão e a fantasia embaixo; o número do pedido leva o **"NF n"** embaixo) e o painel de **conferência por bipagem (doca)**. O chip **"NF n"** (número da nota) aparece ao lado do número do pedido; **pedido especial (ZZ#) e pedido sem nota emitida não têm chip**. Nas **amostras** do romaneio o nome do cliente também sai com razão e fantasia.
- **Adicionar pedidos à carga:** a busca por cliente agora acha pela **razão social OU pela fantasia** (antes só pela fantasia), nos pedidos e nas amostras.
- A nota fiscal em si não muda — só a forma de mostrar o nome na tela e no papel da carga.
