# PLANO — Correção de referências de compras, conversões e categorias (06/12/2026)

Porte: **GRANDE** (estoque + custo em produção; 26 notas fiscais; ~100 produtos). Equipe completa: dev-backend (único dev necessário) → qa-testador + revisor-codigo → gerente-entrega.
Autor: arquiteto (somente leitura). Evidência: leitura do código + o dump de produção de **06/12 19:56** (`Backup Sistema Hardt/Banco 15min/banco-2026-12-06-1956.dump`) restaurado num banco de rascunho local (`hardt_plano_arq`, fora do projeto). Todos os números abaixo vêm desse dump, não do banco ao vivo — o dry-run em produção tem que reconfirmá-los.

---

## 1. Entendimento do pedido

O dono quer que o custo das fichas (receitas) passe a refletir o que a empresa compra de verdade. Hoje a mesma mercadoria está lançada em cadastros diferentes (farinha Maletti num produto, farinha Realta/Faritalia em outro, etc.), então o custo do insumo que a receita usa (`FARINHA TRIGO TIPO 1`, `FARINHA PARA EMPANAR KG`, `LEITE PO INTEG INST KG`, `LINGUICA CALABRESA KG`) não enxerga essas compras. Decisões fechadas (lista em `sugestao-categorias-compras-2026-12.csv`): trocar a referência das compras, corrigir a conversão da gordura (balde = 14,5 kg), aposentar o cadastro paralelo MP-022 e recategorizar produtos.

Interpretação adotada (e por quê): **"trocar referência" = mover a compra, o estoque e o vínculo de fornecedor para o destino, por um caminho que deixa tudo rastreável e reversível** — não só mudar um campo da compra. Motivo: cada compra nasce de uma nota que tem um ledger de estoque (`NotaEntradaEstoqueMov`); mexer só no `CompraItem` deixaria ledger, estoque e vínculo contando histórias diferentes, e o próximo "Cancelar entrada" ou "Corrigir entrada" tiraria estoque do lugar errado.

### Correções ao enunciado (importantes — mudam o plano)

1. **O "insumo" que a receita usa é um PAR: `ItemPcp` + `Produto` vinculado.** Os 4 destinos têm `itens_pcp.produto_id` preenchido (Tipo 1 → produto `e20d46fd…`, Empanar → `33491c26…`, Leite pó → `d863c6f6…`, Calabresa → `a020aafc…`). O custo da ficha lê **`Produto.custoManual` primeiro**; só cai em `ItemPcp.custoUnitario` se o produto não tiver custo (`pcpReceitaService.js:535-543` e `:642-650`; `indicadoresCustoService.js:157-163`). Portanto o alvo correto das compras é o **Produto vinculado** (`PROD:<id>` na correção de nota), igual às compras Clarissima/Realta que já estão lá. Mover compra para o `ItemPcp` deixaria o custo da ficha parado. Isso explica o "cadastro 7,35" do Empanar: é o `ItemPcp.custoUnitario`; o custo que vale hoje é o do produto (8,14).
2. **O estoque desses insumos é fantasma e isso governa o custo.** Não existe NENHUMA ordem de produção no banco (`ordens_producao` vazia), então nada baixa estoque de matéria-prima; o saldo é "soma de entradas + saldo inicial importado do CA". Ex.: Tipo 1 está com **26.690 kg**. E a regra de custo (ver §4) usa o saldo: com saldo enorme ela cobre TODO o histórico de compras e vira uma média longa, não o preço recente.
3. **Só 137 das 253 linhas do CSV mudam de categoria** (o resto já está na categoria sugerida): 99 produtos + 38 itens PCP órfãos (sem Produto). Contagem exata em §3.9.
4. **O aviso "categoria controla baixa de estoque" não vale hoje.** As 9 categorias de estoque estão com `controla_estoque = true` e `vendavel = true` no banco. Trocar a categoria **não liga nem desliga estoque** (§3.9 lista os efeitos reais).
5. A nota da gordura **de 29/07 (NF 705664) já foi corrigida** (fator 14,5). Faltam 5 notas. A nota 733424 (Realta, 30/11) **já foi movida hoje** de MP-022 para Tipo 1 pelo fluxo oficial — prova de que o caminho PCP→Produto funciona em produção.

---

## 2. Mapa do código atual

