# Plano executável — Fatia 4: Motorista e proteção do GPS (Local de entrega)

Porte: **grande** (mexe no que protege o ponto GPS de cadastro e no fechamento da entrega; fiscal NÃO é tocado). Base: worktree `feat/local-entrega-telas`, fatias 1 a 3 publicadas, flags desligadas.
Contrato visual: `docs/proposta-local-de-entrega-telas.html`. Plano-mãe: `docs/plano-entrega2-local-de-entrega.md` (regras 4 e 5, seção "Fatia 4", nota 9 "Fatia 4").
Escopo: **motorista (celular) + proteção do GPS + selos do Caixa**. Mapa/divisão de cargas/roteirização (fatia 5) e cidades do resto do sistema (fatia 6) NÃO entram.
Tudo continua **invisível com as flags desligadas** (resposta byte a byte igual a hoje).

## 1. Entendimento

Quando o pedido do motorista vai para um local diferente do cadastro (outra loja ou outro endereço, `localEntrega.origem` = `LOCAL_CLIENTE` ou `PEDIDO`):

1. O motorista vê a faixa laranja no cartão e, **ao tocar no botão do mapa**, recebe UMA janela ("Atenção: esta entrega é em Joinville, não em Araquari" + Abrir mapa). Nada ao finalizar.
2. O mapa abre no destino certo: **ponto da entrega → link informado → busca por texto + cidade. Nunca o ponto/endereço do cadastro.**
3. Essa entrega **não pergunta "você está na porta?"**, não vota, não reavalia/mexe no ponto GPS do cadastro e não mostra o alerta "GPS não cadastrado". `na-porta` recusa o pedido. `coletarSinais` ignora o voto dela (a detecção de baixa em lote continua vendo todas).
4. Prioridade manual e selo do Caixa comparam com o ponto da **entrega** (sem ponto = sem selo). Ao concluir uma entrega de **outra loja**, a foto (endereço + ponto) da loja fica gravada na linha do pedido junto com `destinoConcluido`; o estorno limpa foto e carimbo.
5. Cliente sem outra loja, ou flag desligada: **nada muda** (mesmo JSON, mesmas telas, mesma pergunta "na porta").

Interpretação adotada: "fora do cadastro" = `localEntrega.origem` em (`LOCAL_CLIENTE`, `PEDIDO`) e `faltaEscolher` falso. Retirada (`RETIRADA`) e "falta escolher" (origem `CADASTRO` + `faltaEscolher`) contam como cadastro para o motorista. Amostra continua sempre no cadastro (decisão do dono).

## 2. Mapa do código real (confirmado lendo os arquivos)

### Backend (`backend/`)

| Tema | Onde |
|---|---|
| Resolvedor puro; modo `AVULSO` só vale com cidade, ou loja ativa e pedido não anterior, ou carimbo `destinoConcluido==='PEDIDO'`; modo `LOJA` com `destinoConcluido` + conteúdo usa a **foto** da linha (`resultadoLoja(pedidoLocal)`); `module.exports` na linha 361 | `utils/enderecoEntrega.js` 294-358 |
| `anexarLocalEntrega` (não olha flag; só anexa quando origem ≠ CADASTRO **ou** `faltaEscolher`) 805-858; **`anexarSeLigado`** (única porta, flag desligada = nenhuma consulta além da config em cache) 866-880; `faltaEscolherDoPedido` 881-889; `exigirPedidoEditavel` 435 (só PENDENTE); `limparDoPedido` 552 (preserva a linha com `destinoConcluido`); exports 927-945 | `services/localEntregaService.js` |
| Coluna `destinoConcluido` ('PEDIDO' \| 'LOCAL_CLIENTE' \| 'CADASTRO') + `concluidoEm`: **hoje ninguém escreve** (só o resolvedor lê) | `prisma/schema.prisma` 711-742 |
| `GET /pendentes` 164-284 (cliente = `CLIENTE_FICHA_SELECT` 40-63, já com `End_*`; `pedidosEnriquecidos` 221-231; amostras 237-265 — **ficam como estão**; `res.json` 279) | `routes/entregas.js` |
| `GET /concluidas` 289-395 (enriquecidos 333-340) | idem |
| `POST /:id/concluir` 476-649: select do pedido 485-491 (cliente só `UUID, Ponto_GPS, gps`); `$transaction` 559-594; bloco GPS 616-638 (`seloEntrega` + `perguntarNaPorta` + `reavaliarCliente`); resposta `{ message, gps, convertido? }` 640. **Único lugar do sistema que grava `pedidos.gps_entrega`** (grep: demais gravações são `null` em estorno/Delivery/adminReset) | idem |
| `DELETE /:id/estorno` 1026-1082 (`$transaction` 1055-1073 devolve o pedido a PENDENTE e zera `gpsEntrega`) | idem |
| `PATCH /:id/prioridade` 1127-1201 (select do cliente 1135; trava "sem ponto GPS" 1144-1148) | idem |
| `coletarSinais` 172-256: 1ª consulta (votos) 178-187; 2ª consulta (detecção de lote, só quando há `clienteUuids`) 196-201; lote 208-221; votos 229-232; **`new PrismaClient()` próprio nas linhas 17-18** (não é o singleton) | `services/gpsClientesService.js` |
| `POST /cliente/:uuid/na-porta` 141-190: multer **grava a foto antes** do handler; cria `ClienteGpsSinal`; se o cadastro **não tem ponto**, o "estou na porta" vira o 1º ponto (`registrarMudanca`); `reavaliarCliente`. Também `new PrismaClient()` próprio (5-6) | `routes/gpsClientesRoutes.js` |
| Selo do Caixa: consulta 497-520 (cliente `NomeFantasia, Nome, Ponto_GPS, gps`), `seloGps` 618-620 (`seloEntrega(e.gpsEntrega, e.cliente.Ponto_GPS)`; balcão = null). A tela `CaixaDiarioPage.jsx` 43-62 é o **único** consumidor de `seloGps` | `routes/caixa.js` |
| Dashboard do entregador: select 1041-1046; paradas 1105-1115 (`endereco` do cadastro, `gps: Ponto_GPS`); `cidades` 1107 (fica para a fatia 6) | `routes/dashboards.js` |
| `/visitas` compara `gpsEntrega` × `Ponto_GPS` do cadastro (1376-1425). **Sem consumidor no frontend** (grep) | `routes/adminDashboard.js` |
| Auditoria (`/entregas/auditoria`, `/gerencial`, `/:id`): só mostra link com as coordenadas da entrega; **não existe selo × cadastro lá** — nada a comparar nesta fatia (o detalhe `ModalDetalheEntrega` é da fatia 6) | `routes/entregas.js` 890-1122 |

