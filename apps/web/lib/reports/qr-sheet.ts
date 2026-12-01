/**
 * Printable QR labels: 10 per Letter page (2 x 5, 4 x 2 inch, the Avery 5163 / 8163
 * layout), with light cut lines for plain paper. Each label has the QR code, the tag
 * or room name, what and where it is, and the code in text.
 */
import QRCode from 'qrcode';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { LOGO_PATH, LOGO_VIEWBOX } from './logo';

export interface Label { code: string; title: string; kind: string; where: string }

const W = 612, H = 792;
const LW = 288, LH = 144;                    // 4 x 2 in
const LEFT = 11.25, TOP = 36, GAP_X = 13.5;  // Avery 5163 margins
const YELLOW = rgb(1, 0.757, 0.027);

function drawQr(page: PDFPage, text: string, x: number, y: number, size: number) {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const quiet = 2;
  const cell = size / (n + quiet * 2);
  for (let r = 0; r < n; r++) {
    // Join dark cells in a row into one bar: fewer drawing operations.
    let start = -1;
    for (let c = 0; c <= n; c++) {
      const dark = c < n && qr.modules.get(r, c);
      if (dark && start < 0) start = c;
      if (!dark && start >= 0) {
        page.drawRectangle({ x: x + (quiet + start) * cell, y: y + size - (quiet + r + 1) * cell, width: (c - start) * cell + 0.05, height: cell + 0.05, color: rgb(0, 0, 0) });
        start = -1;
      }
    }
  }
}

function fit(font: PDFFont, text: string, size: number, width: number) {
  let t = text;
  while (t.length > 1 && font.widthOfTextAtSize(t, size) > width) t = t.slice(0, -1);
  return t === text ? t : `${t.slice(0, -1)}…`;
}

function wrap(font: PDFFont, text: string, size: number, width: number, maxLines: number) {
  const lines: string[] = [];
  let line = '';
  for (const w of text.split(/\s+/)) {
    const next = line ? `${line} ${w}` : w;
    if (font.widthOfTextAtSize(next, size) <= width) line = next;
    else { if (line) lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) { lines.length = maxLines; lines[maxLines - 1] = fit(font, `${lines[maxLines - 1]}…`, size, width); }
  return lines.map((l) => fit(font, l, size, width));
}

export async function qrSheet(labels: Label[], title: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  doc.setCreator('SafeSight');
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);
  const chars = new Set(font.getCharacterSet());
  const safe = (s: string) => [...s.replace(/→/g, '->')].map((c) => (chars.has(c.codePointAt(0)!) ? c : '?')).join('');

  let page: PDFPage | null = null;
  labels.forEach((l, i) => {
    const slot = i % 10;
    if (slot === 0) page = doc.addPage([W, H]);
    const p = page!;
    const col = slot % 2, row = Math.floor(slot / 2);
    const x = LEFT + col * (LW + GAP_X);
    const y = H - TOP - (row + 1) * LH;
    p.drawRectangle({ x, y, width: LW, height: LH, borderColor: rgb(0.85, 0.85, 0.85), borderWidth: 0.5, borderDashArray: [3, 3] });

    const q = 118;
    drawQr(p, l.code, x + 10, y + (LH - q) / 2, q);

    const tx = x + 10 + q + 8;
    const tw = x + LW - 12 - tx;
    // Small brand mark and the kind of label.
    const scale = 12 / LOGO_VIEWBOX.height;
    p.drawSvgPath(LOGO_PATH, { x: tx - LOGO_VIEWBOX.x * scale, y: y + LH - 14 + LOGO_VIEWBOX.y * scale, scale, color: rgb(0, 0, 0) });
    const kind = safe(l.kind.toUpperCase());
    const kw = bold.widthOfTextAtSize(kind, 7) + 8;
    p.drawRectangle({ x: x + LW - 12 - kw, y: y + LH - 27, width: kw, height: 12, color: YELLOW });
    p.drawText(kind, { x: x + LW - 12 - kw + 4, y: y + LH - 23.5, size: 7, font: bold, color: rgb(0, 0, 0) });

    let size = 22;
    const t = safe(l.title);
    while (size > 11 && bold.widthOfTextAtSize(t, size) > tw) size--;
    p.drawText(fit(bold, t, size, tw), { x: tx, y: y + LH - 58, size, font: bold, color: rgb(0, 0, 0) });
    wrap(font, safe(l.where), 8.5, tw, 3).forEach((line, n) => p.drawText(line, { x: tx, y: y + LH - 74 - n * 10.5, size: 8.5, font, color: rgb(0.3, 0.3, 0.3) }));
    p.drawText(fit(mono, safe(l.code), 8, tw), { x: tx, y: y + 14, size: 8, font: mono, color: rgb(0.35, 0.35, 0.35) });
  });
  if (!labels.length) {
    const p = doc.addPage([W, H]);
    p.drawText('No labels: nothing matched what was chosen.', { x: 72, y: H - 100, size: 12, font });
  }
  return doc.save();
}
