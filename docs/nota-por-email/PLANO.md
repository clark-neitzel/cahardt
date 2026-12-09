# Enviar nota por e-mail — plano

Porte: grande (fiscal) → dev-backend, dev-frontend, QA + revisor, gerente. Sem mudança de schema.

## Objetivo
No pedido com nota autorizada, botão "Enviar nota por e-mail", preenchido com o e-mail do cliente e editável.
Fora: envio automático na emissão, lote, NF de devolução.

## O que existe hoje
- `backend/services/focusNfeService.js:82` `enviarEmail(ref, emails)` (com `assertNaoAgente`), sem nenhum chamador.
- `backend/routes/notasFiscaisRoutes.js`: `checkVerOuDevolucao`, rota `/:id/danfe` (`:id` = NotaFiscalApp).
- `backend/services/pedidoService.js:86` `anexarNotaApp`: cada item da lista traz `notaApp {id,status,numero}` só da ref `nf-<p|h>-<pedidoId>` do ambiente atual.
- `ListaPedidos.jsx:292` `podeBaixarDanfeNota`; o modal de detalhes usa `selectedPedido` (item da lista).
- `backend/services/pedidoHistoricoService.js` monta a linha do tempo; `model AuditLog` já tem índice (entidade, entidadeId).

## Decisões
1. **Quando aparece:** `notaApp.status === 'AUTORIZADO'` + permissão. Vale venda e bonificação com nota. Processando, recusada, denegada, cancelada, especial e sem nota: não aparece. O backend confere tudo de novo.
2. **Nota antiga do Conta Azul** (`nfeChave`, sem ref na Focus). Três opções: (a) sem botão, com a linha "Nota emitida no Conta Azul: baixe a DANFE e envie pelo seu e-mail"; (b) o app enviar PDF+XML pelo SMTP próprio (`emailService.js` não anexa arquivo e depende de SMTP configurado); (c) reimportar na Focus (não há esse caminho no código/doc). **Adotado: (a).**
3. **Ambiente:** `FOCUS_NFE_AMBIENTE` escolhe URL, token e prefixo da ref. Nota de outro ambiente é recusada.
4. **Permissão:** a mesma da DANFE (`admin | Pode_Acessar_Notas_Fiscais | Pode_Fazer_Devolucao`). Rota sob `/api/notas-fiscais`, que já é bloqueio fixo para agente (`agentePoliticaPadrao.js`). Não criar sob `/api/pedidos`.
5. **E-mail digitado não é salvo no cadastro** (não há esse padrão para e-mail). Texto na janela: "Vale só para este envio".
6. **Onde:** só no modal de detalhes do pedido (computador e celular). Não no cartão da lista (já tem até 5-6 botões), nem em Devoluções, Notas Fiscais ou Atendimentos.

## Contrato
`GET /api/notas-fiscais/:id/email` → `{ nota:{id,numero,serie}, emailCadastro: string|null, envios:[{quando,quemNome,emails:[]}] }` (falha ao ler `envios` → `[]`).
`POST /api/notas-fiscais/:id/email` body `{ emails: "a@x.com; b@y.com" }` → `{ ok:true, emails:[] }`.

Validação: separar por vírgula, ponto e vírgula ou espaço; aparar; tirar repetidos (sem diferenciar maiúscula); 1 a 10; formato `algo@dominio.xx`; até 254 caracteres cada. Nota: existe, ref começa com `nf-<amb atual>-`, status `AUTORIZADO`.

**Clique repetido:** Map em memória, chave `notaId + e-mails ordenados`, marcada ANTES de chamar a Focus, vale 60 s. Erro respondido pela Focus libera; timeout/queda de rede mantém (pode ter saído). Outro destinatário passa na hora. Na tela, botão desabilitado durante o envio.

**Mensagens** (nunca repassar o status da Focus: um 401 dela desloga o usuário em `frontend/src/services/api.js:23`):

| Caso | HTTP | Texto |
|---|---|---|
| vazio | 400 | Digite pelo menos um e-mail. |
| inválido | 400 | E-mail inválido: <valor>. |
| mais de 10 | 400 | No máximo 10 e-mails por envio. |
| não autorizada / `nfe_nao_autorizada` | 400 | Só dá para enviar nota autorizada pela SEFAZ. |
| não existe | 404 | Nota não encontrada. |
| repetido | 409 | Essa nota acabou de ser enviada para esse e-mail. Espere 1 minuto. |
| timeout/rede | 502 | Não deu para confirmar o envio. Espere 1 minuto antes de tentar de novo. |
| 401/429/5xx/outros | 502 | O serviço de nota fiscal não aceitou o envio agora. Tente de novo em alguns minutos. |

Registrar no `console.error` o status e o código devolvidos pela Focus (sem token).

