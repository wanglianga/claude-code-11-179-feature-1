# 街区派送 · 街口工作台（题目 179 修复交付）

派送员在街口打开工作台：手机不再等待整条街的旧门牌地图分区下载完才给出去向；
查询按**签发日期**辨认旧单的门牌归属；切换街巷后的晚到响应不会再覆盖新结果；
待核单强制复核；已签收件永久保留签收时的真实地点；换牌复查只读比对、不改写凭证。

本交付在题目附件 `fixture.zip`（`dist/` 旧页面 + `lab.py` 模拟服务器）基础上完成修复，
**保留附件全部 DOM 钩子与 HTTP 协议/节拍**（`#old/#new/#huai/#unknown/#reused/#map/
#adjacent/#sign`、`#result/#mapview/#geo/#receipt`、`GET /lookup?kind=` 裸字符串编码、
`POST /sync`、`GET /journal`、`/map-*.json` 的 450ms 模拟延迟），并新增日期归属领域
模型、按需地图、竞态代次守卫、签收留痕与换牌复查。

> 项目类型：**前端页面 + 本地模拟后端**（派送员直接在页面完成查询/签收/复查业务），
> 按任务约束不要求 OpenAPI/Swagger UI；HTTP 接口见第 9 节。

---

## 1. 目录结构

```
/workspace/179
├── Dockerfile                 # 一键镜像（python:3.12-slim，仅标准库，无 pip 依赖）
├── docker-compose.yml         # 一键 compose：8080 端口 + healthcheck
├── .dockerignore / .gitignore
├── lab.py                     # 题目约定复现入口：python lab.py dist（随机端口并打印地址）
├── server.py                  # 修复版服务器（lab.py 的超集：静态站 + 兼容协议 + /api/*）
├── domain.py                  # 门牌时间线 / 入口目录 / 签发日期归属判定 / 换牌复查纯逻辑
├── tests/
│   └── test_domain.py         # 9 条领域规则单元测试（stdlib unittest）
├── dist/                      # 前端交付物（由服务器直接托管）
│   ├── index.html             # 移动工作台结构 + 内联样式（390×844 优先）
│   ├── app.js                 # 修复版前端（即时指引 / 代次守卫 / 懒加载地图 / 签收复查）
│   ├── map-e1.json            # 柳巷 38 号 E1 历史地图分区（与附件校验和一致，未改数据）
│   ├── map-h1.json            # 槐巷 12 号 H1 分区
│   └── map-next.json          # 相邻入口 N1 分区
└── verification/
    ├── package.json           # 核验脚本依赖声明（playwright 1.65.1）
    ├── run.sh                 # 一键 E2E：自动起服务器 + Playwright 核验
    ├── verify.cjs             # 43 项断言：时序/地图计数/竞态/三业务闭环/截图/报告
    └── results/              # 实际执行产物：metrics.json、verification-report.md、8 张截图
```

---

## 2. 环境要求

- **Python 3.10+**（本任务容器使用 `/opt/python-3.12/bin/python3`，3.12.10）；服务端只用标准库，**无需安装任何 pip 包**。
- 现代 Chromium 内核浏览器（手工验证用；自动化核验使用本机已预装的 Playwright 1.65.1 + Chromium 159）。
- 可选：Node 22 + Playwright（仅运行自动化核验时需要；本容器已全局预装）。
- 可选：Docker / Docker Compose（一键启动；本验证容器内没有 docker CLI，故镜像未在本机实际构建，见第 7.4 节）。

---

## 3. 本地启动命令

### 方式 A：Docker Compose（交付要求的一键启动）

```bash
cd /workspace/179
docker compose up --build -d
# 浏览器打开 http://localhost:8080
docker compose logs -f        # 查看日志
docker compose down           # 停止
```

或直接构建运行：

```bash
docker build -t street-dispatch-179 .
docker run --rm -p 8080:8080 street-dispatch-179
```

容器内服务监听 `0.0.0.0:8080`，健康检查 `GET /healthz` 返回 `{"ok":true,...}`。

### 方式 B：题目附件的复现方式（随机端口，与 `复现入口.md` 一致）

```bash
cd /workspace/179
python lab.py dist
#  stdout 打印形如 http://127.0.0.1:35321 的地址，保持进程运行，浏览器打开即可
```

`lab.py` 是题目 `lab.py` 的兼容入口：随机端口、打印 URL、阻塞驻留；底层使用修复版
`server.hosting()`，因此同样具备 `/api/*` 增强能力。

