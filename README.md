# HiCAD 图纸查看器

本地只读图纸查看器 + HTTP 转换接口。支持 DWG/DXF/Gerber/ODB++/OrCAD/3D/Office/压缩包，
可浏览、测量、搜索、转 PDF。不联网，**不需要装任何 CAD 软件**。需要 Node.js 22.12+（开发/构建；只跑后端部署包时 18+ 即可）和 Chrome/Edge。

---

## 1. 本机使用

| 操作 | 方式 |
|---|---|
| 启动 | 双击 `backend\scripts\HiCAD.vbs`（无控制台，整屏无标题栏窗口）|
| 显示窗口标题栏 | `node backend/dist/server/launcher.js --app-dir dist --framed`（改为普通窗口 + 最大化）|
| 窗口按钮 | 顶栏最右：`—` 最小化到**托盘**（双击托盘图标恢复）、`✕` 关闭退出 |
| 调试启动 | `backend\scripts\HiCAD.cmd`（可见错误输出）|
| 双击图纸打开 | 先运行 `backend\scripts\注册文件关联.cmd`；`backend\scripts\取消文件关联.cmd` 撤销 |
| 开发 | `npm --prefix backend install` + `npm --prefix frontend install` → `npm run dev`（后端 8081 · 前端 8080，自动代理 `/api`） |
| 只起服务 | `npm run serve` |

**顶部界面**：只有一行 `文件 / 编辑 / 视图 / 设置` 下拉菜单（类 Photoshop），居中放查找框，
菜单栏上直接放测量工具按钮（距离 / 直径 / 角度 / 清除）与明暗主题开关。
`文件 → 最近打开` 二级子菜单快速重开最近 8 个文件。
`视图 → 深色主题 / 浅色主题` 会同时切换界面和画布（并记住选择）。
常用快捷键：`Ctrl+O` 打开、`Ctrl+F` 查找、`Ctrl+A` 全选、`F8` 截图反馈、`Esc` 退出工具/清测量。

**为什么默认没有标题栏**：Chrome/Edge 的 `--app` 窗口在 Windows 上由浏览器自己绘制标题栏，
Win32 的 `WS_CAPTION` 位清不掉（实测窗口样式里根本没有那两位），所以去标题栏唯一可靠的方式是
kiosk 全屏。代价是没有系统的窗口按钮，因此顶栏最右自绘了两个图标按钮：
`—` 最小化（走 `/api/window`，由启动器调 Win32）、
`✕` 关闭（走 `/api/quit`，宿主立即停止并关窗，约 2 秒）。想回到带标题栏的普通窗口用 `--framed`。

**最小化 = 进托盘，不是退出**：无标题栏窗口也没有任务栏按钮，所以 `—` 不是把窗口缩到任务栏，
而是 `ShowWindow(SW_HIDE)` 把窗口藏起来、同时点亮**通知区域**的 HiCAD 图标（`backend/src/server/tray.ts`
里的 PowerShell + `NotifyIcon`，由启动器在第一次最小化时拉起，宿主停止时一并结束）。托盘图标：
双击或右键「打开 HiCAD」恢复窗口（`SW_SHOW`/`SetForegroundWindow`），右键「退出 HiCAD」走
`/api/quit` 真正退出。隐藏期间页面照常心跳，宿主不会把它当成“已关闭”；再双击桌面快捷方式也会
把托盘里的窗口叫回来，而不是另开一个。窗口靠 `EnumWindows` 按标题找（`HiCAD` + 浏览器名），因为
`Process.MainWindowHandle` 对隐藏窗口返回 0。

首次启动会生成 `logs\`（运行日志，可随时删除）；浏览器配置放在
`%LOCALAPPDATA%\HiCAD\`（`chrome-profile` / `browser-profile`），不占项目目录，也可随时删除。

**图标**：`backend/public/assets/icon.svg`（顶栏与网页 favicon，矢量、任意尺寸清晰）与
`backend/resources/HiCAD.ico`（托盘图标与文件关联，16/20/24/32/40/48/64/128/256 多尺寸帧；20 和 40
是 125% 缩放用的）。改图标只需改那个 SVG，再
`node tools/icon-render.mjs backend/public/assets/icon.svg logs/icon/final 16 20 24 32 40 48 64 128 256 512`
（历史记录：该脚本存于 `E:\HiCAD-devtools\`，见第六节）
生成各尺寸，`python tools/icon-ico.py backend/resources/HiCAD.ico logs/icon/final` 打包成 ico。
文件关联的 `DefaultIcon` 指向 `resources\HiCAD.ico`（旧版指向 HiCAD.vbs，所以资源管理器里曾显示
脚本图标），重跑 `backend\scripts\注册文件关联.cmd` 即可更新已有关联。

界面固定用 `http://127.0.0.1:7891/`（端口被占用时自动换一个）。固定端口是有意的：
浏览器按「地址」区分存储，端口每次都变的话，上次选的输出文件夹、字体选择、窗口位置都会丢。

---

## 2. 部署到服务器

### 2.1 平台

| 平台 | 结论 |
|---|---|
| **Windows Server** | **推荐**，功能全可用 |
| Linux x64 | 可用；Office / CDR 不可用（依赖 wscript / Inkscape 的 Windows 路径）|

核心转换是纯 JS + WebAssembly（LibreDWG、PDFKit、OCCT），服务器上不需要装 CAD。

### 2.2 部署包（不需要源码，不需要在服务器编译）

部署包就是仓库里的 **`backend/` 目录**：构建后整个目录拷到服务器即可。**下面 2.3–2.6 的命令都在部署包根目录（即 `backend/`）里执行**。

```
HiCAD/                      ← 即仓库里的 backend/
├── dist/                   编译后的服务端与浏览器代码（server/ · ui/ · shared/）
├── public/                 index.html、assets/、vendor/（页面与静态资源）
├── node_modules/           运行时依赖
├── package.json
├── fonts/                  字体，见 2.4
├── resources/              托盘图标等品牌资源
├── scripts/                启动器（HiCAD.vbs / HiCAD.cmd / 注册 / 取消 / 重启 / dev.mjs）
└── tools/
    ├── office2pdf.vbs      Office 转 PDF（必需）
    └── inkscape-portable/  可选：CDR 转换用（见下）
```

注意：页面目录名是 **`public/`**（代码默认值）。若必须改名，启动时加 `--public <目录>`。

**`tools/inkscape-portable/` 是必需项**（约 600 MB）：`.cdr` 转换靠它，程序按 `ROOT/backend/tools/inkscape-portable/inkscape/bin/inkscape.com`
解析，包解压到任意目录都能用。若不想带，可改为在目标机安装 Inkscape，或用环境变量 `HICAD_INKSCAPE` 指定路径。

```powershell
robocopy D:\CODE\HiCAD\backend \\server\share\HiCAD /E /XD src logs .git tools\_scratch
```

### 2.3 启动

在部署包根目录执行：

```bash
node dist/server/server.js --port 8080 --host 0.0.0.0
```

- `--host 0.0.0.0` **必须加**，否则只有服务器本机能访问（默认 `127.0.0.1`）；
- `--open` 是打开本机浏览器，服务器上不要加。

### 2.4 字体（最容易漏，缺了 PDF 会丢文字）

把字体放进部署包的 `fonts/`（源码仓库里是 `backend/fonts/`；程序优先读这里），或用 `HICAD_FONTS="/a;/b"` 指定多个目录。

| 文件 | 必要性 |
|---|---|
| `simfang.ttf` | **必须**（PDF 中文字体）|
| `simsunb.ttf` | 宋体补充 |
| `gbenor.shx` + `gbcbig.shx` | **强烈建议**（工程字 + 中文）|
| `hzfs` `hzdx` `allinonebig` `.shx` | 部分图纸用到 |
| `txt` `romans` `simplex` `italicc` `isocp` `gdt` `.shx` | 缺了自动用 gbenor 代替 |

来源：`E:\AIDemo\CADSee\fonts\`、`C:\Windows\Fonts\`、浩辰/AutoCAD 安装目录 `Fonts\`。
`simsun.ttc` 是字体集合、PDF 无法嵌入，会自动改用仿宋（观感略不同，文字不丢）。

### 2.5 做成服务

```powershell
# Windows
nssm install HiCAD "C:\Program Files\nodejs\node.exe" "D:\HiCAD\dist\server\server.js --port 8080 --host 0.0.0.0"
nssm set HiCAD AppDirectory D:\HiCAD
nssm set HiCAD Start SERVICE_AUTO_START
nssm start HiCAD
```

```ini
# Linux: /etc/systemd/system/hicad.service
[Unit]
Description=HiCAD API
After=network.target

[Service]
WorkingDirectory=/opt/HiCAD
ExecStart=/usr/bin/node dist/server/server.js --port 8080 --host 0.0.0.0
Environment=HICAD_FONTS=/opt/HiCAD/fonts
Restart=always

[Install]
WantedBy=multi-user.target
```

### 2.6 反向代理（建议）

```nginx
location / {
    proxy_pass            http://127.0.0.1:8080;
    client_max_body_size  200m;   # 上传上限，与程序一致
    proxy_read_timeout    300s;   # 大图纸转换慢
    proxy_request_buffering off;
}
```

### 2.7 自检

```bash
curl http://服务器IP:8080/api/health     # 1 服务活着
```
```
http://服务器IP:8080/                     # 2 查看器
http://服务器IP:8080/#/api                 # 3 接口调试页（发给使用者）
```
```bash
curl -X POST "http://服务器IP:8080/api/convert/pdf?filename=a.dwg" \
     -H "Content-Type: application/octet-stream" --data-binary "@a.dwg" -o out.pdf
```

> **安全**：程序没有内置登录，只在**内网**使用，或由反向代理加认证，不要直接暴露公网。

---

## 3. 转 PDF

界面：顶栏 **转换** → 选输入文件（**可多选**）→ 选输出文件夹（**记住上次选择**）→ 开始转换。

```
POST /api/convert/pdf?filename=<文件名>&font=<字体>&inline=1
Content-Type: application/octet-stream
Body: 原始图纸字节

  filename  扩展名决定转换链（.dwg/.dxf/.pdf/.tgz/.cdr/Office…）
  font      auto（默认，跟随图纸）或具体字体，见 GET /api/fonts
  inline    1 = 浏览器内预览，否则下载
```

成功：`200 + application/pdf`；失败：`4xx/5xx + {"error":"原因"}`（`413` 表示超过 200 MB）。

```bash
curl -X POST "http://127.0.0.1:8080/api/convert/pdf?filename=drawing.dwg" \
     --data-binary "@drawing.dwg" -o drawing.pdf

# 整张图改用工程字（笔画）
curl -X POST "http://127.0.0.1:8080/api/convert/pdf?filename=a.dwg&font=gbenor.shx" \
     --data-binary "@a.dwg" -o a.pdf

# 命令行
node backend/dist/server/pdf-cli.js a.dwg [out.pdf] [--font gbenor.shx]
```

其它接口：`GET /api/health`（状态）、`GET /api/fonts`（字体清单）、
`POST /api/convert/{dwg,dxf,gerber,dsn,tgz,office,cdr}`（→ 矢量模型 JSON）。
只有 health / fonts 是 GET，其余是 POST + 原始字节；调试用 `ui/#/api` 接口调试页。

---

## 4. 嵌入网页

```bash
node backend/dist/server/server.js --host 0.0.0.0 --port 8765
```

图纸放 `backend/public/files/`：

```html
<iframe src="http://127.0.0.1:8765/index.html?embed=1&file=/files/a.dwg"
        style="width:100%;height:640px;border:0"></iframe>
```

