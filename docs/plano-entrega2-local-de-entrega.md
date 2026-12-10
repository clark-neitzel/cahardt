# Plano — Local de entrega (revisão de 08/12/2026)

Substitui o plano de 25/11. Porte: **grande**. Contrato visual aprovado: `docs/proposta-local-de-entrega-telas.html`.
Instruções para o bot: `docs/ana-local-de-entrega-instrucoes.md`.

**Caso real:** cliente compra com o CNPJ de Araquari e às vezes recebe em Joinville.
**Menor conjunto que resolve:** fatias **1 a 5, ligadas juntas**. Até a fatia 7, pedido da Ana e do site chega como "Falta escolher o local" e a equipe escolhe.

## 1. Regras aprovadas pelo dono

1. Cliente sem outra loja: nada muda, nada é perguntado. Com outra loja: o pedido pergunta, sem opção pré-marcada.
2. Uma loja extra por cliente. Opções: outra loja, cadastro, outro endereço (com Cidade).
3. Faixa laranja fixa `OUTRA LOJA: <CIDADE>` (sem piscar), só quando a entrega não é no cadastro. Substitui "Diferente do cadastro". "Falta escolher o local" em vermelho.
4. Motorista: uma janela, ao tocar no botão do mapa (três botões). Nada ao finalizar.
5. Organização das entregas, mapa e divisão de cargas usam o local escolhido. Sem ponto = "sem localização", nunca o ponto do cadastro.
6. Pedido sem escolha não entra na carga.
7. Pedido já aberto quando a loja é cadastrada continua no cadastro e não trava carga (troca manual em "Alterar local").
8. Lista de Pedidos e filtro de cidade contam a cidade da entrega.
9. Nota fiscal e cobrança continuam no cadastro.
10. Ana tem as mesmas opções pela API.

## 2. O que já existe

- **F1 publicada, flags desligadas:** tabelas `clientes_local_entrega`, `clientes_local_entrega_log`, `pedidos_local_entrega`, coluna `clientes_gps_sinais.alvo`, AppConfig `local_entrega_config` (`editor|exibir|operacao|mapa`), `services/localEntregaService.js`, `routes/localEntrega.js`.
- **Endereço em texto livre no pedido** (publicado): `endereco_texto`/`link_localizacao` em `pedidos_local_entrega`, colunas no Kit Festa, API v1.9.0 (a atual é 1.10.0).

**O que na base atual contraria as regras** (caminhos a partir de `backend/`):

| Onde | Problema |
|---|---|
| `utils/enderecoEntrega.js` `resolverLocalEntrega` | escolhe a outra loja sozinho |
| idem, modo AVULSO | com Cidade preenchida, mostra só a cidade e esconde o texto |
| `services/localEntregaService.js` ~343-359 | só aceita AVULSO/CADASTRO; não limpa o link antigo |
| idem ~226 `gravarDoCliente` | sempre substitui a loja (a Ana não pode) |
| idem ~268 `desativar` | não toca nos pedidos pendentes |
| idem ~526-578 `gravarEnderecoDoKit` | texto novo do Kit não limpa escolha antiga |
| `routes/localEntrega.js` ~137-153 | quem só tem acesso a Embarque leva 403 ao escolher o local |

## 3. Desenho

### Dados (só acrescenta)
- `pedidos_local_entrega.modo`: `LOJA` | `CADASTRO` | `AVULSO` | `null`. `LOJA` é referência (editar a loja atualiza os pendentes). Ao concluir, grava a foto do endereço e `destinoConcluido`; estorno limpa.
- Colunas novas, nulas: `ClienteLocalEntrega.ativadoEm` (criar/reativar; na falta, `createdAt`) e `CongeladosPedido.localEntrega Json`.
- Config ganha `ligadoEm`. Nenhuma coluna nova em `clientes` nem `pedidos`.

