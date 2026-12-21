# Focus NFe — Guia de implementação (emissão de NF-e de produto)

> **Data:** 2026-07-23
> **Fonte:** documentação oficial em https://doc.focusnfe.com.br (índice completo em https://doc.focusnfe.com.br/llms.txt)
> **Referência completa de TODOS os campos da NF-e 4.00** (com correspondência às tags XML):
> https://campos.focusnfe.com.br/nfe/NotaFiscalXML.html
>
> Este guia foi montado a partir de 20 páginas da documentação oficial baixadas em 23/07/2026.
> Contexto CA-Hardt: o Conta Azul bloqueou a emissão de NF-e; vamos emitir a NF-e de **produto**
> (venda de salgados congelados, modelo 55) direto pelo app via Focus NFe. A NF-e continua sendo
> autorizada pela SEFAZ — a Focus é só o intermediário técnico (assina com nosso certificado A1,
> transmite, controla numeração, gera DANFE e guarda XML).

---

## 1. Visão geral e ambientes

A API é REST + JSON, com prefixo **`/v2`** em todas as rotas.

| Ambiente | URL base | Efeito |
|---|---|---|
| **Homologação** | `https://homologacao.focusnfe.com.br` | Testes de integração; documentos **sem validade fiscal nem tributária** |
| **Produção** | `https://api.focusnfe.com.br` | Documentos com validade fiscal — usar só quando a integração estiver pronta |

- A autenticação é **igual** nos dois ambientes; muda apenas a URL base e o **token** usado.
- Em homologação, a SEFAZ força o nome do destinatário para o texto padrão
  `NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL` (a doc usa exatamente esse texto
  como exemplo de `nome_destinatario`).
- **Exceção importante:** a API de **Empresas** (`/v2/empresas`) opera **exclusivamente no ambiente
  de produção** (`api.focusnfe.com.br`) — mesmo para cadastrar/configurar a empresa que vai emitir
  em homologação. Para testar o cadastro sem persistir, usar o parâmetro `dry_run=1`.
- TLS: conferir se o runtime precisa de configuração extra de HTTPS (em Node.js normalmente não
  precisa de nada; a ressalva da doc é principalmente para Java/truststore).

## 2. Autenticação

**HTTP Basic (RFC 7617)**: o **token** é enviado como **usuário** do Basic Auth e a **senha fica em
branco**. Não existe header de API key separado.

- `Authorization: Basic ` + Base64(`token:`) — note os dois pontos e nada depois.
- Cada empresa cadastrada recebe **dois tokens próprios**: `token_producao` e `token_homologacao`
  (devolvidos na resposta do cadastro da empresa — ver seção 3). Usa-se o token do ambiente
  correspondente à URL base.
- A `ref` (seção 4) é única **dentro do escopo do token**.

```bash
curl -u 'SEU_TOKEN_AQUI:' \
  https://homologacao.focusnfe.com.br/v2/empresas
```

Erro de autenticação devolve **HTTP 401** com corpo `text/html`: `HTTP Basic: Access denied`
(não é JSON — tratar esse caso à parte no client).

## 3. Cadastro da empresa

> A conta na Focus tem um token "de conta" (gerado no painel) que é usado para gerenciar empresas.
> O cadastro da empresa emissora pode ser feito pelo painel web da Focus ou por API.

### Endpoints (sempre em `https://api.focusnfe.com.br` — ver seção 1)

| Operação | Endpoint |
|---|---|
| Criar | `POST /v2/empresas` (query opcional `dry_run=1` para simular sem persistir) |
| Listar | `GET /v2/empresas` (filtros query: `cnpj`, `cpf`; paginação `offset`) |
| Consultar | `GET /v2/empresas/{id}` (`id` numérico interno da Focus) |
| Atualizar | `PUT /v2/empresas/{id}` (também aceita `dry_run=1`) |

### Campos principais do JSON (nomes exatos)

Campos de identificação/endereço (schema `EmpresaCreate`):

| Campo | Tipo | Observação |
|---|---|---|
| `nome` | string | Razão social |
| `nome_fantasia` | string | |
| `cnpj` | string | (ou `cpf` para pessoa física) |
| `inscricao_estadual` | integer | |
| `inscricao_municipal` | integer | (não se aplica à NF-e de produto, mas o campo existe) |
| `regime_tributario` | integer | 1=Simples Nacional · 2=Simples excesso de sublimite · 3=Regime Normal · 4=Simples Nacional MEI |
| `logradouro` | string | |
| `numero` | integer | |
| `complemento` | string | |
| `bairro` | string | |
| `municipio` | string | |
| `uf` | string | |
| `cep` | integer | |
| `telefone` | string | |
| `email` | string | |

Habilitação e comportamento:

| Campo | Tipo | Observação |
|---|---|---|
| **`habilita_nfe`** | boolean | **É este que habilita a emissão de NF-e (modelo 55)** |
| `habilita_nfce` | boolean | NFC-e (modelo 65) — não precisamos |
| `habilita_manifestacao` | boolean | Busca de NF-e recebidas (MDe) — hoje fazemos isso nós mesmos no `sefazDfeService` |
| `discrimina_impostos` | boolean | Cálculo automático dos impostos aproximados (Lei da Transparência) na nota |
| `enviar_email_destinatario` | boolean | Focus envia e-mail ao destinatário após emissão (produção) |
| `enviar_email_homologacao` | boolean | Idem, em homologação |
| `cpf_cnpj_contabilidade` | string | Alguns estados exigem (ex.: BA) |
| `orientacao_danfe` | string | `portrait` ou `landscape` |
| `arquivo_logo_base64` | string | Logo p/ DANFE — PNG até 200x200 px |

### Certificado digital A1 (nomes exatos dos campos)

| Campo | Formato |
|---|---|
| `arquivo_certificado_base64` | Arquivo **PFX/P12 codificado em base64** |
| `senha_certificado` | string — obrigatória apenas se `arquivo_certificado_base64` for informado |

Erros de validação do certificado (HTTP 422, `codigo: "erro_validacao"`, com `campo:
"arquivo_certificado_base64"` no array `erros`): senha errada / formato não-PFX, **certificado não
pertence ao CNPJ informado**, certificado **vencido**.

### O que a resposta devolve (schema `EmpresaResponse`)

Além do eco dos dados: `id` (inteiro — necessário para PUT/GET por id), e principalmente:

- **`token_producao`** e **`token_homologacao`** — os tokens que o nosso backend vai usar em todas
  as chamadas de NF-e (um por ambiente).
- `certificado_valido_de` / `certificado_valido_ate` / `certificado_cnpj` — para monitorar o
  vencimento do A1.
- `proximo_numero_nfe_producao` / `proximo_numero_nfe_homologacao` e `serie_nfe_producao` /
  `serie_nfe_homologacao` — a **numeração é controlada pela Focus**; esses campos podem ser
  definidos no cadastro/atualização (importante: ao migrar do Conta Azul, setar o próximo número
  e a série para continuar a sequência já usada — confirmar a série atual das notas emitidas
  pelo CA).
- `nfe_sincrono` / `nfe_sincrono_homologacao` — indicam se a conta está configurada para emissão
  síncrona (default `false` = fluxo assíncrono).
- `data_ultima_emissao`, `caminho_logo`, e as dezenas de flags de exibição da DANFE.

### Exemplo de criação (adaptado do exemplo oficial)

```bash
curl -u 'TOKEN_DA_CONTA:' -X POST \
  -H 'Content-Type: application/json' \
  -d '{
    "nome": "Nome da empresa Ltda",
    "nome_fantasia": "Nome Fantasia",
    "cnpj": "12345678000123",
    "inscricao_estadual": 1234,
    "regime_tributario": 1,
    "logradouro": "Rua João da Silva",
    "numero": 153,
    "complemento": "Loja 1",
    "bairro": "Vila Isabel",
    "municipio": "Curitiba",
    "uf": "PR",
    "cep": 80210000,
    "telefone": "4130333333",
    "email": "test@example.com",
    "discrimina_impostos": true,
    "enviar_email_destinatario": true,
    "habilita_nfe": true,
    "arquivo_certificado_base64": "MIIj4gIBAzCC...base64-do-pfx...==",
    "senha_certificado": "123456"
  }' \
  'https://api.focusnfe.com.br/v2/empresas?dry_run=1'
```

## 4. Emissão de NF-e — `POST /v2/nfe?ref=REFERENCIA`

### O conceito de `ref` (idempotência — crítico para nós)

- `ref` é query param **obrigatório**: identificador **único por token** que marca a emissão.
- Alfanumérica, **sem caracteres especiais** (sem acento, espaço, `@`, `/`...). O padrão sugerido
  pela doc é usar o **ID interno do nosso sistema** (ex.: id da tabela de notas do app).
- **Reuso:** se a autorização **falhar** (rejeição/erro antes de autorizar), pode-se **reenviar com
  a MESMA `ref`** após corrigir o payload. Depois de **autorizada** (mesmo que cancelada depois), a
  `ref` fica **presa àquele documento para sempre** — nunca reutilizar para outra nota.
- Reenviar uma `ref` cuja nota está em processamento devolve 422 `codigo: "pending_operation"`;
  já autorizada, 422 `codigo: "already_processed"`. Ou seja: **repetir o POST não emite em dobro**
  — mesma filosofia da nossa `referencia` do bot de WhatsApp.

### Fluxo assíncrono (padrão)

1. `POST /v2/nfe?ref=...` com o JSON da nota → API valida o schema e enfileira.
2. Resposta **HTTP 202** com `{ "cnpj_emitente": ..., "ref": ..., "status": "processando_autorizacao" }`.
3. Acompanhar por **consulta** (`GET /v2/nfe/REF`, seção 5) ou **webhook** (seção 9) até virar
   `autorizado` ou `erro_autorizacao`.

Quando o estado e a configuração da conta permitem, a emissão pode ser **síncrona** (flag
`nfe_sincrono` da empresa): a resposta vem **HTTP 201** já com `status: "autorizado"`, chave,
número e caminhos de XML/DANFE. **Implementar sempre tratando os dois casos** (201 e 202).

Respostas de erro imediatas: 400 (`requisicao_invalida`, ex.: falta a `ref`), 401 (token),
415 (`formato_invalido` — Content-Type errado/corpo vazio), 422 (`permissao_negada` = CNPJ do
emitente não autorizado no token; `erro_validacao_schema` = erro de validação com array `erros`
[{`mensagem`, `campo`}]).

### Campos do cabeçalho da nota (nomes exatos, schema `NFeRequest`)

Obrigatórios: **`natureza_operacao`**, **`data_emissao`**, **`tipo_documento`**,
**`finalidade_emissao`**, **`items`**.

| Campo | Tipo | Valores/observação |
|---|---|---|
| `natureza_operacao` | string | ex.: `"Venda de mercadoria"` |
| `data_emissao` | string ISO | ex.: `"2026-07-23T12:00:00-03:00"` |
| `data_entrada_saida` | string ISO | data de saída da mercadoria |
| `tipo_documento` | integer | 0=entrada · **1=saída** |
| `local_destino` | integer | 1=interna · 2=interestadual · 3=exterior |
| `finalidade_emissao` | integer | **1=normal** · 2=complementar · 3=ajuste · 4=devolução |
| `consumidor_final` | integer | 0=normal · 1=consumidor final |
| `presenca_comprador` | integer | 0=não se aplica · 1=presencial · 2=internet · 3=teleatendimento · 4=NFC-e entrega domicílio · 9=outros |
| `cnpj_emitente` | string | (ou `cpf_emitente`) |
| `nome_emitente`, `nome_fantasia_emitente` | string | |
| `logradouro_emitente`, `numero_emitente`, `bairro_emitente`, `municipio_emitente`, `uf_emitente`, `cep_emitente` | string | endereço do emitente |
| `inscricao_estadual_emitente` | string | |
| `regime_tributario_emitente` | integer | 1=Simples · 2=Simples excesso sublimite · 3=Regime Normal |
| `nome_destinatario` | string | |
| `cnpj_destinatario` | string | (ou `cpf_destinatario`) |
| `inscricao_estadual_destinatario` | string | |
| `indicador_inscricao_estadual_destinatario` | integer | 1=contribuinte ICMS · 2=contribuinte isento · 9=não contribuinte |
| `logradouro_destinatario`, `numero_destinatario`, `bairro_destinatario`, `municipio_destinatario`, `uf_destinatario`, `cep_destinatario`, `pais_destinatario`, `telefone_destinatario` | string | endereço do destinatário |
| `valor_frete`, `valor_seguro`, `valor_desconto`, `valor_outras_despesas` | number | totais |
| `valor_produtos` | number | soma dos itens |
| `valor_total` | number | total da nota (a SEFAZ **rejeita** se não bater com o somatório — rejeição 598 no exemplo da doc) |
| `modalidade_frete` | integer | 0=emitente (CIF) · 1=destinatário (FOB) · 2=terceiros · **9=sem frete** |
| `items` | array | itens (abaixo) |

