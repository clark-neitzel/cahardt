---
aba: Clientes
rota: /clientes
permissao: clientes (view)
---

# Clientes

## O que é

Cadastro completo de clientes da empresa — **o cadastro agora é 100% do app**. Permite cadastrar cliente novo com busca automática de dados pelo CNPJ, consultar, filtrar, editar todos os dados de cada cliente e realizar ações em lote como reatribuir vendedor, mudar dia de entrega ou dia de venda.

---

## O que dá pra fazer aqui

- **Cadastrar cliente novo** (botão "Novo Cliente" no topo da lista): digitando o CNPJ, o app busca automaticamente razão social, nome fantasia, endereço, telefone e e-mail na Receita Federal e a **Inscrição Estadual na SEFAZ** (via certificado digital do app). Tudo pode ser conferido/editado antes de salvar
- Listar clientes com filtros de **cidade (uma ou várias de uma vez)**, vendedor, dia de entrega, dia de venda e, em **Mais filtros**, condição de pagamento, condição permitida, tempo sem vendas, perfil, WhatsApp, regime tributário e cadastro a corrigir; a busca por texto (nome, CNPJ, cidade, bairro, telefone) fica ao lado
- Alternar entre clientes Ativos e Inativos (botão de dois lados **Ativos | Inativos** ao lado da busca)
- Ver de relance o que está filtrado: cada filtro ligado — e também o texto digitado na busca (*Busca: texto*) — vira uma **etiqueta verde com ✕** (tira só aquele) e há o link **Limpar tudo**; o total "N clientes encontrados" fica ao lado
- Selecionar clientes em lote e atualizar: vendedor, dia de entrega, dia de venda e formas de atendimento
- Abrir o popup de inadimplência do cliente (valores vencidos, parcelas em aberto)
- Entrar no detalhe do cliente para editar o cadastro completo (inclusive razão social, CNPJ e endereço)
- **Ver a carteira no mapa** (botão **Mapa** no cabeçalho da tela, ao lado de Saúde GPS): todos os clientes com GPS como pinos, coloridos por dia de entrega/venda, categoria, vendedor, WhatsApp ou cidade; lista de vizinhos atendidos em dias diferentes; e edição rápida de dia de entrega, dia de venda, categoria, vendedor e WhatsApp sem sair do mapa. Aparece para quem vê a tela de Clientes (não exige `clientes.edit`). Manual próprio: [mapa-clientes.md](mapa-clientes.md)

---

## Como fazer (passo a passo real)

### Buscar um cliente
1. Abra a aba Clientes
2. Use o campo de busca (por nome, cidade ou CNPJ)
3. Use os filtros à vista (**Cidade**, Vendedor, Dia de entrega, Dia de venda) e, se precisar de mais, abra **Mais filtros** (condição, tempo sem vendas, perfil, WhatsApp, regime, cadastro a corrigir). No celular os filtros ficam atrás do ícone de funil
4. Para ver só uma região: abra **Cidade**, marque uma ou mais cidades (dá para buscar digitando; o número ao lado de cada cidade é quantos clientes ela tem) e use a opção **Sem cidade** (em "Cadastro incompleto") para achar cadastros sem cidade preenchida

### Ver inadimplência
1. Localize o cliente na lista
2. Clique no ícone de alerta (triângulo vermelho) na linha do cliente
3. O modal abre com total vencido, parcelas e detalhes de cada nota

> **Corrigido em 08/2026 — o selo estava escondendo devedor.** O selo de inadimplente da lista e o popup ignoravam os títulos de pedidos **faturados aqui no app** (que são a maioria hoje): o cliente devia e aparecia limpo, e a venda a prazo não era barrada. Agora esses títulos contam, então **mais clientes aparecem marcados** — e o mesmo número passa a valer no bloqueio de venda (aba Pedidos). Continuam **fora** da conta: pedido cancelado/excluído e especial já pago em dinheiro na entrega que só aguarda a conferência do Caixa.

### Cadastrar um cliente novo (ou fornecedor)
1. Na lista de clientes, clique em **Novo Cliente** (botão verde no topo — precisa da permissão `clientes.edit` ou admin)
2. Escolha o tipo de cadastro: **Cliente**, **Fornecedor** ou **Cliente + Fornecedor**. Fornecedor vai para a lista de Fornecedores (usada no Contas a Pagar e Notas de Entrada); "Cliente + Fornecedor" grava nos dois lugares
3. Digite o CNPJ. Assim que ele fica completo e válido, o app consulta a Receita Federal e a SEFAZ e preenche razão social, fantasia, endereço, telefone, e-mail e Inscrição Estadual automaticamente. Se aparecer "CNPJ não encontrado nas bases públicas", normalmente é empresa aberta há pouco tempo (ainda não consta nas bases gratuitas) — preencha os dados na mão; se aparecer "serviços da Receita indisponíveis", o problema é a consulta fora do ar, tente de novo depois
4. Confira/edite os campos (todos são editáveis). Endereço completo é obrigatório para emitir NF-e depois. CNPJ/CPF é **obrigatório** e o dígito verificador é validado
4a. **Nome conforme o documento (11/2026):** **CPF** exige **nome e sobrenome** (pelo menos duas palavras, ex.: *Maria Silva*); **CNPJ** exige **razão social e nome fantasia**. Se faltar, o cadastro é recusado com "CPF exige nome e sobrenome (ex.: Maria Silva)" ou "CNPJ exige razão social e nome fantasia". Vale para todos os tipos (cliente, fornecedor, cliente + fornecedor)
4b. **WhatsApp (campo Celular)** — vira **campo obrigatório em cadastro de cliente quando a exigência estiver LIGADA** na tela Pendências de WhatsApp (é o mesmo interruptor do bloqueio de envio de pedido; ele vem desligado de fábrica). **Enquanto estiver desligado, o cadastro continua salvando sem o número, como sempre foi.** É por esse número que sai a confirmação do pedido, o boleto/PIX e a cobrança, e é como o escritório fala com o cliente quando o vendedor falta. Com a exigência ligada, antes de salvar o app ainda **pergunta ao WhatsApp da empresa se o número existe** (é uma consulta — **nenhuma mensagem é enviada ao cliente**): se a resposta for que não existe, o cadastro é recusado com "Esse número não tem WhatsApp. Confira com o cliente."; se não der para perguntar na hora (WhatsApp da empresa fora do ar), **o cadastro salva normalmente** e fica marcado como "não deu para perguntar". Cadastro que é **só fornecedor** nunca pede WhatsApp
5. Clique em **Cadastrar**. Para cliente, o código sequencial é gerado automaticamente e a tela abre no detalhe; fornecedor puro leva à tela de Fornecedores
6. Também funciona com CPF (pessoa física), mas aí não há busca automática — preencha manualmente
7. **Não duplica**: se o documento já existir (como cliente ou como fornecedor), o app avisa e oferece abrir o cadastro existente

### Editar um cliente
1. Clique na linha do cliente para abrir o detalhe (`/clientes/:uuid`)
2. Navegue pelas sub-abas: Cadastro, Admin ou Histórico
3. Edite os campos desejados e clique em **Salvar Alterações** — tudo fica gravado no app
4. No card "Informações do Cadastro" há o botão **Atualizar pela Receita/SEFAZ**: re-consulta o CNPJ e preenche o formulário com os dados atuais (endereço novo, IE etc.) — nada é salvo até clicar em Salvar
5. No card **Pessoas do WhatsApp**, clique em **Adicionar pessoa**, preencha o nome e o WhatsApp (papel e nota são opcionais) e confirme. Para corrigir, use o lápis. Para tirar uma pessoa que foi anotada errada, use a lixeira e confirme — isso não apaga o celular do cadastro

### Alterar dados em lote
1. Marque o checkbox de um ou mais clientes
2. Um botão de "Ações em lote" aparece no topo
3. Escolha o campo para alterar: **É cliente** (Sim/Não — desativa/reativa o lado cliente), **É fornecedor** (Sim/Não — liga/desliga o espelho na lista de Fornecedores; exige CNPJ/CPF no cadastro), vendedor, dia de entrega, dia de venda ou formas de atendimento
4. Confirme — o sistema atualiza todos os selecionados de uma vez ("Não alterar" mantém como está)

