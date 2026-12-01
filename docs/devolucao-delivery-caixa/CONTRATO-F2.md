# Contrato Fases 2 e 3 (entrega do Delivery no Caixa) — o front segue ESTE texto

Backend pronto e testado no banco local (`backend/scripts/teste-delivery-no-caixa.js`). Telas
aprovadas: `preview.html`, itens c, d, e, f. Todas as rotas exigem login e respondem
`Cache-Control: no-store`. Exemplos abaixo saíram do teste (nomes trocados por "Exemplo").

Erro sempre vem como `{ "error": "texto pronto para a tela", "codigo": "..." }`. Mostre `error`;
use `codigo` só para decidir o que fazer (tabela no fim).

---

## 0. Resumo do fluxo

| Situação do pedido ao mover para "Entregue" | O que o front faz |
|---|---|
| `card.entrega.exigeRecebimento === true` (sem carga e ainda não entregue) | Passo 1 (JanelaMoverEtapa) → janela "Como o cliente pagou?" → PATCH com `recebimento` |
| `false` (em carga, ou já entregue) | PATCH como hoje, **sem** `recebimento` |

- Nada é gravado e nenhum WhatsApp sai antes do PATCH com `recebimento` dar certo.
- Mandar `recebimento` para pedido que não aceita (entrou em carga/foi entregue no meio) é **recusado** (409) — o dinheiro nunca é descartado em silêncio. Atualize o quadro.
- `semMudanca: true` na resposta = o cartão já estava em Entregue: **nada foi lançado** agora (2º clique).
- Trave o botão enquanto envia. O servidor também aceita só um.

## 1. Permissões (front = back)

| Ação | Expressão |
|---|---|
| Janela de recebimento / marcar Entregue | `minhaPermissao.podeVer && (minhaPermissao.admin \|\| minhaPermissao.etapasPermitidas.includes('ENTREGUE'))` |
| Receber **com valor a receber** | quem recebe precisa de `admin \|\| Pode_Acessar_Caixa \|\| Pode_Editar_Caixa` (o servidor responde no GET: `bloqueios`) |
| QR PIX na janela | só quando `pix.podeGerar === true` (servidor: `admin \|\| Pode_Executar_Entregas \|\| Pode_Baixar_Contas_Receber \|\| Pode_Ver_Todas_Entregas`, Asaas configurado e `falta > 0`) |
| "Lançar no caixa" (botão e GET `modo=ACERTO`) | `admin \|\| Pode_Editar_Caixa` → já vem pronto em `entrega.podeLancarNoCaixa` |
| "Desfazer entrega" | quem marcou, `admin` ou `Pode_Editar_Caixa` → já vem em `entrega.podeDesfazer`. No acerto, "quem marcou" é quem usou o botão, não quem recebeu |
| Estorno pela Auditoria | como hoje (`admin \|\| Pode_Ajustar_Entregas`) |
| **Ler** a janela (`GET …/entrega-direta`) | quem pode "Desfazer entrega" **ou** quem pode estornar pela Auditoria. O `POST …/desfazer-entrega` **não** aceita quem só estorna (403) |

Nenhuma permissão nova no `PermissoesModal`.

## 2. Campo `entrega` (cartão do quadro) e `entregaCaixa` (detalhe do pedido)

- `GET /api/delivery/pedidos` → cada cartão ganhou `entrega`.
- `GET /api/pedidos/:id` → ganhou `entregaCaixa` (mesmo formato; `null` = fora do Delivery e sem entrega).

```json
{ "etapa": "ENTREGUE", "emCarga": false, "statusEntrega": "ENTREGUE", "exigeRecebimento": false,
  "entregaDireta": { "id": "ab7b…", "origem": "DELIVERY", "usuarioId": "f3b5…", "usuarioNome": "Exemplo Atendente",
    "marcadaEm": "2026-12-01T08:03:20.277Z", "entregueEm": "2026-12-01T08:03:20.265Z",
    "lancadoPorId": null, "lancadoPorNome": null, "valorJaPago": 0 },
  "foraDoCaixa": false, "podeLancarNoCaixa": false, "podeDesfazer": true }
```

- `entregaDireta != null` → "No caixa de **usuarioNome** · dd/mm hh:mm" (`marcadaEm`) e o botão Desfazer se `podeDesfazer`.
- `foraDoCaixa === true` → "Entregue no quadro, mas fora do caixa"; botão "Lançar no caixa" se `podeLancarNoCaixa`.
- O quadro esconde pedido com devolução: para esses, o botão fica no **detalhe do pedido**.

