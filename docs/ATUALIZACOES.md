# Atualizações do CA-Hardt

Registro de cada mudança relevante (mais recente primeiro). Cada PR acrescenta a sua entrada aqui, no mesmo PR.

## 15/12/2026 — Cadastrar conta financeira no app e conta do sócio ("Banco Clarkson") com relatório para a contabilidade

**Por quê:** o dono paga despesas da empresa no cartão pessoal (Nubank) e repassa dinheiro da Hardt para a conta dele. A contabilidade precisa enxergar isso separado: quanto a empresa transferiu, quanto o sócio gastou **pela empresa** (com a nota de cada gasto) e quem deve a quem. Até aqui as contas só nasciam do seed ou do sync com o Conta Azul — não havia como cadastrar uma nova pelo app.

**O que mudou (tudo aditivo)**
- `POST /api/contas-financeiras` (cria) e `PUT /api/contas-financeiras/:id` (nome, ativa/inativa, observação). **Só admin humano** (agente com token e usuário comum levam 403 `SEM_PERMISSAO`). **Não existe exclusão**: para tirar de uso, inativa. Regras: tipo da lista fechada — podem ser criados `CONTA_CORRENTE, BOLETO_BANCARIO, ASAAS, CARTAO_CREDITO, APLICACAO, POUPANCA, OUTROS, CONTA_SOCIO` (`DINHEIRO` existe só na Caixinha e não se cria outro); o tipo **não muda depois de criada** a conta (400 `TIPO_NAO_EDITAVEL`); nome obrigatório (até 80), único sem contar acento/caixa/espaços repetidos (409 `NOME_DUPLICADO`); nome novo não pode conter "caixinha" nem "conta azul" (400 `NOME_RESERVADO` — há rotinas que acham essas contas pelo nome); observação vazia vira "sem observação". O `GET /api/contas-financeiras` não mudou.
- **Conta "Banco Clarkson"** (tipo `CONTA_SOCIO`, id fixo) criada sozinha no boot se não existir (`garantirContaSocio`): nunca sobrescreve, não recria se o dono renomear ou inativar. Ela é uma conta como as outras: serve de destino de **Transferência entre contas** na Conciliação Bancária e de **banco da baixa** no Contas a Pagar. Transferência continua fora de DRE e Fluxo de Caixa. Nas listas de seleção de banco (baixa, Conciliação) ela vai para o **fim** e **nunca é a conta padrão**.
- `GET /api/financeiro-gerencial/conta-socio?de=&ate=&contaId=&formato=json|csv` (mesma permissão de Saldos por Conta; só leitura): transferências que entraram/saíram, despesas da empresa pagas pela conta (com situação da nota: anexada ou **PENDENTE**), IOF em destaque, ajustes e o **saldo** (`recebidas − enviadas − despesas + ajustes`, negativo = a empresa deve ao sócio). O saldo bate, centavo a centavo, com o resultado da conta em Saldos por Conta. O CSV sai com BOM, `;`, vírgula decimal, linhas de resumo no fim e proteção contra fórmula de planilha.
- Seed das 4 contas iniciais (Caixinha, Conta Azul, Acredicoop, Sicoob) passou de "atualiza a cada boot" para **"só cria se faltar"** — senão renomear/inativar pelo app era desfeito no deploy seguinte.
- Classificação do agente: as duas rotas novas são `soAdmin` (o Luke nunca cria nem edita conta).
- **Contas protegidas (em linguagem simples):** a **Caixinha** e a **Conta Azul** não podem ser inativadas nem perder a palavra do nome pela tela, escrita igual, sem trocar acento (400 `CONTA_PROTEGIDA`), porque o sistema as encontra pelo nome (a Caixinha recebe todo o dinheiro vivo; a Conta Azul fica ativa para consulta). **Não se cria outra conta de "Dinheiro"** (400 `TIPO_DINHEIRO_NAO_CRIAVEL`) e **só existe uma "Conta do sócio"** (409 `CONTA_SOCIO_JA_EXISTE`, mesmo que a primeira esteja inativa). Nome e observação só aceitam texto (objeto/lista = 400 `NOME_INVALIDO` / `OBS_INVALIDA`).
- Criar/editar conta roda em transação com trava do banco (`pg_advisory_xact_lock`): vários cliques/POSTs ao mesmo tempo com o mesmo nome criam **uma só** conta (os demais levam 409).
- CSV do relatório: 3ª coluna agora se chama "Origem / Destino / Fornecedor" (na transferência enviada mostra o destino).

