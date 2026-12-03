# Observações no pedido até a entrega — PLANO (arquiteto, 03/12/2026)

Porte: **GRANDE** (tabela nova, API da Ana, permissão, 2 telas+). Equipe completa.
Regras que o dev lê: `docs/regras/{backend,api-ia,telas,novidades-e-manual}.md`. (`whatsapp.md` não se aplica: nada é enviado.)

## 1. Pedido e decisões

Várias informações acrescentadas a um pedido **até a entrega** (depois, bloqueado), pela Ana e pela aba Pedidos, com quem e quando.

- Cada observação é um **registro novo e imutável** (sem editar/apagar). `Pedido.observacoes` não é tocado: ele sai na NF-e (`focusNfeEmissaoService.js:327,449`), recibo (`reciboEspecialPdf.js:302`), WhatsApp ao cliente (`webhookService.js:113,187,209,427`), impressão (`ImpressaoPedido.jsx:164,235,537`), etiqueta (`etiquetaPedido.js:92`), agenda Google (`googleCalendarService.js:215,349`) e entra na comparação de reenvio (`pedidoReenvioService.js:79`).
- A observação nova **NÃO vai** para nenhum desses, nem para o site público (`congeladosService.meusPedidos`, `kitFestaService.meusPedidos`). Aparece só em telas internas. Tabela separada garante isso por padrão.
- API da Ana devolve **só as de origem ANA**; o que a equipe escreve é interno (mesma lógica da v1.8.1).
- Amostra (model `Amostra`, não é Pedido) fica fora. Normal, especial, bonificação, delivery, balcão, Kit Festa e site: dentro.

## 2. Modelo (só aditivo)

`schema.prisma`: model novo + relação virtual `observacoesAdicionais` em `Pedido` (:741), `CongeladosPedido` (:3993), `KitFestaPedido` (:3816). Nenhuma coluna nova em tabela existente.

```prisma
model PedidoObservacao {
  id                 String   @id @default(uuid())
  pedidoId           String?  @map("pedido_id")            // exatamente UM dos 3 (validado no service)
  congeladosPedidoId String?  @map("congelados_pedido_id")
  kitFestaPedidoId   String?  @map("kitfesta_pedido_id")
  texto              String   @db.Text
  origem             String                                  // APP | ANA
  autorId            String?  @map("autor_id")               // snapshot, sem FK
  autorNome          String   @map("autor_nome")             // ANA: "Ana (WhatsApp)"
  telefoneFinal      String?  @map("telefone_final")         // ANA: ***1234
  idempotencyKey     String?  @map("idempotency_key")
  createdAt          DateTime @default(now()) @map("created_at")
  // 3 @relation opcionais com onDelete: Cascade + @@index em cada uma das 3 FKs
  @@map("pedido_observacoes")
}
```

Cascade cobre as exclusões de Pedido (`pedidoService.js:1219`, `adminExec.js:994`, `adminReset.js:29`). Na exclusão de
registro da FILA (`congeladosService.adminExcluirPedido`, `kitFestaService.adminExcluirPedido`) o Cascade sozinho apagaria
informação que o pedido vivo mostra: havendo `pedidoId`, `excluirRegistroDaFila` passa as linhas para o pedido (limpa o
vínculo da fila) e só então exclui, na mesma transação (travas pedido → fila, timeout 20s). Fila sem pedido: caem junto.

**Fila → Pedido: não se copia nada.** A leitura é a união `pedidoId = X OU congeladosPedido.pedidoId = X OU kitFestaPedido.pedidoId = X`. Sem gancho na conversão e sem corrida com a aprovação. Especial convertido mantém o mesmo id (muda o número). Se o admin excluir o Pedido, as observações feitas na fila continuam na fila (as já repassadas ao pedido, por exclusão
anterior da fila, caem com ele).

## 3. Regra "entregue" (um lugar só: `avaliarBloqueio`, função pura)

