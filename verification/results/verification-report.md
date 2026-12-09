# 街区派送 179 —— 端到端核验报告

生成时间：2026-12-09T03:03:37.574Z
运行环境：159.0.8154.6；Node v22.14.0；视口 390×844（移动端模拟，冷开全新上下文/浏览器）
被测地址：http://127.0.0.1:46533

## 1. 三步等待与地图响应数（题面要求记录）

| 步骤 | 等待（页面内计时 ms） | 外部墙钟 ms | 本地图响应 | 累计地图响应 | 地图分区 |
| --- | ---: | ---: | ---: | ---: | --- |
| 首查：冷开后仅查有日期的柳巷旧单 #old（2024-03-12 → E1） | 204 | 253 | 0（指引前必须为 0） | 0 | 无 |
| 打开街图：#map 当前入口分区 | 457 | 879 | 1 | 1 | e1（/map-e1.json，服务端模拟 450ms） |
| 继续查看相邻入口：地图内「点开相邻入口」 | 458 | 831 | 1 | 2 | next（/map-next.json，服务端模拟 450ms） |

**350ms 考核**：冷首查页面内确认查询→首条可用指引 = **204 ms**（阈值 350ms）；指引出现前 /map-*.json 响应 = **0**；冷开加载后、查询前地图响应 = **0**。

两次额外冷首查重复：#1 页面内 203ms / 墙钟 258ms / 地图 0；#2 页面内 203ms / 墙钟 252ms / 地图 0。

## 2. 竞态：柳巷 old 先发起、槐巷 huai 切换，两响应在途

- 槐巷 H1 出现距竞态起点：104 ms；H1 后观察 800ms 的结果码序列：H1
- H1 之后闪回 E1/柳巷次数：**0**；最终 current.code = H1
- 晚到 old 响应被代次守卫丢弃次数：1；网络层 old 响应晚于 huai：true

## 3. 三个业务闭环

### 3.1 待核（缺日期且两处可通）
- #unknown 结论含「待核」与候选 E1/E2/H1：通过
- 待核单点「确认签收」被拦截；「提交站点待核」后 /journal 存在 PKG-UNKNOWN-04(pending_review)：通过

### 3.2 现场签收（有日期柳巷旧单 → 真实地点 E1 / 柳巷 38 号）
- 凭证与 /journal 均保留真实地点「柳巷 38 号 E1（原柳巷旧 12 号）」，code=E1，status=signed：通过
- 签收按钮转「已签收 ✓」禁用：通过

### 3.3 签收后换牌复查
- #reused（2026-09-02 签发）按当时归属得 E2（当前柳巷 12 号）；
- 复查面板与 /api/plate-audit 证明 PKG-LX-OLD-01 的 storedCode=E1、locationRetained=true，真实地点仍为柳巷 38 号；当前柳巷 12 映射 E2，历史记录未被改写：通过

## 4. 断言清单

