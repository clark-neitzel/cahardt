# Plano executável — Fatia 7: API da Ana (v1.11.0) — Local de entrega

Porte: **média-grande** (tratar como **grande**: contrato congelado de `/api/ia-consulta/v1` + pedido da fila + dado de cliente). Só backend e docs; **sem frontend, sem mudança de schema Prisma, sem WhatsApp enviado** (nenhuma dessas rotas manda mensagem).
Base: worktree `feat/local-entrega-telas`, HEAD `8e22e49a` (fatias 1 a 6 publicadas, flags desligadas). Plano-mãe: `docs/plano-entrega2-local-de-entrega.md` (seção "Fatia 7" e regra 10). Contrato para o bot: `docs/ana-local-de-entrega-instrucoes.md` (este plano **corrige** esse arquivo em alguns pontos, ver 7.4). Padrão do plano anterior: `docs/plano-fatia6-local-de-entrega.md`.
Versão atual confirmada em `backend/config/iaConsultaVersao.js:123`: `VERSAO_API = '1.10.0'`. Nova: **1.11.0**.

---

## 1. Entendimento

A Ana passa a (a) **saber** os locais de entrega do cliente (`locaisEntrega` no reconhecimento), (b) **fechar o pedido escolhendo o local** (outra loja / cadastro / outro endereço com cidade) com as mesmas regras e códigos de erro do app, (c) **cadastrar** a outra loja quando o cliente não tem nenhuma (nunca troca a que existe), (d) **mudar o local de um pedido** já enviado (fila ou pedido real, enquanto não está em carga), (e) **ver** o local nos objetos de pedido.

Exigências do dono que moldam tudo:
- **Bot atual, sem mudança, continua fechando pedido.** Nenhum campo novo é obrigatório; nenhuma validação nova pode recusar um `POST /congelados/pedido` sem `localEntrega`.
- **Flag desligada = resposta de TODO endpoint `/v1` idêntica à de hoje** (o `dados`; só `meta.versaoApi` muda para 1.11.0). Decisão: **campo novo AUSENTE (não `null`) com o recurso desligado**; ele só aparece com o recurso ligado. Justificativa: é contrato com sistema externo; chave nova é segura pela regra ("só acrescentar"), mas o dono pediu byte a byte e a Ana já trata "ausente ou `null`" como "se comporte como hoje" (instruções, topo). Isso **muda** a instrução 4.1 (que dizia `null` desligado) — corrigir o arquivo.
- Segurança: nada de endereço/loja sai sem identificação **por telefone** (regra 6 de `docs/regras/api-ia.md`). `documento` no corpo é ignorado em todas as rotas novas.

Interpretações adotadas (o dono pode mudar; nenhuma é irreversível):
1. "Recurso ligado" para a API = `exibir`+`operacao`+`mapa` juntas (`configLigada`, `backend/utils/enderecoEntrega.js:229`). Cadastrar loja pela Ana exige, além disso, `editor` ligado (é a flag que o dono usa para dizer "pode cadastrar loja").
2. Com a flag desligada, enviar `localEntrega` no pedido = **409 `LOCAL_ENTREGA_DESLIGADO`, nada criado** (como já escrito nas instruções). Alternativa "ignorar em silêncio" foi descartada: o bot não saberia que a escolha do cliente se perdeu.
3. `visivelParaMotorista` do `/cliente/pedido/endereco-entrega` **continua `false`** (hoje fixo em `iaEnderecoPedidoService.js:92`). As instruções diziam "pode passar a `true`"; não vale o risco de mudar o VALOR de campo existente, e a Ana já é instruída a nunca dizer "o motorista já recebeu". Corrigir 4.6 das instruções.
4. Kit Festa **fica fora** de `POST /cliente/pedido/local-entrega` (409 `PEDIDO_KITFESTA` → usar `endereco-entrega`). O Kit tem fluxo próprio (texto livre, reconhecido pelo resolvedor).
5. Ana escolhendo o local num pedido que já tem endereço/link digitado: **permitido** (a Ana age por ato explícito do cliente), com `AuditLog` antes/depois (já é o que `gravarDoPedido` faz quando `podeApagarEndereco: true`). Só vale fora de carga.

---

## 2. Mapa do código real (conferido lendo os arquivos)

