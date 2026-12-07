# Usuário-agente com token de API (PR1) + política de acesso (PR-A)

O agente de IA (ex.: "Luke") é um `Vendedor` com `agente = true` (coluna real; `acessoExterno = true`, `login`/`senha` nulos).
Entra na API com `Authorization: Bearer cah_ag_<32 bytes base64url>` — nunca por login/senha, nunca por query string (400 `TOKEN_NA_URL`).

- Banco: só o SHA-256 do token (`agente_tokens.hash`). O token em claro aparece UMA vez, na resposta de `POST /api/agentes/:id/tokens`. O AuditLog guarda só o prefixo.
- Revogar (`DELETE /api/agentes/:id/tokens/:tid`) vale na próxima chamada: o `authMiddleware` consulta o banco a cada requisição (sem cache). Expiração padrão 90 dias; limite padrão 120 req/min por token (429 com `retryAfterSeg`).
- Permissões vivas: lidas do banco a cada chamada (mesmo princípio do JWT).
- **Agente nunca é admin**: se alguém der `permissoes.admin = true` ao vendedor-agente (por exemplo, pela tela de Usuários), o `authMiddleware` passa a recusar o token (403 `AGENTE_ADMIN_PROIBIDO`). Não há como virar/deixar de ser agente pelas rotas de usuários: `agente` não está na lista de campos aceitos pelo `PUT /api/vendedores/:id`.
- JWT de vendedor-agente e `POST /api/auth/app-login` com esse usuário → 401.
- **Nega por padrão — POLÍTICA do agente (PR-A)**: o que o agente alcança é decidido por função, em 3 níveis (seção abaixo). `config/agenteAcesso.js` virou só um *shim* de compatibilidade (cobre apenas o "sempre liberado"). O que não é LIBERADO → `AGENTE_BLOQUEADO` (403) ou, se for PEDE, o pedido é guardado na fila de solicitações (202, PR-B).
- Rotas de gestão (`/api/agentes`, só admin humano): `POST /`, `GET /`, `POST /:id/tokens`, `DELETE /:id/tokens/:tid`, e a política: `GET/PUT/DELETE /:id/politicas`, `GET /:id/politicas/familias` (abaixo).

## Política do agente: LIBERADO / PEDE AUTORIZAÇÃO / BLOQUEADO (PR-A)

Cada **função** do sistema é uma rota real, identificada por `MÉTODO /api/caminho/:p` (todo parâmetro vira `:p`, minúsculo, sem barra final; ex.: `GET /api/contas-pagar/:p/anexos`). A **família** é o prefixo (`/api/contas-pagar`; em PCP, `/api/pcp/itens`). O catálogo (`services/agenteCatalogoRotas.js`, ~1280 funções) é montado uma vez, na 1ª requisição de agente, lendo as rotas registradas no Express — por isso **função/rota nova nasce BLOQUEADA** e só passa a valer depois de alguém decidir. Rota com regex no caminho (não dá para normalizar) fica sempre BLOQUEADA. URL que o catálogo não conhece → BLOQUEADO. URL que casa com mais de uma função vale a **mais restritiva**.

**Níveis**
- `LIBERADO` — passa (a permissão do vendedor-agente ainda vale dentro da rota: pode dar 200 ou o 403 de permissão).
- `PEDE` — exige autorização do dono: o sistema **NÃO executa**; guarda o pedido e responde **202** `AGENTE_PEDE_AUTORIZACAO` (fila de solicitações, seção abaixo). Toda escrita (POST/PUT/PATCH/DELETE) em família do seed resolve como `PEDE`.
- `BLOQUEADO` — 403 `AGENTE_BLOQUEADO` com `{ nivel, chave, fixo, orientacao }`.

**Ordem de resolução** (`services/agentePoliticaService.js`): bloqueio fixo → sempre liberado → override do dono `FUNCAO` → override do dono `FAMILIA` → seed (padrão) → BLOQUEADO.

**Bloqueios FIXOS** (nem override do dono libera; a API recusa com 422; checados na chave E no caminho cru): `/api/agentes*`, `/api/admin*` (inclui admin-exec), `/api/vendedores*`, `/api/migrations*`, `/api/config*` (inclui config-notas e config-gcal), `/api/notas-fiscais*` (emissão NF-e), `/api/asaas*`, `/api/whatsapp-clientes*`, `/api/mensagens-agendadas*`, `/api/cobranca*`, `/api/cobrancas-rota*`, `/api/impressao*`, `/api/copiloto*`, `/api/ponto-publico*`, `/api/curriculos*` (envio público do candidato), `/api/funcionarios*`, `/api/comissoes*`, `/api/ia-uso*`, `/api/ia-logs*`, `/api/visitors*`, `/api/diarios*`, `/api/gps-clientes*`, `/api/auth/*` (exceto `GET /api/auth/me`) e, em notas recebidas, as chamadas à SEFAZ: `POST /api/notas-entrada/consultar-agora`, `/buscar-chave`, `/buscar-chave/agendar`, `/:p/manifestar`. **Sempre liberado**: `GET /api/auth/me` e `GET /api/agente/v1/**`.

**RH (12/2026):** `/api/rh/*` (funcionários, ponto e currículos) **saiu do bloqueio por prefixo** e virou dois módulos da matriz — `rh_funcionarios` (`/api/rh/funcionarios` + `/api/rh/ponto`; permissões-base `Pode_Ver_Ponto` / `Pode_Editar_Ponto`) e `rh_curriculos` (`/api/rh/curriculos`; `Pode_Ver_RH` / `Pode_Editar_RH` / `Pode_Excluir_RH`). **Leitura LIBERADA** (inclusive saúde: cid, observações de atestado/exame, resultado), **toda escrita PEDE** (fila de Solicitações, sempre — mesmo com célula em SIM). Continuam **bloqueados fixos** (nem pedindo; `BLOQUEIO_RH` em `config/agentePoliticaPadrao.js`): `PUT .../funcionarios/:id/senha`, `POST .../gerar-link`, `POST .../foto`, `POST|DELETE .../funcionarios/:id/documentos[/:id]`, qualquer `.../funcionarios/:id/(exames|atestados)/:id` (inclusive o DELETE) e `GET .../curriculos/:id/whatsapp` (o GET grava status e tenta WhatsApp). **Exceção desde 02/12/2026:** `POST .../funcionarios/:id/exames` e `POST .../funcionarios/:id/atestados` (sem id no fim) **saíram do bloqueio fixo e viram PEDE com arquivo**: o agente envia `multipart/form-data` com o campo `arquivo` (PDF, JPG, PNG ou WEBP, até 15 MB — o tipo é conferido pelo conteúdo, o arquivo é **obrigatório**) mais os campos de texto (exame: `tipo`, `data`, `validade`, `resultado`, `obs`; atestado: `dataInicio` ou `data`, `dias`, `cid`, `obs`; campo vazio assume o padrão da tela — exame PERIODICO/hoje, atestado hoje/1 dia — e valor inválido volta 422 com `campos`). A chamada **não executa**: guarda o pedido numa quarentena (`backend/uploads/agente-solicitacoes/`, nunca servida por `/uploads`) e responde `202 AGENTE_PEDE_AUTORIZACAO` com o campo aditivo `anexo {nome, tamanho, mime}`; o dono vê o arquivo em `GET /api/agentes/solicitacoes/:id/arquivo` (só admin) e, ao autorizar, o sistema reemite o multipart por loopback e a rota real grava em `uploads/funcionarios/<id>/`. A cópia da quarentena é apagada ao recusar/expirar/autorizar/dar erro (`ERRO_INDETERMINADO` guarda 7 dias, para o "Repetir"). Pedido com arquivo é limitado a 20 em espera (e 300 MB) por agente — acima disso `429 AGENTE_SOLICITACOES_EXCESSO`. Essas duas funções nunca podem ser liberadas direto (nem por exceção do dono). **Arquivo acima de 16 MB:** o servidor recusa pelo `Content-Length` (422) e **fecha a conexão sem ler o corpo**; um cliente que não usa `Expect: 100-continue` pode receber `Broken pipe`/`ECONNRESET` em vez do 422 — **erro de conexão no envio pode ser arquivo grande demais** (o limite do arquivo é 15 MB). Se o envio for interrompido no meio, o arquivo parcial é descartado. Leitura para o agente nunca devolve credencial: `pontoToken` (link público do ponto) e `senhaHash` saem de `GET /funcionarios` e `/funcionarios/:id`; `acessoCodigo*` sai do currículo, e `GET /curriculos/:id` do agente **não** registra acesso nem muda a situação Novo→Em Análise. Passo operacional depois do deploy: as células `rh_*` nascem em **NÃO** (célula sem linha = NÃO); rodar o seed da matriz (`POST /api/admin-exec/agente-matriz-seed?confirmar=1`, só grava as células que faltam e não desfaz ajustes do dono — evitar o botão "Aplicar regra padrão" da tela, que reescreve o rascunho de todos os módulos; se usar, conferir antes de Salvar) e conceder ao usuário do agente `Pode_Ver_Ponto`, `Pode_Editar_Ponto`, `Pode_Ver_RH`, `Pode_Editar_RH` e `Pode_Excluir_RH`.

