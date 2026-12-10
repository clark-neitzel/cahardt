# Ana: "onde entrego?" — instruções para ajustar o bot

> **Publicado na API 1.11.0 com o recurso DESLIGADO** (a equipe liga depois, por decisão do dono). Fonte oficial: `backend/docs/ia-consulta-api.md` do CA-Hardt (seção "Local de entrega (v1.11.0)").
> **Não decida pela versão.** Decida pela **chave** `locaisEntrega`: **ausente** (a chave NÃO existe na resposta; a API **nunca** manda `locaisEntrega: null`) = recurso desligado, comporte-se como hoje. Só o teste "a chave existe?" vale — não teste `=== null`. Com o recurso desligado, `localEntrega` no pedido e os dois endpoints novos respondem `409 LOCAL_ENTREGA_DESLIGADO` e nada é criado.
> **Um endpoint de cada vez:** o bot atual, sem nenhuma mudança, continua fechando pedido. Dá para adotar primeiro só o `locaisEntrega` + `localEntrega` no pedido; `cadastrar_outra_loja` e `alterar_local_pedido` entram depois, cada um quando estiver pronto.

Data: 08/12/2026. Bot: `~/dev-local/hardt-wpp-bot` (arquivos citados em `backend/src`; as linhas valem para a cópia de trabalho desta data, que tinha alterações não commitadas).

## 1. O que o sistema passa a fazer

Um cliente pode ter **uma outra loja** para entrega, além do endereço do cadastro. Exemplo: compra com o CNPJ de Araquari e às vezes recebe em Joinville.

| Situação | O que acontece |
|---|---|
| Cliente sem outra loja | Nada muda. Não pergunte nada. |
| Cliente com outra loja | Cada pedido de entrega precisa dizer onde: outra loja, cadastro ou outro endereço. |
| Pedido enviado sem a escolha | É aceito, mas aparece "Falta escolher o local" e não entra na carga até a equipe escolher. |
| Nota fiscal e cobrança | Continuam no endereço do cadastro, sempre. |

## 2. Regras de conversa

**Perguntar**
1. Só pergunte quando `locaisEntrega.perguntar` for `true` e o pedido for de **entrega** (não retirada).
2. Pergunte a **cada pedido**. Não presuma pela vez anterior e não sugira uma resposta como padrão.
3. Mostre o local no resumo antes de fechar. Só envie depois do "pode".

**Cadastrar outra loja**
4. Só quando `podeCadastrarOutraLoja` for `true` e o próprio cliente falar que quer receber em outro lugar.
5. Pergunte se é para guardar. "Só desta vez" = não cadastra; mande como outro endereço.
6. Peça rua, número, bairro e **cidade**. Peça a localização do WhatsApp se ele puder.
7. Localização recebida: confirme que é o lugar da entrega ("essa localização é da loja?"). O cliente pode ter mandado onde ele está agora.

**Nunca**
8. Nunca troque nem apague a loja guardada. Nunca altere o cadastro. Se o cliente pedir, passe para a equipe.
9. Se ele já tem loja e quer um terceiro lugar: vale só para aquele pedido.
10. Nunca diga "o motorista já recebeu". Diga "anotei no pedido".
11. Nunca mande mensagem por conta própria sobre isso. Só responda a quem está conversando.

**Sem resposta**
12. Cliente não respondeu onde entregar: feche **sem** `localEntrega`. A equipe escolhe.
13. Fechamento automático por silêncio: envie a escolha só se o cliente respondeu explicitamente. Nunca cadastre loja no automático.

**Identificação**
14. Vale o **telefone** de quem manda a mensagem. `documento` no corpo é ignorado.
15. Se a conversa está vinculada por documento e a API devolve outro cliente (`conferirDocumento` com divergência): não ofereça loja e não grave nada.

## 3. Exemplos de diálogo

**A. Cliente com outra loja**
```
Ana:     Oi, Jeff Café! Onde entrego dessa vez?
         1. Loja de Joinville (Rua dos Ipês, 450)
         2. Araquari (Rua das Palmeiras, 120)
         3. Outro endereço
Cliente: Joinville
Ana:     Confere: 10 pacotes de coxinha, quinta, na loja de Joinville. Posso fechar?
Cliente: Pode
Ana:     Pedido anotado para Joinville.
```
Envia `POST /congelados/pedido` com `"localEntrega": { "modo": "OUTRA_LOJA" }`.

