# Plano executável — Fatia 6: Resto das cidades e agenda (Local de entrega)

Porte: **média** (muitos arquivos, cada um pequeno e de baixo risco; fiscal/financeiro/WhatsApp NÃO são tocados). Usar a equipe completa mesmo assim: o risco nº 1 é "esquecer uma tela".
Base: worktree `feat/local-entrega-telas`, HEAD `a12a4151` (fatias 1 a 5 publicadas, flags desligadas). Plano-mãe: `docs/plano-entrega2-local-de-entrega.md` (regras 8 e 9, "Fatia 6"). Padrão do plano anterior: `docs/plano-fatia5-local-de-entrega.md`.
Tudo continua **invisível com as flags desligadas** (resposta byte a byte igual a hoje).

## 1. Entendimento

Com `exibir`+`operacao`+`mapa` ligadas, toda tela/lista/impressão/agenda que hoje mostra a **cidade ou o endereço do cadastro** para dizer "para onde vai esta entrega" passa a mostrar o **local escolhido no pedido** (outra loja ou outro endereço). Exemplo: cliente com cadastro em Araquari e pedido para a loja de Joinville → separação, conferência da carga, conferência do motorista, bolsa/etiqueta, "Entregas" gerencial, detalhe da entrega, cidades da rota do entregador e evento da agenda dizem **Joinville**, nunca Araquari.

Continuam no **cadastro** (regra 9 do plano-mãe e decisões do dono): NF-e, DANFE, recibo, cobrança, amostra, Relatório de Vendas/comissão/metas/carteira (venda por cidade do cadastro — resposta nº 2 do dono), CRM/atendimentos/leads/visitas.

Interpretação adotada: "fora do cadastro" = `entregaForaDoCadastro(le)` (origem `LOCAL_CLIENTE` ou `PEDIDO`, sem `faltaEscolher`). "Falta escolher" e retirada contam como cadastro para qualquer texto de cidade (igual ao motorista/fatia 4). Cidade da entrega = cidade do local quando fora do cadastro e preenchida; senão a do cadastro (mesma regra do `cidadeDaEntrega` do frontend, `lojaUtils.js`).

## 2. Mapa do código real (conferido lendo os arquivos)

### 2.1 Lista do plano-mãe (confirmada) + o que o grep amplo achou

| # | Onde (arquivo:linha) | Lê do cadastro hoje | Ação nesta fatia |
|---|---|---|---|
| L1 | `backend/services/separacaoCargaService.js:86` (select) e `:113` (`cidade: p.cliente?.End_Cidade`) em `montarCarga` | cidade | **muda** (B3) |
| L2 | `backend/services/conferenciaMotoristaService.js:105` / `:132` em `montarCarga` | cidade | **muda** (B4) |
| L3 | `backend/services/conferenciaCargaService.js:36,42` (selects), `:54` (`itemPedido.cidade`), `:70` (amostra — fica) | cidade | **muda** só o pedido (B5). Lugar crítico: o comentário `ConferenciaCargaPanel.jsx:69` diz que a doca usa a cidade para decidir se o volume sobe no caminhão |
| L4 | `frontend/.../Logistica/SeparacaoCarga/ListaPorPedido.jsx:34,45,67` + `etiquetaBolsa.js:24,42` + `useSeparacaoCarga.js:621` (`dadosEtq.cidade`) | `x.cidade`/`ped.cidade` do backend | **muda** (F2) — a página é a mesma da conferência do motorista (`textos`) |
| L5 | `backend/routes/dashboards.js:1114` (`rotaHoje.cidades` = `p.cliente?.End_Cidade`); `proximas` (1121-1134) **já tratado na fatia 4** | cidade | **muda** só `cidades` (B6). Front só imprime (`DashboardEntregador.jsx:85-88`) |
| L6 | `frontend/.../ListaEntregasGerencial.jsx:264` (tabela) e `:341-342` (card mobile) | `entrega.cliente.End_Cidade` | **muda** (F3) |
| L7 | `frontend/.../ModalDetalheEntrega.jsx:107-111` (bloco Cliente: rua, nº — cidade) | cadastro | **muda** (F4) |
| L8 | `backend/routes/entregas.js` `GET /gerencial` (992; select `End_Cidade` em 1038) e `GET /:id` (1131; select em 1137) | não anexa `localEntrega` | **muda** (B7) |
| L9 | `backend/services/googleCalendarService.js:340-349` (`montarPedidoDelivery`) e `:387-423` (`_sincronizarPedidoDelivery`, select em 405) | endereço do cadastro no evento | **muda** (B8). O evento de Kit Festa (`montarKitFesta`, 213) já usa `kp.enderecoEntrega` (texto) e a amostra (`montarAmostra`) fica no cadastro |

### 2.2 Achados do grep amplo (esquecidos na lista do plano-mãe)

