# Plano executável — Fatia 3: Escritório, Delivery e carga (Local de entrega)

Porte: **grande** (fiscal não é tocado, mas muda a trava de carga). Base: worktree `feat/local-entrega-telas`, fatias 1 e 2 publicadas, flags desligadas.
Contrato visual: `docs/proposta-local-de-entrega-telas.html` (telas 3 e 4). Plano-mãe: `docs/plano-entrega2-local-de-entrega.md`.
Escopo: **só backend + escritório**. Motorista (fatia 4) e mapa/divisão (fatia 5) NÃO entram.
Tudo continua **invisível com as flags desligadas** (resposta byte a byte igual a hoje).

## 1. Entendimento

Com `exibir`+`operacao`+`mapa` ligadas, o escritório passa a ver onde cada pedido de cliente-com-outra-loja será entregue (faixa laranja), a ver o que está sem escolha ("Falta escolher o local", vermelho) e a **não conseguir** pôr esse pedido numa carga nem mover no Delivery. Pedido aberto antes da loja/ligação continua no cadastro e anda normal. Cliente sem outra loja: nada muda, nada aparece.

## 2. Mapa do código real (confirmado lendo os arquivos)

| Tema | Onde |
|---|---|
| Resolvedor puro; `pedidoAnteriorALoja` (237-244, **não exportado**), `faltaEscolherLocal` (247-252), exports 359-363 | `backend/utils/enderecoEntrega.js` |
| Config: `lerConfigEstrita` 48-57, `publica()` 60-64 (**esconde `ligadoEm`**), `lerConfig` 67-77 (cache 30s, guarda a versão pública), `gravarConfig` 81-105 (carimba `ligadoEm` 1ª vez) | `backend/services/localEntregaService.js` |
| Carregador em lote `anexarLocalEntrega` 760-809 (**não olha flag**; usa `config \|\| lerConfig()` = pública) | idem |
| `pedidosAfetadosPelaLoja` 297-332 (usa `lerConfig()` pública, linha 320), `gravarDoPedido` 466-507, `limparDoPedido` 510-526, `auditarEndereco` 542-558 | idem |
| `GET /pedidos/:id/local-entrega` 163-195 (chama `anexarLocalEntrega` sem flag; devolve linha crua + `faltaEscolher`) | `backend/routes/localEntrega.js` |
| `bloqueadosParaEmbarque` 373-406 — **4 chamadores**, não 3: `POST /embarques` (421), `POST /embarques/:id/pedidos` (476), aplicar-divisão `embarquesMapa.js:1416`, **doca** `conferenciaCargaService.js:273-276` ("Quer adicionar?") | `backend/routes/embarques.js` |
| `/pedidos-disponiveis` 218-237; `/:id` 242-304 (cliente com `End_*`, sem `kitFestaPedido`) | idem |
| Cards do Delivery: `listarPedidos` 193-337 (monta o card à mão: 270-305); `moverEtapa` 349-458 (select do pedido 370-376) | `backend/services/deliveryService.js` |
| Busca de Pedidos 191-203; `listar` 274; paginado 385-402; detalhe 1095 | `backend/services/pedidoService.js` |
| Aprovação da fila: `adminAprovarPedido` 1477-1649 (`findUnique` 1478 **sem `omit`**, `pedidoService.criar` 1624, `update` final com `omit` 1646) | `backend/services/congeladosService.js` |
| Front: `FaixaOutraLoja` (já existe, **dentro de** `SeletorLocalEntrega.jsx:23-31`), `ModalLocalEntrega` (pronto, sem uso), helpers `lojaUtils.js` | `frontend/src/components/LocalEntrega/` |
| `EntregarEm` (usado em 3 lugares: lista 1790, detalhe 2402-2432, Delivery 755 e 947) | `frontend/src/components/EntregarEm.jsx` |

## 3. Pendências resolvidas (decisões do arquiteto)

