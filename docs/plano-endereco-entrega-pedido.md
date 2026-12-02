# Plano: endereço de entrega + link da localização no pedido (Kit Festa e pedido comum) + API da Ana

Arquiteto, 02/12/2026. Branch `feat/endereco-entrega-pedido`. Plano maior de onde isto se encaixa: `docs/plano-entrega2-local-de-entrega.md` (F1 publicada, flags desligadas).

## Objetivo
Pedido literal do dono: "o kit festa ou um pedido como eu coloco endereço de entrega?? deveria ser abaixo do horário certo e ainda se tiver um link da localização".
Itens aprovados, e nada além:
1. Campo "Endereço de entrega" logo abaixo do horário, no Kit Festa e no pedido comum.
2. Campo "Link da localização" junto dele.
3. O botão "Abrir no mapa" do `EntregarEm` abre o link quando existe; sem link, pesquisa o texto como hoje.
4. (acréscimo) Endpoint na API da Ana (`/api/ia-consulta/v1`) para gravar o endereço e o link de UM pedido.

Fora do escopo: motorista, GPS/voto GPS, mapa da expedição, roteirização, Caixa, romaneio, etiqueta, NF-e. O cadastro do cliente e o "local de entrega do cliente" (Entrega 3) também não são tocados.

## O que o motorista vê depois desta entrega (avisar o dono)
- O motorista não vê nada disso. `PainelMotorista`, mapa, roteirização, Caixa, romaneio, etiqueta e DANFE continuam usando só o cadastro do cliente (`Cliente.End_*` e `Ponto_GPS`). No Kit Festa já é assim hoje.
- O endereço digitado (pela equipe ou pela Ana) e o link aparecem só para o escritório: aba Pedidos do Kit Festa, card e detalhe do Delivery, lista e detalhe de Pedidos, e o texto do endereço na descrição do evento do Kit Festa na agenda Google.
- Para ninguém achar que o motorista já recebe o endereço novo, o modal de edição mostra o aviso fixo: "Esta informação aparece para a equipe do escritório/Delivery. O motorista e o mapa ainda usam o endereço do cadastro." A página de novidade repete o aviso, e a resposta da API da Ana traz `visivelParaMotorista: false`.
- Fazer o motorista ver isso é a F6 do plano maior (flag `operacao`, depois da F2). Fica fora.

## 1. Onde gravar (só aditivo, sem mexer em `pedidos` nem `clientes`)

| Caso | Onde grava | Colunas |
|---|---|---|
| (a) Kit Festa não convertido | `kitfesta_pedidos` | `endereco_entrega` (já existe), **`link_localizacao` TEXT (nova)**, **`endereco_editado_equipe_em` TIMESTAMP (nova, ver seção 8)** |
| (b) Kit Festa já convertido | mesmas colunas de (a) (o pedido segue com `kitFestaPedido` ligado e todo consumidor atual já lê dali) | idem |
| (c) Pedido comum | `pedidos_local_entrega` com `modo='AVULSO'` | **`endereco_texto` TEXT (nova)** e **`link_localizacao` TEXT (nova)** |

- Texto simples x campos estruturados: o texto livre vai em `endereco_texto`, nunca em `logradouro`. É o mesmo desenho do caso 4 do resolver (Kit Festa devolve `endereco` com tudo nulo e só `texto`). A F4/F5 continuam livres para o formulário estruturado. Precedência: estruturado vale mais que `endereco_texto`. Gravar texto livre zera os estruturados e o `pontoGps` da linha.
- Ajuste em `prepararGravacaoPedido` (F1): no modo AVULSO estruturado grava `enderecoTexto: null` e não toca o link.
- Ajuste puro no resolver (`backend/utils/enderecoEntrega.js`): `temConteudo` conta `enderecoTexto`; o caso 2 usa `enderecoTexto` quando não há estruturado; o retorno ganha `linkLocalizacao` (do Kit: `kitFesta.linkLocalizacao`). Sem isso a F5 ignoraria a linha só com texto. Nenhum consumidor atual chama o resolver; ganha 2 testes em `tests/enderecoEntrega.test.js`.
- Esta entrega NÃO usa `resolverLocalEntrega` nem `anexarLocalEntrega` nas telas: um loader próprio lê só o que foi digitado. `ClienteLocalEntrega` não influencia nada agora.

