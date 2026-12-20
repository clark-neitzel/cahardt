---
aba: Caixa Diário
rota: /caixa
permissao: Pode_Acessar_Caixa
---

# Caixa Diário

## O que é

Resumo financeiro diário do motorista/vendedor. Mostra tudo que aconteceu em um dia: entregas realizadas, valores recebidos por forma de pagamento, amostras entregues, despesas registradas, adiantamento e o total a prestar de contas. O admin usa para conferir e fechar o caixa de cada vendedor.

---

## O que dá pra fazer aqui

- Ver resumo do dia selecionado: total entregue, total recebido por forma de pagamento, adiantamento
- Navegar pelos dias com as setas `‹ ›`, o botão **Hoje** ou o calendário, e trocar de vendedor com um toque na **faixa de pílulas** do topo (ver seção própria abaixo)
- Selecionar data e vendedor (admin pode ver qualquer um; usuário comum vê sempre o próprio)
- Ver lista de entregas do dia com status de cada uma (PENDENTE, ENTREGUE, ENTREGUE_PARCIAL, DEVOLVIDO)
- Registrar baixa de pagamento — seleção individual ou em lote por checkbox
- Marcar entregas como "conferidas" (assinatura verificada pelo admin)
- Registrar uma nova despesa do dia (combustível, pedágio, hotel, manutenção, etc.)
- Ver amostras entregues no dia
- Ver atendimentos do dia
- Ver e editar KM inicial (e final, quando o dia já fechou) do veículo do dia — só administrador, ver detalhe abaixo
- Ver o VALOR A PRESTAR — só aparece quando o dia está "certo"; senão mostra um checklist do que falta (KM final, entregas pendentes, clientes sem atendimento)
- Acessar ficha completa do veículo
- **Conferir o dinheiro do dia** (cartão "Conferência do Dinheiro"): quem recebe o dinheiro conta cédula por cédula na calculadora do app e assina — é o passo que libera o fechamento
- Fechar o caixa do dia (muda status para FECHADO) — **só depois do dinheiro conferido, e nunca por quem conferiu**
- Imprimir relatório do caixa (`/caixa/impressao`)
- Conferir o caixa (admin: após revisão, marca como CONFERIDO)
- Reverter a conferência (admin: volta CONFERIDO → FECHADO)
- Reabrir o caixa (admin: volta FECHADO → ABERTO)
- Registrar devolução a partir de uma entrega do caixa
- **Conferir devoluções fisicamente** (cartão "Conferência de Devoluções"): contar a mercadoria que voltou no caminhão, comparar com o que o motorista marcou como devolvido, registrar sobras e cobrar faltas do motorista
- **Autorizar desconsiderar falta de devolução** com senha do responsável (ex.: produto que não foi carregado de manhã)
- **Baixar as cobranças da rota** (cartão "Cobranças da Rota"): títulos que o motorista/vendedor cobrou na rua chegam como "Aberto"; marcar o box e baixar dá a baixa oficial na parcela
- **Ver os títulos recebidos** (cartão "Títulos Recebidos"): baixas em dinheiro/cheque feitas na tela de Contas a Receber com o seu login, que somam no valor a prestar

**Editar KM (lápis ao lado do KM, só administrador):** corrige o KM inicial do dia e, se o dia já tiver KM final registrado, também o KM final.
- Ao baixar o KM inicial, o sistema corrige sozinho o KM final do dia anterior do **mesmo veículo** quando ele ficou maior que o novo valor (o odômetro não anda para trás) — aparece um toast avisando qual dia mudou e de quanto para quanto.
- Se o veículo teve **dois usos fechados no mesmo dia anterior** (ficha do veículo usada manualmente por duas pessoas), o sistema não corrige nenhum dos dois sozinho — avisa para corrigir direto na **Ficha do Veículo**.
- O **"Último KM"** mostrado no modal de abastecimento de combustível passa a refletir a correção assim que ela é salva.

---

## Status do caixa

| Status | Significado |
|--------|-------------|
| ABERTO | Em andamento, ainda pode ser editado |
| A CONFERIR | A folha foi impressa (ou o dia virou) e o dinheiro está esperando alguém contar |
| DEVOLUÇÃO PENDENTE | O dia tem devolução registrada ainda esperando a **Conferência de Devoluções** (a mercadoria que deveria voltar no caminhão) |
| A FECHAR | Dinheiro conferido e assinado; falta só o fechamento |
| FECHADO | Encerrado. **Não aceita mais lançamento nenhum** naquele dia (despesa, baixa, devolução, adiantamento) |
| CONFERIDO | Status antigo (conferência pós-fechamento). Fica só nos caixas antigos; hoje a conferência é antes de fechar |

> **A CONFERIR** e **A FECHAR** só aparecem com a regra da conferência do dinheiro ligada
> (Configurações → Caixa — conferência do dinheiro). Com ela desligada, o caixa se comporta como antes.

> **Caixa SEM NENHUM movimento no dia não entra na fila de conferência e fecha sem pedir a
> conferência do dinheiro (10/2026).** "Sem movimento" quer dizer: nenhuma entrega, nenhuma
> despesa, nenhum adiantamento lançado, nenhuma **cobrança de rota recebida em dinheiro**
> (cobrança registrada mas paga em Pix/cartão, ou marcada como "não conseguiu cobrar", **não
> conta**) e nenhuma baixa de título naquele dia — não há dinheiro nenhum para alguém contar.
> Esse caixa fica **ABERTO** até ser fechado direto, mesmo com a conferência do dinheiro
> ligada. Ver detalhe em "Conferir o dinheiro" e "Fechar o caixa", mais abaixo.

---

## Como fazer (passo a passo real)

### Ver o caixa de hoje
1. Abra a aba Caixa
2. O caixa do dia é carregado automaticamente com a data e vendedor padrão
3. O resumo mostra: total a receber, recebido por forma de pagamento, adiantamento e saldo

### Ver caixa de outro dia ou vendedor
- **Outro dia (passado OU futuro):** use as setas `‹ ›`, o botão **Hoje** ou toque na data para abrir o calendário — tudo isso só fica habilitado para `Pode_Ver_Historico_Caixa` ou `admin`/`Pode_Editar_Caixa`; sem nenhuma dessas permissões, a navegação fica travada no dia atual. Quem tem essa permissão navega livremente para o futuro também — por exemplo, para lançar um **adiantamento de amanhã** hoje (o dinheiro foi entregue hoje para o motorista usar no caixa do dia seguinte)
- **Outro vendedor:** toque direto na **pílula** da pessoa na faixa do topo, ou abra **"+ outros"** para escolher alguém que não apareceu na faixa — os dois só existem para `admin` ou `Pode_Editar_Caixa`
- A lista de "+ outros" mostra **só vendedores ativos**. Um vendedor inativo aparece apenas nos dias em que teve movimento de caixa (marcado como "inativo · teve caixa") — o histórico não se perde

### Navegar pelos dias e trocar de caixa pela faixa de pílulas (10/2026)

O topo da tela tem duas partes: a **barra de data** e, logo abaixo, a **faixa de pílulas**.

**Barra de data — `‹ 13/09/2026 · sábado ›` + Hoje**
- `‹` volta um dia, `›` avança um dia — quem tem `Pode_Ver_Historico_Caixa`/`Pode_Editar_Caixa`/`admin` pode avançar **também para o futuro** (ex.: lançar adiantamento no caixa de amanhã). O rótulo do dia avisa quando a tela não está em hoje: `· amanhã` ou `· futuro`
- Tocar na própria data abre o calendário para pular direto para o dia desejado (sem limite de data futura para quem tem a permissão acima)
- O botão **Hoje** volta para o dia atual de qualquer ponto do histórico ou do futuro
- No teclado, as setas `←` `→` do computador fazem a mesma coisa que `‹` `›` (desligado enquanto o foco está num campo de texto/busca ou com algum modal aberto na tela)
- Sem `Pode_Ver_Historico_Caixa`/`Pode_Editar_Caixa`/`admin`, as setas, o calendário e o teclado ficam **todos desabilitados** — a tela mostra só o dia de hoje (nem passado, nem futuro)

**Faixa de pílulas — "Caixas do dia"**
Mostra, numa fileira que rola para o lado, cada pessoa que teve caixa relevante naquele dia: avatar com as iniciais, nome, status e o **valor a prestar**. Um toque na pílula troca na hora o caixa exibido embaixo — não precisa mais abrir nenhum seletor. A pílula da pessoa selecionada fica com uma borda verde-escura ao redor.

A cor da pílula conta o status, e um pontinho piscando avisa quando precisa de ação:

| Cor da pílula | Status | O que significa |
|---|---|---|
| 🟤 Âmbar, piscando | **A conferir** | O dinheiro está esperando alguém contar |
| 🔴 Vermelho, piscando | **Devolução p/ conferir** | Tem devolução esperando a Conferência de Devoluções |
| 🔵 Azul | **Aberto** | Dia ainda em andamento |
| 🟢 Verde-claro (mint) | **A fechar** | Dinheiro já conferido, falta só fechar |
| ⚪ Cinza | **Fechado** | Encerrado, aguardando conferência final do admin |
| 🟩 Verde-escuro, com ✓ | **Conferido** | Tudo certo, finalizado |

A **própria pílula do usuário sempre aparece**, mesmo sem nenhum movimento no dia. As pílulas de **outras pessoas** só aparecem para quem pode ver outros vendedores (`admin`/`Pode_Editar_Caixa`) e entram na faixa quando a pessoa **usou qualquer coisa que aparece no caixa** naquele dia: dinheiro (entrega, despesa, adiantamento, cobrança em rota, baixa de título) **ou** atividade sem dinheiro — **Diário do Dia** (KM do veículo / ponto presencial ou home office) e **atendimento registrado** (feito pela pessoa ou em nome dela). Quem só teve KM aparece como "Aberto · R$ 0,00" — é o caixa da pessoa, mesmo sem dinheiro. Quem não teve nada mesmo não aparece ali (mas segue acessível pelo **"+ outros"**).

**Quem nunca tem caixa:** usuários de **acesso externo** (o contador, e agentes de IA como o Luke) não operam caixa — não ganham pílula, não aparecem em "+ outros", na fila "a conferir"/"a fechar" da agenda nem no aviso de caixa parado, mesmo que tenham registrado atendimento ou alguma linha antiga de caixa. Se alguém disser que o Luke ou a Kontisa "têm caixa para fechar", isso não existe: eles não fecham caixa.