> Campos existentes na API mas fora do resumo do OpenAPI baixado (aparecem no exemplo de consulta
> `completa=1` e na referência completa campos.focusnfe.com.br): `formas_pagamento` (array com
> `forma_pagamento` — `"01"` dinheiro, `"15"` boleto, `"90"` sem pagamento etc. —,
> `valor_pagamento`, `tipo_integracao`), `duplicatas`, `volumes`, `informacoes_adicionais_contribuinte`,
> transporte (transportadora/placa) e e-mail do destinatário (`email_destinatario`). Para nota de
> venda a prazo com boleto, ver a lista exata de valores em
> https://campos.focusnfe.com.br/nfe/NotaFiscalXML.html ("ver doc online").

### Campos de item (nomes exatos, schema `ItemNFe`)

Obrigatórios: **`numero_item`**, **`codigo_produto`**, **`descricao`**, **`cfop`**,
**`quantidade_comercial`**, **`valor_unitario_comercial`**, **`valor_bruto`**, **`codigo_ncm`**.

| Campo | Tipo | Observação |
|---|---|---|
| `numero_item` | integer | sequencial começando em 1 |
| `codigo_produto` | string | nosso código interno do produto |
| `descricao` | string | |
| `cfop` | string | ex.: `5101`/`5102` venda interna, `6101`/`6108` interestadual — **definir com o contador** |
| `codigo_ncm` | string | 8 dígitos (salgados congelados: NCM da tabela — **confirmar com o contador**) |
| `unidade_comercial` / `unidade_tributavel` | string | ex.: `UN`, `KG`, `CX` |
| `quantidade_comercial` / `quantidade_tributavel` | number | |
| `valor_unitario_comercial` / `valor_unitario_tributavel` | number | aceita até 6+ casas decimais |
| `valor_bruto` | number | quantidade × unitário |
| `inclui_no_total` | integer | 0=não · 1=sim (default da nota normal: 1) |
| `icms_origem` | integer | **0=nacional** · 1-7 estrangeira/conteúdo importado |
| `icms_situacao_tributaria` | string | CST/CSOSN — p/ Simples Nacional usa-se CSOSN (ex.: `102`, `500`); **definir com o contador** |
| `pis_situacao_tributaria` | string | ex.: `07` (isenta) / `49` / `99` — contador |
| `cofins_situacao_tributaria` | string | idem |
| `cest` | string | Código Especificador da ST — não consta no resumo OpenAPI baixado; nome do campo na referência completa: ver https://campos.focusnfe.com.br/nfe/NotaFiscalXML.html ("ver doc online") |

> Campos de valores de imposto (base, alíquota, `icms_valor`, `icms_base_calculo`, ST, FCP, IPI...)
> existem todos com o prefixo do tributo (visíveis no retorno `completa=1`); a lista completa está
> na referência de campos online. Para o nosso caso (Simples Nacional — confirmar), normalmente
> basta CSOSN + origem + PIS/COFINS por CST, sem destacar valores.

### Exemplo de JSON de emissão (adaptado da doc para venda de produto)

```bash
curl -u 'TOKEN_HOMOLOGACAO:' -X POST \
  -H 'Content-Type: application/json' \
  -d @nota.json \
  'https://homologacao.focusnfe.com.br/v2/nfe?ref=nf-app-12345'
```

`nota.json`:

```json
{
  "natureza_operacao": "Venda de mercadoria",
  "data_emissao": "2026-07-23T12:00:00-03:00",
  "data_entrada_saida": "2026-07-23T12:00:00-03:00",
  "tipo_documento": 1,
  "finalidade_emissao": 1,
  "local_destino": 1,
  "consumidor_final": 0,
  "presenca_comprador": 9,

  "cnpj_emitente": "12345678000123",
  "nome_emitente": "HARDT SALGADOS LTDA",
  "nome_fantasia_emitente": "Hardt Salgados",
  "logradouro_emitente": "Rua Exemplo",
  "numero_emitente": "100",
  "bairro_emitente": "Centro",
  "municipio_emitente": "Joinville",
  "uf_emitente": "SC",
  "cep_emitente": "89200000",
  "inscricao_estadual_emitente": "123456789",
  "regime_tributario_emitente": 1,

  "nome_destinatario": "NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL",
  "cnpj_destinatario": "99887766000155",
  "indicador_inscricao_estadual_destinatario": 9,
  "logradouro_destinatario": "Rua do Cliente",
  "numero_destinatario": "200",
  "bairro_destinatario": "Bairro",
  "municipio_destinatario": "Joinville",
  "uf_destinatario": "SC",
  "cep_destinatario": "89200000",
  "pais_destinatario": "Brasil",

  "modalidade_frete": 9,
  "valor_frete": 0,
  "valor_seguro": 0,
  "valor_desconto": 0,
  "valor_outras_despesas": 0,
  "valor_produtos": 150.00,
  "valor_total": 150.00,

  "items": [
    {
      "numero_item": 1,
      "codigo_produto": "COX-TRAD-CG",
      "descricao": "COXINHA DE FRANGO CONGELADA PCT 50UN",
      "cfop": "5101",
      "codigo_ncm": "16023220",
      "unidade_comercial": "PCT",
      "unidade_tributavel": "PCT",
      "quantidade_comercial": 10,
      "quantidade_tributavel": 10,
      "valor_unitario_comercial": 15.00,
      "valor_unitario_tributavel": 15.00,
      "valor_bruto": 150.00,
      "inclui_no_total": 1,
      "icms_origem": 0,
      "icms_situacao_tributaria": "102",
      "pis_situacao_tributaria": "07",
      "cofins_situacao_tributaria": "07"
    }
  ]
}
```

> CFOP/NCM/CST-CSOSN/CEST acima são **ilustrativos** — os valores reais de cada produto vêm do
> contador (ver seção 11). Dica da doc: usar `dry_run` não existe na emissão; o teste é o próprio
> ambiente de homologação. Existe também a **pré-visualização de DANFE sem valor fiscal**:
> `POST /v2/nfe/danfe` com o mesmo JSON (ou XML), retorna o PDF direto (`application/pdf`) — bom
> para conferir a nota com o contador antes de emitir.

## 5. Consulta — `GET /v2/nfe/REFERENCIA`

Query opcional: **`completa=1`** — inclui `requisicao_nota_fiscal` (o JSON completo da nota como
foi processada, com todos os campos calculados) e `protocolo_nota_fiscal` (dados do protocolo
SEFAZ: `numero_protocolo`, `data_recebimento`, `digest_value`, `status`, `motivo`).

### Status possíveis (campo `status`)

| `status` | Significado |
|---|---|
| `processando_autorizacao` | Na fila/na SEFAZ — consultar de novo depois (payload só tem `cnpj_emitente`, `ref`, `status`) |
| `autorizado` | Nota autorizada (`status_sefaz: "100"`, `mensagem_sefaz: "Autorizado o uso da NF-e"`) |
| `cancelado` | Cancelamento registrado (`status_sefaz: "135"`) — mantém os caminhos do XML/DANFE e ganha `caminho_xml_cancelamento` |
| `erro_autorizacao` | Rejeição/erro — vem `status_sefaz`, `mensagem_sefaz` e array `erros` [{`codigo`, `mensagem`}]. Corrigir e **reenviar com a mesma `ref`** |
| `denegado` | Não aparece nas páginas baixadas do OpenAPI, mas é um status previsto no protocolo NF-e (uso denegado por irregularidade fiscal do emitente/destinatário) — ver doc online: https://doc.focusnfe.com.br |

### Campos devolvidos quando autorizada

`cnpj_emitente`, `ref`, `status`, `status_sefaz`, `mensagem_sefaz`, **`chave_nfe`** (com prefixo
`NFe`, ex.: `NFe41190612345678000123550010000000221923094166`), **`numero`**, **`serie`**,
**`caminho_xml_nota_fiscal`**, **`caminho_danfe`** (e `protocolo` com `completa=1`).

404 = `{ "codigo": "nao_encontrado", "mensagem": "Nota fiscal não encontrada." }` (ref nunca usada).

## 6. Cancelamento — `DELETE /v2/nfe/REFERENCIA`

- **Síncrono** (fala com a SEFAZ na hora).
- **Prazo legal: até 24 horas após a emissão** (alguns estados permitem prazo maior).
- Corpo JSON obrigatório: `{ "justificativa": "..." }` — **15 a 255 caracteres** (400
  `requisicao_invalida` se fora disso).
- Resposta 200: `status` (`cancelado` | `erro_cancelamento`), `status_sefaz` (135 = evento
  registrado), `mensagem_sefaz`, `caminho_xml_cancelamento`.
- 422 `codigo: "nfe_nao_autorizada"` se a nota não estiver autorizada.

## 7. Carta de correção e inutilização de numeração

### Carta de Correção (CCe) — `POST /v2/nfe/REFERENCIA/carta_correcao`

- **Síncrono**. Corpo: `{ "correcao": "..." }` — **15 a 1000 caracteres**; opcional `data_evento`
  (ISO; default = agora).
- **Não pode corrigir:** valores/variáveis de imposto (base de cálculo, alíquota...), dados
  cadastrais que mudem remetente ou destinatário, data de emissão ou de saída. Para isso, o caminho
  é cancelar (dentro do prazo) e reemitir.
- Até **20 correções** por nota; **vale sempre a última**.
- Resposta: `status` (`autorizado` | `erro_autorizacao`), `status_sefaz` (135), `mensagem_sefaz`,
  `caminho_xml_carta_correcao`, `caminho_pdf_carta_correcao`, `numero_carta_correcao`.

### Inutilização — `POST /v2/nfe/inutilizacao`

- Normalmente **desnecessária**: a Focus controla a numeração automaticamente. Usar só em situação
  específica (ex.: buraco de numeração herdado da migração).
- **Síncrono**. Corpo obrigatório: `cnpj`, `serie`, `numero_inicial`, `numero_final`,
  `justificativa` (mín. 15 caracteres).
