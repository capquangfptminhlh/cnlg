const fs = require('fs');
const path = require('path');
const pricing = require('./pricing');
const dropbuySession = require('./dropbuySession');

const DATA_DIR = path.join(__dirname, '..', 'data');
const PRODUCTS_FILE = path.join(DATA_DIR, 'products.json');
const CATEGORIES_FILE = path.join(DATA_DIR, 'categories.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

const syncMode = require('./dropbuySyncMode');
const DROPBUY_API_SEARCH = 'https://dropbuy.vn/api/proxy/bff/variations/search';
const DROPBUY_API_PRICE = 'https://dropbuy.vn/api/proxy/bff/variations/get-price';
const DROPBUY_API_IN_STOCK = 'https://dropbuy.vn/api/proxy/bff/variations/in-stock';
const DROPBUY_CATEGORIES_URL = 'https://r6s.pen.dropbuy.vn/dalon-web-public/categories/categories-all.json';
const CDN_BASE = 'https://r6i.pen.dropbuy.vn';

function getConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    }
  } catch (e) {}
  return { pricing: { markupPercent: 15 } };
}

/** Quy tắc giá bán (xem services/pricing.js) + bản đồ danh mục con → gốc */
function getPricingContext(config = getConfig()) {
  return { rules: pricing.normalizeRules(config.pricing || {}), rootMap: pricing.rootCategoryMap(getCategories()) };
}

/** Giữ tương thích: % lãi mặc định dạng thập phân */
function getMarkup(config = getConfig()) {
  return pricing.normalizeRules(config.pricing || {}).markupPercent / 100;
}

function dropbuyHeaders(config = getConfig()) {
  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'vi,en-US;q=0.9,en;q=0.8',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    'Origin': 'https://dropbuy.vn',
    'Referer': 'https://dropbuy.vn/',
    'sec-ch-ua': '"Chromium";v="130", "Google Chrome";v="130", "Not?A_Brand";v="99"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Windows"',
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Dest': 'empty'
  };
  if (config.dropbuy?.cookieHeader) headers['Cookie'] = config.dropbuy.cookieHeader;
  // BFF xác thực bằng sid của phiên (cookie không đủ)
  const sid = dropbuySession.currentSid(config);
  if (sid) headers['x-foxing-sid'] = sid;
  return headers;
}

// Format image URL from Dropbuy relative path
function formatImageUrl(pathOrUrl, size = '256x256') {
  if (!pathOrUrl) return ''; // không gán logo DropBuy làm ảnh thay thế: lộ nguồn hàng cho khách
  if (pathOrUrl.startsWith('http')) return pathOrUrl;

  // Dropbuy CDN only supports _128x128, _256x256, _1024x1024
  let p = pathOrUrl;
  const validSize = (size === '1024x1024' || size === '128x128') ? size : '256x256';
  if (p.includes('_128x128')) {
    p = p.replace('_128x128', `_${validSize}`);
  }
  if (!p.startsWith('/')) p = '/' + p;
  return `${CDN_BASE}${p}`;
}

/** Tên danh mục gốc của DropBuy có dấu ";" thay cho dấu phẩy (vd "Tivi ; máy chiếu"). */
function cleanCategoryName(name) {
  return String(name || '').replace(/\s*;\s*/g, ', ').replace(/\s*,\s*/g, ', ').replace(/\s{2,}/g, ' ').trim();
}

// Fetch all categories from Dropbuy CDN
async function syncCategories() {
  try {
    const res = await fetch(DROPBUY_CATEGORIES_URL, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        'Accept': 'application/json, text/plain, */*'
      }
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    const formatted = data.map(c => ({
      id: c.id,
      name: cleanCategoryName(c.name),
      slug: c.slug || `category-${c.id}`,
      parent_id: c.parent_id || null,
      icon: c.image_url ? formatImageUrl(c.image_url) : null
    }));

    fs.writeFileSync(CATEGORIES_FILE, JSON.stringify(formatted, null, 2), 'utf8');
    console.log(`[Scraper] Synced ${formatted.length} categories from Dropbuy.`);
    return formatted;
  } catch (err) {
    console.error('[Scraper] Error syncing categories:', err.message);
    if (fs.existsSync(CATEGORIES_FILE)) {
      return JSON.parse(fs.readFileSync(CATEGORIES_FILE, 'utf8'));
    }
    return [];
  }
}