No cabeçalho da faixa fica um resumo contando quantas pílulas há de cada status (ex.: "3 a conferir · 1 aberto"). No celular a faixa rola para o lado com o dedo.

**Aviso de dias anteriores pendentes:** se existir algum caixa de um dia **diferente** do que está na tela ainda esperando conferência (A conferir ou Devolução pendente), aparece uma faixa amarela avisando, com a data e a quantidade — tocar na data pula direto para aquele dia. Sem `admin`/`Pode_Editar_Caixa`, esse aviso conta só os caixas do próprio usuário.

### Entregas do Delivery e do balcão (selo "Delivery / Balcão", 12/2026)
Pedido **sem carga** marcado como Entregue no **Delivery** entra no caixa de **quem marcou**; entrega antiga lançada pelo botão **Lançar no caixa** entra no caixa de hoje de **quem foi escolhido** (a linha mostra quem lançou e a data da entrega). Também aparece no relatório impresso.
- Funciona como as entregas de carga: dinheiro soma no valor a prestar (quando a condição entra no caixa); PIX Asaas não soma; dinheiro, Pix e cartão pedem **Baixa**; Pix comum/cartão ficam aguardando a Conciliação e **não impedem fechar**; boleto não pede baixa; valor de responsável fica em aberto no nome dele.
- Na Baixa dessas linhas, o que não foi recebido agora (boleto, parte paga antes) **fica em aberto** — nunca vira desconto de devolução.
- Pedido que já estava pago aparece sem linha de pagamento ("pago antes pelo banco"). É só informação: **sozinho não conta como movimento** — não cria pílula "Aberto R$ 0,00", não vai para a fila de conferência (nem na virada do dia). Aparece no caixa de quem teve outro movimento no dia.
- Nessas entregas não existe motorista: quem ficou de cobrar "ele mesmo" aparece como **Quem recebeu**, e a observação da baixa diz "Quem recebeu (Delivery/Balcão): nome".
- A pendência de Baixa só sai com a **baixa do Caixa feita depois da entrega** (baixas e descontos anteriores não valem), ou quando o título já está quitado/devolvido/cancelado. O mesmo vale para liberar a devolução: o dinheiro recebido na entrega precisa ter baixa própria.
- Não gera Conferência de Devoluções nem falta. Devolução feita pelo botão de Pedidos mostra o selo de devolvido e não muda o valor a prestar.
- Para desfazer, use **Desfazer entrega** no Delivery (ou o estorno em Auditoria de Entregas), com o caixa aberto e sem baixa.
- Caixa **fechado** não recebe essas entregas com valor a receber. Se uma entrar ou sair enquanto alguém fecha, o sistema pede para atualizar a tela e fechar de novo.

### Registrar baixa dos recebimentos (individual)
> Desde 23/07/2026 a baixa é registrada **nas parcelas do próprio app**. O botão continua o mesmo.
1. Na lista de entregas, localize a entrega com pagamento em Dinheiro, PIX ou Cartão
2. Marque o checkbox na coluna de baixa daquela entrega
3. Clique em **Processar selecionada(s)** — o sistema registra o recebimento nas parcelas do pedido em Contas a Receber (com histórico de pagamento por forma: dinheiro, PIX, cartão)

### Registrar baixa em lote
1. Marque os checkboxes de várias entregas de uma vez
2. A barra azul "Baixa" aparece no topo da lista com o total selecionado
3. Clique em **Processar N selecionada(s)** — todas as baixas são registradas de uma vez

**Como a baixa local funciona:** dinheiro entra na conta "Caixinha", PIX Asaas entra na conta financeira do Asaas (alimenta o relatório Saldos por Conta). Se o valor acertado na entrega for menor que a parcela por causa de devolução de mercadoria, a diferença fecha como **desconto** ("Devolução de mercadoria — conferência do caixa"). Valores marcados como responsável (**motorista**, vendedor ou escritório) **não baixam** — a parcela fica em aberto para essa parte.

**Aviso de divergência de PIX (11/2026, só financeiro/admin):** ao abrir o pedido, se a baixa foi registrada no Caixa (rota ou Baixa CA) como **PIX comum**, sem QR Asaas pago e sem lançamento no extrato, aparece um aviso para conferir se o PIX entrou na conta. Não bloqueia a baixa.

**Pagamentos "PIX Asaas":** o dinheiro desse PIX **não** fica com o motorista — não entra no valor a prestar.

**Pedido ESPECIAL (desde 08/2026):** o título do especial **não é mais quitado sozinho na entrega**. O motorista só registra o que recebeu; a baixa acontece **aqui**, quando alguém confere o caixa e clica em Processar. Por isso:
- **Devolução registrada no Caixa e a nota não sai — "aguardando orientação da contabilidade" (a partir de 01/01/2027):** o registro da devolução **funciona normalmente** (estoque e cobrança ajustados, a conferência segue). A mensagem aparece quando a nota de regime normal ainda não tem regra — cliente de fora de SC, bonificação com nota (ou a devolução dela), devolução em 2027 de venda cuja nota foi emitida antes de 01/01/2027 (no Simples) ou, mais raro, produto com NCM diferente do padrão. **Não** tente emitir de novo agora (falha igual): avise o escritório com o número do pedido; o botão "Emitir NF de devolução" (Pedidos → Devoluções) só serve depois que a contabilidade orientar.
- **Especial pago em Pix que virou pedido normal (10/2026):** o pedido que era especial e foi convertido (Pix na entrega ou crédito confirmado no extrato do banco) segue o fluxo de pedido normal no Caixa. **Orientação:** emita a NF-e de venda **antes** de conferir a devolução no Caixa. Entrega parcial com Pix também converte o pedido; se já houver devolução de especial registrada antes (sem NF), o sistema avisa para conferir com a contabilidade. Pedido cancelado, excluído ou devolvido nunca é convertido.
- o especial pago em dinheiro aparece **em aberto** na lista até a conferência — é justamente o que deve ser conferido;
- **o caixa não fecha** enquanto houver especial com dinheiro sem baixa (entra nas pendências do fechamento);
- quem faz a baixa fica gravado como responsável dela (aparece no histórico do cliente e no ledger da parcela);
- o dinheiro do especial entra na conta **Caixinha**; PIX Asaas entra na conta do Asaas;
- **recebeu menos que o título?** A parcela fica **PARCIAL** e o saldo continua em aberto para cobrança — o app não quita "por bondade" nem inventa desconto;
- a baixa respeita a **condição de pagamento liberada** para o pedido: forma que a condição não permite é recusada, com a mensagem dizendo o que fazer (corrigir o lançamento da entrega ou trocar a condição do pedido);
- clicar duas vezes não duplica: o que já foi baixado é ignorado.

**"Motorista/Escritório/Vendedor responsável" — quem ficou responsável FICA DEVENDO (decisão do dono, 08/2026):**
- não é recebimento: **não baixa título** (nem aqui, nem na baixa manual de Contas a Receber), não gera histórico de pagamento e o título continua **em aberto no nome do responsável** — é assim que o dono vê a lista em Contas a Receber e dá baixa quando descontar da pessoa;
- **não entra mais no "a prestar" do motorista**: antes, "Vendedor responsável" era cobrado do motorista no fechamento do dia *e* deixava o título aberto — o mesmo valor em dois lugares. Agora o motorista presta só o dinheiro que realmente recebeu do cliente. **A equipe vai notar que o valor a prestar diminuiu** — é esperado;
- se a entrega só tiver valores de responsável, o resultado da baixa vem como **"Não quita: só há valor de responsável"**, e isso **não trava** o fechamento do caixa;
- **desde 19/08/2026 são TRÊS papéis, e o texto diz qual é.** Além de "vendedor" e "escritório" existe **"motorista"** — o mais comum, porque quem fecha a entrega na rua costuma assumir a cobrança. Na observação que o sistema grava na baixa parcial, cada valor sai com o papel entre parênteses: `(motorista)`, `(vendedor)` ou `(escritório)`. **Antes, dívida de motorista era escrita como "vendedor"** — quem lê a observação de uma baixa antiga deve ter isso em mente. Marcação feita antes dessa data continua aparecendo como vendedor/escritório, sem reclassificação.

**Selo "A CONFERIR" na lista de entregas:** o especial entregue e ainda não baixado aparece marcado como **A CONFERIR** — é o aviso de que aquele dinheiro já foi recebido pelo motorista e falta a baixa. Some assim que a baixa é feita. **Pedido cuja devolução foi TOTAL não aparece mais como A CONFERIR nem oferece a caixinha de Baixa**: a conta ficou marcada como devolvida e não há mais nada a fazer nessa linha (antes ela voltava pedindo conferência e o Processar respondia "JÁ QUITADO"). Devolução **parcial** é diferente: sobrou saldo, então o título continua precisando de baixa e o selo permanece.

**Painel de resultado da Baixa:** depois de clicar em Processar, o resultado de cada pedido fica na tela até você fechar (não é um aviso que some sozinho). Cinco estados:

| Estado | O que significa | O que fazer |
|---|---|---|
| **BAIXADO** (verde) | O recebido cobriu o título — parcela quitada | Nada |
| **BAIXA PARCIAL** (âmbar) | Entrou parte do dinheiro; o saldo continua em aberto (o painel mostra quanto falta) | Cobrar o saldo — ele fica no Contas a Receber |
| **AGUARDANDO CONCILIAÇÃO** (informativo, dentro do detalhe da baixa) | Pix comum/cartão foi informado mas não quita sozinho (09/2026) — o título continua aberto até o banco confirmar | Nada a fazer aqui; a confirmação acontece na Conciliação Bancária quando o extrato chegar |
| **SEM BAIXA** (âmbar) | Nada foi baixado — só havia valor de "responsável" | O título fica no nome do responsável; a baixa sai quando o valor for descontado dele |
| **JÁ QUITADO** (cinza) | Aquele recebimento já tinha sido baixado antes | Nada — clicar duas vezes não duplica |
| **ERRO** (vermelho) | Não deu para baixar (ex.: forma não permitida pela condição) | Ler a mensagem: ela diz o que corrigir |