### Desativar / reativar clientes em lote
1. Filtre quem quer desligar (ex.: Tempo sem Vendas "de 180 até em branco" ou "Nunca comprou") e marque os checkboxes (o "selecionar todos" pega a página atual — aumente o "Exibir por página" para pegar mais de uma vez)
2. Na barra de seleção, clique em **Desativar** (vermelho) e confirme
3. Só o LADO CLIENTE é desligado: o cadastro continua no sistema (e como fornecedor, quando for o caso), histórico e cobranças em aberto preservados; eles somem das listas de venda, rota e dashboards
4. Para voltar atrás: botão **Inativos** (ao lado da busca) → selecionar → botão **Reativar** (verde)
5. Exige a mesma permissão de edição de cadastro (`clientes.edit`/admin)

---

## Filtros disponíveis

| Filtro | Descrição |
|--------|-----------|
| Busca | Nome fantasia, razão social, CNPJ, cidade, bairro ou telefone. **Fica guardada**: ao sair da tela e voltar (ou reabrir o app), o texto digitado continua lá. Enquanto houver texto, aparece a etiqueta *Busca: …*; para tirar, use o ✕ da etiqueta ou **Limpar tudo** |
| **Cidade** (à vista, desde 12/2026) | **Várias cidades de uma vez**, com busca (sem precisar de acento) e o total de clientes ao lado de cada cidade (conforme a aba Ativos/Inativos e a sua carteira — vendedor sem acesso a "todos os clientes" só vê as cidades dos próprios clientes). Em **Cadastro incompleto → Sem cidade** aparecem os cadastros sem cidade. Dá para misturar (ex.: Joinville + Sem cidade). **Grafias diferentes da mesma cidade (maiúsculas, sem acento, espaço sobrando — ex.: Joinville, JOINVILLE, joinville) contam juntas**: aparecem numa linha só no menu e marcar a cidade traz todas elas. O rodapé do menu tem **Limpar** e quantas estão marcadas. A escolha fica guardada por usuário; se uma cidade guardada deixar de existir, ela continua filtrando e aparece na etiqueta para você poder tirar |
| Vendedor | Filtra por vendedor responsável. A lista traz também os **vendedores inativos** (quem saiu da empresa), no fim, marcados com "(inativo)" — assim dá para achar os clientes que ficaram no nome dele. Já a reatribuição em lote ("Novo Vendedor") só oferece vendedor ativo |
| Dia de Entrega | Dia da semana em que o motorista entrega |
| Dia de Venda | Dia da semana em que o vendedor visita |
| Condição Padrão | Condição de pagamento padrão do cliente |
| Condição Permitida | Filtra por condição que o cliente tem autorizado |
| Tempo sem Vendas | Duas opções: **"Sem comprar de… até… (dias)"** — faixa livre (ex.: de 30 até 180 dias sem comprar; quem NUNCA comprou não entra na faixa) — e **"Nunca comprou"** (nenhum pedido válido, opção separada de propósito para não poluir a faixa). Bonificações e pedidos cancelados/excluídos não contam como venda. Com o filtro ativo, cada cliente mostra o chip "Xd sem comprar" |
| Perfil | Todos os cadastros · Só cliente (não é fornecedor) · Também é fornecedor |
| WhatsApp | Separa a carteira pela situação do número de WhatsApp do cadastro. Seis opções: **Todos** · **WhatsApp em uso** · **Sem histórico** · **Número com problema** · **Sem número** · **Dispensado**. O quadro com o que cada uma quer dizer está na seção "WhatsApp do cliente", mais abaixo |
| Ativos / Inativos | Botão de dois lados ao lado da busca (no celular, linha própria logo abaixo da busca). Ao trocar, a lista e os números por cidade são recarregados. Não vira etiqueta — o próprio botão já mostra qual está ligado |

**Mais filtros** (desde 12/2026): os filtros menos usados — Condição padrão, Condição permitida, Tempo sem vendas, Perfil, WhatsApp, Regime tributário e Cadastro a corrigir — ficam recolhidos atrás do botão **Mais filtros**. O número escuro no botão diz quantos desses estão ligados; a tela sempre abre com o painel fechado, e as etiquetas verdes abaixo mostram tudo o que está ligado, aberto ou não. Nenhum filtro foi retirado.

**Etiquetas e total:** abaixo dos filtros, cada filtro ligado aparece como uma etiqueta (ex.: *Cidade: Joinville ✕*, *Vendedor: João ✕*; uma etiqueta por cidade marcada). O ✕ desliga só aquele filtro; **Limpar tudo** desliga todos e apaga também a busca. O que você digitou na busca aparece como a etiqueta *Busca: texto* (texto longo é cortado com «…»; o ✕ dela limpa só a busca) e **não** entra no número do funil nem do **Mais filtros**, que contam só filtros. No celular as etiquetas rolam para o lado e o total "N clientes encontrados" aparece logo acima da lista. Se a lista não carregar, o texto vira "Não foi possível carregar a lista" — nunca "0 clientes".

**Coluna Cidade** (computador): a cidade ganhou coluna própria na tabela (cidade e UF); no celular ela continua no cartão do cliente, ao lado do documento. O cabeçalho da tela mostra "N ativos" (ou "N inativos") da sua carteira e traz os botões Mapa, Saúde GPS, WhatsApp, Cadastros a acertar e Novo Cliente; no celular só "Novo Cliente" fica no cabeçalho e os demais vão numa faixa de atalhos logo abaixo.

> O filtro **WhatsApp** trabalha sobre a **base inteira**, não só sobre a página que está na tela — o "N clientes encontrados", no rodapé do painel de filtros, já vem com o filtro aplicado, e as páginas seguintes continuam trazendo só quem está naquela situação. Ele soma com os outros filtros e com a busca: "clientes do vendedor X, na cidade Y, sem número" é uma pergunta válida. Vale também na aba **Inativos**.

---

## Sub-abas (dentro do detalhe do cliente)

Ao abrir o detalhe de um cliente (`/clientes/:uuid`), há sub-abas internas.

### Cadastro (label: "✏️ Cadastro")
Aba padrão ao abrir o detalhe. Contém tudo que é editável pelo time comercial. Está dividida em seções (cards):

**Vendedor e Indicação**
- Vendedor responsável pelo cliente (select)
- Indicação: qual outro cliente indicou este (busca por nome)

**Logística**
- Dia de visita/venda (multi-seleção por dia da semana)
- Dia de entrega (multi-seleção por dia da semana)
- Localização GPS (lat,lng) — editar aqui atualiza o ponto usado pelo motorista no Maps

**Canais e Pagamento**
- Canais de atendimento preferenciais: Presencial, Whatsapp, Telefone
- Condição de pagamento padrão (pré-preenche no formulário de pedido)
- Condições permitidas — quais condições o vendedor pode oferecer a este cliente no App

**Inteligência Comercial**
- Categoria do cliente (segmento) — define ciclo de compra padrão
- Sobrescrever ciclo de compra (dias personalizados)
- Aviso comercial fixado — alerta que aparece ao criar pedido para este cliente
- Toggle: Insights Ativos (sugerir produtos na venda)
- Toggle: Recebe aviso de pedido via WhatsApp