**O que foi removido:** nada (nenhum campo, rota ou tela; schema inalterado).

**O que ficou igual:** `GET /api/contas-financeiras`, transferir/desfazer da Conciliação, DRE, Fluxo de Caixa, Saldos por Conta e extrato por conta, baixa de Contas a Pagar, lançamentos e distribuição/antecipação de lucros existentes, API da IA.

**Como usar:** Financeiro → Saldos por Conta → **Nova conta** (admin) → tipo **Conta do sócio** (ou use a "Banco Clarkson" que já existe). Na Conciliação, marque a saída como Transferência entre contas e escolha "Banco Clarkson"; no Contas a Pagar, dê baixa escolhendo "Banco Clarkson" quando o sócio pagou a despesa. No extrato da conta do sócio: **Relatório para a contabilidade → Baixar CSV**.

## 07/12/2026 — Cadastrar receita pela Conciliação Bancária (entrada que não é venda)

**Por quê:** dinheiro que entra no banco sem venda no app (ressarcimento, indenização, saldo do sistema antigo) não tinha como ser registrado nem conciliado.

**O que mudou (tudo aditivo)**
- `GET /api/conciliacao-bancaria/opcoes-receita` e `POST /api/conciliacao-bancaria/:id/criar-receita` (espelho de `criar-despesa`): só linha de **entrada** pendente (saída = 400 `LINHA_NAO_E_CREDITO`); cria conta a receber **avulsa já recebida** (sem pedido, venda ou NF) com data, valor e banco da linha e já concilia, numa transação só. Repetição/concorrência = 409. Permissão: a mesma de hoje (`admin` ou `Pode_Acessar_Financeiro_Gerencial`). Para o agente (Luke) **sempre pede autorização** e é executado pelo mesmo loopback do `criar-despesa`.
- Banco: tabela `categorias_receita` (nasce com "Ressarcimentos e Indenizações", que soma no resultado, e "Recebimento de Saldo Anterior (sistema antigo)", só informativa — decisão do dono em 07/12) e colunas `descricao`, `competencia`, `categoria_receita_id` em contas a receber. `origem` nova: `RECEITA_AVULSA`.
- **DRE:** bloco "Outras receitas" (campo `outrasReceitas`), fora de faturada/especial e da receita líquida; **Resultado e margem %** passam a somar as outras receitas marcadas para somar. Dashboard: `dre.outrasReceitas`.
- **Desfazer** da linha de receita avulsa: manter a receita ou estornar (com motivo). **Estornar sempre CANCELA** a receita — também pelo Contas a Receber; ela nunca volta a ficar em aberto e não pode ser reaberta.
- Contas a Receber (rótulo/filtro "Avulsa"), Contabilidade (documento "Receita avulsa — sem nota") e Saldos por Conta identificam a receita.
- Receita avulsa fica fora de inadimplência, régua de cobrança e classificação do cliente.

**O que foi removido:** nada (nenhum campo, rota ou tela).

**O que ficou igual:** `criar-despesa` e o lote de despesas; desfazer de recebimento de venda, grupo, transferência, ignorada e saída; vendas faturadas/especiais, receita líquida, margem de contribuição, metas e comissões; Caixa Diário; API da IA (`/api/ia-consulta/v1`); permissões.

## 06/12/2026 — Luke lê ficha técnica e necessidade de matéria-prima, e PEDE acerto/baixa/inventário de estoque

**Por quê:** o Luke precisa acertar o estoque de matéria-prima depois da produção (saldo dos acabados × ficha técnica) e fazer inventário. Decisão do dono: **"aumentar e baixar sempre por solicitação"** — nada de escrita de estoque liberada direto; um lote de inventário = **um** cartão de solicitação com resumo legível.

