// PDF Atelier (version web) — moteur PDF.
// Tout se passe dans le navigateur grâce à MuPDF (WebAssembly) : aucun fichier n'est envoyé.
import * as mupdf from "../lib/mupdf.js";

export { mupdf };

export class PasswordRequired extends Error {}
export class AtelierError extends Error {}

const A4 = [595.28, 841.89];
const MAX_UNDO = 30;
const MAX_UNDO_BYTES = 300 * 1024 * 1024;

// --- polices ------------------------------------------------------------------------
// Polices standard du PDF : rien à embarquer, les accents passent (WinAnsi).
export const FONTS = {
  sans: { label: "Sans (Arial)", css: "Arial, 'Liberation Sans', Helvetica, sans-serif",
          names: ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"] },
  serif: { label: "Serif (Times)", css: "'Times New Roman', 'Liberation Serif', Times, serif",
           names: ["Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic"] },
  mono: { label: "Machine (Courier)", css: "'Courier New', 'Liberation Mono', Courier, monospace",
          names: ["Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"] },
};

const fontCache = new Map();
export function fontFor(family, bold, italic) {
  const names = (FONTS[family] || FONTS.sans).names;
  const name = names[(bold ? 1 : 0) + (italic ? 2 : 0)];
  if (!fontCache.has(name)) fontCache.set(name, new mupdf.Font(name));
  return fontCache.get(name);
}

// Windows-1252 (= WinAnsiEncoding) pour les caractères hors Latin-1.
const CP1252 = { "€": 0x80, "‚": 0x82, "ƒ": 0x83, "„": 0x84, "…": 0x85, "†": 0x86, "‡": 0x87,
  "ˆ": 0x88, "‰": 0x89, "Š": 0x8a, "‹": 0x8b, "Œ": 0x8c, "Ž": 0x8e, "‘": 0x91, "’": 0x92,
  "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "˜": 0x98, "™": 0x99, "š": 0x9a,
  "›": 0x9b, "œ": 0x9c, "ž": 0x9e, "Ÿ": 0x9f };
const REPLACE = { " ": " ", " ": " ", "\t": "    " };

export function cleanText(text) {
  // remplace ce que les polices standard ne savent pas écrire
  let out = "";
  for (const ch of text) {
    const c = REPLACE[ch] ?? ch;
    const code = c.codePointAt(0);
    if (c === "\n" || CP1252[c] !== undefined || (code >= 0x20 && code <= 0xff && !(code >= 0x7f && code < 0xa0))) out += c;
    else out += "?";
  }
  return out;
}

function hexOf(text) {
  let hex = "";
  for (const ch of text) {
    const code = CP1252[ch] ?? ch.codePointAt(0);
    hex += code.toString(16).padStart(2, "0");
  }
  return hex;
}

const widthCache = new Map();
export function textWidth(text, family, bold, italic, size) {
  const font = fontFor(family, bold, italic);
  let w = 0;
  for (const ch of text) {
    const key = font.getName() + ch;
    let adv = widthCache.get(key);
    if (adv === undefined) {
      adv = font.advanceGlyph(font.encodeCharacter(ch));
      widthCache.set(key, adv);
    }
    w += adv;
  }
  return w * size;
}

export const LINE_HEIGHT = 1.2;
export const ASCENT = 0.93; // position de la ligne de base dans une ligne (en tailles)

/** Découpe le texte en lignes dans la largeur de la zone. Renvoie [{text, x, baseline}] relatifs. */
export function layoutText(ov) {
  const text = cleanText(ov.text);
  const { font, bold, italic, size } = ov;
  const lines = [];
  for (const para of text.split("\n")) {
    const words = para.split(" ");
    let line = "";
    for (const word of words) {
      const candidate = line === "" ? word : line + " " + word;
      if (line !== "" && textWidth(candidate, font, bold, italic, size) > ov.width + 0.01) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    lines.push(line);
  }
  return lines.map((t, i) => {
    const w = textWidth(t, font, bold, italic, size);
    let x = 0;
    if (ov.align === "center") x = (ov.width - w) / 2;
    else if (ov.align === "right") x = ov.width - w;
    return { text: t, x, baseline: i * size * LINE_HEIGHT + size * ASCENT, width: w };
  });
}

export function textHeight(ov) {
  return Math.max(1, layoutText(ov).length) * ov.size * LINE_HEIGHT;
}

let idCounter = 0;
export function newId() {
  idCounter += 1;
  return `${Date.now().toString(36)}-${idCounter}-${Math.random().toString(36).slice(2, 7)}`;
}

export function textOverlay(props) {
  return { kind: "text", id: newId(), x: 0, y: 0, width: 200, text: "", font: "sans", size: 12,
           color: [0, 0, 0], bold: false, italic: false, align: "left", ...props };
}

export function imageOverlay(props) {
  return { kind: "image", id: newId(), x: 0, y: 0, width: 160, height: 60, png: null, ...props };
}

function fmt(n) {
  return Number.isFinite(n) ? (Math.round(n * 1000) / 1000).toString() : "0";
}

function matrixOps(m) {
  return m.map(fmt).join(" ");
}

/**
 * Opérations PDF qui dessinent un élément ajouté.
 * ctm : matrice page PDF -> affichage (page.getTransform()).
 * Renvoie { ops, fonts: {nom: Font}, images: {nom: bytes} }.
 */
function overlayOps(ov, ctm, prefix) {
  const inv = mupdf.Matrix.invert(ctm);
  if (ov.kind === "text") {
    const font = fontFor(ov.font, ov.bold, ov.italic);
    const fname = `${prefix}F`;
    const [r, g, b] = ov.color;
    let ops = `q ${fmt(r)} ${fmt(g)} ${fmt(b)} rg\n`;
    for (const line of layoutText(ov)) {
      if (!line.text) continue;
      const disp = [ov.size, 0, 0, -ov.size, ov.x + line.x, ov.y + line.baseline];
      const m = mupdf.Matrix.concat(disp, inv);
      ops += `BT /${fname} 1 Tf ${matrixOps(m)} Tm <${hexOf(line.text)}> Tj ET\n`;
    }
    ops += "Q\n";
    return { ops, fonts: { [fname]: font }, images: {} };
  }
  const iname = `${prefix}I`;
  const disp = [ov.width, 0, 0, -ov.height, ov.x, ov.y + ov.height];
  const m = mupdf.Matrix.concat(disp, inv);
  return { ops: `q ${matrixOps(m)} cm /${iname} Do Q\n`, fonts: {}, images: { [iname]: ov.png } };
}

function copyBytes(buffer) {
  const view = buffer.asUint8Array();
  const out = view.slice();
  buffer.destroy();
  return out;
}

function isPdf(bytes) {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  return head.includes("%PDF");
}

function imageMagic(bytes) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x47 && bytes[1] === 0x49) return "image/gif";
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return "image/bmp";
  if ((bytes[0] === 0x49 && bytes[1] === 0x49) || (bytes[0] === 0x4d && bytes[1] === 0x4d)) return "image/tiff";
  return null;
}