| O que | Onde |
|---|---|
| Custo = média das compras válidas mais recentes que **cobrem o `estoqueAtual`** (a que cruza entra inteira); saldo ≤ 0 → preço da compra mais recente; sem compra válida → custo **intocado**. Grava `Produto.custoManual` (2 casas) ou `ItemPcp.custoUnitario` (4 casas) | `backend/services/custoCompraCalculo.js:59-168` (`recalcularCustoAlvo`, aceita `{apenasCalcular:true}` = simulação sem escrita) |
| Estorno/lançamento de compra de despesa manual (estorna tudo e relança; lock `FOR UPDATE`) | `backend/services/compraEstoqueService.js:817` (`sincronizarComprasConta`), rota `PUT /api/contas-pagar/:id/itens` (`routes/contasPagar.js:1219`) — **só despesa manual**, recusa nota |
| **Corrigir entrada de nota já lançada** (produto e/ou fator) sem tocar no financeiro: estorna o ledger inteiro e reaplica na mesma transação; recalcula custo dos alvos dos dois lados | `routes/notasEntrada.js:2732` (`POST /notas-entrada/:id/corrigir-entrada-estoque`, permissão `Pode_Corrigir_Entrada_Estoque`), `services/notaEstoqueService.js:679` (`corrigirEstoqueNota`), `:344` (`estornarEstoqueNota`), `:118` (`aplicarEstoqueNota`) |
| Memória de-para fornecedor+código → produto + fator (é o que decide para onde vai a PRÓXIMA nota) | `routes/notasEntrada.js:1751` (upsert em `processarItensConferencia`), tabela `fornecedor_produto_vinculos` |
| Estoque PCP (trava em zero: `Math.max(0,…)`) | `services/pcpEstoqueService.js:60` |
| Snapshot de custo no item do pedido (imutável; só regrava via backfill "reestimar" nos itens ESTIMADOS ou ao reverter/cancelar o pedido) | `services/custoSnapshotService.js:35, 68, 126`; passo `reestimar-snapshots` em `services/indicadoresAjustesService.js:~290` |
| Padrão já usado para ajuste de dado em produção com `dry=1` por padrão, idempotente, antes/depois | `services/indicadoresAjustesService.js` + rota `POST /api/admin-exec/indicadores-ajustes-dados` (`routes/adminExec.js:13043`) |
| "Enviar para Produtos" (promove ItemPcp órfão a Produto numa categoria; migra vínculos/compras/ledger; **inativa o ItemPcp e NÃO transfere estoque** quando a categoria não é de produção) | `services/pcpItemService.js` (`promoverProduto`), rota `POST /api/pcp/itens/:id/promover-produto` (`routes/pcpItemRoutes.js:153`) |
| Inativar ItemPcp (excluir é barrado se tem compra/movimento) | `PATCH /api/pcp/itens/:id/ativo`; `pcpItemService.excluir` |
| Editar `categoria`/`unidade`/`ativo` do Produto (um a um) | `PUT /api/produtos/:id`, `controllers/produtoController.js:317-566` (categoria passa por `canonizarNome`; só atualiza, sem efeito colateral em estoque) |
| Inventário (contagem física → saldo + recálculo de custo) com prévia | `POST /api/estoque/inventario/previa`, `POST /api/estoque/inventario` (`recalcularCusto:true`), `routes/estoqueRoutes.js:391, 462` |
| Backup sob demanda e diagnóstico do razão de estoque | `admin-exec/backup-executar?tipo=banco`; `admin-exec/estoque-reconciliacao?desde=`; `admin-exec/diag-estoque-produto` |

### O que cada item da decisão tem de fluxo pronto

| Item | Cobertura |
|---|---|
| 1. Trocar referência (Faritalia/Realta, Maletti ×2, Urucum ×2, Leite Composto, Calabresa Perdigão) | **Coberto pela rota oficial `corrigir-entrada-estoque`**, uma nota por vez (26 notas). Ela já move estoque (origem sai por `ESTORNO_COMPRA`, destino entra por `COMPRA`), refaz o `CompraItem` com `dataCompra = emissão`, grava ledger novo e recalcula custo dos dois lados. **Falta**: (a) um "motorista" para as 26 notas (a rota exige JWT de usuário com permissão e corpo montado à mão; o `x-admin-secret` não dá `req.user`); (b) atualizar `fornecedor_produto_vinculos` com o fator novo; (c) pré-checagens de estoque (clamp em zero do PCP, saldo negativo na origem). |
| 2. Gordura (fator 14,5) | **Coberto** pela mesma rota (5 notas). **Falta**: o `Produto.unidade` está `bld` — precisa virar `KG` ANTES (senão o `CompraItem.unidade` fica "bld" com quantidade em kg, como já ficou na nota de 29/07); e o vínculo `0014948` (fator 1 gravado hoje) → 14,5. Existe o precedente de fator 14,5 na MARGARINA nas mesmas notas. |
| 3. Aposentar MP-022 + estoque fantasma | **Sai de graça do item 1**: o ledger ativo de MP-022 soma exatamente **3.565 kg** (50+500+1500+1500+15); mover as 5 notas devolve 3.565 e deixa o saldo em **0,000**, com `ESTORNO_COMPRA` rastreável. Depois, `PATCH /pcp/itens/:id/ativo` (inativar). Não há receita nem ordem usando MP-022. **Falta**: re-apontar o vínculo `001070` (Espaço Gastronômico, fator 1). |
| 3b. Unidade do ItemPcp Calabresa (CX→KG) | **NÃO há fluxo**: `pcpItemService.atualizar` não deixa editar `unidade` de item vinculado a produto. É só rótulo (nenhuma lógica compara `unidade`; a ficha mostra `produto.unidade`), mas precisa de UPDATE direto, com antes/depois, no mesmo padrão do passo `milheiro` do `indicadoresAjustesService`. Mesmo defeito cosmético em Tipo 1 (`pct`) e Leite pó (`PT`) — **não estavam no pedido; perguntar ao dono (D4)**. |
| 3c. Espelhar o custo no `ItemPcp.custoUnitario` dos 4 destinos | **NÃO há fluxo** (a correção só grava `Produto.custoManual` quando o alvo é Produto). É o número que a tela Estoque PCP mostra (7,35/3,12/17,11/20,09 hoje). 4 UPDATEs idempotentes no mesmo passo. Recomendado (D4). |
| 4a. Recategorizar 98 **Produtos** | `PUT /produtos/:id` cobre um a um (sem lote). **Falta** um passo em lote com lista congelada, guarda de categoria atual e log antes/depois. |
| 4b. Recategorizar 37 itens PCP **órfãos** | **Coberto por `promover-produto`** com `categoria: "Material de Uso e Consumo"` (ItemPcp não tem campo categoria). Efeito colateral real: cria 37 Produtos novos, inativa o ItemPcp e **não leva o saldo** (soma 192 un fantasma no PCP). Pedir confirmação (D3). |
| Transferir estoque fantasma da origem (resíduos Maletti etc.) | Coberto por inventário (`/estoque/inventario`, saldo→0 com observação). **Decisão do dono** (D2). |