**O que foi acrescentado (tudo aditivo; nenhum campo/rota existente foi removido ou renomeado)**
- **Leituras liberadas** (GET em `/api/agente/v1`):
  - `GET /api/agente/v1/ficha-tecnica/:chave` (id ou código do produto; exige `pcp.receitas`, senão 403 claro): ficha vigente (própria ou de referência × fator), 1º nível, lista **explodida** por unidade final (sub-receitas abertas) com estoque, custo e `comprasEm` (`itemPcp`|`produto`|`null` = onde as compras do insumo estão registradas, para saber QUAL registro acertar), `avisos.subSemFicha[]` (sub-receita sem ficha fica fora da explosão) e `avisos.unidade[]` (unidade da ficha ≠ unidade do produto / quantidade por caixa: **só avisa, não converte**). 404 claro se o produto não tem ficha.
  - `GET /api/agente/v1/estoque/necessidade-mp?base=total|disponivel` (exige `pcp.estoque`): por insumo, `necessario` (saldo dos acabados ativos × quantidade na ficha), `estoqueAtual`, `diferenca` (estoque − necessário), `principaisFontes[]`; mais `produtosSemFicha[]`, `subSemFicha[]` e `avisosUnidade[]`.
- **Inventário dos insumos do PCP (novo):** `POST /api/pcp/estoque/inventario` `{ inventarioId, itens:[{itemPcpId, contado}], observacao, recalcularCusto }`. Saldo absoluto, idempotente por `inventarioId`, uma transação curta por item (`timeout 20000 / maxWait 10000`), máx. 500, motivo `INVENTARIO`, autor em `criadoPorId`; recusa item inativo ou da cozinha. Devolve `invalidos:[{id,motivo}]`.
- **Inventário de produtos (`POST /api/estoque/inventario`)** ganhou `recalcularCusto` (opt-in; **padrão `false`: o comportamento de quem usa a tela não muda**) e agora devolve `invalidos:[{id,motivo}]` (antes pulava em silêncio; `pulados` continua) e `custos:[{id,nome,antes,depois,motivo}]` quando recalcular. O recálculo roda **depois e fora** da transação, item a item, com try/catch (falha de custo não desfaz o saldo) e para em 40 s (o resto volta como `nao-recalculado-tempo`).
- **Prévias que não gravam:** `POST /api/estoque/inventario/previa` e `POST /api/pcp/estoque/inventario/previa` → por item `{antes, contado, delta, sentido, custoAtual, custoPrevisto, alertas[]}`, `alertas`, `resumo`, `invalidos`. Classificadas `ver` e **liberadas** (`POST_LEITURA`), sem `Idempotency-Key`.
- **Travas no caminho da escrita:** agente ⇒ `observacao` obrigatória (mín. 3) no inventário (os dois) e na **SAÍDA** do ajuste PCP (400). `POST /api/pcp/estoque/ajuste` com SAÍDA maior que o saldo agora responde **400 com o saldo atual** (antes gravava a quantidade cheia e parava o saldo em 0); vale para humanos também (a tela `/pcp/estoque` mostra a mensagem). O clamp em 0 do `pcpEstoqueService.ajustar` **continua** para os chamadores internos (finalizar OP e estorno de compra dependem dele): o erro só liga com `estrito` na rota manual. O ajuste manual PCP agora roda numa transação (saldo + movimentação juntos).
- **Sempre pede autorização (absoluto):** `POST /api/estoque/ajuste`, `/api/estoque/inventario`, `/api/pcp/estoque/ajuste` e `/api/pcp/estoque/inventario` ganharam `semprePede` — mesmo com a matriz do agente em SIM para Estoque→editar, vão para a fila (202). **Nem exceção por FUNÇÃO do dono libera**: o `PUT /api/agentes/:p/politicas` recusa `LIBERADO` nelas (422, "sempre pede autorização") e, se já houver linha gravada, a resolução a ignora. Vale para toda função com `semprePede` (RH, conciliação etc.), não só estoque.
- **Validação ANTES de entrar na fila:** `services/agentePrevalidacaoService.js`, chamado em `pedirAutorizacao` (`middlewares/authMiddleware.js`). Pedido do agente com forma errada (inventário sem `observacao` mín. 3, `inventarioId` curto/ausente, lista vazia, `contado` inválido/negativo/repetido, ajuste com `SAIDA` sem observação, quantidade inválida, `motivoCodigo` fora da lista) volta **400 `AGENTE_PEDIDO_INVALIDO`** (com `invalidos[]` quando são itens) e **nada é guardado** — o dono não gasta autorização num pedido que a rota recusaria na execução. Só olha o corpo (nada de saldo: ele muda entre pedir e autorizar; o cartão já avisa). Acima de 500 itens a própria fila já recusa (422). Falha do próprio validador nunca bloqueia o pedido.
- **Idempotência do inventário por marcador exato:** as movimentações novas gravam `[inv:<inventarioId>] Inventário …` na observação e o reenvio confere esse marcador (antes, `contains` fazia `inv-2026-12-06` colidir com `inv-2026-12-06-camara`). Inventários antigos de produtos (sem marcador) continuam reconhecidos pelo texto antigo `Inventário <id> —`, exato também.
- **Prévia:** o alerta `SAIDA_MAIOR_QUE_SALDO` foi removido (com `contado >= 0` nunca dispara); ficam `MUITO_ACIMA_DO_SALDO`, `ZERA_O_SALDO` e `SALDO_ATUAL_NEGATIVO`. A prévia de produtos resolve "controla estoque" uma vez por categoria (antes 1 consulta por item).
- Motivo `CONSUMO_PRODUCAO` ("Consumo na produção") em `estoqueService.MOTIVOS_AJUSTE`.
- **Cartão de solicitação legível:** inventário → "Inventário de estoque — N itens, X sobem, Y descem; maiores mudanças: …" (top 3 por nome); ajuste → tipo/produto/quantidade com unidade/motivo. Texto do kit de conexão atualizado.
- Refatoração interna: `custoCompraCalculo.custoDasCompras` (pura) usada por `recalcularCustoAlvo` e pela prévia — a regra do custo continua num lugar só.
- Testes novos: `agenteFichaMp.test.js`, `estoqueInventarioAgente.test.js`; ajustes em `agentePolitica.test.js` e `agenteDescricao.test.js`.