## 3. GET /api/delivery/pedidos/:pedidoId/recebimento

Query: `modo=DELIVERY` (padrão) ou `modo=ACERTO[&usuarioId=<quem recebeu>]`.
Só leitura. Chame ao abrir a janela, depois de um PIX confirmado, ao trocar "Quem recebeu?" e depois de qualquer erro 409.

```json
{
  "modo": "DELIVERY", "exigeRecebimento": true, "podeConfirmar": true, "bloqueios": [],
  "pedido": { "id": "…", "numero": 960000, "especial": false, "bonificacao": false, "clienteNome": "Exemplo Cliente",
              "condicao": "Dinheiro", "etapa": "SAINDO", "etapaEm": "…", "statusEntrega": "PENDENTE", "emCarga": false },
  "valorPedido": 135, "valorFrete": 0, "valorDevolvido": 0,
  "jaPago": 0, "saldoAReceber": 135, "falta": 135,
  "pagoAntes": [], "linhasTravadas": [], "avisos": [],
  "caixa": { "data": "2026-12-01", "usuarioId": "…", "usuarioNome": "Exemplo Atendente", "status": "ABERTO", "temAcesso": true },
  "formas": [ { "selectId": "tabela_1000", "nome": "À vista - Dinheiro", "formaPagamentoEntregaId": null,
                "grupo": "Condições de Pagamento", "permiteVendedorResponsavel": false,
                "permiteEscritorioResponsavel": false, "exigeResponsavel": false } ],
  "formaPrevistaId": "tabela_1000",
  "vendedores": [ { "id": "…", "nome": "…" } ],
  "permiteEscolherVendedor": true,
  "pix": { "configurado": true, "podeGerar": false, "valorSugerido": 135, "avisoEspecial": null }
}
```

| Campo | Uso na tela |
|---|---|
| `podeConfirmar` | botão "Confirmar entrega" apagado quando `false` |
| `bloqueios[] {codigo,texto}` | faixa vermelha com `texto` (caixa fechado, sem acesso…) |
| `falta` | "Falta receber R$" — a soma das linhas **que a pessoa digita** tem que dar este valor (tolerância R$ 0,05) |
| `jaPago` / `valorPedido` | "Pedido R$ X · já pago R$ Y" |
| `valorFrete > 0` | "Taxa de entrega (à parte, não está nesta conta)" |
| `valorDevolvido > 0` | "Pedido R$ X − devolvido R$ Y" |
| `pagoAntes[] {forma,valor,texto,confirmadoPeloBanco}` | linhas só informativas, travadas (já pago) |
| `linhasTravadas[] {cobrancaAsaasId,formaPagamentoNome,valor,texto}` | linha travada "PIX Asaas — Confirmado pelo banco". **Não precisa mandar no PATCH**: o servidor acrescenta |
| `avisos[] {tipo,texto}` | `INFO`, `COBRANCA`, `CREDITO` — texto pronto |
| `saldoAReceber === 0` | "Já está pago": sem linhas; confirmar manda `pagamentos: []` |
| `caixa.data` | "vai para o seu caixa de hoje" — com "só dias úteis", sábado/domingo mostram a segunda |
| `pix.avisoEspecial` | quadro vermelho para especial |
| `formas` | **já filtradas** pela condição do pedido — não filtrar de novo. Nunca trazem "PIX Asaas" (entra sozinho pela linha travada) |
| `vendedores` / `permiteEscolherVendedor` | lista **final** de quem pode ficar responsável (sem usuário externo nem agente). `permiteEscolherVendedor: false` (nenhuma forma permite vendedor; `vendedores: []`) → esconder a opção "Vendedor". **Nunca** buscar lista alternativa (`/vendedores` etc.) |

Bonificação: `saldoAReceber: 0` sempre.

Exemplo "já pago":
```json
{ "saldoAReceber": 0, "falta": 0, "jaPago": 135, "linhasTravadas": [], "podeConfirmar": true,
  "pagoAntes": [ { "forma": "Boleto Asaas", "valor": 135, "texto": "Confirmado pelo banco", "confirmadoPeloBanco": true } ] }
```

No `modo=ACERTO`: vem também `recebedores: [{ id, nome, temAcessoCaixa, statusCaixa }]`. Sem `usuarioId`,
`podeConfirmar` é `false`, `bloqueios` vazio (nem dos recebedores) e `caixa.usuarioId` é `null`.
`pedido.etapaEm` é a data antiga ("entregue em dd/mm").

## 4. Linhas de pagamento (PATCH e lançar no caixa)

