# 门牌分拆 · 双件澄清标注页（题目 179-1 修复交付）

旧 12 号拆成甲、乙两个入口后，地址员在手机上标门牌四角，桌面打开证据却框住另一扇门；
换成重拍照片后旧标注有时会“跟过去”，成为新照片的放行依据。本交付修复该双件澄清页：

- 甲、乙各有独立入口（`/?item=A`、`/?item=B`）、独立原片与重拍版（各两张，共四张原图）；
- 旋转/放大预览后标注的四角，**始终按当前件当前版次的 240×120 原图像素存储**，导出落在同一张原图；
- 标注状态按“件 → 版次”双重隔离，角点附带件号、版次、原图 sha256，跨件/跨版次物理不串用；
- 导出成品为**零外部依赖的单文件 HTML**，内嵌该版完整原图，可断网 `file://` 单独打开。

## 1. 目录结构

```
.
├── src/                    # 前端源码（可从源码重建）
│   ├── index.html          # 双件澄清页
│   ├── app.js              # 标注、隔离、复核、离线导出
│   ├── geometry.js         # 纯几何/隔离/复核规则（无 DOM 依赖，Node 与浏览器共用）
│   ├── photo-A-1.png       # 甲件 原片 v1（240×120，字节与附件基线一致）
│   ├── photo-A-2.png       # 甲件 重拍版 v2
│   ├── photo-B-1.png       # 乙件 原片 v1
│   └── photo-B-2.png       # 乙件 重拍版 v2
├── build.py                # 源码 → dist/，并生成 sha256 清单 manifest.json
├── server.py               # 纯标准库静态服务器（/healthz + no-store）
├── lab.py                  # 题目附件约定的复现入口：python lab.py dist（随机端口）
├── tests/
│   ├── geometry.test.mjs   # node --test：矩阵正反算、隔离、复核规则（12 项）
│   └── test_build.py       # unittest：构建一致性、哈希基线、PNG 合法性（9 项）
├── verification/
│   ├── verify.cjs          # Playwright 端到端核验（390×844 触屏 + 1440×900 离线会话）
│   ├── run.sh              # 一键：重建 dist → 起服务 → 跑核验
│   └── results/            # 实测产物（metrics、报告、截图、两份离线证据 HTML）
├── Dockerfile              # 镜像内执行 build.py 从源码重建并启动
└── docker-compose.yml
```

## 2. 环境要求

- Python 3.12（仅标准库，无 pip 依赖）；本容器固定 `/opt/python-3.12/bin/python3`。
- Node 22（仅核验用）+ 全局 Playwright 1.65 与 Chromium，本容器预装于
  `/opt/node-22` 与 `/home/node/.cache/ms-playwright`。
- 无数据库、无外部服务、无登录账号体系。

## 3. 本地启动命令

### 方式 A：从源码重建后用附件复现入口（推荐，与 `复现入口.md` 一致）

```bash
python build.py            # src/ → dist/，生成 manifest.json
python lab.py dist         # 打印 http://127.0.0.1:<随机端口> 并常驻
# 浏览器打开：
#   甲件 http://127.0.0.1:<端口>/?item=A
#   乙件 http://127.0.0.1:<端口>/?item=B
```

### 方式 B：固定端口本地运行

```bash
python build.py
python server.py dist --host 127.0.0.1 --port 8080
# 打开 http://127.0.0.1:8080/?item=A 与 http://127.0.0.1:8080/?item=B
```

### 方式 C：Docker Compose 一键启动

```bash
docker compose up --build
# 打开 http://localhost:8080/?item=A 、http://localhost:8080/?item=B
```

镜像构建时会在容器内执行 `python build.py`，即**成品可由源码重建**；健康检查命中
`/healthz`。说明：当前隔离容器内没有 Docker 守护进程，未实际执行镜像构建，
但 Dockerfile 内的每一步（`build.py` 重建、`server.py` 启动）均已在宿主机等价命令下实测通过。

## 4. 测试“账号”与试件入口

本应用无登录、无账号。两个测试入口即两个澄清件：

| 入口 | 件号 | 原片 v1 | 重拍版 v2 | 说明 |
| --- | --- | --- | --- | --- |
| `/?item=A` | 甲件 A | photo-A-1.png | photo-A-2.png | 工具栏“改用重拍版/切回原片”切换 |
| `/?item=B` | 乙件 B | photo-B-1.png | photo-B-2.png | 独立草稿，看不到甲件任何角点 |

注意附件素材的合成标志：`photo-A-2.png` 与 `photo-B-2.png` 字节完全相同
（sha256 均为 `8a8d6dea…8405`）。应用不假设重拍照像素必然不同，而是靠
“件+版次+原图 sha256”三重绑定与 `manifest.json` 校验来防止串图。

## 5. 手工验证方式（390×844 Chromium）

1. DevTools 设备工具栏选 iPhone（390×844、触屏、DPR 3），打开 `/?item=A`；
2. 点“旋转 90°”，再点“缩放”切到 **1.25× 放大**；
3. 在图上连续点出四个门牌角——列表与画布即时显示每个角的**原图坐标**；
4. 点“复核当前证据”：四角齐且无代答 → 可复核；点“只有代答” → 立即变待核；
5. 点“改用重拍版”：角点清零并保持待核；切回原片：四角恢复；
6. 点“切换到乙件 B”：乙件为 0 角；浏览器后退/重开 `/?item=A`：甲件四角仍在；
7. 点“导出证据”得到 `evidence-A-v1.html`，断网后双击用浏览器 `file://` 打开，
   应显示件号、照片版次、原图 sha256、内嵌完整原图与红色四点轮廓。

