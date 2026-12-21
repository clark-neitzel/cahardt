---
aba: Config — Clientes sem inscrição estadual
rota: /config/clientes-sem-ie
permissao: admin (somente administrador — igual ao servidor)
---

# Config — Clientes sem inscrição estadual (só admin)

## O que é

Tela do administrador para resolver os **clientes CNPJ ativos que estão sem inscrição estadual (IE)** no cadastro. **Regra do dono (21/12/2026): todo CNPJ ou tem inscrição estadual ou é marcado como ISENTO** — o cadastro novo já não aceita CNPJ sem uma das duas coisas. Os clientes antigos que estão sem IE e sem "isento" aparecem aqui como **"Falta decidir: inscrição ou isento"**; os já marcados aparecem como **"Isento"**. Em regime normal (01/01/2027) o ICMS da nota é **12% para CNPJ com IE ativa**; para o isento vale a alíquota definida em Configurações → Notas (campo "CNPJ isento de inscrição"). Cliente que tem IE ativa mas está cadastrado sem IE pode ter a nota **rejeitada pela SEFAZ**.

## Como chegar

Configurações → Gerais → seção **Notas & Certificado** → atalho **"Clientes sem inscrição estadual"** (só aparece para administrador). A rota direta é `/config/clientes-sem-ie`; quem não é administrador vê "Acesso Negado".

## O que dá para fazer

- Ver quatro números no topo: **quantos faltam decidir**, **quantos desses compraram nos últimos N dias**, **quantos já estão marcados como isentos** e o **faturamento** dos clientes da lista.
- Filtrar por **busca** (nome, CNPJ, cidade — não é lembrada), **UF**, **janela de dias** (30, 60, 90, 180 ou 365), **"Ocultar os já marcados como isentos"** e **"Só quem comprou nos últimos N dias"** — tudo lembrado na próxima visita, menos a busca. A lista vem ordenada pelo **maior faturamento recente**; no celular cada cliente é um cartão.
- **Copiar CNPJs**: copia, um por linha, os CNPJs que **ainda faltam decidir** na lista visível (não copia os já isentos nem os que você acabou de resolver) — útil para consultar a inscrição no Sintegra.
- **Marcar como isento** (por cliente, só nos que faltam decidir): pede confirmação, **consulta a SEFAZ antes** e grava "Contribuinte Isento", com registro no histórico do cliente e na auditoria. Se a SEFAZ responder que o CNPJ **tem inscrição habilitada**, o sistema **recusa** e manda gravar a inscrição. Se a SEFAZ não responder, grava mesmo assim como decisão manual da equipe (a tela avisa "sem conferência da SEFAZ"). A linha fica "Resolvido ✓" com o selo "Isento".
- **Recusar nota de CNPJ sem inscrição** (chave liga/desliga, só admin, **nasce desligada**): ligada, a nota de um CNPJ sem inscrição e sem isento **não é emitida** (venda, bonificação e devolução). Ao ligar a tela mostra **quantos clientes que compraram na janela ainda faltam decidir** e pede confirmação. Desligada, a nota sai como sempre saiu. A trava do **cadastro** (criar/editar cliente) vale sempre, com a chave ligada ou não.
- **Consultar na SEFAZ** (por cliente): usa o certificado digital já instalado e **só sugere** a inscrição e a situação. Nunca grava sozinho.
- **Gravar inscrição**: aparece quando a SEFAZ devolve uma IE **habilitada**. O servidor confere de novo na SEFAZ antes de salvar; IE não habilitada não pode ser gravada. Ao gravar, o cliente passa a contribuinte e a ação fica no histórico de auditoria. A linha fica marcada "Resolvido ✓" e some ao atualizar a lista.
- **Digitar a inscrição à mão**: só números (5 a 14 dígitos), com confirmação — não é conferida na SEFAZ e fica registrada como digitada à mão. **Cliente sem estado (UF) no cadastro só aceita a inscrição digitada à mão** (a gravação "confirmada na SEFAZ" é recusada, porque sem UF não há como consultar).
- **Consultar todos da tela**: consulta um por vez, com pausa, mostrando "Parar (n de total)". **Não grava nada.** Para sozinho se a SEFAZ falhar 3 vezes seguidas — cliente sem UF no cadastro e cliente que o servidor recusa (por exemplo, CNPJ alfanumérico) **não contam como falha da SEFAZ**: são pulados, a mensagem aparece na linha do cliente e o resumo final conta cada grupo à parte. Enquanto a rodada está em andamento, busca, UF, janela de dias e "ocultar confirmados" ficam travados (use **Parar** para liberar); sair da tela também interrompe a rodada. Quem você gravar durante a rodada continua "Resolvido ✓" e não é consultado de novo.

## O que as mensagens querem dizer

- **"SEFAZ indisponível agora, tente depois"**: a consulta não funcionou (SEFAZ fora do ar ou certificado digital não instalado). **Não** significa que o cliente não tem inscrição.
- **"Cliente sem estado no cadastro"**: o cliente está sem UF, então a SEFAZ nem foi consultada. Complete o endereço do cliente ou digite a inscrição à mão.
- **"Outra pessoa acabou de gravar a inscrição estadual deste cliente"**: outro administrador gravou antes de você; nada foi alterado e a lista é atualizada sozinha.
- **"A SEFAZ não encontrou inscrição estadual para este CNPJ"**: se o cliente realmente não tem inscrição, use **Marcar como isento**.
- **"A SEFAZ informa que este CNPJ TEM inscrição estadual habilitada… Grave a inscrição"**: ao tentar marcar como isento, a SEFAZ achou uma inscrição; nada foi alterado. Grave a inscrição em vez de marcar como isento.
- **"Este cliente já tem inscrição estadual gravada" / "O cadastro deste cliente mudou enquanto a SEFAZ era consultada"**: nada foi alterado; a lista é atualizada.
- **"A SEFAZ não confirma esta IE" / "já tem inscrição gravada" / "Não consegui confirmar na SEFAZ agora"**: nada foi gravado; leia a mensagem em vermelho e tente de novo ou atualize a lista.

## Regras importantes

- CPF não tem inscrição estadual e não muda nada; só CNPJ aparece. Cliente antigo marcado "Não contribuinte" e sem IE conta como **"Falta decidir"** (continua funcionando como sempre, mas precisa virar inscrição ou isento). CNPJ alfanumérico ainda não tem consulta automática — a tela mostra o aviso na linha e o "Consultar todos" segue para o próximo; conferir à mão.
- Acesso **somente administrador** no servidor e na tela (permissão `admin`; `configuracoes.edit` não basta).
