# Plano — Indicadores de Gestão: layout novo + "Como chegar na margem alvo" (preço × receita)

Data: 06/12/2026 · Autor: arquiteto · Mockup aprovado: `docs/mockups/proposta-indicadores-margem-alvo.html`
Base de código lida em `~/Projetos/CA-Hardt` (HEAD `35c3ea57`). Plano-irmão: `docs/plano-indicadores-etapa3.md` (metas).
Regras que o dev lê antes de começar: `docs/regras/telas.md` (tela, mobile, botões, SelectBusca, filtros salvos), `docs/regras/impressao.md` (impressão), `docs/regras/backend.md` (Prisma/transação), `docs/regras/novidades-e-manual.md` (novidade + manual + Luke), seção "Tela ou função nova SEMPRE nasce com permissão" do `CLAUDE.md`.

Porte: **GRANDE** (financeiro + permissões + ficha técnica + impressão). Equipe completa. **Nenhuma mudança de schema** (a tabela `indicadores_metas` já existe e já tem a meta de MC).

---

## 0. Entendimento do pedido

O dono quer, para cada produto, ver (1) quanto falta para a margem de contribuição alvo e (2) como chegar: subir o preço, baixar o custo da receita (com receita sugerida ingrediente por ingrediente), ou misturar os dois. Mais o layout novo da tela inteira (frase-resumo, "Onde agir primeiro" em cima com R$, filtro Abaixo do alvo / No alvo / Todos, barra de MC com risco do alvo). A tela **só simula e imprime**; nada grava preço nem ficha.

Interpretação adotada onde havia ambiguidade: **"MC do produto" passa a ter a MESMA régua do cartão "Margem de contribuição"** (receita líquida de imposto, descontadas as despesas variáveis). Motivo na seção 1.3 — é o achado mais importante deste plano.

---

## 1. Mapa do código atual (lido, não deduzido)

### 1.1 Backend — a conta que existe hoje
- `backend/services/indicadoresGestaoService.js:90` `carregarVendas(de, ate)`: 1 linha por (produto, cliente, fat, classe, snapshot…). `receita = SUM(i.valor * i.quantidade)` (linha 101) = **preço praticado, bruto de imposto e de devolução**; `custoEf` = custo congelado na venda (`custo_unitario_snapshot`, linha 104/121) ou, sem snapshot, custo atual (linhas 123-129). Flag `fat` = faturado COM nota (linha 96; especial não tem nota).
- `:233` `calcularPeriodo`: `receitaBruta`, `devolucoes`, `imposto` (alíquota × (faturado − devolução com nota) **ou** impostos pagos, linhas 242-245), `receitaLiquida`, `cpv`, `cmv`, `despesasVariaveis` (`desp.variaveis`, linha 255), `margemContribuicao = lucroBruto − despesasVariaveis` (256), `mcPct = MC ÷ receitaLiquida` (261/273).
- `:183` `carregarDespesas`: despesa é **variável** quando a categoria tem `natureza === 'VARIAVEL'` (linha 221), exceto compras de estoque (já estão no CPV/CMV, 218) e o bloco "impostos sobre vendas" (220). Valor **rateado pelos dias** do período quando não é mês cheio (193-203). É um **total da empresa**, não por produto.
- `:678` `produtos()` — a linha de produto. Fórmulas atuais (linhas 734-747): `preco = receita/qtd`; `cv = custo/qtd` (ou `custoFichaUn` se o snapshot é 0); `mcUn = preco − cv`; **`mcPct = (preco − cv) ÷ preco`**; `mcTotal = receita − cv × qtd`. **Não desconta imposto nem despesa variável.**
- `:741` `semaforo(mcPctP, mcPctAnt)` e `montarDetalheSituacao` (630-675): o selo "no alvo/atenção/agir" do produto compara **MC% × MC% do período anterior** (faixas 2%/5%), **não** compara com meta nenhuma.
- `:291` `semaforo(valor, media, melhorSeMaior, meta)`; `:352` `resumo()` já devolve `kpis.margemContribuicao.{pct, meta:{alvo,sentido,unidade}, semaforo}` (linhas 387-394) lendo `metasService.listarVigentes()` (365).
- `:996` `alertas()` — itens `{id, nivel, escopo, titulo, texto, acao}`; o de MC (1021-1030) já cita a meta quando existe.
- `backend/services/indicadoresMetasService.js:11` `CATALOGO.MC_PCT` (rótulo "Margem de contribuição", `MAIOR_MELHOR`, escopo `completo`, tolAtenção 0 / tolAgir 5); `:25` `listarVigentes`; `:90` `salvarLote` (admin, `$transaction` com `{timeout:20000, maxWait:10000}` na linha 131, cria nova versão por alteração); `:55` `blocoMeta`.
- `backend/routes/indicadoresGestao.js:24-39` `exigir('completo'|'producao'|'admin')` (lê permissão do banco a cada chamada); `:66` `GET /produtos` (`exigir('producao')`, mas devolve campos financeiros só se `completo` e `foco !== 'producao'`); `:89-95` `GET /metas`, `PUT /metas` (admin; chama `limparCache()`).
- `backend/services/indicadoresCustoService.js`: `:79` `carregarFichasVigentes` (receitas ativas vigentes + itens + `ItemPcp`), `:145` `fichaEfetiva` (ficha própria ou de referência × `fatorCustoReferencia`), `:158` `resolverAtual` (custo do insumo = `produto.custoManual > 0`, senão `ItemPcp.custoUnitario > 0`, senão null), `:172` `custoFicha`, `:212` `explodirFicha`, `:239` `classificarProdutos`, `:257` `custoAgora` (FICHA > FICHA_REF > COMPRA > CA > SEM_CUSTO).

