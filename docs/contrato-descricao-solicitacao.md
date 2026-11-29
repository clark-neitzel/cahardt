# Contrato: descrição legível das solicitações do agente + aviso de andamento no chat

Dono do contrato: backend. Consumidor: frontend (aba "Autorizações" do Luke, cartão da solicitação dentro do chat, tela
Admin > Agentes > Solicitações). **Tudo aqui é ADITIVO** — nenhum campo antigo foi removido ou renomeado.

## 1. Campos novos na solicitação

Aparecem em:

- `GET /api/agentes/solicitacoes` (cada item de `data`) e `GET /api/agentes/solicitacoes/:id` (item completo);
- `GET /api/agente/v1/solicitacoes` e `/solicitacoes/:id` (o agente também vê);
- resposta 202 do pedido do agente (`resumo`, `descricao`, `motivoPede`);
- cada solicitação dentro de `mensagem.solicitacoes[]` das rotas de mensagens do chat (usuário e agente).

| Campo | Tipo | O que é |
|---|---|---|
| `rotulo` | string | Nome da função em português simples ("Lançar despesas em lote pela conciliação"). **Nunca** tem `/api/` nem verbo HTTP. Já existia no item admin; agora também no cartão do chat. |
| `resumo` | string | Frase curta humana: `"<Rótulo> — <identificação>"`. **Não** traz mais o trecho `[Pede por segurança: ...]` (foi para `motivoPede`). Continua string, continua obrigatório. |
| `motivoPede` | string \| null | Por que o sistema pediu a sua autorização mesmo com a permissão liberada. Frase pronta: `"Esta função sempre pede autorização: lote de despesas."` (função que sempre pede) ou `"Pede autorização por segurança: <motivo>."` (a guarda rebaixou uma permissão liberada). `null` quando o pedido é PEDE comum (a política manda pedir). |
| `descricao` | objeto (abaixo) | Resumo estruturado. **Sempre presente** nas rotas novas (pedido antigo sem descrição recebe uma montada na leitura, com `origem: "antiga"`). |

> `body` (o JSON bruto, já redigido) continua existindo para quem quiser "Ver detalhes técnicos". A tela deve mostrar
> `descricao` em destaque e deixar o JSON recolhido.

### Formato de `descricao`

```json
{
  "versao": 1,
  "titulo": "string — o rótulo da função",
  "resumoCurto": "string — uma linha (a mesma identificação usada no resumo)",
  "linhas": [ { "rotulo": "string", "valor": "string" } ],
  "total": { "rotulo": "string", "valor": "string" } ,
  "itens": [ { "texto": "string" } ],
  "itensRestantes": 0,
  "alerta": "string | null",
  "origem": "especifica | generica | antiga"
}
```

- `linhas`: de 0 a 8 pares rótulo/valor **já formatados em texto** (R$ `1.234,56`, datas `dd/mm/aaaa`). Renderizar como lista "rótulo: valor".
  Nunca interpretar o valor (é texto de exibição).
- `total`: sempre presente como chave; `null` quando não há soma relevante. Quando existe, destacar (negrito, maior).
- `itens`: lista resumida (no máximo 5) — ex.: os 5 primeiros lançamentos do lote. `[]` quando não há.
- `itensRestantes`: quantos itens ficaram de fora ("+12 outros"). `0` quando não sobrou nenhum.
- `alerta`: texto de atenção para destacar em âmbar (ex.: "Já existe uma despesa igual", "Valor muito acima do normal"). `null` se nenhum.
- `origem`: `especifica` = montada por um resolvedor próprio da função (com nomes no lugar de ids); `generica` = rótulo + até 6 campos do corpo humanizados;
  `antiga` = pedido anterior a esta versão, montado na leitura a partir do corpo; `reduzida` = só `{ versao, titulo, origem }` (usuário comum no chat — **sem** `resumoCurto`, `linhas`, `total`, `itens`, `itensRestantes` nem `alerta`; o frontend deve tratar a ausência dessas chaves).
- Campos desconhecidos futuros podem aparecer: ignorar o que não conhece. `versao` só sobe se algo mudar de forma incompatível.
- Nunca contém senha/token/segredo. Texto livre vindo do corpo é cortado em 80 caracteres.

### Exemplo real — lançar despesas em lote (`POST /api/conciliacao-bancaria/despesas-lote`)