| Situação | Aceita? | code |
|---|---|---|
| `statusEntrega` ENTREGUE / ENTREGUE_PARCIAL (motorista `entregas.js:559`, balcão/Delivery `entregaDiretaService.js:567`) | não | PEDIDO_ENTREGUE |
| `statusEntrega` DEVOLVIDO ou `devolucaoFinalizada` (inclui devolvido antes de entregar) | não | PEDIDO_DEVOLVIDO |
| `DeliveryStatus.etapa = ENTREGUE` mesmo com statusEntrega PENDENTE (cartão em carga movido no quadro, `deliveryService.js:420-435`; cartão antigo fora do caixa, `entregaDiretaService.js:808`) | não | PEDIDO_ENTREGUE |
| `cancelado`, `statusEnvio = EXCLUIDO` ou `situacaoCA = CANCELADO` | não | PEDIDO_CANCELADO |
| PENDENTE (rascunho, aprovado, faturado, em carga, saiu para entrega) | sim | |
| Estorno da entrega (`entregas.js:1023`) ou "Desfazer entrega" | volta a aceitar | |
| Fila AGUARDANDO / PENDENTE_CADASTRO / APROVADO (Kit) | sim | |
| Fila RECUSADO / CANCELADO, ou CONVERTIDO sem `pedidoId` | não | PEDIDO_ENCERRADO |
| Fila CONVERTIDO com pedido | segue a regra do Pedido | |

Pedido que ninguém marca como entregue (balcão fora do Delivery, antigos do CA) continua aceitando.

**Corrida entrega × inclusão:** `$transaction(..., { timeout: 20000, maxWait: 10000 })`:
1. `SELECT ... FROM pedidos WHERE id=? FOR UPDATE` e depois `SELECT etapa FROM delivery_status WHERE pedido_id=? FOR UPDATE` (mesma ordem de `entregaDiretaService.registrar`). Fila: `FOR UPDATE` em `congelados_pedidos` / `kitfesta_pedidos`.
2. Repetição? mesma chave + mesmo texto devolve a existente (retry depois da entrega NÃO vira 409); mesma chave com
   texto diferente → 409 `CHAVE_REUTILIZADA`; sem chave, só a ANA deduplica pelo texto.
3. `avaliarBloqueio`. 4. Limite de 30 por pedido. 5. `create`.

NÃO travar com `pedido.updateMany` (mexeria em `updatedAt`, usado como data aproximada no histórico). Os `updateMany where statusEntrega='PENDENTE'` da entrega esperam o lock; qualquer ordem fica coerente.

## 4. Backend (dev-backend), na ordem

1. Schema (seção 2) + `npx prisma generate`; `db push` só no banco local.
2. Novo `services/pedidoObservacaoService.js`: `LIMITE=500`, `MAX=30`, `avaliarBloqueio`, `normalizarTexto` (trim, CRLF, espaços), `adicionar({alvo, texto, origem, autor, idempotencyKey})`, `listarPorPedidos(ids, {db, origem})` → Map (união, 1 consulta em lote, ordem crescente), `serializar`.
   Duplicata: mesma `idempotencyKey` **e mesmo texto normalizado** no mesmo pedido e origem. Só **sem** chave a ANA deduplica
