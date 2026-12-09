// geometry.js —— 双件澄清页的纯几何与复核规则模块。
//
// 设计约束（题面 179-1）：
//   1. 原图固定 240×120；标注坐标永远以“当前件 + 当前版次的原图像素”为唯一基准，
//      旋转/缩放只改变视图矩阵，不改变存储坐标；
//   2. 标注按件（甲 A / 乙 B）与版次（原片 v1 / 重拍版 v2）双重隔离，
//      任何情况下都不跨件、跨版次复制；
//   3. 本模块不依赖任何 DOM / 浏览器 API，Node（node --test）与浏览器共用同一份实现，
//      矩阵为显式 6 元组仿射矩阵，不依赖 DOMMatrix，便于离线核对正反算。

export const PHOTO_W = 240;
export const PHOTO_H = 120;

// 标注画布：CSS 像素与 backing store 1:1，单个图面原生像素 = 300×240 = 72,000 ≤ 120,000。
export const VIEW_W = 300;
export const VIEW_H = 240;
export const CANVAS_NATIVE_PIXELS = VIEW_W * VIEW_H;

// 题面硬性阈值
export const LIMIT_DRAW_PIXELS = 120000;   // 标注期间单个图面原生像素上限
export const LIMIT_CONTACT_MS = 150;       // 有效接触 → 标记出现上限
export const LIMIT_AXIS_ERROR_PX = 2;      // 四角各轴原图坐标误差上限
export const CORNER_COUNT = 4;

export const ITEMS = ['A', 'B'];
export const ITEM_LABEL = { A: '甲件', B: '乙件' };
export const VERSIONS = [1, 2];
export const VERSION_LABEL = { 1: '原片 v1', 2: '重拍版 v2' };

export const STATE_KEY = 'clarify-179-1:v1:state';
export const STORAGE_NAMESPACE = 'clarify-179-1:v1';

/**
 * 2D 仿射矩阵，6 元组约定与 DOMMatrix/SVG 一致：
 *   x' = a*x + c*y + e
 *   y' = b*x + d*y + f
 * 连乘顺序与 DOMMatrix 的 translate/rotate/scale 链式调用一致（右乘新变换）。
 */
export class Matrix {
  constructor(a = 1, b = 0, c = 0, d = 1, e = 0, f = 0) {
    this.a = a; this.b = b; this.c = c; this.d = d; this.e = e; this.f = f;
  }

  static multiply(m, n) {
    return new Matrix(
      m.a * n.a + m.c * n.b,
      m.b * n.a + m.d * n.b,
      m.a * n.c + m.c * n.d,
      m.b * n.c + m.d * n.d,
      m.a * n.e + m.c * n.f + m.e,
      m.b * n.e + m.d * n.f + m.f,
    );
  }

  multiply(n) { return Matrix.multiply(this, n); }
  translate(tx, ty) { return this.multiply(new Matrix(1, 0, 0, 1, tx, ty)); }
  scale(s) { return this.multiply(new Matrix(s, 0, 0, s, 0, 0)); }

  rotate(deg) {
    const r = (deg * Math.PI) / 180;
    const co = Math.cos(r);
    const si = Math.sin(r);
    return this.multiply(new Matrix(co, si, -si, co, 0, 0));
  }

  determinant() { return this.a * this.d - this.b * this.c; }

  inverse() {
    const det = this.determinant();
    if (det === 0) throw new Error('singular matrix has no inverse');
    const id = 1 / det;
    return new Matrix(
      this.d * id,
      -this.b * id,
      -this.c * id,
      this.a * id,
      (this.c * this.f - this.e * this.d) * id,
      (this.e * this.b - this.a * this.f) * id,
    );
  }

  transformPoint(p) {
    return { x: this.a * p.x + this.c * p.y + this.e, y: this.b * p.x + this.d * p.y + this.f };
  }

  toArray() { return [this.a, this.b, this.c, this.d, this.e, this.f]; }
}