### 1.2 Backend — a ficha técnica real
- `backend/prisma/schema.prisma:3191` `Receita`: `itemPcpId` (o produto/semi-acabado que ela produz), `versao`, `rendimentoBase` Decimal(12,3), `perdaPercentual` Decimal(5,2)?, `status`, vigência. `:3232` `ReceitaItem`: `itemPcpId` (ingrediente), `quantidade` Decimal(12,3), `tipo` MP|SUB|EMB. **Não há unidade no item**: a unidade é a do `ItemPcp` (`:3149`, `unidade` KG|UN|L|PCT|CX; `tipo` MP|SUB|PA|EMB; `custoUnitario`).
- **Cadeia (sub-receitas) existe**: item cujo `ItemPcp.tipo === 'SUB'` tem a sua própria `Receita` vigente (massa, recheio…). `custoFicha` (`indicadoresCustoService.js:172-209`) desce a cadeia recursivamente: custo do SUB = `custoPorUnidade` da sub-receita × `quantidade` do item; sub sem receita vigente cai em `ItemPcp.custoUnitario`; sem nenhum dos dois conta como "custo faltando".
- **Custo por unidade** = `Σ(custoIngrediente × quantidade) ÷ (rendimentoBase × (1 − perda%/100))` (linhas 198-203). A perda da ficha **encolhe o rendimento** (não é item). Sem receita vigente nem referência → produto é REVENDA ou SEM_CLASSE.
- `explodirFicha` (`:212`) já achata a cadeia em `Map<insumoId, qtdPorUnidadeDoProdutoFinal>` — mas **ignora SUB sem receita** (cai em `custoUnitario` no `custoFicha`) e não guarda a árvore. **Por isso o plano NÃO reaproveita `explodirFicha` para a receita sugerida** (seção 3.2).
- Uso atual de `explodirFicha`: `indicadoresGestaoService.js` (peso no CPV ~516, consumo ~790, `causasProduto` ~1188) — **não alterar a função**; criar uma nova.

### 1.3 O achado que muda o desenho: "MC %" do produto hoje NÃO é a MC do cartão
| | Cartão "Margem de contribuição" | Coluna "MC %" da tabela de produtos |
|---|---|---|
| Base | receita **líquida** (tira devolução e imposto) | preço praticado **bruto** |
| Custo | CPV + CMV | custo congelado (igual) |
| Despesas variáveis (comissão, frete, boleto…) | **tira** (`:255-256`) | **não tira** (`:737`) |
| Fórmula | `(RL − CPV − CMV − DV) ÷ RL` | `(P − C) ÷ P` |

Consequência prática: com alvo 35% (a mesma meta `MC_PCT` do cartão), quase todo produto "passa" na tabela enquanto a empresa está abaixo do alvo no cartão — a tabela não explica o cartão. Hoje o manual (`backend/manuais/abas/indicadores-gestao.md`, linha do "Margem de contribuição") descreve a MC com despesas variáveis, mas a tabela mostra outra coisa: o rótulo não mede o que diz. O mockup já assume a régua completa (`DV = 8% do preço`).
**Decisão:** o alvo é ÚNICO (a meta `MC_PCT`), logo a coluna "MC %" da tabela passa a usar a régua completa (seção 2). Os campos antigos (`mcPct`, `mcUn`, `markup`, `custoVariavelUn`) **continuam na API** (contrato só ganha campo; `PorQueSituacao.jsx:80` e `CausasNivel2.jsx` dependem deles) mas ganham rótulo novo na tela: **"Margem do produto (preço − custo)"**. Pergunta 1 ao dono confirma isso.

### 1.4 Frontend atual
- `frontend/src/pages/Dashboard/IndicadoresGestao.jsx`: `:92` `useFiltroSalvo('indicadores:margemMinima', 35)` e `:62` `CampoMargemMinima` (commit `143b138d`) — **saem**; `:106-117` 9 chamadas `useIndicador`; `:242-254` botões Metas (admin) e ⚙ imposto; `:290-340` ordem atual dos blocos (cascata+equilíbrio, insumos+entradas, **produtos**, produção+alertas, clientes); `:351` `MetasModal`.
- `indicadores/TabelaProdutos.jsx`: tabela desktop 9 colunas (115-162) + cards mobile (91-112); `:78` `abaixoDaMargem` (usa `mcPct` bruto × `margemMinima` local — **substituído** pelo status do servidor); `:164-166` abre `PorQueSituacao` (dono) / `CausasCusto` (produção).
- `indicadores/MetasModal.jsx`: já edita `MC_PCT` (alvo + tolerâncias) — **fonte única da margem alvo**.
- `indicadores/Alertas.jsx` (`:15-56`): lista de itens; botão só se `acao.rota`; sem campo de valor em R$.
- Filtros salvos: `useFiltrosSalvos('indicadores-gestao', {...})` (`:91`); período `usePeriodoSalvo` (`:90`); `SelectBusca`/`MultiSelect` já usados (`:216-228`).
- `frontend/src/utils/imprimirNaPagina.js:30` — peça única de impressão (fonte da regra: `docs/regras/impressao.md`). `PCP/ReceitaDetalhe.jsx` tem cópia própria **que não é modelo** (regra diz isso).
- `frontend/src/services/indicadoresGestaoMock.js` (só DEV, só em 404) — o front novo tem que tolerar a ausência dos campos novos.

### 1.5 Quem consome o que vai mudar (grep em backend/frontend/docs/scripts)
- `GET /produtos`: só `IndicadoresGestao.jsx` (via `useIndicador('produtos')`) e `alertas()` internamente (`indicadoresGestaoService.js:1010,1019`). Nenhum script, nenhuma rota da IA (`/api/ia-consulta/v1` não toca nada daqui), nenhum worker. A família `/api/indicadores-gestao` aparece nas configs do agente (Luke) só como mapeamento de tela/rótulo (`config/agenteTelas.js:24`, `agenteModulos.js:63`, `agenteClassificacao.js:148-149`): **rota GET nova não exige classificação** (o teste `tests/agenteClassificacao.test.js` só cobra escrita). Por isso o endpoint novo é **GET**, nunca POST.
- `/alertas`: só `Alertas.jsx`. Campo novo no item é aditivo.
- `/metas`: só `MetasModal.jsx` e (novo) o controle do alvo.
- `limparCache()` (`indicadoresCustoService.js:69`) zera tudo — é o que faz o alvo novo valer na hora.

---

## 2. A CONTA CORRETA (com os dados reais)

Tudo por produto, no período da tela. Símbolos: `q` = quantidade vendida; `R` = receita (Σ valor × qtd); `P = R/q` (preço médio praticado, já existe em `precoMedio`); `C` = `custoVariavelUn` (custo congelado médio das vendas; se 0, `custoFichaUn` — mesma regra da linha 736); `a = alvo/100` (meta `MC_PCT`).

