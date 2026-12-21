---
aba: Notas Recebidas
rota: /notas-recebidas
permissao: Pode_Acessar_Notas_Recebidas
---

# Notas Recebidas

## O que é

Caixa de entrada das **notas fiscais que os fornecedores emitem contra o CNPJ da empresa** — tanto **NF-e (mercadorias)** quanto **NFS-e (serviços tomados**: contador, manutenção, fretes de serviço etc.**)**. O sistema busca essas notas **automaticamente a cada 1 hora** (usando o certificado digital A1 instalado nas Configurações) — sem precisar digitar nada:

- **NF-e** → consultada na **SEFAZ** (Distribuição DF-e)
- **NFS-e** → consultada no **Ambiente de Dados Nacional da NFS-e** (nfse.gov.br), com o mesmo certificado

De cada nota dá para gerar a **conta a pagar** com um clique, já com as parcelas sugeridas pelas duplicatas da própria nota (NF-e) ou com a data de emissão (NFS-e, que não tem duplicata).

---

## Como a captura funciona (por trás)

### NF-e (mercadorias — SEFAZ)
1. A cada hora, um robô consulta a SEFAZ perguntando "tem nota nova emitida contra o nosso CNPJ?".
2. A SEFAZ primeiro devolve um **resumo** da nota (fornecedor, valor, data) → a nota aparece com status **AGUARDANDO XML**.
3. O sistema então registra automaticamente a **Ciência da Operação** (manifestação do destinatário) — é isso que libera o XML completo.
4. Na consulta seguinte vem o **XML completo** (itens, quantidades, duplicatas) → a nota vira **NOVA** e está pronta para conferência.
5. Se o fornecedor **cancelar** a nota depois, ela muda sozinha para **CANCELADA PELO EMITENTE**.
6. Fornecedor que ainda não existe no app é **criado automaticamente** pelo CNPJ da nota (origem NFE).

> A manifestação de "Ciência da Operação" é neutra: só diz à SEFAZ "estou sabendo da nota". **Não é aceite comercial** — o aceite (Confirmação da Operação) e as recusas são feitos à mão na tela, ver a seção "Manifestação do Destinatário".

### NFS-e (serviços tomados — Ambiente Nacional)
1. A cada hora (defasado da NF-e), o robô consulta o ambiente nacional da NFS-e com o mesmo certificado A1, buscando notas de serviço onde somos o **tomador**.
2. A NFS-e chega **completa de uma vez** (não tem etapa de resumo nem manifestação) → já entra como **NOVA**.
3. O valor da nota é o **valor líquido** (serviço − retenções); quando há retenção, o detalhamento aparece nas observações da nota.
4. Cancelamento da NFS-e pelo prestador → **CANCELADA PELO EMITENTE** (igual à NF-e).
5. Prestador novo é criado automaticamente como fornecedor (origem NFSE).

> **Importante:** só chegam NFS-e de **municípios já integrados ao sistema nacional** (nfse.gov.br). Prefeituras com sistema próprio não compartilhado **não aparecem aqui automaticamente** — nesses casos use **Importar XML** (se você tiver o arquivo) ou **Lançar manualmente** (veja "O que dá pra fazer aqui").

---

## Status das notas

| Status | Significado |
|--------|-------------|
| AGUARDANDO_XML | (só NF-e) Só o resumo chegou; o XML completo vem na próxima consulta (após a ciência) |
| NOVA | XML completo baixado — pronta para conferir e gerar a conta a pagar (NFS-e já nasce NOVA) |
| CONFERIDA | Já virou conta a pagar (fica vinculada à conta) |
| VINCULADA | Foi **anexada a parcela(s) de despesa que já existiam** (a nota chegou depois do lançamento) — **não** criou despesa nova |
| ENTRADA_REGISTRADA | **Entrada sem pagamento**: a mercadoria entrou no CNPJ (bonificação, amostra grátis, remessa/troca, comodato, outro) mas **não gera conta a pagar** — a nota fica registrada com o motivo, e os itens vinculados **somam no estoque sem custo** (ver seção própria) |
| IGNORADA | Marcada para ignorar (ex.: nota que não gera conta) — dá para reativar |
| CANCELADA_EMITENTE | O fornecedor/prestador cancelou a nota |
| RECUSADA | **Recusada na Receita** pela Manifestação do Destinatário (Operação não realizada ou Desconhecimento) — não gera despesa nem entrada de estoque. Ver a seção "Manifestação do Destinatário" |

> Além do status, a nota pode carregar um **selo de manifestação** independente: **"Confirmada ✓"** (verde-menta) quando a Confirmação da Operação já foi enviada à Receita. Ele convive com "Despesa gerada ✓", "Vinculada ✓" etc., porque são duas informações diferentes: o que a empresa fez com a despesa, e o que a empresa respondeu à Receita.

---

## O que dá pra fazer aqui

- Ver todas as notas capturadas (NF-e e NFS-e, com etiqueta do tipo) com fornecedor, número, emissão, valor e status
- **Buscar uma nota** pelo campo de busca acima das abas: procura por **nome do fornecedor, CNPJ, produto da nota (descrição, código ou código de barras), número da nota ou chave de acesso**. A busca vale em **todas as abas** (Novas, Despesa gerada, Sem pagamento, Ignoradas, **Recusadas** e Todas). Observação: a busca por produto só encontra notas que já têm o **XML completo** (as "Aguardando XML" ainda não têm a lista de itens)
- **As abas (situação):** **Novas** (Nova + Aguardando XML) · **Despesa gerada** · **Sem pagamento** (entrada registrada) · **Ignoradas** · **Recusadas** · **Todas**
  - **"Recusadas"** junta tudo que a empresa recusou na Receita: as notas com status **RECUSADA** **e também** as que foram recusadas e **depois canceladas pelo fornecedor** (essas ficam com a etiqueta "Cancelada pelo emitente", mas seguem na aba). Nota cancelada pelo emitente que a empresa **nunca** recusou **não** aparece aqui
  - **Dois defeitos corrigidos em 08/2026:** a aba **"Sem pagamento"** vinha devolvendo **todas** as notas (o servidor não conhecia esse filtro e o ignorava em silêncio); e a aba **"Despesa gerada"** mostrava só as notas **conferidas**, escondendo as **vinculadas** a parcela já lançada — que também já viraram despesa. Agora "Despesa gerada" traz **Conferida + Vinculada**, e "Sem pagamento" traz só as de **entrada registrada**. Se você estranhar as contagens mudarem, é isso: antes estavam erradas
- **Filtrar por tipo de nota**: alternar entre **Todas / NF-e (produto) / NFS-e (serviço)**
- **Filtrar por período de emissão**: seletor único em pílula (padrão do sistema) com presets **Hoje · Últimos 7 dias · Últimos 30 dias · Este mês · Este ano · Todo o período** e um **calendário** no mesmo menu (clique no dia inicial e depois no dia final: aplica e fecha na hora, sem De/Até nem Aplicar). As **setas ‹ ›** ao lado pulam o período inteiro (mês anterior/seguinte etc.); em "Todo o período" ficam desligadas
- **Todos os filtros ficam lembrados por usuário** (situação, tipo e período): ao reabrir a tela, voltam do jeito que você deixou. No período o que fica salvo é o **preset** ("Últimos 30 dias" recalcula a partir de hoje — você não fica preso numa data velha); só o personalizado guarda as datas exatas. A navegação pelas setas não é salva
- A **data de emissão** aparece em **destaque** (etiqueta verde) em cada nota da lista
- A lista carrega **50 notas por vez** e mostra um botão **Carregar mais** no fim (com "Mostrando X de Y") — deixa a tela leve e rápida. A aba (situação), a busca, o tipo e o período continuam valendo sobre **todas** as notas, não só as que já apareceram
- Ver o **status da captura**: NF-e (ligada/desligada, última consulta à SEFAZ) e NFS-e (última consulta ao ambiente nacional), além de quantas notas novas aguardam conferência
- **Consultar agora**: dispara uma busca imediata (SEFAZ **e** ambiente nacional) sem esperar a próxima hora
- **Importar XML** (botão no topo): quando uma nota **não chegou sozinha** na captura automática, anexe o **arquivo XML** dela (NF-e ou NFS-e do padrão nacional) e ela entra na lista como **NOVA**, igual às automáticas — pronta para conferir. Aceita **vários arquivos** de uma vez e **não duplica** (se a nota já existir, só completa/atualiza o XML). Recusa XML de nota que a **própria empresa emitiu** (só entram notas recebidas de fornecedores)
- **Buscar pela chave** (aba dentro de "Importar XML"): sem ter o arquivo, cole a **chave de acesso (44 posições)** de uma **NF-e** e o sistema **busca a nota direto na SEFAZ** (a chave pode conter **letras** quando o fornecedor tem o CNPJ alfanumérico novo — cole como está na DANFE) (pela chave — não pelo número, que a SEFAZ não permite consultar). Se vier só o resumo, o sistema já envia a **Ciência da Operação** e traz o XML completo na sequência (senão chega na próxima consulta). Vale **só para NF-e** e **só onde a empresa é a destinatária** da nota. A chave está na DANFE, no boleto ou no e-mail da nota
  - **Busca agendável:** se a SEFAZ estiver no **intervalo entre consultas** na hora, em vez de dar erro aparece o botão **"Agendar — buscar sozinho ao liberar"**. O sistema fica com a chave na fila e busca automaticamente quando a SEFAZ liberar; a nota aparece sozinha na lista, sem precisar voltar à tela