带 `embed=1` 后可用 `postMessage` 换图：`hicad:load`（`{url}` 或 `{data}`）、
`hicad:fit`、`hicad:setTool`、`hicad:getDoc`。
HTTPS 页面嵌 HTTP 会被拦，建议同域 HTTPS 反向代理。

---

## 5. 支持格式

| 类型 | 格式 |
|---|---|
| CAD | `.dwg` `.dxf` |
| Gerber | `.art` `.gbr` `.ger` |
| 原理图 | `.dsn` `.dsa` |
| 3D | `.stp` `.step` `.igs` `.iges` |
| 文档 | `.pdf` `.png` `.jpg` `.jpeg` `.webp` `.txt` `.md` `.csv` `.log` |
| Office | `.doc` `.docx` `.xls` `.xlsx` `.ppt` `.pptx` |
| 压缩包 | `.zip` `.rar` `.7z` `.tgz` `.tar.gz` |
| 矢量 | `.cdr` |

---

## 6. 功能

- 平移 / 缩放 / 适合窗口，深浅主题；
- **文件名显示在底栏最左侧**（过长省略，悬停显示全名），顶栏只放工具；
- **打开就是「适合」**：图纸载入后整张图框铺满可视区（只留 8 px 边距，`fitView`），窗口尺寸变化
  （托盘恢复、隐藏/显示工具栏）会自动重新适合，直到手动缩放/平移为止；底栏百分比**双击回到 100%**
  （1 图纸单位 = 1 CSS 像素）。1:1 对比脚本用 `?fitpad=100` 复现旧的 100 px 边距（那批 OrCAD 页面
  几何是按它解出来的），`?zoom=1` 可指定初始倍率；
- **滚轮缩放手感**：每档约 9%、以光标为锚点；连续几档只移动“目标倍率”，视图按时间常数
  （`ZOOM_TAU=35 ms`）在对数空间追过去，所以快滚是连续的滑移、停手后约 100 ms 到位，不会像旧版那样
  每档重启一段 8 帧动画（既丢行程又拖尾）。手势期间画布切到 1× 栅格（`setDrawScale`），静止帧再回
  2× —— 这是锐利线宽与 60 fps 的取舍；实体渲染也自适应：静态帧能塞进帧预算就保留真实实体（含文字），
  塞不进就改用世界坐标缓存路径（无文字），阈值由**实测帧耗时**决定（`fullDrawMs`/`forceLod`），
  所以在快 GPU 上文字一直有，在弱机上自动降级；
- 字体下拉：`原字体` 保持图纸样式，或统一替换，**立即生效**并按图纸记忆；
- 多页图纸按**阅读顺序**分页（先左到右，再下一行）；
- 搜索尺寸/文字并定位；单击测量（线=长度、圆=直径、圆弧=半径、两线=角度）；
- **拖拽打开**：把图纸从资源管理器拖进窗口就打开（见 §11.4）；
- **截图反馈**：一键全屏截图，在图上点位置写一句话，提交后随时看处理进度（见 §10）；
- **显示质量与手感**：线宽落在整设备像素、平移/缩放拖的是上一帧位图（见 §11）；
- PDF / 图片 / 文本内嵌预览；
- DWG 内嵌 OLE 对象直接显示：位图与**内嵌 Excel 表格**都渲染成图片，无需 CAD；
- 颜色按 AutoCAD 标准色板还原（含 10–249 索引色）。

### 6.0 Creo 图纸按 CreoView 的样子显示

同一张 Creo 导出的 DWG，Creo View 和 HiCAD 以前看着像两张图，原因不是转换丢了东西，而是**显示规则不同**。
现在查看器按 CreoView 的规则显示，屏幕和导出 PDF 共用一套：

| 规则 | CreoView | HiCAD 现在的做法 |
|---|---|---|
| 背景 | 纯白纸 | 浅色主题就是纯白 `#FFFFFF`（默认浅色，可切深色并记忆） |
| 颜色 | ACI 原色：白线=**黑墨**、青 `#00FFFF`、绿 `#00FF00`、品红… | 转换时同时写入 `paperColor`（见 `palette.paperInk`），浅色主题用它绘制 |
| 文字 | 笔画工程字：西文 `gbenor.shx` + 中文 `gbcbig` | 字体下拉新增 **「CreoView 字体」**；图层名带 `20_ALL_FEATURES` / `51__DRAFT_DIMS`（或整张图都是仿宋样式）的图纸**自动**用它，手动选择过字体的图纸以选择为准 |
| 剖面线 | 45° 图案填充 | `HATCH` 按图案定义（角度/基址/间距）生成平行线，并按边界环奇偶裁剪（岛屿挖空）；实心填充仍是实心多边形 |
| 线宽 | 零件轮廓比标注线粗 | 几何图层（`20_ALL_FEATURES`/`50_ALL_DETAILS`/`*_CHAMFER`…，以及图层 0 上不跨整幅的线）1.5×；标注层（`51__DRAFT_DIMS`/`54_ALL_TABLES`/`55_GTOLS`）与图框（图层 0 上跨整幅的线）1×，剖面线 1×；顶栏「粗线」按钮可整体关掉加粗 |
| 像素 | 单列纯色、无灰边 | 水平/垂直边吸附到半像素中心（并查集保证拐角相连），1px 线落在整列上而不是被拆成两列灰；画布 2× 超采样后下采样 |

相关入口：`backend/src/server/palette.ts`（纸面墨色）、`backend/src/server/dwg.ts`（HATCH 图案化、`creo` 字体模式、`paperColor`）、
`frontend/src/core/engine/`（`penWidth` 线宽规则、`spansSheet` 区分图框与几何、`snapAxis` 半像素吸附、`isCreoDrawing`、
`drawText` 的描边/加粗）、`backend/src/server/pdf.ts`（同样的笔宽规则，`0.45` / `0.675` pt）。

### 6.1 OrCAD `.dsn`（原生解析，不转 PDF）

纯 TypeScript 解析器直接读 `.dsn` 并在查看器里画矢量图，**不需要 Cadence，也不导出 PDF**；
Windows / Linux 同样运行，无 Ghostscript / Acrobat / DLL 依赖。

| 图层 | 内容 |
|---|---|
| 图框 | 页面边框、标题栏框、页内说明文字（含封面的 SHEET / TITLE 表） |
| 导线 | 全部 `WireScalar` 线段，网络名以别名形式解析 |
| 元件 | 设计自带符号库（Cache 流 `LibraryPart`）：线、矩形、圆/椭圆、圆弧、多段线 |
| 引脚 | 引脚线、引脚名、引脚号 |
| 位号 | 元件参考编号（R5、C21…） |
| 网络名 | 导线上的网络标签 |
| 图片 | 页内嵌入位图（框图页 `GraphicBitMapInst` 里的 JPEG/PNG 原图） |
| 标题栏 | 公司 / Title / Rev / Document No. / Size / Department / Designer / Date / Sheet |

- 旋转与镜像按**符号包围盒中心**做顺时针旋转，并**用页内 `T0x10` 引脚实例做真值校验**：
  解析器对每个元件试一遍 8 种「旋转×镜像」，只在与引脚坐标吻合更多时才替换记录里存的值
  （实测修正 33 个元件，引脚吻合率 89% → 94.5%）。
- 中文字符串是 **GBK**（名称是 ASCII），解析器按 GBK 解码，`启动方式`、
  `SPI NOR FLASH 4Byte（容量大于128Mb）` 这类注释能正常显示。
- 标题栏 Company / Department / Designer 取自设计自带的字符串表（Cache 与 Library 流），
  Document No / Rev 取自文件名；Date 是 OrCAD 的自动字段，取**页流里存的修改时间戳**
  （页面设置前两个 u32 是创建/修改的 unix 秒）——Cadence 打印的第 3 页正好是 2026-06-23，
  与该页时间戳一致，而整份设计是之后才改的；没有时间戳时才退回当天。
- 标题栏按 Cadence 打印版式重建：5 个**等高**行（1010 单位 / 5），Rev/Size 与 Designer/Sheet
  两组各有一道竖分隔（距标题栏左边框 +2700 / +2200 单位，按打印件量出），标签与数值用标题栏
  符号里的固定锚点；字面用 Times 衬线体（数值加粗），并按纸面比例做了横向字宽与标定高度校准。
- 图框下边与右边**收在标题栏外角**（Cadence 把标题栏钉在图框右下角），不是纸张矩形；
  框图页的虚线框实测为 0.215" 划、0.072" 空，且 OrCAD **不在角点重新起相**：四条边各自从一个
  不同的相位开始，实测首段分别是上 12 px、右 17 px、下 10 px、左 7 px，按这四段反解相位后
  四条边与打印件逐段对齐。
- 页面大标题（`【BLOCK DIAGRAM】` 这类有文字框的注释）用 TrueType 字体居中画在记录的文字框里；
  字号与横向字宽按打印件标定（标题墨迹 204×17 px → 高度系数 0.626、横向 1.09），
  表格类小字仍用工程字（simplex/gbcbig）。