---

## 3. Plano de execução (ordem, dono de cada passo, o que conferir antes/depois)

**Quem faz:** tudo é `dev-backend`. Não há tela nova nem mudança de tela, então **não há frontend**, **não há novidade/Clippy/manual** (avisar o dono: "nada precisou"). QA clica nas telas que já existem (§5).

### 3.0 Decisões do dono ANTES de codar (bloqueantes — perguntar de uma vez)

- **D1 — Estoque dos destinos.** A rota oficial move o estoque junto com a compra: Tipo 1 sobe de 26.690 para ~34.630 kg (+4.375 Maletti +3.565 Faritalia/Realta), Empanar +2.100 kg, Leite pó +125 kg, Calabresa +9 kg. É o saldo fantasma crescendo, mas é o que mantém ledger e movimentos coerentes. **Recomendado: aceitar e fazer contagem física dos 5 itens depois (D2/Fase 5).** O número do custo depende disso (ver §4 e §6-R1).
- **D2 — Resíduos das origens e contagem.** Depois das trocas sobram saldos fantasma nas origens: Maletti Especial 750 SC, Panificação 250 SC, Urucum Fina 225 kg, Média 30 kg, Leite Composto 100 SC, Gordura 207 (unidade desconhecida). Opções: zerar por inventário e **inativar** o produto de origem (recomendado — o sistema barra vincular produto inativo em nota nova, evitando recaída) ou deixar. Também: o dono conta o físico dos 4 insumos + gordura e lança inventário.
- **D3 — Órfãos.** "Enviar para Produtos" cria 37 produtos novos em Uso e Consumo e inativa os itens PCP; o saldo do PCP não vai junto. Aceita? (2 dos 38 órfãos já estão inativos — conferir no dry-run.)
- **D4 — Escopo extra pequeno.** Espelhar custo no `ItemPcp.custoUnitario` dos 4 destinos e trocar a unidade de rótulo do ItemPcp para KG em Tipo 1 (`pct`), Leite (`PT`) além do Calabresa (`CX`) que foi pedido. Só rótulo/espelho, nenhum número de ficha muda por isso.
- **D5 — Meses fechados.** O custo corrigido vale daqui para frente. `produto_custo_historico` (margem mensal) só reescreve o mês corrente (`capturarMes`, diário); set–nov ficam como estão. Os gráficos de evolução de custo (leem `CompraItem` ao vivo) vão mudar no passado — isso é intencional. Se o dono quiser refazer margem de meses fechados, é outra decisão (passo `reestimar-snapshots`, **fora deste plano**).

### 3.1 Fase 0 — Preparação e ensaio (nada toca produção)

1. Criar `backend/services/correcaoReferenciasComprasService.js` com:
   - **Mapa fechado** de grupos (ids resolvidos por código, com abort se não achar exatamente 1): `GORDURA`, `CALABRESA`, `LEITE`, `EMPANAR`, `TIPO1` (Maletti ESP/PAN + MP-022). Cada entrada: `produtoOrigem|itemPcpOrigem` → `produtoDestino`, `fator`, e o vínculo (cnpj+código fornecedor) a re-apontar. Fatores validados nos dados: Maletti SC→kg **25** (precedente: vínculo 61987 já está 25 → Tipo 1); Leite Composto SC→kg **25**; Urucum 1; Calabresa 1; Faritalia 1; Realta 5 (já está); Gordura **14,5**.
   - **Por nota** (uma transação, `{ timeout: 20000, maxWait: 10000 }`, com `SELECT … FOR UPDATE` na linha de `notas_entrada` para não colidir com alguém corrigindo a mesma nota): ler `entradaAplicada(nota)`; montar `itensResolvidos` com **TODOS os itens do ledger** (os que não mudam entram com o mesmo vínculo e fator = `quantidade_ledger ÷ quantidade_item` — o serviço estorna o ledger inteiro, então item omitido some do estoque); trocar só o vínculo/fator dos itens do mapa; chamar `notaEstoqueService.corrigirEstoqueNota(tx, nota, itens, { comCusto, criadoPorId, contaPagarId })` com `comCusto` calculado como a rota faz (`CONFERIDA` ou qualquer ledger com custo). Fora da transação: upsert do vínculo de fornecedor, recálculo de custo dos alvos (`compraEstoqueService.recalcularCustoPelasCompras`) e `AuditLog` em try/catch próprio. **Nada de API externa, nada em `contas_pagar`/parcelas/pagamentos.**
   - **Pré-checagens (viram abortos no dry-run):** (a) saldo do ItemPcp de origem ≥ soma a retirar (senão o clamp em zero esconde a diferença); (b) saldo do Produto de origem − soma ≥ 0 (senão fica negativo); (c) nota não tem ledger vazio/legado; (d) nenhuma outra linha ativa do destino fora do esperado.
   - **Idempotência:** nota cujo ledger já aponta ao destino com a quantidade esperada é pulada (`jaFeito`). Rodar duas vezes não duplica nada.
   - **Arquivo de desfazer:** antes de gravar cada nota, salvar em `path.join(__dirname, '../uploads/correcao-referencias/notas/<runId>_<nota>_<id>.json')` (volume persistente; regra de upload) o retrato `antes` (ledger, compras, vínculos, saldos, custos). Modo `reverter` aplica o mapa inverso — a correção é simétrica.
   - Passos auxiliares no mesmo serviço, cada um com `dry` e antes/depois: `unidade-gordura` (Produto `bld`→`KG`), `vinculos`, `unidade-itempcp` (3b), `espelho-custo` (3c), `recategorizar` (3.9). `dry=1` é o padrão em todos.