- **Lançar manualmente** (aba dentro de "Importar XML"): para notas **sem XML legível** — caso típico é **NFS-e de prefeitura fora do padrão nacional**, que nunca chega automaticamente. Você informa **tipo, fornecedor, CNPJ (opcional), número, data de emissão e valor**, e a nota entra como **NOVA** para conferir e gerar a despesa. Fica marcada com a etiqueta **"lançada manual"**
- Abrir o **detalhe da nota**: itens (código do fornecedor, EAN, descrição, quantidade, valores), **informações adicionais de cada item** (infAdProd — lote, validade etc.), duplicatas (vencimentos) e as **observações da nota**. Na NFS-e o detalhe mostra a **discriminação do serviço** e o valor
- **Baixar o XML** completo da nota
- **Imprimir a DANFE** (NF-e: visão em folha com emitente, chave, itens com NCM/CFOP, totais, duplicatas) ou o **DANFSE** (NFS-e: espelho com prestador, tomador, discriminação do serviço, valores e retenções) — impressos na própria página, funciona no iPad/PWA
- **Ignorar** uma nota (e **reativar** depois, se mudar de ideia)
- **Confirmar a operação** ou **recusar a nota na Receita** (Manifestação do Destinatário — ver seção própria abaixo). O filtro por situação ganhou o chip **"Recusadas"**, entre "Ignoradas" e "Todas"
- **Registrar entrada (sem pagamento)** — para nota de **bonificação, amostra grátis, simples remessa/troca, comodato ou outro** motivo que entra no CNPJ mas **não gera dívida** (ver seção própria abaixo). O motivo já vem **sugerido automaticamente** pela natureza da operação e pelos CFOPs da nota
- **Gerar a conta a pagar** a partir da nota:
  - As **parcelas vêm sugeridas pelas duplicatas** da nota (pode ajustar; a soma precisa bater com o total da nota). Quando a nota **não tem boleto/duplicata no XML** (compra à vista e toda NFS-e), a parcela já vem com a **data de emissão da nota** (não a data de hoje), para a despesa ficar com a data certa.
  - **Parcelamento manual inteligente** (para notas **sem** boleto no XML): ao clicar **"+ Adicionar parcela"**, o valor é **dividido igualmente** entre todas (a 1ª absorve os centavos) e as datas entram em **sequência**; o campo **"a cada N dias"** define o intervalo entre as parcelas (ex.: 30 → 08/07, 07/08, 06/09). Ao **digitar um valor** numa parcela, o **saldo se redistribui automaticamente** nas parcelas seguintes. Qualquer **data** pode ser editada manualmente. **Notas que já têm parcelas no XML continuam vindo do XML** (sem redividir).
  - **Forma de pagamento e banco (registro local).** Ao marcar "Registrar forma de pagamento e banco", você escolhe a **forma de pagamento** (Pix, dinheiro, boleto, cartão etc.) e o **banco/caixa** (o padrão já vem pré-selecionado) — usado nos **Saldos por conta** do app. Se a lista de bancos/formas não carregar, aparece uma tarja âmbar com o botão **"Tentar de novo"** — o app **não** fica tentando sozinho. Dá para seguir sem isso: basta desmarcar "Registrar forma de pagamento e banco" e gerar a despesa normalmente.
  - **Observações vão para a descrição da despesa.** O que você digitar no campo **Observações** é anexado à **descrição** da despesa (fica `NF-e 123 — Fornecedor — sua observação`), mantendo o número da nota e o fornecedor na frente.
  - **"Ainda vou pagar" ou "Já paguei"**:
    - **Ainda vou pagar** — a despesa entra **em aberto**, já com a forma/banco definidos, para pagar depois.
    - **Já paguei** — para compras à vista (PIX, dinheiro, transferência etc.). Além da forma/banco, você informa **a data do pagamento** (vem preenchida com a emissão da nota). A despesa entra **já quitada** (o app registra a baixa no banco/caixa escolhido).
  - **Categoria da despesa por item (Contas a Pagar / DRE)**: pode escolher uma **categoria padrão** para a nota inteira e, se quiser, uma **categoria diferente item a item**. Itens sem categoria própria usam a padrão. **Não confundir com a categoria do PRODUTO** — essa é outra coisa, escolhida dentro do modal "Criar produto novo" (ver abaixo).
  - Quando a nota tem **mais de uma categoria**, o sistema faz o **rateio automático** — divide o total da nota entre as categorias, **proporcional ao valor dos itens** de cada uma (o último grupo absorve os centavos para a soma bater exatamente com o total da nota). A conta a pagar fica com categoria "Vários" e guarda o rateio.
  - Cada categoria usada deve estar cadastrada em **Categorias de Despesa** (é o que classifica a despesa na DRE).
  - **Cada item da nota tem TRÊS destinos, e só três (09/2026):**
    1. **🔗 Vincular a um produto** — abre a busca de "Nosso produto", que procura no **catálogo de Produtos** e nos **insumos do PCP já cadastrados** (grupo rotulado "Insumo do PCP (subproduto/espelho)", para não confundir com produto de verdade). Se a unidade da nota for diferente da nossa, pede a **conversão de quantidade** — o vínculo e a conversão ficam **memorizados por fornecedor + código do produto na nota** (e código de barras, quando houver), então da 2ª nota em diante já vem preenchido.
    2. **➕ Criar produto novo** — abre o modal **"Criar produto a partir da nota"**: nome (vem pré-preenchido com o texto da nota, editável — o texto original fica guardado como "nome na nota"), **categoria** (obrigatória, da lista de Categorias de Estoque — é ela que diz se o produto controla estoque), categoria comercial (opcional, só para o que se vende), EAN e NCM (vêm do XML, editáveis), unidade + conversão, e controle de estoque (Segue a categoria / Controlar sempre / Nunca controlar). O produto **nasce de verdade no cadastro de Produtos** — não é mais um "item PCP solto": se a categoria for **Matéria-Prima ou Embalagem**, o insumo do PCP nasce **sozinho, automaticamente**, já ligado ao produto (não existe mais escolher "tipo do PCP" na conferência).
       - *(26/11/2026)* **O produto é criado NA HORA, ao confirmar.** Depois de preencher o modal e clicar em **Criar produto**, o app pergunta uma vez ("Vai criar **X** em Produtos, categoria **Y**, unidade Z. Fica no cadastro mesmo que você não salve a nota. Confirmar?"). Confirmou → o produto já existe no cadastro e o item da nota fica **vinculado a ele** (o fator de conversão digitado vai para a coluna Conversão). **Não precisa de aprovação de ninguém, nem senha, nem permissão extra.**
       - **Produto criado e nota não salva = o produto fica no cadastro** (de propósito). Se mudar de ideia, troque o vínculo do item; o produto não some sozinho — se não servir, inative/edite em **Produtos**.
       - **Nome que já existe:** se já houver produto com o mesmo nome (sem diferenciar maiúscula/minúscula), o app avisa "Já existe o produto X. Usar o existente neste item?" — **Usar existente** vincula o que já está no cadastro (o app **pergunta a conversão na hora** quando a unidade da nota é diferente da do produto — ver "Conversão pedida na hora" abaixo; o número digitado no formulário do produto novo **não** vale para o produto antigo), **Voltar** deixa você mudar o nome. Se o produto existente estiver **desativado**, vale a regra do próximo item. Clicar duas vezes seguidas **não cria dois produtos**: o segundo clique devolve o mesmo produto.
       - Se der erro (ex.: categoria que não existe mais), o modal **continua aberto com tudo o que você digitou**.
       - O produto recém-criado **já aparece na busca "Nosso produto"** dos outros itens, e a busca **recarrega a lista de produtos toda vez que é aberta** (um produto criado em outra nota ou em Produtos aparece sem precisar recarregar a página).
       - Fica registrado no histórico de auditoria (quem criou, a partir de qual nota e item).
    - **Produto DESATIVADO (26/11/2026):** a busca "Nosso produto" também mostra produtos **desativados**, mas **diferentes** (texto apagado e etiqueta "desativado"), para você saber que ele existe e não criar um duplicado. **Não dá para vincular um item a um produto desativado** enquanto ele não for **ativado**. Quem ativa é quem tem a permissão **Produtos → editar** (em **Produtos**, ou direto na conferência: ao escolher o produto desativado — pela busca ou pelo "Usar existente" — a tela pergunta "Este produto está desativado. Ativar para usar?" e, ao tocar em **Ativar e usar**, ativa o produto e só então vincula; quando a unidade da nota é diferente, a tela pede a conversão primeiro e **só ativa o produto depois de você confirmar a conversão** — **Cancelar**, em qualquer passo, não vincula nada e **não muda nada no cadastro**, o produto continua desativado); quem **não** tem essa permissão vê o aviso "Este produto está desativado. Peça a quem tem a permissão de Produtos (editar) para ativá-lo." e o item **não é vinculado** e precisa pedir a outra pessoa. O app **recusa também no servidor** (aviso "O produto X está desativado…"), então não adianta contornar pela tela; quando isso acontece (por exemplo, alguém desativou o produto enquanto você trabalhava), as **linhas recusadas ficam em vermelho, com a mensagem do produto desativado, e a tela rola até a primeira** — escolha o produto de novo para ativá-lo ou escolha outro. **Nota antiga não quebra (na maioria dos casos):** se o produto de uma nota já lançada foi desativado depois, dá para **reabrir, reconferir ou corrigir mantendo o mesmo produto** — a trava vale só para um vínculo **novo**. "Mesmo produto" = o produto **já gravado nesta nota**: o app reconhece quando o produto deixou registro na nota (entrada de estoque, mesmo que depois estornada, ou compra/custo lançado — inclusive produto que não controla estoque, quando a nota foi lançada com custo). A tela e o servidor usam exatamente o mesmo critério (a nota informa à tela quais produtos já estão gravados nela, então quem **não** tem a permissão de Produtos também consegue reconferir/corrigir esses). **Exceção conhecida:** produto que **não controla estoque** numa **entrada sem pagamento** (sem custo), ou item que ficou com quantidade zero, **não deixa nenhum registro** na nota — se esse produto for desativado depois, reabrir/corrigir mantendo-o é recusado ("O produto X está desativado…") até alguém com **Produtos → editar** ativá-lo de novo. A memória que o app guarda do fornecedor (sugestão automática) **não** conta como "já gravado": produto desativado só sugerido pela memória, numa nota que nunca o usou, continua exigindo ativação. Se o produto que o app **lembrou** do fornecedor (a sugestão automática) estiver desativado, ele vem marcado e também só entra depois de ativado (ou escolha outro).
    - **Conversão pedida na hora (26/11/2026):** ao escolher um produto **que já existe** (busca ou "Usar existente") cuja unidade é **diferente** da unidade do item na nota (ex.: nota em SC, produto em KG), o app abre "Conversão de quantidade — 1 SC = ? KG" e o número é **obrigatório** (aceita **12,5** ou **12.5**; milhar com ponto e vírgula decimal: **1.000,5** = 1000,5. Abaixo do campo o app mostra como **entendeu** o número ("= 1.000,5"). Atenção: **1.000** (ou 1,000) com um separador só e 3 dígitos é **ambíguo** — pode ser mil ou um — e é recusado com o aviso "digite 1000 para mil ou 1,0 para um". Número estranho — **1.5.0**, **1e3**, **12kg** — e valor fora do limite (menor que 0,0001 ou maior que 99.999.999,9999) também são recusados com aviso e não deixam confirmar. A mesma regra vale na coluna Conversão e no modal de criar produto). Unidades **iguais**: conversão 1, sem perguntar — unidades **equivalentes** contam como iguais (UN = UND = UNID = Unidade; KG = Quilo; G = GR; L = Litro; M = MT; CX = Caixa; PC = PÇ = Peça; PCT = Pacote), mas unidades de tipos diferentes continuam perguntando — caixa × unidade, **PCT × PC**, **LT × L** (em nota de alimento LT costuma ser "lata") e **M² / M³ × M**. O valor entra na coluna **Conversão de quantidade** do item (e é o que fica salvo por fornecedor + código). Trocar de produto nunca deixa a conversão do produto anterior valendo.
    - **Conversão fica salva por fornecedor + código:** o **fator de conversão** de cada item vinculado (ex.: 1 caixa = 10 kg) fica gravado junto com o produto na memória do fornecedor (fornecedor + código do produto na nota). Na próxima nota do mesmo fornecedor com o mesmo código, o produto **e** a conversão já vêm preenchidos. Vale em **gerar conta, registrar entrada e corrigir entrada**, para produto existente, recém-criado ou "usar existente". Trocar o produto ou a conversão numa nota nova **atualiza** essa memória (não cria uma segunda). **Só é gravada quando a nota tem o CNPJ do fornecedor:** nota sem CNPJ (ex.: lançamento manual sem CNPJ) **não** memoriza produto, conversão nem categoria — o vínculo e a conversão valem para aquela nota, mas a próxima nota do mesmo fornecedor não vem preenchida.
       - *(11/2026)* O NCM que vem do XML do fornecedor só é aproveitado se tiver 8 dígitos; se vier torto, o produto nasce **sem NCM** (a conferência nunca trava por isso) — complete depois na ficha do produto
    3. **🚫 Não é estoque** — motivos em pílula: **Serviço**, **Frete**, **Imposto/taxa**, **Consumo imediato**, **Imobilizado** (novo, 09/2026 — separa a compra de bem do imobilizado igual, freezer/painel/móveis, sem precisar cadastrar produto antes) ou **Outro** (exige uma explicação escrita).
  - **TODO item precisa de destino.** Em nota que não é NFS-e, cada item da nota tem que ter um dos três destinos acima. Enquanto sobrar item sem destino, o app **recusa** a conferência e mostra quais itens faltam. Item deixado em branco nunca soma estoque, nunca gera custo e nunca entra no histórico de compras.
  - A marcação "não é estoque" fica **registrada na nota**: motivo, explicação, **quem marcou e quando** — reabrindo a nota você vê tudo. Se depois o item receber um vínculo (reconferência ou correção), a marcação é **apagada** automaticamente. Item marcado **não** soma estoque nem custo (é isso que ele quer dizer), mas a decisão passa a ser rastreável em vez de invisível.
  - O sistema também **lembra a categoria da despesa escolhida por produto do fornecedor** (e por prestador, na NFS-e), mesmo sem vínculo de produto — na próxima nota do mesmo fornecedor a categoria já vem sugerida
  - **Entrada de estoque respeita a categoria do produto (09/2026):** produto de categoria que **não controla estoque** (ex.: Uso e Consumo) vira **só despesa** ao ser conferido — não soma quantidade nem mexe em custo médio, mas o histórico de compras (fornecedor/preço) é gravado do mesmo jeito. Produto de categoria que controla estoque continua somando normal. Produto sem categoria é tratado como "não controla" e o app avisa na tela para você conferir a categoria dele.
  - **NFS-e tem conferência simplificada**: serviço não vira estoque, então não há vínculo de produto nem conversão — é só conferir a categoria, as parcelas e gerar a despesa.
  - A nota vira **CONFERIDA** e fica ligada à conta criada
  - **O XML é salvo automaticamente no Google Drive da Contabilidade** (ver seção abaixo)
