#!/usr/bin/env python3
"""
Processa as animações do Luke (cachorro salsicha) para o app.

Entrada : uma pasta com luke_<estado>.mp4 (vídeo original, fundo bege opaco + sombra no chão).
Saída   : luke_<estado>.webp (animado, fundo TRANSPARENTE, loop infinito) + luke_tranquilo.png (imagem parada)
          + folha de contato (opcional).

O que faz, para cada animação:
  1. Decodifica o vídeo (ffmpeg) em quadros de alta resolução.
  2. Tira o fundo e a sombra: o cachorro tem contorno escuro fechado, então "o que está fora do contorno" é
     preenchido a partir das bordas (flood fill). Isso NÃO fura as manchas caramelo. Buracos fechados que
     tenham cor de fundo (ex.: entre cauda e corpo) também saem.
  3. Define UMA escala por animação (para o cachorro ter o mesmo tamanho em todos os estados), alinha o chão
     na mesma linha e centraliza na mesma tela (canvas).
  4. Reduz com alpha pré-multiplicado (borda limpa, sem halo bege) e grava os quadros.
  5. Codifica WebP animado com transparência.

Uso (precisa de ffmpeg, numpy, scipy, pillow):
    python3 processar.py --origem <pasta-dos-mp4> --saida /tmp/luke-saida [--folha folha.png]
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi

ESTADOS = ['tranquilo', 'curioso', 'espreguicando', 'dormindo', 'novidade', 'pensando', 'feliz',
           'acordando', 'brincalhao', 'chamando_atencao']

# ── enquadramento comum (pixels finais) ──────────────────────────────────────────────────────
CANVAS_W, CANVAS_H = 240, 194
CHAO_Y = CANVAS_H - 19          # linha do chão (sola dos pés); sobra 19 px abaixo (cauda que desce) — a sombra do CSS fica aqui
ESCALA_BASE = 0.27              # multiplicador geral (tamanho do cachorro na tela)
TAMANHO_ALVO = 360.0            # "raiz da área mediana" do cachorro em pixels do vídeo -> mesmo porte em todos
# ajuste fino por animação (poses sentado/enrolado têm menos área; frente tem a cabeça mais larga)
AJUSTE_ESCALA = {'tranquilo': 0.95, 'dormindo': 0.95, 'chamando_atencao': 0.85}

# ── cortes do loop (quadros do vídeo original, 24 fps, 121 quadros): (primeiro, último) inclusive ──
# Os vídeos são "cenas" (começam num ponto e terminam noutro). Para os estados que ficam na tela por muito tempo
# (dormindo, pensando, novidade, chamando_atenção...) o corte escolhe o trecho cujo fim volta ao começo — assim o
# loop não dá tranco. Escolhido por busca (menor diferença entre o último e o primeiro quadro; ver README).
# Animações que o app toca UMA vez por vez (curioso, espreguiçando, acordando) ficam inteiras.
CORTE = {
    'tranquilo': (31, 109),         # sentado + coçando a orelha (tira o pulo de entrada do começo)
    'dormindo': (39, 87),           # enrolado dormindo (tira o pulo de entrada e o espreguiçar do fim)
    'pensando': (55, 117),
    'novidade': (15, 68),           # tira o balãozinho de fala que aparece só nos primeiros quadros
    'feliz': (6, 65),
    'chamando_atencao': (41, 113),
}

FPS_SAIDA = 10                  # 24 fps originais -> 10 fps (escolhe o quadro mais próximo de cada instante)
WEBP_QUALIDADE = 70
WEBP_ALPHA_QUALIDADE = 75

LIMIAR_ESCURO = 125             # contorno/corpo do cachorro (luminância < isto)


def ler_quadros(mp4):
    info = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height',
                           '-of', 'csv=p=0', mp4], capture_output=True, text=True, check=True).stdout.strip().split(',')
    w, h = int(info[0]), int(info[1])
    p = subprocess.Popen(['ffmpeg', '-v', 'error', '-i', mp4, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
                         stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    n = 0
    while True:
        b = p.stdout.read(w * h * 3)
        if len(b) < w * h * 3:
            break
        yield n, np.frombuffer(b, np.uint8).reshape(h, w, 3)
        n += 1
    p.stdout.close()
    p.wait()


def luminancia(a):
    return a[..., 0] * .299 + a[..., 1] * .587 + a[..., 2] * .114


def segmentar(a):
    """Máscara booleana do cachorro (sem fundo, sem sombra). Retorna (mascara, pixels_de_buraco_removidos)."""
    af = a.astype(np.float32)
    escuro = luminancia(af) < LIMIAR_ESCURO
    livre = ~ndi.binary_dilation(escuro, iterations=2)       # dilata o contorno para fechar frestas
    rot, _ = ndi.label(livre)
    borda = np.unique(np.concatenate([rot[0], rot[-1], rot[:, 0], rot[:, -1]]))
    fora = np.isin(rot, borda[borda != 0])
    mask = ~fora
    mask = ndi.binary_erosion(mask, iterations=3)             # desfaz a dilatação (2) + 1px extra contra halo
    # buracos fechados com cor de fundo (ex.: vão entre a cauda e o corpo)
    bg = np.median(af[fora & (luminancia(af) > 190)], axis=0) if (fora & (luminancia(af) > 190)).any() else np.array([235, 205, 170])
    parecido_bg = np.sqrt(((af - bg) ** 2).sum(-1)) < 40
    buraco = mask & parecido_bg
    removidos = 0
    if buraco.any():
        rb, nb = ndi.label(buraco)
        tam = ndi.sum(buraco, rb, index=np.arange(1, nb + 1))
        grandes = np.where(tam > 60)[0] + 1
        if len(grandes):
            sel = np.isin(rb, grandes)
            mask &= ~sel
            removidos = int(sel.sum())
    # remove respingos minúsculos (ruído de compressão)
    rm, nm = ndi.label(mask)
    if nm > 1:
        tam = ndi.sum(mask, rm, index=np.arange(1, nm + 1))
        pequenos = np.where(tam < 1200)[0] + 1
        if len(pequenos):
            mask &= ~np.isin(rm, pequenos)
    return mask, removidos


def medir(mp4):
    """Passo 1: caixa do cachorro em cada quadro (pixels do vídeo)."""
    linhas = []
    for i, a in ler_quadros(mp4):
        m, _ = segmentar(a)
        ys, xs = np.where(m)
        if len(xs) == 0:
            linhas.append((i, 0, 0, 0, 0, 0))
        else:
            linhas.append((i, xs.min(), xs.max(), ys.min(), ys.max(), int(m.sum())))
    return np.array(linhas)


def parametros(medidas, estado):
    r = medidas
    s = TAMANHO_ALVO / np.sqrt(np.median(r[:, 5])) * AJUSTE_ESCALA.get(estado, 1.0) * ESCALA_BASE
    cx_med = float(np.median((r[:, 1] + r[:, 2]) / 2))  # centro horizontal típico do cachorro
    cx_uni = float((r[:, 1].min() + r[:, 2].max()) / 2)  # centro da caixa que contém todos os quadros
    folga = 14 / s                                       # deixa o centro típico variar até 14 px para caber tudo
    cx = cx_med + max(-folga, min(folga, cx_uni - cx_med))
    chao = float(np.percentile(r[:, 4], 80))            # linha do chão no vídeo
    return {'escala': float(s), 'cx': cx, 'chao': chao}


def renderizar_quadro(a, mask, par, fator=1):
    rgba = np.dstack([a, (mask * 255).astype(np.uint8)])
    im = Image.fromarray(rgba).convert('RGBa')   # pré-multiplicado: redução sem halo
    h, w = a.shape[:2]
    s = par['escala'] * fator
    im = im.resize((max(1, round(w * s)), max(1, round(h * s))), Image.LANCZOS).convert('RGBA')
    tela = Image.new('RGBA', (CANVAS_W * fator, CANVAS_H * fator), (0, 0, 0, 0))
    ox = round(CANVAS_W * fator / 2 - par['cx'] * s)
    oy = round(CHAO_Y * fator - par['chao'] * s)
    tela.paste(im, (ox, oy))
    return tela


def processar_estado(origem, trabalho, estado):
    mp4 = os.path.join(origem, f'luke_{estado}.mp4')
    med = medir(mp4)
    par = parametros(med, estado)
    pasta = os.path.join(trabalho, estado)
    os.makedirs(pasta, exist_ok=True)
    buracos = 0
    caixas = []
    for i, a in ler_quadros(mp4):
        m, rem = segmentar(a)
        buracos += rem
        q = renderizar_quadro(a, m, par)
        q.save(os.path.join(pasta, f'{i:03d}.png'))
        caixas.append(q.getbbox())
    a, b = CORTE.get(estado, (0, len(caixas) - 1))   # a conferência de borda vale só para o trecho que vai ao app
    uso = [c for c in caixas[a:b + 1] if c]
    par.update({'quadros': len(med), 'buracos_removidos_px': buracos,
                'caixa_min_x': min(c[0] for c in uso), 'caixa_max_x': max(c[2] for c in uso),
                'caixa_min_y': min(c[1] for c in uso), 'caixa_max_y': max(c[3] for c in uso)})
    json.dump(par, open(os.path.join(pasta, 'meta.json'), 'w'), indent=1)
    if (par['caixa_min_x'] <= 1 or par['caixa_max_x'] >= CANVAS_W - 1 or par['caixa_min_y'] <= 1 or par['caixa_max_y'] >= CANVAS_H - 1):
        print(f'ATENCAO {estado}: o cachorro encosta na borda da tela (cortado) — aumente a tela ou diminua ESCALA_BASE', flush=True)
    return par


def codificar(trabalho, saida, estado):
    pasta = os.path.join(trabalho, estado)
    arqs = sorted(f for f in os.listdir(pasta) if f.endswith('.png'))
    a, b = CORTE.get(estado, (0, len(arqs) - 1))
    idx = sorted({min(b, a + round(k * 24 / FPS_SAIDA)) for k in range(int((b - a) * FPS_SAIDA / 24) + 1)})
    sel = [arqs[i] for i in idx]
    quadros = [Image.open(os.path.join(pasta, f)).convert('RGBA') for f in sel]
    ms = round(1000 / FPS_SAIDA)
    os.makedirs(saida, exist_ok=True)
    destino = os.path.join(saida, f'luke_{estado}.webp')
    quadros[0].save(destino, save_all=True, append_images=quadros[1:], duration=ms, loop=0, lossless=False,
                    quality=WEBP_QUALIDADE, alpha_quality=WEBP_ALPHA_QUALIDADE, method=6, minimize_size=True)
    return destino, len(quadros), ms


def gerar_parado(origem, trabalho, saida, estado='tranquilo', quadro=100, fator=2):
    """Imagem parada (PNG transparente, 2x a tela) a partir de UM quadro do vídeo — avatares pequenos, aba oculta e
    "reduzir movimento". Usa os mesmos parâmetros (escala/âncora) da animação, então bate com ela."""
    par = json.load(open(os.path.join(trabalho, estado, 'meta.json')))
    for i, a in ler_quadros(os.path.join(origem, f'luke_{estado}.mp4')):
        if i == quadro:
            m, _ = segmentar(a)
            q = renderizar_quadro(a, m, par, fator)
            # paleta de 256 cores com alpha: PNG bem menor, sem perda visível em desenho chapado
            q = q.quantize(256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
            destino = os.path.join(saida, f'luke_{estado}.png')
            q.save(destino, optimize=True)
            return destino
    raise SystemExit(f'quadro {quadro} não existe em {estado}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--origem', required=True, help='pasta com luke_<estado>.mp4')
    ap.add_argument('--saida', required=True, help='pasta de saída (webp + png)')
    ap.add_argument('--trabalho', default=None, help='pasta temporária dos quadros (padrão: diretório temporário do sistema)')
    ap.add_argument('--so-codificar', action='store_true', help='reaproveita os quadros já processados')
    ap.add_argument('--estados', nargs='*', default=ESTADOS)
    ap.add_argument('--quadro-parado', type=int, default=100, help='quadro do vídeo "tranquilo" usado na imagem parada')
    args = ap.parse_args()
    trabalho = args.trabalho or os.path.join(tempfile.gettempdir(), 'luke-gifs-quadros')
    for e in args.estados:
        if not args.so_codificar:
            par = processar_estado(args.origem, trabalho, e)
            print(e, json.dumps(par), flush=True)
        dest, n, ms = codificar(trabalho, args.saida, e)
        print(f'{e}: {n} quadros x {ms} ms -> {dest} ({os.path.getsize(dest) / 1024:.0f} KB)', flush=True)
        if e == 'tranquilo':
            png = gerar_parado(args.origem, trabalho, args.saida, 'tranquilo', args.quadro_parado)
            print(f'parado: {png} ({os.path.getsize(png) / 1024:.0f} KB)', flush=True)


if __name__ == '__main__':
    sys.exit(main())