2. Rota `POST /api/admin-exec/correcao-referencias-compras?dry=1&grupo=...&nota=...` (e `GET …/baseline`) em `routes/adminExec.js`, ao lado de `indicadores-ajustes-dados`, com a mesma validação de parâmetros. Processa uma nota ou um grupo por chamada (resposta curta, sem job assíncrono).
3. **Baseline** (`GET …/baseline`, salvo em arquivo): para os 5 destinos + origens + gordura: `estoque_total/atual`, `custo_manual`, `ItemPcp.custo_unitario`; nº e Σ valor das compras ativas por alvo; para as 18+24+8+3 receitas ativas: `custoPorUnidade` (via `pcpReceitaService.calcularCusto`); **checksum dos snapshots** (`md5` de id+custo_unitario_snapshot+estimado+em de `pedido_itens` com snapshot) e contagem real/estimado; checksum de `contas_pagar`+`parcelas_pagar`+`pagamentos`.
4. **Ensaio local** contra uma cópia restaurada do dump (o `hardt_plano_arq` desta análise serve; usar `backend/scripts/exigir-banco-local.js`). Entregar a evidência: baseline → execução completa → baseline de novo → diff. Teste offline do cálculo de prévia (função pura) em `backend/tests/`.
5. Revisão (`revisor-codigo`) e QA no banco local **antes** de qualquer passo em produção.

### 3.2 Fase 1 — Deploy do serviço + rota (só código, nenhum dado muda)

Publicar; conferir que a rota responde (não 404) em dry-run. **Ponto de restauração:** chamar `admin-exec/backup-executar?tipo=banco`, anotar o nome do arquivo gerado (e o horário) no relatório da execução. Backup automático já existe a cada 15 min (`banco-AAAA-MM-DD-HHMM.dump`, pg_restore **17** em `/opt/homebrew/opt/postgresql@17/bin/pg_restore`).

### 3.3 Fase 2 — Dry-run completo em produção

Rodar `dry=1` em todos os grupos. O relatório tem que mostrar, por nota: itens que mudam, saldo origem/destino antes→depois, custo previsto do alvo (via `recalcularCustoAlvo(..., {apenasCalcular:true})` simulando o estado final), abortos. **O dono aprova os números (e responde D1–D5) antes de seguir.**

### 3.4 Fase 3 — Execução por grupo, do menor risco para o maior

Parar entre grupos e rodar o checklist de §6. Executar fora do horário de pico; não publicar deploy no meio. Total: **26 notas** (Gordura 6, Maletti 5, Urucum 8, Leite 2, Calabresa 1, MP-022 4 + a 729600). **A NF 729600 tem gordura E farinha Realta:** o motorista aplica o mapa **por nota** (todos os mapeamentos que valem para a nota, de uma vez, numa única correção), não por grupo — senão a nota seria reprocessada duas vezes. Idem NF 733424 (gordura pendente; a Realta dela já está no destino certo).

1. **Calabresa** — NF 252383 (1 item: 9 kg). Destino `LINGUICA CALABRESA KG`. + vínculo `8653`→destino fator 1 + `ItemPcp.unidade` CX→KG. Valida o mecanismo com o menor volume. Custo esperado 17,17 → ~17,23. 3 fichas (+SUBs que as usam; 8 produtos finais).
2. **Gordura** — primeiro `Produto.unidade` `bld`→`KG`; depois as 5 notas (708001, 710576, 723520, 729600, 733424) com fator 14,5, **e reprocessar a 705664** (hoje com unidade "bld" gravada na compra); vínculo `0014948` → 14,5. Nenhuma receita usa gordura (a gordura em si não move ficha), **mas** a NF 729600 leva também a farinha Realta ao Tipo 1 neste passo: as fichas do Tipo 1 mudam aqui (ver critério 5). Custo esperado ≈ R$ 11,04/kg com o saldo atual (→ ~11,37 com contagem real). Saldo: 280 → ~482,5 (os 207 do saldo inicial têm unidade desconhecida → D2).
3. **Leite Composto** — NF 895308 e 912370 (SC×25). Destino `LEITE PO INTEG INST KG`. Hoje esse produto **não tem nenhuma compra** e o `Produto.custoManual` é nulo (a ficha usa o 17,11 do ItemPcp, vindo do CA): passa a 18,34 (+7,2%). 8 fichas.
4. **Empanar** — 8 notas Multsoy (13450, 14100, 14368, 15048, 15536, 15648, 16125, 16682). Destino `FARINHA PARA EMPANAR KG`; vínculos `1604`/`1605` (hoje apontam para os produtos Urucum 1X10) → destino fator 1. Custo previsto 8,14 → ~9,56 (**+17%**; entram 2.100 kg a R$ 9,90 junto das compras de R$ 6,00 do mercado). 24 fichas (41 produtos finais) — **maior mudança de custo percentual do plano**; o dono precisa ter visto no dry-run.
5. **Tipo 1** — Maletti (NF 245206, 247128, 249779, 251866, 252938: ×25 kg) + Faritalia/Realta de MP-022 (NF 52728, 724626, 726402, 729600, 730245; fator já correto) → `FARINHA TRIGO TIPO 1`; vínculos Maletti `9330` e `2085` → fator 25; `001070` → destino. Custo 3,08 → ~3,10 com o saldo inflado (§4: com saldo real baixo vira ~3,5–3,7). 18 fichas, **63 produtos finais**, ~17,7 mil itens de pedido. Por último por ser o de maior alcance.
   - Após as 5 notas de MP-022: confirmar `itens_pcp.estoque_atual = 0,000` e **só então** inativar MP-022 (`PATCH /pcp/itens/:id/ativo`).