### 2.1 Taxas (calculadas uma vez por requisição, a partir de `calcularPeriodo(periodo)` — já está em cache)
- **δ (despesa variável)** = `calc.despesasVariaveis ÷ calc.receitaBruta`. Fração do preço bruto. Vem do mesmo número que fecha o cartão. Se `receitaBruta ≤ 0` ou `calc.semSentido` → δ = null → produto vira "sem dado".
- **τ (imposto) do produto**:
  - impostoOrigem `ALIQUOTA`: `τ = (aliquota/100) × (R_fat ÷ R)`, onde `R_fat` = Σ `receita` das linhas de `carregarVendas` com `fat = true` daquele produto (pedido especial não paga imposto — linhas 96 e 243). O produto agrega as linhas que hoje a linha 685 já soma; acrescentar `Rfat` ao `agg`.
  - impostoOrigem `PAGO` (sem alíquota cadastrada): `τ = calc.imposto ÷ calc.receitaBruta` (taxa única do período).
- **Devoluções** ficam de fora no nível do produto (igual a hoje: o manual já diz "sem descontar devoluções no nível do item"). A diferença aparece na conciliação (2.5).

### 2.2 Margem do produto na régua do cartão
```
RL_un      = P × (1 − τ)                    receita líquida por unidade
MC_un      = P × (1 − τ − δ) − C            margem de contribuição por unidade
mcContribPct = MC_un ÷ RL_un × 100          ← o que a coluna "MC %" passa a mostrar
mcContribTotal = MC_un × q                  ← o que "MC total" passa a mostrar
status     = 'abaixo' se mcContribPct < alvo ; 'no_alvo' se ≥ alvo ; 'sem_dado' (2.4)
```
Comparação estrita contra o alvo (as tolerâncias "atenção/agir" da meta continuam servindo só ao semáforo do cartão e ao alerta de MC da empresa; produto é "abaixo" ou "no alvo").

### 2.3 Quanto falta e como chegar (fórmulas exatas)
```
k = (1 − τ)(1 − a) − δ                     fração do preço que pode ser custo para dar exatamente o alvo
Se k ≤ 0,05  →  inviável (nenhum preço resolve; mostrar "alvo inviável com as despesas de hoje")

Preço necessário (só preço)   P* = C ÷ k          → arredondar PARA CIMA ao centavo
Custo ideal (só custo)        C* = P × k          → arredondar PARA BAIXO ao centavo
Mistura s ∈ [0,1] (0 = tudo no custo, 1 = tudo no preço):
    P_s = P + s·(P* − P)        (arredondar para cima)
    C_s = P_s × k               (arredondar para baixo)   ← custo ideal da ficha nesse ponto
Falta de margem no período (R$)  = q × (a·RL_un − MC_un)      (só se > 0) — "quanto a mais de MC o produto daria no alvo, mantendo preço e volume"
Ganho na mistura s (R$/período)  = q × (a·P_s·(1 − τ) − MC_un)
```
Conferência com o mockup: P=38, C=24,10, τ=0, δ=0,08, a=0,35 → k=0,57, P*=42,28, C*=21,66 (idem mockup). Com alíquota 6% e todo o faturado: k=0,531, P*=45,39 — **o mockup subestima o preço necessário por ignorar o imposto**.

Premissa explícita (tem que estar escrita no painel): **a despesa variável é tratada como % do preço** (como o próprio cartão faz no agregado). Comissão sobe junto com o preço; frete e taxa de boleto por unidade não — então, na prática, o preço necessário real fica um pouco **abaixo** de P*. É a conta conservadora.
Preço de tabela × preço praticado: o painel mostra também o preço de **tabela** médio (`Σ valor_base×qtd ÷ q`, já existe como `base` em `carregarVendas`, linha 102) e o desconto médio, e a sugestão de tabela = `tabela × (P_s ÷ P)` (supõe o mesmo desconto médio).

### 2.4 Quando o dado não existe (regras fechadas — o dev não decide, o QA testa cada uma)
| Situação | O que a tela mostra | Entra em "Abaixo do alvo" / no R$ a recuperar? |
|---|---|---|
| Preço médio nulo ou ≤ 0, ou `q = 0` | MC "—", chip "sem preço", sem caminho | **Não** |
| Custo nulo (`SEM_CUSTO`, `custoFonte` = 'SEM_CUSTO') | MC "—", chip "custo faltando" (já existe), sem caminho; explica "cadastre a ficha ou a compra" | **Não** (contado à parte: "N produtos sem custo ficam fora da conta") |
| Venda no período com item sem custo congelado (`semCustoEf` na linha — conta como custo zero, `:127`) | `custoParcial = true`: chip "custo incompleto"; MC mostrada com aviso | Se já está abaixo, continua abaixo; **nunca** vira "no alvo" (vira `sem_dado` com motivo "custo incompleto") |
| Ficha com insumo sem preço (`temCustoFaltando`) | idem acima | idem |
| `FICHA_REF` (`custoFonte`) | valores normais; no painel de receita, banner "esta ficha é a de <produto-origem> × fator; mexer nela mexe nos dois" | normal |
| `SEM_CLASSE` / `REVENDA` (sem ficha) | só caminho do preço + **custo máximo de compra** (= `C*`) para negociar; sem receita | normal |
| δ ou alvo ausentes | alvo ausente: ver 2.6; δ ausente → todos "sem_dado" com aviso "sem vendas/despesas no período" | **Não** |
| Produto inativo | continua fora da tabela (linha 697); as vendas dele seguem nos cartões | — |
| Produção (`reduzido`/`foco=producao`) | **nenhum campo novo é enviado** | — |

### 2.5 Conciliação (o número tem que medir o rótulo)
`/produtos` devolve `margemAlvo.conciliacao = { mcCartao, somaProdutos, diferenca }`: `mcCartao = calc.margemContribuicao`; `somaProdutos = Σ mcContribTotal` das linhas. A diferença é explicável (devoluções, produtos inativos, item sem custo = custo zero) e fica numa nota de rodapé da tabela ("Soma dos produtos R$ X · cartão R$ Y"). Critério de QA: com período sem devolução e sem inativos a diferença é ≤ 0,5%.

### 2.6 Margem alvo sem meta cadastrada
`alvoPct = null` → o servidor não classifica ninguém; a tela mostra o controle "Definir margem alvo" (admin) ou "Sem margem alvo definida — peça ao administrador" (os demais), o filtro Abaixo/No alvo fica desabilitado em "Todos" e as colunas novas aparecem sem barra de risco. **Cuidado:** gravar a meta `MC_PCT` também muda o semáforo do cartão "Margem de contribuição" e o alerta `mc-abaixo-media` (que passam a valer pelo alvo e não mais pela média de 3 meses — `indicadoresGestaoService.js:393,1023`). É o efeito desejado de "uma fonte só", mas o dono precisa saber (Pergunta 1). O valor "MC mínima" que cada usuário digitou no navegador (`indicadores:margemMinima`) **não é migrado** (era por navegador); a tela pode sugerir o valor antigo uma vez no campo vazio do admin.

