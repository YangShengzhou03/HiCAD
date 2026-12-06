/* @mlightcad 两个包的类型垫片：
 * - @mlightcad/dxf-json 1.2.8 发布包缺失 types 入口声明（dist/cjs/types/index.d.ts 不存在），
 *   NodeNext 解析下 TS2307；这里按实际用到的 API 补最小声明。
 * - @mlightcad/libredwg-web 无类型声明，dwg.ts 以动态 import + any 使用。 */
declare module '@mlightcad/dxf-json' {
  export class DxfParser {
    constructor(options?: Record<string, unknown>);
    parseSync(text: string): unknown;
    parseDxf(text: string): unknown;
  }
}

declare module '@mlightcad/libredwg-web';