**Recebido a mais que o título:** se o dinheiro conferido passa do valor do título, a sobra **não é baixada em parcela nenhuma** — o painel mostra a linha "Sobra de R$ X — recebido a mais do que o título… Confira com o motorista e acerte com o cliente". Nada é lançado no chute.

**Pix comum e cartão NÃO quitam mais sozinhos (regra do dono, 09/2026).** Só **Dinheiro** (Caixinha) e **PIX Asaas** (conta do Asaas) têm banco de verdade no momento do clique em Processar — são os únicos que fecham o título na hora. Pix comum e cartão passam a ser só **INFORMADOS**: a informação fica registrada (valor, forma, quem processou, quando), o título **continua aberto** e só vira baixa de verdade quando a **Conciliação Bancária** (Financeiro) casar aquele valor com o extrato do banco. Por quê: o app não quer mais inventar uma "conta não informada" que na prática nunca é corrigida — melhor deixar claro que falta confirmar o banco.
- o painel de resultado mostra **"informado, aguardando conciliação bancária"** para cada forma que entrou assim — não é erro, é o novo funcionamento normal;
- **o caixa NÃO trava** por causa disso: um pedido só com Pix/cartão informado sai das pendências do fechamento mesmo sem estar quitado — a conta ganha um selo interno "aguardando conciliação" que o fechamento já reconhece como resolvido;
- o cliente **não vira inadimplente** nem é bloqueado em venda nova enquanto o valor está nessa espera — o app sabe que ele já pagou, só falta o banco confirmar;
- a mesma regra vale para pedido **normal** (Faturado) processado aqui e para **Cobrança em Rota** (ver abaixo) — Pix/cartão cobrado na rua também entra em espera; só Dinheiro cobrado na rua quita e agora sempre com a conta Caixinha vinculada (antes nenhuma forma em rota tinha conta — corrigido junto);
- clicar duas vezes não duplica a linha "aguardando", igual à baixa normal.

> Onde acompanhar e confirmar: **Financeiro → Contas a Receber** mostra o selo de "aguardando conciliação" no título; **Financeiro → Conciliação Bancária** é onde o Pix/cartão informado é casado com o lançamento do extrato — a partir daí ele vira baixa de verdade e a parcela é atualizada.

**O QR PIX morre quando a conferência fecha o título.** Quando a Baixa quita a conta do pedido, o sistema **cancela no Asaas** o QR PIX da entrega (e qualquer boleto ainda aberto daquele pedido). É o que impede o cliente de pagar de novo um QR que continuou vivo — o QR PIX com vencimento fica pagável por até 12 meses, mesmo com o pedido já pago em dinheiro ou por chave PIX. Quando isso acontece, o painel de resultado mostra a linha **"QR PIX cancelado no Asaas"**.

- **Baixa parcial NÃO cancela**: sobrou saldo, então o QR **continua vivo** de propósito — o cliente ainda pode pagar o resto por ele.
- **SEM BAIXA e ERRO também não cancelam** — nada foi quitado.
- **JÁ QUITADO cancela**: é assim que um QR esquecido de um pedido antigo é encerrado; basta processar a linha de novo.
- Se o Asaas recusar (ex.: o pagamento acabou de cair lá), a **baixa não é desfeita** e nada aparece como erro na tela — fica só registrado no servidor, e a faxina/administração encerra depois.
- **Quem e por quê ficam guardados (12/2026):** quando a baixa feita aqui (conferência ou Cobrança em Rota) quita o título e o boleto/QR é cancelado no Asaas, o sistema passa a guardar **quem deu a baixa e a causa** ("cobrada na rota e baixada no caixa", "conta quitada na conferência do caixa"). Isso aparece no **histórico do pedido** (Pedidos e Atendimentos): *"Yara deu a baixa... no Caixa (caixa de dd/mm)"* seguido de *"Boleto cancelado no Asaas — causa"*. Nada muda no que o Caixa faz — é só registro; falha ao guardar não desfaz a baixa
- **Se mesmo assim o cliente pagar um pedido já quitado**, o dinheiro entra e um **aviso para o administrador** mostra pedido, cliente e valor até alguém dar ciência — é recebimento em dobro, para devolver ou virar crédito.

### Baixar as cobranças da rota (títulos cobrados na rua)
O cartão **Cobranças da Rota** aparece quando o motorista/vendedor registrou alguma cobrança de título naquele dia (seção **"Cobranças a fazer"**, na tela **Rota → Entregas**). Quando o motorista usa **"Receber de um cliente"** (várias notas do mesmo cliente de uma vez), o app já distribui o valor pela nota mais antiga primeiro e **cada nota vira uma linha própria** neste cartão, para você marcar e baixar — a baixa **continua só aqui**, o botão da rota não baixa nada.

**Caixa fechado/conferido não recebe registro novo (desde 12/2026):** com o caixa do dia da pessoa **Fechado ou Conferido**, o motorista não consegue registrar nem desfazer uma cobrança de rota daquele dia ("Seu caixa de hoje já foi fechado. Peça a reabertura para registrar."). Vale **mesmo com a chave da conferência do dinheiro desligada**. Com o caixa ainda aberto mas o dinheiro já conferido, o registro em dinheiro é aceito e a conferência cai e precisa ser refeita (o "a prestar" mudou). Com "só dias úteis" ligado, sábado/domingo olham o caixa da segunda. A **baixa** aqui no cartão não foi alterada por essa regra. Cada linha mostra o cliente, a parcela, quanto foi cobrado, a forma de pagamento e a carga de origem.

1. Cobrança registrada na rua chega com o badge azul **"Aberto"** — a parcela **ainda não foi baixada**. Isso é de propósito: a baixa oficial sai aqui, depois da conferência
2. Marque o box de cada cobrança conferida (ou **Todas**) e clique em **Baixar selecionadas**:
   - **Dinheiro** → quita de verdade: valor cheio → **PAGO**, valor parcial → **PARCIAL** (o restante continua em aberto), e desde 09/2026 a baixa **já sai vinculada à conta Caixinha** (antes nenhuma cobrança de rota tinha conta financeira — corrigido junto com a mudança do Pix/cartão);
   - **Pix comum ou cartão** (09/2026) → **não quita mais sozinho**: fica **"informado, aguardando conciliação bancária"** — a parcela continua com o mesmo status, o título segue aberto, e só vira baixa de verdade quando a Conciliação Bancária casar o valor com o extrato.
3. Fica gravado **quem cobrou na rua** e **quem baixou no caixa** (aparece no histórico do cliente e no ledger da parcela)
4. Cobrança marcada como **"não conseguiu cobrar"** aparece só como registro (sem box, riscada, com "Escritório resp." ou "Vendedor resp.") — o título continua em aberto e **não gera devolução**
5. O que foi cobrado em **dinheiro** entra na linha "+ Cobranças da rota (dinheiro)" do **valor a prestar**; PIX/cartão não passam pela mão do motorista e não somam
6. **O caixa não fecha** com cobrança de rota ainda em "Aberto" — baixe todas antes de fechar o dia. Cobrança de **Pix/cartão já baixada mas aguardando conciliação NÃO é mais "Aberto"** — ela vira "Baixada" na tela mesmo sem ter quitado de verdade, e por isso **não trava** o fechamento
7. Clicar duas vezes não duplica: cobrança já baixada devolve "já estava baixada" e é ignorada — vale também quando **duas pessoas (ou dois aparelhos) baixam ao mesmo tempo**: só uma baixa é gravada. Se o motorista **desfizer o registro no meio da baixa**, aparece o aviso de que o registro foi desfeito e **nada é baixado** (atualize o caixa e confira). Duas cobranças do **mesmo título** somam na parcela; a que passar do saldo é recusada e continua "Aberto"
8. **Cobrança antes, devolução depois.** Enquanto houver cobrança "Aberto" em uma parcela do pedido, o app **não deixa registrar a devolução** (nem aqui na conferência, nem pela tela de Pedidos): dê a baixa da cobrança primeiro e depois registre a devolução — o que o cliente pagou a mais vira o aviso de crédito a devolver (se o caixa daquele dia já estiver fechado, ele precisa ser reaberto por quem tem permissão para a baixa aparecer)
9. **Título cancelado não recebe baixa de rota.** Se a parcela foi cancelada (devolução antiga, cancelamento do pedido ou da conta), a baixa é recusada com aviso, nada é gravado e a cobrança continua "Aberto". Registro **de hoje**: quem cobrou desfaz em Rota → Entregas, em "Registradas hoje"; registro de dias anteriores: avise o administrador. O valor recebido precisa ser acertado com o cliente

### Títulos recebidos (baixa manual do Contas a Receber)
O cartão **Títulos Recebidos** aparece quando alguém quitou um título **em dinheiro ou cheque** pela tela **Financeiro → Contas a Receber** usando o seu login. Como o valor ficou fisicamente com essa pessoa, ele entra no caixa dela **do dia em que a baixa foi feita**.

1. Cada linha mostra o cliente, o pedido/parcela e o valor recebido
2. O total soma na linha **"+ Títulos recebidos (Contas a Receber)"** do **valor a prestar** — a pessoa entrega esse dinheiro no fechamento, igual à cobrança da rota
3. A baixa manual só aceita **Dinheiro ou Cheque** e exige a permissão `Pode_Baixar_Contas_Receber_Manual`. Boleto/Pix/cartão/transferência não entram por ali — são baixados na **Conciliação Bancária**, quando o dinheiro aparece no extrato
4. Se o caixa do dia já estiver **fechado ou conferido**, a baixa é recusada até o caixa ser reaberto (senão o dinheiro entraria num dia já prestado)
5. Estornar o pagamento no Contas a Receber tira o valor do caixa automaticamente

### Registrar uma despesa
1. Clique em **+ Despesa** (botão no topo ou no card do veículo)
2. Escolha a categoria (combustível, pedágio, hotel, manutenção, outro)
3. Informe valor e descrição
4. Salve — a despesa é vinculada ao caixa do dia