| # | Onde | Situação | Decisão |
|---|---|---|---|
| E1 | `frontend/src/pages/Pedidos/ImpressaoPedido.jsx:13-17,52,88,197` — **folha impressa do pedido** (A4 e térmica) com "End.: rua, nº, bairro - Cidade" do cadastro. É o papel que sai com o pedido e vai na carga (`ConferirFolhaModal`). `pedido.localEntrega` **já chega** (`pedidoService.detalhar` 1125 usa `anexarSeLigado`) | cadastro | **decisão do dono nº 1** (recomendo: acrescentar linha "ENTREGAR EM", mantendo o endereço do cadastro intacto) — F5 |
| E2 | `routes/embarques.js:37-69` `registrarVersaoEmbarque` + QR `HARDT-CARGA\|id\|numero\|versao` (`DetalhesCargaModal.jsx:174`) + `POST /entregas/conferir-folha` (`entregas.js:107`): trocar o local de um pedido **que já está em carga não sobe a versão**, então a folha/romaneio impresso (que a fatia 3 passou a imprimir com o local) fica velha e o motorista confere "atualizada" | gap | **decisão do dono nº 2** (recomendo: subir a versão) — B9/F6 |
| E3 | Evento do Google Agenda só é re-sincronizado por gatilhos do **pedido** (`pedidoService.js:965,1295,1428`, `focusNfeEmissaoService.js:679`) e pela reconciliação de 10 min (só pedido com `updatedAt` nos últimos 30 min, `googleCalendarService.js` ~470-500). **Gravar em `pedidos_local_entrega` não toca `pedidos.updatedAt`** → o evento ficaria com a cidade antiga | gap | gancho novo (B9) |
| E4 | `routes/entregas.js:1194-1215` `PATCH /:id/prioridade`: valida só `destinoPrioridade.ponto`; a fatia 5 criou `pontoDaEntrega` (ponto → coordenada do link) e o "Organizar rota" já usa. Entrega com link do Google e sem ponto: a estrela recusa, a rota aceita | inconsistência (item (b) do pedido) | **muda** (B7). Frontend não valida (só mostra o erro do servidor — `PainelMotorista.jsx:75-90`) |
| E5 | D4 cosmético: `lojaUtils.js:237-262` `textoAvisoMapa` — caso `SEM_CIDADE` ("não é no endereço do cadastro") não cita a cidade do cadastro. **O backend já manda** `cidadeCadastro` em `dashboards.js:1132` e `cliente.End_Cidade` em `/pendentes` e `/concluidas`; os três chamadores já passam (`PainelMotorista.jsx:234`, `RotaLeads.jsx:982`, `DashboardEntregador.jsx:73`) | só texto | **entra, 100% frontend** (F7). **Nenhum campo novo no backend** |

### 2.3 Varridos e deixados de fora (com motivo) — o inventário completo

| Onde | Motivo |
|---|---|
| `separacaoCarga*`/`conferenciaMotorista*` `listarCargas` | só números, sem cidade |
| `services/impressaoLoteService.js:206,461`, `reciboEspecialPdf.js`, `focusNfeEmissaoService.js` | recibo/NF = **cadastro** (regra 9) |
| `routes/embarques.js:172,226,253,265,300` | fatia 3 já tratou (`anexarSeLigado` em 233/300/392); amostra fica no cadastro |
| `amostraService.js`, `amostraAvisoService.js`, `routes/embarques.js` amostras, `googleCalendarService.montarAmostra` | amostra = cadastro (decisão do dono) |
| `routes/adminDashboard.js` 166-433 (vendas por cidade), 1457-1572 (clientes), `comissaoService.js`, `metaService.js`, `carteiraService.js`, `analytics*`, `routes/dashboards.js` 398/528/574/892/946 (carteira/recompra), `mensagemAgendadaService.js` (resumo de vendas do vendedor por cidade) | venda/carteira/comissão por cidade **do cadastro** (resposta nº 2 do dono) |
| `controllers/pedidoController.js:1659,1756,1835` (Relatório de Vendas) | idem, resposta nº 2 |
| `adminDashboard.js:1389` (`/visitas`), `routes/caixa.js:521`, `entregas.js` `/pendentes` `/concluidas` `concluir` | fatia 4 já tratou |
| `embarquesMapa.js`, `roteirizacao.js`, `MapaExpedicao.jsx` | fatia 5 já tratou |
| `AdicionarPedidosModal.jsx`, `DetalhesCargaModal.jsx`, `etiquetaPedido.js`, `EntregarEm.jsx`, `ListaPedidos.jsx`, `DeliveryKanban`, `deliveryService.js` | fatia 3 já tratou |
| `PainelMotorista.jsx`, `RotaLeads.jsx` `CardEntregaPendente`, `DashboardEntregador.jsx` `proximas`, `CheckoutEntregaModal.jsx` | fatia 4 já tratou |
| `AuditoriaEntregas.jsx` / `GET /entregas/auditoria` | não mostra cidade nem endereço (select só `NomeFantasia/Nome`) |
| `routes/adminExec.js:8979-9002` (`diag-embarque-disponiveis`) | diagnóstico interno de admin, não é tela |
| WhatsApp (`webhookService.js`, `botWhatsappService.js`, `whatsappClienteService.js`) | conferido: nenhuma mensagem monta endereço/cidade a partir do cliente; o Kit usa o texto digitado (`webhookService.js:413`). Nada a mudar |
| `pages/KitFesta/AbaPedidos.jsx:106`, `SiteAdmin.jsx:206,273` (fila de pedidos online) | mostram a cidade do cadastro do cliente na fila; `CongeladosPedido.localEntrega` só passa a ser gravado na **fatia 7** (API da Ana) — nada a exibir antes |
| `PainelAtendimentos`, `ListasParadosPausados`, `PendenciaRotaGateway`, `Catalogo`, `ClientePopup`, `RotaLeads.jsx:430,1618`, `mapaClientesService` | CRM/visita/ficha do cliente = cadastro |
| `kitFestaService.js:224` | monta o texto de endereço do Kit a partir do cadastro (texto que o cliente confirma) — fora |
| Delivery/balcão sem "foto da loja" (item (a)) | **fica FORA** — ver decisão do dono nº 3 |

