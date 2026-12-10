# Plano executável — Fatia 5: Mapa, divisão de cargas e rota (Local de entrega)

Porte: **grande** (mexe na divisão de cargas da expedição, na rota do motorista e na marcação de "rota salva velha"; fiscal NÃO é tocado). Base: worktree `feat/local-entrega-telas`, fatias 1 a 4 publicadas, flags desligadas.
Contrato visual: `docs/proposta-local-de-entrega-telas.html`. Plano-mãe: `docs/plano-entrega2-local-de-entrega.md` (regra 5 e 6, seção "Fatia 5", ponto no mapa da seção 3, notas 9.x). Fatias anteriores: `docs/plano-fatia3-local-de-entrega.md`, `docs/plano-fatia4-local-de-entrega.md`.
Escopo: **mapa da expedição + divisão de cargas + roteirização do motorista + marca de "rota salva desatualizada"**. Cidades do resto do sistema (separação, conferência, agenda, dashboard `cidades`) são da fatia 6 e a API da Ana é da fatia 7 — NÃO entram.
Tudo continua **invisível com as flags desligadas** (resposta byte a byte igual a hoje).

## 1. Entendimento

Com `exibir`+`operacao`+`mapa` ligadas:

1. O mapa da expedição, a "Sugerir divisão", o "Recalcular preciso" e o "Organizar rota" do motorista usam **o local da entrega** (outra loja ou outro endereço), nunca o ponto/endereço do cadastro quando o destino é outro.
2. O mesmo cliente com dois pedidos em lugares diferentes (um no cadastro/Araquari, outro na loja/Joinville) vira **dois pinos**, duas paradas, e pode cair em cargas diferentes. "Mover leva tudo junto" passa a significar "tudo do mesmo local".
3. Pedido **"falta escolher"** não vira pino, não se move, não entra na divisão sugerida: aparece numa seção própria, travada, com o botão "Escolher local".
4. Pedido **"sem localização"** (loja sem ponto marcado, ou outro endereço que não se consegue localizar) continua aparecendo em "Sem localização", **pode ir para a carga**, e a tela oferece "Marcar o ponto da loja".
5. O ajuste manual de GPS no mapa (ficha do cliente) vale **só para itens do cadastro**. O ponto da loja é ajustado/marcado pelo caminho próprio da loja (`PUT /clientes/:uuid/local-entrega/ponto`) — nunca grava `Cliente.Ponto_GPS`.
6. Mudou o local do pedido ou a loja → toda **rota salva** (`roteirizacoes`) que cita o pedido recebe `resumo.recalcularNecessario = true`. `rotasComPedidos` sai de `embarquesMapa.js` e vira função de um service.
7. NF-e, DANFE, recibo e cobrança continuam no cadastro. Amostra e cobrança continuam no cadastro (decisão do dono) — no mapa ficam no pino do cadastro.
8. Cliente sem outra loja, ou flag desligada: **nada muda** (mesmos JSONs, mesma chave `c:<clienteId>`, mesmas telas).

Interpretação adotada: "fora do cadastro" = `localEntrega.origem` em (`LOCAL_CLIENTE`, `PEDIDO`) e sem `faltaEscolher` (helper `entregaForaDoCadastro`, já existe). "Falta escolher" = `localEntrega.faltaEscolher === true` (origem `CADASTRO`).

## 2. Mapa do código real (confirmado lendo os arquivos)

Os números de linha que o dono citou (107-262, 444-503, 574, 989, 1137) conferem com o arquivo atual; abaixo os exatos.

### Backend (`backend/`)

| Tema | Onde |
|---|---|
| `SELECT_CLIENTE_GPS` 107-112 (tem `End_*` menos `End_Complemento`); `SELECT_PEDIDO_MAPA` 113-121 (**não** tem `statusEnvio`, `cancelado`, `createdAt`, que o carregador do local usa — sem eles ele faz +1 consulta) | `routes/embarquesMapa.js` |
| `montarEntrega(p)` 156-177: posição = `parsePontoGPS(p.cliente.Ponto_GPS)`, `cidade`/`endereco` do **cadastro**, `travado = statusEntrega !== 'PENDENTE'`. `montarAmostra` 179-202 e `montarCobranca` 204-228 (cadastro; **não mudam**) | idem |
| `completarComGeocode(itens, clientePorItem)` 230-262: para quem não tem `gps`, geocodifica **o endereço do cadastro do cliente** (cache 24h por endereço em `geocodeCache`, 1 req/s, teto 15s). É aqui que a loja de Joinville seria posicionada em Araquari se nada mudasse | idem + `services/gpsClientesService.js` 763-840 (`geocodeEndereco`, cache por chave de endereço, não por cliente) |
| `carregarItens` 267-343: `livres` (`wherePedidosLivresParaEmbarque`) + `emCargas` (`whereElegivelNaCarga`), monta itens, `clientePorItem` 329-331, geocodifica 334; devolve `entregas` (com gps), `amostras`, `cobrancas`, `semGps`, `geocodificadas`, `geocodePendentes`. Usado por **`GET /mapa` (541) e `POST /sugerir-divisao` (614)** | idem |
| `chaveLocal` 444 (`c:<clienteId>` / `l:<leadId>` / `i:<id>`) e `agruparPorLocal` 447-461: **única** chave de parada no backend (usada em 712 e 1095) | idem |
| `rotasComPedidos(pedidoIds, cargasAfetadas)` 472-504: peneira 1 = rotas dos motoristas das cargas; peneira 2 = `jsonb` que cita o pedido em `sequencia`/`semGPS`. Único chamador: 1681 (bloco "Cache de rota dos motoristas", 1653-1735, que **remove** os pedidos movidos e marca `recalcularNecessario`) | idem |
| `POST /sugerir-divisao` 574-986 (aprox.): `locais = agruparPorLocal([...entregas, ...amostras, ...cobrancas])` 712; `fixos` por item `travado` 719-737; `semGps` fora da divisão (avisos 740-745); matriz OSRM 747; distribui itens 831- | idem |
| `POST /estimar-rotas` 989-1134: **não passa por `carregarItens`** — monta os itens de novo a partir de ids (1034-1046), geocodifica 1060 e agrupa por local 1095. Se só o `/mapa` e o `/sugerir` forem corrigidos, o "Recalcular preciso" mede a parada de Joinville em Araquari | idem |
| `POST /aplicar-divisao` 1137-1765: só trabalha com **ids** (`tipo:id`); já chama `bloqueadosParaEmbarque` (1416) para quem **entra** em carga — que desde a fatia 3 recusa "falta escolher"; `$transaction` com `{ timeout: 20000, maxWait: 10000 }` (1630) | idem |
| `bloqueadosParaEmbarque` 373-406 (recusa `localEntrega.faltaEscolher`); `wherePedidosLivresParaEmbarque` 204-217 | `routes/embarques.js` |
| `resolverLocalEntrega` 293-358 (devolve `ponto` da loja/avulso ou `null`, **nunca** o do cadastro quando o destino é outro; `linkLocalizacao` quando há); `entregaForaDoCadastro` (exportado) | `utils/enderecoEntrega.js` |
| `anexarSeLigado(pedidos, { propagar })` 867-880 (única porta; flag desligada = só a config em cache, nenhuma outra consulta); `anexarLocalEntrega` 806-862 (anexa `localEntrega` só quando origem ≠ CADASTRO **ou** `faltaEscolher`; 1 consulta por tabela, kit em lote); `lerConfigInterna` 72 | `services/localEntregaService.js` |
| `POST /` 54-388: lock OSRM, `findMany` 64-91 (cliente só com `UUID, NomeFantasia, Nome, Ponto_GPS, End_Logradouro, End_Numero, End_Cidade`), `parsePontoGPS(p.cliente?.Ponto_GPS)` 107, motivo `'Sem GPS no cadastro'` 146 e 346, `sequencia.push` 315 (`endereco` do cadastro 321, `gps`), `resumo.recalcularNecessario:false` 358, `upsert` por `vendedorId`. **Roteiriza por PEDIDO** (cada pedido é uma parada), não por cliente | `routes/roteirizacao.js` |
| `GET /` 406-441 (devolve a rota salva + `recalcularNecessario`); `POST /recalcular-etas` 463-595 (só horários, mantém a marca) | idem |
| Quem **grava** local/loja (candidatos a "marcar rota salva"): `gravarDoCliente` 268, `desativar` 358, `gravarPontoDoCliente` 399, `gravarDoPedido` 505, `limparDoPedido` 552, `gravarEnderecoDoPedido` 611, `gravarEnderecoDoKit` 686, `gravarDaFila` 1141, `gravarConfig` 98; e `services/pedidoService.js` ~801 (trocar o cliente do pedido apaga a linha do local) | `services/localEntregaService.js`, `services/pedidoService.js` |

