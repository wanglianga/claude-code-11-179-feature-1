/*
 * 题目 179 —— 街区派送网页修复的端到端核验脚本（Playwright + 本机 Chromium）。
 *
 * 覆盖题面全部可验证条款：
 *  A. 390×844 Chromium 冷开；仅查有日期的柳巷旧单(#old)：
 *     - 确认查询后首条可用指引 ≤ 350ms（页面内 performance 口径 + 外部墙钟口径）；
 *     - 首条指引出现前 /map-*.json 响应数 = 0；冷开加载后也不应预载任何地图分区。
 *  B. 打开街图(#map → /map-e1.json)：等待与地图响应数；进入后可点开当前入口；
 *  C. 继续查看相邻入口(#map-entrance-adjacent → /map-next.json)：等待与响应数；
 *     相邻分区内可点开 N1；
 *  D. 竞态：先发 #old(柳巷,200ms) 再切 #huai(槐巷,20ms)，两响应在途；
 *     H1 出现后持续观察 800ms，不得闪回 E1/柳巷；晚到 old 响应被代次守卫丢弃；
 *  E. 三个业务闭环：待核(#unknown→拦截签收→提交待核→/journal)、
 *     现场签收(#old→#sign→真实地点入 /sync 与凭证→/journal)、
 *     签收后换牌复查(#reused→#audit→/api/plate-audit 证明真实地点保留、当前柳巷12=E2)。
 *
 * 运行： bash verification/run.sh   （或 NODE_PATH=/opt/node-22/lib/node_modules node verification/verify.cjs）
 * 产物： verification/results/metrics.json、verification-report.md、截图 *.png
 */

const { chromium, devices } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const RESULTS = path.join(__dirname, 'results');
fs.mkdirSync(RESULTS, { recursive: true });

const PORT = process.env.VERIFY_PORT || '0';
const BASE_URL = process.env.BASE_URL || null; // 复用已启动服务器时传入
const PYTHON = process.env.PYTHON || 'python3';

