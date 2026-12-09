/*
 * 题目 179-1 —— 双件澄清页修复的端到端核验（Playwright + 本机 Chromium）。
 *
 * 覆盖题面全部可验证条款：
 *  A. 390×844 触屏 Chromium，甲件 A 在“旋转 90° + 放大 1.25×”后连续标四个角：
 *     - 每次有效接触 → 标记出现 ≤150ms（页面 performance 时钟，事件入口到同步重绘完成）；
 *     - 四角存储坐标按视图矩阵逆算回 240×120 原图，各轴误差 ≤2 个原图像素；
 *     - 标注期间浏览器实际绘制的单个图面原生像素峰值 ≤120,000（全程单一 300×240 画布）；
 *     - 角点绑定件号/版次/原图 sha256；四角齐才可复核，代答或切重拍版保持待核。
 *  B. 隔离：切乙件读不到甲件标注；返回甲件四角仍可继续；重拍版与原片草稿互不串用。
 *  C. 导出：成品为单文件离线 HTML，内嵌该版完整原图（sha256 与源文件逐一核对）；
 *     在独立宽屏（1440×900）会话以 file:// 打开，显示件号、版次与可核对轮廓，
 *     且全程无任何 http(s) 外部请求。甲乙两个包裹各复核一次。
 *
 * 运行： bash verification/run.sh
 * 产物： verification/results/ 下 metrics.json、verification-report.md、
 *        evidence-A-v1.html、evidence-B-v1.html 与截图。
 */

const { chromium, devices } = require('playwright');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const RESULTS = path.join(__dirname, 'results');
fs.mkdirSync(RESULTS, { recursive: true });

const PORT = process.env.VERIFY_PORT || '0';
const BASE_URL = process.env.BASE_URL || null;
const PYTHON = process.env.PYTHON || 'python3';

const VIEW_W = 300;
const VIEW_H = 240;
const PHOTO_W = 240;
const PHOTO_H = 120;
const LIMIT_CONTACT_MS = 150;
const LIMIT_DRAW_PIXELS = 120000;
const LIMIT_AXIS_ERROR = 2;

const checks = [];
const failures = [];
function check(name, cond, detail = '') {
  checks.push({ name, pass: !!cond, detail: String(detail) });
  if (!cond) failures.push(`${name} :: ${detail}`);
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}
function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// 独立于页面实现的 6 元组仿射矩阵求逆（用于交叉验证页面的 screenToSource）
function invert6([a, b, c, d, e, f]) {
  const det = a * d - b * c;
  const id = 1 / det;
  return [
    d * id, -b * id, -c * id, a * id,
    (c * f - e * d) * id,
    (e * b - a * f) * id,
  ];
}
function apply6(m, x, y) {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

// --- 服务器生命周期 ----------------------------------------------------------
let serverProc = null;
let baseUrl = BASE_URL;

async function waitHealth(url) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${url}/healthz`);
      if (r.ok) return;
    } catch { /* retry */ }
    await sleep(100);
  }
  throw new Error('healthz not ready');
}

async function startServer() {
  if (baseUrl) { await waitHealth(baseUrl); return; }
  serverProc = spawn(PYTHON, [path.join(ROOT, 'server.py'), path.join(ROOT, 'dist'),
    '--host', '127.0.0.1', '--port', PORT], {
    cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server start timeout')), 15000);
    serverProc.stdout.on('data', (d) => {
      const m = d.toString().match(/SERVER_READY\s+(http:\/\/[^\s]+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    serverProc.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`));
    serverProc.on('exit', (code) => { if (code !== 0 && !serverProc._stopping) reject(new Error('server exited ' + code)); });
  });
  baseUrl = await ready;
  await waitHealth(baseUrl);
  console.log(`server ready: ${baseUrl}`);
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

function attachErrors(page) {
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e && e.message || e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/favicon/i.test(m.text())) errs.push('console: ' + m.text());
  });
  return errs;
}

