// geometry.test.mjs —— 纯几何/隔离/复核规则单元测试（node --test，零第三方依赖）。
//
// 运行：/opt/node-22/bin/node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  PHOTO_W, PHOTO_H, VIEW_W, VIEW_H, CANVAS_NATIVE_PIXELS,
  LIMIT_DRAW_PIXELS, LIMIT_CONTACT_MS, LIMIT_AXIS_ERROR_PX, CORNER_COUNT,
  Matrix, viewMatrix, screenToSource, insideSource, normalizeCorner,
  axisError, storageKey, emptyDraft, draftFor, putDraft,
  reviewStatus, sanitizeDraft, cornerBelongs,
} from '../src/geometry.js';

const approx = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

test('常量阈值满足题面硬性约束', () => {
  assert.equal(PHOTO_W, 240);
  assert.equal(PHOTO_H, 120);
  assert.equal(CANVAS_NATIVE_PIXELS, 300 * 240);
  assert.ok(CANVAS_NATIVE_PIXELS <= LIMIT_DRAW_PIXELS, '单图面原生像素必须 ≤ 120000');
  assert.ok(LIMIT_CONTACT_MS <= 150);
  assert.equal(LIMIT_AXIS_ERROR_PX, 2);
  assert.equal(CORNER_COUNT, 4);
});

test('未旋转未缩放：原图中心映射到画布中心，四角落在预期画布位置', () => {
  const m = viewMatrix({ rotated: false, scale: 1 });
  const center = m.transformPoint({ x: 120, y: 60 });
  assert.ok(approx(center.x, VIEW_W / 2));
  assert.ok(approx(center.y, VIEW_H / 2));
  const tl = m.transformPoint({ x: 0, y: 0 });
  assert.ok(approx(tl.x, 30), `tl.x=${tl.x}`);
  assert.ok(approx(tl.y, 60), `tl.y=${tl.y}`);
});

test('矩阵连乘与显式逆矩阵：平移矩阵可逆', () => {
  const m = new Matrix().translate(150, 120);
  const inv = m.inverse();
  const back = inv.transformPoint(m.transformPoint({ x: 37, y: 51 }));
  assert.ok(approx(back.x, 37));
  assert.ok(approx(back.y, 51));
});

test('旋转 90° 后正算再逆算，原图坐标精确还原', () => {
  const m = viewMatrix({ rotated: true, scale: 1 });
  const samples = [
    { x: 0, y: 0 }, { x: 239, y: 0 }, { x: 239, y: 119 },
    { x: 0, y: 119 }, { x: 120, y: 60 }, { x: 33.4, y: 77.2 },
  ];
  for (const p of samples) {
    const screen = m.transformPoint(p);
    const back = screenToSource(m, screen.x, screen.y);
    assert.ok(approx(back.x, p.x, 1e-8), `x roundtrip ${p.x} -> ${back.x}`);
    assert.ok(approx(back.y, p.y, 1e-8), `y roundtrip ${p.y} -> ${back.y}`);
  }
});

test('缩放（含页面实际使用的放大 1.25×）与旋转组合：正反算闭合', () => {
  for (const rotated of [false, true]) {
    for (const scale of [0.7, 1, 1.25]) {
      const m = viewMatrix({ rotated, scale });
      for (const p of [{ x: 12, y: 7 }, { x: 200.5, y: 99.5 }, { x: 120, y: 60 }]) {
        const s = m.transformPoint(p);
        const back = screenToSource(m, s.x, s.y);
        assert.ok(approx(back.x, p.x, 1e-8));
        assert.ok(approx(back.y, p.y, 1e-8));
      }
    }
  }
});

test('逆算点取整后与真实原图坐标各轴误差为 0（远小于 2px 阈值）', () => {
  // 模拟：地址员在旋转+放大后的画布上，点中原角点投影位置
  const m = viewMatrix({ rotated: true, scale: 1.25 });
  const trueCorners = [
    { x: 18, y: 12 }, { x: 96, y: 12 }, { x: 96, y: 84 }, { x: 18, y: 84 },
  ];
  for (const c of trueCorners) {
    const screen = m.transformPoint(c);
    const stored = normalizeCorner(screenToSource(m, screen.x + 0.3, screen.y - 0.2));
    const err = axisError(stored, c);
    assert.ok(err.dx <= LIMIT_AXIS_ERROR_PX && err.dy <= LIMIT_AXIS_ERROR_PX,
      `误差超限 dx=${err.dx} dy=${err.dy}`);
    assert.deepEqual(stored, c, '无抖动时必须逐像素还原');
    assert.ok(insideSource(stored));
  }
});

