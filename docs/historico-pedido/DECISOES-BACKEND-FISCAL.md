# CORREÇÃO (12/2026) — a decisão fiscal vem do SERVIDOR; a tela NUNCA recalcula (leia primeiro)

Motivo: a tela recalculava a regra no navegador e gerou alarme falso (nota recusada em pedido cancelado, bonificação "sem nota", etc.).

## Campo NOVO `situacaoFiscal` na LISTA e no DETALHE (só adição; nada foi removido/renomeado)
- `GET /api/pedidos` (cada item, modo paginado `items[]` e modo array) e `GET /api/pedidos/:id`:
```
situacaoFiscal: {
  situacao: "AUTORIZADA" | "RECUSADA" | "PROCESSANDO" | "CANCELADA" | "SEM_NOTA" | "NAO_SE_APLICA",
  numero: number | null,        // nº da nota (autorizada)
  mensagem: string | null,      // motivo legível da SEFAZ (RECUSADA / CANCELADA)
  motivoNeutro: string | null,  // preenchido quando a nota está recusada mas NÃO é problema (pedido cancelado, devolvido por inteiro, bonificação sem nota)
  alertas: string[]             // códigos que merecem faixa/selo VERMELHO: "NFE_RECUSADA_SEM_AUTORIZADA", "FATURADO_SEM_NOTA", "FATURADO_NOTA_CANCELADA" (vazio = não alarmar)
} | null                         // null só se o servidor falhou ao calcular: trate como "sem selo"
```
- **Use SÓ isto** para selo/botão/faixa de nota: `situacao === 'RECUSADA'` ou `alertas.length` → vermelho; `NAO_SE_APLICA`/`SEM_NOTA` → sem selo; **não** olhe `notasFiscaisApp`, `nfeChave`, `cancelado`, `bonificacao` etc. para decidir. `notaApp` (lista) continua igual.
- É exatamente a mesma decisão do histórico (`resumo.situacaoFiscal` / `resumo.fiscal` / `avisos`): o código é um só (`decidirSituacaoFiscal` em `pedidoHistoricoService.js`), com teste de igualdade.
- `notasFiscaisApp` da lista/detalhe ganhou campos (`ambiente`, `atualizadoEm`, `mensagemSefaz`, e `chave` no detalhe) — só adição.

## Regras novas (valem no histórico E na lista/detalhe)
- Pedido **cancelado** (`cancelado`, `statusEnvio=EXCLUIDO` ou `situacaoCA` CANCELADO/EXCLUIDO) ou **devolvido por inteiro antes da entrega** (mesma regra do `emitirVenda`) com nota ERRO/DENEGADO → `NAO_SE_APLICA`, `fiscal.motivoNeutro` (também em `resumo.fiscal`), **sem avisos vermelhos**; o evento `NFE_REJEITADA`/`NFE_DENEGADA` continua na linha do tempo mas em **tom `aviso`**.
- **Bonificação com `nfBonificacao=false`** → `NAO_SE_APLICA` mesmo com nota ERRO antiga (idem acima).
- Pedido **FATURADO cujo nota foi CANCELADA na SEFAZ**, sem outra autorizada → `situacao: "CANCELADA"` + aviso vermelho novo `FATURADO_NOTA_CANCELADA` ("O pedido consta como FATURADO, mas a nota fiscal foi cancelada e não há outra nota autorizada."). Não vem se o próprio pedido está cancelado.
- Venda recusada de verdade (faturado/ativo, sem nota válida) continua `RECUSADA` com os dois alertas vermelhos.

## DANFE do pedido (`GET /api/pedidos/:id/danfe`)
Pedido sem nota válida (sem `nfeChave` e sem nota do app autorizada) e com nota do app ERRO/DENEGADO no ambiente atual → **400** com `{ error: "Nota fiscal recusada pela SEFAZ: <motivo>. A nota não foi emitida." }` (denegada: "denegada"), ANTES de consultar o Conta Azul. Pedido com nota válida: igual a antes.

---

# Decisões do backend — eventos FISCAIS do histórico (para o dev-frontend)