| Peça | Onde | O que faz hoje | Papel na fatia |
|---|---|---|---|
| Rotas | `backend/routes/iaConsultaRoutes.js:18-19, 53-56, 71-82` | `v1.use(verificarChaveIA, envelopeVersao)`; `/congelados/pedido` → `congeladosCtrl.criarPedidoIA`; `/cliente/pedido/endereco-entrega`, `/observacao` | acrescentar 2 rotas `/cliente/local-entrega` e `/cliente/pedido/local-entrega` |
| Envelope | `backend/middlewares/iaConsultaMiddleware.js:46-57` | sucesso vira `{meta:{versaoApi, avisos, geradoEm}, dados}`; **erro (status ≥400) sai sem envelope** | erros novos seguem `{error, code}` |
| Versão/avisos | `backend/config/iaConsultaVersao.js:123-125` | `VERSAO_API`, `AVISOS[]` | 1.11.0 + 1 aviso informativo |
| Reconhecer geral | `backend/services/iaClienteService.js:135-193` (`reconhecerPorTelefone`) | monta o objeto; `endereco: enderecoParaIA(cliente)` já expõe o **cadastro** ao dono do telefone | + `locaisEntrega` |
| Telefone→cliente | `iaClienteService.js:89-107` (`_clientePorTelefone`, exportado como `clientePorTelefone` em :127); cópia própria em `congeladosService.js:684-705` | `findMany` de todos os clientes com telefone + `.find` (primeiro que bater) | base de TODA identificação; ver 3.3 (telefone em vários cadastros) |
| Reconhecer congelados | `congeladosService.js:711-` (`catalogoPorTelefone`), retorno `{reconhecido:true, cliente, condicaoPadrao, ...}` | | + `locaisEntrega` |
| Criar pedido IA | `congeladosService.js:1090-1123` (`criarPedidoIA`) → `criarPedidoSite` (:893-1081) → `_respostaPedidoIA` (:1127-) | atalho de idempotência (`idempotencyKey`) devolve `_respostaPedidoIA`; cliente reconhecido → `criarPedidoSite`; visitante exige nome+CPF; o `create` tem `omit:{localEntrega:true}` (:1072) | gravar `localEntrega` (Json) na fila, devolver na resposta |
| Coluna da fila | `prisma/schema.prisma:4090-4091` `CongeladosPedido.localEntrega Json? @map("local_entrega")` | já existe (fatia 1) | **formato guardado = o que `gravarDaFila` já lê** (3.1) |
| Aprovação | `congeladosService.js:1640-1652` → `localEntregaService.gravarDaFila` (`localEntregaService.js:1277-1299`) | lê `fila.localEntrega.modo/.endereco`; `LOJA` sem loja vira `CADASTRO`; sem escolha em cliente com loja = "falta escolher" | **não muda**: a escolha da Ana entra por aqui |
| Resolvedor | `backend/utils/enderecoEntrega.js:294-351` (`resolverLocalEntrega`), `faltaEscolherLocal` (:247), `pedidoAnteriorALoja` (:238) | função pura; recebe `pedido`+`config` | fonte única para `modo/cidade/resumo/faltaEscolher` das respostas |
| Gravadores | `localEntregaService.js:380-` (`gravarDoCliente`, substitui a loja), `622-` (`gravarDoPedido`, valida modo, `SEM_LOJA`, `exigirPedidoEditavel` **sem** olhar carga), `570-` (`prepararGravacaoPedido`, exportado: valida AVULSO → `ENDERECO_VAZIO`/`CIDADE_OBRIGATORIA`/`MODO_INVALIDO`) | `gravarDoCliente` e `gravarDoPedido` já passam por `comMarcaDeRotas` (marca rota salva) | reuso |
| Config | `localEntregaService.js:78-105` `lerConfigInterna` (cache 30s; **interna** tem `ligadoEm`), `recursoLigado` (:141), `FLAGS` | `lerConfig` (pública) esconde `ligadoEm` com ligação parcial | usar a **interna** (o corte do "falta escolher" depende de `ligadoEm`) |
| Objeto de pedido | `backend/services/iaPedidoService.js:128-231` (`pedidoParaIA`), `:243-253` (`serializarLote`); usados por `ultimoPedidoDetalhe`, `pedidosEmAberto`, `listarPedidosDoCliente`, `pedidoPorNumero` | `PEDIDO_SELECT` usa `select` (não traz relação `localEntrega`); `FILA_INCLUDE` usa `include` (traz o Json `localEntrega` como escalar) | + chave `localEntrega` só com recurso ligado |
| Padrão a copiar | `iaEnderecoPedidoService.js` (identificação por telefone, `PEDIDO_EM_CARGA`, mascarar telefone) e `iaObservacaoPedidoService.js:43-73` (`PEDIDO_AMBIGUO` + `candidatos[]`, `alvoFila`) | | base dos 2 endpoints novos |
| Handlers de erro | `controllers/iaClienteController.js:55-91` (padrão `e.status`/`e.codigo`/`candidatos`) — **`congeladosController.erro()` (:12-28) devolve sempre 400 e lê `e.code`, não `e.codigo`** | | `criarPedidoIA` precisa de handler próprio (3.4) |
| Testes | `backend/tests/iaConsulta.test.js` (monta o router com mock; `CACHE_FRAGMENTOS` lista os services — **incluir o novo**), `tests/iaEnderecoPedido.test.js` (padrão de stub), `tests/localEntregaFatia5.test.js` + `tests/helpers/gerarGoldenFatia5.js` + `localEntregaFatia5.golden.json` (padrão **golden** do HEAD) | | modelo dos testes novos |

Onde há `omit` de `localEntrega` hoje (`congeladosService.js:1072, 1207, 1328, 1462, 1473, 1660`): **todos continuam** (são respostas do site público/admin que devolvem o objeto Prisma cru; com o campo preservado o JSON do site mudaria). A API da Ana **não precisa** tirar nenhum `omit`: lê o Json de `reg.localEntrega` nos pontos onde já usa `include`/`findUnique` sem `omit` (`FILA_INCLUDE`, `_respostaPedidoIA`). Só o `create` de `criarPedidoSite` passa a **gravar** o campo (`data`), sem mexer no `omit` do retorno.

---

## 3. Decisões de desenho (para o dev não decidir)

### 3.1 Formato guardado na fila e vocabulário da API

Guardado em `CongeladosPedido.localEntrega` (Json) exatamente o que `gravarDaFila` lê (`escolha.modo`, `escolha.endereco`):
```
{ "modo": "LOJA" }
{ "modo": "CADASTRO" }
{ "modo": "AVULSO", "endereco": { "texto": "Rua XV, 80, Centro", "cidade": "Joinville", "linkLocalizacao": "https://…" | null } }
```
Montado **a partir da saída de `prepararGravacaoPedido`** (`dados.enderecoTexto`, `dados.cidade` já normalizada por `normalizarCidade`, `dados.linkLocalizacao`), nunca do corpo cru. Chaves sempre na mesma ordem (a comparação "mesma escolha = `jaGravado`" usa `JSON.stringify`).

Tradução API ↔ interno (só no novo serviço, nunca espalhar):
`OUTRA_LOJA`↔`LOJA` · `CADASTRO`↔`CADASTRO` · `OUTRO_ENDERECO`↔`AVULSO` · `SEM_OUTRA_LOJA`←`SEM_LOJA` (código de erro). Entrada aceita `modo` sem diferenciar caixa/espaços.

### 3.2 Objeto `LocalEntregaIA` (resposta; ver 4)
`{ modo: 'OUTRA_LOJA'|'CADASTRO'|'OUTRO_ENDERECO'|null, cidade: string|null, resumo: string|null, faltaEscolher: boolean }`.
- Calculado **sempre pelo resolvedor** (`resolverLocalEntrega`) alimentado por `{cliente, clienteLocal: loja ativa, pedidoLocal, pedido:{createdAt,statusEntrega,cancelado,statusEnvio}, config interna}` — a mesma regra das telas, para a Ana nunca dizer uma coisa e a tela outra.
- `modo` vem da **escolha guardada** (LOJA→OUTRA_LOJA, AVULSO→OUTRO_ENDERECO, CADASTRO→CADASTRO), **exceto** `LOJA` com loja removida, que o resolvedor já trata como cadastro (reportar `CADASTRO`).
- `resumo` curto = `"<logradouro>, <número>, <bairro>"` (sem complemento/CEP/UF, igual aos exemplos); para `OUTRO_ENDERECO`, o texto digitado como veio; `cidade` à parte. `null` nos campos vazios (nunca a string `"undefined"` — regra do CLAUDE.md).
- Sem escolha guardada e `faltaEscolher` → `{modo:null, cidade:null, resumo:null, faltaEscolher:true}`.
- Sem escolha e sem "falta" (cliente sem loja, retirada, pedido anterior à loja, Kit Festa, pedido entregue antigo) → **`null`** (o objeto inteiro). Retirada: `null`.
- Fila que não está mais aberta (`CONVERTIDO`/`RECUSADO`/`CANCELADO`): `null` (o pedido real carrega a escolha).

