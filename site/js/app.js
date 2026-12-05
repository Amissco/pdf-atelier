// PDF Atelier — interface de la version web.
import { AtelierDocument, PasswordRequired, AtelierError, FONTS, LINE_HEIGHT, ASCENT, textOverlay, imageOverlay,
         overlaySize, renderOverlay, outputName, textWidth } from "./engine.js";
import { removeBackground, NoSignatureFound } from "./signature.js";
import { DATE_FORMATS, CITY_FORMATS, formatDate } from "./dates.js";

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const ZOOM_100 = 96 / 72; // pixels par point à 100 %
const DPR = () => window.devicePixelRatio || 1;

// ---------------------------------------------------------------- réglages (navigateur uniquement)
const SETTINGS_KEY = "pdfatelier.settings";
const SIGNS_KEY = "pdfatelier.signatures";
const DEFAULT_STYLE = { font: "sans", size: 12, color: [0, 0, 0], bold: false, italic: false, align: "left" };
const settings = Object.assign({ theme: "auto", textStyle: { ...DEFAULT_STYLE }, dateFormat: 0, dateCity: "" },
  safeJSON(localStorage.getItem(SETTINGS_KEY), {}));
settings.textStyle = { ...DEFAULT_STYLE, ...settings.textStyle };
function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* stockage plein */ }
}
function safeJSON(text, fallback) {
  try { return text ? JSON.parse(text) : fallback; } catch { return fallback; }
}
function loadSignatures() { return safeJSON(localStorage.getItem(SIGNS_KEY), []); }
function storeSignatures(list) { localStorage.setItem(SIGNS_KEY, JSON.stringify(list)); }

// ---------------------------------------------------------------- état
let doc = new AtelierDocument();
let zoom = ZOOM_100;
let tool = "select";
let currentPage = 0;
const selectedPages = new Set();
let lastClickedPage = null;
const selectedOverlays = new Set();
let editing = null; // { ov, el, textarea, isNew }
let textSel = null; // { page, anchor, end }
let focusArea = "viewer"; // où se trouve le clavier : "viewer" ou "thumbs"
let toldNoText = false;

const viewer = $("#viewer");
const pagesEl = $("#pages");
const thumbs = $("#thumbs");

// ---------------------------------------------------------------- utilitaires
function status(text, ms = 6000) {
  const el = $("#status-msg");
  el.textContent = text;
  clearTimeout(status.timer);
  if (ms) status.timer = setTimeout(() => { el.textContent = TOOL_HINTS[tool] || ""; }, ms);
}

function message(text, { title = "PDF Atelier", buttons = [["ok", "OK", true]] } = {}) {
  const dlg = $("#dlg-message");
  $("#msg-title").textContent = title;
  $("#msg-text").textContent = text;
  const box = $("#msg-buttons");
  box.replaceChildren(...[...buttons].reverse().map(([value, label, primary]) => {
    const b = document.createElement("button");
    b.value = value;
    b.textContent = label;
    if (primary) b.className = "primary";
    return b;
  }));
  return showDialog(dlg);
}

function showDialog(dlg) {
  return new Promise((resolve) => {
    dlg.returnValue = "";
    const done = () => {
      dlg.removeEventListener("close", done);
      resolve(dlg.returnValue || "cancel");
    };
    dlg.addEventListener("close", done);
    dlg.showModal();
  });
}

function anyDialogOpen() {
  return $$("dialog").some((d) => d.open);
}

function rgbToHex([r, g, b]) {
  return "#" + [r, g, b].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
}
function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map((v) => Math.round(v * 1000) / 1000);
}

function readFile(file) {
  return file.arrayBuffer().then((b) => new Uint8Array(b));
}

function download(bytes, name) {
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

const TOOL_HINTS = {
  select: "Cliquez sur un élément ajouté pour le déplacer ; double-cliquez sur la page pour écrire.",
  text: "Cliquez sur la page à l'endroit où écrire.",
  textsel: "Glissez sur le texte du PDF (ou double-cliquez un mot), puis « Effacer » ou « Modifier… ».",
  erase: "Tracez un rectangle : tout ce qu'il contient sera effacé.",
};

// ---------------------------------------------------------------- thème
function applyTheme() {
  const dark = settings.theme === "dark" ||
    (settings.theme === "auto" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  $("#btn-theme").textContent = { auto: "Thème : automatique", light: "Thème : clair", dark: "Thème : sombre" }[settings.theme];
}
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);

// ---------------------------------------------------------------- état de l'interface
function updateUI() {
  const has = doc.pageCount > 0;
  $("#welcome").hidden = has;
  $("#sidebar").hidden = !has;
  viewer.hidden = !has;
  for (const id of ["#btn-save", "#btn-close", "#btn-zoom-in", "#btn-zoom-out", "#btn-fit", "#btn-date", "#btn-sign",
                    "#btn-rotate", "#btn-blank", "#btn-image-page"]) $(id).disabled = !has;
  for (const b of $$(".tool")) {
    b.disabled = !has;
    b.classList.toggle("active", b.dataset.tool === tool);
  }
  for (const el of $$("#format-bar select, #format-bar input, #format-bar button")) el.disabled = !has;
  const hasSel = has && selectedPages.size > 0;
  $("#btn-delete-pages").disabled = !hasSel;
  $("#btn-extract").disabled = !hasSel;
  $("#btn-del-item").disabled = !(has && selectedOverlays.size > 0);
  $("#btn-undo").disabled = !(doc.canUndo() || editing);
  $("#btn-redo").disabled = !doc.canRedo();
  $("#zoom-label").textContent = `${Math.round((zoom / ZOOM_100) * 100)} %`;
  $("#page-label").textContent = has ? `Page ${currentPage + 1} / ${doc.pageCount}` : "";
  const name = doc.sources[0] || "";
  document.title = has ? `${name}${doc.dirty ? " •" : ""} — PDF Atelier` : "PDF Atelier — éditeur PDF en ligne, vos fichiers restent chez vous";
  viewer.className = `tool-${tool}`;
  syncFormatBar();
}

// ---------------------------------------------------------------- affichage des pages
const renderQueue = new Set();
let renderScheduled = false;
const pageObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const i = Number(e.target.dataset.index);
    e.target.dataset.visible = e.isIntersecting ? "1" : "";
    if (e.isIntersecting) queueRender(i);
  }
}, { root: viewer, rootMargin: "800px 0px" });

function queueRender(i) {
  renderQueue.add(i);
  if (!renderScheduled) {
    renderScheduled = true;
    setTimeout(processRenderQueue, 0);
  }
}

function processRenderQueue() {
  renderScheduled = false;
  const started = performance.now();
  for (const i of [...renderQueue]) {
    renderQueue.delete(i);
    renderPage(i);
    if (performance.now() - started > 40) break; // laisse respirer l'interface
  }
  if (renderQueue.size) {
    renderScheduled = true;
    setTimeout(processRenderQueue, 0);
  }
}

function renderPage(i) {
  const el = pagesEl.children[i];
  if (!el || i >= doc.pageCount) return;
  const key = `${doc.version}:${doc.pageIds[i]}:${zoom}`;
  if (el.dataset.key === key) return;
  const scale = zoom * DPR();
  const img = doc.render(i, scale);
  const canvas = el.querySelector("canvas.render");
  canvas.width = img.width;
  canvas.height = img.height;
  canvas.getContext("2d").putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  el.dataset.key = key;
}