- 与 Cadence 打印稿的**逐像素比对**有固定流程：`node tools/shot-file.mjs` 抓浅色主题截图 →
  `tools/compare-page.py` 用页面里贴的那张位图做多尺度 NCC，把参考图（`logs/ref/cadence-p3.png`）
  的图框映射到截图上，再做分区差分；`tools/tune-tb.py`（标题栏字号）与 `tools/tune-dash.py`
  （虚线相位）在此之上批量改常数、重启服务、截图、回测，用来标定。
  **截图必须与参考图同分辨率**才能算数：`HICAD_VIEWPORT=1500x977` 时"适合窗口"正好把图框渲染成
  1261×799 px（参考图的栅格，用 `tools/solve-fit.py` 解出来、`tools/frame-width.py` 以亚像素量测），
  `compare-page.py` 检测到 1:1 就直接裁切、不做重采样——否则插值模糊会把细线抹灰、把色差抬高 40%。
  当前第 3 页 1:1 对齐后平均色差 **3.6~4.0/255**（同一张截图换一个整数裁剪相位的实测区间：
  标题栏 27.44~28.62、页标题 9.03~9.21、图框 2.76~5.30、贴图 4.46~5.46）。区间来源是"图框线落在
  哪一行"——渲染端的拟合相位固定在 ~81.3 px，裁剪只能是整数，所以细线的清晰度在两次截图之间会差一行。

  **2026-11-15 复测注意**：在同一次构建上，这台机器现在的截图会稳定地量出 6.5/标题栏 32.8/图框 29.6，
  而不是上表的 4.0/27.4/2.8——帧位置和标题位置与之前实测的编辑完全一致（帧像素坐标不变），
  但取景整体差 2~11 px。也就是说**测量对渲染进程的状态敏感**，比较两次改动时必须同一次运行里各截一张。
  上表仍是参考值；同一构建下必然可复现的只有"两个方案同场对比"的差值，不是绝对值。
  当前差异的逐项归因见下（标题栏 27.4 这组数字来自被笔宽/吸附实验复现过的一致性快照）。
  这已经到浏览器光栅化的地板，逐项验过：
  - **图框笔宽（新，已落地）**：打印件四条纸边都是 **1.00 px 纯黑**（`tools/frame-weight.py`：沿边逐行取墨量，
  四条边均为 255/255），我们是 **2.00 px**（默认笔宽 1.15×1.6）。改走"发丝笔"后实测：图框区 **29.63→21.66**、
  全图 6.50→6.26。做法是 `w: 'hair'`（笔宽 = 默认的 1/3，前端换算 0.383 CSS px）——不能再细：Canvas 里
  小于 1 px 的线只会摊成两行等灰（实测 0.383 → 两行 216 灰），再细只是在撒谎；
  - **线宽的"墨量"实测（`tools/pen-weight.py`，同一像素网格）**：

    | 元素 | Cadence 打印（最暗行 / 两行合计） | 我们（同一版） |
    |---|---|---|
    | 标题栏行线 | 1.00 / 1.00 px | 0.62~0.74 / 0.85~0.98 px |
    | 竖向分隔线 | 0.46 / 0.58 px | 0.28 / 0.46 px |
    | 虚线笔画 | 0.75 / 0.75 px | 0.62 / 1.18 px |

    结论：打印件的行线是**一整行纯黑**（1.00 落在单行），我们是**两行分摊的灰**（0.62+0.27）；总墨量接近，
    差异在分布上——这正是 Canvas 抗锯齿与 GDI 整数像素的差别，改笔宽只会改变"灰的深浅"、改不了"两行分摊"，
    所以不再动（图框那一条是例外：它的总墨量差了整整一倍，才值得改）；
  - **笔宽实验**：打印件的竖笔画是 3 px、我们是 2 px（`tools/title-stroke-test.py`：272 段 vs 283 段
    横向量测，墨量 1144 vs 1001 px），看着像"打印多了一圈笔宽"。于是给文字加了一圈描边
    `pen`（`src/web/app.ts` 的 `e.pen`，新增；扫了 0/0.35/0.5/0.7 四档）——**结果单调变差**：
    页标题 9.21→9.32→9.44→9.65，标题栏 27.44→28.84→29.45→30.86。加墨落在打印件的白底上，
    比"缺墨"更贵，说明差异是**字面本身**而不是笔画粗细，`pen` 已从 OrCAD 路径撤回（能力保留给 DWG）；
  - **文字吸附（新）**：另一个假设是"亚像素落点把字抹灰"，于是把 `drawText` 的落点吸到整设备像素
    （只动原点，字号与横向压缩不动）——**实测同样变差**（标题 10.00→10.16、标题栏 32.65→32.83），
    说明打印件的清晰度不是"落在整数像素"带来的，这条路也已撤回，`drawText` 恢复按世界坐标落点；
  - **贴图 4.46** 是打印管线自己的重采样/app 色调（`tools/pic-tone.py`：对渲染结果再模糊、锐化、
    线性色调校正、以及 11 种 PIL 重采样核全部更差，最近邻 7.21 / BOX 7.66 / 双三次 9.33，本渲染 6.41 最好）；
  - **待修（2026-11-15 新发现，未修）**：标题栏文字整体偏小。同一像素网格实测：公司行 ink 盒
    参考 273x9 px、我们 183x6 px（67%）；`Sheet 3 of 18` 参考 72 px、我们 47 px（65%）。这是
    **字号**算错（`size` 经 `textCapRatio(family)` 折算），不是抗锯齿。因此标题栏 31 这个数里
    大半是尺寸误差，不能算作"光栅化地板"；修好后必须重测这一栏。
  - **标题栏 28.62** 是字形栅格化：8 倍放大对比证明面就是 Times New Roman（字形轮廓一致），    差在 GDI 的整数笔画提示 vs Canvas 灰度抗锯齿——把笔宽改成 1 px 并吸附像素中心（实测 30.74、
    图框反而 5.30→16.08）、加粗/改字号/改字间距都只会更差，已回退；
  - **页标题 9.03**：整串宽度已经和打印件一致（都是 531..734 px，`xScale 1.09`），差在字面——
    打印件是**更窄的粗体 + 较大字距**（BLOCK 只有 60 px，而 Arial Bold 按自然字宽要 77 px），
    本机 20 种粗体全部试过（`tools/title-word-fit.py`、`tools/font-metrics.mjs`：字宽/字距/字面
    逐项搜索），色差挤在 39~45 之间、分不出高下，属证据不足而非没试，故保持现状并记录；
  - **图框的几何**：早先记的"参考图两轴比例不一致（0.1%）"只是算术推断，本轮用 `tools/frame-weight.py`
    逐边量了位置与墨量，没有再支持这条推断（边框位置与纸边重合、四边各 1 px），所以图框区的残差归给
    **笔宽与抗锯齿**（上面第一条已修掉一半），而不是栅格各向异性；
  - 全图亚像素相位已是最优（`tools/phase-sweep.py` 扫 ±0.6 px 的分数位移，0 位移最小）。
- 浅色主题是**纸面预览**：新增 `paperColor`，同一图元在深色主题用屏幕色、浅色主题用纸面黑墨，
  纸张也画成白色块；PDF 导出优先用纸面色。
- 圆弧/椭圆按半径自适应分段（16~128 段），大圆弧不再是折线感明显的 24 段固定值。
- 元件符号的几何按上游参考实现（Werni2A/OpenOrCadParser）的原始记录布局解码：每条基元是
  `类型×2 + 长度 + 4 字节零 + 字段 + 尾部 preamble`，直线的坐标对是 (x, y)。旧版把长度后的
  4 字节零也当成坐标，符号体整体错位（矩形会塌成两条零长度线）。
- 符号内的几何和导线一样是 **1/100 英寸**，绘制时再 ×10 换成页面设置用的 1/1000 英寸；
  之前符号按 1/10 尺寸画，元件只剩一个小方框。
- 页面数据流的 **y 轴向下**（图框、图形实例、导线、元件实例同一套坐标），绘制时统一翻一次；
  之前只翻了图框和图形实例，元件/导线上下颠倒（DESIGN.DSN 第 1 页的 U1 会压住标题栏）。
- 引脚名画在符号体内、引脚号旋转 90° 画在引脚线外侧，与 OrCAD 的打印效果一致。
- 嵌入位图按记录里的**显示矩形原位贴放**（1 px = 1/100 英寸，第 3 页框图即 768×493 px =
  320..1088 × 210..703 图纸单位，与 Cadence 打印位置一致）；记录里没有矩形时才按原始像素尺寸
  一页多图两列成行、让出右下角标题栏区域（第 18 页 2 张，互不重叠）。
- 第 4 页的五张粘贴图**各自缩放**（其中两张非等比），旧判定"矩形宽高必须等于像素尺寸"因此
  把它们全判成"没有矩形"，整页退回重排、与 Capture 版式差很远。矩形其实是
  `四个 i32 角点 + 第 24/28 字节的源像素宽高`，用后者做自校验就能稳确定位（`readBitmapRect`，
  在整条记录前 240 字节内滑动匹配）；按矩形**拉伸**贴放（实体新增 `stretch`，`tools/p4-match.py`
  用多尺度 NCC 在 Capture 截图里反解出五张图的矩形标定）：图1-7 580,100 371×264、
  图1-8 1070,100 315×268、电源拓扑 580,540 886×322、fig2-6 30,50 451×396、fig2-7 50,500 420×443。
- 图形线/框的**笔号**在记录内容 +114（u16）：2 = 粗笔（第 4 页两条分区线，打印约 5 px），
  1/0 = 细线；渲染时粗笔给 `w: 3`。注释文字的颜色在 +27（调色板索引，48 = 设计默认黑、
  8 = 红，第 4 页三个分区标题都是红），浅色主题按存储颜色上墨。
- 带文字框的注释按**等距字距**排（box 宽 / 字符数），所以第 4 页标题读作「S e n s o r」
  「平 台 上 下 电 时 序」；字号取 0.82×盒高（19 单位盒 → 约 13 px）并以墨迹上沿对齐盒顶
  （盒底留给降部）。试过两种更进一步的做法都不划算：整行拉伸到盒宽会让字过粗；
  把汉字拉成方形（Capture 宋体的样子）实测反而更差，故保留工程字自然字宽。
- 贴图四边的一像素灰带：`drawImage` 用双线性采样，矩形边缘会跨到"离纸/白纸"上。客户端改为
  整图按矩形画一遍后，再把四边各用图片自己的首/末行（列）覆盖 0.5 px（`drawFlush`），
  边缘取样就不再来自矩形外；图片内部逐像素不变。
- 第 4 页 1:1 对比：`tools/p4-compare.py`（参考 `logs/ref/orcad-p4.png`；`fitView` 的留白取 98 px 时
  `HICAD_VIEWPORT=1504x981` 的图框正好 1261×799，检测到 1:1 直接裁切不重采样，输出
  `side.png`/`diff.png` 与分区 MAE；帧检测取"四条边围成的最大闭合矩形的**最外**一列"，
  否则细线左右各占两列时会错一像素）。
  当前整页 **7.14/255**：图1-7 7.68、图1-8 5.83、电源拓扑 8.54、fig2-6 9.89、fig2-7 7.48、
  标题栏 27.18、三个红标题 16.5~20.5。标题栏与页 3 的 28 同源（Times 字形栅格化地板），
  红标题的差来自笔画字体 vs Capture 的宋体；贴图区 9~10 是 JPEG 解码器与浏览器采样的差，
  属已知边界。
- 逐页自检（`tools/orcad-dsn-page-audit.mjs`）会把第 1/2/5/6 页标成 `NO_CONTENT`：这几页在
  设计里确实是空页——页流里所有记录列表都是 0 条、页流 748 字节（页 5 只有 0x3d 页设置和空列表），
  Capture 上打开同样是空白纸，不是解析丢失。
- 多行注释（第 7 页的「说明：…」）在记录里是**一个带 CR/LF 的字符串 + 覆盖所有行的文字框**。
  旧解析把 CR/LF 当控制字符否掉，整条注释直接丢失；现在允许这两个字符，渲染时按 Capture 的版式
  排成**字符网格**：每行占盒高/行数，每字占"最长行字数"分之一宽（实体新增 `pitch`/`lineHeight`，
  客户端 `drawTextGrid`）。逐字网格是必须的——按字面自然宽度连排会挤在盒子左端。
- 图形记录 56/57/58 的几何在记录**尾部**（三个 i32 对，坐标按 y, x 存），不在内容开头；
  57 是点划线轮廓框（第 7 页把"可选上件的电容"框起来），Capture 用点划线画，已按点划线还原。
  58（椭圆标注框）**仍未解码**：尾部只有三个角点和颜色，先前的读法其实匹配到了记录的填充字节
  （恒为 0,0-256,256），宁可留空也不画错，已在代码里注明。
- 第 7 页与 Capture 的剩余差距（对齐后约 **11/255**，此前 12.65）——两项都已按参考图实测标定：
  - **笔画粗细**：同一根导线在参考图上的墨水覆盖是 **0.75 px**；我们原来 `lineScale: 1.6`
    实测 1.75 px、`1.0` 是 1.26 px、**`0.65` 正好 0.75 px**，故取 0.65。页 3 也因此变好
    （整页 5.06→4.90，虚线框 5.66→5.18）。
  - **分组框是点划线**：第 7 页把"可选上件电容"围起来的小方框（结构 55）在 Capture 上是
    黑色点划线（实测 dash≈120、gap 40、dot 12、gap 40 图纸单位），不是实线框；现在小尺寸
    方框（小于纸面 40%）按点划线画，图框与封面/版本表这些大方框保持实线。
  - **颜色**见下条：设计里没有任何颜色数据，按 Capture 的对象类配色还原。
- 第 7 页的**颜色**已查清：**设计里没有任何颜色数据** —— 196 条导线记录全是 48（"随层"），
  `Cache`/`Library`/页流/.opj 里没有颜色表（搜 `COLOR` 零命中），记录内也没有 RGB 三元组
  （先前的命中全是记录边界的前导码）。所以 Capture 打印出来的多色是**它自己的对象类配色**：
  导线蓝 `#0000ff`、元件体/引脚暗红 `#800040`、位号/网络名红 `#ff0000`、图框与标题栏黑；
  注释文字各自带调色板索引（"TN1上件…"=绿、"说明"=蓝、"Ethernet 接口防护"=红，本来就读对了）。
  渲染端新增 `PAPER` 表，在页面末尾一次性给没有自带颜色的图元写入 `paperColor`
  （`tools/orcad-palette.py` 用我们的几何投影到参考图取色、量化到 Capture 用的那 16 色）。
