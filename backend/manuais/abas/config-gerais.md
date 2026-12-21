---
aba: Config — Configurações Gerais
rota: /admin/config
permissao: admin
---

# Config — Configurações Gerais

## O que é

Central de configurações do sistema. Agrupa todas as definições que afetam o comportamento do app: quais categorias aparecem no catálogo de vendas, os tipos de atendimento disponíveis, as origens de lead, as ações que os vendedores podem registrar e outros parâmetros de comportamento.

---

## O que dá pra fazer aqui

- Configurar quais categorias de produto aparecem no catálogo de vendas (`categorias_vendas`)
- Gerenciar os tipos de atendimento disponíveis: nome, cor, visibilidade e comportamentos
  - Obrigar observação
  - Permitir/obrigar data de retorno
  - Transferir atendimento para outro usuário
  - Abrir pedido de amostra automaticamente
  - Criar alerta visual no card do cliente
- Gerenciar as ações de atendimento (o que o vendedor pode registrar como resultado)
- Gerenciar origens de lead (como o lead chegou)
- Ver quais rotas/dias estão configurados (RotasAtivasPreview)
- Configurar parâmetros do caixa diário
- Configurar a mensagem padrão de WhatsApp para notificações
- Instalar o **certificado digital A1** (.pfx/.p12) da empresa para o módulo de notas fiscais (seção Notas Fiscais / Certificado Digital)
- Ajustar os **parâmetros fiscais da NF-e a partir de 2027 (regime normal)**: ICMS, CBS, IBS, redução, CST, cClassTrib, NCMs com redução, PIS/Cofins e base do IBS/CBS (card NF-e a partir de 2027 — regime normal)
- (**só admin**) Revisar os **clientes CNPJ sem inscrição estadual** consultando a SEFAZ (tela Clientes sem inscrição estadual)
- Configurar a **emissão de NF-e (Simples Nacional, vale até 31/12/2026)**: alíquota do crédito de ICMS que o cliente CNPJ aproveita, NCM padrão e os textos legais da nota (seção Emissão de NF-e — Simples Nacional)
- Ligar ou desligar a **referência da nota de origem por item na NF-e de devolução** (seção NF-e de devolução — referência por item)
- Configurar a integração **Asaas — Boleto e PIX** (seção só para admin): multa e juros do boleto, mensagem impressa no boleto, validade padrão e descrição do PIX, avisos do Asaas ao cliente

---

## Como fazer (passo a passo real)

### Configurar categorias visíveis no catálogo
1. Abra a aba Config — Configurações Gerais
2. Localize a seção de categorias de vendas
3. Selecione quais categorias de produto aparecerão no catálogo
4. Salve

### Adicionar um tipo de atendimento
1. Na seção de tipos de atendimento, clique em **+ Adicionar tipo**
2. Defina nome, cor e os comportamentos (obriga obs, permite retorno, etc.)
3. Salve

### Configurar ações disponíveis
1. Na seção de ações, clique em **+ Adicionar ação**
2. Defina: nome, cor, visibilidade e quais comportamentos especiais ativa
3. Para transferir para outro usuário: marque "Transfere atendimento" e configure responsável fixo ou a escolha do vendedor
4. Salve

### Instalar o certificado digital (Notas Fiscais)
1. Na seção **Notas Fiscais / Certificado Digital**, escolha o arquivo do certificado A1 (`.pfx` ou `.p12`)
2. Digite a senha do certificado e confirme
3. O sistema valida a senha na hora (senha errada = erro imediato), lê titular, CNPJ, emissor e validade, e mostra os dias restantes até vencer
4. O arquivo e a senha ficam guardados **criptografados** no servidor; instalar um novo certificado substitui (desativa) o anterior
5. Esse certificado é usado pela **captura automática de notas** (NF-e na SEFAZ e NFS-e no ambiente nacional — aba Notas Recebidas)