### 3.4.1 Runbook de execução (regras do serviço, fechadas na revisão de 06/12)

A rota (`POST /api/admin-exec/correcao-referencias-compras`, header `x-admin-secret`) só grava **um passo por vez**; `passo=todos` com `dry=0` devolve 400.

1. **Antes de cada gravação, rode o `dry=1` do mesmo passo/grupo** e confira o relatório (abortos vazios, custos previstos, `foraDoPlano` dos vínculos).
2. **Ordem das notas (um grupo por chamada):** `passo=notas&grupo=calabresa` → `gordura` → `leite` → `empanar` → `tipo1`. (O rótulo `bld`→`KG` da gordura é aplicado automaticamente dentro do grupo gordura; `nota=<número|id>` exige o grupo correspondente e, se o número se repete entre fornecedores, a rota pede o id.)
3. Depois, um passo por chamada: `vinculos` → `unidade-itempcp` → `espelho-custo` → `zerar-residuos` → `inativar-origens` → `recategorizar` (cada um com seu `dry=1` antes).
4. **Se uma chamada der 504/timeout ou cair:** NÃO repita o `dry=0` às cegas. Rode o `dry=1` do mesmo passo/grupo: o resultado correto é "nada a fazer" (o passo terminou) ou a lista exata do que falta. Só então decida.
5. **Reverter é tudo-ou-nada:** `reverter=1&passo=todos&grupo=todos` (`dry=1` primeiro). Reverter por grupo/passo é recusado (400): a NF 729600 e a 733424 são compartilhadas por mais de um grupo e o custo defasado voltaria. A reversão devolve a unidade da gordura (`bld`) antes de recriar as compras, restaura o custo original de cada alvo e deixa o `zerar-residuos` poder rodar de novo numa reaplicação.
6. Trava de unidade: se um item da nota já vem em KG/G e o mapa pede fator > 1, a nota inteira aborta (nada é gravado) — conferir a nota antes de insistir.

### 3.5 Fase 4 — Contagem física e inventário (decisão D1/D2)

O dono conta os 4 insumos + gordura; `POST /estoque/inventario/previa` mostra o custo que ficaria; `POST /estoque/inventario` com `recalcularCusto:true` grava saldo e custo. Mesmo inventário zera os resíduos das origens (observação "Aposentado: referência trocada para <destino>") e depois inativa os produtos de origem (`PATCH /produtos/:id/status`). **É aqui que o custo vira "preço recente" de verdade.**

### 3.6 Fase 5 — Espelho e rótulos (D4, se aprovado)

`espelho-custo` (4 UPDATEs em `itens_pcp.custo_unitario` = `Produto.custoManual` do par) e `unidade-itempcp`. Idempotente, com antes/depois.

### 3.7 Fase 6 — Recategorização (independente das fases 3–5; fazer por último)

- **98 produtos:** passo `recategorizar` com lista congelada gerada do CSV (o CSV não vai para o container — embutir os pares `nome + categoria_atual → categoria_sugerida` em `backend/data/` ou constante). Regras do passo: resolver por **nome exato**; se o nome casar com ≠ 1 produto (`OLEO DIESEL B S10 VPOWER` e `GASOLINA COMUM` têm 2 cada, mas já estão corretos e ficam fora) → pular e relatar; só grava se `categoria` atual == `categoria_atual` do CSV (guarda contra alguém ter mudado no meio); `canonizarNome`; `categoriaEstoqueService.invalidarCacheFlags()` no fim; **não toca em estoque nem custo**; uma linha de `AuditLog` com a lista. **Excluir `CALABRESA PERDIGAO INTEIRA kg`** (o CSV manda ir a Matéria-Prima, mas o produto fica sem compras e vai ser inativado — mudar categoria dele é inútil).
- **37 órfãos:** chamar `pcpItemService.promoverProduto(id, { categoria: 'Material de Uso e Consumo' }, usuarioId, tx)` dentro de `$transaction` com timeout, um por vez (como a rota faz), com usuário real (id de vendedor admin) — só após D3.

### 3.8 Fase 7 — Verificação final e entrega