function rebuild() {
  // reconstruit les pages (après ouverture, suppression, zoom…)
  const scrollRatio = viewer.scrollHeight ? viewer.scrollTop / viewer.scrollHeight : 0;
  pageObserver.disconnect();
  pagesEl.replaceChildren();
  for (let i = 0; i < doc.pageCount; i++) {
    const [w, h] = doc.pageSize(i);
    const page = document.createElement("div");
    page.className = "page";
    page.dataset.index = i;
    page.style.width = `${w * zoom}px`;
    page.style.height = `${h * zoom}px`;
    const canvas = document.createElement("canvas");
    canvas.className = "render";
    const layer = document.createElement("div");
    layer.className = "layer";
    page.append(canvas, layer);
    pagesEl.append(page);
    pageObserver.observe(page);
    drawOverlays(i);
  }
  viewer.scrollTop = scrollRatio * viewer.scrollHeight;
  drawTextSelection();
}

function refreshPages() {
  // après une modification du contenu : on garde les pages, on redessine
  if (pagesEl.children.length !== doc.pageCount) {
    rebuild();
    return;
  }
  for (let i = 0; i < doc.pageCount; i++) {
    const [w, h] = doc.pageSize(i);
    const el = pagesEl.children[i];
    el.style.width = `${w * zoom}px`;
    el.style.height = `${h * zoom}px`;
    if (el.dataset.visible) queueRender(i);
    drawOverlays(i);
  }
  drawTextSelection();
}

function refresh({ thumbsToo = true } = {}) {
  refreshPages();
  if (thumbsToo) rebuildThumbs();
  currentPage = Math.min(currentPage, Math.max(0, doc.pageCount - 1));
  updateUI();
}

function pageEl(i) {
  return pagesEl.children[i];
}

function setZoom(z) {
  z = Math.max(0.15, Math.min(8, z));
  if (Math.abs(z - zoom) < 1e-6) return;
  const center = viewer.scrollTop + viewer.clientHeight / 2;
  const ratio = center / Math.max(1, viewer.scrollHeight);
  finishEditing();
  zoom = z;
  rebuild();
  viewer.scrollTop = ratio * viewer.scrollHeight - viewer.clientHeight / 2;
  updateUI();
}

function fitWidth() {
  if (!doc.pageCount) return;
  let maxW = 0;
  for (let i = 0; i < doc.pageCount; i++) maxW = Math.max(maxW, doc.pageSize(i)[0]);
  const available = viewer.clientWidth - 40;
  if (available > 50) setZoom(Math.min(available / maxW, ZOOM_100));
}

function scrollToPage(i) {
  const el = pageEl(i);
  if (!el) return;
  viewer.scrollTop = el.offsetTop - 9;
  setCurrentPage(i);
}

function setCurrentPage(i) {
  if (i === currentPage) return;
  currentPage = i;
  for (const li of thumbs.children) li.classList.toggle("current", Number(li.dataset.index) === i);
  const li = thumbs.children[i];
  if (li && focusArea !== "thumbs") li.scrollIntoView({ block: "nearest" });
  $("#page-label").textContent = `Page ${i + 1} / ${doc.pageCount}`;
}

viewer.addEventListener("scroll", () => {
  const line = viewer.scrollTop + viewer.clientHeight / 3;
  let found = 0;
  for (let i = 0; i < pagesEl.children.length; i++) {
    const el = pagesEl.children[i];
    if (el.offsetTop <= line) found = i;
    else break;
  }
  setCurrentPage(found);
  placeSelBar();
});

viewer.addEventListener("wheel", (e) => {
  if (e.ctrlKey) {
    e.preventDefault();
    setZoom(zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12));
  }
}, { passive: false });

/** Position d'un évènement souris en points PDF sur une page. */
function localPoint(e, el) {
  const r = el.getBoundingClientRect();
  return [(e.clientX - r.left) / zoom, (e.clientY - r.top) / zoom];
}

function visibleCenter(i) {
  const el = pageEl(i);
  const [w, h] = doc.pageSize(i);
  const top = Math.max(0, viewer.scrollTop - el.offsetTop);
  const bottom = Math.min(h * zoom, viewer.scrollTop + viewer.clientHeight - el.offsetTop);
  const cy = bottom > top ? (top + bottom) / 2 / zoom : h / 2;
  return [w / 2, cy];
}

// ---------------------------------------------------------------- éléments ajoutés (texte, date, signature)
const previewCache = new Map();

function overlayPreview(ov) {
  const key = JSON.stringify([ov.text, ov.font, ov.size, ov.color, ov.bold, ov.italic, ov.align, ov.width, zoom]);
  let canvas = previewCache.get(ov.id);
  if (canvas && canvas.dataset.key === key) return canvas;
  const img = renderOverlay(ov, zoom * DPR());
  canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  canvas.getContext("2d").putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  canvas.dataset.key = key;
  previewCache.set(ov.id, canvas);
  return canvas;
}

const imageURLs = new Map();
function imageURL(ov) {
  if (!imageURLs.has(ov.id)) imageURLs.set(ov.id, URL.createObjectURL(new Blob([ov.png], { type: "image/png" })));
  return imageURLs.get(ov.id);
}

function drawOverlays(i) {
  const layer = pageEl(i)?.querySelector(".layer");
  if (!layer) return;
  const keep = editing && editing.page === i ? editing.el : null;
  for (const child of [...layer.children]) if (child !== keep && child.classList.contains("ov")) child.remove();
  for (const ov of doc.overlaysOn(i)) {
    if (keep && keep.dataset.id === ov.id) continue;
    layer.append(makeOverlayEl(ov, i));
  }
}

function makeOverlayEl(ov, i) {
  const el = document.createElement("div");
  el.className = `ov ${ov.kind}`;
  el.dataset.id = ov.id;
  el.dataset.page = i;
  placeOverlayEl(el, ov);
  if (ov.kind === "text") {
    if (ov.text.trim()) el.append(overlayPreview(ov));
    else el.classList.add("empty");
  } else {
    const img = document.createElement("img");
    img.src = imageURL(ov);
    img.draggable = false;
    img.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
    el.append(img);
  }
  const handle = document.createElement("div");
  handle.className = "handle";
  el.append(handle);
  el.classList.toggle("selected", selectedOverlays.has(ov.id));
  return el;
}

function placeOverlayEl(el, ov) {
  const [w, h] = overlaySize(ov);
  el.style.left = `${ov.x * zoom}px`;
  el.style.top = `${ov.y * zoom}px`;
  el.style.width = `${w * zoom}px`;
  el.style.height = `${h * zoom}px`;
}

function overlayEl(id) {
  return pagesEl.querySelector(`.ov[data-id="${CSS.escape(id)}"]`);
}

function selectOverlay(id, add = false) {
  if (!add) clearOverlaySelection();
  selectedOverlays.add(id);
  overlayEl(id)?.classList.add("selected");
  syncFormatBar();
  $("#btn-del-item").disabled = false;
}

function clearOverlaySelection() {
  for (const id of selectedOverlays) overlayEl(id)?.classList.remove("selected");
  selectedOverlays.clear();
  syncFormatBar();
  $("#btn-del-item").disabled = true;
}

function placeNewOverlay(i, ov) {
  // garde l'élément dans la page
  const [pw, ph] = doc.pageSize(i);
  const [w, h] = overlaySize(ov);
  ov.x = Math.max(0, Math.min(ov.x, pw - w));
  ov.y = Math.max(0, Math.min(ov.y, ph - h));
  doc.addOverlay(i, ov);
  drawOverlays(i);
  selectOverlay(ov.id);
  updateUI();
}