**Contato / Fiscal**
- E-mail
- Celular (com DDD, só números) — **é o WhatsApp do cliente**: o único número que o sistema usa para mandar confirmação de pedido, boleto/PIX e cobrança. Ao lado dele aparece a situação do número:
  - **Em uso** — já saiu mensagem do sistema para esse número nos últimos 180 dias (é a prova mais forte de que está certo; quer dizer que a mensagem **saiu**, não que o cliente leu)
  - **Com problema** — o WhatsApp recusou o envio por causa do número; confira com o cliente
  - **Tem conta de WhatsApp** — ao salvar o cadastro, o WhatsApp respondeu que **existe uma conta nesse número**. Só isso. **Não** quer dizer que o número seja do cliente — quem confere de quem é o número continua sendo você, com ele. É o mesmo dado do placar "Tem conta de WhatsApp" da tela Pendências de WhatsApp
  - **Dispensado até DD/MM** — cliente sem número, com justificativa registrada (vale 60 dias)

  Na **edição** o campo **nunca** é obrigatório (várias telas alteram um campo só), com a exigência ligada ou desligada. Se o número **for trocado**, o app confere no WhatsApp igual ao cadastro novo — e, como lá, a recusa por "esse número não tem WhatsApp" só acontece com a exigência **ligada**. A cobrança do número dos clientes antigos acontece na tela **Pendências de WhatsApp** e na hora de enviar o pedido
- Inscrição Estadual (em SC: 9 dígitos) + link para consultar Sintegra SC
- Indicador de IE. **Regra (21/12/2026): CNPJ não pode ficar sem inscrição estadual — ou tem a inscrição ou é "Isento de inscrição".** Para CNPJ o menu oferece só "Contribuinte (exige inscrição)" e "Isento de inscrição" ("Não contribuinte — corrigir" só aparece em cadastro antigo que ainda tem esse valor). CPF segue com as três opções, sem exigência. Se tentar salvar CNPJ sem inscrição e sem isento, o app avisa no campo e não salva (no cadastro novo sempre; na ficha de cliente existente só quando você muda documento, inscrição ou indicador — cadastro antigo pendente continua salvando outros campos). Na ficha, uma **faixa âmbar "CNPJ sem inscrição estadual"** (botão "Corrigir agora") avisa os pendentes — só para cadastro de **cliente** (fornecedor puro, que não recebe nota, não mostra a faixa). Se o indicador antigo estiver gravado como "ISENTO", o menu já mostra "Isento de inscrição". A consulta automática do CNPJ que não acha inscrição na SEFAZ já sugere "Isento de inscrição". Os pendentes antigos são tratados em Configurações → Notas → Clientes sem inscrição estadual (só admin).
- Telefone fixo (editável)
- **WhatsApps do cliente** (lista): números de WhatsApp extras vinculados ao cadastro (sócio, comprador, caixa...), além do celular/fixo. Digita-se o número com DDD e clica em "Adicionar"; cada número vira um chip com X para remover. O **atendimento automático da empresa (bot de WhatsApp)** reconhece o cliente por qualquer número desta lista — quando um desses números manda mensagem, o painel de atendimento já mostra a ficha certa do cliente sem ninguém precisar vincular na mão. O mesmo campo existe no cadastro novo (seção Contato)

**Pessoas do WhatsApp** (card abaixo de Contato / Fiscal)
- São as **pessoas** que atendem o WhatsApp, não o número da empresa. O celular do cadastro continua sendo o que recebe aviso de pedido, boleto e cobrança
- Cada pessoa tem nome (pode ficar em branco), WhatsApp, papel opcional (dona, gerente, compras, financeiro, recepção — ou outro texto) e uma nota
- Várias pessoas podem usar o mesmo número. O card mostra a última conversa que a Ana registrou com cada uma
- Ao abrir a ficha, os telefones que já estavam no cadastro aparecem como contato **sem nome**, para a Ana (ou o escritório) completar depois. Isso não apaga nem troca o celular
- Quem tem permissão de editar o cadastro (`clientes.edit`, `Pode_Editar_GPS` ou admin) adiciona, edita e apaga. Apagar pede confirmação — a Ana deixa de ver aquele nome. Quem só consulta a ficha vê a lista e não vê o formulário
- A Ana grava e atualiza por conta própria quando aprende o nome na conversa. O app não manda mensagem por causa disso

**Observações Gerais**
- Campo de texto livre com anotações sobre o cliente

**Informações do Cadastro** (editável por quem tem `clientes.edit`/`Pode_Editar_GPS`/admin)
- Razão social, nome fantasia e CNPJ/CPF (editáveis). **Regra do nome (11/2026):** CPF = nome e sobrenome; CNPJ = razão social e nome fantasia. A regra só é conferida quando você **muda** nome, fantasia ou documento (editar outro campo de um cadastro antigo "incompleto" continua salvando). **Reativar** um CPF de nome único também é recusado até corrigir o nome. O **Nome Fantasia** sai na 1ª linha das Informações Complementares da NF-e (só CNPJ, só quando diferente da razão social) — por isso vale conferir se está preenchido e correto
- Toggle **"É cliente"**: liga/desliga o lado cliente do cadastro. Desligado, o cadastro some de TODAS as telas de venda (lista de clientes ativos, Rota, Novo Pedido, Catálogo, dashboards, metas do dia) — mas o histórico (pedidos, financeiro, atendimentos) fica preservado na ficha e dá para religar a qualquer momento
- Toggle **"Também é fornecedor"**: liga/desliga o espelho deste cadastro na lista de Fornecedores (Contas a Pagar / Notas de Entrada)
- **Combinações dos dois toggles**: os dois ligados = cadastro completo; só "fornecedor" = vira **SÓ FORNECEDOR** (selo âmbar no topo da ficha — caso do cliente que parou de comprar mas continua nos vendendo); só "cliente" = cliente normal; os dois desligados = cadastro **INATIVO** por completo (o app pede confirmação antes de salvar assim)
- O selo no topo da ficha mostra o estado: **ATIVO** (verde), **SÓ FORNECEDOR** (âmbar) ou **INATIVO** (vermelho)
- Endereço completo editável (logradouro, número, complemento, bairro, cidade, UF, CEP) — obrigatório para emitir NF-e
- Botão **Atualizar pela Receita/SEFAZ** (re-consulta o CNPJ e preenche o formulário; salva só ao clicar em Salvar)
- Tipo de pessoa, código e perfis (somente leitura)
- Financeiro: atrasos de pagamento e recebimento (histórico antigo)
- Auditoria: data de criação, última alteração e UUID

A barra de ações fica fixada no rodapé com os botões **Descartar** e **Salvar Alterações**.

> **Campo Cidade só aceita cidade do cadastro oficial (desde 09/2026):** ao tocar em **Cidade** abre a
> lista oficial de cidades (Configurações → Cidades), com a UF ao lado e busca no topo. A busca
> **ignora acento, cedilha e maiúscula/minúscula** — digitar `itapoa` acha `Itapoá`, `sao fran` acha
> `São Francisco do Sul`. Escolhendo da lista, a cidade entra com a **grafia oficial**. Se a cidade
> ainda não existe, aparece **"Cadastrar nova cidade…"**: abre um modal com o nome e a UF (padrão SC)
> e, se houver cidade parecida, pergunta **"Você quis dizer Itapoá?"** — *Usar esta* escolhe a
> existente, *Cadastrar mesmo assim* cria a nova. Quem pode cadastrar cidade: admin, Clientes → editar
> ou Rota → editar; quem não pode vê "Peça ao escritório para cadastrar" e só escolhe da lista.
> Não existe mais o botão **Usar "…"** com texto livre: cidade fora da lista é recusada ao salvar
> (aviso "A cidade 'X' não está no cadastro", com sugestões). Se a lista não carregar (sem rede), o
> campo mostra "tentar de novo" — não volta a texto livre.
> Essa mesma busca sem acento vale para **todos os menus com busca do app** (cliente, produto,
> vendedor, filtros de cidade, condição de pagamento).
>
> **Consulta de CNPJ:** a cidade que a Receita devolve é conferida com a lista antes de entrar no
> formulário. Conhecida → preenche direto (grafia oficial). Desconhecida → modal "A Receita informou
> X / UF. Cadastrar esta cidade ou escolher outra?" com sugestões; os outros campos entram normalmente
> e só a Cidade fica vazia e marcada até você decidir.
>
> **Grafia da cidade (desde 08/2026):** o nome da cidade é gravado sempre na forma oficial, não
> importa como for digitado. `JOINVILLE`, `joinville` e `Joinville ` (com espaço no fim) viram
> todos `Joinville`; `ITAPOA` vira `Itapoá`; `JARAGUA DO SUL` vira `Jaraguá do Sul`. Erros de
> digitação já conhecidos e aprovados pelo dono também são corrigidos (`Joiville`, `Joinvile`,
> `Joinvlle`, `Noinville`, `Joinvillevile` → `Joinville`), e `São Francisco` incompleto vira
> `São Francisco do Sul`. Você **não precisa** se preocupar com maiúscula/minúscula ou acento —
> digite como preferir. Isso vale também para a cidade que vem da consulta por CNPJ (a Receita
> devolve tudo em MAIÚSCULA) e para os cadastros antigos. Cidade que chega da
> IA de atendimento e **não está no cadastro** é gravada mesmo assim e vira uma **pendência** em
> Configurações → Cidades (o automático nunca trava) — ver [config-cidades.md](config-cidades.md).
> **Por que isso importa:** metas por cidade, comissão e dashboards casam a cidade pelo nome
> exato — antes, meta em `Itapoá` e cliente em `ITAPOA` simplesmente não se encontravam, e o
> vendedor perdia bônus sem nenhum erro aparecer.

