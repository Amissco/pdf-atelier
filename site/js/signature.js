// Détourage d'une signature photographiée ou scannée (même méthode que l'appli de bureau).
// Travaille sur des pixels RGBA : { width, height, data: Uint8ClampedArray }.

export const INKS = { original: null, black: [25, 25, 25], blue: [20, 45, 150] };

function resizeGray(src, sw, sh, dw, dh) {
  // bilinéaire
  const out = new Float32Array(dw * dh);
  const fx = sw / dw;
  const fy = sh / dh;
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(sh - 1, Math.max(0, (y + 0.5) * fy - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const ty = sy - y0;
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(sw - 1, Math.max(0, (x + 0.5) * fx - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const tx = sx - x0;
      const a = src[y0 * sw + x0] * (1 - tx) + src[y0 * sw + x1] * tx;
      const b = src[y1 * sw + x0] * (1 - tx) + src[y1 * sw + x1] * tx;
      out[y * dw + x] = a * (1 - ty) + b * ty;
    }
  }
  return out;
}

function shrinkGray(src, sw, sh, dw, dh) {
  // moyenne par blocs (réduction propre)
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const ya = Math.floor((y * sh) / dh);
    const yb = Math.max(ya + 1, Math.floor(((y + 1) * sh) / dh));
    for (let x = 0; x < dw; x++) {
      const xa = Math.floor((x * sw) / dw);
      const xb = Math.max(xa + 1, Math.floor(((x + 1) * sw) / dw));
      let s = 0;
      for (let j = ya; j < yb; j++) for (let i = xa; i < xb; i++) s += src[j * sw + i];
      out[y * dw + x] = s / ((yb - ya) * (xb - xa));
    }
  }
  return out;
}

function maxFilter(src, w, h, r) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let m = 0;
      for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) m = Math.max(m, src[y * w + k]);
      tmp[y * w + x] = m;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let m = 0;
      for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) m = Math.max(m, tmp[k * w + x]);
      out[y * w + x] = m;
    }
  }
  return out;
}

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      let n = 0;
      for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) { s += src[y * w + k]; n++; }
      tmp[y * w + x] = s / n;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      let n = 0;
      for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) { s += tmp[k * w + x]; n++; }
      out[y * w + x] = s / n;
    }
  }
  return out;
}

function median3(src, w, h) {
  const out = new Uint8ClampedArray(w * h);
  const v = new Array(9);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let n = 0;
      for (let j = -1; j <= 1; j++) {
        const yy = Math.min(h - 1, Math.max(0, y + j));
        for (let i = -1; i <= 1; i++) {
          const xx = Math.min(w - 1, Math.max(0, x + i));
          v[n++] = src[yy * w + xx];
        }
      }
      v.sort((a, b) => a - b);
      out[y * w + x] = v[4];
    }
  }
  return out;
}

export class NoSignatureFound extends Error {}

/**
 * Renvoie la signature seule sur fond transparent, recadrée.
 * sensitivity : 0 = seulement les traits très foncés, 1 = aussi les traits pâles.
 */
export function removeBackground(img, sensitivity = 0.5, ink = "original") {
  const { width: w, height: h, data } = img;
  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  }
  // papier estimé localement : on « efface » les traits (maximum) puis on lisse
  const ratio = Math.min(1, 320 / Math.max(w, h));
  const sw = Math.max(1, Math.round(w * ratio));
  const sh = Math.max(1, Math.round(h * ratio));
  let small = shrinkGray(gray, w, h, sw, sh);
  small = maxFilter(small, sw, sh, 7);
  for (let k = 0; k < 3; k++) small = boxBlur(small, sw, sh, 3); // ≈ flou gaussien de rayon 6
  const paper = resizeGray(small, sw, sh, w, h);

  const s = Math.min(1, Math.max(0, sensitivity));
  const low = 55 - 43 * s;
  const high = low + 35;
  const raw = new Uint8ClampedArray(w * h);
  for (let i = 0; i < w * h; i++) {
    const dark = Math.max(0, paper[i] - gray[i]);
    raw[i] = dark <= low ? 0 : dark >= high ? 255 : ((dark - low) * 255) / (high - low);
  }
  const alpha = median3(raw, w, h);

  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (alpha[y * w + x] > 80) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) {
    throw new NoSignatureFound("Aucune signature n'a été trouvée sur cette image. Essayez une photo plus nette, " +
      "bien éclairée, sur papier blanc, ou augmentez la sensibilité.");
  }
  const pad = 8;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  x1 = Math.min(w - 1, x1 + pad);
  y1 = Math.min(h - 1, y1 + pad);
  const ow = x1 - x0 + 1;
  const oh = y1 - y0 + 1;
  const out = new Uint8ClampedArray(ow * oh * 4);
  const colour = INKS[ink] ?? null;
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      const si = (y + y0) * w + (x + x0);
      const di = (y * ow + x) * 4;
      if (colour) {
        out[di] = colour[0];
        out[di + 1] = colour[1];
        out[di + 2] = colour[2];
      } else {
        // couleur d'origine, un peu assombrie pour rester lisible
        out[di] = data[si * 4] * 0.75;
        out[di + 1] = data[si * 4 + 1] * 0.75;
        out[di + 2] = data[si * 4 + 2] * 0.75;
      }
      out[di + 3] = alpha[si];
    }
  }
  return { width: ow, height: oh, data: out };
}