```json
{
  "id": "9b1f...-uuid",
  "chave": "POST /api/conciliacao-bancaria/despesas-lote",
  "rotulo": "Lançar despesas em lote pela conciliação",
  "resumo": "Lançar despesas em lote pela conciliação — 17 lançamentos, R$ 6.166,30, Posto Primavera LTDA",
  "motivoPede": "Esta função sempre pede autorização: lote de despesas.",
  "descricao": {
    "versao": 1,
    "titulo": "Lançar despesas em lote pela conciliação",
    "resumoCurto": "17 lançamentos, R$ 6.166,30, Posto Primavera LTDA",
    "linhas": [
      { "rotulo": "Lançamentos do extrato", "valor": "17" },
      { "rotulo": "Conta / banco", "valor": "Sicredi Conta Corrente" },
      { "rotulo": "Fornecedor", "valor": "Posto Primavera LTDA" },
      { "rotulo": "Categoria", "valor": "Combustível" },
      { "rotulo": "Forma de pagamento", "valor": "Pix" },
      { "rotulo": "Menor valor", "valor": "R$ 42,00" },
      { "rotulo": "Maior valor", "valor": "R$ 1.250,00" },
      { "rotulo": "Período", "valor": "03/11/2026 a 24/11/2026" }
    ],
    "total": { "rotulo": "Total", "valor": "R$ 6.166,30" },
    "itens": [
      { "texto": "03/11/2026 · R$ 310,00 · POSTO PRIMAVERA LTDA" },
      { "texto": "05/11/2026 · R$ 98,50 · POSTO PRIMAVERA LTDA" },
      { "texto": "07/11/2026 · R$ 42,00 · POSTO PRIMAVERA LTDA" },
      { "texto": "10/11/2026 · R$ 1.250,00 · POSTO PRIMAVERA LTDA" },
      { "texto": "12/11/2026 · R$ 205,80 · POSTO PRIMAVERA LTDA" }
    ],
    "itensRestantes": 12,
    "alerta": "Cada lançamento vira uma despesa já paga e conciliada. Confira o fornecedor e a categoria: valem para todos.",
    "origem": "especifica"
  }
}
```

### Exemplo real — transferência entre contas (`POST /api/conciliacao-bancaria/:p/transferencia`)

```json
{
  "chave": "POST /api/conciliacao-bancaria/:p/transferencia",
  "rotulo": "Registrar transferência entre contas pela conciliação",
  "resumo": "Registrar transferência entre contas pela conciliação — R$ 3.000,00, Sicredi Conta Corrente para Caixa da Loja",
  "motivoPede": null,
  "descricao": {
    "versao": 1,
    "titulo": "Registrar transferência entre contas pela conciliação",
    "resumoCurto": "R$ 3.000,00, Sicredi Conta Corrente para Caixa da Loja",
    "linhas": [
      { "rotulo": "Valor", "valor": "R$ 3.000,00" },
      { "rotulo": "Sai da conta", "valor": "Sicredi Conta Corrente" },
      { "rotulo": "Entra na conta", "valor": "Caixa da Loja" },
      { "rotulo": "Data", "valor": "27/11/2026" },
      { "rotulo": "Lançamento do extrato", "valor": "27/11/2026 · R$ 3.000,00 · TED ENVIADA" }
    ],
    "total": { "rotulo": "Valor transferido", "valor": "R$ 3.000,00" },
    "itens": [],
    "itensRestantes": 0,
    "alerta": null,
    "origem": "especifica"
  }
}
```

### Exemplo — função sem resolvedor próprio (`origem: "generica"`)

```json
{
  "titulo": "Ajustar estoque",
  "resumoCurto": "produto: Pão de queijo 1kg, quantidade: 12",
  "linhas": [ { "rotulo": "Produto", "valor": "Pão de queijo 1kg" }, { "rotulo": "Quantidade", "valor": "12" } ],
  "total": null, "itens": [], "itensRestantes": 0, "alerta": null, "origem": "generica", "versao": 1
}
```

### Quem recebe o quê (regra de privacidade)

A descrição troca id por nome lendo o banco; por isso ela respeita quem está lendo:

| Quem | O que recebe |
|---|---|
| **Administrador humano** (`/api/agentes/solicitacoes*`, cartão do chat de admin) | Sempre a **completa** (`origem:"especifica"` quando a função tem resolvedor). Se a versão guardada era só genérica, o servidor calcula a completa na hora (cache de 60 s); nada disso é gravado nem vai ao agente. |
| **Agente** (202, `/api/agente/v1/solicitacoes*`, cartão do chat visão agente) | A versão **guardada**: específica só se a matriz está ativa e a célula `ver` do módulo da função está em SIM; senão `origem:"generica"` montada só do corpo que o próprio agente mandou, sem nenhuma leitura no banco. |
| **Usuário comum no chat** (não admin) | Só `id`, `status`, `rotulo`, `motivoPede`, `resumo` (= o rótulo) e `descricao: { versao:1, titulo, origem:"reduzida" }`; `rota: null`. |