export function outputName(name, suffix = " - modifié") {
  const base = name.replace(/\.[^.]+$/, "");
  return `${base}${suffix}.pdf`;
}

// --- document -----------------------------------------------------------------------

export class AtelierDocument {
  constructor() {
    this.doc = new mupdf.PDFDocument();
    this.pageIds = [];
    this.overlays = new Map(); // id de page -> [éléments]
    this.sources = [];
    this.version = 0;
    this.dirty = false;
    this.undoStack = [];
    this.redoStack = [];
    this._pageCache = new Map();
    this._wordsCache = new Map();
    this._unique = 0;
  }

  get pageCount() {
    return this.pageIds.length;
  }

  _touch() {
    this.version += 1;
    this._pageCache.clear();
    this._wordsCache.clear();
  }

  _changed() {
    this._touch();
    this.dirty = true;
  }

  page(index) {
    let p = this._pageCache.get(index);
    if (!p) {
      p = this.doc.loadPage(index);
      this._pageCache.set(index, p);
    }
    return p;
  }

  // ----- annuler / rétablir -----
  _snapshot() {
    return {
      bytes: copyBytes(this.doc.saveToBuffer("")),
      pageIds: [...this.pageIds],
      overlays: JSON.stringify([...this.overlays].map(([k, v]) => [k, v.map(serializeOverlay)])),
      sources: [...this.sources],
      dirty: this.dirty,
    };
  }