### Frontend (`frontend/src/`)

| Tema | Onde |
|---|---|
| Botão "Maps" `handleAbrirMaps(cliente)` 47-55 (ponto do cadastro, senão busca pelo endereço do **cadastro**); linha de endereço 159-161; botão 219-225. Cartão tem `transform … active:scale-[0.98]` (171): `position:fixed` dentro de ancestral com `transform` **não é relativo à tela** — a janela tem que ir em portal | `pages/Motorista/Entregas/PainelMotorista.jsx` |
| `CardEntregaPendente` 963-1073: `abrirMaps` 968-975 (cadastro), endereço 1000-1002, `ChipGpsEndereco` 1010 (compara endereço escrito × ponto **do cadastro**); efeito que pede o selo em lote 1578-1600 (filtro 1585); `<CardEntregaPendente>` usado em 2669 | `pages/Rota/RotaLeads.jsx` |
| `abrirMapa(parada)` 61-65: `parada.gps \|\| parada.endereco` (os dois vêm do cadastro) | `pages/Dashboard/DashboardEntregador.jsx` |
| Alerta `!pedido.cliente?.Ponto_GPS` 657-662 → "Atualizar GPS do cliente" → `ClientePopup` → `POST /gps-clientes/cliente/:uuid/ponto` (**2º caminho que move o ponto do cadastro**, com o motorista parado na outra cidade); `naPortaInfo` 596-598 | `pages/Motorista/Entregas/CheckoutEntregaModal.jsx` |
| `NaPortaGpsModal` envia `pedidoId` (linha 38-39); `EntregarAmostraModal` (amostra: não muda) | `pages/Motorista/Entregas/` |
| Helpers prontos: `foraDoCadastro(le)` 116, `faltaEscolherLocal`, `enderecoDoLocal`, `enderecoCompletoDoLocal`, `cidadeDaEntrega`, `rotuloDaFaixa`, **`linkMapaDoLocal` (ordem link > texto > ponto — é a do escritório, NÃO serve para o motorista)**, `semAcento` (privado); `FaixaOutraLoja` (com `rotulo`/`semCidade`) | `components/LocalEntrega/lojaUtils.js`, `SeletorLocalEntrega.jsx` |
| `abrirLinkExterno(url)` (âncora `target=_blank` no gesto do toque; é o que mantém o mapa abrindo dentro do PWA/iOS) | `utils/linkExterno.js` |
| Selo do Caixa `SeloGps` (textos "do ponto cadastrado do cliente") | `pages/Caixa/CaixaDiarioPage.jsx` 43-62, usos 1127 e 1234 |

## 3. Decisões do arquiteto (para o dev não precisar decidir)

**(a) Fonte única do "fora do cadastro" = o `localEntrega` resolvido no servidor, por `anexarSeLigado`.** Flag desligada → nenhum `localEntrega` → todo o código novo cai no caminho de hoje. O frontend **nunca** decide sozinho: só reage à presença de `localEntrega` com `foraDoCadastro` (mesma definição nos dois lados: `origem ∈ {PEDIDO, LOCAL_CLIENTE}` e sem `faltaEscolher`). Backend ganha `entregaForaDoCadastro(le)` exportado em `utils/enderecoEntrega.js`.

**(b) O carimbo `destinoConcluido` é a prova gravada de que a entrega foi fora do cadastro** e é ele que protege o GPS depois do fato (coletarSinais, na-porta). Ele é escrito pelo `concluir` (único gravador de `gps_entrega`) e limpo pelo estorno. Valores gravados: `LOCAL_CLIENTE` (outra loja) e `PEDIDO` (outro endereço). `CADASTRO` **não** é gravado (não cria linha para quem entrega no cadastro).

**(c) Carimbo gravado DEPOIS da `$transaction` do concluir**, em `try/catch` com `await` antes de responder (regra do projeto: o que é secundário/log fica fora da transação; erro aqui **nunca** desfaz nem bloqueia a entrega). A decisão "não perguntar na porta / não reavaliar" usa o destino resolvido **em memória**, não o carimbo — então mesmo que a gravação do carimbo falhe, o motorista não é perguntado. O resíduo (carimbo falhou ⇒ aquele voto pode contar em `coletarSinais`) é limitado: precisa de 3 sinais em 2 dias distintos num raio de 100 m para gerar, no máximo, uma **sugestão** na Saúde GPS (quem aplica é uma pessoa).

**(d) Falha ao resolver o destino no concluir (banco lento) = postura conservadora para o GPS:** `anexarSeLigado(..., { propagar: true })` em `try/catch`; se estourar, a entrega segue, `gps: null` (sem pergunta, sem reavaliação), log `[LocalEntrega]`. Nunca bloqueia.

**(e) Foto da loja só para modo `LOJA` explícito.** `concluir` com destino `LOCAL_CLIENTE` e linha com `modo==='LOJA'`: grava na mesma linha `logradouro…referencia`, `pontoGps` (= `le.endereco` / `le.ponto`), `destinoConcluido='LOCAL_CLIENTE'`, `concluidoEm`. O resolvedor já lê isso (ramo `modo==='LOJA'` + `destinoConcluido`). Kit Festa cuja loja é **derivada do texto** (sem `modo`): grava só o carimbo (sem foto); consequência aceita: se a loja for editada depois, a leitura histórica do Kit pode mudar (os Kit entregues não são alterados no banco, só relidos). `AVULSO`: o endereço digitado já é o dado; só carimbo `PEDIDO` (o resolvedor usa esse carimbo para manter o outro endereço mesmo se a loja sair).