## 2. Flags
Nenhuma. Nem `editor`, `exibir`, `operacao` nem `mapa` são ligadas ou consultadas. O dado é do próprio pedido, digitado de propósito, e o Kit Festa já mostra `enderecoEntrega` hoje sem flag. Ligar `exibir` acenderia a variante "local do cliente" da F5, que é outro assunto.

## 3. Telas, quem edita e até quando
Componente novo `frontend/src/components/CamposEnderecoEntrega.jsx` (textarea de 2 linhas até 500 caracteres + input do link + aviso do motorista) e `ModalEnderecoEntrega` (GET ao abrir, PUT ao salvar).

- **`Pedidos/NovoPedido.jsx`**: no mesmo bloco do `CampoHorarioEntrega` (~:2443), abaixo de "Sem horário, a entrega vale o dia todo." (~:2445). Estado novo `enderecoEntrega`/`linkLocalizacao`, também no rascunho (`@CAHardt:NovoPedido_Draft`, ~:504). Gravação em 2 passos, sem tocar em `pedidoService.criar/atualizar`: depois do `criar`/`atualizar` (~:1480) chama `PUT /api/pedidos/:id/endereco-entrega` (criação: só se há texto ou link; edição: só se mudou). Se o 2º passo falhar o pedido já está salvo: toast "Pedido salvo, mas o endereço não foi gravado. Abra o pedido e informe de novo." e o `navigate` segue. Na edição (`editId`, ~:402) preenche a partir de `enderecoEntregaPedido`. Não copiar o endereço no "repetir último pedido" (~:457).
- **`Pedidos/ListaPedidos.jsx`**: detalhe (~:2285 e ~:2291): `EntregarEm` passa a aparecer também com `enderecoEntregaPedido` (hoje só com `kitFestaPedido`). Pedido pendente sem endereço digitado ganha só um botão discreto "Informar endereço/link de entrega" (única mudança visual para quem não digitou nada). A lista compacta (~:1746) só mostra `EntregarEm` quando há `enderecoEntregaPedido`; sem edição.
- **`Delivery/DeliveryKanban.jsx`**: o `EntregarEm` do modal de detalhe (~:929) recebe o botão "Editar endereço". O card (~:739) é só leitura.
- **`KitFesta/AbaPedidos.jsx`**: no box "Entrega" (~:280), logo abaixo de `data às horário`, o endereço (hoje cinza, ~:287) vira bloco editável: texto + link + lápis que abre o modal. O bairro/taxa fica depois. Só quando `modo==='entrega'`.

| Onde | Guard no back | Espelho no front | Até quando |
|---|---|---|---|
| Rota do Kit | `requerKitFesta` (`admin` ou `kitFesta`) | aba só com `isAdmin` ou `hasPermission('kitFesta')` (`App.jsx:482`) | status AGUARDANDO, PENDENTE_CADASTRO, APROVADO, CONVERTIDO. RECUSADO e CANCELADO: 409 `KIT_ENCERRADO`. Se tem `pedidoId`, o pedido ainda passa por `exigirPedidoEditavel`. |
| Rota do pedido | `podeMexerNoPedido` (`routes/localEntrega.js`: admin, Delivery `podeVer` ou dono vendedor/lançador; dono e Delivery não-admin tomam 409 `PEDIDO_EM_CARGA`). Pedido com Kit aceita também `admin`/`kitFesta`. | o modal faz GET e o back devolve `podeEditar` e `motivoBloqueio` (o front espelha perguntando ao back) | `exigirPedidoEditavel` (`localEntregaService.js:324`): não cancelado, não excluído, sem devolução finalizada, `statusEntrega='PENDENTE'`. |

Exportar `exigirPedidoEditavel` do service. Permissões são objeto: `perms.admin || perms.kitFesta`, nunca `!!perms.x` isolado.

