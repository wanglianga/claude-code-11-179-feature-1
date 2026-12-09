// app.js —— 门牌分拆双件澄清页（修复版）。
//
// 修复要点对照旧实现（附件 src/app.js）的缺陷：
//   1. 旧实现点击坐标先被截断到画布左上 240×120 区域、且完全不做视图矩阵逆变换，
//      旋转/缩放后存下的是画布坐标而非原图坐标 → 桌面证据框住另一扇门；
//      现实现统一走 screenToSource(matrix, …) 逆算到 240×120 原图像素并取整。
//   2. 旧实现 localStorage 键虽含件号，但角点本身无任何归属信息，且点击处理直接
//      复用闭包状态；现实现状态按“件 → 版次”双层存储，每个角点附带件号、版次、
//      原图 sha256，载入时 sanitize 防御，跨件/跨版次物理隔离。
//   3. 旧实现每次点击都新建 4096×4096（1670 万原生像素）离屏画布；现实现全程只有
//      一个 300×240（72,000 原生像素）画布，标记与照片同面绘制。
//   4. 旧实现导出的轮廓坐标与原图脱钩；现实现导出内嵌该版完整原图（字节哈希可核对）
//      与绑定原图坐标的四边形，成品为零外部依赖的单文件 HTML，可 file:// 离线打开。

import {
  PHOTO_W, PHOTO_H, VIEW_W, VIEW_H, CANVAS_NATIVE_PIXELS,
  LIMIT_DRAW_PIXELS, LIMIT_CONTACT_MS, CORNER_COUNT,
  ITEM_LABEL, VERSION_LABEL, STATE_KEY,
  viewMatrix, screenToSource, insideSource, normalizeCorner,
  storageKey, draftFor, putDraft, reviewStatus, sanitizeDraft,
} from './geometry.js';

const $ = (id) => document.getElementById(id);
const route = new URLSearchParams(location.search);
const item = route.get('item') === 'B' ? 'B' : 'A';

