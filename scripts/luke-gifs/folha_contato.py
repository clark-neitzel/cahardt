#!/usr/bin/env python3
"""
Folha de contato das animações JÁ processadas (webp) + teste de fechamento do loop.

Uso: python3 folha_contato.py --pasta frontend/public/luke --saida docs/luke-gifs-v2/folha-contato.png [--quadros 6]

Para cada animação: uma faixa sobre fundo branco e outra sobre o verde-claro #d4e9e2, com N quadros espalhados.
Imprime também o "salto" entre o último e o primeiro quadro (diferença média por pixel, 0-255) comparado com a
diferença típica entre quadros vizinhos: salto >> típico = o loop dá tranco.
"""
import argparse
import os

import numpy as np
from PIL import Image, ImageDraw

ESTADOS = ['tranquilo', 'curioso', 'espreguicando', 'dormindo', 'novidade', 'pensando', 'feliz',
           'acordando', 'brincalhao', 'chamando_atencao']
FUNDOS = [(255, 255, 255), (0xd4, 0xe9, 0xe2)]


def quadros(caminho):
    im = Image.open(caminho)
    out = []
    for i in range(im.n_frames):
        im.seek(i)
        out.append(im.convert('RGBA').copy())
    return out, im.info.get('duration'), im.info.get('loop')


def sobre(q, cor):
    f = Image.new('RGBA', q.size, cor + (255,))
    f.alpha_composite(q)
    return f.convert('RGB')


def dif(a, b):
    return float(np.abs(np.asarray(sobre(a, (255, 255, 255)), np.int16) - np.asarray(sobre(b, (255, 255, 255)), np.int16)).mean())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--pasta', required=True)
    ap.add_argument('--saida', required=True)
    ap.add_argument('--quadros', type=int, default=6)
    a = ap.parse_args()
    linhas = []
    for e in ESTADOS:
        qs, dur, loop = quadros(os.path.join(a.pasta, f'luke_{e}.webp'))
        idx = np.linspace(0, len(qs) - 1, a.quadros).round().astype(int)
        vizinhas = [dif(qs[i], qs[i + 1]) for i in range(len(qs) - 1)]
        salto = dif(qs[-1], qs[0])
        print(f'{e:18s} {len(qs)} quadros, {dur} ms, loop={loop} | salto ultimo->primeiro {salto:.2f} | vizinhos: mediana {np.median(vizinhas):.2f}, max {max(vizinhas):.2f}')
        w, h = qs[0].size
        cx = [q.getchannel('A').point(lambda v: 255 if v > 16 else 0).getbbox() for q in qs]
        caixa = (min(c[0] for c in cx), min(c[1] for c in cx), max(c[2] for c in cx), max(c[3] for c in cx))
        aviso = '  <-- ENCOSTA NA BORDA (cortado)' if (caixa[0] <= 0 or caixa[1] <= 0 or caixa[2] >= w or caixa[3] >= h) else ''
        print(f'{"":18s} tela {w}x{h}, o cachorro ocupa x {caixa[0]}-{caixa[2]}, y {caixa[1]}-{caixa[3]}{aviso}')
        faixa = Image.new('RGB', (w * a.quadros, (h + 2) * 2 + 16), (120, 120, 120))
        ImageDraw.Draw(faixa).text((6, 2), f'{e}  ({len(qs)} quadros x {dur} ms; quadros {", ".join(str(i) for i in idx)})', fill=(255, 255, 255))
        for k, cor in enumerate(FUNDOS):
            for j, i in enumerate(idx):
                faixa.paste(sobre(qs[i], cor), (j * w, 16 + k * (h + 2)))
        linhas.append(faixa)
    folha = Image.new('RGB', (linhas[0].width, sum(l.height for l in linhas)), (120, 120, 120))
    y = 0
    for l in linhas:
        folha.paste(l, (0, y))
        y += l.height
    os.makedirs(os.path.dirname(os.path.abspath(a.saida)), exist_ok=True)
    folha.quantize(256, dither=Image.Dither.NONE).save(a.saida, optimize=True)  # paleta: arquivo bem menor
    print('folha:', a.saida, folha.size)


if __name__ == '__main__':
    main()