### Captura automática de notas (NF-e e NFS-e)
1. Na mesma seção de Notas Fiscais há **dois interruptores** (ambos ligados por padrão): **NF-e (mercadorias) — SEFAZ** e **NFS-e (serviços tomados) — Ambiente Nacional**
2. Com o certificado instalado e a captura ligada, o sistema consulta **a cada 1 hora** e traz as notas emitidas contra o CNPJ da empresa para a aba **Notas Recebidas** (as duas capturas usam o mesmo certificado A1)
3. A tela mostra, para cada captura, a última consulta, o resultado e o total de notas já capturadas
4. Se a SEFAZ bloquear por excesso de consultas (erro 656) ou o ambiente nacional pedir pausa (HTTP 429), o sistema pausa sozinho por 1h15 e informa até quando
5. Desligar uma captura não apaga nada — só para de consultar
6. **NFS-e**: só chegam notas de municípios já integrados ao sistema nacional da NFS-e (nfse.gov.br)

### Emissão de NF-e — Simples Nacional (crédito de ICMS) — vale até 31/12/2026
1. Na seção **Emissão de NF-e — Simples Nacional (vale até 31/12/2026)**, o campo **Crédito de ICMS do Simples (%)** é o percentual que o cliente CNPJ pode aproveitar de crédito na nota (o `pCredSN` do XML)
2. Esse percentual **muda conforme a faixa do Simples Nacional** da empresa — confirme o valor com a contabilidade antes de alterar
3. **NCM padrão**: usado somente quando o produto não tem NCM próprio no cadastro (8 dígitos)
4. **Textos legais da nota**: uma frase por linha; saem nas Informações Complementares da nota. A frase do crédito de ICMS ("PERMITE O APROVEITAMENTO DO CREDITO DE ICMS…") é montada sozinha pelo sistema e **não** deve ser digitada aqui
5. O quadro **"Como vai sair na nota"** mostra em tempo real como a frase ficará com o percentual digitado
6. Clique em **Salvar**. A tela mostra quem alterou e quando
7. **Voltar ao padrão** repõe os valores originais do sistema (3,82% · NCM 19022000 · dois textos legais) — ainda é preciso clicar em Salvar
8. O que for salvo vale para a **NF-e de venda e para a NF-e de devolução**, a partir da **próxima nota emitida**. Notas já autorizadas não mudam
9. Travas: a alíquota é obrigatória (campo vazio é recusado, para não zerar o crédito sem querer) e precisa ficar entre 0 e 15%; o NCM precisa ter 8 dígitos

### NF-e a partir de 2027 — regime normal (parâmetros fiscais)

**O que é, em português:** em **01/01/2027** a empresa deixa o Simples e a nota passa a destacar ICMS, IBS e CBS. Os números que o sistema usa para calcular esses impostos ficam neste card e são lidos **na hora de emitir cada nota** — dá para corrigir sem esperar uma atualização do app. Fica em **Notas & Certificado**, logo abaixo da seção do Simples. Quem vê: `admin` ou `configuracoes.edit`.

1. No topo, em destaque e **somente leitura**: o **regime em vigor hoje** (Simples Nacional até 31/12/2026, Regime normal depois) e a **data da virada** (01/01/2027). O regime **não é editável** — a nota muda sozinha pela data de emissão.
2. Campos: **ICMS** para cliente CNPJ com inscrição (padrão 12%), para **CPF** (padrão 17%) e para **CNPJ isento de inscrição** (padrão 17%; "hoje igual ao do CPF" aparece enquanto nunca foi definido à parte — se a contabilidade confirmar 12% para o isento, troque só este campo, o CPF não muda); **CBS** (padrão 10,4%), **IBS estadual** e **IBS municipal** (0,05% cada), **Redução de alíquota** (60%, vale para as três), **CST do IBS/CBS** (3 dígitos, padrão 200), **cClassTrib** (6 dígitos, padrão 200034), **NCMs com redução** (um por linha, 8 dígitos), **CST de PIS/Cofins na venda** (padrão 49) e **na devolução** (padrão 99) e o interruptor **Base do IBS/CBS exclui o ICMS** (ligado = o IBS/CBS é calculado sobre o valor do item menos o ICMS).
3. O quadro **"Como fica na nota (já com a redução)"** mostra em tempo real as alíquotas efetivas (ex.: CBS 10,4% com redução de 60% = 4,16%; total IBS + CBS 4,2%).
4. **Salvar** envia só o que mudou. Se algum valor estiver fora do limite (ex.: ICMS acima de 30%, CST com menos de 3 dígitos, NCM com 7 dígitos), o campo fica **vermelho** com a explicação e nada é salvo. A tela mostra **quem alterou por último e quando** (e fica registrado no histórico de auditoria).
5. **Restaurar padrão** pede uma confirmação e volta tudo aos valores padrão do sistema, já salvando.
6. **Cuidado:** mexer aqui muda o imposto das notas — siga a orientação da contabilidade. Vale a partir da **próxima nota de regime normal**; notas já autorizadas não mudam, e o valor cobrado do cliente não muda.

