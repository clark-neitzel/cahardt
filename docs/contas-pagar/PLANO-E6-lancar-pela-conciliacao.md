# E6 — Lançar pela conciliação · plano do arquiteto (01/12/2026)

Escopo: achados G1, G2, G3, G4, G6, G7, G11 (+ G5) de `achados.md` (seção G). Telas aprovadas: `proposta.html`, aba 5.
Financeiro → equipe completa. Linhas citadas são de origin/main em 01/12 (597ee83f); confira no código atual.

## Decisões do dono
Lançar despesa pelo extrato já concilia na hora (1 clique, 1 transação, sem duplicar) · categoria e competência obrigatórias aqui (opcionais só no lote de tarifas) · forma sugerida pelo texto do banco (PIX nunca vira boleto; código do PIX não vai em "número da nota") · CNPJ do extrato pré-seleciona fornecedor; novo nasce com CNPJ; aviso de parecido · janela de vincular acha boleto vencido fora do mês · desfazer = uma regra: pergunta manter/estornar, motivo obrigatório, registro de quem/quando · histórico aberto.
Padrões adotados (dono não respondeu; não bloqueiam): estornar despesa nascida do extrato NÃO cancela a despesa (volta a "em aberto"); a pergunta manter/estornar vale só para SAÍDA (débito). Crédito/receber não muda (processo protegido).

## Não colidir
- Trabalho alheio NÃO commitado em ~/Projetos/CA-Hardt: `ContasPagarPage.jsx`, `fornecedorPessoaService.js`, `backend/index.js`, manuais. **Não editar `fornecedorPessoaService.js` nem `ContasPagarPage.jsx`.**
- Código novo de tela em ARQUIVOS NOVOS; na `ConciliacaoBancariaPage.jsx` só edições mínimas.
- **Sem mudança de schema. Sem índice único novo** (já há duplicatas em produção; um unique derrubaria o `prisma db push`).

## Backend
`backend/services/conciliacaoBancariaService.js`
1. `sugerirFormaPagamento(textoBanco)` exportada, fonte única: `pix|cobran[çc]a` → PIX_PAGAMENTO_INSTANTANEO; `\bted\b|\bdoc\b|transfer` → TRANSFERENCIA_BANCARIA; `tit|compe|boleto` → BOLETO_BANCARIO; sem match → null (forma fica vazia e obrigatória). Usar `textoDoBanco(l)` e `trnType`.
2. `pistasDeDebito` (~897-985): só ACRESCENTAR `fornecedorDoDocumentoId`, `formaSugerida`, `documentoValido` (DV conferido com `validarDoc` de `utils/documento` — `extrairDocumento` aceita qualquer 14 dígitos e o código do PIX gera CNPJ falso).
3. Reescrever `criarDespesaDoLancamento` (~3647-3740) como lançar-e-conciliar. Novos parâmetros `fornecedorNovoDocumento`, `documentoBanco` (default `checkNum||refNum`). `competencia` e categoria obrigatórias aqui (NÃO mexer em `criarDespesasLoteEConciliar`). `numeroNota` só o que o usuário digitar; código do PIX vai na `observacao` da baixa ("Doc. do banco: …"). Gravar `statusEnvioCA: 'NAO_ENVIAR'` em conta, baixa e fornecedor novo. Mensagem com `brl()`.
   Transação `{ timeout: 20000, maxWait: 10000 }`, só banco, nesta ordem:
   a) `_travarLinha(tx, lancamentoId)` (SELECT … FOR UPDATE);
   b) reler a linha DENTRO da tx; se `status !== 'PENDENTE'` ou `tipo !== 'DEBITO'` → 409 `LINHA_JA_TRATADA`;
   c) fornecedor: se novo com documento válido → `pg_advisory_xact_lock(hashtext('fornecedor-doc:'+doc))` (MESMA chave de `fornecedorPessoaService`), procurar por documento normalizado e reaproveitar; senão cria (helper pequeno dentro deste service — não exportar nada do service alheio);
   d) conta + parcela + baixa + `recalcularParcelaEConta`;
   e) `updateMany where {id, status:'PENDENTE'}` → CONCILIADO com `conciliadoPorId`, `conciliadoEm`, `pagamentoParcelaPagarId`; `count === 0` → erro (rollback de tudo).
   Resolver `categoriaCaId`/`idPorNome` ANTES da tx. `_audit` (`LANCAR_E_CONCILIAR`) FORA da tx.