function createTextAt(i, x, y) {
  finishEditing();
  const [pw] = doc.pageSize(i);
  const style = settings.textStyle;
  const width = Math.max(60, Math.min(260, pw - x - 10));
  doc.checkpoint();
  const ov = textOverlay({ ...style, x, y: y - style.size * 0.6, width, text: "" });
  placeNewOverlay(i, ov);
  startEditing(ov, i, true);
}

function startEditing(ov, i, isNew = false) {
  finishEditing();
  if (!isNew) doc.checkpoint();
  clearOverlaySelection();
  const el = overlayEl(ov.id);
  if (!el) return;
  el.classList.add("editing");
  el.querySelector("canvas")?.remove();
  const ta = document.createElement("textarea");
  ta.value = ov.text;
  ta.spellcheck = true;
  styleTextarea(ta, ov);
  el.append(ta);
  editing = { ov, el, textarea: ta, page: i, isNew };
  const grow = () => {
    ov.text = ta.value;
    ta.style.height = "auto";
    const hpx = Math.max(ta.scrollHeight, ov.size * LINE_HEIGHT * zoom);
    ta.style.height = `${hpx}px`;
    el.style.height = `${hpx}px`;
  };
  ta.addEventListener("input", () => { grow(); doc.dirty = true; });
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      finishEditing();
    }
    e.stopPropagation();
  });
  grow();
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
  status("Écrivez votre texte. Cliquez ailleurs ou appuyez sur Échap pour terminer.", 0);
  syncFormatBar();
  updateUI();
}

function styleTextarea(ta, ov) {
  ta.style.fontFamily = FONTS[ov.font]?.css || FONTS.sans.css;
  ta.style.fontSize = `${ov.size * zoom}px`;
  ta.style.lineHeight = String(LINE_HEIGHT);
  ta.style.fontWeight = ov.bold ? "bold" : "normal";
  ta.style.fontStyle = ov.italic ? "italic" : "normal";
  ta.style.textAlign = ov.align;
  ta.style.color = rgbToHex(ov.color);
  ta.style.paddingTop = `${Math.max(0, (ASCENT - 0.8) * ov.size * zoom)}px`;
}

function finishEditing() {
  if (!editing) return;
  const { ov, el, page } = editing;
  editing = null;
  ov.text = el.querySelector("textarea")?.value ?? ov.text;
  if (!ov.text.trim()) {
    doc.removeOverlay(ov.id); // une zone vide disparaît
  }
  previewCache.delete(ov.id);
  el.remove();
  drawOverlays(page);
  if (doc.findOverlay(ov.id)) selectOverlay(ov.id);
  status(TOOL_HINTS[tool] || "", 0);
  updateUI();
}

function deleteSelectedOverlays() {
  if (!selectedOverlays.size) return false;
  doc.checkpoint();
  const pages = new Set();
  for (const id of selectedOverlays) {
    const found = doc.findOverlay(id);
    if (found) pages.add(found.index);
    doc.removeOverlay(id);
  }
  selectedOverlays.clear();
  for (const i of pages) drawOverlays(i);
  updateUI();
  return true;
}

function selectedTextOverlays() {
  if (editing) return [editing.ov];
  return [...selectedOverlays].map((id) => doc.findOverlay(id)?.ov).filter((ov) => ov && ov.kind === "text");
}

// ---------------------------------------------------------------- barre de mise en forme
function fillFontSelect() {
  const sel = $("#fmt-font");
  for (const [key, f] of Object.entries(FONTS)) {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = f.label;
    sel.append(opt);
  }
}

function syncFormatBar() {
  const target = selectedTextOverlays()[0] || settings.textStyle;
  $("#fmt-font").value = target.font;
  $("#fmt-size").value = target.size;
  $("#fmt-color").value = rgbToHex(target.color);
  $("#fmt-bold").classList.toggle("on", !!target.bold);
  $("#fmt-italic").classList.toggle("on", !!target.italic);
  for (const b of $$(".align")) b.classList.toggle("on", b.dataset.align === target.align);
}

function applyFormat(changes) {
  const targets = selectedTextOverlays();
  Object.assign(settings.textStyle, changes);
  saveSettings();
  if (targets.length) {
    if (!editing) doc.checkpoint();
    const pages = new Set();
    for (const ov of targets) {
      Object.assign(ov, changes);
      previewCache.delete(ov.id);
      const found = doc.findOverlay(ov.id);
      if (found) pages.add(found.index);
    }
    doc.dirty = true;
    if (editing) {
      styleTextarea(editing.textarea, editing.ov);
      editing.textarea.dispatchEvent(new Event("input"));
      editing.textarea.focus();
    } else {
      for (const i of pages) drawOverlays(i);
    }
  }
  syncFormatBar();
  updateUI();
}

$("#fmt-font").addEventListener("change", (e) => applyFormat({ font: e.target.value }));
$("#fmt-size").addEventListener("change", (e) => {
  const v = Math.max(4, Math.min(200, Number(e.target.value) || 12));
  applyFormat({ size: v });
});
$("#fmt-color").addEventListener("change", (e) => applyFormat({ color: hexToRgb(e.target.value) }));
$("#fmt-bold").addEventListener("click", () => applyFormat({ bold: !$("#fmt-bold").classList.contains("on") }));
$("#fmt-italic").addEventListener("click", () => applyFormat({ italic: !$("#fmt-italic").classList.contains("on") }));
for (const b of $$(".align")) b.addEventListener("click", () => applyFormat({ align: b.dataset.align }));
// les boutons de mise en forme ne doivent pas faire perdre le texte en cours d'écriture
for (const el of $$("#format-bar button")) el.addEventListener("mousedown", (e) => e.preventDefault());

// ---------------------------------------------------------------- souris sur les pages
let drag = null;

pagesEl.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  focusArea = "viewer";
  const page = e.target.closest(".page");
  if (editing && !editing.el.contains(e.target)) finishEditing();
  if (editing) return; // clic dans la zone en cours d'écriture
  hideSelBar();
  if (!page) {
    if (tool === "select") clearOverlaySelection();
    return;
  }
  const i = Number(page.dataset.index);
  const [x, y] = localPoint(e, page);

  if (tool === "select") {
    const ovEl = e.target.closest(".ov");
    if (!ovEl) {
      clearOverlaySelection();
      return;
    }
    const found = doc.findOverlay(ovEl.dataset.id);
    if (!found) return;
    const ov = found.ov;
    if (!selectedOverlays.has(ov.id)) selectOverlay(ov.id, e.shiftKey || e.ctrlKey);
    e.preventDefault();
    ovEl.setPointerCapture(e.pointerId);
    if (e.target.classList.contains("handle")) {
      drag = { kind: "resize", ov, el: ovEl, page: i, x0: e.clientX, w0: ov.width, h0: ov.height, ratio: ov.kind === "image" ? ov.height / ov.width : 0, saved: false };
    } else {
      const items = [...selectedOverlays].map((id) => doc.findOverlay(id)).filter((f) => f && f.index === i)
        .map((f) => ({ ov: f.ov, x: f.ov.x, y: f.ov.y }));
      drag = { kind: "move", items, page: i, x0: e.clientX, y0: e.clientY, saved: false };
    }
    return;
  }
  e.preventDefault();
  if (tool === "text") {
    createTextAt(i, x, y);
    return;
  }
  if (tool === "textsel") {
    clearTextSelection();
    const w = doc.wordAt(i, x, y);
    if (w !== null) {
      textSel = { page: i, anchor: w, end: w };
      drag = { kind: "textsel", page: i };
      page.setPointerCapture(e.pointerId);
      drawTextSelection();
    } else if (!doc.words(i).length) {
      noTextOnPage(i);
    }
    return;
  }
  if (tool === "erase") {
    const rect = document.createElement("div");
    rect.className = "erase-rect";
    page.querySelector(".layer").append(rect);
    drag = { kind: "erase", page: i, x0: x, y0: y, x1: x, y1: y, el: rect };
    page.setPointerCapture(e.pointerId);
    updateEraseRect();
  }
});