### Qualidade dos dados (label: "🛡️ Qualidade dos dados", desde 09/2026)
Aba nova que reúne, num só lugar, a situação do **ponto GPS** e do **WhatsApp** deste cliente — hoje esses dois dados só apareciam nas telas de auditoria em lote (Saúde dos Pontos GPS e Pendências de WhatsApp), que continuam existindo do jeito que são, para quem organiza a carteira toda de uma vez. A aba na ficha é o resumo do dia a dia, cliente por cliente.

- A pílula da aba mostra um número quando há pendência (GPS sem ponto/suspeito, ou WhatsApp sem número/com problema); sem pendência, o número some e a aba mostra "Tudo certo com este cliente"
- **Cartão Localização**: mini-mapa (só leitura) com o ponto cadastrado, e o selo — **Sem ponto GPS**, **Aguardando confirmação** (tem ponto, ainda sem entregas suficientes para confirmar), **Confirmado** (ponto validado pelas entregas reais), **Suspeito** (entregas acontecendo longe do cadastro) ou **Cliente balcão** (dispensado). Botão **Ajustar no mapa** abre o mesmo mapa de arrastar usado na Saúde dos Pontos GPS
- **Cartão WhatsApp**: mesmo selo/vocabulário da aba Pendências de WhatsApp (Sem número · Dispensado · Número com problema · WhatsApp em uso · Tem conta de WhatsApp · Tem número sem histórico). Botão **Cadastrar/Atualizar WhatsApp** abre o mesmo popup usado quando o sistema bloqueia o ENVIAR do pedido por falta de número — inclusive o escape "Não consegui agora" para registrar dispensa
- **Cartão Histórico do endereço** (abaixo da Localização, mesmo no "Tudo certo"): lista cada alteração do endereço escrito e do ponto no mapa — quem mudou (ou "Sistema" quando a mudança não tem autor), quando, por qual tela (cadastro do cliente, Rota, tela de entregas, Saúde dos pontos, cadastro novo, restauração), e um resumo ("Rua X, 120 → Rua Y, 45", "ponto movido 310 m"). Cada versão tem duas linhas, **Ficou assim** e **Era assim antes**, com dois botões: **Ver no mapa** e **Restaurar**.
  - **Ver no mapa**: o mapa do cartão Localização cresce e mostra o marcador cinza (versão escolhida) e o verde (ponto atual), com linha tracejada e a distância. Se a versão não tinha ponto, o app estima a posição pelo endereço (marcador vazado, "só pelo CEP" ou "rua"); se não conseguir, avisa. **Voltar ao ponto atual** limpa a comparação. Não abre mapa externo (só o link opcional "Abrir no Google Maps").
  - **Restaurar**: abre uma confirmação com "Hoje" × "Volta para"; dá para marcar só o **Endereço escrito** (exige permissão de editar cadastro), só o **Ponto no mapa** (mesma permissão de ajustar o ponto), ou os dois. O endereço escrito vai nas notas fiscais. Se o ponto ficar a menos de 30 m de outro cliente, pede a senha de quem autoriza; se for duplicado/na empresa, ou a cidade/IE não baterem, mostra o motivo e oferece restaurar só a outra parte. Restaurar cria uma nova linha no histórico (nada é apagado). A versão atual não tem Restaurar.
  - O endereço escrito só é registrado a partir de 10/2026; antes disso aparece só o histórico do ponto (marcado "Só o ponto (registro antigo)"). Se a lista não carregar, aparece o erro com **Tentar de novo**.
- "Repetido" e "na empresa" (as outras duas situações que aparecem na Saúde dos Pontos GPS) dependem de cruzar TODOS os clientes de uma vez — por isso continuam exclusivas daquela tela de auditoria; a ficha individual não recalcula isso
- Exige a mesma permissão de editar GPS/WhatsApp da aba Cadastro para os botões de ação aparecerem; sem a permissão, a aba mostra só a leitura

### Admin (label: "⚙️ Admin")
Painel de debug do motor analítico (Inteligência Comercial). Exibe os dados calculados internamente para o cliente:

- Status de recompra (NO_PRAZO, ATENCAO, ATRASADO, CRITICO)
- Ciclo de referência e dias sem comprar
- Ticket médio base e recente, variação percentual
- Score de oportunidade (upsell)
- Score de risco (churn): devolução recente, visitas sem pedido
- Botão **Forçar Recálculo** — dispara novo cálculo do insight

> O vendedor não vê estes dados desta forma. Esta aba é para diagnóstico administrativo.

### Histórico
Linha do tempo unificada com todos os registros vinculados a este cliente, em ordem cronológica decrescente. Inclui:

- Atendimentos do cliente (registrados na Rota ou diretamente)
- Atendimentos feitos em leads que foram convertidos para este cliente
- Pedidos realizados
- Devoluções registradas

O contador no label mostra o total de itens combinados.

### Lead (aparece apenas se o cliente tem leads vinculados)
Exibe os leads que foram associados a este cliente — geralmente leads convertidos. Mostra número do lead, nome do estabelecimento e informações de prospecção.

---

## Permissões necessárias

| Ação | Permissão necessária |
|------|----------------------|
| Ver a tela | `clientes` (view) |
| Cadastrar cliente novo | `clientes.edit` ou `admin` |
| Editar cadastro (identificação, contato, fiscal, endereço) | `clientes.edit` ou `Pode_Editar_GPS` ou `admin` |
| Cadastrar, editar e remover a **outra loja para entrega** | `clientes.edit` ou `Pode_Editar_GPS` ou `admin` (mesma regra do cadastro) |
| Marcar/ajustar **só o ponto** da outra loja | na ficha: as de cima; no Mapa das Entregas: `Pode_Acessar_Embarque` (a API aceita também `Pode_Executar_Entregas`, mas não há tela para o motorista) |
| Filtrar por vendedor (lote e lista) | `pedidos.clientes = "todos"` ou `admin` |
| Ver e editar todos os clientes | `admin` |

---

## Depende de / Interfere em

- **Rota** — os clientes desta lista aparecem nos cards da Rota com base no vendedor e dias de venda
- **Pedidos / Delivery / Embarque / Mapa das Entregas / Minhas Entregas** — com a "Outra loja para entrega" cadastrada, o pedido pergunta onde entregar e as telas de logística passam a mostrar e usar o local escolhido (nota fiscal e cobrança seguem no cadastro)
- **Pedidos** — condição de pagamento padrão pré-preenche o formulário de pedido
- **Emissão de NF-e (Focus NFe)** — a nota usa a Inscrição Estadual e o endereço do cadastro do cliente; IE errada/faltando é a causa da rejeição "IE do destinatário não informada"
- **Config: Categorias de Cliente** — as categorias definem ciclo padrão e regras de flex/desconto
- **Análise IA** — os insights do cliente são recalculados automaticamente e exibidos na sub-aba Admin