## 4. Validação do link e do texto (a mesma no back, na tela e na Ana)
- Link: aparar, no máximo 500 caracteres; rejeitar espaço, quebra de linha, `\u0000`; `new URL()` com `protocol` diferente de `http:`/`https:` dá 400 (`javascript:`, `data:`, `file:`); bloquear `usuario:senha@`. Sem esquema, mas começando por `www.` ou parecendo domínio (`maps.app.goo.gl/x`), prefixar `https://`. Não fixar lista de hosts. Função única `validarLinkLocalizacao` em `utils/enderecoEntrega.js` (com teste); o front tem cópia curta e só renderiza `href` quando `/^https?:\/\//i` casa.
- Texto: aparar, 500 caracteres, sem `\u0000`. Vazio ou null limpa. No Kit de entrega o texto é obrigatório (esvaziar dá 400 `ENDERECO_VAZIO`): o pedido já exige endereço e vazio cairia no cadastro sem querer; só o link pode ser limpo.
- `EntregarEm`: com link, `href` = link, `target="_blank" rel="noopener noreferrer"` e selinho "link informado"; sem link, `linkMapa(endereco)` como hoje; link sem texto mostra o endereço do cadastro e o botão do link. Props novas opcionais (`linkLocalizacao`, `onEditar`); sem elas renderiza byte a byte como hoje.

## 5. Contrato das rotas internas (equipe)
Semântica: as duas chaves sempre vão no body; `undefined` é 400. (A API da Ana usa semântica parcial, ver seção 7; o service aceita `undefined` = não mexer.)
- `PUT /api/kitfesta/pedidos/:id/endereco-entrega` (guard `requerKitFesta`)
  - body `{ "enderecoEntrega": "texto obrigatório", "linkLocalizacao": "url"|null }`
  - 200 `{ ok:true, gravado:bool, enderecoEntrega, linkLocalizacao }`
  - 400 texto vazio/longo ou link inválido, com `error` legível; 403 `SEM_PERMISSAO`; 404; 409 `KIT_ENCERRADO`, `RETIRADA`, `PEDIDO_CANCELADO`, `ENTREGA_NAO_PENDENTE`.
- `GET /api/pedidos/:id/endereco-entrega` → `{ origem:'KIT'|'PEDIDO', texto, link, retirada:bool, podeEditar:bool, motivoBloqueio:string|null }`
- `PUT /api/pedidos/:id/endereco-entrega` body `{ "enderecoEntrega": string|null, "linkLocalizacao": string|null }`. Em pedido com Kit grava no Kit (texto obrigatório); em pedido comum, vazio nos dois apaga a linha (preservando se houver `destinoConcluido`). Resposta e erros iguais aos do Kit, mais 409 `PEDIDO_EM_CARGA`.
- Campos novos nas respostas existentes, sempre aditivos e ausentes quando não há dado: `kitFestaPedido.linkLocalizacao` (via `resumoKitFesta`, só quando preenchido, para os `deepEqual` do teste atual continuarem passando) e `enderecoEntregaPedido = { texto, link, divergeCadastro }` na lista, detalhe e cards do Delivery. A lista do Kit (`adminListarPedidos`, `include`) já traz a coluna nova sozinha.
- As rotas do pedido ficam no router `pedidos` de `routes/localEntrega.js` (montado antes de `pedidoRoutes`, `index.js:185`), senão caem em `/:id`.

## 6. Arquivos e ordem
**BACKEND (dev-backend)**
1. `backend/prisma/schema.prisma`: `KitFestaPedido.linkLocalizacao` (`link_localizacao`, Text), `KitFestaPedido.enderecoEditadoEquipeEm` (`endereco_editado_equipe_em`, DateTime?), `PedidoLocalEntrega.enderecoTexto` (`endereco_texto`, Text) e `.linkLocalizacao`. Só colunas anuláveis; não rodar `db push` em produção.
2. `backend/utils/enderecoEntrega.js`: `validarLinkLocalizacao`, `resumoKitFesta` com link só quando preenchido, ajuste do resolver, testes.
3. `backend/services/localEntregaService.js`:
   - `gravarEnderecoDoPedido({ pedidoId, texto, link, autor, origem })` (upsert otimista, sem `$transaction`, no padrão de `gravarDoPedido`);
   - `gravarEnderecoDoKit({ kitId, texto, link, autor, origem })`: `undefined` = não mexe; `origem` 'EQUIPE' grava `enderecoEditadoEquipeEm = now()`, 'ANA' grava `null`; `AuditLog` em `try/catch` fora do update (autor, origem, antes/depois); `gcal.disparar(gcal.sincronizarKitFesta, id)` best-effort como em `setHoraEntrega`;
   - `anexarEnderecoDigitado(pedidos)`: 1 query em `pedidos_local_entrega` para os pedidos sem Kit; só seta `p.enderecoEntregaPedido` quando há algo digitado;
   - exportar `exigirPedidoEditavel`.
   - Ajuste em `prepararGravacaoPedido` (seção 1).