pagesEl.addEventListener("pointermove", (e) => {
  if (!drag) return;
  if (drag.kind === "move") {
    const dx = (e.clientX - drag.x0) / zoom;
    const dy = (e.clientY - drag.y0) / zoom;
    if (!drag.saved && Math.hypot(dx, dy) * zoom < 2) return;
    if (!drag.saved) {
      // on enregistre l'état d'avant pour Ctrl+Z
      for (const it of drag.items) { it.ov.x = it.x; it.ov.y = it.y; }
      doc.checkpoint();
      drag.saved = true;
    }
    const [pw, ph] = doc.pageSize(drag.page);
    for (const it of drag.items) {
      const [w, h] = overlaySize(it.ov);
      it.ov.x = Math.max(0, Math.min(it.x + dx, pw - w));
      it.ov.y = Math.max(0, Math.min(it.y + dy, ph - h));
      const el = overlayEl(it.ov.id);
      if (el) placeOverlayEl(el, it.ov);
    }
    doc.dirty = true;
  } else if (drag.kind === "resize") {
    if (!drag.saved) {
      doc.checkpoint();
      drag.saved = true;
    }
    const { ov } = drag;
    const [pw, ph] = doc.pageSize(drag.page);
    let w = Math.max(ov.kind === "text" ? 20 : 15, drag.w0 + (e.clientX - drag.x0) / zoom);
    w = Math.min(w, pw - ov.x);
    if (ov.kind === "image") {
      let h = w * drag.ratio;
      if (ov.y + h > ph) { h = ph - ov.y; w = h / drag.ratio; }
      ov.width = w;
      ov.height = h;
    } else {
      ov.width = w;
      previewCache.delete(ov.id);
    }
    doc.dirty = true;
    drag.el.replaceWith(makeOverlayEl(ov, drag.page));
    drag.el = overlayEl(ov.id);
    drag.el.setPointerCapture(e.pointerId);
  } else if (drag.kind === "textsel") {
    const page = pageEl(drag.page);
    const [x, y] = localPoint(e, page);
    const w = nearestWord(drag.page, x, y);
    if (w !== null && w !== textSel.end) {
      textSel.end = w;
      drawTextSelection();
    }
  } else if (drag.kind === "erase") {
    const [x, y] = localPoint(e, pageEl(drag.page));
    const [pw, ph] = doc.pageSize(drag.page);
    drag.x1 = Math.max(0, Math.min(pw, x));
    drag.y1 = Math.max(0, Math.min(ph, y));
    updateEraseRect();
  }
});

pagesEl.addEventListener("pointerup", () => endDrag());
pagesEl.addEventListener("pointercancel", () => endDrag(true));

function endDrag(cancel = false) {
  if (!drag) return;
  const d = drag;
  drag = null;
  if (d.kind === "textsel") {
    if (!cancel) placeSelBar();
  } else if (d.kind === "erase") {
    d.el.remove();
    const rect = [Math.min(d.x0, d.x1), Math.min(d.y0, d.y1), Math.max(d.x0, d.x1), Math.max(d.y0, d.y1)];
    if (!cancel && rect[2] - rect[0] > 2 && rect[3] - rect[1] > 2) {
      doc.checkpoint();
      doc.eraseArea(d.page, rect);
      refresh();
      status("Zone effacée. Ctrl+Z pour annuler.");
    }
  } else if (d.kind === "resize" || d.kind === "move") {
    if (d.saved) {
      drawOverlays(d.page);
      updateUI();
    }
  }
}

function updateEraseRect() {
  const d = drag;
  const x = Math.min(d.x0, d.x1);
  const y = Math.min(d.y0, d.y1);
  Object.assign(d.el.style, { left: `${x * zoom}px`, top: `${y * zoom}px`,
    width: `${Math.abs(d.x1 - d.x0) * zoom}px`, height: `${Math.abs(d.y1 - d.y0) * zoom}px` });
}

pagesEl.addEventListener("dblclick", (e) => {
  const page = e.target.closest(".page");
  if (!page) return;
  const i = Number(page.dataset.index);
  const [x, y] = localPoint(e, page);
  if (tool === "select") {
    const ovEl = e.target.closest(".ov");
    if (ovEl) {
      const found = doc.findOverlay(ovEl.dataset.id);
      if (found && found.ov.kind === "text") startEditing(found.ov, i);
      return;
    }
    createTextAt(i, x, y); // double-clic sur la page : on écrit directement
  } else if (tool === "textsel") {
    clearTextSelection();
    const w = doc.wordAt(i, x, y);
    if (w !== null) {
      textSel = { page: i, anchor: w, end: w };
      drawTextSelection();
      placeSelBar();
    }
  }
});

// ---------------------------------------------------------------- texte déjà dans le PDF
function nearestWord(i, x, y) {
  const words = doc.words(i);
  let best = null;
  let bestD = Infinity;
  for (let k = 0; k < words.length; k++) {
    const [x0, y0, x1, y1] = words[k].rect;
    const dx = x < x0 ? x0 - x : x > x1 ? x - x1 : 0;
    const dy = y < y0 ? y0 - y : y > y1 ? y - y1 : 0;
    const d = dx + dy * 3; // privilégie la ligne sous la souris
    if (d < bestD) { bestD = d; best = k; }
  }
  return best;
}

function noTextOnPage(i) {
  const msg = `La page ${i + 1} ne contient pas de texte sélectionnable : c'est une image (scan ou photo). ` +
    "Pour en effacer une partie, utilisez la « Gomme (zone) ».";
  status(msg, 8000);
  if (!toldNoText) {
    toldNoText = true;
    message(msg);
  }
}

function clearTextSelection() {
  textSel = null;
  for (const el of $$(".sel-rect")) el.remove();
  hideSelBar();
}

function drawTextSelection() {
  for (const el of $$(".sel-rect")) el.remove();
  if (!textSel || textSel.page >= doc.pageCount) return;
  const layer = pageEl(textSel.page)?.querySelector(".layer");
  if (!layer) return;
  for (const line of doc.selectionLines(textSel.page, textSel.anchor, textSel.end)) {
    const [x0, y0, x1, y1] = line.rect;
    const r = document.createElement("div");
    r.className = "sel-rect";
    Object.assign(r.style, { left: `${x0 * zoom}px`, top: `${y0 * zoom}px`, width: `${(x1 - x0) * zoom}px`, height: `${(y1 - y0) * zoom}px` });
    layer.append(r);
  }
}

