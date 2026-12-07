/**
 * Background Schedulers
 * Extraído de index.js — mesmos services, intervalos e ordem de execução.
 */

function startSchedulers() {
    // === 1. KEEP-ALIVE SYSTEM ===
    // Garante que o token nunca expire mesmo se o sistema estiver ocioso.
    // Executa a cada 45 minutos (45 * 60 * 1000 = 2700000 ms). Fica para a Fase 6 da
    // remoção do CA (docs/plano-remocao-conta-azul.md) — enquanto isso, se o token já
    // estiver morto (refresh_token expirado/revogado), NÃO fica gritando a cada 45min:
    // 1 linha de warn (o `contaAzulService` já registra o detalhe em SyncLog).
    console.log('⏰ Iniciando sistema de Keep-Alive do Token Conta Azul...');
    const contaAzulService = require('../services/contaAzulService');

    // Primeira execução imediata (async, não bloqueia)
    contaAzulService.getAccessToken().catch(() => console.warn('⚠️ Keep-Alive: token do Conta Azul indisponível (reconectar em /financeiro/por-conta).'));

    setInterval(async () => {
        try {
            await contaAzulService.getAccessToken();
        } catch (_) {
            console.warn('⚠️ Keep-Alive: token do Conta Azul indisponível (reconectar em /financeiro/por-conta).');
        }
    }, 2700000); // 45 minutos

    // === 2. AUTO-SYNC SYSTEM (Dados) — DESLIGADO (Fase 3 da remoção do CA, 09/2026) ===
    // Sincronizava produtos automaticamente a cada 1 hora. Desde que produtos são
    // 100% do app (dono confirmou, 09/2026, docs/plano-remocao-conta-azul.md),
    // nenhum produto novo nasce no CA — o agendamento foi removido. A chamada avulsa
    // que syncPedidosService.js fazia após faturar um pedido também foi removida —
    // `contaAzulService.syncProdutos()` não tem mais nenhum consumidor no app.

    // === 3. AUTO-SYNC PEDIDOS (Bidirecional) — DESLIGADO (Fase 3 da remoção do CA, 09/2026) ===
    // Detectava pedido alterado/excluído no CA a cada 15 minutos. Desde 23/07/2026
    // (CA_SOMENTE_LEITURA) nenhum pedido novo nasce no CA — não há mais o que
    // detectar. A função `contaAzulService.syncPedidosModificados()` continua
    // existindo (sem consumidor), só o agendamento foi removido.

    // === 4. WORKER DE PEDIDOS (Faturamento local) ===
    // Checa a fila de pedidos a faturar a cada 30 segundos. Desde CA_SOMENTE_LEITURA
    // (23/07/2026) o faturamento é só local — não envia mais nada ao CA.
    console.log('⏰ Iniciando Worker de Pedidos (Faturamento local)...');
    const syncPedidosService = require('../services/syncPedidosService');
    setInterval(async () => {
        await syncPedidosService.processarFila();
    }, 30000); // 30 segundos

    // === 4.1. AUTO-SYNC BAIXAS (Contas a Receber CA → App) — DESLIGADO (CA descontinuado, 11/2026) ===
    // Rodava a cada 1h (e 5min após o start) chamando contasReceberSyncService.sincronizarTodasAbertas().
    // O Conta Azul não existe mais (dono confirmou) e o refresh token deu invalid_grant: cada ciclo
    // gerava ~55 erros no log. O service e as rotas manuais continuam no repo, só o agendamento saiu.
    // Baixa de recebíveis segue pelo app (Caixa) e pelo worker Asaas (4.1b).

    // === 4.1b. RETENTATIVA DE BAIXAS ASAAS ===
    // Cobranças Asaas RECEBIDAS com baixa pendente (ex.: pedido especial convertido
    // que ainda não tinha venda no CA na hora do webhook). Idempotente e barato.
    console.log('⏰ Iniciando Retentativa de Baixas Asaas...');
    const asaasBaixaService = require('../services/asaasBaixaService');
    setTimeout(() => {
        setInterval(() => {
            asaasBaixaService.reprocessarPendentes()
                .catch(err => console.error('⚠️ Worker Baixas Asaas Error:', err.message));
        }, 600000); // 10 minutos
    }, 240000); // primeira execução 4min após o start

    // === 4.2. CONTAS A PAGAR / FORNECEDORES ↔ CA ===
    // Workers 100% isolados: cada método já engole os próprios erros e, sem token
    // do CA configurado, pula silenciosamente. Nunca derrubam o servidor.
    // MANTIDOS LIGADOS (60s): processarFilaFornecedores e processarFilaDespesas. Com CA_SOMENTE_LEITURA
    // eles só DRENAM filas no banco (ENVIAR -> NAO_ENVIAR), sem chamar o CA; fornecedores.js e
    // contasPagar.js (reenviar-ca, baixa em conta legada) ainda gravam 'ENVIAR' e dependem dessa drenagem.
    console.log('⏰ Iniciando Workers de Contas a Pagar/Fornecedores (↔ CA)...');
    const contasPagarCaSync = require('../services/contasPagarCaSyncService');

    // Envio de fornecedores (a cada 60s) — primeira execução 90s após o start
    setTimeout(() => {
        setInterval(() => {
            contasPagarCaSync.processarFilaFornecedores()
                .catch(err => console.error('⚠️ Worker Fornecedores→CA Error:', err.message));
        }, 60000);
    }, 90000);

    // Envio de despesas + consulta de protocolos (a cada 60s) — primeira execução 2min após o start
    setTimeout(() => {
        setInterval(() => {
            contasPagarCaSync.processarFilaDespesas()
                .catch(err => console.error('⚠️ Worker Despesas→CA Error:', err.message));
        }, 60000);
    }, 120000);

    // Conferência de baixas no CA (30min) — DESLIGADO (CA descontinuado, 11/2026)
    // Só lia GET /parcelas/{id}/baixa de títulos legados (idParcelaCA) e com o refresh token em
    // invalid_grant não traz nada. Baixa de Contas a Pagar nasce no app (ledger local). O método
    // conferirBaixasCA e a rota manual continuam no service.

    // Sincronização de contas financeiras (bancos/caixas) do CA (6h) — DESLIGADO (CA descontinuado, 11/2026)
    // Os seletores (listarContasFinanceirasSeguro) leem a tabela local contas_financeiras; o CA só
    // era fallback com a tabela vazia. sincronizarContasFinanceiras e a rota admin continuam no service.

    // === 4.3. CAPTURA DE NF-e (SEFAZ Distribuição DF-e) ===
    // Consulta as NF-e emitidas contra o nosso CNPJ e alimenta a caixa de Notas Recebidas.
    // O tick roda de hora em hora, mas a CADÊNCIA REAL é a trava do serviço
    // (app_configs.sefaz_intervalo_horas, padrão 3h): o ciclo só consulta se já passou o
    // intervalo desde a última — evita o cStat 656 (consumo indevido) e deixa folga para
    // as consultas manuais (Consultar agora / Buscar pela chave). 100% isolado: sem
    // certificado ou com a captura desligada (captura_nfe_ativa), o ciclo pula em silêncio.
    console.log('⏰ Iniciando Captura de NF-e (SEFAZ DF-e)...');
    const sefazDfeService = require('../services/sefazDfeService');
    const _runDfe = () => {
        sefazDfeService.executarCiclo()
            .catch(err => console.error('⚠️ Worker SEFAZ DF-e Error:', err.message));
    };
    // Primeira execução 4min após o start (servidor estável, sem competir com os outros syncs)
    setTimeout(_runDfe, 240000);
    setInterval(_runDfe, 3600000); // tick de 60 min (a trava de intervalo controla a cadência real)

    // === 4.4. CAPTURA DE NFS-e (Ambiente de Dados Nacional — serviços tomados) ===
    // Consulta as NFS-e onde somos tomador no ambiente nacional (mesmo certificado A1).
    // Mesma trava de intervalo da NF-e (padrão 3h). Isolado: sem certificado ou com a
    // captura desligada (captura_nfse_ativa), o ciclo pula em silêncio.
    console.log('⏰ Iniciando Captura de NFS-e (ADN nacional)...');
    const nfseAdnService = require('../services/nfseAdnService');
    const _runNfse = () => {
        nfseAdnService.executarCiclo()
            .catch(err => console.error('⚠️ Worker NFS-e ADN Error:', err.message));
    };
    // 7min após o start (defasado da NF-e para não competir)
    setTimeout(_runNfse, 420000);
    setInterval(_runNfse, 3600000); // tick de 60 min (a trava de intervalo controla a cadência real)

    // === 4.5. BUSCAS POR CHAVE AGENDADAS ===
    // Quando o usuário agenda uma busca por chave (SEFAZ estava no intervalo de espera),
    // este worker processa a fila UMA por vez — a própria trava de ~1 consulta por hora
    // regula o ritmo. A nota aparece sozinha na lista quando a SEFAZ libera.
    const _runBuscasAgendadas = () => {
        sefazDfeService.processarBuscasAgendadas()
            .catch(err => console.error('⚠️ Worker Buscas Agendadas Error:', err.message));
    };
    setTimeout(_runBuscasAgendadas, 300000);    // 5min após o start
    setInterval(_runBuscasAgendadas, 600000);   // a cada 10 min tenta processar a próxima da fila

    // === 5. CRON JOB INTELLIGENCE COMERCIAL ===
    // Recalcula todos os clientes 1 vez por dia, na madrugada (aprox 03:00)
    console.log('⏰ Agendando Motor Analítico (Inteligência Comercial)...');
    const clienteInsightService = require('../services/clienteInsightService');

    const scheduleNextRecalculation = () => {
        const now = new Date();
        const night = new Date(
            now.getFullYear(),
            now.getMonth(),
            now.getDate() + 1, // Amanhã
            3, 0, 0 // 03:00 AM
        );
        const msToNight = night.getTime() - now.getTime();

        setTimeout(async () => {
            try {
                await clienteInsightService.recalcularTodosClientes();
            } catch (e) { console.error(e); }
            scheduleNextRecalculation(); // re-agenda pro dia seguinte
        }, msToNight);
    };
    scheduleNextRecalculation();

    // === 6. IA NOTURNA — DESLIGADA em 11/11/2026 (pedido do dono) ===
    // Antes, às 23:30, gerava orientação IA dos clientes da rota do dia seguinte.
    // Não roda mais. CONTINUAM ligados: o recálculo das 03:00 (bloco 5) e a orientação IA
    // gerada logo após cada atendimento (atendimentoService). Para religar, restaurar o
    // agendamento a partir do histórico do git (scheduleIANoturna / orientacaoService).

    // === 6.1. SNAPSHOT MENSAL DE CUSTO DOS PRODUTOS ===
    // Grava 1 ponto de custo/preço por produto por mês (tela Produtos · Margem).
    // No boot: preenche os últimos 6 meses com o custo atual (só na 1ª vez, se a
    // tabela estiver vazia). Depois, todo dia ~02:00, atualiza o mês corrente —
    // meses passados ficam congelados e o histórico se acumula sozinho.
    console.log('⏰ Agendando Snapshot de Custo dos Produtos...');
    const produtoMargemService = require('../services/produtoMargemService');
    setTimeout(() => {
        produtoMargemService.backfillInicial(6)
            .then((r) => { if (!r.pulou) console.log('[CustoHistorico] Backfill inicial concluído.'); })
            .catch((e) => console.error('[CustoHistorico] Falha no backfill inicial:', e.message));
    }, 30 * 1000); // 30s após o boot, sem travar a subida

    const scheduleSnapshotCusto = () => {
        const now = new Date();
        const alvo = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 2, 0, 0); // 02:00
        if (alvo <= now) alvo.setDate(alvo.getDate() + 1);
        setTimeout(async () => {
            try {
                const r = await produtoMargemService.capturarMes();
                console.log(`[CustoHistorico] Snapshot do mês ${r.mesRef}: ${r.produtos} produtos.`);
            } catch (e) { console.error('[CustoHistorico] Falha no snapshot diário:', e.message); }
            scheduleSnapshotCusto();
        }, alvo.getTime() - now.getTime());
    };
    scheduleSnapshotCusto();

    // === 6.2. REDE DE SEGURANÇA DO SNAPSHOT DE CUSTO NO PEDIDO (Indicadores de Gestão) ===
    // A cada 30 min completa itens sem custo congelado de pedidos recentes (processo pode ter
    // caído entre o RECEBIDO e o faturarPedido). Nunca lança; só grava em itens sem snapshot.
    const custoSnapshotService = require('../services/custoSnapshotService');
    setInterval(() => {
        custoSnapshotService.completarSnapshotsPendentes().catch((e) =>
            console.error('[CustoSnapshot] Falha no job de 30 min:', e.message));
    }, 30 * 60 * 1000);

    // === 6.3. REDE DE SEGURANÇA DA APURAÇÃO DE CUSTO/PERDA DAS ORDENS DE PRODUÇÃO (Indicadores de Gestão) ===
    // A cada 30 min apura ordens FINALIZADAS recentes sem custo (processo pode ter caído entre a
    // finalização e a apuração). Nunca lança; só grava em ordens ainda sem apuração.
    setInterval(() => {
        try {
            require('../services/ordemCustoService').apurarPendentes().catch((e) =>
                console.error('[OrdemCusto] Falha no job de 30 min:', e.message));
        } catch (e) { console.error('[OrdemCusto] Job indisponível:', e.message); }
    }, 30 * 60 * 1000);

    // === 7. MENSAGENS AGENDADAS ===
    // Verifica a cada minuto se há mensagens para enviar (horário SP).
    console.log('⏰ Iniciando sistema de Mensagens Agendadas...');
    const prisma = require('../config/database');
    const mensagemAgendadaService = require('../services/mensagemAgendadaService');
    const DIAS_SIGLA_MSG = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB'];

    setInterval(async () => {
        try {
            // Horário atual em SP (process.env.TZ já é 'America/Sao_Paulo')
            const agora = new Date();
            const hh = String(agora.getHours()).padStart(2, '0');
            const mm = String(agora.getMinutes()).padStart(2, '0');
            const horaAtual = `${hh}:${mm}`;
            const siglaDia = DIAS_SIGLA_MSG[agora.getDay()];

            const configs = await prisma.mensagemAgendada.findMany({
                where: { ativo: true, hora: horaAtual, diasSemana: { has: siglaDia } },
                include: { vendedor: true }
            });

            for (const config of configs) {
                // Previne reenvio se já foi enviado neste mesmo minuto hoje
                if (config.ultimoEnvio) {
                    const ultimo = new Date(config.ultimoEnvio);
                    const mesmoDia = ultimo.toDateString() === agora.toDateString();
                    const mesmaHora = `${String(ultimo.getHours()).padStart(2,'0')}:${String(ultimo.getMinutes()).padStart(2,'0')}` === horaAtual;
                    if (mesmoDia && mesmaHora) continue;
                }

                console.log(`[MensagemAgendada] Disparando tipo=${config.tipo} para ${config.vendedor.nome} (${horaAtual})`);
                let resultado = { ok: false, motivo: 'Tipo desconhecido' };
                if (config.tipo === 'meta') {
                    resultado = await mensagemAgendadaService.enviarMeta(config.vendedor);
                } else if (config.tipo === 'atendimento') {
                    resultado = await mensagemAgendadaService.enviarAtendimento(config.vendedor);
                }

                if (resultado.ok) {
                    await prisma.mensagemAgendada.update({
                        where: { id: config.id },
                        data: { ultimoEnvio: agora }
                    });
                } else {
                    console.warn(`[MensagemAgendada] Falha para ${config.vendedor.nome}: ${resultado.motivo}`);
                }
            }
        } catch (e) {
            console.error('[MensagemAgendada] Erro no scheduler:', e.message);
        }
    }, 60 * 1000); // a cada 1 minuto

    // === 7.1. RÉGUA DE COBRANÇA (inadimplentes) ===
    // A cada 5 min confere, PARA CADA forma de recebimento ativa, se chegou o
    // horário dela (horaEnvio próprio ou o horário geral de app_configs
    // 'cobranca_config') e roda a régua daquela forma UMA vez por dia
    // (controle em cobranca_configs.ultima_execucao_dia). Respeita os dias da
    // semana configurados (padrão seg–sex). Os envios saem em FILA, com 1 min
    // entre mensagens, conferindo no CA antes de cada envio. 100% isolado.
    console.log('⏰ Iniciando Régua de Cobrança (inadimplentes)...');
    const cobrancaService = require('../services/cobrancaService');
    setInterval(async () => {
        try {
            const global = await cobrancaService.getCobrancaConfigGlobal();
            if (!global.ativo) return;

            const agora = new Date();
            // Só roda nos dias da semana configurados (nada de cobrar no fim de semana)
            const siglaHoje = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SAB'][agora.getDay()];
            if (!global.diasSemana.includes(siglaHoje)) return;

            const horaAtual = `${String(agora.getHours()).padStart(2, '0')}:${String(agora.getMinutes()).padStart(2, '0')}`;
            const hojeStr = `${agora.getFullYear()}-${String(agora.getMonth() + 1).padStart(2, '0')}-${String(agora.getDate()).padStart(2, '0')}`;

            const configs = await prisma.cobrancaConfig.findMany({ where: { ativo: true } });
            for (const cfg of configs) {
                const hora = cfg.horaEnvio || global.horaEnvio;
                if (horaAtual < hora) continue;
                if (cfg.ultimaExecucaoDia === hojeStr) continue; // já rodou hoje

                // Marca ANTES de rodar (se falhar no meio, não repete o dia todo)
                await prisma.cobrancaConfig.update({ where: { id: cfg.id }, data: { ultimaExecucaoDia: hojeStr } });
                console.log(`[Cobranca] ${hora} atingido — executando régua da forma "${cfg.formaRecebimento}"...`);
                const r = await cobrancaService.executarRegua({ configId: cfg.id });
                if (r && r.motivo === 'Régua já em execução') {
                    // Outra fila em andamento (ex.: disparo manual) — devolve a vez p/ o próximo ciclo
                    await prisma.cobrancaConfig.update({ where: { id: cfg.id }, data: { ultimaExecucaoDia: cfg.ultimaExecucaoDia } });
                }
            }
        } catch (e) {
            console.error('⚠️ Worker Régua de Cobrança Error:', e.message);
        }
    }, 5 * 60 * 1000); // a cada 5 minutos

    // === 8. ALERTA DE CERTIFICADO A1 VENCENDO ===
    // 1x/dia (08:00) avisa os admins (com telefone) por WhatsApp nos limiares
    // 30/15/7/3/1 dias e quando vencido. Isolado: nunca derruba nada.
    console.log('⏰ Agendando alerta de validade do Certificado A1...');
    const certificadoService = require('../services/certificadoService');
    const _runCertAlerta = () => {
        certificadoService.alertarValidadeCertificado()
            .catch(err => console.error('⚠️ Alerta Certificado Error:', err.message));
    };
    setTimeout(_runCertAlerta, 300000); // 5min após o start
    const scheduleCertAlerta = () => {
        const now = new Date();
        const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 8, 0, 0);
        if (target <= now) target.setDate(target.getDate() + 1);
        setTimeout(() => { _runCertAlerta(); scheduleCertAlerta(); }, target.getTime() - now.getTime());
    };
    scheduleCertAlerta();

    // === 9. FILA DE WHATSAPP (bot da Ana) ===
    // Reenvia o que falhou de forma reagendável: teto de 200/h do bot, Z-API fora
    // do ar, ou o modo de emergência do bot ligado (§6 do contrato). Retry usa a
    // MESMA `referencia` — a idempotência do bot garante que não duplique.
    // Isolado: nunca derruba nada.
    console.log('⏰ Iniciando Worker da fila de WhatsApp (bot)...');
    const botWhatsappService = require('../services/botWhatsappService');
    const _runFilaWhatsapp = () => {
        botWhatsappService.processarFila()
            .catch(err => console.error('⚠️ Fila WhatsApp Error:', err.message));
    };
    setTimeout(_runFilaWhatsapp, 180000);        // 3min após o start
    setInterval(_runFilaWhatsapp, 5 * 60 * 1000); // a cada 5 minutos

    // === 9b. SELO DO WHATSAPP DO CLIENTE (uso real) ===
    // 1x por dia (04:20), na madrugada: casa `bot_whatsapp_envios` com o cadastro
    // e marca EM_USO / COM_PROBLEMA. NÃO pode ser calculado na listagem de clientes
    // (ela carrega ~2000 registros). Isolado: nunca derruba nada.
    console.log('⏰ Agendando o selo do WhatsApp dos clientes...');
    const _runSeloWhatsapp = () => {
        // ComTrava: se o botão da tela já disparou a varredura, o job entra na MESMA
        // rodada em vez de abrir uma segunda em paralelo no banco compartilhado.
        require('../services/whatsappSeloService').recalcularComTrava()
            .catch(err => console.error('⚠️ Selo WhatsApp Error:', err.message));
    };
    const scheduleSeloWhatsapp = () => {
        const now = new Date();
        const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 4, 20, 0);
        if (target <= now) target.setDate(target.getDate() + 1);
        setTimeout(() => { _runSeloWhatsapp(); scheduleSeloWhatsapp(); }, target.getTime() - now.getTime());
    };
    scheduleSeloWhatsapp();

    // === 9c. REGIME TRIBUTÁRIO DOS CLIENTES PJ (Receita) ===
    // 1x por dia (05:00): consulta ~60 clientes (prioriza quem comprou nos últimos 60 dias),
    // pausa de ~1,1s entre chamadas; 429 para a rodada. Isolado: nunca derruba nada.
    console.log('⏰ Agendando a atualização do regime tributário dos clientes...');
    const _runRegimeTributario = () => {
        require('../services/regimeTributarioService').rodarLote({ limite: 60 })
            .then((r) => {
                if (r.jaRodando) return console.log('[Regime] rodada anterior ainda em andamento — pulando.');
                console.log(`[Regime] fila ${r.total}, atualizados ${r.processados}, erros ${r.erros}${r.parouPorLimite ? ' (parou: limite 429)' : ''}`, r.porRegime);
            })
            .catch(err => console.error('[Regime] Error:', err.message));
    };
    const scheduleRegimeTributario = () => {
        const now = new Date();
        const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 5, 0, 0);
        if (target <= now) target.setDate(target.getDate() + 1);
        setTimeout(() => { _runRegimeTributario(); scheduleRegimeTributario(); }, target.getTime() - now.getTime());
    };
    scheduleRegimeTributario();

    // === 10. EXTRATO ASAAS → CONCILIAÇÃO BANCÁRIA ===
    // Busca os lançamentos da conta Asaas (janela de 7 dias, idempotente pelo id
    // do Asaas) e já roda a conciliação automática. Sem ASAAS_API_KEY ou sem a
    // conta vinculada, a rodada devolve ok:false sem chamar a API. Isolado.
    console.log('⏰ Iniciando Worker do extrato Asaas (conciliação bancária)...');
    const asaasExtratoService = require('../services/asaasExtratoService');
    const _runExtratoAsaas = () => {
        asaasExtratoService.sincronizar({ dias: 7, limiteComprovantes: asaasExtratoService.LIMITE_COMPROVANTES_WORKER })
            .then((r) => {
                if (r.ok && (r.novos || r.conciliadosAuto)) {
                    console.log(`[AsaasExtrato] ${r.novos} lançamento(s) novo(s), ${r.conciliadosAuto} conciliado(s) automaticamente.`);
                }
            })
            .catch(err => console.error('⚠️ Extrato Asaas Error:', err.message));
    };
    setTimeout(_runExtratoAsaas, 240000);          // 4min após o start
    setInterval(_runExtratoAsaas, 30 * 60 * 1000); // a cada 30 minutos

    // === 10b. FAXINA ASAAS: título quitado no app → cobrança aberta sai do Asaas sozinha ===
    // O cancelamento no instante da baixa é "melhor esforço": se o Asaas recusou/estava fora, ninguém
    // repetia (boleto vencido continua pagável; QR de entrega vive 12 meses → cliente pode pagar em dobro).
    // A cada 20 min refaz o cancelamento das cobranças PENDENTE/EXPIRADO de título já quitado, com
    // carência de 10 min, teto de 30 por ciclo e backoff em memória p/ as que o Asaas recusa.
    // Inerte no ambiente local, sem ASAAS_API_KEY ou com ASAAS_FAXINA_DESLIGADA=1. Só loga se houve ação.
    let _faxinaAsaasRodando = false;
    let _faxinaAsaasAvisouPulo = false; // o aviso de "pulada" sai 1x por processo, não a cada 20 min
    const _runFaxinaAsaas = async () => {
        if (_faxinaAsaasRodando) return;
        _faxinaAsaasRodando = true;
        try {
            const r = await require('../services/asaasFaxinaService').executar();
            if (r.pulado) {
                if (!_faxinaAsaasAvisouPulo) { console.log(`[AsaasFaxina] pulada: ${r.motivo}.`); _faxinaAsaasAvisouPulo = true; }
            } else if (r.ok && (r.canceladas || r.recusadas || r.emBackoff)) {
                console.log(`[AsaasFaxina] ${r.canceladas} cancelada(s), ${r.recusadas} recusada(s), ${r.emBackoff} em espera.`);
            }
        } catch (err) {
            console.error('⚠️ Faxina Asaas Error:', err.message);
        } finally {
            _faxinaAsaasRodando = false;
        }
    };
    setTimeout(_runFaxinaAsaas, 6 * 60 * 1000);     // 6min após o start
    setInterval(_runFaxinaAsaas, 20 * 60 * 1000);   // a cada 20 minutos

    // === 11. TRANSFERÊNCIAS DO CONTA AZUL → SALDOS POR CONTA — DESLIGADO (Fase 4 da
    // remoção do CA, 09/2026) ===
    // Puxava transferências/despesas/recebimentos lançados direto no CA a cada 3h.
    // O dono confirmou (15/09/2026): "importar o extrato do CA" é só o upload manual
    // de OFX/PDF na Conciliação Bancária (conciliacaoBancaria.js) — a sincronização
    // automática via API nunca foi o que ele usa. caExtratoService.js continua no
    // repo (funções exportadas, sem consumidor) até uma limpeza cosmética futura.

    // === 12. NF-e PRESA EM "PROCESSANDO" (fallback do webhook da Focus) ===
    // O webhook é a via normal, mas a Focus desiste de reenviar depois de
    // 1min → 30min → 1h → 3h → 24h. Sem isto, nota já autorizada na SEFAZ ficava
    // "Processando" na tela (sem DANFE) até alguém clicar "Atualizar" na mão, e o
    // pedido não virava FATURADO. Aqui só CONSULTA a Focus — nunca reemite, então
    // não existe risco de nota em dobro. Isolado: nunca derruba nada.
    console.log('⏰ Iniciando Worker de NF-e presas em processamento (Focus)...');
    const focusNfeEmissao = require('../services/focusNfeEmissaoService');
    const _runNfePresas = () => {
        focusNfeEmissao.consultarPresas({ minutos: 3 })
            .then((r) => {
                if (r.resolvidas) console.log(`[FocusNFe] Consulta ativa: ${r.resolvidas} de ${r.consultadas} nota(s) saíram de "processando".`);
                if (r.erros.length) console.error('⚠️ NF-e presas (consulta):', r.erros.join(' | '));
            })
            .catch(err => console.error('⚠️ NF-e presas Error:', err.message));
    };
    setTimeout(_runNfePresas, 90000);            // 1min30 após o start
    setInterval(_runNfePresas, 5 * 60 * 1000);   // a cada 5 minutos

    // === 13. BACKUP AUTOMÁTICO → GOOGLE DRIVE ===
    // Banco: pg_dump a cada 15 min (janela de perda ≤ 15 min — dado fiscal).
    // Arquivos (uploads): tar.gz 1x/dia na madrugada. Falha persistente avisa os
    // admins por WhatsApp (dentro do próprio service). Isolado: nunca derruba nada.
    console.log('⏰ Iniciando Worker de Backup (banco 15min + arquivos diário)...');
    const backupService = require('../services/backupService');
    const _runBackupBanco = () => {
        backupService.executarBackupBanco()
            .catch(err => console.error('⚠️ Backup Banco Error:', err.message));
    };
    setTimeout(_runBackupBanco, 120000);            // 2min após o start
    setInterval(_runBackupBanco, 15 * 60 * 1000);   // a cada 15 minutos
    const _runBackupUploads = () => {
        backupService.executarBackupUploads()       // idempotente: só roda 1x por dia
            .catch(err => console.error('⚠️ Backup Arquivos Error:', err.message));
    };
    setTimeout(_runBackupUploads, 600000);          // 10min após o start (cobre restart de madrugada)
    setInterval(_runBackupUploads, 3600000);        // tick de 60 min (a trava de dia controla a cadência real)

    // === 14. CONFERÊNCIA DO DINHEIRO DO CAIXA ===
    // Virada do dia: caixa que ficou aberto entra sozinho na fila de conferência
    // (quem imprimiu a folha já entrou antes). Às 8h, avisa no WhatsApp quem
    // confere sobre caixas parados. Isolado: nunca derruba nada.
    console.log('⏰ Iniciando Worker da conferência do dinheiro do caixa...');
    const caixaConfWorker = require('../services/caixaConferenciaWorker');
    const _runCaixaVirada = () => {
        caixaConfWorker.enviarCaixasDaVirada()
            .catch(err => console.error('⚠️ Caixa (virada do dia) Error:', err.message));
    };
    setTimeout(_runCaixaVirada, 150000);            // 2min30 após o start
    setInterval(_runCaixaVirada, 30 * 60 * 1000);   // a cada 30 min (idempotente: só pega quem não foi enviado)

    const _runCaixaAviso = () => {
        caixaConfWorker.avisarCaixasAtrasados()
            .catch(err => console.error('⚠️ Caixa (aviso de atraso) Error:', err.message));
    };
    const scheduleCaixaAviso = () => {
        const now = new Date();
        const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 8, 0, 0);
        if (target <= now) target.setDate(target.getDate() + 1);
        setTimeout(() => { _runCaixaAviso(); scheduleCaixaAviso(); }, target.getTime() - now.getTime());
    };
    scheduleCaixaAviso();

    // === 15. RESUMOS DO CHECKLIST DE VEÍCULOS (WhatsApp interno, 7h e 13h por padrão) ===
    // Idempotente: marcador do dia em app_configs + referência por destinatário (não duplica em restart).
    console.log('⏰ Iniciando Worker dos resumos do checklist de veículos...');
    let _chkResumoRodando = false;
    const _runChecklistResumos = () => {
        if (_chkResumoRodando) return;
        _chkResumoRodando = true;
        require('../services/checklistAvisosService').rodarResumos()
            .catch(err => console.error('⚠️ Checklist (resumos) Error:', err.message))
            .finally(() => { _chkResumoRodando = false; });
    };
    setTimeout(_runChecklistResumos, 3 * 60 * 1000);
    setInterval(_runChecklistResumos, 5 * 60 * 1000);

    // === 15b. AVISO DAS 6H: dias sem foto da volta (checklist de veículos, Dia 3) ===
    // Idempotente: marcador do dia em app_configs + referência por destinatário. Só equipe interna, tipo 'interno'.
    let _chkPendRodando = false;
    const _runChecklistPendencias = () => {
        if (_chkPendRodando) return;
        _chkPendRodando = true;
        require('../services/checklistPendenciasService').rodarAvisoPendencias()
            .catch(err => console.error('⚠️ Checklist (pendências 6h) Error:', err.message))
            .finally(() => { _chkPendRodando = false; });
    };
    setTimeout(_runChecklistPendencias, 4 * 60 * 1000);
    setInterval(_runChecklistPendencias, 5 * 60 * 1000);

    // === Varredura de segurança: pedido ESPECIAL pago em Pix comum vira pedido normal ===
    // Pega o que os gatilhos (conclusão da entrega / conciliação bancária) perderam por falha pontual.
    // Conservadora: últimos 3 dias e nunca antes de 21/10/2026 (corte fixo), só converte (NF-e NUNCA sai sozinha), loga cada conversão.
    let _varreduraEspeciaisRodando = false;
    const _runVarreduraEspeciais = async () => {
        if (_varreduraEspeciaisRodando) return;
        _varreduraEspeciaisRodando = true;
        try {
            const n = await require('../services/pedidoConversaoService').varrerEspeciaisPagos();
            if (n > 0) console.log(`🔁 [Conversão/varredura] ${n} pedido(s) especial(is) convertido(s).`);
        } catch (err) {
            console.error('⚠️ Varredura de especiais pagos Error:', err.message);
        } finally {
            _varreduraEspeciaisRodando = false;
        }
    };
    setTimeout(_runVarreduraEspeciais, 90 * 1000);
    setInterval(_runVarreduraEspeciais, 10 * 60 * 1000);

    // === Agenda Google Produção: rede de segurança do quadro Delivery ===
    // A cada 10 min confere os pedidos em andamento no quadro (cria o que faltou, atualiza a etapa, apaga o que
    // saiu). Inerte sem agenda configurada; só loga quando faz algo.
    setInterval(async () => {
        try { await require('../services/googleCalendarService').reconciliarQuadroDelivery(); }
        catch (err) { console.error('⚠️ Agenda Produção (reconciliar) Error:', err.message); }
    }, 10 * 60 * 1000);

    // === Impressão direta (Etiquetas da Cozinha) ===
    // A cada 60 s: expira trabalho vencido (etiqueta velha NUNCA sai sozinha horas depois), devolve à fila o que
    // ficou "ENVIANDO" sem confirmação do agente (respeitando maxTentativas) e, 1x/dia, apaga conteúdo/linhas antigas.
    let _impressaoRodando = false;
    setInterval(async () => {
        if (_impressaoRodando) return;
        _impressaoRodando = true;
        try {
            await require('../services/impressaoService').expirarELimpar();
        } catch (err) {
            console.error('⚠️ Impressão (expirar/limpar) Error:', err.message);
        } finally {
            _impressaoRodando = false;
        }
    }, 60 * 1000);

    // === Solicitações do agente (PR-B) ===
    // A cada 5 min, direto no banco (vale para qualquer instância): PENDENTE vencida (72 h) vira EXPIRADA e EXECUTANDO há
    // mais de 5 min (servidor caiu no meio da execução) vira ERRO_INDETERMINADO. NUNCA reexecuta nada sozinho.
    let _solAgenteRodando = false;
    setInterval(async () => {
        if (_solAgenteRodando) return;
        _solAgenteRodando = true;
        try {
            const r = await require('../services/agenteSolicitacaoService').varredura();
            if (r.expiradas || r.indeterminadas) console.log(`[AgenteSolicitacao] varredura: ${r.expiradas} expirada(s), ${r.indeterminadas} indeterminada(s)`);
        } catch (err) {
            console.error('⚠️ Solicitações do agente (varredura) Error:', err.message);
        } finally {
            _solAgenteRodando = false;
        }
    }, 5 * 60 * 1000);

    // === Idempotência do agente (matriz, D1) ===
    // 1x por dia (e 2 min depois de subir): apaga as chaves de idempotência com mais de 30 dias. Só banco.
    let _idemAgenteRodando = false;
    const limparIdempotenciaAgente = async () => {
        if (_idemAgenteRodando) return;
        _idemAgenteRodando = true;
        try {
            const n = await require('../services/agenteIdempotenciaService').limparAntigas();
            if (n) console.log(`[AgenteIdempotencia] limpeza: ${n} chave(s) antiga(s) apagada(s)`);
        } catch (err) {
            console.error('⚠️ Idempotência do agente (limpeza) Error:', err.message);
        } finally {
            _idemAgenteRodando = false;
        }
    };
    setTimeout(limparIdempotenciaAgente, 2 * 60 * 1000);
    setInterval(limparIdempotenciaAgente, 24 * 60 * 60 * 1000);

    // === Webhook de saída para o Luke (Fatia A) ===
    // A cada 15 s: varre solicitações que chegaram a estado final desde o marco e envia eventos pendentes (com trava interna).
    // Sem LUKE_WEBHOOK_URL/LUKE_WEBHOOK_SECRET no ambiente, não faz chamada externa (marca DESLIGADO).
    const lukeWebhookService = require('../services/lukeWebhookService');
    const _runLukeWebhook = () => {
        lukeWebhookService.processarFila()
            .catch(err => console.error('⚠️ Webhook do Luke Error:', err.message));
    };
    setTimeout(_runLukeWebhook, 20 * 1000);
    setInterval(_runLukeWebhook, 15 * 1000);

    // === Boleto automático (faturou → emite o boleto Asaas e baixa o PDF) ===
    // A cada 60 s, no máximo 10 itens, 1 por vez com 3 s de pausa. Só age com a chave app_configs `boleto_auto`
    // ligada; inerte no ambiente local e sem ASAAS_API_KEY. Não toca na emissão da NF.
    let _boletoAutoRodando = false;
    setInterval(async () => {
        if (_boletoAutoRodando) return;
        _boletoAutoRodando = true;
        try {
            const r = await require('../services/boletoAutoService').executar();
            if (r.ok && (r.novasEmissoes || r.novosDownloads || Object.keys(r.resultados).length)) {
                console.log(`[BoletoAuto] novos: ${r.novasEmissoes} a emitir, ${r.novosDownloads} a baixar; ciclo: ${JSON.stringify(r.resultados)}`);
            }
        } catch (err) {
            console.error('⚠️ Boleto automático Error:', err.message);
        } finally {
            _boletoAutoRodando = false;
        }
    }, 60 * 1000);
}

module.exports = { startSchedulers };
