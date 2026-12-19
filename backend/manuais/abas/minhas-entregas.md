---
aba: Minhas Entregas
rota: /minhas-entregas
permissao: Pode_Executar_Entregas
---

# Minhas Entregas

## O que é

Tela exclusiva do motorista, usada no celular. Mostra o roteiro de entrega do dia e permite dar baixa em cada pedido entregue. É aqui que o motorista registra o que aconteceu em cada parada: entregou tudo, entregou parcialmente ou devolveu. Também registra o pagamento recebido na hora.

> Esta tela é voltada para celular — layout compacto, sem filtros avançados. Para ver e gerenciar os embarques, o responsável logístico usa a aba **Embarque** (`/admin/embarques`).

---

## O que dá pra fazer aqui

- Ver a lista de entregas pendentes do dia (pedidos faturados incluídos em um embarque para este motorista)
- Ver as entregas já concluídas do dia
- Ler as **informações acrescentadas ao pedido** depois da venda (pela equipe ou pela Ana): aparecem numa **faixa amarela no topo do cartão** da entrega pendente, com quem escreveu e a hora. É só leitura aqui (quem acrescenta usa a aba Pedidos). Puxe/atualize a tela antes de sair: informação nova só aparece ao recarregar
- Marcar prioridade de entrega com estrela (ordena a sequência de visitas)
- Abrir o endereço do cliente no Google Maps (usa GPS cadastrado ou o endereço completo). Entrega em **outra loja/outro endereço** mostra a faixa laranja, o endereço de lá e um aviso ao abrir o mapa
- Dar baixa na entrega via modal de checkout (informar status físico e pagamento recebido)
- **Entregar uma amostra** que está na carga (AM#) — tela própria, sem dinheiro: registra a localização e uma observação do que aconteceu na porta
- **Conferir a folha impressa** (botão **Folha** no header): escaneia o QR do romaneio e o app diz se aquela impressão ainda é a versão atual da carga
- **Cobrar títulos em rota** (sub-aba **Cobranças**, exige `Pode_Cobrar_Titulo_Rota`): cobrar na rua parcelas em aberto que o escritório pendurou na carga, ou **"Receber de um cliente"** (escolhe o cliente, marca as notas e registra o que ele pagou na hora)
  > Na prática a equipe cobra pela tela **Rota → Entregas** (seção "Cobranças a fazer"), que é onde o roteiro do dia é trabalhado. Aqui é a mesma função, para quem usa esta tela.

---

## Como fazer (passo a passo real)

### Ver entregas do dia
1. Acesse `/minhas-entregas`
2. O header mostra "Meu Roteiro" com a contagem de entregas restantes
3. A sub-aba **A Entregar** carrega automaticamente com as entregas pendentes

### Marcar prioridade de entrega
1. Na sub-aba "A Entregar", localize a entrega
2. Clique em **Prioridade** (ícone de estrela) — o backend calcula o número sequencial automaticamente
3. O card fica com borda âmbar e exibe o número de prioridade em destaque
4. Para remover: clique em **Tirar**
5. O total de entregas com prioridade aparece no header (badge âmbar)
6. **Entrega em outra loja/outro endereço (12/2026):** a estrela olha o ponto **da entrega**, não o do cadastro. Sem ponto nem link com coordenada, o app responde *"A entrega deste pedido (Joinville) não tem localização no mapa. Peça ao escritório para marcar o ponto."* — o escritório marca o ponto da loja no Mapa das Entregas ou na ficha do cliente

### Abrir endereço no Google Maps
1. No card da entrega pendente, clique em **Maps** (botão azul)
2. Se o cliente tem GPS cadastrado (lat,lng), o Maps abre diretamente na coordenada
3. Se não tem GPS, o Maps abre com o endereço completo como busca de texto
4. **Entrega em outra loja ou outro endereço (12/2026):** quando o pedido é de um cliente com **outra loja para entrega** e a entrega **não é no endereço do cadastro**, o card mostra a **faixa laranja `OUTRA LOJA: JOINVILLE`** (ou `OUTRO ENDEREÇO`) com o endereço de lá — **não** o do cadastro. Ao tocar em **Maps** aparece **uma única janela de aviso**, por exemplo *"Atenção: esta entrega é em Joinville, não em Araquari"* (mesma cidade, outro endereço: *"…é em outro endereço de Araquari: Rua X, 450, Bairro"*; sem cidade: *"…não é no endereço do cadastro"*), com **Voltar** e **Abrir mapa**. O mapa abre no **ponto marcado da loja**; sem ponto, no **link** informado no pedido; sem link, numa **busca pelo endereço + cidade**. **Nunca** abre o endereço do cadastro. Se não houver nada que o mapa consiga achar, a janela diz *"Esta entrega ainda não tem localização no mapa. Confirme com o escritório."* e o botão Abrir mapa fica desligado. **Não há nenhuma janela ao finalizar a entrega** — o aviso é só ao tocar no mapa.

### Dar baixa em uma entrega (Check-in)
1. Clique em **Fazer Check-in (Entregar)** no card da entrega pendente
2. O modal de checkout abre em tela cheia com 4 etapas:

**Etapa 1 — Status Físico**
Escolha o que aconteceu na entrega:
- **Entregue** (tudo entregue) → avança para o pagamento (ou direto ao GPS se for boleto)
- **Entregue Parcial** → avança para registrar devoluções
- **Devolvido** (100% devolvido) → avança para informar motivo

> **Marcar "Devolvido" não mexe na cobrança do cliente.** O status da entrega é só o registro
> do que aconteceu na porta — as parcelas e o boleto continuam como estavam. Quem encerra a
> cobrança, devolve a mercadoria ao estoque e emite a NF-e de devolução é o **registro da
> devolução na conferência do Caixa**. Isso é de propósito: o motorista pode marcar errado e
> pedir para voltar atrás.

**Etapa 2 — Devoluções (apenas para Entregue Parcial)**
- Para cada produto, informe a quantidade devolvida (+ para aumentar, - para diminuir)
- Informe o motivo da devolução (campo de texto ou gravação de voz)
- Clique em avançar — o sistema calcula o saldo líquido a receber

**Etapa 3 — Caixa (pagamento recebido)**
- Não aparece para pedidos de boleto ou condições que não debitam caixa (esses pulam para o GPS)
- O valor já vem preenchido com o saldo calculado (total menos devoluções)
- Selecione a forma de pagamento (formas disponíveis dependem da condição de pagamento do pedido)
- Adicione mais de uma forma se o cliente pagou de formas diferentes
- Cada forma só pode aparecer uma vez; o total deve fechar exatamente (tolerância de R$ 0,05)
- Marque o toggle de divergência se percebeu diferença em relação ao combinado

**Quem vai cobrar este valor? — Etapa 3 (a partir de 19/08/2026)**

Algumas formas de pagamento **não são dinheiro entrando agora**: são o registro de que o cliente ficou devendo e alguém ficou de cobrar depois (é o cadastro da forma, na aba Formas de Pagamento da Entrega, que diz isso). Ao escolher uma dessas formas, aparece embaixo da linha o bloco **"Quem vai cobrar este valor?"**, com três botões:

- **Eu mesmo** — fica no seu nome. Vem **já marcado**, porque é o caso comum. A frase embaixo confirma com o seu nome ("Fica no seu nome (Fulano) para cobrar depois.")
- **Escritório** — fica com o escritório
- **Vendedor** — fica com o vendedor daquele cliente. Ao escolher, abre o campo **"Qual vendedor?"**: uma lista com busca, só com **vendedores ativos** (quem saiu da empresa não aparece)

Pontos importantes:

- **Escolheu "Vendedor" e não escolheu a pessoa?** A tela avisa em vermelho embaixo do campo ("Escolha o vendedor para poder finalizar") e o botão Finalizar recusa com o aviso *"Escolha QUAL vendedor fica responsável por cobrar este valor."* — o erro aparece **antes**, na sua mão, e não vira erro do servidor na porta do cliente
- **Você pode marcar qualquer um dos três, inclusive você mesmo.** Não existe trava aqui: quem confere é **quem fecha o caixa**, depois
- **Esse valor NÃO é recebimento.** Ele **não quita** o título e **não entra no seu "a prestar"** — o dinheiro não passou pela sua mão. O título fica **em aberto no nome de quem assumiu**, e some do seu acerto do dia
- A frase em português embaixo dos botões mostra exatamente o que vai ser gravado — confira antes de finalizar
- **Errou?** Quem confere o caixa corrige depois, na aba **Auditoria de Entregas** (trocar a pessoa, trocar o papel ou tirar a marcação). O que você marca aqui não é definitivo
- O bloco **não aparece** na linha de **PIX Asaas** confirmado pelo banco (ali o dinheiro já entrou) nem nas formas normais de recebimento

> **O que mudou:** até 19/08/2026 esta tela mandava **você mesmo** para o sistema, mas gravado na coluna do *vendedor*, e quem decidia era a caixinha marcada no cadastro da forma de pagamento — um cadastro invertido bastava para a dívida sair no nome errado, e você nunca via. Agora quem lança **escolhe**, os três aparecem na tela e dá para conferir na hora.

**Receber com PIX (QR Code) — Etapa 3**
- Se a integração Asaas estiver configurada no servidor, aparece o botão verde **Receber com PIX (QR Code)**
- O motorista informa o valor (já vem sugerido com o saldo; pode ser menor se parte for em dinheiro ou houver devolução) e toca em **Gerar QR Code**
- O cliente escaneia o QR na tela do celular do motorista (ou usa o botão **Copiar código PIX** para pagar pelo copia-e-cola)
- A confirmação aparece na tela em poucos segundos, direto do banco — não precisa de comprovante de WhatsApp
- O PIX confirmado entra como uma linha verde travada ("PIX Asaas — Confirmado pelo banco") na lista de pagamentos e abate automaticamente o valor das outras linhas
- Combinações aceitas: só PIX, dinheiro + PIX, devolução + PIX, ou os três juntos — a conta precisa fechar como sempre
- A linha do PIX confirmado não pode ser removida pelo motorista (estorno só pelo escritório, no painel do Asaas)
- **Fechar a janela do QR NÃO cancela mais (11/2026)**: o QR continua vivo e, ao tocar de novo em Receber com PIX, aparece o **mesmo QR** (um QR por pedido). Cancelar é ação explícita (botão **Cancelar este QR**) e só para quem tem a permissão Pode_Cancelar_QR_Pix; fica registrado quem cancelou e quando. Se o valor pedido for diferente do QR aberto, a tela avisa em vez de gerar um segundo QR
- **Se o cliente não pagou o QR**, ele fica vivo. Não tem problema: quando o Caixa fizer a conferência e o título for quitado (em dinheiro, chave PIX ou o que for), **o sistema mata esse QR sozinho**. O que o motorista NÃO deve fazer é gerar um segundo QR "para garantir" — aí ficam dois vivos e o cliente pode pagar duas vezes
- **Se o QR aparecer como vencido**, a tela diz: *"Este QR Code venceu, mas o cliente ainda consegue pagar por ele."* — **não** é um QR morto. QR com vencimento continua valendo por meses no banco do cliente. Por isso, o sistema reabre o mesmo QR (um por pedido) e só deixa trocar por outro valor cancelando o atual, para o cliente não pagar em dobro: confirme com o escritório antes. (Até 09/2026 esta tela dizia "Este QR Code expirou" — era falso, e foi o que levou cliente a pagar duas vezes)
- **Pedido ESPECIAL + PIX = vira nota fiscal**: antes de gerar o QR aparece um aviso vermelho — ao receber o PIX, o pedido especial é convertido em pedido normal, pendente de NF-e (o escritório emite). Se o cliente não quiser nota, receber em dinheiro
- **Pedido ESPECIAL + Pix comum na finalização (10/2026):** Pix comum (sem QR) também converte: se o pedido ESPECIAL for finalizado com uma linha de **Pix** (recebimento do próprio motorista; "Boleto - Pix" e linha de responsável não contam) e a entrega não for devolução total (entrega parcial converte; Pix misto converte o pedido inteiro; pedido cancelado/excluído nunca), ele vira pedido normal sozinho — número novo e entra na fila de NF-e. **A NF-e não sai sozinha**: o escritório confere o Pix no extrato e emite. O app avisa quando isso acontece. Para o cliente que não quer nota, receba em dinheiro.

**Etapa 4 — GPS e Conclusão**
- Clique em **Capturar GPS** para registrar a localização no momento da entrega
- O navegador pedirá permissão de localização
- Clique em **Finalizar** para confirmar — a entrega é salva, o caixa é atualizado e a entrega some da lista de pendentes
- **O que a finalização faz com o título:** ela **registra o que o motorista recebeu**, e só. Desde 08/2026 nem o pedido especial é quitado sozinho aqui — o título continua em aberto até alguém **conferir e dar a baixa no Caixa**. O dinheiro entra normalmente no "a prestar" do motorista — **menos** o que foi marcado no bloco "Quem vai cobrar este valor?", que não é recebimento e fica de fora do acerto do dia (ver Etapa 3)

### Entregar uma amostra (AM#)

As amostras que a expedição colocou na carga aparecem na mesma lista dos pedidos, com o botão
laranja **Entregar Amostra** (amostra não tem dinheiro nem devolução, então não passa pelo checkout
de pedido).

1. Toque em **Entregar Amostra** no card
2. Abre a tela da amostra com os produtos, para conferir antes de entregar
3. **Localização da entrega**: o app já tenta pegar sozinho ao abrir
   - Se o destinatário **ainda não tem ponto no cadastro**, a tela avisa — e essa localização vira o ponto dele
     (no caso de **lead**, o ponto é salvo na hora; no caso de **cliente**, o app pergunta em seguida se você
     está na porta e pede a foto da fachada, igual à entrega de pedido)
   - Sem sinal ou sem permissão de GPS? **Dá para entregar assim mesmo** — a amostra nunca fica parada por
     causa disso (nada é gravado no cadastro nesse caso)
4. **Observação da entrega** (opcional): escreva o que aconteceu — "deixei com o gerente", "pediu para o
   vendedor passar sexta". Esse recado aparece para o vendedor que pediu a amostra, na aba **Pedidos → Amostras**,
   e na lista de entregas concluídas
5. Toque em **Confirmar entrega** — a amostra sai da lista e vai para **Já Finalizadas** com o selo
   **AMOSTRA ENTREGUE**

> A observação da entrega **não é** a observação da solicitação (o que o vendedor pediu ao criar a amostra).
> São dois campos diferentes e os dois continuam visíveis.

### Conferir a folha impressa (QR code)
1. Antes de carregar o caminhão, toque no botão **Folha** (ícone de QR, no header verde da tela)
2. A câmera abre dentro do próprio app — aponte para o **QR no cabeçalho do romaneio impresso**
3. O app compara a versão da folha com a versão atual da carga no sistema:
   - **Verde — "Folha confere!"**: a folha é a versão atual (pode carregar/separar/conferir com ela)
   - **Amarelo — "Folha desatualizada!"**: alguém mexeu na carga depois da impressão; a tela mostra exatamente o que mudou (pedido que entrou/saiu, data/motorista alterado). Peça a folha nova na expedição — o que vale é o que está no app
   - O veredito verde/amarelo aparece para **qualquer pessoa** que escaneie (motorista, separação, conferência). Se a carga for de outro motorista, aparece um **aviso complementar** ("Esta carga é do motorista X") — útil para não sair com a folha trocada quando várias cargas saem juntas
   - Se o escritório **trocou o local de entrega** de um pedido da carga depois da impressão, o amarelo mostra **"Local de entrega mudou: Pedido N — cliente"** (peça a folha nova: a folha antiga ainda tem o endereço de antes)
4. Se o motorista tem duas cargas no dia, escaneia uma folha de cada vez ("Escanear outra folha")
5. Se a câmera não abrir, libere o acesso à câmera para o app nas configurações do celular

### Cobrar um título em rota (sub-aba Cobranças)
1. Toque na sub-aba **Cobranças** (só aparece para quem tem `Pode_Cobrar_Titulo_Rota`)
2. As cobranças que o escritório pendurou na sua carga já aparecem na lista, com cliente, **número do pedido**, parcela, **data da compra**, vencimento e o valor que dá para cobrar
3. Toque em **Cobrar** e escolha:
   - **Total** (tudo o que dá para cobrar — se parte já foi informada no Caixa, ela é descontada) ou **Parcial** (digite quanto recebeu — o restante continua em aberto)
   - Se a nota tem **boleto ativo**, o app avisa: confirme que o cliente não pagou por ele antes de receber
   - Forma de pagamento: **Dinheiro** (entra no seu caixa do dia, no valor a prestar), Pix, Cartão ou Outro
4. Confirme — a cobrança fica registrada como **"aguarda caixa"**. **Nada é baixado na rua**: a baixa oficial da parcela sai no Caixa Diário, quando o escritório confere e marca o box
5. **Não consegui cobrar**: toque em "😕 Não consegui cobrar" e marque quem fica responsável (**Escritório** ou **Vendedor** da carteira do cliente). É só registro — o título continua em aberto e nada entra no caixa. *(São só duas opções aqui, e é um registro à parte do bloco "Quem vai cobrar este valor?" da entrega — este é sobre uma cobrança que o escritório pendurou na carga, aquele é sobre o pagamento da entrega em si.)*
6. **Receber de um cliente** (imprevisto: o cliente paga na rua, sem a nota estar na carga): botão grande **"Receber de um cliente"** → escolha o cliente (mostra "N notas em aberto · X vencidas · total") → marque as notas (até 30; nota travada fica em cinza com o motivo) → informe **Total** ou **Outro valor** e a forma (Dinheiro, Pix, Cartão, Outro) → confirme. O valor é distribuído **da nota mais antiga para a mais nova** (a tela mostra quanto cai em cada uma e quanto sobra em aberto). Nasce um registro **por nota**, todos "aguarda caixa" e com o mesmo horário
   - **Tudo ou nada:** se alguma nota não puder mais ser cobrada, nada é registrado e a tela mostra qual
   - **Toque duplo / reenvio não duplica:** repetir o mesmo recebimento devolve "já estava registrado"
   - **Pedido pendente de entrega em qualquer carga** (a sua ou a de outro motorista) fica travado — o pagamento entra no fechamento da entrega. A nota só libera quando a entrega é finalizada (e o cliente não pagou) ou o pedido sai da carga; vale também para admin
   - **Caixa de hoje fechado/conferido:** o botão fica desligado com a explicação; peça a reabertura do caixa
   - O botão só aparece na **sua** rota (não aparece quando o escritório vê a rota de outro motorista)
7. Registro errado? Na lista "Registradas hoje", toque na seta de **desfazer** (só antes da baixa no caixa **e com o caixa do dia ainda aberto**; "não consegui cobrar" pode ser desfeito mesmo com o caixa fechado). Se o título já tem **outra cobrança aberta** (na carga ou já cobrada na rua), o app não devolve esta para a lista e explica o motivo — para não ficarem duas cobranças do mesmo título

### Ver entregas já concluídas
1. Clique na sub-aba **Já Finalizadas**
2. A lista carrega do backend com as entregas concluídas — **só as de carga** (entregas do Delivery/balcão, sem carga, não aparecem aqui; ficam no Caixa e na Auditoria)
3. Cada card mostra:
   - Status físico: ENTREGUE (verde), PARCIAL (âmbar), DEVOLVIDO 100% (vermelho) ou **AMOSTRA ENTREGUE** (laranja)
   - A **observação da entrega**, quando quem entregou escreveu alguma (linha "Na entrega: …")
   - Se houve divergência de pagamento apontada
   - Horário e data do check-in

---

## Sub-abas

### A Entregar
Lista de entregas **pendentes** do motorista logado. Mostra apenas pedidos em embarques atribuídos a este motorista que ainda não foram baixados.

Cada card mostra:
- **Informações acrescentadas** (faixa amarela, no topo, só quando houver; amostra não tem)
- Nome fantasia do cliente (em destaque)
- Endereço completo
- Número do embarque (badge cinza)
- Badge de prioridade (número âmbar, se definido)
- Botão estrela para marcar/desmarcar prioridade (amostra não tem prioridade)
- Botões **Maps** e **Fazer Check-in (Entregar)** — nas amostras, o botão é **Entregar Amostra** (laranja)

### Já Finalizadas
Lista de entregas **concluídas** pelo motorista. Carregada do backend ao clicar na aba.

Cada card mostra:
- Nome fantasia do cliente (ou o nome do estabelecimento, no caso de amostra de lead)
- Número do embarque
- Status físico da entrega (badge colorido) — amostra aparece como **AMOSTRA ENTREGUE**
- A observação escrita na entrega, quando houver ("Na entrega: …")
- Aviso de divergência de pagamento (se houver)
- Horário e data da conclusão

### Cobranças (exige `Pode_Cobrar_Titulo_Rota`)
Títulos em aberto para cobrar na rua. Mostra:
- Botão **"Receber de um cliente"** (cobrar notas na hora, sem carga; com o caixa de hoje fechado o botão fica cinza e desabilitado, com a faixa "Seu caixa de hoje já foi fechado. Peça a reabertura para registrar.")
- Cobranças **pendentes** penduradas nas cargas deste motorista (botão **Cobrar**) — só as que ainda podem ser cobradas
- **Não precisa cobrar**: cobrança da carga que deixou de valer (paga, pedido cancelado, informada no Caixa esperando o banco, apontada esperando a conferência…), com o motivo
- Avisos que **não impedem** cobrar: "Ainda não entregue" (só para pedido que ainda não entrou em nenhuma carga), entrega marcada como devolvida, parte já informada (cobra só o resto) e boleto ativo
- Não aparecem na busca: pedido cancelado/excluído, bonificação, título pago ou cancelado, saldo de até R$ 1, compra de funcionário e especial não entregue
- **Registradas hoje**: cobradas (aguardando o caixa ou já baixadas) e não-cobradas, com botão de desfazer

---

## Permissões necessárias

| Ação | Permissão necessária |
|------|----------------------|
| Ver a tela | `Pode_Executar_Entregas` |
| Dar baixa nas entregas | `Pode_Executar_Entregas` |
| Marcar prioridade | `Pode_Executar_Entregas` |
| Ver a sub-aba Cobranças e cobrar títulos em rota | `Pode_Cobrar_Titulo_Rota` |
| Ver entregas de outro motorista | Não disponível nesta tela — use a aba Rota com `Pode_Ver_Todas_Entregas` |

---

## Depende de / Interfere em

- **Embarque** — as entregas desta tela vêm dos embarques criados na aba Embarque pelo responsável logístico
- **Caixa Diário** — cada check-in com pagamento registrado alimenta o caixa do motorista naquele dia
- **Rota** — a Rota também tem as sub-abas Entregas e Entregues para o motorista; o fluxo de checkout é idêntico
- **Contas a Receber** — o pagamento registrado no checkout gera/atualiza a baixa da parcela correspondente

---

## Arquivos no código

| Caminho | Papel |
|---------|-------|
| `frontend/src/pages/Motorista/Entregas/PainelMotorista.jsx` | Tela principal com sub-abas e cards de entrega |
| `frontend/src/pages/Motorista/Entregas/CheckoutEntregaModal.jsx` | Modal de checkout em 4 etapas (status, devolução, caixa, GPS) |
| `frontend/src/pages/Motorista/Entregas/PixAsaasModal.jsx` | Modal do QR Code PIX (Asaas) com confirmação automática |
| `frontend/src/pages/Motorista/Entregas/CobrancasRotaAba.jsx` | Sub-aba Cobranças: títulos a cobrar em rota + busca livre + modal de cobrança |
| `backend/routes/cobrancasRota.js` | API da Cobrança em Rota (inserir na carga, cobrar, receber de um cliente, não-cobrada, desfazer) |
| `backend/services/tituloCobravelService.js` | Regra única "esta nota pode ser cobrada?" |
| `frontend/src/services/entregasService.js` | Chamadas de API para entregas do motorista |
| `frontend/src/services/asaasService.js` | Chamadas de API da integração Asaas (PIX) |
| `backend/services/asaasService.js` | Integração com a API do Asaas (cliente, cobrança, webhook) |

## Pergunta "Você está na porta do cliente?" (novo — 07/2026)

Ao concluir uma entrega **longe do ponto GPS cadastrado** do cliente (ou de cliente sem ponto), o app faz uma pergunta de 1 toque: *"Você está na porta do cliente agora?"*

- **Não** → nada acontece (você só registrou a entrega de outro lugar).
- **Sim** → o app pede uma **foto da fachada** do cliente (obrigatória). A confirmação vira um sinal de correção do cadastro; se o cliente não tinha ponto nenhum, o lugar já vira o primeiro ponto dele. A foto fica no cadastro para o próximo entregador reconhecer a loja.

Quem conclui a entrega no lugar certo nunca vê essa pergunta. **Entrega em outra loja ou outro endereço (12/2026) também nunca faz essa pergunta:** concluir em Joinville um pedido de cliente de Araquari **não** mexe no ponto GPS do cadastro, não vira "sinal" de correção, e o alerta "cliente sem GPS — Atualizar GPS do cliente" também não aparece no check-in dessa entrega (o app não tenta "corrigir" o cadastro com um ponto que é de outro lugar). Amostra continua sempre no endereço do cadastro, como antes. Sem internet, a confirmação fica guardada e sobe quando o sinal voltar.

## Aviso de cliente em atraso na entrega
Na etapa de pagamentos do checkout aparece uma faixa amarela "Este cliente tem R$ X em atraso... Ofereça receber agora". É só informativa, não bloqueia a entrega, e só aparece se o administrador deixar ligada a chave "Motorista vê o atraso na entrega" (Configurações › Venda a inadimplente).

## Conferência da carga pelo motorista (novo — 11/2026)
- No topo de Minhas Entregas, ao lado de **Folha**, aparece o botão **Conferir carga** para quem tem a permissão *Conferir Carga (Motorista)*. Ele abre a tela de conferência (veja o manual "Conferir Carga (Motorista)").
- Depois de conferir **por pedido**, o cartão da entrega (aqui e em Rota → Entregas) mostra **"N bolsas"** e **"Faltou: produto (motivo)"**. Só informativo: não bloqueia a entrega. Se a informação não puder ser carregada, o roteiro abre normalmente sem esse aviso.


## Nome do cliente nas entregas (novo — 12/2026)
No painel do motorista — cartão da entrega, **check-in/baixa (checkout)**, entrega de amostra, conferência da folha, receber do cliente e a sub-aba **Cobranças** — o nome em destaque é a **razão social** (igual à nota fiscal que o motorista leva na mão), com a **fantasia** logo abaixo quando existe e é diferente. Assim, se o vendedor falou "entrega no Hamburgão" e a nota está no nome da pessoa, o motorista vê os dois.