**B. Cliente sem outra loja, quer guardar**
```
Cliente: Dessa vez entrega na nossa outra loja, em Joinville
Ana:     Claro! Me passa rua, número e bairro? Se puder, mande a localização também.
Cliente: Rua dos Ipês, 450, América  [localização]
Ana:     Confere: Rua dos Ipês, 450, América, Joinville. Entrego este pedido aí e guardo como sua outra loja?
Cliente: Sim, pode guardar
Ana:     Feito! Nas próximas eu pergunto onde entregar.
```
Primeiro `POST /cliente/local-entrega`, depois o pedido com `OUTRA_LOJA`.

**C. Já tem loja, quer outro lugar**
```
Cliente: Hoje é na Rua XV, 80, Centro, Joinville
Ana:     Anoto Rua XV, 80, Centro, Joinville só para este pedido. Confere?
Cliente: Isso
Ana:     Pronto! Sua loja guardada continua a mesma.
```
Envia `"localEntrega": { "modo": "OUTRO_ENDERECO", "endereco": "Rua XV, 80, Centro", "cidade": "Joinville" }`.

**D. Não respondeu onde entregar**
```
Ana:     Anotei o pedido. O local de entrega a equipe confirma.
```
Envia o pedido sem `localEntrega`.

**E. Mudar depois de enviado, já em carga** (`PEDIDO_EM_CARGA`)
```
Ana:     Esse pedido já está separado para sair. Vou chamar a equipe para conferir o local com você.
```

## 4. API

Base: `/api/ia-consulta/v1`. Header: `x-ia-api-key`. Sucesso vem em `{ "meta": {...}, "dados": {...} }`. Erro vem como `{ "error": "...", "code": "..." }`, sem envelope. Os exemplos abaixo mostram só o conteúdo de `dados`.

Erros de todos os endpoints: `401` chave inválida, `429` mais de 60 por minuto, `503` chave não configurada (sem `code`).

**`500 LOCAL_ENTREGA_INDISPONIVEL`** (com `code`): o banco não respondeu na hora de **ler a configuração do local de entrega**. Só acontece em **escrita**: `POST /congelados/pedido` com `localEntrega` no corpo **e `modo` diferente de `retirada`** (retirada ignora a escolha antes de ler a configuração, então nunca dá esse 500), e os dois endpoints novos (4.3 e 4.4). **Leitura nunca falha por isso** (reconhecimento e consulta de pedido seguem respondendo; na dúvida a chave `locaisEntrega`/`localEntrega` simplesmente não vem) e pedido **sem** `localEntrega` nunca recebe esse erro. O erro vem **antes de qualquer gravação**: nada é criado/gravado. Trate como **retry**: no pedido, reenvie com a **mesma** `idempotencyKey`; nos endpoints novos, repita a mesma chamada. Como nada tinha sido gravado, o retry que dá certo devolve `gravado:true` (não `jaGravado:true`); `jaGravado:true` só aparece se uma chamada anterior chegou a gravar (ex.: resposta perdida por timeout).

### 4.1 Campo novo no reconhecimento: `locaisEntrega`

Em `POST /cliente/reconhecer-telefone` e `POST /congelados/reconhecer-telefone`.

Com outra loja:
```json
"locaisEntrega": {
  "perguntar": true,
  "cadastro":  { "cidade": "Araquari", "resumo": "Rua das Palmeiras, 120, Centro" },
  "outraLoja": { "cidade": "Joinville", "resumo": "Rua dos Ipês, 450, América",
                 "referencia": "ao lado do posto", "temPontoNoMapa": true },
  "podeCadastrarOutraLoja": false
}
```
Sem outra loja:
```json
"locaisEntrega": { "perguntar": false, "cadastro": { "cidade": "Araquari", "resumo": "Rua das Palmeiras, 120, Centro" },
                   "outraLoja": null, "podeCadastrarOutraLoja": true }
```
- **Chave ausente**: recurso desligado. A chave **não existe** na resposta — nunca vem `null`. Teste se a chave existe (`'locaisEntrega' in dados`), não `=== null`. Trate "sem `locaisEntrega`" como hoje. Quando a chave existe, `outraLoja` dentro dela é que pode ser `null` (cliente sem loja).
- `podeCadastrarOutraLoja` é `true` só se o cadastro pela Ana estiver liberado no sistema **e** o cliente não tiver loja **e** o telefone estiver em um só cadastro. Telefone ligado a mais de um cadastro: `false`.