## 3. Decisões do arquiteto (para o dev não precisar decidir)

**(a) Uma função pura só** em `backend/utils/enderecoEntrega.js`, exportada e testada sem banco:
`cidadeDaEntrega(le, cidadeCadastro)` → `entregaForaDoCadastro(le) && limpo(le.cidade) ? le.cidade : (limpo(cidadeCadastro) ?? null)`. Espelha exatamente `cidadeDaEntrega` do `lojaUtils.js` (retirada/"falta"/sem cidade → cadastro). Os cinco consumidores de backend (L1, L2, L3, L5 e o `pontoDaEntrega` de B7) usam **só** ela — nunca montam a regra de novo.

**(b) Porta única = `anexarSeLigado(pedidos)`** (default `propagar:false`) nos consumidores de **exibição**; exceção só no Google Agenda (item d). Flag desligada = nenhuma consulta além da config em cache e nenhum campo novo (a função não anexa nada).

**(c) Padrão de falha (qual vale para cada caso):**

| Caso | Postura | Por quê |
|---|---|---|
| Separação, conferência do motorista, conferência da carga, gerencial, detalhe, `rota.cidades` | **fail-open** (`anexarSeLigado` tolerante): se a leitura do local falhar, sai a cidade do cadastro + log `[LocalEntrega]` | é exibição (mesmo padrão das telas das fatias 3 e 4); derrubar o download da carga offline ou a bipagem na doca por causa de uma consulta secundária é pior que mostrar a cidade do cadastro por alguns segundos. A tela **não** guarda o resultado no cache da config (a falha não vai para o cache de 30 s) |
| Google Agenda (`_sincronizarPedidoDelivery`) | **fail-closed sem escrever**: usar `anexarParaMapaERota` (estrito + `aceitarUltimoOff`); se falhar, o `catch` existente devolve `{ok:false}` e **o evento não é atualizado** (nunca grava cidade errada na agenda) | agenda é opcional e re-sincroniza no próximo gatilho; evento com a cidade errada é pior que evento atrasado. "Último conhecido DESLIGADO" segue como hoje (recurso desligado nunca passa a falhar por causa da leitura nova) |
| Prioridade (estrela) | como já está (fatia 4): erro ao resolver = cadastro (log). Só troca a régua do ponto (B7) | não bloquear o motorista |

**(d) Contrato aditivo dos payloads** (campo ausente = cadastro; front antigo continua funcionando):
- `cidade` passa a valer a cidade da entrega (**mesmo campo, só o valor muda quando fora do cadastro**) — nenhum campo removido/renomeado.
- Itens de **pedido** fora do cadastro ganham `localEntrega` (o objeto resolvido, o mesmo contrato das fatias 3 a 5). Cadastro/falta/amostra: **sem** a chave.
- `pedidos[].cidade` da separação/conferência: o `''`/`null` de fallback de hoje é preservado (`|| ''` e `|| null` respectivamente).
- `assinatura` da carga (separação/conferência motorista) **não** inclui cidade e não deve passar a incluir (senão cada troca de local invalidaria a separação em andamento). Consequência aceita: a cidade só atualiza ao rebaixar a carga (QA confere).

**(e) Select interno ≠ resposta.** Todos esses pontos montam a resposta à mão: acrescentar ao `select` os campos de entrada do resolvedor (`clienteId, createdAt, statusEntrega, statusEnvio, cancelado, cliente.End_*`, `kitFestaPedido {modo,enderecoEntrega,linkLocalizacao}`) não muda o JSON. Obrigatório só na **conferência da carga** (caminho quente: bipe a bipe); nos demais o carregador faz as consultas extras sozinho (1 a 3 por abertura da carga/lista).

## 4. Plano de execução

### dev-backend (nesta ordem)

**B0. Rede de proteção ANTES de mexer** (flag desligada = idêntico). Gerar o "golden" do HEAD `a12a4151` (mesmo método de `tests/helpers/gerarGoldenFatia5.js` + `localEntregaFatia5Banco.js`, que aplica `select` de verdade) com: cliente A (sem loja) e cliente B (loja Joinville com linhas `LOJA`/`AVULSO` **existentes**) e as respostas de `GET /separacao-carga/cargas/:id/baixar`, `GET /conferencia-motorista/cargas/:id/baixar`, `GET /embarques/:id/conferencia` (itens) + `POST /embarques/:id/conferir` (o bipe; retorno de `item`), `GET /entregas/gerencial`, `GET /entregas/:id`, `GET /dashboards/entregador` (e o que mais exista para o motorista), `PATCH /entregas/:id/prioridade` (status e corpo), e as **strings** de `googleCalendar._montarPedidoDelivery(p, etapa)`. Esse arquivo é o oráculo do "byte-idêntico".