function placeSelBar() {
  const bar = $("#selbar");
  const rects = $$(".sel-rect");
  if (!textSel || !rects.length || drag) {
    bar.hidden = true;
    return;
  }
  const last = rects[rects.length - 1].getBoundingClientRect();
  const vr = viewer.getBoundingClientRect();
  bar.hidden = false;
  const top = Math.min(vr.bottom - bar.offsetHeight - 4, last.bottom + 6);
  bar.style.top = `${Math.max(vr.top + 4, top)}px`;
  bar.style.left = `${Math.max(vr.left + 4, Math.min(vr.right - bar.offsetWidth - 4, last.left))}px`;
}

function hideSelBar() {
  $("#selbar").hidden = true;
}

function eraseSelectedText() {
  if (!textSel) return;
  const lines = doc.selectionLines(textSel.page, textSel.anchor, textSel.end);
  doc.checkpoint();
  doc.eraseText(textSel.page, lines.map((l) => l.rect));
  clearTextSelection();
  refresh();
  status("Texte effacé du fichier. Ctrl+Z pour annuler.");
}

async function editSelectedText() {
  if (!textSel) return;
  const i = textSel.page;
  const lines = doc.selectionLines(i, textSel.anchor, textSel.end);
  const original = lines.map((l) => l.text).join("\n");
  $("#edit-original").textContent = original.length > 160 ? original.slice(0, 160) + "…" : original;
  const input = $("#edit-input");
  input.value = original;
  setTimeout(() => input.select(), 0);
  if ((await showDialog($("#dlg-edit"))) !== "ok") return;
  const text = input.value;
  const first = lines[0].first;
  const style = doc.styleOfWord(first);
  const x = Math.min(...lines.map((l) => l.rect[0]));
  const right = Math.max(...lines.map((l) => l.rect[2]));
  const [pw] = doc.pageSize(i);
  doc.checkpoint();
  doc.eraseText(i, lines.map((l) => l.rect));
  clearTextSelection();
  if (text.trim()) {
    const ov = textOverlay({ ...style, align: "left", x, y: first.baseline - style.size * ASCENT, text,
                             width: Math.max(right - x + style.size * 2, 40) });
    ov.width = Math.min(ov.width, pw - x);
    placeNewOverlay(i, ov);
  }
  refresh();
  status("Texte remplacé. Ctrl+Z pour annuler.");
}

$("#sel-erase").addEventListener("click", eraseSelectedText);
$("#sel-edit").addEventListener("click", editSelectedText);

// ---------------------------------------------------------------- outils
function setTool(t) {
  finishEditing();
  tool = t;
  if (t !== "textsel") clearTextSelection();
  if (t !== "select") clearOverlaySelection();
  status(TOOL_HINTS[t] || "", 0);
  updateUI();
}
for (const b of $$(".tool")) b.addEventListener("click", () => setTool(b.dataset.tool));

// ---------------------------------------------------------------- miniatures
const thumbObserver = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) queueThumb(Number(e.target.dataset.index));
}, { root: thumbs, rootMargin: "400px 0px" });
const thumbQueue = new Set();
let thumbTimer = null;
function queueThumb(i) {
  thumbQueue.add(i);
  if (!thumbTimer) thumbTimer = setTimeout(renderThumbs, 30);
}
function renderThumbs() {
  thumbTimer = null;
  const started = performance.now();
  for (const i of [...thumbQueue]) {
    thumbQueue.delete(i);
    const li = thumbs.children[i];
    if (!li || i >= doc.pageCount) continue;
    const key = `${doc.version}:${doc.pageIds[i]}`;
    if (li.dataset.key === key) continue;
    const [w] = doc.pageSize(i);
    const img = doc.render(i, (120 * DPR()) / w);
    const c = li.querySelector("canvas");
    c.width = img.width;
    c.height = img.height;
    c.getContext("2d").putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
    li.dataset.key = key;
    if (performance.now() - started > 30) break;
  }
  if (thumbQueue.size) thumbTimer = setTimeout(renderThumbs, 0);
}

function rebuildThumbs() {
  thumbObserver.disconnect();
  thumbs.replaceChildren();
  for (const k of [...selectedPages]) if (k >= doc.pageCount) selectedPages.delete(k);
  for (let i = 0; i < doc.pageCount; i++) {
    const li = document.createElement("li");
    li.dataset.index = i;
    const [w, h] = doc.pageSize(i);
    const c = document.createElement("canvas");
    c.style.aspectRatio = `${w} / ${h}`;
    const num = document.createElement("span");
    num.className = "num";
    num.textContent = i + 1;
    li.append(c, num);
    li.classList.toggle("selected", selectedPages.has(i));
    li.classList.toggle("current", i === currentPage);
    thumbs.append(li);
    thumbObserver.observe(li);
  }
}

function setPageSelection(indices) {
  selectedPages.clear();
  for (const i of indices) selectedPages.add(i);
  for (const li of thumbs.children) li.classList.toggle("selected", selectedPages.has(Number(li.dataset.index)));
  updateUI();
}

function clickThumb(li, e) {
  focusArea = "thumbs";
  const i = Number(li.dataset.index);
  if (e.ctrlKey || e.metaKey) {
    const s = new Set(selectedPages);
    if (s.has(i)) s.delete(i); else s.add(i);
    setPageSelection(s);
  } else if (e.shiftKey && lastClickedPage !== null) {
    const [a, b] = [Math.min(lastClickedPage, i), Math.max(lastClickedPage, i)];
    setPageSelection(Array.from({ length: b - a + 1 }, (_, k) => a + k));
  } else {
    setPageSelection([i]);
  }
  lastClickedPage = i;
  scrollToPage(i);
}
thumbs.addEventListener("contextmenu", (e) => e.preventDefault());
thumbs.addEventListener("dragstart", (e) => e.preventDefault()); // on gère le glisser nous-mêmes

function dropIndex(e) {
  const items = [...thumbs.children];
  for (const li of items) {
    const r = li.getBoundingClientRect();
    if (e.clientY < r.top + r.height / 2) return { index: Number(li.dataset.index), li, before: true };
  }
  const last = items[items.length - 1];
  return { index: items.length, li: last, before: false };
}

function clearDropMarks() {
  for (const li of thumbs.children) li.classList.remove("drop-before", "drop-after", "dragging");
}

// Réorganiser en glissant les miniatures (souris, stylet ou doigt)
let pageDrag = null;
thumbs.addEventListener("pointerdown", (e) => {
  focusArea = "thumbs";
  const li = e.target.closest("li");
  if (!li || e.button !== 0) return;
  pageDrag = { li, x: e.clientX, y: e.clientY, started: false, pointer: e.pointerId, event: e };
});

thumbs.addEventListener("pointermove", (e) => {
  if (!pageDrag || e.pointerId !== pageDrag.pointer) return;
  if (!pageDrag.started) {
    if (Math.hypot(e.clientX - pageDrag.x, e.clientY - pageDrag.y) < 6) return;
    pageDrag.started = true;
    thumbs.setPointerCapture(e.pointerId);
    const i = Number(pageDrag.li.dataset.index);
    if (!selectedPages.has(i)) setPageSelection([i]);
    pageDrag.pages = [...selectedPages].sort((a, b) => a - b);
  }
  e.preventDefault();
  clearDropMarks();
  for (const k of pageDrag.pages) thumbs.children[k]?.classList.add("dragging");
  const { li, before } = dropIndex(e);
  li?.classList.add(before ? "drop-before" : "drop-after");
  // défilement automatique près des bords
  const r = thumbs.getBoundingClientRect();
  if (e.clientY < r.top + 30) thumbs.scrollTop -= 12;
  else if (e.clientY > r.bottom - 30) thumbs.scrollTop += 12;
});

