# Notas Fiscais (emissão de NF-e)

**Rota:** `/notas-fiscais` · **Menu:** Financeiro → Notas Fiscais
**Permissões:** `Pode_Acessar_Notas_Fiscais` (ver a tela, incluindo a aba Canhotos) · `Pode_Emitir_NF` (emitir/reemitir) · `Pode_Excluir_Pedido` (botão "Cancelar pedido") · `Pode_Configurar_NF` (existe no cadastro, mas **nenhuma tela usa** esta permissão hoje)

**Abas da tela:** A emitir · Emitidas · **Canhotos** · Bonificações · **Devoluções** · Todas. A emitir, Emitidas, Bonificações e Todas tratam de *emitir* a nota de venda; a aba **Canhotos** trata do *papel assinado que volta com o motorista* (seção própria no fim deste manual); a aba **Devoluções** mostra a NF-e de *devolução* (seção "Aba Devoluções" abaixo). As abas A emitir, Emitidas, Canhotos, Bonificações e Devoluções mostram a contagem do período no próprio rótulo.

**Cada aba lembra o próprio período.** As abas de emissão (A emitir · Emitidas · Todas) abrem em **Hoje**, porque emitir nota é tarefa do dia. As abas **Canhotos** e **Devoluções** abrem em **Este mês** (a de Canhotos porque o arquivo de canhotos é organizado por mês, igual à pasta física; a de Devoluções porque se confere o mês todo). O seletor de período é um só na tela — ele troca junto com a aba —, e mexer no período de uma aba **não altera** o da outra.

## Aba Devoluções (11/2026)