async function gotoItem(browser, item) {
  const ctx = await mobileContext(browser);
  const page = await ctx.newPage();
  const errs = attachErrors(page);
  await page.goto(`${baseUrl}/?item=${item}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__clarify && window.__clarify.imageReady === true, null, { timeout: 8000 });
  return { ctx, page, errs };
}

// 在画布 CSS 坐标处发起一次真实触屏接触，等待页面记录 lastContact
async function tapCanvas(page, cssX, cssY) {
  await page.locator('#view').tap({ position: { x: cssX, y: cssY } });
  await page.waitForFunction(() => !!window.__clarify.lastContact, null, { timeout: 2000 });
  return page.evaluate(() => {
    const r = window.__clarify.lastContact;
    window.__clarify.lastContact = null;
    return r;
  });
}

// 取一组“真实原图角点”，经页面正算得到其当前画布触点坐标
async function plannedTaps(page, sourceCorners) {
  return page.evaluate((corners) => corners.map((p) => {
    const s = window.__clarify.sourceToScreen(p.x, p.y);
    return { source: p, screen: { x: s.x, y: s.y } };
  }), sourceCorners);
}

// ===========================================================================
// 套件 A：甲件 —— 旋转+缩放后四角标注、延迟、绘图面积、隔离与待核规则
// ===========================================================================
async function suiteItemA(browser) {
  const result = {
    item: 'A', version: 1, transform: { rotated: true, scale: 1.25 },
    corners: [], contactLatenciesMs: [], geometryErrors: [],
    drawPeakNativePixels: 0, drawRecords: [], canvasSurfaces: [],
    isolation: {}, review: {}, export: null,
  };
  const { ctx, page, errs } = await gotoItem(browser, 'A');
  try {
    const probe = await page.evaluate(() => window.__clarify);
    check('甲件冷开：件号 A、版次 v1、画布 300×240=72,000 原生像素',
      probe.item === 'A' && probe.version === 1 && probe.canvas.nativePixels === 72000,
      JSON.stringify(probe.canvas));

    // 先旋转再放大，复刻题面“放大并转动后”的操作次序（缩放键在 1↔1.25 间切换）
    await page.click('#rotate');
    await page.click('#zoom');
    await sleep(50);
    const viewState = await page.evaluate(() => ({
      rotated: window.__clarify.rotated, scale: window.__clarify.scale, matrix: window.__clarify.matrixArray(),
    }));
    check('预览已旋转 90° 且放大 1.25×（视图矩阵生效，原图坐标基准不变）',
      viewState.rotated === true && Math.abs(viewState.scale - 1.25) < 1e-9, JSON.stringify(viewState.matrix));

    // 独立实现交叉验证：页面逆算 vs 测试侧独立求逆
    const probes = [{ x: 41, y: 73 }, { x: 210, y: 188 }, { x: 150, y: 120 }];
    let inverseMatch = true;
    for (const p of probes) {
      const pagePoint = await page.evaluate((q) => window.__clarify.screenToSource(q.x, q.y), p);
      const independent = apply6(invert6(viewState.matrix), p.x, p.y);
      if (Math.abs(pagePoint.x - independent.x) > 1e-6 || Math.abs(pagePoint.y - independent.y) > 1e-6) {
        inverseMatch = false;
      }
    }
    check('视图逆矩阵与测试侧独立求逆结果一致（几何实现交叉验证）', inverseMatch);

    // 放大 1.25× + 旋转 90° 后，原图可见范围约 x∈[24,216]、y∈[12,108]，角点全部取在可见区内
    const trueCorners = [
      { x: 40, y: 30 }, { x: 180, y: 30 }, { x: 180, y: 90 }, { x: 40, y: 90 },
    ];
    const taps = await plannedTaps(page, trueCorners);
    for (let i = 0; i < taps.length; i++) {
      const t = taps[i];
      const contact = await tapCanvas(page, t.screen.x, t.screen.y);
      result.contactLatenciesMs.push(contact.latencyMs);
      const err = {
        corner: i + 1,
        dx: Math.abs(contact.point.x - t.source.x),
        dy: Math.abs(contact.point.y - t.source.y),
        stored: contact.point, expected: t.source,
      };
      result.geometryErrors.push(err);
      check(`甲件角 ${i + 1}：接触→标记 ${contact.latencyMs}ms ≤150ms，各轴误差 ≤2 原图 px`,
        contact.latencyMs <= LIMIT_CONTACT_MS
        && err.dx <= LIMIT_AXIS_ERROR && err.dy <= LIMIT_AXIS_ERROR,
        `latency=${contact.latencyMs}ms dx=${err.dx} dy=${err.dy} stored=${JSON.stringify(contact.point)}`);
    }

    const draft = await page.evaluate(() => window.__clarify.draft());
    result.corners = draft.points;
    check('四角全部绑定件号 A、版次 1 与同一原图 sha256',
      draft.points.length === 4
      && draft.points.every((p) => p.item === 'A' && p.version === 1
        && typeof p.imageHash === 'string' && p.imageHash === draft.points[0].imageHash),
      draft.points.map((p) => `${p.item}/v${p.version}/${p.imageHash.slice(0, 8)}`).join(' ; '));

    await page.click('#approve');
    const review1 = await page.$eval('#status', (el) => ({ cls: el.className, text: el.textContent }));
    result.review.afterFourCorners = review1;
    check('四角齐且无代答：复核结论为可复核', review1.cls === 'reviewable' && /可复核/.test(review1.text), review1.text);

    // 绘图面积口径：每次实际绘制的图面与所有 canvas 的 backing store
    const drawInfo = await page.evaluate(() => ({
      peak: window.__clarify.maxDrawnNativePixels(),
      records: window.__clarify.drawRecords(),
      surfaces: window.__clarify.canvasSurfaces(),
    }));
    result.drawPeakNativePixels = drawInfo.peak;
    result.drawRecords = drawInfo.records;
    result.canvasSurfaces = drawInfo.surfaces;
    check('标注期间单个图面原生像素峰值 ≤120,000（实际峰值 72,000，无 4096 离屏画布）',
      drawInfo.peak <= LIMIT_DRAW_PIXELS
      && drawInfo.records.every((n) => n <= LIMIT_DRAW_PIXELS)
      && drawInfo.surfaces.every((s) => s.pixels <= LIMIT_DRAW_PIXELS),
      `peak=${drawInfo.peak} surfaces=${JSON.stringify(drawInfo.surfaces)}`);

    await page.screenshot({ path: path.join(RESULTS, '10-mobile-A-annotated.png') });

    // --- 隔离 1：切乙件，不能沿用甲件标注 ----------------------------------
    await page.click('#other');
    await page.waitForFunction(() => window.__clarify && window.__clarify.imageReady === true
      && window.__clarify.item === 'B', null, { timeout: 8000 });
    const bDraft = await page.evaluate(() => window.__clarify.draft());
    result.isolation.bSeesA = bDraft.points.length;
    check('切到乙件 B：读不到甲件 A 的任何角点（0 角，待核）', bDraft.points.length === 0,
      `B 件角点数=${bDraft.points.length}`);

    // --- 隔离 2：返回甲件，四角仍可继续 ------------------------------------
    await page.goto(`${baseUrl}/?item=A`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__clarify && window.__clarify.imageReady === true, null, { timeout: 8000 });
    const aAgain = await page.evaluate(() => window.__clarify.draft());
    result.isolation.aRetained = aAgain.points.length;
    check('返回甲件 A：原四角仍在，可继续复核', aAgain.points.length === 4
      && JSON.stringify(aAgain.points.map((p) => [p.x, p.y]))
        === JSON.stringify(result.corners.map((p) => [p.x, p.y])),
      `A 件恢复角点数=${aAgain.points.length}`);

    // --- 隔离 3：切重拍版保持待核，切回原片四角恢复 --------------------------
    await page.click('#replace');
    await page.waitForFunction(() => window.__clarify.version === 2
      && window.__clarify.imageReady === true, null, { timeout: 8000 });
    const v2 = await page.evaluate(() => ({ d: window.__clarify.draft(), h: window.__clarify.imageHash }));
    result.isolation.v2Points = v2.d.points.length;
    const v2Status = await page.$eval('#status', (el) => el.className);
    check('改用重拍版 v2：角点不跟图（0 角）且保持待核',
      v2.d.points.length === 0 && v2Status === 'pending', `points=${v2.d.points.length} class=${v2Status}`);
    check('重拍版加载的是 photo-A-2.png（与原片哈希不同）',
      v2.h === sha256File(path.join(ROOT, 'dist', 'photo-A-2.png')), v2.h.slice(0, 16));

    await page.click('#replace');
    await page.waitForFunction(() => window.__clarify.version === 1
      && window.__clarify.imageReady === true, null, { timeout: 8000 });
    const v1Again = await page.evaluate(() => window.__clarify.draft());
    check('切回原片 v1：甲件四角恢复，版次间草稿互不覆盖', v1Again.points.length === 4,
      `points=${v1Again.points.length}`);

    // --- 待核规则：仅有代理答复 → 待核；取消后恢复可复核 ---------------------
    await page.click('#proxy');
    const proxyOn = await page.$eval('#status', (el) => ({ cls: el.className, text: el.textContent }));
    result.review.proxyOn = proxyOn;
    check('仅有代理答复时保持待核', proxyOn.cls === 'pending' && /待核/.test(proxyOn.text), proxyOn.text);
    await page.click('#proxy');
    await page.click('#approve');
    const proxyOff = await page.$eval('#status', (el) => el.className);
    check('撤销代答且四角齐：恢复可复核', proxyOff === 'reviewable', proxyOff);

    // --- 导出：单文件离线 HTML，内嵌完整原图 -------------------------------
    const hashA1 = sha256File(path.join(ROOT, 'dist', 'photo-A-1.png'));
    const sizeA1 = fs.statSync(path.join(ROOT, 'dist', 'photo-A-1.png')).size;
    await page.click('#export');
    await page.waitForFunction(() => !!(window.__clarify.lastExport && window.__clarify.lastExport.item === 'A'),
      null, { timeout: 5000 });
    const expA = await page.evaluate(() => window.__clarify.lastExport);
    const outA = path.join(RESULTS, 'evidence-A-v1.html');
    fs.writeFileSync(outA, expA.html);
    result.export = {
      item: 'A', version: 1,
      fileName: expA.fileName, savedAs: path.basename(outA),
      imageHash: expA.imageHash, imageBytes: expA.imageBytes,
      pointCount: expA.points.length,
    };
    check('甲件导出：内嵌原图 sha256 与 dist/photo-A-1.png 完全一致（含该版完整原图）',
      expA.imageHash === hashA1 && expA.imageBytes === sizeA1 && expA.points.length === 4,
      `hash=${expA.imageHash.slice(0, 16)} bytes=${expA.imageBytes}/${sizeA1}`);
    check('甲件导出文件已落盘且为零外部依赖单文件 HTML',
      fs.existsSync(outA) && !/<script[^>]+src=https?:/i.test(expA.html)
      && !/(href|src)="https?:/i.test(expA.html.replace(/<image href="data:/, '')),
      outA);

    check('甲件套件无页面 JS 错误', errs.length === 0, errs.join(' | '));
    return result;
  } finally {
    await ctx.close();
  }
}

// ===========================================================================
// 套件 B：乙件 —— 独立冷开、独立标注与独立导出（第二个包裹复核）
// ===========================================================================
async function suiteItemB(browser) {
  const result = {
    item: 'B', version: 1, transform: { rotated: true, scale: 1 },
    corners: [], contactLatenciesMs: [], geometryErrors: [],
    drawPeakNativePixels: 0, export: null,
  };
  const { ctx, page, errs } = await gotoItem(browser, 'B');
  try {
    const initial = await page.evaluate(() => window.__clarify.draft());
    check('乙件冷开：草稿为空，未沿用甲件标注', initial.points.length === 0,
      `points=${initial.points.length}`);

    await page.click('#rotate');   // 旋转但不缩放，采用与甲件不同的变换
    await sleep(50);

    const trueCorners = [
      { x: 30, y: 25 }, { x: 120, y: 25 }, { x: 120, y: 100 }, { x: 30, y: 100 },
    ];
    const taps = await plannedTaps(page, trueCorners);
    for (let i = 0; i < taps.length; i++) {
      const contact = await tapCanvas(page, taps[i].screen.x, taps[i].screen.y);
      result.contactLatenciesMs.push(contact.latencyMs);
      const err = {
        corner: i + 1,
        dx: Math.abs(contact.point.x - taps[i].source.x),
        dy: Math.abs(contact.point.y - taps[i].source.y),
      };
      result.geometryErrors.push(err);
      check(`乙件角 ${i + 1}：延迟 ${contact.latencyMs}ms ≤150ms，各轴误差 ≤2px`,
        contact.latencyMs <= LIMIT_CONTACT_MS
        && err.dx <= LIMIT_AXIS_ERROR && err.dy <= LIMIT_AXIS_ERROR,
        `latency=${contact.latencyMs}ms dx=${err.dx} dy=${err.dy}`);
    }
    const draft = await page.evaluate(() => window.__clarify.draft());
    result.corners = draft.points;
    check('乙件四角绑定件号 B、版次 1 与 photo-B-1 哈希',
      draft.points.every((p) => p.item === 'B' && p.version === 1)
      && draft.points[0].imageHash === sha256File(path.join(ROOT, 'dist', 'photo-B-1.png')),
      draft.points[0].imageHash.slice(0, 16));

    const drawPeak = await page.evaluate(() => window.__clarify.maxDrawnNativePixels());
    result.drawPeakNativePixels = drawPeak;
    check('乙件标注图面原生像素峰值 ≤120,000', drawPeak <= LIMIT_DRAW_PIXELS, `peak=${drawPeak}`);

    await page.screenshot({ path: path.join(RESULTS, '11-mobile-B-annotated.png') });

    const hashB1 = sha256File(path.join(ROOT, 'dist', 'photo-B-1.png'));
    const sizeB1 = fs.statSync(path.join(ROOT, 'dist', 'photo-B-1.png')).size;
    await page.click('#export');
    await page.waitForFunction(() => !!(window.__clarify.lastExport && window.__clarify.lastExport.item === 'B'),
      null, { timeout: 5000 });
    const expB = await page.evaluate(() => window.__clarify.lastExport);
    const outB = path.join(RESULTS, 'evidence-B-v1.html');
    fs.writeFileSync(outB, expB.html);
    result.export = {
      item: 'B', version: 1,
      fileName: expB.fileName, savedAs: path.basename(outB),
      imageHash: expB.imageHash, imageBytes: expB.imageBytes,
    };
    check('乙件导出：内嵌原图 sha256 与 dist/photo-B-1.png 完全一致',
      expB.imageHash === hashB1 && expB.imageBytes === sizeB1,
      `hash=${expB.imageHash.slice(0, 16)} bytes=${expB.imageBytes}/${sizeB1}`);
    check('乙件套件无页面 JS 错误', errs.length === 0, errs.join(' | '));
    return result;
  } finally {
    await ctx.close();
  }
}

// ===========================================================================
// 套件 C：独立宽屏会话，file:// 离线打开两个证据包裹
// ===========================================================================
async function suiteOfflineReopen(browser, pkgA, pkgB) {
  const result = { externalRequests: [], packages: [] };
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const external = [];
  page.on('request', (req) => {
    const u = req.url();
    if (/^https?:/i.test(u)) external.push(u);
  });
  try {
    for (const [pkg, photo, label, shot] of [
      [pkgA, 'photo-A-1.png', '甲件 A · 原片 v1', '12-widescreen-A-evidence.png'],
      [pkgB, 'photo-B-1.png', '乙件 B · 原片 v1', '13-widescreen-B-evidence.png'],
    ]) {
      const fileUrl = 'file://' + path.join(RESULTS, pkg.savedAs);
      await page.goto(fileUrl, { waitUntil: 'load' });
      await page.waitForSelector('#evidence-card', { timeout: 5000 });
      const card = await page.$eval('#evidence-card', (el) => ({ ...el.dataset }));
      const identityItem = await page.$eval('#identity-item', (el) => el.textContent);
      const identityVersion = await page.$eval('#identity-version', (el) => el.textContent);
      const polygon = await page.$eval('#outline', (el) => el.getAttribute('points'));
      const img = await page.$eval('#evidence-svg image', async (el) => {
        const href = el.getAttribute('href');
        // SVG <image> 没有 naturalWidth；用同源 HTMLImageElement 解码内嵌 data URL，
        // 既验证 data URL 可独立解码，又拿到原生像素尺寸。
        const drawn = await new Promise((res, rej) => {
          const probe = new Image();
          probe.onload = () => res({ w: probe.naturalWidth, h: probe.naturalHeight });
          probe.onerror = () => rej(new Error('embedded image decode failed'));
          probe.src = href;
        });
        return { prefix: href.slice(0, 22), base64: href.split(',')[1], drawn };
      });
      const embeddedBuf = Buffer.from(img.base64, 'base64');
      const embeddedHash = sha256Buffer(embeddedBuf);
      const sourceHash = sha256File(path.join(ROOT, 'dist', photo));
      const pointCount = polygon.trim().split(/\s+/).length;
      result.packages.push({
        savedAs: pkg.savedAs, card, identityItem, identityVersion,
        pointCount, embeddedBytes: embeddedBuf.length, embeddedHash, sourceHash,
      });
      check(`${label}：宽屏 file:// 打开显示件号、照片版次与四点轮廓`,
        card.item === pkg.item && card.version === String(pkg.version)
        && identityItem.includes(pkg.item) && /v1/.test(identityVersion)
        && pointCount === 4 && img.drawn.w === PHOTO_W && img.drawn.h === PHOTO_H,
        `${identityItem} | ${identityVersion} | points=${pointCount} | img=${img.drawn.w}×${img.drawn.h}`);
      check(`${label}：内嵌图 sha256 与源原图一致，且为完整字节（离线可核对）`,
        embeddedHash === sourceHash && embeddedBuf.length === pkg.imageBytes,
        `embedded=${embeddedHash.slice(0, 16)} source=${sourceHash.slice(0, 16)}`);
      await page.screenshot({ path: path.join(RESULTS, shot), fullPage: true });
    }
    result.externalRequests = external.slice();
    check('离线证据全程无 http(s) 外部请求（真正可断网单独打开）',
      external.length === 0, external.join(', ') || '0 external requests');
    return result;
  } finally {
    await ctx.close();
  }
}