### Comprovante da despesa (foto do cupom/nota/recibo) — MODO TESTE: só marca e avisa
- Toda despesa deve ter a **foto do comprovante** (cupom fiscal, nota ou recibo). Se não houver, escolha **"Sem comprovante"** e escreva o motivo (mínimo 5 letras).
- Ao enviar a foto, o sistema **lê o documento** (tipo, valor, data, nome e CNPJ do fornecedor, número; no combustível também litros) e **confere** com o que foi digitado: valor (diferença de até R$ 0,05 passa), data do documento x dia da despesa, litros (até 0,5 L), litros x tamanho do tanque do veículo, e se o fornecedor combina com a categoria (combustível = posto, manutenção = oficina/auto peças, pedágio = pedágio/balsa). Também avisa se o **mesmo cupom** já foi usado em outra despesa nos últimos 90 dias.
- Resultado por despesa: **Conferida** (tudo bate), **Divergente** (algo não bate — a lista de motivos aparece), **Recusada** (foto ilegível ou não é um comprovante), **Leitura indisponível** (IA fora do ar ou PDF; o escritório confere), **Sem comprovante** (com o motivo) ou **Aceita** (o escritório aceitou mesmo assim).
- **Nada trava**: a despesa **sempre salva**, mesmo divergente, sem foto ou com a leitura fora do ar. O valor a prestar do caixa **não muda** por causa do comprovante.
- Quem fecha o caixa vê o selo de cada despesa e, se o fornecedor lido tem CNPJ cadastrado, a sugestão do fornecedor (a confirmação é do escritório).
- **Aceitar** uma despesa divergente/sem comprovante: só `Pode_Editar_Caixa` ou admin, informando o motivo (mínimo 5 letras). Fica registrado quem aceitou e quando.
- **Anexar/trocar a foto depois**: o dono da despesa enquanto o caixa estiver aberto; o escritório (`Pode_Editar_Caixa`/admin) a qualquer momento, inclusive com o caixa fechado (anexar a foto não muda dinheiro). Ao editar valor/litros da despesa, a conferência é refeita com a leitura já guardada.
- A foto só abre por dentro do sistema (nunca por link público): dono da despesa, `Pode_Editar_Caixa` ou admin.
- A mesma regra vale para o abastecimento lançado pela ficha do veículo (lá a foto é opcional).
- O PDF do caixa **não mostra** a leitura da IA.

### Definir adiantamento
1. No card de resumo, localize o campo **Adiantamento (R$)**
2. Digite o valor e clique em **Salvar** (visível para `Pode_Definir_Adiantamento`, `Pode_Editar_Caixa` ou `admin`)
3. O adiantamento é **somado** ao valor a prestar (é dinheiro que o motorista recebeu adiantado e deve devolver)
4. O caixa mostra **quem lançou e quando** ("Lançado por Fulano · dd/mm às hh:mm")

**Proteções (desde 07/2026, após um adiantamento de R$ 200 sumir sem rastro):**
- **Diminuir ou zerar** um adiantamento já lançado pede **confirmação** na tela ("Tem certeza que deseja EXCLUIR/DIMINUIR...?")
- Só pode alterar um adiantamento já lançado: **quem lançou**, `admin`, ou quem tiver a permissão **`Pode_Alterar_Adiantamento_Alheio`** ("Alterar Adiantamento de Outros", na aba Vendedores) — para os demais o sistema recusa dizendo quem foi o autor
- **Toda mudança fica no log de auditoria**: quem mudou, quando, de quanto → para quanto
- Caixa fechado/conferido não aceita mudança de adiantamento (reabra antes)

### Ver o VALOR A PRESTAR (só aparece com o dia "certo")
O valor a prestar de contas fica **escondido** enquanto o dia não estiver completo. No lugar do valor aparece um checklist laranja "Falta para fechar o dia" com o que ainda precisa ser feito. O valor volta a aparecer sozinho assim que tudo for resolvido. Escondem o valor (para todos, motorista e escritório):
- **KM final do veículo não informado** (quando o dia usou veículo/modo presencial) — o KM final é informado no fechamento do ponto/diário
- **Entregas ainda pendentes** — pedidos do embarque do dia que ainda não foram marcados como entregues/devolvidos
- **Clientes da rota sem atendimento** — clientes com venda marcada para o dia da semana que não tiveram atendimento, pedido nem entrega
  - **Atendimento de QUALQUER usuário no dia conta (desde 12/2026).** Se o cliente da rota teve atendimento naquele dia registrado **por outra pessoa** (outro vendedor, o escritório, o admin), ele conta como atendido para este caixa — igual à trava de Pendências de Rota do vendedor, que nunca olhou quem registrou. Antes só valia o atendimento do próprio dono do caixa (ou de cliente entregue naquele caixa), e dava o caso "já foi atendido e tem que atender de novo". Atendimento do tipo **Financeiro** (cobrança) continua **não** contando. Isso muda só a conta dos "clientes sem atendimento": a lista **"Atendimentos do Dia"** do card e os totais do caixa não mudam.
  - **Cliente com visitas pausadas não é cobrado (desde 12/2026).** Quem está com "Pausar visitas até..." vigente não aparece em "N clientes da rota sem atendimento" — o mesmo critério da trava de Pendências de Rota. Vale no caixa de hoje e no retroativo; no retroativo vale a **pausa de hoje** (o sistema guarda só a pausa vigente, não o histórico — então um cliente pausado hoje também some da cobrança de dias passados).
  - Atendimento registrado **na manhã seguinte** também conta (desde 09/10/2026): a tela de Pendências de Rota obriga o vendedor a registrar o atendimento (ou "Sem resposta / Ausente") dos clientes de ontem **antes de iniciar o dia** — esse registro nasce com a data de hoje, e o caixa de ontem passa a reconhecê-lo. Vale até o fim do dia útil seguinte (caixa de sexta aceita registro feito na segunda). Antes disso o caixa de ontem ficava preso em "N clientes da rota sem atendimento" mesmo com tudo registrado, e ninguém conseguia imprimir.

> **Caixa retroativo usa a rota de COMO ERA NAQUELE DIA, não a de hoje (corrigido em 09/2026).** Se um cliente entrou na rota de um vendedor (Dia de venda) ou trocou de vendedor **depois** do dia do caixa (ex.: ajuste feito pelo Mapa de Clientes), abrir o caixa retroativo daquele dia **não** cobra esse cliente — ele só passa a contar a partir do dia em que realmente foi incluído. Do mesmo jeito, um cliente que **saiu** da rota depois continua contando no dia em que ainda era dela. A mesma lógica vale para **Ativo** (também 09/2026): cliente **desativado depois** do dia do caixa continua sendo cobrado no retroativo daquele dia (ele estava ativo na época); cliente que só foi **ativado depois** de estar inativo no dia não é cobrado (não estava na rota naquele dia). Isso vale só para o checklist "clientes sem atendimento" (dashboard do admin tem a mesma regra quando reaberto num dia passado); as demais pendências (KM, entregas, devoluções) não mudam.

Observação: devoluções e baixas de dinheiro **não** entram nesse checklist (são tratadas na parte financeira/fechar caixa, mais abaixo).

#### Finalizar "clientes da rota sem atendimento" em lote (novo — 12/2026)
Quando o vendedor **não vai atender** (ou já atendeu e não registrou) esses clientes e o caixa do dia fica preso em "N clientes da rota sem atendimento", **quem opera o Caixa** pode **finalizar os clientes em lote**, marcando-os como **NÃO atendidos**, com um motivo. Isso zera a pendência daquele dia — **inclusive em caixa retroativo** (dia passado).
- **Onde fica na tela:** a linha **"N clientes da rota sem atendimento"** está no bloco **"Falta para fechar o dia"**; o botão **"Finalizar sem atendimento (N)"** fica no card **"Atendimentos do Dia"**. Ao clicar abre o modal **"Clientes sem atendimento"**, com **"Selecionar todos"**, o motivo e a observação. Os já finalizados aparecem na seção **"Finalizados pelo caixa"**, cada um com o botão **"Desfazer"** (quem finalizou, quando e o motivo ficam à vista).
- **Quem pode:** `admin` ou quem tem **`Pode_Editar_Caixa`** (Auditor do Caixa). Quem só tem `Pode_Acessar_Caixa` vê a lista mas **não finaliza** (o servidor responde "Permissão de Auditor do Caixa necessária").
- **O que NÃO é:** finalizar **não cria atendimento**. O cliente não aparece no painel de Atendimentos e não conta como visita. É o caixa dizendo "estou ciente de que este cliente não foi atendido neste dia".
- **Libera a trava de Pendências de Rota do vendedor (desde 12/2026):** o cliente finalizado pelo caixa para aquele **vendedor e dia** **sai da lista de pendências de rota** — tanto na tela cheia de pendências (`PendenciaRotaGateway`) quanto na recusa de **iniciar o dia**. Se todos os pendentes do dia forem finalizados, a trava some. A justificativa obrigatória também deixa de ser cobrada para ele. Se o caixa **Desfazer** a finalização, o cliente **volta a ser pendência** (e volta a travar o vendedor, se for o dia que a trava cobra: ontem, ou sexta se hoje é segunda). Só vale para o dia/vendedor finalizado: finalizar a segunda não libera a terça.
- **Motivos** (lista fechada): *Vendedor não atendeu* · *Não foi atrás do cliente* · *Já foi atendido, mas sem registro* · *Cliente sem resposta ou fechado* · *Rota não rodou neste dia* · *Outro* (**a observação é obrigatória** só no "Outro"; nos demais é opcional).
- **O servidor confere tudo de novo:** a lista de clientes que vem da tela não é confiada. Só é finalizado quem **ainda está pendente naquele dia**; cliente que já tem atendimento, pedido ou entrega no dia, ou que não está na rota do vendedor naquele dia, é **ignorado** (a resposta lista quem foi ignorado e por quê). Máximo **200 clientes por vez**; data **futura** é recusada.
- **Repetir não duplica:** finalizar de novo o mesmo cliente/dia só devolve "já finalizado" (vale também para duplo clique).
- **Desfazer:** cada cliente finalizado pode ser **desfeito** (por quem pode finalizar) — ele volta a aparecer como pendente. Quem finalizou, quando e o motivo ficam à vista (`clientesFinalizadosSemAtendimento`) e **tudo vai para o log de auditoria** (`CAIXA_ATENDIMENTO_FINALIZADO` / `CAIXA_ATENDIMENTO_FINALIZACAO_DESFEITA`).
- A finalização vale **para aquele vendedor naquele dia de caixa** (segunda com sábado e domingo agregados conta como o caixa da segunda). Não muda KM, entregas, devoluções nem o valor a prestar — só a pendência "clientes sem atendimento".
- Dados/rotas: `GET /api/caixa/resumo` (campo novo `clientesFinalizadosSemAtendimento`; `clientesNaoAtendidos` e `finalizacaoDia.atendimentosPendentes` já descontam os finalizados) · `POST /api/caixa/atendimentos-finalizar` (`{ vendedorId?, data, clienteIds[], motivo, observacao? }`) · `POST /api/caixa/atendimentos-finalizar/desfazer` (`{ vendedorId?, data, clienteId }`).