---

## 3. Decisões de arquitetura

### 3.1 Onde calcular — servidor, em duas camadas
1. **`GET /produtos` (completo) ganha campos** (aditivo): por linha `margem{…}` e no topo `margemAlvo{…}`. Fechado e barato (é aritmética por linha) — o filtro, a barra, a coluna "Para chegar no alvo" e o R$ de "Onde agir" saem daqui. O front **não reimplementa fórmula**: usa `precoNecessario` e `custoIdeal` prontos.
2. **Endpoint novo `GET /produtos/:produtoId/caminho-margem?de&ate`** — só para a receita sugerida (árvore da ficha), pesado demais para ir em toda linha. O slider usa interpolação linear entre os dois extremos que o servidor já mandou (`P_s = P + s(P*−P)`, `C_s = P_s × k`; `k` vem no payload) — é a única conta no front e é trivial. O QA confere que em `s=0` e `s=1` o front reproduz exatamente `custoIdeal` e `precoNecessario` do servidor.
   Cache: `custo.comCacheCompras('caminho:'+id+':'+de+':'+ate, TTL, …)` (a chave inclui versão das compras; o PUT de metas limpa tudo).

### 3.2 A receita sugerida desce a cadeia (serviço novo, SEM tocar `explodirFicha`)
Arquivo novo `backend/services/indicadoresMargemFichaService.js`, função `arvoreDaFicha(ctx, produtoId)`:
- Parte de `fichaEfetiva(ctx, produtoId)` (`indicadoresCustoService.js:145`) → receita + `fator` (1 para ficha própria).
- Percorre `receita.itens` espelhando EXATAMENTE `custoFicha` (`:172-209`): para `ip.tipo==='SUB'` com receita vigente, desce (com `_visitados` contra ciclo); SUB sem receita mas com `custoUnitario` vira **folha "sub sem ficha"** (custo = `custoUnitario`); item não-SUB é folha com preço `resolverAtual(ip)` (`:158`) — **o mesmo resolver que gera o `custoFichaUn` da tabela**, não o "último preço pago" (esse é só da série semanal/Δ4s).
- Cada folha: `qtdPorUn` (acumulado pela cadeia: `(qtdItem ÷ rendimentoLiquido) × …`), `qtdLote = qtdPorUn × rendimentoLiquidoDoTopo` (quantidade para o lote da ficha do produto — o mockup chama "rende 100 unidades"), `precoUn`, `custoUn = qtdPorUn × precoUn`, `pesoCustoPct`.
- Cada SUB: nó de agrupamento com subtotal e **`usadoEm`** = nomes dos OUTROS produtos fabricados cuja cadeia contém aquele SUB (cálculo sobre `ctx.itemPcpPorProduto`; nomes por 1 `prisma.produto.findMany`).
- **Fechamento obrigatório:** `Σ custoUn das folhas × fator` deve igualar `custoFicha(receita).custoPorUnidade × fator` (tolerância 0,0001). O serviço devolve `fechaComTabela` e `diferenca`; se não fechar, a tela mostra aviso e **bloqueia o botão de imprimir** (o número que o QA e o dono conferem tem que bater com `custoFichaUn` da tabela).
- Resposta (todos aditivos, tudo novo): `{ tipoFicha:'PROPRIA'|'REFERENCIA', produtoOrigem?, fator, rendimentoBase, perdaPct, rendimentoLiquido, unidadeSaida, custoFichaHoje, fechaComTabela, avisos[], nos:[{ id, paiId, nivel, tipo:'SUB'|'MP'|'EMB'|'SUBSEMFICHA', itemPcpId, nome, unidade, qtdLote, qtdPorUn, precoUn, custoLote, pesoCustoPct, travadoPadrao, motivoTravado, semPreco, usadoEm[] }] }`.

**Aplicação do corte (cálculo do front sobre os nós; função pura em `frontend/src/utils/receitaSugerida.js`):**
```
Fh   = custoFichaHoje (da tabela)          C_s = custo ideal da mistura escolhida
Se Fh ≤ C_s  → "a ficha de hoje já custa menos que o ideal (o aperto foi custo antigo)"; sem corte
U    = Σ custoUn das folhas LIBERADAS      f = (Fh − C_s) ÷ U   (mesmo % em todas as liberadas)
Se U = 0 ou f ≥ 1 → inviável: "libere mais ingredientes ou leve a régua para o preço"
qtd_nova = qtd × (1 − f) nas liberadas; travadas ficam iguais
Aviso se f > 15% (constante CORTE_AVISO_PCT) — "o cliente costuma perceber"; aviso de peso só quando todas as folhas liberadas são KG/L
```
Quando `custoVariavelUn` (período) ≠ `custoFichaUn` (hoje), a receita parte da **ficha de hoje** (é a única coisa editável); preço e margem seguem o período. O painel mostra os dois ("margem do período X% · com a ficha de hoje Y%") quando a diferença passa de 1 ponto, para não confundir.

**Travado por padrão (critério real, no servidor, `travadoPadrao` + `motivoTravado`):**
1. `ItemPcp.tipo === 'EMB'` (embalagem);
2. folha **sem preço** (`semPreco`) ou "sub sem ficha" — não há o que cortar nem medir;
3. folha que **pesa menos de 5%** do custo da ficha (`PESO_MINIMO_LIBERAR_PCT = 5`) — cortar % igual num item que mal pesa não resolve e muda o sabor (é o único critério para "tempero", porque o cadastro não tem a marca "tempero": `ItemPcp.grupoCozinha` é RECHEIO|MASSA|OUTRO, schema `:3182`). Pergunta 2 ao dono.
O usuário muda livremente; a escolha por produto fica salva por usuário (`useFiltroSalvo('indicadores:liberados:'+itemPcpId, {})`, mesclada sobre os padrões — ingrediente novo entra com o padrão).