thumbs.addEventListener("pointerup", (e) => {
  if (!pageDrag || e.pointerId !== pageDrag.pointer) return;
  const d = pageDrag;
  pageDrag = null;
  if (!d.started) {
    clickThumb(d.li, e);
    return;
  }
  const { index } = dropIndex(e);
  clearDropMarks();
  movePages(d.pages, index);
});

thumbs.addEventListener("pointercancel", () => {
  pageDrag = null;
  clearDropMarks();
});

function movePages(moving, index) {
  const rest = [];
  for (let k = 0; k < doc.pageCount; k++) if (!moving.includes(k)) rest.push(k);
  const insertAt = rest.filter((k) => k < index).length;
  const order = [...rest.slice(0, insertAt), ...moving, ...rest.slice(insertAt)];
  if (order.every((v, k) => v === k)) return;
  finishEditing();
  clearTextSelection();
  doc.checkpoint();
  doc.reorder(order);
  const newSel = moving.map((p) => order.indexOf(p));
  refresh();
  setPageSelection(newSel);
  scrollToPage(newSel[0]);
  status("Pages déplacées. Ctrl+Z pour annuler.");
}

// Fichiers déposés depuis l'explorateur sur la colonne : insérés à cet endroit
thumbs.addEventListener("dragover", (e) => {
  if (!e.dataTransfer.types.includes("Files")) return;
  e.preventDefault();
  e.stopPropagation();
  e.dataTransfer.dropEffect = "copy";
  clearDropMarks();
  const { li, before } = dropIndex(e);
  li?.classList.add(before ? "drop-before" : "drop-after");
  $("#drop-hint").hidden = true;
});

thumbs.addEventListener("dragleave", () => clearDropMarks());

thumbs.addEventListener("drop", async (e) => {
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  e.stopPropagation();
  dragDepth = 0;
  $("#drop-hint").hidden = true;
  const { index } = dropIndex(e);
  clearDropMarks();
  await addFiles([...e.dataTransfer.files], index);
});

// ---------------------------------------------------------------- opérations sur les pages
function targetPages() {
  return selectedPages.size ? [...selectedPages].sort((a, b) => a - b) : (doc.pageCount ? [currentPage] : []);
}

async function deletePages() {
  const rows = [...selectedPages].sort((a, b) => a - b);
  if (!rows.length) return;
  if (rows.length === doc.pageCount) {
    await message("Impossible de supprimer toutes les pages : il doit en rester au moins une.");
    return;
  }
  finishEditing();
  clearTextSelection();
  doc.checkpoint();
  doc.deletePages(rows);
  selectedPages.clear();
  refresh();
  status(`${rows.length} page(s) supprimée(s). Ctrl+Z pour annuler.`);
}

function rotatePages(delta) {
  const rows = targetPages();
  if (!rows.length) return;
  finishEditing();
  clearTextSelection();
  doc.checkpoint();
  doc.rotatePages(rows, delta);
  for (const r of rows) for (const ov of doc.overlaysOn(r)) previewCache.delete(ov.id);
  refresh();
}

function insertPosition() {
  return (selectedPages.size ? Math.max(...selectedPages) : currentPage) + 1;
}

function insertBlank() {
  if (!doc.pageCount) return;
  const at = insertPosition();
  finishEditing();
  doc.checkpoint();
  doc.insertBlank(at);
  refresh();
  setPageSelection([at]);
  scrollToPage(at);
}

async function extractPages() {
  const rows = [...selectedPages].sort((a, b) => a - b);
  if (!rows.length) return;
  finishEditing();
  const bytes = doc.build(rows);
  const name = outputName(doc.sources[0] || "document.pdf", " - extrait");
  download(bytes, name);
  status(`${rows.length} page(s) extraite(s) : « ${name} » (dans vos Téléchargements).`, 8000);
}

// ---------------------------------------------------------------- ouvrir / ajouter / enregistrer
async function askPassword(name, wrong) {
  $("#pw-text").textContent = `« ${name} » est protégé par un mot de passe.`;
  $("#pw-error").hidden = !wrong;
  const input = $("#pw-input");
  input.value = "";
  setTimeout(() => input.focus(), 0);
  const res = await showDialog($("#dlg-password"));
  return res === "ok" ? input.value : null;
}

async function loadInto(target, file, index) {
  const bytes = await readFile(file);
  let password = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return target.addFile(bytes, file.name, { password, index });
    } catch (err) {
      if (err instanceof PasswordRequired) {
        password = await askPassword(file.name, attempt > 0);
        if (password === null) return 0;
        continue;
      }
      throw err;
    }
  }
  await message(`Mot de passe incorrect : « ${file.name} » n'a pas été ouvert.`);
  return 0;
}

async function openFiles(files) {
  files = files.filter(acceptable);
  if (!files.length) return;
  if (!(await confirmDiscard())) return;
  finishEditing();
  const fresh = new AtelierDocument();
  let pages = 0;
  for (const f of files) {
    try {
      pages += await loadInto(fresh, f, null);
    } catch (err) {
      await message(err instanceof AtelierError ? err.message : `Impossible d'ouvrir « ${f.name} ».`);
    }
  }
  if (!fresh.pageCount) return;
  fresh.dirty = files.length > 1;
  fresh.undoStack = [];
  doc = fresh;
  selectedPages.clear();
  selectedOverlays.clear();
  clearTextSelection();
  previewCache.clear();
  currentPage = 0;
  rebuild();
  rebuildThumbs();
  updateUI();
  fitWidth();
  viewer.scrollTop = 0;
  viewer.focus();
  status(files.length > 1 ? `${files.length} fichiers fusionnés (${pages} pages).` : `${doc.pageCount} page(s).`);
}

async function addFiles(files, index = null) {
  files = files.filter(acceptable);
  if (!files.length) return;
  if (!doc.pageCount) {
    await openFiles(files);
    return;
  }
  finishEditing();
  doc.checkpoint();
  let at = index === null ? doc.pageCount : index;
  let added = 0;
  for (const f of files) {
    try {
      const n = await loadInto(doc, f, at);
      at += n;
      added += n;
    } catch (err) {
      await message(err instanceof AtelierError ? err.message : `Impossible d'ajouter « ${f.name} ».`);
    }
  }
  if (!added) {
    doc.undoStack.pop();
    updateUI();
    return;
  }
  doc.dirty = true;
  refresh();
  status(`${added} page(s) ajoutée(s). Ctrl+Z pour annuler.`);
}

function acceptable(f) {
  return /\.(pdf|png|jpe?g|gif|bmp|tiff?)$/i.test(f.name) || /^(application\/pdf|image\/)/.test(f.type);
}

async function confirmDiscard() {
  if (!doc.pageCount || !doc.dirty) return true;
  const res = await message("Le document a des modifications non enregistrées. Voulez-vous d'abord télécharger une copie ?",
    { buttons: [["cancel", "Annuler"], ["discard", "Ne pas enregistrer"], ["save", "Enregistrer", true]] });
  if (res === "save") {
    save();
    return true;
  }
  return res === "discard";
}

function save() {
  if (!doc.pageCount) return;
  finishEditing();
  try {
    const bytes = doc.build();
    const name = outputName(doc.sources[0] || "document.pdf");
    download(bytes, name);
    doc.dirty = false;
    updateUI();
    status(`Copie téléchargée : « ${name} » (dans vos Téléchargements). Le fichier d'origine n'est pas modifié.`, 10000);
  } catch (err) {
    console.error(err);
    message("L'enregistrement a échoué. Réessayez ; si le problème continue, essayez « Extraire » sur une partie des pages.");
  }
}