### 3.3 Identificação e "telefone em vários cadastros"
- Tudo parte de `clientePorTelefone`. Nada novo aceita CPF/CNPJ.
- `_clientePorTelefone` hoje devolve o **primeiro** match. Extrair `clientesPorTelefone` (lista) com a **mesma** consulta e `_clientePorTelefone = lista[0] || null` (comportamento idêntico); exportar. `podeCadastrarOutraLoja=false` e `POST /cliente/local-entrega` → 409 `TELEFONE_EM_VARIOS_CADASTROS` quando `lista.length > 1`. A varredura extra só roda quando o cliente **não tem loja** e o recurso está ligado (caminho quente do bot: com a flag desligada, zero consulta nova).
- Rotas novas por número: `{encontrado:false}` idêntico para "não existe", "é de outro cliente" e "telefone não bate" (sem vazar existência). Consulta sempre presa a `clienteId = cliente.UUID` (inclusive a lista `candidatos[]` do `PEDIDO_AMBIGUO`).
- Nenhuma resposta nova devolve endereço de **outro** cliente. `JA_TEM_OUTRA_LOJA` e demais 409 **não** ecoam o endereço da loja (a Ana já o tem pelo reconhecimento).
- Log: prefixo `[IaLocalEntrega]`, telefone mascarado (`***1234`, como `mascarar` em `iaEnderecoPedidoService.js:28`), **nunca** endereço/link no `console`.

### 3.4 Status HTTP
- `POST /congelados/pedido`: novo handler **só neste controller** (`congeladosController.criarPedidoIA`): erro com `e.erroLocalEntrega === true` responde `res.status(e.status).json({error, code})`; qualquer outro erro continua em `erro()` (400, como hoje). **Não alterar `erro()` globalmente** (é usado por 34 handlers do site e do admin; quem tiver um `.status` de outra origem mudaria de código).
- Os 2 endpoints novos seguem o padrão de `iaClienteController.gravarEnderecoPedido`/`acrescentarObservacaoPedido`: `e.status` + `e.codigo` → `{error, code}` (+ `candidatos` no ambíguo); sem `e.status` = 500 genérico em português, sem vazar a mensagem interna.

### 3.5 Nunca derrubar o que funciona hoje
- Todo cálculo de `locaisEntrega`/`localEntrega` **de resposta** roda em `try/catch` próprio (padrão `cadastroACorrigirParaIA`, `iaClienteService.js:81-86`): falhou → log `[IaLocalEntrega]` e a chave **não vai** (resposta de hoje). Em especial `_respostaPedidoIA` depois que o pedido já foi criado: se lançasse, o bot veria falha, repetiria a chave e cairia no mesmo erro — venda "perdida" para o bot.
- Config lida **sem estrito** nas respostas de leitura (falha de leitura = desligado = resposta de hoje). Nas escritas (`localEntrega` no pedido, cadastrar loja, mudar local) a leitura é estrita: falha propaga como 500 e o bot repete com a mesma chave.

### 3.6 Corrida aprovar × mudar a escolha na fila
`updateMany` no Json com `where: { id, status: { in: ['AGUARDANDO','PENDENTE_CADASTRO'] } }`. Se `count === 0`, relê: `CONVERTIDO` com `pedidoId` → aplica a escolha no **pedido real** (`gravarDoPedido`, idempotente); `RECUSADO`/`CANCELADO` → 409 `PEDIDO_ENCERRADO`. Janela residual aceita: aprovação já leu a fila e ainda não marcou `CONVERTIDO` quando a Ana grava → o pedido nasce com a escolha antiga/"falta escolher" (lado seguro; aparece em vermelho para a equipe). Registrar no manual de riscos.

---

## 4. Contrato exato (o que o bot vê)

Base `/api/ia-consulta/v1`, header `x-ia-api-key`. Sucesso em `{meta, dados}`; erro em `{error, code}` sem envelope. Comuns: 401, 429 (60/min), 503 (chave ausente).

### 4.1 `locaisEntrega` (campo NOVO) — `POST /cliente/reconhecer-telefone` e `POST /congelados/reconhecer-telefone`
Só quando `reconhecido:true` **e** recurso ligado. Desligado/erro: **chave ausente**.
```json
"locaisEntrega": {
  "perguntar": true,
  "cadastro":  { "cidade": "Araquari", "resumo": "Rua das Palmeiras, 120, Centro" },
  "outraLoja": { "cidade": "Joinville", "resumo": "Rua dos Ipês, 450, América", "referencia": "ao lado do posto", "temPontoNoMapa": true },
  "podeCadastrarOutraLoja": false
}
```
- `perguntar` = cliente tem loja ativa (`lojaAtiva`). `outraLoja: null` quando não tem.
- `podeCadastrarOutraLoja` = `editor` ligado **e** sem loja ativa **e** telefone em um só cadastro.
- `cadastro.cidade`/`resumo` podem ser `null` (cadastro sem endereço).

### 4.2 `POST /congelados/pedido` — campo de entrada `localEntrega` (opcional) e de saída
Entrada (3 formatos; `null`/ausente = sem escolha = comportamento de hoje):
```json
{ "modo": "OUTRA_LOJA" }
{ "modo": "CADASTRO" }
{ "modo": "OUTRO_ENDERECO", "endereco": "Rua XV, 80, Centro", "cidade": "Joinville", "linkLocalizacao": "https://www.google.com/maps?q=-26.30,-48.84" }
```
Saída: resposta de hoje + `localEntrega` (`LocalEntregaIA`, só com recurso ligado; também no caminho idempotente, lendo o que ficou gravado — a escolha nova do retry é **ignorada**).
Ordem no `criarPedidoIA`: (1) atalho de idempotência (como hoje) → (2) `modo:'retirada'` ignora a escolha sem validar → (3) recurso desligado + escolha enviada → 409 → (4) validar escolha → (5) conferir loja (`OUTRA_LOJA`) → (6) criar. Nada é criado se (3)-(5) falham.