**Removido:** nada. **Mudado:** rótulo do cartão de `POST /api/estoque/inventario` ("Inventário de estoque"); `/api/pcp/estoque/ajuste` recusa SAÍDA > saldo (400). **Sem mudança de schema Prisma e sem variável de ambiente nova.** `/api/ia-consulta/v1` não foi tocada. **Só se prova em produção:** o fluxo completo de autorização (Luke pede → dono autoriza → rota roda como Luke), principalmente inventário grande (500 itens) dentro do limite de 90 s da execução autorizada.

## 02/12/2026 — Luke pode PEDIR exame (ASO) e atestado com arquivo

**Por quê:** `POST /api/rh/funcionarios/:id/exames` e `/atestados` estavam com bloqueio fixo para o agente (403 `AGENTE_BLOQUEADO`, `fixo:true`) porque levam arquivo (multipart) e dado de saúde. O dono decidiu mudar a política dessas duas rotas para **PEDE**: o agente envia o arquivo, o pedido vai para a fila de Autorizações e só vira registro quando um administrador autoriza.

**O que foi acrescentado**
- **Política:** as duas rotas (POST, sem id no fim) saíram do `BLOQUEIO_RH` e viram `PEDE` (`semprePede`, ação `criar` do módulo `rh_funcionarios`; rótulos "Anexar exame (ASO) a um funcionario" e "Anexar atestado a um funcionario"). **Nunca liberáveis direto**: o `PUT /politicas` recusa `LIBERADO` para elas (422) e uma linha antiga LIBERADO é ignorada.
- **Upload na fila:** o agente manda `multipart/form-data` com `arquivo` (obrigatório, PDF/JPG/PNG/WEBP, até 15 MB; o tipo é conferido pelo **conteúdo**, não pelo nome) e campos de texto. Exame: `tipo` (ADMISSIONAL|PERIODICO|DEMISSIONAL|RETORNO|MUDANCA_FUNCAO), `data`, `validade`, `resultado` (APTO|INAPTO), `obs` (≤500). Atestado: `dataInicio` (apelido `data`), `dias` (1–365), `cid` (≤20), `obs` (≤500). **Igual à tela humana:** campo vazio assume o padrão (exame: PERIODICO e data de hoje; atestado: data de hoje e 1 dia) e o valor real que será gravado já aparece no pedido; valor **presente e inválido** devolve 422 com a lista `campos:[{campo,problema}]`. Nada é gravado em caso de erro.
- **Resposta 202** (`AGENTE_PEDE_AUTORIZACAO`) ganha o campo aditivo `anexo {nome, tamanho, mime}`; o mesmo campo aparece em `GET /api/agente/v1/solicitacoes[/:id]`. Para o admin o item da fila traz `anexo {nome, mime, tamanho, sha256Curto, disponivel}` e a descrição ganha a linha "Anexo: PDF · 240 KB". CID, observação e resultado (apto/inapto) **não** entram em nenhuma linha da descrição nem no resumo (nem na descrição específica nem na genérica); o corpo completo continua visível para o administrador nos detalhes técnicos do pedido.
- **Quarentena:** o arquivo vai para `backend/uploads/agente-solicitacoes/<id-da-solicitação>.<ext>` (dentro do volume persistido). **Nunca** é servido por `/uploads` (bloqueado em `index.js` e em `uploadsProtegidos`). Limites: 20 pedidos com arquivo em espera e 300 MB por agente (`429 AGENTE_SOLICITACOES_EXCESSO`); Content-Length acima de 16 MB é recusado antes de ler o corpo; a autenticação, o limite de requisições e a política vêm **antes** de qualquer byte em disco.
- **Ver anexo (API):** `GET /api/agentes/solicitacoes/:id/arquivo` — só admin humano; `Content-Type` do tipo validado, `inline`, `no-store`, `nosniff`, CSP `default-src 'none'; sandbox`; grava `AGENTE_SOLICITACAO_ANEXO_VISTO` (sem conteúdo). Depois da decisão: 410 `ANEXO_INDISPONIVEL`. (A tela/botão "Ver anexo" é o passo do frontend.)
- **Execução ao autorizar:** antes de reivindicar, confere que o arquivo existe e bate no SHA-256 (senão `409 ANEXO_INDISPONIVEL` e o pedido continua PENDENTE). Depois reemite o multipart **por loopback lendo da quarentena**: a rota real roda inteira (ticket de uso único, `checkEditPonto` com as permissões vivas do Luke, multer da rota gravando em `uploads/funcionarios/<id>/`, `addExame`/`addAtestado`). Zero I/O de arquivo dentro de `$transaction`.
- **Retenção:** a cópia da quarentena é apagada ao recusar (na hora), ao autorizar/dar erro (na hora) e pela varredura de 5 min para expirada e recusa em massa; `ERRO_INDETERMINADO` guarda 7 dias (o "Repetir" precisa); arquivo sem linha no banco com mais de 2 h é apagado.
- **Upload interrompido:** se o cliente derruba a conexão no meio do envio, o servidor destrói o arquivo parcial e apaga o `.part` na hora (nenhum arquivo nem descritor fica para trás). Arquivo acima de 16 MB sem `Expect: 100-continue` pode dar "Broken pipe"/`ECONNRESET` no cliente em vez do 422, porque o servidor fecha a conexão de propósito sem ler o corpo — erro de conexão no envio pode ser arquivo grande demais.
- **OpenAPI** (`/api/agente/v1/openapi.json`): as duas rotas aparecem como PEDE com `requestBody` `multipart/form-data` (`arquivo` binário obrigatório + campos), respostas 202/422/429.
- **Schema:** coluna nova `agente_solicitacoes.arquivo_guardado` (JSON, opcional). Migração **aditiva** (`prisma db push` cria sozinho); nenhuma coluna removida. **Sem variável de ambiente nova.**
- `GET /api/admin-exec/agente-solicitacao-arquivo?id=` — diagnóstico só de leitura (existe na quarentena? SHA confere? o arquivo definitivo existe?); `deployMarker` do `/ping` → `agente-anexos-2026-12-02`.
- Testes: `agenteSolicitacoes` (fluxo completo, rota real de RH, humano direto), `agenteRH`, `agenteKit`, `agenteMatriz`, `uploadsProtegidos`, `agentePolitica`, `agenteClassificacao`, `agenteDescricao`.