```json
{ "formaPagamentoNome": "<forma.nome>", "formaPagamentoEntregaId": "<forma.formaPagamentoEntregaId ou null>",
  "valor": 100,
  "responsavelPapel": null, "vendedorResponsavelId": null }
```

Quando `forma.exigeResponsavel`: "Quem vai cobrar este valor?" → `responsavelPapel`:
- "Eu mesmo" → `MOTORISTA` (o servidor usa quem está recebendo — no acerto, o escolhido em "Quem recebeu?"). **Padrão**, como na tela do motorista.
- "Escritório" → `ESCRITORIO`.
- "Vendedor" → `VENDEDOR` + `vendedorResponsavelId` (lista `vendedores`).

Sem papel nessas formas o servidor recusa (400).

## 5. PATCH /api/delivery/pedidos/:pedidoId/etapa

```json
{ "novaEtapa": "ENTREGUE", "avisar": true, "recebimento": { "pagamentos": [ …linhas… ] } }
```

200:
```json
{ "etapa": "ENTREGUE", "avisarCliente": true, "semMudanca": false,
  "entrega": { "registrada": true,
    "entregaDireta": { "origem": "DELIVERY", "usuarioNome": "Exemplo Atendente", "…": "…" },
    "caixa": { "data": "2026-12-01", "usuarioId": "…", "usuarioNome": "Exemplo Atendente" },
    "valorLancado": 135, "convertido": null } }
```
- `entrega: null` = só o quadro andou (em carga / já entregue).
- `convertido: { numeroNovo, numeroAntigo }` → toast "Pedido virou #N — o escritório emite a NF-e".

App antigo (sem `recebimento`): 409 `RECEBIMENTO_NECESSARIO` — "Atualize o app…".
Mover para fora de Entregue um pedido que está no caixa: 409 `USE_DESFAZER`.

## 6. POST /api/delivery/pedidos/:pedidoId/lancar-no-caixa

Botão: cartão (`entrega.podeLancarNoCaixa`) e detalhe do pedido (`entregaCaixa.podeLancarNoCaixa`).
```json
{ "usuarioId": "<quem recebeu>", "pagamentos": [ …linhas… ] }
```
200: `{ "registrada": true, "entregaDireta": { "origem": "ACERTO", "entregueEm": "2026-11-15T12:00:00.000Z", "lancadoPorNome": "Exemplo Gerente", … }, "caixa": {…}, "valorLancado": 180, "convertido": null }`

- Entra no caixa de **hoje** do escolhido; o cartão continua em Entregue; **não manda WhatsApp**.
- Botão: "Marcar como entregue" quando `saldoAReceber === 0`, senão "Lançar no caixa".
- Já pago: vale mesmo com o caixa fechado. Um pedido por vez.

## 7. Desfazer

### GET /api/delivery/pedidos/:pedidoId/entrega-direta
Só leitura: quem marcou, `admin`, `Pode_Editar_Caixa` ou `Pode_Ajustar_Entregas` (os demais: 403 `SEM_PERMISSAO`).
Para quem só tem `Pode_Ajustar_Entregas`, `podeDesfazer`/`bloqueios` valem para o **estorno da Auditoria** (mesmos bloqueios do `DELETE`; o `POST` abaixo continua 403).
`bloqueios[]` traz **todos**; o `DELETE`/`POST` recusa pelo primeiro. Usuário-agente continua barrado pela política.
```json
{ "podeDesfazer": true, "bloqueios": [], "avisos": [],
  "pedido": { "numero": 960049, "clienteNome": "Exemplo Cliente", "…": "…" },
  "entregaDireta": { "usuarioNome": "Exemplo Atendente", "…": "…" },
  "caixa": { "data": "2026-12-01", "usuarioId": "…", "usuarioNome": "Exemplo Atendente" },
  "pagamentos": [ { "forma": "Dinheiro", "valor": 100 }, { "forma": "Pix", "valor": 35 } ],
  "etapaDepois": "SAINDO", "etapaDepoisRotulo": "Saindo Entrega" }
```
- Bloqueado: `podeDesfazer:false`, `bloqueios[] {codigo, titulo, texto}` (`CAIXA_FECHADO`, `BAIXA_VIVA`, `DEVOLUCAO_ATIVA`) → tela "Não dá para desfazer".
- `etapaDepois`: `SAINDO` (marcada no Delivery) ou `ENTREGUE` (lançada pelo acerto: o cartão **continua** em Entregue, volta a "fora do caixa" — ajustar o texto da janela).
- `avisos[]` são strings (PIX continua pago; pedido virou nota).