Rodar o dry-run de novo (tem que dizer "nada a fazer" em tudo), refazer o baseline, `admin-exec/estoque-reconciliacao` (0 inconsistências), conferir snapshots (§5). `gerente-entrega` escreve a nota de entrega com: dump usado como ponto de restauração, arquivos "antes" gravados, resultado de cada grupo.

### 3.9 Contagens esperadas da recategorização (dump 06/12)

Produtos ativos hoje: Uso e Consumo 381, Outras 124, Matéria-Prima 118, Produto Acabado 68, Categoria padrão 19, Imobilizado 4. Mudanças em **Produto**: Outras→Uso e Consumo 74; Matéria-Prima→Uso e Consumo 19; Outras→Imobilizado 3; Uso e Consumo→Imobilizado 1; Categoria padrão→Uso e Consumo 1 (+ Calabresa Outras→Matéria-Prima, **não aplicar**). Depois: **Uso e Consumo 474, Outras 47, Matéria-Prima 99, Imobilizado 8** (bate com as 8 linhas "equipamento" do CSV), Categoria padrão 18, Produto Acabado 68 (as 2 linhas `2-FR-` do CSV já estão certas). Itens PCP: 37 órfãos viram Produtos novos (Uso e Consumo 474 + 37 = 511).

---

## 4. Como o custo é recalculado (resposta direta)

- **Não existe replay por retrato.** Desde 08/2026 `recalcularCustoAlvo` é a única regra: pega as compras com `estornado=false` do alvo, ordena por `dataCompra` desc (desempate `criadoEm`, `id`), soma quantidades até **cobrir o `estoqueAtual`** e tira a média ponderada; grava no alvo. Os campos `estoqueAnterior/custoAnterior/custoPosterior` do `CompraItem` são só retrato de auditoria, não entram na conta.
- **Trocar a referência de compra antiga recalcula? Só se alguém chamar o recalculo.** `UPDATE compras_itens SET produto_id=…` não recalcula nada (o passo `agua` do `indicadoresAjustesService` chama `recalcularCustoAlvo` na mão por isso). A rota `corrigir-entrada-estoque` recalcula sozinha (dentro da transação, por item aplicado, e depois do commit nos alvos dos dois lados). Origem que fica **sem** compras responde `sem-compras` e **mantém o custo antigo** (inofensivo, o produto vai ser inativado).
- **O custo previsto depende do saldo do destino** (simulação sobre o dump):

| Destino | Custo hoje | Previsto (estoque acompanha a compra) | Previsto (saldo = 500 kg contado) |
|---|---|---|---|
| Tipo 1 (Produto) | 3,08 (regra: 3,0771) | 3,10 | 3,74 |
| Empanar | 8,14 | 9,56 | 9,48 |
| Leite pó | nulo (ficha usa 17,11 do ItemPcp) | 18,34 | 18,34 |
| Calabresa | 17,17 | 17,23 | — |
| Gordura | 41,67 (mistura "bld"/"kg") | ≈ 11,04 | ≈ 11,37 |

  Ou seja: o dry-run mostra o custo "com saldo fantasma"; o custo que o dono espera ver ("preço recente") só aparece depois da contagem (Fase 4). Isso precisa estar claro na nota de entrega.
- **Custo da ficha é ao vivo** (soma `Produto.custoManual × quantidade`); mudou o insumo, mudou a ficha na hora. Não há tabela a recalcular.

---

## 5. Riscos e efeitos colaterais (com o que foi grepado)