- **Cancelar entrada e refazer** (nota CONFERIDA): cancela a conta a pagar gerada e devolve a nota para conferência (com baixa registrada, é preciso estornar antes)
- **TODA nota conferida SOMA no estoque** (decisão do dono, 07/2026): ao gerar a conta, cada item com vínculo dá **ENTRADA automática no estoque** (do Produto do catálogo ou do insumo PCP, já na quantidade convertida pelo fator) e o **custo é recalculado pela regra das compras recentes** (Produto → custo manual; insumo → custo unitário usado nas receitas). **Como o custo é calculado (desde 08/2026):** é a **média das compras válidas mais recentes que cobrem o estoque atual** — parte-se da compra mais nova para a mais antiga, somando as quantidades até cobrir o estoque; a compra que fecha a conta entra **inteira**. Compras antigas que já saíram do estoque não puxam mais o custo para baixo. Se **não houver compra válida**, o custo é **mantido** (não zera). A compra também entra no **histórico de compras** do produto (fornecedor, nota, quantidade, custo). A movimentação aparece no Histórico de Estoque como "Entrada NF-e {número} — {fornecedor}". **Item sem vínculo não soma** — e desde 08/2026 não dá mais para deixar item em branco: ou vincula, ou marca como "não é estoque" com motivo (ver acima).
- **Cancelar entrada e refazer** também **estorna o estoque** (saída na mesma quantidade, na mesma operação) e **recalcula o custo pela regra das compras válidas restantes** (não "volta ao valor de antes": o custo passa a valer a média das compras recentes que ainda cobrem o estoque). Se não sobrar nenhuma compra válida, o custo é **mantido** e o app **avisa** para conferir o Custo Manual.