**Seed (padrão) deste PR — só LEITURA**: todo `GET` das famílias `contas-pagar` (inclui anexos e `/api/anexos/:p/arquivo`), `contas-receber`, `fornecedores`, `notas-entrada`, `financeiro-gerencial`, `conciliacao-bancaria`, `contas-financeiras`, `categorias-estoque`, `pcp/itens`, `pcp/receitas`, `pcp/estoque`, `produtos`, `estoque`, `pedidos`, `clientes`, `indicadores-gestao`, `dashboards`, `caixa`, `embarques`, `entregas`, `contabilidade`; mais as duas prévias que não gravam: `POST /api/contas-pagar/avaliar-custo` e `POST /api/notas-entrada/:p/avaliar-custo`. **Ficam de fora (BLOQUEADOS por padrão; só override `FUNCAO` explícito libera — override de FAMILIA nunca abre estas)** (`EXCECOES_LEITURA` em `config/agentePoliticaPadrao.js`):
- *pesado*: `GET /api/contabilidade/pacote-mes`, `/notas-entrada-zip`;
- *grava*: `GET /api/caixa/resumo` (cria o caixa do dia), `GET /api/caixa/conferencia-dinheiro/config` e `/autorizadores` (semeiam a configuração padrão na 1ª leitura), `GET /api/pedidos/:p/danfe` (baixa XML da Focus/CA e grava em disco), `GET /api/financeiro-gerencial/categorias-despesa` e `/grupos-dre` (semeiam/ajustam dados);
- *externo*: `GET /api/pedidos/:p/cobrancas-ca` (Conta Azul), `GET /api/pedidos/:p/nota-fiscal` (Conta Azul até 12x **e** grava cache `nfeChave/nfeNumero`), `GET /api/clientes/consulta-cnpj/:p` (BrasilAPI/CNPJá + SEFAZ), `GET /api/clientes/:p/endereco-historico/:p/geocode` e `GET /api/embarques/mapa` (geocodificação de endereços de clientes em serviço externo);
- *sensível*: `GET /api/caixa/audit-logs` (devolve as últimas 50 ações de todo o sistema).

**Liberados que "gravam por idempotência (1 linha)"**: `GET /api/contas-pagar/:p/anexos` cria, se faltar, o espelho do PDF legado como anexo (1 linha, a mesma coisa que a tela humana faz ao abrir). **Liberados que "leem do Conta Azul, igual à tela humana"** (só consulta, sem efeito; só quando há token do CA): `GET /api/financeiro-gerencial/por-conta` e `/dashboard`, `GET /api/contas-pagar/categorias` e `/opcoes-baixa`, `GET /api/contas-receber/contas-financeiras`, `GET /api/conciliacao-bancaria/opcoes-despesa`.

Qualquer outra família (kitfesta, delivery, tarefas, checklists-veiculo, veículos, leads, despesas, devoluções…) → BLOQUEADA. **Nenhuma escrita é LIBERADA neste PR.**

**Como o dono muda por API** (só admin humano; token de agente → 403; todo PUT/DELETE grava `AuditLog` `AGENTE_POLITICA_ALTERADA` com antes→depois; o cache de overrides do agente — TTL 15 s — é invalidado na hora):

```bash
# catálogo mesclado (filtros: familia, nivel, semRegra=1, q, pagina, porPagina<=200)
curl -s -H "Authorization: Bearer $JWT_ADMIN" "$URL/api/agentes/$AGENTE_ID/politicas?familia=/api/pedidos&nivel=LIBERADO"
#   itens: { chave, metodo, exemplo, familia, rotulo, nivelEfetivo, origem: fixo|override|seed|padrao, fixo, [motivo, atualizadoPorNome] }
# contagem por família e nível
curl -s -H "Authorization: Bearer $JWT_ADMIN" "$URL/api/agentes/$AGENTE_ID/politicas/familias"
# mudar uma função (escopo FUNCAO) ou uma família inteira (escopo FAMILIA)
curl -s -X PUT -H "Authorization: Bearer $JWT_ADMIN" -H 'Content-Type: application/json' "$URL/api/agentes/$AGENTE_ID/politicas" \
  -d '{"escopo":"FUNCAO","chave":"GET /api/pedidos/:p/danfe","nivel":"LIBERADO","motivo":"preciso conferir DANFE"}'
# voltar ao padrão
curl -s -X DELETE -H "Authorization: Bearer $JWT_ADMIN" -H 'Content-Type: application/json' "$URL/api/agentes/$AGENTE_ID/politicas" \
  -d '{"escopo":"FUNCAO","chave":"GET /api/pedidos/:p/danfe"}'
```
Regras da API: `422` ao tentar `LIBERADO`/`PEDE` em bloqueio fixo (ou mudar o sempre-liberado); `422` ao tentar `LIBERADO` em função de **escrita** (só depois do PR de escrita); `422` para chave que não existe no catálogo. Override `FAMILIA` = `LIBERADO` só vale para leitura e não abre as exceções acima. Linha inválida no banco é ignorada pelo resolver.

**Auditoria `AGENTE_REQUISICAO`**: toda **negação** do agente vira uma linha no `audit_logs` (detalhes: `reqId` — o mesmo do header `X-Request-Id` —, método, caminho sem query, chave, nível, fixo, status, ms, `tokenPrefixo`, ip; nunca token/hash/cabeçalhos). Repetição igual (mesmo agente+chave+status) na janela de 60 s grava 1 linha + 1 linha-resumo com `repeticoes`. Leitura liberada não é gravada (o uso já é contado em `agente_tokens`).

**Limites e fail-safes do resolver/auditoria**: caminho com mais de 300 caracteres → BLOQUEADO antes do memo (nada de memória/auditoria inchando); o memo é LRU (descarta ~10% dos mais antigos ao encher, nunca zera); se o catálogo tiver rota com **regex no caminho**, toda URL sob o prefixo literal dela é BLOQUEADA (hoje há 0 dessas); cache de política "stale" (banco de políticas fora) vale no máximo **5 min**, depois 503 `AGENTE_POLITICA_INDISPONIVEL` (fail-closed; `/auth/me`, `/agente/v1/*` e os bloqueios fixos não dependem desse banco). Auditoria `AGENTE_REQUISICAO`: dedupe por agente+**método+família**+status (URLs diferentes da mesma família não viram uma linha por tentativa) e teto de **30 linhas por agente por minuto** — acima disso só um contador em memória e 1 linha-resumo (`motivo:'teto_por_minuto'`, `suprimidas`) quando a janela fecha.