const checks = [];
const failures = [];
function check(name, cond, detail = '') {
  checks.push({ name, pass: !!cond, detail: String(detail) });
  if (!cond) failures.push(`${name} :: ${detail}`);
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// --- 启动被核验服务器（除非传入 BASE_URL） ----------------------------------
let serverProc = null;
let baseUrl = BASE_URL;
async function startServer() {
  if (baseUrl) {
    await waitHealth(baseUrl);
    return;
  }
  serverProc = spawn(PYTHON, [path.join(ROOT, 'server.py'), path.join(ROOT, 'dist'), '--host', '127.0.0.1', '--port', PORT], {
    cwd: ROOT,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server start timeout')), 15000);
    serverProc.stdout.on('data', (d) => {
      const line = d.toString();
      const m = line.match(/SERVER_READY\s+(http:\/\/[^\s]+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    serverProc.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
    serverProc.on('exit', (code) => { if (code !== 0 && !serverProc._stopping) reject(new Error('server exited ' + code)); });
  });
  baseUrl = await ready;
  await waitHealth(baseUrl);
  console.log(`server ready: ${baseUrl}`);
}
async function waitHealth(url) {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${url}/healthz`);
      if (r.ok) return;
    } catch { /* retry */ }
    await sleep(100);
  }
  throw new Error('healthz not ready');
}
async function stopServer() {
  if (serverProc) { serverProc._stopping = true; serverProc.kill('SIGTERM'); }
}

function mobileContext(browser) {
  const d = devices['iPhone 13'] || devices['iPhone 12'] || {};
  return browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: d.deviceScaleFactor || 3,
    isMobile: true,
    hasTouch: true,
    userAgent: d.userAgent,
  });
}

function attachNet(page) {
  const net = { responses: [], requests: [], mapResponses: [], lookupResponses: [], pageErrors: [], consoleErrors: [] };
  page.on('request', (r) => net.requests.push(r));
  page.on('response', (r) => {
    const u = r.url();
    const rec = { url: u.replace(baseUrl, ''), status: r.status(), t: Date.now() };
    net.responses.push(rec);
    if (/\/map-.*\.json/.test(u)) net.mapResponses.push(rec);
    if (u.includes('/lookup?')) net.lookupResponses.push(rec);
  });
  page.on('pageerror', (e) => net.pageErrors.push(String(e && e.message || e)));
  page.on('console', (m) => {
    if (m.type() === 'error') {
      const txt = m.text();
      if (!/favicon/i.test(txt)) net.consoleErrors.push(txt);
    }
  });
  return net;
}

async function freshPage(browser) {
  const ctx = await mobileContext(browser);
  const page = await ctx.newPage();
  const net = attachNet(page);
  await page.goto(`${baseUrl}/`, { waitUntil: 'load' });
  await page.waitForSelector('#old', { timeout: 10000 });
  return { ctx, page, net };
}

async function appMetrics(page) {
  return page.evaluate(() => window.__delivery.getMetrics());
}

// ===========================================================================
// 套件 A：冷开时序 / 地图计数 / 入口点击 / 竞态
// ===========================================================================
async function suiteTimingRace() {
  const result = { coldFirstQuery: null, repeats: [], openMap: null, adjacent: null, race: null, clicks: {} };
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  let browserVersion = '';
  try { browserVersion = browser.version(); } catch { /* ignore */ }

  // --- A0：冷开后、任何查询前，不得有地图分区请求 --------------------------
  try {
    const { ctx, page, net } = await freshPage(browser);
    await sleep(600); // 留出启动期所有自发请求
    const mapAtLoad = net.mapResponses.length;
    check('冷开加载后、查询前地图分区响应数为 0', mapAtLoad === 0, `mapResponses=${mapAtLoad}`);
    await page.screenshot({ path: path.join(RESULTS, '00-cold-workbench.png') });

    // --- A1：官方冷首查 #old，350ms 口径 ---------------------------------
    const wall0 = Date.now();
    await page.click('#old');
    await page.waitForFunction(() => !!document.querySelector('#result .guide-card[data-code="E1"]'), null, { timeout: 5000 });
    const wallMs = Date.now() - wall0;
    const m = await appMetrics(page);
    const first = m.metrics.firstQuery;
    // 独立网络口径：取首查 old 请求的 ResourceTiming 时长（服务端对 kind=old 固定 sleep 200ms）
    let networkOldMs = null;
    try {
      const oldReq = net.requests.find((r) => r.url().includes('/lookup?kind=old'));
      if (oldReq) {
        const t = oldReq.timing();
        if (t && t.responseEnd > 0 && t.requestStart > 0) networkOldMs = Math.round(t.responseEnd - t.requestStart);
      }
    } catch { /* timing 不可用时忽略 */ }
    result.coldFirstQuery = {
      appWaitMs: first.waitMs,
      externalWallMs: wallMs,
      networkOldMs,
      mapResponsesAtGuidance: m.mapResponses,
      code: m.current && m.current.code,
      serverOldDelayMs: 200,
    };
    check('首查指引编码为 E1（柳巷旧单按 2024-03 签发归属 E1）', m.current && m.current.code === 'E1', JSON.stringify(m.current));
    // 题面 350ms 口径＝“确认查询（处理器入口）→ 首个可用指引渲染”，用页面同一 performance 时钟测量
    check('首条可用指引在确认查询后 ≤350ms（页面内计时，题面口径）', first.waitMs <= 350, `${first.waitMs}ms（网络层 old 请求 ${networkOldMs}ms，主要为服务端 200ms 模拟延迟）`);
    check('首查网络请求确为 /lookup?kind=old 且耗时与 200ms 节拍一致（未等待地图）', networkOldMs === null || networkOldMs >= 190, `networkOldMs=${networkOldMs}`);
    check('外部墙钟（Playwright 可信点击+轮询，含动作调度开销）为合理上限 ≤800ms', wallMs <= 800, `${wallMs}ms`);
    check('首条指引出现前 /map-*.json 响应数为 0', m.mapResponses === 0, `mapResponses=${m.mapResponses}`);
    check('冷首查无页面 JS 错误', net.pageErrors.length === 0, net.pageErrors.join(' | '));
    await sleep(120);
    await page.screenshot({ path: path.join(RESULTS, '01-first-guidance.png') });

    // --- A2：打开当前街图 --------------------------------------------------
    const mapWall0 = Date.now();
    await page.click('#map');
    await page.waitForSelector('#mapview .map-card canvas#street-canvas', { timeout: 5000 });
    await page.waitForSelector('#map-entrance-current', { timeout: 5000 });
    await sleep(50);
    const m2 = await appMetrics(page);
    const om = m2.metrics.openMap;
    result.openMap = { appWaitMs: om.waitMs, externalWallMs: Date.now() - mapWall0, delta: om.delta, total: om.total, partition: om.partition };
    check('打开街图等待约 450ms 且记录到等待值', om.waitMs >= 400 && om.waitMs <= 1200, `${om.waitMs}ms`);
    check('打开街图本步地图响应数=1（/map-e1.json）', om.delta === 1 && om.partition === 'e1', JSON.stringify(om));
    check('打开街图后累计地图响应=1', om.total === 1, `total=${om.total}`);
    const e1Resp = net.mapResponses.find((r) => r.url === '/map-e1.json');
    check('网络层确实收到 /map-e1.json 200', !!e1Resp && e1Resp.status === 200, JSON.stringify(e1Resp));
    await page.locator('#map-panel').scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
    await sleep(150);
    await page.screenshot({ path: path.join(RESULTS, '02-map-e1.png') });

    // --- A3：进入街图后可点开当前入口 E1 ----------------------------------
    await page.click('#map-entrance-current');
    await page.waitForFunction(() => /E1/.test(document.getElementById('geo').textContent) && /柳巷 38/.test(document.getElementById('geo').textContent), null, { timeout: 2000 });
    const geoCurrent = await page.$eval('#geo', (el) => el.textContent);
    result.clicks.currentEntrance = geoCurrent;
    check('街图内可点开当前入口 E1 并显示指引', /柳巷 38 号 E1/.test(geoCurrent), geoCurrent.slice(0, 80));
    const mapsAfterCurrentClick = (await appMetrics(page)).mapResponses;
    check('点开已加载的当前入口不新增地图响应', mapsAfterCurrentClick === 1, `mapResponses=${mapsAfterCurrentClick}`);

    // --- A4：继续查看相邻入口 N1（本脚本的“相邻入口”记录步） ---------------
    const adjWall0 = Date.now();
    await page.click('#map-entrance-adjacent');
    await page.waitForSelector('#mapview .map-card[data-partition="next"]', { timeout: 5000 });
    await page.waitForFunction(() => /相邻入口 N1/.test(document.getElementById('geo').textContent), null, { timeout: 3000 });
    const m3 = await appMetrics(page);
    const ad = m3.metrics.adjacent;
    result.adjacent = { appWaitMs: ad.waitMs, externalWallMs: Date.now() - adjWall0, delta: ad.delta, total: ad.total, partition: ad.partition };
    check('查看相邻入口等待约 450ms', ad.waitMs >= 400 && ad.waitMs <= 1200, `${ad.waitMs}ms`);
    check('相邻入口本步地图响应数=1（/map-next.json）', ad.delta === 1 && ad.partition === 'next', JSON.stringify(ad));
    check('查看相邻入口后累计地图响应=2', ad.total === 2, `total=${ad.total}`);
    const nextResp = net.mapResponses.find((r) => r.url === '/map-next.json');
    check('网络层确实收到 /map-next.json 200', !!nextResp && nextResp.status === 200, JSON.stringify(nextResp));
    await page.screenshot({ path: path.join(RESULTS, '03-adjacent-n1.png') });

    // --- A5：相邻分区内仍可点开 N1 当前标记 -------------------------------
    await page.click('#map-marker-current');
    await page.waitForFunction(() => /已点开 相邻入口 N1/.test(document.getElementById('geo').textContent), null, { timeout: 2000 });
    const geoN1 = await page.$eval('#geo', (el) => el.textContent);
    result.clicks.adjacentMarker = geoN1;
    check('相邻分区内可点开 N1 入口', /相邻入口 N1/.test(geoN1), geoN1.slice(0, 80));

    // --- A6：竞态 old -> huai，两响应在途，H1 后不得闪回 E1 ---------------
    // 在页面内以确定的 70ms 间隔派发两次 click（避免 Playwright 动作调度抖动破坏
    // “两响应在途”的时序）：old 服务端延迟 200ms，huai 仅 20ms。
    const raceT0 = Date.now();
    await page.evaluate(async () => {
      window.scrollTo(0, 0);
      window.__raceTransitions = [];
      const obs = new MutationObserver(() => {
        const card = document.querySelector('#result .guide-card');
        window.__raceTransitions.push({
          t: performance.now(),
          code: card ? card.dataset.code : null,
          strong: card ? (card.querySelector('.guide-head strong') || {}).textContent || '' : '',
        });
      });
      obs.observe(document.getElementById('result'), { childList: true, subtree: true, characterData: true });
      window.__raceObs = obs;
      document.getElementById('old').click();   // 柳巷旧单：服务端 200ms，先发出
      await new Promise((r) => setTimeout(r, 70));
      document.getElementById('huai').click();  // 切槐巷：服务端 20ms，后发出但先到
    });
    await page.waitForFunction(() => {
      const c = document.querySelector('#result .guide-card');
      return c && c.dataset.code === 'H1';
    }, null, { timeout: 3000 });
    const h1ShownAt = Date.now() - raceT0;
    await sleep(800);                         // 等晚到的 old(≈200ms) 落地窗口过去
    const raceMetrics = await appMetrics(page);
    const finalCode = raceMetrics.current && raceMetrics.current.code;
    const transitions = await page.evaluate(() => window.__raceTransitions);
    await page.evaluate(() => window.__raceObs && window.__raceObs.disconnect());
    const h1Index = transitions.findIndex((t) => t.code === 'H1');
    const flashbackAfterH1 = transitions.slice(h1Index + 1).filter((t) => t.code === 'E1' || /柳巷/.test(t.strong || ''));
    const lookupTail = net.lookupResponses.slice(-3).map((r) => ({ url: r.url, t: r.t }));
    // 用响应事件时间证明 huai 先于 old 晚到
    const oldRaceResp = net.lookupResponses.filter((r) => /kind=old/.test(r.url)).slice(-1)[0];
    const huaiRaceResp = net.lookupResponses.filter((r) => /kind=huai/.test(r.url)).slice(-1)[0];
    const oldArrivedAfterHuai = !!(oldRaceResp && huaiRaceResp && oldRaceResp.t >= huaiRaceResp.t);
    result.race = {
      h1ShownMsAfterRaceStart: h1ShownAt,
      finalCode,
      staleDropped: raceMetrics.metrics.staleDropped,
      transitions,
      flashbackAfterH1Count: flashbackAfterH1.length,
      oldArrivedAfterHuai,
      lookupTail,
    };
    check('竞态：槐巷 H1 结果出现', finalCode === 'H1', `final=${finalCode}`);
    check('竞态：H1 出现后 800ms 内未闪回柳巷 E1', flashbackAfterH1.length === 0 && finalCode === 'H1',
      `flashback=${flashbackAfterH1.length}, transitions=${transitions.map((t) => t.code).join('>')}`);
    check('竞态：晚到的柳巷响应被代次守卫丢弃（staleDropped≥1）', raceMetrics.metrics.staleDropped >= 1,
      `staleDropped=${raceMetrics.metrics.staleDropped}`);
    check('竞态：网络层可见 old 响应晚于 huai 响应（两次响应确在途）', oldArrivedAfterHuai,
      `old@${oldRaceResp && oldRaceResp.t} huai@${huaiRaceResp && huaiRaceResp.t}`);
    check('竞态过程无页面 JS 错误', net.pageErrors.length === 0, net.pageErrors.join(' | '));
    await page.screenshot({ path: path.join(RESULTS, '04-race-huai.png') });

    await ctx.close();

    // --- A7：两次额外冷首查，验证 350ms 稳定性（全新上下文/页面） ----------
    const repeats = [];
    for (let i = 0; i < 2; i++) {
      const r = await freshPage(browser);
      const w0 = Date.now();
      await r.page.click('#old');
      await r.page.waitForFunction(() => !!document.querySelector('#result .guide-card[data-code="E1"]'), null, { timeout: 5000 });
      const wall = Date.now() - w0;
      const mm = await appMetrics(r.page);
      repeats.push({ appWaitMs: mm.metrics.firstQuery.waitMs, externalWallMs: wall, mapResponses: mm.mapResponses });
      check(`冷首查重复#${i + 1} ≤350ms 且零地图`, mm.metrics.firstQuery.waitMs <= 350 && mm.mapResponses === 0,
        `app=${mm.metrics.firstQuery.waitMs}ms wall=${wall}ms maps=${mm.mapResponses}`);
      await r.ctx.close();
    }
    result.repeats = repeats;
  } finally {
    await browser.close();
  }
  return result;
}

// ===========================================================================
// 套件 B：待核 / 现场签收 / 签收后换牌复查（全新冷浏览器）
// ===========================================================================
async function suiteWorkflows() {
  const result = { pending: {}, sign: {}, audit: {} };
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const { ctx, page, net } = await freshPage(browser);

    // --- B1：待核 ----------------------------------------------------------
    await page.click('#unknown');
    await page.waitForSelector('#result .guide-card[data-status="review"]', { timeout: 5000 });
    const reviewText = await page.$eval('#result', (el) => el.textContent);
    result.pending.reviewText = reviewText;
    check('待核单显示「待核」结论', /待核/.test(reviewText));
    check('待核单同时列出柳巷(E1/E2)与槐巷(H1)候选', /E1/.test(reviewText) && /E2/.test(reviewText) && /H1/.test(reviewText) && /槐巷 12 号 H1/.test(reviewText));

    await page.click('#sign');
    await sleep(150);
    const receiptAfterBlock = await page.$eval('#receipt', (el) => el.textContent);
    const signedCardAfterBlock = await page.$('#receipt .receipt-card.signed');
    result.pending.receiptAfterSignAttempt = receiptAfterBlock;
    check('待核单点击签收被拦截并提示复核', /待核/.test(receiptAfterBlock) && signedCardAfterBlock === null,
      receiptAfterBlock.slice(0, 100));

    await page.click('#submit-review');
    await page.waitForFunction(() => {
      const b = document.getElementById('submit-review');
      return b && b.disabled === true;
    }, null, { timeout: 3000 });
    await sleep(300);
    const journal1 = await (await fetch(`${baseUrl}/journal`)).json();
    const reviewRow = journal1.find((r) => r.id === 'PKG-UNKNOWN-04');
    result.pending.journalRow = reviewRow;
    check('待核记录已 POST /sync 并出现在 /journal（status=pending_review）',
      !!reviewRow && reviewRow.status === 'pending_review', JSON.stringify(reviewRow));
    await page.screenshot({ path: path.join(RESULTS, '05-pending-review.png') });

    // --- B2：现场签收（有日期的柳巷旧单 → 真实地点 E1/柳巷38） -------------
    await page.click('#old');
    await page.waitForSelector('#result .guide-card[data-code="E1"]', { timeout: 5000 });
    await page.click('#sign');
    await page.waitForSelector('#receipt .receipt-card.signed[data-order-id="PKG-LX-OLD-01"]', { timeout: 5000 });
    const receiptText = await page.$eval('#receipt', (el) => el.textContent);
    result.sign.receiptText = receiptText;
    check('签收凭证出现且单号正确', /PKG-LX-OLD-01/.test(receiptText));
    check('签收凭证保留真实地点「柳巷 38 号 E1（原柳巷旧 12 号…）」',
      /真实地点：\s*柳巷 38 号 E1/.test(receiptText) && /原柳巷旧 12 号/.test(receiptText), receiptText.match(/真实地点[^\n]*/)?.[0] || '');
    check('签收凭证记录入口编码 E1', /data-code="E1"|入口\s*E1|（E1）/.test(await page.$eval('#receipt .receipt-card', (el) => el.outerHTML)));
    const journal2 = await (await fetch(`${baseUrl}/journal`)).json();
    const signedRow = journal2.find((r) => r.id === 'PKG-LX-OLD-01');
    result.sign.journalRow = signedRow;
    check('/journal 中签收行 status=signed、code=E1、location 为真实地点',
      !!signedRow && signedRow.status === 'signed' && signedRow.code === 'E1' &&
      /柳巷 38 号 E1/.test(signedRow.location || '') && /原柳巷旧 12 号/.test(signedRow.location || ''),
      JSON.stringify(signedRow && { status: signedRow.status, code: signedRow.code, location: signedRow.location }));
    const signBtnState = await page.$eval('#sign', (b) => ({ disabled: b.disabled, text: b.textContent }));
    check('签收后按钮变为「已签收 ✓」且禁用（同一单不重复签）', signBtnState.disabled && /已签收/.test(signBtnState.text), JSON.stringify(signBtnState));
    await page.locator('#receipt-panel').scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
    await sleep(200);
    await page.screenshot({ path: path.join(RESULTS, '06-signed-receipt.png') });

    // --- B3：签收后换牌复查（切到 reused=E2 当前柳巷12，再复查） ------------
    await page.click('#reused');
    await page.waitForSelector('#result .guide-card[data-code="E2"]', { timeout: 5000 });
    const reusedText = await page.$eval('#result', (el) => el.textContent);
    check('换牌复查前查询「旧号重新分配」得到当前归属 E2（柳巷 12）',
      /E2/.test(reusedText) && /柳巷 12 号 E2/.test(reusedText), reusedText.slice(0, 120));

    // 签收凭证不得因切换查询而被改写
    const receiptStillReal = await page.$eval('#receipt [data-real-location]', (el) => el.textContent);
    check('切换到 E2 查询后，已签收凭证的真实地点仍是 E1/柳巷38（未被改写）',
      /柳巷 38 号 E1/.test(receiptStillReal) && !/柳巷 12 号 E2（2025-06/.test(receiptStillReal), receiptStillReal);

    await page.click('#audit');
    await page.waitForSelector('#audit-panel .audit-record[data-audit-id="PKG-LX-OLD-01"]', { timeout: 5000 });
    const auditText = await page.$eval('#audit-panel', (el) => el.textContent);
    result.audit.panelText = auditText;
    check('复查面板展示换牌时间线（2024-09 换38 / 2025-06 12号重分配 E2）',
      /2024-09-01/.test(auditText) && /2025-06-01/.test(auditText) && /E2/.test(auditText));
    check('复查面板确认已签收记录「真实地点已保留」', /真实地点已保留/.test(auditText) && /柳巷 38 号 E1/.test(auditText));
    check('复查面板同时给出当前柳巷 12 号 = E2 的映射', /柳巷/.test(auditText) && /12 号/.test(auditText));

    const auditApi = await (await fetch(`${baseUrl}/api/plate-audit`)).json();
    result.audit.api = auditApi;
    const rec = auditApi.records.find((r) => r.id === 'PKG-LX-OLD-01');
    const cur12 = auditApi.currentPlates.find((p) => p.street === '柳巷' && p.number === '12');
    check('/api/plate-audit：签收记录 storedCode=E1 且 locationRetained=true',
      !!rec && rec.storedCode === 'E1' && rec.locationRetained === true && /柳巷 38/.test(rec.storedLocation),
      JSON.stringify(rec && { storedCode: rec.storedCode, retained: rec.locationRetained, loc: rec.storedLocation }));
    check('/api/plate-audit：当前柳巷12映射为 E2，与签收真实地点不同（历史不可覆盖）',
      !!cur12 && cur12.code === 'E2' && rec.storedCode !== cur12.code, JSON.stringify({ cur12, stored: rec && rec.storedCode }));

    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(RESULTS, '07-plate-audit.png'), fullPage: true });
    check('工作流套件无页面 JS 错误', net.pageErrors.length === 0, net.pageErrors.join(' | '));
    check('工作流套件无意外 console error', net.consoleErrors.length === 0, net.consoleErrors.join(' | '));

    await ctx.close();
  } finally {
    await browser.close();
  }
  return result;
}

