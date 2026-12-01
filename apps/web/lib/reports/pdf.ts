/**
 * A small page-layout helper on top of pdf-lib for SafeSight reports: brand header,
 * headings, label/value grids, tables that wrap and break across pages, photo grids,
 * and a footer with page numbers. Letter size, Helvetica (no font files to ship).
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';
import { LOGO_PATH, LOGO_VIEWBOX } from './logo';

const W = 612;
const H = 792;
const M = 48;
const INK = rgb(0.07, 0.07, 0.07);
const MUTED = rgb(0.42, 0.42, 0.42);
const LINE = rgb(0.86, 0.86, 0.86);
const YELLOW = rgb(1, 0.757, 0.027); // Safety Yellow #FFC107
const BAD = rgb(0.72, 0.11, 0.11);
const HEADER_H = 54;

export type Tone = 'normal' | 'good' | 'bad' | 'muted';
export interface Cell { text: string; bold?: boolean; tone?: Tone }
export interface Photo { bytes: Uint8Array | null; caption: string }

export class Report {
  private doc!: PDFDocument;
  private font!: PDFFont;
  private bold!: PDFFont;
  private page!: PDFPage;
  private y = 0;
  private chars!: Set<number>;

  private constructor(private kind: string, private footer: string) {}

  static async create(kind: string, footer: string): Promise<Report> {
    const r = new Report(kind, footer);
    r.doc = await PDFDocument.create();
    r.doc.setProducer('SafeSight');
    r.doc.setCreator('SafeSight');
    r.font = await r.doc.embedFont(StandardFonts.Helvetica);
    r.bold = await r.doc.embedFont(StandardFonts.HelveticaBold);
    r.chars = new Set(r.font.getCharacterSet());
    r.newPage();
    return r;
  }

  setTitle(title: string) { this.doc.setTitle(this.safe(title)); }

  /** Text the standard font can draw: arrows and other symbols are spelled out. */
  safe(s: string | null | undefined): string {
    const t = String(s ?? '')
      .replace(/→/g, '->').replace(/←/g, '<-').replace(/≤/g, '<=').replace(/≥/g, '>=').replace(/×/g, 'x')
      .replace(/[\r\t]/g, ' ');
    let out = '';
    for (const ch of t) out += ch === '\n' || this.chars.has(ch.codePointAt(0)!) ? ch : '?';
    return out;
  }

  private newPage() {
    this.page = this.doc.addPage([W, H]);
    // Brand header: black bar, logo, report kind, yellow rule.
    this.page.drawRectangle({ x: 0, y: H - HEADER_H, width: W, height: HEADER_H, color: rgb(0, 0, 0) });
    this.page.drawRectangle({ x: 0, y: H - HEADER_H - 3, width: W, height: 3, color: YELLOW });
    const scale = 26 / LOGO_VIEWBOX.height;
    this.page.drawSvgPath(LOGO_PATH, { x: M - LOGO_VIEWBOX.x * scale, y: H - 14 + LOGO_VIEWBOX.y * scale, scale, color: rgb(1, 1, 1) });
    const k = this.safe(this.kind);
    this.page.drawText(k, { x: W - M - this.font.widthOfTextAtSize(k, 10), y: H - 31, size: 10, font: this.font, color: rgb(1, 1, 1) });
    this.y = H - HEADER_H - 3 - 28;
  }

  private ensure(h: number) { if (this.y - h < M + 24) this.newPage(); }

  /** Splits text into lines that fit `width`. */
  wrap(text: string, size: number, width: number, font = this.font): string[] {
    const lines: string[] = [];
    for (const para of this.safe(text).split('\n')) {
      let line = '';
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${word}` : word;
        if (font.widthOfTextAtSize(next, size) <= width) { line = next; continue; }
        if (line) lines.push(line);
        // A single word wider than the column is cut.
        let w = word;
        while (font.widthOfTextAtSize(w, size) > width && w.length > 1) {
          let n = w.length - 1;
          while (n > 1 && font.widthOfTextAtSize(w.slice(0, n), size) > width) n--;
          lines.push(w.slice(0, n));
          w = w.slice(n);
        }
        line = w;
      }
      lines.push(line);
    }
    return lines;
  }

  title(text: string, sub?: string) {
    const lines = this.wrap(text, 18, W - 2 * M, this.bold);
    this.ensure(lines.length * 22 + 20);
    for (const l of lines) { this.page.drawText(l, { x: M, y: this.y, size: 18, font: this.bold, color: INK }); this.y -= 22; }
    if (sub) {
      for (const l of this.wrap(sub, 10, W - 2 * M)) { this.page.drawText(l, { x: M, y: this.y, size: 10, font: this.font, color: MUTED }); this.y -= 13; }
    }
    this.y -= 10;
  }

  /** A section heading; `keep` is the room the first content needs, so a heading never ends a page. */
  section(text: string, keep = 40) {
    this.ensure(30 + keep);
    this.y -= 8;
    this.page.drawText(this.safe(text).toUpperCase(), { x: M, y: this.y, size: 9, font: this.bold, color: MUTED });
    this.y -= 6;
    this.page.drawLine({ start: { x: M, y: this.y }, end: { x: W - M, y: this.y }, thickness: 0.6, color: LINE });
    this.y -= 14;
  }

  paragraph(text: string, opts: { size?: number; tone?: Tone } = {}) {
    const size = opts.size ?? 10;
    for (const l of this.wrap(text, size, W - 2 * M)) {
      this.ensure(size + 4);
      this.page.drawText(l, { x: M, y: this.y, size, font: this.font, color: this.color(opts.tone) });
      this.y -= size + 4;
    }
    this.y -= 4;
  }

  /** Label/value pairs in two columns. */
  facts(pairs: Array<[string, string | null | undefined]>) {
    const shown = pairs.filter(([, v]) => v !== null && v !== undefined && v !== '');
    const colW = (W - 2 * M - 16) / 2;
    for (let i = 0; i < shown.length; i += 2) {
      const cells = shown.slice(i, i + 2).map(([k, v]) => ({ k, lines: this.wrap(String(v), 10, colW) }));
      const h = 12 + Math.max(...cells.map((c) => c.lines.length)) * 13 + 6;
      this.ensure(h);
      cells.forEach((c, j) => {
        const x = M + j * (colW + 16);
        this.page.drawText(this.safe(c.k), { x, y: this.y, size: 8, font: this.bold, color: MUTED });
        c.lines.forEach((l, n) => this.page.drawText(l, { x, y: this.y - 12 - n * 13, size: 10, font: this.font, color: INK }));
      });
      this.y -= h;
    }
  }

  /** A table; `widths` are fractions of the page width. Rows wrap and the header repeats on a new page. */
  table(head: string[], widths: number[], rows: Cell[][]) {
    const total = W - 2 * M;
    const cols = widths.map((w) => w * total);
    const drawHead = () => {
      this.ensure(22);
      let x = M;
      head.forEach((h, i) => { this.page.drawText(this.safe(h).toUpperCase(), { x: x + 4, y: this.y, size: 7.5, font: this.bold, color: MUTED }); x += cols[i]; });
      this.y -= 6;
      this.page.drawLine({ start: { x: M, y: this.y }, end: { x: W - M, y: this.y }, thickness: 0.8, color: INK });
      this.y -= 12;
    };
    drawHead();
    for (const row of rows) {
      const wrapped = row.map((c, i) => this.wrap(c.text, 9, cols[i] - 8, c.bold ? this.bold : this.font));
      const h = Math.max(...wrapped.map((l) => l.length)) * 11.5 + 8;
      if (this.y - h < M + 24) { this.newPage(); drawHead(); }
      let x = M;
      row.forEach((c, i) => {
        wrapped[i].forEach((l, n) => this.page.drawText(l, { x: x + 4, y: this.y - n * 11.5, size: 9, font: c.bold ? this.bold : this.font, color: this.color(c.tone) }));
        x += cols[i];
      });
      this.y -= h - 4;
      this.page.drawLine({ start: { x: M, y: this.y + 4 }, end: { x: W - M, y: this.y + 4 }, thickness: 0.4, color: LINE });
      this.y -= 8;
    }
    this.y -= 4;
  }

  /** Height of one row of photos (for keeping a heading with them). */
  photoRowHeight() { return ((W - 2 * M - 16) / 2) * 0.75 + 30; }

  /** Photos two to a row, each with a caption. Formats other than JPEG and PNG get a note instead. */
  async photos(list: Photo[]) {
    const gap = 16;
    const boxW = (W - 2 * M - gap) / 2;
    const boxH = boxW * 0.75;
    for (let i = 0; i < list.length; i += 2) {
      const pair = list.slice(i, i + 2);
      const captions = pair.map((p) => this.wrap(p.caption, 8.5, boxW));
      const h = boxH + 6 + Math.max(...captions.map((c) => c.length)) * 11 + 12;
      this.ensure(h);
      for (const [j, p] of pair.entries()) {
        const x = M + j * (boxW + gap);
        const top = this.y;
        this.page.drawRectangle({ x, y: top - boxH, width: boxW, height: boxH, color: rgb(0.94, 0.94, 0.94) });
        const img = await this.embed(p.bytes);
        if (img) {
          const s = Math.min(boxW / img.width, boxH / img.height);
          const w = img.width * s, hh = img.height * s;
          this.page.drawImage(img, { x: x + (boxW - w) / 2, y: top - boxH + (boxH - hh) / 2, width: w, height: hh });
        } else {
          const note = p.bytes ? 'Photo format not shown in PDF' : 'Photo not available';
          this.page.drawText(note, { x: x + 10, y: top - boxH / 2, size: 9, font: this.font, color: MUTED });
        }
        captions[j].forEach((l, n) => this.page.drawText(l, { x, y: top - boxH - 12 - n * 11, size: 8.5, font: this.font, color: MUTED }));
      }
      this.y -= h;
    }
  }

  private async embed(bytes: Uint8Array | null): Promise<PDFImage | null> {
    if (!bytes || bytes.length < 4) return null;
    try {
      if (bytes[0] === 0xff && bytes[1] === 0xd8) return await this.doc.embedJpg(bytes);
      if (bytes[0] === 0x89 && bytes[1] === 0x50) return await this.doc.embedPng(bytes);
    } catch { /* a broken image is shown as "not available" */ }
    return null;
  }

  private color(t?: Tone) { return t === 'bad' ? BAD : t === 'muted' ? MUTED : INK; }

  async bytes(): Promise<Uint8Array> {
    const pages = this.doc.getPages();
    pages.forEach((p, i) => {
      const left = this.safe(this.footer);
      const right = `Page ${i + 1} of ${pages.length}`;
      p.drawLine({ start: { x: M, y: M - 6 }, end: { x: W - M, y: M - 6 }, thickness: 0.4, color: LINE });
      p.drawText(left, { x: M, y: M - 20, size: 7.5, font: this.font, color: MUTED });
      p.drawText(right, { x: W - M - this.font.widthOfTextAtSize(right, 7.5), y: M - 20, size: 7.5, font: this.font, color: MUTED });
    });
    return this.doc.save();
  }
}

/** "Dec 1, 2026, 11:56 AM" in the reader's time zone. */
export function when(v: string | Date | null | undefined, timeZone: string, mode: 'datetime' | 'date' = 'datetime'): string {
  if (!v) return '';
  const d = new Date(v);
  return mode === 'date'
    ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone })
    : d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone });
}

/** A time zone name the runtime knows, else UTC. */
export function zoneOr(tz: string | null | undefined, fallback = 'UTC'): string {
  if (!tz) return fallback;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; } catch { return fallback; }
}