> O app é a fonte única do cadastro de clientes.

---

## Arquivos no código

| Caminho | Papel |
|---------|-------|
| `frontend/src/pages/Clientes/ListaClientes.jsx` | Lista principal com filtros e ações em lote |
| `frontend/src/pages/Clientes/DetalheCliente.jsx` | Tela de detalhe com sub-abas Cadastro, Admin, Histórico e Lead |
| `frontend/src/components/LocalEntrega/CartaoOutraLoja.jsx` e `ModalPontoLoja.jsx` | Cartão "Outra loja para entrega" e o mapa para marcar o ponto da loja |
| `frontend/src/services/clienteService.js` | Chamadas de API para clientes |
| `frontend/src/services/clienteInsightService.js` | Chamadas de API para insights do cliente |
| `backend/src/routes/clientes.js` | Rotas do backend |

## Ponto GPS e Cliente Balcão (novo — 07/2026)

- O ponto GPS do cliente agora é definido **num mapa com alfinete** (botão "Mapa" no card Logística do cadastro, ou "Definir ponto no mapa" no popup da Rota) — arrasta-se o mapa até a porta do cliente e salva. A bolinha azul mostra onde o celular está agora.
- **Validações automáticas ao salvar:** ponto idêntico ao de outro cliente ou dentro da empresa é bloqueado; ponto a menos de 30 m de outro cliente exige autorização por senha de quem tem a permissão "Autorizar Ponto GPS (Logística)"; mover um ponto confirmado (📍✅) para longe vira pendência de aprovação.
- **Selo de confiança** no cadastro: 📍✅ confirmado (entregas reais acontecem ali) ou 📍⚠️ suspeito (entregas acontecem longe — o mapa abre já com a sugestão de correção).
- **Cliente Balcão** (checkbox no cadastro, permissão "Liberar Cliente Balcão"): cliente que compra e retira na empresa — dispensado de ponto GPS. No cadastro novo: ou define o ponto no mapa, ou marca balcão.
- Sem internet, a correção de ponto fica guardada no aparelho e é enviada sozinha quando o sinal volta.
- Visão geral e faxina dos pontos: tela **Saúde dos Pontos GPS** (`/clientes/saude-gps`).

### Quem atualizou o ponto GPS (novo — 09/2026)

No card **Logística**, logo abaixo da Localização GPS, uma caixa verde-clara mostra **quem atualizou o ponto atual e quando**: nome de quem mexeu (cargo ao lado quando dá para saber — hoje só aparece "MOTORISTA" para quem ajustou pela tela de entregas), data e hora, a tela usada (cadastro do cliente, Rota, tela de entregas, Saúde dos pontos ou pedido) e quantos metros/km o ponto se moveu. Se o ponto nunca foi mexido por um caminho registrado, aparece "Ponto do cadastro original · sem alterações registradas".

Logo abaixo, **"Histórico do endereço"** (mesmo cartão da aba Qualidade, em modo compacto; o link "ver todas" leva para a aba Qualidade dos dados) lista as 2 últimas mudanças do endereço e do ponto (quem, o que mudou, quando e a tela); o link **"ver todas (N)"** leva para a aba Qualidade dos dados, onde ficam todas as versões com Ver no mapa e Restaurar. Se a busca falhar, aparece o erro com "Tentar de novo". Essa mesma caixa "Atualizado por..." também aparece na ficha rápida do cliente, na Rota (toque no nome do cliente).

## Outra loja para entrega (novo — 12/2026)

**O que é:** alguns clientes compram com o CNPJ de uma cidade (ex.: Araquari) e às vezes recebem em outra (ex.: Joinville). Para isso o cliente pode ter **uma outra loja de entrega** guardada na ficha. Ela vale **só para a entrega**: a nota fiscal, o boleto, a cobrança e o endereço do cadastro **não mudam**. Cliente sem outra loja continua exatamente como sempre — nada é perguntado nem aparece diferente.

**Onde fica:** ficha do cliente → sub-aba **Cadastro** → cartão **"Outra loja para entrega"**, no fim da página (logo acima da barra "Salvar Alterações"). Só aparece para quem pode editar o cadastro do cliente (`clientes.edit`, "Pode editar GPS" ou administrador) e enquanto o recurso estiver liberado pelo administrador.

**Como cadastrar:**
1. No cartão, toque em **Adicionar outra loja** (quando o cliente ainda não tem).
2. Preencha **Rua** e **Cidade** (obrigatórios), e se quiser Número, Complemento, Bairro, UF, CEP e Ponto de referência. A cidade é escolhida na lista (o sistema padroniza o nome).
3. Toque em **Marcar o ponto no mapa (recomendado)**: abre um mapa; **arraste o mapa até a porta da loja** (o alfinete fica parado no meio), aproxime até enxergar a rua (enquanto estiver longe demais o botão não libera), use **Minha posição** se estiver no local e toque em **Usar este ponto**.
4. Toque em **Salvar loja**. Ela é gravada **na hora** — não depende do botão "Salvar Alterações" do cadastro. Se faltar o ponto, o aviso diz "Outra loja salva. Falta marcar o ponto no mapa."

**Depois de salva**, o cartão mostra o nome ("Outra loja (Joinville)"), o endereço, a referência, um mini-mapa e o selo verde **Ponto marcado** ou vermelho **Sem ponto no mapa** (nesse caso a entrega dessa loja aparece como **"sem localização"** no mapa da expedição, até alguém marcar o ponto). Botões do cartão:
- **Editar**: muda o endereço. **Atenção:** se mudar a rua ou a cidade e não marcar o ponto de novo, o ponto antigo é apagado (ele já não valeria). Mudar só o complemento ou a referência mantém o ponto (rua, número, bairro, cidade, UF e CEP são os que apagam). Os pedidos ainda não entregues que apontam para essa loja acompanham a edição.
- **Ajustar ponto no mapa** / **Marcar o ponto agora**: abre o mesmo mapa e grava o ponto da loja na hora. **Este ponto vale só para a outra loja — o ponto GPS do endereço do cadastro não muda.**
- **Remover**: abre a pergunta **"Remover a outra loja?"**, que **lista os pedidos ainda não entregues** que vão voltar para o endereço do cadastro (número, data de entrega, se é especial/bonificação e "já está na carga #N"). Confirmando em **Remover loja**, esses pedidos passam para o cadastro; pedidos que já foram entregues na loja continuam mostrando onde foram entregues. O botão **Conferir de novo** aparece se a lista não carregou.

**Regras:**
- É **uma outra loja por cliente.** Quer outro lugar só uma vez? No pedido existe a opção **"Outro endereço"** (veja o manual de Pedidos).
- Cadastrar a loja **não muda pedidos que já estavam abertos**: eles continuam indo ao endereço do cadastro e não ficam travados. Só os pedidos feitos **depois** de a loja existir perguntam onde entregar.
- **Entregas feitas na outra loja nunca mexem no ponto GPS do cadastro:** o motorista concluir a entrega em Joinville não gera sinal, não muda o ponto de Araquari, não pergunta "você está na porta?" (ver Minhas Entregas e Saúde dos Pontos GPS).
- Na tela, o ponto da loja é marcado/ajustado em dois lugares: **neste cartão da ficha do cliente** (quem edita o cadastro) e pelo **Mapa das Entregas** (quem tem "Acessar Embarque", na expedição). O **motorista não tem tela para isso**: se a entrega fica "sem localização", ele pede ao escritório para marcar o ponto (a permissão "Executar Entregas" existe só na API).
- Cada alteração fica registrada (quem, quando, antes e depois).

## WhatsApp do cliente obrigatório (novo — 08/2026)

> **Tudo nesta seção só vale depois que a exigência for LIGADA** no interruptor da tela Pendências de WhatsApp. Ele vem **desligado de fábrica**, e enquanto estiver assim nada muda no dia a dia: cadastro e envio de pedido seguem funcionando como sempre.

