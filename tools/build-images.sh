#!/usr/bin/env bash
# Gera img/*.avif, img/*.webp e os SVGs de img/ a partir dos exports do Figma
# (figma-src/, fora do git). Frame de origem: AMPASA INDEX (4:365).
#
# Foto do hero: no Figma ela começa em x=300 do frame de 1920 e aparece por
# inteiro em telas largas, então o desktop usa a imagem toda. Na tela ela tem
# 2076×699 (a altura do hero); a versão 2x é a resolução original.
# No celular e no tablet ela entra abaixo do texto num recorte próprio, só com
# as três pessoas (IMG-02), sem cortar rosto nem cabeça.
#
# Recorta com ffmpeg, nunca com `sips --cropOffset`: ele ignora o deslocamento
# e recorta pelo centro. AVIF exige largura e altura pares (o sips gera arquivo
# quebrado com ímpares).
#
# Requer: ffmpeg, cwebp, sips (macOS). Uso: tools/build-images.sh
set -euo pipefail

cd "$(dirname "$0")/.."
SRC=figma-src
OUT=img
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$OUT"

# crop <origem> <nome> <x> <y> <largura> <altura>
crop() {
  ffmpeg -loglevel error -y -i "$SRC/$1" -vf "crop=$5:$6:$3:$4" "$TMP/$2.png"
}

# encode <nome-recortado> <saída> <largura> [qualidade-webp] [qualidade-avif]
encode() {
  local png="$TMP/$2.png"
  ffmpeg -loglevel error -y -i "$TMP/$1.png" \
    -vf "scale=$3:-2:flags=lanczos,crop=trunc(iw/2)*2:trunc(ih/2)*2" "$png"
  cwebp -quiet -q "${4:-78}" -m 6 -sharp_yuv "$png" -o "$OUT/$2.webp"
  sips -s format avif -s formatOptions "${5:-55}" "$png" --out "$OUT/$2.avif" >/dev/null
  echo "$2  $(sips -g pixelWidth -g pixelHeight "$png" | awk '/pixel/{printf "%s ", $2}')"
}

#     origem               nome          x    y  larg  alt
crop  hero-photo.png       hero-wide     0    0  4026  1354
# Recorte das pessoas: do médico à enfermeira, altura inteira.
crop  hero-photo.png       hero-people   930  0  1980  1354
crop  card-sus.png         card-sus      0    0  306   142
crop  card-encontro.png    card-encontro 0    0  306   142
crop  card-vacinacao.png   card-vacinacao 0   0  306   142

encode hero-wide      hero-wide-2080    2080
encode hero-wide      hero-wide-4026    4026 72 48
encode hero-people    hero-people-800   800
encode hero-people    hero-people-1400  1400 74 50
# Os cards vêm do Figma com 306px de largura; não existe versão maior.
encode card-sus       card-sus-306       306 85 65
encode card-encontro  card-encontro-306  306 85 65
encode card-vacinacao card-vacinacao-306 306 85 65

# SVGs: copiados como vieram do Figma, sem o atributo style inútil fora dele.
for svg in logo selo onda icon-chevron-down icon-user icon-arrow-white \
           icon-arrow-link icon-arrow-card icone-cruz icone-pessoas icone-balanca; do
  sed -e 's/ style="display: block;"//' -e 's/ overflow="visible"//' "$SRC/$svg.svg" > "$OUT/$svg.svg"
done
ls -la "$OUT"