### 3.3 Permissões (front espelha o back — nada de `!!perms.x` frouxo)
| O quê | Quem | Servidor | Front |
|---|---|---|---|
| Ver colunas novas / alvo / frase / "Como chegar" (preço e custo) | `Pode_Ver_Indicadores_Gestao` ou admin | `GET /produtos` só manda `margem*` se `completo` e `foco≠producao` (mesma condição da linha 734 do service, `reduzido=false`); `GET …/caminho-margem` com `exigir('completo')` | `completo` (`IndicadoresGestao.jsx:86`) e `dono` |
| Ver a **receita sugerida e imprimir** | completo **E** (admin ou `permissoes.pcp.receitas` — mesmo critério de `pcpReceitaRoutes.js:11-13` e de `Alertas.jsx:19-22`) | o endpoint devolve `ficha: null` + `fichaBloqueada: true` sem a segunda condição | esconde a seção e o botão Imprimir com a mesma expressão; mostra "peça acesso às Receitas" |
| Editar a margem alvo | **só admin** | `PUT /metas` já é `exigir('admin')` (`routes/indicadoresGestao.js:92`) | `ehAdmin = !!user?.permissoes?.admin` (`:88`); não-admin vê o alvo como texto |
| Gerente de produção | nunca vê preço/margem | `/produtos` reduzido não ganha campo; `/caminho-margem` 403 | visão produção não renderiza nada novo |
Motivo da segunda condição: a ficha por lote (quantidades) é segredo de receita; hoje só `pcp.receitas` a vê no PCP. (`causasProduto` já mostra `qtdPorUn` por insumo ao nível completo — precedente mais fraco que a árvore completa por lote.) Permissão nova no painel: **não há** (reaproveita três chaves existentes).

### 3.4 Impressão da receita sugerida
- Chamar `imprimirNaPagina(estilos, html)` de `frontend/src/utils/imprimirNaPagina.js` **direto no clique, síncrono** (regra `docs/regras/impressao.md`). Não copiar a função, não usar `window.open`/iframe. A modal em portal já é escondida pelo `body > *:not(#area-impressao)`.
- **A folha não leva dinheiro**: sem preço, sem margem, sem R$ — vai para a cozinha. Conteúdo: nome do produto, "SIMULAÇÃO — não é a ficha oficial, testar em lote pequeno", data, "rende X unidades", tabela por grupo (massa/recheio/…): ingrediente · hoje · sugerido · diferença (g/% ), peso total hoje × sugerido, avisos de corte alto. A4 retrato, `@page` raiz, largura 186 mm, `print-color-adjust: exact`.
- `escaparHtml` (exportado da peça) em todo texto de usuário (nome de insumo).
- Prova no iPad real (o Chrome do Mac não reproduz o AirPrint) — pendência a declarar na nota de entrega.

### 3.5 Padrões de tela obrigatórios (cada item vira linha de checklist do QA/revisor)
- `PageHeader` (já usado); cards `rounded-xl border-gray-200 shadow-sm`; modal `rounded-2xl`; botões pílula, **uma** ação primária por modal (Imprimir) e rodapé preso (`sticky bottom-0` + `pb-[env(safe-area-inset-bottom)]`), checando que o Luke (cachorro, canto inferior direito) não cobre o botão em 375 e 1366 (regra "Botões de ação — REGRA ÚNICA").
- `SelectBusca` nos menus (Ordenar, Categoria continua `MultiSelect`); `FiltroPeriodo` já está; o filtro novo Abaixo/No alvo/Todos é **controle segmentado** (permitido pelo `docs/regras/telas.md`) e fica salvo em `useFiltrosSalvos('indicadores-gestao', {…, statusMargem:'abaixo'})` (campo novo entra com o padrão, não quebra o salvo). **Não** persistir o texto digitado do alvo, o slider nem a mistura.
- Mobile 375 px: tabela vira card (`md:hidden`/`hidden md:block`), grids `grid-cols-1 md:…`, modal vira folha de baixo (`items-end md:items-center`), `min-h-[44px]` em tudo que toca, `inputMode="decimal"` nos campos numéricos, sem scroll horizontal (`max-w-full overflow-x-hidden` já na raiz, `minmax(0,1fr)`).
- Estado vazio com `EstadoVazio`; toast para gravar o alvo; botão "Salvar" desabilitado enquanto grava (clique duplo não cria 2 versões); Enter confirma / Esc fecha; foco volta ao campo do alvo após salvar.
- Texto nunca "undefined": todo campo novo opcional passa por `temValor`/guard (regra de template string).
- Cor/rótulo: "abaixo do alvo" = vermelho com PALAVRA (nunca só cor); "no alvo" = verde; "sem dado" = cinza. Não usar azul legado.

---

## 4. Plano de execução em fatias (cada uma entregável sozinha)

### E1 — Alvo no servidor + margem completa na tabela + layout novo + painel "Como chegar" (preço e custo ideal)
Usável sem a receita: o dono já vê quem está abaixo, quanto falta, o preço necessário e o **custo ideal da receita** ("baixe o custo de 24,10 para 21,66").

**dev-backend (nesta ordem)**
1. Novo arquivo `backend/services/indicadoresMargemAlvoCalc.js` — **funções puras** (sem banco): `taxas()`, `margemDoProduto({P,C,tau,delta,q,alvo})` → `{mcContribUn,mcContribPct,mcContribTotal,status,k,viavel,precoNecessario,custoIdeal,aumentoPrecoPct,reducaoCustoPct,faltaMargemPeriodo}` com os arredondamentos de 2.3 e as regras de 2.4. Teste `backend/tests/indicadoresMargemAlvo.test.js` (padrão `node:test` dos testes vizinhos) com: caso do mockup (P=38, C=24,10, τ=0, δ=0,08 → P*=42,28, C*=21,66), caso com alíquota 6%, `k ≤ 0,05`, preço 0, custo nulo, custo parcial, alvo nulo, e a propriedade "recalcular a margem em P* e em P com C* dá ≥ alvo (e < alvo + 0,02 ponto)".
2. `indicadoresGestaoService.js` `produtos()` (linhas 678-766), **só dentro do ramo `!reduzido`** (734): ler `metasService.listarVigentes()` (para o alvo; dentro do cache, como `resumo` faz na 365), `calcularPeriodo(periodo)` (δ, imposto, devoluções), acumular `Rfat`, `base` (valor de tabela) e `semCustoRows` em `agg` (685-688), e anexar `linha.margem` e o bloco `margemAlvo` (resumo: `abaixo{qtd, faltaMargemPeriodo}`, `noAlvo{qtd}`, `semDado{qtd, motivos}`, `conciliacao`). Acrescentar `'mcContribPct'` e `'faltaMargemPeriodo'` à lista de `ordem` aceitas (757). **Não renomear nem tirar nenhum campo existente.** Aproveitar para ajustar as `$transaction` do arquivo (não há) — nada a fazer aqui.
3. `alertas()` (996): para o dono, acrescentar até 2 itens `produto-abaixo-alvo-<id>` (`nivel` conforme o tamanho da falta, `escopo:'dono'`, `impacto:{valor, rotulo:'a menos de margem no período'}`, `acao:{rotulo:'Como chegar', produtoId}`) tirados de `completoProd.linhas` (já carregado na 1019) por `faltaMargemPeriodo` decrescente. Alertas que não têm R$ calculável (insumo em alta etc.) seguem **sem valor** — não inventar.
4. Mock de DEV (`indicadoresGestaoMock.js`) é opcional; o front trata ausência.
5. Teste manual com `curl` (token de admin local e de usuário só-produção): `/produtos` completo × reduzido; `/metas`.