### Conferir o dinheiro (passo antes de fechar)

O caixa entra na fila de conferência **ao imprimir a folha** (a folha é a prestação de contas: ao clicar em Imprimir o app pergunta se é para enviar; "2ª via" não reenvia). Quem não imprimir entra sozinho **na virada do dia**, à meia-noite.

1. Quem tem `Pode_Conferir_Dinheiro_Caixa` abre o caixa daquela pessoa (pela agenda ou pelo seletor) e clica em **Conferir e fechar — R$ X** (no cartão Conferência do dinheiro)
2. Abre a **calculadora** (tela larga com 3 colunas no computador e no iPad deitado: cédulas, moedas + outros valores e o resumo com total e diferença; no iPad em pé são 2 colunas; no celular são abas Cédulas · Moedas · Outros, com o total e o botão sempre visíveis embaixo): digite quantas notas de R$ 200, 100, 50, 20, 10, 5 e 2 e quantas moedas de R$ 1,00 / 0,50 / 0,25 / 0,10 / 0,05. O total sai da contagem (não é digitado à mão). Cheque ou vale entram em "+ outro valor". Cada nota tem botões **−** e **+** ao lado do campo; **Enter** pula para a próxima nota (na última vai para o botão de confirmar) e o scroll do mouse não altera nenhum número
3. O app compara com o valor a prestar na hora:
   - **Bate certo** → confirme e pronto
   - **Diferença dentro da sua quebra de caixa** → você mesmo fecha, com **motivo obrigatório**
   - **Diferença acima da sua quebra** → precisa escolher quem autoriza e digitar a **senha** dessa pessoa
4. Caixa que **teve movimento** mas fechou em **R$ 0,00** (ex.: adiantamento todo gasto em despesa) ainda passa por aqui — é um clique só ("Conferi: não havia dinheiro a receber"). **Caixa que não teve NENHUM movimento no dia** (nem entrega, nem despesa, nem adiantamento, nem cobrança, nem baixa de título) **nem chega a pedir esse passo** — ver "Caixa sem movimento fecha sozinho", logo abaixo
5. Se houver diferença, o app oferece **criar uma tarefa na agenda** para cobrar a pessoa. O **vale não é lançado automaticamente**: se for descontar, lance à mão no Contas a Pagar
6. Fica gravado quem conferiu, quanto contou, a hora, a contagem nota a nota, a diferença, o motivo e quem autorizou — e isso sai também na folha impressa

**Regras que o app não deixa furar:**
- O dono do caixa **nunca** confere o próprio dinheiro
- **Quem conferiu não fecha** o mesmo caixa (o botão Fechar some para essa pessoa)
- Se o valor a prestar mudar depois da conferência (despesa lançada atrasada, baixa nova), a conferência **cai sozinha** e o caixa volta para "A conferir"
- Quem conferiu (ou o admin) pode **Desfazer conferência** enquanto o caixa não estiver fechado

### Contar o dinheiro sem fechar (novo — 10/2026)
- **Contar** só anota quanto há de dinheiro (cédulas, moedas e outros) com o nome de quem contou e a hora. **Não confere, não fecha, não pede motivo nem senha** e não mexe no caixa: o caixa continua com a mesma situação. Pode contar várias vezes no dia; as anteriores ficam como histórico (nada é apagado, nem ao reabrir o caixa).
- Quem pode: quem tem acesso ao Caixa (administrador, "Acessar Caixa" ou "Editar Caixa"). Não precisa da permissão "Conferir Dinheiro do Caixa" e **não depende da chave de conferência** (funciona ligada ou desligada). Contar o caixa de OUTRA pessoa segue a mesma regra de abrir o caixa dela (administrador, Editar Caixa, conferir ou fechar); o próprio dono pode contar o seu.
- O total e a quantidade de peças são sempre calculados pelo servidor a partir das notas e moedas (nunca digitados). O sistema recusa: contagem vazia, nota/moeda que não existe, quantidade inválida, caixa já fechado e caixa já conferido. Clicar duas vezes não duplica (cada contagem tem um identificador próprio).
- As contagens do dia chegam junto do resumo do caixa (`conferenciaDinheiro.contagens`, mais recente primeiro) e também em `GET /api/caixa/contagem-dinheiro?vendedorId&data`. Gravar: `POST /api/caixa/contagem-dinheiro`.
- **Na tela:** o cartão "Conferência do dinheiro" tem o botão **Contar o dinheiro** (contorno verde, ao lado de "Conferir e fechar — R$ X"). Ele aparece para quem vê o cartão, inclusive o dono do caixa, e some com o caixa fechado, já conferido ou sem movimento. Abre a mesma calculadora em modo contagem (sem valor a prestar, sem motivo, sem senha; observação opcional; botão **Salvar contagem**, que fica bloqueado enquanto grava). Depois de contar, o cartão mostra a última contagem ("R$ X · N peças · Contado por Fulano às HH:MM") com **Usar na conferência** (só para quem pode conferir e não é o dono: abre a conferência já preenchida e editável) e **Contar de novo**; as contagens anteriores do dia ficam em "Contagens anteriores do dia (N)".
- **Conferir e fechar** continua separado e igual: só quem tem "Conferir Dinheiro do Caixa", nunca o dono do próprio caixa.

### Motivo "Quebra de caixa" na conferência (novo — 10/2026)
- Na tela, com diferença aparecem dois botões acima do campo do motivo: **Quebra de caixa** (preenche o texto sozinho e trava o campo; se a diferença trocar de falta para sobra, o texto acompanha) e **Outro motivo…** (libera o campo para digitar). É preciso escolher um dos dois; com a diferença zerada os botões somem.
- Ao conferir com diferença, o motivo pode ser **Quebra de caixa** (o texto "Quebra de caixa (falta)" ou "(sobra)" é montado pelo servidor conforme o sinal da diferença) ou **Outro motivo** (texto livre, obrigatório). Fica gravado o tipo (`motivoTipo`: QUEBRA_DE_CAIXA ou OUTRO) para filtrar depois; conferências antigas ficam sem tipo. O tipo é limpo ao desfazer a conferência e ao reabrir o caixa. A regra do limite de quebra do conferente e da senha do autorizador não mudou.
- **Senha do autorizador errada:** o app mostra o aviso do servidor, **mantém a janela aberta e toda a contagem preenchida**, limpa só o campo da senha e já coloca o cursor nele para digitar de novo. Nada é perdido nem gravado até a senha certa.

### Caixa sem movimento fecha sozinho (10/2026)

Antes, **todo** caixa que ficasse aberto virava pendência de conferência na virada do dia (meia-noite) — inclusive o de quem simplesmente não trabalhou naquele dia, não gerou despesa nem recebeu adiantamento. Isso enchia a fila "A conferir" de caixas de R$ 0,00 sem absolutamente nada para alguém contar.

A virada do dia confere, antes de enfileirar, se o caixa teve **algum** destes:
- entrega (de qualquer status);
- despesa lançada;
- adiantamento lançado;
- **cobrança de rota recebida em dinheiro** — cobrança registrada mas paga em **Pix/cartão** (fica "aguardando conciliação", não é dinheiro na mão do motorista) ou marcada como **"não conseguiu cobrar"** **não conta** como movimento;
- baixa de título.

**Nenhum dos cinco?** O caixa **não entra na fila de conferência** (continua ABERTO, sem aparecer em "Caixas a conferir" na agenda nem no aviso de atraso do WhatsApp) e **fecha direto quando alguém clicar em Fechar Caixa**, mesmo com a regra da conferência do dinheiro ligada — não existe "contar zero notas" para um dia que não teve nada.

**Teve qualquer um dos cinco, mesmo que o valor final dê R$ 0,00?** Aí o caixa segue a regra normal e passa pela conferência do dinheiro como sempre (ver seção acima).

**A mesma regra vale fora da virada do dia, em qualquer jeito de mandar pra conferência:**
- **Botão "Enviar para conferência"** (no cartão Conferência do Dinheiro): num caixa sem movimento, o clique não envia nada — aparece um aviso curto *"Caixa sem movimento — não precisa de conferência do dinheiro."* em vez do "Caixa enviado...".
- **Imprimir a folha**: perguntando "enviar para conferência?" e a pessoa confirmar, um caixa sem movimento também **não é enviado** (mesmo aviso curto) — mas a impressão continua normalmente.
- **O cartão "Conferência do Dinheiro" nem mostra os botões** nesse caso: em vez do card cheio pedindo pra contar, aparece só uma linha cinza discreta — *"Sem movimento no dia — não precisa conferir dinheiro."*

### Fechar o caixa
1. Verifique as pendências — se houver, o botão fica desabilitado e as pendências aparecem listadas
2. Com a regra ligada, **"Dinheiro ainda não conferido"** é uma das pendências: sem a assinatura de quem contou, não fecha — **exceto no caixa sem nenhum movimento**, que nunca gera essa pendência (ver acima)
3. Clique em **Fechar Caixa** — o sistema pode alertar sobre entregas sem conferência de assinatura (mas não bloqueia)
4. Confirme — o status muda para FECHADO e fica gravado **quem fechou**

> **Título devolvido não é pendência (corrigido em 08/2026).** Quando a devolução zera o título (a conta fica marcada como **devolvida**, ou cancelada), não existe mais dinheiro a prestar naquela linha — ela sai da lista de "baixas de recebimento pendentes" e **não trava mais o fechamento**. Antes disso, um pedido devolvido continuava contando como pendência e o botão Fechar Caixa ficava desabilitado sem que houvesse nada a fazer. **Especial com dinheiro de verdade ainda em aberto continua travando**, como sempre.