**(a) `ligadoEm` interno.** Hoje `lerConfig()` entrega a config sem `ligadoEm` quando as três flags não estão juntas ligadas; o corte `max(ativadoEm, ligadoEm)` degrada para só `ativadoEm` (pedido criado entre a loja e a ligação vira "falta"). Correção:
1. `lerConfigInterna()` = leitura com cache 30s **com** `ligadoEm`, falhando fechado (config padrão). `lerConfig()` passa a ser `publica(await lerConfigInterna())` — só o `GET /config` e quem já usa isso continuam vendo a versão pública.
2. `anexarLocalEntrega` e `pedidosAfetadosPelaLoja` (linha 320) usam a interna.
3. **Carimbo preguiçoso** (cobre ligar por fora do `POST /config`): se `lerConfigInterna` achar as 3 flags ligadas e **sem** `ligadoEm`, chama `gravarConfig({}, autor sistema)` (já carimba quando falta) dentro de try/catch.
4. **Cinto**: `faltaEscolherLocal` só devolve `true` se `config.ligadoEm` for válido (sem data = "não sei" = não falta). Pior caso = nada trava, nunca o contrário.
5. Comportamento mantido e declarado: desligar e religar **não** renova a data; pedido criado enquanto desligado, de cliente com loja, vira "falta" ao religar (o escritório escolhe). É o lado seguro.

**(b) Histórico de cada troca.** Hoje a linha do pedido guarda só *quem e quando mexeu por último* (`atualizadoPorNome`, `updatedAt`); troca anterior se perde. Opções:
- A) Só ajustar o texto: custo zero de backend, ~6 linhas de front ("Última alteração: Marina, 09/12 14:32"). Mas deixa de ser "cada troca".
- B) `AuditLog` por troca (`acao: 'LOCAL_ENTREGA_PEDIDO'`, `antes/depois` = modo, cidade, texto, link; `via`): ~25 linhas em `gravarDoPedido`/`limparDoPedido` reaproveitando `auditarEndereco` (acrescentar parâmetro `acao`), best-effort fora de transação, sem schema novo, sem leitura em tela (consulta por admin). Custo + testes ~1h.
- **Recomendo B + a linha "Última alteração" do A no modal** (os dados já vêm no `GET`). Com isso a frase "Quem mudou e quando fica registrado." fica verdadeira. Lista de histórico na tela fica fora (se o dono quiser depois, é uma leitura de `AuditLog` por `entidade='Pedido'`). Não duplicar: o log antigo `ENDERECO_ENTREGA_EDITADO` (quando a escolha apaga texto digitado) continua como está.

**(c) `omit: { localEntrega: true }` do congelados.** Na Fatia 3 **não remover nenhum**. `adminAprovarPedido` já lê `cp.localEntrega` (o `findUnique` da 1478 não tem `omit`); os `omit` das linhas 1072, 1207, 1328, 1462, 1473, 1646 só protegem a *resposta* e nada grava a coluna antes da Fatia 7. Remover só em `adminListarPedidos` (1328) **na Fatia 7**, quando a fila precisar mostrar o local escolhido. Formato interno do JSON que a Fatia 7 deve gravar: o mesmo do PUT — `{ modo: 'LOJA'|'CADASTRO'|'AVULSO', endereco?: { texto, cidade, linkLocalizacao } }` (a tradução `OUTRA_LOJA`→`LOJA` etc. é da API da Ana).

**(d) `GET /pedidos/:id/local-entrega` devolver o destino efetivo?** **Não.** Lista, detalhe, cards e carga já trazem `localEntrega` resolvido; o modal só precisa da linha crua + `faltaEscolher`; e `localEntregaRotas.test.js` trava o formato exato do GET. Se algum dia precisar, acrescentar a chave só quando houver destino fora do cadastro (como o carregador faz), para não quebrar o teste.

**(e) Mesma cidade do cadastro.** A faixa mostra sempre `OUTRA LOJA: <CIDADE>` (mesmo se for a mesma cidade) e o **endereço completo** logo abaixo — é o que diferencia. Sem texto extra no escritório. Para origem "outro endereço" (`PEDIDO`) a mesma faixa laranja com rótulo `OUTRO ENDEREÇO: <CIDADE>` (ou só `OUTRO ENDEREÇO` sem cidade); `FaixaOutraLoja` ganha prop `rotulo` (padrão "OUTRA LOJA"). Cliente **sem** loja continua com o aviso amarelo "Diferente do cadastro" (nada muda para ele). O texto "Atenção: outro endereço de Araquari" é da janela do motorista (Fatia 4).

