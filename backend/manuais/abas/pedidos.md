---
aba: Pedidos
rota: /pedidos
permissao: pedidos (view)
---

# Pedidos

## O que é

Central de consulta e gerenciamento de todos os pedidos lançados no sistema. Aqui você vê, filtra, imprime e acompanha o ciclo de vida de cada pedido — desde que foi criado até o faturamento. **Desde 23/07/2026 o faturamento é feito pelo próprio app** (numeração da venda, conta a receber, estoque e NF-e via Focus NFe).

> **Atenção:** criar um pedido novo **não começa aqui**. Começa na aba **Rota**, no card do cliente, clicando em "Novo Pedido". Esta tela é de gestão, não de criação.

---

## O que dá pra fazer aqui

- Visualizar pedidos separados por tipo (sub-abas: Pedidos | Especiais | Bonificação | Amostras | Devoluções)
- Filtrar por data de entrega, data de criação, vencimento, embarque, motorista e vendedor (o filtro de vendedor lista também os **inativos**, no fim e marcados "(inativo)"; já "Reatribuir vendedor" só oferece vendedor ativo)
- Buscar por cliente, cidade, vendedor, documento ou número do pedido
- Filtrar rapidamente por status (Aberto, Enviar, Sincronizando, Aprovado, Faturado, Erro — e, na aba Pedidos, **Convertidos**: só os que nasceram especiais)
- Ver de longe o que ainda não faturou: **pílula dourada NOVO** na linha de todo pedido ainda não faturado (some sozinha quando fatura; vale para pedidos, especiais e bonificações)
- **Acrescentar informações a um pedido até a entrega** (botão **Adicionar observação** nos detalhes), com nome e hora de quem escreveu — ver "Informações acrescentadas ao pedido"
- Identificar pedido que nasceu especial: selo âmbar **"⚡ Especial convertido · era ZZ#"** na linha (permanente, mesmo depois de faturar)
- Clicar no pedido e ver **tudo num lugar só**: recebimento parcela a parcela (pago/em aberto, forma e data), entrega (motorista, data/hora, GPS no mapa, observação) e a linha do tempo completa do pedido — sem precisar abrir Contas a Receber
- **Clicar no nome do cliente** (em qualquer card — Pedidos, Especiais, Bonificação, Amostras e Devoluções — e também no cabeçalho do modal de detalhes) abre a **ficha rápida do cliente** (mesma janela lateral da aba Rota): telefone, endereço, dias de venda/entrega, condição de pagamento, ponto GPS e observações, sem sair da tela de Pedidos. Na aba Amostras, se o destinatário for um **lead** (ainda não é cliente), abre a ficha do lead. O clique no nome não expande o card
- **Cartão do pedido na lista (layout de 12/2026, abas Pedidos, Especiais e Bonificação):** o **nome fantasia** aparece em destaque e a **razão social** logo ao lado (computador) ou embaixo (celular), sempre inteiros, sem corte. Os **avisos** (preço acima/abaixo da tabela, produto novo, voltou a comprar, 1º pedido) ficam na mesma linha do nome; se faltar espaço (janela estreita ou zoom), descem para a linha de baixo. No computador, entrega, cidade, vendedor, criação (com quem lançou) e embarque correm numa linha só; a **observação** do pedido vai para a linha de baixo (até 2 linhas, texto completo ao passar o mouse). Na Bonificação, o botão **Ações** (emitir NF-e agora, mudar para com/sem nota, imprimir DANFE) abre um menu que fica por cima do cartão e da lista, nunca cortado; toque fora ou aperte Esc para fechar. O selo vermelho de **erro de envio** mostra até 2 linhas do motivo (o texto completo aparece ao passar o mouse no computador; no celular o cartão mostra só essas 2 linhas). A sub-aba **Amostras não mudou**: continua com o cartão antigo. **No celular** o cartão mostra nome, avisos, entrega, cidade e os selos de situação; **criação, quem lançou, vendedor, embarque e observação** ficam atrás de **Mostrar mais / Mostrar menos** (cada cartão abre e fecha sozinho). Os botões têm 44px de altura: à vista ficam os principais (WhatsApp, DANFE ou o aviso de **Nota recusada/cancelada**, etc.) e os demais ficam em **⋯ Mais ações** (com o nome escrito, ex.: Devolver, Cancelar pedido, Etiqueta); toque fora para fechar. **Detalhes** fica sempre no canto direito e, em pedido aberto, **Editar** vem ao lado. Nenhuma informação ou botão foi removido — só mudou de lugar.
- **Converter pedido especial em pedido com NF** manualmente (quem aprova especial), em qualquer situação — em aberto, faturado, pago em qualquer forma ou ainda sem pagamento
- **Condição que não permite pedido comum (Configurar Tabela → "Permite Pedido Comum" desmarcado, ex.: "À vista - Funcionário"):** o pedido especial nessa condição **nunca** vira pedido com NF — nem pelo botão (o sistema recusa com aviso), nem automaticamente (PIX, entrega, banco, varredura). Cobrança e baixa continuam normais; só a conversão não acontece.
- Carregar a lista aos poucos: mostra os 50 primeiros e um botão **Carregar mais** (deixa a tela leve e rápida)
- Ver pendências de faturamento em tempo real
- Imprimir pedido individual ou vários ao mesmo tempo (seleção em lote)
- Enviar comprovante do pedido via WhatsApp para o cliente
- Aprovar ou reverter pedidos Especiais e Bonificações (quem tem permissão)
- Pílula **Asaas**: gerar/gerenciar **boleto pelo Asaas** (por parcela, com envio por WhatsApp). **Check verde ✓** = boleto emitido (cinza = pago). Só em pedido a prazo faturado; não aparece em especial, bonificação nem à vista
- Pílula **PIX Asaas** (pedidos à vista e especiais): gerar cobrança PIX / link de pagamento
- Baixar a **DANFE (PDF da NF-e)** de pedido faturado (ícone de recibo) — o app usa o XML autorizado guardado e gera o PDF na hora. Quando não há nota, a mensagem diz o motivo: *"Pedido especial não tem nota fiscal"*, *"em processamento na SEFAZ"*, *"Nota fiscal rejeitada: motivo"* ou *"Este pedido ainda não tem nota fiscal emitida"*
- **Enviar a nota por e-mail** (botão **Enviar nota por e-mail** no modal de detalhes do pedido, no computador e no celular): aparece **só quando o pedido tem NF-e emitida pelo app e já autorizada pela SEFAZ** (venda ou bonificação com nota). Não aparece em pedido especial, nota em processamento, recusada, denegada, cancelada ou pedido sem nota. Quem pode: a mesma permissão da DANFE (administrador, **Pode acessar Notas Fiscais** ou **Pode fazer devolução**); sem ela o botão não aparece. Como usar:
  - **Também na lista:** o mesmo envio está no botão **E-mail** (envelope azul-claro; no celular aparece só o ícone, com a dica "Enviar nota por e-mail") no cartão de cada pedido na lista de Pedidos, ao lado do botão DANFE — sem precisar abrir o pedido. Aparece **pela mesma regra** do botão do modal (nota do app autorizada, não especial, com a permissão da DANFE) e abre a mesma janela de envio.
  - A janela abre com o **e-mail do cadastro do cliente já preenchido**. Dá para trocar ou colocar **até 10 e-mails**, separados por vírgula, ponto e vírgula ou espaço. O que for digitado **vale só para aquele envio — não altera o cadastro do cliente**. Se o cliente não tem e-mail cadastrado, o campo vem vazio com um aviso: digite o endereço.
  - **De onde sai o e-mail (12/2026):** o normal é sair do e-mail da própria Hardt, **atendimento@hardtsalgados.com.br** (o mesmo e-mail configurado em Régua de Cobrança → Canais → E-mail), com **assunto "NF-e nº N, série S — Hardt Doces e Salgados"**, texto simples em português (número e série da nota, valor, o link para consultar a chave no portal da SEFAZ e a frase de que a **DANFE (PDF) e o XML seguem em anexo**) e **2 anexos: a DANFE em PDF gerada pelo próprio app** (a mesma que o botão da DANFE baixa, com a logo da Hardt) **e o XML da nota**. As **respostas do cliente chegam em atendimento@hardtsalgados.com.br** (o app não responde sozinho). Esse caminho usa o XML que já está guardado no servidor; se ele ainda não estiver guardado, o sistema busca na Focus, e se isso falhar o envio volta ao caminho da Focus (em nome de "Focus NFe").
  - **Se o e-mail da Hardt não puder ser usado**, o sistema usa a **Focus NFe** (o jeito de antes) e o e-mail chega em nome de **"Focus NFe <naoresponda@acras.com.br>"**, com assunto "NFe N/S emitida por Hardt Doces e Salgados (08.766.459/0001-02)", texto da Focus, os mesmos 2 anexos (XML e PDF da Focus) e **sem como responder**. Isso acontece quando: o e-mail da Hardt está desligado/incompleto na Régua; a conexão ou a senha do e-mail falharam; o servidor de e-mail recusou o remetente ou a mensagem; ou o app não conseguiu montar a DANFE/XML (ou os anexos passam de 10 MB). Só vai para a Focus quando é **certo que o e-mail da Hardt não saiu** — assim o cliente não recebe a nota em dobro.
  - **Se o e-mail da Hardt demorar ou a conexão cair no meio do envio**, o app **não** tenta a Focus (o e-mail pode ter saído) e mostra *"Não deu para confirmar o envio. Espere 1 minuto antes de tentar de novo"*: confira com o cliente antes de reenviar.
  - **Endereço recusado pelo servidor de e-mail:** *"O servidor de e-mail recusou o endereço. Confira se ele está escrito certo e tente de novo."* (corrija o endereço; nada foi enviado). Se vários endereços foram digitados e só alguns foram recusados, o envio vale para os outros e o app avisa **"Não foi para: ..."**.
  - **O que a janela mostra (12/2026):** logo abaixo do campo, uma linha discreta **"Sai de: atendimento@hardtsalgados.com.br"** quando o e-mail da Hardt está pronto para uso; quando não está, um aviso amarelo **"Vai sair pelo e-mail padrão do serviço de nota fiscal (Focus), em nome da Focus NFe."**. Depois de enviar, o aviso de sucesso diz por onde saiu (*"Saiu pelo e-mail da Hardt."* ou *"Saiu pelo serviço de nota fiscal (Focus), em nome da Focus NFe."*) — sempre como pedido de envio aceito, nunca "entregue". Se algum endereço foi recusado e outros aceitos, aparece também um aviso **"Não foi para: ..."**. Se o servidor recusar o endereço, a mensagem fica em vermelho dentro da janela e o que foi digitado permanece. No **"Último envio"** da janela aparece o caminho: *"Saiu pelo e-mail da Hardt"* ou *"Saiu pelo serviço de nota fiscal (Focus)"* (envio antigo = Focus).
  - **Como saber por onde saiu:** a linha do tempo do pedido diz *"Para: ... · enviado pelo e-mail da Hardt"* ou *"· enviado pelo serviço de nota fiscal (e-mail padrão)"* (envios feitos antes de 12/2026 aparecem como serviço de nota fiscal).
  - **O que orientar o cliente:** pode **responder** o e-mail normalmente quando saiu da Hardt (chega no atendimento@). Quando saiu pela Focus ele **não consegue responder** — avise que chega em nome da "Focus NFe". Em qualquer caso vale **olhar a caixa de spam/lixo eletrônico**; qualquer dúvida sobre a nota ou o pedido continua pelo **WhatsApp ou telefone da Hardt**. O sistema só consegue dizer que o envio foi **aceito** pelo servidor — não confirma que o e-mail chegou na caixa do cliente.
  - **Trava de 1 minuto:** mandar a mesma nota para o mesmo e-mail de novo antes de 1 minuto é bloqueado (evita e-mail em dobro por clique repetido). Para outro destinatário pode enviar na hora.
  - **Fica registrado** na linha do tempo do pedido: *"<Fulano> mandou a NF-e nº N por e-mail"*, com a data/hora e os endereços. A própria janela mostra o último envio.
  - **Nota antiga do Conta Azul** (emitida antes do app emitir as notas) **não tem o botão**: o modal mostra a dica para **baixar a DANFE e enviar pelo seu próprio e-mail**.
  - **Mensagens de erro e o que fazer:** *"Digite pelo menos um e-mail"* (campo vazio) · *"E-mail inválido: ..."* (corrija o endereço indicado; o que foi digitado fica na tela) · *"No máximo 10 e-mails por envio"* (reduza a lista) · *"Só dá para enviar nota autorizada pela SEFAZ"* (a nota ainda não foi autorizada — veja a situação da nota) · *"Nota não encontrada"* (atualize a tela) · *"Essa nota acabou de ser enviada para esse e-mail. Espere 1 minuto"* (é a trava; aguarde, e confira a linha do tempo antes de repetir) · *"Não deu para confirmar o envio. Espere 1 minuto antes de tentar de novo"* (houve falha de conexão e o e-mail pode ter saído — confira com o cliente antes de reenviar) · *"O serviço de nota fiscal não aceitou o envio agora. Tente de novo em alguns minutos"* (o e-mail da Hardt não pôde ser usado e a Focus também não aceitou; se persistir, avise o suporte) · *"O servidor de e-mail recusou o endereço..."* (corrija o endereço).
- Reatribuir pedido para outro vendedor (quem tem permissão)
- **Devolver um pedido** direto desta tela, inclusive antes de a entrega acontecer (botão **Devolver** — permissão própria; ver "Devolver pelo pedido")
- Excluir pedidos (quem tem permissão específica por tipo)
- **Cancelar pedido** (pílula âmbar **Cancelar**) — quando a venda não vai acontecer (cliente baixado na Receita, desistência) mas o registro precisa continuar no histórico
- Avançar status de amostras (Solicitada → Preparação → Liberado)

---

## Como a lista carrega (rápido e leve)