// --- 持久化状态（件 → 版次 → 草稿） -----------------------------------------
function loadState() {
  try {
    const raw = localStorage.getItem(STATE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}
let state = loadState();
function persist() {
  localStorage.setItem(STATE_KEY, JSON.stringify(state));
}

// --- 当前会话视图状态 -------------------------------------------------------
let version = 1;
let rotated = false;
let scale = 1;
let proxyOnly = false;
let imageHash = null;
let imageBytes = null;       // 当前版原图字节，导出直接复用，保证与所见同一份
let imageBitmapUrl = null;
let imageEl = null;
let imageReady = false;
let loadFailed = false;

const contactLatenciesMs = [];   // 每次有效接触：事件入口 → 标记绘制完成
const drawRecords = [];          // 每次实际绘制的图面原生像素
let maxDrawnNativePixels = 0;

const canvas = $('view');
const ctx = canvas.getContext('2d');
if (canvas.width !== VIEW_W || canvas.height !== VIEW_H) {
  canvas.width = VIEW_W;
  canvas.height = VIEW_H;
}

const matrix = () => viewMatrix({ rotated, scale });
const photoPath = () => `./photo-${item}-${version}.png`;

async function loadManifest() {
  try {
    const r = await fetch('./manifest.json', { cache: 'no-store' });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

async function loadImage() {
  imageReady = false;
  loadFailed = false;
  imageHash = null;
  imageBytes = null;
  if (imageBitmapUrl) { URL.revokeObjectURL(imageBitmapUrl); imageBitmapUrl = null; }
  $('badge-photo').textContent = '载入中…';
  let buf;
  try {
    const r = await fetch(photoPath(), { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    buf = await r.arrayBuffer();
  } catch (err) {
    loadFailed = true;
    $('badge-photo').textContent = '原图加载失败';
    setStatus(`当前版原图加载失败（${photoPath()}）：${err.message}，禁止标注`, 'pending');
    return;
  }
  const digest = await crypto.subtle.digest('SHA-256', buf);
  imageHash = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  imageBytes = buf;

  const manifest = await loadManifest();
  const expected = manifest && manifest.hashes && manifest.hashes[`photo-${item}-${version}.png`];
  if (expected && expected !== imageHash) {
    loadFailed = true;
    $('badge-photo').textContent = '哈希不符';
    setStatus(`原图哈希与构建清单不符，疑似串图，已阻止标注（实际 ${imageHash.slice(0, 12)}…）`, 'pending');
    return;
  }

  const blob = new Blob([buf], { type: 'image/png' });
  imageBitmapUrl = URL.createObjectURL(blob);
  await new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => { imageEl = im; resolve(); };
    im.onerror = () => reject(new Error('image decode failed'));
    im.src = imageBitmapUrl;
  });
  if (imageEl.naturalWidth !== PHOTO_W || imageEl.naturalHeight !== PHOTO_H) {
    loadFailed = true;
    setStatus(`原图尺寸不是 ${PHOTO_W}×${PHOTO_H}，已阻止标注`, 'pending');
    return;
  }

  // 恢复该件该版草稿，并用当前原图哈希做防御性过滤
  let draft = sanitizeDraft(draftFor(state, item, version), item, version, imageHash);
  proxyOnly = draft.proxyOnly;
  state = putDraft(state, item, version, draft);
  persist();

  imageReady = true;
  $('badge-photo').textContent = `${photoPath()} · sha256 ${imageHash.slice(0, 10)}…`;
  $('proxy').setAttribute('aria-pressed', String(proxyOnly));
  redraw();
  renderStatus();
}

// --- 绘制：全程单一画布，backing store 恒为 300×240 --------------------------
function redraw() {
  const m = matrix();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, VIEW_W, VIEW_H);
  if (imageEl) {
    ctx.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
    ctx.drawImage(imageEl, 0, 0, PHOTO_W, PHOTO_H);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const draft = draftFor(state, item, version);
  draft.points.forEach((p, i) => {
    const s = m.transformPoint({ x: p.x, y: p.y });
    ctx.beginPath();
    ctx.arc(s.x, s.y, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#dc2626';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 9px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(i + 1), s.x, s.y + 0.5);
  });
  // 记录本次实际绘制的单个图面原生像素（backing store，与 CSS 尺寸/DPR 无关）
  const surface = canvas.width * canvas.height;
  drawRecords.push(surface);
  maxDrawnNativePixels = Math.max(maxDrawnNativePixels, surface);
  renderCornerList(draft);
}

function renderCornerList(draft) {
  const ol = $('corner-list');
  ol.replaceChildren();
  draft.points.forEach((p, i) => {
    const li = document.createElement('li');
    li.dataset.corner = String(i + 1);
    li.textContent = `角 ${i + 1}：原图坐标 (${p.x}, ${p.y}) · ${ITEM_LABEL[item]} · ${VERSION_LABEL[version]}`;
    ol.append(li);
  });
}

function setStatus(text, kind) {
  const out = $('status');
  out.textContent = text;
  out.className = kind || '';
}

function renderStatus() {
  const draft = draftFor(state, item, version);
  const verdict = reviewStatus({ ...draft, proxyOnly });
  const kind = verdict.status === 'reviewable' ? 'reviewable' : 'pending';
  setStatus(
    `${ITEM_LABEL[item]}（${item}）· ${VERSION_LABEL[version]} — ${verdict.reason}`
    + `（已标 ${draft.points.length}/${CORNER_COUNT} 角）`,
    kind,
  );
  $('metrics').textContent =
    `图面原生像素峰值 ${maxDrawnNativePixels}（阈值 ${LIMIT_DRAW_PIXELS}）`
    + `｜接触→标记 ${contactLatenciesMs.length ? Math.round(Math.max(...contactLatenciesMs) * 100) / 100 + 'ms 峰值' : '—'}`
    + `（阈值 ${LIMIT_CONTACT_MS}ms）｜画布 ${canvas.width}×${canvas.height}=${CANVAS_NATIVE_PIXELS}`;
}

// --- 有效接触：指针按下 → 逆算原图坐标 → 同帧绘制标记 ------------------------
canvas.addEventListener('pointerdown', (event) => {
  if (!imageReady || loadFailed) return;
  const t0 = performance.now();
  event.preventDefault();
  const rect = canvas.getBoundingClientRect();
  // CSS 尺寸与 backing store 同为 300×240，1:1 映射，不需要 DPR 换算
  const cssX = event.clientX - rect.left;
  const cssY = event.clientY - rect.top;
  const source = normalizeCorner(screenToSource(matrix(), cssX, cssY));
  if (!insideSource(source)) {
    setStatus('接触点逆算后落在原图范围外，已忽略', 'pending');
    return;
  }
  const draft = draftFor(state, item, version);
  if (draft.points.length >= CORNER_COUNT) {
    setStatus(`四角已齐（${CORNER_COUNT}/${CORNER_COUNT}）；如需重标请先清除本版标注`, 'pending');
    return;
  }
  draft.points.push({
    x: source.x, y: source.y,
    item, version, imageHash,
    t: Math.round(performance.now()),
  });
  state = putDraft(state, item, version, draft);
  persist();
  redraw();                 // 同步重绘：标记在当前事件处理内即上屏
  renderStatus();
  const latency = performance.now() - t0;
  contactLatenciesMs.push(latency);
  renderStatus();
  window.__clarify.lastContact = {
    at: performance.now(), latencyMs: latency, point: { ...source },
    corner: draft.points.length,
  };
});

// --- 工具栏 -----------------------------------------------------------------
$('zoom').addEventListener('click', () => {
  scale = scale === 1 ? 1.25 : 1;
  $('zoom').textContent = `缩放 ${scale.toFixed(2)}×`;
  $('zoom').setAttribute('aria-pressed', String(scale !== 1));
  if (imageReady) redraw();
});

$('rotate').addEventListener('click', () => {
  rotated = !rotated;
  $('rotate').setAttribute('aria-pressed', String(rotated));
  if (imageReady) redraw();
});

$('replace').addEventListener('click', () => {
  version = version === 1 ? 2 : 1;
  $('replace').textContent = version === 1 ? '改用重拍版' : '切回原片';
  $('badge-version').textContent = VERSION_LABEL[version];
  loadImage();              // 不同版次 = 不同文件 + 不同草稿桶，天然不串标注
});

$('proxy').addEventListener('click', () => {
  proxyOnly = !proxyOnly;
  const draft = draftFor(state, item, version);
  state = putDraft(state, item, version, { ...draft, proxyOnly });
  persist();
  $('proxy').setAttribute('aria-pressed', String(proxyOnly));
  renderStatus();
});

$('approve').addEventListener('click', () => {
  const draft = draftFor(state, item, version);
  const verdict = reviewStatus({ ...draft, proxyOnly });
  setStatus(
    verdict.status === 'reviewable'
      ? `可复核：${ITEM_LABEL[item]} ${VERSION_LABEL[version]} 四角坐标均绑定本版原图（${imageHash.slice(0, 10)}…）`
      : `待核：${verdict.reason}`,
    verdict.status === 'reviewable' ? 'reviewable' : 'pending',
  );
});

$('reset')?.remove(); // 防御重复初始化
const resetBtn = document.createElement('button');
resetBtn.type = 'button';
resetBtn.id = 'reset';
resetBtn.textContent = '清除本版标注';
resetBtn.addEventListener('click', () => {
  const draft = draftFor(state, item, version);
  state = putDraft(state, item, version, { points: [], proxyOnly: draft.proxyOnly });
  persist();
  if (imageReady) redraw();
  renderStatus();
});
$('proxy').after(resetBtn);

// --- 导出：零外部依赖的单文件离线 HTML --------------------------------------
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function buildEvidenceHtml({ draft, dataUrl }) {
  const corners = draft.points;
  const polygon = corners.map((p) => `${p.x},${p.y}`).join(' ');
  const rows = corners.map((p, i) => `
      <tr><td>角 ${i + 1}</td><td>${p.x}</td><td>${p.y}</td>
      <td><code>${escapeHtml(p.imageHash)}</code></td></tr>`).join('');
  const generatedAt = new Date().toISOString();
  const verdict = reviewStatus({ ...draft, proxyOnly });
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>门牌证据 · ${ITEM_LABEL[item]}（${item}）· ${VERSION_LABEL[version]}</title>
<style>
  body { font: 15px/1.6 system-ui, "PingFang SC", "Microsoft YaHei", sans-serif; margin: 0; padding: 24px; color:#1c2430; }
  .card { max-width: 980px; margin: 0 auto; border:1px solid #94a3b8; border-radius:12px; padding:20px 24px; background:#fff; }
  dl { display:grid; grid-template-columns: 110px 1fr; gap:4px 12px; margin:8px 0 16px; }
  dt { font-weight:600; color:#475569; } dd { margin:0; word-break:break-all; }
  svg { width:100%; max-width:720px; height:auto; border:1px solid #cbd5e1; border-radius:8px; background:#eef2f7; }
  table { border-collapse:collapse; margin-top:14px; font-size:13px; width:100%; }
  th, td { border:1px solid #cbd5e1; padding:5px 8px; text-align:left; }
  code { font-size:12px; }
  .verdict { display:inline-block; padding:4px 12px; border-radius:999px; font-weight:600; }
  .reviewable { background:#f0fdf4; color:#15803d; border:1px solid #15803d; }
  .pending { background:#fffbeb; color:#a16207; border:1px solid #a16207; }
</style>
</head>
<body>
<main class="card" id="evidence-card"
      data-item="${item}" data-version="${version}"
      data-image-hash="${imageHash}" data-status="${verdict.status}">
  <h1>门牌分拆 · 澄清证据（离线单文件）</h1>
  <dl>
    <dt>件号</dt><dd id="identity-item">${ITEM_LABEL[item]}（编号 ${item}）</dd>
    <dt>照片版次</dt><dd id="identity-version">${VERSION_LABEL[version]}（version=${version}）</dd>
    <dt>原图文件</dt><dd><code>${escapeHtml(photoPath())}</code></dd>
    <dt>原图 sha256</dt><dd><code id="image-hash">${imageHash}</code></dd>
    <dt>原图尺寸</dt><dd>${PHOTO_W} × ${PHOTO_H} 像素（完整原图已内嵌，未裁切）</dd>
    <dt>生成时间</dt><dd>${generatedAt}</dd>
    <dt>复核结论</dt><dd><span class="verdict ${verdict.status}" id="verdict">${verdict.status === 'reviewable' ? '可复核' : '待核'} — ${escapeHtml(verdict.reason)}</span></dd>
  </dl>
  <svg id="evidence-svg" viewBox="0 0 ${PHOTO_W} ${PHOTO_H}" role="img" aria-label="原图与四角轮廓">
    <image href="${dataUrl}" width="${PHOTO_W}" height="${PHOTO_H}"/>
    <polygon id="outline" points="${polygon}" fill="rgba(220,38,38,0.12)" stroke="#dc2626" stroke-width="1.6"/>
    ${corners.map((p, i) => `<circle cx="${p.x}" cy="${p.y}" r="2.6" fill="#dc2626"/><text x="${Math.min(p.x + 3, PHOTO_W - 6)}" y="${Math.max(p.y - 3, 8)}" font-size="7" fill="#dc2626">${i + 1}</text>`).join('')}
  </svg>
  <table>
    <thead><tr><th>角点</th><th>原图 x</th><th>原图 y</th><th>绑定原图哈希</th></tr></thead>
    <tbody>${rows}
    </tbody>
  </table>
</main>
</body>
</html>`;
}

$('export').addEventListener('click', async () => {
  const draft = draftFor(state, item, version);
  if (!imageBytes || !imageHash) {
    setStatus('原图尚未就绪，无法导出', 'pending');
    return;
  }
  if (draft.points.length !== CORNER_COUNT) {
    setStatus(`待核：仅标 ${draft.points.length}/${CORNER_COUNT} 角，证据不导出`, 'pending');
    return;
  }
  // 重新对“即将内嵌的字节”做一次哈希，确保导出成品含的是该版完整原图
  const digest = await crypto.subtle.digest('SHA-256', imageBytes);
  const exportHash = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  if (exportHash !== imageHash) {
    setStatus('导出前哈希复核失败，已中止', 'pending');
    return;
  }
  let binary = '';
  const bytes = new Uint8Array(imageBytes);
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const dataUrl = `data:image/png;base64,${btoa(binary)}`;
  const html = buildEvidenceHtml({ draft, dataUrl });
  const fileName = `evidence-${item}-v${version}.html`;
  const a = document.createElement('a');
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  window.__clarify.lastExport = {
    fileName, html, item, version, imageHash: exportHash,
    imageBytes: bytes.length,
    points: draft.points.map((p) => ({ ...p })),
    storageKey: storageKey(item, version),
  };
  setStatus(`已导出 ${fileName}：内嵌完整原图（${bytes.length} 字节）与 ${CORNER_COUNT} 角轮廓，可离线单独打开`, 'reviewable');
});

// --- 对外观测口（仅核验脚本使用，不参与业务逻辑） ---------------------------
window.__clarify = {
  item,
  get version() { return version; },
  get rotated() { return rotated; },
  get scale() { return scale; },
  get imageReady() { return imageReady; },
  get imageHash() { return imageHash; },
  canvas: { width: VIEW_W, height: VIEW_H, nativePixels: CANVAS_NATIVE_PIXELS },
  limits: { drawPixels: LIMIT_DRAW_PIXELS, contactMs: LIMIT_CONTACT_MS, axisErrorPx: 2 },
  matrixArray: () => matrix().toArray(),
  sourceToScreen: (x, y) => matrix().transformPoint({ x, y }),
  screenToSource: (x, y) => screenToSource(matrix(), x, y),
  draft: () => draftFor(state, item, version),
  allState: () => JSON.parse(JSON.stringify(state)),
  storageKey: (it, ver) => storageKey(it, ver),
  contactLatenciesMs: () => contactLatenciesMs.slice(),
  drawRecords: () => drawRecords.slice(),
  maxDrawnNativePixels: () => maxDrawnNativePixels,
  canvasSurfaces: () => Array.from(document.querySelectorAll('canvas'))
    .map((c) => ({ id: c.id || '(unnamed)', width: c.width, height: c.height, pixels: c.width * c.height })),
};

// --- 初始化 -----------------------------------------------------------------
$('badge-item').textContent = `${ITEM_LABEL[item]}（${item}）`;
$('badge-version').textContent = VERSION_LABEL[version];
$('badge-canvas').textContent = `${VIEW_W}×${VIEW_H} = ${CANVAS_NATIVE_PIXELS}`;
$('other').href = `?item=${item === 'A' ? 'B' : 'A'}`;
$('other').textContent = item === 'A' ? '切换到乙件 B' : '切回甲件 A';
loadImage();