### Frontend (`frontend/src/`)

| Tema | Onde |
|---|---|
| `chaveCliente(p)` 172-176: **espelho** do `chaveLocal` do backend (`c:` / `l:` / `i:`); usada em 446 (`gruposCliente`), 478 (`gruposSemLocalizacao`), 577 (`paradasPorCliente`) | `pages/Admin/Embarques/MapaExpedicao.jsx` |
| `todas` 370-385: junta `entregas+amostras+cobrancas+semGps` e aplica `gpsAjustado[clienteId]` a **todos** os itens do cliente (376-377) — hoje certo, com a loja vira bug | idem |
| `gruposCliente` 443-469 (posição do pino = melhor ponto do grupo; `cidade`/`endereco` = do 1º item); `gruposSemLocalizacao` 474-492; `paradasPorCliente` 574-587 (nº de paradas e pontos para a estimativa local ≈) | idem |
| `mover`/`moverGrupo` 618-660 ("leva tudo junto" = itens do grupo); `sugerir` 700-840 (manda **ids**, lê `grupos[].itens[{tipo,id}]`); `recalcular` 843-883; `confirmar`/`aplicar` 904-1000 | idem |
| Pinos 1105-1170 (um por `gruposComPino`, chips `FORA`/`PREPARAR`/tipos); `sel`/`focarCliente` 1238-1242; cartão do pino 1657-1750 (botão "Dados do cliente" 1713-1721; texto "posição pelo endereço do cadastro (aproximada)" 1722-1726); lista "Clientes no mapa" 2198-2227; "Sem localização" 2230-2301; `ClientePopup` + `onAtualizado` → `setGpsAjustado` 2309-2335 | idem |
| Aviso amarelo da rota salva ("A expedição mudou sua carga…") 2555-2561; ordenação pela rota salva **por `pedidoId`** 2194-2214 e `mapaRota[pedidoId]` 1594-1597 — nada ali usa o `gps`/`clienteId` congelados em `sequencia` | `pages/Rota/RotaLeads.jsx` |
| Já prontos: `ModalPontoLoja` (devolve "lat,lng", **nunca grava**), `salvarPontoLoja(uuid, ponto)` (`PUT /clientes/:uuid/local-entrega/ponto`), `useModalLocalEntrega` (janela "Escolher/Alterar local"), `FaixaOutraLoja`, `FaixaFaltaEscolher`, helpers `foraDoCadastro`, `rotuloDaFaixa`, `centroDaCidade` | `components/LocalEntrega/*`, `services/localEntregaService.js` |

### Grep em todo o repositório — consumidores do ponto/cidade do cliente em mapa, rota, divisão, ordem (conferido)

- **Mudam nesta fatia:** `embarquesMapa.js` (3 rotas de leitura/cálculo), `roteirizacao.js` (`POST /` e `GET /`), `MapaExpedicao.jsx`, texto do aviso em `RotaLeads.jsx`.
- **Já tratados (fatias 3/4), não tocar:** `PainelMotorista.jsx`, `RotaLeads.jsx` `CardEntregaPendente`, `DashboardEntregador.jsx`/`routes/dashboards.js` (`proximas`), `CheckoutEntregaModal.jsx`, `routes/entregas.js` (`/pendentes`, `prioridade`), `routes/caixa.js`.
- **Ordem das entregas do motorista:** `GET /entregas/pendentes` ordena por `prioridadeEntrega` e depois por nome fantasia (`entregas.js` 195); `prioridadeEntrega` é **por pedido**; a rota organizada é lida por `pedidoId` no front. Nada disso é por `clienteId` → não precisa mudar; só a **geografia** do "Organizar rota" (que é `roteirizacao.js`) precisa.
- **Otimização:** só existe OSRM (`osrmService`: `trip`/`table`/`route`) em `roteirizacao.js`, `embarquesMapa.js` e `divisaoCargasService.js` (este só recebe matriz e coordenadas — **não muda**). Não existe otimização por Google; os `maps.google.com/dir` do front são botões de abrir mapa (fatia 4).
- **Cache de geocodificação:** `geocodeCache` em `gpsClientesService.js` é por **endereço escrito** (não por cliente) → seguro para loja/avulso. Outros usos de `geocodeEndereco` (`clienteEnderecoHistoricoService`, selo `enderecoVsGps`) são do cadastro — não mudam.
- **Persistência por `clienteId` no front:** só `gpsAjustado` (memória da sessão, corrigir) — `useFiltrosSalvos('mapa-expedicao')` guarda só `horaSaida`/`tempoParadaMin`; âncoras são por **motorista**; nenhum `localStorage` por cliente. No backend: `Roteirizacao.sequencia[].clienteId` é só informativo (nada lê).
- **Sem relação (conferido):** `mapaClientesService`/`MapaClientes.jsx` (mapa de clientes = cadastro), `PendenciaRotaGateway.jsx` (visitas), `Atendimentos`, `Leads`, amostra (`entregas.js`, `adminExec.js` 573 — amostra fica no cadastro), `/api/ia-consulta/v1` (não toca). `agentePoliticaPadrao.js` lista `GET /api/embarques/mapa` como "externo" (só política de permissão do agente): a resposta só **ganha** campos, nada some.

## 3. Decisões do arquiteto (para o dev não precisar decidir)

