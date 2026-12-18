/**
 * Minimal dependency-free PDF writer for clinical and financial documents.
 * Uses the standard Helvetica fonts (WinAnsi), so no font files are embedded and files stay small.
 */

const W: number[] = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

export function cleanText(s: string): string {
  return String(s ?? "")
    .replace(/₹\s?/g, "Rs. ")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/…/g, "...")
    .replace(/·/g, "-")
    .replace(/\t/g, "  ")
    .replace(/[^\x20-\x7E\n]/g, "?");
}

export function textWidth(s: string, size: number, bold = false): number {
  let w = 0;
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    w += c >= 32 && c <= 126 ? W[c - 32] : 556;
  }
  return (w * size * (bold ? 1.06 : 1)) / 1000;
}

export function wrap(text: string, size: number, maxWidth: number, bold = false): string[] {
  const out: string[] = [];
  for (const para of cleanText(text).split("\n")) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) { out.push(""); continue; }
    let line = "";
    for (const word of words) {
      const cand = line ? `${line} ${word}` : word;
      if (textWidth(cand, size, bold) <= maxWidth) { line = cand; continue; }
      if (line) out.push(line);
      // hard-break very long words
      let w = word;
      while (textWidth(w, size, bold) > maxWidth) {
        let i = w.length;
        while (i > 1 && textWidth(w.slice(0, i), size, bold) > maxWidth) i--;
        out.push(w.slice(0, i));
        w = w.slice(i);
      }
      line = w;
    }
    out.push(line);
  }
  return out;
}