$("#btn-open").addEventListener("click", () => $("#file-open").click());
$("#btn-open-big").addEventListener("click", () => $("#file-open").click());
$("#btn-add").addEventListener("click", () => (doc.pageCount ? $("#file-add") : $("#file-open")).click());
$("#file-open").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  await openFiles(files);
});
$("#file-add").addEventListener("change", async (e) => {
  const files = [...e.target.files];
  e.target.value = "";
  await addFiles(files);
});
$("#btn-save").addEventListener("click", save);
async function closeDoc() {
  if (!doc.pageCount) return;
  finishEditing();
  if (!(await confirmDiscard())) return;
  doc = new AtelierDocument();
  selectedPages.clear();
  selectedOverlays.clear();
  clearTextSelection();
  previewCache.clear();
  currentPage = 0;
  rebuild();
  rebuildThumbs();
  updateUI();
  status("Document fermé.");
}
$("#btn-close").addEventListener("click", closeDoc);
$("#btn-image-page").addEventListener("click", () => $("#file-image").click());
$("#file-image").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  const at = insertPosition();
  try {
    const bytes = await readFile(file);
    finishEditing();
    doc.checkpoint();
    doc.insertImagePage(bytes, at, file.name);
    refresh();
    setPageSelection([at]);
    scrollToPage(at);
  } catch (err) {
    doc.undoStack.pop();
    message(err instanceof AtelierError ? err.message : "Impossible de lire cette image.");
  }
});
$("#btn-rotate").addEventListener("click", () => rotatePages(90));
$("#btn-delete-pages").addEventListener("click", deletePages);
$("#btn-blank").addEventListener("click", insertBlank);
$("#btn-extract").addEventListener("click", extractPages);

// glisser-déposer depuis l'explorateur de fichiers
let dragDepth = 0;
window.addEventListener("dragenter", (e) => {
  if (!e.dataTransfer.types.includes("Files")) return;
  dragDepth += 1;
  $("#drop-hint").hidden = false;
});
window.addEventListener("dragleave", (e) => {
  if (!e.dataTransfer.types.includes("Files")) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $("#drop-hint").hidden = true;
});
window.addEventListener("dragover", (e) => {
  if (e.dataTransfer.types.includes("Files")) e.preventDefault();
});
window.addEventListener("drop", async (e) => {
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  dragDepth = 0;
  $("#drop-hint").hidden = true;
  const files = [...e.dataTransfer.files];
  if (doc.pageCount) await addFiles(files);
  else await openFiles(files);
});

window.addEventListener("beforeunload", (e) => {
  if (doc.pageCount && doc.dirty) {
    e.preventDefault();
    e.returnValue = "";
  }
});

// ---------------------------------------------------------------- annuler / rétablir
function undo() {
  if (editing) {
    // pendant l'écriture : on annule la zone en cours
    const { ov, isNew } = editing;
    editing.textarea.value = isNew ? "" : editing.textarea.value;
    finishEditing();
    if (isNew) {
      doc.removeOverlay(ov.id);
      doc.undoStack.pop();
      refresh({ thumbsToo: false });
      return;
    }
  }
  if (doc.undo()) afterHistory();
}
function redo() {
  finishEditing();
  if (doc.redo()) afterHistory();
}
function afterHistory() {
  selectedOverlays.clear();
  clearTextSelection();
  previewCache.clear();
  for (const url of imageURLs.values()) URL.revokeObjectURL(url);
  imageURLs.clear();
  refresh();
}
$("#btn-undo").addEventListener("click", undo);
$("#btn-redo").addEventListener("click", redo);

// ---------------------------------------------------------------- zoom, thème, aide
$("#btn-zoom-in").addEventListener("click", () => setZoom(zoom * 1.2));
$("#btn-zoom-out").addEventListener("click", () => setZoom(zoom / 1.2));
$("#btn-fit").addEventListener("click", fitWidth);
$("#btn-theme").addEventListener("click", () => {
  settings.theme = { auto: "light", light: "dark", dark: "auto" }[settings.theme] || "auto";
  saveSettings();
  applyTheme();
});
$("#btn-help").addEventListener("click", () => showDialog($("#dlg-help")));

// ---------------------------------------------------------------- date
function fillDateFormats() {
  const box = $("#date-formats");
  DATE_FORMATS.forEach(([label], k) => {
    const l = document.createElement("label");
    l.innerHTML = `<input type="radio" name="datefmt" value="${k}"> `;
    l.append(label);
    box.append(l);
  });
  box.addEventListener("change", updateDatePreview);
  $("#date-input").addEventListener("input", updateDatePreview);
  $("#date-city").addEventListener("input", updateDatePreview);
}

function chosenDate() {
  const v = $("#date-input").value;
  if (!v) return new Date();
  const [y, m, d] = v.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function chosenFormat() {
  return Number(($$("input[name=datefmt]").find((r) => r.checked) || { value: 0 }).value);
}

function updateDatePreview() {
  const k = chosenFormat();
  $("#date-city-row").hidden = !CITY_FORMATS.has(k);
  $("#date-preview").textContent = formatDate(k, chosenDate(), $("#date-city").value);
}

async function addDate() {
  if (!doc.pageCount) return;
  finishEditing();
  const today = new Date();
  $("#date-input").value = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  for (const r of $$("input[name=datefmt]")) r.checked = Number(r.value) === settings.dateFormat;
  $("#date-city").value = settings.dateCity;
  updateDatePreview();
  if ((await showDialog($("#dlg-date"))) !== "ok") return;
  settings.dateFormat = chosenFormat();
  settings.dateCity = $("#date-city").value.trim();
  saveSettings();
  const text = formatDate(settings.dateFormat, chosenDate(), settings.dateCity);
  const i = currentPage;
  const [cx, cy] = visibleCenter(i);
  const style = settings.textStyle;
  const ov = textOverlay({ ...style, text, align: "left" });
  ov.width = Math.ceil(textWidth(text, ov.font, ov.bold, ov.italic, ov.size)) + 4;
  ov.x = cx - ov.width / 2;
  ov.y = cy - ov.size;
  doc.checkpoint();
  placeNewOverlay(i, ov);
  setTool("select");
  selectOverlay(ov.id);
  status("Date placée : faites-la glisser où vous voulez.");
}
$("#btn-date").addEventListener("click", addDate);

// ---------------------------------------------------------------- signature
let pickChosen = null;

function fillSignList(selectId = null) {
  const list = $("#sign-list");
  const signs = loadSignatures();
  list.replaceChildren();
  if (!signs.length) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "Aucune signature enregistrée pour l'instant : importez une photo ou un scan.";
    list.append(li);
  }
  for (const s of [...signs].reverse()) { // la plus récente d'abord
    const li = document.createElement("li");
    li.dataset.id = s.id;
    const img = document.createElement("img");
    img.src = s.dataUrl;
    img.alt = "Signature";
    li.append(img);
    li.addEventListener("click", () => choosePick(s.id));
    li.addEventListener("dblclick", () => {
      choosePick(s.id);
      if (!$("#pick-ok").hidden) $("#dlg-sign-pick").close("ok");
    });
    list.append(li);
  }
  choosePick(selectId ?? signs[signs.length - 1]?.id ?? null);
}