### 4.2 Campo novo ao criar pedido: `POST /congelados/pedido`

`localEntrega` é **opcional**. Três formatos:
```json
{ "modo": "OUTRA_LOJA" }
{ "modo": "CADASTRO" }
{ "modo": "OUTRO_ENDERECO", "endereco": "Rua XV, 80, Centro", "cidade": "Joinville",
  "linkLocalizacao": "https://www.google.com/maps?q=-26.30,-48.84" }
```
Pedido completo:
```json
{ "telefone": "5547999998888",
  "itens": [ { "id": "<id do catálogo>", "quantidade": 10 } ],
  "modo": "entrega", "data": "2026-12-17", "idempotencyKey": "<uuid>",
  "localEntrega": { "modo": "OUTRA_LOJA" } }
```
Resposta (os campos de hoje, mais `localEntrega`):
```json
{ "id": "…", "numero": 123, "status": "AGUARDANDO", "total": 240.0, "origem": "WHATSAPP_IA", "itens": [ ],
  "localEntrega": { "modo": "OUTRA_LOJA", "cidade": "Joinville", "resumo": "Rua dos Ipês, 450, América", "faltaEscolher": false } }
```
- `localEntrega` na resposta **só existe com o recurso ligado** (desligado: a chave não vem; e enviar `localEntrega` com o recurso desligado dá `409 LOCAL_ENTREGA_DESLIGADO`, nada é criado).
- `modo: "retirada"` ignora a escolha.
- `endereco` é um **texto** ("Rua XV, 80, Centro"); a `cidade` vem padronizada na resposta ("joinville" → "Joinville").
- Cliente novo (visitante, ainda sem cadastro) pode usar `OUTRO_ENDERECO` e `CADASTRO`. `OUTRA_LOJA` para visitante é `409 SEM_OUTRA_LOJA` (visitante não tem loja guardada).
- Retry com a mesma `idempotencyKey` devolve a escolha **já gravada** e ignora a nova. Para mudar, use 4.4 com `fonte:"FILA"`.
- **A `idempotencyKey` tem de ser estável entre os retries do MESMO fechamento**: gere **uma vez** por rascunho/pedido, guarde, e reenvie a mesma em qualquer repetição (timeout, 500, `LOCAL_ENTREGA_INDISPONIVEL`). Chave nova a cada tentativa = pedido em dobro.

Erros (nada é criado):

| HTTP | `code` | O que fazer |
|---|---|---|
| 400 | `MODO_INVALIDO` | Erro de programação. Registre e avise a equipe. |
| 400 | `ENDERECO_VAZIO` | Peça o endereço de novo. |
| 400 | `ENDERECO_LONGO` | Máximo 500 caracteres. Resuma e confirme. |
| 400 | `ENDERECO_INVALIDO` | `endereco` não é texto, tem caractere inválido ou a cidade é inválida. Peça de novo. |
| 400 | `CIDADE_OBRIGATORIA` | Pergunte a cidade. |
| 400 | `LINK_INVALIDO` | Reenvie sem `linkLocalizacao`. |
| 409 | `SEM_OUTRA_LOJA` | A loja foi removida. Reconheça de novo e pergunte. |
| 409 | `LOCAL_ENTREGA_DESLIGADO` | Reenvie sem `localEntrega` e ponha o endereço em `observacaoInterna`. |
| 500 | `LOCAL_ENTREGA_INDISPONIVEL` | O sistema não leu a configuração agora; nada foi criado (só ocorre com `localEntrega` e `modo` diferente de `retirada`). Repita com a **mesma** `idempotencyKey`. |

Os erros de hoje (`PROMOCAO_INVALIDA` etc.) não mudam.

### 4.3 Endpoint novo: `POST /cliente/local-entrega` (cadastrar a outra loja)

Só cria quando o cliente **não tem** nenhuma. Nunca substitui.
```json
{ "telefone": "5547999998888",
  "logradouro": "Rua dos Ipês", "numero": "450", "bairro": "América", "cidade": "Joinville",
  "estado": "SC", "cep": "89201000", "complemento": null, "referencia": "ao lado do posto",
  "latitude": -26.30, "longitude": -48.84,
  "linkLocalizacao": null,
  "confirmadoPeloCliente": true }
```
Obrigatórios: `telefone`, `logradouro`, `cidade`, `confirmadoPeloCliente: true` (o booleano `true`). Mande `latitude` e `longitude` juntos quando tiver a localização.
`linkLocalizacao` **só serve para tirar a coordenada** quando não vieram `latitude`/`longitude`: link curto (maps.app.goo.gl) sem coordenada grava a loja **sem ponto no mapa** (`temPontoNoMapa:false`) — nada é cadastrado a mais.