**Token na URL**: `cah_ag_` em QUALQUER parte da URL (caminho ou query, mesmo codificado/em maiúsculas) → 400 `TOKEN_NA_URL`, sem ecoar o valor (vale para qualquer requisição que passe pelo `authMiddleware`).

**Rotas que chamam o `authMiddleware` com um `res` falso** (hoje só `services/comoFazerAuthService.js`): o ramo do agente só usa `status`/`json` e `setHeaderSeguro` (nunca lança se o `res` não tem `set`); o proxy do Como Fazer repassa `set/setHeader/on/statusCode` ao `res` de verdade. Agente nessas rotas → 403 `NAO_AUTENTICADO` (formato do módulo), nunca 500.

**Defesa em profundidade**: o `authMiddleware` roda a requisição do agente dentro de um contexto (`utils/agenteContexto.js`, AsyncLocalStorage). `botWhatsappService.enviar`, `focusNfeEmissaoService` (emitirVenda/emitirDevolucao/emitirDevolucaoBonificacao), `focusNfeService` (emitir/cancelar), `sefazDfeService` (manifestar/executarCiclo/buscarPorChave/manifestarCiencia) `sefazDfeService.processarBuscasAgendadas`, `focusNfeService` (cartaCorrecao/enviarEmail também), `botWhatsappService` (enviarEmPartes/processarFila), `emailService` (enviar/testarConexao), `asaasService` (ensureCustomer, cancelar*, marcarRecebida, criarBoletoParcela, registrarWebhook, salvarConfig, criarPixPedidoInterno), `googleCalendarService` (criar/atualizar/removerEvento), `googleDriveService.salvarXmlNota` e `consultaCnpjService.consultarIeSefaz` chamam `assertNaoAgente()` e **lançam** se for requisição de agente. Requisição humana, worker e script não têm contexto → comportamento idêntico ao de antes.

`GET /api/agente/v1/meu-acesso` mantém todos os campos antigos e acrescenta `politica: { liberado, pede, bloqueado, familias: [{ familia, liberado, pede, bloqueado }] }` (resumo, sem listar as ~1280 rotas) e `observacao`.

Limitação conhecida: o cache de overrides é em memória por instância (o backend roda em 1 instância no EasyPanel); com mais de uma, a mudança do dono pode levar até 15 s para valer nas outras.

## Fila de SOLICITAÇÕES: PEDE → 202 → o dono autoriza (PR-B)

**O que o agente vê.** Função com política `PEDE` (toda escrita das famílias do seed) NÃO executa. O `authMiddleware` guarda o pedido (tabela `agente_solicitacoes`, model `AgenteSolicitacao`) e responde **202**:

```json
{ "codigo": "AGENTE_PEDE_AUTORIZACAO", "status": "PENDENTE", "solicitacaoId": "<uuid>", "resumo": "Criar conta a pagar — Luz de novembro · R$ 100,00",
  "rotulo": "Criar conta a pagar", "motivoPede": null, "descricao": { "versao": 1, "titulo": "...", "linhas": [{ "rotulo": "...", "valor": "..." }], "total": null, "itens": [], "itensRestantes": 0, "alerta": null, "origem": "especifica" },
  "consulta": "/api/agente/v1/solicitacoes/<uuid>", "expiraEm": "<+72 h>", "duplicada": false, "orientacao": "..." }
```
- **Descrição legível (aditivo, v1.x)**: `rotulo` (nome da função em português simples — toda função de escrita classificada tem um; nunca `POST /api/...`), `resumo` (frase humana `"<Rótulo> — <identificação>"`), `motivoPede` (frase com o motivo de a função pedir autorização — a guarda de segurança ou "função que sempre pede"; `null` no PEDE comum) e `descricao` (resumo estruturado: `titulo`, `resumoCurto`, `linhas[{rotulo,valor}]` já formatadas em R$/dd-mm-aaaa, `total`, `itens` até 5 + `itensRestantes`, `alerta`, `origem` = `especifica|generica|antiga`). Formato completo e exemplos: `docs/contrato-descricao-solicitacao.md`. Montada na criação a partir do corpo e — **somente se a matriz está ativa e a célula `ver` do módulo da função está em SIM para o agente** — de leituras curtas no banco (ids viram nomes), **antes** da transação; sem `ver` o agente recebe só a descrição genérica do próprio corpo (`origem:"generica"`, nenhuma leitura), e o administrador vê a completa calculada na hora; qualquer erro cai numa descrição genérica (o pedido nunca falha por isso). Pedido antigo (sem a coluna `descricao`/`motivo_pede`) ganha `descricao` montada na leitura (`origem:"antiga"`) e tem o "[Pede por segurança: …]" do `resumo` movido para `motivoPede`. **Mudança de formato**: o `resumo` de pedido NOVO não traz mais o motivo entre colchetes (campo próprio `motivoPede`); consumidor que lia o texto entre colchetes deve ler `motivoPede` (o 202 já trazia `motivoGuarda`, que continua).
- Pedido idêntico (mesmo agente + função + caminho + query + corpo) enquanto PENDENTE → devolve a mesma solicitação com `duplicada:true` (não cria outra). A criação roda numa transação (timeout 20 s) com `pg_advisory_xact_lock` por agente: dois pedidos simultâneos viram UMA solicitação e o teto de 200 não estoura por corrida.
- `422 AGENTE_SOLICITACAO_INVALIDA` (nada guardado, nada executado): multipart/arquivo, corpo > 100 KB, corpo que não é JSON, corpo/query contendo um token `cah_ag_`, método fora de GET/POST/PUT/PATCH/DELETE, e **corpo que excede os limites de exibição** (500 itens por lista, 500 campos por objeto, 2000 caracteres por texto, 8 níveis: "corpo grande demais para o dono revisar" — o que o dono vê é exatamente o que será executado; o item traz `bodyTruncado:false` sempre). **Limitação v1: sem anexos/multipart** (ex.: `POST /api/contas-pagar/:id/pdf` e `/anexos` não entram na fila) e **sem agrupamento** (cada chamada é uma solicitação).
- `429 AGENTE_SOLICITACOES_EXCESSO`: 200 pendentes do mesmo agente. O limite por minuto do token vale como sempre.
- Leitura, LIBERADO e BLOQUEADO não mudam. O 403 `AGENTE_PEDE_AUTORIZACAO` da versão anterior **não existe mais**: PEDE agora é 202.