**B1. `utils/enderecoEntrega.js`:** `cidadeDaEntrega` (decisão (a)); exportar. Teste de tabela em `tests/enderecoEntregaLocal.test.js` (sem `le`, `CADASTRO`, `RETIRADA`, `faltaEscolher`, `LOCAL_CLIENTE`, `PEDIDO` com e sem cidade, cadastro vazio → `null`).

**B2. Nada de schema.** Nenhuma coluna nova, nenhuma `$transaction` nova.

**B3. `services/separacaoCargaService.js` `montarCarga(embarqueId, { comLocal = false } = {})`:** quando `comLocal`, após o `findMany` → `await localEntregaService.anexarSeLigado(emb.pedidos)`; `cidade: cidadeDaEntrega(p.localEntrega, p.cliente?.End_Cidade) || ''`; `...(foraDoCadastro(p.localEntrega) ? { localEntrega: p.localEntrega } : {})`. `routes/separacaoCarga.js:27` (`/baixar`) passa `{ comLocal: true }`; `sincronizar` (linha 228) **não** (só usa ids/itens — não paga consulta extra). A ordem (`orderBy NomeFantasia`) e `ordemCarga` não mudam. `etiquetaDe`, `assinatura`, `FILTRO_PEDIDO_PENDENTE` intocados.

**B4. `services/conferenciaMotoristaService.js` `montarCarga`:** idem B3 (`{ comAvisos, comLocal }`); `routes/conferenciaMotorista.js:28` passa `comLocal:true`; `sincronizar` (295) não.

**B5. `services/conferenciaCargaService.js`:** helper local `comLocal(lista)` = `anexarSeLigado` tolerante. `SELECT_PEDIDO` ganha os campos da decisão (e) (caminho quente). `itemPedido(p)` → `cidade: cidadeDaEntrega(p.localEntrega, p.cliente?.End_Cidade)` (era `|| null`) e `localEntrega` só quando fora do cadastro. Chamar `comLocal` em **todos** os pontos que montam item de pedido: `itensDaCarga` (87), `pedidoPorChave` (124/129 → `resolverItem` 139), `resolverItem` RECIBO (150) e NUMERO (159-164) e `biparNaCarga` (311, `atual`). `itemAmostra` **não muda**. Confirmar por grep que não sobra `itemPedido(` sem passar pelo helper.

**B6. `routes/dashboards.js:1114`:** `cidades: [...new Set(pendentes.map((p) => cidadeDaEntrega(p.localEntrega, p.cliente?.End_Cidade)).filter(Boolean))]`. `anexarSeLigado(pendentes)` já roda antes (1095) — só trocar a expressão. `proximas` e `cidadeCadastro` **não mudam**.

**B7. `routes/entregas.js`:**
1. `GET /gerencial` (após o `findMany`, antes de `entregas.forEach`/`res.json`): `await localEntregaService.anexarSeLigado(entregas)`. Como é `include`, o objeto já traz `createdAt/statusEntrega/statusEnvio/cancelado`; o cliente não traz `End_Logradouro` (só `End_Cidade`) → o carregador faz 1 consulta extra, **só com recurso ligado**. Não adicionar `End_*` ao select (mudaria o JSON com a flag desligada).
2. `GET /:id` (após o `findUnique`, antes do `const { entregasDiretas, ...semRegistros }`): idem.
3. `PATCH /:id/prioridade` (1201-1209): trocar `if (!destinoPrioridade.ponto)` por `if (!pontoDaEntrega(destinoPrioridade).ponto)` (importar de `utils/enderecoEntrega`). Texto do erro e ramo do cadastro **idênticos**. Efeito: entrega fora do cadastro com link do Google que tem coordenada passa a aceitar a estrela, como o "Organizar rota".

**B8. `services/googleCalendarService.js`:**
1. `_sincronizarPedidoDelivery` (select 405): acrescentar `clienteId, createdAt, statusEntrega, statusEnvio, cancelado, kitFestaPedido {modo,enderecoEntrega,linkLocalizacao}`; depois do `findUnique`/antes de `montarPedidoDelivery`: `await localEntregaService.anexarParaMapaERota([p])` (decisão (c): falhou → o `catch` existente; **nada** é enviado ao Google).
2. `montarPedidoDelivery` (340-349): se `entregaForaDoCadastro(p.localEntrega)` → linha `Endereço:` = `le.texto` + ` (Cidade)` quando o texto não citar a cidade, prefixada por `Entrega em outra loja:`/`Entrega em outro endereço:`. Se `p.localEntrega?.faltaEscolher` → acrescentar a linha `⚠ Local de entrega ainda não escolhido (endereço abaixo é do cadastro)`. Sem `localEntrega` → **o mesmo código de hoje, linha por linha** (golden do B0 prova). `_sigPedido` já compara a descrição: o evento se atualiza sozinho quando o conteúdo muda.
3. `require` de `localEntregaService` **dentro da função** (lazy), igual ao resto do arquivo — evita ciclo.

