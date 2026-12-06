/* The structure types of the OrCAD DSN/OLB binary format.
 *
 * Ids and names come from the reverse engineered reference implementation (OpenOrCadParser,
 * commit 2eab8bd, src/Enums/Structure.hpp). Only the names the viewer needs to reason about
 * are spelled out; everything else keeps a readable `T0x..` placeholder. */
export const STRUCTURE_NAMES: Record<number, string> = {
  2: 'SthInPages0',
  4: 'DsnStream',
  6: 'PartCell',
  9: 'SchLib',
  10: 'Page',
  11: 'PartInstance',
  12: 'DrawnInstance',
  13: 'PlacedInstance',
  16: 'PinInst',
  20: 'WireScalar',
  21: 'WireBus',
  23: 'Port',
  24: 'LibraryPart',
  26: 'SymbolPinScalar',
  27: 'SymbolPinBus',
  29: 'BusEntry',
  31: 'Package',
  32: 'Device',
  33: 'GlobalSymbol',
  34: 'PortSymbol',
  35: 'OffPageSymbol',
  37: 'Global',
  38: 'OffPageConnector',
  39: 'SymbolDisplayProp',
  48: 'SymbolVector',
  49: 'Alias',
  52: 'T0x34',
  53: 'T0x35',
  55: 'GraphicBoxInst',
  56: 'GraphicLineInst',
  57: 'GraphicArcInst',
  58: 'GraphicEllipseInst',
  59: 'GraphicPolygonInst',
  60: 'GraphicPolylineInst',
  61: 'GraphicCommentTextInst',
  62: 'GraphicBitMapInst',
  64: 'TitleBlockSymbol',
  65: 'TitleBlock',
  66: 'SthInHierarchy1',
  67: 'NetDbIdMapping',
  68: 'SthInHierarchy2',
  69: 'T0x45',
  75: 'ERCSymbol',
  76: 'BookMarkSymbol',
  77: 'ERCObject',
  78: 'BookMarkSymbolInst',
  82: 'SthInHierarchy3',
  88: 'GraphicBezierInst',
  89: 'GraphicOleEmbedInst',
  91: 'T0x5b',
  98: 'PinShapeSymbol',
  103: 'NetGroup'
};

export const Structure = {
  Page: 10,
  WireScalar: 20,
  WireBus: 21,
  PlacedInstance: 13,
  Port: 23,
  Global: 37,
  OffPageConnector: 38,
  BusEntry: 29,
  ERCObject: 77,
  TitleBlock: 65
} as const;

export function structureName(type: number): string {
  return STRUCTURE_NAMES[type] ?? `T0x${type.toString(16)}`;
}