- CPF/CNPJ é **mascarado dentro de `descricao`**, em todas as visões: `**.***.333/0001-**` (CNPJ) e `***.456.***-**` (CPF); o nome fica. O documento completo **nunca** é enviado ao usuário comum nem ao agente (fora do que o próprio agente mandou no corpo dele). O **administrador** continua vendo o documento cru nos detalhes técnicos (`body`, `antes`/`agora` e no modal "algo mudou"): são os dados que ele precisa conferir para decidir.
- Rótulos de linha têm no máximo 60 caracteres (os que vêm de chaves do corpo também) e só as primeiras 60 chaves do corpo são lidas.

### `desfecho` — "2xx" não quer dizer "fez tudo"

Rota de lote responde 201 mesmo quando só parte (ou nada) deu certo (caso real: lote de 17 lançou 16). Por isso a solicitação **AUTORIZADA** traz `desfecho` (aditivo; em `GET /api/agentes/solicitacoes*`, `/api/agente/v1/solicitacoes*` e no cartão do chat; `null` fora de AUTORIZADA):

```json
{ "desfecho": { "tipo": "PARCIAL", "feitos": 16, "falhas": 1 } }
```

- `tipo`: `TOTAL` (tudo certo) | `PARCIAL` (algumas falharam ou ficaram de fora) | `NADA` (nenhuma feita). `feitos`/`falhas`: inteiros, presentes quando a resposta da rota permite saber; **só números**, nunca nome ou valor.
- Derivado do resultado guardado, com regra conservadora (listas `falhas`/`erros`/`ignoradas`/`naoFecham`, contadores `criadas`/`baixadas`/`conciliados`/`confirmadas`/`totalBaixadas`…, `resultados[].status`); sem sinal de falha = `TOTAL`. Pedido antigo sem a coluna: calculado na leitura (admin/agente); no cartão do chat fica `null` (trate como TOTAL).
- `restantes` (aditivo, só informativo): em `conciliar-auto` é o que não casou sozinho — resultado **normal** da rotina, **não** é falha e nunca muda o `tipo` (`{ "tipo":"TOTAL", "feitos":3, "restantes":2 }`; 0 conciliados e 0 erros também é `TOTAL`). Só `falhas`/`erros`/`ignoradas` de verdade geram PARCIAL/NADA.
- Casos especiais: itens de lista com `sucesso:false`/`ok:false` (ex.: `pcp/itens/importar-lote`) são falha; `{ count }` (ex.: `PUT /api/clientes/lote`) é contador de feitos (`count:0` sem falhas = `TOTAL` com `feitos:0`); em `contas-pagar/baixar-lote` as `ignoradas` com motivo "já paga"/"sem saldo" são idempotência (não falha) e qualquer outro motivo conta como falha; em `contas-receber/baixa-lote` a rota não diz o motivo das ignoradas, então `totalIgnoradas` conta como não feita (conservador). No cartão do chat, só `tipo`, `feitos` e `falhas` (inteiros) chegam — `restantes` fica só na API.
- Exemplos reais: `despesas-lote` `{ criadas: 0, falhas: [3] }` → `{ "tipo":"NADA","feitos":0,"falhas":3 }`; `baixar-lote` `{ baixadas: 5, ignoradas: [2] }` → `{ "tipo":"PARCIAL","feitos":5,"falhas":2 }`; `{ criadas: 17, falhas: [] }` → `{ "tipo":"TOTAL","feitos":17 }`.
- O frontend **não** deve mostrar "Executado com sucesso" / "Feito ✓" quando `desfecho.tipo` for `PARCIAL` ou `NADA`: mostre "Feito em parte — N de M" / "Nada foi feito" (o resultado completo continua nos detalhes do administrador).
- Aviso do chat (mensagem SISTEMA, `dados.status` continua `AUTORIZADA`, `dados.desfecho` aditivo; a chave de idempotência segue por solicitação+estado):

| `desfecho.tipo` | `texto` |
|---|---|
| `TOTAL` (ou ausente) | `✔️ Feito: <título>.` |
| `PARCIAL` | `⚠️ Feito em parte: <título> — N de M. A administração vai conferir o restante.` (sem o "— N de M" quando a rota não permite saber) |
| `NADA` | `⚠️ Nada foi feito: <título>. A administração vai conferir.` |

