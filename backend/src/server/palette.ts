/* AutoCAD colour indices -> CSS colours.
 *
 * A DWG entity carries either a layer colour, an index into the ACI palette, or a direct
 * RGB. The first nine indices are the familiar primaries (softened a little here for a dark
 * viewer, but keeping their hues); 10..249 are the full table; 250..255 are greys. */

/* The first nine indices, softened slightly for a dark viewer; their hues are the AutoCAD
 * ones, so a red stays red and a green stays green. */
const ACI: Record<number, string> = {
  1: '#ff3b3b', 2: '#ffe14a', 3: '#43d96b', 4: '#45d6e8', 5: '#4a83ff',
  6: '#d24aff', 7: '#f2f5fa', 8: '#8c96a8', 9: '#c4ccd8'
};
/* 250..255 are the six greys. */
const ACI_GREY = ['#333333', '#5b5b5b', '#848484', '#adadad', '#d6d6d6', '#ffffff'];

/* The same indices on white paper, which is what Creo View shows: index 7 is black ink
 * instead of the screen's near-white, and the primaries keep their exact RGB (no soft
 * pastel for a dark background). A DWG opened on the light theme therefore reads like the
 * Creo View sheet it is compared against. */
const ACI_PAPER: Record<number, string> = {
  1: '#ff0000', 2: '#ffff00', 3: '#00ff00', 4: '#00ffff', 5: '#0000ff',
  6: '#ff00ff', 7: '#000000', 8: '#808080', 9: '#c0c0c0'
};
const PAPER_BY_INK = ((): Map<string, string> => {
  const map = new Map<string, string>();
  const put = (ink: string, paper: string): void => { if (!map.has(ink.toLowerCase())) map.set(ink.toLowerCase(), paper); };
  /* white is black ink on paper whichever way it arrives (index 7 or a direct #ffffff) */
  put('#f2f5fa', '#000000');
  put('#ffffff', '#000000');
  put('#cbd4e2', '#000000');
  put('#00ff2a', '#00ff00');
  for (let n = 1; n <= 255; n++) {
    const paper = ACI_PAPER[n] || (n >= 250 && n <= 255 ? ACI_GREY[n - 250] : null);
    if (paper) put(aci(n), paper);
  }
  return map;
})();

/** Creo View's paper ink for a colour produced by {@link aci} / {@link layerColor}. */
export function paperInk(color: string | null | undefined): string | null {
  const key = String(color || '').toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(key)) return color ?? null;
  return PAPER_BY_INK.get(key) ?? key;
}

/* A few layer names from Creo-exported drawings carry a fixed meaning in that tool. */
export function creoThemeColor(layer: string, color: string | null): string | null {
  const L = layer.toUpperCase();
  if (L.includes('DRAFT_DIMS')) return color;
  if (L.includes('NOTES')) return '#00ff2a';
  if (L.includes('DRFT_GEOM') || L.includes('CENTER')) return '#d24aff';
  return color;
}

/* Indices 10..249 are 24 hues in 15 degree steps with ten shades each: the pure hue first,
 * four tints toward white, then five shades toward black. This is the AutoCAD table itself,
 * and it has to be used - inventing a hue from the index put green 103 at a blue, which
 * turned every sheet frame the wrong colour. */
function aciRamp(hueDeg: number, shade: number): string {
  const h = hueDeg / 60;
  const x = Math.round(255 * (1 - Math.abs((h % 2) - 1)));
  const base: [number, number, number] =
    h < 1 ? [255, x, 0] : h < 2 ? [x, 255, 0] : h < 3 ? [0, 255, x]
      : h < 4 ? [0, x, 255] : h < 5 ? [x, 0, 255] : [255, 0, x];
  const TINT = [2 / 3, 1 / 2, 1 / 3, 1 / 6];
  const SHADE = [5 / 6, 2 / 3, 1 / 2, 1 / 3, 1 / 6];
  const out = base.map((v) => {
    if (shade === 0) return v;
    if (shade <= 4) return Math.round(v + (255 - v) * TINT[shade - 1]);
    return Math.round(v * SHADE[shade - 5]);
  });
  const hex = (v: number): string => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0');
  return `#${hex(out[0])}${hex(out[1])}${hex(out[2])}`;
}

/** CSS colour for an ACI index; the neutral default when the index is missing. */
export function aci(n: number | undefined): string {
  if (!n) return '#cbd4e2';
  if (ACI[n]) return ACI[n];
  if (n >= 10 && n <= 249) {
    const i = n - 10;
    return aciRamp(Math.floor(i / 10) * 15, i % 10);
  }
  if (n >= 250 && n <= 255) return ACI_GREY[n - 250];
  return '#cbd4e2';
}

/** CSS colour of a LAYER record: its own index, else its stored RGB. */
export function layerColor(l: { colorIndex?: number; color?: number }): string {
  /* a layer's index is 1..255; 256 means "not set", which must fall through to the stored
   * RGB instead of being run through the palette */
  if (l.colorIndex && l.colorIndex > 0 && l.colorIndex < 256) return aci(l.colorIndex);
  if (l.color) {
    const v = l.color;
    return `#${((v >> 16) & 255).toString(16).padStart(2, '0')}${((v >> 8) & 255).toString(16).padStart(2, '0')}${(v & 255).toString(16).padStart(2, '0')}`;
  }
  return '#cbd4e2';
}