### 方式 C：固定端口本地运行（便于反复验证）

```bash
cd /workspace/179
python server.py dist --host 127.0.0.1 --port 8080
# 打开 http://127.0.0.1:8080
```

参数：第一个位置参数为静态目录（默认 `./dist`）；`--host` 默认 `127.0.0.1`
（Docker 用 `0.0.0.0`）；`--port` 默认 `8080`，传 `0` 由系统分配随机端口并打印
`SERVER_READY http://127.0.0.1:<端口>`。

> 服务器对题目模拟节拍保持不变：`/lookup?kind=old` 延迟 200ms、其余 kind 20ms；
> `/map-*.json` 延迟 450ms；所有响应带 `Cache-Control: no-store`。

---

## 4. 测试账号与测试试件

本终端是派送员现场工作台，**与附件一致不设登录鉴权**，打开首页即为工作台；
页面顶栏固定显示当班派送员测试工号 **D179**（签收凭证/台账的 `signedBy` 均为 `D179（派送员）`）。

内置 5 个“试件”即全部测试用例，按钮 id 与题目附件完全对应：

| 按钮 id | 试件单号 | 面单地址 | 签发日期 | 服务端 `/lookup` | 正确归属（按签发当时） | 场景 |
| --- | --- | --- | --- | --- | --- | --- |
| `#old` 柳巷旧单 | PKG-LX-OLD-01 | 柳巷 12 号（旧门牌） | 2024-03-12 | `"E1"`（200ms） | **E1 ＝ 现柳巷 38 号**（换牌前 12 号即 E1，入口未变） | 350ms 首查考核 / 现场签收 |
| `#new` 柳巷现址 | PKG-LX-NEW-02 | 柳巷 38 号 | 2025-11-08 | `"E1"` | **E1** | 现址 |
| `#huai` 槐巷旧单 | PKG-HX-OLD-03 | 槐巷 12 号 | 2024-05-20 | `"H1"`（20ms） | **H1**（槐巷 12 号从未变牌） | 竞态切换目标 |
| `#unknown` 日期不明 | PKG-UNKNOWN-04 | 12 号（街名/日期缺失） | 无 | `"待核"`（20ms） | **待核**：E1（柳巷旧12/今38）、E2（柳巷现12）、H1（槐巷12）皆可能 | 待核闭环 |
| `#reused` 旧号重新分配 | PKG-LX-REUSE-05 | 柳巷 12 号（旧号新用） | 2026-09-02 | `"E2"`（20ms） | **E2**（晚于 2025-06 旧号重分配） | 签收后换牌复查 |

台账接口 `GET /journal` 可查看上报记录；复查接口 `GET /api/plate-audit` 返回时间线、
当前门牌映射与已签收记录的真实地点保留比对。

---

## 5. 手工验证方式（390×844 Chromium）

1. 启动服务（第 3 节任一方式），用 Chromium 打开地址；
2. 按 `F12` → 设备工具栏选择 **iPhone 12/13（390×844）** 或自定义 390×844，建议勾选“停用缓存”后 **Ctrl+Shift+R 冷开**；
3. **时序考核**：打开 Network 面板（筛选 `map`），点「柳巷旧单」：
   - 绿色指引卡「E1 柳巷 38 号 E1」应在约 200ms 出现（卡片底部直接打印本次等待 ms 与“指引出现前地图响应 0 次”）；
   - 指引出现前 Network 中**没有任何 `/map-*.json`**；首页加载时也不应有地图分区请求；
   - 页面底部「核验记录」表首行记录等待与响应数。
4. **街图入口**：点「当前街图」→ 约 450ms 后出现道路示意图与两个可点标记/按钮
   （`E1 柳巷38` 当前入口、`N1 相邻` 相邻入口）；点当前入口，`#geo` 显示入口指引且不新增地图请求；
   点相邻入口 → 加载 `/map-next.json`，图上可继续点开 N1。
5. **竞态**：快速依次点「柳巷旧单」→（约 70ms 后）「槐巷旧单」，保持两个请求在途；
   槐巷 H1 卡出现后继续等待约 1s，结果应始终为 **H1 槐巷 12 号**，不得闪回 E1/柳巷
   （晚到的 old 响应被代次守卫丢弃，「核验记录」说明中可见拦截次数）。