### Clientes sem inscrição estadual (só admin)

**Por que existe:** regra do dono (21/12/2026): **todo CNPJ ou tem inscrição estadual (IE) ou é marcado como ISENTO**. Em regime normal, CNPJ **com IE ativa** paga ICMS de **12%**; o isento usa a alíquota do campo "CNPJ isento de inscrição". Cliente que tem IE ativa na SEFAZ mas está sem IE no cadastro pode ter a nota **rejeitada**. A tela ajuda a decidir cada caso (gravar a inscrição ou marcar como isento). Acesso: atalho **"Clientes sem inscrição estadual"** em Configurações → Notas & Certificado (rota `/config/clientes-sem-ie`); **só `admin`** vê e abre.

1. No topo: explicação, o interruptor **"Recusar nota de CNPJ sem inscrição"** (nasce desligado; ao ligar mostra quantos clientes que compraram ainda faltam decidir) e quatro números — **faltam decidir**, **faltam decidir e compraram nos últimos N dias**, **já isentos** e o **faturamento** dos clientes da lista. A lista vem ordenada pelo **maior faturamento recente**.
2. Filtros: busca por nome/CNPJ/cidade (não é lembrada), **UF** e **janela de dias** (lembrados na próxima vez) **"Ocultar os já marcados como isentos"** e **"Só quem comprou nos últimos N dias"**. Botão **Copiar CNPJs** copia os pendentes da lista, um por linha. Cada cliente mostra **"Falta decidir: inscrição ou isento"** ou **"Isento"**.
3. **Consultar na SEFAZ** (por cliente): o sistema consulta a inscrição do CNPJ e **só sugere** — nunca grava sozinho. Se a SEFAZ devolve uma IE **habilitada**, aparece o botão **Gravar inscrição**; a gravação confere de novo na SEFAZ antes de salvar. IE **não habilitada** não pode ser gravada (causaria rejeição). Se a SEFAZ **não encontrar** inscrição, use **Marcar como isento** (pede confirmação, consulta a SEFAZ antes e recusa se ela mostrar uma inscrição habilitada).
4. **"SEFAZ indisponível agora, tente depois"** significa que a consulta não funcionou (SEFAZ fora do ar ou certificado digital não instalado) — **não** quer dizer que o cliente não tem inscrição. Erros do servidor na hora de gravar (a SEFAZ não confirma a IE, o cliente já tem IE, SEFAZ fora) aparecem em vermelho e nada é gravado.
5. **Digitar a inscrição à mão:** abre um campo (só números, 5 a 14 dígitos) e pede confirmação, avisando que não é conferida na SEFAZ. Fica registrada como digitada à mão.
6. **Consultar todos da tela:** consulta um cliente por vez, com pausa entre eles, mostrando o andamento ("Parar (n de total)"). **Não grava nada** — depois é só gravar os que a SEFAZ confirmou, um a um. Se a SEFAZ falhar 3 vezes seguidas, a consulta para sozinha.
7. Depois de gravar, a linha fica marcada **"Resolvido ✓"** e some da lista ao atualizar. A gravação marca o cliente como contribuinte e fica no histórico de auditoria.