**(f) `coletarSinais`: exclusão por um conjunto de `pedidoId` carimbados**, lido numa consulta pequena (`pedidoLocalEntrega.findMany({ where: { destinoConcluido: { in: ['PEDIDO','LOCAL_CLIENTE'] } }, select: { pedidoId: true } })`) e aplicado **só no laço dos votos**, depois da detecção de lote. Assim: (1) pedido sem linha lateral continua votando (não há join nem `not/notIn`, a armadilha do Prisma); (2) a detecção de baixa em lote continua enxergando **todos** os pedidos (inclusive no modo "saúde geral" `clienteUuids=null`, em que as duas consultas viram uma); (3) a exclusão **não depende da flag** (carimbo gravado não some se o dono desligar depois). Os selects das duas consultas ganham `id: true`. Resultado idêntico ao de hoje enquanto não existir carimbo.

**(g) `na-porta` com `pedidoId`:** recusa quando `pedidoLocalEntrega.destinoConcluido ∈ {PEDIDO, LOCAL_CLIENTE}` **ou** (flag ligada e o pedido resolve fora do cadastro agora). Só vale se o pedido pertence a esse `:uuid` (`pedido.clienteId === uuid`); `pedidoId` desconhecido/de amostra/ausente segue o caminho de hoje. Resposta `409 { error, codigo:'ENTREGA_FORA_DO_CADASTRO' }`, **apaga o arquivo que o multer já gravou** (`fs.unlink(req.file.path)`, sem erro se falhar), não cria `ClienteGpsSinal`, não define 1º ponto, não reavalia. (Por que 409 e não 400: é conflito de estado; o front já trata erro com toast.)

**(h) Janela do mapa no motorista = 1 componente + 1 hook** (`AvisoMapaEntrega.jsx` com `useAvisoMapaEntrega`), usado pelos 3 botões. Sem `localEntrega` fora do cadastro o hook chama **a mesma função de hoje** (a do cadastro) — DOM e comportamento idênticos. Janela em **portal** (`document.body`). "Abrir mapa" chama `abrirLinkExterno` **síncrono no toque** (não esperar nada assíncrono).

**(i) Destino do mapa do motorista (novo helper `destinoMapaMotorista(le)` em `lojaUtils.js`):**
1. `le.ponto` válido → `https://maps.google.com/?q=<lat>,<lng>` (mesma URL que o motorista usa hoje);
2. senão `le.linkLocalizacao` (só `http/https`);
3. senão busca `https://www.google.com/maps/search/?api=1&query=<texto, cidade>` (acrescenta a cidade quando o texto normalizado ainda não a cita; texto vazio → monta da estrutura `endereco`);
4. senão `null` → janela diz "esta entrega ainda não tem localização no mapa, confirme com o escritório" e **o botão Abrir mapa fica desligado**. **Nunca** cai no cadastro.

**(j) Textos da janela (por caso)** — comparar `le.cidade` com `cliente.End_Cidade` por `semAcento` (novo helper `mesmaCidade`):
- cidade diferente: "Atenção: esta entrega é em **Joinville**, não em Araquari" (se o cadastro não tem cidade: "…é em Joinville");
- mesma cidade: "Atenção: esta entrega é em outro endereço de **Araquari**: Rua X, 450, Bairro" (rua+número+bairro de `le.endereco`; sem estrutura, `le.texto`);
- sem cidade (`le.cidade` nulo — texto solto do Kit/pedido): "Atenção: esta entrega não é no endereço do cadastro" + faixa `OUTRO ENDEREÇO` (sem cidade).
Faixa: `FaixaOutraLoja` (laranja, fixa) com `rotuloDaFaixa(le)`; `semCidade` ligado para o último caso. Mostrar também o endereço do local (`enderecoCompletoDoLocal`).

**(k) Prioridade manual** (`PATCH /:id/prioridade`): a trava "sem ponto GPS" passa a olhar o ponto da **entrega** quando ela é fora do cadastro: sem ponto → 400 "A entrega deste pedido (<cidade>) não tem localização no mapa. Peça ao escritório para marcar o ponto." (mesma régua de hoje para cliente sem ponto; ver decisão do dono nº 1). Flag desligada/cadastro: texto e regra de hoje.

**(l) Selo do Caixa:** fora do cadastro → `seloEntrega(e.gpsEntrega, le.ponto)` com `alvo: 'LOCAL'` (campo **aditivo**); sem ponto → `seloGps = null` (balcão já usa null; a tela trata). Front: com `alvo==='LOCAL'` o texto diz "do ponto do local de entrega" (em vez de "do cadastro"). Auditoria: nada a mudar (não tem selo).

**(m) O que o ponto de loja nunca recebe:** `na-porta` e votos só existem para o **cadastro**. A coluna `alvo` de `clientes_gps_sinais` continua sem uso (não remover). Não criar voto para a loja nesta fatia.

## 4. Plano de execução

### dev-backend (nesta ordem)

**B0. Preparação (para dar para testar) — `services/gpsClientesService.js` 17-18 e `routes/gpsClientesRoutes.js` 5-6:** trocar `new PrismaClient()` por `require('../config/database')` (o singleton, que é o padrão do restante de `routes/` e `services/`; reduz conexões). Sem isso os testes não conseguem simular o banco desses dois arquivos. Conferir por grep que nada exporta/usa a instância antiga.

**B1. `utils/enderecoEntrega.js`:** exportar `entregaForaDoCadastro(le)` = `!!le && !le.faltaEscolher && (le.origem === 'PEDIDO' || le.origem === 'LOCAL_CLIENTE')`. Não mexer no resolvedor.