6. **三个业务闭环**：
   - **待核**：点「日期不明」→ 琥珀色「待核」卡与 E1/E2/H1 候选；点「确认签收」被拦截提示；点「提交站点待核」→ 按钮变「已提交站点待核 ✓」，站点台账出现 `PKG-UNKNOWN-04 · pending_review`。
   - **现场签收**：点「柳巷旧单」→「确认签收」→ 绿色凭证出现，`真实地点：柳巷 38 号 E1（原柳巷旧 12 号入口，换牌后位置未变）`，台账出现 `PKG-LX-OLD-01 · signed · E1`；签收按钮变「已签收 ✓」禁用。
   - **签收后换牌复查**：点「旧号重新分配」得到 E2（当前柳巷 12 号）；再点「换牌复查」→
     面板展示 2024-09 换牌（12→38，E1 不变）与 2025-06 旧号重分配（12→E2）时间线、
     当前门牌表，以及 `PKG-LX-OLD-01` 的「真实地点已保留 ✓」——凭证仍为 E1/柳巷 38，未被 E2 覆盖。

---

## 6. 自动化验证（本任务已实际执行）

### 6.1 领域规则单元测试

```bash
cd /workspace/179
/opt/python-3.12/bin/python3 -m unittest discover -s tests -v
# Ran 9 tests ... OK
```

覆盖：有日期柳巷旧单→E1、柳巷38→E1、槐巷12→H1、缺日期歧义→待核、重分配后柳巷12→E2、
旧协议编码表、时间线顺序、复查时签收真实地点不被当前映射改写、公开目录不含隐私字段。

### 6.2 Playwright 端到端核验（390×844 Chromium 冷开）

```bash
cd /workspace/179
bash verification/run.sh
```

`run.sh` 会自动用 Python 标准库服务器在随机端口启动本交付、用全局 Playwright 1.65.1
启动 Chromium（iPhone 13 模拟：390×844 / touch / DSF3，每个套件全新浏览器上下文），
执行 43 项断言并产出：

- `verification/results/metrics.json`：全部原始计时、网络响应、竞态转换序列、断言结果；
- `verification/results/verification-report.md`：人读报告（含三步记录表与全部断言）；
- `verification/results/00..07-*.png`：冷工作台、首指引、E1 街图、N1 相邻图、竞态 H1、
  待核、签收凭证、换牌复查全页截图。

若在没有全局 Playwright 的机器上运行：`cd verification && npm install`（npm 已配置
npmmirror 源）并 `npx playwright install chromium`，然后 `node verify.cjs`
（或 `BASE_URL=http://127.0.0.1:8080 node verify.cjs` 复用已启动的服务器）。

### 6.3 最近一次执行结果（2026-12-09 03:03 UTC，Chromium 159.0.8154.6，43/43 通过）

题面要求记录的三步等待与地图响应数（页面内 `performance` 时钟，服务端模拟延迟见括号）：

| 步骤 | 等待 ms | 外部墙钟 ms | 本地图响应 | 累计地图响应 | 分区 |
| --- | ---: | ---: | ---: | ---: | --- |
| **首查**：冷开后仅查有日期的柳巷旧单 `#old` | **204**（阈值 350） | 253 | **0**（指引前必须为 0） | 0 | 无；网络层 `/lookup?kind=old` 实测 203ms（服务端 200ms 节拍） |
| **打开街图**：`#map` 当前入口 | **457**（地图 450ms 节拍） | 879 | **1** | 1 | `/map-e1.json` → 柳巷 38 号 E1 |
| **继续查看相邻入口**：地图内「点开相邻入口」 | **458**（地图 450ms 节拍） | 831 | **1** | 2 | `/map-next.json` → 相邻入口 N1 |

补充实测：

- 冷开加载后、任何查询前 `/map-*.json` 请求数 = **0**；两次额外冷首查重复分别为
  **203ms / 203ms**（墙钟 258/252ms），地图响应均为 0。
- 竞态（页面内以 70ms 固定间隔派发 `#old`→`#huai`，保证两响应在途）：H1 于竞态起点后
  **104ms** 出现；随后 800ms 内 `#result` 结果码序列仅 `H1`，**闪回柳巷 0 次**；
  代次守卫丢弃晚到 old 响应 **1 次**；网络响应时间 huai 早于 old（old 确为晚到）。
- 三个业务闭环全部断言通过：待核拦截+提交入台账；现场签收凭证与 `/journal` 均保留
  `柳巷 38 号 E1（原柳巷旧 12 号…）`；换牌复查 `/api/plate-audit` 返回
  `PKG-LX-OLD-01.storedCode=E1, locationRetained=true`，而当前柳巷 12 映射为 E2。