**Como o agente acompanha** (rotas sempre liberadas, só do PRÓPRIO agente; o corpo completo não volta):
- `GET /api/agente/v1/solicitacoes?status=&page=&limit=` → `{ page, limit, total, data:[...] }`
- `GET /api/agente/v1/solicitacoes/:id` → `{ id, status, resumo, rotulo, motivoPede, descricao, resultadoStatus, resultado, idsResultado, decididoPorNome, observacaoDecisao, createdAt, expiraEm }`
- `GET /api/agente/v1/meu-acesso` ganhou `solicitacoes: { pendentes: N }` (todos os campos antigos continuam).
- **Estados**: `PENDENTE` (aguarda o dono) · `EXECUTANDO` (autorizada, rodando) · `AUTORIZADA` (rota respondeu 2xx: `resultadoStatus`, `resultado` ≤ 16 KB e `idsResultado`) · `RECUSADA` (nada foi executado; `observacaoDecisao`) · `ERRO` (autorizada, mas a rota recusou com 4xx/5xx: a mensagem está em `resultado.error`; corrija e peça de novo) · `ERRO_INDETERMINADO` (queda/timeout no meio: **não se sabe** se executou; o dono confere e decide repetir) · `EXPIRADA` (ninguém decidiu em 72 h; nada foi executado).
- `idsResultado`: campos `id`, `*Id` e `numero` da resposta, até 2 níveis, no máximo 20, chave = caminho pontuado (`id`, `conta.id`, `numero`). **Dependência encadeada** (fornecedor novo → conta): v1 é sequencial — o agente pede o fornecedor, consulta a solicitação até `AUTORIZADA` e usa `idsResultado.id` no pedido seguinte.

**Como o dono decide** (só admin humano; agente → 403 bloqueio fixo; JWT não-admin → 403; sem token → 401). Declaradas ANTES das rotas `/:id` do router:
- `GET /api/agentes/solicitacoes?status=&agenteId=&page=&limit=` → `{ page, limit, total, data:[item] }` (lê expira as PENDENTES vencidas na hora); `GET /api/agentes/solicitacoes/contagem` → `{ pendentes, comErro }` (comErro = ERRO_INDETERMINADO + ERRO dos últimos 7 dias); `GET /api/agentes/solicitacoes/:id`.
- `POST /api/agentes/solicitacoes/:id/autorizar` `{ confirmarMudanca?: bool }` — **executa** e responde o item já com o resultado. Duplo clique → o 2º recebe 409 `SOLICITACAO_JA_DECIDIDA` (a reivindicação é um `updateMany ... where status='PENDENTE'` atômico).
- `POST .../recusar` `{ observacao ≤ 500 }` — RECUSADA, não executa.
- `POST .../repetir` `{ confirmarRepeticao:true }` — só `ERRO_INDETERMINADO`, só **≥ 5 min depois do início da execução anterior** (ela pode ainda estar rodando) e só com a confirmação. Cedo demais → 409 `REPETIR_MUITO_CEDO` `{ liberaEm, aviso }`; sem confirmar → 409 `CONFIRMAR_REPETICAO` `{ aviso, destino:{rota,rotulo}|null, antes }`. O item traz `repetirLiberaEm` (ISO; só em ERRO_INDETERMINADO) para a UI desabilitar o botão antes do clique, e o AuditLog `DECIDIDA` do repetir inclui `mensagemAnterior`. O `aviso` diz que as rotas ainda não leem `Idempotency-Key` e que repetir uma CRIAÇÃO pode duplicar (conferir a tela de destino). Ao reivindicar, `resultado`/`idsResultado`/`resultadoStatus` da tentativa anterior são limpos e quem repetiu fica em `repetidoPorId/Nome/Em` (a decisão original em `decididoPor*` não muda).
- Item: `{ id, agenteId, agenteNome, metodo, caminho, chave, rotulo, resumo, motivoPede, descricao, body (REDIGIDO), status, expiraEm, createdAt, decididoPorNome, decididoEm, observacaoDecisao, resultadoStatus, resultado, idsResultado, telaDestino:{rota,rotulo}|null, antes, mudouDesdePedido, query, bodyTruncado, possivelDuplicata, repetidoPorNome, repetidoEm, [agora], [mensagemErro] }`. `query` = a query string redigida (sem `?`, campos sensíveis ocultos; também entra no `resumo`) ou null. `possivelDuplicata:true` = existe outra solicitação idêntica (mesmo agente+função+caminho+corpo) PENDENTE ou AUTORIZADA nas últimas 24 h (só calculado para PENDENTE). `body`/`resultado` saem sem campos `senha|password|token|secret|authorization|apiKey|credencial|cookie` (viram `[oculto]`) e sem qualquer texto com `cah_ag_`; o corpo ORIGINAL fica guardado só para a execução.
- **"Antes"** (`config/agenteAntes.js`): para cancelar/estornar/baixar de contas a pagar e `PUT` de conta, o pedido guarda uma foto do alvo (status, valor, atualizadoEm). Se mudou até o dono autorizar, `autorizar` responde **409 `MUDOU_DESDE_O_PEDIDO`** com `{ mudouDesdePedido:true, antes, depois }` e só executa com `confirmarMudanca:true`. A lista/item mostra `mudouDesdePedido` (e `agora`) para PENDENTE.
- Se a política da função virou `BLOQUEADO` depois do pedido: `autorizar` marca a solicitação RECUSADA (decidida por "Sistema (política mudou)") e responde 409 `AGENTE_POLITICA_BLOQUEADA`; nada executa.
- **Selo/pendências**: bloco `solicitacoes_luke` em `GET /api/pendencias` (só para admin humano) e `GET /api/agentes/solicitacoes/contagem` para o selo do menu.

**Como a execução funciona (loopback + ticket de uso único).** `autorizar` faz uma chamada HTTP para `127.0.0.1:<porta real do servidor>` (a porta da própria conexão que chegou; `AGENTE_LOOPBACK_PORT` sobrescreve), **fora de qualquer `$transaction`**, pelo pipeline real do Express — mesmas validações, permissões e histórico das telas (o efeito aparece como "Luke (agente)"). A credencial é um **ticket** `Authorization: Bearer cah_ag_exec_<32 bytes base64url>`: só o SHA-256 vai para `execHash`; vale **uma vez**, para **este método + caminho + query exatos**, por **2 minutos**, e **só de conexão local** (endereço remoto 127.0.0.1/::1 **e sem** `X-Forwarded-For`, `Forwarded` ou `X-Real-IP` — a chamada local legítima nunca os envia; com eles → 401). No ramo do ticket o `authMiddleware` carrega o vendedor-agente do banco (permissões VIVAS, ativo, agente, nunca admin); **só o PEDE da função passa** — bloqueio fixo, `BLOQUEADO`, permissões do vendedor e `assertNaoAgente` (WhatsApp, NF-e, SEFAZ…) continuam valendo. Headers enviados: `Idempotency-Key: sol-<id>` e `X-Agente-Solicitacao: <id>`.
- Resposta 2xx → `AUTORIZADA`; 4xx/5xx → `ERRO` (em 5xx a mensagem avisa "a rota pode ter executado parcialmente: confira a tela de destino antes de pedir de novo"); sem conexão com o servidor (nunca chegou) → `ERRO`; queda/timeout (90 s) no meio → `ERRO_INDETERMINADO`. **Nunca reexecuta sozinho.** `repetir` reexecuta com a MESMA `Idempotency-Key` e ticket novo. **Atenção:** as rotas do sistema ainda NÃO leem `Idempotency-Key`, então repetir uma criação pode duplicar — o dono precisa conferir a tela de destino antes.
- **Token revogado ou rotacionado** (`DELETE /api/agentes/:id/tokens/:tid`, `admin-exec/agente-token-revogar` e `agente-token-rotacionar` com confirmar, quando algum token é de fato revogado): **todas** as solicitações PENDENTES **do agente** (não só as feitas com aquele token, mesmo que ele tenha outros tokens válidos) são recusadas na hora (`RECUSADA`, "Token do agente revogado/rotacionado — todos os pedidos pendentes DO AGENTE foram recusados", AuditLog `AGENTE_SOLICITACOES_RECUSADAS_AUTO`) e a resposta traz `recusadasAutomaticamente:N`. As `EXECUTANDO` em andamento não são afetadas.
- Varredura no `workers/scheduler.js` (5 min, só banco, vale para várias instâncias): `PENDENTE` vencida → `EXPIRADA`; `EXECUTANDO` há > 5 min → `ERRO_INDETERMINADO`.
- Auditoria (`audit_logs`): `AGENTE_REQUISICAO` (como antes, agora com status 202), `AGENTE_SOLICITACAO_CRIADA`, `AGENTE_SOLICITACAO_DECIDIDA` (decisão + quem decidiu) e `AGENTE_SOLICITACAO_EXECUTADA` (estado final). Nunca token, ticket, hash nem corpo.
- Logs: o logger global mascara também o VALOR de parâmetros de query `senha|password|passwd|token|secret|authorization|api_key` (`?token=***`), além de `mt=` e `cah_ag_`.
- Ticket na URL → 400 `TOKEN_NA_URL` como qualquer `cah_ag_`. Pedido de função de WhatsApp/NF-e/SEFAZ continua impossível: são bloqueios fixos.

