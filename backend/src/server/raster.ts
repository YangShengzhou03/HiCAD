/* A small anti-aliased raster canvas that encodes PNG, with no third-party library.

 * An OLE object pasted from Excel carries no bitmap in the DWG - only the workbook and a
 * metafile whose bitmaps live in memory outside the file - so the only way to show it the
 * way the other pasted blocks on the sheet appear (a picture inside the object frame) is to
 * draw it ourselves and hand the result to the same picture path. Keeping the renderer here
 * also means the table looks identical in the viewer and in the PDF. */

import { encodePng, pngStride } from './png.js';

type Rgb = [number, number, number];

function parseColor(hex: string): Rgb {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [0, 0, 0];
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export class Raster {
  readonly w: number;
  readonly h: number;
  /** RGBA, 8 bits per channel, row-major, top row first */
  private readonly px: Uint8ClampedArray;

  constructor(w: number, h: number, background = '#ffffff') {
    this.w = Math.max(1, Math.round(w));
    this.h = Math.max(1, Math.round(h));
    this.px = new Uint8ClampedArray(this.w * this.h * 4);
    const [r, g, b] = parseColor(background);
    for (let i = 0; i < this.px.length; i += 4) {
      this.px[i] = r; this.px[i + 1] = g; this.px[i + 2] = b; this.px[i + 3] = 255;
    }
  }

  /** Blend one pixel with the given coverage (0..1). */
  private blend(x: number, y: number, color: Rgb, a: number): void {
    if (a <= 0 || x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 4;
    const k = a > 1 ? 1 : a;
    this.px[i] = this.px[i] + (color[0] - this.px[i]) * k;
    this.px[i + 1] = this.px[i + 1] + (color[1] - this.px[i + 1]) * k;
    this.px[i + 2] = this.px[i + 2] + (color[2] - this.px[i + 2]) * k;
  }

  fillRect(x: number, y: number, w: number, h: number, hex: string): void {
    const [r, g, b] = parseColor(hex);
    const x0 = Math.max(0, Math.round(x)), y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.w, Math.round(x + w)), y1 = Math.min(this.h, Math.round(y + h));
    for (let py = y0; py < y1; py++) {
      const row = py * this.w * 4;
      for (let pxi = x0; pxi < x1; pxi++) {
        const i = row + pxi * 4;
        this.px[i] = r; this.px[i + 1] = g; this.px[i + 2] = b; this.px[i + 3] = 255;
      }
    }
  }

  /** Anti-aliased segment of the given width, coverage from the distance to the centre line. */
  line(x0: number, y0: number, x1: number, y1: number, width: number, hex: string): void {
    const color = parseColor(hex);
    const half = Math.max(0.35, width / 2);
    const dx = x1 - x0, dy = y1 - y0;
    const len2 = dx * dx + dy * dy;
    const bx0 = Math.max(0, Math.floor(Math.min(x0, x1) - half - 1));
    const bx1 = Math.min(this.w - 1, Math.ceil(Math.max(x0, x1) + half + 1));
    const by0 = Math.max(0, Math.floor(Math.min(y0, y1) - half - 1));
    const by1 = Math.min(this.h - 1, Math.ceil(Math.max(y0, y1) + half + 1));
    for (let py = by0; py <= by1; py++) {
      const cy = py + 0.5;
      for (let pxi = bx0; pxi <= bx1; pxi++) {
        const cx = pxi + 0.5;
        /* distance from the pixel centre to the segment */
        let t = len2 > 1e-9 ? ((cx - x0) * dx + (cy - y0) * dy) / len2 : 0;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ddx = cx - (x0 + dx * t), ddy = cy - (y0 + dy * t);
        const d = Math.sqrt(ddx * ddx + ddy * ddy);
        const cover = half + 0.5 - d;
        if (cover > 0) this.blend(pxi, py, color, cover);
      }
    }
  }

  polyline(pts: { x: number; y: number }[], width: number, hex: string): void {
    for (let i = 1; i < pts.length; i++) {
      this.line(pts[i - 1].x, pts[i - 1].y, pts[i].x, pts[i].y, width, hex);
    }
  }

  /** Encode as a truecolour PNG (filter 0 on every scanline). */
  toPng(): Buffer {
    const stride = pngStride(this.w);
    const scanlines = Buffer.alloc(stride * this.h);
    for (let y = 0; y < this.h; y++) {
      const dst = y * stride;
      for (let x = 0; x < this.w; x++) {
        const s = (y * this.w + x) * 4;
        scanlines[dst + 1 + x * 3] = this.px[s];
        scanlines[dst + 2 + x * 3] = this.px[s + 1];
        scanlines[dst + 3 + x * 3] = this.px[s + 2];
      }
    }
    return encodePng(this.w, this.h, scanlines, 9);
  }
}