| HTTP | `code` | Quando |
|---|---|---|
| 400 | `MODO_INVALIDO` | `modo` ausente/desconhecido, ou `localEntrega` não é objeto |
| 400 | `ENDERECO_VAZIO` | `OUTRO_ENDERECO` sem `endereco` |
| 400 | `ENDERECO_LONGO` | texto > 500 |
| 400 | `ENDERECO_INVALIDO` | **novo**: texto não-string, caractere nulo, cidade > 100 ou com caractere inválido (hoje o erro nasce sem `codigo` em `validarEndereco`; o serviço novo põe `ENDERECO_INVALIDO`) |
| 400 | `CIDADE_OBRIGATORIA` | `OUTRO_ENDERECO` sem `cidade` |
| 400 | `LINK_INVALIDO` | `linkLocalizacao` fora do padrão (`validarLinkLocalizacao`) |
| 409 | `SEM_OUTRA_LOJA` | `OUTRA_LOJA` sem loja ativa (inclui visitante) |
| 409 | `LOCAL_ENTREGA_DESLIGADO` | escolha enviada com o recurso desligado |

Visitante (telefone novo): aceita `OUTRO_ENDERECO` e `CADASTRO`; `OUTRA_LOJA` → `SEM_OUTRA_LOJA`. Os erros de hoje (`PROMOCAO_INVALIDA`, `VISITANTE_SEM_CPF`...) **não mudam** (continuam 400 pelo `erro()`).

### 4.3 `POST /cliente/local-entrega` (NOVO) — cadastrar a outra loja
Body: `{ telefone, logradouro, numero?, bairro?, cidade, estado?, cep?, complemento?, referencia?, latitude?, longitude?, linkLocalizacao?, confirmadoPeloCliente }`.
Resposta: `{ encontrado, gravado, jaGravado, outraLoja:{cidade,resumo,referencia,temPontoNoMapa} }`. Telefone desconhecido: `200 {encontrado:false}` (sem checar o resto do corpo antes — a ordem abaixo).
Ordem das checagens: telefone → `CONFIRMACAO_OBRIGATORIA` → recurso+`editor` ligados (409) → identifica → `TELEFONE_EM_VARIOS_CADASTROS` → validação do endereço → `ENDERECO_IGUAL_CADASTRO` → grava.
- **Só cria; nunca substitui.** Implementação por parâmetro novo `somenteSeNaoTem: true` em `gravarDoCliente`/`gravarDoClienteSemMarca`: dentro do laço, loja ativa existente → compara com `prepararGravacaoCliente(existente, novo).campos.length === 0` (mesma loja = `jaGravado`, `gravado:false`) senão 409 `JA_TEM_OUTRA_LOJA`; criação por `create` (PK); `P2002` → relê e reavalia (outro request criou antes **não** pode ser sobrescrito); reativar loja desativada por `updateMany` com `ativo:false` no `where`. Origem do log `'ANA'`, autor `{id:null, nome:'Ana (WhatsApp)'}`. Mantém `comMarcaDeRotas`.
- `latitude`+`longitude` juntos → `pontoGps "lat,lng"` (`pontoValido` + `dentroDoBrasil`); só um dos dois, ou fora do Brasil → `PONTO_INVALIDO`. `linkLocalizacao` **só serve para extrair coordenada** (`coordenadaDoLink`, exportada) quando não vieram lat/lng; a tabela `clientes_local_entrega` não tem coluna de link (e **não se cria coluna**). Link curto sem coordenada: gravado sem ponto; `temPontoNoMapa:false`. Link inválido → `LINK_INVALIDO`.
- `ENDERECO_IGUAL_CADASTRO`: `divergeDoCadastro(texto da loja, cliente) === false` **e** mesma cidade (`normalizarCidade` nos dois lados).

| HTTP | `code` |
|---|---|
| 400 | `TELEFONE_OBRIGATORIO`, `CONFIRMACAO_OBRIGATORIA`, `ENDERECO_INCOMPLETO` (rua+cidade; vem de `prepararGravacaoCliente`), `ENDERECO_INVALIDO` (CEP/UF/tamanho inválidos — hoje sem `codigo`), `PONTO_INVALIDO`, `LINK_INVALIDO` |
| 409 | `JA_TEM_OUTRA_LOJA`, `ENDERECO_IGUAL_CADASTRO`, `TELEFONE_EM_VARIOS_CADASTROS`, `LOCAL_ENTREGA_DESLIGADO`, `CONFLITO` (laço de 5 tentativas esgotado) |

### 4.4 `POST /cliente/pedido/local-entrega` (NOVO) — mudar o local de um pedido
Body: `{ telefone, fonte:'PEDIDO'|'FILA', numero?, pedidoId?, tipo?, localEntrega:{...3 formatos...} }`. `pedidoId` vale mais que `numero`; `tipo` (`NORMAL|ESPECIAL|BONIFICACAO`) só afina a busca por `numero`.
Resposta: `{ encontrado, gravado, jaGravado, fonte, numero, pedidoId, localEntrega:LocalEntregaIA }`.
- **PEDIDO** (`Pedido.numero` não é único): candidatos presos ao cliente do telefone (`take 20`, como `alvoPedido`); mais de um **aberto** sem `pedidoId` → 409 `PEDIDO_AMBIGUO` + `candidatos:[{pedidoId,tipo,numero,dataPrevista}]`. Pedido de Kit Festa (`kitFestaPedido` presente) → 409 `PEDIDO_KITFESTA`. `embarqueId` → 409 `PEDIDO_EM_CARGA`. Delivery em `ENTREGUE` com `statusEntrega` pendente → 409 `ENTREGA_NAO_PENDENTE`. Pedido que veio de fila `modo:'retirada'` (`congeladosPedido.modo`) → 409 `RETIRADA`. Gravação por `localEntregaService.gravarDoPedido({ origem:'ANA', podeApagarEndereco:true, autor:{id:null,nome:'Ana (WhatsApp)'} })` (já devolve `PEDIDO_CANCELADO/EXCLUIDO/DEVOLVIDO`, `ENTREGA_NAO_PENDENTE`, `SEM_LOJA`→`SEM_OUTRA_LOJA`, `CONFLITO`; repetir a mesma escolha = `gravado:false`).
- **FILA** (`numero` = número da fila, único): dono por telefone (copiar `alvoFila` de `iaObservacaoPedidoService.js:78-95`). Aberta → `updateMany` do Json (3.6). `CONVERTIDO` → aplica no pedido real (resposta com `fonte:'FILA'` e o `pedidoId` real). `RECUSADO/CANCELADO` → `PEDIDO_ENCERRADO`. `modo:'retirada'` → `RETIRADA`.
- Desligado → 409 `LOCAL_ENTREGA_DESLIGADO` (checado logo após a entrada, antes de identificar).

