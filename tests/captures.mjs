// Captures d'écran propres de PDF Atelier (Edge sans fenêtre, profil vierge, piloté par CDP).
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const URL_SITE = process.argv[2] || "https://pdf-atelier.netlify.app/";
const OUT = process.argv[3];
mkdirSync(OUT, { recursive: true });
const W = 1440, H = 900;
const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const profile = mkdtempSync(join(tmpdir(), "pa-edge-"));
const port = 9341;
const proc = spawn(edge, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  `--window-size=${W},${H}`, "--hide-scrollbars", "--no-first-run", "--lang=fr-FR", "about:blank"], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let targets;
for (let i = 0; i < 50; i++) {
  try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); if (targets.length) break; } catch {}
  await sleep(200);
}
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let id = 0;
const pending = new Map();
ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
});
function cdp(method, params = {}) {
  return new Promise((resolve, reject) => {
    const n = ++id;
    pending.set(n, (m) => (m.error ? reject(new Error(method + ": " + m.error.message)) : resolve(m.result)));
    ws.send(JSON.stringify({ id: n, method, params }));
  });
}
async function js(expr) {
  const r = await cdp("Runtime.evaluate", { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 800));
  return r.result.value;
}
async function shot(name) {
  await sleep(700);
  const r = await cdp("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(OUT, name), Buffer.from(r.data, "base64"));
  console.log("capture", name);
}
async function mouse(type, x, y, extra = {}) {
  await cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...extra });
}
async function drag(x0, y0, x1, y1) {
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: x0, y: y0, button: "none", buttons: 0 });
  await mouse("mousePressed", x0, y0);
  for (let k = 1; k <= 10; k++) await mouse("mouseMoved", x0 + ((x1 - x0) * k) / 10, y0 + ((y1 - y0) * k) / 10);
  await mouse("mouseReleased", x1, y1);
}