### POST /api/delivery/pedidos/:pedidoId/desfazer-entrega
`{ "motivo": "marquei o pedido errado" }` (obrigatório) → 200 `{ "success": true, "etapa": "SAINDO", "etapaRotulo": "Saindo Entrega" }`.

## 8. Auditoria de Entregas (telas existentes precisam de ajuste)

- `GET /api/entregas/auditoria`, `/gerencial` e `/:id` ganharam `origemEntrega`, `seloEntrega`, `entregaDireta`.
  Entrega sem carga vem com **`embarque: null`** → mostrar o selo no lugar de carga/motorista
  (`AuditoriaEntregas.jsx` ~:351 e onde mais ler `embarque`). O filtro por motorista e o `entregadorId`
  já incluem quem recebeu.
- `DELETE /api/entregas/:id/estorno` numa entrega sem carga **exige motivo**:
  `api.delete(url, { data: { motivo } })` (ou `?motivo=`). Sem ele: 400 `MOTIVO_OBRIGATORIO`. Entrega de carga: igual a hoje.
- `PATCH /api/entregas/:id/editar` numa entrega sem carga: só pagamento e observação; mudar status ou itens
  devolvidos → 409 (mande `itensDevolvidos: []` ou omita); caixa fechado → 409.

## 9. Caixa — selo "Delivery / Balcão"

`GET /api/caixa/resumo` (cada item de `entregas[]`) e `GET /api/caixa/relatorio` (idem) ganharam:

```json
{ "origemEntrega": "DELIVERY", "seloEntrega": "DELIVERY / BALCÃO",
  "entregaDireta": { "origem": "DELIVERY", "usuarioNome": "…", "entregueEm": "…", "lancadoPorNome": null, "valorJaPago": 0 },
  "temDevolucao": false, "valorDevolvidoRegistrado": 0 }
```

| `origemEntrega` | Tela |
|---|---|
| `CARGA` | como hoje (`seloEntrega: null`, `entregaDireta: null`) |
| `DELIVERY` | selo `seloEntrega`; **não há `embarqueNumero`** (não imprimir "#undefined") |
| `ACERTO` | selo + "Lançado depois por **entregaDireta.lancadoPorNome** · entregue em dd/mm (`entregueEm`)" |

- "Pago antes pelo banco": `entregaDireta` presente, `pagamentos` vazio e `entregaDireta.valorJaPago > 0`.
- `temDevolucao` → selo DEV.; `valorDevolvidoRegistrado` → "Devolvido: R$ X"; DANFE pelo `notaDevolucao` de sempre. Não altera valor a prestar.
- `debitaCaixa`, `pendenteBaixaCaixa`, `quitado`: mesmos campos e mesmo uso de hoje.
- Fechar caixa pode responder 409 "Entrou ou saiu uma entrega deste caixa…": recarregar e tentar de novo.
- Imprimir o selo também em `RelatorioCaixaPrint.jsx`.

## 10. PIX QR (usar o que já existe)

Reaproveitar `pages/Motorista/Entregas/PixAsaasModal.jsx`:
`<PixAsaasModal pedido={{ id, numero, especial }} valorSugerido={falta} valorMaximo={falta} onRecebido={…} onClose={…} />`
(ele usa `POST /api/asaas/pix {pedidoId, valor, descricao}` sem `vincularParcela`, faz o acompanhamento em
`GET /api/asaas/cobrancas/:id` e reabre o QR vivo por `GET /api/asaas/pedidos/:id/pix-ativo`).

- Só abrir com `pix.podeGerar`. O texto do modal fala em "entrega"; serve.
- Em `onRecebido` **e** em `onClose`: refazer o GET de recebimento (a linha travada aparece e `falta` baixa; tire/ajuste as linhas digitadas).
- Especial: assim que o banco confirma o PIX o pedido **já vira normal** (número novo), antes de confirmar a entrega. O GET já devolve o número novo; recarregue o quadro.

## 11. Códigos de erro