### NF-e de devolução — referência por item (prazo da SEFAZ: 05/10/2026)

**O que é, em português:** a partir de **05/10/2026** a SEFAZ passa a exigir que a NF-e de
devolução aponte, **dentro de cada item**, de qual item da nota original aquele produto veio.
Sem isso a nota é rejeitada. O sistema já sabe fazer isso — esta chave decide **quando** ele faz.

1. Na seção **NF-e de devolução — referência por item** (logo abaixo de "Emissão de NF-e") aparece
   o estado atual (**Ligado ✓** ou **Desligado**), a data em que passa a ser obrigatório,
   **quantos dias faltam** e em qual ambiente a emissão está (produção ou homologação)
2. As três opções, escolhidas clicando no cartão da opção (a que está valendo tem o selo "em uso"):

| Opção | O que faz |
|---|---|
| **Automático** *(padrão)* | liga sozinho na data da SEFAZ (05/10/2026) — e já vem ligado no ambiente de homologação, que valida antes |
| **Sempre** | força ligado **agora**, antes do prazo. É como testar em produção com antecedência |
| **Nunca** | força desligado. Válvula de escape: se a virada der problema, volta ao jeito antigo **sem precisar de publicação** |

3. Deixado no **Automático**, não é preciso fazer nada — a virada acontece sozinha na data
4. Enquanto **ninguém tiver escolhido nada**, a tela diz "está valendo o padrão Automático" e o
   botão vem escrito **"Confirmar esta opção"** — serve para registrar a decisão (é o que faz o
   lembrete a cada 10 minutos parar de aparecer). Depois de escolhido, o botão vira **"Salvar"** e
   só habilita quando a opção muda
5. A tela mostra **quem alterou e quando**; toda troca fica registrada no log de auditoria (o painel "Log de Auditoria" no fim das Configurações, visível só para admin, mostra também essas ações: "Recusa de nota para CNPJ sem inscrição", "Inscrição estadual gravada", "Cliente marcado como isento" e "Alíquotas da NF-e 2027", além das reversões de caixa)
6. Só quem tem `admin` ou `configuracoes.edit` vê e altera esta seção — ela fica dentro do bloco
   "Notas & Certificado" das Configurações, que **não é renderizado** para quem não tem essa
   permissão. Pela navegação normal, quem não pode alterar **não vê a seção**. Existe ainda um
   modo somente-leitura ("Você pode ver essa configuração, mas não alterá-la"), mas só como rede
   de segurança para o caso de a permissão ser retirada com a pessoa já logada — não é o caminho
   normal de ninguém
7. Alterar aqui **não mexe** na configuração de Emissão de NF-e (crédito de ICMS / NCM / textos
   legais) — são ajustes guardados separados
8. Vale a partir da **próxima nota de devolução emitida**; notas já autorizadas não mudam

**Lembrete a cada 10 minutos (só para o Clarkson):** enquanto ninguém tiver acionado essa chave,
o app mostra para o usuário **Clarkson** — e só para ele — um aviso na tela **a cada 10 minutos**,
em qualquer aparelho, com o que falta fazer: acionar a chave, conseguir o **token de homologação da
Focus** (para provar que a SEFAZ aceita a nota) e levar a pergunta da **VC02-50** para a
contabilidade, além do prazo de 05/10/2026. O botão **"Ir para a chave"** leva direto a esta seção.
Dá para fechar o aviso, mas ele volta no próximo ciclo de 10 minutos — foi assim que ele pediu.
O aviso some de vez quando a chave é acionada (escolha gravada) ou quando a referência por item
passa a valer.