- 截图工具注意：`--remote-debugging-port=9333` 被本机 HikLink 客户端占用，CDP 会连到它而不是
  Chrome（表现是"截图为空、页 1/1"）。截图请用专用端口（本次用 9955），并确认端口归属。
- 自检：`npm test`（含 8 项解析器断言）、`node tools/orcad-dsn-probe.mjs "<某个.dsn>"`（逐页结构校验）、
  `node tools/orcad-dsn-coverage.mjs`（元件/符号覆盖率）、`node tools/orcad-dsn-transform-check.mjs`
  （旋转镜像修正量）、`node tools/orcad-dsn-page-leftovers.mjs`（页流残留与 T0x34 统计）、
  `node tools/orcad-dsn-page-audit.mjs "<某个.dsn>"`（逐页内容是否越界/为空/缩成一角）、
  `node tools/orcad-dsn-connectivity.mjs "<某个.dsn>"`（导线端点有多少落在元件引脚上，
  与坐标方向无关，用来验证符号几何和元件摆放）。
  中间产物脚本都在 `tools/orcad-dsn-*.mjs`，便于复查。

### 6.1.1 颜色、图框刻度与标题栏按 Capture 自身的规定（2026-11-23）

第 3/4/7 页的配色和标题栏几何是从一两张 Cadence 打印稿反推的（`tools/orcad-palette.py`
从参考图取色、标题栏行列按 15200x9700 实测）。同一份代码套到第 8–18 页就整体偏了。现在凡是
Capture 自己写下来的规定，一律改为从这些规定读取，并用独立脚本复核：

| 规定 | 来源（可复查） | 落地位置 |
|---|---|---|
| 对象类配色 | `Capture.ini` 的 `[Default Colors]`（导线 `#800040`、元件体/矩形 `#0000ff`、引脚 `#ff0000`、引脚名 `#004080`、引脚号黑、位号/值 `#000080`、网络名/离页符红、注释与标题栏黑、网格 `#c0c0c0`） | `render.ts` 的 `PAPER` / `PIN_NAME_INK` / `PIN_NUMBER_INK`；`python tools/orcad-colors.py` 打印整张表 |
| 符号与导线的笔宽/线型 | 同上，`[Part]` / `[Page]` 的 `Line Width=f_width=1_style=SOLID`（记下 "1" 的含义与本机 600 dpi 打印设置有关，未武断换算） | 记录在案，渲染沿用 `lineScale` |
| 图框刻度（参考） | 页面设置自身：`horizontalCount`/`verticalCount`（5×4）、`horizontalWidth`/`verticalWidth`（100 单位）、`horizontalChar`/`verticalChar`；`[Design Template]` 的 `Grid Ref ...` 与 `ANSI Grid Refs=True` 说明数字在前、字母在后 | `page.ts` 现在解出这些字段，`render.ts` 按框内几何画刻度线、分隔线与 1..5 / A..D 字母（Capture 的 `TitleBlock0` 符号里正是 `"1".."5"` 与 `"A".."D"` 两组 caption） |
| 标题栏字段锚点 | `capsym.olb` 的 `symbols\TitleBlock0` / `TitleBlock1`：Title / Document No. / Department / Date 在 x=20，Rev / Size / Designer / Sheet 在 x=114，行距 16 单位 | `render.ts` 的 `AXIS` 表；`node tools/ole-stream-hex.mjs <olb> "Symbols\TitleBlock1"` 可看原字节 |

**仍未做到的（如实记录，`stats.byType` 里会报数）**：

- `unplaced-label`（本设计 493 个 = 全局标签 + 离页符 + 层级端口）：记录里已经读出 `dbId、x、y、
  颜色、旋转、符号名`（例如 `OFFPAGELEFT-L` 引用的库符号），但**标签的文字不在这条记录里**
  ——记录以两个 `0x27` 的 SymbolDisplayProp 结束（`node tools/orcad-label-text.mjs` 可复现），
  外形则来自 `CAPSYM.OLB` 的库符号；该 `.dsn` 的 Cache 只留了对该库的引用行（`capsym` 里的
  `TitleBlock0` 等是库式容器，以 `0x40` 开头，现在的读取器还不解）。宁可不画，也不画错的五边形
  或者把符号名当网络名画上去。
- `title-block-rules-missing`（18 页）：标题栏的行线与两条竖分隔线属于标题栏符号，同上未解；
  字段文字已经按符号锚点画出。
- 第 8–18 页目前没有 Capture 侧的打印件/PDF 参照可做逐像素对照。本机 Capture 的自动化接口
  （`Capture.Application`）只注册了 TypeLib 与 ProgID 名，没有 `LocalServer32`，`CoCreateInstance`
  取不到实例；`File > Print` 在 16.6 里不再弹对话框直接送打印机。已备好拿到参照后的完整链路：
  `python tools/orcad-page-render.py <页> out.png [--no-text]`（不经浏览器的整页栅格）→
  `python tools/orcad-compare-ref.py <页> ref.pdf`（PDFium 栅格、按图框对齐、分区 MAE/IoU、
  最大差异块定位与 side/diff 图）。
- 记录里没有显示矩形、需要回落排版的图纸：公制（`isMetric`，页面尺寸按 1/1000 mm 存）的嵌入位图
  按 1 px = 26.46 个图纸单位贴放，英制图纸才是 100/96。
- 性能：18 页约 220 ms，输出约 11.6k 图元。

### 6.1.2 最终交付说明（OrCAD `.dsn` 与 Capture 打印稿的 1:1 对比）

本节是本轮工作的验收说明：**做了什么、凭什么说做对了、还差什么**。此前的逐轮记录已合并到这里。

#### 一、交付物

| 交付物 | 位置 |
|---|---|
| 18 页导出 PDF（A4 横向，与打印稿同页型） | `logs/ref/FINAL.pdf` |
| 并排对比证据图（第 5 / 13 / 8 页） | `logs/ref/cmp/FINAL-evidence.png` |
| 18 页量化对比报告 | `python tools/orcad-compare-pdf.py --pdf logs/ref/FINAL.pdf --pages 1-18` |
| 全部诊断工具（见第六节） | `tools/` |

`npm run build` 通过，`npm test` 8 项断言通过；源文件 `DS-2J0K4 REV1.0.DSN` **全程未被修改**
（LastWriteTime 保持 `2026-10-26 13:51:03`）。

#### 二、本次完成的修正（逐项含依据）

| # | 修正 | 依据 / 验证 |
|---|---|---|
| 1 | 旋转与镜像中心改为**符号原点**（原为包围盒中心） | 554 个多引脚元件统计：原点 **548/554** 精确吻合，包围盒 367/554，平均误差 49→3.9 单位 |
| 2 | 图框改为**纸边**（原绑标题栏，每页小约 1.5%） | 参照实测图框在 x 0/15196、y 0/9693 |
| 3 | 刻度带重写并放到**正确的边**（底边 5 格 / 右边 4 格） | `tools/frame-band.py` 双向测量 |
| 4 | 刻度带**字母方向修正**（A 底 → D 顶） | 参照该处为 "A"，原实现是 "D" |
| 5 | 刻度带字母**按参照拟合**（x 内移 183、阶梯 A=0.2257H / D=0.8805H、字高 46） | 与参照文字层差 **<30 单位**；注意参照字母**不在单元格中心**（阶梯 2117 vs 单元格 2425） |
| 6 | 标题栏排版重写 + `BASELINE_SHARE` 0.26→**0.60**（字形居中，不再压线） | 并排图确认；块区 MAE 18.17→17.28 |
| 7 | 标题栏**锚定到刻度带内线**（原比内线高 90 单位） | **16/18 页改善**；规则线差 1–3 px |
| 8 | 注释文字**下移 120 单位**（原按墨迹顶部锚定，丢掉 em 升部余量） | **15/18 页改善、无一变差** |
| 9 | 导出页 **A3→A4 横向**、边距 **8→2 mm** | 裁切尺寸 我们 1731×1106 / 参照 1734×1106（差 3 px），**重采样链路消失** |
| 10 | **DrawnInstance（结构 12）**的 71 条引脚名解码并绘制 | 内容为真（参照文字层有同名）；代价 +0.25 MAE，`DRAW_DRAWN_TEXT` 可关 |

**第 9 项是方法论上的关键**：导出页原来比打印稿大 √2（A3 vs A4），所有对比都要把参照重采样到我们的尺寸，
而重采样会随任何改动漂移——这是早期"同一改动在不同版本方向相反"的根源。修正后所有数值才是 1:1 的。

#### 三、18 页 1:1 验收基线

| 页 | MAE | 页 | MAE |
|---|---|---|---|
| **5、6** | **2.83** | 12 | 7.95 |
| 13 | 6.33 | 17 | 8.10 |
| 14 | 7.04 | 9 | 8.38 |
| 10 | 10.32 | 3 | 10.39 |
| 15 | 10.65 | 1 | 12.64 |
| 18 | 13.19 | 7 | 13.49 |
| 2 | 13.79 | 16 | 13.80 |
| 11 | 15.19 | 8 | 16.47 |
| 4 | 18.30 | — | — |

墨迹覆盖率接近度（我们 / 参照）：第 5 页 1.14% / 1.23%（93%）；第 8 页 7.31% / 10.86%（67%）。
第 8 页差距主要来自缺失的 493 个标签（见第五节）。

#### 四、已知限制（均已量化，未修正）

| 限制 | 量化 | 为什么没改 |
|---|---|---|
| **中文注释字高偏小** | 参照 93–143 单位，我们 32–58（小 2.5–2.9 倍，比例一致）。GBK 解码本身正确，实体带 285–824 条笔画 | 放大到 1.0 让 18 页**全部变差**（13: 6.33→6.61、7: 13.49→14.26）。我们的注释按记录逐条摆放，放大即互相重叠；Capture 用逐字符定位 |
| **底部刻度带数字位置** | 参照归一化位置 0.097/0.282/0.467/0.651/0.836（第 10 页，间距 0.1848），我们 0.1/0.3/0.5/0.7/0.9；最差偏右约 1293 单位 | 间距每页不同（第 16 页 0.1925），不等于 `width/cols`、到标题栏本边缘、扣除右带三者中任一个；两页样本不足以定公式，拟合会造成其余页变差 |
| **第 4 页位图** | 该页有 5 个 `GraphicBitMapInst`（内嵌 PNG，64–69 KB/张） | 按用户要求不渲染这部分 |
| **第 4 页残留** | 红表头位置：参照 0.353–0.372、我们 0.343–0.362；更靠下的红元素差异增至 0.026 图高（纵向约大 1.6%，随深度线性增大） | 属该页表格的内部尺度问题，需单独解其行高来源 |

#### 五、待外部数据的两项（项 1 / 项 3）

**项 1（493 个标签）一半已解决，另一半确认不可解。**

已解决——**网络名可以拿到**：导线记录的 `id` 字段就是网络 dbId（`0x0113` 标记），`readWire()` 一直在读它。
页 8 **274/363 条导线**解析出 71 个网络名；`page.nets` 提供 76 条。

```
d9 5c 11 01   导线自己的 dbId (0x0111)
aa 0f 13 01   id = 0x01130faa -> page.nets 里的 SOC_1V8
30 00 00 00
55 01 00 00 x1   ae 01 00 00 y1   37 01 00 00 x2   ae 01 00 00 y2
```

不可解——**标签的锚点**。**14 条独立路径全部否定**：