**(f) O que NÃO mexer** — ver seção 8.

## 4. Plano de execução

### dev-backend (ordem)

**B1. `backend/utils/enderecoEntrega.js`** — exportar `pedidoAnteriorALoja` (237); em `faltaEscolherLocal` (247) exigir `ligadoEm` válido (item a.4). Nada mais do resolvedor muda.

**B2. `backend/services/localEntregaService.js`**
1. `lerConfigInterna` + carimbo preguiçoso; `lerConfig` vira `publica(interna)`; trocar `lerConfig()` por interna em 320 e 786; exportar `lerConfigInterna`.
2. `anexarSeLigado(pedidos, { propagar = false } = {})`: lê a interna; se `!configLigada` devolve `pedidos` **sem nenhuma query além da config em cache**; senão chama `anexarLocalEntrega(pedidos, { config })`. Com `propagar=false` engole erro (log `[LocalEntrega]`) e devolve sem o campo; com `true` propaga (usado na trava de carga: falhar fechado).
3. `faltaEscolherDoPedido(pedidoId)` → boolean (monta `{ id, clienteId }` e usa `anexarSeLigado(..., { propagar: true })`; o carregador já busca o que falta: cliente, kit, situação).
4. `gravarDaFila({ pedidoId, clienteUuid, fila: { createdAt, modo, localEntrega }, autor })` — regras do item 5 do plano (seção 4-B6).
5. Histórico (b): `auditarEndereco` ganha `acao` (padrão atual); `gravarDoPedido` (criação 490-498 e alteração 499-504) e `limparDoPedido` gravam `LOCAL_ENTREGA_PEDIDO` quando algo mudou (`gravado:false` não loga).
6. Atualizar o comentário-aviso 741-749 (consumidor passa por `anexarSeLigado`).

**B3. `backend/services/pedidoService.js`**
- Lista paginada: depois da linha 402, `await localEntregaService.anexarSeLigado(items)` (try/catch próprio; `items` já têm `statusEntrega`, `createdAt`, `cancelado`, `statusEnvio` e `cliente.End_Logradouro`). **Não** mexer no modo legado sem paginação (Rota, Histórico, DetalheCliente).
- Detalhe (1095): `anexarSeLigado(pedido)`.
- Busca: `_montarWhereListagem(filtros, { cidadeEntrega })` (152) e em `listar` (274) `cidadeEntrega = configLigada(await lerConfigInterna())`. Com `cidadeEntrega` e `busca`, acrescentar ao `OR` (depois da linha 197): `{ localEntrega: { is: { modo: { in: ['AVULSO','LOJA'] }, cidade: { contains: termo, mode: 'insensitive' } } } }` (cobre avulso e foto de LOJA concluída) e `{ localEntrega: { is: { modo: 'LOJA' } }, cliente: { localEntrega: { is: { ativo: true, cidade: { contains: termo, mode: 'insensitive' } } } } }` (LOJA como referência viva). **Aditivo**: a busca pela cidade do cadastro continua (nenhum pedido some da busca). Só cláusulas positivas — nenhum `not`/`notIn`. Relatório de Vendas (`pedidoController.js` 1659/1756/1835) **não é tocado**.

**B4. `backend/services/deliveryService.js`**
- `listarPedidos`: depois da 253, `anexarSeLigado(pedidos)` (try/catch); no card (305), `...(p.localEntrega ? { localEntrega: p.localEntrega } : {})`. Os selects já têm `kitFestaPedido`, `cliente.End_*`.
- `moverEtapa`: acrescentar `clienteId` ao select (370) e, após a validação de faturado (388): se `atual.etapa === 'PEDIDO' && novaEtapa !== 'PEDIDO' && await faltaEscolherDoPedido(pedidoId)` → `erroQuadro('LOCAL_NAO_ESCOLHIDO', 'Escolha o local de entrega deste pedido antes de movimentar.', 409)`. Só sai da etapa PEDIDO é bloqueado (Produção, Saindo, Entregue). A trava do backend vale mesmo com card velho na tela.