**(a) Fonte única do local = `localEntrega` resolvido no servidor por `anexarSeLigado(pedidos, { propagar: true })`.** Falha de leitura (banco lento) **propaga** → a rota responde erro claro em vez de posicionar Joinville em Araquari em silêncio. Mensagem: "Não deu para ler o local de entrega dos pedidos agora. Tente de novo." (o front já trata erro do `/mapa` com a tela "Não deu para carregar o mapa"). Exceção: `GET /roteirizar` (só leitura da rota salva) usa o modo tolerante. Flag desligada = nenhuma consulta nova (só a config em cache).

**(b) Três funções puras novas em `utils/enderecoEntrega.js`** (exportadas, testadas sem banco, usadas pelas duas rotas — mapa e roteirização):
1. `chaveLocalDaEntrega(item, le)`: `le` ausente ou origem `CADASTRO`/`RETIRADA` → **a chave de hoje** (`c:<clienteId>` / `l:` / `i:`); `LOCAL_CLIENTE` → `c:<clienteId>:loja`; `PEDIDO` → `p:<pedidoId>`. Amostra e cobrança **sempre** a chave de hoje (decisão: ficam no cadastro). Dois pedidos para a mesma loja caem na mesma chave (uma parada); dois "outro endereço" são paradas separadas (decisão (j)).
2. `coordenadaDoLink(link)`: extrai "lat,lng" de links do Google Maps/WhatsApp sem rede (`@lat,lng`, `?q=lat,lng`, `ll=`, `query=lat,lng`, `!3dLAT!4dLNG`), valida faixa do Brasil (mesma caixa de `dentroDoBrasil`); link curto (`maps.app.goo.gl`, `goo.gl`) → `null` (seguir redirecionamento é rede dentro da requisição: **fora de escopo**).
3. `pontoDaEntrega(le)` → `{ ponto: 'lat,lng'|null, origem: 'ponto'|'link'|null }` só para origem fora do cadastro: `pontoValido(le.ponto)` → senão `coordenadaDoLink(le.linkLocalizacao)` → senão `null`. **Nunca** devolve o cadastro.

**(c) Contrato aditivo do payload do mapa** (o front tolera campo ausente; flag desligada = nenhum campo novo, nenhuma chave nova):
- cada item de **pedido** com `localEntrega` fora do cadastro ganha `localEntrega` (o objeto resolvido, o mesmo contrato das fatias 3/4) e `chaveLocal`; seus `cidade`, `endereco` (texto do local) e `gps`/`origemGps` passam a ser **os da entrega**. Item de cadastro/amostra/cobrança: **sem** `chaveLocal` (o front usa a chave de hoje quando ela não vem).
- `origemGps`: `'gps'` (ponto da loja/avulso ou coordenada do link) ou `'endereco'` (geocodificado, aproximado ≈). Mesma semântica de hoje.
- novo array de topo **`faltaEscolher`** (só existe com o recurso ligado): pedidos em "falta escolher" — livres **e** os raros já dentro de carga. Cada um: `{ tipo:'pedido', pedidoId, numero, etiqueta, clienteId, clienteNome, cidade (do cadastro), valorTotal, dataVenda, embarqueId, localEntrega }`. **Não** entram em `entregas`, `semGps`, `locais`, nem na estimativa. Consequência: front antigo (aba aberta) simplesmente não os vê — por isso o "Ligar" só acontece depois do front novo publicado.
- `semGps[].motivo` novo, por caso (texto pronto, em português):
  - loja sem ponto: "A outra loja (Joinville) ainda não tem o ponto marcado no mapa";
  - outro endereço sem cidade/ponto/link localizável: "Endereço digitado sem cidade — não dá para localizar no mapa";
  - outro endereço não encontrado: "Endereço de entrega (Joinville) não localizado no mapa — informe o link da localização no pedido".

**(d) Geocodificação por item, não por cliente.** `clientePorItem` passa a mapear o item para **o endereço a geocodificar** ou `null`: cadastro → cliente (igual a hoje); `LOCAL_CLIENTE` → **`null` (nunca geocodifica; regra do plano-mãe)**; `PEDIDO` → só se tiver **cidade**: `{ End_Logradouro: texto ou rua, End_Numero, End_Bairro, End_Cidade: le.cidade, End_Estado, End_CEP }` montado de `le.endereco` (texto livre vai como logradouro). Sem cidade = não geocodifica. Ordem de posição do avulso: `le.ponto` → coordenada do link → geocodificação (≈) → "sem localização". `completarComGeocode` ganha: item com `semGeocode`/motivo já definido (loja sem ponto, avulso sem cidade) **não** é geocodificado e mantém o motivo da decisão (c). O `GEOCODE_BUDGET_MS` e o cache continuam valendo.

**(e) "Falta escolher" fora da divisão.** `carregarItens` separa cedo: pedido com `localEntrega.faltaEscolher` sai de `livres`/`emCargas` antes de montar itens e vai para `faltaEscolher`. `POST /sugerir-divisao` não o enxerga (ganha 1 aviso: "N pedido(s) sem local de entrega escolhido ficaram fora da divisão — veja 'Falta escolher o local'"; sem chave nova na resposta). `POST /estimar-rotas`: id de pedido em "falta" que chegue por engano vira item de `semGps` com motivo "falta escolher o local de entrega" (não é medido). `aplicar-divisao` já recusa quem **entra** em carga (fatia 3); **nada** a mudar ali.

**(f) Pedido "falta escolher" já dentro de carga (raro: escolha desfeita ou cliente trocado depois de embarcar).** Fica na carga (nada o remove), aparece na seção "Falta escolher o local" indicando a carga, não tem pino e não entra em cálculo. No **"Organizar rota" do motorista** ele é tratado **como cadastro** (é o que o botão de mapa dele já faz — fatia 4). Registrado como decisão do dono nº 5.

**(g) Roteirização do motorista (`roteirizacao.js`):** depois do `findMany` (64-91) → `anexarSeLigado(pedidos, { propagar: true })` (catch existente libera o lock e responde 500). Ponto por pedido: fora do cadastro → `pontoDaEntrega(le)`; senão `Ponto_GPS` do cadastro (hoje). **Sem geocodificação** na rota (o lock OSRM está tomado e o Nominatim é 1 req/s): fora do cadastro sem ponto/link → `semGPS` com motivo "Sem localização da entrega (Joinville) — peça ao escritório para marcar o ponto" (fica no fim da lista, como hoje). O mapa da expedição, que geocodifica, pode mostrá-lo como ≈ — divergência aceita (decisão do dono nº 4). Item de `sequencia` fora do cadastro: `endereco` = texto do local, e **acrescenta** `cidade`, `chaveLocal`. Item de cadastro: objeto idêntico ao de hoje. A rota por pedido já dá dois pontos para o mesmo cliente — só a origem do ponto muda.