**dev-frontend (depois do backend subir local)**
1. `IndicadoresGestao.jsx`: novo bloco "frase-resumo" (componente `indicadores/ResumoFrase.jsx`: usa `kpis.resultadoOperacional`, `kpis.margemContribuicao.{pct, meta.alvo}` e `produtos.margemAlvo.resumo`); controle do alvo (`indicadores/AlvoMargem.jsx`: texto para todos, campo + "Salvar" só para admin → `salvarMetas([{indicador:'MC_PCT', alvo}])` de `indicadoresGestaoApi.js`, depois recarrega `resumo`, `produtos`, `alertas`; **não** salvar a cada tecla — cada gravação cria uma versão da meta); reordenar os blocos (Onde agir + Meta do mês em cima; produtos depois; cascata/insumos/clientes/produção abaixo); remover `CampoMargemMinima`, `MARGEM_MINIMA_PADRAO` e `useFiltroSalvo('indicadores:margemMinima')`.
2. `TabelaProdutos.jsx`: colunas Produto · Qtde · Preço médio · Custo/un (+Δ4s) · **MC % com barra e risco do alvo** · MC total · **Para chegar no alvo** (duas linhas "Preço +X (→ R$ Y) / Receita ou Compra −Z (→ R$ W)", ou "folga de N pt") · botão ("Como chegar" se abaixo, "Ver conta" se não). Saem Markup, MC/un, Custo variável/un (vão para o painel). Filtro segmentado Abaixo/No alvo/Todos com contagem. Linha vermelha passa a vir de `l.margem.status === 'abaixo'` (não mais do `mcPct` bruto × campo local). **Manter o selo clicável "situação"** (porta de entrada do `PorQueSituacao`/`CausasNivel2`, 470 linhas que o mockup não mostra): fica como coluna estreita "Tendência" no fim; como a palavra "no alvo" do selo (compara com o período anterior) colide com "no alvo" da margem, o selo **da tabela de produtos** passa a dizer "estável / piorando / piorou muito" (mapa local; `SEMAFORO` dos KPIs não muda).
3. `indicadores/ComoChegarModal.jsx` (portal, mesmo esqueleto de `PorQueSituacao.jsx`): a conta de hoje (preço − imposto − despesas variáveis − custo = margem, com as taxas reais), régua preço×custo com atalhos (0/25/50/75/100%), três cartões (preço / custo / resultado em R$ no período), preço de tabela sugerido, revenda (só preço + custo máximo de compra), avisos de 2.4, premissa de 2.3. Sem a seção de receita (vem na E2: um aviso "receita sugerida na próxima etapa" não aparece — a seção simplesmente não existe).
4. `Alertas.jsx`: mostrar `a.impacto` ("R$ 3,2 mil a menos de margem no período") e tratar `acao.produtoId` (abre o modal; callback `onAbrirProduto` vindo da tela).
5. Rótulos: `PorQueSituacao.jsx:72,80` e `TabelaClientes.jsx:37,50` — trocar "MC %" por "Margem do produto (preço − custo)" / "Margem do cliente (antes de imposto e despesas)" para não haver três "MC %" diferentes na mesma tela (só texto).
6. `cd frontend && npm run build`.

**Manual/Luke (mesma entrega):** `backend/manuais/abas/indicadores-gestao.md` — reescrever o item 7 (tabela de produtos: colunas, régua nova, fim da "MC mínima", filtro, "Como chegar"), a seção Metas (a meta de MC também é o alvo dos produtos; gravar muda o cartão e o alerta), "Como ler cada indicador" (acrescentar "MC do produto" e "Margem do produto (preço − custo)"), "Quem pode o quê". A linha `ABAS` de `copilotoService.js:86` **não muda** (mesma rota e mesmas permissões).

**Riscos E1**
- Mudar a régua da coluna "MC %" **muda os números que o dono está acostumado a ver** (cai alguns pontos). Por isso o rótulo novo e a Pergunta 1.
- Gravar a meta `MC_PCT` muda semáforo do cartão e alerta global (2.6).
- `produtos()` é cacheado 60 s por `(período, reduzido, ordem)`: o alvo novo só aparece na hora porque `PUT /metas` chama `limparCache()` — **não remover** essa chamada.
- `alertas()` chama `produtos()` com `completo:true` (1019): as duas chamadas compartilham o cache; não criar uma terceira variante de chave.

**Critérios de aceite E1 (QA clica de verdade)**
1. Admin define alvo 35 → toast, cartão MC mostra "meta 35%", tabela re-classifica, alerta de MC passa a citar a meta. Recarregar a página: alvo continua (servidor). Outro usuário (completo, não admin): vê "Alvo 35%" **sem campo editável**; `PUT /metas` direto com o token dele → 403.
2. Sem meta MC cadastrada: filtro em "Todos", aviso "defina a margem alvo", nenhum produto vermelho, nenhuma contagem "abaixo".
3. Para 3 produtos (1 fabricado, 1 revenda, 1 sem ficha) recalcular a mão: `MC% = (P(1−τ−δ) − C) ÷ (P(1−τ))`; `P*` e `C*` batem com a tela; **colocar `P*` no cálculo devolve ≥ alvo e < alvo+0,02**; idem `C*`.
4. Casos de dado faltando de 2.4: um produto sem custo, um com preço 0 (só bonificação não entra, escolher outro caso), um com custo parcial, um `FICHA_REF` — cada um mostra o chip/aviso certo e **não** entra no "Abaixo" nem no R$.
5. `k ≤ 0,05` (alvo 80%): painel diz "inviável", nenhum NaN/Infinity/"undefined" na tela.
6. Frase-resumo e fato "N produtos abaixo / R$ a menos de margem no período" batem com a soma da tabela; clicar no fato rola/filtra para Abaixo do alvo.
7. Conciliação: nota de rodapé presente; período sem devolução ≤ 0,5% de diferença.
8. Visão "Gerente de produção" (admin trocando; e usuário só com `Pode_Ver_Indicadores_Producao`): resposta de `/produtos` **sem** `margem`/`margemAlvo`/`precoMedio`; tela idêntica à de hoje; `GET …/caminho-margem` (E2) → 403.
9. Mobile 375 px (cards, filtro, modal em folha de baixo, botões ≥ 44 px, sem scroll horizontal, Luke não cobre botão) e desktop 1366.
10. Selo "Tendência" ainda abre `PorQueSituacao` e `CausasNivel2` normalmente.
11. Build do frontend passa; `node --test backend/tests/indicadoresMargemAlvo.test.js` passa.