test('insideSource 拒绝越界逆算点', () => {
  assert.equal(insideSource({ x: -0.01, y: 10 }), false);
  assert.equal(insideSource({ x: 240, y: 10 }), false);
  assert.equal(insideSource({ x: 10, y: 120 }), false);
  assert.equal(insideSource({ x: 239, y: 119 }), true);
  assert.equal(insideSource({ x: 0, y: 0 }), true);
});

test('storageKey 按件+版次双重隔离，四组键互不相同', () => {
  const keys = new Set([
    storageKey('A', 1), storageKey('A', 2),
    storageKey('B', 1), storageKey('B', 2),
  ]);
  assert.equal(keys.size, 4);
  assert.ok(storageKey('A', 1).includes('A'));
  assert.ok(storageKey('A', 1).includes('v1'));
});

test('甲件标注不会被乙件或另一版次读到；返回甲件草稿仍可继续', () => {
  let state = {};
  const draftA1 = {
    points: [{ x: 1, y: 2, item: 'A', version: 1, imageHash: 'hA1' }],
    proxyOnly: false,
  };
  state = putDraft(state, 'A', 1, draftA1);
  assert.equal(draftFor(state, 'B', 1).points.length, 0, '乙件不得读到甲件标注');
  assert.equal(draftFor(state, 'A', 2).points.length, 0, '重拍版不得读到原片标注');
  const again = draftFor(state, 'A', 1);
  assert.equal(again.points.length, 1, '返回甲件原片仍可继续标注');
  assert.deepEqual(again.points[0], draftA1.points[0]);
  // 深拷贝隔离：修改取出的草稿不影响存储
  again.points.push({ x: 9, y: 9 });
  assert.equal(draftFor(state, 'A', 1).points.length, 1);
});

test('复核规则：四角齐才可复核；代答或角点不足一律待核', () => {
  assert.equal(reviewStatus(emptyDraft()).status, 'pending');
  const three = { points: Array.from({ length: 3 }, (_, i) => ({ x: i, y: 0 })), proxyOnly: false };
  assert.equal(reviewStatus(three).status, 'pending');
  const four = { points: Array.from({ length: 4 }, (_, i) => ({ x: i, y: 0 })), proxyOnly: false };
  assert.equal(reviewStatus(four).status, 'reviewable');
  assert.equal(reviewStatus({ ...four, proxyOnly: true }).status, 'pending', '仅有代答必须待核');
});

test('切重拍版 = 新空草稿，自动保持待核', () => {
  let state = putDraft({}, 'A', 1, {
    points: Array.from({ length: 4 }, (_, i) => ({ x: i, y: 1 })), proxyOnly: false,
  });
  const v2 = draftFor(state, 'A', 2);
  assert.equal(reviewStatus(v2).status, 'pending');
});

test('sanitizeDraft 剔除件号/版次/哈希不匹配的串图角点', () => {
  const good = { x: 1, y: 1, item: 'A', version: 1, imageHash: 'hA1' };
  const wrongItem = { x: 2, y: 2, item: 'B', version: 1, imageHash: 'hA1' };
  const wrongVersion = { x: 3, y: 3, item: 'A', version: 2, imageHash: 'hA1' };
  const wrongHash = { x: 4, y: 4, item: 'A', version: 1, imageHash: 'hOther' };
  const draft = { points: [good, wrongItem, wrongVersion, wrongHash], proxyOnly: false };
  const clean = sanitizeDraft(draft, 'A', 1, 'hA1');
  assert.equal(clean.points.length, 1);
  assert.deepEqual(clean.points[0], good);
  assert.equal(cornerBelongs(good, 'A', 1, 'hA1'), true);
  assert.equal(cornerBelongs(good, 'A', 1, null), true, '哈希缺失时仅校验件/版次');
});