**(h) Marca de "rota salva desatualizada" — service novo `services/rotaSalvaService.js`** (só `prisma`; não importa `localEntregaService`, para não criar ciclo):
- `rotasComPedidos(pedidoIds, cargasAfetadas)` **movida sem alterar** (e `embarquesMapa.js` passa a importar; o bloco 1653-1735 (try 1671, `temMovido` 1686, catch 1727) fica como está, só troca a origem do import). Aceitar `pedidoIds` vazio sem consulta.
- `marcarRecalcularPorPedidos(pedidoIds)`: acha as rotas pela peneira `jsonb` (`cargasAfetadas = null` — só rota que **cita** o pedido) e, se ainda não estiver marcada, `update` do `resumo` com `recalcularNecessario:true` (mesmo gesto do ramo "temMovido=false" de 1688-1697). Não remove paradas, não recalcula totais, não apaga rota. Nunca lança (try/catch + log `[RotaSalva]`); roda **fora** de qualquer transação.
- `marcarRecalcularPorClientes(clienteUuids)`: acha os pedidos PENDENTES **em carga** desses clientes (`embarqueId: { not: null }` aqui é o que se quer — não há armadilha de `null`) e chama o anterior.
- `estaDesatualizada(rota, { pedidos })` (cinto, decisão (i)).

**(i) Ganchos de marcação (em `localEntregaService.js`, via helper interno `marcarRotasSeLigado`, que só age com as 3 flags ligadas — flag desligada = zero consulta, zero escrita).** Chamam depois de gravar com sucesso e **só quando mudou** (`gravado:true`): `gravarDoPedido`, `limparDoPedido`, `gravarEnderecoDoPedido`, `gravarEnderecoDoKit`, `gravarDaFila` (por `pedidoId`); `gravarDoCliente` (endereço/ponto da loja mudou), `gravarPontoDoCliente`, `desativar` (por cliente); `pedidoService` ao trocar o cliente do pedido (depois da transação); e `gravarConfig` quando as três flags passam de "não ligadas" para "ligadas" **ou** o contrário (marca as rotas de clientes que têm loja ativa — a mudança de significado do ponto vale nos dois sentidos). **Cinto (recomendado):** no `GET /roteirizar`, com recurso ligado, compara a `chaveLocal` guardada em cada item da `sequencia`/`semGPS` (ausente = `c:<clienteId>`) com a atual dos pedidos ainda PENDENTES; qualquer diferença → responde `recalcularNecessario:true` (e grava a marca, best-effort). Cobre ligar por fora, escrita que escape dos ganchos e a corrida entre "Organizar rota" e uma troca de local (o `POST /roteirizar` regrava `recalcularNecessario:false` ao final). Flag desligada = nenhuma consulta nova.

**(j) Um "outro endereço" = uma parada por pedido (`p:<pedidoId>`)**, como no plano-mãe. Dois pedidos do mesmo cliente para o mesmo endereço digitado viram dois pinos sobrepostos (raro); acesso garantido pela lista "Clientes no mapa". Não normalizar endereço digitado para agrupar (risco de juntar paradas diferentes).

**(k) Ajuste de GPS no mapa (front):** `gpsAjustado[clienteId]` só se aplica a itens **sem** `localEntrega` fora do cadastro. Novo `pontoLojaAjustado[clienteId]` (memória da sessão, como o outro) só se aplica a itens `LOCAL_CLIENTE`. Fluxos novos: "Marcar o ponto da loja" (item `LOCAL_CLIENTE` sem ponto, na seção "Sem localização") e "Ajustar o ponto da loja" (pino de loja, no cartão) → `ModalPontoLoja` (centro = `centroDaCidade`) → `localEntregaService.salvarPontoLoja(clienteId, ponto)` → grava em `clientes_local_entrega.ponto_gps` (nunca em `clientes`) → atualiza a memória e o pino aparece/mexe sem recarregar o mapa nem tocar no rascunho. Para "outro endereço" sem localização: botão "Alterar local do pedido" (`useModalLocalEntrega`) para colar o link/ajustar o texto — não existe ponto avulso para marcar no mapa. O botão "Dados do cliente" continua (ficha), com a linha "O ponto desta parada é da outra loja: ajustar o GPS na ficha muda só o cadastro" nos pinos fora do cadastro.

**(l) O que o Luke/Ana/outros não sentem:** só campos novos opcionais; `/api/ia-consulta/v1` intocada.

## 4. Plano de execução

### dev-backend (nesta ordem)

**B0. Rede de proteção ANTES de mexer (flag desligada = idêntico):** gerar o "golden" do HEAD atual (commit `5f4715f4`) e guardar como fixture em `backend/tests/helpers/`: respostas de `GET /embarques/mapa`, `POST /embarques/sugerir-divisao` (com `osrm` simulado), `POST /embarques/estimar-rotas`, `POST /roteirizar` e `GET /roteirizar` para um cenário com cliente B (loja Joinville, linhas `LOJA`/`AVULSO` **existentes no banco simulado**), cliente A e amostra/cobrança. Esse arquivo é o oráculo do "byte-idêntico". Também um teste de **caracterização** do bloco de rota salva do `aplicar-divisao` (remove paradas movidas, marca `recalcularNecessario`, apaga rota que ficou vazia) — hoje não há teste nenhum de `embarquesMapa`/`roteirizacao`.

**B1. `utils/enderecoEntrega.js`:** `chaveLocalDaEntrega`, `coordenadaDoLink`, `pontoDaEntrega` (decisão (b)); exportar. Funções puras, sem import novo.

**B2. `services/rotaSalvaService.js` (novo):** mover `rotasComPedidos` (472-504) para lá; `marcarRecalcularPorPedidos`, `marcarRecalcularPorClientes`, `estaDesatualizada` (decisões (h)(i)). `embarquesMapa.js`: trocar a definição local pelo import; o bloco 1653-1735 **não muda de comportamento**.

**B3. `routes/embarquesMapa.js`:**
1. `SELECT_PEDIDO_MAPA` ganha `statusEnvio: true, cancelado: true, createdAt: true` (insumo do resolvedor; a resposta é montada à mão, nada vaza). `SELECT_CLIENTE_GPS` ganha `End_Complemento: true` (completa o cadastro para o resolvedor; sem efeito na resposta).
2. `montarEntrega(p)`: se `p.localEntrega` fora do cadastro → `gps` = `pontoDaEntrega(le)`, `cidade = le.cidade`, `endereco = le.texto || ''`, `origemGps = 'gps'` quando há ponto/link, e acrescenta `localEntrega: le`, `chaveLocal`. Senão: **o corpo de hoje, sem mexer** (inclusive a ausência das chaves novas).
3. `carregarItens`: depois de buscar `livres` e `emCargas` e **antes** de montar (326): `await anexarSeLigado([...livres, ...emCargas], { propagar: true })`; separar `faltaEscolher` (decisão (e)); `clientePorItem` conforme decisão (d); item `LOCAL_CLIENTE` sem ponto e `PEDIDO` sem cidade recebem `semGeocode` + motivo. Retorno ganha `faltaEscolher` (array; vazio e **omitido da resposta** com recurso desligado). Preservar o formato de `entregas/amostras/cobrancas/semGps` de hoje.
4. `completarComGeocode` (230-262): respeitar `semGeocode` e o motivo já posto; aceitar `clientePorItem.get(e) === null`.
5. `chaveLocal` (444): passa a delegar a `chaveLocalDaEntrega` (cadastro = a chave de hoje; **manter o nome exportado/usado** em 447-461).
6. `GET /mapa`: devolve `faltaEscolher` **só** quando o recurso está ligado (`...(ligado ? { faltaEscolher } : {})`).
7. `POST /sugerir-divisao`: nada muda no algoritmo (`locais` já nascem por `chaveLocal`); ganhar o aviso do item (e). `fixos`/`travado` continuam por local (o travado de Araquari não prende o de Joinville — é o desejado).
8. `POST /estimar-rotas` (1034-1060): mesmo `anexarSeLigado` + `montarEntrega` + `clientePorItem` conforme (d); "falta" → `semGps` (decisão (e)).
9. `aplicar-divisao`: só trocar o import de `rotasComPedidos`. Nenhuma outra mudança.