4. `desfazer({ lancamentoId, user, acao, motivo })`: ramo novo (antes do `updateMany` genérico) para linha CONCILIADO, DEBITO, com `pagamentoParcelaPagarId`, sem grupo. Demais ramos intocados (ordem dos `if` preservada). `_desfazerParciais`: só acrescentar `motivo` no `_audit`.
   - `MANTER_BAIXA` (ou `acao` ausente = compatibilidade com PWA velho/agente): efeito de hoje + audit com quem/quando/motivo (ou "sem escolha").
   - `ESTORNAR_BAIXA`: tx com timeout; travar `parcelas_pagar … FOR UPDATE` PRIMEIRO, depois a linha (mesma ordem de `desfazerTitulo`/`conciliarVarios` — não inverter); reler e exigir CONCILIADO com o mesmo pagamento (senão 409 "a linha mudou, recarregue"); linha → PENDENTE; `pagamentoParcelaPagar.updateMany where {id, estornado:false}` marcando estornado/estornadoEm/estornadoPorId (`count === 0` = já estornada: só soltar e dizer); `recalcularParcelaEConta`; NÃO chamar `desconciliarPorBaixa`. Recusar se `origem !== 'MANUAL'` (baixa importada do CA). `_audit` (`CONCILIACAO_DESFEITA`) fora.
5. `desfazerInfo(lancamentoId)`.
`backend/routes/conciliacaoBancaria.js` (mesmo `checkAcesso`): `POST /:id/criar-despesa` repassa campos novos; `POST /:id/desfazer` repassa `acao`/`motivo`; `GET /:id/desfazer-info` novo.
Textos do agente que descrevem o endpoint (ficariam falsos): `backend/config/agenteClassificacao.js` (~85, manter `semprePede`, trocar texto), `backend/services/agenteDescricaoService.js` (~212), `backend/config/agenteRotulos.js` (~100), `backend/docs/agente-token.md`, `docs/agente-classificacao-escrita.md`; ajustar `backend/tests/agenteDescricao.test.js` se conferir o texto.
Manual: `backend/manuais/abas/conciliacao-bancaria.md` (linha ~54 diz que desfazer "NÃO estorna"; seção "Cadastrar despesa" ~153).

## Contrato
`POST /api/conciliacao-bancaria/:id/criar-despesa`
body: `fornecedorId` | (`fornecedorNovo` + `fornecedorNovoDocumento?`), `descricao*`, `categoria*` (+`categoriaCaId`), `competencia*` (YYYY-MM-DD → dia 1), `metodoPagamento*`, `dataVencimento?`, `juros?`, `multa?`, `observacoes?`, `numeroNota?`, `documentoBanco?`
201: `{ message, contaPagarId, pagamentoParcelaPagarId, lancamentoId, status:'CONCILIADO', fornecedorId, fornecedorReaproveitado }`
erros: 404; 409 `{codigo:'LINHA_JA_TRATADA'}`; 400 (falta categoria/competência, documento inválido, juros+multa ≥ valor, forma inválida).
`GET /:id/desfazer-info` → `{ lancamentoId, tipo, status, regra:'ESCOLHER'|'SO_ESTORNAR'|'SIMPLES', baixas:[{ pagamentoId, contaPagarId, parcelaPagarId, valor, juros, multa, fornecedor, descricao, numeroNota, parcela, criadaPelaConciliacao, origem, podeEstornar, motivoBloqueio }] }` (ESCOLHER = débito simples; SO_ESTORNAR = parcial/rodadas; SIMPLES = crédito, ignorado, transferência).
`POST /:id/desfazer` `{ acao?:'MANTER_BAIXA'|'ESTORNAR_BAIXA', motivo? }` → `{ ok, message, estornadas }`; em débito conciliado, `acao` presente exige motivo (400).
`GET /lancamentos`: `pistas` ganha `fornecedorDoDocumentoId`, `formaSugerida`, `documentoValido` (nada renomeado).