> **Baixa parcial não trava mais o fechamento (corrigido em 08/2026).** Quando o motorista traz menos do que o valor do especial e o caixa processa a Baixa, o título fica **parcial** (o saldo continua em aberto no Contas a Receber, para cobrar depois). Essa linha já foi baixada no caixa — não há mais dinheiro daquele dia a prestar — então ela **sai das pendências** e o botão Fechar Caixa continua liberado. Antes, o botão ficava desabilitado para sempre nesse caso, sem nenhuma ação possível na tela.

> **Pix comum/cartão aguardando conciliação também não trava (09/2026).** Desde que Pix comum e cartão passaram a só "informar" em vez de quitar, um pedido processado assim fica com o título tecnicamente ABERTO — mas ele **não é mais dinheiro pendente de baixa**, é dinheiro **já processado, esperando o banco confirmar**. Por isso essa linha some das pendências do fechamento assim que o Processar é clicado, mesmo sem ter virado PAGO/PARCIAL. Quem quiser saber quanto ainda está "aguardando" acompanha pelo selo em Contas a Receber ou na Conciliação Bancária, não pelo Caixa.

> **O que a tela mostra é o que o servidor aceita.** A contagem de **"baixa(s) de recebimento pendente(s)"** (nome novo — antes dizia "dinheiro", mas a conta sempre incluiu mais que dinheiro) usa exatamente a mesma regra do fechamento: entram as entregas com **dinheiro, PIX ou cartão** recebidos pelo motorista que ainda não foram baixados (Baixa / quitação do especial). **Não contam** como pendência: título já baixado, **baixa parcial** (o que falta vira cobrança normal, não prende o caixa), título devolvido ou cancelado, e a **linha de responsável pela cobrança** (escritório ou vendedor ficou de cobrar depois). A mensagem de recusa do servidor usa exatamente esse mesmo texto, para a tela e o toast não falarem duas línguas.

> **Caixa fechado não se altera.** Depois de fechado, aquele dia não aceita despesa, baixa, devolução nem mudança de adiantamento — nem para o admin. Para mexer, é preciso reabrir.

### Imprimir relatório do caixa
> **Atenção:** o botão **Imprimir** só aparece quando o dia está pronto — KM final informado, sem entregas pendentes e **conferência de devoluções confirmada**. Antes disso o botão fica escondido e a folha impressa não mostra o valor a prestar (evita imprimir sem conferir).
1. Clique em **Imprimir** (disponível com o caixa FECHADO ou CONFERIDO)
2. O sistema navega para `/caixa/impressao?data=...&vendedorId=...`
3. A tela de impressão abre; imprima normalmente

O relatório sai em **2 folhas A4**:
- **Folha 1 (conferência):** valor a prestar em destaque + campos para preencher à mão (Contado, Diferença, Conferido por) + todas as entregas do dia com checkbox e a coluna "Dinheiro" (soma do que deve estar no caixa, com subtotal) + assinaturas do motorista e do conferente. Cabe até ~52 entregas na folha 1; acima disso a lista continua numa folha extra.
- **Folha 2 (apoio):** veículo/KM/média/adiantamento, composição do valor a prestar (o que entra e o que não entra no caixa), despesas detalhadas, resumo das entregas, conferência de devoluções, amostras, **resumo** dos atendimentos/pedidos do dia (contagem por tipo + números dos pedidos; o detalhe de cada atendimento fica só na tela do caixa) e linhas para observações do conferente.

### Conferir o caixa (admin)
1. Selecione o vendedor e o dia desejado
2. Revise as entregas, assinaturas e pagamentos
3. Adicione uma observação administrativa se necessário
4. Clique em **Conferir Caixa** — o status muda para CONFERIDO

### Reverter conferência (admin)
- Clique em **Reverter Conferência** no caixa com status CONFERIDO
- O status volta para FECHADO

### Reabrir caixa (admin)
- Clique em **Reabrir Caixa** no caixa com status FECHADO
- Com a conferência do dinheiro ligada, o app **exige o motivo** da reabertura
- O status volta para ABERTO, os totais são recalculados ao fechar novamente e a **conferência do dinheiro é cancelada**: o caixa volta para a fila de quem confere, que precisa contar de novo antes de o caixa poder ser fechado

### Selo do checklist do veículo no card do veículo (10/2026)
No card do veículo do dia (quando o dia foi **Presencial**), o Caixa mostra o resultado do **checklist de saída por foto**: aprovado, atenção ou reprovado, se o motorista seguiu mesmo assim (modo teste), quantas fotos, quantos problemas, quantas vezes ele discordou da IA ("tá certo assim") e quantas perguntas respondeu "Não". Se o dia era para ter checklist e **não tem**, aparece "Sem checklist" — isso só vale para dias a partir de 20/10/2026 e não aparece em dia Home Office nem em caixa antigo. Se o dado do checklist falhar por qualquer motivo, o Caixa abre normal, só sem o selo. Ao clicar no card, a ficha do veículo abre também com a aba **Checklists** para quem tem permissão do Caixa (veja o manual de Veículos). Dados: `diario.checklist` e `diario.checklistEsperado` em `GET /api/caixa/resumo`.