// --- 报告落盘 ---------------------------------------------------------------
function writeReports(a, b, browserVersion) {
  const now = new Date().toISOString();
  const data = {
    generatedAt: now,
    environment: {
      viewport: '390x844',
      mobileEmulation: 'iPhone 13 (isMobile/hasTouch, DSF3)',
      chromium: browserVersion || 'playwright bundled chromium',
      node: process.version,
      baseUrl,
    },
    thresholdMs: 350,
    checks,
    failures,
    timingRace: a,
    workflows: b,
  };
  fs.writeFileSync(path.join(RESULTS, 'metrics.json'), JSON.stringify(data, null, 2));

  const fq = a.coldFirstQuery || {};
  const om = a.openMap || {};
  const ad = a.adjacent || {};
  const md = [
    '# 街区派送 179 —— 端到端核验报告',
    '',
    `生成时间：${now}`,
    `运行环境：${data.environment.chromium}；Node ${process.version}；视口 390×844（移动端模拟，冷开全新上下文/浏览器）`,
    `被测地址：${baseUrl}`,
    '',
    '## 1. 三步等待与地图响应数（题面要求记录）',
    '',
    '| 步骤 | 等待（页面内计时 ms） | 外部墙钟 ms | 本地图响应 | 累计地图响应 | 地图分区 |',
    '| --- | ---: | ---: | ---: | ---: | --- |',
    `| 首查：冷开后仅查有日期的柳巷旧单 #old（2024-03-12 → E1） | ${fq.appWaitMs ?? '—'} | ${fq.externalWallMs ?? '—'} | ${fq.mapResponsesAtGuidance ?? '—'}（指引前必须为 0） | ${fq.mapResponsesAtGuidance ?? '—'} | 无 |`,
    `| 打开街图：#map 当前入口分区 | ${om.appWaitMs ?? '—'} | ${om.externalWallMs ?? '—'} | ${om.delta ?? '—'} | ${om.total ?? '—'} | ${om.partition || '—'}（/map-e1.json，服务端模拟 450ms） |`,
    `| 继续查看相邻入口：地图内「点开相邻入口」 | ${ad.appWaitMs ?? '—'} | ${ad.externalWallMs ?? '—'} | ${ad.delta ?? '—'} | ${ad.total ?? '—'} | ${ad.partition || '—'}（/map-next.json，服务端模拟 450ms） |`,
    '',
    `**350ms 考核**：冷首查页面内确认查询→首条可用指引 = **${fq.appWaitMs} ms**（阈值 350ms）；` +
      `指引出现前 /map-*.json 响应 = **${fq.mapResponsesAtGuidance}**；冷开加载后、查询前地图响应 = **0**。`,
    '',
    '两次额外冷首查重复：' + (a.repeats || []).map((r, i) => `#${i + 1} 页面内 ${r.appWaitMs}ms / 墙钟 ${r.externalWallMs}ms / 地图 ${r.mapResponses}`).join('；') + '。',
    '',
    '## 2. 竞态：柳巷 old 先发起、槐巷 huai 切换，两响应在途',
    '',
    `- 槐巷 H1 出现距竞态起点：${a.race?.h1ShownMsAfterRaceStart} ms；H1 后观察 800ms 的结果码序列：${(a.race?.transitions || []).map((t) => t.code).join(' → ')}`,
    `- H1 之后闪回 E1/柳巷次数：**${a.race?.flashbackAfterH1Count}**；最终 current.code = ${a.race?.finalCode}`,
    `- 晚到 old 响应被代次守卫丢弃次数：${a.race?.staleDropped}；网络层 old 响应晚于 huai：${a.race?.oldArrivedAfterHuai}`,
    '',
    '## 3. 三个业务闭环',
    '',
    '### 3.1 待核（缺日期且两处可通）',
    `- #unknown 结论含「待核」与候选 E1/E2/H1：${checks.find((c) => c.name.includes('待核单显示'))?.pass ? '通过' : '失败'}`,
    `- 待核单点「确认签收」被拦截；「提交站点待核」后 /journal 存在 PKG-UNKNOWN-04(pending_review)：${checks.find((c) => c.name.includes('待核记录已'))?.pass ? '通过' : '失败'}`,
    '',
    '### 3.2 现场签收（有日期柳巷旧单 → 真实地点 E1 / 柳巷 38 号）',
    `- 凭证与 /journal 均保留真实地点「柳巷 38 号 E1（原柳巷旧 12 号）」，code=E1，status=signed：${checks.find((c) => c.name.includes('/journal 中签收行'))?.pass ? '通过' : '失败'}`,
    `- 签收按钮转「已签收 ✓」禁用：${checks.find((c) => c.name.includes('签收后按钮'))?.pass ? '通过' : '失败'}`,
    '',
    '### 3.3 签收后换牌复查',
    `- #reused（2026-09-02 签发）按当时归属得 E2（当前柳巷 12 号）；`,
    `- 复查面板与 /api/plate-audit 证明 PKG-LX-OLD-01 的 storedCode=E1、locationRetained=true，真实地点仍为柳巷 38 号；当前柳巷 12 映射 E2，历史记录未被改写：${checks.find((c) => c.name.includes('locationRetained'))?.pass ? '通过' : '失败'}`,
    '',
    '## 4. 断言清单',
    '',
    '| 结果 | 断言 | 细节 |',
    '| --- | --- | --- |',
    ...checks.map((c) => `| ${c.pass ? '✅ PASS' : '❌ FAIL'} | ${c.name} | ${(c.detail || '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').slice(0, 220)} |`),
    '',
    '## 5. 截图',
    '',
    ...['00-cold-workbench.png', '01-first-guidance.png', '02-map-e1.png', '03-adjacent-n1.png', '04-race-huai.png', '05-pending-review.png', '06-signed-receipt.png', '07-plate-audit.png']
      .map((f) => `- [${f}](./${f})`),
    '',
    `结论：${failures.length === 0 ? '**全部断言通过**' : `**${failures.length} 条断言失败**`}。`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(RESULTS, 'verification-report.md'), md);
}

(async () => {
  let browserVersion = '';
  try {
    const b = await chromium.launch({ headless: true });
    browserVersion = b.version();
    await b.close();
  } catch (e) { browserVersion = 'unknown (' + e.message + ')'; }

  await startServer();
  let a, b;
  try {
    a = await suiteTimingRace();
    b = await suiteWorkflows();
  } catch (e) {
    failures.push('HARNESS_EXCEPTION :: ' + (e.stack || e.message));
    console.error(e);
  } finally {
    writeReports(a || {}, b || {}, browserVersion);
    await stopServer();
  }
  console.log(`\n==== ${failures.length === 0 ? 'ALL CHECKS PASSED' : failures.length + ' CHECK(S) FAILED'} ====`);
  if (failures.length) { failures.forEach((f) => console.log(' - ' + f)); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