**B5. `backend/routes/embarques.js`**
- `bloqueadosParaEmbarque` (373): acrescentar `clienteId: true, createdAt: true` ao select (evita query extra), chamar `anexarSeLigado(candidatos, { propagar: true })` **uma vez** antes do laço (lote, sem N+1) e, dentro do laço, **depois** das checagens de cancelado/devolvido/excluído/outra carga/já entregue e **antes** de `situacaoCA === 'FATURADO'` (que faz `continue`): `if (p.localEntrega?.faltaEscolher) { bloquear('falta escolher o local de entrega'); continue; }`. Isso cobre os 4 chamadores. A mensagem já sai pronta em `Não dá para embarcar: #1235 (falta escolher o local de entrega)`.
- `/pedidos-disponiveis` (225-232): `anexarSeLigado(pedidosLivres)`. **Não** filtrar "falta" no `where` (mostrar travado, como no mock) — também evita a armadilha do `notIn` com null.
- `/:id` (299): `anexarSeLigado(embarque.pedidos)` antes do `res.json`.
- `wherePedidosLivresParaEmbarque` não muda (é usado pelo mapa, fatia 5).

**B6. `backend/services/congeladosService.js` (`adminAprovarPedido`)** — logo depois do `pedidoService.criar` (1635) e **antes** do `update` final, em try/catch (log; falha aqui não desfaz a aprovação — o pedido vira "falta" e o escritório escolhe, lado seguro): `localEntregaService.gravarDaFila(...)` com estas regras (só atua com as flags ligadas, ou quando `cp.localEntrega` existir):
- cliente **sem** loja ativa: nada, exceto `cp.localEntrega.modo==='LOJA'` → grava `CADASTRO` (loja removida); `AVULSO` com cidade segue como veio;
- `cp.modo === 'retirada'` → grava `CADASTRO` (senão o pedido de retirada viraria "falta");
- `cp.localEntrega` presente (Fatia 7) → grava o que veio (`gravarDoPedido`, `podeApagarEndereco: true`, `origem: 'FILA'`);
- sem escolha e `cp.createdAt` anterior ao corte (`pedidoAnteriorALoja({ pedido:{createdAt: cp.createdAt}, clienteLocal: loja, config })`) → grava `CADASTRO` (a fila é anterior à loja; o `createdAt` do Pedido novo é de agora e não serve);
- sem escolha, fila posterior ao corte → **não grava** (vira "falta", por desenho).
Nenhum `omit` removido. Kit Festa (`kitFestaService.adminAprovarPedido`) não muda: Kit nunca fica "falta".

**B7. Testes** (`backend/tests/`, `node tests/run.js`): estender `enderecoEntregaLocal.test.js` (sem `ligadoEm` não falta; `pedidoAnteriorALoja` exportado) e `localEntregaService.test.js` (config interna mantém `ligadoEm` com ligação parcial; `anexarSeLigado` desligado = zero query; carimbo preguiçoso; `gravarDaFila` nos 5 casos; log por troca); novo `bloqueadosParaEmbarque.test.js` (prisma simulado: falta recusado; antigo passa; cliente sem loja idêntico; erro de leitura propaga); teste de `moverEtapa` com falta. Conferir também o flake de 9.x (3º teste de `localEntregaRotas.test.js`, "HTML em vez de JSON"): hipótese a confirmar — o `fetch` bate numa rota não montada no `express()` do teste quando `simular()` não cobre o `GET` de outro teste; rodar 30× em laço e anexar o resultado; corrigir montando só as rotas necessárias e fechando `srv` antes de `restaurar`.

**B8.** Subir `deployMarker` (`backend/routes/adminExec.js:106`) para `local-entrega-fatia3-2026-12-…`.

### dev-frontend (depois do backend publicado; o front tolera campo ausente)

**F1. `components/LocalEntrega/SeletorLocalEntrega.jsx:23`** — `FaixaOutraLoja` ganha `rotulo = 'OUTRA LOJA'` (compatível com o uso de dentro do Seletor).

**F2. `components/LocalEntrega/lojaUtils.js`** — helpers puros: `foraDoCadastro(le)` (`le && le.origem !== 'CADASTRO'`), `cidadeDaEntrega(pedido)` (cidade do local quando fora do cadastro, senão `cliente.End_Cidade`), `enderecoDaEntrega(pedido)` (texto/rua-número-bairro do local quando fora do cadastro).