- A lista mostra **50 pedidos por vez**, do mais novo para o mais antigo. Para ver mais, clique em **Carregar mais** no fim da lista (o rodapé mostra "Mostrando X de Y").
- A **busca** e o **filtro rápido de status** (Aberto/Enviar/Faturado…) valem sobre **todos os pedidos**, não só os que já apareceram na tela — o sistema busca no servidor. As contagens ao lado de cada status também são o total real.
- Os filtros de data (**Entrega**, **Criação** e **Vencimento**) usam a pílula de período `[‹] [Este mês ▾] [›]`: clique no meio para escolher um período pronto (Hoje · Últimos 7 dias · Últimos 30 dias · Este mês · Este ano · Todo o período — e um **calendário** no mesmo menu: clique no dia inicial e depois no dia final, e o período é aplicado na hora, sem De/Até nem Aplicar) e use as setas **‹ ›** para pular o período inteiro (um dia, uma semana, um mês…). Os três começam em **Todo o período** (sem limite). A escolha fica **lembrada** para a próxima vez que abrir a tela — sempre recalculada (ex.: "Hoje" salvo ontem abre mostrando o dia de hoje). Quando um filtro está diferente do padrão, a pílula fica com **borda verde**. O botão **Limpar** zera todos os filtros (inclusive os períodos) e volta ao normal.
- A busca por texto encontra por **cliente, cidade, vendedor, documento ou número** (ex.: `123`, `ZZ#45`, `BN#7`). Não busca mais pelo valor total do pedido.

---

## Como fazer (passo a passo real)

### Criar um pedido novo
1. Vá para a aba **Rota**
2. Localize o card do cliente desejado
3. Clique em **"Novo Pedido"** no card
4. O sistema abre `/pedidos/novo?clienteId=...` (tela `NovoPedido`)
5. Escolha o **tipo** (Pedido Normal, Especial ou Bonificação)

   - **Tipo sugerido (desde 11/2026):** ao escolher o cliente, o tipo vem sugerido pelos **últimos 3 pedidos** dele (sem bonificação/excluídos): se a maioria foi **Especial**, o pedido abre marcado em Especial, senão em Normal. Se o cliente não tem nenhuma condição de pagamento que permita especial (ex.: só a prazo/boleto), a sugestão é Normal. O vendedor pode trocar o tipo livremente.
   - Escolhendo **Bonificação**, aparece a pergunta obrigatória **"Esta bonificação sai com nota fiscal?"** — *Com nota* (o escritório emite a NF-e de bonificação) ou *Sem nota* (sai só com o recibo, como sempre foi). Nada vem marcado de véspera: enquanto não responder, não dá para fechar a bonificação
   - Se o cliente não tiver **CNPJ/CPF e endereço completo** no cadastro, a opção "Com nota" fica indisponível e a tela diz exatamente o que falta preencher
6. Selecione a **condição de pagamento** e a **data de entrega**
   - Só aparecem (e só são aceitas) as condições **liberadas para o cliente** — a lista "Condições de pagamento permitidas" do cadastro do cliente (ou, se vazia, apenas a condição padrão dele). O backend também valida: escolher condição fora da lista dá erro "condição não liberada para este cliente". Para liberar outra condição, ajuste o cadastro do cliente
   - Ao **editar** um pedido cuja condição atual não está liberada (ex.: pedido vindo do Site Congelados com a condição "Site"), a tela pede para escolher uma condição liberada antes de salvar
7. Adicione os produtos e quantidades
   - **Quantidade fracionada (ex.: 0,5) em pedido ESPECIAL:** os produtos cuja categoria de estoque é **Matéria-Prima** ou **Material de Uso e Consumo** aceitam fração, independente da unidade cadastrada no produto (que veio bagunçada do Conta Azul, ex.: um produto "... KG" cadastrado como "CX"). Produtos com unidade KG/G/L/ML e os de categoria comercial que permite fração também aceitam. No pedido normal e na bonificação, a fração continua valendo só pela categoria comercial.
   - Todo produto que o cliente **já comprou antes** mostra, logo abaixo do nome, **"Última vez: Nun em dd/mm"** — a quantidade e a data da compra mais recente, sem precisar clicar para expandir (o histórico completo, com preço e nº do pedido, continua disponível ao tocar no produto)
   - No topo da lista de produtos, quando o cliente tem um **último pedido de verdade** (não bonificação, não cancelado/excluído) e o catálogo já carregou, aparece a faixa **"Repetir último pedido (#número · dd/mm · N itens)"** (enquanto o catálogo troca — ex.: acabou de escolher Pedido Especial — a faixa fica cinza, escrito "Carregando catálogo…", até não vender pelo catálogo errado)
   - **A partir de 09/2026, "Repetir" repete o PEDIDO INTEIRO anterior** (não mais "a compra mais recente de cada produto que o cliente já levou na vida" — isso trazia produto que o cliente não compra mais). Ao tocar, o sistema confere se dá para repetir exatamente como foi: mesmo tipo (normal/especial), mesma condição de pagamento (se ainda está liberada para o cliente), todo produto ainda no catálogo, estoque suficiente e — o ponto central — **o preço de hoje precisa caber no limite de desconto do vendedor** (folga de 1 centavo). Desde 07/12/2026 o item vem com o preço já reajustado pela tabela (ver "Preço do cliente quando a tabela muda")
   - **Editar e salvar mantém a promoção (11/2026):** ao editar um pedido em aberto e salvar, os itens que estão em promoção **vigente** continuam com o selo e o preço/flex de promoção (antes o salvamento da edição apagava a promoção do item). Se a promoção já venceu, o item perde o selo normalmente. A observação **"ENCAIXE DE ENTREGA"** também **não duplica mais** a cada edição.
   - **Promoção vencida e "Repetir":** Se o último pedido foi feito com preço de promoção que já venceu, o selo e a base de promoção deixam de valer. O "Repetir" traz o preço reajustado da última venda normal do cliente (ou a tabela de hoje, se não houver venda normal). O preço de promoção antigo só se mantém se houver promoção vigente e liberada no carrinho. Se o preço calculado não couber no limite de desconto, o "Repetir" recusa. Confira o preço antes de salvar. O mesmo vale para um pedido aberto (rascunho) reaberto: a base é recalculada sem a promoção e o preço do item só sobe se ficar abaixo do desconto máximo do vendedor.
   - **Sem divergência**: abre "Repetir pedido #N de dd/mm" com a lista **somente leitura** (produto, quantidade, preço unitário, subtotal) e o total. Se o carrinho já tinha itens, um aviso amarelo avisa que será **substituído**. Ao tocar em **"Repetir pedido"**, a condição de pagamento muda para a do último pedido e o carrinho é substituído pelos mesmos itens/quantidades/preços — sem checkbox, sem editar nada nessa hora (quem quiser diferente ajusta no carrinho depois, como qualquer item). O pedido **nunca é enviado sozinho**: o vendedor revisa e clica em Salvar/Enviar como em qualquer pedido
   - **Com divergência**: abre "Não é possível repetir o pedido #N" com a lista em vermelho dos motivos (produto fora do catálogo, sem estoque, condição não disponível, ou o preço de hoje fora do limite de desconto — cada linha nomeia o produto/motivo) e a instrução "Para não errar o pedido, monte-o manualmente." **Nada entra no carrinho**; só um botão "Entendi" para fechar
8. Clique em **Salvar** — o pedido é criado com status **ABERTO**

### Preço do cliente quando a tabela muda (reajuste proporcional)
> **Em vigor desde 07/12/2026.** Pedido que já foi gravado não muda de preço.

- Quando a **tabela** de um produto **sobe**, o preço do cliente sobe na mesma proporção e o **desconto dele continua**. Exemplo: tabela R$ 10,00 e o cliente pagava R$ 9,00 (10% de desconto); a tabela vai a R$ 11,00 → o cliente passa a pagar **R$ 9,90**.
- Vale no **Novo Pedido** (pedido do vendedor), no **site** e pela **Ana no WhatsApp**. O aumento de 16/09 que não tinha chegado a alguns clientes passa a valer.
- Quando a **tabela baixa**, o preço do cliente **não baixa**. Exceções: (a) o vendedor ajustou o preço no último pedido dele; (b) o cliente já tem uma compra mais recente e mais barata — vale essa, mas **nunca abaixo da tabela nova**.
- **Não servem de base** para o aumento: preço de **promoção**, **bonificação**, **pedido cancelado** e **Kit Festa**. A única situação em que contam é a da tabela que baixou: se um deles for a compra mais recente e mais barata, o preço desce até ele, nunca abaixo da tabela nova.
- No **Novo Pedido**, o item já vem com o preço calculado. Você pode mudar, dentro do **limite de desconto de sempre**. Se você digitar abaixo do limite, o app avisa **"O limite máximo de desconto foi excedido. O menor valor permitido é R$ …"**. Se o próprio preço calculado já ficar abaixo do limite, aparece **"O preço sugerido (R$ …) excede o limite de desconto atual. O valor foi ajustado para R$ …"**.
- No **"Repetir último pedido"**, o item fora de promoção já vem com o preço reajustado, não com o valor antigo do pedido.
- Não precisa fazer nada para aplicar: o preço já chega ajustado ao abrir o pedido.

