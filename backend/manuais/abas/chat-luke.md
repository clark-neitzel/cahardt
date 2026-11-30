---
aba: Luke — Pedir ao Luke (chat do financeiro)
rota: (cachorro Luke no canto da tela, em qualquer tela)
permissao: Pode_Usar_Chat_Luke (ou administrador)
---

# Luke — o cachorro do canto da tela

## O que é

O **Luke** é o cachorro (salsicha) que mora no canto de baixo da tela, **no computador e no celular**. Ele substituiu o antigo Clippy. Clicando (ou tocando) nele abre um painel com até 3 abas, conforme as permissões de cada pessoa:

| Aba | Quem vê | Para quê |
|-----|---------|----------|
| **Tirar dúvida** | quem tem "Assistente Luke — novidades e ajuda" (vem ligado para todos) | Responde **na hora** como e onde fazer cada coisa no sistema, só com base nas telas que a pessoa pode acessar |
| **Pedir ao Luke** | quem tem "Conversar com o Luke — financeiro (BPO)" ligado, e administradores | Conversa de verdade com o Luke (o assistente do financeiro): mandar comprovante, nota, pedir lançamento ou correção. Ele responde em alguns minutos |
| **Autorizações** | só administradores | Decidir (autorizar ou recusar) os pedidos que o Luke deixou prontos |

Quem só tem "Tirar dúvida" abre direto nela e não vê as outras. Quem desligou "Assistente Luke" mas tem o chat vê o cachorro só com "Pedir ao Luke".

## Como o cachorro se comporta

- Fica se mexendo sozinho (tranquilo, curioso, espreguiçando e, de vez em quando, brincando/rolando); dorme depois de uns 2 minutos sem mexer no sistema. Ao voltar a mexer no sistema com ele dormindo, ele **acorda se espreguiçando** e retoma a rotina do começo.
- **Pula e mostra um sininho** quando há novidade do sistema ou resposta nova do Luke.
- **Para o administrador**, pedido esperando autorização faz o cachorro ficar **sentado acenando com a patinha** (não é o sininho). Se o administrador fecha o balão ou abre o painel, ele para de acenar; enquanto houver pedido pendente, ele volta ao pulo com sininho. Chegando pedido novo, volta a acenar.
- Mostra uma **bolinha vermelha** com o total (novidades + respostas novas + autorizações pendentes).
- No computador dá para **arrastar** para outro canto (a posição fica salva). No celular ele fica fixo no canto de baixo, acima das barras de botões.
- Com "reduzir movimento" ligado no aparelho, ou com a aba do navegador escondida, ele fica parado.

## Novidades (sino e faixa)

- Novidade nova aparece num **balão** ao lado do cachorro e numa **faixa verde** no topo do painel, com o botão **Abrir** (mostra a página da novidade, igual à do grupo).
- O **sininho** do cabeçalho lista as novidades; as ainda não vistas ficam com borda verde.
- Novidades marcadas só para administrador não aparecem para os demais.

## Aba "Tirar dúvida"

1. Digite a pergunta (ou toque num atalho como "Como lanço um pedido?").
2. A resposta vem na hora, **organizada** (parágrafos, passos numerados, listas, **negrito** nos nomes de tela e valores em R$ em destaque), com o botão **Ir para a tela** quando existir uma tela para o assunto.
3. Se a função existe mas a pessoa **não tem acesso**, o Luke avisa que deve pedir ao administrador (não ensina o passo a passo).
4. Quem tem o chat vê, abaixo de cada resposta, **"Isto é um pedido? Mandar para o Luke"**, que leva o texto para a aba "Pedir ao Luke".
5. Existe um **limite de dúvidas por dia** (50 por padrão). Ao estourar aparece "Você usou as dúvidas de hoje. Volta amanhã ou fale com o administrador."
6. As dúvidas **não ficam guardadas** no servidor.

Aqui não há câmera nem anexo: foto e PDF só na aba "Pedir ao Luke".

## Aba "Pedir ao Luke" (financeiro / BPO)

