# API dos agentes comerciais — `/api/analytics/v1`

API de máquina para os agentes da área de vendas (carteira, retenção, recompra, upsell, cobrança, preço, visita e prospecção). Ela **não usa o login** dos vendedores. A chave é outra, só desta API.

Ela **não envia WhatsApp**, **não cria pedido** e **não dá baixa** em parcela. O que ela grava é nota de contato, lead, a sugestão que o agente mandou para o vendedor, e a **pessoa** que atende o WhatsApp do cliente (nome, papel, última conversa).

A leitura de cliente reusa a Carteira (`carteiraService`). A leitura de venda reusa a mesma régua do app: pedido não cancelado, sem bonificação, faturado ou especial, menos a devolução ativa.

## Configurar no EasyPanel

1. No serviço do **backend**, aba Environment, crie a variável `ANALYTICS_API_KEY`.
2. O valor é uma senha longa, sorteada (por exemplo 40 caracteres aleatórios). **Não commite esse valor** e não cole em chat, print ou URL.
3. Salve e faça o deploy (ou reinicie o serviço). Sem essa variável a API responde **503** e não atende ninguém.
4. A publicação já roda `prisma db push` no start do backend. Isso cria a tabela `sugestoes_agente` e a tabela `cliente_contatos`. Não é preciso rodar SQL na mão. Os arquivos em `backend/prisma/migrations/` são o mesmo passo, para quem aplica migration pelo Prisma. A cópia dos telefones já cadastrados para contatos sem nome roda sozinha na subida do backend (uma vez). `db push` não executa INSERT.

A chave vai **somente** no header `x-analytics-key`. Se ela for na URL (`?x-analytics-key=`), a API recusa (400): o servidor anota a URL no log e a senha vazaria.

Em toda **escrita**, mande também `x-analytics-agent` com o nome do agente (até 80 caracteres). É o que fica na auditoria (`audit_logs`: ação, id, data e o nome do agente).

Limite: 300 chamadas certas por minuto, e 30 chaves erradas por minuto no mesmo IP. Acima disso, 429. O backup do banco (seção abaixo) conta como uma chamada, e além disso só roda um por vez.

Base (produção): `https://<host-do-backend>/api/analytics/v1`

Exemplo de chamada:

```bash
curl -s -H "x-analytics-key: $ANALYTICS_API_KEY" \
  "https://<host>/api/analytics/v1/status"
```

Resposta:

```json
{ "ok": true, "versao": "1", "whatsapp": false, "escreve": ["atendimentos", "leads", "sugestoes", "contatos", "inativacoes", "classificacoes"] }
```

Erros: `{ "error": "mensagem", "codigo": "CODIGO" }`. 401 chave errada, 503 variável ausente, 404 rota que não existe (pedido e financeiro não têm POST).

Paginação (onde a lista é paginada): `page` (1) e `limit` (padrão 50, máximo 100; vendas padrão 25). A resposta traz `total` e `totalPages`.

Datas: `de` e `ate` em `YYYY-MM-DD`, fuso de São Paulo, dia inclusive. Vendas e diário: até 366 dias. Atendimentos: até 120 dias.

---

## Leituras

### `GET /v1/carteira`

O painel da aba Carteira, o mesmo cálculo de `carteiraService.obterPainel`.

| Query | |
|---|---|
| `periodo` | `semana` (padrão) ou `mes` |
| `vendedorId` | id do vendedor, `sem-vendedor` ou omitido (`todos`) |
| `fresh` | `1` ignora o cache de 10 minutos |

### `GET /v1/clientes`

Um cliente por linha, com a **mesma** classificação da Carteira (cadastros ligados em "mesmo cliente" viram uma linha).

| Query | |
|---|---|
| `vendedorId` | id, ou `sem-vendedor` |
| `estado` | `PARADO`, `ATRASO_LEVE`, `NO_RITMO`, `NOVO`, `SAZONAL`, `INATIVAR`, `SEM_PEDIDO` (pode combinar com vírgula) |
| `cidade`, `q` | cidade, ou nome/documento |
| `carteira` | `1` = só quem entra na carteira (esconde funcionário e inativo antigo) |
| `ordenar` | `risco` (padrão, maior `valorEmRiscoMes`), `dias` ou `nome` |
| `fresh` | `1` recalcula a base |

```json
{
  "page": 1,
  "limit": 50,
  "total": 1,
  "hoje": "2026-11-12",
  "data": [{
    "clienteId": "uuid",
    "nome": "Padaria do Zé",
    "documento": "12345678000199",
    "vendedorId": "uuid",
    "vendedor": "Leticia",
    "endereco": { "cidade": "Blumenau", "estado": "SC", "bairro": "Centro" },
    "diasVenda": "TER,QUI",
    "diasEntrega": "QUA,SEX",
    "whatsapps": ["47999990000"],
    "temCelular": true,
    "estado": "PARADO",
    "ritmoDias": 7,
    "diasSemComprar": 28,
    "ultimoPedido": "2026-10-15",
    "ticketMedio": 480.5,
    "valorEmRiscoMes": 2059.29,
    "destino": "ANA"
  }]
}
```

`valorEmRiscoMes` é o dinheiro em risco que a Carteira já calcula (ticket médio × 30 / ritmo). `destino` `ANA` = tem celular e ainda vale chamar; `VISITA` = parado sem celular útil ou sem resposta no WhatsApp. Esta API **não chama** ninguém.

### `GET /v1/clientes/:id/financeiro`

Ficha de cobrança de um cliente, pela regra única de inadimplência do app.

`situacao.inadimplente` é o que vale. `destino` de cada conta:

| destino | significado |
|---|---|
| `DEVE` | atraso de verdade |
| `EM_ESPERA` | dinheiro, Pix ou cartão apontado, ainda no prazo de conferir |
| `A_CONFIRMAR` | o mesmo, passou do prazo — aparece, mas **não** é inadimplente e não bloqueia venda |
| `FORA` | funcionário ou especial ainda não entregue |

Pix/cartão esperando conciliação **não** é cliente devedor.

### `GET /v1/vendas`

Pedidos do período na régua de venda. `de` e `ate` obrigatórios.

| Query | |
|---|---|
| `vendedorId`, `clienteId` | opcionais |
| `itens` | `0` tira os itens (a resposta fica menor). Padrão traz os itens |

`resumo` é o período inteiro, não só a página: `valorBruto`, `valorDevolvido`, `valorLiquido`, `pedidos`. A devolução do resumo entra pela **data da devolução**. Em cada pedido, `valorDevolvido` é a soma das devoluções ativas daquele pedido (qualquer data), para o líquido do pedido.

```bash
curl -s -H "x-analytics-key: $ANALYTICS_API_KEY" \
  "https://<host>/api/analytics/v1/vendas?de=2026-11-01&ate=2026-11-12&vendedorId=UUID&limit=25"
```

```json
{
  "de": "2026-11-01",
  "ate": "2026-11-12",
  "resumo": { "valorBruto": 15230.5, "valorDevolvido": 180, "valorLiquido": 15050.5, "pedidos": 41, "devolucoes": 2 },
  "page": 1, "total": 41,
  "data": [{
    "id": "uuid", "numero": 5821, "dataVenda": "2026-11-10T15:00:00.000Z",
    "especial": false, "situacao": "FATURADO",
    "vendedor": { "id": "uuid", "nome": "Leticia" },
    "cliente": { "id": "uuid", "nome": "Padaria do Zé", "cidade": "Blumenau" },
    "valorBruto": 320, "valorDevolvido": 0, "valorLiquido": 320,
    "itens": [{ "produtoId": "uuid", "nome": "Coxinha", "quantidade": 20, "valorUnitario": 2.5, "valorTotal": 50 }]
  }]
}
```