**B9. Gancho de reação ao local (agenda + versão da carga)** em `services/localEntregaService.js`: novo `reagirAoLocalDoPedido({ pedidoIds, autor })`, chamado de `marcarRotasSeLigado`/`comMarcaDeRotas` **depois** de gravar com `gravado:true` e **só com as três flags ligadas** (flag desligada = zero consulta, zero escrita), em `try/catch` com log `[LocalEntrega]`, **fora** de qualquer `$transaction`:
- agenda: `gcal.disparar(gcal.sincronizarPedidoDelivery, id)` para cada pedido (já é fire-and-forget; pedido fora do quadro Delivery o próprio sincronizador ignora);
- versão da carga (se o dono aprovar a decisão nº 2): para pedido PENDENTE com `embarqueId`, `registrarVersaoEmbarque(embarqueId, 'LOCAL_ENTREGA_ALTERADO', { pedidos: [numero] }, autorId)` (lazy `require('../routes/embarques').registrarVersaoEmbarque`; já é best-effort).
Cobre os mesmos gravadores da fatia 5 (`gravarDoPedido`, `limparDoPedido`, `gravarEnderecoDoPedido`, `gravarEnderecoDoKit`, `gravarDaFila`; troca de cliente no `pedidoService`). **Limitação documentada:** editar/remover a **loja** do cliente (gravadores por cliente) não re-sincroniza os eventos já criados — só o próximo gatilho do pedido (rara; o evento é informativo).

**B10. Testes** (`backend/tests/localEntregaFatia6.test.js`, prisma simulado como `localEntregaFatia4/5`; seção 7) + atualizar o golden do B0 só na seção "flag ligada". **B11.** Subir `deployMarker` (`routes/adminExec.js:106`, hoje `local-entrega-fatia5-2026-12-09`) para `local-entrega-fatia6-2026-12-…`.

### dev-frontend (depois do backend publicado; tolera campo ausente)

**F1. `components/LocalEntrega/lojaUtils.js`:** nenhum helper novo é necessário (`cidadeDaEntrega`, `localParaExibir`, `foraDoCadastro`, `rotuloDaFaixa`, `enderecoCompletoDoLocal` já existem). Só F7.

**F2. Separação / conferência do motorista (`pages/Logistica/SeparacaoCarga/`):**
- `ListaPorPedido.jsx`: `x.cidade` (45) e `ped.cidade` (67) já virão certos; quando `x.localEntrega` existe, acrescentar ` · OUTRA LOJA` / ` · OUTRO ENDEREÇO` (`rotuloDaFaixa`) ao texto da cidade. O agrupamento "Por cidade" (34) e `separacaoCalculo.js:104` ordenam por `cidade` → passam a agrupar pelo destino real **sem mudar código**.
- `useSeparacaoCarga.js:621`: `dadosEtq` ganha `rotuloLocal` (opcional) além de `cidade`.
- `etiquetaBolsa.js`: quando `dados.rotuloLocal`, **uma linha extra** (`.cid2`, ex.: "OUTRA LOJA") abaixo da cidade — não concatenar na linha da cidade (`white-space:nowrap; ellipsis` esconderia o rótulo em cidade longa). Etiqueta já guardada na fila offline (sem `rotuloLocal`) imprime como hoje. **Conferir o pior caso** (nome em 3 linhas + rótulo) dentro dos 120 mm; se estourar, reduzir a margem do rótulo, nunca cortar o nome do cliente.
- CSS próprio da página (`separacaoCarga.css`), não Tailwind: **não** usar `FaixaOutraLoja` aqui.

**F3. `pages/Admin/Embarques/ListaEntregasGerencial.jsx`:** 264 e 341-342 → `cidadeDaEntrega(entrega)` (de `lojaUtils`) + chip compacto `rotuloDaFaixa` quando `foraDoCadastro(entrega.localEntrega)`. O Documento/nome continuam do cadastro. 375px sem rolagem lateral (card mobile já em coluna).

**F4. `ModalDetalheEntrega.jsx` (107-111):** o bloco "Cliente" **mantém** o endereço do cadastro (é dado do cliente). Quando `foraDoCadastro(dados.localEntrega)`, acrescentar abaixo bloco "Entregue em" (ou "Entregar em", se ainda pendente) com `FaixaOutraLoja` + `enderecoCompletoDoLocal`. Entrega concluída: o resolvedor já devolve a **foto** gravada (`destinoConcluido`) — não precisa de nada além de exibir.

**F5. (se aprovada a decisão nº 1) `pages/Pedidos/ImpressaoPedido.jsx`:** no `PedidoA4` (88) e na térmica (197) **acrescentar**, sem trocar o endereço do cadastro, a linha `ENTREGAR EM: <rótulo> — <rua, nº — bairro> (Cidade)` quando `foraDoCadastro(pedido.localEntrega)`. Mesma folha, mesma largura; `print-color-adjust` não necessário (texto preto). Não mexer em `amostra`.

**F6. (se aprovada a decisão nº 2) `ConferirFolhaModal.jsx:9-21` e `DetalhesCargaModal.jsx:26-49`:** mapear `LOCAL_ENTREGA_ALTERADO` → "Local de entrega mudou" (hoje ação desconhecida cai em "ENTROU" — `tag` da linha 21).

**F7. D4 — `lojaUtils.js` `textoAvisoMapa` caso `SEM_CIDADE`:** `Atenção: esta entrega não é no endereço do cadastro` + ` (${cidadeCadastro})` quando houver. Só texto; os três chamadores já passam `cidadeCadastro`. Atualizar o teste do título se existir.