  checkpoint() {
    this.undoStack.push(this._snapshot());
    this.redoStack = [];
    let total = this.undoStack.reduce((n, s) => n + s.bytes.length, 0);
    while (this.undoStack.length > MAX_UNDO || (total > MAX_UNDO_BYTES && this.undoStack.length > 1)) {
      total -= this.undoStack.shift().bytes.length;
    }
  }

  canUndo() { return this.undoStack.length > 0; }
  canRedo() { return this.redoStack.length > 0; }

  undo() {
    if (!this.undoStack.length) return false;
    this.redoStack.push(this._snapshot());
    this._restore(this.undoStack.pop());
    return true;
  }

  redo() {
    if (!this.redoStack.length) return false;
    this.undoStack.push(this._snapshot());
    this._restore(this.redoStack.pop());
    return true;
  }

  _restore(snap) {
    this.doc = mupdf.Document.openDocument(snap.bytes, "application/pdf").asPDF();
    this.pageIds = [...snap.pageIds];
    this.overlays = new Map(JSON.parse(snap.overlays).map(([k, v]) => [k, v.map(deserializeOverlay)]));
    this.sources = [...snap.sources];
    this._touch();
    this.dirty = true;
  }

  // ----- ouverture / fusion -----
  /** Ajoute un PDF ou une image. index : position (fin par défaut). Renvoie le nombre de pages ajoutées. */
  addFile(bytes, name, { password = null, index = null } = {}) {
    bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const at = index === null ? this.pageCount : Math.max(0, Math.min(index, this.pageCount));
    const wasEmpty = this.pageCount === 0;
    let added;
    if (isPdf(bytes)) {
      let src;
      try {
        src = mupdf.Document.openDocument(bytes, "application/pdf");
      } catch (e) {
        throw new AtelierError(`« ${name} » n'est pas un PDF lisible.`);
      }
      if (src.needsPassword()) {
        if (!password || !src.authenticatePassword(password)) {
          throw new PasswordRequired(name);
        }
      }
      const pdf = src.asPDF();
      const count = src.countPages();
      if (!count) throw new AtelierError(`« ${name} » ne contient aucune page.`);
      const map = this.doc.newGraftMap();
      for (let i = 0; i < count; i++) map.graftPage(at + i, pdf, i);
      for (let i = 0; i < count; i++) this.pageIds.splice(at + i, 0, newId());
      added = count;
    } else if (imageMagic(bytes)) {
      this._insertImagePage(bytes, at, name);
      added = 1;
    } else {
      throw new AtelierError(`« ${name} » n'est ni un PDF ni une image.`);
    }
    this.sources.push(name);
    this._changed();
    if (wasEmpty && this.sources.length === 1) this.dirty = false; // simple ouverture
    return added;
  }

  _insertImagePage(bytes, at, name = "image") {
    let image;
    try {
      image = new mupdf.Image(bytes);
    } catch (e) {
      throw new AtelierError(`Impossible de lire l'image « ${name} ».`);
    }
    const iw = image.getWidth();
    const ih = image.getHeight();
    const [pw, ph] = iw > ih ? [A4[1], A4[0]] : A4;
    const scale = Math.min(pw / iw, ph / ih);
    const w = iw * scale;
    const h = ih * scale;
    const x = (pw - w) / 2;
    const y = (ph - h) / 2;
    const ref = this.doc.addImage(image);
    const res = this.doc.addObject({ XObject: { Im0: ref } });
    const page = this.doc.addPage([0, 0, pw, ph], 0, res, `q ${fmt(w)} 0 0 ${fmt(h)} ${fmt(x)} ${fmt(y)} cm /Im0 Do Q`);
    this.doc.insertPage(at, page);
    this.pageIds.splice(at, 0, newId());
  }