### Liga e desliga
- `editor`: cadastrar loja. Pode ligar antes.
- `exibir` + `operacao` + `mapa`: **ligam juntas**. Meio ligado deixa tela e mapa dizendo coisas diferentes.
- Ligar só afeta cliente com loja ou pedido com escolha explícita.
- Quem consome consulta a flag **antes** de usar `anexarLocalEntrega` (o carregador não olha flag).

### Regra única (`resolverLocalEntrega`, nesta ordem)
1. Retirada.
2. `AVULSO` (outro endereço). Conta para motorista/mapa se tiver Cidade **ou** o cliente tiver loja ativa. O texto digitado vence a cidade solta.
3. `CADASTRO`.
4. `LOJA`.
5. Kit Festa de cliente **com** loja: texto igual ao cadastro = cadastro; rua+número+cidade iguais à loja = `LOJA`; resto = outro endereço. Kit nunca fica "falta".
6. Sem escolha = cadastro, com `faltaEscolher` quando for o caso.

**Falta escolher** = ligado, entrega PENDENTE, não cancelado/excluído, cliente com loja ativa, sem modo, não é retirada nem Kit com texto, e `pedido.createdAt >= max(ativadoEm, ligadoEm)`.
O backend **nunca recusa criar pedido** por isso. Entregue sem escolha = cadastro.

### Ponto no mapa

| Destino | Ordem de busca | Sem nada |
|---|---|---|
| Cadastro | como hoje | como hoje |
| Outra loja | ponto da loja | "sem localização" (sem geocodificar) |
| Outro endereço | coordenada do link, depois geocodificação de texto+cidade (não grava) | "sem localização" |

## 4. Fatias (nesta ordem; cada uma publica sozinha, com tudo desligado)

### Fatia 1 — Regra e dados (backend)
**Arquivos:** `utils/enderecoEntrega.js`, `services/localEntregaService.js`, `routes/localEntrega.js`, `prisma/schema.prisma`, `services/pedidoService.js`, `tests/enderecoEntregaLocal.test.js`, `tests/localEntregaService.test.js`.

1. Tirar a escolha automática da loja; adicionar `LOJA` e `faltaEscolher`.
2. `AVULSO` aceita texto + Cidade obrigatória + link. `LOJA`/`CADASTRO` limpam o link. `LOJA` sem loja = 409 `SEM_LOJA`.
3. Loja exige rua e cidade; normalizar o nome da cidade (`utils/cidade.js`).
4. Remover loja: devolver a lista de pendentes (inclusive em carga) para a confirmação; os `LOJA` viram `CADASTRO`; registrar no log.
5. Texto novo no Kit limpa o modo; trocar o cliente do pedido apaga a linha; repetir pedido não copia a escolha.
6. `Pode_Acessar_Embarque` entra em `podeMexerNoPedido` e `podeEditarPonto`; o GET devolve `podeEditar` para a tela não adivinhar.

**Risco:** alterar o que quem não tem loja recebe.
**Aceite:** `npm test` passa; para cliente sem loja o resultado é o de hoje.

### Fatia 2 — Ficha e pedido
**Arquivos:** `Clientes/DetalheCliente.jsx` (cartão "Outra loja para entrega"), `Pedidos/NovoPedido.jsx` (bloco "Entregar em"), componente novo do modal "Local de entrega", componente do mapa para o ponto da loja (não reaproveitar `ModalPontoGps`, que grava no cadastro).

1. Telas 1, 2 e o modal da tela 3 da prévia.
2. O bloco só aparece com loja ativa e substitui os campos soltos (que continuam para os demais).
3. Pedido novo: nada marcado; salvar bloqueado com o aviso. Edição: mostra o salvo. Pedido anterior à loja: Cadastro marcado.
4. Salva em dois passos. Falhou o segundo: pedido novo fica "falta escolher" + aviso; edição mantém o anterior.
5. Falhou carregar a loja: não bloqueia salvar o pedido.

**Risco:** travar o vendedor em campo; rascunho perder a escolha (`NovoPedido.jsx` ~521-536).
**Aceite:** cliente sem loja vê a tela idêntica; 375px sem rolagem lateral; menus com `SelectBusca`.