- 两个套件均无未捕获页面异常、无意外 console error。

> 数值随机器负载有几毫秒至几十毫秒波动（地图步主要由服务端 450ms sleep 决定）；
> 判定口径是页面内“查询处理器入口 → 指引卡渲染”的差值，与 Playwright 动作调度开销无关；
> 多轮运行首查页面内计时稳定在约 203–207ms（一次高负载重复探测中为 234ms），
> 距 350ms 阈值有充足余量。逐次精确值见 `verification/results/metrics.json` 与
> `verification/results/verification-report.md`。

### 6.4 与题目原始 `lab.py` 的兼容性实测

额外用**附件原始 `lab.py`**（不含 `/api/*` 路由）托管本交付的 `dist/` 跑了同一套关键流程：
冷加载零地图、old 指引 204ms、`#map` 仅请求 `/map-e1.json`、当前入口可点、待核提交、
签收真实地点、换牌复查走前端 `/journal` + 内置时间线兜底渲染均通过，无页面错误
（`COMPAT_OK`）。即无论评测方使用本交付的 `server.py` 还是题目原 `lab.py`，页面都可工作。

### 6.5 Docker 验证说明（如实记录）

本任务的执行容器内**没有 docker / podman / buildah，也没有 `/var/run/docker.sock`**，
因此 Docker 镜像未在该环境实际构建；Dockerfile 与 Compose 按标准 `python:3.12-slim`
编写且应用零第三方依赖，在具备 Docker 的环境执行第 3.1 节命令即可一键启动。
应用本身已通过同一 Python 3.12 标准库服务器在 `127.0.0.1` 完成全部实测。

---

## 7. 题面条款 → 实现与证据对照

| 题面要求 | 修复实现 | 验证证据 |
| --- | --- | --- |
| 手机要等整条街旧地图下载完才显示去向（旧缺陷） | 删除启动时 `Promise.all(['e1','h1','next'])` 预载与查询前 `await 预载`；地图仅在点「当前街图/相邻入口」时按需 `fetch` | 冷加载地图请求 0；首查 203ms 且指引前地图响应 0 |
| 仅查有日期旧单，首指引 ≤350ms | 查询只走 `/lookup` 编码 + 内置公开入口目录同步渲染，不等待地图/其他接口 | 页面内 203ms（阈值 350），重复 203/204ms；外部墙钟 229ms |
| 首指引前不下载任何历史地图分区 | 同上；计量器在指引渲染时快照 `mapResponses` | 断言 `mapResponsesAtGuidance===0`；Network/Playwright 响应计数一致 |
| 进入街图后可点开当前入口和相邻入口 | Canvas 道路图 + HTML 标记按钮与大号入口按钮（`#map-marker-current/-adjacent`、`#map-entrance-current/-adjacent`），点击更新 `#geo`/切换分区 | 断言 E1、N1 点击后 `#geo` 文案正确；点已加载入口不新增地图响应 |
| 先发柳巷再切槐巷、两响应在途，H1 后不闪回柳巷 | 查询代次令牌 `queryEpoch`：仅最新代次渲染，晚到响应计数丢弃；地图切换另有 `mapEpoch` 防旧图覆盖 | 确定性竞态：序列仅 H1、闪回 0、`staleDropped=1`、网络证明 old 晚于 huai |
| 柳巷旧12→38、E1 未变；旧12后分给 E2；槐巷12→H1 | `domain.py` 入口目录 + 2024-09-01/2025-06-01 时间线；前端同构目录与试件依据文案；地图数据沿用附件原文件（校验和不变） | 9 条单测 + E2E 归属断言 + 复查 API 断言 |
| 签发日期约束旧单；有日期按当时归属 | `resolve_order()` 以签发日期对照换牌/重分配日期判定；前端卡片展示归属依据 | old→E1、new→E1、huai→H1、reused→E2 全部断言 |
| 缺日期且两处都说得通须待核 | 无日期/歧义一律 `pending_review`，候选 E1/E2/H1；待核不可签收，可「提交站点待核」入 `/sync` 台账 | 待核卡、签收拦截、`/journal` 中 `pending_review` 行 |
| 站点只公开入口指引 | `/api/catalog` 与页面仅暴露入口编码/公开指引/分区名，无收件人隐私字段；地图为道路几何 | 单测 `test_catalog_only_public_entrance_guidance` |
| 已签收件保留真实地点 | 签收行携带 `location`（签收时物理入口）并 POST `/sync`；服务端 `journal.setdefault(id,...)` 不覆盖；凭证与台账展示真实地点；复查只读 | 凭证/`/journal`/`/api/plate-audit` 三处均为 E1/柳巷38，`locationRetained=true`，切换 E2 查询后凭证不变 |
| 记录首查/打开街图/相邻入口的等待与地图响应数 | 页面「核验记录」表面板实时记录；`window.__delivery.getMetrics()`；E2E 落 `metrics.json` 与报告表 | 第 6.3 节表格 + `verification/results/` |
| 分别完成待核、现场签收、签收后换牌复查 | `verify.cjs` 套件 B 三场景全流程驱动并截图 05/06/07 | 43/43 断言通过 |
| 可一键启动的 Dockerfile / Compose | 根目录 `Dockerfile` + `docker-compose.yml`（8080、healthcheck、无第三方依赖） | 配置已静态检查；镜像构建受环境无 docker 限制未执行（见 6.5） |
| README 含启动命令、测试账号、验证方式 | 本文件第 3、4、6 节 | — |