- **Atalhos de assunto**: *Lançar pagamento*, *Enviar nota*, *Corrigir*, *Dúvida*. Ajudam o Luke a entender a intenção (o atalho "Enviar nota" já abre a escolha de arquivo).
- **Anexos** (até 5 por mensagem, 10 MB cada): botão da **câmera** (tira a foto na hora), **galeria** (foto) e **clipe** (PDF). No computador também dá para **colar** (Ctrl+V) ou **arrastar** a imagem. A foto é reduzida no próprio aparelho antes de enviar. Formato HEIC do iPhone não é aceito: use o botão da câmera do chat.
- **Enviar**: no computador, Enter envia e Shift+Enter quebra a linha; no celular, use a seta verde.
- A mensagem aparece na hora e mostra o estado: *Enviando…*, *Enviado*, *Luke está lendo*, *Respondido*, *Aguardando autorização*. Se faltar internet, aparece **"Não enviada — tentar de novo"**; ao tentar de novo **não duplica** (o envio é protegido contra repetição).
- Quando o Luke prepara algo que mexe em dinheiro (ex.: criar uma conta), aparece um **cartão de Solicitação** dentro da conversa (um só por pedido, mesmo que o servidor o liste em duas mensagens). Ele mostra o estado **ao vivo**, com as mesmas palavras para todo mundo: *Aguardando autorização* → *Autorizado por Fulano · executando…* → *Feito ✓* / *Recusado por Fulano — motivo* / *Deu erro ao executar* / *Expirou*. Quem não é administrador só acompanha; o administrador vê **Autorizar**, **Recusar** e **Ver detalhes** no próprio cartão. **Quem não é administrador vê só o título do pedido, o andamento e o motivo de pedir autorização — sem valores nem nomes.** Já o cartão do **administrador** diz **em português simples o que o Luke quer fazer**: título (ex.: "Lançar despesas em lote pela conciliação"), as linhas principais ("Fornecedor: Posto Primavera"), o **total em destaque**, uma lista curta ("+ 12 outros"), um **alerta âmbar** quando há algo a conferir e **"Por que pede autorização: …"**. O texto técnico (rota e JSON) fica recolhido em **Ver detalhes técnicos** (nas telas do administrador).
- **Respostas do Luke organizadas**: o que o Luke escreve aparece em parágrafos, com listas e valores em R$ em **negrito** (ex.: cada casamento do extrato numa linha). Mensagem longa e corrida é separada em parágrafos e lista sempre que dá para fazer isso com segurança; o texto nunca é alterado nem cortado. O que a pessoa escreve continua como foi digitado.
- **Quem pediu é avisado do andamento, mesmo sem ser administrador**: quando o administrador decide, aparece na própria conversa um **aviso do sistema**, em uma pílula centralizada e discreta (nunca como balão do Luke nem seu): âmbar *"Fulano autorizou · executando…"*, verde *"Feito ✓"* (se o pedido era um lote e só parte deu certo, aparece em âmbar *"Feito em parte — 16 de 17. A administração vai conferir o restante"*; se nada foi feito, *"Nada foi feito"*), vermelha *"Fulano recusou — motivo"* (o motivo aparece só na recusa) ou *"Deu erro ao executar — a administração vai conferir"* (o chat não leva a mensagem do erro), âmbar *"Resultado incerto"*, cinza *"Expirou sem decisão"*, sempre com o nome da ação e a hora. Essas mensagens contam como não lidas (bolinha vermelha) e, quando chega o **"Feito ✓"**, o cachorro fica feliz. Só aparecem para pedidos feitos por dentro do chat.
- Aviso **"Este comprovante já foi enviado antes"** quando o mesmo arquivo já foi mandado (evita lançar em dobro).
- Aviso **"Parece uma dúvida de uso"** se a mensagem sem anexo começa com "como", "onde", "o que" ou "qual tela": a pessoa escolhe entre *Tirar dúvida agora* e *É um pedido mesmo*. Nada é desviado sozinho.
- **Limite diário** (20 pedidos e 30 anexos por padrão; o administrador não tem limite). Quando restam 5 ou menos, aparece "Restam N pedidos hoje". Ao zerar: "Você usou os N pedidos de hoje. Volta amanhã ou fale com o administrador." (as dúvidas continuam liberadas). Também há um freio de 20 mensagens por minuto.
- Se o Luke ainda não estiver conectado, a tela avisa "O Luke ainda não está conectado": os pedidos ficam guardados.
- Se o administrador desligar o chat, a aba mostra "O chat com o Luke está desligado".
- A tela avisa **"A administração pode ver esta conversa."**
- O que o Luke escreve e o que a pessoa escreve aparecem sempre como **texto** (nada é executado).

## Aba "Autorizações" (só administrador)

- Lista os pedidos **PENDENTES** de todos os agentes, com o mesmo cartão da tela Admin → Solicitações dos agentes: título claro, resumo (linhas, total, alerta, motivo), **Ver detalhes técnicos** (fechado), aviso de **"os dados mudaram desde o pedido"** (antes × agora), **Abrir tela**, **Autorizar** e **Recusar** (com observação opcional).
- **Autorizar executa a ação de verdade**, depois de uma confirmação (que repete o resumo). Em seguida o cartão mostra **"Executando…"** e depois **"Feito ✓ — (nome da ação)"** (ou o erro); ele não some da lista na hora. Se os dados mudaram desde o pedido, só autoriza com "Autorizar mesmo assim".
- O cachorro avisa com um balão "Você tem N pedidos esperando autorização" (com **Ver agora** e X) e acenando com a patinha; a aba mostra a quantidade. O balão e o aceno **param quando o administrador abre o painel ou fecha o balão** e **voltam quando chega um pedido novo** (mais pedidos que os já vistos). A **bolinha vermelha com o número continua** enquanto houver pedido pendente.
- **Ver histórico completo** abre Admin → Solicitações dos agentes (lá ficam o histórico, erros, "resultado incerto" e "tentar de novo").

## Quem liga o quê (administrador)

- **Usuários → Permissões → Acesso e Conta**: "Assistente Luke — novidades e ajuda" (vem ligado), "Conversar com o Luke — financeiro (BPO)" (vem desligado) e "Ver as conversas de todos com o Luke" (vem desligado; a tela de acompanhamento ainda não existe).
- **Admin → Agentes de IA → cartão "Chat do Luke"**: interruptor geral, agente que atende e limites do dia (veja o manual de Agentes de IA).

## Perguntas comuns

- **O Luke não aparece.** A pessoa está com "Assistente Luke" desligado e sem chat, é usuário externo (contador) ou está numa tela de tablet de setor.
- **A aba "Pedir ao Luke" não aparece.** Falta ligar "Conversar com o Luke" nas permissões da pessoa.
- **Mandei e ele não respondeu.** Pode estar ainda lendo (alguns minutos) ou não conectado; a mensagem fica guardada e a resposta aparece sozinha na conversa.
- **O sino não some.** Abra o sino ou toque em "Abrir"/fechar a faixa de novidade: tudo o que foi aberto fica marcado como visto neste aparelho.
