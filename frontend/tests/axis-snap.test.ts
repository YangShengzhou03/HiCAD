/* axis-snap.ts 的单测：近轴边吸附到半像素中心、并查集合并同列、无关路径原样放行。 */

import { describe, expect, it } from 'vitest';
import { snapAxis } from '../src/core/engine/axis-snap';

describe('snapAxis', () => {
  it('两点竖直笔画吸附 x 列（奇数笔，1x）', () => {
    const out = snapAxis([{ x: 10.2, y: 0 }, { x: 10.2, y: 100 }], false, 1, 1);
    expect(out[0].x).toBe(10.5);
    expect(out[1].x).toBe(10.5);
    expect(out[0].y).toBe(0);
    expect(out[1].y).toBe(100);
  });

  it('两点水平笔画吸附 y 行，x 保持精确', () => {
    const out = snapAxis([{ x: 0, y: 55.4 }, { x: 200, y: 55.4 }], false, 1, 1);
    expect(out[0].y).toBe(55.5);
    expect(out[0].x).toBe(0);
  });

  it('2x 栅格上偶数笔落在整设备对（CSS 整数）', () => {
    expect(snapAxis([{ x: 10.2, y: 0 }, { x: 10.2, y: 50 }], false, 2, 2)[0].x).toBe(10);
  });

  it('斜线与短边原样放行', () => {
    const oblique = [{ x: 0, y: 0 }, { x: 30, y: 40 }];
    expect(snapAxis(oblique, false, 1, 1)).toBe(oblique);
    const short = [{ x: 10.2, y: 0 }, { x: 10.2, y: 1 }];
    expect(snapAxis(short, false, 1, 1)).toBe(short);
  });

  it('并查集：一条折线上许多近轴短折落到同一列', () => {
    const pts = [{ x: 10.2, y: 0 }, { x: 10.15, y: 40 }, { x: 10.2, y: 80 }];
    const out = snapAxis(pts, false, 1, 1);
    expect(out[0].x).toBe(10.5);
    expect(out[1].x).toBe(10.5);
    expect(out[2].x).toBe(10.5);
  });

  it('闭合路径的角点同时属于行与列，轮廓保持连通', () => {
    const square = [{ x: 5.3, y: 5.3 }, { x: 40, y: 5.3 }, { x: 40, y: 40 }, { x: 5.3, y: 40 }];
    const out = snapAxis(square, true, 1, 1);
    /* 奇数笔（1 设备像素）的中心总在 k+0.5：列/行的均值吸附后全部落在半像素上，
     * 四个角各只属于一组，闭合边不裂开 */
    expect(out[0]).toEqual({ x: 5.5, y: 5.5 });
    expect(out[1]).toEqual({ x: 40.5, y: 5.5 });
    expect(out[2]).toEqual({ x: 40.5, y: 40.5 });
    expect(out[3]).toEqual({ x: 5.5, y: 40.5 });
  });

  it('少于两点的路径原样返回', () => {
    const one = [{ x: 1, y: 2 }];
    expect(snapAxis(one, false, 1, 1)).toBe(one);
  });
});