### Enviar de novo não grava o pedido em dobro (desde 30/11/2026)
- **Se o sinal cair na hora de gravar um pedido novo** (ou o servidor não responder), a tela volta ao topo e aparece um aviso vermelho **no alto, logo abaixo do título**: **"Não recebemos a confirmação. Envie de novo sem alterar nada: se o pedido já chegou, não duplica."** (se você tocou em **Salvar**, o aviso diz **"Salve de novo…"**). O aviso fica até a próxima tentativa ou até fechar no **✕**, e não cobre os botões. O pedido continua preenchido na tela: espere o sinal e toque **no mesmo botão** outra vez, sem mudar nada.
- **Saiu da tela enquanto o app ainda gravava?** Se a confirmação não vier, aparece um aviso em balão onde você estiver: **"O pedido pode não ter sido enviado. Confira a lista e envie de novo sem alterar nada."** (no **Salvar**, "salvo" e "salve").
- **Se o pedido já tinha chegado**, aparece **"Esse pedido já tinha sido enviado (#número). Nada foi gravado em dobro."** (ou **"salvo"**, quando era só Salvar; especial mostra **ZZ#** e bonificação **BN#**; sem número, o aviso sai sem ele). O app abre a lista de Pedidos com o pedido destacado. Está tudo certo, não precisa lançar de novo.
- **Quando o sistema considera que é o mesmo pedido** (todas as condições juntas): foi gravado há **no máximo 10 minutos** pelo **mesmo usuário**, para o **mesmo cliente**, não está cancelado, e tem o mesmo tipo (normal, especial, bonificação com ou sem nota), vendedor, data e horário de entrega, condição de pagamento, frete, tipo de atendimento, itens (produto, quantidade e preço) e observação. **Salvar** só casa com um pedido salvo (aberto); **Enviar** só casa com um pedido já enviado ou recebido.
- **Qualquer diferença grava um pedido novo.** Atenção: **Salvar** e depois **Enviar** (um pedido novo) não são o mesmo pedido — use o mesmo botão da primeira tentativa. Se o primeiro foi cancelado, o novo é gravado normalmente.
- **Precisa mesmo de um segundo pedido igual?** Monte um novo pedido para o mesmo cliente e data: aparece o aviso laranja **"Já existe 1 pedido para esta data!"**. Ao tocar em **Salvar** ou **Enviar**, abre o resumo do pedido que já existe; marque a caixa de responsabilidade e toque em **"Confirmar e continuar"**. Com essa confirmação o segundo pedido é gravado. Se isso for logo depois de um envio sem confirmação (até 10 minutos), a primeira confirmação reconhece o envio anterior e avisa "já tinha sido enviado"; para gravar o segundo de propósito, monte o pedido mais uma vez e confirme.
- **Saiu da tela ou fechou o app depois da falha?** O app lembra da tentativa **no mesmo aparelho**, por 10 minutos contados da última vez que você tentou (uma recusa na nova tentativa, como sessão expirada, não apaga a lembrança). Volte em Novo Pedido, monte o mesmo pedido (se a tela só foi recarregada, ele volta preenchido, inclusive horário e frete; se a data guardada já passou, a data e o horário voltam em branco) e toque no mesmo botão. Se abrir o aviso "Pedido duplicado" com a linha **"Um destes pode ser o pedido que você acabou de tentar enviar."**, pode marcar a caixa e confirmar: se o primeiro envio chegou e o conteúdo é o mesmo, **não grava o segundo**. O sistema só reconhece a repetição nos **10 minutos depois que o primeiro pedido foi gravado**: passado esse tempo (mesmo que a linha ainda apareça) ou em outro aparelho, confira a lista de Pedidos antes de reenviar e **não confirme** se o pedido já estiver lá.
- **Trocar de cliente** na tela limpa o que era do cliente anterior: itens, condição de pagamento, observação, tipo de atendimento, **horário e frete**. Se o cliente anterior foi recusado pela própria tela (sem vendedor ou com vendedor inativo), confira os itens e a observação antes de gravar: o que sai com certeza são horário, frete e condição.
- O reconhecimento de repetição vale só para a **criação** do pedido. A edição de um pedido já salvo continua gravando como antes.

### Bloqueio de venda sem estoque (por usuário)
- Se o interruptor **Bloquear Venda Sem Estoque** estiver ligado nas permissões do usuário (aba Usuários → Permissões → seção Vendas), o sistema **não deixa ENVIAR** pedido pedindo mais do que o **estoque disponível** de qualquer produto — o estoque não fica negativo.
- **Salvar o pedido (ABERTO) continua permitido**: o vendedor guarda o pedido e envia quando o estoque for reposto.
- **Exceção — repetir um envio sem confirmação:** se um **Enviar** de pedido novo ficou sem resposta, a nova tentativa para o **mesmo cliente e data** não é travada pela tela (o "Fechar pedido" continua liberado e o Salvar não pisca), porque o estoque pode ter sido reservado pelo próprio primeiro envio. Quem decide é o servidor: se for repetição, avisa que já tinha sido enviado; se não for, recusa por falta de estoque com o mesmo popup. Os selos "Sem estoque p/ enviar" nos itens continuam aparecendo.
- Na tela de pedido, **cada item que passa do disponível avisa na hora** (toast + som + selo vermelho "Sem estoque p/ enviar" no card do produto e no carrinho). O botão **Salvar fica piscando** em âmbar e o botão "Fechar pedido" vira um alerta vermelho piscante — clicar nele abre o **popup de erro** do sistema (com som de erro) listando produto por produto: quantidade pedida × disponível.
- É uma **restrição** por usuário e vale **até para admin** (o interruptor é explícito). Com ele desligado (padrão), nada muda — o usuário vende mesmo com estoque zerado/negativo.
- Vale para pedido normal, especial e bonificação (tudo que reserva estoque). Produtos que **não controlam estoque** não entram na conta.
- Na **edição**, a quantidade que o próprio pedido já reservou volta ao disponível antes da comparação — reeditar um pedido sem mudar quantidades nunca é bloqueado.
- "Disponível" = estoque total menos o que os outros pedidos em aberto já reservaram (o mesmo número "Est:" que aparece na tela de pedido).

### Bloqueio de venda para cliente inadimplente
- Ao salvar um pedido **normal** (especial e bonificação não entram), o sistema olha se o cliente tem **título vencido em aberto**. A venda **a prazo só é travada** quando o atraso passou da **carência de 3 dias** e soma pelo menos **R$ 50,00**; atraso menor aparece no selo mas não trava. Saldo de até R$ 1,00 não conta.
- **Boleto apontado na entrega nunca esconde a dívida** — se venceu e não foi pago, conta como atraso. Pix/dinheiro/cartão apontado fica "em espera" e, depois de 7 dias sem confirmação, vira "a confirmar" (não trava). Detalhes na seção "Bloqueio de venda a inadimplente — regra atualizada em 10/2026", mais abaixo.
- Quem **não** tem `admin` nem **Pode_Vender_Inadimplente**: a venda **a prazo é recusada** ("Este cliente possui contas em aberto"). Venda **à vista** passa, mas o pedido sai com um carimbo na observação dizendo quem se responsabilizou e quanto o cliente deve.
- Quem **tem** a permissão vende normalmente — o carimbo de responsabilidade ("se responsabiliza pela venda") na observação continua sendo gravado.
- **O carimbo é interno — o cliente nunca vê.** Ele aparece nas telas da empresa (lista e detalhe do pedido), mas é retirado do resumo do pedido enviado por WhatsApp (confirmação, aviso do Delivery e Kit Festa), das informações complementares da NF-e, do recibo do pedido especial, do pedido impresso (folha A4 e cupom) e da etiqueta da caixa. O romaneio da carga e a agenda são internos e continuam mostrando. O resto da observação (ex.: "ENCAIXE DE ENTREGA") sai normalmente; se só havia o carimbo, o campo "Obs" nem aparece para o cliente.
- O valor considerado é o **saldo** (parcela paga pela metade conta só o que falta), e o mesmo número aparece no popup de inadimplência da tela Clientes e na ficha do cliente.
- **Não conta como atraso:** pedido **cancelado/excluído**, pagamento em dinheiro/Pix/cartão ainda dentro do prazo de espera, compra de funcionário e especial ainda não entregue.
- **Corrigido em 08/2026:** os títulos de pedidos **faturados aqui no app** estavam sendo ignorados por esse controle; agora contam. Se um vendedor for barrado indevidamente, o caminho é dar baixa no título (ou conferir o caixa) — não desligar o controle.
- **Aprovar/faturar e converter pedido ESPECIAL de cliente em atraso (desde 10/2026):** o botão "Aprovar agora/Faturar" e o "Converter em pedido c/ NF" também passam pela trava — o servidor recusa (erro `CLIENTE_EM_ATRASO`, mostrando quanto o cliente deve e há quantos dias) quando o cliente está com a venda travada e o usuário não tem `Pode_Vender_Inadimplente` nem é admin. Quem tem a permissão aprova normalmente e a observação do pedido ganha "[Nome se responsabiliza pela aprovação — cliente com R$ X em atraso]". A conta do próprio especial não conta contra ele. **Bonificação não é travada.** A conversão automática por PIX não é travada (não é decisão humana).
- A lista de Pedidos (aba paginada) traz o selo de inadimplência de cada cliente e o filtro "Só clientes em atraso" (aplicado no servidor; as contagens dos chips não mudam).

### Lembrete de pedidos salvos sem enviar (popup a cada 30 min)
- Quem tem pedido **ABERTO** (salvo e ainda não enviado) recebe um **popup com som a cada 30 minutos**, em qualquer tela do app (menos dentro da própria tela de criação de pedido), listando os pedidos e a data de entrega de cada um.
- Botões: **"Ver pedidos"** (vai para a lista) e **"Lembrar em 30 min"** (fecha e volta a avisar depois). O aviso considera os pedidos em que a pessoa é o vendedor **ou** foi quem lançou.

### Horário de entrega (opcional)
- Todo pedido tem, ao lado da data de entrega, o campo **Horário (opcional)** no formato `HH:MM` (ex.: `14:00`). Vale para qualquer pedido, inclusive os lançados pelo Atendimentos e Kit Festa lançado pelo escritório. Vazio continua valendo: o pedido segue como "dia inteiro".
- É **só informativo**: não bloqueia aprovação nem faturamento. Formato inválido (ex.: `25:99`) é recusado pelo servidor com aviso. Ao editar, deixar o campo em branco **limpa** o horário.
- Kit Festa do site convertido em pedido **já traz o horário escolhido pelo cliente**.
- O horário alimenta a **agenda Google Produção**: o evento **termina na hora da entrega** e começa antes (20 min de preparo + 1,5 min por unidade) — ver "Agenda Google". Mudar o horário atualiza o evento na hora.

### Endereço de entrega e link da localização (novo — 12/2026)
- Logo **abaixo do horário de entrega**, no **Novo pedido** (e ao editar), há dois campos opcionais: **Endereço de entrega** (texto livre, até 500 caracteres) e **Link da localização** (link do Google Maps, Waze etc.; até 500 caracteres). Serve para o dia em que a entrega é num lugar diferente do cadastro (obra, casa do dono, evento).
- **Atenção:** para o cliente **sem "outra loja para entrega"**, esse endereço e esse link aparecem **só para o escritório/Delivery**. O **motorista, o mapa de entregas, a roteirização, o romaneio, a etiqueta e a nota fiscal continuam usando o endereço do CADASTRO do cliente** — quem digita aqui não está mudando a rota do motorista. Para o cliente **com outra loja**, esses campos soltos não existem: o bloco **"Entregar em"** (seção abaixo) os substitui, e aí a escolha **vale** para o motorista e o mapa.
- **Link:** só vale `http://` ou `https://`. Se o link vier sem o começo (ex.: `maps.app.goo.gl/abc`), o sistema acrescenta `https://`. Link com espaço, `javascript:`, `data:`, `usuario:senha@` ou com mais de 500 caracteres é recusado com aviso. Deixar o campo em branco **apaga** o link.
- Ao **Enviar/Salvar**, o pedido é gravado primeiro e o endereço/link em seguida. Se só o endereço falhar, o pedido **fica salvo** e aparece o aviso "Pedido salvo, mas o endereço não foi gravado. Abra o pedido e informe de novo." Não é copiado no "repetir último pedido".
- **Onde aparece:** no detalhe do pedido e no card da lista, no bloco **"Entregar em"** (com a etiqueta "Endereço do pedido" e o aviso "Diferente do cadastro" quando for o caso). O botão **Abrir no mapa** abre o **link** quando existe (selo "link informado"); sem link, pesquisa o texto do endereço no Google Maps.
- **Quem edita depois:** no detalhe do pedido pendente, o botão **"Informar endereço/link de entrega"** (ou o lápis do bloco) abre a janela de edição, que mostra o aviso sobre o motorista. Podem: administrador, quem tem acesso ao **Delivery**, e o **vendedor/quem lançou o pedido** — este último **só até o pedido entrar numa carga** (depois só admin/Delivery; aparece "O pedido já está numa carga"). Pedido do **Kit Festa** também pode ser editado por quem tem a permissão **Kit Festa**.
- **Trava:** só edita enquanto a **entrega está pendente**. Pedido cancelado, excluído, com devolução finalizada, entregue ou em rota não aceita (a janela explica o motivo).
- No pedido que veio do **Kit Festa**, o endereço digitado aqui é o **mesmo** do pedido do Kit (aba Pedidos do Kit Festa): corrigir num lugar corrige no outro, e o texto **não pode ficar vazio** (só o link pode ser apagado).
- A **Ana (WhatsApp)** também grava esses dois campos quando o cliente informa o endereço/link na conversa; fica registrado "Ana (WhatsApp)" como autor e a equipe vê o resultado aqui.

### Local de entrega: cliente com "outra loja" (novo — 12/2026)

**Para que serve:** cliente que compra com o CNPJ de uma cidade e às vezes recebe em outra (ex.: cadastro em Araquari, entrega em Joinville). A outra loja é cadastrada na ficha do cliente (ver manual de Clientes → "Outra loja para entrega"). **Cliente sem outra loja: nada muda, nada é perguntado.**

**No Novo Pedido (e ao editar):** quando o cliente tem outra loja, no lugar dos campos soltos "Endereço de entrega"/"Link da localização" aparece o bloco **"Entregar em"**, com **três opções e nenhuma marcada** (você precisa escolher):
- **Outra loja (Joinville)** — mostra o endereço da loja;
- **Endereço do cadastro (Araquari)** — mostra o endereço do cadastro;
- **Outro endereço** — vale só para este pedido: endereço de entrega + **Cidade (obrigatória)** + link da localização (opcional). Se o mapa não achar o lugar, a entrega aparece como "sem localização" (o app **nunca** usa o ponto do cadastro no lugar).
- Ao escolher "Outra loja" ou "Outro endereço", aparece a **faixa laranja `OUTRA LOJA: JOINVILLE`** (ou `OUTRO ENDEREÇO: …`). Só em **"Outra loja"** aparece também a frase "A nota fiscal sai com Araquari" (a cidade do cadastro); em **"Outro endereço"** aparece o aviso de localização: "Se o mapa não achar o lugar, a entrega aparece como \"sem localização\". O app nunca usa o ponto do cadastro no lugar."
- **Pedido novo:** sem escolher, o **Salvar/Enviar é bloqueado** com o aviso **"Escolha onde entregar para salvar o pedido."** (o bloco fica em vermelho e a tela rola até ele). Se algo já estava digitado nos campos soltos, ele é guardado em "Outro endereço" **sem marcar nada por você**.
- **Edição:** o bloco abre mostrando o que está salvo. Pedido que já existia antes da loja ser cadastrada abre com "Cadastro" marcado.
- O pedido é gravado **primeiro** e o local **em seguida**. Se só o local falhar, o pedido **continua salvo**: pedido novo fica com **"Falta escolher o local"** (abra-o em Pedidos e escolha); na edição vale o local anterior. Falhou até para carregar a loja? O pedido salva normalmente e o app avisa para conferir o local depois.
- Pedido de **retirada** (Kit Festa) não tem local de entrega.

**Na lista e no detalhe do pedido** (também no Delivery e na carga):
- **Faixa laranja fixa `OUTRA LOJA: JOINVILLE`** / **`OUTRO ENDEREÇO`** no bloco "Entregar em", com o endereço de lá, o botão **Abrir no mapa** (abre fora do app: link informado > endereço digitado > ponto) e o botão **Alterar local**.
- **Faixa vermelha "Falta escolher o local"** com o botão **Escolher local** — é o pedido de cliente com outra loja que chegou **sem escolha** (pedido do site ou da Ana, ou pedido cujo local não chegou a ser gravado). **Esse pedido não entra em carga** e, no Delivery, não sai da etapa "Pedido", até alguém escolher.
- No **detalhe**, cliente com outra loja e **Cadastro já escolhido** mostra um botão discreto **Alterar local** — para corrigir uma escolha feita por engano.
- A lista passa a mostrar **a cidade e o bairro da entrega** (ex.: "JOINVILLE - AMÉRICA"), e a **busca** da lista acha o pedido tanto pela cidade da entrega quanto pela do cadastro. O **Relatório de Vendas** continua pela cidade do cadastro (venda é do cliente, não do local).
- Pedido que **já estava aberto** quando a loja foi cadastrada **continua no endereço do cadastro** e **não fica travado** (se precisar mudar, use "Alterar local").

**A janela "Local de entrega"** (botões Escolher local / Alterar local): mostra as mesmas três opções; o **Salvar** só acende depois de escolher algo diferente do que já estava; embaixo aparece **"Última alteração: Nome da pessoa, 09/12 14:32"**. Se a pessoa não pode mexer ou o pedido não pode mais mudar, a janela abre só para leitura e explica o motivo ("O pedido já está numa carga…", entregue, cancelado etc.). Cada troca fica registrada (quem, quando, antes e depois).
- **Quem pode escolher/alterar:** administrador, quem tem acesso ao **Delivery**, quem tem **Acessar Embarque** (a expedição monta a carga e precisa escolher) e o **vendedor/quem lançou o pedido — este só até o pedido entrar numa carga**.
- **Só enquanto a entrega está pendente.** Pedido já em carga: só administrador/Delivery/Embarque. Se a escolha for **apagar** um endereço/link digitado antes no pedido, é preciso ter também a permissão de editar esse endereço (a janela avisa 403 se não tiver).
- Trocar o local de um pedido que **já está numa carga** sobe a versão da carga e registra **"Local de entrega mudou"** no histórico (aparece o aviso de reimprimir o romaneio), atualiza o evento da agenda Google e marca como desatualizada a rota já organizada do motorista.

**O que continua no CADASTRO:** a nota fiscal (NF-e/DANFE) e a cobrança (boleto/Pix) saem com o endereço do cadastro, e o Relatório de Vendas segue pela cidade do cadastro. A frase "A nota fiscal sai com Araquari" (só na opção "Outra loja") existe para o vendedor não se confundir.

**Impressos:** a **etiqueta do pedido** sai com o endereço e a cidade do local (`JOINVILLE · OUTRA LOJA · bairro`); pedido ainda "Falta escolher" sai com o endereço do cadastro e a linha **"*** ENDEREÇO A CONFIRMAR ***"** (a janela da etiqueta avisa em vermelho). A **folha impressa do pedido** (A4 e térmica) continua com o endereço do cadastro e **ganha uma linha acrescentada** `ENTREGAR EM: OUTRA LOJA — Rua X, 450 — Bairro (Joinville)` quando a entrega não é no cadastro.

### Informações acrescentadas ao pedido, até a entrega (novo — 12/2026)
Serve para o que o cliente avisa **depois** que o pedido já foi lançado ("deixar na portaria", "falar com a Maria", "levar máquina de cartão").

**Como acrescentar:** abra os **Detalhes** do pedido na aba Pedidos → bloco **Informações acrescentadas** (logo abaixo das Observações) → **Adicionar observação** → escreva (até **500 caracteres**) → **Salvar**. A tecla Esc cancela. Se der erro, o texto continua na tela para tentar de novo (repetir o Salvar do mesmo texto não grava em dobro).

- **Pedido ainda ABERTO (ou com ERRO):** também aceita. Abra os **detalhes** do pedido para acrescentar, inclusive a primeira informação (o botão **Editar** do cartão continua levando à tela de edição).
- Cada informação é um **registro novo**: fica com o **nome de quem escreveu e a data/hora**, e **não dá para editar nem apagar**. Para corrigir, acrescente outra. Limite de **30 por pedido**.
- **Uso interno:** não sai na **nota fiscal**, no recibo, na impressão do pedido, na etiqueta, na mensagem de WhatsApp, na agenda Google nem no site do cliente. O campo **Observações** do pedido (o que sai na nota) continua separado e não é alterado.
- **Até quando:** vale **até a entrega**. Pedido **entregue** (inclusive parcial, ou marcado "Entregue" no quadro Delivery), **devolvido**, **cancelado** ou excluído não aceita mais — o bloco fica só para leitura e diz o motivo. Se a entrega for **estornada/desfeita**, volta a aceitar — **menos** quando o cartão do pedido no **Delivery** continua na coluna **Entregue**: aí só libera depois de voltar o cartão de etapa (acontece, por exemplo, no estorno de pedido em carga cujo cartão foi movido à mão, ou ao desfazer um "Lançar no caixa"; voltar um cartão "fora do caixa" é só para administrador ou quem pode editar o Caixa). Se o pedido foi entregue enquanto você digitava, o Salvar recusa com o motivo e o seu texto não se perde.
- **Quem pode acrescentar:** administrador ou quem tem **Pedidos → Criar/Editar**. Quem não tem "ver todos os pedidos" só acrescenta nos **próprios** (é o vendedor do pedido ou quem lançou). Os demais só leem.
- **Ana (WhatsApp):** quando o cliente informa algo na conversa, a Ana pode acrescentar ao pedido; aparece com o selo **Ana**. Nada é enviado ao cliente por causa disso, e **não há aviso (push/WhatsApp) para a equipe** — o sinal é o selo nas telas. A Ana **não enxerga** o que a equipe escreveu.
- **Onde aparece:** no cartão da lista (selo "N informações" com a última; tocar abre o pedido), nos Detalhes, na linha do tempo **"O que aconteceu com este pedido"**, na consulta de pedido do Painel de Atendimentos (só leitura), no roteiro do motorista, no Delivery, na carga e no romaneio, e na fila do **Pedidos Online**. O que foi acrescentado na fila do site/Kit Festa **continua aparecendo no pedido** depois de aprovado.
- **Atenção:** informação que chega **depois** de a carga ser separada ou o romaneio impresso só aparece na tela (a folha já impressa não muda sozinha, e a versão da carga não sobe por causa disso).
- **Amostras** não têm esse bloco.

### Data de entrega nunca no passado
- Ao criar pedido, a **data de entrega não pode ser anterior a hoje** (vale para todos, inclusive admin). O campo de data já impede escolher datas passadas e o servidor valida de novo.
- Rascunho antigo com data já passada abre **sem data** — o vendedor escolhe de novo.
- Na **edição**, manter a data que o pedido já tinha é permitido (pedidos antigos têm datas antigas); só não dá para **mudar** para uma data passada.

### Faturar pedido
- Pedidos com status **ABERTO** precisam ser marcados como **ENVIAR** (fluxo igual ao de sempre)
- O worker fatura sozinho em até ~1 minuto: gera o **número da venda no próprio app** (continua a sequência), muda o status para **RECEBIDO** e baixa o estoque
- A NF-e é emitida pelo app na aba **Notas Fiscais**

### Cancelar um pedido (a venda não vai acontecer)
Use quando o pedido **não vai virar venda** — cliente com CNPJ baixado na Receita (a NF-e é rejeitada e nunca vai passar), desistência, pedido lançado errado que já ganhou número — mas você quer o registro no histórico em vez de apagar tudo.

1. Na lista de **Pedidos**, clique na pílula âmbar **Cancelar** (ou abra os **Detalhes** do pedido e use **Cancelar pedido**). Também dá para cancelar direto da aba **Notas Fiscais**, ao lado do botão de emitir.
2. Escreva o **motivo** (fica gravado no pedido e no log de auditoria).
3. Pronto. O pedido continua na lista com a tarja vermelha **CANCELADO**.

O que o cancelamento faz:
- **Sai da fila de faturamento** — para de aparecer no aviso de pedidos a faturar e na fila da aba Notas Fiscais
- **Trava a NF-e**: qualquer tentativa de emitir a nota desse pedido passa a ser recusada
- **Devolve o estoque** que o pedido tinha baixado
- **Cancela a conta a receber** e as parcelas em aberto
- **Cancela cobranças PIX/boleto do Asaas** que ainda estavam em aberto (para o cliente não pagar um pedido cancelado)
- **Congela o pedido**: depois de cancelado ele **não pode ser editado, aprovado (especial ou bonificação) nem convertido** (especial para pedido com nota), **não baixa estoque** e **não gera boleto nem PIX** novo; se a venda voltar, faça um pedido novo

Quando **não** é possível cancelar (o app avisa e explica):
- A **NF-e já foi emitida** (autorizada ou em processamento na SEFAZ) → o caminho é cancelar a nota na SEFAZ ou registrar uma **devolução**
- A conta a receber está **quitada** ou há **parcela paga** / cobrança Asaas paga → estorne a baixa antes
- O pedido está numa **carga/embarque** ou já foi **entregue** → tire da carga, ou registre uma devolução
- O pedido **tem devolução registrada** → o estoque e a cobrança já foram acertados por ela; se foi engano, reverta a devolução antes (vale também para **Excluir** e para **Reverter** especial/bonificação)

> Cancelar **não apaga** o pedido: o número da venda continua reservado e o histórico fica. Para apagar de vez, use **Excluir** (só funciona em pedido sem NF-e emitida, fora de carga e não entregue).

### Entrega do Delivery no Caixa (nos Detalhes do pedido, 12/2026)
Pedido que está no quadro Delivery como **Entregue** mas ficou **fora do caixa** ganha o botão **Lançar no caixa** nos Detalhes (administrador ou `Pode_Editar_Caixa`) — escolhe quem recebeu e como o cliente pagou; entra no caixa de hoje dessa pessoa. Pedido já lançado mostra em qual caixa está e, para quem marcou ou pode editar o Caixa, **Desfazer entrega**. Detalhes no manual do Delivery. Pedido entregue assim não pode ser cancelado, excluído, ter a aprovação revertida nem entrar em carga sem antes desfazer a entrega.

### Devolver pelo pedido (botão Devolver)
Para o escritório/gerência registrar a devolução sem passar pela conferência do Caixa. O botão **Devolver** aparece no cartão do pedido e nos **Detalhes** para quem tem as **duas** permissões: `Pode_Fazer_Devolucao` e **Devolver pela Tela de Pedidos** (`Pode_Devolver_Pelo_Pedido`, nasce desligada), ou `admin`. Quem enxerga só os próprios pedidos (sem "ver todos") só devolve os próprios.

**Quando dá para devolver:** pedido **faturado** (ou especial/bonificação aprovados), sem devolução anterior.
- **Ainda não entregue** (e fora de carga): **só o pedido inteiro** — as quantidades vêm travadas.
- **Já entregue** (pelo motorista, ou marcado "Entregue" no Delivery): dá para devolver **só uma parte** ou tudo.

**Quando não dá** (nos Detalhes o botão fica apagado e o motivo aparece):
- Pedido **cancelado**, excluído, ainda não faturado ou que **já tem devolução**.
- Pedido **numa carga com a entrega ainda não registrada** (pode estar na rua) — aguarde a entrega ou tire da carga.
- **Dinheiro/Pix/cartão recebido na entrega ainda sem baixa no Caixa** — faça a baixa no Caixa primeiro.
- **Cobrança de rota já registrada como cobrada na rua e ainda sem baixa** (de qualquer parcela do pedido) — o app mostra o valor, quem recebeu e o dia: **dê a baixa da cobrança no Caixa antes de devolver** (cartão "Cobranças da Rota" do caixa de quem cobrou). Vale também para a devolução feita pela conferência do Caixa. Cobrança que só está **na lista para cobrar** (ninguém recebeu) **não** trava. Se a cobrança foi em Pix/cartão, depois da baixa a tela de Pedidos ainda espera a Conciliação Bancária (item abaixo).
- **Boleto/PIX do Asaas já pago e com a baixa ainda por entrar** — aguarde alguns minutos (o app tenta a baixa sozinho de tempos em tempos) e tente de novo; se continuar, avise o administrador. Vale também para a devolução feita pela conferência do Caixa. **Não** trava quando a parcela já está paga ou cancelada, nem quando a cobrança foi cancelada ou estornada. O QR PIX da entrega não entra nesta regra.
- Pagamento em **Pix/cartão aguardando a Conciliação Bancária** — concilie primeiro.
- **NF-e de venda (ou da bonificação) em processamento na SEFAZ** — aguarde o retorno e tente de novo.

**O que acontece ao registrar:**
- O **estoque volta** (uma vez só; dois cliques não duplicam).
- O **título** é ajustado: devolução total tira o pedido da cobrança; parcial reduz as parcelas em aberto. Se o cliente **já tinha pago** mais do que passa a dever (inclusive PIX pago pelo QR e ainda não lançado), a devolução registra o aviso **"CRÉDITO A DEVOLVER AO CLIENTE"** — o acerto é manual. O crédito sai **só de dinheiro realmente recebido** (desconto não vira crédito).
- **Baixa do Caixa feita antes de registrar a devolução:** o que a baixa já lançou como desconto de devolução **não é abatido de novo nem vira crédito**. A observação da devolução informa esse valor.
- **Pix/cartão ainda a conciliar** acima do que o cliente passa a dever: a tela avisa que, quando o banco confirmar, a diferença será crédito a devolver.
- **O mesmo produto em duas linhas** do pedido: cada linha é devolvida com o próprio preço e a própria quantidade.
- **Avisos depois de registrar:** se o Asaas não cancelar um boleto/PIX, a tela manda **cancelar manualmente**; se algum for cancelado, avisa **"Sobram R$ X a cobrar: gere um novo boleto/PIX"** com todo o saldo em aberto do pedido que ficou **sem boleto/PIX ativo** (inclusive o de parcela que nunca teve boleto). Parcela cujo boleto/PIX continua ativo — mesmo por falha no cancelamento — não entra nessa soma.
- **Boleto/PIX em aberto** no Asaas são cancelados (inclusive o QR da entrega).
- **Nota fiscal:** pedido com NF de venda emite a **NF-e de devolução no mesmo clique** (bonificação só com NF autorizada). **Especial nunca emite.** Pedido sem NF de venda: a devolução é registrada sem nota (a janela avisa antes). Se a nota falhar, a devolução continua registrada e dá para emitir na aba Devoluções.
- A **taxa de entrega** não faz parte da devolução.
- **Selo no pedido:** depois de devolvido, o cartão da lista e o topo dos **Detalhes** mostram o selo **DEVOLVIDO** (vermelho, pedido inteiro) ou **DEVOLVIDO PARCIAL** (âmbar, só parte dos itens). Por um instante (ou se a tela não conseguiu carregar o detalhe da devolução) pode aparecer **COM DEVOLUÇÃO** (âmbar): o pedido tem devolução, mas a tela ainda não sabe se foi inteira ou parcial — atualizar a lista resolve. Devolução revertida tira o selo. Vale para qualquer devolução registrada (pelo pedido ou pela conferência do Caixa).
- **Kit Festa devolvido antes da entrega:** a reserva é **cancelada** e o horário fica livre (não gera crédito de indicação).
- No **Caixa** nada muda: o valor a prestar do motorista continua igual e não aparece falta de mercadoria.
- **Flex:** pedido com devolução **total** ativa (já entregue ou não) deixa de contar no orçamento de flex do vendedor; devolução parcial continua contando como antes. Revertida a devolução, volta a contar.
- Pedido devolvido antes da entrega continua com a entrega "pendente", mas **não** entra em carga e não pode ser cancelado, excluído, revertido, convertido nem faturado em nota (se devolvido por inteiro). Devolvido por inteiro, ele também **sai da fila "Sem nota"** (Notas Fiscais e Central de Pendências) e **não gera boleto nem PIX** novo.
- O **motivo** é obrigatório (só espaços não vale).

**Reverter** uma devolução (aba Devoluções, permissão própria) volta o estoque, o título e a reserva do Kit Festa, mas **não recria o boleto/PIX cancelado** — gere de novo se precisar cobrar. O **motivo** da reversão não pode ficar em branco (só espaços não vale).

### Acompanhar pedidos pendentes
- O painel no topo da lista mostra alertas coloridos: quantos pedidos estão em **Enviar**, **Aprovados** e **Erro**
- Clique no alerta para ir direto àquele grupo
- Pedido **cancelado** não conta como pendência aqui

### Imprimir em lote (DANFEs + boletos / recibos)
1. Marque os pedidos pelos checkboxes (ou clique **"Selecionar faturados"**) → clique **Imprimir N**
   - "Selecionar faturados" e a impressão em lote deixam de fora pedido com **nota recusada ou cancelada** (sem DANFE), com aviso. O chip vermelho **"N com nota recusada/cancelada"** mostra só esses pedidos (conta apenas os já carregados na lista); com ele ligado, a seleção é limpa e "Selecionar faturados" some.
2. Na janela, escolha: **2 vias de cada documento** (uma p/ assinatura, outra p/ cliente) e **boleto logo após as vias** (sai na sequência, pronto p/ grampear)
3. **Imprime os boletos do Asaas** — ao clicar em Imprimir, o app baixa o PDF do boleto de cada pedido e inclui na sequência. Condição com 2 parcelas = 2 boletos, na ordem
4. **Boleto já quitado NÃO é impresso** (não faz sentido). Se precisar imprimir um boleto pago (p/ o cliente conferir), faça pelo **Contas a Receber**
5. Avisos automáticos: pedidos **a prazo sem boleto** aparecem em destaque com o botão **"Gerar boletos agora"** (gera no Asaas); pedidos **sem NF-e emitida** são pulados (emita a nota na aba Notas Fiscais primeiro); pedidos **à vista** saem sem boleto (não há o que cobrar). **DANFE no layout novo (12/2026):** as notas emitidas pelo app saem com o PDF oficial da Focus (layout da NT 2026.010); nota cancelada sai com a marca "Cancelada". Se a Focus estiver fora do ar, a nota sai no layout antigo e o aviso **"N nota(s) saíram no layout antigo do DANFE… reimprima depois"** aparece — reimprima essas notas mais tarde
6. Pedido **ESPECIAL (ZZ#)** e **BONIFICAÇÃO (BN#)** saem no **recibo de conferência** (modelo sem a marca da Hardt, com itens, total e linha de assinatura) — eles só imprimem pelo lote. Bonificação também é selecionável pelo checkbox quando faturada. O recibo traz o quadro **"Dados do cliente · Local de entrega"** (estilo do quadro de destinatário da nota fiscal): nome (mostra razão social e nome fantasia, quando o cadastro tem), CNPJ/CPF, fone, endereço completo (rua, número, complemento, bairro, CEP, município, UF) e a data de entrega — o entregador sabe aonde ir; campo sem cadastro sai como "—". No **canto direito da faixa verde** do recibo há uma **etiqueta branca com código de barras** do número do documento (`ZZ4821` / `BN233`) e, embaixo, o número legível (`ZZ#4821`) — dá para **bipar o recibo** com o leitor em vez de digitar o número. No recibo da **bonificação** há ainda uma faixa dizendo **"COM NOTA FISCAL (NF-e nº …)"** ou **"SEM NOTA FISCAL"** — quem recebe a mercadoria vê no papel se vem DANFE junto
7. **AMOSTRAS (AM#)**: na aba Amostras também há checkboxes (e o "Selecionar todas") — saem no **recibo de conferência sem valores** (produto e quantidade + faixa "AMOSTRA — SEM VALOR COMERCIAL"), com o mesmo quadro de dados do cliente/local de entrega (amostra de **lead** sai só com o nome do estabelecimento; o resto "—"); amostra não passa pela conferência de boletos. O recibo da amostra também traz a etiqueta com **código de barras** no cabeçalho (`AM17`, legível como `AM#17`)
8. Sai **um único PDF** com as folhas na ordem certa; as opções ficam lembradas para a próxima
- O botão de imprimir o pedido individual foi **removido** — a DANFE substitui; para mandar um pedido a alguém, use um print da tela

### Gerar PIX de um pedido (cobrança à vista / link de pagamento)
1. Na pílula **PIX** do pedido (aparece em pedidos à vista e especiais), escolha o valor e a **validade** (hoje / amanhã / 3 dias / 7 dias — o QR e o link valem até o fim do dia escolhido)
2. Mostre o QR, **copie o código PIX** ou **envie o link por WhatsApp** ao cliente
3. Quando pagar: **baixa automática** na parcela do app (conta financeira ASAAS); check verde ✓ aparece na pílula
4. **Pedido ESPECIAL + PIX = conversão**: antes de gerar aparece um aviso vermelho destacado — ao receber qualquer valor via PIX (parcial ou total), o pedido especial é **convertido automaticamente em pedido normal**: ganha número novo na sequência e a **NF-e deve ser emitida** pelo faturamento (aba Notas Fiscais do app)
   - **Pix comum também converte (10/2026):** pedido especial finalizado na entrega com forma **Pix** (sem QR Asaas), ou cujo crédito é confirmado no extrato do banco na **Conciliação Bancária** (qualquer crédito conciliado a baixa de especial), também vira pedido normal sozinho (número novo, fila de NF-e). **A NF-e não é emitida automaticamente** — confira o Pix no extrato e emita em Notas Fiscais. Pedido cancelado, excluído ou devolvido nunca converte. Pix misto (parte em Pix) converte o pedido inteiro. A **edição administrativa da entrega** (Auditoria de Entregas) que troque ou acrescente uma linha Pix num especial também converte. Entrega parcial com devolução já registrada converte normalmente. Se já havia devolução de especial registrada antes (sem NF), o sistema avisa para conferir com a contabilidade.
   - **Um QR por pedido (11/2026):** cada pedido tem no máximo **um QR PIX vivo**. Ao reabrir a pílula PIX, aparece o **mesmo QR** (não cria outro). **Fechar a janela NÃO cancela o QR.** Se pedir um valor diferente do QR aberto, o sistema avisa e oferece **"Cancelar o atual e gerar novo"** (só para quem tem a permissão de cancelar). O QR segue valendo no banco do cliente até alguém **cancelar de propósito** pelo botão **"Cancelar este QR"** — exige a permissão **Pode_Cancelar_QR_Pix** (liberável por usuário em Usuários → Permissões; já liberada para admin, Leticia Piske e o usuário Atendimento). O cancelamento fica registrado (quem, quando e o motivo).
   - **No popup do pedido (histórico):** todas as cobranças PIX/boleto aparecem — inclusive as canceladas, com **quem cancelou, quando e o motivo** (manual, valor alterado, pedido quitado/cancelado/excluído, devolução, cancelado no Asaas). Se o QR ainda está vivo, dá para reabri-lo dali.
   - **Aviso de divergência (só financeiro e admin):** se o Caixa baixou o pedido como **PIX comum** (rota ou Baixa CA), nenhum QR do Asaas foi pago e **não há lançamento no extrato bancário** do valor, o popup mostra um aviso amarelo pedindo para conferir se o PIX realmente entrou. Quem não é do financeiro não vê o aviso. É só um alerta — não bloqueia nada.
5. Quem fatura recebe um **popup a cada 5 minutos** ("Pedido convertido — emitir NF-e") até dar ciência; quem recebe esse aviso é escolhido na aba **Usuários** (ícone de setas circulares laranja)

### Aprovar Pedido Especial ou Bonificação
1. Vá para a sub-aba **Especiais** ou **Bonificação**
2. Localize o pedido com status **ABERTO**
3. Clique em **Aprovar** (botão verde) — exige permissão `Pode_Aprovar_Especial` ou `Pode_Aprovar_Bonificacao`
4. O status muda para RECEBIDO e o pedido é faturado
5. **A aprovação dá baixa no estoque automaticamente** (desde jul/2026) — os itens saem do estoque do sistema no momento da aprovação, igual acontece com pedidos normais no faturamento. Se a aprovação for **revertida**, os itens voltam ao estoque sozinhos. A baixa tem trava contra duplicidade: aprovar/faturar duas vezes o mesmo pedido não desconta em dobro.

### Converter pedido especial em pedido com NF (manual)
1. Vá para a sub-aba **Especiais** e clique no pedido para abrir os detalhes
2. Clique em **Converter em pedido c/ NF** (botão verde com raio ⚡) — aparece tanto no especial **em aberto** quanto no **já faturado**; exige `Pode_Aprovar_Especial` ou `admin`
3. Confirme o aviso: o pedido ganha **número novo na sequência oficial**, sai da aba Especiais e entra na aba **Pedidos**, indo para a fila de faturamento/emissão da NF-e
4. **Nada duplica e nada se perde**: é o MESMO registro que muda de aba — entrega, carga, devoluções e tudo que já foi recebido (dinheiro, PIX, boleto) continuam no pedido, visíveis nos detalhes
5. Serve para o caso do cliente que **exige a NF** de um pedido especial, pago em qualquer forma. **Não dá para desfazer**
6. Após converter, o pedido leva o selo âmbar **"⚡ Especial convertido · era ZZ#"** e o mesmo popup do faturamento ("Pedido convertido — emitir NF-e") avisa quem emite a nota
- A conversão **automática** vale para **PIX Asaas** e, desde 10/2026, também para **Pix comum** informado na entrega ou crédito confirmado no extrato do banco na Conciliação Bancária (ver seção do PIX acima). A NF-e nunca sai sozinha

### Detalhes do pedido (clicar no pedido) — tudo num lugar só
Ao clicar em qualquer pedido, além dos itens e valores, o app mostra (desde jul/2026):
- **Recebimento**: cada parcela com status (Pago / Parcial / Em aberto / Vencido / Cancelado), valor, vencimento e — se paga — valor recebido, forma e data. No rodapé, o total recebido até agora. É a mesma informação do Contas a Receber, sem sair do pedido
- **Entrega**: status (Entregue / Parcial / Devolvido), data e hora, número da carga (embarque) e motorista, link **"Ver GPS da entrega no mapa"** (abre o ponto exato no Google Maps) e a observação do motorista
- **Informações acrescentadas**: o que foi avisado depois do lançamento (equipe e Ana), com o botão **Adicionar observação** enquanto o pedido não foi entregue — ver "Informações acrescentadas ao pedido"
- **O que aconteceu com este pedido**: linha do tempo completa (inclui cada informação acrescentada, com autor e hora) — criação (e por quem), faturamento, saída na carga, entrega, pagamentos (PIX/boleto/parcelas), conversão de especial (bolinhas douradas), devoluções e NF-e emitidas. **Desde 12/2026 a parte FINANCEIRA e FISCAL** (boleto/Pix gerado, cobrança na rota, baixas, desconto, estorno, boleto cancelado, parcela quitada e a situação da nota fiscal) **vem de um histórico único do servidor** — ver "Histórico financeiro do pedido" logo abaixo
- **Nota fiscal recusada (12/2026)**: se a SEFAZ recusou a NF-e e não há nota autorizada, o topo do bloco mostra uma **faixa vermelha** ("Nota fiscal recusada pela SEFAZ — a nota NÃO foi emitida") com o motivo; o resumo ganha o selo vermelho "Nota recusada" (verde "Nota nº X autorizada" quando autorizada, âmbar em processamento) e a linha do tempo traz a recusa em vermelho. Na lista, o pedido que consta faturado mas com nota recusada mostra "FATURADO · NOTA RECUSADA" e o botão vira "Nota recusada" (em vez de DANFE): não existe DANFE sem nota autorizada; tocar mostra o motivo. DANFE e XML de nota autorizada aparecem como botões na própria linha da nota.
- Se o pedido nasceu especial, uma **faixa âmbar** no topo mostra o ZZ# de origem, quando foi convertido e quanto já tinha sido recebido
- **Entregar em (pedido comum com endereço digitado, 12/2026):** quando alguém informou **Endereço de entrega** e/ou **Link da localização** no pedido, o detalhe também mostra o bloco "Entregar em" com esse endereço, o botão **Abrir no mapa** (abre o link, se houver) e o botão para editar. Pedido sem nada digitado continua sem esse bloco. Ver "Endereço de entrega e link da localização".
- **Entregar em (cliente com outra loja, 12/2026):** o bloco mostra a **faixa laranja** `OUTRA LOJA: <CIDADE>` / `OUTRO ENDEREÇO` com o endereço do local, ou a **faixa vermelha "Falta escolher o local"** com **Escolher local**; os botões **Alterar local** e **Abrir no mapa** ficam ali. Ver "Local de entrega: cliente com outra loja".
- **Entregar em (pedido do Kit Festa):** o detalhe mostra o bloco **"Entregar em"** com o endereço do pedido, a etiqueta "Endereço do pedido", o botão **Abrir no mapa** (Google Maps, abre fora do app) e, **só quando for diferente do cadastro**, o aviso amarelo "Diferente do cadastro: …". Kit Festa de retirada mostra "Retirada na loja". (O pedido comum só ganha esse bloco quando tem endereço/link digitado — ver o item logo acima.)

### Aviso de preço: acima ou abaixo da tabela do cliente (novo — 12/2026, SÓ INTERNO)
Na lista e nos detalhes do pedido, a equipe vê **se os preços estão acima ou abaixo do preço de tabela do cliente** e **quais itens estão em promoção**. Serve para descobrir qual cliente está pagando mais (reajuste) ou menos (desconto). **Só aparece no app, para a equipe**: nunca sai no WhatsApp, no site do cliente, na nota fiscal, no recibo, no e-mail nem na API da IA.
- **Como o sistema compara:** preço do item no pedido **x** preço de tabela do cliente.
  - **Pedido comum** (normal/especial): compara o valor praticado com o **valor de tabela + acréscimo da condição** que ficou gravado no pedido na hora em que foi feito. Isso continua valendo depois de entregue.
  - **Pedido que veio da fila do Site/Ana:** compara com a **tabela de HOJE** (o preço que a Ana grava é o último que o cliente pagou, então a diferença aparece quando houve reajuste). Como a referência é a tabela de hoje, **só vale enquanto a entrega ainda não ocorreu**: pedido já entregue, devolvido, cancelado ou excluído **não mostra mais o aviso** (senão um reajuste de tabela pintaria tarja falsa em pedido antigo).
- **Tolerância:** diferença de até **1%** (para mais ou para menos) conta como "na tabela". O dono muda esse número em **Configurações → Pedidos** (de 0 a 100; com 0 qualquer diferença de centavo aparece).
- **Selos na linha do pedido:** **acima da tabela** (quantos itens), **abaixo da tabela** (vermelho, quantos itens) e **tem produto em promoção** (quantos). Podem aparecer juntos. **Item em promoção NÃO conta como "abaixo"** (promoção abaixo da tabela é esperado); ele só conta no selo de promoção.
- **No detalhe**, cada item mostra um chip com o **percentual**, a **diferença em R$** e o **preço de tabela**, por exemplo: **"▼ 9,59% (−R$ 4,13) abaixo · tabela R$ 43,08"** (▲ quando acima; item dentro da tolerância não mostra chip nenhum). Se o item está em promoção, o **nome da promoção aparece no próprio chip**.
- **Nunca mostram aviso:** **bonificação**, **Kit Festa**, pedido sem itens, pedido da fila **sem condição de preço** cadastrada, e **item de valor zero** (brinde digitado) ou sem preço de tabela de referência — esses itens simplesmente não são comparados.

### Aviso de hábito de compra: produto novo ou que voltou a comprar (novo — 12/2026, SÓ INTERNO)
Na lista e no detalhe do pedido, a equipe vê **se o cliente está pedindo um produto que ele nunca comprou ("Produto novo") ou que ele deixou de comprar e voltou ("Voltou a comprar")**. Serve para bater o olho na hora de aprovar e perceber um possível engano de lançamento (principalmente nos pedidos que a Ana lança pelo WhatsApp) e ir conferir a conversa. É **só um alerta: não bloqueia nada**. **Só aparece no app, para a equipe**: nunca sai no WhatsApp, no site do cliente, na nota fiscal, no recibo, no pedido impresso nem na API da IA.
- **Regra dos 3 pedidos:** o sistema olha os **pedidos anteriores do mesmo cliente** (pela data do pedido; o próprio pedido não conta).
  - **Produto novo:** o produto não aparece em **nenhum** pedido anterior do cliente (e o cliente já tem ao menos um pedido).
  - **Voltou a comprar:** o produto já foi comprado antes, mas **não veio em nenhum dos 3 últimos pedidos** do cliente. O chip mostra **"Voltou a comprar · última vez DD/MM/AAAA"** (a data da última compra). Quantos pedidos vieram sem o produto aparece só como dica ao **passar o mouse** no computador; no celular não aparece.
  - Produto que veio em algum dos 3 últimos pedidos é considerado habitual e **não mostra nada**. Cliente com menos de 3 pedidos e que já comprou o produto também não mostra nada.
- **1º pedido do cliente:** se o cliente não tem nenhum pedido anterior, o sistema **não marca item por item** (tudo seria "novo"); mostra só o aviso de primeiro pedido: a etiqueta **"1º pedido"** no cartão da lista e a faixa **"Primeiro pedido deste cliente"** ao abrir o pedido.
- **O que conta como pedido anterior:** vendas reais já lançadas ou aprovadas — **inclusive pedido ainda aberto** (aprovado e não enviado, ou revertido para aberto), comum **e** especial; o próprio pedido que está sendo avaliado nunca conta. **Não contam:** pedido **cancelado**, **excluído**, **bonificação** e **Kit Festa**. Quando dois pedidos são do mesmo dia, vale a ordem em que foram lançados. Olha os últimos **18 meses**: uma compra mais antiga que isso não é enxergada.
- **Quando aparece:** enquanto a entrega **ainda não ocorreu** (pedido entregue, devolvido, cancelado ou excluído não mostra mais o aviso). **Nunca mostram aviso:** bonificação, Kit Festa e pedido sem itens ou sem cliente.
- **Selos na linha do pedido:** quantos itens são **Produto novo** e quantos **Voltou a comprar** (contados por produto: o mesmo produto em duas linhas conta uma vez), ou a etiqueta "1º pedido". No detalhe, cada item marcado ganha o chip correspondente.

### Histórico financeiro e fiscal do pedido (novo — 12/2026)
Dentro de **"O que aconteceu com este pedido"** (e na popup de consulta do Painel de Atendimentos — as duas telas mostram exatamente as mesmas linhas) o app conta a **cadeia financeira e fiscal** do pedido, em ordem, dizendo **quem fez, quando e onde**. Exemplo fictício da cadeia de um boleto vencido cobrado na rua:
1. *Fulano emitiu o boleto de R$ 410,88 (vence 10/11)*
2. *Fulano pendurou a cobrança na carga #87* (Cobrança em Rota)
3. *Marcos cobrou R$ 410,88 em dinheiro na rota*
4. *Paula deu a baixa de R$ 410,88 (Dinheiro) no Caixa (caixa de 30/11)*
5. *Boleto de R$ 410,88 cancelado no Asaas — cobrada na rota e baixada no caixa* (e **quem acionou**)
6. *Parcela 1 quitada*

Como ler cada linha:
- **Quem** vem da **origem** da baixa, nunca de um palpite: baixa do Caixa = quem operou o Caixa; baixa manual = quem deu a baixa em Contas a Receber; baixa do **Asaas** aparece como *"confirmada pelo banco (automático)"* (não é a pessoa que gerou o QR); baixa do Conta Azul aparece como automática; conciliação bancária tem rótulo próprio.
- **Pix/cartão informado no Caixa** (regra de 07/09/2026 em diante) aparece como *"aguardando o banco confirmar"* — ainda não quitou; quando a Conciliação casa com o extrato nasce outra linha confirmando e **a parcela só quita nesse momento**. Quando a baixa é **anterior a essa regra** (feita antes de 07/09/2026), ela já valia no dia em que foi dada: aparece como baixa normal naquele dia, a parcela quita na data dela, e a Conciliação só acrescenta a linha *"conferiu … com o extrato do banco"* — sem mudar a quitação. O mesmo vale para **PIX Asaas** e **Dinheiro** baixados no Caixa em qualquer data: já nascem confirmados e quitam na data do Caixa; a Conciliação (que chega depois, pelo crédito do Asaas) é só conferência.
- **Parcela paga antes do histórico detalhado** (sem nenhuma linha de baixa gravada) aparece como *"Baixa de R$ … registrada antes do histórico detalhado"*, só com o dia e sem autor.
- **Estorno, desconto e baixa parcial** são linhas próprias (a baixa original continua lá — o estorno é um fato novo, nada é apagado).
- **Boleto cancelado** mostra a **causa** (ex.: "parcela quitada", "cobrada na rota e baixada no caixa") e quem acionou. Cancelamento **feito por uma pessoa** mostra o nome dela; o que o próprio sistema cancela sozinho (rotina de limpeza, sincronização, quitação automática) aparece como **"Cancelado automaticamente pelo sistema"** com a causa. Cancelamentos **antigos** (de antes do sistema guardar o autor) não sabem quem acionou: quando houve exatamente uma baixa nos 10 minutos anteriores, o app mostra o autor **marcado como "deduzido"**; senão diz que **nessa época o sistema ainda não guardava quem acionou** — nunca inventa.
- Cada linha pode trazer o **documento** que a prova (boleto 2ª via enquanto ainda pagável, comprovante do banco quando existir) como botão/link; e o botão **Ver QR** do Pix continua só para quem tem permissão.
- **Todo mundo que consegue abrir o pedido vê o histórico inteiro**, inclusive os autores de baixa e desconto (decisão do dono em 01/12/2026 — por enquanto sem filtro por área). **Ver ou cancelar o QR** continua dependendo da permissão própria do Pix.
- Se o servidor não responder o histórico, a tela continua com o resto das linhas e mostra um aviso discreto com **"Tentar novamente"**.
- Quem não abre o pedido não abre o histórico (mesma regra do detalhe do pedido). Para a automação (Luke), o formato está documentado em `backend/docs/historico-eventos.md`.

#### Nota fiscal (NF-e) no histórico — vem do servidor (12/2026)
O histórico do pedido também conta o que aconteceu com a **nota fiscal emitida pelo app**, em linhas próprias (selo "Nota fiscal"), uma para o envio e uma para o resultado:
- *NF-e enviada para a SEFAZ* → *NF-e nº X autorizada* (com os botões **DANFE** e **XML**, só para quem tem a permissão de notas fiscais), ou *NF-e recusada pela SEFAZ* (em vermelho, com o **motivo** e a frase **"A nota NÃO foi emitida"**), *denegada*, *cancelada* ou *aguardando resposta da SEFAZ* (vira aviso se passar de 15 minutos sem resposta).
- **A recusa sempre aparece**, mesmo quando a SEFAZ recusa no mesmo instante do envio. Quando o erro vem da **validação do próprio app** (antes de mandar), a linha diz *"recusada na validação do app — não chegou à SEFAZ"* e não existe a linha de envio.
- Tipos: *NF-e*, *NF-e de devolução* e *NF-e de bonificação*; nota de teste (homologação) leva "(teste)" e não conta para o alerta.
- **Resumo e avisos:** o pedido ganha uma situação fiscal (autorizada · recusada · em processamento · cancelada · sem nota · não se aplica — pedido especial). Se a nota foi **recusada e não há nota autorizada**, o histórico traz o aviso vermelho *"A nota fiscal deste pedido foi recusada pela SEFAZ e não há nota autorizada. Motivo: …"* e, se o pedido consta **FATURADO**, também *"O pedido consta como FATURADO, mas não existe nota fiscal autorizada"*. Quando a nota é emitida de novo e autorizada, o histórico passa a mostrar a nota autorizada (a recusa antiga some, pois a reemissão reaproveita o mesmo registro), sem alerta.
- **Pedido antigo faturado no Conta Azul** (nota fora do app) **não gera aviso falso**: o app só alerta quando existe tentativa de nota do próprio app recusada. Se o pedido tem a chave/número da nota antiga, vale como autorizada.
- **Pedido cancelado não mostra alerta de nota** (12/2026): se o pedido foi cancelado, devolvido por inteiro antes da entrega ou é uma bonificação registrada como "sem nota", a recusa antiga continua na linha do tempo (em tom de aviso, não vermelho) e não aparece faixa nem selo "Nota recusada". Pedido **faturado cuja nota foi cancelada na SEFAZ** (sem outra autorizada) ganha o aviso vermelho "consta como FATURADO, mas a nota fiscal foi cancelada". A lista e o detalhe do pedido usam essa mesma decisão do servidor (a tela não refaz a conta).
- **DANFE de pedido com nota recusada** (12/2026): ao pedir o DANFE, o app mostra "Nota fiscal recusada pela SEFAZ: <motivo>. A nota não foi emitida." em vez de erro do Conta Azul.
- **NF-e de devolução recusada** vira um aviso (não vermelho): a devolução continua registrada e o botão **"Emitir NF de devolução"** (Pedidos → Devoluções) é o caminho para emitir de novo.
- **"Aguardando orientação da contabilidade" (a partir de 01/01/2027):** no regime normal, a nota ainda não sai em alguns casos — **cliente de fora de SC**; **bonificação com nota** (e a devolução dela); **devolução, em 2027, de venda cuja nota foi emitida antes de 01/01/2027 (no Simples)**; e, mais raro, **produto com NCM diferente do padrão** (a mensagem lista o produto). A devolução fica **registrada normalmente** (estoque e cobrança já ajustados); o aviso diz "Devolução registrada, mas a NF não saiu: … aguardando orientação da contabilidade" e **não** sugere emitir depois, porque o botão **"Emitir NF de devolução"** (aba Devoluções) vai falhar de novo com a mesma mensagem até a contabilidade orientar. O que fazer: **avise o escritório** (anote o pedido e o motivo) e só tente emitir de novo depois da resposta.
- O que o histórico **não sabe**: quem mandou emitir (aparece como retorno automático da SEFAZ) e as recusas anteriores de uma nota reemitida (a reemissão reaproveita o mesmo registro, então a recusa antiga some e o histórico passa a mostrar a nota autorizada). A data do resultado é a da última atualização do registro da nota no app, não necessariamente a hora da SEFAZ.
- Para a automação (Luke): códigos `NFE_ENVIADA`, `NFE_AUTORIZADA`, `NFE_REJEITADA`, `NFE_DENEGADA`, `NFE_CANCELADA`, `NFE_PROCESSANDO` e `resumo.situacaoFiscal` em `backend/docs/historico-eventos.md`.

### Ver link de cobrança (PIX/Boleto)
- Clique no ícone de cifrão ao lado do pedido faturado
- O sistema busca as cobranças ativas do pedido e exibe os links
- Há botão **Copiar** para copiar todos os links formatados

---

## Sub-abas

A tela Pedidos possui 5 sub-abas internas (6 contando Devoluções para quem tem permissão).

### Pedidos (aba principal)
Lista todos os pedidos normais (`especial = false`, `bonificacao = false`). Inclui pedidos de Encaixe (marcados como encaixe mas do tipo normal). É a aba padrão ao abrir a tela.

- Filtros por data de entrega, criação, vencimento, embarque e motorista
- Filtros por status rápido clicáveis no painel de pendências
- Seleção em lote para impressão (pedidos FATURADO)
- **Cliente com outra loja (12/2026):** o card mostra a cidade/bairro **da entrega**, a faixa laranja `OUTRA LOJA: …` com o endereço de lá, ou a faixa vermelha **"Falta escolher o local"** com o botão **Escolher local**; o botão **Alterar local** muda a escolha sem sair da lista
- **Pedido que veio do Kit Festa** (site) mostra no card da lista o bloco **"Entregar em"** (compacto): quadro verde com o **endereço do pedido** (o que o cliente digitou no site), ou cinza **"Retirada na loja"** quando é retirada, com um aviso amarelo **"Diferente do cadastro"** quando o endereço do pedido não é o do cadastro. Pedido normal de vendedor continua mostrando só "Cidade - Bairro" do cadastro, como antes

### Especiais
Lista pedidos do tipo **Especial** (`ZZ#`). São pedidos com condições diferenciadas de preço ou prazo, que requerem aprovação antes de serem faturados.

- Exibe botão **Aprovar** (para aprovadores) e **Reverter** (para quem pode reverter)
- **Reverter só antes da entrega** (desde 08/2026): reverter cancela o título e devolve a mercadoria ao estoque, então o app recusa a reversão de pedido já **ENTREGUE/ENTREGUE PARCIAL** ou com qualquer baixa (total ou parcial) no financeiro. Para desfazer uma entrega, use o estorno em Auditoria de Entregas; para anular a venda depois de entregue, registre a **devolução**
- Após aprovação, o status muda e o pedido é faturado automaticamente
- Botão **Converter em pedido c/ NF** (⚡, para quem aprova especial): transforma o especial em pedido normal com nota — em aberto ou já faturado, pago em qualquer forma. O pedido sai desta aba e vai para a aba Pedidos com o selo "Especial convertido" (ver seção própria acima)

### Bonificação
Lista pedidos do tipo **Bonificação** (`BN#`). Produtos enviados de graça para o cliente. Também requerem aprovação.

- Mesma lógica de aprovação e reversão dos Especiais
- Permissões separadas: `Pode_Aprovar_Bonificacao` e `Pode_Reverter_Bonificacao`

#### Bonificação com nota fiscal (09/2026)
A bonificação pode sair **com** ou **sem** nota fiscal — **quem cria o pedido escolhe**, na tela de Nova Bonificação. A escolha fica gravada na BN# e aparece na lista, no recibo e no Financeiro; ninguém precisa lembrar depois.

- **Com nota** → a BN# entra na fila de **Financeiro → Notas Fiscais**, e quem tem `Pode_Emitir_NF` emite a NF-e de bonificação (CFOP 5910 dentro de SC, 6910 para outro estado; ICMS sem crédito — CSOSN 102; **sem fatura e sem duplicata**, porque não há nada a cobrar). A DANFE vai junto com a mercadoria e o canhoto assinado é cobrado na aba **Canhotos**, como o de qualquer venda.
- **Sem nota** → tudo exatamente como sempre foi: sai só com o recibo de conferência, nunca aparece na fila de notas.
- **Só emite depois de aprovada.** Enquanto a bonificação não estiver aprovada, o Financeiro vê a linha com o aviso *"aguardando aprovação"* e o botão de emitir recusa: *"Bonificação ainda não aprovada — aprove a bonificação antes de emitir a nota."*
- **Cliente precisa de cadastro fiscal completo** (CNPJ/CPF, rua, número, bairro, cidade, UF e CEP). Sem isso o app já recusa na hora de criar o pedido, dizendo o que falta — em vez de a nota travar dias depois no Financeiro.
- **Dá para corrigir um engano**: nas ações da linha, mudar de "com nota" para "sem nota" (e o contrário) **enquanto a NF-e não saiu**. Depois de autorizada, a escolha trava (o app não cancela NF-e). Quem mudou e quando fica registrado.
- Chips da aba: **Com nota**, **Sem nota** e **Nota pendente** (marcadas "com nota" que ainda não foram emitidas — a lista que não pode ficar crescendo esquecida).
- **Reverter uma bonificação que já tem NF-e autorizada** é permitido, mas pede confirmação: o app **não cancela** a NF-e, ela continua valendo na SEFAZ. Confirme só depois de avisar a contabilidade — a reversão fica registrada no histórico com o número da nota.
- Continua valendo o de sempre: bonificação **não vira** conta a receber, boleto, PIX, cobrança da régua, comissão, meta nem faturamento — **com nota ou sem nota**.
- **Bonificações antigas** (anteriores a 09/2026) ficam como "sem nota", que é o que elas são hoje. Só as novas nascem com a pergunta.
- Não exige permissão nova: quem já cria bonificação passa a escolher; quem já emite nota passa a emitir também a de bonificação.

### Amostras
Lista pedidos do tipo **Amostra** (`AM#`). Produtos enviados como amostra com fluxo de status próprio.

Status possíveis: `SOLICITADA → PREPARACAO → LIBERADO → ENTREGUE`

- Botão de avançar status: muda para o próximo estado
- **Amostra que ninguém esquece:** o botão da sub-aba **Amostras** mostra um **número** com as amostras abertas (solicitada, em preparação ou liberada) que ainda **não estão em nenhuma carga** — vermelho se alguma tem entrega hoje/atrasada, âmbar nas demais (vendedor vê só as dele; quem vê tudo, o total). O filtro **"Só sem carga"** (lembrado por usuário) lista só essas amostras **ignorando o período**, para a antiga esquecida aparecer. No card: **borda vermelha + aviso** quando a entrega é hoje/atrasada e a amostra não está em carga; chip **"Carga #N"** quando já embarcou; a data de entrega mostra o dia certo. O link `/pedidos?aba=amostras&semCarga=1&amostra=<id>` (usado pela Central de Pendências) abre direto nessa sub-aba, com o filtro ligado e a amostra em destaque. Os mesmos avisos aparecem em Expedição → Cargas (faixa "Amostras sem carga"), no Mapa das Entregas e na Central de Pendências.
- **Aviso no WhatsApp ao criar:** quando uma amostra nova é criada, o sistema manda uma mensagem de WhatsApp (AM#, destinatário, entrega, quem pediu, itens) para os usuários marcados em **Administração → Usuários** (ícone de caixa). Quem criou a amostra não recebe; usuário sem telefone ou inativo é ignorado. O aviso nunca atrapalha a criação da amostra.
- **Imprimir a etiqueta avança o status:** ao imprimir a etiqueta de uma amostra **Solicitada** (Zebra ou navegador), ela passa sozinha para **Em preparação**. Amostra já em preparação/liberada/entregue **não muda** (nunca volta). Se a atualização falhar, a impressão sai normalmente.
- **Cancelar amostra com motivo** (≠ excluir): ao abrir a linha de uma amostra aberta (Solicitada, Em preparação ou Liberada) há o botão **Cancelar** (vermelho, ao lado de Imprimir / Etiqueta / Avançar status). Abre a janela "Cancelar amostra AM#N" com o destinatário e um campo **Motivo obrigatório** (3 a 500 caracteres — ex.: "cliente não aceitou", "amostra esquecida, não vai mais"); se a amostra está numa carga, um aviso em âmbar diz que ela sairá da carga. **Voltar** fecha sem mudar nada; **Cancelar amostra** confirma. A amostra **continua na lista** com o selo vermelho **Cancelada** e, embaixo, a linha `Motivo: … · por Fulano em dd/mm/aaaa`; sai do contador da aba, do filtro "Só sem carga", da faixa de Cargas, do Mapa e da Central de Pendências, e é removida da carga se estava em uma. Amostra **entregue** ou já **cancelada** não mostra o botão. Quem pode: quem libera amostra na expedição, quem tem `Pode_Excluir_Amostra`, admin ou **quem solicitou** a amostra (o servidor decide; sem permissão, o app avisa e nada muda). Não tem volta pelo app — se a amostra for sair depois, cria-se uma nova
- Botão de excluir amostra (quem tem `Pode_Excluir_Amostra`) — apaga de verdade, sem rastro; para o dia a dia, prefira **Cancelar**
- **Etiqueta 100 × 120 mm (todo pedido e amostra)**: o ícone de **etiqueta** aparece em **todo card de pedido** (normal,
  especial, bonificação, até cancelado), ao lado de Detalhes/Editar, e também no rodapé dos detalhes do pedido; na aba
  Amostras fica no card (ao lado do WhatsApp) e no botão **Etiqueta** da linha aberta. A janela mostra a prévia do resumo
  para colar na caixa/sacola: faixa **PEDIDO / PEDIDO ESPECIAL / BONIFICAÇÃO / AMOSTRA** com o número (#N, ZZ#N, BN#N,
  AM#N), destinatário (**razão social em destaque** e a **fantasia embaixo**, só quando existe e é diferente; depois endereço, bairro · cidade, telefone; amostra de lead sai com
  contato/WhatsApp/cidade do lead), **data e hora da entrega**, **vendedor**, itens com quantidade e a observação.
  Bonificação e amostra levam "SEM VALOR COMERCIAL" no rodapé. **Nenhum item é escondido**: se não cabe numa etiqueta,
  continua em outra (1/2, 2/2…) e a janela avisa "Esta impressão sai em N etiquetas"; a prévia mostra todas. As **cópias**
  repetem o conjunto completo na ordem (1/2, 2/2, 1/2, 2/2…) e o total aparece ao lado. Dois botões: **Imprimir na Zebra**
  (fila da impressora grande, tipo "Etiqueta de pedido") e **Imprimir pelo navegador** (papel 120 × 100 paisagem, margem
  0, escala 100%). Só preto no branco e **sem tarja preta** (área sólida gruda o ribbon). Imprimir a etiqueta **não altera**
  o pedido; só a amostra "Solicitada" avança para "Em preparação". Quem vê ou edita Pedidos imprime.
- Controle de amostras por produto
- **Observação da entrega**: ao abrir a linha de uma amostra já entregue, aparece o recado que quem
  entregou escreveu na porta ("deixei com o gerente", "pediu para o vendedor passar sexta"), com a data da
  entrega. É escrito na hora da entrega, na **Rota → Entregas** ou em **Minhas Entregas**, e é diferente da
  observação que o vendedor digitou ao pedir a amostra (essa continua no próprio pedido de amostra).
  Amostra entregue sem nenhum recado simplesmente não mostra a linha.
- A entrega da amostra também **aproveita a visita para acertar o mapa**: se o destinatário ainda não tem
  ponto GPS, a localização de quem entregou vira o ponto (lead na hora; cliente depois do "estou na porta"
  com foto da fachada)

### Devoluções
Visível apenas para quem tem `Pode_Fazer_Devolucao` ou `admin`. Renderiza o componente `ListaDevolucoes`.

Mostra todas as devoluções registradas (parciais ou totais) com motivo, motorista, data, valor e status (ATIVA ou REVERTIDA). As devoluções nascem na conferência do **Caixa** (entrega parcial/devolvida) ou pelo botão **Devolver** desta tela (ver "Devolver pelo pedido").

Desde 23/07/2026 o acerto financeiro da devolução acontece **nas parcelas do próprio app**: o valor devolvido vira **desconto** nas parcelas em aberto do pedido (histórico "Devolução TOTAL/PARCIAL #N"). Se as parcelas já estiverem pagas, o app avisa que o acerto precisa ser manual em Contas a Receber (estorno + desconto).

**Devolução de pedido que já tinha dinheiro recebido (08/2026):** a devolução **nunca apaga um recebimento**. Se o cliente já havia pago (todo ou em parte — típico do especial baixado no Caixa) e devolve a mercadoria, a parcela **não é cancelada**: ela passa a valer exatamente o que já foi recebido e fica quitada, para o dinheiro continuar batendo com o histórico de recebimento e com Saldos por Conta. O que o cliente pagou a mais vira **crédito dele**, e a devolução ganha um aviso na observação:

> ⚠️ CRÉDITO A DEVOLVER AO CLIENTE: R$ X — o cliente já havia pago (ou teve desconto) por mercadoria que devolveu…

Ainda **não existe** função de crédito de cliente no app: esse acerto é **manual** (abatimento no próximo pedido ou devolução do valor). O aviso fica gravado na devolução justamente para ninguém esquecer.

**NF-e de devolução — status na linha e "Emitir novamente":** a nota da devolução é emitida
automaticamente no Caixa, no mesmo clique que registra a devolução. Esta aba é o lugar de
acompanhar e reemitir:

- **"✕ Rejeitada: …"** em vermelho na linha — a nota não saiu, e o texto ao lado é o motivo exato.
  O botão vira **"Emitir novamente"**: resolva o que a mensagem aponta e clique.
- **A partir de 05/10/2026** (e só a partir dessa data — **até lá nada muda**) a SEFAZ passa a
  exigir que **cada produto devolvido aponte a linha correspondente da nota de venda original**.
  De lá em diante poderá aparecer *"Produto X (código N) não consta na NF-e nº Y da venda"*:
  o produto devolvido não foi achado na nota da venda. Confira a nota original — produto
  recadastrado com outro código, item trocado na entrega ou mercadoria de outra nota. Fora do
  padrão, a devolução será emitida manualmente pelo contador.
- Pela mesma regra, e também só a partir de 05/10/2026, poderá aparecer *"Produto X aparece MENOS
  vezes na NF-e nº Y da venda do que nas linhas desta devolução"*: a devolução tem o mesmo produto
  em mais de uma linha e a nota da venda tem menos linhas dele. Como a nota de devolução não pode
  apontar duas vezes a mesma linha da venda, o app **prefere não emitir** a arriscar uma nota
  errada. Junte as linhas repetidas desse produto na devolução e clique em "Emitir novamente" —
  ou emita pelo contador.
- Pela mesma regra, e também só a partir de 05/10/2026, poderá aparecer *"Não foi possível ler os
  itens da NF-e nº Y"*: é nota antiga (anterior ao app) cujo XML não está guardado no app. Avise o
  escritório.
- **A devolução em si continua valendo em qualquer um desses casos** — estoque, parcelas e boletos
  já foram ajustados. O que falta é só o papel da nota.

#### Devolução de bonificação com nota (09/2026)
Quando a devolução é de uma **bonificação (BN#) que saiu COM nota fiscal autorizada**, o app também
emite a NF-e de devolução — mas é um documento diferente do da venda: **"Devolução de mercadoria
remetida a título de bonificação"**, CFOP **1949** (dentro de SC) ou **2949** (outro estado),
referenciando a **NF-e da bonificação** (não existe nota de venda). Ela **não tem nenhum efeito
financeiro** — bonificação nunca teve conta a receber, boleto ou cobrança, e a devolução dela
também não mexe em nada disso; só o **estoque** volta (uma única vez, no registro da devolução).

- Na aba Devoluções, a devolução de BN# aparece com o número no formato **BN#61** e o selo roxo
  **BONIF.** (no lugar de NORMAL/ESPECIAL). Quando a bonificação tem NF-e autorizada, a linha traz o
  **mesmo bloco verde** das devoluções de venda: selo *"✓ NF devolução N"* com o botão **DANFE**
  quando a nota saiu, *"⏳ processando"* enquanto a SEFAZ responde, *"✕ Rejeitada: motivo"* com o
  botão **"Emitir novamente"** se falhou, ou só o botão **"Emitir NF de devolução"** se ainda não
  houve tentativa.
- **Bonificação que saiu SEM nota** não gera NF de devolução (nunca gerou): a linha na aba
  Devoluções **não mostra o bloco verde nem botão de emitir** — fica igual a uma devolução de
  especial. Nota da bonificação ainda **processando** ou **com erro** conta como "sem nota" — emita
  a nota da bonificação primeiro (Financeiro → Notas Fiscais); a partir daí o bloco verde aparece
  e dá para clicar em "Emitir NF de devolução". (Se alguém forçar a emissão por fora, o app recusa
  com *"Esta bonificação não tem NF-e autorizada — a devolução fica registrada só no estoque, sem
  nota fiscal."*)
- As mesmas regras da venda valem aqui: devolução revertida não emite, uma só nota por devolução
  (clicar de novo não duplica), e a referência por item a partir de 05/10/2026 aponta a linha da
  **nota de bonificação**.
- Na aba **Canhotos**, essa nota entra como **"Estado desconhecido"** (é nota de entrada: não sai com
  motorista nem pede assinatura), igual à devolução de venda; no pacote da contabilidade ela sai
  no CSV de devoluções com a coluna **Tipo = BONIFICACAO** — a contabilidade **não** a abate do
  faturamento.

O **valor do título** em Contas a Receber sempre acompanha as parcelas: depois de uma devolução parcial ele passa a valer a **soma das parcelas que sobraram**, nunca menos. Assim o total do título e a lista de parcelas fecham entre si na tela (antes, num título de R$ 108 com R$ 50 já recebidos e R$ 63 devolvidos, a parcela ficava em R$ 50 e o título aparecia como R$ 45).

---

## Tipos de pedido

| Tipo | Prefixo | Descrição |
|------|---------|-----------|
| Normal | `#123` | Pedido padrão de venda |
| Especial | `ZZ#123` | Condições diferenciadas; requer aprovação |
| Bonificação | `BN#123` | Produto grátis/bonificado; requer aprovação |
| Encaixe | `#123` (flag) | Pedido urgente encaixado na rota |
| Amostra | `AM#123` | Produto enviado como amostra; sub-aba própria |
| Devolução | — | Sub-aba própria; visível para quem tem `Pode_Fazer_Devolucao` |

**Selo ENCAIXE no card (09/2026):** encaixe não é um campo do pedido — é detectado pela observação
começando com "ENCAIXE DE ENTREGA" (gravada pelo `NovoPedido` quando o vendedor marca a opção). Na
lista, o card desse pedido sai com fundo âmbar e uma faixa à esquerda, mais o selo **⚠ ENCAIXE** ao
lado do número — para bater o olho e o escritório saber que aquele pedido furou a rota. O restante
do texto da observação (se houver) aparece embaixo do card, junto com a observação de qualquer
outro pedido (mesmo sem ser encaixe) — texto em itálico, até 2 linhas, passe o mouse para ver
completo.

---

## Status do pedido

| Status | Significado |
|--------|-------------|
| ABERTO | Criado, ainda não faturado |
| ENVIAR | Marcado para envio na próxima sincronização |
| SINCRONIZANDO | Sendo processado pelo worker de sync |
| RECEBIDO | Faturado — número de venda gerado pelo app |
| ERRO | Falha no envio; o motivo aparece em vermelho |
| FATURADO | Faturado (NF-e autorizada) |

---

## Permissões necessárias

| Ação | Permissão necessária |
|------|----------------------|
| Ver a aba | `pedidos` (view) |
| Aprovar Especial | `Pode_Aprovar_Especial` ou `admin` |
| Reverter Especial | `Pode_Reverter_Especial` ou `admin` |
| Aprovar Bonificação | `Pode_Aprovar_Bonificacao` ou `admin` |
| Reverter Bonificação | `Pode_Reverter_Bonificacao` ou `admin` |
| Escolher/corrigir "com nota / sem nota" da bonificação | `Pode_Criar_Bonificacao` ou `admin` (nenhuma permissão nova) |
| Emitir a NF-e da bonificação marcada "com nota" | `Pode_Emitir_NF` ou `admin` (em Financeiro → Notas Fiscais) |
| Excluir pedido normal | `Pode_Excluir_Pedido` ou `admin` |
| Excluir pedido especial | `Pode_Excluir_Especial` ou `admin` |
| Excluir bonificação | `Pode_Excluir_Bonificacao` ou `admin` |
| Excluir amostra | `Pode_Excluir_Amostra` ou `admin` |
| Cancelar amostra (com motivo) | mesma regra de liberar amostra, ou `Pode_Excluir_Amostra`, ou `admin`, ou o próprio solicitante |
| Cancelar pedido (normal / especial / bonificação) | mesma permissão de excluir do tipo: `Pode_Excluir_Pedido` / `Pode_Excluir_Especial` / `Pode_Excluir_Bonificacao` ou `admin` |
| Acrescentar informação ao pedido (até a entrega) | `pedidos` com **Criar/Editar** (`pedidos.edit`) ou `admin`; sem "ver todos os pedidos", só nos próprios. Ler: quem abre o pedido |
| Escolher/alterar o **local de entrega** do pedido (cliente com outra loja) | `admin`, acesso ao **Delivery**, `Pode_Acessar_Embarque`, ou o vendedor/quem lançou o pedido (este só até entrar numa carga). Só com entrega pendente |
| Ver pedidos de todos os vendedores | `pedidos.clientes = "todos"` ou `admin` |
| Reatribuir vendedor | `Pode_Reatribuir_Vendedor` ou `admin` |
| Ver sub-aba Devoluções | `Pode_Fazer_Devolucao` ou `admin` |
| Botão **Devolver** (pedido não entregue, ou entregue por inteiro) | `Pode_Fazer_Devolucao` **e** `Pode_Devolver_Pelo_Pedido`, ou `admin`; sem "ver todos os pedidos", só os próprios |
| Enviar pedido além do estoque disponível | **Bloqueado** se `Bloqueio_Venda_Sem_Estoque` estiver ligado (salvar como ABERTO pode; restrição, vale até para admin) |

---

## Depende de / Interfere em

- **Rota** — é onde pedidos novos são criados (botão "Novo Pedido" no card do cliente)
- **Pedidos antigos** — pedidos anteriores ao app aparecem como importados; pedidos novos são 100% do app. A NF-e do app é quem marca FATURADO
- **Embarque** — pedidos faturados são adicionados a embarques na aba Embarque
- **Entregas** — após o embarque, o status de entrega aparece no card do pedido
- **Contas a Receber** — o faturamento gera as contas a receber; reverter especial cancela a conta

---

## Arquivos no código

| Caminho | Papel |
|---------|-------|
| `frontend/src/pages/Pedidos/ListaPedidos.jsx` | Tela principal da aba (listagem, filtros, sub-abas, ações) |
| `frontend/src/pages/Pedidos/NovoPedido.jsx` | Formulário de criação/edição de pedido |
| `frontend/src/pages/Pedidos/ImpressaoPedido.jsx` | Tela de impressão de 1 ou N pedidos |
| `frontend/src/components/ObservacoesPedido.jsx` | Bloco, selo e faixa das informações acrescentadas ao pedido |
| `backend/services/pedidoObservacaoService.js` | Regra única das informações acrescentadas (quem pode, até quando, leitura) |
| `frontend/src/pages/Pedidos/ListaDevolucoes.jsx` | Sub-aba de devoluções |
| `frontend/src/services/pedidoService.js` | Chamadas de API para pedidos |
| `frontend/src/services/amostraService.js` | Chamadas de API para amostras |
| `backend/src/routes/pedidos.js` | Rotas do backend para pedidos |
| `backend/routes/pedidoRoutes.js` → `GET /api/pedidos/:id/historico` | Histórico financeiro e fiscal do pedido (mesmos guardas do detalhe) |
| `backend/services/pedidoHistoricoService.js` | Monta o histórico (só leitura) a partir de baixas, cobranças Asaas e Cobrança em Rota |
| `backend/config/historicoCatalogo.js` | Catálogo fechado de códigos de evento (frases, categorias, "onde") |
| `frontend/src/components/historico/LinhaDoTempoPedido.jsx` | Componente único que desenha o histórico nas duas telas |

## Bloqueio de pedido sem ponto GPS (novo — 07/2026)

Quando o interruptor "Exigir ponto GPS para ENVIAR pedido" está LIGADO (tela Saúde dos Pontos GPS), pedido de cliente **sem ponto GPS e que não é Cliente Balcão** não pode ser ENVIADO — aparece um aviso com o botão **"Definir ponto agora"**, que abre o mapa; depois de salvar o ponto, o pedido é enviado automaticamente. Salvar o pedido como ABERTO continua permitido (igual ao bloqueio de estoque). Cliente Balcão (compra e retira na empresa) é dispensado da exigência.

## Bloqueio de pedido sem WhatsApp do cliente (novo — 08/2026)

Quando o interruptor "Exigir WhatsApp para ENVIAR pedido" está LIGADO (tela **Pendências de WhatsApp**, em Clientes), pedido de cliente **sem WhatsApp no cadastro** não pode ser ENVIADO. Aparece um aviso pedindo o número: dá para **informar o WhatsApp na hora** (salva no cadastro do cliente e o pedido segue) ou **registrar uma justificativa**:

- **Cliente não tem WhatsApp**
- **Cliente não quis informar**
- **Vou pegar o número depois**

A justificativa fica gravada com **quem** registrou e **quando**, e vale **60 dias** — depois disso o cliente volta a pedir o número. Não existe "dispensar para sempre".

Regras:

- **Rascunho nunca é bloqueado:** salvar o pedido como ABERTO continua permitido (igual ao bloqueio de estoque e ao de GPS). O bloqueio só vale no ENVIAR.
- O interruptor vem **desligado de fábrica** — o dono liga quando a lista de pendências estiver baixa.
- O WhatsApp do cliente é o campo **Celular** do cadastro. É por ele que sai a confirmação do pedido, o boleto/PIX e a cobrança, e é o que permite ao escritório atender a carteira quando o vendedor falta.
- O **mesmo interruptor** vale para o cadastro de cliente novo: com ele ligado, não dá para cadastrar cliente sem o WhatsApp; com ele desligado, o cadastro continua salvando sem o número, como sempre foi.
- Acompanhamento por vendedor: tela **Pendências de WhatsApp** (`/clientes/pendencias-whatsapp`).


## Pedido recusado por "cadastro a corrigir" (novo — 11/2026)

Quando o administrador **liga** o bloqueio (tela Clientes → Cadastros a acertar; vem **desligado** de fábrica), o app **recusa** a venda para cliente **CPF com nome de uma palavra só** (precisa de nome e sobrenome) com a mensagem *"<Nome> está com o cadastro a corrigir: CPF exige nome e sobrenome (ex.: Maria Silva). Peça a quem edita clientes para corrigir (Clientes → abrir o cliente)."* (erro 403). A recusa vale para:
- **Criar pedido** de qualquer tipo (normal, especial, bonificação) e **Enviar** um pedido salvo ou **trocar o cliente** de um pedido (salvar de novo como rascunho no mesmo cliente continua liberado);
- **Aprovar/converter** pedido da fila do **Kit Festa** e dos **Congelados**: a mensagem aparece na tela da fila e o pedido **continua aguardando**, nada fica pela metade;
- **Aprovar pedido especial** (botão de aprovar na aba Especiais), **aprovar bonificação** (aba Bonificação — é essa aprovação que libera a NF-e da bonificação "com nota") e **converter especial em pedido com NF** (conversão manual): o app recusa **antes de gravar qualquer coisa**, então o pedido continua exatamente como estava (pendente/especial). A conversão **automática** de especial por PIX recebido **não** é barrada — o dinheiro já entrou;
- **Amostra** para o cliente e **emitir NF-e de venda** (inclusive a NF de bonificação "com nota").

**Não é bloqueado:** pedido que o cliente faz pelo site ou pela Ana (entra na fila normalmente), devolução e NF-e de devolução, baixa/Caixa/cobrança, atendimento e edição do cadastro. **CNPJ sem nome fantasia só gera aviso**, nunca recusa. A solução é corrigir o nome na ficha do cliente (quem edita clientes); depois disso o pedido passa. Detalhes em Clientes → "Cadastro a corrigir — nome incompleto".

## Confirmação de pedido grande chega em várias mensagens (novo — 10/2026)

A confirmação do pedido que o cliente recebe no WhatsApp traz **todos os itens**. Se o pedido é grande e não cabe numa mensagem só (limite do WhatsApp do bot), ela sai **em partes numeradas** — "*(1/3)*", "*(2/3)*", "*(3/3)*" — em sequência, sem quebrar nenhum item. O total, a condição de pagamento, a observação e a despedida vêm **na última parte**. Pedido pequeno continua saindo numa mensagem só, igual a antes.
- Se o WhatsApp estiver com fila (limite por hora), as partes saem **na ordem**, uma depois da outra, assim que o bot liberar.
- A observação **sempre sai inteira**, nunca resumida. Se ela for muito longa, o rodapé (total, condição, observação e "Obrigado pela preferência!") ganha mensagem(ns) própria(s) e a observação é repartida entre as partes sem partir nenhuma palavra; o total e a condição ficam na parte onde o rodapé começa e a despedida na última.
- O botão de **reenviar WhatsApp** também manda em partes; pode levar alguns segundos a mais em pedido grande.

## Bloqueio de venda a inadimplente — regra atualizada em 10/2026

> Esta seção complementa "Bloqueio de venda para cliente inadimplente" (acima) com a regra completa de classificação.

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

---

## Ordem dos itens

- Enquanto o vendedor digita o pedido, os itens ficam na ordem em que foram digitados. Depois de salvo, os itens aparecem em **ordem alfabética** (números primeiro, por valor: 2 antes de 10; depois letras) no detalhe do pedido, na impressão, no recibo, na mensagem de WhatsApp e na NF-e (a numeração 1, 2, 3… da nota segue essa ordem). Notas já emitidas não mudam.

---

## Razão social e fantasia: na venda e na saída (novo — 12/2026)
A regra é simples: **na venda o vendedor fala pelo nome fantasia; do faturamento em diante tudo segue o nome da nota fiscal (a razão social).**
- **Novo Pedido — escolher o cliente:** a busca acha por **razão social, fantasia ou CNPJ/CPF** (o campo diz "Razão, fantasia ou CNPJ/CPF..."). Em cada resultado a **fantasia vem em destaque** e a **razão social embaixo** ("Razão: …"); quando as duas são iguais, aparece só uma. O cliente já escolhido, o resumo e a janela de revisão mostram os dois nomes do mesmo jeito. A lista de pedidos (cartões) continua com a fantasia em destaque e a razão ao lado, como descrito acima.
- **Recibo e impressão do pedido** (A4, cupom e térmica; pedido normal, **especial ZZ#**, **bonificação** e **amostra**): a **razão social** sai em destaque (igual à DANFE) e logo abaixo **"Fantasia: X"**, só quando existe e é diferente. A nota fiscal em si **não muda**.
- **Aba Devoluções:** o cartão mostra a razão social em destaque e a fantasia embaixo.
- **Cargas, conferências, entregas, caixa e cobrança** (separação de carga, etiqueta da bolsa, romaneio, painel do motorista, Contas a Receber etc.) usam **razão em destaque + fantasia embaixo** — ver os manuais de cada tela. Nas telas de carga aparece também o chip **"NF n"** (pedido especial não tem).
