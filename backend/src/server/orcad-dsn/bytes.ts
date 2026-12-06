/* Little-endian reader over one CFB stream of an OrCAD design.
 *
 * The DSN format stores fixed-width little-endian integers and two string flavours: plain
 * NUL-terminated text and text with a u16 length before it. Everything else in the parser
 * builds on these reads, so they are deliberately boring and bounds-checked. */

export class ByteStream {
  private readonly buf: Buffer;
  private pos: number;

  constructor(buf: Buffer, start = 0) {
    this.buf = buf;
    this.pos = start;
  }

  get buffer(): Buffer { return this.buf; }
  get length(): number { return this.buf.length; }
  get offset(): number { return this.pos; }
  seek(offset: number): void { this.pos = offset; }
  eof(): boolean { return this.pos >= this.buf.length; }

  private need(n: number): void {
    if (this.pos + n > this.buf.length) throw new Error(`DSN 解析越界：需要 ${n} 字节，位置 0x${this.pos.toString(16)}`);
  }

  u8(): number { this.need(1); const v = this.buf.readUInt8(this.pos); this.pos += 1; return v; }
  u16(): number { this.need(2); const v = this.buf.readUInt16LE(this.pos); this.pos += 2; return v; }
  i16(): number { this.need(2); const v = this.buf.readInt16LE(this.pos); this.pos += 2; return v; }
  u32(): number { this.need(4); const v = this.buf.readUInt32LE(this.pos); this.pos += 4; return v; }
  i32(): number { this.need(4); const v = this.buf.readInt32LE(this.pos); this.pos += 4; return v; }

  bytes(n: number): Buffer {
    this.need(n);
    const v = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return v;
  }

  skip(n: number): void { this.need(n); this.pos += n; }

  peekByte(offset = 0): number {
    return this.pos + offset < this.buf.length ? this.buf[this.pos + offset] : -1;
  }

  /** Text up to a NUL byte (the NUL is consumed, the text is not). */
  stringZeroTerm(): string {
    let end = this.pos;
    while (end < this.buf.length && this.buf[end] !== 0) end++;
    const text = decodeText(this.buf.subarray(this.pos, end));
    this.pos = Math.min(end + 1, this.buf.length);
    return text;
  }

  /** u16 length, then that many bytes of text, then a NUL. */
  stringLenZeroTerm(): string {
    const len = this.u16();
    if (len === 0) return '';
    const text = decodeText(this.bytes(len));
    if (this.peekByte() === 0) this.pos += 1;
    return text;
  }
}

/* Strings in a DSN are written in the authoring machine's code page: ASCII for names and GBK
 * for Chinese annotations and sheet notes. Decoding as GBK whenever a string carries high bytes
 * keeps those texts readable instead of dropping them as "not printable". */
export function decodeText(buf: Buffer): string {
  let high = false;
  for (const b of buf) {
    if (b > 0x7e || (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d)) { high = true; break; }
  }
  if (!high) return buf.toString('latin1');
  try {
    return new TextDecoder('gbk', { fatal: false }).decode(buf);
  } catch {
    return buf.toString('latin1');
  }
}

/** True when a decoded string looks like text a person wrote (letters, digits or CJK). */
export function isTextual(s: string): boolean {
  return s.trim().length > 0 && /[A-Za-z0-9\u3400-\u9fff]/.test(s);
}
