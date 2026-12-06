/* English messages. Terminology: drawing, sheet, project file (.hcad), measure. */

export default {
  menu: {
    file: 'File',
    edit: 'Edit',
    view: 'View',
    settings: 'Settings',
    open: 'Open…',
    recentOpen: 'Open Recent',
    recentEmpty: 'No recent files',
    saveHcad: 'Save Project (.hcad)',
    exportPng: 'Export PNG',
    exportPdf: 'Export PDF',
    batchConvert: 'Batch Convert to PDF',
    closeCurrent: 'Close Current Drawing',
    exitApp: 'Exit HiCAD',
    selectAll: 'Select All',
    resetNudge: 'Reset Text Offset',
    fitWindow: 'Fit to Window',
    actualSize: 'Actual Size (100%)',
    rotateCcw: 'Rotate 90° Counter-clockwise',
    rotateCw: 'Rotate 90° Clockwise',
    grid: 'Grid',
    snap: 'Snap',
    layerPanel: 'Layers Panel',
    pageList: 'Sheet List',
    fontSection: 'Text Font',
    fontAuto: 'As in Drawing',
    fontCreo: 'CreoView Font',
    fontStrokeSection: 'HiCAD Stroke Fonts',
    fontSystemSection: 'System Fonts',
    opsSettings: 'Operation Settings',
    language: 'Language / 语言',
    apiDebug: 'API Debugging',
    feedback: 'Screenshot Feedback',
    about: 'About HiCAD'
  },
  measure: {
    distance: 'Distance',
    diameter: 'Diameter',
    angle: 'Angle',
    clear: 'Clear',
    clearTip: 'Clear measurements (Esc)',
    clearIdle: 'No measurements yet'
  },
  pager: {
    prev: 'Previous sheet',
    next: 'Next sheet',
    sheet: 'Sheet {index}'
  },
  ops: {
    title: 'Operation Settings',
    hint: 'Wheel zoom direction is customizable; other operations are fixed.',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    wheelUp: 'Mouse wheel up',
    wheelDown: 'Mouse wheel down',
    done: 'Done',
    pan: 'Pan drawing',
    panKey: 'Middle drag / Alt + Left drag',
    rotate3d: 'Rotate model (3D)',
    rotate3dKey: 'Right drag',
    esc: 'Exit measure / Cancel',
    escKey: 'Esc',
    selectAll: 'Select all',
    selectAllKey: 'Ctrl+A',
    open: 'Open drawing',
    openKey: 'Ctrl+O'
  },
  chrome: {
    themeTip: 'Toggle dark / light theme',
    minimize: 'Minimize',
    closeWindow: 'Close window'
  },
  finder: {
    placeholder: 'Find text / dimensions (Ctrl+F)',
    countTip: 'Match {pos} of {total}'
  },
  stage: {
    emptyTitle: 'No drawing open yet',
    openButton: 'Open Drawing',
    groupDrawing: 'Drawings: DWG / DXF / PDF',
    groupEda: 'EDA: OrCAD (DSN / DSA) / Gerber (ART / GBR / GER) / ODB++ (TGZ)',
    groupDoc: 'Documents: Word / Excel / PPT / CDR / Images (PNG / JPG / WEBP)',
    groupArchive: 'Archives: ZIP / RAR / 7Z',
    dropHint: 'Drop to open the drawing',
    watermark: 'Drawing content is for reference only'
  },
  toast: {
    nudgeReset: 'Text offset reset',
    measureCleared: 'Measurements cleared',
    openFailed: 'Failed to open: {reason}'
  }
};
