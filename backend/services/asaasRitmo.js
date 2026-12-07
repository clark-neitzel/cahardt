// =====================================================================
// Ritmo das chamadas ao Asaas (pedido do dono, 12/2026): 1 por vez, 3 segundos de pausa.
//
// Duas filas independentes, em memória do processo:
//   - `emissao`  → criação de boleto (robô e botão "Gerar boleto")
//   - `download` → PDF do boleto em www.asaas.com/b/pdf/... (impressão em lote e robô)
//
// A pausa conta do FIM de uma chamada ao INÍCIO da próxima.
// A função enfileirada roda no contexto assíncrono de QUEM chamou (importante para o
// assertNaoAgente): a fila só entrega a "vez", não executa a função por conta própria.
// =====================================================================
const INTERVALO_MS = 3000;

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

function erroSemTempo() {
    const e = new Error('Tempo esgotado esperando a vez na fila do Asaas.');
    e.code = 'SEM_TEMPO';
    return e;
}

function criarFila(intervaloMs = INTERVALO_MS) {
    let ocupada = false;
    let ultimoFim = 0;
    let pausadaAte = 0;
    const espera = [];

    function aguardarVez(prazoAte) {
        if (!ocupada) { ocupada = true; return Promise.resolve(); }
        return new Promise((resolve, reject) => {
            let timer = null;
            const ficha = { liberar: () => { if (timer) clearTimeout(timer); resolve(); } };
            if (prazoAte) {
                timer = setTimeout(() => {
                    const i = espera.indexOf(ficha);
                    if (i >= 0) { espera.splice(i, 1); reject(erroSemTempo()); }
                }, Math.max(0, prazoAte - Date.now()));
            }
            espera.push(ficha);
        });
    }

    function passarAVez() {
        const proxima = espera.shift();
        if (proxima) proxima.liberar(); // continua `ocupada`
        else ocupada = false;
    }

    return {
        /**
         * Roda `fn` quando chegar a vez. `fn` recebe { semChamada() } para avisar que NÃO
         * falou com o Asaas (aí a próxima não precisa esperar por causa dela).
         * `prazoAte` (epoch ms): se a vez não chegar a tempo, rejeita com code SEM_TEMPO.
         */
        async rodar(fn, { prazoAte } = {}) {
            await aguardarVez(prazoAte);
            let chamou = false;
            try {
                const falta = ultimoFim + intervaloMs - Date.now();
                if (prazoAte && Date.now() + Math.max(falta, 0) >= prazoAte) throw erroSemTempo();
                if (falta > 0) await dormir(falta);
                chamou = true;
                return await fn({ semChamada: () => { chamou = false; } });
            } finally {
                if (chamou) ultimoFim = Date.now();
                passarAVez();
            }
        },
        pausar(ms) { pausadaAte = Math.max(pausadaAte, Date.now() + ms); },
        pausadaAte: () => (pausadaAte > Date.now() ? pausadaAte : 0),
        _resetar() { pausadaAte = 0; ultimoFim = 0; }
    };
}

module.exports = {
    INTERVALO_MS,
    criarFila,
    emissao: criarFila(),
    download: criarFila()
};