## 2. Cartão da solicitação no chat (`mensagem.solicitacoes[]`)

Antes: `{ id, status, resumo, rota | consultaUrl }`. Agora, **além** disso:
`rotulo`, `motivoPede`, `descricao` (mesmos formatos acima).

## 3. Mensagem de andamento do chat (autor `SISTEMA`)

Quando uma solicitação **ligada a uma conversa do chat** (por `X-Origem-*` ou por `solicitacaoIds` da resposta do Luke) muda de estado,
o servidor grava uma mensagem de `autor: "SISTEMA"` **na conversa do usuário que pediu**, para que quem não é o dono (e não vê a
aba Autorizações) saiba o que está acontecendo.

Mensagem nas rotas de mensagens (`/api/chat-luke/...` e `/api/agente/v1/chat/...`):

```json
{
  "id": "uuid",
  "conversaId": "uuid",
  "autor": "SISTEMA",
  "tipo": "STATUS_SOLICITACAO",
  "texto": "✅ Clarkson autorizou: Lançar despesas em lote pela conciliação. O Luke está executando…",
  "dados": {
    "solicitacaoId": "uuid",
    "status": "EXECUTANDO",
    "titulo": "Lançar despesas em lote pela conciliação",
    "porNome": "Clarkson",
    "quando": "2026-11-28T14:03:22.000Z"
  },
  "status": "RESPONDIDO",
  "solicitacoes": [],
  "anexos": [], "qtdAnexos": 0,
  "criadoEm": "...", "atualizadoEm": "..."
}
```

- `tipo` agora aparece **sempre** (já existia como `TEXTO`); novo valor: `STATUS_SOLICITACAO`. `dados` é `null` nas mensagens comuns (campo novo, aditivo).
- `dados.status` ∈ `EXECUTANDO | AUTORIZADA | RECUSADA | ERRO | ERRO_INDETERMINADO | EXPIRADA`. `porNome` só quando houve decisão de uma pessoa
  (some em EXPIRADA e em decisão automática do sistema). `dados.observacao` só em `RECUSADA` com motivo informado (texto digitado por quem recusou). **Não** há `mensagemErro`: o erro da rota não vai ao chat (poderia trazer nome/valor do banco para o usuário comum).
- O `texto` é sempre pronto para exibir (fallback); o frontend pode estilizar pelo `dados.status` mas não precisa.

Textos (o `titulo` é o rótulo da função):

| `dados.status` | `texto` |
|---|---|
| `EXECUTANDO` | `✅ <Nome> autorizou: <título>. O Luke está executando…` |
| `AUTORIZADA` (rota respondeu 2xx) | `✔️ Feito: <título>.` — ou, se `dados.desfecho.tipo` for `PARCIAL`/`NADA`, os textos da seção `desfecho` acima |
| `RECUSADA` | `🚫 <Nome> recusou: <título>.` + ` Motivo: <observação>` quando houver; decisão automática do sistema: `🚫 O pedido foi recusado automaticamente: <título>. Motivo: ...` |
| `ERRO` | `⚠️ Deu erro ao executar: <título>. A administração vai conferir.` |
| `ERRO_INDETERMINADO` | `❓ Resultado incerto: <título>. A administração vai conferir.` |
| `EXPIRADA` | `⌛ O pedido expirou sem decisão: <título>.` |

Regras de comportamento (para o frontend não estranhar):

- No máximo **uma mensagem por solicitação + estado** (idempotente). Uma solicitação típica gera `EXECUTANDO` e depois `AUTORIZADA`/`ERRO`/`ERRO_INDETERMINADO`.
  Se o dono mandar **repetir** uma execução indeterminada, aparece novo `EXECUTANDO` e novo desfecho.
- A mensagem **conta como não lida** para o usuário da conversa e atualiza `conversa.ultimaMensagemEm`; chega pelo polling normal
  (`depoisDe` por `atualizadoEm`).
- **Não** gera evento `chat.mensagem` para o Luke (para o Luke não responder a si mesmo). O agente, ao ler a lista pelo polling, vê essas
  mensagens com `autor: "SISTEMA"` e `tipo: "STATUS_SOLICITACAO"` e deve ignorá-las como pergunta.
- Pedido **sem conversa vinculada** (ex.: agente chamou a API direto, sem `X-Origem-*`) não gera aviso no chat — não há chat a avisar.
- Falha ao gravar o aviso nunca afeta a autorização/execução: no pior caso o aviso é gravado depois pela varredura (a cada 15 s, mesma do webhook), exceto `EXECUTANDO`, que é instantâneo e não é refeito.
