# Kit Festa — Site de pedidos e painel da cozinha

**Rota (painel admin):** `/pedidos-online?aba=kit-festa` — aba "Kit Festa" dentro de **Pedidos Online** (menu único desde 09/2026; ver [pedidos-online.md](pedidos-online.md)). A rota antiga `/kit-festa-admin` continua funcionando e redireciona para cá.
**Site público do cliente:** `/kit-festa` (link enviado por WhatsApp/redes; não exige login do app)
**Permissão:** `admin` ou `kitFesta`. Para liberar a outros usuários: **Usuários → editar → permissões → ligar "Kit Festa"** (a exclusão de pedidos continua só para admin).

O Kit Festa é a linha de salgados de festa (caixas de 25 unidades, mínimo de 4 caixas). O cliente acessa um **link público**, monta o pedido, escolhe data/horário e finaliza pelo WhatsApp. O pedido cai numa **fila** no painel admin; ao ser **aprovado**, vira um pedido normal/especial/bonificação na aba **Pedidos**.

> **Importante:** o módulo "Delivery" (Kanban) é outra coisa — acompanha a entrega de pedidos já existentes. O "Kit Festa" é o site de pedidos + agenda da cozinha.

---

## Como o cliente faz o pedido (site público)

> **Visual novo (11/2026):** o site tem cabeçalho único com menu "Início · Congelados · Kit Festa" e o botão "Minha área — Já sou cliente" (leva ao login de Congelados). O Kit Festa mantém o botão próprio **"Entrar no Kit Festa"** (login por CPF, sessão separada). O catálogo mostra a barra **"Faltam N caixas para o mínimo de 4"** (vira "Mínimo atingido" ao completar), o selo dourado **"★ Mais pedido"** nos produtos em destaque e a seção **"Como funciona"** em 4 passos numerados. Regras de mínimo, cupom, indicação, agenda e WhatsApp não mudaram.

1. **Acesso por CPF ou CNPJ.** O cliente digita o **CPF (pessoa física) ou CNPJ (empresa)** — o sistema valida os dígitos verificadores (recusa número digitado errado) e aceita o **CNPJ alfanumérico novo** (com letras, ex.: `12.ABC.345/01DE-35`) que a Receita passa a emitir a partir de 07/2026. A busca no cadastro do app é feita pelo mesmo documento. Os estados abaixo valem para os dois:
   - **Tem cadastro no app e já tem senha** → faz login.
   - **Tem cadastro no app mas nunca acessou o site** → cria uma senha (primeiro acesso).
   - **Não tem cadastro** → faz o pedido como **visitante** (informa nome e WhatsApp). Esse pedido entra como **"Sem cadastro"** e a equipe entra em contato para finalizar o cadastro.
   - **Esqueci minha senha** → recebe um código para redefinir.
2. **Monta o pedido** no catálogo (filtros por categoria; cada caixa = 1 sabor, 25un).
3. **Carrinho:** aplica cupom; respeita o mínimo de caixas.
4. **Checkout (passo a passo — cada etapa aparece após preencher a anterior):**
   - **Como receber:** retirada (mostra o endereço da loja + link "ver no mapa") ou **entrega**.
   - **Endereço (entrega):** se o cliente tem endereço no cadastro, ele aparece e o cliente escolhe "entregar neste endereço" ou "outro endereço". Se for outro, ou se não tiver cadastro (obrigatório informar), ele digita o **CEP** → o sistema busca (ViaCEP) e preenche rua + bairro → informa **número** e complemento. **Não há seleção de bairro.** Ao informar o CEP, o sistema verifica **automaticamente pela distância (raio de cobertura)** se atendemos aquela região: mostra verde ("Entregamos na sua região"), vermelho ("Ainda não entregamos aí — escolha retirar na loja") ou amarelo (não deu para confirmar pelo CEP; a equipe confere depois). A **taxa de entrega não aparece no site: é "a combinar"** pelo WhatsApp conforme o endereço.
   - **Dia e horário:** calendário liberado pela cozinha + horário com vaga. O calendário respeita o tipo escolhido: com **Entrega** só ficam liberados os dias que têm horário de entrega (e com **Retirada**, os que têm horário de retirada); a lotação de cada dia também conta só os pedidos daquele tipo.
   - **Observações** (opcional).