- Resposta: `status` (`autorizado` | `erro_autorizacao`), `status_sefaz` (102 = "Inutilizacao de
  numero homologado"), `mensagem_sefaz`, `serie`, `numero_inicial`, `numero_final`, `modelo` (55),
  `cnpj`, `caminho_xml`, `protocolo_sefaz`.

## 8. Envio por e-mail e download de XML/DANFE

### E-mail — `POST /v2/nfe/REFERENCIA/email`

- Corpo: `{ "emails": ["a@x.com", "b@y.com"] }` — array obrigatório, **máximo 10 endereços**.
- Envio em segundo plano (a API confirma na hora; o e-mail pode levar minutos).
- Só funciona para nota autorizada (400 `nfe_nao_autorizada` caso contrário).

### Download de XML e DANFE

A consulta devolve **caminhos relativos**:

- `caminho_xml_nota_fiscal` — ex.: `/arquivos/CNPJ/201906/XMLs/CHAVE-nfe.xml`
- `caminho_danfe` — ex.: `/arquivos/CNPJ/201906/DANFEs/CHAVE.pdf`
- `caminho_xml_cancelamento`, `caminho_xml_carta_correcao`, `caminho_pdf_carta_correcao`

O download é feito concatenando a **URL base do ambiente** (sem `/v2`) com o caminho, autenticado
com o mesmo Basic Auth. Ex.:
`https://api.focusnfe.com.br/arquivos/.../41190612345678000123...-nfe.xml`.

> Guardar o XML no nosso lado também (Google Drive da contabilidade, como já fazemos com as notas
> de entrada) — não depender só do armazenamento da Focus.

## 9. Webhooks (gatilhos) — `/v2/hooks`

Notificações automáticas por **POST JSON** na nossa URL quando o documento muda de estado — evita
ficar consultando em loop. Cada acionamento contém os dados de **um** documento.

### Criar — `POST /v2/hooks`

Corpo (`event` e `url` obrigatórios):

```json
{
  "cnpj": "12345678000123",
  "event": "nfe",
  "url": "https://cahardt-github.xrqvlq.easypanel.host/api/webhooks/focus-nfe"
}
```

Campos opcionais de segurança: **`authorization`** (valor a enviar) e **`authorization_header`**
(nome do header HTTP em que enviar) — usar para colocar um segredo nosso e validar no endpoint.

Resposta: objeto `Hook` com `id` (string, ex.: `"Vj5rmkBq"`), `url`, `authorization`,
`authorization_header`, `event`, `cnpj`.

### Eventos disponíveis (enum `event`)

`nfe` · `nfse` · `nfsen` · `nfce_contingencia` · `nfe_recebida` · `nfe_recebida_falha_consulta` ·
`nfse_recebida` · `cte_recebida` · `inutilizacao` · `cte` · `mdfe` · `nfcom` · `nfsen_recebida` · `dce`

Para nós interessa **`nfe`** (mudança de status das notas emitidas: autorizada, erro, cancelada).
`nfe_recebida` notificaria notas emitidas **contra** nosso CNPJ (hoje coberto pelo
`sefazDfeService` próprio).

### Demais operações

- `GET /v2/hooks` — lista todos os gatilhos do token.
- Consultar por id / excluir gatilho: não estão nas páginas baixadas — ver doc online
  (https://doc.focusnfe.com.br, seção Webhooks; presumivelmente `GET/DELETE /v2/hooks/{id}`,
  confirmar antes de usar).

### Payload recebido e política de retry

- O payload do POST é o **JSON com os dados do documento** (mesmo formato da consulta da seção 5 —
  `ref`, `status`, `chave_nfe`, caminhos etc.). Formato exato por evento: ver doc online.
- **Retry:** se a nossa URL falhar (indisponível ou resposta fora da família 2xx), a Focus
  **reenvia** em: **1 min → 30 min → 1 h → 3 h → 24 h**. Depois da última tentativa, **não reenvia
  mais** aquele evento. → Nosso endpoint deve responder 2xx rápido e, como rede de segurança, o
  worker deve ter um **fallback de consulta ativa** (`GET /v2/nfe/REF`) para notas paradas em
  `processando_autorizacao` há muito tempo.

## 10. Erros — códigos HTTP e formato

Formato padrão do JSON de erro:

```json
{
  "codigo": "erro_validacao_schema",
  "mensagem": "Erro na validação do Schema XML, verifique o detalhamento dos erros.",
  "erros": [ { "mensagem": "Tipo documento não pode ser vazio", "campo": "tipo_documento" } ]
}
```

| HTTP | `codigo` típicos | Quando |
|---|---|---|
| 400 | `requisicao_invalida`, `parametros_invalidos`, `nota_ja_existente` | Falta `ref`, justificativa fora do tamanho, JSON malformado, XML já importado |
| 401 | — (corpo `text/html`: `HTTP Basic: Access denied`) | Token errado/ausente — **não é JSON** |
| 404 | `nao_encontrado` | Ref/nota/gatilho inexistente |
| 415 | `formato_invalido` | Content-Type errado ou corpo vazio |
| 422 | `permissao_negada` (CNPJ do emitente não autorizado no token), `pending_operation` (nota ainda em processamento), `already_processed` (nota já autorizada), `erro_validacao_schema`, `erro_validacao` (empresa/certificado), `nfe_nao_autorizada` | Dados válidos sintaticamente mas não processáveis |

**Erros da SEFAZ** chegam como `status: "erro_autorizacao"` na consulta/webhook, com o código de
rejeição em `status_sefaz` e o texto em `mensagem_sefaz`. Exemplos citados na doc:

- `598` — "Total da NF difere do somatório dos valores que compõe o valor total da NF" (nosso
  `valor_total`/`valor_produtos` não bate com os itens — cuidado com arredondamento de centavos,
  mesma classe de problema que já tratamos no Asaas/CA).
- `215` — "Rejeição: Falha no schema XML".
- `102` — (inutilização) "Inutilizacao de numero homologado" (sucesso).
- `100` — "Autorizado o uso da NF-e" (sucesso). · `135` — evento (cancelamento/CCe) registrado.

Rate limit: **não documentado nas páginas baixadas** — ver doc online se necessário.

## 11. Plano de integração no CA-Hardt (esboço)

1. **Service novo `backend/services/focusNfeService.js`** — cliente HTTP (Basic Auth com senha
   vazia) + montagem do JSON da nota a partir do pedido/NF do app; expõe `emitir(ref, nota)`,
   `consultar(ref)`, `cancelar(ref, justificativa)`, `cartaCorrecao(ref, texto)`, `email(ref, emails)`,
   `baixarXml/baixarDanfe(caminho)`.
2. **Tokens em env vars do EasyPanel** (nunca no repo): `FOCUS_NFE_TOKEN_PRODUCAO`,
   `FOCUS_NFE_TOKEN_HOMOLOGACAO`, `FOCUS_NFE_AMBIENTE` (`homologacao`|`producao`) escolhendo a URL
   base. Segredo do webhook: `FOCUS_NFE_WEBHOOK_SECRET` (via `authorization`/`authorization_header`
   do gatilho).
3. **Cadastro da empresa**: uma vez, via painel ou `POST /v2/empresas` (com `dry_run=1` antes);
   certificado A1 já está no app (tabela `certificadoDigital`,
   `certificadoService.descriptografarCertificado()` devolve `{ pfx, senha }` →
   `pfx.toString('base64')` vira `arquivo_certificado_base64`). Setar `habilita_nfe: true` e — na
   virada — `serie_nfe_producao`/`proximo_numero_nfe_producao` continuando a sequência do Conta Azul.
4. **`ref` = id interno da nota no app** (idempotência de graça: reemitir após rejeição usa a mesma
   ref; clique duplo não duplica). Tabela nova tipo `NotaFiscalEmitida` guardando ref, status,
   chave, número, série, caminhos, XML baixado.
5. **Webhook público `POST /api/webhooks/focus-nfe` — FEITO (jul/2026).** Rota em
   `backend/routes/focusNfeWebhookRoutes.js`: valida o header `x-focus-secret` (comparação em tempo
   constante) contra a env `FOCUS_NFE_WEBHOOK_SECRET` ou, na falta dela, o `app_configs`
   `focus_nfe_webhook_secret` (gravado via `POST /api/admin-exec/focus-nfe-webhook-secret`
   `{ secret }`); grava cada evento na tabela `focus_nfe_eventos` (model `FocusNfeEvento`, com
   `payload` completo e flag `processado` para o futuro módulo de emissão) e responde 2xx rápido.
   Diagnóstico: `GET /api/admin-exec/diag-focus-nfe-eventos` (`?ref=` filtra). O gatilho
   `event: "nfe"` foi cadastrado no painel da Focus (Produção, CNPJ 08.766.459/0001-02) apontando
   para `https://cahardt-github.xrqvlq.easypanel.host/api/webhooks/focus-nfe`.
   **Worker de fallback — FEITO (08/2026).** `focusNfeEmissaoService.consultarPresas()`, chamado
   pelo bloco 12 do `scheduler.js` a cada 5 min: consulta na Focus (`GET /v2/nfe/REF`) toda nota
   em `PROCESSANDO` há mais de 3 min (janela de 7 dias, até 20 por rodada) e grava o status real.
   Só **lê** da Focus — nunca reemite, então não há risco de nota em dobro. Sem isso, um evento
   que a Focus desiste de reenviar (1min → 30min → 1h → 3h → 24h) deixava a nota "Processando" na
   tela, sem DANFE, e o pedido sem virar FATURADO, até alguém clicar "Atualizar" na mão.
   Rodar na hora: `POST /api/admin-exec/focus-nfe-consultar-presas` (body opcional
   `{ minutos, maxNotas }`).
6. **Homologação primeiro**, ponta a ponta (emitir → webhook → DANFE → cancelar → CCe), testado
   **em produção do nosso app** atravessando um deploy (regra do projeto), antes de trocar para
   `producao`.
7. **Matriz tributária: RESOLVIDA — ver seção 12.** As regras são iguais para todos os produtos
   (confirmado nos XMLs reais das notas do Conta Azul). Não precisa de campo fiscal por produto —
   só NCM, que é o mesmo para todos.
8. XML autorizado → salvar também no Google Drive da contabilidade (fluxo já existente das notas de
   entrada) e disponibilizar DANFE na tela do pedido.
9. **Permissões (pedido do dono, 23/07): cada tela nova entra no controle de permissões da aba de
   vendedores/usuários** — sugerido: `Pode_Ver_Notas_Fiscais` (fila/status/DANFE),
   `Pode_Emitir_NF` (emitir venda e devolução), `Pode_Configurar_NF` (painel de configuração,
   só gestão). Espelhar exatamente no frontend e backend (regra do projeto).

### Aprendizados da 1ª rodada de homologação (23/07/2026 — notas de ensaio reais)

- **Rejeição 703 "Data-Hora de Emissão posterior"**: `data_emissao` deve ser horário de
  **Brasília real** (`new Date(Date.now() - 3*3600*1000)` etiquetado `-03:00`) — UTC etiquetado de
  -03:00 fica 3h no futuro e a SEFAZ rejeita.
- **"IE do destinatário não informada"**: em SC, destinatário PJ com `indicador_inscricao_
  estadual_destinatario: 2` (isento) foi rejeitado. Para PJ contribuinte mandar indicador 1 +
  `inscricao_estadual_destinatario`. (MEI sem IE no cadastro: tratar na implementação — testar
  indicador 9 ou exigir IE no cadastro do cliente.)
- **"Duplicidade de NF-e" em homologação**: a empresa já emitiu NF-e de TESTE em 2014 (chave
  4214-09...) — a numeração de homologação começando em 1 colide. Corrigido pulando
  `proximo_numero_nfe_homologacao` (rota `focus-nfe-homolog-numeracao`). A numeração de PRODUÇÃO
  segue o CA (84844+) e não é afetada.
- Nota rejeitada é reenviada com a MESMA `ref` (confirmado na prática — retry natural).
- 1ª nota AUTORIZADA em homologação: perfil CPF, ref `teste-cpf-1784807511450`, nº 1 série 1.

---

## 12. Perfil fiscal REAL da Hardt (extraído dos XMLs das notas do Conta Azul)

> Extraído em 23/07/2026 das NF-e **84843, 84838 e 84835** (emitidas 22/07/2026 pelo CA), via
> `GET /v1/notas-fiscais/{chave}` da API do CA (`diag-nota-fiscal`). As três notas têm o MESMO
> perfil tributário em todos os itens — confirma que a regra é única para todos os produtos.

### Emitente (para o `POST /v2/empresas` da Focus)

| Campo Focus | Valor real (do XML) |
|---|---|
| `nome` | HARDT DOCES E SALGADOS LTDA |
| `nome_fantasia` | HARDT DOCES E SALGADOS LTDA |
| `cnpj` | 08766459000102 |
| `inscricao_estadual` | 255372744 |
| `inscricao_municipal` | 255372744 |
| `regime_tributario` | **1 (Simples Nacional)** — CRT=1 no XML |
| `logradouro` / `numero` | R 15 DE OUTUBRO, 170 |
| `bairro` | RIO BONITO (é o que consta no XML; o site diz Pirabeiraba — usar o do XML/cartão CNPJ) |
| `municipio` / `uf` / `cep` | Joinville / SC / 89239700 |
| `telefone` | 47988548476 |
| CNAE (informativo) | 1096100 (fabricação de alimentos e pratos prontos) |
| Série / numeração | **série 1**; último número emitido em 23/07 = **84843** → conferir o último no dia da virada e setar `serie_nfe_producao: 1` e `proximo_numero_nfe_producao` |

### Cabeçalho da nota (igual em todas)

| Campo XML | Valor | Campo Focus correspondente |
|---|---|---|
| `natOp` | `Venda de Mercadorias / Produtos` | `natureza_operacao` |
| `mod` / `serie` | 55 / 1 | (série na config da empresa) |
| `tpNF` | 1 (saída) | `tipo_documento: 1` |
| `finNFe` | 1 (normal) | `finalidade_emissao: 1` |
| `idDest` | 1 (operação interna SC) | `local_destino: 1` |
| `indFinal` | 0 (não é consumidor final) | `consumidor_final: 0` |
| `indPres` | 1 (presencial) | `presenca_comprador: 1` |
| `dhSaiEnt` | = data de emissão | `data_entrada_saida` |
| `modFrete` | 0 (por conta do emitente) | `modalidade_frete: 0` |
| `indPag`/`tPag` | 1 (a prazo); `tPag` varia: 01=dinheiro, 15=boleto | `formas_pagamento` (ver campos.focusnfe) |
| destinatário | sempre PJ com IE (indIEDest=1) | `indicador_inscricao_estadual_destinatario: 1` |

### Impostos por item (IGUAL para TODOS os produtos)

| Tributo | Valor real | Campo Focus |
|---|---|---|
| NCM | **19022000** (todos: massas alimentícias recheadas) | `codigo_ncm` |
| CEST | não informado | (omitir) |
| CFOP | **5101** (venda de produção própria, dentro de SC) | `cfop` |
| ICMS | **CSOSN 101** (Simples c/ permissão de crédito), origem **0** | `icms_situacao_tributaria: "101"`, `icms_origem: 0` |
| Crédito Simples | **`pCredSN` = 3,82%** + `vCredICMSSN` = 3,82% do valor do item | `icms_aliquota_credito_simples: 3.82` + `icms_valor_credito_simples` (calcular) |
| IPI | CST **99**, tudo zero | (informar `ipi_situacao_tributaria: "99"` ou omitir — conferir na doc de campos) |
| PIS | CST **49** (outras operações de saída), tudo zero | `pis_situacao_tributaria: "49"` |
| COFINS | CST **49**, tudo zero | `cofins_situacao_tributaria: "49"` |
| Totais de imposto | vICMS/vST/vIPI/vPIS/vCOFINS todos 0,00 (Simples) | (Focus calcula os totais) |

**Sem substituição tributária** em nenhuma das notas analisadas (vBCST/vST = 0).

### Informações adicionais (`infAdic/infCpl`) — catálogo COMPLETO (20 notas analisadas 23/07)

Campo na Focus: **`informacoes_adicionais_contribuinte`** (vira o `infCpl` do XML). **Separador de
linhas: `\n` (quebra de linha real) — desde 21/12/2026** (pedido do dono: nome, pedido e observação em
linhas próprias; textos legais separados embaixo). Provado em homologação (13 notas, 12/2026): o DANFE
oficial da Focus (o PDF que o app usa desde 19/12) **só quebra linha com `\n`**. LF real e a sequência
barra+n geram o MESMO XML (a Focus grava a barra+n LITERAL no `infCpl`); `\n\n` gera linha em branco;
`#`, `|`, `;` e `<br>` saem LITERAIS no PDF. (Antes — até 20/12 — o separador era `#`, como o CA fazia:
ficava tudo num parágrafo só com os `#` impressos. **Notas antigas continuam com `#` no XML**, por isso
todo leitor aceita os dois formatos.)

Tudo é montado por **uma função só**: `montarInfoComplementar({ proprias, legais })` em
`backend/utils/infoComplementarNfe.js` — `proprias` (linhas do documento, na ordem) + linha em branco +
`legais` (crédito de ICMS e textos legais). Texto livre (nome fantasia, observação, motivo, nome de produto)
passa por `higienizarTexto`: remove `#`, CR/LF, a sequência barra+n e quebras Unicode — ninguém consegue
injetar quebra. O `#` de `Pedido #N`, `BN#N` e `DEV#N` é legítimo e fica. Se o texto não couber no quadro, o
DANFE reduz a fonte / abre a folha 2/2 (a Focus cuida); não há corte do nosso lado — o leiaute limita o
`infCpl` a 5000 caracteres (nota de teste com ~4.400 caracteres autorizou normalmente).

**Formato (21/12/2026): UMA informação POR LINHA, linha em branco antes dos textos legais:**
```
PADARIA PAO QUENTE                    <- nome fantasia em MAIÚSCULAS (só CNPJ; omitido se vazio ou igual à razão social)
Pedido #4821                          <- linha própria
Obs: Entregar na porta dos fundos     <- observação do pedido (só se houver; sem anotação interna)
PROMO - Pão Francês; ...              <- demais linhas próprias do documento (PROMO / Cobrança / DEVOLUCAO REFERENTE... / bonificação)
                                      <- linha em branco
PERMITE O APROVEITAMENTO DO CREDITO DE ICMS NO VALOR DE R$ 12,34, CORRESPONDENTE A ALIQUOTA DE 1,25%, ...
DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL.
NAO GERA DIREITO A CREDITO FISCAL DE IPI.
```
Ordem na venda: fantasia · `Pedido #N` · `Obs: ...` · `PROMO - ...` · `Cobrança: ...` · (linha em branco) · crédito de ICMS (só CNPJ) · textos legais. Devolução de venda: fantasia · `Pedido #N` · `DEVOLUCAO REFERENTE SUA NF...` · (em branco) · crédito de ICMS (só CNPJ) · textos legais. Bonificação: fantasia · `Bonificação BN#N` · `Obs: ...` · `MERCADORIA ENTREGUE EM BONIFICACAO...` · (em branco) · textos legais. No **regime normal** (a partir de 01/01/2027) `linhasLegais` devolve vazio: só as linhas do documento, sem linha em branco. O Simples e o regime normal usam a mesma função.

**Leitura (achar o pedido no infCpl):** `numeroPedidoDoInfCpl(xmlOuTexto)` (mesmo arquivo) — regex `/(?:^|[#>\n]|\\n)\s*(?:Referente ao )?pedido\s*#?(\d+)/i`: "Pedido" no início do infCpl ou depois de `#` (formato antigo), `>` (abertura da tag), LF real ou a sequência barra+n (formato novo). Ancorada: NÃO casa um "pedido #12" escrito dentro de uma observação ("Obs: igual ao pedido #12"), o que vincularia a nota ao pedido errado. Usada em `xmlNfeService.vincularXmlAoPedido` e nas duas rotas de diagnóstico do `adminExec`. O DANFE em HTML (`danfeHtmlService`) converte barra+n em quebra via `quebrasReaisDoInfCpl`; o gerador próprio de reserva (patch do `node-pdf-nfe`) quebra em barra+n **e** em `#` não seguido de dígito (notas antigas).

O texto de hoje tem DUAS partes:

**Parte 1 — vem do NOSSO app** (já existe pronta em `syncPedidosService.js:251-252`, enviada ao CA
como `observacoes` da venda — na Focus é só reusar o mesmo montador):
- Nome fantasia em MAIÚSCULAS (CNPJ, quando houver e diferente da razão social)
- `Pedido #<numero>` em linha própria e, na linha seguinte, `Obs: <observação do pedido>` (ex.: `ENCAIXE DE ENTREGA`, texto livre; `#` e quebras viram espaço). *Até 20/12/2026 era `Pedido #N - obs` na mesma linha.*
- `PROMO - <nomes dos itens em promoção>` (quando houver item em promoção)
- `Cobrança: Vendedor responsável` / `Cobrança: Escritório responsável` (condições especiais)

**Parte 2 — o CA acrescenta na emissão; com a Focus, o NOSSO montador passa a acrescentar:**
1. (depois do crédito de ICMS, abaixo) Sempre: `DOCUMENTO EMITIDO POR ME OU EPP OPTANTE PELO SIMPLES NACIONAL.` +
   `NAO GERA DIREITO A CREDITO FISCAL DE IPI.`
2. (vem ANTES dos textos legais) Destinatário CNPJ (CSOSN 101): `PERMITE O APROVEITAMENTO DO CREDITO DE ICMS NO VALOR DE R$
   <soma dos vCredICMSSN>, CORRESPONDENTE A ALIQUOTA DE 3,82%, NOS TERMOS DO ART. 23 DA LC
   123/2006.`
3. Linha da Lei da Transparência (`Trib aprox R$: X Federal, Y Estadual ... Fonte:
   IBPT/empresometro.com.br`): nas notas de CPF sempre; apareceu também em nota CNPJ de
   consumidor final (84761 tem IBPT **e** crédito juntos). Na Focus sai automática com
   `discrimina_impostos: true` na empresa — **não** montar manualmente (senão duplica; conferir em
   homologação como a Focus posiciona a linha).

Exemplo real completo (nota 84843, CNPJ): ver seção acima. Exemplo CPF (84787):
`Pedido #2213 - ENCAIXE DE ENTREGA ...` (formato antigo: `Referente ao pedido #2213` em linha separada)
+ linha IBPT + os dois textos do Simples (sem linha de crédito).

### ⚠️ Terceiro documento descoberto: NF-e de DEVOLUÇÃO de venda

A nota **84808** (21/07) não é venda: é **devolução** — `finNFe=4`, `tpNF=0` (entrada), natOp
`Devolucao de venda`, CFOP **1201**, com `NFref` apontando a chave da NF original (84730) e
observação manual `DEVOLUCAO REFERENTE SUA NF N 1-84730 DE 17/07/2026`. Isso era emitido dentro do
CA (à mão pelo escritório) quando o cliente devolve mercadoria.

**⚠️ DENTRO DO MVP (confirmado pelo dono 23/07: devolução acontece TODOS OS DIAS — eles nunca
cancelam nota, sempre emitem devolução).** Implementar junto com a venda: botão "Emitir NF de
devolução" na conferência de devoluções do Caixa (módulo já existente), pré-preenchido com a nota
original do pedido (o app guarda o vínculo pedido→NF), itens/quantidades da conferência física e a
observação no padrão acima. Campos Focus: `finalidade_emissao: 4`, `tipo_documento: 0`,
`natureza_operacao: "Devolucao de venda"`, CFOP 1201, nota original referenciada
(`notas_referenciadas`/chave — conferir nome exato do campo na doc de campos).

#### 🔴 Referência da nota de origem **POR ITEM** (NT 2025.002 v1.51 — VC02-14 / VC03-20)

A partir da NT 2025.002 v1.51 a referência da nota de origem passa a ser feita **por item**
(no lugar do cabeçalho `NFref`/`notas_referenciadas` — **os dois juntos são rejeitados**, ver
"Referência da origem" abaixo): toda NF-e com `finalidade_emissao = 4` (devolução) precisa
apontar o documento de origem **dentro de cada item** — a chave de acesso e o **número daquele
item na nota ORIGINAL**. Sem isso a SEFAZ rejeita com **321**.

**Prazos:** homologação já valida desde **01/09/2026**; **produção passa a exigir em 05/10/2026**.

**Campos na API da Focus**, dentro de cada objeto de `items`:

| Campo Focus | Tag NF-e | Tamanho | O que é |
|---|---|---|---|
| `chave_acesso_dfe_referenciado` | `DFeReferenciado/chaveAcesso` | String[44] | chave da NF-e da VENDA |
| `numero_item_dfe_referenciado` | `DFeReferenciado/nItem` | String[3] | nº do item **na nota original** |

> ⚠️ **`numero_item_dfe_referenciado` não é `numero_item`.** `numero_item` é o índice do item na
> nota que estamos emitindo agora; o outro é a posição daquele produto na nota de venda antiga —
> os dois quase nunca coincidem.

**Como o app resolve o `nItem`** (`focusNfeEmissaoService.itensDaNotaOriginal`) — cascata, a
primeira fonte que responder ganha:

1. **`payloadEnviado.items`** da `NotaFiscalApp` da venda (fonte `payload`) — primária. É banco,
   síncrono, sem rede; existe para toda nota emitida pelo app. Esta resolução roda **dentro do
   clique que registra a devolução no Caixa**, então não pode depender de download.
2. **XML no volume local** `backend/uploads/xml-nfe/<chave>.xml` (fonte `xml-local`), lido por
   `xmlNfeService.lerXmlLocal` e parseado por `sefazDfeService.parseProcNFe` — também sem rede.
3. **XML do Conta Azul** (fonte `xml-ca`) — chama a API do CA **e grava o XML no volume**; vai
   dentro de `try/catch` e só como último recurso, para nota antiga do CA. Pode ser desligada com
   `itensDaNotaOriginal({ ..., permitirRede: false })` — nesse caso a função para nas duas fontes
   locais e devolve `redeNecessaria: true`. É o que a simulação em massa usa para não disparar
   centenas de GETs sequenciais no Conta Azul.

O casamento item devolvido → item da origem (`acharItemOrigem`) tenta, nesta ordem: código exato →
código exato contra o UUID do produto → código ignorando zeros à esquerda → descrição normalizada.
Sempre comparando **como string** (`Number()` perderia o zero à esquerda do código).

A linha escolhida é **consumida** (Set `usados`, criado uma vez por devolução e passado como 4º
argumento): duas linhas devolvidas do mesmo produto apontam linhas **diferentes** da nota de
origem, em vez de repetirem o mesmo `nItem`. Entre as linhas livres fica com a primeira cuja
quantidade comporte a devolvida. Se **todas** as candidatas já foram consumidas (a devolução tem
mais linhas daquele produto do que a nota original), a função devolve `null` e a emissão é
**recusada** — mesmo caminho de erro do "não consta na NF-e", com mensagem própria dizendo que o
produto aparece menos vezes na nota de origem do que nas linhas devolvidas. A devolução continua
registrada (estoque creditado, cobrança cancelada) e restam o botão "Emitir novamente" e a
emissão manual. **Não** se reaproveita o `nItem`: não se sabe como a SEFAZ trata duas linhas
apontando o mesmo item de origem — se rejeitar, reaproveitar só pioraria a mensagem; se aceitar,
teria sido autorizado documento fiscal errado, e desfazer isso é cancelamento em 24h ou carta de
correção (que não corrige valor). O 5º argumento opcional (`saida`) recebe
`motivo: 'linhas-esgotadas'` nesse caso, para o chamador distinguir as duas recusas; as duas
rotas de diagnóstico passam o mesmo argumento e relatam a mesma recusa.
*Nunca foi observado nota de origem com o
mesmo produto em duas linhas: o caminho de criação da devolução agrupa por `produtoId`. O consumo
é precaução, não correção de caso visto.*

**Chave da nota de origem:** a emissão usa `normalizarChaveNFeTolerante` (`utils/documento.js`),
não a estrita. Motivo: `pedidos.nfe_chave` é gravada **crua** da API do Conta Azul
(`pedidoController` → `nfeChave: nota.chave_acesso`), então pode chegar com prefixo `NFe` ou com
pontuação — a regra estrita devolveria `''` e passaria a recusar devolução que **hoje** emite. A
tolerante tenta: 44 posições alfanuméricas → sem o prefixo `NFe` → só dígitos; e só devolve `''`
quando não há chave utilizável. Para chave que o próprio app grava já normalizada (notas de
entrada, DFe) continue usando a estrita.

**Quando o `nItem` não é encontrado, a nota NÃO é emitida** (não se inventa `nItem`): o motivo é
gravado em `NotaFiscalApp.mensagemSefaz` com `status: 'ERRO'` — a aba Devoluções mostra
"✕ Rejeitada: …" e o botão vira "Emitir novamente" — e o erro sobe como hoje (HTTP 400).
**A devolução continua registrada, o estoque creditado e a cobrança cancelada.**

**Interruptor** — chave `nfe_devolucao_ref_item` em `app_configs`:

| Valor | Efeito |
|---|---|
| `auto` *(padrão)* | liga em homologação **ou** quando a data de Brasília ≥ `2026-10-05` |
| `sempre` | força ligado (para testar em produção antes do prazo) |
| `nunca` | força desligado (válvula de escape se algo der errado na virada) |

> ⚠️ A chave é **separada de propósito** — nunca colocar esse ajuste dentro de `focus_nfe_config`:
> o `PUT /api/config-notas/emissao` reescreve aquele objeto inteiro com só três campos, e um campo
> extra ali seria apagado em silêncio quando alguém salvasse a tela de Configurações.

**Onde se liga (tela + rotas):** Configurações → seção **NF-e de devolução — referência por item**
(dentro do bloco "Notas & Certificado", que só é renderizado para `admin`/`configuracoes.edit`).
Até 08/2026 a chave só existia por comando técnico; agora tem botão nessa seção e um lembrete
periódico (`AlertaDevolucaoRefItem.jsx`) que hoje aparece **só para o Clarkson**. **Não** existe
aviso do estado da chave no Caixa nem em Pedidos → Devoluções.

| Rota | Permissão | Para que serve |
|---|---|---|
| `GET /api/config-notas/devolucao-ref-item` | **qualquer usuário logado** (`verificarAuth`, sem `checkConfig`) | lê o estado da chave. Consumidores hoje: o **lembrete periódico** (`AlertaDevolucaoRefItem.jsx`, montado no `App.jsx` e exibido **só para o Clarkson**) e a **seção de Configurações** (`NotasCertificadoConfig.jsx`). Ficou sem `checkConfig` porque o lembrete roda em qualquer tela do app, fora do bloco de Configurações — **não** porque exista aviso no Caixa ou em Pedidos → Devoluções (não existe) |
| `PUT /api/config-notas/devolucao-ref-item` | `admin` **ou** `configuracoes.edit === true` (`checkConfig`) | o **botão**: grava `auto` / `sempre` / `nunca` |

Resposta do `GET`:

```json
{
  "chave": "nfe_devolucao_ref_item",
  "modo": "auto",                       // o que está guardado
  "modos": ["auto", "sempre", "nunca"], // valores aceitos pelo PUT
  "ligado": false,                      // resultado EFETIVO de refItemLigada()
  "definido": false,                    // false = não há escolha VÁLIDA gravada; vale o padrão 'auto'
  "obrigatorioEm": "2026-10-05",
  "diasRestantes": 34,                  // negativo depois do prazo
  "ambiente": "producao",
  "atualizadoEm": null,
  "atualizadoPorNome": null,
  "podeEditar": true                    // a MESMA conta do backend — a tela não repete a regra
}
```

> `ligado` vem da própria `focusNfeEmissaoService.refItemLigada()`, não de uma cópia da regra: o
> aviso da tela nunca pode mostrar um estado diferente do que a emissão vai fazer.
> ⚠️ `permissoes.configuracoes` é **objeto**, não booleano — `!!perms.configuracoes` liberaria
> quem só tem `view`. Por isso o `GET` devolve `podeEditar` já calculado no backend.

O `PUT` recusa qualquer valor fora dos três com **400** e mensagem em português, e grava um
`audit_logs` com ação `ALTERAR_NFE_DEVOLUCAO_REF_ITEM` (de → para, efeito e ambiente, quem e
quando) **fora** do caminho crítico — falha no log não desfaz a gravação.

```bash
# ler o estado (qualquer usuário logado)
curl -s -H "Authorization: Bearer $TOKEN" "$URL/api/config-notas/devolucao-ref-item"

# virar a chave (precisa de configuracoes.edit)
curl -s -X PUT -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"modo":"sempre"}' "$URL/api/config-notas/devolucao-ref-item"
```

**Diagnóstico (somente leitura, não emitem nada):**

```bash
# uma devolução: fonte usada, itens da nota de origem e o nItem casado de cada item devolvido
curl -s -H "x-admin-secret: $ADMIN_SECRET" \
  "$URL/api/admin-exec/diag-devolucao-ref-item?numero=49"

# simulação em massa: quantas devoluções resolveriam e quais falhariam (com motivo)
curl -s -H "x-admin-secret: $ADMIN_SECRET" \
  "$URL/api/admin-exec/diag-devolucoes-ref-item-simulacao?dias=90"
```

Baldes da simulação em massa (`?dias=90&limite=300`, teto de 2000 por chamada; devoluções mais
recentes primeiro, `truncado: true` quando o período tem mais do que o limite):

| Balde | O que é |
|---|---|
| `resolveriam` | a referência por item resolve — a virada não muda nada |
| `falhas` | emitiriam hoje, mas a referência por item **não** resolve → é o que a virada quebraria |
| `precisamXmlDoCA` | indeterminado **aqui**: só o XML do Conta Azul resolveria, e esta rota não busca. Conferir uma a uma na rota individual |
| `listaChaveSoPelaRegraTolerante` | chave da NF de venda gravada fora do padrão: resolve pela regra tolerante, **não** resolveria pela estrita. **Deve vir vazio** — é a prova de que a troca de normalização não tirou nota nenhuma do ar |
| `naoAplicaveis` | já não emitem hoje, com ou sem a virada (sem chave por **nenhuma** das duas regras, ou já com NF de devolução do CA) |

> `resolveriam` + `falhas` + `precisamXmlDoCA` + `naoAplicaveis` fecham o total analisado.
> `listaChaveSoPelaRegraTolerante` é **aviso sobreposto**, não um balde exclusivo: a mesma
> devolução pode aparecer nele e em qualquer um dos outros.

> A rota em massa é **somente leitura de verdade** (não emite, não grava, não chama o Conta Azul).
> A rota individual **não emite nota**, mas pode baixar o XML da nota de origem no CA e guardá-lo
> em `uploads/xml-nfe` — cada resposta declara isso nos campos `somenteLeitura` / `observacao`.

**Que população a simulação mede** (campo `escopo` da resposta): o filtro espelha as travas reais de
`emitirDevolucao` — `status === 'ATIVA'`, especial (`dev.tipo === 'ESPECIAL'` **ou**
`pedidoOriginal.especial`) e, dentro do laço, `notaDevolucaoCA` e "sem chave da NF-e original".
**Não** filtra bonificação: `emitirDevolucao` não tem trava de bonificação (só `emitirVenda` tem),
então devolução de pedido de bonificação com chave de NF-e legada do CA **entra na conta** — se
fosse filtrada, o número que decide a virada erraria para o lado otimista. As travas que a
simulação **não** reproduz (cadastro do cliente incompleto, cliente sem CPF/CNPJ, devolução sem
itens, idempotência, rejeição da SEFAZ) já barram a emissão hoje, com ou sem a virada, e por isso
ficam fora — a resposta lista todas em `escopo.travasDaEmissaoNAOSimuladas`.

**Rota individual — `travasDaEmissao`:** devolve as travas de `emitirDevolucao` na ordem em que ela
as aplica, cada uma com `bloqueia` e `gravaMotivo`, mais `primeiraQueBloqueia` e `emitiriaHoje`.
`gravaMotivo: false` quer dizer que aquela trava falha **antes** de a `NotaFiscalApp` existir: nada
é gravado, a aba Devoluções **não** mostra texto vermelho e o motivo aparece só no aviso do momento
do clique. Hoje **só** as falhas de referência por item e as recusas da Focus/SEFAZ gravam motivo.

#### Referência da origem: POR ITEM **ou** no cabeçalho — NUNCA os dois (PROVADO em homologação, 17/11/2026)

**Prova (homologação Focus, 17/11/2026):** a SEFAZ **rejeita** a NF-e de devolução com a referência no
cabeçalho (`notas_referenciadas`) **e** por item (`chave_acesso_dfe_referenciado` +
`numero_item_dfe_referenciado`) ao mesmo tempo: *"Rejeicao: NF-e com referenciamento de documento a
nivel de nota e a nivel de item"*. Autoriza quando vai **só por item** ou **só no cabeçalho**
(NT 2025.002 v1.53).

Regra no código (`focusNfeEmissaoService`, devolução de venda e devolução de bonificação):

```js
...(usarRefItem ? {} : { notas_referenciadas: [{ chave_nfe: chaveOriginal }] }),
```

Com a referência por item ligada (`nfe_devolucao_ref_item` em `auto`/`sempre`, e a nota casou os
itens) **não** se manda o cabeçalho; com `usarRefItem` falso (`nunca`, ou `auto` sem casamento) vai só
o cabeçalho.

**Falha no casamento por item NÃO cai para o cabeçalho:** com a referência por item ligada
(modo `auto` em produção a partir de 05/10/2026, em homologação sempre; ou `sempre`), se o app não
conseguir casar os itens com a nota original (XML indisponível, produto ausente na nota, linhas
esgotadas), a emissão é **BLOQUEADA** com mensagem clara: a devolução fica registrada
(estoque/cobrança já ajustados) e a nota é reemitida manualmente pelo botão da aba Devoluções depois
de corrigir. Só o modo `nunca` envia o cabeçalho. Resultado dos testes: "Resultado da prova" abaixo.

**Resultado da prova (homologação Focus real, 17/11/2026, código sem wrappers):** todas AUTORIZADAS.
Devolução de venda: modo `auto` parcial (NF 5018, só item, nItem 1), `nunca` parcial (NF 5020, só
cabeçalho), `sempre` parcial (NF 5022, só item, nItem 2), `auto` total de 2 itens (NF 5024, nItem 1 e 2).
Devolução de bonificação (CFOP 1949): `auto` (NF 5026, só item) e `nunca` (NF 5028, só cabeçalho).

### Venda para CPF (pessoa física / consumidor final) — perfil DIFERENTE

> Extraído das NF-e reais **84791** (Fabiano Rodrigues) e **84787** (Jozileia Mews Ebert), ambas
> de 21/07/2026. É o segundo (e último) perfil de emissão — o que muda quando o destinatário é
> CPF em vez de CNPJ:

| Campo | CNPJ (empresa/MEI) | CPF (pessoa física) |
|---|---|---|
| `natOp` → `natureza_operacao` | `Venda de Mercadorias / Produtos` | **`Venda a Nao Contribuinte`** |
| `indFinal` → `consumidor_final` | 0 | **1** |
| `indIEDest` → `indicador_inscricao_estadual_destinatario` | 1 (com IE) ou 2 (isento — MEI sem IE) | **9 (não contribuinte)** |
| Destinatário | `cnpj_destinatario` + `inscricao_estadual_destinatario` (se tiver) | **`cpf_destinatario`** (sem IE) |
| ICMS | **CSOSN 101** + crédito 3,82% (`pCredSN`/`vCredICMSSN`) | **CSOSN 102** (sem direito a crédito — sem campos de crédito) |
| `infCpl` | linha do crédito de ICMS 3,82% (LC 123/2006) | **sem** linha de crédito; em vez disso vai a linha da **Lei da Transparência** (`Trib aprox R$: X Federal, Y Estadual... Fonte: IBPT`) e o XML leva `vTotTrib` |
| CFOP | 5101 (ver observação de revenda abaixo) | 5101 (igual — não muda para 5102 por ser PF) |
| Demais (NCM, PIS/COFINS 49, IPI 99, modFrete 0, série) | iguais | iguais |

- **Regra de decisão no montador do JSON: `cliente.cpf` presente → perfil CPF; senão → perfil
  CNPJ.** MEI sem IE (ex.: nota 84841) continua no perfil CNPJ, só com `indIEDest=2` e sem o campo
  de IE. CSOSN segue o destinatário: CNPJ=101, CPF=102.
- Os valores "Trib aprox" (IBPT) das notas de CPF: nas duas notas reais deram **13,45% federal +
  12,0% estadual** do total. Na Focus, o flag **`discrimina_impostos: true`** na empresa calcula e
  imprime isso automaticamente — não precisamos calcular.
- **Sobre o "CPF 17% / CNPJ 12%" dito pelo dono (23/07):** esses percentuais **não aparecem nos
  XMLs** — no Simples Nacional a nota não destaca alíquota de ICMS (17% é a alíquota interna
  padrão de SC e 12% a de alimentos, mas nota do Simples sai sem destaque). A diferença real entre
  CPF e CNPJ na nota é a da tabela acima (CSOSN 101 c/ crédito vs 102 sem). Os 17%/12% devem ser
  regra de **precificação** (margem/preço por tipo de cliente), que já vive no app — não entra na
  emissão. Confirmar com o dono/contador se há algo além disso.

### CFOP de REVENDA — única variação POR PRODUTO encontrada

Na nota 84841 apareceram itens com **CFOP 5102** (revenda de mercadoria adquirida de terceiros)
misturados com itens 5101 (produção própria) — ex.: `2-FR-ESPETINHO FRANGO C/BAC.` (este também
com **CEST 1707900**) e `2-FR-BOLINHO DE CARNE`. Ou seja: produtos que a Hardt **compra pronto e
revende** saem com CFOP 5102; o que ela **fabrica** sai 5101. Implementação: flag `revenda`
(boolean) no cadastro de Produtos (default false) + campo opcional `cest`; o montador usa
5102/CEST quando marcado.

**✅ Confirmado pelo dono (23/07/2026): são SÓ esses dois produtos** — `ESPETINHO FRANGO C/BAC.`
(leva CEST 1707900) e `BOLINHO DE CARNE`. Todo o resto é produção própria (5101). Na
implementação, marcar a flag `revenda` nesses dois.

### ⚠️ Pontos de atenção (únicos que podem variar)

1. **A alíquota de crédito do Simples (3,82%)** depende da faixa de faturamento da empresa — pode
   mudar de mês. Confirmar com o contador se é fixa ou se precisa ser configurável
   (`app_configs`), e o valor vigente na virada.
2. As notas analisadas são todas **dentro de SC**. Venda interestadual (CFOP 6101/6102) hoje não
   acontece — fica fora do MVP; se surgir, tratar no montador.
3. `tPag` por forma de recebimento do app: dinheiro=01, boleto=15, PIX=17, cartão=03/04 (tabela
   completa na doc de campos da Focus).

---

## 13. Perfil fiscal da NF-e de BONIFICAÇÃO (09/2026)

> Implementado em `focusNfeEmissaoService.montarNotaBonificacao`. **CFOP confirmado pelo dono
> em 09/2026.** A bonificação (BN#) pode sair COM ou SEM nota — quem cria o pedido escolhe
> (`Pedido.nfBonificacao`). Só a marcada "com nota" entra na fila de emissão.

| Campo | Nota de VENDA (hoje) | Nota de BONIFICAÇÃO |
|---|---|---|
| `natureza_operacao` | `Venda de Mercadorias / Produtos` / `Venda a Nao Contribuinte` | **`Remessa em bonificacao`** |
| `finalidade_emissao` / `tipo_documento` | 1 / 1 | 1 / 1 (igual — é saída normal) |
| `local_destino` | 1 interno · 2 interestadual | igual (pela UF do cliente) |
| CFOP do item | 5101/5102 · 6101/6102 (revenda × produção) | **5910** (SC) · **6910** (outra UF) — **ignora `nfeRevenda`**: 5910/6910 não tem par revenda/produção |
| `icms_situacao_tributaria` | 101 + crédito (CNPJ) · 102 (CPF) | **102** para CNPJ **e** CPF |
| Crédito do Simples (`pCredSN`) | sim, no item + frase na infoAdic | **não** — e a frase "PERMITE O APROVEITAMENTO DO CREDITO…" **NÃO** vai na nota (é do CSOSN 101; com 102 seria informação falsa) |
| PIS/COFINS CST | 49 | 49 (igual) |
| IPI | omitido | omitido (mesmo motivo: CST 99 sozinho gera IPITrib inválido) |
| `formas_pagamento` | 01/03/15/17 com o valor da nota | **`[{ forma_pagamento: '90', valor_pagamento: 0 }]`** (sem pagamento), **sem** `indicador_pagamento` |
| Fatura / duplicatas | nas notas a prazo/boleto | **NUNCA** — `montarCobranca` não é chamada |
| Valor | preço do item | preço de tabela do item (nota zerada a SEFAZ não aceita) |
| `informacoes_adicionais_contribuinte` | fantasia + `Pedido #N` + `Obs: ...` + PROMO/Cobrança + (linha em branco) + crédito (CNPJ) + textos legais | fantasia + `Bonificação BN#N` + `Obs: ...` + `MERCADORIA ENTREGUE EM BONIFICACAO - SEM COBRANCA AO DESTINATARIO.` + (linha em branco) + textos legais |
| Efeito no pedido | vira `situacaoCA = FATURADO` | **nenhum** — o status da BN# continua sendo de aprovar/reverter |

**`ref`:** a mesma da venda — `nf-<p|h>-<pedidoId>` (DANFE, canhoto, ZIP de XMLs e a coluna da fila
dependem dela). O que distingue é `NotaFiscalApp.tipo = 'BONIFICACAO'`.

**Travas da emissão** (`emitirVenda`): a BN# tem que estar marcada `nfBonificacao = true` **e**
aprovada (`statusEnvio = 'RECEBIDO'`); idempotência pela `ref` (AUTORIZADO/PROCESSANDO recusa).

**Conferência em produção sem emitir nada:** `GET /api/admin-exec/diag-nf-bonificacao[?pedidoId=]`
(header `x-admin-secret`) devolve o JSON que *seria* enviado à Focus. É **somente leitura**.

---

## 14. NF-e de DEVOLUÇÃO de bonificação (09/2026)

> Implementado em `focusNfeEmissaoService.montarNotaDevolucaoBonificacao` (montador **puro**) e
> `emitirDevolucaoBonificacao` (emissor). **Perfil fechado pelo dono com a contabilidade em 09/2026.**
> O caminho da devolução de **venda** (`emitirDevolucao`) **não mudou**: ganhou UMA linha de despacho
> logo após a trava ATIVA — `if (dev.pedidoOriginal?.bonificacao) return emitirDevolucaoBonificacao(dev)`
> — antes da trava `dev.tipo === 'ESPECIAL'` (toda devolução de BN# é gravada como tipo ESPECIAL
> pelo `ModalDevolucao`; é assim que o Caixa a trata: sem cobrança). Prova de regressão: fixture
> `scripts/fixtures/nf-devolucao-venda-antes.json` (gerada ANTES do despacho) comparada byte a byte
> em `scripts/teste-nf-devolucao-bonificacao.js`, cenário (f).

**Por que existe:** antes, uma devolução de BN# gravada por engano como `CONTA_AZUL` sairia como
"Devolucao de venda" CFOP 1201 (documento **errado**, e `notaAutorizadaDoPedido` não filtra `tipo`);
e a gravada como ESPECIAL era barrada sem nota nenhuma. Agora a BN# tem caminho próprio.

| Campo | Devolução de VENDA | Devolução de BONIFICAÇÃO |
|---|---|---|
| `natureza_operacao` | `Devolucao de venda` | **`Devolucao de mercadoria remetida a titulo de bonificacao`** |
| `finalidade_emissao` / `tipo_documento` | 4 / 0 | 4 / 0 (igual — entrada por devolução) |
| `local_destino` | 1 interno · 2 interestadual | igual (pela UF do cliente) |
| `consumidor_final` / `presenca_comprador` | CPF→1 / 1 | igual |
| CFOP do item | 1201/1202 · 2201/2202 | **1949** (SC) · **2949** (outra UF) — ignora `nfeRevenda` (só decide o CEST) |
| `icms_situacao_tributaria` | 101 + crédito (CNPJ) · 102 (CPF) | **102** para CNPJ **e** CPF, **sem** `icms_aliquota_credito_simples`/`icms_valor_credito_simples` |
| PIS/COFINS CST | 99 | 99 (igual) |
| IPI | omitido | omitido |
| `formas_pagamento` | `[{ '90', 0 }]` | `[{ forma_pagamento: '90', valor_pagamento: 0 }]` (igual) |
| Fatura / duplicatas | nunca | **nunca** |
| Valor | `DevolucaoItem.valorUnitario` × qtd | igual (preço de tabela gravado na BN#) |
| Nota referenciada | NF-e da **venda** (`notaAutorizadaDoPedido` ou `pedido.nfeChave`) | NF-e da **bonificação** (`notaBonificacaoAutorizada`: `tipo BONIFICACAO` + `AUTORIZADO`, ref `nf-<amb>-<pedidoId>`) — por item (`chave_acesso_dfe_referenciado` + `numero_item_dfe_referenciado`) quando o interruptor `nfe_devolucao_ref_item` está ligado; senão só cabeçalho `notas_referenciadas` (nunca os dois — SEFAZ rejeita) |
| Fonte dos itens/nItem da origem | payload → xml-local → xml-ca | `payloadEnviado.items` da nota de bonificação (fonte `payload`, banco, sem rede) |
| `informacoes_adicionais_contribuinte` | fantasia + `Pedido #N` + `DEVOLUCAO REFERENTE SUA NF N 1-N DE dd/mm/aaaa` + (linha em branco) + frase de crédito (CNPJ) + textos legais | fantasia + `Bonificação BN#N - Devolução DEV#N` · `DEVOLUCAO DE MERCADORIA RECEBIDA EM BONIFICACAO (REMESSA CFOP <5910|6910 lido de notaBonif.payloadEnviado.items[0].cfop>) - REFERENTE A NF-e N <serie>-<numero> DE <dd/mm/aaaa>` · `SEM COBRANCA E SEM EFEITO FINANCEIRO - MERCADORIA HAVIA SIDO REMETIDA SEM ONUS AO DESTINATARIO.` · (linha em branco) · textos legais. **NUNCA** a frase de aproveitamento de crédito de ICMS |
| Efeito financeiro | parcelas/boletos ajustados no registro da devolução | **nenhum** (bonificação não tem conta a receber). Só o estoque, creditado UMA vez no registro da devolução (`estoqueService.creditarDevolucao`) — a emissão da nota não mexe em estoque |
| `marcarPedidoFaturado` | não chama | **não chama** |

**`ref` e persistência:** idênticas à devolução de venda — `nfd-<p|h>-<devolucaoId>`, `NotaFiscalApp.tipo = 'DEVOLUCAO'`
(sem tipo novo). Caixa, aba Devoluções, canhoto (`registrarDeNotaApp` → DESCONHECIDO), ZIP de XMLs e linha
do tempo dependem dessa ref e continuam funcionando sem mudança.

**Travas de `emitirDevolucaoBonificacao`, na ordem** (depois da trava ATIVA de `emitirDevolucao`):
1. `pedidoOriginal.especial` → recusa (mensagem de sempre);
2. `dev.notaDevolucaoCA` → recusa;
3. BN# **sem** NF-e de bonificação AUTORIZADA no ambiente atual → `Esta bonificação não tem NF-e autorizada — a devolução fica registrada só no estoque, sem nota fiscal.` (**não** grava motivo — não há o que reemitir; nota em PROCESSANDO/ERRO/CANCELADO conta como ausente);
4. idempotência pela `ref` (`AUTORIZADO`/`PROCESSANDO` recusa com a mesma mensagem da venda);
5. sem itens com quantidade → recusa;
6. cadastro fiscal do cliente (`validarCadastroFiscal`, mesmas mensagens da venda) — sem gravar motivo;
7. referência por item não resolve → `err.codigo = 'REF_ITEM'`, motivo gravado por `registrarErroNotaDevolucao` (aba Devoluções mostra "Rejeitada" + "Emitir novamente") e o erro sobe.
Erro da validação Focus (`httpStatus >= 400`) → `status ERRO` + `Validação Focus: …`, igual à venda. ERRO **não** trava a reemissão.

**Contrato para o front (só adição):** `nfBonificacaoAutorizada: null | { id, numero, serie, chave }`
- `GET /api/pedidos/:id` → na raiz do pedido (`pedidoService.detalhar`); `null` para pedido que não é BN# e para nota PROCESSANDO/ERRO/CANCELADO.
- `GET /api/devolucoes` → `items[].pedidoOriginal.nfBonificacaoAutorizada` (`devolucaoService.listar`, um `findMany` em lote por `mapaNotasBonificacaoAutorizadas`; falha aqui não derruba a lista).

**Fora do caminho, de propósito:** `contabilidade-emitir-devolucoes-pendentes` e `devolucoes-registrar-retroativo`
continuam com `bonificacao: false` (a BN# com nota emite pelo Caixa/aba Devoluções, uma a uma);
`diag-devolucoes-ref-item-simulacao` também exclui BN# (a resolução dela é pelo payload da nota de bonificação).
`notaAutorizadaDoPedido` **não** filtra `tipo` (DANFE do pedido e `_localizarNotaFiscal` dependem dela).

**Pacote da contabilidade** (`GET /api/contabilidade/pacote-mes`, CSV `07-devolucoes-com-nf.csv`): ganhou a coluna
`Tipo` (`BONIFICACAO`/`VENDA`) no FIM e o rótulo `BN#` — a devolução de bonificação **não abate faturamento**.

**Conferência em produção sem emitir nada:** `GET /api/admin-exec/diag-nf-devolucao-bonificacao[?numero=<nº da devolução>]`
(header `x-admin-secret`) — SOMENTE LEITURA (não chama a Focus, não grava nem XML): contadores
(`bonificacoesComNotaAutorizada`, `devolucoesDeBnAtivas`, `devolucoesDeBnSemNfDevolucao`), as travas reais na ordem
acima, o casamento por item, o `payload` que seria enviado (ou `erroMontagem`) e o `interruptorRefItem`.
Sem `numero`, pega a devolução ATIVA mais recente de BN# com nota autorizada.

**Teste local (Focus simulada — a SEFAZ NÃO é exercitada):** `cd backend && node scripts/teste-nf-devolucao-bonificacao.js`
(banco `hardt_local` obrigatório). Cenários (a)–(j) do plano de 09/2026: sem nota, parcial SC, PR, CPF, idempotência,
regressão byte a byte da venda, estoque uma vez + sem conta a receber, contrato do front, PROCESSANDO, ERRO → reemissão.
**Só a primeira nota real em homologação/produção prova a aceitação da SEFAZ** (CFOP 1949 com finalidade 4 e a regra
"item OU cabeçalho, nunca os dois").

---

## 16. NF-e de DEVOLUÇÃO A FORNECEDOR (devolução de compra) — 12/2026

Nota de **saída** com o **emitente da NF-e de compra** como destinatário. Regra fechada com a contabilidade (Kontisa,
17/12/2026): CSOSN 900, destacando ICMS na proporção devolvida com a mesma base e alíquota da origem; **sem IBS/CBS**.
Especificação e plano em `docs/devolucao-fornecedor/` (raiz do repo). Código: `services/devolucaoFornecedorNfeService.js`
+ `services/nfeOrigemParser.js`; rotas `GET|POST /api/notas-entrada/:id/devolucao-fornecedor[/previa|/emitir|/:notaId/consultar|/:notaId/cancelar]`.

| Campo Focus | Valor |
|---|---|
| `tipo_documento` / `finalidade_emissao` | `1` / `4` |
| `natureza_operacao` | `Devolucao de compra` |
| `local_destino` | 1 (fornecedor de SC) / 2 (outra UF) |
| `consumidor_final` | 0 (1 só para fornecedor CPF sem IE, que vai com indicador de IE 9) |
| `presenca_comprador` / `indicador_intermediario` | **9 / 0** (igual à nota de origem da Seara; autorizado em homologação) |
| referência da origem | **só no cabeçalho** (`notas_referenciadas`); por item é recusado (321) — ver abaixo |
| `cfop` (item) | 5201/6201 (padrão) ou 5202/6202, escolhido na tela |
| `icms_*` | `900`; `icms_modalidade_base_calculo`, `icms_base_calculo` (proporcional), `icms_aliquota`, `icms_valor` = base x alíquota; `icms_reducao_base_calculo` se a origem tiver `pRedBC`; nada disso se a origem não destacou ICMS |
| ST (só se a origem tiver) | `icms_modalidade_base_calculo_st`, `icms_margem_valor_adicionado_st`, `icms_reducao_base_calculo_st`, `icms_base_calculo_st`, `icms_aliquota_st`, `icms_valor_st`, `fcp_base_calculo_st`, `fcp_percentual_st`, `fcp_valor_st` |
| IPI (só se a origem tiver VALOR) | item: `percentual_devolvido`, `valor_ipi_devolvido`; total: `valor_ipi_devolvido` |
| `valor_total` | `valor_produtos` + ST + FCP-ST + IPI devolvido (enviado explicitamente) |
| PIS/COFINS | `99` |
| `formas_pagamento` / `modalidade_frete` | `[{forma_pagamento:'90', valor_pagamento:0}]` / 9 |
| unidades | `quantidade_tributavel` proporcional (Seara: 1 CX = 18 KG) |

Nomes dos campos de ST, FCP, IPI devolvido, redução de base e `indicador_intermediario` conferidos na referência oficial
`https://campos.focusnfe.com.br/nfe/NotaFiscalXML.html`.

- `ref`: `nfdf-<h|p>-<notaEntradaId>-<sequência>`. ERRO reaproveita a mesma ref; autorizada/cancelada/denegada abre a próxima.
- Envio sem resposta (qualquer exceção ou 5xx) fica `PROCESSANDO` até o "Consultar".
- Antes de reenviar uma ref em `ERRO`, ela é consultada na Focus: 404 ou `erro_autorizacao` → segue o reenvio; nota
  autorizada/processando (ou cancelada/denegada) → grava o retorno da Focus mantendo quantidades, motivo, payload e
  `criadoEm` do envio anterior e responde 409 (nada novo é emitido); consulta falhou → **409** (não 400: a tela mostra
  "Este envio não foi feito" em vez de "A nota não foi emitida"), sem gravar nem enviar.
- `NotaFiscalApp.tipo = 'DEVOLUCAO_FORNECEDOR'`, sem `pedidoId` (usa `notaEntradaId` e `devolucaoItens` para o saldo).
  Não gera canhoto, não fatura pedido, não envia e-mail, não mexe em estoque nem contas a pagar.

### Virada de regime (01/01/2027): trava "falha fechada"

A regra desta devolução (CRT 1 + CSOSN 900, sem IBS/CBS) foi aprovada pela Kontisa **só para o Simples**. Em
`montarPrevia` e `emitir`, antes de qualquer coisa (montar, gravar `NotaFiscalApp`, falar com a Focus), o serviço chama
`focusNfeEmissaoService.resolverRegimeNota(agoraBrasilia())` — a MESMA data que vai em `data_emissao` — e, se o regime
não for `simples`, lança `ErroDevolucao(422, MSG_REGIME_NORMAL)`: *"Devolução a fornecedor no regime normal (a partir de
01/01/2027): aguardando a regra da contabilidade. A nota não foi emitida."* (a tela mostra "A nota não foi emitida").
Fronteira: 31/12/2026 23:59:59 (Brasília) = Simples; 01/01/2027 00:00:00 = recusa. Em homologação o regime pode ser
forçado por `opts.regimeForcado` (`'normal'`/`'simples'`, 3º/4º argumento), como nas rotas de teste da venda; em produção
o parâmetro é ignorado e a virada é sempre a oficial. `consultarNota`/`cancelar` não passam pela trava. Para voltar a
emitir em 2027 é preciso a regra escrita da contabilidade (ICMS/IBS/CBS no regime normal) e uma nova especificação.

### Referência da nota de origem: SEMPRE no cabeçalho (decisão 18/12/2026)

Esta devolução manda a referência **somente em `notas_referenciadas: [{ chave_nfe }]`** (cabeçalho). **Nunca** por item
(`chave_acesso_dfe_referenciado` + `numero_item_dfe_referenciado`). Motivo: na homologação da Focus a referência por
item na nota de SAÍDA foi **rejeitada** — `321 Rejeicao: NF-e de devolucao de mercadoria nao possui documento fiscal
referenciado` (testado com CSOSN 900 e 102, apontando chave que existe em homologação) — e só a do cabeçalho autorizou.
No código é a constante `REF_POR_ITEM = false` de `devolucaoFornecedorNfeService.js`, passada como `usarRefItem: false`
em `montarPrevia` e `emitir`. Vale **só** para a devolução a fornecedor: a config global `nfe_devolucao_ref_item` e a
`refItemLigada()` continuam mandando na venda, na bonificação e na devolução de cliente, sem alteração.
**Só dá para confirmar em produção** que a SEFAZ real aceita o cabeçalho com a chave real da nota do fornecedor.

### Teste ponta a ponta na homologação REAL da Focus (repetível)

`cd backend && node scripts/teste-devolucao-fornecedor-homologacao.js [--salvar]`

Não precisa de nota de fornecedor. O script (1) emite na homologação duas **notas de apoio** Hardt → Seara (10 CX de
banha, R$ 2.075,40) — a SEFAZ de homologação só aceita a devolução se a nota referenciada existir lá; (2) registra cada
apoio como nota recebida no banco de teste, com o XML da Seara (`tests/fixtures`) trocando só chave e número pelos do
apoio autorizado (o apoio sai da Hardt, então o fornecedor não aparece como emitente no XML dele); (3) emite pelo
serviço real a devolução **parcial (1 CX)** e a **total (10 CX)**, consulta até o status final, baixa XML e DANFE e
confere: `tpNF 1`, `finNFe 4`, CFOP 5201, CSOSN 900, `vBC`/`pICMS`/`vICMS`, `NFref` no cabeçalho, sem
`DFeReferenciado`, sem IBS/CBS, sem IPI, DANFE em PDF e saldo (depois de 1 CX, pedir 10 CX é recusado);
(4) **cancela todas as notas ao final, mesmo se algo falhar**, e apaga as linhas de teste. `--salvar` grava XML/DANFE em
`docs/devolucao-fornecedor/homologacao/`. Sai com código 0 (tudo ok), 1 (falha) ou 2 (trava recusou rodar).

Travas (recusa rodar): `FOCUS_NFE_AMBIENTE` diferente de `homologacao`; host da Focus diferente de
`homologacao.focusnfe.com.br`; sem `FOCUS_NFE_TOKEN_HOMOLOGACAO`; `DATABASE_URL` que não seja local **e** do banco
`hardt_devfornec` (nunca `hardt_local` nem produção).

### Homologação (18/12/2026) — resultado

- Referência no CABEÇALHO: **autorizada**, parcial 1 CX (NF 5040, base 207,54, ICMS 24,90) e total 10 CX (NF 5041,
  base 2.075,40, ICMS 249,05), cada uma contra a sua nota de apoio (NF 5038 e 5039). Todas canceladas ao final.
  XML e DANFE em `docs/devolucao-fornecedor/homologacao/` (as de 17/12, NF 5031/5032, foram substituídas por estas).
- Referência POR ITEM: rejeitada (321) — ver acima.
- Referenciando a chave REAL (de produção) da Seara 1558113: a SEFAZ de homologação não a encontra
  (`Rejeicao: Chave de Acesso referenciada inexistente`), como esperado.
- Na homologação a SEFAZ também confere se o total devolvido não passa do total da nota referenciada
  (`NF-e de devolucao com valor total superior a NF-e devolvida`).

---

## 15. Virada Simples Nacional → regime normal (01/01/2027)

Resposta da contabilidade (18/12/2026): regime normal (CRT 3) a partir de 01/01/2027; ICMS origem 0 + CST 00
(CNPJ com IE = 12%, CPF = 17%, CNPJ sem IE/isento = 17% — alíquota própria `icmsIsento`; sem ST); PIS/Cofins não existe em 2027; IBS/CBS CST 200 +
cClassTrib 200034 com redução de 60%, só para o NCM 1902.20.00; sem informações complementares legais.

- Código: `services/nfeTributacaoService.js` (funções puras) + `focusNfeEmissaoService.js`.
- **Virada automática pela data de emissão da PRÓPRIA nota** (`data_emissao`, Brasília): 31/12/2026 23:59 sai Simples,
  01/01/2027 00:00 sai normal — sem deploy.
- Chaves em `app_configs` (nunca dentro de `focus_nfe_config`, que o PUT `/config-notas/emissao` reescreve inteira):
  - `nfe_regime_emitente` `{ modo: 'auto'|'simples'|'normal', dataVirada: '2027-01-01' }` (padrão `auto`). Forçar um regime
    que contradiz a data só vale em **homologação**; em produção é ignorado (log `[NFe] regime ... ignorado`).
    **`dataVirada` também só vale em homologação:** em produção a virada é SEMPRE a constante `2027-01-01`
    (`nfeTributacaoService.DATA_VIRADA_OFICIAL`); uma data diferente gravada na config é ignorada com `console.warn('[NFe] dataVirada ... ignorada em produção')`
    — vale para a venda e para o regime da nota de origem na devolução.
  - `nfe_reforma_aliquotas` `{ icmsContribuinte, icmsConsumidorFinal, icmsIsento, cbs, ibsUf, ibsMun, reducao, cst, cClassTrib, ncmsComReducao, pisCofinsCst, pisCofinsCstDevolucao, baseIbsCbsExcluiIcms }`.
    **Pendentes de confirmação do contador:** CBS 10,4 / IBS 0,05+0,05 e CST de PIS/Cofins ('49' na venda). **Base do ICMS = valor do item; base do IBS/CBS = valor do item − ICMS do item**
    (decisão do dono 19/12/2026, LC 214/2025 art. 12 §2º; `baseIbsCbsItem`, ponto único; chave `baseIbsCbsExcluiIcms`, padrão `true`, `false` volta a base = valor do item sem deploy). **PIS/Cofins da DEVOLUÇÃO** (nota de ENTRADA) usa `pisCofinsCstDevolucao`, padrão **'99'** (igual ao Simples —
    o 49 é código de saída). Sem a chave gravada, valem os padrões do código e sai UM `console.warn('[NFe] ATENÇÃO: ... SEM a chave nfe_reforma_aliquotas ...')`
    por processo (não por nota/item) — a emissão não trava.
- Campos do item no regime normal: `icms_situacao_tributaria '00'`, `icms_modalidade_base_calculo 3`, `icms_base_calculo`, `icms_aliquota`,
  `icms_valor`, grupo `ibs_cbs_*` / `ibs_uf_*` / `ibs_mun_*` / `ibs_valor_total` / `cbs_*` calculados por item (2 casas). **Não** se manda total de
  IBS/CBS: a Focus soma (`IBSCBSTot`). PIS/Cofins vai só com o CST (a Focus gera `PISOutr` com valores 0).
- Informações complementares no normal: só nome fantasia, `Pedido #N`/observação (+ PROMO e "Cobrança:" quando existirem). Saem `textosLegais` e a frase do crédito.
- **Falham fechado no regime normal** (mensagem "aguardando orientação da contabilidade"): bonificação, devolução de bonificação, venda
  interestadual e produto com NCM fora de `ncmsComReducao` (a mensagem lista os produtos). Devolução de **nota emitida no Simples** que sai já
  no regime normal também falha fechada; o motivo fica gravado na `NotaFiscalApp` (aba Devoluções mostra "Rejeitada: …") e a devolução continua registrada.
- Devolução de nota emitida no regime normal **espelha** a venda (alíquota de ICMS lida de `payloadEnviado.items[].icms_aliquota` da original).
- **Referência da nota original no regime normal (provado em homologação, 18/12/2026):** com `nfe_devolucao_ref_item = {"modo":"nunca"}` (como está em
  produção) a devolução vai com `notas_referenciadas` no cabeçalho e o XML autorizado traz `<NFref><refNFe>` — tanto no Simples quanto no regime normal.
  ⚠️ **Modo por item (`auto`/`sempre`) está QUEBRADO na Focus hoje:** os campos planos `chave_acesso_dfe_referenciado` / `numero_item_dfe_referenciado`
  (que geravam `<DFeReferenciado>` em 17/11) agora são **ignorados em silêncio** (`dfes_referenciados: []` em `requisicao_nota_fiscal`; a nota autoriza em
  homologação SEM nenhuma referência). O formato atual aceito é `dfes_referenciados: [{ "chave_acesso": "<44>", "numero_item": "<nItem original>" }]` dentro de cada item
  (provado: XML com `<DFeReferenciado><chaveAcesso/><nItem/>`). Antes de ligar o modo por item em produção é preciso trocar os campos em `focusNfeEmissaoService`
  (devolução de venda e de bonificação) — NÃO feito (produção roda em `nunca`).
- Teste sem rede: `node scripts/teste-nf-regime-normal.js`. Homologação: `POST /api/admin-exec/focus-nfe-emitir-teste {"tipo":"cnpj","regime":"normal"}`
  e `POST /api/admin-exec/focus-nfe-emitir-pedido {"numero":N,"regime":"normal"}` (só em homologação).

### 15.1 Rodada 2 (19/12/2026) — decisões do dono e provas em homologação

Provado em **homologação** (Focus, regime normal forçado; emitente real, destinatário de teste). Todas AUTORIZADAS:

| Nº | Caso | Resultado |
|---|---|---|
| 5076 | venda CNPJ com IE (12%), item 5101 + item 5102 (revenda com `nfeCest` cadastrado) | autorizada; `<CFOP>5101`, `<CFOP>5102`, **sem `<CEST>`**; ICMS00 vBC 37,02 vICMS 4,44; IBSCBS **vBC 32,58** (= 37,02 − 4,44), vCBS 1,36; `IBSCBSTot vBCIBSCBS 87,40` |
| 5077 | venda CPF (17%) | autorizada; ICMS vBC 37,02 vICMS 6,29; IBSCBS **vBC 30,73** (= 37,02 − 6,29) |
| 5078 | PIS/Cofins CST **07** | autorizada; XML `<PISNT><CST>07</CST></PISNT>` / `<COFINSNT>` |
| 5079 | PIS/Cofins CST **08** | autorizada; `<PISNT><CST>08</CST>` |
| 5080 | PIS/Cofins CST **49** zerado (padrão atual) | autorizada; `<PISOutr><CST>49</CST><vBC>0</vBC><pPIS>0</pPIS><vPIS>0</vPIS>` |
| — | PIS/Cofins **omitidos** (sem `pis_situacao_tributaria`/`cofins_situacao_tributaria`) | **REJEITADA**: `Rejeicao: NF-e sem grupo do PIS` — o grupo é obrigatório no schema; **não dá para omitir**. Padrão mantido (49 venda / 99 devolução). |
| 5081 | venda Simples (CRT 1), item 5102 com CEST | autorizada; CEST segue saindo no Simples |

- **Base do IBS/CBS** exclui o ICMS (ver 15). Base do ICMS continua = valor do item.
- **CFOP no regime normal:** 5101 (produção própria), 5102 (`produto.nfeRevenda`), devolução 1201/1202. Interestadual (6101/6102, 2201/2202) **segue em falha fechada**.
- **CEST:** no regime normal o item **não leva `cest`** (não há ICMS-ST), mesmo com `produto.nfeCest`. Simples inalterado. O cadastro de produto não foi alterado (CESTs continuam lá; só deixam de ir na nota normal).
- **PIS/Cofins:** a config aceita qualquer CST de 2 dígitos válido (`07`, `08`, `49`, `99`...); a tela de ajuste valida contra a lista do leiaute (`PIS_COFINS_CST_VALIDOS`).
- **DANFE (layout novo da NT 2026.010 para TODAS as notas do app — decisão do dono, 19/12/2026):** qualquer `NotaFiscalApp` do ambiente do servidor (Simples ou regime normal; venda, devolução ou bonificação) usa o **PDF oficial da Focus** (`danfePdfService.danfeOficialFocus`): rota `/api/notas-fiscais/:id/danfe`, `/api/pedidos/:id/danfe`, impressão em lote e anexo do e-mail. Só muda o PDF — payload/XML da nota não mudam. Cache `uploads/cache-fiscal/danfe-focus-<chave>.pdf` (`../uploads` a partir de `services/` — volume), com **precedência** sobre o antigo `danfe-<chave>.pdf` (que nunca mais é lido para nota do app). Só AUTORIZADA/CANCELADA têm DANFE (processando/erro nem tenta a rede). Focus fora do ar, sem o arquivo (404) ou sem `caminhoDanfe`/caminho na consulta → **cai no gerador próprio sem ler nem gravar cache** (próxima chamada tenta a Focus de novo), nunca em erro. Nota recebida (compras), nota da era Conta Azul e nota de outro ambiente: gerador próprio, como antes. O PDF da Focus traz o bloco "TOTAL DO IBS / CBS / IS" e `[NCM ...] [cClassTrib ...]` por item (conferido com `pdftotext`, inclusive em nota do Simples — lote real de 5 notas em homologação).
- **DANFE de nota CANCELADA (provado em homologação, 19/12/2026):** depois do cancelamento a Focus **regenera o mesmo `caminho_danfe` com a marca "CANCELADA"** (PDF autorizado 62.606 bytes → cancelado 63.262 bytes; carimbo diagonal visível). Por isso nota com `status = CANCELADO` **nunca lê nem grava** `danfe-focus-<chave>.pdf`: sempre baixa o PDF atual (um cache gravado antes do cancelamento seria servido SEM a marca). Vale para qualquer regime. (O app não tem botão de cancelar nota: o status vira CANCELADO pela consulta/webhook da Focus.)
- **Impressão em lote com a Focus lenta/fora do ar** (`impressaoLoteService.pdfDanfe` + `gerar`): (1) depois da **1ª falha geral** da Focus no lote (rede, timeout, 5xx, 401/403/429, token ausente) as demais notas vão direto ao gerador próprio, sem esperar; (2) a rede da DANFE só usa os primeiros `DANFE_ORCAMENTO_LOTE_MS` (90 s) do lote — o resto do `ORCAMENTO_LOTE_MS` (180 s) fica para boletos; (3) cada passo de rede é limitado (consulta 8 s, download 12 s, e ao que resta do orçamento) em vez dos 30 s + 15 s de antes; (4) com a Focus fora e o XML da nota **não guardado** no servidor (`uploads/xml-nfe`), a nota falha na hora com "Focus indisponível e o XML desta nota não está guardado…" e o lote segue. O que saiu no layout antigo vira **aviso** em `X-Lote-Erros`: `"N nota(s) saíram no layout antigo do DANFE (PDF da Focus indisponível) — reimprima depois"` (lista os números das notas).
- **Rotas de configuração** (`routes/configNotas.js`, permissão `configuracoes.edit` ou admin): `GET/PUT /api/config-notas/reforma-aliquotas` (chave `nfe_reforma_aliquotas`, separada de `focus_nfe_config`); **não há** rota para mudar o regime.
- **Revisão de CNPJ sem IE** (só admin): `GET /api/config-notas/clientes-sem-ie`, `POST .../:uuid/consultar` (SEFAZ CadConsultaCadastro4 com o certificado A1 — só SUGERE), `POST .../:uuid/gravar` (2ª chamada, por cliente, com `AuditLog` `REVISAO_IE_CLIENTE`). Fila única com 700 ms entre consultas. A Focus não tem consulta de IE por CNPJ; BrasilAPI/CNPJá (Receita) não trazem IE.
  - **UF do cliente nunca é adivinhada** (antes assumia SC): `consultar` de cliente sem UF (vazia ou fora de 2 letras) devolve `consultaOk:false`, `sugestao.motivo:"cliente sem UF no cadastro"`, `podeGravar:false`, `uf:null` e **não chama a SEFAZ**; `gravar` com `origem:'SEFAZ'` responde **400** "Não dá para confirmar na SEFAZ: cliente sem UF no cadastro…"; `origem:'MANUAL'` continua permitido.
  - **Gravação condicional (corrida entre dois admins):** `gravar` só grava se a IE continua exatamente como lida no início (compare-and-swap em `cliente_fiscal`; linha fiscal ausente → `create`, com `P2002` tratado). Se outro admin gravou durante a consulta à SEFAZ: **409** "Outra pessoa acabou de gravar a inscrição estadual deste cliente (<IE>). Nada foi alterado — atualize a lista." (a IE dele fica intacta; sem AuditLog nem mudança de indicador).
- **ICMS nunca zero por engano / números em decimal simples (`PUT /reforma-aliquotas`):** `icmsContribuinte` e `icmsConsumidorFinal` têm mínimo **1** (`GET` → `limites.*.min`); `0` é recusado ("deve ficar entre 1 e 30"). Os numéricos aceitam só decimal simples (`12`, `10,4`, `10.4`, `-1` cai na faixa); **`1e1`, `0x10`, `.5`, `+12`, `1_0`** são recusados com "informe um número". A leitura tolerante (`sanearReformaConfig`) também trata ICMS gravado como 0 → padrão do código. Teste: `tests/nfeReformaValidar.test.js`.
- **CNPJ sem IE: ou tem inscrição ou é ISENTO (regra do dono, 21/12/2026).** Indicador `CONTRIBUINTE_ISENTO` = isento. Estado do cliente (`utils/cadastroFiscal.js` → `statusIeCliente`): `CPF` | `COM_IE` (IE numérica prevalece sobre o indicador) | `ISENTO` | `PENDENTE` (CNPJ sem IE e sem isento — inclui `NAO_CONTRIBUINTE`, `CONTRIBUINTE` sem número, vazio; CNPJ alfanumérico conta como CNPJ). `NAO_CONTRIBUINTE` continua LIDO como sempre (200 cadastros assim em produção; nada é reclassificado em lote).
  - **Trava do CADASTRO (sem chave, vale sempre):** `POST /api/clientes` (perfil CLIENTE/AMBOS), `PATCH /api/clientes/:uuid` e `PATCH /api/analytics/v1/clientes/:id/cadastro` (painel do bot) recusam CNPJ sem IE e sem isento: **400** `{ error: "Cliente com CNPJ sem inscrição estadual: preencha a inscrição ou marque como isento no cadastro", campo: "Inscricao_Estadual", codigo: "CNPJ_SEM_IE" }` (no painel: `erros:[{campo:"inscricaoEstadual",mensagem}]`). Na edição só bloqueia quando documento, IE ou indicador MUDAM e o estado final é PENDENTE (a ficha manda o formulário inteiro; cadastro legado segue salvando observação/vendedor). Fora da regra: fornecedor puro, `PUT /clientes/lote`, Conta Azul, site de congelados, `/api/ia-consulta/v1`. Kit Festa (`adminCriarCadastroDoPedido`) não bloqueia: devolve um texto a mais em `avisos[]`.
  - **Trava da NOTA (chave `cadastro_ie_config` `{ exigirNaNota }` em `app_configs`, NASCE DESLIGADA, leitura fresca, fail-open):** com `exigirNaNota: true`, `validarCadastroFiscal` (venda, bonificação, devolução de bonificação) e `emitirDevolucao` (logo após a checagem de endereço; grava o motivo na `NotaFiscalApp` para a aba Devoluções mostrar "Rejeitada: …") recusam destinatário PENDENTE: `Cliente "<nome>" com CNPJ sem inscrição estadual: preencha a inscrição ou marque como isento no cadastro para emitir a nota.` (erro com `codigo: 'IE_CNPJ'`). Desligada = a nota sai EXATAMENTE como sempre. Payload do ISENTO inalterado (indicador 2, sem tag de IE). Intocados: chamada automática da devolução, botão de fallback, ATIVA-only, especial nunca emite, idempotência pela `ref`, `devolucaoFornecedorNfeService`. Rotas (só admin): `GET/PUT /api/config-notas/cadastro-ie` (`{ exigirNaNota: boolean }`; PUT com `AuditLog ALTERAR_CADASTRO_IE_CONFIG`).
  - **Alíquota do isento:** `nfe_reforma_aliquotas.icmsIsento` (padrão 17; limites 1–30). CPF → `icmsConsumidorFinal` (rótulo "ICMS para CPF (%)"); CNPJ com IE → `icmsContribuinte`; CNPJ sem IE → `icmsIsento`. **Ausente na config gravada, herda `icmsConsumidorFinal`** (nota idêntica à de antes desta chave) — `GET /reforma-aliquotas` → `efetivo.icmsIsento` + `efetivo.icmsIsentoHerdado`; um `PUT` que não envia `icmsIsento` não o grava (mexer só no ICMS do CPF não "congela" o do isento). A devolução continua espelhando a alíquota da nota original.
  - **Apoio à revisão (só admin):** `GET /clientes-sem-ie` devolve `situacaoIe: 'PENDENTE'|'ISENTO'` por cliente e os totais `pendentes`, `isentos`, `pendentesComCompra` (antes dos filtros da tela; `ocultarConfirmados` esconde só ISENTO); `POST /clientes-sem-ie/:uuid/isento` marca `CONTRIBUINTE_ISENTO` (consulta a SEFAZ: IE HABILITADA → **409** mandando gravar a IE; SEFAZ fora/CNPJ alfanumérico/sem UF aceita com `origem:'MANUAL'`; gravação condicional e idempotente `jaEstava:true`; `AuditLog REVISAO_IE_CLIENTE_ISENTO` + histórico do cliente). `gravar` agora também registra o histórico do cliente. `GET /api/clientes` e `GET /api/clientes/:uuid` ganham `ieNota: { ok, motivo, status }`; `GET /api/notas-fiscais/fila` ganha `pedidos[].cliente.ieNota`.
  - `camposFaltandoParaNota(cliente, { comIe: true })` é opt-in e NÃO está ligado em nenhum caller (os callers não carregam `fiscal` → falso positivo).
- Teste sem rede: `node scripts/teste-nf-regime-normal.js` (seções 9 a 14 = estas rodadas; a 14 é a regra do CNPJ sem IE). Testes: `tests/cadastroIeCnpj.test.js`.