## Frontend
1. `frontend/src/services/conciliacaoBancariaService.js`: `desfazerInfo(id)`, `desfazer(id, {acao, motivo})`.
2. NOVO `frontend/src/pages/Financeiro/LancarDespesaExtratoModal.jsx` (substitui o `DespesaModal` inline da página ~697-925): botão "Lançar e conciliar" no TOPO, Enter envia, trava de duplo clique com `useRef`; fornecedor pré-selecionado pelo CNPJ ("achado pelo CNPJ do banco"); "+ Cadastrar novo" com nome + CNPJ preenchido quando `documentoValido`, aviso "já existe um parecido" (comparação no front) com "usar este"; categoria e competência obrigatórias (atalhos Mês do pagamento / Mês anterior); forma pré-selecionada por `formaSugerida` ou vazia obrigatória; "Documento do banco" somente leitura; "Nº da nota" opcional vazio; frase "vai ficar registrado" antes de confirmar; `SelectBusca`, sem `window.confirm/prompt`.
3. NOVO `frontend/src/pages/Financeiro/DesfazerConciliacaoModal.jsx` (substitui o `window.confirm` de `desfazerLinha` ~1455): chama `desfazerInfo`; débito simples = 2 opções com motivo obrigatório ("Manter a baixa…, só soltar do extrato" / "Estornar também a baixa e reabrir"), a 2ª desabilitada com explicação se `podeEstornar=false`; parcial = só estornar; crédito = fluxo atual.
4. `ConciliarVariosModal.jsx` (~85, G6): ao abrir de uma linha, modo "da linha": `ate = data da linha + 15 dias`, `de` omitido (o backend já aceita); aviso "Mostrando vencidas em aberto + até 15 dias depois do pagamento"; só desliga quando o usuário mexer no `FiltroPeriodo`; NÃO gravar isso no `usePeriodoSalvo`.
5. `ConciliacaoBancariaPage.jsx`, mínimo: importar os 2 modais; `desfazerLinha` abre o modal; `:1434` e `:184-190` usam `l.pistas?.formaSugerida`; G5: breakpoints de cartões/tabela de `md` para `lg` (conferir 768–1180px).
6. Novidade `frontend/public/novidade-<slug>.html` + `novidades.json` (dados fictícios).

## Aceite
1. 3 chamadas simultâneas de `criar-despesa` na mesma linha: 1×201, 2×409; no banco 1 conta, 1 baixa, 1 fornecedor; linha CONCILIADO.
2. Tela: saída PIX → forma "Pix", código em "Documento do banco", nota vazia; sem categoria/competência = erro visível; um clique concilia.
3. CNPJ cadastrado pré-seleciona; não cadastrado nasce com CNPJ; 2º PIX do mesmo CNPJ reaproveita; 14 dígitos sem DV não viram CNPJ.
4. "Vários títulos" aberto de linha de 28/11 mostra boleto vencido em 28/11 sem trocar filtro.
5. Desfazer débito: 2 opções, motivo obrigatório; manter = segue Pago; estornar = volta a aberto; ambos em `audit_logs`; simultâneo não estorna duas vezes.
6. Baixa importada do CA: "Estornar" bloqueado com explicação.
7. Crédito (Pix/cartão/Asaas pay_): desfazer como hoje; `conciliacaoVinculosCruzados.test.js` e `conciliacaoCancelaAsaas.test.js` iguais.
8. 768/820/1024px sem rolagem lateral, botões visíveis; 375px ok, botão principal no topo.
9. `npm test`, `npm run build`; manual; novidade.

## Não fazer
Índice único; mudança de schema; tocar crédito/receber; audit/log/API externa dentro de transação; inverter ordem de locks; chamar o Conta Azul; código do PIX em `numeroNota`; documento sem DV; `window.confirm`.