**F3. Novo `components/LocalEntrega/BlocoLocalEntrega.jsx`** — (1) `FaixaFaltaEscolher` (caixa vermelha: "Falta escolher o local" + "Não entra na carga até escolher." + botão "Escolher local", `min-h-[44px]`, sem rolagem lateral a 375px); (2) `useModalLocalEntrega(onSalvo)` → `{ abrir(pedido), modal }`, que monta `ModalLocalEntrega` (`pedidoId`, `clienteId`, `cliente`, `subtitulo "Pedido #1235 · Jeff Café"`). O modal já decide permissão/bloqueio pelo `GET` (front espelha o back).

**F4. `components/EntregarEm.jsx`** — props novas opcionais `localEntrega`, `onLocal`. Se `localEntrega.faltaEscolher` → `FaixaFaltaEscolher`. Se `foraDoCadastro` → faixa laranja (`OUTRA LOJA: CIDADE` / `OUTRO ENDEREÇO…`), endereço = `localEntrega.texto`, "Abrir no mapa" = `linkLocalizacao` ou texto ou, sem texto, `maps/search?query=lat,lng`; botão "Alterar local" (`onLocal`); substitui o aviso amarelo. Sem `localEntrega` o componente sai idêntico a hoje.

**F5. `pages/Pedidos/ListaPedidos.jsx`** — linha 1788 usa `cidadeDaEntrega`/bairro do local; 1790 passa a renderizar `EntregarEm` também quando `pedido.localEntrega`; detalhe 2402-2432 idem (condição `kf || ep || localEntrega`); após salvar (padrão de `aoSalvarEnderecoEntrega` 611-626) refazer `pedidoService.detalhar` e trocar `localEntrega` mesmo se `undefined`. Placeholder da busca (1132) segue.

**F6. `pages/Delivery/DeliveryKanban.jsx`** — `entregarEmDoCard` (146) repassa `localEntrega`; `Card` (755) e `ModalDetalhes` (947) passam `localEntrega`/`onLocal`; com `localEntrega.faltaEscolher && card.etapa==='PEDIDO'`: **sem** botão "Iniciar produção" nem "…"/"Mover…" (blocos 840-890 e 1045-1095) — mostra a faixa vermelha com "Escolher local"; `abrirMover` (236) recusa com toast se falta. Acrescentar `LOCAL_NAO_ESCOLHIDO` a `CODIGOS_FECHAR_E_RECARREGAR` (`utils/entregaCaixa.js:35`). Depois de salvar, `carregar()`.

**F7. `pages/Admin/Embarques/AdicionarPedidosModal.jsx`** — ordenar/agrupar/filtrar por `cidadeDaEntrega` (128, 154-157, 167); faixa na linha desktop (246-269) e card mobile (272-296); pedido com "falta": caixa de seleção desabilitada, faixa vermelha, "Escolher local", e **fora** de `toggleLista` (194-199, cabeçalho de cidade 298-308) e do "selecionar todos"; após salvar, recarregar `listarPedidosLivres`. Erro 400 do back continua no toast (já mostra `error`).

**F8. `pages/Admin/Embarques/DetalhesCargaModal.jsx`** — linhas da carga (desktop ~875-905, mobile ~945-980): cidade e endereço do local + faixa + "Alterar local"; romaneio impresso (271, 463): texto `— JOINVILLE · OUTRA LOJA` (impressão P&B, sem depender de cor); endereço em `dadosLinha` (837-845). Impressão segue o padrão "modo-impressao" já existente — não reescrever.

**F9. `pages/Pedidos/etiquetaPedido.js`** — `dePedido` (79-90) usa o endereço/cidade do local quando `p.localEntrega` fora do cadastro (`destinatarioCliente` fica para nome/telefone); cidade com sufixo `· OUTRA LOJA`. Pedido em "falta" imprime cadastro e o modal avisa "Local ainda não escolhido". (O modal já busca `pedidoService.detalhar`, que passa a trazer `localEntrega`.)

## 5. Ordem de publicação segura