**R1 — Custo "bom" depende de saldo "bom"** (§4). Mitigação: D1/D2 + Fase 4; QA compara o custo pós-run com a prévia do dry-run, e depois da contagem com a prévia do inventário.
**R2 — Snapshots de pedidos antigos NÃO podem mudar.** Quem pode mexer neles: (a) `reestimar-snapshots` / `backfillRetroativo(reestimar)` — regrava os itens **estimados** (13.398 de 17.755 itens ligados a Tipo 1; 8.019 de 10.692 de Empanar; 7.953 de 10.458 de Leite; 885 de 1.103 de Calabresa) → **proibido neste plano; nenhum passo novo pode chamá-lo e o `executar()` do `indicadoresAjustesService` roda esse passo por padrão se `passos` vier vazio — a rota nova não deve reutilizar essa chamada**; (b) `limparSnapshotPedido` ao cancelar/reverter pedido (já existe: o próximo faturamento regrava com o custo vigente, comportamento normal); (c) pedidos novos e `completarSnapshotsPendentes` (7 dias) usarão o custo novo — esperado. Os 3.694/2.295/191/2.143 snapshots **reais** nunca são sobrescritos. `ordens_producao`: vazia. `produto_custo_historico`: só o mês corrente muda. Critério: checksum de snapshots idêntico antes/depois (para os pedidos que já existiam antes da execução).
**R3 — Reprocessar a nota inteira mexe nos outros itens dela.** `estornarEstoqueNota` estorna **todo** o ledger da nota; ao reaplicar, os itens que não mudam ganham `CompraItem` novo (id novo, `criadoEm` novo, retrato novo) e um par `ESTORNO_COMPRA`/`COMPRA` no extrato. Saldo e custo líquidos iguais (custo é função de saldo + compras + `dataCompra`, que é preservada). Verificado: **nenhuma tabela tem FK para `compras_itens`**. Maiores: NF 729600 (6 itens), 723520 (5), 252383 (5) — o dry-run deve listar os itens "inalterados". Se o script omitir um item do ledger, o estoque dele some — daí a regra de montar o corpo com TODOS os itens.
**R4 — Saldo da origem negativo / clamp em zero do PCP.** Verificado no dump: sem negativos (residuais: Maletti Esp 750, Pan 250, Urucum Fina 225, Média 30, Leite Composto 100, Calabresa 0; MP-022 fecha em 0,000 exato). Mesmo assim vira pré-checagem com aborto.
**R5 — Próxima nota repete o erro** se o vínculo de fornecedor não for re-apontado (8 vínculos: Maletti 9330 e 2085 → Tipo 1 fator 25; 001070 → Tipo 1 fator 1; Urucum 1604/1605 → Empanar fator 1; Composto Lácteo 07297 → Leite pó fator 25; Calabresa 8653 → Linguiça fator 1; Gordura 0014948 fator 14,5). Critério de aceite explícito.
**R6 — Financeiro intocado.** A correção de nota não encosta em `contas_pagar`, parcelas, pagamentos nem envio ao CA (verificado em `notasEntrada.js:2724`). Checksum desses 3 conjuntos é critério de aceite. Operação idempotente (item `jaFeito`).
**R7 — Concorrência.** Alguém conferindo/corrigindo a mesma nota ao mesmo tempo; mitigado por `FOR UPDATE` na nota + execução fora do pico + chamadas curtas.
**R8 — Unidade da gordura.** Se o `Produto.unidade` não virar KG antes, as compras novas saem com "bld" e quantidade em kg. Ordem do passo 2 de §3.4 é obrigatória.
**R9 — Permissão por categoria de estoque.** Usuário "Junior" tem adicionar/diminuir em `Matéria-Prima` mas **não** em `Material de Uso e Consumo`; ao mover 19 produtos de MP para Uso e Consumo ele perde o ajuste manual deles (Atendimento mantém). Leticia não tem nenhuma das duas. Avisar o dono.
**R10 — Fração em pedido especial** vale para MP e Uso e Consumo (mesma regra) — sem mudança para os 19; os 74 "Outras" ganham a fração. Sem efeito prático (nenhum tem pedido).
**R11 — Catálogo de venda / API da Ana (`/api/ia-consulta/v1`) intactos.** `categorias_vendas` = `["Produto Acabado","Mercadoria para Revenda"]` e **nenhum** dos 98 produtos está nessas categorias antes ou depois; só 3 deles têm `pedido_itens` (Carne Moída, Marreco, Requeijão — todos MP→Uso e Consumo). Nenhum campo de `/v1` muda; nenhum `/v2`.
**R12 — Guarda "custo fora da curva" não se aplica** (a rota HTTP a usa; o motorista chama o serviço direto, de propósito — gordura passa de 164 para 11). Registrar em log o que ela acusaria.
**R13 — Reprocessar deixa o extrato barulhento:** ~26 notas × (SAÍDA+ENTRADA) por item. É esperado e rastreável (observação "Correção da entrada NF-e …").
**R14 — NF-e de devolução, WhatsApp, upload, permissões do frontend:** não tocados. Upload só do arquivo "antes" em `../uploads/` (regra de volume). Prisma: `$transaction` com `{ timeout: 20000, maxWait: 10000 }`, auditoria/recálculo fora da transação.

### O que NÃO fazer

- **Não** `UPDATE compras_itens` direto nem SQL cru em produção (deixa ledger/estoque/retrato incoerentes e não recalcula custo).
- **Não** mover compra para o `ItemPcp` dos destinos — o custo da ficha lê o Produto vinculado primeiro.
- **Não** rodar `indicadores-ajustes-dados` sem `passos` (inclui `reestimar-snapshots`) nem `backfillRetroativo(reestimar)` durante/depois.
- **Não** omitir itens "que não mudam" ao reaplicar uma nota.
- **Não** zerar estoque de origem por UPDATE; usar inventário/ajuste com observação (rastro).
- **Não** remover campo do `schema.prisma` (nenhuma mudança de schema é necessária neste plano — se o dev achar que precisa, parar e consultar).
- **Não** chamar o motorista em `dry=0` antes do dono aprovar o relatório do dry-run; **não** executar grupos em paralelo.
- **Não** recategorizar por correspondência aproximada de nome; só nome exato + categoria atual conferida.

---

## 6. Critérios de aceite (QA mede; revisor confere o diff)