**B4. `routes/roteirizacao.js`** (decisão (g)): `anexarSeLigado(pedidos, { propagar: true })` logo depois de 91; no laço 105-125 escolher o ponto por pedido; motivo de `semGPS` por caso (3 lugares: o retorno antecipado 138-148, o `sem_final` ~344-347 e a prioridade sem ponto 112); `sequencia.push` (315): `endereco` do local + `cidade` + `chaveLocal` **só** quando fora do cadastro; `GET /` (406-441): cinto (decisão (i)), modo tolerante. `recalcular-etas` não muda.

**B5. Ganchos de marcação** (decisão (i)): helper `marcarRotasSeLigado` em `localEntregaService.js`; chamadas após cada gravação com `gravado:true` e em `gravarConfig` (transição); `pedidoService.js` após a transação da troca de cliente. Tudo em `try/catch` com log `[LocalEntrega]`; nunca desfaz nem atrasa a gravação (o `await` é depois de gravar, fora de `$transaction`).

**B6. Testes** (`backend/tests/localEntregaFatia5.test.js` + tabela das funções puras em `enderecoEntregaLocal.test.js`; ver seção 7) e atualizar `docs/`: nada em `backend/docs/ia-consulta-api.md` (API da Ana intocada).

**B7. Subir `deployMarker`** (`routes/adminExec.js` 106, hoje `local-entrega-fatia4-2026-12-09`) para `local-entrega-fatia5-2026-12-…`.

### dev-frontend (depois do backend publicado; tolera campo ausente)

**F1. `MapaExpedicao.jsx` — chaves e grupos:** `chaveCliente(p)` (172) → `p.chaveLocal ?? (legado: c:/l:/i:)`. O resto (`gruposCliente`, `gruposSemLocalizacao`, `paradasPorCliente`, pinos, `sel`) já deriva dela. `gruposCliente` ganha `localEntrega` do 1º item (rótulo do grupo). Nada de `clienteId` como chave de agrupamento em lugar nenhum (grep antes e depois).

**F2. Ajustes de GPS (decisão (k)):** `todas` (370-385): `gpsAjustado` só em item sem `localEntrega` fora do cadastro; `pontoLojaAjustado` só em item `LOCAL_CLIENTE`. Estado novo `pontoLojaAjustado`; `ModalPontoLoja` + `salvarPontoLoja`; botões "Marcar o ponto da loja" (Sem localização) e "Ajustar o ponto da loja" (cartão do pino). Tratar `403` com mensagem clara (a permissão é a do servidor; quem chega ao mapa já é admin/Pode_Acessar_Embarque, ambos aceitos pelo `podeEditarPonto`). Texto do cartão (1722-1726): "posição pelo endereço **digitado** (aproximada)" quando o item é fora do cadastro.

**F3. Identificação dos dois pinos:** cartão do pino (1657-1750) e lista "Clientes no mapa" (2198-2227) mostram `FaixaOutraLoja` (rótulo `rotuloDaFaixa(le)`, cidade) para grupos fora do cadastro e `Cliente · Joinville` no título; o pino ganha o chip `LOJA` / `OUTRO END.` (mesmo estilo dos chips `FORA`/`PREPARAR`, 1141-1153). Cadastro: idêntico a hoje.

**F4. Seção "Falta escolher o local"** (vermelha, acima de "Sem localização"; só se `dados.faltaEscolher?.length`): um cartão por pedido (cliente, etiqueta, cidade do cadastro, carga se houver, `FaixaFaltaEscolher`), **sem** seletor "Mover para…", cadeado, botão "Escolher local" (`useModalLocalEntrega`; ao salvar → `carregar()` **sem** `limparRascunho`). Não entram em `todas`, nem em `rascunho`, nem no payload de `sugerir`/`recalcular`. 375px: cartão em coluna, botão com `min-h-[44px]`.

**F5. "Sem localização"** (2230-2301): usar `i.motivo` do backend; para `LOCAL_CLIENTE` "Marcar o ponto da loja"; para `PEDIDO` "Alterar local do pedido"; para cadastro, como hoje. A frase "Sem ponto GPS e sem endereço localizável" (2241) só vale para cadastro.

**F6. `RotaLeads.jsx` 2559:** texto do aviso → "A carga ou o local de entrega de algum pedido mudou — km e tempo acima são da rota anterior. Organize a rota de novo para atualizar." (o gatilho `resumo?.recalcularNecessario` é o mesmo; sem a marca a tela fica idêntica).

**F7.** `cd frontend && npm run build` limpo; `SelectBusca` em qualquer menu novo; nada de `window.open`; nenhuma mudança em `lazyComRetry`/PWA além do deploy normal (subir o `VERSAO` do `sw.js` **não** é preciso: nenhuma estratégia de cache muda).

### Manual/Clippy e novidade
Entram no **mesmo commit do "Ligar"**: `backend/manuais/abas/embarques-mapa.md` (dois pinos, falta escolher, sem localização, marcar o ponto da loja, ajuste só do cadastro), `embarque.md`, `rota.md` (aviso novo), `minhas-entregas.md` (se citar a ordem). Sem rota/permissão nova ⇒ tabela `ABAS` não muda. Novidade `frontend/public/novidade-local-de-entrega.html` + `novidades.json` (já previstos no "Ligar").

## 5. Ordem de publicação segura

1. **Backend sozinho** (B0–B7), flags desligadas → conferir `deployMarker` no ar e provar **diff vazio** do JSON de `/embarques/mapa`, `/embarques/sugerir-divisao`, `/embarques/estimar-rotas`, `/roteirizar` (POST e GET) para o cliente A **e para o cliente B com flag desligada** (comparar com o golden do B0).
2. **Frontend** (F1–F7), flags desligadas → nada aparece. Build + conferir o chunk no ar (marcador, não hash local).
3. **Só depois**, "Ligar" do plano-mãe: `editor` + loja do cliente real com ponto → `exibir`+`operacao`+`mapa` juntas. Ligar antes do front novo faz a aba antiga juntar os dois pedidos do cliente num pino só (a chave antiga é `c:<clienteId>`) e esconder "falta escolher".
4. Logo após ligar: abrir a Rota de um motorista com rota salva e conferir o aviso (a transição marca as rotas de clientes com loja).