Mesma rota `GET /api/pedidos/:id/historico`, mesmo contrato da Fase 1 (nenhum campo renomeado). Só acrescentou. Fonte: `backend/services/pedidoHistoricoService.js` + `backend/config/historicoCatalogo.js`. `GET /api/pedidos/:id` NÃO mudou (não traz `mensagemSefaz`: use o histórico).

## 1. Eventos novos (`categoria: "FISCAL"`, `onde.codigo: "NOTA_FISCAL"`, rótulo "Nota fiscal")
Um grupo de eventos por registro de `notas_fiscais_app` (venda, devolução ou bonificação). **Retire do `linhaDoTempoPedido.js` o bloco "5. NF-e"** — o servidor entrega.

| código | quando | tom | observação |
|---|---|---|---|
| `NFE_ENVIADA` | `criadoEm` da nota | normal | "NF-e enviada para a SEFAZ". **Não vem** quando a nota nasceu recusada pela validação interna (mensagem "Validação Focus: …"): nesse caso nunca chegou à SEFAZ e só vem `NFE_REJEITADA` |
| `NFE_AUTORIZADA` | `atualizadoEm` | ouro | `valor` null. Título "NF-e nº X autorizada". `documentos` com DANFE/XML (ver 3) |
| `NFE_REJEITADA` | `atualizadoEm` | **vermelho** (aviso se já existe nota autorizada depois) | título "NF-e recusada pela SEFAZ" (ou "…recusada na validação — não chegou à SEFAZ"); `detalhe` = motivo legível + "A nota NÃO foi emitida." |
| `NFE_DENEGADA` | `atualizadoEm` | vermelho | idem, "denegada" |
| `NFE_CANCELADA` | `atualizadoEm` | aviso | "NF-e nº X cancelada" |
| `NFE_PROCESSANDO` | `atualizadoEm` | normal; **aviso** se parada há mais de 15 min | "aguardando resposta da SEFAZ" |

- O tipo vai no título: "NF-e", "NF-e de devolução", "NF-e de bonificação". Nota de homologação (teste) leva "(teste)" no título e **não conta** para situação/avisos.
- **O resultado SEMPRE aparece** (a regra antiga `mesmoMomento` some). `quem` = `SISTEMA` ("Sistema (automático)" no envio, "SEFAZ (retorno automático)" no resultado): o app **não guarda quem emitiu**.
- **Data do resultado**: é `atualizadoEm` do registro (última vez que a nota mudou no app), NÃO garantidamente a hora da SEFAZ. Por isso `origemDado: "DERIVADO"` nos eventos de resultado e `NFE_ENVIADA` é `REGISTRADO`. Em nota autorizada com data de resultado > 1 dia depois do envio o `detalhe` avisa que a data é a da última atualização.
- Ordem: o servidor já ordena; no mesmo instante, `NFE_ENVIADA` vem antes do resultado.
- `dados` (para o agente; a tela pode ignorar): `{ tipoNota, status, ambiente, serie, numero, chave, mensagemSefaz (original), chegouNaSefaz, notaId }`. `vinculos` não ganhou chave nova (a lista de vínculos é fixa); o id da nota está em `dados.notaId`.
- Códigos desconhecidos continuam sendo "linha genérica".

## 2. `resumo` ganhou dois campos (os 4 antigos ficam iguais)
```
resumo.situacaoFiscal: "AUTORIZADA" | "RECUSADA" | "PROCESSANDO" | "CANCELADA" | "SEM_NOTA" | "NAO_SE_APLICA"
resumo.fiscal: { numero, chave, mensagem, status, origem }   // sempre objeto; campos null quando não se aplica
```
- `AUTORIZADA` = existe nota autorizada em produção (a do app **ou** a antiga do Conta Azul: pedido com `nfeChave`/`nfeNumero` → `fiscal.origem = "CONTA_AZUL"`, `"APP"` quando vem do app). Tem prioridade sobre qualquer recusa anterior.
- `RECUSADA` = nota ERRO/DENEGADA e nenhuma autorizada (`fiscal.mensagem` = motivo legível, `fiscal.status` = `ERRO`|`DENEGADO`).
- `PROCESSANDO`; `CANCELADA` (só nota cancelada, sem outra autorizada).
- `SEM_NOTA` = nenhum registro do app e sem chave antiga. **Selo NEUTRO (cinza) ou nenhum — nunca vermelho**: pedido antigo faturado no Conta Azul sem registro no app cai aqui e não é problema.
- `NAO_SE_APLICA` = especial (não convertido) ou bonificação sem NF-e de bonificação (não mostrar selo fiscal).
- Só a nota de venda/bonificação define `situacaoFiscal`; devolução tem aviso próprio.
- Selos sugeridos: AUTORIZADA verde "Nota nº {fiscal.numero} autorizada" (sem número: "Nota autorizada"); RECUSADA vermelho "Nota recusada"; PROCESSANDO âmbar; CANCELADA cinza; resto sem selo.

