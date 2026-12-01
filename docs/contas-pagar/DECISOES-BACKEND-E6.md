# E6 — decisões do backend que o contrato não fixava (01/12/2026)

## ATUALIZAÇÃO 2 (reteste do QA) — `referencia` em `GET /titulos-pagar-abertos`

- Novo parâmetro opcional **`referencia`** (`YYYY-MM-DD`): a tela manda a data da **linha do extrato**. Inválida (formato ou data que não existe, ex. `2024-02-30`) = **400** "Data de referência inválida (use AAAA-MM-DD)."; vazia = ignorada.
- **Só vale no modo sem `de`.** A lista (e o corte de 500) ordena por **|vencimento − referencia|**; empate: **vencidos (antes da referência) antes dos futuros**, depois vencimento ascendente. Corrige o caso em que `ate` (pagamento + 15 dias) fazia títulos futuros passarem na frente dos vencidos próximos do pagamento.
- **Sem `referencia`**: comportamento da ressalva D (referência = `ate`; sem `ate`, hoje). Com `de`: vencimento ascendente, `referencia` não reordena. `total`, `somaTotal`, `truncado` e o limite de 500 inalterados. Nenhum campo de resposta mudou.

## ATUALIZAÇÃO (ressalvas do revisor) — para o dev-frontend, LEIA PRIMEIRO

**A. `GET /:id/desfazer-info` ganhou 2 campos (nada foi renomeado):**
- `emGrupo: boolean` — `true` só quando a linha é item de um **grupo de conciliação** (qualquer tipo, crédito ou débito): o desfazer dissolve o grupo inteiro. **Linha conciliada por "vários títulos" (`regra: SO_ESTORNAR`) NÃO é `emGrupo`** (é rodada parcial, estorna baixas e pede motivo).
- `efeito: string` — frase pronta, verdadeira, do que o desfazer vai fazer **nesta linha** (pode mostrar como está). Casos: grupo → "O grupo inteiro será desfeito: as N linhas… voltam a pendente e nenhuma baixa de título é estornada." (+ " A despesa da tarifa criada por este lançamento será cancelada." quando o grupo gerou despesa de tarifa ainda não cancelada); vários títulos → "A(s) N baixa(s) criada(s) por esta conciliação será(ão) estornada(s)…"; débito 1↔1 → "Manter a baixa: … Estornar a baixa: …" (ou, se importada do CA, "só pode ser mantida"); ignorada → "A linha deixa de ser ignorada e volta a pendente…"; transferência → "A transferência entre contas registrada é apagada…"; crédito/outros → "A linha volta a pendente; nenhum pagamento é estornado."; pendente → "A linha já está pendente; não há nada para desfazer."
- Para escolher se pede motivo: **só `regra` `ESCOLHER` e `SO_ESTORNAR` pedem** (inalterado). `SIMPLES` (inclui `emGrupo`) não pede.

**B. `POST /:id/criar-despesa` com a assinatura da tela velha** (corpo SEM `competencia` e com `numeroNota` igual ao documento do banco da linha — `checkNum`/`refNum`) responde **400** `{ error: "Esta tela está desatualizada. Atualize o app (ícone de atualizar) e tente de novo.", codigo: "ATUALIZE_O_APP" }`. Qualquer outra falta de competência continua com a mensagem de sempre ("Informe a competência…"), sem `codigo`. A tela nova pode tratar `codigo === 'ATUALIZE_O_APP'` mostrando a mensagem como está.

**C. `formaSugerida` (pistas do débito):** PIX **só** se o texto/tipo tiver "pix". "título/tit./compe/boleto/BILL_PAYMENT/pagamento de conta" → `BOLETO_BANCARIO`; TED/DOC/transferência → `TRANSFERENCIA_BANCARIA`; "cobrança" sozinho → `null` (vazio). "DÉB.TÍTULO COBRANÇA" agora sugere boleto (antes sugeria Pix, errado).