**B2. `services/localEntregaService.js`** (novas funções, exportadas; reaproveitar `violouUnico` 218):
1. `destinoForaDoCadastro(pedidoRef, { propagar = false } = {})` → `localEntrega` resolvido (objeto) quando a entrega vai fora do cadastro, senão `null`. Usa `anexarSeLigado([ref], { propagar })`. `ref` = o próprio pedido que a rota já leu (precisa de `id, clienteId, createdAt, statusEntrega, statusEnvio, cancelado, cliente.End_*` para não gerar consultas extras).
2. `carimbarConclusao({ pedidoId, local, db = prisma })`: se `local.origem==='LOCAL_CLIENTE'` e a linha existente tem `modo==='LOJA'` → `update` com a foto (`logradouro, numero, complemento, bairro, cidade, estado, cep, referencia` de `local.endereco`; `pontoGps: local.ponto`) + `destinoConcluido:'LOCAL_CLIENTE'` + `concluidoEm: new Date()`; senão `upsert` só com `destinoConcluido` (`'LOCAL_CLIENTE'` ou `'PEDIDO'`) e `concluidoEm` (criação com `modo:null`); em `P2002` relê e atualiza (padrão de `gravarDoPedido`).
3. `limparConclusao({ pedidoId, db })`: `updateMany({ where:{ pedidoId, destinoConcluido:{ not:null } }, data:{ destinoConcluido:null, concluidoEm:null } })` + `updateMany({ where:{ pedidoId, modo:'LOJA' }, data: escolhaVazia() })` (zera a foto; o `modo` LOJA fica — é a escolha). Não toca em `AVULSO` (o endereço digitado é a escolha) nem apaga a linha.
4. `entregaCarimbadaFora(pedidoId, clienteId)` → boolean: carimbo `PEDIDO`/`LOCAL_CLIENTE` **ou** (flag ligada e resolve fora agora). Erro de leitura da flag: devolve `false` e loga (a trava principal é a do carimbo).
5. `entregasForaDoCadastro(pedidoIds)` → `Set<pedidoId>` dos carimbados (usado por `coletarSinais`; 1 consulta).
6. Atualizar o comentário-aviso 787-793 (o item (c) deixa de ser "F2 filtrar `alvo`" e passa a "exclusão por carimbo, B4").

**B3. `routes/entregas.js`**
1. `/pendentes` (depois de 231, antes do `res.json` 279): `await localEntregaService.anexarSeLigado(pedidosEnriquecidos)` (modo tolerante: erro vira log e a lista sai sem o campo). Só pedidos — **amostras ficam como estão**. Os pedidos já têm `statusEntrega/statusEnvio/cancelado/createdAt` e `cliente.End_*`; o Kit (`kitFestaPedido`) vem por 1 consulta em lote.
2. `/concluidas` (depois de 340): mesma chamada (recomendado — ver decisão do dono nº 2; 1 linha, só leitura).
3. `/:id/concluir`:
   - select do cliente (489) ganha `End_Logradouro, End_Numero, End_Complemento, End_Bairro, End_Cidade, End_Estado, End_CEP` (evita 1 consulta; não muda resposta);
   - **antes** da `$transaction` (antes de 558): `let destino = null, destinoIncerto = false; try { destino = await destinoForaDoCadastro(pedido, { propagar: true }); } catch (e) { destinoIncerto = true; console.error('[LocalEntrega] destino da entrega indeterminado (entrega segue):', e.message); }`. Passar o próprio objeto `pedido` (ele já tem os campos escalares do pedido);
   - a `$transaction` **não muda**;
   - depois do `if (entregaJaFinalizada)` (596-598), em `try/catch` próprio e com `await`: `if (destino) await carimbarConclusao({ pedidoId: id, local: destino })`; falha = log `[LocalEntrega] carimbo da entrega (entrega já registrada)`;
   - bloco GPS (616-638): `if (destino || destinoIncerto) { gpsInfo = null; }` **antes** do `else` de hoje; **sem** `seloEntrega`, **sem** `perguntarNaPorta`, **sem** `reavaliarCliente`. Caminho de hoje fica intacto para todo o resto;
   - a resposta continua `{ message, gps, convertido? }` (`gps` nulo: o front já usa `?.`);
   - **não mexer** na conversão de pedido especial, nos pagamentos e na `$transaction`; `amostra/:id/concluir` fica como está.
4. `DELETE /:id/estorno`: dentro da `$transaction` existente (1055-1073), depois do `tx.pedido.update`, `await limparConclusao({ pedidoId: id, db: tx })` (são 2 `updateMany`, sem efeito se não houver linha; o `timeout:20000` já existe). O ramo `entregaDiretaService.desfazer` (Delivery/balcão) não passa por aqui e não tem carimbo.
5. `PATCH /:id/prioridade`: select do cliente (1135) ganha `UUID` e `End_*`; antes da trava de GPS: `const le = await destinoForaDoCadastro({ ...pedido })` (tolerante: erro ⇒ trata como cadastro). Se `le`: `if (prioridade && !pontoValido(le.ponto)) return 400 (texto da decisão k)`; senão segue a trava de hoje. Resto da função (renumeração) igual.

**B4. `services/gpsClientesService.coletarSinais`** (172-256), conforme (f): selects de 178-187 e 196-201 ganham `id: true`; depois de montar `parsed` (208) e o `emLote`, ler `const foraDoCadastro = await localEntregaService.entregasForaDoCadastro(ids)` (ou direto `prisma.pedidoLocalEntrega.findMany`) e, no laço dos votos (229-232), `if (foraDoCadastro.has(e.id)) return;` **depois** do `if (emLote.has(i)) return;`. Não alterar a 2ª consulta nem o cálculo de lote. (Cuidado com `require` circular: `localEntregaService` → ? não importa `gpsClientesService`; confirmar por grep antes de importar. Se houver ciclo, usar o `prisma` direto.)

**B5. `routes/gpsClientesRoutes.js` na-porta (141-190):** logo depois das validações de `ponto`/`req.file`, se `req.body.pedidoId`: ler `pedido {id, clienteId, createdAt, statusEntrega, statusEnvio, cancelado}`; se `pedido?.clienteId === req.params.uuid` e `await entregaCarimbadaFora(...)` → apagar `req.file.path` (try/catch) e `res.status(409).json({ error: 'Esta entrega foi feita em outro local (não é o endereço do cadastro). O ponto do cliente não é alterado por ela.', codigo: 'ENTREGA_FORA_DO_CADASTRO' })`. Nada gravado.