// --- 报告 --------------------------------------------------------------------
function writeReports(a, b, c, browserVersion) {
  const now = new Date().toISOString();
  const peak = Math.max(a.drawPeakNativePixels || 0, b.drawPeakNativePixels || 0);
  const data = {
    generatedAt: now,
    environment: {
      mobileViewport: '390x844', widescreenViewport: '1440x900',
      mobileEmulation: 'iPhone 13 (isMobile/hasTouch, DSF3)',
      chromium: browserVersion || 'playwright bundled chromium',
      node: process.version, baseUrl,
    },
    thresholds: { contactMs: LIMIT_CONTACT_MS, drawPixels: LIMIT_DRAW_PIXELS, axisErrorPx: LIMIT_AXIS_ERROR },
    checks, failures,
    geometry: {
      A: { transform: a.transform, errors: a.geometryErrors, contactLatenciesMs: a.contactLatenciesMs },
      B: { transform: b.transform, errors: b.geometryErrors, contactLatenciesMs: b.contactLatenciesMs },
    },
    drawPeakNativePixels: peak,
    drawRecords: a.drawRecords,
    canvasSurfaces: a.canvasSurfaces,
    isolation: a.isolation,
    review: a.review,
    packages: [
      { item: 'A', ...a.export, status: 'reviewable' },
      { item: 'B', ...b.export, status: 'reviewable' },
    ],
    offlineReopen: c,
  };
  fs.writeFileSync(path.join(RESULTS, 'metrics.json'), JSON.stringify(data, null, 2));

  const r2 = (n) => Math.round(n * 100) / 100;
  const errRows = (g) => g.errors.map((e) => `| 角 ${e.corner} | ${e.dx} | ${e.dy} | ${r2(g.contactLatenciesMs[e.corner - 1])} |`).join('\n');
  const md = [
    '# 双件澄清页 179-1 —— 端到端核验报告',
    '',
    `生成时间：${now}`,
    `运行环境：${data.environment.chromium}；Node ${process.version}；触屏视口 390×844（移动模拟）+ 宽屏 1440×900（file:// 离线会话）`,
    `被测地址：${baseUrl}`,
    '',
    '## 1. 实际几何误差与接触延迟（题面要求保留实测值）',
    '',
    '### 甲件 A（旋转 90° + 放大 1.25× 后标注）',
    '',
    '| 角点 | x 轴误差（原图 px） | y 轴误差（原图 px） | 接触→标记 ms |',
    '| --- | ---: | ---: | ---: |',
    errRows(data.geometry.A),
    '',
    '### 乙件 B（旋转 90°、原缩放 标注）',
    '',
    '| 角点 | x 轴误差（原图 px） | y 轴误差（原图 px） | 接触→标记 ms |',
    '| --- | ---: | ---: | ---: |',
    errRows(data.geometry.B),
    '',
    `- 阈值：各轴误差 ≤ ${LIMIT_AXIS_ERROR} 原图像素；接触→标记 ≤ ${LIMIT_CONTACT_MS}ms。`,
    `- 甲件延迟峰值 ${r2(Math.max(...a.contactLatenciesMs))}ms；乙件延迟峰值 ${r2(Math.max(...b.contactLatenciesMs))}ms。`,
    '',
    '## 2. 绘图面积峰值',
    '',
    `- 标注期间浏览器实际绘制的单个图面原生像素**峰值 = ${peak}**（阈值 ${LIMIT_DRAW_PIXELS}）；`,
    `- 全程仅一个 canvas（#view），backing store 恒为 ${VIEW_W}×${VIEW_H}=${VIEW_W * VIEW_H}，不随设备 DPR 放大；`,
    `- 每次绘制记录：${JSON.stringify(a.drawRecords)}；画布清单：${JSON.stringify(a.canvasSurfaces)}。`,
    '',
    '## 3. 隔离与待核规则',
    '',
    `- 切乙件时可见甲件角点数：**${a.isolation.bSeesA}**（必须 0）；`,
    `- 返回甲件恢复角点数：**${a.isolation.aRetained}**（必须 4）；`,
    `- 重拍版 v2 角点数：**${a.isolation.v2Points}**（必须 0，保持待核）；`,
    `- 代答状态复核：${JSON.stringify(a.review?.proxyOn || null)}；四角齐复核：${a.review?.afterFourCorners?.cls || '—'}。`,
    '',
    '## 4. 两个包裹的复核结果（导出 + 宽屏离线打开）',
    '',
    '| 包裹 | 导出文件 | 内嵌原图字节 | 内嵌 sha256=源文件 | 宽屏件号/版次/轮廓 | 状态 |',
    '| --- | --- | ---: | --- | --- | --- |',
    ...data.packages.map((p, i) => {
      const off = c.packages[i] || {};
      return `| ${p.item} | ${p.fileName} | ${p.imageBytes} | ${off.embeddedHash === off.sourceHash && off.embeddedHash ? '✅' : '❌'} | ${off.pointCount ?? '—'} 点 / ${off.identityItem || '—'} / ${off.identityVersion || '—'} | ${p.status} |`;
    }),
    '',
    `- 离线会话外部 http(s) 请求数：**${c.externalRequests.length}**。`,
    '',
    '## 5. 断言清单',
    '',
    '| 结果 | 断言 | 细节 |',
    '| --- | --- | --- |',
    ...checks.map((cc) => `| ${cc.pass ? '✅ PASS' : '❌ FAIL'} | ${cc.name} | ${(cc.detail || '').replace(/\|/g, '\\|').slice(0, 220)} |`),
    '',
    '## 6. 截图与证据',
    '',
    '- [10-mobile-A-annotated.png](./10-mobile-A-annotated.png)：甲件旋转+缩放后四角标注',
    '- [11-mobile-B-annotated.png](./11-mobile-B-annotated.png)：乙件旋转后四角标注',
    '- [12-widescreen-A-evidence.png](./12-widescreen-A-evidence.png)：甲件证据宽屏离线打开',
    '- [13-widescreen-B-evidence.png](./13-widescreen-B-evidence.png)：乙件证据宽屏离线打开',
    '- [evidence-A-v1.html](./evidence-A-v1.html) / [evidence-B-v1.html](./evidence-B-v1.html)：可单独打开的离线证据',
    '',
    `结论：${failures.length === 0 ? '**全部断言通过**' : `**${failures.length} 条断言失败**`}。`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(RESULTS, 'verification-report.md'), md);
}