/** Tải toàn bộ danh sách sản phẩm (biến thể chính) từ API tìm kiếm của DropBuy. */
/** Chạy `worker(item)` cho mọi phần tử, tối đa `limit` cái cùng lúc (giữ tải lên DropBuy vừa phải). */
async function mapLimit(list, limit, worker) {
  const out = new Array(list.length);
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await worker(list[i], i);
    }
  });
  await Promise.all(lanes);
  return out;
}

async function fetchAllSearchItems(config = getConfig(), { maxPages = 200, pageSize = 100, concurrency = 4, onProgress } = {}) {
  // Khi đã đăng nhập, DropBuy trả toàn bộ kho CTV (~14.300 SP, ~143 trang) → trang 1 lấy tổng, các trang sau tải song song.
  const fetchPage = async pageNum => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(DROPBUY_API_SEARCH, {
          method: 'POST',
          headers: dropbuyHeaders(config),
          body: JSON.stringify({ page_num: pageNum, page_size: pageSize })
        });
        const json = await res.json().catch(() => null);
        if (syncMode.inspect(res.status, json?.message)) return null; // bị giới hạn → không thử lại
        if (!res.ok || !json) throw new Error(`HTTP ${res.status}`);
        if (!json.success || !json.data || !Array.isArray(json.data.items)) throw new Error('dữ liệu không hợp lệ');
        return json.data;
      } catch (e) {
        if (attempt === 2) {
          console.warn(`[Scraper] Trang ${pageNum} lỗi: ${e.message}`);
          return null;
        }
        await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
      }
    }
  };
  const first = await fetchPage(1);
  if (!first) return { items: [], totalRecords: 0, complete: false };
  const totalRecords = first.total_records || first.items.length;
  const pages = Math.min(maxPages, Math.max(1, Math.ceil(totalRecords / pageSize)));
  const raw = [...first.items];
  let failed = 0;
  let done = 1;
  await mapLimit(Array.from({ length: pages - 1 }, (_, k) => k + 2), concurrency, async pageNum => {
    const d = await fetchPage(pageNum);
    if (!d) failed++;
    else raw.push(...d.items);
    done++;
    if (onProgress) onProgress({ current: raw.length, total: totalRecords, page: done });
    // Khoảng đệm vi mô ngẫu nhiên (25-50ms) giữa các trang để không dồn dập vào DropBuy
    await new Promise(r => setTimeout(r, 25 + Math.random() * 25));
  });
  // Trùng SP giữa các trang (DropBuy xếp lại khi có SP mới) → giữ 1 bản
  const seen = new Set();
  const unique = raw.filter(i => (seen.has(i.unique_id || i.product_id) ? false : seen.add(i.unique_id || i.product_id)));
  const complete = failed === 0 && pages * pageSize >= totalRecords && unique.length >= totalRecords * 0.98;
  // Gồm cả hàng "kho ảo" (product_type V): đã thử – vào giỏ, có giá F1, kho & phí ship như hàng thường
  return { items: unique, totalRecords, complete, failedPages: failed };
}

/**
 * Giá sỉ đại lý: API tìm kiếm chỉ trả `price_public`, giá F1 phải lấy qua `variations/get-price`
 * (cần phiên đăng nhập DropBuy). `unique_id` của item tìm kiếm chính là variation_id của biến thể chính.
 * Trả về Map<variation_id, { cost, source, fs_program_code }>. Không đăng nhập → Map rỗng.
 */