## 3. `documentos` das notas (novo formato: `interno`)
Na `NFE_AUTORIZADA` (e em `NFE_CANCELADA` quando o XML existe):
```
{ tipo: "NFE_PDF", rotulo: "DANFE (PDF)", url: "/api/notas-fiscais/<id>/danfe", interno: true }
{ tipo: "NFE_XML", rotulo: "XML da nota", url: "/api/notas-fiscais/<id>/xml",   interno: true }
```
**`interno: true` = NÃO é link externo**: precisa do token. Baixe como o `NotasFiscais.jsx` faz: `api.get('/notas-fiscais/<id>/danfe', { responseType: 'blob' })` (tire o prefixo `/api` da `url` porque o axios `api` já o tem) e abra o blob. Os documentos só vêm se o usuário tem a permissão da rota (`admin` ou `Pode_Acessar_Notas_Fiscais`; DANFE aceita também `Pode_Fazer_Devolucao`; XML só as duas primeiras) — sem permissão a lista vem vazia, sem erro. Documento `url` com `interno` ausente = https externo (como antes).

## 4. `avisos` (lista `{codigo, texto}` + **campo novo `tom`: "vermelho" | "aviso"**; os avisos antigos continuam sem `tom` = trate como "aviso")
- `NFE_RECUSADA_SEM_AUTORIZADA` (**vermelho**): "A nota fiscal deste pedido foi recusada pela SEFAZ e não há nota autorizada. Motivo: …" — só quando `situacaoFiscal = RECUSADA` (venda/bonificação em produção). Faixa vermelha no TOPO do bloco.
- `FATURADO_SEM_NOTA` (**vermelho**): vem **junto** com o de cima, somente quando o pedido consta FATURADO (`situacaoCA`) e a nota está RECUSADA: "O pedido consta como FATURADO, mas não existe nota fiscal autorizada para ele." (Não vem para faturado antigo sem registro no app: sem tentativa em ERRO/DENEGADO não há aviso.) Sugestão: mostrar um só bloco vermelho com os dois textos.
- `NFE_PROCESSANDO_PARADA` (aviso): nota de venda em processamento há mais de 15 min.
- `NFE_DEVOLUCAO_RECUSADA` (aviso): NF-e de devolução em ERRO/DENEGADO (cada devolução tem seu registro); texto traz o motivo. Lembrete: a devolução continua registrada — o botão "Emitir NF de devolução" é o caminho.

## 5. `lacunas` novas (rodapé discreto)
- `NFE_REEMISSAO_SOBRESCREVE` — reemitir uma nota reaproveita o mesmo registro: a recusa anterior de uma nota depois autorizada não fica guardada.
- `NFE_QUEM_EMITIU_NAO_GUARDADO` — o app não guarda quem mandou emitir.
- `FASE_1_SO_FINANCEIRO` mudou só o TEXTO (agora fala "financeira e fiscal"); o código é o mesmo.

## 6. Onde mais a tela diz "faturado/ok" mesmo com nota recusada (levantamento para o frontend — não alterei nada lá)
O backend tem um motivo estrutural: `situacaoCA = FATURADO` pode existir sem nota autorizada do app (os 4 casos conferidos em produção), e nada na lista de Pedidos olha `notas_fiscais_app`. Procure no front: selo/filtro "Faturado" em `ListaPedidos.jsx`, o botão de DANFE (`handleDanfe` → `GET /pedidos/:id/danfe` só funciona com `nfeChave` do CA; pedido com nota do app usa `/notas-fiscais/:id/danfe`), cartão "Nota fiscal" que usa `ROTULO_NFE`. A fonte de verdade para o selo agora é `resumo.situacaoFiscal` do histórico.