**B6. Selos e dashboards (leitura):**
- `routes/caixa.js`: select do cliente (499) ganha `UUID, End_*` (evita consulta extra; resposta é montada à mão — não vaza campo); depois de 520 `await localEntregaService.anexarSeLigado(entregas)`; 618-620: `const le = e.localEntrega; const fora = entregaForaDoCadastro(le); seloGps = balcão ? null : fora ? (pontoValido(le.ponto) ? { ...seloEntrega(e.gpsEntrega, le.ponto), alvo: 'LOCAL' } : null) : seloEntrega(e.gpsEntrega, e.cliente?.Ponto_GPS)`.
- `routes/dashboards.js` entregador: select (1041-1046) ganha `clienteId, createdAt, statusEntrega, statusEnvio, cancelado` (campos de entrada; resposta é montada à mão); `await anexarSeLigado(pendentes)`; em `proximas` (1105-1115): quando `entregaForaDoCadastro(p.localEntrega)` → `endereco` = `p.localEntrega.texto` (ou `''`), `gps` = `p.localEntrega.ponto || null` (**nunca** o do cadastro) e **acrescenta** `localEntrega`, `cidadeCadastro: p.cliente?.End_Cidade ?? null`; senão objeto idêntico ao de hoje. `cidades` (1107) fica (fatia 6).
- `routes/adminDashboard.js` `/visitas` (1376-1425): `anexarSeLigado(pedidosEntregues)`; fora do cadastro → compara `gpsEntrega` com `le.ponto`; sem ponto → conta em `entregasSemGpsCliente` (bucket neutro). Sem consumidor no frontend: baixo risco, mantido por coerência. Opcional se estourar o prazo — não bloqueia a entrega da fatia.
- `routes/adminReset.js` (ferramenta de reset da "Entregas Realizadas"): acrescentar a limpeza do carimbo no mesmo `updateMany` lógico (`pedidoLocalEntrega.updateMany` fora do `where` de pedido) — 3 linhas, opcional.

**B7. Testes** (`backend/tests/localEntregaFatia4.test.js`, estilo do `localEntregaFatia3.test.js`: prisma simulado, rota montada em `express` no `127.0.0.1`; ver seção 7).

**B8.** Subir `deployMarker` em `routes/adminExec.js` (hoje `local-entrega-fatia3-2026-12-09`, linha 106) para `local-entrega-fatia4-2026-12-…`.

### dev-frontend (depois do backend publicado; o front tolera campo ausente)

**F1. `components/LocalEntrega/lojaUtils.js`** (helpers puros, sem JSX): `mesmaCidade(a, b)` (usa `semAcento`); `destinoMapaMotorista(le)` (decisão i → `{ url, tipo: 'PONTO'|'LINK'|'TEXTO' } | null`); `textoAvisoMapa(le, cidadeCadastro)` → `{ caso: 'OUTRA_CIDADE'|'MESMA_CIDADE'|'SEM_CIDADE', titulo, endereco }` (decisão j); `enderecoLinhaDoLocal(le)` ("Rua X, 450 — Bairro"). **Não alterar** `linkMapaDoLocal` (é do escritório).

**F2. Novo `components/LocalEntrega/AvisoMapaEntrega.jsx`:** `<AvisoMapaEntrega aberto localEntrega cidadeCadastro onFechar onAbrir />` (portal em `document.body`, cartão branco `rounded-2xl`, faixa `FaixaOutraLoja`, título em negrito, endereço, botões `min-h-[44px]` em pílula: "Abrir mapa" `bg-primary` e "Voltar" outline; sem destino → botão desligado + texto da decisão i.4; `max-h` com rolagem interna; sem rolagem lateral a 375px) e o hook `useAvisoMapaEntrega()` → `{ abrirMapaDaEntrega({ localEntrega, cidadeCadastro, abrirCadastro }), modalAviso }`: se `foraDoCadastro(localEntrega)` abre a janela, senão chama `abrirCadastro()` (o código de hoje). "Abrir mapa": `abrirLinkExterno(destino.url)` no mesmo toque e fecha a janela.

**F3. `pages/Motorista/Entregas/PainelMotorista.jsx`:** `handleAbrirMaps(cliente)` → `abrirMapaDaEntrega({ localEntrega: entrega.localEntrega, cidadeCadastro: entrega.cliente?.End_Cidade, abrirCadastro: () => handleAbrirMaps(entrega.cliente) })` (botão 219 passa a `entrega`; amostra não tem `localEntrega` ⇒ caminho de hoje); `{modalAviso}` no fim do componente; no cartão (159-161) com `foraDoCadastro`: faixa laranja acima do endereço e a linha do endereço mostra o do local (cidade/bairro do local) — sem `localEntrega` o JSX sai idêntico. Aba "Já Finalizadas" (se a decisão nº 2 for sim): só a faixa e o endereço do local, sem botão de mapa.

**F4. `pages/Rota/RotaLeads.jsx` (`CardEntregaPendente` 963-1073):** `abrirMaps` pelo mesmo hook; endereço (1000-1002) e faixa como no F3; **não renderizar** `<ChipGpsEndereco>` (1010) quando `foraDoCadastro(pedido.localEntrega)` (ele compara o endereço do cadastro com o ponto do cadastro); no efeito 1578-1600 excluir esses pedidos do lote de selos (`.filter(p => !foraDoCadastro(p.localEntrega))` antes de `.map(p => p.cliente)`). `CardAmostraEntrega` não muda.

**F5. `pages/Dashboard/DashboardEntregador.jsx`:** `abrirMapa(proxima)` usa o hook com `localEntrega: parada.localEntrega, cidadeCadastro: parada.cidadeCadastro`, `abrirCadastro` = o código de hoje; faixa curta na "Próxima parada" quando `foraDoCadastro` (o endereço mostrado já vem do local, B6).

**F6. `pages/Motorista/Entregas/CheckoutEntregaModal.jsx`:** condição do alerta (657) vira `!pedido.cliente?.Ponto_GPS && !foraDoCadastro(pedido.localEntrega) && !alertaGpsDismissed`; o bloco 596-598 não muda (com `gps: null` nunca dispara). Nenhuma janela nova ao finalizar. (`ClientePopup` aberto pelo "ver cliente" continua sendo ação manual do usuário — ver risco R4.)

**F7. `pages/Caixa/CaixaDiarioPage.jsx` (43-62):** `SeloGps` troca "do cadastro" / "ponto cadastrado do cliente" por "do ponto do local de entrega" quando `selo.alvo === 'LOCAL'`. Sem `alvo`, texto igual ao de hoje.

**F8.** Build limpo (`cd frontend && npm run build`). Nada de `window.open`. Menus (se houver) com `SelectBusca`. Nenhum filtro novo.

