# Nota por e-mail com remetente e DANFE próprios — plano

Porte: média/grande (fiscal + e-mail). Sem mudança de schema. Complementa `PLANO.md` (hoje quem manda é a Focus). Nada aqui foi implementado.

## Objetivo
O e-mail da nota sair com o NOSSO remetente (SMTP da Hardt), texto nosso e a NOSSA DANFE + XML em anexo. Se o SMTP não puder mandar, cai para o envio atual pela Focus.

## 1. Como a "nossa DANFE" é gerada hoje
- **É PDF gerado no servidor, sem navegador.** Lib `@alexssmusica/node-pdf-nfe` (pdfkit por baixo), com o patch do projeto (`backend/patches/@alexssmusica+node-pdf-nfe+1.2.21.patch`: infAdFisco, `#` vira quebra de linha, sem folha "toco") e a logo `backend/assets/logo-danfe.png`. É essa DANFE que a equipe baixa/imprime.
- Três pontos chamam `gerarPDF(xml, {pathLogo})` com a mesma receita: `routes/notasFiscaisRoutes.js:401-430` (`GET /api/notas-fiscais/:id/danfe`), `controllers/pedidoController.js:2314-2346` (`GET /api/pedidos/:id/danfe`) e `services/impressaoLoteService.js:152-178` (`pdfDanfe`, com cache em `uploads/cache-fiscal/danfe-<chave>.pdf`; função não exportada e presa a `pedido`).
- `services/danfeHtmlService.js` (HTML de DANFE) **não é a DANFE da venda**: só é usado pelas notas de ENTRADA (`routes/notasEntrada.js:23`) e por um script de teste. Não serve para o e-mail.
- `backend/package.json` tem `pdfkit`, `pdf-lib`, `node-pdf-nfe`, `nodemailer@9.1.1`; **não tem** puppeteer/playwright/chromium; o `Dockerfile` (node:20-alpine) não instala navegador. Não precisamos de nenhum: o PDF já nasce no servidor.
- Conclusão: **a opção realista e recomendada é anexar o PDF que o app já gera.** Descartadas: Chromium headless (centenas de MB na imagem e memória, sem ganho, layout seria outro); anexar HTML (cliente abre mal, parece golpe); link para a DANFE (teria de abrir rota pública com token, e a DANFE de cliente não deve ficar pública; só como plano B futuro).

## 2. XML autorizado
`services/xmlNfeService.js:53` `obterXmlNotaApp(notaId)`: lê `uploads/xml-nfe/<chave>.xml` (volume) e, se não houver, baixa da Focus por `focusNfeService.baixarArquivo(caminho_xml_nota_fiscal)` e grava. Já é o que a DANFE usa. O anexo XML é essa string (`nfe-<numero>.xml`, `application/xml`). O PDF vai pelo mesmo caminho do cache de `impressaoLoteService` (`danfe-<chave>.pdf`): extrair para um serviço pequeno novo `danfePdfService.gerarDanfePdf(xml, chave)` usado só pelo código novo (não refatorar as 3 cópias existentes agora).

## 3. emailService.js
Hoje (`services/emailService.js`): `enviar(para, assunto, html)` sem anexo, config única `app_configs.email_config` (`ativo, host, port, secure, user, pass, from, fromName`), cache 30 s, `assertNaoAgente('EMAIL')`, nunca lança, devolve `{ok, motivo}` sem código de erro. A Régua (`cobrancaService.js:546`) e as rotas `/api/cobranca/canais/email*` e `admin-exec` usam essa config. Telas: Régua de Cobrança → Canais → "E-MAIL (SMTP)" (`ReguaCobrancaPage.jsx:788`). Hoje o canal e-mail da régua vem desligado por padrão (`canalEmail: false`).
Mudanças:
- **Reaproveitar a mesma config** (uma conta SMTP só). Não criar segunda config. Opcionais novos dentro de `email_config`: `fromNota`/`fromNomeNota`/`replyTo` (se ausentes, usa `from`/`fromName` atuais). Régua não muda de comportamento.
- `enviar(para, assunto, html, opcoes?)`: 4º parâmetro opcional `{ anexos, replyTo, from, timeoutMs }`. Sem o 4º, comportamento idêntico ao de hoje (régua intacta). `assertNaoAgente('EMAIL')` fica como está (teste `agentePolitica.test.js:1011` continua valendo).
- Devolver também `{ codigo, certezaNaoSaiu }` na falha (hoje só `motivo`), para o fallback decidir. `certezaNaoSaiu = true` só quando falhou ANTES de a mensagem começar a ser transmitida (SMTP desativado/incompleto, DNS, conexão recusada, TLS, login recusado, todos os destinatários recusados no envelope). Timeout, queda de socket ou erro no meio/fim do envio = ambíguo (`false`). A classificação exata dos códigos do nodemailer 9 tem de ser provada no teste com SMTP falso (não decidir de memória).
- Timeout de 20 s do SMTP é curto para anexo: usar 45 s no envio de nota.
- Mensagem nunca registra a senha; log só `host`, código e destinatário.
- Ajustar `routes/cobrancaRoutes.js:/canais/email` para salvar `fromNota`/`replyTo` só se o dono quiser tela; senão ficam editáveis via `admin-exec/cobranca-email-config` (hoje esse upsert sobrescreve o objeto inteiro: se esses campos novos existirem, ele os apagaria — acertar o merge ou não usar campos novos, ver pergunta 2).