4. `backend/routes/localEntrega.js` e `backend/routes/kitFestaRoutes.js`: rotas da seção 5.
5. Selects do Kit com `linkLocalizacao`: `pedidoService.js:391` e `:1048`, `deliveryService.js:236`; `anexarEnderecoDigitado` em `pedidoService.js:~99` (junto de `anexarKitFesta`) e `:1051`, e em `deliveryService.js:~290`.
6. API da Ana (seção 7): `backend/routes/iaConsultaRoutes.js`, `backend/controllers/iaClienteController.js`, `backend/services/iaEnderecoPedidoService.js` (novo), `backend/config/iaConsultaVersao.js` (1.9.0 + aviso), `backend/docs/ia-consulta-api.md`, `backend/tests/iaConsulta.test.js` e teste novo do service.
7. `kitFestaService.atualizarDadosCadastro` (seção 8).
8. Manuais `backend/manuais/abas/`: `kit-festa.md`, `pedidos.md`, `delivery.md` (e `pedidos-online.md` se a aba aparecer lá). A tabela `ABAS` do `copilotoService.js` não muda (sem aba nova).
9. Bump do `deployMarker` em `routes/adminExec.js` (~:67).

**FRONTEND (dev-frontend)**: `components/CamposEnderecoEntrega.jsx` (novo), `components/EntregarEm.jsx`, `services/pedidoService.js` e `services/kitFestaService.js`, e as telas `KitFesta/AbaPedidos.jsx`, `Pedidos/NovoPedido.jsx`, `Pedidos/ListaPedidos.jsx`, `Delivery/DeliveryKanban.jsx`. Build. Página `frontend/public/novidade-endereco-entrega.html` (mockups numerados, accordions abertos, sem og:image, sem botão "Abrir o app") + entrada no topo de `frontend/public/novidades.json` + texto pronto para o grupo.

Ordem: backend 1-5 e o front contra o contrato em paralelo; 6-7 depois do service; manuais e novidade no fim.

## 7. API da Ana: gravar endereço e link de UM pedido

### Endpoint (novo, só acrescenta)
`POST /api/ia-consulta/v1/cliente/pedido/endereco-entrega`
- Em `iaConsultaRoutes.js`, junto de `/cliente/pedido/:numero` (o GET existente não conflita: método e caminho diferentes). Sob `verificarChaveIA` + `envelopeVersao`. Versão sobe para **1.9.0**. PODE ser tool da IA: é ação transacional provocada pelo cliente na conversa (não é só painel).
- Nenhum campo de resposta existente muda. Não altera `GET /cliente/pedido/:numero`, `historico-pedidos`, `kitfesta/pedido` nem `dados-cadastro`.
- Não grava no cadastro do cliente, não cria local de entrega do cliente, não envia mensagem de WhatsApp.

### Identificação (nunca só CPF/CNPJ)
- Telefone de quem manda a mensagem + número do pedido + `fonte`. Reaproveita `iaClienteService.clientePorTelefone` (`chaveTelefone` estrito: Telefone, Celular, Comercial e `whatsapp.numeros` do cliente ativo), igual a `pedidoPorNumero`.
- `fonte: "PEDIDO"`: cliente por telefone obrigatório; acha `pedido` por `numero` + `clienteId = cliente.UUID` + `statusEnvio != 'EXCLUIDO'` (o `Pedido.numero` não é único; mesma consulta de `iaPedidoService.pedidoPorNumero`). Se o pedido tem `kitFestaPedido`, grava no Kit (seção 1b); senão em `pedidos_local_entrega` (1c).
- `fonte: "KITFESTA"`: `numero` é o número do Kit (`KitFestaPedido.numero`, o mesmo devolvido por `POST /kitfesta/pedido`). Dono quando o telefone casa por `chaveTelefone` com `kp.telefoneCliente` ou `kitFestaCliente.telefone`, ou o `clientePorTelefone` é o mesmo `kitFestaCliente.clienteUuid`. Cobre o visitante sem cadastro. Não reaproveitar o casamento por "últimos 8 dígitos" do `criarPedidoIA` (mais frouxo).
- Número inexistente ou de outro cliente: mesma resposta `{ encontrado:false }`, sem vazar existência.
- Nota: `POST /kitfesta/pedido/:id/dados-cadastro` já existe e NÃO confere telefone; o novo endpoint confere. Fica registrado como achado (não mudar agora).