| # | 尝试 | 结果 |
|---|---|---|
| 1 | 标签记录前 40 字节含网络 id | 3/30，巧合 |
| 2 | 标签与表按顺序对应 | 36%（随机水平） |
| 3 | 记录体内任意位置含 u16 表 id | 4/80，全在 +0 偏移 |
| 4 | 属性 id 与名字 id 共现 | 判据被 `0x0113` 自身污染 |
| 5 | 关联表在 `Library` 流 | 有名字，无 `0x0113`、无标签 dbId |
| 6 | 标签 dbId 在页流二次出现 | 0/24 |
| 7 | 记录内含 u32 网络 id / 名字字符串 | 0/106、0/106 |
| 8 | 标签在 `placedInstances` 里 | 页 8 的 13 种符号无任何 OFF/FLAG/VCC/PORT |
| 9 | 两个 i16 落在导线端点（2574 个真实端点） | 26/106，偏移分散 = 噪声 |
| 10 | 轮廓中心落点 + **随机基准对照** | **低于随机**（容差 20：23/106 vs 期望 45/106） |
| 11 | 页流里存在未认领的记录类型 | 19 种类型**全部有主**；112 条 type 0x3d 是注释文字（仅 8 条含网络名） |
| 12 | 「悬空线端」规则选出 109 vs 打印稿 106 | 端点处裁图检查 **48% 是空白**（60 样本 29 空白；页 13 为 7/8）→ 吻合是巧合 |
| 13 | **逆推法**：参照文字层 101 个网络名 ↔ 726 个导线端点 | 仅 **5%** 在 120 单位内（中位 553），最近端点名字仅 8% 一致 → 标签不在端点上 |
| 14 | `Views\MAIN\Hierarchy\Hierarchy`（唯一引用标签 dbId 的外部结构，52/87） | 三表（356 名字 / 176 网络 / 280 标签）之间**无交叉引用**；网络 id 与全部 18 页的 303 个网络 id **0/176** 匹配 |

**项 3（元件属性值）**：`33` 在打印稿上真实存在（4 处、距 RM787 约 300 单位、字高 **50.3 单位**），
但 `RM787` 的记录（469 字节）内无该字符串；全偏移 u16/u32 搜索唯一命中 +123，其分布为
`132:32 / 33:20 / 128:8`（颜色码）；不在 76 条网络名内。`CIS\VariantStore\BOM\...\BOMPartData`
只有偏移数字、无元件值。

**要完成这两项需要 OrCAD 侧导出物**：网表（`.NET`）或含 Value/Footprint 的元件清单 CSV。
绘制规格已全部量好待用：旗标 75×10 单位、值字高 50.3 单位、值偏移约 300 单位、网络名来源已通。

#### 六、复验命令（约一分钟）

验证脚本**不在本仓库**，在 `E:\HiCAD-devtools\`（它的 `dist`、`logs` 是指回本仓库的目录联接）。本仓库
`backend/tools/` 里 `office2pdf.vbs` 是产品需要的（Office 转 PDF 运行时调用），其余是开发期探针
（在仓库根目录运行 `node backend/tools/<脚本>.mjs`）；后端自测
`backend/tests/orcad-dsn.test.mjs` 已接进 `npm test`。

```powershell
cd E:\HiCAD; npm run build && npm test          # 构建 + 8 项断言

# 完整 18 页对比（先导出）
cd E:\HiCAD-devtools
python tools\hicad-export-pdf.py "E:\DWG测试数据\16.DSN\DS-2J0K4 REV1.0.DSN" logs/ref/check.pdf
python tools\orcad-compare-pdf.py --pdf logs/ref/check.pdf --pages 1-18