---

## Aviso de "custo fora da curva" e de embalagem com fator 1 (20/10/2026)

Antes de gravar, o app confere cada item vinculado e **abre um aviso** quando algo parece digitação errada. Vale em **Gerar conta**, **Registrar entrada (sem pagamento)** e **Corrigir entrada**.

- **Custo alto / custo baixo:** o custo por unidade nossa (valor do item da nota ÷ quantidade já convertida pelo fator) está **mais de 3 vezes acima** ou **menos de 1/3** do custo de referência do produto/insumo. A **referência é a mediana das últimas 5 compras válidas** do produto (dos últimos ~18 meses; a mensagem mostra a última compra e a data). Se o produto nunca foi comprado, usa o **custo do cadastro** ("Custo atual do cadastro"). Sem compra e sem custo no cadastro, **não há aviso de custo**.
- **Embalagem com fator 1:** a unidade da nota é de embalagem (caixa, fardo, pacote, bandeja, saco...), a nossa unidade é outra (kg, un...) e o fator ficou em **1** — ex.: "2 CX viraram 2 kg". O aviso pergunta quantos kg/unidades tem cada caixa. Se o produto já foi comprado antes nessa mesma embalagem com fator 1, o aviso não repete.
- **Itens fora da conta:** nota de serviço (NFS-e), item "não é estoque", item sem destino e item de valor zero (bonificação) não entram na checagem de custo. Produto **criado na hora** só recebe o aviso de embalagem. Em **Registrar entrada (sem pagamento)** só o aviso de embalagem aparece (essa entrada não mexe em custo). Em **Corrigir entrada** só são avaliados os itens que **mudaram** em relação ao que já estava lançado.
- **O que fazer:** **"Voltar e corrigir"** (nada é gravado — ajuste quantidade/fator e tente de novo) ou **"Confirmar mesmo assim"** (exige marcar "Conferi quantidade e conversão"). Confirmar **não muda nada no cálculo**: só autoriza gravar do jeito que está; o sistema registra no log quem confirmou, o item e o motivo.
- É uma **trava, não um bloqueio definitivo**: se a conferência do aviso falhar por instabilidade, a gravação segue normalmente.

---

## Corrigir produto/conversão de uma nota JÁ lançada (sem mexer no pagamento)

**O problema que isto resolve:** se a conferência foi feita com o **produto errado** ou a **conversão errada** (ex.: 1 caixa lançada como 1 kg em vez de 10 kg), o **custo do produto sai errado** — porque o custo é sempre *valor do item ÷ quantidade convertida*. Até 08/2026 o único conserto era "Cancelar entrada e refazer", que exige **estornar a baixa, cancelar a despesa e refazer o pagamento**. Aconteceu em julho/2026 e travou a correção do custo.

**Onde fica:** abra a nota (status **Despesa gerada** ou **Entrada registrada**) → ao lado do selo verde **"Estoque somado ✓"** aparece o botão **"Corrigir produto/conversão"**.

**O que a correção faz:**
- Deixa você trocar o **produto vinculado** e a **conversão de quantidade** de cada item (inclusive vincular um item que não tinha entrado, ou desvincular um que entrou errado). Também dá para **"Criar produto novo"** aqui, com o mesmo modal da conferência (categoria obrigatória, EAN/NCM, controle de estoque) — e com a mesma regra de **criar na hora, com confirmação**: o produto entra no cadastro assim que você confirma, antes mesmo de clicar em salvar a correção. Quem tem **só** `Pode_Corrigir_Entrada_Estoque` também consegue criar produto por este painel.
- Mostra, item a item, **como está hoje** (produto, quantidade e custo) e **como vai ficar**, além da diferença que entra ou sai do estoque.
- Ao confirmar: retira do estoque o lançamento errado, lança o certo e **recalcula o custo pela regra das compras recentes** do produto (a média das compras válidas mais recentes que cobrem o estoque — não é um simples "volta ao custo anterior"). Sem compra válida, o custo é mantido.
- A diferença de quantidade entra (ou sai) do **estoque de hoje**, com movimentação registrada no Histórico de Estoque ("Correção da entrada NF-e ..." e "Correção — retirada do lançamento errado ...").
- A **memória do de-para** do fornecedor é atualizada junto: a próxima nota daquele fornecedor já vem com a conversão certa.

**O que a correção NÃO faz (de propósito):**
- **Não altera o valor da nota nem da despesa.** O valor de cada item vem do XML; o formulário só diz *para onde* vai e *em que conversão*. Por isso o custo apenas se espalha pela quantidade certa.
- **Não mexe** na conta a pagar, nas parcelas, nas baixas/pagamentos.
- **Não muda a categoria de despesa** (isso alteraria o rateio e a DRE) — para trocar categoria, o caminho continua sendo "Cancelar entrada e refazer".
- Não vale para **NFS-e** (serviço não movimenta estoque) nem para nota **sem estoque aplicado** (nenhum item vinculado a produto/insumo).

**O custo cai ou sobe?** Depende do erro: se a conversão errada lançou **quantidade a menos**, o custo estava inflado e **cai** ao corrigir; se lançou **quantidade a mais**, o custo estava baixo demais e **sobe**. O total pago é sempre o mesmo.

**Notas antigas (conferidas antes de 27/07/2026)** também podem ser corrigidas (liberado em 08/2026). Elas foram lançadas por um registro mais velho do app e, por isso, não mostravam o selo "Estoque somado ✓" nem o botão. Agora o app lê esse registro antigo, o selo aparece e a correção funciona igual — a tela mostra um aviso em cinza explicando que a **conversão exibida foi reconstituída** pela quantidade que está somada hoje no estoque (confira item a item antes de confirmar). Depois de corrigida, a nota passa a usar o registro novo.