### Contrato
Body JSON:
```
{ "telefone": "5547999998888",
  "numero": 1234,
  "fonte": "PEDIDO" | "KITFESTA",
  "enderecoEntrega": "Rua das Flores, 120, Centro, Joinville",   // opcional
  "linkLocalizacao": "https://maps.app.goo.gl/abc123"  }         // opcional; null limpa
```
- Semântica parcial: chave ausente = não mexe; precisa de pelo menos uma. `enderecoEntrega` vazio/null é recusado (a Ana corrige, não apaga); `linkLocalizacao: null` ou `""` apaga o link.
- Idempotência: repetir a chamada com o mesmo conteúdo devolve `gravado:false, jaGravado:true` e não grava de novo (não precisa `idempotencyKey`). Retry do bot é seguro.
- Registro de quem gravou: `AuditLog` com origem 'ANA' (telefone só mascarado) e, no pedido comum, `atualizadoPorNome = 'Ana (WhatsApp)'` em `pedidos_local_entrega`. A origem 'ANA' zera `endereco_editado_equipe_em` (a palavra mais recente do cliente vale).

Sucesso (200, dentro do envelope `{ meta, dados }` como todo o `/v1`):
```
dados: { "encontrado": true, "gravado": true, "jaGravado": false,
         "fonte": "PEDIDO"|"KITFESTA", "numero": 1234,
         "enderecoEntrega": "...", "linkLocalizacao": "https://...",
         "visivelParaMotorista": false }
```
- Não reconhecido ou pedido não é dele: 200 `dados: { "encontrado": false }`.
- Erros no formato simples da API `{ "error": "...", "code": "..." }` (sem envelope):

| HTTP | code | Quando |
|---|---|---|
| 400 | `TELEFONE_OBRIGATORIO`, `NUMERO_INVALIDO`, `FONTE_INVALIDA` | entrada ruim |
| 400 | `NADA_PARA_GRAVAR` | nem endereço nem link no body |
| 400 | `ENDERECO_VAZIO`, `ENDERECO_LONGO` (500) | texto inválido |
| 400 | `LINK_INVALIDO` | não é http/https, tem espaço, usuário:senha@ ou passa de 500 |
| 409 | `RETIRADA` | Kit é retirada na loja (não tem endereço) |
| 409 | `KIT_ENCERRADO`, `PEDIDO_CANCELADO`, `PEDIDO_EXCLUIDO`, `PEDIDO_DEVOLVIDO` | pedido encerrado |
| 409 | `ENTREGA_NAO_PENDENTE` | já saiu ou foi entregue (só aceita enquanto `statusEntrega` é PENDENTE) |
| 409 | `PEDIDO_EM_CARGA` | pedido comum já está numa carga (a Ana avisa que a equipe confere) |
| 409 | `CONFLITO` | edição simultânea; o bot pode repetir |
| 401 / 429 / 503 | (sem code) | chave inválida / limite 60 por minuto / chave não configurada |

### curl
```
curl -H "x-ia-api-key: SUACHAVE" -X POST -H "Content-Type: application/json" \
  -d '{"telefone":"5547999998888","numero":1234,"fonte":"PEDIDO","enderecoEntrega":"Rua das Flores, 120, Centro, Joinville","linkLocalizacao":"https://maps.app.goo.gl/abc123"}' \
  https://<dominio>/api/ia-consulta/v1/cliente/pedido/endereco-entrega

# só corrigir o link de um Kit Festa
curl -H "x-ia-api-key: SUACHAVE" -X POST -H "Content-Type: application/json" \
  -d '{"telefone":"5547999998888","numero":56,"fonte":"KITFESTA","linkLocalizacao":"https://www.google.com/maps?q=-26.30,-48.84"}' \
  https://<dominio>/api/ia-consulta/v1/cliente/pedido/endereco-entrega
```

### Como a Ana deve usar (texto para o time do bot)
Só quando o cliente informa ou corrige o endereço do pedido. O endereço fica anotado para a equipe do escritório/Delivery. O motorista e o mapa ainda usam o endereço do cadastro (`visivelParaMotorista:false`), então a Ana diz "anotei no pedido, a equipe confere", e nunca "o motorista já recebeu". Não usar para promoção ou iniciar conversa (regra do WhatsApp do projeto).

