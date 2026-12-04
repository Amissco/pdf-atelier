// Tests du moteur (node --test tests/)
import { test } from "node:test";
import assert from "node:assert/strict";
import { AtelierDocument, PasswordRequired, mupdf, textOverlay, imageOverlay, outputName, renderOverlay,
         layoutText } from "../site/js/engine.js";

function makeProtected() {
  const doc = mupdf.Document.openDocument(makePdf(1, "Document protégé"), "application/pdf").asPDF();
  return doc.saveToBuffer("encrypt=aes-256,user-password=essai,owner-password=proprio").asUint8Array().slice();
}

function makePng(w = 400, h = 300) {
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], false);
  pix.clear(200);
  return pix.asPNG().slice();
}

function makePdf(pages, label, { width = 595, height = 842 } = {}) {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font("Helvetica"), "Latin");
  for (let i = 0; i < pages; i++) {
    const res = doc.addObject({ Font: { F1: font } });
    const p = doc.addPage([0, 0, width, height], 0, res,
      `BT /F1 14 Tf 72 ${height - 100} Td (${label} ${i + 1} Bonjour le monde) Tj ET BT /F1 14 Tf 72 ${height - 130} Td (Deuxieme ligne de texte) Tj ET`);
    doc.insertPage(-1, p);
  }
  return doc.saveToBuffer("").asUint8Array().slice();
}

function texts(bytes) {
  const d = mupdf.Document.openDocument(bytes, "application/pdf");
  const out = [];
  for (let i = 0; i < d.countPages(); i++) out.push(d.loadPage(i).toStructuredText().asText());
  return out;
}

test("fusion, ordre, suppression, copie", () => {
  const d = new AtelierDocument();
  d.addFile(makePdf(3, "A"), "a.pdf");
  assert.equal(d.dirty, false);
  d.addFile(makePdf(2, "B"), "b.pdf");
  assert.equal(d.pageCount, 5);
  d.checkpoint();
  d.reorder([4, 0, 1, 2, 3]);
  d.deletePages([1]);
  const t = texts(d.build());
  assert.equal(t.length, 4);
  assert.match(t[0], /B 2/);
  assert.match(t[1], /A 2/);
  d.undo();
  assert.equal(d.pageCount, 5);
  assert.match(texts(d.build())[0], /A 1/);
  d.redo();
  assert.equal(d.pageCount, 4);
});

test("mot de passe", () => {
  const d = new AtelierDocument();
  const bytes = makeProtected();
  assert.throws(() => d.addFile(bytes, "protege.pdf"), PasswordRequired);
  assert.throws(() => d.addFile(bytes, "protege.pdf", { password: "faux" }), PasswordRequired);
  d.addFile(bytes, "protege.pdf", { password: "essai" });
  assert.equal(d.pageCount, 1);
  assert.match(texts(d.build())[0], /prot/);
});

test("effacer vraiment le texte", () => {
  const d = new AtelierDocument();
  d.addFile(makePdf(1, "A"), "a.pdf");
  const words = d.words(0);
  const i = words.findIndex((w) => w.text === "Bonjour");
  assert.ok(i >= 0);
  d.eraseText(0, d.selectionLines(0, i, i + 2).map((l) => l.rect));
  const t = texts(d.build())[0];
  assert.doesNotMatch(t, /Bonjour/);
  assert.doesNotMatch(t, /monde/);
  assert.match(t, /Deuxieme/);
});

test("effacer sur une page tournée", () => {
  const d = new AtelierDocument();
  d.addFile(makePdf(1, "A"), "a.pdf");
  d.rotatePages([0], 90);
  const w = d.words(0).find((x) => x.text === "Bonjour");
  d.eraseText(0, [w.rect]);
  const t = texts(d.build())[0];
  assert.doesNotMatch(t, /Bonjour/);
  assert.match(t, /monde/);
});