## MATRIZ de permissões da API: módulo × ação (D1)

O dono decide, por **módulo** e por **ação**, o que o agente pode fazer: **NÃO**, **PEDE AUTORIZAÇÃO** ou **SIM**.
Em código ficam só os bloqueios fixos e as guardas de segurança.

> **Sem o marcador de ativação nada muda.** A matriz só vale para um agente depois do seed
> (`agente-matriz-seed`) ou de um `PUT .../matriz` com `ativar: true`. Até lá, tudo o que está descrito nas
> seções PR-A e PR-B acima continua valendo, linha por linha.

### Onde mora

Na tabela `agente_politicas` (a mesma das exceções) — **nunca** em `Vendedor.permissoes` ("copiar permissões",
"restaurar versão" e o `agente-criar` apagariam a matriz sem erro):

| escopo | chave | nivel |
|---|---|---|
| `MODULO` | `<modulo>.<acao>` (ex.: `contas_pagar.criar`) | `LIBERADO` (= SIM) · `PEDE` · `BLOQUEADO` (= NÃO) |
| `MATRIZ` | `ativa` | `LIBERADO` — é o **marcador**: existe = a matriz vale para o agente |
| `FUNCAO` | `MÉTODO /api/caminho/:p` | exceção do dono; **vence a célula** |
| `FAMILIA` | `/api/familia` | **ignorada** enquanto a matriz estiver ativa |

Ações: `ver`, `criar`, `editar`, `excluir`, `estornar`, `baixar`. Módulos (14): `contas_pagar`, `notas_recebidas`,
`contas_receber`, `caixa`, `conciliacao`, `dre_categorias`, `contabilidade`, `indicadores`, `cadastros`, `produtos`,
`estoque`, `pcp`, `pedidos`, `expedicao` — definidos em `backend/config/agenteModulos.js` (famílias de rota de cada
um e as permissões "humanas" que a rota exige). Célula sem nenhuma função é "não se aplica" ("—") e não é gravável —
ex.: `contas_receber.criar` e `contas_receber.editar` (a única criação da família é `admin/sincronizar`, só de
administrador, e não há função de editar).

Qual ação cada função de **escrita** é: `backend/config/agenteClassificacao.js` (fonte: `docs/agente-classificacao-escrita.md`).
`GET` de família com módulo vale `ver` (as exceções de leitura que gravam/chamam serviço externo continuam fora).

### Ordem de decisão (com a matriz ativa)

1. caminho tortuoso → **403** `AGENTE_BLOQUEADO`
2. bloqueio fixo (prefixo **ou** uma das 13 rotas de envio/consulta externa) → **403** `AGENTE_BLOQUEADO`, `fixo: true`
3. sempre liberado (`GET /api/auth/me`, `GET /api/agente/v1/*`)
4. rota com regex no caminho, rota desconhecida ou família sem módulo → **403** `AGENTE_BLOQUEADO`
5. função só de administrador → **403** `AGENTE_SO_ADMIN` (não vira solicitação: o agente nunca é admin)
6. exceção por FUNÇÃO do dono
7. célula da matriz:
   - **NÃO** → **403** `AGENTE_SEM_PERMISSAO` com `{ modulo, acao }`
   - **PEDE** → fila de solicitações (**202**, igual ao PR-B)
   - **SIM** (escrita) → exige `Idempotency-Key` e **consulta a chave** (repetição de algo já feito devolve a resposta
     guardada, sem passar pelas guardas) → guardas (podem **rebaixar para PEDE**; nada fica reservado) → reserva a chave → executa

URL que casa com mais de uma função continua valendo a **mais restritiva**. Célula sem linha = NÃO.

**Contrato do 403:** os três códigos trazem `nivel: "BLOQUEADO"` no corpo, como antes. Muda só `codigo`
(`AGENTE_BLOQUEADO` → `AGENTE_SEM_PERMISSAO` quando é a célula que nega; `AGENTE_SO_ADMIN` quando é função de
administrador) e entram `modulo`/`acao`. Cliente que olha `nivel` não precisa mudar nada.

**Rota de escrita nova** (ainda não classificada): nasce em **PEDE** se `editar` do módulo não for NÃO; senão 403.
Nunca nasce em SIM. O teste `tests/agenteClassificacao.test.js` falha listando a chave até alguém classificar.

### Bloqueios fixos por chave (13) — só com a matriz ativa

`POST /api/contas-pagar/:p/reenviar-ca` · `POST /api/conciliacao-bancaria/sincronizar-asaas` ·
`POST /api/conciliacao-bancaria/identificar-debitos-ca` · `POST /api/contas-receber/:p/sync-ca` ·
`POST /api/contas-receber/sync-ca/todas` · `POST /api/estoque/sync-produto/:p` ·
`POST /api/pedidos/:p/enviar-whatsapp` · `POST /api/pedidos/:p/consultar-ca` · `POST /api/pedidos/imprimir-lote` ·
`POST /api/pedidos/imprimir-lote/checar` · `POST /api/pedidos/imprimir-lote/checar-pedido` ·
`POST /api/embarques/sugerir-divisao` · `POST /api/embarques/estimar-rotas`

Nem exceção do dono libera. (Sem a matriz essas rotas seguem como PEDE; o efeito externo já é cortado por `assertNaoAgente`.)

### Só de administrador (403 `AGENTE_SO_ADMIN`)

`PUT /api/caixa/conferencia-dinheiro/config` · `POST /api/caixa/reabrir-pendentes` ·
`POST /api/contas-receber/admin/sincronizar` · `POST /api/estoque/produto/:p/recalcular` ·
`PATCH /api/categorias-estoque/:p` · `PUT /api/indicadores-gestao/config` · `PUT /api/indicadores-gestao/metas` ·
`POST /api/pedidos/avisos-pagamento-apos-quitacao/:p/ciente`

### Guardas: quando um SIM vira pedido de autorização

O servidor não confia em "confirmo que não é duplicata" vindo de um agente: na dúvida a chamada vai para a fila
(**202**, com o campo `motivoGuarda`; o motivo agora vai no campo próprio `motivoPede` — frase pronta — e NÃO mais colado no `resumo`). `backend/config/agenteGuardas.js`.