### Fatia 3 — Escritório, Delivery e carga
**Arquivos:** `components/EntregarEm.jsx`, `Pedidos/ListaPedidos.jsx` (~1785), `Delivery/DeliveryKanban.jsx`, `services/deliveryService.js`, `services/pedidoService.js` (busca ~206-209), `routes/embarques.js` (`bloqueadosParaEmbarque` ~369-405, `/pedidos-disponiveis`), `AdicionarPedidosModal.jsx` (~128-180), `DetalhesCargaModal.jsx` (romaneio), `Pedidos/etiquetaPedido.js`, `services/congeladosService.js` (`adminAprovarPedido` ~1621).

1. Faixa laranja, "Falta escolher o local", "Escolher local", "Alterar local".
2. Bloqueio de carga num lugar só: `bloqueadosParaEmbarque` cobre criar carga, adicionar e aplicar divisão.
3. Cidade da entrega na lista, no filtro/agrupamento da carga, no romaneio e na etiqueta. A busca de Pedidos passa a achar também pela cidade da entrega.
4. Delivery com "falta" não mostra "Mover para Produção".
5. Aprovação da fila: pedido da fila anterior à loja, ou retirada = `CADASTRO`; escolha `LOJA` com loja removida = `CADASTRO`.

**Risco:** `not`/`notIn` do Prisma excluem `null`; N+1 nas listas (carregar em lote).
**Aceite:** pedido com "falta" é recusado nos três caminhos de carga; pedido antigo aberto entra normalmente.

### Fatia 4 — Motorista e proteção do GPS
**Arquivos:** `Motorista/Entregas/PainelMotorista.jsx` (47-55, ~219), `Rota/RotaLeads.jsx` (~967-1012), `Dashboard/DashboardEntregador.jsx` (60-64, 113), `routes/dashboards.js` (~1108), `CheckoutEntregaModal.jsx`, `routes/entregas.js` (pendentes, concluir, prioridade ~1144, auditoria, estorno), `services/gpsClientesService.js` (`coletarSinais`), `routes/gpsClientesRoutes.js` (na-porta), `routes/caixa.js` (~620), `routes/adminDashboard.js` (`/visitas`).

1. Um componente de janela para os três botões. Abre o mapa direto no toque (`abrirLinkExterno`).
2. Texto da janela:
   - cidade diferente: "Atenção: esta entrega é em Joinville, não em Araquari";
   - mesma cidade: "Atenção: esta entrega é em outro endereço de Araquari: <rua, número>, <bairro>";
   - sem cidade: "Atenção: esta entrega não é no endereço do cadastro" (faixa `OUTRO ENDEREÇO`).
3. Destino do mapa: ponto, depois link informado, depois busca por texto com cidade. Nunca o cadastro.
4. Entrega fora do cadastro: não pergunta "na porta", não vota, não reavalia o ponto, esconde o alerta de GPS faltante; `na-porta` recusa esse pedido. `coletarSinais` exclui essas entregas (provar em teste que pedido sem linha lateral continua entrando; a detecção de baixa em lote continua vendo todos).
5. Prioridade manual e selo do Caixa/Auditoria comparam com o ponto da entrega (sem ponto = sem selo).

**Risco (alto):** mover o ponto GPS do cadastro com entrega feita em Joinville.
**Aceite:** concluir em Joinville não cria sinal nem muda o ponto de Araquari; amostra continua no cadastro.

### Fatia 5 — Mapa, divisão de cargas e rota
**Arquivos:** `routes/embarquesMapa.js` (107-262, 444-503, 574, 989, 1137), `Admin/Embarques/MapaExpedicao.jsx` (172, 262, 376, ~2243), `routes/roteirizacao.js` (70-150, 311-335).