**Permissão:** exige **Pode_Corrigir_Entrada_Estoque** (permissão própria, separada de "Operar Contas a Pagar") — porque mexe em custo e estoque de mês já fechado.

### Nota que nunca somou estoque → "Lançar entrada de estoque"

Quando a conferência foi feita **sem vincular nenhum item** a produto/insumo, a nota vira só despesa e **não soma nada no estoque**. Nesse caso a nota mostra o selo cinza **"Sem entrada no estoque"** e o botão **"Lançar entrada de estoque"** (mesma permissão, mesma tela do corrigir, em modo de lançamento):

- Você vincula os itens que forem de estoque, informa a conversão e confirma; itens sem vínculo simplesmente não entram. Aqui a trava de "todo item precisa de destino" **não** vale — é o conserto de nota já lançada (inclusive nota antiga, de antes da trava), e exigir destino de tudo deixaria a nota velha sem saída. A marcação "não é estoque" pode ser usada normalmente e fica gravada igual.
- A conversão vem pré-preenchida pela **memória do de-para** do fornecedor, quando existir.
- A quantidade entra no **estoque de hoje** e o custo do produto passa a considerar essa compra. Despesa, parcelas e baixas continuam intocadas.
- Sem vincular nada, o app recusa (não existe "lançar entrada vazia").
- **Não aparece** em NFS-e (serviço não movimenta estoque). Em nota de despesa pura (combustível, material elétrico) o botão aparece, mas normalmente não há o que lançar.

---

## Quando a nota chega DEPOIS da despesa já lançada (Vincular a parcela existente)

Caso típico: um **contrato de serviço** (advogado, contador, manutenção) com **várias parcelas já lançadas na mão** em Contas a Pagar. A nota fiscal de cada mês só chega **depois** — às vezes depois de a parcela já ter sido paga. Se você "gerar a despesa" dessa nota, a dívida fica **duplicada**.

Para esse caso existe o caminho **"Vincular a parcela já lançada"** (em vez de "Gerar conta a pagar"):

- Você diz **de qual parcela** aquela nota é, e o sistema **anexa os dados fiscais NAQUELA parcela**. **Nenhuma despesa nova é criada** e o pagamento/baixa **não é mexido**.
- **Dá para vincular em parcela já PAGA** — é exatamente o caso de a nota chegar depois do pagamento.
- **Uma nota pode cobrir VÁRIAS parcelas**: você escolhe as parcelas e informa **quanto daquela nota vai em cada uma** (valor vinculado por parcela).
- A tela sugere as parcelas **do mesmo fornecedor da nota** (inclusive as pagas). Se o CNPJ não bater (fornecedor cadastrado diferente), use a **busca** — ela procura parcelas de **qualquer fornecedor** por descrição da despesa, número da nota ou nome do fornecedor.
- Cada parcela mostra o **saldo ainda disponível**: se outra nota já foi vinculada nela, só sobra a diferença. Não é possível vincular mais do que esse saldo, nem somar mais do que o valor da nota (vincular **menos** é permitido — vínculo parcial).
- A nota fica com status **VINCULADA** e continua sendo **documento fiscal completo** (XML, chave, valores) para o relatório de notas da contabilidade — nada é perdido nem escondido.

### Quando o valor não fecha (nota ≠ soma das parcelas)

O sistema **pergunta o que fazer** e só registra a sua escolha:

| Escolha | O que acontece |
|---------|----------------|
| **Nenhuma ação** | Só anexa a nota; a diferença fica **registrada** no vínculo, sem mexer em nada |
| **Ajustar a parcela** | O valor das parcelas **ainda não pagas** passa a ser o valor vinculado que você informou; o total da despesa e o status dela são recalculados. **Parcela já paga não é alterada** — o sistema avisa quais ficaram de fora |
| **Desconto** / **Acréscimo** | Só registra a **natureza** da diferença (mais a observação que você escrever), sem alterar valores |

> O vínculo e o eventual ajuste valem **só dentro do app**.

### Desvincular

Dá para **remover o vínculo** de uma parcela específica ou de todas. Removendo todas, a nota volta para **NOVA** (ou AGUARDANDO XML, se o XML ainda não tiver chegado) e pode seguir por qualquer caminho de novo.
**Atenção:** desvincular **não desfaz** o ajuste de valor que já tiver sido aplicado numa parcela — se precisar, corrija a parcela em **Contas a Pagar**.

> Enquanto a nota estiver vinculada a alguma parcela, o botão de **gerar despesa nova fica bloqueado** (é justamente o que evitaria a duplicidade). Desvincule antes, se for o caso.

---

## Registrar entrada (sem pagamento) — o TERCEIRO caminho da nota

Nem toda nota recebida representa uma dívida. Fornecedor manda **bonificação**, **amostra grátis**, **simples remessa/troca** ou material em **comodato** — a mercadoria entra no CNPJ, a nota precisa ficar guardada para a contabilidade, mas **não existe nada a pagar**. Para esses casos existe o botão **"Registrar entrada (sem pagamento)"** (nota com status NOVA), o terceiro caminho ao lado de "Gerar conta a pagar" e "Vincular a parcela já lançada".

**Quando usar cada motivo:**

| Motivo | Quando usar |
|--------|-------------|
| **Bonificação** | Mercadoria dada de graça pelo fornecedor (bonificação, brinde, doação) — CFOP 5910/6910 |
| **Amostra grátis** | Amostras para degustação/teste — CFOP 5911/6911 |
| **Simples remessa / troca** | Mercadoria em trânsito sem venda: remessa, troca, substituição em garantia, conserto — CFOP 5915/5916/6915/6916 |
| **Comodato** | Equipamento emprestado pelo fornecedor (freezer, máquina de café…) — CFOP 5908/6908 |
| **Outro** | Qualquer outra entrada que não gere pagamento |

**Detecção automática do motivo:** o sistema lê a **natureza da operação** da nota (ex.: "REMESSA EM BONIFICACAO") e os **CFOPs dos itens** e já **sugere o motivo** certo na tela (`motivoSugerido`). Se a natureza e o CFOP apontarem motivos diferentes, vale o que a **natureza** diz. Nota de venda/compra normal não recebe sugestão nenhuma.

**O que acontece ao registrar:**
- A nota vira **ENTRADA_REGISTRADA**, guardando o **motivo**, a **observação** (opcional), **quem** registrou e **quando**.
- **NÃO cria conta a pagar**, mas os itens **vinculados a um produto/insumo SOMAM no estoque** (decisão do dono, 07/2026): a mercadoria entrou de verdade, então a quantidade entra — **sem custo** (bonificação/amostra entra a custo zero; o custo do produto **não muda**, já que nada foi pago). O vínculo e o fator de conversão são os mesmos do "gerar conta" e ficam memorizados por fornecedor para as próximas notas. Item sem vínculo não soma — e, como na conferência, **todo item precisa de destino**: vínculo ou marcação "não é estoque" com motivo (NF-e; NFS-e é isenta).
- O **XML é salvo no Google Drive da Contabilidade** (pasta do mês), igual ao "gerar conta".
- Com o registro feito, **"Gerar conta a pagar" e "Vincular a parcela" ficam bloqueados** para essa nota (o app avisa o motivo e pede para desfazer antes, se for o caso).

**Desfazer:** o botão **"Desfazer registro"** volta a nota para **NOVA** (ou AGUARDANDO XML, se o XML ainda não chegou), limpa motivo/observação e **estorna do estoque o que a entrada tinha somado** — daí ela pode seguir por qualquer caminho de novo.

> Diferença para **Ignorar**: a nota ignorada é "não é nossa / não interessa". A entrada registrada é "**é nossa e entrou de verdade**, só não tem pagamento" — por isso ela ganha motivo, autor e data, e o XML vai para a pasta normal do mês na contabilidade (não para "Ignoradas").

---

## Manifestação do Destinatário — confirmar ou recusar a nota na Receita (08/2026)