- **Cadastro novo:** o campo **Celular** virou o "WhatsApp do cliente". Com a exigência **ligada**, não há como cadastrar um cliente sem ele; com ela **desligada**, o cadastro salva sem o número normalmente. Estando ligada, antes de salvar o app **consulta** o WhatsApp da empresa para saber se o número existe — é uma pergunta, **nunca um envio de mensagem para o cliente**. Número que o WhatsApp diz não existir é recusado; WhatsApp da empresa fora do ar **não impede** o cadastro.
- **Edição:** o campo não é obrigatório (para não travar telas que mudam um campo só), mas trocar o número dispara a mesma conferência.
- **Ao ENVIAR pedido:** com o interruptor ligado, cliente sem WhatsApp não envia pedido — o vendedor informa o número na hora ou registra uma justificativa (**Cliente não tem WhatsApp**, **Cliente não quis informar**, **Vou pegar o número depois**), que fica gravada com autor e data e vale **60 dias**. Rascunho (pedido salvo como aberto) nunca é bloqueado.
- **Selo pelo uso real:** uma vez por dia o sistema cruza os envios que já saíram pelo WhatsApp da empresa com o cadastro e marca **Em uso** ou **Com problema**. Falha nossa (internet, teto de envios, WhatsApp fora do ar) nunca marca o cliente como problema, e cliente que optou por não receber aviso de pedido nunca é marcado como "com problema".
- Cobrança e acompanhamento por vendedor: tela **Pendências de WhatsApp** (`/clientes/pendencias-whatsapp`).

### Filtro "WhatsApp" na lista de Clientes (novo — 08/2026)

**Onde fica:** no painel de filtros da lista de Clientes, com o rótulo **WhatsApp**. Fica dentro de **Mais filtros** (o botão mostra quantos filtros escondidos estão ligados); no celular o painel de filtros fica atrás do **ícone de funil**, que mostra uma bolinha com quantos filtros estão ligados. Ligado, o filtro também vira uma etiqueta verde com ✕ abaixo dos filtros.

São **seis opções**, nesta ordem:

**Todos** · **WhatsApp em uso** · **Sem histórico** · **Número com problema** · **Sem número** · **Dispensado**

Tirando "Todos", cada cliente cai em **uma situação só** — somando as cinco você tem a lista inteira, e é assim que dá para conferir se a conta fecha.

> Este filtro **não depende do interruptor** da exigência de WhatsApp: funciona com o módulo ligado ou desligado, porque é só uma forma de olhar o cadastro.

| Opção | O que quer dizer | Como ler |
|-------|------------------|----------|
| **WhatsApp em uso** | Tem número no cadastro e já saiu mensagem nossa para ele nos últimos 180 dias | É o mais perto que o sistema chega de "esse número serve". Quer dizer que a mensagem **saiu do nosso lado** — o sistema não sabe o que aconteceu do lado do cliente, nem se o número é mesmo dele |
| **Sem histórico** | Tem número no cadastro, mas ainda não saiu mensagem nenhuma para ele nem houve recusa | Não é problema: é ausência de sinal. Cliente novo, ou cliente que ainda não teve nenhum aviso de pedido, fica aqui |
| **Número com problema** | Tem número no cadastro e o WhatsApp da empresa **recusou o envio por causa do número** | É a lista curta que vale o escritório telefonar e conferir o número. Falha nossa (internet, teto de envios, WhatsApp da empresa fora do ar) nunca joga o cliente aqui |
| **Sem número** | Não tem número aproveitável no campo Celular/WhatsApp — vazio, ou com menos dígitos do que um telefone com DDD — e não há justificativa em pé | É o trabalho de cadastro: são estes que a tela de Pendências cobra de cada vendedor. **É normal ser a maior parte da lista** — mostra o tamanho do cadastro que falta preencher, não um defeito do filtro |
| **Dispensado** | Também está sem número, mas o vendedor registrou o porquê (não tem WhatsApp / não quis informar / vou pegar depois) e a justificativa ainda está dentro dos **60 dias** | Fica separado de "Sem número" de propósito, para não misturar "ninguém olhou ainda" com "já olharam e explicaram". Passados os 60 dias, o cliente volta sozinho para **Sem número**, sem ninguém precisar mexer |

Ao escolher uma situação, aparece logo abaixo dos filtros uma **linha de ajuda em verde** explicando aquela opção — ela fica **fora** do painel recolhível, então no celular continua visível mesmo com os filtros fechados.

**Detalhes que evitam susto:**

- **O filtro fica guardado por usuário.** Se você sair da tela e voltar (ou fechar e reabrir o app), a lista **abre já filtrada** pela última situação escolhida — mesmo sem nada na barra de endereço. Não é defeito: é o padrão do sistema, para não obrigar a remarcar o filtro toda vez. Para ver a base inteira de novo, escolha **Todos** ou clique em **Limpar tudo** (link ao lado das etiquetas) ou na ✕ da etiqueta do WhatsApp.
- **Dá para compartilhar o link já filtrado**, porque a escolha aparece no endereço (`?whatsapp=EM_USO`). Ao abrir um link desses, o que vale é o link, não o filtro que estava guardado.
- **Link velho ou opção que não existe mais volta para "Todos"** sozinho na abertura — assim a tela nunca diz "1 filtro ativo" mostrando a base inteira.
- Ele **conta no número de filtros ativos** e é apagado pelo **Limpar tudo** (ou pelo ✕ da etiqueta dele), como qualquer outro.
- **Ter justificativa não tira o cliente de "WhatsApp em uso".** Quem tem número no cadastro é classificado pelo número; a justificativa só conta para quem está sem número. É a mesma regra da tela de Pendências — as duas telas dão sempre o mesmo resultado para o mesmo cliente.
- **A conta é a mesma da tela de Pendências — na aba Ativos.** Estando na aba **Ativos**, se a tela de Pendências diz ⟨N⟩ sem número e ⟨M⟩ dispensados, o filtro aqui traz exatamente ⟨N⟩ e ⟨M⟩ clientes. Se divergirem, é defeito — avise. Na aba **Inativos** os números são outros de propósito: a tela de Pendências só olha clientes ativos, e o filtro daqui vale nas duas abas.
- **Quando a situação muda:** salvar o cadastro com o número preenchido (ou apagado) muda a situação **na hora**. Já **WhatsApp em uso** e **Número com problema** vêm da varredura que roda **uma vez por dia, de madrugada** — um envio de hoje só aparece amanhã.
- **Cadastro criado por fora da tela de Clientes** (o fornecedor promovido a cliente, por exemplo) nasce **sem** o campo Celular/WhatsApp preenchido — então cai corretamente em "Sem número" desde o primeiro minuto. Basta preencher o número na ficha e ele muda de situação na hora.
- É ferramenta de **gestão de cadastro**, não trava de operação: nada aqui bloqueia pedido, e nada aqui manda mensagem para ninguém.

**A marca na linha do cliente depende de outra chave.** Além do filtro, cada cliente pode mostrar a sua situação **na própria linha** (no computador) ou **no card** (no celular) — é o mesmo selo das listas de campo (Rota, Atendimentos, Entregas), com uma legenda curta acima da lista. Isso só aparece com a chave **"Mostrar o selo nas listas de campo"** ligada, na tela **Pendências de WhatsApp**. Com ela desligada, **o filtro continua funcionando igual** — só não desenha nada na linha. Se alguém reclamar que "filtrou mas não vejo marca nenhuma nos clientes", é esta chave.

O selo tem **quatro desenhos**, não cinco:

| Desenho na linha | Significa |
|------------------|-----------|
| 💬 verde | WhatsApp em uso |
| 💬 cinza | Tem número, sem histórico |
| 🚫 âmbar "Sem WhatsApp" | Sem número no cadastro |
| ⚠️ vermelho "WhatsApp com problema" | Número com problema |

**"Dispensado" não tem desenho próprio:** cliente dispensado está sem número, então na linha ele aparece como **"Sem WhatsApp"** (âmbar), igual aos outros sem número. Quem separa os dois é o filtro. E, nesta tela, o chip âmbar é **só informativo** — quem preenche o número na hora, tocando no chip, são as listas de campo (Rota e Atendimentos).