**Removido:** nada (nenhum campo de resposta, rota ou coluna). **Mudado:** `POST .../exames` e `POST .../atestados` do agente: de bloqueio fixo (403) para PEDE (202 com arquivo, 422 sem). `BLOQUEIO_RH` dividido em regras menores; `lerPedido` continua recusando multipart em qualquer outra função. **Mantido:** continuam bloqueados fixos `DELETE` de exame/atestado (e qualquer método com id), documentos (POST/DELETE), foto, senha, gerar-link e `GET .../curriculos/:id/whatsapp`; o usuário humano continua lançando direto pela tela (a rota do RH não mudou); `/api/ia-consulta/v1` não foi tocada.

## 28/11/2026 — Receita e Kit Festa na rota de estoque do Luke

**Por quê:** a Josi precisa ver quais produtos acabados ainda não têm ficha técnica, e os itens HF são Kit Festa (o Clarkson pediu para não enviá-los nessa lista).

**O que foi acrescentado**
- Campo `temReceita`: o produto tem ficha própria vigente. A regra é a mesma de `indicadoresCustoService`: existe um `ItemPcp` **ativo** ligado ao produto (`produtoId`) com `Receita` `status = ativa` e vigência cobrindo a data de hoje (`dataInicioVigencia ≤ agora` e `dataFimVigencia` nula ou ≥ agora). Não conta ficha só de referência (`produtoCustoReferenciaId`).
- Campo `kitFesta`: o produto é Kit Festa se está na tabela `kitfesta_produtos` **ou** se o nome ou o código contém o token `HF` (na prática o sufixo `-HF`, ex.: `COXINHA FRANGO C/25-HF`). Códigos como `H22MI1` não entram: `H22` não é o token `HF`.
- Filtros: `?semReceita=true`, o inverso `?comReceita=true`, e `?excluirKitFesta=true`.

