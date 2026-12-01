# Correção: pedido gravado em dobro quando o envio é repetido

Porte: médio. Pasta de trabalho: `~/Projetos/CA-Hardt-wt-reenvio` (branch `fix/pedido-reenvio`, base `origin/main`).
Ninguém commita nem faz `git add` (há outras sessões no mesmo repositório).

## Caso real (30/11/2026)
Pedidos #4367 (12:16:36) e #4368 (12:16:49): mesmo vendedor, cliente, data de entrega, 8 itens idênticos, leituras de GPS diferentes.
Hoje: a trava `savingRef` só vale na mesma tela enquanto espera resposta; o aviso de duplicata só consulta quando cliente/data mudam;
`POST /api/pedidos` não tem checagem de repetição.

## Regra nova
`POST /api/pedidos` que repete um pedido recém-criado **não grava outro**: devolve o existente com `200` e `jaExistia: true`.

É repetição quando TODAS valem:
- criado há no máximo 10 minutos, mesmo `usuarioLancamentoId` (sempre o de `req.user`), mesmo cliente;
- não cancelado e não `EXCLUIDO`;
- mesmo grupo de status: pedido novo `ENVIAR` casa com existente `ENVIAR`/`SINCRONIZANDO`/`RECEBIDO`; novo `ABERTO` casa só com `ABERTO`;
- mesmos: vendedor, dia de entrega, hora de entrega, especial, bonificação, "com nota" da bonificação, condição de pagamento, frete, canal de origem;
- mesmos itens (produto + quantidade + valor, comparados na precisão do banco, independente da ordem);
- mesma observação, ignorando as linhas que o SERVIDOR acrescenta ("[Fulano se responsabiliza ... em atraso]" e "[Fulano responsável — venda à vista ... em atraso]");
- o id do existente NÃO está em `duplicatasVistas` (lista do corpo: pedidos que a pessoa viu no aviso "Pedido duplicado" e confirmou).

Qualquer diferença → grava normalmente (comportamento de hoje). Na dúvida, não bloquear venda.

## Backend (dev-backend)
1. Lógica num serviço próprio (`backend/services/pedidoReenvioService.js`), com teste de script para a comparação.
2. `pedidoController.criar`: checar logo no começo (depois das checagens de permissão), ANTES de estoque/inadimplência/horário/GPS —
   senão o reenvio leva "Estoque insuficiente" por causa do próprio primeiro pedido. No reenvio: sem WhatsApp, sem recálculo.
3. Corrida (dois envios ainda em andamento): dentro da `$transaction` de `pedidoService.criar`, antes de qualquer escrita,
   `tx.$executeRaw` com `pg_advisory_xact_lock(hashtext(...clienteId))` e checar de novo. Só quando o chamador é o controller
   (sinal interno que o controller define sempre, sobrescrevendo o que vier do corpo). Kit Festa e Congelados não mudam.
4. Falha na própria checagem não derruba a venda (log e segue) — atenção: erro de SQL dentro da transação a aborta, tratar de acordo.
5. Sem mudança de schema.