Mostra **todas as devoluções do período, com a nota emitida ou não** — é onde se acha "a nota daquela devolução". Abre em **Este mês** (período próprio da aba, que não mexe no das outras) e o número no rótulo "Devoluções (N)" é o total do período. Cada linha traz: nº da devolução (DEV#), pedido, cliente (com CPF/CNPJ), data, valor e a **situação da NF-e**:

- **Sem nota** (cinza) — a devolução foi registrada mas a nota não foi emitida. Se ainda não dá para emitir (por exemplo, a NF-e original da venda não foi encontrada), o motivo aparece embaixo do selo.
- **Processando** (azul) — enviada à SEFAZ; a lista atualiza sozinha a cada 10s.
- **NF 12345 · Série 1** (verde) — autorizada; botões **DANFE** e **XML**.
- **Rejeitada** (vermelho) — a SEFAZ recusou; a mensagem oficial aparece numa caixa embaixo do selo.
- **Cancelada** (vermelho) — nota cancelada.
- **Não emite** (cinza) — devolução que **nunca gera nota** (por exemplo, devolução de pedido especial ou que já tem nota antiga); o motivo vem escrito embaixo.
- Devolução **Revertida** aparece com selo cinza "Revertida" e a linha esmaecida (devolução desfeita não emite nota).

**Botão de emitir:** "Emitir NF de devolução" (sem nota) ou "Emitir novamente" (rejeitada/cancelada) só aparece quando o sistema libera a emissão **e** a pessoa tem permissão (administrador, `Pode_Emitir_NF` ou `Pode_Fazer_Devolucao`). O botão trava enquanto envia (não dá clique duplo) e a lista recarrega ao terminar; se der erro, o motivo aparece na tela.

**Filtro rápido** por situação (Todas · Sem nota · Rejeitadas · Autorizadas · Não emitem), que fica salvo para o usuário; cada chip mostra quantas devoluções do período têm aquela situação. Se o período tiver devoluções demais, um aviso amarelo pede um período menor.

A emissão **automática** ao registrar a devolução no Caixa continua igual, e **Pedidos → Devoluções** continua tendo o botão "Emitir NF de devolução" — esta aba é só uma visão geral para achar e acompanhar as notas.

## O que é

Desde 23/07/2026 a NF-e de venda é emitida **pelo próprio app**, via Focus NFe. A nota é autorizada pela SEFAZ normalmente, com a mesma numeração de sempre (série 1, continuando da última nota antiga, 84843 → 84844 em diante), os mesmos impostos (Simples Nacional) e o DANFE no layout oficial novo da Focus (desde 12/2026, ver abaixo).

## A tela (fila de emissão)

- **Cartões no topo:** Sem nota · Processando · Autorizadas · Com erro (contagens do período filtrado).
- **Filtro de período** (pílula "Hoje", com presets) e **filtro de status**: "A emitir" (sem nota + com erro + processando), "Emitidas" (autorizadas pelo app + as antigas "NF-e antiga (importada)" — o número da aba conta as duas), "Todas". Os filtros ficam salvos por usuário — a tela reabre do jeito que a pessoa deixou. Padrão: Hoje + A emitir.
- A lista mostra **todos os pedidos do período** (um mês inteiro cabe com folga). Só num período gigante (ex.: "Todo o período" com milhares de pedidos) a tela corta nos mais recentes — e nesse caso aparece um **aviso amarelo** pedindo para escolher um período menor.
- **Lista de pedidos** com cliente (badge CPF/CNPJ), valor e status da nota:
  - **Sem nota** (cinza) — ainda não emitida; botão "Emitir NF-e" (e, ao lado, **"Cancelar pedido"** para quem tem permissão de excluir pedido).
  - **⏳ Processando** (azul) — enviada, aguardando a SEFAZ (segundos); a tela atualiza sozinha a cada 10s; botão "Atualizar" força a consulta.
  - **✓ NF 84xxx** (verde) — autorizada; botões **DANFE** (PDF) e **XML**.
  - **✕ Rejeitada** (vermelho) — a SEFAZ recusou; o motivo oficial aparece embaixo, com o link **"O que fazer?"** ao lado (ver seção própria). Corrigiu a causa → clicar "Reemitir NF-e" (não duplica). Se a nota **nunca vai passar** (CNPJ baixado, por exemplo), use **"Cancelar pedido"** para tirar o pedido da fila.
  - **NF-e antiga (importada)** (cinza) — nota anterior ao app; sem ações aqui (imprime pela tela de Pedidos).

## Como emitir

1. **Uma nota:** botão "Emitir NF-e" na linha do pedido.
2. **Várias:** marcar os **checkboxes** dos pedidos desejados → botão do topo vira "Emitir selecionadas (N)". O checkbox do cabeçalho marca/desmarca todas as elegíveis.
3. **Todas:** sem nada marcado, o botão do topo é "Emitir todas (N)" — emite uma a uma, mostrando o progresso.

Quando a nota é **autorizada**, o pedido correspondente vira **FATURADO** na aba Pedidos automaticamente — e lá o botão DANFE já imprime a nota nova (o mesmo fluxo de impressão de sempre).

> **Bonificação é a exceção:** emitir a nota da BN# **não muda o status dela**. Quem manda no status da bonificação continua sendo aprovar/reverter na aba Pedidos. A bonificação também **não** vira venda, comissão, meta, conta a receber, boleto ou cobrança — com nota ou sem nota.

## Boleto automático depois do faturamento (12/2026)

Quando o **boleto automático está ligado** (quem liga é o suporte/administrador do sistema; não há botão na tela), o app faz o boleto Asaas sozinho alguns minutos depois de a NF-e de venda ser **autorizada** e já deixa o PDF original do Asaas baixado para a impressão. Sai um de cada vez, com alguns segundos de intervalo, então um lote grande de notas leva alguns minutos.

**Só ganha boleto sozinho:** pedido normal, faturado pelo app a partir do momento em que a função foi ligada, com condição de pagamento em **boleto**, com a parcela em aberto e sem nada lançado nela.

**Nunca sai sozinho** (se precisar, gere pelo botão de boleto): pedido especial ou bonificação; pedido cancelado, devolvido ou entregue em parte; pedido que já tem PIX (aberto, expirado ou pago); pedido em que o motorista, o Delivery ou o Caixa já lançou outra forma de pagamento (dinheiro, Pix, cartão, vendedor/escritório responsável); venda antiga do Conta Azul; e parcela que **já teve boleto alguma vez** — boleto que você cancelou o app **não recria**.

**Na impressão em lote**, se aparecer *"boleto ainda baixando — imprima de novo em alguns minutos"*, o PDF saiu com o que já estava pronto; imprima de novo depois que os demais entram. O botão **Gerar boletos** continua funcionando normalmente (também um por vez; num lote muito grande ele termina o pedido que começou, avisa quantos pedidos faltaram e eles continuam aparecendo como sem boleto para gerar de novo).

## Proteções automáticas (importante)

- **Nunca emite em dobro:** pedido com nota já autorizada (do app ou antiga) é bloqueado.
- **Pedido especial não aparece** na fila (não gera nota). Ele passa a aparecer quando é **convertido** em pedido normal — manualmente ou automaticamente (Pix comum na entrega / crédito confirmado no extrato do banco, desde 10/2026; cancelado, excluído ou devolvido nunca converte). A conversão só coloca o pedido na fila: **a NF-e nunca é emitida sozinha**; confira o Pix no extrato antes de emitir. **Pedido convertido de especial e ainda sem nota aparece SEMPRE na fila, no topo, mesmo que a data da venda esteja fora do período filtrado** (a tela abre em "Hoje" e ele não some). A resposta traz `convertidoDeEspecial` e `numeroEspecialOrigem` (o ZZ# de origem).
- **Bonificação (BN#)**: só aparece na fila a que foi marcada **"com nota"** por quem criou o pedido (09/2026). A marcada "sem nota" nunca entra aqui — não é o escritório que decide o que o vendedor já decidiu. A linha da bonificação vem com o selo **Bonificação** e o rótulo `BN#61`, além de **quem marcou "com nota" e quando**.
- **Bonificação ainda não aprovada** aparece na fila com o aviso *"aguardando aprovação"* e o botão de emitir recusa — aprove a BN# na aba Pedidos → Bonificação primeiro.
- **Pedido devolvido por inteiro antes da entrega não aparece** na fila nem no contador "Sem nota" (não há venda para faturar). Se ele já tinha nota autorizada, em processamento ou cancelada, continua listado. Revertida a devolução, ele volta.
- **Pedido cancelado não aparece** na fila e a emissão é recusada ("Pedido cancelado — não é possível emitir NF-e"). Vale tanto para o cancelamento feito pelo app quanto para pedidos **cancelados/excluídos antes do app** — venda que não aconteceu não gera nota.
- Nota rejeitada pode ser reenviada à vontade — a referência única na Focus impede duplicidade.
- **NF-e de bonificação (09/2026):** perfil fiscal próprio, diferente da nota de venda — natureza de operação **"Remessa em bonificacao"**, **CFOP 5910** (dentro de SC) ou **6910** (outro estado), **ICMS CSOSN 102** (sem crédito para o cliente, por isso a nota **não** traz a frase de aproveitamento de crédito), forma de pagamento **"90 – sem pagamento"** e **nenhuma fatura/duplicata**. Nas Informações Complementares sai *"MERCADORIA ENTREGUE EM BONIFICACAO - SEM COBRANCA AO DESTINATARIO."* e a referência ao `BN#`. O valor da nota é o **preço de tabela** dos itens (a SEFAZ não aceita nota zerada) — o cliente continua **não pagando nada**.

- **Venda para outro estado (interestadual):** o app ajusta a nota sozinho pela UF do cliente — usa **CFOP 6101/6102** e marca a operação como **interestadual** (dentro de SC continua 5101/5102). Para sair certa, o cliente precisa estar cadastrado com a **UF correta** e, se for contribuinte de ICMS, com a **Inscrição Estadual** preenchida. Os impostos do Simples (CSOSN 101 + crédito) e os demais campos são os mesmos da venda interna.

- **Crédito de ICMS do Simples (`pCredSN`):** o percentual que o cliente CNPJ aproveita de crédito sai da configuração em **Configurações → Emissão de NF-e — Simples Nacional** (padrão 3,82%). Ele muda conforme a faixa do Simples da empresa; quem alterar deve confirmar o valor com a contabilidade. O mesmo lugar define o **NCM padrão** (usado só quando o produto não tem NCM próprio) e os **textos legais** das Informações Complementares. Vale para a próxima nota emitida — notas já autorizadas não mudam.
- **NCM inválido (11/2026):** na NF-e de **venda e de bonificação**, se algum produto tiver NCM preenchido mas diferente de 8 dígitos, o app recusa emitir **antes de criar a nota** e mostra a lista dos produtos a corrigir (Produtos → ficha → NCM). NCM **vazio** continua usando o NCM padrão. Na **devolução** o NCM nunca trava a emissão: inválido ou vazio cai no NCM padrão

- **Informações Complementares (quadro "Dados adicionais" da DANFE, 21/12/2026):** saem **uma informação por linha** (antes ficavam tudo num parágrafo só), nesta ordem na venda: **nome fantasia do cliente em maiúsculas** (só cliente CNPJ, e só quando preenchido e diferente da razão social — a NF-e não tem campo próprio para fantasia, por isso vai aqui; a razão social continua no destinatário), `Pedido #N` numa linha, `Obs: observação do pedido` na linha de baixo (só quando houver; anotação interna nunca vai), PROMO/Cobrança quando houver. Depois vem **uma linha em branco** e embaixo os textos legais: a frase do crédito de ICMS (só CNPJ) e os textos do Simples (no regime normal, a partir de 2027, não há textos legais). Na bonificação e nas devoluções a 1ª linha também é o nome fantasia e o `Pedido #N` / `BN#N` vem logo em seguida. Se o texto for grande, a DANFE reduz a letra antes de abrir uma 2ª folha. **Notas já autorizadas não mudam** (as antigas continuam com o formato de antes).

## DANFE novo (desde 12/2026) e regime normal a partir de 01/01/2027

Em **01/01/2027** a Hardt deixa o Simples Nacional e passa ao **regime normal**. A virada é **automática pela data de emissão da própria nota** (31/12/2026 sai Simples, 01/01/2027 sai regime normal) — ninguém precisa mexer em nada nem esperar atualização.

- **DANFE novo (já em vigor, 12/2026):** o botão **DANFE** (aba Emitidas, Pedidos, impressão em lote e e-mail da nota) entrega o **PDF oficial da Focus NFe**, no layout novo da Nota Técnica 2026.010 (mostra o **regime do emitente (CRT)** no cabeçalho, o bloco **Total do IBS/CBS/IS** e, por item, **NCM + classificação (cClassTrib) + IBS/CBS**). Vale para **todas as notas emitidas pelo app — venda, devolução e bonificação, no Simples ou no regime normal — desde que essa versão foi publicada, não só a partir de 01/01/2027**. Enquanto a Hardt está no Simples, os campos de IBS/CBS aparecem **zerados** (os dados da nota são os mesmos; só o desenho mudou); em 01/01/2027 muda o imposto destacado. **Continuam no DANFE de sempre:** nota **recebida de fornecedor** e nota **antiga da era Conta Azul**. Nota **cancelada** sai com a marca **"Cancelada"**. Se a Focus estiver fora do ar no momento, o app **imprime mesmo assim com o layout antigo** e tenta a Focus de novo na próxima vez; na **impressão em lote** aparece o aviso **"N nota(s) saíram no layout antigo do DANFE (PDF da Focus indisponível) — reimprima depois"** — reimprima essas notas mais tarde. Se a Focus respondeu mas **não tem o PDF novo daquela nota**, o aviso é outro — **"N nota(s) saíram no layout antigo do DANFE (a Focus não tem o PDF novo dessas notas)"** — e reimprimir **não resolve**: fale com o suporte. Nota que já tem o PDF novo guardado no servidor abre mesmo com a Focus fora do ar.
- **Base do IBS/CBS:** exclui o ICMS (valor do item menos o ICMS do item). Vale para a venda e para a devolução espelhada.
- **CFOP:** produção própria 5101 e revenda 5102 (devolução 1201 e 1202). Venda para fora de SC e bonificação em regime normal seguem **bloqueadas** com a mensagem "aguardando orientação da contabilidade" até a contabilidade responder.
- **CEST:** no regime normal a nota **não leva CEST** (não há substituição tributária), mesmo que o produto tenha o código cadastrado. No Simples continua saindo como sempre.
- **Ajuste de alíquotas sem publicar o sistema:** quem é administrador ou tem `configuracoes.edit` ajusta as alíquotas e códigos do regime normal (ICMS, CBS, IBS estadual e municipal, redução, CST, cClassTrib, NCMs com redução, CST de PIS/Cofins na venda e na devolução e se a base do IBS/CBS exclui o ICMS) em **Configurações → Gerais → Notas & Certificado → card "NF-e a partir de 2027 — regime normal"** (detalhes em [config-gerais.md](config-gerais.md)). Vale para a próxima nota; notas já autorizadas não mudam. Não existe tela para mudar o regime — a virada é só pela data (a tela só mostra o regime em vigor e a data da virada).
- **Clientes sem inscrição estadual (só administrador):** em Configurações → Notas & Certificado há o atalho **"Clientes sem inscrição estadual"**, para decidir os CNPJs que estão sem IE no cadastro: gravar a inscrição ou marcar como isento (regra de 21/12/2026: CNPJ ou tem inscrição ou é isento; quem tem IE ativa e é emitido como "sem IE" pode ter a nota rejeitada). Detalhes em [config-gerais.md](config-gerais.md).
- **Situações em que a nota de regime normal (a partir de 01/01/2027) AINDA NÃO sai — "aguardando orientação da contabilidade":** cliente de **fora de SC**; **bonificação com nota** (e a **devolução** dela); **devolução, em 2027, de uma venda cuja nota foi emitida antes de 01/01/2027 (no Simples)** — vale para qualquer venda de 2026, não só a de dezembro; e, mais raro, **produto com NCM diferente do padrão** (hoje a classificação de IBS/CBS está definida só para o NCM 1902.20.00, e todos os produtos de venda ativos estão nele — a mensagem lista o produto, se aparecer). Nesses casos o pedido/devolução fica **registrado normalmente** (estoque e cobrança seguem), só a nota não é emitida — avise o escritório e emita depois que a contabilidade orientar. Reemitir antes disso falha de novo com a mesma mensagem.

## Nota rejeitada: o link "O que fazer?"

Toda linha **✕ Rejeitada** mostra a mensagem oficial da SEFAZ e, logo abaixo, o link **"O que fazer?"**. Ao abrir, aparece a orientação prática para aquele motivo específico: se o problema é do cadastro do cliente, do nosso cadastro, dos valores do pedido, ou se é caso de chamar o suporte. Se a SEFAZ mandar um motivo que o app ainda não conhece, aparece a orientação geral — nunca fica sem saída.

Quando o motivo tem a ver com o cadastro do cliente (documento, inscrição estadual, cliente bloqueado), aparece também o botão **"Conferir na Receita/SEFAZ"**: ele consulta na hora a situação real do CNPJ na Receita Federal e da inscrição estadual na SEFAZ, e mostra o resultado ali mesmo — sem precisar sair da tela nem pedir para o suporte.

- **CNPJ "BAIXADA"/inapto ou IE "não habilitado"** → a empresa do cliente foi encerrada ou está bloqueada. **Não adianta reemitir**: é preciso o CNPJ novo do cliente, ou faturar no CPF dele (aí o cadastro passa a ser pessoa física, sem inscrição estadual). Quem decide isso é a direção/contabilidade, não o app. Enquanto isso, o pedido pode ser **cancelado** (botão "Cancelar pedido" na linha) para parar de cobrar faturamento — ele sai da fila, devolve o estoque, cancela a conta a receber e nunca mais tenta emitir nota.
- **Consulta mostra tudo regular** → é bloqueio interno da SEFAZ do estado do cliente; só o contador do cliente resolve.

## Erros comuns e o que fazer

- **"Cliente ... sem CPF/CNPJ"** ou **"cadastro incompleto: falta CEP/rua/número..."** → completar o cadastro do cliente (aba Clientes) e emitir de novo.
- **Aviso "CNPJ sem inscrição — corrigir" (âmbar) na fila:** o pedido é de um CNPJ sem inscrição estadual e sem "isento". Clique no aviso para abrir direto a ficha do cliente e preencha a inscrição ou marque "Isento de inscrição". Um aviso no topo conta quantos pedidos da fila estão assim. Se o administrador ligou a chave **"Recusar nota de CNPJ sem inscrição"** (Configurações → Clientes sem inscrição estadual; nasce desligada), essa nota **não é emitida** até o cadastro ser corrigido e o **Emitir todas** pula esses pedidos e avisa quantos ficaram de fora (vale para qualquer usuário: a tela lê o estado da chave na própria fila; se por algum motivo ela não souber, o servidor recusa pedido por pedido com a mensagem "CNPJ sem inscrição estadual: preencha a inscrição ou marque como isento no cadastro").
- **"IE do destinatário não informada"** → cliente PJ contribuinte sem inscrição estadual no cadastro; preencher a IE do cliente (a busca por CNPJ no cadastro traz a IE) e reemitir.
- **"Destinatário bloqueado na UF"** (rejeição 305) → **não é falta de IE nem erro de UF**; o cadastro do cliente está bloqueado na SEFAZ do estado dele. Usar o botão "Conferir na Receita/SEFAZ" (acima) para ver se o CNPJ foi baixado.
- **Rejeição por vencimento da cobrança** ("Dados de cobrança não devem ser informados para pagamento à vista" ou "Data de vencimento da parcela ... menor que a Data de Emissão") → a nota à vista sai com vencimento no dia seguinte à venda; se ela for emitida nesse dia ou depois, o sistema passa o vencimento **da nota** para o dia seguinte à emissão (só na nota; o Contas a Receber e o boleto não mudam). Se a nota antiga foi rejeitada assim, é só reemitir.
- **Nota presa em "Processando"** por mais de alguns minutos → o sistema já consulta sozinho, a cada 5 minutos, toda nota parada nesse status, e destrava assim que a SEFAZ responde (não é preciso ficar clicando). O botão "Atualizar" serve para conferir na hora. Se passar de ~1 hora assim, a nota está travada do lado da SEFAZ/Focus, não do app: avisar o suporte informando o número do pedido.

## XMLs para a contabilidade

Botão **"XMLs (contabilidade)"** na barra de filtros da fila: baixa um **ZIP com todos os XMLs do período** filtrado (notas de venda e devolução emitidas pelo app + notas antigas disponíveis), com nomes amigáveis (`nfe-84844-venda-pedido-2269.xml`). Inclui também as **devoluções a fornecedor** (emitidas em Notas Recebidas), com o nome `...-devolucao-fornecedor-entrada-<nº da nota de compra>.xml`. Requer período com início e fim (ex.: "Este mês"). Se algum XML não puder ser incluído, vai um `_avisos.txt` dentro do ZIP explicando.

**O botão não aparece na aba Canhotos** — e é de propósito. Ele exporta o período das abas de emissão (que abrem em "Hoje"), enquanto na aba Canhotos o período visível na tela é o dela (que abre no mês). Se o botão ficasse ali, você veria "Este mês" na tela e receberia o ZIP de **um dia só**, mandando um mês incompleto para a contabilidade sem nada denunciar. Para exportar os XMLs, mude para **A emitir**, **Emitidas** ou **Todas**, confira o período e baixe por lá.

## Notas antigas (anteriores ao app)

Continuam disponíveis: a DANFE sai pela aba Pedidos (botão DANFE) como sempre. Os XMLs estão sendo copiados para dentro do app em segundo plano — a impressão fica 100% dentro do app depois disso.

## NF-e de DEVOLUÇÃO de venda

Na aba **Pedidos → Devoluções**, ao expandir uma devolução de pedido **com nota** (tipo normal), aparece o bloco verde da NF de devolução:
- Botão **"Emitir NF de devolução"** (permissão `Pode_Emitir_NF`) — o app monta tudo sozinho: itens e valores da devolução registrada, cliente, e a **referência à NF-e original da venda** (exigência da SEFAZ). CFOP 1201 (produção própria) / 1202 (revenda) dentro de SC — ou **2201/2202** quando a devolução é de cliente de outro estado (ajuste automático pela UF), sem pagamento.
- Status igual ao da venda: Processando → ✓ Autorizada (com botão **DANFE**) ou ✕ Rejeitada (motivo + "Emitir novamente").
- **Devolução de pedido ESPECIAL não gera nota** (pedido sem nota) — o botão nem aparece; o fluxo especial segue como sempre.
- Devolução que já tem nota de devolução antiga (campo "Nota Devolução" preenchido) também não emite de novo.
- **Referência por item (prazo da SEFAZ: 05/10/2026):** a partir dessa data a SEFAZ exige que a nota de devolução aponte, **dentro de cada item**, de qual item da nota original o produto veio. O sistema já faz isso; o interruptor fica em **Configurações → NF-e de devolução — referência por item** (Automático / Sempre / Nunca), e no **Automático** liga sozinho na data — não é preciso fazer nada. **Nesta aba, e no Caixa, não há aviso do estado da chave**: para conferir como ela está é preciso abrir essa seção das Configurações, que só aparece para quem tem `admin` ou `configuracoes.edit`.

### NF-e de DEVOLUÇÃO de bonificação (09/2026)

Quando a devolução é de uma **bonificação (BN#) que saiu COM nota fiscal autorizada**, o app emite uma nota de devolução própria — **não** é a "Devolução de venda":
- Natureza de operação **"Devolução de mercadoria remetida a título de bonificação"**, nota de **entrada**, CFOP **1949** (cliente em SC) ou **2949** (outro estado), referenciando a **NF-e da bonificação** (**um ou outro, nunca os dois**: item a item a partir de 05/10/2026; se o interruptor `nfe_devolucao_ref_item` estiver em "nunca", só no cabeçalho — a SEFAZ rejeita as duas referências juntas).
- ICMS **CSOSN 102 sem crédito** (para CNPJ e CPF — a remessa saiu sem crédito, a volta também não gera), PIS/COFINS 99, forma de pagamento **"90 – sem pagamento"**, **sem fatura e sem duplicata**.
- Nas Informações Complementares sai *"DEVOLUCAO DE MERCADORIA RECEBIDA EM BONIFICACAO (REMESSA CFOP 5910/6910) - REFERENTE A NF-e N …"*, o `BN#` e o `DEV#`, e a frase *"SEM COBRANCA E SEM EFEITO FINANCEIRO"*.
- **Nenhum efeito financeiro**: bonificação não tem conta a receber, e a devolução dela não cria, cancela nem abate nada — só o estoque volta (no registro da devolução, uma única vez). No pacote da contabilidade (CSV 07) ela sai com **Tipo = BONIFICACAO**, para **não** ser somada como abatimento de faturamento.
- Mesma referência interna da devolução de venda (`nfd-…`): aparece na aba Devoluções, no ZIP de XMLs e na aba **Canhotos** como **"Estado desconhecido"** (nota de entrada, não sai com motorista).
- **Bonificação que saiu SEM nota** (ou cuja nota ainda está processando/deu erro) **não gera** nota de devolução — a mensagem é *"Esta bonificação não tem NF-e autorizada — a devolução fica registrada só no estoque, sem nota fiscal."*

---

# Aba CANHOTOS — o arquivo do mês

**Onde fica:** Notas Fiscais → aba **Canhotos** (mesma rota `/notas-fiscais`, mesma permissão `Pode_Acessar_Notas_Fiscais`).

## Para que serve

O canhoto é o pedaço da nota que o cliente assina na entrega. **É a prova de que a mercadoria chegou** — sem ele não dá para protestar um título nem para se defender numa discussão com o cliente.

Antes, ninguém sabia quais canhotos tinham voltado: a conferência era no olho, folha por folha, e a falta só aparecia semanas depois, quando o financeiro ia procurar o comprovante. Nesta aba você **bipa o código de barras da DANFE** e o sistema mostra, na hora, quais notas assinadas já estão no arquivo e quais faltam.

> **Esta aba não trava nada.** Ela serve para enxergar e organizar: nenhum caixa deixa de fechar, nenhum pedido deixa de andar por causa de canhoto. Não existe trava de fechamento por canhoto conferido — e ela **não está planejada**.

## O mutirão — como colocar um mês em dia

É assim que se resolve o passado. Leva uma sessão e o mês inteiro fica em ordem:

1. **Confira o mês** no filtro de período no topo. A aba já abre no **mês corrente**, que é o caso normal — se você quer arrumar um mês passado, troque ali. Nesta aba o preset **"Todo o período" não aparece** de propósito: o arquivo é organizado por mês, igual à pasta física, e sem mês definido não há maço para bipar.
2. Clique em **"Colocar o mês em dia"**. Isso traz para o controle todas as notas já emitidas naquele mês. Elas entram como **"? Estado desconhecido"** — o sistema ainda não sabe onde o papel está.
3. **Pegue a pasta física** daquele mês (ex.: *Notas Emitidas Agosto 2026*) e vá **bipando o maço inteiro**, folha por folha.
4. **O que não riscar é o que falta.** Cada folha bipada risca a linha e vira "Arquivado". No fim, o que continuar sem riscar são exatamente as notas cujo papel não está na pasta.

A barra de progresso no topo (*"X de Y no arquivo"*) mostra o quanto já foi. Os chips coloridos abaixo do campo de bipe são também **filtros**: clique em "⏳ Na rua" para ver só as que faltam.

> **"Colocar o mês em dia" pode ser clicado quantas vezes quiser** — não duplica nada. Se o mês já estiver em dia, aparece *"O mês já estava em dia — nenhuma nota nova para trazer."*

## Bipar a mesma folha de novo não faz mal nenhum

**Esta é a dúvida nº 1 de quem usa.** Pode bipar a mesma nota dez vezes: não duplica, não estraga, não dá erro vermelho. O sistema só responde **"já estava"** em azul, com o aviso *"Esta já constava no arquivo. Pode seguir para a próxima folha."*

Isso é proposital: num maço de 30 folhas é normal repetir alguma. Se repetir desse erro, ninguém confiaria no mutirão.

O sistema também **ignora sozinho** a leitura repetida do leitor a laser quando o gatilho fica preso e ele dispara duas ou três vezes seguidas.

## As duas formas de bipar (e a terceira, digitando)

- **Leitor de mesa USB** (no computador) — é o jeito rápido, o que rende num maço grande. O leitor funciona como teclado: você aponta, ele "digita" o código no campo e já marca sozinho. Não precisa instalar nada. O campo **se re-foca sozinho** depois de cada leitura, então a mão não sai do maço.
- **Câmera do celular** — botão **"Ler pelo celular"**. Abre a câmera dentro do próprio app, sem instalar nada. Serve bem para uma nota avulsa ou para conferir no galpão. Para um maço de 30, o leitor de mesa ganha fácil (o código da DANFE é comprido e fininho, exige luz boa e mão parada).
- **Digitar o número da nota** — se o código de barras estiver **rasgado, sujo ou apagado**, é só digitar o número da nota (ex.: `85142`) no mesmo campo e apertar Enter.

Cada leitura dá um **som e uma vibração** diferentes para acerto, repetição e erro — dá para ir bipando sem olhar a tela. As últimas leituras ficam listadas abaixo do campo para conferir depois.

## Os estados de uma nota

| Estado | O que significa na prática |
|---|---|
| **⏳ Na rua** | A nota de venda foi emitida e o canhoto assinado ainda não voltou para o escritório. Quando o pedido já tinha embarque, a linha mostra também **com qual motorista** ela saiu; quando não tinha, a nota continua pendente do mesmo jeito, só sem o nome. É o que você quer ver diminuir. |
| **✓ Recebido** | Estado intermediário: o canhoto chegou ao escritório, mas ainda não foi para a pasta. Tem o botão **Arquivar**. O bipe da aba **não cria** este estado — ele arquiva direto. |
| **🗄 Arquivado** | Guardado na pasta do mês. **É o estado final** — a linha aparece riscada. |
| **✎ Sem assinatura** | O papel está no arquivo, mas o canhoto veio **em branco**. Ver a seção abaixo. |
| **✕ Sem canhoto** | A nota foi liberada com justificativa: o papel não vai voltar. *(O sistema entende este estado, mas **nenhuma tela o cria** — na prática você não vai vê-lo.)* |
| **? Estado desconhecido** | O sistema não sabe onde o papel está. É como nasce tudo que já tinha sido emitido antes do controle existir — e também como nasce toda **nota de devolução**, que não sai com motorista. Some conforme você bipa o maço. |

**Quem bipa na aba vai direto para "Arquivado"** (o papel está na pasta, na sua mão) — é o único caminho de bipe que existe. Os estados "✓ Recebido" e "✕ Sem canhoto" fazem parte do sistema, mas nenhuma tela os cria hoje.

## "Veio sem assinatura"

Botão em cada linha. Use quando **o papel voltou, mas o cliente não assinou** — canhoto em branco.

A nota conta como arquivada (o documento está aqui, você não precisa mais procurar por ele), **mas não serve de prova de entrega**. Ela passa a mostrar o selo **"✎ Sem assinatura"** e entra no chip de mesmo nome — clicando nele você vê, de uma vez, todas as notas do mês que estão nessa situação.

**Quem age com essa lista é o escritório.** O vendedor não enxerga esta tela (ela exige a permissão de Notas Fiscais), então não adianta mandá-lo consultar aqui: abra o chip "Sem assinatura" e avise o vendedor quais clientes têm canhoto em branco, para ele recolher a assinatura na próxima visita.

## Errou? O "Desfazer" volta um passo

Bipou a folha errada, bipou uma cujo canhoto estava em branco, ou clicou em **"Veio sem assinatura"** na linha de baixo? O **Desfazer** conserta na hora, sem precisar chamar ninguém: devolve a nota ao **estado em que ela estava imediatamente antes** daquele clique.

**Onde está o botão.** Em dois lugares, para os dois momentos em que o erro é percebido:

- **Logo depois de bipar**, em "Últimas leituras" (abaixo do campo de bipe): cada leitura que mudou alguma coisa ganha um **Desfazer** ao lado. É o caminho do "bipei a folha errada agora" — não precisa procurar a nota na lista, e o cursor volta sozinho para o campo, então o maço continua no ritmo.
- **Na linha da nota**, na lista do período (e no card, no celular): botão discreto, escrito em cinza, **só nas notas que têm o que desfazer** — nas demais ele nem aparece. O rótulo diz o destino ("Desfazer · volta para Arquivado"), então você sabe o que vai acontecer antes de clicar.

**Ele não pergunta "tem certeza?".** Diferente do "Veio sem assinatura" (que cria um fato e por isso pergunta), o Desfazer só desmancha um passo de quem já percebeu o próprio erro — uma pergunta ali só atrapalharia. É por isso que ele é discreto, sem cor de botão: para não ser clicado sem querer no meio do maço. Desfez sem querer? Dê o passo de novo: se você desfez um **bipe**, bipe a folha outra vez; se desfez um **"Veio sem assinatura"**, clique nele outra vez. Bipar não serve para tudo — veja a exceção no fim desta seção.

- Desfazendo um **bipe do mutirão**: a nota sai de "🗄 Arquivado" e volta para onde estava (em geral "? Estado desconhecido" ou "⏳ Na rua"), e o registro de **quem recebeu e quando some junto** — a linha não fica dizendo que foi recebida por alguém e, ao mesmo tempo, que não foi bipada.
- Desfazendo o **"Veio sem assinatura"**: **não existe destino fixo** — a nota volta para onde ela estava antes daquele clique. Se ela **já estava arquivada**, volta para "🗄 Arquivado": continua conferida, só perde o selo de canhoto em branco. Se ela **ainda não tinha sido bipada** (o caso do "cliquei na linha errada", que é o mais comum), volta a ficar pendente — "? Estado desconhecido" ou "⏳ Na rua". Os dois acontecem no dia a dia, porque o botão "Veio sem assinatura" aparece em **qualquer** linha que ainda não tenha esse selo. O rótulo do botão Desfazer diz o destino daquela nota.
- Desfazendo um **Arquivar**: volta para "✓ Recebido", mantendo o registro do bipe.

**Ele volta um passo só, e sempre o último.** Não é um histórico: depois de desfazer, clicar em Desfazer de novo **não** faz a nota andar mais uma casa para trás — o sistema responde *"Não há o que desfazer nesta nota"*. Na maioria das vezes, para corrigir outra vez basta **bipar a folha de novo**: isso conta como passo novo e o Desfazer fica disponível de novo.

> **Uma exceção que vale conhecer:** se você desfez o *"Veio sem assinatura"* de uma nota que **já estava arquivada**, ela voltou para "🗄 Arquivado" e o Desfazer dela **já foi gasto**. Dali em diante, bipar de novo **não muda nada** — bipar o que já está no arquivo nunca altera nada, e é justamente isso que deixa o mutirão seguro. Ou seja: **não dá para tirar essa nota do arquivo pela tela**. Se você bipar a folha outra vez para tentar, **o app avisa isso na hora** — em vez do "pode seguir para a próxima folha" de sempre, que ali seria o oposto do que você quer. **Não existe nenhuma forma de tirar uma nota do arquivo pela tela**, e isso **não está planejado**: o Desfazer foi feito para o erro percebido na hora, que é o caso do dia a dia.

**Quem pode:** as mesmas pessoas que já bipam e arquivam — quem entra no Caixa ou nas Notas Fiscais. Não há permissão nova. Quem desfez e quando fica **registrado** na própria nota e no histórico de auditoria do sistema.

**Notas bipadas antes de este botão existir** (o mutirão de agosto/2026) não têm o passo anterior guardado. Nelas o Desfazer devolve a nota ao **estado de origem**: nota de venda do mês corrente que saiu com o motorista volta para "⏳ Na rua"; o resto — mês passado, nota antiga e **toda devolução** — volta para "? Estado desconhecido", que é a verdade (ninguém sabe onde o papel está). Nesses casos o aviso na tela explica isso com todas as letras.

> O Desfazer também **não** mexe no estado "✕ Sem canhoto" (nota liberada com justificativa). Como nenhuma tela cria esse estado, na prática isso não aparece no seu dia a dia.

## A pasta física sai sozinha

Você **nunca digita** o nome da pasta. O sistema o monta a partir do **mês em que a nota foi emitida**, no formato **"Notas Emitidas Agosto 2026"**, e mostra na linha de cada nota.

O mês vem de dentro do próprio código de barras da nota, que é a informação mais confiável que existe. Por isso ele acerta em dois casos que enganariam qualquer outro critério:

- nota **emitida em 31/07** para **entregar em 01/08** → vai para a pasta de **Julho** (o papel foi impresso e guardado em julho);
- nota **recusada em 31/07 e reemitida em 01/08** → vai para a pasta do mês em que a nota que vale foi realmente emitida.

Se o período escolhido no filtro **cruzar mais de um mês**, o topo avisa que são várias pastas e não inventa um nome só — cada linha continua mostrando a pasta correta dela.

## Alerta de nota parada na rua

Uma tarja vermelha lista as notas de venda que estão **"Na rua" há mais de 3 dias** (o prazo é configurável), com número, cliente e quantos dias. Quando o pedido tinha embarque, aparece também **com qual motorista** a nota saiu — se não tinha, a nota entra na lista do mesmo jeito, só sem esse dado. São as que precisam ser cobradas antes que o papel se perca.

**Nota de devolução nunca entra nesta tarja.** Ela não pede assinatura de ninguém (a DANFE é impressa no escritório), então cobrar "não voltou há 3 dias" não faria sentido. A pendência dela é outra e tem lugar próprio: o chip **"🖨 Devolução a reimprimir"**.

O **chip vermelho com os dias** ao lado da situação aparece **só nas notas "Na rua"**. Nas de "Estado desconhecido" ele não aparece — como o mutirão nasce com o mês inteiro nesse estado, todas ficariam vermelhas sem nada de errado, e vermelho em tudo faz a equipe parar de enxergar o vermelho que importa.

## Notas de DEVOLUÇÃO — botão "Reimprimir DANFE"

A NF-e de devolução **não precisa de assinatura de ninguém**, mas o papel dela também tem que estar na pasta do mês. Elas aparecem na lista com a pílula roxa **"devolução"** e entram no chip **"🖨 Devolução a reimprimir"**.

Se a DANFE da devolução não estiver no arquivo, use o botão **"Reimprimir DANFE"** na linha: ele gera o PDF na hora, você imprime e guarda junto.

**Por que o botão não aparece em algumas notas:** ele só existe nas notas emitidas **pelo próprio app**. Nas notas antigas (anteriores ao app), o app não gera a DANFE — nesses casos, baixe pela aba **Emitidas**. O rodapé da tela avisa isso quando há devoluções pendentes.

## As mensagens que você pode ver

| Mensagem | O que fazer |
|---|---|
| **"NF 85.142 · Cliente — já estava"** (azul) | Nada. Essa folha já constava no arquivo. Siga para a próxima. |
| **"Arquivada em Notas Emitidas Agosto 2026"** (verde) | Nada — deu certo. |
| **"Código inválido — o dígito verificador não confere"** | A leitura saiu torta. **Passe o leitor de novo, mais devagar.** Não é defeito do sistema nem nota errada. |
| **"Não reconheci esse código"** | O que entrou no campo não é um código de nota. Bipe o código de barras da DANFE ou digite só o número da nota. |
| **"Essa nota é de outro mês"** (amarelo) — *"A nota 85142 é de maio/2026. Troque o período para bipá-la."* | Não é erro seu: a nota **existe** e está tudo certo com ela, só não é do mês aberto. Troque o mês no filtro do topo e bipe de novo. *(Bipando pelo código de barras ela é aceita de qualquer mês; só a busca pelo número olha o mês escolhido.)* |
| **"Não encontrei essa nota"** (vermelho) — *"Nota X não encontrada no sistema"* | Aí a nota realmente não existe no controle. Confira o número. Se for de pedido especial (ou de bonificação **sem nota**), ela **não entra** aqui mesmo (veja abaixo). |
| **"Número X está repetido"** | Há mais de uma nota com esse número em períodos diferentes. **Bipe o código de barras** para não errar, ou escolha na lista que aparece. |
| **"Falha de conexão"** | Problema de internet/servidor. Confira a conexão e bipe de novo — nada foi perdido. |

## O que NÃO entra nesta aba

- **Pedido especial** — não gera nota fiscal, então não tem canhoto.
- **Pedido bonificação marcado "sem nota"** — não gera nota fiscal, então não tem canhoto. A bonificação **"com nota"** ENTRA nesta aba normalmente: a mercadoria foi entregue, o canhoto assinado volta e é bipado como o das vendas.
- **Pedido cancelado** (no app ou antes dele) — venda que não aconteceu.
- Notas de **teste/homologação** — só notas de produção entram.

Se você bipar uma nota desse tipo, a resposta é *"não encontrada no sistema"* — está correto, ela não deveria estar aqui. **Guarde o papel na pasta do mesmo jeito**: ele só não é cobrado por esta lista.

## Notas que aparecem sozinhas

Não é preciso ficar clicando em "Colocar o mês em dia" toda hora: **toda NF-e autorizada entra no controle automaticamente** assim que é emitida — a de **venda** como "Na rua" (o canhoto ainda tem que voltar) e a de **devolução** como "Estado desconhecido" (ninguém sabe se a DANFE já foi para a pasta). O botão do mutirão serve para o **passado** — o que foi emitido antes de o controle existir — e como rede de segurança caso alguma nota escape.