async function fetchWholesalePrices(items, config = getConfig(), { timeoutMs = 0 } = {}) {
  const map = new Map();
  map.failedBatches = 0; // số lô lỗi – để phân biệt "lỗi" với "SP không có giá sỉ"
  if (!config.dropbuy?.cookieHeader) return map;
  const session = await dropbuySession.ensureSession(config).catch(() => null);
  if (!session) {
    console.warn('[Scraper] Phiên DropBuy hết hạn – dùng giá công khai cho tới khi đăng nhập lại.');
    map.failedBatches = 1;
    return map;
  }
  const reqItems = items.filter(i => i.unique_id && i.product_id).map(i => ({ variation_id: i.unique_id, product_id: i.product_id }));
  const batches = [];
  for (let i = 0; i < reqItems.length; i += 50) batches.push(i);
  let expired = false;
  await mapLimit(batches, 3, async i => {
    if (expired) { map.failedBatches++; return; }
    try {
      const res = await fetch(DROPBUY_API_PRICE, { method: 'POST', headers: dropbuyHeaders(config), body: JSON.stringify({ items: reqItems.slice(i, i + 50) }), ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}) }); // timeoutMs: chỉ trang chi tiết (khách đang chờ) – đồng bộ cả danh mục không giới hạn
      const json = await res.json().catch(() => null);
      if (!json?.success || !Array.isArray(json.data)) {
        if (syncMode.inspect(res.status, json?.message)) expired = true; // bị giới hạn → không gọi lô nào nữa
        map.failedBatches++;
        console.warn(`[Scraper] Không lấy được giá sỉ (lô ${i / 50 + 1}): ${json?.message || res.status}`);
        if (json?.error_code === 401) expired = true; // phiên hết hạn → dừng, dùng giá công khai
        return;
      }
      for (const p of json.data) {
        // Nguồn 'P' = Public price (DropBuy trả về giá bán lẻ công khai khi tài khoản chưa đủ điều kiện chiết khấu F1 hoặc ký quỹ < 500k)
        const source = String(p.fe_price_override_source || 'F1').toUpperCase();
        if (source === 'P') continue;

        const publicPrice = Number(p.fe_price_public || 0);
        const override = Number(p.fe_price_override || 0);
        const group = Number(p.fe_price_group || 0);
        const cost = override > 0 ? override : group;
        // Giá sỉ hợp lệ phải dương và thấp hơn giá bán lẻ công khai (nếu có giá bán lẻ)
        if (cost <= 0 || (publicPrice > 0 && cost >= publicPrice)) continue;

        const fsCode = source === 'FS' && p.fs_program_code && (group === 0 || override <= group)
          ? p.fs_program_code
          : null;
        map.set(p.variation_id, {
          cost,
          group_cost: group || cost,
          public_price: publicPrice,
          source,
          fs_program_code: fsCode
        });
      }
    } catch (e) {
      map.failedBatches++;
      console.warn('[Scraper] Lỗi lấy giá sỉ:', e.message);
    }
    // Nghỉ vi mô ngẫu nhiên (20-40ms) giữa các lô giá sỉ để giảm áp lực lên DropBuy
    await new Promise(r => setTimeout(r, 20 + Math.random() * 20));
  });
  return map;
}

/**
 * Chuyển 1 item tìm kiếm của DropBuy thành sản phẩm của hoangminh.com.
 * opts: { ctx: getPricingContext(), priceMap, previous (SP cũ), keepWholesale (đang đăng nhập nhưng lô giá lỗi → giữ giá sỉ cũ) }
 */
function formatWarranty(warrantyType, warrantyDuration) {
  const dur = Number(warrantyDuration);
  const wt = String(warrantyType || '').trim().toUpperCase();
  if (!wt || wt === 'N' || !Number.isFinite(dur) || dur <= 0) return 'Không bảo hành';
  if (dur >= 999) return 'Bảo hành trọn đời';
  const units = { D: 'ngày', W: 'tuần', M: 'tháng', Y: 'năm' };
  return `Bảo hành ${dur} ${units[wt] || 'tháng'}`;
}