Resposta:
```json
{ "encontrado": true, "gravado": true, "jaGravado": false,
  "outraLoja": { "cidade": "Joinville", "resumo": "Rua dos Ipês, 450, América", "referencia": "ao lado do posto", "temPontoNoMapa": true } }
```
- Retry com o mesmo endereço: `gravado:false, jaGravado:true`. A comparação ignora maiúscula/minúscula, acento, espaços e pontuação repetidos (`rua dos cravos` = `Rua dos Cravos`).
- Telefone desconhecido: `200 { "encontrado": false }`.

| HTTP | `code` | O que fazer |
|---|---|---|
| 400 | `TELEFONE_OBRIGATORIO` | Erro de programação. |
| 400 | `CONFIRMACAO_OBRIGATORIA` | Peça o "sim" do cliente antes. |
| 400 | `ENDERECO_INCOMPLETO` | Pergunte rua e cidade. |
| 400 | `ENDERECO_INVALIDO` | CEP, UF ou tamanho inválido. Peça de novo. |
| 400 | `PONTO_INVALIDO` | Só um dos dois, ou fora do Brasil. Reenvie sem latitude/longitude. |
| 400 | `LINK_INVALIDO` | Reenvie sem `linkLocalizacao`. |
| 409 | `JA_TEM_OUTRA_LOJA` | Não troque. Use `OUTRO_ENDERECO` neste pedido; se ele quer trocar a loja, passe para a equipe. |
| 409 | `ENDERECO_IGUAL_CADASTRO` | É o endereço do cadastro. Use `CADASTRO` ou não envie nada. |
| 409 | `TELEFONE_EM_VARIOS_CADASTROS` | Não cadastre. Use `OUTRO_ENDERECO` e passe para a equipe. |
| 409 | `LOCAL_ENTREGA_DESLIGADO` | Recurso desligado **ou** cadastro pela Ana não liberado. Ponha o endereço em `observacaoInterna`. |
| 409 | `CONFLITO` | Alguém mexeu ao mesmo tempo. Repita uma vez. |
| 500 | `LOCAL_ENTREGA_INDISPONIVEL` | O sistema não leu a configuração agora; nada foi gravado. Repita a mesma chamada: como nada foi gravado, o retry que dá certo devolve `gravado:true` (`jaGravado:true` só se uma chamada anterior já tinha gravado). |

### 4.4 Endpoint novo: `POST /cliente/pedido/local-entrega` (mudar o local de um pedido)

Para pedido comum ou da fila, ainda não entregue e **fora de carga**.
- **Kit Festa não entra aqui** (`PEDIDO_KITFESTA`): use `POST /cliente/pedido/endereco-entrega`. Não misture os dois endpoints no mesmo pedido.
- Pedido da fila **já aprovado depois**: a escolha é aplicada no **pedido real** (a resposta traz `fonte:"FILA"` e o `pedidoId` do pedido), com as mesmas travas: se já está em carga (`PEDIDO_EM_CARGA`) ou a entrega já andou (`ENTREGA_NAO_PENDENTE`), passe para a equipe.
- Pedido que já tinha um endereço digitado antes de entrar na carga: a Ana **pode substituir** (o texto antigo fica no histórico).
```json
{ "telefone": "5547999998888", "fonte": "PEDIDO", "numero": 1234,
  "localEntrega": { "modo": "CADASTRO" } }
```
- `fonte`: `PEDIDO` ou `FILA` (na fila, `numero` é o número da fila).
- `pedidoId` opcional, vale mais que `numero`. `tipo` opcional (`NORMAL`, `ESPECIAL`, `BONIFICACAO`).
- `localEntrega`: os mesmos três formatos de 4.2.

Resposta:
```json
{ "encontrado": true, "gravado": true, "jaGravado": false, "fonte": "PEDIDO", "numero": 1234, "pedidoId": "uuid",
  "localEntrega": { "modo": "CADASTRO", "cidade": "Araquari", "resumo": "Rua das Palmeiras, 120, Centro", "faltaEscolher": false } }
```
Número que não é do cliente do telefone: `200 { "encontrado": false }`.