### `GET /v1/vendas/itens`

As mesmas vendas, uma linha por item (`produtoId` opcional). O líquido do período continua em `resumo`. A linha do item é o valor bruto vendido.

### `GET /v1/produtos`

Preço de tabela (`valorVenda`), custo que a tela de margem usa (`custoAtual` + `fonteCusto`: ficha, ficha de referência, compra ou CA), custo médio/manual gravados, estoque disponível e o preço em cada tabela ativa.

`preco = valorVenda × (1 + acrescimoPct/100)` — a mesma conta do catálogo.

| Query | |
|---|---|
| `q` | nome ou código |
| `ativo` | padrão só ativos; `0` só inativos; `todos` os dois |
| `categoriaId` | categoria comercial |
| `comCusto` | `0` pula o cálculo de ficha técnica (resposta só com preço, custo médio/manual e tabelas). O padrão calcula o custo atual, o mesmo da tela de margem — a primeira página pode demorar |

Também traz `promocaoVigente` quando há promoção ativa hoje naquele produto.

### `GET /v1/tabelas-preco`

Condições de pagamento (acréscimo, parcelas, valor mínimo, se vale para pedido/especial/bonificação). `ativo=todos` inclui as desligadas.

### `GET /v1/promocoes`

| Query | |
|---|---|
| `status` | `ATIVA` ou `ENCERRADA` |
| `vigente` | `1` = ativa e dentro do prazo agora |
| `produtoId` | uma promoção de um produto |

Cada item traz os grupos e as condições (quantidade de outro produto ou valor mínimo do pedido).

### `GET /v1/vendedores`

Vendedores da operação (quem é acesso externo de contabilidade fica de fora; `incluirExternos=1` traz). **Não devolve senha, login nem permissão.**

`mes` (`YYYY-MM`, padrão o mês atual) traz a meta: valor, dias de trabalho, produtos, cidades e promoções. Também o flex disponível (sala de desconto do vendedor).

### `GET /v1/atendimentos`

Notas e visitas gravadas no período (`de`/`ate` obrigatórios, até 120 dias). Padrão esconde tipo `FINANCEIRO` (é lançamento de caixa, não visita) — igual à tela. Filtros: `vendedorId`, `clienteId`, `leadId`, `tipo`.

`visao=painel` devolve a lista misturada da tela (nota + pedido do período), com o teto de 3000 linhas de cada fonte. Para o mês inteiro, use a visão padrão e cruze com `/vendas`.

### `GET /v1/diarios`

Diário de bordo do vendedor no período: modo (escritório ou rua), hora de início e fim, km, placa e observação. `de`/`ate` obrigatórios. `vendedorId` opcional.

### `GET /v1/receber`

Parcelas. Padrão: em aberto (`PENDENTE`, `PARCIAL`, `VENCIDO`) com vencimento nos últimos 365 dias até hoje.

| Query | |
|---|---|
| `de`, `ate` | filtra pela data de vencimento (os dois juntos) |
| `clienteId`, `vendedorId` | |
| `status` | `ABERTAS` (padrão), `PENDENTE`, `PARCIAL`, `VENCIDO`, `PAGO`, `CANCELADO`, `TODAS` |
| `somenteInadimplentes` | `1` usa a lista oficial de quem está em atraso (não inclui quem só está esperando conciliação) |
| `bloqueiaVenda` | `1` junto com o filtro acima: só quem já passa da carência e do valor mínimo |

Cada linha traz `diasAtraso`, `aguardandoConciliacao` e `situacao` do cliente. **Cobrar por `situacao.inadimplente`, não só por `diasAtraso`.**

### `GET /v1/leads`

Leads com vendedor, cidade, WhatsApp, dias de visita, etapa e último contato. `q` busca o nome, `etapa` filtra, `vendedorId` filtra. `parados=1` é a lista da gestão (esquecidos, teto de 1000).

---

## Escritas

Todas exigem `x-analytics-agent`. Nenhuma manda mensagem.

### `POST /v1/atendimentos`

Registra uma tentativa de contato ou nota no cliente (ou no lead). Aparece no histórico que o vendedor já vê. Não pausa visita, não muda etapa do lead, não liga em pedido e não dispara WhatsApp.

```bash
curl -s -X POST -H "x-analytics-key: $ANALYTICS_API_KEY" \
  -H "x-analytics-agent: carteira-manha" -H "content-type: application/json" \
  -d '{
    "vendedorId": "UUID",
    "clienteId": "UUID",
    "tipo": "WHATSAPP",
    "observacao": "Mandei mensagem e não respondeu.",
    "acaoLabel": "Sem resposta",
    "referencia": "retencao-2026-11-12-cliente-uuid"
  }' \
  "https://<host>/api/analytics/v1/atendimentos"
```

`tipo`: `WHATSAPP`, `PRESENCIAL`, `VISITA`, `TELEFONE`, `LIGACAO`, `OUTROS`, `SEM_VISITA`, `NOTA`, `AMOSTRA`.

`vendedorId` e (`clienteId` ou `leadId`) são obrigatórios. `referencia` (8 a 80 caracteres, letras/números/`._:-`) é opcional e **única no banco**: repetir o POST, mesmo duas vezes ao mesmo tempo, devolve o atendimento já gravado (`duplicado: true`) e não cria outra nota.

`proximaVisita` (`YYYY-MM-DD`), quando o contato é de um lead, grava a data **no lead e na nota, juntos**. É essa data do lead que coloca a visita na rota do vendedor. Sem ela, o lead parado continua na lista de parados.

Resposta 201: `{ "atendimento": { "id", "tipo", "observacao", "clienteId", "vendedorId", "criadoEm" }, "duplicado": false, "agente": "carteira-manha" }`.

### `POST /v1/leads` e `PATCH /v1/leads/:id`

Cria ou atualiza um lead. Reusa o `leadService` (cidade fora da lista oficial é aceita e vira pendência de cadastro, no mesmo modo da IA — não derruba o registro).

Criar (201), obrigatórios `nomeEstabelecimento` e `vendedorId`:

```json
{
  "nomeEstabelecimento": "Mercado da Esquina",
  "vendedorId": "UUID",
  "contato": "Ana",
  "whatsapp": "47988887777",
  "cidade": "Blumenau",
  "diasVisita": "SEG,QUA",
  "origemLead": "PROSPECCAO",
  "observacoes": "Indicada pela padaria do Zé."
}
```

Atualizar: qualquer um destes campos — `nomeEstabelecimento`, `contato`, `whatsapp`, `diasVisita`, `horarioAtendimento`, `horarioEntrega`, `formasAtendimento` (lista), `pontoGps`, `observacoes`, `etapa` (`NOVO`, `VISITA`, `PEDIDO`, `CONVERTIDO`, `FINALIZADO`), `proximaVisita` (`YYYY-MM-DD` ou vazio para limpar), `cidade`, `origemLead`, `categoriaClienteId`, `vendedorId`.

`vincularClienteId` liga o lead a um cliente já cadastrado e marca a etapa `CONVERTIDO` (a mesma regra da tela: um cliente não fica em dois leads).

Não há rota para apagar lead.

### `POST /v1/sugestoes` e `PATCH /v1/sugestoes/:sugestaoId` e `GET /v1/sugestoes`

O rastreio do que o agente sugeriu ao vendedor.