function mapItem(item, { ctx = getPricingContext(), priceMap, previous, keepWholesale } = {}) {
  const pid = item.product_id || item.id;
  const publicPrice = Number(item.price_public || item.regular_price || 0);
  const live = priceMap?.get(item.unique_id);
  const prevWholesale = (previous?.wholesale_price > 0 && (!publicPrice || previous.wholesale_price < publicPrice)) ? previous.wholesale_price : null;
  const wholesale = live ? live.cost : (keepWholesale && prevWholesale ? prevWholesale : (prevWholesale || null));
  const fsCode = live ? (live.fs_program_code || null) : (keepWholesale && previous?.fs_program_code ? previous.fs_program_code : null);
  const isFlashSale = item.is_flash_sale === 'T' || item.is_flash_sale === true || live?.source === 'FS';
  const activeFs = Array.isArray(item.flash_sale_programs) ? item.flash_sale_programs.find(f => f.status === 'A' && Number(f.available_stock) > 0) : null;
  const stockQty = activeFs ? Number(activeFs.available_stock) : (previous?.stock_qty ?? null);
  const soldQty = activeFs ? Number(activeFs.sold_stock || 0) : (previous?.sold_qty ?? null);
  const maxStock = activeFs ? Number(activeFs.max_stock || 0) : (previous?.max_stock ?? null);
  const base = {
    id: pid,
    dropbuy_id: pid,
    variation_id: item.unique_id || null,
    sku: item.sku || `DB-${pid}`,
    name: String(item.product_name || item.name || '').replace(/[\uFFFC\uFFFD]+/g, '').trim(),
    slug: item.slug || `san-pham-${pid}`,
    dropbuy_url: `https://dropbuy.vn/${item.slug}_p${pid}`,
    category_id: item.category_id,
    category_name: item.category_name,
    public_price: publicPrice,
    wholesale_price: wholesale,
    image: formatImageUrl(item.res_thumbnail_url, '256x256'),
    image_hd: formatImageUrl(item.res_thumbnail_url, '1024x1024'),
    in_stock: item.in_stock !== false,
    stock: stockQty,
    stock_qty: stockQty,
    sold_qty: soldQty,
    max_stock: maxStock,
    warranty_type: item.warranty_type || null,
    warranty_duration: Number(item.warranty_duration) || 0,
    warranty: formatWarranty(item.warranty_type, item.warranty_duration),
    is_mall: !!item.shop_is_mall,
    has_vat: 'vat_include' in item ? (item.vat_include === 'T' || item.vat_include === true) : !!previous?.has_vat,
    shop_name: item.shop_name || null,
    shop_id: item.shop_id ?? null,
    depot_code: item.current_depot_code || null, // kho giao hàng: mỗi kho = 1 kiện / 1 phí ship riêng
    is_flash_sale: isFlashSale,
    fs_program_code: fsCode,
    variant_count: Number(item.total_variations) || 1,
    updated_at: new Date().toISOString()
  };
  return applyPricing(base, ctx);
}

/** Tính lại giá bán của 1 SP theo quy tắc hiện tại (không cần gọi DropBuy). */
function applyPricing(p, ctx = getPricingContext()) {
  // computePrice đọc giá sỉ ở trường `wholesale`; catalog lưu ở `wholesale_price`
  const r = pricing.computePrice({ ...p, wholesale: p.wholesale_price }, ctx.rules, ctx.rootMap);
  p.price = r.price;
  p.original_price = r.original_price;
  p.dropbuy_cost = r.cost;
  p.profit_margin = r.price - r.cost;
  p.is_wholesale_price = r.base_used === 'wholesale';
  p.pricing_rule = r.rule;
  return p;
}