### Manual/Clippy e novidade
Entram no **mesmo commit do "Ligar"** (como na fatia 3): `backend/manuais/abas/minhas-entregas.md`, `rota.md`, `dashboard.md` (entregador), `caixa.md`, `saude-pontos-gps.md`. Nenhuma rota/permissão nova ⇒ tabela `ABAS` não muda.

## 5. Ordem de publicação segura

1. **Backend sozinho** (B0–B8), flags desligadas → conferir `deployMarker` no ar e, para o cliente A (e para o B com flag desligada), que `/entregas/pendentes`, `/entregas/concluidas`, `/dashboards/entregador`, `/caixa/resumo` saem **idênticos** (diff vazio) e que `na-porta` com `pedidoId` comum segue funcionando.
2. **Frontend** (F1–F8), flags desligadas → nada aparece (campo ausente). Build + conferir o chunk no ar.
3. Fatia 5 (mapa/divisão/roteirização). **Só depois** ligar (editor → cadastrar a loja com ponto → `exibir`+`operacao`+`mapa`). Ligar sem a fatia 5 faz "Organizar rota" posicionar a entrega de Joinville no ponto de Araquari.
4. Em produção, a pergunta "na porta" do cliente comum precisa continuar funcionando depois do deploy (teste de regressão obrigatório do QA).

## 6. Riscos e efeitos colaterais

| # | Risco | Mitigação |
|---|---|---|
| R1 (alto) | **Mover o ponto GPS do cadastro com uma entrega feita em Joinville.** Quatro caminhos reais: (1) `na-porta` — se o cadastro **não tem ponto**, o "estou na porta" vira o 1º ponto; (2) votos em `coletarSinais` → `SUSPEITO` + sugestão na Saúde GPS (pessoa aplica); (3) `AlertaGpsFaltante` → `ClientePopup` → `/ponto`; (4) o motorista abrir a ficha e ajustar o ponto à mão | (1) concluir não pergunta (decisão c/d) **e** `na-porta` recusa por carimbo/resolução (g), apagando a foto; (2) exclusão por carimbo em `coletarSinais` (f); (3) alerta escondido (F6); (4) ação manual deliberada de quem tem `Pode_Editar_GPS`/`Pode_Executar_Entregas` — **não é bloqueada nesta fatia** (aceito; registrar no manual/novidade: "ponto de cliente só se ajusta na porta do cadastro") |
| R2 | **Flag desligada ≠ idêntica** | Todo consumidor passa por `anexarSeLigado` (nenhuma consulta além da config em cache). Consultas que existem mesmo desligado, mas sem efeito visível: `entregasForaDoCadastro` (1 consulta pequena, devolve vazio) e 2 `updateMany` no estorno (nenhuma linha). Teste de "resposta idêntica" para as 4 rotas (seção 7) |
| R3 | **Entrega concluída antes de ligar a flag**: sem carimbo ⇒ vota normalmente no cadastro (era entrega do cadastro no mundo anterior). Pedido já escolhido (via UI só existe com as 3 flags ligadas — `NovoPedido.jsx` usa `operacaoLigada`) | Aceito e documentado. Nenhum dado é reescrito retroativamente |
| R3b | **Entrega concluída DEPOIS de ligar, mas com o card aberto desde antes**: a tela do motorista não tem `localEntrega` | A decisão é do servidor no `concluir` (resolve na hora): GPS fica protegido mesmo com tela velha; só a janela do mapa só aparece depois de recarregar a lista (a lista recarrega ao trocar de aba / `fetchEntregas`) |
| R3c | **Desligar a flag com pedidos já escolhidos e em carga**: voltam a valer cadastro (inclusive para o GPS, pois não haverá carimbo) | Documentar no manual do dono: "desligar volta tudo ao cadastro"; carimbos já gravados continuam protegendo o histórico |
| R4 | `ClientePopup` e "Ajustar ponto" seguem ajustando o cadastro por ação manual | Fora do escopo (ver R1-4). Se o dono quiser trava/aviso, é fatia futura |
| R5 | **Estorno** deixa foto/carimbo velhos e a próxima conclusão herda | `limparConclusao` dentro da `$transaction` do estorno (B3.4). Teste. `adminReset` (opcional B6) |
| R6 | Estorno de entrega **sem carga** (Delivery/balcão) e entrega marcada pelo Delivery **não passam pelo `concluir`**: não gravam carimbo nem foto | Aceito: não há `gps_entrega` ali (nada vota). Efeito: pedido `LOJA` entregue pelo Delivery relê a loja ao vivo (se a loja for editada/removida depois, o histórico muda). Decisão do dono nº 3 |
| R7 | Carimbo gravado fora da transação pode falhar | `try/catch` + log; GPS ainda protegido na hora (decisão c); resíduo limitado a votos que só geram sugestão |
| R8 | `anexarSeLigado` em `/pendentes` e `/concluidas` soma 3–4 consultas em lote | Aceitável (sem N+1); mede-se `/entregas/pendentes` antes/depois com a flag ligada |
| R9 | `new PrismaClient()` → singleton em 2 arquivos (B0) | Mudança mecânica; QA roda a Saúde GPS e o `na-porta` do cliente comum depois |
| R10 | **Janela dentro de ancestral com `transform`** (cartão do `PainelMotorista`) fica presa/cortada | Portal em `document.body` (F2) e conferir no celular real de 375px |
| R11 | `linkLocalizacao` sem `https` / link de app (Waze) | Já validado no gravar (`validarLinkLocalizacao`); abre via `abrirLinkExterno` (âncora) |
| R12 | **Sem ponto e sem texto/link** (loja só com ponto vazio é impossível; avulso sempre tem texto ou estrutura) | Janela diz que não há localização e desliga "Abrir mapa" (nunca cai no cadastro) |
| R13 | `Kit Festa` de cliente com loja: destino derivado do texto pode variar entre leituras | Decisão (e): só carimbo, sem foto; texto do Kit não é alterado depois da entrega pela UI (pedido entregue não é editável) |
| R14 | `/visitas` do `adminDashboard` | Sem consumidor no front; coerente com o selo; opcional |
| R15 | API `/api/ia-consulta/v1` | **Não tocada** |

## 7. Critérios de aceite (testáveis)