pelo texto (bot que repete sem chave); chave nova com texto repetido grava. Mesma chave com outro texto: 409
`CHAVE_REUTILIZADA` (APP e ANA); o frontend gera chave nova quando o texto muda. No número repetido da API da Ana, o
retry só escolhe o pedido antigo se chave **e** texto baterem.
3. `routes/pedidoRoutes.js` (junto de :53, antes de `/:id`): `GET` e `POST /:id/observacoes`; handlers em `pedidoController.js` (perto de `historico` :777).
4. Permissão (sem chave nova): **ler** = mesmo acesso do `GET /pedidos/:id`. **Escrever** = `perms.admin || perms.pedidos?.edit === true`, e se `perms.pedidos?.clientes !== 'todos'` só quando `pedido.vendedorId` ou `usuarioLancamentoId` = `req.user.id`. Fora disso 403. A tela usa o `podeAdicionar` devolvido.
5. Anexar `observacoesAdicionais[]` (try/catch: falha nunca derruba a tela) em: `pedidoController.listar` (:127, ao lado do selo de inadimplência), `detalhar` (:718), `adminListarPedidos` de `congeladosService.js:1293` e `kitFestaService.js:1048`.
6. Agentes (senão `npm test` quebra): `POST /api/pedidos/:p/observacoes` em `config/agenteClassificacao.js` (~:150, `f('criar')`) e `config/agenteRotulos.js` (~:168).
7. Histórico: `pedidoHistoricoService.js` `carregarDados` (:65) lê pelo helper; `construir` (tolerar `dados.observacoes` ausente) gera `PEDIDO_OBSERVACAO_ADICIONADA`, categoria PEDIDO, id `pedidoObservacao:<id>`, origemDado REGISTRADO, quem = usuário ou `sistema('Ana (WhatsApp)')`, detalhe = texto. Código novo e `ONDE.WHATSAPP_ANA` em `config/historicoCatalogo.js` (:29); ajustar o texto da lacuna (:774, mantendo o code) e `docs/historico-eventos.md`.
8. API da Ana (seção 5).
9. Itens de visibilidade (seção 7, parte de servidor).

### Contrato app (backend ↔ frontend)

```jsonc
// Observacao
{ "id":"uuid", "texto":"...", "origem":"APP|ANA", "autorNome":"Paula", "criadoEm":"ISO" }
// GET /api/pedidos/:id/observacoes
{ "observacoesAdicionais":[Observacao], "podeAdicionar":true, "bloqueio":null /* | {code,mensagem} */, "limiteCaracteres":500 }
// POST /api/pedidos/:id/observacoes   { "texto":"...", "idempotencyKey":"uuid do envio" }
201 (200 se repetido) { "gravado":true, "observacao":Observacao, "observacoesAdicionais":[...] }  // gravado:true nos dois casos
400 {error, code:"TEXTO_OBRIGATORIO|TEXTO_LONGO"} · 403 · 404 · 409 {error, code: seção 3 | "LIMITE_OBSERVACOES" | "CHAVE_REUTILIZADA"}
// Listas/cards: campo observacoesAdicionais: Observacao[] ([] quando não há)
```

Ajustes na implementação (backend): `podeAdicionar` já é `permissão E sem bloqueio`; o GET devolve também
`bloqueio:{code:"LIMITE_OBSERVACOES",...}` quando o pedido chegou às 30 (entregue/encerrado tem precedência).
Códigos de erro: 403 `SEM_PERMISSAO`, 404 `PEDIDO_NAO_ENCONTRADO`. `autorNome`/`autorId` são gravados no ato.

## 5. API da Ana — só adições (v1.10.0)

`POST /api/ia-consulta/v1/cliente/pedido/observacao` (rota junto de `iaConsultaRoutes.js:85`; handler em `iaClienteController.js`; novo `services/iaObservacaoPedidoService.js` espelhando `iaEnderecoPedidoService.js`). Pode ser tool da IA. Não envia WhatsApp.

```jsonc
{ "telefone":"...", "fonte":"PEDIDO|FILA|KITFESTA", "numero":123, "pedidoId":"opcional", "tipo":"opcional NORMAL|ESPECIAL|BONIFICACAO",
  "texto":"até 500", "idempotencyKey":"opcional, até 100" }
// dados: { encontrado:true, gravado, jaGravado, fonte, numero, pedidoId|null, observacao:Observacao, total }
// telefone não bate / pedido de outro / inexistente → { encontrado:false } (mesma resposta, sem revelar existência)
```

