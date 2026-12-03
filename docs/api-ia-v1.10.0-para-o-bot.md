# API de Consulta do CA-Hardt — novidade da v1.10.0 (guia para o time do bot)

Para o repositório do bot da Ana (que não tem acesso a este repositório). Mudança **100% aditiva**: nada
que o bot já consome mudou de nome ou tipo. Base, autenticação (`x-ia-api-key`) e envelope continuam iguais.

## O que fazer no bot

1. Criar a ferramenta (tool) "acrescentar informação ao pedido" chamando `POST /cliente/pedido/observacao`.
2. Usar `telefone` = número autenticado da conversa. Nunca pedir CPF/CNPJ para isso.
3. Pegar `fonte`, `numero` e `id` (como `pedidoId`) do objeto de pedido que a própria API devolveu
   (`pedidosEmAberto[]`, `historico-pedidos`, `GET /cliente/pedido/:numero`). Mandar `pedidoId` sempre que tiver.
4. Gerar um **UUID novo** como `idempotencyKey` para **cada informação nova** (no código, na hora; nunca um
   valor fixo) e repetir o mesmo UUID, com o mesmo texto, só no retry daquela informação. Se o texto mudou, é
   outra informação: outro UUID (senão a API responde `409 CHAVE_REUTILIZADA` e não grava).
5. Só confirmar ao cliente "anotei no pedido" quando a resposta vier `encontrado:true` (com `gravado` ou
   `jaGravado`). Nunca prometer que o motorista já viu. Em `409`, explicar e passar para a equipe.
6. Ler `observacoesAdicionais[]` para saber o que ela mesma já anotou.

## Informações acrescentadas ao pedido (v1.10.0)

`POST /cliente/pedido/observacao` — o cliente avisou algo **depois** de o pedido ter sido lançado ("deixar na portaria", "quem recebe é a Maria"): a Ana acrescenta ao pedido, e a equipe (escritório, motorista, Delivery, carga) vê. PODE ser tool da IA: é ação transacional provocada pelo cliente na conversa. **Não envia mensagem de WhatsApp**, não altera o pedido, e o texto **não sai na nota fiscal, no recibo nem no site do cliente** (por isso não é o campo `observacoes`).

**Quando NÃO usar:** para mudar itens, quantidade, data, preço ou pagamento (isso não muda o pedido — passe para a equipe); para endereço/link de entrega use `POST /cliente/pedido/endereco-entrega`.

**Body (JSON):**

| Campo | Tipo | Regra |
|---|---|---|
| `telefone` | string | **Obrigatório.** Telefone de quem manda a mensagem. CPF/CNPJ no body é **ignorado**. |
| `fonte` | `"PEDIDO"` \| `"FILA"` \| `"KITFESTA"` | **Obrigatório.** `PEDIDO` = pedido real (só entre os pedidos do cliente do telefone). `FILA` = fila do site/da Ana de Congelados (número da fila, o `numeroFila`). `KITFESTA` = número do Kit. Em `FILA`/`KITFESTA` o dono é conferido pelo telefone do pedido, pelo da conta do site ou pelo cliente vinculado à conta (vale para visitante sem cadastro). |
| `numero` | inteiro de 1 a 2147483647 | **Obrigatório quando não há `pedidoId`.** |
| `pedidoId` | string | Opcional e **com preferência sobre `numero`**: é o `id` do objeto de pedido daquela `fonte`. Continua filtrado pelo telefone. |
| `tipo` | `"NORMAL"` \| `"ESPECIAL"` \| `"BONIFICACAO"` | Opcional, só com `fonte:"PEDIDO"` + `numero` (os números de pedido normal, especial e bonificação se repetem entre si). |
| `texto` | string | **Obrigatório.** Até **500** caracteres (depois de enxugar espaços). Acima disso **recusa** (`TEXTO_LONGO`), nunca corta. |
| `idempotencyKey` | string | Opcional (recomendada), até 100. **Um UUID novo para cada informação nova**; no retry, a **mesma** chave com o **mesmo texto** (comparado depois de enxugar espaços) devolve a primeira (`jaGravado:true`). Chave nova com texto que já existe **grava** (o cliente pode voltar atrás: "tarde" → "manhã" → "tarde"). A **mesma chave com texto diferente** no mesmo pedido é recusada (`409 CHAVE_REUTILIZADA`, nada é gravado). **Sem** chave, repetir o mesmo texto no mesmo pedido não duplica (`jaGravado:true`), mesmo que outra informação tenha vindo no meio. |