**Removido:** nada. **Mudado:** `agenteEstoqueService.js` e os testes de estoque. **Mantido:** a rota, a autenticação, a ordem, os filtros anteriores. Sem migração e sem variável de ambiente nova. Continua só leitura.

## 28/11/2026 — Produto acabado e demanda pendente na rota de estoque do Luke

**Por quê:** a Josi avalia o que produzir pelos produtos acabados e pela demanda dos pedidos, não pelo estoque mínimo.

**O que foi acrescentado**
- Filtro `?somenteAcabados=true`: só produtos com categoria de estoque "Produto Acabado" (o mesmo rótulo da tela Posição). Não usa o item de PCP (`ItemPcp.tipo = PA`).
- Campos em cada item: `demandaPendente` (igual a `estoqueReservado`: soma das quantidades em pedidos com status ABERTO, ENVIAR, SINCRONIZANDO ou ERRO) e `faltaProduzir` (`max(0, demandaPendente − estoqueTotal)`).

**Removido:** nada. **Mudado:** `agenteEstoqueService.js` (filtro e dois campos) e os testes de estoque. **Mantido:** a rota, a autenticação, a ordem (menor saldo primeiro) e os demais filtros. Sem migração e sem variável de ambiente nova.

## 28/11/2026 — Estoque só leitura para o Luke (`GET /api/agente/v1/estoque`)

**Por quê:** a Josiane perguntou ao Luke, no chat interno, qual produto estava com o estoque mais baixo e ele não conseguiu responder pelo caminho próprio do agente (`/api/agente/v1` só tinha rotas de conta/solicitação/chat).

**O que foi acrescentado**
- `GET /api/agente/v1/estoque` — lista produtos com `saldo` (estoque disponível = total − reservado), `estoqueTotal`, `estoqueReservado`, `estoqueMinimo`, `unidade`, `categoria`, `abaixoMinimo` e `ativo`. Ordem padrão: menor saldo primeiro.
  - Filtros: `?busca=` (nome ou código), `?abaixoMinimo=true`, `?limite=` (padrão 50, máximo 500), `?categoria=`, `?incluirInativos=true` (por padrão só ativos).
  - Resposta: `{ total, retornados, ordenacao, itens: [...] }`. `total` ignora o limite.
- `GET /api/agente/v1/estoque/:chave` — um produto, pelo id ou pelo código (404 se não existir ou se a permissão de estoque do agente não alcançar a categoria).
- `services/agenteEstoqueService.js` — só `prisma.produto.findMany`; nenhuma escrita. Mesma visibilidade da tela Posição (permissão de estoque por categoria).
- Rótulos em `config/agenteRotulos.js` para a tela Permissões da API.
- Testes: `tests/agenteEstoque.test.js` (rota, filtros, permissões, escrita barrada, 401) e ajuste da matriz em `tests/agentePolitica.test.js` (a rota nova entra no catálogo como leitura LIBERADA).

**Política:** todo `GET` de `/api/agente/v1` já é LIBERADO para o agente (regra "sempre liberado"), então a rota nova não pede autorização e nenhuma exceção do dono foi alterada. Escrita (`POST/PUT/DELETE/PATCH`) em `/estoque` segue barrada.

**Removido:** nada. **Mudado:** só o teste da matriz (inclui a rota nova) e os rótulos. **Mantido:** todas as rotas e a autenticação do agente, a política padrão, as rotas `/api/estoque/*` e a tela Posição, sem migração de banco e sem variável de ambiente nova.