Toda nota que um fornecedor emite contra o CNPJ da empresa pode receber uma **resposta oficial à Receita Federal**. Até 08/2026 o app só registrava a **Ciência da Operação** automática (neutra, só serve para liberar o XML). Agora existem as três manifestações que valem como posição da empresa:

| Botão na tela | O que envia | Quando usar |
|---|---|---|
| **Confirmar operação** (verde vazado) | Confirmação da Operação | A carga chegou, foi conferida e está tudo certo — é o "aceite" da mercadoria |
| **Não recebi a mercadoria** | Operação Não Realizada | A compra existiu, mas a mercadoria **não chegou ou foi recusada na entrega** (carga avariada, pedido cancelado, devolvida ao motorista) |
| **Não reconheço esta nota** | Desconhecimento da Operação | A nota veio contra o nosso CNPJ **sem nenhuma compra nossa** — não houve pedido, entrega nem combinação com esse fornecedor |

**Onde ficam os botões:**
- **Nota NOVA (conferência):** "Confirmar operação" e "Não recebi / Não reconheço" ficam na barra de ações, ao lado de "Gerar Conta a Pagar", "Registrar entrada" e "Ignorar nota". Só aparecem enquanto a nota **ainda não foi manifestada**.
- **Nota já lançada** (Despesa gerada / Vinculada / Entrada registrada): aparece só **"Confirmar operação"**, como *fallback* — é o caminho quando a confirmação automática do lançamento não saiu. **Recusar não é oferecido aqui**: nota que já virou despesa/estoque não deve ser recusada sem antes desfazer o lançamento.

**A justificativa (só nas recusas):** a SEFAZ exige de **15 a 255 caracteres**. A tela mostra o contador e **mantém o botão travado** até o texto chegar aos 15 — com o aviso "Faltam X caracteres". A Confirmação da Operação **não** pede justificativa.

**Confirmação em dois passos:** nem a confirmação nem a recusa são enviadas no primeiro clique. O botão "Revisar e confirmar" / "Revisar e recusar" abre um bloco dentro da própria tela repetindo em português o que vai ser enviado (tipo da manifestação e número da nota); só o botão "Sim, ..." envia de verdade. Não existe janelinha do navegador — é tudo na tela, porque o ato é irreversível.

**É definitivo.** Manifestação enviada e aceita pela SEFAZ **não tem botão de desfazer no app**. Se for só engano de conferência, o caminho certo é outro:
- Nota que não se quer lançar agora → **Ignorar nota** (não fala nada com a Receita, e dá para reativar).
- Bonificação, amostra, troca, comodato → **Registrar entrada (sem pagamento)**.
- Produto ou conversão errados em nota já lançada → **Corrigir entrada de estoque**.

**Se a SEFAZ recusar o evento** (prazo vencido, nota já manifestada, chave não encontrada) ou se a comunicação falhar, o app mostra o motivo em **mensagem vermelha** e a nota **continua exatamente como estava** — nada é marcado como recusado/confirmado por conta própria. Só o aceite da SEFAZ muda o status na tela.

**A tentativa que não passou fica registrada — e aparece na hora.** Quando a SEFAZ recusa o evento, a nota **continua aberta** na tela e surge ali mesmo uma tarja âmbar discreta com as tentativas que não foram aceitas: tipo, data e o motivo devolvido. Não é preciso reabrir a nota nem consultar o banco para entender por que a recusa não foi. A tarja fica guardada: reabrindo a nota depois, ela continua lá. Nota sem tentativa frustrada não mostra tarja nenhuma. Como a tentativa negada deixa a nota **como estava** (em regra, NOVA), a tarja aparece tanto na tela de conferência quanto no detalhe.

**Quando a SEFAZ está fora do ar** (falha de comunicação, e não uma recusa), o painel **não se fecha**: a justificativa que você digitou continua escrita, para você tentar de novo sem redigitar. A tarja âmbar então mostra "a SEFAZ não respondeu". Reenviar exige passar de novo pela tela de confirmação — o ato continua sendo irreversível.

**Como a nota fica depois:**
- **Recusada:** status **RECUSADA**, com o selo vermelho dizendo **qual** recusa foi ("Operação não realizada" ou "Desconhecimento"). Cai no chip **"Recusadas"**. Abrindo a nota, uma faixa vermelha mostra a **justificativa enviada**, o **protocolo** devolvido pela Receita, **quem** recusou e **quando**. Nota recusada **não gera despesa nem entrada de estoque**.
  - **Se o fornecedor cancelar a nota depois de você recusá-la**, o status passa a ser **CANCELADA PELO EMITENTE** (é o fato mais recente, e verdadeiro). Mesmo assim a nota **continua aparecendo na aba "Recusadas"**, e a faixa vermelha com a sua recusa continua lá dentro — porque a prova de que a empresa recusou não pode sumir da aba onde você vai procurá-la. É por isso que nessa aba pode aparecer nota com etiqueta de cancelada: as duas coisas aconteceram.
  - **Não precisa abrir a nota para reencontrar a sua recusa:** na própria lista, o selo vermelho da recusa ("Operação não realizada" / "Desconhecimento") fica **ao lado** da etiqueta de situação, nunca no lugar dela. Então o card mostra as duas coisas de uma vez — por exemplo **"Cancelada pelo emitente"** + **"Desconhecimento"**. Na nota que só foi recusada (sem cancelamento), o card mostra **"Recusada"** + qual recusa foi: a etiqueta diz a **situação**, o selo diz **o que a empresa respondeu à Receita**.
- **Confirmada:** ganha o selo verde-menta **"Confirmada ✓"** ao lado do status normal, e uma faixa verde discreta no detalhe com data, autor e protocolo.

**Confirmação automática ao lançar:** ao **gerar a despesa**, **vincular a parcela** ou **registrar a entrada sem pagamento**, o sistema já tenta enviar a Confirmação da Operação sozinho. Se não conseguir (SEFAZ fora do ar, por exemplo), aparece um **aviso amarelo** dizendo que a confirmação automática não saiu — e o botão "Confirmar operação" continua disponível no detalhe da nota para fazer na mão.

**Permissão:** recusar exige **`Pode_Recusar_Nota_Fiscal`** (permissão própria, marcada como perigosa, **desligada por padrão**; fica em Administração → Usuários → Permissões → Financeiro, logo abaixo de "Corrigir Entrada de Estoque"). **Só se concede no interruptor individual, pessoa a pessoa.** Nenhum atalho liga esta permissão: os perfis rápidos (inclusive "Escritório / Financeiro") e o "Marcar tudo" da seção nunca a ligam. E ela é **revogada** quando se aplica um perfil rápido ou se usa o "Limpar" da seção — ou seja, os atalhos só sabem desligar. Se alguém aplicar um perfil num usuário que já podia recusar, a permissão cai e precisa ser religada na mão, de propósito: recusar é irreversível e não tem estorno, diferente das demais permissões do financeiro. **Confirmar não exige permissão extra** — quem já opera as Notas Recebidas pode confirmar.

### O que mais é bom saber