# 并排证据图
python tools\evidence-sheet.py --pages 5,13,8 --ours logs/ref/check.pdf
```

依赖：`python -m pip install pypdfium2 pillow numpy`；目录说明见 `E:\HiCAD-devtools\README.md`。

单项诊断工具（全部在 `E:\HiCAD-devtools\tools\`）：

| 工具 | 查什么 |
|---|---|
| `tb-layout-bench.py` | 标题栏块区快速对比（**不含 bold**，粗细类改动必须用 PDF 验收） |
| `tb-text-height.py` | 标题栏单元格墨迹高度与规则线位置 |
| `frame-band.py` | 刻度带刻度数 / 间距 / 字高 |
| `text-diff.py` / `text-diff2.py` | 两个 PDF 的文字层对比（受分段差异影响，仅作参考） |
| `missing-ink.py` / `diff-regions.py` | 缺失墨迹的分布 / 分区占比 |
| `drawn-enum.mjs` | DrawnInstance 内 293 条嵌套记录的类型枚举 |
| `centre-convention.mjs` | 旋转中心约定的统计验证（548/554） |
| `label-vs-ends.py` | 标签位置 ↔ 导线端点（当前输出 5% / 8%，即项 1 的否定证据） |
| `hierarchy-join.mjs` | 层级流三表交叉引用检验（输出 0/280、0/176） |
| `flag-geometry.py` | 在标签端点上量参照墨迹（页 8 太密，无法隔离） |

#### 七、指标口径（重要，避免误判）

1. **`npm test` 不覆盖标题栏 / 图框 / 导出**——这三处曾静默回归过，必须用 18 页 PDF 对比；
2. **MAE 由笔画对齐主导，不只看字号**：放大字形通常让 MAE 变差（实测 0.30→0.34 字号使第 5 页 2.87→2.92）；
3. **只有当裁切尺寸两边相差 ≤3 px 时数值才可信**：早期 A3/A4 不一致时，重采样让指标随改动漂移；
4. **并排图（`evidence-sheet.py`）始终比 MAE 更有信息量**——它会直接暴露"内容缺失"与"位置偏移"的区别；
5. 本会话中因依赖单一指标而做出、后来被推翻的改动有三处（字号 335、放大注释、悬空线端规则），
   均已在代码注释中记录原因。

### 6.1.2 每一条结论怎么复查（2026-11-23）

下面这张表是“证据→命令”的对照（多为历史存档，当时的脚本大多已删或在 `E:\HiCAD-devtools\`）。
**只有这一列里的命令能作为证据**：当时的 `tools/` 里另有大量
`orcad-dsn-*.mjs`、`orcad-label-*.mjs` 是当时的试错探针（例如 `orcad-empty-texts.py` 用
`anchor±400` 判“文字是否落地”、`orcad-titleblock-audit.py` 用旧签名调 `readTitleBlockBox`），
它们曾给出**假的负面结论**，现已删除；其余探针保留只为查字节，不要拿它们的输出当验收结果。

| 结论 | 复查命令 | 判据（应看到什么） |
|---|---|---|
| 对象配色取自 Capture | `python tools/orcad-colors.py` | 打印 `[Default Colors]` 全表及出处 `Capture.ini` |
| 标题栏框与行线基准 | `python tools/tb-verify.py "<设计.dsn>" --pages 1-18` | 18/18 页有框；每页 1 外框 + 6 线 + 18 文本；第 7/11/15 页的 3~5 单位偏移是设计自带 |
| 标题栏原始字段 | `python tools/tb-debug.py "<设计.dsn>"`、`python tools/orcad-titleblock-raw.py ...` | 逐页 `x1,y1,w,h` 与三条判定全为 True |
| 图框四边位置 | `python tools/orcad-frame-metrics.py --pages 8-18` | 同图幅页的四边数值一致（15200×9700 → x=14900、y=9410/9510） |
| 注释文字是否画出 | `python tools/orcad-text-coverage.py "<设计.dsn>" --pages 7-18` | `missing-in-drawing` 全为 0（内容比对，不看坐标） |
| 元件引脚引线是否画出 | `python tools/orcad-pin-coverage.py "<设计.dsn>" --pages 8-18` → `python tools/orcad-part-gaps.py ...` | 引线覆盖率，以及“无引线元件里，符号缺失 vs 符号存在”的拆分（2026-11-23 实测：符号存在但无引线 = 0） |
| 导出 PDF 的纸面/注释 | `python tools/hicad-export-pdf.py <入> <出.pdf>` → `python tools/pdf-page-audit.py <出.pdf> <页> --box ...` | 整页深色 <2%、白色 >90%；注释框内墨迹约 3~6%（修复前是 72% 深色、框内 100% 黑） |
| 整页渲染（不经浏览器） | `python tools/orcad-page-render.py <页> out.png --bg light --no-grid` | 白底整页图，用于逐块比对 |
| 导线/引脚连通 | `python tools/orcad-connectivity-diag.py --pages 8-18` | 8–18 页 floating 为 0% |
| 逐页像素对比（**待参照**） | `python tools/orcad-compare-pages.py <ref.pdf 或 ref.png> --pages 8-18` | 每页 MAE / >60 比例 / 墨迹覆盖率 / 最大差异块 + side、diff 图 |
| 解析器回归 | `npm test` | 8 项断言 PASS（**注意：它不覆盖标题栏/图框/导出**） |

**导出用哪条命令（重要，两条路径结果不同）**：

| 命令 | 输出 | 用途 |
|---|---|---|
| `POST /api/convert/pdf`，即 `python tools/hicad-export-pdf.py <入> <出.pdf>` | **18 页图纸**（A3 横向，约 9.1 MB） | 与 Capture 打印稿逐页比对、验收 |
| `node backend/dist/server/pdf-cli.js <入> <出.pdf>` | **25 页摘要**（约 69 KB，全局统计/位号总览） | 只是汇总，**不能拿来当图纸参照** |

2026-11-23 实测：对同一个 `.dsn`，前者出 18 页图纸、后者出 25 页摘要。做像素对比必须用前者，
否则会拿摘要页去比图纸页，得到一堆无意义的差异。

**`npm test` 覆盖不到的地方**：标题栏、图框、导出 PDF 的回归都发生过（`readTitleBlockBox` 改签名后
18 页全空、导出时纸面多边形把整页涂黑），`npm test` 当时仍 PASS。改动这几处必须跑上表里对应的
工具，不能只看 `npm test`。

---

## 7. 已知限制

- `ACAD_TABLE`（明细栏）不解析，建议在 CAD 里 `EXPLODE` 后保存；
- `.prt` / `.asm` / `.drw` / `.pvs` 需 Creo，当前不解析；
- ODB++ 支持焊盘/走线/位号/丝印/钻孔/外框，曲面与负片层不完整；
- Gerber 的 SR / AB / 负片暂未处理；`.cdr` 依赖 Inkscape；
- OrCAD `.dsn` 直接矢量解析并查看（不需要 Cadence，也不需要先转 PDF）：18 页约 190~250 ms、
  输出约 11.8k 图元，导线 / 元件符号 / 引脚 / 网络标签 / 图框 / 标题栏 / 内嵌位图都按原坐标绘制；
- OrCAD `.dsn` 的已知边界：标题栏的 `Date` 取页流里的修改时间戳（见上），因此与历史打印稿对比时
  日期一致，但页面若从未写入时间戳则退回当天；
  少数元件引用的符号定义不在该 `.dsn` 的 Cache 里（实测 608 个元件中 26 个），
  这类元件只画引脚与位号；
  **`DrawnInstance`（结构 12）已解码**：全设计 1 个（第 8 页的大芯片），其 142 条 Text 记录即 71 个
  引脚名，已绘制（`DRAW_DRAWN_TEXT`，代价 +0.25 MAE 见 6.1.2）；
  **全局标签 / 离页连接符 / 层级端口**（493 个）：网络名已可从**导线**取到（导线记录的 `id` 字段即网络
  dbId，页 8 有 274/363 条导线可解析），但标签自身的**锚点与旗标外形**经 14 条路径确认不在文件的可解码
  结构中，故默认不绘制（`DRAW_NET_NAMES`），详见 6.1.2 第五节；
  同样的原因使**元件属性值**（如电阻 `33`）无法绘制——它不在元件记录里，需要 OrCAD 侧导出物；
  **标题栏的行线与两条竖分隔线**仍取决于尚未解码的标题栏符号容器（`title-block-rules-missing`）；
  `Page Name_auto` 这类未解析变量按存储值原样显示（有空格，不再改写为下划线）；
- Office 走 `wscript.exe`（仅 Windows）；`.cdr` 需要 Inkscape（Windows 安装路径与 Linux 的
  `/usr/bin/inkscape`、`/snap/bin/inkscape` 都已在候选里）；启动器 `launcher.ts`（浏览器应用窗口）
  仅 Windows，Linux 上用 `node dist/server/server.js --port 8080 --host 0.0.0.0` 起服务（部署包根目录即 `backend/`）。

### 7.1 Linux 支持现状

代码路径已按跨平台处理：依赖里**没有任何原生扩展**（全部纯 JS + WASM），字体与 Inkscape 的
Windows 路径只是候选列表（`existsSync` 不存在就跳过），并补了 Linux 侧候选：

| 类别 | Linux 候选 |
|---|---|
| SHX/TTF 字体 | `/usr/share/fonts`、`/usr/share/fonts/truetype`、`/usr/local/share/fonts`，另可用 `HICAD_FONTS`（Linux 下冒号分隔）指定 |
| CJK 轮廓字体（PDF） | `wqy-zenhei`、`NotoSansCJK-Regular` 的常见安装路径 |
| CDR 转换 | `/usr/bin/inkscape`、`/usr/local/bin/inkscape`、`/snap/bin/inkscape` |

**注意：以上是代码层面的准备，尚未在真实 Linux 上跑过。**本机验证被环境阻塞（Docker Desktop
守护进程不稳定、WSL 新增发行版被网络重置 `WININET_E_CONNECTION_RESET` 挡住）。
在 Linux 机器上一条命令即可验证：

```bash
cd backend && npm ci --omit=dev && node dist/server/server.js --port 8080 --host 0.0.0.0
# 另开终端
curl -s -X POST --data-binary @设计.dsn http://127.0.0.1:8080/api/convert/dsn | head -c 200
node tools/orcad-dsn-probe.mjs /path/to/设计.dsn
```

---

## 8. 目录结构

```
HiCAD/
├── package.json            编排脚本（build / test / start，转发到 backend 与 frontend）
├── backend/                后端（同时是部署包）
│   ├── package.json        服务端依赖与脚本
│   ├── tsconfig.json       后端编译配置（输出到 backend/dist）
│   ├── src/
│   │   ├── server/         后端（Node 服务）
│   │   │   ├── server.ts       HTTP 服务与全部接口
│   │   │   ├── launcher.ts     启动器（双击 / 文件关联）
│   │   │   ├── pdf-cli.ts      命令行导出
│   │   │   ├── paths.ts        应用根路径与 WASM 路径（统一入口）
│   │   │   ├── dwg.ts          DWG 解析（LibreDWG WASM）
│   │   │   ├── frames.ts       图框识别与分页
│   │   │   ├── palette.ts      AutoCAD ACI 色板
│   │   │   ├── matrix.ts       仿射变换与圆弧插值
│   │   │   ├── pdf.ts          模型 → 矢量 PDF
│   │   │   ├── fonts.ts        SHX 笔画字体与字体清单
│   │   │   ├── dxf.ts gerber.ts orcad.ts odb.ts
│   │   │   ├── office.ts cdr.ts archive.ts
│   │   │   └── ole.ts bmp.ts png.ts raster.ts xlsx.ts   内嵌对象与图片
│   │   └── shared/
│   │       └── core.ts         文档模型（前后端共用，前端经 @shared 引入）
│   ├── public/             静态资源（服务端托管）
│   │   ├── index.html      入口页（跳转到根路径 /）
│   │   ├── assets/         图标等
│   │   ├── vendor/         three.js / OCCT 运行时
│   │   └── files/          放图纸，供 /files/xxx 访问（不进仓库）
│   ├── dist/               构建产物（npm run build 生成）
│   │   ├── server/         后端编译结果
│   │   ├── shared/         共用模块编译结果
│   │   └── ui/             前端编译结果（Vue SPA）
│   ├── fonts/              字体（部署或本地放这里）
│   ├── resources/          图标等品牌资源
│   ├── scripts/            启动器与文件关联（HiCAD.vbs / HiCAD.cmd / 注册 / 取消 / 重启）
│   └── tools/              运行时工具（office2pdf.vbs、可选 Inkscape 便携版）+ 开发期验证探针
├── frontend/               前端（Vue 3 + Vite 独立工程）
│   ├── src/
│   │   ├── App.vue         应用根（只放 <router-view>）
│   │   ├── router/         视图路由
│   │   ├── layouts/        布局外壳（ViewerLayout）
│   │   ├── views/          页面（ViewerView）
│   │   ├── components/     视图组件
│   │   ├── composables/    组合层
│   │   ├── stores/         Pinia 状态
│   │   ├── core/           纯逻辑层（禁止 import vue/pinia）
│   │   └── api/            宿主 API 客户端
│   ├── tests/              vitest 单测
│   ├── index.html
│   └── vite.config.ts
└── README.md
```

服务端一次起两个根（都相对应用根，即 `backend/`）：

| 参数 | 默认 | 说明 |
|---|---|---|
| `--dir` | `dist` | 构建产物（`backend/dist`，编译后的 JS 与 UI）|
| `--public` | `public` | 静态资源（`backend/public`，页面、样式、vendor）|

请求先查 `dist/`，找不到再查 `public/`，所以页面里既能引用 `ui/...`（构建产物）也能引用 `vendor/three.module.js`（静态）。

```bash
npm run dev     # 开发：后端 8081 + 前端 8080（Vite 代理 /api → 8081）
npm run build   # 编译两端 → backend/dist/server · backend/dist/ui · backend/dist/shared
npm test        # 编译 + 单元测试
```

### 8.1 源码里的中文别用 PowerShell 往返

`backend/src/`、`frontend/src/`、`tools/` 里的注释和界面文字是 UTF-8 中文。Windows PowerShell 5.1 的
`Get-Content -Raw … | Set-Content` 会按 **ANSI（GBK）** 重写整个文件：中文变乱码，紧跟中文的
引号甚至会被吞掉，文件静默损坏（`tsc` 才报 `Unterminated string literal`）。改这些文件请用编辑器
或 `edit`/`write` 工具；`> file` 重定向同样是 UTF-16，取 `git show` 的内容请走二进制管道。

出了事用扫描器定位（只认 GBK 乱码的特征字；整份源码列中文行用 `tools/list-cjk.py`）：

```bash
python tools/scan-mojibake.py      # 列出被误编码的行；命中 0 才算干净
python tools/list-cjk.py backend/src       # 逐行列出含中文的源码行，肉眼复核
```

### 8.2 1:1 对比脚本

粗对靠 `tools/shot-file.mjs`（截图）+ `tools/compare-page.py`（对齐、分区色差），细节靠
`tools/phase-sweep.py`（亚像素相位）、`tools/pic-tone.py`（位图色调/滤波方向）、
`tools/pic-filter.py`（逐一试重采样核）、`tools/tune-tb.py` / `tools/tune-dash.py`（参数扫描）、
`tools/title-word-fit.py` / `tools/font-metrics.mjs`（页标题字面与字距拟合）。
截图脚本会先把页号退到第 1 页再前进，保证每张截图都从第 1 页开始。

第 4 页（5 张粘贴图、没有位图可做 NCC 锚点）另有两个脚本：`tools/p4-match.py` 先在 Capture 截图
里用墨迹掩膜的余弦相似度多尺度定位五张图、反解它们的显示矩形（标定用）；`tools/p4-compare.py`
做 1:1 分区色差（帧检测用"四条边围成最大闭合矩形"而不是"最长横线"，否则会选中工具栏分隔线），
截图取 `HICAD_VIEWPORT=1510x985`，图框正好 1261×799 时直接裁切。

没有 Cadence 打印件可对的页，用**结构审计**兜底：`python tools/page-audit.py "<文件.dsn>"`
逐页核对纸张尺寸、标题栏字段、是否有几何跑到纸外，多页一起看用
`python tools/montage.py out.png a.png b.png …` 拼成一张。

### 8.3 与 CreoView 截图做 1:1 对比（DWG）

CreoView 的截图是按毫米等比例的，所以先把两边的像素/mm 对齐再比，不然看到的多半是缩放差：

```powershell
# 1) 在和你截图同样的像素/mm 下，渲染图纸的同一个窗口（以像素为单位给剪辑框）
$env:HICAD_URL='http://127.0.0.1:7899'
node tools/world-shot.mjs "E:\DWG测试数据\01.dwg\DA-13-004449 段爱英正负缺.dwg" logs\cmp.png `
     132.3 269.7 2.29 696 705 light 1400x1200      # cx cy px/mm 宽 高 light 视口
```

| 脚本 | 用途 |
|---|---|
| `tools/world-shot.mjs` | 按世界坐标 + 像素/mm 精确渲染指定窗口（可 `HICAD_FONT=creo` 指定字体） |
| `tools/snap-diff.mjs` | 同一页渲染两次（半像素吸附 开/关），量化吸附对已有对齐的影响；`?nosnap=1` 单独关吸附 |
| `tools/win-probe.ps1` | 读回窗口真实几何（`-Action minimize|maximize|state`），验证自绘窗口按钮是否真的生效 |
| `tools/zoom-check.mjs` / `tools/zoom-notches.mjs` | 量缩放手感：打开是否「适合」、一档滚轮的实际步长与缓动帧数、连续多档是否累加、「适合」后的百分比 |
| `tools/zoom-smooth.mjs` | 量滚轮/拖拽的帧间隔（avg/max/超 20 ms 占比）与停手后的收敛时间，`HICAD_REAL=1` 用真实窗口（硬件 GPU）量，`HICAD_SHOT=` 存动画中的帧；页面带 `?debug=1` 时脚本还能读回实体数/帧耗时（`window.HiCADDebug`） |
| `tools/perf-wheel.mjs` | 对一次滚轮手势做 CPU 采样，把帧耗时归到具体函数（`fillText`、`snapAxis`…）而不是靠猜 |
| `tools/layout-probe.mjs` | 数值化布局探针：读回标题栏按钮与底栏各项的坐标/尺寸，查出按钮被遮挡这类“看得见但点不到”的问题 |
| `tools/icon-render.mjs` / `tools/icon-ico.py` | 把图标 SVG 按每档像素直接栅格化（CDP + clip，避开系统 DPI 的裁剪），再打包成多尺寸 `.ico`；改图标只用这两条命令 |
| `tools/analyze-doc.py` | 统计转换结果：实体/图层/颜色/包围盒，找图框与伸出的实体的世界坐标 |
| `tools/crop-ab.py` | 一张上下拼接的对比图，按上下两半的 y 偏移裁同一块区域，放大比较 |
| `tools/ink-metric.py` | 墨量（`Σ(1−亮度)`）与单条线的像素剖面：判断 1px 线是实心还是被拆成两列半灰 |
| `tools/audit-hatch.mjs` | 逐张图纸统计剖面线段数、颜色、角度、长度中位数（改剖面逻辑后用） |
| `tools/probe-hatch.mjs` / `probe-hatch2.mjs` | 直接读 DWG 看 HATCH 的图案定义、边界边类型，确认图案角度是否已预旋转 |

对齐方法：在两张图上各找同一根图框线（例如外框左边线的像素列），
`偏移 = 我们的列 − CreoView 的列`；比例 `= 两条已知相距 100mm 的线在图上的像素数之比`。
先修比例再修偏移，最后才比文字与线宽的细节。