## 4. Desenho do fallback (em `notaEmailService.enviar`)
Mantém tudo que já existe: `lerEmails` (1–10, formato), `notaEnviavel`, trava de 60 s (chave `nota|emails`, marcada antes de qualquer envio), `audit_logs` `NFE_EMAIL` depois do sucesso, evento `NFE_EMAIL_ENVIADO`.
1. SMTP ativo e completo? Não ⇒ Focus (`via: FOCUS`, motivo `smtp_inativo`).
2. Montar anexos (XML + PDF). Falhou ⇒ nada saiu ⇒ Focus (motivo `anexo_falhou`).
3. Enviar por SMTP. Sucesso ⇒ `via: SMTP`. Se algum destinatário foi recusado e outros aceitos ⇒ sucesso com aviso "não foi para: x".
4. Falha com `certezaNaoSaiu` ⇒ Focus (a mesma trava continua valendo; libera só se a Focus responder erro, como hoje).
5. Falha ambígua (timeout/queda) ⇒ **NÃO cai para a Focus.** Responde 502 "Não deu para confirmar o envio. Espere 1 minuto..." e a trava fica (o e-mail pode ter saído).
6. Todos os destinatários recusados pelo servidor ⇒ 400 "endereço recusado", sem fallback (a Focus mandaria para o mesmo endereço ruim).
Mostrar o caminho: `POST` devolve `{ ok, emails, via, aviso? }`; `audit_logs.detalhes` ganha `via`, `motivoFallback`, `remetente` (registros antigos sem `via` = FOCUS). Linha do tempo: mesmo título, detalhe "Para: ... · enviado pelo e-mail da Hardt" ou "· enviado pelo serviço de nota fiscal (e-mail padrão)". `GET /email` devolve `canal: { proprio: bool, remetente }` para a janela avisar "Sai de: notas@..." (sem expor senha) e, depois do envio, mostrar qual caminho foi. Texto continua "mandou", nunca "entregue".

## 5. E-mail, anexos, entregabilidade
- **Assunto:** `NF-e nº <número> — Hardt Salgados`. **Corpo** (HTML simples, mesmo estilo do `mensagemParaHtml` da régua, e versão texto): "Olá! Segue a nota fiscal nº <número> do seu pedido na Hardt Salgados, no valor de R$ <valor>. Em anexo: a DANFE (PDF) e o XML. Para conferir a autenticidade, consulte a chave de acesso no portal da SEFAZ: <link nfe.fazenda.gov.br/portal/consulta.aspx> — chave <44 dígitos>. Dúvidas, responda este e-mail." Valor e chave vêm do XML (`vNF`, chave), não de campo digitado.
- **Anexos:** DANFE PDF (esperado dezenas a poucas centenas de KB — medir no teste) + XML (poucos KB). Limite de segurança no código: recusa/fallback se passar de ~10 MB (Gmail aceita 25 MB total).
- **Destinatários:** mantém 10; um único e-mail com todos em `to` (ou `bcc` para não expor um cliente ao outro: decidir na implementação; recomendo `to` único porque são do mesmo cliente).
- **Remetente:** endereço de domínio próprio da empresa (ex.: `notas@` ou `nfe@` no domínio hardtsalgados), `Reply-To` = e-mail que a equipe lê.
- **Gmail/Workspace:** o Gmail só deixa o "De" ser a própria conta (ou um alias cadastrado em "Enviar e-mail como"); limites aproximados: 500 envios/dia na conta gratuita e 2.000/dia no Workspace. Hostinger: existe limite por hora/dia que varia por plano — conferir no plano contratado antes (não confirmado aqui). Nosso uso (algumas dezenas/dia) cabe nos dois.
- **O que o dono configura (leigo):** no provedor do domínio, três "carimbos de autenticidade" no DNS: SPF (diz quais servidores podem mandar em nome do domínio), DKIM (assinatura digital, o provedor gera a chave e você cola no DNS) e DMARC (diz o que fazer com e-mail suspeito; começar no modo "só monitorar"). Sem eles o e-mail da nota cai no spam do cliente. Quem cuida do DNS da empresa (Hostinger) cola os registros que o provedor de e-mail mostrar. Depois mandar um teste para um Gmail e um Outlook e conferir "autenticado" no cabeçalho.