**D. `GET /titulos-pagar-abertos` SEM `de`:** a lista (e o corte em 500) agora é ordenada pela **proximidade** do vencimento à data de referência (`ate`; sem `ate`, hoje) — os mais próximos primeiro; empate = a ordem anterior. A ordem da resposta muda nesse modo (a tela pode reordenar como quiser). Com `de`, continua por vencimento ascendente. `total`, `somaTotal`, `truncado` e o limite de 500 não mudaram.

---

Para o dev-frontend e o revisor. Nada aqui muda nome de campo do contrato.

1. **409 `LINHA_JA_TRATADA` também para linha de ENTRADA (crédito)** em `criar-despesa` (a rota só vale para saída). Mensagens diferentes, mesmo `codigo`. Linha que não existe = 404.
2. **Competência** aceita `YYYY-MM` ou `YYYY-MM-DD`; vira sempre dia 1. Mês inválido (13) = 400. `dataEmissao` da conta = a competência (mesma regra da "Nova despesa" do Contas a Pagar).
3. **Documento do fornecedor novo sem dígito verificador = 400** (não é ignorado em silêncio). A tela só deve mandar `fornecedorNovoDocumento` quando `pistas.documentoValido === true` (ou quando o usuário digitou um CPF/CNPJ que passa na validação do front). Vazio = fornecedor nasce só com o nome.
4. **Fornecedor reaproveitado** vale mesmo que o nome digitado seja outro (a chave é o documento) e mesmo se o cadastro estiver inativo ou com o documento pontuado (compara normalizado). O aviso "já existe um parecido" (por nome) é só do front.
5. **`fornecedorId` inexistente = 400** ("Fornecedor não encontrado"), em vez de erro 500 de chave estrangeira.
6. **`documentoBanco`**: se vier no corpo, vale (máx. 120 caracteres); se não, usa `checkNum || refNum` da linha. Vai só na observação da baixa ("Doc. do banco: …"), nunca em `numeroNota`.
7. **`statusEnvioCA`** da conta, da baixa e do fornecedor novo = `NAO_ENVIAR` (o código antigo gravava `ENVIAR`; o Conta Azul é somente leitura).
8. **Categoria "Sem categoria" / "Vários"** conta como vazia (400), pois não é categoria de verdade.
9. **`pistas.fornecedorDoDocumentoId`**: se houver mais de um fornecedor com o mesmo CNPJ, vale o mais antigo (nome e id da mesma linha). Mudou só o desempate: antes valia o último lido.
10. **Desfazer — `acao` ausente** (app antigo/agente) = "manter a baixa", com registro "sem escolha". Em linha conciliada por vários títulos (`SO_ESTORNAR`) a tela pode mandar só `{ motivo }` (sem `acao`): estorna as baixas e grava o motivo; `acao: 'MANTER_BAIXA'` ali é 400.
11. **Desfazer com `acao` presente exige `motivo`** (400) somente em saída conciliada (1↔1 ou por vários títulos). Em crédito/ignorada/transferência/grupo a `acao` é ignorada.
12. **Estornar baixa importada** (`origem !== 'MANUAL'`) = 400 com a explicação (mesmo texto do `motivoBloqueio` de `desfazer-info`). Quem perdeu a corrida de dois "estornar" recebe 409 "a linha mudou, recarregue" (ou 400 "Nada para desfazer" se chegou depois de tudo concluído).
13. **`desfazer-info.baixas[].valor`** = valor pago do título (sem juros/multa); `juros` e `multa` vêm separados. `parcela` = "n/total". `criadaPelaConciliacao` = a observação da baixa diz "pela conciliação bancária".
14. **Despesa nascida do extrato NÃO é cancelada ao estornar** (padrão do plano): o título volta a "em aberto" no Contas a Pagar.
15. `pistasDeDebito` passou a ser exportada pelo service só para teste.