## 6. 自动化验证（本交付已实际执行）

### 6.1 单元测试

```bash
/opt/node-22/bin/node --test tests/geometry.test.mjs     # 12 项全过
/opt/python-3.12/bin/python3 -m unittest discover -s tests  # 9 项全过
```

覆盖：仿射矩阵连乘/求逆、旋转与 1.25× 放大组合的正反算闭合、逆算取整误差、
件+版次存储键隔离、复核规则（四角齐/代答/重拍版待核）、串图角点 sanitize、
构建哈希与附件基线一致、PNG 可解码、ES Module 全相对路径（离线可用）。

### 6.2 端到端核验

```bash
bash verification/run.sh
```

自动重建 dist、随机端口起服务，用 390×844 触屏 Chromium 标注甲乙两件，
再用独立 1440×900 宽屏会话以 `file://` 打开两个导出包裹。最近一次执行
（2026-12-09，Chromium 159.0.8154.6）：**34/34 断言通过，0 失败**。
接触延迟为亚毫秒级，各次运行有正常抖动；下表与 `metrics.json` 记录最后一次运行的权威数值。

### 6.3 题面硬性指标的实测值（来自 verification/results/metrics.json）

| 指标 | 题面阈值 | 实测结果 |
| --- | --- | --- |
| 四角各轴几何误差（甲件，旋转+1.25× 放大后标注） | ≤ 2 原图像素/轴 | 4 角均为 dx=0、dy=0 |
| 四角各轴几何误差（乙件，旋转后标注） | ≤ 2 原图像素/轴 | 4 角均为 dx=0、dy=0 |
| 有效接触 → 标记出现（甲件 4 次，ms） | ≤ 150 ms | 峰值 1.4 ms（1.4 / 0.4 / 0.4 / 0.4） |
| 有效接触 → 标记出现（乙件 4 次，ms） | ≤ 150 ms | 峰值 1.1 ms（1.1 / 0.3 / 0.4 / 0.5） |
| 标注期间单个图面原生像素峰值 | ≤ 120,000 | **72,000**（全程仅一个 300×240 canvas） |
| 切乙件可见甲件角点 | 必须为 0 | 0 |
| 返回甲件恢复角点 | 必须为 4 | 4 |
| 重拍版 v2 角点 | 必须为 0（待核） | 0 |
| 导出内嵌原图与源文件 sha256 | 必须一致 | A、B 两件均逐字节一致（各 405 B 完整原图） |
| 离线证据外部 http(s) 请求 | 必须为 0 | 0 |

两个离线包裹复核结果（均可在宽屏会话独立打开并显示件号、版次、四点轮廓）：

- `verification/results/evidence-A-v1.html`：甲件 A · 原片 v1，可复核；
- `verification/results/evidence-B-v1.html`：乙件 B · 原片 v1，可复核。

截图：`10-mobile-A-annotated.png`、`11-mobile-B-annotated.png`（手机端标注），
`12-widescreen-A-evidence.png`、`13-widescreen-B-evidence.png`（宽屏离线证据）。
完整文字报告见 `verification/results/verification-report.md`。

## 7. 旧实现缺陷 → 修复对照

| 旧代码缺陷（附件 src/app.js） | 后果 | 本交付修复 |
| --- | --- | --- |
| 点击坐标被 `Math.min` 截到画布左上 240×120，且不做视图矩阵逆变换 | 旋转/缩放后存的是画布坐标，桌面证据框住另一扇门 | 统一 `screenToSource(matrix,…)` 显式逆算到 240×120 原图坐标再取整，正反算实测 0 误差 |
| 角点无归属信息，版次切换复用同一闭包状态 | 重拍后旧标注“跟图”成为新照片放行依据 | 状态按件→版次双层存储；每个角点带 `item/version/imageHash`；载入时 sanitize 防御 |
| 每次点击新建 4096×4096 离屏 canvas（1670 万原生像素） | 绘制面积超标、卡顿 | 全程单一 300×240 canvas，实测峰值 72,000 原生像素 |
| 导出用绝对路径 `/app.js`、`/photo-*.png` | `file://` 离线打开资源加载失败 | 全相对路径；原图转 data URL 内嵌，单文件零外链 |
| 代答/角点不足仍可能给出可复核 | 待核件被放行 | `reviewStatus` 硬规则：代答或四角不齐一律待核 |

## 8. 题面条款 → 实现位置

| 题面条款 | 实现 |
| --- | --- |
| 甲乙各有入口、原片与重拍版 | `?item=A/B` + `photo-{A,B}-{1,2}.png`，版次切换见 app.js `#replace` |
| 旋转/缩放后四角仍落同一张原图，误差 ≤2px/轴 | `geometry.js` `viewMatrix/screenToSource`；核验 verify.cjs 套件 A/B |
| 切乙件不沿用甲件、返回甲件可继续 | `draftFor/putDraft` 件→版次隔离；核验“隔离”断言 |
| 切重拍版或仅有代理答复时保持待核 | `reviewStatus`；核验 v2 与 proxy 断言 |
| 接触→标记 ≤150ms | pointerdown 同步重绘，`__clarify.contactLatenciesMs` 实测 |
| 单图面 ≤120,000 原生像素 | 固定 300×240 backing store，`canvasSurfaces` 实测 |
| 导出含该版完整原图、宽屏离线显示件号/版次/轮廓 | app.js 导出器 + verify.cjs `suiteOfflineReopen`（file://、零外链、哈希核对） |
| 保留几何误差、绘图峰值、两件复核结果 | `verification/results/metrics.json` 与 verification-report.md |