## 6. Riscos e efeitos colaterais

| # | Risco | Mitigação |
|---|---|---|
| R1 (alto) | **Mesmo cliente → dois pinos / chave de agrupamento.** Hoje há duas chaves "espelho" (`chaveLocal` no backend, `chaveCliente` no front); mudar só uma junta Araquari+Joinville num pino (o de Joinville some atrás do de Araquari) e a divisão leva os dois juntos | O backend **manda** `chaveLocal` e o front só a usa (F1); backend e `agruparPorLocal` usam a **mesma** função pura `chaveLocalDaEntrega`; teste de tabela da função; teste do payload (2 itens do mesmo cliente → 2 chaves, 2 gps, 2 cidades); `sugerir` → `paradas` conta 2; grep de `clienteId` como chave no `MapaExpedicao.jsx` na revisão |
| R2 (alto) | **Rota salva velha mandando Joinville para Araquari.** `Roteirizacao.sequencia` guarda a ordem pelo ponto de quando foi organizada; troca de local/loja/ligação depois disso deixa a ordem errada, e hoje só o `aplicar-divisao` marca | Ganchos em toda gravação de local/loja (decisão (i)); marca também na ligação/desligamento; **cinto** no `GET /roteirizar` (chave guardada × atual); aviso do `RotaLeads` com texto certo; teste de cada gancho. Limite conhecido: a marca só **avisa** — a ordem exibida continua a antiga até "Organizar rota" de novo (igual ao comportamento já aceito pelo dono em 08/2026) |
| R3 (alto) | **Ajuste manual de GPS gravando no cadastro um ponto que era de loja.** `gpsAjustado[clienteId]` sobrepõe todos os itens do cliente; a ficha (`ClientePopup`) só sabe gravar `Cliente.Ponto_GPS` | `gpsAjustado` só em item do cadastro; ponto da loja só por `salvarPontoLoja` (grava em `clientes_local_entrega`); `ModalPontoLoja` nunca grava sozinho; linha explicativa no cartão do pino fora do cadastro; QA confere `clientes.Ponto_GPS` **antes e depois** (inalterado) |
| R4 (alto) | **Divisão automática ignorando o local.** Se `completarComGeocode` receber o cliente do cadastro para a loja, ou se `/estimar-rotas` (que não passa por `carregarItens`) ficar de fora, a parada de Joinville é medida em Araquari | Decisão (d): geocodificação por item (loja = `null`); `/estimar-rotas` recebe o mesmo tratamento (B3.8); teste espiando `geocodeEndereco` (não chamado para loja; chamado com o **endereço do avulso**, nunca o do cadastro) |
| R5 | **Cache/ordem persistida por `clienteId`.** `geocodeCache` é por endereço (ok); `Roteirizacao` por motorista com paradas por `pedidoId` (ok); `prioridadeEntrega` por pedido (ok); front: só `gpsAjustado` por cliente (corrigido) | Inventário na seção 2; nenhuma mudança necessária além do (k); teste: dois pedidos do mesmo cliente com prioridades diferentes saem na ordem pedida e com pontos distintos na rota |
| R6 | **Flag desligada ≠ idêntica.** Campo/chave nova, consulta nova, ordem de campos | Chaves novas só quando há `localEntrega`/recurso ligado; `anexarSeLigado` não consulta nada desligado; **golden do B0** comparado com `deepEqual`; contador de consultas às 3 tabelas do local = 0 |
| R7 | Leitura do local falha em silêncio e posiciona no cadastro | `propagar:true` nas rotas que decidem (mapa, sugerir, estimar, roteirizar); erro claro; o `GET /roteirizar` é tolerante porque só avisa |
| R8 | Marca de rota **perdida** por corrida (marcação lê `resumo`, `POST /roteirizar` grava `false` por cima) | Cinto no `GET /roteirizar` (R2) pega na próxima leitura; a marca é idempotente (reaplicar é inofensivo) |
| R9 | Geocodificação de avulso (1,1 s por endereço, teto 15 s) alonga `/mapa` e `/sugerir` | Só avulso **com cidade** e sem ponto/link; cache 24h por endereço; item que estoura o teto vira "geocodificação pendente" como hoje |
| R10 | Endereço avulso geocodificado em lugar errado (Nominatim "chuta" outra cidade) | A consulta sempre leva cidade+UF; posição marcada ≈ (anel tracejado) e o texto "pelo endereço digitado (aproximada)"; sem cidade = não geocodifica; link do Google no pedido tem prioridade |
| R11 | `rotasComPedidos` movida quebrando o `aplicar-divisao` | Mover sem alterar corpo; teste de caracterização do B0 antes/depois |
| R12 | Aba antiga aberta quando o recurso é ligado | Ordem de publicação (seção 5); `useVersionCheck` já avisa o refresh; `faltaEscolher` é array separado, então a aba velha não mostra pino errado, apenas não vê o pedido |
| R13 | "Falta escolher" dentro de carga fica invisível no mapa | Aparece na seção própria com a carga; QA cobre (cenário 3b) |
| R14 | Ciclo de `require` (`localEntregaService` ↔ `rotaSalvaService`) | `rotaSalvaService` só importa `config/database`; quem importa o outro é sempre `localEntregaService` → `rotaSalvaService` |
| R15 | Boy scout de `$transaction` | `embarquesMapa.js` já usa `{ timeout: 20000, maxWait: 10000 }`; `roteirizacao.js` e `localEntregaService.js` não têm `$transaction`; nenhuma nova é criada (marcações são fora de transação) |
| R16 | API `/api/ia-consulta/v1` | **Não tocada** |

## 7. Critérios de aceite (testáveis)

Banco local `hardt_local`; ligar via `POST /api/local-entrega/config`. Cliente A (sem loja), B (cadastro Araquari com ponto + loja Joinville com ponto), C (Araquari + loja Joinville **sem ponto**), D (sem ponto no cadastro, com loja).

### Testes automatizados de backend (`npm test` verde; prisma simulado, rotas montadas em `express`, `osrm` e `geocodeEndereco` simulados — estilo de `localEntregaFatia4.test.js`)