**Por grupo executado (usar o baseline):**
1. `compras ativas` das origens do grupo = **0** (inclui MP-022); Σ `valor_total` das compras ativas **por nota** idêntico antes/depois (o dinheiro não muda).
2. Ledger ativo de cada nota aponta ao destino; `quantidade_ledger = quantidade_item × fator` (Maletti 25, Leite 25, Gordura 14,5, Realta 5, demais 1); **nenhum item "inalterado" perdeu linha**.
3. Estoque: origem_depois = antes − Σ qtd movida; destino_depois = antes + Σ qtd convertida; **MP-022 = 0,000**; `admin-exec/estoque-reconciliacao` com 0 inconsistentes.
4. Custo do destino = prévia do dry-run (±0,01 em Produto, ±0,0001 em ItemPcp). Valores de referência (com saldo acompanhando): Tipo 1 ≈ 3,10 · Empanar ≈ 9,56 · Leite pó ≈ 18,34 · Calabresa ≈ 17,23 · Gordura ≈ 11,04.
5. Fichas: as 18 / 24 / 8 / 3 receitas ativas mudam como `Δ = Σ qtd_insumo × (custoNovo − custoAntigo) ÷ rendimento líquido` (QA recalcula 3 à mão com `GET /api/pcp/receitas/:id/custo`); **toda receita que não usa esses 4 insumos fica idêntica** (diff zero); no passo da Gordura as fichas que usam o Tipo 1 **também mudam** (≈120 fichas/produtos finais): a NF 729600 carrega gordura **e** farinha Realta, e o mapa vale por nota — ao reprocessá-la, a Realta (MP-022 → Tipo 1) se move nesse passo. Isso é correto e esperado; o que a Gordura em si não faz é mexer em ficha (nenhuma receita usa gordura).
6. Snapshots: checksum de `pedido_itens` (com snapshot) **idêntico** antes/depois para pedidos pré-existentes; `ordens_producao` ainda vazia.
7. Financeiro: checksum de `contas_pagar` + `parcelas_pagar` + pagamentos **idêntico**; nenhuma chamada ao CA/Asaas/Focus nos logs.
8. Vínculos: os 8 vínculos de R5 com produto-destino e fator corretos; os de origem sem apontar para produto aposentado.
9. Idempotência: segundo dry-run devolve "nada a fazer" em todos os grupos; segundo `dry=0` não cria nenhuma movimentação nova.
10. Arquivos "antes" existem em `backend/uploads/correcao-referencias/` (`notas/` e `passos/`, volume persistente) e o modo `reverter` restaura **tudo** (passo=todos & grupo=todos — reverter parcial é recusado com 400) no ensaio local (QA prova num banco local).

**Recategorização:** contagens da §3.9 batem; `estoque_total`, `custo_manual` e nº de movimentações de TODOS os produtos idênticos antes/depois; cache de categorias invalidado (lista de produtos já mostra a nova categoria sem esperar 30 s); os 37 órfãos viram Produtos em Uso e Consumo, ItemPcp inativo, vínculos migrados.

**Clicando (qa-testador, desktop e 375 px, com o app apontado para a cópia local):**
- Notas Recebidas → abrir NF 245206 → painel "Corrigir entrada" mostra a entrada como "FARINHA TRIGO TIPO 1 · 250 kg" (ledger novo), e a despesa/pagamentos intactos.
- Produtos → ficha de `FARINHA TRIGO TIPO 1` mostra as compras novas (Maletti, Realta/Faritalia) no histórico; ficha de `MALETTI … 25KG` sem compras ativas.
- PCP → Estoque: MP-022 com 0 e inativo; Tipo 1/Empanar/Leite/Calabresa com custo novo.
- PCP → Receita (uma de cada grupo) e Produtos → Margem/Custo: custo da ficha novo, coerente com a conta do item 5.
- Indicadores: gráfico de evolução de custo de insumos carrega sem quebrar (passado mudou, sem ponto absurdo).
- Pedido antigo faturado: custo/margem do item igual ao de antes (snapshot).
- Estoque → Posição/Inventário abre com os saldos novos; Produtos filtrados por categoria batem com §3.9.

**Revisor confere:** nenhum `UPDATE` direto em `compras_itens`/ledger/estoque fora dos serviços existentes; `$transaction` com timeout e sem log/API dentro; `dry=1` padrão em todos os passos; nenhuma chamada a `reestimar`; mapa fechado (nada de nome aproximado); nenhum campo de schema removido; arquivo "antes" gravado em `../uploads`.

---

## 7. Porte e ordem de entrega

**Grande.** Sequência: decisões D1–D5 → dev-backend (serviço + rota + testes + ensaio local) → qa-testador + revisor-codigo (em paralelo, no banco local) → gerente-entrega libera o **dry-run** em produção → dono aprova relatório → execução por grupo (§3.4) com checklist entre grupos → Fase 4 (contagem, dono) → Fase 6 (categorias) → gerente-entrega escreve a nota de entrega.

Pontos de restauração: backup sob demanda antes da Fase 3 (nome do `.dump` anotado) + arquivos "antes" por nota. **Restaurar o dump inteiro sobre produção perderia tudo que entrou depois — usar só em último caso;** o caminho normal de desfazer é o modo `reverter` (a correção é simétrica) ou, para recuperar dados específicos, restaurar o dump num banco lateral (`pg_restore` 17) e copiar as linhas das tabelas afetadas.

### Arquivos novos/alterados previstos

- novo `backend/services/correcaoReferenciasComprasService.js`
- alterado `backend/routes/adminExec.js` (rota nova ao lado de `indicadores-ajustes-dados`)
- novo `backend/data/` (ou constante) com a lista congelada de recategorização
- novo `backend/tests/correcaoReferenciasCompras.test.js` e `backend/scripts/teste-correcao-referencias-banco.js` (com `exigir-banco-local`)
- **sem** mudança em frontend, schema Prisma, manuais do Clippy ou página de novidade.

Observação de ambiente: criei o banco de rascunho `hardt_plano_arq` (dump de produção de 06/12 19:56) e a cópia do dump em `/private/tmp/claude-501/s/009526755073/scratchpad/prod.dump`; ambos estão fora do projeto e podem ser descartados (`dropdb hardt_plano_arq`) ou reaproveitados pelo dev no ensaio local.