**F8. `ConferenciaCargaPanel.jsx` (recomendado, 3 linhas):** `quemEh` (73) e os pontos 609/650/690 já mostram `item.cidade` correto; acrescentar o rótulo curto ("· OUTRA LOJA") quando `item.localEntrega`, porque é a doca que decide o caminhão. Não depende de nada além do B5.

**F9.** `cd frontend && npm run build` limpo; `SelectBusca` em qualquer menu novo (não há previsto); nada de `window.open`; sem mudança de cache do PWA (`VERSAO` do `sw.js` não sobe).

### Manual/Clippy e novidade
Entram no **mesmo commit do "Ligar"** (regra da fatia 5, o Clippy lê o manual ao publicar o backend): `backend/manuais/abas/separacao-carga.md`, `conferencia-motorista.md`, `embarque.md` (conferência da carga), `entregas.md`, `dashboard.md` (cidades da rota do entregador), `minhas-entregas.md` (se citar a cidade). Sem rota/permissão nova ⇒ tabela `ABAS` não muda. A novidade `novidade-local-de-entrega.html` já está prevista no "Ligar".

## 5. Ordem de publicação segura

1. **Backend sozinho** (B0–B11), flags desligadas → conferir o `deployMarker` no ar e provar **diff vazio** contra o golden do B0 para o cliente A **e para o cliente B com flag desligada**.
2. **Frontend** (F2–F9), flags desligadas → nada aparece. Build + conferir o chunk no ar (marcador, não hash local).
3. **Só depois**, o "Ligar" do plano-mãe (`exibir`+`operacao`+`mapa` juntas). Aba antiga aberta quando ligar: continua funcionando (o `cidade` já vem certo; só não vê os rótulos).
4. Logo após ligar: baixar de novo uma carga na separação (a cidade só atualiza ao rebaixar) e conferir um evento da agenda.

## 6. Riscos e efeitos colaterais

| # | Risco | Mitigação |
|---|---|---|
| R1 (alto) | **Esquecer uma tela** (o risco nº 1) | Inventário da seção 2 (cada item: muda/feito/fora + motivo). O **revisor** roda `grep -rn "End_Cidade" backend/services backend/routes` e `grep -rn "cliente?\.End_Cidade\|cliente\.End_Cidade" frontend/src` e confere que **cada ocorrência está na tabela 2**; ocorrência nova que não esteja lá reprova |
| R2 (alto) | **Flag desligada ≠ idêntica** | Golden do B0 com `deepEqual`; contador de consultas às três tabelas do local = 0; `cidadeDaEntrega` devolve o mesmo valor de hoje sem `le`; nenhum campo/chave novo sem `localEntrega` |
| R3 | **Caminho quente da doca** (`biparNaCarga`, bipe a bipe) ficar lento ou quebrar com o local | `SELECT_PEDIDO` completo (decisão (e)); fail-open; teste de que o bipe do cliente A faz **0** consulta ao local com a flag desligada e no máximo 2 ligada |
| R4 | `montarCarga` é compartilhado com `sincronizar` | opção `comLocal` só no `/baixar` (B3/B4); teste do `sincronizar` inalterado |
| R5 | `anexarLocalEntrega` **muta** o objeto: `localEntrega` do Prisma é o nome da relação | nunca selecionar a relação nesses `select`; só usar o resultado de `anexarSeLigado` |
| R6 | `not`/`notIn` do Prisma excluem `null` | nenhuma consulta nova com `not`/`notIn`; o gancho B9 busca pedidos por `id: { in }` |
| R7 | **Cidade errada na agenda** | `anexarParaMapaERota` (fail-closed sem escrever); teste com leitura falhando → `atualizarEvento`/`criarEvento` **não** chamados |
| R8 | Gancho B9 duplicar/atrasar a gravação do local | só depois de gravar, `try/catch`, fora de `$transaction`, só com recurso ligado; teste: falha no gancho não desfaz a gravação |
| R9 | Versão da carga sobe e dispara avisos em separação/conferência | `versao` ali é informativa (a "carga mudou" usa `assinatura`, `separacaoCargaService.js:121`); `registrarVersaoEmbarque` já é best-effort; QA confere os dois avisos |
| R10 | Cidade do local ausente (outro endereço sem cidade, texto solto do Kit) cai no cadastro e "diz Araquari" | cai no cadastro **somente** nesse caso, igual ao `cidadeDaEntrega` do front; a tela mostra o rótulo `OUTRO ENDEREÇO` ao lado; avulso criado pela tela exige cidade (fatia 2), então só sobra o texto solto de Kit de cliente com loja |
| R11 | Etiqueta da bolsa estourar 120 mm com a linha nova | linha extra só quando fora do cadastro; teste de impressão com nome em 3 linhas |
| R12 | `$transaction`/Prisma | nenhuma nova; nenhum campo do schema tocado; `ClienteEnderecoLog` não é usado |
| R13 | `/api/ia-consulta/v1` | **não tocada** |
| R14 | Entrega já concluída por Delivery/balcão mostra a loja **atual** (não a foto) se a loja for editada/removida depois | residual aceito — decisão nº 3 |

## 7. Critérios de aceite (testáveis)