| status na API | gravado | significado |
|---|---|---|
| `suggested` | `SUGERIDA` | o agente registrou (é o estado inicial) |
| `approved` | `APROVADA` | alguém com a chave anotou que o dono aprovou. Mande `aprovadoPor` com o nome (ex.: `Clarkson`). A chave não é um login separado do dono |
| `sent` | `ENVIADA` | a sugestão foi passada ao vendedor |
| `done` | `FEITA` | o vendedor executou. **Obrigatório** `provaTexto` (o que foi feito). `provaPor` é o nome de quem fez |
| `ignored` | `IGNORADA` | descartada |

`tipo`: `RETENCAO`, `RECOMPRA`, `UPSELL`, `CROSS_SELL`, `COBRANCA`, `PRECO`, `VISITA`, `PROSPECCAO`, `OUTRO`.

```bash
curl -s -X POST -H "x-analytics-key: $ANALYTICS_API_KEY" \
  -H "x-analytics-agent: carteira-manha" -H "content-type: application/json" \
  -d '{
    "sugestaoId": "retencao-cli-001",
    "tipo": "RETENCAO",
    "titulo": "Ligar para a Padaria do Zé",
    "texto": "Parada há 28 dias, ritmo de 7. Ticket médio R$ 480.",
    "vendedorId": "UUID",
    "clienteId": "UUID"
  }' \
  "https://<host>/api/analytics/v1/sugestoes"
```

Repetir o POST com o mesmo `sugestaoId` não cria outra (200, `duplicado: true`). Sem `sugestaoId`, a API gera um e devolve em `sugestao.sugestaoId`.

```bash
curl -s -X PATCH -H "x-analytics-key: $ANALYTICS_API_KEY" \
  -H "x-analytics-agent: carteira-manha" -H "content-type: application/json" \
  -d '{ "status": "done", "provaTexto": "Leticia ligou e anotou o pedido para sexta.", "provaPor": "Leticia" }' \
  "https://<host>/api/analytics/v1/sugestoes/retencao-cli-001"
```

`GET /v1/sugestoes` filtra por `status`, `tipo`, `vendedorId`, `clienteId`, `leadId`, `agente`. Cada linha traz o `historico` (quem mudou, quando, a nota).

### Contatos do cliente — pessoas do WhatsApp

O cadastro do cliente continua com o **número da empresa** (`Telefone`, `Telefone_Celular`, `Telefone_Comercial` e a lista `cliente_whatsapps`). Esses campos não mudam: é por eles que saem aviso de pedido, boleto e cobrança.

O contato é a **pessoa** que atende aquele WhatsApp. Um cliente pode ter várias. Várias pessoas podem usar o **mesmo** número (dona e gerente no mesmo celular da loja). A Ana não apaga contato por esta API.

Telefone na busca e na gravação aceita o jeito que chegar: com ou sem `55`, com ou sem o 9º dígito, com máscara. `47999998888`, `4799998888`, `5547999998888` e `+55 (47) 99999-8888` são o mesmo número.

Na subida do backend, cada telefone já gravado no cadastro vira um contato **sem nome** (`origem: "MIGRACAO"`). Rodar de novo não duplica.

#### `GET /v1/clientes/:id/contatos`

Lista as pessoas daquele cliente. `falarCom` é quem tem nome **e** a conversa mais recente. Se ninguém se encaixa, `falarCom` é `null` e `perguntarQuem` é `true` — a Ana pergunta com quem está falando. `pessoas` são só as que já têm nome (dá para oferecer "falo com a Maria ou o João?").

#### `GET /v1/contatos/por-telefone?telefone=`

Acha o cliente e os contatos daquele número. Não exige `x-analytics-agent` (é leitura).

- Se o número está em mais de um cliente, `encontrados` vem maior que 1. **Não escolha um.** Pergunte de qual empresa se trata. A busca junta contato e telefone do cadastro: um cliente que só tem o número no cadastro (contato apagado, migração no meio, telefone gravado por fora) continua na lista, com `telefoneNoCadastro: true`.
- `falarCom` olha só as pessoas **daquele** número.
- `telefoneNoCadastro: true` e `total: 0`: o número está no cadastro da empresa, mas ainda não há linha de contato (a cópia do boot não rodou, ou o número entrou por fora). A Ana pergunta quem é e grava com o POST abaixo. Esta leitura **não cria** contato.

```bash
curl -s -H "x-analytics-key: $ANALYTICS_API_KEY" \
  "https://<host>/api/analytics/v1/contatos/por-telefone?telefone=5547999998888"
```

```json
{
  "telefone": "5547999998888",
  "chave": "4799998888",
  "encontrados": 1,
  "data": [{
    "clienteId": "uuid",
    "nome": "Padaria do Zé",
    "razaoSocial": "Padaria do Zé Ltda",
    "ativo": true,
    "cidade": "Blumenau",
    "estado": "SC",
    "falarCom": {
      "id": "uuid-maria",
      "clienteId": "uuid",
      "nome": "Maria",
      "telefone": "47999998888",
      "papel": "dona",
      "nota": null,
      "ultimoContatoEm": "2026-11-13T14:02:00.000Z",
      "origem": "AGENTE",
      "criadoPor": "ana",
      "atualizadoPor": "ana",
      "criadoEm": "2026-11-13T13:00:00.000Z",
      "atualizadoEm": "2026-11-13T14:02:00.000Z"
    },
    "perguntarQuem": false,
    "telefoneNoCadastro": false,
    "pessoas": [{
      "id": "uuid-maria",
      "nome": "Maria",
      "telefone": "47999998888",
      "papel": "dona",
      "ultimoContatoEm": "2026-11-13T14:02:00.000Z"
    }],
    "total": 1,
    "data": [{
      "id": "uuid-maria",
      "clienteId": "uuid",
      "nome": "Maria",
      "telefone": "47999998888",
      "papel": "dona",
      "nota": null,
      "ultimoContatoEm": "2026-11-13T14:02:00.000Z",
      "origem": "AGENTE"
    }]
  }]
}
```

`data` traz todo mundo daquele número, inclusive quem ainda está sem nome. `pessoas` traz só quem já tem nome. O objeto do contato é o mesmo em `falarCom`, `pessoas` e `data` (o exemplo encurta `pessoas`).

Se `perguntarQuem` é `true`, cumprimente a empresa sem chutar um nome.

#### `POST /v1/clientes/:id/contatos`

Cria ou atualiza. Exige `x-analytics-agent`. É o que a Ana chama quando aprende o nome.

| Situação | O que acontece |
|---|---|
| Número novo, com ou sem nome | 201, `criado: true` |
| Mesmo número e mesmo nome (maiúscula e acento não contam) | 200, `atualizado: true`, não cria outra pessoa |
| Número que só tinha contato sem nome, e agora veio um nome | 200, `aprendeuNome: true` — preenche aquela linha |
| Outro nome no mesmo número | 201, outra pessoa |
| Sem nome, mas o número já tem pessoa nomeada | 409 `INFORME_O_NOME`, com `pessoas` para a Ana perguntar |

`telefone` é obrigatório. `nome`, `papel` (texto livre: `dona`, `gerente`, `compras`…), `nota` e `ultimoContatoEm` (ISO) são opcionais. Campo ausente no atualizar não apaga o que já estava.

```bash
curl -s -X POST -H "x-analytics-key: $ANALYTICS_API_KEY" \
  -H "x-analytics-agent: ana" -H "content-type: application/json" \
  -d '{ "nome": "Maria", "telefone": "47999998888", "papel": "dona", "nota": "Prefere de manhã" }' \
  "https://<host>/api/analytics/v1/clientes/UUID/contatos"
```

Resposta 201: `{ "contato": { "id", "clienteId", "nome", "telefone", "papel", "nota", "ultimoContatoEm", "origem": "AGENTE", "criadoPor": "ana" }, "criado": true, "atualizado": false, "aprendeuNome": false, "agente": "ana" }`.

