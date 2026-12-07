# Plano — Cadastrar receita pela conciliação (07/12/2026, porte grande)

Ler antes: `docs/regras/pix-cartao.md`, `backend.md`, `telas.md`, `novidades-e-manual.md`.

## 0. Duas travas que mandam no desenho
- **Receita avulsa nunca volta a ficar "em aberto".** Inadimplência (`inadimplenciaService.js:213-250`), régua de WhatsApp (`cobrancaService.js:203-253`), API da IA (`iaClienteService.js:337-352`) e ficha do cliente pegam conta com `pedidoId: null`. Estornar = **CANCELAR**.
- `criar-despesa` NÃO traduz "Pix" (só `toUpperCase` + valida código). Em `criar-receita`, helper que aceita código, rótulo e apelidos (Pix, Boleto, Transferência/TED, Dinheiro, Depósito, Cheque, cartões). **Não mexer em criar-despesa.**

## 1. Schema (só aditivo)
- `model CategoriaReceita { id uuid; nome @unique; entraNoResultado Boolean @default(true) @map("entra_no_resultado"); ativo Boolean @default(true); criadoEm; contasReceber ContaReceber[]; @@map("categorias_receita") }`
- `ContaReceber`: `descricao String?`, `competencia DateTime?`, `categoriaReceitaId String? @map("categoria_receita_id")` (`onDelete: Restrict`), `@@index([categoriaReceitaId])`, `@@index([origem, competencia])`.
- Valor novo de `origem`: `RECEITA_AVULSA`. Não reaproveitar `CategoriaDespesa`.
- Seed `categoriaReceitaService.garantirSeed()` (`createMany skipDuplicates`) no boot (try/catch) e em `opcoesReceita`:
  - "Ressarcimentos e Indenizações" → `entraNoResultado: true`
  - "Recebimento de Saldo Anterior (sistema antigo)" → `entraNoResultado: false` (informativo; **decidido pelo dono em 07/12: não somar no lucro**)

## 2. Contrato da API
`GET /api/conciliacao-bancaria/opcoes-receita` → `{ clientes:[{id,nome,nomeFantasia,documento,ativo}], categorias:[{id,nome,entraNoResultado}], metodosPagamento:[{value,label}] }` (`id` = Cliente.UUID; inclui inativos).

`POST /api/conciliacao-bancaria/:id/criar-receita`
- Corpo: `{ clienteId*, descricao* (histórico), categoriaReceitaId*, competencia* "YYYY-MM"|"YYYY-MM-DD", metodoPagamento*, observacoes?, documentoBanco? }`
- Data, valor e conta vêm SEMPRE da linha.
- 201 `{ message, contaReceberId, parcelaId, pagamentoParcelaId, lancamentoId, status:'CONCILIADO', clienteId }`
- 400 `{error}` campo/cliente/categoria inválidos · 400 `codigo:'LINHA_NAO_E_CREDITO'` · 403 · 404 · 409 `codigo:'LINHA_JA_TRATADA'` · agente: 202 `AGENTE_PEDE_AUTORIZACAO`.

`GET /:id/desfazer-info` (crédito avulso): `{ lancamentoId, tipo:'CREDITO', status, regra:'ESCOLHER', tipoBaixa:'RECEITA_AVULSA', emGrupo:false, efeito, motivoBloqueio:null, baixas:[{pagamentoId,contaReceberId,parcelaId,valor,juros:0,multa:0,cliente,descricao,categoria,criadaPelaConciliacao:true,podeEstornar:true,motivoBloqueio:null}] }`
`POST /:id/desfazer` `{acao, motivo}` → `{ok, message, estornadas}`.

Campos aditivos: contas-receber (`origem`, `descricao`, `categoriaReceita` nome|null) · DRE `outrasReceitas: { categorias:[{id,nome,entraNoResultado,valores[],total}], total:{valores,total}, totalNoResultado:{valores,total} }` · dashboard resultado `dre.outrasReceitas` (número) · contabilidade `documento.tipo:'RECEITA_AVULSA'`.

Permissão: a mesma de hoje — servidor `checkAcesso` (`admin || Pode_Acessar_Financeiro_Gerencial`). Nenhuma permissão nova.

## 3. dev-backend
1. Schema + `categoriaReceitaService.js` + seed no `index.js`.
2. `conciliacaoBancariaService.js`: `opcoesReceita`, `criarReceitaDoLancamento`.
   - Checagens: 404 → débito (400) → status (409).
   - Uma transação `{timeout:20000,maxWait:10000}`: conta (`origem RECEITA_AVULSA`) + parcela (vencimento = data da linha) + `PagamentoParcela` (`origem:'CONCILIACAO'`, conta da linha, observação "Baixa criada pela conciliação bancária (...)") + recalcular + **update da parcela com `dataPagamento: l.data`, `formaPagamento`, `contaFinanceiraCaId`, `baixadoPorId`** (`recalcularParcelaReceber` grava "agora" e não grava conta; saldo por conta lê da parcela) + conciliar a linha.
   - Concorrência igual a criar-despesa (`_travarLinha`, reler, `updateMany where status:'PENDENTE'`): 1×201, resto 409.
   - Auditoria fora da transação. Sem rede (nada de Asaas/WhatsApp). `caixaDiarioId` fica null. Reusar `_competenciaDia1`.