| HTTP | `code` |
|---|---|
| 400 | `TELEFONE_OBRIGATORIO`, `NUMERO_INVALIDO`, `FONTE_INVALIDA`, `TIPO_INVALIDO`, + os de endereço de 4.2 |
| 409 | `SEM_OUTRA_LOJA`, `PEDIDO_AMBIGUO`, `PEDIDO_KITFESTA` (novo), `PEDIDO_EM_CARGA`, `ENTREGA_NAO_PENDENTE`, `PEDIDO_CANCELADO`, `PEDIDO_EXCLUIDO`, `PEDIDO_DEVOLVIDO`, `PEDIDO_ENCERRADO`, `RETIRADA`, `CONFLITO`, `LOCAL_ENTREGA_DESLIGADO` |

### 4.5 `localEntrega` no objeto de pedido (campo NOVO)
`GET /cliente/pedido/:numero`, `POST /cliente/historico-pedidos`, `ultimoPedidoDetalhe` e `pedidosEmAberto[]` (dos dois reconhecimentos). Chave só com recurso ligado; valor `LocalEntregaIA | null` (3.2). Todos passam por `pedidoParaIA` — **um ponto só**, via `ctx.locais` carregado em `serializarLote` (1 consulta em `pedidos_local_entrega` + 1 em `clientes_local_entrega` + config em cache; sem N+1; recurso desligado = nenhuma dessas consultas).

### 4.6 Sem mudança
`POST /kitfesta/pedido`, `/cliente/pedido/endereco-entrega` (inclusive `visivelParaMotorista:false`), `/cliente/pedido/observacao`, `/catalogo/*`, `/cliente/buscar|ficha|situacao|adicionar-whatsapp|criar-lead|produtos-comprados`, `GET /status`.

---

## 5. Plano de execução (1 dev-backend, nesta ordem)

**Passo 0 — golden do HEAD, ANTES de qualquer edição.** Criar `backend/tests/helpers/gerarGoldenFatia7.js` + `localEntregaFatia7.golden.json` (copiar o método de `gerarGoldenFatia5.js`; prisma simulado em memória, data congelada, nada do relógio). Capturar com o código atual o `dados` (texto JSON exato) de: `reconhecerPorTelefone`, `catalogoPorTelefone`, `historicoPedidos`, `pedidoPorNumero` (fila e pedido real), `criarPedidoIA` (novo e idempotente → `_respostaPedidoIA`), para um cliente **sem** loja e um **com** loja ativa + pedidos com linha em `pedidos_local_entrega` (LOJA/AVULSO) e fila com `localEntrega` Json preenchido. Sem isso o "idêntico com a flag desligada" fica sem prova.

1. **`backend/services/localEntregaService.js`** — `gravarDoClienteSemMarca` ganha `somenteSeNaoTem` (4.3); exportar o que faltar. Nada muda para quem não passa o parâmetro (teste: as chamadas atuais continuam byte a byte).
2. **`backend/services/iaLocalEntregaSerializer.js` (novo, sem importar `iaClienteService`/`congeladosService`** — `iaPedidoService` o importa e já é importado por eles; ciclo derrubaria o boot): tradução de vocabulário, `resumoCurto`, `validarEscolhaParaFila(localEntrega, {visitante})` (usa `prepararGravacaoPedido`; marca erros com `erroLocalEntrega`, `status`, `code`; mapeia `SEM_LOJA`→`SEM_OUTRA_LOJA`), `carregarContexto(cliente)` (`{ligado, editor, config interna, loja}`; leitura não estrita), `localParaIA({ctx, pedidoLocal|fila, pedido, kit})`, `blocoLocaisEntrega(ctx, cliente, {ambiguo})`. Todos os cálculos **puros** recebem dados prontos (testáveis sem banco).
3. **`iaPedidoService.js`** — `serializarLote` carrega `ctx.locais` (Map `fonte:id` → `LocalEntregaIA|null`) só se `ligado`; `pedidoParaIA` acrescenta a chave **só se `ctx.locais`**. Para a FILA, usar o Json `reg.localEntrega` + `createdAt`; para PEDIDO, a linha de `pedidos_local_entrega` carregada em lote (por `pedidoId`). Pedido com `canalOrigem === 'KIT_FESTA'` → `null`. Aceitar `ctx.contextoLocal` pronto (o reconhecimento já o carregou) para não repetir consultas nas duas chamadas (`ultimoPedidoDetalhe`+`pedidosEmAberto`).
4. **`iaClienteService.js`** — extrair `clientesPorTelefone` (mesma consulta; `_clientePorTelefone` = `[0]`); `reconhecerPorTelefone` acrescenta `locaisEntrega` (try/catch próprio; só se ligado; carrega o contexto 1 vez e o passa a `ctxPedido`).
5. **`congeladosService.js`** — `catalogoPorTelefone` idem; `criarPedidoIA` aplica a ordem de 4.2 e passa `localEntregaFila` em `opcoesIA`; `criarPedidoSite` grava `localEntrega: <json>` no `data` do `create` **somente** quando recebe a opção (o site público nunca recebe; `omit` do retorno intacto); `_respostaPedidoIA` acrescenta `localEntrega` (try/catch; só se ligado; lê `cp.localEntrega`).
6. **`controllers/congeladosController.js`** — handler próprio em `criarPedidoIA` (3.4). **`controllers/iaClienteController.js`** — `cadastrarOutraLoja`, `alterarLocalPedido` (padrão de `acrescentarObservacaoPedido`). **`routes/iaConsultaRoutes.js`** — 2 rotas, com comentário "PODE ser tool da IA: ação transacional provocada pelo cliente; identifica por telefone".
7. **`backend/services/iaLocalEntregaService.js` (novo)** — `cadastrarOutraLoja(body)` e `alterarLocalPedido(body)` (importa `iaClienteService`; pode importar o serializador). Cópia enxuta de `alvoPedido`/`alvoFila`; sem `$transaction` (updates atômicos por `updateMany`; log/`AuditLog` fora, em try/catch — padrão do projeto).
8. **`config/iaConsultaVersao.js`** — `VERSAO_API = '1.11.0'`; bloco de histórico no cabeçalho; **1 aviso informativo** em `AVISOS` (não é quebra): "a partir da 1.11.0 `locaisEntrega` (reconhecimentos) e `localEntrega` (pedidos) passam a existir **quando a equipe ligar o recurso**, sem mudança de versão; nenhum campo removido/renomeado; sem o recurso ligado nada muda". Motivo do aviso: os campos aparecem num interruptor operacional, não num deploy, e o bot precisa saber que isso pode acontecer. (Remoção/renomeação: nenhuma → sem prazo.)
9. **`routes/adminExec.js:106`** — `deployMarker: 'local-entrega-fatia7-2026-12-XX'`.
10. **Docs no mesmo commit** (regra 5): `backend/docs/ia-consulta-api.md` (tabela de endpoints ~linha 74, seção nova "Local de entrega (v1.11.0)" no padrão da seção v1.9.0 :911, curls em "Exemplos de teste manual" ~:745, "Histórico de versões" :765); **`docs/ana-local-de-entrega-instrucoes.md`** (7.4); `docs/plano-entrega2-local-de-entrega.md` §9 (nota "Fatia 7 feita").
11. **Testes** (7) e `npm test` verde. Incluir `services/iaLocalEntregaService.js` e `services/iaLocalEntregaSerializer.js` em `CACHE_FRAGMENTOS` de `tests/iaConsulta.test.js`.
12. Entregar ao QA e ao revisor **sem commitar**.

