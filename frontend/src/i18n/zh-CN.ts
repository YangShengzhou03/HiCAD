/* 简体中文文案（默认语言）。
 * 措辞原则：菜单/按钮用动词短语、不超过 6 字；提示语说明结果而非过程；
 * 术语统一——图纸（drawing）、图页（sheet）、工程文件（.hcad）、测量（measure）。 */

export default {
  menu: {
    file: '文件',
    edit: '编辑',
    view: '视图',
    settings: '设置',
    open: '打开…',
    recentOpen: '最近打开',
    recentEmpty: '暂无最近打开的文件',
    saveHcad: '保存工程文件（.hcad）',
    exportPng: '导出 PNG',
    exportPdf: '导出 PDF',
    batchConvert: '批量转换为 PDF',
    closeCurrent: '关闭当前图纸',
    exitApp: '退出 HiCAD',
    selectAll: '全选',
    resetNudge: '复位文字偏移',
    fitWindow: '适合窗口',
    actualSize: '实际大小（100%）',
    rotateCcw: '逆时针旋转 90°',
    rotateCw: '顺时针旋转 90°',
    grid: '网格',
    snap: '捕捉',
    layerPanel: '图层面板',
    pageList: '图页列表',
    fontSection: '文字字体',
    fontAuto: '图纸原样',
    fontCreo: 'CreoView 字体',
    fontStrokeSection: 'HiCAD 笔画字体',
    fontSystemSection: '系统字体',
    opsSettings: '操作设置',
    language: '语言 / Language',
    apiDebug: '接口调试',
    feedback: '截图反馈',
    about: '关于 HiCAD'
  },
  measure: {
    distance: '距离',
    diameter: '直径',
    angle: '角度',
    clear: '清除',
    clearTip: '清除测量（Esc）',
    clearIdle: '暂无测量'
  },
  pager: {
    prev: '上一张图页',
    next: '下一张图页',
    sheet: '图页 {index}'
  },
  ops: {
    title: '操作设置',
    hint: '滚轮缩放方向可自定义，其余操作固定不变。',
    zoomIn: '放大',
    zoomOut: '缩小',
    wheelUp: '鼠标滚轮向上',
    wheelDown: '鼠标滚轮向下',
    done: '完成',
    pan: '平移图纸',
    panKey: '中键拖动 / Alt + 左键拖动',
    rotate3d: '旋转模型（3D）',
    rotate3dKey: '右键拖动',
    esc: '退出测量 / 取消',
    escKey: 'Esc',
    selectAll: '全选',
    selectAllKey: 'Ctrl+A',
    open: '打开图纸',
    openKey: 'Ctrl+O'
  },
  chrome: {
    themeTip: '明暗主题切换',
    minimize: '最小化',
    closeWindow: '关闭窗口'
  },
  finder: {
    placeholder: '查找文字、尺寸（Ctrl+F）',
    countTip: '第 {pos} 处，共 {total} 处命中'
  },
  stage: {
    emptyTitle: '暂未打开图纸',
    openButton: '打开图纸',
    groupDrawing: '图纸：DWG / DXF / PDF',
    groupEda: 'EDA：OrCAD (DSN / DSA) / Gerber (ART / GBR / GER) / ODB++ (TGZ)',
    groupDoc: '文档：Word / Excel / PPT / CDR / 图片 (PNG / JPG / WEBP)',
    groupArchive: '压缩包：ZIP / RAR / 7Z',
    dropHint: '松开以打开图纸',
    watermark: '图纸显示内容仅供参考'
  },
  toast: {
    nudgeReset: '文字偏移已复位',
    measureCleared: '已清除测量痕迹',
    openFailed: '打开失败：{reason}'
  }
};