| HTTP | `code` | O que fazer |
|---|---|---|
| 400 | `TELEFONE_OBRIGATORIO`, `NUMERO_INVALIDO`, `FONTE_INVALIDA`, `TIPO_INVALIDO` | Erro de programação ou número errado: confirme o pedido. |
| 400 | os de endereço da tabela 4.2 | Igual a 4.2. |
| 409 | `SEM_OUTRA_LOJA` | Reconheça de novo e pergunte. |
| 409 | `PEDIDO_AMBIGUO` | Vem `candidatos[]`. Pergunte qual e repita com `pedidoId`. |
| 409 | `PEDIDO_KITFESTA` | É Kit Festa: use `/cliente/pedido/endereco-entrega`. |
| 409 | `PEDIDO_EM_CARGA`, `ENTREGA_NAO_PENDENTE` | Passe para a equipe. Não prometa a mudança. |
| 409 | `PEDIDO_CANCELADO`, `PEDIDO_EXCLUIDO`, `PEDIDO_DEVOLVIDO`, `PEDIDO_ENCERRADO` | Explique que o pedido está encerrado; ofereça a equipe. |
| 409 | `RETIRADA` | É retirada na loja, não tem local de entrega. |
| 409 | `CONFLITO` | Repita a chamada uma vez. |
| 409 | `LOCAL_ENTREGA_DESLIGADO` | Passe para a equipe. |
| 500 | `LOCAL_ENTREGA_INDISPONIVEL` | O sistema não leu a configuração agora; nada foi gravado. Repita a mesma chamada: como nada foi gravado, o retry que dá certo devolve `gravado:true` (`jaGravado:true` só se uma chamada anterior já tinha gravado). |

### 4.5 Campo novo no objeto de pedido

`historico-pedidos`, `ultimoPedidoDetalhe`, `pedidosEmAberto[]` e `GET /cliente/pedido/:numero` ganham:
```json
"localEntrega": { "modo": "OUTRA_LOJA", "cidade": "Joinville", "resumo": "Rua dos Ipês, 450, América", "faltaEscolher": false }
```
`null` quando não se aplica. Pedido sem escolha: `modo: null, faltaEscolher: true`.

### 4.6 Kit Festa e endpoint de endereço que já existe

- `POST /kitfesta/pedido` **não muda**. Envie em `enderecoEntrega` o endereço escolhido por extenso, **com a cidade**. Se for igual à loja (rua, número e cidade), o sistema reconhece.
- Para mudar um Kit já criado: `POST /cliente/pedido/endereco-entrega` com `fonte:"KITFESTA"`.
- Nesse endpoint, o campo `visivelParaMotorista` **continua `false`** (o motorista e o mapa seguem no cadastro). Não conte ao cliente que "o motorista já viu".
- Não misture `endereco-entrega` e `local-entrega` no mesmo pedido: escolha um dos dois conforme a regra acima.

## 5. O que mexer no bot

**Primeiro (vale até sem este recurso):** `controllers/webhookController.js` (`receberWebhook`, ~147-181) **Atualização (este item estava desatualizado):** **a partir da versão do bot com o commit `53caff9`** (repo do bot, branches `feat/local-entrega-etapa1` e seguintes — **ainda não na `main` do bot**, então não conte com isso em produção até ser publicada) o bot recebe a localização do WhatsApp e a converte em texto `[localização] … https://maps.google.com/?q=<lat>,<lng>`. Nessa versão não é preciso criar o ramo: use o **link com coordenada** que chegou como `linkLocalizacao` (ou extraia `latitude`/`longitude` dele). Só confira num payload real que o link chega inteiro até a Ana. (Texto antigo: "não tem ramo para `payload.location`; a localização é descartada" — vale só para versões do bot sem o commit `53caff9`.)