  insertImagePage(bytes, at, name) {
    this._insertImagePage(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), at, name);
    this._changed();
  }

  insertBlank(at) {
    at = Math.max(0, Math.min(at, this.pageCount));
    let size = A4;
    if (this.pageCount) {
      // même format que la page juste avant (ou la première si on insère en tête)
      const ref = this.page(Math.max(0, at - 1));
      const b = ref.getBounds();
      size = [b[2] - b[0], b[3] - b[1]];
    }
    const page = this.doc.addPage([0, 0, size[0], size[1]], 0, this.doc.addObject({}), "");
    this.doc.insertPage(at, page);
    this.pageIds.splice(at, 0, newId());
    this._changed();
  }

  // ----- pages -----
  pageSize(index) {
    const b = this.page(index).getBounds();
    return [b[2] - b[0], b[3] - b[1]];
  }

  /** Image RGBA d'une page (scale = pixels par point). */
  render(index, scale) {
    const pix = this.page(index).toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
    const out = pixmapToRGBA(pix);
    pix.destroy();
    return out;
  }

  deletePages(indices) {
    const list = [...new Set(indices)].filter((i) => i >= 0 && i < this.pageCount).sort((a, b) => b - a);
    for (const i of list) {
      this.doc.deletePage(i);
      const [pid] = this.pageIds.splice(i, 1);
      this.overlays.delete(pid);
    }
    if (list.length) this._changed();
  }

  /** order : nouvel ordre, en anciens numéros. */
  reorder(order) {
    if (order.length !== this.pageCount || [...order].sort((a, b) => a - b).some((v, i) => v !== i)) return;
    if (order.every((v, i) => v === i)) return;
    this.doc.rearrangePages(order);
    this.pageIds = order.map((i) => this.pageIds[i]);
    this._changed();
  }

  rotatePages(indices, delta) {
    for (const i of indices) {
      const [w, h] = this.pageSize(i);
      const obj = this.page(i).getObject();
      const current = obj.getInheritable("Rotate");
      const cur = current.isNull() ? 0 : current.asNumber();
      obj.put("Rotate", (((cur + delta) % 360) + 360) % 360);
      // les éléments ajoutés restent droits ; leur centre suit la rotation
      for (const ov of this.overlaysOn(i)) {
        const [ow, oh] = overlaySize(ov);
        const cx = ov.x + ow / 2;
        const cy = ov.y + oh / 2;
        const [nx, ny] = ((delta % 360) + 360) % 360 === 90 ? [h - cy, cx] : [cy, w - cx];
        ov.x = nx - ow / 2;
        ov.y = ny - oh / 2;
      }
      this._pageCache.delete(i);
    }
    this._changed();
  }

  // ----- éléments ajoutés -----
  overlaysOn(index) {
    const pid = this.pageIds[index];
    if (!this.overlays.has(pid)) this.overlays.set(pid, []);
    return this.overlays.get(pid);
  }

  addOverlay(index, ov) {
    this.overlaysOn(index).push(ov);
    this.dirty = true;
    return ov;
  }

  findOverlay(id) {
    for (const [pid, list] of this.overlays) {
      const ov = list.find((o) => o.id === id);
      if (ov) return { ov, index: this.pageIds.indexOf(pid) };
    }
    return null;
  }

  removeOverlay(id) {
    for (const list of this.overlays.values()) {
      const i = list.findIndex((o) => o.id === id);
      if (i >= 0) {
        list.splice(i, 1);
        this.dirty = true;
        return true;
      }
    }
    return false;
  }

  // ----- texte déjà dans le PDF -----
  words(index) {
    const key = `${this.version}:${this.pageIds[index]}`;
    if (this._wordsCache.has(key)) return this._wordsCache.get(key);
    const words = [];
    let line = -1;
    let current = null;
    const flush = () => {
      if (current) words.push(current);
      current = null;
    };
    const stext = this.page(index).toStructuredText("preserve-whitespace");
    stext.walk({
      beginLine() {
        flush();
        line += 1;
      },
      onChar(c, origin, font, size, quad, color) {
        if (/\s/.test(c)) {
          flush();
          return;
        }
        const xs = [quad[0], quad[2], quad[4], quad[6]];
        const ys = [quad[1], quad[3], quad[5], quad[7]];
        const r = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
        if (!current) {
          current = { text: "", rect: r, line, size, font: font.getName(), color, baseline: origin[1],
                      bold: font.isBold(), italic: font.isItalic(), serif: font.isSerif(), mono: font.isMono() };
        } else {
          current.rect = [Math.min(current.rect[0], r[0]), Math.min(current.rect[1], r[1]),
                          Math.max(current.rect[2], r[2]), Math.max(current.rect[3], r[3])];
        }
        current.text += c;
      },
      endLine() {
        flush();
      },
    });
    flush();
    stext.destroy();
    this._wordsCache.set(key, words);
    return words;
  }

  wordAt(index, x, y) {
    const words = this.words(index);
    for (let i = 0; i < words.length; i++) {
      const [x0, y0, x1, y1] = words[i].rect;
      if (x >= x0 - 1 && x <= x1 + 1 && y >= y0 - 1 && y <= y1 + 1) return i;
    }
    return null;
  }

  /** Lignes de la sélection (du mot a au mot b) : [{rect, text}] */
  selectionLines(index, a, b) {
    const words = this.words(index);
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    const lines = [];
    for (let i = lo; i <= hi; i++) {
      const w = words[i];
      const last = lines[lines.length - 1];
      if (last && last.line === w.line) {
        last.rect = [Math.min(last.rect[0], w.rect[0]), Math.min(last.rect[1], w.rect[1]),
                     Math.max(last.rect[2], w.rect[2]), Math.max(last.rect[3], w.rect[3])];
        last.text += " " + w.text;
      } else {
        lines.push({ line: w.line, rect: [...w.rect], text: w.text, first: w });
      }
    }
    return lines;
  }

  /** Style approximatif du texte d'origine (pour le remplacer à l'identique). */
  styleOfWord(word) {
    const name = (word.font || "").toLowerCase();
    let family = "sans";
    if (word.mono || name.includes("courier") || name.includes("mono")) family = "mono";
    else if (word.serif || name.includes("times") || name.includes("serif") || name.includes("georgia")) family = "serif";
    const c = word.color || [0, 0, 0];
    const color = c.length === 3 ? c : c.length === 1 ? [c[0], c[0], c[0]] : [0, 0, 0];
    return { font: family, size: Math.round(word.size * 10) / 10, color,
             bold: word.bold || /bold|black|heavy/.test(name), italic: word.italic || /italic|oblique/.test(name) };
  }

  /** Efface vraiment le texte dans ces rectangles (le texte est retiré du fichier). */
  eraseText(index, rects) {
    const page = this.page(index);
    for (const [x0, y0, x1, y1] of rects) {
      const shrink = (y1 - y0) * 0.2; // évite de mordre sur les lignes voisines
      const annot = page.createAnnotation("Redact");
      annot.setRect([x0, y0 + shrink, x1, y1 - shrink]);
    }
    page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_NONE, mupdf.PDFPage.REDACT_LINE_ART_NONE,
                         mupdf.PDFPage.REDACT_TEXT_REMOVE);
    this._changed();
  }

  /** Gomme : efface tout (texte, images, traits) dans le rectangle et le blanchit. */
  eraseArea(index, rect) {
    const page = this.page(index);
    const annot = page.createAnnotation("Redact");
    annot.setRect(rect);
    page.applyRedactions(false, mupdf.PDFPage.REDACT_IMAGE_PIXELS, mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED,
                         mupdf.PDFPage.REDACT_TEXT_REMOVE);
    this._pageCache.delete(index);
    const p = this.page(index);
    const inv = mupdf.Matrix.invert(p.getTransform());
    const pts = [[rect[0], rect[1]], [rect[2], rect[1]], [rect[2], rect[3]], [rect[0], rect[3]]]
      .map(([x, y]) => [x * inv[0] + y * inv[2] + inv[4], x * inv[1] + y * inv[3] + inv[5]]);
    const ops = `q 1 1 1 rg ${pts.map(([x, y], i) => `${fmt(x)} ${fmt(y)} ${i ? "l" : "m"}`).join(" ")} h f Q\n`;
    appendContent(this.doc, p, ops, {}, {});
    this._changed();
  }

  // ----- enregistrement -----
  /** Copie finale (Uint8Array) avec les éléments ajoutés. indices : pages à garder (toutes par défaut). */
  build(indices = null) {
    const bytes = copyBytes(this.doc.saveToBuffer(""));
    const out = mupdf.Document.openDocument(bytes, "application/pdf").asPDF();
    for (let i = 0; i < this.pageCount; i++) {
      const list = this.overlays.get(this.pageIds[i]) || [];
      if (!list.length) continue;
      const page = out.loadPage(i);
      bakeOverlays(out, page, list, `PA${i}x`);
    }
    if (indices) out.rearrangePages(indices);
    return copyBytes(out.saveToBuffer("garbage=compact,compress"));
  }
}