## 6. Passos, arquivos, testes
**Backend (dev-backend)**
1. `services/emailService.js`: 4º parâmetro (anexos, replyTo, from, timeout), `codigo`/`certezaNaoSaiu`.
2. `services/danfePdfService.js` (novo, pequeno): `gerarDanfePdf(xml, chave)` com a mesma receita e o cache `uploads/cache-fiscal` (gravar só com `gravarCache` já existente: exportar de `impressaoLoteService` ou duplicar 10 linhas; não mexer no restante).
3. `services/notaEmailService.js`: caminho SMTP + fallback + `via` no log/resposta/GET; montagem de assunto/corpo; tradutor de erros.
4. `config/historicoCatalogo.js` (frase do `NFE_EMAIL_ENVIADO`, só acrescenta o trecho "via"), `pedidoHistoricoService.js:793` (passa `via`), `docs/historico-eventos.md`.
5. `tests/notaFiscalEmail.test.js` e `tests/helpers`: SMTP falso. Cenários: SMTP ok (anexos presentes, nomes certos, Focus NÃO chamada); SMTP inativo → Focus; recusa de login/conexão → Focus; timeout → 502 sem chamar a Focus e trava mantida; todos recusados → 400; anexo falha → Focus; clique duplo → 1 envio; audit falhando → sucesso; `assertNaoAgente` mantido; régua inalterada (chamada de 3 argumentos). **Nunca e-mail real**: usar servidor SMTP de captura local (porta alta, `smtp-server` ou socket mínimo só em teste) e a Focus falsa que já existe (`tests/helpers/focusFalso.js`), destinos só `@example.com`.
6. `manuais/abas/pedidos.md` e o da Régua (config compartilhada), novidade `public/novidade-...` se o texto da janela mudar.
**Frontend (dev-frontend):** `EnviarNotaEmailModal.jsx` mostra "Sai de: <remetente>" e o caminho usado depois do envio; texto "Vale só para este envio" mantido. Sem tela nova de configuração (config via Régua → Canais já existente).
**Estimativa:** backend ~1 dia, frontend ~meio dia, QA/ajustes ~meio dia + o tempo do dono para DNS/conta de e-mail.

## Critérios de aceite
1. Com SMTP configurado: chega do remetente da Hardt, assunto/corpo nossos, anexos DANFE (nossa, com logo) e XML; Focus não é chamada.
2. SMTP desligado/senha errada/servidor fora: sai pela Focus e a tela/linha do tempo dizem que foi pelo e-mail padrão.
3. Timeout do SMTP: não vai para a Focus, aviso de aguardar 1 min, trava mantida.
4. Régua de Cobrança continua mandando como antes (teste com 3 argumentos).
5. DANFE anexada idêntica à baixada pelo botão da DANFE (mesmo gerador e cache).
6. Produção: enviar uma nota real para o e-mail do dono e conferir remetente, anexos, "autenticado" (SPF/DKIM/DMARC) e que não foi para spam.
7. `npm test` e `npm run build` passam.

## Riscos
- DNS mal feito → spam/rejeição (mitigação: teste real antes de avisar a equipe; fallback Focus cobre indisponibilidade, mas NÃO cobre "foi para o spam").
- Senha SMTP é a mesma da régua: trocar a conta afeta os dois (aceitável; ver pergunta 2).
- `admin-exec/cobranca-email-config` e `/canais/email` regravam `email_config` inteiro: não perder campos novos.
- Sem entrega confirmada: SMTP aceito ≠ lido; manter o verbo "mandou".
- Memória da trava zera no deploy (já aceito no plano original).
- Não tocar em emissão/devolução; DANFE só LEITURA do XML.

## Perguntas indispensáveis ao dono
1. Qual endereço de remetente (ex.: `notas@` do domínio da empresa) e para onde devem ir as respostas (Reply-To)?
2. O SMTP já está configurado em produção (Régua de Cobrança → Canais → E-mail)? Se não, qual provedor (Google Workspace, Gmail comum ou Hostinger) e quem tem acesso ao DNS para colar SPF/DKIM/DMARC? Pode usar a mesma conta da régua ou prefere conta separada para notas?