1. `chaveLocal`: cadastro como hoje; loja `c:<uuid>:loja`; outro `p:<pedidoId>`. O backend manda a chave; a tela usa.
2. Ajuste manual de GPS no mapa vale só para itens do cadastro.
3. "Sem localização" com "Marcar o ponto da loja"; pode ir para a carga. "Falta" aparece separado, travado e fora da divisão sugerida.
4. Mudou o local ou a loja: rota salva afetada marca `recalcularNecessario` (mover `rotasComPedidos` para um service).

**Risco (alto):** o mesmo cliente passa a ter dois pinos; rota salva velha mandar para Araquari.
**Aceite:** dois pedidos do mesmo cliente (um em cada cidade) geram dois pinos e ordem coerente.

### Ligar (depois da 5)
1. `editor` ligado e a loja do cliente real cadastrada, com ponto.
2. Ligar `exibir`, `operacao` e `mapa` juntas.
3. Novidade `frontend/public/novidade-local-de-entrega.html` + `novidades.json`.

### Fatia 6 — Resto das cidades e agenda
**Arquivos:** `separacaoCargaService.js`, `conferenciaCargaService.js`, `conferenciaMotoristaService.js`, `Logistica/SeparacaoCarga/ListaPorPedido.jsx`, `routes/dashboards.js` (cidades do entregador ~1107), `ListaEntregasGerencial.jsx`, `ModalDetalheEntrega.jsx`, `routes/entregas.js` (gerencial), `googleCalendarService.js` (`montarPedidoDelivery` ~340-349).
**Risco:** esquecer uma tela e ela continuar dizendo Araquari.
**Aceite:** nenhuma dessas telas mostra Araquari para entrega em Joinville.

### Fatia 7 — API da Ana (v1.11.0 prevista)
**Arquivos:** `routes/iaConsultaRoutes.js`, `services/iaClienteService.js`, `services/congeladosService.js` (reconhecer, `criarPedidoIA`, `_respostaPedidoIA`), `controllers/congeladosController.js` (`erro()` hoje devolve sempre 400; os 409 precisam de status), `services/iaPedidoService.js`, `services/iaEnderecoPedidoService.js`, `config/iaConsultaVersao.js`, `docs/ia-consulta-api.md`, `tests/iaConsulta.test.js`.
Contrato completo em `docs/ana-local-de-entrega-instrucoes.md`. Só acrescenta; registrar aviso em `AVISOS` (`visivelParaMotorista` pode passar a `true`).
**Risco:** quebrar o fechamento de pedido do bot atual.
**Aceite:** bot atual, sem mudança, continua fechando pedido; `curl` de cada endpoint antes do commit.

## 5. Em toda fatia

1. `cd frontend && npm run build` e `npm test` no backend.
2. Subir o `deployMarker` (`routes/adminExec.js` ~67) e conferir em produção.
3. Atualizar os manuais afetados (clientes, pedidos, delivery, entregas, embarque, mapa de embarques, caixa, auditoria, saúde GPS, pedidos online) e a tabela `ABAS` se a permissão mudar.
4. `$transaction` com `{ timeout: 20000, maxWait: 10000 }`, log fora dela.

## 6. QA e revisor

- **Cliente A (sem loja):** comparar antes e depois o JSON de `/entregas/pendentes`, `/embarques/mapa`, roteirizar, `/pedidos`, `/delivery/pedidos`, `/embarques/:id`. A diferença tem que ser vazia.
- **Cliente B (Araquari + Joinville):** um pedido para cada opção; um sem escolha; um aberto antes da loja; remover a loja; loja sem ponto; loja na mesma cidade.
- Clicar nos três botões de mapa, no celular.
- Concluir entrega em Joinville e conferir que o ponto de Araquari não mudou.
- NF-e, DANFE, recibo e cobrança saem com Araquari.

## 7. O que NÃO fazer