export function overlaySize(ov) {
  return ov.kind === "text" ? [ov.width, textHeight(ov)] : [ov.width, ov.height];
}

function serializeOverlay(ov) {
  if (ov.kind === "image") return { ...ov, png: Array.from(ov.png) };
  return { ...ov };
}

function deserializeOverlay(ov) {
  if (ov.kind === "image") return { ...ov, png: new Uint8Array(ov.png) };
  return { ...ov };
}

function pixmapToRGBA(pix) {
  const w = pix.getWidth();
  const h = pix.getHeight();
  const n = pix.getNumberOfComponents(); // alpha compris
  const alpha = pix.getAlpha() ? 1 : 0;
  const colors = n - alpha;
  const stride = pix.getStride();
  const src = pix.getPixels();
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    let si = y * stride;
    let di = y * w * 4;
    for (let x = 0; x < w; x++) {
      const a = alpha ? src[si + colors] : 255;
      // MuPDF donne des couleurs prémultipliées par la transparence
      const k = alpha && a > 0 ? 255 / a : 1;
      if (colors >= 3) {
        out[di] = src[si] * k;
        out[di + 1] = src[si + 1] * k;
        out[di + 2] = src[si + 2] * k;
      } else {
        out[di] = out[di + 1] = out[di + 2] = src[si] * k;
      }
      out[di + 3] = a;
      si += n;
      di += 4;
    }
  }
  return { width: w, height: h, data: out };
}