### Configurar a integração Asaas (Boleto e PIX) — só admin
1. Na seção **Asaas — Boleto e PIX**, o topo mostra o **status da integração**: chave da conta (produção/sandbox), webhook de pagamento (o Asaas avisa o app na hora do pagamento) e o vigia de segurança (reprocessa baixas pendentes a cada 10 min)
2. **Boleto — multa e juros**: interruptor + porcentagem para multa por atraso (única, máx. legal 2%) e juros por atraso (por mês, proporcional aos dias, máx. legal 1% ao mês). O banco calcula e cobra sozinho; a baixa entra com o valor extra registrado
3. **Mensagem impressa no boleto**: texto configurável com variáveis `{pedido}`, `{parcela}`, `{cliente}`, `{vencimento}` — o app troca pelo dado real de cada boleto
4. **PIX**: validade padrão do QR Code (Hoje/Amanhã/3/7 dias — é a pré-seleção da tela de gerar PIX, dá pra mudar na hora) e descrição do PIX (aparece no comprovante do cliente; variáveis `{pedido}`, `{cliente}`). PIX não tem multa/juros — vencido, o QR para de funcionar
5. **Avisos ao cliente**: interruptor para o Asaas mandar e-mail/SMS por conta própria (boleto emitido, lembrete, atraso). Recomendação: **desligado** — o WhatsApp do app + Régua de Cobrança já avisam; ligado = aviso em dobro. Vale para clientes cadastrados no Asaas a partir da mudança
6. As mudanças valem para cobranças **emitidas depois de salvar** — boletos/PIX já emitidos não mudam

### Notificação WhatsApp — só admin
Desde 07/2026 **todas** as mensagens de WhatsApp do sistema saem pelo **WhatsApp da Hardt** (o mesmo número que a Ana atende): confirmação de pedido, amostra, Kit Festa, status de entrega, cobrança, boleto/PIX e o código de verificação do site. O BotConversa foi desligado.

1. **Interruptor "Aviso de pedido ao cliente"**: liga/desliga só o resumo do pedido enviado ao cliente quando o vendedor salva. **Pausar aqui NÃO afeta** código de verificação, Kit Festa e cobrança — essas são transacionais (o cliente pediu) e saem sempre.
2. **Conexão com o bot**: mostra se o app está falando com o bot, quantas mensagens saíram na última hora (e o teto), e o tamanho da **fila de reenvio**.
3. **Fila de reenvio**: se o bot estiver fora do ar ou no limite de volume, a mensagem **não se perde** — fica na fila e o sistema tenta de novo sozinho a cada 5 minutos. Só é preciso agir se aparecer "falharam nas últimas 24h".
4. Se aparecer o aviso de **modo de emergência**, o WhatsApp da empresa está sob risco de bloqueio e o bot passou a entregar só para quem já conversou com a gente — o resto fica na fila até o modo ser desligado no painel do bot.
5. O domínio e a chave do bot **não ficam nesta tela** — são configurados no servidor (EasyPanel), por segurança. Se aparecer "Sem conexão", é aí que se resolve.

### Caixa — conferência do dinheiro (só admin)
Cartão **"Caixa — conferência do dinheiro"**. Quatro controles:

1. **Exigir conferência do dinheiro para fechar** — trava o botão Fechar Caixa até alguém contar e assinar o dinheiro, e impede lançar em dia já fechado. **Nasce desligado**: ligue só depois de dar a permissão "Conferir Dinheiro do Caixa" a quem recebe o dinheiro (com ninguém podendo conferir, nenhum caixa fecharia). Ao ligar, a regra passa a valer **daquele dia em diante** — caixas anteriores não travam
2. **Caixa só de segunda a sexta** — sábado e domingo deixam de ter caixa; o movimento do fim de semana entra no caixa da segunda seguinte
3. **Tarefa na agenda quando houver diferença** — falta ou sobra no dinheiro vira lembrete para cobrar a pessoa (o vale continua sendo lançado à mão no Contas a Pagar)
4. **Avisar no WhatsApp caixa parado** — quantos dias sem conferir até o bot avisar quem confere (0 = não avisar). Uma mensagem por pessoa por dia, às 8h

