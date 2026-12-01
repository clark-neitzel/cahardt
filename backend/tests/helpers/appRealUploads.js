// Sobe o backend/index.js DE VERDADE (CAH_SEM_LISTEN=1, banco falso) num processo à parte e pede arquivos de /uploads.
// Serve para o teste enxergar a ORDEM real de montagem. O express.static de uploads é redirecionado para a pasta
// temporária do teste (RAIZ_UPLOADS_TESTE): os arquivos pedidos nunca vêm de backend/uploads.
// Entrada: PEDIDOS_TESTE = [{ nome, caminho, uid? }]. Saída: uma linha "RESULTADO:{ nome: 'status[ + arquivo]' }".
const path = require('path');
const express = require('express');
const jwt = require('jsonwebtoken');
const { makeMockPrisma, stubModule } = require('./mockPrisma');

const BACK = path.join(__dirname, '../..');
const pedidos = JSON.parse(process.env.PEDIDOS_TESTE);

stubModule(path.join(BACK, 'config/database.js'), makeMockPrisma({
    vendedor: {
        findUnique: async ({ where }) => ({
            ativo: true, agente: false, permissoes: where.id === 'comPonto' ? { Pode_Ver_Ponto: true } : {},
        }),
    },
}));

const estatico = express.static;
express.static = (raiz, opcoes) => estatico(
    path.resolve(raiz) === path.join(BACK, 'uploads') ? process.env.RAIZ_UPLOADS_TESTE : raiz, opcoes,
);

const app = require(path.join(BACK, 'index.js'));
const server = app.listen(0, '127.0.0.1', async () => {
    const resultado = {};
    try {
        for (const p of pedidos) {
            const headers = p.uid ? { authorization: `Bearer ${jwt.sign({ id: p.uid }, process.env.JWT_SECRET, { expiresIn: '5m' })}` } : {};
            const r = await fetch(`http://127.0.0.1:${server.address().port}${p.caminho}`, { headers });
            const corpo = await r.text();
            resultado[p.nome] = `${r.status}${corpo.includes('ARQUIVO:') ? ' + arquivo' : ''}`;
        }
    } catch (e) {
        resultado.erro = e.message;
    }
    process.stdout.write(`\nRESULTADO:${JSON.stringify(resultado)}\n`, () => process.exit(0));
});