/** Ajoute des opérations de dessin à la fin d'une page, sans toucher à son contenu d'origine. */
function appendContent(doc, page, ops, fonts, images) {
  const pobj = page.getObject();
  let res = pobj.get("Resources");
  if (res.isNull()) {
    const inherited = pobj.getInheritable("Resources");
    res = doc.newDictionary();
    if (!inherited.isNull()) inherited.forEach((v, k) => res.put(k, v));
    pobj.put("Resources", res);
  }
  const ensure = (kind) => {
    let d = res.get(kind);
    if (d.isNull()) {
      d = doc.newDictionary();
      res.put(kind, d);
    }
    return d;
  };
  if (Object.keys(fonts).length) {
    const d = ensure("Font");
    for (const [name, font] of Object.entries(fonts)) d.put(name, doc.addSimpleFont(font, "Latin"));
  }
  if (Object.keys(images).length) {
    const d = ensure("XObject");
    for (const [name, bytes] of Object.entries(images)) d.put(name, doc.addImage(new mupdf.Image(bytes)));
  }
  const contents = pobj.get("Contents");
  const arr = doc.newArray();
  arr.push(doc.addStream("q\n", {}));
  if (!contents.isNull()) {
    const resolved = contents.resolve();
    if (resolved.isArray()) resolved.forEach((v) => arr.push(v));
    else arr.push(contents);
  }
  arr.push(doc.addStream("\nQ\n", {}));
  arr.push(doc.addStream(ops, {}));
  pobj.put("Contents", arr);
}

function bakeOverlays(doc, page, list, prefix) {
  const ctm = page.getTransform();
  let ops = "";
  const fonts = {};
  const images = {};
  list.forEach((ov, k) => {
    if (ov.kind === "text" && !ov.text.trim()) return;
    const part = overlayOps(ov, ctm, `${prefix}${k}`);
    ops += part.ops;
    Object.assign(fonts, part.fonts);
    Object.assign(images, part.images);
  });
  if (ops) appendContent(doc, page, ops, fonts, images);
}

/** Aperçu exact d'un élément ajouté (rendu par MuPDF, fond transparent). */
export function renderOverlay(ov, scale) {
  const [w, h] = overlaySize(ov);
  const doc = new mupdf.PDFDocument();
  const pageObj = doc.addPage([0, 0, Math.max(w, 1), Math.max(h, 1)], 0, doc.addObject({}), "");
  doc.insertPage(0, pageObj);
  const page = doc.loadPage(0);
  bakeOverlays(doc, page, [{ ...ov, x: 0, y: 0 }], "P");
  const fresh = doc.loadPage(0);
  const pix = fresh.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, true, false);
  const out = pixmapToRGBA(pix);
  pix.destroy();
  doc.destroy();
  return out;
}