await cdp("Page.enable");
await cdp("Runtime.enable");
await cdp("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await cdp("Page.navigate", { url: URL_SITE });
await sleep(2500);
// thème clair pour les captures
await js(`localStorage.setItem("pdfatelier.settings", JSON.stringify({ theme: "light" })); location.reload();`).catch(() => {});
await sleep(3000);
await js(`for (let i = 0; i < 50 && !window.__atelier; i++) await new Promise(r => setTimeout(r, 200)); return true;`);
await shot("1-accueil.png");

// --- document de démonstration (contenu fictif) ---
await js(`
const { mupdf } = await import("/js/engine.js");
const enc = (s) => [...s].map(c => { const m = {"€":0x80,"—":0x97,"’":0x92}; return (m[c] ?? c.charCodeAt(0)).toString(16).padStart(2, "0"); }).join("");
function pdf(name, pages) {
  const doc = new mupdf.PDFDocument();
  const T = doc.addSimpleFont(new mupdf.Font("Times-Bold"), "Latin");
  const H = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  const HB = doc.addSimpleFont(new mupdf.Font("Helvetica-Bold"), "Latin");
  for (const lines of pages) {
    let ops = "";
    let y = 760;
    for (const [font, size, text, gap] of lines) {
      if (text) ops += "BT /" + font + " " + size + " Tf 72 " + y + " Td <" + enc(text) + "> Tj ET\\n";
      y -= gap ?? size * 1.55;
    }
    ops += "0.75 0.75 0.75 RG 0.8 w 72 " + (y - 10) + " m 300 " + (y - 10) + " l S 330 " + (y - 10) + " m 523 " + (y - 10) + " l S\\n";
    ops += "BT /H 9 Tf 72 " + (y - 24) + " Td <" + enc("Signature du bailleur") + "> Tj ET BT /H 9 Tf 330 " + (y - 24) + " Td <" + enc("Signature du locataire") + "> Tj ET";
    doc.insertPage(-1, doc.addPage([0, 0, 595, 842], 0, doc.addObject({ Font: { T, H, HB } }), ops));
  }
  return new File([doc.saveToBuffer("").asUint8Array().slice()], name, { type: "application/pdf" });
}
const p1 = [
  ["T", 20, "CONTRAT DE LOCATION", 34],
  ["H", 10, "Logement meublé — résidence principale", 30],
  ["HB", 11, "Entre les soussignés"],
  ["H", 10.5, "Le bailleur : SCI Les Tilleuls, 12 rue des Lilas, 69003 Lyon"],
  ["H", 10.5, "Le locataire : M. Martin Durand", 26],
  ["HB", 11, "Article 1 — Objet du contrat"],
  ["H", 10.5, "Le présent contrat a pour objet la location d’un appartement de 42 m², situé au"],
  ["H", 10.5, "3e étage, comprenant une pièce principale, une chambre, une cuisine équipée"],
  ["H", 10.5, "et une salle d’eau.", 26],
  ["HB", 11, "Article 2 — Durée"],
  ["H", 10.5, "Le contrat est conclu pour une durée d’un an à compter du 1er janvier 2027."],
  ["H", 10.5, "Il est renouvelable par tacite reconduction.", 26],
  ["HB", 11, "Article 3 — Loyer et charges"],
  ["H", 10.5, "Le loyer mensuel est fixé à 850 € hors charges, payable le 5 de chaque mois."],
  ["H", 10.5, "Les charges forfaitaires s’élèvent à 60 € par mois.", 26],
  ["HB", 11, "Article 4 — Dépôt de garantie"],
  ["H", 10.5, "Un dépôt de garantie de 1 700 € est versé à la signature du présent contrat.", 120],
];
const p2 = [
  ["T", 16, "Conditions particulières", 30],
  ["H", 10.5, "Le locataire s’engage à souscrire une assurance habitation."],
  ["H", 10.5, "Les animaux de compagnie sont autorisés."],
  ["H", 10.5, "Un état des lieux d’entrée est annexé au présent contrat.", 60],
];
const p3 = [
  ["T", 16, "Annexe — État des lieux d’entrée", 30],
  ["H", 10.5, "Pièce principale : bon état. Peintures refaites en 2026."],
  ["H", 10.5, "Cuisine : plaques, four et réfrigérateur en état de marche."],
  ["H", 10.5, "Salle d’eau : bon état, joints neufs.", 60],
];
await window.__atelier.openFiles([pdf("contrat de location.pdf", [p1, p2]), pdf("annexe.pdf", [p3])]);
return window.__atelier.doc.pageCount;
`);
await sleep(1500);

// signature fictive : photo de papier avec un trait d'encre
await js(`
const c = document.createElement("canvas"); c.width = 1000; c.height = 420; const x = c.getContext("2d");
const g = x.createLinearGradient(0, 0, 1000, 420); g.addColorStop(0, "#f4f1e8"); g.addColorStop(1, "#d8d2c3"); x.fillStyle = g; x.fillRect(0, 0, 1000, 420);
for (let i = 0; i < 4000; i++) { x.fillStyle = "rgba(0,0,0," + Math.random() * 0.04 + ")"; x.fillRect(Math.random() * 1000, Math.random() * 420, 2, 2); }
x.strokeStyle = "#1b2a6e"; x.lineCap = "round"; x.lineJoin = "round";
x.lineWidth = 7; x.beginPath(); x.moveTo(110, 300);
x.bezierCurveTo(150, 80, 230, 70, 210, 210); x.bezierCurveTo(200, 300, 260, 300, 300, 200);
x.bezierCurveTo(330, 130, 360, 260, 400, 230); x.bezierCurveTo(440, 200, 450, 160, 480, 220);
x.bezierCurveTo(510, 280, 560, 150, 600, 200); x.bezierCurveTo(640, 250, 700, 180, 760, 190); x.stroke();
x.lineWidth = 5; x.beginPath(); x.moveTo(140, 330); x.bezierCurveTo(400, 300, 650, 320, 880, 270); x.stroke();
const blob = await new Promise(r => c.toBlob(r, "image/jpeg", 0.92));
window.__sigfile = new File([blob], "photo-signature.jpg", { type: "image/jpeg" });
document.querySelector("#btn-sign").click();
await new Promise(r => setTimeout(r, 300));
const dt = new DataTransfer(); dt.items.add(window.__sigfile);
const input = document.querySelector("#file-sign"); input.files = dt.files; input.dispatchEvent(new Event("change"));
await new Promise(r => setTimeout(r, 1500));
return !document.querySelector("#imp-ok").disabled;
`);
await shot("4-signature.png");
await js(`document.querySelector("#imp-ok").click(); await new Promise(r => setTimeout(r, 800)); return true;`);

// texte, date et signature sur la première page
const pos = await js(`
const A = window.__atelier;
const { textOverlay } = await import("/js/engine.js");
const d = A.doc;
// la signature placée : on la met sous « Signature du locataire »
const words = d.words(0);
const loc = words.findIndex((w, i) => w.text === "locataire" && words[i - 2]?.text === "Signature");
const lineY = words[loc].baseline - 14; // trait de signature
const sig = d.overlaysOn(0).find(o => o.kind === "image");
sig.height = sig.height * 150 / sig.width; sig.width = 150;
sig.x = 345; sig.y = lineY - sig.height - 3;
d.addOverlay(0, textOverlay({ x: 330, y: sig.y - 6 - 12 * 0.93, width: 200, text: "Lu et approuvé", font: "serif", italic: true, size: 12, color: [0.1, 0.16, 0.45] }));
d.addOverlay(0, textOverlay({ x: 72, y: lineY - 10 - 11 * 0.93, width: 240, text: "Fait à Lyon, le 4 décembre 2026", size: 11 }));
document.querySelector("#btn-fit").click();
await new Promise(r => setTimeout(r, 400));
A.setZoom(A.zoom * 1.0001);
await new Promise(r => setTimeout(r, 900));
// faire défiler vers le bas de la page 1 et sélectionner la signature
const v = document.querySelector("#viewer");
const pageEl = document.querySelector(".page");
v.scrollTop = pageEl.offsetTop + pageEl.offsetHeight - v.clientHeight + 30;
await new Promise(r => setTimeout(r, 900));
const el = document.querySelector('.ov[data-id="' + sig.id + '"]');
const r = el.getBoundingClientRect();
return [r.x + r.width / 2, r.y + r.height / 2];
`);
await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: pos[0], y: pos[1], button: "none", buttons: 0 });
await mouse("mousePressed", pos[0], pos[1]);
await mouse("mouseReleased", pos[0], pos[1]);
await shot("2-signer-et-dater.png");

// effacer vraiment : sélection d'une phrase existante
const sel = await js(`
const A = window.__atelier;
document.querySelector('.tool[data-tool="textsel"]').click();
const v = document.querySelector("#viewer");
const pageEl = document.querySelector(".page");
v.scrollTop = pageEl.offsetTop + 260;
await new Promise(r => setTimeout(r, 900));
const words = A.doc.words(0);
const a = words.findIndex((w, i) => w.text === "loyer" && words[i - 1]?.text === "Le");
const b = words.findIndex((w) => w.text === "charges,");
const z = A.zoom; const pr = pageEl.getBoundingClientRect();
const ra = words[a - 1].rect, rb = words[b].rect;
return [pr.x + (ra[0] + 1) * z, pr.y + ((ra[1] + ra[3]) / 2) * z, pr.x + (rb[2] - 1) * z, pr.y + ((rb[1] + rb[3]) / 2) * z];
`);
await drag(sel[0], sel[1], sel[2], sel[3]);
await shot("3-effacer-vraiment-le-texte.png");

ws.close();
proc.kill();
console.log("terminé");
process.exit(0);