- **Prazo da Receita.** A SEFAZ tem prazo para aceitar a manifestação de uma nota. Passando esse prazo ela **recusa o evento**, e o motivo devolvido pela própria Receita aparece na tela — não é o app que trava. Por isso, quando a mercadoria não chega ou a nota não é nossa, manifeste **assim que descobrir**, não semanas depois.
- **Notas que não aceitam manifestação** (o app avisa "Esta nota não aceita manifestação do destinatário"): **NFS-e** (nota de serviço vive em outro ambiente, que não tem manifestação do destinatário), nota **lançada manualmente** no app (não existe na SEFAZ) e nota já **cancelada pelo emitente**.
- **Recusar nota já lançada é bloqueado de propósito.** O app **não desfaz nada sozinho**: se a nota já virou despesa, já está anexada a uma parcela ou já foi registrada como entrada sem pagamento, a mensagem diz o que fazer antes ("Cancelar entrada e refazer", "Desvincule", "Desfazer registro"); nota **ignorada** precisa ser reativada. Isso evita o pior cenário — recusar na Receita uma nota cuja despesa continua aberta no financeiro.
- **Toda tentativa fica registrada** — inclusive as que a SEFAZ recusou e as que nem saíram por falha de comunicação. O detalhe da nota guarda o histórico com data, autor, código e motivo devolvidos pela Receita: uma recusa negada pela SEFAZ não some sem deixar rastro.
- **Nota recusada NÃO vai para a contabilidade.** Diferente de "dar entrada" e de "ignorar", a recusa **não** manda o XML para a pasta do mês no Google Drive — a nota não é da empresa (ou a mercadoria não entrou), então não faz parte do movimento do mês. A **Ciência da Operação automática** também deixa de ser enviada para notas recusadas.
- **Acento na justificativa.** O layout da SEFAZ não aceita acento, travessão nem emoji nesse campo, e o app tira isso sozinho antes de enviar: você digita "Mercadoria não chegou" e a Receita recebe "Mercadoria nao chegou". É por isso que a justificativa aparece sem acento no histórico — não é erro de digitação.
- **Clique repetido não manda duas vezes.** Enquanto o envio está em andamento, um segundo clique recebe "Já existe um envio desta manifestação em andamento"; depois de aceita, a nota responde "Esta nota já foi manifestada como … em dd/mm/aaaa". A própria SEFAZ também recusaria o evento repetido.

---

## Devolução ao fornecedor — emitir a NF-e de devolução de compra (12/2026)

Para quando a mercadoria comprada **volta para o fornecedor** (veio a menos, avariada, errada...). Quem emite a nota é a **Hardt**: é uma nota de **saída**, com o fornecedor como destinatário. Fica **dentro da nota aberta**, na seção **"Devolução ao fornecedor"** (tanto na conferência quanto no detalhe).

**Não confundir** com a devolução de **cliente** (conferência do Caixa / aba Devoluções) — aquele fluxo não mudou.

**Vale até 31/12/2026 (Simples Nacional).** A regra desta nota (CSOSN 900) foi aprovada pela contabilidade (Kontisa) só para o Simples. A partir de **01/01/2027**, quando a Hardt passa ao regime normal, o app **recusa** a prévia e a emissão com a mensagem "Devolução a fornecedor no regime normal (a partir de 01/01/2027): aguardando a regra da contabilidade. A nota não foi emitida." — nada é gravado nem enviado à SEFAZ, e o botão Emitir fica travado. Só volta a emitir quando a contabilidade passar a regra nova e ela for programada. **Consultar, baixar DANFE/XML e cancelar** devoluções já emitidas continuam funcionando normalmente. Se o Clippy for perguntado sobre emitir essa devolução em 2027: ainda não é possível, é preciso aguardar a contabilidade.

### Quando a seção aparece
- Só em **NF-e** (não em NFS-e) que tenha o **XML completo** salvo.
- O botão **"Emitir devolução"** só aparece para quem tem `Pode_Emitir_NF` (ou admin). Quem não emite só vê a seção quando já existe alguma devolução daquela nota.
- O botão fica travado, com o motivo escrito ao lado, quando: a nota está **cancelada pelo emitente**, **recusada** ou **ignorada** (reative antes); o XML não está no servidor; a nota foi lançada à mão (sem chave); há uma devolução dela **em processamento**; ou **tudo já foi devolvido**.

### Como emitir
1. Abra a nota e toque em **Emitir devolução**.
2. Informe a **quantidade a devolver** de cada item (parcial ou total; há os botões **Devolver tudo** e **Zerar**). A tela mostra quanto veio na nota e quanto **já foi devolvido**; não deixa passar do saldo.
3. Confira o **CFOP**: o padrão é **5201** (fornecedor de SC) ou **6201** (outro estado) — compra para industrialização. Troque para **5202/6202** quando a mercadoria era para revenda. Se a compra tinha **substituição tributária (ST)**, o app avisa que pode ser 5411/6411 — quem decide é a contabilidade.
4. Escreva o **motivo da devolução** (obrigatório, ex.: "mercadoria faltante na entrega"). Ele sai na nota.
5. Confira a **prévia** (valor dos produtos, base de ICMS, ICMS, ST e IPI devolvido quando houver, total e o texto que vai na nota) e os **avisos** amarelos.
6. Toque em emitir e confirme. A tela diz se o ambiente é **HOMOLOGAÇÃO** (teste, sem valor) ou **PRODUÇÃO**.

### O que o app calcula sozinho (regra fechada com a contabilidade)
- Itens, quantidades, valores, NCM e unidades copiados da nota de compra.
- **ICMS**: CSOSN 900, destacando **na proporção devolvida**, com a mesma base e a mesma alíquota da nota de origem. Se a compra não tinha ICMS destacado, a devolução sai sem destaque (o app não inventa).
- **IPI** só quando a compra tinha valor de IPI; **ST** só quando a compra tinha ST.
- **Sem** IBS/CBS, **sem** pagamento (nota sem cobrança) e sem frete.
- Referência à nota de compra (chave de acesso) **no cabeçalho da nota** — nunca item a item: a SEFAZ recusa a devolução a fornecedor com a referência por item (erro 321 na homologação). Isso vale só para a devolução ao fornecedor; o interruptor **"referência por item"** das Configurações não a afeta.

### Depois de emitir
Cada devolução fica na lista **"Devoluções a fornecedor desta nota"**, com a situação:

| Situação | O que significa |
|---|---|
| **Processando** | Enviada; aguardando a SEFAZ. Toque em **Consultar**. Enquanto estiver assim, não dá para emitir outra da mesma nota |
| **Autorizada** | Valeu. Botões **DANFE**, **XML**, **Consultar** e **Cancelar** |
| **Rejeitada** | A SEFAZ/Focus recusou — o motivo aparece em vermelho. Corrija e emita de novo |
| **Cancelada** | A quantidade volta a ficar disponível para devolver |

- **A conexão caiu durante o envio?** A devolução fica **Processando**: não emita de novo, toque em **Consultar**. Se a nota não tiver chegado, o Consultar libera um novo envio depois de 5 minutos.
- **Antes de reenviar uma devolução rejeitada**, o app confere na Focus se o envio anterior não passou.
  - **"A Focus já tem a nota do envio anterior"**: nada novo foi emitido; vale a nota que aparece na lista, com as quantidades daquele envio.
  - **"Não foi possível conferir na Focus o envio anterior"** (a tela mostra **"Este envio não foi feito"**): nada foi emitido nem alterado; tente de novo em instantes.
- **Cancelar**: justificativa de 15 a 255 caracteres; a SEFAZ só aceita dentro do prazo (em regra 24 horas).
- **O app NÃO manda e-mail ao fornecedor.** Se ele pedir o XML (a Seara pede, na observação da nota), baixe e envie você mesmo.
- **O app NÃO mexe no estoque nem no Contas a Pagar** por causa da devolução: os dois acertos continuam manuais.
- O XML da devolução autorizada em produção entra no **ZIP de XMLs** de Notas Fiscais, com o nome `...-devolucao-fornecedor-entrada-<nº da nota de compra>`.

---

## Salvamento automático do XML na Contabilidade (Google Drive)

Ao **dar entrada** numa nota (gerar a conta a pagar), **registrá-la como entrada sem pagamento** ou **ignorá-la**, o sistema **salva o XML sozinho no Google Drive**, na pasta da contabilidade organizada por mês — sem precisar baixar e arrastar nada. Vale para **NF-e e NFS-e**.

**Como organiza (pela data de EMISSÃO da nota):**

```
Envio Contabilidade
  └── "Julho 2026"            ← pasta do mês (criada sozinha se ainda não existir)
        └── "XML de Julho"     ← subpasta de XML (reaproveita a existente ou cria)
              ├── {chave} - Nota {número} - {Fornecedor}.xml   ← nota dada entrada
              └── Ignoradas/    ← XML das notas ignoradas
```