- Identificação só por telefone. PEDIDO: `iaCliente.clientePorTelefone` + `clienteId`. KITFESTA e FILA (site congelados): checagem de dono igual a `iaEnderecoPedidoService` (telefone do registro, da conta do site ou `clienteUuid`), para cobrir visitante sem cadastro.
- `Pedido.numero` não é único (#, ZZ# e BN# têm sequências próprias; pode ser null). `pedidoId` (o `id` do objeto de pedido) tem preferência, sempre filtrado pelo cliente. Só `numero` com mais de um candidato aberto → 409 `PEDIDO_AMBIGUO` + `candidatos:[{pedidoId,tipo,numero,dataPrevista}]`. Nunca "pegar o mais recente" para gravar.
- Erros `{error, code}`: 400 TELEFONE_OBRIGATORIO, NUMERO_INVALIDO (inclui > INT4; `numero` é dispensável quando vem `pedidoId`), FONTE_INVALIDA, TIPO_INVALIDO (acrescentado na implementação), TEXTO_OBRIGATORIO, TEXTO_LONGO (recusa, nunca corta); 409 códigos da seção 3, PEDIDO_AMBIGUO, LIMITE_OBSERVACOES, CHAVE_REUTILIZADA.
- Leitura: campo novo `observacoesAdicionais` (só ANA) no objeto único de pedido, nas duas fontes: `iaPedidoService.js` `PEDIDO_SELECT` (:30, incluir também via `congeladosPedido` e `kitFestaPedido`), `FILA_INCLUDE` (:42), `pedidoParaIA` (:105). `FILA_INCLUDE` traz também as do pedido gerado (`pedido.observacoesAdicionais`), para a fila já
  convertida em `GET /cliente/pedido/:numero?fonte=FILA`. `observacoes` e `observacaoInterna` ficam como estão.
- `config/iaConsultaVersao.js`: `VERSAO_API='1.10.0'` (:117) + comentário (aditivo, sem AVISO). `backend/docs/ia-consulta-api.md`: seção, códigos, curls, histórico de versões. Novo `docs/api-ia-v1.10.0-para-o-bot.md` (a tool é criada no repo do bot, fora deste).
- Testes: novo `tests/iaObservacaoPedido.test.js`; rodar `npm test` e curl.

## 6. Tela (dev-frontend)

- Novo `components/ObservacoesPedido.jsx`: lista (texto com quebra de linha, selo "Ana" ou nome, data/hora de Brasília), botão "Adicionar observação" que abre textarea (contador 500, autoFocus, Esc cancela), "Salvar" pílula primária desabilitada gravando; erro mantém o texto; 409 recarrega e mostra o motivo; bloqueado = só leitura com frase ("Pedido entregue: não aceita mais informações"). Aviso fixo: "Uso interno: não sai na nota nem vai ao cliente".
- `ListaPedidos.jsx`: popup logo após o bloco Observações (:2499-2504), buscando o GET ao abrir; após salvar atualiza item da lista, `selectedPedido` e a linha do tempo (`chaveAtualizacao`, :2469). Lista (:1804-1812, layout único desktop/celular): selo "N informação(ões)" + última em `line-clamp-2`. Não esconder botão atrás do rodapé do modal nem do Luke; provar em 375 e 1366.
- Espelho: `podeAdicionar` vem do servidor (não recalcular).
- `ModalPedidoConsulta.jsx` (:342): o mesmo componente em somente leitura.
- Histórico: conferir que o evento PEDIDO aparece em `LinhaDoTempoPedido` sem duplicar linha local.
- `cd frontend && npm run build`.

## 7. Itens SEPARADOS — quem separa/entrega precisa ver (somente leitura, sem botão)

Sem eles a informação morre na aba Pedidos. Recomendo A-D na mesma entrega.

- **A. Motorista:** `routes/entregas.js` `GET /pendentes` (:164) anexa; `PainelMotorista.jsx` (~:195, topo do card, faixa âmbar).
- **B. Delivery/balcão:** `deliveryService.js` (~:294) anexa; `DeliveryKanban.jsx` (:1039) + selo no cartão.
- **C. Embarque:** `routes/embarques.js` `GET /:id` (:242) anexa; `DetalhesCargaModal.jsx` (:850 e :921; incluir no romaneio :434, escapando o texto).
- **D. Fila do site (antes de aprovar):** `PedidosOnline`: `SiteAdmin.jsx` (:379) e `KitFesta/AbaPedidos.jsx` (:360).
- **E. Separação de Carga e Conferência do motorista** (um pouco maior): `montarCarga` em `separacaoCargaService.js:74` e `conferenciaMotoristaService.js:93`; `ListaPorPedido.jsx` (:44, :64). Atenção: a carga fica salva no aparelho e a `assinatura` NÃO muda com observação (não incluí-la na assinatura, senão dispara "A carga mudou"). Devolver o mapa por pedido na resposta do sincronizar e atualizar em silêncio, como `avisosSeparacao` em `useSeparacaoCarga.js:279-285`.

## 8. Documentos e anúncio

Manuais `backend/manuais/abas/`: `pedidos.md`, `minhas-entregas.md`, `delivery.md`, `embarque.md`, `separacao-carga.md`, `pedidos-online.md`, `kit-festa.md`, `site-congelados.md` (conforme itens feitos). `copilotoService.ABAS`: sem mudança (nenhuma tela/permissão nova). Novidade `frontend/public/novidade-observacoes-pedido.html` (com mockups) + topo de `novidades.json` + texto do grupo.

## 9. Riscos / o que NÃO fazer

- Não concatenar em `Pedido.observacoes`; não incluir a relação em `include` de resposta pública; não usar `include` solto que devolva `telefoneFinal`/`idempotencyKey`.
- Não mandar WhatsApp, não recalcular nada, não mexer em fiscal/financeiro/estoque.
- Não usar `findUnique` por número; não aceitar CPF/CNPJ.
- Informação que chega depois de impresso o recibo/etiqueta ou separada a carga só aparece em tela.
- Fora do escopo: editar/apagar, anexos, amostra, aviso ativo (push/WhatsApp) quando a Ana grava.
- Deploy cria a tabela no `db push`; provar em produção: gravar, publicar de novo/reiniciar, ler.

## 10. Roteiro QA / critérios de aceite

1. Vendedor adiciona 2 observações no próprio pedido: aparecem com nome e hora, na lista, no popup, no histórico; sobrevivem a recarregar e a editar o pedido.
2. Entregar (motorista; Delivery/balcão; parcial; devolver; cancelar; mover cartão em carga para Entregue): tela bloqueia e POST direto dá 409. Estornar: volta a aceitar.
3. Popup aberto antes da entrega, salvar depois: 409 com mensagem, texto preservado. POST e conclusão simultâneos: nunca grava depois de entregue.
4. Perfil "Producao" (sem `pedidos.edit`) e vendedor em pedido alheio: sem botão e 403. Admin e `clientes:'todos'` gravam.
5. curl da Ana: PEDIDO, FILA, KITFESTA, visitante; telefone errado → `encontrado:false`; repetição (com e sem chave) → `jaGravado`; 501 caracteres; número ambíguo; entregue. Respostas antigas sem campo removido.
6. Ana grava na fila → aparece no card da fila → aprovar → aparece no Pedido sem duplicar.
7. Vazamento: NF-e (infCpl na prévia/homologação), recibo, impressão, etiqueta, WhatsApp, site público NÃO contêm o texto.
8. Itens A-E: visíveis em celular, texto longo sem cortar nem rolagem lateral; texto com `<b>` sai literal no romaneio.
9. `npm test`, build, 375px e 1366px.
Revisor: confere locks/timeouts, origem ANA filtrada na API, nenhuma rota pública com o campo, classificação de agentes.

## 11. Perguntas ao dono (padrão adotado se não responder)

1. Quem pode adicionar no app? Padrão: quem tem "Criar/Editar Pedidos" (vendedor só nos dele). Motorista/separação/delivery sem essa permissão só leem.
2. A Ana pode ler o que a equipe escreveu? Padrão: não.
3. Amostra também? Padrão: não.
4. Quer ser avisado quando a Ana acrescentar algo? Padrão: só o selo nas telas.