| Situação | Onde |
|---|---|
| `pago: true` ou `dataPagamento` (lançar já pago é dar baixa) | `POST /contas-pagar`, `.../gerar-conta` |
| Categoria fora da DRE, ou que não existe (seria criada por texto livre) | `POST /contas-pagar`, `.../gerar-conta` |
| `confirmarCustoForaDaCurva` no corpo (confirmar custo fora da curva é decisão de pessoa) | **qualquer** função (`POST /contas-pagar`, `gerar-conta`, `PUT /contas-pagar/:p/itens`, `corrigir-entrada-estoque`...) |
| Despesa com `itens` (dá entrada no estoque e muda o custo sem nota) | `POST /contas-pagar` |
| Suspeita de duplicata (mesmo fornecedor + nº do documento, ou parcela de mesmo valor e vencimento) | `POST /contas-pagar` |
| Nota manual sem CNPJ, ou com mesmo número / mesmo valor de outra do fornecedor | `POST /notas-entrada/lancar-manual` |
| Fornecedor sem CNPJ/CPF; cliente sem CPF/CNPJ | `POST /fornecedores`, `POST /clientes` |
| Produto com `estoqueInicial` ou `valorVenda` | `POST /produtos` |
| Receita sem `status: "rascunho"` | `POST /pcp/receitas` |
| Item de PCP com nome que já existe; lote acima de 20 itens | `POST /pcp/itens`, `.../importar-lote` |
| **Sempre pede**, mesmo com `criar = SIM` | `registrar-entrada`, `despesas-lote`, `:p/criar-despesa` (desde a E6 lança a despesa já paga **e concilia** a linha do extrato; repetir dá 409), `:p/criar-receita` (cadastra a receita já recebida **e concilia** a entrada do extrato; repetir dá 409), `por-conta/ajuste`, `grupos-dre`, `receitas/:p/clonar` |
| `forcar` na importação de extrato | recusado com **422** `AGENTE_GUARDA` dentro da rota (o upload não entra na fila) |

Se o banco falhar na hora de conferir, a chamada **vira pedido** (fecha, não libera). Na execução de um pedido já
autorizado as guardas não rodam de novo — o dono já viu o motivo.

### Idempotência das escritas (`Idempotency-Key`)

Vale para **toda escrita** feita **direto** pelo agente com a célula (ou exceção) em **SIM** — criar, e também
editar/excluir/estornar/baixar quando o dono liberar. Não vale para leitura, para o que vai para a fila (PEDE) nem
para a execução de solicitação autorizada.

| Situação | Resposta |
|---|---|
| Sem o header (ou inválido: 8 a 200 caracteres visíveis, sem espaço) | **400** `AGENTE_IDEMPOTENCIA_OBRIGATORIA` — nada executa |
| Mesma chave + mesmo pedido, já concluído | a **resposta guardada**, com o header `Idempotent-Replay: true` — a rota não roda e as guardas não são reavaliadas |
| Mesma chave + pedido diferente (função, caminho, query ou corpo) | **422** `AGENTE_IDEMPOTENCIA_CONFLITO` |
| Mesma chave ainda em andamento | **409** `AGENTE_IDEMPOTENCIA_EM_ANDAMENTO` |
| Desfecho incerto: a rota respondeu **5xx**, ou está em andamento há mais de 10 min (o servidor caiu no meio) | **409** `AGENTE_IDEMPOTENCIA_INDETERMINADA` — conferir pela leitura; só se NÃO foi feito, usar chave nova |

- **A chave é consultada antes das guardas.** O retry de uma criação que deu certo devolve o replay mesmo que a guarda
  de duplicata agora enxergue o registro criado pela própria 1ª chamada. Chave **nova** com o mesmo conteúdo, aí sim,
  é tratada como suspeita de duplicata (202).
- Guarda que rebaixa para PEDE **não reserva** a chave.
- O desfecho é gravado **quando a rota responde**, não quando o cliente recebe: se a conexão cair, a chave não fica presa.
- A rota recusou com **4xx** → a chave é solta (dá para corrigir o corpo e repetir com a mesma). **5xx nunca é
  repetido como resposta**: vira indeterminada.
- Impressão digital do pedido: método + caminho + query + corpo:
  - **JSON**: o conteúdo (a ordem das chaves não importa);
  - **corpo cru (XML/texto — ex.: `importar-xml`)**: sha256 do **conteúdo**. O servidor lê o corpo (até 25 MB) antes de
    decidir, com ou sem `Content-Length` (`Transfer-Encoding: chunked` funciona). Mesma chave + XML diferente, ainda
    que com o mesmo número de bytes, dá **422**. Corpo comprimido (`Content-Encoding`) é recusado com **415**
    `AGENTE_IDEMPOTENCIA_CORPO`;
  - **upload (multipart — ex.: extrato, anexo)**: tipo + **tamanho** do envio (o arquivo só é lido dentro da rota).
    Sem `Content-Length` → **411** `AGENTE_IDEMPOTENCIA_SEM_TAMANHO`. **Limitação conhecida:** dois arquivos
    diferentes com exatamente o mesmo número de bytes, enviados com a **mesma** chave na mesma rota, são tratados
    como o mesmo pedido (o segundo recebe o replay do primeiro). Use sempre uma chave nova por arquivo.
- Tabela `agente_idempotencia` (`status`: `EM_ANDAMENTO` | `CONCLUIDA` | `INDETERMINADA`); linhas com mais de 30 dias
  são apagadas 1x por dia pelo scheduler.

```bash
curl -s -X POST "$BASE/api/contas-pagar" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -H "Idempotency-Key: $(uuidgen)" \
  -d '{"descricao":"Luz de novembro","fornecedorId":"...","categoria":"Energia","parcelas":[{"valor":100,"dataVencimento":"2026-12-10"}]}'
```

### `avisosAgente`: efeito externo que ficou para uma pessoa

Rotas que continuam na matriz mas têm um efeito externo que o agente **não dispara** (confirmação na SEFAZ, XML no
Drive, cancelamento no Asaas, WhatsApp, NF-e, Conta Azul, consulta à Receita) devolvem, na resposta de sucesso em
objeto, o campo **aditivo** `avisosAgente: ["..."]`. A operação principal é feita; o aviso diz o que uma pessoa
precisa conferir ou fazer na tela. Vale na chamada direta e no resultado da solicitação autorizada.

### `GET /api/agente/v1/meu-acesso` — campo novo `matriz`

`matriz: null` enquanto a matriz não está ativa. Ativa:
`{ ativa: true, modulos: [{ modulo, rotulo, familias, acoes: { ver: "SIM", criar: "SIM", editar: "PEDE", ... } }], legenda }`.
Os campos antigos (`politica`, `caminhosPermitidos`, `solicitacoes`, ...) não mudaram.

### Rotas do dono (só admin humano)

| Rota | O que faz |
|---|---|
| `GET /api/agentes/:id/matriz` | a matriz (células com `nivel` SIM/PEDE/NAO, `aplicavel`, nº de funções, `padrao`), `ativa`, `prontidao`, o que é sempre bloqueado e por quê, exceções por função, linhas de família ignoradas |
| `PUT /api/agentes/:id/matriz` | grava um lote: `{ celulas: [{ modulo, acao, nivel }], ativar?: true\|false }`. Tudo ou nada. `ver` só aceita SIM/NAO. Auditoria `AGENTE_MATRIZ_ALTERADA` |
| `GET /api/agentes/:id/matriz/funcoes?modulo=&acao=` | as funções dentro da célula, com o nível efetivo de cada uma |
| `POST /api/agentes/:id/permissoes-base/sincronizar` | **acrescenta** ao agente as permissões que o admin logado tem e ele não (nunca `admin` nem `Usuario_Externo`). Aditivo: não remove nem desliga nada |

**Prontidão:** a matriz não substitui o check de permissão da própria rota. Se o agente não tem a permissão "humana"
que a rota exige (ex.: `Pode_Baixar_Contas_Pagar`), a rota devolve 403 mesmo com a célula em SIM — o `GET .../matriz`
mostra em cada célula o que falta, e o `sincronizar` resolve. O agente **nunca** recebe `admin`.