## Frontend (dev-frontend) — `NovoPedido.jsx`
1. Só ao CRIAR: enviar `duplicatasVistas` = ids de `pedidosDuplicados` quando `duplicataConfirmadaRef.current`; senão `[]`.
2. Resposta com `jaExistia`: avisar "Esse pedido já tinha sido enviado (nº N). Nada foi gravado em dobro." ("salvo" se ABERTO; sem número se não houver;
   usar a numeração do app: ZZ#, BN#, #), limpar o rascunho e ir para a lista destacando o pedido.
3. Criação que falha SEM resposta do servidor (`!error.response`): "Não recebemos a confirmação. Envie de novo sem alterar nada: se o pedido já chegou, não duplica."
4. Manual `backend/manuais/abas/pedidos.md`; página `frontend/public/novidade-pedido-sem-duplicar.html` + topo de `frontend/public/novidades.json`
   (regras no CLAUDE.md, seção de anúncio; data 30/11/2026).
5. `npm run build`.

## Critérios de aceite
- A. Mesmo corpo enviado 2× em sequência → 1 pedido, 1 conta a receber, 2ª resposta `200 jaExistia`.
- B. Dois envios simultâneos → 1 pedido.
- C. Na tela: resposta do 1º envio perdida (servidor grava, navegador recebe erro) → toca enviar de novo → aviso de "já enviado", lista com 1 pedido.
- D. Na tela: repetição consciente (aviso "Pedido duplicado" confirmado) → grava o 2º.
- E. Quantidade, item, data, condição ou observação diferente → grava novo.
- F. Cliente em atraso (observação acrescentada pelo servidor) → reenvio reconhecido.
- G. Primeiro pedido cancelado → reenvio grava novo.
- H. Vendedor com bloqueio de estoque: reenvio não dá "Estoque insuficiente".
- I. Especial e bonificação: numeração não pula nem duplica no reenvio.
- J. Celular 375px: avisos legíveis, sem scroll horizontal.

## Rodada de correção (após QA e revisão: ambos aprovaram com ressalvas)

Backend
- R1. `pedidoService.criar`: no `catch` da checagem dentro da transação, antes de `gravar(null)`, chamar a busca de repetição FORA da transação
  (try/catch próprio); se achar, devolver com `jaExistia`. Falha nessa busca → grava (não bloquear venda).

Frontend
- R2. Aviso "não recebemos a confirmação" também para resposta 502/503/504 (só criação).
- R3. O aviso cobre o botão Salvar (desktop e 375px) e engole o toque. Com o aviso na tela, "Salvar" e "Fechar pedido" têm de continuar clicáveis (provar com elementFromPoint).
- R4 (critério K). Sair/recarregar após resposta perdida → voltar → confirmar o aviso "Pedido duplicado" NÃO pode gravar o 2º.
  Solução: chave própria no localStorage (envio pendente: quando, cliente, data de entrega, Salvar/Enviar, `duplicatasVistas` usadas na 1ª tentativa),
  gravada ANTES do POST de criação; apagada em resposta definitiva (2xx ou 4xx); mantida sem resposta ou 5xx; vale 10 minutos.
  Havendo pendente do mesmo cliente + data + Salvar/Enviar, a tentativa seguinte envia as `duplicatasVistas` DA PENDENTE (o que a pessoa viu antes da 1ª tentativa),
  não as confirmadas agora, e não sobrescreve a pendente. Assim o servidor reconhece o próprio 1º envio. Repetição proposital sem pendente continua funcionando (critério D).
  No modal de duplicado, havendo pendente que combine, uma linha: "Um destes pode ser o pedido que você acabou de tentar enviar."
  localStorage indisponível/corrompido não pode quebrar o envio.
- R5. Novidade: a Tela 2 mostra "(#1234)" em pedido normal (na criação não há número) — tirar; atualizar novidade e manual com o comportamento de R4.

Fora do escopo (não mexer, decisão do dono): aviso laranja dentro do formulário chama `handleSalvar(null)` e grava rascunho.

## Rodada 3 (reteste REPROVOU por D1; revisão aprovou com ressalvas) — tudo em NovoPedido.jsx
- D1. Falha sem confirmação com a tela já desmontada (pessoa saiu durante o envio): mostrar aviso global (toast) — "o pedido pode não ter sido enviado, confira a lista e envie de novo sem alterar nada". Com a tela montada segue a faixa. Outras falhas com tela desmontada continuam com o toast que já existia.
- D2. Com envio pendente que combine (cliente + data + ENVIAR), a trava de estoque DA TELA (botão "Sem estoque p/ enviar — só salvar" e popup) não pode impedir a nova tentativa: o servidor reconhece a repetição antes do estoque; se não for repetição, ele mesmo recusa. Sem pendência, trava igual a hoje.
- D3. Cada nova tentativa renova o horário (`quando`) da pendência, mantendo as `duplicatasVistas` originais.
- RV1. Troca de cliente limpa também `horaEntrega` e `valorFrete`; horário do rascunho não volta quando a data antiga é descartada. Restaurar rascunho do mesmo cliente continua restaurando os dois.
- RV2. (altera R4) Em 4xx, só apagar a pendência se ela foi criada por ESTA tentativa; se já existia antes, manter (401 ou 400 na repetição nada dizem sobre a 1ª). 2xx apaga sempre.