1. **Backend sozinho** (B1-B8), flags desligadas → conferir `deployMarker` em produção e que `/pedidos`, `/delivery/pedidos`, `/embarques/:id`, `/embarques/pedidos-disponiveis` do cliente A saem **idênticos** (diff vazio).
2. **Frontend** (F1-F9), flags ainda desligadas → nada aparece (campos ausentes). Build + conferir chunk no ar.
3. Fatias 4 e 5. **Só depois** ligar (`editor` → cadastrar a loja do cliente real com ponto → `exibir`+`operacao`+`mapa`). Ligar com 3 sem 5 deixa a divisão sugerida do mapa propondo pedido "falta" e o `aplicar-divisao` recusando o lote inteiro.
4. Manuais (pedidos, delivery, embarque) + novidade entram no **mesmo commit do ligar**, não antes (o Clippy leria o manual ao publicar o backend e descreveria recurso ainda invisível). Exceção consciente ao §5.3 do plano-mãe.

## 6. Riscos e efeitos colaterais

- **Flag desligada ≠ idêntica** se alguém chamar `anexarLocalEntrega` direto: todo consumidor novo passa por `anexarSeLigado` (grepar `anexarLocalEntrega` no PR: só ele, o `GET /:id/local-entrega` e testes).
- **Nome `localEntrega`** é também a relação Prisma de `Pedido`: nenhum `include/select: localEntrega` nos objetos que recebem o anexo (conferido: `includePedido`, `deliveryService`, `embarques` não incluem; `pedidosAfetadosPelaLoja` seleciona a relação mas não anexa).
- **`not`/`notIn`**: nenhuma cláusula negativa nova; "falta" é decidido em JS depois da query (a lista de disponíveis não filtra por isso).
- **N+1**: `anexarSeLigado` faz 4 consultas em lote (pedido-local, loja, cliente, kit) + 1 de situação só se faltar campo; os selects de `bloqueadosParaEmbarque` e dos cards já trazem os campos. Nada de consulta por linha.
- **Corrida**: `bloqueadosParaEmbarque` roda antes do `$transaction` (como as demais travas); alguém pode escolher/limpar o local entre a checagem e o atrelar. Aceito, igual ao resto da função.
- **Pedido já em carga que vira "falta"** (alguém limpa a escolha): não é expulso; só não pode ser movido entre cargas (aplicar-divisão) e aparece em vermelho.
- **Busca por cidade** soma cláusulas ao `OR` já grande; tabelas laterais são pequenas, mas medir `/pedidos?busca=joinville` antes/depois.
- **`ListaPedidos.jsx` (2886 linhas)**: editar só os 3 pontos listados; risco de regressão visual no card.
- **Impressão**: romaneio/etiqueta — não alterar o mecanismo de impressão, só o texto.
- **Fila antiga na aprovação**: `gravarDaFila` falhar deixa o pedido "falta" (seguro); nunca falha a aprovação (log fora, try/catch próprio, sem `$transaction`).
- **API `/api/ia-consulta/v1`**: não tocada (nenhum campo renomeado/removido).

## 7. Critérios de aceite (testáveis)