Banco local `hardt_local`; ligar via `POST /api/local-entrega/config`. Cliente **A** (sem loja), **B** (cadastro Araquari + loja Joinville com ponto), **C** (loja Joinville sem ponto). Pedidos de B: P1 Cadastro, P2 Outra loja (Joinville), P3 outro endereço (cidade Joinville), P4 sem escolha (falta), P5 anterior à loja.

### Testes automatizados de backend (`npm test` verde; prisma simulado)
1. **Flag desligada — idêntico.** Respostas do B0 == golden (`deepEqual`) para A **e** B; varredura profunda: nenhuma chave `localEntrega`; `pedidoLocalEntrega/clienteLocalEntrega/kitFestaPedido.findMany` = 0 chamadas; `_montarPedidoDelivery` devolve a mesma string de hoje.
2. **Cliente A ligado:** diff vazio contra o golden (A não tem loja).
3. **Cliente B ligado, tabela por endpoint** (`separação/baixar`, `conferência-motorista/baixar`, `conferência da carga` itens e bipe, `/entregas/gerencial`, `/entregas/:id`, `dashboards/entregador`): P1 → `cidade` Araquari sem `localEntrega`; P2/P3 → `cidade` **Joinville** + `localEntrega`; P4 → `cidade` Araquari **sem** `localEntrega` (falta = cadastro, a trava de carga é da fatia 3); P5 → Araquari. **Nenhuma resposta traz Araquari para P2/P3.**
4. **`rotaHoje.cidades`** do motorista com P1+P2 → `['Araquari','Joinville']`; com só P2 → `['Joinville']`.
5. **`cidadeDaEntrega`** (tabela pura) e **`conferenciaCarga` amostra** continua com a cidade do cadastro.
6. **Estrela (item b):** entrega P3 com `link` do Google com coordenada e sem ponto → `PATCH /prioridade` **200**; sem ponto e sem coordenada → 400 com a mensagem de hoje; cliente A/B-cadastro → régua `Ponto_GPS` como hoje (400/200 iguais ao golden); erro ao resolver o destino → cai no cadastro (log).
7. **Agenda:** `montarPedidoDelivery` para P2 traz "outra loja" + endereço da loja + cidade e **não** traz a rua de Araquari; P4 traz o aviso "Local de entrega ainda não escolhido"; leitura do local falhando → nenhum `criarEvento`/`atualizarEvento`; flag desligada → string idêntica.
8. **Gancho B9:** com recurso ligado, `gravarDoPedido` (gravado) dispara `sincronizarPedidoDelivery` do pedido e (se aprovado) sobe a versão da carga **só** de pedido PENDENTE em carga; reenvio idêntico (`gravado:false`) não dispara; flag desligada não consulta nem escreve; falha do gancho não desfaz a gravação.
9. **Falha de leitura (fail-open):** `anexarSeLigado` falhando → separação/conferência/gerencial/detalhe respondem **200** com a cidade do cadastro e log `[LocalEntrega]`; o resultado não entra no cache da config.
10. **Contrato:** nenhum campo removido/renomeado; `assinatura` da carga igual antes/depois da troca de local.

### Aceite funcional
- Cliente A sem loja → **diff vazio** em todas as telas e endpoints desta fatia.
- Cliente B (Araquari + Joinville) → **nenhuma tela mostra Araquari para a entrega de Joinville**: separação (lista, detalhe, bolsa), conferência do motorista, conferência da carga (lista, bipe, faltantes), Entregas gerencial (tabela + card), detalhe da entrega, "cidades" do dashboard do entregador, evento da agenda, folha impressa (se aprovada).
- Estrela e "Organizar rota" concordam sobre o que é "tem localização".
- NF-e/DANFE/recibo/cobrança/amostra seguem no cadastro. `cd frontend && npm run build` limpo.

### Roteiro para o QA clicar
Dados: A, B, C acima; carga #1 (motorista M1) com P1, P2, P3; pedido P4 (falta) fora de carga; Delivery com um pedido de B para a loja.

**Desktop 1280px**
1. **Embarque → Conferência da carga (bipar):** bipar P1 e P2 → a mensagem e a lista mostram "Cliente · Araquari" e "Cliente · Joinville (OUTRA LOJA)"; "Faltam bipar" idem.
2. **Separação de carga** (`/separacao-carga`): baixar a carga → cartões de P1 (Araquari) e P2/P3 (Joinville + rótulo); "Por cidade" agrupa os dois lugares em blocos separados; imprimir etiqueta da bolsa de P2 → "JOINVILLE" + linha "OUTRA LOJA", nome em 3 linhas cabe na folha. Trocar o local de P1 para a loja **depois** de baixar → só aparece ao baixar de novo.
3. **Conferência do motorista** (`/conferencia-motorista`): idem 2.
4. **Entregas** (`/entregas`, gerencial): P1/P2 entregues (concluir pelo motorista) → linha de P2 com Joinville + chip; abrir o detalhe de P2 → bloco "Entregue em" com a loja; depois **editar o endereço da loja** → o detalhe de P2 continua mostrando o endereço antigo (foto), o de um P2 ainda pendente mostra o novo.
5. **Dashboard do entregador (M1):** "Rota de hoje" lista "Araquari → Joinville".
6. **Estrela (motorista):** marcar prioridade em P3 (outro endereço, **sem ponto**, **com link do Google com coordenada**) → aceita; sem link → mensagem "não tem localização no mapa"; P1 sem GPS do cadastro → mensagem de sempre.
7. **Agenda:** pedido Delivery de B para a loja → evento do Google com o endereço/cidade da loja e "Entrega em outra loja"; trocar o pedido para o cadastro → evento volta (sem esperar outro gatilho). Pedido em "falta escolher" → linha de aviso.
8. **Folha impressa** (`/pedidos/imprimir/:id`) de P2: "End.:" do cadastro **e** "ENTREGAR EM: OUTRA LOJA — … Joinville"; imprimir no iPad na própria página (preview sem a tela do app).
9. **Versão da carga** (se aprovada): com a carga #1 impressa na v1, trocar o local de P2 → versão sobe e `ConferirFolha` do motorista mostra "Local de entrega mudou".
10. **Flag desligada:** repetir 1 a 5 e 8 com as flags desligadas → telas e JSON idênticos ao golden (diff vazio).
11. **Regressão:** NF-e, DANFE, recibo e amostra de B continuam com Araquari.