## Regra de inadimplência (atualizada em 10/2026)

O selo de **inadimplente** da lista e o popup de inadimplência seguem a regra abaixo. A lista agora também recebe, por cliente, os dias da parcela mais antiga em atraso, o valor **a confirmar** (selo amarelo) e se a venda a prazo está travada.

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

## Selo de cliente em atraso / a confirmar (Inadimplência visível)
- **Selo vermelho** ("Em atraso R$ X · Nd") = cliente com qualquer título cobrável vencido (boleto, prazo ou outra forma), exceto o que está em espera, a confirmar ou fora da cobrança, desde o 1º dia (tolerância de R$ 1). Mostra o total e os dias da parcela mais antiga.
- **Selo amarelo** ("A confirmar R$ X · Pix Nd") = Pix/cartão/dinheiro apontado na entrega e ainda sem conciliação. É pendência do escritório, **não** cobrança do cliente e não trava venda.
- Clicar no selo abre o popup **Contas em aberto** (o mesmo em todas as telas), com os botões **Cobrar agora (WhatsApp)** (só quem tem a permissão da Régua de Cobrança) e **Abrir no Contas a Receber** (só quem acessa o Contas a Receber).

### Na ficha do cliente
- Faixa fixa abaixo do cabeçalho (vermelha ou amarela) em todas as abas, com o botão **Ver contas**.
- Nova aba **Financeiro**: contas em aberto, parcelas vencidas em vermelho, e os botões Cobrar agora / Abrir no Contas a Receber. Os campos antigos "Atrasos Pag." e "Atrasos Rec." saíram; "Pagamentos Mês" e "Recebimentos Mês" continuam.
- Na lista de Clientes aparece "Inad. R$ X" (vermelho) ou "A confirmar R$ X" (amarelo).

## Histórico do endereço (aba Qualidade dos dados, abaixo do cartão Localização — 10/2026)

Cada vez que o endereço do cliente é salvo, o sistema guarda **quem mudou, quando e por qual tela**, com o endereço de antes e o de depois — tanto o **endereço escrito** (rua, número, complemento, bairro, cidade, UF, CEP) quanto o **ponto no mapa**. Salvar rua e ponto juntos gera **um** registro só.

- **De onde vem cada registro:** cadastro do cliente, cadastro novo, Rota, tela de entregas (motorista), Saúde dos Pontos GPS, pedido, "desfazer" da Saúde dos Pontos, restauração do histórico. Registros antigos do ponto (anteriores a esta função) aparecem como **ponto GPS antigo**: só têm o ponto, o endereço escrito deles nunca foi guardado.
- **"Sistema" (alteração sem autor registrado):** quando o endereço muda por fora do cadastro (por exemplo, o administrador junta/renomeia cidades em massa ou um acerto feito direto no banco), o sistema percebe na próxima vez que o histórico é aberto e cria uma linha "Sistema". O horário dela é o de **quando foi detectado**, não o da mudança real.
- **Início do registro:** o endereço escrito só passa a ser guardado a partir da data em que a função foi ligada (`registroDesde` na tela). Mudanças de texto anteriores não existem.
- **Ver no mapa:** clicar numa versão antiga mostra no mapa a posição dela (cinza) contra o ponto atual (verde). Se a versão não tinha ponto, o sistema **estima** a posição pelo endereço escrito (rua, ou só pelo CEP) e avisa que é estimativa; se não conseguir, diz que não foi possível.
- **Restaurar:** volta o cliente para aquela versão (escolhendo "Tudo", só o "Endereço escrito" ou só o "Ponto no mapa"). **Não apaga nada do histórico** — cria um registro novo "Restauração", com quem restaurou. Regras:
  - Endereço escrito (e "Tudo") exige poder editar o cadastro do cliente (admin, Editar Clientes ou Editar GPS). Quem só tem "Executar entregas" (motorista) pode restaurar **só o ponto**.
  - O endereço escrito vai nas notas fiscais seguintes (a nota já emitida não muda).
  - A cidade precisa existir no cadastro de cidades (se foi fundida/inativada, avisa e sugere outra) e a Inscrição Estadual do cliente precisa ser compatível com a UF restaurada (SC: 9 dígitos) — senão nada é alterado.
  - O ponto restaurado passa pelas mesmas travas do ponto: não pode ser o mesmo de outro cliente nem ficar na empresa; a menos de 30 m de outro cliente só com autorização por senha da logística. Se o ponto for barrado, dá para restaurar só o endereço escrito.
  - Versão que não tinha ponto restaura o endereço escrito e **mantém o ponto atual** (não apaga ponto bom).
  - Clicar duas vezes no Restaurar não duplica: a segunda resposta é "já estava assim".

## Selo Matriz / Filial (10/2026)