- Não tocar em NF-e, DANFE, recibo, cobrança, NF de devolução nem em `validarPedidoEnviar`.
- Não criar coluna em `clientes`/`pedidos`; não remover campo (inclusive `alvo`, que fica sem uso).
- Não escolher a loja sozinho; não cair no ponto do cadastro quando o destino é outro.
- Não reaproveitar `ClienteEnderecoLog` (restaurar grava no cadastro).
- Não renomear nem remover campo em `/api/ia-consulta/v1`.

## 8. Perguntas ao dono — respondidas (08/12/2026)

| # | Pergunta | Resposta do dono |
|---|---|---|
| 1 | Endereço digitado solto em pedido de cliente **sem** outra loja (inclusive Kit Festa) muda motorista e mapa? | **Não.** (A escolha "só desta vez" com cidade, feita pela Ana, continua mudando.) |
| 2 | O filtro de cidade do **Relatório de Vendas** (`pedidoController.js` 1659, 1756, 1835) usa a cidade da entrega? | **Não:** continua pela cidade do cadastro. |
| 3 | Pedido do Delivery sem local escolhido pode ir para Produção? | Cliente só com o endereço da ficha segue normal e **pode** ir. Só fica parado o pedido de cliente **com** outra loja sem local escolhido. |
| 4 | A outra loja é atendida nos mesmos dias de entrega do cadastro? | **Sim.** |

Padrões menores já adotados: amostra continua no cadastro; remover a loja volta para o cadastro até os pedidos já em carga, que são listados na confirmação.

## 9. Fatia 1 — feita (ainda não publicada): o que as próximas precisam saber

- **Resolvedor** (`resolverLocalEntrega`): recebe também `pedido` e `config`. Retorna `faltaEscolher: true` só quando falta. `ligado` = `exibir` + `operacao` + `mapa` juntas; a config ganha `ligadoEm` enquanto as três estiverem ligadas.
- **Lote** (`anexarLocalEntrega`): anexa `localEntrega` quando o destino não é o cadastro **ou** falta escolher. O nome é igual ao da relação Prisma `Pedido.localEntrega`: não selecionar a relação no mesmo objeto.
- **`PUT /api/pedidos/:id/local-entrega`**: `{ modo: 'LOJA'|'CADASTRO'|'AVULSO', endereco?: { texto, cidade, linkLocalizacao } }`. O `GET` devolve `{ localEntrega, podeEditar, motivoBloqueio, faltaEscolher }`.
- **Remover a loja:** a confirmação usa `GET /api/clientes/:uuid/local-entrega?pendentes=1` (`pedidosAfetados`); o `DELETE` devolve a mesma lista.
- **Embarque** entrou na escolha do local e no ponto da loja. O endereço digitado (`/endereco-entrega`) manteve a permissão antiga, para nada mudar com tudo desligado.
- **Fatia 4:** ao concluir uma entrega `LOJA`, gravar a foto (endereço + ponto) na linha do pedido junto com `destinoConcluido`; o resolvedor já lê a foto. O estorno precisa limpar a foto e o carimbo.
- **Fatias 3 e 7:** `CongeladosPedido.localEntrega` já existe, mas as respostas atuais dos congelados o escondem (`omit`). Quem for usar precisa tirar o `omit` onde precisar do campo.
- **Fatia 7:** a API da Ana traduz `OUTRA_LOJA`→`LOJA`, `OUTRO_ENDERECO`→`AVULSO`, `SEM_LOJA`→`SEM_OUTRA_LOJA`, e não pode usar `gravarDoCliente` como está (ele substitui a loja).
- **`ligadoEm` (correção pós-revisão):** gravado **uma única vez**, na 1ª vez em que `exibir`+`operacao`+`mapa` ficam ligadas, e **nunca mais sobrescrito** — nem ao desligar e religar. Ele fica guardado no banco mesmo com o recurso desligado; a resposta de `GET /config` e o `lerConfig` só mostram a chave enquanto as três estão ligadas (desligado, a resposta é a de sempre). Motivo: regravar a data ao religar isentaria em silêncio os pedidos que estavam em "falta escolher". Valor inválido guardado é ignorado e a próxima ligação carimba de novo. Testes: `gravarConfig: ligadoEm nasce na 1ª vez…` em `localEntregaService.test.js`.
- **Pedido já aberto quando a loja foi cadastrada continua no CADASTRO** (regra do dono, vale para além do "falta escolher"): no resolvedor, se `pedido.createdAt` é anterior ao corte (`max(ativadoEm da loja, ligadoEm)`), (a) "outro endereço" **sem cidade** (só texto digitado) não vira destino e (b) texto livre do Kit não vira LOJA/OUTRO — o destino fica no cadastro e o texto segue visível só como informação (`enderecoEntregaPedido` / `kitFestaPedido.enderecoEntrega`). Escolha explícita continua valendo em pedido antigo: modo `LOJA`, modo `CADASTRO` e avulso **com cidade**. Sem `pedido`/`createdAt` no argumento a regra não liga (comportamento anterior). `pedidosAfetadosPelaLoja` passa `createdAt` e `config`, então pedido antigo não aparece como "afetado" pela remoção da loja. Consequência: quem digitar texto (sem cidade) num pedido antigo depois da loja existir não muda o destino; para mudar tem que usar o seletor de local (avulso com cidade).
- **`PUT /api/pedidos/:id/local-entrega` não apaga mais, em silêncio, o endereço/link digitados:** se a escolha (CADASTRO, LOJA ou AVULSO com outro texto/link) apagaria ou trocaria `endereco_texto`/`link_localizacao` já gravados, exige a **mesma permissão do `PUT /endereco-entrega`** (admin, Delivery, dono do pedido fora de carga; Kit: admin/kitFesta). Sem ela: `403 SEM_PERMISSAO`, nada gravado. Quando apaga, grava `AuditLog` `ENDERECO_ENTREGA_EDITADO` (`via: 'local-entrega'`, `antes`/`depois` com texto e link). Quem só tem Embarque continua escolhendo o local quando isso não apaga nada digitado (reenviar o mesmo avulso também passa). O front deve tratar o 403 com mensagem clara.