Banco local `hardt_local`; ligar via `POST /api/local-entrega/config`. Cliente A (sem loja), cliente B (Araquari + loja em Joinville com ponto).
1. **Desligado**: JSON de `/pedidos?pagina=1`, `/pedidos/:id`, `/delivery/pedidos`, `/embarques/:id`, `/embarques/pedidos-disponiveis` idêntico ao de antes da fatia (diff vazio) para A e B; `npm test` verde.
2. **Ligado, B, pedido sem escolha criado depois da ligação**: `POST /embarques`, `POST /embarques/:id/pedidos`, `aplicar-divisao` e a doca (`conferir` de pedido solto) recusam com "falta escolher o local de entrega"; depois de `PUT /pedidos/:id/local-entrega {modo:'CADASTRO'}` entra nos quatro. Pedido B **anterior à ligação** entra direto.
3. Delivery: card B "falta" sem "Iniciar produção" nem "Mover…"; `PATCH /delivery/pedidos/:id/etapa` direto responde 409 `LOCAL_NAO_ESCOLHIDO`; card de A (e de B com escolha) move normal.
4. Faixa `OUTRA LOJA: JOINVILLE` (laranja, fixa) em lista, detalhe, card do Delivery, modal de adicionar e lista da carga; "Alterar local" abre `ModalLocalEntrega` e, ao salvar, a tela atualiza sem recarregar; faixa **não** aparece para A nem para B com `CADASTRO`.
5. Cidade da entrega: lista mostra "JOINVILLE - AMÉRICA"; busca "joinville" acha o pedido de B; agrupamento da carga põe B em "Joinville"; romaneio e etiqueta saem com Joinville; Relatório de Vendas segue por Araquari.
6. Aprovar fila: pedido de B anterior à loja → `CADASTRO` gravado; retirada → `CADASTRO`; fila com `localEntrega.modo='LOJA'` e loja removida → `CADASTRO`; fila posterior sem escolha → pedido nasce "falta". Aprovação nunca falha por causa disso.
7. `ligadoEm`: ligar as 3, desligar `mapa`, conferir que pedido entre a loja e a ligação **não** vira "falta" (ligação parcial); desligar tudo e religar não muda a data; ligar direto no banco carimba na 1ª leitura.
8. Troca de local grava 1 linha em `AuditLog` (`LOCAL_ENTREGA_PEDIDO`, antes/depois); reenvio idêntico não grava; modal mostra "Última alteração: <nome>, <data>".
9. 375px sem rolagem lateral; tap targets ≥ 44px; menus com `SelectBusca`; `cd frontend && npm run build` limpo.
10. NF-e/DANFE/recibo/cobrança de B saem com Araquari (não tocados).

**Revisor confere:** nenhum `anexarLocalEntrega` fora de `anexarSeLigado`; `bloqueadosParaEmbarque` com `propagar: true`; falta checada antes do `continue` do FATURADO; nenhum campo do schema removido; nenhum `$transaction` novo sem timeout; permissão do botão = a do `GET` (`podeEditar`).

## 8. O que NÃO fazer / NÃO mexer nesta fatia

- Motorista e GPS (fatia 4): `PainelMotorista.jsx`, `RotaLeads.jsx`, `DashboardEntregador.jsx`, `routes/entregas.js`, `CheckoutEntregaModal.jsx`, `gpsClientesService.coletarSinais`, `na-porta`, `caixa.js`/Auditoria, `adminDashboard /visitas`.
- Mapa/rota (fatia 5): `embarquesMapa.js` (exceto que ele já herda a trava via `bloqueadosParaEmbarque`), `MapaExpedicao.jsx`, `roteirizacao.js`, `chaveLocal`.
- Fatia 6 (separação, conferência de carga/motorista, `googleCalendarService`, gerencial) e fatia 7 (API da Ana, `/api/ia-consulta/v1`, `criarPedidoIA`, remoção dos `omit`).
- NF-e, DANFE, recibo, cobrança, NF de devolução, `validarPedidoEnviar`; Relatório de Vendas (`pedidoController` 1659/1756/1835); `listar` legado sem paginação.
- Não criar coluna nova; não remover campo (nem `alvo`); não escolher a loja sozinho; não cair no ponto do cadastro; não reaproveitar `ClienteEnderecoLog`; não filtrar "falta" no `where` das listas; não usar `window.open`/iframe para imprimir.

## 9. Decisões que precisam do DONO

1. **Pedido "falta" na etiqueta**: imprimir com o endereço do cadastro + aviso (recomendado) ou bloquear a impressão? (Recomendação mantém a operação andando.)
2. **Corrigir escolha feita por engano**: hoje a mock só tem "Alterar local" quando a entrega já está fora do cadastro. Se o escritório escolheu "Cadastro" por engano num cliente com loja, para voltar teria de **editar o pedido**. Quer um botão discreto "Alterar local" também no **detalhe** do pedido de cliente com loja (mesmo com Cadastro escolhido)? Exigiria um campo aditivo `clienteTemOutraLoja` no carregador. Recomendo sim, só no detalhe (não na lista nem no card).
3. Confirmar o **rótulo** da faixa para "outro endereço" que não é loja: `OUTRO ENDEREÇO: <CIDADE>` (laranja, mesmo estilo). O resto (faixa para loja, "falta" vermelho, bloqueio de carga e Delivery) já está aprovado.

Tudo o mais acima foi decidido e justificado; não precisa de resposta.