### Ligar e desligar: `agente-matriz-seed` e `agente-matriz-desligar`

```bash
# 1) ver o que o seed faria (não grava nada)
curl -s -X POST "$BASE/api/admin-exec/agente-matriz-seed" -H "x-admin-secret: $ADMIN_SECRET"
# 2) gravar (o valor tem que ser exatamente 1)
curl -s -X POST "$BASE/api/admin-exec/agente-matriz-seed?confirmar=1" -H "x-admin-secret: $ADMIN_SECRET"
# rollback sem deploy: o agente volta à política antiga na hora
curl -s -X POST "$BASE/api/admin-exec/agente-matriz-desligar?confirmar=1" -H "x-admin-secret: $ADMIN_SECRET"
```

- Sem `agenteId` só funciona se existir exatamente um agente; senão `?agenteId=<id>`.
- O dry-run mostra a tabela que ficaria, as exceções por FUNÇÃO **mantidas** e as de FAMÍLIA que passam a ser **ignoradas**.
- **O seed não reabre o que o dono fechou por família.** Linha `FAMILIA = BLOQUEADO` vira **NAO** em todas as células
  do módulo daquela família; `FAMILIA = PEDE` deixa `ver` em NAO e as escritas no máximo em PEDE (nem `sobrescrever`
  desfaz). O dry-run mostra a tradução em `familiasIgnoradas[].traducao` e nas células `FECHAR_POR_FAMILIA`.
  Família restritiva **sem módulo** na matriz: `podeConfirmar: false` e o `?confirmar=1` responde **422** sem gravar.
- Regra padrão: `ver` = SIM; `criar` = SIM em contas a pagar, notas recebidas, cadastros, produtos, PCP, conciliação e
  DRE/categorias; todo o resto = PEDE. Célula que o dono já ajustou é **mantida** (`&sobrescrever=1` volta ao padrão).
- `desligar` apaga só o marcador: as células ficam guardadas.
- A mudança vale na hora nesta instância e em até 15 s nas outras (cache da política).
- Publicação: `GET /api/admin-exec/ping` → `deployMarker: "agente-matriz-2026-11-27"`.

## Logs: onde o token pode vazar (e o que controlamos)

- O token só vale no header `Authorization`. Se vier na URL, o backend responde 400 e o logger do `index.js` grava `cah_ag_***` (máscara em `utils/mascararUrlLog.js`, que decodifica a URL antes de mascarar: cobre `cah%5Fag%5F`, `CAH_AG_` e qualquer parâmetro).
- **Atenção:** o access log do proxy do EasyPanel (na frente do backend) também grava a query string e NÃO é controlável por este código. Por isso o token nunca deve ir na URL — quem integrar o agente deve usar sempre o header. Se um token aparecer numa URL, trate como vazado: revogue (`DELETE /api/agentes/:id/tokens/:tid`) e gere outro.
- Freio de falhas: 30 tokens `cah_ag_` inválidos por minuto por IP → 429 sem consultar o banco. Só conta quem manda `cah_ag_` inválido (JWT nunca conta); token que já autenticou nos últimos 5 min não é barrado pelo freio (mas continua sendo validado no banco a cada chamada).

## Criar o agente "Luke" + token SEM sessão de admin no navegador: `POST /api/admin-exec/agente-criar`

Rota de manutenção (header `x-admin-secret`, como as demais do admin-exec). Mesma lógica do roteiro de console `docs/criar-luke-console.js`, no servidor. Idempotente.

Corpo JSON: `copiarPermissoesDe` (**obrigatório**: nome exato ou id de um administrador humano ativo; recusa se não achar, se houver 2+ com o mesmo nome, se for agente ou se não tiver `admin`), `nome` (padrão `Luke (agente)`), `tokenNome` (padrão `luke-bpo`), `validadeDias` (padrão 90, máx. 365), `novoToken` (padrão false), `sobrescrever` (padrão false).

- **Sem `?confirmar=1` = DRY-RUN**: não grava nada e não devolve segredo. Mostra origem, se o agente já existe, quantas permissões seriam copiadas, quais chaves ficam ligadas, token ativo existente e avisos.
- **Com `?confirmar=1`**: cria (ou reaproveita, ignorando maiúsculas/espaços) o agente; permissões = todas as chaves da origem **exceto `admin` e `Usuario_Externo`**, **mais `Isento_Ponto: true`** (grava também a linha em `vendedor_permissoes_historico`, autor `admin-exec`); se o agente já tem permissões diferentes elas são **mantidas** (aviso) a menos que `sobrescrever:true`; gera o token só se não houver um ativo com o mesmo nome (ou se `novoToken:true`). Agente existente **inativo** → 409. Se o token falhar depois das permissões, a resposta 500 diz isso e repetir a chamada reaproveita tudo (não duplica).
- O token (`cah_ag_…`) aparece **só nessa resposta** (`"token"`; `null` se não gerou agora). Nunca vai para log, AuditLog nem dry-run. AuditLog: `AGENTE_CRIADO`, `AGENTE_TOKEN_CRIADO`, `AGENTE_CRIAR_ADMIN_EXEC` (usuarioId `admin-exec`; só ids, prefixo e quantidades).

```bash
# 1) simulação (não grava nada)
curl -s -X POST "$URL/api/admin-exec/agente-criar" -H "x-admin-secret: $ADMIN_SECRET" \
  -H 'Content-Type: application/json' -d '{"copiarPermissoesDe":"NOME EXATO DO ADMIN"}'

# 2) executar: a resposta vai para um arquivo temporário protegido (nunca para o terminal/chat)
umask 077
TMP=$(mktemp -d)                       # pasta temporária (modo 700)
ALVO=/caminho/luke.token               # destino final do token
curl -s -X POST "$URL/api/admin-exec/agente-criar?confirmar=1" -H "x-admin-secret: $ADMIN_SECRET" \
  -H 'Content-Type: application/json' -d '{"copiarPermissoesDe":"NOME EXATO DO ADMIN"}' > "$TMP/resp.json"

# 3) grava o token SÓ se veio um (flag 'wx' = nunca sobrescreve arquivo existente) e imprime só o resumo, sem token
ALVO="$ALVO" RESP="$TMP/resp.json" node -e '
const fs = require("fs");
let r; try { r = JSON.parse(fs.readFileSync(process.env.RESP, "utf8")); } catch { console.log("Resposta ilegível/vazia — nada gravado."); process.exit(1); }
let tokenArquivo = "não (sem token novo)";
if (r.token) {
  try { fs.writeFileSync(process.env.ALVO, r.token, { mode: 0o600, flag: "wx" }); tokenArquivo = "sim: " + process.env.ALVO; }
  catch (e) { tokenArquivo = "NÃO GRAVADO (" + e.code + ") — o arquivo de destino já existe? O token novo ficou só na resposta temporária: guarde-o ANTES de apagá-la."; process.exitCode = 2; }
}
console.log(JSON.stringify({ ok: r.ok === true, erro: r.error || null, agenteId: r.agente?.id || r.agenteId || null,
  permissoesCopiadas: r.permissoes?.copiadas ?? null, tokenGerado: !!r.token, prefixo: r.tokenPrefixo || null,
  expiraEm: r.expiraEm || null, tokenArquivo, avisos: r.avisos || [] }, null, 2));
'
chmod 600 "$ALVO" 2>/dev/null
# 4) só apague a resposta depois de confirmar acima que o token foi gravado (ou que não havia token novo)
rm -P "$TMP/resp.json"; rmdir "$TMP"
```

Atenção:

1. **Reexecutar sem `novoToken` NÃO devolve o token** (`token: null`, só o prefixo do existente). O token em claro existe uma única vez, na resposta da criação.
2. **Se a resposta se perder depois da gravação** (rede caiu, `curl` interrompido), o token novo já está ativo no banco mas ninguém o tem (token órfão). Gere outro com `"novoToken": true` e revogue o órfão (pelo prefixo mostrado na listagem `GET /api/agentes`) com `DELETE /api/agentes/:id/tokens/:tid`.
3. A resposta temporária contém o token: deixe-a só na pasta temporária (`mktemp -d`) e apague com `rm -P` (macOS; no Linux, `shred -u`) assim que o token estiver no arquivo definitivo.
4. Limitação conhecida: a trava contra dois "confirmar" simultâneos é em memória (vale para uma instância do backend, que é o caso do EasyPanel); não há advisory lock no banco.

## Revogar e rotacionar o token SEM sessão de admin: `agente-token-revogar` e `agente-token-rotacionar`

Duas rotas de manutenção (header `x-admin-secret`), no mesmo padrão do `agente-criar`: **sem `?confirmar=1` (valor exatamente `1`) é DRY-RUN** — não grava nada e nunca devolve token nem hash. `?confirmar=true`, `=0`, repetido etc. NÃO executam. Resposta com `Cache-Control: no-store`. O corpo vai no POST (nunca o token na URL). AuditLog (`usuarioId: admin-exec`, só ids e prefixo): `AGENTE_TOKEN_REVOGADO`, `AGENTE_TOKEN_CRIADO`.

O **prefixo** é o identificador de 8 caracteres de cada token (aparece no dry-run, em `tokenPrefixo` e em `GET /api/agente/v1/meu-acesso`); diferencia maiúscula de minúscula.

### 1) Interruptor de emergência — `POST /api/admin-exec/agente-token-revogar`

Corpo: `agente` (nome exato, sem diferenciar caixa/espaços, ou id; **obrigatório**), `tokens` (**obrigatório**: `"todos"` ou lista de prefixos), `motivo` (opcional, até 200 caracteres; vai para o AuditLog). Vale mesmo com o agente inativo. Já revogado = ignorado com aviso (idempotente). Prefixo que não existe → 404 listando os prefixos ativos (e nada é revogado). Agente inexistente → 404; nome duplicado → 409.

```bash
# dry-run: mostra os tokens ATIVOS (prefixo, nome, criadoEm, expiraEm, ultimoUsoEm, ultimoUsoIp, totalUsos)
curl -s -X POST "$URL/api/admin-exec/agente-token-revogar" -H "x-admin-secret: $ADMIN_SECRET" \
  -H 'Content-Type: application/json' -d '{"agente":"Luke (agente)","tokens":"todos"}'

# revogar de verdade (vale na próxima chamada do agente)
curl -s -X POST "$URL/api/admin-exec/agente-token-revogar?confirmar=1" -H "x-admin-secret: $ADMIN_SECRET" \
  -H 'Content-Type: application/json' -d '{"agente":"Luke (agente)","tokens":"todos","motivo":"token apareceu em chat"}'
```

### 2) Rotação — `POST /api/admin-exec/agente-token-rotacionar`

Corpo: `agente` (obrigatório), `revogarAnteriores` (padrão `true`: revoga **todos** os tokens ativos do agente), `tokenNome` (padrão `luke-bpo`, até 80), `validadeDias` (padrão 90, 1–365), `limitePorMinuto` (opcional, 1–600; padrão do serviço, 120). Agente inativo → 409.

- Ordem no `?confirmar=1`: **primeiro revoga os anteriores, depois cria o novo** (um token vazado cai antes de o novo existir). Se a criação falhar, os antigos JÁ estão revogados — a resposta 500 diz isso, com mensagem fixa (sem repassar erro do banco) — e **repetir é seguro**: não revoga de novo o que já foi e gera 1 token novo.
- Dois `confirmar` simultâneos: o 2º recebe 409 (trava em memória; vale para 1 instância do backend, que é o caso do EasyPanel).
- Resposta: `{ ok, agente, revogados:[prefixos], token:"cah_ag_…" (SÓ aqui, uma vez), tokenPrefixo, expiraEm, avisos }`.

```bash
# dry-run: quem seria revogado + o que seria gerado (sem segredo)
curl -s -X POST "$URL/api/admin-exec/agente-token-rotacionar" -H "x-admin-secret: $ADMIN_SECRET" \
  -H 'Content-Type: application/json' -d '{"agente":"Luke (agente)"}'

# rotacionar: a resposta vai para arquivo temporário protegido (nunca para terminal/chat)
umask 077
TMP=$(mktemp -d)
ALVO=/caminho/luke.token
# ATENÇÃO (flag 'wx' não sobrescreve): o arquivo do token ANTIGO precisa sair do caminho ANTES —
# ele já foi revogado e não serve mais. Mova ou apague agora:
[ -e "$ALVO" ] && mv "$ALVO" "$ALVO.revogado"     # (ou rm -P "$ALVO"; no Linux, shred -u)
curl -s -X POST "$URL/api/admin-exec/agente-token-rotacionar?confirmar=1" -H "x-admin-secret: $ADMIN_SECRET" \
  -H 'Content-Type: application/json' -d '{"agente":"Luke (agente)"}' > "$TMP/resp.json"

# grava o token SÓ se veio um (flag 'wx' = nunca sobrescreve) e imprime só o resumo, sem token
ALVO="$ALVO" RESP="$TMP/resp.json" node -e '
const fs = require("fs");
let r; try { r = JSON.parse(fs.readFileSync(process.env.RESP, "utf8")); } catch { console.log("Resposta ilegível/vazia — nada gravado."); process.exit(1); }
let tokenArquivo = "não (sem token novo)";
if (r.token) {
  try { fs.writeFileSync(process.env.ALVO, r.token, { mode: 0o600, flag: "wx" }); tokenArquivo = "sim: " + process.env.ALVO; }
  catch (e) { tokenArquivo = "NÃO GRAVADO (" + e.code + ") — o arquivo de destino já existe? O token novo ficou só na resposta temporária: guarde-o ANTES de apagá-la."; process.exitCode = 2; }
}
console.log(JSON.stringify({ ok: r.ok === true, erro: r.error || null, agenteId: r.agente?.id || r.agenteId || null,
  revogados: r.revogados || [], tokenGerado: !!r.token, prefixo: r.tokenPrefixo || null,
  expiraEm: r.expiraEm || null, tokenArquivo, avisos: r.avisos || [] }, null, 2));
'
chmod 600 "$ALVO" 2>/dev/null
rm -P "$TMP/resp.json"; rmdir "$TMP"   # só depois de confirmar acima que o token foi gravado
```

Se a resposta se perder depois do `confirmar`, o token novo já está ativo e ninguém o tem: rode `agente-token-rotacionar?confirmar=1` outra vez (revoga o órfão e gera outro).

### Quando rotacionar (o token vence em 90 dias)

- **Rotacione a cada 60–80 dias**, sem esperar vencer (token vencido = agente fora do ar).
- O próprio agente enxerga o prazo: `GET /api/agente/v1/meu-acesso` devolve `token: { prefixo, expiraEm, diasRestantes }` (sem segredo). **Quando `diasRestantes` ≤ 14, avise o dono** para rotacionar. `diasRestantes` é `null` se o token não tem validade.
- Suspeitou de vazamento (token em chat, URL, log, print)? Não espere: `agente-token-revogar` com `"tokens":"todos"` e depois rotacione.
- Antes de qualquer uso real: o deploy precisa ter subido (`GET /api/admin-exec/ping` com `deployMarker: "agente-politica-2026-11-27"`).