### Checklist de veículos — só admin (10/2026)
Card **"Checklist de veículos"** em Configurações (visível só para administrador):
- **Chave de emergência**: liga/desliga o checklist por foto. Em "desligado" o motorista volta às 6 caixinhas antigas, sem publicar nada.
- **Quem recebe o aviso na hora**: quem é avisado no WhatsApp quando um motorista segue com checklist reprovado ou responde "Não" a uma pergunta da IA.
- **Quem recebe os resumos** e **horários dos resumos** (até 4 horários; padrão 07:00 e 13:00). Se um horário do dia já passou ao salvar, o resumo sai na próxima rodada do sistema (roda a cada 5 minutos) **só se ainda estiver dentro de 3 horas depois do horário**; passou disso, aquele resumo não sai mais naquele dia. Se o envio falhar (ex.: ninguém com telefone), o sistema tenta mais uma vez depois de 30 minutos, ainda dentro dessa janela.
- Enquanto ninguém for escolhido, os avisos vão para os **administradores ativos com telefone**. Escolher uma lista vazia significa que ninguém recebe.
- **Botão de teste**: manda uma mensagem de teste só para o seu telefone (precisa ter telefone no seu cadastro). Só mensagens internas, nunca cliente.
- API: `GET`/`PUT /api/checklists-veiculo/config/avisos`, `POST .../config/avisos/testar` (só admin).

### Backup automático — só admin (somente leitura)
O sistema faz backup sozinho para o **Google Drive** (a mesma conta conectada para os XMLs da contabilidade): o **banco de dados a cada 15 minutos** e os **arquivos anexados (PDFs, XMLs, fotos) 1x por dia** de madrugada. A janela máxima de perda de dados do banco é de 15 minutos.

1. O cartão **"Backup automático"** mostra o selo de saúde: **Protegido** (último backup do banco há menos de 30 min), **Atrasado** (até 2 h) ou **Com problema**.
2. Mostra também a hora e o tamanho do último backup do banco e do último backup de arquivos.
3. Não há botão para agendar ou configurar — o backup roda sozinho no servidor. Se falhar repetidamente, **os admins recebem aviso automático no WhatsApp**.
4. Retenção no Drive (pasta "Backup Sistema Hardt"): cópias de 15 min das últimas 48 h, 1 por dia dos últimos 60 dias, 1 por mês para sempre; arquivos anexados dos últimos 30 dias.
5. Como restaurar (procedimento técnico): `backend/docs/backup-restauracao.md`.

---

## Permissões necessárias

| Permissão | Efeito |
|-----------|--------|
| `admin` | Acesso total às configurações gerais |
| `configuracoes.edit` | Também pode instalar/consultar o certificado digital, ligar/desligar as capturas de NF-e e NFS-e, alterar a **referência por item da NF-e de devolução**, os **parâmetros fiscais de 2027** (regime normal) e a **tolerância do aviso de preço** (seção Pedidos). **Não** abre a tela de clientes sem inscrição estadual (essa é só `admin`) |
| *(qualquer usuário logado)* | A rota que informa o estado da referência por item (`GET /config-notas/devolucao-ref-item`) responde a qualquer usuário logado — é ela que alimenta o lembrete na tela. Hoje a **seção** só aparece dentro do bloco "Notas & Certificado", que é de `admin`/`configuracoes.edit` |

### Pedidos — tolerância do aviso de preço (novo — 12/2026)

Seção **Pedidos** em Configurações. Campo **"Tolerância do aviso de preço (%)"** (padrão **1**, aceita de 0 a 100, com vírgula ou ponto). Define quanto o preço de um item pode fugir do preço de tabela do cliente antes de a equipe ver o aviso "acima/abaixo da tabela" na fila do Site (Ana) e na lista/detalhe de Pedidos. O aviso é só interno e não aparece em bonificação, Kit Festa, item de valor zero nem em pedido da fila já entregue/cancelado (ver manual de Pedidos). Com **0**, qualquer diferença (1 centavo) já avisa. Quem **edita** é quem tem `admin`, `configuracoes: true` ou `configuracoes.edit`; quem só **vê** Configurações vê o valor sem poder salvar. Valor fora de 0–100 é recusado. Cada mudança fica registrada (quem e quando). Rota: `GET/PUT /api/config/pedidos`.

### Venda a inadimplente (card só para admin)