**Sucesso (200, dentro do envelope `{ meta, dados }`):**

```json
{ "encontrado": true, "gravado": true, "jaGravado": false,
  "fonte": "PEDIDO", "numero": 1234, "pedidoId": "uuid-do-pedido",
  "observacao": { "id": "uuid", "texto": "Entregar pela porta dos fundos.", "origem": "ANA",
                  "autorNome": "Ana (WhatsApp)", "criadoEm": "2026-12-03T14:02:11.000Z" },
  "total": 1 }
```

- `pedidoId` = id do **pedido real** (`null` enquanto está só na fila). `total` = quantas informações **da Ana** o pedido tem.
- O que foi acrescentado na fila **continua no pedido** depois de aprovado (sem duplicar).
- Telefone que não bate, número/`pedidoId` inexistente, de outro cliente ou pedido excluído: `200 { "encontrado": false }` (mesma resposta — não revela existência).
- **Retry depois da entrega** (mesma chave e mesmo texto; sem chave, mesmo texto) devolve `jaGravado:true` (não vira erro).

**Erros** (formato simples `{ "error": "...", "code": "..." }`, sem envelope):

| HTTP | `code` | Quando |
|---|---|---|
| 400 | `TELEFONE_OBRIGATORIO`, `NUMERO_INVALIDO`, `FONTE_INVALIDA`, `TIPO_INVALIDO` | entrada ruim |
| 400 | `TEXTO_OBRIGATORIO`, `TEXTO_LONGO` | texto vazio ou com mais de 500 caracteres |
| 409 | `PEDIDO_AMBIGUO` | mais de um pedido **aberto** do cliente com esse número. Vem `candidatos:[{ pedidoId, tipo, numero, dataPrevista }]` — confirme com o cliente e repita com `pedidoId` |
| 409 | `PEDIDO_ENTREGUE`, `PEDIDO_DEVOLVIDO`, `PEDIDO_CANCELADO` | o pedido não aceita mais informação (a Ana explica e, se preciso, passa para a equipe) |
| 409 | `PEDIDO_ENCERRADO` | pedido da fila/Kit recusado, cancelado ou encerrado sem pedido |
| 409 | `LIMITE_OBSERVACOES` | o pedido já tem 30 informações |
| 409 | `CHAVE_REUTILIZADA` | essa `idempotencyKey` já gravou **outro texto** neste pedido. Nada foi gravado: repita com uma chave nova |
| 401 / 429 / 503 | (sem `code`) | chave inválida / limite 60 por minuto / chave não configurada |

**Leitura:** o objeto único de pedido ganhou `observacoesAdicionais[]` nas duas fontes — **só o que a própria Ana gravou**. Em `GET /cliente/pedido/:numero?fonte=FILA` de pedido já convertido vêm as da fila e as do pedido gerado. `observacoes` e `observacaoInterna` continuam como antes.

## Exemplo

`idempotencyKey` é um **UUID novo por informação** — gere na hora (aqui com `uuidgen`; no bot, `randomUUID()`).
**Nunca** copie um valor fixo para o código: da segunda informação em diante a API recusaria (`CHAVE_REUTILIZADA`).

```bash
CHAVE=$(uuidgen)   # uma por informação; no retry desta mesma informação, reenvie a mesma $CHAVE
curl -H "x-ia-api-key: SUACHAVE" -X POST -H "Content-Type: application/json" \
  -d '{"telefone":"5547999998888","fonte":"PEDIDO","numero":1234,"texto":"Entregar pela porta dos fundos.","idempotencyKey":"'"$CHAVE"'"}' \
  https://cahardt-github.xrqvlq.easypanel.host/api/ia-consulta/v1/cliente/pedido/observacao
```