1. **Flag desligada — idêntico.** Com linhas `LOJA`/`AVULSO` presentes: `GET /mapa`, `POST /sugerir-divisao`, `POST /estimar-rotas`, `POST /roteirizar`, `GET /roteirizar` == golden do B0 (`deepEqual`); varredura profunda: nenhuma chave `localEntrega`, `chaveLocal`, `faltaEscolher`; `pedidoLocalEntrega.findMany`, `clienteLocalEntrega.findMany`, `kitFestaPedido.findMany` = 0 chamadas; `geocodeEndereco` chamado para o cadastro como hoje.
2. **Mesmo cliente, dois locais.** B tem P1 (CADASTRO, Araquari) e P2 (LOJA, Joinville com ponto) + 1 amostra: `/mapa` devolve P1 e P2 com `chaveLocal` **distintas** (`c:cB` não presente/legada e `c:cB:loja`), `gps` distintos, `cidade` distintas, `localEntrega` só em P2; a amostra tem a chave de cadastro. `/sugerir-divisao` com 2 cargas: `paradas` total = 2 para o cliente B, `grupos[].itens` contém P1 e P2, e os dois **podem** cair em cargas diferentes; o cálculo usa o ponto de Joinville para P2 (matriz construída com o gps da loja).
3. **Falta escolher.** P3 de B sem escolha (criado depois de `ligadoEm`): aparece **só** em `faltaEscolher` (não em `entregas`, `semGps`, `amostras`); `/sugerir-divisao` não o inclui em nenhum grupo e traz o aviso; `/estimar-rotas` com o id dele → `semGps` com motivo; `POST /aplicar-divisao` movendo-o para uma carga → 400 `bloqueados` "falta escolher o local de entrega". Variante em carga: aparece em `faltaEscolher` com `embarqueId`.
4. **Sem localização.** P4 de C (LOJA, loja sem ponto): em `semGps` com o motivo da loja; `geocodeEndereco` **não** chamado para ele; `aplicar-divisao` consegue colocá-lo numa carga. Depois de gravar o ponto da loja (`gravarPontoDoCliente`), `/mapa` o devolve em `entregas` com o ponto da loja.
5. **Outro endereço (AVULSO).** Ordem do ponto: `le.ponto` → coordenada do link → geocodificação; com cidade e sem ponto/link, `geocodeEndereco` é chamado com o **endereço digitado + cidade** (e nunca com o do cadastro); sem cidade (texto solto de Kit) → `semGps` sem geocodificar; origem `'gps'` para ponto/link e `'endereco'` para geocodificado; dois AVULSO do mesmo cliente → `p:<id1>` e `p:<id2>`.
6. **Funções puras (tabela).** `chaveLocalDaEntrega` (sem `le`, CADASTRO, RETIRADA → legado; LOCAL_CLIENTE → `:loja`; PEDIDO → `p:`; amostra/cobrança sempre legado); `coordenadaDoLink` (8+ formatos reais, link curto → `null`, fora do Brasil → `null`, lixo → `null`); `pontoDaEntrega` nunca devolve o ponto do cadastro.
7. **Roteirização.** Com P1 (cadastro) e P2 (loja) do mesmo cliente: duas paradas na `sequencia`, cada uma com o seu ponto; `endereco`/`cidade`/`chaveLocal` só no P2; AVULSO sem ponto/link → `semGPS` com o motivo novo (sem chamar o geocoder); pedido "falta escolher" em carga → usa o cadastro; erro ao ler o local → 500 **e o lock OSRM liberado** (espião em `liberarLock`); prioridade manual respeitada por pedido; `recalcularNecessario:false` ao final.
8. **Marcação de rota salva.** Com a flag ligada e uma `roteirizacao` citando o pedido: `gravarDoPedido` (gravado), `limparDoPedido`, `gravarEnderecoDoPedido`, `gravarDoCliente`, `gravarPontoDoCliente`, `desativar`, troca de cliente do pedido e transição de `gravarConfig` → `resumo.recalcularNecessario === true`; reenvio idêntico (`gravado:false`) **não** marca; flag desligada **não** consulta nem escreve `roteirizacoes`; rota já marcada não é regravada; falha ao marcar não faz a gravação falhar (log `[LocalEntrega]`); rota sem os pedidos fica intacta; pedidos de **outro** motorista não são marcados.
9. **Cinto.** `GET /roteirizar` com a rota guardada com `chaveLocal` ausente e o pedido hoje em `LOCAL_CLIENTE` → resposta `recalcularNecessario:true` (e marca gravada); sem diferença → resposta idêntica à de hoje; flag desligada → zero consulta extra.
10. **`aplicar-divisao` preservado.** Teste de caracterização (B0) continua passando depois de mover `rotasComPedidos`: paradas movidas somem da rota salva, rota sem paradas é apagada, `recalcularNecessario` marcado, totais de km/min preservados; `$transaction` com `{ timeout: 20000, maxWait: 10000 }`.
11. **Falha de leitura.** `anexarSeLigado` lançando → `/mapa`, `/sugerir-divisao`, `/estimar-rotas`, `/roteirizar` respondem erro (não 200 com cadastro); `GET /roteirizar` tolerante (200).

### Aceite funcional (resumo)
- Dois pedidos do mesmo cliente (um em cada cidade) → **dois pinos**, duas paradas, ordem da rota coerente com os dois pontos.
- "Falta escolher" aparece separado e travado, fora da divisão; "sem localização" aparece com a ação certa e **pode ir para a carga**.
- Ajuste de GPS do cadastro não mexe no pino da loja e o ponto da loja nunca vai para `clientes.Ponto_GPS`.
- Mudou o local ou a loja → a rota salva afetada mostra o aviso e some ao organizar de novo.
- Flag desligada: tudo idêntico. `cd frontend && npm run build` limpo. NF-e/DANFE/recibo/cobrança intocados.

### Roteiro para o QA clicar
Dados: cliente B (Araquari c/ ponto; loja Joinville c/ ponto), C (loja Joinville **sem ponto**), A (só cadastro). Cargas do dia: #1 (motorista M1) e #2 (M2). Pedidos livres: P1 B→Cadastro, P2 B→Loja, P3 B→sem escolha (criado depois de ligar), P4 C→Loja, P5 B→outro endereço **com cidade e link do Google**, P6 B→outro endereço **com cidade e sem link**, P7 A→comum, amostra AM1 de B.