/** Tính lại toàn bộ catalog sau khi admin đổi quy tắc giá. Trả về danh sách SP đổi giá. */
function repriceAll(products, ctx = getPricingContext()) {
  const changed = [];
  for (const p of products) {
    const before = `${p.price}|${p.original_price}`;
    applyPricing(p, ctx);
    if (`${p.price}|${p.original_price}` !== before) changed.push(p);
  }
  return changed;
}

// Sync catalog: page by page until complete or up to maxItems
async function syncCatalog(options = {}) {
  const { maxPages = 200, pageSize = 100, onProgress } = options;
  const config = getConfig();
  const ctx = getPricingContext(config);

  console.log(`[Scraper] Starting full catalog sync from Dropbuy (lãi mặc định +${ctx.rules.markupPercent}%)...`);
  await syncCategories();

  const { items, totalRecords } = await fetchAllSearchItems(config, { maxPages, pageSize, onProgress });
  const priceMap = await fetchWholesalePrices(items, config);
  console.log(`[Scraper] Đã tải ${items.length}/${totalRecords} SP; giá sỉ F1: ${priceMap.size} SP${config.dropbuy?.cookieHeader ? '' : ' (chưa đăng nhập DropBuy → dùng giá công khai)'}`);

  const previous = new Map(getProducts().map(p => [p.id, p]));
  const map = new Map();
  for (const item of items) {
    const p = mapItem(item, { ctx, priceMap, previous: previous.get(item.product_id), keepWholesale: !!config.dropbuy?.cookieHeader });
    if (!map.has(p.id)) map.set(p.id, p);
  }
  const uniqueProducts = Array.from(map.values());

  // Không ghi đè cache bằng danh sách rỗng khi DropBuy lỗi
  if (uniqueProducts.length === 0) {
    console.warn('[Scraper] Không tải được sản phẩm nào – giữ nguyên dữ liệu cũ.');
    return getProducts();
  }
  // Tồn kho chuẩn theo API in-stock (cấp sản phẩm, giống nhãn hết hàng trên dropbuy.vn)
  try {
    const stock = await fetchStockMap(uniqueProducts.map(p => p.id), config);
    for (const p of uniqueProducts) if (stock.has(p.id)) p.in_stock = stock.get(p.id);
  } catch (e) {
    console.warn('[Scraper] Không lấy được tồn kho in-stock:', e.message);
  }
  saveProducts(uniqueProducts);
  console.log(`[Scraper] DONE! Successfully saved ${uniqueProducts.length} products to ${PRODUCTS_FILE}`);
  return uniqueProducts;
}

/**
 * Tồn kho realtime: `variations/in-stock` nhận danh sách product_ids, trả [{product_id, in_stock}].
 * ~1,6s cho toàn bộ ~1.300 SP → đủ nhanh để quét mỗi 30 giây.
 */
async function fetchStockMap(ids, config = getConfig(), batchSize = 700, { retries = 2, retryDelayMs = 1500, anonymous = false } = {}) {
  const map = new Map();
  const reqConfig = anonymous ? { ...config, dropbuy: { ...config.dropbuy, cookieHeader: '' } } : config; // in-stock không cần đăng nhập
  const starts = [];
  for (let i = 0; i < ids.length; i += batchSize) starts.push(i);
  const errors = [];
  // DropBuy thỉnh thoảng trả 502/504 cho 1 lô → thử lại lô đó; vẫn lỗi thì bỏ qua lô (SP trong lô giữ tồn kho cũ)
  // thay vì vứt cả vòng ~21 lô. Chỉ báo lỗi khi mọi lô đều hỏng.
  await mapLimit(starts, 3, async i => {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(DROPBUY_API_IN_STOCK, { method: 'POST', headers: dropbuyHeaders(reqConfig), body: JSON.stringify({ product_ids: ids.slice(i, i + batchSize) }) });
        const json = await res.json().catch(() => null);
        if (syncMode.inspect(res.status, json?.message)) { errors.push(new Error('DropBuy đang giới hạn')); return; }
        if (!res.ok || !json) throw new Error(`in-stock HTTP ${res.status}`);
        if (!json.success || !Array.isArray(json.data)) throw new Error(`in-stock: ${json.message || 'dữ liệu không hợp lệ'}`);
        for (const r of json.data) map.set(r.product_id, !!r.in_stock);
        // Nghỉ vi mô ngẫu nhiên (10-25ms) giữa các lô tồn kho
        await new Promise(r => setTimeout(r, 10 + Math.random() * 15));
        return;
      } catch (e) {
        if (attempt >= retries) { errors.push(e); return; }
        await new Promise(r => setTimeout(r, retryDelayMs * (attempt + 1)));
      }
    }
  });
  if (errors.length && errors.length === starts.length) throw errors[0];
  if (errors.length) console.warn(`[Scraper] Tồn kho: bỏ qua ${errors.length}/${starts.length} lô lỗi (${errors[0].message}), các SP đó giữ trạng thái cũ.`);
  map.failedBatches = errors.length;
  return map;
}