| Arquivo | Mudança |
|---|---|
| `services/iaConsultaService.js` | funções dos endpoints 4.3 e 4.4; `criarPedido` hoje descarta o `code` do erro, passe a devolvê-lo |
| `services/caHardtService.js` (`buscarClientePorTelefone`, ~102-125) | repassar `locaisEntrega`; no plano B por SQL, tratar como ausente (recurso desligado) |
| `services/anaPedidosService.js` (`dadosDoCliente` ~72, `montarDossie` ~134) | incluir os locais no dossiê; depois de cadastrar loja, `invalidarDossie(phone)` (cache de 10 min) |
| `database/migrations.js` (`pedidos_rascunho` ~614-653) | colunas para a escolha (modo, endereço, cidade, link) |
| `services/tools/` (3 ferramentas novas) | `definir_local_entrega`, `cadastrar_outra_loja`, `alterar_local_pedido` |
| `services/botService.js` | registrar em `TOOLS`, `TOOL_EXECUTORS` e `TOOLS_SO_FLUXO_REAL` |
| `services/prompts.js` | `TOOLS_CARRINHO`/`TOOLS_PEDIDO_ANA` (~727-743) e o texto das regras da seção 2 em "COMO FECHAR O PEDIDO" (~143-155) e no fluxo de Kit |
| `services/pedidoService.js` | `fechar` (~1075-1270) manda `localEntrega`; a foto/assinatura do carrinho (~312-329) inclui o local, para mudança de local exigir nova confirmação; `montarResumo` e `textoPedidoFechado` mostram o local; o fluxo que substitui pedido já enviado (~969) leva a escolha junto |
| `services/anaPedidosService.js` (fechamento por silêncio, ~925-1060) | regra 13 |
| `controllers/carrinhoController.js` (`fechar`, ~127-165) | a equipe, no painel, também informa o local |
| `MANUAL.md`, `PRD.md`, testes | atualizar |

Notas para o bot (v1.11.0):
- Trate `locaisEntrega` **ausente** como recurso desligado (a API nunca manda `null` nessa chave; se o bot quiser guardar `null` internamente, tudo bem): conversa igual à de hoje.
- Depois de `POST /cliente/local-entrega` com sucesso, chame `invalidarDossie(phone)` (o dossiê guarda 10 min e ainda mostraria "sem outra loja").
- Gere a `idempotencyKey` **uma única vez por rascunho/pedido**, guarde no rascunho e reenvie a **mesma** em todo retry do mesmo fechamento (`LOCAL_ENTREGA_INDISPONIVEL`, timeout, 5xx): assim o retry recebe a escolha já gravada e não duplica o pedido. Nunca gere chave nova dentro do laço de retry.
- `POST /congelados/pedido` devolve o `code` fechado no erro: o `criarPedido` do bot hoje descarta o `code` — passe a devolvê-lo para a Ana tratar `SEM_OUTRA_LOJA` e `LOCAL_ENTREGA_DESLIGADO`.

Cuidado: o campo `local_entrega` que `salvar_etiqueta` já usa é uma **instrução** ("portão dos fundos"), não é este recurso. Não misture.

## 6. Como testar

Só dá para testar depois que o CA-Hardt publicar (ou contra um CA-Hardt local com a fatia pronta). Em produção, use um cliente de teste e peça à equipe para **recusar** os pedidos criados.

```bash
export BASE="https://<endereço-do-ca-hardt>/api/ia-consulta/v1"
export CHAVE="<chave da IA, do ambiente do bot>"

curl -s -X POST "$BASE/congelados/reconhecer-telefone" -H "x-ia-api-key: $CHAVE" \
  -H "Content-Type: application/json" -d '{"telefone":"<telefone de teste>"}'

curl -s -X POST "$BASE/cliente/local-entrega" -H "x-ia-api-key: $CHAVE" -H "Content-Type: application/json" \
  -d '{"telefone":"<telefone de teste>","logradouro":"Rua dos Ipês","numero":"450","bairro":"América","cidade":"Joinville","confirmadoPeloCliente":true}'

curl -s -X POST "$BASE/cliente/pedido/local-entrega" -H "x-ia-api-key: $CHAVE" -H "Content-Type: application/json" \
  -d '{"telefone":"<telefone de teste>","fonte":"FILA","numero":123,"localEntrega":{"modo":"CADASTRO"}}'
```

Roteiro:

1. Chave `locaisEntrega` **ausente** (recurso desligado): a conversa é igual à de hoje.
2. Cliente sem loja: não pergunta nada.
3. Diálogos A, B, C e D da seção 3.
4. Cadastrar a mesma loja duas vezes (`jaGravado`) e outra diferente (`JA_TEM_OUTRA_LOJA`).
5. Retirada com cliente que tem loja: não pergunta.
6. Enviar localização pelo WhatsApp e ver que ela chega à Ana.
7. Fechamento por silêncio sem resposta sobre o local: vai sem `localEntrega`.
8. Telefone diferente tentando mudar o pedido: `encontrado:false`.
9. `cd backend && npm test`.