### Registrar devolução
- Na linha de uma entrega, clique no botão de devolução (ícone de retorno)
- O modal de devolução abre vinculado àquele pedido e àquele caixa
- Ao salvar, o app **emite a NF-e de devolução automaticamente** (pedido com nota). **Especial nunca gera NF.** **Bonificação (BN#)**: gera NF-e de devolução **só se a bonificação saiu COM nota fiscal autorizada** (09/2026) — é uma nota de devolução de bonificação (CFOP 1949/2949, **sem nenhum efeito financeiro**); bonificação **sem** nota continua como sempre: a devolução fica só no estoque. Se a emissão falhar, a devolução fica registrada e dá para emitir depois em Pedidos → aba Devoluções
- **Como o modal avisa (bonificação com nota):** o cabeçalho ganha **"(bonificação com nota fiscal)"** e aparece uma caixa verde *"ao salvar, o app emite a NF-e de devolução da bonificação referenciando a NF-e nº X — sem cobrança"*. Se a nota sair, o aviso é *"Devolução registrada e NF-e de devolução da bonificação emitida"*; se falhar, *"Devolução registrada, mas a NF não saiu: motivo"* — a devolução fica registrada e o botão de reemitir está em Pedidos → Devoluções. Bonificação **sem** nota (ou com nota ainda não autorizada) não mostra cabeçalho, caixa verde nem aviso algum: o modal é o mesmo de sempre. Depois que a NF-e de devolução é autorizada, o botão **"🧾 NF dev. N"** aparece na linha da entrega para abrir a DANFE (igual à venda)
- Ao salvar, o app também **cancela no Asaas os boletos/PIX ainda pagáveis** do pedido — na devolução total porque o cliente não deve mais nada, e na parcial porque o boleto antigo cobra um valor que mudou (reemita o boleto pelo valor novo se o cliente for pagar assim)

> **É o registro da devolução aqui que encerra a cobrança — e ele não espera o caixa fechar.**
> No mesmo clique de salvar a devolução: as parcelas são canceladas (devolução total) ou
> reduzidas (parcial), os **boletos/PIX ainda pagáveis são cancelados no Asaas**, a mercadoria
> volta ao estoque e a NF-e de devolução é emitida. Marcar a entrega como "Devolvido" no
> celular do motorista **não** faz nada disso — é só o registro do que aconteceu na porta,
> justamente para o motorista poder pedir correção se marcou errado.

### Devolução feita pela tela de Pedidos (botão Devolver)
- Não muda o **valor a prestar** do motorista, não gera falta nem pede Conferência de Devoluções; se o pedido está na lista do dia, aparece só como devolvido (com a DANFE da devolução quando houver).
- Se a entrega recebeu dinheiro/Pix/cartão, o botão só libera **depois da baixa no Caixa**.
- Se o pedido tem **cobrança de rota cobrada na rua e ainda sem baixa**, a devolução (por Pedidos ou pela conferência do Caixa) só libera depois que ela for baixada no cartão "Cobranças da Rota".
- Se um **boleto/PIX do Asaas** do pedido já foi pago e a **baixa ainda não entrou**, a devolução (por Pedidos ou pela conferência do Caixa) é recusada: aguarde alguns minutos e tente de novo; se continuar, avise o administrador.

### Baixa antes ou depois de registrar a devolução
As duas ordens fecham igual. Se a **Baixa** foi feita primeiro, a diferença entre o título e o
recebido já entrou como **desconto de devolução**; ao registrar a devolução depois, esse valor
**não é abatido de novo nem vira "crédito a devolver"**. Crédito só aparece quando o cliente
**pagou em dinheiro confirmado** mais do que passa a dever.

### Quando a NF de devolução NÃO sai

A devolução **sempre fica registrada**, mesmo que a nota falhe: o estoque volta, as parcelas são
ajustadas e os boletos/PIX são cancelados do mesmo jeito. O que falha é só a nota.

Quando isso acontece aparece na tela o aviso **"Devolução registrada, mas a NF não saiu: `<motivo>`"**
— e **é nesse aviso que o motivo SEMPRE aparece**. Ele fica cerca de 10 segundos; vale a pena ler
antes de continuar.

**Atenção: nem todo motivo fica guardado para depois.** Em **Pedidos → aba Devoluções** a linha só
mostra **"✕ Rejeitada: `<motivo>`"** em vermelho quando o app já tinha chegado a criar o registro da
nota. Nos demais casos — e o mais comum do dia a dia, cadastro incompleto, é um deles — a aba
Devoluções mostra **só o botão "Emitir NF de devolução", sem nenhum texto vermelho**. Não é erro da
tela: aquele motivo não foi gravado em lugar nenhum.

> **Ficou sem saber o motivo?** Clique em **"Emitir NF de devolução"** na aba Devoluções: o app
> tenta de novo e mostra o mesmo aviso com o motivo, na hora. É a forma de recuperar a informação.
>
> E quando houver texto vermelho, lembre que ele é da **última tentativa que chegou a enviar a
> nota** — se você corrigiu alguma coisa e ela ainda não sai, quem está atualizado é o aviso do
> momento, não o vermelho antigo.

#### Motivos que FICAM guardados (vermelho na aba Devoluções, botão vira "Emitir novamente")

- **Rejeição da SEFAZ ou recusa na validação** da emissora — a nota chegou a ser enviada e voltou
  com o motivo (dado fiscal do produto, cadastro recusado pela SEFAZ, nota original inválida…).
- **A partir de 05/10/2026**, as falhas de referência por item (explicadas abaixo).

#### Motivos que aparecem SÓ no aviso do momento (nada em vermelho na aba Devoluções)

São as conferências que o app faz **antes** de montar a nota — por isso não há registro de nota
para guardar o texto:

- **Cadastro do cliente incompleto** — falta endereço (rua), número, bairro, cidade, UF ou CEP.
  **É o motivo mais comum.** Corrija o cadastro do cliente e clique em "Emitir NF de devolução".
- **Cliente sem CPF/CNPJ** no cadastro.
- **Devolução sem itens com quantidade.**
- **NF-e original da venda não encontrada** — o pedido não tem a nota de venda vinculada, e a
  devolução precisa apontar para ela.
- **Casos que nunca geram nota, por regra:** devolução já revertida, devolução de pedido especial
  (pedido sem nota de origem) e devolução que já tem NF de devolução antiga.
- **"Esta bonificação não tem NF-e autorizada — a devolução fica registrada só no estoque, sem
  nota fiscal."** — a BN# saiu **sem nota** (ou a nota dela ainda está processando/deu erro).
  Não é falha: bonificação sem nota nunca teve nota de devolução. Se a nota da bonificação for
  autorizada depois, clique em "Emitir NF de devolução" na aba Devoluções.
- **"Nota de devolução deste registro já está AUTORIZADO/PROCESSANDO"** — não é falha: a nota já
  saiu (ou está saindo). É a trava que impede emitir a mesma nota duas vezes; a linha vai mostrar
  o número da NF ou "NF dev. emitindo…".

#### As falhas de referência por item (só a partir de 05/10/2026)

**Até essa data nada muda no Caixa** e a devolução segue emitindo como sempre. A partir dela a
SEFAZ passa a exigir que **cada produto devolvido aponte a linha correspondente da nota de venda
original**. Estas três mensagens ficam guardadas em vermelho na aba Devoluções:

- **"Produto X não consta na NF-e nº Y da venda"** — o produto devolvido não existe naquela nota
  (item trocado por outro, produto recadastrado com outro código, mercadoria de uma nota diferente
  da que está vinculada ao pedido). Confira a nota original da venda e, se for mesmo um caso fora
  do padrão, emita a devolução manualmente pelo contador.
- **"Produto X aparece MENOS vezes na NF-e nº Y da venda do que nas linhas desta devolução"** — a
  devolução ficou com o mesmo produto em mais de uma linha e a nota da venda tem menos linhas dele.
  Como cada produto devolvido precisa apontar uma linha própria da venda, e a nota não pode apontar
  a mesma linha duas vezes, o app **prefere não emitir** a arriscar uma nota errada (nota fiscal
  errada só se desfaz com cancelamento em 24h). Junte as linhas repetidas desse produto na
  devolução e emita de novo, ou emita pelo contador.
- **"Não foi possível ler os itens da NF-e nº Y"** — o app não conseguiu recuperar a nota de venda
  original (nota antiga (anterior ao app) cujo XML não está guardado). Avise o escritório.

### Imprimir a NF de devolução (DANFE) no próprio Caixa
- Assim que a NF-e de devolução é **autorizada** pela SEFAZ (leva segundos), aparece na linha da entrega o botão verde **"🧾 NF dev. `<número>`"** — clique para abrir o PDF da DANFE, imprimir e arquivar junto com o caixa do dia
- Enquanto a nota ainda está na SEFAZ aparece "NF dev. emitindo…" — recarregue a tela em instantes
- O botão aparece para quem tem `Pode_Fazer_Devolucao` (ou acesso a Notas Fiscais)

### Conferir devoluções (mercadoria que voltou fisicamente)
O cartão **Conferência de Devoluções** aparece automaticamente quando o dia tem alguma devolução registrada nas entregas. Ele lista cada produto que **deveria voltar** no caminhão, com o número do pedido e o cliente de origem.

1. Quem tem a permissão `Pode_Conferir_Devolucao_Caixa` recebe a mercadoria e digita, produto por produto, **quanto voltou de verdade** (use 0 se nada voltou)
2. O sistema compara:
   - **Bateu** → linha verde "Confere ✓"
   - **Voltou a mais** → sobra, fica só registrada (não gera valor nem mexe em estoque)
   - **Voltou a menos** → falta: o sistema calcula o valor pela tabela de cobrança do motorista (configurada na aba Vendedores; padrão "À vista - Funcionário") e mostra "Cobrar X — R$ Y"
3. Produto que voltou **sem devolução registrada**: use "+ Adicionar produto que voltou sem devolução" (sobra avulsa, só registro)
4. Clique em **Confirmar conferência** — o total das faltas é **somado ao valor a prestar** do caixa como a linha "Faltas de devolução"
5. Depois de confirmada, a conferência fica travada (só consulta); ela aparece também no relatório impresso do caixa
6. **Importante:** se o dia teve devolução, o caixa **só fecha** depois da conferência confirmada
7. A conferência **não movimenta estoque** — o estoque retorna quando o faturamento emite a nota de devolução (fluxo normal)
8. Enquanto a conferência não estiver confirmada, o **VALOR A PRESTAR fica escondido** e o **botão Imprimir não aparece** (evita imprimir/prestar contas sem conferir)

### Desconsiderar falta — pedido de autorização à distância
Quando a falta não é culpa do motorista (ex.: o produto não foi carregado de manhã), a falta pode ser desconsiderada, mas só com autorização de um responsável. O fluxo NÃO usa mais a senha digitada na hora por quem confere — quem confere **manda um pedido** e o responsável autoriza no próprio aparelho:

1. Digite a contagem (quanto voltou). Na linha com falta, clique em **Pedir autorização**.
2. Escolha **quantas unidades** desconsiderar (pode ser só parte; o restante continua cobrado), o **motivo** e **quem vai autorizar** (só aparecem pessoas com `Pode_Autorizar_Desconsiderar_Devolucao`). Clique em **Enviar pedido**.
3. A linha fica **"Aguardando autorização de Fulano"** e a tela **atualiza sozinha a cada 10 segundos**. Dá para **Cancelar pedido**.
4. O responsável, ao abrir o app em qualquer tela, recebe um **pop-up** com o produto, a quantidade, o motivo e quem pediu. Ele digita a **própria senha** e **Autoriza**, ou **Rejeita** (pode escrever o motivo). Funciona no celular dele — hoje o combinado é avisar a pessoa para olhar o sistema (aviso por WhatsApp fica para depois).
5. Autorizado → a linha vira "X desconsiderada(s) · aut. Fulano ✓". Rejeitado → volta a ser cobrado, com opção **Pedir de novo**.
6. **Autorizar eu mesmo:** se quem está conferindo também tem a permissão de autorizar, o modal mostra a opção "Prefiro autorizar eu mesmo agora" (digita a própria senha na hora, sem pedir a ninguém).
7. Enquanto houver um pedido pendente, **não dá para confirmar a conferência** (espere a resposta ou cancele).
8. Fica registrado quem autorizou, quando e o motivo (visível no caixa, no relatório impresso e no log de auditoria).

### Reabrir conferência de devoluções
- Com o caixa ABERTO, quem tem `Pode_Reverter_Caixa` ou `admin` pode clicar em **Reabrir conferência** para corrigir uma conferência confirmada (a cobrança é recalculada ao confirmar de novo)

---

## Permissões necessárias

| Ação | Permissão necessária |
|------|----------------------|
| Ver a tela | `Pode_Acessar_Caixa` |
| Ver o próprio caixa | `Pode_Acessar_Caixa` (qualquer usuário com acesso) |
| Ver caixas de outros vendedores | `Pode_Editar_Caixa` ou `admin` |
| Ver caixas de outros dias | `Pode_Ver_Historico_Caixa` ou `Pode_Editar_Caixa` ou `admin` |
| Registrar adiantamento | `Pode_Definir_Adiantamento` ou `Pode_Editar_Caixa` ou `admin` |
| Fechar caixa | `Pode_Fechar_Caixa` ou `Pode_Editar_Caixa` ou `admin` — **só com o dinheiro conferido, e nunca quem conferiu** |
| Conferir o dinheiro do caixa | `Pode_Conferir_Dinheiro_Caixa` ou `admin` (nunca no próprio caixa) |
| Fechar conferência com diferença até o limite | o próprio conferente, pela **quebra de caixa** definida no usuário (motivo obrigatório) |
| Autorizar diferença acima da quebra | `Pode_Autorizar_Diferenca_Caixa` ou `admin` — autoriza com a **própria senha** |
| Ligar/desligar a regra da conferência | `admin`, em Configurações → Caixa |
| Registrar baixa | `Pode_Baixar_Caixa` ou `Pode_Editar_Caixa` ou `admin` |
| Baixar cobranças da rota | `Pode_Baixar_Caixa` ou `Pode_Editar_Caixa` ou `admin` (com o caixa ABERTO) |
| Conferir e reverter conferência | `Pode_Reverter_Caixa` ou `admin` (reverter); `admin` ou `Pode_Editar_Caixa` (conferir) |
| Reabrir caixa fechado | `Pode_Reverter_Caixa` ou `admin` |
| Registrar devolução | `Pode_Fazer_Devolucao` ou `admin` |
| Receber valor marcando entrega no Delivery (sem carga) | permissão do Delivery para Entregue + `Pode_Acessar_Caixa` (ou `Pode_Editar_Caixa`) |
| Lançar no caixa uma entrega antiga do Delivery | `Pode_Editar_Caixa` ou `admin` |
| Digitar/confirmar a conferência de devoluções | `Pode_Conferir_Devolucao_Caixa` ou `admin` (demais usuários veem só consulta) |
| Pedir autorização para desconsiderar falta | `Pode_Conferir_Devolucao_Caixa` ou `admin` (envia o pedido) |
| Receber o pop-up e autorizar/rejeitar com senha | `Pode_Autorizar_Desconsiderar_Devolucao` ou `admin` (autoriza com a própria senha, no próprio app) |
| Reabrir conferência de devoluções | `Pode_Reverter_Caixa` ou `admin` (com o caixa ABERTO) |

---

## Depende de / Interfere em

- **Embarque / Entregas** — as entregas do caixa vêm dos embarques criados para aquele motorista
- **Despesas** — são acessíveis também pela aba própria (`/despesas`)
- **Contas a Receber** — a baixa registra o recebimento na parcela correspondente do app (dinheiro → Caixinha, PIX Asaas → conta Asaas). A baixa das **cobranças da rota** também sai daqui, na parcela que o motorista cobrou na rua
- **Minhas Entregas (aba Cobranças)** — as cobranças deste cartão vêm do que o motorista/vendedor registrou na rua
- **Embarque** — o escritório pendura os títulos a cobrar na carga (seção "Cobranças na Carga")
- **Veículos** — o KM inicial/final e a ficha do veículo do dia são acessíveis dentro do caixa; a correção de KM feita aqui pode propagar para o KM final do dia anterior do mesmo veículo (ver "Editar KM" no início deste manual)

---

## Arquivos no código

| Caminho | Papel |
|---------|-------|
| `frontend/src/pages/Caixa/CaixaDiarioPage.jsx` | Tela principal do caixa com todos os fluxos |
| `frontend/src/pages/Caixa/CaixaPilulasDia.jsx` | Barra `‹ data ›` + faixa de pílulas de status no topo do Caixa (consome `GET /caixa/resumo-dia`) |
| `frontend/src/pages/Caixa/NovaDespesaModal.jsx` | Modal de nova despesa |
| `frontend/src/pages/Caixa/ConferenciaDevolucaoCard.jsx` | Cartão de conferência de devoluções + modal de autorização com senha |
| `frontend/src/pages/Caixa/ConferenciaDinheiroCard.jsx` | Cartão da conferência do dinheiro + calculadora de cédulas e moedas |
| `frontend/src/pages/Tarefas/CaixasPendentesAgenda.jsx` | Blocos "Caixas a conferir", "Caixas a fechar" e "Conferi hoje" na agenda |
| `frontend/src/pages/Admin/Configuracoes/ConferenciaCaixaConfigCard.jsx` | Liga/desliga a regra da conferência e a regra de segunda a sexta |
| `backend/services/caixaConferenciaService.js` | Regras da conferência: valor esperado, contagem, quebra de caixa, filas |
| `backend/services/caixaConferenciaWorker.js` | Virada do dia (envia para conferência) e aviso de caixa atrasado no WhatsApp |
| `backend/config/caixaConferenciaConfig.js` | Chave que liga a exigência (e a regra de dias úteis) |
| `backend/utils/diasUteisCaixa.js` | Caixa só de segunda a sexta: sáb/dom entram no caixa da segunda |
| `frontend/src/pages/Caixa/CobrancasRotaCard.jsx` | Cartão "Cobranças da Rota" com seleção por box e baixa das parcelas |
| `frontend/src/pages/Pedidos/ModalDevolucao.jsx` | Modal de devolução acessível pelo caixa |
| `frontend/src/pages/Veiculos/VeiculoFicha.jsx` | Ficha do veículo embutida no caixa |
| `frontend/src/services/caixaService.js` | Chamadas de API do caixa |
| `backend/services/entregaDiretaService.js` | Entrega sem carga (Delivery/balcão): registrar, lançar no caixa e desfazer |
| `backend/utils/entregasDoCaixa.js` | Quais entregas pertencem a cada caixa |
| `backend/routes/caixa.js` | Rotas do backend |
| `backend/services/atendimentoService.js` | (trecho de Pendências de Rota) lê `caixa_atendimentos_finalizados` para liberar a trava; também define o critério de pausa (`FILTRO_NAO_PAUSADO`) que o Caixa reaproveita |
| `backend/services/caixaAtendimentoService.js` | Conta dos "clientes da rota sem atendimento" do dia (usada pelo resumo e pela finalização) + finalizar/desfazer em lote; tabela `caixa_atendimentos_finalizados` |
| `backend/services/rotaHistoricaService.js` | Reconstrói a rota (Dia de venda/vendedor/Ativo) como ela era num dia passado, lendo o audit_log — usado no checklist "clientes sem atendimento" do caixa retroativo e no dashboard do admin quando reaberto num dia passado |

## Selo GPS das entregas (novo — 07/2026)

Cada entrega listada na conferência do dia mostra um emoji ao lado do nome do cliente, dizendo ONDE o motorista concluiu a entrega em relação ao ponto GPS cadastrado:

- **📍✅** concluída no ponto do cliente;
- **📍❗** concluída LONGE do ponto cadastrado (tocar no emoji mostra a distância);
- **📍➖** o aparelho não informou GPS na conclusão;
- **📍❓** cliente sem ponto GPS cadastrado.

**Entrega em outra loja ou outro endereço (12/2026):** o selo compara com o **ponto do local de entrega**, não com o do cadastro, e o texto diz "Entrega concluída no ponto do local de entrega (a X do ponto do local)" ou "Atenção: entrega concluída a X do ponto do local de entrega". Se o local de entrega **não tem ponto marcado**, a entrega fica **sem selo** (não compara com o cadastro). Essas entregas **não geram** o selo "ponto confirmado" do cliente. Entrega no cadastro segue como acima.

Cliente balcão não mostra selo. Tocar no emoji abre o detalhe com a distância. Entregas concluídas no ponto vão, com a repetição, gerando o selo "ponto confirmado" do cliente automaticamente.

---

## Caixa só de segunda a sexta (opcional, em Configurações)

Com a chave **"Caixa só de segunda a sexta"** ligada (Configurações → Caixa):

- Sábado e domingo **não abrem caixa**. Quem tentar abrir o caixa nesses dias é levado para a segunda seguinte, com aviso na tela
- O caixa de **segunda-feira soma sábado + domingo + segunda**: entregas, despesas e cobranças de rota do fim de semana entram nele
- O **registro** da entrega/despesa não muda: a data real continua sendo o sábado. Muda só **em qual caixa ela é prestada**
- Caixas de fim de semana que já existiam no banco continuam como estão (só leitura)

## Avisos automáticos da conferência

- **Agenda (aba Tarefas):** quem confere vê o bloco **"Caixas a conferir"** — o aviso nasce **no dia seguinte** ao do caixa (conferindo no mesmo dia, nunca vira cobrança). Quem fecha vê **"Caixas a fechar"** assim que o dinheiro é conferido. E **"Conferi hoje"** mostra o que a pessoa já conferiu
- **WhatsApp:** caixa parado sem conferir por N dias (padrão 2, configurável) gera **uma mensagem por dia** para quem confere, juntando todos os caixas atrasados. Mensagem interna, pelo bot da Ana
- **Caixa sem nenhum movimento nunca entra nesses avisos** (10/2026) — ele não vira pendência de conferência, então não aparece em "Caixas a conferir" nem no alerta de atraso do WhatsApp

## Dinheiro apontado e não conferido (atualizado em 10/2026)

O pagamento apontado na entrega e ainda não conferido aqui no Caixa não esconde a dívida para sempre:

- **Boleto ou venda a prazo (ex.: "7 dias - Boleto", "7/14 dias") apontado na entrega NUNCA esconde a dívida.** Apontar o boleto na entrega não é pagamento: se vencer e ninguém pagar, o cliente aparece **em atraso** (selo vermelho) em todas as telas, com o mesmo valor.
- **Dinheiro, Pix, cartão e Pix Asaas apontados na entrega** cobrindo o saldo todo ficam **"em espera"** — o cliente já pagou, só falta o Caixa/Conciliação confirmar; não é devedor. Se **passar de 7 dias** sem ninguém confirmar, vira **"a confirmar"** (selo **amarelo**): é uma **pendência do escritório**, **não bloqueia venda**, mas não fica escondida para sempre. Pagou só uma parte? O saldo todo continua como dívida.
- **Pedido especial** só conta como dívida **depois de entregue**; antes disso não aparece como atraso.
- **Compra de funcionário** (ex.: "À vista - Funcionário") fica **fora** da inadimplência.
- **Tolerância de R$ 1,00:** saldo de até R$ 1,00 (por parcela ou somando a conta) não é dívida — "devendo R$ 0,10" não vira selo nem cobrança.
- **O selo vermelho aparece desde o 1º dia de atraso.** Já a **trava da venda a prazo** só vale com **3 dias de carência** (a partir do 3º dia de atraso) **e** pelo menos **R$ 50,00** em atraso — atraso menor aparece mas não trava. Os 3 dias e os R$ 50 são ajustáveis.
- **Quem tem a permissão `Pode_Vender_Inadimplente` (ou é admin)** libera a venda e fica registrado como **responsável** na observação do pedido ("se responsabiliza pela venda"). Quem não tem só consegue vender **à vista** (também fica como responsável). Especial e bonificação não são barrados ao criar.
- **Onde ajustar:** só o administrador ajusta essas regras (carência, valor mínimo, prazo do "a confirmar", funcionário fora, aviso ao motorista), e fica registrado quem mudou e quando. O administrador ajusta em Configurações › card "Venda a inadimplente", com registro de quem mudou e quando.
- A mesma regra alimenta o selo da lista de Clientes, a ficha/popup, a trava de venda, a Régua de Cobrança e a Cobrança em Rota.
- Os dashboards e o aging usam a mesma regra de classificação, mas somam todos os títulos vencidos (inclusive de pedidos excluídos ou cancelados no sistema antigo, e sem a tolerância de R$ 1; pedido **cancelado no app** não entra em nenhum deles), por isso o total deles pode ser maior que a soma dos selos por cliente.

## Selo "deve +R$ X" nas entregas
Ao lado do cliente, na conferência do dia, o selo mostra o que o cliente deve além da entrega conferida (vermelho) ou o valor a confirmar (amarelo). Clicar abre o popup Contas em aberto. Não muda nenhum botão de baixa nem a conferência do dinheiro.

---

## Nome do cliente no Caixa (novo — 12/2026)
Em tudo que o Caixa mostra de **saída** — entregas do dia, janela de recebimento/desfazer entrega, **cobranças da rota**, **conferência de devoluções** e o **relatório do caixa impresso** — o nome em destaque do cliente é a **razão social** (o mesmo da nota fiscal) e a **fantasia** aparece logo abaixo, só quando existe e é diferente. Assim a nota de papel que o motorista trouxe bate com o que está na tela e no relatório. Nenhum valor, baixa ou fechamento muda.