Banco local `hardt_local`; ligar via `POST /api/local-entrega/config`. Cliente A (sem loja), cliente B (Araquari com ponto + loja em Joinville com ponto), cliente C (Araquari **sem ponto** + loja em Joinville).

### Testes automatizados de backend (`backend/tests/localEntregaFatia4.test.js`; `npm test` verde)

1. **Flag desligada — respostas idênticas.** Com linhas `LOJA`/`AVULSO` presentes no banco simulado e a config desligada: `/entregas/pendentes`, `/entregas/concluidas`, `/dashboards/entregador` (paradas com **as mesmas chaves** de hoje, `gps`/`endereco` do cadastro) e `/caixa/resumo` (`seloGps` do cadastro, sem `alvo`) **não têm** `localEntrega`/`cidadeCadastro`; `pedidoLocalEntrega.findMany` **não é chamado** pelo carregador (contador de consultas).
2. **Concluir `LOJA` (flag ligada): não cria sinal nem mexe no cadastro.** `POST /entregas/:id/concluir` com GPS "longe do cadastro" e `FORA`/`SEM_PONTO`: resposta `gps === null` (e continua `message`), `reavaliarCliente` **não** chamado (espião), `clienteGpsSinal.create`, `cliente.update` e `clienteGps.upsert` **nunca** chamados; carimbo `destinoConcluido='LOCAL_CLIENTE'` + `concluidoEm` + **foto** (`logradouro, numero, bairro, cidade, estado, cep` e `pontoGps` iguais à loja) gravados na linha `modo:'LOJA'`; a `$transaction` do concluir segue com `timeout:20000, maxWait:10000`.
3. **Concluir `AVULSO` (com cidade) e Kit com texto de cliente com loja:** idem 2, carimbo `PEDIDO` (e nenhuma foto, nenhuma linha com `modo` inventado).
4. **Concluir no cadastro com a flag ligada (cliente com loja que escolheu `CADASTRO`, e cliente A):** comportamento de hoje — `gps.perguntarNaPorta === true` quando `FORA`/`SEM_PONTO`, `reavaliarCliente` chamado, nenhum carimbo gravado.
5. **Carimbo falhando:** `carimbarConclusao` lança → entrega responde 200, `gps === null`, log registrado, nada desfeito.
6. **Destino indeterminado:** leitura da config/laterais estoura → entrega 200, `gps === null`, sem pergunta.
7. **`na-porta` recusa:** `pedidoId` de pedido carimbado `LOCAL_CLIENTE`/`PEDIDO` (e de pedido que resolve fora com a flag ligada) → 409 `ENTREGA_FORA_DO_CADASTRO`, arquivo removido (espião em `fs.unlink`), `clienteGpsSinal.create` e `registrarMudanca` **não** chamados, mesmo com cliente sem ponto. Regressão: `pedidoId` de pedido do cadastro, `pedidoId` ausente, `pedidoId` de outro cliente e `pedidoId` desconhecido seguem o caminho de hoje (sinal criado; cliente sem ponto vira 1º ponto).
8. **`coletarSinais`:** (a) pedido carimbado fora do cadastro **não** entra nos votos; (b) pedido **sem linha lateral** continua entrando (explícito: mesmo cliente, 3 pedidos em 3 dias, 1 carimbado ⇒ 2 votos); (c) o carimbado **ainda participa da detecção de lote** (dois clientes baixados no mesmo ponto em <10 min, um deles carimbado ⇒ o outro continua descartado como lote); (d) modo "saúde geral" (`clienteUuids=null`) tem o mesmo resultado; (e) sem nenhum carimbo o resultado é idêntico ao de hoje.
9. **Estorno:** depois do concluir `LOJA`, `DELETE /entregas/:id/estorno` zera `destinoConcluido`, `concluidoEm` e a foto, mantém `modo:'LOJA'`; `AVULSO` mantém texto/cidade/link; sem linha lateral, o estorno funciona como hoje.
10. **Prioridade:** fora do cadastro **com** ponto da entrega ⇒ 200 mesmo com o cliente sem ponto de cadastro; fora **sem** ponto ⇒ 400 com a mensagem nova; cadastro ⇒ trava de hoje; flag desligada ⇒ idêntico.
11. **Selo do Caixa:** fora com ponto ⇒ `seloGps` calculado contra o ponto da entrega, `alvo:'LOCAL'`; fora sem ponto ⇒ `null`; cadastro/balcão como hoje.
12. **Dashboard do entregador:** fora ⇒ `gps`/`endereco` do local (nunca do cadastro) + `localEntrega`; cadastro ⇒ objeto idêntico.
13. **Resolvedor/helper:** `entregaForaDoCadastro` (CADASTRO, RETIRADA e `faltaEscolher` ⇒ false; LOCAL_CLIENTE e PEDIDO ⇒ true).

### Aceite funcional (resumo)
- Concluir em Joinville **não** cria sinal e **não** muda o ponto de Araquari (conferir `clientes.Ponto_GPS`, `clientes_gps_sinais`, `clientes_gps.selo`, `clientes_gps_log` antes e depois).
- Janela do mapa aparece uma vez por toque, só quando fora do cadastro; mapa abre no destino da ordem ponto → link → texto+cidade; nunca no cadastro.
- Cliente A e pedidos no cadastro: telas, pergunta "na porta" e mapa **idênticos** a hoje.
- Amostra continua no cadastro; NF-e/DANFE/recibo/cobrança intocados; `cd frontend && npm run build` limpo.

### Roteiro para o QA clicar (celular 375px, Chrome emulando iPhone SE; flag ligada em `hardt_local`)

Dados: cliente B (cadastro Araquari com ponto; loja Joinville com ponto), cliente C (cadastro Araquari **sem ponto**; loja Joinville com ponto), cliente A (só cadastro). Pedidos na carga do motorista:
- P1 B → **LOJA** · P2 B → **outro endereço, cidade Joinville, com link** · P3 B → **outro endereço, cidade Araquari** (rua diferente) · P4 B → **Kit Festa** com endereço em texto solto, sem cidade · P5 B → **LOJA** da qual se removeu o ponto (só texto) · P6 B → escolheu **Cadastro** · P7 C → **LOJA** · P8 A → comum · P9 amostra para B.

