/**
 * Clippy — assistente de AJUDA do sistema.
 *
 * Função: dizer ao usuário ONDE e COMO fazer cada tarefa no app, com base nos
 * MANUAIS DAS ABAS (um arquivo por aba em `backend/manuais/abas/`, fonte da verdade).
 * NÃO acessa dados de negócio (vendas, valores, clientes).
 *
 * Eficiência de tokens: o prompt leva um ÍNDICE curto de todas as abas que o
 * usuário pode acessar + o conteúdo completo apenas das abas mais relevantes à
 * pergunta (selecionadas por palavras-chave). Filtra tudo por permissão.
 *
 * Rotas dos botões "Ir para" vêm da tabela ABAS (rotas REAIS validadas no App.jsx),
 * não do cabeçalho dos manuais (que pode divergir).
 *
 * Provider de IA abstraído em aiProvider.js (OpenAI padrão, Gemini plugável).
 */

const fs = require('fs');
const path = require('path');
const ai = require('./aiProvider');

// ─────────────────────────────────────────────
// Tabela de abas: slug (= nome do manual), nome exibido, ROTA REAL e permissão.
// Mantida em sincronia com o menu (Sidebar) em frontend/src/App.jsx.
//
// perm: string | string[]
//   - string: chave direta em permissoes (boolean) ou objeto (checa .view)
//   - 'pcp.itens': notação ponto para sub-chaves (perms.pcp.itens)
//   - array: acesso se QUALQUER permissão for válida
//   - null: acesso público (qualquer usuário logado)
// ─────────────────────────────────────────────
const ABAS = [
    // ── Geral ───────────────────────────────────
    { slug: 'menu-favoritos',     nome: 'Menu — Telas Favoritas',       rota: '/',                                   perm: null },
    // ── Equipe ──────────────────────────────────
    { slug: 'tarefas',            nome: 'Tarefas da Equipe',            rota: '/tarefas',                            perm: null },
    { slug: 'tarefas-parecer',    nome: 'Tarefas — Parecer do Dia',     rota: '/tarefas/parecer',                    perm: 'Pode_Ver_Parecer_Tarefas' },
    { slug: 'como-fazer',         nome: 'Como Fazer',                   rota: '/como-fazer',                         perm: null },
    // ── Vendas ──────────────────────────────────
    { slug: 'dashboard',          nome: 'Dashboard',                    rota: '/',                                   perm: null },
    { slug: 'catalogo',           nome: 'Catálogo',                     rota: '/catalogo',                           perm: 'catalogo' },
    { slug: 'pedidos',            nome: 'Pedidos',                      rota: '/pedidos',                            perm: 'pedidos' },
    { slug: 'rel-pedidos',        nome: 'Relatório de Pedidos',         rota: '/relatorios/pedidos',                 perm: 'pedidos' },
    { slug: 'rel-vendas',         nome: 'Relatório de Vendas',          rota: '/relatorios/vendas',                  perm: 'relatorioVendas' },
    { slug: 'analise-flex',       nome: 'Análise de Flex',              rota: '/relatorios/flex',                    perm: 'pedidos' },
    { slug: 'delivery',           nome: 'Delivery',                     rota: '/delivery',                           perm: 'delivery' },
    { slug: 'pedidos-online',     nome: 'Pedidos Online',               rota: '/pedidos-online',                     perm: 'kitFesta' },
    { slug: 'kit-festa',          nome: 'Kit Festa',                    rota: '/pedidos-online?aba=kit-festa',       perm: 'kitFesta' },
    { slug: 'site-congelados',    nome: 'Site (Congelados)',            rota: '/pedidos-online?aba=site',            perm: 'kitFesta' },
    { slug: 'rota',               nome: 'Rota',                         rota: '/rota',                               perm: 'pedidos' },
    { slug: 'leads',              nome: 'Leads',                        rota: '/leads',                              perm: 'rota' },
    { slug: 'atendimentos',       nome: 'Atendimentos',                 rota: '/atendimentos',                       perm: 'Pode_Ver_Atendimentos' },
    { slug: 'analise-ia',         nome: 'Análise IA',                   rota: '/analise-ia',                         perm: 'Pode_Ver_Analise_IA' },
    { slug: 'clientes',           nome: 'Clientes',                     rota: '/clientes',                           perm: 'clientes' },
    { slug: 'saude-pontos-gps',   nome: 'Saúde dos Pontos GPS',         rota: '/clientes/saude-gps',                 perm: 'clientes' },
    { slug: 'pendencias-whatsapp', nome: 'Pendências de WhatsApp (clientes)', rota: '/clientes/pendencias-whatsapp',  perm: 'clientes' },
    { slug: 'mapa-clientes',      nome: 'Mapa de Clientes',             rota: '/clientes/mapa',                      perm: 'clientes' },
    // ── Logística ───────────────────────────────
    { slug: 'embarque',           nome: 'Embarque',                     rota: '/admin/embarques',                    perm: 'Pode_Acessar_Embarque' },
    { slug: 'separacao-carga',  nome: 'Separação de Carga',           rota: '/separacao-carga',                    perm: 'Pode_Separar_Carga' },
    { slug: 'conferencia-motorista', nome: 'Conferir Carga (Motorista)', rota: '/conferencia-motorista',            perm: 'Pode_Conferir_Carga_Motorista' },
    { slug: 'mapa-camara-fria',  nome: 'Mapa da Câmara Fria',          rota: '/mapa-camara-fria.html',              perm: 'Pode_Ver_Mapa_Camara_Fria' },
    { slug: 'embarques-mapa',     nome: 'Mapa das Entregas',            rota: '/admin/embarques/mapa',               perm: 'Pode_Acessar_Embarque' },
    { slug: 'entregas',           nome: 'Entregas',                     rota: '/entregas',                           perm: ['Pode_Ver_Todas_Entregas', 'Pode_Executar_Entregas'] },
    { slug: 'minhas-entregas',    nome: 'Minhas Entregas (Motorista)',   rota: '/minhas-entregas',                    perm: 'Pode_Executar_Entregas' },
    // ── Financeiro ──────────────────────────────
    { slug: 'pendencias',         nome: 'Central de Pendências',        rota: '/pendencias',                         perm: ['Pode_Acessar_Financeiro_Gerencial', 'Pode_Ver_Pendencias'] },
    { slug: 'caixa',              nome: 'Caixa',                        rota: '/caixa',                              perm: 'Pode_Acessar_Caixa' },
    { slug: 'despesas',           nome: 'Despesas',                     rota: '/despesas',                           perm: 'Pode_Acessar_Caixa' },
    { slug: 'auditoria-entregas', nome: 'Auditoria de Entregas',        rota: '/admin/auditoria-entregas',           perm: 'Pode_Ver_Todas_Entregas' },
    { slug: 'contas-receber',     nome: 'Contas a Receber',             rota: '/financeiro/contas-receber/tabela',   perm: 'Pode_Acessar_Contas_Receber' },
    { slug: 'cobrancas-sob-responsabilidade', nome: 'Cobranças sob responsabilidade', rota: '/financeiro/cobrancas-responsavel', perm: 'Pode_Acessar_Contas_Receber' },
    // "canhoto" no nome de propósito: `selecionarRelevantes` pontua o nome com peso 2 e
    // o corpo com 1 — a aba Canhotos (arquivo do mês, bipe da DANFE) mora nesta mesma
    // rota, com a mesma permissão, então quem pergunta "onde bipo o canhoto?" cai aqui.
    { slug: 'notas-fiscais',      nome: 'Notas Fiscais (emissão e canhotos)', rota: '/notas-fiscais',                 perm: 'Pode_Acessar_Notas_Fiscais' },
    { slug: 'regua-cobranca',     nome: 'Régua de Cobrança',            rota: '/financeiro/cobranca',                perm: 'Pode_Acessar_Cobranca' },
    { slug: 'contas-a-pagar',     nome: 'Contas a Pagar',               rota: '/contas-pagar',                       perm: 'Pode_Acessar_Contas_Pagar' },
    { slug: 'fornecedores',       nome: 'Fornecedores',                 rota: '/fornecedores',                       perm: ['Pode_Acessar_Fornecedores', 'clientes.edit'] },
    { slug: 'notas-recebidas',    nome: 'Notas Recebidas',              rota: '/notas-recebidas',                    perm: 'Pode_Acessar_Notas_Recebidas' },
    { slug: 'financeiro-visao-geral', nome: 'Financeiro — Visão Geral', rota: '/financeiro/dashboard',               perm: 'Pode_Acessar_Financeiro_Gerencial' },
    { slug: 'fluxo-caixa',        nome: 'Fluxo de Caixa',               rota: '/financeiro/fluxo-caixa',             perm: 'Pode_Acessar_Financeiro_Gerencial' },
    { slug: 'saldos-por-conta',   nome: 'Saldos por Conta',             rota: '/financeiro/por-conta',               perm: 'Pode_Acessar_Financeiro_Gerencial' },
    { slug: 'dre',                nome: 'DRE — Resultado',              rota: '/financeiro/dre',                     perm: 'Pode_Acessar_Financeiro_Gerencial' },
    { slug: 'margem-produtos',    nome: 'Margem & Custo dos Produtos',  rota: '/financeiro/margem-produtos',         perm: 'Pode_Acessar_Financeiro_Gerencial' },
    { slug: 'indicadores-gestao', nome: 'Indicadores de Gestão',       rota: '/indicadores-gestao',                 perm: ['Pode_Ver_Indicadores_Gestao', 'Pode_Ver_Indicadores_Producao'] },
    { slug: 'conciliacao-bancaria', nome: 'Conciliação Bancária',       rota: '/financeiro/conciliacao',             perm: 'Pode_Acessar_Financeiro_Gerencial' },
    { slug: 'categorias-despesa', nome: 'Categorias de Despesa',        rota: '/financeiro/categorias-despesa',      perm: 'Pode_Acessar_Financeiro_Gerencial' },
    // ── Admin ────────────────────────────────────
    { slug: 'produtos',           nome: 'Produtos',                     rota: '/admin/produtos',                     perm: 'produtos' },
    { slug: 'vendedores',         nome: 'Usuários (Vendedores)',        rota: '/admin/vendedores',                   perm: 'vendedores' },
    { slug: 'mensagens-agendadas',nome: 'Mensagens Agendadas',          rota: '/admin/mensagens',                    perm: 'admin' },
    { slug: 'agentes-ia',         nome: 'Agentes de IA',                rota: '/admin/agentes-ia',                   perm: 'admin' },
    { slug: 'chat-luke',          nome: 'Luke — conversa do financeiro (BPO)', rota: '/',                       perm: 'Pode_Usar_Chat_Luke' }, // aba do cachorro Luke, sem rota própria
    { slug: 'solicitacoes-agente',nome: 'Solicitações dos agentes de IA (Luke)', rota: '/admin/agentes/solicitacoes',  perm: 'admin' },
    { slug: 'veiculos',           nome: 'Veículos',                     rota: '/admin/veiculos',                     perm: ['Pode_Acessar_Veiculos'] },
    { slug: 'contabilidade',      nome: 'Contabilidade',                rota: '/admin/contabilidade',                perm: 'Pode_Acessar_Contabilidade' },
    // ── RH ───────────────────────────────────────
    { slug: 'curriculos',         nome: 'Currículos',                   rota: '/rh/curriculos',                      perm: ['Pode_Ver_RH', 'Pode_Editar_RH'] },
    { slug: 'rh-funcionarios',    nome: 'Funcionários (RH)',            rota: '/rh/funcionarios',                    perm: ['Pode_Ver_Ponto', 'Pode_Editar_Ponto'] },
    { slug: 'rh-ponto',           nome: 'Ponto',                        rota: '/rh/ponto',                           perm: ['Pode_Ver_Ponto', 'Pode_Editar_Ponto'] },
    { slug: 'rh-como-fazer-painel', nome: 'Painel Como Fazer',          rota: '/rh/como-fazer',                      perm: ['Pode_Ver_Painel_Como_Fazer', 'Pode_Editar_Como_Fazer'] },
    // ── PCP — sub-permissões específicas ─────────
    { slug: 'pcp-itens',          nome: 'PCP — Itens',                  rota: '/pcp/itens',                          perm: 'pcp.itens' },
    { slug: 'pcp-receitas',       nome: 'PCP — Receitas',               rota: '/pcp/receitas',                       perm: 'pcp.receitas' },
    { slug: 'pcp-ordens',         nome: 'PCP — Ordens',                 rota: '/pcp/ordens',                         perm: 'pcp.ordens' },
    { slug: 'pcp-painel',         nome: 'PCP — Painel',                 rota: '/pcp/painel',                         perm: 'pcp.ordens' },
    { slug: 'pcp-calendario',     nome: 'PCP — Calendário',             rota: '/pcp/calendario',                     perm: 'pcp.agenda' },
    { slug: 'pcp-estoque',        nome: 'PCP — Estoque PCP',            rota: '/pcp/estoque',                        perm: 'pcp.estoque' },
    { slug: 'pcp-sugestoes',      nome: 'PCP — Sugestões',              rota: '/pcp/sugestoes',                      perm: 'pcp.sugestoes' },
    { slug: 'pcp-dashboard',      nome: 'PCP — Dashboard',              rota: '/pcp/dashboard',                      perm: 'pcp.sugestoes' },
    { slug: 'pcp-etiquetas',      nome: 'PCP — Etiquetas',              rota: '/pcp/etiquetas',                      perm: 'pcp.etiquetas' },
    { slug: 'pcp-etiquetas-cozinha',nome: 'PCP — Etiquetas da Cozinha',    rota: '/pcp/etiquetas/cozinha',              perm: 'pcp.etiquetas' },
    { slug: 'pcp-etiquetas-dados',nome: 'PCP — Dados de Etiquetas',     rota: '/pcp/etiquetas/dados',                perm: 'pcp.etiquetas' },
    // ── Estoque ──────────────────────────────────
    { slug: 'estoque-posicao',    nome: 'Estoque — Posição',            rota: '/estoque/posicao',                    perm: 'estoque' },
    { slug: 'estoque-ajuste',     nome: 'Estoque — Ajuste',             rota: '/estoque',                            perm: 'estoque' },
    { slug: 'estoque-inventario', nome: 'Estoque — Inventário',         rota: '/estoque/inventario',                 perm: 'estoque' },
    { slug: 'estoque-historico',  nome: 'Estoque — Histórico',          rota: '/estoque/historico',                  perm: 'estoque' },
    // ── Configurações ────────────────────────────
    { slug: 'config-gerais',               nome: 'Configurações — Gerais',        rota: '/admin/config',                      perm: 'configuracoes' },
    { slug: 'config-clientes-sem-ie',      nome: 'Configurações — Clientes sem inscrição estadual', rota: '/config/clientes-sem-ie', perm: 'admin' },
    { slug: 'config-precos',               nome: 'Configurações — Preços',        rota: '/config/tabela-precos',              perm: 'configuracoes' },
    { slug: 'config-bancos',               nome: 'Configurações — Bancos',        rota: '/config/contas-financeiras',         perm: 'configuracoes' },
    { slug: 'config-metas',                nome: 'Configurações — Metas',         rota: '/config/metas',                      perm: 'configuracoes' },
    { slug: 'config-comissoes',            nome: 'Configurações — Comissões',     rota: '/config/comissoes',                  perm: 'configuracoes' },
    { slug: 'config-categorias-produto',   nome: 'Configurações — Cat. Produtos', rota: '/config/categorias-produto',         perm: 'configuracoes' },
    { slug: 'config-categorias-cliente',   nome: 'Configurações — Cat. Clientes', rota: '/config/categorias-cliente',         perm: 'configuracoes' },
    { slug: 'config-setores',             nome: 'Configurações — Setores',       rota: '/config/setores',                    perm: 'configuracoes' },
    { slug: 'config-ia',                  nome: 'Configurações — Inteligência artificial', rota: '/config/ia',          perm: 'configuracoes' },
    { slug: 'config-agenda-google',       nome: 'Configurações — Agenda Google',           rota: '/config/agenda-google', perm: 'configuracoes' },
    { slug: 'config-cidades',              nome: 'Configurações — Cidades',       rota: '/config/cidades',                    perm: 'configuracoes' },
    { slug: 'configuracoes-impressoras',    nome: 'Configurações — Impressoras',   rota: '/config/impressoras',                perm: 'admin' },
    { slug: 'config-categorias-estoque',   nome: 'Configurações — Cat. Estoque',  rota: '/config/categorias-estoque',         perm: 'configuracoes' },
];