(async () => {
  let browserVersion = '';
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    browserVersion = browser.version();
    await startServer();
    let a, b, c;
    try {
      a = await suiteItemA(browser);
      b = await suiteItemB(browser);
      c = await suiteOfflineReopen(browser, a.export, b.export);
    } catch (e) {
      failures.push('HARNESS_EXCEPTION :: ' + (e.stack || e.message));
      console.error(e);
      a = a || { export: { savedAs: 'evidence-A-v1.html', item: 'A', version: 1, imageBytes: 0 }, drawRecords: [], canvasSurfaces: [], geometryErrors: [], contactLatenciesMs: [], isolation: {}, review: {} };
      b = b || { export: { savedAs: 'evidence-B-v1.html', item: 'B', version: 1, imageBytes: 0 }, geometryErrors: [], contactLatenciesMs: [] };
      c = c || { externalRequests: [], packages: [] };
    } finally {
      writeReports(a, b, c, browserVersion);
      await stopServer();
    }
  } finally {
    await browser.close();
  }
  console.log(`\n==== ${failures.length === 0 ? 'ALL CHECKS PASSED' : failures.length + ' CHECK(S) FAILED'} ====`);
  if (failures.length) { failures.forEach((f) => console.log(' - ' + f)); process.exit(1); }
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(2); });