**Desktop 1280px — `/admin/embarques/mapa` (data do embarque = hoje):**
1. **Dois pedidos do mesmo cliente em cidades diferentes:** P1 e P2 aparecem em **dois pinos** (Araquari e Joinville); "Clientes no mapa" tem duas linhas do mesmo cliente (a de Joinville com faixa laranja `OUTRA LOJA: JOINVILLE`). Clicar em cada um mostra só o seu pedido; "Mover para…" move **só aquele**; mandar P1 para a carga #1 e P2 para a #2 e confirmar → as duas cargas aplicadas; AM1 fica no pino de Araquari.
2. **Sugerir divisão** (2 cargas): proposta considera P2 em Joinville (km maior que se fosse em Araquari); "Recalcular preciso" mantém P1/P2 como paradas distintas; P3 e P4 não são movidos pela sugestão.
3. **Pedido "falta escolher" (P3):** não tem pino; aparece na seção vermelha **"Falta escolher o local"**, travado (sem seletor de carga), com "Escolher local". Tentar embarcar pelo Painel de Expedição → recusa. Clicar "Escolher local" → escolher "Outra loja" → seção some, P3 aparece com pino em Joinville e já pode ir para a carga. 3b) escolher, embarcar e depois desfazer a escolha pelo "Alterar local"/limpar → P3 aparece em "Falta escolher" indicando a carga.
4. **Pedido "sem localização" (P4, loja sem ponto):** aparece em "Sem localização" com o motivo "A outra loja (Joinville) ainda não tem o ponto marcado no mapa" e o botão **"Marcar o ponto da loja"**. Mandar P4 para uma carga **antes** de marcar o ponto → funciona (entra na carga). Marcar o ponto → o pino de P4 aparece **sem recarregar** e sem perder o rascunho; conferir no banco: `clientes_local_entrega.ponto_gps` gravado e `clientes.Ponto_GPS` de C **inalterado**. P5 (link) fica posicionado pelo link; P6 (sem link) fica ≈ (anel tracejado) com o texto "pelo endereço digitado".
5. **Ajuste manual de pino de loja:** no pino de Joinville de B → "Ajustar o ponto da loja" → mover e salvar → só o pino de **Joinville** mexe; `clientes.Ponto_GPS` de B inalterado. Depois no pino de **Araquari** → "Dados do cliente" → ajustar o GPS do cadastro → só o pino de **Araquari** mexe; o de Joinville fica onde estava.
6. **Mudar a loja com rota salva:** motorista M1 organiza a rota (carga com P2) em `/rota` (ou o admin por ele). Depois, na ficha de B, **editar o ponto/endereço da loja** (e repetir com "Alterar local" de P2 para Cadastro, e com remover a loja) → em `/rota`, o aviso amarelo "A carga ou o local de entrega de algum pedido mudou…" aparece; "Organizar rota" de novo faz o aviso sumir e a ordem passar a usar o novo ponto. Conferir `roteirizacoes.resumo.recalcularNecessario` no banco.
7. **Flag desligada:** com as flags desligadas, repetir 1 e 3 com os mesmos dados: **um** pino por cliente como sempre, nenhuma faixa/seção nova; comparar o JSON do `/embarques/mapa` antes × depois do deploy (diff vazio).

**Celular 375px (Chrome emulando iPhone SE):**
8. **Rota do motorista (`/rota`, aba de entregas, motorista M2 com P1 e P2 do mesmo cliente):** "Organizar rota" gera **duas** paradas do cliente B com ETAs/km diferentes (Araquari e Joinville) e a ordem segue a geografia; cada cartão com a sua faixa (P2 laranja `OUTRA LOJA: JOINVILLE`); sem rolagem lateral; botões ≥ 44px; aviso amarelo legível e sem corte.
9. **Mapa da expedição no celular (bottom-sheet):** seções "Falta escolher o local" e "Sem localização" em coluna; "Escolher local", "Marcar o ponto da loja" e "Ajustar o ponto da loja" tocáveis (≥ 44px) e as janelas (`ModalLocalEntrega`, `ModalPontoLoja`) abrem por cima de tudo.
10. **Regressão do motorista (fatia 4):** `/minhas-entregas` com P2: janela do mapa, destino e "na porta" continuam como estão (esta fatia não os altera).

**Revisor confere:** nenhum `anexarLocalEntrega` direto (só `anexarSeLigado`); `propagar:true` nas quatro rotas que decidem; **uma** função de chave usada no backend e **nenhuma** chave por `clienteId` no front; `completarComGeocode` nunca recebe o cliente do cadastro para item de loja/avulso; `/estimar-rotas` com o mesmo tratamento; `rotasComPedidos` movida sem mudança de corpo; marcações **fora** de `$transaction`, em `try/catch`, só com as 3 flags ligadas; nenhum `not/notIn` novo para "sem linha lateral"; nenhum campo do schema removido; `ModalPontoLoja` usado só com `salvarPontoLoja`; build limpo; `deployMarker` novo; nada em NF-e, `validarPedidoEnviar`, devolução, `/api/ia-consulta/v1`.

## 8. O que NÃO fazer / NÃO mexer nesta fatia

- Não tocar em NF-e, DANFE, recibo, cobrança, NF de devolução, `validarPedidoEnviar`; não mexer em amostra nem em cobrança (continuam no cadastro).
- Não usar o ponto/endereço do cadastro quando o destino é outro (em lugar nenhum: pino, geocodificação, rota); não escolher a loja sozinho; não geocodificar a loja (sem ponto = "sem localização").
- Não gravar em `clientes.Ponto_GPS` a partir de ponto de loja; não reaproveitar `ModalPontoGps` (grava no cadastro); não usar `gpsAjustado` para itens de loja/avulso.
- Não mudar o algoritmo de `divisaoCargasService.js` (recebe matriz e coordenadas), nem o formato de `grupos`/`itens` da resposta do `/sugerir-divisao`, nem o contrato do `aplicar-divisao` (ids `tipo:id`, `esperado`, 409/400).
- Não seguir link curto do Google (rede dentro da requisição); não geocodificar dentro da roteirização (lock OSRM tomado).
- Não recalcular `duracaoTotalMin`/`distanciaTotalKm` da rota salva ao marcar (decisão do dono, 08/2026: só marcar).
- Não criar coluna nova nem remover campo; não mexer em `/api/ia-consulta/v1`; não usar `window.open`; não publicar manual/novidade antes do "Ligar" (o Clippy lê o manual ao publicar o backend).
- Fatia 6 (cidades do resto do sistema) e 7 (API da Ana) ficam para depois.

## 9. Decisões que precisam do DONO

1. **"Mover leva tudo junto" passa a valer por local.** O mesmo cliente pode ter o pedido de Araquari numa carga/motorista e o de Joinville em outra. É a consequência direta de "dois pinos". **Recomendo:** confirmar (é o objetivo da regra).
2. **Amostra e cobrança do cliente ficam no pino do cadastro**, mesmo quando só há pedido de loja naquele dia (o pino de Araquari pode aparecer só com a amostra). **Recomendo:** aceitar (decisão anterior do dono: amostra e cobrança no cadastro).
3. **Endereço digitado sem cidade (texto solto de Kit) e sem link:** "sem localização" em vez de tentar adivinhar no mapa. **Recomendo:** sim (um chute geocodificado leva o motorista à cidade errada).
4. **"Organizar rota" do motorista não geocodifica:** outro endereço sem ponto/link vai para o fim da lista como "sem GPS" (o mapa da expedição mostra como ≈). **Recomendo:** aceitar; o caminho para ter a rota completa é o escritório colar o **link do Google** no pedido (a fatia 2 já tem o campo).
5. **Pedido "falta escolher" que já está dentro de uma carga (raro):** na expedição aparece em "Falta escolher" (sem pino); na rota do motorista segue como cadastro (como o botão de mapa dele). **Recomendo:** assim.
6. **Cinto de leitura no `GET /roteirizar`** (compara o local guardado com o atual e marca "organize de novo" mesmo que algum caminho de gravação escape). **Recomendo:** fazer agora (custa uma consulta pequena só com o recurso ligado; fecha a corrida entre "Organizar rota" e uma troca de local).
7. **Texto do aviso da Rota:** de "A expedição mudou sua carga…" para "A carga ou o local de entrega de algum pedido mudou…". **Recomendo:** trocar (o texto antigo ficaria errado para troca de loja).

Tudo o mais acima foi decidido e justificado; não precisa de resposta.
