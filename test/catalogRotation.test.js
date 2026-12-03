'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rotation = require('../services/catalogRotation');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

describe('Xoay vòng & đa dạng sản phẩm trang chủ', () => {
  test('interleaveByCategory trộn xen kẽ sản phẩm từ nhiều ngành hàng thay vì dồn 1 mục', () => {
    const items = [
      { id: 1, category_id: 10 },
      { id: 2, category_id: 10 },
      { id: 3, category_id: 10 },
      { id: 4, category_id: 20 },
      { id: 5, category_id: 20 },
      { id: 6, category_id: 30 }
    ];
    const mixed = rotation.interleaveByCategory(items);
    assert.deepEqual(mixed.slice(0, 3).map(x => x.category_id), [10, 20, 30]);
    assert.equal(mixed.length, 6);
  });

  test('sliceHomeCatalog với cùng seed cho đủ mọi SP không trùng qua các trang, khác seed cho thứ tự mới', () => {
    const inStock = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, category_id: (i % 6) + 1 }));
    const outOfStock = [{ id: 901 }, { id: 902 }];

    const p1 = rotation.sliceHomeCatalog(inStock, outOfStock, 0, 24, 11111);
    const p2 = rotation.sliceHomeCatalog(inStock, outOfStock, 24, 24, 11111);
    const p3 = rotation.sliceHomeCatalog(inStock, outOfStock, 48, 24, 11111);
    const p4 = rotation.sliceHomeCatalog(inStock, outOfStock, 72, 24, 11111);
    const p5 = rotation.sliceHomeCatalog(inStock, outOfStock, 96, 24, 11111);
    const p6 = rotation.sliceHomeCatalog(inStock, outOfStock, 120, 24, 11111);

    const allInStockIds = [...p1, ...p2, ...p3, ...p4, ...p5].map(x => x.id);
    assert.equal(allInStockIds.length, 120);
    assert.equal(new Set(allInStockIds).size, 120); // bijection hoàn hảo, không trùng bất kỳ SP nào
    assert.deepEqual(p6.map(x => x.id), [901, 902]); // hết hàng nằm ở cuối

    const otherSeed = rotation.sliceHomeCatalog(inStock, outOfStock, 0, 24, 99999);
    assert.notDeepEqual(p1.map(x => x.id), otherSeed.map(x => x.id));
  });

  test('giao diện trang chủ gửi seed mới mỗi lượt và có nút Đổi gợi ý', () => {
    const html = read('public/index.html');
    const app = read('public/app.js');
    const mh = read('public/marketplace-home.js');
    const conv = read('public/besi-conversion.js');
    assert.doesNotThrow(() => new vm.Script(app, { filename: 'public/app.js' }));
    assert.doesNotThrow(() => new vm.Script(mh, { filename: 'public/marketplace-home.js' }));
    assert.doesNotThrow(() => new vm.Script(conv, { filename: 'public/besi-conversion.js' }));
    assert.match(html, /id="refreshHomeBtn"/);
    assert.match(app, /homeSeed:/);
    assert.match(app, /params\.set\('seed', state\.homeSeed\)/);
    assert.match(mh, /featSeed/);
    assert.match(mh, /storefront:refresh-featured/);
  });
});