A escrita fica em `audit_logs` (`CONTATO_CRIADO` ou `CONTATO_ATUALIZADO`) com `usuarioNome` = o agente.

#### `PATCH /v1/contatos/:id`

Atualiza nome, telefone, papel, nota ou `ultimoContatoEm`. Mesma regra do agente no header. Mandar `""` limpa nome, papel ou nota. Não apaga a pessoa.

#### `POST /v1/contatos/:id/conversa`

Marca a última conversa com aquela pessoa. Sem corpo, usa o horário de agora. Com corpo, `{ "em": "2026-11-13T14:02:00.000Z" }`.

É isso que faz `falarCom` apontar para ela na próxima mensagem. Também vai para o `audit_logs` (`CONTATO_CONVERSA`).

```bash
curl -s -X POST -H "x-analytics-key: $ANALYTICS_API_KEY" \
  -H "x-analytics-agent: ana" -H "content-type: application/json" \
  -d '{}' \
  "https://<host>/api/analytics/v1/contatos/UUID/conversa"
```

#### O que o bot da Ana precisa fazer

1. Na mensagem que chega, `GET /v1/contatos/por-telefone?telefone=` com o número de quem escreveu.
2. `encontrados: 0` — número desconhecido (o fluxo de lead continua como já é; esta API não cria cliente).
3. `encontrados` maior que 1 — não escolha. Pergunte a empresa.
4. Um cliente com `falarCom` — trate a pessoa pelo nome.
5. Um cliente com `perguntarQuem: true` — pergunte com quem está falando. Se `pessoas` tiver nomes, pode citá-los.
6. Quando a pessoa disser o nome, `POST /v1/clientes/:clienteId/contatos` com `nome`, o mesmo `telefone` e o header `x-analytics-agent: ana`. Repetir o POST não duplica.
7. No fim da conversa (ou ao reconhecer a pessoa), `POST /v1/contatos/:id/conversa`.
8. Não há DELETE. Contato errado se corrige no app (ficha do cliente → Pessoas do WhatsApp) ou com PATCH.

---

### Histórico de alterações do cliente (uso interno)

> **Uso interno.** Mostra quem mudou o cadastro e quando. **Nunca repassar ao cliente**, nem citar numa conversa de WhatsApp.

Toda mudança em um cliente (campos do cadastro, criação) e nas pessoas do WhatsApp (criar, editar, apagar) grava uma linha por campo alterado — pelo app ou por esta API (o agente fica com o nome de `x-analytics-agent`). O histórico só cresce: não existe escrita, edição nem exclusão por aqui. Senhas, chaves e certificados nunca são gravados; textos acima de 500 caracteres vêm cortados.

#### `GET /v1/clientes/:id/alteracoes`

Mais novo primeiro. Filtros (todos opcionais, combináveis):

| Parâmetro | O que faz |
|---|---|
| `desde`, `ate` | Período `YYYY-MM-DD`, inclusive, no horário de São Paulo |
| `campo` | Nome técnico do campo (`Nome`, `idVendedor`, `Telefone_Celular`, `papel`…) |
| `autor` | Parte do nome de quem fez (`ana`, `Maria`), sem diferenciar maiúscula |
| `origem` | `app`, `api_agente` ou `sistema` |
| `entidade` | `cliente` ou `contato` |
| `limite` | Linhas por página (padrão 50, **máximo 200**) |
| `pagina` | Começa em 1 |

Resposta:

```json
{
  "clienteId": "UUID",
  "page": 1, "limit": 50, "total": 2, "totalPages": 1,
  "data": [
    {
      "id": "UUID",
      "em": "2026-11-13T14:02:00.000Z",
      "entidade": "cliente",
      "entidadeId": null,
      "acao": "alterado",
      "campo": "idVendedor",
      "valorAntigo": "uuid-vendedor-a",
      "valorNovo": "uuid-vendedor-b",
      "valorAntigoRotulo": "Carla",
      "valorNovoRotulo": "Pedro",
      "autor": { "tipo": "usuario", "id": "UUID", "nome": "Maria" },
      "origem": "app",
      "tela": "CARTEIRA"
    }
  ]
}
```

- `acao`: `alterado`, `criado` ou `excluido`. Em criação/exclusão o campo é `cadastro` (cliente) ou `contato`, e o resumo vem em `valorNovo`/`valorAntigo`.
- `entidade: "contato"` traz o id da pessoa em `entidadeId`.
- `autor.tipo`: `usuario` (app, com login), `agente` (API, `id` = `agente:<nome>`) ou `sistema`.
- `valorAntigoRotulo`/`valorNovoRotulo` só vêm preenchidos quando o valor é um id de vendedor ou de tipo de cliente.
- Erros 400: `ORIGEM_INVALIDA`, `ENTIDADE_INVALIDA`, `DATA_INVALIDA`, `PERIODO_INVALIDO`.

```bash
curl -s -H "x-analytics-key: $ANALYTICS_API_KEY" \
  "https://<host>/api/analytics/v1/clientes/UUID/alteracoes?desde=2026-11-01&origem=api_agente&limite=20"
```

### Cadastro completo, ficha e inativação (11/2026)

#### Regra: "cadastro completo para atendimento"

A Ana só atende cliente que tem **todos** estes campos:

| `campo` | `rotulo` | Quando conta como faltando |
|---|---|---|
| `diaVenda` | Dia de venda (visita) | `Dia_de_venda` vazio |
| `diaEntrega` | Dia de entrega | `Dia_de_entrega` vazio |
| `tabelaPreco` | Tabela de preço | `Condicao_de_pagamento` vazio, ou apontando para uma tabela que não existe / está inativa |
| `vendedor` | Vendedor responsável | sem `idVendedor`, ou vendedor que não existe |

**Tabela de preço:** no Hardt, "tabela de preço" e "condição de pagamento" são a mesma coisa (`/v1/tabelas-preco`): cada uma traz o acréscimo sobre o preço do produto e o prazo. A favorita do cliente é a `Condicao_de_pagamento` (id da tabela). `condicoes_pagamento_permitidas` é só a lista do que ele pode usar — **não** substitui a favorita. Vendedor inativo continua valendo (só precisa existir).

Em todas as respostas o resultado vem assim:

```json
"cadastro": { "completo": false, "faltando": [ { "campo": "diaEntrega", "rotulo": "Dia de entrega" } ] }
```

#### `GET /v1/clientes/:id/ficha`

Só leitura. Tudo que a Ana precisa saber do cliente numa chamada.

```json
{
  "cliente": { "id": "UUID", "nome": "Padaria do Zé", "razaoSocial": "Padaria LTDA", "documento": "12345678000199", "tipoPessoa": "JURIDICA",
               "ativo": true, "email": null, "telefone": null, "celular": "47999998888",
               "endereco": "Rua A, 10, Centro, Joinville/SC", "cidade": "Joinville", "estado": "SC", "cep": "89200000" },
  "diaVenda": ["TER"],
  "diaEntrega": ["QUA"],
  "tabelaPreco": { "id": "1000", "nome": "À vista", "acrescimoPct": 0, "ativo": true },
  "vendedor": { "id": "UUID", "nome": "Carla", "ativo": true },
  "condicaoPagamento": {
    "padrao": { "id": "1000", "nome": "À vista", "qtdParcelas": 1, "parcelasDias": 0 },
    "permitidas": [ { "id": "1000", "nome": "À vista", "ativo": true }, { "id": "2000", "nome": "Boleto 14d", "ativo": true } ]
  },
  "ultimosPedidos": [ { "id": "UUID", "numero": 1234, "data": "2026-11-10T00:00:00.000Z", "total": 25.5, "status": "ENTREGUE", "itens": 2, "especial": false } ],
  "topProdutos90d": [ { "produtoId": "UUID", "produto": "Coxinha", "codigo": "C1", "unidade": "CX", "quantidade": 5, "vezes": 2 } ],
  "contatos": { "...": "mesmo bloco de GET /v1/clientes/:id/contatos" },
  "cadastro": { "completo": true, "faltando": [] },
  "classificacao": { "valor": "CLIENTE", "origem": "automatica", "...": "ver 'Classificação do cadastro'" },
  "somenteFornecedor": false
}
```