/**
 * 原图坐标 → 画布坐标的视图矩阵。
 * 先把原图中心搬到画布中心，再绕画布中心旋转，最后缩放：
 *   M = T(center) · R(0|90°) · S(scale) · T(-photoCenter)
 * 旋转/缩放只作用于预览，存储坐标始终是原图坐标。
 */
export function viewMatrix({ rotated = false, scale = 1 } = {}) {
  return new Matrix()
    .translate(VIEW_W / 2, VIEW_H / 2)
    .rotate(rotated ? 90 : 0)
    .scale(scale)
    .translate(-PHOTO_W / 2, -PHOTO_H / 2);
}

/** 画布 CSS 坐标 → 原图坐标（浮点，未取整）。 */
export function screenToSource(matrix, x, y) {
  return matrix.inverse().transformPoint({ x, y });
}

/** 逆算结果是否落在原图范围内。 */
export function insideSource(p) {
  return Number.isFinite(p.x) && Number.isFinite(p.y)
    && p.x >= 0 && p.y >= 0 && p.x <= PHOTO_W - 1 && p.y <= PHOTO_H - 1;
}

/** 原图坐标取整为整数像素点（原图本身即像素网格，取整后可逐像素核对）。 */
export function normalizeCorner(p) {
  return { x: Math.round(p.x), y: Math.round(p.y) };
}

/** 两点各轴绝对误差（原图像素）。 */
export function axisError(actual, expected) {
  return { dx: Math.abs(actual.x - expected.x), dy: Math.abs(actual.y - expected.y) };
}

/** 件 + 版次双重隔离的草稿键；版次写进键名，旧标注无法“跟到”重拍版。 */
export function storageKey(item, version) {
  return `${STORAGE_NAMESPACE}:${item}:v${version}`;
}

export function emptyDraft() {
  return { points: [], proxyOnly: false };
}

function versionKey(version) { return String(version); }

/**
 * 从持久化状态取出指定件/版次的草稿，返回深拷贝；
 * 不存在时返回空草稿——绝不回退到另一件或另一版次的数据。
 */
export function draftFor(state, item, version) {
  const bucket = state && state[item];
  const draft = bucket && bucket[versionKey(version)];
  if (!draft) return emptyDraft();
  return { points: draft.points.map((p) => ({ ...p })), proxyOnly: !!draft.proxyOnly };
}

export function putDraft(state, item, version, draft) {
  const next = { ...state };
  next[item] = { ...(next[item] || {}) };
  next[item][versionKey(version)] = {
    points: draft.points.map((p) => ({ ...p })),
    proxyOnly: !!draft.proxyOnly,
  };
  return next;
}

/**
 * 复核规则（题面）：
 *   - 仅有代理答复           → 待核；
 *   - 四角不齐               → 待核；
 *   - 四角齐且无代答         → 可复核。
 * 切到重拍版后该版次草稿为空，自然落回“四角不齐 → 待核”。
 */
export function reviewStatus(draft) {
  if (draft.proxyOnly) {
    return { status: 'pending', reason: '仅有代理答复，按规则保持待核' };
  }
  if (draft.points.length !== CORNER_COUNT) {
    return {
      status: 'pending',
      reason: `已标 ${draft.points.length}/${CORNER_COUNT} 角，四角未齐保持待核`,
    };
  }
  return { status: 'reviewable', reason: '四角已齐且坐标绑定本版原图，可复核' };
}

/**
 * 防御性校验：一个持久化角点必须仍属于当前件、当前版次、当前原图哈希。
 * 任何一项不匹配（例如历史数据串版）都拒绝采信。
 */
export function cornerBelongs(point, item, version, imageHash) {
  return !!point
    && point.item === item
    && point.version === version
    && Number.isFinite(point.x)
    && Number.isFinite(point.y)
    && (imageHash == null || point.imageHash === imageHash);
}

/** 剔除不属于当前件/版次/原图的角点，返回过滤后的草稿（不原地修改）。 */
export function sanitizeDraft(draft, item, version, imageHash) {
  return {
    points: draft.points.filter((p) => cornerBelongs(p, item, version, imageHash)),
    proxyOnly: draft.proxyOnly,
  };
}