Sem frontend. Manual/Clippy: **nada** nesta fatia (API, sem tela); o texto sobre "pedido da Ana chega com o local / em 'Falta escolher'" entra no commit "LIGAR" junto dos manuais de `pedidos-online`, `pedidos`, `delivery`, `clientes`. Sem anúncio de novidade agora.

---

## 6. Riscos e efeitos colaterais (grep feito)

Consumidores do que muda (`grep` em todo o repo, inclusive `require()` tardio): `iaPedidoService.pedidoParaIA/serializarLote` só em `iaClienteService`, `congeladosService` e `iaConsulta*`; `congeladosService.criarPedidoSite` só chamado por `congeladosController.criarPedido` (site público, **não** recebe a opção nova) e `criarPedidoIA`; `localEntregaService.gravarDoCliente` chamado por `routes/localEntrega.js` (PUT) — parâmetro novo opcional, sem efeito ali.

1. **Quebrar o fechamento de pedido do bot atual** (risco nº 1). Mitigações: `localEntrega` opcional; cálculo de resposta em `try/catch`; golden do passo 0; teste "pedido sem `localEntrega` com recurso ligado e cliente com loja → 200, pedido criado, `localEntrega:{modo:null,faltaEscolher:true,…}`".
2. **Mudar resposta com a flag desligada.** Chave **ausente** (não `null`); nenhuma consulta nova (`pedidos_local_entrega`/`clientes_local_entrega`/`kitfesta`) — teste conta chamadas ao prisma simulado.
3. **Vazar loja/endereço a outro número.** Tudo preso a `cliente.UUID` do telefone; `encontrado:false` indistinguível; sem eco de endereço em erro; sem `documento`; log sem endereço. Teste: pedido de outro cliente e telefone diferente → `{encontrado:false}` e **zero** escrita.
4. **Cache do dossiê do bot (10 min)**: depois de `POST /cliente/local-entrega` o bot precisa `invalidarDossie` (descrito em 7.3), senão a Ana segue perguntando como se não houvesse loja.
5. **`criarPedidoIA` retry**: a validação da escolha vem **depois** do atalho de idempotência (retry com escolha diferente = devolve a gravada).
6. **Ciclo de `require`**: `iaPedidoService` não pode importar serviço que importa `iaClienteService`. Por isso o serializador é separado (passo 2). Verificar subindo o app (`node -e "require('./routes/iaConsultaRoutes')"`) e `npm test`.
7. **`endereco-entrega` depois de `local-entrega`** no mesmo pedido: `gravarEnderecoDoPedido` com texto novo troca o modo para `AVULSO` e apaga a escolha `LOJA` (`localEntregaService.js:731-770`). Não muda nesta fatia (contrato v1.9.0); a Ana é instruída a usar **um** endpoint por vez (7.4). Documentar no `ia-consulta-api.md`.
8. **Not/notIn do Prisma excluem null** (memória do projeto): nas consultas novas usar `OR` com `{campo:null}`; a lista de abertos é filtrada em JS, não com `not`.
9. **`ligadoEm`** (pendência 9.x do plano-mãe) já está resolvida (`lerConfigInterna` expõe `ligadoEm` internamente): usar a **interna** no resolvedor; testar o corte (pedido da fila criado antes do `ligadoEm` ⇒ `faltaEscolher:false`).
10. **Gap de visibilidade para a equipe** (não é bug): na tela de **Pedidos online (fila)** a equipe não vê a escolha da Ana antes de aprovar (a coluna segue com `omit`). Ela aparece no pedido aprovado (fatias 2-6). Ver "Fora do escopo".
11. **Janela de corrida aprovar × mudar** (3.6) — aceita e documentada.
12. **Deploy**: push durante build pode não subir; confirmar o `deployMarker` no `/ping`. Backend só: sem cache de `index.html`.

---

## 7. Critérios de aceite (testáveis)

### 7.1 Testes automatizados (`npm test` verde; prisma simulado)
Arquivos novos: `tests/iaLocalEntregaFatia7.test.js` (+ helper/golden). Ajuste em `iaConsulta.test.js` (cache).
1. **Flag desligada = golden do HEAD** (texto JSON idêntico) para os 6 caminhos do passo 0; `varrer(json)` sem chave `locaisEntrega`/`localEntrega`; contador de consultas a `pedidoLocalEntrega`/`clienteLocalEntrega` = 0.
2. **Pedido sem `localEntrega` fecha**, flag desligada e ligada (cliente sem loja, com loja, visitante).
3. **Validação** (flag ligada): cada `code` da tabela 4.2 com o status certo; **nada criado** (contador de `congeladosPedido.create` = 0). `retirada` ignora escolha inválida. Retry com a mesma `idempotencyKey` e escolha diferente devolve a gravada.
4. **Formato guardado** = o que `gravarDaFila` lê: teste encadeado `criarPedidoIA` (escolha `OUTRO_ENDERECO`) → `gravarDaFila` produz linha `AVULSO` com texto/cidade normalizados; `OUTRA_LOJA` com loja removida depois → `CADASTRO`.
5. **`locaisEntrega`**: cliente sem loja (`perguntar:false`, `outraLoja:null`, `podeCadastrar:true`), com loja (`perguntar:true`, `temPontoNoMapa` certo), `editor` desligado (`podeCadastrar:false`), telefone em 2 cadastros (`false`), cadastro sem endereço (`null`s, sem "undefined").
6. **`localEntrega` no pedido**: matriz modo×origem (LOJA→`OUTRA_LOJA`, AVULSO→`OUTRO_ENDERECO`, CADASTRO, sem escolha+loja→`faltaEscolher:true`, sem escolha+sem loja→`null`, pedido anterior à loja→`null`, Kit→`null`, retirada→`null`, loja removida→`CADASTRO`).
7. **`POST /cliente/local-entrega`**: cria; repetir igual = `jaGravado`; outra diferente = `JA_TEM_OUTRA_LOJA` (e **a loja original intacta**); corrida (dois creates) não sobrescreve; igual ao cadastro; telefone ambíguo; sem confirmação; ponto inválido/fora do Brasil; link sem coordenada → `temPontoNoMapa:false`; flag/`editor` desligados → 409 sem escrita; telefone desconhecido → `{encontrado:false}`; log `origem:'ANA'`.
8. **`POST /cliente/pedido/local-entrega`**: cada `code` da tabela 4.4 (incl. `PEDIDO_AMBIGUO` com `candidatos` só do cliente, `PEDIDO_KITFESTA`, `PEDIDO_EM_CARGA`, fila `CONVERTIDO` → aplica no pedido real, fila `RECUSADO`); `jaGravado`; pedido de outro cliente/telefone errado = `{encontrado:false}` com **zero** escrita; `AuditLog` quando apaga texto digitado.
9. **Status HTTP** pelo router real (`buildApp`): 409/400 corretos em `/congelados/pedido` (handler próprio) **e** `erro()` global intacto (um erro antigo continua 400; um teste do `criarSenha` do site público confirma).
10. **Sem ciclo de require**: o router sobe no teste e em `node -e`.