### E2 — Receita sugerida ingrediente por ingrediente + impressão
**dev-backend**
1. `indicadoresMargemFichaService.js` (3.2) + `GET /api/indicadores-gestao/produtos/:produtoId/caminho-margem?de&ate` em `routes/indicadoresGestao.js` (logo após a rota `…/causas`, linha ~72): `exigir('completo')`; a rota precisa conhecer `pcp.receitas` — estender `exigir` para guardar `req._perms = perms` (hoje só guarda `admin/completo/producao`, linhas 28-31) e calcular `podeReceita = perms.admin || !!perms.pcp?.receitas` (cópia literal de `pcpReceitaRoutes.js:11-13`). 404 se produto não existe (padrão `causasProduto`, linha 1087-1088); 400 período inválido (`resolverPeriodo`).
2. O endpoint reaproveita as MESMAS contas de `produtos()` (extrair para uma função interna `linhaDeProduto(periodo, produtoId)` — **não duplicar fórmula**).
3. Testes (`node:test`): para TODAS as fichas vigentes do banco local, `Σ folhas = custoFicha` (tolerância 0,0001); caso SUB sem receita com `custoUnitario`; caso ciclo; caso `FICHA_REF` × fator; folha sem preço.
**dev-frontend**
1. Seção "Receita sugerida" no `ComoChegarModal.jsx` (tabela desktop com grupos SUB e checkbox por folha; no mobile vira cartões com checkbox de 44 px), `utils/receitaSugerida.js` (3.2), totais "Hoje × Sugerido", avisos (corte > 15%, inviável, sub compartilhado "também usado em X, Y — mudar a massa muda todos", `FICHA_REF`, `fichaDesatualizada`, ficha com insumo sem preço), "libera por padrão" conforme `travadoPadrao`, escolhas salvas por usuário.
2. `utils/imprimirReceitaSugerida.js` (HTML + estilos) chamando `imprimirNaPagina` direto do `onClick`; botão **Imprimir receita sugerida** (primário, rodapé preso).
3. Permissão: seção/botão só com `podeVerReceita = !!user?.permissoes?.admin || !!user?.permissoes?.pcp?.receitas` **e** `completo`; senão mensagem + ficha bloqueada.
4. Build.
**Manual/Luke:** item novo "Como chegar na margem alvo" no `indicadores-gestao.md` (todas as funções: mistura, travados, impressão, o que a folha NÃO mostra, simulação não grava nada); frase em `docs/regras`? **não** — nenhuma regra nova de projeto.
**Novidade (uma só, no fim da E2, cobrindo E1+E2):** `frontend/public/novidade-margem-alvo.html` (mockups das telas com legendas numeradas, accordions abertos, OG sem imagem, **sem** botão "Abrir o app") + entrada no topo de `frontend/public/novidades.json` com `"soAdmin": true` (a tela é do dono/administrador; sem isso o Luke pula para o time todo e a maioria não acessa) + texto pronto para o WhatsApp. Se o dono quiser anunciar a E1 antes, fazer uma página curta separada.

**Critérios de aceite E2**
1. Em 3 produtos fabricados (um com sub-receita de massa/recheio, um `FICHA_REF`, um só com ingredientes diretos): o total "Hoje" da tabela da receita **= `custoFichaUn` da linha da tabela** (centavo a centavo); o total "Sugerido" **= `custoIdeal` do cartão "Na receita"** (±0,01) para mistura 0%; mexendo a régua o total acompanha `C_s`.
2. Desmarcar ingredientes recalcula na hora e o % de corte sobe; liberar só um item de peso mínimo → "inviável" (nenhum corte negativo, nenhum NaN).
3. Embalagem (`EMB`), item sem preço e item < 5% de peso nascem travados com o motivo visível; recarregar a tela mantém o que o usuário mudou **só nesse produto**.
4. Sub-receita usada em outro produto mostra o aviso com os nomes dos outros produtos.
5. Imprimir (computador): a folha sai limpa (sem o app atrás), **sem nenhum valor em R$/preço/margem**, com o selo "SIMULAÇÃO". Imprimir duas vezes seguidas; cancelar a impressão e voltar ao app; no iPad real (pendência declarada se não der).
6. Usuário completo **sem** `pcp.receitas`: `GET …/caminho-margem` volta `ficha:null, fichaBloqueada:true` e a tela mostra só preço/custo; admin vê tudo; usuário só-produção → 403.
7. Nenhuma gravação: conferir no banco que `receitas`, `receita_itens`, `produtos` (preço) e `indicadores_metas` (exceto o alvo, só na E1) não mudaram após usar a tela.
8. Mobile 375 px: tabela da receita em cartões, checkbox 44 px, rodapé preso, impressão disponível.

### E3 (fica para depois — a porta está aberta)
- Alvo por categoria/produto: tabela nova `indicadores_metas_produto` (ou chave composta `indicador + escopoId` em `indicadores_metas`) com precedência produto > categoria > geral; `margem.alvoPct` já é um campo **por linha**, então o front não muda.
- Marca "não mexer na simulação" no cadastro do insumo (campo aditivo em `ItemPcp`) se a Pergunta 2 for "sim".
- R$ nos alertas de insumo (peso no CPV × variação).
- Mostrar o efeito nos outros produtos que dividem a mesma massa.

---