Card em **Configurações** que ajusta a regra do selo "em atraso" e da trava de venda a cliente devedor. Só o **administrador** vê e salva (o servidor também recusa quem não é admin). Cada linha mostra **"Última mudança: quem · quando"**, e o histórico completo das mudanças fica registrado.

- **Dias de carência para travar** (padrão 3) e **Valor mínimo para travar** (padrão R$ 50): valem **só para TRAVAR a venda**. O selo vermelho "em atraso" aparece desde o 1º dia de atraso, sem carência.
- **Prazo para "a confirmar"** (padrão 7 dias): Pix/cartão/dinheiro apontado na entrega e ainda não conferido pelo Caixa fica "em espera"; passado esse prazo vira selo amarelo "a confirmar" (não trava a venda).
- **Compra de funcionário fora da inadimplência** (padrão ligado) e **Motorista vê o aviso de atraso no checkout** (padrão ligado).
- **Site/Ana exige responsável** (cadeado): travada ligada, não dá para desligar. Aprovar na fila do site um pedido de cliente em atraso exige quem tem `Pode_Vender_Inadimplente` ou é admin.
- Bonificação não é travada pela inadimplência.

---

## Depende de / Interfere em

- **Catálogo** — as categorias de vendas configuradas aqui filtram o catálogo
- **Rota / Atendimentos** — os tipos de atendimento e ações disponíveis vêm daqui
- **Leads** — as origens de lead usadas no cadastro vêm daqui
- **Notas Recebidas** — o certificado digital e os interruptores de captura controlam a busca automática de NF-e (SEFAZ) e NFS-e (ambiente nacional)
- **Notas Fiscais (emissão)** — a alíquota do crédito de ICMS, o NCM padrão e os textos legais configurados aqui entram em toda NF-e de venda e de devolução emitida pelo app
- **Caixa (conferência) e Pedidos → Devoluções** — a chave da referência por item decide o conteúdo do XML da NF-e de devolução emitida no registro da devolução (e na reemissão pelo botão da aba Devoluções)

---

## Arquivos no código

| Caminho | Papel |
|---------|-------|
| `frontend/src/pages/Admin/Configuracoes/Configuracoes.jsx` | Tela principal de configurações |
| `frontend/src/pages/Admin/Configuracoes/RotasAtivasPreview.jsx` | Preview das rotas configuradas |
| `frontend/src/services/configService.js` | Chamadas de API de configurações |
| `backend/src/routes/configuracoes.js` | Rotas do backend |
| `backend/routes/inadimplenciaRoutes.js` + `backend/config/inadimplenciaConfig.js` | Configuração da regra de inadimplência (`GET`/`PUT /api/inadimplencia/config`, histórico em `/config/historico`) e consulta em lote do selo (`POST /api/inadimplencia/lote`) |
| `backend/routes/configNotas.js` | Certificado digital (instalar/consultar) + liga/desliga das capturas de NF-e e NFS-e + configuração fiscal da emissão (`GET`/`PUT /emissao`) + interruptor da referência por item da NF-e de devolução (`GET`/`PUT /devolucao-ref-item`; o `GET` é aberto a qualquer usuário logado porque o lembrete periódico roda em qualquer tela do app, fora do bloco de Configurações) |
| `backend/services/focusNfeEmissaoService.js` | Lê a configuração fiscal (`getConfig`) e aplica em cada NF-e emitida |
| `backend/services/certificadoService.js` | Validação do .pfx e criptografia AES-256-GCM |
| `frontend/src/components/AlertaDevolucaoRefItem.jsx` | Lembrete a cada 10 minutos (só para o Clarkson) enquanto a chave da referência por item não for acionada; montado global no `App.jsx` |
| `frontend/src/pages/Admin/Configuracoes/SecaoBackup.jsx` | Cartão de status do backup automático |
| `backend/services/checklistAvisosService.js` + `backend/routes/checklistAvisosRoutes.js` | Avisos de WhatsApp do checklist de veículos (config, na hora, resumos) |
| `backend/services/backupService.js` | Backup do banco (15 min) e dos uploads (diário) para o Google Drive |