### 7.2 Aceite funcional (curl — ver 8)
- Bot atual (sem mudança) fecha pedido: `POST /congelados/pedido` sem `localEntrega` → 200 e pedido na fila, com recurso desligado **e** ligado.
- Cliente sem loja: `perguntar:false`, nada a perguntar, pedido sem escolha → `localEntrega: null`.
- Cliente "Jeff Café-like" (cadastro Araquari + loja Joinville com ponto): reconhecimento devolve as duas opções corretas (cidade/resumo/referência/`temPontoNoMapa:true`); pedido com `OUTRA_LOJA` → ao **aprovar** na tela, o pedido sai "OUTRA LOJA: JOINVILLE"; sem escolha → "Falta escolher o local"; `CADASTRO` → sem faixa; `OUTRO_ENDERECO` → faixa de outro endereço com a cidade.
- Mudar local pela Ana em pedido aberto reflete na tela; pedido em carga → 409 e a tela não muda.
- NF-e/cobrança seguem no cadastro (nada nesta fatia toca fiscal/financeiro/`validarPedidoEnviar`).

### 7.3 Contrato / docs
- `meta.versaoApi` = `1.11.0`; `AVISOS` com o aviso informativo; **nenhum** campo removido/renomeado (diff do `ia-consulta-api.md` e dos serializadores confere).
- `backend/docs/ia-consulta-api.md` e `docs/ana-local-de-entrega-instrucoes.md` atualizados no mesmo commit; cópia das instruções para `~/dev-local/hardt-wpp-bot/` é do dono/gerente (o arquiteto não escreve lá).

### 7.4 Correções a aplicar em `docs/ana-local-de-entrega-instrucoes.md`
Cabeçalho (status "publicado na 1.11.0 com o recurso desligado; os campos só aparecem quando a equipe ligar"); 4.1 (chave **ausente** desligado; `podeCadastrarOutraLoja` também depende de `editor`); 4.2 (+ `ENDERECO_INVALIDO`; `endereco` é string; `cidade` já vem padronizada); 4.3 (`linkLocalizacao` só gera ponto se tiver coordenada; + `PONTO_INVALIDO` fora do Brasil, + `ENDERECO_INVALIDO`); 4.4 (Kit **não** entra: `PEDIDO_KITFESTA`; fila aprovada depois é aplicada no pedido real; a Ana pode substituir endereço digitado antes da carga); 4.6 (`visivelParaMotorista` **continua `false`**; não misturar `endereco-entrega` e `local-entrega` no mesmo pedido); seção 5 (acrescentar: tratar `locaisEntrega` ausente = `null`; `invalidarDossie` após cadastrar loja; guardar `idempotencyKey` por pedido).

---

## 8. Roteiro de QA (curl, sem navegador) — `qa-testador`

Ambiente: backend local do worktree contra `hardt_local` (**não** produção; **nunca** `prisma db push` — lição da Entrega 2). Variáveis: `export BASE=http://localhost:<porta>/api/ia-consulta/v1 CHAVE=<IA_WHATSAPP_API_KEY local>`; `H='-H "x-ia-api-key: $CHAVE" -H "Content-Type: application/json"'`. Flags: `app_configs` chave `local_entrega_config` (SQL em `hardt_local` ou `POST /api/local-entrega/config` como admin). `hardt_local` não tem congelados_produtos/promoções: **semear** (memória do projeto).

**Semear:** cliente A (sem loja); cliente B (cadastro Araquari + `clientes_local_entrega` ativa Joinville com ponto, `ativado_em` anterior ao `ligadoEm` das flags); cliente C (mesmo telefone de outro cliente); pedido real de B aberto (`PENDENTE`), outro em carga (`embarque_id`), um Kit Festa, um de A; fila `AGUARDANDO` de B.