/** Tra 1 sản phẩm trực tiếp trên DropBuy theo SKU (dùng khi khách đặt hàng / mở chi tiết). */
async function searchBySku(sku, config = getConfig()) {
  if (config.dropbuy?.cookieHeader) await dropbuySession.ensureSession(config).catch(() => null);
  const res = await fetch(DROPBUY_API_SEARCH, { method: 'POST', headers: dropbuyHeaders(config), body: JSON.stringify({ page_num: 1, page_size: 5, keyword: sku }) });
  const json = await res.json().catch(() => null);
  syncMode.inspect(res.status, json?.message);
  if (!res.ok || !json) throw new Error(`search HTTP ${res.status}`);
  if (!json.success) throw new Error(json.message || 'search lỗi');
  return (json.data.items || []).find(i => i.sku === sku) || null;
}

// --- Bộ nhớ đệm sản phẩm: tránh parse lại file JSON ~1,3MB ở mỗi request ---
let productsCache = null;
let productsMtime = 0;

function getProducts() {
  try {
    if (!fs.existsSync(PRODUCTS_FILE)) return [];
    const mtime = fs.statSync(PRODUCTS_FILE).mtimeMs;
    if (!productsCache || mtime !== productsMtime) {
      productsCache = JSON.parse(fs.readFileSync(PRODUCTS_FILE, 'utf8'));
      productsMtime = mtime;
    }
    return productsCache.slice();
  } catch (e) {
    return productsCache ? productsCache.slice() : [];
  }
}

/** Ghi products.json an toàn (file tạm + đổi tên) và cập nhật bộ nhớ đệm. */
function saveProducts(list) {
  const tmp = `${PRODUCTS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
  fs.renameSync(tmp, PRODUCTS_FILE);
  productsCache = list;
  productsMtime = fs.statSync(PRODUCTS_FILE).mtimeMs;
}

// Get loaded categories
function getCategories() {
  try {
    if (fs.existsSync(CATEGORIES_FILE)) {
      return JSON.parse(fs.readFileSync(CATEGORIES_FILE, 'utf8')).map(c => ({ ...c, name: cleanCategoryName(c.name) }));
    }
  } catch (e) {}
  return [];
}

/** SP có ảnh thật (không trống, không phải logo DropBuy mà bản quét cũ từng gán làm ảnh thay thế) */
function hasRealPhoto(p) {
  const url = String(p?.image || '');
  return !!url && !/dropbuy\.vn\/d\/logo/i.test(url);
}

module.exports = {
  hasRealPhoto,
  syncCategories,
  syncCatalog,
  fetchAllSearchItems,
  fetchWholesalePrices,
  mapItem,
  applyPricing,
  repriceAll,
  getPricingContext,
  getMarkup,
  getConfig,
  fetchStockMap,
  searchBySku,
  getProducts,
  saveProducts,
  getCategories,
  formatImageUrl,
  formatWarranty,
  cleanCategoryName
};