## 5. Riscos transversais e o que NÃO fazer
1. **Não mudar `mcPct`/`mcUn`/`markup`/`custoVariavelUn`** nem tirar campo de resposta: `PorQueSituacao.jsx`/`CausasNivel2.jsx` e o mock dependem. Só acrescentar.
2. **Não reimplementar a fórmula no front** além da interpolação linear; usar `precoNecessario`, `custoIdeal`, `k` do servidor. Duas contas = dois números diferentes na tela.
3. **Não usar `explodirFicha` para a receita sugerida** (descarta SUB sem ficha e não guarda a árvore) e **não alterá-la** (alimenta peso no CPV, consumo/estoque e `causasProduto`).
4. **Não usar o resolver "último preço pago"** na receita: tem que ser `resolverAtual`, senão não bate com `custoFichaUn` da tabela.
5. **Não gravar preço nem ficha**; nenhum botão "aplicar". Nenhum `$transaction` novo (só leitura) — o único gravar é `PUT /metas` já existente (que já usa timeout 20000/maxWait 10000).
6. **Não salvar o alvo a cada tecla** (cada PUT cria versão no histórico) e **não deixar o não-admin editar** (servidor já barra; o campo some no front).
7. **Não mandar dinheiro na folha impressa** e não imprimir por `window.open`/iframe/cópia da função.
8. **Não persistir** em `useFiltrosSalvos` texto digitado, slider, mistura, datas absolutas.
9. **Não quebrar a visão "Gerente de produção"**: o ramo `reduzido` de `produtos()` e a rota de `alertas()` com `foco=producao`/`completo=false` não podem receber campo financeiro novo; QA compara o JSON antes/depois com um usuário só-produção.
10. **Não escrever número sem checar `temValor`** (regra "undefined" visível); `—` para ausente.
11. **Produto inativo** continua fora da lista (linha 697) mas dentro da conciliação; documentar na nota de rodapé.
12. Local ≠ produção: o banco local (`hardt_local`) tem poucos dados (testei: 4 produtos no mês, todos `SEM_CLASSE`) — o QA precisa de dados com ficha. Usar o dump de 15 min (`reference_consultar_prod_pelo_dump_15min`) em banco **local** para provar a conciliação; nunca testar gravando em produção. O backend só lê (sem upload/arquivo/env), então não cai na regra "provar atravessando deploy", mas o QA da E2 faz **um** teste pós-deploy em produção (somente leitura) de `/caminho-margem` e da impressão no iPad.
13. Deploy: backend **antes** do front (o front tolera a ausência dos campos); `lazyComRetry`/`sw.js`/PWA não mudam (nenhuma rota nova no `App.jsx`). Avisar o dono para fechar e reabrir o app só se mexerem em `imprimirNaPagina.js` (não vai mexer).

## 6. O que o revisor confere (checklist)
- Diff não remove campo de resposta; `margem*` só no ramo `!reduzido`; nenhuma query nova dentro de loop por produto (carregar em lote como o resto do arquivo).
- Fórmulas de 2.3 idênticas no teste unitário, no serviço e na doc; arredondamento (preço ↑, custo ↓).
- `exigir('completo')` na rota nova; `podeReceita` copiado de `pcpReceitaRoutes.js:11-13`; front usa a mesma expressão; `PUT /metas` não alterado.
- `imprimirNaPagina` importado (sem cópia local); sem `window.open`; sem R$ no HTML impresso; `escaparHtml` nos nomes.
- Nenhum `React.lazy`, nenhum `<select>` nativo, nenhum azul legado, `rounded-full` nos botões; todo `grid` com `gap`; todo input numérico com `inputMode`.
- `useFiltrosSalvos` com default para o campo novo; `CampoMargemMinima` e a chave `indicadores:margemMinima` removidas sem sobra.
- Manual atualizado (item 7, Metas, Como ler, Quem pode) e `README`/`ABAS` conferidos.

## 7. Dúvidas que só o dono responde (máx. 3)
1. **A margem da tabela vai cair alguns pontos — pode?** Hoje a coluna "MC %" por produto é só "preço menos custo". A nova desconta também imposto e as despesas variáveis (comissão, frete, boleto), igual ao cartão lá de cima — é o único jeito de "35%" querer dizer a mesma coisa nos dois lugares. A conta antiga continua disponível dentro do detalhe do produto. Obs.: ao gravar a margem alvo (a mesma meta "Margem de contribuição" de Metas), o cartão de cima e o alerta de MC também passam a se comparar com ela em vez da média dos 3 meses. Pode ser assim?
2. **Quem é "tempero" que não pode mexer?** O cadastro não tem essa marca. Começo travando embalagem, ingrediente sem preço e ingrediente que pesa menos de 5% do custo da receita; você destrava na tela quando quiser (a tela lembra por produto). Prefere isso ou quer uma marca "não mexer" no cadastro de cada insumo?
3. **Massa e recheio que vão em vários produtos:** a simulação mostra o corte só no produto aberto, com um aviso "também é usado em X e Y". Está bom, ou quer já ver o efeito nos outros produtos?

## 8. Porte
**Grande** (financeiro, permissões, ficha técnica, impressão). Equipe completa por fatia: arquiteto (este plano) → `dev-backend` → `dev-frontend` → `qa-testador` + `revisor-codigo` → `gerente-entrega`. E1 ≈ médio-grande (backend leve, front pesado); E2 ≈ grande (serviço de árvore + modal + impressão).

---

## DECISÕES DO DONO — 06/12/2026 (valem sobre o que estiver acima; afetam a E2)

1. **Só a primeira composição.** Se a ficha do produto usa massa e recheio (sub-receitas), a receita sugerida NÃO desce a cadeia: mostra as linhas da ficha do próprio produto ("Massa −x%", "Recheio −x%", ingredientes diretos −x%). Não abrir os ingredientes de dentro da massa/recheio.
2. **Corte sempre proporcional.** O mesmo percentual em todas as linhas que não são embalagem, "para não mudar o modelo do produto". Consequência (interpretação do gerente de projeto): saem os checkboxes "pode mexer" e a trava de "menos de 5% do custo" — tempero reduz junto, na mesma proporção.
3. **Embalagem nunca muda.** Linha de embalagem fica sempre travada e fora do corte.
4. **Se o cadastro não distinguir embalagem, corrigir o cadastro** (palavras do dono: "temos que ajustar isso"). Antes de codificar a E2: medir em produção (dump de 15 min) quantos itens de ficha são embalagem de fato mas não estão como `ItemPcp.tipo = EMB`, e listar para o dono acertar.
5. Com a regra 1, o aviso "também usado em X e Y" deixa de ser necessário na tela (a sub-receita não é alterada, só a quantidade dela neste produto).

6. **APROVADO pelo dono em 06/12 ("pode, usa a mesma conta do cartão"):** a coluna "MC %" da tabela passa a usar a régua completa do cartão (desconta imposto e despesas variáveis). A conta antiga fica no detalhe como "Margem do produto (preço − custo)". O alvo é a meta MC_PCT do botão Metas; o "MC mínima" por navegador sai.