### Mudanças de contrato a registrar na mesma entrega
- `iaConsultaVersao.js`: `VERSAO_API = '1.9.0'` + comentário do histórico + um aviso informativo em `AVISOS` (seção 8).
- `ia-consulta-api.md`: seção nova com este contrato, curl na lista de exemplos, linha `1.9.0` no histórico de versões.

## 8. Risco: a Ana sobrescrever o endereço corrigido pela equipe
`kitFestaService.atualizarDadosCadastro` (`:1229`) refaz `enderecoEntrega` a partir de `dados.logradouro`/`cidade` toda vez que a Ana manda dados de cadastro, enquanto o Kit não está CONVERTIDO/RECUSADO/CANCELADO.

**Dá para resolver de forma simples e segura, e entra nesta entrega:**
- Coluna `endereco_editado_equipe_em` (seção 1). A tela da equipe (origem 'EQUIPE') grava o carimbo; o endpoint da Ana (origem 'ANA') zera.
- Em `atualizarDadosCadastro`: se o carimbo existe, `enderecoEntrega` NÃO é reescrito (continua o da equipe); o bloco `[CADASTRO]` das `observacoes` continua sendo mesclado normalmente (a equipe ainda vê o que a Ana colheu). A resposta acrescenta o campo novo `enderecoMantido: true` e mantém `enderecoEntrega` com o valor gravado (o campo existente não muda de nome nem de tipo).
- Aviso informativo em `AVISOS` (1.9.0): o valor de `enderecoEntrega` devolvido por `dados-cadastro` pode vir diferente do enviado quando a equipe já corrigiu.
- Se o cliente quiser mudar de verdade depois da correção da equipe, a Ana usa o endpoint novo, que sobrescreve e limpa o carimbo.
- Limite honesto: o carimbo só protege o endereço do Kit; a equipe que corrigiu continua podendo ver na tela que "Ana mandou outro endereço" apenas pelo bloco `[CADASTRO]` nas observações (não há alerta novo).

## 9. Riscos (consumidores conferidos com grep no repo todo)
- `EntregarEm`: só em `ListaPedidos.jsx` (:1746, :2294) e `DeliveryKanban.jsx` (:739, :929). Props novas opcionais.
- `resumoKitFesta`: `pedidoService.js` (:105, :1051) e `deliveryService.js` (:291), com testes; link só quando preenchido.
- Agenda Google: `googleCalendarService.js:214` já usa `kp.enderecoEntrega`; por isso o `sincronizarKitFesta` best-effort após editar. `montarPedidoDelivery` (:340) usa o cadastro e não muda.
- WhatsApp: `webhookService.js:412` lê `enderecoEntrega` na confirmação do Kit e não muda. Nenhum envio novo, sem `tipo`/`referencia` novos; o endereço corrigido depois não é reenviado.
- `/api/ia-consulta/v1`: contrato congelado respeitado (só endpoint novo + campo novo `enderecoMantido` em `dados-cadastro`); `criarPedidoIA` e `kitfesta/pedido` não mudam.
- Congelados (`congeladosService.js:1439`), devolução (`devolucaoService.js:623`, `:785`; `devolucaoElegibilidadeService.js`) e `adminExec.js` leem `kitFestaPedido` por outros campos: sem efeito. NF-e continua no cadastro.
- `$transaction`: a lógica nova não usa; se usar, `{ timeout: 20000, maxWait: 10000 }` com log fora.
- Risco humano: equipe ou cliente achar que o motorista vê o endereço. Mitigado só pelo aviso no modal, na novidade e no campo `visivelParaMotorista`.
- `db push` em produção cria 4 colunas anuláveis (seguro, sem `--accept-data-loss`); conferir após o deploy.

## 10. O que NÃO fazer
- Ligar flag, chamar `anexarLocalEntrega`/`resolverLocalEntrega` nas telas, ou gravar o texto em `logradouro`.
- Mexer em `pedidoService.criar/atualizar`, `pedidoController`, `entregas.js`, `embarquesMapa`, `roteirizacao`, ou nos serviços fiscais.
- Deixar o PUT apagar o endereço de um Kit de entrega.
- Copiar o endereço no "repetir último pedido".
- `window.open` (usar `<a target="_blank" rel="noopener noreferrer">`) e `<select>` nativo.
- Remover ou renomear qualquer campo de `/v1`; deixar a Ana gravar no cadastro do cliente.
- Aceitar telefone "parecido" na API da Ana (usar `chaveTelefone` estrito).