1. **/minhas-entregas** (aba "A Entregar"), sem rolagem lateral:
   - P1: faixa laranja `OUTRA LOJA: JOINVILLE`; endereço mostrado é o da loja; tocar em "Maps" abre **uma** janela: "Atenção: esta entrega é em Joinville, não em Araquari" + endereço + "Abrir mapa" / "Voltar" (altura ≥ 44px). "Abrir mapa" abre `maps.google.com/?q=<lat,lng da loja>` (capturar o `href` da âncora criada por `abrirLinkExterno`). "Voltar" fecha sem abrir nada.
   - P2: mesma janela (cidade diferente); destino = **o ponto** se houver, senão o **link informado**.
   - P3: texto "Atenção: esta entrega é em outro endereço de Araquari: <rua, número>, <bairro>".
   - P4: faixa `OUTRO ENDEREÇO` (sem cidade) e texto "Atenção: esta entrega não é no endereço do cadastro"; mapa = busca pelo texto.
   - P5: janela abre; mapa = busca "texto, Joinville" (nunca o cadastro).
   - P6 e P8: **sem** faixa, **sem** janela; abre direto o mapa do cadastro como sempre.
   - P9 (amostra): como sempre.
2. **Fazer Check-in de P1** (GPS simulado em Joinville, ou "FalhaSinal"): finalizar → **nenhuma** janela "Você está na porta?", **nenhum** alerta "GPS não cadastrado" (testar também com **P7**, cliente sem ponto), nenhuma janela nova ao finalizar.
3. Conferir no banco: `clientes_gps_sinais` sem linha nova; `clientes.Ponto_GPS` de B/C inalterado; `pedidos_local_entrega` de P1 com `destino_concluido='LOCAL_CLIENTE'` + foto; P2 `PEDIDO`.
4. **Regressão (crítico):** check-in de P8 (cliente A) com GPS a 1 km do ponto → **continua** perguntando "Você está na porta?" e, respondendo "Sim" com foto, grava o sinal normalmente.
5. **Caixa:** P1 mostra selo calculado contra o ponto da loja (texto "do ponto do local de entrega"); P7 sem ponto de loja → sem selo; P8 como sempre.
6. **Estorno** de P1 (Auditoria): volta a PENDENTE, foto/carimbo limpos (banco); concluir de novo funciona.
7. **Prioridade:** estrela em P1 (loja com ponto) funciona; em P5 (sem ponto) mostra a mensagem nova; em P8 como sempre.
8. **/rota** (admin com carga) e **dashboard do entregador** (motorista): mesmos cartões, faixa e janela; "Abrir no mapa" do dashboard abre o local (não o cadastro); sem `ChipGpsEndereco` nos fora do cadastro.
9. **Flag desligada**: repetir 1 e 2 com P1/P2: nada de faixa, janela ou mudança; check-in pergunta "na porta" como hoje.
10. **Desktop 1280px** e iPad: janela centralizada, sem corte (portal), cartões intactos.

**Revisor confere:** nenhum `anexarLocalEntrega` direto (só `anexarSeLigado`); carimbo fora da `$transaction` do concluir e `limparConclusao` dentro da do estorno; `coletarSinais` exclui **só no laço dos votos**; nenhum `not/notIn` novo; nenhum campo do schema removido (nem `alvo`); `fs.unlink` do multer no recuso; frontend e backend com a **mesma** definição de "fora do cadastro"; nenhum `window.open`; build limpo; `deployMarker` novo; **nada** em NF-e, `validarPedidoEnviar`, devolução, `/api/ia-consulta/v1`.

## 8. O que NÃO fazer / NÃO mexer nesta fatia

- Mapa/divisão/roteirização (fatia 5): `embarquesMapa.js`, `MapaExpedicao.jsx`, `roteirizacao.js`, `chaveLocal`. Cidades do resto do sistema (fatia 6): `cidades` do dashboard (1107), `ModalDetalheEntrega`, `ListaEntregasGerencial`, separação/conferência, agenda Google.
- Não mexer na `$transaction` do concluir nem em pagamentos/conversão de especial/devolução/NF-e/DANFE/recibo/cobrança/`validarPedidoEnviar`; **nunca** fazer o erro do carimbo desfazer ou bloquear a entrega.
- Não remover a chamada automática de NF de devolução nem nada de `ModalDevolucao`/`ListaDevolucoes`.
- Não cair no ponto do cadastro quando o destino é outro; não escolher a loja sozinho; não reutilizar `linkMapaDoLocal` no motorista (ordem diferente); não usar o ponto da loja como voto/`alvo:'LOCAL'` (a coluna `alvo` continua sem uso e **não** é removida).
- Não criar coluna nova nem remover campo; não usar `not/notIn` do Prisma para "sem linha lateral" (usar o conjunto em memória); não usar `window.open` nem iframe; não renderizar a janela dentro do cartão com `transform`.
- Não mexer em amostra (continua no cadastro); não alterar `/api/ia-consulta/v1`.
- Não publicar manual/novidade antes do "Ligar" (o Clippy leria o manual ao publicar o backend).

## 9. Decisões que precisam do DONO

1. **Estrela de prioridade numa entrega fora do cadastro que está sem localização (loja/endereço sem ponto):** bloquear com a mensagem "não tem localização no mapa — peça ao escritório para marcar o ponto" (**recomendado**: mesma regra que já vale hoje para cliente sem ponto e empurra o escritório a marcar o ponto da loja) ou liberar a estrela mesmo assim?
2. **Aba "Já Finalizadas" do motorista (e a lista de concluídas do `/rota`)**: mostrar também a faixa e o endereço do local da entrega (**recomendado**, é só leitura e evita o cartão dizer "Araquari" para uma entrega feita em Joinville) ou deixar para a fatia 6?
3. **Entrega marcada pelo Delivery/balcão (sem carga) de pedido "outra loja":** hoje não passa pelo `concluir` e, por isso, não guarda a foto da loja; se a loja for editada/removida depois, a leitura histórica muda. **Recomendação:** aceitar agora e tratar na fatia 6 junto das demais telas (o impacto é só histórico, sem GPS envolvido). Quer tratar já?

Tudo o mais acima foi decidido e justificado; não precisa de resposta.