5. **Confirma o WhatsApp:** o cliente confirma o número (ou informa, se não tiver) — fica registrado no pedido.
6. **Finaliza:** o pedido é salvo e aparece a tela "Pedido registrado!" com o botão **"Enviar pedido pelo WhatsApp"** (o cliente pode, opcionalmente, abrir a conversa com a loja por ali). Além disso, **assim que o pedido é finalizado, o WhatsApp da Hardt envia automaticamente uma mensagem de confirmação para o celular do cliente**, com o resumo do pedido (itens, data/horário, retirada ou entrega e total). Se o número for novo/corrigido, o pedido é marcado como **"celular alterado"** para a equipe atualizar no cadastro. O pagamento é combinado depois (pix ou na entrega).

No site o cliente logado também vê a seção **"Indique e ganhe"** com o código de indicação dele (quando o programa de indicação está ativo nas Configurações).

---

## Painel admin — sub-abas

### 1. Pedidos
Fila de pedidos vindos do site, **do mais recente para o mais antigo**, no **mesmo desenho da aba de Pedidos** (desde 14/09/2026): barra de busca em card branco (busca por **nome, razão social, nome fantasia, cidade, CPF ou CNPJ** e telefone, com botão de atualizar), a linha **"Pendentes:"** com as contagens de Aguardando / Sem cadastro (clicar filtra), **chips de status com contagem** (Todos / Aguardando / Sem cadastro / Convertidos / Recusados / Cancelados) e os pedidos **em linhas, um abaixo do outro**, dentro de um card branco. Cada linha mostra número, cliente e total; **Entrega** ou **Retirada** com data e horário, quando o pedido foi feito e "por: nome" quando o nome do site difere do cadastro; cidade; CPF/CNPJ e telefone; caixas; e os selos (status, avisos de sem cadastro / celular alterado, **→ Pedido #N**) com o botão **Detalhes**. A lista **atualiza sozinha a cada 45 segundos**. Pedidos novos ganham o selo dourado **NOVO** no início da linha. Quando o pedido gerado é **excluído no sistema**, o pedido do site vira **Cancelado** automaticamente.

> **Pedidos pelo WhatsApp (assistente "Ana"):** esta fila também recebe os pedidos que o **assistente de IA do WhatsApp** fecha com o cliente. Vêm com **"[WhatsApp IA]"** no início das observações e são tratados igual aos do site (conferir → **Aprovar** escolhendo tipo e vendedor). Diferença: nesses pedidos a **mensagem automática de confirmação NÃO é enviada** pelo nosso WhatsApp — quem confirma é a própria Ana na conversa, para o cliente não receber a mensagem duas vezes.
- Abrir um pedido mostra itens, cliente, modo, data/horário, endereço de entrega, total e observações. Nos pedidos de entrega aparece o aviso **"Taxa de entrega a combinar (conforme endereço)"** — a taxa é acertada com o cliente no WhatsApp.
- **Endereço de entrega e link da localização (12/2026):** nos pedidos de **entrega**, o box "Entrega" mostra, logo abaixo de data e horário, o **endereço de entrega** e o **link da localização**, com um **lápis** para editar (quem tem a permissão Kit Festa ou é admin). A janela tem os campos **Endereço de entrega** (obrigatório no Kit de entrega — não dá para deixar vazio) e **Link da localização** (opcional; vazio apaga só o link; precisa começar com http/https — sem o começo o sistema acrescenta `https://`; `javascript:`, espaço e `usuario:senha@` são recusados). O botão **Abrir no mapa** (aqui, no Delivery e em Pedidos) abre o link quando existe. Edita enquanto o pedido está **Aguardando, Sem cadastro, Aprovado ou Convertido** (neste último, o pedido gerado precisa estar com a **entrega pendente**, não cancelado/excluído/devolvido); **Recusado/Cancelado** e **retirada na loja** não aceitam (a tela explica). Mudar o endereço **atualiza o evento na agenda Google** da produção (a mensagem de confirmação **não** é reenviada ao cliente).
  - **Atenção:** esse endereço e esse link aparecem **só para o escritório/Delivery**. O **motorista, o mapa de entregas, a roteirização, o romaneio, a etiqueta e a nota fiscal continuam usando o endereço do CADASTRO do cliente** — quem digita aqui não está mudando a rota do motorista.
  - **Ana (WhatsApp):** quando a Ana manda dados de cadastro depois de fechar o pedido, ela **não reescreve mais o endereço que a equipe já corrigiu na tela** (o bloco `[CADASTRO]` das observações continua sendo atualizado, para a equipe ver o que ela colheu). Se o cliente pedir para mudar de verdade, a Ana grava pelo endpoint novo de endereço (que sobrescreve) e libera o endereço para novas correções dela.
- **Informações acrescentadas (12/2026):** o que a Ana avisar depois de fechar o pedido (ou o que a equipe acrescentar ao pedido já gerado, na aba Pedidos) aparece como selo **"N informações"** na linha e numa faixa amarela no detalhe, com autor e hora. Aqui é só leitura. Uso interno: não vai ao cliente, à nota, às etiquetas nem à agenda. Aceita até a entrega; pedido recusado/cancelado não aceita.
- **Pedidos "Sem cadastro"** aparecem destacados em vermelho. Antes de aprovar, é preciso **vincular** o pedido a um cliente do app (cadastre o cliente em Clientes → Novo, busque e vincule). A busca aceita **2+ letras** do nome, razão, fantasia ou CPF/CNPJ e mostra as sugestões abaixo do campo — clique na sugestão para vincular.
- **Cliente vinculado:** quando o pedido está ligado a um cadastro do app, a linha e o detalhe passam a mostrar o **nome (razão social) e o CPF/CNPJ do cadastro vinculado** (e não o nome que o cliente digitou no site). Se o nome do site for diferente, ele aparece numa linha discreta **"Pedido feito por …"**, para não se confundir com a razão social do cadastro.
- **Celular alterado:** quando o cliente informa/corrige o número no checkout, o pedido mostra o aviso **"celular alterado"** (laranja) com o novo número — atualize no cadastro do cliente no app.
- **Aprovar:** escolha o **tipo de pedido** (Normal, Especial ou Bonificação) e o **vendedor**. Ao aprovar, o pedido é **convertido** e passa a aparecer na aba **Pedidos** no fluxo normal.

- **Tipo sugerido (desde 11/2026):** ao abrir a janela de aprovação, o tipo já vem marcado conforme o histórico do cliente: o sistema olha os **últimos 3 pedidos** dele (sem bonificação e sem excluídos); se a **maioria foi Especial**, abre em **Especial**, senão em **Normal** (com menos de 3, vale a maioria do que existe; cliente sem pedido, ou sem cadastro ainda, abre em Normal). No Kit Festa não há trava de condição de pagamento para especial. É só uma sugestão: **quem aprova pode trocar o tipo** antes de confirmar. Nada muda no cadastro do cliente.
- **Recusar:** com motivo opcional.
- **Etiquetas das caixas** (botão **Etiquetas** com ícone de impressora no topo do pedido, desde 15/10/2026): imprime, na impressora de etiquetas **Zebra TLP 2844** (rolo de 40 × 25 mm, 2 colunas), **1 etiqueta por caixa** (estilo "Caseira": fonte arredondada) com o nome do sabor em uma linha, o **QR code** da página do Kit Festa (hardtsalgados.com.br/kit-festa), **Pedido #número**, as unidades e uma **frase de agradecimento manuscrita diferente em cada caixa** (8 frases que giram: "Feito com carinho pra você", "Obrigado por escolher a Hardt"…); e **a cada 4 caixas, 1 etiqueta do pedido** (estilo "Clássica", sem borda): "Feito com carinho para", nome do cliente, entrega/retirada com data e horário, e "Pedido #N · caixas X–Y de Z". **Nome na etiqueta do pedido (12/2026):** pedido **com cliente cadastrado vinculado** sai com a **razão social** (a da nota) em destaque e a **fantasia** numa linha menor embaixo (só se existir e for diferente da razão) — igual ao abrir a etiqueta pelo admin do Kit Festa ou pelo Delivery. Pedido do site **sem cadastro** sai com o **nome digitado pelo cliente** no site. Nome muito longo é reduzido e, se ainda assim não couber, termina com **"…"** (a fantasia sempre numa linha só); a razão tem prioridade sobre a fantasia. Ao clicar, abre um painel com as opções, lembradas por usuário: **frase nas caixas** (conjunto: Carinho, Clima de festa, Casa e família, ou Sem frase), **a cada quantas caixas** sai a etiqueta do pedido (padrão 4), **tirar o "C/25-HF"** do nome (padrão ligado) e **rolo de 2 colunas** (padrão ligado; desligue se o driver da impressora estiver configurado com 1 etiqueta por página). O painel mostra quantas etiquetas vão sair. O botão **Imprimir etiquetas** imprime na própria página (funciona no iPad): na janela de impressão escolha a TLP 2844, margem 0 e escala 100% (tamanho de papel do driver: 84 × 25 mm). **Imprimir na Zebra (10/2026):** o painel agora tem também o botão verde **Imprimir na Zebra**, que manda as etiquetas pela fila direto para a Zebra pequena (rolo 40 × 25) do computador da cozinha, **sem janela de impressão e sem escolher papel**; o **Imprimir pelo navegador** é o caminho antigo, igual ao de antes. O painel mostra a impressora e o estado (online / instável / PC desligado — nesse caso a etiqueta espera na fila por 15 minutos) e, depois do clique: Preparando → Na fila → Imprimindo → Saiu. Se der erro ou a fila ficar parada, há **Tentar de novo** e **Cancelar e imprimir pelo navegador** (cancela antes para não sair em dobro). A Zebra usa as **colunas do cadastro da impressora** (a caixa "Rolo de 2 colunas" vale só para o navegador). Mais de 60 etiquetas pede confirmação; mais de 240 não vai pela Zebra (use o navegador). Exige a permissão do Kit Festa (ou admin). O mesmo botão existe em cada card da tela **Delivery** (ícone de impressora), para a cozinha imprimir sem abrir o Pedidos Online.
- **Excluir** (ícone de lixeira no topo do pedido): apaga o pedido do Kit Festa de vez. **Só administradores** veem/usam (útil para apagar testes). Não apaga o Pedido normal já convertido — só o registro do Kit Festa.

### 2. Agenda
Os horários são definidos **por data** (não é mais um template que vale pra sempre). Um dia só fica disponível no site se tiver horários configurados e não estiver fechado.

**Fechamento automático (antecedência mínima)** (bloco do topo): campo em **horas** que fecha sozinho os horários perto demais do agora. Ex.: com **3 horas**, quem entrar no site às 05:30 **não** consegue pedir para as 08:00 (só a partir das 08:30) — evita pedido que a cozinha não teria tempo de atender. No site esses horários aparecem como **"encerrado"**. Use **0** para desligar. Vale para retirada e entrega.

**Configurar horários em lote** (bloco de cima):
- Escolha o **período** num único campo **Período** (aparece como `21/12/2026 → 20/01/2027`): ao clicar, abre o calendário — **clique no dia inicial e depois no dia final** (2 meses lado a lado no computador; painel na base da tela, 1 mês, no celular; use as setas para mudar de mês). Um dia só: clique duas vezes no mesmo dia. Se clicar o final antes do inicial, o sistema inverte sozinho. Ao abrir a tela o período já vem de **hoje até 30 dias depois** e **não fica salvo** entre visitas. Não há limite de dias nem bloqueio de datas passadas. Abaixo do botão aparece quantos dias (dentro dos dias da semana marcados) entram no período. Depois escolha os **dias da semana** que entram.
- Escolha o **tipo** (Retirada ou Entrega — são configurados separadamente, podem ter horários diferentes).
- Defina a **capacidade** (pedidos por horário) e selecione os **horários** na grade de **06:00 às 20:00** (de 30 em 30 min). Atalhos: Todos / Comercial / Limpar.
- **Aplicar horários ao período:** grava esses horários em todos os dias escolhidos.
- **Fechar os dias do período:** marca os dias como fechados (indisponíveis no site).

**Calendário + editor do dia** (bloco de baixo):
- O calendário mostra cada dia: bolinha verde (tem horários), cinza escuro (fechado), cinza claro (sem horários) e o nº de pedidos no canto.
- Clique num dia para **editar manualmente**: **fechar/reabrir** o dia, e ajustar os horários de **retirada** e **entrega** um a um (mudar a capacidade de um horário, adicionar ou remover horário). Use para fechar dias específicos ou ajustar conforme demandas externas.
- A capacidade pode variar por horário; no site, horários cheios aparecem como "esgotado". A legenda do calendário é **Disponível / Últimas vagas / Indisponível**: dia fechado, sem vaga ou sem horário no tipo escolhido (Retirada ou Entrega) aparece como Indisponível.

### 3. Produtos
Define quais **produtos do app** aparecem no site. Busca e filtro (Todos / No site / Fora).
- **Adicionar/tirar** um produto do site.
- **Configurar** cada produto no site: categoria do site, unidades por caixa, preço Kit Festa (pode diferir do app), descrição, tags, opções (ex: Frango/Palmito), destaque ("Mais pedidos") e ordem.
- As **imagens** vêm automaticamente da foto cadastrada no produto do app.
- **Categorias do site:** crie/edite as categorias de exibição (ex: Fritos, De forno, Doces).

### 4. Bairros (legado)
Cadastro antigo de bairros com CEP e taxa. **Não é mais usado no checkout** — a cobertura de entrega agora é por **raio de distância** (configurado em Configurações → Área de entrega) e a taxa é "a combinar". A aba é mantida apenas para consulta de pedidos antigos.

### 5. Cupons
Cupons de desconto: código, tipo (% ou R$), valor, mínimo de caixas, validade, limite de usos, só primeira compra, ativo/inativo. Abaixo da lista tem o **histórico "Quem usou os cupons"** — cliente, cupom, desconto e data de cada uso.

### 6. Indicações
Controle do programa de indicação. Cada indicação vira **1 crédito** para o indicador **quando o pedido do indicado é quitado (pago)**; o indicador usa **1 crédito por pedido** (cupom e crédito nunca juntos no mesmo pedido).
- **Resumo:** créditos gerados, disponíveis, valor a usar, valor já usado.
- **Tabela:** indicador (quem ganha) · código · indicado · valor do crédito · situação (Disponível/Usado) · data.
- O crédito é liberado **automaticamente** quando o Financeiro dá **baixa no Contas a Receber** do pedido do indicado (processo normal). Não há botão de "marcar como pago" — a quitação vem do Financeiro.

### 7. Configurações
Tudo que aparece no site, editável sem programador:
- **Dados da loja** (nome, slogan, endereço, telefone, WhatsApp) + **upload da logo** ("Trocar logo" — use PNG com fundo transparente) + **Link do mapa (Google Maps)** usado no rodapé, no checkout de retirada e na cópia do WhatsApp.
- **Regras** (pedido mínimo de caixas).
- **Página inicial (hero)** (título, subtítulo, kicker).
- **Como funciona** (4 passos).
- **Indicação e entrega:** programa ativo/inativo, **crédito do indicador** (R$ que quem indica ganha), **desconto do indicado** (valor + tipo R$/% que quem usa o código ganha na 1ª compra), aviso da tela de créditos, texto do frete e **Área de entrega (raio de cobertura):** o **raio de atendimento em km** e as **coordenadas da loja** (latitude/longitude). É o que o checkout usa para dizer ao cliente, pelo CEP, se atendemos a região dele.
- **Avaliações** de clientes exibidas no site.

> **Pagamento (quitação):** é feito pelo **Financeiro**, dando **baixa no Contas a Receber** do pedido (fluxo normal, como qualquer pedido). Quando o pedido do indicado é baixado, o sistema **libera o crédito automaticamente** para quem indicou. No checkout, o cliente usa **um** desconto por pedido: cupom **ou** código de indicação (1ª compra) **ou** 1 crédito de indicação. Na tela do cliente há um aviso (editável em Configurações) informando que os créditos entram em até ~72h após a conclusão do pedido do indicado.

---

## Botões do topo
- **Abrir site:** abre a página pública do cliente numa nova aba.
- **Copiar link do cliente:** copia o link `/kit-festa` para enviar por WhatsApp/redes.

---

## Agenda "Produção" (Google Calendar)
Quando o pedido do Kit Festa é **aprovado**, um evento aparece sozinho na agenda **Produção** do Google, no dia e hora do pedido (título com número, cliente, retirada/entrega e nº de caixas; descrição com itens, telefone e endereço). Se o pedido for **recusado, cancelado ou excluído**, o evento é apagado. O mesmo vale para **Amostras** (evento no dia da entrega; some se a amostra for cancelada ou excluída). Se o Google estiver fora do ar ou não autorizado, o pedido/amostra funciona normalmente — só não aparece na agenda (a falha fica no log). A conexão com a agenda precisa ser autorizada pelo dono (Configurações → agenda Produção).

Se o pedido gerado for **devolvido antes da entrega** (botão Devolver em Pedidos), a reserva vira **Cancelado**, o horário fica livre e o evento sai da agenda. Reverter essa devolução volta a reserva para **Convertido**.