---

## 8. HTTP 接口一览（兼容附件协议 + 新增）

| 方法/路径 | 说明 | 兼容节拍/行为 |
| --- | --- | --- |
| `GET /`、`GET /app.js`、`GET /index.html`、`GET /map-e1.json` 等静态文件 | 托管 `dist/` | 全部 `Cache-Control: no-store`；`/map-*` 额外 sleep 450ms；`/plate-A.png` 560ms、`/plate-B.png` 50ms、`/detail-A*`、`/east.png` 240ms（保留附件钩子） |
| `GET /lookup?kind=old\|new\|huai\|unknown\|reused` | 试件编码查询，返回**裸 JSON 字符串** `"E1"/"E1"/"H1"/"待核"/"E2"` | old sleep 200ms，其余 20ms（与附件 lab.py 完全一致） |
| `POST /sync` | 签收/待核上报，body 为行数组；写入内存台账 | 保留附件“首次且 >2 行只确认前 2 个 id”的模拟确认逻辑；同 id `setdefault` 保留首条（真实地点不可改写） |
| `GET /journal` | 台账全部行 | 与附件一致 |
| `GET /healthz` | 健康检查 | 新增 |
| `GET /api/catalog` | 站点公开入口指引目录（E1/E2/H1/N1） | 新增 |
| `GET /api/orders` | 五个试件元数据（含签发日期、场景、依据） | 新增 |
| `GET /api/resolve?kind=...` | 日期归属完整判定（status/code/entrance/basis/candidates） | 与 `/lookup` 相同延迟 |
| `GET /api/plate-audit` | 换牌复查：时间线 + 当前门牌 + 台账签收记录真实地点保留比对 | 新增；前端在旧 lab 下用 `/journal`+内置时间线兜底 |

> 演示服务器的台账为进程内存储（与题目 `lab.py` 一致），重启即清空；
> 生产化时把 `server.py` 的 `journal` 换成数据库即可，前端协议无需改动。

## 9. 判定规则（领域模型摘要）

- 时间线：`2024-09-01` 柳巷旧 12 号换牌为 38 号，**入口 E1 不变**；`2025-06-01` 旧号 12
  重新分配给 **E2**；槐巷 12 号始终为 **H1**；N1 为相邻入口。
- 有签发日期的柳巷 12 号单：签发日早于 2025-06-01（重分配）→ 当时归属 **E1**
  （2024-09 后旧 12 已挂 38 号牌，物理入口仍是 E1）；不早于该日 → **E2**。
- 柳巷 38 号 → E1；槐巷 12 号 → H1。
- 无签发日期（或地址无法确定街巷）且多个入口都可解释 → `pending_review / 待核`，
  不给出唯一指引、不允许直接签收。
- 签收行的 `location` 是签收时刻的真实物理地点，任何后续换牌/复查都只做只读比对。

## 10. 常见问题

- **端口被占用**：`python server.py dist --port 8090`，或改 `docker-compose.yml` 端口映射。
- **想跑自己的浏览器**：自动化脚本默认用 Playwright 自带 Chromium；手工验证用任意
  Chromium 内核浏览器开 `http://127.0.0.1:8080` 并设 390×844 视口即可。
- **页面底部核验表是“本次页面会话”的实时记录**；跨浏览器/多次运行的权威数值以
  `verification/results/metrics.json`（E2E 脚本独立采集网络事件 + 页面内指标）为准。
