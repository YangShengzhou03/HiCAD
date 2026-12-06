# HiCAD 图纸查看器

本地只读图纸查看器 + HTTP 转换接口。支持 DWG / DXF / Gerber / ODB++ / OrCAD / 3D / Office / CDR / 压缩包，可浏览、测量、搜索、转 PDF、截图反馈。**不联网，不需要安装任何 CAD 软件**——核心转换全部是纯 JS + WebAssembly（LibreDWG、PDFKit、OCCT）。

环境要求：Node.js 22.12+（开发/构建）；只跑后端部署包时 18+ 即可；浏览器用 Chrome / Edge。

> **安全提示**：程序没有内置登录，仅在**内网**使用，或由反向代理加认证，不要直接暴露公网。

---

## 目录

1. [快速开始](#1-快速开始)
2. [开发](#2-开发)
3. [部署到服务器](#3-部署到服务器)
4. [HTTP 接口](#4-http-接口)
5. [嵌入网页](#5-嵌入网页)
6. [支持格式](#6-支持格式)
7. [功能一览](#7-功能一览)
8. [已知限制](#8-已知限制)
9. [目录结构](#9-目录结构)
10. [注意事项](#10-注意事项)

---

## 1. 快速开始

### 1.1 本机使用（推荐桌面方式）

| 操作 | 方式 |
|---|---|
| 启动 | 双击 `backend\scripts\HiCAD.vbs`（无控制台、无标题栏的整屏应用窗口） |
| 调试启动 | 双击 `backend\scripts\HiCAD.cmd`（可见错误输出） |
| 带标题栏窗口 | `node backend/dist/server/launcher.js --app-dir dist --framed` |
| 双击图纸打开 | 先运行 `backend\scripts\注册文件关联.cmd`；`取消文件关联.cmd` 撤销；`重启HiCAD.cmd` 重启 |
| 只起服务（浏览器访问） | `npm run serve`，然后打开 `http://127.0.0.1:8081/` |

- **端口固定 8081**（被占用时自动换一个，看启动日志）。固定是有意的：浏览器按地址区分存储，端口一变，字体选择、输出文件夹等记忆都会丢。
- **窗口按钮**：顶栏最右 `—` 最小化到**托盘**（双击托盘图标恢复，右键可退出）、`✕` 关闭退出。想用普通带标题栏的窗口就加 `--framed`。
- 首次启动生成 `backend/logs\`（运行日志，可删）；浏览器配置在 `%LOCALAPPDATA%\HiCAD\`，不占项目目录。
- 双击桌面快捷方式会把托盘里已最小化的窗口叫回来，而不是另开一个。

### 1.2 界面速览

- 顶栏只有一行 `文件 / 编辑 / 视图 / 设置` 下拉菜单，居中查找框，菜单栏上直接放测量工具（距离 / 直径 / 角度 / 清除）与明暗主题开关。
- `文件 → 最近打开` 记录最近 8 个文件；同一时间只保留一张图纸，新图纸打开成功后自动替换旧图纸页签（PDF / Office / 压缩包等其它类型页签不受影响）。
- `设置 → 语言` 支持简体中文 / English，即时生效，配置记住在 localStorage；`设置 → 操作设置` 可自定义滚轮缩放方向。
- 主题切换带圆形揭示动画（浏览器 View Transition API，不支持时自动降级为直接切换）。
- 快捷键：`Ctrl+O` 打开、`Ctrl+F` 查找、`Ctrl+A` 全选、`F8` 截图反馈、`Esc` 退出工具 / 清除测量、`Alt+0` 复位文字偏移。
- 拖拽打开：把图纸从资源管理器直接拖进窗口。
- 关于页：`文件 → 帮助 → 关于 HiCAD`，新标签页打开 `#/about`；接口调试页在 `#/api`。

---

## 2. 开发

```bash
npm --prefix backend install
npm --prefix frontend install

npm run dev      # 后端 8081 + 前端 Vite 8080（/api 自动代理到 8081）
npm run build    # 编译两端 → backend/dist/server · backend/dist/ui · backend/dist/shared
npm test         # 后端编译 + 后端单测 + 前端 vitest
npm start        # 编译并起服务（自动打开浏览器）
```

前端技术栈：Vue 3 + Vite + Pinia + Element Plus + vue-i18n + three.js。
后端：Node + TypeScript，无原生扩展依赖（全部纯 JS / WASM）。

分层约定：

- `frontend/src/core/`：纯逻辑层，禁止 import vue / pinia（引擎、opener、坐标、测量数学）。
- `frontend/src/composables/`：Vue 组合层；`stores/`：Pinia 发布值；`components/`：视图。
- `backend/src/shared/core.ts`：前后端共用的文档模型，前端经 `@shared` 引入。
- 所有用户可见文案一律走 vue-i18n（`frontend/src/i18n/zh-CN.ts` 与 `en.ts` 键结构必须一致），不写硬编码界面文字。

---

## 3. 部署到服务器

### 3.1 平台

| 平台 | 结论 |
|---|---|
| Windows Server | **推荐**，功能全可用（Office / CDR / 桌面启动器） |
| Linux x64 | 可用；Office 不可用（依赖 wscript，仅 Windows）；CDR 需在目标机安装 Inkscape（代码已内置 `/usr/bin` 等候选路径）；桌面启动器不可用，用 `node dist/server/server.js` 起服务 |

### 3.2 部署包

部署包就是仓库里的 **`backend/` 目录**，构建后整个拷走即可，不需要源码、不需要在服务器编译。以下命令都在部署包根目录（即 `backend/`）里执行。

```powershell
robocopy D:\CODE\HiCAD\backend \\server\share\HiCAD /E /XD src logs .git
```

**`tools/inkscape-portable/`（约 600 MB）是 `.cdr` 转换的必需项**。不带它就必须在目标机安装 Inkscape，或用环境变量 `HICAD_INKSCAPE` 指定路径。

### 3.3 启动与服务化

```bash
node dist/server/server.js --port 8080 --host 0.0.0.0
```

- `--host 0.0.0.0` **必须加**，否则只有本机能访问（默认 `127.0.0.1`）；
- `--open` 是打开本机浏览器，服务器上不要加。

Windows 服务用 nssm，Linux 用 systemd：

```powershell
nssm install HiCAD "C:\Program Files\nodejs\node.exe" "D:\HiCAD\dist\server\server.js --port 8080 --host 0.0.0.0"
nssm set HiCAD AppDirectory D:\HiCAD
nssm start HiCAD
```

```ini
# /etc/systemd/system/hicad.service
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

### 3.4 字体（最容易漏，缺了 PDF 会丢文字）

把字体放进部署包的 `fonts/`，或用 `HICAD_FONTS="/a;/b"`（Linux 冒号分隔）指定多个目录。

| 文件 | 必要性 |
|---|---|
| `simfang.ttf` | **必须**（PDF 中文字体） |
| `gbenor.shx` + `gbcbig.shx` | **强烈建议**（工程字 + 中文） |
| `txt` `romans` `simplex` `italicc` `isocp` `gdt` `.shx` | 缺了自动用 gbenor 代替 |

来源：Windows `C:\Windows\Fonts\`、浩辰 / AutoCAD 安装目录 `Fonts\`。`simsun.ttc` 是字体集合、PDF 无法嵌入，程序会自动改用仿宋（观感略不同，文字不丢）。

### 3.5 反向代理与自检

```nginx
location / { proxy_pass http://127.0.0.1:8080; }
```

```bash
curl http://服务器IP:8080/api/health        # 1 服务活着
# 浏览器打开 http://服务器IP:8080/          # 2 查看器
# 打开 http://服务器IP:8080/#/api           # 3 接口调试页（可发给使用者）
```

---

## 4. HTTP 接口

只有 `health` / `fonts` 等少数是 GET，转换类都是 `POST + application/octet-stream`（原始文件字节）。
失败返回 `4xx/5xx + {"error":"原因"}`，`413` 表示超过 200 MB 上限。

```bash
# 通用 PDF 导出（扩展名决定转换链：.dwg/.dxf/.tgz/.cdr/Office…）
curl -X POST "http://127.0.0.1:8081/api/convert/pdf?filename=drawing.dwg" \
     --data-binary "@drawing.dwg" -o drawing.pdf

# 整张图改用工程字（笔画字体）
curl -X POST "http://127.0.0.1:8081/api/convert/pdf?filename=a.dwg&font=gbenor.shx" \
     --data-binary "@a.dwg" -o a.pdf

# 命令行导出
node backend/dist/server/pdf-cli.js a.dwg [out.pdf] [--font gbenor.shx]
```

| 端点 | 方法 | 说明 |
|---|---|---|
| `/api/health` | GET | 服务状态与构建号 |
| `/api/fonts` | GET | 字体清单（SHX 笔画 + TTF） |
| `/api/convert/{dwg,dxf,gerber,dsn,tgz,office,cdr}` | POST | 转成矢量模型 JSON |
| `/api/convert/pdf?filename=&font=&inline=1` | POST | 转 PDF（`inline=1` 浏览器内预览，否则下载） |
| `/api/archive/{open,extract,close}` | POST | 压缩包条目浏览 |
| `/api/window?action=minimize\|close` | GET | 窗口控制（桌面模式） |
| `/api/feedback`、`/api/capture/screen` | POST/GET | 截图反馈 |

调试用 `#/api` 接口调试页，不用手工拼 curl。

---

## 5. 嵌入网页

```html
<iframe src="http://127.0.0.1:8081/index.html?embed=1&file=/files/a.dwg"
        style="width:100%;height:640px;border:0"></iframe>
```

图纸放 `backend/public/files/`（该目录不进仓库）。带 `embed=1` 后可用 `postMessage` 控制视图：

| 消息 | 参数 | 作用 |
|---|---|---|
| `hicad:load` | `{url}` 或 `{data}` | 加载图纸 |
| `hicad:fit` | — | 适合窗口 |
| `hicad:setTool` | `{tool}` | 切换工具 |
| `hicad:getDoc` | — | 取当前文档 |

HTTPS 页面嵌 HTTP 会被浏览器拦截，建议同域 HTTPS 反向代理。

---

## 6. 支持格式

| 类型 | 格式 |
|---|---|
| CAD | `.dwg` `.dxf` |
| Gerber | `.art` `.gbr` `.ger` |
| 原理图 | `.dsn` `.dsa`（原生矢量解析，不需要 Cadence） |
| 3D | `.stp` `.step` `.igs` `.iges`（OCCT WASM + three.js） |
| 文档 | `.pdf` `.png` `.jpg` `.jpeg` `.webp` `.txt` `.md` `.csv` `.log` |
| Office | `.doc` `.docx` `.xls` `.xlsx` `.ppt` `.pptx` |
| 压缩包 | `.zip` `.rar` `.7z` `.tgz` `.tar.gz`（逐条目浏览打开） |
| 矢量 | `.cdr`（依赖 Inkscape） |

---

## 7. 功能一览

- **浏览**：平移 / 缩放 / 适合窗口 / 100%（底栏百分比双击回 1:1）；滚轮缩放以光标为锚点、对数空间平滑追赶，手势期间自动降栅格保帧率；线宽落在整设备像素，平移/缩放拖的是上一帧位图。
- **渲染**：AutoCAD 标准色板（含 10–249 索引色）；DWG 内嵌 OLE 对象（位图、内嵌 Excel 表格）直接渲染；SHX 笔画字体与 TTF 轮廓字体；图框识别与按阅读顺序分页；DRW/DWG 多页图纸可用页内 `< 1/N >` 切换器。
- **测量**：单击测量（线=长度、圆=直径、圆弧=半径、两线=角度、多段线=周长/面积），痕迹持久显示、可一键清除。
- **查找**：`Ctrl+F` 搜索文字与尺寸，逐处遍历定位并显示 X/N 计数。
- **转换**：界面批量转 PDF（可多选、记住输出文件夹）；任意格式单文件导出 PDF / PNG。
- **3D**：STEP/IGES 转 three.js 网格视图，支持旋转、距离与直径测量。
- **界面**：明暗双主题（Element Plus 内置主题 + 圆形揭示动画）、中英双语即时切换、图层面板、图页列表、最近打开、单图纸打开策略、水印「图纸显示内容仅供参考」（仅屏幕显示，导出文件不带）。
- **桌面集成**：托盘最小化、文件关联双击打开、待打开文件轮询、任务栏进度条带、程序更新提示。
- **截图反馈**：`F8` 一键截屏，在图上点位置写一句话提交，随时查看处理进度（数据存服务器 `feedback/`）。

---

## 8. 已知限制

- `ACAD_TABLE`（明细栏）不解析，建议在 CAD 里 `EXPLODE` 后保存；
- Creo 的 `.prt` / `.asm` / `.drw` / `.pvs` 需要 Creo 本体，不解析（DRW 会提示先导出 PDF）；
- ODB++ 支持焊盘/走线/位号/丝印/钻孔/外框，曲面与负片层不完整；
- Gerber 的 SR / AB / 负片暂未处理；
- OrCAD `.dsn` 直接矢量解析（18 页约 190~250 ms）：少数元件引用的符号定义不在文件 Cache 里，这类元件只画引脚与位号；全局标签 / 离页连接符的锚点外形不可解码，默认不绘制；元件属性值需要 OrCAD 侧导出物；
- Office 转换走 `wscript.exe`（仅 Windows）；`.cdr` 需要 Inkscape（Windows 安装路径或 Linux 的 `/usr/bin/inkscape`、`/usr/local/bin/inkscape`、`/snap/bin/inkscape` 都在候选里，也可用 `HICAD_INKSCAPE` 指定）；桌面启动器仅 Windows；
- Linux 上用 `node dist/server/server.js --port 8080 --host 0.0.0.0` 起服务；字体候选已覆盖 `/usr/share/fonts` 等，可用 `HICAD_FONTS` 补充。

---

## 9. 目录结构

```
HiCAD/
├── package.json            编排脚本（dev / build / test / start）
├── backend/                后端（同时是部署包）
│   ├── package.json        服务端依赖与脚本
│   ├── src/
│   │   ├── server/         Node 服务
│   │   │   ├── server.ts       HTTP 服务与全部接口
│   │   │   ├── launcher.ts     桌面启动器（双击 / 文件关联 / 托盘）
│   │   │   ├── dwg.ts dxf.ts   DWG/DXF 解析（LibreDWG WASM）
│   │   │   ├── gerber.ts orcad/ odb.ts   EDA 格式
│   │   │   ├── pdf.ts pdf-cli.ts pdf-strict.ts   模型 → 矢量 PDF
│   │   │   ├── fonts.ts frames.ts palette.ts matrix.ts
│   │   │   ├── office.ts cdr.ts archive.ts ole.ts bmp.ts png.ts xlsx.ts
│   │   │   └── tray.ts paths.ts feedback.ts markup.ts
│   │   └── shared/core.ts  前后端共用文档模型
│   ├── public/             静态资源（index.html、assets/、vendor/、files/）
│   ├── dist/               构建产物（server/ · ui/ · shared/）
│   ├── fonts/              字体（部署必带，见 §3.4）
│   ├── resources/          托盘/文件关联图标（HiCAD.ico）
│   ├── scripts/            HiCAD.vbs / HiCAD.cmd / 注册与取消文件关联 / 重启
│   └── tools/              office2pdf.vbs（必需）、inkscape-portable/（CDR 必需）
├── frontend/               前端（Vue 3 + Vite 独立工程）
│   └── src/
│       ├── core/           纯逻辑层（引擎/opener/测量数学，禁止 import vue）
│       ├── components/     视图组件
│       ├── composables/    组合层
│       ├── stores/         Pinia 状态
│       ├── i18n/           zh-CN / en 语言表
│       └── views/          ViewerView / AboutView / ApiView
└── README.md
```

服务端一次托管两个根（都相对 `backend/`）：`--dir`（默认 `dist`，构建产物）与 `--public`（默认 `public`，静态资源）。请求先查 `dist/`，找不到再查 `public/`。

---

## 10. 注意事项

- **源码里的中文不要用 PowerShell 5.1 的 `Get-Content | Set-Content` 往返**：它会按 ANSI（GBK）重写整个文件，中文变乱码、文件静默损坏（`tsc` 才报错）。改文件请用编辑器；`> file` 重定向同样是 UTF-16。
- 图标：`backend/public/assets/icon.svg`（顶栏与 favicon）与 `backend/resources/HiCAD.ico`（托盘与文件关联）。改图标只需改 SVG 再重新渲染 ico。
- 界面访问地址：本机 `http://127.0.0.1:8081/`（桌面模式由启动器自动打开）；旧 `/ui/` 路径仍兼容。