test("gomme", () => {
  const d = new AtelierDocument();
  d.addFile(makePdf(1, "A"), "a.pdf");
  d.eraseArea(0, [60, 60, 500, 160]);
  const t = texts(d.build())[0];
  assert.doesNotMatch(t, /Bonjour|Deuxieme/);
});

test("texte ajouté avec accents, droit sur page tournée", () => {
  const d = new AtelierDocument();
  d.addFile(makePdf(1, "A", { width: 842, height: 595 }), "paysage.pdf");
  d.addOverlay(0, textOverlay({ x: 100, y: 300, width: 300, text: "Fait à Lyon, été 2026 — 850 €\nœuvre ça", size: 14 }));
  d.rotatePages([0], 90);
  const out = d.build();
  const t = texts(out)[0];
  assert.match(t, /Fait à Lyon, été 2026 — 850 €/);
  assert.match(t, /œuvre ça/);
  // le texte doit rester horizontal à l'affichage
  const page = mupdf.Document.openDocument(out, "application/pdf").loadPage(0);
  const origins = [];
  page.toStructuredText().walk({ onChar(c, o) { if (c === "F" || c === "L") origins.push(o); } });
  assert.ok(origins.length >= 2);
  assert.ok(Math.abs(origins[0][1] - origins[1][1]) < 0.5, "même ligne de base");
});

test("image ajoutée et page image", () => {
  const d = new AtelierDocument();
  d.addFile(makePng(), "scan.png");
  assert.equal(d.pageCount, 1);
  d.addFile(makePdf(1, "A"), "a.pdf");
  const png = makePng(120, 60);
  d.addOverlay(1, imageOverlay({ x: 50, y: 500, width: 150, height: 80, png }));
  const out = mupdf.Document.openDocument(d.build(), "application/pdf").asPDF();
  const res = out.loadPage(1).getObject().getInheritable("Resources").get("XObject");
  assert.ok(!res.isNull());
});

test("page blanche au format de la page d'avant", () => {
  const d = new AtelierDocument();
  d.addFile(makePdf(1, "P"), "p.pdf");
  d.addFile(makePdf(1, "L", { width: 842, height: 595 }), "l.pdf");
  d.insertBlank(2);
  assert.deepEqual(d.pageSize(2).map(Math.round), [842, 595]);
  d.insertBlank(1);
  assert.deepEqual(d.pageSize(1).map(Math.round), [595, 842]);
});

test("extraire des pages", () => {
  const d = new AtelierDocument();
  d.addFile(makePdf(4, "A"), "a.pdf");
  const t = texts(d.build([3, 1]));
  assert.equal(t.length, 2);
  assert.match(t[0], /A 4/);
  assert.match(t[1], /A 2/);
});

test("mise en page du texte et aperçu", () => {
  const ov = textOverlay({ text: "un deux trois quatre cinq six sept huit", width: 80, size: 12, align: "right" });
  const lines = layoutText(ov);
  assert.ok(lines.length > 1);
  for (const l of lines) assert.ok(Math.abs(l.x + l.width - 80) < 0.01);
  const ov2 = { ...ov, color: [1, 0, 0] };
  const img = renderOverlay(ov2, 2);
  assert.ok(img.width > 100);
  let clear = 0;
  let red = 0;
  for (let i = 0; i < img.data.length; i += 4) {
    if (img.data[i + 3] === 0) clear++;
    if (img.data[i + 3] === 255 && img.data[i] > 200 && img.data[i + 1] < 60) red++;
  }
  assert.ok(clear > img.data.length / 4 / 2, "fond transparent");
  assert.ok(red > 20, "texte rouge");
});

test("noms de sortie", () => {
  assert.equal(outputName("contrat.pdf"), "contrat - modifié.pdf");
  assert.equal(outputName("contrat.pdf", " - extrait"), "contrat - extrait.pdf");
});

test("gros document", () => {
  const d = new AtelierDocument();
  const t0 = Date.now();
  d.addFile(makePdf(150, "Gros"), "gros.pdf");
  d.render(149, 1);
  assert.equal(d.pageCount, 150);
  assert.ok(Date.now() - t0 < 5000);
});