## Registro (quem, quando, para quem)
Depois do 2xx da Focus, em `try/catch` próprio: `auditLog.create({ acao:'NFE_EMAIL', entidade:'Pedido', entidadeId: pedidoId, detalhes: JSON.stringify({notaId,numero,emails}), usuarioId, usuarioNome: req.user.nome || req.user.login || '-' })`. Falhou o log → o envio continua com sucesso.
Linha do tempo: código novo `NFE_EMAIL_ENVIADO` (categoria `FISCAL`, onde `NOTA_FISCAL`, quem = usuário). Título "<Fulano> mandou a NF-e nº N por e-mail", detalhe com os endereços. Não escrever "entregue": a Focus só aceita o pedido e envia depois. A leitura em `carregarDados` vai em `try/catch` (como as observações; os testes usam banco falso sem `auditLog`).
Quem abre o pedido vê os endereços (mesma regra atual do histórico).

## Passos
**Backend**
1. `backend/services/notaEmailService.js` (novo): validação, trava, chamada, tradução de erro, log.
2. `notasFiscaisRoutes.js`: as 2 rotas com `checkVerOuDevolucao`.
3. `config/historicoCatalogo.js`, `pedidoHistoricoService.js`, `docs/historico-eventos.md`: evento novo (só acrescentar).
4. `tests/notaFiscalEmail.test.js` e `tests/helpers/focusFalso.js`; rodar `npm test`.
5. `manuais/abas/pedidos.md` (junto da linha da DANFE, ~37). Tabela `ABAS` não muda.

**Frontend**
6. `pages/Pedidos/EnviarNotaEmailModal.jsx` (novo): busca o GET; campo `type="text" inputMode="email" autoCapitalize="none"` (aceita vários); mostra último envio; sem e-mail no cadastro, campo vazio com aviso; erro aparece e mantém o digitado; folha inferior no celular; acima do modal de detalhes (`z-[60]`); botões pílula, 44 px.
7. `ListaPedidos.jsx`: faixa "NF-e nº N autorizada" + botão no modal (`!especial && notaApp?.status === 'AUTORIZADO' && podeBaixarDanfeNota`); dica do Conta Azul quando `!notaApp && nfeChave`; após enviar, mudar `chaveAtualizacao` da `LinhaDoTempoPedido` (~2500).
8. `public/novidade-nota-por-email.html` + topo de `public/novidades.json`; texto para o grupo. `npm run build`.

## Testar sem disparar e-mail real
O `.env` local tem token real de homologação, o banco local pode ter e-mail de cliente de verdade e a doc não garante que homologação deixe de enviar. **Nunca testar contra a Focus real no local.** Subir assim:

`FOCUS_NFE_AMBIENTE=homologacao FOCUS_NFE_TOKEN_HOMOLOGACAO=falso JWT_SECRET=teste-local-claude node -r ./tests/helpers/focusFalso.js index.js`

`focusFalso.js` troca `global.fetch` só para `*.focusnfe.com.br` (nada sai), grava cada chamada em arquivo/console e responde pelo destinatário: `naoautorizada@example.com` → 400 `nfe_nao_autorizada`; `erro@example.com` → 500; `token@example.com` → 401 HTML; `demora@example.com` → timeout; demais → 200 após 2 s. `GET /v2/nfe/*` → `processando_autorizacao`. Usar só `@example.com`. Nada disso é carregado em produção.
O `hardt_local` já tem notas `nf-h-` autorizadas (venda e bonificação) e algumas `nf-p-`.

## Riscos
- Remetente, assunto e o PDF do e-mail são os da Focus, não a DANFE com logo do app. Conferir no primeiro envio real.
- Trava em memória zera no deploy (aceitável).
- Não mexer em emissão, devolução nem no payload da nota (sem `email_destinatario`).
- Não remover o `assertNaoAgente` de `enviarEmail` (`agentePolitica.test.js:1011`).

## Critérios de aceite
1. Venda com nota autorizada: botão no modal, e-mail do cadastro preenchido; a Focus falsa recebe a ref certa e a lista de e-mails.
2. Trocar o e-mail e pôr dois: chegam os dois; o cadastro do cliente não muda.
3. Bonificação com nota autorizada: botão aparece.
4. Especial, processando, recusada, cancelada, sem nota, nota `nf-p-` no local: sem botão. Nota CA: só a dica.
5. Usuário sem as 3 permissões: sem botão e API 403 (GET e POST). Com só `Pode_Fazer_Devolucao`: funciona.
6. Vazio, inválido e 11 e-mails: mensagem certa e nenhuma chamada à Focus.
7. Duplo clique / duas requisições juntas: uma chamada só; repetir em seguida: 409; outro destinatário: passa.
8. Os 4 e-mails de erro: mensagem em português, usuário continua logado; depois de erro respondido dá para tentar de novo.
9. Linha do tempo mostra quem, quando e para quem, sem reabrir o pedido. Com `auditLog` forçado a falhar (teste automático), o envio responde sucesso.
10. 375 px sem rolagem horizontal; `npm test` e `npm run build` passam.
11. Produção, após o deploy: enviar uma nota real para o e-mail do dono e conferir chegada, remetente e anexos. Só então avisar a equipe.

## Fora do escopo (dono decide)
- Atalho também no cartão da lista ou na tela Notas Fiscais.
- Enviar também a NF de devolução.
- Opção "salvar este e-mail no cadastro".
- Observação: `GET /api/pedidos/:id/danfe` (venda) hoje exige só login, sem permissão específica.