## 11. Critérios de aceite (QA)
Telas (clicando, desktop e 375px sem rolagem horizontal):
1. Pedido SEM endereço digitado fica idêntico a hoje: comparar o JSON de `GET /pedidos` (pág. 1), `GET /pedidos/:id`, `GET /delivery/pedidos` e `GET /kitfesta/pedidos` antes e depois. Campos novos só aparecem com dado. Única mudança visual: o botão discreto "Informar endereço/link".
2. Kit (aba Pedidos): endereço abaixo de data/horário; editar texto + link, salvar, recarregar. `EntregarEm` no Delivery e em Pedidos mostra o novo texto e "Abrir no mapa" abre o link; apagar o link volta à pesquisa pelo texto. Kit retirada não mostra o bloco.
3. Kit CONVERTIDO com pedido PENDENTE edita; pedido entregue/cancelado, Kit recusado/cancelado: 409 com mensagem clara.
4. `NovoPedido`: preencher abaixo do horário, salvar, conferir em lista/detalhe/Delivery; editar por `editId` traz os valores; simular 500 no 2º passo: pedido fica salvo e o toast avisa.
5. Link inválido (`javascript:alert(1)`, `data:`, com espaço, 600 caracteres): 400 no back e erro na tela. `maps.app.goo.gl/abc` sem esquema é aceito e vira `https://...`.
6. Permissão: vendedor sem Delivery e não dono: 403, modal bloqueado; dono edita até entrar em carga (409 depois); admin sempre; sem `kitFesta` não vê a aba e leva 403 na rota do Kit.
7. Motorista, mapa, romaneio, etiqueta e DANFE ficam no cadastro: JSON de `/entregas/pendentes` e do mapa igual antes e depois; o modal mostra o aviso do motorista.
8. Agenda Google: editar o endereço do Kit atualiza a descrição do evento; a confirmação do Kit não é reenviada.

API da Ana (curl, sem a chave = 401):
9. PEDIDO comum com telefone certo: grava texto+link; repetir o mesmo curl dá `gravado:false, jaGravado:true`; GET do detalhe do pedido na tela mostra o endereço e a origem.
10. KITFESTA não convertido e KITFESTA convertido (usando `fonte:"PEDIDO"` com o número do Pedido): grava em `kitfesta_pedidos`; a aba Pedidos mostra.
11. Telefone de outro cliente, número inexistente ou visitante sem cadastro com telefone errado: `{ encontrado:false }`, nada gravado. CPF/CNPJ no body é ignorado.
12. Erros: sem telefone (400 `TELEFONE_OBRIGATORIO`), `fonte` inválida, body vazio (`NADA_PARA_GRAVAR`), `javascript:` (`LINK_INVALIDO`), `enderecoEntrega:""` (`ENDERECO_VAZIO`), Kit retirada (`RETIRADA`), pedido entregue (`ENTREGA_NAO_PENDENTE`), cancelado, em carga (`PEDIDO_EM_CARGA`).
13. `linkLocalizacao:null` apaga só o link e mantém o endereço; só o link no body não mexe no endereço.
14. Contrato: `GET /v1/status` e uma resposta de cada endpoint existente iguais antes e depois (diff vazio); `meta.versaoApi = "1.9.0"` com o aviso novo em `meta.avisos`; `npm test` passa (inclui `iaConsulta.test.js` e testes novos).
15. Sobrescrita: equipe corrige o endereço do Kit; depois `POST /kitfesta/pedido/:id/dados-cadastro` com outro `logradouro` mantém o endereço da equipe (`enderecoMantido:true`) e mescla as observações. Depois do endpoint novo da Ana, um `dados-cadastro` novo volta a poder alterar.
16. Revisor: `focus*`, `impressaoLote*`, `PainelMotorista*`, `embarquesMapa*` e `roteirizacao*` não aparecem no diff; `ia-consulta-api.md` e `iaConsultaVersao.js` mudam no mesmo commit; nenhuma mensagem de WhatsApp nova.
17. Produção, depois do deploy: `db push` criou as 4 colunas; uma edição real em um Kit de teste sobrevive a um segundo deploy; curl contra produção com a chave real.

## 12. Porte
Média alta (schema aditivo, permissões, Kit Festa e API congelada da IA): `dev-backend` e `dev-frontend` em paralelo pelo contrato, depois `qa-testador` + `revisor-codigo`, depois `gerente-entrega`.