function choosePick(id) {
  pickChosen = id;
  for (const li of $$("#sign-list li")) li.classList.toggle("chosen", li.dataset.id === id);
  $("#pick-ok").disabled = !id;
  $("#pick-delete").disabled = !id;
}

async function openSignaturePicker({ manage = false } = {}) {
  finishEditing();
  if (!manage && !loadSignatures().length) {
    // première fois : on importe directement
    const id = await importSignature();
    if (id) placeSignature(id);
    return;
  }
  const onlyManage = manage || !doc.pageCount;
  $("#pick-title").textContent = onlyManage ? "Mes signatures" : "Signer";
  $("#pick-hint").textContent = onlyManage ? "Vos signatures enregistrées :" : "Choisissez votre signature (double-clic pour la placer) :";
  $("#pick-ok").hidden = onlyManage;
  $("#pick-cancel").textContent = onlyManage ? "Fermer" : "Annuler";
  fillSignList();
  if ((await showDialog($("#dlg-sign-pick"))) === "ok" && pickChosen && doc.pageCount) placeSignature(pickChosen);
}

$("#pick-import").addEventListener("click", async () => {
  const dlg = $("#dlg-sign-pick");
  dlg.close("cancel");
  const id = await importSignature();
  if (id && doc.pageCount && $("#pick-ok").hidden === false) {
    placeSignature(id);
    return;
  }
  fillSignList(id);
  dlg.showModal();
});

$("#pick-delete").addEventListener("click", async () => {
  if (!pickChosen) return;
  const dlg = $("#dlg-sign-pick");
  dlg.close("cancel");
  const res = await message("Supprimer cette signature enregistrée ? Les documents déjà signés ne sont pas touchés.",
    { title: "Supprimer la signature", buttons: [["no", "Non"], ["yes", "Oui", true]] });
  if (res === "yes") storeSignatures(loadSignatures().filter((s) => s.id !== pickChosen));
  fillSignList();
  dlg.showModal();
});

function placeSignature(id) {
  const s = loadSignatures().find((x) => x.id === id);
  if (!s || !doc.pageCount) return;
  const bytes = dataUrlToBytes(s.dataUrl);
  let width = 160;
  let height = (width * s.height) / s.width;
  if (height > 80) {
    height = 80;
    width = (height * s.width) / s.height;
  }
  const i = currentPage;
  const [cx, cy] = visibleCenter(i);
  const ov = imageOverlay({ x: cx - width / 2, y: cy - height / 2, width, height, png: bytes });
  doc.checkpoint();
  setTool("select");
  placeNewOverlay(i, ov);
  status("Signature placée : faites-la glisser ; le petit carré bleu sert à l'agrandir.", 8000);
}

function dataUrlToBytes(url) {
  const b64 = url.split(",")[1];
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let k = 0; k < bin.length; k++) out[k] = bin.charCodeAt(k);
  return out;
}

let importSource = null;
let importResult = null;

function importSignature() {
  importSource = null;
  importResult = null;
  $("#imp-preview").replaceChildren(Object.assign(document.createElement("span"), { textContent: "Aucune image choisie" }));
  $("#imp-ok").disabled = true;
  $("#imp-error").hidden = true;
  const dlg = $("#dlg-sign-import");
  return showDialog(dlg).then((res) => {
    if (res !== "ok" || !importResult) return null;
    const c = imageDataToCanvas(importResult);
    const s = { id: `s${Date.now().toString(36)}`, dataUrl: c.toDataURL("image/png"), width: c.width, height: c.height };
    try {
      storeSignatures([...loadSignatures(), s]);
    } catch {
      message("Impossible d'enregistrer la signature : l'espace de ce navigateur est plein.");
      return null;
    }
    return s.id;
  });
}

$("#imp-choose").addEventListener("click", () => $("#file-sign").click());
$("#file-sign").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    importSource = await fileToImageData(file, 1600);
    updateImportPreview();
  } catch {
    $("#imp-error").textContent = "Impossible de lire cette image.";
    $("#imp-error").hidden = false;
  }
});
$("#imp-sens").addEventListener("input", () => updateImportPreview());
for (const r of $$("input[name=ink]")) r.addEventListener("change", () => updateImportPreview());

function updateImportPreview() {
  if (!importSource) return;
  const ink = $$("input[name=ink]").find((r) => r.checked).value;
  try {
    importResult = removeBackground(importSource, Number($("#imp-sens").value) / 100, ink);
    $("#imp-preview").replaceChildren(imageDataToCanvas(importResult));
    $("#imp-error").hidden = true;
    $("#imp-ok").disabled = false;
  } catch (err) {
    importResult = null;
    $("#imp-ok").disabled = true;
    $("#imp-preview").replaceChildren();
    $("#imp-error").textContent = err instanceof NoSignatureFound ? err.message : "Cette image n'a pas pu être traitée.";
    $("#imp-error").hidden = false;
  }
}

async function fileToImageData(file, maxSide) {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff"; // une image transparente est posée sur du blanc
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

function imageDataToCanvas(img) {
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  c.getContext("2d").putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  return c;
}

$("#btn-sign").addEventListener("click", () => openSignaturePicker());
$("#btn-del-item").addEventListener("click", () => { finishEditing(); deleteSelectedOverlays(); });

// ---------------------------------------------------------------- clavier
document.addEventListener("keydown", (e) => {
  if (anyDialogOpen()) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (ctrl && key === "o") { e.preventDefault(); $("#file-open").click(); return; }
  if (ctrl && key === "s") { e.preventDefault(); save(); return; }
  if (ctrl && !e.shiftKey && key === "z") { e.preventDefault(); undo(); return; }
  if (ctrl && (key === "y" || (e.shiftKey && key === "z"))) { e.preventDefault(); redo(); return; }
  if (e.key === "F1") { e.preventDefault(); showDialog($("#dlg-help")); return; }
  if (editing) return; // le texte en cours d'écriture garde le clavier
  if (e.target.matches("input, select, textarea")) return;
  if (!doc.pageCount) return;
  if (ctrl && key === "e") { e.preventDefault(); extractPages(); return; }
  if (ctrl && key === "r") { e.preventDefault(); rotatePages(e.shiftKey ? 270 : 90); return; }
  if (ctrl && (e.key === "+" || e.key === "=")) { e.preventDefault(); setZoom(zoom * 1.2); return; }
  if (ctrl && e.key === "-") { e.preventDefault(); setZoom(zoom / 1.2); return; }
  if (ctrl && e.key === "0") { e.preventDefault(); fitWidth(); return; }
  if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault();
    if (focusArea === "thumbs" && selectedPages.size) { deletePages(); return; }
    if (textSel) { eraseSelectedText(); return; }
    deleteSelectedOverlays();
    return;
  }
  if (e.key === "Escape") {
    clearTextSelection();
    clearOverlaySelection();
    return;
  }
  if (e.key === "Home" || e.key === "End") {
    e.preventDefault();
    scrollToPage(e.key === "Home" ? 0 : doc.pageCount - 1);
  }
});

// ---------------------------------------------------------------- démarrage
fillFontSelect();
fillDateFormats();
applyTheme();
updateUI();
status(TOOL_HINTS.select, 0);
window.addEventListener("resize", placeSelBar);

// pour les tests automatiques
window.__atelier = { get doc() { return doc; }, openFiles, addFiles, setTool, setZoom, save, get zoom() { return zoom; } };