| HTTP | `codigo` | Texto (resumo) | O que o front faz |
|---|---|---|---|
| 409 | `RECEBIMENTO_NECESSARIO` | Atualize o app… | mostrar |
| 409 | `RECEBIMENTO_NAO_SE_APLICA` | Entrou numa carga / já registrada; nada lançado | fechar, recarregar |
| 409 | `ENTREGA_JA_REGISTRADA` | Já foi registrada (ou o pedido mudou) | fechar, recarregar |
| 409 | `ETAPA_MUDOU` | Outra pessoa moveu | fechar, recarregar |
| 409 | `VALOR_MUDOU` | O pagamento mudou | refazer o GET, manter a janela |
| 409 | `CAIXA_FECHADO` | Caixa fechado | mostrar, manter a janela |
| 409 | `SEM_ACESSO_CAIXA` | Precisa de acesso ao Caixa | mostrar |
| 409 | `USE_DESFAZER` | Use "Desfazer entrega" | mostrar |
| 409 | `EM_CARGA`, `NAO_FATURADO`, `PEDIDO_CANCELADO`, `PEDIDO_EXCLUIDO`, `DEVOLVIDO`, `DEVOLUCAO_FINALIZADA`, `FORA_DO_DELIVERY`, `FORA_DA_ETAPA`, `RECEBIMENTO_JA_LANCADO` | texto pronto | mostrar, recarregar |
| 400 | `PAGAMENTO_INVALIDO` | conta não fecha, forma não permitida, quem cobra… | mostrar, manter a janela |
| 400 | `JA_PAGO` | já está pago | refazer o GET |
| 400 | `RECEBEDOR_INVALIDO` | escolha quem recebeu | mostrar |
| 400 | `MOTIVO_OBRIGATORIO` | diga por quê | mostrar |
| 403 | `SEM_PERMISSAO` | sem permissão | mostrar |
| 404 | `SEM_ENTREGA`, `PEDIDO_NAO_ENCONTRADO` | — | recarregar |
| 409 | `BAIXA_VIVA`, `DEVOLUCAO_ATIVA`, `ENTREGA_MUDOU` (desfazer/estorno) | texto pronto | mostrar |

Exceção herdada: no PATCH, as recusas antigas do quadro (sem permissão, cartão de pedido cancelado etc.)
continuam **400 sem `codigo`**.

## Rodada 2 (correções de QA + revisor + decisão do dono) — vale sobre o texto acima
- Cartão antigo "fora do caixa" (etapa ENTREGUE, sem carga, pedido PENDENTE, sem entrega direta viva): voltar de etapa SÓ admin || Pode_Editar_Caixa (decisão do dono). PATCH etapa responde 403 {error} com texto leigo apontando o "Lançar no caixa". O cartão traz `entrega.podeVoltar: boolean` (false nesse caso para quem não pode); o front esconde/desliga o voltar e explica.
- Forma de "responsável": o front NÃO pré-seleciona quem vai cobrar; exige escolha explícita.
- Em entrega sem carga o rótulo é "Quem recebeu" (nunca "Motorista responsável"), no Caixa, Auditoria, relatório e observação da baixa; o servidor manda o rótulo pronto se hoje manda.

### Rodada 2 — como o servidor responde

| Caso | Resposta |
|---|---|
| `PATCH …/etapa` voltando cartão antigo fora do caixa, sem `admin`/`Pode_Editar_Caixa` | 403 `{ error, codigo: "SEM_PERMISSAO" }` (texto cita "Lançar no caixa") |
| `entrega.podeVoltar` / `entregaCaixa.podeVoltar` | `false` só no caso acima; `true` nos demais (cartão já lançado no caixa continua recusando com 409 `USE_DESFAZER`) |
| Linha "PIX Asaas" digitada (PATCH etapa ou lançar no caixa), sem cobrança confirmada pelo banco | 400 `PAGAMENTO_INVALIDO` |
| `vendedorResponsavelId` de usuário externo/agente | 400 `PAGAMENTO_INVALIDO` |
| Caixa, `entregas[].pagamentos[].responsavelRotulo` em entrega sem carga, papel `MOTORISTA` | `"Quem recebeu"` (carga continua "Motorista responsável") |
| Observação da baixa de entrega sem carga | começa com `Quem recebeu (Delivery/Balcão): <nome>` |
| Auditoria (`/api/entregas/*`) | não manda rótulo pronto (como sempre): o front mostra "Quem recebeu" quando `entregaDireta != null` |
| Entrega sem carga **sem linha de pagamento** | aparece em `entregas[]` e conta em `entregasCount`/`totalEntregas`, mas não é movimento: `temMovimento` pode ser `false`, sem pílula, sem conferência, sem virada |
| `GET /api/entregas/concluidas` (painel do motorista) | só pedidos em carga |
| Pendência de baixa (`pendenteBaixaCaixa`) em entrega sem carga | regra estrita para todas: só sai com baixa do Caixa posterior à entrega, título quitado/devolvido/cancelado ou sem parcela com saldo |