3. Desfazer: novo ramo (CONCILIADO + CREDITO + pagamento de conta `RECEITA_AVULSA`) antes do `deleteMany` de transferência. MANTER/sem ação: só solta. ESTORNAR (motivo obrigatório): trava parcela e linha, estorna ledger, parcela e conta **CANCELADO** (NÃO chamar `recalcularParcelaReceber`: devolveria QUITADO). `desfazerInfo` conforme contrato. Demais créditos não mudam. Descrição dos candidatos = histórico.
4. `routes/conciliacaoBancaria.js`: 2 rotas espelhando opcoes-despesa e criar-despesa.
5. Autorizações (loopback já é genérico): `config/agenteClassificacao.js` (`f('criar', { semprePede: 'cria receita JÁ RECEBIDA e já concilia a linha do extrato' })`), `config/agenteRotulos.js`, `services/agenteDescricaoService.js` (resolvedor + `SEL.categoriaReceita`), `tests/agenteDescricao.test.js`, `docs/agente-classificacao-escrita.md`, `docs/agente-token.md`.
6. DRE (`financeiroGerencialService.js`): conta avulsa não cancelada, por `competencia`, em `opcoes.outrasReceitas`; `receita.*` e margem de contribuição idênticas; `resultado = liquida − despesas + totalNoResultado`. `dashboards.js` (~800).
7. Outros leitores:
   - `contasReceber.js`: DELETE pagamento (~1445), DELETE baixa (~1517), reverter-quitacao (~1690) → avulsa estorna e **CANCELA**; reverter-cancelamento (~1638) → 400; GET devolve `descricao`/`categoriaReceita`.
   - `clienteClassificacaoService.js:91`, `cobrancaService.js`, `inadimplenciaService.js`: excluir `origem: 'RECEITA_AVULSA'`.
   - `contabilidadeRoutes.js` (~103 e ~719): tipo e descrição "Receita avulsa — categoria — cliente".
   - `financeiroGerencialService.js` extrato por conta: histórico/categoria.
8. Testes `backend/tests/conciliacaoReceita.test.js` (mock + banco real via `E6_TEST_DATABASE_URL`/`tests/helpers/e6Banco.js`): validações; "Pix"/"Boleto" viram código; QUITADA e CONCILIADA; débito 400; 409; 3 simultâneas criam 1; desfazer MANTER/sem ação/ESTORNAR; crédito de venda igual; DRE e vendas idênticas antes/depois; nenhum Pedido criado. `npm test` inteiro (testes de criar-despesa sem alteração).
9. Manuais `backend/manuais/abas/{conciliacao-bancaria,dre,contas-receber}.md` e `docs/ATUALIZACOES.md` (mudou / removido: nada / ficou igual).

## 4. dev-frontend
1. `services/conciliacaoBancariaService.js`: `opcoesReceita`, `criarReceita`.
2. `pages/Financeiro/LancarReceitaExtratoModal.jsx` (novo; padrões de `LancarDespesaExtratoModal.jsx`): cliente em `ComboBusca` (inativo marcado), demais em `SelectBusca`; se houver `lancamento.sugestoes[0]`, aviso "Conciliar com ela" + caixa "é outra receita"; clique fora não fecha; envio único; erro não limpa; botões conforme telas.md.
3. `ConciliacaoBancariaPage.jsx`: "Cadastrar receita" só em crédito pendente (~673; ligação como 1089/1959/1992).
4. `DesfazerConciliacaoModal.jsx`: textos próprios para `RECEITA_AVULSA` ("a receita é cancelada").
5. `DrePage.jsx` (bloco "Outras receitas" na matriz, linha "(+) Outras receitas" no Fixo × Variável, e no celular — a conta tem que fechar), `DashboardGeral.jsx` (~525), `ContasReceberTabela.jsx` (~1008, 1309, 2014: rótulo "Avulsa" + filtro, nunca "Especial"; confirmação de estorno avisa que cancela), `ContabilidadePage.jsx` (~54, 437).
6. `frontend/public/novidade-receita-conciliacao.html` + `novidades.json` (`soAdmin: true`). Skill impeccable. `npm run build`.

## 5. Não fazer
Pedido fictício; `aguardandoConciliacao`; preencher `caixaDiarioId`; `not` do Prisma em campo anulável; categoria digitada livre; criar cliente dentro da janela; mexer em `criarDespesaDoLancamento`, no lote ou em `/api/ia-consulta/v1`; commit, push ou merge.