- `classificacao` / `somenteFornecedor`: ver [Classificação do cadastro](#classificação-do-cadastro-cliente-fornecedor-ou-a-classificar-11-2026). **Se `somenteFornecedor` for `true`, a Ana não atende.**
- `diaVenda` / `diaEntrega`: lista de dias (`SEG`, `TER`…); vazia = não definido.
- `tabelaPreco` / `vendedor` / `condicaoPagamento.padrao` são `null` quando não há (ou a tabela não existe mais).
- `ultimosPedidos`: até 5, mais novo primeiro, só pedido válido (faturado ou especial, sem cancelado nem bonificação — mesma regra de `/v1/vendas`). `status` é a situação da entrega (`PENDENTE`, `ENTREGUE`, `ENTREGUE_PARCIAL`, `DEVOLVIDO`). `total` = soma dos itens, sem descontar devolução.
- `topProdutos90d`: até 8 produtos dos últimos 90 dias, por número de pedidos (`vezes`) e depois por `quantidade`.
- Erros: 404 `NAO_ENCONTRADO`; 400 `ID_INVALIDO`.

```bash
curl -s -H "x-analytics-key: $ANALYTICS_API_KEY" "https://<host>/api/analytics/v1/clientes/UUID/ficha"
```

#### `GET /v1/cadastros-pendentes`

Cadastros **ativos**, por grupo (mais antigos por nome). Filtros: `grupo`, `vendedorId`, `page` (1…), `limit` (padrão 50, máx. 100). A paginação é feita **depois** da classificação, então `total`/`totalPages` são do grupo pedido.

| `grupo` | O que lista |
|---|---|
| `acertar` (padrão) | Cadastros com **classificação efetiva `CLIENTE` ou `CLIENTE_FORNECEDOR`** e algum dos 4 campos obrigatórios faltando. **Fornecedor puro e "a classificar" não entram** — não são clientes incompletos. |
| `classificar` | Cadastros com classificação efetiva `A_CLASSIFICAR` (sem contas a receber, pedidos nem contas a pagar), **estando ou não** com os 4 campos preenchidos. |
| `telefone` | Clientes (`CLIENTE`/`CLIENTE_FORNECEDOR`) com **telefone incompleto** (ver "Telefones do WhatsApp" abaixo). Eles também aparecem em `acertar`. |

Grupo desconhecido: 400 `GRUPO_INVALIDO`.

```json
{
  "grupo": "acertar",
  "contagens": { "acertar": 12, "classificar": 40, "telefone": 3 },
  "page": 1, "limit": 50, "total": 12, "totalPages": 1,
  "data": [
    { "id": "UUID", "nome": "Padaria do Zé", "cidade": "Joinville", "documento": "12345678000199",
      "vendedorId": "UUID", "vendedor": "Carla", "perfis": ["CLIENTE"],
      "classificacao": { "valor": "CLIENTE", "origem": "automatica", "...": "..." }, "somenteFornecedor": false,
      "completo": false, "faltando": [ { "campo": "diaEntrega", "rotulo": "Dia de entrega" } ],
      "telefoneIncompleto": { "campo": "telefoneIncompleto", "rotulo": "Telefone incompleto", "semNumeroValido": false,
                              "numeros": [ { "bruto": "0474299403", "final": "9403", "motivo": "sem_ddd", "rotuloMotivo": "Falta o DDD" } ] },
      "pendencias": [ { "campo": "diaEntrega", "rotulo": "Dia de entrega" }, { "campo": "telefoneIncompleto", "rotulo": "Telefone incompleto" } ] }
  ]
}
```

- `contagens` vem nas duas respostas e respeita o filtro `vendedorId`; `contagens.acertar` é o mesmo número do `total` de `grupo=acertar`.
- Em `grupo=classificar`, `faltando` é só contexto (não são "clientes incompletos").
- **`faltando` continua sendo só os 4 campos da regra da Ana** (a ficha e a regra de atendimento não mudam). O telefone vem à parte em `telefoneIncompleto` (ou `null`) e `pendencias` junta os dois. `grupo=acertar` agora inclui também o cliente com os 4 campos OK mas telefone incompleto (`completo: true`).

A equipe vê as mesmas listas no app: **Clientes → Cadastros a acertar** (abas *Cadastros pra acertar* e *Classificar*).

#### Telefones do WhatsApp — o que o número precisa ter, ordem preferida e "funcionando" (11/2026)

**O que o número precisa ter.** A Z-API exige `55 + DDD + número`, só dígitos (`5547999998888`). O cadastro guarda quase sempre **sem o 55** — isso é seguro: o 55 entra na hora do envio (`status: "normalizado"`). Vira **`incompleto`** (e pendência "Telefone incompleto" em *Cadastros pra acertar*) quando não dá para adivinhar:

| `motivo` | Exemplo | `rotuloMotivo` |
|---|---|---|
| `sem_ddd` | `34471023`, `0474299403` | Falta o DDD |
| `ddd_55` | — | **Legado, não é mais emitido (dez/2026).** `55996293920` (Joinville) agora é válido: 55 é o DDD do RS e vale como está, para qualquer UF (`numero: "5555996293920"`, `status: "normalizado"`). O valor continua documentado só para quem tinha o código no código |
| `ddd_invalido` | `5935778920` | DDD não existe |
| `celular_sem_9` | `47888092707` | Celular com 9 dígitos precisa começar com 9 |
| `tamanho` | `453264801145` | Quantidade de dígitos errada |
| `numero_invalido` | `4700000000` | Número inválido |

A mesma régua vale para o envio de avisos do app (`botWhatsappService.normalizarTelefone`): número incompleto não é mais mandado ao bot.

**DDD 55 (dez/2026).** Número de 10/11 dígitos que começa com 55 e forma um número válido é DDD 55 (RS): `55996293920` → `5555996293920`, sem ninguém confirmar nada, em qualquer UF. Cada telefone da lista ganhou o campo **`aviso`** (`string | null`, aditivo): vem preenchido ("DDD 55 é do Rio Grande do Sul — confira se o número está certo") só quando o DDD é 55, o estado do cliente está preenchido e não é RS, e o número não tem prova de conversa (pessoa do WhatsApp com último contato registrado, ou número marcado como funcionando — pessoa criada só por migração não tira o aviso). É informativo — não muda `valido`, `numero` nem a pendência. O campo `ddd55Confirmado` segue na resposta (legado, informativo).

##### `GET /v1/clientes/:id/telefones`

Todos os números do cliente (Celular, WhatsApps do cadastro, Telefone, Comercial e pessoas do WhatsApp), **sem repetir** (com/sem 55 e com/sem o 9º dígito são o mesmo), na **ordem preferida**. O mesmo objeto vem na ficha como `telefonesWhatsapp`.

```json
{ "clienteId": "UUID", "nome": "Bona Pães",
  "telefones": [
    { "chave": "4788095072", "numero": "554788095072", "bruto": "47 8809-5072", "final": "5072", "status": "normalizado", "valido": true,
      "motivo": null, "rotuloMotivo": null, "fontes": ["celular"], "pessoas": [], "ordem": 1, "preferencial": true,
      "funcionando": true, "funcionandoEm": "2026-11-16T12:05:00.000Z", "aviso": null },
    { "chave": "4791117038", "numero": "5547991117038", "bruto": "47991117038", "final": "7038", "status": "normalizado", "valido": true,
      "fontes": ["contato"], "pessoas": ["Maria"], "ordem": 2, "preferencial": false, "funcionando": false, "funcionandoEm": null, "aviso": null }
  ],
  "ordemDefinida": true, "preferido": "554788095072", "funcionando": "554788095072", "pendencia": null }
```

- `numero` = formato da Z-API (`null` se incompleto). `preferido` = 1º número **válido** da ordem. `funcionando` = último número que respondeu (o bot avisa).
- Sem ordem gravada (`ordemDefinida: false`): Celular → WhatsApps do cadastro → Telefone → Comercial → pessoas (conversa mais recente primeiro).

##### `PUT /v1/clientes/:id/telefones/ordem`

Exige `x-analytics-agent`. Corpo: `{ "ordem": ["47991117038", "4788095072"] }` (números como estiverem, com ou sem 55/9; o 1º é o preferido; quem ficar de fora vai para o fim na ordem padrão). `[]` volta à ordem padrão. Erros: 400 `ORDEM_INVALIDA`, 400 `TELEFONE_NAO_E_DO_CLIENTE`, 404. Entra no histórico (campo `ordemTelefones`). No app: ficha do cliente → card **Ordem dos telefones no WhatsApp** (`PUT /api/clientes/:uuid/telefones/ordem`, quem edita clientes).

##### `POST /v1/clientes/:id/telefones/funcionando`

Exige `x-analytics-agent`. Corpo: `{ "telefone": "554788095072" }`. O bot chama quando o cliente **responde** por aquele número; não muda a ordem escolhida pela equipe. Histórico: campo `telefoneFuncionando` (só quando troca).

#### Classificação do cadastro (cliente, fornecedor ou a classificar) (11/2026)

Um registro de `clientes` pode ser cliente, fornecedor, os dois, ou ainda não ter movimento (importado). `classificacao.valor`:

| `valor` | Regra automática |
|---|---|
| `CLIENTE` | só tem contas a receber / pedidos |
| `FORNECEDOR` | só tem contas a pagar |
| `CLIENTE_FORNECEDOR` | tem os dois (continua sendo cliente: precisa dos 4 campos) |
| `A_CLASSIFICAR` | não tem nenhum dos três (a equipe escolhe) |

**Evidências** (calculadas ao vivo, nada é gravado):
- `temContasReceber`: existe **qualquer** conta a receber do cliente, de qualquer status (inclusive quitada/cancelada — é histórico).
- `temPedido`: existe pedido **não cancelado e não bonificação**. É mais largo que o "pedido válido" de `/v1/vendas` (faturado ou especial) de propósito: pedido feito e ainda não faturado já prova que é cliente; pedido só de bonificação não prova.
- `temContasPagar`: o **documento** (CPF/CNPJ, comparado sem pontuação e com letras de CNPJ alfanumérico preservadas; documento vazio nunca casa) bate com o de um fornecedor que tenha ao menos uma conta a pagar, de qualquer status.
- O arquivo morto de parcelas importadas do CA não entra, e o campo "perfis" do cadastro **não** decide nada (vazio vira "cliente" no mapa): `perfis` aparece só como dica.

**Override manual:** a equipe (app) ou o agente (`POST` abaixo) pode fixar `CLIENTE`, `FORNECEDOR` ou `CLIENTE_FORNECEDOR`; vale por cima do automático (`origem: "manual"`). `"automatica"` desfaz. Nunca se grava `A_CLASSIFICAR`.

```json
{
  "valor": "CLIENTE",
  "origem": "automatica",
  "automatica": "CLIENTE",
  "manual": null,
  "somenteFornecedor": false,
  "evidencias": { "temContasReceber": true, "temPedido": true, "temContasPagar": false },
  "perfis": ["CLIENTE"]
}
```

- `origem`: `manual` | `automatica`. `manual` é `null` sem override. `somenteFornecedor` = (`valor` é `FORNECEDOR`). `perfis`: lista (maiúscula) do que veio no cadastro; `[]` se nada foi registrado.
- Aparece como `classificacao` (+ `somenteFornecedor` no topo do item) em: `GET /v1/clientes/:id/ficha`, `GET /v1/cadastros-pendentes`, cada item de `GET /v1/contatos/por-telefone` (`data`) e cada item de `GET /v1/clientes` (`data`; o `clienteId` do item).

**Regra para o bot:** a Ana **não atende** quando `somenteFornecedor` é `true`, e **não trata `A_CLASSIFICAR` como cliente normal** até a equipe classificar (a mudança no bot é separada; aqui só se documenta o contrato).

##### `POST /v1/clientes/:id/classificacao`

Exige `x-analytics-agent`. Corpo: `{ "classificacao": "CLIENTE" | "FORNECEDOR" | "CLIENTE_FORNECEDOR" | "automatica" }` (`null` também desfaz). Resposta 200: `{ "classificacao": { …objeto acima… } }`. Repetir o mesmo valor é idempotente.

- Erros: 400 `CLASSIFICACAO_INVALIDA` (inclui `A_CLASSIFICAR` e corpo vazio), 400 sem o cabeçalho do agente, 400 `ID_INVALIDO`, 404 `NAO_ENCONTRADO`.
- Cada mudança entra em `GET /v1/clientes/:id/alteracoes` (campo `classificacao`, valores como `automatica:FORNECEDOR` → `manual:CLIENTE`, tela "Cadastros pra acertar").

```bash
curl -s -X POST -H "x-analytics-key: $ANALYTICS_API_KEY" -H "x-analytics-agent: ana" -H "content-type: application/json" \
  -d '{"classificacao":"FORNECEDOR"}' "https://<host>/api/analytics/v1/clientes/UUID/classificacao"
```

#### Ficha editável do painel do bot (11/2026)

Pedido do Clarkson (13/11): corrigir o cadastro **dentro do painel do bot**, sem abrir outra aba. Quem
edita é a **equipe**, pelo painel; os agentes comerciais (Ana, Luke) continuam só pedindo inativação.

- `x-analytics-agent` obrigatório e com prefixo permitido em `ANALYTICS_CADASTRO_AGENTES` (padrão `painel`).
  O bot manda `painel-<nome de quem salvou>`. Outro agente → `403 AGENTE_SEM_PERMISSAO`.
- Tudo vai para o histórico (`cliente_alteracoes`, autor = o agente, tela "Painel do bot > Ficha do cliente")
  e para o `audit_logs` (`CLIENTE_ALTERADO`).

##### `GET /v1/cadastro-opcoes`
`{ dias, vendedores: [{ id, nome }], tabelas: [{ id, nome, acrescimoPct, valorMinimo }], classificacoes, motivosInativacao }` — só ativos.

##### `PATCH /v1/clientes/:id/cadastro`
Campos opcionais (ausente = não mexe): `diaVenda`, `diaEntrega` (`["SEG","QUA"]` ou `"SEG,QUA"`), `tabelaPrecoId`,
`vendedorId`, `telefones: { celular, telefone, comercial }` (`""` limpa), `whatsapps: [..]`, `contatos: [{ id, telefone }]`
(pessoas do WhatsApp deste cliente), `telefonePreferido`, `classificacao` (`CLIENTE | FORNECEDOR | CLIENTE_FORNECEDOR | automatica`).
Telefone precisa de DDD + número (mesma régua da pendência "Telefone incompleto"); grava sem o 55.
Erro de validação → `400 DADOS_INVALIDOS` com `erros: [{ campo, mensagem }]` e nada é gravado.
Tabela nova entra em `condicoes_pagamento_permitidas` quando essa lista não está vazia.
Resposta: `{ ok, mudou, ficha, resolvido, grupos, pendencias }` — `resolvido: true` = saiu de acertar/classificar/telefone.
Cliente inativo → `409 CLIENTE_INATIVO`.

**13/11 — ficha completa pelo bot.** O mesmo PATCH também aceita (mesmas validações do `PATCH /clientes/:uuid` do app):
`razaoSocial` (não vazia), `nomeFantasia`, `documento` (CNPJ/CPF com DV válido e único; acerta `Tipo_Pessoa`), `email`,
`inscricaoEstadual` (só dígitos; SC = 9) e `indicadorIe` (`CONTRIBUINTE | CONTRIBUINTE_ISENTO | NAO_CONTRIBUINTE`),
`endereco: { logradouro, numero, complemento, bairro, cidade, estado, cep }` (cidade **só da lista oficial** — fora dela
volta o erro com `sugestoes`; UF 2 letras; CEP 8 dígitos; grava a trilha do endereço com o agente como autor),
`observacoes`, `observacaoComercial` (aviso fixado), `canais` (`Presencial | Whatsapp | Telefone`), `categoriaId`
(segmento, ativo; auditado como no app) e `tabelasPermitidas: [ids]` (ativas; a favorita entra junto).
`contatos: [{ id, telefone?, nome?, papel? }]` corrige número e/ou nome/papel da pessoa do WhatsApp.
Fica de fora: ponto GPS (aprovação do módulo de GPS), reativar, indicação, ciclo/insight e "também fornecedor".
**21/12/2026 — CNPJ sem inscrição estadual.** Quando `documento`, `inscricaoEstadual` ou `indicadorIe` mudam e o resultado é um
CNPJ sem inscrição e sem `CONTRIBUINTE_ISENTO`, o PATCH devolve `400 DADOS_INVALIDOS` com
`erros: [{ campo: 'inscricaoEstadual', mensagem }]` e nada é gravado: ou informe a `inscricaoEstadual`, ou mande
`indicadorIe: "CONTRIBUINTE_ISENTO"`. Cadastro legado sem IE segue aceitando edição de outros campos (observação, telefone etc.).
`GET /v1/cadastro-opcoes` passou a trazer `categorias`, `canais` e `indicadoresIe`; a ficha (`GET /v1/clientes/:id/ficha`)
traz em `cliente` os campos separados `nomeFantasia`, `enderecoCampos`, `inscricaoEstadual`, `indicadorIe`, `observacoes`,
`observacaoComercial`, `canais` e `categoria`. A ficha da API da IA (`POST /cliente/ficha`) passou a trazer `cliente.id`.

##### `POST /v1/clientes/:id/inativar`
`{ motivo, detalhe? }` (mesmos motivos do pedido de inativação). Inativa **na hora** (`Ativo = false`), grava no
histórico e fecha como `aprovada` o pedido de inativação pendente do cliente. Já inativo → `409 CLIENTE_JA_INATIVO`.

##### `GET /v1/clientes/:id/contexto`
Só leitura, para decidir entre acertar e inativar: `atendimentos` (últimas 15 visitas/notas, com `observacao` e
`vendedor`), `pedidos` (últimos 8, qualquer status menos bonificação, com total), `alteracoes` (histórico campo a campo,
existe desde nov/2026), `auditoria` (audit_logs `CLIENTE_ALTERADO`, mais antigo; `idVendedor` com o nome),
`inativacoes` e as observações do cadastro. Mudança feita antes desses registros não tem quem/quando.

#### `POST /v1/clientes/:id/inativacao`

A Ana **pede**; ela nunca inativa. Exige o cabeçalho `x-analytics-agent`. Uma pessoa autorizada aprova ou recusa no app (**Clientes → Cadastros a acertar → Pedidos de inativação**); aprovar inativa o cliente e fica no histórico (`/v1/clientes/:id/alteracoes`: campo `Ativo` e campo `inativacao`, com o motivo e quem pediu).

```json
{ "motivo": "fechou", "detalhe": "Dono disse que fechou a loja" }
```

| `motivo` | Quando usar |
|---|---|
| `fechou` | fechou o negócio |
| `trocou_dono` | mudou de dono |
| `parou_de_comprar` | parou de comprar |
| `numero_errado` | o número/contato não é do cliente |
| `outro` | exige `detalhe` |

`detalhe` é opcional (obrigatório em `outro`), até 500 caracteres.

Resposta nova — **201**:

```json
{ "duplicado": false,
  "solicitacao": { "id": "UUID", "clienteId": "UUID", "cliente": "Padaria do Zé", "motivo": "fechou", "motivoRotulo": "Fechou o negócio",
                   "detalhe": "Dono disse que fechou a loja", "solicitadoPor": "ana", "origem": "api_agente", "status": "pendente",
                   "decididoPor": null, "decididoEm": null, "observacaoDecisao": null, "criadoEm": "2026-11-13T14:02:00.000Z" } }
```

Já existe um pedido **pendente** para o cliente — **200**, devolve o que já estava lá, sem criar outro: `{ "duplicado": true, "solicitacao": { … } }`.

Erros: 400 `AGENTE_OBRIGATORIO` / `AGENTE_INVALIDO`, `MOTIVO_INVALIDO`, `CAMPO_OBRIGATORIO` (detalhe em `outro`), `CAMPO_LONGO`; 404 `NAO_ENCONTRADO`; **409 `CLIENTE_JA_INATIVO`** (nada é criado).

Depois que o pedido é decidido, a Ana pode pedir de novo (vira um pedido novo).

#### `GET /v1/inativacoes`

Só leitura. Filtros: `status` = `pendente` (padrão), `aprovada`, `recusada` ou `todas`; `clienteId`; `page`, `limit` (padrão 50, máx. 100). Pendentes vêm do mais antigo; os demais, do mais novo. Cada item tem o formato de `solicitacao` acima; depois de decidido traz `decididoPor: { id, nome }`, `decididoEm` e `observacaoDecisao`. Erro: 400 `STATUS_INVALIDO`.

## Backup do banco — `GET /v1/backup`

Download **somente leitura** do Postgres inteiro, para o agente **Luke** gravar no Google Drive do dono. O formato é o custom do `pg_dump` (`-Fc`, já comprimido). Esse formato precisa reescrever o índice no fim do arquivo, então o servidor grava um temporário em `/tmp`, e **só se o `pg_dump` terminar bem** esse arquivo é enviado em stream, com `Content-Length`. O Node não carrega o dump na memória. O temporário é apagado quando o download acaba (ou se o `pg_dump` falhar — aí a resposta é JSON de erro, não um arquivo cortado). O pico de disco no container é o tamanho do dump (algumas centenas de MB).

Isto é separado do backup automático de 15 minutos (`backend/services/backupService.js`), que sobe o arquivo pela conta do Drive ligada nas Configurações. Esta rota não usa essa conta: quem grava no Drive é o Luke, do lado dele.

### Por que duas chaves

`ANALYTICS_API_KEY` é a chave de todos os agentes de venda. O dump é o banco inteiro (clientes, financeiro, configurações). Se essa chave vazar, ela **não** pode baixar o banco. A rota exige as três coisas:

| Header | Valor |
|---|---|
| `x-analytics-key` | `ANALYTICS_API_KEY` (a mesma das outras rotas) |
| `x-backup-key` | `BACKUP_API_KEY` (só desta rota) |
| `x-analytics-agent` | `luke` (maiúsculas não importam) |

`x-analytics-agent` **não é senha** — qualquer um pode escrever o header. Quem tranca é a `BACKUP_API_KEY`. O nome fica no log e na auditoria para saber quem pediu.

Sem `BACKUP_API_KEY` no ambiente, a rota responde **503** (`BACKUP_NAO_CONFIGURADO`) e não chama o `pg_dump`. O resto da API de analytics continua igual.

As duas chaves vão **só no header**. Na URL (`?x-backup-key=` ou `?backup_key=`), a API recusa (400): o servidor anota a URL no log.

### EasyPanel

No serviço **hardt-backend**, aba Environment, crie `BACKUP_API_KEY` com uma senha longa sorteada (40 caracteres ou mais), **diferente** da `ANALYTICS_API_KEY` e do `ADMIN_SECRET`. Não commite, não cole em chat e não use em print. Salve e faça o deploy. Sem essa variável o backup por esta rota fica desligado.

Não é preciso variável nova para o `pg_dump`: o `backend/Dockerfile` instala `postgresql17-client`. Não há Nixpacks neste repositório; o build do backend é o Dockerfile.

### O que volta

Sucesso: **200**, corpo binário, sem JSON. `Content-Length` é o tamanho do arquivo — se o download cair no meio, o cliente consegue ver que veio menos byte do que o prometido.

| Header | |
|---|---|
| `Content-Type` | `application/octet-stream` |
| `Content-Disposition` | `attachment; filename="hardt-banco-AAAA-MM-DD-HHMM.dump"` |
| `X-Backup-Formato` | `pg_dump-custom` |

O nome usa o fuso de São Paulo (data e hora). O formato é o custom do Postgres (`pg_dump --format=custom --no-owner --no-privileges`), o mesmo do backup automático.

Enquanto um dump está rodando (este ou o automático de 15 min), a próxima chamada recebe **409** `BACKUP_EM_ANDAMENTO`. Não há fila. Chave de backup errada: **401**, e 20 erros no mesmo IP por minuto passam a **429**. Agente que não é o luke: **403**.

O `pg_dump` tem 20 minutos para terminar. Se passar disso, a conexão cai e a resposta não é um arquivo válido.

O log do servidor anota início e fim: agente, horário, nome do arquivo, tamanho em bytes e duração. A auditoria (`audit_logs`, ação `BACKUP_BANCO`, usuário `luke`) guarda o mesmo, sem o conteúdo do arquivo. A senha do banco não entra no log, na auditoria nem na resposta. O `pg_dump` recebe a senha por variável de ambiente, não pela linha de comando.

### Versão do Postgres

O serviço **hardtapp** é Postgres **17** (conferido em 28/07/2026; ver `backend/docs/backup-restauracao.md`). O `pg_dump` precisa ser **17 ou mais novo** — o 16 falha com `server version mismatch` / `unsupported version`. A rota lê as duas versões antes de começar e, se o client for mais antigo que o servidor, responde **503** `VERSAO_INCOMPATIVEL` e não gera arquivo.

Como conferir depois do deploy, sem baixar o banco:

```bash
# dentro do container do hardt-backend
pg_dump --version

# as duas versões juntas (pg_dump e o servidor), pela rota que já existe
curl -s -H "x-admin-secret: $ADMIN_SECRET" \
  "https://<host>/api/admin-exec/diag-backup"
```

No JSON, `pgDump` é a versão do client e `servidor` é o `SELECT version()` do hardtapp. O número maior do client tem que ser igual ou maior que o do servidor.

### Pedir o arquivo

```bash
curl -fS --retry 0 \
  -H "x-analytics-key: $ANALYTICS_API_KEY" \
  -H "x-backup-key: $BACKUP_API_KEY" \
  -H "x-analytics-agent: luke" \
  -o hardt-banco.dump \
  "https://<host>/api/analytics/v1/backup"
```

Não use `curl -v` em log compartilhado: o `-v` imprime os headers, inclusive as chaves.

Só fique com o arquivo se o `curl` terminar com código 0. Se a conexão cair no meio, o curl sai com erro e o arquivo está incompleto — apague e peça de novo. Um 200 com fim limpo é o que vale. Antes de subir para o Drive, confira o arquivo:

```bash
pg_restore --list hardt-banco.dump >/dev/null
```

Se esse comando falhar, o dump está cortado ou corrompido. Não suba para o Drive no lugar de um backup bom.

Um banco de algumas centenas de MB pode levar minutos. Se o proxy do EasyPanel cortar a resposta no meio (download que para sempre no mesmo ponto), aumente o tempo de resposta do serviço **hardt-backend**. A rota manda `X-Accel-Buffering: no` para o proxy não segurar o arquivo inteiro.

### Restaurar (`pg_restore`)

O `pg_restore` tem que ser **17 ou mais novo**, igual ao `pg_dump` que gerou o arquivo. No Mac: `brew install postgresql@17` e use `/opt/homebrew/opt/postgresql@17/bin/pg_restore`. Restaure num banco **vazio**. Não restaure por cima de um banco que ainda tem dado que importa.

```bash
createdb hardt_restaurado
pg_restore --no-owner --no-privileges --exit-on-error \
  -d hardt_restaurado hardt-banco-2026-11-13-1230.dump
psql hardt_restaurado -c "SELECT count(*) FROM pedidos;"
```

`--no-owner --no-privileges` (na geração e aqui) deixa restaurar com qualquer usuário. Para voltar a produção, aponte a `DATABASE_URL` do backend para esse banco, ou restaure num Postgres novo e vazio e reinicie o backend. O passo a passo do backup automático está em `backend/docs/backup-restauracao.md`.

### Erros desta rota

| HTTP | codigo | quando |
|---|---|---|
| 400 | `CHAVE_NA_URL` | chave na query string |
| 401 | `CHAVE_INVALIDA` | `x-analytics-key` errada |
| 401 | `BACKUP_CHAVE_INVALIDA` | `x-backup-key` errada |
| 403 | `AGENTE_NAO_AUTORIZADO` | header do agente não é `luke` |
| 409 | `BACKUP_EM_ANDAMENTO` | já existe um `pg_dump` rodando |
| 429 | `LIMITE` | muitas chaves de backup erradas |
| 503 | `BACKUP_NAO_CONFIGURADO` | falta `BACKUP_API_KEY` |
| 503 | `BANCO_NAO_CONFIGURADO` | falta `DATABASE_URL` ou ela não é um endereço Postgres |
| 503 | `PG_DUMP_INDISPONIVEL` | a imagem não tem `pg_dump` |
| 503 | `VERSAO_INCOMPATIVEL` | `pg_dump` mais antigo que o servidor |
| 503 | `BANCO_INDISPONIVEL` | não deu para ler a versão do servidor |
| 504 | `BACKUP_TIMEOUT` | passou de 20 minutos sem produzir o arquivo |
| 500 | `BACKUP_FALHOU` | `pg_dump` falhou antes de enviar bytes |

A mensagem de erro não traz senha, connection string nem o texto cru do `pg_dump`.

---

## O que esta API não faz

- Não inativa cliente: só **pede** a inativação (`POST /v1/clientes/:id/inativacao`); a decisão é de uma pessoa no app.
- Não apaga contato de cliente. Quem corrige um nome errado é o PATCH, ou a ficha do cliente no app.
- Não envia WhatsApp, boleto, Pix nem e-mail.
- Não cria, edita ou cancela pedido, nota ou devolução.
- Não dá baixa, não estorna e não concilia.
- Não executa SQL nem código enviado pelo chamador. O backup é um `pg_dump` fixo, só leitura — não aceita comando, filtro nem nome de tabela na URL.
- Não devolve senha, token, certificado ou a própria chave.