- **Nome do arquivo:** chave de acesso + número da nota + nome do fornecedor.
- **Nota ignorada** → o XML vai para a subpasta **"Ignoradas"** dentro da pasta de XML do mês.
- **Não duplica:** se o mesmo XML já estiver lá, o sistema não sobe de novo.
- **Nunca trava a operação:** se o Drive estiver fora do ar ou a nota não tiver XML, a entrada acontece normalmente e o problema fica só no log (`[GoogleDrive] ...`).
- Os arquivos ficam **na conta Google do dono** (autorização OAuth feita uma vez), no Drive dele.

**Configuração:** as credenciais do Google ficam em `app_configs` (chave `gdrive_config`: `ativo`, `clientId`, `clientSecret`, `refreshToken`, `envioContabilidadeId`). Para desligar temporariamente, basta `ativo: false`.

---

## Configuração da captura

- **Configurações → Notas Fiscais**: instalar o certificado digital A1 (obrigatório) e ligar/desligar **separadamente** a captura de **NF-e (SEFAZ)** e a de **NFS-e (Ambiente Nacional)** — as duas usam o mesmo certificado
- Sem certificado instalado ou com a captura desligada, o robô simplesmente não consulta (nada quebra)
- **Cadência das consultas automáticas:** o robô consulta a cada **3 horas** por padrão (configurável em `app_configs.sefaz_intervalo_horas`, mínimo ~1h). A SEFAZ só permite ~1 consulta por hora — consultar demais causa o bloqueio de 1h15 (cStat 656). Por isso o sistema tem uma **trava de segurança**: nunca consulta (nem o robô, nem os botões) antes de passar o intervalo, o que **evita o bloqueio** e deixa **folga para as consultas manuais** (Consultar agora / Buscar pela chave). No topo da tela aparece a **"Próxima consulta automática: HH:MM"**
- "Consultar agora" e "Buscar pela chave" usam o piso de ~1h (forçam a consulta se a SEFAZ já liberou); se ainda estiver no intervalo, mostram até quando esperar (e a busca por chave permite **agendar**)
- Se mesmo assim a SEFAZ bloquear (erro 656) ou o ambiente nacional pedir pausa (HTTP 429), o sistema pausa sozinho por 1h15 e mostra até quando

---

## Permissões necessárias

| Permissão | Efeito |
|-----------|--------|
| `Pode_Acessar_Notas_Recebidas` | Ver a caixa de entrada, detalhes e XML |
| `Pode_Baixar_Contas_Pagar` | Gerar conta, **vincular/desvincular a parcela já lançada**, **registrar/desfazer entrada sem pagamento**, ignorar/reativar, cancelar entrada e "Consultar agora" |
| `Pode_Corrigir_Entrada_Estoque` | **Corrigir produto/conversão de nota já lançada** — ajusta estoque e custo sem mexer na despesa, nas parcelas nem nos pagamentos |
| `produtos.edit` (Produtos → editar) | **Ativar um produto desativado** para poder vinculá-lo a uma nota (rota `PATCH /api/produtos/:id/status`, a mesma da tela de Produtos). Sem ela o app responde 403 e a nota continua recusando o vínculo com o produto desativado |
| *(criar produto pela nota)* | O botão **Criar produto** (rota `POST /api/notas-entrada/:id/criar-produto`) exige **acesso à tela de Notas Recebidas** (`Pode_Acessar_Notas_Recebidas`) **e** mais uma destas duas: `Pode_Baixar_Contas_Pagar` **ou** `Pode_Corrigir_Entrada_Estoque` (admin passa em tudo) — é o mesmo ato que a conferência e o painel de correção já faziam; **não existe permissão nova**. Sem o acesso à tela, ou sem nenhuma das duas, o app recusa (403) |
| `Pode_Recusar_Nota_Fiscal` | **Recusar a nota na Receita** (Operação não realizada / Desconhecimento). Sem ela, o botão vermelho nem aparece. **Confirmar a operação NÃO exige esta permissão** — basta `Pode_Baixar_Contas_Pagar` |
| `Pode_Emitir_NF` | **Devolução ao fornecedor**: ver a prévia, emitir, consultar e cancelar a NF-e. Ver a lista e abrir DANFE/XML dessas devoluções basta `Pode_Acessar_Notas_Recebidas`. O agente de IA nunca emite nem cancela |
| `configuracoes.edit` | Ligar/desligar as capturas e instalar o certificado |
| `admin` | Tudo acima |

---

## Depende de / Interfere em

- **Configurações → Certificado Digital** — sem certificado A1 válido não há captura (nem NF-e nem NFS-e)
- **Contas a Pagar** — a conta gerada aparece lá com origem NF-e/NFS-e
- **Fornecedores** — fornecedores/prestadores novos são criados automaticamente pelo CNPJ da nota
- **Produtos** e **PCP → Itens** — o de-para liga itens da NF-e aos produtos do catálogo ou a itens PCP criados na hora; é ele que faz a nota **somar no estoque** ao ser conferida (com custo no "gerar conta"; sem custo no "registrar entrada")
- **Estoque → Histórico** e **PCP → Estoque** — cada entrada/estorno de nota aparece lá como movimentação ("Entrada NF-e ..." / "Estorno entrada NF-e ..."); a correção de produto/conversão aparece como "Correção — retirada do lançamento errado ..." seguida de "Correção da entrada NF-e ..."

---

## Arquivos no código

| Caminho | Papel |
|---------|-------|
| `backend/services/sefazDfeService.js` | Robô de captura de NF-e na SEFAZ (Distribuição DF-e + Ciência da Operação 210210 automática) + busca pontual por chave (`buscarPorChave`) + **`manifestar()`**: Confirmação (210200), Desconhecimento (210220) e Operação não Realizada (210240) — só grava na nota quando a SEFAZ ACEITA (cStat 135/136) |
| `backend/prisma/schema.prisma` | `NotaEntrada.manifestacao*` (o que ficou valendo) e **`NotaEntradaManifestacao`** (histórico de TODA tentativa, aceita ou não) |
| `backend/services/nfseAdnService.js` | Robô de captura de NFS-e no Ambiente de Dados Nacional (ADN) + espelho DANFSE |
| `backend/routes/notasEntrada.js` | Rotas da API (listar com filtro de tipo/período, detalhar, XML, DANFE/DANFSE, gerar conta com categoria por item + rateio, **parcelas-compativeis / vincular-parcelas / desvincular-parcelas**, **registrar-entrada / desfazer-entrada** (entrada sem pagamento), **avaliar-custo** (prévia do aviso de custo fora da curva; o mesmo aviso trava gerar-conta, registrar-entrada e corrigir-entrada-estoque com HTTP 409 até vir `confirmarCustoForaDaCurva`), **manifestar** (Confirmação da Operação / Operação Não Realizada / Desconhecimento), ignorar, consultar agora, **importar-xml** e **lancar-manual**) — dispara o salvamento do XML no Drive ao dar entrada/registrar/ignorar |
| `backend/services/devolucaoFornecedorNfeService.js` + `nfeOrigemParser.js` | NF-e de devolução a fornecedor: lê os impostos do XML de compra, calcula a proporção devolvida, controla o saldo por item e emite/consulta/cancela na Focus (rotas `/:id/devolucao-fornecedor...`) |
| `frontend/src/pages/Financeiro/DevolucaoFornecedor.jsx` | Seção "Devolução ao fornecedor" dentro da nota |
| `backend/services/custoForaDaCurvaService.js` | Regra do aviso de custo fora da curva / embalagem com fator 1 (referência = mediana das últimas 5 compras) — só leitura, compartilhado com Contas a Pagar |
| `backend/services/googleDriveService.js` | Salva o XML da nota no Google Drive da Contabilidade (pasta do mês por emissão; subpasta "Ignoradas"); credenciais OAuth em `app_configs.gdrive_config` |
| `backend/services/danfeHtmlService.js` | Monta o HTML da DANFE simplificada (função pura) a partir do XML da NF-e |
| `backend/routes/configNotas.js` | Certificado digital + liga/desliga das capturas (NF-e e NFS-e) |
| `frontend/src/pages/Financeiro/NotasRecebidas*` | Telas do módulo |
