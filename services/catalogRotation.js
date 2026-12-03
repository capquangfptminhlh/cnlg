'use strict';

/**
 * Xoay vòng & trộn đều sản phẩm trang chủ theo ngành hàng:
 * - Gộp xen kẽ theo category_id để mỗi trang luôn đa dạng ngành hàng thay vì dồn 1 loại SP.
 * - Dùng bước nhảy nguyên tố cùng nhau (coprime stride) theo seed: mỗi lần tải / mỗi khung giờ
 *   hiện bộ sản phẩm mới mà không lặp lại khi bấm "Tải thêm" (page=2, 3...).
 */

const STEP_BASES = [37, 53, 71, 89, 103, 131, 163, 197, 229, 271, 311, 359, 409, 461, 509];

function gcd(a, b) {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

function coprimeStep(n, seed) {
  if (n <= 2) return 1;
  const s = Math.abs(Number(seed) || 0);
  if (n <= 40) {
    let cand = (s % (n - 1)) + 1;
    if (cand === 1 && n > 3) cand = 2;
    for (let k = 0; k < n; k++) {
      const c = ((cand + k - 1) % (n - 1)) + 1;
      if (gcd(c, n) === 1 && (n <= 3 || c > 1)) return c;
    }
    return 1;
  }
  const raw = STEP_BASES[s % STEP_BASES.length];
  let cand = raw >= n ? (raw % (n - 2)) + 2 : raw;
  while (gcd(cand, n) !== 1) {
    cand++;
    if (cand >= n) cand = 2;
  }
  return cand;
}

function defaultSlotSeed(nowMs = Date.now(), slotMinutes = 5) {
  return Math.floor(Number(nowMs) / (slotMinutes * 60 * 1000));
}

function parseSeed(rawSeed, nowMs = Date.now()) {
  if (rawSeed != null && rawSeed !== '') {
    const str = String(rawSeed).trim();
    if (/^\d+$/.test(str)) return Number(str) >>> 0;
  }
  return defaultSlotSeed(nowMs);
}

function interleaveByCategory(items) {
  if (!Array.isArray(items) || items.length <= 2) return items ? items.slice() : [];
  const buckets = new Map();
  for (const item of items) {
    const cid = item?.category_id || 0;
    let list = buckets.get(cid);
    if (!list) {
      list = [];
      buckets.set(cid, list);
    }
    list.push(item);
  }
  const groups = [...buckets.values()];
  const out = [];
  for (let round = 0, added = true; added; round++) {
    added = false;
    for (const list of groups) {
      if (round < list.length) {
        out.push(list[round]);
        added = true;
      }
    }
  }
  return out;
}

function sliceHomeCatalog(inStockList, outOfStockList, startIndex, count, seed) {
  const inStock = Array.isArray(inStockList) ? inStockList : [];
  const outOfStock = Array.isArray(outOfStockList) ? outOfStockList : [];
  const start = Math.max(0, Number(startIndex) || 0);
  const limit = Math.max(0, Number(count) || 0);
  if (limit === 0) return [];

  const n = inStock.length;
  const out = [];
  if (n > 0 && start < n) {
    const uSeed = Number(seed) >>> 0;
    const offset = (Math.imul(uSeed ^ 0x9e3779b1, 2654435761) >>> 0) % n;
    const step = coprimeStep(n, uSeed);
    const end = Math.min(n, start + limit);
    for (let i = start; i < end; i++) {
      const idx = (offset + Number((BigInt(i) * BigInt(step)) % BigInt(n))) % n;
      out.push(inStock[idx]);
    }
  }

  if (out.length < limit && outOfStock.length > 0) {
    const ooStart = Math.max(0, start - n);
    const need = limit - out.length;
    for (let j = 0; j < need && ooStart + j < outOfStock.length; j++) {
      out.push(outOfStock[ooStart + j]);
    }
  }
  return out;
}

module.exports = {
  gcd,
  coprimeStep,
  defaultSlotSeed,
  parseSeed,
  interleaveByCategory,
  sliceHomeCatalog
};