// ─────────────────────────────────────────────
// Carrega os manuais (uma vez, na inicialização). Em produção os arquivos vêm
// junto no deploy do backend, então editar um manual + publicar = Clippy atualizado.
// ─────────────────────────────────────────────
const MANUAIS_DIR = path.join(__dirname, '..', 'manuais', 'abas');

function carregarManuais() {
    const map = {};
    try {
        for (const f of fs.readdirSync(MANUAIS_DIR)) {
            if (!f.endsWith('.md') || f.toLowerCase() === 'readme.md') continue;
            const slug = f.replace(/\.md$/, '');
            const raw = fs.readFileSync(path.join(MANUAIS_DIR, f), 'utf8');
            let corpo = raw;
            const fm = raw.match(/^---\n[\s\S]*?\n---\n?/); // remove frontmatter
            if (fm) corpo = raw.slice(fm[0].length);
            corpo = corpo.trim();
            let resumo = '';
            const m = corpo.match(/##\s*O que é\s*\n+([^\n]+)/i);
            if (m) resumo = m[1].replace(/[*_>#`]/g, '').trim();
            map[slug] = { resumo, corpo };
        }
    } catch (e) {
        console.error('[copiloto] Falha ao carregar manuais:', e.message);
    }
    return map;
}

const MANUAIS = carregarManuais();
console.log(`[copiloto] ${Object.keys(MANUAIS).length} manuais de abas carregados.`);

// ─────────────────────────────────────────────
// Permissão — espelha o hasPermission do AuthContext do frontend.
//
// Tipos suportados em `perm`:
//   null          → acesso livre (qualquer usuário logado)
//   'chave'       → boolean direto (ex: 'Pode_Acessar_Caixa')
//   'catalogo'    → objeto { view, edit } — verifica .view === true
//   'estoque'     → array — verifica length > 0
//   'pcp.itens'   → notação ponto: perms.pcp.itens (boolean)
//   ['a', 'b']    → array de perms — acesso se QUALQUER uma for válida
// ─────────────────────────────────────────────
function resolverUmaChave(perms, key) {
    // Notação ponto: 'pcp.itens' → perms.pcp.itens
    if (key.includes('.')) {
        const [parent, child] = key.split('.');
        const parentVal = perms[parent];
        if (!parentVal || typeof parentVal !== 'object' || Array.isArray(parentVal)) return false;
        const val = parentVal[child];
        return typeof val === 'boolean' ? val : false;
    }
    const val = perms[key];
    if (typeof val === 'boolean') return val;
    // Array (estoque): tem algum item
    if (Array.isArray(val)) return val.length > 0;
    // Objeto (catalogo, pedidos, rota, clientes, produtos, vendedores, sync, configuracoes):
    // verifica .view === true — NÃO usa some(Boolean) para evitar falso-positivo com 'vinculados'
    if (val && typeof val === 'object') return val.view === true;
    return false;
}

function podeAcessar(perms, perm) {
    if (!perms) return false;
    if (perms.admin) return true;
    if (!perm) return true;
    const chaves = Array.isArray(perm) ? perm : [perm];
    return chaves.some((k) => resolverUmaChave(perms, k));
}

// ─────────────────────────────────────────────
// Seleção por relevância (palavras-chave) — para gastar poucos tokens
// ─────────────────────────────────────────────
const STOPWORDS = new Set([
    'como', 'onde', 'qual', 'quais', 'para', 'pra', 'uma', 'com', 'que', 'dos', 'das',
    'fazer', 'quero', 'posso', 'faco', 'tem', 'sobre', 'meu', 'minha', 'isso', 'aqui',
    'app', 'sistema', 'aba', 'tela', 'consigo', 'consegue', 'preciso', 'sei', 'fica',
]);
function normalizar(s) {
    return (s || '').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
}
function tokenizar(s) {
    return normalizar(s).split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOPWORDS.has(w));
}

function selecionarRelevantes(pergunta, abasAcessiveis, n = 3) {
    const qt = [...new Set(tokenizar(pergunta))];
    if (!qt.length) return [];
    const scored = abasAcessiveis.map((a) => {
        const man = MANUAIS[a.slug] || {};
        const titulo = new Set(tokenizar(`${a.nome} ${man.resumo || ''}`));
        const corpoNorm = normalizar(man.corpo || '');
        let score = 0;
        for (const t of qt) {
            if (titulo.has(t)) score += 2;
            else if (corpoNorm.includes(t)) score += 1;
        }
        return { a, score };
    });
    return scored.filter((x) => x.score > 0).sort((x, y) => y.score - x.score).slice(0, n).map((x) => x.a);
}

// Extrai o trecho ÚTIL do manual para responder: descarta as seções de
// desenvolvedor ("Depende de", "Arquivos no código"), que ficam no fim e só
// gastam tokens. Mantém "O que é / O que dá pra fazer / Como fazer / Permissões".
//
// Manual maior que o limite NÃO pode ser cortado só pelo começo: a seção que
// responde a pergunta pode estar no fim (ex.: "NF-e de devolução" começava no
// caractere 4283 e o corte em 4000 fazia o Clippy responder que a função não
// existe). Por isso as seções que mencionam os termos da pergunta entram PRIMEIRO
// no orçamento; o resto completa na ordem original até o limite.
function trechoUtil(corpo, tokensPergunta = []) {
    if (!corpo) return '';
    const corte = corpo.search(/\n##\s*(Depende|Arquivos)/i);
    const util = (corte > 0 ? corpo.slice(0, corte) : corpo).trim();
    const LIMITE = 8000;
    if (util.length <= LIMITE) return util;

    const blocos = util.split(/\n(?=###?\s)/);
    // Quanto mais termos da pergunta o bloco cita, mais cedo ele entra no orçamento
    // (empate mantém a ordem original do manual). A introdução (bloco 0) sempre entra.
    const pontuacao = blocos.map((b) => {
        const bn = normalizar(b);
        return tokensPergunta.filter((t) => bn.includes(t)).length;
    });
    const ordem = blocos
        .map((_, i) => i)
        .sort((a, b) => (a === 0 ? -1 : b === 0 ? 1 : pontuacao[b] - pontuacao[a] || a - b));
    let out = '';
    for (const i of ordem) {
        const restante = LIMITE - out.length;
        if (restante <= 0) break;
        out += (out ? '\n' : '') + blocos[i].slice(0, restante);
    }
    return out.trim();
}

const PERSONA = `Você é o "Luke", o assistente de ajuda do app de gestão da Hardt Salgados.
Sua função aqui na aba de ajuda é ensinar o usuário a usar o sistema: ONDE fica cada coisa e COMO fazer cada tarefa, com base nos manuais das telas.
REGRAS:
- Você NÃO tem acesso a dados de negócio (vendas, valores, nomes de clientes). Se pedirem números/dados, diga que aqui na ajuda você só orienta como usar o app e indique a tela onde ele encontra isso.
- Baseie-se SOMENTE no índice e nos manuais fornecidos. NUNCA invente telas, menus, botões ou caminhos.
- Se a tarefa é feita numa tela listada em "TELAS QUE EXISTEM MAS ESTE USUÁRIO NÃO PODE ACESSAR", diga que a função existe no sistema, que este usuário não tem acesso e que deve pedir ao administrador; NÃO ensine o passo a passo e deixe "atalhos": []. Se não existir em nenhuma das listas, diga que a função não consta no sistema.
- Responda de forma COMPLETA e prática, em português do Brasil: se o manual traz um passo a passo, liste TODOS os passos em ordem. NUNCA escreva "siga os passos abaixo" (ou parecido) sem de fato listar os passos. Use as informações do manual, não invente nem resuma a ponto de ficar vago.
- FORMATO: quando houver passos, escreva UM passo por linha, cada um iniciando com "1.", "2.", "3."... e uma quebra de linha real (\\n) entre eles. Use texto simples, SEM markdown (nada de **, *, # ou _). Se precisar destacar um botão, escreva o nome entre aspas, ex.: clique em "+ Entrada".
- NOVIDADES DO SISTEMA: quando sai uma melhoria, o mascote no canto da tela balança com uma bolinha vermelha; tocar nele mostra o anúncio completo da novidade. Para REVER a última novidade a qualquer momento: abrir o assistente e tocar no card de novidade ou ícone de presente no topo.`;

/**
 * Responde uma dúvida de uso com base nos manuais das abas acessíveis ao usuário.
 * @returns {Promise<{resposta:string, atalhos:Array<{label,rota}>}>}
 */
async function responderAjuda({ pergunta, historico = [], perms = {}, usuarioId = null, usuarioNome = null } = {}) {
    if (!ai.isConfigured()) {
        const err = new Error('IA não configurada (defina OPENAI_API_KEY ou GEMINI_API_KEY).');
        err.statusCode = 503;
        throw err;
    }
    if (!pergunta || !pergunta.trim()) {
        const err = new Error('Pergunta vazia.');
        err.statusCode = 400;
        throw err;
    }

    const acessiveis = ABAS.filter((a) => podeAcessar(perms, a.perm));
    const naoAcessiveis = ABAS.filter((a) => !podeAcessar(perms, a.perm)).map((a) => `- ${a.nome}`).join('\n');
    // A aba "Pedir ao Luke" só entra na orientação quando o chat está de fato utilizável:
    // agente configurado + chat ligado + usuário com permissão (ou admin). Falha ao ler a config = não inclui.
    let chatLukeUtilizavel = false;
    if (perms?.admin === true || perms?.Pode_Usar_Chat_Luke === true) {
        try {
            const cfg = await require('./chatLukeService').lerConfig();
            chatLukeUtilizavel = !!(cfg && cfg.agenteId && cfg.ativo === true);
        } catch (e) {
            console.error('[Copiloto] Falha ao ler a config do chat do Luke (orientação cai no financeiro):', e.message);
        }
    }
    const orientacaoBpo = chatLukeUtilizavel
        ? '- Pedidos operacionais de lançamento de conta/nota, correção financeira ou fechamento NÃO são executados nesta aba de dúvidas: oriente o usuário a usar a aba "Pedir ao Luke" para enviar o comprovante ou pedido.'
        : '- Pedidos operacionais de lançamento de conta/nota, correção financeira ou fechamento NÃO são executados por você aqui: oriente o usuário a encaminhar ao setor financeiro.';

    const indice = acessiveis
        .map((a) => {
            const r = MANUAIS[a.slug]?.resumo;
            return `- ${a.nome} (${a.rota})${r ? ': ' + r : ''}`;
        })
        .join('\n');

    const relevantes = selecionarRelevantes(pergunta, acessiveis);
    const tokensPergunta = [...new Set(tokenizar(pergunta))];
    const detalhes = relevantes
        .map((a) => `### ${a.nome} (${a.rota})\n${trechoUtil(MANUAIS[a.slug]?.corpo, tokensPergunta)}`)
        .join('\n\n');

    const system = `${PERSONA}
${orientacaoBpo}

ÍNDICE DAS TELAS (todas que ESTE usuário pode acessar):
${indice || '(nenhuma tela liberada)'}

TELAS QUE EXISTEM MAS ESTE USUÁRIO NÃO PODE ACESSAR (somente nomes — NÃO dê passo a passo nem atalho):
${naoAcessiveis || '(nenhuma — este usuário acessa todas as telas)'}

MANUAIS DAS TELAS MAIS RELEVANTES À PERGUNTA:
${detalhes || '(nenhum manual específico selecionado — use o índice acima)'}

Responda SEMPRE em JSON neste formato:
{ "resposta": "explicação de onde/como fazer", "atalhos": [{ "label": "Nome da tela", "rota": "/rota" }] }
- No máximo 2 atalhos, apenas com rotas que aparecem no índice acima.
- Se não houver tela aplicável, deixe "atalhos": [].`;

    const msgs = historico
        .filter((h) => h && (h.role === 'user' || h.role === 'assistant') && h.content)
        .slice(-8)
        .map((h) => ({ role: h.role, content: String(h.content).slice(0, 800) }));

    msgs.push({ role: 'user', content: pergunta.trim().slice(0, 800) });

    const { texto, modelo, provider } = await ai.gerarTexto({
        system,
        mensagens: msgs,
        maxTokens: 1500, // gpt-6-luna gasta parte do teto em raciocínio (max_completion_tokens)
        temperature: 0.2,
        json: true,
        uso: { origem: 'CLIPPY', usuarioId, usuarioNome },
    });

    let parsed;
    try {
        parsed = JSON.parse(texto);
    } catch {
        parsed = { resposta: texto, atalhos: [] };
    }

    const rotasValidas = new Set(acessiveis.map((a) => a.rota));
    const atalhos = (Array.isArray(parsed.atalhos) ? parsed.atalhos : [])
        .filter((a) => a && typeof a.rota === 'string' && rotasValidas.has(a.rota))
        .slice(0, 2)
        .map((a) => ({ label: String(a.label || a.rota), rota: a.rota }));

    return { resposta: parsed.resposta || texto, atalhos, modelo, provider };
}

module.exports = { responderAjuda, ABAS, trechoUtil, tokenizar };