**Celular 375px (Chrome emulando iPhone SE):** separação (lista e detalhe), conferência da carga, card mobile do gerencial e detalhe da entrega, aviso D4 do mapa do motorista (`SEM_CIDADE` agora cita a cidade do cadastro) — sem rolagem lateral, textos sem corte, botões ≥ 44px.

**Revisor confere:** uso **só** de `anexarSeLigado`/`anexarParaMapaERota` (nenhum `anexarLocalEntrega` direto); `cidadeDaEntrega` única no backend; `itemPedido(` sem helper = nenhuma; `montarCarga` com `comLocal` só no `/baixar`; gancho B9 fora de `$transaction`, em `try/catch`, só com as 3 flags ligadas; nenhum `End_*` novo no `select` que vai direto para a resposta (`/gerencial`, `/:id`); `ImpressaoPedido` sem `window.open`/iframe novos; grep do inventário (R1); nenhum campo do schema removido; `deployMarker` novo; nada em NF-e, `validarPedidoEnviar`, devolução, `/api/ia-consulta/v1`.

## 8. O que NÃO fazer nesta fatia

- Não tocar em NF-e, DANFE, recibo (`reciboEspecialPdf`, `impressaoLoteService`), cobrança, NF de devolução, `validarPedidoEnviar`; não mexer em amostra.
- Não trocar a cidade do **cadastro** de relatórios de venda/comissão/metas/carteira/dashboards de recompra (resposta nº 2 do dono).
- Não adicionar `End_*` ao `select` de `/entregas/gerencial` ou `/:id` (mudaria o JSON com a flag desligada); não incluir `cidade` na `assinatura` da carga.
- Não substituir o endereço do cadastro na folha do pedido — **acrescentar** a linha "ENTREGAR EM".
- Não fazer `$transaction` nova, não mexer no schema, não escolher a loja sozinho, não cair no ponto/cidade do cadastro quando o destino é outro (exceto o fallback de cidade ausente da seção 3(a)).
- Não gravar o carimbo/foto de Delivery/balcão (decisão nº 3) nem mexer em `entregaDiretaService` (financeiro/caixa).
- Não exibir `localEntrega` na fila de pedidos online (fatia 7).
- Não publicar manual/novidade antes do "Ligar".

## 9. Decisões que precisam do DONO

1. **Folha impressa do pedido (`ImpressaoPedido`)** hoje só tem o endereço do cadastro. **Recomendo:** acrescentar a linha "ENTREGAR EM: outra loja — …" mantendo o endereço do cadastro (o papel é conferido pelo motorista; não é recibo nem NF).
2. **Trocar o local de um pedido que já está em carga deve contar como "carga mudou" (sobe a versão e a folha impressa fica "desatualizada")?** Hoje não conta, e o romaneio já impresso mostra o local antigo sem avisar. **Recomendo:** sim (pequeno; vira "Local de entrega mudou" no conferir-folha).
3. **Delivery e balcão não gravam a "foto" da loja ao entregar** (só o motorista grava). Se a loja for editada/removida **depois**, essa entrega antiga passa a mostrar a loja nova (ou o cadastro, se removida). **Recomendo:** deixar fora (mexe no caixa/financeiro, só afeta histórico, e loja raramente é removida); anotar como pendência.
4. **"Outro endereço" sem cidade** (texto solto de Kit de cliente com loja) continua com a cidade do cadastro nas telas desta fatia (com o rótulo "OUTRO ENDEREÇO" ao lado). **Recomendo:** aceitar.
5. **Google Agenda:** pedido em "falta escolher" ganha a linha "⚠ Local de entrega ainda não escolhido". **Recomendo:** sim.

Tudo o mais acima foi decidido e justificado; não precisa de resposta.

## 10. Equipe e ordem

- **1 dev-backend** primeiro (B0 → B11, sequencial; B0 antes de qualquer edição). Publica sozinho com flags desligadas.
- **1 dev-frontend** depois (F2 → F9; F5/F6 só se o dono aprovar as decisões 1 e 2). Pode começar F3/F4/F7/F8 em paralelo assim que o contrato (campo `localEntrega` + `cidade`) estiver combinado, mas só testa de ponta a ponta depois do backend.
- Depois: `qa-testador` + `revisor-codigo` em paralelo, `gerente-entrega`.