## 9. 交互与性能（2026-11 重构）

### 9.1 窗口（最小化 / 关闭 / 最大化）

| 操作 | 之前 | 现在 |
|---|---|---|
| 最小化 | 每点一次都新起 PowerShell（约 0.3-0.8 s）窗口才隐藏 | 启动时预热的常驻 agent，系统调用 14-64 ms |
| 关闭 | 页面 beacon → 宿主 2 s 轮询才处理，`server.close()` 又等 keep-alive 连接，实测 2-5 s | 收到请求立即处理 + `closeAllConnections()` + 700 ms 兜底，实测 151 ms |
| 最大化 | 每个 resize 事件同步整图重绘（大图纸 40-90 ms/帧） | resize 期间由浏览器直接拉伸旧位图（GPU），停手 80 ms 后只重绘一次 |
| 托盘最小化 | Chrome 判定窗口被遮挡 → 冻结渲染进程 → 心跳断 → 10 分钟后宿主自杀，托盘恢复是白屏 | 关闭 Chrome 的遮挡检测与后台节流；托盘图标随程序启动常驻 |

窗口动作走常驻 PowerShell agent（`AGENT_SCRIPT`）：Win32 shim 只编译一次，之后一行 stdin
一条命令；页面按钮与 `/api/quit` 通过 server 的 hooks 直接到达宿主，不再等轮询。

### 9.2 绘制（缩放 / 平移）

- 逐实体 `save/beginPath/stroke` 换成按（颜色, 线宽）合并的 `Path2D`：一帧几十次 `stroke` 代替上万次
- `snapAxis()`：两点线段专用分支、无轴对齐边先判空、数组复用（原来每个实体分配 6 个数组）
- `w2s()` 的 `cos/sin` 提到帧级；不吸附时直接写入 `Path2D`，不为每个点建对象
- `adaptColor()` 按主题缓存、`extents()` 按文档缓存、缩放读数限频
- 三档细节：实体 → 展平路径 → 烘焙位图（40k 实体、合成器跟不上的情况），按帧间隔自动降级

| 图纸 | 指标 | 之前 | 现在 |
|---|---|---|---|
| 10k 实体 | 停帧（settled frame） | 40.9 ms | 19-23 ms |
| 10k 实体 | 滚轮连播 avg / 超 20 ms 占比 | 31.5 ms / 53% | 20.2 ms / 14% |
| 40k 实体 | 滚轮连播 avg / 超 20 ms 占比 | 124 ms / — | 31 ms / 8% |

数值来自 `node tools/smooth-probe.mjs <图纸> 8 0 burst`（真实 GPU 窗口，25 ms 一档的连播）。

### 9.3 界面

> 以下为旧版 UI（顶栏仪表槽 + 底部状态栏）的性能记录存档；现行 UI 是单行菜单栏
> （文件 / 编辑 / 视图 / 设置 + 测量按钮），无状态栏。

- 顶栏 38 px：文件 / 测量 / 视图 / 翻页 / 字体 分组"仪表槽"；状态栏 26 px 读数（坐标、缩放、图层、选择、就绪灯）
- 一套 24 px 图标（1.6 px 圆头描边），按功能着色：文件=青、测量=琥珀、视图=石板灰、状态=绿；选中态为琥珀底 + 2 px 底线
- `style.css` 由 400 行叠加补丁重写为设计令牌（深色 graphite / 浅色 paper 两套），不再有"后写的规则覆盖前面的"

### 9.4 打开耗时与工具

`window.HiCADDebug.stats().lastOpen` 记录 `convertMs`（宿主转换）与 `drawMs`（第一帧），
`node tools/smooth-probe.mjs <图纸> 0 0 open` 直接读回：打开慢时先分清是解析还是首帧。

| 新增脚本 | 用途 |
|---|---|
| `tools/ui-probe.mjs` | 读回标题栏按钮/状态栏文字/布局并截图（`HICAD_THEME=dark` 可切主题） |
| `tools/smooth-probe.mjs` | 真实窗口的帧间隔（idle 基准 + wheel/pan/burst/open 四种模式） |
| `tools/gpu-probe.mjs` | 确认浏览器是否硬件光栅；软件光栅会把同一张图纸放大 5-10 倍帧耗时 |
| `tools/repair-mojibake.py` | 还原 GBK 往返损坏的源码（保留行号）；私有区字符用 `logs/gbk-pua-map.txt` 反查 |

### 9.5 源码中文的教训

`src/web/app.ts` 曾被一次 ANSI 往返损坏（引号被吞，`tsc` 直接报 `Unterminated string literal`，
浏览器报 `SyntaxError`）。修复分两步：`tools/repair-mojibake.py` 逐行还原可逆的部分，
被吞掉的引号按上下文补回（见 8.1）。改中文源码只用 `edit`/`write`，不要走 PowerShell 管道。

同样的伤害也落在过 `backend/src/server/tray.ts` 的 PowerShell 字符串上（托盘菜单与气泡文字）：不止是
显示成乱码，**行尾引号被吞**，于是整个 `tray.ps1` 语法错误、托盘图标根本起不来（最小化到托盘
等于窗口消失）。2026-11-27 已逐行改回正确的中文与引号；这类改动用 `node tools/ps-scripts-check.mjs`
复查最省事——它把 `WIN_SCRIPT` / `TRAY_SCRIPT` / `AGENT_SCRIPT` 写进临时文件，让 PowerShell 自己
判断能不能解析。

### 9.6 转 PDF 保真（2026-11-18）

一份客户图纸的导出反馈（`1357150449_YJCT (5).pdf`）暴露了三处与源图不一致：

| 现象 | 根因 | 修复 |
|---|---|---|
| 文档字体变了 | PDF 只嵌入一种兜底字体（仿宋），`.ttc` 字体（宋体）无法子集化被跳过，所有 TTF 文本都用了仿宋 | PDFKit 接受 fontkit 的单个字面（`openSingleFace`，集合取匹配名/第一个），每条文本按 `fontFile` 各自嵌入：宋体、仿宋、SHX 笔画并存 |
| 图上多了十字 | `POINT` 实体被画成两条交叉短线；AutoCAD 的 $PDMODE 默认是点/不打印 | `POINT` 不再生成图形（读取器未暴露 $PDMODE/$PDSIZE，宁可不出墨也不臆造） |
| 标题内容超框 | 文字的宽度因子（$xScale=0.8）此前只给笔画字面，TrueType 文本按 1.0 绘制，宽 25% | `xScale` 对所有文本都带上，查看器与 PDF 同宽 |

验证：`node tools/inspect-doc.mjs <dwg>` 看每条文本的字面与宽度因子；
`node tools/pdf-audit.mjs <pdf>` 校验结构（多字面嵌入后仍需通过）；转出的 PDF 用
Inkscape 渲染成 PNG 与源图逐块比对（见 logs/title-ab3.png、logs/cross-ab.png）。

---

## 10. 截图反馈（用户报问题 → 看进度）

图纸画得不对时，不用截图、圈选、开邮件：顶栏 **截图反馈**（F8）→ **全屏截图** → 在图上点一下问题
所在的位置，写一句话 → **提交反馈**。之后再打开这里，每条都能看到当时的图和**处理进度**。

### 10.1 一次反馈包含什么

| 组成 | 内容 |
|---|---|
| 全屏截图 | 应用窗口的**客户区**（工具栏 + 图纸 + 状态栏），由宿主截取：页面读自己的窗口要弹「共享屏幕」的许可，而启动器本来就认得 HiCAD 的窗口 |
| 位置 | 用户点的那一点（页面 CSS 坐标），存进报告时换算成截图自身的像素 |
| 一句话 | 每处一点一句话；同一张截图可以点多处 |
| 箭头 | 勾「画箭头」后再点一下要指的地方，报告里就是从这句话指向该处的一条红箭头 |
| 「指向」 | 点下去的当场读出那个位置画的是什么：压着的文字（`R30`）、附近的文字（`附近文字：…`）、圆（`圆 ⌀60`）、线/矩形/多段线 |
| 现场 | 图纸名、第几页 / 共几页、窗口尺寸、深浅底、缩放百分比 |

**标注是服务端画进图里的**（`backend/src/server/markup.ts`），不是页面画的：页面的 2D canvas 是预乘
像素，直接往上画会把箭头画成暗红；而且一张截图可能被裁成几块，某个像素属于哪块只有在服务端
按坐标才知道。页面只负责「边点边看」的临时图层；落盘的图由宿主用同一套坐标重画，所以看到什么
就存成什么（旋转过的视图、深色底也一样）。

### 10.2 存在哪

```
feedback/
├── index.json          列表：id / 标题 / 状态 / 时间 / 缩略图
├── config.json         可选：上报到服务的地址与密钥
└── <id>/
    ├── item.json       报告全文：位置、一句话、箭头、指向、处理记录
    ├── 1.png           裁好并画上标注的截图（详情里点一下可另开一页看原图）
    └── thumb.png       列表缩略图
```

配了 `feedback/config.json`（或环境变量 `HICAD_FEEDBACK_HOST` / `HICAD_FEEDBACK_KEY`）时，
每条反馈还会 **POST 到服务**，看进度时**先问服务**再回落到本地：

```json
{ "host": "https://cad.example.com", "key": "可选，作为 X-Api-Key 发送" }
```

