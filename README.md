# HiCAD 图纸查看器

本地只读图纸查看器 + HTTP 转换接口。支持 DWG / DXF / Gerber / ODB++ / OrCAD / 3D / Office / CDR / 压缩包，可浏览、测量、搜索、转 PDF、截图反馈。**不联网，不需要安装任何 CAD 软件**——转换全部是纯 JS + WebAssembly（LibreDWG、PDFKit、OCCT）。

环境要求：Node.js 22.12+（开发/构建）；只跑后端部署包时 18+；浏览器用 Chrome / Edge。

> **安全提示**：暂时没有内置登录，仅**内网**使用。

## 目录

[1 快速开始](#1-快速开始) · [2 开发](#2-开发) · [3 部署](#3-部署) · [4 HTTP 接口](#4-http-接口) · [5 嵌入网页](#5-嵌入网页) · [6 支持格式](#6-支持格式) · [7 功能](#7-功能) · [8 已知限制](#8-已知限制) · [9 目录结构](#9-目录结构) · [10 注意事项](#10-注意事项)

---

## 1. 快速开始

本机使用（推荐桌面方式）：

| 操作 | 方式 |
|---|---|
| 启动 | 双击 `backend\scripts\HiCAD.vbs`（整屏窗口，无控制台） |
| 调试启动 | 双击 `backend\scripts\HiCAD.cmd`（可见错误输出） |
| 带标题栏 | `node backend/dist/server/launcher.js --app-dir dist --framed` |
| 双击图纸打开 | 运行 `backend\scripts\注册文件关联.cmd`（`取消文件关联.cmd` 撤销） |
| 只起服务 | `npm run serve`，浏览器打开 `http://127.0.0.1:8081/` |

- **端口固定 8081**（占用时自动换，看日志）。固定是有意的：浏览器按地址区分存储，端口一变字体选择等记忆就丢。
- 支持拖拽打开；`设置 → 语言` 中英即时切换，`设置 → 操作设置` 可改滚轮缩放方向；关于页 `#/about`，接口调试页 `#/api`。

---

## 2. 开发

```bash
npm --prefix backend install
npm --prefix frontend install

npm run dev      # 后端 8081 + Vite 8080（/api 自动代理）
npm run build    # 编译两端 → backend/dist/{server,ui,shared}
npm test         # 后端单测 + 前端 vitest
npm start        # 编译并起服务（自动打开浏览器）
```

前端：Vue 3 + Vite + Pinia + Element Plus + vue-i18n + three.js。后端：Node + TypeScript，无原生扩展（纯 JS / WASM）。

约定：`frontend/src/core/` 纯逻辑层禁止 import vue / pinia；`composables/` 组合层；`stores/` 状态；`components/` 视图；`backend/src/shared/core.ts` 前后端共用文档模型（前端经 `@shared` 引入）；用户可见文案一律走 vue-i18n（`zh-CN.ts` / `en.ts` 键结构必须一致），不写硬编码文字。

---

## 3. 部署

### 3.1 平台支持

| 平台 | 结论 |
|---|---|
| Windows Server | **推荐**，功能全可用（Office / CDR / 桌面启动器） |
| Linux x64 | 可用；Office 不可用（依赖 `wscript.exe`）；CDR 需装 Inkscape；桌面启动器不可用 |

### 3.2 部署包（直接跑）

部署包就是构建后的 **`backend/` 目录**，整个拷走即可，服务器上不需要源码和编译：

```powershell
robocopy D:\CODE\HiCAD\backend \\server\share\HiCAD /E /XD src logs .git
```

```bash
node dist/server/server.js --port 8080 --host 0.0.0.0
```

- `--host 0.0.0.0` **必须加**，否则只有本机能访问；服务器上不要加 `--open`。
- `tools/inkscape-portable/`（约 600 MB）是 `.cdr` 转换必需；不带就得在目标机装 Inkscape，或用 `HICAD_INKSCAPE` 指定。

服务化：Windows 用 nssm，Linux 用 systemd：

```powershell
nssm install HiCAD "C:\Program Files\nodejs\node.exe" "D:\HiCAD\dist\server\server.js --port 8080 --host 0.0.0.0"
nssm set HiCAD AppDirectory D:\HiCAD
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

### 3.3 Docker（单镜像，前后端一起）

前后端打成一个镜像，不需要 nginx：Node 服务同时托管 UI（`/`）和接口（`/api`），同源。容器暴露 **80** 端口，访问就是 `http://<服务器IP>/`。

```bash
# 在仓库根目录构建（上下文必须是仓库根目录）
docker build -t hicad .
docker run -d --name hicad -p 80:80 \
  -v hicad-feedback:/app/feedback \
  -v /srv/drawings:/app/public/files:ro \
  hicad
```

- 基于 `node:22-slim`（Vite 8 要求 Node 22.12+；不用 alpine 是因为 `7za` 依赖 glibc）。
- **字体已打进镜像**：`backend/fonts/` 全量 COPY，缺 `simfang.ttf` 时构建直接失败；该目录不进 git，构建前须自行放入。
- `feedback/` 建议挂卷；图纸目录挂到 `/app/public/files`（只读）即可用 `/files/xxx.dwg` 打开。
- 不含 Office、CDR、桌面启动器/托盘；需要 `.cdr` 时在镜像里 `apt-get install -y inkscape`。
- 宿主机 80 被占用时改映射，如 `-p 8080:80`，访问地址相应变为 `http://<服务器IP>:8080/`。

### 3.4 字体（最容易漏，缺了 PDF 会丢文字）

把字体放进部署包 `fonts/`，或用 `HICAD_FONTS="/a;/b"`（Linux 冒号分隔）指定。

| 文件 | 必要性 |
|---|---|
| `simfang.ttf` | **必须**（PDF 中文字体） |
| `gbenor.shx` + `gbcbig.shx` | **强烈建议**（工程字 + 中文） |
| `txt` `romans` `simplex` `italicc` `isocp` `gdt` `.shx` | 缺失时自动用 gbenor 代替 |

来源：Windows `C:\Windows\Fonts\`、浩辰 / AutoCAD 安装目录。`simsun.ttc` 是字体集合、PDF 无法嵌入，程序会自动改用仿宋（观感略不同，文字不丢）。

### 3.5 反向代理与自检

```nginx
location / { proxy_pass http://127.0.0.1:8080; }
```

```bash
curl http://服务器IP:8080/api/health   # 服务活着
```

---

## 4. HTTP 接口

`health` / `fonts` 等少数是 GET，转换类是 `POST + application/octet-stream`（原始字节）。失败返回 `4xx/5xx + {"error":"原因"}`，`413` 表示超过 200 MB。

```bash
# 转 PDF（扩展名决定转换链：.dwg/.dxf/.tgz/.cdr/Office…）
curl -X POST "http://127.0.0.1:8081/api/convert/pdf?filename=drawing.dwg" \
     --data-binary "@drawing.dwg" -o drawing.pdf

# 指定行内字体
curl -X POST "http://127.0.0.1:8081/api/convert/pdf?filename=a.dwg&font=gbenor.shx" \
     --data-binary "@a.dwg" -o a.pdf

# 命令行
node backend/dist/server/pdf-cli.js a.dwg [out.pdf] [--font gbenor.shx]
```

| 端点 | 方法 | 说明 |
|---|---|---|
| `/api/health` | GET | 服务状态与构建号 |
| `/api/fonts` | GET | 字体清单（SHX + TTF） |
| `/api/convert/{dwg,dxf,gerber,dsn,tgz,office,cdr}` | POST | 转成矢量模型 JSON |
| `/api/convert/pdf?filename=&font=&inline=1` | POST | 转 PDF（`inline=1` 浏览器内预览） |
| `/api/archive/{open,extract,close}` | POST | 压缩包条目浏览 |
| `/api/window?action=minimize\|close` | GET | 窗口控制（桌面模式） |
| `/api/feedback`、`/api/capture/screen` | POST/GET | 截图反馈 |

调试用 `#/api` 页面，不用手拼 curl。

---

## 5. 嵌入网页

```html
<iframe src="http://127.0.0.1:8081/index.html?embed=1&file=/files/a.dwg"
        style="width:100%;height:640px;border:0"></iframe>
```

图纸放 `backend/public/files/`（不进仓库）。`embed=1` 后可用 `postMessage` 控制：`hicad:load`（`{url}` 或 `{data}`）、`hicad:fit`、`hicad:setTool`（`{tool}`）、`hicad:getDoc`。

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
| 压缩包 | `.zip` `.rar` `.7z` `.tgz` `.tar.gz`（逐条目浏览） |
| 矢量 | `.cdr`（依赖 Inkscape） |

---

## 7. 功能

- **浏览**：平移 / 缩放 / 适合窗口 / 100%（双击百分比回 1:1）；滚轮以光标为锚点、对数空间平滑追赶；线宽落在整设备像素。
- **渲染**：AutoCAD 标准色板（含 10–249 索引色）；DWG 内嵌 OLE 对象直接渲染；SHX 笔画字体与 TTF 轮廓字体；图框识别与按阅读顺序分页；多图页可用 `< 1/N >` 切换。
- **测量**：单击测量（线=长度、圆=直径、圆弧=半径、两线=角度、多段线=周长/面积），痕迹持久、一键清除。
- **查找**：`Ctrl+F` 搜索文字与尺寸，逐处遍历并显示 X/N。
- **转换**：界面批量转 PDF（可多选、记住输出目录）；单文件导出 PDF / PNG。
- **3D**：STEP/IGES 转网格视图，支持旋转、距离与直径测量。
- **界面**：明暗双主题（圆形揭示动画）、中英双语、图层面板、图页列表、最近打开；水印「图纸显示内容仅供参考」（仅屏幕显示，导出不带）。
- **桌面集成**：托盘最小化、文件关联、待打开文件轮询、任务栏进度条、更新提示。
- **截图反馈**：`F8` 截屏，图上点位置写一句话提交，随时查看进度（存服务器 `feedback/`）。

---

## 8. 已知限制

- `ACAD_TABLE`（明细栏）不解析，建议在 CAD 里 `EXPLODE` 后保存。
- Creo 的 `.prt` / `.asm` / `.drw` / `.pvs` 需要 Creo 本体；DRW 请先导出 PDF。
- ODB++ 曲面与负片层不完整；Gerber 的 SR / AB / 负片暂未处理。
- OrCAD `.dsn` 为原生矢量解析：Cache 里缺符号定义的元件只画引脚与位号；全局标签 / 离页连接符外形不解码。
- Office 转换走 `wscript.exe`（仅 Windows）；`.cdr` 需要 Inkscape；桌面启动器仅 Windows。

---

## 9. 目录结构

```
HiCAD/
├── package.json            编排脚本（dev / build / test / start）
├── Dockerfile              单镜像（前后端一起，80 端口）
├── backend/                后端（同时是部署包）
│   ├── src/server/         服务：server.ts 接口、launcher.ts 桌面启动器、各格式解析、pdf、fonts…
│   ├── src/shared/core.ts  前后端共用文档模型
│   ├── public/             静态资源（index.html、assets/、vendor/、files/）
│   ├── dist/               构建产物（server/ · ui/ · shared/）
│   ├── fonts/              字体（部署必带，见 §3.4）
│   ├── resources/          托盘 / 文件关联图标
│   ├── scripts/            HiCAD.vbs / HiCAD.cmd / 文件关联 / 重启
│   └── tools/              office2pdf.vbs、inkscape-portable/（CDR 必需）
├── frontend/src/
│   ├── core/               纯逻辑层（引擎 / opener / 测量数学，禁止 import vue）
│   ├── composables/        组合层
│   ├── components/         视图组件
│   ├── stores/             Pinia 状态
│   ├── i18n/               zh-CN / en
│   └── views/              ViewerView / AboutView / ApiView
└── README.md
```

服务端托管两个根（相对 `backend/`）：`--dir`（默认 `dist`，构建产物）与 `--public`（默认 `public`，静态资源）；请求先查 `dist/`，再查 `public/`。

---

## 10. 注意事项

- **源码里的中文不要用 PowerShell 5.1 的 `Get-Content | Set-Content` 往返**：它会按 ANSI（GBK）重写整个文件，中文变乱码且静默损坏。用编辑器改；`> file` 重定向同样是 UTF-16。
- 图标：`backend/public/assets/icon.svg`（顶栏与 favicon）与 `backend/resources/HiCAD.ico`（托盘与文件关联）。