const esc = (s: string) => cleanText(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

export type PaperSize = "A4" | "A5";
const SIZES: Record<PaperSize, [number, number]> = { A4: [595.28, 841.89], A5: [419.53, 595.28] };

interface PageOps { ops: string[] }

/** Flow-layout document builder: headings, key/value grids, paragraphs, tables, signature blocks. */
export class PdfDoc {
  pages: PageOps[] = [];
  w: number; h: number;
  margin: number;
  y = 0;
  private page!: PageOps;
  footer = "";

  constructor(public paper: PaperSize = "A4", private header?: { title: string; lines: string[] }) {
    [this.w, this.h] = SIZES[paper];
    this.margin = paper === "A4" ? 42 : 30;
    this.newPage();
  }

  get contentWidth() { return this.w - this.margin * 2; }

  newPage() {
    this.page = { ops: [] };
    this.pages.push(this.page);
    this.y = this.h - this.margin;
    if (this.header) {
      this.text(this.header.title, this.margin, this.y - 14, 14, true, [0.094, 0.204, 0.282]);
      let yy = this.y - 28;
      for (const l of this.header.lines) { this.text(l, this.margin, yy, 8, false, [0.4, 0.45, 0.5]); yy -= 10; }
      this.y = yy - 4;
      this.line(this.margin, this.y, this.w - this.margin, this.y, [0.51, 0.667, 0.643], 1.2);
      this.y -= 14;
    }
  }

  ensure(space: number) {
    if (this.y - space < this.margin + 24) this.newPage();
  }

  text(s: string, x: number, y: number, size = 10, bold = false, rgb: [number, number, number] = [0.094, 0.204, 0.282]) {
    this.page.ops.push(`BT ${rgb.map((v) => v.toFixed(3)).join(" ")} rg /${bold ? "F2" : "F1"} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${esc(s)}) Tj ET`);
  }

  line(x1: number, y1: number, x2: number, y2: number, rgb: [number, number, number] = [0.85, 0.83, 0.79], width = 0.6) {
    this.page.ops.push(`${rgb.map((v) => v.toFixed(3)).join(" ")} RG ${width} w ${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
  }

  rect(x: number, y: number, w: number, h: number, fill: [number, number, number]) {
    this.page.ops.push(`${fill.map((v) => v.toFixed(3)).join(" ")} rg ${x.toFixed(2)} ${y.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
  }

  heading(s: string, size = 11) {
    // The band sits wholly below the current position (with a gap), so it never covers the line above it.
    this.ensure(size + 34);
    this.y -= size + 12;
    this.rect(this.margin, this.y - 4, this.contentWidth, size + 8, [0.937, 0.922, 0.886]);
    this.text(s, this.margin + 6, this.y, size, true);
    this.y -= 10;
  }

  title(s: string, size = 16) {
    this.ensure(size + 10);
    const tw = textWidth(cleanText(s), size, true);
    this.text(s, (this.w - tw) / 2, this.y - size, size, true);
    this.y -= size + 12;
  }

  paragraph(s: string, size = 9.5, bold = false) {
    const lines = wrap(s || "-", size, this.contentWidth, bold);
    for (const l of lines) {
      this.ensure(size + 4);
      this.text(l, this.margin, this.y - size, size, bold);
      this.y -= size + 3.5;
    }
    this.y -= 3;
  }

  /** Label/value pairs laid out in `cols` columns. */
  kv(pairs: [string, string][], cols = 2, size = 9) {
    const colW = this.contentWidth / cols;
    for (let i = 0; i < pairs.length; i += cols) {
      const row = pairs.slice(i, i + cols);
      const wrapped = row.map(([k, v]) => wrap(v || "-", size, colW - 8));
      const h = Math.max(...wrapped.map((w) => w.length)) * (size + 3) + size + 6;
      this.ensure(h);
      row.forEach(([k], j) => {
        const x = this.margin + j * colW;
        this.text(k.toUpperCase(), x, this.y - 7, 6.5, true, [0.31, 0.486, 0.463]);
        wrapped[j].forEach((l, li) => this.text(l, x, this.y - 8 - (li + 1) * (size + 3), size));
      });
      this.y -= h;
    }
    this.y -= 2;
  }

  /** Labelled paragraph block. */
  field(label: string, value: string, size = 9.5) {
    this.ensure(22);
    this.text(label.toUpperCase(), this.margin, this.y - 7, 6.5, true, [0.31, 0.486, 0.463]);
    this.y -= 10;
    this.paragraph(value || "-", size);
  }

  table(headers: string[], rows: string[][], widths: number[], opts: { size?: number; align?: ("l" | "r")[] } = {}) {
    const size = opts.size ?? 8.5;
    const total = widths.reduce((a, b) => a + b, 0);
    const ws = widths.map((w) => (w / total) * this.contentWidth);
    const align = opts.align ?? headers.map(() => "l" as const);
    const drawRow = (cells: string[], bold: boolean, shade: boolean) => {
      const wrapped = cells.map((c, i) => wrap(c ?? "", size, ws[i] - 8, bold));
      const h = Math.max(...wrapped.map((w) => w.length)) * (size + 2.5) + 6;
      if (this.y - h < this.margin + 24) { this.newPage(); if (!bold) drawRow(headers, true, true); }
      if (shade) this.rect(this.margin, this.y - h, this.contentWidth, h, [0.937, 0.922, 0.886]);
      let x = this.margin;
      wrapped.forEach((lines, i) => {
        lines.forEach((l, li) => {
          const tx = align[i] === "r" ? x + ws[i] - 4 - textWidth(l, size, bold) : x + 4;
          this.text(l, tx, this.y - 3 - (li + 1) * (size + 2.5) + 2, size, bold);
        });
        x += ws[i];
      });
      this.y -= h;
      this.line(this.margin, this.y, this.w - this.margin, this.y);
    };
    this.ensure(30);
    drawRow(headers, true, true);
    for (const r of rows) drawRow(r, false, false);
    this.y -= 6;
  }

  totals(rows: [string, string, boolean?][]) {
    const size = 9.5;
    for (const [k, v, bold] of rows) {
      this.ensure(size + 6);
      const x = this.w - this.margin;
      this.text(k, x - 220, this.y - size, size, !!bold);
      this.text(v, x - textWidth(cleanText(v), size, !!bold), this.y - size, size, !!bold);
      this.y -= size + 5;
    }
    this.y -= 4;
  }

  signature(name: string, caption: string) {
    this.ensure(60);
    this.y -= 34;
    const x = this.w - this.margin - 180;
    this.line(x, this.y, x + 180, this.y, [0.4, 0.45, 0.5], 0.6);
    this.text(name, x, this.y - 12, 9, true);
    this.text(caption, x, this.y - 23, 7.5, false, [0.4, 0.45, 0.5]);
    this.y -= 30;
  }

  spacer(h = 8) { this.y -= h; }

  build(): Uint8Array {
    const objs: string[] = [];
    const add = (s: string) => { objs.push(s); return objs.length; };
    const catalog = add("");
    const pagesObj = add("");
    const f1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    const f2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    const pageIds: number[] = [];
    const total = this.pages.length;
    this.pages.forEach((p, i) => {
      const foot = `BT 0.5 0.5 0.5 rg /F1 7 Tf ${this.margin} 18 Td (${esc(`${this.footer}${this.footer ? "  |  " : ""}Page ${i + 1} of ${total}`)}) Tj ET`;
      const stream = [...p.ops, foot].join("\n");
      const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
      pageIds.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${this.w} ${this.h}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${content} 0 R >>`));
    });
    objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
    objs[pagesObj - 1] = `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
    let out = "%PDF-1.4\n";
    const offsets: number[] = [];
    objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
    out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF`;
    // All content is ASCII after cleanText, so string length === byte length.
    return new TextEncoder().encode(out);
  }
}
