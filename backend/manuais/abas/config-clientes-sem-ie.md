---
aba: Config — Clientes sem inscrição estadual
rota: /config/clientes-sem-ie
permissao: admin (somente administrador — igual ao servidor)
---

# Config — Clientes sem inscrição estadual (só admin)

## O que é

Tela do administrador para conferir, na SEFAZ, os **clientes CNPJ ativos que estão sem inscrição estadual (IE)** no cadastro, antes da virada para o regime normal (01/01/2027). Em regime normal o ICMS da nota é **12% para CNPJ com IE ativa** e **17% para quem não tem IE**; cliente que tem IE ativa mas está cadastrado sem IE pode ter a nota **rejeitada pela SEFAZ**.

## Como chegar

Configurações → Gerais → seção **Notas & Certificado** → atalho **"Clientes sem inscrição estadual"** (só aparece para administrador). A rota direta é `/config/clientes-sem-ie`; quem não é administrador vê "Acesso Negado".

## O que dá para fazer

- Ver quatro números no topo: CNPJs ativos sem IE, quantos aparecem com os filtros, quantos **compraram nos últimos N dias** e o **faturamento** desses clientes.
- Filtrar por **busca** (nome, CNPJ, cidade — não é lembrada), **UF** e **janela de dias** (30, 60, 90, 180 ou 365 — lembrados na próxima visita) e **ocultar quem já foi confirmado como sem inscrição**. A lista vem ordenada pelo **maior faturamento recente**; no celular cada cliente é um cartão.
- **Consultar na SEFAZ** (por cliente): usa o certificado digital já instalado e **só sugere** a inscrição e a situação. Nunca grava sozinho.
- **Gravar inscrição**: aparece quando a SEFAZ devolve uma IE **habilitada**. O servidor confere de novo na SEFAZ antes de salvar; IE não habilitada não pode ser gravada. Ao gravar, o cliente passa a contribuinte e a ação fica no histórico de auditoria. A linha fica marcada "Resolvido ✓" e some ao atualizar a lista.
- **Digitar a inscrição à mão**: só números (5 a 14 dígitos), com confirmação — não é conferida na SEFAZ e fica registrada como digitada à mão. **Cliente sem estado (UF) no cadastro só aceita a inscrição digitada à mão** (a gravação "confirmada na SEFAZ" é recusada, porque sem UF não há como consultar).
- **Consultar todos da tela**: consulta um por vez, com pausa, mostrando "Parar (n de total)". **Não grava nada.** Para sozinho se a SEFAZ falhar 3 vezes seguidas — cliente sem UF no cadastro e cliente que o servidor recusa (por exemplo, CNPJ alfanumérico) **não contam como falha da SEFAZ**: são pulados, a mensagem aparece na linha do cliente e o resumo final conta cada grupo à parte. Enquanto a rodada está em andamento, busca, UF, janela de dias e "ocultar confirmados" ficam travados (use **Parar** para liberar); sair da tela também interrompe a rodada. Quem você gravar durante a rodada continua "Resolvido ✓" e não é consultado de novo.

## O que as mensagens querem dizer

- **"SEFAZ indisponível agora, tente depois"**: a consulta não funcionou (SEFAZ fora do ar ou certificado digital não instalado). **Não** significa que o cliente não tem inscrição.
- **"Cliente sem estado no cadastro"**: o cliente está sem UF, então a SEFAZ nem foi consultada. Complete o endereço do cliente ou digite a inscrição à mão.
- **"Outra pessoa acabou de gravar a inscrição estadual deste cliente"**: outro administrador gravou antes de você; nada foi alterado e a lista é atualizada sozinha.
- **"A SEFAZ não encontrou inscrição estadual para este CNPJ"**: o cliente pode seguir como sem inscrição (17%).
- **"A SEFAZ não confirma esta IE" / "já tem inscrição gravada" / "Não consegui confirmar na SEFAZ agora"**: nada foi gravado; leia a mensagem em vermelho e tente de novo ou atualize a lista.

## Regras importantes

- CPF não tem inscrição estadual; só CNPJ aparece. CNPJ alfanumérico ainda não tem consulta automática — a tela mostra o aviso na linha e o "Consultar todos" segue para o próximo; conferir à mão.
- Acesso **somente administrador** no servidor e na tela (permissão `admin`; `configuracoes.edit` não basta).