Na lista de clientes (tabela no computador e cartão no celular) e no cabeçalho do cadastro do cliente aparece, ao lado do nome/CNPJ, um selo pequeno: **Matriz** (verde) ou **Filial** (âmbar). Não é um campo cadastrado: o sistema olha a **ordem do CNPJ** (os 4 caracteres depois da barra, ex.: 08.766.459/**0001**-02). Ordem **0001 = Matriz**; qualquer outra (0002, 0003…) = **Filial**. Cliente com CPF, sem documento ou com CNPJ inválido não mostra selo. Para mudar, só corrigindo o CNPJ do cadastro.

## Aba Alterações — histórico do cadastro (11/2026)

Na ficha do cliente existe a aba **Alterações** (só aparece para quem edita clientes: `clientes.edit`, `Pode_Editar_GPS` ou admin). Ela lista, do mais novo para o mais antigo, **tudo que mudou naquele cadastro**: data e hora (horário de Brasília), **quem** mexeu, **de onde** (aplicativo — com a tela, como Carteira, Mapa de clientes, edição em lote — ou agente/API, como a Ana ou o Luke), qual campo e o **antes → depois**.

- Registra os campos do cadastro (nome, documento, contatos, endereço, ponto no mapa, vendedor, tipo de cliente, dia de venda/entrega, ciclo, observações, ativo/inativo, WhatsApps, IE, perfil fornecedor), a criação do cadastro e as **Pessoas do WhatsApp** (adicionar, editar, apagar, última conversa).
- Só entra o que realmente mudou: salvar sem mexer em nada não gera linha. Textos muito longos aparecem cortados. Senhas, chaves e certificados nunca são gravados.
- Ninguém edita nem apaga um registro do histórico — nem o administrador. A lista tem "Carregar mais" quando passa de 30 linhas.
- Só passa a valer **a partir da publicação**: mudanças antigas não aparecem. Atualizações automáticas do sistema (sincronização antiga do Conta Azul, cópia inicial de telefones) não entram.
- Para a equipe de agentes, o mesmo histórico sai em `GET /api/analytics/v1/clientes/:id/alteracoes` — uso interno, nunca para mostrar ao cliente.

## Cadastros a acertar e pedidos de inativação (11/2026)

Botão **📋 Cadastros a acertar** na lista de clientes (só para quem edita clientes ou admin), com um selo vermelho quando há pedidos de inativação esperando. A tela tem três abas (o selo vermelho de cada aba mostra quantos itens esperam):

- **Cadastros pra acertar:** **clientes** ativos (ou cliente e fornecedor) com o cadastro incompleto para a Ana atender. O cadastro só está completo com **dia de venda, dia de entrega, tabela de preço (a condição de pagamento favorita do cliente, que precisa existir e estar ativa) e vendedor**. Cada cliente mostra o que falta; clicar abre a ficha para corrigir. Dá para filtrar por vendedor (o filtro fica salvo). **Fornecedor puro não aparece aqui** (não é cliente incompleto).
  - **Telefone incompleto (nov/2026):** também aparece aqui o cliente com um número que não dá para usar no WhatsApp — sem DDD, com DDD que não existe, com dígito a menos ou a mais. O selo vermelho mostra o número e o motivo. **Não precisa digitar o 55 do país**: número com DDD (`47 99999-8888`) já está certo, o 55 entra sozinho no envio. **DDD 55 (dez/2026):** o 55 também é o DDD do Rio Grande do Sul, e o sistema entende isso sozinho — um número como `55 99629-3920` vale como está (celular do RS, enviado como `55 55 99629-3920`), mesmo em cliente de outro estado; ninguém precisa confirmar nada e esse número não vira pendência nem bloqueia a cópia do pedido. Antes, esse caso era barrado como "55 no lugar do DDD" e o botão "É DDD 55 (RS)" existia na ficha — o botão **não existe mais**.
- **Classificar:** cadastros ativos **sem nenhum movimento** (sem contas a receber, sem pedidos, sem contas a pagar — em geral importados). O sistema classifica sozinho: só contas a pagar = fornecedor; contas a receber/pedidos = cliente; os dois = cliente e fornecedor. Os que não têm nada ficam aqui para a equipe escolher **Cliente**, **Fornecedor** ou **Cliente e fornecedor** (some da lista e a escolha fica no histórico do cadastro), ou **Pedir inativação** (escolhe o motivo; o pedido vai para a aba de pedidos). A Ana não trata cadastro sem classificação como cliente normal e não atende fornecedor.
- **Pedidos de inativação:** quando a Ana percebe que um cliente fechou, trocou de dono, parou de comprar ou está com número errado, ela **pede** para inativar — ela nunca inativa sozinha. Aqui a equipe decide: **Inativar cliente** (o cliente fica inativo, como se fosse feito na ficha, e a mudança entra na aba Alterações com o motivo e quem pediu) ou **Manter ativo** (recusa; o cliente segue ativo). Em ambos dá para escrever uma observação. Um pedido por cliente por vez; depois de decidido, a Ana pode pedir de novo. O filtro mostra aguardando, aprovadas, recusadas ou todas.

## Cadastro a corrigir — nome incompleto (11/2026)

Cadastros **antigos** (anteriores à regra do nome) podem estar com o nome incompleto. O app marca esses clientes com o aviso **"Corrigir cadastro"** (na lista e na ficha do cliente) e dá para filtrar a lista só por eles. São dois casos:

- **CPF com nome de uma palavra só** (ex.: "Maria"): precisa de **nome e sobrenome**. É o caso que **pode bloquear a venda** (ver abaixo).
- **CNPJ sem nome fantasia** (ou sem razão social): **só aviso** — nunca bloqueia nada.

Cliente sem documento, ou com documento que não é CPF/CNPJ, não entra. O aviso some sozinho assim que o nome é corrigido.

**Bloqueio (chave desligada de fábrica):** só o **administrador** liga ou desliga o bloqueio (um interruptor na própria tela dos cadastros a corrigir; a mudança fica registrada no histórico). Enquanto estiver **desligado**, nada muda: o aviso aparece, mas todo mundo vende normalmente. Quando o administrador **liga**, vale **na hora**, sem prazo, e para CPF de nome único o app **recusa**:
- criar pedido (qualquer tipo: normal, especial, bonificação) e **enviar** um pedido salvo, ou trocar o cliente de um pedido;
- **aprovar/converter** pedido da fila do site (Kit Festa e Congelados) — o pedido da fila **continua lá, aguardando**, e a mensagem de erro aparece na tela da fila;
- criar **amostra** para o cliente;
- emitir a **NF-e de venda** desse cliente.

Mensagem: *"<Nome> está com o cadastro a corrigir: CPF exige nome e sobrenome (ex.: Maria Silva). Peça a quem edita clientes para corrigir (Clientes → abrir o cliente)."*

**O que nunca bloqueia, nem com a chave ligada:** o pedido que o cliente faz pelo site ou pela Ana **entra na fila normalmente**; registrar devolução e emitir a NF-e de devolução; baixa, Caixa, boleto/PIX e cobrança; atendimento/visita; abrir ou editar o cadastro (é justamente onde se corrige); catálogo personalizado. Se o app não conseguir checar (erro de leitura), **a venda segue liberada** — a checagem nunca derruba a operação.

**Como corrigir:** quem edita clientes abre a ficha (Clientes → abrir o cliente), ajusta o **nome** (CPF) ou o **nome fantasia** (CNPJ) e salva. **Reativar em lote** pula os CPFs de nome único e mostra quais foram pulados; corrija o nome e reative de novo.

**Onde ver a lista:** em **Cadastros a acertar** (mesma permissão: `clientes.edit`, `Pode_Editar_GPS` ou admin), com contagem por tipo e filtro por vendedor. A Ana também recebe o aviso do cadastro (ela continua tirando o pedido, que cai na fila, mas a equipe não consegue aprovar enquanto o CPF estiver com nome incompleto e o bloqueio ligado).

## Ordem dos telefones no WhatsApp (11/2026)

Na ficha do cliente, abaixo de **Pessoas do WhatsApp**, o card **Ordem dos telefones no WhatsApp** lista todos os números do cliente (celular, WhatsApps, telefone, comercial e das pessoas), sem repetir. O de cima é o **Preferido**: a Ana chama primeiro nele; se o cliente não responder no prazo, ela tenta o próximo, um por dia, nunca dois números no mesmo dia. O número que respondeu ganha o selo **Respondeu** e a Ana começa por ele na próxima vez. Use as setas para mudar a ordem e **Salvar ordem** (só quem edita clientes). Número incompleto aparece com o motivo e nunca é o preferido. Toda mudança fica no histórico de alterações. Número com DDD 55 em cliente de **outro estado** (não RS) vale normalmente, mas ganha um **aviso amarelo** informativo ("DDD 55 é do Rio Grande do Sul — confira se o número está certo"): serve só para a equipe conferir se foi digitado certo; não bloqueia nem muda nada no envio. O aviso não aparece se o cliente é do RS, se o estado do cliente não está preenchido, nem quando o número já está **provado por conversa real**: uma pessoa do WhatsApp com esse número que já tenha **último contato** registrado, ou o número com o selo **Respondeu**. Pessoa do WhatsApp criada só pela migração do cadastro (sem nenhuma conversa) **não** apaga o aviso — é justamente o caso de um CPF digitado no campo de telefone.

## Regime tributário do cliente (Simples / MEI / Normal) — novo, 11/2026

O sistema guarda o regime tributário de cada **cliente pessoa jurídica** (CNPJ), consultado na Receita Federal (BrasilAPI, com a CNPJá como reserva). Valores: **Simples**, **MEI**, **Regime normal** (Lucro Presumido/Real), **Não identificado** (CNPJ que a Receita não retorna) e **Não consultado**.

- **Selo de regime** na lista e na ficha do cliente (aba Cadastro), com a data da última consulta, porte e CNAE principal; se o cliente saiu do Simples, mostra a data de exclusão.
- **Botão "Atualizar regime"** na ficha: consulta a Receita na hora. Exige a mesma permissão de editar o cadastro (admin ou Clientes → editar). Se a Receita estiver fora do ar, aparece o aviso e o regime anterior é mantido (nunca vira "Normal" por falha de consulta).
- **Filtro "Regime"** na lista: Simples, MEI, Regime normal, Não identificado ou Não consultado (pessoa física aparece em "Não consultado": só CNPJ numérico de 14 dígitos é consultado).
- **Atualização automática**: ao cadastrar um cliente ou alterar o CNPJ, o regime é consultado sozinho (a troca de CNPJ apaga o regime antigo). Todo dia às 05:00 o sistema atualiza cerca de 60 clientes ativos, começando por quem comprou nos últimos 60 dias e nunca foi consultado (ou foi há mais de 30 dias); na virada do ano (janeiro) o sistema reconsulta todos, mas aos poucos (cerca de 60 clientes por dia), então leva alguns dias para todo mundo ser atualizado. Clientes cuja consulta falhou são retentados por último, para não travar os demais.
- CNPJ alfanumérico (novo formato) ainda não é consultado.
- Esta informação **não emite nem altera nota fiscal** — é só consulta e análise.