- **Fatia 7 — feita (v1.11.0, ainda não publicada):** `backend/services/iaLocalEntregaSerializer.js` (vocabulário `OUTRA_LOJA|CADASTRO|OUTRO_ENDERECO` ↔ `LOJA|CADASTRO|AVULSO`, validação da escolha pelas MESMAS funções do app, `locaisEntrega`/`localEntrega`) e `backend/services/iaLocalEntregaService.js` (`POST /cliente/local-entrega` e `POST /cliente/pedido/local-entrega`). `gravarDoCliente` ganhou o parâmetro `somenteSeNaoTem` (só cria; a tela do cadastro não passa e fica como era). `CongeladosPedido.localEntrega` agora é lido nas respostas da IA (`modo` entrou no select do pedido). Plano: `docs/plano-fatia7-local-de-entrega.md`; contrato do bot: `docs/ana-local-de-entrega-instrucoes.md`. Recurso desligado = nenhuma chave nova e resposta idêntica à 1.10.0 (provado por golden em `tests/localEntregaFatia7.test.js`).

### 9.x Pendências herdadas da revisão da fatia 1 (tratar ANTES de ligar qualquer consumidor — fatia 3 em diante)
- `ligadoEm` hoje é escondido dentro de `lerConfig()` (`publica()`), então o resolvedor recebe a config pública. Com ligação PARCIAL (ex.: as 3 flags ligaram e depois só `mapa` foi desligada) o corte `max(ativadoEm, ligadoEm)` cai para só `ativadoEm` e pedido anterior à ativação pode resolver como LOJA/PEDIDO. Correção: `ligadoEm` fica disponível internamente ao resolvedor e é filtrado só na resposta do `GET /config`.
- Teste `localEntregaRotas.test.js` (3º teste) falhou 1 vez em 21 execuções (resposta HTML em vez de JSON): possível rota não montada no servidor de teste. Investigar para não virar flake no CI.