| 结果 | 断言 | 细节 |
| --- | --- | --- |
| ✅ PASS | 冷开加载后、查询前地图分区响应数为 0 | mapResponses=0 |
| ✅ PASS | 首查指引编码为 E1（柳巷旧单按 2024-03 签发归属 E1） | {"orderId":"PKG-LX-OLD-01","kind":"old","code":"E1","pending":false,"latencyMs":204} |
| ✅ PASS | 首条可用指引在确认查询后 ≤350ms（页面内计时，题面口径） | 204ms（网络层 old 请求 203ms，主要为服务端 200ms 模拟延迟） |
| ✅ PASS | 首查网络请求确为 /lookup?kind=old 且耗时与 200ms 节拍一致（未等待地图） | networkOldMs=203 |
| ✅ PASS | 外部墙钟（Playwright 可信点击+轮询，含动作调度开销）为合理上限 ≤800ms | 253ms |
| ✅ PASS | 首条指引出现前 /map-*.json 响应数为 0 | mapResponses=0 |
| ✅ PASS | 冷首查无页面 JS 错误 |  |
| ✅ PASS | 打开街图等待约 450ms 且记录到等待值 | 457ms |
| ✅ PASS | 打开街图本步地图响应数=1（/map-e1.json） | {"waitMs":457,"delta":1,"total":1,"partition":"e1"} |
| ✅ PASS | 打开街图后累计地图响应=1 | total=1 |
| ✅ PASS | 网络层确实收到 /map-e1.json 200 | {"url":"/map-e1.json","status":200,"t":1796785411743} |
| ✅ PASS | 街图内可点开当前入口 E1 并显示指引 | 已点开 柳巷 38 号 E1：柳巷 38 号，入口 E1：街口转入柳巷前行约 120 米，门楣为 38 号牌的院门。 |
| ✅ PASS | 点开已加载的当前入口不新增地图响应 | mapResponses=1 |
| ✅ PASS | 查看相邻入口等待约 450ms | 458ms |
| ✅ PASS | 相邻入口本步地图响应数=1（/map-next.json） | {"waitMs":458,"delta":1,"total":2,"partition":"next"} |
| ✅ PASS | 查看相邻入口后累计地图响应=2 | total=2 |
| ✅ PASS | 网络层确实收到 /map-next.json 200 | {"url":"/map-next.json","status":200,"t":1796785412980} |
| ✅ PASS | 相邻分区内可点开 N1 入口 | 已点开 相邻入口 N1：相邻入口 N1：与当前入口相邻，巷内步行可互通。 |
| ✅ PASS | 竞态：槐巷 H1 结果出现 | final=H1 |
| ✅ PASS | 竞态：H1 出现后 800ms 内未闪回柳巷 E1 | flashback=0, transitions=H1 |
| ✅ PASS | 竞态：晚到的柳巷响应被代次守卫丢弃（staleDropped≥1） | staleDropped=1 |
| ✅ PASS | 竞态：网络层可见 old 响应晚于 huai 响应（两次响应确在途） | old@1796785413699 huai@1796785413591 |
| ✅ PASS | 竞态过程无页面 JS 错误 |  |
| ✅ PASS | 冷首查重复#1 ≤350ms 且零地图 | app=203ms wall=258ms maps=0 |
| ✅ PASS | 冷首查重复#2 ≤350ms 且零地图 | app=203ms wall=252ms maps=0 |
| ✅ PASS | 待核单显示「待核」结论 |  |
| ✅ PASS | 待核单同时列出柳巷(E1/E2)与槐巷(H1)候选 |  |
| ✅ PASS | 待核单点击签收被拦截并提示复核 | 该单缺签发日期且柳巷 / 槐巷两处都说得通，已置「待核」，须站点复核确认后才能签收。 |
| ✅ PASS | 待核记录已 POST /sync 并出现在 /journal（status=pending_review） | {"id":"PKG-UNKNOWN-04","kind":"unknown","orderTitle":"日期不明单","printedAddress":"12 号（街名与签发日期均缺失）","issueDate":null,"candidates":["E1","E2","H1"],"status":"pending_review","submittedBy":"D179（派送员）","submittedAt":"2026-12-0 |
| ✅ PASS | 签收凭证出现且单号正确 |  |
| ✅ PASS | 签收凭证保留真实地点「柳巷 38 号 E1（原柳巷旧 12 号…）」 | 真实地点：柳巷 38 号 E1（原柳巷旧 12 号入口，换牌后位置未变） |
| ✅ PASS | 签收凭证记录入口编码 E1 |  |
| ✅ PASS | /journal 中签收行 status=signed、code=E1、location 为真实地点 | {"status":"signed","code":"E1","location":"柳巷 38 号 E1（原柳巷旧 12 号入口，换牌后位置未变）"} |
| ✅ PASS | 签收后按钮变为「已签收 ✓」且禁用（同一单不重复签） | {"disabled":true,"text":"已签收 ✓"} |
| ✅ PASS | 换牌复查前查询「旧号重新分配」得到当前归属 E2（柳巷 12） |  E2 柳巷 12 号 E2 首个可用指引 柳巷 12 号，入口 E2：旧号 12 重新分配后的现入口，位于柳巷中段。 归属辨认： |
| ✅ PASS | 切换到 E2 查询后，已签收凭证的真实地点仍是 E1/柳巷38（未被改写） | 真实地点：柳巷 38 号 E1（原柳巷旧 12 号入口，换牌后位置未变） |
| ✅ PASS | 复查面板展示换牌时间线（2024-09 换38 / 2025-06 12号重分配 E2） |  |
| ✅ PASS | 复查面板确认已签收记录「真实地点已保留」 |  |
| ✅ PASS | 复查面板同时给出当前柳巷 12 号 = E2 的映射 |  |
| ✅ PASS | /api/plate-audit：签收记录 storedCode=E1 且 locationRetained=true | {"storedCode":"E1","retained":true,"loc":"柳巷 38 号 E1（原柳巷旧 12 号入口，换牌后位置未变）"} |
| ✅ PASS | /api/plate-audit：当前柳巷12映射为 E2，与签收真实地点不同（历史不可覆盖） | {"cur12":{"street":"柳巷","number":"12","code":"E2","label":"柳巷 12 号 E2（旧号重分配）"},"stored":"E1"} |
| ✅ PASS | 工作流套件无页面 JS 错误 |  |
| ✅ PASS | 工作流套件无意外 console error |  |

## 5. 截图

- [00-cold-workbench.png](./00-cold-workbench.png)
- [01-first-guidance.png](./01-first-guidance.png)
- [02-map-e1.png](./02-map-e1.png)
- [03-adjacent-n1.png](./03-adjacent-n1.png)
- [04-race-huai.png](./04-race-huai.png)
- [05-pending-review.png](./05-pending-review.png)
- [06-signed-receipt.png](./06-signed-receipt.png)
- [07-plate-audit.png](./07-plate-audit.png)

结论：**全部断言通过**。