1. **Antes de tudo (HEAD sem mudança)** — salvar `dados` (`jq -S 'del(.meta)'`) de: `reconhecer-telefone` (cliente e congelados) para A e B, `historico-pedidos` (comItens true), `GET /cliente/pedido/<n>?telefone=` (pedido e fila), `POST /congelados/pedido` (A e B, com `idempotencyKey` fixa). Repetir **depois** com flags desligadas → `diff` vazio.
2. **Flags desligadas**: `POST /cliente/local-entrega` → 409 `LOCAL_ENTREGA_DESLIGADO`; `POST /cliente/pedido/local-entrega` → 409; `POST /congelados/pedido` com `localEntrega` → 409 e **nada na fila**; sem `localEntrega` → 200.
3. **Ligar `exibir`+`operacao`+`mapa`+`editor`.** A: reconhecer → `perguntar:false,podeCadastrarOutraLoja:true`; pedido sem escolha → 200, `localEntrega:null`. B: reconhecer → opções certas; pedido sem escolha → `faltaEscolher:true`; `OUTRA_LOJA` / `CADASTRO` / `OUTRO_ENDERECO` (com cidade) → 200 e a escolha devolvida; `OUTRO_ENDERECO` sem cidade → 400 `CIDADE_OBRIGATORIA`; `modo:"x"` → 400 `MODO_INVALIDO`; mesma `idempotencyKey` com outra escolha → devolve a primeira.
4. **Cadastrar loja** (A): sem `confirmadoPeloCliente` → 400; confirmado → 200 `gravado:true`; repetir → `jaGravado:true`; outra rua → 409 `JA_TEM_OUTRA_LOJA` e conferir no banco que a loja original não mudou; endereço do cadastro → 409; C (telefone ambíguo) → 409; lat/lng fora do Brasil → 400.
5. **Mudar local**: pedido real aberto de B → 200; mesma chamada → `jaGravado`; pedido em carga → 409 `PEDIDO_EM_CARGA`; Kit → 409 `PEDIDO_KITFESTA`; número repetido em 2 pedidos abertos → 409 `PEDIDO_AMBIGUO` (candidatos só de B) e com `pedidoId` → 200; fila aberta → 200 e `localEntrega` da fila mudou; **telefone de A tentando mudar pedido de B → `{encontrado:false}`**.
6. **Aprovar a fila** (tela, 1 vez, ligada): pedido nasce com a faixa do local escolhido (`OUTRA LOJA: JOINVILLE` etc.); fila sem escolha → "Falta escolher"; `OUTRA_LOJA` com a loja removida antes da aprovação → cadastro.
7. **Leitura**: `historico-pedidos` e `pedido/:n` trazem `localEntrega` com valores certos; pedido de Kit e antigos → `null`.
8. **Segurança**: nenhum endpoint novo responde com dado sem telefone; `documento` no corpo não muda nada; `GET /cliente/pedido/:n?telefone=<de A>` para pedido de B → `{encontrado:false}`.
9. **Repetir o item 1** com flags desligadas de novo (desliga e confere `diff` vazio e ausência de chave).
10. Em **produção** (depois do deploy, flags desligadas): `GET /status` mostra `1.11.0`; `diff` do item 1 com um cliente de teste; os 3 endpoints novos respondem 409 `LOCAL_ENTREGA_DESLIGADO`. **Ligado só se testa local** — ligar em produção é o commit "LIGAR" (afeta todo o sistema).

**Revisor:** conferir (a) `git diff` sem remoção/renomeação de chave nas respostas; (b) nenhuma chamada nova fora do `if (ligado)`; (c) `try/catch` em volta de todo cálculo de resposta; (d) consultas presas a `cliente.UUID`; (e) log sem endereço; (f) `somenteSeNaoTem` não altera o caminho do PUT da tela; (g) sem `$transaction` novo (ou, se houver, `{timeout:20000,maxWait:10000}` e log fora); (h) `iaPedidoService` sem import circular; (i) docs e `AVISOS` no mesmo diff.

---

## 9. O que NÃO fazer

- Não renomear nem remover campo de `/v1`; não mudar o **valor** de campo existente (inclui `visivelParaMotorista`).
- Não emitir `locaisEntrega`/`localEntrega` com o recurso desligado (nem `null`).
- Não aceitar CPF/CNPJ; não devolver endereço de outro cliente; não logar endereço.
- Não substituir/apagar a loja guardada pela API da Ana (nem pelo `gravarDoCliente` sem `somenteSeNaoTem`); não alterar `clientes.End_*` (cadastro é dos documentos).
- Não recusar pedido por falta de escolha (backend **nunca** recusa — "falta escolher" é da equipe); não tornar `localEntrega` obrigatório.
- Não alterar `erro()` de `congeladosController` globalmente; não tirar os `omit` de `localEntrega` do site público/admin.
- Não criar coluna em `clientes`/`pedidos`/`clientes_local_entrega`; **sem mudança de schema** nesta fatia.
- Não tocar em NF-e, DANFE, recibo, cobrança, devolução, `validarPedidoEnviar`.
- Não mandar WhatsApp nem criar mensagem do bot (nenhum `tipo`/`referencia` aqui — não há envio).
- Não rodar `prisma db push` para "provar" nada; não testar em produção com flag ligada.
- Não escolher a loja sozinho no servidor (a escolha vem sempre do cliente via Ana).
- Não esquecer `deployMarker`, `ia-consulta-api.md` e as instruções do bot no **mesmo** commit.

---

## 10. O que muda no repositório do bot (só descrever; não editar) — `~/dev-local/hardt-wpp-bot`

Compatível sem mudança (campos novos são ignorados). Para usar: o que já está no `docs/ana-local-de-entrega-instrucoes.md` §5 (ramo de `payload.location` no `webhookController`, `iaConsultaService` com `cadastrarOutraLoja`/`alterarLocalPedido` e `criarPedido` devolvendo o `code`, `caHardtService` repassando `locaisEntrega`, dossiê com cache invalidado após cadastrar, `pedidos_rascunho` com colunas da escolha, 3 ferramentas novas, `prompts.js`, `pedidoService.fechar`, fechamento por silêncio, painel `carrinhoController`) **mais**: tratar `locaisEntrega` ausente como `null`; não mandar `endereco-entrega` e `local-entrega` para o mesmo pedido; `PEDIDO_KITFESTA` → usar `endereco-entrega`; ligar a ferramenta só depois da 1.11.0 estar no ar. Em produção o bot só começa a receber `locaisEntrega` quando a equipe ligar o recurso.

---

## 11. Fora do escopo (decisão do dono, se quiser depois)

- Mostrar na tela **Pedidos online (fila)** o local escolhido pela Ana **antes** de aprovar (exige tirar o `omit` de `adminListarPedidos` atrás da flag + pequena mudança de tela).
- `visivelParaMotorista:true` (3, item 3).
- Kit Festa escolhendo "outra loja" pela Ana (hoje: texto com cidade; o resolvedor reconhece).
- Remover/trocar a loja pela Ana (regra do dono: só a equipe).
- Aviso proativo ao cliente ("seu pedido ficou sem local") — proibido pela regra do WhatsApp (só mensagem provocada por ato do cliente).

---

## 12. Equipe e ordem

1. **dev-backend** (1 só; backend + docs; sequencial, passos 0 a 12). Dois devs causariam costura no serializador/ctx (`iaPedidoService`) — evitar.
2. **qa-testador** (curl, roteiro 8) **+ revisor-codigo** (lista 8) **em paralelo**; QA roda também `npm test`.
3. Reprovou → volta ao dev → repete.
4. **gerente-entrega**: portão (golden verde, `diff` do item 1, docs/`AVISOS`/`deployMarker`, instruções do bot corrigidas).
5. Publicar (flags desligadas), conferir `deployMarker` e o item 10 em produção; repassar a cópia das instruções ao bot. **LIGAR** continua sendo o commit separado depois do bot pronto (ou antes, aceitando que pedido da Ana de cliente com loja chegue "Falta escolher" — regra do plano-mãe).