服务端需要实现三个接口（与本机同名的三个一致）：

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/api/feedback` | 新反馈；`images` 是 base64 PNG（`1.png`、`thumb.png`）。同 id 再 POST 表示更新 |
| GET | `/api/feedback/{id}` | 返回该反馈 JSON，其中 `status` / `entries` 就是处理进度 |
| POST | `/api/feedback/status` | `{ id, status, note }`；状态：`submitted` / `reviewing` / `fixed` / `rejected` |

没配服务时**本机目录就是服务**：同机再看得到进度。处理人改 `item.json` 的 `status`（或调一次
`POST /api/feedback/status`）即可；列表每 60 秒、以及点「刷新进度」时重新读取，列表与详情同时更新。

部署在服务器（`--host 0.0.0.0`）时，这些接口没有内置登录：外网访问请按 §2.6 加反向代理鉴权，
反馈里带着图纸截图，别让它们裸奔。

### 10.3 本机接口

| 方法 | 路径 | 用途 |
|---|---|---|
| POST | `/api/feedback` | 提交反馈（JSON；截图以 `data:image/png;base64,…` 放在 `images` 里） |
| GET | `/api/feedback/list` | 列表 + 状态文案 + 是否配了服务 |
| GET | `/api/feedback/item?id=` | 一条（含处理记录；配了服务时以服务为准） |
| GET | `/api/feedback/png?id=&f=` | 某张截图或缩略图 |
| POST | `/api/feedback/status` | 改进度：`{ id, status, note }` |
| POST | `/api/capture/screen` | 宿主截一张当前窗口（页面「全屏截图」用它；不在启动器窗口里时 503） |

### 10.4 怎么验证

```bash
node tools/feedback-check.mjs   # 服务端：造一张 2 倍屏截图，提交后读回 PNG，量箭头落点
node tools/feedback-probe.mjs   # 页面：无头 Chrome 走完 截图 → 点位置 → 写话 → 提交 → 看进度
node tools/host-shot-check.mjs  # 宿主：PowerShell 编译并调用 Win32 取图（无窗口时应答 no-window）
```

`feedback-check` 的判据是几何的：箭头尖端的红像素距「指定的那一点」小于 3 CSS px（实测 0.8 px，
2 倍屏），句子方框有红边，画面别处没有红像素。`feedback-probe` 的判据是流程的：列表出现新条目、
详情里的图能解码、这句话在详情里、状态从「处理中」走到「已解决」后**列表与详情同时**变。
两个脚本都把截图留在 `logs/feedback-check/`、`logs/feedback-probe/`，可以直接看。

「打开就是适合并居中」也有断言：`feedback-probe` 读画布像素的墨迹外接框，要求左右边距相等、
上下边距相等，且最小边不超过 12 px（实测 1424×741 画布上 left/right 198、top 8、bottom 7，
`fitMode=true`，窗口变化会重新适合）。

---

## 11. 显示质量与手感（2026-11-27）

这一轮针对四条反馈：拖拽打开、清晰度（对比 Creo View / miniCAD）、平移缩放的流畅度、
文字跑出表格单元。每一条都有可复跑的数值断言，见 §11.5。

### 11.1 清晰度：一条线就该是整设备像素

同类查看器在同一块屏、同样缩放下看着更"实"，差的是**线的落点与文字的分量**，不是几何精度：

| 问题 | 以前 | 现在 |
|---|---|---|
| 笔宽 | 1.15 CSS px：在 1x 屏上横跨两行、各约半灰，看着发虚 | 量化到**整设备像素**（`PEN_DEVICE = 1`）：线工作 1 像素，图框细线 1；Creo 图纸的零件几何仍按 `penWidth` 加重到 2。与屏幕缩放无关 |
| 线中心 | 一律吸附到 CSS 半像素 | 按笔宽的**奇偶**吸附：奇数宽落在像素之间、偶数宽落在像素边界（`snapCenter`）|
| 光栅分辨率 | 固定 1x（`SETTLED_DPR = 1`），150% 缩放屏上被浏览器拉大 1.5 倍 | 跟随屏幕：100% 用 1x（原生），125/150% 用 2x（避免拉伸），上限 2400 万像素 |
| 文字原点 | 按 `window.devicePixelRatio` 对齐，和光栅分辨率不是一回事 | 按**光栅**像素对齐 |
| 边缘 | canvas 抗锯齿把每条线、每个字摊开半灰像素，同样面积上能分辨的细节就少 | 静止帧过一遍**对比度收敛**（`hardenFrame`，默认 `contrast(1.4)`，`?harden=` 可调/0 关闭）：半覆盖的边缘被推向墨色或纸色，整覆盖的像素不变——**笔宽不变，边缘变硬** |
| 文字分量 | 对 DWG 合成 `bold` + 0.35-0.7 px 描边 | 保留图纸自己的字面（中文按 Creo View 的字体表用**微软雅黑**），**按字号加薄描边**补足抗锯齿边缘（`?textpen=`，默认 0.45，小字按比例加强）|
| 字号 | 按 `em = 文字高度` 画，字比 Creo View 小 ~25% | **按字高画**（AutoCAD 的字高＝大写字母高）：`em = 高度 / 0.75`（中文 `/0.88`），PDF 导出同一口径 |
| 手势中的像素 | 1x 光栅 + 丢掉文字 | 1x，但内容来自上一帧的整幅位图（文字也在）|

> 2026-11-27 的第二轮修正：上一版把笔宽提到 2 设备像素并叠加对比度收敛（`contrast(1.35)`），
> 在对照 Creo View Lite 时**过粗**了 —— 线粗了、字也糊成块。现在笔宽回到 1 像素、收敛默认关闭
> （`?harden=` 可开），只保留"整设备像素 + 奇偶吸附 + 文字按光栅对齐"这些**不改变粗细、只提高锐度**
> 的部分，文字则改为"保留图纸字面 + 按字号加薄描边"。
>
> 同一轮里还试过"Creo 图纸自动换笔画字体"：**已撤回**。这张图的标注是多段独立文字（`Ø`、`6.23`、`±`、
> `0.1根部` 各有锚点），换字体后每段宽度变化、锚点对不上，反而拉开空隙；笔画字体里的 `±` 也画成了别的
> 符号。真正修好的是符号映射：GDT 符号字体把 `%%c`/`%%p` 存成字母 `n`/`P`，现在翻译回 `Ø`/`±` 并用
> 图纸自己的字面绘制（`pushText` 里的 gdt 分支）。字体下拉仍保留「CreoView 字体」供手动切换。

`tools/crisp-check.mjs` 直接读画布像素的横截面：一条竖线/横线现在是连贯的整设备像素实心、两侧全黑。
画面里斜线、圆弧仍然抗锯齿，这是几何本身决定的。

分数缩放（Windows 125%/150%）时先按 1x 快速出图，静止 130 ms 后再按全分辨率重画一遍
（`scheduleRefine`），所以拖的时候不卡、停下后是清晰的。

### 11.2 流畅度：拖的是一张图，不是重新画图

原来每帧都要遍历所有实体（`sample()` 分配、逐点变换、吸附），三万实体的图纸一次 70-100 ms。
现在：

- **手势期间直接把上一帧位图按视图变换拖过去**（`captureStill` / `drawStill`，一次 `drawImage`）。
  因为用的是整幅"静止帧"，文字和线宽都跟着走，不再出现"拖动时文字消失"；
- **视图没变的整帧复用**：选中、测量、工具预览这类"只多了叠加层"的重画，直接贴回静止位图再画
  叠加层，不再重扫实体（3 万实体的图纸上 CPU 约 0.1 ms）；
- **光标在图上移动不再触发整帧重画**。原来每个 `pointermove` 都 `requestDraw()`，在 3 万实体的
  图纸上等于"鼠标一动就重画 100 ms"，表现为光标发涩；现在只有绘图工具（需要捕捉点/预览）才重画；
- 静止帧只用一次重画（视图变了必须重画才有清晰度），重画本身也做了三件事：几何直接写进
  `Path2D`（不再经过 `sample()` 的数组分配）、圆弧/圆按屏幕半径决定弦数（4 px 的小孔不再画
  72 段）、每帧只建一次图层可见性/颜色表（原来每个实体两次 `Array.find`）；
- 实测（1440×900 窗口）：大图纸（3.1 万实体）平移 **16.7 ms/帧、0% 帧超 20 ms**（原来平均
  18.5 ms）；中等图纸（5 千实体）从**平均 33.2 ms/帧、59% 帧超 20 ms**（30 fps）变成
  **16.7 ms/帧、0% 超 20 ms**（60 fps 满帧）。

### 11.3 文字不越出表格单元

一份图纸里的文字，宽度由三样东西之一定义：DWG 的对齐/布满宽度、MTEXT 的框宽、表格单元的宽度。
以前只在前两种（且能测出图形框）时才约束，其余按字体自己的 advance 画，替身字体宽 20% 就跑出格子、
压到隔壁单元格上（"字体错位超过表格"）。

现在每个文字实体带一个 `maxW`（图纸允许它占的宽度，世界单位），来源按优先级：

1. DWG 明确给出的宽度（`justify.width` / MTEXT 的 `width`）——这来自图纸本身；
2. **用图纸自己指定的字体量出来**：`fontkit` 打开 `simfang.ttf` 等字形，算出"这句话在宋体/仿宋下多宽"，
   这就是制图人看到的格子宽度。实测那张 5.8 MB 图纸的 969 条文字全部拿到了 `maxW`；
3. 都没有就不约束（宁可不压，也不猜）。

查看器与 PDF 用同一条规则：`ctx.measureText` / `pdf.widthOfString` 量出实际宽度，超过 `maxW` 就
横向压缩回去（2% 容差），所以替身字体再宽也不会出格；MTEXT 另有服务端按框宽**换行**
（`wrapToWidth`，优先在空格断行），长句落回框内而不是压扁成一条。

### 11.4 拖拽打开

把文件从资源管理器拖到窗口任意位置：整窗提示"松开鼠标打开图纸"，松手直接走和"打开"相同的流程
（DWG/DXF/OrCAD/PDF/Office/压缩包/3D）。拖入多个文件时打开第一个并提示；拖入文件夹或文字会说明
原因，而不是静默无反应。实现见 `bindDrop`（`src/web/app.ts`），用 CDP 的文件拖拽模拟验证。

### 11.5 与 Creo View Lite 的 1:1 对比

参照物就在本机：`D:\Program Files\PTC\Creo 5.0\View`。能直接读到、并且决定观感的是它的**字体表**：

| Creo View 文件 | 内容 | 我们怎么用 |
|---|---|---|
| `fonts\chinese_cn\win_chcn_font.ndx` | `sys/msyh.ttf` | 只在字体下拉选「CreoView 字体」时生效（中文用雅黑）|
| `fonts\chinese_cn\ascii.fnt`、`chfnt.fnt` | 它自己的工程字笔画字体 | 同上；纯 ASCII 段走 `gbenor.shx` 笔画（圆头线帽让小数点可见，并按图纸字面宽度归一）|
| `fonts\Fonts.ini`、`FontMap` | CAD 字体名 → Creo 字面的映射 | 参考它决定替换策略 |

**默认仍是「图纸原样」**：图纸写仿宋就画仿宋、写宋体就画宋体——这才是用户看自己图纸时预期的字体。
Creo View 的字体配对只作为下拉里的一项，不自动替换；字号（cap height）、边缘收敛、符号映射这些
不影响字体本身的修正则默认生效。

**字号**：AutoCAD 的字高是"大写字母高"，不是字体 em。我们原先按 `em = 字高` 画，标注比 Creo View 小约 25%
（1:1 截图量：Creo 8.5 px / 我们 6.2 px）；现在按 `em = 字高 / 0.75`（中文 `/0.88`），PDF 导出同一口径。

**测量方法**（可复跑）：

```powershell
# 把 Creo View Lite 的窗口抓到前台并按客户区截图
powershell -File logs\cap-creo.ps1
# 用同一 px/mm 渲染我们这边（Creo 的 34.96 标注跨 125 px → 3.57 px/mm）
node tools\render-probe.mjs --url=http://127.0.0.1:8080 --file=/files/ref-drawing.dwg `
  --shots --tag=compare --center=190,215 --zooms=3.57 --clip=0,0,1484,931
```

### 11.6 已知取舍

- 边缘收敛（`?harden=1.4`）让小字变实，但极小字号（3-4 px）会略块状；`?harden=1.2` 更柔。
- 中文按 Microsoft YaHei 显示，与 Creo View 一致，但与 DWG 里声明的仿宋不同——要"按图纸字体"时在字体下拉选「图纸原样」。

### 11.7 复跑这些结论

```bash
node tools/render-probe.mjs --file=/files/big.dwg      # 帧间隔（pan/zoom）与静止帧耗时
node tools/render-probe.mjs --dpr=2 --file=/files/big.dwg   # 150%/200% 缩放屏
node tools/crisp-check.mjs --dpr=1                     # 线的像素横截面：是否整像素实心
node tools/crisp-check.mjs --dpr=2
node tools/side-by-side-check.mjs shot.png 900        # 与参照截图左右对半量：笔宽/墨色/灰边
node tools/drop-check.mjs                              # 把文件拖进窗口是否打开
node tools/text-fit-check.mjs                          # 文字是否被压在给定宽度内
```

`render-probe` 读 `window.HiCADDebug.stats()`：`rasterDpr`（光栅倍率）、`settledDrawMs`
（静止帧耗时）、`buildMs`/`strokeMs`/`textMs`（几何建路径 / 光栅化 / 字形各占多少）、
`pan`/`zoom`（手势帧间隔的 avg/p95/超 20 ms 占比）。页面加 `?debug=1` 才有这些；`?raster=1`
强制 1x 光栅、`?nosnap=1` 关掉轴吸附，用来做 A/B。

测试图纸放在 `backend/public/files/`（已在 `.gitignore` 里），没有就自己拷几张进去。
